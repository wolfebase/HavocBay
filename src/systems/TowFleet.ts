/** Bayline tow fleet: 4 patrolling flatbeds + 2 parked at the depot (220, -261.4). Tow shifts react - the fleet yields to a hooked load, a rival contests one hook, a bump costs 10 s, a clean run pays PAY.gig. */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';

const DEPOT = { x: 220, z: -261.4 };
const KIOSK = { x: 228, z: -264.5 };
const SHIFT_SECS = 300;
const SHIFT_WRECKS = 4;
const LIM = 246;
const NEAR = 650;
const KIND = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : 'truck';

interface Route { axis: 'x' | 'z'; line: number; dir: 1 | -1; }
interface Truck { v: any; driver: any; route: Route | null; goal: number; respawnT: number; boom: THREE.Mesh | null; parked: boolean; stolen: boolean; yielding: boolean; }
interface Rival { v: any; driver: any; boom: THREE.Mesh | null; targetIdx: number; state: 'chase' | 'hooked' | 'retreat'; stealT: number; retreatT: number; }
interface Wreck { x: number; z: number; expire: number; claimed: boolean; }
interface ShiftTarget { x: number; z: number; hooked: boolean; }

const TARGET_POOL: { x: number; z: number }[] = [
  { x: 82, z: -246 }, { x: 82, z: -369 }, { x: -41, z: -287 }, { x: 164, z: -287 },
  { x: 0, z: -164 }, { x: 246, z: -287 }, { x: -164, z: -328 }, { x: 123, z: -287 },
  { x: 41, z: -328 }, { x: -82, z: -246 }, { x: 205, z: -369 }, { x: -205, z: -287 },
];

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function wreckGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(box(1.9, 0.7, 4.4, 0, 0.55, 0, 0x7a7f86));
  parts.push(box(1.7, 0.55, 2.2, 0, 1.15, -0.3, 0x4a5058));
  parts.push(box(1.95, 0.35, 4.5, 0, 0.15, 0, 0x2c2f34));
  parts.push(box(1.9, 0.25, 1.1, 0, 0.95, 1.6, 0xd8562e));
  return mergeGeometries(parts, false)!;
}
function coneGeometry(): THREE.BufferGeometry {
  const c = new THREE.ConeGeometry(0.32, 0.85, 10);
  c.translate(0, 0.43, 0);
  return tint(flat(c), 0xff6a1f);
}

