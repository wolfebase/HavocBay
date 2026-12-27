/**
 * S74 — Second Tide Pawnbrokers: 18 x 12 m walk-in at block centre (287, 123),
 * north door at (287, 115) facing -z. Room / INTERIORS pattern (id 'pawnshop').
 * 6 glass display cases, back counter, weighing scale, wall safe and a
 * wanted-poster board; 1 pawnbroker + 5 customers browsing / haggling.
 * DO: E at a case for a 3-step appraisal (sweeping timing bar, A/D to pick
 * genuine / replica / stolen, hold E 1 s inside the green zone) - a correct
 * call pays 50-120 dollars, calling stolen wrongly raises wanted by 1 star.
 * E at the counter sells a found item for 20-80 dollars, once per day
 * (persisted in localStorage 'havocbay-pawn-sell'). Open 09:00-22:00.
 * Swing Appraisal: one offer at the balance for PAY.petty starts a 60-second
 * round of 3 items. The needle swings left and right and an appraisal only
 * locks while the needle swings over the mark (|tip| >= 0.55); calling on a
 * still needle in the middle costs 10 s, as does calling against the truth.
 * 3 clean appraisals pay PAY.job. Open 09:00-22:00, case prices unchanged.
 * Exterior: painted shopfront with striped awning, window frames and a
 * lettered SECOND TIDE sign, plus one parked sedan at the kerb bay.
 * Procedural only (no external assets).
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Vehicle } from '../entities/Vehicle';

const CX = 287, CZ = 123;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const GOLD = 0xd8a838, WOOD = 0x8a6844, WOOD_D = 0x5e452c, STEEL = 0xb8c0c8, STEEL_D = 0x6a747c;
const CREAM = 0xe8e2d4, RED = 0xb03a3a, TEAL = 0x1f9aa8, DARK = 0x2a2c30;
const CASE_COLS = [0x6a4a26, 0x3a3d44, 0x5e452c, 0x2f4a4a, 0x6a2a2a, 0x4a3a5a];
const ITEMS = ['gold watch', 'silver locket', 'jade ring', 'brass compass', 'ruby brooch', 'tide pearl', 'pocket knife', 'old guitar', 'pearl necklace', 'silver trophy', 'copper sextant', 'ivory fan'];
const TRUTHS = ['genuine', 'replica', 'stolen'] as const;
type Truth = typeof TRUTHS[number];

interface CaseSpot { x: number; z: number; truth: Truth; name: string; readyAt: number; }
interface Person { model: CharacterModel; phase: number; kind: 'broker' | 'customer'; home: { x: number; z: number; yaw: number }; }

export class RoomPawnShop implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private root!: THREE.Group;
  private car: Vehicle | null = null;
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private cases: CaseSpot[] = [];
  private counterPos = { x: CX, z: CZ + 3.9 };
  private safePos = { x: CX + 8.2, z: CZ + 1.5 };
  private appraisal: { caseIdx: number; pick: number; hold: number; marker: number; dir: number } | null = null;
  private glowMat!: THREE.MeshStandardMaterial;
  private scaleBeam: THREE.Group | null = null;
  private scale: { t: number; idx: number; age: number; phase: number; items: { name: string; dir: number }[] } | null = null;
  private tip = 0;
  private appraised = 0;
  private dayCount = 0;
  private lastTod = 0;
  private visible = false;
  private dimmed = false;

  constructor(private game: Game) {
    (game as any).pawnshop = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:420px;background:rgba(24,18,10,.92);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#d8a838,#ffe9a8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2210;border:1px solid #d8a838;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  busy() { return !!this.scale || !!this.appraisal; }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, customers: this.people.length - 1, appraised: this.appraised, cases: this.cases.length, tod: +this.game.gfx.timeOfDay.toFixed(2), scaleActive: !!this.scale, scaleTip: +this.tip.toFixed(2), overMark: Math.abs(this.tip) >= 0.55, scaleCall: this.scale ? this.scale.idx + 1 : 0, scaleLeft: this.scale ? Math.ceil(this.scale.t) : 0 };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    // One unique emissive material shared by the scale pointer and every case lamp.
    this.glowMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb347, emissiveIntensity: 1.1, roughness: 0.4 });
    const root = new THREE.Group(); root.name = 'pawnshop-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Second Tide Pawnbrokers', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 18; i++) for (let j = 0; j < 12; j++) {
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x9a8a70 : 0x8a7a60, 0, 0, 4);
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xcbbfa8);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xcbbfa8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-5.6), FY, this.Z(-HD), 8.4, H, 0.15, 0xcbbfa8);
    k.box(this.X(5.6), FY, this.Z(-HD), 8.4, H, 0.15, 0xcbbfa8);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, 0xcbbfa8);
    r.solid(this.X(-5.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(this.X(5.6), FY, this.Z(-HD), 4.2, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xcbbfa8);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xcbbfa8);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'pawnshop-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'pawnshop-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8dfcc, true);
    for (const u of [-6, 0, 6]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    for (const [u, v] of [[-5, -3.2], [0, -3.2], [5, -3.2], [-5, 0.8], [0, 0.8], [5, 0.8]] as [number, number][]) {
      const c: CaseSpot = { x: this.X(u), z: this.Z(v), truth: TRUTHS[Math.floor(Math.random() * 3)], name: ITEMS[Math.floor(Math.random() * ITEMS.length)], readyAt: 0 };
      this.cases.push(c);
      k.box(c.x, FY, c.z, 2.7, 0.12, 1.1, WOOD_D);
      k.box(c.x - 1.3, FY, c.z, 0.08, 0.9, 1.0, WOOD);
      k.box(c.x + 1.3, FY, c.z, 0.08, 0.9, 1.0, WOOD);
      k.box(c.x, FY, c.z - 0.5, 2.6, 0.9, 0.08, WOOD);
      k.box(c.x, FY, c.z + 0.5, 2.6, 0.9, 0.08, WOOD);
      k.box(c.x - 0.7, FY + 0.45, c.z, 0.35, 0.22, 0.35, GOLD, 0, 1.0);
      k.lump(c.x, FY + 0.5, c.z, 0.14, 0.14, 0.14, 0xffeeee, 0, 1.2);
      k.box(c.x + 0.7, FY + 0.45, c.z, 0.3, 0.18, 0.3, STEEL, 0, 0.8);
      r.glass(c.x, FY + 0.9, c.z, 2.5, 0.3, 0.9);
      const lampMesh = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.06, 0.7), this.glowMat);
      lampMesh.position.set(c.x, FY + 1.3, c.z); lampMesh.castShadow = false; lampMesh.name = 'pawnshop-case-lamp';
      r.group.add(lampMesh);
      r.solid(c.x, FY, c.z, 1.35, 0.45, 0.55);
      r.lamp(c.x, FY + 1.9, c.z, 3.2);
      r.look(c.x, FY, c.z + 1.1, Math.PI);
    }
    const body = new THREE.InstancedMesh(new THREE.BoxGeometry(2.7, 0.16, 1.1), mats.std({ roughness: 0.4, metalness: 0.6 }), this.cases.length);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    this.cases.forEach((c, i) => {
      dummy.position.set(c.x, FY + 0.95, c.z); dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      body.setMatrixAt(i, dummy.matrix); body.setColorAt(i, col.setHex(CASE_COLS[i % CASE_COLS.length]));
    });
    body.name = 'pawnshop-case-lids'; body.instanceMatrix.needsUpdate = true;
    if (body.instanceColor) body.instanceColor.needsUpdate = true;
    r.group.add(body);
    k.box(CX, FY, this.Z(4.9), 12, 1.05, 0.9, WOOD_D);
    k.box(CX, FY + 1.05, this.Z(4.9), 12.4, 0.06, 1.0, WOOD);
    for (let i = 0; i < 7; i++) k.box(this.X(-5.4 + i * 1.8), FY + 1.15, this.Z(4.9), 0.9, 0.25, 0.5, [GOLD, STEEL, RED, TEAL, CREAM, 0x8a6ab8, 0x3a6ab8][i], 0, 0.6);
    r.solid(CX, FY, this.Z(4.9), 6, 0.52, 0.45);
    k.box(this.X(-4.2), FY + 1.1, this.Z(4.9), 0.9, 0.5, 0.6, STEEL_D);
    k.prism(this.X(-4.2), FY + 1.6, this.Z(4.9), 0.22, 0.3, 0x22262a);
    k.lump(this.X(-4.2), FY + 1.75, this.Z(4.9), 0.08, 0.08, 0.08, 0xffe9a8, 0, 1.5);
    // Tipping balance: left pan = genuine, right pan = replica. The beam swings
    // from the wrong side and settles on the truth; the pointer shares glowMat.
    const sx = this.X(-4.2), sz = this.Z(4.9);
    const base = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.1, 0.7), mats.std({ color: STEEL_D, roughness: 0.45, metalness: 0.7 }));
    base.position.set(sx, FY + 1.18, sz); base.castShadow = false; r.group.add(base);
    const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 0.55, 10), mats.std({ color: STEEL, roughness: 0.3, metalness: 0.8 }));
    pillar.position.set(sx, FY + 1.5, sz); pillar.castShadow = false; r.group.add(pillar);
    const beam = new THREE.Group(); beam.position.set(sx, FY + 1.8, sz); beam.name = 'pawnshop-scale-beam'; r.group.add(beam);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.07, 0.07), mats.std({ color: GOLD, roughness: 0.3, metalness: 1 }));
    bar.castShadow = false; beam.add(bar);
    const pointer = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.38, 0.06), this.glowMat);
    pointer.position.set(0, -0.2, 0.12); pointer.castShadow = false; beam.add(pointer);
    for (const s of [-1, 1]) {
      const pan = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.18, 0.06, 12), mats.std({ color: s < 0 ? GOLD : STEEL, roughness: 0.3, metalness: 0.9 }));
      pan.position.set(s * 0.75, -0.3, 0); pan.castShadow = false; beam.add(pan);
    }
    this.scaleBeam = beam;
    // Centre mark the needle swings over: gold tick on the beam hub, front face.
    const mark = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.34, 0.05), mats.std({ color: GOLD, roughness: 0.3, metalness: 1 }));
    mark.position.set(sx, FY + 1.8, sz + 0.14); mark.castShadow = false; mark.name = 'pawnshop-scale-mark'; r.group.add(mark);
    k.box(this.safePos.x, FY + 1.5, this.safePos.z, 1.4, 2.6, 0.5, STEEL_D);
    k.box(this.safePos.x, FY + 1.5, this.safePos.z + 0.28, 1.2, 2.2, 0.1, STEEL);
    k.prism(this.safePos.x, FY + 1.5, this.safePos.z + 0.35, 0.28, 0.3, 0x22262a);
    r.solid(this.safePos.x, FY, this.safePos.z, 0.7, 1.3, 0.3);
    for (let i = 0; i < 6; i++) {
      const px = this.X(-8.5), pz = this.Z(-3.8 + i * 1.7);
      k.box(px, FY + 1.6, pz, 0.06, 1.7, 1.2, [CREAM, 0xd8c8b0, 0xc8d0d8][i % 3]);
      k.box(px + 0.05, FY + 2.1, pz, 0.03, 0.5, 1.0, RED);
      k.lump(px + 0.05, FY + 1.45, pz, 0.2, 0.32, 0.12, 0x8a6a4a);
    }
    r.solid(this.X(-8.5), FY, CZ, 0.1, 1.8, 5.2);
    k.box(this.X(-7.2), FY, this.Z(-4.9), 2.4, 0.08, 0.6, WOOD);
    k.box(this.X(-7.2), FY, this.Z(-5.15), 0.06, 0.75, 0.5, WOOD_D);
    k.box(this.X(-7.2), FY, this.Z(-4.65), 0.06, 0.75, 0.5, WOOD_D);
    r.solid(this.X(-7.2), FY, this.Z(-4.9), 1.2, 0.4, 0.3);
    r.lamp(CX, FY + 2.2, this.Z(4.9), 3.5);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), GOLD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(4.1), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Second')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a3a26);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD); }
    roomShell(r, ex, 0xcbbfa8, false, 1);
    ex.flush(r.ext, 'pawnshop-shell', sharedDressMaterial(), 420, true);
    this.buildShopfront(r);
    // Exactly 6 PropKit props, all clear of the door path and the lanes.
    props.add(r.ext, 'sign', { x: CX, z: this.Z(-HD) - 0.4, rotY: Math.PI, scale: 1.4, text: 'SECOND TIDE', color: 0x1f9aa8 });
    props.add(r.ext, 'lamp', { x: CX - 6.2, z: this.Z(-HD) - 1.8 });
    props.add(r.ext, 'lamp', { x: CX + 6.2, z: this.Z(-HD) - 1.8 });
    props.add(r.ext, 'stall', { x: CX + 7.2, z: this.Z(-HD) - 3.6, rotY: Math.PI, text: 'PAWNS', color: 0xd8a838 });
    props.add(r.ext, 'barrels', { x: CX - 7.2, z: this.Z(-HD) - 3.6, rotY: 0.3, color: 0xd8a838 });
    props.add(r.ext, 'cones', { x: CX - 10, z: this.Z(-HD) - 7, rotY: 0.3, color: 0xd8322a });
    // One parked real car at the kerb bay (street z = 82, 6.5 m from centre).
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(277, 0.9, 88.5), Math.PI / 2, GOLD);
      v.input.handbrake = true; this.car = v;
    } catch { this.car = null; }
  }

  /** Painted front: teal band, gold pilasters / window frames, striped awning. One merged vertex-colour mesh. */
  private buildShopfront(r: Room) {
    const zf = this.Z(-HD) - 0.08;
    const parts: THREE.BufferGeometry[] = [];
    const col = new THREE.Color();
    const part = (hex: number, x: number, y: number, z: number, w: number, h: number, d: number, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rx) g.rotateX(rx);
      g.translate(x, y, z);
      const n = g.getAttribute('position').count;
      const arr = new Float32Array(n * 3); col.setHex(hex);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    };
    part(0x1a6a74, CX, FY + 0.5, zf, W, 1.0, 0.08); // painted lower band
    part(GOLD, CX, FY + 1.06, zf, W, 0.12, 0.09); // gold trim
    for (const s of [-1, 1]) {
      part(CREAM, this.X(s * 8.2), FY + H / 2, zf, 0.85, H, 0.08); // pilasters
      part(GOLD, this.X(s * 8.2), FY + H - 0.08, zf, 1.05, 0.18, 0.1);
      part(GOLD, this.X(s * 8.2), FY + 0.09, zf, 1.05, 0.18, 0.1);
      // window case frames around the two shop windows
      const wx = this.X(s * 4.6);
      part(GOLD, wx, FY + 1.1, zf, 2.7, 0.1, 0.1);
      part(GOLD, wx, FY + 2.5, zf, 2.7, 0.1, 0.1);
      part(GOLD, wx - 1.3, FY + 1.8, zf, 0.1, 1.5, 0.1);
      part(GOLD, wx + 1.3, FY + 1.8, zf, 0.1, 1.5, 0.1);
      part(CREAM, wx, FY + 1.0, zf, 3.0, 0.12, 0.28); // sill
    }
    part(GOLD, CX - 1.35, FY + 1.5, zf, 0.3, 3.0, 0.1); // door surround
    part(GOLD, CX + 1.35, FY + 1.5, zf, 0.3, 3.0, 0.1);
    part(GOLD, CX, FY + 3.05, zf, 3.2, 0.4, 0.1);
    // Striped awning: 9 bands sloping out over the pavement, above the door head.
    for (let i = 0; i < 9; i++) part(i % 2 ? 0xe8e2d4 : 0x1f9aa8, CX - 8 + i * 2, FY + 3.4, zf - 1.1, 2.0, 0.06, 2.4, -0.32);
    part(0x1f9aa8, CX, FY + 3.02, zf - 3.3, W, 0.36, 0.06); // valance at the low front edge
    part(GOLD, CX, FY + 2.84, zf - 3.3, W, 0.08, 0.07);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'pawnshop-shopfront'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    r.ext.add(mesh);
  }

  private person(female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, home: { x, z, yaw } });
    return m;
  }

  private buildPeople() {
    this.person(false, CX, this.Z(4.1), Math.PI, 'broker');
    this.person(true, this.X(-5), this.Z(-1.6), Math.PI, 'customer');
    this.person(false, this.X(0), this.Z(-1.6), Math.PI, 'customer');
    this.person(true, this.X(5), this.Z(-1.6), Math.PI, 'customer');
    this.person(false, this.X(-2), this.Z(2.6), Math.PI, 'customer');
    this.person(true, this.X(2.2), this.Z(2.6), Math.PI, 'customer');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 300;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      if (p.kind === 'customer') {
        const sway = Math.sin(t * 0.35 + p.phase) * 0.5;
        p.model.object.rotation.y = p.home.yaw + sway * 0.25;
        p.model.object.position.x = p.home.x + Math.sin(t * 0.2 + p.phase) * 0.3;
      } else {
        p.model.object.rotation.y = p.home.yaw + Math.sin(t * 0.4 + p.phase) * 0.08;
      }
    }
  }

  private scalePos() { return { x: this.X(-4.2), z: this.Z(4.9) }; }

  private startScale() {
    if (this.scale || this.disposed) return;
    if (!this.open()) {
      this.game.bus.emit('toast', { big: 'SECOND TIDE CLOSED', small: 'Swing Appraisal runs 09:00-22:00' });
      return;
    }
    if (!charge(this.game, PAY.petty, 'swing appraisal entry')) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars to start a Swing Appraisal` });
      return;
    }
    const picked = new Set<number>(); const items: { name: string; dir: number }[] = [];
    while (items.length < 3) {
      const i = Math.floor(Math.random() * ITEMS.length);
      if (picked.has(i)) continue;
      picked.add(i);
      items.push({ name: ITEMS[i], dir: Math.random() < 0.5 ? 1 : -1 });
    }
    this.scale = { t: 60, idx: 0, age: 0, phase: Math.random() * Math.PI * 2, items };
    this.tip = 0;
    this.game.bus.emit('toast', { big: 'SWING APPRAISAL', small: `3 calls, 60 seconds, pays ${PAY.job} dollars - call on the swing` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  /** Call only while the needle swings over the mark. A still (middle) needle costs 10 s, as does a wrong side. */
  private callScale() {
    const s = this.scale; if (!s || this.disposed) return;
    const item = s.items[s.idx];
    if (Math.abs(this.tip) < 0.55) {
      s.t -= 10;
      this.game.bus.emit('toast', { big: 'STILL NEEDLE', small: `-10 seconds - wait for the needle to swing over the mark` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      return;
    }
    if (Math.sign(this.tip) === item.dir) {
      this.game.bus.emit('toast', { big: s.idx + 1 >= 3 ? 'LAST CALL CLEAN' : 'CLEAN CALL', small: `${item.name} was ${item.dir > 0 ? 'genuine' : 'replica'}` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      s.idx++; s.age = 0; s.phase = Math.random() * Math.PI * 2;
      if (s.idx >= 3) {
        this.scale = null;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'swing appraisal - 3 clean calls' });
        this.game.bus.emit('toast', { big: 'SWING APPRAISAL BANKED!', small: `3 clean calls - +${PAY.job} dollars` });
      }
    } else {
      s.t -= 10;
      this.game.bus.emit('toast', { big: 'WRONG SIDE', small: `-10 seconds - ${item.name} swings the other way` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private endAppraisal(ok: boolean) {
    const a = this.appraisal; if (!a) return;
    this.appraisal = null; this.panel.style.display = 'none';
    const c = this.cases[a.caseIdx];
    if (ok) {
      this.appraised++;
      const pay = 50 + Math.floor(Math.random() * 71);
      c.readyAt = this.game.time + 30;
      c.truth = TRUTHS[Math.floor(Math.random() * 3)]; c.name = ITEMS[Math.floor(Math.random() * ITEMS.length)];
      this.game.bus.emit('cash', { amount: pay, reason: `appraised ${c.name}` });
      this.game.bus.emit('toast', { big: 'APPRAISAL CORRECT', small: `${c.name} was ${c.truth} - ${pay} dollars` });
    } else if (TRUTHS[a.pick] === 'stolen' && c.truth !== 'stolen') {
      this.game.bus.emit('crime', { kind: 'pawnshop-false-stolen', heat: 100, position: this.game.player.position.clone() });
      this.game.bus.emit('toast', { big: 'WANTED POSTER!', small: `That ${c.name} was not stolen - +1 star` });
    } else {
      this.game.bus.emit('toast', { big: 'WRONG CALL', small: `${c.name} was ${c.truth} - no payout` });
    }
  }

  update(dt: number) {
    if (this.disposed || !this.room) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) this.dayCount++;
    this.lastTod = tod;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.scale) {
      const s = this.scale;
      s.t -= dt; s.age += dt;
      if (s.t <= 0 || !this.open() || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 300) {
        this.scale = null;
        this.game.bus.emit('toast', { big: 'SWING APPRAISAL LOST', small: 'Out of time - the scale resets' });
        this.hint.style.opacity = '0';
        return;
      }
      const item = s.items[s.idx];
      // Needle swings continuously over the mark: only |tip| >= 0.55 locks a
      // call; the middle is a still needle and costs 10 s. Phase differs per item.
      this.tip = Math.sin(s.age * 2.4 + s.phase) * 0.95;
      if (this.scaleBeam) this.scaleBeam.rotation.z = this.tip * 0.3;
      const over = Math.abs(this.tip) >= 0.55;
      if (this.glowMat) this.glowMat.emissiveIntensity = over ? 2.3 : 0.7;
      const sp = this.scalePos();
      if (!this.game.player.vehicle && this.dist(sp.x, sp.z) < 4) {
        (this.game as any).interact?.offer({
          id: 'pawn-scale-call', x: sp.x, y: 1.2, z: sp.z, r: 4, priority: 7,
          label: over ? `Call on the swing - ${item.name} (${s.idx + 1}/3, ${Math.ceil(s.t)}s)` : `Wait for the swing - ${item.name} (${s.idx + 1}/3, ${Math.ceil(s.t)}s)`,
          act: () => this.callScale(),
        });
      }
      this.hint.textContent = over ? `SWING ${s.idx + 1}/3 - ${item.name.toUpperCase()} - ${Math.ceil(s.t)}s - NEEDLE OVER THE MARK` : `SWING ${s.idx + 1}/3 - ${item.name.toUpperCase()} - ${Math.ceil(s.t)}s - wait for the needle`;
      this.hint.style.opacity = '1';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) < 300) {
      this.tip = Math.sin(this.game.time * 0.9) * 0.12;
      if (this.scaleBeam) this.scaleBeam.rotation.z = this.tip * 0.3;
      if (this.glowMat) this.glowMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    }
    if (this.appraisal) {
      const a = this.appraisal;
      const c = this.cases[a.caseIdx];
      a.marker += a.dir * dt * 1.4;
      if (a.marker > 1) { a.marker = 1; a.dir = -1; }
      if (a.marker < 0) { a.marker = 0; a.dir = 1; }
      if (this.game.input.pressed('KeyA')) a.pick = (a.pick + TRUTHS.length - 1) % TRUTHS.length;
      if (this.game.input.pressed('KeyD')) a.pick = (a.pick + 1) % TRUTHS.length;
      const inGreen = a.marker >= 0.42 && a.marker <= 0.58;
      const near = this.dist(c.x, c.z) < 2.4;
      if (near && inGreen && this.game.input.down('KeyE')) {
        a.hold += dt;
        if (a.hold >= 1) { this.endAppraisal(TRUTHS[a.pick] === c.truth); this.hint.style.opacity = '0'; return; }
      } else {
        a.hold = Math.max(0, a.hold - dt * 2);
        if (!near) { this.endAppraisal(false); this.hint.style.opacity = '0'; return; }
      }
      this.pTitle.textContent = `APPRAISING: ${c.name.toUpperCase()}`;
      this.pBody.textContent = `A/D: ${TRUTHS[a.pick].toUpperCase()} (marker ${Math.round(a.marker * 100)}%, green 42-58%) - HOLD E in the green for 1 s`;
      this.panel.style.display = 'block';
      this.pFill.style.width = `${Math.min(100, a.hold * 100)}%`;
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 300 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const sp = this.scalePos();
    if (this.dist(sp.x, sp.z) < 3.5 && this.open()) {
      (this.game as any).interact?.offer({
        id: 'pawn-scale-start', x: sp.x, y: 1.2, z: sp.z, r: 3.5, priority: 6,
        label: `Swing Appraisal - ${PAY.petty} dollars, 3 calls pays ${PAY.job} dollars`,
        act: () => this.startScale(),
      });
      this.hint.textContent = 'Swing Appraisal at the balance - 3 calls, 60 seconds';
      this.hint.style.opacity = '1';
      return;
    }
    if (!this.open()) {
      this.hint.textContent = 'SECOND TIDE PAWNBROKERS - CLOSED (09:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.5;
    const nearSafe = this.dist(this.safePos.x, this.safePos.z) < 2.2;
    let nearCase = -1;
    this.cases.forEach((c, i) => { if (this.dist(c.x, c.z) < 2.2) nearCase = i; });
    if (nearCounter) {
      if (this.game.input.pressed('KeyE')) {
        const today = new Date().toISOString().slice(0, 10);
        if (localStorage.getItem('havocbay-pawn-sell') === today) {
          this.game.bus.emit('toast', { big: 'SECOND TIDE', small: 'Already sold a find today - come back tomorrow' });
        } else {
          localStorage.setItem('havocbay-pawn-sell', today);
          const pay = 20 + Math.floor(Math.random() * 61);
          this.game.bus.emit('cash', { amount: pay, reason: 'sold a found item' });
          this.game.bus.emit('toast', { big: 'SOLD!', small: `Found item fenced for ${pay} dollars - once a day` });
        }
      }
      this.hint.textContent = 'E - Sell a found item (20-80 dollars, once a day)';
      this.hint.style.opacity = '1';
    } else if (nearSafe) {
      if (this.game.input.pressed('KeyE')) this.game.bus.emit('toast', { big: 'SAFE', small: 'Locked. The broker keeps the good stuff inside.' });
      this.hint.textContent = 'E - Wall safe (locked)';
      this.hint.style.opacity = '1';
    } else if (nearCase >= 0) {
      const c = this.cases[nearCase];
      if (this.game.input.pressed('KeyE')) {
        if (this.game.time < c.readyAt) this.game.bus.emit('toast', { big: 'CASE RESTOCKING', small: 'That case is being restocked' });
        else {
          this.appraisal = { caseIdx: nearCase, pick: 0, hold: 0, marker: 0, dir: 1 };
          this.game.bus.emit('toast', { big: 'APPRAISAL', small: `Is this ${c.name} genuine, replica or stolen?` });
        }
      }
      this.hint.textContent = 'E - Appraise the case (50-120 dollars if right)';
      this.hint.style.opacity = '1';
    } else {
      this.hint.style.opacity = '0';
    }
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.scale = null; this.appraisal = null;
    this.hint?.remove(); this.panel?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { this.glowMat?.dispose(); } catch { /* already gone */ }
    if (this.room) { try { dropInteriors((r) => r.group === this.room.group); } catch { /* no registry */ }
      for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } } }
    if (this.root) this.game.gfx.scene.remove(this.root);
    delete (this.game as any).pawnshop;
  }
}
