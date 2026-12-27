/**
 * S157 - Bayline Billiards Hall: 22 x 14 m walk-in hall at (-117, -559), south door (-117, -553)
 * facing +z, Room pattern id 'billiards'. 4 pool + 1 snooker tables with 2D ball physics,
 * cue rack, chalk shelf, scoreboard, drinks counter; 2 house players, 1 referee, 8 league
 * players. E at a table: 10 dollar game - A/D aim, hold E charge, release strike; 3 potted
 * in one visit pays 50-120, cue potted is a foul. Chalk 5 dollars (+10 HP, finer aim 10 min),
 * drink 8 dollars (+20 HP). Open 15:00-24:00. Procedural build, no assets.
 * Written with a north door; turnRoom() turns it round, so player positions go through turned().
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { turnRoom, turned } from './RoomTurn';
import { canvasTex, tint } from './Materials';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -117, CZ = -559;
const W = 22, D = 14, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x6b4a2a, WOOD_D = 0x45301a, FELT = 0x1f6b3a, FELT_S = 0x14532e, PALE = 0xe8ddc4;
const GOLD = 0xd8a23a, RED = 0x9a3030, BLUE = 0x2a5a9a, IVORY = 0xf2ead8, BLACK = 0x181818;
const STAKE = 10, CHALK_COST = 5, DRINK_COST = 8;
const _cueUp = new THREE.Vector3(0, 1, 0);
const _cueDir = new THREE.Vector3(1, 0, 0);
const BALL_R = 0.0285, TOP = 0.78;

interface TableDef { x: number; z: number; hw: number; hd: number; snooker: boolean; spot: { x: number; z: number }; }
interface Ball { lx: number; lz: number; vx: number; vz: number; potted: boolean; color: number; }
interface Person { model: CharacterModel; phase: number; kind: 'house' | 'ref' | 'league'; }

export class RoomBilliards implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private furnMat!: THREE.MeshStandardMaterial;
  private kitParts: THREE.BufferGeometry[] = [];
  private peopleAwake = false;
  private people: Person[] = [];
  private tables: TableDef[] = [];
  private racks: Ball[][] = [];
  private ballMesh!: THREE.InstancedMesh;
  private cueMesh!: THREE.Mesh;
  private chalkPos = { x: CX - 8.4, z: CZ + 5.4 };
  private drinkPos = { x: CX + 9.2, z: CZ + 4.4 };
  private mode: 'none' | 'aim' | 'roll' = 'none';
  private cur = 0;
  private aim = 0;
  private power = 0;
  private powerDir = 1;
  private charging = false;
  private wasDown = false;
  private potted = 0;
  private startX = 0;
  private startZ = 0;
  private chalkUntil = 0;
  private drinkReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private root!: THREE.Group;
  private hallMat!: THREE.MeshStandardMaterial;
  private streakMat!: THREE.MeshBasicMaterial;
  private streakLamp!: THREE.Mesh;
  private frontRing!: InstHandle;
  private parkedCar: Vehicle | null = null;
  private streak = false;
  private streakTi = 0;
  private streakLeft = 0;
  private streakCount = 0;
  private streakPot = 0;
  private lastStreakBody = '';

  constructor(private game: Game) {
    (game as any).billiards = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(16,24,14,.94);border:1px solid #d8a23a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,162,58,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#1f6b3a,#f4d47a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#1a2416;border:1px solid #d8a23a;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
    turnRoom(this.room, CX, CZ);
    // World-space dress after the half turn: door lands at (-117, -552), the show
    // camera at (-117, -576) sees the north wall, i.e. local +z. One ring, one car.
    this.frontRing = inst.add('ring', { x: CX, y: 0.05, z: CZ + 7, scale: 2.6, color: GOLD, owner: this.root });
    this.parkedCar = this.game.spawnVehicle('sedan', new THREE.Vector3(-138, 0.9, -566.5), Math.PI / 2, 0x2a6fd8);
    this.parkedCar.input.handbrake = true;
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, players: this.people.length, potting: this.potted, mode: this.mode, table: this.mode === 'none' ? -1 : this.cur, power: +this.power.toFixed(2), aim: +this.aim.toFixed(2), chalkBonus: this.game.time < this.chalkUntil, drinkReady: this.game.time < this.drinkReady, tod: +this.game.gfx.timeOfDay.toFixed(2), streak: this.streak, streakCount: this.streakCount, streakPot: this.streakPot, streakLeft: Math.max(0, Math.ceil(this.streakLeft)) };
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { return this.game.gfx.timeOfDay >= 15; }
  private dist(x: number, z: number) { const p = turned(this.game.player.position, CX, CZ); return Math.hypot(p.x - x, p.z - z); }
  private chalkBonus() { return this.game.time < this.chalkUntil; }
  private addBox(x: number, y: number, z: number, w: number, h: number, d: number, color: number) {
    const g = tint(new THREE.BoxGeometry(w, h, d).translate(x, y, z), color); this.kitParts.push(g);
  }
  private addCyl(x: number, y: number, z: number, rt: number, rb: number, h: number, color: number, roll = 0, segs = 10) {
    const g = tint(new THREE.CylinderGeometry(rt, rb, h, segs), color);
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, roll)), new THREE.Vector3(1, 1, 1)));
    this.kitParts.push(g);
  }
  private pendantKit(r: Room, x: number, top: number, z: number, drop: number) {
    this.addBox(x, top - drop / 2, z, 0.015, drop, 0.015, 0x1a1a1c);
    this.addCyl(x, top - drop - 0.22, z, 0.05, 0.18, 0.22, WOOD_D);
    this.addCyl(x, top - drop - 0.3, z, 0.08, 0.08, 0.04, 0xfff0d0, 0, 8);
    r.lamp(x, top - drop - 0.3, z, 3.6);
  }
  private flushKit(r: Room) {
    if (!this.kitParts.length) return;
    const geo = mergeGeometries(this.kitParts, false);
    this.kitParts.forEach((g) => g.dispose()); this.kitParts.length = 0;
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.furnMat);
    mesh.name = 'billiards-kit'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false;
    r.group.add(mesh);
  }
  private build() {
    this.furnMat = mats.unique({ vertexColors: true, roughness: 0.65, metalness: 0.05 });
    const root = new THREE.Group(); root.name = 'billiards-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Billiards', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x5a4226 : 0x6e5233, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PALE); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.5), FY, this.Z(-HD), 5.5, H, 0.15, PALE);
      r.solid(this.X(s * 5.5), FY, this.Z(-HD), 2.75, H / 2, 0.08);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, PALE);
    r.solid(CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'billiards-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xffe0a0, 'billiards-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e0, true);
    for (const [u, v] of [[-7.6, -3.6], [-3.9, -3.6], [2.2, -3.6], [-7.6, 3.6], [-3.9, 3.6], [7.5, -3.5], [7.5, 4.4]] as [number, number][])
      if (v === -3.5 || v === 4.4 && u === 7.5) { this.addBox(this.X(u), FY + H - 0.03, this.Z(v), 1.4, 0.03, 4.2, 0xf4f8ff); r.lamp(this.X(u), FY + H - 0.1, this.Z(v), 4.2); }
      else this.pendantKit(r, this.X(u), FY + H, this.Z(v), 0.55);
    this.buildTables(r);
    this.buildRack(r);
    this.buildChalkShelf(r);
    this.buildScoreboard(r);
    this.buildDrinks(r);
    this.buildFront(r);
    this.flushKit(r);
    this.buildLamps(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xd8a23a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.drinkPos.x, y: FY, z: this.drinkPos.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Billiards@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0x3f6a52, true, 1);
    ex.flush(r.ext, 'billiards-shell', sharedDressMaterial(), 420, true);
    // Front dress, local +z side: turnRoom maps it to the north wall the show
    // camera faces. Five PropKit props, door lane left clear.
    props.add(root, 'neon', { x: CX, y: FY + H + 0.62, z: this.Z(HD) + 0.12, text: 'BILLIARDS', color: GOLD });
    props.add(root, 'lamp', { x: this.X(-8), z: this.Z(HD) + 1.4 });
    props.add(root, 'floodlight', { x: this.X(-6), z: this.Z(HD) + 1.4, rotY: Math.PI / 2 });
    props.add(root, 'desk', { x: this.X(6), z: this.Z(HD) + 1.4, text: 'BANK' });
    props.add(root, 'cones', { x: this.X(-10.5), z: this.Z(HD) + 1.4 });
    const signTex = canvasTex(900, 80, (g) => {
      g.fillStyle = '#120c04'; g.fillRect(0, 0, 900, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#f4d47a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('BAYLINE BILLIARDS HALL', 450, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10.5, 0.95), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'billiards-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }
  /** Stone hall front on the local +z wall (north after the turn) plus a green-felt display table on the kerb strip. Merged into the one furn mesh. */
  private buildFront(r: Room) {
    const z = this.Z(HD) + 0.08;
    this.addBox(CX, FY + 1.7, z, 14, 3.4, 0.12, 0x8d8578);
    this.addBox(CX, FY + 3.38, z + 0.04, 14.4, 0.14, 0.2, GOLD);
    this.addBox(CX, FY + 0.06, z + 0.04, 14.4, 0.12, 0.2, GOLD);
    for (const s of [-1, 1]) {
      this.addBox(this.X(s * 6.8), FY + 1.7, z + 0.05, 0.5, 3.4, 0.16, 0x7a7264);
      this.addBox(this.X(s * 3.4), FY + 2.9, z + 0.05, 0.3, 0.5, 0.16, 0x7a7264);
      this.addBox(this.X(s * 3.4), FY + 0.5, z + 0.05, 0.3, 0.5, 0.16, 0x7a7264);
    }
    const tx = this.X(4.5), tz = this.Z(HD) + 1.15;
    for (const dx of [-1.05, 1.05]) for (const dz of [-0.55, 0.55]) this.addBox(tx + dx, FY + TOP / 2, tz + dz, 0.12, TOP, 0.12, WOOD_D);
    this.addBox(tx, FY + TOP - 0.07, tz, 2.4, 0.14, 1.4, WOOD);
    this.addBox(tx, FY + TOP - 0.01, tz, 2.16, 0.02, 1.16, FELT);
    this.addBox(tx, FY + TOP + 0.03, tz - 0.62, 2.4, 0.08, 0.08, WOOD);
    this.addBox(tx, FY + TOP + 0.03, tz + 0.62, 2.4, 0.08, 0.08, WOOD);
    this.addBox(tx - 1.14, FY + TOP + 0.03, tz, 0.08, 0.08, 1.4, WOOD);
    this.addBox(tx + 1.14, FY + TOP + 0.03, tz, 0.08, 0.08, 1.4, WOOD);
    r.look(tx, FY, tz + 1.2, 0);
  }

  /** Hall lamp breathes on one unique emissive material; the streak lamp climbs the first table's front rail during a visit. */
  private buildLamps(r: Room) {
    this.hallMat = mats.unique({ color: 0xffd27a, emissive: 0xffb830, emissiveIntensity: 0.8, roughness: 0.3 });
    const lamp = new THREE.Group();
    lamp.position.set(CX, FY + H - 0.15, CZ);
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.35, 6), mats.std({ color: 0x222222, roughness: 0.8 }));
    cord.position.y = 0.18;
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.28, 14, 1, true), mats.std({ color: GOLD, roughness: 0.35, metalness: 0.7 }));
    shade.position.y = -0.08; shade.castShadow = false;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), this.hallMat);
    bulb.position.y = -0.22; bulb.castShadow = false;
    lamp.add(cord, shade, bulb); r.group.add(lamp);
    this.streakMat = mats.uniqueBasic({ color: 0xffd23f });
    this.streakLamp = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), this.streakMat);
    this.streakLamp.visible = false; this.streakLamp.castShadow = false; this.streakLamp.name = 'billiards-streak-lamp';
    r.group.add(this.streakLamp);
  }

  private buildTables(r: Room) {
    const defs: [number, number, number, number, boolean][] = [
      [-7.6, -3.6, 1.15, 0.575, false], [-3.9, -3.6, 1.15, 0.575, false], [2.2, -3.6, 1.7, 0.85, true],
      [-7.6, 3.6, 1.15, 0.575, false], [-3.9, 3.6, 1.15, 0.575, false],
    ];
    for (const [u, v, hw, hd, snooker] of defs) {
      const x = this.X(u), z = this.Z(v);
      for (const dx of [-hw + 0.12, hw - 0.12]) for (const dz of [-hd + 0.12, hd - 0.12])
        this.addBox(x + dx, FY + TOP / 2, z + dz, 0.12, TOP, 0.12, WOOD_D);
      this.addBox(x, FY + TOP - 0.07, z, hw * 2 + 0.24, 0.14, hd * 2 + 0.24, WOOD);
      this.addBox(x, FY + TOP - 0.01, z, hw * 2, 0.02, hd * 2, snooker ? FELT_S : FELT);
      for (const s of [-1, 1]) {
        this.addBox(x, FY + TOP + 0.03, z + s * (hd + 0.04), hw * 2 + 0.2, 0.1, 0.08, WOOD);
        this.addBox(x + s * (hw + 0.04), FY + TOP + 0.03, z, 0.08, 0.1, hd * 2 + 0.2, WOOD);
      }
      for (const px of [-hw, 0, hw]) for (const pz of [-hd, hd]) this.addBox(x + px, FY + TOP + 0.0125, z + pz, 0.18, 0.045, 0.18, BLACK);
      r.solid(x, FY, z, hw + 0.12, TOP / 2, hd + 0.12);
      r.look(x, FY, z + hd + 0.9, Math.PI);
      this.tables.push({ x, z, hw, hd, snooker, spot: { x, z: z + hd + 0.95 } });
    }
    const colors = [IVORY, RED, BLUE, 0xf2d03a, 0x6a4a9a, 0x2a9a6a, 0x9a5a20, 0x4a2a7a];
    this.ballMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(BALL_R, 12, 8),
      mats.std({ roughness: 0.25, metalness: 0.1 }), 45);
    this.ballMesh.name = 'billiards-balls';
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    let i = 0;
    for (const t of this.tables) {
      const balls: Ball[] = [{ lx: -t.hw + 0.32, lz: 0, vx: 0, vz: 0, potted: false, color: IVORY }];
      for (let row = 0; row < 3; row++) for (let j = 0; j <= row; j++)
        balls.push({ lx: t.hw * 0.42 + row * 0.07, lz: (j - row / 2) * 0.07, vx: 0, vz: 0, potted: false, color: colors[(row * 3 + j) % colors.length] });
      this.racks.push(balls);
      for (const b of balls) {
        dummy.position.set(t.x + b.lx, FY + TOP + 0.03, t.z + b.lz); dummy.updateMatrix();
        this.ballMesh.setMatrixAt(i, dummy.matrix); this.ballMesh.setColorAt(i, col.setHex(b.color)); i++;
      }
    }
    this.ballMesh.instanceMatrix.needsUpdate = true;
    if (this.ballMesh.instanceColor) this.ballMesh.instanceColor.needsUpdate = true;
    r.group.add(this.ballMesh);
    this.cueMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.017, 1.45, 8),
      mats.std({ color: 0xc8a86a, roughness: 0.4 }));
    this.cueMesh.visible = false; this.cueMesh.name = 'billiards-cue'; r.group.add(this.cueMesh);
  }
  private buildRack(r: Room) {
    const x = this.X(-HW + 0.18), z = this.Z(0);
    this.addBox(x, FY + 1.15, z, 0.12, 0.1, 5.6, WOOD_D);
    this.addBox(x, FY + 0.74, z, 0.12, 0.08, 5.6, WOOD_D);
    this.addBox(x, FY + 0.7, z, 0.12, 1.4, 5.8, WOOD);
    for (let i = 0; i < 8; i++) this.addCyl(x + 0.09, FY + 1.15, z - 2.4 + i * 0.68, 0.011, 0.017, 1.45, 0xc8a86a, -0.28, 6);
    r.solid(x, FY, z, 0.12, 0.7, 2.9);
    r.look(x + 1.0, FY, z, Math.PI / 2);
  }
  private buildChalkShelf(r: Room) {
    const x = this.chalkPos.x, z = this.chalkPos.z;
    this.addBox(x, FY + 0.045, z, 2.6, 0.09, 1.0, WOOD);
    for (const dx of [-1.2, 1.2]) for (const dz of [-0.4, 0.4]) this.addBox(x + dx, FY + 0.39, z + dz, 0.09, 0.78, 0.09, WOOD_D);
    for (let i = 0; i < 6; i++) this.addBox(x - 1.1 + i * 0.44, FY + 0.15, z, 0.18, 0.12, 0.18, [BLUE, RED, GOLD, FELT, PALE, 0x9a5a20][i]);
    this.addBox(x, FY + 1.03, z - 0.52, 2.4, 0.06, 0.05, WOOD_D);
    r.solid(x, FY, z, 1.3, 0.45, 0.5);
    r.look(x, FY, z - 1.1, 0);
  }
  private buildScoreboard(r: Room) {
    const x = this.X(6.4), z = this.Z(-HD + 0.12);
    this.addBox(x, FY + 1.9 + 0.55, z, 4.2, 1.1, 0.08, WOOD_D);
    this.addBox(x, FY + 1.9 + 0.45, z + 0.05, 3.8, 0.9, 0.03, PALE);
    for (let i = 0; i < 5; i++) this.addBox(x - 1.5 + i * 0.75, FY + 1.9 + 0.275, z + 0.07, 0.4, 0.55, 0.02, i % 2 ? GOLD : FELT);
    r.look(x, FY, z + 1.1, 0);
  }
  private buildDrinks(r: Room) {
    const x = this.drinkPos.x, z = this.drinkPos.z;
    this.addBox(x, FY + 0.045, z, 1.0, 0.09, 3.4, WOOD);
    for (const dz of [-1.55, 1.55]) this.addBox(x, FY + 0.425, z + dz, 0.09, 0.85, 0.09, WOOD_D);
    for (let i = 0; i < 5; i++) this.addCyl(x - 0.28, FY + 0.25, z - 1.3 + i * 0.65, 0.07, 0.07, 0.32, [RED, GOLD, FELT, BLUE, PALE][i], 0, 6);
    this.addBox(x - 0.3, FY + 0.24, z, 0.55, 0.3, 0.55, 0x9aa2a8);
    r.solid(x, FY, z, 0.5, 0.45, 1.7);
    r.look(x - 1.1, FY, z, -Math.PI / 2);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']) {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.17 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
  }
  private buildPeople() {
    this.person(MODELS.man, false, this.X(-7.6), this.Z(-2.2), Math.PI, 'house');
    this.person(MODELS.woman, true, this.X(2.2), this.Z(-2.2), Math.PI, 'house');
    this.person(MODELS.man, false, this.X(7.2), this.Z(0), -Math.PI / 2, 'ref');
    const spots: [number, number][] = [[-7.6, -4.9], [-3.9, -4.9], [-7.6, 5.0], [-3.9, 5.0], [-5.8, -0.6], [-5.8, 0.6], [0.2, -4.9], [0.2, 5.0]];
    spots.forEach(([u, v], i) => this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, this.X(u), this.Z(v), v < 0 ? Math.PI : 0, 'league'));
  }

  private tickRoom(t: number, dt: number) {
    const dx = this.game.player.position.x - CX, dz = this.game.player.position.z - CZ, d2 = dx * dx + dz * dz;
    if (!this.peopleAwake && d2 < 160 * 160) this.peopleAwake = true;
    else if (this.peopleAwake && d2 > 200 * 200) {
      this.peopleAwake = false;
      for (const p of this.people) if (p.model.object.visible) p.model.object.visible = false;
      return;
    }
    if (!this.peopleAwake) return;
    const show = this.open();
    for (const p of this.people) {
      if (p.model.object.visible !== show) p.model.object.visible = show;
      if (!show) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'house') { o.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.004; o.position.y = FY + Math.abs(Math.sin(t * 1.2 + p.phase)) * 0.02; }
      else if (p.kind === 'ref') o.rotation.y = -Math.PI / 2 + Math.sin(t * 0.3 + p.phase) * 0.35;
      else o.position.y = FY + Math.abs(Math.sin(t * 0.9 + p.phase)) * 0.012;
    }
  }

  private refreshBalls() {
    const dummy = new THREE.Object3D();
    let i = 0;
    for (let ti = 0; ti < this.tables.length; ti++) {
      const t = this.tables[ti];
      for (const b of this.racks[ti]) {
        if (b.potted) { dummy.position.set(t.x, -10, t.z); }
        else dummy.position.set(t.x + b.lx, FY + TOP + 0.03, t.z + b.lz);
        dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
        this.ballMesh.setMatrixAt(i, dummy.matrix); i++;
      }
    }
    this.ballMesh.instanceMatrix.needsUpdate = true;
  }

  private resetBalls(ti: number) {
    const t = this.tables[ti];
    const balls: Ball[] = [{ lx: -t.hw + 0.32, lz: 0, vx: 0, vz: 0, potted: false, color: IVORY }];
    const colors = [RED, BLUE, 0xf2d03a, 0x6a4a9a, 0x2a9a6a, 0x9a5a20, 0x4a2a7a];
    for (let row = 0; row < 3; row++) for (let j = 0; j <= row; j++)
      balls.push({ lx: t.hw * 0.42 + row * 0.07, lz: (j - row / 2) * 0.07, vx: 0, vz: 0, potted: false, color: colors[(row * 3 + j) % colors.length] });
    this.racks[ti] = balls;
    this.refreshBalls();
  }

  private startGame(ti: number, sx: number, sz: number) {
    if (this.game.player.cash < STAKE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A game costs ${STAKE} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -STAKE, reason: 'billiards game' });
    this.cur = ti; this.mode = 'aim'; this.aim = 0; this.power = 0; this.charging = false;
    this.potted = 0; this.startX = sx; this.startZ = sz;
    this.resetBalls(ti);
    this.cueMesh.visible = true; this.panel.style.display = 'block';
    this.pTitle.textContent = this.tables[ti].snooker ? 'SNOOKER - 10 DOLLAR GAME' : 'POOL - 10 DOLLAR GAME';
    this.lastBody = '';
  }

  private endGame() {
    this.mode = 'none'; this.charging = false; this.cueMesh.visible = false;
    this.panel.style.display = 'none'; this.lastBody = '';
    this.refreshBalls();
  }

  private settle() {
    const t = this.tables[this.cur];
    const cue = this.racks[this.cur][0];
    if (cue.potted) {
      this.game.shake += 0.02;
      this.game.bus.emit('toast', { big: 'FOUL - CUE POTTED', small: 'The stake stays with the house' });
      this.endGame(); return;
    }
    if (this.potted >= 3) {
      const gain = 50 + Math.round(70 * Math.random());
      this.game.bus.emit('cash', { amount: gain, reason: 'billiards pot' });
      this.game.bus.emit('toast', { big: `THREE POTTED - +${gain} DOLLARS`, small: `${this.potted} balls down in one visit` });
    } else {
      this.game.bus.emit('toast', { big: `VISIT OVER - ${this.potted} POTTED`, small: 'Pot 3 in one visit to win 50-120 dollars' });
    }
    this.endGame();
  }

  private updateRoll(dt: number) {
    const t = this.tables[this.cur];
    const balls = this.racks[this.cur];
    const pockets: [number, number][] = [[-t.hw, -t.hd], [0, -t.hd], [t.hw, -t.hd], [-t.hw, t.hd], [0, t.hd], [t.hw, t.hd]];
    for (let step = 0; step < 2; step++) {
      const h = dt / 2;
      for (const b of balls) {
        if (b.potted) continue;
        b.lx += b.vx * h; b.lz += b.vz * h;
        const damp = Math.exp(-0.9 * h); b.vx *= damp; b.vz *= damp;
        if (Math.abs(b.vx) < 0.02) b.vx = 0; if (Math.abs(b.vz) < 0.02) b.vz = 0;
        if (b.lx < -t.hw + BALL_R) { b.lx = -t.hw + BALL_R; b.vx = Math.abs(b.vx) * 0.85; }
        if (b.lx > t.hw - BALL_R) { b.lx = t.hw - BALL_R; b.vx = -Math.abs(b.vx) * 0.85; }
        if (b.lz < -t.hd + BALL_R) { b.lz = -t.hd + BALL_R; b.vz = Math.abs(b.vz) * 0.85; }
        if (b.lz > t.hd - BALL_R) { b.lz = t.hd - BALL_R; b.vz = -Math.abs(b.vz) * 0.85; }
        for (const [px, pz] of pockets) {
          if (Math.hypot(b.lx - px, b.lz - pz) < 0.11) { b.potted = true; if (balls.indexOf(b) > 0) this.potted++; break; }
        }
      }
      for (let a = 0; a < balls.length; a++) for (let c = a + 1; c < balls.length; c++) {
        const A = balls[a], B = balls[c];
        if (A.potted || B.potted) continue;
        const dx = B.lx - A.lx, dz = B.lz - A.lz, d = Math.hypot(dx, dz), min = BALL_R * 2;
        if (d > 0 && d < min) {
          const nx = dx / d, nz = dz / d, push = (min - d) / 2;
          A.lx -= nx * push; A.lz -= nz * push; B.lx += nx * push; B.lz += nz * push;
          const rvx = B.vx - A.vx, rvz = B.vz - A.vz, rel = rvx * nx + rvz * nz;
          if (rel < 0) { A.vx -= rel * nx; A.vz -= rel * nz; B.vx += rel * nx; B.vz += rel * nz; }
        }
      }
    }
    this.refreshBalls();
    if (balls.every((b) => b.potted || (Math.abs(b.vx) < 0.03 && Math.abs(b.vz) < 0.03))) this.settle();
  }

  /** Bank Streak: PAY.petty entry, 120 s. Each clean hold pays PAY.petty now and parks a doubling bonus (40, 80, 160...) in the pot. */
  private startStreak(ti: number) {
    if (this.streak || this.mode !== 'none' || !this.open() || this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'billiards bank streak')) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${PAY.petty} dollars to start a bank streak` }); return;
    }
    this.streak = true; this.streakTi = ti; this.streakLeft = 120; this.streakCount = 0; this.streakPot = 0; this.lastStreakBody = '';
    this.panel.style.display = 'block';
    this.pTitle.textContent = 'BANK STREAK';
    this.game.bus.emit('toast', { big: 'BANK STREAK', small: 'Hold to pot a bank shot - bank it or keep shooting' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
  }
  private nextBonus() { return this.streakCount >= 2 ? PAY.petty * (1 << (this.streakCount - 2)) : 0; }
  private potBankShot() {
    if (!this.streak) return;
    const foulP = Math.min(0.5, 0.18 + 0.08 * this.streakCount);
    if (Math.random() < foulP) {
      this.streakLeft = Math.max(0, this.streakLeft - 10);
      this.game.shake += 0.02;
      this.game.bus.emit('toast', { big: 'FOUL!', small: `-10 seconds - streak of ${this.streakCount} wiped` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.streakCount = 0; this.streakPot = 0; return;
    }
    this.streakCount++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'billiards bank shot' });
    if (this.streakCount >= 2) this.streakPot += this.nextBonus();
    if (this.streakCount >= 6) {
      const total = PAY.job + this.streakPot;
      this.game.bus.emit('cash', { amount: total, reason: 'billiards six clean banks' });
      this.game.bus.emit('toast', { big: 'SIX CLEAN BANKS!', small: `+${total} dollars - streak resets, keep shooting` });
      this.streakCount = 0; this.streakPot = 0;
    } else {
      this.game.bus.emit('toast', { big: `BANK SHOT x${this.streakCount}`, small: `+${PAY.petty} dollars${this.streakPot ? ` - ${this.streakPot} dollars at risk` : ' - bonus grows from the next one'}` });
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: this.game.player.position });
  }
  /** Bank the parked bonus (walked away, timed out, banked by hand) and close the visit. */
  private endStreak(banked: boolean) {
    if (!this.streak) return;
    this.streak = false; this.streakLamp.visible = false;
    if (this.mode === 'none') this.panel.style.display = 'none';
    if (banked && this.streakPot > 0) {
      this.game.bus.emit('cash', { amount: this.streakPot, reason: 'billiards streak banked' });
      this.game.bus.emit('toast', { big: 'STREAK BANKED', small: `+${this.streakPot} dollars - good judgement` });
    }
    this.streakCount = 0; this.streakPot = 0;
  }

  private buyChalk() {
    if (this.game.player.cash < CHALK_COST) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A cue costs ${CHALK_COST} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -CHALK_COST, reason: 'billiards chalk' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.chalkUntil = this.game.time + 600;
    this.game.bus.emit('toast', { big: 'CUE CHALKED', small: '+10 HP - finer aim for 10 minutes' });
  }

  private buyDrink() {
    if (this.game.time < this.drinkReady) {
      this.game.bus.emit('toast', { big: 'DRINK STILL POURING', small: 'One drink every 30 seconds' });
      return;
    }
    if (this.game.player.cash < DRINK_COST) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A drink costs ${DRINK_COST} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -DRINK_COST, reason: 'billiards drink' });
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.drinkReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'DRINK SERVED', small: '+20 HP - house lager, cold' });
  }

  update(dt: number) {
    const p = turned(this.game.player.position, CX, CZ);
    this.visible = this.room.group.visible;
    const nearHall = Math.hypot(p.x - CX, p.z - CZ) < 150;
    if (nearHall) this.game.frameBlips.push({ x: CX, z: CZ, color: '#f4d47a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const cam = this.game.gfx.camera.position;
    if (this.hallMat && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300)
      this.hallMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 2.2) * 0.3;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); this.furnMat.color.setScalar(dim ? 0.35 : 1); }

    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 7) { this.endGame(); this.hint.style.opacity = '0'; return; }
      if (this.mode === 'roll') {
        this.updateRoll(dt);
        const body = `BALLS ROLLING - ${this.potted} potted (need 3)`;
        if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
        this.pFill.style.width = `${Math.min(100, this.potted / 3 * 100)}%`;
        return;
      }
      const rate = this.chalkBonus() ? 1.45 : 1.6;
      if (this.game.input.down('KeyA')) this.aim += rate * dt;
      if (this.game.input.down('KeyD')) this.aim -= rate * dt;
      const down = this.game.input.down('KeyE');
      if (down && !this.wasDown && !this.charging) { this.charging = true; this.power = 0; this.powerDir = 1; }
      if (this.charging) {
        this.power += dt * 1.35 * this.powerDir;
        if (this.power >= 1) { this.power = 1; this.powerDir = -1; }
        if (this.power <= 0) { this.power = 0; this.powerDir = 1; }
        if (!down && this.charging) {
          const cue = this.racks[this.cur][0];
          const speed = 2 + 6.5 * this.power;
          cue.vx = Math.cos(this.aim) * speed; cue.vz = Math.sin(this.aim) * speed;
          this.mode = 'roll'; this.charging = false;
          this.game.shake += 0.004 + this.power * 0.006;
          this.game.bus.emit('toast', { big: 'STRIKE', small: `Power ${Math.round(this.power * 100)}% - aim ${Math.round(((this.aim * 180 / Math.PI) % 360 + 360) % 360)} degrees` });
        }
      }
      this.wasDown = down;
      const t = this.tables[this.cur];
      const cue = this.racks[this.cur][0];
      const back = 1.55 + (1 - this.power) * 0.55;
      this.cueMesh.position.set(t.x + cue.lx - Math.cos(this.aim) * back, FY + TOP + 0.03, t.z + cue.lz - Math.sin(this.aim) * back);
      _cueDir.set(Math.cos(this.aim), 0, Math.sin(this.aim));
      this.cueMesh.quaternion.setFromUnitVectors(_cueUp, _cueDir);
      const body = `AIM ${Math.round(((this.aim * 180 / Math.PI) % 360 + 360) % 360)} deg - POWER ${Math.round(this.power * 100)}% - hold E, release to strike${this.chalkBonus() ? ' - chalked' : ''}`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      this.pFill.style.width = `${(this.power * 100).toFixed(1)}%`;
      return;
    }

    if (this.streak) {
      const t = this.tables[this.streakTi];
      this.streakLeft -= dt;
      if (!this.open() || this.game.dead || this.streakLeft <= 0 || this.dist(t.spot.x, t.spot.z) > 10) { this.endStreak(true); return; }
      this.streakLamp.visible = true;
      this.streakLamp.position.set(t.x - t.hw + (Math.min(6, this.streakCount) / 6) * t.hw * 2, FY + TOP + 0.14 + Math.sin(this.game.time * 4) * 0.03, t.z + t.hd + 0.04);
      const body = `STREAK x${this.streakCount} - ${Math.ceil(this.streakLeft)}s left${this.streakPot ? ` - ${this.streakPot} dollars at risk` : ' - bank it to grow the bonus'}`;
      if (body !== this.lastStreakBody) { this.pBody.textContent = body; this.lastStreakBody = body; }
      this.pFill.style.width = `${(this.streakLeft / 120 * 100).toFixed(1)}%`;
      this.hint.style.opacity = '0';
      if (!this.game.player.vehicle && this.dist(t.spot.x, t.spot.z) < 3.2) {
        const wx = 2 * CX - t.spot.x, wz = 2 * CZ - t.spot.z;
        (this.game as any).interact?.offer({ id: 'billiards-bank-shot', x: wx, y: 1, z: wz, r: 3.2, priority: 4, hold: 1,
          label: `Hold to pot a bank shot - +${PAY.petty} dollars, streak x${this.streakCount}`, act: () => this.potBankShot() });
        if (this.streakPot > 0)
          (this.game as any).interact?.offer({ id: 'billiards-bank-streak', x: wx, y: 1, z: wz, r: 3.2, priority: 5,
            label: `Bank the streak - leave with +${this.streakPot} dollars`, act: () => this.endStreak(true) });
      }
      return;
    }

    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE BILLIARDS HALL - CLOSED (15:00-24:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearTable = this.tables.find((t) => this.dist(t.spot.x, t.spot.z) < 2.4);
    const nearChalk = this.dist(this.chalkPos.x, this.chalkPos.z) < 2.4;
    const nearDrink = this.dist(this.drinkPos.x, this.drinkPos.z) < 2.4;
    this.hint.textContent = nearTable ? `Bank streak - ${PAY.petty} dollars, 120 s, 6 clean banks pay ${PAY.job}`
      : nearChalk ? (this.game.time < this.chalkUntil ? 'Cue chalked - finer aim for 10 minutes' : `E - Chalked cue: ${CHALK_COST} dollars, +10 HP, finer aim`)
      : nearDrink ? (this.game.time < this.drinkReady ? 'Drink still pouring...' : `E - Drink: ${DRINK_COST} dollars, +20 HP`) : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (nearTable && !this.game.player.vehicle) {
      const ti = this.tables.indexOf(nearTable);
      (this.game as any).interact?.offer({ id: 'billiards-bank-streak-start', x: 2 * CX - nearTable.spot.x, y: 1, z: 2 * CZ - nearTable.spot.z, r: 3.2, priority: 4,
        label: `Bank streak - ${PAY.petty} dollars, 120 s, 6 clean banks pay ${PAY.job}`, act: () => this.startStreak(ti) });
      return;
    }
    if (!this.game.input.pressed('KeyE')) return;
    if (nearChalk) this.buyChalk();
    else if (nearDrink) this.buyDrink();
  }
}
