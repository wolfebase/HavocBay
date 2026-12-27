/**
 * S2820 — Palm Flats Petting Zoo (rebuilt): one sand-and-coral picnic lawn,
 * a shaded feed hut and a pony ring. 11 instanced animals graze the open
 * lawn; the pony is its own mesh and sidesteps sideways when the player
 * comes within 4 m (checked once a second). Feed 2 animals with one hold
 * offer each, ride the pony through 3 wandering cones in 120 s for PAY.job
 * (a cone that bumps the pony costs 10 s), or clean 4 keeper spots.
 * Open 09:00-19:00. Block (451, 369), ground y 0.
 * At rest (closed, no run): only the 'PETTING ZOO' sign and a 2.5 m ring
 * south of the feed hut; hut, lawn, pony ring, animals, string lights and
 * roof panels show only while open or a run (feed/pony/clean/panels) is on.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { dress, type Herd } from '../render/AnimalKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = 451, CZ = 369, MAX_DIST = 600;
const OPEN = 9, CLOSE = 19;
const HUT = { x: 442, z: 360 }, DESK = { x: 447, z: 364 }, STALL = { x: 438, z: 362 };
const RING = { x: 464, z: 380 }, RING_R = 8.5;
const FEED_COST = 5, PONY_COST = 10, HOLD = 1.5;
const PONY_TIME = 120, CLEAN_TIME = 180;
const PANEL_TIME = 180, PANEL_COUNT = 6, CLOUD_CYCLE = 30, CLOUD_CLEAR = 22, CLOUD_PENALTY = 10;
// Roof panel (x, z) and its ground check spot around the hut, in check order.
const PANEL_SPOTS = [
  { x: HUT.x - 1.6, z: HUT.z - 0.8, gx: HUT.x - 1.6, gz: HUT.z - 2.6 },
  { x: HUT.x, z: HUT.z - 0.8, gx: HUT.x, gz: HUT.z - 2.6 },
  { x: HUT.x + 1.6, z: HUT.z - 0.8, gx: HUT.x + 1.6, gz: HUT.z - 2.6 },
  { x: HUT.x + 1.6, z: HUT.z + 0.8, gx: HUT.x + 2.6, gz: HUT.z + 0.8 },
  { x: HUT.x, z: HUT.z + 0.8, gx: HUT.x, gz: HUT.z + 2.6 },
  { x: HUT.x - 1.6, z: HUT.z + 0.8, gx: HUT.x - 2.6, gz: HUT.z + 0.8 },
];
const COATS = [0xd8cdb4, 0xb8b0a0, 0xe8e0cc, 0x8a6f52, 0xf0ede4, 0x9c8f7a, 0xc9a876, 0x6e6258, 0xefe6d0, 0xa89a80, 0x7a6a55];
const PERSON_HEX = [0x2fa84f, 0x2456d6, 0xe25822, 0xf2b705, 0x9b30ff, 0x26c6d9];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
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

/** Generic quadruped, +Z forward: body, neck, head, ears, 4 legs. Scale/coat per instance. */
function animalGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.34, 0.38, 0.62); body.translate(0, 0.72, 0); parts.push(tint(flat(body), 0xffffff));
  const neck = new THREE.CylinderGeometry(0.11, 0.15, 0.55, 8); neck.rotateX(0.35); neck.translate(0, 1.05, 0.52); parts.push(tint(flat(neck), 0xffffff));
  const head = new THREE.SphereGeometry(0.2, 10, 8); head.scale(1, 0.9, 1.25); head.translate(0, 1.28, 0.74); parts.push(tint(flat(head), 0xf0ece2));
  const snout = new THREE.BoxGeometry(0.16, 0.12, 0.18); snout.translate(0, 1.22, 0.95); parts.push(tint(flat(snout), 0xd8cdb4));
  for (const s of [-1, 1]) {
    const ear = new THREE.ConeGeometry(0.06, 0.22, 6); ear.translate(s * 0.12, 1.5, 0.68); parts.push(tint(flat(ear), 0xf0ece2));
    const eye = new THREE.SphereGeometry(0.032, 7, 5); eye.translate(s * 0.14, 1.34, 0.86); parts.push(tint(flat(eye), 0x141414));
    for (const dz of [0.38, -0.38]) { const leg = new THREE.CylinderGeometry(0.055, 0.05, 0.55, 6); leg.translate(s * 0.22, 0.28, dz); parts.push(tint(flat(leg), 0xe8e2d4)); }
  }
  const tail = new THREE.CylinderGeometry(0.035, 0.05, 0.3, 6); tail.rotateX(-0.6); tail.translate(0, 0.95, -0.62); parts.push(tint(flat(tail), 0xffffff));
  return mergeGeometries(parts, false)!;
}

