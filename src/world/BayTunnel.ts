/**
 * S125 - The Bay Tunnel Railway. Two surface termini (Pier (408,702) and Fortuna
 * (-410,1750)) joined by a straight underwater tube. Two 3-car trains run on
 * parallel laterals at up to 19 m/s, 8 s dwells, 4 dollar fare. Press E at a
 * platform to ride; press E at a maintenance hatch for a 5-minute tunnel-crew
 * shift: hold E for 2 s at each of 6 inspection points along the tube. At the
 * Fortuna terminus press E at the ferry board for a 5 dollar connection (+10 HP).
 * Trains = one InstancedMesh (6 cars), stations + vent shafts = one merged mesh,
 * people = one InstancedMesh. The tube mesh only exists while riding / on shift.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { canvasTex } from './Materials';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const A = { x: 408, z: 702 }, B = { x: -410, z: 1750 };
const DX = B.x - A.x, DZ = B.z - A.z;
const LEN = Math.hypot(DX, DZ), UX = DX / LEN, UZ = DZ / LEN;
const PX = -UZ, PZ = UX; // perpendicular of travel
const TOP = 19, DWELL = 8, FARE = 4, DEPTH = 12;
const STATIONS = [
  { x: A.x, z: A.z, name: 'PIER TERMINUS' },
  { x: B.x, z: B.z, name: 'FORTUNA TERMINUS' },
];
const HATCHES = [{ x: A.x, z: A.z + 9 }, { x: B.x, z: B.z - 9 }];
const FERRY = { x: B.x + 9, z: B.z };

interface Train { s: number; dir: 1 | -1; speed: number; dwell: number; lat: number; }
interface Ride { from: number; to: number; train: Train | null; pending: boolean; }
interface Shift { from: number; idx: number; hold: number; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (yaw) g.rotateY(yaw);
  return paint(g.translate(x, y, z), hex);
}
function prism(x: number, y: number, z: number, r: number, h: number, hex: number, segs = 8): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, segs).translate(x, y + h / 2, z), hex);
}
function yawTo(dx: number, dz: number) { return Math.atan2(dx, dz); }
const LINE_YAW = yawTo(DX, DZ);

function carGeometry(): THREE.BufferGeometry {
  // length along local +Z (forward), 10 m car
  const p: THREE.BufferGeometry[] = [
    box(2.6, 0.5, 10, 0, 0.55, 0, 0x232a31), // skirt
    box(2.7, 2.4, 10, 0, 2.05, 0, 0x0e7d94), // teal body
    box(2.75, 0.7, 10.1, 0, 3.15, 0, 0x0a3542), // roof band
    box(2.72, 0.55, 9.6, 0, 2.75, 0, 0xa8e4f2), // window band
    box(2.75, 0.35, 10.05, 0, 1.45, 0, 0xffc93c), // stripe
    box(2.6, 1.9, 0.3, 0, 1.95, 5.05, 0xffe9a0), // front face
    box(2.6, 1.9, 0.3, 0, 1.95, -5.05, 0x0e7d94), // rear face
    box(1.7, 0.6, 0.2, 0, 2.9, 5.2, 0x10161c), // front window
    box(1.7, 0.6, 0.2, 0, 2.9, -5.2, 0x10161c),
    box(0.35, 0.35, 0.15, -0.85, 1.2, 5.2, 0xfff6c8), // headlights
    box(0.35, 0.35, 0.15, 0.85, 1.2, 5.2, 0xfff6c8),
    box(0.35, 0.3, 0.15, -0.85, 1.1, -5.2, 0xff4444), // tail lights
    box(0.35, 0.3, 0.15, 0.85, 1.1, -5.2, 0xff4444),
    box(1.9, 0.7, 2.4, 0, 0.35, 3.6, 0x1a1e24), // bogies
    box(1.9, 0.7, 2.4, 0, 0.35, -3.6, 0x1a1e24),
  ];
  return mergeGeometries(p, false)!;
}
function personGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    paint(new THREE.BoxGeometry(0.42, 0.85, 0.28).translate(0, 0.85, 0), 0x3a6ea8),
    paint(new THREE.BoxGeometry(0.34, 0.55, 0.26).translate(0, 0.3, 0), 0x2b2b30),
    paint(new THREE.SphereGeometry(0.19, 8, 6).translate(0, 1.48, 0), 0xe8b98a),
  ], false)!;
}
/** place of car j on the line: the train is 22 m long and always lies wholly on it (clamping each car stacked all three at a terminus) */
const carS = (s: number, j: number) => (s * (LEN - 22)) / LEN + j * 11;
function tubeY(s: number) {
  if (s < 60) return -DEPTH * (s / 60);
  if (s > LEN - 60) return -DEPTH * ((LEN - s) / 60);
  return -DEPTH;
}

