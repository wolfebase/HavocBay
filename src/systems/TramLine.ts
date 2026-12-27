/**
 * S66 - The Bayline light-rail tram. Two low-floor trams on a dedicated track
 * along z = -82 from -264 to 369, five signed stations with waiting peds,
 * 120 s headway, 12 m/s top speed and 8 s door dwells. Press E at a station
 * for a $3 fare and ride to any stop (sit frozen inside, E to alight), or E at
 * the kiosk for a $5 coffee (+10 HP). An end-to-end ride pays a $20 bonus
 * once per in-game day. The whole rail line is one merged bed (rails, grooves,
 * sleepers, ballast) on one shared vertex-colour material plus one glow strip
 * mesh; each station (platform, shelter, kiosk, lamp) is a separate merged
 * mesh on that same material plus one sign mesh. Trams in one InstancedMesh,
 * people (waiters + onboard passengers) in one InstancedMesh. Three materials
 * in total. A 1 Hz scan freezes/hides station groups past 150 m, restores
 * inside 120 m; the rail bed hides only past 300 m from the camera, never
 * within 60 m of the camera or the player, and matrix writes happen only
 * when a tram or person actually moves.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { canvasTex } from '../world/Materials';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const Z = -82;
const TOP = 12, DWELL = 8, FARE = 3;
/** the stops, west to east, on free pavement beside the side streets (never in their mouths). Everybody who needs a stop reads this list */
export const STATIONS = [
  { x: -264, name: 'RUST DOCKS TERMINUS' },
  { x: -100, name: 'MIDLINE CROSSING' },
  { x: 64, name: 'CROWN HEIGHTS' },
  { x: 228, name: 'NEON GATE' },
  { x: 369, name: 'SUNSET SHORE' },
];
export const STATION_X = STATIONS.map((s) => s.x);
export const PLAT_Z = -70.5;
const X0 = STATIONS[0].x, X1 = STATIONS[STATIONS.length - 1].x;

