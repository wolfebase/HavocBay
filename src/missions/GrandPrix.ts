/**
 * S130 - The Havoc Bay Grand Prix. A 14-checkpoint, 3-lap city circuit on the
 * road grid: east along z=0 from (-246,0) to (246,0), north to (246,-123),
 * west to (-246,-123) and back south to the start gantry. Press E at the
 * gantry for a 25 dollar entry (a race car is issued if you are on foot).
 * Three AI rivals use the existing Driver path via traffic.adopt, a countdown,
 * a live position HUD, tyre walls, a finish podium and a cheering crowd.
 * 1st pays 400-800 dollars scaled by best lap, 2nd 150, 3rd 75; a clean lap
 * under 90 s banks +50; cutting a checkpoint or hitting a wall costs 10
 * dollars and resets to the last checkpoint. Best total persists in
 * localStorage 'havocbay-grandprix'. Open 10:00-22:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const START = { x: -246, z: 0 };
const ENTRY = 25;
const LAPS = 3;
const CP_R = 15;
const WALL_FORCE = 90; // force/mass for a wall penalty (cf. StreetRace HEAVY_SEVERITY)
const RECORD_KEY = 'havocbay-grandprix';
// 14 checkpoints after the start line; crossing START again completes a lap.
const CHECKPOINTS: { x: number; z: number }[] = [
  { x: -164, z: 0 }, { x: -82, z: 0 }, { x: 0, z: 0 }, { x: 82, z: 0 }, { x: 164, z: 0 },
  { x: 246, z: 0 }, { x: 246, z: -82 }, { x: 246, z: -111 }, { x: 164, z: -123 },
  { x: 82, z: -123 }, { x: 0, z: -123 }, { x: -82, z: -123 }, { x: -164, z: -123 },
  { x: -246, z: -123 },
];
const POINTS = [START, ...CHECKPOINTS]; // index 0 = start/finish, 1..14 = checkpoints
const RIVALS: { kind: string; cruise: number; color: number }[] = [
  { kind: 'race', cruise: 27, color: 0xe23b2e },
  { kind: 'sports', cruise: 25, color: 0x2456d6 },
  { kind: 'muscle', cruise: 23, color: 0x2fa84f },
];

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

export class GrandPrix implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private rings!: InstBatch;
  private beam!: THREE.Mesh; private beamMat!: THREE.MeshBasicMaterial;
  private crowd!: THREE.InstancedMesh;
  private lights!: THREE.Mesh; private lightsMat!: THREE.MeshBasicMaterial;
  private wallMesh!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private phase: 'idle' | 'countdown' | 'racing' | 'done' = 'idle';
  private next = 1; private lap = 1; private raceTime = 0; private lapStart = 0;
  private countT = 0; private lastCount = 4;
  private bestLap = 0; private lapBonusPaid = 0;
  private rivals: Rival[] = [];
  private spawned: Vehicle | null = null;
  private wallCool = 0; private cutCool = 0; private wallPending = false;
  private record = { bestTotal: 0, bestLap: 0, wins: 0 };
  private wasVisible = false;
  private readonly mat = new THREE.Matrix4(); private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler(); private readonly pos = new THREE.Vector3();
  private readonly scl = new THREE.Vector3(); private readonly tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).grandPrix = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildRings(); this.buildCrowd(); this.buildBeam();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.flood.position.set(START.x, 9, START.z); this.group.add(this.flood);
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
      bestLap: +this.bestLap.toFixed(1), rivals: this.rivals.length, open: this.open() };
  }

  dispose() {
    this.game.gfx.scene.remove(this.group);
    this.rings.dispose();
    if (this.wallMesh) this.wallMesh.geometry.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.wallMesh) m.geometry.dispose(); });
    this.lightsMat.dispose(); this.beamMat.dispose();
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).grandPrix;
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Start gantry across the eastbound road (posts north/south of the centreline).
    for (const z of [-9.5, 9.5]) {
      parts.push(part(new THREE.BoxGeometry(0.4, 5.4, 0.4), START.x, 2.7, z, 0, 0, 0, 0x2b3038));
      parts.push(part(new THREE.BoxGeometry(1.2, 1.2, 1.2), START.x, 5.6, z, 0, 0, 0, 0xffd23f));
    }
    parts.push(part(new THREE.BoxGeometry(0.6, 1.4, 19.6), START.x, 5.6, 0, 0, 0, 0, 0x123a4d));
    parts.push(part(new THREE.BoxGeometry(0.66, 0.5, 19.6), START.x, 4.75, 0, 0, 0, 0, 0xffd23f));
    // Start line + checkered strip across the road.
    parts.push(part(new THREE.BoxGeometry(0.7, 0.06, 18), START.x, 0.06, 0, 0, 0, 0, 0xffffff));
    // Finish podium south of the gantry, three steps, clear of the x = -246 street.
    parts.push(part(new THREE.BoxGeometry(3, 0.9, 3), -229.5, 0.45, 17, 0, 0, 0, 0xc9c9c9));
    parts.push(part(new THREE.BoxGeometry(3, 1.8, 3), -233, 0.9, 17, 0, 0, 0, 0xd8a017));
    parts.push(part(new THREE.BoxGeometry(3, 1.35, 3), -226, 0.68, 17, 0, 0, 0, 0xc23b2e));
    // Tyre walls: own merged mesh, visible only while a race runs, with a gap
    // at every crossing road (x or z within 11 m of a multiple of 82).
    const wallParts: THREE.BufferGeometry[] = [];
    const onCrossing = (v: number) => { const r = ((v % 82) + 82) % 82; return Math.min(r, 82 - r) < 11; };
    const wall = (x: number, z: number, horiz: boolean, i: number) => {
      wallParts.push(part(new THREE.BoxGeometry(horiz ? 4.4 : 0.8, 0.55, horiz ? 0.8 : 4.4), x, 0.28, z, 0, 0, 0, i % 2 ? 0xc22a22 : 0xf2f0e8));
    };
    for (let x = -246; x <= 246; x += 6) {
      if (onCrossing(x)) continue;
      wall(x, -11, true, Math.round(x / 6)); wall(x, 11, true, Math.round(x / 6) + 1);
    }
    for (let z = -123; z <= 0; z += 6) {
      if (onCrossing(z)) continue;
      wall(-257, z, false, Math.round(z / 6)); wall(-235, z, false, Math.round(z / 6) + 1);
      wall(235, z, false, Math.round(z / 6)); wall(257, z, false, Math.round(z / 6) + 1);
    }
    const wallGeo = mergeGeometries(wallParts, false);
    wallParts.forEach((g) => g.dispose());
    if (wallGeo) {
      this.wallMesh = new THREE.Mesh(wallGeo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
      this.wallMesh.name = 'grandprix-walls'; this.wallMesh.castShadow = false; this.wallMesh.visible = false;
      this.group.add(this.wallMesh);
    }
    // Floodlight masts at the gantry.
    for (const [x, z] of [[-256, -12], [-236, 12]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.16, 8, 7), x, 4, z, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.6, 0.5, 0.5), x, 8.1, z, 0, Math.atan2(START.x - x, START.z - z), 0, 0xffe9b0));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
    kit.name = 'grandprix-kit'; this.group.add(kit);
    // Countdown lights: one mesh, shared colour (red while counting, green at GO).
    const lp: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) lp.push(part(new THREE.SphereGeometry(0.42, 12, 8), START.x + 0.4, 5.6, -4 + i * 4, 0, 0, 0, 0xffffff));
    this.lightsMat = mats.uniqueBasic({ color: 0x333333 });
    this.lights = new THREE.Mesh(mergeGeometries(lp, false)!, this.lightsMat);
    this.lights.name = 'grandprix-lights'; this.group.add(this.lights);
  }

  private buildRings() {
    // shared hoops (one draw for every hoop in the city): radius 5.2 = 1 m kind x 5.2
    this.rings = inst.batch('hoop', CHECKPOINTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(5.2, 5.2, 5.2) });
    this.rings.name = 'grandprix-rings';
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CHECKPOINTS.length; i++) this.setRing(i, CHECKPOINTS[i].x, CHECKPOINTS[i].z, 1, 0x8a8f96);
  }
  private setRing(i: number, x: number, z: number, s: number, hex: number) {
    const a = POINTS[i], b = POINTS[(i + 2) % POINTS.length]; // the hoop stands (kind faces +z): turn it to the road
    this.euler.set(0, Math.atan2(b.x - a.x, b.z - a.z), 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, 0.7, z); this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl); this.rings.setMatrixAt(i, this.mat);
    this.rings.setColorAt(i, this.tmp.setHex(hex));
  }
  private buildCrowd() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    const cols = [0xffd23f, 0x2ee6ff, 0xff4fd8, 0x3dff7a, 0xff7a1a, 0xffffff];
    this.crowd = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85 }), 24);
    this.crowd.name = 'grandprix-crowd'; this.crowd.frustumCulled = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 24; i++) this.crowd.setColorAt(i, this.tmp.setHex(cols[i % cols.length]));
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    this.group.add(this.crowd); this.crowd.count = 0; // nobody stands at (0, 0) before the first race
    this.folk = dressPeople(this.crowd, 'casual', { owner: this.crowd, act: 'cheer' });
  }
  private buildBeam() {
    this.beamMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.16, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    this.beam = new THREE.Mesh(new THREE.CylinderGeometry(4.6, 5.2, 34, 20, 1, true), this.beamMat);
    this.beam.position.set(START.x, 17, START.z); this.beam.visible = false; this.beam.renderOrder = 3;
    this.group.add(this.beam);
  }

  /** Progress in metres along the loop (completed legs + fraction of current). */
  private progress(next: number, lap: number, x: number, z: number): number {
    let done = (lap - 1) * this.lapLength();
    for (let i = 1; i < next; i++) done += Math.hypot(POINTS[i].x - POINTS[i - 1].x, POINTS[i].z - POINTS[i - 1].z);
    const from = POINTS[next === 0 ? CHECKPOINTS.length : next - 1], to = POINTS[next];
    const leg = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    return done + leg * Math.min(1, Math.max(0, 1 - Math.hypot(to.x - x, to.z - z) / leg));
  }
  private lapLength(): number {
    let l = 0;
    for (let i = 1; i <= CHECKPOINTS.length; i++) l += Math.hypot(POINTS[i].x - POINTS[i - 1].x, POINTS[i].z - POINTS[i - 1].z);
    return l + Math.hypot(START.x - CHECKPOINTS[CHECKPOINTS.length - 1].x, START.z - CHECKPOINTS[CHECKPOINTS.length - 1].z);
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
    if (g.player.cash < ENTRY) { g.bus.emit('toast', { big: 'GRAND PRIX', small: `Entry is ${ENTRY} dollars` }); return; }
    g.bus.emit('cash', { amount: -ENTRY, reason: 'grand prix entry' });
    this.next = 1; this.lap = 1; this.raceTime = 0; this.lapStart = 0; this.bestLap = 0; this.lapBonusPaid = 0;
    this.countT = 3.6; this.lastCount = 4; this.phase = 'countdown';
    this.wallCool = 0; this.cutCool = 0; this.wallPending = false; this.rivals = [];
    // Player car: use the current one, or issue a race car at the front of the grid.
    let pv = g.player.vehicle;
    if (!pv || pv.destroyed) {
      const v = g.spawnVehicle('race', new THREE.Vector3(START.x - 8, 0.9, START.z + 3), Math.PI / 2, 0xffd23f);
      v.input.handbrake = true; this.spawned = v;
      g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
      pv = v;
    }
    pv.input.handbrake = true;
    // Rivals behind the player, staggered on the right-hand side (monorail piers stand on the middle line).
    RIVALS.forEach((r, i) => {
      const back = 16 + i * 7;
      const v = g.spawnVehicle(r.kind, new THREE.Vector3(START.x - back, 0.9, START.z + (i % 2 === 0 ? 5.6 : 2.4)), Math.PI / 2, r.color);
      v.input.handbrake = true;
      this.rivals.push({ v, next: 1, lap: 1, done: false, base: r.cruise });
    });
    this.beam.visible = false;
    g.bus.emit('mission', { kind: 'start', id: 'grand-prix', text: 'HAVOC BAY GRAND PRIX' });
    g.hud?.toast('GRAND PRIX!', `3 laps · 14 checkpoints · ${ENTRY} dollars entry`, 3);
    this.setHud('');
  }
  private launch() {
    this.phase = 'racing';
    for (const r of this.rivals) {
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) continue;
      const d = this.game.traffic.adopt(r.v, 0.9);
      d.cruise = r.base; d.lane = 2.2; d.obeySignals = false; d.civilian = false;
      d.goal = new THREE.Vector3(POINTS[r.next].x, 0, POINTS[r.next].z);
    }
    this.lapStart = 0;
    const cp = POINTS[this.next];
    this.beam.position.set(cp.x, 17, cp.z); this.beam.visible = true;
  }
  private updateRivals(dt: number) {
    for (const r of this.rivals) {
      if (r.done) continue;
      if (r.v.destroyed || !this.game.vehicles.includes(r.v)) { r.done = true; continue; }
      const cp = POINTS[r.next];
      if (Math.hypot(cp.x - r.v.position.x, cp.z - r.v.position.z) < CP_R) {
        if (r.next === 0) {
          r.lap++;
          if (r.lap > LAPS) { r.done = true; continue; }
        }
        r.next = r.next >= CHECKPOINTS.length ? 0 : r.next + 1;
        const d = this.game.traffic.drivers.get(r.v);
        if (d) d.goal = new THREE.Vector3(POINTS[r.next].x, 0, POINTS[r.next].z);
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
    const from = POINTS[this.next === 0 ? CHECKPOINTS.length : this.next - 1];
    const to = POINTS[this.next];
    const yaw = Math.atan2(to.x - from.x, to.z - from.z);
    pv.body.setTranslation({ x: from.x, y: 1.0, z: from.z }, true);
    pv.body.setRotation(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), true);
    pv.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    pv.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }
  private penalize(reason: string) {
    this.game.bus.emit('cash', { amount: -10, reason: 'grand prix penalty' });
    this.game.hud?.toast('PENALTY -10 dollars', reason);
    this.resetToLast();
  }
  /** Returns true when the final lap was completed (finish() ran and cleaned up). */
  private completeLap(): boolean {
    const t = this.raceTime - this.lapStart; this.lapStart = this.raceTime;
    if (!this.bestLap || t < this.bestLap) this.bestLap = t;
    if (t < 90) { this.lapBonusPaid++; this.game.bus.emit('cash', { amount: 50, reason: 'grand prix lap bonus' }); }
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'grand-prix', text: `Lap ${this.lap} done in ${t.toFixed(1)}s` });
    this.game.hud?.toast(`LAP ${this.lap} DONE`, `${t.toFixed(1)}s${t < 90 ? ' · clean lap +50 dollars' : ''}`, 2.5);
    this.lap++;
    if (this.lap > LAPS) { this.finish(); return true; }
    this.next = 1;
    this.beam.position.set(POINTS[1].x, 17, POINTS[1].z);
    return false;
  }
  private finish() {
    const pos = this.position();
    const best = this.bestLap;
    const prize = pos === 1 ? (best < 80 ? 800 : best < 90 ? 700 : best < 105 ? 600 : best < 120 ? 500 : 400)
      : pos === 2 ? 150 : pos === 3 ? 75 : 0;
    const total = prize; // lap bonuses were already paid per lap in completeLap()
    const isRecord = total + this.lapBonusPaid * 50 > this.record.bestTotal;
    if (isRecord) this.record.bestTotal = total + this.lapBonusPaid * 50;
    if (best > 0 && (this.record.bestLap === 0 || best < this.record.bestLap)) this.record.bestLap = best;
    if (pos === 1) this.record.wins++;
    try { localStorage.setItem(RECORD_KEY, JSON.stringify(this.record)); } catch { /* storage unavailable */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'grand-prix', text: `Grand Prix - ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'} in ${this.raceTime.toFixed(1)}s` });
    if (total > 0) this.game.bus.emit('cash', { amount: total, reason: 'grand prix prize' });
    this.game.shake = Math.max(this.game.shake, 0.02);
    this.game.hud?.toast(pos === 1 ? `GRAND PRIX WINNER +${total} dollars` : `GRAND PRIX +${total} dollars`,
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
    if (announce) this.game.hud?.toast('GRAND PRIX ABORTED', '', 2);
    this.game.bus.emit('mission', { kind: 'fail', id: 'grand-prix', text: 'aborted' });
    this.cleanup();
  }
  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setHud(text: string) { if (text === this.lastHud) return; this.lastHud = text; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0'; }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const nearStart = Math.hypot(g.player.position.x - START.x, g.player.position.z - START.z) < 600;
    const vis = nearStart || this.phase !== 'idle';
    this.rings.visible = this.phase !== 'idle'; // no gates over the road without a run
    if (this.wasVisible !== vis) { this.wasVisible = vis; this.group.visible = vis; if (!vis && this.phase === 'idle') this.setHint(''); }
    if (this.wallMesh) this.wallMesh.visible = this.phase !== 'idle';
    this.flood.intensity = g.gfx.night * 90;
    if (this.phase === 'idle') {
      if (!vis || g.dead || g.autopilot.active) { this.setHint(''); return; }
      const atGantry = this.dist(START.x, START.z) < 16;
      if (atGantry && this.open()) {
        this.setHint(`E - GRAND PRIX · ${ENTRY} dollars · 3 laps · 14 checkpoints${this.record.bestTotal ? ` · BEST TOTAL ${this.record.bestTotal}` : ''}`);
        if (g.input.pressed('KeyE')) this.start();
      } else this.setHint(atGantry ? 'GRAND PRIX - CLOSED (10:00-22:00)' : '');
      return;
    }
    if (g.input.pressed('KeyX')) { this.abort(true); return; }
    const pv = g.player.vehicle;
    if (!pv || pv.destroyed || g.dead) { this.abort(false); return; }
    this.wallCool = Math.max(0, this.wallCool - dt); this.cutCool = Math.max(0, this.cutCool - dt);
    if (this.phase === 'countdown') {
      this.countT -= dt;
      const n = Math.ceil(this.countT);
      if (n !== this.lastCount && n >= 0) { this.lastCount = n; if (n > 0) g.shake = Math.max(g.shake, 0.008); }
      this.lightsMat.color.setHex(this.countT > 0 ? 0xff2a22 : 0x35e07a);
      this.setHud(this.countT > 0 ? `GRAND PRIX\n${n}` : 'GO!');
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
        const idx = (this.next + k) % POINTS.length;
        const cp = POINTS[idx];
        if (Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z) < 10) { this.cutCool = 5; this.penalize('Checkpoint cut - reset to last checkpoint'); break; }
      }
      if (this.cutCool > 0) return;
    }
    const cp = POINTS[this.next];
    if (Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z) < CP_R) {
      if (this.next === 0) { if (this.completeLap()) return; }
      else {
        this.next = this.next >= CHECKPOINTS.length ? 0 : this.next + 1;
        const nextCp = POINTS[this.next];
        this.beam.position.set(nextCp.x, 17, nextCp.z);
        g.bus.emit('mission', { kind: 'checkpoint', id: 'grand-prix', text: `Checkpoint ${this.next}/${CHECKPOINTS.length}` });
        (g as any).fx?.emit?.('exhaust', new THREE.Vector3(cp.x, 1, cp.z), { intensity: 0.6 });
      }
    }
    // Checkpoint rings: next gold/pulsing, cleared grey, upcoming white.
    const pulse = 1 + Math.sin(g.time * 5) * 0.08;
    for (let i = 0; i < CHECKPOINTS.length; i++) {
      const idx = i + 1;
      const done = this.lap > 1 || idx < this.next;
      this.setRing(i, CHECKPOINTS[i].x, CHECKPOINTS[i].z, idx === this.next ? pulse : 1, idx === this.next ? 0xffd23f : done ? 0x4a5058 : 0xffffff);
    }
    if (this.rings.instanceMatrix) this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.beamMat.opacity = 0.13 + Math.sin(g.time * 5) * 0.05;
    const d = Math.hypot(cp.x - pv.position.x, cp.z - pv.position.z);
    if (d < 300) g.frameBlips.push({ x: cp.x, z: cp.z, color: '#ffd23f' });
    // Crowd cheers (bob) while racing near the gantry.
    const cheering = this.dist(START.x, START.z) < 60;
    for (let i = 0; i < 24; i++) {
      const side = i < 12 ? 1 : -1, k = i % 12, back = k % 2; // both pavements of street z = 0 behind the start, two loose rows that look at the track
      this.euler.set(0, (side > 0 ? Math.PI : 0) + Math.sin(i * 2.7) * 0.3, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(-229 + k * 1.55 + Math.sin(i * 5.1) * 0.35, cheering ? Math.abs(Math.sin(g.time * 6 + i)) * 0.22 : Math.abs(Math.sin(g.time * 1.4 + i)) * 0.04, side * (12.2 + back * 1.15 + Math.sin(i * 3.3) * 0.15));
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.crowd.setMatrixAt(i, this.mat);
    }
    this.crowd.count = 24; this.crowd.instanceMatrix.needsUpdate = true;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const pos = this.position();
      this.setHud(`GRAND PRIX · LAP ${Math.min(this.lap, LAPS)}/${LAPS} · ${pos}${pos === 1 ? 'st' : pos === 2 ? 'nd' : pos === 3 ? 'rd' : 'th'}/4\nCHECKPOINT ${this.next === 0 ? CHECKPOINTS.length : this.next}/${CHECKPOINTS.length} · ${Math.round(d)} m · ${this.raceTime.toFixed(1)}s · BEST LAP ${this.bestLap ? this.bestLap.toFixed(1) + 's' : '--'}\nX to abort`);
    }
  }
}
