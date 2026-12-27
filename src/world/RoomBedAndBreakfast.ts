/**
 * S355 - Bayline Bed and Breakfast: 22 x 13 m walk-in at block centre (41, -287), north door on the
 * north wall facing -z. Built on the Room / INTERIORS pattern (id 'bedandbreakfast'), so InteriorLife
 * opens the door and portal-culls the room. Inside: 6-bed lounge with a fireplace, breakfast kitchen
 * with a 4-seat table and coffee machine, reception desk, tea trolley and 3 guest bedrooms behind it.
 * 1 landlady + 1 cook + 6 guests on hour routines. DO: E at reception to check in (40 dollars, 4 in-game
 * hours, persisted), sleep in a rented bedroom bed to skip 8 hours and heal, E at the coffee machine for
 * a 5-minute breakfast shift (6 guests, A/D coffee/tea/toast, hold E 2 s), E at a guest for a job hint.
 * Open 07:00-23:00. Procedural only. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = -287;
const W = 22, D = 13, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x6b4a28, CREAM = 0xf6f0e0, PAPER = 0xf2ead8;
const RUG = 0x9a3a4a, TEAL = 0x2a7a72, GOLD = 0xf5c542, AMBER = 0xd99a2b;
const IRON = 0x3c4148, BRICK = 0x8a4a3a, SAGE = 0x7a9a6a, SKY = 0x5ab0d8, BLANKET = 0xd86a4a;
const ORDERS = ['coffee', 'tea', 'toast'];
const HINTS: { x: number; z: number; name: string }[] = [
  { x: 137, z: -522, name: 'Comic Shop print shift' }, { x: -287, z: 41, name: 'Fish Market stalls' },
  { x: 205, z: 369, name: 'Aquarium kiosk' }, { x: -123, z: 41, name: 'Ironworks gym' },
  { x: 296, z: 452, name: 'Flamingo Motel desk' }, { x: 41, z: 205, name: 'Public Library desk' },
];
const SHIFT_TIME = 300, SHIFT_N = 6, STAY_SECS = 240;

interface Person { model: CharacterModel; phase: number; kind: 'landlady' | 'cook' | 'guest'; hx: number; hz: number; hyaw: number; shown: boolean; }
interface BedSpot { x: number; z: number; yaw: number; room: number }

export class RoomBedAndBreakfast implements System {
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement; private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement; private pFill: HTMLDivElement; private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private beds: BedSpot[] = [];
  private mode: 'none' | 'shift' = 'none';
  private mLeft = 0; private idx = 0; private sel = 0; private targets: number[] = []; private holdT = 0;
  private startX = 0; private startZ = 0; private visible = false; private dimmed = false; private lastBody = '';
  private served = 0; private checks = 0; private sleeps = 0; private chats = 0;
  private checkedIn = false; private roomNo = 0; private until = 0; private hintUntil = 0;
  private hintX = 0; private hintZ = 0; private hintName = '';

  constructor(private game: Game) {
    (game as any).bedAndBreakfast = this;
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-bnb') ?? 'null') as { room?: number; until?: number } | null;
      if (s && s.room && game.time < (s.until ?? 0)) { this.checkedIn = true; this.roomNo = s.room; this.until = s.until ?? 0; }
    } catch { /* private mode */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(36,22,8,.93);border:1px solid #d99a2b;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,154,43,.35)';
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
    this.build(); this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, guests: this.people.filter(p => p.kind === 'guest').length,
      checkedIn: this.checkedIn && this.game.time < this.until, room: this.roomNo, served: this.served,
      checks: this.checks, sleeps: this.sleeps, mode: this.mode, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'bnb-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Bed and Breakfast', this.game.world, root, 0xffe2b8);
    this.room = r; const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0xb99a6a : 0xa8885a, 0, 0, 4);
    // shell walls (north wall has the door + two windows; south wall partitioned later)
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 7.4), FY + 1.05, this.Z(-HD), 4.6, 0.05, 0.05, GOLD, 0, 1.2);
      pane(r.ext, this.X(s * 7.4), FY + 1.1, this.Z(-HD), 4.6, 1.4, 0.03, 'bnb-glass');
      r.window(this.X(s * 7.4), FY + 1.8, this.Z(-HD), 0, -1, 2.3);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.8, H - 2.3, 0.15, CREAM); r.solid(CX, FY + 2.3, this.Z(-HD), 0.9, (H - 2.3) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4efe2, true);
    for (const u of [-8, -2.5, 3, 8]) for (const v of [-3.5, 1.5, 4.8]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, -0.5], [0, -0.5], [6, -0.5], [-7.5, 4.8], [0, 4.8], [7.5, 4.8]]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, WOOD_D, 3.4);
    this.buildFront(r); this.buildLounge(r); this.buildBedrooms(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), AMBER);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-6), y: FY, z: this.Z(-2.6), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bayline Bed and Breakfast@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0xf6f0e0, false, 4);
    ex.flush(r.ext, 'bnb-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(860, 80, (g) => {
      g.fillStyle = '#2a1c10'; g.fillRect(0, 0, 860, 80);
      g.font = 'bold 36px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd97a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('BAYLINE BED AND BREAKFAST', 430, 42);
      g.fillStyle = '#d99a2b'; g.fillRect(30, 14, 90, 10); g.fillRect(740, 14, 90, 10);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13.5, 1.26), this.signMat);
    sign.position.set(CX, FY + H + 0.63, this.Z(-HD) - 0.12); sign.name = 'bnb-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildFront(r: Room) {
    const k = r.kit;
    // reception desk (landlady) at u -6, v -3.2
    k.box(this.X(-6), FY, this.Z(-3.2), 3.4, 0.9, 1.1, WOOD_D);
    k.box(this.X(-6), FY + 0.9, this.Z(-3.2), 3.6, 0.08, 1.25, WOOD);
    k.box(this.X(-6), FY + 1.25, this.Z(-3.2), 1.1, 0.35, 0.5, PAPER, 0, 0.9);
    k.box(this.X(-7), FY + 1.05, this.Z(-3.2), 0.4, 0.3, 0.4, GOLD, 0, 1.2);
    r.solid(this.X(-6), FY, this.Z(-3.2), 1.8, 1.0, 0.6); r.look(this.X(-6), FY, this.Z(-2.2), 0); r.seat(this.X(-6), FY, this.Z(-2.2), 0);
    // coffee machine + breakfast counter (cook) at u 6, v -3.2
    k.box(this.X(6), FY, this.Z(-3.2), 3.4, 0.9, 1.1, TEAL);
    k.box(this.X(6), FY + 0.9, this.Z(-3.2), 3.6, 0.08, 1.25, CREAM);
    k.box(this.X(5.2), FY + 0.95, this.Z(-3.2), 0.7, 0.7, 0.7, IRON); k.box(this.X(5.2), FY + 1.6, this.Z(-3.2), 0.5, 0.08, 0.5, GOLD, 0, 1.3);
    for (let i = 0; i < 4; i++) k.box(this.X(6.4 + i * 0.4), FY + 1.0, this.Z(-3.2), 0.28, 0.18, 0.28, [0x8a3a2a, 0x2a6a4a, 0xc8a060, 0xf2ead8][i], 0, 0.8);
    r.solid(this.X(6), FY, this.Z(-3.2), 1.8, 1.0, 0.6); r.look(this.X(6), FY, this.Z(-2.2), 0);
    // tea trolley centre front
    k.box(CX, FY + 0.65, this.Z(-2.2), 1.6, 0.06, 0.9, GOLD);
    for (const [du, dv] of [[-0.7, -0.35], [0.7, -0.35], [-0.7, 0.35], [0.7, 0.35]]) k.box(this.X(du), FY, this.Z(-2.2 + dv), 0.06, 0.65, 0.06, IRON);
    for (let i = 0; i < 3; i++) k.box(this.X(-0.5 + i * 0.5), FY + 0.72, this.Z(-2.2), 0.3, 0.14, 0.3, PAPER, 0, 0.9);
    r.solid(CX, FY, this.Z(-2.2), 0.85, 0.7, 0.5);
    // breakfast table 4 seats at u 0, v 0.4
    k.box(CX, FY + 0.72, this.Z(0.4), 2.8, 0.06, 1.4, WOOD);
    for (const [du, dv] of [[-1.3, -0.6], [1.3, -0.6], [-1.3, 0.6], [1.3, 0.6]]) k.box(this.X(du), FY, this.Z(0.4 + dv), 0.09, 0.72, 0.09, WOOD_D);
    for (const [du, dv, yaw] of [[-1.7, 0.4, Math.PI / 2], [1.7, 0.4, -Math.PI / 2], [0, -1.1, 0], [0, 1.9, Math.PI]] as const) {
      k.box(this.X(du), FY, this.Z(dv), 0.55, 0.45, 0.55, RUG); r.seat(this.X(du), FY, this.Z(dv), yaw);
    }
    r.look(CX, FY, this.Z(-1.2), 0);
  }

  private buildLounge(r: Room) {
    const k = r.kit;
    // fireplace at u 0, v 2.6 facing north
    k.box(CX, FY, this.Z(3.1), 3.2, 2.2, 0.5, BRICK); k.box(CX, FY + 2.2, this.Z(3.1), 3.6, 0.25, 0.7, WOOD_D);
    k.box(CX, FY, this.Z(2.85), 1.6, 1.3, 0.1, 0x14100c); k.box(CX, FY + 0.45, this.Z(2.8), 1.0, 0.9, 0.08, 0xff8a3a, 0, 1.6);
    k.box(CX - 1.2, FY + 1.6, this.Z(2.9), 0.3, 0.5, 0.15, GOLD, 0, 1.0); k.box(CX + 1.2, FY + 1.6, this.Z(2.9), 0.3, 0.5, 0.15, GOLD, 0, 1.0);
    r.solid(CX, FY, this.Z(3.1), 1.8, 1.6, 0.35); r.lamp(CX, FY + 1.2, this.Z(2.4), 4.5); r.look(CX, FY, this.Z(1.6), Math.PI);
    // rug + 6 lounge beds are instanced with the bedroom beds below
    k.box(CX, FY + 0.01, this.Z(1.4), 9, 0.03, 4.6, RUG, 0, 0, 4);
  }

  private buildBedrooms(r: Room) {
    const k = r.kit;
    // partition at v 3.6 with gaps at u -7.5, 0, 7.5
    const segs: [number, number][] = [[-HW, -8.6], [-6.4, -0.8], [0.8, 6.4], [8.6, HW]];
    for (const [a, b] of segs) { k.box(this.X((a + b) / 2), FY, this.Z(3.6), b - a, H, 0.15, CREAM); r.solid(this.X((a + b) / 2), FY, this.Z(3.6), (b - a) / 2, H / 2, 0.08); }
    for (const u of [-7.5, 0, 7.5]) { k.box(this.X(u), FY + 2.4, this.Z(3.6), 1.6, H - 2.4, 0.15, CREAM); r.solid(this.X(u), FY + 2.4, this.Z(3.6), 0.8, (H - 2.4) / 2, 0.08); }
    for (const s of [-1, 1]) { k.box(this.X(s * 3.6), FY, this.Z(5.0), 0.15, H, 3.0, CREAM); r.solid(this.X(s * 3.6), FY, this.Z(5.0), 0.08, H / 2, 1.5); }
    // merged beds: 6 lounge singles along west/east walls + 1 double per bedroom (9 total)
    const defs: [number, number, number, number][] = [
      [-9.9, -1.0, Math.PI / 2, 0], [-9.9, 1.1, Math.PI / 2, 0], [-9.9, 3.1, Math.PI / 2, 0],
      [9.9, -1.0, -Math.PI / 2, 0], [9.9, 1.1, -Math.PI / 2, 0], [9.9, 3.1, -Math.PI / 2, 0],
      [-7.5, 5.0, 0, 1], [0, 5.0, 0, 2], [7.5, 5.0, 0, 3],
    ];
    defs.forEach((d, i) => {
      const bedCol = i < 6 ? [SAGE, TEAL, BLANKET][i % 3] : [BLANKET, SKY, TEAL][i - 6];
      k.box(this.X(d[0]), FY, this.Z(d[1]), 1.15, 0.32, 2.1, WOOD_D, d[2]);
      k.box(this.X(d[0]), FY + 0.32, this.Z(d[1]), 1.05, 0.18, 2.0, bedCol, d[2]);
      this.beds.push({ x: this.X(d[0]), z: this.Z(d[1]), yaw: d[2], room: d[3] });
      k.box(this.X(d[0]) - Math.sin(d[2]) * 0.85, FY + 0.52, this.Z(d[1]) - Math.cos(d[2]) * 0.85, 0.7, 0.12, 0.45, PAPER, 0, 0.7);
      k.box(this.X(d[0]) - Math.sin(d[2]) * 1.05, FY, this.Z(d[1]) - Math.cos(d[2]) * 1.05, 0.15, 1.0, 1.2, WOOD_D);
      r.solid(this.X(d[0]), FY, this.Z(d[1]), 0.6, 0.5, 1.1);
    });
    // wardrobe + desk + lamp in each bedroom
    for (const cu of [-7.5, 0, 7.5]) {
      k.box(this.X(cu - 2.6), FY, this.Z(6.1), 1.2, 2.1, 0.6, WOOD_D); r.solid(this.X(cu - 2.6), FY, this.Z(6.1), 0.65, 1.1, 0.35);
      k.box(this.X(cu + 2.6), FY + 0.72, this.Z(4.6), 1.5, 0.06, 0.7, WOOD);
      for (const du of [-0.7, 0.7]) k.box(this.X(cu + 2.6 + du), FY, this.Z(4.6), 0.08, 0.72, 0.08, WOOD_D);
      k.box(this.X(cu + 1.6), FY + 1.4, this.Z(4.2), 0.12, 0.5, 0.12, GOLD, 0, 1.4); r.lamp(this.X(cu + 1.6), FY + 1.4, this.Z(4.2), 3.2);
      r.seat(this.X(cu + 2.6), FY, this.Z(4.0), Math.PI);
    }
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.3 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, hx: x, hz: z, hyaw: yaw, shown: false });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.woman, true, this.X(-6), this.Z(-2.2), 0, 'landlady');
    this.person(MODELS.man, false, this.X(6), this.Z(-2.2), 0, 'cook');
    const guests: [number, number, number, boolean][] = [
      [-1.7, 0.4, Math.PI / 2, true], [1.7, 0.4, -Math.PI / 2, false], [0, -1.1, 0, false], [0, 1.9, Math.PI, true],
      [-3.5, 1.4, Math.PI, false], [3.5, 1.4, Math.PI, true],
    ];
    for (const [u, v, yaw, f] of guests) this.person(f ? MODELS.woman : MODELS.man, f, this.X(u), this.Z(v), yaw, 'guest');
  }

  private tickRoom(t: number, dt: number) {
    if (Math.hypot(this.game.gfx.camera.position.x - CX, this.game.gfx.camera.position.z - CZ) > 200) return;
    const open = this.open();
    const far = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600;
    const cam = this.game.gfx.camera.position;
    const hour = this.game.gfx.timeOfDay;
    for (const p of this.people) {
      const guest = p.kind === 'guest';
      const guestOut = guest && hour >= 10 && hour < 17;
      const o = p.model.object;
      let want = open && !guestOut;
      if (!want && (Math.hypot(cam.x - o.position.x, cam.z - o.position.z) < 60
        || (this.game.player.vehicle && Math.hypot(this.game.player.position.x - o.position.x, this.game.player.position.z - o.position.z) < 60))) want = true;
      if (want !== p.shown) { p.shown = want; o.visible = want; }
      if (!want || far) continue;
      p.model.update(dt);
      if (p.kind === 'landlady') o.rotation.y = Math.sin(t * 0.5 + p.phase) * 0.3;
      else if (p.kind === 'cook') o.rotation.y = Math.sin(t * 1.1 + p.phase) * 0.45;
      else o.rotation.y = p.hyaw + Math.sin(t * 0.4 + p.phase) * 0.18;
    }
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }
  private endShift(pay: boolean) {
    if (this.mode === 'shift' && pay) {
      const gain = 120 + Math.round(130 * Math.max(0, this.mLeft / SHIFT_TIME));
      this.game.bus.emit('cash', { amount: gain, reason: 'bnb breakfast shift' });
      this.game.bus.emit('toast', { big: 'BREAKFAST SERVED', small: `6 guests fed - +${gain} dollars` });
    } else if (this.mode === 'shift') this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: 'The coffee machine ticks over' });
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }
  private updateShift(dt: number) {
    this.mLeft -= dt;
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + 2) % 3;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % 3;
    if (this.dist(this.X(6), this.Z(-2.2)) < 3.5 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      if (this.holdT >= 2) {
        this.holdT = 0;
        if (this.sel === this.targets[this.idx]) { this.idx++; this.served++; if (this.idx >= SHIFT_N) { this.endShift(true); return; } }
        else { this.game.shake += 0.01; this.game.bus.emit('toast', { big: 'WRONG ORDER', small: `Guest ${this.idx + 1} wanted ${ORDERS[this.targets[this.idx]]} - the tray goes back` }); }
      }
    } else this.holdT = Math.max(0, this.holdT - dt * 3);
    const body = `GUEST ${this.idx + 1}/${SHIFT_N} - wants ${ORDERS[this.targets[this.idx]]} (A/D: ${ORDERS[this.sel]}${this.sel === this.targets[this.idx] ? ' OK' : ''}) - hold E ${Math.round(this.holdT * 50)}% - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.idx / SHIFT_N * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.holdT / 2 * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endShift(false);
  }

  private checkIn() {
    if (this.checkedIn && this.game.time < this.until) {
      this.game.bus.emit('toast', { big: 'ALREADY CHECKED IN', small: `Room 10${this.roomNo} is yours until it expires` }); return;
    }
    if (this.game.player.cash < 40) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A room costs 40 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -40, reason: 'bnb check-in' });
    this.roomNo = 1 + Math.floor(Math.random() * 3); this.checkedIn = true; this.until = this.game.time + STAY_SECS; this.checks++;
    try { localStorage.setItem('havocbay-bnb', JSON.stringify({ room: this.roomNo, until: this.until })); } catch { /* private mode */ }
    this.game.bus.emit('toast', { big: 'CHECKED IN', small: `Room 10${this.roomNo} for 4 in-game hours - 40 dollars` });
  }
  private sleepInBed(bed: BedSpot) {
    if (!this.checkedIn || this.game.time >= this.until) { this.game.bus.emit('toast', { big: 'NO ROOM', small: 'Check in at reception first (40 dollars)' }); return; }
    if (bed.room !== this.roomNo) { this.game.bus.emit('toast', { big: 'WRONG BED', small: `Your room is 10${this.roomNo}` }); return; }
    this.sleeps++; this.game.player.health = 100;
    this.game.gfx.timeOfDay = (this.game.gfx.timeOfDay + 8) % 24;
    this.game.bus.emit('toast', { big: 'SWEET DREAMS', small: `Room 10${this.roomNo} - 8 hours pass, health restored` });
  }
  private chatGuest() {
    const h = HINTS[this.chats % HINTS.length]; this.chats++;
    this.hintUntil = this.game.time + 600; this.hintX = h.x; this.hintZ = h.z; this.hintName = h.name;
    this.game.bus.emit('toast', { big: 'GOSSIP', small: `${h.name} is hiring - blip marked for 10 minutes` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (this.checkedIn && this.game.time >= this.until) this.checkedIn = false;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd97a' });
    if (this.game.time < this.hintUntil) this.game.frameBlips.push({ x: this.hintX, z: this.hintZ, color: '#7be495', size: 2 });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.mode === 'shift') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 14) { this.endShift(false); return; }
      this.updateShift(dt); return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE BED AND BREAKFAST - CLOSED (07:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'; return;
    }
    const nearDesk = this.dist(this.X(-6), this.Z(-2.2)) < 3.2;
    const nearCoffee = this.dist(this.X(6), this.Z(-2.2)) < 3.2;
    let nearBed: BedSpot | null = null;
    for (const b of this.beds) if (b.room > 0 && this.dist(b.x, b.z) < 2.4) nearBed = b;
    let nearGuest = false;
    for (const g of this.people) if (g.kind === 'guest' && this.dist(g.model.object.position.x, g.model.object.position.z) < 2.6) nearGuest = true;
    this.hint.textContent = nearBed ? `E - Sleep in room 10${nearBed.room}: skip 8 hours, heal full`
      : nearDesk ? (this.checkedIn && this.game.time < this.until ? `Checked in: room 10${this.roomNo}` : 'E - Check in: 40 dollars, 4 in-game hours')
      : nearCoffee ? 'E - Breakfast shift: serve 6 guests, 120-250 dollars'
      : nearGuest ? 'E - Chat with a guest for a job hint' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBed) this.sleepInBed(nearBed);
    else if (nearDesk) this.checkIn();
    else if (nearCoffee) {
      this.mode = 'shift'; this.mLeft = SHIFT_TIME; this.idx = 0; this.sel = 0; this.holdT = 0;
      this.startX = this.X(6); this.startZ = this.Z(-2.2);
      this.targets = []; for (let i = 0; i < SHIFT_N; i++) this.targets.push(Math.floor(Math.random() * 3));
      this.show('BREAKFAST SHIFT', true); this.pBody.textContent = 'Serve 6 guests in order';
    } else if (nearGuest) this.chatGuest();
  }
}
