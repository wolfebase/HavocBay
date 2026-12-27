/**
 * S229 - The Bayline Velodrome. A banked 200 m wooden oval at block centre
 * (575, -365): 32-degree turns, start gantry, clubhouse infield, 12 instanced
 * riders in 3 pacer groups, 2 marshals and 6 spectators. Press E at the
 * clubhouse for a 10 dollar rental: W pedals, A/D steers, hold E to sprint,
 * thread the 4 turn gates in order in 4 minutes. At a marshal post, a
 * 5-minute flag-station shift. At the infield marshal post (575, -365), a
 * 15 dollar monster-truck derby: oversized wheels, crush 5 real parked
 * cars on the infield in 3 minutes. One interact prompt serves all three.
 * Open 09:00-23:00, floodlit at night. Track + clubhouse + derby kit in
 * one merged mesh, riders / flags / people instanced.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { bikeGeometry, CRANK, crankGeometry, gear } from '../render/FolkGear';

const CX = 575, CZ = -365;
const A = 38, B = 20, HALF_W = 2.6;
const CLUB = { x: 575, z: -370 };
const DERBY_POST = { x: 575, z: -365 };
const DERBY_SPAWN = { x: 575, z: -372 };
const GANTRY = { x: 575, z: CZ + B };
const RACE_TIME = 240, RENTAL = 600, SHIFT_TIME = 300;
const DERBY_COST = 15, DERBY_TIME = 180;
const DERBY_DEFS: ReadonlyArray<readonly [string, number, number, number]> = [
  ['sedan', 564, -356, Math.PI / 2], ['suv', 586, -374, -Math.PI / 2],
  ['hatchback-sports', 564, -374, Math.PI / 2], ['sports', 586, -356, -Math.PI / 2],
  ['van', 575, -359, 0],
];
const DERBY_COLORS = [0xd8121f, 0x2456d6, 0xe6c619, 0x2fa84f, 0x7d2fc2];
type DerbyTarget = { v: Vehicle | null; hitT: number; crushed: boolean };
const SHIRTS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5, 0x333333, 0xc63d8a, 0x39b3ff, 0x8bc34a];
const GATES = [0, Math.PI / 2, Math.PI, Math.PI * 1.5].map((t) => ({ t, x: CX + A * Math.cos(t), z: CZ + B * Math.sin(t), name: t === 0 ? 'EAST TURN' : t === Math.PI / 2 ? 'SOUTH STRAIGHT' : t === Math.PI ? 'WEST TURN' : 'NORTH STRAIGHT' }));
const STATIONS: { x: number; z: number; name: string }[] = [
  { x: 552, z: -380, name: 'FLAG 1 - NORTH WEST' }, { x: 558, z: -352, name: 'FLAG 2 - SOUTH WEST' },
  { x: 575, z: -348, name: 'FLAG 3 - SOUTH' }, { x: 592, z: -352, name: 'FLAG 4 - SOUTH EAST' },
  { x: 598, z: -380, name: 'FLAG 5 - NORTH EAST' }, { x: 575, z: -382, name: 'FLAG 6 - NORTH' },
];
const SPECTATOR_SPOTS: { x: number; z: number; yaw: number }[] = [
  { x: 552, z: CZ, yaw: -Math.PI / 2 }, { x: 598, z: CZ, yaw: Math.PI / 2 },
  { x: 562, z: -382, yaw: Math.PI }, { x: 588, z: -382, yaw: Math.PI },
  { x: 562, z: -348, yaw: 0 }, { x: 588, z: -348, yaw: 0 },
  { x: 557, z: -365, yaw: -Math.PI / 2 }, { x: 593, z: -365, yaw: Math.PI / 2 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const ellipsePoint = (t: number) => ({ x: CX + A * Math.cos(t), z: CZ + B * Math.sin(t) });
const turnness = (t: number) => Math.pow(Math.abs(Math.cos(t)), 4);
function trackY(t: number, off: number, base: number): number {
  const inner = base + 0.25 + 0.9 * turnness(t);
  const outer = inner + 0.2 + 2.7 * turnness(t);
  return inner + ((off + HALF_W) / (2 * HALF_W)) * (outer - inner);
}

export class Velodrome implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private disposed = false;
  private group = new THREE.Group();
  private riders!: THREE.InstancedMesh;
  private flags!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private racers!: Crowd; private fans!: Crowd; private bikes!: THREE.InstancedMesh; private cranks!: THREE.InstancedMesh; private pedal = new Float32Array(12); // real people on real bicycles, see docs/COOKBOOK.md R25
  private gantryLights!: THREE.Mesh;
  private sharedMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1, side: THREE.DoubleSide });
  private lightGreen = mats.basic({ color: 0x2fa84f });
  private lightAmber = mats.basic({ color: 0xffb400 });
  private spectators = new THREE.Group();
  private specAcc = 0; private specFrozen = false;
  private bike!: THREE.Mesh; private turn = new THREE.Matrix4();
  private flood!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private announced = false; private wasVisible = false; private drinkCd = 0;
  private racing = false; private rx = 0; private rz = 0; private yaw = 0; private speed = 0;
  private raceT = 0; private nextGate = 0; private offT = 0; private bestLap = 0; private lapT = 0; private lapCount = 0;
  private shift = false; private shiftT = 0; private shiftIdx = 0; private holdT = 0;
  private derby = false; private monster: Vehicle | null = null; private derbyWheels: THREE.Mesh[] = []; private derbyOverlay: THREE.Group | null = null;
  private derbyTargets: DerbyTarget[] = []; private derbyCrushes = 0; private derbyFlips = 0; private derbyT = 0; private derbyWallT = 0; private derbyFlipLatch = false; private derbyAirT = 0; private derbyWasAir = false;
  private derbyGeos: THREE.BufferGeometry[] = [];
  private rPhase = new Float32Array(12); private rSpeed = new Float32Array(12); private rLane = new Float32Array(12);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).velodrome = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid:#ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    for (let i = 0; i < 12; i++) { this.rPhase[i] = (i / 12) * Math.PI * 2 + (i % 3) * 0.35; this.rSpeed[i] = 6.5 + (i % 3) * 1.1 + (i % 4) * 0.15; this.rLane[i] = (i % 3 - 1) * 1.5; }
    this.spectators.name = 'velodrome-spectators';
    this.group.add(this.spectators);
    this.buildKit();
    this.buildRiders();
    this.buildFlags();
    this.buildPeople();
    this.buildBike();
    this.flood = new THREE.PointLight(0xfff2cc, 0, 90, 1.5);
    this.flood.position.set(CX, 11, CZ);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    game.bus.on('playerExitVehicle', (e) => { if (!this.disposed && this.derby && e.vehicle === this.monster) this.endDerby('Truck returned - session over', 0); });
  }

  busy(): boolean { return this.racing || this.shift || this.derby; }

  stop() {
    if (this.derby) this.endDerby('Session over', 0);
    if (this.shift) this.endShift('Shift over', 0);
    if (this.racing) this.dismount('Session over', 0);
  }

  dispose() {
    this.disposed = true; this.racers.dispose(); this.fans.dispose();
    if (this.derby) this.endDerby('Session over', 0);
    if (this.shift) { this.shift = false; this.holdT = 0; }
    if (this.racing) { this.racing = false; this.bike.visible = false; this.game.player.frozen = false; }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.bike);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.bike.geometry.dispose();
    this.hint.remove(); this.hud.remove();
    delete (this.game as any).velodrome;
  }

  debug() {
    return { active: this.racing || this.shift || this.derby, visible: this.group.visible, riders: 12, spectatorsVisible: this.spectators.visible, spectatorsFrozen: this.specFrozen, racing: this.racing, gates: this.nextGate, shift: this.shift, shiftIdx: this.shiftIdx, derby: this.derby, crushes: this.derbyCrushes, flips: this.derbyFlips, derbyTargets: this.derbyTargets.filter((t) => t.v).length, derbyLeft: this.derby ? Math.max(0, Math.round(DERBY_TIME - this.derbyT)) : 0, speed: +this.speed.toFixed(2), x: +this.rx.toFixed(1), z: +this.rz.toFixed(1) };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }

  private buildTrackGeo(): THREE.BufferGeometry {
    const N = 128, pos: number[] = [], col: number[] = [], idx: number[] = [];
    const c1 = new THREE.Color(0x9c6b3f), c2 = new THREE.Color(0x7d542f);
    for (let i = 0; i <= N; i++) {
      const t = (i / N) * Math.PI * 2;
      const p = ellipsePoint(t);
      const nx = Math.cos(t) / A, nz = Math.sin(t) / B;
      const nl = Math.hypot(nx, nz), ux = nx / nl, uz = nz / nl;
      const plank = Math.floor(i / 4) % 2 === 0;
      const inner = trackY(t, -HALF_W, this.base), outer = trackY(t, HALF_W, this.base);
      pos.push(p.x - ux * HALF_W, inner, p.z - uz * HALF_W, p.x + ux * HALF_W, outer, p.z + uz * HALF_W);
      const c = plank ? c1 : c2;
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      if (i < N) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g.toNonIndexed();
  }

  private buildFieldGeo(): THREE.BufferGeometry {
    const shape = new THREE.Shape();
    const hw = 48, hd = 31;
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      const wob = Math.sin(a * 5 + 1.3) * 1.8 + Math.sin(a * 11) * 0.9;
      const x = Math.cos(a) * (hw + wob * (Math.abs(Math.cos(a)) > 0.5 ? 1 : 0.4));
      const y = -Math.sin(a) * (hd + wob * (Math.abs(Math.sin(a)) > 0.5 ? 1 : 0.4));
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    }
    shape.closePath();
    const g = new THREE.ShapeGeometry(shape);
    g.rotateX(-Math.PI / 2);
    g.translate(CX, this.base + 0.04, CZ);
    const geo = g.toNonIndexed();
    geo.deleteAttribute('uv');
    return tint(geo, 0x677a4e);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    parts.push(this.buildFieldGeo());
    parts.push(this.buildTrackGeo());
    // infield apron + lane lines on straights
    parts.push(part(new THREE.BoxGeometry(56, 0.1, 22), CX, b + 0.06, CZ, 0, 0, 0, 0x8a7f5f));
    for (const gx of [-18, -9, 9, 18]) parts.push(part(new THREE.BoxGeometry(0.15, 0.04, 20), CX + gx, b + 0.12, CZ, 0, 0, 0, 0xf2e8d5));
    // clubhouse (infield north)
    parts.push(part(new THREE.BoxGeometry(14, 3.6, 6), CLUB.x, b + 1.8, CLUB.z - 1, 0, 0, 0, 0xd9c9a8));
    parts.push(part(new THREE.BoxGeometry(15, 0.3, 7), CLUB.x, b + 3.7, CLUB.z - 1, 0, 0, 0, 0x9c4a2f));
    parts.push(part(new THREE.BoxGeometry(2.2, 2.2, 0.2), CLUB.x, b + 1.1, CLUB.z + 2.05, 0, 0, 0, 0x3a2a1a));
    parts.push(part(new THREE.BoxGeometry(14.2, 0.9, 0.2), CLUB.x, b + 2.9, CLUB.z + 2.05, 0, 0, 0, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(3, 1, 1.6), CLUB.x - 5, b + 0.5, CLUB.z + 3.4, 0, 0, 0, 0x6b4a2a));
    parts.push(part(new THREE.BoxGeometry(3, 1, 1.6), CLUB.x + 5, b + 0.5, CLUB.z + 3.4, 0, 0, 0, 0x6b4a2a));
    // start gantry across the south straight
    for (const s of [-1, 1]) parts.push(part(new THREE.CylinderGeometry(0.18, 0.22, 6.5, 8), GANTRY.x + s * 4, b + 3.25, GANTRY.z, 0, 0, 0, 0x2b2f36));
    parts.push(part(new THREE.BoxGeometry(9.5, 0.6, 0.4), GANTRY.x, b + 6.4, GANTRY.z, 0, 0, 0, 0x2b2f36));
    parts.push(part(new THREE.BoxGeometry(9.5, 1.1, 0.1), GANTRY.x, b + 5.6, GANTRY.z + 0.25, 0, 0, 0, 0x222831));
    // floodlight poles at the four corners
    for (const [px, pz] of [[CX - 42, CZ - 26], [CX + 42, CZ - 26], [CX - 42, CZ + 26], [CX + 42, CZ + 26]]) {
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.18, 11, 7), px, b + 5.5, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.6, 0.4, 0.4), px, b + 11, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xffe9b0));
    }
    // low fence around the oval
    for (let i = 0; i < 32; i++) {
      const t = (i / 32) * Math.PI * 2 + 0.1, p = ellipsePoint(t);
      const nx = Math.cos(t) / A, nz = Math.sin(t) / B, nl = Math.hypot(nx, nz);
      parts.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), p.x + (nx / nl) * 7.5, trackY(t, HALF_W, b) + 0.55, p.z + (nz / nl) * 7.5, 0, 0, 0, 0x55555c));
    }
    // marshal posts (west / east infield)
    for (const px of [552, 598]) {
      parts.push(part(new THREE.BoxGeometry(2.4, 1.1, 1.2), px, b + 0.55, CZ, 0, 0, 0, 0xff7a1a));
      parts.push(part(new THREE.BoxGeometry(2.2, 0.7, 0.1), px, b + 1.7, CZ, 0, 0, 0, 0xffffff));
    }
    // Infield derby: marshal desk + sign at the post (575, -365), stunt ramp
    // west, tyre stacks and cones - all merged into this one mesh.
    parts.push(part(new THREE.BoxGeometry(3.2, 1.1, 1.4), DERBY_POST.x, b + 0.55, DERBY_POST.z + 2.5, 0, 0, 0, 0xd8121f));
    parts.push(part(new THREE.BoxGeometry(3.0, 0.7, 0.12), DERBY_POST.x, b + 1.85, DERBY_POST.z + 2.5, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.2, 0.14), DERBY_POST.x - 1.4, b + 1.1, DERBY_POST.z + 2.5, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.2, 0.14), DERBY_POST.x + 1.4, b + 1.1, DERBY_POST.z + 2.5, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.5, 0.5), DERBY_POST.x - 4.6, b + 0.25, DERBY_POST.z + 2.5, 0, 0, 0, 0x6b4a2a));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.5, 0.5), DERBY_POST.x + 4.6, b + 0.25, DERBY_POST.z + 2.5, 0, 0, 0, 0x6b4a2a));
    parts.push(part(new THREE.BoxGeometry(9, 0.35, 7), CX - 17, b + 0.18, CZ, 0, 0, 0, 0xb8541f));
    parts.push(part(new THREE.BoxGeometry(9.4, 0.3, 7.4), CX - 17, b + 2.1, CZ, 0, 0, 0.44, 0xd97a12));
    parts.push(part(new THREE.BoxGeometry(0.5, 4.3, 7.4), CX - 21.4, b + 2.15, CZ, 0, 0, 0, 0x8a6a42));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.4, 7.4), CX - 12.4, b + 0.45, CZ, 0, 0, 0, 0xffd23f));
    for (const [tx, tz] of [[560, -352], [590, -352], [560, -378], [590, -378]] as const) {
      for (let i = 0; i < 3; i++) parts.push(part(new THREE.CylinderGeometry(0.62, 0.62, 0.38, 12), tx, b + 0.2 + i * 0.4, tz, 0, 0, 0, 0x16181b));
      parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.42, 10), tx, b + 1.4, tz, 0, 0, 0, 0xffd23f));
    }
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.ConeGeometry(0.32, 0.8, 10), CX - 14 + i * 5.6, b + 0.4, CZ - 8 + (i % 2) * 16, 0, 0, 0, 0xff5a1f));
    this.group.add(new THREE.Mesh(mergeGeometries(parts, false)!, this.sharedMat));
    this.gantryLights = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.35, 0.15), this.lightGreen);
    this.gantryLights.position.set(GANTRY.x, b + 5.05, GANTRY.z + 0.32);
    this.group.add(this.gantryLights);
  }

  private riderGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 12), 0, 0.34, 0.62, Math.PI / 2, 0, 0, 0x222222));
    parts.push(part(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 12), 0, 0.34, -0.62, Math.PI / 2, 0, 0, 0x222222));
    parts.push(part(new THREE.BoxGeometry(0.07, 0.07, 1.3), 0, 0.45, 0, 0, 0, 0, 0xcccccc));
    parts.push(part(new THREE.BoxGeometry(0.4, 0.55, 0.28), 0, 1.05, -0.05, -0.18, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.5, -0.12, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.45, 0.08), -0.2, 0.75, 0.28, 0.5, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.08, 0.45, 0.08), 0.2, 0.75, 0.28, 0.5, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), -0.13, 0.45, -0.35, 0.3, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), 0.13, 0.45, -0.35, 0.3, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildRiders() {
    this.riders = new THREE.InstancedMesh(this.riderGeometry(), this.sharedMat, 12);
    this.riders.name = 'velodrome-riders'; this.riders.frustumCulled = false;
    this.riders.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) this.riders.setColorAt(i, this.tmp.setHex(SHIRTS[i]));
    if (this.riders.instanceColor) this.riders.instanceColor.needsUpdate = true;
    this.group.add(this.riders);
    this.racers = dressPeople(this.riders, 'casual', { owner: this.group, act: 'cycle', still: () => true, sport: true, fixed: true, look: (i) => ({ bag: null, top: SHIRTS[i], sleeves: 'short', legs: 'shorts', bottom: 0x17181c, dress: false, jacket: null, hat: null, kit: true, socks: 0xf4f4f0 }) });
    this.bikes = gear(bikeGeometry(), 12, this.group, 'velodrome-bikes', (i) => SHIRTS[(i + 4) % 12]); this.cranks = gear(crankGeometry(), 12, this.group, 'velodrome-cranks');
  }

  private buildFlags() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.2, 7), 0, 1.1, 0, 0, 0, 0, 0xdddddd));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.6, 0.04), 0.55, 1.85, 0, 0, 0, 0, 0xff3b30));
    this.flags = new THREE.InstancedMesh(mergeGeometries(parts, false)!, this.sharedMat, STATIONS.length);
    this.flags.name = 'velodrome-flags'; this.flags.frustumCulled = false;
    this.flags.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STATIONS.length; i++) {
      this.euler.set(0, i * 1.1, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(STATIONS[i].x, this.base, STATIONS[i].z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl); this.flags.setMatrixAt(i, this.mat);
      this.flags.setColorAt(i, this.tmp.setHex(i === 0 ? 0xffb400 : 0xffffff));
    }
    this.flags.instanceMatrix.needsUpdate = true;
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
    this.group.add(this.flags);
  }

  private buildPeople() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    this.people = new THREE.InstancedMesh(mergeGeometries(parts, false)!, this.sharedMat, 8);
    this.people.name = 'velodrome-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) this.people.setColorAt(i, this.tmp.setHex(i < 2 ? 0xff7a1a : SHIRTS[(i * 3) % SHIRTS.length]));
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.spectators.add(this.people);
    this.fans = dressPeople(this.people, 'casual', { owner: this.spectators, act: (i) => i < 2 ? 'stand' : i % 3 ? 'cheer' : 'clap', look: (i) => i < 2 ? { top: 0xff7a1a, jacket: null, dress: false } : {} });
  }

  private buildBike() {
    this.bike = new THREE.Mesh(mergeGeometries([bikeGeometry(0xffb400), crankGeometry().translate(CRANK.x, CRANK.y, CRANK.z)], false)!, this.sharedMat);
    this.bike.visible = false;
    this.game.gfx.scene.add(this.bike);
  }

  private trackInfo(x: number, z: number): { t: number; off: number; y: number; lean: number } {
    const t = Math.atan2((z - CZ) / B, (x - CX) / A);
    const p = ellipsePoint(t);
    let nx = Math.cos(t) / A, nz = Math.sin(t) / B;
    const nl = Math.hypot(nx, nz); nx /= nl; nz /= nl;
    const off = (x - p.x) * nx + (z - p.z) * nz;
    return { t, off, y: trackY(t, THREE.MathUtils.clamp(off, -HALF_W, HALF_W), this.base), lean: -turnness(t) * 0.55 };
  }

  private refreshFlags() {
    for (let i = 0; i < STATIONS.length; i++) {
      const s = this.shift && i === this.shiftIdx ? 1 + Math.sin(this.game.time * 5) * 0.12 : 1;
      this.euler.set(0, i * 1.1, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(STATIONS[i].x, this.base, STATIONS[i].z); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl); this.flags.setMatrixAt(i, this.mat);
      this.flags.setColorAt(i, this.tmp.setHex(this.shift && i < this.shiftIdx ? 0x2fa84f : this.shift && i === this.shiftIdx ? 0xffb400 : 0xffffff));
    }
    this.flags.instanceMatrix.needsUpdate = true;
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
  }

  private mount() {
    const g = this.game, p = g.player;
    if (this.racing || this.shift || this.derby) return;
    if (p.cash < 10) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Rental is 10 dollars' }); return; }
    g.bus.emit('cash', { amount: -10, reason: 'Velodrome rental' });
    this.racing = true; this.raceT = 0; this.nextGate = 0; this.speed = 0; this.offT = 0; this.lapT = 0; this.lapCount = 0; this.bestLap = 0;
    this.rx = GANTRY.x; this.rz = GANTRY.z - 2; this.yaw = Math.PI; // face north (-z) along the straight
    p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, this.trackInfo(this.rx, this.rz).y, this.rz));
    p.facing = this.yaw;
    this.bike.visible = true;
    g.bus.emit('toast', { big: 'BAYLINE VELODROME', small: 'W pedal · A/D steer · hold E to sprint · thread the 4 gates in order' });
  }

  private dismount(reason: string, pay: number, crash = false) {
    const g = this.game, p = g.player;
    this.racing = false; this.bike.visible = false; this.hud.style.opacity = '0';
    this.gantryLights.material = this.lightGreen;
    p.frozen = false; p.velocity.set(0, 0, 0);
    const sx = crash ? GANTRY.x : this.rx, sz = crash ? GANTRY.z - 2 : this.rz;
    p.teleport(new THREE.Vector3(sx, this.trackInfo(sx, sz).y, sz)); p.facing = crash ? Math.PI : this.yaw;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Velodrome gates' });
    if (crash) g.shake += 0.15;
    g.bus.emit('toast', { big: crash ? 'CRASHED ON THE TURN' : 'OFF THE TRACK', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateRace(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.dismount('Session over', 0); return; }
    this.raceT += dt;
    if (this.raceT >= RACE_TIME) { this.dismount('Gate time is up', 0); return; }
    const sprint = inp.down('KeyE');
    const want = inp.down('KeyW') ? (sprint ? 16.5 : 11) : inp.down('KeyS') ? -2.5 : 0;
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? 1.8 : 2.4) * dt);
    this.yaw += inp.axis('KeyA', 'KeyD') * 2.1 * dt * Math.min(1, Math.abs(this.speed) / 4 + 0.25) * (this.speed < 0 ? -1 : 1);
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    const info = this.trackInfo(this.rx, this.rz);
    const gy = info.y;
    if (Math.hypot(this.rx - CX, this.rz - CZ) > 52) { this.dismount('You left the velodrome', 0); return; }
    if (turnness(info.t) > 0.55 && this.speed > 14.5) { this.dismount('Too fast for the banked turn', 0, true); return; }
    if (Math.abs(info.off) > HALF_W + 1.6) {
      this.offT += dt;
      if (this.offT > 1.2) { this.dismount('Off the track surface', 0, true); return; }
    } else this.offT = 0;
    this.lapT += dt;
    if (this.nextGate < GATES.length) {
      const gt = GATES[this.nextGate];
      if (Math.abs(this.speed) > 3 && Math.hypot(this.rx - gt.x, this.rz - gt.z) < 3.5) {
        g.bus.emit('toast', { big: `${this.nextGate + 1}/4 ${gt.name}`, small: this.nextGate === 3 ? 'Last gate - finish strong!' : 'Next gate is gold' });
        this.nextGate++;
        if (this.nextGate >= GATES.length) {
          const pay = this.raceT < 60 ? 300 : this.raceT < 120 ? 250 : this.raceT < 180 ? 200 : 150;
          this.dismount('All four gates cleared', pay); return;
        }
      }
    }
    p.teleport(new THREE.Vector3(this.rx, gy, this.rz)); p.facing = this.yaw;
    this.bike.position.set(this.rx, gy + 0.05, this.rz);
    this.bike.rotation.set(0, this.yaw, info.lean * Math.min(1, Math.abs(this.speed) / 8));
    this.gantryLights.material = this.lightAmber;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(RACE_TIME - this.raceT));
      const line = `GATES ${this.nextGate}/4  ·  ${Math.floor(Math.abs(this.speed))} m/s  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${sprint ? '\nSPRINTING' : '\nW pedal · A/D steer · hold E to sprint'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  private startShift() {
    const g = this.game;
    if (this.racing || this.shift || this.derby) return;
    this.shift = true; this.shiftT = 0; this.shiftIdx = 0; this.holdT = 0;
    g.bus.emit('toast', { big: 'MARSHALLING SHIFT', small: 'Visit the 6 flag stations in order - hold E for 2 s at each' });
  }

  private endShift(reason: string, pay: number) {
    const g = this.game;
    this.shift = false; this.holdT = 0; this.hud.style.opacity = '0';
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Marshalled the velodrome' });
    g.bus.emit('toast', { big: 'SHIFT OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private spawnDerbyTargets() {
    for (const t of this.derbyTargets) if (t.v && this.game.vehicles.includes(t.v)) { try { this.game.removeVehicle(t.v); } catch { /* gone */ } }
    this.derbyTargets = [];
    DERBY_DEFS.forEach((d, i) => {
      try {
        const v = this.game.spawnVehicle(d[0], new THREE.Vector3(d[1], this.base + 0.9, d[2]), d[3], DERBY_COLORS[i % DERBY_COLORS.length]);
        v.input.handbrake = true; v.health = 100;
        this.derbyTargets.push({ v, hitT: 0, crushed: false });
      } catch { this.derbyTargets.push({ v: null, hitT: 0, crushed: false }); }
    });
  }

  private buildDerbyOverlay(v: Vehicle) {
    const s = v.spec, R = 1.05, rideH = s.fit.rideH, wheelY = -rideH + R;
    const positions: ReadonlyArray<readonly [number, number]> = [[s.wheelX, s.wheelZf], [-s.wheelX, s.wheelZf], [s.wheelXR, -s.wheelZr], [-s.wheelXR, -s.wheelZr]];
    const group = new THREE.Group(); this.derbyWheels = [];
    const tyreGeo = tint(flat(new THREE.CylinderGeometry(R, R, 0.55, 18).rotateZ(Math.PI / 2)), 0x111214);
    const hubGeo = tint(flat(new THREE.CylinderGeometry(0.45, 0.45, 0.6, 10).rotateZ(Math.PI / 2)), 0xffd23f);
    this.derbyGeos.push(tyreGeo, hubGeo);
    for (const [wx, wz] of positions) {
      const w = new THREE.Mesh(tyreGeo, this.sharedMat); w.position.set(wx, wheelY, wz); w.castShadow = false; group.add(w);
      const hub = new THREE.Mesh(hubGeo, this.sharedMat); hub.position.copy(w.position); group.add(hub);
      this.derbyWheels.push(w, hub);
    }
    const parts: THREE.BufferGeometry[] = [];
    for (const [wx, wz] of positions) parts.push(part(new THREE.BoxGeometry(1.5, 0.25, 2.6), wx, wheelY + R + 0.12, wz, 0, 0, 0, 0xd8121f));
    parts.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), -s.wheelX + 0.2, 1.7, -0.4, 0, 0, 0, 0x22262e));
    parts.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), s.wheelX - 0.2, 1.7, -0.4, 0, 0, 0, 0x22262e));
    parts.push(part(new THREE.BoxGeometry(s.wheelX * 2 - 0.4, 0.12, 0.12), 0, 2.25, -0.4, 0, 0, 0, 0x22262e));
    parts.push(part(new THREE.BoxGeometry(2.5, 0.7, 0.12), 0, 1.45, -s.wheelZr - 0.9, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.7, 2.2), -1.25, 1.45, -s.wheelZr - 0.9, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.7, 2.2), 1.25, 1.45, -s.wheelZr - 0.9, 0, 0, 0, 0x2456d6));
    const shell = mergeGeometries(parts, false);
    if (shell) { this.derbyGeos.push(shell); const m = new THREE.Mesh(shell, this.sharedMat); m.castShadow = false; group.add(m); }
    v.mesh.add(group); this.derbyOverlay = group;
  }

  private startDerby() {
    const g = this.game, p = g.player;
    if (this.derby || this.racing || this.shift) return;
    if (!this.open()) { g.bus.emit('toast', { big: 'DERBY CLOSED', small: 'Open 09:00-23:00' }); return; }
    if (p.cash < DERBY_COST) { g.bus.emit('toast', { big: 'NEED 15 DOLLARS', small: 'A monster-truck rental costs 15 dollars' }); return; }
    let v: Vehicle | null = null;
    try { v = g.spawnVehicle('truck', new THREE.Vector3(DERBY_SPAWN.x, this.base + 0.9, DERBY_SPAWN.z), 0, 0xd8121f); } catch { v = null; }
    if (!v) { g.bus.emit('toast', { big: 'NO TRUCKS AVAILABLE', small: 'Try again in a moment' }); return; }
    this.spawnDerbyTargets();
    if (this.derbyTargets.length !== DERBY_DEFS.length || !this.derbyTargets.every((t) => t.v)) {
      // A short spawn would make 5/5 impossible: take everything back, charge nothing.
      for (const t of this.derbyTargets) if (t.v && g.vehicles.includes(t.v)) { try { g.removeVehicle(t.v); } catch { /* gone */ } }
      this.derbyTargets = [];
      if (g.vehicles.includes(v)) { try { g.removeVehicle(v); } catch { /* gone */ } }
      g.bus.emit('toast', { big: 'NO TRUCKS AVAILABLE', small: 'Try again in a moment' }); return;
    }
    g.bus.emit('cash', { amount: -DERBY_COST, reason: 'Monster truck rental' });
    this.buildDerbyOverlay(v);
    this.monster = v; this.derby = true;
    this.derbyCrushes = 0; this.derbyFlips = 0; this.derbyT = 0; this.derbyWallT = 0; this.derbyFlipLatch = false; this.derbyAirT = 0; this.derbyWasAir = false;
    p.enter(v); v.input.handbrake = false;
    g.bus.emit('toast', { big: 'MONSTER TRUCK UP!', small: 'Crush 5 cars in 3 minutes. Flips pay 50, leaving the infield costs 10' });
  }

  private endDerby(big: string, bonus: number) {
    const g = this.game;
    if (!this.derby) return;
    this.derby = false; this.hud.style.opacity = '0';
    const v = this.monster; this.monster = null; this.derbyWheels = [];
    if (this.derbyOverlay && v) { try { v.mesh.remove(this.derbyOverlay); } catch { /* detached */ } }
    this.derbyOverlay = null;
    for (const geo of this.derbyGeos) geo.dispose();
    this.derbyGeos = [];
    if (v && g.player.vehicle === v) { try { g.player.exit(); } catch { /* already out */ } }
    if (v && g.vehicles.includes(v)) { try { g.removeVehicle(v); } catch { /* gone */ } }
    for (const t of this.derbyTargets) if (t.v && g.vehicles.includes(t.v)) { try { g.removeVehicle(t.v); } catch { /* gone */ } }
    this.derbyTargets = [];
    if (bonus > 0) g.bus.emit('cash', { amount: bonus, reason: 'Derby bonus' });
    g.bus.emit('toast', { big, small: (bonus > 0 ? `+${bonus} dollars. ` : '') + `${this.derbyCrushes} crushed, ${this.derbyFlips} flip${this.derbyFlips === 1 ? '' : 's'}` });
  }

  private resetDerbyToPit(v: Vehicle) {
    try {
      if (!v.body.isValid()) return;
      v.body.setTranslation({ x: DERBY_SPAWN.x, y: this.base + 0.9, z: DERBY_SPAWN.z }, true);
      v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
  }

  private updateDerby(dt: number) {
    const g = this.game, v = this.monster;
    if (!v || !g.vehicles.includes(v) || g.player.vehicle !== v) { if (this.derby) this.endDerby('Session over', 0); return; }
    this.derbyT += dt;
    for (const w of this.derbyWheels) w.rotation.x += v.speed * dt / 1.05;
    if (this.derbyT >= DERBY_TIME) {
      this.endDerby('TIME UP', 0);
      return;
    }
    for (const t of this.derbyTargets) {
      if (!t.v || t.crushed || !g.vehicles.includes(t.v)) continue;
      if (Math.hypot(v.position.x - t.v.position.x, v.position.z - t.v.position.z) < 3.4 && Math.abs(v.speed) > 3 && g.time >= t.hitT) {
        t.hitT = g.time + 0.8;
        t.v.health = Math.max(0, t.v.health - 40);
        const pay = 25 + Math.floor(Math.random() * 26);
        g.bus.emit('cash', { amount: pay, reason: 'Crush hit' });
        g.shake += 0.06;
        (g as any).fx?.emit?.('sparks', t.v.position.clone().setY(1.2), { count: 18, intensity: 1.2 });
        g.bus.emit('toast', { big: `CRUSH HIT +${pay}`, small: `Target at ${Math.max(0, Math.round(t.v.health))} health` });
        if (t.v.health <= 60) {
          t.crushed = true; this.derbyCrushes++;
          if (this.derbyCrushes >= DERBY_DEFS.length) {
            const bonus = 200 + Math.round((DERBY_TIME - this.derbyT) * 1.5);
            this.endDerby('DERBY CHAMPION!', bonus); return;
          }
          g.bus.emit('toast', { big: `CRUSHED ${this.derbyCrushes}/5`, small: 'Next target!' });
        }
      }
    }
    if (v.grounded === 0 && Math.abs(v.speed) > 3) { this.derbyAirT += dt; if (this.derbyAirT > 0.15) this.derbyWasAir = true; } else this.derbyAirT = 0;
    // Counts a flip that lands upside down too: the truck was airborne first.
    if (v.upright < 0.45 && this.derbyWasAir && !this.derbyFlipLatch) {
      this.derbyFlipLatch = true; this.derbyFlips++;
      g.bus.emit('cash', { amount: 50, reason: 'Ramp flip' });
      g.bus.emit('toast', { big: 'FLIP BONUS +50', small: 'Big air in the infield' });
    }
    if (v.upright > 0.85) { this.derbyFlipLatch = false; this.derbyWasAir = false; }
    const ex = (v.position.x - CX) / A, ez = (v.position.z - CZ) / B;
    if (ex * ex + ez * ez > 0.92 * 0.92 && Math.abs(v.speed) > 5 && g.time >= this.derbyWallT) {
      this.derbyWallT = g.time + 1.5;
      g.bus.emit('cash', { amount: -10, reason: 'Left the infield' });
      g.shake += 0.08;
      this.resetDerbyToPit(v);
      g.bus.emit('toast', { big: 'OFF THE INFIELD -10', small: 'Back to the pit. Stay inside the oval' });
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(DERBY_TIME - this.derbyT));
      const line = `CRUSHED ${this.derbyCrushes}/5  ·  FLIPS ${this.derbyFlips}  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left  ·  ${Math.round(Math.abs(v.speed) * 3.6)} km/h`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
      this.hud.style.opacity = '1';
    }
  }

  private updateShift(dt: number) {
    const g = this.game, p = g.player.position;
    this.shiftT += dt;
    if (this.shiftT >= SHIFT_TIME) { this.endShift('Shift time is up', 0); return; }
    const cur = STATIONS[this.shiftIdx];
    if (Math.hypot(p.x - cur.x, p.z - cur.z) < 3.2 && g.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0; this.shiftIdx++;
        g.bus.emit('toast', { big: `FLAG ${this.shiftIdx}/6`, small: this.shiftIdx >= 6 ? 'All stations marshalled!' : `Next: ${STATIONS[this.shiftIdx].name}` });
        if (this.shiftIdx >= 6) { const pay = this.shiftT < 90 ? 250 : this.shiftT < 180 ? 200 : 120; this.endShift('All stations done', pay); return; }
      }
    } else {
      if (this.holdT > 0) this.holdT = Math.max(0, this.holdT - dt * 2);
      for (let i = this.shiftIdx + 1; i < STATIONS.length; i++) {
        if (Math.hypot(p.x - STATIONS[i].x, p.z - STATIONS[i].z) < 2.4) { this.shiftIdx = 0; this.holdT = 0; g.bus.emit('toast', { big: 'OUT OF ORDER', small: 'Back to Flag 1' }); break; }
      }
    }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(SHIFT_TIME - this.shiftT));
      const line = `MARSHAL ${this.shiftIdx}/6  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left  ·  ${STATIONS[this.shiftIdx].name}${this.holdT > 0 ? `\nHOLDING ${Math.round(this.holdT / 2 * 100)}%` : '\nHold E at the flag'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  private scanSpectators(dt: number) {
    this.specAcc += dt; if (this.specAcc < 1) return; this.specAcc = 0;
    const cam = this.game.gfx.camera.position;
    const camD = Math.hypot(cam.x - CX, cam.z - CZ);
    const ride: any = this.game.player.vehicle ?? (this.game as any).flying ?? null;
    const rp = ride ? ride.position ?? ride.mesh?.position ?? ride.root?.position ?? ride.model?.group?.position ?? null : null;
    let near60 = camD < 60 || (rp ? Math.hypot(rp.x - CX, rp.z - CZ) < 60 : false);
    if (!near60) for (const s of SPECTATOR_SPOTS) { if (Math.hypot(cam.x - s.x, cam.z - s.z) < 60 || (rp && Math.hypot(rp.x - s.x, rp.z - s.z) < 60)) { near60 = true; break; } }
    let want = this.specFrozen;
    if (near60 || camD < 120) want = false; else if (camD > 150) want = true;
    if (want !== this.specFrozen) { this.specFrozen = want; this.spectators.visible = !want; }
  }

  private updateAmbient(dt: number, t: number) {
    const open = this.open();
    const real = this.racers.ready; this.riders.visible = open; this.bikes.visible = this.cranks.visible = open && real;
    if (!this.specFrozen) this.people.visible = open;
    if (!open) return;
    for (let i = 0; i < 12; i++) {
      const deriv = Math.sqrt((A * Math.sin(this.rPhase[i])) ** 2 + (B * Math.cos(this.rPhase[i])) ** 2);
      this.rPhase[i] += (this.rSpeed[i] * dt) / Math.max(1, deriv);
      const p = ellipsePoint(this.rPhase[i]);
      let nx = Math.cos(this.rPhase[i]) / A, nz = Math.sin(this.rPhase[i]) / B;
      const nl = Math.hypot(nx, nz); nx /= nl; nz /= nl;
      const ahead = ellipsePoint(this.rPhase[i] + 0.02);
      const yaw = Math.atan2(ahead.x - p.x, ahead.z - p.z);
      const gy = trackY(this.rPhase[i], this.rLane[i], this.base) + (real ? 0 : 1) * Math.abs(Math.sin(t * 7 + i * 1.3)) * 0.05;
      this.euler.set(0, yaw, -turnness(this.rPhase[i]) * 0.5, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(p.x + nx * this.rLane[i], gy, p.z + nz * this.rLane[i]);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.riders.setMatrixAt(i, this.mat); this.bikes.setMatrixAt(i, this.mat); this.racers.tilt(i, this.quat);
      this.pedal[i] = (this.pedal[i] + this.rSpeed[i] * dt / 6.2) % 1; this.racers.beat(i, this.pedal[i]); // 6.2 m a turn
      this.cranks.setMatrixAt(i, this.mat.multiply(this.turn.makeRotationX(this.pedal[i] * Math.PI * 2).setPosition(CRANK)));
    }
    this.bikes.instanceMatrix.needsUpdate = this.cranks.instanceMatrix.needsUpdate = true;
    this.riders.instanceMatrix.needsUpdate = true;
    if (this.specFrozen) return;
    for (let i = 0; i < 8; i++) {
      this.euler.set(0, SPECTATOR_SPOTS[i].yaw + Math.sin(t * 0.8 + i * 2.1) * 0.15, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(SPECTATOR_SPOTS[i].x, this.base + Math.abs(Math.sin(t * 2.2 + i * 1.7)) * (i < 2 ? 0.02 : 0.05), SPECTATOR_SPOTS[i].z);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    this.scanSpectators(dt);
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'BAYLINE VELODROME', small: 'Rent a bike at the clubhouse - thread the four gates' }); }
    if (!near && !this.racing && !this.shift && !this.derby) return;
    g.frameBlips.push({ x: CLUB.x, z: CLUB.z, color: '#ffb400', size: 1.4 });
    if (this.derby) g.frameBlips.push({ x: DERBY_POST.x, z: DERBY_POST.z, color: '#ff7a1a', size: 1.6 });
    if (this.shift) g.frameBlips.push({ x: STATIONS[this.shiftIdx].x, z: STATIONS[this.shiftIdx].z, color: '#ff3b30', size: 1.6 });
    this.flood.intensity = g.gfx.night * 110;
    if (this.derby) { this.updateDerby(dt); if (this.derby) { this.updateAmbient(dt, g.time); return; } }
    if (this.racing) { this.updateRace(dt); if (this.racing) { this.updateAmbient(dt, g.time); return; } }
    if (this.shift) { this.updateShift(dt); if (this.shift) { this.updateAmbient(dt, g.time); this.refreshFlags(); return; } }
    this.updateAmbient(dt, g.time);
    this.refreshFlags();
    if (!this.open() || g.player.vehicle || g.dead) {
      const nearEntrance = Math.hypot(p.x - CLUB.x, p.z - CLUB.z) <= 12 || Math.hypot(p.x - GANTRY.x, p.z - GANTRY.z) <= 12 || Math.hypot(p.x - DERBY_POST.x, p.z - DERBY_POST.z) <= 12;
      this.setHint(!this.open() && nearEntrance ? 'VELODROME CLOSED - OPENS 09:00' : '');
      return;
    }
    // One prompt: offer the nearest start only (clubhouse, marshal post, derby).
    this.setHint('');
    const dClub = Math.hypot(p.x - CLUB.x, p.z - CLUB.z);
    const dPost = Math.min(Math.hypot(p.x - 552, p.z - CZ), Math.hypot(p.x - 598, p.z - CZ));
    const dDerby = Math.hypot(p.x - DERBY_POST.x, p.z - DERBY_POST.z);
    const offer = (g as any).interact?.offer;
    if (typeof offer !== 'function') {
      this.setHint(dDerby < 4.5 ? 'E - Monster truck derby (15 dollars)' : dClub < 3.5 ? 'E - Rent a bike (10 dollars)' : dPost < 3 ? 'E - Start a marshalling shift (5 min)' : '');
      if (g.input.pressed('KeyE')) { if (dDerby < 4.5) this.startDerby(); else if (dClub < 3.5) this.mount(); else if (dPost < 3) this.startShift(); }
      return;
    }
    if (dDerby < 4.5 && dDerby <= dClub && dDerby <= dPost) offer({ id: 'velodrome-derby', x: DERBY_POST.x, y: this.base + 1, z: DERBY_POST.z, r: 4.5, priority: 4, label: 'Monster Truck Derby - 15 dollars, crush 5 cars', act: () => this.startDerby() });
    else if (dClub < 3.5 && dClub <= dPost) offer({ id: 'velodrome-bike', x: CLUB.x, y: this.base + 1, z: CLUB.z, r: 3.5, priority: 3, label: 'Rent a bike - 10 dollars, thread the 4 gates', act: () => this.mount() });
    else if (dPost < 3) offer({ id: 'velodrome-shift', x: Math.hypot(p.x - 552, p.z - CZ) <= Math.hypot(p.x - 598, p.z - CZ) ? 552 : 598, y: this.base + 1, z: CZ, r: 3, priority: 3, label: 'Marshalling shift - 5 min, visit 6 flags', act: () => this.startShift() });
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
}
