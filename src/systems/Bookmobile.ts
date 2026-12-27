/**
 * S338 / S1860 — The Bayline Bookmobile fleet. Four `van` bookmobiles (the
 * closest VEHICLE_SPECS kind; painted library teal) loop short grid circuits
 * with a folding canopy + book-ladder prop and serve 10 signed book stops with
 * a queue of 4 borrowers each. Press E at a stop for a 5-dollar borrow (DOM
 * menu: sci-fi / history / kids, +10 HP, one-per-day job hint blip). At the
 * depot kiosk (-41, 11.8) start a 5-minute shift of 6 stops in ANY order: each
 * queue wants one genre and goes stale after 45 s — serving the wanted genre
 * pays double, a stale queue pays half, so route to the hottest queue.
 * Serving is a genre pick, then a 2 s hold. 08:00-20:00 only. Perf: stops +
 * depot in one DressKit flush, queue peds in one InstancedMesh, vans reuse
 * vehicle draws, canopy+ladder merged per van.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { canvasTex } from '../world/Materials';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const OPEN = 8, CLOSE = 20;
const SHIFT_SECS = 300, SHIFT_STOPS = 6, HOLD_SECS = 2, STALE_SECS = 45;
const DEPOT = { x: -41, z: 11.8 };
const VAN_KIND = 'van' in VEHICLE_SPECS ? 'van' : 'delivery';
const VAN_COLORS = [0x1f7a8c, 0x2f9e7a, 0x3a6fd8, 0xc26a2e];
const BOOKS = [
  { id: 'sci-fi', name: 'SCI-FI', title: 'The Last Tide Engine', heal: 10, color: 0x3ac8e0 },
  { id: 'history', name: 'HISTORY', title: 'Havoc Bay: From Quay to Skyline', heal: 10, color: 0xf0c040 },
  { id: 'kids', name: 'KIDS', title: 'Pip and the Pier Parade', heal: 10, color: 0xff6a9a },
];
const JOB_SITES = [{ x: 41, z: -41 }, { x: 164, z: 41 }, { x: -287, z: 41 }, { x: 205, z: 369 }, { x: -41, z: 41 }, { x: 451, z: 123 }];

interface Stop { name: string; x: number; z: number; road: 'x' | 'z'; line: number; }
interface Van { v: any; driver: any; route: number[]; leg: number; dwell: number; respawnT: number; canopy: THREE.Mesh | null; }
interface Queuer { stop: number; slot: number; phase: number; bob: number; }
interface ShiftStop { stop: number; wanted: number; base: number; born: number; served: boolean; regular: number; hasFriend: boolean; friendName: string; }
interface RegularState { loyalty: number; wrong: number; awayUntil: number; tips: number; }
const REGULARS: { name: string; fav: number; female: boolean }[] = [
  { name: 'Mara', fav: 0, female: true }, { name: 'Doss', fav: 0, female: false }, { name: 'Pippa', fav: 0, female: true },
  { name: 'Theo', fav: 0, female: false }, { name: 'Greta', fav: 1, female: true }, { name: 'Hank', fav: 1, female: false },
  { name: 'Iris', fav: 1, female: true }, { name: 'Barney', fav: 1, female: false }, { name: 'Lulu', fav: 2, female: true },
  { name: 'Sam', fav: 2, female: false }, { name: 'Nia', fav: 2, female: true }, { name: 'Ollie', fav: 2, female: false },
];
const FRIEND_NAMES = ['Wren', 'Juno', 'Kite', 'Ada', 'Rook', 'Mina', 'Bram', 'Sable'];
interface Shift { list: ShiftStop[]; deadline: number; earned: number; pending: { entry: ShiftStop; genre: number } | null; }

const STOPS: Stop[] = [
  { name: 'SCHOOL GATE', x: -6.4, z: 106, road: 'z', line: 0 },
  { name: 'CENTRAL PARK', x: -32, z: 6.4, road: 'x', line: 0 },
  { name: 'PIER', x: 262, z: 498.4, road: 'x', line: 492 },
  { name: 'MARKET', x: -262, z: 6.4, road: 'x', line: 0 },
  { name: 'SENIOR CENTRE', x: -214, z: -75.6, road: 'x', line: -82 },
  { name: 'NEON STRIP', x: 157.6, z: 50, road: 'z', line: 164 },
  { name: 'CROWN HEIGHTS', x: -88.4, z: -40, road: 'z', line: -82 },
  { name: 'SUNSET SHORE', x: 60, z: 334.4, road: 'x', line: 328 },
  { name: 'PALM FLATS', x: 403.6, z: 50, road: 'z', line: 410 },
  { name: 'DOCKS', x: -334.4, z: 50, road: 'z', line: -328 },
];
// Closed waypoint loops (road centres, right-hand lane offset applied at spawn).
const LOOPS: number[][] = [
  [0, 82, 164, 246, -82, -164, -246, -82],
  [328, 410, 164, 82, -82, -164, -246, -328],
  [246, 328, 328, 410, 164, 82, -82, -164],
  [-246, -164, -82, 0, 82, 164, 246, 328],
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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(0.36, 0.85, 0.24, 0, 0.43, 0, 0x3a4a5c),
    box(0.44, 0.6, 0.3, 0, 1.14, 0, 0xd8a038),
    box(0.46, 0.1, 0.32, 0, 1.18, 0, 0xff6a5a),
    box(0.26, 0.26, 0.26, 0, 1.58, 0, 0xe8b98a),
    box(0.3, 0.06, 0.3, 0, 1.74, 0.02, 0x2c3440),
  ];
  return mergeGeometries(parts, false)!;
}
/** Canopy + book ladder + shelf, merged, local +Z forward on the van roof. */
function canopyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [
    box(2.6, 0.08, 3.4, 0, 3.15, 0.4, 0xffd23f),
    box(0.08, 1.3, 0.08, -1.2, 2.5, -1.2, 0x2c333a),
    box(0.08, 1.3, 0.08, 1.2, 2.5, -1.2, 0x2c333a),
    box(0.08, 1.3, 0.08, -1.2, 2.5, 2.0, 0x2c333a),
    box(0.08, 1.3, 0.08, 1.2, 2.5, 2.0, 0x2c333a),
    box(1.9, 1.5, 0.3, -1.05, 1.15, 0.4, 0x8a5a2e),
    box(0.12, 1.2, 0.06, -1.7, 1.15, 0.4, 0x6a4423),
    box(0.14, 0.5, 0.12, -1.35, 1.0, 0.4, 0xd84a3a),
    box(0.14, 0.5, 0.12, -1.15, 1.35, 0.4, 0x3a9ad8),
    box(0.14, 0.5, 0.12, -0.95, 1.0, 0.4, 0xf0c040),
    box(2.2, 0.06, 0.2, 0, 2.95, 0.4, 0x1f7a8c),
  ];
  return mergeGeometries(parts, false)!;
}

