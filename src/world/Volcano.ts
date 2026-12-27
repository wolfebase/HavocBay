// clearing: 66
/**
 * S129 - Cinder Peak, the volcano (was "The Fortuna Volcano" on the island runway). It stands on the level plot at (2100, 450) in the
 * eastern country, 110 m from Eastwatch Road: a 24 m basalt cone with ash streaks, lava runs and a glowing crater, solid to walk on. A
 * camp with guides and hikers sits at its north-east foot; a rope trail winds
 * up the flank in 6 ledges. Press E at the camp (20 dollars, 07:00-19:00) to
 * climb: W moves, A/D shift across the trail, and 3 ash vents fire in rotation
 * every 8 s — standing on the vent side resets you to the last ledge. At the
 * rim, hold E for 2 s at 3 obsidian pieces for 150-400 dollars. A vent
 * eruption every 6 real minutes lights the crater for 30 s and pays 25 dollars
 * to anyone on the climb. One merged static mesh (cone + ledges + camp),
 * one hiker InstancedMesh, one vent-lamp InstancedMesh, one Points mote
 * pool and one lava mesh: 3 materials created in this file.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 2100, CZ = 450, MAX_DIST = 600;
const BREATH_CYCLE = 6, BREATH_OUT = 3.5, HELD_COST = 10;
const OPEN = 7, CLOSE = 19, CLIMB_COST = 20, DRINK_COST = 8, HOLD = 2;
const CAMP = { x: CX + 36, z: CZ - 34 };
const STOVE = { x: CX + 38, z: CZ - 30 };
const CONE_R = 44, CONE_H = 24, RIM_R = 13, FLOOR = 18.5;

/** height of the mountain above its foot: a slope that steepens to a ragged rim, gullies down the flanks, a crater inside */
function surf(dx: number, dz: number): number {
  const d = Math.hypot(dx, dz), a = Math.atan2(dz, dx);
  const rim = RIM_R + 1.1 * Math.sin(a * 3 + 1) + 0.6 * Math.sin(a * 7), top = CONE_H + 1.3 * Math.sin(a * 2 + 0.6) + 0.8 * Math.sin(a * 5 + 2);
  if (d < rim) { const k = Math.min(1, Math.max(0, (d - rim * 0.62) / (rim * 0.38))); return FLOOR + (top - FLOOR) * k * k; }
  const foot = CONE_R + 2 * Math.sin(a * 4 + 0.5) + 1.2 * Math.sin(a * 9), u = Math.max(0, (foot - d) / (foot - rim));
  const gully = (Math.sin(a * 11 + d * 0.05) + 0.6 * Math.sin(a * 23 + 1.3 - d * 0.08) + 0.4 * Math.sin(d * 0.9 + a * 6)) * 0.75 * Math.min(1, 4 * u * (1 - u));
  return Math.max(0, top * Math.pow(u, 1.45) + gully);
}

// rope-trail ledges: x, z, height above the foot (all on the mountain's surface)
const LEDGES: { x: number; z: number; y: number }[] = [];
for (let i = 0; i < 7; i++) {
  const a = -0.95 - i * 0.5, d = 42 - i * 4.65, x = Math.cos(a) * d, z = Math.sin(a) * d;
  LEDGES.push({ x: CX + x, z: CZ + z, y: surf(x, z) + 0.35 });
}
const OBSIDIAN: { x: number; z: number; y: number }[] = [[0, -6], [6, 3], [-6, 3]].map(([x, z]) => ({ x: CX + x, z: CZ + z, y: FLOOR + 0.1 }));
const POOLS: { x: number; z: number }[] = [{ x: CX, z: CZ + 0.5 }, { x: CX + 3.4, z: CZ - 4 }, { x: CX - 4.6, z: CZ - 2.2 }];
// vent i fires at ledge VENTS[i].ledge, offset laterally by VENTS[i].side metres
const VENTS: { ledge: number; side: number }[] = [
  { ledge: 2, side: -3 }, { ledge: 4, side: 3 }, { ledge: 5, side: -3 },
];
const PERSON_HEX = [0xe25822, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0x26c6d9];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len)));
  g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0);
  parts.push(tint(flat(head), 0xf0c8a0));
  const pack = new THREE.BoxGeometry(0.42, 0.5, 0.24); pack.translate(0, 1.1, -0.34);
  parts.push(tint(flat(pack), 0x8a6a3a));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0);
    parts.push(tint(flat(leg), 0x2456d6));
  }
  return mergeGeometries(parts, false)!;
}

