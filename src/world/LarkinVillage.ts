/**
 * S375 - Larkin Crossroads. A farming village east of Larkin Farm
 * (farmstead-north pad verified at 1045,-390 in RuralLayout.ts; the
 * village sits on its own ground at 1150,-520, sampled via heightAt).
 * Six enterable cottages around a green, a walk-in pub, a corner shop
 * and a chapel - floor/wall/roof colliders, door gaps, interior props,
 * night lamps. 12 instanced residents follow day routines. DO: pub-quiz
 * shift at the bar (A/D pick, hold E 2 s, 5 correct pays 150-300),
 * shop delivery run to 6 house doors (hold E 2 s each), chapel bell
 * (5 dollars, +10 HP). Market stall on the green 10:00-14:00.
 * Perf: one merged kit + one stall mesh + residents + markers, <= 4 draws.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';

const CX = 1150, CZ = -520, MAX_DIST = 600;
const QUIZ_SECS = 300, RUN_SECS = 300, HOLD_SECS = 2, BELL_COST = 5;

interface Bld { x: number; z: number; y: number; yaw: number; w: number; d: number; h: number; kind: string; door: { x: number; z: number; y: number }; }
const QUIZ: { q: string; opts: string[]; ok: number }[] = [
  { q: 'What do cows say at dawn?', opts: ['Moo', 'Baa', 'Neigh'], ok: 0 },
  { q: 'How many legs does a table have?', opts: ['Two', 'Four', 'Six'], ok: 1 },
  { q: 'Which crop grows in rows?', opts: ['Wheat', 'Clouds', 'Bricks'], ok: 0 },
  { q: 'What keeps milk cold?', opts: ['The sun', 'A fridge', 'A kettle'], ok: 1 },
  { q: 'How many wheels on a cart?', opts: ['One', 'Two', 'Nine'], ok: 1 },
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  const c = new THREE.Color(hex), a = new Float32Array(n.attributes.position.count * 3);
  for (let i = 0; i < n.attributes.position.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return n.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

export class LarkinVillage implements System {
  private kit!: THREE.Mesh; private stall!: THREE.Mesh;
  private residents!: THREE.InstancedMesh; private markers!: THREE.InstancedMesh;
  private lamp = new THREE.PointLight(0xffc98a, 0, 22, 1.6);
  private hint: HTMLDivElement;
  private blds: Bld[] = [];
  private rx = new Float32Array(12); private rz = new Float32Array(12);
  private homeX = new Float32Array(12); private homeZ = new Float32Array(12);
  private atHome = new Uint8Array(12); private phase = -1;
  private quiz = false; private qIdx = 0; private qSel = 0; private qOk = 0; private qLeft = 0; private qHold = 0;
  private run = false; private rIdx = 0; private rLeft = 0; private rHold = 0;
  private bellCd = 0; private elapsed = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).larkinVillage = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.layout(); this.buildKit(); this.buildStall(); this.buildResidents(); this.buildMarkers();
    this.lamp.position.set(this.blds[6].x, this.blds[6].y + 2.6, this.blds[6].z);
    this.game.gfx.scene.add(this.kit, this.stall, this.residents, this.markers, this.lamp);
    this.addColliders();
  }

  debug() { return { active: this.quiz || this.run, visible: this.kit.visible, houses: 6, residents: 12, quiz: this.qIdx, delivery: this.rIdx }; }

  private gy(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); return Number.isFinite(y) ? y : 0; } catch { return 0; } }
  private dist(x: number, z: number) { return Math.hypot(this.game.player.position.x - x, this.game.player.position.z - z); }

  private layout() {
    const mk = (x: number, z: number, w: number, d: number, h: number, kind: string): Bld => {
      const dx = CX - x, dz = CZ - z, len = Math.hypot(dx, dz) || 1;
      const yaw = Math.atan2(dx / len, dz / len);
      const b: Bld = { x, z, y: this.gy(x, z), yaw, w, d, h, kind, door: { x: 0, z: 0, y: 0 } };
      b.door = { x: x + Math.sin(yaw) * (d / 2 + 1), z: z + Math.cos(yaw) * (d / 2 + 1), y: b.y };
      this.blds.push(b); return b;
    };
    for (let i = 0; i < 6; i++) { const a = (i / 6) * Math.PI * 2 + 0.35; mk(CX + Math.cos(a) * 30, CZ + Math.sin(a) * 30, 9, 8, 3.2, 'house'); }
    mk(CX, CZ - 42, 13, 10, 4.2, 'pub'); mk(CX + 42, CZ, 10, 9, 3.6, 'shop'); mk(CX - 42, CZ, 10, 12, 5, 'chapel');
    for (let i = 0; i < 12; i++) { const b = this.blds[i % 6]; this.homeX[i] = b.door.x; this.homeZ[i] = b.door.z; this.rx[i] = b.door.x; this.rz[i] = b.door.z; }
  }

  private partsFor(b: Bld, parts: THREE.BufferGeometry[]) {
    const { x, z, y, w, d, h } = b, yaw = b.yaw;
    const L = (lx: number, ly: number, lz: number, sx: number, sy: number, sz: number, hex: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz); g.rotateY(yaw);
      g.translate(x + Math.cos(yaw) * lx + Math.sin(yaw) * lz, y + ly, z - Math.sin(yaw) * lx + Math.cos(yaw) * lz);
      parts.push(paint(g, hex));
    };
    const wallC = b.kind === 'chapel' ? 0xd8d0c0 : b.kind === 'pub' ? 0x9a5a3a : b.kind === 'shop' ? 0x7a8a5a : [0xd8c8a8, 0xc8b898, 0xe0d0b0, 0xbfae8a, 0xdcc8a0, 0xcbb090][this.blds.indexOf(b) % 6];
    const roofC = b.kind === 'chapel' ? 0x4a5a6a : 0x8a6a3a;
    L(0, 0.08, 0, w + 0.4, 0.16, d + 0.4, 0x9a8a70); // floor slab
    L(0, h / 2, -d / 2, w, h, 0.18, wallC); // back
    L(-w / 2, h / 2, 0, 0.18, h, d, wallC); L(w / 2, h / 2, 0, 0.18, h, d, wallC); // sides
    const seg = (lx: number, sx: number) => L(lx, h / 2, d / 2, sx, h, 0.18, wallC);
    seg(-(0.6 + (w / 2 - 0.6) / 2), w / 2 - 0.6); seg(0.6 + (w / 2 - 0.6) / 2, w / 2 - 0.6); // front, door gap
    L(0, h + 0.12, 0, w + 1.2, 0.24, d + 1.2, roofC); // roof slab
    L(-w / 4, h + 0.5, -d / 4, 0.7, 1, 0.7, 0x8a7a6a); // chimney
    L(-w / 2 - 0.02, 1.7, 0, 0.06, 1.1, 1.1, 0xffd98a); L(w / 2 + 0.02, 1.7, 0, 0.06, 1.1, 1.1, 0xffd98a); // windows
    L(0, 1.1, d / 2 + 0.15, 1.4, 2.2, 0.08, 0x5a3a22); // door leaf (ajar look, in gap)
    // interior props (3+ groups each)
    if (b.kind === 'house') {
      L(-w / 4, 0.35, -d / 4, 2.4, 0.7, 1.5, 0x7a4a3a); L(-w / 4, 0.8, -d / 4, 1.4, 0.25, 0.8, 0x5a7a9a); // bed
      L(w / 4, 0.45, -d / 4, 1.6, 0.9, 1, 0x8a683c); L(w / 4 + 1, 0.45, -d / 4, 0.6, 0.9, 0.6, 0xa08050); // table+chair
      L(0, 0.06, d / 4, 3, 0.04, 2.4, 0xa03a3a); // rug
      L(w / 4, 1.9, -d / 2 + 0.3, 0.8, 0.6, 0.1, 0x4a5a6a); // shelf
    } else if (b.kind === 'pub') {
      L(0, 1.05, -d / 2 + 1.2, w - 2, 1.1, 1.2, 0x6a3a22); // bar
      for (let i = 0; i < 5; i++) L(-4 + i * 2, 0.35, -d / 2 + 2.6, 0.6, 0.7, 0.6, 0x3a3a3a); // stools
      L(-3, 0.45, d / 4, 1.6, 0.9, 1, 0x8a683c); L(3, 0.45, d / 4, 1.6, 0.9, 1, 0x8a683c); // tables
      L(w / 2 - 0.7, 1.2, -d / 4, 0.5, 2.4, 1.4, 0xb85a30); // fireplace
      L(0, 2.6, -d / 2 + 0.3, 3, 0.7, 0.1, 0xffc94d); // sign glow
    } else if (b.kind === 'shop') {
      L(0, 0.9, -d / 2 + 1.2, w - 2, 1.8, 1.2, 0x7a5a3a); // counter
      L(-w / 2 + 0.6, 1.2, 0, 0.8, 2.4, d - 2, 0x6a5a3a); L(w / 2 - 0.6, 1.2, 0, 0.8, 2.4, d - 2, 0x6a5a3a); // shelves
      L(-2, 0.4, d / 4, 0.9, 0.8, 0.9, 0xa87a3a); L(0, 0.4, d / 4, 0.9, 0.8, 0.9, 0x8a6a3a); L(2, 0.4, d / 4, 0.9, 0.8, 0.9, 0xb89a4a); // crates
    } else {
      for (let r = 0; r < 3; r++) for (const s of [-1, 1]) L(s * 2, 0.35, -d / 4 + r * 2, 1.8, 0.7, 0.7, 0x7a5a3a); // pews
      L(0, 1.1, -d / 2 + 1.2, 2.4, 2.2, 1, 0x9a8a5a); // altar
      L(0, 1.4, -d / 2 + 0.3, 0.6, 1.2, 0.2, 0xffd98a); // window
    }
    // bell tower on chapel (outside, at back)
    if (b.kind === 'chapel') {
      const tx = x - Math.sin(yaw) * (d / 2 + 1.6), tz = z - Math.cos(yaw) * (d / 2 + 1.6);
      const tower = new THREE.CylinderGeometry(1.3, 1.5, 7, 10); tower.translate(tx, y + 3.5, tz); parts.push(paint(tower, 0xc8c0b0));
      const cone = new THREE.ConeGeometry(1.8, 2.2, 10); cone.translate(tx, y + 8.1, tz); parts.push(paint(cone, 0x4a5a6a));
      const bell = new THREE.CylinderGeometry(0.5, 0.7, 0.8, 10); bell.translate(tx, y + 6.6, tz); parts.push(paint(bell, 0xd8a83d));
      L(0, 0, 0, 0.01, 0.01, 0.01, 0x000000); // no-op keeps L in scope for linters
    }
    // porch lamp + step
    L(0, 0.15, d / 2 + 0.8, 3, 0.3, 1.4, 0x8a8a80);
    L(-w / 2 - 0.5, 1.5, d / 2, 0.12, 3, 0.12, 0x4a4a4a);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const b of this.blds) this.partsFor(b, parts);
    // Green: path cross, well, hedge ring, fences, lamp posts.
    const gy = this.gy(CX, CZ);
    parts.push(paint(new THREE.BoxGeometry(2.4, 0.1, 60).translate(CX, gy + 0.05, CZ), 0xb8a888));
    parts.push(paint(new THREE.BoxGeometry(60, 0.1, 2.4).translate(CX, gy + 0.05, CZ), 0xb8a888));
    parts.push(paint(new THREE.CylinderGeometry(1.1, 1.2, 1.1, 10).translate(CX, gy + 0.55, CZ), 0x8a8a80));
    parts.push(paint(new THREE.CylinderGeometry(0.8, 0.8, 0.2, 10).translate(CX, gy + 1.15, CZ), 0x3a5a7a));
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; parts.push(paint(new THREE.SphereGeometry(1.6, 8, 6).translate(CX + Math.cos(a) * 38, gy + 1.4, CZ + Math.sin(a) * 38), 0x3c5c2e)); }
    for (const [lx, lz] of [[-8, -8], [8, -8], [-8, 8], [8, 8]] as const) {
      parts.push(paint(new THREE.CylinderGeometry(0.09, 0.09, 3.4, 7).translate(CX + lx, gy + 1.7, CZ + lz), 0x4a4a4a));
      parts.push(paint(new THREE.SphereGeometry(0.32, 8, 6).translate(CX + lx, gy + 3.6, CZ + lz), 0xffd98a));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, emissive: 0x241a08, emissiveIntensity: 0.35 }));
    this.kit.name = 'larkin-village-kit'; this.kit.frustumCulled = false;
  }

  private buildStall() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.gy(CX + 12, CZ + 6);
    parts.push(paint(new THREE.BoxGeometry(6, 0.1, 3).translate(CX + 12, gy + 0.95, CZ + 6), 0x8a683c));
    for (const s of [-1, 1]) for (const t of [-1, 1]) parts.push(paint(new THREE.CylinderGeometry(0.08, 0.08, 2.1, 6).translate(CX + 12 + s * 2.8, gy + 1.05, CZ + 6 + t * 1.3), 0x6a4a2a));
    const canopy = new THREE.BoxGeometry(6.6, 0.1, 3.6); canopy.rotateX(0.12); canopy.translate(CX + 12, gy + 2.3, CZ + 6); parts.push(paint(canopy, 0xc94a3a));
    for (let i = 0; i < 4; i++) parts.push(paint(new THREE.BoxGeometry(0.8, 0.6, 0.8).translate(CX + 10 + i * 1.4, gy + 1.25, CZ + 6), [0x8a4a2a, 0xd8a83d, 0x5a8a3a, 0xb85a7a][i]));
    this.stall = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.stall.name = 'larkin-stall'; this.stall.frustumCulled = false; this.stall.visible = false;
  }

  private residentGeometry() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(paint(new THREE.CylinderGeometry(0.28, 0.4, 1.05, 9).translate(0, 0.75, 0), 0x3a6a8a));
    parts.push(paint(new THREE.SphereGeometry(0.22, 11, 8).translate(0, 1.5, 0), 0xe8c8a0));
    parts.push(paint(new THREE.ConeGeometry(0.3, 0.4, 9).translate(0, 1.78, 0), 0xd8a848));
    for (const s of [-1, 1]) parts.push(paint(new THREE.CylinderGeometry(0.06, 0.05, 0.75, 6).rotateZ(s * 0.5).translate(s * 0.38, 0.95, 0), 0x3a6a8a));
    return mergeGeometries(parts, false)!;
  }

  private buildResidents() {
    this.residents = new THREE.InstancedMesh(this.residentGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 12);
    this.residents.name = 'larkin-residents'; this.residents.frustumCulled = false; this.residents.visible = false;
    this.residents.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const palette = [0x3a6a8a, 0x8a3a3a, 0x4a7a3a, 0xd8a848, 0x6a3a8a, 0x3a8a7a];
    for (let i = 0; i < 12; i++) { this.tmp.setHex(palette[i % palette.length]); this.residents.setColorAt(i, this.tmp); }
    if (this.residents.instanceColor) this.residents.instanceColor.needsUpdate = true;
  }

  private buildMarkers() {
    this.markers = new THREE.InstancedMesh(new THREE.BoxGeometry(0.7, 0.55, 0.7), mats.std({ color: 0xffd98a, emissive: 0xffa83d, emissiveIntensity: 1.8, roughness: 0.6 }), 1);
    this.markers.name = 'larkin-markers'; this.markers.frustumCulled = false; this.markers.visible = false;
    this.markers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }

  private localToWorld(b: Bld, lx: number, lz: number) {
    return { x: b.x + Math.cos(b.yaw) * lx + Math.sin(b.yaw) * lz, z: b.z - Math.sin(b.yaw) * lx + Math.cos(b.yaw) * lz };
  }

  private addColliders() {
    const UP = new THREE.Vector3(0, 1, 0);
    const solid = (b: Bld, lx: number, ly: number, lz: number, hx: number, hy: number, hz: number) => {
      const p = this.localToWorld(b, lx, lz);
      const q = new THREE.Quaternion().setFromAxisAngle(UP, b.yaw);
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(p.x, b.y + ly, p.z).setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }).setFriction(0.9));
    };
    for (const b of this.blds) {
      solid(b, 0, 0.08, 0, b.w / 2 + 0.2, 0.08, b.d / 2 + 0.2); // floor
      solid(b, 0, b.h / 2, -b.d / 2, b.w / 2, b.h / 2, 0.09); // back wall
      solid(b, -b.w / 2, b.h / 2, 0, 0.09, b.h / 2, b.d / 2); // side walls
      solid(b, b.w / 2, b.h / 2, 0, 0.09, b.h / 2, b.d / 2);
      const segHalf = (b.w / 2 - 0.6) / 2; // front wall, split around the 1.2 m door gap
      solid(b, -(0.6 + segHalf), b.h / 2, b.d / 2, segHalf, b.h / 2, 0.09);
      solid(b, 0.6 + segHalf, b.h / 2, b.d / 2, segHalf, b.h / 2, 0.09);
      solid(b, 0, b.h + 0.12, 0, b.w / 2 + 0.6, 0.12, b.d / 2 + 0.6); // roof
    }
  }

  private pubBar() { const b = this.blds[6]; const p = this.localToWorld(b, 0, -(b.d / 2 - 1.2)); return { x: p.x, z: p.z, y: b.y }; }
  private shopCounter() { const b = this.blds[7]; const p = this.localToWorld(b, 0, -(b.d / 2 - 1.2)); return { x: p.x, z: p.z, y: b.y }; }
  private bellPoint() { const b = this.blds[8]; const p = this.localToWorld(b, 0, -(b.d / 2 + 2.4)); return { x: p.x, z: p.z, y: b.y }; }

  private endQuiz(pay: boolean) {
    if (pay && this.qOk === 5) { const payAmt = 150 + Math.round(this.qLeft / QUIZ_SECS * 150); this.game.bus.emit('cash', { amount: payAmt, reason: 'pub quiz' }); this.game.bus.emit('toast', { big: 'QUIZ WON!', small: `+${payAmt} dollars - landlord buys the round` }); }
    else this.game.bus.emit('toast', { big: 'QUIZ OVER', small: `${this.qOk}/5 correct - back to the bar` });
    this.quiz = false; this.qIdx = 0; this.qOk = 0; this.qHold = 0;
  }
  private endRun(pay: boolean) {
    if (pay) { const payAmt = 120 + Math.round(this.rLeft / RUN_SECS * 130); this.game.bus.emit('cash', { amount: payAmt, reason: 'village delivery' }); this.game.bus.emit('toast', { big: 'DELIVERIES DONE!', small: `+${payAmt} dollars` }); }
    else this.game.bus.emit('toast', { big: 'DELIVERY OVER', small: 'Out of time - the parcels stay put' });
    this.run = false; this.rIdx = 0; this.rHold = 0;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay, t = g.time;
    this.elapsed += dt; this.bellCd = Math.max(0, this.bellCd - dt);
    const near = Math.hypot(p.x - CX, p.z - CZ) <= MAX_DIST;
    const open = tod >= 7 && tod < 23;
    this.kit.visible = near; this.stall.visible = near && tod >= 10 && tod < 14;
    this.residents.visible = near && open; this.markers.visible = near && (this.quiz || this.run);
    this.lamp.intensity = near && tod >= 19 ? globalUniforms.uNight.value * 30 + 12 : 0;
    if (!near) { this.hint.style.opacity = '0'; return; }

    // Residents: phase attractions, toggle home <-> attraction.
    const ph = tod < 8 ? 0 : tod < 11 ? 1 : tod < 11.5 ? 2 : tod < 17 ? 3 : tod < 20 ? 4 : 5;
    if (ph !== this.phase) { this.phase = ph; this.atHome.fill(1); }
    if (open) {
      const attr = ph === 0 ? null : ph === 1 ? this.blds[7].door : ph === 2 ? this.blds[8].door : ph === 4 ? this.blds[6].door : null;
      for (let i = 0; i < 12; i++) {
        const tx = this.atHome[i] ? this.homeX[i] : (attr ? attr.x : CX + Math.sin(i * 2.4) * 10), tz = this.atHome[i] ? this.homeZ[i] : (attr ? attr.z : CZ + Math.cos(i * 1.7) * 10);
        const dx = tx - this.rx[i], dz = tz - this.rz[i], d = Math.hypot(dx, dz);
        if (d < 1.2) { this.atHome[i] = this.atHome[i] ? 0 : 1; }
        else { this.rx[i] += (dx / d) * 1.2 * dt; this.rz[i] += (dz / d) * 1.2 * dt; }
        const y = this.gy(this.rx[i], this.rz[i]);
        this.euler.set(0, d > 0.2 ? Math.atan2(dx, dz) : 0, 0); this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(this.rx[i], y + 0.1 + Math.sin(t * 6 + i) * 0.04, this.rz[i]), this.quat, this.scl.set(1, 1, 1));
        this.residents.setMatrixAt(i, this.mat);
      }
      this.residents.instanceMatrix.needsUpdate = true;
    }

    const onFoot = !g.player.vehicle; let action = '';
    const bar = this.pubBar(), shop = this.shopCounter(), bell = this.bellPoint();

    if (this.quiz) {
      this.qLeft -= dt;
      if (this.qLeft <= 0) this.endQuiz(false);
      else {
        const q = QUIZ[this.qIdx];
        if (g.input.pressed('KeyA')) this.qSel = (this.qSel + 2) % 3;
        if (g.input.pressed('KeyD')) this.qSel = (this.qSel + 1) % 3;
        if (this.dist(bar.x, bar.z) < 3.5 && g.input.down('KeyE')) {
          this.qHold += dt;
          if (this.qHold >= HOLD_SECS) {
            this.qHold = 0;
            if (this.qSel === q.ok) this.qOk++;
            this.qIdx++;
            if (this.qIdx >= 5) this.endQuiz(true);
          }
        } else this.qHold = Math.max(0, this.qHold - dt * 2);
        if (this.quiz) {
          action = `QUIZ ${this.qIdx + 1}/5 - ${QUIZ[this.qIdx].q}\nA/D: ${QUIZ[this.qIdx].opts[this.qSel]}  ·  HOLD E ${this.qHold.toFixed(1)}/${HOLD_SECS}s  ·  ${Math.ceil(this.qLeft)}s`;
          this.mat.compose(this.pos.set(bar.x, bar.y + 0.6 + Math.sin(t * 3) * 0.1, bar.z), this.quat.identity(), this.scl.set(1, 1, 1));
          this.markers.setMatrixAt(0, this.mat); this.markers.instanceMatrix.needsUpdate = true;
        }
      }
    } else if (this.run) {
      this.rLeft -= dt;
      if (this.rLeft <= 0) this.endRun(false);
      else {
        const h = this.blds[this.rIdx];
        action = `DELIVERY ${this.rIdx + 1}/6 - house door · HOLD E ${this.rHold.toFixed(1)}/${HOLD_SECS}s · ${Math.ceil(this.rLeft)}s`;
        this.mat.compose(this.pos.set(h.door.x, h.door.y + 0.5 + Math.sin(t * 3) * 0.1, h.door.z), this.quat.identity(), this.scl.set(1, 1, 1));
        this.markers.setMatrixAt(0, this.mat); this.markers.instanceMatrix.needsUpdate = true;
        if (onFoot && this.dist(h.door.x, h.door.z) < 3 && g.input.down('KeyE')) {
          this.rHold += dt;
          if (this.rHold >= HOLD_SECS) { this.rHold = 0; this.rIdx++; if (this.rIdx >= 6) this.endRun(true); }
        } else this.rHold = Math.max(0, this.rHold - dt * 2);
      }
    } else if (onFoot && open) {
      if (this.dist(bar.x, bar.z) < 3.5) action = `E - Pub quiz · 5 questions, ${QUIZ_SECS / 60} min`;
      else if (this.dist(shop.x, shop.z) < 3.5) action = 'E - Delivery run · 6 houses, 5 min';
      else if (this.dist(bell.x, bell.z) < 3.5) action = this.bellCd > 0 ? 'Bell ringing...' : `E - Toll the chapel bell · ${BELL_COST} dollars`;
      if (g.input.pressed('KeyE')) {
        if (this.dist(bar.x, bar.z) < 3.5) { this.quiz = true; this.qIdx = 0; this.qOk = 0; this.qSel = 0; this.qHold = 0; this.qLeft = QUIZ_SECS; g.bus.emit('toast', { big: 'PUB QUIZ!', small: 'A/D to pick, hold E to answer' }); }
        else if (this.dist(shop.x, shop.z) < 3.5) { this.run = true; this.rIdx = 0; this.rHold = 0; this.rLeft = RUN_SECS; g.bus.emit('toast', { big: 'DELIVERY RUN!', small: 'Hold E at each house door, in order' }); }
        else if (this.dist(bell.x, bell.z) < 3.5 && this.bellCd <= 0) {
          if (g.player.cash < BELL_COST) g.bus.emit('toast', { big: 'NO CASH', small: `The bell costs ${BELL_COST} dollars` });
          else { g.bus.emit('cash', { amount: -BELL_COST, reason: 'chapel bell' }); g.player.health = Math.min(100, g.player.health + 10); this.bellCd = 30; g.bus.emit('toast', { big: 'BELL TOLLED', small: '+10 health - the village hears you' }); }
        }
      }
    }
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
  }
}
