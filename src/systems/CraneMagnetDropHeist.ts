import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';import { prop } from '../render/PropInst';

import { props } from '../render/PropKit';
import { PAY } from './Bank';

// The fun is: a load that swings as you slew. The magnet holds only while the
// load is steady, so you slew slow, let the swing die, and drop on the mark.
// Drop 4 crates on the mark in 5 minutes pays PAY.heist; a scatter adds heat,
// a swinging drop costs 10 s. On foot, 19:00-01:00, flat airfield apron.
const CX = 800, CZ = 400; // crane base
const MARK_X = 812, MARK_Z = 400; // drop mark, 12 m east
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const MARK_R = 2.6;
const OPEN_H = 19, CLOSE_H = 1;
const TIP_R = 9; // jib tip radius from the tower axis
const TOWER_H = 14;
const MIN_LEN = 6, MAX_LEN = 15;

const MARK_SLOTS: { x: number; z: number; ry: number }[] = [
  { x: MARK_X - 1.3, z: MARK_Z - 1.2, ry: 0.3 },
  { x: MARK_X + 1.3, z: MARK_Z - 1.3, ry: -0.4 },
  { x: MARK_X - 1.2, z: MARK_Z + 1.3, ry: 0.8 },
  { x: MARK_X + 1.3, z: MARK_Z + 1.2, ry: -0.7 },
];

const _m = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _mid = new THREE.Vector3();

