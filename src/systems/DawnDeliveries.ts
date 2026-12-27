/**
 * S158 - The dawn delivery run. 3 milk vans, 2 bakery vans and 2 flower
 * couriers work 05:30-09:00 on 6-stop routes through real shop doors taken
 * lazily from interiorSpots(), dropping a crate at each stop. A driver and
 * two helpers walk the last 10 m to every door. Press E at the depot kiosk
 * (-24, 36) for a 5-minute delivery shift: 8 crates in order, A/D picks
 * milk / bread / flowers, hold E for 2 s at the door. Press E at any other
 * shop door during a shift to tip a driver 5 dollars (+10% pay, 10 min).
 * Vans are real `delivery` / `van` vehicles driven by Traffic; flower
 * couriers are instanced bikes on right-hand lanes. Procedural only, so
 * nothing here can fail to load - 1 depot kit draw, 1 crate InstancedMesh,
 * 1 helper InstancedMesh, 2 courier meshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { interiorSpots } from '../world/Interiors';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const DEPOT = { x: -24, z: 36 };
const WIN_START = 5.5, WIN_END = 9.0;
const SHIFT_LEN = 300, HOLD_NEED = 2, TIP_COST = 5;
const PITCH = 82;
const KIND_NAMES = ['MILK', 'BREAD', 'FLOWERS'];
const KIND_COLORS = [0xeaf6ff, 0xd9a866, 0xff7ac8];
const VAN_KINDS = ['delivery', 'delivery', 'delivery', 'van', 'van'];
const VAN_COLORS = [0xf2f7fb, 0xddeaf5, 0xeaf3e8, 0xd9a866, 0xc68a4a];

interface Stop { x: number; z: number; name: string; }
interface Route {
  kind: number; stops: Stop[]; idx: number;
  van: any; driver: any; respawnT: number; dropped: boolean[];
}
interface Helper { x: number; z: number; yaw: number; wait: number; }
interface Courier { axis: 'x' | 'z'; line: number; dir: 1 | -1; along: number; nextJ: number; speed: number; phase: number; }
interface Shift { stops: Stop[]; kinds: number[]; idx: number; pick: number; hold: number; left: number; }

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function bikeGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const zz of [0.62, -0.62]) { const w = new THREE.CylinderGeometry(0.34, 0.34, 0.07, 12); w.rotateZ(Math.PI / 2); w.translate(0, 0.34, zz); parts.push(tint(flat(w), 0x14161a)); }
  const frame = new THREE.BoxGeometry(0.13, 0.13, 1.15); frame.translate(0, 0.52, 0); parts.push(tint(flat(frame), 0xd8dde2));
  const box = new THREE.BoxGeometry(0.5, 0.45, 0.5); box.translate(0, 0.8, -0.72); parts.push(tint(flat(box), 0xff7ac8));
  const light = new THREE.BoxGeometry(0.16, 0.1, 0.06); light.translate(0, 0.62, 0.78); parts.push(tint(flat(light), 0xffe9a8));
  return mergeGeometries(parts, false)!;
}
function personGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.BoxGeometry(0.42, 0.8, 0.28); torso.translate(0, 0.85, 0); parts.push(tint(flat(torso), 0xffffff));
  const legs = new THREE.BoxGeometry(0.36, 0.5, 0.26); legs.translate(0, 0.3, 0); parts.push(tint(flat(legs), 0x2b2b30));
  const head = new THREE.SphereGeometry(0.19, 8, 6); head.translate(0, 1.48, 0); parts.push(tint(flat(head), 0xe8b98a));
  const cap = new THREE.BoxGeometry(0.4, 0.1, 0.3); cap.translate(0, 1.62, 0); parts.push(tint(flat(cap), 0xffc93c));
  return mergeGeometries(parts, false)!;
}

export class DawnDeliveries implements System {
  private group = new THREE.Group();
  private routes: Route[] = [];
  private pool: Stop[] = [];
  private helpers: Helper[] = [];
  private couriers: Courier[] = [];
  private crateMesh!: InstBatch;
  private helperMesh!: THREE.InstancedMesh;
  private helperModels: CharacterModel[] = [];
  private bikeMesh!: THREE.InstancedMesh;
  private riderMesh!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private shift: Shift | null = null;
  private bonusUntil = 0;
  private tipCd = 0;
  private tickT = 0;
  private spawned = false;
  private visible = false;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).deliveries = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildMeshes();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const tod = this.game.gfx.timeOfDay;
    return {
      active: (tod >= WIN_START && tod < WIN_END) || !!this.shift, visible: this.visible,
      vans: this.routes.filter((r) => r.van && this.game.vehicles.includes(r.van)).length,
      routes: this.routes.length, couriers: this.couriers.length,
      stops: this.pool.length, helpers: this.helpers.length,
      delivering: this.shift ? { done: this.shift.idx, of: this.shift.stops.length, left: Math.ceil(this.shift.left), pick: KIND_NAMES[this.shift.pick] } : null,
      bonus: this.game.time < this.bonusUntil,
    };
  }

  private inWindow() { const t = this.game.gfx.timeOfDay; return t >= WIN_START && t < WIN_END; }

  private buildKit() {
    const k = new DressKit(256);
    // depot kiosk at (-24, 36): counter, canopy, sign, crate stack, van bays
    k.box(DEPOT.x, 0.18, DEPOT.z, 4.2, 1.05, 1.2, 0x2f6f4f, 0, 0.15);
    k.box(DEPOT.x, 0.18, DEPOT.z, 4.6, 0.18, 2.6, 0xffc93c, 0, 0, 0);
    k.box(DEPOT.x, 2.55, DEPOT.z, 4.0, 0.14, 2.4, 0x1f8a9e, 0, 0.9);
    for (const ox of [-2.0, 2.0]) for (const oz of [-1.0, 1.0]) k.prism(DEPOT.x + ox, 0.18, DEPOT.z + oz, 0.08, 2.5, 0x2c333a, 6);
    k.box(DEPOT.x, 2.0, DEPOT.z - 1.2, 3.4, 0.55, 0.1, 0x123d28, 0, 1.2);
    for (let i = 0; i < 5; i++) k.box(DEPOT.x - 1.6 + i * 0.8, 0.18, DEPOT.z + 1.7, 0.7, 0.42, 0.7, i % 2 ? 0xd9a866 : 0xeaf6ff, 0);
    // painted depot pad + dawn marker rings on the road in front
    k.box(DEPOT.x, 0.19, DEPOT.z - 4.5, 7, 0.04, 3, 0x3a4a55, 0, 0.35);
    k.box(DEPOT.x, 0.19, DEPOT.z - 4.5, 6.6, 0.04, 0.35, 0xffc93c, 0, 0.4);
    k.flush(this.group, 'dawn-depot', sharedDressMaterial(), 700, false);
  }

  private buildMeshes() {
    // Real prop crates (1 m, foot at y), scaled to the old 0.6 x 0.45 x 0.6 boxes.
    this.crateMesh = inst.batch(prop('crate'), 42, { owner: this.group, base: new THREE.Matrix4().makeScale(0.6, 0.45, 0.6) });
    for (let i = 0; i < 42; i++) { this.crateMesh.setMatrixAt(i, this._m.makeScale(0, 0, 0)); this.crateMesh.setColorAt(i, this._c.setHex(0xffffff)); }
    this.helperMesh = new THREE.InstancedMesh(personGeo(), mats.std({ vertexColors: true, roughness: 0.85 }), 21);
    this.helperMesh.name = 'dawn-helpers'; this.helperMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.helperMesh.visible = false; // first 12 helpers are real CharacterModels
    this.bikeMesh = new THREE.InstancedMesh(bikeGeo(), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.35 }), 2);
    this.bikeMesh.name = 'dawn-flower-bikes'; this.bikeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.riderMesh = new THREE.InstancedMesh(personGeo(), mats.std({ vertexColors: true, roughness: 0.85 }), 2);
    this.riderMesh.name = 'dawn-flower-riders'; this.riderMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (const m of [this.helperMesh, this.bikeMesh, this.riderMesh]) { m.frustumCulled = false; this.group.add(m); }
    this.couriers = [
      { axis: 'x', line: 0, dir: 1, along: -120, nextJ: -82, speed: 6.5, phase: 0 },
      { axis: 'z', line: -82, dir: -1, along: 120, nextJ: 82, speed: 7.2, phase: 2.1 },
    ];
    for (let i = 0; i < this.couriers.length; i++) { this.bikeMesh.setColorAt(i, this._c.setHex(0xff7ac8)); this.riderMesh.setColorAt(i, this._c.setHex(0xff7ac8)); }
    if (this.bikeMesh.instanceColor) this.bikeMesh.instanceColor.needsUpdate = true;
    if (this.riderMesh.instanceColor) this.riderMesh.instanceColor.needsUpdate = true;
  }

  /** Lazy (DailyLife pattern): interiorSpots() is cached after the first City build. */
  private buildRoutes() {
    if (this.routes.length) return;
    const pool: Stop[] = [];
    try {
      for (const s of interiorSpots()) {
        if (!s.door || !Number.isFinite(s.door[0])) continue;
        const [nx, nz] = s.doorOut ?? [0, -1];
        pool.push({ x: s.door[0] + nx * 3.2, z: s.door[2] + nz * 3.2, name: s.name });
      }
    } catch { /* fallbacks below */ }
    // deterministic fallbacks at known block doors, used if the registry is thin
    const FALLBACK: [number, number, string][] = [
      [-164, 33, 'Pelican Pantry'], [41, 33, 'Starlite Diner'], [-41, -33, 'Thread & Tide'],
      [205, 117, 'Brass & Barrel'], [-123, 33, 'Hotel Fortuna Lobby'], [123, -33, 'Club Marea'],
      [-205, 115, 'Tidewater Supermarket'], [369, 33, 'Moto Compound'], [205, 33, 'Velvet Moth'],
      [-41, 115, 'Bayline School'], [41, 197, 'Tidewater Library'], [287, 33, 'Groove & Vinyl'],
      [-287, 33, 'Tidewater Fish Market'], [123, 33, 'Ink & Fade'], [-382, 462, 'Rust Docks Brewery'],
      [280, 340, 'Bike Barn'], [-24, -198, 'Golden Crust Bakery'], [-369, -49, 'Bus Depot'],
    ];
    for (const f of FALLBACK) if (!pool.some((s) => Math.hypot(s.x - f[0], s.z - f[1]) < 6)) pool.push({ x: f[0], z: f[1], name: f[2] });
    if (!pool.length) pool.push({ x: DEPOT.x, z: DEPOT.z + 1, name: 'Dawn Depot' });
    this.pool = pool;
    for (let r = 0; r < 7; r++) {
      const kind = r < 3 ? 0 : r < 5 ? 1 : 2;
      const stops: Stop[] = [];
      for (let i = 0; i < 6 && stops.length < 6; i++) {
        const s = pool[(r * 3 + i * 2 + (r % 2)) % pool.length];
        if (!stops.includes(s)) stops.push(s);
      }
      while (stops.length < 6) stops.push(pool[(r + stops.length) % pool.length]);
      this.routes.push({ kind, stops, idx: 0, van: null, driver: null, respawnT: r * 0.2, dropped: stops.map(() => false) });
    }
    for (let r = 0; r < this.routes.length; r++) for (let h = 0; h < 3; h++) {
      const s = this.routes[r].stops[0];
      this.helpers.push({ x: s.x - 10 + h * 2, z: s.z + (h - 1) * 2, yaw: 0, wait: h * 0.4 });
    }
  }

  private spawnVan(route: Route, idx: number) {
    const kind = VAN_KINDS[idx] ?? 'delivery';
    const use = kind in VEHICLE_SPECS ? kind : 'delivery';
    const pos = new THREE.Vector3(DEPOT.x - 14 + idx * 5, 0.9, idx % 2 ? -2.2 : 2.2);
    let v: any = null;
    try { v = this.game.spawnVehicle(use, pos, idx % 2 ? Math.PI / 2 : -Math.PI / 2, VAN_COLORS[idx % VAN_COLORS.length]); } catch { v = null; }
    if (!v) return;
    route.van = v; route.respawnT = 0;
    try {
      route.driver = this.game.traffic.adopt(v, 0);
      if (route.driver) { route.driver.civilian = false; route.driver.cruise = 8; route.driver.obeySignals = true; route.driver.hold = false; }
    } catch { route.driver = null; }
    this.aimRoute(route);
  }

  private aimRoute(route: Route) {
    if (!route.driver || !route.stops.length) return;
    const s = route.stops[route.idx % route.stops.length];
    route.driver.goal = new THREE.Vector3(s.x, 0, s.z);
    route.driver.hold = false;
  }

  private updateVans(dt: number) {
    for (let i = 0; i < this.routes.length; i++) {
      const route = this.routes[i];
      if (i >= 5) continue; // flower couriers ride bikes, not vans
      if (route.respawnT > 0) { route.respawnT -= dt; if (route.respawnT <= 0 && this.inWindow()) this.spawnVan(route, i); continue; }
      const v = route.van;
      if (!v || v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
        if (v && this.game.vehicles.includes(v)) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
        route.van = null; route.driver = null; route.respawnT = 12; continue;
      }
      if (this.game.player.vehicle === v) continue;
      if (!route.driver || v.driver !== 'ai') {
        try { route.driver = this.game.traffic.adopt(v, 0); if (route.driver) { route.driver.cruise = 8; route.driver.obeySignals = true; } this.aimRoute(route); } catch { route.driver = null; continue; }
      }
      const s = route.stops[route.idx % route.stops.length];
      if (Math.hypot(v.position.x - s.x, v.position.z - s.z) < 20) {
        if (!route.dropped[route.idx % route.stops.length]) { route.dropped[route.idx % route.stops.length] = true; this.dropCrate(i, route.idx % route.stops.length); }
        route.idx = (route.idx + 1) % route.stops.length;
        route.dropped[route.idx] = false;
        this.aimRoute(route);
      }
    }
  }

  private dropCrate(routeIdx: number, stopIdx: number) {
    const route = this.routes[routeIdx], s = route.stops[stopIdx];
    const i = routeIdx * 6 + stopIdx;
    this._e.set(0, Math.atan2(s.x - DEPOT.x, s.z - DEPOT.z), 0); this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(s.x, 0.18, s.z), this._q, this._s);
    this.crateMesh.setMatrixAt(i, this._m);
    this.crateMesh.setColorAt(i, this._c.setHex(KIND_COLORS[route.kind]));
    this.crateMesh.instanceMatrix.needsUpdate = true;
    if (this.crateMesh.instanceColor) this.crateMesh.instanceColor.needsUpdate = true;
    if (routeIdx < 5 && Math.hypot(this.game.player.position.x - s.x, this.game.player.position.z - s.z) < 90) {
      this.game.bus.emit('toast', { big: `${KIND_NAMES[route.kind]} DELIVERED`, small: `${s.name} - crate dropped` });
    }
  }

  private buildHelperModels() {
    for (let i = 0; i < 12; i++) {
      let seed = (i + 1) * 7919;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('worker', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = 0xf2f2f4; look.bottom = 0x2b2b30; look.hat = 'cap'; look.hatColor = 0xffc93c; look.jacket = null;
      m.applyLook(look);
      m.object.visible = false;
      this.group.add(m.object);
      this.helperModels.push(m);
    }
  }

  private updateHelpers(dt: number) {
    if (this.helpers.length && !this.helperModels.length) this.buildHelperModels();
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < this.helpers.length; i++) {
      const h = this.helpers[i];
      const route = this.routes[Math.floor(i / 3)];
      if (!route || !route.stops.length) continue;
      const s = route.stops[route.idx % route.stops.length];
      const tx = s.x + (i % 3 - 1) * 1.4, tz = s.z + (i % 3) * 1.2;
      const dx = tx - h.x, dz = tz - h.z, d = Math.hypot(dx, dz);
      if (h.wait > 0) { h.wait -= dt; }
      else if (d > 0.6) {
        const sp = 2.1 * dt;
        h.x += (dx / d) * sp; h.z += (dz / d) * sp;
        h.yaw = Math.atan2(dx, dz);
      } else h.wait = 2.5;
      const model = this.helperModels[i];
      if (model) {
        model.object.visible = true;
        model.object.position.set(h.x, 0.18, h.z);
        model.object.rotation.y = h.yaw;
        if ((cam.x - h.x) ** 2 + (cam.z - h.z) ** 2 < 14400) { model.locomote(d > 0.6 ? 2.1 : 0); model.update(dt); }
      }
    }
  }

  private courierPos(c: Courier, t: number): [number, number, number] {
    const weave = Math.sin(t * 1.3 + c.phase) * 0.45;
    if (c.axis === 'x') return [c.along, c.line + (c.dir > 0 ? 2.2 : -2.2) + weave, c.dir > 0 ? Math.PI / 2 : -Math.PI / 2];
    return [c.line + (c.dir > 0 ? -2.2 : 2.2) + weave, c.along, c.dir > 0 ? 0 : Math.PI];
  }

  private updateCouriers(dt: number, t: number) {
    for (let i = 0; i < this.couriers.length; i++) {
      const c = this.couriers[i];
      c.along += c.dir * c.speed * dt;
      if ((c.dir > 0 && c.along >= c.nextJ) || (c.dir < 0 && c.along <= c.nextJ)) {
        c.nextJ += c.dir * PITCH;
        if (Math.abs(c.along) > 6 * PITCH) { c.along = -Math.sign(c.along) * 5 * PITCH; c.nextJ = c.along + c.dir * PITCH; }
        if (Math.random() < 0.3) { c.axis = c.axis === 'x' ? 'z' : 'x'; c.line = Math.round(c.along / PITCH) * PITCH; c.dir = Math.random() < 0.5 ? 1 : -1; c.nextJ = c.along + c.dir * PITCH; }
      }
      const [x, z, yaw] = this.courierPos(c, t);
      this._e.set(0, yaw, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(x, 0.18, z), this._q, this._s);
      this.bikeMesh.setMatrixAt(i, this._m);
      this.riderMesh.setMatrixAt(i, this._m);
    }
    this.bikeMesh.instanceMatrix.needsUpdate = true;
    this.riderMesh.instanceMatrix.needsUpdate = true;
  }

  private startShift() {
    if (!this.inWindow() || this.shift) return;
    const pool = this.pool.length ? this.pool : [{ x: DEPOT.x, z: DEPOT.z + 1, name: 'Dawn Depot' }];
    const stops: Stop[] = [], kinds: number[] = [];
    const used = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let k = Math.floor(Math.random() * pool.length);
      let guard = 0;
      while (used.has(k) && guard++ < 12) k = (k + 3) % pool.length;
      used.add(k); stops.push(pool[k]); kinds.push((i * 2 + 1) % 3);
    }
    this.shift = { stops, kinds, idx: 0, pick: kinds[0], hold: 0, left: SHIFT_LEN };
    this.game.bus.emit('toast', { big: 'DELIVERY SHIFT STARTED', small: `8 crates, ${SHIFT_LEN / 60} min - A/D picks ${KIND_NAMES.join(' / ')}` });
  }

  private endShift(ok: boolean) {
    const sh = this.shift; if (!sh) return;
    this.shift = null;
    if (ok) {
      const pay = Math.round((150 + sh.idx * 18) * (this.game.time < this.bonusUntil ? 1.1 : 1));
      this.game.bus.emit('cash', { amount: pay, reason: 'dawn delivery shift' });
      this.game.bus.emit('toast', { big: 'DELIVERY SHIFT COMPLETE', small: `All 8 crates delivered - +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'DELIVERY SHIFT FAILED', small: `Time up - ${sh.idx}/8 crates delivered. No pay.` });
    }
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.game.player.vehicle) return;
    if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 5) { this.startShift(); return; }
    // tip a driver at any other shop door during a shift (not the current target)
    if (this.shift && this.game.player.cash >= TIP_COST && this.game.time >= this.tipCd) {
      const target = this.shift.stops[this.shift.idx];
      for (const s of this.pool) {
        if (s === target) continue;
        if (Math.hypot(p.x - s.x, p.z - s.z) < 4) {
          this.game.bus.emit('cash', { amount: -TIP_COST, reason: 'tip dawn driver' });
          this.tipCd = this.game.time + 20; this.bonusUntil = this.game.time + 600;
          this.game.bus.emit('toast', { big: 'DRIVER TIPPED', small: 'The round runs smoother - +10% shift pay for 10 min' });
          return;
        }
      }
    }
  }

  private updateShift(dt: number) {
    const sh = this.shift; if (!sh) return;
    sh.left -= dt;
    if (sh.left <= 0) { this.endShift(false); return; }
    const p = this.game.player.position;
    if (this.game.input.pressed('KeyA')) sh.pick = (sh.pick + 2) % 3;
    if (this.game.input.pressed('KeyD')) sh.pick = (sh.pick + 1) % 3;
    const s = sh.stops[sh.idx];
    const near = Math.hypot(p.x - s.x, p.z - s.z) < 4.5;
    if (!near || this.game.player.vehicle) { sh.hold = 0; return; }
    if (sh.pick !== sh.kinds[sh.idx]) {
      if (this.game.input.pressed('KeyE')) {
        sh.hold = 0;
        this.game.bus.emit('toast', { big: 'WRONG CRATE!', small: `${s.name} needs ${KIND_NAMES[sh.kinds[sh.idx]]} - pick it with A/D` });
      }
      return;
    }
    if (this.game.input.down('KeyE')) {
      sh.hold += dt;
      if (sh.hold >= HOLD_NEED) {
        sh.hold = 0; sh.idx++;
        this.game.bus.emit('toast', { big: `CRATE DELIVERED ${sh.idx}/8`, small: s.name });
        if (sh.idx >= sh.stops.length) this.endShift(true);
      }
    } else sh.hold = 0;
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const nearDepot = Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 600 || Math.hypot(cam.x - DEPOT.x, cam.z - DEPOT.z) < 600;
    const want = this.inWindow() || !!this.shift || nearDepot;
    if (want !== this.visible) { this.visible = want; this.group.visible = want; if (!want) this.hint.style.opacity = '0'; }
    if (!this.visible) return;
    this.buildRoutes();
    this.tickT += dt;
    if (this.tickT >= 1) {
      this.tickT = 0;
      if (this.inWindow() && !this.spawned) this.spawned = true;
      if (!this.inWindow() && this.spawned) {
        this.spawned = false;
        for (let ri = 0; ri < this.routes.length; ri++) { const r = this.routes[ri]; if (r.van && this.game.vehicles.includes(r.van) && this.game.player.vehicle !== r.van) { try { this.game.removeVehicle(r.van); } catch { /* gone */ } r.van = null; r.driver = null; r.respawnT = ri * 0.2; } }
      }
    }
    if (this.spawned) this.updateVans(dt);
    this.updateHelpers(dt);
    this.updateCouriers(dt, this.game.time);
    if (this.shift) this.game.frameBlips.push({ x: this.shift.stops[this.shift.idx].x, z: this.shift.stops[this.shift.idx].z, color: '#ffd25a', size: 10 });
    this.updateShift(dt);
    // hint
    let text = '';
    if (this.shift) {
      const s = this.shift.stops[this.shift.idx];
      text = `DELIVERY ${this.shift.idx + 1}/8 - ${Math.ceil(this.shift.left)}s - ${s.name} - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m\nA/D: ${KIND_NAMES[this.shift.pick]} (need ${KIND_NAMES[this.shift.kinds[this.shift.idx]]}) - hold E at the door`;
      if (this.game.time < this.bonusUntil) text += ' - TIP BONUS +10%';
    } else if (!this.game.player.vehicle && this.inWindow() && Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 5) {
      text = 'E - Start a dawn delivery shift (8 crates, 5 min)';
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!this.game.player.vehicle && this.game.input.pressed('KeyE')) this.onInteract();
  }
}
