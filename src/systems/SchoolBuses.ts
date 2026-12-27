/**
 * S373 - Bayline School Buses. Four yellow 'bus' vehicles (spawnVehicle +
 * traffic.adopt, same pattern as BusNetwork) run three grid routes between the
 * depot at (-164, 369), the school at (-41, 123) and the z = 0 / z = 369 stop
 * clusters, only in the morning (07:00-08:30) and afternoon (14:30-16:30)
 * windows. 24 instanced kids with backpacks wait in pairs at signed stops,
 * board when a bus dwells and resettle when the bus reaches a terminus.
 * Two crossing guards raise STOP signs while a bus is near their stop.
 * DO: press E beside a bus on its depot break to drive a 5-minute run - pass
 * stops to pick up kids; 8+ pays 200-400 dollars, 5-7 pays 120, under 5 fails.
 * A kid left behind at a stop blips until collected.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { canvasTex } from '../world/Materials';

interface Route { id: number; name: string; axis: 'x' | 'z'; a: number; b: number; line: number; }
interface Stop { id: number; route: number; x: number; z: number; lx: number; lz: number; cd: number; school: boolean; }
interface SB { v: Vehicle; route: number; driver: Driver | null; targetEnd: 0 | 1; lastStop: number; dwellT: number; traversals: number; depotT: number; respawnT: number; }
interface Kid { stop: number; off: number; phase: number; aboard: boolean; }
interface Run { bus: SB; left: number; pickups: number; }

const ROUTES: Route[] = [
  { id: 0, name: 'SUNSET SHORE', axis: 'x', a: -164, b: 328, line: 410 },
  { id: 1, name: 'CROWN HEIGHTS', axis: 'z', a: 0, b: 410, line: -82 },
  { id: 2, name: 'CROWN AVENUE', axis: 'x', a: -246, b: 246, line: 0 },
];
const DEPOT = { x: -123, z: 410 };
const SCHOOL = { x: -41, z: 115 };
const RUN_LEN = 300, NEED = 8, MIN_PASS = 5;
const SHIRTS = [0xe74c3c, 0x3498db, 0xf1c40f, 0x2ecc71, 0x9b59b6, 0xe67e22, 0x1abc9c, 0xecf0f1];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function kidGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    paint(new THREE.BoxGeometry(0.34, 0.42, 0.22).translate(0, 0.21, 0), 0x2b2b30),
    paint(new THREE.BoxGeometry(0.42, 0.5, 0.26).translate(0, 0.67, 0), 0xffffff),
    paint(new THREE.BoxGeometry(0.3, 0.34, 0.14).translate(0, 0.68, -0.2), 0x5a4632),
    paint(new THREE.SphereGeometry(0.17, 8, 6).translate(0, 1.12, 0), 0xe8b98a),
  ], false)!;
}
function inWindow(h: number): boolean { return (h >= 7 && h < 8.5) || (h >= 14.5 && h < 16.5); }

export class SchoolBuses implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private stops: Stop[] = [];
  private buses: SB[] = [];
  private kids: Kid[] = [];
  private kidMesh!: THREE.InstancedMesh;
  private guardSigns: THREE.Mesh[] = [];
  private hint: HTMLDivElement;
  private visible = false;
  private inWin = false;
  private run: Run | null = null;
  private prevPlayerVeh: Vehicle | null = null;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).schoolBuses = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildStops();
    this.buildKit();
    this.buildKids();
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    let nearest = 1e9;
    for (const s of this.stops) nearest = Math.min(nearest, Math.hypot(p.x - s.x, p.z - s.z));
    return {
      active: this.inWin || !!this.run, visible: this.visible,
      buses: this.buses.filter((b) => b.respawnT <= 0).length,
      kids: this.kids.filter((k) => !k.aboard).length,
      stops: this.stops.length, run: this.run ? { left: Math.ceil(this.run.left), pickups: this.run.pickups } : null,
      nearestStop: +nearest.toFixed(1),
    };
  }

  private endPoint(r: Route, end: 0 | 1): { x: number; z: number; yaw: number } {
    const towardB = end === 1;
    const off = towardB ? -2.2 : 2.2; // right-hand traffic: heading +z is -x, heading +x is +z
    if (r.axis === 'x') return { x: towardB ? r.b : r.a, z: r.line - off, yaw: towardB ? Math.PI / 2 : -Math.PI / 2 };
    return { x: r.line + off, z: towardB ? r.b : r.a, yaw: towardB ? 0 : Math.PI };
  }

  private buildStops() {
    let id = 0;
    for (const r of ROUTES) {
      for (const frac of [0.25, 0.5, 0.75]) {
        for (const side of [1, -1] as const) {
          const along = (Math.floor((r.a + (r.b - r.a) * frac) / 82) + 0.5) * 82; // middle of the block: a bus never stands in a crossing
          const x = r.axis === 'x' ? along : r.line + side * 11;
          const z = r.axis === 'x' ? r.line + side * 11 : along;
          const lx = r.axis === 'x' ? along : r.line + side * 2.2;
          const lz = r.axis === 'x' ? r.line + side * 2.2 : along;
          this.stops.push({ id: id++, route: r.id, x, z, lx, lz, cd: 0, school: false });
        }
      }
    }
    // the school's own stop: the one on its side of the Crown Heights road
    for (const s of this.stops) if (s.route === 1 && s.lz === 123 && s.x > -82) s.school = true;
  }

  private buildKit() {
    const k = new DressKit(256);
    for (const s of this.stops) {
      const horiz = ROUTES[s.route].axis === 'x';
      const yaw = horiz ? 0 : Math.PI / 2;
      k.prism(s.x, 0.18, s.z, 0.09, 2.6, 0x2c333a, 6);
      k.box(s.x, 0.18, s.z, 2.0, 0.5, 0.16, 0xf1c40f, yaw, 1.0);
      k.box(s.x, 0.18, s.z, 1.8, 0.42, 0.55, 0x6a4630, yaw);
      if (s.school) {
        for (const o of [-1.2, 1.2]) k.prism(horiz ? s.x + o : s.x, 0.18, horiz ? s.z : s.z + o, 0.09, 2.6, 0x2c333a, 6);
        k.box(s.x, 2.6, s.z, 3.2, 0.12, 1.8, 0xf1c40f, yaw, 1.0);
      }
    }
    // depot canopy + sign at (-164, 369), just off the z = 369 road
    k.box(DEPOT.x, 0.18, DEPOT.z + 11, 9, 3.0, 2.2, 0x1f8a9e);
    k.box(DEPOT.x, 3.2, DEPOT.z + 11, 9.6, 0.18, 2.8, 0xf1c40f, 0, 1.2);
    for (const ox of [-4, 4]) for (const oz of [-0.9, 0.9]) k.prism(DEPOT.x + ox, 0.18, DEPOT.z + 11 + oz, 0.1, 3.2, 0x2c333a, 6);
    k.box(DEPOT.x, 0.18, DEPOT.z + 11, 8, 0.7, 0.14, 0x0c1620, 0, 0);
    // crossing guards: hi-vis bodies at the school stop and the depot stop
    for (const [gx, gz] of [[SCHOOL.x + 1.6, SCHOOL.z], [DEPOT.x - 8, DEPOT.z + 11]]) {
      k.box(gx, 0.18, gz, 0.4, 0.85, 0.28, 0xff8c1a);
      k.prism(gx, 1.03, gz, 0.16, 0.42, 0xe8b98a, 8);
      k.prism(gx + 0.9, 0.18, gz, 0.06, 1.4, 0x2c333a, 6);
    }
    k.flush(this.group, 'school-stops', sharedDressMaterial(), 600, true);
    // STOP signs (separate meshes so they can rotate when a bus is near)
    const signTex = canvasTex(256, 256, (g) => {
      g.fillStyle = '#d92323'; g.beginPath(); g.arc(128, 128, 118, 0, 7); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 62px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('STOP', 128, 130);
    });
    const mat = new THREE.MeshBasicMaterial({ map: signTex, side: THREE.DoubleSide });
    for (const [gx, gz] of [[SCHOOL.x + 1.6 + 0.9, SCHOOL.z], [DEPOT.x - 8 + 0.9, DEPOT.z + 11]]) {
      const m = new THREE.Mesh(new THREE.CircleGeometry(0.55, 20), mat);
      m.position.set(gx, 1.75, gz);
      this.group.add(m);
      this.guardSigns.push(m);
    }
  }

  private buildKids() {
    this.kidMesh = new THREE.InstancedMesh(kidGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85 }), 24);
    this.kidMesh.castShadow = true;
    this.kidMesh.name = 'school-kids';
    for (let i = 0; i < 24; i++) {
      this.kids.push({ stop: (i * 5) % this.stops.length, off: (i % 2) * 0.75 - 0.4, phase: i * 1.7, aboard: false });
      this.kidMesh.setColorAt(i, this._c.set(SHIRTS[i % SHIRTS.length]));
    }
    this.kidMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.kidMesh);
    this.folk = dressPeople(this.kidMesh, 'casual', { trial: true, owner: this.kidMesh, act: (i) => (i % 2 ? 'talk' : 'stand'), scale: 0.68, look: () => ({ beard: false, jacket: null, tie: null, coat: false, bag: 'pack', skirt: undefined, dress: false }) });
  }

  private spawnBus(route: number, frac: number, toward: 0 | 1): SB {
    const r = ROUTES[route];
    const along = r.a + (r.b - r.a) * frac;
    const pos = r.axis === 'x'
      ? new THREE.Vector3(along, 0.9, r.line + (toward === 1 ? 2.2 : -2.2))
      : new THREE.Vector3(r.line + (toward === 1 ? -2.2 : 2.2), 0.9, along);
    const yaw = r.axis === 'x' ? (toward === 1 ? Math.PI / 2 : -Math.PI / 2) : (toward === 1 ? 0 : Math.PI);
    const v = this.game.spawnVehicle('bus', pos, yaw, 0xf1c40f);
    const d = this.game.traffic.adopt(v, 0);
    d.civilian = false; d.cruise = 8; d.obeySignals = true; d.fleet = true; d.goal = new THREE.Vector3();
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.22, 11.6), new THREE.MeshStandardMaterial({ color: 0x111111, emissive: 0x111111, roughness: 0.5 }));
    stripe.position.set(0, 3.45, 0);
    v.mesh.add(stripe);
    const b: SB = { v, route, driver: d, targetEnd: toward, lastStop: -1, dwellT: 0, traversals: 0, depotT: 0, respawnT: 0 };
    this.setGoal(b);
    return b;
  }

  private setGoal(b: SB) {
    if (!b.driver) return;
    const e = this.endPoint(ROUTES[b.route], b.targetEnd);
    b.driver.goal = new THREE.Vector3(e.x, 0, e.z);
    b.driver.hold = false;
  }

  private startWindow() {
    this.inWin = true;
    this.buses = [
      this.spawnBus(0, 0.2, 1), this.spawnBus(0, 0.75, 0),
      this.spawnBus(1, 0.35, 1), this.spawnBus(2, 0.5, 1),
    ];
    for (const kid of this.kids) { kid.aboard = false; kid.stop = (kid.stop * 3 + 1) % this.stops.length; }
    this.game.bus.emit('toast', { big: 'SCHOOL RUN', small: 'Yellow buses are out. E beside a depot bus to drive a run.' });
  }

  private endWindow() {
    this.inWin = false;
    if (this.run) {
      this.run = null;
      if (this.buses.some((b) => b.v === this.game.player.vehicle)) this.game.player.exit();
      this.game.bus.emit('toast', { big: 'SCHOOL RUN ENDED', small: 'The school day window closed. Buses are parked.' });
    }
    for (const b of this.buses) if (this.game.vehicles.includes(b.v)) this.game.removeVehicle(b.v);
    this.buses = [];
    this.kidMesh.count = 0;
  }

  update(dt: number) {
    const now = inWindow(this.game.gfx.timeOfDay);
    if (now !== this.inWin) { if (now) this.startWindow(); else this.endWindow(); }
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    let near = !!this.run;
    if (!near) for (const s of this.stops) if (Math.hypot(cam.x - s.x, cam.z - s.z) < 750 || Math.hypot(p.x - s.x, p.z - s.z) < 750) { near = true; break; }
    if (!near && !this.inWin) { if (this.visible) { this.visible = false; this.group.visible = false; this.hint.style.opacity = '0'; } return; }
    if (this.visible !== near || (this.inWin && !this.visible)) { this.visible = true; this.group.visible = true; }
    if (!this.inWin) return;
    for (const s of this.stops) if (s.cd > 0) s.cd -= dt;
    for (const b of this.buses) this.updateBus(b, dt);
    this.updateKids(dt);
    this.updateGuards();
    this.updateRun(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE')) this.onInteract();
    // child left behind: blip the nearest stop still waiting for kids, during a run
    if (this.run) {
      let best: Stop | null = null, bd = 1e9;
      for (const kid of this.kids) if (!kid.aboard) {
        const s = this.stops[kid.stop];
        const d = Math.hypot(p.x - s.x, p.z - s.z);
        if (d < bd) { bd = d; best = s; }
      }
      if (best && bd < 400) this.game.frameBlips.push({ x: best.x, z: best.z, color: '#ffd23e', size: 2 });
    }
  }

  private updateBus(b: SB, dt: number) {
    if (b.respawnT > 0) {
      b.respawnT -= dt;
      if (b.respawnT <= 0) {
        const nb = this.spawnBus(b.route, b.targetEnd === 1 ? 0.15 : 0.85, b.targetEnd);
        b.v = nb.v; b.driver = nb.driver; b.lastStop = -1; b.dwellT = 0; b.depotT = 0; b.traversals = 0;
      }
      return;
    }
    const v = b.v;
    if (v.destroyed || v.health <= 0 || !this.game.vehicles.includes(v)) {
      b.respawnT = 8;
      if (this.game.vehicles.includes(v)) this.game.removeVehicle(v);
      if (this.run?.bus === b) this.endRun('BUS OUT OF SERVICE');
      return;
    }
    if (this.run?.bus === b) return;
    const d = b.driver; if (!d) return;
    if (b.depotT > 0) {
      b.depotT -= dt;
      v.doorsOpen = true; v.hazards = true;
      if (b.depotT <= 0) { v.doorsOpen = false; v.hazards = false; b.traversals = 0; this.setGoal(b); }
      return;
    }
    if (b.dwellT > 0) {
      b.dwellT -= dt;
      v.doorsOpen = true; v.hazards = true;
      if (b.dwellT <= 0) { v.doorsOpen = false; v.hazards = false; d.hold = false; }
      return;
    }
    const r = ROUTES[b.route];
    const along = r.axis === 'x' ? v.position.x : v.position.z;
    const end = b.targetEnd === 1 ? r.b : r.a;
    if ((b.targetEnd === 1 && along > end + 40) || (b.targetEnd === 0 && along < end - 40)) {
      b.targetEnd = b.targetEnd === 1 ? 0 : 1; this.setGoal(b); return;
    }
    const e = this.endPoint(r, b.targetEnd);
    if (Math.hypot(v.position.x - e.x, v.position.z - e.z) < 22) {
      b.targetEnd = b.targetEnd === 1 ? 0 : 1; b.lastStop = -1;
      b.traversals++;
      // kids aboard resettle at waiting stops when a bus reaches a terminus
      for (const kid of this.kids) if (kid.aboard) { kid.aboard = false; kid.stop = (Math.random() * this.stops.length) | 0; }
      if (b.traversals >= 2) {
        d.hold = true; d.goal = null;
        b.depotT = 25;
        this.game.bus.emit('toast', { big: 'SCHOOL BUS ON BREAK', small: 'Driver resting. E beside it to drive a 5-minute run.' });
      } else this.setGoal(b);
      return;
    }
    // (both sides of a stop, ids 2n and 2n+1, count as one: else the bus serves them in turn and never drives on - see BusNetwork)
    for (const s of this.stops) {
      if (s.route !== b.route || s.id >> 1 === b.lastStop >> 1) continue;
      const al = r.axis === 'x' ? v.position.x - s.lx : v.position.z - s.lz, off = (r.axis === 'x' ? v.position.z : v.position.x) - r.line, sd = (r.axis === 'x' ? s.z : s.x) - r.line;
      if (Math.abs(al) < 5 && Math.abs(off) < 12 && off * sd >= 0) {
        b.lastStop = s.id; b.dwellT = 4; d.hold = true;
        // two waiting kids board at this stop
        let boarded = 0;
        for (const kid of this.kids) if (!kid.aboard && kid.stop === s.id && boarded < 2) { kid.aboard = true; boarded++; }
        if (Math.hypot(this.game.player.position.x - s.x, this.game.player.position.z - s.z) < 30)
          this.game.bus.emit('toast', { big: 'SCHOOL BUS AT STOP', small: 'Doors open. Kids boarding - slow down for the guards.' });
        break;
      }
    }
  }

  private updateKids(dt: number) {
    const t = this.game.time;
    let idx = 0;
    for (const kid of this.kids) {
      const s = this.stops[kid.stop];
      const horiz = ROUTES[s.route].axis === 'x';
      const x = horiz ? s.x + kid.off : s.x;
      const z = horiz ? s.z : s.z + kid.off;
      const bob = kid.aboard ? 0 : Math.abs(Math.sin(t * 5 + kid.phase)) * 0.05;
      if (kid.aboard) {
        this._s.set(0.001, 0.001, 0.001);
        this._m.compose(this._p.set(x, 0.18, z), this._q.identity(), this._s);
      } else {
        this._e.set(0, horiz ? Math.PI / 2 : 0, 0);
        this._q.setFromEuler(this._e);
        this._m.compose(this._p.set(x, 0.18 + bob, z), this._q, this._s.set(1, 1, 1));
      }
      this.kidMesh.setMatrixAt(idx++, this._m);
    }
    this.kidMesh.count = this.kids.length;
    this.kidMesh.instanceMatrix.needsUpdate = true;
  }

  private updateGuards() {
    for (let i = 0; i < this.guardSigns.length; i++) {
      const m = this.guardSigns[i];
      let near = false;
      for (const b of this.buses) if (b.respawnT <= 0 && Math.hypot(b.v.position.x - m.position.x, b.v.position.z - m.position.z) < 16) { near = true; break; }
      m.rotation.y = near ? Math.sin(this.game.time * 4 + i) * 0.9 : 0;
    }
  }

  private updateRun(dt: number) {
    const pv = this.game.player.vehicle;
    if (!this.run) {
      if (this.prevPlayerVeh && pv !== this.prevPlayerVeh && this.prevPlayerVeh.kind === 'bus') {
        for (const b of this.buses) if (b.v === this.prevPlayerVeh) this.endRun('EXITED');
      }
      this.prevPlayerVeh = pv;
      return;
    }
    const b = this.run.bus;
    if (pv !== b.v) { this.endRun('EXITED'); return; }
    this.run.left -= dt;
    for (const s of this.stops) {
      if (s.cd > 0 || s.route !== b.route) continue;
      if (Math.hypot(pv.position.x - s.lx, pv.position.z - s.lz) < 7) {
        s.cd = 25; this.run.pickups++;
        for (const kid of this.kids) if (!kid.aboard && kid.stop === s.id) kid.aboard = true;
        this.game.bus.emit('toast', { big: 'KIDS ON BOARD', small: `${this.run.pickups}/${NEED} pickups` });
      }
    }
    if (this.run.left <= 0) this.endRun('TIME UP');
  }

  private endRun(why: string) {
    const r = this.run; if (!r) return;
    this.run = null;
    const b = r.bus;
    if (this.game.player.vehicle === b.v) this.game.player.exit();
    if (b.respawnT <= 0 && !b.v.destroyed) {
      b.driver = this.game.traffic.adopt(b.v, 0);
      b.driver.civilian = false; b.driver.cruise = 8; b.driver.obeySignals = true; b.driver.fleet = true;
      b.depotT = 0; b.dwellT = 0; this.setGoal(b);
    }
    if (r.pickups >= NEED) {
      const pay = Math.min(400, 200 + (r.pickups - NEED) * 25);
      this.game.bus.emit('cash', { amount: pay, reason: `school run (${r.pickups} pickups)` });
      this.game.bus.emit('toast', { big: 'SCHOOL RUN COMPLETE', small: `${r.pickups} kids · +${pay} dollars` });
    } else if (r.pickups >= MIN_PASS) {
      this.game.bus.emit('cash', { amount: 120, reason: 'school run (short)' });
      this.game.bus.emit('toast', { big: 'RUN OVER', small: `${why} · ${r.pickups} pickups - +120 dollars. Need ${NEED} for full pay.` });
    } else {
      this.game.bus.emit('toast', { big: 'RUN FAILED', small: `${why} · only ${r.pickups} pickups (need at least ${MIN_PASS})` });
    }
  }

  private updateHint() {
    const p = this.game.player.position;
    let text = '';
    if (this.run) text = `SCHOOL RUN - ${Math.ceil(this.run.left)}s LEFT - ${this.run.pickups}/${NEED} KIDS - PASS EACH STOP SLOWLY`;
    else if (!this.game.player.vehicle) {
      for (const b of this.buses) {
        if (b.depotT > 0 && Math.hypot(p.x - b.v.position.x, p.z - b.v.position.z) < 7) {
          text = 'E - Drive the school run (5 min, pick up 8 kids)';
          break;
        }
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.run || this.game.player.vehicle) return;
    for (const b of this.buses) {
      if (b.depotT > 0 && Math.hypot(p.x - b.v.position.x, p.z - b.v.position.z) < 7) {
        this.game.toggleVehicle();
        if (this.game.player.vehicle === b.v) {
          b.depotT = 0; b.dwellT = 0;
          this.run = { bus: b, left: RUN_LEN, pickups: 0 };
          this.game.bus.emit('toast', { big: 'SCHOOL RUN STARTED', small: `Pass ${NEED} stops in ${RUN_LEN / 60} minutes. Kids board as you pass.` });
        }
        return;
      }
    }
  }
}
