/**
 * S114 - The Tidewater Dig. A fenced 40 x 40 m excavation at (1300, -380) in
 * the east outskirts (ground from city.heightAt): 6 marked trenches, spoil
 * heaps, 2 field tents, a fossil case tent and a field kitchen. Six
 * archaeologists rotate trenches / tents / case tent by hour.
 * Press E at a tent (08:00-18:00) for a 5-minute dig shift: A/D pick a tool
 * (brush / trowel / pick), hold E for 2 s to uncover 6 fossils in order -
 * a wrong tool resets the fossil. Pay 200-450 dollars scaled by time left;
 * a rare golden fossil once per in-game day pays an extra 500 dollars.
 * Press E at the field kitchen for an 8 dollar meal (+20 HP).
 * Site kit one merged mesh, archaeologists one InstancedMesh, trench
 * flags one InstancedMesh. Procedural throughout (no assets needed).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 1300, CZ = -380, HALF = 20;
const TENT = { x: CX - 13, z: CZ - 13 };
const KITCHEN = { x: CX + 13, z: CZ + 13 };
const OPEN_FROM = 8, OPEN_TO = 18, SHIFT_TIME = 300;
const TOOLS = ['brush', 'trowel', 'pick'] as const;
const BASE_TOOLS = [0, 1, 0, 2, 1, 2]; // brush, trowel, brush, pick, trowel, pick
const ARCH_COLOURS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0xff7a1a, 0x26c6d9];

const TRENCHES: { x: number; z: number }[] = [
  { x: CX - 12, z: CZ - 6 }, { x: CX - 4, z: CZ - 6 }, { x: CX + 4, z: CZ - 6 },
  { x: CX - 12, z: CZ + 4 }, { x: CX - 4, z: CZ + 4 }, { x: CX + 4, z: CZ + 4 },
];

const SAND = 0xc2a878, DIRT = 0x8a6d4a, DARK_DIRT = 0x6b5236, TARP = 0x3d7a4a,
  TARP2 = 0xc96a2e, WOOD = 0xa07a48, STEEL = 0x7a828c, WHITE = 0xe8eaec,
  YELLOW = 0xf2b705, ORANGE = 0xff7a1a, GREY = 0x9aa0a8, CANVAS = 0xd9d2c2;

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, 0, hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

export class DigSite implements System {
  private root = new THREE.Group();
  private live = new THREE.Group(); // fence, trenches, tents, kitchen, people: only while a dig shift is live
  private frontRing!: InstHandle;
  private arch!: THREE.InstancedMesh;
  private flags!: THREE.InstancedMesh;
  private flood!: THREE.PointLight;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pBar = document.createElement('div');
  private pFill = document.createElement('div');
  private pMark = document.createElement('div');
  private dummy = new THREE.Object3D();
  private archX = new Float32Array(6);
  private archZ = new Float32Array(6);
  private mode: 'idle' | 'dig' = 'idle';
  private shiftLeft = 0;
  private fossilIdx = 0;
  private sel = 0;
  private hold = 0;
  private lastSel = -10;
  private need = new Int32Array(6);
  private mealCd = 0;
  private dayIndex = 0;
  private prevTod = -1;
  private goldenClaimedDay = -1;
  private visible = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).digSite = this;
    this.live.name = 'digsite-live'; this.live.visible = false;
    this.root.add(this.live);
    this.buildKit();
    this.buildRest();
    this.buildArch();
    this.buildFlags();
    this.flood = new THREE.PointLight(0xffe6b0, 0, 70, 1.8);
    this.flood.position.set(CX, this.ground(CX, CZ) + 8, CZ);
    this.flood.name = 'digsite-floodlight';
    this.root.add(this.flood);
    this.root.name = 'tidewater-dig';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(22,16,8,.92);border:1px solid #f2b705;border-radius:10px;padding:12px 16px;color:#ffedc8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(242,183,5,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd45a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#2a2110;border:1px solid #f2b705;border-radius:8px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#c98a1a,#ffe14a)';
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    this.pBar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    for (let i = 0; i < 6; i++) { this.archX[i] = TENT.x + (i % 3) * 2 - 2; this.archZ[i] = TENT.z + 3; }
  }

  debug() {
    return { active: this.mode === 'dig', visible: this.visible, fossils: this.mode === 'dig' ? this.fossilIdx : 0,
      digging: this.mode === 'dig', open: this.isOpen(), trenches: TRENCHES.length, archaeologists: 6,
      playerDist: +Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ).toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private ground(x: number, z: number) {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // ground apron: segmented slabs hugging the terrain
    for (let ix = -1; ix <= 1; ix++) for (let iz = -1; iz <= 1; iz++) {
      const x = CX + ix * 14, z = CZ + iz * 14;
      parts.push(box(15, 0.3, 15, x, this.ground(x, z) + 0.12, z, SAND));
    }
    // fence: posts + two rails all round, gate gap on the south side
    for (let s = -HALF; s <= HALF; s += 4) {
      parts.push(box(0.22, 1.7, 0.22, CX + s, this.ground(CX + s, CZ - HALF) + 0.85, CZ - HALF, WOOD));
      parts.push(box(0.22, 1.7, 0.22, CX + s, this.ground(CX + s, CZ + HALF) + 0.85, CZ + HALF, WOOD));
      parts.push(box(0.22, 1.7, 0.22, CX - HALF, this.ground(CX - HALF, CZ + s) + 0.85, CZ + s, WOOD));
      parts.push(box(0.22, 1.7, 0.22, CX + HALF, this.ground(CX + HALF, CZ + s) + 0.85, CZ + s, WOOD));
    }
    for (let s = -HALF + 2; s < HALF; s += 4) {
      const yN = this.ground(CX + s, CZ - HALF) + 1.35, yS = this.ground(CX + s, CZ + HALF) + 1.35;
      parts.push(beam(CX + s - 2, yN, CZ - HALF, CX + s + 2, yN, CZ - HALF, 0.09, WOOD));
      parts.push(beam(CX + s - 2, yS, CZ + HALF, CX + s + 2, yS, CZ + HALF, 0.09, WOOD));
      const yW = this.ground(CX - HALF, CZ + s) + 1.35, yE = this.ground(CX + HALF, CZ + s) + 1.35;
      parts.push(beam(CX - HALF, yW, CZ + s - 2, CX - HALF, yW, CZ + s + 2, 0.09, WOOD));
      parts.push(beam(CX + HALF, yE, CZ + s - 2, CX + HALF, yE, CZ + s + 2, 0.09, WOOD));
    }
    // trenches: dug pits (dark inlay + rim) with a string line
    for (const t of TRENCHES) {
      const gy = this.ground(t.x, t.z);
      parts.push(box(5, 0.18, 4, t.x, gy + 0.18, t.z, DARK_DIRT));
      parts.push(box(5.6, 0.14, 0.4, t.x, gy + 0.22, t.z - 2.1, DIRT));
      parts.push(box(5.6, 0.14, 0.4, t.x, gy + 0.22, t.z + 2.1, DIRT));
      parts.push(box(0.4, 0.14, 4.4, t.x - 2.8, gy + 0.22, t.z, DIRT));
      parts.push(box(0.4, 0.14, 4.4, t.x + 2.8, gy + 0.22, t.z, DIRT));
      parts.push(box(1.4, 0.1, 1.4, t.x, gy + 0.3, t.z, 0xb8c8b0)); // bone-coloured fossil hint
    }
    // spoil heaps: stacked cones beside each trench
    TRENCHES.forEach((t, i) => {
      const x = t.x + (i % 2 ? 4.2 : -4.2), z = t.z + 3.2, gy = this.ground(x, z);
      parts.push(cyl(0.4, 1.6, 1.3, x, gy + 0.65, z, DIRT, 10));
      parts.push(cyl(0.2, 1.0, 0.9, x + 0.5, gy + 0.45, z - 0.4, DARK_DIRT, 9));
    });
    // field tent (NW) + fossil case tent (NE)
    this.tent(parts, TENT.x, TENT.z, TARP, 0.3);
    this.tent(parts, CX + 13, CZ - 13, TARP2, 0.3);
    // fossil case tent: glass cases inside the opening
    const cgy = this.ground(CX + 13, CZ - 13);
    for (let i = 0; i < 3; i++) parts.push(box(2.2, 0.9, 0.9, CX + 11 + i * 2, cgy + 0.45, CZ - 12, 0x9ad8e8));
    // field kitchen (SE): shed, stove, crates, banner pole
    const gy = this.ground(KITCHEN.x, KITCHEN.z);
    parts.push(box(7, 2.8, 4.5, KITCHEN.x, gy + 1.4, KITCHEN.z, CANVAS));
    parts.push(box(7.6, 0.2, 5.1, KITCHEN.x, gy + 2.9, KITCHEN.z, TARP2, 0.12));
    parts.push(box(1.8, 1.3, 0.9, KITCHEN.x - 2.2, gy + 0.65, KITCHEN.z - 2.3, STEEL));
    parts.push(cyl(0.5, 0.5, 1.0, KITCHEN.x + 1.4, gy + 0.5, KITCHEN.z - 2.1, DARK, 10));
    for (let i = 0; i < 4; i++) parts.push(box(1.1, 0.6, 1.1, KITCHEN.x - 3.4 + i * 1.3, gy + 0.3, KITCHEN.z + 3.2, i % 2 ? WOOD : GREY));
    parts.push(box(0.18, 4.2, 0.18, KITCHEN.x + 4.6, gy + 2.1, KITCHEN.z - 2.4, WOOD));
    parts.push(box(2.6, 0.7, 0.08, KITCHEN.x + 4.6, gy + 3.9, KITCHEN.z - 2.4, YELLOW));
    // floodlight masts at the four corners
    for (const [mx, mz] of [[-HALF + 1, -HALF + 1], [HALF - 1, -HALF + 1], [-HALF + 1, HALF - 1], [HALF - 1, HALF - 1]] as const) {
      const x = CX + mx, z = CZ + mz, g0 = this.ground(x, z);
      parts.push(cyl(0.12, 0.16, 6, x, g0 + 3, z, STEEL, 8));
      parts.push(box(1.3, 0.5, 0.25, x, g0 + 6.1, z, WHITE));
      parts.push(box(1.35, 0.1, 0.3, x, g0 + 6.35, z, YELLOW));
    }
    // work table + shovels by the field tent
    const tgy = this.ground(TENT.x, TENT.z);
    parts.push(box(3.2, 0.12, 1.2, TENT.x, tgy + 0.9, TENT.z + 4, WOOD));
    parts.push(box(0.12, 0.9, 0.12, TENT.x - 1.4, tgy + 0.45, TENT.z + 3.5, WOOD));
    parts.push(box(0.12, 0.9, 0.12, TENT.x + 1.4, tgy + 0.45, TENT.z + 4.5, WOOD));
    parts.push(beam(TENT.x + 2.2, tgy + 1.1, TENT.z + 3.8, TENT.x + 2.2, tgy + 0.2, TENT.z + 4.4, 0.05, STEEL));
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'digsite-kit';
    this.live.add(mesh);
  }

  // At rest only a DIG sign and one 2.5 m ring at the tent door; the whole kit lives in this.live.
  private buildRest() {
    const gy = this.ground(TENT.x, TENT.z);
    props.add(this.root, 'sign', { x: TENT.x, y: gy, z: TENT.z + 6.2, rotY: 0, text: 'DIG', color: 0xf2b705 });
    this.frontRing = inst.add('ring', { x: TENT.x, y: gy + 0.1, z: TENT.z + 3.5, scale: 2.5, color: 0xf2b705, owner: this.root });
  }
  busy() { return this.mode === 'dig'; }

  private tent(parts: THREE.BufferGeometry[], x: number, z: number, hex: number, ry: number) {
    const gy = this.ground(x, z);
    parts.push(box(6, 0.12, 5, x, gy + 0.06, z, DIRT));
    parts.push(box(6.4, 0.25, 5.4, x, gy + 2.6, z, hex, ry));
    parts.push(box(6.4, 1.6, 5.4, x, gy + 1.8, z, hex, ry));
    parts.push(box(1.8, 1.8, 0.15, x, gy + 0.9, z - 2.72, 0x2a2016));
    parts.push(box(2.4, 1.1, 0.1, x + 2, gy + 1.9, z - 2.72, 0xa8d8e8));
    parts.push(cyl(0.12, 0.12, 1.2, x - 2.6, gy + 3.2, z - 2, STEEL, 6));
  }

  private buildArch() {
    const parts: THREE.BufferGeometry[] = [
      box(0.34, 0.75, 0.34, -0.12, 0.38, 0, DARK), box(0.34, 0.75, 0.34, 0.12, 0.38, 0, DARK),
      box(0.62, 0.7, 0.36, 0, 1.1, 0, 0xdddddd), box(0.18, 0.6, 0.18, -0.42, 1.1, 0, 0xcccccc),
      box(0.18, 0.6, 0.18, 0.42, 1.1, 0, 0xcccccc),
      part(new THREE.SphereGeometry(0.19, 8, 6), 0, 1.62, 0, 0, 0, 0, 0xd8b08a),
      part(new THREE.SphereGeometry(0.22, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.68, 0, 0, 0, 0, ORANGE),
    ];
    const geo = mergeGeometries(parts)!;
    this.arch = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), 6);
    this.arch.name = 'digsite-archaeologists'; this.arch.frustumCulled = false;
    const col = new THREE.Color();
    for (let i = 0; i < 6; i++) this.arch.setColorAt(i, col.setHex(ARCH_COLOURS[i]));
    if (this.arch.instanceColor) this.arch.instanceColor.needsUpdate = true;
    this.live.add(this.arch);
  }

  private buildFlags() {
    const pole = new THREE.CylinderGeometry(0.05, 0.05, 2.2, 6).translate(0, 1.1, 0);
    const cloth = new THREE.BoxGeometry(0.9, 0.5, 0.06).translate(0.45, 1.9, 0);
    const geo = mergeGeometries([flat(pole), flat(cloth)])!;
    this.flags = new THREE.InstancedMesh(geo, mats.basic({ color: 0xffffff }), TRENCHES.length);
    this.flags.name = 'digsite-trench-flags'; this.flags.frustumCulled = false;
    const col = new THREE.Color();
    TRENCHES.forEach((t, i) => {
      this.dummy.position.set(t.x - 2.6, this.ground(t.x, t.z), t.z - 2.2);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.flags.setMatrixAt(i, this.dummy.matrix);
      this.flags.setColorAt(i, col.setHex(ORANGE));
    });
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
    this.live.add(this.flags);
  }

  private startDig() {
    const rot = Math.floor(Math.random() * 6);
    for (let i = 0; i < 6; i++) this.need[i] = BASE_TOOLS[(i + rot) % 6];
    this.mode = 'dig'; this.shiftLeft = SHIFT_TIME; this.fossilIdx = 0;
    this.sel = 0; this.hold = 0; this.lastSel = -10;
    this.game.player.frozen = true;
    this.game.bus.emit('toast', { big: 'DIG SHIFT', small: 'A/D pick a tool, hold E for 2 s - 6 fossils in order' });
    this.showPanel('TIDEWATER DIG', 'First trench - A/D pick a tool, hold E for 2 s');
  }

  stop() {
    if (this.mode === 'dig') this.endDig(0, false);
    this.setHint('');
    this.hidePanel();
  }

  private endDig(pay: number, golden: boolean) {
    const was = this.mode;
    this.mode = 'idle'; this.hold = 0;
    this.game.player.frozen = false;
    this.hidePanel();
    try { this.game.player.teleport(this.dummy.position.set(TENT.x, this.ground(TENT.x, TENT.z) + 0.2, TENT.z + 3.4)); } catch { /* stay put */ }
    this.refreshFlags();
    if (was === 'idle') return;
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'tidewater dig shift' });
      this.game.bus.emit('toast', { big: 'DIG COMPLETE!', small: `6 fossils uncovered - +${pay} dollars${golden ? ' (golden fossil!)' : ''}` });
    } else {
      this.game.bus.emit('toast', { big: 'DIG OVER', small: `${this.fossilIdx} of 6 fossils - no payout` });
    }
  }

  private refreshFlags() {
    const col = new THREE.Color();
    for (let i = 0; i < TRENCHES.length; i++) {
      this.flags.setColorAt(i, col.setHex(i < this.fossilIdx ? 0x3cdc5a : ORANGE));
      this.dummy.position.set(TRENCHES[i].x - 2.6, this.ground(TRENCHES[i].x, TRENCHES[i].z), TRENCHES[i].z - 2.2);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.flags.setMatrixAt(i, this.dummy.matrix);
    }
    this.flags.instanceMatrix.needsUpdate = true;
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
  }

  private updateDig(dt: number, t: number) {
    this.shiftLeft -= dt;
    const trench = TRENCHES[this.fossilIdx];
    const goldenIdx = (this.dayIndex * 7 + 3) % 6;
    const isGolden = this.fossilIdx === goldenIdx && this.goldenClaimedDay !== this.dayIndex;
    try { this.game.player.teleport(this.dummy.position.set(trench.x, this.ground(trench.x, trench.z) + 0.2, trench.z)); } catch { /* stay */ }
    if (this.game.input.pressed('KeyA') && t - this.lastSel > 0.2) { this.lastSel = t; this.sel = (this.sel + 2) % 3; }
    if (this.game.input.pressed('KeyD') && t - this.lastSel > 0.2) { this.lastSel = t; this.sel = (this.sel + 1) % 3; }
    const holding = this.game.input.down('KeyE');
    if (holding) {
      if (this.sel === this.need[this.fossilIdx]) this.hold = Math.min(2, this.hold + dt);
      else { this.hold = 0; if (Math.random() < dt * 2) this.game.shake = Math.max(this.game.shake, 0.008); }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    if (this.hold >= 2) {
      this.hold = 0;
      const goldenHit = isGolden;
      if (goldenHit) this.goldenClaimedDay = this.dayIndex;
      this.fossilIdx++;
      this.game.shake = Math.max(this.game.shake, 0.012);
      this.game.bus.emit('toast', { big: goldenHit ? 'GOLDEN FOSSIL!' : 'FOSSIL UNCOVERED',
        small: goldenHit ? 'Rare golden fossil - bonus 500 dollars' : `${FOSSIL_NAMES[this.fossilIdx - 1]} - ${this.fossilIdx} of 6` });
      if (this.fossilIdx >= 6) {
        const base = 200 + Math.round(Math.max(0, this.shiftLeft) / SHIFT_TIME * 250);
        this.endDig(base + (goldenHit ? 500 : 0), goldenHit);
        return;
      }
      this.refreshFlags();
    }
    const body = `FOSSIL ${this.fossilIdx + 1}/6${isGolden ? ' (GOLDEN)' : ''} - NEEDS ${TOOLS[this.need[this.fossilIdx]]} - SELECTED: ${TOOLS[this.sel]} - ${holding ? (this.sel === this.need[this.fossilIdx] ? 'BRUSHING' : 'WRONG TOOL') : 'HOLD E'} - ${Math.ceil(this.shiftLeft)} s`;
    this.showPanel('TIDEWATER DIG', body);
    this.pFill.style.width = `${(this.hold / 2 * 100).toFixed(1)}%`;
    this.pMark.style.left = '50%';
    if (this.shiftLeft <= 0) this.endDig(0, false);
  }

  private updateArch(dt: number, t: number) {
    const hour = this.game.gfx.timeOfDay;
    for (let i = 0; i < 6; i++) {
      let tx: number, tz: number;
      if (hour >= 12 && hour < 16) { tx = TENT.x - 3 + (i % 3) * 3; tz = TENT.z + 3.5; }
      else if (hour >= 16) { tx = CX + 10 + (i % 3) * 2; tz = CZ - 11 + Math.floor(i / 3) * 2; }
      else { const tr = TRENCHES[i]; tx = tr.x + 1.5; tz = tr.z - 1.2; }
      const dx = tx - this.archX[i], dz = tz - this.archZ[i], d = Math.hypot(dx, dz);
      if (d > 0.1) {
        const step = Math.min(d, 1.6 * dt);
        this.archX[i] += dx / d * step; this.archZ[i] += dz / d * step;
        this.dummy.rotation.y = Math.atan2(dx, dz);
      } else this.dummy.rotation.y = Math.sin(t * 0.5 + i * 1.7) * 0.4;
      this.dummy.position.set(this.archX[i], this.ground(this.archX[i], this.archZ[i]) + Math.abs(Math.sin(t * 6 + i * 1.7)) * 0.04, this.archZ[i]);
      this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.arch.setMatrixAt(i, this.dummy.matrix);
    }
    this.arch.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const t = this.game.time;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) this.dayIndex++;
    this.prevTod = tod;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const playerDist = Math.hypot(p.x - CX, p.z - CZ);
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = Math.min(playerDist, camDist) < 800;
    this.live.visible = this.mode === 'dig';
    this.flood.intensity = this.live.visible && this.game.gfx.night > 0.3 ? 2.2 : 0;
    if (this.mealCd > 0) this.mealCd -= dt;
    if (this.mode === 'dig') {
      if (playerDist > 600) { this.endDig(0, false); return; }
      this.updateDig(dt, t);
      this.updateArch(dt, t);
      return;
    }
    this.arch.visible = false; this.flags.visible = false;
    if (playerDist > 600) { this.setHint(''); return; }
    if (playerDist < 150) this.game.frameBlips.push({ x: TENT.x, z: TENT.z + 3.5, color: '#f2b705' });
    const onFoot = !this.game.player.vehicle;
    const nearFront = onFoot && Math.hypot(p.x - TENT.x, p.z - (TENT.z + 3.5)) < 4.5;
    const open = this.isOpen();
    if (nearFront) {
      this.setHint(open ? 'E - Start 5-minute dig shift' : `SITE LOCKED - opens ${OPEN_FROM}:00`);
      if (open) {
        (this.game as any).interact?.offer({ id: 'digsite-shift', x: TENT.x, y: this.ground(TENT.x, TENT.z) + 1, z: TENT.z + 3.5, r: 4.5, priority: 3, label: 'Dig shift · 5 minutes', act: () => this.startDig() });
        if (this.mealCd <= 0) (this.game as any).interact?.offer({ id: 'digsite-meal', x: TENT.x, y: this.ground(TENT.x, TENT.z) + 1, z: TENT.z + 3.5, r: 4.5, priority: 2, label: 'Field meal · 8 dollars (+20 HP)', act: () => this.meal() });
        if (this.game.input.pressed('KeyE')) this.startDig();
      }
    } else this.setHint('');
  }

  private meal() {
    if (this.mealCd > 0 || !this.isOpen()) return;
    if (this.game.player.cash >= 8) {
      this.game.bus.emit('cash', { amount: -8, reason: 'field meal' });
      this.game.player.health = Math.min(100, this.game.player.health + 20);
      this.mealCd = 30;
      this.game.bus.emit('toast', { big: 'FIELD MEAL', small: 'Stew and bread - +20 HP' });
    } else this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'Field meal costs 8 dollars' });
  }

  dispose() {
    if (this.mode === 'dig') { this.mode = 'idle'; this.game.player.frozen = false; }
    this.setHint(''); this.hidePanel();
    this.hint.remove(); this.panel.remove();
    this.frontRing?.remove();
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).digSite;
  }
}

const FOSSIL_NAMES = ['amber ammonite', 'shark vertebra', 'crystal stingray', 'tide snail', 'golden ichthyosaur', 'coral spine'];
const DARK = 0x2a2016;
