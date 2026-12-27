/**
 * S1845 - Tail-Light Tag: match his brake, not his speed.
 * A reacting rival loops the block on z=246, braking, coasting and
 * accelerating in a pattern that flips when the player closes within
 * 8 m. Hold a 5-10 m gap behind him for 30 s to bank PAY.gig. Ramming
 * costs 10 s of hold and 15 heat; losing him for over 5 s restarts it.
 * Dressed on the sidewalk 11 m off the road centre: gantry + TAIL neon.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 41, CZ = 246;
const SX = 41, SZ = 257; // start on the sidewalk, 11 m off the road centre
const NEAR = 300;
const OPEN_H = 13, CLOSE_H = 20;
const HOLD_GOAL = 30, GAP_MIN = 5, GAP_MAX = 10, LOST_D = 15;
const FLIP_D = 8, RAM_D = 3.2;

const WAYPOINTS: readonly (readonly [number, number])[] = [
  [166.2, 243.8], [166.2, 166.2], [79.8, 166.2], [79.8, 243.8],
];
type Phase = 'accel' | 'coast' | 'brake';
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class TailLightTag implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private ring!: InstHandle;
  private cones!: InstBatch;
  private blip: Blip = { x: SX, z: SZ, color: '#ff3344', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private hold = 0;
  private gap = -1;
  private phase: Phase = 'accel';
  private phaseT = 0;
  private flipCd = 0;
  private gapAcc = 0;
  private lostT = 0;
  private ramCd = 0;
  private wins = 0;
  private wp = 0;
  private target: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fbX = CX; private fbZ = CZ - 2.2; private fbYaw = Math.PI / 2; private fbSpeed = 0;
  private geos: THREE.BufferGeometry[] = [];
  private matsOwned: THREE.Material[] = [];

  constructor(private game: Game) {
    (game as any).tailLightTag = this;
    this.group.name = 'tail-light-tag';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 2.4, color: 0xff3344, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff5a2a });
    for (let i = 0; i < 9; i++) {
      _m.makeTranslation(SX - 13 + i * 3.25, 0, SZ + 0.6);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, i % 2 ? _c.setHex(0xff5a2a) : _c.setHex(0xffd23f));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ba;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tail-light-tag', name: 'TAIL TAG', glyph: 'T', bg: '#8a1f2e',
        rows: () => [
          { t: 'Tail-Light Tag', s: this.active ? `Hold ${Math.floor(this.hold)}/${HOLD_GOAL}s - gap ${this.gap < 0 ? '-' : Math.round(this.gap) + 'm'}` : `${OPEN_H}:00-${CLOSE_H}:00 - match his brake, +${PAY.gig} dollars`, c: '#ff8a96' },
          { t: 'Start a tag', s: this.active ? 'Tag live' : `Hold 5-10 m for ${HOLD_GOAL} s`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    this.arch = props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'TAIL LIGHT TAG', color: 0xff3344 });
    this.arch.userData.noBatch = true;
    this.arch.visible = false;
    props.add(this.group, 'sign', { x: SX + 11, z: SZ + 0.5, rotY: Math.PI, text: 'TAIL LIGHT TAG', color: 0xff3344 });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: Math.PI, text: 'TAIL', color: 0xff3344 });
    props.add(this.group, 'lamp', { x: SX - 6, z: SZ, color: 0xffd27a });
    props.add(this.group, 'barrier', { x: SX + 5, z: SZ, rotY: Math.PI / 2, color: 0xff3344 });
    // A small painted start pad merged into one mesh: darker foot + trim + glowing nose.
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => {
      const n = g.attributes.position.count, arr = new Float32Array(n * 3), col = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return g;
    };
    const pad = new THREE.BoxGeometry(4.4, 0.12, 2.4).translate(SX, 0.06, SZ - 1.6);
    parts.push(tint(pad.toNonIndexed(), 0x2a2f36));
    const trim = new THREE.BoxGeometry(4.5, 0.05, 0.18).translate(SX, 0.13, SZ - 2.75);
    parts.push(tint(trim.toNonIndexed(), 0xff3344));
    const nose = new THREE.BoxGeometry(0.5, 0.3, 0.5).translate(SX + 2.2, 0.15, SZ - 1.6);
    parts.push(tint(nose.toNonIndexed(), 0xff3344));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private kind(): string {
    if ('sedan-sports' in VEHICLE_SPECS) return 'sedan-sports';
    if ('sports' in VEHICLE_SPECS) return 'sports';
    return 'sedan';
  }

  start() {
    if (this.active || this.disposed) return;
    this.clearTarget();
    this.hold = 0; this.gap = -1; this.lostT = 0; this.ramCd = 0; this.gapAcc = 0;
    this.phase = 'accel'; this.phaseT = 3.5; this.flipCd = 0; this.wp = 0;
    this.fbX = CX; this.fbZ = CZ - 2.2; this.fbYaw = Math.PI / 2; this.fbSpeed = 0;
    let spawned = false;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        this.target = this.game.spawnVehicle(this.kind(), new THREE.Vector3(CX, 0.9, CZ - 2.2), Math.PI / 2, 0xd81f3a);
        this.target.driver = 'ai';
        this.target.input.throttle = 0.7; this.target.input.steer = 0; this.target.input.handbrake = false;
        spawned = !!this.target;
      }
    } catch { spawned = false; }
    if (!spawned) this.makeFallback();
    this.active = true;
    if (this.arch) this.arch.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'tail-light-tag', text: 'Match his brake - hold 5-10 m for 30 s' });
    this.game.hud.toast('TAIL LIGHT TAG!', 'Match his brake lights - hold 5-10 m for 30 s');
  }

  private makeFallback() {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const tint = (geo: THREE.BufferGeometry, hex: number) => {
      const n = geo.attributes.position.count, arr = new Float32Array(n * 3), col = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    parts.push(tint(new THREE.BoxGeometry(1.8, 0.55, 4.2).translate(0, 0.55, 0).toNonIndexed(), 0xd81f3a));
    parts.push(tint(new THREE.BoxGeometry(1.6, 0.5, 2.1).translate(0, 1.05, -0.2).toNonIndexed(), 0x14181e));
    parts.push(tint(new THREE.BoxGeometry(1.7, 0.12, 0.12).translate(0, 0.65, 2.15).toNonIndexed(), 0xfff2c0));
    parts.push(tint(new THREE.BoxGeometry(1.7, 0.12, 0.12).translate(0, 0.65, -2.15).toNonIndexed(), 0xff2211));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false;
    g.add(mesh);
    g.position.set(this.fbX, 0, this.fbZ); g.rotation.y = this.fbYaw;
    this.group.add(g);
    this.fallback = g;
  }

  private clearTarget() {
    if (this.target && !this.target.destroyed && this.game.player.vehicle !== this.target) {
      try { this.game.removeVehicle(this.target); } catch { /* already gone */ }
    }
    this.target = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    this.clearTarget();
    this.setHud('');
  }

  private nextPhase(): Phase {
    return this.phase === 'accel' ? 'coast' : this.phase === 'coast' ? 'brake' : 'accel';
  }

  private setPhase(p: Phase) {
    this.phase = p;
    this.phaseT = p === 'accel' ? 3.2 + Math.random() * 1.4 : p === 'coast' ? 2 + Math.random() * 1 : 2.2 + Math.random() * 1.1;
  }

  private targetPos(out: { x: number; z: number }): boolean {
    if (this.target && !this.target.destroyed) {
      const p = this.target.position; out.x = p.x; out.z = p.z; return true;
    }
    if (this.fallback) { out.x = this.fbX; out.z = this.fbZ; return true; }
    return false;
  }

  private drive(dt: number) {
    this.phaseT -= dt; this.flipCd = Math.max(0, this.flipCd - dt);
    if (this.phaseT <= 0) this.setPhase(this.nextPhase());
    const tp = { x: 0, z: 0 };
    if (!this.targetPos(tp)) { this.stop(); return; }
    // Flip the pattern when the player closes in: brake hard, or bolt.
    const pv = this.game.player.vehicle;
    if (this.flipCd <= 0 && pv && !pv.destroyed) {
      const d = Math.hypot(pv.position.x - tp.x, pv.position.z - tp.z);
      if (d < FLIP_D) {
        this.setPhase(this.phase === 'brake' ? 'accel' : 'brake');
        this.flipCd = 1.6;
      }
    }
    const [wx, wz] = WAYPOINTS[this.wp];
    const dx = wx - tp.x, dz = wz - tp.z;
    if (dx * dx + dz * dz < 36) this.wp = (this.wp + 1) % WAYPOINTS.length;
    const want = Math.atan2(dx, dz);
    if (this.target) {
      const off = Math.atan2(Math.sin(want - this.target.yaw), Math.cos(want - this.target.yaw));
      this.target.input.steer = Math.max(-1, Math.min(1, -off * 1.6));
      this.target.input.handbrake = false;
      if (this.phase === 'accel') this.target.input.throttle = 0.85;
      else if (this.phase === 'coast') this.target.input.throttle = 0;
      else this.target.input.throttle = Math.abs(this.target.speed) > 1.5 ? -1 : 0;
    } else if (this.fallback) {
      const off = Math.atan2(Math.sin(want - this.fbYaw), Math.cos(want - this.fbYaw));
      this.fbYaw += Math.max(-1.4 * dt, Math.min(1.4 * dt, off * 1.6 * dt));
      if (this.phase === 'accel') this.fbSpeed = Math.min(18, this.fbSpeed + 6 * dt);
      else if (this.phase === 'coast') this.fbSpeed = Math.max(0, this.fbSpeed - 1.2 * dt);
      else this.fbSpeed = Math.max(0, this.fbSpeed - 9 * dt);
      this.fbX += Math.sin(this.fbYaw) * this.fbSpeed * dt;
      this.fbZ += Math.cos(this.fbYaw) * this.fbSpeed * dt;
      this.fallback.position.set(this.fbX, 0, this.fbZ);
      this.fallback.rotation.y = this.fbYaw;
    }
  }

  private checkGap() {
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) return;
    const tp = { x: 0, z: 0 };
    if (!this.targetPos(tp)) return;
    const gap = Math.hypot(pv.position.x - tp.x, pv.position.z - tp.z);
    this.gap = gap;
    if (gap >= GAP_MIN && gap <= GAP_MAX) {
      this.hold = Math.min(HOLD_GOAL, this.hold + 0.1);
      this.lostT = 0;
    } else if (gap < GAP_MIN) {
      if (gap < RAM_D && this.ramCd <= 0) {
        this.ramCd = 2;
        this.hold = Math.max(0, this.hold - 10);
        try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
        this.game.hud.toast('RAMMED!', 'Gap under 3 m - hold -10 s, +15 heat');
        try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_003.ogg', { volume: 0.5 }); } catch { /* optional */ }
      }
    } else if (gap > LOST_D) {
      this.lostT += 0.1;
      if (this.lostT > 5) {
        this.lostT = 0; this.hold = 0;
        this.game.hud.toast('LOST HIM!', 'Too far for 5 s - hold reset');
      }
    } else this.lostT = Math.max(0, this.lostT - 0.1);
    if (this.hold >= HOLD_GOAL) {
      this.wins++;
      this.active = false;
      if (this.arch) this.arch.visible = false;
      this.clearTarget();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tail-light tag' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tail-light-tag', text: `30 s in the gap - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `+${PAY.gig} dollars - you read his brake lights`);
      this.setHud('');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    this.ramCd = Math.max(0, this.ramCd - d);
    if (this.active) {
      this.drive(d);
      const tp = { x: 0, z: 0 };
      if (this.targetPos(tp)) { this.blip.x = tp.x; this.blip.z = tp.z; this.game.frameBlips.push(this.blip); }
      this.gapAcc += d;
      if (this.gapAcc >= 0.1) { this.gapAcc = 0; this.checkGap(); }
      if (this.active) {
        const what = this.phase === 'brake' ? 'HE IS BRAKING' : this.phase === 'accel' ? 'HE IS GOING' : 'COASTING';
        const gapTxt = this.gap < 0 ? '-' : `${this.gap.toFixed(1)} m`;
        this.setHud(`TAIL LIGHTS - ${what} - gap ${gapTxt} (5-10 m) - hold ${Math.floor(this.hold)}/${HOLD_GOAL}s`);
      }
    } else {
      this.blip.x = SX; this.blip.z = SZ;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 < 64) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'tail-light-tag', x: SX, y: 1, z: SZ, r: 8, priority: 5, vehicleOk: true,
            label: `Shadow the TAIL car - hold 5-10 m for ${HOLD_GOAL} s, +${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud(`TAIL LIGHT TAG - match his brake, not his speed - +${PAY.gig} dollars`);
        } else {
          (this.game as any).interact?.offer({
            id: 'tail-light-tag-closed', x: SX, y: 1, z: SZ, r: 8, priority: 3, vehicleOk: true,
            label: `Tail-Light Tag - closed, opens ${OPEN_H}:00`,
            act: () => this.game.hud.toast('TAIL LIGHT TAG', `Runs ${OPEN_H}:00-${CLOSE_H}:00`),
          });
          this.setHud('');
        }
      } else this.setHud('');
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hold: this.hold,
      gap: this.gap, phase: this.phase, wins: this.wins, open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearTarget();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    for (const m of this.matsOwned) m.dispose();
    this.ring.remove();
    this.cones.dispose();
    this.hud?.remove();
    delete (this.game as any).tailLightTag;
  }
}
