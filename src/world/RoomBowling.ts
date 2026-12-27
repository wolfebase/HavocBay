/**
 * S44 — Strike & Gutter: a 28 x 14 m walk-in bowling alley at block centre (-123, 123),
 * south door on the wall at z = 130 facing +z. Built on the Room / INTERIORS pattern
 * (id 'bowling'), so InteriorLife opens the door and portal-culls it. Inside: 3 lanes
 * 18.3 m long with gutters, 30 instanced pins, a ball-return rack with 6 balls, a lounge
 * with 4 tables, a scoreboard, 2 bowlers and 4 patrons. Real play: E at a lane starts a
 * 3-ball game - A/D aims, hold E to charge power and release to roll; a pin falls when
 * the ball passes within 0.35 m of it (falling pins knock neighbours). Strike pays 25
 * dollars, spare 50, three strikes in a row 100; E at the lounge buys a 12 dollar
 * drink restoring 25 HP. Open 10:00-01:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { inst, type InstHandle } from '../render/SharedInst';
import type { Vehicle } from '../entities/Vehicle';

const CX = -123, CZ = 123;
const W = 28, D = 14, FY = 0.18, H = 4.0, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD2 = 0x6e4c28, LANE = 0xc89858, GUT = 0x1c1e26, DARK = 0x23242a;
const RED = 0xc0283a, GOLD = 0xd9a83a, CREAM = 0xf2ead8, TEAL = 0x1f7a8a, PURPLE = 0x6a2f8a, STEEL = 0x8a9096;
const DRINK = 12, DRINK_HEAL = 25;
const LANE_Z = [-3.6, 0, 3.6];
const LANE_X0 = -9.15, LANE_X1 = 9.15;

interface PinState { x: number; z: number; lane: number; standing: boolean; fall: number; fallDir: number; }
interface Person { model: CharacterModel; phase: number; kind: 'bowler' | 'lounge' | 'patron'; lane: number; }

export class RoomBowling implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private patrons: CharacterModel[] = [];
  private pins: PinState[] = [];
  private pinMesh!: THREE.InstancedMesh;
  private ball!: THREE.Mesh;
  private ballReturn!: THREE.Mesh;
  private scoreCanvas = document.createElement('canvas');
  private scoreCtx: CanvasRenderingContext2D;
  private scoreTex: THREE.CanvasTexture;
  private phase: 'idle' | 'aim' | 'charge' | 'rolling' | 'sweep' | 'penalty' = 'idle';
  private chainPins = 0; private directPins = 0; private chainFrames = 0; private penaltyT = 0;
  private frontGlow: THREE.MeshStandardMaterial | null = null;
  private frontGeos: THREE.BufferGeometry[] = [];
  private streakLamp: THREE.Mesh | null = null;
  private laneLamp: THREE.Mesh | null = null;
  private frontInst: InstHandle[] = [];
  private streakActive = false; private streakT = 0; private streak = 0; private streakPot = 0; private streakLane = 1; private lastStreakHud = '';
  private parkedCar: Vehicle | null = null;
  private disposed = false;
  private lane = 1;
  private aim = 0;
  private power = 0;
  private wasE = false;
  private ballX = 0; private ballZ = 0; private ballSpeed = 0; private ballVz = 0;
  private rollT = 0;
  private frameBall = 1;
  private firstFallen = 0;
  private fallenThis = 0;
  private strikeStreak = 0;
  private score = 0;
  private balls = 0;
  private drinkPos = { x: CX + 11, z: CZ + 5.4 };
  private visible = false;
  private dummy = new THREE.Object3D();
  private sweepT = 0;

  constructor(private game: Game) {
    (game as any).bowling = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(18,10,8,.92);border:1px solid #d9a83a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,168,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1a12;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.scoreCanvas.width = 512; this.scoreCanvas.height = 128;
    this.scoreCtx = this.scoreCanvas.getContext('2d')!;
    this.scoreTex = new THREE.CanvasTexture(this.scoreCanvas);
    this.scoreTex.colorSpace = THREE.SRGBColorSpace;
    this.build();
    this.buildPeople();
    this.resetPins(true);
    this.drawScoreboard();
  }

  debug() {
    return { active: this.open(), visible: this.visible, balls: this.balls, score: this.score, streakActive: this.streakActive, streak: this.streak, streakPot: this.streakPot, streakT: +this.streakT.toFixed(1),
      phase: this.phase, lane: this.lane, aim: +this.aim.toFixed(2), power: +this.power.toFixed(2),
      chainPins: this.chainPins, chainFrames: this.chainFrames, penaltyT: +this.penaltyT.toFixed(1),
      pinsStanding: this.pins.filter((p) => p.standing).length, patrons: this.patrons.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    if (this.parkedCar && !this.parkedCar.destroyed && this.game.player.vehicle !== this.parkedCar) { try { this.game.removeVehicle(this.parkedCar); } catch { /* already gone */ } }
    this.parkedCar = null;
    for (const h of this.frontInst) h.remove(); this.frontInst.length = 0;
    this.streakLamp?.geometry.dispose(); this.streakLamp = null; this.laneLamp = null;
    for (const g of this.frontGeos) g.dispose(); this.frontGeos.length = 0;
    this.frontGlow?.dispose(); this.frontGlow = null;
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).bowling;
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 || h < 1; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'bowling-root'; this.game.gfx.scene.add(root);
    const r = new Room('Strike & Gutter', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // floor: dark carpet around the lanes, wood deck under the lanes
    for (let i = 0; i < 28; i++) for (let j = 0; j < 14; j++) {
      const u = -HW + 0.5 + i * 1.0, v = -HD + 0.5 + j * 1.0;
      const onLane = Math.abs(v) < 5.4 && Math.abs(u) < 10.2;
      k.box(this.X(u), FY, this.Z(v), 1.0, 0.02, 1.0, onLane ? WOOD2 : ((i + j) % 2 ? DARK : 0x2a2c34), 0, 0, 4);
    }
    // 3 lanes + gutters (lanes run along X, pins at the west end)
    for (let li = 0; li < 3; li++) {
      const z = this.Z(LANE_Z[li]);
      k.box(CX, FY + 0.03, z, LANE_X1 - LANE_X0, 0.04, 1.06, LANE, 0, 0, 5);
      for (const s of [-1, 1]) k.box(CX, FY + 0.03, z + s * 0.64, LANE_X1 - LANE_X0, 0.05, 0.22, GUT, 0, 0, 5);
      for (let x = -8.6; x <= 8.6; x += 2.15) k.box(this.X(x), FY + 0.055, z, 0.05, 0.005, 1.06, 0x8a6a3a, 0, 0, 5);
      k.box(this.X(-9.55), FY, z, 0.6, 0.1, 1.5, TEAL, 0, 0.8);
      k.box(this.X(9.55), FY, z, 0.6, 0.1, 1.5, PURPLE, 0, 0.8);
      r.solid(this.X(9.55), FY, z, 0.3, 0.06, 0.75);
    }
    // walls: west pin deck, sides, east wall with door gap at centre (south door below)
    k.box(this.X(-HW), FY, CZ, 0.15, H, D, 0x3a2e22);
    r.solid(this.X(-HW), FY, CZ, 0.08, H / 2, HD);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x3a2e22);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    // north wall: solid except a 2.2 m door gap at centre (door at z = 115, facing -z); south wall solid
    for (const [u, w] of [[-12.6, 5.2], [-5.5, 8.8], [5.5, 8.8], [12.6, 3.8]] as [number, number][]) {
      k.box(this.X(u), FY, this.Z(-HD), w, H, 0.15, 0x4a3a28);
      r.solid(this.X(u), FY, this.Z(-HD), w / 2, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 4, H - 2.55, 0.15, 0x4a3a28);
    r.solid(CX, FY + 2.55, this.Z(-HD), 2, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x4a3a28);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e0d0, true);
    for (const u of [-11, -5, 1, 7, 12]) for (const v of [-4.5, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.2);
    // pin deck backs + lane lamps
    for (let li = 0; li < 3; li++) { r.pendant(this.X(-9.2), FY + H, this.Z(LANE_Z[li]), 0.55, 0x14161c, 3.2); k.box(this.X(-10.2), FY, this.Z(LANE_Z[li]), 0.25, 2.6, 1.6, 0x14161c); }
    // ---- ball-return rack with 6 balls (east of the approach, north side) ----
    const rackX = this.X(11.4), rackZ = this.Z(-4.6);
    k.box(rackX, FY, rackZ, 2.6, 0.9, 1.2, STEEL);
    k.box(rackX, FY + 0.9, rackZ, 2.8, 0.06, 1.3, GOLD, 0, 1.0);
    const ballCols = [0x1a3a8a, 0xc0283a, 0x14161c, 0x1f7a3a, 0x6a2f8a, 0xd9a83a];
    for (let i = 0; i < 6; i++) k.lump(rackX - 1.05 + i * 0.42, FY + 0.93, rackZ, 0.19, 0.19, 0.19, ballCols[i], 0, 0.35);
    r.solid(rackX, FY, rackZ, 1.3, 0.45, 0.6);
    r.look(rackX, FY, rackZ + 1.2, Math.PI);
    // active ball (single mesh, hidden until a roll)
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 14, 10), mats.std({ color: 0x1a3a8a, roughness: 0.25, metalness: 0.4 }));
    this.ball.position.set(this.X(8.6), FY + 0.11, this.Z(0)); this.ball.visible = false; this.ball.name = 'bowling-ball';
    r.group.add(this.ball);
    // ball-return shuttle (slides under the lanes, shown while sweeping)
    this.ballReturn = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.12, 1.3), mats.std({ color: GOLD, roughness: 0.5, metalness: 0.5 }));
    this.ballReturn.position.set(this.X(-9.6), FY + 0.1, this.Z(0)); this.ballReturn.visible = false; this.ballReturn.name = 'ball-return';
    r.group.add(this.ballReturn);
    // ---- lounge: 4 tables + counter (east side) ----
    for (let i = 0; i < 4; i++) {
      const x = this.X(11.2 + (i % 2) * 2.4), z = this.Z(2.6 + Math.floor(i / 2) * 2.6);
      k.box(x, FY, z, 1.2, 0.05, 1.2, WOOD, 0, 0, 5);
      k.prism(x, FY, z, 0.06, 0.72, DARK, 6);
      for (const s of [-1, 1]) k.box(x + s * 0.45, FY, z + s * 0.45, 0.5, 0.45, 0.5, RED, 0, 0, 4);
      r.seat(x + 0.9, FY, z, -Math.PI / 2); r.seat(x - 0.9, FY, z, Math.PI / 2);
      r.solid(x, FY, z, 0.3, 0.4, 0.3);
    }
    k.box(this.drinkPos.x, FY, this.drinkPos.z, 3.4, 1.0, 0.9, TEAL);
    k.box(this.drinkPos.x, FY + 1.0, this.drinkPos.z, 3.6, 0.06, 1.0, GOLD, 0, 1.0);
    for (let i = 0; i < 4; i++) k.lump(this.drinkPos.x - 1.2 + i * 0.8, FY + 1.06, this.drinkPos.z, 0.12, 0.22, 0.12, [0xff7a3a, 0x7ae83a, 0xff5a8a, 0x7fe8ff][i], 0, 1.4);
    r.solid(this.drinkPos.x, FY, this.drinkPos.z, 1.7, 0.5, 0.45);
    r.look(this.drinkPos.x, FY, this.drinkPos.z - 1.3, Math.PI);
    // ---- scoreboard over the lounge + strike / gutter neon boards ----
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), mats.basic({ map: this.scoreTex }));
    board.position.set(this.X(11.6), FY + 2.6, this.Z(-HD) + 0.1); board.name = 'bowling-scoreboard';
    r.group.add(board);
    for (const [u, txt, col] of [[-6, 'STRIKE!', RED], [6, 'GUTTER', PURPLE]] as [number, string, number][]) {
      const t = canvasTex(256, 64, (g) => {
        g.fillStyle = '#14161c'; g.fillRect(0, 0, 256, 64);
        g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.shadowColor = '#ffffff'; g.shadowBlur = 12; g.fillStyle = '#ffe9a8'; g.fillText(txt, 128, 34);
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.55), new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 }));
      m.position.set(this.X(u), FY + 3.3, this.Z(-HD) + 0.1); m.name = 'bowling-neon';
      r.group.add(m);
    }
    // pin geometry: body + head merged, one instanced mesh for all 30 pins
    const body = new THREE.CylinderGeometry(0.055, 0.085, 0.36, 8).translate(0, 0.18, 0);
    const head = new THREE.SphereGeometry(0.07, 8, 6).scale(1, 0.8, 1).translate(0, 0.38, 0);
    const pinGeo = mergeGeometries([body, head])!;
    this.pinMesh = new THREE.InstancedMesh(pinGeo, mats.std({ color: 0xf4f0e8, roughness: 0.35 }), 30);
    this.pinMesh.name = 'bowling-pins'; this.pinMesh.castShadow = false;
    r.group.add(this.pinMesh);
    r.door('swing', CX, FY, this.Z(-HD) - 1, 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.drinkPos.x, y: FY, z: this.drinkPos.z - 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD) - 1, nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Strike')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0xa88a5e, false, 4);
    ex.flush(r.ext, 'bowling-shell', sharedDressMaterial(), 420, true);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xffd9a0, 'bowling-impostor'));
    this.buildFront();
  }

  /** Crown Heights stone front on the north wall: stone + green + glass + one unique gold emissive (4 materials), 3 merged meshes, 6 PropKit props, one parked car. Streak lamp climbs the gold score rail; lane lamp breathes on the same unique material. */
  private buildFront() {
    const r = this.room, FZ = this.Z(-HD) - 0.8;
    const stone = mats.std({ color: 0x9c8a74, roughness: 0.92 });
    const green = mats.std({ color: 0x1f6a4a, roughness: 0.75 });
    const glass = mats.std({ color: 0x9fd8e8, roughness: 0.08, metalness: 0.4, transparent: true, opacity: 0.28, depthWrite: false });
    this.frontGlow = mats.unique({ color: 0x201408, emissive: 0xffd23f, emissiveIntensity: 1.6, roughness: 0.4 });
    const part = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      list.push(new THREE.BoxGeometry(w, h, d).translate(x, y, z));
    };
    const stoneParts: THREE.BufferGeometry[] = [], greenParts: THREE.BufferGeometry[] = [], glassParts: THREE.BufferGeometry[] = [], glowParts: THREE.BufferGeometry[] = [];
    for (const s of [-1, 1]) { part(stoneParts, CX + s * 12.6, FY + 2.2, FZ, 0.7, 4.4, 0.5); part(stoneParts, CX + s * 12.6, FY + 4.85, FZ - 0.1, 0.5, 0.25, 0.3); }
    part(stoneParts, CX, FY + 4.4, FZ, 25.7, 0.5, 0.5); part(stoneParts, CX, FY + 0.25, FZ, 25.7, 0.5, 0.5);
    for (const u of [-8, -4, 4, 8]) part(stoneParts, this.X(u), FY + 2.2, FZ, 0.28, 4.2, 0.35);
    for (const s of [-1, 1]) part(stoneParts, CX + s * 1.25, FY + 1.5, FZ, 0.35, 3.0, 0.4);
    part(stoneParts, CX, FY + 3.1, FZ, 2.8, 0.3, 0.4);
    part(stoneParts, CX, FY + 2.95, FZ - 0.7, 17, 0.18, 1.8); part(stoneParts, CX - 7.5, FY + 2.5, FZ - 1.4, 0.15, 0.9, 0.15); part(stoneParts, CX + 7.5, FY + 2.5, FZ - 1.4, 0.15, 0.9, 0.15);
    for (const [x0, x1] of [[-12.3, -8.1], [-7.9, -4.1], [-3.9, -1.35], [1.35, 3.9], [4.1, 7.9], [8.1, 12.3]] as [number, number][])
      part(glassParts, this.X((x0 + x1) / 2), FY + 2.2, FZ, x1 - x0, 4.2, 0.05);
    for (const u of [-10.5, -6, -2, 2, 6, 10.5]) part(greenParts, this.X(u), FY + 4.15, FZ - 0.12, 2.2, 0.3, 0.14);
    part(glowParts, CX, FY + 4.85, FZ - 0.12, 25.7, 0.2, 0.2);
    part(glowParts, CX + 12.6, FY + 2.2, FZ - 0.35, 0.16, 4.2, 0.16);
    const flush = (list: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) return; this.frontGeos.push(geo);
      const m = new THREE.Mesh(geo, mat); m.name = name; m.castShadow = false; m.receiveShadow = true;
      m.matrixAutoUpdate = false; m.updateMatrix(); r.ext.add(m);
    };
    flush(stoneParts, stone, 'bowling-stone-front'); flush(greenParts, green, 'bowling-green-trim'); flush(glassParts, glass, 'bowling-glass'); flush(glowParts, this.frontGlow!, 'bowling-gold-glow');
    const lampGeo = new THREE.SphereGeometry(0.22, 12, 8);
    this.streakLamp = new THREE.Mesh(lampGeo, this.frontGlow!); this.streakLamp.name = 'bowling-streak-lamp';
    this.streakLamp.position.set(CX + 12.6, FY + 0.8, FZ - 0.35); r.ext.add(this.streakLamp);
    this.laneLamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 8), this.frontGlow!); this.laneLamp.name = 'bowling-lane-lamp';
    this.laneLamp.position.set(CX, FY + 3.5, FZ - 0.35); r.ext.add(this.laneLamp);
    this.frontGeos.push(this.laneLamp.geometry);
    for (let i = 0; i < 5; i++) this.frontInst.push(inst.add('sphere', { x: CX - 6.5 + i * 1.1, y: FY + 3.12, z: FZ - 0.7, sx: 0.14, sy: 0.22, sz: 0.14, color: 0xf4f0e8, owner: r.ext }));
    this.frontInst.push(inst.add('ring', { x: this.X(9.2), y: 0.05, z: this.Z(LANE_Z[1]), scale: 2.5, color: 0xffd23f, owner: r.ext }));
    props.add(r.ext, 'neon', { x: CX, y: 4.2, z: 115.2, rotY: Math.PI, text: 'BOWLING', color: 0xffd23f });
    props.add(r.ext, 'lamp', { x: CX + 11, z: 112.5, color: 0xffd98a });
    props.add(r.ext, 'floodlight', { x: CX - 11, z: 112.5, rotY: Math.PI, color: 0xfff0c0 });
    props.add(r.ext, 'stall', { x: CX + 8, z: 112, rotY: Math.PI, text: 'SNACKS', color: 0x1f6a4a });
    props.add(r.ext, 'desk', { x: CX - 8, z: 112, rotY: Math.PI, text: 'LANES', color: 0xd9a83a });
    props.add(r.ext, 'cones', { x: CX + 2, z: 112.8, rotY: Math.PI / 2, color: 0xf0621c });
    try { this.parkedCar = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 17, 0.9, 110.5), Math.PI / 2, 0x1f6a4a); this.parkedCar.input.handbrake = true; } catch { this.parkedCar = null; }
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit', kind: Person['kind'], lane = 0): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.18 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, lane });
    if (kind === 'patron') this.patrons.push(m);
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(9.2), this.Z(LANE_Z[0]), -Math.PI / 2, 'idle', 'bowler', 0);
    this.person(MODELS.woman, true, this.X(9.2), this.Z(LANE_Z[2]), -Math.PI / 2, 'idle', 'bowler', 2);
    this.person(MODELS.man, false, this.X(11.2), this.Z(2.6), -Math.PI / 2, 'sit', 'lounge');
    this.person(MODELS.woman, true, this.X(13.6), this.Z(5.2), Math.PI / 2, 'sit', 'lounge');
    this.person(MODELS.man, false, this.X(-6), this.Z(4.8), 0.4, 'idle', 'patron');
    this.person(MODELS.woman, true, this.X(-2), this.Z(-4.8), -0.3, 'idle', 'patron');
  }

  private resetPins(full: boolean) {
    if (full) this.pins = [];
    const rows: [number, number[]][] = [[-8.2, [-0.46, -0.15, 0.15, 0.46]], [-7.89, [-0.31, 0, 0.31]], [-7.58, [-0.15, 0.15]], [-7.27, [0]]];
    for (let li = 0; li < 3; li++) {
      for (const [dx, zs] of rows) for (const dz of zs) {
        const key = `${li}:${dx}:${dz}`;
        if (full || !this.pins.some((p) => p.lane === li && Math.abs(p.x - this.X(dx)) < 0.01 && Math.abs(p.z - this.Z(LANE_Z[li] + dz)) < 0.01)) {
          if (full) this.pins.push({ x: this.X(dx), z: this.Z(LANE_Z[li] + dz), lane: li, standing: true, fall: 0, fallDir: 1 });
        }
      }
    }
    this.updatePinMesh();
  }

  private updatePinMesh() {
    let i = 0;
    for (const p of this.pins) {
      this.dummy.position.set(p.x - (p.fall > 0 ? p.fall * 0.28 * p.fallDir : 0), FY + (p.fall > 0 ? 0.06 : 0), p.z);
      this.dummy.rotation.set(0, 0, p.fall > 0 ? -p.fall * Math.PI / 2 * p.fallDir : 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      this.pinMesh.setMatrixAt(i++, this.dummy.matrix);
    }
    this.pinMesh.count = i;
    this.pinMesh.instanceMatrix.needsUpdate = true;
  }

  private drawScoreboard() {
    const g = this.scoreCtx;
    g.fillStyle = '#10131a'; g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#ffd23f'; g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText('STRIKE & GUTTER', 18, 30);
    g.fillStyle = '#ffffff'; g.font = 'bold 24px Rajdhani, sans-serif';
    g.fillText(`SCORE ${this.score}  BALLS ${this.balls}  CHAIN ${this.chainFrames}/3`, 18, 72);
    g.fillText(this.phase === 'rolling' ? 'BALL ROLLING...' : this.phase === 'penalty' ? `LONE PIN - ${Math.ceil(this.penaltyT)}s` : this.phase === 'aim' || this.phase === 'charge' ? `AIM ${this.aim.toFixed(2)}  POWER ${Math.round(this.power * 100)}%` : 'CHAIN AT LEAST TWO PINS - OPEN 10:00 - 01:00', 18, 104);
    this.scoreTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'bowler') p.model.object.rotation.y = -Math.PI / 2 + Math.sin(t * 0.8 + p.phase) * 0.18;
      else if (p.kind === 'patron') p.model.object.rotation.y += Math.sin(t * 0.3 + p.phase) * 0.002;
    }
  }

  busy() { return this.streakActive; }
  private startStreak(lane: number) {
    if (this.streakActive || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'spare streak entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the streak`); return; }
    this.streakActive = true; this.streakT = 120; this.streak = 0; this.streakPot = 0; this.streakLane = lane;
    this.resetPins(true);
    this.game.bus.emit('toast', { big: 'SPARE STREAK', small: `120 s - hold to spare, pot doubles, bank before a gutter` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.X(9.2), 1, this.Z(LANE_Z[lane])) });
  }
  private spareFrame() {
    if (!this.streakActive || !this.open()) return;
    if (this.streak >= 2 && Math.random() < 0.3) {
      this.streakT = Math.max(0, this.streakT - 10); this.streak = 0;
      this.game.hud.toast('GUTTER BALL', 'Streak reset - 10 s lost, pot kept');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(this.X(9.2), 1, this.Z(LANE_Z[this.streakLane])) });
      return;
    }
    this.streak++;
    const inc = PAY.petty * Math.pow(2, Math.min(this.streak - 1, 5));
    this.streakPot += inc;
    this.resetPins(true);
    if (this.streak >= 6) {
      this.streak = 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean spares' });
      this.game.hud.toast('SIX CLEAN SPARES!', `+${PAY.job} dollars bonus - streak restarts, pot still bankable`);
    } else {
      this.game.hud.toast(`SPARE x${this.streak}!`, `+${inc} dollars to the pot - next spare doubles`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.X(9.2), 1, this.Z(LANE_Z[this.streakLane])) });
  }
  private bankStreak(reason: string) {
    if (!this.streakActive) return;
    this.streakActive = false;
    if (this.streakPot > 0) { this.game.bus.emit('cash', { amount: this.streakPot, reason: 'spare streak banked' }); this.game.hud.toast('STREAK BANKED', `+${this.streakPot} dollars - ${reason}`); }
    else this.game.hud.toast('STREAK OVER', reason);
    this.streak = 0; this.streakPot = 0;
  }
  private startGame(lane: number) {
    this.lane = lane; this.phase = 'aim'; this.aim = 0; this.power = 0; this.frameBall = 1; this.firstFallen = 0;
    this.strikeStreak = 0; this.score = 0; this.balls = 0; this.chainFrames = 0; this.penaltyT = 0;
    this.resetPins(true);
    this.pTitle.textContent = `TEN PIN - LANE ${lane + 1}`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: `LANE ${lane + 1}`, small: 'A/D to aim, hold E to charge, release to roll' });
    this.drawScoreboard();
  }

  private roll() {
    this.phase = 'rolling';
    this.ballX = this.X(8.6); this.ballZ = this.Z(LANE_Z[this.lane] + this.aim);
    this.ballSpeed = 4 + this.power * 11;
    this.ballVz = this.aim * 0.9;
    this.ball.position.set(this.ballX, FY + 0.11, this.ballZ);
    this.ball.visible = true;
    this.rollT = 0; this.fallenThis = 0; this.chainPins = 0; this.directPins = 0;
    this.balls++;
    this.pBody.textContent = `Ball ${this.balls} - power ${Math.round(this.power * 100)}%`;
    this.drawScoreboard();
  }

  private endBall() {
    this.ball.visible = false;
    this.phase = 'sweep'; this.sweepT = 0;
    this.ballReturn.visible = true;
    if (this.fallenThis >= 2 && this.chainPins >= 1) {
      this.chainFrames++; this.score += this.fallenThis;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ten pin chain frame' });
      if (this.chainFrames >= 3) {
        this.chainFrames = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'three chain frames' });
        this.game.bus.emit('toast', { big: 'THREE CHAIN FRAMES!', small: `Three in a row: +${PAY.job} dollars` });
      } else this.game.bus.emit('toast', { big: 'CHAIN FRAME!', small: `${this.fallenThis} pins, ${this.chainPins} in the chain - +${PAY.petty} dollars` });
    } else if (this.fallenThis === 1) {
      this.penaltyT = 10;
      this.game.bus.emit('toast', { big: 'LONE PIN', small: 'No chain - 10 s lockout' });
    } else if (this.fallenThis === 0) this.game.bus.emit('toast', { big: 'GUTTER BALL', small: 'Aim for the chain, not one pin' });
    else this.game.bus.emit('toast', { big: 'NO CHAIN', small: 'Pins hit one by one do not score - knock the next one' });
    this.drawScoreboard();
  }

  private updateRoll(dt: number) {
    this.rollT += dt;
    this.ballX -= this.ballSpeed * dt;
    this.ballZ += this.ballVz * dt;
    this.ballZ = THREE.MathUtils.clamp(this.ballZ, this.Z(LANE_Z[this.lane]) - 0.55, this.Z(LANE_Z[this.lane]) + 0.55);
    this.ball.position.set(this.ballX, FY + 0.11, this.ballZ);
    this.ball.rotation.x -= this.ballSpeed * dt / 0.11;
    for (const p of this.pins) {
      if (p.lane !== this.lane || !p.standing) continue;
      if (Math.hypot(this.ballX - p.x, this.ballZ - p.z) < 0.35) { p.standing = false; p.fall = 0.001; p.fallDir = 1; this.fallenThis++; this.directPins++; }
    }
    // falling pins knock their neighbours
    for (const p of this.pins) {
      if (p.lane !== this.lane || p.standing || p.fall <= 0 || p.fall >= 1) continue;
      for (const q of this.pins) {
        if (q.lane === this.lane && q.standing && Math.hypot(q.x - p.x, q.z - p.z) < 0.42) { q.standing = false; q.fall = 0.001; q.fallDir = q.x < p.x ? -1 : 1; this.fallenThis++; this.chainPins++; }
      }
    }
    let dirty = false;
    for (const p of this.pins) if (!p.standing && p.fall < 1) { p.fall = Math.min(1, p.fall + dt * 3.2); dirty = true; }
    if (dirty) this.updatePinMesh();
    if (this.ballX < LANE_X0 + 0.4 || this.rollT > 5) this.endBall();
  }

  private buyDrink() {
    if (this.game.player.cash < DRINK) { this.game.bus.emit('toast', { big: 'LOUNGE', small: `A drink is ${DRINK} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -DRINK, reason: 'bowling drink' });
    this.game.player.health = Math.min(100, this.game.player.health + DRINK_HEAL);
    this.game.bus.emit('toast', { big: 'DRINK DOWN', small: `+${DRINK_HEAL} HP - stay cool` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) > 300) { this.hint.style.opacity = '0'; return; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });
    if (this.frontGlow) this.frontGlow.emissiveIntensity = 1.3 + this.game.gfx.night * 0.9 + Math.sin(this.game.time * 3) * 0.35 + (this.streakActive ? Math.sin(this.game.time * 9) * 0.4 : 0);
    if (this.streakLamp) this.streakLamp.position.y = FY + 0.8 + (Math.min(this.streak, 6) / 6) * 3.4;
    if (this.streakActive) {
      this.streakT -= dt;
      if (this.streakT <= 0) this.bankStreak('clock ran out');
      else if (this.game.player.vehicle || this.dist(this.X(9.2), this.Z(LANE_Z[this.streakLane])) > 12) this.bankStreak('you walked away');
      const hs = this.streakActive ? `SPARE STREAK x${this.streak} - pot ${this.streakPot} - ${Math.ceil(this.streakT)}s - hold to spare, or walk away to bank` : '';
      if (hs !== this.lastStreakHud) { this.lastStreakHud = hs; this.hint.textContent = hs; this.hint.style.opacity = hs ? '1' : '0'; }
      if (this.streakActive && this.dist(this.X(9.2), this.Z(LANE_Z[this.streakLane])) < 3.5 && !this.game.player.vehicle)
        (this.game as any).interact?.offer({ id: 'bowling-spare', x: this.X(9.2), y: 1, z: this.Z(LANE_Z[this.streakLane]), r: 3.5, priority: 5, hold: 1, label: `Hold to spare - streak x${this.streak}, pot ${this.streakPot} dollars`, act: () => this.spareFrame() });
      return;
    }
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.phase === 'rolling') { if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 600) { this.phase = 'idle'; this.ball.visible = false; } else this.updateRoll(dt); this.hint.style.opacity = '0'; return; }
    if (this.phase === 'sweep') {
      this.sweepT += dt;
      this.ballReturn.position.x = this.X(-9.6 + Math.sin(Math.min(1, this.sweepT / 0.8) * Math.PI) * 1.4);
      if (this.sweepT > 0.9) { this.ballReturn.visible = false; this.resetPins(true); this.phase = this.penaltyT > 0 ? 'penalty' : 'aim'; this.panel.style.display = 'block'; }
      this.hint.style.opacity = '0'; return;
    }
    if (this.phase === 'penalty') {
      this.penaltyT -= dt;
      this.pBody.textContent = `Lone pin - wait ${Math.ceil(Math.max(0, this.penaltyT))} s, then aim for a chain`;
      this.pFill.style.width = `${Math.max(0, this.penaltyT) / 10 * 100}%`;
      this.hint.style.opacity = '0';
      if (this.penaltyT <= 0) { this.phase = 'aim'; this.pTitle.textContent = `TEN PIN - LANE ${this.lane + 1}`; this.drawScoreboard(); }
      return;
    }
    if (this.phase === 'aim' || this.phase === 'charge') {
      if (Math.hypot(p.x - this.X(8.6), p.z - this.Z(LANE_Z[this.lane])) > 4 || this.game.player.vehicle || !this.open()) {
        this.phase = 'idle'; this.panel.style.display = 'none'; this.hint.style.opacity = '0'; return;
      }
      if (this.phase === 'aim') {
        if (this.game.input.down('KeyA')) this.aim = Math.max(-0.45, this.aim - dt * 0.9);
        if (this.game.input.down('KeyD')) this.aim = Math.max(-0.45, Math.min(0.45, this.aim + dt * 0.9));
        if (this.aim < -0.45) this.aim = -0.45;
        this.pBody.textContent = `Aim ${this.aim.toFixed(2)} (A/D) - hold E to charge, release to roll`;
        this.pFill.style.width = '0%';
        (this.game as any).interact?.offer({ id: 'bowling-roll', x: this.X(8.6), y: 1, z: this.Z(LANE_Z[this.lane]), r: 4, priority: 5, hold: 0.8,
          label: `Roll lane ${this.lane + 1} - chain the pins`, act: () => { if (this.phase === 'aim') { this.power = 0.85; this.roll(); } } });
        if (this.game.input.pressed('KeyE')) { this.phase = 'charge'; this.power = 0; }
      } else {
        this.power = Math.min(1, this.power + dt / 1.2);
        this.pBody.textContent = `Power ${Math.round(this.power * 100)}% - release E to roll`;
        this.pFill.style.width = `${this.power * 100}%`;
        if (this.wasE && !this.game.input.down('KeyE')) this.roll();
      }
      this.wasE = this.game.input.down('KeyE');
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 300 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'STRIKE & GUTTER - CLOSED (10:00-01:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearLane = -1;
    for (let li = 0; li < 3; li++) if (this.dist(this.X(9.2), this.Z(LANE_Z[li])) < 2.4) { nearLane = li; break; }
    const nearDrink = this.dist(this.drinkPos.x, this.drinkPos.z - 1.2) < 2.4;
    this.hint.textContent = nearLane >= 0 ? `SPARE STREAK - ${PAY.petty} dollars entry, 120 s` : nearDrink ? `E - Drink · ${DRINK} dollars · +${DRINK_HEAL} HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (nearLane >= 0) (this.game as any).interact?.offer({ id: 'bowling-lane', x: this.X(9.2), y: 1, z: this.Z(LANE_Z[nearLane]), r: 3, priority: 4, label: `Start Spare Streak lane ${nearLane + 1} - ${PAY.petty} dollars`, act: () => this.startStreak(nearLane) });
    else if (nearDrink) (this.game as any).interact?.offer({ id: 'bowling-drink', x: this.drinkPos.x, y: 1, z: this.drinkPos.z - 1.2, r: 3, priority: 4, label: `Drink - ${DRINK} dollars`, act: () => this.buyDrink() });
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDrink) this.buyDrink();
  }
}
