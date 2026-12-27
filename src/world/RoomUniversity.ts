/**
 * S171 — Bayline University: a 26 x 14 m walk-in lecture pavilion at block centre (54, -104),
 * door at (54, -97) on the +z wall facing +z (the show camera side), plus an outdoor quad on
 * the pavement in front of the door (z -93.6) with 2 lamp posts, bike racks, a noticeboard and a food cart.
 * Inside: a tiered lecture hall with 30 instanced seats, a seminar room, a library corner,
 * a professor desk, a coffee counter and a student noticeboard. 1 professor, 1 librarian and
 * 12 students (taking notes, queuing for coffee, chatting in pairs, walking the quad).
 * DO: E at the professor desk for a 5-minute exam — a 3-question DOM quiz, 2 correct pays
 * 100-200 dollars, a wrong answer resets that question. E at the coffee counter for a 6 dollar
 * coffee (+10 HP, 30 s cooldown). Bell Study at the noticeboard: PAY.petty starts a 120 s shift;
 * the quad bell calls one of 6 study points at a time and only a visit while it is called
 * counts — a wrong-point visit costs 10 s. Six clean visits pay PAY.job.
 * Open 08:00-21:00 (quad walkers 08:00-19:00); lecture-hall lamps glow at night.
 * debug() for the on-air test. Procedural only — no downloaded assets needed.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 54, CZ = -104;
const W = 26, D = 14, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x543e24, CREAM = 0xe8e0d0, TEAL = 0x1f6a8a, GOLD = 0xd8a838, RED = 0x9a3030, GREEN = 0x2e6b4a, SLATE = 0x3a4250;
const SEAT_COLS = [0x2a5a8a, 0x8a2a2a, 0x2e6b4a, 0x6b4a8a, 0x8a6a2a, 0x3a6a72];
const BOOK_COLS = [0x7a2f2f, 0x2f4a6d, 0x2e6b4a, 0xd9b24a, 0x4a3a6b, 0xb85a2a, 0x6b4a2a, 0x9a8a6a];
interface QuizQ { q: string; a: string[]; ok: number }
const EXAM: QuizQ[] = [
  { q: 'What does a university lecture hall tier do for students in the back?', a: ['It lowers the sound', 'It lifts them above the rows in front', 'It cools the room'], ok: 1 },
  { q: 'Which subject studies how tides move around Havoc Bay?', a: ['Harbour geography', 'Algebra', 'Poetry'], ok: 0 },
  { q: 'A student "takes notes" in a lecture mainly to...', a: ['Avoid the professor', 'Remember the argument and catch key ideas', 'Fill the page'], ok: 1 },
];
const STUDY: { x: number; z: number; label: string }[] = [
  { x: CX + 5, z: CZ - 3.4, label: 'Seminar table 1' },
  { x: CX + 8, z: CZ - 3.4, label: 'Seminar table 2' },
  { x: CX + 11, z: CZ - 3.4, label: 'Seminar table 3' },
  { x: CX + 11, z: CZ + 4.6, label: 'Library corner' },
  { x: CX + 8, z: CZ + 4.6, label: 'Library shelves' },
  { x: CX - 5, z: CZ - 4.2, label: 'Lecture hall front' },
];
const QUAD_LOOP: [number, number][] = [[26, -92], [64, -92], [64, -95.2], [26, -95.2]];
const BOARD_OUT = { x: 50, z: -93.6 };
const BELL_POS = new THREE.Vector3(CX, 5.6, CZ + HD + 1.2);
const CALL_EVERY = 7;

type Kind = 'prof' | 'librarian' | 'seated' | 'coffee' | 'chat' | 'quad';
interface Person { model: CharacterModel; phase: number; kind: Kind; quadOff: number; prog: number; }

export class RoomUniversity implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private glowMat!: THREE.MeshStandardMaterial;
  private bellPivot: THREE.Group | null = null;
  private bellEnergy = 0;
  private restRing: InstHandle | null = null;
  private callRing: InstHandle | null = null;
  private people: Person[] = [];
  private beacon!: THREE.Mesh;
  private beaconMat!: THREE.MeshStandardMaterial;
  private profPos = { x: CX - 5, z: CZ - 5.4 };
  private coffeePos = { x: CX - 9, z: CZ + 5.4 };
  private boardPos = { x: CX + 11.9, z: CZ - 2 };
  private exam: { i: number; wrong: number; left: number } | null = null;
  private study: { call: number; left: number; callT: number; lock: number; done: boolean[]; count: number; shownCall: number } | null = null;
  private coffeeUntil = 0;
  private visible = false;
  private dimmed = false;
  private disposed = false;
  private callBlip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).university = this;
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(12,16,22,.94);border:1px solid #1f6a8a;border-radius:10px;padding:12px 16px;color:#d8ecff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(31,106,138,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fd0ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4';
    this.pOpts = document.createElement('div');
    this.pOpts.style.cssText = 'font-size:16px;text-align:left;margin-top:8px;line-height:1.7;color:#ffe9b8';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.glowMat = mats.unique({ color: 0xfff2d0, emissive: 0xffd98a, emissiveIntensity: 1.1, roughness: 0.4 });
    this.build();
    this.buildPeople();
  }

  busy() { return !!this.study || !!this.exam; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private ringBell() {
    this.bellEnergy = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: BELL_POS });
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      students: this.people.filter((p) => p.kind !== 'prof' && p.kind !== 'librarian').length,
      exam: !!this.exam, study: this.study ? this.study.call : -1, studied: this.study ? this.study.count : 0,
      left: this.study ? Math.ceil(this.study.left) : 0,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 21; }
  private quadOpen() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'university-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('University', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    // floor: wood lecture hall (west), tile seminar / library (east)
    k.box(this.X(-6.5), FY, CZ, 13, 0.02, D, 0x9a8462, 0, 0, 4);
    k.box(this.X(6.5), FY, CZ, 13, 0.02, D, 0xc8c2b4, 0, 0, 4);
    // north wall + blackboard, west / east walls
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, CREAM); r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-5), FY + 1.5, this.Z(-HD + 0.09), 13, 1.5, 0.05, 0x1e4a34, 0, 0.15);
    for (let i = 0; i < 4; i++) k.box(this.X(-9.5 + i * 2.6), FY + 1.6, this.Z(-HD + 0.14), 1.8, 0.06, 0.02, 0xd8f4e8, 0, 0.5);
    // south wall with door gap (u -1.2..1.2) and two window gaps
    k.box(this.X(-7.6), FY, this.Z(HD), 12.4, H, 0.15, CREAM);
    k.box(this.X(7.6), FY, this.Z(HD), 12.4, H, 0.15, CREAM);
    k.box(CX, FY + 2.6, this.Z(HD), 2.4, H - 2.6, 0.15, CREAM);
    r.solid(this.X(-7.6), FY, this.Z(HD), 6.2, H / 2, 0.08);
    r.solid(this.X(7.6), FY, this.Z(HD), 6.2, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.4), FY, this.Z(HD), 2.6, 1.1, 0.15, CREAM);
      k.box(this.X(s * 4.4), FY + 2.5, this.Z(HD), 2.6, H - 2.5, 0.15, CREAM);
      pane(r.ext, this.X(s * 4.4), FY + 1.1, this.Z(HD), 2.6, 1.4, 0.03, 'university-glass');
      r.window(this.X(s * 4.4), FY + 1.8, this.Z(HD), 0, 1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.4), FY + 1.1, this.Z(HD + 0.25), 2.6, 1.4, 0.02, 0xffe8b8, 'university-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0ead8, true);
    for (const u of [-9, -3.5, 2.5, 8, 11.5]) for (const v of [-4.5, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.6);
    // tiered lecture hall: 5 steps, 30 instanced seats facing the board (-z)
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    const seats = new THREE.InstancedMesh(new THREE.BoxGeometry(0.55, 0.5, 0.5), mats.std({ roughness: 0.7 }), 30);
    let si = 0;
    for (let row = 0; row < 5; row++) {
      const tier = row * 0.22, zv = -3.2 + row * 1.5;
      k.box(this.X(-5), FY, this.Z(zv), 14, Math.max(0.02, tier), 1.4, 0x8a6f4a);
      for (let c = 0; c < 6; c++) {
        dummy.position.set(this.X(-11.5 + c * 2.3), FY + tier + 0.25, this.Z(zv));
        dummy.rotation.set(0, Math.PI, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
        seats.setMatrixAt(si, dummy.matrix); seats.setColorAt(si, col.setHex(SEAT_COLS[(si + row) % SEAT_COLS.length])); si++;
      }
    }
    seats.name = 'university-seats'; seats.instanceMatrix.needsUpdate = true;
    if (seats.instanceColor) seats.instanceColor.needsUpdate = true;
    r.group.add(seats);
    // professor desk + lectern
    k.box(this.profPos.x, FY, this.profPos.z, 3.2, 1.05, 0.8, TEAL);
    k.box(this.profPos.x, FY + 1.05, this.profPos.z, 3.4, 0.05, 0.95, WOOD);
    k.box(this.profPos.x - 1.1, FY + 1.1, this.profPos.z, 0.4, 0.3, 0.3, RED, 0, 0.4);
    r.solid(this.profPos.x, FY, this.profPos.z, 1.6, 0.52, 0.4);
    k.prism(this.profPos.x + 1.7, FY + 1.1, this.profPos.z, 0.3, 0.7, WOOD_D);
    // seminar room: 3 tables (east-north)
    for (const u of [5, 8, 11]) {
      k.box(this.X(u), FY, this.Z(-3.4), 1.9, 0.05, 1.1, WOOD, 0, 0, 4);
      for (const [dx, dz] of [[-0.8, -0.45], [0.8, -0.45], [-0.8, 0.45], [0.8, 0.45]]) k.box(this.X(u + dx), FY, this.Z(-3.4 + dz), 0.07, 0.72, 0.07, WOOD_D);
      k.box(this.X(u - 0.3), FY + 0.06, this.Z(-3.4), 0.5, 0.03, 0.35, 0xf4f0e0, -0.15);
      r.solid(this.X(u), FY, this.Z(-3.4), 0.95, 0.4, 0.55);
    }
    // library corner (east-south): shelves + books
    for (let i = 0; i < 3; i++) {
      const sx = this.X(11.2), sz = this.Z(3.2 + i * 1.8);
      k.box(sx, FY, sz, 0.5, 2.2, 1.5, WOOD_D); r.solid(sx, FY, sz, 0.25, 1.1, 0.75);
      for (let b = 0; b < 6; b++) k.box(sx - 0.18, FY + 0.5 + (b % 3) * 0.55, sz - 0.55 + (b % 2) * 1.1, 0.12, 0.34, 0.3, BOOK_COLS[(b + i * 3) % BOOK_COLS.length]);
    }
    for (let i = 0; i < 5; i++) {
      const bx = this.X(7.5 + i * 0.55);
      k.box(bx, FY + 0.3 + (i % 3) * 0.55, this.Z(6.2), 0.14, 0.34, 0.5, BOOK_COLS[(i * 2) % BOOK_COLS.length]);
    }
    k.box(this.X(9), FY, this.Z(5.2), 2.2, 0.9, 0.9, SLATE); r.solid(this.X(9), FY, this.Z(5.2), 1.1, 0.45, 0.45);
    // coffee counter (south-west) + stools
    k.box(this.coffeePos.x, FY, this.coffeePos.z, 4.4, 1.05, 0.9, 0x8a4a3a);
    k.box(this.coffeePos.x, FY + 1.05, this.coffeePos.z, 4.6, 0.05, 1.0, WOOD);
    k.box(this.coffeePos.x - 1.2, FY + 1.1, this.coffeePos.z - 0.2, 0.7, 0.45, 0.4, SLATE, 0, 0.6);
    r.solid(this.coffeePos.x, FY, this.coffeePos.z, 2.2, 0.52, 0.45);
    for (const dx of [-1.4, -0.4, 0.6, 1.6]) { k.prism(this.coffeePos.x + dx, FY + 0.35, this.coffeePos.z + 1.0, 0.16, 0.7, RED); r.seat(this.coffeePos.x + dx, FY, this.coffeePos.z + 1.35, Math.PI); }
    // student noticeboard on the east wall
    k.box(this.X(12.85), FY + 1.5, this.Z(-2), 0.06, 1.5, 3.4, 0x8a6f4a);
    for (let i = 0; i < 6; i++) k.box(this.X(12.8), FY + 1.15 + (i % 3) * 0.45, this.Z(-3.1 + Math.floor(i / 3) * 1.4), 0.03, 0.36, 0.8, [0xf4e8c8, 0xc8e8f4, 0xf4c8c8][i % 3], 0, 0.3);
    r.look(this.X(11.9), FY, this.Z(-2), -Math.PI / 2);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.4, 2.6, doorMaterial(), 0x1f6a8a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.profPos.x, y: FY, z: this.profPos.z + 1.2, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-University@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    // study beacon (one mesh, moved to the current study point)
    this.beaconMat = mats.std({ color: 0xffe08a, emissive: 0xffc830, emissiveIntensity: 1.6, roughness: 0.4 });
    this.beacon = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), this.beaconMat);
    this.beacon.name = 'university-beacon'; this.beacon.visible = false; r.group.add(this.beacon);
    this.buildExterior();
    this.buildQuad();
  }

  private buildExterior() {
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(this.room, ex, 0xb9ad96, false, 2);
    ex.flush(this.room.ext, 'university-shell', sharedDressMaterial(), 420, true);
    // Glass-and-steel pavilion front: 4 materials only (steel, glass, warm plinth, one shared glow).
    const steel = mats.std({ color: 0x39414c, roughness: 0.35, metalness: 0.85 });
    const glass = mats.std({ color: 0x9fd4e8, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.38, depthWrite: false });
    const plinth = mats.std({ color: 0xe8e2d4, roughness: 0.85 });
    const zf = this.Z(HD) + 0.12;
    const steelParts: THREE.BufferGeometry[] = [], plinthParts: THREE.BufferGeometry[] = [];
    const addBox = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    addBox(steelParts, W + 0.4, 0.22, 0.22, CX, FY + H + 0.05, zf);
    addBox(steelParts, W + 0.4, 0.22, 0.22, CX, FY + 0.12, zf);
    for (let i = 0; i <= 12; i++) addBox(steelParts, 0.14, H, 0.14, CX - 12 + i * 2.18, FY + H / 2, zf);
    for (let i = 0; i < 3; i++) addBox(steelParts, W + 0.4, 0.12, 0.12, CX, FY + 1.5 + i * 1.3, zf);
    addBox(steelParts, 6.2, 0.16, 2.2, CX, FY + 2.95, this.Z(HD) + 1.0);
    for (const s of [-1, 1]) { addBox(steelParts, 0.14, 2.9, 0.14, CX + s * 2.9, FY + 1.45, this.Z(HD) + 2.0); addBox(steelParts, 0.14, 2.9, 0.14, CX + s * 2.9, FY + 1.45, this.Z(HD) + 0.1); }
    addBox(plinthParts, 6.4, 0.22, 2.4, CX, FY + 2.95, this.Z(HD) + 1.0);
    addBox(plinthParts, 4.6, 0.16, 1.6, CX, 0.08, this.Z(HD) + 1.2);
    addBox(plinthParts, 3.4, 0.16, 1.2, CX, 0.16, this.Z(HD) + 0.9);
    for (const [list, mat, name] of [[steelParts, steel, 'university-steel'], [plinthParts, plinth, 'university-plinth']] as const) {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat); mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.room.ext.add(mesh);
    }
    const glassMesh = new THREE.Mesh(new THREE.PlaneGeometry(W - 1, H - 0.4), glass);
    glassMesh.name = 'university-curtain-glass'; glassMesh.position.set(CX, FY + H / 2, zf); glassMesh.renderOrder = 2;
    glassMesh.matrixAutoUpdate = false; glassMesh.updateMatrix(); this.room.ext.add(glassMesh);
    // Bell tower: posts, beam and a swinging bell; its lamp uses the shared glow material.
    for (const s of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.7, 0.2), steel);
      post.position.set(CX + s * 1.1, FY + H + 0.9, this.Z(HD) + 1.2); post.name = 'university-bell-post'; this.room.ext.add(post);
    }
    const beamGeo = new THREE.BoxGeometry(2.6, 0.18, 0.18).toNonIndexed(); beamGeo.translate(CX, FY + H + 1.75, this.Z(HD) + 1.2);
    const beamMesh = new THREE.Mesh(beamGeo, steel); beamMesh.name = 'university-bell-beam'; this.room.ext.add(beamMesh);
    this.bellPivot = new THREE.Group();
    this.bellPivot.name = 'university-bell'; this.bellPivot.position.set(CX, FY + H + 1.66, this.Z(HD) + 1.2);
    const bellBody = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.48, 0.62, 12), steel); bellBody.position.y = -0.35;
    const clapper = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), steel); clapper.position.y = -0.7;
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.glowMat); lamp.position.y = -0.88;
    this.bellPivot.add(bellBody, clapper, lamp); this.room.ext.add(this.bellPivot);
    const doorLamp = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.12, 0.24), this.glowMat);
    doorLamp.name = 'university-door-lamp'; doorLamp.position.set(CX, FY + 2.78, this.Z(HD) + 0.3); this.room.ext.add(doorLamp);
    props.add(this.room.ext, 'neon', { x: CX, y: FY + H + 0.75, z: zf + 0.12, scale: 2.4, text: 'UNIVERSITY', color: 0xffdf9a });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: this.Z(HD) + 3.2, scale: 3, color: 0xffc95e, owner: this.room.ext });
  }

  private buildQuad() {
    const q = new DressKit(512);
    for (let i = 0; i < 3; i++) { // bike racks at x 34, 46, 58 (x 70 is a portal ring)
      const x = 34 + i * 12;
      q.box(x, 0.1, -94.5, 2.2, 0.05, 0.5, SLATE);
      q.box(x - 0.8, 0.1, -94.5, 0.08, 0.85, 0.08, SLATE); q.box(x + 0.8, 0.1, -94.5, 0.08, 0.85, 0.08, SLATE);
      q.box(x, 0.1, -94.5, 0.08, 0.85, 0.08, SLATE);
    }
    // Noticeboard on the pavement: frame in DressKit, face in the shared glow material.
    q.box(BOARD_OUT.x, 0.1, BOARD_OUT.z, 2.8, 1.7, 0.12, WOOD_D);
    for (const dx of [-1.2, 1.2]) q.box(BOARD_OUT.x + dx, 0.1, BOARD_OUT.z + 0.1, 0.12, 1.7, 0.12, WOOD_D);
    for (let i = 0; i < 6; i++) q.box(BOARD_OUT.x - 1.0 + (i % 3) * 0.9, 0.85 + Math.floor(i / 3) * 0.5, BOARD_OUT.z + 0.08, 0.7, 0.34, 0.03, [0xf4e8c8, 0xc8e8f4, 0xf4c8c8][i % 3]);
    q.flush(this.room.ext, 'university-quad', sharedDressMaterial(), 420, false);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.9), this.glowMat);
    face.name = 'university-noticeboard-glow'; face.position.set(BOARD_OUT.x, 1.45, BOARD_OUT.z + 0.1);
    face.renderOrder = 2; this.room.ext.add(face);
    props.add(this.room.ext, 'lamp', { x: 24, z: -93.6, color: 0xffb545 });
    props.add(this.room.ext, 'lamp', { x: 62, z: -93.6, color: 0xffb545 });
    props.add(this.room.ext, 'floodlight', { x: 30, z: -96.5, rotY: Math.PI / 2, color: 0xffc95e });
    props.add(this.room.ext, 'desk', { x: 44, z: -94.4, rotY: 0.2, text: 'STUDY', color: 0x2f8f6b });
    props.add(this.room.ext, 'stall', { x: 40, z: -93.6, text: 'COFFEE', color: 0x9a5a2a });
    this.callRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.room.ext, visible: false });
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk', kind: Kind, parent: THREE.Object3D, y = FY): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, y, z); m.object.rotation.y = yaw; m.object.visible = false;
    parent.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind, quadOff: (this.people.length % 4) * 0.25, prog: 0 });
    return m;
  }

  private buildPeople() {
    this.person(false, this.profPos.x, this.profPos.z + 1.0, Math.PI, 'idle', 'prof', this.room.group);
    this.person(true, this.X(11.2), this.Z(4.4), -Math.PI / 2, 'idle', 'librarian', this.room.group);
    // 4 seated at seminar tables, 2 queuing at coffee, 2 chatting, 4 walking the quad
    for (const u of [5, 8]) this.person(u === 8, this.X(u - 0.4), this.Z(-3.4) + 0.55, Math.PI, 'sit', 'seated', this.room.group);
    for (const u of [5, 8]) this.person(u === 5, this.X(u + 0.4), this.Z(-3.4) + 0.55, Math.PI, 'sit', 'seated', this.room.group);
    this.person(false, this.coffeePos.x - 1.0, this.coffeePos.z + 1.6, Math.PI, 'idle', 'coffee', this.room.group);
    this.person(true, this.coffeePos.x - 0.2, this.coffeePos.z + 1.7, Math.PI, 'idle', 'coffee', this.room.group);
    this.person(false, this.X(-2), this.Z(3.5), Math.PI / 2, 'idle', 'chat', this.room.group);
    this.person(true, this.X(-0.6), this.Z(3.5), -Math.PI / 2, 'idle', 'chat', this.room.group);
    for (let i = 0; i < 4; i++) this.person(i % 2 === 1, QUAD_LOOP[0][0], QUAD_LOOP[0][1], 0, 'walk', 'quad', this.room.ext, 0.1);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      if (p.kind === 'quad') continue;
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.02;
    }
    if (this.study && this.beacon.visible) {
      this.beacon.rotation.y += dt * 1.5;
      this.beacon.position.y = FY + 1.1 + Math.sin(t * 2.4) * 0.15;
    }
  }

  private updateQuad(dt: number) {
    const near = Math.hypot(this.game.player.position.x - 54, this.game.player.position.z + 93.6) < 300;
    const show = near && this.quadOpen();
    for (const p of this.people) {
      if (p.kind !== 'quad') continue;
      p.model.object.visible = show;
      if (!show) continue;
      p.prog += dt * 1.1 / 82.4; // ~1.1 m/s over the ~82.4 m quad loop
      p.model.update(dt);
      const seg = ((p.quadOff + p.prog) % 1) * 4; const i = Math.floor(seg) % 4;
      const [ax, az] = QUAD_LOOP[i], [bx, bz] = QUAD_LOOP[(i + 1) % 4];
      const f = seg - Math.floor(seg);
      p.model.object.position.set(ax + (bx - ax) * f, 0.1, az + (bz - az) * f);
      p.model.object.rotation.y = Math.atan2(bx - ax, bz - az);
    }
  }

  private showExam() {
    if (!this.exam) { this.panel.style.display = 'none'; return; }
    const q = EXAM[this.exam.i];
    this.pTitle.textContent = `EXAM — QUESTION ${this.exam.i + 1}/3 · ${Math.ceil(this.exam.left)}s LEFT`;
    this.pBody.textContent = q.q;
    this.pOpts.innerHTML = q.a.map((a, i) => `${i + 1}. ${a}`).join('<br>') + '<br><span style="color:#8fb8d8">Press 1 / 2 / 3 to answer — a wrong answer resets this question.</span>';
    this.panel.style.display = 'block';
  }

  private answerExam(n: number) {
    if (!this.exam) return;
    const q = EXAM[this.exam.i];
    if (n !== q.ok + 1) {
      this.exam.wrong++;
      if (this.exam.wrong >= 3) {
        this.exam = null; this.panel.style.display = 'none';
        this.game.bus.emit('toast', { big: 'EXAM FAILED', small: 'Three wrong answers — back to the library corner' });
        return;
      }
      this.game.bus.emit('toast', { big: 'NOT QUITE', small: 'That question resets — try again' });
      this.showExam(); return;
    }
    this.exam.i++;
    if (this.exam.i >= EXAM.length) {
      const wrong = this.exam.wrong; this.exam = null; this.panel.style.display = 'none';
      const pay = Math.max(100, 200 - wrong * 30);
      this.game.bus.emit('cash', { amount: pay, reason: 'exam passed' });
      this.game.bus.emit('toast', { big: 'EXAM PASSED', small: `3 questions cleared — ${pay} dollars` });
      return;
    }
    this.showExam();
  }

  private startBellStudy() {
    if (this.study || this.exam) return;
    if (!charge(this.game, PAY.petty, 'bell study')) {
      this.game.bus.emit('toast', { big: 'BELL STUDY', small: `${PAY.petty} dollars needed to start` }); return;
    }
    this.study = { call: 0, left: 120, callT: CALL_EVERY, lock: 0, done: STUDY.map(() => false), count: 0, shownCall: -1 };
    this.game.bus.emit('mission', { kind: 'start', id: 'university-bell-study', text: 'Bell Study: study only where the bell calls' });
    this.game.bus.emit('toast', { big: 'BELL STUDY', small: `Listen for the bell — ${PAY.job} dollars for six clean visits` });
    this.pickCall(true);
  }

  private pickCall(first = false) {
    const s = this.study; if (!s) return;
    let cands: number[] = [];
    for (let i = 0; i < STUDY.length; i++) if (!s.done[i] && i !== s.call) cands.push(i);
    if (!cands.length) cands = STUDY.map((_, i) => i).filter((i) => i !== s.call);
    if (!cands.length) return;
    s.call = cands[Math.floor(Math.random() * cands.length)];
    s.callT = CALL_EVERY;
    this.ringBell();
    if (!first) this.game.bus.emit('toast', { big: 'BELL CALLS', small: STUDY[s.call].label });
  }

  private visitStudy(i: number) {
    const s = this.study; if (!s || s.lock > 0 || s.done[i]) return;
    if (i !== s.call) {
      s.left -= 10; s.lock = 2.5;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: BELL_POS });
      this.game.bus.emit('toast', { big: 'WRONG POINT', small: 'The bell did not call there — minus 10 seconds' });
      if (s.left <= 0) this.endStudy(false);
      return;
    }
    s.done[i] = true; s.count++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: BELL_POS });
    this.game.bus.emit('toast', { big: 'STUDIED', small: `${s.count}/6 clean — keep listening to the bell` });
    if (s.count >= STUDY.length) { this.endStudy(true); return; }
    this.pickCall();
  }

  private endStudy(win: boolean) {
    if (!this.study) return;
    this.study = null; this.beacon.visible = false;
    this.callRing?.setVisible(false);
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'university-bell-study' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'bell study' });
      this.game.bus.emit('toast', { big: 'BELL STUDY DONE', small: `${PAY.job} dollars for six clean visits` });
    } else {
      this.game.bus.emit('toast', { big: 'BELL STUDY OVER', small: 'The 120 seconds ran out — try the noticeboard again' });
    }
    this.setHud('');
  }

  private updateStudy(dt: number) {
    const s = this.study; if (!s) return;
    s.left -= dt;
    if (s.lock > 0) s.lock -= dt;
    s.callT -= dt;
    if (s.callT <= 0) this.pickCall();
    if (!this.study) return;
    const t = STUDY[this.study.call];
    if (this.study.shownCall !== this.study.call) {
      this.study.shownCall = this.study.call;
      this.beacon.position.set(t.x, FY + 1.1, t.z); this.beacon.visible = true;
      this.callRing?.set(t.x, 0.06, t.z, 2.5); this.callRing?.setVisible(true);
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 300) {
      this.callBlip.x = t.x; this.callBlip.z = t.z;
      this.game.frameBlips.push(this.callBlip);
    }
    this.setHud(`BELL ${this.study.count}/6 — ${t.label.toUpperCase()} called — ${Math.max(0, Math.ceil(this.study.left))}s`);
    if (this.study.left <= 0) this.endStudy(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dCity = Math.hypot(p.x - CX, p.z - CZ);
    if (dCity < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#4ac8ff' });
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.exam) {
      this.exam.left -= dt;
      if (this.exam.left <= 0) {
        this.exam = null; this.panel.style.display = 'none';
        this.game.bus.emit('toast', { big: 'EXAM TIME UP', small: 'The professor collects the papers' });
      } else {
        this.showExam();
        if (this.game.input.pressed('Digit1')) this.answerExam(1);
        else if (this.game.input.pressed('Digit2')) this.answerExam(2);
        else if (this.game.input.pressed('Digit3')) this.answerExam(3);
      }
      return;
    }
    this.updateQuad(dt);
    if (dCity > 300) { this.setHud(''); return; }
    // Bell swing + shared glow pulse (only while anyone is near enough to see it).
    if (this.bellEnergy > 0) this.bellEnergy = Math.max(0, this.bellEnergy - dt * 0.7);
    if (this.bellPivot) this.bellPivot.rotation.z = Math.sin(this.game.time * 2.4) * 0.16 * (0.35 + this.bellEnergy);
    this.glowMat.emissiveIntensity = 1.0 + this.game.gfx.night * 1.1 + (this.study ? Math.sin(this.game.time * 6) * 0.5 : 0);
    if (this.study) {
      this.updateStudy(dt);
      if (!this.study || this.study.lock > 0) return;
      if (!this.game.player.vehicle && !this.game.dead) {
        for (let i = 0; i < STUDY.length; i++) {
          if (this.study.done[i]) continue;
          const s = STUDY[i];
          if (this.dist(s.x, s.z) < 3.4) {
            (this.game as any).interact?.offer({
              id: `university-bell-study-${i}`, x: s.x, y: 1, z: s.z, r: 3.2, priority: 5, hold: 1.5,
              label: i === this.study.call ? `Study — ${s.label} (bell calling!)` : `Study — ${s.label} (not called)`,
              act: () => this.visitStudy(i),
            });
          }
        }
      }
      return;
    }
    if (this.game.player.vehicle || this.game.dead || !this.open()) { this.setHud(''); return; }
    const nearBoard = this.dist(BOARD_OUT.x, BOARD_OUT.z) < 3.4 || this.dist(this.boardPos.x, this.boardPos.z) < 3.4;
    if (nearBoard) this.setHud(`Bell Study at the noticeboard — ${PAY.job} dollars for six calls`);
    else this.setHud('');
    if (this.dist(this.profPos.x, this.profPos.z + 1.4) < 3.4) {
      (this.game as any).interact?.offer({ id: 'university-exam', x: this.profPos.x, y: 1, z: this.profPos.z + 1.4, r: 3.2, priority: 4,
        label: 'Take the exam (3 questions)', act: () => { this.exam = { i: 0, wrong: 0, left: 300 }; this.showExam(); } });
    }
    if (this.dist(this.coffeePos.x, this.coffeePos.z + 1.8) < 3.4 && this.game.time >= this.coffeeUntil) {
      (this.game as any).interact?.offer({ id: 'university-coffee', x: this.coffeePos.x, y: 1, z: this.coffeePos.z + 1.8, r: 3.2, priority: 4,
        label: 'Coffee · 6 dollars · +10 HP', act: () => {
          if (!charge(this.game, 6, 'coffee')) { this.game.bus.emit('toast', { big: 'COFFEE COUNTER', small: 'A coffee is 6 dollars' }); return; }
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.coffeeUntil = this.game.time + 30;
          this.game.bus.emit('toast', { big: 'COFFEE', small: '+10 HP — keep the mug warm' });
        } });
    }
    if (nearBoard) {
      (this.game as any).interact?.offer({ id: 'university-bell-study-start', x: BOARD_OUT.x, y: 1, z: BOARD_OUT.z, r: 3.2, priority: 5,
        label: `Bell Study — ${PAY.petty} dollars, 120 s, ${PAY.job} dollars`, act: () => this.startBellStudy() });
      if (this.dist(this.boardPos.x, this.boardPos.z) < 3.4) {
        (this.game as any).interact?.offer({ id: 'university-bell-study-start-in', x: this.boardPos.x, y: 1, z: this.boardPos.z, r: 3.2, priority: 5,
          label: `Bell Study — ${PAY.petty} dollars, 120 s, ${PAY.job} dollars`, act: () => this.startBellStudy() });
      }
    }
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.study = null; this.exam = null; this.setHud('');
    this.panel.remove(); this.hud?.remove(); this.hud = null;
    try { this.restRing?.remove(); this.callRing?.remove(); } catch { /* already gone */ }
    try { dropInteriors((r) => r.id === 'university'); } catch { /* no registry */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    this.glowMat.dispose(); this.beaconMat.dispose();
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).university;
  }
}
