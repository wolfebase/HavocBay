/**
 * S211 - The Tidewater Photo Studio: a 22 x 13 m walk-in studio at block centre
 * (-138, 142) in Crown Heights, north door at (-138, 134) facing -z. Built on the
 * Room / INTERIORS pattern (id 'photostudio'), so InteriorLife opens the door and
 * portal-culls it. Inside: 3 backdrops (bay, neon, desert), 2 camera stands, a
 * darkroom with red lamps, a lighting rig, a portrait wall, a desk and a props
 * crate; 1 photographer, 1 assistant and 6 clients posing / queuing.
 * Real play: E at a camera stand for a 5-minute portrait session - A/D to frame,
 * hold E to charge the flash, release to shoot; 4 keepers in frame pay
 * 100-250 dollars. E at the darkroom for a 4-minute developing shift - process
 * 6 prints in order, hold E for 2 s each (too long burns the print). E at the
 * desk during a celebrity sighting to follow the marked celebrity for 90 s
 * (3-12 m, never closer than 3 m), then hold E for 2 s to snap them for
 * 150-350 dollars. Open 10:00-22:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -138, CZ = 142, W = 22, D = 13, FY = 0.18, H = 4.2, HW = 11, HD = 6.5;
const WOOD = 0x8a6238, WOOD2 = 0x6e4c28, CREAM = 0xf2ead8, DARK = 0x23242a;
const RED = 0xc0283a, GOLD = 0xd9a83a, TEAL = 0x1f7a8a, NEON = 0xff5ad0, SAND = 0xd9b98a;
const DEVELOP_COST = 8;
const SESSION_S = 120, KEEPERS_NEEDED = 6, FACE_S = 3.5, TURN_S = 4.5, MISS_PENALTY_S = 10;
const SITTER = { x: CX, z: CZ - 3 }; // in front of the middle backdrop, between the two stands
const STANDS: [number, number][] = [[CX - 6, CZ - 2], [CX + 6, CZ - 2]];
const DARKROOM = { x: CX + 8.6, z: CZ + 5.4 };
const DESK = { x: CX - 8.6, z: CZ + 5.4 };
const CELEB_ROUTE: [number, number][] = [[CX - 8, CZ - 4], [CX + 8, CZ - 4], [CX + 8, CZ + 4], [CX - 8, CZ + 4]];

interface Person { model: CharacterModel; phase: number; kind: 'photographer' | 'assistant' | 'client'; home: [number, number]; }
interface Celeb { active: boolean; x: number; z: number; leg: number; t: number; follow: number; hold: number; snap: boolean; }

export class RoomPhotoStudio implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private room!: Room;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBody = '';
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private lampMat!: THREE.MeshStandardMaterial; // one unique emissive material: flash head + darkroom-door lamp
  private frontGeo: THREE.BufferGeometry | null = null;
  private ring!: InstHandle;
  private parked: Vehicle | null = null;
  private parkT = 0;
  private people: Person[] = [];
  private sitter: CharacterModel | null = null;
  private sitterCycle = 0;
  private sitterFacing = true;
  private mode: 'idle' | 'sitter' | 'develop' | 'celebrity' = 'idle';
  private stand = 0;
  private shots = 0;
  private keepers = 0;
  private timeLeft = 0;
  private prints = 0;
  private holdT = 0;
  private celeb: Celeb = { active: false, x: CX, z: CZ, leg: 0, t: 0, follow: 0, hold: 0, snap: false };
  private celebTimer = 60;
  private sessions = 0;
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).photostudio = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(18,10,8,.92);border:1px solid #ff5ad0;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,90,208,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1a12;border:1px solid #ff5ad0;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: 135.4, scale: 3, color: GOLD, owner: this.room.group });
    this.spawnParked();
  }

  busy() { return this.mode !== 'idle'; }

  debug() {
    return { active: this.open(), visible: this.visible, clients: this.people.filter((p) => p.kind === 'client').length,
      session: this.mode, sitterFacing: this.sitterFacing, stand: this.stand,
      shots: this.shots, keepers: this.keepers, prints: this.prints, timeLeft: +this.timeLeft.toFixed(1),
      celebrity: this.celeb.active, follow: +this.celeb.follow.toFixed(1), sessions: this.sessions,
      parked: !!this.parked && !this.parked.destroyed,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private setBody(s: string) { if (s !== this.lastBody) { this.lastBody = s; this.pBody.textContent = s; } }
  private setFill(pct: number) { this.pFill.style.width = `${pct}%`; }

  /** Stone front, darkroom door + flash head on ONE unique emissive material, 6 PropKit props, one merged front mesh. */
  private buildFront() {
    this.lampMat = mats.unique({ color: 0x330a0e, emissive: 0xff2233, emissiveIntensity: 1.2, roughness: 0.4 });
    const tinted = (w: number, h: number, d: number, color: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      const c = new THREE.Color(color), n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      g.translate(x, y, z);
      return g.toNonIndexed();
    };
    const parts = [
      tinted(W + 0.4, 0.9, 0.35, 0x8f8a7c, CX, FY + H + 0.35, 133.82), // stone lintel
      tinted(W + 0.4, 0.14, 0.42, GOLD, CX, FY + H - 0.12, 133.82), // gold trim
      tinted(1.2, H, 0.3, 0x9a9587, CX - HW, FY + H / 2, 133.85), // pilasters
      tinted(1.2, H, 0.3, 0x9a9587, CX + HW, FY + H / 2, 133.85),
      tinted(3.4, 2.2, 0.14, 0x1c2a2e, CX - 6, FY + 1.9, 133.86), // windows
      tinted(3.4, 2.2, 0.14, 0x1c2a2e, CX + 6, FY + 1.9, 133.86),
      tinted(1.15, 2.4, 0.16, 0x1f5c46, DARKROOM.x, FY + 1.2, 133.82), // darkroom door (green, east)
      tinted(0.12, 0.12, 0.1, GOLD, DARKROOM.x + 0.38, FY + 1.15, 133.7),
    ];
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.frontGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'photostudio-front';
      this.room.group.add(mesh);
    }
    // red lamp above the darkroom door + flash head on stand 1, same unique material
    const doorLamp = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.18), this.lampMat);
    doorLamp.position.set(DARKROOM.x, FY + 2.75, 133.78); doorLamp.name = 'photostudio-darkroom-lamp';
    this.room.group.add(doorLamp);
    const flash = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.2, 0.2), this.lampMat);
    flash.position.set(STANDS[0][0], FY + 1.85, STANDS[0][1]); flash.name = 'photostudio-flash';
    this.room.group.add(flash);
    const g = this.room.group;
    props.add(g, 'neon', { x: CX, y: FY + 4.9, z: 133.7, rotY: Math.PI, text: 'PHOTO', color: GOLD });
    props.add(g, 'floodlight', { x: CX - 9.5, z: 132.4, rotY: Math.PI, color: GOLD });
    props.add(g, 'lamp', { x: CX + 9.5, z: 132.6, color: GOLD });
    props.add(g, 'stall', { x: CX - 10, z: 131.6, rotY: Math.PI, text: 'CELEB SHOTS', color: GOLD });
    props.add(g, 'desk', { x: CX + 5, z: 131.6, rotY: Math.PI, text: 'BOOKINGS', color: TEAL });
    props.add(g, 'cones', { x: CX - 4, z: 131.4, rotY: 0, color: RED });
  }

  private spawnParked() {
    if (this.parked && !this.parked.destroyed) return;
    const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-142, 0.9, 129.8), Math.PI / 2, GOLD);
    v.input.handbrake = true;
    this.parked = v;
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small = '') { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const root = new THREE.Group(); root.name = 'photostudio-root'; this.game.gfx.scene.add(root);
    const r = new Room('photostudio', this.game.world, root, 0xffe0f0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      const u = -HW + 0.5 + i, v = -HD + 0.5 + j;
      k.box(this.X(u), FY, this.Z(v), 1, 0.02, 1, (i + j) % 2 ? 0x3a2f2a : 0x332a25, 0, 0, 4);
    }
    // Walls: north at z=134 (door gap), south at z=150, sides at x=CX+-HW.
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D + 3, 0x4a3a48); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, D / 2 + 1.5); }
    for (const s of [-1, 1]) { k.box(this.X(s * 6.1), FY, 134, 4.8, H, 0.15, 0x4a3a48); r.solid(this.X(s * 6.1), FY, 134, 2.4, H / 2, 0.08); }
    k.box(CX, FY + 2.8, 134, 2.2, H - 2.8, 0.15, 0x4a3a48); r.solid(CX, FY + 2.8, 134, 1.1, (H - 2.8) / 2, 0.08);
    k.box(CX, FY, 150, W, H, 0.15, 0x4a3a48); r.solid(CX, FY, 150, HW, H / 2, 0.08);
    r.ceiling(CX - HW, 134, CX + HW, 150, FY + H, 0xe8e0e8, true);
    for (const u of [-8, -3, 3, 8]) r.panel(this.X(u), FY + H, CZ, 1.4, 0.7, 4.2);
    for (const s of STANDS) r.pendant(s[0], FY + H, s[1], 0.5, 0x14161c, 3.2);
    // Three backdrops on the north wall: bay (teal), neon (pink), desert (sand).
    const backCols = [TEAL, NEON, SAND];
    for (let i = 0; i < 3; i++) {
      const bx = CX - 7 + i * 7;
      k.box(bx, FY + 1.5, 136.2, 5.6, 3.1, 0.12, backCols[i], 0, 0.35);
      k.box(bx, FY, 136.6, 5.9, 0.9, 0.1, 0x1c1c20);
      for (let sIdx = 0; sIdx < 4; sIdx++) k.box(bx - 2.2 + sIdx * 1.45, FY + 0.9, 136.6, 0.06, 0.9, 0.06, 0x1c1c20);
    }
    // Camera stands: tripod + camera body + flash head.
    for (const s of STANDS) {
      for (let l = 0; l < 3; l++) { const a = (l / 3) * Math.PI * 2; k.box(s[0] + Math.cos(a) * 0.45, FY + 0.6, s[1] + Math.sin(a) * 0.45, 0.06, 1.3, 0.06, 0x1c1c20, a); }
      k.box(s[0], FY + 1.35, s[1], 0.42, 0.3, 0.24, DARK);
      k.box(s[0], FY + 1.62, s[1], 0.2, 0.1, 0.12, 0xf4f0e8, 0, 1.6);
      k.box(s[0], FY, s[1] + 0.9, 1.8, 0.04, 0.3, GOLD, 0, 0.6);
      r.solid(s[0], FY, s[1], 0.3, 0.65, 0.3);
    }
    // Lighting rig: two stands with softbox panels flanking the central backdrop.
    for (const u of [-10.2, 10.2]) {
      k.box(this.X(u), FY + 1.4, CZ - 2, 0.08, 2.9, 0.08, 0x1c1c20);
      k.box(this.X(u), FY + 2.95, CZ - 2, 0.9, 0.7, 0.06, 0xf4f0e8, 0, 1.4);
    }
    // Darkroom (east): red lamp, shelves of trays, developing bench.
    k.box(DARKROOM.x, FY, DARKROOM.z, 4.4, 2.6, 3.6, 0x2a1416, 0, 0, 2);
    k.lump(DARKROOM.x, FY + 2.7, DARKROOM.z, 0.3, 0.12, 0.3, RED, 0, 1.8);
    r.lamp(DARKROOM.x, FY + 2.5, DARKROOM.z, 4.5);
    k.box(DARKROOM.x, FY + 0.9, DARKROOM.z + 0.6, 4, 0.08, 1.2, WOOD2);
    for (let i = 0; i < 5; i++) k.box(DARKROOM.x - 1.6 + i * 0.8, FY + 1.0, DARKROOM.z + 0.6, 0.6, 0.06, 0.85, 0xb8c4cc, 0, 0.3);
    r.solid(DARKROOM.x, FY, DARKROOM.z + 0.6, 2, 0.45, 0.6);
    // Desk (west): counter, props crate, chair.
    k.box(DESK.x, FY + 0.45, DESK.z, 3.2, 0.9, 1.2, WOOD);
    k.box(DESK.x, FY + 0.92, DESK.z, 3.4, 0.06, 1.35, CREAM, 0, 0.4);
    k.box(DESK.x - 2.4, FY, DESK.z + 0.6, 1.1, 0.8, 1.1, WOOD2);
    for (let i = 0; i < 4; i++) k.lump(DESK.x - 2.4 + (i % 2) * 0.4, FY + 0.9, DESK.z + 0.4 + Math.floor(i / 2) * 0.4, 0.16, 0.16, 0.16, [TEAL, NEON, GOLD, RED][i]);
    r.solid(DESK.x, FY, DESK.z, 1.6, 0.45, 0.6);
    // Portrait wall (south): frames of fictional sitters.
    for (let i = 0; i < 8; i++) {
      const px = CX - 8 + i * 2.3;
      k.box(px, FY + 2.2, 149.7, 1.9, 1.4, 0.08, GOLD);
      k.box(px, FY + 2.2, 149.62, 1.7, 1.2, 0.06, [0x9ab8c4, 0xd9b98a, 0x8a9ab8, 0xc49ab8][i % 4]);
    }
    // Client seating along the south wall.
    for (let i = 0; i < 4; i++) { k.box(this.X(-5 + i * 3.4), FY + 0.25, 148.2, 1.3, 0.5, 0.7, [TEAL, NEON, GOLD, RED][i]); r.look(this.X(-5 + i * 3.4), FY, 147.6, Math.PI); }
    r.door('swing', CX, FY, 134, 0, -1, 2.2, 2.5, doorMaterial(), NEON);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, 134), new THREE.Vector3(CX + HW, FY + H, 150),
      { x: DESK.x, y: FY, z: DESK.z + 1.2, yaw: Math.PI }, { x: CX, z: 134, nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-photostudio')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ + 1, W + 0.3, 0.12, 16.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ + 1, 0.2, 0.5, 16.3, NEON); ex.box(CX, FY + H + 0.12, 134 - 0.05, W + 0.3, 0.5, 0.2, NEON); ex.box(CX, FY + H + 0.12, 150.05, W + 0.3, 0.5, 0.2, NEON); }
    roomShell(r, ex, 0xa8a49a, false, 4);
    ex.flush(r.ext, 'photostudio-shell', sharedDressMaterial(), 420, true);
    r.impostor(glowPanel(CX, FY + 1.4, 133.9, 6, 2.6, 0.1, 0xffd9e8, 'photostudio-impostor'));
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.13 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind, home: [x, z] });
    return m;
  }

  private buildPeople() {
    this.person(false, DESK.x, DESK.z + 1.3, Math.PI, 'photographer');
    this.person(true, DESK.x + 1.6, DESK.z + 1.0, Math.PI * 0.8, 'assistant');
    const spots: [number, number, number, boolean][] = [
      [CX - 6, CZ - 3.2, 0, true], [CX + 6, CZ - 3.2, 0, false], [CX - 3, CZ, Math.PI / 2, true],
      [CX + 3, CZ, -Math.PI / 2, false], [CX - 5, 148.2, Math.PI, true], [CX + 2, 148.2, Math.PI, false],
    ];
    for (const [x, z, yaw, female] of spots) this.person(female, x, z, yaw, 'client');
    // The celebrity sitter: turns between facing the active stand and looking away.
    const s = new CharacterModel(MODELS.woman);
    s.applyLook(randomLook('business', true, () => 0.37));
    s.object.position.set(SITTER.x, FY, SITTER.z);
    s.object.visible = false;
    this.room.group.add(s.object);
    s.whenReady.then(() => s.play('idle', 0)).catch(() => {});
    this.sitter = s;
  }

  /** Sitter cycle: FACE_S facing the active stand, TURN_S turned away. facing is read from her real yaw. */
  private sitterTargetYaw() {
    const home = STANDS[this.stand];
    const toStand = Math.atan2(home[0] - SITTER.x, home[1] - SITTER.z);
    return this.sitterFacing ? toStand : toStand + 2.7;
  }
  private stepSitter(dt: number) {
    if (!this.sitter) return;
    this.sitterCycle += dt;
    this.sitterFacing = (this.sitterCycle % (FACE_S + TURN_S)) < FACE_S;
    const target = this.sitterTargetYaw();
    let d = target - this.sitter.object.rotation.y;
    while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
    this.sitter.object.rotation.y += d * Math.min(1, dt * 6);
    this.sitter.object.visible = this.open();
    if (this.open()) this.sitter.update(dt);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const sway = Math.sin(t * (p.kind === 'client' ? 0.8 : 1.4) + p.phase) * 0.08;
      if (p.kind === 'client') p.model.object.rotation.y += sway * 0.02;
      else p.model.object.rotation.y = Math.sin(t * 0.3 + p.phase) * 0.25;
    }
    this.stepSitter(dt);
    if (this.celeb.active && open) {
      this.celeb.t += dt;
      const tgt = CELEB_ROUTE[(this.celeb.leg + 1) % CELEB_ROUTE.length];
      const dx = tgt[0] - this.celeb.x, dz = tgt[1] - this.celeb.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.5) this.celeb.leg = (this.celeb.leg + 1) % CELEB_ROUTE.length;
      else { this.celeb.x += (dx / d) * dt * 1.4; this.celeb.z += (dz / d) * dt * 1.4; }
    }
  }

  private startSitter(stand: number) {
    if (!charge(this.game, PAY.petty, 'photo studio celebrity session')) { this.toast('PHOTO STUDIO', `A celebrity session is ${PAY.petty} dollars`); return; }
    this.mode = 'sitter'; this.stand = stand; this.shots = 0; this.keepers = 0;
    this.timeLeft = SESSION_S; this.sitterCycle = 0; this.sitterFacing = true;
    this.pTitle.textContent = `CELEBRITY FLASH - STAND ${stand + 1}`;
    this.lastBody = ''; this.panel.style.display = 'block';
    this.toast('CELEBRITY FLASH', 'Hold to shoot only while she faces your stand - 6 keepers pays');
  }

  /** A keeper only counts while the sitter's real facing (yaw vs stand) is toward the camera. */
  private facingStand() {
    if (!this.sitter) return this.sitterFacing;
    const home = STANDS[this.stand];
    const toStand = Math.atan2(home[0] - SITTER.x, home[1] - SITTER.z);
    let d = this.sitter.object.rotation.y - toStand;
    while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2;
    return Math.abs(d) < 0.6;
  }

  private shootSitter() {
    if (this.mode !== 'sitter') return;
    this.shots++;
    if (this.facingStand()) {
      this.keepers++;
      this.toast(this.keepers >= KEEPERS_NEEDED ? 'KEEPER!' : `KEEPER ${this.keepers}/${KEEPERS_NEEDED}`, 'She turned for the flash');
      if (this.keepers >= KEEPERS_NEEDED) {
        this.pay(PAY.job, 'photo studio celebrity session');
        this.toast('SESSION COMPLETE', `${KEEPERS_NEEDED} keepers: +${PAY.job} dollars`);
        this.mode = 'idle'; this.panel.style.display = 'none'; this.sessions++;
      }
    } else {
      this.timeLeft -= MISS_PENALTY_S;
      this.toast('TURNED AWAY', `Shot while she looked away: -${MISS_PENALTY_S} s`);
    }
  }

  private startDevelop() {
    if (!charge(this.game, DEVELOP_COST, 'photo studio darkroom shift')) { this.toast('DARKROOM', `A developing shift is ${DEVELOP_COST} dollars`); return; }
    this.mode = 'develop'; this.prints = 0; this.holdT = 0; this.timeLeft = 240;
    this.pTitle.textContent = 'DARKROOM - 6 PRINTS';
    this.panel.style.display = 'block';
    this.toast('DARKROOM', 'Hold E at the bench for 2 s per print - too long burns it');
  }

  private spawnCelebrity() {
    const first = CELEB_ROUTE[0];
    this.celeb = { active: true, x: first[0], z: first[1], leg: 0, t: 0, follow: 0, hold: 0, snap: false };
    this.celebTimer = 150;
    this.toast('CELEBRITY SIGHTING', 'A star is in the studio - follow from 3 to 12 m, then snap them');
  }

  private startCelebrity() {
    this.mode = 'celebrity'; this.timeLeft = 300;
    this.pTitle.textContent = 'CELEBRITY CHASE';
    this.panel.style.display = 'block';
    this.toast('CHASE', 'Stay 3-12 m away for 90 s, then hold E for 2 s to snap');
  }

  private endSession(msg: string) {
    this.mode = 'idle'; this.panel.style.display = 'none'; this.setHud('');
    this.toast('SESSION OVER', msg);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 300) { this.setHud(''); return; }
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    // One unique emissive material: flash pulses hard in a session, door lamp breathes always.
    this.lampMat.emissiveIntensity = this.mode === 'sitter' ? 1.4 + Math.sin(this.game.time * 9) * 0.9 : 1.0 + Math.sin(this.game.time * 1.6) * 0.45;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    this.parkT += dt;
    if (this.parkT > 1) { this.parkT = 0; if (!this.parked || this.parked.destroyed) this.spawnParked(); }
    if (this.open() && !this.celeb.active && this.mode !== 'celebrity' && Math.hypot(p.x - CX, p.z - CZ) < 600) {
      this.celebTimer -= dt;
      if (this.celebTimer <= 0) this.spawnCelebrity();
    }
    if (this.celeb.active) this.game.frameBlips.push({ x: this.celeb.x, z: this.celeb.z, color: '#ff5ad0' });
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });

    if (this.mode === 'sitter') {
      const home = STANDS[this.stand];
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endSession(`${this.keepers} keepers - needed ${KEEPERS_NEEDED}`); return; }
      if (Math.hypot(p.x - home[0], p.z - home[1]) > 4 || this.game.player.vehicle || !this.open()) { this.endSession('Session abandoned'); return; }
      const facing = this.facingStand();
      this.setBody(`${facing ? 'SHE IS FACING YOU' : 'She has turned away'} - hold to shoot - ${Math.ceil(this.timeLeft)}s - keepers ${this.keepers}/${KEEPERS_NEEDED}`);
      this.setFill((this.keepers / KEEPERS_NEEDED) * 100);
      this.setHud(`CELEBRITY FLASH ${this.keepers}/${KEEPERS_NEEDED} - ${facing ? 'SHE FACES YOU' : 'TURNED AWAY'} - ${Math.ceil(this.timeLeft)}s`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.dead) inter.offer({
        id: 'photostudio-sitter-shot', x: home[0], y: 1, z: home[1] + 0.9, r: 3.5, priority: 6, hold: 1,
        label: facing ? `Hold - shoot keeper ${this.keepers + 1}/${KEEPERS_NEEDED}` : `Hold - shoot (she looks away: -${MISS_PENALTY_S} s)`,
        act: () => this.shootSitter(),
      });
      return;
    }

    if (this.mode === 'develop') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endSession(`${this.prints}/6 prints - no pay`); return; }
      if (Math.hypot(p.x - DARKROOM.x, p.z - DARKROOM.z) > 4.5 || this.game.player.vehicle || !this.open()) { this.endSession('Shift abandoned'); return; }
      if (this.game.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 3.5) { this.holdT = 0; this.toast('BURNED!', 'Left too long - print reset'); }
        else if (this.holdT >= 2) {
          this.prints++; this.holdT = 0;
          this.toast(`PRINT ${this.prints}/6`, 'Developed clean');
          if (this.prints >= 6) {
            const amount = Math.max(120, Math.min(250, Math.round(120 + this.timeLeft / 240 * 130)));
            this.pay(amount, 'photo studio darkroom shift');
            this.toast('SHIFT COMPLETE', `+${amount} dollars`);
            this.mode = 'idle'; this.panel.style.display = 'none'; this.sessions++;
          }
        }
      } else this.holdT = Math.max(0, this.holdT - dt * 2);
      this.setBody(`Print ${Math.min(6, this.prints + 1)}/6 - hold ${Math.max(0, 2 - this.holdT).toFixed(1)}s - ${Math.ceil(this.timeLeft)}s left`);
      this.setFill(Math.min(100, (this.holdT / 2) * 100));
      this.setHud(`DARKROOM ${this.prints}/6 - ${Math.ceil(this.timeLeft)}s`);
      return;
    }

    if (this.mode === 'celebrity') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0 || !this.celeb.active || !this.open()) { this.celeb.active = false; this.endSession('The star left'); return; }
      const d = Math.hypot(p.x - this.celeb.x, p.z - this.celeb.z);
      if (d >= 3 && d <= 12) this.celeb.follow = Math.min(90, this.celeb.follow + dt);
      else if (d < 3) { this.celeb.follow = Math.max(0, this.celeb.follow - dt * 2); this.toast('TOO CLOSE', 'Back off - over 3 m away'); }
      this.setBody(`Follow ${Math.floor(this.celeb.follow)}/90s - distance ${d.toFixed(1)} m (keep 3-12 m)`);
      this.setFill((this.celeb.follow / 90) * 100);
      this.setHud(`CELEBRITY FOLLOW ${Math.floor(this.celeb.follow)}/90s - ${d.toFixed(1)} m`);
      if (this.celeb.follow >= 90 && this.game.input.down('KeyE') && d >= 3 && d <= 12) {
        this.celeb.hold += dt;
        if (this.celeb.hold >= 2) {
          const amount = Math.round(150 + Math.random() * 200);
          this.pay(amount, 'celebrity photo');
          this.toast('SNAPPED!', `+${amount} dollars - front page`);
          this.celeb.active = false; this.mode = 'idle'; this.panel.style.display = 'none'; this.sessions++;
        }
      } else this.celeb.hold = 0;
      return;
    }

    if (Math.hypot(p.x - CX, p.z - CZ) > 60 || this.game.player.vehicle || this.game.dead) { this.setHud(''); return; }
    const inter = (this.game as any).interact;
    if (!this.open()) {
      if (inter) inter.offer({ id: 'photostudio-closed', x: CX, y: 1, z: 134, r: 6, priority: 1, label: 'PHOTO STUDIO - closed (10:00-22:00)', act: () => this.toast('PHOTO STUDIO', 'Closed 22:00-10:00 - the neon stays on') });
      this.setHud(''); return;
    }
    if (inter) {
      for (let i = 0; i < STANDS.length; i++) inter.offer({
        id: `photostudio-sitter-${i + 1}`, x: STANDS[i][0], y: 1, z: STANDS[i][1] + 0.9, r: 3.2, priority: 5,
        label: `Celebrity flash session - ${PAY.petty} dollars, ${KEEPERS_NEEDED} keepers pay ${PAY.job} dollars`,
        act: () => this.startSitter(i),
      });
      inter.offer({ id: 'photostudio-develop', x: DARKROOM.x, y: 1, z: DARKROOM.z + 0.6, r: 3, priority: 5,
        label: `Darkroom shift - ${DEVELOP_COST} dollars`, act: () => this.startDevelop() });
      if (this.celeb.active) inter.offer({ id: 'photostudio-celebrity', x: DESK.x, y: 1, z: DESK.z + 1.3, r: 3, priority: 5,
        label: 'Follow the celebrity sighting', act: () => this.startCelebrity() });
    }
    this.setHud('PHOTO STUDIO - celebrity flash at a camera stand');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mode = 'idle';
    this.panel.remove(); this.hud?.remove();
    this.ring?.remove();
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) { try { this.game.removeVehicle(this.parked); } catch { /* gone */ } }
    this.parked = null;
    this.lampMat.dispose();
    this.frontGeo?.dispose();
    this.game.gfx.scene.remove(this.room.group);
    this.game.gfx.scene.remove(this.room.ext);
    delete (this.game as any).photostudio;
  }
}
