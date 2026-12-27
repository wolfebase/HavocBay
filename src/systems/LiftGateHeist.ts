import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Lift Gate Heist: steal the dump truck, ride the brake and the pitch, drop 4 loads into the bins.
// The fun is a falling gate: holding the brake builds nose-down squat (pitch). Release inside the
// sweet band and the gate drops the load into the bin. Release too early and it spills on the road;
// hold too long and it overshoots the bin. Speed over 6 m/s at the drop spills it too.

const ROAD_Z = 164; // road centre (z = multiple of 82, road runs along x)
const SX = 356; // activity centre: north pavement of the road
const CZ = 152; // 12 m off the road centre
const BIN_X = [338, 348, 358, 368]; // bins along the pavement
const RUN_S = 240;
const SWEET_LO = 0.07, SWEET_HI = 0.16;
const _fwd = new THREE.Vector3();
const _m = new THREE.Matrix4();

function tintedBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, c = new THREE.Color(color), arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class LiftGateHeist implements System {
  static anchor = { x: SX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: CZ, color: '#ff9f1c', size: 9 };
  private rings: InstHandle[] = [];
  private fills: THREE.Mesh[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private fly: InstBatch | null = null;
  private disposed = false;

  private active = false;
  private truck: Vehicle | null = null;
  private loadGroup: THREE.Group | null = null;
  private gatePivot: THREE.Group | null = null;
  private gateOpen = 0;
  private dropped = 0;
  private idx = 0;
  private timeLeft = RUN_S;
  private loadReady = false;
  private reloadT = 0;
  private brakeTime = 0;
  private wasBraking = false;
  private prevSpeed = 0;
  private pitch = 0;
  private checkAcc = 0;
  private flying: { t: number; fromX: number; fromY: number; fromZ: number; toX: number; toZ: number; outcome: 'hit' | 'miss' | 'spill' | 'early' | 'over' } | null = null;
  private fallbackTruck: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).liftGateHeist = this;
    this.group.name = 'lift-gate-heist';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'Caught - the heist is over'); });
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: SX, z: ROAD_Z, rotY: Math.PI / 2, text: 'LIFT GATE', color: 0xff9f1c });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: CZ, text: 'DROP', color: 0xff9f1c });
    props.add(this.group, 'cones', { x: SX - 11, z: CZ, rotY: Math.PI / 2, color: 0xff7a1a });
    props.add(this.group, 'cones', { x: SX + 11, z: CZ, rotY: -Math.PI / 2, color: 0xff7a1a });
    props.add(this.group, 'crates', { x: 344, z: CZ - 2, rotY: 0.3, color: 0xd8a24a });
    props.add(this.group, 'pallets', { x: 372, z: CZ - 2, rotY: -0.2, color: 0x8a6a40 });
    props.add(this.group, 'lamp', { x: SX + 1, z: CZ - 2 });
    props.add(this.group, 'barrels', { x: 340, z: CZ - 2, color: 0x3a7ab8 });
    for (let i = 0; i < BIN_X.length; i++) this.buildBin(i);
    this.fly = inst.batch('box', 6, { owner: this.group, color: 0xd8a24a });
    this.fly.visible = false;
  }

  private buildBin(i: number) {
    const x = BIN_X[i], parts: THREE.BufferGeometry[] = [];
    parts.push(tintedBox(2.6, 0.18, 2.6, 0, 0.09, 0, 0x2e4a66));
    parts.push(tintedBox(2.6, 1.0, 0.16, 0, 0.59, -1.22, 0x3f6a94));
    parts.push(tintedBox(2.6, 1.0, 0.16, 0, 0.59, 1.22, 0x3f6a94));
    parts.push(tintedBox(0.16, 1.0, 2.6, -1.22, 0.59, 0, 0x3f6a94));
    parts.push(tintedBox(0.16, 1.0, 2.6, 1.22, 0.59, 0, 0x3f6a94));
    parts.push(tintedBox(2.7, 0.12, 2.7, 0, 1.16, 0, 0xff9f1c));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.position.set(x, 0, CZ); mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    const fillParts = [tintedBox(2.0, 0.7, 2.0, 0, 0.45, 0, 0xd8a24a), tintedBox(1.6, 0.6, 1.6, 0, 1.05, 0, 0xb8893a)];
    const fgeo = mergeGeometries(fillParts, false);
    fillParts.forEach((g) => g.dispose());
    if (fgeo) {
      this.myGeos.push(fgeo);
      const fill = new THREE.Mesh(fgeo, mats.std({ vertexColors: true, roughness: 0.8 }));
      fill.position.set(x, 0.1, CZ); fill.visible = false;
      this.group.add(fill); this.fills.push(fill);
    }
    this.rings.push(inst.add('ring', { x, y: 0.06, z: CZ, scale: 2.4, color: i === 0 ? 0xff9f1c : 0x8a8f96, owner: this.group }));
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true; this.dropped = 0; this.idx = 0; this.timeLeft = RUN_S;
    this.loadReady = false; this.reloadT = 1.2; this.brakeTime = 0; this.wasBraking = false; this.flying = null;
    this.fills.forEach((f) => { f.visible = false; });
    this.rings.forEach((r, i) => { r.setColor(i === 0 ? 0xff9f1c : 0x8a8f96); r.setVisible(i === 0); });
    this.spawnTruck();
    this.game.bus.emit('mission', { kind: 'start', id: 'lift-gate-heist', text: 'Drop 4 loads into the bins in 4 minutes - brake, pitch, release' });
    this.game.hud.toast('LIFT GATE HEIST', `Get in the truck - 4 bins, ${RUN_S / 60} minutes, ${PAY.heist} dollars`);
  }

  private spawnTruck() {
    const sv = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    const kind = 'truck' in VEHICLE_SPECS ? 'truck' : 'delivery' in VEHICLE_SPECS ? 'delivery' : null;
    if (typeof sv === 'function' && kind) {
      try {
        const v = sv.call(this.game, kind, new THREE.Vector3(330, 0.9, ROAD_Z), Math.PI / 2, 0xd8641c);
        if (v) { this.truck = v; this.attachLoad(v); return; }
      } catch { /* fall through to prop */ }
    }
    if (!this.fallbackTruck) {
      const parts = [
        tintedBox(2.4, 1.4, 6.4, 0, 1.1, 0.4, 0xd8641c),
        tintedBox(2.2, 1.1, 2.2, 0, 1.0, -3.6, 0x22262c),
        tintedBox(2.4, 0.25, 7.2, 0, 0.35, 0.2, 0x555c66),
      ];
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) {
        this.myGeos.push(geo);
        const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
        mesh.castShadow = false;
        this.fallbackTruck = new THREE.Group();
        this.fallbackTruck.position.set(SX, 0, CZ); this.fallbackTruck.rotation.y = Math.PI / 2;
        this.fallbackTruck.add(mesh); this.group.add(this.fallbackTruck);
      }
    }
  }

  private attachLoad(v: Vehicle) {
    if (this.loadGroup) { this.loadGroup.parent?.remove(this.loadGroup); this.loadGroup = null; }
    const g = new THREE.Group(); g.name = 'lift-gate-load';
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 6; i++) parts.push(tintedBox(1.5, 0.7, 1.1, i % 2 ? 0.45 : -0.45, 1.9 + (i < 2 ? 0 : 0.75), -0.9 - Math.floor(i / 2) * 1.25, i % 2 ? 0xb8893a : 0xd8a24a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const load = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      load.castShadow = false; g.add(load);
    }
    const pivot = new THREE.Group(); pivot.position.set(0, 2.1, -2.45);
    const gateGeo = new THREE.BoxGeometry(2.2, 1.5, 0.14);
    this.myGeos.push(gateGeo);
    const gate = new THREE.Mesh(gateGeo, mats.std({ color: 0x8a4a12, roughness: 0.6, metalness: 0.4 }));
    gate.position.set(0, -0.75, 0); gate.castShadow = false;
    pivot.add(gate); g.add(pivot); this.gatePivot = pivot;
    g.visible = false;
    v.mesh.add(g); this.loadGroup = g; this.gateOpen = 0;
  }

  private stepPitch(d: number) {
    const v = this.truck;
    if (!v || v.destroyed || this.game.player.vehicle !== v || !this.loadReady || this.flying) { this.brakeTime = 0; this.wasBraking = false; this.prevSpeed = 0; return; }
    const braking = v.braking || v.input.handbrake || v.input.throttle < 0;
    const decel = d > 0 ? (this.prevSpeed - Math.abs(v.speed)) / d : 0;
    this.prevSpeed = Math.abs(v.speed);
    const hard = braking && decel > 2.2 && Math.abs(v.speed) > 2;
    if (hard) this.brakeTime += d; else if (this.wasBraking && this.brakeTime >= 0.15) { this.triggerDrop(); this.brakeTime = 0; }
    else if (!hard) this.brakeTime = 0;
    if (this.brakeTime > 1.4) { this.triggerDrop(); this.brakeTime = 0; }
    this.wasBraking = hard;
    const f = v.forward(_fwd);
    const realPitch = Math.asin(Math.max(-1, Math.min(1, f.y)));
    this.pitch = Math.max(0, this.brakeTime * 0.22 - realPitch * 0.25);
  }

  private triggerDrop() {
    const v = this.truck; if (!v || v.destroyed || this.flying || !this.loadReady) return;
    this.loadReady = false;
    if (this.loadGroup) this.loadGroup.visible = false;
    this.gateOpen = 1;
    const f = v.forward(_fwd);
    const fromX = v.position.x - f.x * 2.5, fromZ = v.position.z - f.z * 2.5, fromY = v.position.y + 1.8;
    const binX = BIN_X[this.idx];
    const dz = Math.abs(v.position.x - binX), lat = Math.abs(v.position.z - ROAD_Z);
    let outcome: 'hit' | 'miss' | 'spill' | 'early' | 'over';
    let toX = binX, toZ = CZ;
    if (dz > 9 || lat > 6.5) { outcome = 'miss'; toX = v.position.x; toZ = v.position.z - f.z * 6; }
    else if (Math.abs(v.speed) > 6) { outcome = 'spill'; toX = v.position.x; toZ = v.position.z - f.z * 6; }
    else if (this.pitch < SWEET_LO) { outcome = 'early'; toX = v.position.x; toZ = v.position.z - f.z * 6; }
    else if (this.pitch > SWEET_HI) { outcome = 'over'; toX = binX + 6; toZ = CZ; }
    else outcome = 'hit';
    this.flying = { t: 0, fromX, fromY, fromZ, toX, toZ, outcome };
    if (this.fly) this.fly.visible = true;
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private land() {
    const fl = this.flying; if (!fl) return; this.flying = null;
    if (this.fly) this.fly.visible = false;
    if (fl.outcome === 'hit') {
      this.dropped++; this.idx++;
      const fill = this.fills[this.idx - 1]; if (fill) fill.visible = true;
      this.rings[this.idx - 1]?.setColor(0x3cdc5a);
      this.game.hud.toast(`LOAD ${this.dropped}/4 IN THE BIN`, 'Gate fell on pitch - keep it up');
      if (this.dropped >= 4) { this.finish(true, `All 4 loads banked - +${PAY.heist} dollars`); return; }
      this.rings[this.idx]?.setColor(0xff9f1c);
      this.reloadT = 2.0;
    } else {
      if (fl.outcome === 'miss' || fl.outcome === 'over') { try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ } }
      if (fl.outcome === 'spill') { this.timeLeft -= 10; this.game.hud.toast('SPILLED ON THE ROAD', 'Over 6 m/s - 10 seconds lost'); }
      else if (fl.outcome === 'early') this.game.hud.toast('TOO EARLY', 'Gate fell flat - pitch was low, load spilled');
      else this.game.hud.toast('MISSED THE BIN', 'Wrong spot - +10 heat, load re-hooked');
      this.reloadT = 2.5;
    }
  }

  private finish(win: boolean, msg: string) {
    if (!this.active) return;
    this.active = false; this.flying = null;
    if (this.fly) this.fly.visible = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'lift gate heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lift-gate-heist' });
      this.game.hud.toast('HEIST BANKED', msg);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'lift-gate-heist' });
      this.game.hud.toast('HEIST FAILED', msg);
    }
    this.setHud('');
    this.clearTruck();
  }

  stop() { if (this.active) this.finish(false, 'Heist abandoned - truck left where it stood'); }
  busy(): boolean { return this.active; }

  private clearTruck() {
    if (this.loadGroup) { this.loadGroup.parent?.remove(this.loadGroup); this.loadGroup = null; this.gatePivot = null; }
    if (this.truck && !this.truck.destroyed) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 300 * 300) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearStart = (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.dead;

    if (!this.active) {
      if (nearStart) {
        (this.game as any).interact?.offer({
          id: 'lift-gate-start', x: SX, y: 1, z: CZ, r: 6, priority: 5, vehicleOk: true,
          label: this.isOpen() ? `Lift Gate Heist - 4 drops, ${PAY.heist} dollars` : `Lift Gate Heist - opens 18:00, ${PAY.heist} dollars`,
          act: () => this.start(),
        });
        this.setHud(this.isOpen() ? 'LIFT GATE - brake, pitch, release: 4 bins pay heist money' : 'LIFT GATE - opens 18:00, truck waits till then');
      } else this.setHud('');
      if (dx * dx + dz * dz < 200 * 200) this.game.frameBlips.push(this.blip);
      return;
    }

    // active: timer, reload, gate easing
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the bins stayed empty'); return; }
    if (!this.loadReady && !this.flying) {
      this.reloadT -= dt;
      if (this.reloadT <= 0 && this.truck && !this.truck.destroyed) { this.loadReady = true; if (this.loadGroup) this.loadGroup.visible = true; }
    }
    if (this.gatePivot) {
      const target = this.flying || this.reloadT > 0 ? 1 : 0;
      this.gateOpen += (target - this.gateOpen) * Math.min(1, dt * 10);
      this.gatePivot.rotation.x = -this.gateOpen * 1.7;
    }
    if (this.flying && this.fly) {
      const fl = this.flying; fl.t += dt / 0.7;
      const t = Math.min(1, fl.t);
      for (let i = 0; i < 6; i++) {
        const ox = (i % 2 ? 0.45 : -0.45), oz = -Math.floor(i / 2) * 1.1;
        _m.makeTranslation(fl.fromX + ox + (fl.toX - fl.fromX) * t, fl.fromY + Math.sin(t * Math.PI) * 2.2 - (fl.fromY - 0.5) * t, fl.fromZ + oz + (fl.toZ - fl.fromZ) * t);
        this.fly.setMatrixAt(i, _m);
      }
      if (fl.t >= 1) this.land();
    }
    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.stepPitch(0.1); }

    const binX = BIN_X[Math.min(this.idx, BIN_X.length - 1)];
    this.blip.x = binX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.rings.length; i++) {
      if (i === this.idx) this.rings[i].set(BIN_X[i], 0.06, CZ, 2.4 + Math.sin(this.game.time * 5) * 0.25);
      else if (i < this.dropped) this.rings[i].setVisible(true);
      else this.rings[i].setVisible(false);
    }
    const inTruck = !!this.truck && this.game.player.vehicle === this.truck;
    const pitchWord = this.pitch < SWEET_LO ? 'LOW' : this.pitch <= SWEET_HI ? 'SWEET' : 'HIGH';
    this.setHud(inTruck
      ? `LIFT GATE ${this.dropped}/4 - ${Math.ceil(this.timeLeft)}s - pitch ${this.pitch.toFixed(2)} ${pitchWord} - brake then release`
      : this.loadReady ? `LIFT GATE ${this.dropped}/4 - ${Math.ceil(this.timeLeft)}s - get in the truck` : `LIFT GATE ${this.dropped}/4 - ${Math.ceil(this.timeLeft)}s - next load hooking`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, dropped: this.dropped, idx: this.idx,
      timeLeft: Math.ceil(this.timeLeft), pitch: this.pitch, loadReady: this.loadReady,
      flying: !!this.flying, hasTruck: !!this.truck, open: this.isOpen(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.clearTruck(); }
    if (this.fly) { this.fly.dispose(); this.fly = null; }
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    delete (this.game as any).liftGateHeist;
  }
}
