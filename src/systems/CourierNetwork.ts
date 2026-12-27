/**
 * S86 — The Bay courier network. 12 bike couriers weave the city grid on
 * right-hand lanes (the physics Bike in src/systems/Bikes.ts only drives for
 * the player, so couriers are visual lane-followers using the same +Z-forward
 * grid), 4 delivery vans driven through Traffic/Driver, 20 signed drop points
 * and a depot kiosk. Press E at a drop point / the depot for a 3-drop run:
 * each leg has a 90 s deadline, on-time pays 90-150 dollars, late pays the
 * base 60-90 with no tip, and a hard impact delays the next leg.
 * Procedural bikes (no CC0 GLB needed: vans reuse the existing vehicle
 * models, couriers are one instanced bike + one instanced rider mesh).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { cullByDistance } from '../world/Materials';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';

const PITCH = 82;
const N_COURIERS = 12;
const N_VANS = 4;
const LEG_SECS = 90;
const DEPOT = { x: 41, z: 11.5 }; // kiosk on the sidewalk north of the z=0 road, at the spec's (41, 0) block
const COLORS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xe6a619, 0xd97a12, 0x7d2fc2, 0x12a5a5, 0xff4fd8, 0x3f7de0, 0xe85d1f, 0x9acd32, 0x00a8ff];

interface Drop { x: number; z: number; ix: number; iz: number; yaw: number; }
interface Courier {
  axis: 'x' | 'z'; line: number; dir: 1 | -1; along: number; nextJ: number;
  speed: number; waitT: number; phase: number;
}
interface Van { v: any; driver: any; goalX: number; goalZ: number; respawnT: number; }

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
/** Bike + parcel box, +Z forward, origin on the ground. */
function bikeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const zz of [0.62, -0.62]) {
    const w = new THREE.CylinderGeometry(0.34, 0.34, 0.07, 12); w.rotateZ(Math.PI / 2); w.translate(0, 0.34, zz);
    parts.push(tint(flat(w), 0x14161a));
  }
  const frame = new THREE.BoxGeometry(0.13, 0.13, 1.15); frame.translate(0, 0.52, 0);
  parts.push(tint(flat(frame), 0xd8dde2));
  const tank = new THREE.BoxGeometry(0.3, 0.18, 0.42); tank.translate(0, 0.68, 0.18);
  parts.push(tint(flat(tank), 0xd8dde2));
  const parcel = new THREE.BoxGeometry(0.46, 0.42, 0.46); parcel.translate(0, 0.78, -0.72);
  parts.push(tint(flat(parcel), 0xb98a4e));
  const strap = new THREE.BoxGeometry(0.48, 0.44, 0.08); strap.translate(0, 0.78, -0.72);
  parts.push(tint(flat(strap), 0x6b4a2a));
  const light = new THREE.BoxGeometry(0.16, 0.1, 0.06); light.translate(0, 0.62, 0.78);
  parts.push(tint(flat(light), 0xffe9a8));
  return mergeGeometries(parts, false)!;
}
/** Rider only (torso, head, legs), +Z forward, seated. */
function riderGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.BoxGeometry(0.38, 0.56, 0.3); torso.translate(0, 1.02, -0.05);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.13, 10, 8); head.translate(0, 1.42, 0.02);
  parts.push(tint(flat(head), 0xe8b98a));
  const helm = new THREE.SphereGeometry(0.145, 10, 6, 0, Math.PI * 2, 0, Math.PI * 0.55); helm.translate(0, 1.44, 0.02);
  parts.push(tint(flat(helm), 0xffffff));
  for (const s of [-1, 1]) {
    const leg = new THREE.BoxGeometry(0.14, 0.42, 0.16); leg.translate(s * 0.12, 0.68, 0.14); leg.rotateX(0.5);
    parts.push(tint(flat(leg), 0x2c3440));
    const arm = new THREE.BoxGeometry(0.1, 0.42, 0.1); arm.translate(s * 0.24, 1.08, 0.22); arm.rotateX(-0.9);
    parts.push(tint(flat(arm), 0xffffff));
  }
  return mergeGeometries(parts, false)!;
}

