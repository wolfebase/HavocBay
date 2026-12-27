/**
 * S184 — The Ochre Hill orchard and cider barn. 40 instanced apple trees in
 * four rows around the Ochre Hill Farm pad (1312, 420, verified in
 * RuralLayout.FARMSTEADS), a 16 x 10 m cider barn with press, barrels and a
 * tasting counter, scarecrows, a wood pile and a cider vat. 8 instanced
 * workers pick and haul on 06:00-19:00 routines. Picking shift: hold E for
 * 2 s at 10 marked trees in order (5 min, 120-250 dollars). Press: 10 dollars,
 * hit E in the green zone 3 times on a timing bar (100-200 dollars). Tasting
 * counter: 6 dollars for +20 HP. One merged kit mesh, one tree InstancedMesh,
 * one worker InstancedMesh, one apple-marker InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { FARMSTEADS } from './RuralLayout';

const FARM = FARMSTEADS.find((f) => f.name === 'Ochre Hill Farm') ?? FARMSTEADS[1];
const CX = FARM.x, CZ = FARM.z;
const MAX_DIST = 600, OPEN = 6, CLOSE = 19;
const BARN = { x: CX - 16, z: CZ + 16, w: 16, d: 10 }; // walls: x CX-24..CX-8, z CZ+11..CZ+21
const PRESS = { x: CX - 12, z: CZ + 14 };
const TASTING = { x: CX - 20, z: CZ + 12 };
const PICK_TIME = 300, HOLD = 2, PICK_COST = 0, PRESS_COST = 10, TASTE_COST = 6;
const WORKER_HEX = [0x7a8a3a, 0x2456d6, 0xe25822, 0x9c7a44, 0x2fa84f, 0xf2b705, 0x8a4a6a, 0x4a6a8a];

interface TreeSpot { x: number; z: number; }
const TREES: TreeSpot[] = [];
for (const rz of [-28, -16, -4, 8]) for (let i = 0; i < 10; i++) TREES.push({ x: CX - 36 + i * 8, z: CZ + rz });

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

function treeGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.18, 0.3, 2.6, 7); trunk.translate(0, 1.3, 0);
  parts.push(tint(flat(trunk), 0x6b4a2a));
  for (const [x, y, z, r, h] of [[0, 3.6, 0, 1.7, 0.9], [-0.9, 3.1, 0.3, 1.1, 0.7], [0.9, 3.2, -0.3, 1.1, 0.7], [0.2, 4.5, 0.2, 1.0, 0.65]] as const) {
    const blob = new THREE.SphereGeometry(r, 10, 7); blob.scale(1, h / r, 1); blob.translate(x, y, z);
    parts.push(tint(flat(blob), 0x3f7a2e + ((x > 0 ? 0x0a2a0a : 0))));
  }
  for (const [x, y, z] of [[-1.2, 2.9, 0.9], [1.1, 3.0, 0.8], [0, 3.9, 1.3], [-0.6, 4.2, -0.9], [1.2, 2.8, -1.0], [-1.4, 3.4, -0.6]] as const) {
    const apple = new THREE.SphereGeometry(0.11, 6, 5); apple.translate(x, y, z);
    parts.push(tint(flat(apple), 0xd92b1e));
  }
  return mergeGeometries(parts, false)!;
}

function workerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0);
  parts.push(tint(flat(head), 0xf0c8a0));
  const hat = new THREE.CylinderGeometry(0.26, 0.28, 0.06, 10); hat.translate(0, 1.74, 0);
  parts.push(tint(flat(hat), 0xc9a44a));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0);
    parts.push(tint(flat(leg), 0x4a4038));
    const arm = new THREE.CylinderGeometry(0.07, 0.07, 0.5, 6); arm.translate(s * 0.32, 1.1, 0);
    parts.push(tint(flat(arm), 0xffffff));
  }
  const crate = new THREE.BoxGeometry(0.5, 0.35, 0.4); crate.translate(0, 0.55, -0.35);
  parts.push(tint(flat(crate), 0x9c7a44));
  return mergeGeometries(parts, false)!;
}

export class Orchard implements System {
  private group = new THREE.Group();
  private trees!: THREE.InstancedMesh;
  private workers!: THREE.InstancedMesh;
  private apples!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private wasOpen = false; private announced = false;
  private wy = new Float32Array(8); private wx = new Float32Array(8); private wz = new Float32Array(8);
  private wyaw = new Float32Array(8); private wphase = new Float32Array(8);
  private wtx = new Float32Array(8); private wtz = new Float32Array(8); private wtimer = new Float32Array(8);
  private mode: 'none' | 'pick' | 'press' = 'none';
  private modeT = 0; private hold = 0; private nextIdx = 0;
  private pickTargets: TreeSpot[] = [];
  private sweep = 0; private sweepDir = 1; private hits = 0; private green = 0.5;
  private picks = 0; private presses = 0; private tasteCd = 0;
  private treeY = new Float32Array(TREES.length);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).orchard = this;
    const rng = mulberry32(1840312);
    for (let i = 0; i < TREES.length; i++) {
      try { const y = game.city.heightAt(TREES[i].x, TREES[i].z); this.treeY[i] = Number.isFinite(y) ? y : 0; } catch { this.treeY[i] = 0; }
    }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #7ab648;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.trees = new THREE.InstancedMesh(treeGeometry(), mats.std({ vertexColors: true, roughness: 0.9 }), TREES.length);
    this.trees.name = 'orchard-trees'; this.trees.frustumCulled = false;
    for (let i = 0; i < TREES.length; i++) {
      this.tmp.setHex([0xffffff, 0xf0ffd8, 0xe8f5c8][i % 3]); this.trees.setColorAt(i, this.tmp);
      this.placeTree(i, rng() * Math.PI * 2, 0.92 + rng() * 0.2);
    }
    if (this.trees.instanceColor) this.trees.instanceColor.needsUpdate = true;
    this.group.add(this.trees);
    this.workers = new THREE.InstancedMesh(workerGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 8);
    this.workers.name = 'orchard-workers'; this.workers.frustumCulled = false;
    this.workers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) {
      this.wx[i] = CX - 30 + rng() * 50; this.wz[i] = CZ - 28 + rng() * 40;
      this.wtx[i] = this.wx[i]; this.wtz[i] = this.wz[i]; this.wphase[i] = rng() * Math.PI * 2; this.wtimer[i] = rng() * 3;
      this.tmp.setHex(WORKER_HEX[i]); this.workers.setColorAt(i, this.tmp);
    }
    if (this.workers.instanceColor) this.workers.instanceColor.needsUpdate = true;
    this.group.add(this.workers);
    this.apples = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 8, 6), mats.std({ color: 0xffd23f, emissive: 0xffaa00, emissiveIntensity: 1.2, roughness: 0.4 }), 10);
    this.apples.name = 'orchard-apple-markers'; this.apples.frustumCulled = false;
    this.apples.count = 0; this.group.add(this.apples);
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 55, 1.6);
    this.lamp.position.set(BARN.x, 4.5, BARN.z); this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.mode !== 'none', visible: this.group.visible, workers: 8, trees: TREES.length,
      apples: this.picks, presses: this.presses, mode: this.mode, next: this.nextIdx, hold: +this.hold.toFixed(2),
      hits: this.hits, open: this.wasOpen, x: CX, z: CZ };
  }

  private gy(x: number, z: number): number {
    try { const y = gameHeight(this.game, x, z); return Number.isFinite(y) ? y : 0; } catch { return 0; }
  }
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const bx = BARN.x, bz = BARN.z, bw = BARN.w, bd = BARN.d, y0 = this.gy(bx, bz);
    // ground paths + barn floor
    parts.push(part(new THREE.BoxGeometry(bw + 2, 0.12, bd + 2), bx, y0 + 0.06, bz, 0, 0, 0, 0x9a8a6a));
    parts.push(part(new THREE.BoxGeometry(6, 0.1, 14), bx, this.gy(bx, bz + 12) + 0.05, bz + 12, 0, 0, 0, 0xc9b183));
    // barn walls (south wall split for a 2.2 m door gap)
    parts.push(part(new THREE.BoxGeometry(bw, 3.2, 0.3), bx, y0 + 1.6, bz - bd / 2, 0, 0, 0, 0xb89a6a));
    parts.push(part(new THREE.BoxGeometry(bw, 3.2, 0.3), bx, y0 + 1.6, bz + bd / 2, 0, 0, 0, 0xb89a6a));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.2, bd), bx - bw / 2, y0 + 1.6, bz, 0, 0, 0, 0xa8885c));
    parts.push(part(new THREE.BoxGeometry(0.3, 3.2, bd), bx + bw / 2, y0 + 1.6, bz, 0, 0, 0, 0xa8885c));
    parts.push(part(new THREE.BoxGeometry(6.9, 3.2, 0.3), bx - 4.5, y0 + 1.6, bz + bd / 2, 0, 0, 0, 0xb89a6a));
    parts.push(part(new THREE.BoxGeometry(6.9, 3.2, 0.3), bx + 4.5, y0 + 1.6, bz + bd / 2, 0, 0, 0, 0xb89a6a));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.5, 0.35), bx, y0 + 3.05, bz + bd / 2, 0, 0, 0, 0x8a6a3a));
    // gabled roof (two slabs)
    parts.push(part(new THREE.BoxGeometry(bw + 1.4, 0.18, bd / 2 + 1.1), bx, y0 + 3.95, bz - bd / 4 - 0.2, 0.62, 0, 0, 0x7a3a2a));
    parts.push(part(new THREE.BoxGeometry(bw + 1.4, 0.18, bd / 2 + 1.1), bx, y0 + 3.95, bz + bd / 4 + 0.2, -0.62, 0, 0, 0x7a3a2a));
    parts.push(part(new THREE.BoxGeometry(bw + 1.4, 0.3, 0.3), bx, y0 + 4.55, bz, 0, 0, 0, 0x5a2a1e));
    // press: vat + screw + frame
    parts.push(part(new THREE.CylinderGeometry(1.1, 1.1, 1.3, 12), PRESS.x, y0 + 0.65, PRESS.z, 0, 0, 0, 0x8a9aa8));
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 2.4, 8), PRESS.x, y0 + 2.3, PRESS.z, 0, 0, 0, 0x555b66));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.25, 1.4), PRESS.x, y0 + 1.45, PRESS.z, 0, 0, 0, 0x9c7a44));
    // barrels
    for (let i = 0; i < 4; i++) {
      const x = bx + 5.5, z = bz - 3.5 + i * 1.6;
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.42, 1.0, 10), x, y0 + 0.5, z, 0, 0, 0, 0x7a5230));
      parts.push(part(new THREE.CylinderGeometry(0.45, 0.45, 0.08, 10), x, y0 + 1.02, z, 0, 0, 0, 0x3a2a1a));
    }
    // tasting counter + stools
    parts.push(part(new THREE.BoxGeometry(5.2, 1.05, 1.0), TASTING.x, y0 + 0.53, TASTING.z, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(5.4, 0.12, 1.2), TASTING.x, y0 + 1.12, TASTING.z, 0, 0, 0, 0xc9a44a));
    for (let i = -1; i <= 1; i++) parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.12, 9), TASTING.x + i * 1.7, y0 + 0.72, TASTING.z + 1.2, 0, 0, 0, 0x9c7a44));
    // cider vat outside + wood pile
    parts.push(part(new THREE.CylinderGeometry(0.8, 0.7, 1.2, 11), bx + 10, y0 + 0.6, bz + 6, 0, 0, 0, 0x7a8a92));
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4 - r; c++)
      parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 2.2, 7), bx - 11, y0 + 0.2 + r * 0.32, bz + 7 + c * 0.36, Math.PI / 2, 0, 0, 0x8a6a3a));
    // crates
    for (const [x, z] of [[bx - 7, bz - 3], [bx - 7, bz - 1.6], [bx + 6, bz - 3.4]] as const)
      parts.push(part(new THREE.BoxGeometry(0.9, 0.6, 0.9), x, y0 + 0.3, z, 0, (x % 2) * 0.3, 0, 0xb08a4a));
    // fence ring with south entrance gap
    for (let x = CX - 42; x <= CX + 42 + 0.1; x += 3.6) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.15, 0.14), x, this.gy(x, CZ - 30) + 0.58, CZ - 30, 0, 0, 0, 0x8a6a3a));
      if (x < CX - 4 || x > CX + 4) parts.push(part(new THREE.BoxGeometry(0.14, 1.15, 0.14), x, this.gy(x, CZ + 30) + 0.58, CZ + 30, 0, 0, 0, 0x8a6a3a));
    }
    for (let z = CZ - 30; z <= CZ + 30 + 0.1; z += 3.6) {
      parts.push(part(new THREE.BoxGeometry(0.14, 1.15, 0.14), CX - 42, this.gy(CX - 42, z) + 0.58, z, 0, 0, 0, 0x8a6a3a));
      parts.push(part(new THREE.BoxGeometry(0.14, 1.15, 0.14), CX + 42, this.gy(CX + 42, z) + 0.58, z, 0, 0, 0, 0x8a6a3a));
    }
    parts.push(part(new THREE.BoxGeometry(84, 0.09, 0.09), CX, this.gy(CX, CZ - 30) + 0.95, CZ - 30, 0, 0, 0, 0x9c7a44));
    parts.push(part(new THREE.BoxGeometry(84, 0.09, 0.09), CX, this.gy(CX, CZ - 30) + 0.5, CZ - 30, 0, 0, 0, 0x9c7a44));
    // scarecrows
    for (const [x, z] of [[CX - 28, CZ - 22], [CX + 22, CZ + 20], [CX + 34, CZ - 12]] as const) {
      const y = this.gy(x, z);
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.09, 2.2, 7), x, y + 1.1, z, 0, 0, 0, 0x8a6a3a));
      parts.push(part(new THREE.BoxGeometry(1.1, 0.7, 0.2), x, y + 1.75, z, 0, 0.4, 0, 0xd9c23a));
      parts.push(part(new THREE.SphereGeometry(0.24, 8, 6), x, y + 2.35, z, 0, 0, 0, 0xe8c8a0));
      parts.push(part(new THREE.CylinderGeometry(0.3, 0.32, 0.12, 9), x, y + 2.55, z, 0, 0, 0, 0xc74a2e));
    }
    // hanging sign over door
    parts.push(part(new THREE.BoxGeometry(3.2, 0.9, 0.12), bx, y0 + 3.5, bz + bd / 2 + 0.5, 0, 0, 0, 0xe25822));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.03, side: THREE.DoubleSide }));
    this.kit.name = 'orchard-kit'; this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }
  private kit!: THREE.Mesh;

  private placeTree(i: number, yaw: number, s: number) {
    this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
    this.pos.set(TREES[i].x, this.treeY[i], TREES[i].z); this.scl.setScalar(s);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.trees.setMatrixAt(i, this.mat);
  }
  private placeWorker(i: number, yOff = 0) {
    this.euler.set(0, this.wyaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.wx[i], this.wy[i] + yOff, this.wz[i]); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.workers.setMatrixAt(i, this.mat);
  }
  private placeApples() {
    this.apples.count = this.mode === 'pick' ? this.pickTargets.length : 0;
    for (let i = 0; i < this.apples.count; i++) {
      const t = this.pickTargets[i];
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(t.x, this.gy(t.x, t.z) + 2.6 + Math.sin(this.game.time * 3 + i) * 0.12, t.z);
      this.scl.setScalar(i === this.nextIdx ? 1.5 : 0.85);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.apples.setMatrixAt(i, this.mat);
    }
    if (this.apples.count) this.apples.instanceMatrix.needsUpdate = true;
  }
  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    this.hudT -= 1 / 60;
    if (text !== this.lastHud || this.hudT <= 0) {
      this.lastHud = text; this.hudT = 0.12;
      this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0';
    }
  }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${what} costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what }); return true;
  }
  private heal(n: number) { const p = this.game.player; p.health = Math.min((p as any).maxHealth ?? 100, p.health + n); }

  private startPick() {
    const pool = [...TREES].sort(() => Math.random() - 0.5).slice(0, 10);
    this.pickTargets = pool; this.mode = 'pick'; this.modeT = 0; this.hold = 0; this.nextIdx = 0;
    this.game.bus.emit('toast', { big: 'PICKING SHIFT', small: 'Hold E 2 s at each glowing apple tree, in order' });
  }
  private startPress() {
    if (!this.charge(PRESS_COST, 'cider pressing')) return;
    this.mode = 'press'; this.modeT = 0; this.sweep = 0; this.sweepDir = 1; this.hits = 0;
    this.green = 0.35 + Math.random() * 0.3;
    this.game.bus.emit('toast', { big: 'CIDER PRESS', small: 'Press E when the marker is in the green zone x3' });
  }
  private endMode(reason: string, pay: number) {
    this.mode = 'none'; this.hold = 0; this.nextIdx = 0; this.apples.count = 0;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Ochre Hill Orchard' });
    this.game.bus.emit('toast', { big: reason, small: pay > 0 ? `+${pay} dollars` : 'No pay' });
    this.setHud('');
  }
  private updatePick(dt: number) {
    this.modeT += dt;
    if (this.modeT >= PICK_TIME) { this.endMode('Shift over', 0); return; }
    const t = this.pickTargets[this.nextIdx];
    if (!t) { this.endMode('HARVEST DONE!', 120 + Math.floor(Math.random() * 131)); return; }
    const p = this.game.player.position;
    const near = Math.hypot(p.x - t.x, p.z - t.z) < 3.2;
    if (near && this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD) {
        this.hold = 0; this.nextIdx++;
        this.picks++;
        if (this.nextIdx >= this.pickTargets.length) { this.endMode('HARVEST DONE!', 120 + Math.floor(Math.random() * 131)); return; }
        this.game.bus.emit('toast', { big: 'APPLES PICKED!', small: `${this.nextIdx}/10 trees` });
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    const left = Math.max(0, Math.ceil(PICK_TIME - this.modeT));
    this.setHud(`PICKING ${this.nextIdx}/10  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left\nHold E ${this.hold.toFixed(1)}/${HOLD}s at the glowing tree`);
    this.game.frameBlips.push({ x: t.x, z: t.z, color: '#ffd23f', size: 1.8 });
  }
  private updatePress(dt: number) {
    this.modeT += dt;
    this.sweep += this.sweepDir * dt * 1.4;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    if (this.game.input.pressed('KeyE')) {
      if (Math.abs(this.sweep - this.green) < 0.09) {
        this.hits++; this.green = 0.35 + Math.random() * 0.3;
        if (this.hits >= 3) { this.presses++; this.endMode('BARREL FILLED!', 100 + Math.floor(Math.random() * 101)); return; }
        this.game.bus.emit('toast', { big: 'GOOD PRESS!', small: `${this.hits}/3` });
      } else this.game.bus.emit('toast', { big: 'TOO EARLY', small: 'Wait for the green zone' });
    }
    if (this.modeT > 60) { this.endMode('Press stalled', 0); return; }
    const pct = Math.round(this.sweep * 20);
    const bar = '='.repeat(pct) + '>' + '-'.repeat(20 - pct);
    this.setHud(`PRESS ${this.hits}/3  ·  [${bar}]\nGreen zone near ${Math.round(this.green * 20)}/20 — press E in it`);
  }
  private updateWorkers(dt: number, t: number) {
    for (let i = 0; i < 8; i++) {
      this.wtimer[i] -= dt;
      const dx = this.wtx[i] - this.wx[i], dz = this.wtz[i] - this.wz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || this.wtimer[i] <= 0) {
        if (Math.random() < 0.6) { const tr = TREES[Math.floor(Math.random() * TREES.length)]; this.wtx[i] = tr.x + 1.2; this.wtz[i] = tr.z + 1.2; }
        else { this.wtx[i] = BARN.x + (Math.random() - 0.5) * 12; this.wtz[i] = BARN.z + (Math.random() - 0.5) * 6; }
        this.wtimer[i] = 2 + Math.random() * 3;
        continue;
      }
      const step = Math.min(d, 1.05 * dt);
      this.wx[i] += (dx / d) * step; this.wz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz);
      let dy = want - this.wyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.wyaw[i] += dy * Math.min(1, 4 * dt);
      this.wy[i] = this.gy(this.wx[i], this.wz[i]);
      this.placeWorker(i, Math.abs(Math.sin(t * 5 + this.wphase[i])) * 0.05);
    }
    this.workers.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - CX, pp.z - CZ) <= MAX_DIST;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    this.wasOpen = g.gfx.timeOfDay >= OPEN && g.gfx.timeOfDay < CLOSE;
    this.tasteCd = Math.max(0, this.tasteCd - dt);
    if (!this.wasVisible) { if (this.mode !== 'none') this.endMode('Left the orchard', 0); return; }
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'OCHRE HILL ORCHARD', small: 'Pick apples, run the press, taste the cider' }); }
    g.frameBlips.push({ x: BARN.x, z: BARN.z, color: '#7ab648', size: 1.4 });
    this.lamp.intensity = g.gfx.night * 40;
    if (this.mode === 'pick') { this.updatePick(dt); this.placeApples(); if (this.mode === 'pick') { if (this.wasOpen) this.updateWorkers(dt, g.time); this.setHint(''); return; } }
    if (this.mode === 'press') { this.updatePress(dt); if (this.wasOpen) this.updateWorkers(dt, g.time); return; }
    if (this.wasOpen) this.updateWorkers(dt, g.time);
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    if (!this.wasOpen) {
      const dBarn = Math.hypot(pp.x - BARN.x, pp.z - BARN.z);
      this.setHint(dBarn < 9 ? `Orchard closed — open ${OPEN}:00-${CLOSE}:00` : ''); return;
    }
    // nearest tree -> picking shift
    let bestTree = -1, bestD = 3.5;
    for (let i = 0; i < TREES.length; i++) {
      const d = Math.hypot(pp.x - TREES[i].x, pp.z - TREES[i].z);
      if (d < bestD) { bestD = d; bestTree = i; }
    }
    const dPress = Math.hypot(pp.x - PRESS.x, pp.z - PRESS.z);
    const dTaste = Math.hypot(pp.x - TASTING.x, pp.z - TASTING.z);
    if (bestTree >= 0) {
      this.setHint('E — Picking shift (5 min, 10 trees)');
      if (g.input.pressed('KeyE')) this.startPick();
    } else if (dPress < 3.5) {
      this.setHint(`E — Cider pressing · ${PRESS_COST} dollars`);
      if (g.input.pressed('KeyE')) this.startPress();
    } else if (dTaste < 3.2) {
      this.setHint(this.tasteCd > 0 ? `Tasting counter — cooling off (${Math.ceil(this.tasteCd)}s)` : `E — Cider tasting · ${TASTE_COST} dollars (+20 HP)`);
      if (this.tasteCd <= 0 && g.input.pressed('KeyE') && this.charge(TASTE_COST, 'cider tasting')) {
        this.heal(20); this.tasteCd = 30;
        g.bus.emit('toast', { big: 'SWEET CIDER', small: '+20 HP' });
      }
    } else this.setHint('');
  }
}

function gameHeight(game: Game, x: number, z: number): number {
  return game.city.heightAt(x, z);
}
