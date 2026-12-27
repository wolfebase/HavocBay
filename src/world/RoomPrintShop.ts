/** Printworks (S3738): stone front, gold PRINT sign, letterpress and 6 type cases. Roller Chain: pay PAY.petty, hold 1 s to ink cases only in roller order; a skipped case costs 10 s and breaks the chain; 6 sheets pay PAY.job. Proof and poster offers kept. Open 08:00-19:00. */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = -116, CZ = -226;
const W = 22, D = 13, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const PAPER = 0xf2ead8, PAPER2 = 0xe2d6b8, WOOD = 0x8a6238, WOOD_D = 0x6b4a28, INK = 0x23262e;
const BRASS = 0xc9a24a, IRON = 0x3c4148, CREAM = 0xf6f0e0, RED = 0xb93a2e, TEAL = 0x2a7a72;
const GREEN = 0x4a9a52, AMBER = 0xd99a2b, BLUE = 0x3a6db0, PINK = 0xd86a9a, WHITE = 0xf6f8f6;
const LETTER_COL = [RED, BLUE, TEAL, AMBER, PINK, GREEN, WOOD_D, INK];
const PROOF_TIME = 90, PROOF_HITS = 3;
const PULL_S = 3, REST_S = 4, CYCLE_S = PULL_S + REST_S;
const CHAIN_N = 6, CHAIN_S = 120, STONE = 0x8d8578, STONE_D = 0x6f6759, GOLD = 0xd99a2b;

interface Person { model: CharacterModel; phase: number; kind: 'printer' | 'queue' | 'browse' | 'proof'; }

