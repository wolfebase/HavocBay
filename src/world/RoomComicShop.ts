/**
 * S354 - Bayline Comic Shop: 18 x 12 m walk-in at (137, -522), north door on the
 * north wall facing -z. Built on the Room / INTERIORS pattern (id 'comicshop'), so InteriorLife
 * opens the door and portal-culls the room. Inside: 12 instanced comic bins, a costume rack wall,
 * a printing press, a reading nook, a glass display case and a till; 1 artist + 6 readers.
 * DO: E at a bin for a 20 s dig (A/D flip, E pull; golden issue 1-in-8 pays 100-300 dollars),
 * E at the press for a 5-minute print shift (6 issues, A/D cover/text/colour, hold E 2 s),
 * E at the costume rack for a 15 dollar costume (persisted). Open 10:00-22:00. debug() for on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 137, CZ = -522;
const W = 18, D = 12, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const PAPER = 0xf2ead8, PAPER2 = 0xe4d8bc, WOOD = 0x8a6238, WOOD_D = 0x6b4a28;
const IRON = 0x3c4148, CREAM = 0xf6f0e0, RED = 0xb93a2e, TEAL = 0x2a7a72;
const AMBER = 0xd99a2b, BLUE = 0x3a6db0, PINK = 0xd86a9a, GOLD = 0xf5c542;
const INK = 0x23262e, GREEN = 0x4a9a52, PURPLE = 0x7a4a9a, SKY = 0x5ab0d8;
const COLS = [RED, BLUE, TEAL, AMBER, PINK, GOLD, GREEN, PURPLE, SKY, INK, WOOD_D, PAPER];
const STEPS = ['cover', 'text', 'colour'];
const COSTUMES = ['Star Captain', 'Tide Witch', 'Paper Knight'];
const DIG_TIME = 20, PRINT_TIME = 300, PRINT_N = 6;

interface Person { model: CharacterModel; phase: number; kind: 'artist' | 'dig' | 'read' | 'queue'; }

export class RoomComicShop implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private mode: 'none' | 'dig' | 'print' = 'none';
  private mLeft = 0;
  private idx = 0;
  private sel = 0;
  private targets: number[] = [];
  private holdT = 0;
  private pulls = 0;
  private startX = 0;
  private startZ = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dug = 0;
  private printed = 0;
  private costume = '';
  private binPos: { x: number; z: number }[] = [];

  constructor(private game: Game) {
    (game as any).comicShop = this;
    this.costume = (() => { try { return localStorage.getItem('havocbay-costume') ?? ''; } catch { return ''; } })();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(30,18,6,.93);border:1px solid #d99a2b;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,154,43,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd97a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a5a1a,#ffd97a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1c08;border:1px solid #d99a2b;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, readers: this.people.length,
      dug: this.dug, printed: this.printed, mode: this.mode, costume: this.costume,
      digging: this.mode === 'dig', printing: this.mode === 'print',
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'comicshop-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Comic Shop', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 18; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? PAPER : PAPER2, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WOOD);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WOOD); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.8), FY, this.Z(-HD), 5.4, H, 0.15, WOOD);
      r.solid(this.X(s * 4.8), FY, this.Z(-HD), 2.7, H / 2, 0.08);
      k.box(this.X(s * 4.8), FY + 1.05, this.Z(-HD), 3.6, 0.05, 0.05, GOLD, 0, 1.2);
      pane(r.ext, this.X(s * 4.8), FY + 1.1, this.Z(-HD), 3.6, 1.4, 0.03, 'comicshop-glass');
      r.window(this.X(s * 4.8), FY + 1.8, this.Z(-HD), 0, -1, 1.8);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.8, H - 2.3, 0.15, WOOD);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.9, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.4);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.8, 'comicshop-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.8, 0xffd9a0, 'comicshop-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4efe2, true);
    for (const u of [-6, -1.5, 3, 6.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6.5, -3.2], [-2, -1], [1.5, 2.5], [6, -2.5], [7.5, 2]]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x1a1a1c, 3.6);
    this.buildBins(r);
    this.buildPress(r);
    this.buildRack(r);
    this.buildNook(r);
    this.buildCaseTill(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xd99a2b);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(-4.2), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bayline Comic Shop@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0x8a5a3a, true, 2);
    ex.flush(r.ext, 'comicshop-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 80, (g) => {
      g.fillStyle = '#1c0e28'; g.fillRect(0, 0, 760, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd97a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('BAYLINE COMIC SHOP', 380, 42);
      g.fillStyle = '#d99a2b'; g.fillRect(40, 14, 90, 10); g.fillRect(630, 14, 90, 10);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.26), this.signMat);
    sign.position.set(CX, FY + H + 0.63, this.Z(-HD) - 0.12); sign.name = 'comicshop-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildBins(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(1.7, 1.1, 0.55);
    const inst = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.6, metalness: 0.05, emissive: 0xffd9a0, emissiveIntensity: 0.05 }), 12);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    let i = 0;
    for (const side of [-1, 1]) for (let j = 0; j < 6; j++) {
      const x = this.X(side * (HW - 0.45)), z = this.Z(-4.6 + j * 1.85);
      dummy.position.set(x, FY + 0.55, z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(COLS[i % COLS.length])); i++;
      k.box(x, FY + 1.12, z, 1.7, 0.05, 0.55, WOOD_D);
      r.solid(x, FY, z, 0.85, 1.1, 0.3);
      this.binPos.push({ x: x + side * 1.1, z });
    }
    inst.name = 'comicshop-bins'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    const cGeo = new THREE.BoxGeometry(0.34, 0.5, 0.04);
    const comics = new THREE.InstancedMesh(cGeo, mats.std({ roughness: 0.55 }), 96);
    let b = 0;
    for (let bin = 0; bin < 12; bin++) for (let n = 0; n < 8; n++) {
      const side = bin < 6 ? -1 : 1;
      dummy.position.set(this.X(side * (HW - 0.45)) - 0.6 + (n % 4) * 0.4, FY + 0.78 + Math.floor(n / 4) * 0.02, this.Z(-4.6 + (bin % 6) * 1.85) - 0.18 + (n % 2) * 0.36);
      dummy.rotation.set(0, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      comics.setMatrixAt(b, dummy.matrix); comics.setColorAt(b, col.setHex(COLS[(bin * 3 + n) % COLS.length])); b++;
    }
    comics.name = 'comicshop-comics'; comics.instanceMatrix.needsUpdate = true;
    if (comics.instanceColor) comics.instanceColor.needsUpdate = true;
    r.group.add(comics);
    for (const p of this.binPos) r.look(p.x, FY, p.z, p.x < CX ? Math.PI / 2 : -Math.PI / 2);
  }

  private buildPress(r: Room) {
    const k = r.kit, px = this.X(-5.2), pz = this.Z(-4.2);
    k.box(px, FY, pz, 3.2, 0.9, 1.7, IRON);
    k.box(px, FY + 0.9, pz, 3.4, 0.12, 1.9, 0x565d66);
    k.box(px, FY + 1.02, pz, 1.3, 0.5, 1.1, WOOD);
    for (const dx of [-1.45, 1.45]) k.box(px + dx, FY, pz, 0.18, 3.0, 0.18, IRON);
    k.box(px, FY + 3.0, pz, 3.1, 0.14, 0.14, IRON);
    k.prism(px - 1.8, FY, pz - 0.4, 0.6, 2.7, GOLD, 10, 0.6);
    for (const dx of [-0.7, 0.7]) { k.prism(px + dx, FY + 1.6, pz, 0.28, 0.28, BLUE, 12); k.box(px + dx, FY + 1.78, pz, 0.5, 0.06, 0.5, PAPER, 0, 0.7); }
    k.box(px + 0.9, FY + 1.05, pz + 0.55, 0.9, 0.08, 0.5, PAPER, 0, 0.8);
    r.solid(px, FY, pz, 1.7, 1.0, 0.9);
    r.look(px, FY, pz + 1.5, Math.PI);
  }

  private buildRack(r: Room) {
    const k = r.kit, x = this.X(HW - 0.45);
    k.box(x, FY + 1.5, CZ, 0.12, 0.08, 9.6, IRON);
    for (const dz of [-4.4, -1.5, 1.5, 4.4]) k.box(x, FY, this.Z(dz), 0.12, 1.5, 0.12, IRON);
    for (let i = 0; i < 12; i++) {
      const z = this.Z(-4.2 + i * 0.78);
      k.prism(x - 0.35, FY + 0.75, z, 0.42, 0.95, COLS[i % COLS.length], 6, 0.4);
      k.box(x - 0.35, FY + 1.35, z, 0.5, 0.04, 0.3, PAPER, 0, 0.5);
    }
    k.box(x - 0.35, FY + 2.1, CZ, 0.1, 0.5, 9.6, WOOD_D);
    r.solid(x, FY, CZ, 0.3, 1.5, 4.8);
    r.look(x - 1.3, FY, CZ, -Math.PI / 2);
  }

  private buildNook(r: Room) {
    const k = r.kit;
    k.box(this.X(4.6), FY, this.Z(3.2), 2.6, 0.08, 1.3, WOOD);
    for (const dx of [-1.2, 1.2]) for (const dz of [-0.55, 0.55]) k.box(this.X(4.6 + dx), FY, this.Z(3.2 + dz), 0.09, 0.75, 0.09, WOOD_D);
    k.box(this.X(4.6), FY + 0.8, this.Z(3.2), 2.6, 0.05, 1.3, WOOD_D);
    for (let i = 0; i < 4; i++) {
      const cx = this.X(3.4 + (i % 2) * 2.4), cz = this.Z(2.2 + Math.floor(i / 2) * 2.0);
      k.box(cx, FY, cz, 0.6, 0.45, 0.6, RED);
      k.box(cx, FY + 0.45, cz, 0.6, 0.05, 0.6, RED);
      k.box(cx, FY + 0.5, cz, 0.55, 0.1, 0.5, PAPER, 0, 0.9);
      r.seat(cx, FY, cz, i % 2 ? -Math.PI / 2 : Math.PI / 2);
    }
    for (let i = 0; i < 3; i++) k.box(this.X(3.9 + i * 0.7), FY + 0.88, this.Z(3.2), 0.45, 0.04, 0.6, COLS[i * 3], 0, 0.9);
  }

  private buildCaseTill(r: Room) {
    const k = r.kit;
    k.box(CX, FY, this.Z(0.6), 2.6, 0.9, 1.2, WOOD_D);
    k.box(CX, FY + 0.9, this.Z(0.6), 2.7, 0.08, 1.3, WOOD);
    k.box(CX, FY + 1.15, this.Z(0.6), 0.7, 0.35, 0.5, GOLD, 0, 1.2);
    k.box(CX - 0.7, FY + 0.98, this.Z(0.6), 0.4, 0.25, 0.4, PAPER, 0, 0.8);
    r.glass(CX, FY + 0.95, this.Z(0.6), 2.6, 0.55, 1.2);
    r.solid(CX, FY, this.Z(0.6), 1.3, 0.95, 0.6);
    const tx = this.X(-4.5), tz = this.Z(4.6);
    k.box(tx, FY, tz, 6.5, 0.08, 1.1, WOOD);
    for (const dx of [-3.1, 3.1]) for (const dz of [-0.45, 0.45]) k.box(tx + dx, FY, tz + dz, 0.1, 0.85, 0.1, WOOD_D);
    k.box(tx, FY + 0.88, tz, 6.5, 0.55, 1.1, WOOD_D);
    k.box(tx, FY + 1.43, tz, 6.5, 0.06, 1.15, PAPER);
    for (let i = 0; i < 4; i++) k.box(tx - 2.4 + i * 1.6, FY + 1.5, tz - 0.25, 0.5, 0.3, 0.04, COLS[i * 2], 0, 0.7);
    r.solid(tx, FY, tz, 3.25, 0.75, 0.55);
    r.look(tx, FY, tz - 1.4, 0);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(-5.2), this.Z(-2.6), Math.PI, 'artist');
    this.person(MODELS.woman, true, this.X(-7.6), this.Z(-2.4), Math.PI / 2, 'dig');
    this.person(MODELS.man, false, this.X(7.6), this.Z(1.2), -Math.PI / 2, 'dig');
    this.person(MODELS.woman, true, this.X(3.4), this.Z(2.2), Math.PI / 2, 'read');
    this.person(MODELS.man, false, this.X(5.8), this.Z(4.2), -Math.PI / 2, 'read');
    this.person(MODELS.woman, true, this.X(-4.5), this.Z(3.0), 0, 'queue');
    this.person(MODELS.man, false, this.X(-2.8), this.Z(3.0), 0, 'queue');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const far = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || far) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'artist') o.rotation.y = Math.PI + Math.sin(t * 0.8 + p.phase) * 0.4;
      else if (p.kind === 'dig') o.rotation.y = (p.phase > 3 ? -Math.PI / 2 : Math.PI / 2) + Math.sin(t * 2.2 + p.phase) * 0.25;
      else if (p.kind === 'read') o.rotation.y += Math.sin(t * 0.4 + p.phase) * 0.002;
      else o.rotation.y = Math.sin(t * 0.45 + p.phase) * 0.25;
    }
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private endMode(pay: boolean) {
    if (this.mode === 'print' && pay) {
      const gain = 150 + Math.round(150 * Math.max(0, this.mLeft / PRINT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'comic shop print shift' });
      this.game.bus.emit('toast', { big: 'PRINT SHIFT DONE', small: `6 issues printed - +${gain} dollars` });
    } else if (this.mode === 'print') {
      this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'The press cools down' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private updateDig(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 11) % 12;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 12;
    if (this.game.input.pressed('KeyE')) {
      this.dug++; this.pulls++;
      if (Math.random() < 1 / 8) {
        const gain = 100 + Math.floor(Math.random() * 201);
        this.game.bus.emit('cash', { amount: gain, reason: 'golden comic issue' });
        this.game.bus.emit('toast', { big: 'GOLDEN ISSUE!', small: `Bin ${this.sel + 1} hid a golden issue - +${gain} dollars` });
        this.endMode(false); return;
      }
      this.game.bus.emit('toast', { big: 'A REGULAR ISSUE', small: `Bin ${this.sel + 1} - keep digging (${this.pulls}/3 pulls)` });
      if (this.pulls >= 3) { this.endMode(false); return; }
    }
    const body = `DIGGING - bin ${this.sel + 1}/12 (A/D flip, E pull) - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${((DIG_TIME - Math.max(0, this.mLeft)) / DIG_TIME * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }

  private updatePrint(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    if (this.dist(this.X(-5.2), this.Z(-2.7)) < 3.5 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) {
          this.idx++; this.printed++;
          if (this.idx >= PRINT_N) { this.endMode(true); return; }
        } else {
          this.game.shake += 0.01;
          this.game.bus.emit('toast', { big: 'WRONG STEP', small: `Issue ${this.idx + 1} needs ${STEPS[this.targets[this.idx]]} - it goes back on the press` });
        }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 3);
    const body = `ISSUE ${this.idx + 1}/${PRINT_N} - needs ${STEPS[this.targets[this.idx]]} (A/D: ${STEPS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / PRINT_N * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }

  private buyCostume() {
    if (this.game.player.cash < 15) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A costume costs 15 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -15, reason: 'comic shop costume' });
    this.costume = COSTUMES[Math.floor(Math.random() * COSTUMES.length)];
    try { localStorage.setItem('havocbay-costume', this.costume); } catch { /* private mode */ }
    this.game.bus.emit('toast', { big: 'COSTUME ACQUIRED', small: `You are now the ${this.costume} - 15 dollars` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd97a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 14) { this.endMode(false); return; }
      if (this.mode === 'dig') this.updateDig(dt); else this.updatePrint(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE COMIC SHOP - CLOSED (10:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearBin = false;
    for (const b of this.binPos) if (this.dist(b.x, b.z) < 2.8) { nearBin = true; break; }
    const nearPress = this.dist(this.X(-5.2), this.Z(-2.7)) < 3.5;
    const nearRack = this.dist(this.X(HW - 1.3), CZ) < 2.8;
    this.hint.textContent = nearBin ? 'E - Dig the bins: 20 s, golden issue 1-in-8'
      : nearPress ? 'E - Print shift: 6 issues, 150-300 dollars'
      : nearRack ? (this.game.player.cash < 15 ? 'Costume needs 15 dollars' : `E - Costume: 15 dollars${this.costume ? ` (wearing ${this.costume})` : ''}`) : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBin) {
      this.mode = 'dig'; this.mLeft = DIG_TIME; this.sel = 0; this.pulls = 0;
      this.startX = this.X(-HW + 1.1); this.startZ = CZ;
      this.show('DIG THE BINS', false); this.pBody.textContent = 'Flip through the bins';
    } else if (nearPress) {
      this.mode = 'print'; this.mLeft = PRINT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = this.X(-5.2); this.startZ = this.Z(-2.7);
      this.targets = []; for (let i = 0; i < PRINT_N; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('PRINT SHIFT', true); this.pBody.textContent = 'Print 6 issues in order';
    } else if (nearRack) this.buyCostume();
  }
}
