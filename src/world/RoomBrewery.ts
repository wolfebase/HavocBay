/**
 * S92 — The Rust Docks Brewery: 24 x 14 m walk-in brewery and taproom at (-382, 470) (moved 2026-12-22, it stood inside another place), north door at (-382, 462) facing -z. Room / INTERIORS pattern
 * (id 'brewery'), so InteriorLife opens the door and portal-culls the room. Inside: 4 copper
 * fermentation tanks, a mash tun and brew kettle, 8 barrel racks (one InstancedMesh of
 * barrels), a taproom bar with 6 stools, a chalkboard menu, a bottling line and 2 brewers
 * plus 6 drinkers. DO: E at a tank for a 3-minute brew (A/D to pick mash / hop / yeast,
 * hold E 2 s per step, 3 correct choices ferment a batch worth 150-350 dollars); E at the
 * bar for an 8 dollar house pour (+20 HP, 30 s cooldown); E at the bottling line for a
 * 4-minute packing shift (8 bottles in order, hold E 1 s each, 120-250 dollars).
 * Open 10:00-23:00, warm lamps and a neon sign at night. Procedural only.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -382, CZ = 470;
const W = 24, D = 14, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const COPPER = 0xb87333, COPPER_D = 0x8a5426, STEEL = 0x9aa2aa, DARK = 0x2a2520, WOOD = 0x7a4e28, WOOD_D = 0x4e3018, BRICK = 0x6a4030, STONE = 0x8a857a, AMBER = 0xffb03a, GOLD = 0xffd76a, CREAM = 0xf0e6d0;
const INGREDIENTS = ['MASH', 'HOP', 'YEAST'];
const POUR_PRICE = 8, POUR_CD = 30;

interface Person { model: CharacterModel; phase: number; kind: 'brewer' | 'drinker'; }

export class RoomBrewery implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private barrels: THREE.InstancedMesh | null = null;
  private bottles: THREE.InstancedMesh | null = null;
  private tanks: { x: number; z: number }[] = [];
  private barPos = { x: CX - 1, z: CZ + 4.6 };
  private packPos = { x: CX + 7.8, z: CZ + 4.6 };
  private mode: 'brew' | 'pack' | null = null;
  private left = 0;
  private step = 0;
  private sel = 0;
  private hold = 0;
  private targets: number[] = [];
  private pourUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).brewery = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(24,16,8,.92);border:1px solid #ffb03a;border-radius:10px;padding:12px 16px;color:#ffe9c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,176,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffcf6a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#b87333,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1e0e;border:1px solid #ffb03a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      brewers: this.people.filter((p) => p.kind === 'brewer').length,
      batch: this.mode ? `${this.mode} ${this.step}/${this.mode === 'brew' ? 3 : 8}` : '',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private setBody(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }

  private build() {
    const root = new THREE.Group(); root.name = 'brewery-root'; this.game.gfx.scene.add(root);
    const r = new Room('Brewery', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // stone-tile floor
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? STONE : 0x7c776e, 0, 0, 4);
    k.box(this.X(-5), FY + 0.02, this.Z(-4), 11, 0.03, 6, 0x5a5248, 0, 0, 2); // brew pit slab
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, BRICK);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, BRICK); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall with door gap at u=0 and two display windows
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(-HD), 2.6, 1.05, 0.15, BRICK);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(-HD), 2.6, H - 2.5, 0.15, BRICK);
      pane(r.ext, this.X(s * 4.4), FY + 1.05, this.Z(-HD), 2.6, 1.45, 0.03, 'brewery-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.05, this.Z(-HD - 0.25), 2.6, 1.45, 0.02, 0xffc070, 'brewery-impostor'));
      k.box(this.X(s * 8.6), FY, this.Z(-HD), 4.8, H, 0.15, BRICK);
      r.solid(this.X(s * 8.6), FY, this.Z(-HD), 2.4, H / 2, 0.08);
      r.solid(this.X(s * 4.4), FY, this.Z(-HD), 1.3, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.4, H - 2.55, 0.15, BRICK);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.2, (H - 2.55) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8cdb8, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.6);
    for (const [u, v] of [[-7, 0], [-2, -3], [2, 3], [7, -2]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.6, COPPER_D, 3.6);
    // ---- 4 copper fermentation tanks (west-north) ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(-9.5 + i * 2.6), z = this.Z(-4.2);
      this.tanks.push({ x, z });
      k.prism(x, FY, z, 1.05, 2.6, COPPER, 14);
      k.prism(x, FY + 2.6, z, 1.12, 0.12, COPPER_D, 14);
      k.prism(x, FY + 2.72, z, 0.55, 0.3, STEEL, 10);
      k.box(x, FY + 1.9, z + 1.15, 0.5, 0.4, 0.1, DARK, 0, 1.6); // gauge plate
      k.lump(x, FY + 1.9, z + 1.2, 0.14, 0.14, 0.06, GOLD, 0, 1.8);
      k.box(x, FY + 0.9, z + 1.12, 0.16, 0.8, 0.06, STEEL);
      k.box(x - 1.2, FY + 2.9, z, 0.12, 0.7, 0.12, STEEL);
      r.solid(x, FY, z, 1.05, 1.3, 1.05);
      r.look(x, FY, z + 1.8, Math.PI);
    }
    // interconnecting pipe run above the tanks
    k.box(this.X(-6.1), FY + 3.1, this.Z(-4.2), 10.2, 0.18, 0.18, STEEL);
    k.box(this.X(-6.1), FY + 3.1, this.Z(-4.2), 0.18, 0.18, 3.2, STEEL);
    // ---- mash tun + brew kettle (centre-north) ----
    const tun = { x: this.X(3.2), z: this.Z(-4.4) }, ket = { x: this.X(6.4), z: this.Z(-4.4) };
    k.prism(tun.x, FY, tun.z, 1.5, 1.6, STEEL, 12);
    k.prism(tun.x, FY + 1.6, tun.z, 1.56, 0.1, DARK, 12);
    k.box(tun.x, FY + 0.9, tun.z + 1.6, 0.7, 0.5, 0.1, WOOD_D);
    r.solid(tun.x, FY, tun.z, 1.5, 0.8, 1.5); r.look(tun.x, FY, tun.z + 2, Math.PI);
    k.prism(ket.x, FY, ket.z, 1.35, 2.2, COPPER, 12);
    k.prism(ket.x, FY + 2.2, ket.z, 1.42, 0.12, COPPER_D, 12);
    k.lump(ket.x, FY + 2.32, ket.z, 0.6, 0.22, 0.6, 0xffd76a, 0, 1.6); // simmering top
    k.prism(ket.x + 1.4, FY + 2.2, ket.z, 0.07, 0.9, STEEL, 6);
    r.solid(ket.x, FY, ket.z, 1.35, 1.1, 1.35); r.look(ket.x, FY, ket.z + 2, Math.PI);
    // ---- 8 barrel racks along the east wall (InstancedMesh) ----
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    this.barrels = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.42, 0.42, 0.95, 10), mats.std({ roughness: 0.7, metalness: 0.05 }), 16);
    let bi = 0;
    for (let i = 0; i < 8; i++) {
      const z = this.Z(-5.2 + i * 1.45);
      k.box(this.X(11.2), FY, z, 1.3, 0.15, 1.25, WOOD_D);
      k.box(this.X(11.2), FY, z, 1.3, 0.95, 0.12, WOOD, 0, 0, 0);
      k.box(this.X(11.2), FY + 0.9, z, 1.3, 0.12, 1.25, WOOD);
      for (const dx of [-0.32, 0.32]) {
        dummy.position.set(this.X(11.2 + dx), FY + 0.55, z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
        this.barrels.setMatrixAt(bi, dummy.matrix); this.barrels.setColorAt(bi++, col.setHex(i % 2 ? 0x8a5a30 : 0x6e4522));
        k.boxC(this.X(11.2 + dx), FY + 0.55, z, 0.88, 0.1, 0.88, 0x2a2a2c, 0, 0, 0, 0);
      }
      r.solid(this.X(11.2), FY, z, 0.65, 0.48, 0.63);
    }
    this.barrels.name = 'brewery-barrels'; this.barrels.instanceMatrix.needsUpdate = true;
    if (this.barrels.instanceColor) this.barrels.instanceColor.needsUpdate = true;
    r.group.add(this.barrels);
    // ---- taproom bar (south wall) with 6 stools ----
    const barX = this.barPos.x, barZ = this.barPos.z;
    k.box(barX, FY, barZ, 12, 1.05, 1.1, WOOD);
    k.box(barX, FY + 1.05, barZ, 12.4, 0.06, 1.3, WOOD_D);
    for (let i = 0; i < 6; i++) {
      const tx = barX - 4.8 + i * 1.92;
      k.prism(tx, FY + 1.1, barZ, 0.05, 0.4, STEEL, 6);
      k.lump(tx, FY + 1.55, barZ, 0.16, 0.16, 0.16, [0xd84a6a, 0x3a8ad8, 0xffd76a, 0x3ad88a, 0xff7a3a, 0x9a4ad8][i], 0, 0.7);
      k.box(tx, FY, barZ - 0.9, 0.55, 0.05, 0.55, COPPER_D);
      k.box(tx, FY, barZ - 0.9, 0.05, 0.5, 0.05, STEEL);
      r.solid(tx, FY, barZ - 0.9, 0.28, 0.25, 0.28);
      r.seat(tx, FY, barZ - 0.9, 0);
    }
    k.box(barX - 5.4, FY + 1.05, barZ, 0.5, 0.6, 1.0, DARK); // till
    k.box(barX + 5.4, FY + 1.05, barZ, 0.5, 0.6, 1.0, DARK);
    for (let i = 0; i < 5; i++) { // taps
      const tx = barX - 3.6 + i * 1.8;
      k.prism(tx, FY + 1.1, barZ - 0.3, 0.07, 0.45, STEEL, 6);
      k.lump(tx, FY + 1.55, barZ - 0.3, 0.09, 0.12, 0.09, [0xff5a3a, 0xffd76a, 0x3ad88a, 0x3a8ad8, 0xff7a9a][i], 0, 1.2);
    }
    r.solid(barX, FY, barZ, 6, 0.53, 0.56); r.look(barX, FY, barZ - 1.6, 0);
    // chalkboard menu on the south wall
    const menuTex = canvasTex(512, 256, (g) => {
      g.fillStyle = '#20301e'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#ffe9c8'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('TODAY AT THE TAP', 256, 48);
      g.font = '28px Rajdhani, sans-serif';
      ['BAY HOPPER  8', 'COPPER ALE  8', 'TIDE STOUT  9', 'MASH & GOLD  10'].forEach((s, i) => g.fillText(s, 256, 102 + i * 38));
    });
    const menu = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 2.2), new THREE.MeshStandardMaterial({ map: menuTex, emissiveMap: menuTex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.8 }));
    menu.position.set(barX - 3, FY + 2.2, this.Z(HD) - 0.09); menu.rotation.y = Math.PI; menu.name = 'brewery-menu'; r.group.add(menu);
    // ---- bottling line (south-east) ----
    const pkX = this.packPos.x, pkZ = this.packPos.z;
    k.box(pkX, FY, pkZ, 7, 0.8, 1.2, STEEL);
    k.boxC(pkX, FY + 0.85, pkZ, 7.2, 0.06, 1.4, 0x222222, 0, 0, 0, 0.2);
    k.box(pkX - 3.3, FY, pkZ, 0.7, 1.6, 1.3, DARK); k.box(pkX + 3.3, FY, pkZ, 0.7, 1.6, 1.3, DARK);
    for (let i = 0; i < 4; i++) k.prism(pkX - 2.8 + i * 1.8, FY + 0.9, pkZ, 0.1, 0.5, COPPER, 8);
    k.box(pkX, FY + 1.1, pkZ - 1.1, 3.4, 0.9, 0.5, WOOD); // crate stack
    k.box(pkX - 0.9, FY + 1.1, pkZ - 1.1, 1.2, 0.45, 0.45, WOOD_D);
    r.solid(pkX, FY, pkZ, 3.5, 0.4, 0.6); r.look(pkX, FY, pkZ - 1.8, 0);
    this.bottles = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.09, 0.11, 0.34, 8), mats.std({ roughness: 0.15, metalness: 0.1 }), 12);
    for (let i = 0; i < 12; i++) this.bottles.setColorAt(i, col.setHex(i % 3 ? 0x2a8a4a : 0xd88a20));
    this.bottles.name = 'brewery-bottles'; r.group.add(this.bottles);
    // hop sacks + crates scattered
    for (const [u, v] of [[-3, 3.2], [-2.2, 3.2], [9.5, -3.4], [-10.5, 3.6]] as [number, number][]) {
      k.lump(this.X(u), FY, this.Z(v), 0.45, 0.3, 0.45, 0x8a7a4a, u, 0.1);
      k.box(this.X(u), FY, this.Z(v), 0.9, 0.55, 0.9, WOOD_D);
      r.solid(this.X(u), FY, this.Z(v), 0.45, 0.28, 0.45);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), COPPER);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: CZ - 4, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Brewery@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a3a28);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, COPPER); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, COPPER); }
    roomShell(r, ex, 0x6a4030, false, 2);
    ex.flush(r.ext, 'brewery-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#1a0e06'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb03a'; g.shadowBlur = 16; g.fillStyle = '#ffe9c8'; g.fillText('RUST DOCKS BREWERY', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.5), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'brewery-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit', kind: Person['kind']) {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('worker', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }

  private buildPeople() {
    this.person(false, this.X(-6.1), this.Z(-2.6), Math.PI, 'idle', 'brewer'); // by the tanks
    this.person(true, this.X(4.8), this.Z(-2.4), Math.PI, 'idle', 'brewer'); // by the kettle
    const stools: [number, number][] = [[-5.8, 3.6], [-3.9, 3.6], [-1.9, 3.6], [0.1, 3.6], [2.1, 3.6], [4.1, 3.6]];
    stools.forEach(([u, v], i) => this.person(i % 2 === 0, this.X(u), this.Z(v), 0, 'sit', 'drinker'));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'brewer') p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.0015;
      else p.model.object.position.y = FY + Math.abs(Math.sin(t * 1.4 + p.phase)) * 0.02; // sip bob
    }
    if (this.bottles && open) {
      const d = new THREE.Object3D();
      for (let i = 0; i < 12; i++) {
        d.position.set(this.packPos.x - 3.2 + ((i * 0.55 + t * 0.7) % 6.4), FY + 0.88, this.packPos.z);
        d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.updateMatrix();
        this.bottles.setMatrixAt(i, d.matrix);
      }
      this.bottles.instanceMatrix.needsUpdate = true;
    }
  }

  private endMode() {
    this.panel.style.display = 'none'; this.mode = null; this.lastBody = '';
    this.game.bus.emit('toast', { big: 'BREWERY', small: 'Session ended - no payout' });
  }

  private finishMode() {
    const m = this.mode; this.panel.style.display = 'none'; this.mode = null; this.lastBody = '';
    if (m === 'brew') {
      const pay = 150 + Math.floor(Math.random() * 201);
      this.game.bus.emit('cash', { amount: pay, reason: 'brewery batch' });
      this.game.bus.emit('toast', { big: 'BATCH FERMENTED', small: `Clean batch brewed - +${pay} dollars` });
    } else {
      const pay = 120 + Math.floor(Math.random() * 131);
      this.game.bus.emit('cash', { amount: pay, reason: 'brewery packing shift' });
      this.game.bus.emit('toast', { big: 'PACKED!', small: `8 bottles packed - +${pay} dollars` });
    }
  }

  private updateMode(dt: number) {
    const p = this.game.player.position;
    this.left -= dt;
    const near = this.mode === 'brew' ? this.tanks.some((t) => this.dist(t.x, t.z) < 3.4) : this.dist(this.packPos.x, this.packPos.z) < 3.4;
    if (!near || !this.open() || Math.hypot(p.x - CX, p.z - CZ) > 600) { this.endMode(); this.hint.style.opacity = '0'; return; }
    if (this.left <= 0) { this.endMode(); this.hint.style.opacity = '0'; return; }
    const need = this.mode === 'brew' ? 2 : 1;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + (this.mode === 'brew' ? 3 : 8) - 1) % (this.mode === 'brew' ? 3 : 8);
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % (this.mode === 'brew' ? 3 : 8);
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.mode === 'brew') {
        this.pTitle.textContent = 'BREWING BATCH';
        this.setBody(`Step ${this.step + 1}/3 - needs ${INGREDIENTS[this.targets[this.step]]} - picked ${INGREDIENTS[this.sel]} - HOLD E - ${Math.ceil(this.left)} s left`);
        this.pFill.style.width = `${Math.min(100, this.hold / 2 * 100)}%`;
      } else {
        this.pTitle.textContent = 'BOTTLING SHIFT';
        this.setBody(`Bottle ${this.step + 1}/8 - pack crate ${String.fromCharCode(65 + this.targets[this.step])} - picked ${String.fromCharCode(65 + this.sel)} - HOLD E - ${Math.ceil(this.left)} s left`);
        this.pFill.style.width = `${Math.min(100, this.hold / 1 * 100)}%`;
      }
      this.panel.style.display = 'block';
      if (this.hold >= need) {
        this.hold = 0;
        if (this.sel === this.targets[this.step]) {
          this.step++;
          if (this.step >= (this.mode === 'brew' ? 3 : 8)) this.finishMode();
        } else this.game.bus.emit('toast', { big: 'WRONG CHOICE', small: this.mode === 'brew' ? `That is not the ${INGREDIENTS[this.targets[this.step]]} step` : `Crate ${String.fromCharCode(65 + this.targets[this.step])} first` });
      }
    } else {
      this.hold = Math.max(0, this.hold - dt * 2);
      this.panel.style.display = 'none';
      this.hint.textContent = this.mode === 'brew'
        ? `BREWING ${this.step + 1}/3 - ${Math.ceil(this.left)} s - A/D ingredient, hold E at the tank`
        : `PACKING ${this.step + 1}/8 - ${Math.ceil(this.left)} s - A/D crate, hold E at the line`;
      this.hint.style.opacity = '1';
    }
  }

  private pour() {
    if (this.game.time < this.pourUntil) { this.game.bus.emit('toast', { big: 'TAPROOM', small: 'The pour is still settling' }); return; }
    if (this.game.player.cash < POUR_PRICE) { this.game.bus.emit('toast', { big: 'TAPROOM', small: `A house pour is ${POUR_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -POUR_PRICE, reason: 'brewery house pour' });
    this.heal(20);
    this.pourUntil = this.game.time + POUR_CD;
    this.game.bus.emit('toast', { big: 'HOUSE POUR', small: `${POUR_PRICE} dollars - +20 HP` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb03a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.mode) { this.updateMode(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'RUST DOCKS BREWERY - CLOSED (10:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearTank = this.tanks.some((t) => this.dist(t.x, t.z) < 3.2);
    const nearPack = this.dist(this.packPos.x, this.packPos.z) < 3.2;
    const nearBar = this.dist(this.barPos.x, this.barPos.z - 1.4) < 3.2;
    this.hint.textContent = nearTank ? 'E - Start a brew (3 min, mash / hop / yeast)'
      : nearPack ? 'E - Bottling shift (4 min, 8 bottles)'
      : nearBar ? `E - House pour · ${POUR_PRICE} dollars · +20 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearTank) {
      this.mode = 'brew'; this.left = 180; this.step = 0; this.sel = 0; this.hold = 0;
      this.targets = [0, 1, 2].sort(() => Math.random() - 0.5);
      this.pTitle.textContent = 'BREWING BATCH'; this.panel.style.display = 'block'; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'BREW STARTED', small: 'A/D pick mash, hop or yeast - hold E 2 s per step' });
    } else if (nearPack) {
      this.mode = 'pack'; this.left = 240; this.step = 0; this.sel = 0; this.hold = 0;
      this.targets = Array.from({ length: 8 }, () => Math.floor(Math.random() * 8));
      this.pTitle.textContent = 'BOTTLING SHIFT'; this.panel.style.display = 'block'; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'PACKING SHIFT', small: 'A/D pick a crate A-H, hold E 1 s, 8 bottles' });
    } else if (nearBar) this.pour();
  }
}