export class Bookmobiles implements System {
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  static anchor = { x: DEPOT.x, z: DEPOT.z, r: 140 };
  private group = new THREE.Group();
  private vans: Van[] = [];
  private queuers: Queuer[] = [];
  private queueMesh!: THREE.InstancedMesh;
  private queuerModels: CharacterModel[] = [];
  private vendors: CharacterModel[] = [];
  private shift: Shift | null = null;
  private menu: HTMLDivElement | null = null;
  private hint: HTMLDivElement;
  private lastHint = '';
  private rings: InstHandle[] = [];
  private orbs: InstHandle[] = [];
  private blips: { x: number; z: number; color: string; size: number }[] = [];
  private shiftByStop: (ShiftStop | null)[] = new Array(STOPS.length).fill(null);
  private disposed = false;
  private visible = false;
  private spawned = false;
  private borrowed = 0;
  private hintDay = -1;
  private hintUntil = 0;
  private hintSite = JOB_SITES[0];
  private prevTod = 0;
  private regulars: RegularState[] = [];
  private friendForNextShift = '';
  private friendModel: CharacterModel | null = null;
  private leaver: CharacterModel | null = null;
  private leaverT = 0; private leaverX = 0; private leaverZ = 0; private leaverDx = 1; private leaverDz = 0;
  private canopyMat: THREE.MeshStandardMaterial | null = null;
  private canopyGeo: THREE.BufferGeometry | null = null;
  // G2 shelf balance: lean/pitch of the player's van canopy, checked at 10 Hz.
  private lean = 0; private leanV = 0; private pitch = 0; private pitchV = 0;
  private prevSpeed = 0; private shelfAcc = 0; private shelfVan: Van | null = null;
  private spillCooldown = 0; private spilled = 0; private smoothTime = 0; private driveTime = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).bookmobiles = this;
    this.loadRegulars();
    this.prevTod = game.gfx.timeOfDay;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#b8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center;white-space:pre-line';
    try { game.hud.region('bc').appendChild(this.hint); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hint); }
    this.buildStops();
    this.buildQueue();
    game.gfx.scene.add(this.group);
    for (let i = 0; i < STOPS.length; i++) {
      this.rings.push(inst.add('ring', { x: STOPS[i].x, y: 0.06, z: STOPS[i].z, scale: 4.5, color: 0xffd23f, owner: this.group, visible: false }));
      this.orbs.push(inst.add('orb', { x: STOPS[i].x, y: 3.1, z: STOPS[i].z, scale: 0.35, color: 0xffd23f, owner: this.group, visible: false }));
      this.blips.push({ x: STOPS[i].x, z: STOPS[i].z, color: '#ffd23f', size: 10 });
    }
  }

  busy(): boolean { return !!this.shift; }

  debug() {
    const served = this.shift?.list.filter((e) => e.served).length ?? 0;
    return {
      active: this.open() && (this.vans.some((v) => v.v && !v.v.destroyed) || !!this.shift),
      visible: this.visible,
      vans: this.vans.filter((v) => v.v && !v.v.destroyed && this.game.vehicles.includes(v.v)).length,
      borrowed: this.borrowed,
      regulars: { loyal: this.regulars.filter((r) => r.loyalty > 0).length, away: this.regulars.filter((r, i) => !this.availableRegular(i)).length, tips: this.regulars.reduce((a, r) => a + r.tips, 0) },
      stops: STOPS.length,
      shift: this.shift ? { served, of: this.shift.list.length, earned: this.shift.earned, left: Math.max(0, Math.ceil(this.shift.deadline - this.game.time)) } : null,
      hint: this.game.time < this.hintUntil ? { x: this.hintSite.x, z: this.hintSite.z } : null,
      shelves: { lean: +this.lean.toFixed(2), pitch: +this.pitch.toFixed(2), spilled: this.spilled, smooth: Math.round(this.smoothTime), driving: !!this.shelfVan },
    };
  }

  dispose() {
    this.folk?.dispose();
    this.disposed = true;
    if (this.menu) { this.menu.remove(); this.menu = null; }
    this.hint?.remove();
    for (const v of this.vans) if (v.v && !v.v.destroyed && this.game.player.vehicle !== v.v) { try { this.game.removeVehicle(v.v); } catch { /* already gone */ } }
    this.vans.length = 0;
    for (const h of this.rings) h.remove();
    for (const h of this.orbs) h.remove();
    this.rings.length = 0; this.orbs.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.canopyGeo) this.canopyGeo.dispose();
    if (this.canopyMat) this.canopyMat.dispose();
    this.canopyGeo = null; this.canopyMat = null;
    this.shift = null; this.leaverT = 0;
    if (this.friendModel) this.friendModel.object.visible = false;
    if (this.leaver) this.leaver.object.visible = false;
    delete (this.game as any).bookmobiles;
  }

  private loadRegulars() {
    this.regulars = REGULARS.map(() => ({ loyalty: 0, wrong: 0, awayUntil: 0, tips: 0 }));
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-bookmobile-regulars') ?? '[]');
      if (Array.isArray(s)) s.forEach((r: any, i: number) => {
        if (this.regulars[i] && r && typeof r === 'object') {
          this.regulars[i].loyalty = Math.max(0, Math.min(1, Number(r.loyalty) || 0));
          this.regulars[i].wrong = Math.max(0, Math.min(1, Number(r.wrong) || 0));
          this.regulars[i].awayUntil = Math.max(0, Number(r.awayUntil) || 0);
          this.regulars[i].tips = Math.max(0, Number(r.tips) || 0);
        }
      });
    } catch { /* first run */ }
  }
  private saveRegulars() { try { localStorage.setItem('havocbay-bookmobile-regulars', JSON.stringify(this.regulars)); } catch { /* private mode */ } }
  private availableRegular(i: number): boolean { return Date.now() >= this.regulars[i].awayUntil; }
  private makePerson(female: boolean, seedStart: number): CharacterModel {
    let seed = seedStart;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    const look = randomLook('casual', female, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
    look.top = 0xd84a3a; look.jacket = null;
    m.applyLook(look);
    m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }
  private open(): boolean { const t = this.game.gfx.timeOfDay; return t >= OPEN && t < CLOSE; }
  private dusk(): boolean { const t = this.game.gfx.timeOfDay; return t >= 17.5; }
  private ground(x: number, z: number): number {
    try { const y = (this.game.city as any).heightAt?.(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private boothSign(w: number, h: number, title: string, sub: string, bg: string, fg: string, accent: string): THREE.Mesh {
    const tex = canvasTex(512, 128, (g) => {
      g.fillStyle = bg; g.fillRect(0, 0, 512, 128);
      g.fillStyle = accent; g.fillRect(0, 0, 512, 10); g.fillRect(0, 118, 512, 10);
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = fg; g.font = 'bold 44px Rajdhani, sans-serif'; g.fillText(title, 256, 50);
      g.fillStyle = '#f4f0e0'; g.font = 'bold 28px Rajdhani, sans-serif'; g.fillText(sub, 256, 94);
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mats.basic({ map: tex, side: THREE.DoubleSide }));
    m.matrixAutoUpdate = false; m.updateMatrix();
    return m;
  }
  private addVendor(x: number, y: number, z: number, yaw: number, top: number, female: boolean) {
    let seed = 4241;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    const look = randomLook('casual', female, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
    look.top = top; look.jacket = null;
    m.applyLook(look);
    m.object.position.set(x, y, z); m.object.rotation.y = yaw;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.vendors.push(m);
  }
  private buildStops() {
    const k = new DressKit(256);
    for (const s of STOPS) {
      const horiz = s.road === 'x';
      const off = horiz ? 11.5 : -11.5;
      const px = horiz ? s.x : s.line + off;
      const pz = horiz ? s.line + off : s.z;
      const yaw = horiz ? 0 : Math.PI / 2;
      k.prism(px, 0.2, pz, 0.09, 2.6, 0x2c333a, 6);
      k.box(px, 2.0, pz, 3.4, 0.7, 0.14, 0x1f7a8c, yaw, this.dusk() ? 1 : 0);
      k.box(px, 2.35, pz, 3.6, 0.12, 0.2, 0xffd23f, yaw);
      k.box(px, 1.55, pz, 2.6, 0.45, 0.1, 0xf0e8d0, yaw);
      k.box(px, 0.1, pz, 4.2, 0.08, 2.2, 0xd8d0b8, yaw);
      k.prism(px + (horiz ? 0 : -1.6), 0.2, pz + (horiz ? -1.6 : 0), 0.05, 1.2, 0x8a9098, 6);
    }
    k.box(DEPOT.x, 0.2, DEPOT.z, 4.4, 1.05, 1.6, 0x1f7a8c, 0, 0.15);
    k.box(DEPOT.x, 0.2, DEPOT.z, 5.2, 0.16, 2.4, 0xffd23f, 0, 0.9);
    for (const ox of [-2.3, 2.3]) for (const oz of [-1, 1]) k.prism(DEPOT.x + ox, 0.2, DEPOT.z + oz, 0.08, 2.6, 0x2c333a, 6);
    k.box(DEPOT.x, 2.0, DEPOT.z - 1.1, 4.6, 0.6, 0.1, 0x123d46, 0, 1.4);
    k.box(DEPOT.x, 2.0, DEPOT.z - 1.1, 4.6, 0.5, 0.04, 0xffd23f, 0, 0);
    // Depot dressing (S1396): two-tone counter trim, book stacks, warm lamps.
    k.box(DEPOT.x, 1.22, DEPOT.z - 0.72, 4.4, 0.05, 0.06, 0xffd23f, 0, 0.8);
    k.box(DEPOT.x - 1.5, 1.25, DEPOT.z - 0.35, 0.4, 0.2, 0.3, 0xd84a3a);
    k.box(DEPOT.x - 1.5, 1.45, DEPOT.z - 0.35, 0.34, 0.18, 0.28, 0x3a9ad8);
    k.box(DEPOT.x - 0.6, 1.25, DEPOT.z - 0.35, 0.4, 0.2, 0.3, 0xf0c040);
    k.box(DEPOT.x + 0.5, 1.25, DEPOT.z + 0.3, 0.4, 0.2, 0.3, 0x2f9e7a);
    k.box(DEPOT.x + 1.4, 1.25, DEPOT.z + 0.3, 0.4, 0.2, 0.3, 0x8a5a2e);
    k.box(DEPOT.x + 1.4, 1.45, DEPOT.z + 0.3, 0.34, 0.18, 0.28, 0xe8e0d0);
    for (const lx of [-2.3, 2.3]) k.box(DEPOT.x + lx, 2.42, DEPOT.z - 1.05, 0.14, 0.14, 0.14, 0xffd98a, 0, 1.6);
    k.flush(this.group, 'bookmobile-stops', sharedDressMaterial(), 650, false);
    const sign = this.boothSign(4.4, 0.55, 'BOOKMOBILE DEPOT', 'BORROW A BOOK - 5 DOLLARS', '#123d46', '#ffd23f', '#1f7a8c');
    sign.position.set(DEPOT.x, 2.0, DEPOT.z - 1.17); this.group.add(sign);
    this.addVendor(DEPOT.x + 0.9, 0.2, DEPOT.z + 0.55, Math.PI, 0x1f7a8c, true);
  }

  private buildQueue() {
    for (let s = 0; s < STOPS.length; s++) for (let slot = 0; slot < 4; slot++) {
      this.queuers.push({ stop: s, slot, phase: s * 1.7 + slot * 1.31, bob: Math.random() });
    }
    this.queueMesh = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), this.queuers.length);
    this.queueMesh.name = 'bookmobile-queue';
    this.queueMesh.frustumCulled = false;
    this.queueMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.queueMesh);
    this.folk = dressPeople(this.queueMesh, 'casual', { trial: true, owner: this.group });
    for (let i = 0; i < 12; i++) {
      let seed = (i + 1) * 7919;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      const look = randomLook('casual', i % 2 === 1, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
      look.top = 0xd8a038; look.jacket = null;
      m.applyLook(look);
      m.object.visible = false;
      this.group.add(m.object);
      this.queuerModels.push(m);
    }
    this.friendModel = this.makePerson(true, 5551);
    this.leaver = this.makePerson(false, 7777);
  }

  private spawnAll() {
    this.vans.length = 0; // runs at every reopening (the showreel changes the hour each shot): without this the fleet grew by 4 vans a time
    for (let i = 0; i < LOOPS.length; i++) {
      this.vans.push({ v: null, driver: null, route: LOOPS[i], leg: i, dwell: 0, respawnT: i * 0.2, canopy: null });
    }
    this.spawned = true;
  }

  private waypoint(van: Van, idx: number): THREE.Vector3 {
    const lines = van.route;
    const a = lines[idx % lines.length], b = lines[(idx + 1) % lines.length];
    const horiz = Math.abs(a) < 1000 && a % 82 === 0 && b % 82 === 0 && Math.abs(b - a) > 0 && (van.route.includes(0) || true);
    // Routes mix x-lines and z-lines by position in loop: alternate axis per leg.
    const isX = idx % 2 === 0;
    return isX ? new THREE.Vector3(b, 0, a + 2.2) : new THREE.Vector3(a - 2.2, 0, b);
  }

  private respawnVan(van: Van, i: number) {
    const wp = this.waypoint(van, van.leg);
    let v: any = null;
    try { v = this.game.spawnVehicle(VAN_KIND, new THREE.Vector3(wp.x, 0.9, wp.z), Math.atan2(wp.z, wp.x) * 0 + (van.leg % 2 === 0 ? Math.PI / 2 : 0), VAN_COLORS[i % VAN_COLORS.length]); }
    catch { try { v = this.game.spawnVehicle('van', new THREE.Vector3(wp.x, 0.9, wp.z), 0); } catch { return; } }
    if (!v) return;
    van.v = v; van.respawnT = 0;
    // One merged geometry and one shared (unique, dusk-animated) material
    // for every van - respawns reuse them instead of rebuilding per van.
    if (!this.canopyGeo) this.canopyGeo = canopyGeometry();
    if (!this.canopyMat) this.canopyMat = mats.unique({ vertexColors: true, roughness: 0.7, emissive: 0xffd23f, emissiveIntensity: this.dusk() ? 0.35 : 0 });
    const canopy = new THREE.Mesh(this.canopyGeo, this.canopyMat);
    canopy.position.set(0, 0, 0);
    v.mesh.add(canopy);
    van.canopy = canopy;
    try {
      van.driver = this.game.traffic.adopt(v, 0);
      van.driver.civilian = false; van.driver.cruise = 7; van.driver.obeySignals = true; van.driver.hold = false;
      van.driver.goal = this.waypoint(van, van.leg + 1);
    } catch { van.driver = null; }
  }

  private updateVans(dt: number) {
    for (let i = 0; i < this.vans.length; i++) {
      const van = this.vans[i];
      if (van.respawnT > 0) { van.respawnT -= dt; if (van.respawnT <= 0) this.respawnVan(van, i); continue; }
      const v = van.v;
      if (!v || v.destroyed || !this.game.vehicles.includes(v)) {
        if (v && this.game.vehicles.includes(v)) this.game.removeVehicle(v);
        van.v = null; van.driver = null; van.canopy = null; van.respawnT = 8;
        continue;
      }
      if (this.game.player.vehicle === v) continue;
      if (!van.driver || v.driver !== 'ai') {
        try {
          van.driver = this.game.traffic.adopt(v, 0);
          van.driver.civilian = false; van.driver.cruise = 7; van.driver.obeySignals = true;
          van.driver.goal = this.waypoint(van, van.leg + 1);
        } catch { continue; }
      }
      const wp = this.waypoint(van, van.leg + 1);
      if (Math.hypot(v.position.x - wp.x, v.position.z - wp.z) < 10) {
        van.leg++;
        van.driver.goal = this.waypoint(van, van.leg + 1);
        van.dwell = 2 + (i % 3);
      }
      if (van.canopy) {
        const cam = this.game.gfx.camera.position;
        van.canopy.visible = Math.hypot(cam.x - v.position.x, cam.z - v.position.z) <= 350;
      }
    }
    if (this.canopyMat) this.canopyMat.emissiveIntensity = this.dusk() ? 0.35 : 0;
  }

  private updateQueue(t: number, dt: number) {
    const cam = this.game.gfx.camera.position;
    for (let i = 0; i < this.queuers.length; i++) {
      const q = this.queuers[i], s = STOPS[q.stop];
      const horiz = s.road === 'x';
      const off = horiz ? 11.5 : -11.5;
      const bx = horiz ? s.x : s.line + off, bz = horiz ? s.line + off : s.z;
      // Stale shift queues shuffle impatiently forward and bob faster.
      const imp = this.shiftByStop[q.stop] && !this.shiftByStop[q.stop]!.served && this.stale(this.shiftByStop[q.stop]!, t) ? 1 : 0;
      const along = (q.slot - 1.5) * 1.1 - imp * 0.3;
      const x = horiz ? bx + along : bx + Math.sin(t * 0.4 + q.phase) * 0.15;
      const z = horiz ? bz + Math.sin(t * 0.4 + q.phase) * 0.15 : bz + along;
      const model = this.queuerModels[i];
      if (model) {
        model.object.position.set(x, this.ground(x, z) + 0.18, z);
        model.object.rotation.y = horiz ? 0 : Math.PI / 2;
        if ((cam.x - x) ** 2 + (cam.z - z) ** 2 < 14400) { model.locomote(0); model.update(dt); }
        this._m.makeScale(0, 0, 0);
        this.queueMesh.setMatrixAt(i, this._m);
        continue;
      }
      const sway = Math.sin(t * (imp ? 4.5 : 1.6) + q.phase) * 0.03;
      this._e.set(0, horiz ? 0 : Math.PI / 2, sway); this._q.setFromEuler(this._e);
      this._m.compose(this._p.set(x, this.ground(x, z) + 0.18 + Math.abs(Math.sin(t * (imp ? 5 : 2) + q.phase)) * 0.04, z), this._q, this._s);
      this.queueMesh.setMatrixAt(i, this._m);
    }
    this.queueMesh.instanceMatrix.needsUpdate = true;
  }

  private nearStop(): Stop | null {
    const p = this.game.player.position;
    for (const s of STOPS) if (Math.hypot(p.x - s.x, p.z - s.z) < 7) return s;
    return null;
  }
  private stale(e: ShiftStop, now: number): boolean { return now - e.born >= STALE_SECS; }
  /** Base x2 for the wanted genre, x0.5 once the queue is stale. */
  private payFor(e: ShiftStop, genre: number, now: number): number {
    return Math.round(e.base * (genre === e.wanted ? 2 : 1) * (this.stale(e, now) ? 0.5 : 1));
  }
  private hottest(now: number): ShiftStop | null {
    if (!this.shift) return null;
    let best: ShiftStop | null = null, bestPay = -1;
    for (const e of this.shift.list) {
      if (e.served) continue;
      const pay = this.payFor(e, e.wanted, now);
      if (pay > bestPay) { bestPay = pay; best = e; }
    }
    return best;
  }
  private hideMarkers() {
    for (const h of this.rings) h.setVisible(false);
    for (const h of this.orbs) h.setVisible(false);
  }
  /** Blips for every unserved shift stop (any order) + genre / stale markers. */
  private refreshMarkers(now: number) {
    if (!this.shift) { this.hideMarkers(); return; }
    const pulse = 1 + Math.sin(now * (this.shift.list.some((e) => !e.served && this.stale(e, now)) ? 7 : 3)) * 0.12;
    for (let i = 0; i < STOPS.length; i++) {
      const e = this.shiftByStop[i];
      if (!e || e.served) { this.rings[i].setVisible(false); this.orbs[i].setVisible(false); continue; }
      const stale = this.stale(e, now);
      this.rings[i].setVisible(true).set(STOPS[i].x, 0.06, STOPS[i].z, 4.5 * pulse).setColor(stale ? 0xff4433 : BOOKS[e.wanted].color);
      this.orbs[i].setVisible(true).set(STOPS[i].x, 3.1 + Math.sin(now * (stale ? 7 : 3) + i) * 0.15, STOPS[i].z, 0.35).setColor(stale ? 0xff4433 : BOOKS[e.wanted].color);
      const b = this.blips[i];
      b.color = stale ? '#ff5544' : '#' + BOOKS[e.wanted].color.toString(16).padStart(6, '0');
      b.size = stale ? 13 : 10;
      this.game.frameBlips.push(b);
    }
  }

  private borrowMenu(stop: Stop, entry?: ShiftStop) {
    if (this.menu) { this.menu.remove(); this.menu = null; }
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:50%;top:38%;transform:translate(-50%,-50%);background:rgba(8,24,32,.94);border:2px solid #ffd23f;border-radius:10px;padding:16px 18px;z-index:60;font-family:Rajdhani,sans-serif;color:#fff;text-align:center;min-width:300px';
    const title = document.createElement('div');
    const now = this.game.time;
    const regName = entry && entry.regular >= 0 ? REGULARS[entry.regular].name : '';
    title.textContent = entry
      ? `SHIFT · ${stop.name} — ${regName ? `${regName} WANTS ` : 'QUEUE WANTS '}${BOOKS[entry.wanted].name}${entry.regular >= 0 ? ` · LOYALTY ${this.regulars[entry.regular].loyalty}/2` : ''}${entry.hasFriend ? ` · + FRIEND ${entry.friendName}` : ''}${this.stale(entry, now) ? ' · STALE' : ''} — PICK A GENRE, THEN HOLD`
      : `BOOKMOBILE · ${stop.name} — BORROW · 5 dollars`;
    title.style.cssText = 'font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd23f;margin-bottom:10px';
    el.appendChild(title);
    BOOKS.forEach((b, gi) => {
      const btn = document.createElement('button');
      btn.textContent = entry
        ? `${b.name} — ${b.title} · pays ${this.payFor(entry, gi, now)}${gi === entry.wanted ? ' · WANTED x2' : ''}${this.stale(entry, now) ? ' · STALE x0.5' : ''}`
        : `${b.name} — ${b.title}`;
      btn.style.cssText = `display:block;width:100%;margin:5px 0;padding:9px;font:inherit;font-weight:700;letter-spacing:1px;color:#08202c;background:${entry && gi === entry.wanted ? '#ffd23f' : '#3a9ad8'};border:0;border-radius:6px;cursor:pointer`;
      btn.onclick = () => {
        el.remove(); this.menu = null;
        if (entry && this.shift) { this.shift.pending = { entry, genre: gi }; }
        else this.takeBook(b);
      };
      el.appendChild(btn);
    });
    const cancel = document.createElement('button');
    cancel.textContent = 'CANCEL';
    cancel.style.cssText = 'display:block;width:100%;margin-top:8px;padding:6px;font:inherit;color:#b8f4ff;background:transparent;border:1px solid #3a9ad8;border-radius:6px;cursor:pointer';
    cancel.onclick = () => { el.remove(); this.menu = null; };
    el.appendChild(cancel);
    (document.getElementById('ui') ?? document.body).appendChild(el);
    this.menu = el;
  }

  private serveStop(entry: ShiftStop, genre: number) {
    if (!this.shift || entry.served) return;
    const pay = this.payFor(entry, genre, this.game.time);
    const regIdx = entry.regular;
    entry.served = true;
    this.shift.earned += pay;
    this.shift.pending = null;
    this.game.bus.emit('cash', { amount: pay, reason: 'bookmobile shift' });
    let small = `${STOPS[entry.stop].name} · ${BOOKS[genre].name} · +${pay} dollars${genre === entry.wanted ? ' · WANTED x2' : ''}${this.stale(entry, this.game.time) ? ' · STALE x0.5' : ''} · ${this.shift.earned} banked`;
    if (regIdx >= 0) {
      const st = this.regulars[regIdx], name = REGULARS[regIdx].name;
      if (genre === entry.wanted) {
        st.loyalty++;
        if (st.loyalty >= 2) {
          st.loyalty = 0; st.wrong = 0; st.tips++;
          this.game.bus.emit('cash', { amount: PAY.petty, reason: `tip from ${name}` });
          this.bringFriend(entry);
          this.game.bus.emit('toast', { big: `${name.toUpperCase()} TIPS YOU`, small: `Loyal regular · +${PAY.petty} dollars tip · brought a friend to the next queue` });
        } else small += ` · ${name} loves ${BOOKS[genre].name} (${st.loyalty}/2)`;
      } else {
        st.wrong++;
        if (st.wrong >= 2) {
          st.wrong = 0; st.loyalty = 0; st.awayUntil = Date.now() + 86400000;
          this.startLeaver(entry);
          this.game.bus.emit('toast', { big: `${name.toUpperCase()} WALKS AWAY`, small: `Wrong genre twice · ${name} is away for a day` });
        } else small += ` · ${name} wanted ${BOOKS[entry.wanted].name} — one more wrong and they leave`;
      }
      this.saveRegulars();
    }
    if (entry.hasFriend) small += ` · friend ${entry.friendName} joins in`;
    this.game.bus.emit('toast', { big: 'QUEUE SERVED', small });
    if (this.shift.list.every((e) => e.served)) this.finishShift();
  }
  private bringFriend(entry: ShiftStop) {
    const name = FRIEND_NAMES[Math.floor(Math.random() * FRIEND_NAMES.length)];
    const idx = this.shift!.list.indexOf(entry);
    for (let k = 1; k < this.shift!.list.length; k++) {
      const next = this.shift!.list[(idx + k) % this.shift!.list.length];
      if (!next.served && !next.hasFriend) { next.hasFriend = true; next.friendName = name; this.game.bus.emit('toast', { big: 'FRIEND ARRIVES', small: `${name} joins the queue at ${STOPS[next.stop].name}` }); return; }
    }
    this.friendForNextShift = name;
  }
  private startLeaver(entry: ShiftStop) {
    if (!this.leaver) return;
    const s = STOPS[entry.stop];
    this.leaverX = s.x; this.leaverZ = s.z;
    const a = Math.atan2(s.x - DEPOT.x, s.z - DEPOT.z);
    this.leaverDx = Math.sin(a); this.leaverDz = Math.cos(a);
    this.leaverT = 5;
    this.leaver.object.position.set(this.leaverX, this.ground(this.leaverX, this.leaverZ) + 0.18, this.leaverZ);
    this.leaver.object.rotation.y = a;
    this.leaver.object.visible = true;
  }
  private updateRegulars(dt: number) {
    const cam = this.game.gfx.camera.position;
    let friendEntry: ShiftStop | null = null;
    if (this.shift) for (const e of this.shift.list) if (!e.served && e.hasFriend) { friendEntry = e; break; }
    if (this.friendModel) {
      if (friendEntry) {
        const s = STOPS[friendEntry.stop];
        this.friendModel.object.position.set(s.x + 1.9, this.ground(s.x + 1.9, s.z + 1.2) + 0.18, s.z + 1.2);
        this.friendModel.object.rotation.y = Math.PI / 4;
        this.friendModel.object.visible = true;
        if ((cam.x - s.x) ** 2 + (cam.z - s.z) ** 2 < 14400) { this.friendModel.locomote(0); this.friendModel.update(dt); }
      } else this.friendModel.object.visible = false;
    }
    if (this.leaver && this.leaverT > 0) {
      this.leaverT -= dt;
      this.leaverX += this.leaverDx * 2.6 * dt; this.leaverZ += this.leaverDz * 2.6 * dt;
      this.leaver.object.position.set(this.leaverX, this.ground(this.leaverX, this.leaverZ) + 0.18, this.leaverZ);
      if ((cam.x - this.leaverX) ** 2 + (cam.z - this.leaverZ) ** 2 < 14400) { this.leaver.locomote(2.6); this.leaver.update(dt); }
      if (this.leaverT <= 0) this.leaver.object.visible = false;
    }
  }

  private takeBook(b: (typeof BOOKS)[number]) {
    const p = this.game.player;
    if (p.cash < 5) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A borrow costs 5 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -5, reason: `borrowed ${b.id}` });
    p.health = Math.min(100, p.health + b.heal);
    this.borrowed++;
    this.game.bus.emit('toast', { big: 'BOOK BORROWED', small: `${b.title} · -5 dollars · +10 HP` });
    const day = Math.floor(this.game.time / 86400);
    if (this.hintDay !== day) {
      this.hintDay = day;
      this.hintSite = JOB_SITES[this.borrowed % JOB_SITES.length];
      this.hintUntil = this.game.time + 600;
      this.game.bus.emit('toast', { big: 'JOB HINT', small: `A job site glows on the map for 10 minutes` });
    }
  }

  private startShift() {
    if (this.shift) return;
    this.spilled = 0; this.smoothTime = 0; this.driveTime = 0; this.shelfAcc = 0;
    const pool = STOPS.map((_, i) => i);
    const avail = REGULARS.map((_, i) => i).filter((i) => this.availableRegular(i));
    for (let i = avail.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [avail[i], avail[j]] = [avail[j], avail[i]]; }
    const list: ShiftStop[] = [];
    while (list.length < SHIFT_STOPS && pool.length) {
      const stop = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      const regular = avail.length ? avail.pop()! : -1;
      list.push({ stop, wanted: regular >= 0 ? REGULARS[regular].fav : Math.floor(Math.random() * BOOKS.length), base: 45 + Math.floor(Math.random() * 21), born: this.game.time, served: false, regular, hasFriend: false, friendName: '' });
    }
    if (this.friendForNextShift && list.length) { list[0].hasFriend = true; list[0].friendName = this.friendForNextShift; this.friendForNextShift = ''; }
    this.shift = { list, deadline: this.game.time + SHIFT_SECS, earned: 0, pending: null };
    this.game.bus.emit('mission', { kind: 'start', id: 'bookmobile-shift', text: 'Serve 6 queues in any order - chase the wanted genres' });
    this.game.bus.emit('toast', { big: 'BOOKMOBILE SHIFT', small: `6 queues, any order · ${SHIFT_SECS}s · wanted genre pays double, stale pays half` });
  }

  private finishShift() {
    const left = Math.max(0, this.shift!.deadline - this.game.time);
    const smoothBonus = this.driveTime > 5 ? Math.round(30 * (this.smoothTime / this.driveTime)) : 0;
    const bonus = Math.max(10, Math.round(20 + (left / SHIFT_SECS) * 40) + smoothBonus - this.spilled * 10);
    this.game.bus.emit('cash', { amount: bonus, reason: 'bookmobile shift bonus' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bookmobile-shift' });
    this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 6 queues served · ${this.shift!.earned} banked + ${bonus} bonus${this.spilled ? ` · ${this.spilled} spills` : ' · shelves kept level'}${smoothBonus ? ` · smooth bonus ${smoothBonus}` : ''}` });
    this.shift = null;
    this.hideMarkers();
  }

  private failShift() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'bookmobile-shift' });
    this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: `Time up · ${this.shift!.earned} dollars kept from served queues` });
    this.shift = null;
    this.hideMarkers();
  }

  /** Lean the player-driven van's canopy/shelves with steering and braking (G2); 10 Hz spill check. */
  private stepShelves(dt: number) {
    const d = Math.min(dt, 0.05);
    const pv = this.game.player.vehicle as any;
    let van: Van | null = null;
    if (pv && !pv.destroyed) for (const v of this.vans) if (v.v === pv) { van = v; break; }
    if (!van || !van.canopy) {
      if (this.shelfVan?.canopy) { this.shelfVan.canopy.rotation.set(0, 0, 0); }
      this.shelfVan = null; this.lean = 0; this.leanV = 0; this.pitch = 0; this.pitchV = 0; this.prevSpeed = 0; this.shelfAcc = 0;
      return;
    }
    if (this.shelfVan !== van) { this.shelfVan = van; this.prevSpeed = van.v.speed; }
    const v = van.v;
    const accel = d > 0 ? Math.max(-14, Math.min(9, (v.speed - this.prevSpeed) / d)) : 0;
    this.prevSpeed = v.speed;
    this.leanV += (v.input.steer * v.speed * 0.35 - this.lean * 9 - this.leanV * 1.1) * d;
    this.lean += this.leanV * d;
    this.pitchV += (-accel * 0.07 - this.pitch * 8 - this.pitchV * 1.2) * d;
    this.pitch += this.pitchV * d;
    if (this.lean > 1.4) this.lean = 1.4; else if (this.lean < -1.4) this.lean = -1.4;
    if (this.pitch > 1.4) this.pitch = 1.4; else if (this.pitch < -1.4) this.pitch = -1.4;
    van.canopy.rotation.z = -this.lean * 0.32;
    van.canopy.rotation.x = this.pitch * 0.22;
    this.spillCooldown -= d;
    this.shelfAcc += d;
    if (this.shelfAcc < 0.1) return;
    const step = this.shelfAcc; this.shelfAcc = 0;
    if (Math.abs(v.speed) > 3) {
      this.driveTime += step;
      if (Math.abs(this.lean) < 0.35 && Math.abs(this.pitch) < 0.35 && Math.abs(v.speed) > 5) this.smoothTime += step;
      if (this.spillCooldown <= 0 && (Math.abs(this.lean) > 0.85 || Math.abs(this.pitch) > 0.85)) {
        this.spillCooldown = 1.5; this.spilled++;
        this.leanV += (this.lean > 0 ? -1.2 : 1.2); this.pitchV += (this.pitch > 0 ? -1.2 : 1.2);
        if (this.shift) {
          this.shift.deadline -= 8;
          this.game.hud.toast('BOOK SPILLED', 'Sharp move - 8 seconds off the shift. Drive smooth to keep the shelves level');
        } else {
          this.game.hud.toast('BOOK SPILLED', 'Sharp move - ease off the wheel and brakes');
        }
      }
    }
  }
  private shelfHud(): string {
    if (!this.shelfVan) return '';
    const mag = Math.max(Math.abs(this.lean), Math.abs(this.pitch));
    const state = mag < 0.35 ? 'LEVEL' : mag > 0.85 ? 'DANGER - EASING UP' : 'SWINGING';
    if (this.shift) return `SHELVES ${state} · SMOOTH ${Math.round(this.smoothTime)}s · SPILLS ${this.spilled} · ${Math.max(0, Math.ceil(this.shift.deadline - this.game.time))}s LEFT`;
    return `SHELVES ${state} · SMOOTH ${Math.round(this.smoothTime)}s · SPILLS ${this.spilled} · start a shift at the depot for the bonus`;
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const t = this.game.time;
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod) this.prevTod = tod;
    const isOpen = this.open();
    if (isOpen && !this.spawned) this.spawnAll();
    if (!isOpen && this.spawned) {
      for (const van of this.vans) {
        if (van.v && this.game.vehicles.includes(van.v)) this.game.removeVehicle(van.v);
        van.v = null; van.driver = null; van.canopy = null;
      }
      this.spawned = false; this.shift = null;
      this.hideMarkers();
      this.visible = false; this.group.visible = false;
      if (this.menu) { this.menu.remove(); this.menu = null; }
      this.setHint('');
      this.shelfVan = null; this.lean = 0; this.pitch = 0;
      return;
    }
    this.stepShelves(dt);
    // Near any stop / depot / a van?
    let near = Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 350;
    if (!near) for (const s of STOPS) if (Math.hypot(p.x - s.x, p.z - s.z) < 350) { near = true; break; }
    if (near !== this.visible) { this.visible = near; this.group.visible = near; }
    if (!near) { this.setHint(this.shelfHud()); if (this.shift) this.refreshMarkers(t); return; }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - DEPOT.x, cam.z - DEPOT.z) < 150) for (const v of this.vendors) v.update(dt);

    if (this.spawned) this.updateVans(dt); // closed: the vans are gone; without this they came back 8 s after closing and the next opening forgot them (4 lost vans per day / night change)
    this.shiftByStop.fill(null);
    if (this.shift) for (const e of this.shift.list) this.shiftByStop[e.stop] = e;
    this.updateQueue(t, dt);
    this.updateRegulars(dt);

    const interact = (this.game as any).interact;
    let text = '';
    if (this.shift) {
      if (t > this.shift.deadline) this.failShift();
      else {
        this.refreshMarkers(t);
        // Any-order serving: nearest unserved shift stop drives the offer.
        let entry: ShiftStop | null = null, bestD = 49;
        for (const e of this.shift.list) {
          if (e.served) continue;
          const s = STOPS[e.stop], d = (p.x - s.x) ** 2 + (p.z - s.z) ** 2;
          if (d < bestD) { bestD = d; entry = e; }
        }
        if (this.shift.pending && this.shift.pending.entry.served) this.shift.pending = null;
        if (this.shift.pending && Math.hypot(p.x - STOPS[this.shift.pending.entry.stop].x, p.z - STOPS[this.shift.pending.entry.stop].z) > 10) this.shift.pending = null;
        if (entry && interact) {
          const s = STOPS[entry.stop];
          if (this.shift.pending?.entry === entry) {
            const g = this.shift.pending.genre;
            interact.offer({ id: `bookmobile-serve-${entry.stop}`, x: s.x, y: 1, z: s.z, r: 7, priority: 8, hold: HOLD_SECS, label: `Serve ${BOOKS[g].name} — ${this.payFor(entry, g, t)} dollars`, act: () => this.serveStop(entry!, g) });
            text = `HOLD — ${s.name} · ${BOOKS[g].name} · ${this.payFor(entry, g, t)} dollars · ${Math.max(0, Math.ceil(this.shift.deadline - t))}s LEFT`;
          } else {
            interact.offer({ id: `bookmobile-pick-${entry.stop}`, x: s.x, y: 1, z: s.z, r: 7, priority: 7, label: `Serve ${entry.regular >= 0 ? REGULARS[entry.regular].name : 'queue'} — wants ${BOOKS[entry.wanted].name}${entry.hasFriend ? ` + friend ${entry.friendName}` : ''}${this.stale(entry, t) ? ' · STALE x0.5' : ''} · pick genre`, act: () => this.borrowMenu(s, entry!) });
            text = `${s.name} · ${entry.regular >= 0 ? REGULARS[entry.regular].name : 'QUEUE'} WANTS ${BOOKS[entry.wanted].name}${entry.hasFriend ? ` · FRIEND ${entry.friendName}` : ''} · ${this.payFor(entry, entry.wanted, t)} if wanted · ${Math.max(0, Math.ceil(this.shift.deadline - t))}s LEFT`;
          }
        } else {
          const hot = this.hottest(t);
          const served = this.shift.list.filter((e) => e.served).length;
          text = hot ? `SHIFT ${served}/${this.shift.list.length} · HOTTEST: ${STOPS[hot.stop].name} ${BOOKS[hot.wanted].name} ${this.payFor(hot, hot.wanted, t)} · ${Math.max(0, Math.ceil(this.shift.deadline - t))}s LEFT` : '';
        }
      }
    } else if (t < this.hintUntil) {
      this.game.frameBlips.push({ x: this.hintSite.x, z: this.hintSite.z, color: '#b8f4ff', size: 10 });
    } else if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 600) {
      this.game.frameBlips.push({ x: DEPOT.x, z: DEPOT.z, color: '#5ad68a', size: 8 });
    }
    if (!this.shift) {
      const stop = this.nearStop();
      if (stop && interact && !this.menu) interact.offer({ id: 'bookmobile-borrow', x: stop.x, y: 1, z: stop.z, r: 7, priority: 5, label: `Borrow a book at ${stop.name} — 5 dollars`, act: () => this.borrowMenu(stop) });
      if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 4 && interact && !this.menu) interact.offer({ id: 'bookmobile-shift', x: DEPOT.x, y: 1, z: DEPOT.z, r: 4.5, priority: 6, label: 'Start a 5-minute bookmobile shift — 6 queues, any order', act: () => this.startShift() });
      if (stop) text = `BORROW at ${stop.name} · 5 dollars · +10 HP`;
      else if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) < 4) text = 'START A 5-MINUTE BOOKMOBILE SHIFT';
    }
    const shelf = this.shelfHud();
    if (shelf) text = shelf;
    this.setHint(text);
  }
  private setHint(s: string) {
    if (s === this.lastHint || !this.hint) return;
    this.lastHint = s; this.hint.textContent = s; this.hint.style.opacity = s ? '1' : '0';
  }
}