export class TowFleet implements System {
  static anchor = { x: DEPOT.x, z: DEPOT.z, r: 90 };
  private group = new THREE.Group();
  private trucks: Truck[] = [];
  private wrecks: Wreck[] = [];
  private wreckMesh!: THREE.InstancedMesh;
  private coneMesh!: THREE.InstancedMesh;
  private shift: { targets: ShiftTarget[]; idx: number; deadline: number; hauled: number; hold: number; bumps: number; haulBumps: number } | null = null;
  private rival: Rival | null = null;
  private hint: HTMLDivElement;
  private lastHud = '';
  private visible = false;
  private tows = 0;
  private disposed = false;
  private bumpCd = 0;
  private yieldToastT = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).tows = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line';
    this.hint.style.opacity = '0';
    this.game.hud.region('bc').appendChild(this.hint);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'towfleet', name: 'TOW FLEET', glyph: 'T', bg: '#ffc93a',
      rows: () => this.disposed ? [] : this.shift
        ? [{ t: 'Tow shift running', s: `${this.shift.hauled}/${SHIFT_WRECKS} hauled - ${Math.max(0, Math.ceil(this.shift.deadline - this.game.time))}s left - ${this.shift.bumps} bumps`, c: '#ffd23f' }]
        : [{ t: 'Tow shift', s: `Clean run pays ${PAY.gig} dollars - go to the depot kiosk`, c: '#ffd23f' }, { t: 'Start a shift', s: `${SHIFT_WRECKS} wrecks - ${SHIFT_SECS}s`, act: () => this.startShift() }],
    });
    this.buildKit();
    this.spawnFleet();
    this.game.bus.on('vehicleDestroyed', (e) => {
      const p = e.vehicle?.position; if (!p || this.wrecks.length >= 12) return;
      this.wrecks.push({ x: p.x, z: p.z, expire: this.game.time + 120, claimed: false });
    });
    this.game.bus.on('impact', (e) => {
      const v = e.vehicle; if (!v || v.driver === 'player' || v.destroyed || v.health > 35 || this.wrecks.length >= 12) return;
      if (this.wrecks.some((w) => Math.hypot(w.x - v.position.x, w.z - v.position.z) < 8)) return;
      this.wrecks.push({ x: v.position.x, z: v.position.z, expire: this.game.time + 90, claimed: false });
    });
    this.game.bus.on('playerEnterVehicle', (e) => {
      const t = this.trucks.find((tr) => tr.v === e.vehicle);
      if (t?.parked && !t.stolen) {
        t.stolen = true;
        this.game.bus.emit('crime', { kind: 'tow-truck theft', heat: 100, position: e.vehicle.position.clone() });
        this.game.bus.emit('toast', { big: 'TOW TRUCK STOLEN', small: 'The supervisor calls it in - wanted up' });
      }
    });
    this.game.bus.on('playerExitVehicle', (e) => {
      const t = this.trucks.find((tr) => tr.v === e.vehicle);
      if (t) t.stolen = false;
    });
    this.game.bus.on('impact', (e) => this.onImpact(e));
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.shift) this.endShift(null, 'SHIFT FAILED', 'You went down on the hook'); });
    this.game.gfx.scene.add(this.group);
  }

  busy(): boolean { return !!this.shift; }
  debug() {
    return {
      active: !!this.shift || this.trucks.some((t) => t.v && !t.v.destroyed),
      visible: this.visible,
      trucks: this.trucks.filter((t) => t.v && !t.v.destroyed && this.game.vehicles.includes(t.v)).length,
      tows: this.tows,
      wrecks: this.wrecks.length,
      yielding: this.trucks.filter((t) => t.yielding).length,
      rival: this.rival ? { state: this.rival.state, target: this.rival.targetIdx + 1 } : null,
      shift: this.shift ? { target: this.shift.idx + 1, of: this.shift.targets.length, hauled: this.shift.hauled, bumps: this.shift.bumps, left: Math.max(0, Math.ceil(this.shift.deadline - this.game.time)) } : null,
    };
  }
  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s;
    this.hint.textContent = s;
    this.hint.style.opacity = s ? '1' : '0';
  }

  private night(): boolean { const t = this.game.gfx.timeOfDay; return t >= 20 || t < 5; }

  private buildKit() {
    const k = new DressKit(256);
    for (let i = 0; i <= 6; i++) {
      k.prism(DEPOT.x - 12 + i * 4, 0.2, DEPOT.z - 6, 0.08, 1.6, 0x3a4a56, 6);
      k.prism(DEPOT.x - 12 + i * 4, 0.2, DEPOT.z + 6, 0.08, 1.6, 0x3a4a56, 6);
    }
    for (let i = 0; i <= 3; i++) {
      k.prism(DEPOT.x - 12, 0.2, DEPOT.z - 6 + i * 4, 0.08, 1.6, 0x3a4a56, 6);
      k.prism(DEPOT.x + 12, 0.2, DEPOT.z - 6 + i * 4, 0.08, 1.6, 0x3a4a56, 6);
    }
    // kiosk: counter, canopy, sign, supervisor figure
    k.box(KIOSK.x, 0.2, KIOSK.z, 4.4, 1.05, 1.6, 0x2f6f8f, 0, 0.15);
    k.box(KIOSK.x, 0.2, KIOSK.z, 5.2, 0.16, 2.4, 0xffc93a, 0, 0.6);
    for (const ox of [-2.3, 2.3]) for (const oz of [-1, 1]) k.prism(KIOSK.x + ox, 0.2, KIOSK.z + oz, 0.08, 2.6, 0x2c333a, 6);
    k.box(KIOSK.x, 2.0, KIOSK.z - 1.1, 4.6, 0.6, 0.1, 0x123d54, 0, 0.5);
    k.box(KIOSK.x + 3.4, 0.2, KIOSK.z + 0.4, 0.38, 0.9, 0.26, 0x2c3440);
    k.box(KIOSK.x + 3.4, 0.2, KIOSK.z + 0.4, 0.46, 0.62, 0.32, 0xffa726);
    k.box(KIOSK.x + 3.4, 0.2, KIOSK.z + 0.4, 0.28, 0.28, 0.28, 0xe8b98a);
    // office hut + fuel drums
    k.box(DEPOT.x - 8, 0.2, DEPOT.z - 4.5, 6, 2.6, 3.4, 0x9a6a42);
    k.box(DEPOT.x - 8, 0.2, DEPOT.z - 4.5, 6.6, 0.18, 4.0, 0x5a4a34, 0, 0.2);
    k.prism(DEPOT.x + 1.6, 0.2, DEPOT.z - 4.5, 0.42, 1.0, 0xd8262c, 12);
    k.prism(DEPOT.x + 2.8, 0.2, DEPOT.z - 4.5, 0.42, 1.0, 0xf2c230, 12);
    k.flush(this.group, 'tow-depot', sharedDressMaterial(), 650, false);

    this.wreckMesh = new THREE.InstancedMesh(wreckGeometry(), mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.3 }), 6);
    this.wreckMesh.name = 'tow-yard-wrecks';
    this.wreckMesh.frustumCulled = false;
    for (let i = 0; i < 6; i++) {
      const x = DEPOT.x - 8 + (i % 3) * 5.4, z = DEPOT.z - 1.5 + Math.floor(i / 3) * 5;
      this._e.set(0, (i % 2 ? 0.12 : -0.1) * i, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(x, 0.25, z), this._q, this._s);
      this.wreckMesh.setMatrixAt(i, this._m);
    }
    this.group.add(this.wreckMesh);

    const coneSpots: { x: number; z: number }[] = [];
    for (let i = 0; i < 6; i++) coneSpots.push({ x: DEPOT.x - 11 + i * 4.4, z: DEPOT.z - 5.4 });
    for (let i = 0; i < 6; i++) coneSpots.push({ x: DEPOT.x - 11 + i * 4.4, z: DEPOT.z + 5.4 });
    for (let i = 0; i < 2; i++) { coneSpots.push({ x: DEPOT.x - 11.4, z: DEPOT.z - 2 + i * 4 }); coneSpots.push({ x: DEPOT.x + 11.4, z: DEPOT.z - 2 + i * 4 }); }
    this.coneMesh = new THREE.InstancedMesh(coneGeometry(), mats.std({ vertexColors: true, roughness: 0.6 }), coneSpots.length);
    this.coneMesh.name = 'tow-cones';
    this.coneMesh.frustumCulled = false;
    coneSpots.forEach((c, i) => {
      this._m.compose(this._p.set(c.x, 0.2, c.z), this._q.identity(), this._s);
      this.coneMesh.setMatrixAt(i, this._m);
    });
    this.group.add(this.coneMesh);
  }

  private makeBoom(v: any): THREE.Mesh {
    const boom = new THREE.Mesh(
      new THREE.BoxGeometry(0.22, 0.22, 3.4),
      mats.std({ color: 0xffc93a, roughness: 0.5, metalness: 0.4 }),
    );
    boom.position.set(-0.9, 1.5, -1.6);
    boom.rotation.x = -0.5;
    v.mesh.add(boom);
    return boom;
  }

  private spawnTruck(route: Route | null, parked: boolean) {
    if (route) {
      const start = route.dir > 0 ? -LIM : LIM;
      const pos = route.axis === 'x'
        ? new THREE.Vector3(start, 0.9, route.line + (route.dir > 0 ? 2.2 : -2.2))
        : new THREE.Vector3(route.line + (route.dir > 0 ? -2.2 : 2.2), 0.9, start);
      const yaw = route.axis === 'x' ? (route.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : route.dir > 0 ? 0 : Math.PI;
      let v: any;
      try { v = this.game.spawnVehicle(KIND, pos, yaw, 0xffc93a); } catch { v = this.game.spawnVehicle('truck', pos, yaw); }
      if (!v) return;
      const t: Truck = { v, driver: null, route, goal: route.dir > 0 ? LIM : -LIM, respawnT: 0, boom: this.makeBoom(v), parked: false, stolen: false, yielding: false };
      try {
        t.driver = this.game.traffic.adopt(v, 0);
        t.driver.civilian = false; t.driver.cruise = 8; t.driver.obeySignals = true; t.driver.fleet = true; t.driver.hold = false;
        t.driver.goal = this.goalVector(t);
      } catch { t.driver = null; }
      this.trucks.push(t);
    } else {
      const slot = this.trucks.filter((t) => t.parked).length;
      const pos = new THREE.Vector3(DEPOT.x - 5 + slot * 4.2, 0.9, DEPOT.z + 1.2);
      let v: any;
      try { v = this.game.spawnVehicle(KIND, pos, Math.PI / 2, 0x2f9e5a); } catch { v = this.game.spawnVehicle('truck', pos, Math.PI / 2); }
      if (!v) return;
      v.input.handbrake = true;
      this.trucks.push({ v, driver: null, route: null, goal: 0, respawnT: 0, boom: this.makeBoom(v), parked: true, stolen: false, yielding: false });
    }
  }

  private spawnFleet() {
    this.spawnTruck({ axis: 'x', line: 0, dir: 1 }, false);
    this.spawnTruck({ axis: 'x', line: -82, dir: -1 }, false);
    this.spawnTruck({ axis: 'z', line: 82, dir: 1 }, false);
    this.spawnTruck({ axis: 'z', line: -164, dir: -1 }, false);
    this.spawnTruck(null, true);
    this.spawnTruck(null, true);
  }

  private goalVector(t: Truck): THREE.Vector3 {
    const r = t.route!;
    return r.axis === 'x' ? new THREE.Vector3(t.goal, 0, r.line + (r.dir > 0 ? 2.2 : -2.2))
      : new THREE.Vector3(r.line + (r.dir > 0 ? -2.2 : 2.2), 0, t.goal);
  }

  private nearestDist(p: THREE.Vector3): number {
    let d = Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z);
    for (const t of this.trucks) if (t.v) d = Math.min(d, Math.hypot(p.x - t.v.position.x, p.z - t.v.position.z));
    return d;
  }

  private updatePatrol(dt: number, t: number) {
    for (const tr of this.trucks) {
      if (tr.parked) continue;
      if (tr.respawnT > 0) { tr.respawnT -= dt; if (tr.respawnT <= 0 && !tr.v) this.respawnPatrol(tr); continue; }
      const v = tr.v;
      if (!v || v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
        if (v && this.game.vehicles.includes(v)) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
        tr.v = null; tr.driver = null; tr.boom = null; tr.respawnT = 8;
        continue;
      }
      if (this.game.player.vehicle === v) continue;
      // Yield to a hooked load: slow as it approaches, hold inside 24 m, re-join the route when clear.
      const pv = this.game.player.vehicle;
      const hooked = !!pv && !!this.shift && !!this.shift.targets[this.shift.idx]?.hooked;
      if (tr.driver && pv) {
        const d = Math.hypot(v.position.x - pv.position.x, v.position.z - pv.position.z);
        if (hooked && d < 24 && !tr.yielding) { tr.driver.hold = true; tr.yielding = true; if (this.yieldToastT <= 0) { this.yieldToastT = 8; this.game.bus.emit('toast', { big: 'FLEET YIELDS', small: 'Bayline trucks pull over for your hook' }); } }
        else if ((!hooked || d > 34) && tr.yielding) { tr.driver.hold = false; tr.yielding = false; tr.driver.goal = this.goalVector(tr); tr.driver.cruise = 8; }
        else if (hooked && d < 40) tr.driver.cruise = 5;
        else if (d > 40) tr.driver.cruise = 8;
      }
      if (tr.boom) tr.boom.rotation.x = -0.5 + Math.sin(t * 0.7 + tr.goal) * 0.04;
      if (tr.yielding) continue;
      if (!tr.driver || v.driver !== 'ai') {
        try {
          tr.driver = this.game.traffic.adopt(v, 0);
          tr.driver.civilian = false; tr.driver.cruise = 8; tr.driver.obeySignals = true; tr.driver.fleet = true; tr.driver.hold = false;
          tr.driver.goal = this.goalVector(tr);
        } catch { continue; }
      }
      const r = tr.route!;
      const along = r.axis === 'x' ? v.position.x : v.position.z;
      if ((r.dir > 0 && along >= tr.goal - 18) || (r.dir < 0 && along <= tr.goal + 18)) {
        r.dir = (r.dir * -1) as 1 | -1;
        tr.goal = r.dir > 0 ? LIM : -LIM;
        tr.driver.goal = this.goalVector(tr);
      }
      // hook any reported wreck we roll up on
      for (let i = 0; i < this.wrecks.length; i++) {
        const w = this.wrecks[i];
        if (!w.claimed && Math.hypot(v.position.x - w.x, v.position.z - w.z) < 9) {
          w.claimed = true; this.tows++;
          if (Math.hypot(this.game.player.position.x - w.x, this.game.player.position.z - w.z) < 80) {
            this.game.bus.emit('toast', { big: 'WRECK HOOKED', small: 'A Bayline flatbed hauled it home' });
          }
          break;
        }
      }
    }
    for (let i = this.wrecks.length - 1; i >= 0; i--) {
      if (this.wrecks[i].claimed || this.wrecks[i].expire < this.game.time) this.wrecks.splice(i, 1);
    }
  }

  private respawnPatrol(tr: Truck) {
    const keep = tr;
    const route = keep.route!;
    const start = route.dir > 0 ? -LIM : LIM;
    const pos = route.axis === 'x'
      ? new THREE.Vector3(start, 0.9, route.line + (route.dir > 0 ? 2.2 : -2.2))
      : new THREE.Vector3(route.line + (route.dir > 0 ? -2.2 : 2.2), 0.9, start);
    const yaw = route.axis === 'x' ? (route.dir > 0 ? Math.PI / 2 : -Math.PI / 2) : route.dir > 0 ? 0 : Math.PI;
    let v: any;
    try { v = this.game.spawnVehicle(KIND, pos, yaw, 0xffc93a); } catch { v = this.game.spawnVehicle('truck', pos, yaw); }
    if (!v) { keep.respawnT = 8; return; }
    keep.v = v; keep.goal = route.dir > 0 ? LIM : -LIM; keep.respawnT = 0; keep.boom = this.makeBoom(v);
    try {
      keep.driver = this.game.traffic.adopt(v, 0);
      keep.driver.civilian = false; keep.driver.cruise = 8; keep.driver.obeySignals = true; keep.driver.hold = false;
      keep.driver.goal = this.goalVector(keep);
    } catch { keep.driver = null; }
  }

  private onImpact(e: { vehicle: any; other: any; force: number }) {
    if (this.disposed || !this.shift || this.bumpCd > 0) return;
    const tg = this.shift.targets[this.shift.idx];
    const pv = this.game.player.vehicle;
    if (!tg?.hooked || !pv || (e.vehicle !== pv && e.other !== pv)) return;
    if (e.force < pv.spec.mass * 30) return;
    this.bumpCd = 1.5;
    this.shift.bumps++; this.shift.haulBumps++;
    this.shift.deadline -= 10;
    this.game.bus.emit('toast', { big: 'BUMP!', small: '-10 seconds - the fleet marks it down' });
    if (this.shift.deadline <= this.game.time) this.endShift(null, 'SHIFT FAILED', `Bumped too hard - only ${this.shift.hauled} hauled`);
  }

  private spawnRival(targetIdx: number) {
    this.despawnRival();
    const pos = new THREE.Vector3(DEPOT.x + 16, 0.9, DEPOT.z + 9);
    let v: any;
    try { v = this.game.spawnVehicle(KIND, pos, Math.PI / 2, 0xd8262c); } catch { v = this.game.spawnVehicle('truck', pos, Math.PI / 2); }
    if (!v) return;
    const r: Rival = { v, driver: null, boom: this.makeBoom(v), targetIdx, state: 'chase', stealT: 18, retreatT: 0 };
    try { r.driver = this.game.traffic.adopt(v, 0.3); r.driver.civilian = false; r.driver.obeySignals = false; r.driver.cruise = 13; r.driver.hold = false; r.driver.goal = new THREE.Vector3(this.shift!.targets[targetIdx].x, 0, this.shift!.targets[targetIdx].z); } catch { r.driver = null; }
    this.rival = r;
  }

  private despawnRival() {
    const r = this.rival; this.rival = null;
    if (r?.v && !r.v.destroyed && this.game.player.vehicle !== r.v && this.game.vehicles.includes(r.v)) { try { this.game.removeVehicle(r.v); } catch { /* gone */ } }
  }

  private retreatRival(r: Rival) { r.state = 'retreat'; r.retreatT = 0; if (r.driver) { r.driver.hold = false; r.driver.cruise = 11; r.driver.goal = new THREE.Vector3(DEPOT.x, 0, DEPOT.z); } }
  private hookCurrent() {
    const sh = this.shift; if (!sh || sh.targets[sh.idx]?.hooked || !this.game.player.vehicle) return;
    const tg = sh.targets[sh.idx];
    tg.hooked = true; sh.hold = 0; sh.haulBumps = 0;
    this.game.bus.emit('toast', { big: 'HOOKED', small: 'Haul it home to the depot yard - the fleet will yield' });
    if (this.rival?.state === 'chase' && this.rival.targetIdx === sh.idx) { this.retreatRival(this.rival); this.game.bus.emit('toast', { big: 'RIVAL BEATEN', small: 'You hooked it first - the rival backs off' }); }
  }

  private ripRival() {
    const r = this.rival; if (!r || r.state !== 'hooked' || !this.game.player.vehicle) return;
    this.retreatRival(r);
    this.game.bus.emit('toast', { big: 'HOOK RIPPED', small: 'The wreck is yours - hook it now' });
  }

  private updateRival(dt: number) {
    const r = this.rival, sh = this.shift;
    if (!r || !sh) return;
    const v = r.v;
    if (!v || v.destroyed || !this.game.vehicles.includes(v)) { this.rival = null; return; }
    if (this.game.player.vehicle === v) return;
    if (r.state === 'retreat') {
      r.retreatT += dt;
      if (Math.hypot(v.position.x - DEPOT.x, v.position.z - DEPOT.z) < 8 || r.retreatT > 30) this.despawnRival();
      return;
    }
    if (sh.idx !== r.targetIdx) { this.retreatRival(r); return; }
    const tg = sh.targets[sh.idx];
    if (tg.hooked) { this.ripRival(); return; }
    if (r.state === 'hooked') {
      r.stealT -= dt;
      if (r.stealT <= 0) {
        this.game.bus.emit('toast', { big: 'RIVAL TOOK IT', small: 'The wreck was hauled away - next one' });
        this.retreatRival(r);
        sh.idx++;
        if (sh.idx >= sh.targets.length) this.endShift(null, 'SHIFT FAILED', `Only ${sh.hauled} of ${SHIFT_WRECKS} hauled in time`);
      }
      return;
    }
    if (r.driver) r.driver.goal = new THREE.Vector3(tg.x, 0, tg.z);
    const pv = this.game.player.position;
    const nearRival = Math.hypot(v.position.x - tg.x, v.position.z - tg.z) < 5;
    const nearPlayer = Math.hypot(pv.x - tg.x, pv.z - tg.z) < 5 && !!this.game.player.vehicle;
    if (nearRival && !nearPlayer) {
      r.state = 'hooked'; r.stealT = 18;
      if (r.driver) r.driver.hold = true;
      this.game.bus.emit('toast', { big: 'RIVAL HOOKED IT', small: 'Rip the hook back - hold the prompt at his truck' });
    }
  }

  private startShift() {
    if (this.shift) return;
    const pool = TARGET_POOL.slice();
    const targets: ShiftTarget[] = [];
    while (targets.length < SHIFT_WRECKS && pool.length) {
      const p = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      targets.push({ x: p.x, z: p.z, hooked: false });
    }
    this.shift = { targets, idx: 0, deadline: this.game.time + SHIFT_SECS, hauled: 0, hold: 0, bumps: 0, haulBumps: 0 };
    this.spawnRival(1 + Math.floor(Math.random() * (SHIFT_WRECKS - 1)));
    this.game.bus.emit('toast', { big: 'TOW SHIFT STARTED', small: `4 wrecks - a rival contests one hook - clean run pays ${PAY.gig} dollars${this.night() ? ' - night +25%' : ''}` });
  }

  private endShift(pay: number | null, big: string, small: string) {
    this.shift = null;
    this.despawnRival();
    if (pay !== null && pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'tow shift' });
    this.game.bus.emit('toast', { big, small });
  }

  update(dt: number) {
    const p = this.game.player.position;
    const t = this.game.time;
    const near = this.nearestDist(p) <= NEAR;
    if (near !== this.visible) {
      this.visible = near;
      this.group.visible = near;
      if (!near) this.setHud('');
    }
    if (!near) return;
    this.bumpCd = Math.max(0, this.bumpCd - dt);
    this.yieldToastT = Math.max(0, this.yieldToastT - dt);
    this.updatePatrol(dt, t);
    this.updateRival(dt);

    for (const w of this.wrecks) this.game.frameBlips.push({ x: w.x, z: w.z, color: '#ff8a3a', size: 9 });
    if (!this.shift) this.game.frameBlips.push({ x: KIOSK.x, z: KIOSK.z, color: '#ffd23f', size: 8 });

    let text = '';
    if (this.shift) {
      const sh = this.shift, tg = sh.targets[sh.idx];
      const d = Math.hypot(p.x - tg.x, p.z - tg.z);
      const atYard = Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 11;
      this.game.frameBlips.push({ x: tg.hooked ? DEPOT.x : tg.x, z: tg.hooked ? DEPOT.z : tg.z, color: '#ffd23f', size: 11 });
      text = tg.hooked
        ? `HAUL ${sh.hauled + 1}/${sh.targets.length} · HAUL HOME · ${Math.max(0, Math.ceil(sh.deadline - t))}s · ${sh.bumps} bumps${sh.haulBumps === 0 ? ' · CLEAN' : ''}`
        : `WRECK ${sh.idx + 1}/${sh.targets.length} · ${Math.round(d)}m · ${Math.max(0, Math.ceil(sh.deadline - t))}s${this.rival?.state === 'hooked' ? ' · RIVAL HAS IT - RIP IT BACK' : ''}`;
      if (!tg.hooked && d < 5 && this.game.player.vehicle) {
        (this.game as any).interact?.offer({ id: 'tow-hook', x: tg.x, y: 1, z: tg.z, r: 5, priority: 8, vehicleOk: true, hold: 2, label: 'Hook the wreck', act: () => this.hookCurrent() });
        if (this.game.input.down('KeyE')) { sh.hold += dt; if (sh.hold >= 2) this.hookCurrent(); } else sh.hold = 0;
      } else if (tg.hooked || d > 6) sh.hold = 0;
      if (this.rival?.state === 'hooked' && this.rival.v && this.game.player.vehicle && Math.hypot(p.x - this.rival.v.position.x, p.z - this.rival.v.position.z) < 7) {
        this.game.frameBlips.push({ x: this.rival.v.position.x, z: this.rival.v.position.z, color: '#ff4444', size: 11 });
        (this.game as any).interact?.offer({ id: 'tow-rip-rival', x: this.rival.v.position.x, y: 1, z: this.rival.v.position.z, r: 7, priority: 9, vehicleOk: true, hold: 2, label: 'Rip the hook from the rival', act: () => this.ripRival() });
      }
      if (tg.hooked && atYard && this.game.player.vehicle) {
        const clean = sh.haulBumps === 0;
        const haul = Math.round((35 + Math.random() * 30) * (this.night() ? 1.25 : 1));
        sh.hauled++;
        this.game.bus.emit('cash', { amount: haul, reason: 'wreck hauled home' });
        this.game.bus.emit('toast', { big: clean ? 'CLEAN HAUL' : 'WRECK BANKED', small: `+${haul} dollars · ${sh.targets.length - sh.hauled} to go${clean ? ' · no bumps' : ''}` });
        sh.idx++;
        if (sh.idx >= sh.targets.length) {
          if (sh.bumps === 0) this.endShift(PAY.gig, 'CLEAN SHIFT - GIG PAID', `All 4 hauled, zero bumps - +${PAY.gig} dollars`);
          else {
            const left = Math.max(0, sh.deadline - t);
            const bonus = Math.max(60, Math.round((120 + (left / SHIFT_SECS) * 180) * (1 - Math.min(0.5, sh.bumps * 0.1)) * (this.night() ? 1.25 : 1)));
            this.endShift(bonus, 'SHIFT COMPLETE', `All 4 hauled · +${bonus} dollars bonus · ${sh.bumps} bumps`);
          }
        }
      }
      if (this.shift && t > sh.deadline) this.endShift(null, 'SHIFT FAILED', `Only ${sh.hauled} of ${SHIFT_WRECKS} hauled in time`);
    } else if (Math.hypot(p.x - KIOSK.x, p.z - KIOSK.z) < 4.5) {
      text = `TOW SHIFT - clean run pays ${PAY.gig} dollars`;
      (this.game as any).interact?.offer({ id: 'tow-shift-start', x: KIOSK.x, y: 1, z: KIOSK.z, r: 4.5, priority: 5, label: `Start a tow shift - clean run ${PAY.gig} dollars`, act: () => this.startShift() });
      if (this.game.input.pressed('KeyE')) this.startShift();
    }
    this.setHud(text);
  }

  dispose() {
    this.disposed = true;
    this.despawnRival();
    for (const tr of this.trucks) if (tr.v && !tr.v.destroyed && this.game.player.vehicle !== tr.v && this.game.vehicles.includes(tr.v)) { try { this.game.removeVehicle(tr.v); } catch { /* gone */ } }
    this.trucks.length = 0;
    this.shift = null;
    this.hint.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).tows;
  }
}
