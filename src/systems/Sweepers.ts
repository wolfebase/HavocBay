/**
 * S133 — The Bayline Street Sweepers. Four `garbage-truck` sweepers (the closest
 * VEHICLE_SPECS kind to a sweeper; fixed paint) loop the grid on Traffic/Driver
 * along z=0, x=164, z=369 and x=-164, spinning brushes and sweeping litter as
 * they pass. Twelve hi-vis litter-pickers walk sidewalk routes, grab marked
 * litter and carry it to the depot bins. Depot kiosk at (106, 505), depot (106, 511):
 * press E for a 5-minute sweeper shift — drive (or walk) past 8 marked litter
 * blips in order, 20 dollars each, finish bonus 150-300 (night shift +25%).
 * Press E at a depot bin for a 10 dollar tip-jar treat (+10 HP). A golden
 * litter blip appears once per in-game day for 100 dollars. Depot at (106, 511).
 * Procedural kit only (no CC0 asset needed: sweepers reuse vehicle models,
 * litter/bins/pickers are instanced). Perf: sweepers reuse vehicle draws,
 * litter + bins + pickers are one InstancedMesh each, all work skipped when
 * the player is > 650 m from every route and the depot.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { BeltGround } from '../world/BeltGround';

const DEPOT = { x: 106, z: 511 };
const KIOSK = { x: 106, z: 505 };
const SHIFT_SECS = 300;
const SHIFT_STOPS = 8;
const N_LITTER = 48;
const N_PICKERS = 12;
const PITCH = 82;
const LIM = 246;

interface Route { axis: 'x' | 'z'; line: number; dir: 1 | -1; }
interface Sweeper { v: any; driver: any; route: Route; goal: number; respawnT: number; brush: THREE.Mesh | null; dustT: number; }
interface Litter { x: number; z: number; alive: boolean; respawnT: number; golden: boolean; claimedBy: number; }
interface Picker { axis: 'x' | 'z'; line: number; along: number; dir: 1 | -1; speed: number; phase: number; state: 0 | 1 | 2; target: number; bin: number; }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function litterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(box(0.42, 0.09, 0.42, 0, 0.05, 0, 0xb8b2a4));
  parts.push(box(0.3, 0.07, 0.3, 0.14, 0.11, -0.08, 0xd8d2c0, 0.5));
  const can = new THREE.CylinderGeometry(0.09, 0.09, 0.28, 8); can.translate(-0.16, 0.14, 0.12);
  parts.push(tint(flat(can), 0x8a94a0));
  return mergeGeometries(parts, false)!;
}
function binGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(box(0.8, 1.1, 0.8, 0, 0.55, 0, 0x2e7d4f));
  parts.push(box(0.92, 0.1, 0.92, 0, 1.14, 0, 0x1d5c38));
  parts.push(box(0.5, 0.06, 0.5, 0, 0.78, 0.41, 0xd8d8d0));
  return mergeGeometries(parts, false)!;
}
/** Hi-vis litter-picker: legs, torso (vest), head, cap. +Z forward, origin on ground. */
function pickerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(box(0.36, 0.85, 0.24, 0, 0.43, 0, 0x2c3440));
  parts.push(box(0.44, 0.6, 0.3, 0, 1.14, 0, 0xe6a619));
  parts.push(box(0.46, 0.1, 0.32, 0, 1.18, 0, 0xc8d838));
  parts.push(box(0.26, 0.26, 0.26, 0, 1.58, 0, 0xe8b98a));
  parts.push(box(0.3, 0.06, 0.3, 0, 1.74, 0.02, 0xff7a1a));
  return mergeGeometries(parts, false)!;
}

