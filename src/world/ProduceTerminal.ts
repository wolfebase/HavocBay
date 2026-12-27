/**
 * S253 — The Dawn Produce Terminal. A 60 x 40 m wholesale yard on the flat ground
 * north of Rust Docks at (-463, -533) (it used to stand in the canal bed): 12 x 8 m shed (north door facing -z), 12 lorries
 * on 90 s unloading loops, 20 stalls in 4 kinds, a weighing bridge, crate
 * stacks and a clock-tower wall. 40 porters work dawn routines. DO: E at the
 * shed desk for a 5-minute porter shift (carry 6 crates in order, hold E 2 s
 * at each stall), E at a stall to haggle for a crate, E at the bridge for a
 * 5 dollar scale ticket (+10 HP, once per in-game day). Open 04:00-13:00.
 * One merged kit mesh + one lorry InstancedMesh + one porter InstancedMesh +
 * one crate InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { BeltGround } from './BeltGround';

const CX = -463, CZ = -533;
const SHED = { x: CX, z: CZ - 15.5 };
const DESK = { x: CX - 2, z: SHED.z + 1.2 };
const BRIDGE = { x: CX + 20, z: CZ + 10 };
const SHIFT_TIME = 300;
const KINDS = ['FRUIT', 'GREENS', 'FLOWERS', 'FISH'] as const;
const STALL_COL = [0xe23b2e, 0x2fa84f, 0xff9ad9, 0x3ab8d6];

type Stall = { x: number; z: number; kind: string; col: number; ask: number };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class ProduceTerminal implements System {
  static anchor = { x: -463, z: -532, r: 83 };
  static spot = [-460, 2, -503.5, -463, 2, -532];

  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private lorries!: THREE.InstancedMesh;
  private porters!: THREE.InstancedMesh;
  private crates!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private base = 0.18;
  private stalls: Stall[] = [];
  private visible = false;
  private announced = false;
  private openNow = false;
  private shiftLeft = 0;
  private targets: Stall[] = [];
  private targetIdx = 0;
  private hold = 0;
  private haggle: { stall: Stall; round: number; offer: number; rejects: number; hold: number } | null = null;
  private ticketUsed = false;
  private lastHour = 24;
  private lorryD = new Float32Array(12);
  private porterD = new Float32Array(40);
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();
  private lastHint = '';
  private lastBody = '';
  private hudT = 0;

  constructor(private game: Game) {
    (game as any).produceTerminal = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* sidewalk fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(24,20,8,.94);border:1px solid #ffb400;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,180,0,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd75a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#b8860b,#ffd75a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#2a2008;border:1px solid #ffb400;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildStalls();
    this.buildKit();
    this.buildLorries();
    this.buildPorters();
    this.buildCrates();
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 70, 1.6);
    this.lamp.position.set(SHED.x, this.base + 5, SHED.z);
    this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.buildPumpkins();
    this.belt = new BeltGround(game.gfx.scene, { name: 'PRODUCE MARKET', x0: -498, x1: -428, z0: -556, z1: -508, hole: [-493, -433, -553, -513], gate: ['s', -463], path: [[-463, -505.6]], floor: 'paving', edge: 'fence', trees: [[-424, -554], [-502, -510], [-424, -510], [-424, -532]], tree: 'round', people: [[-465, -509, 3.1], [-464, -510, -0.8], [-458, -509, -2.9], [-468, -510, 1.5]] });
  }

  /** A pumpkin on each post of the entrance (gate posts at x -465.5 and -460.5, z -508). One merged mesh. */
  private buildPumpkins() {
    const parts: THREE.BufferGeometry[] = [];
    let gy = this.base;
    try { const y = this.game.city.heightAt(-463, -508); if (Number.isFinite(y)) gy = y; } catch { /* base fallback */ }
    for (const px of [-465.5, -460.5]) {
      parts.push(part(new THREE.SphereGeometry(0.32, 14, 10), px, gy + 4.62, -508, 0, 0, 0, 0xe86a1a));
      for (const dx of [-0.13, 0.13]) parts.push(part(new THREE.SphereGeometry(0.2, 10, 8), px + dx, gy + 4.6, -508, 0, 0, 0, 0xd85a10));
      parts.push(part(new THREE.CylinderGeometry(0.045, 0.06, 0.22, 7), px, gy + 4.95, -508, 0.25, 0, 0, 0x3a6a2a));
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose()); if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.idea.name = 'produce-entrance-pumpkins'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.folk?.dispose(); this.folk = null;
    this.hint.remove(); this.panel.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).produceTerminal;
  }

  debug() {
    return { active: this.shiftLeft > 0 || !!this.haggle, visible: this.visible, porters: this.openNow ? 40 : 0, carrying: this.shiftLeft > 0 ? this.targetIdx : -1, stalls: this.stalls.length, shift: this.shiftLeft > 0 };
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0';
  }
  private setBody(title: string, body: string, frac: number) {
    this.pTitle.textContent = title;
    if (body !== this.lastBody) { this.lastBody = body; this.pBody.textContent = body; }
    this.pFill.style.width = `${Math.round(THREE.MathUtils.clamp(frac, 0, 1) * 100)}%`;
  }
  private closePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }

  private buildStalls() {
    const rows = [CZ - 8, CZ - 2, CZ + 4, CZ + 10];
    let k = 0;
    for (const z of rows) for (let i = 0; i < 5; i++) {
      const x = CX - 24 + i * 12;
      this.stalls.push({ x, z, kind: KINDS[k % 4], col: STALL_COL[k % 4], ask: 28 + ((k * 7) % 12) });
      k++;
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    parts.push(part(new THREE.BoxGeometry(60, 0.3, 40), CX, b - 0.15, CZ, 0, 0, 0, 0x8f8f88));
    parts.push(part(new THREE.BoxGeometry(60, 0.08, 40), CX, b + 0.02, CZ, 0, 0, 0, 0xa5a59c));
    // Shed: south/north walls (north wall has a door gap via two segments), sides, roof.
    const sz = SHED.z;
    parts.push(part(new THREE.BoxGeometry(12, 3.4, 0.16), SHED.x, b + 1.7, sz + 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(4.2, 3.4, 0.16), SHED.x - 3.9, b + 1.7, sz - 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(4.2, 3.4, 0.16), SHED.x + 3.9, b + 1.7, sz - 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(1.6, 1.1, 0.16), SHED.x, b + 2.85, sz - 4, 0, 0, 0, 0x7a6a52));
    parts.push(part(new THREE.BoxGeometry(0.16, 3.4, 8), SHED.x - 6, b + 1.7, sz, 0, 0, 0, 0x6a5a44));
    parts.push(part(new THREE.BoxGeometry(0.16, 3.4, 8), SHED.x + 6, b + 1.7, sz, 0, 0, 0, 0x6a5a44));
    parts.push(part(new THREE.BoxGeometry(12.8, 0.18, 8.8), SHED.x, b + 3.55, sz, 0, 0, 0, 0x4a4038));
    parts.push(part(new THREE.BoxGeometry(1.6, 2.2, 0.1), SHED.x, b + 1.1, sz - 3.92, 0, 0, 0, 0x3a2c18));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 0.8), DESK.x, b + 0.55, DESK.z, 0, 0, 0, 0x5a4022));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.08, 1.0), DESK.x, b + 1.12, DESK.z, 0, 0, 0, 0x8a6a42));
    parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.06, 12), DESK.x + 0.5, b + 1.2, DESK.z, 0, 0, 0, 0xffd75a));
    // Clock-tower wall: tall pillar + clock face north of shed.
    parts.push(part(new THREE.BoxGeometry(1.4, 9, 1.4), CX + 7, b + 4.5, sz - 4, 0, 0, 0, 0x9a9382));
    parts.push(part(new THREE.CylinderGeometry(1.0, 1.0, 0.14, 20), CX + 7, b + 7.6, sz - 4.8, Math.PI / 2, 0, 0, 0xf5efe0));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.8, 0.08), CX + 7, b + 7.6, sz - 4.95, 0, 0, 0.5, 0x222222));
    // Weighing bridge: platform, scale hut, rail.
    parts.push(part(new THREE.BoxGeometry(6, 0.22, 10), BRIDGE.x, b + 0.11, BRIDGE.z, 0, 0, 0, 0x6a7076));
    parts.push(part(new THREE.BoxGeometry(1.8, 2.6, 1.4), BRIDGE.x + 4.2, b + 1.3, BRIDGE.z, 0, 0, 0, 0x8a4a2a));
    parts.push(part(new THREE.BoxGeometry(2.2, 0.12, 1.8), BRIDGE.x + 4.2, b + 2.68, BRIDGE.z, 0, 0, 0, 0x4a4038));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 8, 6), BRIDGE.x - 3.6, b + 1.1, BRIDGE.z, 0, 0, Math.PI / 2, 0xd8d8dc));
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6), BRIDGE.x - 3.6, b + 1.1, BRIDGE.z - 4, 0, 0, 0, 0x55555c));
    parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6), BRIDGE.x - 3.6, b + 1.1, BRIDGE.z + 4, 0, 0, 0, 0x55555c));
    // Stalls: table, two posts, striped awning, goods mound.
    for (const s of this.stalls) {
      parts.push(part(new THREE.BoxGeometry(4.4, 0.12, 1.4), s.x, b + 0.95, s.z, 0, 0, 0, 0x8a6a42));
      for (const dx of [-2, 2]) parts.push(part(new THREE.BoxGeometry(0.12, 2.3, 0.12), s.x + dx, b + 1.15, s.z - 0.5, 0, 0, 0, 0x5a4022));
      parts.push(part(new THREE.BoxGeometry(5, 0.08, 2.4), s.x, b + 2.35, s.z - 0.4, -0.18, 0, 0, s.col));
      parts.push(part(new THREE.BoxGeometry(1.6, 0.3, 1.0), s.x, b + 1.12, s.z, 0, 0, 0, 0xd8c9a0));
    }
    // Perimeter lamp posts (night pools are one PointLight; posts are kit).
    for (const [px, pz] of [[CX - 28, CZ - 18], [CX + 28, CZ - 18], [CX - 28, CZ + 18], [CX + 28, CZ + 18]]) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 6, 7), px, b + 3, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.1, 0.3, 0.5), px, b + 6.1, pz, 0, 0, 0, 0xffe9b0));
    }
    // Sign board on the south fence.
    parts.push(part(new THREE.BoxGeometry(10, 1.4, 0.14), CX, b + 2.2, CZ + 19.4, 0, 0, 0, 0x2a5a3a));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.2, 0.14), CX - 4.6, b + 1.1, CZ + 19.4, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.14, 2.2, 0.14), CX + 4.6, b + 1.1, CZ + 19.4, 0, 0, 0, 0x333845));
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.92, metalness: 0.02, side: THREE.DoubleSide }));
    kit.name = 'produce-terminal-kit';
    this.group.add(kit);
  }

  private lorryGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(2.2, 1.6, 5.6), 0, 1.15, -1.4, 0, 0, 0, 0xd8d8d8));
    parts.push(part(new THREE.BoxGeometry(2.0, 1.4, 1.6), 0, 1.0, 2.2, 0, 0, 0, 0xe23b2e));
    parts.push(part(new THREE.BoxGeometry(1.9, 0.7, 0.1), 0, 1.35, 3.02, 0, 0, 0, 0x9ad8f8));
    for (const [x, z] of [[-0.95, -2.6], [0.95, -2.6], [-0.95, 0.4], [0.95, 0.4], [-0.95, 2.6], [0.95, 2.6]])
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10), x, 0.42, z, 0, 0, Math.PI / 2, 0x222222));
    return mergeGeometries(parts, false)!;
  }

  private buildLorries() {
    this.lorries = new THREE.InstancedMesh(this.lorryGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }), 12);
    this.lorries.name = 'produce-terminal-lorries';
    this.lorries.frustumCulled = false;
    this.lorries.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) this.lorryD[i] = i * 7.5;
    this.group.add(this.lorries);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.44, 0.66, 0.28), 0, 1.06, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.58, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.52, 0.11), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.52, 0.11), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.55, 0.12), -0.14, 0.42, 0, 0, 0, 0, 0x3a3a3a));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.55, 0.12), 0.14, 0.42, 0, 0, 0, 0, 0x3a3a3a));
    return mergeGeometries(parts, false)!;
  }

  private buildPorters() {
    this.porters = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 40);
    this.porters.name = 'produce-terminal-porters';
    this.porters.frustumCulled = false;
    this.porters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const cols = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xe8e0cc];
    for (let i = 0; i < 40; i++) {
      this.porterD[i] = i * 3.7;
      this.tmp.setHex(cols[i % cols.length]);
      this.porters.setColorAt(i, this.tmp);
    }
    if (this.porters.instanceColor) this.porters.instanceColor.needsUpdate = true;
    this.group.add(this.porters);
    this.folk = dressPeople(this.porters, 'worker', { trial: true, owner: this.porters });
  }

  private buildCrates() {
    const geo = new THREE.BoxGeometry(0.9, 0.6, 0.9);
    this.crates = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.9 }), 40);
    this.crates.name = 'produce-terminal-crates';
    this.crates.frustumCulled = false;
    const cols = [0xb07a3a, 0x8a5a2a, 0x9ab86a, 0xd86a3a];
    let idx = 0;
    for (const s of this.stalls) for (let j = 0; j < 2; j++) {
      const x = s.x - 1.1 + j * 2.2, z = s.z + 1.4;
      this.euler.set(0, (idx * 0.37) % 0.6, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.base + 0.3, z); this.mat.compose(this.pos, this.quat, this.scl);
      this.crates.setMatrixAt(idx, this.mat);
      this.tmp.setHex(cols[idx % cols.length]); this.crates.setColorAt(idx, this.tmp);
      idx++;
    }
    this.crates.count = idx;
    this.crates.instanceMatrix.needsUpdate = true;
    if (this.crates.instanceColor) this.crates.instanceColor.needsUpdate = true;
    this.group.add(this.crates);
  }

  private loopPoint(x0: number, z0: number, x1: number, z1: number, d: number, yaw: boolean) {
    const w = x1 - x0, h = z1 - z0, per = 2 * (w + h);
    d = ((d % per) + per) % per;
    if (d < w) return { x: x0 + d, z: z0, yaw: Math.PI / 2 };
    if (d < w + h) return { x: x1, z: z0 + (d - w), yaw: 0 };
    if (d < 2 * w + h) return { x: x1 - (d - w - h), z: z1, yaw: -Math.PI / 2 };
    return { x: x0, z: z1 - (d - 2 * w - h), yaw: Math.PI };
  }

  private updateLorries(dt: number) {
    const show = this.openNow;
    for (let i = 0; i < 12; i++) {
      this.lorryD[i] += dt * 7; // 90 s loop around the 60 x 40 yard
      const p = this.loopPoint(CX - 26, CZ - 14, CX + 26, CZ + 14, this.lorryD[i], true);
      this.euler.set(0, p.yaw, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(p.x, this.base, p.z);
      this.scl.set(show ? 1 : 0.001, show ? 1 : 0.001, show ? 1 : 0.001);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.lorries.setMatrixAt(i, this.mat);
    }
    this.lorries.instanceMatrix.needsUpdate = true;
  }

  private updatePorters(dt: number, t: number) {
    const h = this.game.gfx.timeOfDay;
    for (let i = 0; i < 40; i++) {
      this.porterD[i] += dt * (1.6 + (i % 5) * 0.15);
      let p: { x: number; z: number; yaw: number };
      if (h < 9) p = this.loopPoint(CX - 24, CZ - 12, CX + 24, CZ + 12, this.porterD[i], true); // lorry crews
      else if (h < 12) { const s = this.stalls[i % this.stalls.length]; p = this.loopPoint(s.x - 4, s.z - 3, s.x + 4, s.z + 3, this.porterD[i] * 0.6, true); }
      else p = { x: CX, z: CZ, yaw: 0 }; // shuttered
      const bob = h < 12 ? Math.abs(Math.sin(t * 6 + i * 1.3)) * 0.06 : 0;
      this.euler.set(0, p.yaw, Math.sin(t * 4 + i) * 0.06, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(p.x, this.base + bob, p.z);
      const sc = h < 12 ? 1 : 0.001;
      this.scl.set(sc, sc, sc);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.porters.setMatrixAt(i, this.mat);
    }
    this.porters.instanceMatrix.needsUpdate = true;
  }

  private startShift() {
    const pool = [...this.stalls].sort(() => Math.random() - 0.5);
    this.targets = pool.slice(0, 6);
    this.targetIdx = 0; this.hold = 0; this.shiftLeft = SHIFT_TIME;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'PORTER SHIFT', small: `Carry 6 crates in order — first: ${this.targets[0].kind} stall. Hold E for 2 s at each` });
  }

  private endShift(ok: boolean) {
    if (ok) {
      const pay = 150 + Math.round(150 * Math.max(0, this.shiftLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: pay, reason: 'Produce porter shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 6 crates delivered — paid ${pay} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: `${this.targetIdx} of 6 crates delivered — no pay` });
    }
    this.shiftLeft = 0; this.hold = 0; this.closePanel();
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    this.hudT -= dt;
    const target = this.targets[this.targetIdx];
    const p = this.game.player.position;
    const d = Math.hypot(p.x - target.x, p.z - target.z);
    const speed = this.game.player.velocity ? Math.hypot(this.game.player.velocity.x, this.game.player.velocity.z) : 0;
    if (d < 2.6 && speed > 5 && this.hold > 0.2) {
      this.hold = 0;
      this.game.bus.emit('toast', { big: 'CRATE DROPPED', small: 'Too fast — the crate is back in the stack, hold E steady' });
    }
    if (d < 2.6 && this.game.input.down('KeyE') && speed < 4.5) {
      this.hold += dt;
      if (this.hold >= 2) {
        this.hold = 0; this.targetIdx++;
        this.game.bus.emit('toast', { big: `${this.targetIdx}/6 DELIVERED`, small: this.targetIdx >= 6 ? 'All crates in!' : `Next: ${this.targets[this.targetIdx].kind} stall` });
        if (this.targetIdx >= this.targets.length) { this.endShift(true); return; }
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    if (this.hudT <= 0) {
      this.hudT = 0.15;
      this.setBody('PORTER SHIFT', `${this.targetIdx}/6 — ${target.kind} stall at ${Math.round(d)} m · hold E ${this.hold.toFixed(1)}/2 s · ${Math.max(0, Math.ceil(this.shiftLeft))} s left`, this.hold / 2);
    }
    if (this.shiftLeft <= 0) this.endShift(false);
  }

  private nearestStall(): Stall | null {
    const p = this.game.player.position;
    let best: Stall | null = null, bd = 3.2;
    for (const s of this.stalls) { const d = Math.hypot(p.x - s.x, p.z - s.z); if (d < bd) { bd = d; best = s; } }
    return best;
  }

  private startHaggle(s: Stall) {
    this.haggle = { stall: s, round: 1, offer: Math.max(10, s.ask - 12), rejects: 0, hold: 0 };
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'HAGGLING', small: `${s.kind} crate asks ${s.ask} dollars — A/D set your offer, hold E to make it` });
  }

  private updateHaggle(dt: number) {
    const hg = this.haggle!;
    if (this.game.input.pressed('KeyA')) hg.offer = Math.max(5, hg.offer - 2);
    if (this.game.input.pressed('KeyD')) hg.offer = Math.min(hg.stall.ask, hg.offer + 2);
    if (this.game.input.down('KeyE')) {
      hg.hold += dt;
      if (hg.hold >= 1) {
        hg.hold = 0;
        if (hg.offer >= Math.ceil(hg.stall.ask * 0.72)) {
          const value = 15 + Math.floor(Math.random() * 26);
          if (this.game.player.cash >= hg.offer) {
            this.game.bus.emit('cash', { amount: -hg.offer, reason: `Produce crate (${hg.stall.kind})` });
            this.game.bus.emit('toast', { big: 'CRATE SOLD', small: `${hg.stall.kind} crate for ${hg.offer} dollars — resale value ${value} dollars` });
          } else this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `You need ${hg.offer} dollars` });
          this.haggle = null; this.closePanel();
        } else {
          hg.rejects++; hg.round++;
          hg.offer = Math.max(5, hg.offer - 3);
          this.game.bus.emit('toast', { big: 'REJECTED', small: hg.rejects >= 3 ? 'The vendor walks away' : `Too low — round ${hg.round} of 3, try ${hg.offer} dollars` });
          if (hg.rejects >= 3) { this.haggle = null; this.closePanel(); }
        }
        return;
      }
    } else hg.hold = 0;
    this.setBody('HAGGLING', `${hg.stall.kind} crate — asks ${hg.stall.ask} · your offer ${hg.offer} · A/D adjust · hold E to offer · round ${hg.round}/3`, hg.hold);
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const h = g.gfx.timeOfDay;
    if (h < this.lastHour) this.ticketUsed = false;
    this.lastHour = h;
    this.openNow = h >= 4 && h < 13;
    const near = Math.hypot(p.x - CX, p.z - CZ) < 600;
    if (this.visible !== near) { this.visible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'DAWN PRODUCE TERMINAL', small: 'Porter shifts at the shed desk — haggle at the stalls' });
    }
    if (!near && this.shiftLeft <= 0 && !this.haggle) return;
    g.frameBlips.push({ x: DESK.x, z: DESK.z, color: '#ffb400', size: 1.3 });
    this.lamp.intensity = this.openNow ? 55 : 0;
    if (this.shiftLeft > 0) { this.updateShift(dt); this.setHint(''); if (near) { this.updateLorries(dt); this.updatePorters(dt, g.time); } return; }
    if (this.haggle) {
      if (Math.hypot(p.x - this.haggle.stall.x, p.z - this.haggle.stall.z) > 5) { this.haggle = null; this.closePanel(); }
      else this.updateHaggle(dt);
      return;
    }
    if (near) { this.updateLorries(dt); this.updatePorters(dt, g.time); }
    if (!near || g.player.vehicle || g.dead || !this.openNow) { this.setHint(''); return; }
    const dDesk = Math.hypot(p.x - DESK.x, p.z - DESK.z);
    const dBridge = Math.hypot(p.x - BRIDGE.x, p.z - BRIDGE.z);
    const stall = this.nearestStall();
    this.setHint(dDesk < 3 ? 'E — Porter shift (5 min): carry 6 crates for 150-300 dollars'
      : dBridge < 3.5 ? (this.ticketUsed ? 'Scale ticket used today' : 'E — Scale ticket · 5 dollars · +10 HP')
      : stall ? `E — Haggle: ${stall.kind} crate, asking ${stall.ask} dollars` : '');
    if (!g.input.pressed('KeyE')) return;
    if (dDesk < 3) this.startShift();
    else if (dBridge < 3.5 && this.ticketUsed) g.bus.emit('toast', { big: 'SCALE TICKET', small: 'Already weighed in today' });
    else if (dBridge < 3.5 && g.player.cash >= 5) {
      g.bus.emit('cash', { amount: -5, reason: 'Produce scale ticket' });
      g.player.health = Math.min(100, g.player.health + 10);
      this.ticketUsed = true;
      g.bus.emit('toast', { big: 'WEIGHED IN', small: '+10 health — scale ticket' });
    }
    else if (stall) this.startHaggle(stall);
  }
}
