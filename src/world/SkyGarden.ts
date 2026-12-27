/**
 * S138 - The Bayline Sky Garden. A 22 x 13 m open-air rooftop pavilion on a
 * purpose-built 9 m raised deck at block centre (82, 123), reached by a
 * stepped stair up the west side, north door at (82, 115) facing -z.
 * Six raised beds, four beehives, pergola with string lights, harvest
 * table, compost corner and glass lean-to. 24 instanced bees fly hive-to-bed
 * loops, 2 gardeners and 6 visitors stroll, tomatoes ripen on a 20-minute
 * cycle. DO: E at a bed starts a 5-minute tending shift (6 beds in order,
 * hold E 2 s each, thirsty beds first pay a bonus) for 120-250 dollars;
 * E at a beehive runs a 60 s honey check (3 timing-bar hits) for 50 dollars
 * and +10 HP; E at the harvest table buys a 10 dollar tomato crate (+20 HP).
 * Open 07:00-21:00. One merged DressKit mesh, plants/bees/people instanced.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';

const FRONT_X = 94, FRONT_Z = 131; // ground front on the pavement east of street x = 82: only a GARDEN sign + one ring at rest

const CX = 82, CZ = 123, W = 22, D = 13, DECK_H = 9;
const OPEN = 7, CLOSE = 21, SHIFT_TIME = 300, HOLD = 2;
const BEE_N = 24, PLANT_N = 48;
const WOOD = 0x8a6a3a, WOOD_D = 0x5e4526, TERRA = 0xb85a3a, SOIL = 0x4a3826;
const LEAF = 0x3f9a44, LEAF2 = 0x5ab84e, RED = 0xe23b2e, HONEY = 0xf2b705;

const BEDS: { x: number; z: number; yaw: number }[] = [
  { x: CX - 7.5, z: CZ - 3.4, yaw: 0 }, { x: CX - 2.5, z: CZ - 3.4, yaw: 0 }, { x: CX + 2.5, z: CZ - 3.4, yaw: 0 },
  { x: CX - 7.5, z: CZ + 3.4, yaw: 0 }, { x: CX - 2.5, z: CZ + 3.4, yaw: 0 }, { x: CX + 2.5, z: CZ + 3.4, yaw: 0 },
];
const HIVES: { x: number; z: number }[] = [
  { x: CX + 8.6, z: CZ - 4.6 }, { x: CX + 8.6, z: CZ - 1.2 }, { x: CX + 8.6, z: CZ + 2.2 }, { x: CX + 8.6, z: CZ + 5.0 },
];
const HARVEST = { x: CX - 7.5, z: CZ };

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

/** Tomato plant: stem, foliage lumps, fruit cluster. Instance colour = ripeness tint. */
function plantGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stem = new THREE.CylinderGeometry(0.035, 0.05, 0.55, 5); stem.translate(0, 0.28, 0);
  parts.push(tint(flat(stem), 0x2e7a3a));
  for (const [x, y, z, r] of [[0, 0.62, 0, 0.34], [-0.22, 0.5, 0.08, 0.24], [0.22, 0.5, -0.08, 0.24], [0.05, 0.85, 0.05, 0.26]] as const) {
    const s = new THREE.SphereGeometry(r, 8, 6); s.scale(1, 0.75, 1); s.translate(x, y, z); parts.push(tint(flat(s), 0xffffff));
  }
  for (const [x, y, z] of [[-0.16, 0.42, 0.14], [0.16, 0.38, -0.12], [0.02, 0.55, -0.2]] as const) {
    const f = new THREE.SphereGeometry(0.09, 7, 6); f.translate(x, y, z); parts.push(tint(flat(f), 0xe23b2e));
  }
  return mergeGeometries(parts, false)!;
}

/** Simple deck person: torso, head, cap, legs. Instance colour = shirt. */
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0); parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0); parts.push(tint(flat(head), 0xf0c8a0));
  const cap = new THREE.CylinderGeometry(0.18, 0.18, 0.07, 10); cap.translate(0, 1.76, 0); parts.push(tint(flat(cap), 0xe23b2e));
  for (const s of [-1, 1]) { const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0); parts.push(tint(flat(leg), 0x2456d6)); }
  return mergeGeometries(parts, false)!;
}