function heldMsg(penalty: number, out: boolean, pct: number, firing: number): string {
  if (penalty > 0) return `HELD BREATH ${Math.ceil(penalty)}s — wait for the pool to breathe out`;
  return `CLIMB ${pct}% · ${out ? 'BREATH OUT — CLIMB!' : 'BREATH HELD — WAIT'}${firing >= 0 ? ` · VENT ${firing + 1} FIRING` : ''}\nW climb · A/D shift · or tap the prompt`;
}
export class Volcano implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private live = new THREE.Group(); // camp hut, ledges and hikers: only while a climb is live
  private frontRing!: InstHandle;
  private hikers!: THREE.InstancedMesh;
  private motes!: THREE.Points;
  private motePos = new Float32Array(120 * 3);
  private motePool = new Uint8Array(120);
  private moteAge = new Float32Array(120);
  private lavaMat!: THREE.MeshStandardMaterial;
  private moteMat!: THREE.PointsMaterial;
  private ventLamps!: THREE.InstancedMesh;
  private lampScale = new Float32Array(3);
  private lastLavaEmissive = -1; private lastLampI = -1;
  private hwx = new Float32Array(6).fill(-999); private hwz = new Float32Array(6).fill(-999);
  private hwy = new Float32Array(6).fill(-999); private wyaw = new Float32Array(6).fill(-999);
  private readonly vcMat = mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide });
  private lamp!: THREE.PointLight;
  private car: Vehicle | null = null;
  private mountainCol: unknown = null;
  private base = 4;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = '';
  private wasVisible = false; private wasOpen = false; private announced = false;
  private hx = new Float32Array(6); private hz = new Float32Array(6);
  private hyaw = new Float32Array(6); private hphase = new Float32Array(6);
  private htx = new Float32Array(6); private htz = new Float32Array(6);
  private mode: 'none' | 'climb' | 'collect' = 'none';
  private climbT = 0; private offset = 0; private hold = 0; private obsIdx = 0;
  private ventElapsed = 0; private ventGrace = 0; private climbAnnounced = false;
  private eruptIn = 240; private eruptLeft = 0; private eruptPaid = false;
  private drinkCd = 0; private collected = 0; private eruptions = 0;
  private breathT = 0; private heldPenalty = 0; private climbHeld = false; private pendingClean = false; private cleanAsc = 0;
  private segLen: number[] = []; private segCum: number[] = []; private pathLen = 1;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).volcano = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* pad fallback */ }
    for (let i = 0; i < LEDGES.length - 1; i++) {
      const a = LEDGES[i], b = LEDGES[i + 1];
      this.segLen.push(Math.hypot(b.x - a.x, b.z - a.z, b.y - a.y));
    }
    this.segCum = [0]; for (const l of this.segLen) this.segCum.push(this.segCum[this.segCum.length - 1] + l);
    this.pathLen = this.segCum[this.segCum.length - 1];
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    try { game.hud.region('bc').appendChild(this.hint); } catch { document.body.appendChild(this.hint); }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(20,8,6,.72);border:2px solid #ff7a1a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;text-align:center;white-space:pre';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.live.name = 'volcano-live'; this.live.visible = false;
    this.group.add(this.live);
    this.buildKit();
    this.buildFront();
    this.hikers = new THREE.InstancedMesh(personGeometry(), this.vcMat, 6);
    this.hikers.name = 'volcano-hikers'; this.hikers.frustumCulled = false;
    this.hikers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const rng = mulberry32(1990);
    for (let i = 0; i < 6; i++) {
      this.hx[i] = CAMP.x - 8 + rng() * 18; this.hz[i] = CAMP.z - 6 + rng() * 14;
      this.htx[i] = this.hx[i]; this.htz[i] = this.hz[i];
      this.hyaw[i] = rng() * Math.PI * 2; this.hphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(PERSON_HEX[i % PERSON_HEX.length]); this.hikers.setColorAt(i, this.tmp);
    }
    if (this.hikers.instanceColor) this.hikers.instanceColor.needsUpdate = true;
    this.live.add(this.hikers);
    this.folk = dressPeople(this.hikers, 'casual', { trial: true, owner: this.hikers });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.motePos, 3));
    for (let i = 0; i < 120; i++) {
      this.motePool[i] = i % POOLS.length; this.moteAge[i] = Math.random() * 5;
      this.resetMote(i, this.moteAge[i]);
    }
    this.moteMat = new THREE.PointsMaterial({ color: 0xffa040, size: 0.35, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending });
    this.motes = new THREE.Points(geo, this.moteMat);
    this.motes.name = 'volcano-ember-motes'; this.motes.frustumCulled = false;
    this.group.add(this.motes);
    this.lamp = new THREE.PointLight(0xffc080, 0, 70, 1.6);
    this.lamp.position.set(CAMP.x, this.base + 4, CAMP.z); this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  // Camp gate sign + ring; the merged static mesh (cone, ledges, camp) is always in this.group, hikers live in this.live.
  private buildFront() {
    const b = this.base;
    props.add(this.group, 'sign', { x: CAMP.x - 7, y: b, z: CAMP.z + 5, rotY: -0.8, text: 'VOLCANO', color: 0xe86a4a });
    this.frontRing = inst.add('ring', { x: CAMP.x - 2, y: b + 0.1, z: CAMP.z + 4, scale: 2.5, color: 0xe86a4a, owner: this.group });
  }
  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CAMP.x - 14, this.base + 0.9, CAMP.z + 8), -0.8, 0xe25822);
      this.car.input.handbrake = true;
    } catch { /* parked car is dressing only */ }
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
  }
  busy() { return this.mode !== 'none'; }
  private breathOut(pool = 0) { return ((this.breathT + pool * 2) % BREATH_CYCLE) < BREATH_OUT; }
  private breathStrength() { const p = this.breathT % BREATH_CYCLE; return p < BREATH_OUT ? 1 - (p / BREATH_OUT) * 0.3 : 0.25; }

  debug() {
    return { active: this.mode !== 'none', visible: this.group.visible, hikers: 6, climbing: this.mode === 'climb',
      mode: this.mode, obsidian: this.collected, hold: +this.hold.toFixed(2), open: this.wasOpen,
      eruption: this.eruptLeft > 0, vent: Math.floor(this.ventElapsed / 8) % 3, breathOut: this.breathOut(), heldPenalty: this.heldPenalty, cleanAsc: this.cleanAsc };
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ } return this.base; }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    parts.push(this.mountainGeo()); // cone folds into the one static mesh below
    // obsidian rocks on the ash field at the foot
    const rng = mulberry32(4242);
    for (let i = 0; i < 12; i++) {
      const a = rng() * Math.PI * 2, r = 44 + rng() * 11, x = Math.cos(a) * r, z = Math.sin(a) * r;
      parts.push(part(new THREE.OctahedronGeometry(0.7 + rng() * 0.7, 0), CX + x, b + surf(x, z) + 0.3, CZ + z, rng() * 3, rng() * 3, rng() * 3, 0x1c1424));
    }
    // rope trail: posts + rope beams between ledges, ledge platforms
    for (let i = 0; i < LEDGES.length; i++) {
      const L = LEDGES[i];
      parts.push(part(new THREE.BoxGeometry(1.6, 0.5, 1.6), L.x, b + L.y - 0.25, L.z, 0, 0, 0, 0x7a6250));
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 1.8, 6), L.x + 0.8, b + L.y + 0.7, L.z, 0, 0, 0, 0x8a8f96));
      if (i < LEDGES.length - 1) {
        const n = LEDGES[i + 1];
        parts.push(beam(L.x + 0.8, b + L.y + 1.5, L.z, n.x + 0.8, b + n.y + 1.5, n.z, 0.05, 0xd8c9a0));
      }
    }
    // timber summit camp front: deck, gabled hut with coral-tin roof facing the crater, stove hut
    const ry = -0.81;
    parts.push(part(new THREE.BoxGeometry(13, 0.35, 7), CAMP.x, b + 0.17, CAMP.z, 0, ry, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(9, 2.4, 0.25), CAMP.x - 3.2, b + 1.5, CAMP.z - 2.2, 0, ry, 0, 0x7a5230));
    parts.push(part(new THREE.BoxGeometry(9, 2.4, 0.25), CAMP.x + 3.2, b + 1.5, CAMP.z + 2.2, 0, ry, 0, 0x7a5230));
    parts.push(part(new THREE.BoxGeometry(0.25, 2.4, 4.4), CAMP.x - 3.4, b + 1.5, CAMP.z, 0, ry, 0, 0x6b4530));
    parts.push(part(new THREE.BoxGeometry(9.6, 0.25, 3.4), CAMP.x - 1.6, b + 3.15, CAMP.z - 1.15, 0.55, ry, 0, 0xe86a4a));
    parts.push(part(new THREE.BoxGeometry(9.6, 0.25, 3.4), CAMP.x + 1.6, b + 3.15, CAMP.z + 1.15, -0.55, ry, 0, 0xe86a4a));
    parts.push(part(new THREE.BoxGeometry(9.6, 0.18, 0.3), CAMP.x, b + 3.55, CAMP.z, 0, ry, 0, 0xf2b705));
    for (const s of [-4.2, 4.2]) parts.push(part(new THREE.CylinderGeometry(0.14, 0.16, 3.1, 6), CAMP.x + s * Math.cos(ry), b + 1.55, CAMP.z + s * Math.sin(ry), 0, 0, 0, 0x5d3f24));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.9, 1.1), CAMP.x + 1.2, b + 0.85, CAMP.z + 2.4, 0, ry, 0, 0x6b5232));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.9, 1.1), STOVE.x, b + 0.45, STOVE.z, 0, 0.4, 0, 0x6b5232));
    parts.push(part(new THREE.BoxGeometry(2.6, 1.6, 2.2), STOVE.x - 1.4, b + 0.8, STOVE.z - 1.2, 0, 0.4, 0, 0x7a5230));
    parts.push(part(new THREE.BoxGeometry(3.1, 0.22, 2.7), STOVE.x - 1.4, b + 1.9, STOVE.z - 1.2, 0, 0.4, 0, 0xe86a4a));
    parts.push(part(new THREE.CylinderGeometry(0.28, 0.28, 0.7, 8), STOVE.x, b + 1.25, STOVE.z, 0, 0, 0, 0x555b66));
    parts.push(part(new THREE.CylinderGeometry(0.2, 0.24, 1.6, 8), STOVE.x - 1.4, b + 2.6, STOVE.z - 1.2, 0, 0, 0, 0x3a3f48));
    parts.push(part(new THREE.SphereGeometry(0.22, 8, 6), STOVE.x, b + 1.7, STOVE.z, 0, 0, 0, 0xff8a2a));
    parts.push(part(new THREE.BoxGeometry(1.2, 1.2, 1.2), CAMP.x + 3, b + 0.6, CAMP.z + 3, 0, 0.2, 0, 0x9c7a44));
    // 3 vent cones on the trail (tips glow orange via separate ventGlow sphere)
    for (const v of VENTS) {
      const L = LEDGES[v.ledge];
      parts.push(part(new THREE.ConeGeometry(1.1, 2.2, 8), L.x, b + L.y + 1.1, L.z, 0, 0, 0, 0x2e2320));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, this.vcMat);
    kit.name = 'volcano-kit'; kit.frustumCulled = false; kit.castShadow = kit.receiveShadow = true;
    this.group.add(kit);
    // lava pools: one merged mesh, dynamic basic material for eruption glow
    const lava: THREE.BufferGeometry[] = [];
    for (const p of POOLS) lava.push(part(new THREE.CircleGeometry(2.4, 14), p.x, b + FLOOR + 0.1, p.z, -Math.PI / 2, 0, 0, 0xffffff));
    lava.push(...this.lavaRuns());
    this.lavaMat = mats.unique({ color: 0x2a0d04, emissive: 0xff5500, emissiveIntensity: 1, roughness: 0.6 });
    const lavaMesh = new THREE.Mesh(mergeGeometries(lava, false)!, this.lavaMat);
    lavaMesh.name = 'volcano-lava'; lavaMesh.frustumCulled = false;
    this.group.add(lavaMesh);
    // vent lamps: one InstancedMesh on the glow material; matrices rewritten only when the quantized pulse changes
    this.ventLamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.55, 10, 8), this.lavaMat, VENTS.length);
    this.ventLamps.name = 'volcano-vent-lamps'; this.ventLamps.frustumCulled = false;
    this.ventLamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    VENTS.forEach((v, i) => {
      const L = LEDGES[v.ledge];
      this.pos.set(L.x, b + L.y + 2.4, L.z); this.quat.identity(); this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl); this.ventLamps.setMatrixAt(i, this.mat);
      this.lampScale[i] = 1;
    });
    this.ventLamps.instanceMatrix.needsUpdate = true;
    this.group.add(this.ventLamps);
  }

  /** the drawn and walkable mountain: rings of 80 points, dark basalt, pale ash streaks, a red rim. Returns merge-ready (non-indexed) geometry; the collider is built from the indexed source first. */
  private mountainGeo(): THREE.BufferGeometry {
    const N = 80, D = [0, 4, 8, 10, 11.5, 13, 14.5, 16.5, 19, 22, 25, 28.5, 32, 36, 40, 44, 48], n = D.length, b = this.base;
    const pos = new Float32Array(n * N * 3), col = new Float32Array(n * N * 3), idx: number[] = [], c = new THREE.Color(), q = new THREE.Color();
    for (let j = 0; j < n; j++) for (let i = 0; i < N; i++) {
      const a = ((i + (j % 2) * 0.5) / N) * Math.PI * 2, d = D[j] * (1 + 0.03 * Math.sin(i * 12.9 + j * 7.1)), x = Math.cos(a) * d, z = Math.sin(a) * d, y = surf(x, z), k = (j * N + i) * 3;
      pos[k] = CX + x; pos[k + 1] = b + (y > 0.02 ? y : -0.4); pos[k + 2] = CZ + z;
      const grain = 0.5 + 0.5 * Math.sin(i * 78.2 + j * 37.7), streak = Math.max(0, Math.sin(a * 13 + Math.sin(d * 0.3)) * 0.7 + Math.sin(a * 29 + 2) * 0.5 - 0.35);
      c.setHex(0x2b2624).lerp(q.setHex(0x4a423d), grain * 0.6).lerp(q.setHex(0x9b948c), Math.min(0.7, streak) * Math.min(1, y / 9));
      if (y < 2.5 && d > RIM_R) c.lerp(q.setHex(0x5d5a42), 0.6 * (1 - y / 2.5)); // dust and grass at the foot
      const hot = 1 - Math.min(1, Math.abs(d - 12) / 4.5); if (hot > 0) c.lerp(q.setHex(0xb8321a), hot * (0.45 + 0.4 * grain));
      col[k] = c.r; col[k + 1] = c.g; col[k + 2] = c.b;
      if (j < n - 1) { const i1 = (i + 1) % N, p = j * N + i, s = j * N + i1, u = p + N, v = s + N; if (j % 2) idx.push(p, s, v, p, v, u); else idx.push(p, s, u, s, v, u); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
    try { this.mountainCol = this.game.world.createCollider(RAPIER.ColliderDesc.trimesh(pos, new Uint32Array(idx)).setFriction(1)); } catch { /* drawn only */ }
    return g.toNonIndexed();
  }
  /** the glowing crater edge and four lava runs down the flanks, lying on the surface */
  private lavaRuns(): THREE.BufferGeometry[] {
    const out: THREE.BufferGeometry[] = [], at = (x: number, z: number, up: number) => [CX + x, this.base + surf(x, z) + up, CZ + z];
    const strip = (L: number[][], R: number[][]) => {
      const v: number[] = []; for (let i = 0; i < L.length - 1; i++) v.push(...L[i], ...L[i + 1], ...R[i], ...R[i], ...L[i + 1], ...R[i + 1]);
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(v), 3)); g.computeVertexNormals(); out.push(tint(g, 0xffffff));
    };
    for (const [a0, len] of [[0.7, 17], [2.3, 24], [3.9, 14], [5.75, 20]]) {
      const L: number[][] = [], R: number[][] = [];
      for (let k = 0; k <= 24; k++) { const f = k / 24, d = 12.5 + f * len, a = a0 + 0.09 * Math.sin(d * 0.35), w = (0.75 * (1 - f) + 0.12) / d; L.push(at(Math.cos(a - w) * d, Math.sin(a - w) * d, 0.45)); R.push(at(Math.cos(a + w) * d, Math.sin(a + w) * d, 0.45)); }
      strip(R, L);
    }
    return out;
  }

  private resetMote(i: number, age: number) {
    const p = POOLS[this.motePool[i]];
    this.motePos[i * 3] = p.x + (Math.random() - 0.5) * 5;
    this.motePos[i * 3 + 1] = this.base + FLOOR + 0.2 + age * (this.eruptLeft > 0 ? 3 : 1.3);
    this.motePos[i * 3 + 2] = p.z + (Math.random() - 0.5) * 5;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    if (text === this.lastHud) return;
    this.lastHud = text; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0';
  }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${what} costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what });
    return true;
  }
  private drink() {
    if (this.drinkCd > 0) return;
    if (this.charge(DRINK_COST, 'hot drink')) {
      this.game.player.health = Math.min(100, this.game.player.health + 20); this.drinkCd = 30;
      this.game.bus.emit('toast', { big: 'HOT DRINK', small: '+20 HP' });
    }
  }
  private startClimb() {
    if (!this.charge(CLIMB_COST, 'volcano climb')) return;
    this.mode = 'climb'; this.climbT = 0; this.offset = 0; this.ventGrace = 1.5; this.climbAnnounced = false;
    this.heldPenalty = 0; this.climbHeld = false; this.pendingClean = false;
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'BREATH CLIMB!', small: 'Climb only while the lava breathes out — held breath costs 10 s' });
  }
  private endMode(reason: string, pay: number, respawn = true) {
    const p = this.game.player;
    this.mode = 'none'; this.hold = 0; this.obsIdx = 0;
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawn) p.teleport(new THREE.Vector3(CAMP.x + 2, this.base, CAMP.z + 2));
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'volcano obsidian' });
    this.game.bus.emit('toast', { big: reason, small: pay > 0 ? `+${pay} dollars` : 'No pay' });
    this.setHud('');
  }
  private pathPoint(t: number, out: THREE.Vector3) {
    const d = Math.max(0, Math.min(this.pathLen - 0.001, t));
    let i = 0; while (i < this.segCum.length - 2 && d > this.segCum[i + 1]) i++;
    const k = (d - this.segCum[i]) / Math.max(0.001, this.segLen[i]);
    const a = LEDGES[i], b = LEDGES[i + 1];
    out.set(a.x + (b.x - a.x) * k, this.base + a.y + (b.y - a.y) * k, a.z + (b.z - a.z) * k);
    // lateral offset perpendicular to the segment
    const dx = b.x - a.x, dz = b.z - a.z, dl = Math.hypot(dx, dz) || 1;
    out.x += (-dz / dl) * this.offset; out.z += (dx / dl) * this.offset;
    out.y = this.base + surf(out.x - CX, out.z - CZ) + 0.35; // on the rock, never inside it
    return out;
  }
  private segAt(d: number) {
    let i = 0; while (i < this.segCum.length - 2 && d > this.segCum[i + 1]) i++;
    return i;
  }
  private updateClimb(dt: number) {
    const g = this.game;
    if (this.ventGrace > 0) this.ventGrace -= dt;
    if (this.heldPenalty > 0) this.heldPenalty = Math.max(0, this.heldPenalty - dt);
    const out = this.breathOut();
    const want = g.input.down('KeyW');
    if (want && !out && this.heldPenalty <= 0) {
      this.heldPenalty = HELD_COST; this.climbHeld = true;
      g.shake = Math.max(g.shake, 0.03);
      g.bus.emit('toast', { big: 'HELD BREATH!', small: `10 s lost — climb only on the breath` });
    }
    if (want && out && this.heldPenalty <= 0) this.climbT = Math.min(this.pathLen, this.climbT + 5.2 * dt);
    this.offset += g.input.axis('KeyA', 'KeyD') * 4.5 * dt;
    this.offset = Math.max(-3.2, Math.min(3.2, this.offset));
    const p = this.pos; this.pathPoint(this.climbT, p);
    g.player.teleport(new THREE.Vector3(p.x, p.y, p.z));
    const si = this.segAt(this.climbT);
    if (si < this.segLen.length) g.player.facing = Math.atan2(LEDGES[si + 1].x - LEDGES[si].x, LEDGES[si + 1].z - LEDGES[si].z);
    // vents fire only while their own lava pool breathes out
    this.ventElapsed += dt;
    let firing = -1;
    for (let i = 0; i < VENTS.length; i++) {
      const v = VENTS[i];
      if (!this.breathOut(i)) continue;
      if (this.climbT >= this.segCum[v.ledge] - 1.5 && this.climbT <= this.segCum[v.ledge] + this.segLen[v.ledge] + 1.5) {
        firing = i;
        if (this.ventGrace <= 0 && Math.sign(this.offset) === Math.sign(v.side) && Math.abs(this.offset) > 1.2) {
          this.climbT = Math.max(0, this.segCum[Math.max(0, v.ledge - 1)]);
          this.ventGrace = 1.5; g.shake = Math.max(g.shake, 0.03);
          g.bus.emit('toast', { big: 'ASH VENT!', small: 'Blasted back to the last ledge — shift across the trail' });
        }
        break;
      }
    }
    if (!g.player.vehicle && !g.dead) {
      (g as any).interact?.offer({
        id: 'volcano-breath-climb', x: p.x, y: p.y, z: p.z, r: 4, priority: 5,
        label: out && this.heldPenalty <= 0 ? 'Climb on the breath' : `Held breath — ${Math.ceil(Math.max(this.heldPenalty, 1))}s`,
        act: () => {
          if (this.mode !== 'climb' || this.heldPenalty > 0) return;
          if (!this.breathOut()) { this.heldPenalty = HELD_COST; this.climbHeld = true; return; }
          this.climbT = Math.min(this.pathLen, this.climbT + 1.6);
        },
      });
    }
    if (this.eruptLeft > 0 && !this.eruptPaid) { this.eruptPaid = true; this.endMode('ERUPTION BONUS!', 25, false); this.mode = 'climb'; g.player.frozen = true; return; }
    const pct = Math.round((this.climbT / this.pathLen) * 100);
    this.setHud(heldMsg(this.heldPenalty, out, pct, firing));
    if (this.climbT >= this.pathLen - 0.01) {
      this.mode = 'collect'; this.obsIdx = 0; this.hold = 0; this.collected = 0;
      this.pendingClean = !this.climbHeld;
      g.bus.emit('toast', { big: 'SUMMIT RIM!', small: 'Hold E for 2 s at each obsidian piece' });
    }
  }
  private bankCrater() {
    let pay = 150 + Math.floor(Math.random() * 251);
    if (this.pendingClean) { this.cleanAsc++; pay += PAY.job; this.game.hud.toast('CLEAN ASCENT!', `+${PAY.job} dollars bonus · ${this.cleanAsc} clean`); }
    this.pendingClean = false;
    this.endMode('SUMMIT CLEAR!', pay);
  }
  private updateCollect(dt: number) {
    const g = this.game;
    if (this.obsIdx >= OBSIDIAN.length) { this.bankCrater(); return; }
    const o = OBSIDIAN[this.obsIdx];
    g.player.teleport(new THREE.Vector3(o.x, this.base + o.y, o.z));
    if (this.eruptLeft > 0 && !this.eruptPaid) { this.eruptPaid = true; this.endMode('ERUPTION BONUS!', 25, false); this.mode = 'collect'; g.player.frozen = true; }
    if (g.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD) {
        this.hold = 0; this.obsIdx++; this.collected++;
        g.bus.emit('toast', { big: 'OBSIDIAN!', small: `${this.collected} of 3` });
        if (this.obsIdx >= OBSIDIAN.length) this.bankCrater();
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.setHud(`OBSIDIAN ${this.collected}/3  ·  HOLD E ${this.hold.toFixed(1)}/${HOLD}s`);
  }
  private updateHikers(dt: number, t: number) {
    let dirty = false;
    for (let i = 0; i < 6; i++) {
      const dx = this.htx[i] - this.hx[i], dz = this.htz[i] - this.hz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || Math.random() < 0.003) {
        const a = Math.random() * Math.PI * 2, r = 12 + Math.random() * 12;
        this.htx[i] = CAMP.x + Math.cos(a) * r; this.htz[i] = CAMP.z + Math.sin(a) * r * 0.7;
        continue;
      }
      const step = Math.min(d, 1.1 * dt);
      this.hx[i] += (dx / d) * step; this.hz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz);
      let dy = want - this.hyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.hyaw[i] += dy * Math.min(1, 4 * dt);
      this.euler.set(0, this.hyaw[i], 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.hx[i], this.ground(this.hx[i], this.hz[i]) + Math.abs(Math.sin(t * 5 + this.hphase[i])) * 0.04, this.hz[i]);
      if (Math.abs(this.hx[i] - this.hwx[i]) > 0.001 || Math.abs(this.hz[i] - this.hwz[i]) > 0.001 || Math.abs(this.pos.y - this.hwy[i]) > 0.001 || Math.abs(this.hyaw[i] - this.wyaw[i]) > 0.001) {
        this.hwx[i] = this.hx[i]; this.hwz[i] = this.hz[i]; this.hwy[i] = this.pos.y; this.wyaw[i] = this.hyaw[i];
        this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
        this.hikers.setMatrixAt(i, this.mat); dirty = true;
      }
    }
    if (dirty) this.hikers.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 300) {
      // Hide only when the ride is also > 60 m away (camera > 300 m already implies > 60 m).
      const ride: any = this.game.player.vehicle ?? (this.game as any).flying;
      const rp = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
      if ((!rp || Math.hypot(rp.x - CX, rp.z - CZ) > 60) && this.wasVisible) { this.wasVisible = false; this.group.visible = false; this.setHint(''); }
      return;
    }
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= MAX_DIST;
    if (!this.wasVisible) { this.wasVisible = true; this.group.visible = true; }
    this.wasOpen = g.gfx.timeOfDay >= OPEN && g.gfx.timeOfDay < CLOSE;
    if (this.drinkCd > 0) this.drinkCd -= dt;
    // eruption cycle every 6 real minutes
    if (this.eruptLeft > 0) {
      this.eruptLeft -= dt;
      if (this.eruptLeft <= 0) this.eruptIn = 360;
    } else {
      this.eruptIn -= dt;
      if (this.eruptIn <= 0) {
        this.eruptLeft = 30; this.eruptPaid = false; this.eruptions++;
        g.bus.emit('toast', { big: 'VENT ERUPTION!', small: 'The crater lights orange for 30 s — be on the climb for a bonus' });
        if (near) g.shake = Math.max(g.shake, 0.02);
      }
    }
    if (!near) { if (this.mode !== 'none') this.endMode('Left the volcano', 0); return; }
    const liveWant = this.mode !== 'none';
    if (this.live.visible !== liveWant) this.live.visible = liveWant;
    if (this.mode !== 'none') this.ensureCar(); else this.removeCar();
    if (this.mode !== 'none') this.updateHikers(dt, g.time);
    this.breathT += dt;
    const emissive = (this.eruptLeft > 0 ? 2.4 : 0.7 + this.breathStrength() * 1.4) * (1 + Math.sin(g.time * 2.2) * 0.08);
    if (Math.abs(emissive - this.lastLavaEmissive) > 0.001) { this.lastLavaEmissive = emissive; this.lavaMat.emissiveIntensity = emissive; }
    let lampDirty = false;
    for (let i = 0; i < VENTS.length; i++) {
      const s = Math.round(((this.breathOut(i) ? 1.5 + Math.sin(g.time * 6 + i * 2.1) * 0.35 : 0.7)) * 10) / 10;
      if (s === this.lampScale[i]) continue;
      this.lampScale[i] = s;
      const L = LEDGES[VENTS[i].ledge];
      this.pos.set(L.x, this.base + L.y + 2.4, L.z); this.quat.identity(); this.scl.setScalar(s);
      this.mat.compose(this.pos, this.quat, this.scl); this.ventLamps.setMatrixAt(i, this.mat);
      lampDirty = true;
    }
    if (lampDirty) this.ventLamps.instanceMatrix.needsUpdate = true;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'CINDER PEAK', small: 'Summit camp: 20 dollar climb, obsidian on the rim' }); }
    if (near) g.frameBlips.push({ x: CAMP.x, z: CAMP.z, color: '#ff7a1a', size: 1.4 });
    const lampI = g.gfx.night * 40;
    if (Math.abs(lampI - this.lastLampI) > 0.01) { this.lastLampI = lampI; this.lamp.intensity = lampI; }
    // ember motes always drift when visible, faster during eruptions
    const rise = this.eruptLeft > 0 ? 3.2 : 1.3;
    for (let i = 0; i < 120; i++) {
      this.moteAge[i] += dt * rise;
      if (this.moteAge[i] > 5) { this.moteAge[i] = 0; this.resetMote(i, 0); }
      else this.resetMote(i, this.moteAge[i]);
    }
    (this.motes.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    if (this.mode === 'climb') { this.updateClimb(dt); return; }
    if (this.mode === 'collect') { this.updateCollect(dt); return; }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dCamp = Math.hypot(pp.x - CAMP.x, pp.z - CAMP.z);
    if (!this.wasOpen) {
      this.setHint(dCamp < 4 ? `Volcano camp closed — open ${OPEN}:00-${CLOSE}:00` : '');
      return;
    }
    if (dCamp < 4) {
      this.setHint(`E — Rope climb · ${CLIMB_COST} dollars`);
      (g as any).interact?.offer({ id: 'volcano-climb', x: CAMP.x, y: this.base + 1, z: CAMP.z, r: 4, priority: 3, label: `Breath climb · ${CLIMB_COST} dollars`, act: () => this.startClimb() });
      (g as any).interact?.offer({ id: 'volcano-drink', x: CAMP.x + 2, y: this.base + 1, z: CAMP.z + 3, r: 4, priority: 2, label: this.drinkCd > 0 ? `Hot drink — restocking (${Math.ceil(this.drinkCd)}s)` : `Hot drink · ${DRINK_COST} dollars (+20 HP)`, act: () => this.drink() });
      if (g.input.pressed('KeyE')) this.startClimb();
    } else this.setHint('');
  }
  dispose() {
    if (this.mode !== 'none') { this.mode = 'none'; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); }
    this.live.visible = false;
    this.removeCar();
    this.frontRing?.remove();
    if (this.mountainCol) { try { this.game.world.removeCollider(this.mountainCol as any, false); } catch { /* already gone */ } this.mountainCol = null; }
    this.hint.remove(); this.hud.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.motes) this.motes.geometry.dispose();
    this.moteMat?.dispose();
    this.lavaMat?.dispose();
    this.folk?.dispose?.();
    delete (this.game as any).volcano;
  }
}
