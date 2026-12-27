/**
 * S3624 — Wakeboard School, Sunset Shore wake rebuild: walk-in hut at (287, 369),
 * south door at (287, 377) facing +z, lifeguard-style front on the pavement south
 * of it (coral board racks, tow-boat dock front, lettered WAKEBOARD sign). The fun
 * is the wake: a trick only scores while the tow-boat wake is curling, so you ride
 * the curl, not the rope. 3 clean curl tricks bank PAY.job; a flat-wake trick costs
 * 10 s. The 5-gate course (150-350 dollars), board rental (12 dollars, 08:00-19:00)
 * and swimmer rescues keep their place. Launch jetty at (455, 575).
 */
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { props } from '../render/PropKit';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { waterHeight } from '../entities/Boat';
import { Player } from '../entities/Player';

const CX = 287, CZ = 369;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a42, WOOD2 = 0x7d5432, DARK = 0x22262c, TEAL = 0x0e9aa8, ORANGE = 0xff6a2a, SKY = 0x7fd8e8, SAND = 0xe8d9b0, RED = 0xd83a3a;
const RENT_PRICE = 12, RENT_TIME = 600, COURSE_TIME = 300, JUMP_BONUS = 25;
const CURL_PERIOD = 6, CURL_BASE = 2.2, TRICKS_TO_BANK = 3, FLAT_COST = 10;
const CORAL = 0xff6a5a;
const JETTY_X = 455, JETTY_Z = 575, SAND_Z = 505;
const GATES: [number, number][] = [[455, 628], [478, 650], [500, 630], [484, 612], [460, 652]];
const BOARD_COLS = [0xff6a2a, 0xffd23f, 0x35c1c9, 0xf15bb5, 0x7ad37a, 0xff8c2a, 0x2f4a6d, 0xf2f0e8];
const FOAM_N = 16;
const _up = new THREE.Vector3(0, 1, 0), _dir = new THREE.Vector3(), _mid = new THREE.Vector3();

interface Person { model: CharacterModel; phase: number; kind: 'instructor' | 'pupil'; }

export class WakeboardSchool implements System {
  static anchor = { x: 371, z: 472, r: 260 };
  private room!: Room;
  private group = new THREE.Group();
  private disposed = false;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private racks: { x: number; z: number }[] = [];
  private radioPos = { x: CX + 6.5, z: CZ + 4.3 };
  private rentalUntil = -1;
  private fromJetty = false; // where the board was rented: the ride ends there
  private riding = false;
  private gate = 0;
  private courseLeft = 0;
  private bonuses = 0;
  private rideX = JETTY_X; private rideZ = JETTY_Z + 34; private yaw = 0; private speed = 5;
  private airH = 0; private airVy = 0; private airT = 0;
  private heel = 0; private heelT = 0;
  private windStr = 0.8; private windTimer = 0;
  private gateBatch!: InstBatch;
  private gateRing!: InstHandle;
  private gateDummy = new THREE.Object3D();
  private foam: InstHandle[] = [];
  private foamParts: { x: number; z: number; age: number; life: number; s: number }[] = [];
  private foamAcc = 0;
  private carveT = 6; private carveDir = 1; private carveAngle = 0; private drift = 0; private driftCd = 0;
  private lostGates = 0;
  private tricks = 0; private trickCd = 0; private curlAge = 0; private curling = false; private curlDur = CURL_BASE;
  private curlMat!: THREE.MeshStandardMaterial;
  private curlMesh!: THREE.Mesh;
  private frontMeshes: THREE.Mesh[] = [];
  private liveFront = new THREE.Group(); // racks, deck, stall, desk, tower: only while a ride or rescue is live
  private mHull = mats.std({ color: 0xf4f7f8, roughness: 0.35 });
  private mAccent = mats.std({ color: ORANGE, roughness: 0.4 });
  private mDark = mats.std({ color: DARK, roughness: 0.55 });
  private mFoam = mats.basic({ color: 0xeafcff, transparent: true, opacity: 0.85 });
  private rig = new THREE.Group();
  private boardMesh!: THREE.Mesh;
  private towBoat = new THREE.Group();
  private ropeMesh: THREE.Mesh;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private callActive = false;
  private callX = 330; private callZ = 575;
  private callTimer = 45;
  private rescueT = -1;
  private swimmer: THREE.Group;
  private jettyGroup = new THREE.Group();
  private foamOwner = new THREE.Group();

