/**
 * S93 - The Bayline Monorail. An elevated single-beam loop 12 m above the
 * grid visiting 8 stations, two three-car trains (half-loop headway, 14 m/s
 * top speed, 8 s dwells), 4 waiting peds per station. Press E at a station
 * for a $3 fare and ride to any stop, or E at the depot kiosk (Crown Central) to
 * drive a 5-minute shift: carry 6 passengers to their stops for $200-400.
 * A near-full-loop ride pays a $25 bonus once per in-game day. Track and
 * stations are two merged meshes; trains and people are InstancedMeshes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { RAIL_Y, STATIONS, TOTAL, stationS, positionAt, speedLimit, KIOSKS, WAITING, DEPOT, buildTrack, addColliders } from './MonorailTrack';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const TOP = 14, DWELL = 8, FARE = 3;
const SEG_LEN = 9.5;

interface Train { s: number; speed: number; dwell: number; station: number; next: number; driven: boolean; }
interface Ride { from: number; to: number; train: Train | null; pending: boolean; fullLoop: boolean; }
interface Job { from: number; to: number; onboard: boolean; done: boolean; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function boxAt(x: number, y: number, z: number, w: number, h: number, d: number, hex: number, yaw = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  return paint(g, hex);
}
function carGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [
    boxAt(0, 0.35, 0, 9.2, 0.5, 1.1, 0x2b333b),
    boxAt(-3.4, 0.2, 0, 1.6, 0.6, 1.3, 0x1a1e24), boxAt(3.4, 0.2, 0, 1.6, 0.6, 1.3, 0x1a1e24),
    boxAt(0, 1.75, 0, 8.6, 2.3, 2.5, 0x17809a),
    boxAt(0, 3.05, 0, 8.8, 0.35, 2.6, 0x123b46),
    boxAt(0, 2.55, 0, 8.65, 0.7, 2.55, 0x9fd8e6),
    boxAt(0, 1.15, 0, 8.65, 0.3, 2.55, 0xffc93c),
    boxAt(4.35, 1.75, 0, 0.3, 2.3, 2.4, 0xffe9a0), boxAt(-4.35, 1.75, 0, 0.3, 2.3, 2.4, 0x0e5a70),
    boxAt(4.55, 1.2, -0.8, 0.2, 0.35, 0.4, 0xfff6c8), boxAt(4.55, 1.2, 0.8, 0.2, 0.35, 0.4, 0xfff6c8),
    boxAt(-4.55, 1.2, -0.8, 0.2, 0.35, 0.4, 0xff4444), boxAt(-4.55, 1.2, 0.8, 0.2, 0.35, 0.4, 0xff4444),
    boxAt(0, 3.35, 0, 2.2, 0.4, 1.4, 0x333a42),
    boxAt(2.5, 3.55, 0, 0.08, 0.5, 0.08, 0x333a42),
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

export class Monorail implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private trains: Train[] = [
    { s: 0, speed: 0, dwell: DWELL, station: 0, next: 1, driven: false },
    { s: TOTAL / 2, speed: 0, dwell: 0, station: -1, next: Math.max(0, stationS.findIndex((v) => v > TOTAL / 2)), driven: false },
  ];
  private carMesh: THREE.InstancedMesh;
  private people: THREE.InstancedMesh;
  private groundPt = KIOSKS;
  private ride: Ride | null = null;
  private shift: { time: number; jobs: Job[]; delivered: number } | null = null;
  private menu: HTMLDivElement | null = null;
  private hint: HTMLDivElement;
  private status: HTMLDivElement;
  private visible = false;
  private day = 0; private prevTod = -1; private bonusDay = -1;
  private _pos = { x: 0, z: 0, yaw: 0 };
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).monorail = this;
    const mk = (color: string) => {
      const el = document.createElement('div');
      el.style.cssText = `font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:${color};text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center;white-space:pre-line`;
      game.hud.region('bc').appendChild(el);
      return el;
    };
    this.hint = mk('#aef2ff');
    this.status = mk('#ffd166');
    this.buildStatic();
    const tmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.25 });
    this.carMesh = new THREE.InstancedMesh(carGeometry(), tmat, 6);
    this.carMesh.castShadow = true; this.carMesh.name = 'monorail-cars';
    for (let i = 0; i < 6; i++) this.carMesh.setColorAt(i, this._c.setRGB(i % 3 === 0 ? 1 : 0.92, i % 3 === 0 ? 0.96 : 1, i % 3 === 0 ? 0.88 : 1));
    this.group.add(this.carMesh);
    const pmat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.05 });
    // Only 38 slots are ever written: 32 station waiters (8 x 4) + 6 train
    // riders (2 trains x 3 cars). A 44-slot batch left 6 uninitialized
    // instances sitting at (0,0) in the middle of a crossing.
    this.people = new THREE.InstancedMesh(personGeometry(), pmat, 38);
    this.people.castShadow = true; this.people.name = 'monorail-people';
    for (let i = 0; i < 38; i++) this.people.setColorAt(i, this._c.setHSL((i * 0.618) % 1, 0.45, 0.55));
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.people, still: (i) => i >= 32 });
    // Give every car and person a real place before the group is shown;
    // updatePeople/placeCars would otherwise leave the first frame's
    // matrices uninitialized at (0,0).
    this.placeCars();
    this.updatePeople(0);
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible || !!this.ride || !!this.shift, visible: this.visible,
      trains: this.trains.length, riders: this.ride ? 1 : 0, stations: STATIONS.length,
      shift: !!this.shift, delivered: this.shift?.delivered ?? 0,
      positions: this.trains.map((t) => +t.s.toFixed(1)), speeds: this.trains.map((t) => +t.speed.toFixed(1)),
      nearest: +Math.min(...this.groundPt.map((g) => Math.hypot(p.x - g.x, p.z - g.z))).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildStatic() {
    const { track, stations } = buildTrack(boxAt);
    addColliders(this.game.world);
    const mk = (parts: THREE.BufferGeometry[], name: string, roughness = 0.6, metalness = 0.15) => {
      const m = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness, metalness }));
      m.name = name; m.castShadow = true; m.receiveShadow = true;
      this.group.add(m);
    };
    mk(track, 'monorail-track', 0.88, 0); // concrete
    mk(stations, 'monorail-stations');
  }

  update(dt: number) {
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && this.prevTod > tod) this.day++;
    this.prevTod = tod;
    const nearRect = p.x > -480 && p.x < 400 && p.z > -400 && p.z < 155;
    const show = nearRect || !!this.ride || !!this.shift || !!this.menu;
    if (show !== this.visible) { this.visible = show; this.group.visible = show; }
    const open = tod >= 5;
    if (open) this.updateTrains(dt);
    else this.placeCars();
    if (nearRect) this.updatePeople(dt);
    this.updateRide();
    this.updateShift(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE') && !this.menu) this.onInteract();
  }

  private updateTrains(dt: number) {
    for (const t of this.trains) {
      if (t.driven) continue;
      if (t.dwell > 0) {
        t.dwell -= dt; t.speed = 0;
        if (t.dwell <= 0 && t.station >= 0) { t.next = (t.station + 1) % STATIONS.length; t.station = -1; }
        continue;
      }
      let d = (stationS[t.next] - t.s) % TOTAL; if (d < 0) d += TOTAL;
      const cap = d <= 10 ? Math.max(0, Math.sqrt(Math.max(0, d) * 2 * 2.6)) : speedLimit(t.s, TOP);
      t.speed += THREE.MathUtils.clamp(cap - t.speed, -3.0 * dt, 1.9 * dt);
      const prevD = d;
      t.s += t.speed * dt;
      const nd = (stationS[t.next] - t.s) % TOTAL;
      if (nd > TOTAL * 0.5 || (nd < 0.5 && prevD >= nd)) {
        t.s = stationS[t.next]; t.speed = 0; t.dwell = DWELL; t.station = t.next;
        this.onDwell(t);
      }
    }
    this.placeCars();
  }

  private onDwell(t: Train) {
    if (t.station < 0) return;
    const r = this.ride;
    if (r?.pending && r.train === null && t.station === r.from) {
      r.train = t; r.pending = false; this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[r.from].name} -> ${STATIONS[r.to].name}` });
    }
  }

  private placeCars() {
    let idx = 0;
    for (const t of this.trains) {
      for (let k = 0; k < 3; k++) {
        positionAt(t.s - k * SEG_LEN, this._pos);
        this._e.set(0, this._pos.yaw, 0); this._q.setFromEuler(this._e);
        this._m.compose(this._p.set(this._pos.x, RAIL_Y, this._pos.z), this._q, this._s);
        this.carMesh.setMatrixAt(idx++, this._m);
      }
    }
    this.carMesh.instanceMatrix.needsUpdate = true;
  }

  private updatePeople(dt: number) {
    const tod = this.game.gfx.timeOfDay;
    for (let i = 0; i < 32; i++) {
      const g = WAITING[i], off = Math.sin(tod * 0.8 + i * 1.7) * 0.06;
      this._e.set(0, 0, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(g.x + off, g.y, g.z + off * 0.4), this._q, this._s);
      this.people.setMatrixAt(i, this._m);
    }
    let idx = 32;
    for (const t of this.trains) {
      for (let k = 0; k < 3; k++) {
        positionAt(t.s - k * SEG_LEN, this._pos);
        const lx = -2.2, lz = k % 2 ? -0.7 : 0.7;
        const wx = this._pos.x + lx * Math.cos(this._pos.yaw) + lz * Math.sin(this._pos.yaw);
        const wz = this._pos.z - lx * Math.sin(this._pos.yaw) + lz * Math.cos(this._pos.yaw);
        const sway = Math.sin(tod * 2 + idx) * 0.04 * (t.speed > 0.5 ? 1 : 0.25);
        this._e.set(sway, this._pos.yaw, 0); this._q.setFromEuler(this._e);
        this._m.compose(this._p.set(wx, RAIL_Y + 0.7, wz), this._q, this._s);
        this.people.setMatrixAt(idx++, this._m);
      }
    }
    this.people.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private updateRide() {
    const r = this.ride; if (!r || r.pending || !r.train) return;
    const t = r.train;
    positionAt(t.s, this._pos);
    this.game.player.teleport(new THREE.Vector3(this._pos.x, RAIL_Y + 0.85, this._pos.z));
    this.game.player.facing = this._pos.yaw + Math.PI / 2;
    if (t.station === r.to && t.dwell > 0 && t.dwell <= 1.2) this.alight(true);
  }

  private alight(auto: boolean) {
    const r = this.ride; if (!r) return;
    const g = this.groundPt[r.to];
    this.ride = null;
    this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(g.x, 0.2, g.z));
    if (r.fullLoop && this.bonusDay !== this.day) {
      this.bonusDay = this.day;
      this.game.bus.emit('cash', { amount: 25, reason: 'monorail full loop bonus' });
      this.game.bus.emit('toast', { big: 'FULL LOOP!', small: '+25 dollars, +1 respect. Almost the whole Bayline.' });
    } else this.game.bus.emit('toast', { big: auto ? 'ARRIVED' : 'ALIGHTED', small: STATIONS[r.to].name });
  }

  private nearestStation(): number {
    const p = this.game.player.position;
    let best = -1, bd = 6;
    this.groundPt.forEach((g, i) => { const d = Math.hypot(p.x - g.x, p.z - g.z); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.shift) {
      const t = this.trains[0];
      if (t.speed < 0.3 && t.dwell <= 0 && this.nearestStationByTrack() >= 0) this.openDoors();
      return;
    }
    if (this.ride) {
      const t = this.ride.train;
      if (t && t.dwell > 0 && t.station === this.ride.to) this.alight(false);
      return;
    }
    if (this.game.player.vehicle) return;
    if (this.game.gfx.timeOfDay < 5) { this.game.bus.emit('toast', { big: 'MONORAIL CLOSED', small: 'Service runs 05:00 to midnight.' }); return; }
    if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 3.5) { this.startShift(); return; }
    const si = this.nearestStation();
    if (si >= 0) this.openMenu(si);
  }

  private nearestStationByTrack(): number {
    const t = this.trains[0];
    let best = -1, bd = 2.5;
    STATIONS.forEach((s, i) => { const fwd = ((stationS[i] - t.s) % TOTAL + TOTAL) % TOTAL; const d = Math.min(fwd, TOTAL - fwd); if (d < bd) { bd = d; best = i; } });
    return best;
  }

  private openMenu(from: number) {
    if (this.game.player.cash < FARE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Fare is ${FARE} dollars.` });
      return;
    }
    const menu = document.createElement('div');
    menu.style.cssText = 'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);background:rgba(6,24,34,.95);border:2px solid #17809a;border-radius:10px;padding:14px;z-index:60;font-family:Rajdhani,sans-serif;color:#eafcff;min-width:300px';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;letter-spacing:2px;font-size:19px;margin-bottom:10px';
    title.textContent = `MONORAIL - FROM ${STATIONS[from].name} (${FARE} dollars)`;
    menu.appendChild(title);
    STATIONS.forEach((s, i) => {
      if (i === from) return;
      const b = document.createElement('button');
      b.textContent = `Ride to ${s.name}`;
      b.style.cssText = 'display:block;width:100%;margin:5px 0;padding:8px;background:#0e4a5a;color:#eafcff;border:1px solid #17809a;border-radius:6px;cursor:pointer;font-family:inherit;font-size:16px;font-weight:700;letter-spacing:1px';
      b.onclick = () => {
        this.menu = null; menu.remove();
        this.game.bus.emit('cash', { amount: -FARE, reason: 'monorail fare' });
        let dwelling: Train | null = null;
        for (const t of this.trains) if (t.station === from && t.dwell > 0) dwelling = t;
        const fwd = ((stationS[i] - stationS[from]) % TOTAL + TOTAL) % TOTAL;
        this.ride = { from, to: i, train: dwelling, pending: !dwelling, fullLoop: fwd >= TOTAL - 40 };
        if (dwelling) { this.game.player.frozen = true; this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[from].name} -> ${STATIONS[i].name}` }); }
        else this.game.bus.emit('toast', { big: 'TICKET KEPT', small: `Next monorail boards you at ${STATIONS[from].name}.` });
      };
      menu.appendChild(b);
    });
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'display:block;width:100%;margin:8px 0 0;padding:6px;background:transparent;color:#9fb4c2;border:1px solid #446;border-radius:6px;cursor:pointer;font-family:inherit';
    cancel.onclick = () => { this.menu = null; menu.remove(); };
    menu.appendChild(cancel);
    (document.getElementById('ui') ?? document.body).appendChild(menu);
    this.menu = menu;
  }

  private startShift() {
    const t = this.trains[0];
    if (t.speed > 0.5 || t.dwell > 0) { this.game.bus.emit('toast', { big: 'TRAIN IN MOTION', small: 'Wait for it to stop at a station.' }); return; }
    const jobs: Job[] = [];
    for (let i = 0; i < 6; i++) {
      const from = Math.floor(Math.random() * STATIONS.length);
      let to = Math.floor(Math.random() * STATIONS.length);
      if (to === from) to = (to + 1) % STATIONS.length;
      jobs.push({ from, to, onboard: false, done: false });
    }
    this.shift = { time: 300, jobs, delivered: 0 };
    t.driven = true; this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'DRIVER SHIFT', small: 'W to drive, S to brake, E at a station for doors. Deliver 6 passengers.' });
  }

  private openDoors() {
    const sh = this.shift; if (!sh) return;
    const t = this.trains[0];
    const si = this.nearestStationByTrack();
    if (si < 0) return;
    t.dwell = 3;
    let moved = 0;
    for (const j of sh.jobs) {
      if (!j.done && !j.onboard && j.from === si) { j.onboard = true; moved++; }
      if (!j.done && j.onboard && j.to === si) { j.done = true; sh.delivered++; moved++; }
    }
    if (moved) this.game.bus.emit('toast', { big: 'DOORS OPEN', small: `${STATIONS[si].name} - delivered ${sh.delivered}/6` });
    if (sh.delivered >= 6) this.endShift(true);
  }

  private updateShift(dt: number) {
    const sh = this.shift; if (!sh) return;
    sh.time -= dt;
    const t = this.trains[0];
    if (t.dwell > 0) { t.dwell -= dt; t.speed = 0; }
    else {
      const drive = this.game.input.axis('KeyS', 'KeyW');
      t.speed += drive * (drive > 0 ? 2.2 : 3.2) * dt;
      t.speed = THREE.MathUtils.clamp(t.speed, 0, speedLimit(t.s, TOP));
      if (drive === 0) t.speed = Math.max(0, t.speed - 1.2 * dt);
      t.s = (t.s + t.speed * dt) % TOTAL;
    }
    positionAt(t.s, this._pos);
    this.game.player.teleport(new THREE.Vector3(this._pos.x, RAIL_Y + 0.85, this._pos.z));
    this.game.player.facing = this._pos.yaw + Math.PI / 2;
    this.placeCars();
    if (sh.time <= 0) this.endShift(false);
  }

  private endShift(win: boolean) {
    const sh = this.shift; if (!sh) return;
    this.shift = null;
    const t = this.trains[0];
    t.driven = false; t.dwell = 0; t.station = -1; t.next = (t.next + 1) % STATIONS.length;
    this.game.player.frozen = false;
    let near = 0, bd = Infinity; // off at the nearest station, not in the middle of the street
    positionAt(t.s, this._pos);
    this.groundPt.forEach((g, i) => { const d = Math.hypot(g.x - this._pos.x, g.z - this._pos.z); if (d < bd) { bd = d; near = i; } });
    this.game.player.teleport(new THREE.Vector3(this.groundPt[near].x, 0.2, this.groundPt[near].z));
    if (win) {
      const pay = Math.min(400, Math.round(200 + sh.time * 0.66));
      this.game.bus.emit('cash', { amount: pay, reason: 'monorail driver shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE!', small: `6 passengers delivered. +${pay} dollars.` });
    } else this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `Only ${sh.delivered}/6 passengers delivered.` });
  }

  private updateHint() {
    let text = '';
    let status = '';
    if (this.shift) {
      const next = this.shift.jobs.find((j) => !j.done);
      const t = this.trains[0];
      status = `DRIVER SHIFT ${Math.max(0, Math.ceil(this.shift.time))}s - DELIVERED ${this.shift.delivered}/6`;
      if (t.dwell <= 0 && t.speed < 0.3 && this.nearestStationByTrack() >= 0) text = 'E - Open doors';
      else if (next) text = next.onboard ? `Deliver to ${STATIONS[next.to].name}` : `Pick up at ${STATIONS[next.from].name}`;
    } else if (this.ride) {
      text = this.ride.pending ? `TICKET KEPT - NEXT TRAIN AT ${STATIONS[this.ride.from].name}` : `MONORAIL ${STATIONS[this.ride.from].name} -> ${STATIONS[this.ride.to].name} - E TO ALIGHT`;
    } else if (!this.game.player.vehicle) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 3.5) text = 'E - Drive a monorail shift (5 min, 6 passengers)';
      else if (this.nearestStation() >= 0) text = `E - Board the monorail (${FARE} dollars, 8 stations)`;
    }
    this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
    this.status.textContent = status; this.status.style.opacity = status ? '1' : '0';
  }
}