export class CourierNetwork implements System {
  private group = new THREE.Group();
  private drops: Drop[] = [];
  private couriers: Courier[] = [];
  private vans: Van[] = [];
  private bikes!: THREE.InstancedMesh;
  private riders!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private visible = false;
  private run: { stops: number[]; idx: number; deadline: number } | null = null;
  private deliveries = 0;
  private disposed = false;
  private runsDone = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).couriers = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildDrops();
    this.buildKit();
    this.buildCouriers();
    this.spawnVans();
    this.game.bus.on('impact', (e) => {
      if (!this.run || !this.game.player.vehicle || e.vehicle !== this.game.player.vehicle) return;
      if (e.force > 15000 && this.game.time < this.run.deadline) {
        this.run.deadline -= 8;
        this.game.bus.emit('toast', { big: 'CRASH!', small: 'Impact delays the next leg by 8 seconds' });
      }
    });
    this.game.gfx.scene.add(this.group);
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.run = null;
    this.hint.remove();
    delete (this.game as any).couriers;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const van of this.vans) {
      const v = van.v;
      if (v && v !== this.game.player.vehicle && this.game.vehicles.includes(v)) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
      van.v = null; van.driver = null;
    }
  }

  debug() {
    const p = this.game.player.position;
    let nearest = 1e9;
    for (const c of this.couriers) {
      const [x, z] = this.courierPos(c, 0);
      nearest = Math.min(nearest, Math.hypot(p.x - x, p.z - z));
    }
    return {
      active: !!this.run || this.visible, visible: this.visible,
      couriers: this.couriers.length, vans: this.vans.filter((v) => v.respawnT <= 0 && this.game.vehicles.includes(v.v)).length,
      drops: this.drops.length, deliveries: this.deliveries, runs: this.runsDone,
      run: this.run ? { leg: this.run.idx + 1, of: this.run.stops.length, left: Math.max(0, Math.ceil(this.run.deadline - this.game.time)) } : null,
      nearestCourier: +nearest.toFixed(1), depot: [DEPOT.x, DEPOT.z],
    };
  }

  private buildDrops() {
    // 20 intersections: deterministic spread over the inner grid, one drop on a sidewalk corner each.
    const lines = [-246, -164, -82, 0, 82, 164, 246];
    const picks: [number, number, number, number][] = []; // ix index, iz index, side x, side z
    for (let i = 0; i < lines.length; i++) for (let j = 0; j < lines.length; j++) picks.push([i, j, 1, 1]);
    const chosen: [number, number, number, number][] = [];
    for (let k = 0; k < 20; k++) chosen.push(picks[(k * 11 + 3) % picks.length]);
    for (const [i, j, sx, sz] of chosen) {
      const ix = lines[i], iz = lines[j];
      // alternate which road the drop faces, offset to its sidewalk
      const onXRoad = k_isEven(i + j);
      const x = onXRoad ? ix + sx * 11.5 : ix;
      const z = onXRoad ? iz : iz + sz * 11.5;
      this.drops.push({ x, z, ix, iz, yaw: onXRoad ? (sx > 0 ? Math.PI / 2 : -Math.PI / 2) : (sz > 0 ? 0 : Math.PI) });
    }
    function k_isEven(n: number) { return n % 2 === 0; }
  }

  private buildKit() {
    const k = new DressKit(256);
    for (const d of this.drops) {
      const hx = Math.cos(d.yaw), hz = Math.sin(d.yaw); // facing dir (yaw from +Z)
      // sign pole + glowing courier plate + parcel box + kerb marker
      k.prism(d.x, 0.18, d.z, 0.07, 2.5, 0x2c333a, 6);
      k.box(d.x, 2.1, d.z, 0.7, 0.5, 0.08, 0xffc93a, d.yaw, 0.9);
      k.box(d.x - hx * 0.6, 0.18, d.z - hz * 0.6, 0.55, 0.42, 0.55, 0xb98a4e, d.yaw);
      k.box(d.x - hx * 1.1, 0.18, d.z - hz * 1.1, 0.9, 0.08, 0.9, 0xffc93a, d.yaw, 0.5);
    }
    // depot kiosk at (41, 0): counter + canopy on the sidewalk north of the road
    const dx = DEPOT.x, dz = DEPOT.z;
    k.box(dx, 0.18, dz, 3.4, 1.05, 1.1, 0x2f6f4f, 0, 0.15);
    k.box(dx, 0.18, dz, 4.2, 0.16, 2.2, 0xffc93a, 0, 0, 0); // canopy slab, bottom at 0.18 via box()
    k.box(dx, 2.55, dz, 4.4, 0.14, 2.4, 0xffc93a, 0, 0.9);
    for (const ox of [-1.9, 1.9]) for (const oz of [-0.9, 0.9]) k.prism(dx + ox, 0.18, dz + oz, 0.08, 2.5, 0x2c333a, 6);
    k.box(dx, 2.0, dz - 1.0, 3.2, 0.5, 0.08, 0x123d28, 0, 1.2); // sign board
    for (let i = 0; i < 4; i++) k.box(dx - 1.5 + i * 1.0, 0.18, dz + 1.6, 0.7, 0.4, 0.7, 0xb98a4e, 0);
    k.flush(this.group, 'courier-drops', sharedDressMaterial(), 600, false);
    // DressKit splits at 256 m cells (3-4 chunks for the drop spread): merge
    // the chunk meshes back into ONE 'courier-drops' mesh, same material/glow.
    const chunks: THREE.Mesh[] = [];
    for (const c of this.group.children) if ((c as THREE.Mesh).isMesh && c.name.startsWith('courier-drops@')) chunks.push(c as THREE.Mesh);
    if (chunks.length > 1) {
      const merged = mergeGeometries(chunks.map((m) => m.geometry), false);
      if (merged) {
        for (const m of chunks) { this.group.remove(m); m.geometry.dispose(); }
        merged.computeBoundingSphere();
        const mesh = new THREE.Mesh(merged, sharedDressMaterial());
        mesh.name = 'courier-drops'; mesh.castShadow = false; mesh.receiveShadow = true;
        mesh.matrixAutoUpdate = false;
        this.group.add(mesh);
        if (merged.boundingSphere) cullByDistance(mesh, merged.boundingSphere, 600);
      }
    }
  }

  private buildCouriers() {
    this.bikes = new THREE.InstancedMesh(bikeGeometry(), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.35 }), N_COURIERS);
    this.riders = new THREE.InstancedMesh(riderGeometry(), mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.02 }), N_COURIERS);
    for (const m of [this.bikes, this.riders]) { m.name = 'courier-' + (m === this.bikes ? 'bikes' : 'riders'); m.frustumCulled = false; m.visible = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.group.add(m); }
    for (let i = 0; i < N_COURIERS; i++) {
      const horiz = i % 2 === 0;
      const line = (Math.floor(i * 37 % 7) - 3) * PITCH;
      const dir: 1 | -1 = i % 3 === 0 ? -1 : 1;
      const along = -300 + (i * 53) % 620;
      this.couriers.push({ axis: horiz ? 'x' : 'z', line, dir, along, nextJ: nextMultiple(along, dir), speed: 7 + (i % 4) * 0.7, waitT: 0, phase: i * 1.37 });
      this._c.setHex(COLORS[i % COLORS.length]);
      this.bikes.setColorAt(i, this._c);
      this.riders.setColorAt(i, this._c);
    }
    if (this.bikes.instanceColor) this.bikes.instanceColor.needsUpdate = true;
    if (this.riders.instanceColor) this.riders.instanceColor.needsUpdate = true;
  }

  private courierPos(c: Courier, t: number): [number, number, number] {
    const weave = Math.sin(t * 1.3 + c.phase) * 0.45;
    if (c.axis === 'x') return [c.along, c.line + (c.dir > 0 ? 2.2 : -2.2) + weave, c.dir > 0 ? Math.PI / 2 : -Math.PI / 2];
    return [c.line + (c.dir > 0 ? -2.2 : 2.2) + weave, c.along, c.dir > 0 ? 0 : Math.PI];
  }

  private spawnVans() {
    for (let i = 0; i < N_VANS; i++) {
      const v: Van = { v: null, driver: null, goalX: DEPOT.x, goalZ: 0, respawnT: i === 0 ? 0 : 0.1 * i };
      this.vans.push(v);
      if (v.respawnT <= 0) this.respawnVan(v, i);
    }
  }

  private respawnVan(van: Van, idx = 0) {
    const kind = 'delivery' in VEHICLE_SPECS ? 'delivery' : 'sedan';
    const pos = new THREE.Vector3(DEPOT.x + idx * 6 - 9, 0.9, idx % 2 ? -2.2 : 2.2);
    const y = idx % 2 ? Math.PI / 2 : -Math.PI / 2;
    let v: any;
    try { v = this.game.spawnVehicle(kind, pos, y, COLORS[idx % COLORS.length]); }
    catch { v = this.game.spawnVehicle('sedan', pos, y); }
    if (!v) return;
    van.v = v;
    try {
      van.driver = this.game.traffic.adopt(v, 0);
      van.driver.civilian = false; van.driver.cruise = 9; van.driver.obeySignals = true; van.driver.hold = false;
    } catch { van.driver = null; }
    const d = this.drops[Math.floor(Math.random() * this.drops.length)];
    van.goalX = d.x; van.goalZ = d.z;
    if (van.driver) van.driver.goal = new THREE.Vector3(d.x, 0, d.z);
    van.respawnT = 0;
  }

  private slow: number[] = [];
  private updateCouriers(dt: number, t: number, px: number, pz: number) {
    const cam = this.game.gfx.camera.position;
    let anyNear = false;
    for (let i = 0; i < this.couriers.length; i++) {
      const c = this.couriers[i];
      const [x, z] = this.courierPos(c, t);
      if (Math.hypot(cam.x - x, cam.z - z) <= 350) anyNear = true;
    }
    if (!anyNear && !this.run) { this.visible = false; this.bikes.visible = false; this.riders.visible = false; return; }
    if (!this.visible) { this.visible = true; this.bikes.visible = true; this.riders.visible = true; }
    // slow vehicles, read once a frame: `position` asks the physics engine every time (12 couriers x all vehicles x 2 cost 0.7 ms)
    const slow = this.slow; slow.length = 0;
    for (const v of this.game.vehicles) if (Math.abs(v.speed) < 4) { const p = v.position; slow.push(p.x, p.z); }
    for (let i = 0; i < this.couriers.length; i++) {
      const c = this.couriers[i];
      if (c.waitT > 0) { c.waitT -= dt; }
      else {
        // slow near the next intersection (couriers wait at crossings)
        const dJ = Math.abs(c.nextJ - c.along);
        let sp = c.speed * (dJ < 14 ? 0.55 : 1);
        // yield to a slow vehicle right ahead in the lane
        const ax = c.axis === 'x' ? c.along + c.dir * 5 : c.line;
        const az = c.axis === 'x' ? c.line : c.along + c.dir * 5;
        for (let k = 0; k < slow.length; k += 2) { const ex = slow[k] - ax, ez = slow[k + 1] - az; if (ex * ex + ez * ez < 16) { sp *= 0.4; break; } }
        c.along += c.dir * sp * dt;
        if ((c.dir > 0 && c.along >= c.nextJ) || (c.dir < 0 && c.along <= c.nextJ)) this.turn(c);
      }
      const [x, z, yaw] = this.courierPos(c, t);
      if (Math.hypot(cam.x - x, cam.z - z) > 350) {
        this._m.makeScale(0, 0, 0);
        this.bikes.setMatrixAt(i, this._m);
        this.riders.setMatrixAt(i, this._m);
        continue;
      }
      const y = this.ground(x, z);
      const lean = c.waitT > 0 ? 0 : Math.sin(t * 1.3 + c.phase) * 0.07;
      this._e.set(0, yaw, lean, 'YXZ'); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(x, y, z), this._q, this._s);
      this.bikes.setMatrixAt(i, this._m);
      this._e.set(0.12, yaw, lean * 1.4, 'YXZ'); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(x, y, z), this._q, this._s);
      this.riders.setMatrixAt(i, this._m);
    }
    this.bikes.instanceMatrix.needsUpdate = true;
    this.riders.instanceMatrix.needsUpdate = true;
  }

  private turn(c: Courier) {
    const j = Math.round(c.nextJ / PITCH) * PITCH;
    if (Math.random() < 0.45) {
      // turn onto the crossing road (line = old travel axis value)
      const cross = c.axis === 'x' ? c.line : c.along;
      c.axis = c.axis === 'x' ? 'z' : 'x';
      c.line = j; c.dir = Math.random() < 0.5 ? 1 : -1;
      c.along = cross;
      c.nextJ = nextMultiple(c.along, c.dir);
      if (Math.random() < 0.3) c.waitT = 0.6 + Math.random() * 1.2;
    } else {
      c.nextJ += c.dir * PITCH;
      if (Math.random() < 0.18) c.waitT = 0.5 + Math.random() * 1.0;
    }
    // stay inside the city grid
    const lim = 6 * PITCH;
    if (Math.abs(c.line) > lim) c.line = -Math.sign(c.line) * lim;
    if (Math.abs(c.along) > lim + PITCH) { c.along = -Math.sign(c.along) * lim; c.nextJ = nextMultiple(c.along, c.dir); }
  }

  private ground(x: number, z: number): number {
    try { const y = (this.game.city as any).heightAt?.(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private updateVans(dt: number) {
    for (let vi = 0; vi < this.vans.length; vi++) {
      const van = this.vans[vi];
      if (van.respawnT > 0) { van.respawnT -= dt; if (van.respawnT <= 0) this.respawnVan(van, vi); continue; }
      const v = van.v;
      if (!v || v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
        if (v && this.game.vehicles.includes(v)) this.game.removeVehicle(v);
        van.v = null; van.driver = null; van.respawnT = 8;
        continue;
      }
      if (this.game.player.vehicle === v) continue; // player is driving it
      if (!van.driver || v.driver !== 'ai') {
        try { van.driver = this.game.traffic.adopt(v, 0); van.driver.civilian = false; van.driver.cruise = 9; van.driver.obeySignals = true; } catch { continue; }
      }
      if (van.driver) {
        const d = Math.hypot(v.position.x - van.goalX, v.position.z - van.goalZ);
        if (d < 20) {
          const nd = this.drops[Math.floor(Math.random() * this.drops.length)];
          van.goalX = nd.x; van.goalZ = nd.z;
          van.driver.goal = new THREE.Vector3(nd.x, 0, nd.z);
          van.driver.hold = false;
        }
      }
    }
  }

  private nearestDrop(px: number, pz: number, max: number): Drop | null {
    let best: Drop | null = null, bd = max;
    for (const d of this.drops) { const dist = Math.hypot(px - d.x, pz - d.z); if (dist < bd) { bd = dist; best = d; } }
    return best;
  }

  private startRun(from: Drop | null) {
    const pool = this.drops.filter((d) => d !== from);
    const stops: number[] = [];
    while (stops.length < 3 && pool.length) {
      const d = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      stops.push(this.drops.indexOf(d));
    }
    if (stops.length < 3) return;
    this.run = { stops, idx: 0, deadline: this.game.time + LEG_SECS };
    this.game.bus.emit('toast', { big: 'COURIER RUN STARTED', small: `3 drops · ${LEG_SECS}s each · follow the gold blip` });
  }

  private deliver() {
    if (!this.run) return;
    const d = this.drops[this.run.stops[this.run.idx]];
    const onTime = this.game.time <= this.run.deadline;
    const pay = onTime ? 90 + Math.floor(Math.random() * 61) : 60 + Math.floor(Math.random() * 31);
    this.deliveries++;
    this.game.bus.emit('cash', { amount: pay, reason: 'courier drop' });
    this.game.bus.emit('toast', { big: onTime ? 'DELIVERED ON TIME' : 'DELIVERED LATE', small: `+${pay} dollars${onTime ? '' : ' · no tip'}` });
    this.run.idx++;
    if (this.run.idx >= this.run.stops.length) {
      this.runsDone++;
      this.game.bus.emit('toast', { big: 'RUN COMPLETE', small: `All 3 drops made · ${this.deliveries} deliveries total` });
      this.run = null;
    } else this.run.deadline = this.game.time + LEG_SECS;
  }

  update(dt: number) {
    const p = this.game.player.position;
    const t = this.game.time;
    if (this.run) this.game.frameBlips.push({ x: this.drops[this.run.stops[this.run.idx]].x, z: this.drops[this.run.stops[this.run.idx]].z, color: '#ffd25a', size: 10 });
    this.updateCouriers(dt, t, p.x, p.z);
    this.updateVans(dt);
    let text = '';
    const onFoot = !this.game.player.vehicle;
    if (this.run) {
      const d = this.drops[this.run.stops[this.run.idx]];
      const left = Math.max(0, Math.ceil(this.run.deadline - t));
      text = `DROP ${this.run.idx + 1}/3 · ${left}s LEFT · ${Math.round(Math.hypot(p.x - d.x, p.z - d.z))}m`;
      if (onFoot && Math.hypot(p.x - d.x, p.z - d.z) < 4) text += '\nE — DELIVER PARCEL';
    } else if (onFoot) {
      if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 4) text = 'E — Take a 3-drop courier run';
      else if (this.nearestDrop(p.x, p.z, 4)) text = 'E — Take a 3-drop courier run from here';
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!onFoot || !this.game.input.pressed('KeyE')) return;
    if (this.run) {
      const d = this.drops[this.run.stops[this.run.idx]];
      if (Math.hypot(p.x - d.x, p.z - d.z) < 4) this.deliver();
      return;
    }
    if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 4) this.startRun(null);
    else { const d = this.nearestDrop(p.x, p.z, 4); if (d) this.startRun(d); }
  }
}

function nextMultiple(v: number, dir: 1 | -1): number {
  return dir > 0 ? (Math.floor(v / PITCH) + 1) * PITCH : (Math.ceil(v / PITCH) - 1) * PITCH;
}
