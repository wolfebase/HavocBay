import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';

const FX = -138, FZ = 381; // own front + load pad: west strip of the Sunset Shore park, 15.5 m from the MARKET door ring (-123, 377)
// Ramps run westward in the strip x -155..-141 (west of the market hall at x >= -135), so decks and landings never enter the hall.
const UNLOAD_X = FX, UNLOAD_Z = FZ + 13;
const DECK_HALF = 1.35;
const RACE_TIME = 180;
const MIN_SPEED = 14, FAST_SPEED = 18;
const OPEN_H = 11, CLOSE_H = 19;

interface RampDef { x: number; z: number; yaw: number; name: string; }
interface RampState {
  def: RampDef; dir: THREE.Vector3; done: boolean;
  phase: 'idle' | 'air' | 'settled';
  airT: number; entrySpeed: number; flatCool: number; passed: boolean;
}
interface CargoState {
  v: Vehicle; slot: number; state: 'staged' | 'loaded' | 'dropped' | 'unloaded';
  shift: number; shiftVel: number;
}
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _pos = new THREE.Vector3();
const _q = new THREE.Quaternion();

export class FlatbedFlipRace implements System {
  static anchor = { x: FX, z: FZ, r: 55 };
  private group = new THREE.Group();
  private activeGroup = new THREE.Group(); // ramps + load pad props: only while a race is live
  private signMat = mats.unique({ color: 0x5e4426, emissive: 0xff8c1a, emissiveIntensity: 0.6, roughness: 0.6 });
  private ramps: RampState[] = [];
  private cols: RAPIER.Collider[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private flatbed: Vehicle | null = null;
  private ring: InstHandle | null = null;
  private landRing: InstHandle | null = null;
  private loadRings: InstHandle[] = [];
  private unloadRing: InstHandle | null = null;
  private cones: ReturnType<typeof inst.batch> | null = null;
  private cargo: CargoState[] = [];
  private phase: 'load' | 'race' | 'unload' = 'load';
  private prevYaw = 0;
  private yawRate = 0;
  private unloadHold = 0;
  private dropped = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: FX, z: FZ, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private cur = 0;
  private flips = 0;
  private earned = 0;
  private prevGrounded = true;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).flatbedFlipRace = this;
    this.group.name = 'flatbed-flip-race';
    this.game.gfx.scene.add(this.group);
    this.ramps = [
      { def: { x: -142, z: 348, yaw: -Math.PI / 2, name: 'North ramp' }, dir: new THREE.Vector3(-1, 0, 0), done: false, phase: 'idle', airT: 0, entrySpeed: 0, flatCool: 0, passed: false },
      { def: { x: -142, z: 369, yaw: -Math.PI / 2, name: 'West ramp' }, dir: new THREE.Vector3(-1, 0, 0), done: false, phase: 'idle', airT: 0, entrySpeed: 0, flatCool: 0, passed: false },
      { def: { x: -144, z: 380, yaw: -Math.PI / 4, name: 'Diagonal ramp' }, dir: new THREE.Vector3(-Math.SQRT1_2, 0, Math.SQRT1_2), done: false, phase: 'idle', airT: 0, entrySpeed: 0, flatCool: 0, passed: false },
      { def: { x: -142, z: 390, yaw: -Math.PI / 2, name: 'South ramp' }, dir: new THREE.Vector3(-1, 0, 0), done: false, phase: 'idle', airT: 0, entrySpeed: 0, flatCool: 0, passed: false },
    ];
    this.activeGroup.name = 'flatbed-flip-race-active';
    this.activeGroup.visible = false;
    this.game.gfx.scene.add(this.activeGroup);
    this.buildRamps();
    this.buildLoadPad();
    this.buildFront();
    this.ring = inst.add('ring', { x: FX, y: 0.06, z: FZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.landRing = inst.add('ringThin', { x: FX, y: 0.06, z: FZ - 9, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.unloadRing = inst.add('ring', { x: UNLOAD_X, y: 0.06, z: UNLOAD_Z, scale: 4, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private addColor(g: THREE.BufferGeometry, hex: number) {
    const c = new THREE.Color(hex);
    const n = g.getAttribute('position').count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private buildRamps() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (x: number, y: number, z: number, w: number, h: number, d: number, yaw: number, pitch: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, yaw, 0, 'YXZ'));
      g.applyQuaternion(q);
      g.translate(x, y, z);
      parts.push(this.addColor(g, hex));
    };
    for (const r of this.ramps) {
      const d = r.def;
      const pitch = Math.atan2(1.7, 6.2);
      const cx = d.x + r.dir.x * 3.1, cz = d.z + r.dir.z * 3.1;
      push(cx, 0.85, cz, 4.2, 0.32, 7.2, d.yaw, pitch, 0xd8541e);
      // side skirts + legs
      for (const s of [-1, 1]) {
        push(cx + (r.dir.z * s) * 2.15, 0.85, cz + (-r.dir.x * s) * 2.15, 0.35, 0.9, 7.2, d.yaw, pitch, 0x22262b);
        push(d.x + r.dir.x * 0.4 + r.dir.z * s * 1.7, 0.45, d.z + r.dir.z * 0.4 - r.dir.x * s * 1.7, 0.5, 0.9, 0.5, 0, 0, 0x8a8f96);
        push(d.x + r.dir.x * 6.6 + r.dir.z * s * 1.7, 0.45, d.z + r.dir.z * 6.6 - r.dir.x * s * 1.7, 0.5, 0.9, 0.5, 0, 0, 0x8a8f96);
      }
      // landing pad
      const lx = d.x + r.dir.x * 10.5, lz = d.z + r.dir.z * 10.5;
      push(lx, 0.07, lz, 5, 0.14, 5, d.yaw, 0, 0x3cdc5a);
      const geo = mergeGeometries(parts.splice(0), false);
      if (geo) { this.geos.push(geo); const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 })); mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.activeGroup.add(mesh); }
    }
  }

  private buildRampColliders() {
    this.removeRampColliders();
    const pitch = Math.atan2(1.7, 6.2);
    for (const r of this.ramps) {
      const d = r.def;
      const cx = d.x + r.dir.x * 3.1, cz = d.z + r.dir.z * 3.1;
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-pitch, d.yaw, 0, 'YXZ'));
      try {
        const col = this.game.world.createCollider(
          RAPIER.ColliderDesc.cuboid(2.1, 0.16, 3.6).setTranslation(cx, 0.85, cz).setRotation(q).setFriction(0.9),
        );
        this.cols.push(col);
      } catch { /* physics unavailable: landing detection still works */ }
    }
  }

  private removeRampColliders() {
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private buildFront() {
    // At rest: only this FLATBED sign + the 2.5 m ring at the load pad (FX, FZ).
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.6, 0.12), mats.std({ color: 0x5e4426, roughness: 0.8 }));
    post.position.set(FX, 0.8, FZ - 2.8); post.name = 'flatbed-sign-post';
    this.group.add(post);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.3), this.signMat);
    sign.position.set(FX, 1.6, FZ - 2.72); sign.name = 'flatbed-sign';
    this.group.add(sign);
  }

  private buildLoadPad() {
    props.add(this.activeGroup, 'lamp', { x: FX - 9, z: FZ - 4, color: 0xffd27a });
    props.add(this.activeGroup, 'lamp', { x: FX - 9, z: FZ + 4, color: 0xffd27a });
    props.add(this.activeGroup, 'crates', { x: FX - 10, z: FZ + 9, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.activeGroup, 'barrels', { x: FX - 8, z: FZ + 10, rotY: -0.2, color: 0xc8432a });
    this.cones = inst.batch(prop('coneUnit'), 4, { owner: this.activeGroup, base: new THREE.Matrix4().makeScale(0.5, 0.5, 0.5) });
    const m = new THREE.Matrix4();
    const corners: [number, number][] = [[FX - 9, FZ - 6], [FX + 4, FZ - 6], [FX - 9, FZ + 6], [FX + 4, FZ + 6]];
    corners.forEach(([x, z], i) => this.cones!.setMatrixAt(i, m.makeTranslation(x, 0.4, z)));
  }

  private spawnFlatbed() {
    const kind = 'delivery-flat' in VEHICLE_SPECS ? 'delivery-flat' : ('truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck');
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(FX, 0.9, FZ), 0, 0x2a6fd8);
      v.input.handbrake = true;
      this.flatbed = v;
      this.prevYaw = v.yaw;
    } catch { /* no flatbed this load: ramps still run */ }
  }

  private spawnCargo() {
    for (const c of this.cargo) if (!c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    this.cargo.length = 0; this.loadRings.forEach((h) => h.remove()); this.loadRings.length = 0;
    const kinds = ['sedan', 'sports', 'muscle', 'suv'];
    const defs: { dz: number; color: number; slot: number }[] = [
      { dz: -4.5, color: 0xd8121f, slot: -2.3 }, { dz: 4.5, color: 0x2ecc71, slot: 2.3 },
    ];
    defs.forEach((d, i) => {
      try {
        const kind = kinds[i % kinds.length] in VEHICLE_SPECS ? kinds[i % kinds.length] : 'sedan';
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(FX, 0.9, FZ + d.dz), 0, d.color);
        v.input.handbrake = true;
        this.cargo.push({ v, slot: d.slot, state: 'staged', shift: 0, shiftVel: 0 });
        this.loadRings.push(inst.add('ringThin', { x: FX, y: 0.06, z: FZ + d.dz, scale: 3, color: 0x3cdc5a, owner: this.group }));
      } catch { /* staged car missing: race can still run on flips */ }
    });
  }

  busy() { return this.active; }

  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private loadedCount() { return this.cargo.filter((c) => c.state === 'loaded').length; }

  private removeRaceVehicles() {
    for (const c of this.cargo) if (!c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    this.cargo.length = 0;
    this.loadRings.forEach((h) => h.remove()); this.loadRings.length = 0;
    if (this.flatbed && !this.flatbed.destroyed && this.game.player.vehicle !== this.flatbed) { try { this.game.removeVehicle(this.flatbed); } catch { /* gone */ } }
    this.flatbed = null;
  }

  private teardownRace() {
    this.activeGroup.visible = false;
    this.removeRampColliders();
    this.removeRaceVehicles();
    if (this.ring) this.ring.setVisible(false);
    if (this.landRing) this.landRing.setVisible(false);
    if (this.unloadRing) this.unloadRing.setVisible(false);
  }

  private startRace() {
    if (this.active) return;
    if (!this.flatbed || this.flatbed.destroyed) this.spawnFlatbed();
    if (!this.cargo.length || this.cargo.some((c) => c.v.destroyed)) this.spawnCargo();
    this.buildRampColliders();
    this.activeGroup.visible = true;
    this.ramps.forEach((r) => { r.done = false; r.phase = 'idle'; r.airT = 0; r.passed = false; r.flatCool = 0; });
    this.active = true; this.phase = 'load'; this.timeLeft = RACE_TIME; this.cur = 0; this.flips = 0; this.earned = 0;
    this.dropped = 0; this.unloadHold = 0; this.yawRate = 0;
    if (this.flatbed) this.prevYaw = this.flatbed.yaw;
    this.prevGrounded = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'flatbed-flip-race', text: 'Load 2 cars on the flatbed, then flip 4 ramps and unload' });
    this.game.hud.toast('LOAD THE FLATBED', this.game.player.vehicle === this.flatbed ? 'Drive slowly over each green-ringed car' : 'Get in the flatbed first');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(FX, 1, FZ) });
  }

  private finishRace(kept: number) {
    this.active = false;
    this.teardownRace();
    this.setHud('');
    const amount = kept >= 2 ? PAY.score : kept === 1 ? PAY.gig : PAY.petty;
    this.game.bus.emit('cash', { amount, reason: 'flatbed load finish' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'flatbed-flip-race' });
    this.game.hud.toast('LOAD DELIVERED', `+${amount} dollars - ${kept}/2 cars kept, ${this.flips}/4 flips`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(FX, 1, FZ) });
  }

  private endRace(ok: boolean) {
    if (ok) { this.finishRace(this.loadedCount()); return; }
    this.active = false;
    this.teardownRace();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'flatbed-flip-race' });
    this.game.hud.toast('TIME UP', `${this.flips}/4 flips - ${this.earned} dollars banked`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pay(amount: number, reason: string) {
    this.earned += amount;
    this.game.bus.emit('cash', { amount, reason });
  }

  private loadCargo(c: CargoState) {
    if (!this.flatbed || c.v.destroyed) return;
    try {
      c.v.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
      c.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      c.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    c.state = 'loaded'; c.shift = 0; c.shiftVel = 0;
    this.game.hud.toast('LOADED', `${this.loadedCount()}/2 on the flatbed - corner gently`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: c.v.position });
    if (this.loadedCount() >= this.cargo.length && this.cargo.length) {
      this.phase = 'race';
      this.game.hud.toast('LOAD SECURE', 'Flip all 4 ramps in the flatbed - hard corners slide the load');
    }
  }

  private setDynamic(c: CargoState, x: number, y: number, z: number, yaw: number) {
    try {
      c.v.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      c.v.body.setTranslation({ x, y, z }, true);
      c.v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      c.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      c.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    c.v.input.handbrake = true;
    c.v.syncMesh();
  }

  private dropCargo(c: CargoState) {
    if (!this.flatbed) return;
    const f = this.flatbed;
    const side = c.shift >= 0 ? 1 : -1;
    _fwd.set(0, 0, 1).applyQuaternion(f.quaternion); _right.set(1, 0, 0).applyQuaternion(f.quaternion);
    this.setDynamic(c, f.position.x + _right.x * side * 2.8 + _fwd.x * c.slot, Math.max(0.9, f.position.y + 0.4), f.position.z + _right.z * side * 2.8 + _fwd.z * c.slot, f.yaw);
    c.state = 'dropped'; c.shiftVel = 0; this.dropped++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('LOAD OFF THE EDGE', 'Car lost - 10 seconds off the clock');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: c.v.position });
    if (this.timeLeft <= 0) this.endRace(false);
  }

  private unloadCargo(c: CargoState) {
    c.state = 'unloaded';
    this.setDynamic(c, UNLOAD_X + c.slot, 0.9, UNLOAD_Z + 2.5, 0);
  }

  private carryUpdate(dt: number) {
    const f = this.flatbed;
    if (!f || f.destroyed || !dt) return;
    let d = f.yaw - this.prevYaw;
    while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
    this.prevYaw = f.yaw;
    this.yawRate += (Math.max(-2.5, Math.min(2.5, d / dt)) - this.yawRate) * 0.35;
    _fwd.set(0, 0, 1).applyQuaternion(f.quaternion);
    _right.set(1, 0, 0).applyQuaternion(f.quaternion);
    for (const c of this.cargo) {
      if (c.state !== 'loaded' || c.v.destroyed || !c.v.body.isValid()) continue;
      if (this.phase !== 'load') {
        c.shiftVel += -this.yawRate * Math.abs(f.speed) * dt * 0.9;
        c.shiftVel *= Math.max(0, 1 - 1.1 * dt);
        c.shift += c.shiftVel * dt;
        if (Math.abs(c.shift) > 1.05) { this.dropCargo(c); continue; }
      }
      _pos.set(f.position.x + _right.x * c.shift * DECK_HALF + _fwd.x * c.slot, f.position.y + 1.05, f.position.z + _right.z * c.shift * DECK_HALF + _fwd.z * c.slot);
      try {
        c.v.body.setNextKinematicTranslation(_pos);
        c.v.body.setNextKinematicRotation(_q.copy(f.quaternion));
      } catch { /* body gone */ }
      c.v.syncMesh();
      c.v.mesh.position.copy(_pos); c.v.mesh.quaternion.copy(f.quaternion);
    }
  }

  private updateLoad(dt: number) {
    this.carryUpdate(dt);
    const f = this.flatbed;
    if (!f || f.destroyed || this.game.player.vehicle !== f) {
      this.setHud(`LOAD ${this.loadedCount()}/${this.cargo.length || 2} - GET IN THE FLATBED`);
      this.loadRings.forEach((h, i) => h.setVisible(this.cargo[i]?.state === 'staged'));
      return;
    }
    for (const c of this.cargo) {
      if (c.state !== 'staged' || c.v.destroyed) continue;
      const dx = c.v.position.x - f.position.x, dz = c.v.position.z - f.position.z;
      if (Math.abs(f.speed) < 6 && dx * dx + dz * dz < 30.25) this.loadCargo(c);
    }
    this.loadRings.forEach((h, i) => h.setVisible(this.cargo[i]?.state === 'staged'));
    const next = this.cargo.find((c) => c.state === 'staged');
    if (next) { this.blip.x = next.v.position.x; this.blip.z = next.v.position.z; this.blip.color = '#3cdc5a'; this.game.frameBlips.push(this.blip); }
    this.setHud(`LOAD ${this.loadedCount()}/${this.cargo.length || 2} - SLOW (<6 m/s) OVER EACH GREEN RING`);
  }

  private updateUnload(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRace(false); return; }
    this.carryUpdate(dt);
    const f = this.flatbed;
    const dx = (f?.position.x ?? 999) - UNLOAD_X, dz = (f?.position.z ?? 999) - UNLOAD_Z;
    if (f && !f.destroyed && Math.abs(f.speed) < 2.5 && dx * dx + dz * dz < 20.25) {
      this.unloadHold += dt;
      if (this.unloadHold >= 1.5) {
        for (const c of this.cargo) if (c.state === 'loaded') this.unloadCargo(c);
        this.finishRace(this.cargo.filter((c) => c.state === 'unloaded').length);
        return;
      }
    } else this.unloadHold = Math.max(0, this.unloadHold - dt * 2);
    this.blip.x = UNLOAD_X; this.blip.z = UNLOAD_Z; this.blip.color = '#3cdc5a'; this.game.frameBlips.push(this.blip);
    if (this.unloadRing) this.unloadRing.set(UNLOAD_X, 0.06, UNLOAD_Z, 4 + Math.sin(this.game.time * 4) * 0.4);
    this.setHud(`UNLOAD ${this.loadedCount()} CAR${this.loadedCount() === 1 ? '' : 'S'} - STOP IN GREEN RING - ${Math.ceil(this.timeLeft)}s`);
  }

  private scoreFlip(r: RampState, speed: number) {
    let amount: number = PAY.petty;
    if (speed > FAST_SPEED) amount *= 2;
    const wanted = (this.game as any).wanted?.level ?? this.game.wanted?.level ?? 0;
    if (wanted > 0) amount = Math.round(amount * 1.25);
    r.done = true; this.flips++;
    this.pay(amount, `${r.def.name} flip${speed > FAST_SPEED ? ' - fast' : ''}${wanted > 0 ? ' - wanted bonus' : ''}`);
    this.game.hud.toast('FLIPPED!', `+${amount} dollars${speed > FAST_SPEED ? ' (double speed)' : ''}${wanted > 0 ? ' (wanted +25%)' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(r.def.x, 1, r.def.z) });
    if (this.flips >= 4) {
      if (this.loadedCount() > 0) { this.phase = 'unload'; this.unloadHold = 0; this.game.hud.toast('ALL FOUR FLIPPED', 'Stop in the green unload ring to drop the load'); }
      else this.finishRace(0);
      return;
    }
    this.cur = this.ramps.findIndex((x) => !x.done);
  }

  private flatPenalty(r: RampState) {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('FLAT LANDING', 'No airtime - 10 seconds off the clock');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: new THREE.Vector3(r.def.x, 1, r.def.z) });
    if (this.timeLeft <= 0) this.endRace(false);
  }

  private updateRace(dt: number, v: Vehicle | null) {
    this.carryUpdate(dt);
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRace(false); return; }
    const r = this.ramps[this.cur];
    if (!r || !v || v.destroyed) { this.setHud(`FLIP RACE ${this.flips}/4 - ${Math.floor(this.timeLeft)}s - GET IN THE FLATBED`); return; }
    if (this.game.player.vehicle !== this.flatbed) {
      this.setHud(`FLIP RACE ${this.flips}/4 - LOAD ${this.loadedCount()}/2 - GET BACK IN THE FLATBED`);
      return;
    }
    const pos = v.position;
    const grounded = (v as any).grounded ?? 0;
    const airborne = grounded === 0;
    const local = (pos.x - r.def.x) * r.dir.x + (pos.z - r.def.z) * r.dir.z;
    const side = Math.abs((pos.x - r.def.x) * -r.dir.z + (pos.z - r.def.z) * r.dir.x);
    const nearRamp = side < 4.5 && local > -3 && local < 11;
    if (airborne && this.prevGrounded && nearRamp && local > 2 && r.phase === 'idle') {
      r.phase = 'air'; r.airT = 0; r.entrySpeed = Math.abs(v.speed); r.passed = false;
    } else if (airborne && r.phase === 'air') {
      r.airT += dt;
    } else if (!airborne && r.phase === 'air') {
      // landed
      const ok = r.airT >= 0.35 && v.upright > 0.4 && r.entrySpeed > MIN_SPEED && local > 5;
      if (ok) this.scoreFlip(r, r.entrySpeed);
      else if (local > 5) { this.game.hud.toast('NO FLIP', r.entrySpeed <= MIN_SPEED ? `Too slow - need over ${MIN_SPEED} m/s` : 'Land on your wheels!'); }
      r.phase = 'settled';
    } else if (!airborne && r.phase === 'idle' && nearRamp && local > 8 && !r.passed) {
      r.passed = true;
      if (r.flatCool <= 0) { r.flatCool = 3; this.flatPenalty(r); }
    }
    for (const x of this.ramps) if (x.flatCool > 0) x.flatCool -= dt;
    this.prevGrounded = !airborne;
    const mm = Math.floor(this.timeLeft / 60), ss = Math.floor(this.timeLeft % 60);
    const shifting = this.cargo.some((c) => c.state === 'loaded' && Math.abs(c.shift) > 0.55);
    this.setHud(`FLIP RACE ${this.flips}/4 - ${r.def.name} - over ${MIN_SPEED} m/s - LOAD ${this.loadedCount()}/2${shifting ? ' - SHIFTING!' : ''} - ${mm}:${String(ss).padStart(2, '0')}`);
    // markers on current ramp
    if (this.ring) this.ring.set(r.def.x, 0.06, r.def.z, 3.5 + Math.sin(this.game.time * 4) * 0.3);
    if (this.landRing) this.landRing.set(r.def.x + r.dir.x * 10.5, 0.06, r.def.z + r.dir.z * 10.5, 3);
    this.blip.x = r.def.x; this.blip.z = r.def.z; this.blip.color = '#ff8c1a';
    this.game.frameBlips.push(this.blip);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - FX) ** 2 + (cam.z - FZ) ** 2 > 260 * 260;
    this.group.visible = !far;
    if (this.active) {
      if (this.phase === 'load') { this.updateLoad(dt); if (this.ring) this.ring.setVisible(false); if (this.landRing) this.landRing.setVisible(false); if (this.unloadRing) this.unloadRing.setVisible(false); }
      else if (this.phase === 'unload') { this.updateUnload(dt); if (this.ring) this.ring.setVisible(false); if (this.landRing) this.landRing.setVisible(false); if (this.unloadRing) this.unloadRing.setVisible(true); this.loadRings.forEach((h) => h.setVisible(false)); }
      else { this.updateRace(dt, this.game.player.vehicle ?? null); if (this.ring) this.ring.setVisible(true); if (this.landRing) this.landRing.setVisible(true); if (this.unloadRing) this.unloadRing.setVisible(false); this.loadRings.forEach((h) => h.setVisible(false)); }
      return;
    }
    if (far || this.game.dead) { this.setHud(''); return; }
    // At rest: only the FLATBED sign + 2.5 m ring at the pad; ramps, load pad, flatbed and cargo are live-only.
    this.activeGroup.visible = false;
    if (this.ring) { this.ring.set(FX, 0.06, FZ, 2.5); this.ring.setVisible(true); }
    if (this.landRing) this.landRing.setVisible(false);
    if (this.unloadRing) this.unloadRing.setVisible(false);
    this.loadRings.forEach((h) => h.setVisible(false));
    if (!this.open()) {
      this.setHud(`FLIP RACE ${OPEN_H}:00-${CLOSE_H}:00 - closed now`);
      return;
    }
    this.setHud('');
    const p = this.game.player.position;
    if ((p.x - FX) ** 2 + (p.z - FZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'flatbed-flip-race', x: FX, y: 1, z: FZ, r: 6, priority: 3, vehicleOk: true,
        label: `Start Flip Race - load 2 cars, flip 4 ramps, unload, +${PAY.score} dollars`,
        act: () => this.startRace(),
      });
    }
    this.blip.x = FX; this.blip.z = FZ; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);
  }

  debug() { return { active: this.active, visible: this.group.visible, flips: this.flips, timeLeft: Math.round(this.timeLeft), phase: this.phase, loaded: this.loadedCount(), dropped: this.dropped }; }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.cargo) if (!c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    this.cargo.length = 0;
    if (this.flatbed && !this.flatbed.destroyed && this.game.player.vehicle !== this.flatbed) this.game.removeVehicle(this.flatbed);
    this.flatbed = null;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.ring?.remove(); this.landRing?.remove();
    this.loadRings.forEach((h) => h.remove()); this.loadRings.length = 0;
    this.unloadRing?.remove(); this.cones?.dispose();
    this.signMat.dispose();
    this.hud?.remove(); this.lastHud = '';
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.activeGroup);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    delete (this.game as any).flatbedFlipRace;
  }
}
