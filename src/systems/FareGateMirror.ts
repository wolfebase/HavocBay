// clearing: 36
/**
 * Fare Gate Mirror - it only charges when you look.
 * Flat open lot at (1111, 121), ground y 8.1, east field, open 08:00-20:00.
 * The fun is: a fare gate that charges only when watched - look away and the
 * gate stays open, look at it and it snaps shut and bills you, so you sneak
 * through by glancing, never staring. Walk north from the stall through 4
 * gates: cross one while the camera looks away to bank PAY.petty; stare at a
 * gate for 0.7 s (or cross it while watching it) and it charges PAY.petty.
 * 4 gates pays PAY.job, 4 gates with no charge pays PAY.score. A tap near a
 * gate glances the camera sideways, so phones play it too.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1111, CZ = 121;
const GY = 8.1;
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 20;
const RUN_S = 240;
const GATE_DZ = [-18, -6, 6, 18]; // north to south along the corridor
const SPAN = 3.2; // half-width of a gate mouth
const WATCH_R = 16, WATCH_DOT = 0.55, WATCH_T = 0.7;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const _fwd = new THREE.Vector3();

interface Gate {
  z: number;
  state: 'pending' | 'banked' | 'charged';
  watchT: number;
  arm: THREE.Group;
  armAngle: number;
  eyeMat: THREE.MeshStandardMaterial;
  ringCol: number;
}

export class FareGateMirror implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gates: Gate[] = [];
  private rings!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private eyeMats: THREE.MeshStandardMaterial[] = [];
  private eyeGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private running = false;
  private left = 0;
  private prevZ = 0;
  private glanceCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };

  constructor(private game: Game) {
    (game as any).fareGateMirror = this;
    this.group.name = 'fare-gate-mirror';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.4, 1, 3.4) });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(CX, GY + 0.06, CZ + GATE_DZ[i]), _q.identity(), _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x35e0ff));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g);
    return g;
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, y: GY, z: CZ + 27, rotY: Math.PI, text: 'FARE MIRROR', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: GY + 4.4, z: CZ + 25.4, rotY: Math.PI, text: 'LOOK AWAY', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 6, y: GY, z: CZ + 22, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 6, y: GY, z: CZ + 22, rotY: -2.6, color: 0x9fe8ff });
    props.add(this.group, 'crates', { x: CX - 7.5, y: GY, z: CZ + 2, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: CX + 7.5, y: GY, z: CZ - 8, rotY: -0.4, color: 0x2fa8d8 });

    // Static posts, housings and mirror panels for all 4 gates, merged per material.
    const steel: THREE.BufferGeometry[] = [];
    const mirror: THREE.BufferGeometry[] = [];
    for (const dz of GATE_DZ) {
      const z = CZ + dz;
      for (const sx of [-1, 1]) {
        this.box(steel, 0.36, 2.3, 0.36, CX + sx * SPAN, GY + 1.15, z);
        this.box(steel, 0.8, 0.16, 0.8, CX + sx * SPAN, GY + 0.08, z);
      }
      this.box(steel, 1.0, 0.55, 0.7, CX - SPAN, GY + 2.0, z); // housing on the west post
      this.box(steel, 0.12, 0.9, 0.12, CX - SPAN + 0.55, GY + 1.05, z, Math.PI / 2); // arm pivot stub
      this.box(steel, 6.8, 0.1, 0.5, CX, GY + 0.35, z); // low sill under the mouth
      // Mirror face on the west post, facing south (toward the player coming north).
      this.box(mirror, 0.08, 1.2, 1.2, CX - SPAN, GY + 1.35, z + 0.22);
      this.box(mirror, 0.6, 0.6, 0.08, CX - SPAN + 0.4, GY + 2.05, z + 0.4); // small roundabout mirror (hero gate look)
    }
    const steelGeo = mergeGeometries(steel, false);
    const mirrorGeo = mergeGeometries(mirror, false);
    steel.forEach((g) => g.dispose()); mirror.forEach((g) => g.dispose());
    if (steelGeo) {
      this.geos.push(steelGeo);
      const mesh = new THREE.Mesh(steelGeo, mats.look('steel'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    if (mirrorGeo) {
      this.geos.push(mirrorGeo);
      const mesh = new THREE.Mesh(mirrorGeo, mats.look('chrome'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // One animated arm per gate, pivoted on the west post. Open = swung north, shut = across the mouth.
    for (const dz of GATE_DZ) {
      const z = CZ + dz;
      const pivot = new THREE.Group();
      pivot.position.set(CX - SPAN, GY + 1.05, z);
      const armParts: THREE.BufferGeometry[] = [];
      this.box(armParts, SPAN * 2, 0.12, 0.3, SPAN, 0, 0);
      this.box(armParts, 0.34, 0.34, 0.34, SPAN * 2 - 0.1, 0, 0); // tip weight
      const armGeo = mergeGeometries(armParts, false);
      armParts.forEach((g) => g.dispose());
      if (armGeo) {
        this.geos.push(armGeo);
        const arm = new THREE.Mesh(armGeo, mats.std({ color: 0x35e0ff, roughness: 0.4, metalness: 0.6, emissive: 0x0a4a5a, emissiveIntensity: 0.6 }));
        arm.castShadow = false;
        pivot.add(arm);
      }
      const eyeMat = mats.unique({ color: 0x111111, emissive: 0x3cdc5a, emissiveIntensity: 1.4 });
      this.eyeMats.push(eyeMat);
      const eyeGeo = new THREE.SphereGeometry(0.11, 10, 8);
      this.eyeGeos.push(eyeGeo);
      const eye = new THREE.Mesh(eyeGeo, eyeMat);
      eye.position.set(0, 0.42, 0.28);
      pivot.add(eye);
      pivot.rotation.y = -1.15;
      this.group.add(pivot);
      this.gates.push({ z, state: 'pending', watchT: 0, arm: pivot, armAngle: -1.15, eyeMat, ringCol: 0x35e0ff });
    }
  }

  private openNow() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private bankedCount() { let n = 0; for (const g of this.gates) if (g.state === 'banked') n++; return n; }
  private chargedCount() { let n = 0; for (const g of this.gates) if (g.state === 'charged') n++; return n; }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'fare gate mirror entry')) {
      this.game.hud.toast('FARE MIRROR', 'Entry is free this round - no cash');
    }
    this.running = true;
    this.left = RUN_S;
    this.glanceCd = 0;
    this.prevZ = this.game.player.position.z;
    for (const g of this.gates) { g.state = 'pending'; g.watchT = 0; if (g.ringCol !== 0x35e0ff) this.setRingColor(this.gates.indexOf(g), 0x35e0ff); }
    this.game.bus.emit('mission', { kind: 'start', id: 'fare-gate-mirror', text: 'Fare gate mirror: slip through 4 gates without looking at them' });
    this.game.hud.toast('FARE MIRROR', `4 minutes - look away, then walk through - ${PAY.petty} dollars a gate`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  busy() { return this.running; }

  private setRingColor(i: number, col: number) {
    const g = this.gates[i];
    if (!g || g.ringCol === col) return;
    g.ringCol = col;
    this.rings.setColorAt(i, _c.setHex(col));
  }

  private sound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, GY + 1, CZ) });
  }

  private chargeGate(i: number) {
    const g = this.gates[i];
    if (g.state !== 'pending') return;
    g.state = 'charged';
    g.watchT = 0;
    const taken = takeUpTo(this.game, PAY.petty, 'fare gate watched you');
    this.game.wanted?.addHeat?.(15);
    this.setRingColor(i, 0xff4433);
    this.game.hud.toast('WATCHED!', taken > 0 ? `The gate snapped shut - ${PAY.petty} dollars charged` : 'The gate snapped shut');
    this.sound();
    if (this.running && this.gates.every((x) => x.state !== 'pending')) this.finish();
  }

  private bankGate(i: number) {
    const g = this.gates[i];
    if (g.state !== 'pending') return;
    g.state = 'banked';
    g.watchT = 0;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'slipped past a fare gate unseen' });
    this.setRingColor(i, 0x3cdc5a);
    this.game.hud.toast('SLIPPED THROUGH!', `Unseen - +${PAY.petty} dollars banked`);
    this.sound();
    if (this.running && this.gates.every((x) => x.state !== 'pending')) this.finish();
  }

  private finish() {
    const banked = this.bankedCount(), charged = this.chargedCount();
    if (charged === 0 && banked === 4) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'all four fare gates unseen' });
      this.game.hud.toast('UNSEEN FOUR', `No charge at all - +${PAY.score} dollars`);
    } else if (banked === 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'all four fare gates passed' });
      this.game.hud.toast('ALL FOUR GATES', `+${PAY.job} dollars - ${charged} charge${charged === 1 ? '' : 's'}`);
    } else {
      this.game.hud.toast('RUN OVER', `${banked} of 4 slipped through, ${charged} charged`);
    }
    this.game.bus.emit('mission', { kind: banked === 4 ? 'pass' : 'fail', id: 'fare-gate-mirror' });
    this.stop();
  }

  private glance() {
    if (this.glanceCd > 0) return;
    this.glanceCd = 1;
    this.game.camYaw += Math.PI / 2;
    this.game.hud.toast('GLANCE', 'Eyes away - walk through now');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.glanceCd > 0) this.glanceCd -= d;

    const p = this.game.player.position;
    this.game.gfx.camera.getWorldDirection(_fwd);
    _fwd.y = 0;
    const fwdLen = Math.hypot(_fwd.x, _fwd.z) || 1;
    _fwd.x /= fwdLen; _fwd.z /= fwdLen;

    for (let i = 0; i < this.gates.length; i++) {
      const g = this.gates[i];
      const gx = p.x - CX, gz = p.z - g.z;
      const dist = Math.hypot(gx, gz);
      const watched = dist < WATCH_R && (( _fwd.x * (CX - p.x) + _fwd.z * (g.z - p.z)) / Math.max(0.001, Math.hypot(CX - p.x, g.z - p.z))) > WATCH_DOT;
      // Arm swings shut while watched, opens when ignored.
      const target = watched && dist < WATCH_R ? 0 : -1.15;
      if (g.armAngle !== target) {
        g.armAngle += Math.sign(target - g.armAngle) * Math.min(Math.abs(target - g.armAngle), d * 6);
        g.arm.rotation.y = g.armAngle;
      }
      const eyeCol = g.state === 'banked' ? 0x3cdc5a : g.state === 'charged' ? 0xff4433 : watched ? (g.watchT > 0.35 ? 0xff4433 : 0xffc833) : 0x35e0ff;
      if (g.eyeMat.emissive.getHex() !== eyeCol) g.eyeMat.emissive.setHex(eyeCol);
      if (!this.running) { g.watchT = 0; continue; }
      if (g.state !== 'pending') continue;
      if (watched && dist < 11) {
        g.watchT += d;
        if (g.watchT >= WATCH_T) { this.chargeGate(i); continue; }
      } else g.watchT = Math.max(0, g.watchT - d * 2);
      // Crossing the gate plane inside the mouth.
      if ((this.prevZ - g.z) * (p.z - g.z) < 0 && Math.abs(p.x - CX) < SPAN) {
        if (watched) this.chargeGate(i); else this.bankGate(i);
      }
    }
    this.prevZ = p.z;

    if (this.running) {
      this.left -= d;
      if (this.left <= 0) {
        this.game.hud.toast('TIME UP', `${this.bankedCount()} of 4 gates banked`);
        this.game.bus.emit('mission', { kind: this.bankedCount() === 4 ? 'pass' : 'fail', id: 'fare-gate-mirror' });
        this.stop();
      } else {
        const secs = Math.max(0, Math.ceil(this.left));
        this.setHud(`FARE MIRROR ${this.bankedCount()}/4 BANKED - ${this.chargedCount()} CHARGED - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - LOOK AWAY, WALK THROUGH`);
      }
    } else this.setHud('');

    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && !this.game.player.vehicle && !this.game.dead) {
      const nearStall = (p.x - CX) ** 2 + (p.z - (CZ + 27)) ** 2 < 36;
      if (!this.running && nearStall && this.openNow()) {
        interact.offer({ id: 'fare-gate-mirror-start', x: CX, y: GY + 1, z: CZ + 27, r: 5, priority: 3, label: `Start fare mirror - ${PAY.petty} dollars entry`, act: () => this.start() });
      } else if (!this.running && nearStall && !this.openNow()) {
        interact.offer({ id: 'fare-gate-mirror-closed', x: CX, y: GY + 1, z: CZ + 27, r: 5, priority: 3, label: `Fare mirror opens 08:00`, act: () => this.game.hud.toast('FARE MIRROR', 'Closed - opens 08:00') });
      }
      if (this.running) {
        for (let i = 0; i < this.gates.length; i++) {
          const g = this.gates[i];
          if (g.state !== 'pending') continue;
          if ((p.x - CX) ** 2 + (p.z - g.z) ** 2 < 16) {
            interact.offer({ id: `fare-gate-glance-${i}`, x: CX, y: GY + 1, z: g.z, r: 4, priority: 5, label: `Glance away from gate ${i + 1}`, act: () => this.glance() });
          }
        }
      }
    }
    if (near && dx * dx + dz * dz < 120 * 120) this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.running, visible: this.group.visible, banked: this.bankedCount(), charged: this.chargedCount(), left: Math.max(0, Math.round(this.left)), open: this.openNow(), gates: this.gates.map((g) => g.state) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.rings?.dispose();
    for (const g of this.geos) g.dispose();
    for (const m of this.eyeMats) m.dispose();
    for (const g of this.eyeGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).fareGateMirror;
  }
}