export class SkyGarden implements System {
  static anchor = { x: FRONT_X, z: FRONT_Z, r: 45 };
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private kitGroup = new THREE.Group(); // rooftop deck, beds, hives: shown only while the garden is open (07:00-21:00)
  private ring: ReturnType<typeof inst.add> | null = null;
  private plants!: THREE.InstancedMesh;
  private bees!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private markers: THREE.Mesh[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private doorLeaf!: THREE.Mesh;
  private signMat!: THREE.MeshStandardMaterial;
  private lamp!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private dummy = new THREE.Object3D();
  private tmp = new THREE.Color();
  private px = new Float32Array(8); private pz = new Float32Array(8);
  private pyaw = new Float32Array(8); private pphase = new Float32Array(8);
  private ptx = new Float32Array(8); private ptz = new Float32Array(8);
  private beeHive = new Uint8Array(BEE_N); private beeBed = new Uint8Array(BEE_N);
  private beePhase = new Float32Array(BEE_N); private beeSpeed = new Float32Array(BEE_N);
  private shiftOn = false; private shiftLeft = 0; private shiftNext = 0; private holdT = 0;
  private honeyOn = false; private honeyLeft = 0; private honeyHits = 0; private honeySweep = 0;
  private crateCdUntil = 0; private ripenT = 0; private lastHint = ''; private lastBody = '';
  private wasOpen = false;

  constructor(private game: Game) {
    (game as any).skyGarden = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8ffd0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(14,26,12,.92);border:1px solid #5ab84e;border-radius:10px;padding:12px 16px;color:#d8ffd8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(90,184,78,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#9affa0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#3f9a44,#ffd76a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16281a;border:1px solid #5ab84e;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    // Move everything build() made into the open-hours-only kit, so at rest the
    // pavement shows only the ground GARDEN sign + one ring at (94, 131).
    this.kitGroup.name = 'skygarden-kit-only';
    this.group.add(this.kitGroup);
    for (const c of [...this.group.children]) if (c !== this.kitGroup) this.kitGroup.add(c);
    props.add(this.group, 'sign', { x: FRONT_X, z: FRONT_Z, rotY: -Math.PI / 2, text: 'GARDEN', color: 0x3f9a44 });
    this.ring = inst.add('ring', { x: FRONT_X, y: 0.05, z: FRONT_Z, scale: 1.4, color: 0x5ae86a, owner: this.group });
    this.kitGroup.visible = this.open();
    this.group.visible = true;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.open() || this.shiftOn || this.honeyOn, visible: this.kitGroup.visible,
      bees: BEE_N, tending: this.shiftOn ? this.shiftNext : 0, shiftActive: this.shiftOn,
      honey: this.honeyOn, open: this.open(), ripeness: +this.ripeness().toFixed(2),
      x: CX, z: CZ, deckY: +(this.base + DECK_H).toFixed(2), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private dy() { return this.base + DECK_H; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  /** 0..1 ripeness over a 20-minute cycle. */
  private ripeness() { return ((this.game.time % 1200) + 1200) % 1200 / 1200; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private onDeck() { return this.game.player.position.y > this.dy() - 1.5 && this.dist(CX, CZ) < 20; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }

  private build() {
    const dy = this.dy(), b = this.base;
    const k = new DressKit(256);
    k.box(CX, dy - 0.35, CZ, W, 0.35, D, 0x9a8a70);
    k.box(CX, dy, CZ, W - 0.4, 0.1, D - 0.4, 0x6f9a4a);
    for (const [px, pz] of [[CX - 10, CZ - 5.5], [CX, CZ - 5.5], [CX + 10, CZ - 5.5], [CX - 10, CZ + 5.5], [CX, CZ + 5.5], [CX + 10, CZ + 5.5]] as const) {
      k.box(px, b, pz, 1.1, DECK_H - 0.35, 1.1, 0x6b5a42); this.solid(px, b, pz, 0.55, (DECK_H - 0.35) / 2, 0.55);
    }
    this.solid(CX, dy - 0.35, CZ, W / 2, 0.175, D / 2);
    for (const s of [-1, 1]) {
      k.box(CX + s * (W / 2 - 0.1), dy, CZ, 0.12, 1.0, D, WOOD_D);
      k.box(CX + s * (W / 2 - 0.1), dy + 1.0, CZ, 0.14, 0.09, D, WOOD);
      this.solid(CX + s * (W / 2 - 0.1), dy, CZ, 0.06, 0.5, D / 2);
    }
    // south + east low walls (north left open for the door, west for the stair)
    k.box(CX, dy, CZ + D / 2 - 0.1, W, 1.05, 0.12, WOOD);
    k.box(CX + W / 2 - 0.1, dy, CZ, 0.12, 1.05, D, WOOD);
    this.solid(CX, dy, CZ + D / 2 - 0.1, W / 2, 0.52, 0.06);
    this.solid(CX + W / 2 - 0.1, dy, CZ, 0.06, 0.52, D / 2);
    // ---- north wall with door gap at (82, 115) facing -z ----
    const nz = CZ - D / 2;
    k.box(CX - 5.2, dy, nz, W / 2 - 1.3, 2.6, 0.15, 0xd8d0b8);
    k.box(CX + 5.2, dy, nz, W / 2 - 1.3, 2.6, 0.15, 0xd8d0b8);
    k.box(CX, dy + 2.2, nz, 2.6, 0.4, 0.15, 0xd8d0b8);
    this.solid(CX - 5.2, dy, nz, W / 4 - 0.65, 1.3, 0.08);
    this.solid(CX + 5.2, dy, nz, W / 4 - 0.65, 1.3, 0.08);
    this.solid(CX, dy + 2.2, nz, 1.3, 0.2, 0.08);
    this.doorLeaf = new THREE.Mesh(new THREE.BoxGeometry(2.4, 2.2, 0.07),
      mats.std({ color: 0x3f7a34, roughness: 0.6 }));
    this.doorLeaf.position.set(CX - 1.2, dy + 1.1, nz - 0.05);
    this.doorLeaf.name = 'skygarden-door';
    this.group.add(this.doorLeaf);
    for (const px of [-9.5, -4.8, 0, 4.8, 9.5]) for (const pz of [-5.2, 5.2]) k.box(CX + px, dy, CZ + pz, 0.18, 2.9, 0.18, WOOD_D);
    for (const pz of [-5.2, 5.2]) k.box(CX, dy + 2.9, CZ + pz, W, 0.16, 0.18, WOOD);
    for (let i = 0; i < 11; i++) k.box(CX - 9.5 + i * 1.9, dy + 3.0, CZ, 0.14, 0.12, D + 0.4, WOOD);
    for (let i = 0; i < 24; i++) k.lump(CX - 9.5 + (i % 12) * 1.7, dy + 2.75, CZ + (i < 12 ? -5.2 : 5.2), 0.07, 0.07, 0.07, 0xffd76a, 0, 1.8);
    // ---- 6 raised beds with soil ----
    for (const bed of BEDS) {
      k.box(bed.x, dy, bed.z, 4.4, 0.42, 1.9, TERRA);
      k.box(bed.x, dy + 0.42, bed.z, 4.1, 0.12, 1.6, SOIL);
      this.solid(bed.x, dy, bed.z, 2.2, 0.21, 0.95);
    }
    // ---- 4 beehives + flight boards ----
    for (const h of HIVES) {
      k.box(h.x, dy, h.z, 0.8, 0.85, 0.8, 0xe8c868); k.box(h.x, dy + 0.85, h.z, 0.9, 0.12, 0.9, 0xc79a3a, 0, 1.2);
      k.prism(h.x, dy + 0.97, h.z, 0.52, 0.5, 0xf2b705, 6, 1.0); k.box(h.x - 0.7, dy, h.z, 1.1, 0.06, 0.35, WOOD_D);
      this.solid(h.x, dy, h.z, 0.4, 0.42, 0.4);
    }
    // ---- harvest table + compost corner + greenhouse lean-to ----
    k.box(HARVEST.x, dy, HARVEST.z, 2.6, 0.85, 0.9, WOOD);
    k.box(HARVEST.x, dy + 0.85, HARVEST.z, 2.8, 0.07, 1.0, WOOD_D);
    for (let i = 0; i < 4; i++) k.lump(HARVEST.x - 1 + i * 0.66, dy + 0.96, HARVEST.z, 0.2, 0.13, 0.2, i % 2 ? RED : 0xf2782e);
    this.solid(HARVEST.x, dy, HARVEST.z, 1.3, 0.42, 0.45);
    k.lump(CX - 9.6, dy, CZ + 4.6, 1.1, 0.7, 1.0, 0x5a4630);
    k.lump(CX - 9.6, dy + 0.5, CZ + 4.6, 0.8, 0.5, 0.8, 0x6e583e);
    k.box(CX - 9.6, dy, CZ + 4.6, 2.4, 0.12, 2.0, WOOD_D);
    const glass = mats.std({ color: 0x9ad8d0, transparent: true, opacity: 0.25, roughness: 0.05, metalness: 0.5, depthWrite: false });
    const roof = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.08, 3.4), glass);
    roof.position.set(CX + 7.6, dy + 2.1, CZ - 4.4); roof.rotation.z = 0.32;
    const back = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.2, 0.06), glass);
    back.position.set(CX + 9.6, dy + 1.1, CZ - 4.4);
    const front = new THREE.Mesh(new THREE.BoxGeometry(0.06, 1.6, 3.4), glass);
    front.position.set(CX + 5.6, dy + 0.8, CZ - 4.4);
    roof.name = 'skygarden-lean-to';
    this.group.add(roof, back, front);
    for (let i = 0; i < 6; i++) k.lump(CX + 6.4 + (i % 3) * 0.9, dy + 0.3, CZ - 5.2 + Math.floor(i / 3) * 1.6, 0.32, 0.3, 0.32, i % 2 ? LEAF : LEAF2);
    // ---- stepped stair up the west side: 36 steps, 0.25 risers, 0.45 treads ----
    const sx = CX - W / 2 - 1.0;
    for (let i = 0; i < 36; i++) {
      const topY = b + 0.25 * (i + 1);
      const z = CZ + 16.5 - i * 0.45;
      k.box(sx, topY - 0.25, z, 2.2, 0.25, 0.5, i % 2 ? 0xb8ac98 : 0xa89c84);
      this.solid(sx, topY - 0.25, z, 1.1, 0.125, 0.25);
    }
    k.box(sx - 1.05, b, CZ + D / 2 + 7.6, 0.12, DECK_H, 0.12, WOOD_D);
    k.box(sx - 1.05, dy + 0.95, CZ + D / 2 + 7.6, 0.1, 0.09, 16.6, WOOD);
    // ---- sign ----
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#123d1a'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#5ae86a'; g.shadowBlur = 16; g.fillStyle = '#d8ffe0'; g.fillText('THE SKY GARDEN', 360, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.1), this.signMat);
    sign.position.set(CX, dy + 3.1, nz - 0.15); sign.name = 'skygarden-sign';
    this.group.add(sign);
    k.flush(this.group, 'skygarden-kit', sharedDressMaterial(), 500, true);
    // ---- instanced plants (8 per bed) ----
    const rng = mulberry32(8231);
    this.plants = new THREE.InstancedMesh(plantGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), PLANT_N);
    this.plants.name = 'skygarden-plants'; this.plants.frustumCulled = false;
    let pi = 0;
    for (const bed of BEDS) for (let i = 0; i < 8; i++) {
      this.dummy.position.set(bed.x - 1.7 + i * 0.49, dy + 0.54, bed.z + (i % 2 ? 0.38 : -0.38));
      this.dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      const s = 0.9 + rng() * 0.3; this.dummy.scale.set(s, s, s);
      this.dummy.updateMatrix();
      this.plants.setMatrixAt(pi++, this.dummy.matrix);
    }
    this.plants.instanceMatrix.needsUpdate = true;
    this.group.add(this.plants);
    const beeGeo = new THREE.SphereGeometry(0.09, 7, 6); beeGeo.scale(1, 0.8, 1.4);
    this.bees = new THREE.InstancedMesh(beeGeo, mats.std({ color: 0xf2b705, roughness: 0.5, emissive: 0xaa7700, emissiveIntensity: 0.35 }), BEE_N);
    this.bees.name = 'skygarden-bees'; this.bees.frustumCulled = false;
    this.bees.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < BEE_N; i++) {
      this.beeHive[i] = i % HIVES.length; this.beeBed[i] = i % BEDS.length;
      this.beePhase[i] = rng() * Math.PI * 2; this.beeSpeed[i] = 0.5 + rng() * 0.5;
      this.tmp.setHex(i % 2 ? 0xf2b705 : 0xffd76a); this.bees.setColorAt(i, this.tmp);
    }
    if (this.bees.instanceColor) this.bees.instanceColor.needsUpdate = true;
    this.group.add(this.bees);
    this.markerMat = mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.8, roughness: 0.4 });
    for (const bed of BEDS) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.6, 0.12), this.markerMat);
      m.position.set(bed.x, dy + 0.9, bed.z - 1.1); m.name = 'skygarden-marker'; m.visible = false;
      this.group.add(m); this.markers.push(m);
    }
    // ---- instanced people: 2 gardeners + 6 visitors ----
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), 8);
    this.people.name = 'skygarden-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const shirts = [0x3f9a44, 0x2e7a3a, 0xf2b705, 0xe25822, 0x26c6d9, 0x9b30ff, 0xe23b2e, 0xf0ead8];
    for (let i = 0; i < 8; i++) {
      this.px[i] = CX - 7.5 + i * 1.4; this.pz[i] = CZ + (i % 2 ? -2 : 2);
      this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i];
      this.pyaw[i] = rng() * Math.PI * 2; this.pphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(shirts[i]); this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 40, 1.6);
    this.lamp.position.set(CX, dy + 2.6, CZ); this.group.add(this.lamp);
  }

  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -9.5, x1 = 7.5, z0 = -5, z1 = 5, L1 = x1 - x0, L2 = z1 - z0, per = 2 * L1 + 2 * L2;
    s = ((s % per) + per) % per;
    if (s < L1) { out.x = x0 + s; out.z = z0; out.yaw = Math.PI / 2; }
    else if (s < L1 + L2) { out.x = x1; out.z = z0 + (s - L1); out.yaw = 0; }
    else if (s < 2 * L1 + L2) { out.x = x1 - (s - L1 - L2); out.z = z1; out.yaw = -Math.PI / 2; }
    else { out.x = x0; out.z = z1 - (s - 2 * L1 - L2); out.yaw = Math.PI; }
  }

  private tickPeople(t: number, dt: number) {
    const open = this.open();
    const out = { x: 0, z: 0, yaw: 0 };
    for (let i = 0; i < 8; i++) {
      let x = this.px[i], z = this.pz[i], yaw = this.pyaw[i], bob = 0;
      if (i < 2) { // gardeners: idle sway at their beds
        yaw = Math.PI / 2 + Math.sin(t * 0.5 + this.pphase[i]) * 0.3;
      } else if (open) {
        this.px[i] += (this.ptx[i] - this.px[i]) * dt * 1.4;
        this.pz[i] += (this.ptz[i] - this.pz[i]) * dt * 1.4;
        if (Math.hypot(this.ptx[i] - this.px[i], this.ptz[i] - this.pz[i]) < 0.3) {
          const s = (i - 2) * 3.7 + t * 0.55; this.pathPos(s, out);
          this.ptx[i] = CX + out.x; this.ptz[i] = CZ + out.z;
        }
        const dx = this.ptx[i] - this.px[i], dz = this.ptz[i] - this.pz[i];
        if (Math.hypot(dx, dz) > 0.05) yaw = Math.atan2(dx, dz);
        bob = Math.abs(Math.sin(t * 7 + this.pphase[i])) * 0.05;
      }
      this.dummy.position.set(x, this.dy() + bob, z);
      this.dummy.rotation.set(0, yaw, Math.sin(t * 1.2 + this.pphase[i]) * 0.03);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
    this.people.visible = open;
  }

  private tickBees(t: number, dt: number) {
    const open = this.open();
    for (let i = 0; i < BEE_N; i++) {
      this.beePhase[i] += dt * this.beeSpeed[i] * (open ? 1 : 0.15);
      const h = HIVES[this.beeHive[i]], bed = BEDS[this.beeBed[i]];
      const ph = ((this.beePhase[i] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const f = ph / Math.PI; // 0..1 out, 1..2 back
      const tt = f <= 1 ? f : 2 - f;
      const x = h.x + (bed.x - h.x) * tt + Math.sin(t * 3 + i) * 0.35;
      const z = h.z + (bed.z - h.z) * tt + Math.cos(t * 2.6 + i * 1.3) * 0.35;
      const y = this.dy() + 1.1 + Math.sin(tt * Math.PI) * 1.2 + Math.sin(t * 9 + i * 2.1) * 0.12;
      this.dummy.position.set(x, y, z);
      this.dummy.rotation.set(0, Math.atan2(bed.x - h.x, bed.z - h.z) + (f <= 1 ? 0 : Math.PI), 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.bees.setMatrixAt(i, this.dummy.matrix);
    }
    this.bees.instanceMatrix.needsUpdate = true;
  }

  private tickRipeness() {
    const r = this.ripeness();
    for (let i = 0; i < PLANT_N; i++) this.plants.setColorAt(i, this.tmp.setHex(r < 0.5 ? 0x9ab84e : r < 0.8 ? 0xe07a2e : RED));
    if (this.plants.instanceColor) this.plants.instanceColor.needsUpdate = true;
  }

  private showPanel(title: string) {
    this.pTitle.textContent = title;
    this.pFill.style.width = '0%';
    this.panel.style.display = 'block';
  }

  private startShift() {
    this.shiftOn = true; this.shiftLeft = SHIFT_TIME; this.shiftNext = 0; this.holdT = 0;
    this.showPanel('TENDING SHIFT');
    this.pMark.style.display = 'none';
    this.game.bus.emit('toast', { big: 'TENDING SHIFT', small: 'Visit the 6 pulsing beds in order - thirsty beds first pay a bonus' });
  }

  private endShift(pay: boolean) {
    const done = this.shiftNext;
    this.shiftOn = false; this.holdT = 0;
    this.panel.style.display = 'none';
    for (const m of this.markers) m.visible = false;
    if (pay && done > 0) {
      const thirsty = Math.min(2, done);
      const amount = Math.min(250, 110 + 20 * done + 12 * thirsty);
      this.game.bus.emit('cash', { amount, reason: 'sky garden tending shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${done}/6 beds tended: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No beds tended - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The gardeners shake their heads' });
  }

  private updateShift(dt: number, t: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0 || this.shiftNext >= BEDS.length) { this.endShift(true); return; }
    const bed = BEDS[this.shiftNext];
    for (let i = 0; i < this.markers.length; i++) {
      this.markers[i].visible = !this.shiftOn ? false : i >= this.shiftNext;
      this.markers[i].scale.setScalar(i === this.shiftNext ? 1.3 + Math.sin(t * 6) * 0.25 : 1);
    }
    const near = this.onDeck() && this.dist(bed.x, bed.z) < 2.4;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${Math.min(100, this.holdT / HOLD * 100).toFixed(0)}%`;
      const label = `TENDING BED ${this.shiftNext + 1}/6${this.shiftNext < 2 ? ' - THIRSTY (bonus)' : ''} - HOLD E ${Math.min(100, this.holdT / HOLD * 100).toFixed(0)}% - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= HOLD) {
        this.holdT = 0; this.shiftNext++;
        this.pFill.style.width = '0%';
        if (this.shiftNext >= BEDS.length) this.endShift(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${Math.min(100, this.holdT / HOLD * 100).toFixed(0)}%`;
      const label = `NEXT BED ${this.shiftNext + 1}/6${this.shiftNext < 2 ? ' (thirsty)' : ''} - climb the west stair, then follow the pulsing marker - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  private startHoney() {
    this.honeyOn = true; this.honeyLeft = 60; this.honeyHits = 0; this.honeySweep = 0;
    this.showPanel('HONEY CHECK');
    this.pMark.style.display = 'block';
    this.game.bus.emit('toast', { big: 'HONEY CHECK', small: 'Press E when the marker is in the green zone - 3 hits' });
  }

  private endHoney(pay: boolean) {
    this.honeyOn = false;
    this.panel.style.display = 'none';
    if (pay) {
      this.game.bus.emit('cash', { amount: 50, reason: 'sky garden honey check' });
      this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'HONEY CHECK DONE', small: '+50 dollars and +10 HP - sweet!' });
    } else if (this.honeyHits > 0) {
      this.game.bus.emit('toast', { big: 'HONEY CHECK OVER', small: `Only ${this.honeyHits}/3 hits - no pay` });
    }
  }

  private updateHoney(dt: number) {
    this.honeyLeft -= dt;
    if (this.honeyLeft <= 0 || this.honeyHits >= 3) { this.endHoney(this.honeyHits >= 3); return; }
    this.honeySweep = (this.honeySweep + dt * 0.9) % 1;
    this.pMark.style.left = `${(this.honeySweep * 100).toFixed(1)}%`;
    this.pFill.style.width = `${(this.honeyHits / 3 * 100).toFixed(0)}%`;
    const inGreen = this.honeySweep > 0.45 && this.honeySweep < 0.6;
    const label = `HONEY ${this.honeyHits}/3 - ${inGreen ? 'PRESS E NOW!' : 'wait for the green zone'} - ${Math.ceil(this.honeyLeft)} s left`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    if (this.game.input.pressed('KeyE')) {
      if (inGreen) { this.honeyHits++; this.game.bus.emit('toast', { big: 'HIT!', small: `${this.honeyHits}/3 - the hive hums happily` }); }
      else this.game.bus.emit('toast', { big: 'MISS', small: 'The bees buzz disapprovingly' });
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const open = this.open();
    this.kitGroup.visible = open; // closed = only the ground GARDEN sign + ring at (94, 131); open = full rooftop garden
    if (open !== this.wasOpen) { this.wasOpen = open; if (!open) { if (this.shiftOn) this.endShift(false); if (this.honeyOn) this.endHoney(false); } }
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    this.lamp.intensity = this.game.gfx.night * 18;
    if (this.dist(CX, CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#5ae86a' });
    const near = this.dist(CX, CZ) < 600;
    if (near) {
      const t = this.game.time;
      this.tickBees(t, dt);
      this.tickPeople(t, dt);
      if (this.ripenT > 2) { this.ripenT = 0; this.tickRipeness(); } else this.ripenT += dt;
      // door leaf swings when someone is close to the north door
      const target = this.dist(CX, CZ - D / 2) < 2.6 ? -1.9 : 0;
      this.doorLeaf.rotation.y += (target - this.doorLeaf.rotation.y) * Math.min(1, dt * 6);
    }
    if (this.shiftOn) {
      if (!open || !near || this.game.player.vehicle) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyE') && this.dist(BEDS[0].x, BEDS[0].z) < 2.4 && this.shiftNext === 0) { this.endShift(false); return; }
      this.updateShift(dt, this.game.time);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.honeyOn) {
      if (!open || !near || this.game.player.vehicle) { this.endHoney(false); return; }
      this.updateHoney(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (!near || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!open) {
      const txt = 'THE SKY GARDEN - CLOSED (07:00-21:00) - climb the west stair';
      this.hint.textContent = txt;
      this.hint.style.opacity = this.dist(CX, CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBed = BEDS.some((b) => this.dist(b.x, b.z) < 2.4);
    const nearHive = HIVES.some((h) => this.dist(h.x, h.z) < 2.2);
    const nearHarvest = this.dist(HARVEST.x, HARVEST.z) < 2.4;
    const txt = this.onDeck()
      ? nearBed ? 'E - Start the tending shift (5 min, 6 beds)'
        : nearHive ? 'E - Honey check (60 s, 3 hits, 50 dollars)'
        : nearHarvest ? 'E - Crate of tomatoes - 10 dollars, +20 HP'
        : ''
      : this.dist(CX, CZ) < 60 ? 'THE SKY GARDEN - take the west stair up 9 m' : '';
    if (txt !== this.lastHint) { this.hint.textContent = txt; this.lastHint = txt; }
    this.hint.style.opacity = txt ? '1' : '0';
    if (!this.game.input.pressed('KeyE') || !this.onDeck()) return;
    if (nearBed) this.startShift();
    else if (nearHive) this.startHoney();
    else if (nearHarvest) {
      if (this.game.time < this.crateCdUntil) this.game.bus.emit('toast', { big: 'HARVEST TABLE', small: 'The crate crew is still picking - wait a moment' });
      else if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'HARVEST TABLE', small: 'A crate of tomatoes is 10 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -10, reason: 'sky garden tomatoes' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20);
        this.crateCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'TOMATO CRATE', small: '+20 HP - vine-ripened on the roof' });
      }
    }
  }

  dispose() {
    if (this.shiftOn) { this.shiftOn = false; this.panel.style.display = 'none'; }
    if (this.honeyOn) { this.honeyOn = false; this.panel.style.display = 'none'; }
    this.ring?.remove(); this.ring = null;
    this.hint.remove(); this.panel.remove();
    try { this.signMat.dispose(); } catch { /* already gone */ }
    try { this.markerMat.dispose(); } catch { /* already gone */ }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mt = m.material as THREE.Material | THREE.Material[]; if (Array.isArray(mt)) mt.forEach((x) => x.dispose()); else if (mt !== this.signMat && mt !== this.markerMat) { /* shared dress material: leave it */ } } });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).skyGarden;
  }
}