interface Tram { x: number; dir: 1 | -1; speed: number; dwell: number; station: number; next: number; }
interface Ride { from: number; to: number; tram: Tram | null; pending: boolean; }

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
function prism(r: number, h: number, x: number, y: number, z: number, hex: number, segs = 6): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(r, r, h, segs).translate(x, y + h / 2, z), hex);
}
function tramGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [
    box(14, 0.5, 2.4, 0, 0.55, 0, 0x2b333b),                 // skirt
    box(14, 2.5, 2.6, 0, 2.05, 0, 0x1f8a9e),                 // body (teal)
    box(14.1, 0.7, 2.65, 0, 3.15, 0, 0x123b46),              // roof band
    box(13.6, 0.55, 2.62, 0, 2.75, 0, 0x9fd8e6),             // window band
    box(14.05, 0.35, 2.62, 0, 1.45, 0, 0xffc93c),            // stripe
    box(0.3, 2.4, 2.4, 7.1, 2.0, 0, 0xffe9a0),               // front cab face
    box(0.3, 2.4, 2.4, -7.1, 2.0, 0, 0x1f8a9e),              // rear face
    box(0.2, 0.6, 1.4, 7.2, 2.9, 0, 0x10161c),              // front window
    box(0.2, 0.6, 1.4, -7.2, 2.9, 0, 0x10161c),             // rear window
    box(0.15, 0.35, 0.35, 7.25, 1.25, -0.8, 0xfff6c8),      // headlights
    box(0.15, 0.35, 0.35, 7.25, 1.25, 0.8, 0xfff6c8),
    box(0.15, 0.3, 0.3, -7.25, 1.1, -0.8, 0xff4444),        // tail lights
    box(0.15, 0.3, 0.3, -7.25, 1.1, 0.8, 0xff4444),
    box(2.4, 0.7, 1.9, 4.6, 0.35, 0, 0x1a1e24),              // bogies
    box(2.4, 0.7, 1.9, -4.6, 0.35, 0, 0x1a1e24),
    box(0.25, 1.5, 0.25, -1.5, 4.1, 0, 0x333a42),           // pantograph
    box(0.25, 1.5, 0.25, 1.5, 4.1, 0, 0x333a42),
    box(3.4, 0.12, 0.12, 0, 4.9, 0, 0x333a42),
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

export class TramLine implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private group = new THREE.Group();
  private trams: Tram[] = [
    { x: -140, dir: 1, speed: 0, dwell: 0, station: -1, next: 1 },
    { x: 200, dir: -1, speed: 0, dwell: 0, station: -1, next: 2 },
  ];
  private tramMesh: THREE.InstancedMesh;
  private people: THREE.InstancedMesh;
  private ride: Ride | null = null;
  private menu: HTMLDivElement | null = null;
  private hint: HTMLDivElement;
  private lastHint = '';
  private stationGroups: THREE.Group[] = [];
  private railBed = new THREE.Group();
  private staticMat!: THREE.MeshStandardMaterial;
  private glowMat!: THREE.MeshBasicMaterial;
  private frozen: boolean[] = new Array(STATIONS.length).fill(true);
  private onboardHidden: boolean[] = new Array(2).fill(true);
  private lastTramX: number[] = new Array(2).fill(NaN);
  private lastTramDir: number[] = new Array(2).fill(0);
  private lastPersonX: number[] = new Array(32).fill(NaN);
  private lastPersonY: number[] = new Array(32).fill(NaN);
  private lastPersonZ: number[] = new Array(32).fill(NaN);
  private lastPersonYaw: number[] = new Array(32).fill(NaN);
  private lastPersonTilt: number[] = new Array(32).fill(NaN);
  private peopleDirty = false;
  private scanAcc = 1;
  private day = 0; private prevTod = -1; private bonusDay = -1;
  private waiterHide: number[] = new Array(20).fill(0);
  private headway = 0;
  private signTex: THREE.CanvasTexture | null = null;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).trams = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#aef2ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    // Three materials for the whole line: one shared vertex-colour material
    // for every standing part (rail bed + stations + trams + people), one
    // glow material for the rail strips, one spare for the station signs.
    this.staticMat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.1 });
    this.glowMat = mats.basic({ color: 0xffd98a });
    this.buildRailBed();
    this.buildStations();
    this.tramMesh = new THREE.InstancedMesh(tramGeometry(), this.staticMat, 2);
    this.tramMesh.castShadow = true; this.tramMesh.receiveShadow = true; this.tramMesh.name = 'bayline-trams';
    this.tramMesh.visible = false;
    this.group.add(this.tramMesh);
    this.people = new THREE.InstancedMesh(personGeometry(), this.staticMat, 32); // 20 waiters + 12 onboard
    this.people.castShadow = true; this.people.name = 'bayline-people';
    this.people.visible = false;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.group, still: (i) => i >= 20 }); // 20 wait, the others ride
    this.game.gfx.scene.add(this.group);
    this.hideAllPeople();
    this.placeTrams();
    this.scanRailBed();
    this.scanDistances();
  }

  debug() {
    const p = this.game.player.position;
    const vis = this.stationGroups.some((g) => g.visible) || this.tramMesh.visible;
    return {
      active: vis || !!this.ride, visible: vis,
      trams: this.trams.length, riders: this.ride ? 1 : 0,
      stations: STATIONS.length, pending: !!this.ride?.pending,
      ride: this.ride ? { from: STATIONS[this.ride.from].name, to: STATIONS[this.ride.to].name } : null,
      positions: this.trams.map((t) => +t.x.toFixed(1)), headway: +this.headway.toFixed(1),
      nearestStation: +Math.min(...STATIONS.map((s) => Math.hypot(p.x - s.x, p.z - PLAT_Z))).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  // The whole line as ONE merged bed: ballast, sleepers, both rails and
  // their grooves in a single vertex-colour mesh, plus one merged glow
  // strip mesh along each rail. Stations, trams and people stay separate.
  private buildRailBed() {
    const len = X1 - X0, cx = (X0 + X1) / 2;
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(len, 0.04, 2.6, cx, -0.03, Z, 0x3a3f45)); // ballast
    for (let x = X0 + 1.1; x < X1; x += 2.2) parts.push(box(0.3, 0.04, 2.2, x, -0.03, Z, 0x4a423a)); // sleepers
    for (const dz of [-0.75, 0.75]) {
      parts.push(box(len, 0.06, 0.09, cx, 0.01, Z + dz, 0x9aa2ab)); // rail head, reads on approach
      for (const sg of [-1, 1]) parts.push(box(len, 0.02, 0.05, cx, 0.02, Z + dz + sg * 0.07, 0x26292d)); // grooves
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, this.staticMat);
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'bayline-rail-bed';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.railBed.add(mesh);
    }
    const glow: THREE.BufferGeometry[] = [];
    for (const dz of [-0.75, 0.75]) glow.push(box(len, 0.012, 0.03, cx, 0.045, Z + dz, 0xffd98a));
    const glowGeo = mergeGeometries(glow, false);
    glow.forEach((p) => p.dispose());
    if (glowGeo) {
      const mesh = new THREE.Mesh(glowGeo, this.glowMat);
      mesh.castShadow = false; mesh.name = 'bayline-rail-glow';
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.railBed.add(mesh);
    }
    this.railBed.name = 'bayline-rail-bed-group';
    this.group.add(this.railBed);
  }

  private distToRail(p: { x: number; z: number }): number {
    const nx = Math.min(Math.max(p.x, X0), X1);
    return Math.hypot(p.x - nx, p.z - Z);
  }

  // Rail-bed visibility: first line out when the camera is over 300 m from
  // the line and neither the player (60 m) nor a ride needs it; writes only
  // on a change.
  private scanRailBed() {
    if (this.distToRail(this.game.gfx.camera.position) > 300 && this.distToRail(this.game.player.position) > 60 && !this.ride) {
      if (this.railBed.visible) this.railBed.visible = false;
      return;
    }
    if (!this.railBed.visible) this.railBed.visible = true;
  }

  // One merged mesh per station (platform, shelter, kiosk and lamp)
  // on one shared vertex-colour material, plus one sign mesh.
  private buildStations() {
    this.signTex = canvasTex(1024, 640, (g) => {
      for (let i = 0; i < STATIONS.length; i++) {
        const y = i * 128;
        g.fillStyle = '#0c2733'; g.fillRect(0, y, 1024, 128);
        g.fillStyle = '#1f8a9e'; g.fillRect(0, y, 1024, 8); g.fillRect(0, y + 120, 1024, 8);
        g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillStyle = '#eafcff'; g.fillText(`BAYLINE  ${STATIONS[i].name}`, 32, y + 52);
        g.font = 'bold 34px Rajdhani, sans-serif'; g.fillStyle = '#ffc93c';
        g.fillText('FARE $3  ·  E TO RIDE', 32, y + 98);
      }
    });
    const signMat = mats.basic({ map: this.signTex, side: THREE.DoubleSide });
    STATIONS.forEach((s, i) => {
      const group = new THREE.Group();
      group.name = `bayline-station-${i}`;
      group.visible = false;
      const parts: THREE.BufferGeometry[] = [];
      parts.push(box(12, 0.22, 2.6, s.x, 0.29, PLAT_Z, 0x4e5a63));              // platform slab
      parts.push(box(12.4, 0.18, 0.4, s.x, 0.36, PLAT_Z - 1.45, 0xffc93c));     // yellow edge
      for (const ox of [-5.4, -1.8, 1.8, 5.4]) parts.push(prism(0.09, 2.6, s.x + ox, 0.18, PLAT_Z + 1.0, 0x2c333a, 6));
      parts.push(box(12, 0.1, 1.6, s.x, 2.9, PLAT_Z + 1.0, 0x1f8a9e));          // shelter roof
      parts.push(box(1.1, 2.2, 1.1, s.x + 7.5, 1.28, PLAT_Z, 0x8a5a2b));        // coffee kiosk
      parts.push(box(1.3, 0.5, 1.3, s.x + 7.5, 2.75, PLAT_Z, 0xffc93c));        // kiosk sign
      parts.push(prism(0.11, 4.6, s.x - 7.5, 0.18, PLAT_Z, 0x2c333a, 6));       // lamp
      parts.push(prism(0.32, 0.18, s.x - 7.5, 4.7, PLAT_Z, 0xfff2b0, 8));      // lamp head
      const geo = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (geo) {
        const mesh = new THREE.Mesh(geo, this.staticMat);
        mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = `bayline-station-mesh-${i}`;
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        group.add(mesh);
      }
      const geo2 = new THREE.PlaneGeometry(4.4, 0.55);
      const uv = geo2.attributes.uv as THREE.BufferAttribute;
      for (let j = 0; j < uv.count; j++) uv.setY(j, 1 - i / 5 - (geo2.attributes.position.getY(j) > 0 ? 0.04 : 0.2));
      const sign = new THREE.Mesh(geo2, signMat);
      sign.position.set(s.x, 2.0, PLAT_Z + 0.2); sign.name = `bayline-sign-${i}`;
      group.add(sign);
      this.stationGroups.push(group);
      this.group.add(group);
    });
  }

  private hideAllPeople() {
    this._e.set(0, Math.PI, 0); this._q.setFromEuler(this._e);
    for (let i = 0; i < 32; i++) {
      this._m.compose(this._p.set(0, -10, Z), this._q, this._s);
      this.people.setMatrixAt(i, this._m);
      this.lastPersonX[i] = 0; this.lastPersonY[i] = -10; this.lastPersonZ[i] = Z; this.lastPersonYaw[i] = Math.PI;
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  // Write a person matrix only when position / yaw actually changed.
  private setPerson(idx: number, x: number, y: number, z: number, yaw: number, tilt = 0) {
    if (Math.abs(x - this.lastPersonX[idx]) < 0.005 && Math.abs(y - this.lastPersonY[idx]) < 0.005
      && Math.abs(z - this.lastPersonZ[idx]) < 0.005 && Math.abs(yaw - this.lastPersonYaw[idx]) < 0.01
      && Math.abs(tilt - this.lastPersonTilt[idx]) < 0.005) return;
    this.lastPersonX[idx] = x; this.lastPersonY[idx] = y; this.lastPersonZ[idx] = z; this.lastPersonYaw[idx] = yaw; this.lastPersonTilt[idx] = tilt;
    this._e.set(tilt, yaw, 0); this._q.setFromEuler(this._e);
    this._m.compose(this._p.set(x, y, z), this._q, this._s);
    this.people.setMatrixAt(idx, this._m);
    this.peopleDirty = true;
  }

  private flushPeople() {
    if (this.peopleDirty) { this.peopleDirty = false; this.people.instanceMatrix.needsUpdate = true; }
  }

  // 1 Hz: freeze (hide) station groups past 150 m, restore inside 120 m.
  // Visibility is written only on a change; nothing within 60 m of the camera
  // or of the player (ride from/to) is ever hidden.
  private scanDistances() {
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    let anyStation = false;
    for (let i = 0; i < STATIONS.length; i++) {
      const s = STATIONS[i];
      const dc = Math.hypot(cam.x - s.x, cam.z - PLAT_Z);
      const dp = Math.hypot(p.x - s.x, p.z - PLAT_Z);
      const protectedRide = !!this.ride && (i === this.ride.from || i === this.ride.to);
      const want = dc <= 60 || dp <= 60 || protectedRide || (this.frozen[i] ? dc < 120 : dc <= 150);
      const group = this.stationGroups[i];
      if (group && group.visible !== want) {
        group.visible = want;
        this.frozen[i] = !want;
        if (!want) {
          for (let k = 0; k < 4; k++) this.setPerson(i * 4 + k, s.x, -10, PLAT_Z, Math.PI);
          this.flushPeople();
        }
      }
      if (want) anyStation = true;
    }
    const tramNear = !!this.ride || this.trams.some((t) => Math.hypot(cam.x - t.x, cam.z - Z) < 250);
    if (this.tramMesh.visible !== tramNear) this.tramMesh.visible = tramNear;
    const peopleNear = anyStation || !!this.ride || this.trams.some((t) => Math.hypot(cam.x - t.x, cam.z - Z) < 200);
    if (this.people.visible !== peopleNear) this.people.visible = peopleNear;
  }

  update(dt: number) {
    this.scanRailBed();
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && this.prevTod > tod) this.day++;
    this.prevTod = tod;
    this.scanAcc += dt;
    if (this.scanAcc >= 1) { this.scanAcc = 0; this.scanDistances(); }
    if (tod < 5 && !this.ride) { this.updateTrams(dt, true); this.updateHint(); return; }
    this.headway += dt;
    this.updateTrams(dt, false);
    this.updatePeople(dt);
    this.updateRide(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE') && !this.menu) this.onInteract();
  }

  private nextStation(t: Tram): number {
    // first station strictly ahead in travel direction
    for (let k = 0; k < STATIONS.length; k++) {
      const i = t.dir > 0 ? k : STATIONS.length - 1 - k, dx = STATIONS[i].x - t.x;
      if (dx * t.dir > 2) return i;
    }
    return t.dir > 0 ? STATIONS.length - 1 : 0;
  }

  private updateTrams(dt: number, park: boolean) {
    for (const t of this.trams) {
      if (t.dwell > 0) {
        t.dwell -= dt; t.speed = 0;
        if (t.dwell <= 0) {
          t.station = -1;
          if (t.x <= X0 + 1 || t.x >= X1 - 1) t.dir = t.dir > 0 ? -1 : 1; // terminus: reverse
          t.next = this.nextStation(t);
          if (t.x <= X0 + 1 && t.dir > 0) t.next = 1;
          if (t.x >= X1 - 1 && t.dir < 0) t.next = STATIONS.length - 2;
        }
        continue;
      }
      const target = park ? (t.dir > 0 ? X1 : X0) : STATIONS[t.next].x;
      const dist = (target - t.x) * t.dir;
      const want = park ? 6 : TOP;
      const decelDist = 6 + (t.speed * t.speed) / (2 * 2.2);
      const cap = dist <= decelDist ? Math.max(0, Math.sqrt(Math.max(0, dist) * 2 * 2.2)) : want;
      t.speed += THREE.MathUtils.clamp(cap - t.speed, -2.4 * dt, 2.0 * dt);
      t.x += t.dir * t.speed * dt;
      const at = park ? Math.abs(t.x - target) < 0.4 : Math.abs(t.x - target) < 0.6 && t.speed < 1.2;
      if (at) {
        t.x = target; t.speed = 0;
        if (!park) {
          t.station = t.next; t.dwell = (t.x === X0 || t.x === X1) ? 10 : DWELL;
          this.onTramDwell(t);
          t.next = this.nextStation(t);
        }
      }
    }
    this.placeTrams();
  }

  private onTramDwell(t: Tram) {
    if (t.station < 0) return;
    for (let i = 0; i < 4; i++) this.waiterHide[t.station * 4 + i] = 12 + Math.random() * 8; // peds board
    const r = this.ride;
    if (r?.pending && r.tram === null && t.station === r.from) {
      r.tram = t; r.pending = false;
      this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[r.from].name} -> ${STATIONS[r.to].name}` });
    }
  }

  private placeTrams() {
    const cam = this.game.gfx.camera.position;
    if (!this.ride && !this.trams.some((t) => Math.hypot(cam.x - t.x, cam.z - Z) < 250)) return;
    let dirty = false;
    for (let i = 0; i < this.trams.length; i++) {
      const t = this.trams[i];
      if (Math.abs(t.x - this.lastTramX[i]) < 0.001 && t.dir === this.lastTramDir[i]) continue;
      this.lastTramX[i] = t.x; this.lastTramDir[i] = t.dir;
      this._e.set(0, t.dir > 0 ? 0 : Math.PI, 0); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(t.x, 0, Z), this._q, this._s);
      this.tramMesh.setMatrixAt(i, this._m);
      dirty = true;
    }
    if (dirty) this.tramMesh.instanceMatrix.needsUpdate = true;
  }

  private updatePeople(dt: number) {
    const t = this.game.gfx.timeOfDay;
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < 20; i++) {
      if (this.waiterHide[i] > 0) this.waiterHide[i] -= dt;
      if (this.frozen[Math.floor(i / 4)]) continue; // scan already parked this waiter at y -10
      const s = STATIONS[Math.floor(i / 4)];
      const ox = [-3.6, -1.2, 1.4, 3.8][i % 4] + Math.sin(t * 0.7 + i * 1.7) * 0.05;
      const hidden = this.waiterHide[i] > 0;
      this.setPerson(i, hidden ? s.x : s.x + ox, hidden ? -10 : 0.4, PLAT_Z, Math.PI);
    }
    let idx = 20;
    for (let ti = 0; ti < this.trams.length; ti++) {
      const tr = this.trams[ti];
      const near = !!this.ride || Math.hypot(cam.x - tr.x, cam.z - Z) < 200;
      if (!near) {
        if (!this.onboardHidden[ti]) {
          for (let j = 0; j < 6; j++) this.setPerson(idx++, tr.x, -10, Z, tr.dir > 0 ? 0 : Math.PI);
          this.onboardHidden[ti] = true;
        } else idx += 6;
        continue;
      }
      this.onboardHidden[ti] = false;
      for (let j = 0; j < 6; j++) {
        const lx = -5 + j * 2.0, sway = Math.sin(t * 2.2 + j) * 0.03 * (tr.speed > 0.5 ? 1 : 0.2);
        this.setPerson(idx++, tr.x + lx * tr.dir, 1.05, Z + (j % 2 ? -0.6 : 0.6), tr.dir > 0 ? 0 : Math.PI, sway);
      }
    }
    this.flushPeople();
  }

  private updateRide(dt: number) {
    void dt;
    const r = this.ride; if (!r) return;
    const tr = r.tram;
    if (!tr || r.pending) return;
    this.game.player.teleport(new THREE.Vector3(tr.x, 1.0, Z));
    this.game.player.facing = tr.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
    if (tr.station === r.to && tr.dwell > 0) {
      // arrived: wait for E, but do not strand the player if the doors close first
      if (tr.dwell <= 1.2) this.alight(true);
    }
  }

  private alight(auto: boolean) {
    const r = this.ride; if (!r) return;
    const s = STATIONS[r.to];
    this.ride = null;
    this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(s.x, 0.2, PLAT_Z));
    if ((r.from === 0 && r.to === STATIONS.length - 1) || (r.from === STATIONS.length - 1 && r.to === 0)) {
      if (this.bonusDay !== this.day) {
        this.bonusDay = this.day;
        this.game.bus.emit('cash', { amount: 20, reason: 'tram end-to-end bonus' });
        this.game.bus.emit('toast', { big: 'END TO END!', small: '+20 dollars, +1 respect. The whole Bayline, one fare.' });
      } else this.game.bus.emit('toast', { big: 'ARRIVED', small: STATIONS[r.to].name });
    } else this.game.bus.emit('toast', { big: auto ? 'ARRIVED' : 'ALIGHTED', small: STATIONS[r.to].name });
  }

  private nearestStation(): number {
    const p = this.game.player.position;
    let best = 0, bd = 1e9;
    STATIONS.forEach((s, i) => { const d = Math.hypot(p.x - s.x, p.z - PLAT_Z); if (d < bd) { bd = d; best = i; } });
    return bd < 6 ? best : -1;
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.ride) {
      const tr = this.ride.tram;
      if (tr && tr.dwell > 0 && tr.station >= 0) this.alight(false);
      return;
    }
    if (this.game.player.vehicle) return;
    // coffee kiosk first (nearest station's kiosk)
    for (let i = 0; i < STATIONS.length; i++) {
      if (Math.hypot(p.x - (STATIONS[i].x + 7.5), p.z - PLAT_Z) < 3) {
        if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Coffee is 5 dollars.' }); return; }
        this.game.bus.emit('cash', { amount: -5, reason: 'tram kiosk coffee' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'COFFEE UP', small: '+10 health. Platform blend, extra shot.' });
        return;
      }
    }
    const si = this.nearestStation();
    if (si >= 0) this.openMenu(si);
  }

  private openMenu(from: number) {
    if (this.game.player.cash < FARE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Fare is ${FARE} dollars. You have ${Math.floor(this.game.player.cash)}.` });
      return;
    }
    const menu = document.createElement('div');
    menu.style.cssText = 'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);background:rgba(6,24,34,.95);border:2px solid #1f8a9e;border-radius:10px;padding:14px;z-index:60;font-family:Rajdhani,sans-serif;color:#eafcff;min-width:280px';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;letter-spacing:2px;font-size:19px;margin-bottom:10px';
    title.textContent = `BAYLINE - FROM ${STATIONS[from].name} (${FARE} dollars)`;
    menu.appendChild(title);
    STATIONS.forEach((s, i) => {
      if (i === from) return;
      const b = document.createElement('button');
      b.textContent = `Ride to ${s.name}`;
      b.style.cssText = 'display:block;width:100%;margin:5px 0;padding:8px;background:#123b46;color:#eafcff;border:1px solid #1f8a9e;border-radius:6px;cursor:pointer;font-family:inherit;font-size:16px;font-weight:700;letter-spacing:1px';
      b.onclick = () => {
        this.menu = null; menu.remove();
        this.game.bus.emit('cash', { amount: -FARE, reason: 'tram fare' });
        // board a dwelling tram now, else queue for the next one through
        let dwelling: Tram | null = null;
        for (const t of this.trams) if (t.station === from && t.dwell > 0) dwelling = t;
        this.ride = { from, to: i, tram: dwelling, pending: !dwelling };
        if (dwelling) {
          this.game.player.frozen = true;
          this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STATIONS[from].name} -> ${STATIONS[i].name}` });
        } else this.game.bus.emit('toast', { big: 'TICKET KEPT', small: `Next tram boards you at ${STATIONS[from].name}.` });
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

  private updateHint() {
    let text = '';
    if (this.ride) {
      text = this.ride.pending ? `TICKET KEPT - NEXT TRAM AT ${STATIONS[this.ride.from].name}` : `BAYLINE ${STATIONS[this.ride.from].name} -> ${STATIONS[this.ride.to].name} - E TO ALIGHT AT A STOP`;
    } else if (!this.game.player.vehicle) {
      const p = this.game.player.position;
      for (let i = 0; i < STATIONS.length; i++) {
        if (Math.hypot(p.x - (STATIONS[i].x + 7.5), p.z - PLAT_Z) < 3) { text = 'E - Coffee, 5 dollars (+10 health)'; break; }
      }
      if (!text && this.nearestStation() >= 0) text = `E - Board the Bayline (${FARE} dollars, 5 stops)`;
    }
    if (text !== this.lastHint) {
      this.lastHint = text;
      this.hint.textContent = text;
      this.hint.style.opacity = text ? '1' : '0';
    }
  }

  dispose() {
    this.folk?.dispose();
    this.ride = null;
    this.menu?.remove(); this.menu = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.signTex?.dispose(); this.signTex = null;
    this.hint.remove();
    delete (this.game as any).trams;
  }
}
