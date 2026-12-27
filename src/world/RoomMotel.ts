/**
 * S84 — The Flamingo Motel: a 24 x 14 m walk-in motel lobby at (296, 452)
 * (moved 2026-12-22, it stood inside the Mall), north door at (296, 444) facing -z, with 4 ground-floor rooms (101-104) behind
 * the lobby. Built on the Room / INTERIORS pattern (id 'motel'), so InteriorLife opens the door
 * and portal-culls the room. Lobby: check-in desk, neon VACANCY sign, potted palms and a small
 * courtyard pool. Each room: bed, bath, TV and a safe. Real play: E at the desk rents a room
 * for 50 dollars (4 in-game hours, persisted); while checked in and inside, wanted heat fades
 * by 1 star every 30 s; E in a rented bed sleeps 8 hours and heals to full; hold E for 4 s on a
 * rented room's safe for 250 dollars, once per in-game day. Open 24 hours. debug() for the test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 296, CZ = 452;
const W = 24, D = 14, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const PINK = 0xff4a7a, PINK_D = 0xc22a55, TEAL = 0x2aa8a0, CREAM = 0xf4ead2, WOOD = 0x8a5a34,
  WOOD2 = 0xa8763f, STEEL = 0x9aa2a8, DARK = 0x24262c, GOLD = 0xffd23f, POOL = 0x2ec8d8;
const RENT_PRICE = 50, RENT_SEC = 240, SAFE_PAY = 250, SAFE_HOLD = 4, DECAY_EVERY = 30;
const ROOMS = [
  { num: 101, u: -9, carpet: 0x6a3a5a }, { num: 102, u: -3, carpet: 0x3a5a6a },
  { num: 103, u: 3, carpet: 0x6a5a2e }, { num: 104, u: 9, carpet: 0x4a6a3a },
] as const;
const KEY = 'havocbay-motel';

interface Person { model: CharacterModel; phase: number; kind: 'clerk' | 'pool' | 'walker'; }
interface Persist { room: number; left: number; safeDay: number; }

export class RoomMotel implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private menu: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private vacancy!: THREE.Mesh;
  private people: Person[] = [];
  private walker!: CharacterModel;
  private wPos = new THREE.Vector3(CX - 9, FY, CZ - 2.5);
  private wTo = new THREE.Vector3(CX + 6, FY, CZ - 4.5);
  private wDir = 1;
  private visible = false;
  private rented = -1; // room index, -1 = none
  private rentLeft = 0;
  private safeDay = -1;
  private dayIndex = 0;
  private prevTod = -1;
  private menuOpen = false;
  private safeHold = 0;
  private safeRoom = -1;
  private decayT = 0;
  private safeCd = 0;
  private vacancyOn = true;

  constructor(private game: Game) {
    (game as any).motel = this;
    this.load();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9e8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.menu = document.createElement('div');
    this.menu.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(26,6,16,.94);border:1px solid #ff4a7a;border-radius:10px;padding:14px 18px;color:#ffe9f2;font-family:Rajdhani,sans-serif;z-index:35;display:none;text-align:center;box-shadow:0 0 26px rgba(255,74,122,.35)';
    this.menu.innerHTML = '<div style="font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ab8">FLAMINGO MOTEL — VACANCY</div><div style="margin-top:10px;font-size:18px;line-height:1.8">1 · ROOM 101 &nbsp; 2 · ROOM 102<br>3 · ROOM 103 &nbsp; 4 · ROOM 104</div><div style="margin-top:6px;font-size:15px;opacity:.85">50 dollars · 4 hours · heat fades while you stay</div><div style="margin-top:8px;font-size:13px;opacity:.7">Press 1-4 · E to step away</div>';
    (document.getElementById('ui') ?? document.body).appendChild(this.menu);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: true, visible: this.visible, x: CX, z: CZ,
      rented: this.rented >= 0 ? ROOMS[this.rented].num : 0, room: this.rented,
      rentLeft: Math.ceil(this.rentLeft), safeDay: this.safeDay, safeHold: +this.safeHold.toFixed(2),
      decayT: +this.decayT.toFixed(1), menu: this.menuOpen, vacancy: this.vacancyOn,
      guests: this.people.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private load() {
    try {
      const s = localStorage.getItem(KEY);
      if (s) { const d = JSON.parse(s) as Persist; if (d.room >= 0 && d.room < 4 && d.left > 0) { this.rented = d.room; this.rentLeft = d.left; } this.safeDay = d.safeDay ?? -1; }
    } catch { /* private mode */ }
  }
  private save() {
    try { localStorage.setItem(KEY, JSON.stringify({ room: this.rented, left: Math.round(this.rentLeft), safeDay: this.safeDay } satisfies Persist)); } catch { /* private mode */ }
  }

  private build() {
    const root = new THREE.Group(); root.name = 'motel-root'; this.game.gfx.scene.add(root);
    const r = new Room('Motel', this.game.world, root, 0xffd9c8);
    this.room = r;
    const k = r.kit;
    // floors: checker lobby, carpeted rooms
    for (let i = 0; i < 24; i++) for (let j = 0; j < 9; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? PINK_D : CREAM, 0, 0, 4);
    for (const rm of ROOMS) for (let i = 0; i < 6; i++) for (let j = 0; j < 5; j++)
      k.box(this.X(rm.u - 2.5 + i), FY + 0.01, this.Z(2.5 + j), 1, 0.02, 1, (i + j + rm.num) % 3 ? rm.carpet : 0x2e2a30, 0, 0, 4);
    // north wall: door gap at u=0, windows either side
    for (const s of [-1, 1]) {
      k.box(this.X(s * (HW / 2 + 1.5)), FY, this.Z(-HD), HW - 1.5, H, 0.15, 0xffd9c8);
      r.solid(this.X(s * (HW / 2 + 1.5)), FY, this.Z(-HD), (HW - 1.5) / 2, H / 2, 0.08);
      k.box(this.X(s * 5.5), FY, this.Z(-HD), 3.4, 1.05, 0.16, 0xffd9c8);
      k.box(this.X(s * 5.5), FY + 2.55, this.Z(-HD), 3.4, H - 2.55, 0.16, 0xffd9c8);
      k.box(this.X(s * 5.5), FY + 1.05, this.Z(-HD - 0.05), 3.4, 0.05, 0.05, PINK, 0, 1.5);
      r.window(this.X(s * 5.5), FY + 1.8, this.Z(-HD), 0, -1, 1.7);
      pane(r.ext, this.X(s * 5.5), FY + 1.05, this.Z(-HD), 3.4, 1.5, 0.03, 'motel-glass');
      r.impostor(glowPanel(this.X(s * 5.5), FY + 1.05, this.Z(-HD - 0.25), 3.4, 1.5, 0.02, 0xffd9a0, 'motel-impostor'));
    }
    k.box(this.X(0), FY + 2.55, this.Z(-HD), 2.6, H - 2.55, 0.15, 0xffd9c8);
    r.solid(this.X(0), FY + 2.55, this.Z(-HD), 1.3, (H - 2.55) / 2, 0.08);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xffe2c8);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xffd9c8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // partition z=+2: segments between 1.4 m room doors, lintels above, dividers at x=-6/0/6
    const segs: [number, number][] = [[-HW, -9.7], [-8.3, -3.7], [-2.3, 2.3], [3.7, 8.3], [9.7, HW]];
    for (const [a, b] of segs) {
      k.box(this.X((a + b) / 2), FY, this.Z(2), b - a, H, 0.15, 0xffe2c8);
      r.solid(this.X((a + b) / 2), FY, this.Z(2), (b - a) / 2, H / 2, 0.08);
    }
    for (const rm of ROOMS) { k.box(this.X(rm.u), FY + 2.5, this.Z(2), 1.4, H - 2.5, 0.15, 0xffe2c8); r.solid(this.X(rm.u), FY + 2.5, this.Z(2), 0.7, (H - 2.5) / 2, 0.08); }
    for (const u of [-6, 0, 6]) {
      k.box(this.X(u), FY, this.Z(4.5), 0.15, H, 5, 0xffe2c8);
      r.solid(this.X(u), FY, this.Z(4.5), 0.08, H / 2, 2.5);
      k.box(this.X(u), FY + 1.1, this.Z(2.1), 0.5, 0.12, 0.3, PINK, 0, 1.2); // room-number plate
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6efe2, true);
    for (const u of [-9, -3, 3, 9]) for (const v of [-5, 0]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    for (const rm of ROOMS) r.pendant(this.X(rm.u), FY + H, this.Z(4.5), 0.55, PINK_D, 3.4);
    // check-in desk (west lobby) + bell, register, key rack
    k.box(this.X(-8), FY, this.Z(-4.6), 5.4, 1.05, 0.8, WOOD);
    k.box(this.X(-8), FY + 1.05, this.Z(-4.6), 5.5, 0.05, 0.85, CREAM);
    for (let i = 0; i < 4; i++) k.box(this.X(-9.8 + i * 1.2), FY + 1.1, this.Z(-4.6), 0.7, 0.1, 0.4, [PINK, GOLD, TEAL, PINK][i], 0, 0.8);
    k.prism(this.X(-6.6), FY + 1.1, this.Z(-4.6), 0.07, 0.1, GOLD, 10, 1.2);
    r.solid(this.X(-8), FY, this.Z(-4.6), 2.7, 0.53, 0.4);
    r.look(this.X(-8), FY, this.Z(-3.9), Math.PI); // clerk spot facing desk
    // courtyard pool (east lobby): rim, water, loungers
    k.box(this.X(9), FY, this.Z(-2.5), 4.4, 0.25, 3.4, 0xb8c4c8);
    k.box(this.X(9), FY + 0.26, this.Z(-2.5), 3.9, 0.02, 2.9, POOL, 0, 1.3);
    for (const s of [-1, 1]) { k.box(this.X(9 + s * 3.1), FY, this.Z(-2.5), 0.9, 0.4, 1.6, PINK_D); k.box(this.X(9 + s * 3.1), FY + 0.4, this.Z(-2.5), 0.8, 0.05, 1.5, CREAM); }
    r.solid(this.X(9), FY, this.Z(-2.5), 2.2, 0.14, 1.7);
    // potted palms + lobby sofa + coffee table
    for (const [u, v] of [[-11, -1], [-3.5, -1], [5.5, 1.5]] as [number, number][]) {
      k.prism(this.X(u), FY, this.Z(v), 0.28, 0.45, 0xa85a34, 8);
      k.prism(this.X(u), FY + 0.45, this.Z(v), 0.05, 0.9, 0x5a3a22, 6);
      for (let f = 0; f < 5; f++) { const a = f * 1.26; k.box(this.X(u) + Math.cos(a) * 0.55, FY + 1.35, this.Z(v) + Math.sin(a) * 0.55, 0.5, 0.03, 0.16, 0x3a8a34, -a); }
    }
    k.box(this.X(-1), FY, this.Z(0.6), 2.6, 0.45, 0.95, TEAL); k.box(this.X(-1), FY + 0.45, this.Z(0.6), 2.6, 0.4, 0.95, 0x2f8a80);
    k.box(this.X(-1), FY, this.Z(0.6), 0.9, 0.35, 0.6, WOOD); r.solid(this.X(-1), FY, this.Z(0.6), 1.3, 0.45, 0.5);
    // ---- four rooms: bed, bath, TV, safe, nightstand, wardrobe, rug ----
    ROOMS.forEach((rm, idx) => {
      const rx = this.X(rm.u), rz = this.Z(4.5);
      k.box(rx - 1.6, FY, rz - 1.3, 1.7, 0.42, 2.3, WOOD); // bed frame
      k.box(rx - 1.6, FY + 0.42, rz - 1.3, 1.6, 0.2, 2.2, 0xf0ead8);
      k.box(rx - 1.6, FY + 0.62, rz - 2.1, 1.5, 0.14, 0.5, 0xffffff);
      k.box(rx - 1.6, FY, rz - 0.1, 1.7, 0.9, 0.12, PINK_D); // headboard
      r.solid(rx - 1.6, FY, rz - 1.3, 0.85, 0.35, 1.15);
      r.seat(rx - 1.6, FY + 0.62, rz - 1.3, 0);
      k.box(rx + 1.7, FY, rz - 1.2, 1.6, 0.55, 2.4, STEEL); // bath
      k.box(rx + 1.7, FY + 0.56, rz - 1.2, 1.3, 0.02, 2.1, 0x6ac8d8, 0, 0.9);
      r.solid(rx + 1.7, FY, rz - 1.2, 0.8, 0.3, 1.2);
      k.box(rx - 2.6, FY + 1.15, rz + 1.3, 0.08, 0.75, 1.3, DARK); // TV on west wall
      k.box(rx - 2.5, FY + 1.15, rz + 1.3, 0.04, 0.7, 1.2, 0x36d8ff, 0, 1.6);
      k.box(rx + 2.4, FY, rz + 1.4, 0.7, 2.0, 1.4, WOOD2); // wardrobe
      r.solid(rx + 2.4, FY, rz + 1.4, 0.35, 1.0, 0.7);
      k.box(rx - 0.3, FY, rz + 1.4, 0.7, 0.55, 0.5, WOOD); // nightstand
      k.lump(rx - 0.3, FY + 0.6, rz + 1.4, 0.12, 0.07, 0.12, GOLD, 0, 1.6); // collectible trinket
      k.prism(rx - 0.3, FY + 0.55, rz + 1.4, 0.09, 0.05, 0xfff0d0, 8, 1.8);
      k.box(rx + 0.4, FY, rz + 2.9, 0.8, 0.75, 0.45, DARK); // safe in south wall
      k.box(rx + 0.4, FY + 0.75, rz + 2.9, 0.5, 0.06, 0.3, GOLD, 0, 1.4);
      k.prism(rx + 0.4, FY + 0.6, rz + 2.7, 0.09, 0.06, GOLD, 8, 1.4);
      r.solid(rx + 0.4, FY, rz + 2.9, 0.4, 0.4, 0.23);
      k.box(rx - 0.5, FY + 0.02, rz + 0.4, 3.4, 0.02, 1.6, PINK, 0, 0.35); // rug
      void idx;
    });
    // neon VACANCY sign (exterior, live) + interior neon board
    const signTex = canvasTex(640, 110, (g) => {
      g.fillStyle = '#16060e'; g.fillRect(0, 0, 640, 110);
      g.font = 'bold 64px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4a7a'; g.shadowBlur = 20; g.fillStyle = '#ffe8f2'; g.fillText('FLAMINGO MOTEL', 320, 40);
      g.shadowColor = '#ffd23f'; g.shadowBlur = 14; g.fillStyle = '#fff3c4'; g.font = 'bold 30px Rajdhani, sans-serif'; g.fillText('★ VACANCY ★', 320, 86);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    this.vacancy = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.9), this.signMat);
    this.vacancy.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.12); this.vacancy.rotation.y = Math.PI;
    this.vacancy.name = 'motel-sign'; r.ext.add(this.vacancy);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.0), new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xff4a7a, emissiveIntensity: 0.8, roughness: 0.4 }));
    board.position.set(this.X(-8), FY + 2.3, this.Z(-HD) + 0.1); board.name = 'motel-board'; r.group.add(board);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.5, doorMaterial(), PINK);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8), y: FY, z: this.Z(-3.9), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior shell: roof slab + parapet so the lobby reads from the street
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a3542);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, PINK_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, PINK_D); }
    roomShell(r, ex, 0xffd9c8, false, 3);
    ex.flush(r.ext, 'motel-shell', sharedDressMaterial(), 420, true);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit', kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.3 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.4, kind });
    return m;
  }
  private buildPeople() {
    this.person(MODELS.man, false, this.X(-8), this.Z(-5.6), 0, 'idle', 'clerk'); // behind desk
    this.person(MODELS.woman, true, this.X(11.6), this.Z(-2.5), -Math.PI / 2, 'sit', 'pool');
    this.walker = this.person(MODELS.man, false, this.wPos.x, this.wPos.z, Math.PI / 2, 'walk', 'walker');
  }

  private tickRoom(t: number, dt: number) {
    for (const p of this.people) {
      p.model.object.visible = true; p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'clerk') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.22;
      else if (p.kind === 'pool') o.position.y = FY + Math.sin(t * 1.2 + p.phase) * 0.015;
    }
    const dx = this.wTo.x - this.wPos.x, dz = this.wTo.z - this.wPos.z, dist = Math.hypot(dx, dz);
    if (dist < 0.15) { this.wDir *= -1; this.wTo.set(this.wPos.x, FY, this.wDir > 0 ? CZ - 4.5 : CZ - 2.5); this.wTo.x = this.wDir > 0 ? CX + 6 : CX - 9; }
    else {
      const step = Math.min(1.1 * dt, dist);
      this.wPos.x += (dx / dist) * step; this.wPos.z += (dz / dist) * step;
      this.walker.object.position.copy(this.wPos); this.walker.object.rotation.y = Math.atan2(dx, dz);
    }
    // VACANCY glow flickers when the sign is on; rent-out dims it
    this.vacancyOn = this.rented < 0;
    const flicker = this.vacancyOn ? (Math.sin(t * 30) > -0.92 ? 1.25 : 0.25) : 0.35;
    this.signMat.emissiveIntensity = flicker * (0.7 + this.game.gfx.night * 0.5);
  }

  private rent(idx: number) {
    if (this.game.player.cash < RENT_PRICE) { this.game.bus.emit('toast', { big: 'FLAMINGO MOTEL', small: `Room ${ROOMS[idx].num} is ${RENT_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -RENT_PRICE, reason: 'motel rent' });
    this.rented = idx; this.rentLeft = RENT_SEC; this.decayT = 0; this.safeHold = 0; this.safeRoom = -1;
    this.save(); this.closeMenu();
    this.game.bus.emit('toast', { big: `ROOM ${ROOMS[idx].num} — CHECKED IN`, small: '4 hours · heat fades 1 star / 30 s while you stay inside' });
  }
  private closeMenu() { this.menuOpen = false; this.menu.style.display = 'none'; }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const cam = this.game.gfx.camera.position;
    const nearCam = Math.hypot(cam.x - CX, cam.z - CZ) < 600;
    if (!nearCam) { this.hint.style.opacity = '0'; this.closeMenu(); this.safeHold = 0; return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff4a7a' });
    // in-game day wrap for the once-a-day safe
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) { this.dayIndex++; if (this.safeDay === this.dayIndex - 1) this.safeDay = -1; }
    this.prevTod = tod;
    // rent expiry + heat decay (only while checked in, on foot, inside the building)
    this.safeCd = Math.max(0, this.safeCd - dt);
    const inside = Math.abs(p.x - CX) < HW + 0.5 && Math.abs(p.z - CZ) < HD + 0.5 && Math.abs(p.y - FY) < 3;
    if (this.rented >= 0) {
      this.rentLeft -= dt;
      if (this.rentLeft <= 0) {
        this.rented = -1; this.rentLeft = 0; this.safeHold = 0; this.save();
        this.game.bus.emit('toast', { big: 'CHECKED OUT', small: 'Your room was swept. The flamingos forgive you.' });
      } else if (inside && !this.game.player.vehicle && this.game.wanted.level > 0) {
        this.decayT += dt;
        if (this.decayT >= DECAY_EVERY) {
          this.decayT = 0;
          const w = this.game.wanted;
          w.heat = Math.max(0, w.heat - 100);
          if (w.heat <= 0) w.clear(); else (w as unknown as { refreshLevel?: () => void }).refreshLevel?.();
          this.game.bus.emit('toast', { big: 'HEAT FADING', small: `Motel anonymity — ${w.level} star${w.level === 1 ? '' : 's'} left` });
        }
      } else this.decayT = Math.max(0, this.decayT - dt * 0.5);
    }
    if (this.menuOpen) {
      if (this.game.input.pressed('Digit1')) this.rent(0);
      else if (this.game.input.pressed('Digit2')) this.rent(1);
      else if (this.game.input.pressed('Digit3')) this.rent(2);
      else if (this.game.input.pressed('Digit4')) this.rent(3);
      else if (this.game.input.pressed('KeyE') || this.game.input.pressed('Escape')) { this.closeMenu(); this.hint.style.opacity = '0'; }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; this.safeHold = 0; return; }
    // room interactions: safe (hold E), bed (sleep), desk (rent)
    const onFoot = !this.game.player.vehicle && Math.abs(p.y - FY) < 3;
    let safeIdx = -1, bedIdx = -1;
    if (onFoot) ROOMS.forEach((rm, i) => {
      if (this.dist(this.X(rm.u + 0.4), this.Z(6.9)) < 2.3) safeIdx = i;
      if (this.dist(this.X(rm.u - 1.6), this.Z(4.7)) < 2.2) bedIdx = i;
    });
    const dDesk = onFoot ? this.dist(this.X(-8), this.Z(-3.9)) : 99;
    const rentedRoom = this.rented >= 0 && safeIdx === this.rented;
    let text = '';
    if (safeIdx >= 0 && this.safeRoom === safeIdx && this.safeHold > 0)
      text = `HOLDING… ${Math.min(100, Math.round(this.safeHold / SAFE_HOLD * 100))}% — cracking room ${ROOMS[safeIdx].num}'s safe`;
    else if (safeIdx >= 0 && rentedRoom && this.safeDay !== this.dayIndex)
      text = `HOLD E — Crack the safe · ${SAFE_PAY} dollars · once a day`;
    else if (safeIdx >= 0 && !rentedRoom) text = `Room ${ROOMS[safeIdx].num} safe — rent this room at the desk first`;
    else if (safeIdx >= 0) text = `Room ${ROOMS[safeIdx].num} safe — already cracked today`;
    else if (bedIdx >= 0 && bedIdx === this.rented) text = 'E — Sleep: skip 8 hours, heal to full';
    else if (bedIdx >= 0) text = `Room ${ROOMS[bedIdx].num} bed — rent it at the desk first`;
    else if (dDesk < 2.4) text = this.rented >= 0
      ? `Room ${ROOMS[this.rented].num} · ${Math.ceil(this.rentLeft)} s left · E — rent another room`
      : `E — Check in · ${RENT_PRICE} dollars · rooms 101-104`;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
    if (!onFoot) return;
    // safe: hold E in place for 4 s
    if (safeIdx >= 0 && rentedRoom && this.safeDay !== this.dayIndex && this.safeCd <= 0) {
      if (this.game.input.down('KeyE')) {
        if (this.safeRoom !== safeIdx) { this.safeRoom = safeIdx; this.safeHold = 0; }
        this.safeHold += dt;
        if (this.safeHold >= SAFE_HOLD) {
          this.safeHold = 0; this.safeRoom = -1; this.safeDay = this.dayIndex; this.safeCd = 2; this.save();
          this.game.bus.emit('cash', { amount: SAFE_PAY, reason: 'motel safe' });
          this.game.bus.emit('toast', { big: `SAFE CRACKED — +${SAFE_PAY}`, small: `Room ${ROOMS[safeIdx].num}. The clerk saw nothing.` });
        }
        return;
      }
      if (this.safeRoom === safeIdx) { this.safeHold = 0; this.safeRoom = -1; }
    }
    if (!this.game.input.pressed('KeyE')) return;
    if (bedIdx >= 0 && bedIdx === this.rented) {
      this.game.player.health = 100;
      this.game.gfx.timeOfDay = (tod + 8) % 24;
      this.save();
      this.game.bus.emit('toast', { big: 'SWEET DREAMS', small: `Room ${ROOMS[bedIdx].num} — 8 hours pass, health restored` });
    } else if (dDesk < 2.4) {
      this.menuOpen = true; this.menu.style.display = 'block'; this.hint.style.opacity = '0';
    }
  }
}