export class BayTunnel implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group(); // stations, vents, trains, people (surface-visible)
  private tubeGroup = new THREE.Group(); // underwater tube, only while riding / on shift
  private trains: Train[] = [
    { s: 0, dir: 1, speed: 0, dwell: 0, lat: 2.2 },
    { s: LEN / 2, dir: -1, speed: 0, dwell: 0, lat: -2.2 },
  ];
  private cars: THREE.InstancedMesh;
  private people: THREE.InstancedMesh;
  private ride: Ride | null = null;
  private shift: Shift | null = null;
  private hint: HTMLDivElement;
  private visible = false;
  private day = 0; private prevTod = -1; private bonusDay = -1;
  private waiterHide: number[] = new Array(8).fill(0);
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).bayTunnel = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#aef2ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildSigns();
    this.buildTube();
    this.cars = new THREE.InstancedMesh(carGeometry(), mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.3 }), 6);
    this.cars.castShadow = true; this.cars.name = 'bay-tunnel-trains';
    this.group.add(this.cars);
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }), 16);
    this.people.castShadow = true; this.people.name = 'bay-tunnel-people';
    this.group.add(this.people); this.people.count = 0; // nobody stands at (0, 0) before the first update
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people, still: (i) => i >= 8 });
    this.game.gfx.scene.add(this.group, this.tubeGroup);
    this.tubeGroup.visible = false;
  }

  private posAt(s: number, lat: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(A.x + UX * s + PX * lat, tubeY(THREE.MathUtils.clamp(s, 0, LEN)), A.z + UZ * s + PZ * lat);
  }

  debug() {
    return {
      active: this.visible || !!this.ride || !!this.shift, visible: this.visible,
      trains: this.trains.length, riders: this.ride ? 1 : 0,
      shift: this.shift ? this.shift.idx : -1,
      positions: this.trains.map((t) => +t.s.toFixed(1)), speeds: this.trains.map((t) => +t.speed.toFixed(1)),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const st of STATIONS) {
      const yaw = LINE_YAW + (st === STATIONS[0] ? 0 : Math.PI);
      parts.push(box(16, 0.3, 5, st.x, 0.15, st.z, 0x4e5a63, yaw)); // platform slab
      parts.push(box(16.2, 0.15, 0.5, st.x + PX * 2.4, 0.32, st.z + PZ * 2.4, 0xffc93c, yaw)); // yellow edge
      parts.push(box(14, 0.18, 4.4, st.x, 3.1, st.z, 0x123b46, yaw)); // canopy
      for (const o of [-6, -2, 2, 6]) {
        const px = st.x + Math.cos(LINE_YAW) * o + PX * 2.2, pz = st.z + Math.sin(LINE_YAW) * o + PZ * 2.2;
        parts.push(prism(px, 0, pz, 0.12, 3.1, 0x2c333a, 6));
      }
      parts.push(box(1.6, 1.2, 1.2, HATCHES[st === STATIONS[0] ? 0 : 1].x, 0.6, HATCHES[st === STATIONS[0] ? 0 : 1].z, 0xffc93c)); // hatch box
      parts.push(box(1.4, 2.4, 0.8, st.x + PX * 6, 1.2, st.z + PZ * 6, 0x1f8a9e)); // kiosk
      parts.push(box(1.5, 0.5, 0.9, st.x + PX * 6, 2.7, st.z + PZ * 6, 0xffc93c)); // kiosk sign
      parts.push(prism(st.x - PX * 5, 0, st.z - PZ * 5, 0.11, 4.6, 0x2c333a, 6)); // lamp
      parts.push(prism(st.x - PX * 5, 4.6, st.z - PZ * 5, 0.32, 0.18, 0xfff2b0, 8)); // lamp head
      parts.push(prism(st.x - PX * 4, 0, st.z - PZ * 4, 0.09, 3.4, 0xff4444, 6)); // signal mast
    }
    // ventilation shafts on mooring buoys
    for (const v of [{ x: 0, z: 1180 }, { x: -120, z: 980 }]) {
      parts.push(box(7, 0.8, 7, v.x, 0.1, v.z, 0xd85a2b)); // buoy base
      parts.push(box(2.2, 6, 2.2, v.x, 3, v.z, 0x8a939c)); // shaft
      parts.push(box(2.8, 0.5, 2.8, v.x, 6.2, v.z, 0xffc93c)); // cap
      parts.push(prism(v.x, 6.4, v.z, 0.28, 0.4, 0xffdd66, 8)); // beacon
      parts.push(box(0.6, 0.6, 0.6, v.x + 2.6, 0.8, v.z, 0xff4444)); // nav light
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    kit.castShadow = true; kit.receiveShadow = true; kit.name = 'bay-tunnel-kit';
    this.group.add(kit);
  }

  private buildSigns() {
    const tex = canvasTex(1024, 256, (g) => {
      for (let i = 0; i < 2; i++) {
        const y = i * 128;
        g.fillStyle = '#0c2733'; g.fillRect(0, y, 1024, 128);
        g.fillStyle = '#1f8a9e'; g.fillRect(0, y, 1024, 8); g.fillRect(0, y + 120, 1024, 8);
        g.font = 'bold 48px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillStyle = '#eafcff'; g.fillText(`BAY TUNNEL  ${STATIONS[i].name}`, 32, y + 52);
        g.font = 'bold 34px Rajdhani, sans-serif'; g.fillStyle = '#ffc93c';
        g.fillText('FARE $4  ·  E TO RIDE  ·  90 SECONDS UNDER THE BAY', 32, y + 98);
      }
    });
    const mat = mats.basic({ map: tex, side: THREE.DoubleSide });
    STATIONS.forEach((st, i) => {
      const geo = new THREE.PlaneGeometry(5.2, 0.65);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let j = 0; j < uv.count; j++) uv.setY(j, 1 - i / 2 - (geo.attributes.position.getY(j) > 0 ? 0.04 : 0.46));
      const m = new THREE.Mesh(geo, mat);
      m.position.set(st.x + PX * 4, 2.1, st.z + PZ * 4);
      m.rotation.y = LINE_YAW + Math.PI / 2;
      m.name = `bay-tunnel-sign-${i}`;
      this.group.add(m);
    });
  }

  private buildTube() {
    const tube = new THREE.Mesh(
      new THREE.CylinderGeometry(5, 5, LEN, 16, 48, true),
      mats.std({ color: 0x2a3a42, roughness: 0.9, metalness: 0.1, side: THREE.BackSide }),
    );
    tube.position.set((A.x + B.x) / 2, -DEPTH, (A.z + B.z) / 2);
    tube.rotation.set(Math.PI / 2, 0, -LINE_YAW + Math.PI / 2, 'YXZ');
    tube.name = 'bay-tunnel-tube';
    this.tubeGroup.add(tube);
    // light rings every 120 m so the tube reads while riding
    const rings: THREE.BufferGeometry[] = [];
    for (let s = 60; s < LEN - 60; s += 120) {
      const p = this.posAt(s, 0, new THREE.Vector3());
      rings.push(new THREE.TorusGeometry(4.7, 0.12, 6, 20).rotateX(Math.PI / 2).rotateY(-LINE_YAW).translate(p.x, p.y, p.z));
    }
    const ringMesh = new THREE.Mesh(mergeGeometries(rings, false)!, mats.basic({ color: 0x9fd8e6 }));
    ringMesh.name = 'bay-tunnel-rings';
    this.tubeGroup.add(ringMesh);
  }

  update(dt: number) {
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && this.prevTod > tod) this.day++;
    this.prevTod = tod;
    const near = Math.hypot(p.x - A.x, p.z - A.z) < 700 || Math.hypot(p.x - B.x, p.z - B.z) < 700;
    const show = near || !!this.ride || !!this.shift;
    if (show !== this.visible) { this.visible = show; this.group.visible = show; }
    this.tubeGroup.visible = !!this.ride || !!this.shift;
    const open = tod >= 5;
    this.updateTrains(dt, open);
    if (near) this.updatePeople();
    if (this.ride) this.updateRide();
    if (this.shift) this.updateShift(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE') && !this.shift) this.onInteract();
  }

  private updateTrains(dt: number, open: boolean) {
    for (const t of this.trains) {
      if (t.dwell > 0) {
        t.dwell -= dt; t.speed = 0;
        if (t.dwell <= 0) { t.dwell = 0; t.dir = t.dir > 0 ? -1 : 1; }
        continue;
      }
      if (!open && !this.ride && !this.shift) { t.speed = Math.max(0, t.speed - 2 * dt); if (t.speed === 0) continue; }
      const target = t.dir > 0 ? LEN : 0;
      const dist = Math.abs(target - t.s);
      const cap = dist <= 8 ? Math.max(0, Math.sqrt(2 * 1.6 * dist)) : TOP;
      t.speed += THREE.MathUtils.clamp(cap - t.speed, -2.4 * dt, 1.4 * dt);
      t.s += t.dir * t.speed * dt;
      if (dist < 0.5 && t.speed < 1.2) {
        t.s = target; t.speed = 0; t.dwell = DWELL;
        this.onDwell(t);
      }
    }
    this.placeCars();
  }

  private onDwell(t: Train) {
    const station = t.s === 0 ? 0 : 1;
    for (let i = 0; i < 4; i++) this.waiterHide[station * 4 + i] = 10 + Math.random() * 6;
    const r = this.ride;
    if (r?.pending && r.train === null && r.from === station) {
      r.train = t; r.pending = false;
      this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[r.from].name} -> ${STATIONS[r.to].name}` });
    }
  }

  private placeCars() {
    let idx = 0;
    for (const t of this.trains) {
      for (let j = 0; j < 3; j++) {
        this.posAt(carS(t.s, j), t.lat, this._p);
        this._e.set(0, yawTo(DX * t.dir, DZ * t.dir), 0); this._q.setFromEuler(this._e);
        this._m.compose(this._p, this._q, this._s);
        this.cars.setMatrixAt(idx++, this._m);
      }
    }
    this.cars.instanceMatrix.needsUpdate = true;
  }

  private updatePeople() {
    const t = this.game.gfx.timeOfDay;
    for (let i = 0; i < 8; i++) {
      if (this.waiterHide[i] > 0) this.waiterHide[i] -= 1 / 60;
      const st = STATIONS[Math.floor(i / 4)];
      const ox = [-3, -1, 1, 3][i % 4] + Math.sin(t * 0.7 + i * 1.7) * 0.05;
      const hidden = this.waiterHide[i] > 0;
      const px = st.x + Math.cos(LINE_YAW) * ox + PX * 3, pz = st.z + Math.sin(LINE_YAW) * ox + PZ * 3;
      this._e.set(0, LINE_YAW, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(hidden ? st.x : px, hidden ? -10 : 0.35, hidden ? st.z : pz), this._q, this._s);
      this.people.setMatrixAt(i, this._m);
    }
    let idx = 8;
    for (const tr of this.trains) {
      for (let j = 0; j < 4; j++) {
        this.posAt(carS(tr.s, j % 3), tr.lat + (j % 2 ? -0.6 : 0.6), this._p);
        this._e.set(Math.sin(t * 2.2 + j) * 0.03, yawTo(DX * tr.dir, DZ * tr.dir), 0); this._q.setFromEuler(this._e);
        this._m.compose(this._p.set(this._p.x, this._p.y + 1.1, this._p.z), this._q, this._s);
        this.people.setMatrixAt(idx++, this._m);
      }
    }
    this.people.count = 16; this.people.instanceMatrix.needsUpdate = true;
  }

  private updateRide() {
    const r = this.ride!; if (!r.train || r.pending) return;
    const tr = r.train;
    this.posAt(tr.s, tr.lat, this._p);
    this.game.player.teleport(new THREE.Vector3(this._p.x, this._p.y + 1.2, this._p.z));
    this.game.player.facing = yawTo(DX * tr.dir, DZ * tr.dir);
    if (tr.dwell > 0 && (tr.s === 0 || tr.s === LEN) && r.to === (tr.s === 0 ? 0 : 1)) {
      if (tr.dwell <= 1.2) this.alight(true);
    }
  }

  private alight(auto: boolean) {
    const r = this.ride!; this.ride = null;
    const st = STATIONS[r.to];
    this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(st.x, 0.2, st.z));
    if (this.bonusDay !== this.day) {
      this.bonusDay = this.day;
      this.game.bus.emit('cash', { amount: 25, reason: 'bay tunnel end-to-end bonus' });
      this.game.bus.emit('toast', { big: 'END TO END!', small: `+25 dollars, +1 respect. ${st.name} under the bay.` });
    } else this.game.bus.emit('toast', { big: auto ? 'ARRIVED' : 'ALIGHTED', small: st.name });
  }

  private updateShift(dt: number) {
    const sh = this.shift!;
    const s = LEN * ((sh.idx + 1) / 7);
    this.posAt(s, 0, this._p);
    this.game.player.teleport(new THREE.Vector3(this._p.x, this._p.y + 1.2, this._p.z));
    this.game.player.facing = LINE_YAW;
    if (this.game.input.down('KeyE')) {
      sh.hold += dt;
      if (sh.hold >= 2) {
        sh.idx++; sh.hold = 0;
        if (sh.idx >= 6) {
          const pay = 180 + Math.floor(Math.random() * 171);
          this.shift = null; this.game.player.frozen = false;
          const st = STATIONS[sh.from];
          this.game.player.teleport(new THREE.Vector3(st.x, 0.2, st.z));
          this.game.bus.emit('cash', { amount: pay, reason: 'bay tunnel inspection shift' });
          this.game.bus.emit('toast', { big: 'TUNNEL CLEAR', small: `All 6 points inspected. +${pay} dollars.` });
        } else this.game.bus.emit('toast', { big: `POINT ${sh.idx}/6`, small: 'Hold E for 2 s at the next marker.' });
      }
    } else sh.hold = 0;
  }

  private nearestStation(): number {
    const p = this.game.player.position;
    let best = -1, bd = 6;
    STATIONS.forEach((s, i) => { const d = Math.hypot(p.x - s.x, p.z - s.z); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.ride) {
      const tr = this.ride.train;
      if (tr && tr.dwell > 0 && (tr.s === 0 || tr.s === LEN) && this.ride.to === (tr.s === 0 ? 0 : 1)) this.alight(false);
      return;
    }
    if (this.game.player.vehicle) return;
    // ferry connection at Fortuna first
    if (Math.hypot(p.x - FERRY.x, p.z - FERRY.z) < 3.5) {
      if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Ferry connection is 5 dollars.' }); return; }
      this.game.bus.emit('cash', { amount: -5, reason: 'fortuna ferry connection' });
      this.game.player.health = Math.min(100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'ISLAND FERRY', small: 'Connection sorted. +10 health.' });
      return;
    }
    // maintenance hatch
    for (let i = 0; i < 2; i++) {
      if (Math.hypot(p.x - HATCHES[i].x, p.z - HATCHES[i].z) < 3) {
        this.shift = { from: i, idx: 0, hold: 0 };
        this.game.player.frozen = true;
        this.game.bus.emit('toast', { big: 'CREW TROLLEY', small: 'Hold E for 2 s at each of 6 inspection points.' });
        return;
      }
    }
    const si = this.nearestStation();
    if (si < 0) return;
    if (this.game.gfx.timeOfDay < 5) { this.game.bus.emit('toast', { big: 'LINE CLOSED', small: 'The Bay Tunnel runs 05:00-24:00.' }); return; }
    if (this.game.player.cash < FARE) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Fare is ${FARE} dollars.` }); return; }
    this.game.bus.emit('cash', { amount: -FARE, reason: 'bay tunnel fare' });
    let dwelling: Train | null = null;
    for (const t of this.trains) if (t.dwell > 0 && (t.s === 0 ? 0 : 1) === si) dwelling = t;
    this.ride = { from: si, to: si === 0 ? 1 : 0, train: dwelling, pending: !dwelling };
    if (dwelling) {
      this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[si].name} -> ${STATIONS[1 - si].name}` });
    } else this.game.bus.emit('toast', { big: 'TICKET KEPT', small: `Next train boards you at ${STATIONS[si].name}.` });
  }

  private updateHint() {
    let text = '';
    const p = this.game.player.position;
    if (this.shift) text = `INSPECTION ${Math.min(6, this.shift.idx + 1)}/6 - HOLD E (2 s)`;
    else if (this.ride) text = this.ride.pending ? `TICKET KEPT - NEXT TRAIN AT ${STATIONS[this.ride.from].name}` : `BAY TUNNEL -> ${STATIONS[this.ride.to].name} - E TO ALIGHT`;
    else if (!this.game.player.vehicle) {
      if (Math.hypot(p.x - FERRY.x, p.z - FERRY.z) < 3.5) text = 'E - Fortuna ferry connection, 5 dollars (+10 health)';
      else if (HATCHES.some((h) => Math.hypot(p.x - h.x, p.z - h.z) < 3)) text = 'E - Crew shift: inspect 6 tunnel points';
      else if (this.nearestStation() >= 0) text = `E - Ride the Bay Tunnel (${FARE} dollars)`;
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
