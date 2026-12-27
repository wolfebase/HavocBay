/**
 * S152 - The Bayline tour buses. Three open-top tour buses (one InstancedMesh,
 * procedural fallback livery) loop the sights on a road-following closed
 * polyline: Pier -> Sunset Shore -> Crown Heights -> Neon Strip -> Rust Docks
 * -> back, 12 m/s, 20 s dwell per stop with a scripted commentary toast.
 * Press E at a signed stop for a $5 ride to any other stop (DOM menu, frozen
 * aboard, E to alight). Press E at the depot kiosk (41, 0) for a 5-minute
 * guide shift: ride the guide bus and press E in the first 10 s of every
 * stop's dwell to give the talk - all 6 talks (depot + 5 stops) pay cash.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { canvasTex } from '../world/Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const TOP = 12, DWELL = 20, FARE = 5, SHIFT_LEN = 300, TALK_WINDOW = 10;

interface StopDef { name: string; sx: number; sz: number; lx: number; lz: number; lines: string[]; }
// sign (sx,sz) is where the player presses E; lane (lx,lz) is on the loop.
const STOPS: StopDef[] = [
  { name: 'PIER', sx: 262, sz: 600, lx: 246, lz: 574, lines: ['The pier used to be a rope works. Now it is where the whole bay comes to watch the sunset.', 'Mind the gulls. They unionised in 2019 and still take their cut of the ice cream.'] },
  { name: 'SUNSET SHORE', sx: 41, sz: 369, lx: 41, lz: 328, lines: ['Sunset Shore: surf at dawn, snoozing by noon, and the best fish tacos within 40 miles. Trust me, I have tasted all of them.', 'That lifeguard tower? It has saved more swimmers than every superhero in the movies combined.'] },
  { name: 'CROWN HEIGHTS', sx: -41, sz: -41, lx: -82, lz: -41, lines: ['Crown Heights was the first block paved in the bay. The rest of the city still copies its kerbs.', 'Look up - those towers were built before anyone believed the grid would hold. It held.'] },
  { name: 'NEON STRIP', sx: 175.5, sz: 41, lx: 164, lz: 41, lines: ['The Neon Strip glows from five to two. Every sign here is a local business - not one chain in sight.', 'After midnight this avenue belongs to the street performers. Tip generously, they work nights.'] },
  { name: 'RUST DOCKS', sx: -287, sz: 41, lx: -328, lz: 41, lines: ['Rust Docks feeds the whole bay. If it floats, it was loaded, sorted or argued over right here.', 'Those cranes have lifted more cargo than gossip, and gossip travels fast around here.'] },
];
// Closed road-following loop; waypoint index of each stop in STOPS order.
const WPS: { x: number; z: number; stop: number }[] = [
  { x: 246, z: 656, stop: -1 }, { x: 246, z: 574, stop: 0 }, { x: 246, z: 328, stop: -1 },
  { x: 41, z: 328, stop: 1 }, { x: -82, z: 328, stop: -1 }, { x: -82, z: -41, stop: 2 },
  { x: -82, z: -82, stop: -1 }, { x: 164, z: -82, stop: -1 }, { x: 164, z: 41, stop: 3 },
  { x: 164, z: 82, stop: -1 }, { x: -328, z: 82, stop: -1 }, { x: -328, z: 41, stop: 4 },
  { x: -328, z: 574, stop: -1 }, { x: 246, z: 574, stop: -1 },
];
const CUM: number[] = [0];
let TOTAL = 0;
for (let i = 0; i < WPS.length; i++) {
  const a = WPS[i], b = WPS[(i + 1) % WPS.length];
  TOTAL += Math.hypot(b.x - a.x, b.z - a.z);
  CUM.push(TOTAL);
}
const STOP_WP: number[] = [];
for (let i = 0; i < WPS.length; i++) if (WPS[i].stop >= 0) STOP_WP[WPS[i].stop] = i;

interface TourBus { s: number; speed: number; dwell: number; dwellStop: number; dwellElapsed: number; nextStop: number; talks: number; }
interface Ride { from: number; to: number; bus: TourBus | null; pending: boolean; guide: boolean; arrived: boolean; }
interface Shift { left: number; talks: number; talkedFor: number; }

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
function wheelGeo(x: number, z: number): THREE.BufferGeometry {
  return paint(new THREE.CylinderGeometry(0.55, 0.55, 0.35, 12).rotateZ(Math.PI / 2).translate(x, 0.55, z), 0x14161a);
}
function busGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(2.5, 1.5, 10.8, 0, 1.3, 0, 0xdfe6ec),                 // lower body
    box(2.55, 0.35, 10.85, 0, 1.0, 0, 0xffc93c),              // gold stripe
    box(2.5, 0.25, 10.2, 0, 2.2, 0, 0x22313c),                // open deck floor
    box(2.35, 0.9, 0.18, 0, 2.72, -4.3, 0x1f8a9e),            // seat backs
    box(2.35, 0.9, 0.18, 0, 2.72, -2.9, 0x1f8a9e),
    box(2.35, 0.9, 0.18, 0, 2.72, -1.5, 0x1f8a9e),
    box(2.35, 0.9, 0.18, 0, 2.72, -0.1, 0x1f8a9e),
    box(2.35, 0.9, 0.18, 0, 2.72, 1.3, 0x1f8a9e),
    box(2.35, 0.9, 0.18, 0, 2.72, 2.7, 0x1f8a9e),
    box(2.35, 0.9, 0.18, 0, 2.72, 4.1, 0x1f8a9e),
    box(2.3, 0.95, 0.12, 0, 2.7, 5.45, 0x0e2a36),             // windshield
    box(1.4, 0.55, 0.3, 0, 3.55, 5.35, 0x0c1620),             // destination sign
    box(1.3, 0.35, 0.34, 0, 3.55, 5.35, 0xffc93c),             // sign lamp strip
    box(0.15, 0.35, 0.1, -0.9, 1.15, 5.42, 0xfff6c8),         // headlights
    box(0.15, 0.35, 0.1, 0.9, 1.15, 5.42, 0xfff6c8),
    box(0.15, 0.3, 0.1, -0.9, 1.15, -5.42, 0xff4444),         // tail lights
    box(0.15, 0.3, 0.1, 0.9, 1.15, -5.42, 0xff4444),
    wheelGeo(-1.15, 3.6), wheelGeo(1.15, 3.6), wheelGeo(-1.15, -3.6), wheelGeo(1.15, -3.6),
  ];
  return mergeGeometries(parts, false)!;
}
function personGeometry(): THREE.BufferGeometry {
  return mergeGeometries([
    paint(new THREE.BoxGeometry(0.42, 0.8, 0.28).translate(0, 0.85, 0), 0x3a6ea8),
    paint(new THREE.BoxGeometry(0.34, 0.55, 0.26).translate(0, 0.3, 0), 0x2b2b30),
    paint(new THREE.SphereGeometry(0.19, 8, 6).translate(0, 1.48, 0), 0xe8b98a),
  ], false)!;
}
const SHIRTS = [0x36a2ff, 0xff4fd8, 0xffb020, 0x3fe07a, 0xe8e8e8, 0xff6a3d, 0x9b7bff, 0x2bd4c4];

export class TourBuses implements System {
  private group = new THREE.Group();
  private buses: TourBus[] = [];
  private busMesh: THREE.InstancedMesh;
  private pplMesh: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private menu: HTMLDivElement | null = null;
  private ride: Ride | null = null;
  private shift: Shift | null = null;
  private vendors: CharacterModel[] = [];
  private visible = false;
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).tourBuses = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    for (let i = 0; i < 3; i++) this.buses.push({ s: (TOTAL * i) / 3, speed: 0, dwell: 0, dwellStop: -1, dwellElapsed: 0, nextStop: 0, talks: 0 });
    for (const b of this.buses) {
      // first stop ahead of the starting arc position
      for (let k = 0; k < STOPS.length; k++) if (CUM[STOP_WP[k]] > b.s + 1) { b.nextStop = k; break; }
    }
    this.busMesh = new THREE.InstancedMesh(busGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.25 }), 3);
    this.busMesh.castShadow = true; this.busMesh.receiveShadow = true; this.busMesh.name = 'tour-buses';
    this.busMesh.setColorAt(0, this._c.set(0xffffff)); this.busMesh.setColorAt(1, this._c.set(0xffe0b0)); this.busMesh.setColorAt(2, this._c.set(0xbfe6ff));
    this.pplMesh = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.05 }), 30);
    this.pplMesh.castShadow = true; this.pplMesh.name = 'tour-passengers';
    for (let i = 0; i < 30; i++) this.pplMesh.setColorAt(i, this._c.set(SHIRTS[i % SHIRTS.length]));
    this.group.add(this.busMesh, this.pplMesh);
    this.buildKit();
    this.buildSigns();
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.visible || !!this.ride || !!this.shift, visible: this.visible,
      buses: this.buses.length, riders: this.ride ? 1 : 0, stops: STOPS.length,
      shift: this.shift ? { left: Math.ceil(this.shift.left), talks: this.shift.talks } : null,
      ride: this.ride ? { from: STOPS[this.ride.from].name, to: STOPS[this.ride.to].name, pending: this.ride.pending, guide: this.ride.guide } : null,
      nearestStop: +Math.min(...STOPS.map((s) => Math.hypot(p.x - s.sx, p.z - s.sz))).toFixed(1),
      positions: this.buses.map((b) => { const r = this.posAt(b.s); return [+r.x.toFixed(1), +r.z.toFixed(1)]; }),
    };
  }

  private posAt(s: number): { x: number; z: number; yaw: number } {
    const sm = ((s % TOTAL) + TOTAL) % TOTAL;
    let i = 0;
    while (i < WPS.length - 1 && CUM[i + 1] <= sm) i++;
    const a = WPS[i], b = WPS[(i + 1) % WPS.length];
    const segLen = Math.max(1e-6, CUM[i + 1] - CUM[i]);
    const f = THREE.MathUtils.clamp((sm - CUM[i]) / segLen, 0, 1);
    return { x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f, yaw: Math.atan2(b.x - a.x, b.z - a.z) };
  }

  private distToStop(b: TourBus): number {
    const target = CUM[STOP_WP[b.nextStop]];
    return target > b.s + 0.5 ? target - b.s : TOTAL - (b.s - target);
  }

  private buildKit() {
    const k = new DressKit(1024);
    for (const s of STOPS) {
      k.prism(s.sx, 0.18, s.sz, 0.09, 2.8, 0x2c333a, 6);
      k.box(s.sx, 2.45, s.sz, 2.8, 0.65, 0.14, 0x1f8a9e, 0, 1.3);
      k.box(s.sx, 0.18, s.sz, 1.9, 0.42, 0.55, 0x6a4630);
      if (s.name === 'PIER' || s.name === 'SUNSET SHORE') {
        for (const o of [-1.3, 1.3]) k.prism(s.sx + o, 0.18, s.sz, 0.09, 2.6, 0x2c333a, 6);
        k.box(s.sx, 2.85, s.sz, 3.2, 0.12, 1.8, 0x1f8a9e, 0, 1.0);
      }
    }
    // depot kiosk at (41, 11), just south of the z=0 road
    k.box(41, 0.18, 11, 3.2, 2.4, 2.6, 0xffc93c);
    k.box(41, 2.55, 11, 3.6, 0.18, 3.0, 0x1f8a9e, 0, 1.2);
    k.prism(39.3, 0.18, 10.2, 0.09, 2.6, 0x2c333a, 6); k.prism(42.7, 0.18, 10.2, 0.09, 2.6, 0x2c333a, 6);
    k.box(41, 0.18, 11, 2.6, 0.7, 0.14, 0x0c1620, 0, 0);
    // Depot dressing (S1396): teal counter trim, ticket stacks + brochure rack, warm lamps.
    k.box(41, 0.86, 9.55, 2.8, 0.06, 0.1, 0x1f8a9e, 0, 0.8);
    for (let i = 0; i < 3; i++) k.box(39.6 + i * 0.7, 0.88, 10.6, 0.45, 0.14, 0.32, i % 2 ? 0xf4f0e0 : 0xffc93c);
    k.box(41.8, 0.88, 10.6, 0.4, 0.3, 0.3, 0x1f8a9e);
    k.box(41.8, 1.18, 10.6, 0.36, 0.22, 0.28, 0xffc93c);
    for (const lx of [-1.7, 1.7]) k.box(41 + lx, 2.42, 9.6, 0.14, 0.14, 0.14, 0xffd98a, 0, 1.6);
    k.flush(this.group, 'tour-stops', sharedDressMaterial(), 800, true);
    const sign = this.boothSign(3.2, 0.6, 'TOUR DEPOT', 'GUIDE SHIFTS - FARE 5 DOLLARS', '#1f8a9e', '#ffc93c', '#ffc93c');
    sign.position.set(41, 2.0, 9.55); this.group.add(sign);
    this.addVendor(41.9, 0.18, 11.6, Math.PI, 0x1f8a9e, true);
  }

  private boothSign(w: number, h: number, title: string, sub: string, bg: string, fg: string, accent: string): THREE.Mesh {
    const tex = canvasTex(512, 128, (g) => {
      g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
      g.fillStyle = accent; g.fillRect(0, 0, 512, 10); g.fillRect(0, 118, 512, 10);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = fg; g.font = 'bold 44px Rajdhani, sans-serif'; g.fillText(title, 256, 50);
      g.fillStyle = '#f4f0e0'; g.font = 'bold 26px Rajdhani, sans-serif'; g.fillText(sub, 256, 94);
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mats.basic({ map: tex, side: THREE.DoubleSide }));
    m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }
  private addVendor(x: number, y: number, z: number, yaw: number, top: number, female: boolean) {
    let seed = 5150;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    const look = randomLook('casual', female, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
    look.top = top; look.jacket = null;
    m.applyLook(look);
    m.object.position.set(x, y, z); m.object.rotation.y = yaw;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.vendors.push(m);
  }
  private buildSigns() {
    const tex = canvasTex(1024, 640, (g) => {
      STOPS.forEach((s, i) => {
        const y = i * 128;
        g.fillStyle = '#0c2733'; g.fillRect(0, y, 1024, 128);
        g.fillStyle = '#ffc93c'; g.fillRect(0, y, 1024, 8); g.fillRect(0, y + 120, 1024, 8);
        g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillStyle = '#eafcff'; g.fillText(`TOUR  ${s.name}`, 32, y + 52);
        g.font = 'bold 34px Rajdhani, sans-serif'; g.fillStyle = '#ffc93c';
        g.fillText(`FARE $5  -  E TO RIDE`, 32, y + 98);
      });
    });
    // All 5 stop signs merged into ONE geometry (1 draw call), each plane
    // baked at its world position with its own UV strip offset.
    const parts: THREE.BufferGeometry[] = [];
    STOPS.forEach((s, i) => {
      const geo = new THREE.PlaneGeometry(3.4, 0.85);
      const uv = geo.attributes.uv as THREE.BufferAttribute;
      for (let j = 0; j < uv.count; j++) uv.setY(j, 1 - i / 5 - (geo.attributes.position.getY(j) > 0 ? 0.04 : 0.2));
      geo.translate(s.sx, 2.45, s.sz);
      parts.push(geo.toNonIndexed());
    });
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const signs = new THREE.Mesh(merged, mats.basic({ map: tex, side: THREE.DoubleSide }));
    signs.name = 'tour-signs';
    signs.matrixAutoUpdate = false; signs.updateMatrix();
    this.group.add(signs);
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    let near = !!this.ride || !!this.shift || !!this.menu;
    if (!near) for (const b of this.buses) { const r = this.posAt(b.s); if (Math.hypot(cam.x - r.x, cam.z - r.z) < 450) { near = true; break; } }
    if (near !== this.visible) { this.visible = near; this.group.visible = near; if (!near) this.hint.style.opacity = '0'; }
    if (!this.visible) return;
    if (Math.hypot(cam.x - 41, cam.z - 11) < 150) for (const v of this.vendors) v.update(dt);
    for (const b of this.buses) this.updateBus(b, dt);
    this.placeBuses();
    if (this.ride?.pending) {
      const from = STOPS[this.ride.from];
      if (Math.hypot(p.x - from.sx, p.z - from.sz) > 45) {
        this.ride = null;
        this.game.bus.emit('toast', { big: 'TICKET CANCELLED', small: 'You wandered away from the stop.' });
      }
    }
    this.updateGuide(dt);
    this.updateRide(dt);
    this.updateHint();
    if (this.game.input.pressed('KeyE') && !this.menu && (this.ride || this.shift || !(this.game as any).interact?.shownId)) this.onInteract(); // a prompt on screen comes first (E in the clothes shop started a tour)
  }

  private updateBus(b: TourBus, dt: number) {
    if (b.dwell > 0) {
      b.dwell -= dt; b.dwellElapsed += dt; b.speed = 0;
      if (b.dwell <= 0) { b.dwellStop = -1; b.dwellElapsed = 0; b.nextStop = (b.nextStop + 1) % STOPS.length; }
      return;
    }
    const dStop = this.distToStop(b);
    const targetS = CUM[STOP_WP[b.nextStop]];
    const wasAhead = targetS > b.s + 0.5;
    const cap = dStop < 40 ? Math.max(0, Math.sqrt(2 * 2.2 * Math.max(0, dStop))) : TOP;
    b.speed += THREE.MathUtils.clamp(cap - b.speed, -2.4 * dt, 1.6 * dt);
    b.s += b.speed * dt;
    if (wasAhead && b.s >= targetS) {
      b.s = targetS;
      b.dwell = DWELL; b.dwellElapsed = 0; b.dwellStop = b.nextStop; b.speed = 0;
      this.onDwell(b, b.dwellStop);
    }
  }

  private onDwell(b: TourBus, stopIdx: number) {
    if (this.shift && this.ride?.bus === b && this.ride.guide) {
      this.shift.talkedFor = -1; // talk window opens; E within 10 s
      return;
    }
    if (this.ride?.pending && this.ride.from === stopIdx) {
      this.ride.bus = b; this.ride.pending = false;
      this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STOPS[this.ride.from].name} -> ${STOPS[this.ride.to].name}` });
      return;
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - STOPS[stopIdx].sx, p.z - STOPS[stopIdx].sz) < 90) {
      this.game.bus.emit('toast', { big: `TOUR STOP - ${STOPS[stopIdx].name}`, small: STOPS[stopIdx].lines[b.talks++ % STOPS[stopIdx].lines.length] });
    }
  }

  private placeBuses() {
    const t = this.game.gfx.timeOfDay;
    const cam = this.game.gfx.camera.position;
    const far: boolean[] = [];
    for (let i = 0; i < this.buses.length; i++) {
      const r = this.posAt(this.buses[i].s);
      const isFar = Math.hypot(cam.x - r.x, cam.z - r.z) > 350;
      far.push(isFar);
      if (isFar) this._m.makeScale(0, 0, 0);
      else { this._e.set(0, r.yaw, 0); this._q.setFromEuler(this._e); this._m.compose(this._p.set(r.x, 0, r.z), this._q, this._s); }
      this.busMesh.setMatrixAt(i, this._m);
    }
    this.busMesh.instanceMatrix.needsUpdate = true;
    // seated passengers ride along in local deck positions
    let idx = 0;
    const rows = [-4.1, -2.7, -1.3, 0.1, 1.5, 2.9, 4.3];
    for (let bi = 0; bi < this.buses.length; bi++) {
      const r = this.posAt(this.buses[bi].s);
      const moving = this.buses[bi].speed > 0.5;
      for (let j = 0; j < 10; j++) {
        if (far[bi]) { this._m.makeScale(0, 0, 0); }
        else {
          const lx = j % 2 ? 0.75 : -0.75;
          const lz = rows[Math.floor(j / 2)] + (moving ? Math.sin(t * 2.4 + j * 1.3) * 0.03 : 0);
          const wx = r.x + Math.sin(r.yaw) * lz + Math.cos(r.yaw) * lx;
          const wz = r.z + Math.cos(r.yaw) * lz - Math.sin(r.yaw) * lx;
          this._e.set(0, r.yaw, 0); this._q.setFromEuler(this._e);
          this._m.compose(this._p.set(wx, 2.35, wz), this._q, this._s);
        }
        this.pplMesh.setMatrixAt(idx++, this._m);
      }
    }
    this.pplMesh.instanceMatrix.needsUpdate = true;
  }

  private updateGuide(dt: number) {
    const sh = this.shift; if (!sh) return;
    sh.left -= dt;
    const b = this.ride?.bus;
    if (b && b.dwellStop >= 0 && sh.talkedFor !== b.dwellStop) {
      if (b.dwellElapsed <= TALK_WINDOW) return; // window still open
      this.endShift(false, 'MISSED A TALK');
      return;
    }
    if (sh.left <= 0) this.endShift(sh.talks >= 6, 'TIME UP');
  }

  private updateRide(dt: number) {
    void dt;
    const r = this.ride; if (!r || !r.bus || r.pending) return;
    const b = r.bus;
    const pos = this.posAt(b.s);
    this.game.player.teleport(this._p.set(pos.x, 0.9, pos.z));
    this.game.player.facing = pos.yaw;
    if (!r.guide && b.dwellStop === r.to && !r.arrived) {
      r.arrived = true;
      this.game.bus.emit('toast', { big: 'ARRIVED', small: STOPS[r.to].name });
    }
    if (!r.guide && b.dwellStop === r.to && b.dwell <= 1.2) this.alight();
  }

  private alight() {
    const r = this.ride; if (!r) return;
    const stop = r.guide ? (r.bus?.dwellStop ?? r.to) : r.to;
    this.ride = null;
    this.game.player.frozen = false;
    this.game.player.teleport(new THREE.Vector3(STOPS[stop].sx, 0.2, STOPS[stop].sz));
    if (!r.guide) this.game.bus.emit('toast', { big: 'ALIGHTED', small: STOPS[stop].name });
  }

  private endShift(ok: boolean, why: string) {
    const sh = this.shift; if (!sh) return;
    this.shift = null;
    const guideStop = this.ride?.bus?.dwellStop ?? -1;
    const wasGuide = !!this.ride?.guide;
    this.ride = null;
    this.game.player.frozen = false;
    if (wasGuide && guideStop >= 0) this.game.player.teleport(new THREE.Vector3(STOPS[guideStop].sx, 0.2, STOPS[guideStop].sz));
    if (ok && sh.talks >= 6) {
      const pay = 200 + sh.talks * 25;
      this.game.bus.emit('cash', { amount: pay, reason: 'tour guide shift' });
      this.game.bus.emit('toast', { big: 'GUIDE SHIFT COMPLETE', small: `All 6 talks given - +${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'GUIDE SHIFT FAILED', small: `${why} - ${sh.talks}/6 talks given. No pay.` });
    }
    if (wasGuide) { const b = this.buses[0]; if (b.dwellStop >= 0) b.nextStop = (b.dwellStop + 1) % STOPS.length; b.dwellStop = -1; b.dwell = 0; }
  }

  stop() {
    if (this.menu) { this.menu.remove(); this.menu = null; }
    if (this.shift) {
      this.endShift(false, 'STOPPED');
    } else if (this.ride) {
      const r = this.ride;
      this.ride = null;
      this.game.player.frozen = false;
      if (r.bus && r.bus.dwellStop >= 0) this.game.player.teleport(new THREE.Vector3(STOPS[r.bus.dwellStop].sx, 0.2, STOPS[r.bus.dwellStop].sz));
    }
    this.visible = false; this.group.visible = false;
    this.hint.textContent = ''; this.hint.style.opacity = '0';
  }

  private startGuide() {
    const b = this.buses[0];
    b.s = CUM[STOP_WP[0]] - 30; b.speed = 0; b.dwell = 0; b.dwellStop = -1; b.dwellElapsed = 0; b.nextStop = 0;
    this.shift = { left: SHIFT_LEN, talks: 1, talkedFor: -1 }; // depot talk counts
    this.ride = { from: 4, to: 4, bus: b, pending: false, guide: true, arrived: false };
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'GUIDE SHIFT STARTED', small: 'Depot talk counted (1/6). Press E in the first 10 s of every stop dwell.' });
  }

  private updateHint() {
    const p = this.game.player.position;
    let text = '';
    const gb = this.ride?.bus;
    if (this.shift) text = `GUIDE SHIFT - ${Math.ceil(this.shift.left)}s - ${this.shift.talks}/6 TALKS` + (gb && gb.dwellStop >= 0 && this.shift.talkedFor !== gb.dwellStop && gb.dwellElapsed <= TALK_WINDOW ? ' - E TO GIVE THE TALK!' : '');
    else if (this.ride) text = this.ride.pending ? `TICKET KEPT - NEXT TOUR AT ${STOPS[this.ride.from].name}` : `TOUR - ${STOPS[this.ride.from].name} -> ${STOPS[this.ride.to].name} - E TO ALIGHT AT A STOP`;
    else if (!this.game.player.vehicle) {
      if (Math.hypot(p.x - 41, p.z - 11) < 3.5) text = 'E - Start a guide shift (5 min, 6 talks)';
      else {
        for (let i = 0; i < STOPS.length; i++) {
          const dwelling = this.buses.some((b) => b.dwellStop === i);
          if (Math.hypot(p.x - STOPS[i].sx, p.z - STOPS[i].sz) < 13 || (dwelling && Math.hypot(p.x - STOPS[i].lx, p.z - STOPS[i].lz) < 12)) {
            text = dwelling ? `E - Board the tour (${FARE} dollars)` : `E - Book a tour (${FARE} dollars, 5 stops)`;
            break;
          }
        }
      }
    }
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private onInteract() {
    const p = this.game.player.position;
    if (this.shift) {
      const b = this.ride?.bus;
      if (b && b.dwellStop >= 0 && b.dwellElapsed <= TALK_WINDOW && this.shift.talkedFor !== b.dwellStop) {
        this.shift.talkedFor = b.dwellStop;
        this.shift.talks++;
        this.game.bus.emit('toast', { big: `GUIDE TALK - ${STOPS[b.dwellStop].name}`, small: STOPS[b.dwellStop].lines[this.shift.talks % STOPS[b.dwellStop].lines.length] });
        if (this.shift.talks >= 6) this.endShift(true, '');
      }
      return;
    }
    if (this.ride) {
      if (this.ride.bus && this.ride.bus.dwellStop >= 0) this.alight();
      return;
    }
    if (this.game.player.vehicle) return;
    if (Math.hypot(p.x - 41, p.z - 11) < 3.5) { this.startGuide(); return; }
    for (let i = 0; i < STOPS.length; i++) {
      const dwelling = this.buses.some((b) => b.dwellStop === i);
      if (Math.hypot(p.x - STOPS[i].sx, p.z - STOPS[i].sz) < 13 || (dwelling && Math.hypot(p.x - STOPS[i].lx, p.z - STOPS[i].lz) < 12)) {
        this.openMenu(i); return;
      }
    }
  }

  private openMenu(from: number) {
    if (this.game.player.cash < FARE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `Tour fare is ${FARE} dollars. You have ${Math.floor(this.game.player.cash)}.` });
      return;
    }
    const menu = document.createElement('div');
    menu.style.cssText = 'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);background:rgba(12,24,34,.95);border:2px solid #ffc93c;border-radius:10px;padding:14px;z-index:60;font-family:Rajdhani,sans-serif;color:#fff6d8;min-width:280px';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;letter-spacing:2px;font-size:19px;margin-bottom:10px';
    title.textContent = `TOUR - FROM ${STOPS[from].name} (${FARE} dollars)`;
    menu.appendChild(title);
    STOPS.forEach((s, i) => {
      if (i === from) return;
      const btn = document.createElement('button');
      btn.textContent = `Ride to ${s.name}`;
      btn.style.cssText = 'display:block;width:100%;margin:5px 0;padding:8px;background:#123b46;color:#fff6d8;border:1px solid #ffc93c;border-radius:6px;cursor:pointer;font-family:inherit;font-size:16px;font-weight:700;letter-spacing:1px';
      btn.onclick = () => {
        this.menu = null; menu.remove();
        this.game.bus.emit('cash', { amount: -FARE, reason: 'tour fare' });
        let dwelling: TourBus | null = null;
        for (const b of this.buses) if (b.dwellStop === from) dwelling = b;
        this.ride = { from, to: i, bus: dwelling, pending: !dwelling, guide: false, arrived: false };
        if (dwelling) {
          this.game.player.frozen = true;
          this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `${STOPS[from].name} -> ${STOPS[i].name}` });
        } else this.game.bus.emit('toast', { big: 'TICKET KEPT', small: `Next tour boards you at ${STOPS[from].name}.` });
      };
      menu.appendChild(btn);
    });
    const cancel = document.createElement('button');
    cancel.textContent = 'Cancel';
    cancel.style.cssText = 'display:block;width:100%;margin:8px 0 0;padding:6px;background:transparent;color:#9fb4c2;border:1px solid #446;border-radius:6px;cursor:pointer;font-family:inherit';
    cancel.onclick = () => { this.menu = null; menu.remove(); };
    menu.appendChild(cancel);
    (document.getElementById('ui') ?? document.body).appendChild(menu);
    this.menu = menu;
  }
}
