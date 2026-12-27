/**
 * S347 — The Bayline Central Concourse: a 28 x 16 m walk-in grand station at
 * block centre (218, 104), north door at (218, 96) facing -z. Built on the Room /
 * INTERIORS pattern (id 'centralstation'), so InteriorLife opens the door and
 * portal-culls the room. Inside: 4 ticket desks, a departures board redrawn
 * every 15 in-game minutes, 4 glass platform bays with a passing train
 * silhouette, a lost-property cage, a flower kiosk and a coffee cart.
 * 2 staff and 12 travellers queue, sit and walk desk loops.
 * DO: E at a ticket desk for a 5-minute serving shift (6 travellers in order,
 * A/D pick paper / card / phone, hold E 1 s, a wrong method resets that
 * traveller) for 150-300 dollars; E at the lost-property cage returns 1 item
 * per in-game day for 50 dollars; E at the flower kiosk buys a bouquet for
 * 10 dollars (+10 HP, 30 s cooldown). Open 06:00-24:00. Procedural only.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel, pane } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 218, CZ = 104;
const X0 = 204, X1 = 232, Z0 = 96, Z1 = 112;
const W = 28, D = 16, FY = 0.18, H = 4.8;
const TEAL = 0x1a7a8a, NAVY = 0x1c3a5e, GOLD = 0xd9a83a, CREAM = 0xeef0ea, WOOD = 0x8a5f36, DARK = 0x2a3038, RED = 0xb03a2e;
const DESKS = [-10.5, -3.5, 3.5, 10.5].map((u) => ({ x: CX + u, z: Z0 + 1.7 }));
const DESTS = ['PALM FLATS', 'NEON STRIP', 'CROWN HEIGHTS', 'RUST DOCKS', 'SUNSET SHORE', 'FORTUNA BRIDGE', 'LARKIN FALLS', 'TIDEWATER'];
const METHODS = ['PAPER', 'CARD', 'PHONE'];
const TRAIN_MIN = 200, TRAIN_MAX = 236, TRAIN_Z = 114.6;
const CAGE = { x: 206.6, z: 110.2 };
const FLOWER = { x: 229.4, z: 110.2 };
const COFFEE = { x: 205.4, z: 104 };
const SHIFT_LEN = 300;

interface Person { m: CharacterModel; route: { x: number; z: number }[]; idx: number; speed: number; staff: boolean }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function bx(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
}
function trainGeometry(): THREE.BufferGeometry {
  const car = (ox: number, hex: number) => [
    bx(11, 0.5, 2.6, ox, 0.45, 0, 0x23272e), bx(10.4, 2.1, 2.5, ox, 1.8, 0, hex),
    bx(10.6, 0.3, 2.6, ox, 2.95, 0, 0xd9a419), bx(9.6, 0.7, 2.55, ox, 1.5, 0, 0xbfd8e4),
    bx(1.6, 0.35, 1.9, ox + 3.4, 0.3, 0, 0x171a1f), bx(1.6, 0.35, 1.9, ox - 3.4, 0.3, 0, 0x171a1f),
  ];
  return mergeGeometries([...car(0, TEAL), bx(1.2, 0.8, 1.2, 5.9, 2.9, 0, 0x23272e), bx(0.25, 1.0, 1.0, 6.1, 1.5, 0, 0xffe9a0), ...car(-12, NAVY), ...car(-24, RED)], false)!;
}

export class RoomCentralStation implements System {
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pFill: HTMLDivElement;
  private boardTex!: THREE.CanvasTexture; private boardCtx!: CanvasRenderingContext2D; private boardKey = -1;
  private signMat!: THREE.MeshStandardMaterial;
  private people: Person[] = [];
  private trainGroup = new THREE.Group();
  private trainX = TRAIN_MIN; private trainDir = 1; private trainDwell = 14;
  private serving = false; private shiftLeft = 0; private served = 0; private sel = 0; private holdT = 0;
  private targets: number[] = [];
  private flowerCd = 0; private cageDay = -2; private dayKey = -1;
  private visible = false; private dimmed = false; private kitMat: THREE.MeshStandardMaterial | null = null;
  private dummy = new THREE.Object3D();
  private front = new THREE.Group(); private glowMat!: THREE.MeshStandardMaterial; private frontTex!: THREE.CanvasTexture;
  private stopRing!: InstHandle; private car: any = null; private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null; private lastHud = '';
  private running = false; private runLeft = 0; private counted = 0; private spawned = 0;
  private pick: 'north' | 'south' = 'north'; private stop: { x: number; z: number; side: 'north' | 'south' } | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).centralstation = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:480px;background:rgba(8,20,38,.92);border:1px solid #1a7a8a;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(26,122,138,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1a7a8a,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#06121e;border:1px solid #1a7a8a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { const s = localStorage.getItem('havocbay-central-platform'); if (s === 'north' || s === 'south') this.pick = s; } catch {}
    this.build(); this.buildPeople(); this.buildTrain(); this.buildFront();
  }

  debug() {
    return { active: this.open() || this.serving, visible: this.visible || this.trainGroup.visible,
      travellers: this.people.length, serving: this.serving, served: this.served, trainX: +this.trainX.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private open() { return this.game.gfx.timeOfDay >= 6; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private person(female: boolean, x: number, z: number, yaw: number, staff = false): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(staff ? 'worker' : 'casual', female, () => 0.13 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'centralstation-root'; this.game.gfx.scene.add(root);
    const r = new Room('CentralStation', this.game.world, root, 0xc8ecff);
    this.room = r; const k = r.kit;
    k.box(CX, FY, CZ, W, 0.04, D, 0xd6d4cc);
    for (let x = X0 + 4; x < X1; x += 4) k.boxC(x, FY + 0.05, CZ, 0.04, 0.005, D, 0xb4b2aa);
    // north wall with door gap at x=218 (z 95.8-96.2 wall line)
    for (const s of [-1, 1]) {
      k.box(CX + s * 8.6, FY, Z0, 8.8, H, 0.15, 0xe8e6e0); r.solid(CX + s * 8.6, FY, Z0, 4.4, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, Z0, 2.4, H - 2.6, 0.15, 0xe8e6e0); r.solid(CX, FY + 2.6, Z0, 1.2, (H - 2.6) / 2, 0.08);
    // side walls
    for (const s of [-1, 1]) { k.box(X0 + (s < 0 ? 0 : W), FY, CZ, 0.15, H, D, 0xdfe4e8); r.solid(X0 + (s < 0 ? 0 : W), FY, CZ, 0.08, H / 2, D / 2); }
    // south wall: 4 glass platform bays (6 m each) with piers between
    for (let i = 0; i < 4; i++) {
      const bx2 = X0 + 3 + i * 7;
      k.box(bx2, FY + 0.5, Z1, 6.6, 1.0, 0.15, 0xe8e6e0);
      k.box(bx2, FY + 2.9, Z1, 6.6, H - 2.9, 0.15, 0xe8e6e0);
      k.box(bx2, FY + 1.0, Z1 + 0.05, 6.6, 0.06, 0.06, GOLD, 0, 1.2);
      r.window(bx2, FY + 1.8, Z1, 0, 1, 3.3);
      pane(r.ext, bx2, FY + 1.0, Z1, 6.6, 1.9, 0.03, 'centralstation-bay-glass');
      r.solid(bx2, FY, Z1, 3.3, 0.5, 0.08);
      // platform bay bench + yellow edge inside
      k.box(bx2, FY, Z1 - 1.2, 4.4, 0.45, 0.6, WOOD); k.box(bx2, FY + 0.45, Z1 - 1.2, 4.6, 0.06, 0.7, 0x8a5f36, 0, 0.2);
      r.solid(bx2, FY, Z1 - 1.2, 2.2, 0.23, 0.3); r.seat(bx2, FY, Z1 - 1.2, Math.PI);
      k.box(bx2, FY + 0.02, Z1 - 0.5, 6.6, 0.02, 0.3, 0xffc93c);
    }
    for (const px of [X0 + 1.2, X0 + 6.9, X0 + 13.9, X0 + 20.9, X1 - 1.2]) {
      k.box(px, FY, Z1, 1.4, H, 0.15, NAVY); r.solid(px, FY, Z1, 0.7, H / 2, 0.08);
    }
    r.ceiling(X0, Z0, X1, Z1, FY + H);
    for (const u of [-10.5, -3.5, 3.5, 10.5]) for (const v of [-5, 5]) r.panel(CX + u, FY + H, CZ + v, 1.6, 0.8, 4.4);
    // 4 ticket desks on the north wall
    for (const d of DESKS) {
      k.box(d.x, FY, d.z, 3.2, 1.05, 0.9, TEAL); k.box(d.x, FY + 1.05, d.z, 3.4, 0.06, 1.0, DARK, 0, 0.8);
      k.lump(d.x - 0.9, FY + 1.2, d.z, 0.22, 0.12, 0.14, 0x7fe8ff, 0, 1.6);
      k.lump(d.x + 0.9, FY + 1.2, d.z, 0.2, 0.12, 0.14, 0xffd23f, 0, 1.4);
      r.solid(d.x, FY, d.z, 1.6, 0.55, 0.5); r.look(d.x, FY, d.z + 1.6, Math.PI);
    }
    // departures board on the north wall
    const bc = document.createElement('canvas'); bc.width = 1024; bc.height = 256;
    this.boardCtx = bc.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(bc); this.boardTex.colorSpace = THREE.SRGBColorSpace; this.boardTex.anisotropy = 8;
    this.drawBoard();
    const boardMat = mats.unique({ map: this.boardTex, emissive: 0xffffff, emissiveIntensity: 1.0 }); boardMat.emissiveMap = this.boardTex;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(10, 2.5), boardMat);
    board.position.set(CX, FY + 3.5, Z0 + 0.12); board.name = 'centralstation-board'; r.group.add(board);
    // lost-property cage (south-west)
    k.box(CAGE.x, FY, CAGE.z, 3.8, 2.2, 1.1, NAVY); k.box(CAGE.x, FY + 2.2, CAGE.z, 4.0, 0.08, 1.3, GOLD, 0, 0.6);
    for (let i = 0; i < 4; i++) k.box(CAGE.x - 1.3 + i * 0.85, FY + 1.0, CAGE.z - 0.3, 0.5, 0.5, 0.5, i % 2 ? 0x3aa86a : 0xd84a3a);
    r.solid(CAGE.x, FY, CAGE.z, 1.9, 1.1, 0.55); r.look(CAGE.x, FY, CAGE.z - 1.4, Math.PI);
    // flower kiosk (south-east)
    k.box(FLOWER.x, FY, FLOWER.z, 3.4, 1.05, 1.2, 0x3a7a3a); k.box(FLOWER.x, FY + 1.05, FLOWER.z, 3.6, 0.06, 1.4, 0xff8ab8, 0, 0.7);
    for (let i = 0; i < 5; i++) k.lump(FLOWER.x - 1.4 + i * 0.7, FY + 1.2, FLOWER.z, 0.16, 0.2, 0.16, [0xff6ab8, 0xffd23f, 0xb45ae8, 0xffffff, 0xe86a3a][i], 0, 0.8);
    k.prism(FLOWER.x, FY + 2.4, FLOWER.z, 2.2, 0.12, RED, 4); // canopy
    r.solid(FLOWER.x, FY, FLOWER.z, 1.7, 0.55, 0.6); r.look(FLOWER.x, FY, FLOWER.z - 1.4, Math.PI);
    // coffee cart (west wall)
    k.box(COFFEE.x, FY, COFFEE.z, 1.8, 1.05, 6.5, WOOD); k.box(COFFEE.x, FY + 1.05, COFFEE.z, 2.0, 0.07, 6.7, GOLD, 0, 0.8);
    for (let i = 0; i < 6; i++) k.lump(COFFEE.x + 0.4, FY + 1.25, COFFEE.z - 2.5 + i * 1.0, 0.09, 0.22, 0.09, i % 2 ? 0x8a4a22 : 0xe8e0d0, 0, 1.2);
    r.solid(COFFEE.x, FY, COFFEE.z, 0.95, 0.55, 3.3); r.look(COFFEE.x + 1.4, FY, COFFEE.z, Math.PI / 2);
    // central clock + luggage trolleys
    k.prism(CX, FY + 3.9, CZ, 0.55, 0.12, CREAM, 24); k.lump(CX, FY + 3.9, CZ, 0.08, 0.08, 0.08, DARK, 0, 0.4);
    for (const tx of [212, 224]) { k.box(tx, FY, CZ + 3, 0.7, 0.5, 0.45, 0x3a6ad8); r.solid(tx, FY, CZ + 3, 0.35, 0.25, 0.23); }
    r.door('swing', CX, FY, Z0, 0, -1, 2.4, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X0, FY, Z0), new THREE.Vector3(X1, FY + H, Z1),
      { x: DESKS[0].x, y: FY, z: DESKS[0].z + 1.6, yaw: Math.PI }, { x: CX, z: Z0, nx: 0, nz: -1, dist: 32 });
    r.impostor(glowPanel(CX, FY + 1.2, Z0 - 0.1, 8, 2.4, 0.1, 0xc8ecff, 'centralstation-impostor'));
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-CentralStation@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    this.buildPlatform();
  }

  private buildPlatform() {
    const ex = new DressKit(1024);
    ex.box(218, 0, TRAIN_Z + 1.1, 44, 0.4, 3.4, 0x5a646e); // platform slab outside the glass
    ex.box(218, 0.4, TRAIN_Z + 2.85, 44.2, 0.05, 0.35, 0xffc93c); // yellow edge
    for (let x = 200; x <= 236; x += 4) ex.box(x, 0.15, TRAIN_Z, 1.8, 0.08, 2.4, 0x4a3826);
    for (const dz of [-0.75, 0.75]) ex.box(218, 0.15, TRAIN_Z + dz, 44, 0.12, 0.14, 0x9aa4ad);
    roomShell(this.room, ex, 0xd8d4ca, false, 0, true);
    ex.flush(this.room.ext, 'centralstation-platform', sharedDressMaterial(), 420, true);
    const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
    const g = c.getContext('2d')!; g.fillStyle = '#12304a'; g.fillRect(0, 0, 1024, 128);
    g.font = 'bold 62px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = '#7fe8ff'; g.shadowBlur = 20; g.fillStyle = '#eaf8ff';
    g.fillText('BAYLINE CENTRAL', 512, 66);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    this.signMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }); this.signMat.emissiveMap = tex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.63), this.signMat);
    sign.position.set(218, 3.9, Z1 + 0.25); sign.name = 'centralstation-sign'; this.room.ext.add(sign);
  }

  private buildTrain() {
    const mesh = new THREE.Mesh(trainGeometry(), mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.35 }));
    mesh.castShadow = true; mesh.name = 'centralstation-train';
    this.trainGroup.add(mesh); this.game.gfx.scene.add(this.trainGroup);
  }

  private buildFront() {
    this.front.name = 'centralstation-front'; this.game.gfx.scene.add(this.front);
    const parts: THREE.BufferGeometry[] = [];
    for (const x of [206, 212, 224, 230]) parts.push(bx(0.35, 4.8, 0.35, x, 2.4, 95.3, 0x39434d));
    parts.push(paint(new THREE.BoxGeometry(28.6, 0.28, 4.8).rotateX(-0.08).translate(CX, 4.7, 93.7), 0x39434d));
    parts.push(bx(28.6, 0.5, 0.3, CX, 5.05, 91.6, TEAL), bx(28.6, 0.12, 4.9, CX, 4.52, 93.7, GOLD), bx(4, 0.18, 2.4, CX, 0.09, 95.1, 0xd6d4cc));
    for (const x of [209, 218, 226]) parts.push(bx(0.12, 3.4, 0.12, x, 2.2, 95.55, 0x9aa4ad));
    const geo = mergeGeometries(parts, false)!; parts.forEach((g) => g.dispose()); this.myGeos.push(geo);
    const frontMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    frontMesh.castShadow = false; frontMesh.receiveShadow = true; this.front.add(frontMesh);
    const glassGeo = new THREE.PlaneGeometry(26, 3.4); this.myGeos.push(glassGeo);
    const glass = new THREE.Mesh(glassGeo, mats.std({ color: 0x9fc8dd, transparent: true, opacity: 0.32, roughness: 0.1, metalness: 0.6 }));
    glass.position.set(CX, 2.2, 95.55); glass.rotation.y = Math.PI; this.front.add(glass);
    const c = document.createElement('canvas'); c.width = 1024; c.height = 144;
    const g = c.getContext('2d')!; g.fillStyle = '#06121e'; g.fillRect(0, 0, 1024, 144);
    g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillStyle = '#7fe8ff'; g.fillText('DEPARTURES  CENTRAL', 28, 38);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.fillStyle = '#eaf8ff';
    g.fillText('PALM FLATS  09:12  BOARDING', 28, 92); g.fillText('SUNSET SHORE  09:20  ON TIME', 620, 92);
    this.frontTex = new THREE.CanvasTexture(c); this.frontTex.colorSpace = THREE.SRGBColorSpace; this.frontTex.anisotropy = 8;
    this.glowMat = mats.unique({ map: this.frontTex, emissive: 0xffffff, emissiveIntensity: 1, roughness: 0.4 }); this.glowMat.emissiveMap = this.frontTex;
    const lamps: THREE.BufferGeometry[] = [];
    for (const x of [210, 215, 221, 226]) { const lg = new THREE.BoxGeometry(3, 0.08, 0.3).translate(x, 4.45, 93.2); const uv = lg.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.04 + 0.01, uv.getY(i) * 0.04 + 0.01); lamps.push(lg); }
    const lampGeo = mergeGeometries(lamps, false)!; lamps.forEach((x) => x.dispose()); this.myGeos.push(lampGeo);
    this.front.add(new THREE.Mesh(lampGeo, this.glowMat));
    const boardGeo = new THREE.PlaneGeometry(9, 1.3); this.myGeos.push(boardGeo);
    const board = new THREE.Mesh(boardGeo, this.glowMat); board.position.set(CX, 3.55, 95.35); board.rotation.y = Math.PI; this.front.add(board);
    props.add(this.front, 'sign', { x: CX, z: 94.8, rotY: Math.PI, text: 'CENTRAL', color: TEAL });
    props.add(this.front, 'lamp', { x: 207, z: 93.2, color: 0x24332f });
    props.add(this.front, 'floodlight', { x: 229, z: 93.2, rotY: Math.PI, color: 0xf0b01c });
    props.add(this.front, 'stall', { x: 210.5, z: 93.2, rotY: Math.PI, text: 'TICKETS', color: TEAL });
    props.add(this.front, 'desk', { x: 226, z: 93.2, rotY: Math.PI, text: 'HELLO', color: TEAL });
    props.add(this.front, 'cones', { x: 212, z: 92.6, color: 0xf0621c });
    this.stopRing = inst.add('ring', { x: CX, y: 0.05, z: 90.5, scale: 2, color: 0xffd23f, owner: this.front, visible: false });
    try { this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(226, 0.9, 88.5), Math.PI / 2, 0x2a6fd8); if (this.car) this.car.input.handbrake = true; } catch { this.car = null; }
  }
  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }
  private async startPromise() {
    if (this.running || this.serving) return;
    let pick: string | undefined;
    try { pick = await (this.game as any).dialogue?.play([{ who: 'Stationmaster', text: 'North or south platform? Your pick locks every stop in this run.', choice: [{ label: 'North platform', value: 'north' }, { label: 'South platform', value: 'south' }] }]); } catch {}
    if (this.disposed || pick !== 'north' && pick !== 'south') { if (pick !== undefined) this.game.hud.toast('PICK CANCELLED', 'Choose a platform to start'); return; }
    this.pick = (pick as 'north' | 'south') ?? this.pick;
    try { localStorage.setItem('havocbay-central-platform', this.pick); } catch {}
    this.running = true; this.runLeft = 120; this.counted = 0; this.spawned = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'central-platform-promise', text: `Platform promise: ${this.pick} side` });
    this.game.bus.emit('toast', { big: `${this.pick.toUpperCase()} PLATFORM LOCKED`, small: `5 stops on the ${this.pick} side pay ${PAY.job} dollars - 120 s` });
    this.nextStop();
  }
  private nextStop() {
    this.spawned++;
    const side = this.spawned % 3 === 0 ? (this.pick === 'north' ? 'south' : 'north') : this.pick;
    this.stop = { x: 207 + ((this.spawned * 11) % 22), z: side === 'north' ? 90.5 : 118.5, side };
    this.stopRing.set(this.stop.x, 0.05, this.stop.z, 2); this.stopRing.setColor(side === this.pick ? 0xffd23f : 0xff5544); this.stopRing.setVisible(true);
  }
  private hitStop() {
    if (!this.running || !this.stop) return;
    if (this.stop.side === this.pick) { this.counted++; this.game.bus.emit('toast', { big: `STOP ${this.counted}/5 - ${this.pick.toUpperCase()} SIDE`, small: 'On promise' }); }
    else { this.runLeft -= 10; this.game.bus.emit('toast', { big: 'WRONG SIDE!', small: `That stop was ${this.stop.side} - minus 10 s` }); }
    if (this.counted >= 5) this.endPromise(true); else this.nextStop();
  }
  private endPromise(pay: boolean) {
    if (!this.running) { this.setHud(''); return; }
    this.running = false; this.stop = null; this.stopRing.setVisible(false); this.setHud('');
    if (pay) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'central station platform promise' }); this.game.bus.emit('mission', { kind: 'pass', id: 'central-platform-promise' }); this.game.bus.emit('toast', { big: 'PROMISE KEPT', small: `5 stops on the ${this.pick} side - +${PAY.job} dollars` }); }
    else { this.game.bus.emit('mission', { kind: 'fail', id: 'central-platform-promise' }); this.game.bus.emit('toast', { big: 'PROMISE LOST', small: 'The platforms clear out' }); }
  }
  private drawBoard() {
    const g = this.boardCtx, tod = this.game.gfx.timeOfDay;
    const slot = Math.floor(tod * 4); if (slot === this.boardKey) return;
    this.boardKey = slot;
    g.fillStyle = '#06121e'; g.fillRect(0, 0, 1024, 256);
    g.font = 'bold 32px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillStyle = '#7fe8ff'; g.fillText('DEPARTURES - BAYLINE CENTRAL', 28, 34);
    g.fillStyle = '#d9a83a'; g.fillText(`BAY ${1 + (slot % 4)}`, 830, 34);
    g.fillStyle = '#9aa4ac'; g.fillText('DESTINATION', 28, 72); g.fillText('TIME', 620, 72); g.fillText('STATUS', 780, 72);
    for (let i = 0; i < 5; i++) {
      const hh = Math.floor(tod) + (i * 7 % 4), mm = (i * 13) % 60;
      g.fillStyle = i % 2 ? '#eaf8ff' : '#c8ecff'; g.fillText(DESTS[(slot * 3 + i * 5) % DESTS.length], 28, 118 + i * 28);
      g.fillText(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, 620, 118 + i * 28);
      g.fillStyle = i === 0 ? '#7fe87f' : '#9aa4ac'; g.fillText(i === 0 ? 'BOARDING' : 'ON TIME', 780, 118 + i * 28);
    }
    this.boardTex.needsUpdate = true;
  }

  private buildPeople() {
    for (let i = 0; i < 2; i++) {
      const d = DESKS[i * 2];
      this.people.push({ m: this.person(i % 2 === 1, d.x, d.z + 1.6, Math.PI, true), route: [{ x: d.x, z: d.z + 1.6 }], idx: 0, speed: 0, staff: true });
    }
    const loop = [{ x: 209, z: 101 }, { x: 247, z: 101 }, { x: 247, z: 109 }, { x: 209, z: 109 }];
    for (let i = 0; i < 12; i++) {
      const s = loop[i % 4];
      this.people.push({ m: this.person(i % 2 === 1, s.x + (i > 7 ? 1.2 : 0), s.z, 0), route: loop, idx: i % 4, speed: 0.9 + i * 0.09, staff: false });
    }
  }

  private tickRoom(_t: number, dt: number) {
    const open = this.open(); this.drawBoard();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.m.object.visible = open;
      if (!open || !near) continue;
      if (p.route.length >= 2) {
        const target = p.route[p.idx];
        const dx = target.x - p.m.object.position.x, dz = target.z - p.m.object.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) p.idx = (p.idx + 1) % p.route.length;
        else { p.m.object.position.x += (dx / d) * p.speed * dt; p.m.object.position.z += (dz / d) * p.speed * dt; p.m.object.rotation.y = Math.atan2(dx, dz); p.m.play('walk', 0.1); }
      }
      p.m.update(dt);
    }
  }

  private startShift() {
    this.serving = true; this.shiftLeft = SHIFT_LEN; this.served = 0; this.sel = 0; this.holdT = 0;
    this.targets = []; for (let i = 0; i < 6; i++) this.targets.push(Math.floor(Math.random() * 3));
    this.pTitle.textContent = 'TICKET SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'TICKET SHIFT STARTED', small: 'A/D pick paper, card or phone - hold E for 1 s per traveller' });
  }
  private endShift(pay: boolean) {
    const was = this.serving; this.serving = false; this.panel.style.display = 'none'; this.holdT = 0;
    if (!was) return;
    if (pay && this.served > 0) {
      const amt = 150 + Math.round(Math.random() * 150);
      this.game.bus.emit('cash', { amount: amt, reason: 'central station ticket shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 travellers served - +${amt} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No travellers served - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The queue disperses' });
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(false); return; }
    const nearDesk = DESKS.some((d) => this.dist(d.x, d.z + 1.6) < 2.8) && !this.game.player.vehicle;
    if (!nearDesk) this.holdT = 0;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    if (nearDesk && this.game.input.down('KeyE')) this.holdT += dt; else if (!this.game.input.down('KeyE')) this.holdT = 0;
    if (this.holdT >= 1) {
      this.holdT = 0;
      if (this.sel === this.targets[this.served]) {
        this.served++;
        this.game.bus.emit('toast', { big: `TRAVELLER ${this.served}/6 SERVED`, small: `${METHODS[this.targets[this.served - 1]]} ticket issued` });
        if (this.served >= 6) { this.endShift(true); return; }
      } else {
        this.game.bus.emit('toast', { big: 'WRONG METHOD!', small: `That traveller wanted ${METHODS[this.targets[this.served]]}` });
        this.targets[this.served] = Math.floor(Math.random() * 3); // resets that traveller
      }
    }
    this.pBody.textContent = nearDesk
      ? `Traveller ${Math.min(this.served + 1, 6)}/6 wants ${METHODS[this.targets[this.served]]} - you picked ${METHODS[this.sel]} (A/D) - hold E ${this.holdT.toFixed(1)}/1.0 s - ${Math.ceil(this.shiftLeft)} s left`
      : `BACK TO A TICKET DESK - ${Math.ceil(this.shiftLeft)} s left`;
    this.pFill.style.width = `${Math.min(100, this.holdT * 100)}%`;
  }

  private updateTrain(dt: number) {
    if (this.trainDwell > 0) {
      this.trainDwell -= dt;
      if (this.trainDwell <= 0) this.trainDir = this.trainX <= TRAIN_MIN + 0.5 ? 1 : -1;
    } else {
      this.trainX += this.trainDir * 4.2 * dt;
      if (this.trainX <= TRAIN_MIN) { this.trainX = TRAIN_MIN; this.trainDwell = 14; }
      if (this.trainX >= TRAIN_MAX) { this.trainX = TRAIN_MAX; this.trainDwell = 14; }
    }
    this.trainGroup.position.set(this.trainX, 0, TRAIN_Z);
    this.trainGroup.rotation.y = this.trainDir > 0 ? 0 : Math.PI;
    this.trainGroup.visible = this.open();
  }

  dispose() {
    this.disposed = true; if (this.running) { this.running = false; this.stop = null; this.stopRing?.setVisible(false); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch {} }
    this.car = null; this.stopRing?.remove();
    this.game.gfx.scene.remove(this.front);
    for (const g of this.myGeos) g.dispose(); this.myGeos.length = 0;
    this.glowMat?.dispose(); this.frontTex?.dispose();
    this.hud?.remove(); this.hint.remove(); this.panel.remove();
    delete (this.game as any).centralstation;
  }
  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600) { if (this.running) this.endPromise(false); this.setHud(''); return; }
    if (this.glowMat) this.glowMat.emissiveIntensity = 1 + Math.sin(this.game.time * 2) * 0.35 + this.game.gfx.night * 0.5;
    if (this.running) {
      this.runLeft -= dt;
      if (this.runLeft <= 0) { this.endPromise(false); return; }
      if (this.stop && !this.game.player.vehicle && !this.game.dead) {
        this.game.frameBlips.push({ x: this.stop.x, z: this.stop.z, color: this.stop.side === this.pick ? '#ffd23f' : '#ff5544', size: 9 });
        if (Math.hypot(p.x - this.stop.x, p.z - this.stop.z) < 3.5) (this.game as any).interact?.offer({ id: `central-stop-${this.spawned}`, x: this.stop.x, y: 1, z: this.stop.z, r: 3.5, priority: 3, label: `Stop ${this.counted + 1}/5 - ${this.stop.side.toUpperCase()} platform`, act: () => this.hitStop() });
      }
      this.setHud(`${this.pick.toUpperCase()} PLATFORM ${this.counted}/5 - ${Math.ceil(this.runLeft)} s left`);
      return;
    }
    if (!this.serving && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - 95) < 5)
      (this.game as any).interact?.offer({ id: 'central-promise', x: CX, y: 1, z: 95, r: 5, priority: 3, label: `Platform Promise - 120 s - ${PAY.job} dollars (last pick: ${this.pick})`, act: () => this.startPromise() });
    this.flowerCd = Math.max(0, this.flowerCd - dt);
    const dk = Math.floor(this.game.time / 86400);
    if (dk !== this.dayKey) { this.dayKey = dk; this.cageDay = -2; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    this.updateTrain(dt);
    if (this.serving) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      if (this.game.input.pressed('KeyE') && DESKS.some((d) => this.dist(d.x, d.z + 1.6) < 1.2)) { this.endShift(false); return; }
      this.updateShift(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE CENTRAL - OPENS 06:00';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const desk = DESKS.find((d) => this.dist(d.x, d.z + 1.6) < 2.8) ?? null;
    const nearCage = this.dist(CAGE.x, CAGE.z - 1.4) < 2.6;
    const nearFlower = this.dist(FLOWER.x, FLOWER.z - 1.4) < 2.6;
    const nearCoffee = this.dist(COFFEE.x + 1.4, COFFEE.z) < 2.6;
    this.hint.textContent = desk ? 'E - Ticket shift · 5 min · 150-300 dollars'
      : nearCage ? (this.cageDay === dk ? 'LOST PROPERTY - RETURNED TODAY' : 'E - Return a lost item · +50 dollars')
      : nearFlower ? (this.flowerCd > 0 ? 'FLOWER KIOSK - BACK IN A MOMENT' : 'E - Bouquet · 10 dollars · +10 HP')
      : nearCoffee ? 'E - Coffee · 6 dollars · +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (desk) this.startShift();
    else if (nearCage && this.cageDay !== dk) {
      this.cageDay = dk;
      this.game.bus.emit('cash', { amount: 50, reason: 'lost property returned' });
      this.game.bus.emit('toast', { big: 'LOST ITEM RETURNED', small: 'A grateful traveller slips you 50 dollars' });
    } else if (nearFlower && this.flowerCd <= 0) {
      if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'The florist shakes her head' });
      else {
        this.game.bus.emit('cash', { amount: -10, reason: 'station bouquet' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.flowerCd = 30;
        this.game.bus.emit('toast', { big: 'FRESH BOUQUET', small: 'Sunflowers and harbour roses - +10 HP' });
      }
    } else if (nearCoffee) {
      if (this.game.player.cash < 6) this.game.bus.emit('toast', { big: 'NEED 6 DOLLARS', small: 'The barista sighs' });
      else {
        this.game.bus.emit('cash', { amount: -6, reason: 'station coffee' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.game.bus.emit('toast', { big: 'STATION COFFEE', small: '+10 HP' });
      }
    }
  }
}