export class RoomPrintShop implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private root!: THREE.Group;
  private ring!: InstHandle;
  private ringState = -1;
  private car: ReturnType<Game['spawnVehicle']> | null = null;
  private roller: THREE.Group | null = null;
  private rollerZ = -231;
  private patrolDir = 1;
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffc36a, emissiveIntensity: 1.4, roughness: 0.4 });
  private caseInst: THREE.InstancedMesh | null = null;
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
  private customers: CharacterModel[] = [];
  private typePos = { x: CX - 9.4, z: CZ };
  private pressPos = { x: CX - 8.2, z: CZ - 1.6 };
  private counterPos = { x: CX, z: CZ + 4.6 };
  private mode: 'none' | 'chain' | 'proof' = 'none';
  private mLeft = 0;
  private chainNext = 0;
  private chainSheets = 0;
  private chainLeft = 0;
  private sweep = 0;
  private sweepDir = 1;
  private hits = 0;
  private startX = 0;
  private startZ = 0;
  private posterReady = 0;
  private pressT = 0; // seconds into the pull/rest cycle
  private prevPhase: 'pull' | 'rest' = 'pull';
  private proofs = 0;
  private proofFlash = 0;
  private lever: THREE.Mesh | null = null;
  private proofSheet: THREE.Mesh | null = null;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).printshop = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(36,24,10,.93);border:1px solid #d99a2b;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,154,43,.35)';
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

  busy() { return this.mode !== 'none'; }

  debug() {
    return {
      active: this.mode !== 'none' || this.open(), visible: this.visible, x: CX, z: CZ, printers: 2,
      chaining: this.mode === 'chain', proving: this.mode === 'proof', mode: this.mode,
      press: this.pressPhase(), proofs: this.proofs,
      customers: this.customers.length, hits: this.hits,
      chainNext: this.chainNext, sheets: this.chainSheets, chainLeft: Math.ceil(this.chainLeft),
      rollerZ: +this.rollerZ.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private caseZ(i: number) { return this.Z(-5 + i * 2); }
  private caseX() { return this.X(-HW + 0.9); }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pressPhase(): 'pull' | 'rest' { return this.pressT < PULL_S ? 'pull' : 'rest'; }
  private pressLeft(): number { return this.pressPhase() === 'pull' ? PULL_S - this.pressT : CYCLE_S - this.pressT; }
  private stepPress(dt: number) {
    const before = this.pressPhase();
    this.pressT += dt;
    if (this.pressT >= CYCLE_S) this.pressT -= CYCLE_S;
    if (this.pressPhase() !== before && this.pressPhase() === 'rest') {
      this.proofFlash = 1.2;
      if (this.mode === 'chain') this.proofs++;
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.35, position: new THREE.Vector3(this.pressPos.x, 1.5, this.pressPos.z) }); } catch { /* optional */ }
    }
    this.prevPhase = this.pressPhase();
    if (this.proofFlash > 0) this.proofFlash -= dt;
    const pull = this.pressPhase() === 'pull';
    const ang = pull ? -0.55 + Math.min(1, this.pressT / 2) * 1.05 : 0.5 - Math.min(1, (this.pressT - PULL_S) / 1.2) * 1.05;
    if (this.lever) this.lever.rotation.x = ang;
    if (this.proofSheet) this.proofSheet.visible = this.proofFlash > 0;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'printshop-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Printworks', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? PAPER : PAPER2, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WOOD);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WOOD); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.3), FY, this.Z(-HD), 4.6, H, 0.15, WOOD);
      r.solid(this.X(s * 6.3), FY, this.Z(-HD), 2.3, H / 2, 0.08);
      k.box(this.X(s * 6.3), FY + 1.05, this.Z(-HD), 2.8, 0.05, 0.05, BRASS, 0, 1.2);
      pane(r.ext, this.X(s * 6.3), FY + 1.1, this.Z(-HD), 2.8, 1.4, 0.03, 'printshop-glass');
      r.window(this.X(s * 6.3), FY + 1.8, this.Z(-HD), 0, -1, 1.4);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, WOOD);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.4);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.8, 'printshop-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.8, 0xffd9a0, 'printshop-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4efe2, true);
    for (const u of [-6, -1.5, 3, 6.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-8.2, -3.2], [-3, -1], [0, 2.5], [5, -2.5], [8, 2]]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, 0x2a1c08, 3.6);
    this.buildPress(r);
    this.buildTypeCases(r);
    this.buildInkBenches(r);
    this.buildProofTable(r);
    this.buildPosterWall(r);
    this.buildCounter(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xd99a2b);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: CX, y: FY, z: this.Z(-4.2), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Printworks@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0x8a6238, false, 1);
    ex.flush(r.ext, 'printshop-shell', sharedDressMaterial(), 420, true);
    this.buildFront(r);
    this.buildRoller(r);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: this.Z(-HD) - 1.2, scale: 3, color: GOLD, owner: root });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 8, 0.9, -238.5), 0, 0x2a7a72);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    const signTex = canvasTex(680, 80, (g) => {
      g.fillStyle = '#1c1306'; g.fillRect(0, 0, 680, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd97a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('THE PRINTWORKS', 340, 42);
      g.fillStyle = '#d99a2b'; g.fillRect(40, 14, 90, 10); g.fillRect(550, 14, 90, 10);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10.5, 1.24), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'printshop-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildFront(r: Room) {
    const stone = mats.std({ color: STONE, roughness: 0.9 });
    const stoneD = mats.std({ color: STONE_D, roughness: 0.9 });
    const green = mats.std({ color: 0x2a7a72, roughness: 0.7 });
    const gold = mats.std({ color: GOLD, roughness: 0.35, metalness: 0.6 });
    const mk = (w: number, h: number, d: number, x: number, y: number, z: number, m: THREE.Material) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
      mesh.position.set(x, y, z); mesh.castShadow = false; mesh.name = 'printshop-front'; r.ext.add(mesh); return mesh;
    };
    const fz = this.Z(-HD) - 0.1;
    mk(10.5, 3.2, 0.16, CX, FY + 1.6, fz, stone);
    mk(10.5, 0.32, 0.2, CX, FY + 3.28, fz, gold);
    mk(10.5, 0.18, 0.2, CX, FY + 0.45, fz, green);
    for (const u of [-5, -2.6, 2.6, 5]) mk(0.4, 3.2, 0.22, this.X(u), FY + 1.6, fz, stoneD);
    mk(1.4, 0.12, 0.12, this.X(-6.3), FY + 2.85, fz, green);
    mk(1.4, 0.12, 0.12, this.X(6.3), FY + 2.85, fz, green);
    props.add(r.ext, 'neon', { x: CX, y: FY + 2.55, z: fz - 0.18, rotY: Math.PI, text: 'PRINT', color: GOLD });
    props.add(r.ext, 'lamp', { x: this.X(-6.5), z: this.Z(-HD) - 2.4, color: GOLD });
    props.add(r.ext, 'floodlight', { x: this.X(6.5), z: this.Z(-HD) - 2.4, rotY: Math.PI, color: GOLD });
    props.add(r.ext, 'desk', { x: this.X(-4.6), z: this.Z(-HD) - 2.2, rotY: 0.3, text: 'POSTERS', color: 0x2a7a72 });
    props.add(r.ext, 'stall', { x: this.X(4.6), z: this.Z(-HD) - 2.2, rotY: -0.2, text: 'INK & PAPER', color: 0x2a7a72 });
    props.add(r.ext, 'cones', { x: this.X(-8), z: this.Z(-HD) - 3.2, color: GOLD });
  }

  private buildRoller(r: Room) {
    const g = new THREE.Group(); g.name = 'printshop-roller';
    const ink = mats.std({ color: INK, roughness: 0.35, metalness: 0.3 });
    const brass = mats.std({ color: BRASS, roughness: 0.35, metalness: 0.7 });
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 1.5, 12), ink);
    drum.rotation.x = Math.PI / 2; drum.castShadow = false; drum.name = 'printshop-roller-drum'; g.add(drum);
    for (const dz of [-0.65, 0.65]) {
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 0.08), brass);
      arm.position.set(-0.35, 0.3, dz); arm.castShadow = false; g.add(arm);
    }
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 1.4), brass);
    bar.position.set(-0.35, 0.55, 0); bar.castShadow = false; g.add(bar);
    g.position.set(this.caseX(), FY + 1.5, this.rollerZ);
    r.group.add(g); this.roller = g;
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.34), this.lampMat);
    lamp.position.set(this.X(-2.2), FY + 1.05, this.Z(-5.5)); lamp.castShadow = false; lamp.name = 'printshop-bench-lamp';
    r.group.add(lamp);
  }

  private buildPress(r: Room) {
    const k = r.kit, px = this.X(-8.2), pz = this.Z(-4.4);
    k.box(px, FY, pz, 3.0, 0.9, 1.6, IRON);
    k.box(px, FY + 0.9, pz, 3.2, 0.12, 1.8, 0x565d66);
    k.box(px, FY + 1.02, pz, 1.2, 0.5, 1.0, WOOD);
    for (const dx of [-1.35, 1.35]) k.box(px + dx, FY, pz, 0.18, 2.9, 0.18, IRON);
    k.box(px, FY + 2.9, pz, 3.0, 0.14, 0.14, IRON);
    k.prism(px - 1.7, FY, pz - 0.4, 0.55, 2.6, BRASS, 10, 0.6);
    k.box(px - 1.7, FY + 2.2, pz - 0.4, 0.1, 0.5, 0.1, IRON);
    k.box(px + 0.9, FY + 1.55, pz, 1.1, 0.1, 1.1, 0x565d66);
    k.prism(px + 1.1, FY + 1.05, pz + 0.55, 0.14, 0.55, INK, 8);
    k.prism(px - 1.1, FY + 1.05, pz + 0.55, 0.14, 0.55, INK, 8);
    k.box(px + 0.9, FY + 1.6, pz - 0.55, 0.8, 0.08, 0.5, PAPER, 0, 0.8);
    for (let i = 0; i < 3; i++) k.box(px - 0.9 + i * 0.3, FY + 1.04, pz - 0.5, 0.22, 0.06, 0.5, LETTER_COL[i], 0, 0.6);
    const leverGeo = new THREE.BoxGeometry(0.12, 1.15, 0.12); leverGeo.translate(0, -0.57, 0);
    this.lever = new THREE.Mesh(leverGeo, mats.std({ color: BRASS, roughness: 0.35, metalness: 0.7 }));
    this.lever.position.set(px + 1.45, FY + 2.9, pz + 0.45); this.lever.rotation.x = 0.5; this.lever.name = 'printshop-lever';
    r.group.add(this.lever);
    this.proofSheet = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.03, 0.5), mats.std({ color: PAPER, roughness: 0.9 }));
    this.proofSheet.position.set(px + 0.9, FY + 1.68, pz - 0.55); this.proofSheet.visible = false; this.proofSheet.name = 'printshop-proof';
    r.group.add(this.proofSheet);
    r.solid(px, FY, pz, 1.55, 0.95, 0.85);
    r.look(this.pressPos.x, FY, this.pressPos.z, Math.PI);
  }

  private buildTypeCases(r: Room) {
    const k = r.kit;
    const geo = new THREE.BoxGeometry(0.5, 1.15, 1.6);
    const mat = mats.std({ roughness: 0.6, metalness: 0.05, emissive: 0xffd9a0, emissiveIntensity: 0.05 });
    const inst = new THREE.InstancedMesh(geo, mat, 6);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-5 + i * 2);
      dummy.position.set(this.X(-HW + 0.45), FY + 1.15, z);
      dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix); inst.setColorAt(i, col.setHex(i % 2 ? WOOD : WOOD_D));
      r.solid(this.X(-HW + 0.35), FY, z, 0.3, 1.15, 0.85);
      r.look(this.X(-HW + 1.4), FY, z, Math.PI / 2);
    }
    inst.name = 'printshop-typecases'; this.caseInst = inst; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
    const bGeo = new THREE.BoxGeometry(0.14, 0.34, 0.28);
    const blocks = new THREE.InstancedMesh(bGeo, mats.std({ roughness: 0.55 }), 48);
    let b = 0;
    for (let s = 0; s < 6; s++) for (let row = 0; row < 2; row++) for (let c = 0; c < 4; c++) {
      dummy.position.set(this.X(-HW + 0.72), FY + 0.45 + row * 0.55, this.Z(-5 + s * 2 - 0.6 + c * 0.4));
      dummy.updateMatrix(); blocks.setMatrixAt(b, dummy.matrix); blocks.setColorAt(b, col.setHex(LETTER_COL[(s * 4 + row * 4 + c) % 8])); b++;
    }
    blocks.name = 'printshop-blocks'; blocks.instanceMatrix.needsUpdate = true;
    if (blocks.instanceColor) blocks.instanceColor.needsUpdate = true;
    r.group.add(blocks);
  }

  private buildInkBenches(r: Room) {
    const k = r.kit;
    for (const bx of [-2.2, 1.6]) {
      const x = this.X(bx), z = this.Z(-5.5);
      k.box(x, FY, z, 2.2, 0.08, 1.0, WOOD);
      for (const dx of [-1, 1]) for (const dz of [-0.4, 0.4]) k.box(x + dx, FY, z + dz, 0.09, 0.8, 0.09, WOOD_D);
      k.box(x, FY + 0.82, z, 2.2, 0.05, 1.0, WOOD_D);
      for (let i = 0; i < 4; i++) k.lump(x - 0.8 + i * 0.5, FY + 0.9, z, 0.14, 0.12, 0.14, [INK, INK, BLUE, RED][i], 0, 0.3);
      k.box(x + 0.7, FY + 0.9, z - 0.2, 0.5, 0.06, 0.3, PAPER, 0, 0.6);
      r.solid(x, FY, z, 1.1, 0.45, 0.5);
      r.look(x, FY, z + 1.1, Math.PI);
    }
  }

  private buildProofTable(r: Room) {
    const k = r.kit, x = CX, z = this.Z(-1.2);
    k.box(x, FY, z, 3.4, 0.08, 1.4, WOOD);
    for (const dx of [-1.55, 1.55]) for (const dz of [-0.6, 0.6]) k.box(x + dx, FY, z + dz, 0.09, 0.8, 0.09, WOOD_D);
    k.box(x, FY + 0.82, z, 3.4, 0.05, 1.4, WOOD_D);
    for (let i = 0; i < 5; i++) k.box(x - 1.3 + i * 0.55, FY + 0.9, z - 0.2, 0.45, 0.04, 0.65, PAPER, 0, 0.9);
    k.lump(x + 1.2, FY + 0.9, z + 0.25, 0.12, 0.1, 0.12, AMBER, 0, 0.5);
    k.box(x - 1.2, FY + 0.9, z + 0.3, 0.4, 0.12, 0.3, TEAL, 0, 0.5);
    r.solid(x, FY, z, 1.7, 0.45, 0.7);
    r.look(x, FY, z + 1.3, Math.PI);
  }

  private buildPosterWall(r: Room) {
    const k = r.kit;
    const cols = [RED, TEAL, AMBER, BLUE, PINK, GREEN, WOOD_D, INK];
    for (let i = 0; i < 8; i++) {
      const z = this.Z(-5 + i * 1.45);
      k.box(this.X(HW - 0.1), FY + 1.6, z, 0.06, 1.7, 1.15, cols[i], 0, 0.7);
      k.box(this.X(HW - 0.16), FY + 1.6, z, 0.03, 1.45, 0.95, PAPER, 0, 0.4);
      k.box(this.X(HW - 0.2), FY + 1.85, z, 0.02, 0.35, 0.7, cols[i], 0, 0.5);
    }
    k.box(this.X(HW - 0.1), FY + 3.1, this.Z(0.5), 0.06, 0.4, 10.5, WOOD_D);
    r.look(this.X(HW - 1.4), FY, this.Z(0.5), -Math.PI / 2);
  }

  private buildCounter(r: Room) {
    const k = r.kit, cx = CX, cz = this.Z(4.6);
    k.box(cx, FY, cz, 9.6, 0.08, 1.1, WOOD);
    for (const dx of [-4.6, 4.6]) for (const dz of [-0.45, 0.45]) k.box(cx + dx, FY, cz + dz, 0.1, 0.85, 0.1, WOOD_D);
    k.box(cx, FY + 0.88, cz, 9.6, 0.55, 1.1, WOOD_D);
    k.box(cx, FY + 1.43, cz, 9.6, 0.06, 1.15, PAPER);
    r.solid(cx, FY, cz, 4.8, 0.75, 0.55);
    for (let i = 0; i < 4; i++) {
      k.box(cx - 3.6 + i * 2.4, FY + 1.5, cz - 0.25, 0.55, 0.35, 0.04, [RED, TEAL, AMBER, BLUE][i], 0, 0.7);
      k.box(cx - 3.6 + i * 2.4, FY + 1.5, cz - 0.32, 0.45, 0.25, 0.03, PAPER, 0, 0.4);
    }
    r.look(cx, FY, cz - 1.4, 0);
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
    this.person(MODELS.man, false, this.X(-7.6), this.Z(-3.4), Math.PI / 2, 'printer');
    this.person(MODELS.woman, true, this.X(-9.6), this.Z(-1.2), Math.PI / 2, 'printer');
    this.person(MODELS.man, false, this.X(-1.8), this.Z(3.2), 0, 'queue');
    this.person(MODELS.woman, true, this.X(1.4), this.Z(3.0), 0, 'queue');
    this.person(MODELS.man, false, this.X(-6.9), this.Z(-2.4), Math.PI / 2, 'browse');
    this.person(MODELS.woman, true, this.X(6.9), this.Z(0.5), -Math.PI / 2, 'browse');
    this.person(MODELS.man, false, CX, this.Z(-0.1), Math.PI, 'proof');
    this.person(MODELS.woman, true, this.X(3.4), this.Z(1.6), Math.PI, 'proof');
    this.customers = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'printer') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.9 + p.phase) * 0.35;
      else if (p.kind === 'browse') o.rotation.y = (p.phase > 3 ? -Math.PI / 2 : Math.PI / 2) + Math.sin(t * 0.5 + p.phase) * 0.15;
      else if (p.kind === 'proof') o.rotation.y = Math.PI + Math.sin(t * 0.6 + p.phase) * 0.2;
      else o.rotation.y = Math.sin(t * 0.45 + p.phase) * 0.25;
    }
  }

  private show(title: string, mark: boolean) {
    this.pTitle.textContent = title; this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
  }

  private paintCase(i: number, inked: boolean) {
    if (!this.caseInst) return;
    const col = new THREE.Color();
    this.caseInst.setColorAt(i, col.setHex(inked ? GOLD : (i % 2 ? WOOD : WOOD_D)));
    if (this.caseInst.instanceColor) this.caseInst.instanceColor.needsUpdate = true;
  }

  private resetCases() { for (let i = 0; i < CHAIN_N; i++) this.paintCase(i, false); }

  private startChain() {
    if (!charge(this.game, PAY.petty, 'printworks roller chain')) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A roller chain costs ${PAY.petty} dollars` });
      return;
    }
    this.mode = 'chain'; this.chainNext = 0; this.chainSheets = 0; this.chainLeft = CHAIN_S;
    this.startX = this.typePos.x; this.startZ = this.typePos.z;
    this.resetCases();
    this.show('ROLLER CHAIN - INK IN ROLLER ORDER', true);
    this.pBody.textContent = 'Hold at case 1 - the roller feeds the next sheet';
  }

  private inkCase(i: number) {
    if (this.mode !== 'chain') return;
    if (i !== this.chainNext) {
      this.chainLeft = Math.max(0, this.chainLeft - 10);
      this.chainNext = 0; this.chainSheets = 0; this.resetCases();
      this.game.shake += 0.01;
      this.game.bus.emit('toast', { big: 'CHAIN BROKEN', small: 'Skipped roller - 10 seconds lost, back to case 1' });
      return;
    }
    this.paintCase(i, true);
    this.chainNext++; this.chainSheets++;
    if (this.chainSheets >= CHAIN_N) { this.endMode(true); return; }
    this.game.bus.emit('toast', { big: `SHEET ${this.chainSheets}/${CHAIN_N}`, small: `Case ${i + 1} inked - the roller pulls case ${this.chainNext + 1} into place` });
  }

  private updateChain(dt: number) {
    this.chainLeft -= dt;
    if (this.chainLeft <= 0) { this.endMode(false); return; }
    const body = `CASE ${this.chainNext + 1}/${CHAIN_N} - hold at the glowing case - sheets ${this.chainSheets} - ${Math.max(0, Math.ceil(this.chainLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.chainSheets / CHAIN_N * 100).toFixed(1)}%`;
    this.pMark.style.display = 'none';
  }

  private endMode(pay: boolean) {
    if (this.mode === 'chain' && pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'printworks roller chain' });
      this.game.bus.emit('toast', { big: 'ROLLER CHAIN COMPLETE', small: `6 sheets in order - +${PAY.job} dollars` });
    } else if (this.mode === 'proof' && pay) {
      const gain = 100 + Math.round(Math.random() * 100);
      this.game.bus.emit('cash', { amount: gain, reason: 'printworks proof run' });
      this.game.bus.emit('toast', { big: 'CLEAN PROOF PULLED', small: `Three hits in the green - +${gain} dollars` });
    } else if (this.mode !== 'none') {
      this.game.bus.emit('toast', { big: 'RUN ENDED', small: 'The press waits for a steadier hand' });
    }
    this.mode = 'none'; this.lastBody = ''; this.panel.style.display = 'none';
  }

  private hitProof() {
    if (this.mode !== 'proof') return;
    const inGreen = this.sweep >= 0.42 && this.sweep <= 0.58;
    if (inGreen && this.dist(this.pressPos.x, this.pressPos.z) < 3) {
      this.hits++;
      if (this.hits >= PROOF_HITS) { this.endMode(true); return; }
      this.game.bus.emit('toast', { big: 'PROOF HIT', small: `${this.hits}/${PROOF_HITS} clean sheets - keep the needle in the green` });
    } else if (this.dist(this.pressPos.x, this.pressPos.z) < 3) {
      this.game.shake += 0.01;
      this.game.bus.emit('toast', { big: 'SMUDGED SHEET', small: 'That pull landed outside the green zone' });
    }
  }

  private updateProof(dt: number) {
    this.mLeft -= dt;
    this.sweep += this.sweepDir * dt * 0.55;
    if (this.sweep > 1) { this.sweep = 2 - this.sweep; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = -this.sweep; this.sweepDir = 1; }
    const body = `PROOF RUN - hits ${this.hits}/${PROOF_HITS} - press E when the marker is in the green - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.hits / PROOF_HITS * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(this.sweep * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false);
  }

  private buyPoster() {
    if (this.game.time < this.posterReady) return;
    if (this.game.player.cash < 6) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A poster costs 6 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -6, reason: 'printworks poster' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.posterReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'FRESH POSTER', small: '+10 HP - ink still wet, streets never looked better' });
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > 300) return;
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd97a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.lampMat.emissiveIntensity = 1.2 + 0.5 * Math.sin(this.game.time * 2.1);
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.open()) this.stepPress(dt);
    // Roller: case to case during a run, slow patrol at rest.
    let targetZ = this.caseZ(0);
    if (this.mode === 'chain') targetZ = this.caseZ(Math.min(this.chainNext, CHAIN_N - 1));
    else { targetZ = this.patrolDir > 0 ? this.caseZ(CHAIN_N - 1) : this.caseZ(0); }
    const dz = targetZ - this.rollerZ;
    const step = (this.mode === 'chain' ? 3.2 : 1.1) * dt;
    if (Math.abs(dz) <= step) {
      if (this.mode !== 'chain' && Math.abs(dz) < 0.05) this.patrolDir *= -1;
      this.rollerZ = targetZ;
    } else {
      this.rollerZ += Math.sign(dz) * step;
    }
    if (this.roller) this.roller.position.z = this.rollerZ;
    const ringKey = this.mode === 'chain' ? this.chainNext + 1 : 0;
    if (ringKey !== this.ringState) {
      this.ringState = ringKey;
      if (this.mode === 'chain') this.ring.set(this.caseX(), 0.06, this.caseZ(this.chainNext), 2.5);
      else this.ring.set(CX, 0.06, this.Z(-HD) - 1.2, 3);
      this.ring.setColor(this.mode === 'chain' ? 0x4a9a52 : GOLD);
    }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 16) { this.endMode(false); return; }
      if (this.mode === 'chain') {
        this.updateChain(dt);
        if (this.mode === 'chain' && !this.game.player.vehicle && !this.game.dead) {
          const interact = (this.game as any).interact;
          if (interact?.offer) for (let i = 0; i < CHAIN_N; i++) {
            if (this.dist(this.caseX(), this.caseZ(i)) < 2.2) {
              interact.offer({
                id: `printshop-ink-${i}`, x: this.caseX(), y: 1, z: this.caseZ(i), r: 2.2, priority: 4, hold: 1,
                label: i === this.chainNext ? `Ink case ${i + 1}/${CHAIN_N} - hold to work` : `Case ${i + 1} - wrong roller - hold to skip it (-10 s)`,
                act: () => this.inkCase(i),
              });
            }
          }
        }
      } else {
        this.updateProof(dt);
        if (this.mode === 'proof' && !this.game.player.vehicle && !this.game.dead && this.dist(this.pressPos.x, this.pressPos.z) < 3.2) {
          (this.game as any).interact?.offer({
            id: 'printshop-proof-hit', x: this.pressPos.x, y: 1, z: this.pressPos.z, r: 3.2, priority: 4,
            label: `Pull proof ${this.hits + 1}/${PROOF_HITS} - hit the green`,
            act: () => this.hitProof(),
          });
        }
      }
      return;
    }
    if (this.game.player.vehicle || this.game.dead) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE PRINTWORKS - CLOSED (08:00-19:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    this.hint.style.opacity = '0';
    const interact = (this.game as any).interact;
    if (!interact?.offer) return;
    if (this.dist(this.typePos.x, this.typePos.z) < 3.2) {
      interact.offer({
        id: 'printshop-chain', x: this.typePos.x, y: 1, z: this.typePos.z, r: 3.2, priority: 4,
        label: `Roller chain - ${PAY.petty} dollars, ink 6 cases in order, ${CHAIN_S} s, +${PAY.job} dollars`,
        act: () => this.startChain(),
      });
    } else if (this.dist(this.pressPos.x, this.pressPos.z) < 3.2) {
      interact.offer({
        id: 'printshop-proof', x: this.pressPos.x, y: 1, z: this.pressPos.z, r: 3.2, priority: 3,
        label: this.game.player.cash < 10 ? 'Proof run needs 10 dollars' : 'Proof run - 10 dollars, 3 green hits',
        act: () => {
          if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A proof run costs 10 dollars' }); return; }
          this.game.bus.emit('cash', { amount: -10, reason: 'printworks proof run' });
          this.mode = 'proof'; this.mLeft = PROOF_TIME; this.hits = 0; this.sweep = 0; this.sweepDir = 1;
          this.startX = this.pressPos.x; this.startZ = this.pressPos.z;
          this.show('PROOF RUN', true); this.pBody.textContent = 'Hit the green zone 3 times';
        },
      });
    } else if (this.dist(this.counterPos.x, this.counterPos.z) < 2.8 && this.game.time >= this.posterReady) {
      interact.offer({
        id: 'printshop-poster', x: this.counterPos.x, y: 1, z: this.counterPos.z, r: 2.8, priority: 3,
        label: 'Poster - 6 dollars, +10 HP', act: () => this.buyPoster(),
      });
    }
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.mode = 'none'; this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { this.ring?.remove(); } catch { /* already gone */ }
    this.lampMat.dispose();
    try { this.signMat.dispose(); } catch { /* shared */ }
    try { dropInteriors((r) => r.id === 'printworks'); } catch { /* no registry */ }
    if (this.room) for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* gone */ } }
    if (this.root) this.game.gfx.scene.remove(this.root);
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).printshop;
  }
}
