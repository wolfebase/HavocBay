import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 15, CZ = -714;          // target pad under the jib tip (show spot camera)
const MAST_X = 27;                  // crane mast, 12 m east of the pad
const PIV_X = 15, PIV_H = 10.5;     // hook pivot, directly over the target
const CABLE = 9;                    // pendulum length
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 17;
const NEED = 5, RUN_S = 360, PENALTY = 10, LIFT_S = 22;
const BOTTOM = 0.13, WIDE = 0.32;    // |theta| thresholds for a grab

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  parts.push(g);
}

export class HookAndHaul implements System {
  static anchor = { x: 15, z: -714, r: 150 };

  private group = new THREE.Group();
  private gy = 3;
  private swing = new THREE.Group();       // pivot group: cable + hook, rotates with theta
  private myGeos: THREE.BufferGeometry[] = [];
  private targetRing!: InstHandle;
  private startRing!: InstHandle;
  private load!: InstHandle;               // the hanging crate (SharedInst box)
  private spares!: InstBatch;              // stacked crates by the mast (R3)
  private van: unknown = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private phase: 'idle' | 'swing' | 'hoist' | 'settle' | 'drop' = 'idle';
  private landed = 0;
  private timeLeft = RUN_S;
  private theta = 0.55;
  private thetaV = 0;
  private phaseT = 0;
  private liftT = 0;
  private grabCd = 0;
  private checkAcc = 0;
  private hoistX = CX; private hoistY = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).hookAndHaul = this;
    this.group.name = 'hook-and-haul';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    try { const s = JSON.parse(localStorage.getItem('havocbay-hook-and-haul') ?? '{}'); this.best = Number(s.best) || 0; } catch { /* first run */ }
    this.buildCrane();
    this.buildProps();
    this.targetRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.2, color: 0x3cdc5a, owner: this.group });
    this.startRing = inst.add('ring', { x: MAST_X, y: this.gy + 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.load = inst.add('box', { x: PIV_X, y: this.gy + PIV_H - CABLE, z: CZ, scale: 1.4, color: 0xc98a3a, owner: this.group });
    this.spares = inst.batch('box', 8, { owner: this.group, color: 0x8a6a40 });
    for (let i = 0; i < 8; i++) {
      const row = i % 2, col = (i / 2) | 0;
      _p.set(32 + col * 1.6, this.gy + 0.7 + row * 1.45, -707 - (col % 2) * 1.6);
      _q.identity(); _s.set(1.35, 1.35, 1.35);
      _m.compose(_p, _q, _s);
      this.spares.setMatrixAt(i, _m);
    }
    this.placeLoadIdle();
    this.spawnTruck();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'hook', name: 'HOOK', glyph: 'H', bg: '#e8822a',
      rows: () => [{ t: 'Hook and Haul', s: this.active ? `${this.landed}/${NEED} loads - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - ${NEED} loads pay ${PAY.job} dollars`, c: '#ffd23f' },
        { t: 'Start a shift', s: this.active ? 'Shift live' : `${PAY.job} dollars`, act: () => this.start() }],
    });
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private buildCrane() {
    const gy = this.gy;
    const steel: THREE.BufferGeometry[] = [];
    box(steel, 2.2, 1, 2.2, MAST_X, gy + 0.5, CZ);                       // foot
    box(steel, 1.4, PIV_H + 1.6, 1.4, MAST_X, gy + (PIV_H + 1.6) / 2, CZ); // mast
    box(steel, 1, 1, 1, MAST_X - 1, gy + PIV_H + 1.4, CZ);               // A-frame foot
    box(steel, 1, 1, 1, MAST_X + 1, gy + PIV_H + 1.4, CZ);
    box(steel, 20, 1.1, 1.2, 23, gy + PIV_H + 1.1, CZ);                   // jib, mast to past the tip
    box(steel, 1.2, 1.2, 6, MAST_X, gy + PIV_H + 0.4, CZ);                // cab block
    box(steel, 3.2, 2.4, 1.8, MAST_X + 6.5, gy + 1.2, CZ);                // counterweight
    box(steel, 1.1, 1.1, 1.1, PIV_X, gy + PIV_H + 0.9, CZ);               // tip head
    for (let i = -1; i <= 1; i++) box(steel, 0.5, 0.5, 0.5, 20 + i * 3, gy + PIV_H + 1.85, CZ); // bracing
    const steelGeo = mergeGeometries(steel, false); steel.forEach((g) => g.dispose());
    if (steelGeo) {
      const mesh = new THREE.Mesh(steelGeo, mats.std({ color: 0x39424d, roughness: 0.55, metalness: 0.65 }));
      mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh);
    }
    const accent: THREE.BufferGeometry[] = [];
    box(accent, 20.3, 0.35, 1.3, 23, gy + PIV_H + 1.65, CZ);              // jib stripe
    box(accent, 1.5, 1.5, 1.5, MAST_X, gy + 3.2, CZ);                     // mast band
    box(accent, 3.4, 0.4, 2, MAST_X + 6.5, gy + 2.6, CZ);                 // counterweight cap
    box(accent, 1.3, 0.5, 1.3, PIV_X, gy + PIV_H + 0.9, CZ);
    const accGeo = mergeGeometries(accent, false); accent.forEach((g) => g.dispose());
    if (accGeo) {
      const mesh = new THREE.Mesh(accGeo, mats.std({ color: 0xe8822a, roughness: 0.5, metalness: 0.3, emissive: 0x662f00, emissiveIntensity: 0.4 }));
      mesh.castShadow = false; this.group.add(mesh);
    }
    // Swinging cable + hook: children of the pivot group.
    const cableGeo = new THREE.CylinderGeometry(0.06, 0.06, CABLE, 6).toNonIndexed();
    cableGeo.translate(0, -CABLE / 2, 0);
    this.myGeos.push(cableGeo);
    const cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x22262c, roughness: 0.45, metalness: 0.8 }));
    cable.castShadow = false;
    this.swing.add(cable);
    const hookGeo = new THREE.BoxGeometry(0.7, 0.9, 0.7).toNonIndexed();
    hookGeo.translate(0, -CABLE - 0.3, 0);
    this.myGeos.push(hookGeo);
    const hook = new THREE.Mesh(hookGeo, mats.std({ color: 0xffd23f, roughness: 0.35, metalness: 0.6, emissive: 0x553f00, emissiveIntensity: 0.5 }));
    hook.castShadow = false;
    this.swing.add(hook);
    this.swing.position.set(PIV_X, gy + PIV_H, CZ);
    this.group.add(this.swing);
  }

  private buildProps() {
    props.add(this.group, 'gantry', { x: CX, z: CZ - 13, text: 'HOOK AND HAUL', color: 0xff8a3a });
    props.add(this.group, 'neon', { x: MAST_X, y: this.gy + 4.6, z: CZ + 1.2, text: 'HOOK', color: 0xff8a3a });
    props.add(this.group, 'crates', { x: MAST_X + 2, z: CZ + 5, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: CX + 3, z: CZ + 6 });
    props.add(this.group, 'cones', { x: CX - 5, z: CZ + 4, rotY: Math.PI / 2 });
  }

  private spawnTruck() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(35, this.groundY(35, -705) + 0.9, -705), -Math.PI / 2, 0x2a6fd8);
      v.input.handbrake = true;
      this.van = v;
    } catch { /* no truck this visit: the crane stands alone */ }
  }

  private placeLoadIdle() {
    // Resting crate on the pad when no lift is live.
    this.load.set(CX, this.gy + 0.7, CZ, 1.4);
    this.swing.rotation.z = 0;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private cue(path: string, volume = 0.5) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.gy + 2, CZ) });
  }

  start() {
    if (this.active || !this.open()) return;
    this.active = true;
    this.landed = 0;
    this.timeLeft = RUN_S;
    this.beginLift();
    this.game.bus.emit('mission', { kind: 'start', id: 'hook-and-haul', text: `Land ${NEED} loads - pays ${PAY.job} dollars` });
    this.game.hud.toast('HOOK AND HAUL', `Grab at the bottom of the swing - ${NEED} loads in ${RUN_S / 60} minutes`);
    this.cue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  stop() { this.end(false, 'Shift called off'); }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.phase = 'idle';
    this.placeLoadIdle();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'hook and haul shift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'hook-and-haul', text: `${NEED} loads landed - +${PAY.job} dollars` });
      this.game.hud.toast('ALL LOADS LANDED!', `+${PAY.job} dollars`);
      if (this.landed > this.best) { this.best = this.landed; try { localStorage.setItem('havocbay-hook-and-haul', JSON.stringify({ best: this.best })); } catch { /* private */ } }
      this.cue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'hook-and-haul', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.setHud('');
  }

  private beginLift() {
    this.phase = 'swing';
    this.theta = 0.55;
    this.thetaV = 0;
    this.phaseT = 0;
    this.liftT = 0;
    this.grabCd = 0;
  }

  private landLoad() {
    this.landed++;
    this.phase = 'settle';
    this.phaseT = 0;
    this.cue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    this.game.hud.toast(`LOAD LANDED ${this.landed}/${NEED}`, this.landed >= NEED ? 'Shift complete!' : 'Next load is swinging');
    if (this.landed >= NEED) { this.end(true, ''); return; }
    this.load.set(CX, this.gy + 0.7, CZ, 1.4);
    this.swing.rotation.z = 0;
  }

  private dropLoad(why: string) {
    this.timeLeft -= PENALTY;
    this.phase = 'drop';
    this.phaseT = 0;
    this.cue('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.5);
    this.game.hud.toast('LOAD DROPPED', `${why} -10 seconds`);
  }

  private grab() {
    if (!this.active || this.phase !== 'swing' || this.grabCd > 0) return;
    const a = Math.abs(this.theta);
    if (a < BOTTOM) { this.landLoad(); return; }
    if (a >= WIDE) { this.dropLoad('Grabbed on the rise - it swung wide'); return; }
    // Mid-swing: wide, but still attached - kick it wider and charge the penalty.
    this.timeLeft -= PENALTY;
    this.grabCd = 0.7;
    this.thetaV += Math.sign(this.theta || 1) * 1.1;
    this.cue('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.4);
    this.game.hud.toast('WIDE SWING', 'Grab only at the bottom -10 seconds');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.open()) this.game.frameBlips.push(this.blip);

    this.offers();
    if (!this.active) {
      const p = this.game.player.position;
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100
        ? this.open() ? `HOOK AND HAUL - ${NEED} loads pay ${PAY.job} dollars` : `HOOK AND HAUL opens ${OPEN_H}:00-${CLOSE_H}:00`
        : '');
      return;
    }

    const d = Math.min(dt, 0.05);
    this.timeLeft -= d;
    this.grabCd = Math.max(0, this.grabCd - d);
    if (this.timeLeft <= 0) { this.end(false, `Time up - ${this.landed}/${NEED} loads landed`); return; }

    if (this.phase === 'swing') {
      // Pendulum: swings past the target on both sides; only the bottom is safe.
      this.thetaV += (-1.9 * Math.sin(this.theta) - 0.12 * this.thetaV) * d;
      this.theta += this.thetaV * d;
      this.liftT += d;
      this.swing.rotation.z = this.theta;
      this.load.set(PIV_X + CABLE * Math.sin(this.theta), this.gy + PIV_H - CABLE * Math.cos(this.theta) - 0.7, CZ, 1.4);
      // 10 Hz only in a lift: a forgotten load drops after LIFT_S.
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        if (this.liftT > LIFT_S) this.dropLoad('Hook left swinging too long');
      }
    } else if (this.phase === 'drop') {
      this.phaseT += d;
      const y = this.gy + PIV_H - CABLE * Math.cos(this.theta) - 0.7 - this.phaseT * this.phaseT * 9;
      this.load.set(PIV_X + CABLE * Math.sin(this.theta), Math.max(this.gy + 0.7, y), CZ, 1.4);
      if (this.phaseT > 1.1) this.beginLift();
    } else if (this.phase === 'settle') {
      this.phaseT += d;
      if (this.phaseT > 1.3) {
        this.hoistX = CX; this.hoistY = this.gy + 0.7;
        this.phase = 'hoist'; this.phaseT = 0;
      }
    } else if (this.phase === 'hoist') {
      this.phaseT += d;
      const t = Math.min(1, this.phaseT / 0.6);
      const sx = PIV_X + CABLE * Math.sin(0.55), sy = this.gy + PIV_H - CABLE * Math.cos(0.55) - 0.7;
      this.load.set(this.hoistX + (sx - this.hoistX) * t, this.hoistY + (sy - this.hoistY) * t, CZ, 1.4);
      if (t >= 1) { this.theta = 0.55; this.thetaV = 0; this.phase = 'swing'; this.liftT = 0; this.grabCd = 0; }
    }

    const tip = this.phase === 'swing' && Math.abs(this.theta) < BOTTOM ? 'GRAB NOW - BOTTOM OF SWING' : this.phase === 'swing' ? 'Wait for the bottom...' : 'Rigging the next load...';
    this.setHud(`HOOK ${this.landed}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${tip}`);
  }

  private offers() {
    const g = this.game;
    const p = g.player.position;
    if (g.player.vehicle || g.dead) return;
    const interact = (g as any).interact;
    if (!interact?.offer) return;
    if (!this.active) {
      if ((p.x - MAST_X) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({
          id: 'hook-and-haul-start', x: MAST_X, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: this.open() ? `Work the hook - ${NEED} loads pay ${PAY.job} dollars` : `Hook and Haul opens ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (this.phase === 'swing' && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      interact.offer({
        id: 'hook-and-haul-grab', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 4,
        label: Math.abs(this.theta) < BOTTOM ? 'GRAB THE LOAD!' : `Grab load ${this.landed + 1}/${NEED} - wait for the bottom`,
        act: () => this.grab(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, landed: this.landed, need: NEED,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), phase: this.phase,
      theta: Number(this.theta.toFixed(3)), open: this.open(), gy: this.gy, best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.targetRing.remove(); this.startRing.remove(); this.load.remove();
    this.spares.dispose();
    if (this.van && (this.van as any).destroyed !== true && this.game.player?.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van as never); } catch { /* already gone */ }
    }
    this.van = null;
    this.hud?.remove();
    delete (this.game as any).hookAndHaul;
  }
}
