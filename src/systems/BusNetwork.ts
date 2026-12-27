/**
 * S40 — The Bayline bus network. Four grid routes, six real 'bus' vehicles
 * driven by the existing Traffic/Driver lane AI toward route termini, 24
 * signed stops with waiting peds and a 90 s headway board. Board with E at
 * a dwelling bus for $2 and ride frozen on the bus; take a depot shift by
 * pressing E at a resting bus and pick up passengers to earn cash.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { mats } from '../render/Mats';
import { canvasTex } from '../world/Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

interface Route {
  id: number; name: string; color: number; css: string;
  axis: 'x' | 'z'; a: number; b: number; line: number; // travel axis, ends, fixed coord
  headwayT: number; nextT: number;
}
interface Stop {
  id: number; route: number; x: number; z: number; // sidewalk point
  lx: number; lz: number; // bus lane point
  side: 1 | -1; cd: number;
}
interface Bus {
  v: Vehicle; route: number; driver: Driver | null;
  targetEnd: 0 | 1; lastStop: number; dwellT: number; traversals: number;
  depotT: number; respawnT: number; legT?: number; stripe: THREE.Mesh | null;
}
const STRIPE_GEO = new THREE.BoxGeometry(2.5, 0.18, 11.5);
interface Waiter { m: CharacterModel; stop: number; pos: THREE.Vector3; respawnT: number; }

const ROUTES: Route[] = [
  { id: 0, name: '1 CROWN HEIGHTS LOOP', color: 0x36a2ff, css: '#36a2ff', axis: 'x', a: -246, b: 246, line: 0, headwayT: 90, nextT: 20 },
  { id: 1, name: '2 NEON STRIP', color: 0xff4fd8, css: '#ff4fd8', axis: 'z', a: -164, b: 246, line: 164, headwayT: 90, nextT: 35 },
  { id: 2, name: '3 DOCKS SHUTTLE', color: 0xffb020, css: '#ffb020', axis: 'x', a: -492, b: -164, line: 82, headwayT: 90, nextT: 50 },
  { id: 3, name: '4 SUNSET SHORE', color: 0x3fe07a, css: '#3fe07a', axis: 'x', a: -164, b: 328, line: 410, headwayT: 90, nextT: 65 },
];
const FARE = 2;
const SHIFT_LEN = 360; // s

export class BusNetwork implements System {
  private group = new THREE.Group();
  private stops: Stop[] = [];
  private buses: Bus[] = [];
  private waiters: Waiter[] = [];
  private signTex!: THREE.CanvasTexture;
  private hint: HTMLDivElement;
  private visible = false;
  private signT = 0;
  // riding
  private riding: Bus | null = null;
  private rideRoute = -1;
  // driver shift
  private shift: { bus: Bus; left: number; pickups: number } | null = null;
  private prevPlayerVeh: Vehicle | null = null;
  private _p = new THREE.Vector3();
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _s = new THREE.Vector3(1, 1, 1);
  private _e = new THREE.Euler();

  constructor(private game: Game) {
    (game as any).buses = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfe9ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildStops();
    this.buildKit();
    this.buildSigns();
    this.spawnBuses();
    this.buildWaiters();
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    let nearest = 1e9;
    for (const s of this.stops) nearest = Math.min(nearest, Math.hypot(p.x - s.x, p.z - s.z));
    return {
      active: this.visible || !!this.riding || !!this.shift, visible: this.visible,
      buses: this.buses.filter((b) => b.respawnT <= 0).length,
      riders: this.riding ? 1 : 0, stops: this.stops.length,
      routes: ROUTES.map((r) => ({ id: r.id, nextBus: Math.ceil(r.nextT) })),
      shift: this.shift ? { left: Math.ceil(this.shift.left), pickups: this.shift.pickups } : null,
      ridingRoute: this.rideRoute, waiters: this.waiters.filter((w) => w.m.object.visible).length,
      nearestStop: +nearest.toFixed(1),
    };
  }

  private endPoint(r: Route, end: 0 | 1): { x: number; z: number; yaw: number } {
    // lane offset for right-hand traffic heading toward the end
    const towardB = end === 1;
    if (r.axis === 'x') {
      const off = towardB ? 2.2 : -2.2; // heading +x: right is +z; heading -x: right is -z
      return { x: towardB ? r.b : r.a, z: r.line + off, yaw: towardB ? Math.PI / 2 : -Math.PI / 2 };
    }
    const off = towardB ? -2.2 : 2.2; // heading +z: right is -x; heading -z: right is +x
    return { x: r.line + off, z: towardB ? r.b : r.a, yaw: towardB ? 0 : Math.PI };
  }

  private buildStops() {
    let id = 0;
    for (const r of ROUTES) {
      for (const frac of [0.2, 0.5, 0.8]) {
        for (const side of [1, -1] as const) {
          const along = (Math.floor((r.a + (r.b - r.a) * frac) / 82) + 0.5) * 82; // middle of the block: a bus never stands in a crossing
          // sidewalk at +-11 from road centre; lane point is on the opposite kerb side
          // for the travel direction that passes this side (right-hand traffic)
          const x = r.axis === 'x' ? along : r.line + side * 11;
          const z = r.axis === 'x' ? r.line + side * 11 : along;
          const lx = r.axis === 'x' ? along : r.line + side * 2.2;
          const lz = r.axis === 'x' ? r.line + side * 2.2 : along;
          this.stops.push({ id: id++, route: r.id, x, z, lx, lz, side, cd: 0 });
        }
      }
    }
  }

  private buildKit() {
    const k = new DressKit(256);
    for (const s of this.stops) {
      const r = ROUTES[s.route];
      const horiz = r.axis === 'x';
      const yaw = horiz ? 0 : Math.PI / 2;
      // pole + glowing route strip + shelter on alternate stops
      k.prism(s.x, 0.18, s.z, 0.09, 2.6, 0x2c333a, 6);
      k.box(s.x, 0.18, s.z, 0.35, 0.35, 1.8, r.color, yaw, 1.4);
      k.box(s.x, 0.18, s.z, 1.9, 0.45, 0.5, 0x3a454e, yaw);
      if (s.id % 2 === 0) {
        for (const o of [-1.1, 1.1]) {
          const px = horiz ? s.x + o : s.x, pz = horiz ? s.z : s.z + o;
          k.prism(px, 0.18, pz, 0.09, 2.5, 0x2c333a, 6);
        }
        k.box(s.x, 2.55, s.z, 3.1, 0.12, 1.7, r.color, yaw, 1.0);
        k.box(s.x, 0.18, s.z, 1.8, 0.42, 0.55, 0x6a4630, yaw);
      }
    }
    // depot canopies at each route's first terminus
    for (const r of ROUTES) {
      const e = this.endPoint(r, 0);
      const horiz = r.axis === 'x';
      const cx = horiz ? e.x + 24 : r.line + 11, cz = horiz ? r.line + 11 : e.z + 24; // the end point lies on the cross street: 24 m into the block is pavement
      k.box(cx, 3.2, cz, horiz ? 7 : 2.2, 0.18, horiz ? 2.2 : 7, r.color, 0, 1.2);
      for (const ox of [-2.8, 2.8]) for (const oz of [-0.8, 0.8]) {
        k.prism(horiz ? cx + ox : cx + oz, 0.18, horiz ? cz + oz : cz + ox, 0.1, 3.2, 0x2c333a, 6);
      }
      k.box(cx, 0.18, cz, horiz ? 6 : 1.6, 0.25, horiz ? 1.6 : 6, 0x39434e);
    }
    k.flush(this.group, 'bus-stops', sharedDressMaterial(), 600, true);
  }

  private buildSigns() {
    this.signTex = canvasTex(1024, 512, () => {});
    this.drawSigns();
    const mat = mats.basic({ map: this.signTex, side: THREE.DoubleSide });
    for (const r of ROUTES) {
      const geo = new THREE.PlaneGeometry(3.2, 0.8);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      const y0 = 1 - (r.id + 1) * 0.25; // top of plane -> strip top (y0 + 0.25)
      for (let i = 0; i < uv.count; i++) uv.setY(i, y0 + (geo.attributes.position.getY(i) > 0 ? 0.25 : 0));
      const inst = new THREE.InstancedMesh(geo, mat, 6);
      let idx = 0;
      for (const s of this.stops) {
        if (s.route !== r.id) continue;
        const horiz = r.axis === 'x';
        this._e.set(0, horiz ? Math.PI / 2 : 0, 0);
        this._q.setFromEuler(this._e);
        this._m.compose(this._p.set(s.x, 3.0, s.z), this._q, this._s);
        inst.setMatrixAt(idx++, this._m);
      }
      inst.count = idx;
      inst.instanceMatrix.needsUpdate = true;
      this.group.add(inst);
    }
  }

  private drawSigns() {
    const c = this.signTex.image as HTMLCanvasElement;
    const g = c.getContext('2d');
    if (!g) return;
    for (const r of ROUTES) {
      const y = r.id * 128;
      g.fillStyle = '#0c1620'; g.fillRect(0, y, 1024, 128);
      g.fillStyle = r.css; g.fillRect(0, y, 1024, 10); g.fillRect(0, y + 118, 1024, 10);
      g.font = 'bold 54px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillStyle = '#eaf6ff'; g.fillText(`BAYLINE  ${r.name}`, 36, y + 48);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.fillStyle = r.css;
      g.textAlign = 'right'; g.fillText(`NEXT BUS ${Math.max(0, Math.ceil(r.nextT))}s`, 988, y + 48);
      g.font = 'bold 30px Rajdhani, sans-serif'; g.fillStyle = '#9fb4c2';
      g.textAlign = 'left'; g.fillText('FARE $2  ·  E TO BOARD', 36, y + 98);
    }
    this.signTex.needsUpdate = true;
  }

  private spawnBuses() {
    const plan: [number, number, 0 | 1][] = [[0, 0.15, 1], [0, 0.7, 0], [1, 0.3, 1], [2, 0.4, 1], [3, 0.15, 1], [3, 0.75, 0]];
    for (const [ri, frac, toward] of plan) {
      const r = ROUTES[ri];
      const along = r.a + (r.b - r.a) * frac;
      const pos = r.axis === 'x'
        ? new THREE.Vector3(along, 0.9, r.line + (toward === 1 ? 2.2 : -2.2))
        : new THREE.Vector3(r.line + (toward === 1 ? -2.2 : 2.2), 0.9, along);
      const yaw = r.axis === 'x' ? (toward === 1 ? Math.PI / 2 : -Math.PI / 2) : (toward === 1 ? 0 : Math.PI);
      const v = this.game.spawnVehicle('bus', pos, yaw);
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = false; d.cruise = 9; d.obeySignals = true; d.fleet = true;
      const bus: Bus = { v, route: ri, driver: d, targetEnd: toward, lastStop: -1, dwellT: 0, traversals: 0, depotT: 0, respawnT: 0, stripe: this.addStripe(v, r.color) };
      d.goal = new THREE.Vector3();
      this.setGoal(bus);
      this.buses.push(bus);
    }
  }

  private addStripe(v: Vehicle, color: number): THREE.Mesh {
    // One shared geometry, one cached mats.std look per route colour.
    const stripe = new THREE.Mesh(STRIPE_GEO, mats.std({ color, emissive: color, emissiveIntensity: 0.35, roughness: 0.4 }));
    stripe.position.set(0, 3.55, 0);
    v.mesh.add(stripe);
    return stripe;
  }

  private setGoal(bus: Bus) {
    if (!bus.driver) return;
    // the next stop on this side of the road, the end of the line after the last one (aiming at the far end, a bus that had turned round the
    // block came back along a parallel street and missed its stops)
    const r = ROUTES[bus.route], x = r.axis === 'x', dir = bus.targetEnd === 1 ? 1 : -1, side = x ? dir : -dir;
    let e: { x: number; z: number } = this.endPoint(r, bus.targetEnd), best = Infinity, from = -Infinity;
    for (const s of this.stops) if (s.route === r.id && s.id >> 1 === bus.lastStop >> 1) from = (x ? s.lx : s.lz) * dir;
    for (const s of this.stops) { const a = (x ? s.lx : s.lz) * dir; if (s.route === r.id && s.side === side && a > from + 1 && a < best) { best = a; e = { x: s.lx, z: s.lz }; } }
    bus.driver.goal = new THREE.Vector3(e.x, 0, e.z);
    bus.driver.goalWay = { axis: r.axis, dir }; bus.driver.replan();
    bus.driver.hold = false; bus.legT = 0;
  }

  private buildWaiters() {
    for (let i = 0; i < 12; i++) {
      const s = this.stops[(i * 7) % this.stops.length];
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.13 + i * 0.37));
      const pos = new THREE.Vector3(s.x, 0.18, s.z);
      m.object.position.copy(pos);
      m.object.visible = false;
      this.group.add(m.object);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.waiters.push({ m, stop: s.id, pos, respawnT: 0 });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    let camNear = false;
    for (const r of ROUTES) if (Math.hypot(cam.x - r.a, cam.z - r.line) < 700 || Math.hypot(cam.x - r.b, cam.z - r.line) < 700) camNear = true;
    if (!camNear && !this.riding && !this.shift) {
      if (this.visible) { this.visible = false; this.group.visible = false; this.hint.style.opacity = '0'; }
      return;
    }
    if (!this.visible) { this.visible = true; this.group.visible = true; }

    for (const r of ROUTES) {
      r.nextT -= dt;
      if (r.nextT <= 0) r.nextT = r.headwayT;
    }
    this.signT -= dt;
    if (this.signT <= 0) { this.signT = 2; this.drawSigns(); }
    for (const s of this.stops) if (s.cd > 0) s.cd -= dt;

    for (const b of this.buses) this.updateBus(b, dt);
    this.updateWaiters(dt);
    this.updateRiding(dt);
    this.updateShift(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE') && (this.riding || this.shift || !(this.game as any).interact?.shownId)) this.onInteract(); // a prompt on screen comes first
  }

  private updateBus(b: Bus, dt: number) {
    if (b.respawnT > 0) {
      b.respawnT -= dt;
      if (b.respawnT <= 0) this.respawnBus(b);
      return;
    }
    const v = b.v;
    if (b.stripe) {
      const cam = this.game.gfx.camera.position;
      b.stripe.visible = Math.hypot(cam.x - v.position.x, cam.z - v.position.z) <= 350;
    }
    if (v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
      b.respawnT = 8;
      if (this.game.vehicles.includes(v)) this.game.removeVehicle(v);
      if (this.riding === b) this.dropRiding('BUS OUT OF SERVICE');
      return;
    }
    if (this.shift?.bus === b) return; // player is driving it
    const d = b.driver;
    if (!d) return;
    if (b.depotT > 0) {
      b.depotT -= dt;
      v.doorsOpen = true; v.hazards = true;
      if (b.depotT <= 0) { v.doorsOpen = false; v.hazards = false; b.traversals = 0; this.setGoal(b); }
      return;
    }
    if (b.dwellT > 0) {
      b.dwellT -= dt;
      v.doorsOpen = true; v.hazards = true;
      if (b.dwellT <= 0) { v.doorsOpen = false; v.hazards = false; this.setGoal(b); }
      return;
    }
    // no way to the stop (closed street): on to the end of the line
    if ((b.legT = (b.legT ?? 0) + dt) > 90 && d.goal) { b.legT = -1e9; const e = this.endPoint(ROUTES[b.route], b.targetEnd); d.goal.set(e.x, 0, e.z); d.replan(); }
    // overshoot safety: past the terminus by > 40 m along the route axis -> reverse
    {
      const r = ROUTES[b.route];
      const along = r.axis === 'x' ? v.position.x : v.position.z;
      const end = b.targetEnd === 1 ? r.b : r.a;
      if ((b.targetEnd === 1 && along > end + 40) || (b.targetEnd === 0 && along < end - 40)) {
        b.targetEnd = b.targetEnd === 1 ? 0 : 1; this.setGoal(b); return;
      }
    }
    // arrival at terminus: reverse, sometimes take a depot break
    const e = this.endPoint(ROUTES[b.route], b.targetEnd);
    if (Math.hypot(v.position.x - e.x, v.position.z - e.z) < 22) {
      b.targetEnd = b.targetEnd === 1 ? 0 : 1; b.lastStop = -1;
      b.traversals++;
      if (b.traversals >= 3) {
        d.hold = true; d.goal = null;
        b.depotT = 30;
        this.game.bus.emit('toast', { big: `${ROUTES[b.route].name} ON BREAK`, small: 'Driver resting at the depot. E to take the shift.' });
      } else this.setGoal(b);
      return;
    }
    // dwell at the next stop on our side of the road. Both sides of a stop (ids 2n, 2n+1) lie within reach of each other: they count as one,
    // else the bus serves them in turn and never drives on. 5 m along: the bus stands clear of the crossing before the stop
    const ax = ROUTES[b.route].axis === 'x', line = ROUTES[b.route].line;
    for (const s of this.stops) {
      if (s.route !== b.route || s.id >> 1 === b.lastStop >> 1) continue;
      const along = ax ? v.position.x - s.lx : v.position.z - s.lz, off = (ax ? v.position.z : v.position.x) - line;
      if (Math.abs(along) < 5 && Math.abs(off) < 12 && off * s.side >= 0) {
        b.lastStop = s.id; b.dwellT = 5;
        d.hold = true;
        if (Math.hypot(this.game.player.position.x - s.x, this.game.player.position.z - s.z) < 30) {
          this.game.bus.emit('toast', { big: `${ROUTES[b.route].name} AT STOP`, small: 'Doors open. E to board for $2.' });
        }
        break;
      }
    }
  }

  private respawnBus(b: Bus) {
    const r = ROUTES[b.route];
    const e = this.endPoint(r, 0);
    b.v = this.game.spawnVehicle('bus', new THREE.Vector3(e.x, 0.9, e.z), e.yaw);
    b.driver = this.game.traffic.adopt(b.v, 0);
    b.driver.civilian = false; b.driver.cruise = 9; b.driver.fleet = true;
    b.stripe = this.addStripe(b.v, ROUTES[b.route].color);
    b.targetEnd = 1; b.lastStop = -1; b.dwellT = 0; b.depotT = 0; b.traversals = 0;
    this.setGoal(b);
  }

  private updateWaiters(dt: number) {
    const p = this.game.player.position;
    for (const w of this.waiters) {
      if (w.respawnT > 0) {
        w.respawnT -= dt;
        if (w.respawnT <= 0) {
          const s = this.stops[Math.floor(Math.random() * this.stops.length)];
          w.stop = s.id;
          w.pos.set(s.x, 0.18, s.z);
        }
        continue;
      }
      const s = this.stops[w.stop];
      const near = Math.hypot(p.x - s.x, p.z - s.z) < 120;
      w.m.object.visible = near;
      if (near) {
        w.m.object.position.copy(w.pos);
        w.m.update(dt);
        // board when a bus dwells at this stop
        for (const b of this.buses) {
          if (b.route === s.route && b.dwellT > 0 && b.lastStop === s.id) {
            w.respawnT = 15 + Math.random() * 10;
            w.m.object.visible = false;
            break;
          }
        }
      }
    }
  }

  private updateRiding(dt: number) {
    void dt;
    if (!this.riding) return;
    const b = this.riding;
    if (b.respawnT > 0 || b.v.destroyed) { this.dropRiding('BUS OUT OF SERVICE'); return; }
    this._p.copy(b.v.position).setY(b.v.position.y + 0.7);
    this.game.player.teleport(this._p);
    this.game.player.facing = b.v.yaw;
    // auto-alight at a stop the player picked implicitly: stay until E
  }

  private dropRiding(msg: string) {
    this.riding = null; this.rideRoute = -1;
    this.game.player.frozen = false;
    this.game.bus.emit('toast', { big: msg, small: 'You are back on foot.' });
  }

  private updateShift(dt: number) {
    const pv = this.game.player.vehicle;
    if (!this.shift) {
      if (this.prevPlayerVeh && pv !== this.prevPlayerVeh && this.prevPlayerVeh.kind === 'bus') {
        // player just left a bus: if it was a shift bus, the shift is over
        for (const b of this.buses) if (b.v === this.prevPlayerVeh && b.respawnT <= 0) this.endShift(b, 'EXITED');
      }
      this.prevPlayerVeh = pv;
      return;
    }
    const b = this.shift.bus;
    if (pv !== b.v) { this.endShift(b, 'EXITED'); return; }
    this.shift.left -= dt;
    // passenger pickups: pass a stop lane point
    for (const s of this.stops) {
      if (s.route !== b.route || s.cd > 0) continue;
      if (Math.hypot(pv.position.x - s.lx, pv.position.z - s.lz) < 6) {
        s.cd = 20; this.shift.pickups++;
        this.game.bus.emit('toast', { big: 'PASSENGER ON BOARD', small: `${this.shift.pickups} picked up this shift` });
      }
    }
    if (this.shift.left <= 0) this.endShift(b, 'TIME UP');
  }

  private endShift(b: Bus, why: string) {
    const s = this.shift; if (!s) return;
    this.shift = null;
    if (this.game.player.vehicle === b.v) this.game.player.exit();
    if (b.respawnT <= 0 && !b.v.destroyed) {
      b.driver = this.game.traffic.adopt(b.v, 0);
      b.driver.civilian = false; b.driver.cruise = 9; b.driver.fleet = true;
      b.depotT = 0; b.dwellT = 0;
      this.setGoal(b);
    }
    if (s.pickups >= 8) {
      const pay = Math.min(500, 250 + (s.pickups - 8) * 30);
      this.game.bus.emit('cash', { amount: pay, reason: `bus shift (${s.pickups} pickups)` });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `${s.pickups} passengers · +${pay} dollars` });
    } else if (s.pickups >= 4) {
      this.game.bus.emit('cash', { amount: 150, reason: 'bus shift (short)' });
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${s.pickups} pickups — +150 dollars. Aim for 8 next time.` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `${why} · only ${s.pickups} pickups (need at least 4)` });
    }
  }

  private updateHint() {
    const p = this.game.player.position;
    let text = '';
    if (this.riding) text = `BAYLINE ${ROUTES[this.rideRoute].name} · E TO ALIGHT`;
    else if (this.shift) text = `SHIFT · ${Math.ceil(this.shift.left)}s LEFT · ${this.shift.pickups}/8 PICKUPS · PASS STOPS TO PICK PEOPLE UP`;
    else if (!this.game.player.vehicle) {
      for (const b of this.buses) {
        if (b.depotT > 0 && Math.hypot(p.x - b.v.position.x, p.z - b.v.position.z) < 6) {
          text = 'E - Take the bus shift (6 min, pick up 8 passengers)';
          break;
        }
      }
      if (!text) for (const b of this.buses) {
        if (b.dwellT > 0 && Math.hypot(p.x - b.v.position.x, p.z - b.v.position.z) < 10.5) {
          text = `E - Board ${ROUTES[b.route].name} ($2)`;
          break;
        }
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.riding) {
      const b = this.riding;
      this.riding = null; this.rideRoute = -1;
      this.game.player.frozen = false;
      let best: Stop | null = null, bd = 1e9;
      for (const s of this.stops) { const d = Math.hypot(p.x - s.x, p.z - s.z); if (d < bd) { bd = d; best = s; } }
      if (best) this.game.player.teleport(new THREE.Vector3(best.x, 0.18, best.z));
      this.game.bus.emit('toast', { big: 'ALIGHTED', small: 'Thanks for riding Bayline.' });
      return;
    }
    if (this.game.player.vehicle) return;
    // depot shift: press E next to a resting bus (toggleVehicle takes the nearest)
    for (const b of this.buses) {
      if (b.depotT > 0 && Math.hypot(p.x - b.v.position.x, p.z - b.v.position.z) < 6) {
        this.game.toggleVehicle();
        if (this.game.player.vehicle === b.v) {
          b.depotT = 0;
          this.shift = { bus: b, left: SHIFT_LEN, pickups: 0 };
          this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'Pick up 8 passengers in 6 minutes. Pass each stop to board them.' });
        }
        return;
      }
    }
    // board a dwelling bus
    for (const b of this.buses) {
      if (b.dwellT > 0 && Math.hypot(p.x - b.v.position.x, p.z - b.v.position.z) < 10.5) {
        if (this.game.player.cash < FARE) {
          this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Fare is $2. You have $${Math.floor(this.game.player.cash)}.` });
          return;
        }
        this.game.bus.emit('cash', { amount: -FARE, reason: 'bus fare' });
        this.riding = b; this.rideRoute = b.route;
        this.game.player.frozen = true;
        this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${ROUTES[b.route].name} · press E to alight` });
        return;
      }
    }
  }
}
