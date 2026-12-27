/**
 * S368 — The Havoc Bay Market Hall: 26 x 16 m walk-in indoor market at (28, 470), north door at (28, 462) facing -z. Room / INTERIORS
 * pattern (id 'markethall'), so InteriorLife opens the door and portal-culls
 * the room. 12 stalls in 4 kinds (produce, flowers, fish, crafts) with goods
 * in one InstancedMesh, 8 vendors, 12 shoppers, central benches, a tasting
 * table, a scales desk and a flower-arranging bench. DO: E at a stall haggles
 * in 3 rounds for goods worth 15-50 dollars; E at the scales desk runs a
 * 5-minute stall-keeper shift (8 goods in order, A/D picks light / medium /
 * heavy, hold E 2 s, wrong grade resets the item) for 120-250 dollars; E at
 * the tasting table buys a 5 dollar sample for +10 HP. Open 07:00-20:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 28, CZ = 470;
const W = 26, D = 16, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x5e4426, CREAM = 0xf2e6c8, TILE = 0xb8c2c8;
const KINDS = ['produce', 'flowers', 'fish', 'crafts'] as const;
const KIND_COL: Record<string, number> = { produce: 0x4aa84e, flowers: 0xff6ab8, fish: 0x5ab8d8, crafts: 0xe8a83a };
const KIND_COLS: Record<string, number[]> = {
  produce: [0xe86a3a, 0xf2d23a, 0x8ad23a, 0xc83a4a],
  flowers: [0xff6ab8, 0xffd23f, 0xb45ae8, 0xffffff],
  fish: [0x5ab8d8, 0xb8d8e8, 0x3a7ab8, 0xd8e8e8],
  crafts: [0xe8a83a, 0x9a6a3a, 0xc8b88a, 0x6a8ab8],
};
const GRADES = ['light', 'medium', 'heavy'] as const;

interface Stall { x: number; z: number; fx: number; fz: number; kind: string; }
interface Person { model: CharacterModel; phase: number; kind: 'vendor' | 'shopper'; s: number; }

export class RoomMarketHall implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private stalls: Stall[] = [];
  private marker!: THREE.Mesh;
  private crates: { x: number; z: number; grade: number }[] = [];
  private scalesPos = { x: CX + 7, z: CZ };
  private tastePos = { x: CX, z: CZ + 2.5 };
  private mode: 'none' | 'haggle' | 'shift' = 'none';
  private hAsk = 0; private hRound = 0; private hStall = 0;
  private shiftLeft = 0; private shiftNext = 0; private holdT = 0; private grade = 1;
  private tasteCdUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).marketHall = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe8a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(30,34,24,.96);border:1px solid #f2b81e;border-radius:10px;padding:16px 18px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(242,184,30,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.pBtns = document.createElement('div');
    this.pBtns.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:12px';
    const close = document.createElement('button');
    close.textContent = 'CLOSE';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5e4426;color:#fff3d0;border:1px solid #f2b81e;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => this.closePanel());
    this.panel.append(this.pTitle, this.pBody, this.pBtns, close);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1e0c;border:1px solid #f2b81e;border-radius:7px;overflow:hidden;display:none';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#4aa84e,#ffd76a)';
    this.pBar.appendChild(this.pFill);
    this.panel.appendChild(this.pBar);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, stalls: this.stalls.length,
      shoppers: this.people.filter((p) => p.kind === 'shopper').length,
      haggling: this.mode === 'haggle', shift: this.mode === 'shift' ? this.shiftNext : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'markethall-root'; this.game.gfx.scene.add(root);
    const r = new Room('MarketHall', this.game.world, root, 0xffe2a8);
    this.room = r;
    const k = r.kit;
    // checkerboard paver floor
    for (let i = 0; i < 43; i++) for (let j = 0; j < 26; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0xc8c0a8 : 0xb0a888, 0, 0, 4);
    // south + side walls (solid), north wall with door gap at u=0
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xd8cbb0);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xc8b890);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 7.1), FY, this.Z(-HD), 6.9, 1.0, 0.15, 0xd8cbb0);
      k.box(this.X(s * 7.1), FY + 2.6, this.Z(-HD), 6.9, H - 2.6, 0.15, 0xd8cbb0);
      k.box(this.X(s * 7.1), FY + 1.0, this.Z(-HD - 0.05), 6.9, 0.05, 0.05, 0xf2b81e, 0, 1.2);
      r.window(this.X(s * 7.1), FY + 1.8, this.Z(-HD), 0, -1, 3.4);
      pane(r.ext, this.X(s * 7.1), FY + 1.0, this.Z(-HD), 6.9, 1.6, 0.03, 'markethall-glass');
      r.impostor(glowPanel(this.X(s * 7.1), FY + 1.0, this.Z(-HD - 0.25), 6.9, 1.6, 0.02, 0xffd9a0, 'markethall-impostor'));
      r.solid(this.X(s * 7.1), FY, this.Z(-HD), 3.45, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, 0xd8cbb0);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4ecd8, true);
    for (const u of [-10, -5, 0, 5, 10]) for (const v of [-5, 5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-10, 0], [10, 0], [0, -3.5], [0, 3.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x4a3520, 3.6);
    // ---- 12 stalls: 3 north, 3 south, 3 per side; kinds cycle ----
    const defs: [number, number, number][] = [
      [-9, -6.2, 1], [0, -6.2, 1], [9, -6.2, 1],
      [-9, 6.2, -1], [0, 6.2, -1], [9, 6.2, -1],
      [-11.6, -3.2, 1], [-11.6, 0, 1], [-11.6, 3.2, 1],
      [11.6, -3.2, -1], [11.6, 0, -1], [11.6, 3.2, -1],
    ];
    const goods: { x: number; y: number; z: number; kind: string }[] = [];
    defs.forEach(([u, v, face], idx) => {
      const kind = KINDS[idx % 4];
      const x = this.X(u), z = this.Z(v);
      const fx = Math.abs(u) > 10 ? x + face * 1.6 : x;
      const fz = Math.abs(v) > 5 ? z + face * 1.6 : z;
      this.stalls.push({ x, z, fx, fz, kind });
      const alongX = Math.abs(v) > 5 || Math.abs(u) <= 10;
      const w = alongX ? 3.4 : 1.0, d = alongX ? 1.0 : 3.4;
      k.box(x, FY, z, w, 0.95, d, WOOD);
      k.box(x, FY + 0.95, z, w + 0.1, 0.08, d + 0.1, KIND_COL[kind], 0, 0.5);
      k.box(x, FY + 2.35, z, alongX ? 3.2 : 0.05, 0.05, alongX ? 0.05 : 3.2, 0x222222);
      for (let d2 = 0; d2 < 4; d2++) {
        const hx = alongX ? x - 1.2 + d2 * 0.8 : x;
        const hz = alongX ? z : z - 1.2 + d2 * 0.8;
        k.box(hx, FY + 2.1, hz, 0.05, 0.26, 0.05, 0x222222);
        k.lump(hx, FY + 1.85, hz, 0.16, 0.18, 0.14, KIND_COLS[kind][d2 % 4], 0, 0.35);
      }
      k.box(alongX ? fx : x, FY + 1.15, alongX ? z : fz, alongX ? 2.2 : 0.08, 0.5, alongX ? 0.08 : 2.2, CREAM, 0, 0.3);
      r.solid(x, FY, z, w / 2, 0.48, d / 2);
      r.look(fx, FY, fz, Math.atan2(fx - x, fz - z));
      for (let d2 = 0; d2 < 8; d2++) {
        const px = alongX ? x - 1.3 + d2 * 0.37 : x + (d2 % 2 ? 0.22 : -0.22);
        const pz = alongX ? z + (d2 % 2 ? 0.22 : -0.22) : z - 1.3 + d2 * 0.37;
        goods.push({ x: px, y: FY + 1.12, z: pz, kind });
      }
    });
    // ---- central benches, tasting table, scales desk, arranging bench ----
    for (const v of [-1.2, 1.2]) {
      k.box(CX, FY, this.Z(v), 3.4, 0.45, 0.55, WOOD_D);
      for (const s of [-1, 1]) k.box(this.X(s * 1.5), FY, this.Z(v), 0.1, 0.45, 0.5, WOOD);
    }
    k.box(this.tastePos.x, FY, this.tastePos.z, 4.2, 0.85, 1.2, WOOD);
    k.box(this.tastePos.x, FY + 0.85, this.tastePos.z, 4.4, 0.06, 1.4, CREAM, 0, 0.5);
    for (let i = 0; i < 5; i++) k.lump(this.tastePos.x - 1.6 + i * 0.8, FY + 0.95, this.tastePos.z, 0.14, 0.12, 0.14, KIND_COLS.produce[i % 4], 0, 0.6);
    k.lump(this.tastePos.x + 1.6, FY + 0.95, this.tastePos.z, 0.13, 0.12, 0.13, 0xf2b81e, 0, 0.8);
    r.solid(this.tastePos.x, FY, this.tastePos.z, 2.1, 0.43, 0.6);
    r.look(this.tastePos.x, FY, this.tastePos.z - 1.4, Math.PI);
    k.box(this.scalesPos.x, FY, this.scalesPos.z, 2.6, 0.9, 1.1, 0x6a7076);
    k.box(this.scalesPos.x, FY + 0.9, this.scalesPos.z, 2.8, 0.06, 1.3, 0xb8c2c8, 0, 0.4);
    k.prism(this.scalesPos.x, FY + 1.25, this.scalesPos.z, 0.3, 0.55, 0x9aa4ac, 8); // scales column
    k.lump(this.scalesPos.x, FY + 1.55, this.scalesPos.z, 0.22, 0.08, 0.22, 0xf2d23a, 0, 0.7);
    r.solid(this.scalesPos.x, FY, this.scalesPos.z, 1.3, 0.45, 0.55);
    r.look(this.scalesPos.x, FY, this.scalesPos.z - 1.5, Math.PI);
    const benchPos = { x: CX - 7, z: CZ };
    k.box(benchPos.x, FY, benchPos.z, 3.6, 0.85, 0.9, WOOD_D);
    k.box(benchPos.x, FY + 0.85, benchPos.z, 3.8, 0.06, 1.1, WOOD, 0, 0.3);
    for (let i = 0; i < 5; i++) {
      k.prism(benchPos.x - 1.5 + i * 0.75, FY + 0.91, benchPos.z, 0.11, 0.22, 0xe8e0cc, 6);
      k.lump(benchPos.x - 1.5 + i * 0.75, FY + 1.13, benchPos.z, 0.14, 0.14, 0.12, KIND_COLS.flowers[i % 4], 0, 0.4);
    }
    r.solid(benchPos.x, FY, benchPos.z, 1.8, 0.43, 0.45);
    // shift crates ringed around the scales desk
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const x = this.scalesPos.x + Math.cos(a) * 2.4, z = this.scalesPos.z + Math.sin(a) * 2.4;
      this.crates.push({ x, z, grade: (i * 7 + 1) % 3 });
      k.box(x, FY, z, 0.8, 0.4, 0.8, WOOD);
      k.lump(x, FY + 0.5, z, 0.14, 0.1, 0.14, KIND_COLS.produce[i % 4], 0, 0.3);
    }
    // goods: one InstancedMesh for every stall counter
    const geo = new THREE.BoxGeometry(0.28, 0.22, 0.28);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.55 }), goods.length);
    mesh.name = 'markethall-goods';
    goods.forEach((p, i) => {
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, i * 0.6, 0);
      this.dummy.scale.setScalar(0.9 + ((i * 37) % 10) * 0.03);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(KIND_COLS[p.kind][i % 4]));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    // single pulsing marker for the current shift crate
    this.marker = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.7, 0.12),
      mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.8, roughness: 0.4 }));
    this.marker.visible = false;
    this.marker.name = 'markethall-shift-marker';
    r.group.add(this.marker);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), WOOD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.stalls[0].x, y: FY, z: this.stalls[0].z + 0.8, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-MarketHall@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, 0xf2b81e); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, 0xf2b81e); }
    roomShell(r, ex, 0xd8c49a, false, 1);
    ex.flush(r.ext, 'markethall-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#3a2c14'; g.fillRect(0, 0, 1024, 128);
      g.strokeStyle = '#ffd76a'; g.lineWidth = 5; g.strokeRect(10, 10, 1004, 108);
      g.font = 'bold 52px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffd76a'; g.fillText('HAVOC BAY MARKET HALL', 512, 66);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.6), this.signMat);
    sign.position.set(CX, FY + H + 0.75, this.Z(-HD) - 0.12);
    sign.rotation.y = Math.PI;
    sign.name = 'markethall-sign';
    r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): Person {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    const p: Person = { model: m, phase: this.people.length * 1.37, kind, s: this.people.length * 4.2 };
    this.people.push(p);
    return p;
  }

  private buildPeople() {
    const back: [number, number, number][] = [
      [-9, -7.4, Math.PI], [0, -7.4, Math.PI], [9, -7.4, Math.PI],
      [-9, 7.4, 0], [9, 7.4, 0], [-12.8, -3.2, -Math.PI / 2], [-12.8, 3.2, -Math.PI / 2],
      [12.8, 0, Math.PI / 2],
    ];
    back.forEach(([u, v, yaw], i) => this.person(i % 2 === 1, this.X(u), this.Z(v), yaw, 'idle', 'vendor'));
    for (let i = 0; i < 12; i++) this.person(i % 2 === 1, 0, 0, 0, 'walk', 'shopper');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'vendor') {
        p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.003;
      } else {
        p.s += dt * 0.55;
        const x = Math.sin(p.s * 0.3 + p.phase) * 5.5;
        const z = Math.cos(p.s * 0.22 + p.phase * 1.6) * 3.2;
        p.model.object.position.set(this.X(x), FY, this.Z(z));
        p.model.object.rotation.y = Math.sin(p.s * 0.3 + p.phase) > 0 ? Math.PI / 2 : -Math.PI / 2;
      }
    }
    if (this.mode === 'shift' && this.crates[this.shiftNext]) {
      const c = this.crates[this.shiftNext];
      this.marker.visible = true;
      this.marker.position.set(c.x, FY + 0.75, c.z);
      this.marker.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2);
    } else this.marker.visible = false;
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBtns.innerHTML = '';
    this.panel.style.display = 'block';
  }
  private closePanel() {
    if (this.mode === 'shift') return;
    this.mode = 'none'; this.panel.style.display = 'none';
  }
  private btn(label: string, fn: () => void) {
    const b = document.createElement('button');
    b.textContent = label;
    b.style.cssText = 'padding:8px 18px;background:#5e4426;color:#fff3d0;border:1px solid #f2b81e;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    b.addEventListener('click', fn);
    this.pBtns.appendChild(b);
  }

  private openHaggle(si: number) {
    this.mode = 'haggle'; this.hStall = si; this.hRound = 0;
    this.hAsk = Math.round((30 + Math.random() * 30) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 — asking ${this.hAsk} dollars for ${this.stalls[si].kind}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${this.stalls[this.hStall].kind.toUpperCase()} STALL — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) this.btn(`Offer ${Math.max(15, this.hAsk - d)}`, () => this.haggleOffer(d));
  }
  private haggleOffer(d: number) {
    this.hRound++;
    const offer = Math.max(15, this.hAsk - d);
    if (offer >= Math.round(this.hAsk * 0.85)) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `That offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.game.bus.emit('cash', { amount: -offer, reason: 'market hall goods' });
      this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 5);
      this.game.bus.emit('toast', { big: 'GOODS SECURED', small: `-${offer} dollars for ${this.stalls[this.hStall].kind} — +5 HP` });
      this.closePanel();
      return;
    }
    if (this.hRound >= 3) {
      this.game.bus.emit('toast', { big: 'VENDOR WALKS AWAY', small: 'Three rejections — try another stall' });
      this.closePanel();
      return;
    }
    this.hAsk = Math.max(15, Math.round(this.hAsk * (1 - (0.10 + Math.random() * 0.20)) / 5) * 5);
    this.renderHaggle(`Rejected. Round ${this.hRound + 1} of 3 — the vendor counters at ${this.hAsk} dollars.`);
  }

  private startShift() {
    this.mode = 'shift'; this.shiftLeft = 300; this.shiftNext = 0; this.holdT = 0; this.grade = 1;
    this.pTitle.textContent = 'STALL-KEEPER SHIFT';
    this.pBar.style.display = 'block';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'Weigh 8 crates in order — A/D picks light, medium or heavy, hold E to weigh' });
  }
  private endShift(pay: boolean) {
    const done = this.shiftNext;
    this.mode = 'none'; this.holdT = 0; this.pBar.style.display = 'none'; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const amount = Math.min(250, 120 + 16 * done);
      this.game.bus.emit('cash', { amount, reason: 'market hall scales shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${done}/8 crates weighed: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No crates weighed — no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The scales desk goes quiet' });
  }
  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    if (this.game.input.pressed('KeyA')) this.grade = (this.grade + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.grade = (this.grade + 1) % 3;
    const c = this.crates[this.shiftNext];
    if (!c) { this.endShift(true); return; }
    const near = this.dist(c.x, c.z) < 2.4;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      const label = `WEIGHING ${this.shiftNext + 1}/8 — pick: ${GRADES[this.grade].toUpperCase()} (A/D) — HOLD E ${(this.holdT / 2 * 100).toFixed(0)}% — ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= 2) {
        if (this.grade === c.grade) {
          this.shiftNext++;
          this.game.bus.emit('toast', { big: 'CRATE WEIGHED', small: `${this.shiftNext}/8 — ${GRADES[c.grade]} spot on` });
        } else {
          this.game.bus.emit('toast', { big: 'WRONG GRADE', small: `That crate was ${GRADES[c.grade]} — pick again` });
        }
        this.holdT = 0;
        this.pFill.style.width = '0%';
        if (this.shiftNext >= this.crates.length) this.endShift(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      const label = `NEXT CRATE ${this.shiftNext + 1}/8 — go to the pulsing marker — A/D: ${GRADES[this.grade].toUpperCase()} — ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#f2b81e' });
    this.signMat.emissiveIntensity = 0.9 + this.game.gfx.night * 0.7;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode === 'shift') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyE') && this.dist(this.scalesPos.x, this.scalesPos.z) < 2.2 && this.holdT <= 0) { this.endShift(false); return; }
      this.updateShift(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.mode !== 'none') return;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'MARKET HALL — SHUTTERS DOWN (07:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearStall = -1;
    for (let i = 0; i < this.stalls.length; i++) if (this.dist(this.stalls[i].fx, this.stalls[i].fz) < 2.4) { nearStall = i; break; }
    const nearScales = this.dist(this.scalesPos.x, this.scalesPos.z - 1.5) < 2.6;
    const nearTaste = this.dist(this.tastePos.x, this.tastePos.z - 1.4) < 2.6;
    this.hint.textContent = nearStall >= 0 ? `E — Haggle at the ${this.stalls[nearStall].kind} stall` : nearScales ? 'E — Start the stall-keeper shift (5 min)' : nearTaste ? 'E — Tasting sample · 5 dollars · +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearStall >= 0) this.openHaggle(nearStall);
    else if (nearScales) this.startShift();
    else if (nearTaste) {
      if (this.game.time < this.tasteCdUntil) this.game.bus.emit('toast', { big: 'TASTING SAMPLE', small: 'Come back in a moment' });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'TASTING SAMPLE', small: 'A sample is 5 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -5, reason: 'market hall tasting' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.tasteCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'TASTING SAMPLE', small: 'Market fresh — +10 HP' });
      }
    }
  }
}
