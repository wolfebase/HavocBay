/**
 * S312 — Havoc Bay Ferry Terminal: a 24 x 14 m walk-in hall at block centre
 * (451, 451), north door at (451, 443) facing -z. Inside: 4 check-in desks
 * on the south wall, a baggage carousel with 10 instanced bags, 12 seats, a
 * departure board (canvas, sailings every 15 game-minutes), a ticket kiosk
 * and a gangway of glass on the east wall with a moored ferry bobbing
 * outside. 2 check-in staff and 8 travellers (walkers + seated).
 * DO: E at a desk starts a 5-minute bag shift (A/D pick a belt, hold E for
 * 1 s to send each bag; a wrong belt resets it) paying 150-350 dollars;
 * hold E for 4 s at the kiosk for a 15-dollar sailing pass (+10 HP and a
 * 5-minute travel-well flag with a pier-berth blip); E at the departure
 * board for a 5-dollar coffee restoring 10 HP. Open 05:00-23:00.
 * Fully procedural. debug() for the show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel, pane } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 451, CZ = 451;
const X0 = 439, X1 = 463, Z0 = 444, Z1 = 458;
const W = 24, D = 14, FY = 0.18, H = 4.6;
const TEAL = 0x1a7a8a, NAVY = 0x1c3a5e, GOLD = 0xd9a83a, CREAM = 0xeef0ea, WOOD = 0x8a5f36, DARK = 0x2a3038, RUST = 0xb3542e;
const DESKS = [443, 449, 455, 461].map((x) => ({ x, z: Z1 - 1.6 }));
const CAROUSEL = { x: X0 + 1.6, z0: 447, z1: 455 };
const KIOSK = { x: 445, z: 446.5 };
const BOARD = { x: X1 - 0.2, z: 451 };
const BELT_COLORS = [0x3aa86a, 0xd84a3a, 0x3a6ad8, 0xd9a83a];
const DESTS = ['FORT ESPERANZA', 'ISLA FORTUNA', 'PELICAN KEY', 'SANDPIPER BAY', 'ORCHID ISLE', 'BRINE POINT', 'KRAKEN SHORES', 'TIDEWATER'];
const SHIFT_LEN = 300;

interface Person { m: CharacterModel; route: { x: number; z: number }[]; idx: number; speed: number; seated: boolean }

export class RoomFerryTerminal implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private disposed = false;
  private pierGroup = new THREE.Group();
  private vcMat!: THREE.MeshStandardMaterial;
  private waterMat!: THREE.MeshBasicMaterial;
  private waterPlane!: THREE.Mesh;
  private foam!: InstBatch;
  private foamLast = new Float32Array(120).fill(-99);
  private tideBase: { x: number; z: number }[] = [];
  private lastWaterY = -99; private lastGaugeRot = -99; private pierShown = false; private lastSignI = -1; private lastFerryY = -99; private lastFerryRot = -99;
  private gaugeArm!: THREE.Group;
  private tideT = 30;
  private tideLevel = 0.5;
  private loading = false;
  private loadLeft = 0;
  private loadCount = 0;
  private lastLoadBody = '';
  private crateHandles: InstHandle[] = [];
  private lastCrates = -1;
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private ferry!: THREE.Group;
  private boardTex!: THREE.CanvasTexture;
  private boardCtx!: CanvasRenderingContext2D;
  private boardKey = -1;
  private visible = false;
  private people: Person[] = [];
  private bags!: THREE.InstancedMesh;
  private bagPhase = 0;
  private bagCols: THREE.Color[] = [];
  private bagColKey = -999;
  private bagScratch = new THREE.Color();
  private sorting = false;
  private shiftLeft = 0;
  private bagDone = 0;
  private selBelt = 0;
  private holdT = 0;
  private kioskHold = 0;
  private wellUntil = 0;
  private coffeeCd = 0;
  private elapsed = 0;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).ferryTerminal = this;
    this.vcMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.1 });
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(8,20,38,.92);border:1px solid #1a7a8a;border-radius:10px;padding:12px 16px;color:#d8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(26,122,138,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1a7a8a,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#06121e;border:1px solid #1a7a8a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPier();
    this.buildPeople();
  }

  busy() { return this.loading || this.sorting; }

  debug() {
    return { active: this.open() || this.sorting || this.loading, visible: this.visible, travellers: this.people.length,
      bags: this.bagDone, sorting: this.sorting, well: this.wellUntil > this.elapsed, tod: +this.game.gfx.timeOfDay.toFixed(2),
      tide: +this.tideLevel.toFixed(2), low: this.tideLevel <= 0.35, loading: this.loading, crates: this.loadCount, loadLeft: Math.ceil(this.loadLeft) };
  }

  /** Merge already-placed parts into one vertex-coloured mesh on the shared vcMat (one material for all standing parts). */
  private mergeVc(parts: { g: THREE.BufferGeometry; c: number }[], name: string, parent: THREE.Group) {
    const geos: THREE.BufferGeometry[] = [], col = new THREE.Color();
    for (const p of parts) {
      const g = p.g.toNonIndexed();
      const arr = new Float32Array(g.attributes.position.count * 3); col.setHex(p.c);
      for (let i = 0; i < arr.length; i += 3) { arr[i] = col.r; arr[i + 1] = col.g; arr[i + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); geos.push(g);
    }
    const merged = mergeGeometries(geos, false); geos.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, this.vcMat);
    mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true; parent.add(mesh);
  }

  private buildPier() {
    this.pierGroup.name = 'ferry-pier'; this.game.gfx.scene.add(this.pierGroup);
    const parts: { g: THREE.BufferGeometry; c: number }[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, c: number) => parts.push({ g: new THREE.BoxGeometry(w, h, d).translate(x, y, z), c });
    box(16, 1.7, 0.5, CX, 0.85, 443.6, 0xf2e3c2);
    box(16.2, 0.35, 0.6, CX, 1.85, 443.6, 0xff5a3a);
    box(18, 0.3, 8, CX, 0.15, 440, 0x8a6a4a);
    box(18, 0.12, 0.25, CX, 0.45, 436.1, 0xff5a3a);
    for (const s of [-1, 1]) { box(0.35, 1.0, 0.35, CX + s * 8.7, 0.5, 436.2, 0x5a4632); box(0.35, 1.0, 0.35, CX + s * 8.7, 0.5, 443.6, 0x5a4632); }
    parts.push({ g: new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8).translate(459, 1.7, 442.6), c: 0x3a4a52 });
    this.mergeVc(parts, 'ferry-pier-front', this.pierGroup);
    props.add(this.pierGroup, 'neon', { x: CX, y: 3.6, z: 443.85, rotY: Math.PI, text: 'FERRY', color: 0x35e0ff });
    props.add(this.pierGroup, 'lamp', { x: 444, z: 442.4, color: 0xffd23f });
    props.add(this.pierGroup, 'desk', { x: 457.5, z: 442.4, rotY: Math.PI, text: 'TIDE LOAD', color: 0x14a8a0 });
    props.add(this.pierGroup, 'stall', { x: 444, z: 440.4, rotY: Math.PI, text: 'CAFE', color: 0xff5a3a });
    props.add(this.pierGroup, 'bench', { x: 458, z: 439.2, rotY: Math.PI, color: 0x2a6f5a });
    props.add(this.pierGroup, 'floodlight', { x: 463.5, z: 442.4, rotY: -Math.PI / 2, color: 0xffe9a8 });
    this.gaugeArm = new THREE.Group(); this.gaugeArm.position.set(459, 2.6, 442.6); this.gaugeArm.name = 'tide-gauge-arm';
    const armGeo = new THREE.BoxGeometry(2.4, 0.12, 0.12); armGeo.translate(1.1, 0, 0);
    const armArr = new Float32Array(armGeo.attributes.position.count * 3); const armCol = new THREE.Color(0xff5a3a);
    for (let i = 0; i < armArr.length; i += 3) { armArr[i] = armCol.r; armArr[i + 1] = armCol.g; armArr[i + 2] = armCol.b; }
    armGeo.setAttribute('color', new THREE.BufferAttribute(armArr, 3));
    this.gaugeArm.add(new THREE.Mesh(armGeo, this.vcMat)); this.pierGroup.add(this.gaugeArm);
    this.waterMat = mats.uniqueBasic({ color: 0x2a9ab8, transparent: true, opacity: 0.55, depthWrite: false });
    this.waterPlane = new THREE.Mesh(new THREE.PlaneGeometry(32, 9).rotateX(-Math.PI / 2), this.waterMat);
    this.waterPlane.position.set(CX, 0, 439.5); this.waterPlane.name = 'tide-water'; this.pierGroup.add(this.waterPlane);
    this.foam = inst.batch('sphere', 120, { owner: this.pierGroup, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14), color: 0xbdf2ff });
    for (let i = 0; i < 120; i++) { const x = 436 + Math.random() * 30, z = 435.5 + Math.random() * 8; this.tideBase.push({ x, z }); this.dummy.position.set(x, 0, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); this.foam.setMatrixAt(i, this.dummy.matrix); }
    for (let i = 0; i < 6; i++) this.crateHandles.push(inst.add('box', { x: 445.5 + i * 2.2, y: 0.55, z: 438.4, sx: 1.1, sy: 1.1, sz: 1.1, color: 0xd9a83a, owner: this.pierGroup }));
  }

  private syncCrates() {
    if (this.loadCount === this.lastCrates) return; this.lastCrates = this.loadCount;
    for (let i = 0; i < this.crateHandles.length; i++) {
      const on = i < this.loadCount;
      this.crateHandles[i].set(445.5 + i * 2.2, on ? 1.05 : 0.55, 438.4, 1);
      this.crateHandles[i].setColor(on ? 0x3aa86a : 0xd9a83a);
    }
  }

  private startLoad() {
    if (this.loading || this.sorting) return;
    if (!charge(this.game, PAY.petty, 'tide load entry')) { this.game.bus.emit('toast', { big: 'TIDE LOAD', small: `Entry is ${PAY.petty} dollars` }); return; }
    this.loading = true; this.loadLeft = 90; this.loadCount = 0; this.lastCrates = -1; this.syncCrates();
    this.pTitle.textContent = 'TIDE LOAD'; this.panel.style.display = 'block';
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-load', text: 'Load 6 crates while the tide is low' });
    this.game.bus.emit('toast', { big: 'TIDE LOAD STARTED', small: 'Hold at the gangway - only while the tide is low' });
  }

  private loadCrate() {
    if (!this.loading) return;
    if (this.tideLevel > 0.35) { this.game.bus.emit('toast', { big: 'TIDE TOO HIGH', small: 'Wait for the water to fall' }); return; }
    this.loadCount++; this.syncCrates();
    this.game.bus.emit('toast', { big: `CRATE ${this.loadCount}/6`, small: this.loadCount === 6 ? 'All aboard!' : 'Next crate - keep the tide low' });
    if (this.loadCount >= 6) this.endLoad(true);
  }

  private endLoad(paid: boolean) {
    if (!this.loading) return;
    this.loading = false; this.loadCount = 0; this.lastCrates = -1; this.syncCrates();
    this.panel.style.display = 'none'; this.lastLoadBody = '';
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide load' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tide-load' });
      this.game.bus.emit('toast', { big: 'TIDE LOAD BANKED!', small: `6 crates - +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-load' });
      this.game.bus.emit('toast', { big: 'TIDE LOAD OVER', small: 'Time up - the ferry sails without you' });
    }
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 5 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private person(female: boolean, x: number, y: number, z: number, yaw: number, staff = false): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(staff ? 'worker' : 'casual', female, () => 0.13 + this.people.length * 0.19));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'ferry-terminal-root'; this.game.gfx.scene.add(root);
    const r = new Room('FerryTerminal', this.game.world, root, 0xbfe8ff);
    this.room = r;
    const k = r.kit;
    // terrazzo floor + expansion joints
    k.box(CX, FY, CZ, W, 0.04, D, 0xd6d4cc);
    for (let x = X0 + 4; x < X1; x += 4) k.boxC(x, FY + 0.05, CZ, 0.04, 0.005, D, 0xb4b2aa);
    for (let z = Z0 + 3.5; z < Z1; z += 3.5) k.boxC(CX, FY + 0.05, z, W, 0.005, 0.04, 0xb4b2aa);
    // north wall with door gap (x 449.8-452.2), lintel above the door
    for (const s of [-1, 1]) {
      k.box(CX + s * 5.6, FY, Z0, 6.8, H, 0.15, 0xe8e6e0);
      r.solid(CX + s * 5.6, FY, Z0, 3.4, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, Z0, 2.4, H - 2.6, 0.15, 0xe8e6e0);
    r.solid(CX, FY + 2.6, Z0, 1.2, (H - 2.6) / 2, 0.08);
    // west / south walls; east wall split by the gangway glass (z 449-453)
    k.box(X0, FY, CZ, 0.15, H, D, 0xe8e6e0);
    r.solid(X0, FY, CZ, 0.08, H / 2, D / 2);
    k.box(CX, FY, Z1, W, H, 0.15, 0xd8dde2);
    r.solid(CX, FY, Z1, W / 2, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(X1, FY, CZ + s * 4.5, 0.15, H, 4.0, 0xdfe4e8);
      r.solid(X1, FY, CZ + s * 4.5, 0.08, H / 2, 2.0);
    }
    k.box(X1, FY + 3.6, CZ, 0.15, H - 3.6, 4.0, 0xdfe4e8);
    r.solid(X1, FY + 3.6, CZ, 0.08, (H - 3.6) / 2, 2.0);
    r.ceiling(X0, Z0, X1, Z1, FY + H, 0xf4f2ee);
    for (const u of [-9, -3, 3, 9]) for (const v of [-4, 4]) r.panel(CX + u, FY + H, CZ + v, 1.6, 0.8, 4.4);
    // 4 check-in desks on the south wall
    for (const d of DESKS) {
      k.box(d.x, FY, d.z, 3.2, 1.05, 0.9, TEAL);
      k.box(d.x, FY + 1.05, d.z, 3.4, 0.06, 1.0, DARK, 0, 0.8);
      k.lump(d.x - 0.9, FY + 1.2, d.z, 0.22, 0.12, 0.14, 0x7fe8ff, 0, 1.6);
      k.lump(d.x + 0.9, FY + 1.2, d.z, 0.2, 0.12, 0.14, 0xffd23f, 0, 1.4);
      r.solid(d.x, FY, d.z, 1.6, 0.55, 0.5);
      r.look(d.x, FY, d.z - 1.6, 0);
    }
    // baggage carousel on the west wall: belt + rollers + 10 instanced bags
    k.box(CAROUSEL.x, FY, CZ, 1.4, 0.7, 8.6, 0x39434e);
    k.box(CAROUSEL.x, FY + 0.7, CZ, 1.5, 0.08, 8.7, 0x9aa4ac, 0, 0.5);
    for (let i = 0; i < 9; i++) k.boxC(CAROUSEL.x, FY + 0.82, CAROUSEL.z0 + 0.5 + i * 1.0, 1.3, 0.02, 0.12, 0x6a7076);
    r.solid(CAROUSEL.x, FY, CZ, 0.75, 0.4, 4.3);
    const bagGeo = new THREE.BoxGeometry(0.62, 0.46, 0.36);
    bagGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bagGeo.attributes.position.count * 3).fill(1), 3));
    this.bags = new THREE.InstancedMesh(bagGeo, this.vcMat, 10);
    this.bags.name = 'ferry-bags';
    const cols = [0x8a5f36, 0x3a6ad8, 0xd84a3a, 0x3aa86a, 0x9a5ad8, 0xd9a83a, 0x22262e, 0xe8e0d0, 0x2a7a8a, 0xc86a2a];
    for (let i = 0; i < 10; i++) this.bagCols.push(new THREE.Color(cols[i]));
    this.bags.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(30), 3);
    for (let i = 0; i < 10; i++) this.bags.setColorAt(i, this.bagCols[i]);
    if (this.bags.instanceColor) this.bags.instanceColor.needsUpdate = true;
    r.group.add(this.bags);
    // 12 seats: 3 rows of 4 in the middle, facing the desks
    for (let row = 0; row < 3; row++) for (let s = 0; s < 4; s++) {
      const x = 444 + s * 2.4, z = 449.5 + row * 1.7;
      k.box(x, FY, z, 0.8, 0.45, 0.7, s % 2 ? NAVY : TEAL);
      k.box(x, FY + 0.45, z - 0.42, 0.8, 0.9, 0.12, s % 2 ? NAVY : TEAL);
      r.solid(x, FY, z, 0.45, 0.5, 0.4);
      if (row === 0) r.seat(x, FY, z + 0.5, 0);
    }
    // ticket kiosk near the door
    k.box(KIOSK.x, FY, KIOSK.z, 1.6, 1.15, 0.8, GOLD);
    k.box(KIOSK.x, FY + 1.15, KIOSK.z, 1.7, 0.06, 0.9, DARK, 0, 0.8);
    k.lump(KIOSK.x, FY + 1.3, KIOSK.z + 0.3, 0.3, 0.18, 0.05, 0x7fe8ff, 0, 1.8);
    r.solid(KIOSK.x, FY, KIOSK.z, 0.85, 0.6, 0.45);
    r.look(KIOSK.x, FY, KIOSK.z + 1.2, Math.PI);
    // coffee counter on the west wall, by the carousel
    k.box(X0 + 1.2, FY, 452.5, 1.6, 1.05, 3.0, WOOD);
    k.box(X0 + 1.2, FY + 1.05, 452.5, 1.8, 0.07, 3.2, GOLD, 0, 0.8);
    for (let i = 0; i < 4; i++) k.lump(X0 + 1.2, FY + 1.25, 451.3 + i * 0.8, 0.1, 0.14, 0.1, 0x6a3a2a, 0, 1.0);
    r.solid(X0 + 1.2, FY, 452.5, 0.85, 0.55, 1.6);
    // departure board on the east wall (redrawn every 15 game-minutes)
    const bc = document.createElement('canvas'); bc.width = 1024; bc.height = 256;
    this.boardCtx = bc.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(bc); this.boardTex.colorSpace = THREE.SRGBColorSpace; this.boardTex.anisotropy = 8;
    this.drawBoard();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(8, 2), new THREE.MeshStandardMaterial({ map: this.boardTex, emissiveMap: this.boardTex, emissive: 0xffffff, emissiveIntensity: 1.0 }));
    board.position.set(X1 - 0.14, FY + 3.3, CZ); board.rotation.y = -Math.PI / 2; board.name = 'ferry-board'; r.group.add(board);
    // gangway glass: pane + window registration + ferry outside
    pane(r.ext, X1 + 0.05, FY, CZ, 0.08, 3.6, 4.0, 'ferry-gangway-glass');
    r.window(X1, FY + 1.8, CZ, 1, 0, 2.0);
    r.door('swing', CX, FY, Z0, 0, -1, 2.4, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X0, FY, Z0), new THREE.Vector3(X1, FY + H, Z1),
      { x: DESKS[0].x, y: FY, z: DESKS[0].z - 1.6, yaw: 0 }, { x: CX, z: Z0, nx: 0, nz: -1, dist: 32 });
    r.impostor(glowPanel(CX, FY + 1.2, Z0 - 0.1, 7, 2.4, 0.1, 0xbfe8ff, 'ferry-impostor'));
    this.buildFerry(r.ext);
    // exterior: sign bar + roof band
    const ex = new DressKit(256);
    ex.box(CX, FY + 4.4, Z0 - 0.1, 13, 0.5, 0.15, TEAL);
    ex.flush(r.ext, 'ferry-ext', sharedDressMaterial(), 420, false);
    const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
    const g = c.getContext('2d')!;
    g.fillStyle = '#0e2c4a'; g.fillRect(0, 0, 1024, 128);
    g.font = 'bold 58px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = '#7fe8ff'; g.shadowBlur = 20; g.fillStyle = '#eaf8ff';
    g.fillText('HAVOC BAY FERRY TERMINAL', 512, 66);
    const signTex = new THREE.CanvasTexture(c); signTex.colorSpace = THREE.SRGBColorSpace; signTex.anisotropy = 8;
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.63), this.signMat);
    sign.position.set(CX, FY + 4.4, Z0 - 0.2); sign.rotation.y = Math.PI; sign.name = 'ferry-sign';
    r.ext.add(sign);
  }

  /** Moored ferry outside the gangway glass (east side), bobbing in tickRoom. One merged vertex-colour mesh. */
  private buildFerry(parent: THREE.Group) {
    const f = new THREE.Group(); f.name = 'ferry-ship';
    const parts: { g: THREE.BufferGeometry; c: number }[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, c: number) => parts.push({ g: new THREE.BoxGeometry(w, h, d).translate(x, y, z), c });
    box(14, 3.2, 8, 0, 1.4, 0, RUST);
    box(12, 2.2, 7, 0, 3.9, 0, 0xf0f2ee);
    box(12.1, 1.0, 7.1, 0, 4.4, 0, 0x9ab8c4);
    box(3.4, 1.8, 5, -4.2, 5.9, 0, 0xf0f2ee);
    parts.push({ g: new THREE.CylinderGeometry(0, 4, 3.2, 4, 1).rotateY(Math.PI / 4).translate(8.2, 1.4, 0), c: RUST });
    parts.push({ g: new THREE.CylinderGeometry(0.55, 0.7, 2.6, 10).translate(-1.5, 6.4, 0), c: TEAL });
    parts.push({ g: new THREE.CylinderGeometry(0.09, 0.09, 5, 6).translate(2.5, 7.4, 0), c: DARK });
    this.mergeVc(parts, 'ferry-ship-hull', f);
    f.position.set(X1 + 9, 0.1, CZ); f.rotation.y = Math.PI / 2;
    parent.add(f);
    this.ferry = f;
  }

  private drawBoard() {
    const g = this.boardCtx, tod = this.game.gfx.timeOfDay;
    const slot = Math.floor(tod * 4);
    if (slot === this.boardKey) return;
    this.boardKey = slot;
    g.fillStyle = '#06121e'; g.fillRect(0, 0, 1024, 256);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillStyle = '#7fe8ff'; g.fillText('SAILINGS', 28, 36);
    g.fillStyle = '#d9a83a'; g.fillText(`GATE F${1 + (slot % 4)}`, 820, 36);
    g.fillStyle = '#9aa4ac'; g.fillText('DESTINATION', 28, 74); g.fillText('TIME', 620, 74); g.fillText('STATUS', 780, 74);
    for (let i = 0; i < 5; i++) {
      const dest = DESTS[(slot * 3 + i * 5) % DESTS.length];
      const hh = Math.floor(tod) + (i * 7 % 4), mm = (i * 13) % 60;
      g.fillStyle = i % 2 ? '#eaf8ff' : '#c8ecff';
      g.fillText(dest, 28, 122 + i * 28);
      g.fillText(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, 620, 122 + i * 28);
      g.fillStyle = i === 0 ? '#7fe87f' : '#9aa4ac';
      g.fillText(i === 0 ? 'BOARDING' : 'ON TIME', 780, 122 + i * 28);
    }
    this.boardTex.needsUpdate = true;
  }

  private buildPeople() {
    for (const d of DESKS.slice(0, 2)) {
      const m = this.person(this.people.length % 2 === 1, d.x, FY, d.z - 1.6, 0, true);
      this.people.push({ m, route: [{ x: d.x, z: d.z - 1.6 }], idx: 0, speed: 0, seated: false });
    }
    const loop = [{ x: 441, z: 448.5 }, { x: 459, z: 448.5 }, { x: 459, z: 455.5 }, { x: 441, z: 455.5 }];
    for (let i = 0; i < 4; i++) {
      const m = this.person(i % 2 === 1, loop[i].x, FY, loop[i].z, 0);
      this.people.push({ m, route: loop, idx: i, speed: 1.0 + i * 0.12, seated: false });
    }
    for (let i = 0; i < 4; i++) {
      const m = this.person(i % 2 === 0, 444 + i * 2.4, FY, 449.5, 0);
      this.people.push({ m, route: [{ x: 444 + i * 2.4, z: 449.5 }], idx: 0, speed: 0, seated: true });
    }
  }

  private syncBags() {
    const key = this.sorting ? this.bagDone * 4 + this.selBelt : -1;
    for (let i = 0; i < 10; i++) {
      const cur = this.sorting && i === this.bagDone;
      const z = this.sorting ? CAROUSEL.z0 + i * 0.85 : CAROUSEL.z0 + ((this.bagPhase + i * 0.85) % 8);
      this.dummy.position.set(CAROUSEL.x, FY + 0.98, z);
      this.dummy.scale.setScalar(cur ? 1.15 + Math.sin(this.elapsed * 6) * 0.06 : 1);
      this.dummy.rotation.set(0, i % 2 ? 0.15 : -0.15, 0);
      this.dummy.updateMatrix();
      this.bags.setMatrixAt(i, this.dummy.matrix);
    }
    if (key !== this.bagColKey) {
      this.bagColKey = key;
      for (let i = 0; i < 10; i++) this.bags.setColorAt(i, this.sorting && i === this.bagDone ? this.bagScratch.setHex(BELT_COLORS[this.selBelt]) : this.bagCols[i]);
      if (this.bags.instanceColor) this.bags.instanceColor.needsUpdate = true;
    }
    this.bags.instanceMatrix.needsUpdate = true;
  }

  private tickRoom(_t: number, dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 200 * 200) return;
    const open = this.open();
    this.drawBoard();
    if (!this.sorting) this.bagPhase = (this.bagPhase + dt * 0.8) % 8;
    this.syncBags();
    if (this.ferry) {
      const fy = this.tideLevel * 0.5 - 0.25 + Math.sin(this.elapsed * 0.7) * 0.08;
      const fr = Math.sin(this.elapsed * 0.5) * 0.02;
      if (Math.abs(fy - this.lastFerryY) > 0.001) { this.lastFerryY = fy; this.ferry.position.y = fy; }
      if (Math.abs(fr - this.lastFerryRot) > 0.0005) { this.lastFerryRot = fr; this.ferry.rotation.z = fr; }
    }
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      if (p.m.object.visible !== open) p.m.object.visible = open;
      if (!open || !near) continue;
      if (p.route.length >= 2) {
        const target = p.route[p.idx];
        const dx = target.x - p.m.object.position.x, dz = target.z - p.m.object.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) p.idx = (p.idx + 1) % p.route.length;
        else {
          p.m.object.position.x += (dx / d) * p.speed * dt;
          p.m.object.position.z += (dz / d) * p.speed * dt;
          p.m.object.rotation.y = Math.atan2(dx, dz);
          p.m.play('walk', 0.1);
        }
      }
      p.m.update(dt);
    }
  }

  private startShift() {
    this.sorting = true; this.shiftLeft = SHIFT_LEN; this.bagDone = 0; this.selBelt = 0; this.holdT = 0;
    this.pTitle.textContent = 'BAGGAGE SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'A/D pick a belt - hold E for 1 s to send each bag - 5 minutes' });
  }

  private finishShift(pay: boolean) {
    const was = this.sorting;
    this.sorting = false; this.panel.style.display = 'none';
    if (was && pay) {
      const amt = 150 + Math.round(Math.random() * 200);
      this.game.bus.emit('cash', { amount: amt, reason: 'ferry baggage shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 10 bags sorted - +${amt} dollars` });
    } else if (was) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The carousel stops - no pay' });
  }

  private targetBelt(i: number) { return (i * 7 + 3) % 4; }

  update(dt: number) {
    this.elapsed += dt;
    if (this.coffeeCd > 0) this.coffeeCd -= dt;
    this.visible = this.room.group.visible;
    const cam = this.game.gfx.camera.position;
    const ride = (this.game.player.vehicle ?? (this.game as any).flying)?.position ?? this.game.player.position;
    const shown = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 200 * 200
      || (this.game.player.position.x - CX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 60 * 60
      || (ride.x - CX) ** 2 + (ride.z - CZ) ** 2 < 60 * 60;
    if (shown !== this.pierShown) { this.pierShown = shown; this.pierGroup.visible = shown; }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 <= 200 * 200) {
      const prev = this.tideLevel;
      this.tideT += dt;
      const ph = this.tideT % 120;
      this.tideLevel = ph < 60 ? 1 - ph / 60 : (ph - 60) / 60;
      if (ph >= 60 && prev <= 0.35 && this.tideLevel > 0.35 && this.loading && this.loadCount > 0) {
        this.loadCount--; this.syncCrates();
        this.game.bus.emit('toast', { big: 'RISING TIDE!', small: 'A crate slips back into the hold' });
      }
      const wy = this.tideLevel * 1.1 - 0.55;
      const gr = -0.55 + this.tideLevel * 1.1;
      if (Math.abs(wy - this.lastWaterY) > 0.001) { this.lastWaterY = wy; this.waterPlane.position.y = wy; }
      if (Math.abs(gr - this.lastGaugeRot) > 0.001) { this.lastGaugeRot = gr; this.gaugeArm.rotation.z = gr; }
      for (let i = 0; i < this.tideBase.length; i++) {
        const y = wy + Math.sin(this.elapsed * 1.8 + i * 1.7) * 0.08;
        if (Math.abs(y - this.foamLast[i]) > 0.01) {
          this.foamLast[i] = y; this.dummy.position.set(this.tideBase[i].x, y, this.tideBase[i].z);
          this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
          this.foam.setMatrixAt(i, this.dummy.matrix);
        }
      }
    }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    if (this.signMat) { const si = Math.round((1.0 + this.game.gfx.night * 0.5) * 100) / 100; if (si !== this.lastSignI) { this.lastSignI = si; this.signMat.emissiveIntensity = si; } }
    if (this.wellUntil > this.elapsed) this.game.frameBlips.push({ x: 262, z: 640, color: '#7fe87f' });
    if (this.sorting) {
      this.shiftLeft -= dt;
      const nearCarousel = this.dist(CAROUSEL.x, CZ) < 3.2 && !this.game.player.vehicle;
      if (!nearCarousel) this.holdT = 0;
      if (this.game.input.pressed('KeyA')) this.selBelt = (this.selBelt + 3) % 4;
      if (this.game.input.pressed('KeyD')) this.selBelt = (this.selBelt + 1) % 4;
      if (nearCarousel && this.game.input.down('KeyE')) this.holdT += dt; else if (!this.game.input.down('KeyE')) this.holdT = 0;
      if (this.holdT >= 1) {
        this.holdT = 0;
        if (this.selBelt === this.targetBelt(this.bagDone)) {
          this.bagDone++;
          this.game.bus.emit('toast', { big: `BAG ${this.bagDone}/10`, small: `Sent to belt ${this.selBelt + 1}` });
          if (this.bagDone >= 10) { this.finishShift(true); return; }
        } else {
          this.game.bus.emit('toast', { big: 'WRONG BELT!', small: `Bag ${this.bagDone + 1} stays on the carousel` });
        }
      }
      this.pBody.textContent = nearCarousel
        ? `Bag ${Math.min(this.bagDone + 1, 10)}/10 - belt ${this.selBelt + 1} of 4 (A/D) - hold E ${this.holdT.toFixed(1)}/1.0 s - ${Math.ceil(this.shiftLeft)} s left`
        : `BACK TO THE CAROUSEL - ${Math.ceil(this.shiftLeft)} s left`;
      this.pFill.style.width = `${Math.min(100, this.holdT * 100)}%`;
      if (this.shiftLeft <= 0) { this.finishShift(false); return; }
      return;
    }
    if (this.loading) {
      this.loadLeft -= dt;
      if (this.loadLeft <= 0) { this.endLoad(false); return; }
      const body = `TIDE LOAD ${this.loadCount}/6 - ${Math.ceil(this.loadLeft)} s - tide ${this.tideLevel <= 0.35 ? 'LOW' : 'HIGH'}`;
      if (body !== this.lastLoadBody) { this.lastLoadBody = body; this.pBody.textContent = body; this.pFill.style.width = `${this.loadCount / 6 * 100}%`; }
      (this.game as any).interact?.offer({
        id: 'ferry-tide-load-crate', x: CX, y: 1, z: 439.5, r: 4.5, priority: 4, hold: 1.2,
        label: this.tideLevel <= 0.35 ? `Load crate ${this.loadCount + 1}/6` : 'Tide too high - wait for low water',
        act: () => this.loadCrate(),
      });
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; this.kioskHold = 0; return; }
    if (!this.open()) {
      this.hint.textContent = 'HAVOC BAY FERRY TERMINAL - CLOSED (05:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      this.kioskHold = 0;
      return;
    }
    (this.game as any).interact?.offer({
      id: 'ferry-tide-load-start', x: CX, y: 1, z: 439.5, r: 4.5, priority: 3,
      label: `Tide Load - ${PAY.petty} dollars - 6 crates, low tide only`,
      act: () => this.startLoad(),
    });
    const nearCarousel = this.dist(CAROUSEL.x, CZ) < 3.2;
    const nearKiosk = this.dist(KIOSK.x, KIOSK.z) < 2.6;
    const nearBoard = this.dist(BOARD.x - 1.2, BOARD.z) < 2.8;
    if (nearKiosk && this.game.input.down('KeyE')) {
      this.kioskHold += dt;
      this.hint.textContent = `HOLD E ${this.kioskHold.toFixed(1)}/4.0 s - SAILING PASS · 15 dollars`;
      this.hint.style.opacity = '1';
      if (this.kioskHold >= 4) {
        this.kioskHold = 0;
        if (this.game.player.cash < 15) this.game.bus.emit('toast', { big: 'NEED 15 DOLLARS', small: 'The kiosk screen flashes red' });
        else {
          this.game.bus.emit('cash', { amount: -15, reason: 'sailing pass' });
          this.game.player.health = Math.min(100, this.game.player.health + 10);
          this.wellUntil = this.elapsed + 300;
          this.game.bus.emit('toast', { big: 'SAILING PASS!', small: '+10 HP, travel-well for 5 min - pier berth blip on' });
        }
      }
    } else {
      this.kioskHold = 0;
      this.hint.textContent = nearCarousel ? 'E - Baggage shift · 5 min · 150-350 dollars'
        : nearKiosk ? 'Hold E 4 s - Sailing pass · 15 dollars · +10 HP' : nearBoard ? 'E - Coffee · 5 dollars · +10 HP' : '';
      this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    }
    if (!this.game.input.pressed('KeyE') || nearKiosk) return;
    if (nearCarousel) this.startShift();
    else if (nearBoard) {
      if (this.coffeeCd > 0) this.game.bus.emit('toast', { big: 'COFFEE RESTING', small: `Wait ${Math.ceil(this.coffeeCd)} s` });
      else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'The till says no' });
      else {
        this.game.bus.emit('cash', { amount: -5, reason: 'ferry coffee' });
        this.game.player.health = Math.min(100, this.game.player.health + 10);
        this.coffeeCd = 30;
        this.game.bus.emit('toast', { big: 'COFFEE!', small: '+10 HP - black, like the harbour at dawn' });
      }
    }
  }

  dispose() {
    this.disposed = true;
    if (this.loading) { this.loading = false; this.panel.style.display = 'none'; }
    this.game.gfx.scene.remove(this.pierGroup);
    this.pierGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !(o as any).userData?.prop) m.geometry.dispose(); });
    this.foam?.dispose();
    this.waterMat.dispose();
    for (const h of this.crateHandles) h.remove();
    this.crateHandles.length = 0;
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).ferryTerminal;
  }
}
