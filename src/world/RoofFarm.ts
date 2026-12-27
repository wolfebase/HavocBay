/**
 * S296 - The rooftop farm above the Neon Strip. A 30 x 20 m farm on the lowest
 * hero roof from `city.baseJumpRoofs` (fallback: block centre (-41, -123)).
 * 12 raised planter beds, a beehive row, drying rack, market stall and a
 * water tank. DO: E at a bed plants a 5 dollar seed (tomato / herb / flower)
 * that grows in 3 real minutes; E again harvests for 30-80 dollars. E at the
 * stall starts a 5-minute market shift serving 6 shoppers in order (hold E
 * 2 s each) for 120-250 dollars. E at the hives buys a 10 dollar honey jar
 * (+15 HP, once per in-game day). Daytime 07:00-19:00; 40 instanced bees
 * forage over the beds, bed lamps glow at night.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const W = 30, D = 20, OPEN = 7, CLOSE = 19;
const GROW_TIME = 180, SHIFT_TIME = 300, HOLD = 2, BEE_N = 40, SHOPPERS = 6;
const WOOD = 0x8a6a3a, WOOD_D = 0x5e4526, TERRA = 0xb85a3a, SOIL = 0x4a3826;
const LEAF = 0x3f9a44, RED = 0xe23b2e, PINK = 0xff7ac0, HONEY = 0xf2b705, STEEL = 0x8a98a4;

const CROPS = [
  { name: 'TOMATO', low: 55, high: 80, col: RED },
  { name: 'HERB', low: 30, high: 50, col: 0x5ad95a },
  { name: 'FLOWER', low: 40, high: 65, col: PINK },
] as const;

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
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0); parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0); parts.push(tint(flat(head), 0xf0c8a0));
  const cap = new THREE.CylinderGeometry(0.18, 0.18, 0.07, 10); cap.translate(0, 1.76, 0); parts.push(tint(flat(cap), 0xe23b2e));
  for (const s of [-1, 1]) { const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0); parts.push(tint(flat(leg), 0x2456d6)); }
  return mergeGeometries(parts, false)!;
}

export class RoofFarm implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private plants!: THREE.InstancedMesh;
  private bees!: THREE.InstancedMesh;
  private shoppers!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private signMat!: THREE.MeshStandardMaterial;
  private lamp!: THREE.PointLight;
  private cx = -41; private cz = -123; private fy = 24; private roofName = 'fallback deck';
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pFill: HTMLDivElement;
  private dummy = new THREE.Object3D(); private tmp = new THREE.Color();
  private beds: { x: number; z: number }[] = [];
  private hives: { x: number; z: number }[] = [];
  private stall = { x: 0, z: 0 };
  private plantedAt = new Float32Array(12).fill(-1);
  private beeHive = new Uint8Array(BEE_N); private beeBed = new Uint8Array(BEE_N);
  private beePhase = new Float32Array(BEE_N); private beeSpeed = new Float32Array(BEE_N);
  private sx = new Float32Array(SHOPPERS); private sz = new Float32Array(SHOPPERS);
  private stx = new Float32Array(SHOPPERS); private stz = new Float32Array(SHOPPERS);
  private sphase = new Float32Array(SHOPPERS);
  private shiftOn = false; private shiftLeft = 0; private holdT = 0;
  private order: number[] = []; private shiftNext = 0;
  private honeyUsed = false; private prevTod = 16;
  private lastHint = ''; private lastBody = '';

  constructor(private game: Game) {
    (game as any).roofFarm = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#eaffd0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(20,30,10,.92);border:1px solid #5ab84e;border-radius:10px;padding:12px 16px;color:#eaffd0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(90,184,78,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#9affa0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#3f9a44,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#16281a;border:1px solid #5ab84e;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.pickRoof();
    for (const bx of [-11.25, -3.75, 3.75, 11.25]) for (const bz of [-6.5, 0, 6.5]) this.beds.push({ x: this.cx + bx, z: this.cz + bz });
    for (const hx of [-9, -3, 3, 9]) this.hives.push({ x: this.cx + hx, z: this.cz + 8.6 });
    this.stall = { x: this.cx, z: this.cz - 8.4 };
    this.build();
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.open() || this.shiftOn, visible: this.group.visible, beds: this.beds.length,
      growing: this.plantedAt.filter((t) => t >= 0).length, shift: this.shiftOn, shiftNext: this.shiftNext,
      roof: this.roofName, x: this.cx, z: this.cz, fy: +this.fy.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private pickRoof() {
    const roofs = [...(this.game.city.baseJumpRoofs ?? [])].filter((r) => Number.isFinite(r.roofY) && r.roofY > 10);
    roofs.sort((a, b) => a.roofY - b.roofY);
    const pick = roofs[0];
    if (pick) { this.cx = pick.x; this.cz = pick.z; this.fy = pick.roofY + 0.12; this.roofName = pick.name; }
    else { try { this.fy = this.game.city.heightAt(this.cx, this.cz) + 0.12; } catch { this.fy = 24; } }
  }
  private open() { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private onRoof() { return Math.abs(this.game.player.position.y - this.fy) < 3 && this.dist(this.cx, this.cz) < 20; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }
  private dy() { return this.fy; }

  private build() {
    const y = this.dy(), k = new DressKit(256);
    k.box(this.cx, y - 0.3, this.cz, W, 0.4, D, 0x9a8a70);
    k.box(this.cx, y, this.cz, W - 0.4, 0.1, D - 0.4, 0x6f9a4a);
    this.solid(this.cx, y - 0.3, this.cz, W / 2, 0.2, D / 2);
    // low perimeter fence, gap on the south edge for entry
    for (const s of [-1, 1]) {
      k.box(this.cx + s * (W / 2 - 0.1), y, this.cz, 0.12, 0.95, D, WOOD);
      k.box(this.cx + s * (W / 2 - 0.1), y + 0.95, this.cz, 0.14, 0.09, D, WOOD_D);
      this.solid(this.cx + s * (W / 2 - 0.1), y, this.cz, 0.06, 0.48, D / 2);
    }
    k.box(this.cx, y, this.cz - D / 2 + 0.1, W, 0.95, 0.12, WOOD);
    k.box(this.cx, y + 0.95, this.cz - D / 2 + 0.1, W, 0.09, 0.14, WOOD_D);
    this.solid(this.cx, y, this.cz - D / 2 + 0.1, W / 2, 0.48, 0.06);
    for (const sx of [-7, 7]) k.box(this.cx + sx, y, this.cz + D / 2 - 0.1, W / 2 - 7.4, 0.95, 0.12, WOOD);
    k.box(this.cx - 7, y + 0.95, this.cz + D / 2 - 0.1, W / 2 - 7.4, 0.09, 0.14, WOOD_D);
    k.box(this.cx + 7, y + 0.95, this.cz + D / 2 - 0.1, W / 2 - 7.4, 0.09, 0.14, WOOD_D);
    // 12 raised beds
    for (const b of this.beds) {
      k.box(b.x, y, b.z, 6.5, 0.42, 2.2, TERRA);
      k.box(b.x, y + 0.42, b.z, 6.2, 0.12, 1.9, SOIL);
      k.lump(b.x - 2.6, y + 0.56, b.z, 0.7, 0.16, 0.7, 0xffd23f, 0, 1.5);
      k.lump(b.x + 2.6, y + 0.56, b.z, 0.7, 0.16, 0.7, 0xffd23f, 0, 1.5);
      this.solid(b.x, y, b.z, 3.25, 0.21, 1.1);
    }
    // beehive row along the south edge
    for (const h of this.hives) {
      k.box(h.x, y, h.z, 0.8, 0.85, 0.8, 0xe8c868);
      k.box(h.x, y + 0.85, h.z, 0.9, 0.12, 0.9, 0xc79a3a, 0, 1.2);
      k.prism(h.x, y + 0.97, h.z, 0.52, 0.5, HONEY, 6, 1.0);
      k.box(h.x - 0.7, y, h.z, 1.1, 0.06, 0.35, WOOD_D);
      this.solid(h.x, y, h.z, 0.4, 0.42, 0.4);
    }
    // market stall (north edge): counter, canopy, produce crates
    const s = this.stall;
    k.box(s.x, y, s.z, 9, 0.9, 1.2, WOOD);
    k.box(s.x, y + 0.9, s.z, 9.4, 0.08, 1.4, WOOD_D);
    for (const px of [-4.4, -1.5, 1.5, 4.4]) for (const pz of [-0.7, 0.7]) k.box(s.x + px, y, s.z + pz, 0.14, 2.6, 0.14, WOOD_D);
    k.box(s.x, y + 2.6, s.z, 9.8, 0.1, 2.2, 0xff8a3a, 0, 0.6);
    for (let i = 0; i < 6; i++) k.lump(s.x - 3.6 + i * 1.44, y + 1.02, s.z, 0.34, 0.22, 0.34, i % 3 ? RED : 0x5ad95a, 0, 1.2);
    this.solid(s.x, y, s.z, 4.5, 0.45, 0.6);
    // drying rack + water tank in the corners
    const r = { x: this.cx + 13.4, z: this.cz - 8.2 };
    for (const dx of [-1.6, 1.6]) k.box(r.x + dx, y, r.z, 0.12, 2.2, 0.12, WOOD_D);
    k.box(r.x, y + 2.2, r.z, 3.6, 0.1, 0.12, WOOD);
    for (let i = 0; i < 5; i++) k.box(r.x - 1.4 + i * 0.7, y + 2.0, r.z, 0.5, 0.3, 0.06, i % 2 ? 0xffe9a0 : 0xffffff, 0, 1.0);
    this.solid(r.x, y, r.z, 1.8, 1.1, 0.06);
    const t = { x: this.cx - 13.4, z: this.cz - 8.2 };
    k.prism(t.x, y, t.z, 1.1, 2.0, 0x5a7a8a, 12);
    k.box(t.x, y + 2.0, t.z, 2.4, 0.08, 2.4, STEEL);
    this.solid(t.x, y, t.z, 1.1, 1.0, 1.1);
    // pergola posts + string lights across the centre
    for (const px of [-13, 13]) for (const pz of [-4, 4]) k.box(this.cx + px, y, this.cz + pz, 0.16, 3.0, 0.16, WOOD_D);
    k.box(this.cx, y + 3.0, this.cz, 26.4, 0.14, 0.14, WOOD);
    for (let i = 0; i < 18; i++) k.lump(this.cx - 12.4 + i * 1.45, y + 2.85, this.cz + (i % 2 ? -2 : 2), 0.07, 0.07, 0.07, 0xffd76a, 0, 1.8);
    // sign
    const signTex = canvasTex(760, 92, (g) => {
      g.fillStyle = '#1a3d12'; g.fillRect(0, 0, 760, 92);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7de86a'; g.shadowBlur = 16; g.fillStyle = '#eaffd0'; g.fillText('ROOFTOP FARM', 380, 48);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.2), this.signMat);
    sign.position.set(this.cx, y + 2.2, this.cz - D / 2 - 0.2); sign.rotation.y = Math.PI; sign.name = 'rooffarm-sign';
    this.group.add(sign);
    k.flush(this.group, 'rooffarm-kit', sharedDressMaterial(), 700, true);
    // instanced plants: 6 per bed
    const rng = mulberry32(29611);
    this.plants = new THREE.InstancedMesh(plantGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), this.beds.length * 6);
    this.plants.name = 'rooffarm-plants'; this.plants.frustumCulled = false;
    let pi = 0;
    for (const b of this.beds) for (let i = 0; i < 6; i++) {
      this.dummy.position.set(b.x - 2.6 + i * 1.04, y + 0.54, b.z + (i % 2 ? 0.5 : -0.5));
      this.dummy.rotation.set(0, rng() * Math.PI * 2, 0); this.dummy.scale.setScalar(0.15); this.dummy.updateMatrix();
      this.plants.setMatrixAt(pi++, this.dummy.matrix);
    }
    this.plants.instanceMatrix.needsUpdate = true;
    this.group.add(this.plants);
    // instanced bees
    const beeGeo = new THREE.SphereGeometry(0.09, 7, 6); beeGeo.scale(1, 0.8, 1.4);
    this.bees = new THREE.InstancedMesh(beeGeo, mats.std({ color: 0xf2b705, roughness: 0.5, emissive: 0xaa7700, emissiveIntensity: 0.35 }), BEE_N);
    this.bees.name = 'rooffarm-bees'; this.bees.frustumCulled = false;
    this.bees.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < BEE_N; i++) {
      this.beeHive[i] = i % this.hives.length; this.beeBed[i] = i % this.beds.length;
      this.beePhase[i] = rng() * Math.PI * 2; this.beeSpeed[i] = 0.5 + rng() * 0.5;
      this.tmp.setHex(i % 2 ? 0xf2b705 : 0xffd76a); this.bees.setColorAt(i, this.tmp);
    }
    if (this.bees.instanceColor) this.bees.instanceColor.needsUpdate = true;
    this.group.add(this.bees);
    // shoppers
    this.shoppers = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), SHOPPERS);
    this.shoppers.name = 'rooffarm-shoppers'; this.shoppers.frustumCulled = false;
    this.shoppers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const cols = [0xff4a5a, 0x22a8ff, 0xffd23f, 0x3ee06a, 0xff7a1a, 0xb478ff];
    for (let i = 0; i < SHOPPERS; i++) {
      this.sx[i] = this.cx - 6 + i * 2.4; this.sz[i] = this.cz - 6.4;
      this.stx[i] = this.sx[i]; this.stz[i] = this.sz[i]; this.sphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(cols[i]); this.shoppers.setColorAt(i, this.tmp);
    }
    if (this.shoppers.instanceColor) this.shoppers.instanceColor.needsUpdate = true;
    this.group.add(this.shoppers);
    this.folk = dressPeople(this.shoppers, 'casual', { trial: true, owner: this.shoppers });
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.7, 0.14),
      mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.8, roughness: 0.4 }));
    this.marker.name = 'rooffarm-marker'; this.marker.visible = false;
    this.group.add(this.marker);
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 50, 1.6);
    this.lamp.position.set(this.cx, y + 3, this.cz); this.group.add(this.lamp);
  }

  private tickPlants() {
    let pi = 0;
    for (let b = 0; b < this.beds.length; b++) {
      const bed = this.beds[b], t = this.plantedAt[b];
      const grow = t >= 0 ? Math.min(1, (this.game.time - t) / GROW_TIME) : 0;
      const col = t < 0 ? 0x6a8a4a : grow >= 1 ? CROPS[b % 3].col : LEAF;
      for (let i = 0; i < 6; i++) {
        this.dummy.position.set(bed.x - 2.6 + i * 1.04, this.dy() + 0.54, bed.z + (i % 2 ? 0.5 : -0.5));
        this.dummy.rotation.set(0, i * 1.1 + b, 0);
        const s = t < 0 ? 0.15 : 0.3 + 0.7 * grow; this.dummy.scale.setScalar(s);
        this.dummy.updateMatrix(); this.plants.setMatrixAt(pi, this.dummy.matrix);
        this.plants.setColorAt(pi, this.tmp.setHex(col)); pi++;
      }
    }
    this.plants.instanceMatrix.needsUpdate = true;
    if (this.plants.instanceColor) this.plants.instanceColor.needsUpdate = true;
  }

  private tickBees(t: number, dt: number) {
    const open = this.open();
    for (let i = 0; i < BEE_N; i++) {
      this.beePhase[i] += dt * this.beeSpeed[i] * (open ? 1 : 0.15);
      const h = this.hives[this.beeHive[i]], bed = this.beds[this.beeBed[i]];
      const ph = ((this.beePhase[i] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
      const f = ph / Math.PI, tt = f <= 1 ? f : 2 - f;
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

  private tickShoppers(t: number, dt: number) {
    this.shoppers.visible = this.open();
    if (!this.open()) return;
    for (let i = 0; i < SHOPPERS; i++) {
      if (this.shiftOn) {
        this.dummy.position.set(this.sx[i], this.dy(), this.sz[i]);
        this.dummy.rotation.set(0, Math.sin(t * 1.4 + this.sphase[i]) * 0.35, 0);
      } else {
        this.sx[i] += (this.stx[i] - this.sx[i]) * dt * 1.2;
        this.sz[i] += (this.stz[i] - this.sz[i]) * dt * 1.2;
        if (Math.hypot(this.stx[i] - this.sx[i], this.stz[i] - this.sz[i]) < 0.3) {
          this.stx[i] = this.cx - 12 + ((i * 37 + Math.floor(t * 0.3 + i * 7)) % 25);
          this.stz[i] = this.cz - 8 + (i % 2 ? 2.5 : -2.5);
        }
        const dx = this.stx[i] - this.sx[i], dz = this.stz[i] - this.sz[i];
        const yaw = Math.hypot(dx, dz) > 0.05 ? Math.atan2(dx, dz) : 0;
        this.dummy.position.set(this.sx[i], this.dy() + Math.abs(Math.sin(t * 7 + this.sphase[i])) * 0.05, this.sz[i]);
        this.dummy.rotation.set(0, yaw, 0);
      }
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.shoppers.setMatrixAt(i, this.dummy.matrix);
    }
    this.shoppers.instanceMatrix.needsUpdate = true;
  }

  private startShift() {
    this.shiftOn = true; this.shiftLeft = SHIFT_TIME; this.shiftNext = 0; this.holdT = 0;
    this.order = [0, 1, 2, 3, 4, 5];
    for (let i = this.order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp; }
    this.pTitle.textContent = 'MARKET SHIFT'; this.pFill.style.width = '0%'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'MARKET SHIFT', small: 'Serve the 6 pulsing shoppers in order - hold E for 2 s at each' });
  }

  private endShift(pay: boolean) {
    const done = this.shiftNext;
    this.shiftOn = false; this.holdT = 0; this.marker.visible = false;
    this.panel.style.display = 'none';
    if (pay && done >= SHOPPERS) {
      const amount = Math.min(250, 120 + Math.round(this.shiftLeft * 0.3));
      this.game.bus.emit('cash', { amount, reason: 'rooftop farm market shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 shoppers served: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${done}/6 shoppers - no pay` });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The shoppers drift away' });
  }

  private updateShift(dt: number, t: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0 || this.shiftNext >= SHOPPERS) { this.endShift(this.shiftLeft > 0); return; }
    const cur = this.order[this.shiftNext];
    this.marker.visible = true;
    this.marker.position.set(this.sx[cur], this.dy() + 2.2 + Math.sin(t * 5) * 0.15, this.sz[cur]);
    this.marker.scale.setScalar(1.2 + Math.sin(t * 6) * 0.25);
    const nearCur = this.onRoof() && this.dist(this.sx[cur], this.sz[cur]) < 2.4;
    const nearWrong = !nearCur && this.onRoof() && this.order.slice(this.shiftNext + 1).some((i) => this.dist(this.sx[i], this.sz[i]) < 2.4);
    if (nearCur && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${Math.min(100, this.holdT / HOLD * 100).toFixed(0)}%`;
      const label = `SERVING SHOPPER ${this.shiftNext + 1}/6 - HOLD E ${Math.min(100, this.holdT / HOLD * 100).toFixed(0)}% - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= HOLD) { this.holdT = 0; this.shiftNext++; this.pFill.style.width = '0%'; }
    } else {
      if (nearWrong && this.holdT > 0) { this.holdT = 0; this.game.bus.emit('toast', { big: 'WRONG SHOPPER', small: 'Follow the pulsing marker' }); }
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${Math.min(100, this.holdT / HOLD * 100).toFixed(0)}%`;
      const label = `NEXT SHOPPER ${this.shiftNext + 1}/6 - follow the pulsing marker - ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  private interact() {
    if (!this.open() || !this.onRoof() || this.game.player.vehicle) return;
    const bedIdx = this.beds.findIndex((b) => this.dist(b.x, b.z) < 2.4);
    if (bedIdx >= 0) {
      const t = this.plantedAt[bedIdx], crop = CROPS[bedIdx % 3];
      if (t < 0) {
        if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'ROOFTOP FARM', small: `A ${crop.name} seed is 5 dollars` });
        else {
          this.game.bus.emit('cash', { amount: -5, reason: `rooftop farm ${crop.name} seed` });
          this.plantedAt[bedIdx] = this.game.time;
          this.game.bus.emit('toast', { big: 'SEEDED', small: `${crop.name} planted - ready in 3 minutes` });
        }
      } else if (this.game.time - t >= GROW_TIME) {
        const amount = crop.low + Math.floor(Math.random() * (crop.high - crop.low + 1));
        this.plantedAt[bedIdx] = -1;
        this.game.bus.emit('cash', { amount, reason: `rooftop farm ${crop.name} harvest` });
        this.game.bus.emit('toast', { big: 'HARVESTED', small: `${crop.name}: +${amount} dollars` });
      } else {
        const left = Math.ceil((GROW_TIME - (this.game.time - t)) / 60);
        this.game.bus.emit('toast', { big: 'GROWING', small: `${crop.name} ready in about ${left} min` });
      }
      return;
    }
    if (this.dist(this.stall.x, this.stall.z) < 3.2) { this.startShift(); return; }
    if (this.hives.some((h) => this.dist(h.x, h.z) < 2.4)) {
      if (this.honeyUsed) this.game.bus.emit('toast', { big: 'HONEY JAR', small: 'One jar per day - come back tomorrow' });
      else if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'HONEY JAR', small: 'A honey jar is 10 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -10, reason: 'rooftop farm honey jar' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 15);
        this.honeyUsed = true;
        this.game.bus.emit('toast', { big: 'HONEY JAR', small: '+15 HP - sweet rooftop honey' });
      }
    }
  }

  update(dt: number) {
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod - 12) this.honeyUsed = false;
    this.prevTod = tod;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    this.lamp.intensity = this.game.gfx.night * 18;
    const near = this.dist(this.cx, this.cz) < 600;
    this.group.visible = this.dist(this.cx, this.cz) < 1200;
    if (near) {
      this.tickBees(this.game.time, dt);
      this.tickShoppers(this.game.time, dt);
      this.tickPlants();
    }
    if (this.shiftOn) {
      if (!this.open() || !near || this.game.player.vehicle) { this.endShift(false); this.hint.style.opacity = '0'; return; }
      this.updateShift(dt, this.game.time);
      this.hint.style.opacity = '0';
      return;
    }
    if (!near || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const nearBed = this.beds.some((b) => this.dist(b.x, b.z) < 2.4);
    const nearHive = this.hives.some((h) => this.dist(h.x, h.z) < 2.4);
    const nearStall = this.dist(this.stall.x, this.stall.z) < 3.2;
    let txt = '';
    if (this.onRoof()) {
      if (nearBed) txt = this.open() ? 'E - Plant / harvest a bed (5 dollars seed, 3 min grow)' : 'ROOFTOP FARM - CLOSED (07:00-19:00)';
      else if (nearHive) txt = this.open() ? 'E - Honey jar - 10 dollars, +15 HP (1 per day)' : 'ROOFTOP FARM - CLOSED (07:00-19:00)';
      else if (nearStall) txt = this.open() ? 'E - Start the market shift (5 min, 6 shoppers)' : 'ROOFTOP FARM - CLOSED (07:00-19:00)';
    } else if (this.dist(this.cx, this.cz) < 60) txt = 'ROOFTOP FARM - on the lowest hero roof';
    if (txt !== this.lastHint) { this.hint.textContent = txt; this.lastHint = txt; }
    this.hint.style.opacity = txt ? '1' : '0';
    if (this.game.input.pressed('KeyE')) this.interact();
  }
}
