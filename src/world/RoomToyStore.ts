/**
 * S196 — The Toy Vault: a 24 x 14 m walk-in toy store at block centre (212, 304),
 * north door at (212, 296) facing -z. Built on the Room / INTERIORS pattern (id
 * 'toystore'), so InteriorLife opens the door and portal-culls it. Inside: a
 * 10 x 4 m model railway on a raised table with a control panel, 12 instanced
 * toy shelves, a claw machine, a wooden play village, a ball pit and a
 * gift-wrapping desk; 1 shopkeeper, 8 kids and 4 parents.
 * Real play: E at the layout panel for a 5 dollar 3-minute run - A/D picks a
 * train, hold E to throttle it, keep all 3 trains on the loop without crashes
 * (a crash resets that train) for 100-250 dollars. E at the claw for 10
 * dollars and 3 throws - a timing stop in the green zone wins a plush, traded
 * at the desk for 25 dollars. E at the gift desk for a 5 dollar wrapped gift
 * restoring 10 HP (30 s cooldown). Open 09:00-20:00. debug() for on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 212, CZ = 304;
const W = 24, D = 14, FY = 0.18, H = 4.2, HW = W / 2, HD = D / 2;
const WOOD = 0x9a6b3a, WOOD2 = 0x6e4c28, CREAM = 0xf2ead8, DARK = 0x23242a;
const RED = 0xc0283a, GOLD = 0xd9a83a, TEAL = 0x1f7a8a, GREEN = 0x2f8a4a, PURPLE = 0x6a2f8a, STEEL = 0x8a9096;
const TABLE = { x: CX - 3, z: CZ - 1, rx: 4.4, rz: 1.55, top: FY + 1.05 };
const PANEL = { x: CX - 3, z: CZ + 1.9 };
const CLAW = { x: CX + 8.5, z: CZ - 4.2 };
const DESK = { x: CX + 3.5, z: CZ + 5.0 };
const RUN_COST = 5, CLAW_COST = 10, GIFT_COST = 5, GIFT_HEAL = 10, PLUSH_PAYS = 25;
const RUN_TIME = 90, CLAW_GREEN0 = 0.42, CLAW_GREEN1 = 0.58;
const TOY_COLS = [0xc0283a, 0x1f7a8a, 0xd9a83a, 0x2f8a4a, 0x6a2f8a, 0xe87a2e, 0x3a6ad9, 0xf0f0f0];
const TRAIN_COLS = [0xc0283a, 0x1f7a8a, 0xd9a83a];

interface Person { model: CharacterModel; phase: number; kind: 'keeper' | 'kid' | 'parent'; home: THREE.Vector3; }
interface Train { phase: number; speed: number; laps: number; }

export class RoomToyStore implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panelEl: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private kids: CharacterModel[] = [];
  private shelfMesh!: THREE.InstancedMesh;
  private trainMesh!: THREE.InstancedMesh;
  private plushMesh!: THREE.InstancedMesh;
  private claw!: THREE.Group;
  private clawPlush!: THREE.Mesh;
  private trains: Train[] = [];
  private phase: 'idle' | 'run' | 'claw' | 'throw' = 'idle';
  private selTrain = 0;
  private crashes = 0;
  private timeLeft = 0;
  private clawMarker = 0;
  private clawDir = 1;
  private throwsLeft = 0;
  private throwT = 0;
  private plushWon = false;
  private giftCd = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).toystore = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panelEl = document.createElement('div');
    this.panelEl.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(18,10,8,.92);border:1px solid #d9a83a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,168,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1a12;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
    bar.append(this.pFill);
    this.panelEl.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panelEl);
    for (let i = 0; i < 3; i++) this.trains.push({ phase: i * 2.094, speed: 0, laps: 0 });
    this.build();
    this.buildPeople();
    this.updateShelves();
    this.updateTrains();
    this.updatePlushies();
  }

  debug() {
    const laps = this.trains.reduce((s, t) => s + t.laps, 0);
    return { active: this.open(), visible: this.visible, kids: this.kids.length,
      running: this.phase === 'run', phase: this.phase, selTrain: this.selTrain,
      laps, crashes: this.crashes, throwsLeft: this.throwsLeft, plushWon: this.plushWon,
      timeLeft: +this.timeLeft.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'toystore-root'; this.game.gfx.scene.add(root);
    const r = new Room('toystore', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++) {
      const u = -HW + 0.5 + i, v = -HD + 0.5 + j;
      k.box(this.X(u), FY, this.Z(v), 1.0, 0.02, 1.0, (i + j) % 2 ? 0x3f5a78 : 0x35506e, 0, 0.25);
    }
    // walls: north wall with a door gap at CX
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x5a4630); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.55), FY, this.Z(-HD), 10.9, H, 0.15, 0x6b5335);
    k.box(this.X(6.55), FY, this.Z(-HD), 10.9, H, 0.15, 0x6b5335);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x6b5335);
    r.solid(this.X(-6.55), FY, this.Z(-HD), 5.45, H / 2, 0.08);
    r.solid(this.X(6.55), FY, this.Z(-HD), 5.45, H / 2, 0.08);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(CX, FY + 2.8, this.Z(-HD), 2.2, H - 2.8, 0.15, 0x6b5335);
    r.solid(CX, FY + 2.8, this.Z(-HD), 1.1, (H - 2.8) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xfff6e0, true);
    for (const u of [-8, -3, 3, 8]) r.panel(this.X(u), FY + H, CZ - 2, 1.4, 0.7, 4.2);
    for (const u of [-8, 3, 9]) r.pendant(this.X(u), FY + H, CZ + 3, 0.55, 0x8a5a28, 3.2);
    // railway table: top, legs, oval rails, tiny houses and trees
    k.box(TABLE.x, TABLE.top, TABLE.z, 10, 0.12, 4, WOOD);
    for (const dx of [-4.6, 4.6]) for (const dz of [-1.6, 1.6]) k.box(TABLE.x + dx, FY, TABLE.z + dz, 0.3, TABLE.top - FY, 0.3, WOOD2);
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2, b = ((i + 1) / 28) * Math.PI * 2;
      const x0 = TABLE.x + Math.cos(a) * TABLE.rx, z0 = TABLE.z + Math.sin(a) * TABLE.rz;
      const x1 = TABLE.x + Math.cos(b) * TABLE.rx, z1 = TABLE.z + Math.sin(b) * TABLE.rz;
      k.box((x0 + x1) / 2, TABLE.top + 0.06, (z0 + z1) / 2, Math.hypot(x1 - x0, z1 - z0) + 0.08, 0.04, 0.09, STEEL, Math.atan2(z1 - z0, x1 - x0) - Math.PI / 2);
    }
    for (let i = 0; i < 4; i++) {
      const hx = TABLE.x - 3.2 + i * 2.1, hz = TABLE.z + (i % 2 ? 0.9 : -0.9);
      k.box(hx, TABLE.top + 0.12, hz, 0.9, 0.5, 0.7, TOY_COLS[i * 2]);
      k.prism(hx, TABLE.top + 0.62, hz, 0.7, 0.35, RED, 4);
    }
    for (let i = 0; i < 6; i++) k.lump(TABLE.x - 4 + i * 1.6, TABLE.top + 0.2, TABLE.z + (i % 2 ? 1.15 : -1.15), 0.22, 0.3, 0.22, GREEN, 0, 0.3);
    // control panel in front of the table
    k.box(PANEL.x, FY, PANEL.z, 2.4, 0.95, 0.7, DARK);
    k.box(PANEL.x, FY + 0.95, PANEL.z, 2.6, 0.08, 0.8, GOLD, 0, 0.8);
    for (let i = 0; i < 4; i++) k.lump(PANEL.x - 0.9 + i * 0.6, FY + 1.02, PANEL.z, 0.09, 0.06, 0.09, TOY_COLS[i], 0, 1.4);
    r.solid(PANEL.x, FY, PANEL.z, 1.2, 0.48, 0.35);
    r.look(PANEL.x, FY, PANEL.z + 1.2, Math.PI);
    // shelves along both side walls (instanced frames + kit toys)
    const frame = new THREE.BoxGeometry(1.6, 2.2, 0.45);
    this.shelfMesh = new THREE.InstancedMesh(frame, mats.std({ color: WOOD, roughness: 0.7 }), 12);
    this.shelfMesh.name = 'toystore-shelves';
    r.group.add(this.shelfMesh);
    for (let i = 0; i < 6; i++) {
      for (const s of [-1, 1]) {
        const x = this.X(s * (HW - 0.35)), z = CZ - 5 + i * 2.1;
        for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++)
          k.box(x, FY + 0.55 + row * 0.62, z - 0.5 + col * 0.5, 0.34, 0.36, 0.3, TOY_COLS[(i + row * 3 + col) % TOY_COLS.length], 0, 0.35);
      }
    }
    // trains on the layout
    const loco = new THREE.BoxGeometry(0.85, 0.34, 0.3);
    this.trainMesh = new THREE.InstancedMesh(loco, mats.std({ roughness: 0.4, metalness: 0.3 }), 3);
    this.trainMesh.name = 'toystore-trains';
    for (let i = 0; i < 3; i++) this.trainMesh.setColorAt(i, new THREE.Color(TRAIN_COLS[i]));
    r.group.add(this.trainMesh);
    // claw machine: frame, glass, plushies, animated claw
    k.box(CLAW.x, FY, CLAW.z, 2.2, 1.6, 1.6, DARK);
    k.box(CLAW.x, FY + 1.6, CLAW.z, 2.4, 0.12, 1.8, GOLD, 0, 0.8);
    k.box(CLAW.x, FY + 1.35, CLAW.z, 2.1, 0.06, 1.5, STEEL);
    r.glass(CLAW.x, FY + 1.75, CLAW.z, 2.1, 1.3, 1.5);
    r.solid(CLAW.x, FY, CLAW.z, 1.1, 0.8, 0.8);
    const plushGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.plushMesh = new THREE.InstancedMesh(plushGeo, mats.std({ roughness: 0.9 }), 12);
    this.plushMesh.name = 'toystore-plushies';
    for (let i = 0; i < 12; i++) this.plushMesh.setColorAt(i, new THREE.Color(TOY_COLS[i % TOY_COLS.length]));
    r.group.add(this.plushMesh);
    this.claw = new THREE.Group();
    const clawMat = mats.std({ color: STEEL, roughness: 0.35, metalness: 0.7 });
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.22, 0.5), clawMat); head.position.y = -0.1;
    this.claw.add(head);
    for (const [dx, dz] of [[-0.22, -0.22], [0.22, -0.22], [-0.22, 0.22], [0.22, 0.22]] as const) {
      const prong = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.5, 0.07), clawMat);
      prong.position.set(dx, -0.45, dz); this.claw.add(prong);
    }
    this.claw.position.set(CLAW.x, FY + 2.9, CLAW.z);
    this.claw.name = 'toystore-claw';
    r.group.add(this.claw);
    this.clawPlush = new THREE.Mesh(plushGeo, mats.std({ color: PURPLE, roughness: 0.9 }));
    this.clawPlush.position.set(DESK.x, FY + 1.1, DESK.z - 0.5);
    this.clawPlush.visible = false; this.clawPlush.name = 'toystore-won-plush';
    r.group.add(this.clawPlush);
    // wooden play village (east side)
    for (let i = 0; i < 5; i++) {
      const x = CX + 5.5 + (i % 3) * 1.8, z = CZ + 2.2 + Math.floor(i / 3) * 1.9;
      k.box(x, FY, z, 1.3, 0.8, 1.1, TOY_COLS[(i + 2) % TOY_COLS.length]);
      k.prism(x, FY + 0.95, z, 1.05, 0.45, RED, 4);
      k.box(x, FY, z + 0.6, 0.4, 0.5, 0.1, DARK);
    }
    // ball pit (south-west corner)
    k.box(this.X(-9.5), FY, this.Z(5), 4.5, 0.5, 3.2, TEAL);
    for (let i = 0; i < 22; i++) k.lump(this.X(-11 + (i % 6) * 0.75), FY + 0.55, this.Z(3.8 + Math.floor(i / 6) * 0.7), 0.2, 0.2, 0.2, TOY_COLS[i % TOY_COLS.length]);
    // gift-wrapping desk
    k.box(DESK.x, FY, DESK.z, 3.2, 0.9, 1.2, WOOD);
    k.box(DESK.x, FY + 0.9, DESK.z, 3.4, 0.06, 1.3, CREAM, 0, 0.9);
    k.box(DESK.x - 0.9, FY + 1.0, DESK.z, 0.7, 0.35, 0.5, RED, 0, 0.4);
    k.box(DESK.x + 0.9, FY + 1.0, DESK.z, 0.7, 0.35, 0.5, TEAL, 0, 0.4);
    r.solid(DESK.x, FY, DESK.z, 1.6, 0.45, 0.6);
    r.look(DESK.x, FY, DESK.z + 1.3, Math.PI);
    // neon boards + door
    for (const [u, txt] of [[-5, 'PLAY!'], [5, 'TOY VAULT']] as [number, string][]) {
      const t = canvasTex(256, 64, (g) => {
        g.fillStyle = '#14161c'; g.fillRect(0, 0, 256, 64);
        g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.shadowColor = '#ffffff'; g.shadowBlur = 12; g.fillStyle = '#ffe9a8'; g.fillText(txt, 128, 34);
      });
      const neonMat = mats.unique({ map: t, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 }); neonMat.emissiveMap = t;
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.6), neonMat);
      m.position.set(this.X(u), FY + 3.4, this.Z(-HD) + 0.1); m.name = 'toystore-neon';
      r.group.add(m);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: DESK.x, y: FY, z: DESK.z + 1.3, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-toystore')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0x6b5335, false, 3);
    ex.flush(r.ext, 'toystore-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#120a0a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd23f'; g.shadowBlur = 20; g.fillStyle = '#ffe9a8'; g.fillText('TOY VAULT', 384, 50);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'toystore-sign';
    r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xffd9a0, 'toystore-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kid: boolean, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.31 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    if (kid) m.object.scale.setScalar(0.62);
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.41, kind, home: new THREE.Vector3(x, FY, z) });
    if (kind === 'kid') this.kids.push(m);
    return m;
  }

  private buildPeople() {
    this.person(MODELS.woman, true, DESK.x, DESK.z + 1.3, Math.PI, false, 'keeper');
    const kidSpots: [number, number, number][] = [[TABLE.x - 2, CZ + 2.6, 3.1], [TABLE.x + 2.5, CZ + 2.6, 3.1], [TABLE.x, CZ - 3.2, 0], [CLAW.x - 1.6, CLAW.z + 0.8, 1.2], [CLAW.x + 1.6, CLAW.z + 0.8, -1.2], [CX + 6.5, CZ + 3.2, 0.5], [CX + 8.2, CZ + 3.2, -0.5], [this.X(-9.5), this.Z(3.4), 0.2]];
    kidSpots.forEach(([x, z, yaw], i) => this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, x, z, yaw, true, 'kid'));
    const parentSpots: [number, number, number][] = [[this.X(-10.6), CZ - 3, Math.PI / 2], [this.X(-10.6), CZ + 3, Math.PI / 2], [this.X(10.6), CZ - 3, -Math.PI / 2], [this.X(10.6), CZ + 3, -Math.PI / 2]];
    parentSpots.forEach(([x, z, yaw], i) => this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, x, z, yaw, false, 'parent'));
  }

  private updateShelves() {
    let idx = 0;
    for (let i = 0; i < 6; i++) for (const s of [-1, 1]) {
      this.dummy.position.set(this.X(s * (HW - 0.35)), FY + 1.1, CZ - 5 + i * 2.1);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.shelfMesh.setMatrixAt(idx++, this.dummy.matrix);
    }
    this.shelfMesh.instanceMatrix.needsUpdate = true;
  }

  private trainPos(phase: number) {
    return { x: TABLE.x + Math.cos(phase) * TABLE.rx, z: TABLE.z + Math.sin(phase) * TABLE.rz };
  }

  private updateTrains() {
    for (let i = 0; i < 3; i++) {
      const p = this.trainPos(this.trains[i].phase);
      this.dummy.position.set(p.x, TABLE.top + 0.28, p.z);
      this.dummy.rotation.set(0, -this.trains[i].phase, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.trainMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.trainMesh.instanceMatrix.needsUpdate = true;
  }

  private updatePlushies() {
    for (let i = 0; i < 12; i++) {
      this.dummy.position.set(CLAW.x - 0.75 + (i % 4) * 0.5, FY + 1.85 + Math.floor(i / 4) * 0.28, CLAW.z - 0.55 + Math.floor(i / 4) * 0.55);
      this.dummy.rotation.set(0, i * 0.7, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.plushMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.plushMesh.instanceMatrix.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const sway = p.kind === 'kid' ? 0.35 : 0.12;
      p.model.object.rotation.y += Math.sin(t * 1.4 + p.phase) * 0.004 * sway * 10;
      if (p.kind === 'kid') p.model.object.position.y = FY + Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.06;
      else p.model.object.position.y = FY;
    }
  }

  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private startRun() {
    if (this.game.player.cash < RUN_COST) { this.game.bus.emit('toast', { big: 'MODEL RAILWAY', small: `A run is ${RUN_COST} dollars` }); return; }
    this.pay(-RUN_COST, 'toy vault railway run');
    this.phase = 'run'; this.selTrain = 0; this.crashes = 0; this.timeLeft = RUN_TIME;
    this.trains.forEach((t, i) => { t.phase = i * 2.094; t.speed = 0.12; t.laps = 0; });
    this.pTitle.textContent = 'MODEL RAILWAY - KEEP 3 TRAINS ROLLING';
    this.panelEl.style.display = 'block';
    this.game.bus.emit('toast', { big: 'RAILWAY RUN', small: 'A/D pick a train, hold E to throttle it - do not let it catch the train ahead' });
  }

  private endRun(won: boolean) {
    this.phase = 'idle'; this.panelEl.style.display = 'none'; this.hint.style.opacity = '0';
    const laps = this.trains.reduce((s, t) => s + t.laps, 0);
    if (won) {
      const amount = Math.min(250, 100 + laps * 12 - this.crashes * 15);
      if (amount > 0) { this.pay(amount, 'toy vault railway run'); this.game.bus.emit('toast', { big: 'RUN COMPLETE', small: `${laps} laps, ${this.crashes} crashes: +${amount} dollars` }); }
      else this.game.bus.emit('toast', { big: 'RUN COMPLETE', small: 'Too many crashes - no pay' });
    } else this.game.bus.emit('toast', { big: 'TIME UP', small: `${laps} laps, ${this.crashes} crashes - ${laps >= 6 && this.crashes <= 2 ? 'just short!' : 'need 6 laps and at most 2 crashes'}` });
  }

  private startClaw() {
    if (this.game.player.cash < CLAW_COST) { this.game.bus.emit('toast', { big: 'CLAW MACHINE', small: `3 throws are ${CLAW_COST} dollars` }); return; }
    this.pay(-CLAW_COST, 'toy vault claw machine');
    this.phase = 'claw'; this.throwsLeft = 3; this.clawMarker = 0; this.clawDir = 1;
    this.pTitle.textContent = 'CLAW MACHINE - STOP IN THE GREEN';
    this.panelEl.style.display = 'block';
    this.game.bus.emit('toast', { big: 'CLAW MACHINE', small: 'Press E to stop the marker in the green zone' });
  }

  private stopClaw() {
    const hit = this.clawMarker >= CLAW_GREEN0 && this.clawMarker <= CLAW_GREEN1;
    this.phase = 'throw'; this.throwT = 0;
    this.pBody.textContent = hit ? 'In the green! The claw drops...' : 'Missed the green - the claw comes up empty';
    if (hit) {
      this.plushWon = true; this.clawPlush.visible = true;
      this.game.bus.emit('toast', { big: 'PLUSH WON!', small: 'Trade it at the gift desk for 25 dollars' });
    }
    this.throwsLeft--;
  }

  private buyGift() {
    if (this.giftCd > 0) { this.game.bus.emit('toast', { big: 'GIFT DESK', small: 'Wait a little - cooldown' }); return; }
    if (this.game.player.cash < GIFT_COST) { this.game.bus.emit('toast', { big: 'GIFT DESK', small: `A wrapped gift is ${GIFT_COST} dollars` }); return; }
    this.pay(-GIFT_COST, 'toy vault gift');
    this.game.player.health = Math.min(100, this.game.player.health + GIFT_HEAL);
    this.giftCd = 30;
    this.game.bus.emit('toast', { big: 'WRAPPED GIFT', small: `+${GIFT_HEAL} HP - something shiny inside` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    this.elapsed += dt;
    this.giftCd = Math.max(0, this.giftCd - dt);
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    const nearRoom = Math.hypot(p.x - CX, p.z - CZ) < 600 && !this.game.player.vehicle;
    if (this.open() && nearRoom) {
      // idle life: trains creep around the layout
      if (this.phase === 'idle') {
        for (const t of this.trains) t.phase = (t.phase + dt * 0.07) % (Math.PI * 2);
        this.updateTrains();
      }
      this.claw.position.y = FY + 2.9 + Math.sin(this.elapsed * 1.6) * 0.05;
    }
    if (this.phase === 'run') this.tickRun(dt);
    else if (this.phase === 'claw') this.tickClaw(dt);
    else if (this.phase === 'throw') this.tickThrow(dt);
    if (this.phase !== 'idle') return;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TOY VAULT - CLOSED (09:00-20:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearPanel = this.dist(PANEL.x, PANEL.z + 1.2) < 2.4;
    const nearClaw = this.dist(CLAW.x, CLAW.z + 1.3) < 2.6;
    const nearDesk = this.dist(DESK.x, DESK.z + 1.3) < 2.4;
    this.hint.textContent = nearPanel ? `E - Railway run · ${RUN_COST} dollars` :
      nearClaw ? (this.plushWon ? 'Plush won - trade it at the gift desk' : `E - Claw machine · ${CLAW_COST} dollars (3 throws)`) :
      nearDesk ? (this.plushWon ? `E - Trade plush · +${PLUSH_PAYS} dollars` : `E - Wrapped gift · ${GIFT_COST} dollars · +${GIFT_HEAL} HP`) : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearPanel) this.startRun();
    else if (nearClaw && !this.plushWon) this.startClaw();
    else if (nearDesk) {
      if (this.plushWon) {
        this.plushWon = false; this.clawPlush.visible = false;
        this.pay(PLUSH_PAYS, 'toy vault plush trade');
        this.game.bus.emit('toast', { big: 'PLUSH TRADED', small: `+${PLUSH_PAYS} dollars` });
      } else this.buyGift();
    }
  }

  private tickRun(dt: number) {
    const p = this.game.player.position;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0 || Math.hypot(p.x - PANEL.x, p.z - PANEL.z) > 4 || this.game.player.vehicle || !this.open()) {
      if (this.timeLeft <= 0 && this.trains.reduce((s, t) => s + t.laps, 0) >= 6 && this.crashes <= 2) this.endRun(true);
      else this.endRun(false);
      return;
    }
    if (this.game.input.down('KeyA') && !this._aLatch) { this.selTrain = (this.selTrain + 2) % 3; this._aLatch = true; }
    if (!this.game.input.down('KeyA')) this._aLatch = false;
    if (this.game.input.down('KeyD') && !this._dLatch) { this.selTrain = (this.selTrain + 1) % 3; this._dLatch = true; }
    if (!this.game.input.down('KeyD')) this._dLatch = false;
    const sel = this.trains[this.selTrain];
    sel.speed += ((this.game.input.down('KeyE') ? 0.85 : 0.16) - sel.speed) * Math.min(1, dt * 2.2);
    for (let i = 0; i < 3; i++) {
      if (i === this.selTrain) continue;
      this.trains[i].speed += (0.22 - this.trains[i].speed) * Math.min(1, dt * 1.5);
    }
    for (let i = 0; i < 3; i++) {
      const t = this.trains[i];
      t.phase += t.speed * dt;
      if (t.phase >= Math.PI * 2) { t.phase -= Math.PI * 2; t.laps++; }
    }
    // crash: a train within 0.3 rad of the train ahead on the loop
    for (let i = 0; i < 3; i++) {
      const rear = this.trains[i], front = this.trains[(i + 1) % 3];
      let gap = front.phase - rear.phase;
      while (gap < 0) gap += Math.PI * 2;
      if (gap < 0.3 && rear.speed > front.speed + 0.1) {
        rear.phase = front.phase - 1.2;
        if (rear.phase < 0) rear.phase += Math.PI * 2;
        rear.speed = 0.1; this.crashes++;
        this.game.shake = Math.min(0.3, (this.game.shake ?? 0) + 0.06);
        this.game.bus.emit('toast', { big: 'CRASH!', small: `Train ${i + 1} reset - ${this.crashes} crash${this.crashes === 1 ? '' : 'es'}` });
      }
    }
    this.updateTrains();
    const laps = this.trains.reduce((s, t) => s + t.laps, 0);
    this.pTitle.textContent = `TRAIN ${this.selTrain + 1} - ${Math.round(sel.speed * 100)}% THROTTLE`;
    this.pBody.textContent = `A/D pick train · hold E to throttle · ${laps} laps · ${this.crashes} crashes · ${Math.ceil(this.timeLeft)}s left`;
    this.pFill.style.width = `${(1 - this.timeLeft / RUN_TIME) * 100}%`;
    this.hint.style.opacity = '0';
  }
  private _aLatch = false;
  private _dLatch = false;

  private tickClaw(dt: number) {
    const p = this.game.player.position;
    if (Math.hypot(p.x - CLAW.x, p.z - CLAW.z) > 4 || this.game.player.vehicle || !this.open()) {
      this.phase = 'idle'; this.panelEl.style.display = 'none'; this.hint.style.opacity = '0';
      this.game.bus.emit('toast', { big: 'CLAW CANCELLED', small: 'Step back from the machine' }); return;
    }
    this.clawMarker += this.clawDir * dt * 1.1;
    if (this.clawMarker > 1) { this.clawMarker = 1; this.clawDir = -1; }
    if (this.clawMarker < 0) { this.clawMarker = 0; this.clawDir = 1; }
    this.claw.position.x = CLAW.x - 0.75 + this.clawMarker * 1.5;
    this.pTitle.textContent = `CLAW MACHINE - ${this.throwsLeft} THROWS LEFT`;
    this.pBody.textContent = `Marker ${Math.round(this.clawMarker * 100)}% - press E to stop in ${CLAW_GREEN0 * 100}-${CLAW_GREEN1 * 100}%`;
    this.pFill.style.width = `${this.clawMarker * 100}%`;
    this.pFill.style.background = this.clawMarker >= CLAW_GREEN0 && this.clawMarker <= CLAW_GREEN1 ? '#2f8a4a' : 'linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
    this.hint.style.opacity = '0';
    if (this.game.input.pressed('KeyE')) this.stopClaw();
  }

  private tickThrow(dt: number) {
    this.throwT += dt;
    this.claw.position.y = FY + 2.9 - Math.min(1.2, this.throwT * 1.4);
    if (this.throwT > 1.4) {
      this.claw.position.set(CLAW.x, FY + 2.9, CLAW.z);
      if (this.throwsLeft <= 0) {
        this.phase = 'idle'; this.panelEl.style.display = 'none';
        if (!this.plushWon) this.game.bus.emit('toast', { big: 'CLAW OVER', small: 'No plush this time - try again' });
      } else {
        this.phase = 'claw'; this.clawMarker = 0; this.clawDir = 1;
        this.pBody.textContent = 'Next throw - stop in the green';
      }
    }
  }
}
