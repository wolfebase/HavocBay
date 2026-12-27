/**
 * S168 - The Isla Fortuna hill climb. A 2-lap, 8-checkpoint race up Radar Hill
 * Road on Isla Fortuna. Checkpoints are sampled at runtime from the graded
 * 'Radar Hill Road' entry in city.rural.roads (falling back to 8 straight
 * checkpoints from the bridge end (-410, 1752) to the airstrip (-450, 1982)
 * if that road is missing). Press E at the start gantry for a 10 dollar entry
 * (a race car is issued if you are on foot). Three AI rivals use the existing
 * Driver path via traffic.adopt, a countdown, a live position HUD, tyre-wall
 * barriers on the hairpins, a gold beam over the next checkpoint and floodlights
 * at dusk. 1st pays 300-600 dollars scaled by best lap, 2nd 150, 3rd 75;
 * cutting a checkpoint or hitting a wall costs 10 dollars and resets to the
 * last checkpoint. Best total persists in localStorage 'havocbay-hillclimb'.
 * Open 08:00-19:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch } from '../render/SharedInst';

const START = { x: -410, z: 1752 };
const ENTRY = 10;
const LAPS = 2;
const CP_R = 15;
const WALL_FORCE = 90; // force/mass for a wall penalty (cf. GrandPrix)
const RECORD_KEY = 'havocbay-hillclimb';
const RIVALS: { kind: string; cruise: number; color: number }[] = [
  { kind: 'race', cruise: 22, color: 0xe23b2e },
  { kind: 'sports', cruise: 20, color: 0x2456d6 },
  { kind: 'muscle', cruise: 18, color: 0x2fa84f },
];

interface Cp { x: number; y: number; z: number }
interface Rival { v: Vehicle; next: number; lap: number; done: boolean; base: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class IslandHillClimb implements System {
  private group = new THREE.Group();
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private rings!: InstBatch;
  private beam!: THREE.Mesh; private beamMat!: THREE.MeshBasicMaterial;
  private lights!: THREE.Mesh; private lightsMat!: THREE.MeshBasicMaterial;
  private flood!: THREE.PointLight;
  private phase: 'idle' | 'countdown' | 'racing' | 'done' = 'idle';
  private next = 1; private lap = 1; private raceTime = 0; private lapStart = 0;
  private countT = 0; private lastCount = 4;
  private bestLap = 0;
  private rivals: Rival[] = [];
  private spawned: Vehicle | null = null;
  private wallCool = 0; private cutCool = 0; private wallPending = false;
  private record = { bestTotal: 0, bestLap: 0, wins: 0 };
  private wasVisible = false;
  private pts: Cp[] = []; // index 0 = start/finish, 1..8 = checkpoints
  private readonly mat = new THREE.Matrix4(); private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(); private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3(); private readonly tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).islandHillClimb = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.deriveCheckpoints();
    this.buildKit(); this.buildRings(); this.buildBeam();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.flood.position.set(START.x, this.ground(START.x, START.z) + 9, START.z); this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => this.abort(false));
    game.bus.on('playerExitVehicle', () => { if (this.phase !== 'idle') this.abort(false); });
    game.bus.on('vehicleDestroyed', (e) => { if (this.phase !== 'idle' && this.game.player.vehicle === e.vehicle) this.abort(false); });
    game.bus.on('impact', (e) => {
      // Record only: no Rapier body calls here (re-entrant during physics).
      // The penalty/reset is applied in update(), after the physics step.
      if (this.phase === 'racing' && e.vehicle === this.game.player.vehicle && e.vehicle.spec.mass > 0
        && e.force / e.vehicle.spec.mass >= WALL_FORCE && this.wallCool <= 0) this.wallPending = true;
    });
    try {
      const s = JSON.parse(localStorage.getItem(RECORD_KEY) ?? '{}') as Partial<typeof this.record>;
      if (typeof s.bestTotal === 'number' && s.bestTotal > 0) this.record.bestTotal = s.bestTotal;
      if (typeof s.bestLap === 'number' && s.bestLap > 0) this.record.bestLap = s.bestLap;
      if (typeof s.wins === 'number' && s.wins > 0) this.record.wins = s.wins;
    } catch { /* records unavailable */ }
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      position: this.phase === 'racing' || this.phase === 'countdown' ? this.position() : 0,
      laps: this.lap, next: this.next, raceTime: +this.raceTime.toFixed(1),
      bestLap: +this.bestLap.toFixed(1), rivals: this.rivals.length, checkpoints: this.pts.length - 1,
      open: this.open() };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  /** 8 checkpoints along Radar Hill Road; straight-line fallback to the airstrip. */
  private deriveCheckpoints() {
    let cps: Cp[] = [];
    try {
      const road = this.game.city.rural?.roads.find((r) => r.name === 'Radar Hill Road');
      if (road && road.pts.length >= 32) {
        for (let k = 0; k < 8; k++) {
          const i = Math.round(((k + 1) / 9) * (road.pts.length - 1));
          const [x, y, z] = road.pts[i];
          cps.push({ x, y, z });
        }
      }
    } catch { cps = []; }
    if (cps.length !== 8) {
      cps = [];
      for (let k = 0; k < 8; k++) {
        const t = (k + 1) / 9;
        const x = START.x + (-450 - START.x) * t, z = START.z + (1982 - START.z) * t;
        cps.push({ x, y: this.ground(x, z), z });
      }
    }
    this.pts = [{ x: START.x, y: this.ground(START.x, START.z), z: START.z }, ...cps];
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const sy = this.pts[0].y;
    const first = this.pts[1];
    const dx = first.x - START.x, dz = first.z - START.z;
    const len = Math.hypot(dx, dz) || 1;
    const px = -dz / len, pz = dx / len; // perpendicular (road half ~4.5 m)
    const yaw = Math.atan2(-dz, dx); // local +X along travel
    // Start gantry across the road at the bridge end.
    for (const s of [-1, 1]) {
      const x = START.x + px * 6 * s, z = START.z + pz * 6 * s, y = this.ground(x, z);
      parts.push(part(new THREE.BoxGeometry(0.4, 5.4, 0.4), x, y + 2.7, z, 0, 0, 0, 0x2b3038));
      parts.push(part(new THREE.BoxGeometry(1.2, 1.2, 1.2), x, y + 5.6, z, 0, 0, 0, 0xffd23f));
    }
    parts.push(part(new THREE.BoxGeometry(13.6, 1.4, 0.6), START.x, sy + 5.6, START.z, 0, yaw, 0, 0x123a4d));
    parts.push(part(new THREE.BoxGeometry(13.6, 0.5, 0.66), START.x, sy + 4.75, START.z, 0, yaw, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.06, 11), START.x, sy + 0.06, START.z, 0, yaw, 0, 0xffffff));
    // Floodlight masts beside the gantry.
    for (const s of [-1, 1]) {
      const x = START.x + px * 8.5 * s, z = START.z + pz * 8.5 * s, y = this.ground(x, z);
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.16, 8, 7), x, y + 4, z, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.6, 0.5, 0.5), x, y + 8.1, z, 0, yaw, 0, 0xffe9b0));
    }
    // Tyre-wall barriers on both sides of every checkpoint hairpin (visual;
    // the impact penalty in update() handles actual wall hits).
    for (let i = 1; i < this.pts.length; i++) {
      const cp = this.pts[i], prev = this.pts[i - 1];
      const lx = cp.x - prev.x, lz = cp.z - prev.z, ll = Math.hypot(lx, lz) || 1;
      const qx = -lz / ll, qz = lx / ll, ly = Math.atan2(-lz, lx);
      for (const s of [-1, 1]) {
        const x = cp.x + qx * 6.5 * s, z = cp.z + qz * 6.5 * s;
        parts.push(part(new THREE.BoxGeometry(4.4, 0.55, 0.8), x, this.ground(x, z) + 0.28, z, 0, ly, 0, (i + (s > 0 ? 1 : 0)) % 2 ? 0xc22a22 : 0xf2f0e8));
      }
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
    kit.name = 'hillclimb-kit'; this.group.add(kit);
    // Countdown lights: one mesh, shared colour (red while counting, green at GO).
    const lp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) lp.push(part(new THREE.SphereGeometry(0.42, 12, 8), START.x + px * (-4 + i * 4), sy + 5.6, START.z + pz * (-4 + i * 4), 0, 0, 0, 0xffffff));
    this.lightsMat = new THREE.MeshBasicMaterial({ color: 0x333333 });
    this.lights = new THREE.Mesh(mergeGeometries(lp, false)!, this.lightsMat);
    this.lights.name = 'hillclimb-lights'; this.group.add(this.lights);
  }

  private buildRings() {
    const n = this.pts.length - 1;
    // shared hoops (one draw for every hoop in the city): radius 5.2 = 1 m kind x 5.2
    this.rings = inst.batch('hoop', n, { owner: this.group, base: new THREE.Matrix4().makeScale(5.2, 5.2, 5.2) });
    this.rings.name = 'hillclimb-rings';
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < n; i++) this.setRing(i, this.pts[i + 1], 1, 0x8a8f96);
  }
  private setRing(i: number, cp: Cp, s: number, hex: number) {
    const a = this.pts[i], b = this.pts[Math.min(i + 2, this.pts.length - 1)]; // the hoop stands (kind faces +z): turn it to the road
    this.euler.set(0, Math.atan2(b.x - a.x, b.z - a.z), 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(cp.x, cp.y + 0.7, cp.z); this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl); this.rings.setMatrixAt(i, this.mat);
    this.rings.setColorAt(i, this.tmp.setHex(hex));
  }
  private buildBeam() {
    this.beamMat = new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.16, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5.2, 34, 20, 1, true), this.beamMat);
    this.beam.visible = false; this.beam.renderOrder = 3;
    this.group.add(this.beam);
  }

  private progress(next: number, lap: number, x: number, z: number): number {
    let done = (lap - 1) * this.lapLength();
    for (let i = 1; i < next; i++) done += Math.hypot(this.pts[i].x - this.pts[i - 1].x, this.pts[i].z - this.pts[i - 1].z);
    const from = this.pts[next === 0 ? this.pts.length - 1 : next - 1], to = this.pts[next];
    const leg = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    return done + leg * Math.min(1, Math.max(0, 1 - Math.hypot(to.x - x, to.z - z) / leg));
  }
  private lapLength(): number {
    let l = 0;
    for (let i = 1; i < this.pts.length; i++) l += Math.hypot(this.pts[i].x - this.pts[i - 1].x, this.pts[i].z - this.pts[i - 1].z);
    return l + Math.hypot(this.pts[0].x - this.pts[this.pts.length - 1].x, this.pts[0].z - this.pts[this.pts.length - 1].z);
  }
  private position(): number {
    const pv = this.game.player.vehicle; if (!pv) return 1;
    const pp = this.progress(this.next, this.lap, pv.position.x, pv.position.z);
    let rank = 1;
    for (const r of this.rivals) {
      if (r.done) { rank++; continue; }
      if (!r.v.destroyed && this.game.vehicles.includes(r.v) && this.progress(r.next, r.lap, r.v.position.x, r.v.position.z) > pp) rank++;
    }
    return Math.min(4, rank);
  }

  private start() {
    const g = this.game;
    if (g.player.cash < ENTRY) { g.bus.emit('toast', { big: 'HILL CLIMB', small: `Entry is ${ENTRY} dollars` }); return; }
    g.bus.emit('cash', { amount: -ENTRY, reason: 'hill climb entry' });
    this.next = 1; this.lap = 1; this.raceTime = 0; this.lapStart = 0; this.bestLap = 0;
    this.countT = 3.6; this.lastCount = 4; this.phase = 'countdown';
    this.wallCool = 0; this.cutCool = 0; this.wallPending = false; this.rivals = [];
    const first = this.pts[1];
    const dx = first.x - START.x, dz = first.z - START.z, len = Math.hypot(dx, dz) || 1;
    const ux = dx / len, uz = dz / len, px = -uz, pz = ux;
    const yaw = Math.atan2(dx, dz);
    // Player car: use the current one, or issue a race car at the gantry.
    let pv = g.player.vehicle;
    if (!pv || pv.destroyed) {
      const v = g.spawnVehicle('race', new THREE.Vector3(START.x - ux * 8, this.ground(START.x - ux * 8, START.z - uz * 8) + 0.9, START.z - uz * 8), yaw, 0xffd23f);
      v.input.handbrake = true; this.spawned = v;
      g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
      pv = v;
    }
    pv.input.handbrake = true;
    // Rivals behind the player, staggered across the road.
    RIVALS.forEach((r, i) => {
      const back = 16 + i * 7, side = (i % 2 === 0 ? 3.5 : -3.5);
      const x = START.x - ux * back + px * side, z = START.z - uz * back + pz * side;
      const v = g.spawnVehicle(r.kind, new THREE.Vector3(x, this.ground(x, z) + 0.9, z), yaw, r.color);
      v.input.handbrake = true;
      this.rivals.push({ v, next: 1, lap: 1, done: false, base: r.cruise });
    });
    this.beam.visible = false;
    g.bus.emit('mission', { kind: 'start', id: 'hill-climb', text: 'RADAR HILL CLIMB' });
    g.hud?.toast('RADAR HILL CLIMB!', `${LAPS} laps · 8 checkpoints · ${ENTRY} dollars entry`, 3);
    this.setHud('');
  }
  private launch() {
    this.phase = 'racing';
    for (const r of this.rivals) {
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.adopt(r.v, 0.9);
      d.cruise = r.base; d.lane = 2.2; d.obeySignals = false; d.civilian = false;
      d.goal = new THREE.Vector3(this.pts[r.next].x, 0, this.pts[r.next].z);
    }
    this.lapStart = 0;
    const cp = this.pts[this.next];
    this.beam.position.set(cp.x, cp.y + 17, cp.z); this.beam.visible = true;
  }
  private updateRivals(dt: number) {
    for (const r of this.rivals) {
      if (r.done) continue;
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) { r.done = true; continue; }
      const cp = this.pts[r.next];
      if (Math.hypot(cp.x - r.v.position.x, cp.z - r.v.position.z) < CP_R) {
        if (r.next === 0) {
          r.lap++;
          if (r.lap > LAPS) { r.done = true; continue; }
        }
        r.next = r.next >= this.pts.length - 1 ? 0 : r.next + 1;
        const d = this.game.traffic.drivers.get(r.v);
        if (d) d.goal = new THREE.Vector3(this.pts[r.next].x, 0, this.pts[r.next].z);
      }
    }
    // Gentle rubber-band: cruise only, never a teleport.
    const pv = this.game.player.vehicle; if (!pv || pv.destroyed) return;
    const pp = this.progress(this.next, this.lap, pv.position.x, pv.position.z);
    for (const r of this.rivals) {
      if (r.done || r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.drivers.get(r.v); if (!d) continue;
      const gap = pp - this.progress(r.next, r.lap, r.v.position.x, r.v.position.z);
      const target = Math.abs(gap) < 12 ? r.base : r.base * (1 + Math.max(-0.12, Math.min(0.22, gap * 0.0035)));
      d.cruise += (target - d.cruise) * Math.min(1, dt * 2);
    }
  }
  /** Reset the player car to the last cleared checkpoint, facing the next one. */
  private resetToLast() {
    const pv = this.game.player.vehicle; if (!pv) return;
    const from = this.pts[this.next === 0 ? this.pts.length - 1 : this.next - 1];
    const to = this.pts[this.next];
    const yaw = Math.atan2(to.x - from.x, to.z - from.z);
    pv.body.setTranslation({ x: from.x, y: this.ground(from.x, from.z) + 1.0, z: from.z }, true);
    pv.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), true);
    pv.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    pv.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  private penalize(reason: string) {
    this.game.bus.emit('cash', { amount: -10, reason: 'hill climb penalty' });
    this.game.hud?.toast('PENALTY -10 dollars', reason);
    this.resetToLast();
  }
  /** Returns true when the final lap was completed (finish() ran and cleaned up). */
  private completeLap(): boolean {
    const t = this.raceTime - this.lapStart; this.lapStart = this.raceTime;
    if (!this.bestLap || t < this.bestLap) this.bestLap = t;
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'hill-climb', text: `Lap ${this.lap} done in ${t.toFixed(1)}s` });
    this.game.hud?.toast(`LAP ${this.lap} DONE`, `${t.toFixed(1)}s${this.lap < LAPS ? ' · back up the hill' : ''}`, 2.5);
    this.lap++;
    if (this.lap > LAPS) { this.finish(); return true; }
    this.next = 1;
    const cp = this.pts[1];
    this.beam.position.set(cp.x, cp.y + 17, cp.z);
    return false;
  }
  private finish() {
    const pos = this.position();
    const best = this.bestLap;
    const prize = pos === 1 ? (best < 60 ? 600 : best < 75 ? 525 : best < 90 ? 450 : best < 120 ? 375 : 300)
      : pos === 2 ? 150 : pos === 3 ? 75 : 0;
    const isRecord = prize > this.record.bestTotal;
    if (isRecord) this.record.bestTotal = prize;
    if (best > 0 && (this.record.bestLap === 0 || best < this.record.bestLap)) this.record.bestLap = best;
    if (pos === 1) this.record.wins++;
    try { localStorage.setItem(RECORD_KEY, JSON.stringify(this.record)); } catch { /* storage unavailable */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'hill-climb', text: `Radar Hill Climb - ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} in ${this.raceTime.toFixed(1)}s` });
    if (prize > 0) this.game.bus.emit('cash', { amount: prize, reason: 'hill climb prize' });
    this.game.shake = Math.max(this.game.shake, 0.02);
    this.game.hud?.toast(pos === 1 ? `HILL CLIMB WINNER +${prize} dollars` : `HILL CLIMB +${prize} dollars`,
      `${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} · ${this.raceTime.toFixed(1)}s · best lap ${best.toFixed(1)}s${isRecord ? ' · NEW RECORD!' : ''}`, 4);
    this.cleanup();
  }
  private cleanup() {
    this.phase = 'idle'; this.next = 1; this.lap = 1; this.raceTime = 0;
    this.wallCool = 0; this.cutCool = 0; this.wallPending = false;
    for (const r of this.rivals) {
      this.game.traffic.release(r.v);
      if (this.game.vehicles.includes(r.v)) this.game.removeVehicle(r.v);
    }
    this.rivals = [];
    if (this.spawned && this.game.vehicles.includes(this.spawned)) {
      if (this.game.player.vehicle === this.spawned) this.game.player.exit();
      this.game.removeVehicle(this.spawned);
    }
    this.spawned = null;
    this.beam.visible = false;
    this.lightsMat.color.setHex(0x333333);
    this.hud.style.opacity = '0'; this.lastHud = '';
    this.setHint('');
  }
  private abort(announce: boolean) {
    if (this.phase === 'idle') return;
    if (announce) this.game.hud?.toast('HILL CLIMB ABORTED', '', 2);
    this.game.bus.emit('mission', { kind: 'fail', id: 'hill-climb', text: 'aborted' });
    this.cleanup();
  }
  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setHud(text: string) { if (text === this.lastHud) return; this.lastHud = text; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const nearStart = this.dist(START.x, START.z) < 600;
    const vis = nearStart || this.phase !== 'idle';
    this.rings.visible = this.phase !== 'idle'; // no gates over the road without a run
    if (this.wasVisible !== vis) { this.wasVisible = vis; this.group.visible = vis; if (!vis && this.phase === 'idle') this.setHint(''); }
    this.flood.intensity = g.gfx.night * 90;
    if (this.phase === 'idle') {
      if (!vis || g.dead || g.autopilot.active) { this.setHint(''); return; }
      const atGantry = this.dist(START.x, START.z) < 16;
      if (atGantry && this.open()) {
        this.setHint(`E - RADAR HILL CLIMB · ${ENTRY} dollars · ${LAPS} laps · 8 checkpoints${this.record.bestTotal ? ` · BEST PRIZE ${this.record.bestTotal}` : ''}`);
        if (g.input.pressed('KeyE')) this.start();
      } else this.setHint(atGantry ? 'HILL CLIMB - CLOSED (08:00-19:00)' : '');
      return;
    }
    if (g.input.pressed('KeyX')) { this.abort(true); return; }
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed || g.dead) { this.abort(false); return; }
    this.wallCool = Math.max(0, this.wallCool - dt); this.cutCool = Math.max(0, this.cutCool - dt);
    if (this.phase === 'countdown') {
      pv.input.handbrake = true; // hold the grid until GO (Game overwrites it from Space every frame)
      this.countT -= dt;
      const n = Math.ceil(this.countT);
      if (n !== this.lastCount && n >= 0) { this.lastCount = n; if (n > 0) g.shake = Math.max(g.shake, 0.008); }
      this.lightsMat.color.setHex(this.countT > 0 ? 0xff2a22 : 0x35e07a);
      this.setHud(this.countT > 0 ? `RADAR HILL CLIMB\n${n}` : 'GO!');
      if (this.countT <= -0.5) { this.lightsMat.color.setHex(0x35e07a); this.launch(); }
      return;
    }
    this.raceTime += dt;
    this.updateRivals(dt);
    // Wall penalty recorded in the impact handler, applied here (post-physics).
    if (this.wallPending) {
      this.wallPending = false; this.wallCool = 3;
      this.penalize('Wall hit - reset to last checkpoint');
      return;
    }
    // Cutting: touching a checkpoint two or more ahead before the next one.
    if (this.cutCool <= 0) {
      for (let k = 2; k <= 3; k++) {
        const idx = (this.next + k) % this.pts.length;
        const cp = this.pts[idx];
        if (Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z) < 10) { this.cutCool = 5; this.penalize('Checkpoint cut - reset to last checkpoint'); break; }
      }
      if (this.cutCool > 0) return;
    }
    const cp = this.pts[this.next];
    if (Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z) < CP_R) {
      if (this.next === 0) { if (this.completeLap()) return; }
      else {
        this.next = this.next >= this.pts.length - 1 ? 0 : this.next + 1;
        const nextCp = this.pts[this.next];
        this.beam.position.set(nextCp.x, nextCp.y + 17, nextCp.z);
        g.bus.emit('mission', { kind: 'checkpoint', id: 'hill-climb', text: `Checkpoint ${this.next === 0 ? 8 : this.next}/8` });
        (g as any).fx?.emit?.('exhaust', new THREE.Vector3(cp.x, cp.y + 1, cp.z), { intensity: 0.6 });
      }
    }
    // Checkpoint rings + beam only near the course (perf gate).
    const nearCourse = this.dist(START.x, START.z) < 600 || Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z) < 600;
    if (nearCourse) {
      const pulse = 1 + Math.sin(g.time * 5) * 0.08;
      for (let i = 0; i < this.pts.length - 1; i++) {
        const idx = i + 1;
        const done = this.lap > 1 || idx < this.next;
        this.setRing(i, this.pts[idx], idx === this.next ? pulse : 1, idx === this.next ? 0xffd23f : done ? 0x4a5058 : 0xffffff);
      }
      if (this.rings.instanceMatrix) this.rings.instanceMatrix.needsUpdate = true;
      if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
      this.beamMat.opacity = 0.13 + Math.sin(g.time * 5) * 0.05;
    }
    const d = Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z);
    if (d < 300) g.frameBlips.push({ x: cp.x, z: cp.z, color: '#ffd23f' });
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const pos = this.position();
      this.setHud(`RADAR HILL CLIMB · LAP ${Math.min(this.lap, LAPS)}/${LAPS} · ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'}/4\nCHECKPOINT ${this.next === 0 ? 8 : this.next}/8 · ${Math.round(d)} m · ${this.raceTime.toFixed(1)}s · BEST LAP ${this.bestLap ? this.bestLap.toFixed(1) + 's' : '--'}\nX to abort`);
    }
  }
}
