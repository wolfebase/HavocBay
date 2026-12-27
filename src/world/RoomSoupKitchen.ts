/**
 * S281 - The Tidewater Soup Kitchen: 24 x 13 m walk-in hall at (-117, -519), door on the +z wall facing +z. Room/INTERIORS pattern (id
 * 'soupkitchen'). A 6-burner range, a soup tureen line with 4 ladles, a bread
 * rack, 12 tables with 24 seats, a donation lockbox and a coat-room; 2 cooks,
 * 1 organiser and 12 guests on 08:00-22:00 routines, hall dark at night.
 * DO: E at the tureen line runs a 5-minute service shift serving 8 guests in
 * order (hold E 2 s each, serving twice resets) paying 120-250 dollars; E at
 * the lockbox runs a 90 s search - 2 good timing-bar hits find the missing
 * 200 dollar donation, a miss ends the search; E at the bread rack buys a
 * 5 dollar loaf (+15 HP). debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -117, CZ = -519;
const W = 24, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const TILE = 0xc9b99a, TILE_D = 0xb3a184, WALL = 0xd8c9ae, WALL_D = 0xbfae8f;
const WOOD = 0x8a6a42, WOOD_D = 0x5e4630, STEEL = 0x9aa4b0, STONE = 0x9a938a;
const SOUP = 0xd98a2e, SOUP_D = 0xb96e1e, BREAD = 0xc98d4a, RED = 0xb03a30, GREEN = 0x3f9a52, GOLD = 0xe8b83a;
const SHIFT_TIME = 300, HOLD = 2, LOAF_PRICE = 5, DONATION = 200, SEARCH_TIME = 90, SEARCH_HITS = 2;

interface Person { model: CharacterModel; phase: number; kind: 'cook' | 'organiser' | 'guest' | 'walker'; s: number }
interface Target { x: number; z: number; done: boolean; mesh: THREE.Mesh }

export class RoomSoupKitchen implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private targets: Target[] = [];
  private markerMat!: THREE.MeshStandardMaterial;
  private steam!: THREE.Points;
  private steamPos!: Float32Array;
  private steamSeed = new Float32Array(0);
  private tureenPos = { x: CX + 1, z: thisZ(-4.9) };
  private breadPos = { x: CX + 10, z: CZ - 3.6 };
  private lockboxPos = { x: CX - 11.1, z: CZ + 0.6 };
  private servingOn = false;
  private serveLeft = SHIFT_TIME;
  private serveNext = 0;
  private serveHold = 0;
  private searchOn = false;
  private searchLeft = SEARCH_TIME;
  private searchHits = 0;
  private searchMark = 0;
  private searchDir = 1;
  private loafCdUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).soupKitchen = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe8c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:430px;background:rgba(52,34,12,.92);border:1px solid #e8b83a;border-radius:10px;padding:12px 16px;color:#ffe8c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(232,184,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd98a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#d98a2e,#ffd98a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#3a2410;border:1px solid #e8b83a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      guests: this.people.filter((p) => p.kind === 'guest' || p.kind === 'walker').length,
      serving: this.servingOn, searching: this.searchOn, serveNext: this.serveNext,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'soupkitchen-root'; this.game.gfx.scene.add(root);
    const r = new Room('Tidewater Soup Kitchen', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 29; i++) for (let j = 0; j < 15; j++)
      k.box(this.X(-HW + 0.4 + i * 0.82), FY, this.Z(-HD + 0.43 + j * 0.85), 0.82, 0.02, 0.85, (i + j) % 2 === 0 ? TILE : TILE_D, 0, 0, 0.3);
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, WALL_D);
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    k.box(this.X(-6), FY, this.Z(HD), 10, H, 0.15, WALL);
    k.box(this.X(6), FY, this.Z(HD), 10, H, 0.15, WALL_D);
    k.box(CX, FY + 2.6, this.Z(HD), 2.2, H - 2.6, 0.15, WALL);
    r.solid(this.X(-6), FY, this.Z(HD), 5, H / 2, 0.08);
    r.solid(this.X(6), FY, this.Z(HD), 5, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6), FY, this.Z(HD), 2.4, 1.1, 0.15, WALL_D);
      k.box(this.X(s * 6), FY + 2.5, this.Z(HD), 2.4, H - 2.5, 0.15, WALL_D);
      pane(r.ext, this.X(s * 6), FY + 1.1, this.Z(HD), 2.4, 1.4, 0.03, 'soupkitchen-glass');
      r.window(this.X(s * 6), FY + 1.8, this.Z(HD), 0, 1, 1.2);
      r.impostor(glowPanel(this.X(s * 6), FY + 1.1, this.Z(HD + 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'soupkitchen-impostor'));
    }
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    k.box(CX, FY + H, CZ, W + 0.2, 0.12, D + 0.2, STONE);
    for (const [u, v] of [[-9, -1], [-3, -1], [3, -1], [9, -1], [0, 3.4], [-6, 3.4], [6, 3.4]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.6);
    this.buildRange(r);
    this.buildTureens(r);
    this.buildTables(r);
    this.buildBread(r);
    this.buildLockbox(r);
    this.buildCoats(r);
    this.buildSteam(r);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), 0xffd9a0);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.tureenPos.x + 1.2, y: FY, z: this.tureenPos.z + 1.4, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Tidewater Soup Kitchen@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, STONE);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, SOUP); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, SOUP); }
    roomShell(r, ex, 0xd8c9ae, true, 4);
    ex.flush(r.ext, 'soupkitchen-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#3a2410'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#e8b83a'; g.shadowBlur = 16; g.fillStyle = '#ffe8c8'; g.fillText('TIDEWATER SOUP KITCHEN', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(HD) + 0.12); sign.name = 'soupkitchen-sign';
    r.ext.add(sign);
  }

  private buildRange(r: Room) {
    const k = r.kit;
    k.box(this.X(-5.5), FY, this.Z(-4.9), 7, 0.9, 1.4, STEEL);
    k.box(this.X(-5.5), FY + 0.9, this.Z(-4.9), 7.1, 0.08, 1.5, STONE);
    for (let i = 0; i < 6; i++) {
      const x = this.X(-8 + i * 1.1);
      k.lump(x, FY + 1.12, this.Z(-4.9), 0.3, 0.08, 0.3, RED, 0, 1.2);
      k.lump(x, FY + 1.25, this.Z(-4.9), 0.34, 0.22, 0.34, STEEL, 0, 0.3);
    }
    k.box(this.X(-8.6), FY, this.Z(-4.9), 0.3, 2.2, 0.3, STEEL);
    k.box(this.X(-8.6), FY + 2.2, this.Z(-4.9), 0.7, 0.6, 0.7, STONE);
    r.solid(this.X(-5.5), FY, this.Z(-4.9), 3.5, 0.45, 0.7);
    r.lamp(this.X(-5.5), FY + 2.2, this.Z(-4.9), 3.6);
  }

  private buildTureens(r: Room) {
    const k = r.kit;
    this.markerMat = new THREE.MeshStandardMaterial({ color: SOUP, emissive: GOLD, emissiveIntensity: 1.8, roughness: 0.4 });
    k.box(this.tureenPos.x, FY, this.tureenPos.z, 8.4, 0.9, 1.4, WOOD);
    k.box(this.tureenPos.x, FY + 0.92, this.tureenPos.z, 8.5, 0.06, 1.5, WOOD_D);
    for (let i = 0; i < 4; i++) {
      const x = this.tureenPos.x - 3 + i * 2;
      k.lump(x, FY + 1.12, this.tureenPos.z, 0.55, 0.3, 0.45, STEEL, 0, 0.4);
      k.lump(x, FY + 1.3, this.tureenPos.z, 0.45, 0.12, 0.36, SOUP, 0, 1.4);
      k.lump(x + 0.5, FY + 1.35, this.tureenPos.z, 0.05, 0.45, 0.05, STEEL, 0, 0.4);
      r.look(x, FY, this.tureenPos.z + 1.2, Math.PI);
    }
    for (let i = 0; i < 8; i++) {
      const x = this.X(-4.5 + i * 1.35);
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.5, 0.14), this.markerMat);
      m.position.set(x, FY + 1.6, this.Z(-3.4)); m.name = `soupkitchen-guest-marker-${i}`;
      r.group.add(m);
      this.targets.push({ x, z: this.Z(-3.4), done: false, mesh: m });
    }
    r.solid(this.tureenPos.x, FY, this.tureenPos.z, 4.2, 0.45, 0.7);
    r.lamp(this.tureenPos.x, FY + 2.2, this.tureenPos.z, 3.8);
  }

  private buildTables(r: Room) {
    const k = r.kit;
    const xs = [-8.5, -2.5, 3.5, 9];
    for (const z of [0.6, 2.9, 4.9]) {
      for (const x of xs) {
        const wx = this.X(x), wz = this.Z(z);
        k.box(wx, FY + 0.72, wz, 1.9, 0.08, 1.1, WOOD);
        k.box(wx - 0.8, FY, wz - 0.4, 0.1, 0.72, 0.1, WOOD_D);
        k.box(wx + 0.8, FY, wz - 0.4, 0.1, 0.72, 0.1, WOOD_D);
        k.box(wx - 0.8, FY, wz + 0.4, 0.1, 0.72, 0.1, WOOD_D);
        k.box(wx + 0.8, FY, wz + 0.4, 0.1, 0.72, 0.1, WOOD_D);
        k.lump(wx - 0.4, FY + 0.85, wz, 0.28, 0.1, 0.22, SOUP, 0, 1.2);
        k.lump(wx + 0.4, FY + 0.85, wz, 0.28, 0.1, 0.22, SOUP, 0, 1.2);
        r.seat(wx, FY, wz - 0.95, Math.PI); r.seat(wx, FY, wz + 0.95, 0);
        r.solid(wx, FY, wz, 0.95, 0.36, 0.55);
      }
    }
  }

  private buildBread(r: Room) {
    const k = r.kit;
    const { x, z } = this.breadPos;
    k.box(x, FY, z, 1.6, 0.8, 0.9, WOOD_D);
    for (let s = 0; s < 3; s++) {
      k.box(x, FY + 1.0 + s * 0.55, z, 1.7, 0.06, 1.0, WOOD);
      for (let i = 0; i < 4; i++) k.lump(x - 0.6 + i * 0.4, FY + 1.1 + s * 0.55, z, 0.16, 0.12, 0.3, BREAD, 0, 0.6);
    }
    r.solid(x, FY, z, 0.8, 0.4, 0.45);
    r.lamp(x, FY + 2.2, z, 3.2);
  }

  private buildLockbox(r: Room) {
    const k = r.kit;
    const { x, z } = this.lockboxPos;
    k.box(x, FY, z, 0.6, 1.0, 1.4, GREEN);
    k.box(x, FY + 1.0, z, 0.64, 0.08, 1.44, GOLD);
    k.lump(x - 0.35, FY + 0.7, z, 0.08, 0.25, 0.25, GOLD, 0, 1.8);
    r.solid(x, FY, z, 0.3, 0.5, 0.7);
    r.lamp(x, FY + 2.2, z, 3.0);
  }

  private buildCoats(r: Room) {
    const k = r.kit;
    k.box(this.X(-10.6), FY, this.Z(-1), 0.12, 2.2, 4.2, WALL_D);
    k.box(this.X(-10.6), FY + 2.2, this.Z(-1), 2.2, 0.1, 4.2, WALL_D);
    for (let i = 0; i < 5; i++) {
      const z = this.Z(-2.2 + i * 0.9);
      k.lump(this.X(-10.5), FY + 1.7, z, 0.08, 0.5, 0.08, WOOD, 0, 0);
      k.lump(this.X(-10.4), FY + 1.2, z, 0.14, 0.5, 0.22, [RED, 0x3a5a8a, 0x6a7a3a, 0x7a4a6a, 0x4a6a7a][i], 0, 0.3);
    }
    r.solid(this.X(-10.6), FY, this.Z(-1), 0.06, 1.1, 2.1);
    r.lamp(this.X(-10.6), FY + 1.9, this.Z(-1), 2.8);
  }

  private buildSteam(r: Room) {
    const N = 120;
    this.steamPos = new Float32Array(N * 3);
    this.steamSeed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      this.steamSeed[i] = Math.random();
      this.steamPos[i * 3] = this.tureenPos.x - 3.5 + Math.random() * 7;
      this.steamPos[i * 3 + 1] = FY + 1.4 + Math.random() * 1.4;
      this.steamPos[i * 3 + 2] = this.tureenPos.z + (Math.random() - 0.5) * 0.8;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.steamPos, 3));
    this.steam = new THREE.Points(geo, new THREE.PointsMaterial({ color: 0xfff0d8, size: 0.5, transparent: true, opacity: 0.35, depthWrite: false }));
    this.steam.name = 'soupkitchen-steam'; r.group.add(this.steam);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s });
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(-6.4), this.Z(-4.4), Math.PI, 'idle', 'cook');
    this.person(true, this.X(-4.6), this.Z(-4.4), Math.PI, 'idle', 'cook');
    this.person(false, this.tureenPos.x + 1.2, this.tureenPos.z + 1.2, Math.PI, 'idle', 'organiser');
    for (let i = 0; i < 8; i++) this.person(i % 2 === 1, this.targets[i].x, this.targets[i].z, Math.PI, 'idle', 'guest', i);
    this.person(true, 0, 0, 0, 'walk', 'walker', 2.1);
    this.person(false, 0, 0, 0, 'walk', 'walker', 9.4);
    this.person(true, 0, 0, 0, 'walk', 'walker', 16.0);
    this.person(false, 0, 0, 0, 'walk', 'walker', 22.5);
  }

  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = -8.5, x1 = 8.5, z0 = -1.2, z1 = 4.0;
    const L1 = x1 - x0, L2 = z1 - z0, per = 2 * L1 + 2 * L2;
    s = ((s % per) + per) % per;
    if (s < L1) { out.x = x0 + s; out.z = z0; out.yaw = Math.PI / 2; }
    else if (s < L1 + L2) { out.x = x1; out.z = z0 + (s - L1); out.yaw = 0; }
    else if (s < 2 * L1 + L2) { out.x = x1 - (s - L1 - L2); out.z = z1; out.yaw = -Math.PI / 2; }
    else { out.x = x0; out.z = z1 - (s - 2 * L1 - L2); out.yaw = Math.PI; }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const out = { x: 0, z: 0, yaw: 0 };
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'cook') p.model.object.rotation.y = Math.PI + Math.sin(t * 1.1 + p.phase) * 0.2;
      else if (p.kind === 'organiser') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.7 + p.phase) * 0.15;
      else if (p.kind === 'guest') p.model.object.rotation.y = Math.PI + Math.sin(t * 0.9 + p.phase) * 0.25;
      else {
        p.s += dt * 0.85;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      }
    }
    for (let i = 0; i < this.targets.length; i++) {
      const m = this.targets[i].mesh;
      m.visible = this.servingOn && i === this.serveNext;
      if (m.visible) m.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2); else m.scale.setScalar(1);
    }
    if (this.steam) {
      this.steam.visible = open;
      if (open) {
        const a = this.steamPos;
        for (let i = 0; i < this.steamSeed.length; i++) {
          a[i * 3 + 1] += dt * (0.3 + this.steamSeed[i] * 0.25);
          a[i * 3] += Math.sin(t * 0.8 + this.steamSeed[i] * 9) * dt * 0.2;
          if (a[i * 3 + 1] > FY + 3.0) a[i * 3 + 1] = FY + 1.4;
        }
        (this.steam.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      }
    }
  }

  private startServing() {
    this.servingOn = true; this.serveLeft = SHIFT_TIME; this.serveNext = 0; this.serveHold = 0;
    for (const tg of this.targets) tg.done = false;
    this.pTitle.textContent = 'SERVICE SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SERVICE SHIFT', small: 'Serve 8 guests in order - hold E for 2 s at each marker' });
  }

  private endServing(pay: boolean) {
    const done = this.targets.filter((tg) => tg.done).length;
    this.servingOn = false; this.serveHold = 0; this.panel.style.display = 'none';
    if (pay && done > 0) {
      const amount = Math.min(250, 120 + 16 * done);
      this.game.bus.emit('cash', { amount, reason: 'soup kitchen service shift' });
      this.game.bus.emit('toast', { big: 'SERVICE DONE', small: `${done}/8 guests served: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No guests served - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The guests keep their bowls' });
  }

  private updateServing(dt: number) {
    this.serveLeft -= dt;
    if (this.serveLeft <= 0) { this.endServing(true); return; }
    const tg = this.targets[this.serveNext];
    if (!tg) { this.endServing(true); return; }
    for (let i = 0; i < this.targets.length; i++) {
      const d = this.targets[i];
      if (!d.done || i === this.serveNext) continue;
      if (this.dist(d.x, d.z) < 2.2 && this.game.input.down('KeyE')) {
        d.done = false; this.serveHold = 0;
        this.serveNext = this.targets.findIndex((x) => !x.done);
        this.game.bus.emit('toast', { big: 'RE-SERVE', small: 'A guest served twice needs serving again' });
        return;
      }
    }
    if (this.dist(tg.x, tg.z) < 2.4 && this.game.input.down('KeyE')) {
      this.serveHold += dt;
      this.pFill.style.width = `${(this.serveHold / HOLD * 100).toFixed(0)}%`;
      if (this.serveHold >= HOLD) {
        tg.done = true; this.serveHold = 0;
        this.serveNext = this.targets.findIndex((x) => !x.done);
        if (this.serveNext < 0) this.endServing(true);
      }
    } else {
      this.serveHold = Math.max(0, this.serveHold - dt * 2);
      this.pFill.style.width = `${(this.serveHold / HOLD * 100).toFixed(0)}%`;
    }
    const label = `GUEST ${Math.min(this.serveNext + 1, 8)}/8 - go to the pulsing marker, hold E ${(this.serveHold / HOLD * 100).toFixed(0)}% - ${Math.ceil(this.serveLeft)} s left`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
  }

  private startSearch() {
    this.searchOn = true; this.searchLeft = SEARCH_TIME; this.searchHits = 0; this.searchMark = 0; this.searchDir = 1;
    this.pTitle.textContent = 'LOCKBOX SEARCH'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'LOCKBOX SEARCH', small: 'Press E when the marker is in the gold zone - 2 hits finds the donation' });
  }

  private endSearch(pay: boolean) {
    this.searchOn = false; this.panel.style.display = 'none';
    if (pay) {
      this.game.bus.emit('cash', { amount: DONATION, reason: 'missing soup kitchen donation' });
      this.game.bus.emit('toast', { big: 'DONATION FOUND', small: `+${DONATION} dollars - the missing donation is back` });
    } else {
      this.game.bus.emit('toast', { big: 'SEARCH OVER', small: 'The lockbox keeps its secret' });
    }
  }

  private updateSearch(dt: number) {
    this.searchLeft -= dt;
    if (this.searchLeft <= 0) { this.endSearch(false); return; }
    this.searchMark += this.searchDir * dt * 1.4;
    if (this.searchMark > 1) { this.searchMark = 1; this.searchDir = -1; }
    if (this.searchMark < 0) { this.searchMark = 0; this.searchDir = 1; }
    this.pFill.style.width = `${(this.searchMark * 100).toFixed(0)}%`;
    const label = `HITS ${this.searchHits}/${SEARCH_HITS} - marker at ${(this.searchMark * 100).toFixed(0)}% (gold zone 42-58%) - ${Math.ceil(this.searchLeft)} s left`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
    if (this.game.input.pressed('KeyE')) {
      if (this.searchMark >= 0.42 && this.searchMark <= 0.58) {
        this.searchHits++;
        this.game.bus.emit('toast', { big: 'GOOD HIT', small: `${this.searchHits}/${SEARCH_HITS} - the lockbox clicks open a crack` });
        if (this.searchHits >= SEARCH_HITS) this.endSearch(true);
      } else {
        this.game.bus.emit('toast', { big: 'MISS', small: 'The lockbox rattles - the search ends' });
        this.endSearch(false);
      }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const near = Math.hypot(p.x - CX, p.z - CZ);
    if (near < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#e8b83a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.searchOn) {
      if (near > 600 || this.game.player.vehicle || !this.open() || this.dist(this.lockboxPos.x, this.lockboxPos.z) > 4) { this.endSearch(false); return; }
      this.updateSearch(dt); this.hint.style.opacity = '0'; return;
    }
    if (this.servingOn) {
      if (near > 600 || this.game.player.vehicle || !this.open()) { this.endServing(false); return; }
      this.updateServing(dt); this.hint.style.opacity = '0'; return;
    }
    if (near > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE TIDEWATER SOUP KITCHEN - CLOSED (08:00-22:00)';
      this.hint.style.opacity = near < 60 ? '1' : '0';
      return;
    }
    const nearTureen = this.dist(this.tureenPos.x, this.tureenPos.z) < 3.4;
    const nearBread = this.dist(this.breadPos.x, this.breadPos.z) < 2.6;
    const nearLockbox = this.dist(this.lockboxPos.x, this.lockboxPos.z) < 2.4;
    this.hint.textContent = nearTureen ? 'E - Service shift (5 min, 8 guests)' : nearLockbox ? 'E - Search the lockbox (90 s)' : nearBread ? `E - Loaf - ${LOAF_PRICE} dollars - +15 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearTureen) this.startServing();
    else if (nearLockbox) this.startSearch();
    else if (nearBread) {
      if (this.game.time < this.loafCdUntil) { this.game.bus.emit('toast', { big: 'BREAD RACK', small: 'The loaves are still warm - give it a moment' }); return; }
      if (this.game.player.cash < LOAF_PRICE) this.game.bus.emit('toast', { big: 'BREAD RACK', small: `A loaf is ${LOAF_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -LOAF_PRICE, reason: 'soup kitchen loaf' });
        this.heal(15); this.loafCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'FRESH LOAF', small: '+15 HP - still warm from the oven' });
      }
    }
  }
}

function thisZ(v: number) { return CZ + v; }