export class CraneMagnetDropHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private slew = new THREE.Group();
  private disposed = false;
  private gy = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcf5a', size: 9 };
  private markRing!: InstHandle;
  private cones: InstHandle[] = [];
  private dropped!: InstBatch;
  private cable!: THREE.Mesh;
  private magnet!: THREE.Mesh;
  private load!: THREE.Mesh;
  private car: any = null;

  private running = false;
  private left = RUN_S;
  private done = 0;
  private yaw = 0; // local +x maps to world +x at yaw 0: jib points east, toward the mark
  private slewVel = 0;
  private cableLen = 9;
  private cableTarget = 9;
  private phi = 0; // swing angle, radians
  private phiVel = 0;
  private checkAcc = 0;
  private reloadT = 0; // crate re-magnetises after a drop
  private loadShown = false;

  constructor(private game: Game) {
    (game as any).craneMagnetDropHeist = this;
    this.group.name = 'crane-magnet-drop-heist';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private build() {
    const gy = this.gy;
    // Dressing: gantry 12 m off the taxiway, crates, neon MAGNET, floodlight.
    props.add(this.group, 'gantry', { x: CX, z: CZ + 12, rotY: 0, text: 'MAGNET', color: 0xffcf5a });
    props.add(this.group, 'crates', { x: CX - 5, y: gy, z: CZ - 4, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'neon', { x: CX + 2, y: gy + 5.2, z: CZ - 7, text: 'MAGNET', color: 0xff8a2e });
    props.add(this.group, 'floodlight', { x: CX - 4, y: gy, z: CZ + 6, rotY: Math.PI });
    // Crane base + tower (static, merged, one mesh).
    const baseParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      const leg = new THREE.BoxGeometry(0.7, 2.2, 0.7).toNonIndexed();
      leg.translate(CX + Math.cos(a) * 2.4, gy + 1.1, CZ + Math.sin(a) * 2.4);
      baseParts.push(leg);
    }
    const deck = new THREE.BoxGeometry(6.4, 0.6, 6.4).toNonIndexed();
    deck.translate(CX, gy + 2.5, CZ);
    baseParts.push(deck);
    const tower = new THREE.BoxGeometry(1.6, TOWER_H, 1.6).toNonIndexed();
    tower.translate(CX, gy + 2.8 + TOWER_H / 2, CZ);
    baseParts.push(tower);
    const baseGeo = mergeGeometries(baseParts, false);
    baseParts.forEach((g) => g.dispose());
    if (baseGeo) {
      const base = new THREE.Mesh(baseGeo, mats.std({ color: 0xd8a53a, roughness: 0.55, metalness: 0.35 }));
      base.castShadow = false; base.receiveShadow = true;
      base.matrixAutoUpdate = false; base.updateMatrix();
      this.group.add(base);
    }
    // Slew group: cab, jib, counter-jib, counterweight (merged, one mesh).
    const slewParts: THREE.BufferGeometry[] = [];
    const cab = new THREE.BoxGeometry(2.2, 2.2, 2.4).toNonIndexed();
    cab.translate(0, TOWER_H + 1.1, 1.2);
    slewParts.push(cab);
    const jib = new THREE.BoxGeometry(TIP_R + 1, 0.9, 0.9).toNonIndexed();
    jib.translate(TIP_R / 2 + 0.5, TOWER_H + 2.2, 0);
    slewParts.push(jib);
    const cjib = new THREE.BoxGeometry(4.5, 0.9, 0.9).toNonIndexed();
    cjib.translate(-2.4, TOWER_H + 2.2, 0);
    slewParts.push(cjib);
    const weight = new THREE.BoxGeometry(1.6, 2.4, 2.2).toNonIndexed();
    weight.translate(-4.4, TOWER_H + 1.0, 0);
    slewParts.push(weight);
    const slewGeo = mergeGeometries(slewParts, false);
    slewParts.forEach((g) => g.dispose());
    if (slewGeo) {
      const top = new THREE.Mesh(slewGeo, mats.std({ color: 0xd8a53a, roughness: 0.55, metalness: 0.35 }));
      top.castShadow = false;
      this.slew.add(top);
    }
    const tipCap = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mats.basic({ color: 0xff4444 }));
    tipCap.position.set(TIP_R, TOWER_H + 2.2, 0);
    tipCap.castShadow = false;
    this.slew.add(tipCap);
    this.slew.position.set(CX, gy, CZ);
    this.slew.rotation.y = this.yaw;
    this.group.add(this.slew);
    // Cable + magnet + hanging crate (moved by matrix only).
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1, 5), mats.std({ color: 0x222222, roughness: 0.6 }));
    this.cable.castShadow = false;
    this.group.add(this.cable);
    this.magnet = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 0.35, 10), mats.std({ color: 0xcc3333, roughness: 0.35, metalness: 0.7 }));
    this.magnet.castShadow = false;
    this.group.add(this.magnet);
    this.load = new THREE.Mesh(new THREE.BoxGeometry(1.15, 1.15, 1.15), mats.std({ color: 0xa07a44, roughness: 0.85 }));
    this.load.castShadow = false;
    this.group.add(this.load);
    this.setLoadVisible(false);
    // Drop mark: ring + four corner cones.
    this.markRing = inst.add('ring', { x: MARK_X, y: gy + 0.06, z: MARK_Z, scale: 3.4, color: 0xffcf5a, owner: this.group });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      this.cones.push(inst.add(prop('cone'), { x: MARK_X + Math.cos(a) * 3.4, y: gy, z: MARK_Z + Math.sin(a) * 3.4, owner: this.group }));
    }
    // Dropped crates: one batch (scored slots + scattered landings).
    this.dropped = inst.batch('box', NEED + 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0xa07a44 });
    for (let i = 0; i < NEED + 4; i++) { _m.makeScale(0, 0, 0); this.dropped.setMatrixAt(i, _m); }
    // A real parked truck where a truck is meant - guarded, local fallback is the crane itself.
    try {
      if (typeof (this.game as any).spawnVehicle === 'function' && this.game.vehicles) {
        this.car = this.game.spawnVehicle('van', new THREE.Vector3(CX + 7, gy + 0.9, CZ + 8), Math.PI, 0x3a6a8a);
      }
    } catch { this.car = null; }
  }

  private setLoadVisible(v: boolean) {
    this.loadShown = v;
    this.load.visible = v;
    this.magnet.visible = v;
    this.cable.visible = v;
  }

  private tipWorld(out: THREE.Vector3): THREE.Vector3 {
    const r = this.yaw;
    return out.set(CX + Math.cos(r) * TIP_R, this.gy + TOWER_H + 2.2, CZ - Math.sin(r) * TIP_R);
  }

  private loadPos(out: THREE.Vector3): THREE.Vector3 {
    const tip = this.tipWorld(_mid);
    const r = this.yaw;
    const swing = Math.sin(this.phi) * this.cableLen;
    return out.set(tip.x + Math.cos(r) * swing, tip.y - Math.cos(this.phi) * this.cableLen, tip.z - Math.sin(r) * swing);
  }

  busy(): boolean { return this.running; }
  start() { this.begin(); }
  stop() { this.end(false, true); }

  private begin() {
    if (this.running) return;
    this.running = true;
    this.left = RUN_S; this.done = 0;
    this.yaw = 0; this.slewVel = 0;
    this.cableLen = 9; this.cableTarget = 9;
    this.phi = 0; this.phiVel = 0; this.checkAcc = 0; this.reloadT = 0;
    for (let i = 0; i < NEED + 4; i++) { _m.makeScale(0, 0, 0); this.dropped.setMatrixAt(i, _m); }
    this.markRing.setColor(0xffcf5a);
    this.setLoadVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-magnet-drop-heist', text: 'Drop 4 crates on the mark' });
    this.game.hud.toast('CRANE MAGNET', `Drop ${NEED} crates on the mark in ${RUN_S / 60} minutes`);
  }

  private end(ok: boolean, silent = false) {
    if (!this.running) return;
    this.running = false;
    this.setLoadVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'crane-magnet-drop-heist', text: `All ${NEED} crates dropped - +${PAY.heist} dollars` });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'crane magnet drop heist' });
      this.game.hud.toast('HEIST LOADED', `+${PAY.heist} dollars - clean drops, no heat`);
    } else if (!silent) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'crane-magnet-drop-heist' });
      this.game.hud.toast('HEIST FAILED', 'The load is gone');
    }
  }

  private dropCrate() {
    if (!this.loadShown) return;
    const pos = this.loadPos(new THREE.Vector3());
    const swinging = Math.abs(this.phi) > 0.45;
    const dist = Math.hypot(pos.x - MARK_X, pos.z - MARK_Z);
    const idx = NEED + Math.min(this.done, 3); // scatter slots after the scored ones
    if (dist <= MARK_R) {
      const s = MARK_SLOTS[this.done];
      _m.makeRotationY(s.ry); _m.setPosition(s.x, this.gy + 0.6, s.z);
      this.dropped.setMatrixAt(this.done, _m);
      this.done++;
      this.game.hud.toast('ON THE MARK', `${this.done}/${NEED} crates down`);
      if (this.done >= NEED) { this.end(true); return; }
    } else {
      _m.makeRotationY(Math.random() * 1.2); _m.setPosition(pos.x, this.gy + 0.6, pos.z);
      this.dropped.setMatrixAt(idx, _m);
      this.game.wanted?.addHeat(10);
      this.game.hud.toast('SCATTERED!', 'Crates everywhere - heat is up');
    }
    if (swinging) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('SWINGING DROP!', '-10 seconds - let the swing die first');
    }
    this.phi = 0; this.phiVel = 0;
    this.setLoadVisible(false);
    this.reloadT = 1.0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    this.group.visible = true; // props and mark must read on camera
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return; // camera > 300 m: no work
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    const onFoot = !!p && !this.game.player.vehicle && !this.game.dead;
    const nearCab = !!p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (onFoot && this.open() && !this.running) this.game.frameBlips.push(this.blip);

    if (!this.running) {
      if (onFoot && this.open() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'crane-magnet-drop-heist', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: `Run the magnet crane - drop ${NEED} crates, ${PAY.heist} dollars`,
          act: () => this.begin(),
        });
        this.setHud(`MAGNET CRANE ${OPEN_H}:00-${CLOSE_H}:00 - drop ${NEED} crates, ${PAY.heist} dollars`);
      } else this.setHud('');
      this.slew.rotation.y = this.yaw;
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false); return; }
    if (this.reloadT > 0) {
      this.reloadT -= d;
      if (this.reloadT <= 0 && this.running) this.setLoadVisible(true);
    }
    // Slew + cable only from the cab: A/D slews (slow hands), W/S raises / lowers.
    const slewIn = nearCab ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const prevVel = this.slewVel;
    this.slewVel += (slewIn * 0.55 - this.slewVel) * Math.min(1, d * 1.4);
    const slewAccel = (this.slewVel - prevVel) / Math.max(d, 1e-4);
    this.yaw += this.slewVel * d;
    if (nearCab) {
      this.cableTarget = THREE.MathUtils.clamp(this.cableTarget + this.game.input.axis('KeyS', 'KeyW') * 3 * d, MIN_LEN, MAX_LEN);
    }
    this.cableLen += (this.cableTarget - this.cableLen) * Math.min(1, d * 2);
    // Pendulum: slew acceleration pumps the swing, damping settles it.
    this.phiVel += (-Math.sin(this.phi) * 2.4 - this.phiVel * 0.55 - slewAccel * 0.5) * d;
    this.phi += this.phiVel * d;
    // 10 Hz checks only while a heist is live: magnet slip + drop offer.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      if (this.loadShown && Math.abs(this.phi) > 0.65) {
        this.game.hud.toast('MAGNET SLIPPED!', 'Too much swing - the load fell');
        this.dropCrate();
      }
    }
    if (onFoot && nearCab && this.loadShown) {
      (this.game as any).interact?.offer({
        id: 'crane-magnet-drop', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
        label: Math.abs(this.phi) > 0.45 ? 'Drop it (swinging!)' : 'Drop the crate',
        act: () => this.dropCrate(),
      });
    }
    this.slew.rotation.y = this.yaw;
    if (this.loadShown) {
      const tip = this.tipWorld(new THREE.Vector3());
      const lp = this.loadPos(new THREE.Vector3());
      _dir.subVectors(lp, tip);
      this.cable.position.copy(tip).add(lp).multiplyScalar(0.5);
      this.cable.scale.set(1, Math.max(0.1, _dir.length()), 1);
      this.cable.quaternion.setFromUnitVectors(_up, _dir.normalize());
      this.magnet.position.set(lp.x, lp.y + 0.95, lp.z);
      this.load.position.copy(lp);
      this.load.rotation.z = -this.phi * 0.4;
    }
    const swingPct = Math.round(Math.min(1, Math.abs(this.phi) / 0.45) * 100);
    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    this.setHud(`CRATES ${this.done}/${NEED} - swing ${swingPct}% - ${mins}:${secs < 10 ? '0' : ''}${secs}`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      done: this.done, left: Math.round(this.left), open: this.open(),
      swing: +Math.abs(this.phi).toFixed(3), loadShown: this.loadShown,
      x: CX, z: CZ, markX: MARK_X, markZ: MARK_Z,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.markRing?.remove();
    for (const c of this.cones) c.remove();
    this.dropped?.dispose();
    if (this.car && typeof (this.game as any).removeVehicle === 'function' && this.car.destroyed !== true && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).craneMagnetDropHeist;
  }
}
