/**
 * S88 - The Bayline Courthouse: a 22 x 13 m walk-in courtroom at block centre (369, -123),
 * north door at (369, -131) facing -z. Built on the Room / INTERIORS pattern (id 'courthouse'),
 * so InteriorLife opens the door and portal-culls the room. Inside: judge's bench, 6-seat jury
 * box, witness stand, clerk desk, evidence table, flag and a 12-seat public gallery.
 * DO: E at the clerk desk (09:00-18:00) to pick 1 of 3 original cases and present evidence on
 * a 3-round timing bar - 2 correct rulings acquit and pay 150-350 dollars, a loss locks you
 * out for 60 s. E at the bail desk posts 100 dollars and cuts wanted by 1 star.
 * One judge, one clerk, 6 jurors and 8 gallery watchers in one InstancedMesh.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = -123;
const W = 22, D = 13, FY = 0.18, H = 4.4;
const HW = W / 2, HD = D / 2;
const WOOD = 0x6b4a2a, WOOD_D = 0x46301a, MARBLE = 0xd8d4cc, CREAM = 0xece6d8, GOLD = 0xd8a838, BRASS = 0x9a7434, NAVY = 0x24406e, RED = 0x8a2a2a, TEAL = 0x2a6a72;

interface CaseDef { name: string; defendant: string; evidence: string[] }
const CASES: CaseDef[] = [
  { name: 'THE PIER PURSE SNATCH', defendant: 'Marla Voss', evidence: ['Dock camera still', 'Blue umbrella', 'Tide-wet sand print'] },
  { name: 'THE FOG-LIGHTS HARBOUR CASE', defendant: 'Theo Brine', evidence: ['Ferry manifest', 'Fog-horn log', 'Salt-stained glove'] },
  { name: 'THE CAKE-SHOP COUNTERFEIT', defendant: 'Rosa Feld', evidence: ['Gold-leaf sample', 'Ledger page 12', 'Whisk with monogram'] },
];

const SAND = 0xd9b98a, SAND_D = 0xb99a6b, CORAL = 0xe06a4a, TURQ = 0x2fd8ff;
const BEATS = [
  { x: CX - 2.5, name: 'Dock camera still' }, { x: CX - 1.5, name: 'Blue umbrella' },
  { x: CX - 0.5, name: 'Tide-wet sand print' }, { x: CX + 0.5, name: 'Ferry manifest' },
  { x: CX + 1.5, name: 'Fog-horn log' }, { x: CX + 2.5, name: 'Salt-stained glove' },
];
const EVID = [
  { x: CX - 5.5, z: CZ - 1.8, name: 'Dock camera still' },
  { x: CX, z: CZ - 1.8, name: 'Blue umbrella' },
  { x: CX + 5.5, z: CZ - 1.8, name: 'Tide-wet sand print' },
];

export class RoomCourthouse implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private room!: Room;
  private root!: THREE.Group;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private frontGeo: THREE.BufferGeometry | null = null;
  private witness!: CharacterModel;
  private wx = CX - 8.2;
  private wz = CZ - 3.2;
  private wyaw = 0;
  private targetYaw = 0;
  private veerT = 9;
  private hz = 0;
  private sideT = 0;
  private cross: { t: number; tail: number; phase: number; done: boolean[] } | null = null;
  private blowCd = 0;
  private cafeCd = 0;
  private crossWins = 0;
  private evid: InstHandle[] = [];
  private witRing: InstHandle | null = null;
  private evidKey = '';
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private clerkPos = { x: CX - 8, z: CZ + 4.6 };
  private bailPos = { x: CX + 8, z: CZ + 4.6 };
  private people!: THREE.InstancedMesh;
  private folk!: Crowd; // real people, see docs/COOKBOOK.md R25
  private pSpot: { x: number; z: number; yaw: number; phase: number; y?: number }[] = [];
  private menuOpen = false;
  private trial: { caseIdx: number; round: number; good: number; t: number; zone: number } | null = null;
  private lockoutUntil = 0;
  private bailUntil = 0;
  private verdict = '';
  private visible = false;
  private dimmed = false;
  private dummy = new THREE.Object3D();
  private trialsWon = 0;
  private bail: { t: number; beats: number; phase: 'choose' | 'case'; caseT: number; stamp: number } | null = null;
  private bailRing: InstHandle | null = null;
  private beatRing: InstHandle | null = null;
  private sealMat = mats.unique({ color: 0x1a2a2a, emissive: TURQ, emissiveIntensity: 0.8, roughness: 0.4 });
  private sealMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private sealBaseY = 0;
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).courthouse = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:500px;background:rgba(12,14,20,.95);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4';
    this.pOpts = document.createElement('div');
    this.pOpts.style.cssText = 'font-size:16px;text-align:left;margin-top:8px;line-height:1.7;color:#ffe9b8;white-space:pre-wrap';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.cross) this.endCross(false); if (!this.disposed && this.bail) this.endBail(); });
    this.build();
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 6, 0.9, CZ - 14.5), Math.PI / 2, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy() { return this.cross !== null || this.trial !== null || this.menuOpen || this.bail !== null; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.open() || this.trial !== null || this.cross !== null, visible: this.visible, x: CX, z: CZ,
      trial: this.trial !== null, verdict: this.verdict,       trialsWon: this.trialsWon,
      bail: this.bail ? { t: Math.ceil(this.bail.t), beats: this.bail.beats, phase: this.bail.phase } : null, car: this.car !== null && !this.car.destroyed,
      people: this.pSpot.length, bailCd: Math.max(0, Math.round(this.bailUntil - this.game.time)),
      cross: this.cross ? { t: +this.cross.t.toFixed(1), tail: Math.floor(this.cross.tail), phase: this.cross.phase, done: this.cross.done.filter(Boolean).length } : null,
      witness: { x: +this.wx.toFixed(1), z: +this.wz.toFixed(1), veerT: Math.round(this.veerT) },
      crossWins: this.crossWins,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'courthouse-root'; this.game.gfx.scene.add(root); this.root = root;
    const r = new Room('Courthouse', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    // marble floor with wood border
    k.box(CX, FY, CZ, W, 0.02, D, MARBLE, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD + 0.3), W, 0.03, 0.6, WOOD_D, 0, 0, 4);
    k.box(CX, FY, this.Z(HD - 0.3), W, 0.03, 0.6, WOOD_D, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap (-1.4..1.4) + two real window openings (1.1..2.5 m), panes on the outer face
    const nw = (cx: number, w: number, y0: number, h: number) => { k.box(cx, y0, this.Z(-HD), w, h, 0.15, CREAM); r.solid(cx, y0, this.Z(-HD), w / 2, h / 2, 0.08); };
    for (const s of [-1, 1]) {
      nw(this.X(s * 8.45), 5.1, FY, H); // outer piece: |x| 5.9..11
      nw(this.X(s * 2.35), 1.9, FY, H); // inner piece: |x| 1.4..3.3
      nw(this.X(s * 4.6), 2.6, FY, 1.1); // window sill
      nw(this.X(s * 4.6), 2.6, FY + 2.5, H - 2.5); // window lintel
      r.solid(this.X(s * 4.6), FY + 1.1, this.Z(-HD), 1.3, 0.7, 0.05); // glass pane is physical
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD) - 0.09, 2.6, 1.4, 0.03, 'courthouse-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.3);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffe8b8, 'courthouse-impostor'));
    }
    nw(CX, 2.8, FY + 2.7, H - 2.7); // door lintel
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e4, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-3.6, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    // ---- judge's bench on a raised platform, north ----
    k.box(CX, FY, this.Z(-5.9), 12, 0.35, 1.6, WOOD_D, 0, 0, 4); // platform
    r.solid(CX, FY, this.Z(-5.9), 6, 0.18, 0.8);
    k.box(CX, FY + 0.35, this.Z(-5.6), 7, 1.15, 0.5, WOOD);
    k.box(CX, FY + 1.5, this.Z(-5.6), 7.2, 0.08, 0.55, GOLD, 0, 0.8); // brass top
    k.box(CX - 1.8, FY + 1.58, this.Z(-5.6), 0.3, 0.08, 0.12, GOLD, 0, 1.4); // gavel
    k.box(CX + 1.8, FY + 1.58, this.Z(-5.6), 0.5, 0.3, 0.35, NAVY, 0, 0.4); // sound block
    for (const u of [-3, 3]) { k.box(this.X(u), FY + 0.35, this.Z(-5.6), 0.25, 1.4, 0.25, WOOD_D); k.box(this.X(u), FY + 1.75, this.Z(-5.6), 0.6, 0.35, 0.35, NAVY); } // mace posts
    // flag, north-west corner
    k.prism(this.X(-10), FY, this.Z(-5.4), 0.05, 3.6, BRASS, 6);
    k.box(this.X(-10) + 0.7, FY + 3.1, this.Z(-5.4), 1.4, 0.8, 0.03, RED, 0, 0.3);
    k.box(this.X(-10) + 0.3, FY + 3.1, this.Z(-5.4), 0.6, 0.4, 0.035, NAVY, 0, 0.3);
    // ---- witness stand, west ----
    k.box(this.X(-8.2), FY, this.Z(-3.2), 1.8, 0.9, 1.4, WOOD, 0, 0, 4);
    k.box(this.X(-8.2), FY + 0.9, this.Z(-3.2), 2.0, 0.06, 1.6, WOOD_D, 0, 0.3);
    r.solid(this.X(-8.2), FY, this.Z(-3.2), 0.9, 0.45, 0.7);
    // ---- jury box, east: railing + 6 seats ----
    k.box(this.X(9.2), FY, this.Z(-2.2), 0.12, 1.05, 5.2, WOOD, 0, 0, 4);
    k.box(this.X(9.2), FY + 1.05, this.Z(-2.2), 0.18, 0.06, 5.2, GOLD, 0, 0.6);
    r.solid(this.X(9.2), FY, this.Z(-2.2), 0.06, 0.52, 2.6);
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.2 + Math.floor(i / 3) * 2.2), x = this.X(8.1 + (i % 3) * 0.55);
      k.box(x, FY, z, 0.55, 0.45, 0.55, NAVY, 0, 0, 4);
      k.box(x, FY + 0.45, z + 0.28, 0.55, 0.7, 0.08, WOOD_D);
      r.seat(x, FY, z, -Math.PI / 2);
    }
    // ---- clerk desk (west) + bail desk (east), south ----
    for (const d of [this.clerkPos, this.bailPos]) {
      k.box(d.x, FY, d.z, 3.6, 1.05, 0.9, WOOD);
      k.box(d.x, FY + 1.05, d.z, 3.8, 0.05, 1.0, WOOD_D);
      k.box(d.x - 1.2, FY + 1.1, d.z, 0.6, 0.25, 0.4, CREAM, 0, 0.4);
      k.box(d.x + 1.2, FY + 1.1, d.z, 0.5, 0.35, 0.35, BRASS, 0, 0.8);
      r.solid(d.x, FY, d.z, 1.8, 0.52, 0.45);
    }
    k.box(this.clerkPos.x, FY, this.clerkPos.z - 0.8, 0.9, 1.2, 0.06, GOLD, 0, 0.5); // clerk nameplate
    k.box(this.bailPos.x, FY, this.bailPos.z - 0.8, 0.9, 1.2, 0.06, GOLD, 0, 0.5); // bail nameplate
    k.box(this.clerkPos.x, FY + 1.08, this.clerkPos.z, 3.8, 0.06, 1.0, MARBLE); // marble clerk desk top
    const sealGeo = new THREE.BoxGeometry(0.28, 0.42, 0.28);
    this.sealMesh = new THREE.Mesh(sealGeo, this.sealMat);
    this.sealBaseY = FY + 1.31;
    this.sealMesh.position.set(this.bailPos.x + 1.2, this.sealBaseY, this.bailPos.z);
    r.group.add(this.sealMesh);
    const lampGeo = new THREE.SphereGeometry(0.16, 10, 8);
    const lampMesh = new THREE.Mesh(lampGeo, this.sealMat);
    this.lampMesh = lampMesh;
    lampMesh.position.set(this.clerkPos.x - 1.2, FY + 1.35, this.clerkPos.z);
    r.group.add(lampMesh);
    this.bailRing = inst.add('ring', { x: this.bailPos.x, y: FY + 0.05, z: this.bailPos.z + 1.6, scale: 2.5, color: TURQ, owner: r.group });
    this.beatRing = inst.add('ring', { x: CX - 2.5, y: FY + 0.05, z: CZ + 1.2, scale: 2, color: GOLD, owner: r.group, visible: false });
    // ---- evidence table, centre ----
    k.box(CX, FY, CZ + 1.2, 4.2, 0.75, 1.2, WOOD, 0, 0, 4);
    k.box(CX, FY + 0.75, CZ + 1.2, 4.4, 0.06, 1.4, WOOD_D, 0, 0.3);
    r.solid(CX, FY, CZ + 1.2, 2.1, 0.38, 0.6);
    for (let i = 0; i < 5; i++) {
      const c = [RED, TEAL, GOLD, NAVY, 0x2f8a6b][i];
      k.box(CX - 1.6 + i * 0.8, FY + 0.81, CZ + 1.2, 0.5, 0.3, 0.5, c, 0, 0.2);
      k.box(CX - 1.6 + i * 0.8, FY + 1.11, CZ + 1.2, 0.34, 0.12, 0.34, CREAM, 0, 0.4);
    }
    // ---- public gallery: 12 seats, two rows south ----
    for (const v of [3.0, 4.5]) for (let i = 0; i < 6; i++) {
      const x = this.X(-6 + i * 2.4);
      k.box(x, FY, this.Z(v), 0.9, 0.45, 0.9, WOOD, 0, 0, 4);
      k.box(x, FY + 0.45, this.Z(v) + 0.42, 0.9, 0.7, 0.08, WOOD_D);
      r.seat(x, FY, this.Z(v), Math.PI);
    }
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x24406e);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.clerkPos.x, y: FY, z: this.clerkPos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Courthouse@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0xece6d8, false, 4);
    ex.flush(r.ext, 'courthouse-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#101828'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('BAYLINE COURTHOUSE', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'courthouse-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    this.buildFront(r);
    this.witness = new CharacterModel(MODELS.woman);
    this.witness.applyLook(randomLook('business', true, () => 0.42));
    this.witness.object.position.set(this.wx, FY, this.wz);
    r.group.add(this.witness.object);
    this.witness.whenReady.then(() => this.witness.locomote(0)).catch(() => {});
    this.witRing = inst.add('ringThin', { x: this.wx, y: FY + 0.05, z: this.wz, scale: 1.3, color: 0xff6a5a, owner: r.group, visible: false });
    for (const e of EVID) this.evid.push(inst.add('ring', { x: e.x, y: FY + 0.05, z: e.z, scale: 1.6, color: GOLD, owner: r.group, visible: false }));
  }

  private buildFront(r: Room) {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.getAttribute('position').count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); paint(g, hex); parts.push(g.index ? g.toNonIndexed() : g);
    };
    const FZ = this.Z(-HD) - 0.6; // porch face, recessed door behind it
    box(CX, 0.18, FZ - 0.4, 11, 0.36, 0.8, CORAL);
    box(CX, 0.12, FZ - 1.2, 11.6, 0.24, 0.8, CORAL);
    box(CX, 0.06, FZ - 2.0, 12.2, 0.12, 0.8, CORAL);
    for (const s of [-1, 1]) {
      box(this.X(s * 3.4), 2.8, FZ, 0.7, 5.6, 0.5, SAND);
      box(this.X(s * 3.4), 0.3, FZ, 0.9, 0.6, 0.65, GOLD);
      box(this.X(s * 3.4), 5.7, FZ, 0.9, 0.3, 0.65, GOLD);
    }
    box(CX, 5.7, FZ, 9.6, 0.9, 0.6, SAND);
    box(CX, 5.3, FZ, 9.7, 0.12, 0.65, GOLD);
    box(CX, 6.1, FZ, 9.7, 0.12, 0.65, GOLD);
    const shape = new THREE.Shape(); shape.moveTo(-4.8, 0); shape.lineTo(4.8, 0); shape.lineTo(0, 1.4); shape.closePath();
    const ped = new THREE.ExtrudeGeometry(shape, { depth: 0.5, bevelEnabled: false });
    ped.translate(CX, 6.15, FZ - 0.25); paint(ped, SAND_D); parts.push(ped.index ? ped.toNonIndexed() : ped);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.frontGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'courthouse-front';
      r.ext.add(mesh);
    }
    props.add(r.ext, 'neon', { x: CX, y: 5.7, z: FZ - 0.35, rotY: Math.PI, text: 'COURT', color: TURQ });
    props.add(r.ext, 'lamp', { x: CX - 7.5, z: CZ - 13.5, color: 0xffd98a });
    props.add(r.ext, 'floodlight', { x: CX + 7.5, z: CZ - 13.5, color: TURQ });
    props.add(r.ext, 'desk', { x: CX - 6.5, z: CZ - 12.5, text: 'CLERK', color: GOLD });
    props.add(r.ext, 'stall', { x: CX + 7.5, z: CZ - 12.5, text: 'COURT CAFE', color: CORAL });
    props.add(r.ext, 'cones', { x: CX + 3.5, z: CZ - 12.5, color: CORAL });
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; phase: number; c: number; y?: number }[] = [
      { x: CX, z: this.Z(-6.1), yaw: 0, phase: 0, c: NAVY, y: 0.35 }, // judge, on the platform behind the bench
      { x: this.clerkPos.x, z: this.clerkPos.z - 1.0, yaw: 0, phase: 1.3, c: TEAL }, // clerk
    ];
    // jury and gallery sit: the spot is where their feet are, the seats are 0.45 high
    for (let i = 0; i < 6; i++) spots.push({ x: this.X(8.1 + (i % 3) * 0.55), y: -0.07, z: this.Z(-4.52 + Math.floor(i / 3) * 2.2), yaw: Math.PI, phase: i * 0.9 + 2, c: [RED, GOLD, 0x2f6b4a, 0x3a6ab8, 0x6b4a8a, 0x4a4a52][i] });
    for (let i = 0; i < 8; i++) spots.push({ x: this.X(-6 + (i % 6) * 2.4), z: this.Z(i < 6 ? 2.5 : 4.0), y: -0.07, yaw: Math.PI, phase: i * 1.1 + 3, c: [0x8a2f4a, 0x1f5a5a, 0xb85a2a, 0x2a6a72, 0x9a3a5a, 0x5a4a2a, 0x37506b, 0x7a5a2a][i] });
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8);
    head.translate(0, 0.9, 0);
    const geo = mergeGeo([body, head]);
    const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'courthouse-people';
    const col = new THREE.Color();
    for (const s of spots) { this.pSpot.push(s); mesh.setColorAt(this.pSpot.length - 1, col.setHex(s.c)); }
    r.group.add(mesh);
    this.people = mesh;
    this.folk = dressPeople(mesh, 'business', { owner: r.group, act: (i) => i === 0 ? 'stand' : i === 1 ? 'work' : i % 5 === 3 ? 'sitTalk' : 'sit', look: (i) => i === 0 ? { top: 0xf4f0e6, jacket: 0x17171c, bottom: 0x17171c, dress: false, tie: null } : { dress: false } });
  }

  private tickRoom(t: number, dt: number) {
    if (this.disposed) return;
    const open = this.open();
    this.people.visible = open;
    if (!open || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    const dummy = this.dummy, sway = this.folk.ready ? 0 : 0.12;
    this.pSpot.forEach((s, i) => {
      dummy.position.set(s.x, FY + (s.y ?? 0), s.z);
      dummy.rotation.set(0, s.yaw + Math.sin(t * 0.6 + s.phase) * sway, 0);
      dummy.scale.setScalar(1); dummy.updateMatrix();
      this.people.setMatrixAt(i, dummy.matrix);
    });
    this.people.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private showMenu() {
    this.pTitle.textContent = 'CLERK DESK — CHOOSE A CASE';
    this.pBody.textContent = 'Present evidence on a timing bar. 2 correct rulings acquit.';
    this.pOpts.textContent = CASES.map((c, i) => `${i + 1}. ${c.name} — ${c.defendant}`).join('\n');
    this.panel.style.display = 'block';
  }

  private startTrial(idx: number) {
    this.menuOpen = false;
    this.trial = { caseIdx: idx, round: 0, good: 0, t: 0, zone: 0.2 + Math.random() * 0.45 };
    this.renderTrial();
  }

  private markerPos() {
    const ph = (this.trial!.t * 1.35) % 2;
    return ph < 1 ? ph : 2 - ph;
  }

  private renderTrial() {
    if (!this.trial) return;
    const c = CASES[this.trial.caseIdx];
    const pos = this.markerPos(), z = this.trial.zone;
    let bar = '';
    for (let i = 0; i < 24; i++) {
      const f = i / 23;
      if (Math.abs(f - pos) < 0.021) bar += '|';
      else bar += f >= z && f < z + 0.2 ? '*' : '-';
    }
    this.pTitle.textContent = `${c.name} — EVIDENCE ${this.trial.round + 1}/3`;
    this.pBody.textContent = `Defendant: ${c.defendant}. Exhibit: ${c.evidence[this.trial.round]}.\nPress E when the marker is in the green (*) zone.`;
    this.pOpts.textContent = `  ${bar}\n  Correct rulings so far: ${this.trial.good} / 3`;
    this.panel.style.display = 'block';
  }

  private answerTrial() {
    if (!this.trial) return;
    const pos = this.markerPos(), z = this.trial.zone;
    if (pos >= z && pos < z + 0.2) this.trial.good++;
    this.trial.round++; this.trial.t = 0;
    if (this.trial.round >= 3) {
      const good = this.trial.good; this.trial = null; this.panel.style.display = 'none';
      if (good >= 2) {
        const pay = 150 + Math.floor(Math.random() * 201);
        this.verdict = 'acquitted'; this.trialsWon++;
        this.game.bus.emit('cash', { amount: pay, reason: 'acquittal' });
        this.game.bus.emit('toast', { big: 'ACQUITTED', small: `${good}/3 rulings — ${pay} dollars from the court fund` });
      } else {
        this.verdict = 'convicted'; this.lockoutUntil = this.game.time + 60;
        this.game.bus.emit('toast', { big: 'CASE LOST', small: `${good}/3 rulings — cooling off for 60 s` });
      }
      return;
    }
    this.renderTrial();
  }

  private startBailDecision() {
    if (this.bail || this.trial || this.cross || this.menuOpen) return;
    if (!charge(this.game, PAY.petty, 'bail decision')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to open the bail decision`); return; }
    this.bail = { t: 120, beats: 0, phase: 'choose', caseT: 0, stamp: 1.2 };
    this.game.hud.toast('BAIL DECISION', `Post bail for -1 star or take the case - 120 s`);
  }

  private endBail() {
    if (!this.bail) return;
    this.bail = null; this.beatRing?.setVisible(false); this.setHud('');
  }

  private chooseBail() {
    if (!this.bail) return;
    this.bail.stamp = 1.2;
    const w = this.game.wanted;
    if (w.level <= 0) { this.game.hud.toast('BAIL DESK', 'No wanted stars to post bail against'); this.endBail(); return; }
    this.bailUntil = this.game.time + 600;
    w.heat = w.level <= 1 ? 0 : (w.level - 1) * 100 - 20;
    if (w.heat <= 0) w.clear(); else (w as unknown as { refreshLevel?: () => void }).refreshLevel?.();
    this.game.bus.emit('toast', { big: 'BAIL POSTED', small: `-1 star - ${w.level} star${w.level === 1 ? '' : 's'} left` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.endBail();
  }

  private chooseCase() {
    if (!this.bail || this.bail.phase !== 'choose') return;
    this.bail.phase = 'case'; this.bail.caseT = 0;
    const b = BEATS[0];
    this.beatRing?.set(b.x, FY + 0.05, CZ + 1.2, 2); this.beatRing?.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'courthouse-bail-case', text: 'Bail Case' });
    this.game.hud.toast('CASE TAKEN', `Work 6 evidence beats - ${PAY.job} dollars`);
  }

  private beatPos() { const ph = (this.bail!.caseT * 1.35) % 2; return ph < 1 ? ph : 2 - ph; }

  private workBeat() {
    const b = this.bail; if (!b || b.phase !== 'case') return;
    const pos = this.beatPos(), zone = 0.35;
    if (pos >= zone && pos < zone + 0.2) {
      b.beats++; b.stamp = 1.2; b.caseT = 0;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.game.hud.toast(`EVIDENCE BEAT ${b.beats}/6`, BEATS[b.beats - 1].name);
      if (b.beats >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'bail case won' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'courthouse-bail-case' });
        this.game.hud.toast('CASE WON', `+${PAY.job} dollars - free and paid`);
        this.endBail();
      } else {
        const n = BEATS[b.beats];
        this.beatRing?.set(n.x, FY + 0.05, CZ + 1.2, 2);
      }
    } else {
      b.t -= 10; b.caseT = 0;
      this.game.hud.toast('WRONG RULING', '-10 s - watch the marker');
    }
  }

  private stepBail(dt: number) {
    const b = this.bail; if (!b) return;
    b.t -= dt; b.stamp = Math.max(0, b.stamp - dt * 1.5);
    if (b.phase === 'case') b.caseT += dt;
    if (b.t <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'courthouse-bail-case' });
      this.lockoutUntil = this.game.time + 60;
      this.game.hud.toast('CASE TIMED OUT', `Cooling off for 60 s - ${b.beats}/6 beats`);
      this.endBail();
      return;
    }
    if (b.phase === 'choose') this.setHud(`BAIL DECISION - ${Math.ceil(b.t)} s - post bail or take the case`);
    else this.setHud(`CASE ${b.beats}/6 - ${Math.ceil(b.t)} s - hold in the gold zone`);
  }

  private startCross() {
    if (this.cross || !this.open() || this.trial) return;
    if (!charge(this.game, PAY.petty, 'cross-examination')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to open a case`); return; }
    this.cross = { t: 0, tail: 0, phase: 0, done: [false, false, false] };
    this.wx = CX - 5; this.wz = CZ - 1.8; this.wyaw = Math.PI / 2; this.targetYaw = Math.PI / 2;
    this.veerT = 9; this.hz = 0; this.sideT = 0; this.blowCd = 0; this.evidKey = '';
    this.game.bus.emit('mission', { kind: 'start', id: 'courthouse-cross-exam', text: 'Cross-Examination' });
    this.game.hud.toast('CASE OPEN', 'Tail the witness - stay within 12 m for 60 s');
  }

  private endCross(ok: boolean) {
    if (!this.cross) return;
    this.cross = null; this.setHud('');
    for (const h of this.evid) h.setVisible(false);
    this.witRing?.setVisible(false);
    if (ok) {
      this.crossWins++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'cross-examination' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'courthouse-cross-exam' });
      this.game.hud.toast('CASE WON', `+${PAY.job} dollars - the witness folds`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'courthouse-cross-exam' });
      this.game.hud.toast('CASE LOST', 'The witness slips away');
    }
  }

  private tagEvidence(i: number) {
    if (!this.cross || this.cross.phase !== 1 || this.cross.done[i]) return;
    this.cross.done[i] = true;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
    this.game.hud.toast(`EXHIBIT ${i + 1} TAGGED`, EVID[i].name);
    if (this.cross.done.every(Boolean)) this.endCross(true);
  }

  private buyCafe() {
    if (this.game.time < this.cafeCd) { this.game.hud.toast('COURT CAFE', 'That coffee is still hot'); return; }
    if (!charge(this.game, PAY.petty, 'court cafe')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for coffee`); return; }
    this.cafeCd = this.game.time + 60;
    this.game.hud.toast('COURT CAFE', 'Strong coffee. The judge will never know.');
  }

  private stepWitness(dt: number, active: boolean) {
    const p = this.game.player.position;
    if (!active) {
      this.wx = CX - 8.2; this.wz = CZ - 3.2; this.wyaw = Math.PI / 2;
      this.witness.object.position.set(this.wx, FY, this.wz);
      this.witness.object.rotation.y = this.wyaw;
      this.witness.locomote(0); this.witness.update(dt);
      return;
    }
    const pd = Math.hypot(p.x - this.wx, p.z - this.wz);
    this.hz += dt;
    if (this.hz >= 1) { // 1 Hz heading check: veer every 8-12 s, sidestep when close
      this.hz = 0; this.veerT -= 1;
      if (this.veerT <= 0) {
        this.veerT = 8 + Math.floor(Math.random() * 5);
        let a = Math.random() * Math.PI * 2;
        const cx = this.wx - CX, cz = this.wz - (CZ - 1.8);
        if (cx * cx + cz * cz > 49) a = Math.atan2(-cx, -cz) + (Math.random() - 0.5) * 1.2;
        this.targetYaw = a;
      }
      if (pd < 6) {
        const away = Math.atan2(this.wx - p.x, this.wz - p.z);
        this.targetYaw = away + (Math.random() < 0.5 ? Math.PI / 2 : -Math.PI / 2);
        this.sideT = pd < 3 ? 1.5 : 1.2;
      }
    }
    if (this.sideT > 0) this.sideT -= dt;
    const off = Math.atan2(Math.sin(this.targetYaw - this.wyaw), Math.cos(this.targetYaw - this.wyaw));
    this.wyaw += off * Math.min(1, dt * 3);
    const speed = this.sideT > 0 ? 2.4 : 1.1;
    const nx = this.wx + Math.sin(this.wyaw) * speed * dt, nz = this.wz + Math.cos(this.wyaw) * speed * dt;
    if (nx > CX - 8 && nx < CX + 8 && nz > CZ - 4.8 && nz < CZ + 2.6) { this.wx = nx; this.wz = nz; }
    else this.targetYaw = Math.atan2(CX - this.wx, CZ - 1.8 - this.wz);
    this.witness.object.position.set(this.wx, FY, this.wz);
    this.witness.object.rotation.y = this.wyaw;
    this.witness.locomote(speed);
    this.witness.update(dt);
    this.witRing?.set(this.wx, FY + 0.05, this.wz, 1.3);
  }

  private stepCross(dt: number) {
    const c = this.cross; if (!c) return;
    c.t += dt;
    if (c.t > 90) { this.endCross(false); return; }
    const p = this.game.player.position, pd = Math.hypot(p.x - this.wx, p.z - this.wz);
    if (c.phase === 0) {
      if (pd <= 12) c.tail += dt;
      if (c.tail >= 60) {
        c.phase = 1;
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5 });
        this.game.hud.toast('TAIL DONE', 'Work the 3 evidence markers');
      }
    }
    this.blowCd -= dt;
    if (pd < 3 && this.blowCd <= 0) {
      this.blowCd = 1.2;
      if (c.phase === 1) {
        let last = -1; for (let i = 0; i < 3; i++) if (c.done[i]) last = i;
        if (last >= 0) { c.done[last] = false; this.game.hud.toast('WITNESS SPOOKED', `Exhibit ${last + 1} reset - that marker only`); }
        else this.game.hud.toast('TOO CLOSE', 'The witness sidesteps - stay back');
      }
    }
    this.witRing?.setVisible(true);
    const key = `${c.phase}:${c.done[0] ? 1 : 0}${c.done[1] ? 1 : 0}${c.done[2] ? 1 : 0}`;
    if (key !== this.evidKey) {
      this.evidKey = key;
      for (let i = 0; i < 3; i++) {
        this.evid[i].setVisible(c.phase === 1);
        if (c.phase === 1) this.evid[i].setColor(c.done[i] ? 0x3cdc5a : GOLD);
      }
    }
    let doneN = 0, next = -1;
    for (let i = 0; i < 3; i++) { if (c.done[i]) doneN++; else if (next < 0) next = i; }
    if (c.phase === 1 && next >= 0 && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({ id: 'courthouse-evidence', x: EVID[next].x, y: FY + 1, z: EVID[next].z, r: 3.2, priority: 8, hold: 2, label: `Work ${EVID[next].name} - hold, ${doneN + 1}/3`, act: () => this.tagEvidence(next) });
    }
    this.setHud(c.phase === 0 ? `TAIL THE WITNESS ${Math.floor(c.tail)}/60 s - ${Math.ceil(90 - c.t)} s left` : `EVIDENCE ${doneN}/3 - ${Math.ceil(90 - c.t)} s left`);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) > 300) {
      if (this.cross) this.endCross(false);
      if (this.trial) { this.trial = null; this.panel.style.display = 'none'; }
      if (this.bail) this.endBail();
      this.menuOpen = false; this.setHud(''); this.hint.style.opacity = '0'; return;
    }
    const nearRoom = Math.hypot(p.x - CX, p.z - CZ) < 150;
    if (nearRoom) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.sealMat.emissiveIntensity = 0.7 + 0.35 * Math.sin(this.game.time * 2.5) + (this.bail?.stamp ?? 0) * 1.5;
    if (this.sealMesh) this.sealMesh.position.y = this.sealBaseY + (this.bail ? Math.max(0, this.bail.stamp) * 0.25 : 0);
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.trial) {
      this.hint.style.opacity = '0';
      this.trial.t += dt;
      if (this.game.input.pressed('KeyE')) this.answerTrial();
      else this.renderTrial();
      return;
    }
    if (this.menuOpen) {
      this.hint.style.opacity = '0';
      if (this.game.input.pressed('Digit1')) this.startTrial(0);
      else if (this.game.input.pressed('Digit2')) this.startTrial(1);
      else if (this.game.input.pressed('Digit3')) this.startTrial(2);
      else if (this.game.input.pressed('Escape')) { this.menuOpen = false; this.panel.style.display = 'none'; }
      return;
    }
    if (!this.game.player.vehicle && !this.game.dead) {
      if (!this.cross && this.open() && this.dist(CX - 6.5, CZ - 11.1) < 4) {
        (this.game as any).interact?.offer({ id: 'courthouse-cross', x: CX - 6.5, y: 1, z: CZ - 11.1, r: 3.5, priority: 6, label: `Cross-Examination - ${PAY.petty} dollars`, act: () => this.startCross() });
      }
      if (this.dist(CX + 7.5, CZ - 11.1) < 4) {
        (this.game as any).interact?.offer({ id: 'courthouse-cafe', x: CX + 7.5, y: 1, z: CZ - 11.1, r: 3.5, priority: 5, label: `Court Cafe coffee - ${PAY.petty} dollars`, act: () => this.buyCafe() });
      }
      if (!this.bail && !this.cross && this.dist(this.bailPos.x, this.bailPos.z + 1.6) < 3.5) {
        (this.game as any).interact?.offer({ id: 'courthouse-bail-decision', x: this.bailPos.x, y: 1, z: this.bailPos.z + 1.6, r: 3.5, priority: 7, label: `Bail Decision - ${PAY.petty} dollars`, act: () => this.startBailDecision() });
      } else if (this.bail?.phase === 'choose') {
        const dFront = this.dist(this.bailPos.x, this.bailPos.z + 1.6), dSide = this.dist(this.bailPos.x + 1.9, this.bailPos.z + 1.2);
        if (dFront < 3 && dFront <= dSide) (this.game as any).interact?.offer({ id: 'courthouse-post-bail', x: this.bailPos.x, y: 1, z: this.bailPos.z + 1.6, r: 3, priority: 7, label: `Post bail - clear 1 star, ${Math.ceil(this.bail.t)} s`, act: () => this.chooseBail() });
        else if (dSide < 3) (this.game as any).interact?.offer({ id: 'courthouse-take-case', x: this.bailPos.x + 1.9, y: 1, z: this.bailPos.z + 1.2, r: 3, priority: 7, label: `Take the case - 6 beats, ${PAY.job} dollars`, act: () => this.chooseCase() });
      } else if (this.bail?.phase === 'case') {
        const n = BEATS[this.bail.beats];
        if (this.dist(n.x, CZ + 1.2) < 3) (this.game as any).interact?.offer({ id: 'courthouse-bail-beat', x: n.x, y: FY + 1, z: CZ + 1.2, r: 3, priority: 8, hold: 1, label: `Work ${n.name} - hold, beat ${this.bail.beats + 1}/6`, act: () => this.workBeat() });
      }
    }
    if (this.bail) { this.stepBail(dt); if (this.room.group.visible && this.open()) this.stepWitness(dt, false); this.hint.style.opacity = '0'; return; }
    if (this.cross) {
      if (this.room.group.visible) this.stepWitness(dt, true);
      this.stepCross(dt);
      this.hint.style.opacity = '0';
      return;
    }
    if (this.room.group.visible && this.open()) this.stepWitness(dt, false);
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    const nearClerk = this.dist(this.clerkPos.x, this.clerkPos.z + 1.6) < 2.4;
    const locked = this.game.time < this.lockoutUntil;
    if (!this.open()) this.hint.textContent = 'BAYLINE COURTHOUSE — CLOSED (09:00-18:00)';
    else if (nearClerk) this.hint.textContent = locked ? `CLERK DESK — cooling off ${Math.ceil(this.lockoutUntil - this.game.time)} s` : 'E — Choose a case to present';
    else this.hint.textContent = '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (nearClerk && this.open() && !locked && this.game.input.pressed('KeyE')) { this.menuOpen = true; this.showMenu(); }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cross = null; this.trial = null; this.menuOpen = false; this.bail = null; this.setHud('');
    for (const h of this.evid) h.remove();
    this.witRing?.remove(); this.witRing = null;
    this.bailRing?.remove(); this.bailRing = null;
    this.beatRing?.remove(); this.beatRing = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.sealMesh?.geometry.dispose(); this.lampMesh?.geometry.dispose();
    this.sealMesh = null; this.lampMesh = null;
    this.sealMat.dispose();
    if (this.frontGeo) { this.frontGeo.dispose(); this.frontGeo = null; }
    this.signMat.dispose();
    this.game.gfx.scene.remove(this.root);
    this.hud?.remove(); this.hint.remove(); this.panel.remove();
    delete (this.game as any).courthouse;
  }
}

function mergeGeo(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  const c = new THREE.Color(0xffffff);
  for (const g of parts) {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.r, c.g, c.b); }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}
