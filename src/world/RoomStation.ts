/**
 * S243 - Bayline Central Station: a 26 x 14 m walk-in rail terminal at block
 * centre (451, -287), north door at (451, -295) facing -z. Ticket hall with
 * 4 ticket desks and a live departure board, luggage carousel, cafe counter,
 * lost-property cage and a dispatch office behind glass. Outside, a 40 m
 * platform with shelter and a scripted shuttle train (the freight line's
 * entry point is a separate z=-428 track, so the shuttle is local).
 * DO: hold E 3 s at a desk for a 5-dollar ticket, board the next train for
 * a 90 s ride to the far platform; E at the dispatch desk for a 5-minute
 * dispatch shift (6 trains, platforms 1 / 2 / freight); E at the cafe for
 * a 6-dollar coffee (+10 HP). Open 05:00-24:00. Procedural only.
 * debug() for the show.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room } from './Interiors';
import { DressKit } from './DressKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 451, CZ = -287;
const X0 = 438, X1 = 464, Z0 = -294, Z1 = -280;
const W = 26, D = 14, FY = 0.18, H = 4.6;
const TEAL = 0x1a7a8a, NAVY = 0x1c3a5e, GOLD = 0xd9a83a, CREAM = 0xeef0ea, WOOD = 0x8a5f36, DARK = 0x2a3038, RED = 0xb03a2e;
const DESKS = [-9, -3, 3, 9].map((u) => ({ x: CX + u, z: Z0 + 1.6 }));
const DESTS = ['PALM FLATS', 'NEON STRIP', 'CROWN HEIGHTS', 'RUST DOCKS', 'SUNSET SHORE', 'FORTUNA BRIDGE', 'LARKIN FALLS', 'TIDEWATER'];
const TRACK_Z = -301.5, PLAT_Z = -298.5, TRAIN_MIN = 438, TRAIN_MAX = 476;
const PLAT_NAMES = ['PLATFORM 1', 'PLATFORM 2', 'FREIGHT'];
const SHIFT_LEN = 300;
const CAGE_X = X0 + 2.2, CAGE_Z = Z1 - 1.1;
const LOST: { desc: string; color: number }[] = [
  { desc: 'red umbrella', color: 0xd84a3a }, { desc: 'blue wallet', color: 0x3a6ad8 },
  { desc: 'gold watch', color: 0xd9a83a }, { desc: 'green scarf', color: 0x3aa86a },
  { desc: 'black phone', color: 0x22262e }, { desc: 'tan hat', color: 0xc8a06a },
];
const LOST_SPOTS: [number, number][] = [[438.9, -281.0], [440.2, -281.0], [441.5, -281.0], [438.9, -280.4], [440.2, -280.4], [441.5, -280.4]];

interface Person { m: CharacterModel; route: { x: number; z: number }[]; idx: number; speed: number; shown: boolean }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function bx(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex);
}
function trainGeometry(): THREE.BufferGeometry {
  const car = (ox: number, hex: number) => [
    bx(11, 0.5, 2.6, ox, 0.45, 0, 0x23272e), bx(10.4, 2.1, 2.5, ox, 1.8, 0, hex),
    bx(10.6, 0.3, 2.6, ox, 2.95, 0, 0xd9a419), bx(9.6, 0.7, 2.55, ox, 1.5, 0, 0xbfd8e4),
    bx(1.6, 0.35, 1.9, ox + 3.4, 0.3, 0, 0x171a1f), bx(1.6, 0.35, 1.9, ox - 3.4, 0.3, 0, 0x171a1f),
  ];
  return mergeGeometries([
    ...car(0, TEAL),
    bx(1.2, 0.8, 1.2, 5.9, 2.9, 0, 0x23272e), bx(0.25, 1.0, 1.0, 6.1, 1.5, 0, 0xffe9a0),
    ...car(-12, NAVY), ...car(-24, RED),
  ], false)!;
}

export class RoomStation implements System {
  private room!: Room;
  private hint: HTMLDivElement; private panel: HTMLDivElement;
  private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pFill: HTMLDivElement;
  private boardTex!: THREE.CanvasTexture; private boardCtx!: CanvasRenderingContext2D; private boardKey = -1;
  private people: Person[] = [];
  private bags!: THREE.InstancedMesh; private bagPhase = 0; private bagCols: THREE.Color[] = [];
  private trainGroup = new THREE.Group();
  private trainX = 380; private trainDir = 1; private trainDwell = 0;
  private trainState: 'away' | 'in' | 'dwell' | 'out' | 'riding' = 'away'; private trainTimer = 20;
  private glowMat = mats.uniqueBasic({ color: 0xffe9a0 });
  private propMat = mats.std({ roughness: 0.55, metalness: 0.1 });
  private vertexMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 });
  private trainVis = false; private headVis = false; private doorVis = false;
  private headMesh!: THREE.Mesh; private doorMesh!: THREE.Mesh;
  private lostShown = false; private searching = false; private searchLeft = 0; private lostTarget = 0; private boardLost = '';
  private hasTicket = false; private riding = false; private rideLeft = 0; private rideTo = TRAIN_MAX;
  private ticketHold = 0; private cafeCd = 0;
  private dispatching = false; private shiftLeft = 0; private trainDone = 0; private selPlat = 0; private holdT = 0;
  private targets: number[] = []; private elapsed = 0; private visible = false;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).station = this;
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
    bar.append(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build(); this.buildPeople(); this.buildTrain();
  }

  debug() {
    return { active: this.open() || this.dispatching || this.riding, visible: this.visible || this.trainGroup.visible,
      travellers: this.people.length, dispatching: this.dispatching, riding: this.riding, hasTicket: this.hasTicket,
      trains: this.trainDone, trainX: +this.trainX.toFixed(1), dwell: +this.trainDwell.toFixed(1), trainState: this.trainState,
      searching: this.searching, searchLeft: +this.searchLeft.toFixed(1), lost: this.boardLost, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private open() { return this.game.gfx.timeOfDay >= 5; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private person(female: boolean, x: number, y: number, z: number, yaw: number, staff = false): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(staff ? 'worker' : 'casual', female, () => 0.17 + this.people.length * 0.19));
    m.object.position.set(x, y, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'station-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Central Station', this.game.world, root, 0xc8ecff);
    this.room = r; const ex = new DressKit(1024); // one kit: hall, desks, shelter and platform flush as one mesh
    ex.box(CX, FY, CZ, W, 0.04, D, 0xd6d4cc);
    for (let x = X0 + 4; x < X1; x += 4) ex.boxC(x, FY + 0.05, CZ, 0.04, 0.005, D, 0xb4b2aa);
    for (const s of [-1, 1]) { // north wall with door gap (z 293.8-296.2)
      ex.box(CX + s * 8.6, FY, Z0, 8.8, H, 0.15, 0xe8e6e0); r.solid(CX + s * 8.6, FY, Z0, 4.4, H / 2, 0.08);
    }
    ex.box(CX, FY + 2.6, Z0, 2.4, H - 2.6, 0.15, 0xe8e6e0); r.solid(CX, FY + 2.6, Z0, 1.2, (H - 2.6) / 2, 0.08);
    ex.box(X1, FY, CZ, 0.15, H, D, 0xdfe4e8); r.solid(X1, FY, CZ, 0.08, H / 2, D / 2);
    ex.box(CX, FY, Z1, W, H, 0.15, 0xe8e6e0); r.solid(CX, FY, Z1, W / 2, H / 2, 0.08);
    ex.boxC(CX, FY + H, CZ, W, 0.04, D, 0xf4f2ee);
    for (let x = X0 + 0.6; x < X1 - 0.1; x += 0.6) ex.boxC(x, FY + H - 0.025, CZ, 0.025, 0.01, D, 0xc8c6c2);
    for (let z = Z0 + 0.6; z < Z1 - 0.1; z += 0.6) ex.boxC(CX, FY + H - 0.026, z, W, 0.01, 0.025, 0xc8c6c2);
    for (const u of [-9, -3, 3, 9]) for (const v of [-4, 4]) ex.boxC(CX + u, FY + H - 0.03, CZ + v, 1.6, 0.03, 0.8, 0xf4f8ff, 0, 0, 0, 1.0, 8);
    // outer skin (replaces roomShell, same kit): west wall plus skins offset outside the interior walls
    ex.box(X0 - 0.105, FY, CZ, 0.05, H, D, 0xb8b2a4); r.solid(X0 - 0.105, FY, CZ, 0.08, H / 2, D / 2);
    ex.box(X1 + 0.105, FY, CZ, 0.05, H, D, 0xb8b2a4);
    ex.box(CX, FY, Z1 + 0.105, W, H, 0.05, 0xb8b2a4);
    for (const s of [-1, 1]) ex.box(CX + s * 8.6, FY, Z0 - 0.105, 8.8, H, 0.05, 0xb8b2a4);
    ex.box(CX, FY + 2.6, Z0 - 0.105, 2.4, H - 2.6, 0.05, 0xb8b2a4);
    for (const d of DESKS) { // 4 ticket desks on the north wall
      ex.box(d.x, FY, d.z, 3.2, 1.05, 0.9, TEAL); ex.box(d.x, FY + 1.05, d.z, 3.4, 0.06, 1.0, DARK, 0, 0.8);
      ex.lump(d.x - 0.9, FY + 1.2, d.z, 0.22, 0.12, 0.14, 0x7fe8ff, 0, 1.6);
      ex.lump(d.x + 0.9, FY + 1.2, d.z, 0.2, 0.12, 0.14, 0xffd23f, 0, 1.4);
      r.solid(d.x, FY, d.z, 1.6, 0.55, 0.5); r.look(d.x, FY, d.z + 1.6, Math.PI);
    }
    // cafe counter (west) + lost-property cage (south-west)
    ex.box(X0 + 1.3, FY, Z0 + 3.4, 1.8, 1.05, 6.5, WOOD); ex.box(X0 + 1.3, FY + 1.05, Z0 + 3.4, 2.0, 0.07, 6.7, GOLD, 0, 0.8);
    for (let i = 0; i < 6; i++) ex.lump(X0 + 1.2, FY + 1.25, Z0 + 1.3 + i * 0.8, 0.09, 0.22, 0.09, i % 2 ? 0x8a4a22 : 0xe8e0d0, 0, 1.2);
    r.solid(X0 + 1.3, FY, Z0 + 3.4, 0.95, 0.55, 3.3); r.look(X0 + 2.7, FY, Z0 + 3.4, -Math.PI / 2);
    ex.box(X0 + 2.2, FY, Z1 - 1.1, 3.6, 2.2, 1.0, NAVY); ex.box(X0 + 2.2, FY + 2.2, Z1 - 1.1, 3.8, 0.08, 1.2, GOLD, 0, 0.6);
    for (let i = 0; i < 4; i++) ex.box(X0 + 1.1 + i * 0.8, FY + 1.0, Z1 - 1.6, 0.5, 0.5, 0.5, i % 2 ? 0x3aa86a : 0xd84a3a);
    r.solid(X0 + 2.2, FY, Z1 - 1.1, 1.8, 1.1, 0.5);
    // luggage carousel (south-east) + instanced bags
    ex.box(455, FY, Z1 - 1.6, 13, 0.7, 1.4, 0x39434e); ex.box(455, FY + 0.7, Z1 - 1.6, 13.2, 0.08, 1.5, 0x9aa4ac, 0, 0.5);
    for (let i = 0; i < 13; i++) ex.boxC(449 + i, FY + 0.82, Z1 - 1.6, 0.12, 0.02, 1.3, 0x6a7076);
    r.solid(455, FY, Z1 - 1.6, 6.6, 0.4, 0.75);
    // one InstancedMesh: 10 carousel bags + 6 lost-property items (zero-scaled until a search starts)
    this.bags = new THREE.InstancedMesh(new THREE.BoxGeometry(0.62, 0.46, 0.36), this.propMat, 10 + LOST.length);
    this.bags.name = 'station-bags';
    const cols = [0x8a5f36, 0x3a6ad8, 0xd84a3a, 0x3aa86a, 0x9a5ad8, 0xd9a83a, 0x22262e, 0xe8e0d0, 0x2a7a8a, 0xc86a2a];
    for (let i = 0; i < 10; i++) { this.bagCols.push(new THREE.Color(cols[i])); this.bags.setColorAt(i, this.bagCols[i]); }
    LOST.forEach((l, i) => { const c = new THREE.Color(l.color); this.bagCols.push(c); this.bags.setColorAt(10 + i, c); });
    if (this.bags.instanceColor) this.bags.instanceColor.needsUpdate = true;
    this.writeLost();
    r.group.add(this.bags);
    // dispatch office behind glass (east end) + dispatch desk
    ex.box(X1 - 1.2, FY, CZ, 0.15, H, D, 0xc8ccd2); r.solid(X1 - 1.2, FY, CZ, 0.08, H / 2, D / 2);
    ex.box(X1 - 1.2, FY, Z1 - 1.1, 2.2, 1.05, 1.4, DARK); ex.box(X1 - 1.2, FY + 1.05, Z1 - 1.1, 2.3, 0.06, 1.5, GOLD, 0, 0.8);
    ex.lump(X1 - 1.2, FY + 1.2, Z1 - 1.6, 0.3, 0.14, 0.2, 0x7fe8ff, 0, 1.8); r.solid(X1 - 1.2, FY, Z1 - 1.1, 1.1, 0.55, 0.75);
    r.glass(X1 - 1.1, FY + 0.4, CZ, 0.08, 3.2, 11);
    // benches (PropKit budget: 2 bench + neon + 2 lamp + floodlight = 6)
    for (const [x, z] of [[444, -285], [454, -285.5]] as [number, number][]) { props.add(r.group, 'bench', { x, y: FY, z, scale: 2.2 / 1.8 }); r.solid(x, FY, z, 1.1, 0.45, 0.35); r.seat(x, FY, z, Math.PI); }
    // departure board on the north wall (redrawn every 15 game-minutes)
    const bc = document.createElement('canvas'); bc.width = 1024; bc.height = 256;
    this.boardCtx = bc.getContext('2d')!;
    this.boardTex = new THREE.CanvasTexture(bc); this.boardTex.colorSpace = THREE.SRGBColorSpace; this.boardTex.anisotropy = 8;
    this.drawBoard();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(9, 2.25), new THREE.MeshStandardMaterial({ map: this.boardTex, emissiveMap: this.boardTex, emissive: 0xffffff, emissiveIntensity: 1.0 }));
    board.position.set(CX, FY + 3.3, Z0 + 0.12); board.name = 'station-board'; r.group.add(board);
    // platform + shelter in the same kit, so hall, desks, shelter and platform flush as one mesh
    ex.box(457, 0, PLAT_Z + 0.6, 50, 0.4, 3.2, 0x5a646e); // platform slab
    ex.box(457, 0.4, PLAT_Z + 2.15, 50.2, 0.05, 0.35, 0xffc93c); // yellow edge
    for (const ox of [-18, -6, 6, 18]) ex.prism(457 + ox, 0.4, PLAT_Z + 0.6, 0.09, 2.8, 0x2c333a, 6);
    ex.box(457, 3.2, PLAT_Z + 0.6, 38, 0.12, 2.4, RED, 0, 0.7); // shelter roof
    ex.box(457, 0.4, PLAT_Z + 0.6, 0.15, 0.05, 0.15, 0xffc93c, 0, 1.2); // light pool marker (glow)
    for (let x = 430; x <= 486; x += 4) ex.box(x, 0.15, TRACK_Z, 1.8, 0.08, 2.4, 0x4a3826);
    for (const dz of [-0.75, 0.75]) ex.box(458, 0.15, TRACK_Z + dz, 56, 0.12, 0.14, 0x9aa4ad);
    for (let x = 432; x <= 484; x += 12) { ex.prism(x, 0, PLAT_Z + 3.2, 0.12, 6, 0x3a4046, 6); ex.box(x, 5.9, PLAT_Z + 1.6, 0.3, 0.2, 3.2, 0x3a4046); }
    r.door('swing', CX, FY, Z0, 0, -1, 2.4, 2.5, this.vertexMat, TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(X0, FY, Z0), new THREE.Vector3(X1, FY + H, Z1),
      { x: DESKS[0].x, y: FY, z: DESKS[0].z + 1.6, yaw: Math.PI }, { x: CX, z: Z0, nx: 0, nz: -1, dist: 32 });
    const imp = new THREE.Mesh(new THREE.BoxGeometry(8, 2.4, 0.1).translate(CX, FY + 1.2 + 1.2, Z0 - 0.1), this.glowMat);
    imp.name = 'station-impostor'; r.impostor(imp);
    ex.flush(r.ext, 'station-static', this.vertexMat, 420, true);
    props.add(r.ext, 'neon', { x: 457, y: 4.4, z: PLAT_Z - 1.4, rotY: Math.PI, text: 'BAYLINE', color: 0x35e0ff });
    props.add(r.ext, 'lamp', { x: 445, z: PLAT_Z + 1.2 });
    props.add(r.ext, 'lamp', { x: 469, z: PLAT_Z + 1.2 });
    props.add(r.ext, 'floodlight', { x: 457, z: PLAT_Z + 2.6, rotY: Math.PI });
  }

  private writeLost() {
    LOST_SPOTS.forEach(([x, z], i) => {
      this.dummy.position.set(x, FY + 0.22, z); this.dummy.rotation.set(0, i * 0.4, 0);
      this.dummy.scale.set(this.lostShown ? 0.73 : 0, this.lostShown ? 0.7 : 0, this.lostShown ? 0.83 : 0);
      this.dummy.updateMatrix(); this.bags.setMatrixAt(10 + i, this.dummy.matrix);
    });
    this.bags.instanceMatrix.needsUpdate = true;
  }

  private buildTrain() {
    const mesh = new THREE.Mesh(trainGeometry(), this.vertexMat);
    mesh.castShadow = true; mesh.name = 'station-shuttle';
    this.headMesh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), this.glowMat);
    this.headMesh.position.set(6.35, 1.5, 0); this.trainGroup.add(this.headMesh);
    this.doorMesh = new THREE.Mesh(new THREE.BoxGeometry(0.9, 1.15, 0.08), this.glowMat);
    this.doorMesh.position.set(5.0, 1.3, 1.28); this.trainGroup.add(this.doorMesh);
    this.trainGroup.add(mesh); this.trainGroup.visible = false; this.game.gfx.scene.add(this.trainGroup);
  }

  private drawBoard() {
    const g = this.boardCtx, tod = this.game.gfx.timeOfDay;
    const slot = Math.floor(tod * 4); if (slot === this.boardKey) return;
    this.boardKey = slot;
    g.fillStyle = '#06121e'; g.fillRect(0, 0, 1024, 256);
    g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillStyle = '#7fe8ff'; g.fillText('DEPARTURES - BAYLINE CENTRAL', 28, 36);
    g.fillStyle = '#d9a83a'; g.fillText(`PLATFORM ${1 + (slot % 3)}`, 820, 36);
    g.fillStyle = '#9aa4ac'; g.fillText('DESTINATION', 28, 74); g.fillText('TIME', 620, 74); g.fillText('STATUS', 780, 74);
    for (let i = 0; i < 4; i++) {
      const hh = Math.floor(tod) + (i * 7 % 4), mm = (i * 13) % 60;
      g.fillStyle = i % 2 ? '#eaf8ff' : '#c8ecff'; g.fillText(DESTS[(slot * 3 + i * 5) % DESTS.length], 28, 122 + i * 28);
      g.fillText(`${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`, 620, 122 + i * 28);
      g.fillStyle = i === 0 ? '#7fe87f' : '#9aa4ac'; g.fillText(i === 0 ? 'BOARDING' : 'ON TIME', 780, 122 + i * 28);
    }
    g.fillStyle = '#d9a83a'; g.fillText(`LOST: ${this.boardLost || 'check the cage'}`, 28, 236);
    this.boardTex.needsUpdate = true;
  }

  private buildPeople() {
    for (const d of DESKS.slice(0, 2)) {
      const m = this.person(this.people.length % 2 === 1, d.x, FY, d.z + 1.6, Math.PI, true);
      this.people.push({ m, route: [{ x: d.x, z: d.z + 1.6 }], idx: 0, speed: 0, shown: false });
    }
    this.people.push({ m: this.person(false, X1 - 2.4, FY, CZ - 1, -Math.PI / 2, true), route: [{ x: X1 - 2.4, z: CZ - 1 }], idx: 0, speed: 0, shown: false });
    this.people.push({ m: this.person(true, X0 + 2.7, FY, Z0 + 3.4, -Math.PI / 2, true), route: [{ x: X0 + 2.7, z: Z0 + 3.4 }], idx: 0, speed: 0, shown: false });
    const loop = [{ x: 442, z: -285.5 }, { x: 458, z: -285.5 }, { x: 458, z: -290.5 }, { x: 442, z: -290.5 }];
    for (let i = 0; i < 6; i++) {
      const m = this.person(i % 2 === 1, loop[i % 4].x + (i > 3 ? 1 : 0), FY, loop[i % 4].z, 0);
      this.people.push({ m, route: loop, idx: i % 4, speed: 1.0 + i * 0.1, shown: false });
    }
  }

  private tickRoom(_t: number, dt: number) {
    if (Math.hypot(this.game.gfx.camera.position.x - CX, this.game.gfx.camera.position.z - CZ) > 200) return;
    const open = this.open(); this.drawBoard();
    this.bagPhase = (this.bagPhase + dt * 0.8) % 12;
    for (let i = 0; i < 10; i++) {
      this.dummy.position.set(449 + ((this.bagPhase + i * 1.2) % 12), FY + 0.98, Z1 - 1.6);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.bags.setMatrixAt(i, this.dummy.matrix);
    }
    this.writeLost();
    for (const p of this.people) {
      if (p.shown !== open) { p.shown = open; p.m.object.visible = open; }
      if (!open) continue;
      if (p.route.length >= 2) {
        const target = p.route[p.idx];
        const dx = target.x - p.m.object.position.x, dz = target.z - p.m.object.position.z;
        const d = Math.hypot(dx, dz);
        if (d < 0.3) p.idx = (p.idx + 1) % p.route.length;
        else { p.m.object.position.x += (dx / d) * p.speed * dt; p.m.object.position.z += (dz / d) * p.speed * dt; p.m.object.rotation.y = Math.atan2(dx, dz); p.m.play('walk', 0.1); }
      }
      p.m.update(dt);
    }
  }

  private startDispatch() {
    this.dispatching = true; this.shiftLeft = SHIFT_LEN; this.trainDone = 0; this.selPlat = 0; this.holdT = 0;
    this.targets = []; for (let i = 0; i < 6; i++) this.targets.push(Math.floor(Math.random() * 3));
    this.pTitle.textContent = 'DISPATCH SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'DISPATCH SHIFT STARTED', small: 'A/D pick a platform - hold E for 1 s to dispatch each train' });
  }

  private endDispatch(pay: boolean) {
    const was = this.dispatching; this.dispatching = false; this.panel.style.display = 'none';
    if (!was) return;
    if (pay) {
      const amt = 150 + Math.round(Math.random() * 150);
      this.game.bus.emit('cash', { amount: amt, reason: 'station dispatch shift' });
      this.game.bus.emit('toast', { big: 'DISPATCH COMPLETE', small: `All 6 trains dispatched - +${amt} dollars` });
    } else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The board goes dark - no pay' });
  }

  private horn() { try { (this.game as any).audio?.play('/assets/audio/oga/vehicle/car_pack/Car_Horn.ogg', { volume: 0.7, position: new THREE.Vector3(this.trainX, 1, TRACK_Z) }); } catch { /* no audio */ } }
  private updateTrain(dt: number) {
    if (Math.hypot(this.game.gfx.camera.position.x - this.trainX, this.game.gfx.camera.position.z - TRACK_Z) > 200) return;
    const s = this.trainState;
    if (s === 'away') { this.trainTimer -= dt; if (this.trainTimer <= 0) { this.trainState = 'in'; this.trainX = 386; this.trainDir = 1; this.horn(); } }
    else if (s === 'in') { this.trainX += 6 * dt; if (this.trainX >= 457) { this.trainX = 457; this.trainState = 'dwell'; this.trainDwell = 25; this.horn(); } }
    else if (s === 'dwell') { this.trainDwell -= dt; if (this.trainDwell <= 0) { this.trainState = 'out'; this.trainDir = 1; this.horn(); } }
    else if (s === 'out') { this.trainX += 6 * dt; if (this.trainX >= 512) { this.trainX = 380; this.trainState = 'away'; this.trainTimer = 134; } }
    else if (s === 'riding') this.trainX += this.trainDir * 1.4 * dt;
    const wantTrain = s !== 'away'; if (wantTrain !== this.trainVis) { this.trainVis = wantTrain; this.trainGroup.visible = wantTrain; }
    const wantHead = s === 'in' || s === 'out'; if (wantHead !== this.headVis) { this.headVis = wantHead; this.headMesh.visible = wantHead; }
    const wantDoor = s === 'dwell'; if (wantDoor !== this.doorVis) { this.doorVis = wantDoor; this.doorMesh.visible = wantDoor; }
    this.trainGroup.position.set(this.trainX, 0, TRACK_Z);
    this.trainGroup.rotation.y = this.trainDir > 0 ? 0 : Math.PI;
  }
  private startSearch() {
    if (!charge(this.game, PAY.petty, 'lost property search')) { this.game.bus.emit('toast', { big: 'NEED CASH', small: `${PAY.petty} dollars to search the cage` }); return; }
    this.searching = true; this.searchLeft = 90; this.lostTarget = Math.floor(Math.random() * LOST.length);
    this.boardLost = LOST[this.lostTarget].desc; this.boardKey = -1; this.drawBoard();
    this.lostShown = true; this.writeLost();
    this.game.bus.emit('toast', { big: 'LOST PROPERTY', small: `Find the ${this.boardLost} - 90 s` });
  }
  private pickItem(i: number) {
    if (!this.searching) return;
    if (i === this.lostTarget) { this.searching = false; this.lostShown = false; this.writeLost(); this.game.bus.emit('cash', { amount: PAY.job, reason: 'lost property found' }); this.game.bus.emit('toast', { big: 'FOUND IT', small: `The ${this.boardLost} - +${PAY.job} dollars` }); }
    else { this.searchLeft -= 15; this.game.bus.emit('toast', { big: 'WRONG ITEM', small: `${LOST[i].desc} is not yours - 15 s gone` }); }
  }

  update(dt: number) {
    this.elapsed += dt; this.cafeCd = Math.max(0, this.cafeCd - dt);
    this.visible = this.room.group.visible;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fe8ff' });
    this.updateTrain(dt);
    if (this.riding) {
      this.rideLeft -= dt;
      this.game.player.teleport(new THREE.Vector3(this.trainX, 1.2, TRACK_Z));
      this.game.player.facing = this.trainDir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if (this.rideLeft <= 0) {
        this.riding = false; this.game.player.frozen = false; this.trainState = 'away'; this.trainTimer = 134; this.trainX = 380;
        this.game.player.teleport(new THREE.Vector3(this.rideTo, 0.2, PLAT_Z));
        this.game.bus.emit('toast', { big: 'ARRIVED', small: 'Far platform - enjoy the ride' });
      }
      return;
    }
    if (this.dispatching) {
      this.shiftLeft -= dt;
      const nearDesk = this.dist(X1 - 1.2, Z1 - 1.1) < 3.4 && !this.game.player.vehicle;
      if (!nearDesk) this.holdT = 0;
      if (this.game.input.pressed('KeyA')) this.selPlat = (this.selPlat + 2) % 3;
      if (this.game.input.pressed('KeyD')) this.selPlat = (this.selPlat + 1) % 3;
      if (nearDesk && this.game.input.down('KeyE')) this.holdT += dt; else if (!this.game.input.down('KeyE')) this.holdT = 0;
      if (this.holdT >= 1) {
        this.holdT = 0;
        if (this.selPlat === this.targets[this.trainDone]) {
          this.trainDone++;
          this.game.bus.emit('toast', { big: `TRAIN ${this.trainDone}/6 DISPATCHED`, small: PLAT_NAMES[this.targets[this.trainDone - 1]] });
          if (this.trainDone >= 6) { this.endDispatch(true); return; }
        } else this.game.bus.emit('toast', { big: 'WRONG PLATFORM!', small: `Train ${this.trainDone + 1} stays on the board` });
      }
      this.pBody.textContent = nearDesk
        ? `Train ${Math.min(this.trainDone + 1, 6)}/6 - ${PLAT_NAMES[this.selPlat]} (A/D) - hold E ${this.holdT.toFixed(1)}/1.0 s - ${Math.ceil(this.shiftLeft)} s left`
        : `BACK TO THE DISPATCH DESK - ${Math.ceil(this.shiftLeft)} s left`;
      this.pFill.style.width = `${Math.min(100, this.holdT * 100)}%`;
      if (this.shiftLeft <= 0) { this.endDispatch(false); return; }
      return;
    }
    if (this.searching) {
      this.searchLeft -= dt;
      if (this.searchLeft <= 0) { this.searching = false; this.lostShown = false; this.writeLost(); this.game.bus.emit('toast', { big: 'SEARCH OVER', small: 'The cage closes - the item is still there' }); }
      else {
        this.hint.textContent = `FIND: ${this.boardLost} - ${Math.ceil(this.searchLeft)} s`; this.hint.style.opacity = '1';
        if (!this.game.player.vehicle) for (let i = 0; i < LOST.length; i++) {
          const [x, z] = LOST_SPOTS[i];
          (this.game as any).interact?.offer({ id: `station-lost-${i}`, x, y: FY + 1, z, r: 2.2, priority: 6, hold: 2, label: `Search: ${LOST[i].desc}`, act: () => this.pickItem(i) });
        }
      }
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; this.ticketHold = 0; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE CENTRAL - OPENS 05:00'; this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      this.ticketHold = 0; return;
    }
    if (this.dist(CAGE_X, CAGE_Z) < 3.5 && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({ id: 'station-lost-cage', x: CAGE_X, y: FY + 1, z: CAGE_Z, r: 3.5, priority: 5, label: `Lost Property search - ${PAY.petty} dollars`, act: () => this.startSearch() });
    }
    const desk = DESKS.find((d) => this.dist(d.x, d.z + 1.6) < 2.8) ?? null;
    const nearDispatch = this.dist(X1 - 1.2, Z1 - 1.1) < 3.2;
    const nearCafe = this.dist(X0 + 2.7, Z0 + 3.4) < 2.6;
    const nearPlat = this.dist(CX, PLAT_Z) < 3.4;
    if (desk && this.game.input.down('KeyE')) {
      this.ticketHold += dt;
      this.hint.textContent = `HOLD E ${this.ticketHold.toFixed(1)}/3.0 s - TICKET · 5 dollars`;
      this.hint.style.opacity = '1';
      if (this.ticketHold >= 3) {
        this.ticketHold = 0;
        if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'The clerk slides the ticket back' });
        else if (this.hasTicket) this.game.bus.emit('toast', { big: 'TICKET KEPT', small: 'You already have a valid ticket' });
        else { this.game.bus.emit('cash', { amount: -5, reason: 'station ticket' }); this.hasTicket = true; this.game.bus.emit('toast', { big: 'TICKET ISSUED', small: 'Board the next train at the platform' }); }
      }
    } else {
      this.ticketHold = 0;
      this.hint.textContent = desk ? 'Hold E 3 s - Ticket · 5 dollars'
        : nearPlat ? (this.hasTicket && this.trainDwell > 0 ? 'E - Board the train (90 s ride)' : this.hasTicket ? 'TICKET KEPT - WAIT FOR THE TRAIN' : 'NO TICKET - BUY ONE AT A DESK')
        : nearDispatch ? 'E - Dispatch shift · 5 min · 150-300 dollars'
        : nearCafe ? (this.cafeCd > 0 ? 'CAFE - BACK IN A MOMENT' : 'E - Coffee · 6 dollars · +10 HP') : '';
      this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    }
    if (!this.game.input.pressed('KeyE') || desk) return;
    if (nearPlat && this.hasTicket && this.trainDwell > 0) {
      this.hasTicket = false; this.riding = true; this.rideLeft = 90;
      this.rideTo = this.trainX <= TRAIN_MIN + 0.5 ? TRAIN_MAX : TRAIN_MIN;
      this.trainDir = this.rideTo > this.trainX ? 1 : -1; this.trainState = 'riding'; this.trainDwell = 0;
      this.game.player.frozen = true;
      this.game.bus.emit('toast', { big: 'ALL ABOARD', small: `90 s ride to the far platform` });
    } else if (nearDispatch) this.startDispatch();
    else if (nearCafe && this.cafeCd <= 0) {
      if (this.game.player.cash < 6) this.game.bus.emit('toast', { big: 'NEED 6 DOLLARS', small: 'The barista sighs' });
      else { this.game.bus.emit('cash', { amount: -6, reason: 'station coffee' }); this.game.player.health = Math.min(100, this.game.player.health + 10); this.cafeCd = 30; this.game.bus.emit('toast', { big: 'STATION COFFEE', small: '+10 HP' }); }
    }
  }
}