/** The pony: animal body plus a saddle, blanket and bridle trim. */
function ponyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [animalGeometry()];
  const saddle = new THREE.BoxGeometry(0.62, 0.1, 0.7); saddle.translate(0, 1.14, 0.05); parts.push(tint(flat(saddle), 0x8a3b2e));
  const blanket = new THREE.BoxGeometry(0.78, 0.05, 0.85); blanket.translate(0, 1.08, 0.05); parts.push(tint(flat(blanket), 0x26c6d9));
  const mane = new THREE.BoxGeometry(0.12, 0.3, 0.7); mane.translate(0, 1.32, 0.42); parts.push(tint(flat(mane), 0x4a3520));
  return mergeGeometries(parts, false)!;
}

/** Simple visitor: torso, head, legs. */
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0); parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0); parts.push(tint(flat(head), 0xf0c8a0));
  const cap = new THREE.CylinderGeometry(0.18, 0.18, 0.07, 10); cap.translate(0, 1.76, 0); parts.push(tint(flat(cap), 0xe23b2e));
  for (const s of [-1, 1]) { const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0); parts.push(tint(flat(leg), 0x2456d6)); }
  return mergeGeometries(parts, false)!;
}

interface Cone { x: number; z: number; tx: number; tz: number; wait: number; h: InstHandle; }
const CLEAN_SPOTS = [
  { x: 436, z: 356, label: 'Lawn north' }, { x: 452, z: 355, label: 'String lights' },
  { x: 456, z: 373, label: 'Ring fence' }, { x: 442, z: 383, label: 'South gate' },
];

