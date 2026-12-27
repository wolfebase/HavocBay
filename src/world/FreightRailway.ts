/**
 * S132 - The Bayline Freight Railway. A single-track embankment at z = -428
 * (east-west, x -492..492, 4 m north of road z = -410) with ballast, sleepers
 * and catenary poles, four signed stations with waiting peds, a diesel loco
 * hauling three wagons + a caboose on a slow loop (10 s dwells), and a
 * freight yard at (-451, -369) with three sidings, a signal box and eight
 * parked wagons worked by a second shunting engine 07:00-19:00.
 * E at a platform boards the caboose ($4), E at the signal box starts a
 * 5-minute shunting shift, E at a coffee cart buys coffee ($5, +10 HP).
 * Embankment + stations + yard are one DressKit chunk (one draw), rolling
 * stock is three InstancedMeshes, people one InstancedMesh, signs one mesh.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { canvasTex } from '../world/Materials';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const TRACK_Z = -428;
const X0 = -492, X1 = 492;
const PLAT_Z = -420;
const TOP = 5, DWELL = 10, FARE = 4;
const STATIONS = [
  { x: -246, name: 'RUST DOCKS FREIGHT' },
  { x: 0, name: 'BAYLINE CENTRAL' },
  { x: 246, name: 'NEON STRIP FREIGHT' },
  { x: 410, name: 'SUNSET SHORE FREIGHT' },
];
const YARD = { x: -451, z: -369, boxX: -451, boxZ: -353 };
const SIDINGS = [-375, -369, -363];
const WAGON_SPACING = 8.3, CABOOSE_OFFSET = 7.8, LOCO_TO_WAGON = 9.05;
const WAGON_COLORS = [0xd2691e, 0x2e8b8b, 0xd9a419, 0x5a6a7a, 0x4a8a4a, 0xb03a2e, 0x8a5a2b, 0x7a4a9e, 0x2e6da8, 0xc0c0c0, 0x9a3b2e];

interface Train { x: number; dir: 1 | -1; speed: number; dwell: number; station: number; next: number; }
interface Ride { from: number; to: number; boarded: boolean; }
interface Shunt { active: boolean; idx: number; target: number; pick: number; hold: number; left: number; grace: number; targets: number[]; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
}
function locoGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [
    box(9, 0.6, 2.3, 0, 0.55, 0, 0x23272e),
    box(5.2, 1.7, 2.4, 2.1, 1.55, 0, 0x1f6e5a),
    box(2.6, 1.9, 2.4, -3.1, 1.65, 0, 0x8a4a22),
    box(2.7, 0.25, 2.5, -3.1, 2.75, 0, 0x23272e),
    box(5.3, 0.4, 2.45, 2.1, 2.45, 0, 0xd9a419),
    box(1.2, 0.7, 1.0, 4.3, 2.75, 0, 0x23272e),
    box(0.25, 0.9, 0.9, 4.55, 1.5, 0, 0xffe9a0),
    box(1.6, 0.35, 1.8, 2.8, 0.35, 0, 0x171a1f),
    box(1.6, 0.35, 1.8, -2.8, 0.35, 0, 0x171a1f),
    box(0.3, 0.5, 0.5, -4.55, 1.4, -0.7, 0xff5544),
    box(0.3, 0.5, 0.5, -4.55, 1.4, 0.7, 0xff5544),
    box(0.5, 0.5, 0.5, 1.0, 2.8, 0, 0x23272e),
  ];
  return mergeGeometries(p, false)!;
}
function wagonGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [
    box(7.5, 0.5, 2.3, 0, 0.5, 0, 0x2c2f34),
    box(7.0, 2.0, 2.4, 0, 1.75, 0, 0x9aa0a6),
    box(7.1, 0.25, 2.5, 0, 2.9, 0, 0x6a7076),
    box(1.5, 0.35, 1.8, 2.3, 0.35, 0, 0x171a1f),
    box(1.5, 0.35, 1.8, -2.3, 0.35, 0, 0x171a1f),
  ];
  return mergeGeometries(p, false)!;
}
function cabooseGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [
    box(6.5, 0.5, 2.3, 0, 0.5, 0, 0x23272e),
    box(5.6, 1.9, 2.4, 0, 1.7, 0, 0xb03a2e),
    box(2.2, 1.0, 2.5, 0, 3.15, 0, 0x8a2a20),
    box(2.3, 0.2, 2.6, 0, 3.7, 0, 0x23272e),
    box(5.7, 0.5, 2.45, 0, 2.35, 0, 0xffd9a0),
    box(1.5, 0.35, 1.8, 2.0, 0.35, 0, 0x171a1f),
    box(1.5, 0.35, 1.8, -2.0, 0.35, 0, 0x171a1f),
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

export class FreightRailway implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private train: Train = { x: -300, dir: 1, speed: 0, dwell: 0, station: -1, next: 1 };
  private shunterX = -486; private shunterDir = 1;
  private ride: Ride | null = null;
  private shunt: Shunt = { active: false, idx: 0, target: 0, pick: 0, hold: 0, left: 0, grace: 0, targets: [] };
  private menu: HTMLDivElement | null = null;
  private hint: HTMLDivElement;
  private locos: THREE.InstancedMesh;
  private wagons: THREE.InstancedMesh;
  private caboose: THREE.InstancedMesh;
  private people: THREE.InstancedMesh;
  private waiterHide: number[] = new Array(16).fill(0);
  private day = 0; private prevTod = -1;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).freight = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.buildKit();
    this.buildSigns();
    const mat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.35 });
    this.locos = new THREE.InstancedMesh(locoGeometry(), mat, 2);
    this.locos.castShadow = true; this.locos.name = 'bayline-locos';
    this.group.add(this.locos);
    this.wagons = new THREE.InstancedMesh(wagonGeometry(), mat, 11);
    this.wagons.castShadow = true; this.wagons.name = 'bayline-wagons';
    for (let i = 0; i < 11; i++) this.wagons.setColorAt(i, new THREE.Color(WAGON_COLORS[i]));
    if (this.wagons.instanceColor) this.wagons.instanceColor.needsUpdate = true;
    this.group.add(this.wagons);
    this.caboose = new THREE.InstancedMesh(cabooseGeometry(), mat, 1);
    this.caboose.castShadow = true; this.caboose.name = 'bayline-caboose';
    this.group.add(this.caboose);
    const pmat = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 });
    this.people = new THREE.InstancedMesh(personGeometry(), pmat, 16);
    this.people.castShadow = true; this.people.name = 'bayline-freight-peds';
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
    this.game.gfx.scene.add(this.group);
    this.placeYardWagons();
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: !!this.ride || this.shunt.active, visible: this.group.visible,
      trains: 1, shunting: this.shunt.active, shuntIdx: this.shunt.active ? this.shunt.idx : 0,
      station: this.train.station, x: +this.train.x.toFixed(1), dir: this.train.dir,
      riding: !!this.ride?.boarded, pending: !!this.ride && !this.ride.boarded,
      wagons: 11, shunter: +this.shunterX.toFixed(1),
      nearestStation: +Math.min(...STATIONS.map((s) => Math.hypot(p.x - s.x, p.z - PLAT_Z))).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private buildKit() {
    const k = new DressKit(1024);
    k.box(0, 0, TRACK_Z, 990, 0.35, 5, 0x4a4238); // ballast bed
    for (const dz of [-0.75, 0.75]) k.box(0, 0.35, TRACK_Z + dz, 990, 0.12, 0.14, 0x9aa4ad);
    for (let x = X0; x <= X1; x += 4) k.box(x, 0.35, TRACK_Z, 1.8, 0.08, 2.6, 0x4a3826);
    for (let x = -492; x <= 492; x += 82) { // catenary poles, north side
      k.prism(x, 0, TRACK_Z - 3, 0.12, 7, 0x3a4046, 6);
      k.box(x, 6.9, TRACK_Z - 3, 0.18, 0.18, 3.2, 0x3a4046);
      k.box(x, 7.0, TRACK_Z - 1.2, 0.3, 0.18, 0.3, 0xfff2b0, 0, 1.4);
    }
    for (const s of STATIONS) {
      k.box(s.x, 0, PLAT_Z, 14, 0.22, 3, 0x5a646e); // platform
      k.box(s.x, 0.22, PLAT_Z + 1.3, 14.2, 0.04, 0.35, 0xffc93c); // yellow edge
      for (const ox of [-6.2, -2, 2, 6.2]) k.prism(s.x + ox, 0.22, PLAT_Z + 0.6, 0.09, 2.6, 0x2c333a, 6);
      k.box(s.x, 2.8, PLAT_Z + 0.6, 12, 0.12, 2.2, 0xb03a2e, 0, 0.8); // shelter roof
      k.box(s.x + 7.5, 0, PLAT_Z + 0.6, 1.6, 1.1, 1.4, 0x8a5a2b); // coffee cart
      k.box(s.x + 7.5, 1.1, PLAT_Z + 0.6, 1.8, 0.5, 1.6, 0xffc93c, 0, 1.1);
      k.prism(s.x - 7.5, 0, PLAT_Z + 0.8, 0.12, 4.6, 0x2c333a, 6);
      k.prism(s.x - 7.5, 4.6, PLAT_Z + 0.8, 0.32, 0.18, 0xfff2b0, 8, 1.5);
    }
    // yard: three sidings, buffer stops, signal box, fence posts
    for (const z of SIDINGS) {
      k.box(YARD.x, 0, z, 82, 0.25, 4, 0x4a4238);
      for (const dz of [-0.75, 0.75]) k.box(YARD.x, 0.25, z + dz, 82, 0.1, 0.12, 0x9aa4ad);
      for (let x = -492; x <= -410; x += 4) k.box(x, 0.25, z, 1.8, 0.07, 2.4, 0x4a3826);
      k.box(-409, 0.25, z, 1.2, 1.1, 2.6, 0xb03a2e); // buffer stop
    }
    k.box(YARD.boxX, 0, YARD.boxZ, 4.5, 3, 3.5, 0x6a5a3a); // signal box
    k.box(YARD.boxX, 3, YARD.boxZ, 5.2, 0.25, 4.2, 0x8a2a20, 0, 0.9);
    k.box(YARD.boxX, 1.6, YARD.boxZ - 1.8, 3, 1.1, 0.1, 0xffd9a0, 0, 1.3); // lit windows
    for (let x = -492; x <= -410; x += 6) k.prism(x, 0, -357, 0.09, 1.2, 0x3a4046, 6);
    k.flush(this.group, 'bayline-freight', sharedDressMaterial(), 900, true);
  }

  private buildSigns() {
    const tex = canvasTex(1024, 512, (g) => {
      for (let i = 0; i < STATIONS.length; i++) {
        const y = i * 128;
        g.fillStyle = '#2a1a12'; g.fillRect(0, y, 1024, 128);
        g.fillStyle = '#b03a2e'; g.fillRect(0, y, 1024, 8); g.fillRect(0, y + 120, 1024, 8);
        g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillStyle = '#ffe9c8'; g.fillText(`BAYLINE FREIGHT  ${STATIONS[i].name}`, 32, y + 52);
        g.font = 'bold 34px Rajdhani, sans-serif'; g.fillStyle = '#ffc93c';
        g.fillText('CABOOSE $4  -  E TO RIDE', 32, y + 98);
      }
    });
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < STATIONS.length; i++) {
      const geo = new THREE.PlaneGeometry(5.2, 0.65);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let j = 0; j < uv.count; j++) uv.setY(j, (geo.attributes.position.getY(j) > 0 ? 1 - i / 4 - 0.04 : 1 - (i + 1) / 4 + 0.04));
      geo.translate(STATIONS[i].x, 2.1, PLAT_Z + 0.2);
      parts.push(geo);
    }
    const signs = new THREE.Mesh(mergeGeometries(parts, false)!, mats.basic({ map: tex, side: THREE.DoubleSide }));
    signs.name = 'bayline-freight-signs';
    this.group.add(signs);
  }

  private nextStation(t: Train): number {
    for (let i = 0; i < STATIONS.length; i++) {
      const dx = STATIONS[i].x - t.x;
      if (t.dir > 0 && dx > 2) return i;
      if (t.dir < 0 && dx < -2) return i;
    }
    return t.dir > 0 ? STATIONS.length - 1 : 0;
  }

  update(dt: number) {
    const p = this.game.player.position;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && this.prevTod > tod) this.day++;
    this.prevTod = tod;
    const near = p.x > -560 && p.x < 560 && Math.abs(p.z - TRACK_Z) < 650;
    if (tod >= 5) this.moveTrain(dt); else this.parkTrain(dt);
    this.placeTrain();
    if (near && tod >= 7 && tod < 19) {
      this.shunterX += this.shunterDir * 2.2 * dt;
      if (this.shunterX > -454) { this.shunterX = -454; this.shunterDir = -1; }
      if (this.shunterX < -486) { this.shunterX = -486; this.shunterDir = 1; }
    }
    this.placeShunter();
    if (near) this.updatePeople(dt);
    this.updateRide(dt);
    this.updateShunt(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE') && !this.menu && !this.shunt.active) this.onInteract();
  }

  private moveTrain(dt: number) {
    const t = this.train;
    if (t.dwell > 0) {
      t.dwell -= dt; t.speed = 0;
      if (t.dwell <= 0) {
        t.station = -1;
        if (t.x <= X0 + 1 || t.x >= X1 - 1) {
          t.dir = t.dir > 0 ? -1 : 1; // terminus: reverse, then head for the first station ahead
          t.next = this.nextStation(t);
        } else if (t.dir > 0 && t.x >= STATIONS[STATIONS.length - 1].x - 1) t.next = 99; // run to east terminus
        else if (t.dir < 0 && t.x <= STATIONS[0].x + 1) t.next = 98; // run to west terminus
        else t.next = this.nextStation(t);
      }
      return;
    }
    const target = t.next === 99 ? X1 : t.next === 98 ? X0 : STATIONS[t.next].x;
    const dist = (target - t.x) * t.dir;
    const decelDist = 4 + (t.speed * t.speed) / (2 * 1.4);
    const cap = dist <= decelDist ? Math.max(0, Math.sqrt(Math.max(0, dist) * 2 * 1.4)) : TOP;
    t.speed += THREE.MathUtils.clamp(cap - t.speed, -1.8 * dt, 1.1 * dt);
    t.x += t.dir * t.speed * dt;
    if (Math.abs(t.x - target) < 0.5 && t.speed < 1.2) {
      t.x = target; t.speed = 0;
      if (t.next === 98 || t.next === 99) { t.station = -1; t.dwell = 8; }
      else {
        t.station = t.next; t.dwell = DWELL;
        for (let i = 0; i < 4; i++) this.waiterHide[t.station * 4 + i] = 12 + Math.random() * 8;
      }
    }
  }

  private parkTrain(dt: number) {
    const t = this.train; t.dwell = 0;
    const end = (t.x - X0 < X1 - t.x) ? X0 : X1;
    const dist = (end - t.x) * (end > t.x ? 1 : -1);
    if (dist < 0.5) { t.speed = 0; return; }
    t.dir = end > t.x ? 1 : -1;
    t.speed = Math.min(4, t.speed + 1 * dt);
    t.x += t.dir * t.speed * dt;
    if (Math.abs(t.x - end) < 0.5) { t.x = end; t.speed = 0; }
  }

  private placeTrain() {
    const t = this.train;
    const yaw = t.dir > 0 ? 0 : Math.PI;
    this._e.set(0, yaw, 0); this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(t.x, 0, TRACK_Z), this._q, this._s);
    this.locos.setMatrixAt(0, this._m);
    for (let i = 0; i < 3; i++) {
      this._m.compose(this._p.set(t.x - t.dir * (LOCO_TO_WAGON + i * WAGON_SPACING), 0, TRACK_Z), this._q, this._s);
      this.wagons.setMatrixAt(i, this._m);
    }
    const cabX = t.x - t.dir * (LOCO_TO_WAGON + 2 * WAGON_SPACING + CABOOSE_OFFSET);
    this._m.compose(this._p.set(cabX, 0, TRACK_Z), this._q, this._s);
    this.caboose.setMatrixAt(0, this._m);
    this.locos.instanceMatrix.needsUpdate = true;
    this.wagons.instanceMatrix.needsUpdate = true;
    this.caboose.instanceMatrix.needsUpdate = true;
  }

  private placeYardWagons() {
    const spots: [number, number][] = [[-480, -375], [-466, -375], [-442, -369], [-474, -363], [-458, -363], [-432, -375], [-438, -363], [-424, -369]];
    for (let i = 0; i < spots.length; i++) {
      this._e.set(0, 0, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(spots[i][0], 0, spots[i][1]), this._q, this._s);
      this.wagons.setMatrixAt(3 + i, this._m);
    }
    this.wagons.instanceMatrix.needsUpdate = true;
  }

  private placeShunter() {
    this._e.set(0, this.shunterDir > 0 ? 0 : Math.PI, 0); this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(this.shunterX, 0, -369), this._q, this._s);
    this.locos.setMatrixAt(1, this._m);
    this.locos.instanceMatrix.needsUpdate = true;
  }

  private updatePeople(dt: number) {
    const t = this.game.gfx.timeOfDay;
    for (let i = 0; i < 16; i++) {
      if (this.waiterHide[i] > 0) this.waiterHide[i] -= dt;
      const s = STATIONS[Math.floor(i / 4)];
      const ox = [-3.6, -1.2, 1.4, 3.8][i % 4] + Math.sin(t * 0.7 + i * 1.7) * 0.05;
      const hidden = this.waiterHide[i] > 0;
      this._e.set(0, Math.PI, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(hidden ? s.x : s.x + ox, hidden ? -10 : 0.4, PLAT_Z + 0.4), this._q, this._s);
      this.people.setMatrixAt(i, this._m);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private cabooseX(): number {
    const t = this.train;
    return t.x - t.dir * (LOCO_TO_WAGON + 2 * WAGON_SPACING + CABOOSE_OFFSET);
  }

  private updateRide(dt: number) {
    void dt;
    const r = this.ride; if (!r) return;
    const t = this.train;
    if (!r.boarded && t.station === r.from && t.dwell > 0) {
      r.boarded = true;
      this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[r.from].name} -> ${STATIONS[r.to].name}` });
    }
    if (!r.boarded) return;
    this.game.player.teleport(new THREE.Vector3(this.cabooseX(), 1.0, TRACK_Z));
    this.game.player.facing = t.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (t.station === r.to && t.dwell > 0 && t.dwell <= 1.2) this.alight(true);
  }

  stop() {
    if (this.ride?.boarded) this.alight(false);
    else if (this.ride) { this.ride = null; this.game.player.frozen = false; }
    if (this.shunt.active) { this.shunt.active = false; this.shunt.hold = 0; }
    if (this.menu) { this.menu.remove(); this.menu = null; }
    this.hint.textContent = ''; this.hint.style.opacity = '0';
  }

  private alight(auto: boolean) {
    const r = this.ride; if (!r) return;
    this.ride = null;
    this.game.player.frozen = false;
    const s = STATIONS[r.to];
    this.game.player.teleport(new THREE.Vector3(s.x, 0.2, PLAT_Z + 0.4));
    this.game.bus.emit('toast', { big: auto ? 'ARRIVED' : 'ALIGHTED', small: s.name });
  }

  private nearestStation(): number {
    const p = this.game.player.position;
    let best = 0, bd = 1e9;
    STATIONS.forEach((s, i) => { const d = Math.hypot(p.x - s.x, p.z - PLAT_Z); if (d < bd) { bd = d; best = i; } });
    return bd < 6 ? best : -1;
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.ride?.boarded && this.train.dwell > 0 && this.train.station === this.ride.to) { this.alight(false); return; }
    if (this.ride) return;
    if (this.game.player.vehicle) return;
    const tod = this.game.gfx.timeOfDay;
    if (tod >= 7 && tod < 19 && Math.hypot(p.x - YARD.boxX, p.z - YARD.boxZ) < 4.5) { this.startShunt(); return; }
    for (const s of STATIONS) {
      if (Math.hypot(p.x - (s.x + 7.5), p.z - (PLAT_Z + 0.6)) < 3) {
        if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Coffee is 5 dollars.' }); return; }
        this.game.bus.emit('cash', { amount: -5, reason: 'freight coffee' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'PLATFORM COFFEE', small: '+10 health.' });
        return;
      }
    }
    const si = this.nearestStation();
    if (si >= 0) this.openMenu(si);
  }

  private openMenu(from: number) {
    if (this.game.player.cash < FARE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Caboose fare is ${FARE} dollars.` });
      return;
    }
    const menu = document.createElement('div');
    menu.style.cssText = 'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);background:rgba(30,16,8,.95);border:2px solid #b03a2e;border-radius:10px;padding:14px;z-index:60;font-family:Rajdhani,sans-serif;color:#ffe9c8;min-width:300px';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;letter-spacing:2px;font-size:19px;margin-bottom:10px';
    title.textContent = `BAYLINE FREIGHT - FROM ${STATIONS[from].name} (${FARE} dollars)`;
    menu.appendChild(title);
    STATIONS.forEach((s, i) => {
      if (i === from) return;
      const b = document.createElement('button');
      b.textContent = `Ride the caboose to ${s.name}`;
      b.style.cssText = 'display:block;width:100%;margin:5px 0;padding:8px;background:#5a2418;color:#ffe9c8;border:1px solid #b03a2e;border-radius:6px;cursor:pointer;font-family:inherit;font-size:16px;font-weight:700;letter-spacing:1px';
      b.onclick = () => {
        this.menu = null; menu.remove();
        this.game.bus.emit('cash', { amount: -FARE, reason: 'freight caboose fare' });
        this.ride = { from, to: i, boarded: this.train.station === from && this.train.dwell > 0 };
        if (this.ride.boarded) this.game.player.frozen = true;
        this.game.bus.emit('toast', { big: this.ride.boarded ? 'ALL ABOARD' : 'TICKET KEPT', small: this.ride.boarded ? `${STATIONS[from].name} -> ${STATIONS[i].name}` : `Next train boards at ${STATIONS[from].name}.` });
      };
      menu.appendChild(b);
    });
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'display:block;width:100%;margin:8px 0 0;padding:6px;background:transparent;color:#d8b08a;border:1px solid #664;border-radius:6px;cursor:pointer;font-family:inherit';
    cancel.onclick = () => { this.menu = null; menu.remove(); };
    menu.appendChild(cancel);
    (document.getElementById('ui') ?? document.body).appendChild(menu);
    this.menu = menu;
  }

  private startShunt() {
    const targets: number[] = [];
    for (let i = 0; i < 6; i++) targets.push(Math.floor(Math.random() * 3));
    this.shunt = { active: true, idx: 0, target: targets[0], pick: 0, hold: 0, left: 300, grace: 0.4, targets };
    this.game.bus.emit('toast', { big: 'SHUNTING SHIFT', small: 'A/D pick a siding, hold E for 2 s. 6 wagons, 5 minutes.' });
  }

  private updateShunt(dt: number) {
    const sh = this.shunt; if (!sh.active) return;
    sh.left -= dt;
    if (sh.grace > 0) sh.grace -= dt;
    const p = this.game.player.position;
    if (Math.hypot(p.x - YARD.boxX, p.z - YARD.boxZ) > 7 || sh.left <= 0) {
      sh.active = false;
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: sh.left <= 0 ? 'Time ran out. No pay.' : 'You walked away. No pay.' });
      return;
    }
    if (this.game.input.pressed('KeyA')) sh.pick = (sh.pick + 2) % 3;
    if (this.game.input.pressed('KeyD')) sh.pick = (sh.pick + 1) % 3;
    if (sh.grace <= 0 && this.game.input.down('KeyE') && sh.pick === sh.target) {
      sh.hold += dt;
      if (sh.hold >= 2) {
        sh.idx++; sh.hold = 0;
        if (sh.idx >= 6) {
          sh.active = false;
          const pay = 180 + Math.floor(Math.random() * 171);
          this.game.bus.emit('cash', { amount: pay, reason: 'freight shunting shift' });
          this.game.bus.emit('toast', { big: 'YARD CLEAR!', small: `+${pay} dollars. Six wagons, three sidings, no arguments.` });
        } else {
          sh.target = sh.targets[sh.idx];
          this.game.bus.emit('toast', { big: `WAGON ${sh.idx}/6 PLACED`, small: `Next: siding ${sh.target + 1} of 3.` });
        }
      }
    } else sh.hold = 0;
  }

  private updateHint() {
    let text = '';
    if (this.shunt.active) {
      text = `SHUNTING ${this.shunt.idx}/6 - target siding ${this.shunt.target + 1}, picked ${this.shunt.pick + 1} - hold E (${this.shunt.left.toFixed(0)}s)`;
    } else if (this.ride) {
      text = this.ride.boarded ? `FREIGHT ${STATIONS[this.ride.from].name} -> ${STATIONS[this.ride.to].name} - E to alight at a stop` : `TICKET KEPT - NEXT TRAIN AT ${STATIONS[this.ride.from].name}`;
    } else if (!this.game.player.vehicle) {
      const p = this.game.player.position;
      const tod = this.game.gfx.timeOfDay;
      if (tod >= 7 && tod < 19 && Math.hypot(p.x - YARD.boxX, p.z - YARD.boxZ) < 4.5) text = 'E - Shunting shift (5 min)';
      else if (STATIONS.some((s) => Math.hypot(p.x - (s.x + 7.5), p.z - (PLAT_Z + 0.6)) < 3)) text = 'E - Coffee, 5 dollars (+10 health)';
      else if (this.nearestStation() >= 0) text = `E - Ride the caboose (${FARE} dollars)`;
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
