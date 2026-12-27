/**
 * S3765 - Havoc Bay Zoo (451, 287): coral entrance front, giraffe yard front,
 * real parked car at the kerb. The giraffe is the rival: it leans for the
 * leaf only while the player stands in its sight, and stands back up when
 * stepped away from. Sight Feed (PAY.petty, 120 s): hold 1 s at the feeder
 * only while the giraffe faces you - a turned-away feed costs 10 s; 6 feeds
 * pay PAY.job. Keeper shift, ice cream and flags bucket kept. Open 09:00-18:00.
 * At rest only the front, one ring (<= 3 m) and the parked car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 451, CZ = 287, MAX_DIST = 300;
const GIRAFFE = { x: 466, z: 297 };
const SIGHT_TIME = 120, SIGHT_GOAL = 6, SIGHT_RANGE = 22, SIGHT_HALF = 0.7;
const SLEEP_DIST = 200, KEEP_DIST = 60;
const OPEN = 9, CLOSE = 18, HOLD = 2, SHIFT_TIME = 300;
const HALL = { x: CX, z: 278, hx: 11, hz: 6 };
const DOOR = { x: CX, z: 271 };
const DESK = { x: CX, z: 270.2 };
const CAFE = { x: 442.5, z: 276.5 };
const FEEDER = { x: 466, z: 288.5 };
const TEE = { x: 451, z: 286.5 };
// Rated distances keep the old range's payouts; physical rings sit on the
// lawn's central aisle (between the lion and giraffe fences), graded south.
const FLAGS = [
  { x: 447, z: 290, dist: 60, color: 0xffd23f },
  { x: 455, z: 296, dist: 90, color: 0xff7a1a },
  { x: 449, z: 301, dist: 120, color: 0x2fa84f },
  { x: 453, z: 306, dist: 150, color: 0xe23b2e },
  { x: 451, z: 310, dist: 180, color: 0x9b30ff },
];
const ENC = [
  { name: 'LION', x: 435, z: 298, hx: 8, hz: 6 },
  { name: 'GIRAFFE', x: 467, z: 298, hx: 8, hz: 6 },
  { name: 'PENGUIN', x: 435, z: 308, hx: 8, hz: 4.5 },
  { name: 'MONKEY', x: 467, z: 308, hx: 8, hz: 4.5 },
];
const SHIFT_SPOTS = [
  { x: 435, z: 298, label: 'LION ENCLOSURE' }, { x: 431, z: 301, label: 'LION DEN' },
  { x: 466, z: 298, label: 'GIRAFFE YARD' }, { x: 466, z: 288.5, label: 'GIRAFFE FEEDER' },
  { x: 435, z: 308, label: 'PENGUIN POOL' }, { x: 467, z: 308, label: 'MONKEY ISLAND' },
];
const COATS = [0xc98a3a, 0xb5772f, 0xe8c878, 0xd9b45e, 0xc9a84e, 0x2a3444, 0x3a4658, 0x222c3c, 0x55617a, 0x8a6a4a, 0x6f5138, 0x9c7a52];
const PERSON_HEX = [0x2fa84f, 0x2456d6, 0xe25822, 0xf2b705, 0x9b30ff, 0x26c6d9, 0xe23b2e, 0xf0ead8, 0x7ac74f, 0xf278a0];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z); return tint(flat(g), hex);
}

function animalGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.36, 0.4, 0.66); body.translate(0, 0.78, 0); parts.push(tint(flat(body), 0xffffff));
  const neck = new THREE.CylinderGeometry(0.12, 0.16, 0.6, 8); neck.rotateX(0.35); neck.translate(0, 1.12, 0.54); parts.push(tint(flat(neck), 0xffffff));
  const head = new THREE.SphereGeometry(0.21, 10, 8); head.scale(1, 0.9, 1.3); head.translate(0, 1.4, 0.78); parts.push(tint(flat(head), 0xf0ece2));
  const snout = new THREE.BoxGeometry(0.17, 0.13, 0.2); snout.translate(0, 1.33, 1.0); parts.push(tint(flat(snout), 0xd8cdb4));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.06, 0.22, 6); ear.translate(s * 0.13, 1.62, 0.7); parts.push(tint(flat(ear), 0xf0ece2));
    for (const dz of [0.4, -0.4]) { const leg = new THREE.CylinderGeometry(0.06, 0.05, 0.6, 6); leg.translate(s * 0.23, 0.3, dz); parts.push(tint(flat(leg), 0xe8e2d4)); }
  }
  const tail = new THREE.CylinderGeometry(0.035, 0.05, 0.35, 6); tail.rotateX(-0.7); tail.translate(0, 1.0, -0.68); parts.push(tint(flat(tail), 0xffffff));
  return mergeGeometries(parts, false)!;
}
function giraffeBodyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 14, 10); body.scale(0.55, 0.62, 1.0); body.translate(0, 1.55, 0); parts.push(tint(flat(body), 0xd9b45e));
  const hump = new THREE.SphereGeometry(0.42, 10, 8); hump.scale(1, 0.7, 1.2); hump.translate(0, 2.05, 0.35); parts.push(tint(flat(hump), 0xcfa54e));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.11, 0.09, 1.5, 7); leg.translate(sx * 0.35, 0.75, sz * 0.55); parts.push(tint(flat(leg), 0xe8c878));
    const spot = new THREE.SphereGeometry(0.16, 8, 6); spot.scale(1, 1.3, 0.6); spot.translate(sx * 0.45, 1.7, sz * 0.45); parts.push(tint(flat(spot), 0x8a6a2e));
  }
  const tail = new THREE.CylinderGeometry(0.04, 0.06, 0.7, 6); tail.rotateX(-0.4); tail.translate(0, 1.7, -1.05); parts.push(tint(flat(tail), 0x8a6a2e));
  return mergeGeometries(parts, false)!;
}
function giraffeNeckGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const neck = new THREE.CylinderGeometry(0.16, 0.23, 3.3, 8); neck.rotateX(0.18); neck.translate(0, 1.65, 0.25); parts.push(tint(flat(neck), 0xd9b45e));
  for (let i = 0; i < 4; i++) { const s = new THREE.SphereGeometry(0.1, 7, 5); s.scale(1, 1.2, 0.5); s.translate((i % 2 ? 0.14 : -0.14), 0.7 + i * 0.6, 0.32 + i * 0.28); parts.push(tint(flat(s), 0x8a6a2e)); }
  const head = new THREE.SphereGeometry(0.3, 10, 8); head.scale(0.85, 0.9, 1.35); head.translate(0, 3.32, 0.8); parts.push(tint(flat(head), 0xe8c878));
  const snout = new THREE.BoxGeometry(0.28, 0.22, 0.35); snout.translate(0, 3.24, 1.15); parts.push(tint(flat(snout), 0xcfa54e));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.09, 0.28, 6); ear.translate(s * 0.22, 3.55, 0.65); parts.push(tint(flat(ear), 0xe8c878));
    const oss = new THREE.CylinderGeometry(0.035, 0.035, 0.3, 6); oss.translate(s * 0.1, 3.68, 0.7); parts.push(tint(flat(oss), 0x8a6a3a));
  }
  return mergeGeometries(parts, false)!;
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0); parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0); parts.push(tint(flat(head), 0xf0c8a0));
  for (const s of [-1, 1]) { const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0); parts.push(tint(flat(leg), 0x2456d6)); }
  return mergeGeometries(parts, false)!;
}
const ENC_OF = (i: number) => i < 2 ? 0 : i < 5 ? 1 : i < 9 ? 2 : 3;

export class Zoo implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private front = new THREE.Group();
  private frontRing!: InstHandle;
  private animals!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private ball!: THREE.Mesh;
  private club!: THREE.Mesh;
  private lamp!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private wasOpen = false; private announced = false;
  private shownFront = false; private shownGroup = false;
  private vcMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.02, side: THREE.DoubleSide });
  private ax = new Float32Array(12); private az = new Float32Array(12);
  private ayaw = new Float32Array(12); private aphase = new Float32Array(12);
  private atimer = new Float32Array(12); private astate = new Uint8Array(12);
  private atx = new Float32Array(12); private atz = new Float32Array(12);
  private px = new Float32Array(22); private pz = new Float32Array(22);
  private pyaw = new Float32Array(22); private pphase = new Float32Array(22);
  private ptx = new Float32Array(22); private ptz = new Float32Array(22);
  private mode: 'none' | 'feed' | 'keeper' | 'flags' | 'sight' = 'none';
  private modeT = 0; private hold = 0; private nextIdx = 0;
  private feedCd = 0; private cafeCd = 0; private feeds = 0; private shifts = 0;
  private leanT = 0;
  private giraffe = new THREE.Group(); private neck = new THREE.Group();
  private lampMat = mats.unique({ color: 0x2b3a3a, emissive: 0x2fd8c8, emissiveIntensity: 0.6, roughness: 0.5 });
  private frontMesh: THREE.Mesh | null = null;
  private parked: Vehicle | null = null;
  private lean = 0; private giraffeYaw = Math.PI; private sightLeft = 0; private sightFeeds = 0;
  private aim = 0; private charging = false; private power = 0; private ballsLeft = 0;
  private flagsHit = new Set<number>();
  private flying = false; private fx = 0; private fy = 0; private fz = 0; private vx = 0; private vy = 0; private vz = 0;
  private landX = 0; private landZ = 0; private landFlag = -1;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).zoo = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    const rng = mulberry32(254254);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #f2b705;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.animals = new THREE.InstancedMesh(animalGeometry(), this.vcMat, 12);
    this.animals.name = 'zoo-animals'; this.animals.frustumCulled = false; this.animals.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) {
      const e = ENC[ENC_OF(i)];
      this.ax[i] = e.x + (rng() - 0.5) * e.hx * 1.4; this.az[i] = e.z + (rng() - 0.5) * e.hz * 1.4;
      this.ayaw[i] = rng() * Math.PI * 2; this.aphase[i] = rng() * Math.PI * 2; this.atimer[i] = rng() * 3;
      this.atx[i] = this.ax[i]; this.atz[i] = this.az[i];
      this.tmp.setHex(COATS[i]); this.animals.setColorAt(i, this.tmp);
    }
    if (this.animals.instanceColor) this.animals.instanceColor.needsUpdate = true;
    for (let i = 0; i < 12; i++) this.placeAnimal(i, 0, 0, 0);
    this.animals.instanceMatrix.needsUpdate = true;
    this.group.add(this.animals);
    this.people = new THREE.InstancedMesh(personGeometry(), this.vcMat, 22);
    this.people.name = 'zoo-visitors'; this.people.frustumCulled = false; this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 22; i++) {
      this.px[i] = CX + (rng() - 0.5) * 48; this.pz[i] = 288 + (rng() - 0.5) * 26;
      this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i]; this.pyaw[i] = rng() * Math.PI * 2; this.pphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(i < 2 ? 0x2fa84f : PERSON_HEX[i % PERSON_HEX.length]); this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    for (let i = 0; i < 22; i++) this.placePerson(i);
    this.people.instanceMatrix.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 70, 1.6); this.lamp.position.set(CX, 6, 298); this.group.add(this.lamp);
    this.ball = new THREE.Mesh(tint(flat(new THREE.SphereGeometry(0.11, 10, 8)), 0xffffff), this.vcMat);
    this.ball.visible = false; this.group.add(this.ball);
    this.club = new THREE.Mesh(mergeGeometries([
      part(new THREE.CylinderGeometry(0.025, 0.025, 1.05, 6), 0, 0.55, 0, 0.15, 0, 0, 0x8a6a3a),
      part(new THREE.BoxGeometry(0.05, 0.28, 0.1), 0, 1.08, 0.08, 0.15, 0, 0, 0xd8d8dc),
    ], false)!, this.vcMat);
    this.club.visible = false; this.group.add(this.club);
    // Dedicated hero giraffe: body + pivoting neck so it can lean for the leaf.
    const bodyMesh = new THREE.Mesh(giraffeBodyGeometry(), this.vcMat);
    bodyMesh.name = 'zoo-giraffe-body'; bodyMesh.castShadow = false;
    const neckMesh = new THREE.Mesh(giraffeNeckGeometry(), this.vcMat);
    neckMesh.name = 'zoo-giraffe-neck'; neckMesh.castShadow = false;
    const collar = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.2, 0.52), this.lampMat);
    collar.position.set(0, 0.3, 0.05); this.neck.add(collar);
    this.neck.position.set(0, 1.9, 0.45); this.neck.add(neckMesh);
    this.giraffe.add(bodyMesh); this.giraffe.add(this.neck);
    this.giraffe.name = 'zoo-giraffe'; this.giraffe.position.set(GIRAFFE.x, this.base, GIRAFFE.z); this.giraffe.rotation.y = Math.PI;
    this.group.add(this.giraffe);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildFront();
    // Real parked car at the east kerb (x = 492 road, pavement at 480.5).
    try {
      if (typeof game.spawnVehicle === 'function') {
        this.parked = game.spawnVehicle('sedan', new THREE.Vector3(480.5, this.base + 0.9, 275), 0, 0xe25822);
        this.parked.input.handbrake = true;
      }
    } catch { this.parked = null; }
  }

  private buildFront() {
    this.front.name = 'zoo-front';
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    // Sand apron in front of the hall door.
    parts.push(part(new THREE.BoxGeometry(22, 0.07, 4.5), CX, b + 0.04, 268.6, 0, 0, 0, 0xe8d9a8));
    // Coral entrance: piers + beam + turquoise panel facing north (-z).
    for (const x of [443, 459]) parts.push(part(new THREE.BoxGeometry(1.3, 4.4, 1.3), x, b + 2.2, 267, 0, 0, 0, 0xe25822));
    parts.push(part(new THREE.BoxGeometry(17.6, 1.1, 1.5), CX, b + 4.85, 267, 0, 0, 0, 0xe25822));
    parts.push(part(new THREE.BoxGeometry(12, 1.35, 0.28), CX, b + 4.1, 266.35, 0, 0, 0, 0x2fd8c8));
    parts.push(part(new THREE.BoxGeometry(12.4, 0.2, 0.32), CX, b + 4.85, 266.35, 0, 0, 0, 0xe25822));
    parts.push(part(new THREE.BoxGeometry(12.4, 0.2, 0.32), CX, b + 3.35, 266.35, 0, 0, 0, 0xe25822));
    // Giraffe yard front: low coral/turquoise fence on the enclosure's north edge.
    for (let x = 459; x <= 475.1; x += 2) parts.push(part(new THREE.BoxGeometry(0.16, 1.1, 0.16), x, b + 0.55, 291.5, 0, 0, 0, 0x2fd8c8));
    parts.push(part(new THREE.BoxGeometry(16.4, 0.12, 0.12), 467, b + 1.02, 291.5, 0, 0, 0, 0xe25822));
    parts.push(part(new THREE.BoxGeometry(16.4, 0.12, 0.12), 467, b + 0.55, 291.5, 0, 0, 0, 0x2fd8c8));
    parts.push(part(new THREE.BoxGeometry(7, 0.9, 0.16), 467, b + 1.9, 291.4, 0, 0, 0, 0x2fd8c8));
    parts.push(part(new THREE.BoxGeometry(7.4, 0.18, 0.2), 467, b + 2.42, 291.4, 0, 0, 0, 0xe25822));
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.frontMesh = new THREE.Mesh(geo, this.vcMat);
      this.frontMesh.name = 'zoo-front-kit'; this.frontMesh.castShadow = false; this.frontMesh.receiveShadow = true;
      this.frontMesh.matrixAutoUpdate = false; this.frontMesh.updateMatrix();
      this.front.add(this.frontMesh);
    }
    // Yard lamp on the shared unique emissive material (also the giraffe collar).
    const poleGeo: THREE.BufferGeometry = tint(flat(new THREE.CylinderGeometry(0.09, 0.11, 3.4, 7)), 0x555b66);
    const lampPole = new THREE.Mesh(poleGeo, this.vcMat);
    lampPole.position.set(459, b + 1.7, 291.5);
    const lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.35, 0.5), this.lampMat);
    lampHead.position.set(459, b + 3.55, 291.5);
    this.front.add(lampPole); this.front.add(lampHead);
    // Six PropKit props, all on the front: entrance neon, yard neon, lamp, floodlight, desk, cones.
    props.add(this.front, 'neon', { x: CX, y: b + 4.1, z: 266.1, rotY: Math.PI, text: 'ZOO', color: 0x2fd8c8 });
    props.add(this.front, 'neon', { x: 467, y: b + 1.9, z: 291.2, rotY: Math.PI, text: 'GIRAFFE YARD', color: 0x2fd8c8 });
    props.add(this.front, 'lamp', { x: 443.5, y: b, z: 268.2, color: 0x2fd8c8 });
    props.add(this.front, 'floodlight', { x: 474.5, y: b, z: 291, rotY: Math.PI, color: 0x2fd8c8 });
    props.add(this.front, 'desk', { x: 447, y: b, z: 268.6, rotY: Math.PI, text: 'TICKETS', color: 0xe25822 });
    props.add(this.front, 'cones', { x: 477, y: b, z: 278, rotY: Math.PI / 2, color: 0xe25822 });
    this.frontRing = inst.add('ring', { x: CX, y: b + 0.06, z: 267.5, scale: 2.8, color: 0x2fd8c8, owner: this.front });
    this.front.visible = false; this.game.gfx.scene.add(this.front);
  }

  dispose() {
    this.folk?.dispose();
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) { try { this.game.removeVehicle(this.parked); } catch { /* already gone */ } }
    this.parked = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.front); this.frontRing?.remove();
    for (const c of this.front.children) { const m = c as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }
    this.lampMat.dispose();
    this.hint.remove(); this.hud.remove(); delete (this.game as any).zoo;
  }

  busy() { return this.mode !== 'none'; }

  debug() {
    return { active: this.mode !== 'none', visible: this.group.visible, animals: 12, feeding: this.mode === 'feed' || this.mode === 'sight',
      mode: this.mode, next: this.nextIdx, hold: +this.hold.toFixed(2), modeT: +this.modeT.toFixed(1),
      feeds: this.feeds, shifts: this.shifts, open: this.wasOpen,
      flagsMode: this.mode === 'flags', balls: this.ballsLeft, flagsHit: this.flagsHit.size, flying: this.flying,
      sightFeeds: this.sightFeeds, sightLeft: +this.sightLeft.toFixed(1), lean: +this.lean.toFixed(2),
      giraffeFacing: this.giraffeInSight(), parked: !!this.parked };
  }

  private giraffeInSight(): boolean {
    const p = this.game.player;
    if (p.vehicle || this.game.dead) return false;
    const dx = p.position.x - GIRAFFE.x, dz = p.position.z - GIRAFFE.z;
    if (dx * dx + dz * dz > SIGHT_RANGE * SIGHT_RANGE) return false;
    let off = Math.atan2(dx, dz) - this.giraffeYaw;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    return Math.abs(off) < SIGHT_HALF;
  }

  private updateGiraffe(dt: number, camD: number) {
    if (camD > 300) { this.lean += (0 - this.lean) * Math.min(1, dt * 3); this.neck.rotation.x = this.lean * 1.3; return; }
    this.giraffeYaw = Math.PI + Math.sin(this.game.time * 0.5) * 1.15 + Math.sin(this.game.time * 0.13) * 0.3;
    if (this.group.visible) {
      this.giraffe.rotation.y = this.giraffeYaw;
      const target = this.giraffeInSight() ? 1 : 0;
      this.lean += (target - this.lean) * Math.min(1, dt * 2.2);
      this.neck.rotation.x = this.lean * 1.3;
    } else this.lean += (0 - this.lean) * Math.min(1, dt * 3);
    this.lampMat.emissiveIntensity = 0.45 + this.lean * 2.6 + this.game.gfx.night * 0.8;
  }

  private startSight() {
    if (this.mode !== 'none' || !this.wasOpen) return;
    if (!this.charge(PAY.petty, 'Sight Feed')) return;
    this.mode = 'sight'; this.sightLeft = SIGHT_TIME; this.sightFeeds = 0; this.hold = 0;
    this.game.bus.emit('toast', { big: 'SIGHT FEED', small: `Hold 1 s at the feeder while the giraffe faces you - 6 feeds pay ${PAY.job} dollars` });
  }

  private doSightFeed() {
    if (this.mode !== 'sight') return;
    if (!this.giraffeInSight()) {
      this.sightLeft = Math.max(0, this.sightLeft - 10);
      this.game.bus.emit('toast', { big: 'TURNED AWAY', small: 'The giraffe is looking elsewhere -10 s. Wait for it to face you' });
      if (this.sightLeft <= 0) this.endSight(false);
      return;
    }
    this.sightFeeds++; this.lean = 1; this.neck.rotation.x = 1.3;
    this.game.bus.emit('toast', { big: 'MUNCH!', small: `Feed ${this.sightFeeds}/${SIGHT_GOAL} - the giraffe leans for the leaf` });
    if (this.sightFeeds >= SIGHT_GOAL) this.endSight(true);
  }

  private endSight(paid: boolean) {
    this.mode = 'none'; this.hold = 0; this.setHud('');
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Sight Feed' });
      this.game.bus.emit('toast', { big: 'SIGHT FEED DONE', small: `All 6 feeds - +${PAY.job} dollars` });
    } else this.game.bus.emit('toast', { big: 'SIGHT FEED OVER', small: `${this.sightFeeds}/${SIGHT_GOAL} feeds - no pay` });
    this.sightFeeds = 0; this.sightLeft = 0;
  }

  private updateSight(dt: number) {
    this.sightLeft -= dt;
    if (this.sightLeft <= 0) { this.endSight(false); return; }
    if (this.game.player.vehicle || this.game.dead) { this.endSight(false); return; }
    const p = this.game.player.position;
    const d = Math.hypot(p.x - FEEDER.x, p.z - FEEDER.z);
    if (d < 4.5) {
      const facing = this.giraffeInSight();
      (this.game as any).interact?.offer({
        id: 'zoo-sight-feed', x: FEEDER.x, y: 1, z: FEEDER.z, r: 4.5, priority: 6, hold: 1,
        label: facing ? `Feed the giraffe ${this.sightFeeds + 1}/${SIGHT_GOAL} - it is watching` : 'Feed the giraffe - turned away (-10 s)',
        act: () => this.doSightFeed(),
      });
    }
    this.setHud(`SIGHT FEED ${this.sightFeeds}/${SIGHT_GOAL} - ${Math.ceil(this.sightLeft)}s${this.giraffeInSight() ? ' - watching!' : ' - wait for the giraffe'}`);
    this.game.frameBlips.push({ x: FEEDER.x, z: FEEDER.z, color: '#2fd8c8', size: 1.8 });
  }

  private fence(parts: THREE.BufferGeometry[], x: number, z: number, hx: number, hz: number, b: number) {
    for (let xx = x - hx; xx <= x + hx + 0.1; xx += 2.8) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), xx, b + 0.55, z - hz, 0, 0, 0, 0x777d88));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), xx, b + 0.55, z + hz, 0, 0, 0, 0x777d88));
    }
    for (let zz = z - hz; zz <= z + hz + 0.1; zz += 2.8) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), x - hx, b + 0.55, zz, 0, 0, 0, 0x777d88));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.1, 0.14), x + hx, b + 0.55, zz, 0, 0, 0, 0x777d88));
    }
    for (const zz of [z - hz, z + hz]) {
      parts.push(part(new THREE.BoxGeometry(hx * 2, 0.08, 0.08), x, b + 1.02, zz, 0, 0, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(hx * 2, 0.08, 0.08), x, b + 0.55, zz, 0, 0, 0, 0x9c7a44));
    }
    for (const xx of [x - hx, x + hx]) {
      parts.push(part(new THREE.BoxGeometry(0.08, 0.08, hz * 2), xx, b + 1.02, z, 0, 0, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(0.08, 0.08, hz * 2), xx, b + 0.55, z, 0, 0, 0, 0x9c7a44));
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = []; const b = this.base;
    parts.push(part(new THREE.BoxGeometry(60, 0.35, 48), CX, b - 0.18, CZ, 0, 0, 0, 0x8f9a72));
    parts.push(part(new THREE.BoxGeometry(59, 0.07, 47), CX, b + 0.02, CZ, 0, 0, 0, 0x6f9a4a));
    // hall: walls (north wall split for the door), roof, floor
    parts.push(part(new THREE.BoxGeometry(22, 3.2, 0.3), HALL.x, b + 1.6, HALL.z + HALL.hz, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(22, 3.2, 0.3), HALL.x, b + 1.6, HALL.z - HALL.hz, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.2, 12), HALL.x - HALL.hx, b + 1.6, HALL.z, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.2, 12), HALL.x + HALL.hx, b + 1.6, HALL.z, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(8.4, 3.2, 0.3), HALL.x - 6.8, b + 1.6, HALL.z - HALL.hz, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(8.4, 3.2, 0.3), HALL.x + 6.8, b + 1.6, HALL.z - HALL.hz, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.9, 0.3), HALL.x, b + 2.75, HALL.z - HALL.hz, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(23, 0.25, 13), HALL.x, b + 3.35, HALL.z, 0, 0, 0, 0xc74a2e));
    parts.push(part(new THREE.BoxGeometry(22.4, 0.1, 12.4), HALL.x, b + 0.06, HALL.z, 0, 0, 0, 0xcbbf9f));
    // hall interior: ticket desk, map board, cafe counter, benches
    parts.push(part(new THREE.BoxGeometry(3.4, 1.05, 1.1), HALL.x, b + 0.53, HALL.z - 4, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(1.6, 1.5, 0.12), HALL.x + 7.5, b + 1.6, HALL.z - 3, 0, -0.3, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(4.2, 1.05, 1.2), CAFE.x, b + 0.53, CAFE.z, 0, 0, 0, 0xf0ead8));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.12, 1.4), CAFE.x, b + 1.12, CAFE.z, 0, 0, 0, 0x9bd6ff));
    for (const [x, z] of [[445, 281], [455, 281], [448, 283]] as const) {
      parts.push(part(new THREE.BoxGeometry(2.4, 0.1, 0.7), x, b + 0.55, z, 0, 0, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(2.4, 0.1, 0.7), x, b + 0.55, z + 0.9, 0, 0, 0, 0x9c7a44));
    }
    parts.push(part(new THREE.BoxGeometry(7, 0.9, 0.18), HALL.x, b + 3.9, HALL.z - HALL.hz, 0, 0, 0, 0xe25822));
    // fairground flags phase: tee + sign at the entrance hall, five flag rings down the lawn aisle
    parts.push(part(new THREE.BoxGeometry(4, 0.15, 3), TEE.x, b + 0.08, TEE.z, 0, 0, 0, 0xf2e8d5));
    for (const s of [-2, 2]) parts.push(part(new THREE.BoxGeometry(0.14, 2.6, 0.14), TEE.x + s, b + 1.3, 283.2, 0, 0, 0, 0x8a8f99));
    parts.push(part(new THREE.BoxGeometry(4.6, 1.1, 0.15), TEE.x, b + 2.4, 283.2, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.5, 0.1), TEE.x, b + 2.4, 283.1, 0, 0, 0, 0x2456d6));
    for (const f of FLAGS) {
      parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), f.x, b + 1.3, f.z, 0, 0, 0, 0xf2f2f2));
      parts.push(part(new THREE.BoxGeometry(1.4, 0.85, 0.05), f.x + 0.72, b + 2.2, f.z, 0, 0, 0, f.color));
      parts.push(part(new THREE.TorusGeometry(2.6, 0.09, 8, 24), f.x, b + 0.15, f.z, Math.PI / 2, 0, 0, f.color));
    }
    // enclosures
    for (const e of ENC) {
      parts.push(part(new THREE.BoxGeometry(e.hx * 2 + 1, 0.1, e.hz * 2 + 1), e.x, b + 0.07, e.z, 0, 0, 0, 0xc9b183));
      this.fence(parts, e.x, e.z, e.hx, e.hz, b);
    }
    // lion den: rock stack
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.DodecahedronGeometry(0.9 + (i % 3) * 0.35, 0), 431 + (i % 3) * 1.1, b + 0.7 + Math.floor(i / 3) * 0.7, 301.5 + (i % 2) * 0.9, i * 0.7, i * 1.3, 0, 0x8a8378));
    // giraffe high feeder: pole, platform, leaf box
    parts.push(part(new THREE.CylinderGeometry(0.12, 0.14, 3.6, 8), FEEDER.x, b + 1.8, FEEDER.z, 0, 0, 0, 0x777d88));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.15, 1.2), FEEDER.x, b + 3.6, FEEDER.z, 0, 0, 0, 0x9c7a44));
    parts.push(part(new THREE.BoxGeometry(1.4, 0.5, 0.9), FEEDER.x, b + 3.95, FEEDER.z, 0, 0, 0, 0x5da244));
    // penguin pool
    parts.push(part(new THREE.BoxGeometry(12, 0.35, 7), ENC[2].x, b + 0.12, ENC[2].z, 0, 0, 0, 0x9bd6ff));
    parts.push(part(new THREE.BoxGeometry(12.6, 0.25, 7.6), ENC[2].x, b + 0.05, ENC[2].z, 0, 0, 0, 0x8a8378));
    // monkey climbing frame
    for (const [x, z] of [[463, 306], [471, 306], [463, 311], [471, 311]] as const)
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 7), x, b + 1.7, z, 0, 0, 0, 0x777d88));
    parts.push(part(new THREE.BoxGeometry(8.6, 0.12, 0.12), 467, b + 3.3, 306, 0, 0, 0, 0x9c7a44));
    parts.push(part(new THREE.BoxGeometry(8.6, 0.12, 0.12), 467, b + 3.3, 311, 0, 0, 0, 0x9c7a44));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 5.4), 463, b + 2.6, 308.5, 0, 0, 0, 0x9c7a44));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 5.4), 471, b + 2.6, 308.5, 0, 0, 0, 0x9c7a44));
    // keeper desk + sign outside the door
    parts.push(part(new THREE.BoxGeometry(2, 0.95, 1), DESK.x, b + 0.48, DESK.z, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.7, 0.14), DESK.x, b + 1.5, DESK.z - 0.7, 0, 0, 0, 0x2456d6));
    // perimeter fence + floodlights
    for (let x = CX - 30; x <= CX + 30 + 0.1; x += 3.4) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.4, 0.14), x, b + 0.7, CZ - 24, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.4, 0.14), x, b + 0.7, CZ + 24, 0, 0, 0, 0x555b66));
    }
    for (let z = CZ - 24; z <= CZ + 24 + 0.1; z += 3.4) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.4, 0.14), CX - 30, b + 0.7, z, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.4, 0.14), CX + 30, b + 0.7, z, 0, 0, 0, 0x555b66));
    }
    for (const zz of [CZ - 24, CZ + 24]) {
      parts.push(part(new THREE.BoxGeometry(60, 0.09, 0.09), CX, b + 1.3, zz, 0, 0, 0, 0x777d88));
      parts.push(part(new THREE.BoxGeometry(60, 0.09, 0.09), CX, b + 0.7, zz, 0, 0, 0, 0x777d88));
    }
    for (const [x, z] of [[428, 270], [474, 270], [428, 304], [474, 304]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 6.5, 7), x, b + 3.25, z, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.BoxGeometry(1.1, 0.5, 0.15), x, b + 6.6, z, 0, 0.6, 0, 0xffe9b0));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, this.vcMat);
    kit.name = 'zoo-kit'; kit.frustumCulled = false; this.group.add(kit);
  }

  private placeAnimal(i: number, pitch: number, roll: number, yOff: number) {
    const sx = i < 2 ? 1.35 : i < 5 ? 1 : i < 9 ? 0.55 : 0.62;
    const sy = i < 2 ? 1 : i < 5 ? 1.85 : i < 9 ? 1.25 : 0.8;
    this.euler.set(pitch, this.ayaw[i], roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.ax[i], this.base + yOff, this.az[i]); this.scl.set(sx, sy, sx);
    this.mat.compose(this.pos, this.quat, this.scl); this.animals.setMatrixAt(i, this.mat);
  }
  private placePerson(i: number, yOff = 0) {
    this.euler.set(0, this.pyaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.px[i], this.base + yOff, this.pz[i]); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl); this.people.setMatrixAt(i, this.mat);
  }
  private steerAnimal(i: number, dt: number, speed: number): boolean {
    const dx = this.atx[i] - this.ax[i], dz = this.atz[i] - this.az[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return true;
    const step = Math.min(d, speed * dt);
    this.ax[i] += (dx / d) * step; this.az[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz); let dy = want - this.ayaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.ayaw[i] += dy * Math.min(1, 5 * dt); return false;
  }
  private newTarget(i: number) {
    const e = ENC[ENC_OF(i)];
    this.atx[i] = e.x + (Math.random() - 0.5) * e.hx * 1.6;
    this.atz[i] = e.z + (Math.random() - 0.5) * e.hz * 1.6;
  }
  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    this.hudT -= 1 / 60;
    if (text !== this.lastHud || this.hudT <= 0) { this.lastHud = text; this.hudT = 0.12; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0'; }
  }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${what} costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what }); return true;
  }
  private endMode(reason: string, pay: number) {
    this.mode = 'none'; this.hold = 0; this.nextIdx = 0; this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Havoc Bay Zoo' });
    this.game.bus.emit('toast', { big: reason, small: pay > 0 ? `+${pay} dollars` : 'No pay' });
  }
  private currentTarget(): { x: number; z: number; label: string } | null {
    if (this.mode === 'feed') return { x: FEEDER.x, z: FEEDER.z, label: 'FEED THE GIRAFFE' };
    if (this.mode === 'keeper') {
      if (this.nextIdx >= SHIFT_SPOTS.length) return null;
      const s = SHIFT_SPOTS[this.nextIdx]; return { x: s.x, z: s.z, label: `${s.label} ${this.nextIdx + 1}/6` };
    }
    return null;
  }
  private startFlags() {
    const g = this.game, p = g.player;
    if (!this.charge(10, 'fairground bucket')) return;
    this.mode = 'flags'; this.aim = 0; this.charging = false; this.power = 0;
    this.ballsLeft = 10; this.modeT = 0; this.flagsHit.clear(); this.flying = false;
    p.frozen = true; p.teleport(new THREE.Vector3(TEE.x, this.base, TEE.z)); p.facing = 0; p.velocity.set(0, 0, 0);
    this.club.visible = true;
    g.bus.emit('toast', { big: 'FAIRGROUND FLAGS', small: 'A/D aim · hold E to charge, release to drive · land in a flag ring' });
  }
  private endFlags(reason: string) {
    const g = this.game, p = g.player;
    const bonus = this.flagsHit.size >= 3 ? 100 : 0;
    this.mode = 'none'; this.charging = false; this.power = 0; this.flying = false;
    this.ball.visible = false; this.club.visible = false; this.setHud(''); this.setHint('');
    p.frozen = false; p.velocity.set(0, 0, 0); p.teleport(new THREE.Vector3(TEE.x, this.base, 283.5)); p.facing = Math.PI;
    if (bonus) g.bus.emit('cash', { amount: bonus, reason: 'Three flags bonus' });
    g.bus.emit('toast', { big: 'BUCKET DONE', small: `${reason} · ${this.flagsHit.size} flags hit${bonus ? ` · +${bonus} dollars bonus` : ''}` });
  }
  private shootFlag() {
    const pw = this.power; this.charging = false; this.power = 0;
    const range = 5 + pw * 72; // lawn scale: the five rings sit 6-26 m down the aisle
    const dir = Math.sin(this.aim), fwd = Math.cos(this.aim);
    const launch = 0.62 + pw * 0.18;
    this.fx = TEE.x; this.fy = this.base + 1.2; this.fz = TEE.z;
    const sp = Math.sqrt(2 * 9.81 * range / Math.sin(2 * launch));
    this.vx = dir * Math.cos(launch) * sp; this.vy = Math.sin(launch) * sp; this.vz = fwd * Math.cos(launch) * sp;
    this.landX = this.fx + dir * range; this.landZ = this.fz + fwd * range;
    this.landFlag = -1; let best = 99;
    for (let i = 0; i < FLAGS.length; i++) {
      const d = Math.hypot(this.landX - FLAGS[i].x, this.landZ - FLAGS[i].z);
      if (d < best) { best = d; this.landFlag = d <= 3.4 ? i : -1; }
    }
    this.flying = true; this.ball.visible = true;
    this.game.shake += 0.004;
  }
  private updateFlags(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endFlags('Session over'); return; }
    this.modeT += dt;
    if (this.modeT >= 600) { this.endFlags('Bucket time is up'); return; }
    if (this.flying) {
      this.vy -= 9.81 * dt; this.fx += this.vx * dt; this.fy += this.vy * dt; this.fz += this.vz * dt;
      this.ball.position.set(this.fx, Math.max(this.base + 0.12, this.fy), this.fz);
      if (this.fy <= this.base + 0.12) {
        this.flying = false; this.ball.visible = false; this.ballsLeft--;
        if (this.landFlag >= 0 && !this.flagsHit.has(this.landFlag)) {
          this.flagsHit.add(this.landFlag);
          const pay = Math.round(20 + FLAGS[this.landFlag].dist / 3);
          g.bus.emit('cash', { amount: pay, reason: `Flag ${FLAGS[this.landFlag].dist} m` });
          g.bus.emit('toast', { big: `FLAG ${FLAGS[this.landFlag].dist} m!`, small: `+${pay} dollars · ${this.flagsHit.size}/3 for the bonus` });
        } else if (this.landFlag >= 0) g.bus.emit('toast', { big: 'ALREADY HIT', small: 'That flag already counts — aim for another' });
        else g.bus.emit('toast', { big: 'BALL DOWN', small: `Landed ${Math.round(Math.hypot(this.landX - TEE.x, this.landZ - TEE.z))} m — ${this.ballsLeft} balls left` });
        if (this.ballsLeft <= 0) { this.endFlags('Out of balls'); return; }
      }
      this.setHud(`BALLS ${this.ballsLeft} · FLAGS ${this.flagsHit.size}/3`);
      return;
    }
    this.aim = THREE.MathUtils.clamp(this.aim + inp.axis('KeyA', 'KeyD') * 0.9 * dt, -0.45, 0.45);
    if (inp.pressed('KeyE') && this.ballsLeft > 0) this.charging = true;
    if (this.charging) {
      if (inp.down('KeyE')) this.power = Math.min(1, this.power + dt / 0.85);
      else if (this.power > 0.05) this.shootFlag(); else { this.charging = false; this.power = 0; }
    }
    p.teleport(new THREE.Vector3(TEE.x, this.base, TEE.z)); p.facing = this.aim;
    this.club.position.set(TEE.x + Math.sin(this.aim) * 0.4, this.base + 0.05, TEE.z + 0.6);
    this.club.rotation.set(-0.3 - this.power * 1.1, this.aim, 0);
    this.setHud(`BALLS ${this.ballsLeft} · FLAGS ${this.flagsHit.size}/3 · AIM ${Math.round(THREE.MathUtils.radToDeg(this.aim))}deg${this.charging ? `\nPOWER ${Math.round(this.power * 100)}%` : '\nA/D aim · hold E, release to drive'}`);
  }
  private updateHold(dt: number) {
    const target = this.currentTarget(); if (!target) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - target.x, p.z - target.z) < 3.2 && this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD) {
        this.hold = 0;
        if (this.mode === 'feed') {
          this.leanT = 1.6; this.feeds++; this.feedCd = 30;
          this.endMode('MUNCH! The giraffe loved it', 10); return;
        }
        this.nextIdx++;
        if (this.nextIdx >= SHIFT_SPOTS.length) { this.shifts++; this.endMode('KEEPER SHIFT DONE!', 150 + Math.floor(Math.random() * 151)); return; }
        this.game.bus.emit('toast', { big: `SPOT ${this.nextIdx}/6`, small: 'Next enclosure' });
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.setHud(`${target.label}  ${this.hold.toFixed(1)}/${HOLD}s  (hold E)`);
    this.game.frameBlips.push({ x: target.x, z: target.z, color: '#f2b705', size: 1.8 });
  }
  private updateAnimals(dt: number) {
    if (Math.hypot(this.game.gfx.camera.position.x - CX, this.game.gfx.camera.position.z - CZ) > SLEEP_DIST) return;
    const g = this.game;
    for (let i = 0; i < 12; i++) {
      this.atimer[i] -= dt;
      if (this.astate[i] === 0) {
        if (this.atimer[i] <= 0) { this.atimer[i] = 2 + Math.random() * 4; this.astate[i] = 1; this.newTarget(i); }
        let y = 0, pitch = Math.sin(g.time * 1.5 + this.aphase[i]) > 0.92 ? -0.15 : 0;
        if (i === 2 && this.leanT > 0) y = -Math.sin(Math.min(1, (1.6 - this.leanT) / 0.6) * Math.PI) * 0.35;
        this.placeAnimal(i, pitch, Math.sin(g.time * 0.8 + this.aphase[i]) * 0.05, y);
      } else {
        if (this.steerAnimal(i, dt, i < 9 ? 0.9 : 1.4)) { this.astate[i] = 0; this.atimer[i] = 2 + Math.random() * 4; }
        this.placeAnimal(i, Math.abs(Math.sin(g.time * 5 + this.aphase[i])) * 0.08, Math.sin(g.time * 3 + this.aphase[i]) * 0.04, Math.abs(Math.sin(g.time * 6 + this.aphase[i])) * (i >= 9 ? 0.3 : 0.06));
      }
    }
    this.animals.instanceMatrix.needsUpdate = true;
  }
  private updatePeople(dt: number, t: number) {
    if (Math.hypot(this.game.gfx.camera.position.x - CX, this.game.gfx.camera.position.z - CZ) > SLEEP_DIST) return;
    for (let i = 0; i < 22; i++) {
      const dx = this.ptx[i] - this.px[i], dz = this.ptz[i] - this.pz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || Math.random() < 0.002) {
        if (i < 2) { const e = ENC[Math.floor(Math.random() * 4)]; this.ptx[i] = e.x + (Math.random() - 0.5) * 4; this.ptz[i] = e.z + (Math.random() - 0.5) * 3; }
        else { this.ptx[i] = CX + (Math.random() - 0.5) * 52; this.ptz[i] = 274 + Math.random() * 32; }
        continue;
      }
      const step = Math.min(d, 1.2 * dt);
      this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz); let dy = want - this.pyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.pyaw[i] += dy * Math.min(1, 4 * dt);
      this.placePerson(i, Math.abs(Math.sin(t * 5 + this.pphase[i])) * 0.04);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const cam = g.gfx.camera.position;
    const camD = Math.hypot(cam.x - CX, cam.z - CZ);
    const playerD = Math.hypot(pp.x - CX, pp.z - CZ);
    let rideD = playerD;
    const v = g.player.vehicle; if (v?.position) rideD = Math.min(rideD, Math.hypot(v.position.x - CX, v.position.z - CZ));
    const fp = (g as any).flying?.position; if (fp) rideD = Math.min(rideD, Math.hypot(fp.x - CX, fp.z - CZ));
    const near = playerD <= MAX_DIST; // gameplay range only; rendering sleeps on camD / rideD below
    this.wasOpen = g.gfx.timeOfDay >= OPEN && g.gfx.timeOfDay < CLOSE;
    if (this.wasVisible !== near) { this.wasVisible = near; if (!near) this.setHint(''); }
    // Visibility written only on change; never hidden within 60 m of the camera or the player ride.
    const frontWant = camD <= SLEEP_DIST || rideD <= KEEP_DIST;
    if (this.shownFront !== frontWant) { this.shownFront = frontWant; this.front.visible = frontWant; }
    const groupWant = frontWant && (this.wasOpen || this.mode !== 'none');
    if (this.shownGroup !== groupWant) { this.shownGroup = groupWant; this.group.visible = groupWant; }
    this.feedCd = Math.max(0, this.feedCd - dt); this.cafeCd = Math.max(0, this.cafeCd - dt);
    this.leanT = Math.max(0, this.leanT - dt);
    if (!this.wasVisible) {
      if (this.mode === 'flags') this.endFlags('Left the zoo');
      else if (this.mode === 'sight') this.endSight(false);
      else if (this.mode !== 'none') this.endMode('Left the zoo', 0);
      return;
    }
    this.updateGiraffe(dt, camD);
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'HAVOC BAY ZOO', small: 'Giraffe feeder: 5 dollars · keeper desk: 5 min shift · cafe: 8 dollars' }); }
    g.frameBlips.push({ x: FEEDER.x, z: FEEDER.z, color: '#f2b705', size: 1.4 });
    this.lamp.intensity = g.gfx.night * 50;
    if (this.mode === 'keeper') {
      this.modeT += dt;
      if (this.modeT >= SHIFT_TIME || g.player.vehicle || g.dead) this.endMode('Shift over', 0);
      else this.updateHold(dt);
    } else if (this.mode === 'sight') this.updateSight(dt);
    else if (this.mode === 'feed') this.updateHold(dt);
    else if (this.mode === 'flags') this.updateFlags(dt);
    if (this.wasOpen) { this.updateAnimals(dt); this.updatePeople(dt, g.time); }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    if (this.mode !== 'none') {
      if (this.mode === 'flags') { this.setHint(''); return; }
      const t = this.currentTarget(); this.setHint(t ? `HOLD E at ${t.label} · ${this.hold.toFixed(1)}/${HOLD}s` : ''); return;
    }
    const dFeeder = Math.hypot(pp.x - FEEDER.x, pp.z - FEEDER.z);
    const dDesk = Math.hypot(pp.x - DESK.x, pp.z - DESK.z);
    const dCafe = Math.hypot(pp.x - CAFE.x, pp.z - CAFE.z);
    const dTee = Math.hypot(pp.x - TEE.x, pp.z - TEE.z);
    if (!this.wasOpen) { this.setHint(dFeeder < 3.5 || dDesk < 3 || dCafe < 3 || dTee < 3.5 ? `Zoo closed — open ${OPEN}:00-${CLOSE}:00` : ''); return; }
    if (dTee < 3.5) {
      this.setHint('E — Fairground flags · bucket 10 dollars');
      if (g.input.pressed('KeyE')) this.startFlags();
    } else if (dFeeder < 4.5) {
      (g as any).interact?.offer({
        id: 'zoo-sight-feed-start', x: FEEDER.x, y: 1, z: FEEDER.z, r: 4.5, priority: 5,
        label: `Sight Feed - ${PAY.petty} dollars, 6 feeds pay ${PAY.job}`,
        act: () => this.startSight(),
      });
      this.setHint(`Sight Feed - ${PAY.petty} dollars · 6 feeds pay ${PAY.job}`);
    } else if (dDesk < 3) {
      this.setHint('E — Keeper shift (5 min)');
      if (g.input.pressed('KeyE')) { this.mode = 'keeper'; this.modeT = 0; this.hold = 0; this.nextIdx = 0; g.bus.emit('toast', { big: 'KEEPER SHIFT', small: 'Hold E 2 s at each marked spot, in order' }); }
    } else if (dCafe < 3.2) {
      this.setHint(this.cafeCd > 0 ? 'Cafe on a break' : 'E — Ice cream · 8 dollars');
      if (g.input.pressed('KeyE') && this.cafeCd <= 0 && this.charge(8, 'ice cream')) {
        this.cafeCd = 30; g.player.health = Math.min(100, g.player.health + 20);
        g.bus.emit('toast', { big: 'ICE CREAM!', small: '+20 HP' });
      }
    } else this.setHint('');
  }
}