export class PettingZoo implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private front = new THREE.Group();
  private frontRing!: InstHandle;
  private kit!: THREE.Mesh;
  private animals!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private pony!: THREE.Mesh;
  private animalMat = mats.std({ vertexColors: true, roughness: 0.85 });
  private personMat = mats.std({ vertexColors: true, roughness: 0.8 });
  private ringMark!: InstHandle; private bulbs: InstHandle[] = [];
  private cones: Cone[] = [];
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private mode: 'none' | 'feed' | 'pony' | 'clean' | 'panels' = 'none';
  private modeT = 0; private nextIdx = 0; private feedTargets: number[] = [];
  private panelHandles: InstHandle[] = [];
  private panelRing!: InstHandle; private panelCloud!: InstHandle;
  private panelBlip: Blip = { x: HUT.x, z: HUT.z + 2.6, color: '#ff5a3a', size: 10 };
  private cloudT = 0; private wasCloud = false; private panelDone = 0; private panels = 0;
  private feedCd = 0; private fedTotal = 0; private cleans = 0; private rides = 0;
  private rx = RING.x; private rz = RING.z - 4; private ryaw = 0; private rspeed = 0;
  private dodgeAcc = 0; private dodgeCd = 0; private bumpCd = 0;
  private wasOpen = false; private disposed = false;
  private ax = new Float32Array(11); private az = new Float32Array(11);
  private ayaw = new Float32Array(11); private aphase = new Float32Array(11);
  private ascale = new Float32Array(11); private atimer = new Float32Array(11);
  private astate = new Uint8Array(11); private atx = new Float32Array(11); private atz = new Float32Array(11);
  private px = new Float32Array(6); private pz = new Float32Array(6);
  private pyaw = new Float32Array(6); private pphase = new Float32Array(6);
  private ptx = new Float32Array(6); private ptz = new Float32Array(6);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).pettingZoo = this;
    this.group.name = 'petting-zoo';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const rng = mulberry32(128369);
    this.buildKit();
    props.add(this.group, 'neon', { x: HUT.x, y: 4.2, z: HUT.z - 0.2, text: 'PETTING ZOO', color: 0xff9a3d });
    props.add(this.group, 'lamp', { x: CX, z: CZ - 17, color: 0xffd9a0 });
    props.add(this.group, 'stall', { x: STALL.x, z: STALL.z, rotY: 0.3, text: 'FEED', color: 0x2fa84f });
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: -0.35, text: 'TICKETS' });
    props.add(this.group, 'bench', { x: 454, z: 361, rotY: -0.2, color: 0x26c6d9 });
    props.add(this.group, 'floodlight', { x: 456, z: 372, rotY: Math.PI / 2, color: 0xffe9b0 });

    this.animals = new THREE.InstancedMesh(animalGeometry(), this.animalMat, 11);
    this.animals.name = 'petting-zoo-animals'; this.animals.frustumCulled = false;
    this.animals.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 11; i++) {
      const west = i % 2 === 0;
      this.ax[i] = west ? 438 + rng() * 16 : 458 + rng() * 10;
      this.az[i] = 356 + rng() * 24;
      this.ayaw[i] = rng() * Math.PI * 2; this.aphase[i] = rng() * Math.PI * 2; this.atimer[i] = rng() * 3;
      this.ascale[i] = i < 4 ? 1.25 : i < 8 ? 0.95 : 0.42;
      this.tmp.setHex(COATS[i % COATS.length]); this.animals.setColorAt(i, this.tmp);
    }
    if (this.animals.instanceColor) this.animals.instanceColor.needsUpdate = true;
    this.group.add(this.animals);
    this.realHerd = dress(this.animals, 'goat', { trial: true, owner: this.group });

    this.people = new THREE.InstancedMesh(personGeometry(), this.personMat, 6);
    this.people.name = 'petting-zoo-visitors'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) {
      this.px[i] = 444 + rng() * 12; this.pz[i] = 364 + rng() * 8;
      this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i];
      this.pyaw[i] = rng() * Math.PI * 2; this.pphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(PERSON_HEX[i % PERSON_HEX.length]); this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });

    this.pony = new THREE.Mesh(ponyGeometry(), this.animalMat);
    this.pony.name = 'petting-zoo-pony'; this.pony.frustumCulled = false;
    this.pony.scale.setScalar(1.15); this.pony.position.set(this.rx, 0, this.rz);
    this.group.add(this.pony);

    this.ringMark = inst.add('ring', { x: RING.x, y: 0.06, z: RING.z, scale: RING_R, color: 0xff9a3d, owner: this.group });
    for (let i = 0; i < 12; i++) {
      const x = 440 + i * 2.4, z = 366 + Math.sin(i * 1.3) * 0.4;
      this.bulbs.push(inst.add('orb', { x, y: 3.3 + Math.sin(i * 1.3) * 0.15, z, scale: 0.13, color: 0xffe9b0, owner: this.group }));
    }
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3;
      const x = RING.x + Math.cos(a) * 5, z = RING.z + Math.sin(a) * 5;
      const h = inst.add('cone', { x, y: 0, z, sx: 0.35, sy: 0.7, sz: 0.35, color: 0xe25822, owner: this.group });
      this.cones.push({ x, z, tx: x, tz: z, wait: 1 + i, h });
    }
    // Roof panels: shared-inst boxes standing on the hut roof only (no new meshes).
    for (const s of PANEL_SPOTS) this.panelHandles.push(inst.add('box', { x: s.x, y: 2.72, z: s.z, sx: 1.35, sy: 0.09, sz: 0.8, color: 0x144a8a, owner: this.group }));
    this.panelRing = inst.add('ring', { x: HUT.x, y: 0.06, z: HUT.z + 2.6, scale: 1.6, color: 0xff5a3a, owner: this.group, visible: false });
    this.panelCloud = inst.add('shadow', { x: HUT.x, y: 2.86, z: HUT.z, scale: 3.6, owner: this.group, visible: false });
    game.gfx.scene.add(this.group);
    // Rest front only: one lettered sign + one 2.5 m ring, south of the hut
    // (hut south face z 361.7, ring edge 365: over 3 m of flat ground between).
    this.front.name = 'petting-zoo-front';
    props.add(this.front, 'sign', { x: HUT.x, z: 367.5, rotY: 0, text: 'PETTING ZOO', color: 0xff9a3d });
    this.frontRing = inst.add('ring', { x: HUT.x, y: 0.06, z: 367.5, scale: 2.5, color: 0xff9a3d, owner: this.front });
    this.front.visible = false;
    game.gfx.scene.add(this.front);
  }

  busy(): boolean { return this.mode !== 'none'; }
  debug() {
    return { active: this.mode !== 'none', visible: this.group.visible, animals: 11, feeding: this.mode === 'feed',
      mode: this.mode, next: this.nextIdx, modeT: +this.modeT.toFixed(1), fedTotal: this.fedTotal, cleans: this.cleans,
      rides: this.rides, open: this.wasOpen, x: +this.rx.toFixed(1), z: +this.rz.toFixed(1),
      panels: this.mode === 'panels', panelNext: this.nextIdx, panelDone: this.panelDone, cloud: this.wasCloud, panelHeists: this.panels };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // sand-and-coral picnic lawn (one merged mesh, vertex colours)
    parts.push(part(new THREE.BoxGeometry(42, 0.35, 32), CX, -0.18, CZ, 0, 0, 0, 0xe8d9ae));
    parts.push(part(new THREE.BoxGeometry(24, 0.07, 14), 449, 0.02, 369, 0, 0, 0, 0xff8a7a)); // coral lawn
    parts.push(part(new THREE.CylinderGeometry(RING_R + 1, RING_R + 1, 0.1, 28), RING.x, 0.03, RING.z, 0, 0, 0, 0xdcc9a0)); // pony sand ring
    // shaded feed hut: walls, roof, posts, feed sacks
    parts.push(part(new THREE.BoxGeometry(4.6, 2.4, 3.4), HUT.x, 1.2, HUT.z, 0, 0, 0, 0xf2e8d5));
    parts.push(part(new THREE.BoxGeometry(5.8, 0.18, 4.6), HUT.x, 2.55, HUT.z, 0, 0, 0, 0xc74a2e));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.6, 0.14), HUT.x - 2.7, 1.3, HUT.z + 2.1, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.6, 0.14), HUT.x + 2.7, 1.3, HUT.z + 2.1, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(1.4, 0.9, 0.1), HUT.x + 2.32, 1.35, HUT.z, 0, Math.PI / 2, 0, 0x2456d6));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.55, 0.45, 0.55), HUT.x - 1.6 + i * 0.7, 0.24, HUT.z + 2.5, 0, i * 0.4, 0, 0xd8cdb4));
    // picnic tables + umbrella
    for (const [x, z] of [[449, 369], [455, 369]] as const) {
      parts.push(part(new THREE.BoxGeometry(2.6, 0.1, 1.1), x, 0.75, z, 0, 0, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(2.6, 0.1, 0.5), x, 0.5, z - 0.8, 0, 0, 0, 0x8a6a3a));
      parts.push(part(new THREE.BoxGeometry(2.6, 0.1, 0.5), x, 0.5, z + 0.8, 0, 0, 0, 0x8a6a3a));
    }
    parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 2.4, 7), 452, 1.2, 369, 0, 0, 0, 0x555b66));
    parts.push(part(new THREE.ConeGeometry(2.2, 0.9, 10), 452, 2.7, 369, 0, 0, 0, 0xf2b705));
    // troughs on the lawn edge
    for (const [x, z, ry] of [[437, 374, 0], [466, 356, Math.PI / 2]] as const) {
      parts.push(part(new THREE.BoxGeometry(2.2, 0.45, 0.6), x, 0.22, z, 0, ry, 0, 0x9c7a44));
      parts.push(part(new THREE.BoxGeometry(2.0, 0.12, 0.45), x, 0.48, z, 0, ry, 0, 0x6b7c8f));
    }
    // perimeter fence with a south gate gap at x 448-454, string-light posts
    for (let x = CX - 20; x <= CX + 20 + 0.1; x += 3.4) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), x, 0.68, CZ - 15, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), x, 0.68, CZ + 15, 0, 0, 0, 0x555b66));
    }
    for (let z = CZ - 15; z <= CZ + 15 + 0.1; z += 3.4) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), CX - 20, 0.68, z, 0, 0, 0, 0x555b66));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), CX + 20, 0.68, z, 0, 0, 0, 0x555b66));
    }
    for (const zz of [CZ - 15, CZ + 15]) {
      parts.push(part(new THREE.BoxGeometry(40, 0.09, 0.09), CX, 1.25, zz, 0, 0, 0, 0x777d88));
      parts.push(part(new THREE.BoxGeometry(40, 0.09, 0.09), CX, 0.7, zz, 0, 0, 0, 0x777d88));
    }
    for (const xx of [CX - 20, CX + 20]) {
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 30), xx, 1.25, CZ, 0, 0, 0, 0x777d88));
      parts.push(part(new THREE.BoxGeometry(0.09, 0.09, 30), xx, 0.7, CZ, 0, 0, 0, 0x777d88));
    }
    parts.push(part(new THREE.BoxGeometry(2.8, 1.3, 0.1), 449, 0.65, CZ + 15, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(2.8, 1.3, 0.1), 453, 0.65, CZ + 15, 0, 0, 0, 0x8a6a3a));
    for (let i = 0; i <= 5; i++) parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 3.5, 6), 440 + i * 2.5, 1.75, 366, 0, 0, 0, 0x555b66));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.02, side: THREE.DoubleSide }));
    this.kit.name = 'petting-zoo-kit'; this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }

  private setHud(text: string) {
    if (text === this.lastHud || !this.hud) return;
    this.lastHud = text; this.hud.textContent = text; this.hud.style.display = text ? '' : 'none';
  }
  private place(i: number, pitch: number, roll: number, yOff: number) {
    this.euler.set(pitch, this.ayaw[i], roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.ax[i], yOff, this.az[i]); this.scl.setScalar(this.ascale[i]);
    this.mat.compose(this.pos, this.quat, this.scl); this.animals.setMatrixAt(i, this.mat);
  }
  private placePerson(i: number, yOff = 0) {
    this.euler.set(0, this.pyaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.px[i], yOff, this.pz[i]); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl); this.people.setMatrixAt(i, this.mat);
  }
  private newTarget(i: number) {
    if (i % 2 === 0) { this.atx[i] = 437 + Math.random() * 18; this.atz[i] = 355 + Math.random() * 26; }
    else { this.atx[i] = 458 + Math.random() * 11; this.atz[i] = 355 + Math.random() * 14; }
  }
  private steer(i: number, dt: number, speed: number): boolean {
    const dx = this.atx[i] - this.ax[i], dz = this.atz[i] - this.az[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return true;
    const step = Math.min(d, speed * dt); this.ax[i] += (dx / d) * step; this.az[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz); let dy = want - this.ayaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.ayaw[i] += dy * Math.min(1, 5 * dt);
    return false;
  }

  private startFeed() {
    if (this.feedCd > 0 || !charge(this.game, FEED_COST, 'feed bag')) {
      this.game.hud.toast('NOT ENOUGH CASH', `Feed bag costs ${FEED_COST} dollars`); return;
    }
    const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    this.feedTargets = [pool.splice(Math.floor(Math.random() * pool.length), 1)[0], pool[Math.floor(Math.random() * pool.length)]];
    this.mode = 'feed'; this.modeT = 0; this.nextIdx = 0;
    this.game.hud.toast('FEEDING TIME!', 'Feed 2 animals - hold the prompt by each');
  }
  private startClean() {
    this.mode = 'clean'; this.modeT = 0; this.nextIdx = 0;
    this.game.hud.toast('KEEPER SHIFT', 'Hold the prompt at each marked spot, in order');
  }
  private startPony() {
    if (!charge(this.game, PONY_COST, 'pony ride')) { this.game.hud.toast('NOT ENOUGH CASH', `Pony ride costs ${PONY_COST} dollars`); return; }
    this.mode = 'pony'; this.modeT = 0; this.nextIdx = 0; this.bumpCd = 0;
    this.rx = RING.x - 4; this.rz = RING.z; this.ryaw = Math.PI / 2; this.rspeed = 0;
    const p = this.game.player; p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, 0, this.rz)); p.facing = this.ryaw;
    this.game.hud.toast('PONY RIDE!', 'Ride through all 3 wandering cones');
  }
  private startPanels() {
    if (this.mode !== 'none' || !this.wasOpen) return;
    this.mode = 'panels'; this.modeT = 0; this.nextIdx = 0; this.panelDone = 0; this.cloudT = 0; this.wasCloud = false;
    this.refreshPanels();
    this.game.bus.emit('mission', { kind: 'start', id: 'petting-zoo-panels', text: 'Check 6 roof panels in order' });
    this.game.hud.toast('ROOF PANELS!', `Check 6 panels in order - finish pays ${PAY.big} dollars`);
    this.game.wanted.addHeat(25);
    this.panelSound();
  }
  private refreshPanels() {
    for (let i = 0; i < this.panelHandles.length; i++) {
      const h = this.panelHandles[i];
      if (i < this.nextIdx) h.setColor(0x3cdc5a);
      else if (this.wasCloud) h.setColor(0x6b7c8c);
      else if (i === this.nextIdx) h.setColor(0xff9a3d);
      else h.setColor(0x144a8a);
    }
    this.panelCloud.setVisible(this.wasCloud && this.mode === 'panels');
  }
  private panelSound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(HUT.x, 1, HUT.z) }); } catch { /* no audio */ }
  }
  private checkPanel() {
    if (this.mode !== 'panels' || this.nextIdx >= PANEL_COUNT) return;
    if (this.wasCloud) {
      this.modeT += CLOUD_PENALTY;
      this.game.hud.toast('CLOUD BANK', `Panel hidden by cloud - -${CLOUD_PENALTY} seconds`);
    }
    this.nextIdx++; this.panelDone++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'roof panel check' });
    this.game.hud.toast(`PANEL ${this.panelDone}/${PANEL_COUNT} CHECKED`, `+${PAY.petty} dollars`);
    this.game.wanted.addHeat(25);
    this.panelSound();
    if (this.nextIdx >= PANEL_COUNT) this.finishPanels(); else this.refreshPanels();
  }
  private finishPanels() {
    this.mode = 'none'; this.nextIdx = 0; this.panels++;
    this.panelRing.setVisible(false); this.panelCloud.setVisible(false);
    for (const h of this.panelHandles) h.setColor(0x144a8a);
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'roof panel sweep' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'petting-zoo-panels' });
    this.game.hud.toast('ROOF SWEPT!', `+${PAY.big} dollars - all 6 panels checked`);
    this.game.wanted.addHeat(100);
    this.setHud('');
  }
  private failPanels(reason: string) {
    this.mode = 'none'; this.nextIdx = 0; this.wasCloud = false;
    this.panelRing.setVisible(false); this.panelCloud.setVisible(false);
    for (const h of this.panelHandles) h.setColor(0x144a8a);
    this.game.bus.emit('mission', { kind: 'fail', id: 'petting-zoo-panels' });
    this.game.hud.toast('PANEL SWEEP FAILED', reason);
    this.setHud('');
  }
  private endMode(reason: string, pay: number, respawn = true) {
    const p = this.game.player;
    this.mode = 'none'; this.nextIdx = 0; p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawn) p.teleport(new THREE.Vector3(HUT.x + 1, 0, HUT.z + 2));
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Petting Zoo' });
    this.game.hud.toast(reason, pay > 0 ? `+${pay} dollars` : 'No pay');
    this.setHud('');
  }

  private offer(o: { id: string; x: number; y?: number; z: number; r: number; priority: number; hold?: number; label: string; act: () => void }) {
    (this.game as any).interact?.offer({ ...o, y: o.y ?? 1 });
  }

  private updateCones(dt: number) {
    for (const c of this.cones) {
      if (c.wait > 0) { c.wait -= dt; continue; }
      const dx = c.tx - c.x, dz = c.tz - c.z, d = Math.hypot(dx, dz);
      if (d < 0.3) { c.wait = 1 + Math.random() * 2.5; const a = Math.random() * Math.PI * 2, r = Math.random() * 7;
        c.tx = RING.x + Math.cos(a) * r; c.tz = RING.z + Math.sin(a) * r; continue; }
      const step = Math.min(d, 0.7 * dt); c.x += (dx / d) * step; c.z += (dz / d) * step;
      c.h.setTRS(c.x, 0, c.z, 0.35, 0.7, 0.35, Math.atan2(dx, dz));
    }
  }

  /** 1 Hz: the pony sidesteps away from a player standing within 4 m. */
  private dodgePony() {
    if (this.mode !== 'none' || this.dodgeCd > 0) return;
    const p = this.game.player.position;
    const dx = this.rx - p.x, dz = this.rz - p.z, d = Math.hypot(dx, dz);
    if (d >= 4 || d < 0.01) return;
    const side = Math.random() < 0.5 ? 1 : -1;
    const nx = this.rx + (-dz / d) * side * 2.6, nz = this.rz + (dx / d) * side * 2.6;
    const ox = nx - RING.x, oz = nz - RING.z, od = Math.hypot(ox, oz);
    if (od > RING_R - 1) { this.rx = RING.x + (ox / od) * (RING_R - 1); this.rz = RING.z + (oz / od) * (RING_R - 1); }
    else { this.rx = nx; this.rz = nz; }
    this.ryaw = Math.atan2(this.rx - p.x, this.rz - p.z); this.dodgeCd = 3;
    this.game.hud.toast('PONY SIDESTEPS!', 'It dodges your ring - chase it');
  }

  private updatePony(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.health <= 0 || g.dead) { this.endMode('Ride over', 0); return; }
    this.modeT += dt; this.bumpCd = Math.max(0, this.bumpCd - dt);
    if (this.modeT >= PONY_TIME) { this.endMode('Time is up', 0); return; }
    this.ryaw += inp.axis('KeyA', 'KeyD') * 2.4 * dt * (this.rspeed < 0.5 ? 0.5 : 1);
    const want = inp.down('KeyW') ? 5.2 : inp.down('KeyS') ? -2.4 : 0;
    this.rspeed += (want - this.rspeed) * Math.min(1, 3.2 * dt);
    if (inp.pressed('KeyE') && Math.abs(this.rspeed) < 1) { this.endMode('Stepped off', 0); return; }
    this.rx += Math.sin(this.ryaw) * this.rspeed * dt;
    this.rz += Math.cos(this.ryaw) * this.rspeed * dt;
    const dx = this.rx - RING.x, dz = this.rz - RING.z, od = Math.hypot(dx, dz);
    if (od > RING_R) { this.rx = RING.x + (dx / od) * RING_R; this.rz = RING.z + (dz / od) * RING_R; }
    for (let k = 0; k < this.cones.length; k++) {
      const c = this.cones[k], d = Math.hypot(this.rx - c.x, this.rz - c.z);
      if (k === this.nextIdx) {
        if (d < 1.6) {
          this.nextIdx++; c.h.setColor(0x3cdc5a);
          if (this.nextIdx >= 3) { this.rides++; this.endMode('RING COMPLETE!', PAY.job); return; }
          this.game.hud.toast(`CONE ${this.nextIdx}/3!`, 'Keep chasing the next one');
        }
      } else if (d < 1.0 && this.bumpCd <= 0) {
        this.bumpCd = 2; this.modeT += 10;
        c.x += (c.x - this.rx) * 0.4; c.z += (c.z - this.rz) * 0.4;
        this.game.hud.toast('CONE BUMP!', 'The pony tripped - 10 seconds lost');
      }
    }
    p.teleport(new THREE.Vector3(this.rx, 0, this.rz)); p.facing = this.ryaw;
    this.pony.position.set(this.rx, Math.abs(Math.sin(g.time * 6)) * 0.08, this.rz);
    this.pony.rotation.set(Math.sin(g.time * 6) * 0.04, this.ryaw, 0);
    const left = Math.max(0, Math.ceil(PONY_TIME - this.modeT));
    this.setHud(`CONES ${this.nextIdx}/3 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left`);
  }

  private updatePeople(dt: number, t: number) {
    for (let i = 0; i < 6; i++) {
      const dx = this.ptx[i] - this.px[i], dz = this.ptz[i] - this.pz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || Math.random() < 0.002) {
        if (i % 3 === 2) { this.ptx[i] = HUT.x + (Math.random() - 0.5) * 4; this.ptz[i] = HUT.z + 3; }
        else { this.ptx[i] = 444 + Math.random() * 12; this.ptz[i] = 364 + Math.random() * 8; }
        continue;
      }
      const step = Math.min(d, 1.1 * dt);
      this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz); let dy = want - this.pyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.pyaw[i] += dy * Math.min(1, 4 * dt);
      this.placePerson(i, Math.abs(Math.sin(t * 5 + this.pphase[i])) * 0.04);
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= MAX_DIST;
    this.wasOpen = g.gfx.timeOfDay >= OPEN && g.gfx.timeOfDay < CLOSE;
    // Rest front always when near; kit, animals, pony ring, bulbs only while open or a run is on.
    this.front.visible = near;
    this.group.visible = near && (this.wasOpen || this.mode !== 'none');
    if (!near) { if (this.mode === 'panels') this.failPanels('Left the hut'); else if (this.mode !== 'none') this.endMode('Left the zoo', 0); this.setHud(''); return; }
    this.feedCd = Math.max(0, this.feedCd - dt);
    this.dodgeCd = Math.max(0, this.dodgeCd - dt);
    if (this.wasOpen) this.updateCones(dt);
    if (this.mode === 'pony') { this.updatePony(dt); this.updatePeople(dt, g.time); this.people.instanceMatrix.needsUpdate = true; return; }
    if (this.wasOpen) {
      for (let i = 0; i < 11; i++) {
        this.atimer[i] -= dt;
        if (this.astate[i] === 0) {
          if (this.atimer[i] <= 0) { this.atimer[i] = 2 + Math.random() * 4; this.astate[i] = Math.random() < 0.55 ? 1 : 2; this.newTarget(i); }
          this.place(i, Math.sin(g.time * 1.5 + this.aphase[i]) > 0.92 ? -0.18 : 0, Math.sin(g.time * 0.8 + this.aphase[i]) * 0.05, 0);
        } else if (this.astate[i] === 1) {
          if (this.steer(i, dt, 0.8)) { this.astate[i] = 0; this.atimer[i] = 2 + Math.random() * 4; }
          this.place(i, Math.abs(Math.sin(g.time * 5 + this.aphase[i])) * 0.1, Math.sin(g.time * 3 + this.aphase[i]) * 0.04, 0);
        } else {
          this.atimer[i] += dt;
          const k = Math.min(1, this.atimer[i] / 1.2);
          this.place(i, 0, 0, Math.sin(Math.PI * k) * (i < 8 ? 0.25 : 0.45));
          if (k >= 1) { this.astate[i] = 0; this.atimer[i] = 1 + Math.random() * 3; }
        }
      }
      this.updatePeople(dt, g.time);
      // 1 Hz pony dodge check
      this.dodgeAcc += dt;
      if (this.dodgeAcc >= 1) { this.dodgeAcc = 0; this.dodgePony(); }
      if (this.mode === 'none') {
        this.pony.position.set(this.rx, 0, this.rz); this.pony.rotation.y = this.ryaw;
      }
    }
    this.animals.instanceMatrix.needsUpdate = true;
    this.people.instanceMatrix.needsUpdate = true;
    if (this.mode === 'panels') {
      if (g.dead) { this.failPanels('You went down at the hut'); return; }
      this.modeT += dt;
      const wasCloud = this.wasCloud;
      this.cloudT += dt; if (this.cloudT >= CLOUD_CYCLE) this.cloudT -= CLOUD_CYCLE;
      this.wasCloud = this.cloudT >= CLOUD_CLEAR;
      if (this.wasCloud !== wasCloud) {
        if (this.wasCloud) this.game.hud.toast('CLOUD BANK', 'Cloud cover hides the panels for 8 seconds');
        this.refreshPanels();
      }
      if (this.modeT >= PANEL_TIME) { this.failPanels('Out of time - the keeper clocked you off'); return; }
      const s = PANEL_SPOTS[this.nextIdx];
      if (!s) { this.finishPanels(); return; }
      const left = Math.max(0, PANEL_TIME - this.modeT);
      this.panelBlip.x = s.gx; this.panelBlip.z = s.gz;
      this.panelBlip.color = this.wasCloud ? '#6b7c8c' : '#ff5a3a';
      g.frameBlips.push(this.panelBlip);
      this.panelRing.set(s.gx, 0.06, s.gz, 1.6 + Math.sin(g.time * 5) * 0.15);
      this.panelRing.setColor(this.wasCloud ? 0x6b7c8c : 0xff5a3a);
      this.panelRing.setVisible(true);
      this.setHud(`PANEL ${this.nextIdx + 1}/${PANEL_COUNT} - ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left${this.wasCloud ? ' - CLOUD BANK!' : ''}`);
      if (!g.player.vehicle) this.offer({ id: 'petting-zoo-panel', x: s.gx, z: s.gz, r: 3.2, priority: 6, hold: HOLD,
        label: `Hold to check panel ${this.nextIdx + 1}/${PANEL_COUNT} - +${PAY.petty} dollars${this.wasCloud ? ' (cloud bank: -10 seconds)' : ''}`,
        act: () => this.checkPanel() });
      return;
    }
    if (g.player.vehicle || g.dead) { this.setHud(''); return; }
    // One hold offer each: feed bag, pony ride, keeper spot (phone-friendly).
    if (this.mode === 'feed') {
      const i = this.feedTargets[this.nextIdx];
      if (i === undefined) { this.endMode('ALL FED!', 40 + Math.floor(Math.random() * 41)); this.fedTotal++; this.feedCd = 15; return; }
      this.setHud(`FEED ${i < 4 ? 'LLAMA' : i < 8 ? 'GOAT' : 'RABBIT'} ${this.nextIdx + 1}/2`);
      this.offer({ id: 'petting-zoo-feed-target', x: this.ax[i], z: this.az[i], r: 3.2, priority: 4, hold: HOLD,
        label: 'Feed animal', act: () => { this.nextIdx++; this.game.hud.toast('NOM NOM!', `Animal fed (${this.nextIdx}/2)`); } });
      return;
    }
    if (this.mode === 'clean') {
      this.modeT += dt;
      if (this.modeT >= CLEAN_TIME) { this.endMode('Shift over', 0); return; }
      const s = CLEAN_SPOTS[this.nextIdx];
      if (!s) { this.cleans++; this.endMode('YARD SPARKLING!', 150 + Math.floor(Math.random() * 101)); return; }
      this.setHud(`CLEAN ${s.label.toUpperCase()} ${this.nextIdx + 1}/4`);
      this.offer({ id: `petting-zoo-clean-${this.nextIdx}`, x: s.x, z: s.z, r: 3.2, priority: 4, hold: HOLD,
        label: `Clean ${s.label}`, act: () => { this.nextIdx++; this.game.hud.toast('SPARKLING!', `Spot cleaned (${this.nextIdx}/4)`); } });
      return;
    }
    if (!this.wasOpen) { this.setHud(''); return; }
    const dStall = Math.hypot(pp.x - STALL.x, pp.z - STALL.z);
    const dDesk = Math.hypot(pp.x - DESK.x, pp.z - DESK.z);
    const dPony = Math.hypot(pp.x - RING.x, pp.z - RING.z);
    const dHut = Math.hypot(pp.x - HUT.x, pp.z - (HUT.z + 2.6));
    if (dHut < 3.2) {
      this.setHud(`Roof panels - 6 checks, finish pays ${PAY.big} dollars`);
      this.offer({ id: 'petting-zoo-panels', x: HUT.x, z: HUT.z + 2.6, r: 3.2, priority: 4, hold: HOLD, label: `Check the roof panels - finish pays ${PAY.big} dollars`, act: () => this.startPanels() });
    } else if (dStall < 3.5) {
      this.setHud(this.feedCd > 0 ? 'Feed bags restocking' : 'Feed bag - 5 dollars');
      if (this.feedCd <= 0) this.offer({ id: 'petting-zoo-feed', x: STALL.x, z: STALL.z, r: 3.5, priority: 4, hold: HOLD, label: `Feed bag - ${FEED_COST} dollars`, act: () => this.startFeed() });
    } else if (dDesk < 3) {
      this.setHud('Keeper cleaning shift');
      this.offer({ id: 'petting-zoo-clean', x: DESK.x, z: DESK.z, r: 3, priority: 4, hold: HOLD, label: 'Start keeper shift', act: () => this.startClean() });
    } else if (dPony < 4) {
      this.setHud(`Pony ride - ${PONY_COST} dollars`);
      this.offer({ id: 'petting-zoo-pony', x: RING.x, z: RING.z, r: 4, priority: 4, hold: HOLD, label: `Pony ride - ${PONY_COST} dollars`, act: () => this.startPony() });
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.folk?.dispose();
    this.realHerd?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.front);
    this.frontRing?.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const c of this.cones) c.h.remove();
    for (const b of this.bulbs) b.remove();
    for (const h of this.panelHandles) h.remove();
    this.panelRing?.remove(); this.panelCloud?.remove();
    this.ringMark?.remove();
    this.hud?.remove();
    delete (this.game as any).pettingZoo;
  }
}