export class Sweepers implements System {
  static anchor = { x: 0, z: 130, r: 420 };
  static spot = [112, 2, 503.5, 106, 2, 515];
  private belt: BeltGround | null = null;
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private group = new THREE.Group();
  private sweepers: Sweeper[] = [];
  private litter: Litter[] = [];
  private pickers: Picker[] = [];
  private bins: { x: number; z: number }[] = [];
  private litterMesh!: THREE.InstancedMesh;
  private pickerMesh!: THREE.InstancedMesh;
  private binMesh!: THREE.InstancedMesh;
  private shift: { stops: { x: number; z: number }[]; idx: number; deadline: number; collected: number } | null = null;
  private hint: HTMLDivElement;
  private visible = false;
  private goldenToday = true;
  private prevTod = 0;
  private tipCooldown = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).sweepers = this;
    this.prevTod = game.gfx.timeOfDay;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildLitter();
    this.buildPickers();
    this.buildKit();
    this.buildBinFlowers();
    this.spawnAllSweepers();
    game.gfx.scene.add(this.group);
    this.belt = new BeltGround(game.gfx.scene, { name: 'SWEEPERS', x0: 89, x1: 123, z0: 507, z1: 522, gate: ['n', 106], path: [[106, 505.6]], floor: 'paving', edge: 'hedge', trees: [[85, 520], [97, 526], [115, 526]], tree: 'bush', people: [[106, 518, 3.1], [104, 518, 1.6], [112, 518, -2.1], [102, 519, 1.7]] });
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    for (const s of this.sweepers) { try { if (s.v && this.game.vehicles.includes(s.v)) this.game.removeVehicle(s.v); } catch { /* gone */ } }
    this.folk?.dispose(); this.folk = null; this.game.gfx.scene.remove(this.group); this.hint.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).sweepers;
  }

  /** Flowers in the bins: three round clipped bushes on each bin of the z 516 row. */
  private buildBinFlowers() {
    const parts: THREE.BufferGeometry[] = [], greens = [0x4a7a3a, 0x5a8a44, 0x3f6e34];
    for (const b of this.bins) { const gy = this.ground(b.x, b.z) + 0.2;
      for (let i = 0; i < 3; i++) { const dx = -0.3 + i * 0.3, dz = i === 1 ? -0.28 : 0.24;
        parts.push(tint(flat(new THREE.SphereGeometry(0.32, 10, 8).translate(b.x + dx, gy + 1.45, b.z + dz)), greens[i]));
        if (i === 1) parts.push(tint(flat(new THREE.SphereGeometry(0.09, 8, 6).translate(b.x + dx, gy + 1.78, b.z + dz)), 0xff8fb3));
      } }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.name = 'sweeper-bin-flowers'; mesh.castShadow = false; this.group.add(mesh);
  }

  busy() { return !!this.shift; }
  debug() {
    return {
      active: !!this.shift || this.sweepers.some((s) => s.v && !s.v.destroyed),
      visible: this.visible,
      sweepers: this.sweepers.filter((s) => s.v && !s.v.destroyed && this.game.vehicles.includes(s.v)).length,
      litter: this.litter.filter((l) => l.alive).length,
      pickers: this.pickers.length,
      bins: this.bins.length,
      golden: this.goldenToday,
      shift: this.shift ? { stop: this.shift.idx + 1, of: this.shift.stops.length, collected: this.shift.collected, left: Math.max(0, Math.ceil(this.shift.deadline - this.game.time)) } : null,
    };
  }

  private night(): boolean { const t = this.game.gfx.timeOfDay; return t >= 20 || t < 5; }
  private ground(x: number, z: number): number {
    try { const y = (this.game.city as any).heightAt?.(x, z); if (Number.isFinite(y)) return y; } catch { /* flat city */ }
    return 0;
  }

  private buildLitter() {
    const lines = [-246, -164, -82, 0, 82, 164, 246];
    for (let i = 0; i < N_LITTER; i++) {
      const horiz = i % 2 === 0;
      const line = lines[(i * 5 + 2) % lines.length];
      const along = -280 + ((i * 97) % 560);
      const off = i % 4 < 2 ? 11.5 : -11.5;
      this.litter.push({
        x: horiz ? along : line + off, z: horiz ? line + off : along,
        alive: true, respawnT: 0, golden: i === 0, claimedBy: -1,
      });
    }
    this.litterMesh = new THREE.InstancedMesh(litterGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), N_LITTER);
    this.litterMesh.name = 'sweeper-litter';
    this.litterMesh.frustumCulled = false;
    this.litterMesh.visible = false;
    this.litterMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.litterMesh);
    this.refreshLitterColors();
  }

  private refreshLitterColors() {
    for (let i = 0; i < this.litter.length; i++) {
      const l = this.litter[i];
      this._c.setHex(l.golden && this.goldenToday ? 0xffd23f : l.alive ? 0xffffff : 0x3a3a3a);
      this.litterMesh.setColorAt(i, this._c);
    }
    if (this.litterMesh.instanceColor) this.litterMesh.instanceColor.needsUpdate = true;
  }

  private buildPickers() {
    const lines = [-246, -164, -82, 0, 82, 164, 246];
    for (let i = 0; i < N_PICKERS; i++) {
      const horiz = i % 2 === 0;
      this.pickers.push({
        axis: horiz ? 'x' : 'z', line: lines[(i * 3 + 1) % lines.length],
        along: -240 + ((i * 61) % 480), dir: i % 3 === 0 ? -1 : 1,
        speed: 1.2 + (i % 4) * 0.18, phase: i * 1.31, state: 0, target: -1, bin: i % 6,
      });
    }
    this.pickerMesh = new THREE.InstancedMesh(pickerGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), N_PICKERS);
    this.pickerMesh.name = 'sweeper-pickers';
    this.pickerMesh.frustumCulled = false;
    this.pickerMesh.visible = false;
    this.pickerMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.pickerMesh);
    this.folk = dressPeople(this.pickerMesh, 'worker', { owner: this.group, act: 'work', look: () => ({ top: 0xc8d838 }) });
  }

  private buildKit() {
    // depot bins: 6 along the yard's south edge
    for (let i = 0; i < 6; i++) this.bins.push({ x: DEPOT.x - 10 + i * 4, z: DEPOT.z + 5 });
    this.binMesh = new THREE.InstancedMesh(binGeometry(), mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }), 6);
    this.binMesh.name = 'sweeper-bins';
    this.binMesh.frustumCulled = false;
    for (let i = 0; i < 6; i++) {
      this._m.compose(this._p.set(this.bins[i].x, 0.2, this.bins[i].z), this._q.identity(), this._s);
      this.binMesh.setMatrixAt(i, this._m);
    }
    this.group.add(this.binMesh);

    const k = new DressKit(256);
    // 24 x 12 m yard slab + fence posts + kiosk (counter, canopy, sign)
    k.box(DEPOT.x, 0.18, DEPOT.z, 24, 0.1, 12, 0x8a9098);
    for (let i = 0; i <= 6; i++) { k.prism(DEPOT.x - 12 + i * 4, 0.2, DEPOT.z - 6, 0.08, 1.6, 0x3a4a56, 6); k.prism(DEPOT.x - 12 + i * 4, 0.2, DEPOT.z + 6, 0.08, 1.6, 0x3a4a56, 6); }
    for (let i = 0; i <= 3; i++) { k.prism(DEPOT.x - 12, 0.2, DEPOT.z - 6 + i * 4, 0.08, 1.6, 0x3a4a56, 6); k.prism(DEPOT.x + 12, 0.2, DEPOT.z - 6 + i * 4, 0.08, 1.6, 0x3a4a56, 6); }
    k.box(KIOSK.x, 0.2, KIOSK.z, 4.4, 1.05, 1.6, 0x2f6f4f, 0, 0.15);
    k.box(KIOSK.x, 0.2, KIOSK.z, 5.2, 0.16, 2.4, 0xffc93a, 0, 0.9);
    for (const ox of [-2.3, 2.3]) for (const oz of [-1, 1]) k.prism(KIOSK.x + ox, 0.2, KIOSK.z + oz, 0.08, 2.6, 0x2c333a, 6);
    k.box(KIOSK.x, 2.0, KIOSK.z - 1.1, 4.6, 0.6, 0.1, 0x123d28, 0, 1.4); // SUPERVISOR sign
    k.box(KIOSK.x, 2.0, KIOSK.z - 1.1, 4.6, 0.5, 0.04, 0xffc93a, 0, 0);
    // brush rigs parked inside + supervisor desk
    k.prism(DEPOT.x - 8, 0.2, DEPOT.z - 3, 0.5, 0.4, 0x6a7076, 10);
    k.prism(DEPOT.x + 8, 0.2, DEPOT.z - 3, 0.5, 0.4, 0x6a7076, 10);
    k.box(DEPOT.x + 8, 0.2, DEPOT.z + 2, 2.4, 0.9, 1.0, 0x4a3a28, 0, 0.2);
    k.flush(this.group, 'sweeper-depot', sharedDressMaterial(), 650, false);
  }

  private spawnAllSweepers() {
    const routes: Route[] = [
      { axis: 'x', line: 0, dir: 1 }, { axis: 'z', line: 164, dir: -1 },
      { axis: 'x', line: 246, dir: -1 }, { axis: 'z', line: -164, dir: 1 },
    ];
    for (let i = 0; i < routes.length; i++) {
      const s: Sweeper = { v: null, driver: null, route: routes[i], goal: routes[i].dir > 0 ? LIM : -LIM, respawnT: i === 0 ? 0 : 0.1 * i, brush: null, dustT: 0 };
      this.sweepers.push(s);
      if (s.respawnT <= 0) this.respawnSweeper(s);
    }
  }

  private respawnSweeper(s: Sweeper) {
    const kind = 'garbage-truck' in VEHICLE_SPECS ? 'garbage-truck' : 'truck';
    const r = s.route;
    const start = r.dir > 0 ? -LIM : LIM;
    const pos = r.axis === 'x'
      ? new THREE.Vector3(start, 0.9, r.line + (r.dir > 0 ? 2.2 : -2.2))
      : new THREE.Vector3(r.line + (r.dir > 0 ? -2.2 : 2.2), 0.9, start);
    const yaw = r.axis === 'x' ? (r.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : r.dir > 0 ? 0 : Math.PI;
    let v: any;
    try { v = this.game.spawnVehicle(kind, pos, yaw, 0x3fae5a); } catch { v = this.game.spawnVehicle('truck', pos, yaw); }
    if (!v) return;
    s.v = v; s.goal = r.dir > 0 ? LIM : -LIM; s.respawnT = 0;
    // spinning front brush, local +Z forward
    const brush = new THREE.Mesh(
      new THREE.CylinderGeometry(0.55, 0.55, 2.6, 12).rotateX(Math.PI / 2),
      mats.std({ color: 0xd8d8d0, roughness: 0.6, metalness: 0.4 }),
    );
    brush.position.set(0, 0.45, (v.spec?.hz ?? 3) + 0.4);
    v.mesh.add(brush);
    s.brush = brush;
    try {
      s.driver = this.game.traffic.adopt(v, 0);
      s.driver.civilian = false; s.driver.cruise = 8; s.driver.obeySignals = true; s.driver.fleet = true; s.driver.hold = false;
      s.driver.goal = this.goalVector(s);
    } catch { s.driver = null; }
  }

  private goalVector(s: Sweeper): THREE.Vector3 {
    const r = s.route;
    return r.axis === 'x' ? new THREE.Vector3(s.goal, 0, r.line + (r.dir > 0 ? 2.2 : -2.2))
      : new THREE.Vector3(r.line + (r.dir > 0 ? -2.2 : 2.2), 0, s.goal);
  }

  private nearestDistToRoutes(px: number, pz: number): number {
    let d = Math.hypot(px - DEPOT.x, pz - DEPOT.z);
    d = Math.min(d, Math.abs(pz - 0) + Math.max(0, Math.abs(px) - LIM));
    d = Math.min(d, Math.abs(px - 164) + Math.max(0, Math.abs(pz) - LIM));
    d = Math.min(d, Math.abs(pz - 246) + Math.max(0, Math.abs(px) - LIM));
    d = Math.min(d, Math.abs(px + 164) + Math.max(0, Math.abs(pz) - LIM));
    return d;
  }

  private updateSweepers(dt: number) {
    for (const s of this.sweepers) {
      if (s.respawnT > 0) { s.respawnT -= dt; if (s.respawnT <= 0) this.respawnSweeper(s); continue; }
      const v = s.v;
      if (!v || v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
        if (v && this.game.vehicles.includes(v)) this.game.removeVehicle(v);
        s.v = null; s.driver = null; s.brush = null; s.respawnT = 8;
        continue;
      }
      if (s.brush) s.brush.rotation.z += dt * 14;
      if (this.game.player.vehicle === v) continue; // player is driving it
      if (!s.driver || v.driver !== 'ai') {
        try {
          s.driver = this.game.traffic.adopt(v, 0);
          s.driver.civilian = false; s.driver.cruise = 8; s.driver.obeySignals = true; s.driver.fleet = true;
          s.driver.goal = this.goalVector(s);
        } catch { continue; }
      }
      const along = s.route.axis === 'x' ? v.position.x : v.position.z;
      if ((s.route.dir > 0 && along >= s.goal - 18) || (s.route.dir < 0 && along <= s.goal + 18)) {
        s.route.dir = (s.route.dir * -1) as 1 | -1;
        s.goal = s.route.dir > 0 ? LIM : -LIM;
        s.driver.goal = this.goalVector(s);
      }
      // sweep litter as it passes
      s.dustT -= dt;
      for (let i = 0; i < this.litter.length; i++) {
        const l = this.litter[i];
        if (!l.alive || l.golden) continue;
        if (Math.hypot(v.position.x - l.x, v.position.z - l.z) < 3.2) {
          l.alive = false; l.respawnT = 15; this.refreshLitterColors();
          if (s.dustT <= 0) {
            s.dustT = 0.5;
            (this.game as any).fx?.emit?.('dust', this._v.set(v.position.x, 0.6, v.position.z), { count: 4, intensity: 0.8 });
          }
        }
      }
    }
  }

  private updatePickers(dt: number, t: number) {
    for (let i = 0; i < this.pickers.length; i++) {
      const p = this.pickers[i];
      if (p.state === 0) {
        if (p.target < 0 || !this.litter[p.target].alive) {
          let best = -1, bd = 1e9;
          for (let j = 0; j < this.litter.length; j++) {
            const l = this.litter[j];
            if (!l.alive || l.golden || l.claimedBy >= 0) continue;
            const d = Math.hypot(p.axis === 'x' ? l.x - p.along : l.z - p.along, p.axis === 'x' ? l.z - p.line : l.x - p.line);
            if (d < bd) { bd = d; best = j; }
          }
          p.target = best;
          if (best >= 0) this.litter[best].claimedBy = i;
        }
        if (p.target >= 0) {
          const l = this.litter[p.target];
          const tx = p.axis === 'x' ? l.x : l.z;
          p.dir = tx >= p.along ? 1 : -1;
          p.along += p.dir * p.speed * dt;
          if (Math.hypot(p.axis === 'x' ? l.x - p.along : l.z - p.along, p.axis === 'x' ? l.z - p.line : l.x - p.line) < 1.4) {
            l.alive = false; l.respawnT = 12; l.claimedBy = -1;
            p.target = -1; p.state = 1;
            this.refreshLitterColors();
          }
        } else {
          p.along += p.dir * p.speed * 0.6 * dt;
          if (Math.abs(p.along) > LIM + 20) p.dir = (p.dir * -1) as 1 | -1;
        }
      } else {
        // carry to depot bin, then reset on the sidewalk route
        const b = this.bins[p.bin];
        const dx = b.x - (p.axis === 'x' ? p.along : p.line), dz = b.z - (p.axis === 'x' ? p.line : p.along);
        const d = Math.hypot(dx, dz);
        if (d < 2) { p.state = 0; p.target = -1; p.along = -240 + ((i * 61) % 480); }
        else {
          p.dir = (p.axis === 'x' ? dx : dz) >= 0 ? 1 : -1;
          p.along += p.dir * p.speed * dt;
        }
      }
      const off = p.axis === 'x' ? 11.5 : -11.5;
      const x = p.axis === 'x' ? p.along : p.line + off;
      const z = p.axis === 'x' ? p.line + off : p.along;
      const yaw = p.axis === 'x' ? (p.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : p.dir > 0 ? 0 : Math.PI;
      const bob = p.state === 2 ? 0 : Math.abs(Math.sin(t * 6 + p.phase)) * 0.05;
      this._e.set(0, yaw, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(x, this.ground(x, z) + 0.18 + bob, z), this._q, this._s);
      this.pickerMesh.setMatrixAt(i, this._m);
    }
    this.pickerMesh.instanceMatrix.needsUpdate = true;
  }

  private updateLitter(dt: number, t: number) {
    let dirty = false;
    for (let i = 0; i < this.litter.length; i++) {
      const l = this.litter[i];
      if (!l.alive && l.respawnT > 0) {
        l.respawnT -= dt;
        if (l.respawnT <= 0) { l.alive = true; l.respawnT = 0; dirty = true; }
      }
      const bob = l.alive ? Math.sin(t * 2.2 + i * 1.7) * 0.05 : 0;
      this._e.set(0.1 * Math.sin(t + i), i * 1.3, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(l.x, this.ground(l.x, l.z) + 0.2 + (l.alive ? bob : -0.4), l.z), this._q, this._s);
      this.litterMesh.setMatrixAt(i, this._m);
    }
    this.litterMesh.instanceMatrix.needsUpdate = true;
    if (dirty) this.refreshLitterColors();
  }

  private startShift() {
    if (this.shift) return;
    const pool = this.litter.filter((l) => l.alive && !l.golden).slice();
    const stops: { x: number; z: number }[] = [];
    while (stops.length < SHIFT_STOPS && pool.length) {
      const l = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      stops.push({ x: l.x, z: l.z });
    }
    if (stops.length < SHIFT_STOPS) { this.game.bus.emit('toast', { big: 'NO LITTER LEFT', small: 'The streets are clean — wait for more' }); return; }
    this.shift = { stops, idx: 0, deadline: this.game.time + SHIFT_SECS, collected: 0 };
    this.game.bus.emit('toast', { big: 'SWEEPER SHIFT STARTED', small: `8 blips · ${SHIFT_SECS}s · drive or walk · 20 dollars each${this.night() ? ' · night +25%' : ''}` });
  }

  private collectShiftStop() {
    const sh = this.shift!;
    sh.collected++;
    const pay = Math.round(20 * (this.night() ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'litter swept' });
    (this.game as any).fx?.emit?.('dust', this._v.set(sh.stops[sh.idx].x, 0.6, sh.stops[sh.idx].z), { count: 5, intensity: 0.9 });
    sh.idx++;
    if (sh.idx >= sh.stops.length) {
      const left = Math.max(0, sh.deadline - this.game.time);
      const bonus = Math.round((150 + (left / SHIFT_SECS) * 150) * (this.night() ? 1.25 : 1));
      this.game.bus.emit('cash', { amount: bonus, reason: 'sweeper shift bonus' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 8 swept · +${bonus} dollars bonus${this.night() ? ' (night rate)' : ''}` });
      this.shift = null;
    } else {
      this.game.bus.emit('toast', { big: 'LITTER SWEPT', small: `+${pay} dollars · ${sh.stops.length - sh.idx} to go` });
    }
  }

  private tipJar() {
    const p = this.game.player;
    if (p.cash < 10) { this.game.bus.emit('toast', { big: 'TIP JAR EMPTY', small: 'You need 10 dollars for a treat' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'tip jar' });
    p.health = Math.min(100, p.health + 10);
    this.game.bus.emit('toast', { big: 'TIP JAR', small: '-10 dollars · +10 HP · the pickers approve' });
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    const p = this.game.player.position;
    const t = this.game.time;
    // new in-game day (timeOfDay wrapped): golden litter returns
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod) { this.goldenToday = true; this.refreshLitterColors(); }
    this.prevTod = tod;
    this.tipCooldown -= dt;

    const near = this.nearestDistToRoutes(p.x, p.z) <= 650;
    if (near !== this.visible) {
      this.visible = near;
      this.group.visible = near;
      this.litterMesh.visible = near;
      this.pickerMesh.visible = near;
      if (!near) this.hint.style.opacity = '0';
    }
    if (!near) return;

    this.updateSweepers(dt);
    this.updatePickers(dt, t);
    this.updateLitter(dt, t);

    // ambient pickers already hide litter; shift stops are pure proximity
    if (this.shift) {
      const st = this.shift.stops[this.shift.idx];
      this.game.frameBlips.push({ x: st.x, z: st.z, color: '#ffd23f', size: 10 });
      if (Math.hypot(p.x - st.x, p.z - st.z) < 4) this.collectShiftStop();
      else if (t > this.shift.deadline) {
        this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `Only ${this.shift.collected} of ${SHIFT_STOPS} swept in time` });
        this.shift = null;
      }
    } else {
      this.game.frameBlips.push({ x: DEPOT.x, z: DEPOT.z, color: '#5ad68a', size: 8 });
    }

    let text = '';
    if (this.shift) {
      const st = this.shift.stops[this.shift.idx];
      text = `SWEEP ${this.shift.idx + 1}/${this.shift.stops.length} · ${Math.max(0, Math.ceil(this.shift.deadline - t))}s LEFT · ${Math.round(Math.hypot(p.x - st.x, p.z - st.z))}m`;
    } else {
      const gl = this.litter.find((l) => l.golden && l.alive && this.goldenToday && Math.hypot(p.x - l.x, p.z - l.z) < 3);
      if (gl) text = 'E — Collect the GOLDEN LITTER · +100 dollars';
      else if (Math.hypot(p.x - KIOSK.x, p.z - KIOSK.z) < 4) text = 'E — Start a 5-minute sweeper shift';
      else {
        for (const b of this.bins) if (Math.hypot(p.x - b.x, p.z - b.z) < 3) { text = 'E — Tip jar treat · 10 dollars · +10 HP'; break; }
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';

    if (!this.game.input.pressed('KeyE')) return;
    // golden litter: once a day, 100 dollars
    for (const l of this.litter) {
      if (l.golden && l.alive && this.goldenToday && Math.hypot(p.x - l.x, p.z - l.z) < 3) {
        l.alive = false; l.respawnT = 600; this.goldenToday = false; this.refreshLitterColors();
        this.game.bus.emit('cash', { amount: 100, reason: 'golden litter' });
        this.game.bus.emit('toast', { big: 'GOLDEN LITTER', small: '+100 dollars · one per day' });
        return;
      }
    }
    if (Math.hypot(p.x - KIOSK.x, p.z - KIOSK.z) < 4) this.startShift();
    else if (!this.shift && this.tipCooldown <= 0) {
      for (const b of this.bins) if (Math.hypot(p.x - b.x, p.z - b.z) < 3) { this.tipCooldown = 5; this.tipJar(); break; }
    }
  }
}
