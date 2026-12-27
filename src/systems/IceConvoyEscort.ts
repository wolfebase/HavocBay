/**
 * S2088 - Ice Convoy Escort: brake early, the ice brakes late.
 * The fun is a convoy on ice: braking late slides the trucks past the next
 * gap, so you brake a full truck-length early and steer with the slide, and
 * a truck that clips a barrier stops the whole convoy. Verified at build
 * time: game.spawnVehicle / game.removeVehicle (core/Game.ts), game.vehicles,
 * game.hud.region, Vehicle.input / .position / .yaw / .speed, city.heightAt.
 * If spawning fails, local merged trucks from mats stand in (R1). Hours
 * 09:00-17:00 on the airfield service ice sheet at (880,-200), 12 m off the
 * service road line. One vehicleOk interact.offer dressed with a gantry,
 * crates and an ICE neon. Escort 3 trucks through 4 gaps in 5 minutes pays
 * PAY.gig; a barrier hit or a gap miss costs 10 s. Gap checks run at 10 Hz
 * only while a run is live; camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 880, CZ = -200;                 // ice sheet centre / anchor
const NEAR = 300, OPEN_H = 9, CLOSE_H = 17, TOTAL_S = 300;
const START_X = 848, FINISH_X = 930;       // route runs east along z = CZ
const GAPS = [868, 884, 900, 916];         // gap x positions
const GAP_Z = [-206, -194, -206, -194];    // alternating gap centres
const GAP_HALF = 3.2, BARRIER_HALF = 4.6;  // pass window / barrier window
const SHEET_W = 104, SHEET_D = 28;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

interface Truck { v: Vehicle | null; mesh: THREE.Mesh | null; x: number; z: number; gap: number; done: boolean; halted: boolean; }

export class IceConvoyEscort implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private groundY = 0;
  private ring: InstHandle | null = null;
  private gapRings: InstHandle[] = [];
  private hoops: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 9 };
  private playerTruck: Vehicle | null = null;
  private fallbackTruck: THREE.Mesh | null = null;
  private trucks: Truck[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private passes = 0; private misses = 0; private hits = 0;
  private haltT = 0; private checkAcc = 0; private slideT = 0;
  private convoySpeed = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).iceConvoyEscort = this;
    this.group.name = 'ice-convoy-escort';
    game.gfx.scene.add(this.group);
    try { const y = game.city?.heightAt?.(CX, CZ); if (typeof y === 'number' && Number.isFinite(y)) this.groundY = y; } catch { /* flat */ }
    this.buildSheet();
    this.buildDressing();
    this.ensurePlayerTruck();
    this.ring = inst.add('ring', { x: CX, y: this.groundY + 0.07, z: CZ, scale: 3, color: 0x7fd8ff, owner: this.group });
    for (let i = 0; i < GAPS.length; i++) {
      this.gapRings.push(inst.add('ringThin', { x: GAPS[i], y: this.groundY + 0.07, z: GAP_Z[i], scale: GAP_HALF + 0.6, color: 0x7fd8ff, owner: this.group }));
    }
    this.hoops = inst.batch('hoop', GAPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(GAP_HALF + 1.4, GAP_HALF + 1.4, GAP_HALF + 1.4) });
    for (let i = 0; i < GAPS.length; i++) {
      _q.setFromAxisAngle(_up, Math.PI / 2); _p.set(GAPS[i], this.groundY + 0.1, GAP_Z[i]);
      _m.compose(_p, _q, _s); this.hoops.setMatrixAt(i, _m);
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, passes: this.passes, misses: this.misses, hits: this.hits, timeLeft: Math.max(0, Math.ceil(this.left)), trucks: this.trucks.length, playerTruck: !!this.playerTruck, open: this.open(), wins: this.wins };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildSheet() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z)); };
    put(new THREE.BoxGeometry(SHEET_W, 0.12, SHEET_D), 0x9fd4e8, CX, this.groundY + 0.06, CZ); // ice sheet
    put(new THREE.BoxGeometry(SHEET_W, 0.05, 1.1), 0xdff4ff, CX, this.groundY + 0.13, CZ);      // centre lane shine
    for (let i = 0; i < 8; i++) put(new THREE.BoxGeometry(2.2, 0.05, SHEET_D - 4), 0xbfe6f5, CX - SHEET_W / 2 + 8 + i * 13, this.groundY + 0.13, CZ); // skate lanes
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const sheet = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.1 }));
    sheet.name = 'ice-sheet'; sheet.receiveShadow = true; sheet.castShadow = false; sheet.userData.hero = true;
    this.group.add(sheet);
  }

  private buildDressing() {
    props.add(this.group, 'gantry', { x: CX, z: CZ - 12, rotY: 0, text: 'ICE CONVOY', color: 0x35b6ff });
    props.add(this.group, 'neon', { x: CX, y: this.groundY + 4.2, z: CZ - 8, text: 'ICE', color: 0x35b6ff });
    props.add(this.group, 'crates', { x: CX - 14, z: CZ - 12, rotY: 0.2 });
    props.add(this.group, 'crates', { x: CX + 16, z: CZ + 12, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: CX - 18, z: CZ + 12, rotY: 0.3, color: 0x35b6ff });
    props.add(this.group, 'lamp', { x: CX - 10, z: CZ - 12 });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ - 12, rotY: Math.PI });
    for (let i = 0; i < GAPS.length; i++) { // barrier pair leaves the gap open
      props.add(this.group, 'barrier', { x: GAPS[i], z: GAP_Z[i] - BARRIER_HALF - 1, rotY: Math.PI / 2, color: 0xd8322a });
      props.add(this.group, 'barrier', { x: GAPS[i], z: GAP_Z[i] + BARRIER_HALF + 1, rotY: Math.PI / 2, color: 0xd8322a });
    }
  }

  private truckKind(): string {
    for (const k of ['truck', 'delivery', 'van', 'suv']) if (k in VEHICLE_SPECS) return k;
    return Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }

  private makeFallbackTruck(x: number, z: number): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, px: number, py: number, pz: number) => { parts.push(coloured(geo.toNonIndexed(), color).translate(px, py, pz)); };
    put(new THREE.BoxGeometry(4.6, 1.1, 2.2), 0x2a6fd8, 0, 0.75, 0);          // cab + box body (length along x)
    put(new THREE.BoxGeometry(1.4, 0.9, 2.0), 0x1c2229, -1.6, 1.5, 0);         // cab
    for (const [wx, wz] of [[-1.7, 1.05], [-1.7, -1.05], [1.7, 1.05], [1.7, -1.05]] as const)
      put(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).rotateX(Math.PI / 2), 0x14181c, wx, 0.42, wz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(4.6, 1.1, 2.2), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    if (merged) this.myGeos.push(merged);
    mesh.name = 'ice-truck-fallback'; mesh.castShadow = false;
    mesh.position.set(x, this.groundY, z); mesh.rotation.y = -Math.PI / 2;
    this.group.add(mesh);
    return mesh;
  }

  private ensurePlayerTruck() {
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        this.playerTruck = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(START_X, this.groundY + 0.9, CZ), Math.PI / 2, 0x35b6ff);
        this.playerTruck.input.handbrake = true; this.playerTruck.input.throttle = 0; this.playerTruck.input.steer = 0;
        return;
      }
    } catch { this.playerTruck = null; }
    this.fallbackTruck = this.makeFallbackTruck(START_X, CZ);
  }

  start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    this.clearTrucks();
    this.active = true; this.left = TOTAL_S; this.passes = 0; this.misses = 0; this.hits = 0;
    this.haltT = 0; this.checkAcc = 0; this.slideT = 0; this.convoySpeed = 0;
    const cols = [0xd8322a, 0x2f8f5b, 0xd8b02a];
    for (let i = 0; i < 3; i++) {
      const x = START_X - 14 - i * 12, z = CZ;
      let v: Vehicle | null = null;
      try { if (typeof this.game.spawnVehicle === 'function') { v = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(x, this.groundY + 0.9, z), Math.PI / 2, cols[i]); v.driver = 'ai'; v.input.handbrake = true; } } catch { v = null; }
      this.trucks.push({ v, mesh: v ? null : this.makeFallbackTruck(x, z), x, z, gap: 0, done: false, halted: false });
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'ice-convoy-escort', text: 'Escort 3 trucks through 4 ice gaps - brake a truck-length early' });
    this.game.hud.toast('ICE CONVOY LIVE', `3 trucks, 4 gaps, ${TOTAL_S} s - pays ${PAY.gig} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.setHud('');
    this.clearTrucks();
    this.game.bus.emit('mission', { kind: 'fail', id: 'ice-convoy-escort', text: 'Convoy pulled over on the ice' });
    this.game.hud.toast('CONVOY STOPPED', 'The trucks wait on the ice');
  }

  private finish(won: boolean) {
    const wasActive = this.active; this.active = false; this.setHud('');
    if (!wasActive) return;
    this.clearTrucks();
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'ice convoy escort' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'ice-convoy-escort', text: `3 trucks through 4 gaps - ${this.passes} clean, ${this.misses} misses` });
      this.game.hud.toast('CONVOY DELIVERED!', `All 3 trucks through - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ice-convoy-escort', text: 'Out of time on the ice' });
      this.game.hud.toast('ICE TOO SLOW', `Out of time - ${this.passes} clean gaps, ${this.misses} misses`);
    }
  }

  private penalty(kind: 'barrier' | 'miss') {
    this.left = Math.max(0, this.left - 10);
    if (kind === 'barrier') { this.hits++; this.haltT = 2; this.game.hud.toast('BARRIER HIT!', 'Convoy halted -10 s'); }
    else { this.misses++; this.game.hud.toast('GAP MISSED!', 'Brake a truck-length early -10 s'); }
  }

  private clearTrucks() {
    for (const t of this.trucks) {
      if (t.mesh) { this.group.remove(t.mesh); t.mesh.geometry.dispose(); }
      if (t.v && !t.v.destroyed && this.game.player?.vehicle !== t.v) {
        try { t.v.input.throttle = 0; t.v.input.steer = 0; t.v.input.handbrake = true; this.game.removeVehicle(t.v); } catch { /* gone */ }
      }
    }
    this.trucks.length = 0;
  }

  private steerTo(v: Vehicle, tx: number, tz: number, throttle: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const off = Math.atan2(dx, dz) - (v.yaw ?? 0);
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = throttle; v.input.handbrake = false;
  }

  private stepConvoy(d: number) {
    // Player speed sets the pace; on ice the convoy's lane lags the player's steering.
    const pv = this.game.player.vehicle ?? null;
    const nearPlayer = pv && Math.abs(pv.position.z - CZ) < SHEET_D / 2 && pv.position.x > START_X - 20 && pv.position.x < FINISH_X + 20;
    let target = 5.5;
    if (nearPlayer) target = Math.max(0, Math.min(9, Math.abs(pv.speed ?? 0)));
    if (this.haltT > 0) { this.haltT -= d; target = 0; }
    this.convoySpeed += (target - this.convoySpeed) * Math.min(1, d * 1.4);
    const braking = pv && (pv.input.throttle < -0.3 || pv.input.handbrake) && Math.abs(pv.speed ?? 0) > 6;
    if (braking) this.slideT = Math.min(1.6, this.slideT + d); else this.slideT = Math.max(0, this.slideT - d * 2);
    const leadZ = nearPlayer ? THREE.MathUtils.clamp(pv.position.z, CZ - 9, CZ + 9) : CZ;
    for (const t of this.trucks) {
      if (t.done) { if (t.v && !t.v.destroyed) { t.v.input.throttle = 0; t.v.input.steer = 0; t.v.input.handbrake = true; } continue; }
      const behind = this.trucks.indexOf(t) * 12;
      const leadX = this.trucks[0] ? this.trucks[0].x : START_X;
      const tx = Math.max(t.x + 1, leadX - behind - 2); // ghosts keep spacing, advance east
      t.x = Math.min(FINISH_X + 4, t.x + this.convoySpeed * d);
      // Ice slide: while braking late, the lane follows the old line (slide), then catches up.
      const follow = this.slideT > 0.25 ? 0.35 : 2.2;
      t.z += (leadZ - t.z) * Math.min(1, d * follow);
      if (t.v && !t.v.destroyed) {
        const dist = Math.hypot(tx - t.v.position.x, t.z - t.v.position.z);
        this.steerTo(t.v, t.x + 3, t.z, this.convoySpeed > 0.4 ? (dist > 3 ? 0.75 : 0.3) : 0);
        if (this.convoySpeed <= 0.4) { t.v.input.throttle = 0; t.v.input.handbrake = true; }
      } else if (t.mesh) {
        t.mesh.position.set(t.x, this.groundY, t.z);
        t.mesh.rotation.y = -Math.PI / 2 + (leadZ - t.z) * 0.04;
      }
      if (t.x >= FINISH_X + 2) t.done = true;
    }
  }

  private checkGaps() { // 10 Hz, only while live
    for (const t of this.trucks) {
      if (t.done || t.gap >= GAPS.length) continue;
      const px = t.v && !t.v.destroyed ? t.v.position.x : t.x;
      const pz = t.v && !t.v.destroyed ? t.v.position.z : t.z;
      if (px >= GAPS[t.gap]) {
        const off = Math.abs(pz - GAP_Z[t.gap]);
        if (off <= GAP_HALF) { this.passes++; if (this.passes === 1) this.game.hud.toast('GAP CLEAR!', 'Steer with the slide - keep it clean'); }
        else if (off <= BARRIER_HALF) this.penalty('miss');
        else this.penalty('barrier');
        t.gap++;
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (camFar && !this.active) { this.setHud(''); return; }
    this.ring?.setVisible(!this.active && this.open());
    for (let i = 0; i < this.gapRings.length; i++) {
      const leadGap = this.trucks[0]?.gap ?? 0;
      this.gapRings[i].setColor(this.active ? (i < leadGap ? 0x3cdc5a : 0xffd23f) : 0x7fd8ff);
    }
    if (!this.active) {
      if (this.open() && !this.game.dead && this.game.player) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - CZ) < 16) {
          (this.game as any).interact?.offer({
            id: 'ice-convoy-start', x: CX, y: this.groundY + 1, z: CZ, r: 16, priority: 4, vehicleOk: true,
            label: `Escort 3 ice trucks through 4 gaps - pays ${PAY.gig} dollars`,
            act: () => this.start(),
          });
          this.setHud('ICE CONVOY - brake a truck-length early');
          return;
        }
      }
      this.setHud('');
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.finish(false); return; }
    if (this.game.dead) { this.stop(); return; }
    this.stepConvoy(d);
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkGaps(); }
    const next = this.trucks[0]?.gap ?? 0;
    const target = next < GAPS.length ? { x: GAPS[next], z: GAP_Z[next] } : { x: FINISH_X, z: CZ };
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.frameBlips.push(this.blip);
    const braking = this.game.player.vehicle && (this.game.player.vehicle.input.throttle < -0.3 || this.game.player.vehicle.input.handbrake);
    this.setHud(`${this.passes}/12 gaps - ${Math.ceil(this.left)}s - ${this.haltT > 0 ? 'CONVOY HALTED' : braking && this.slideT > 0.25 ? 'SLIDING - STEER IT' : 'BRAKE EARLY'}`);
    if (this.trucks.every((t) => t.done)) this.finish(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearTrucks();
    if (this.playerTruck && !this.playerTruck.destroyed && this.game.player?.vehicle !== this.playerTruck) {
      try { this.game.removeVehicle(this.playerTruck); } catch { /* gone */ }
    }
    this.playerTruck = null;
    if (this.fallbackTruck) { this.group.remove(this.fallbackTruck); this.fallbackTruck = null; }
    this.ring?.remove(); this.ring = null;
    for (const h of this.gapRings) h.remove(); this.gapRings.length = 0;
    if (this.hoops) { for (const h of this.hoops.handles) h.remove(); this.hoops = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).iceConvoyEscort;
  }
}
