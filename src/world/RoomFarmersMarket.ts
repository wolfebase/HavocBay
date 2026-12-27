/**
 * S80 — The Saturday Rows farmers market: a 24 x 14 m walk-in market hall at block centre
 * (-123, 369) on Sunset Shore, south door at (-123, 377) facing +z. Built on the Room /
 * INTERIORS pattern (id 'farmersmarket'), so InteriorLife opens the door and portal-culls the
 * room. Inside: 12 stalls in 4 kinds (fruit, flowers, honey, herbs) with hanging produce,
 * 4 vendors and 10 shoppers, a central tasting table and a flower-arranging bench.
 * DO: E at a stall haggles in 3 rounds (offer 5-20 dollars under asking, price moves up to
 * 30% per round, 3 rejections and the vendor walks away) for produce worth 15-40 dollars;
 * E at the bench starts a 5 min arranging shift (6 bouquets in order, hold E 2 s each,
 * wilted flowers first pay a bonus) for 120-250 dollars; E at the tasting table buys a
 * 5 dollar honey tasting for +10 HP. Open 07:00-14:00 daily. Produce is one InstancedMesh.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = 369;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x5e4426, CREAM = 0xf2e6c8, STONE = 0x9aa0a4;
const KIND_COL: Record<string, number> = { fruit: 0xe86a3a, flowers: 0xff6ab8, honey: 0xf2b81e, herbs: 0x4aa84e };
const KIND_COLS: Record<string, number[]> = {
  fruit: [0xe86a3a, 0xf2d23a, 0xc83a4a, 0x8ad23a],
  flowers: [0xff6ab8, 0xffd23f, 0xb45ae8, 0xffffff],
  honey: [0xf2b81e, 0xd98e12, 0xffe08a, 0xb87808],
  herbs: [0x4aa84e, 0x2e8a3a, 0x6ab86a, 0x3a6a2a],
};
const KINDS = ['fruit', 'flowers', 'honey', 'herbs'];

interface Stall { x: number; z: number; fx: number; fz: number; kind: string; label: string; }
interface Person { model: CharacterModel; phase: number; kind: 'vendor' | 'shopper'; s: number; }
interface Bouquet { x: number; z: number; wilted: boolean; done: boolean; }

export class RoomFarmersMarket implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBtns: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pBar: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private doorRing!: InstHandle;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private stalls: Stall[] = [];
  private markers: THREE.Mesh[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private bouquets: Bouquet[] = [];
  private benchPos = { x: CX - 5, z: CZ };
  private tastePos = { x: CX + 4.5, z: CZ };
  private mode: 'none' | 'haggle' | 'shift' = 'none';
  private hAsk = 0; private hRound = 0; private hStall = 0;
  private shiftLeft = 0; private shiftNext = 0; private holdT = 0;
  private tasteCdUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).farmersmarket = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe8a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;max-height:82vh;overflow:auto;background:rgba(38,26,8,.96);border:1px solid #f2b81e;border-radius:10px;padding:16px 18px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(242,184,30,.3)';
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
    // progress bar used while the arranging shift is running
    const bar = document.createElement('div');
    this.pBar = bar;
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1e0c;border:1px solid #f2b81e;border-radius:7px;overflow:hidden;display:none';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#4aa84e,#ffd76a)';
    bar.appendChild(this.pFill);
    this.panel.appendChild(bar);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, stalls: this.stalls.length,
      haggling: this.mode === 'haggle', shift: this.mode === 'shift' ? this.shiftNext : 0,
      shoppers: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 14; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'farmersmarket-root'; this.game.gfx.scene.add(root);
    const r = new Room('FarmersMarket', this.game.world, root, 0xffe2a8);
    this.room = r;
    const k = r.kit;
    // woven-mat floor checker
    for (let i = 0; i < 40; i++) for (let j = 0; j < 23; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? 0xc8b888 : 0xb8a078, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 14, 0.02, 5, 0xd8c89a, 0, 0, 4); // central aisle
    // north wall (solid, with window bands) + side walls
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0xd8cbb0);
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xc8b890);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    // south wall: door gap at u=0, glass panels either side
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.75), FY, this.Z(HD), 6.5, 1.0, 0.15, 0xd8cbb0);
      k.box(this.X(s * 6.75), FY + 2.6, this.Z(HD), 6.5, H - 2.6, 0.15, 0xd8cbb0);
      k.box(this.X(s * 6.75), FY + 1.0, this.Z(HD + 0.05), 6.5, 0.05, 0.05, 0xf2b81e, 0, 1.2);
      r.window(this.X(s * 6.75), FY + 1.8, this.Z(HD), 0, 1, 3.2);
      pane(r.ext, this.X(s * 6.75), FY + 1.0, this.Z(HD), 6.5, 1.6, 0.03, 'farmersmarket-glass');
      r.impostor(glowPanel(this.X(s * 6.75), FY + 1.0, this.Z(HD + 0.25), 6.5, 1.6, 0.02, 0xffd9a0, 'farmersmarket-impostor'));
      r.solid(this.X(s * 6.75), FY, this.Z(HD), 3.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(HD), 2.2, H - 2.6, 0.15, 0xd8cbb0);
    r.solid(CX, FY + 2.6, this.Z(HD), 1.1, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4ecd8, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-9, 0], [9, 0], [0, -2.5], [0, 2.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x4a3520, 3.4);
    // ---- 12 stalls: 3 north, 3 south, 3 per side wall; kinds cycle ----
    const defs: [number, number, number][] = [
      [-9, -5.6, 1], [0, -5.6, 1], [9, -5.6, 1],
      [-9, 5.6, -1], [0, 5.6, -1], [9, 5.6, -1],
      [-10.8, -3, 1], [-10.8, 0, 1], [-10.8, 3, 1],
      [10.8, -3, -1], [10.8, 0, -1], [10.8, 3, -1],
    ];
    const produce: { x: number; y: number; z: number; kind: string }[] = [];
    defs.forEach(([u, v, face], idx) => {
      const kind = KINDS[idx % 4];
      const x = this.X(u), z = this.Z(v);
      // front point: 1.6 m into the room from the stall
      const fx = Math.abs(u) > 9.5 ? x + face * 1.6 : x;
      const fz = Math.abs(v) > 4.5 ? z + face * 1.6 : z;
      this.stalls.push({ x, z, fx, fz, kind, label: kind.toUpperCase() });
      const alongX = Math.abs(v) > 4.5 || Math.abs(u) <= 9.5;
      const w = alongX ? 3.4 : 1.0, d = alongX ? 1.0 : 3.4;
      k.box(x, FY, z, w, 0.95, d, WOOD);
      k.box(x, FY + 0.95, z, alongX ? w + 0.1 : w + 0.1, 0.08, alongX ? d + 0.1 : d + 0.1, KIND_COL[kind], 0, 0.4);
      // hanging produce on a rail over the counter
      k.box(x, FY + 2.35, z, alongX ? 3.2 : 0.05, 0.05, alongX ? 0.05 : 3.2, 0x222222);
      for (let d2 = 0; d2 < 4; d2++) {
        const hx = alongX ? x - 1.2 + d2 * 0.8 : x;
        const hz = alongX ? z : z - 1.2 + d2 * 0.8;
        k.box(hx, FY + 2.1, hz, 0.05, 0.26, 0.05, 0x222222);
        k.lump(hx, FY + 1.85, hz, 0.16, 0.18, 0.14, KIND_COLS[kind][d2 % 4], 0, 0.3);
      }
      k.box(alongX ? fx : x, FY + 1.15, alongX ? z : fz, alongX ? 2.2 : 0.08, 0.5, alongX ? 0.08 : 2.2, CREAM, 0, 0.3); // label board
      r.solid(x, FY, z, w / 2, 0.48, d / 2);
      r.look(fx, FY, fz, Math.atan2(fx - x, fz - z));
      for (let d2 = 0; d2 < 8; d2++) {
        const px = alongX ? x - 1.3 + d2 * 0.37 : x + (d2 % 2 ? 0.22 : -0.22);
        const pz = alongX ? z + (d2 % 2 ? 0.22 : -0.22) : z - 1.3 + d2 * 0.37;
        produce.push({ x: px, y: FY + 1.12, z: pz, kind });
      }
    });
    // ---- central tasting table ----
    k.box(this.tastePos.x, FY, this.tastePos.z, 4.0, 0.85, 1.2, WOOD);
    k.box(this.tastePos.x, FY + 0.85, this.tastePos.z, 4.2, 0.06, 1.4, CREAM, 0, 0.5);
    for (let i = 0; i < 4; i++) k.lump(this.tastePos.x - 1.4 + i * 0.9, FY + 0.95, this.tastePos.z, 0.14, 0.12, 0.14, KIND_COLS.honey[i % 4], 0, 0.6);
    k.lump(this.tastePos.x + 1.5, FY + 0.95, this.tastePos.z, 0.13, 0.12, 0.13, 0xffd23f, 0, 0.8); // honey pot glow
    r.solid(this.tastePos.x, FY, this.tastePos.z, 2.0, 0.43, 0.6);
    r.look(this.tastePos.x, FY, this.tastePos.z - 1.4, Math.PI);
    // ---- flower-arranging bench (west-centre) ----
    k.box(this.benchPos.x, FY, this.benchPos.z, 3.6, 0.85, 0.9, WOOD_D);
    k.box(this.benchPos.x, FY + 0.85, this.benchPos.z, 3.8, 0.06, 1.1, WOOD, 0, 0.3);
    for (let i = 0; i < 5; i++) {
      k.prism(this.benchPos.x - 1.5 + i * 0.75, FY + 0.91, this.benchPos.z, 0.11, 0.22, 0xe8e0cc, 6);
      k.lump(this.benchPos.x - 1.5 + i * 0.75, FY + 1.13, this.benchPos.z, 0.14, 0.14, 0.12, KIND_COLS.flowers[i % 4], 0, 0.4);
    }
    r.solid(this.benchPos.x, FY, this.benchPos.z, 1.8, 0.43, 0.45);
    r.look(this.benchPos.x, FY, this.benchPos.z + 1.4, 0);
    // ---- produce: one InstancedMesh for every stall ----
    const geo = new THREE.SphereGeometry(0.16, 9, 7).scale(1, 0.85, 1);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.55 }), produce.length);
    mesh.name = 'farmersmarket-produce';
    produce.forEach((p, i) => {
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(0, i * 0.7, 0);
      this.dummy.scale.setScalar(0.9 + ((i * 37) % 10) * 0.03);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(KIND_COLS[p.kind][i % 4]));
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    // ---- arranging-shift bouquet targets around the bench ----
    this.markerMat = mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.6, roughness: 0.4 });
    const bSpots: [number, number][] = [[-8.2, -2.2], [-8.2, 2.2], [-1.8, -2.2], [-1.8, 2.2], [-5, -3.4], [-5, 3.4]];
    bSpots.forEach(([u, v], i) => {
      const x = this.X(u), z = this.Z(v);
      this.bouquets.push({ x, z, wilted: i < 3, done: false });
      k.prism(x, FY + 0.2, z, 0.13, 0.4, 0xe8e0cc, 6);
      k.lump(x, FY + 0.48, z, 0.18, 0.16, 0.15, this.bouquets[i].wilted ? 0x9aa84a : KIND_COLS.flowers[i % 4], 0, 0.3);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.55, 0.1), this.markerMat);
      m.position.set(x, FY + 0.85, z); m.name = `farmersmarket-bouquet-${i}`;
      r.group.add(m); this.markers.push(m);
    });
    // crates + baskets along the walls
    for (const [u, v] of [[-10.5, -5.2], [10.5, -5.2], [-10.5, 5.2], [10.5, 5.2]] as [number, number][]) {
      const x = this.X(u), z = this.Z(v);
      for (let s = 0; s < 2; s++) {
        k.box(x, FY + s * 0.4, z, 0.9, 0.38, 0.9, s % 2 ? WOOD : WOOD_D, s * 0.1);
        for (let d2 = 0; d2 < 3; d2++) k.lump(x - 0.25 + d2 * 0.25, FY + s * 0.4 + 0.4, z, 0.1, 0.08, 0.1, KIND_COLS.fruit[d2 % 4], 0, 0.4);
      }
      r.solid(x, FY, z, 0.45, 0.4, 0.45);
    }
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), WOOD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.stalls[0].x, y: FY, z: this.stalls[0].z - 0.8, yaw: 0 }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-FarmersMarket@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + painted sign on the south face
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, 0xf2b81e); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, 0xf2b81e); }
    roomShell(r, ex, 0xd8cbb0, false, 3);
    ex.flush(r.ext, 'farmersmarket-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(1024, 128, (g) => {
      g.fillStyle = '#5e4426'; g.fillRect(0, 0, 1024, 128);
      g.strokeStyle = '#ffd76a'; g.lineWidth = 5; g.strokeRect(10, 10, 1004, 108);
      g.font = 'bold 58px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillStyle = '#ffd76a'; g.fillText('MARKET', 512, 66);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(HD) + 0.12); sign.name = 'farmersmarket-sign';
    r.ext.add(sign);
    // At rest the only front is this sign plus one 2.5 m ring at the south door (-123, 377);
    // stalls, vendors and shoppers stay inside the portal-culled hall.
    this.doorRing = inst.add('ring', { x: CX, y: 0.06, z: 377, scale: 2.5, color: 0xf2b81e, owner: r.ext });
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
    // 4 vendors behind stalls 0, 3, 6, 9 (offset 0.8 m back from the counter)
    const back = [[-9, -6.4, 0], [-9, 4.8, Math.PI], [-11.3, -3, Math.PI / 2], [11.3, -3, -Math.PI / 2]];
    back.forEach(([u, v, yaw], i) => this.person(i % 2 === 1, this.X(u), this.Z(v), yaw, 'idle', 'vendor'));
    for (let i = 0; i < 10; i++) this.person(i % 2 === 1, 0, 0, 0, 'walk', 'shopper');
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
        // shoppers drift a loose rectangle between the stall rows
        p.s += dt * 0.6;
        const x = Math.sin(p.s * 0.31 + p.phase) * 4.2;
        const z = Math.cos(p.s * 0.23 + p.phase * 1.7) * 3.4;
        p.model.object.position.set(this.X(x), FY, this.Z(z));
        p.model.object.rotation.y = Math.sin(p.s * 0.31 + p.phase) > 0 ? Math.PI / 2 : -Math.PI / 2;
      }
    }
    for (let i = 0; i < this.markers.length; i++) {
      const b = this.bouquets[i], m = this.markers[i];
      m.visible = this.mode === 'shift';
      if (this.mode === 'shift' && i === this.shiftNext && !b.done) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2);
      else m.scale.setScalar(1);
    }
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
    this.hAsk = Math.round((35 + Math.random() * 25) / 5) * 5;
    this.renderHaggle(`Round 1 of 3 — asking ${this.hAsk} dollars for fresh ${this.stalls[si].kind}. Offer 5-20 under asking.`);
  }
  private renderHaggle(body: string) {
    this.showPanel(`${this.stalls[this.hStall].label} STALL — HAGGLE`, body);
    for (const d of [20, 15, 10, 5]) this.btn(`Offer ${this.hAsk - d}`, () => this.haggleOffer(d));
  }
  private haggleOffer(d: number) {
    this.hRound++;
    const offer = this.hAsk - d;
    if (offer >= Math.round(this.hAsk * 0.85)) {
      if (this.game.player.cash < offer) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `That offer needs ${offer} dollars` }); this.closePanel(); return; }
      this.game.bus.emit('cash', { amount: -offer, reason: 'farmers market produce' });
      this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 5);
      this.game.bus.emit('toast', { big: 'FRESH PRODUCE', small: `-${offer} dollars for ${this.stalls[this.hStall].kind} — +5 HP` });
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
    this.mode = 'shift'; this.shiftLeft = 300; this.shiftNext = 0; this.holdT = 0;
    for (const b of this.bouquets) b.done = false;
    this.pTitle.textContent = 'ARRANGING SHIFT';
    this.pBar.style.display = 'block';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'Arrange the 6 marked bouquets in order — wilted ones first' });
  }
  private endShift(pay: boolean) {
    const done = this.shiftNext;
    this.mode = 'none'; this.holdT = 0; this.pBar.style.display = 'none'; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const wilted = this.bouquets.slice(0, done).filter((b) => b.wilted).length;
      const amount = Math.min(250, 120 + 12 * done + 10 * wilted);
      this.game.bus.emit('cash', { amount, reason: 'bouquet arranging shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${done}/6 bouquets arranged: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No bouquets arranged — no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The flower vendor shakes her head' });
  }
  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    const b = this.bouquets[this.shiftNext];
    if (!b) { this.endShift(true); return; }
    const near = this.dist(b.x, b.z) < 2.2;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      const label = `ARRANGING ${this.shiftNext + 1}/6${b.wilted ? ' — WILTED (bonus)' : ''} — HOLD E ${(this.holdT / 2 * 100).toFixed(0)}% — ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      if (this.holdT >= 2) {
        b.done = true; this.holdT = 0; this.shiftNext++;
        this.pFill.style.width = '0%';
        if (this.shiftNext >= this.bouquets.length) this.endShift(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      const label = `NEXT BOUQUET ${this.shiftNext + 1}/6${b.wilted ? ' (wilted)' : ''} — go to the pulsing marker — ${Math.ceil(this.shiftLeft)} s left`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#f2b81e' });
    this.signMat.emissiveIntensity = 0.9 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode === 'shift') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyE') && this.dist(this.benchPos.x, this.benchPos.z) < 2.2) { this.endShift(false); return; }
      this.updateShift(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.mode !== 'none') return;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'SATURDAY ROWS — SHUTTERS DOWN (07:00-14:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearStall = -1;
    for (let i = 0; i < this.stalls.length; i++) if (this.dist(this.stalls[i].fx, this.stalls[i].fz) < 2.4) { nearStall = i; break; }
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z + 1.4) < 2.6;
    const nearTaste = this.dist(this.tastePos.x, this.tastePos.z - 1.4) < 2.6;
    this.hint.textContent = nearStall >= 0 ? `E — Haggle at the ${this.stalls[nearStall].kind} stall` : nearBench ? 'E — Start the bouquet arranging shift (5 min)' : nearTaste ? 'E — Honey tasting · 5 dollars · +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearStall >= 0) this.openHaggle(nearStall);
    else if (nearBench) this.startShift();
    else if (nearTaste) {
      if (this.game.time < this.tasteCdUntil) this.game.bus.emit('toast', { big: 'HONEY TASTING', small: 'Come back in a moment' });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'HONEY TASTING', small: 'A tasting is 5 dollars' });
      else {
        this.game.bus.emit('cash', { amount: -5, reason: 'honey tasting' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.tasteCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'HONEY TASTING', small: 'Wildflower honey — +10 HP' });
      }
    }
  }
}