  constructor(private game: Game) {
    (game as any).wakeboard = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'width:440px;max-width:92vw;margin:0 auto;background:rgba(8,28,32,.92);border:1px solid #ff6a2a;border-radius:10px;padding:12px 16px;color:#ffe8d8;font-family:Rajdhani,sans-serif;display:none;box-shadow:0 0 26px rgba(255,106,42,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd8b8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#ff6a2a,#ffd23f)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a160a;border:1px solid #ff6a2a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    game.hud.region('bc').appendChild(this.panel);
    this.boardMesh = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.09, 2.15), this.mAccent);
    this.boardMesh.name = 'wake-board'; this.rig.add(this.boardMesh);
    for (const s of [-0.35, 0.35]) {
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.06, 0.32), this.mDark);
      strap.position.set(s, 0.08, 0); this.rig.add(strap);
    }
    this.ropeMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1, 5), this.mFoam);
    this.ropeMesh.name = 'tow-rope'; this.rig.add(this.ropeMesh);
    this.rig.visible = false; this.game.gfx.scene.add(this.rig);
    this.buildTowBoat();
    this.towBoat.visible = false; this.game.gfx.scene.add(this.towBoat);
    // swimmer-in-trouble figure (red ring, treading water)
    this.swimmer = new THREE.Group();
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.7, 4, 8), this.mHull);
    body.position.y = 0.55; this.swimmer.add(body);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.12, 6, 14), this.mAccent);
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.35; this.swimmer.add(ring);
    this.swimmer.visible = false; this.game.gfx.scene.add(this.swimmer);
    this.foamOwner.name = 'wake-foam-owner'; this.game.gfx.scene.add(this.foamOwner);
    for (let i = 0; i < FOAM_N; i++) {
      const h = inst.add('disc', { x: 0, y: -10, z: 0, scale: 1, color: 0xeafcff, owner: this.foamOwner, visible: false });
      this.foam.push(h);
    }
    this.build();
    this.buildFront();
    this.buildPeople();
    this.buildJetty();
  }

  private partGeo(geo: THREE.BufferGeometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const g = geo.toNonIndexed();
    if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
    g.translate(x, y, z); return g;
  }
  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const m = new THREE.Mesh(geo, mat); m.name = name; m.castShadow = false; m.receiveShadow = true; this.towBoat.add(m);
  }
  private frontMerged(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) {
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const m = new THREE.Mesh(geo, mat); m.name = name; m.castShadow = false; m.receiveShadow = true;
    this.frontMeshes.push(m); this.liveFront.add(m);
  }
  private buildFront() {
    // At rest the south door (287, 377) shows only one WAKEBOARD sign and one
    // 2.5 m ring (built in build()). Everything below - lifeguard tower, coral
    // board racks, low dock deck, stall, desk, barrels, cones, lamp - is live
    // dressing: it sits in liveFront, hidden until a ride or rescue starts.
    this.liveFront.name = 'wake-live-front'; this.liveFront.visible = false;
    this.game.gfx.scene.add(this.liveFront);
    const coral = mats.std({ color: CORAL, roughness: 0.6 });
    const turq = mats.std({ color: TEAL, roughness: 0.5 });
    const wood = mats.std({ color: WOOD, roughness: 0.8 });
    this.curlMat = mats.unique({ color: 0x0a3540, emissive: 0x35e8ff, emissiveIntensity: 0.7, transparent: true, opacity: 0.85, side: THREE.DoubleSide, roughness: 0.3 });
    const cg: THREE.BufferGeometry[] = [], tg: THREE.BufferGeometry[] = [], wg: THREE.BufferGeometry[] = [];
    for (const sx of [-0.9, 0.9]) for (const sz of [-0.7, 0.7]) cg.push(this.partGeo(new THREE.BoxGeometry(0.18, 3.4, 0.18), 278.5 + sx, 1.7, 381 + sz));
    cg.push(this.partGeo(new THREE.BoxGeometry(2.4, 0.18, 1.8), 278.5, 3.45, 381));
    cg.push(this.partGeo(new THREE.BoxGeometry(2.0, 1.5, 1.4), 278.5, 4.35, 381));
    cg.push(this.partGeo(new THREE.BoxGeometry(0.9, 0.55, 0.08), 278.5, 4.5, 381.75));
    tg.push(this.partGeo(new THREE.BoxGeometry(2.6, 0.15, 1.9), 278.5, 5.2, 381));
    tg.push(this.partGeo(new THREE.BoxGeometry(2.3, 0.1, 0.1), 278.5, 3.95, 381.85));
    tg.push(this.partGeo(new THREE.BoxGeometry(2.3, 0.1, 0.1), 278.5, 3.95, 380.15));
    tg.push(this.partGeo(new THREE.BoxGeometry(0.1, 0.55, 0.1), 277.4, 3.7, 381.85));
    tg.push(this.partGeo(new THREE.BoxGeometry(0.1, 0.55, 0.1), 279.6, 3.7, 381.85));
    for (const rx of [292.5, 295.5]) {
      wg.push(this.partGeo(new THREE.BoxGeometry(0.14, 1.3, 0.14), rx - 0.7, 0.65, 382));
      wg.push(this.partGeo(new THREE.BoxGeometry(0.14, 1.3, 0.14), rx + 0.7, 0.65, 382));
      wg.push(this.partGeo(new THREE.BoxGeometry(1.6, 0.12, 0.12), rx, 1.15, 382));
      wg.push(this.partGeo(new THREE.BoxGeometry(1.6, 0.12, 0.12), rx, 0.55, 382));
      cg.push(this.partGeo(new THREE.BoxGeometry(0.1, 0.05, 1.9), rx - 0.35, 1.45, 382, 0, 0, -0.18));
      cg.push(this.partGeo(new THREE.BoxGeometry(0.1, 0.05, 1.9), rx + 0.35, 1.45, 382, 0, 0, 0.18));
      tg.push(this.partGeo(new THREE.BoxGeometry(0.1, 0.05, 1.9), rx, 1.5, 382));
    }
    wg.push(this.partGeo(new THREE.BoxGeometry(18, 0.3, 3.2), 287, 0.15, 382.2));
    wg.push(this.partGeo(new THREE.BoxGeometry(2.4, 0.22, 0.9), 287, 0.11, 384.2));
    wg.push(this.partGeo(new THREE.BoxGeometry(2.4, 0.22, 0.9), 287, 0.33, 384.9));
    for (const sx of [-8.6, -4.3, 4.3, 8.6]) wg.push(this.partGeo(new THREE.BoxGeometry(0.22, 0.9, 0.22), 287 + sx, 0.45, 383.7));
    tg.push(this.partGeo(new THREE.BoxGeometry(18, 0.12, 0.14), 287, 0.42, 383.85));
    tg.push(this.partGeo(new THREE.BoxGeometry(18, 0.3, 0.12), 287, 0.15, 380.65));
    this.frontMerged(cg, coral, 'wakeschool-front-coral');
    this.frontMerged(tg, turq, 'wakeschool-front-turq');
    this.frontMerged(wg, wood, 'wakeschool-front-wood');
    for (const dx of [-0.6, 0, 0.6]) {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), this.curlMat);
      lamp.position.set(278.5 + dx, 4.85, 381.78); lamp.name = 'wake-trick-lamp'; this.frontMeshes.push(lamp); this.liveFront.add(lamp);
    }
    this.curlMesh = new THREE.Mesh(new THREE.CylinderGeometry(2.2, 2.2, 1, 14, 1, true, Math.PI * 0.15, Math.PI * 0.7), this.curlMat);
    this.curlMesh.name = 'wake-curl'; this.curlMesh.visible = false; this.curlMesh.castShadow = false;
    this.game.gfx.scene.add(this.curlMesh);
    props.add(this.liveFront, 'lamp', { x: 279.5, z: 384.5 });
    props.add(this.liveFront, 'stall', { x: 283, z: 384.5, text: 'RENT A BOARD', color: CORAL });
    props.add(this.liveFront, 'desk', { x: 291, z: 384.5, text: 'LESSONS' });
    props.add(this.liveFront, 'barrels', { x: 296.5, z: 382 });
    props.add(this.liveFront, 'cones', { x: 285.5, z: 386.5, rotY: Math.PI / 2, color: CORAL });
    // The one rest sign, on the pavement south of the door at (287, 377).
    props.add(this.group, 'sign', { x: CX, z: 377, text: 'WAKEBOARD', color: CORAL });
  }
  private hullShape(scale = 1) {
    const s = new THREE.Shape();
    s.moveTo(-1.3 * scale, -3.2 * scale); s.lineTo(1.3 * scale, -3.2 * scale); s.lineTo(1.2 * scale, -1.8 * scale);
    s.lineTo(0, -3.4 * scale); s.lineTo(-1.2 * scale, -1.8 * scale); s.closePath(); return s;
  }
  private buildTowBoat() {
    // pointed bow (+z after rotateX(-PI/2)), transom stern, deck, rail stripe, windshield, canopy, pylon, outboard
    const hullGeo = new THREE.ExtrudeGeometry(this.hullShape(1), { depth: 0.85, bevelEnabled: true, bevelThickness: 0.12, bevelSize: 0.12, bevelSegments: 1 });
    hullGeo.rotateX(-Math.PI / 2); hullGeo.translate(0, 0.1, 0);
    this.merged([hullGeo.toNonIndexed()], this.mHull, 'tow-boat-hull');
    const deckGeo = new THREE.ExtrudeGeometry(this.hullShape(0.86), { depth: 0.12, bevelEnabled: false });
    deckGeo.rotateX(-Math.PI / 2); deckGeo.translate(0, 0.95, 0);
    this.merged([deckGeo.toNonIndexed(), this.partGeo(new THREE.BoxGeometry(2.65, 0.28, 6.45), 0, 0.55, 0),
      this.partGeo(new THREE.BoxGeometry(2.2, 0.1, 1.9), 0, 1.75, -0.9),
      this.partGeo(new THREE.BoxGeometry(0.7, 0.85, 0.5), 0, 1.35, -3.45)], this.mAccent, 'tow-boat-accent');
    this.merged([this.partGeo(new THREE.BoxGeometry(2.1, 0.55, 0.08), 0, 1.35, 1.85, -0.45),
      this.partGeo(new THREE.BoxGeometry(0.1, 1.0, 0.1), -1.15, 1.45, -0.9), this.partGeo(new THREE.BoxGeometry(0.1, 1.0, 0.1), 1.15, 1.45, -0.9),
      this.partGeo(new THREE.BoxGeometry(1.15, 0.5, 0.8), -0.55, 1.2, -0.2), this.partGeo(new THREE.BoxGeometry(1.15, 0.5, 0.8), 0.55, 1.2, -0.2),
      this.partGeo(new THREE.BoxGeometry(0.18, 1.7, 0.18), 0, 1.85, -2.4), this.partGeo(new THREE.BoxGeometry(2.0, 0.14, 0.14), 0, 2.65, -2.4),
      this.partGeo(new THREE.BoxGeometry(0.75, 0.9, 0.55), 0, 1.25, -3.45)], this.mDark, 'tow-boat-dark');
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ, boards: this.racks.length * 2,
      riding: this.riding, gate: this.gate, bonuses: this.bonuses, tricks: this.tricks, curling: this.curling, speed: +this.speed.toFixed(1),
      airH: +this.airH.toFixed(2), heel: +this.heel.toFixed(2), carve: this.carveDir, carveAngle: +this.carveAngle.toFixed(2), drift: +this.drift.toFixed(2), lostGates: this.lostGates, courseLeft: Math.round(this.courseLeft),
      rental: this.game.time < this.rentalUntil, patrons: this.people.length - 1,
      call: this.callActive, rescue: this.rescueT >= 0, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = this.group; root.name = 'wakeschool-root'; this.game.gfx.scene.add(root);
    const r = new Room('Wakeschool', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 30; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? WOOD : WOOD2, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x5aa88a);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x4a8a7a); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * 5.75), FY, this.Z(HD), 6.5, H, 0.15, 0x5aa88a); r.solid(this.X(s * 5.75), FY, this.Z(HD), 3.25, H / 2, 0.08); }
    k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, 0x5aa88a);
    r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.75), FY, this.Z(-HD), 6.5, 1.05, 0.16, 0x3d7a6a);
      k.box(this.X(s * 5.75), FY + 2.55, this.Z(-HD), 6.5, H - 2.55, 0.16, 0x3d7a6a);
      k.box(this.X(s * 5.75), FY + 1.05, this.Z(-HD - 0.05), 6.5, 0.05, 0.05, SKY, 0, 1.4);
      r.window(this.X(s * 5.75), FY + 1.8, this.Z(-HD), 0, -1, 3.2);
      pane(r.ext, this.X(s * 5.75), FY + 1.05, this.Z(-HD), 6.5, 1.5, 0.03, 'wake-glass');
      r.impostor(glowPanel(this.X(s * 5.75), FY + 1.05, this.Z(-HD - 0.25), 6.5, 1.5, 0.02, 0x7fd8e8, 'wake-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-7, -3, 1, 5, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, DARK, 3.4);
    // 4 board racks on the west wall, 8 instanced boards
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      this.racks.push({ x: this.X(-8.3), z });
      k.box(this.X(-8.7), FY, z, 0.35, 1.4, 2.0, WOOD2);
      k.box(this.X(-8.7), FY + 1.4, z, 0.35, 0.08, 2.0, WOOD);
      k.box(this.X(-8.55), FY + 0.35, z - 0.85, 0.12, 0.7, 0.12, DARK);
      k.box(this.X(-8.55), FY + 0.35, z + 0.85, 0.12, 0.7, 0.12, DARK);
      r.solid(this.X(-8.7), FY, z, 0.2, 0.7, 1.0);
    }
    const boards = new THREE.InstancedMesh(new THREE.BoxGeometry(0.4, 0.08, 2.1), mats.std({ roughness: 0.4 }), 8);
    const dummy = new THREE.Object3D(), col = new THREE.Color();
    for (let i = 0; i < 8; i++) {
      const rack = this.racks[i >> 1], off = i % 2 ? 0.28 : -0.28;
      dummy.position.set(rack.x + off, FY + 1.05, rack.z + (i % 2 ? 0.15 : -0.15));
      dummy.rotation.set(0, (i % 2 ? 0.25 : -0.25), 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      boards.setMatrixAt(i, dummy.matrix); boards.setColorAt(i, col.setHex(BOARD_COLS[i]));
      r.look(rack.x + 1.1, FY, rack.z, Math.PI / 2);
    }
    boards.name = 'wake-boards'; boards.instanceMatrix.needsUpdate = true;
    if (boards.instanceColor) boards.instanceColor.needsUpdate = true;
    r.group.add(boards);
    // tow-rope winch on the east wall + life-vest cubbies
    k.box(this.X(8.7), FY, this.Z(-3), 0.4, 1.1, 1.6, DARK);
    k.box(this.X(8.45), FY + 1.1, this.Z(-3), 0.2, 0.3, 0.5, ORANGE, 0, 1.2);
    k.box(this.X(8.4), FY + 0.75, this.Z(-3), 0.15, 0.6, 0.7, 0x9aa8b0);
    r.solid(this.X(8.7), FY, this.Z(-3), 0.25, 0.55, 0.8);
    for (let i = 0; i < 5; i++) {
      const z = this.Z(-1.5 + i * 1.0);
      k.box(this.X(8.6), FY, z, 0.5, 1.9, 0.8, WOOD);
      k.box(this.X(8.3), FY + 0.35, z, 0.2, 0.9, 0.6, [0x1a2a3a, 0x2a4a2a, 0x3a2a4a, 0x1a3a3a, 0x4a3a1a][i]);
      k.box(this.X(8.3), FY + 1.3, z, 0.2, 0.45, 0.6, [0xff6a2a, 0xffd23f, 0x35c1c9, 0xf15bb5, 0x7ad37a][i]);
      r.solid(this.X(8.6), FY, z, 0.28, 0.95, 0.4);
    }
    // chart wall on the north wall
    const chart = canvasTex(512, 384, (g) => {
      g.fillStyle = '#f4ecd8'; g.fillRect(0, 0, 512, 384);
      g.strokeStyle = '#0e9aa8'; g.lineWidth = 3;
      for (let r = 0; r < 5; r++) { g.beginPath(); for (let x = 0; x <= 512; x += 8) g.lineTo(x, 60 + r * 55 + Math.sin(x * 0.04 + r) * 14); g.stroke(); }
      g.fillStyle = '#1a4a5a'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('TOW GATES', 256, 40);
      g.font = 'bold 22px Rajdhani, sans-serif'; g.fillStyle = '#ff6a2a';
      g.fillText('5 GATES - STAY BEHIND THE WAKE', 256, 350);
    });
    const chartMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.95), mats.std({ map: chart, roughness: 0.8 }));
    chartMesh.position.set(this.X(-3), FY + 2.0, this.Z(-HD - 0.12)); chartMesh.name = 'wake-gate-chart'; r.group.add(chartMesh);
    // radio desk (south-east) + lockers (south-west)
    const rx = this.radioPos.x, rz = this.radioPos.z;
    k.box(rx, FY, rz, 3.4, 0.85, 0.9, WOOD);
    k.box(rx, FY + 0.85, rz, 3.6, 0.07, 1.0, WOOD2);
    k.lump(rx - 1.1, FY + 0.92, rz, 0.28, 0.14, 0.2, 0x7fe8ff, 0, 1.6);
    k.box(rx - 1.1, FY + 1.42, rz, 0.02, 0.7, 0.02, DARK);
    k.box(rx + 0.8, FY + 0.92, rz, 0.6, 0.35, 0.45, 0x1a6a9a);
    k.lump(rx + 0.8, FY + 1.27, rz, 0.26, 0.08, 0.2, 0xffd23f, 0, 1.8);
    r.solid(rx, FY, rz, 1.7, 0.45, 0.45);
    r.look(rx, FY, rz - 1.3, Math.PI);
    for (let i = 0; i < 4; i++) {
      const x = this.X(-6.5 + i * 1.1);
      k.box(x, FY, this.Z(5.6), 1.0, 1.9, 0.45, [TEAL, ORANGE, 0x35c1c9, 0xffd23f][i]);
      r.solid(x, FY, this.Z(5.6), 0.5, 0.95, 0.24);
    }
    k.box(this.X(-4.6), FY, this.Z(5.3), 2.6, 0.4, 0.5, WOOD);
    k.box(this.X(-4.6), FY + 0.4, this.Z(5.3), 2.7, 0.1, 0.55, SAND);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: rx, y: FY, z: rz - 1.0, yaw: Math.PI }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Wakeschool@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0x5aa88a, false, 1);
    ex.flush(r.ext, 'wakeschool-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#06222a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff6a2a'; g.shadowBlur = 18; g.fillStyle = '#d8fbff'; g.fillText('WAKEBOARD SCHOOL', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(HD) + 0.14); sign.name = 'wakeschool-sign';
    r.ext.add(sign);
    // At rest the only marker is this 2.5 m ring at the south door (287, 377),
    // beside the single standing WAKEBOARD sign built in buildFront().
    this.gateRing = inst.add('ring', { x: CX, y: 0.06, z: 377, scale: 2.5, color: ORANGE, owner: this.group });
    // 5 wake gates: SharedInst hoops, bobbing on the water (next gate pulses, done gates shrink)
    const gateOwner = new THREE.Group(); gateOwner.name = 'wake-gate-owner'; this.game.gfx.scene.add(gateOwner);
    this.gateBatch = inst.batch('hoopThick', GATES.length, { owner: gateOwner, color: 0xffd23f });
    const gc = new THREE.Color();
    GATES.forEach((_, i) => this.gateBatch.setColorAt(i, gc.setHex([0xff6a2a, 0xffd23f, 0x35c1c9, 0xf15bb5, 0x7ad37a][i])));
    this.updateGates();
  }

  private buildJetty() {
    const k = new DressKit(128);
    for (let i = 0; i < 10; i++) k.box(JETTY_X, -0.25, JETTY_Z + 2 + i * 3, 3.2, 0.3, 1.1, WOOD2);
    for (const s of [-1.4, 1.4]) for (let i = 0; i < 5; i++) k.box(JETTY_X + s, -0.7, JETTY_Z + 3 + i * 6, 0.3, 1.4, 0.3, DARK);
    k.box(JETTY_X, 0.05, JETTY_Z + 2.5, 3.4, 0.25, 1.0, ORANGE);
    k.lump(JETTY_X, 0.3, JETTY_Z + 2.5, 0.5, 0.2, 0.4, 0xffd23f, 0, 1.6);
    // winch hut front at the jetty head: walls, pitched roof, drum, board racks on both sides
    const hx = JETTY_X - 4.6, hz = JETTY_Z + 1.5;
    k.box(hx, 0, hz, 3.4, 2.3, 2.6, TEAL); k.box(hx, 2.3, hz, 3.8, 0.18, 3.0, WOOD2);
    k.box(hx, 2.48, hz - 1.1, 3.8, 0.45, 0.18, DARK); k.box(hx, 2.48, hz + 1.1, 3.8, 0.45, 0.18, DARK);
    k.prism(hx - 0.7, 0.15, hz + 1.45, 0.38, 1.0, DARK, 10); k.prism(hx + 0.7, 0.15, hz + 1.45, 0.38, 1.0, ORANGE, 10);
    for (const s of [-1.4, 1.4]) for (let r = 0; r < 2; r++) {
      const rz = JETTY_Z + 7 + r * 9;
      k.box(JETTY_X + s, 0.05, rz, 0.18, 1.3, 0.18, DARK); k.box(JETTY_X + s, 0.65, rz, 0.18, 0.12, 1.8, WOOD);
      k.box(JETTY_X + s, 1.05, rz - 0.5, 0.12, 0.07, 1.7, BOARD_COLS[r * 2], 0, 0.9);
      k.box(JETTY_X + s, 1.05, rz + 0.5, 0.12, 0.07, 1.7, BOARD_COLS[r * 2 + 1], 0, 0.9);
    }
    k.flush(this.jettyGroup, 'wakeschool-jetty', sharedDressMaterial(), 450, false);
    this.game.gfx.scene.add(this.jettyGroup);
    // PropKit dressing: jetty sign / stall / desk / lamps / floodlight (the hut row itself has only the roof sign)
    props.add(this.jettyGroup, 'sign', { x: JETTY_X + 6, z: 512, text: 'WAKEBOARD', color: ORANGE });
    props.add(this.jettyGroup, 'stall', { x: JETTY_X - 7, z: 512, rotY: Math.PI / 2, text: 'RENT A BOARD', color: ORANGE });
    props.add(this.jettyGroup, 'desk', { x: JETTY_X + 3.6, z: JETTY_Z + 5, rotY: Math.PI, text: 'WINCH' });
    props.add(this.jettyGroup, 'lamp', { x: JETTY_X - 3.4, z: JETTY_Z - 4 });
    props.add(this.jettyGroup, 'floodlight', { x: JETTY_X + 3.6, z: JETTY_Z - 4, rotY: Math.PI });
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk'): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('beach', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind: this.people.length === 0 ? 'instructor' : 'pupil' });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.radioPos.x + 0.2, this.radioPos.z - 1.2, Math.PI, 'idle');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(-1.5), Math.PI / 2, 'idle');
    this.person(MODELS.man, false, this.X(-6.8), this.Z(-3.8), Math.PI / 2, 'walk');
    this.person(MODELS.woman, true, this.X(-6.8), this.Z(1.2), Math.PI / 2, 'walk');
    this.person(MODELS.man, false, this.X(2), this.Z(2), 0.4, 'idle');
    this.person(MODELS.woman, true, this.X(3.2), this.Z(-2), -0.5, 'idle');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'instructor') o.rotation.y = Math.sin(t * 0.6 + p.phase) * 0.35 + Math.PI;
      else o.position.y = FY + Math.abs(Math.sin(t * 4 + p.phase)) * 0.025;
    }
  }

  private startRide() {
    if (this.game.player.cash < RENT_PRICE) { this.game.bus.emit('toast', { big: 'WAKEBOARD SCHOOL', small: `Board rental is ${RENT_PRICE} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -RENT_PRICE, reason: 'wakeboard rental' });
    this.rentalUntil = this.game.time + RENT_TIME;
    this.riding = true; this.gate = 0; this.bonuses = 0; this.courseLeft = COURSE_TIME;
    this.rideX = JETTY_X; this.rideZ = JETTY_Z + 34; this.yaw = 0; this.speed = 5;
    this.airH = 0; this.airVy = 0; this.airT = 0; this.heel = 0; this.heelT = 0; this.windTimer = 0;
    this.carveT = 6; this.carveDir = 1; this.carveAngle = 0; this.drift = 0; this.driftCd = 0; this.lostGates = 0;
    this.tricks = 0; this.trickCd = 0; this.curlAge = 0; this.curling = true; this.curlDur = CURL_BASE;
    this.curlMesh.visible = true;
    const real = this.nearestBoat();
    if (real) { this.yaw = real.yaw; this.game.bus.emit('toast', { big: 'REAL TOW BOAT', small: 'A harbour boat is on the line - ride its wake' }); }
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(JETTY_X, -0.6, JETTY_Z + 34));
    this.rig.visible = true; this.towBoat.visible = true; this.liveFront.visible = true;
    this.pTitle.textContent = 'WAKEBOARDING THE BREAK';
    this.pMark.style.display = '';
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.game.bus.emit('toast', { big: 'TOW BOAT AWAY', small: 'Tricks only score while the wake curls - 3 clean tricks bank the lesson' });
  }

  private endRide(crash: boolean, completed: boolean, lesson = false) {
    this.riding = false; this.rig.visible = false; this.towBoat.visible = false; this.liveFront.visible = false; this.curlMesh.visible = false; this.curling = false;
    this.foamParts.length = 0; for (const h of this.foam) h.setVisible(false);
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(this.fromJetty ? new THREE.Vector3(JETTY_X, FY, SAND_Z + 5) : new THREE.Vector3(CX, FY, CZ + 13));
    this.panel.style.display = 'none'; this.lastBody = '';
    if (completed) {
      const pay = Math.min(350, 150 + Math.round(200 * Math.max(0, this.courseLeft) / COURSE_TIME) + this.bonuses * JUMP_BONUS);
      this.game.bus.emit('cash', { amount: pay, reason: 'wake course' });
      this.game.bus.emit('toast', { big: 'COURSE COMPLETE!', small: `All 5 gates - +${pay} dollars (${this.bonuses} jump bonus${this.bonuses === 1 ? '' : 'es'})` });
    } else if (crash) this.game.bus.emit('toast', { big: 'WIPED OUT!', small: 'The board went sideways - rental lost' });
    else if (!lesson) this.game.bus.emit('toast', { big: 'TIME UP', small: 'The tow boat heads back to the jetty' });
  }

  private doTrick() {
    if (!this.riding || this.trickCd > 0) return;
    this.trickCd = 1.2;
    if (this.curling) {
      this.tricks++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.tricks >= TRICKS_TO_BANK) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'wake curl lesson' });
        this.game.bus.emit('toast', { big: 'LESSON BANKED!', small: `3 clean curl tricks - +${PAY.job} dollars` });
        this.endRide(false, false, true);
      } else this.game.bus.emit('toast', { big: 'CLEAN TRICK ON THE CURL!', small: `${this.tricks}/${TRICKS_TO_BANK} - wait for the next curl` });
    } else {
      this.courseLeft -= FLAT_COST;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
      this.game.bus.emit('toast', { big: 'FLAT WAKE!', small: `A trick only scores on the curl -10 s (${this.tricks}/${TRICKS_TO_BANK})` });
    }
  }
  private updateGates() {
    this.gateBatch.visible = this.riding;
    const t = this.game.time;
    GATES.forEach(([x, z], i) => {
      const y = waterHeight(x, z, t);
      const next = this.riding && i === this.gate;
      const done = this.riding && i < this.gate;
      const sc = done ? 2.2 : next ? 3.3 + Math.sin(t * 4) * 0.3 : 2.8;
      this.gateDummy.position.set(x, y + 1.4 + Math.sin(t * 1.3 + i * 2.1) * 0.08, z);
      this.gateDummy.rotation.set(0, i * 0.9 + Math.sin(t * 0.4 + i) * 0.1, 0);
      this.gateDummy.scale.setScalar(sc);
      this.gateDummy.updateMatrix();
      this.gateBatch.setMatrixAt(i, this.gateDummy.matrix);
    });
  }

  private nearestBoat(): { x: number; z: number; yaw: number } | null {
    const boats = (this.game.feature<{ boats?: { position?: THREE.Vector3; yaw: number; wreck: boolean }[] }>('Boats')?.boats) ?? [];
    let best: { x: number; z: number; yaw: number } | null = null, bd = 1e9;
    for (const b of boats) if (!b.wreck && b.position) {
      const d = (b.position.x - JETTY_X) ** 2 + (b.position.z - JETTY_Z) ** 2;
      if (d < bd && d < 80 * 80) { bd = d; best = { x: b.position.x, z: b.position.z, yaw: b.yaw }; }
    }
    return best;
  }
  private spawnFoam(x: number, z: number, s: number) {
    if (this.foamParts.length >= FOAM_N) this.foamParts.shift();
    this.foamParts.push({ x, z, age: 0, life: 4.5, s });
  }
  private updateFoam(dt: number, bx: number, bz: number, byaw: number, moving: boolean) {
    this.foamAcc += dt;
    if (moving && this.foamAcc > 0.12) {
      this.foamAcc = 0;
      const sx = bx - Math.sin(byaw) * 3.4, sz = bz - Math.cos(byaw) * 3.4;
      this.spawnFoam(sx + (Math.random() - 0.5) * 1.6, sz + (Math.random() - 0.5) * 1.6, 1.4 + Math.random() * 1.2);
      this.spawnFoam(bx - Math.sin(byaw + 0.35) * 3.1, bz - Math.cos(byaw + 0.35) * 3.1, 1.1);
      this.spawnFoam(bx - Math.sin(byaw - 0.35) * 3.1, bz - Math.cos(byaw - 0.35) * 3.1, 1.1);
    }
    for (let i = 0; i < this.foamParts.length; i++) {
      const f = this.foamParts[i]; f.age += dt;
      const h = this.foam[i];
      if (!h) break;
      if (f.age >= f.life) { h.setVisible(false); this.foamParts.splice(i, 1); i--; continue; }
      const k = 1 - f.age / f.life;
      h.set(f.x, waterHeight(f.x, f.z, this.game.time) + 0.06, f.z, f.s * (1.6 - k * 0.6)).setColor(k > 0.5 ? 0xffffff : 0xbfe8f2);
    }
    for (let i = this.foamParts.length; i < this.foam.length; i++) this.foam[i].setVisible(false);
  }

  private updateRide(dt: number) {
    const inp = this.game.input;
    this.trickCd -= dt;
    this.curlAge += dt;
    const w = (this.game as any).weather;
    const windMag = Math.hypot(w?.wind?.x ?? 0, w?.wind?.z ?? 0);
    const rain = typeof w?.cur?.rain === 'number' ? w.cur.rain : 0;
    this.curlDur = CURL_BASE * THREE.MathUtils.clamp(0.8 + windMag * 0.06, 0.8, 1.35) * (rain > 0.3 ? 0.7 : 1);
    this.curling = (this.curlAge % CURL_PERIOD) < this.curlDur;
    this.curlMat.emissiveIntensity = this.curling ? 1.5 + Math.sin(this.game.time * 6) * 0.4 : 0.4;
    this.windTimer -= dt;
    if (this.windTimer <= 0) { this.windTimer = 20; this.windStr = 0.5 + Math.random() * 0.9; }
    const target = inp.down('KeyW') ? 15 : inp.down('KeyS') ? 2 : 7;
    this.speed += (target - this.speed) * Math.min(1, dt * 1.4);
    const steerRate = 1.15 * (0.35 + 0.65 * Math.min(1, this.speed / 15)) * (this.airH > 0 ? 0.55 : 1);
    if (inp.down('KeyA')) this.yaw += steerRate * dt;
    if (inp.down('KeyD')) this.yaw -= steerRate * dt;
    // wake fight: boat carves every 6 s, wake throws rider sideways; holding against it steadies drift
    this.carveT -= dt;
    if (this.carveT <= 0) { this.carveT = 6; this.carveDir *= -1; }
    this.carveAngle += (this.carveDir * 0.38 - this.carveAngle) * Math.min(1, dt * 2);
    const steer = inp.axis('KeyA', 'KeyD');
    const oldDrift = this.drift;
    this.drift += this.carveDir * 1.35 * dt * (0.4 + 0.6 * Math.min(1, this.speed / 10)) + steer * 2.1 * dt;
    if (steer * this.carveDir < 0) this.drift += this.carveDir * -1.2 * dt; // fighting the carve calms the wake
    this.drift = THREE.MathUtils.clamp(this.drift, -6, 6);
    const dDrift = this.drift - oldDrift;
    this.rideX += Math.sin(this.yaw) * this.speed * dt + Math.cos(this.yaw) * dDrift;
    this.rideZ += Math.cos(this.yaw) * this.speed * dt - Math.sin(this.yaw) * dDrift;
    this.driftCd -= dt;
    if (Math.abs(this.drift) > 3 && this.driftCd <= 0) {
      this.driftCd = 4; this.lostGates++; this.drift = 0;
      if (this.gate > 0) this.gate--;
      this.game.bus.emit('toast', { big: 'FLUNG SIDEWAYS!', small: this.gate > 0 || this.lostGates > 1 ? `Drift over 3 m - gate lost, back to gate ${this.gate + 1}` : 'Drift over 3 m - wake fight lost, re-thread the gate' });
    }
    const chop = Math.sin(this.game.time * 1.4 + this.rideX * 0.15) * 0.3 + Math.sin(this.rideZ * 0.2) * 0.15;
    const heelTarget = chop * this.windStr + this.carveDir * 0.35 + steer * -0.2 + (this.airH > 0 ? Math.sin(this.game.time * 6) * 0.15 : 0);
    this.heel += (heelTarget - this.heel) * Math.min(1, dt * 2);
    if (Math.abs(this.heel) > 1.15) { this.heelT += dt; if (this.heelT > 3) { this.endRide(true, false); return; } }
    else this.heelT = Math.max(0, this.heelT - dt * 2);
    if (this.airH <= 0 && inp.down('KeyE') && this.speed > 6) { this.airVy = 9.5; this.airH = 0.01; this.airT = 0; }
    if (this.airH > 0) {
      this.airVy -= 12 * dt; this.airH += this.airVy * dt; this.airT += dt;
      if (this.airH <= 0) {
        this.airH = 0; this.airVy = 0;
        if (this.airT > 1.5) {
          this.bonuses++; this.game.shake += 0.03;
          this.game.bus.emit('toast', { big: 'BIG AIR!', small: `Jump over 1.5 s - +${JUMP_BONUS} dollars bonus` });
        }
        this.airT = 0;
      }
    }
    const wh = waterHeight(this.rideX, this.rideZ, this.game.time);
    const feet = wh - 1.05 + Math.sin(this.game.time * 2.1) * 0.03 + this.airH;
    this.game.player.body.setTranslation({ x: this.rideX, y: feet + Player.HALF_H + Player.RADIUS, z: this.rideZ }, true);
    this.game.player.velocity.set(0, 0, 0);
    this.game.player.position.set(this.rideX, feet, this.rideZ);
    this.game.player.facing = this.yaw;
    this.rig.position.set(this.rideX, wh + 0.1 + this.airH, this.rideZ);
    this.rig.rotation.set(0, this.yaw, 0);
    this.boardMesh.rotation.set(this.heel * 0.5, 0, this.heel * 0.35);
    // tow boat trails 12 m behind on its own carved heading, rope from board to stern
    const boatYaw = this.yaw + this.carveAngle;
    const bx = this.rideX - Math.sin(boatYaw) * 12, bz = this.rideZ - Math.cos(boatYaw) * 12;
    const bwh = waterHeight(bx, bz, this.game.time);
    this.towBoat.position.set(bx, bwh + 0.15, bz);
    this.towBoat.rotation.set(Math.sin(this.game.time * 1.7) * 0.03, boatYaw, this.carveAngle * 0.35 + Math.sin(this.game.time * 1.3) * 0.04);
    this.curlMesh.position.set(bx - Math.sin(boatYaw) * 2.4, bwh + 0.5, bz - Math.cos(boatYaw) * 2.4);
    this.curlMesh.rotation.y = boatYaw;
    this.curlMesh.scale.set(1.7, this.curling ? 1.5 + Math.sin(this.game.time * 5) * 0.25 : 0.3, 1.7);
    if (this.trickCd <= 0) (this.game as any).interact?.offer({ id: 'wakeboard-curl-trick', x: this.rideX, y: 1, z: this.rideZ, r: 6, priority: 10, vehicleOk: true, label: this.curling ? `Ride the curl - trick ${this.tricks + 1}/${TRICKS_TO_BANK}` : `Flat wake - trick costs ${FLAT_COST} s (${this.tricks}/${TRICKS_TO_BANK})`, act: () => this.doTrick() });
    this.updateFoam(dt, bx, bz, boatYaw, this.speed > 1);
    _dir.set(bx - this.rideX, (bwh + 0.5) - (wh + 0.1 + this.airH), bz - this.rideZ);
    const len = Math.max(0.1, _dir.length());
    _mid.set((bx + this.rideX) / 2 - this.rideX, (bwh + 0.5 + wh + 0.1 + this.airH) / 2 - (wh + 0.1 + this.airH), (bz + this.rideZ) / 2 - this.rideZ);
    this.ropeMesh.position.copy(_mid);
    this.ropeMesh.scale.set(1, len, 1);
    this.ropeMesh.quaternion.setFromUnitVectors(_up, _dir.normalize());
    this.courseLeft -= dt;
    if (this.gate < GATES.length && Math.hypot(this.rideX - GATES[this.gate][0], this.rideZ - GATES[this.gate][1]) < 7) {
      this.gate++; this.game.shake += 0.02;
      if (this.gate >= GATES.length) { this.endRide(false, true); return; }
      this.game.bus.emit('toast', { big: `GATE ${this.gate} OF 5`, small: 'Next gate - follow the gold blip' });
    }
    if (this.gate < GATES.length) this.game.frameBlips.push({ x: GATES[this.gate][0], z: GATES[this.gate][1], color: '#ffd23f' });
    const body = `${this.curling ? 'WAKE CURLING - TRICK NOW!' : 'FLAT WAKE - wait for the curl'} - tricks ${this.tricks}/${TRICKS_TO_BANK} - GATES ${this.gate}/5 - ${Math.max(0, Math.ceil(this.courseLeft))} s - drift ${this.drift.toFixed(1)}m`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${Math.max(0, Math.min(100, this.courseLeft / COURSE_TIME * 100))}%`;
    this.pMark.style.left = `${(THREE.MathUtils.clamp(this.heel, -1, 1) * 50 + 50).toFixed(1)}%`;
    if (this.courseLeft <= 0 || this.game.time > this.rentalUntil) this.endRide(false, false);
  }

  private startRescue() {
    if (this.rescueT >= 0) return;
    this.rescueT = 0;
    this.callActive = false; this.swimmer.visible = false;
    this.game.bus.emit('toast', { big: 'TOWING THEM IN', small: 'The tow boat drags the swimmer to the jetty...' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.liveFront.visible = this.riding || this.rescueT >= 0;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff6a2a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.riding) { this.updateRide(dt); if (this.riding) this.updateGates(); return; }
    if (Math.hypot(p.x - 480, p.z - 630) < 300) this.updateGates();
    // swimmer-in-trouble calls, daytime only
    if (this.open() && this.rescueT < 0) {
      this.callTimer -= dt;
      if (this.callTimer <= 0) {
        this.callTimer = 90 + Math.random() * 60;
        if (!this.callActive) {
          this.callActive = true;
          this.callX = 450 + Math.random() * 45; this.callZ = 612 + Math.random() * 40;
          this.swimmer.position.set(this.callX, waterHeight(this.callX, this.callZ, this.game.time), this.callZ);
          this.swimmer.visible = true;
          this.game.bus.emit('toast', { big: 'SWIMMER IN TROUBLE', small: 'E at the radio desk to tow them in' });
        }
      }
      if (this.callActive) {
        this.swimmer.position.y = waterHeight(this.callX, this.callZ, this.game.time) + Math.sin(this.game.time * 2.2) * 0.08;
        this.swimmer.rotation.y = this.game.time * 0.7;
        this.game.frameBlips.push({ x: this.callX, z: this.callZ, color: '#ff3a3a' });
      }
    }
    if (this.rescueT >= 0) {
      this.rescueT += dt;
      const f = Math.min(1, this.rescueT / 12);
      this.towBoat.visible = true;
      this.towBoat.position.set(
        this.callX + (JETTY_X - this.callX) * f,
        waterHeight(this.callX + (JETTY_X - this.callX) * f, this.callZ + (JETTY_Z + 6 - this.callZ) * f, this.game.time) + 0.15,
        this.callZ + (JETTY_Z + 6 - this.callZ) * f);
      this.towBoat.rotation.y = Math.atan2(JETTY_X - this.callX, JETTY_Z + 6 - this.callZ);
      this.updateFoam(dt, this.towBoat.position.x, this.towBoat.position.z, this.towBoat.rotation.y, true);
      if (f >= 1) {
        this.towBoat.visible = false; this.rescueT = -1;
        const pay = 100 + Math.round(Math.random() * 150);
        this.game.bus.emit('cash', { amount: pay, reason: 'swimmer rescue' });
        this.game.bus.emit('toast', { big: 'RESCUED!', small: `Swimmer towed to the jetty - +${pay} dollars` });
      }
    }
    if (this.open() && !this.game.player.vehicle && this.dist(JETTY_X - 5, 512) < 4)
      (this.game as any).interact?.offer({ id: 'wakeboard-rent-jetty', x: JETTY_X - 5, y: 1, z: 512, r: 4, priority: 3, label: `Rent board - ${RENT_PRICE} dollars - 5 gates, fight the wake`, act: () => { this.fromJetty = true; this.startRide(); } });
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'WAKEBOARD SCHOOL — CLOSED (08:00-19:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearRack = false;
    for (const r of this.racks) if (this.dist(r.x + 1.1, r.z) < 2.3) { nearRack = true; break; }
    const nearRadio = this.dist(this.radioPos.x, this.radioPos.z - 1.2) < 2.5;
    this.hint.textContent = nearRack ? `E — Rent board · ${RENT_PRICE} dollars · 5 gates for up to 350` :
      nearRadio && this.callActive ? 'E — TOW THE SWIMMER IN (100-250 dollars)' :
      nearRadio ? 'Radio desk — no calls right now' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (nearRack) (this.game as any).interact?.offer({ id: 'wakeboard-rent', x: CX - 7.2, y: 1, z: CZ, r: 4, priority: 3, label: `Rent board - ${RENT_PRICE} dollars - 5 gates, fight the wake`, act: () => { this.fromJetty = false; this.startRide(); } });
    if (nearRadio && this.callActive) (this.game as any).interact?.offer({ id: 'wakeboard-rescue', x: this.radioPos.x, y: 1, z: this.radioPos.z - 1.2, r: 4, priority: 4, label: 'Tow the swimmer in - 100-250 dollars', act: () => this.startRescue() });
  }

  busy() { return this.riding || this.rescueT >= 0; }

  dispose() {
    this.disposed = true;
    this.riding = false;
    this.game.player.frozen = false;
    for (const root of [this.rig, this.towBoat, this.swimmer]) {
      root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
      this.game.gfx.scene.remove(root);
    }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.liveFront);
    this.game.gfx.scene.remove(this.jettyGroup);
    this.game.gfx.scene.remove(this.foamOwner);
    for (const c of this.room?.bodies ?? []) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    for (const h of this.foam) h.remove();
    this.foam.length = 0; this.foamParts.length = 0;
    this.gateBatch?.dispose();
    this.gateRing?.remove();
    this.signMat?.dispose();
    for (const m of this.frontMeshes) m.geometry.dispose();
    this.frontMeshes.length = 0;
    if (this.curlMesh) { this.game.gfx.scene.remove(this.curlMesh); this.curlMesh.geometry.dispose(); }
    this.curlMat?.dispose();
    this.panel.remove(); this.hint.remove();
    delete (this.game as any).wakeboard;
  }
}
