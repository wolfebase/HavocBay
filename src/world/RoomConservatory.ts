/**
 * S180 / S3282 - The Bayline Conservatory: a 24 x 14 m walk-in music school at block centre (-451, 287) on
 * Sunset Shore, north door at (-451, 279) facing -z. Built on the Room / INTERIORS pattern (id
 * 'conservatory'), so InteriorLife opens the door and portal-culls the room. Inside: a recital hall
 * (30 instanced seats, 4 m stage, grand piano, 3 music stands), 6 practice rooms behind glazed
 * partitions, a sheet-music shop and a cafe corner, with 1 conductor, 4 teachers and 8 students.
 * The stucco front wears gold trim and a neon CONSERVATORY sign over the north door. DO: the practice
 * piano audition (3 hits in 30 s), the sheet-music counter (6 dollars, +10 HP), the 19:00 recital
 * ensemble, and the Tempo Chase: pay PAY.petty at the stage, then play on the conductor beat for
 * 8 good beats in 90 s - the conductor quickens and slows, so follow the baton, not a fixed bar.
 * A wrong beat costs 10 s; 8 beats pay PAY.job. Open 08:00-21:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -451, CZ = 287;
const W = 24, D = 14, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0x8a5f36, WOOD_D = 0x5c3f22, CREAM = 0xf2e9d2, PALE = 0xdcc9a4, VELVET = 0x7a2430, VELVET_D = 0x551a24;
const TEAL = 0x2a6a6a, BRASS = 0xc9a24a, BLACK = 0x1c1c20, STEEL = 0x9aa2a8, RED = 0xa83a2a;
const AUDIT_TIME = 30, RECITAL_TIME = 300, RECITAL_BEATS = 20;
const CHASE_TIME = 90, CHASE_BEATS = 8, BEAT_WINDOW = 0.3;

interface Person { x: number; z: number; yaw: number; phase: number; kind: 'conductor' | 'teacher' | 'student'; seatY: number; }

export class RoomConservatory implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private tempoMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private root!: THREE.Group;
  private baton: THREE.Group | null = null;
  private blip = { x: CX, z: CZ, color: '#f4d47a', size: 8 };
  private people: Person[] = [];
  private persons!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private pianoSpots: { x: number; z: number }[] = [];
  private stagePos = { x: CX - 1, z: CZ - 4.6 };
  private scorePos = { x: CX - 9, z: CZ + 4.6 };
  private mode: 'none' | 'audition' | 'recital' | 'chase' = 'none';
  private mLeft = 0;
  private hits = 0;
  private good = 0;
  private chaseElapsed = 0;
  private beatT = 1.2;
  private beatGrace = 0;
  private beatInterval = 0.79;
  private beatPulse = 0;
  private beatArmed = false;
  private bpm = 76;
  private expectA = true;
  private phase = 0;
  private startX = 0;
  private startZ = 0;
  private scoreReady = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).conservatory = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,14,8,.92);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#f4d47a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#8a6d2e,#f4d47a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#332810;border:1px solid #c9a24a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      students: this.people.filter((p) => p.kind === 'student').length,
      people: this.people.length, mode: this.mode, hits: this.hits, beats: this.good,
      bpm: Math.round(this.bpm), chase: this.mode === 'chase', tempo: +this.beatPulse.toFixed(2),
      audition: this.mode === 'audition', tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 21; }
  private recitalOpen() { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'conservatory-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Conservatory', this.game.world, root, 0xffe2b0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 25; i++) for (let j = 0; j < 15; j++)
      k.box(this.X(-HW + 0.48 + i * 0.96), FY, this.Z(-HD + 0.47 + j * 0.93), 0.96, 0.02, 0.93, (i + j) % 2 ? 0xa98a5e : 0x7d5f38, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PALE);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PALE); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.2), FY, this.Z(-HD), 11.6, H, 0.15, PALE);
    r.solid(this.X(-6.2), FY, this.Z(-HD), 5.8, H / 2, 0.08);
    k.box(this.X(6.2), FY, this.Z(-HD), 11.6, H, 0.15, PALE);
    r.solid(this.X(6.2), FY, this.Z(-HD), 5.8, H / 2, 0.08);
    k.box(CX, FY + 2.3, this.Z(-HD), 2.4, H - 2.3, 0.15, PALE);
    r.solid(CX, FY + 2.3, this.Z(-HD), 1.2, (H - 2.3) / 2, 0.08);
    k.box(this.X(HW), FY + 1.05, this.Z(-1), 0.04, 1.5, 3.2, 0x9ac4d8, 0, 0.6);
    pane(r.ext, this.X(HW), FY + 1.1, this.Z(-1), 0.04, 1.4, 3.2, 'conservatory-glass-e');
    r.window(this.X(HW), FY + 1.8, this.Z(-1), 1, 0, 1.6);
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(-1), 0.05, 1.4, 3.2, 0xffd9a0, 'conservatory-impostor-e'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f0e0, true);
    for (const u of [-9, -4, 1, 6, 10]) for (const v of [-4.5, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.6);
    for (const [u, v] of [[-9, 0], [-1, -3], [4, 1.5], [9.5, -2]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, BRASS, 3.4);
    this.buildStage(r);
    this.buildSeats(r);
    this.buildPracticePianos(r);
    this.buildPracticeRooms(r);
    this.buildShop(r);
    this.buildCafe(r);
    this.buildPeople();
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.5, doorMaterial(), 0xc9a24a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-9.6), y: FY, z: this.Z(0), yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Conservatory@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0xdcc9a4, false, 3);
    ex.flush(r.ext, 'conservatory-shell', sharedDressMaterial(), 420, true);
    this.buildFront(root);
    this.buildTempoLight(r);
  }

  /** Stucco front: gold trim already rides the shell; six PropKit props dress the north door, door lane clear. */
  private buildFront(root: THREE.Group) {
    props.add(root, 'neon', { x: CX, y: FY + H + 0.62, z: this.Z(-HD) - 0.12, rotY: Math.PI, text: 'CONSERVATORY', color: 0xf4d47a });
    props.add(root, 'lamp', { x: this.X(-8), z: this.Z(-16) });
    props.add(root, 'bench', { x: this.X(8), z: this.Z(-16), rotY: Math.PI });
    props.add(root, 'stall', { x: this.X(-8.5), z: this.Z(-12), rotY: Math.PI, text: 'SCORES', color: 0xc9a24a });
    props.add(root, 'desk', { x: this.X(8.5), z: this.Z(-12), rotY: Math.PI, text: 'TICKETS' });
    props.add(root, 'floodlight', { x: this.X(-6), z: this.Z(-13), rotY: Math.PI / 2 });
  }

  /** One unique emissive material shared by the conductor baton tip and the hall lamp: both pulse with the tempo. */
  private buildTempoLight(r: Room) {
    this.tempoMat = mats.unique({ color: 0xffd27a, emissive: 0xffb830, emissiveIntensity: 0.8, roughness: 0.3 });
    const baton = new THREE.Group();
    baton.position.set(this.X(-5.4), FY + 0.42 + 0.95, this.Z(-4.5));
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.55, 0.04), mats.std({ color: 0x3a2410, roughness: 0.6 }));
    shaft.position.y = 0.28; shaft.castShadow = false;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), this.tempoMat);
    tip.position.y = 0.56; tip.castShadow = false;
    baton.add(shaft, tip); baton.rotation.x = -0.7;
    r.group.add(baton); this.baton = baton;
    const lamp = new THREE.Group();
    lamp.position.set(CX, FY + H - 0.15, CZ);
    const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.35, 6), mats.std({ color: 0x222222, roughness: 0.8 }));
    cord.position.y = 0.18;
    const shade = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.28, 14, 1, true), mats.std({ color: BRASS, roughness: 0.35, metalness: 0.7 }));
    shade.position.y = -0.08; shade.castShadow = false;
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), this.tempoMat);
    bulb.position.y = -0.22; bulb.castShadow = false;
    lamp.add(cord, shade, bulb); r.group.add(lamp);
  }

  private chaseBpm(elapsed: number) {
    return Math.max(58, Math.min(132, 76 + 36 * (elapsed / CHASE_TIME) + 9 * Math.sin(elapsed * 0.45)));
  }

  /** Conductor beat clock: fires a pulse, arms the chase window, swings the baton and pulses the hall lamp. */
  private stepTempo(dt: number) {
    this.beatT -= dt;
    if (this.beatT <= 0) {
      this.beatPulse = 1;
      this.beatInterval = 60 / (this.mode === 'chase' ? this.chaseBpm(this.chaseElapsed) : 76 + 8 * Math.sin(this.game.time * 0.1));
      this.beatT = this.beatInterval;
      if (this.mode === 'chase') { this.beatGrace = BEAT_WINDOW; this.beatArmed = true; }
    }
    if (this.beatGrace > 0) this.beatGrace = Math.max(0, this.beatGrace - dt);
    this.beatPulse = Math.max(0, this.beatPulse - dt * 3.2);
    if (this.mode === 'chase') this.bpm = this.chaseBpm(this.chaseElapsed);
    this.tempoMat.emissiveIntensity = 0.7 + this.beatPulse * 2.3 + this.game.gfx.night * 0.3;
    if (this.baton) this.baton.rotation.x = -0.7 + (1 - Math.max(0, this.beatT) / this.beatInterval) * 1.25;
  }

  private piano(k: DressKit, r: Room, x: number, z: number, yaw: number, bench = true) {
    const g = new THREE.Group(); void g;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const px = (dx: number, dz: number) => [x + dx * c - dz * s, z + dx * s + dz * c] as const;
    const [bx, bz] = px(0, 0); k.box(bx, FY, bz, 1.5, 1.15, 0.65, BLACK, yaw);
    const [kx, kz] = px(0, 0.34); k.box(kx, FY + 1.15, kz, 1.35, 0.06, 0.12, CREAM, yaw);
    const [lx, lz] = px(0, -0.1); k.prism(lx, FY + 1.45, lz, 0.55, 0.5, WOOD_D, 4);
    if (bench) { const [ex, ez] = px(0, 1.0); k.box(ex, FY, ez, 1.1, 0.45, 0.35, WOOD_D, yaw); }
    r.solid(x, FY, z, 0.8, 0.6, 0.4);
  }

  private buildStage(r: Room) {
    const k = r.kit, X = (u: number) => this.X(u - 4.7); // beside the door, not across it
    k.box(X(-1), FY, this.Z(-5.4), 8.5, 0.42, 3.2, WOOD_D);
    k.box(X(-1), FY + 0.42, this.Z(-3.85), 8.5, 0.06, 0.12, BRASS, 0, 1.4);
    r.solid(X(-1), FY, this.Z(-5.4), 4.25, 0.25, 1.6);
    const [gx, gz] = [X(-3.2), this.Z(-5.6)];
    k.box(gx, FY + 0.42, gz, 2.3, 0.85, 1.1, BLACK);
    k.box(gx, FY + 1.27, gz, 2.3, 0.06, 1.1, CREAM);
    k.prism(gx, FY + 1.7, gz - 0.4, 0.65, 0.7, WOOD_D, 4);
    k.box(gx + 1.4, FY + 0.42, gz + 0.7, 1.1, 0.45, 0.35, WOOD_D);
    for (let i = 0; i < 3; i++) {
      const sx = X(-4 + i * 3.2), sz = this.Z(-4.6);
      k.box(sx, FY + 0.42, sz, 0.05, 1.15, 0.05, STEEL);
      k.box(sx, FY + 1.6, sz, 0.75, 0.55, 0.03, BLACK, 0, 0.6);
      k.lump(sx, FY + 1.78, sz, 0.32, 0.22, 0.02, CREAM, 0, 0.4);
    }
    this.people.push({ x: X(-1), z: this.Z(-4.5), yaw: 0, phase: 0.3, kind: 'conductor', seatY: FY + 0.42 });
  }

  private buildSeats(r: Room) {
    const seatGeo = new THREE.BoxGeometry(0.55, 0.07, 0.5); seatGeo.translate(0, 0.45, 0);
    const backGeo = new THREE.BoxGeometry(0.55, 0.65, 0.06); backGeo.translate(0, 0.85, 0.26);
    const geo = mergeGeo([seatGeo, backGeo]);
    const mat = mats.std({ vertexColors: true, roughness: 0.6 });
    const inst = new THREE.InstancedMesh(geo, mat, 30);
    const dummy = new THREE.Object3D(); const col = new THREE.Color();
    let i = 0;
    for (let row = 0; row < 5; row++) for (let c = 0; c < 6; c++) {
      dummy.position.set(this.X(-8.5 + c * 3.4), FY, this.Z(0.2 + row * 1.2));
      dummy.rotation.set(0, Math.PI, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
      inst.setColorAt(i, col.setHex(row % 2 ? VELVET : VELVET_D)); i++;
      r.seat(this.X(-8.5 + c * 3.4), FY, this.Z(0.2 + row * 1.2), Math.PI);
    }
    inst.name = 'conservatory-seats'; inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    r.group.add(inst);
  }

  private buildPracticePianos(r: Room) {
    for (let i = 0; i < 3; i++) {
      const z = this.Z(-3.5 + i * 3.5);
      this.piano(r.kit, r, this.X(-10.9), z, -Math.PI / 2); // keys and bench on the room's side, not in the wall
      this.pianoSpots.push({ x: this.X(-9.5), z });
      if (i < 2) this.people.push({ x: this.X(-10.17), z, yaw: -Math.PI / 2, phase: 1.1 + i * 1.3, kind: 'student', seatY: FY - 0.07 }); // on the bench
      if (i === 1) this.people.push({ x: this.X(-9.7), z: this.Z(0.85), yaw: -Math.PI / 2 - 0.5, phase: 2.2, kind: 'teacher', seatY: FY });
    }
  }

  private buildPracticeRooms(r: Room) {
    const k = r.kit;
    for (const v of [-2.3, 2.3]) {
      k.box(this.X(9.2), FY, this.Z(v), 4.6, H, 0.08, PALE);
      k.box(this.X(9.2), FY + 1.05, this.Z(v), 4.6, 0.05, 0.06, BRASS, 0, 1.2);
      pane(r.ext, this.X(9.2), FY + 1.1, this.Z(v), 4.6, 1.5, 0.03, `conservatory-room-glass-${v}`);
      r.solid(this.X(9.2), FY, this.Z(v), 2.3, H / 2, 0.05);
    }
    k.box(this.X(11.4), FY, CZ, 0.08, H, D, PALE); r.solid(this.X(11.4), FY, CZ, 0.05, H / 2, HD);
    const cells: [number, number][] = [[8.2, -5.2], [10.2, -5.2], [8.2, 0], [10.2, 0], [8.2, 5.2], [10.2, 5.2]];
    cells.forEach(([u, v], i) => {
      k.box(this.X(u), FY, this.Z(v), 1.3, 0.9, 0.55, WOOD_D);
      k.box(this.X(u), FY + 0.9, this.Z(v), 1.2, 0.05, 0.5, CREAM);
      this.people.push({ x: this.X(u - 0.9), z: this.Z(v), yaw: Math.PI / 2, phase: 0.7 + i * 0.9, kind: i % 3 === 0 ? 'teacher' : 'student', seatY: FY });
    });
  }

  private buildShop(r: Room) {
    const k = r.kit;
    k.box(this.X(-9), FY, this.Z(4.6), 4.6, 0.95, 1.0, WOOD_D);
    k.box(this.X(-9), FY + 0.95, this.Z(4.6), 4.8, 0.06, 1.1, WOOD);
    const cols = [RED, TEAL, BRASS, VELVET, STEEL, GREEN0];
    for (let shelf = 0; shelf < 3; shelf++) {
      k.box(this.X(-11.4), FY + 0.5 + shelf * 0.55, this.Z(2.2), 0.08, 0.05, 5.5, WOOD_D);
      for (let i = 0; i < 10; i++) k.box(this.X(-11.35), FY + 0.58 + shelf * 0.55, this.Z(-0.4 + i * 0.52), 0.12, 0.34, 0.36, cols[(i + shelf) % cols.length]);
    }
    r.solid(this.X(-9), FY, this.Z(4.6), 2.3, 0.5, 0.55);
    r.look(this.X(-9), FY, this.Z(3.4), 0);
    this.people.push({ x: this.X(-9), z: this.Z(3.6), yaw: 0, phase: 2.8, kind: 'teacher', seatY: FY });
  }

  private buildCafe(r: Room) {
    const k = r.kit;
    k.box(this.X(-6.5), FY, this.Z(6), 3.6, 0.95, 0.9, TEAL);
    k.box(this.X(-6.5), FY + 0.95, this.Z(6), 3.8, 0.06, 1.0, WOOD);
    for (let i = 0; i < 3; i++) {
      const x = this.X(-8 + i * 2.2), z = this.Z(4.8);
      k.lump(x, FY + 0.72, z, 0.45, 0.05, 0.45, CREAM);
      k.box(x, FY, z, 0.07, 0.7, 0.07, WOOD_D);
      if (i < 2) this.people.push({ x: x + 0.9, z: z + 0.5, yaw: -2.4, phase: 1.7 + i * 1.1, kind: 'student', seatY: FY });
    }
    r.solid(this.X(-6.5), FY, this.Z(6), 1.8, 0.5, 0.5);
  }

  private buildPeople() {
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8); body.translate(0, 0.68, 0);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.5, 0);
    const geo = mergeGeo([body, head]);
    const mat = mats.std({ vertexColors: true, roughness: 0.7 });
    this.persons = new THREE.InstancedMesh(geo, mat, this.people.length);
    this.persons.name = 'conservatory-people';
    const col = new THREE.Color();
    const cols = [0x2a2a30, 0x8a2a2a, 0x2a6a72, 0xd8a838, 0x3a6ab8, 0x6b4a8a, 0x2f8a6b, 0xb85a2a, 0x4a4a52, 0x9a3a5a, 0x1f5a5a, 0x7a5a2a, 0x5a2a4a];
    this.people.forEach((p, i) => this.persons.setColorAt(i, col.setHex(cols[i % cols.length])));
    if (this.persons.instanceColor) this.persons.instanceColor.needsUpdate = true;
    this.room.group.add(this.persons);
    const who = this.people;
    this.folk = dressPeople(this.persons, 'casual', { trial: true, owner: this.persons, still: () => true, act: (i) => (who[i].seatY < FY ? 'sit' : who[i].kind === 'conductor' ? 'dance' : who[i].kind === 'teacher' ? 'talk' : who[i].yaw < -2 ? 'stand' : 'work'), look: (i) => (who[i].kind === 'conductor' ? { bag: null, top: 0xf4f4f0, jacket: 0x16161a, bottom: 0x16161a } : { bag: null }) });
  }

  private tickRoom(t: number, dt: number) {
    void dt;
    const open = this.open();
    this.persons.visible = open;
    if (!open) return;
    const dummy = new THREE.Object3D();
    this.people.forEach((p, i) => {
      const sway = p.kind === 'conductor' ? Math.sin(t * 2.2 + p.phase) * 0.35 : Math.sin(t * 0.6 + p.phase) * (p.seatY < FY ? 0.03 : 0.12);
      dummy.position.set(p.x, p.seatY + (p.kind === 'student' ? 0 : 0), p.z);
      dummy.rotation.set(0, p.yaw + sway, 0);
      dummy.scale.setScalar(1); dummy.updateMatrix();
      this.persons.setMatrixAt(i, dummy.matrix);
    });
    this.persons.instanceMatrix.needsUpdate = true;
  }

  private marker() { const p = this.phase % 2; return p < 1 ? p : 2 - p; }
  private show(title: string) { this.pTitle.textContent = title; this.panel.style.display = 'block'; this.hint.style.opacity = '0'; }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }
  private endMode(pay: boolean, kind: string) {
    if (pay) {
      const gain = kind === 'audition' ? 100 + Math.round(Math.random() * 150) : kind === 'chase' ? PAY.job : 150 + Math.round(Math.random() * 150);
      this.game.bus.emit('cash', { amount: gain, reason: `conservatory ${kind}` });
      this.game.bus.emit('toast', { big: kind === 'audition' ? 'AUDITION PASSED' : kind === 'chase' ? 'ENSEMBLE BANKED' : 'RECITAL ENCORE', small: `Standing ovation - +${gain} dollars` });
    } else {
      this.game.bus.emit('toast', { big: kind === 'audition' ? 'AUDITION ENDED' : kind === 'chase' ? 'TEMPO CHASE ENDED' : 'RECITAL ENDED', small: 'No pay - the hall stays quiet' });
    }
    this.mode = 'none'; this.beatArmed = false; this.hidePanel();
  }

  private startChase() {
    if (!charge(this.game, PAY.petty, 'conservatory tempo chase')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.mode = 'chase'; this.mLeft = CHASE_TIME; this.chaseElapsed = 0; this.good = 0;
    this.beatT = 0.9; this.beatGrace = 0; this.beatArmed = false; this.beatPulse = 0;
    this.startX = this.stagePos.x; this.startZ = this.stagePos.z;
    this.show('TEMPO CHASE'); this.pBody.textContent = 'Play on the baton flash - 8 beats';
  }

  private playBeat() {
    if (this.mode !== 'chase' || !this.beatArmed) return;
    if (this.beatGrace > 0 || this.beatT <= BEAT_WINDOW) {
      this.good++; this.beatArmed = false; this.beatGrace = 0;
      if (this.good >= CHASE_BEATS) { this.endMode(true, 'chase'); return; }
    } else {
      this.mLeft = Math.max(0, this.mLeft - 10); this.beatArmed = false;
      this.game.shake += 0.02;
      this.game.bus.emit('toast', { big: 'OFF THE BEAT', small: '-10 s - wait for the baton flash' });
    }
  }

  private updateChase(dt: number) {
    this.mLeft -= dt; this.chaseElapsed += dt;
    const body = `TEMPO ${Math.round(this.chaseBpm(this.chaseElapsed))} BPM - ${this.good}/${CHASE_BEATS} BEATS - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.good / CHASE_BEATS * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(Math.min(1, this.beatPulse) * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false, 'chase');
  }

  private updateAudition(dt: number) {
    this.mLeft -= dt; this.phase += dt / 1.4;
    const m = this.marker();
    if (this.game.input.pressed('KeyE') && m >= 0.42 && m <= 0.58) {
      this.hits++;
      this.game.bus.emit('toast', { big: 'IN TIME', small: `${this.hits}/3 - keep the beat` });
      if (this.hits >= 3) { this.endMode(true, 'audition'); return; }
    }
    const body = `HIT E IN THE GREEN ZONE - ${this.hits}/3 - ${Math.max(0, Math.ceil(this.mLeft))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.hits / 3 * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(m * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false, 'audition');
  }

  private updateRecital(dt: number) {
    this.mLeft -= dt; this.phase += dt / 1.1;
    const m = this.marker();
    const inZone = m >= 0.42 && m <= 0.58;
    const wantA = this.expectA;
    if (inZone && this.game.input.pressed(wantA ? 'KeyA' : 'KeyD')) {
      this.good++; this.expectA = !this.expectA;
      if (this.good >= RECITAL_BEATS) { this.endMode(true, 'recital'); return; }
    } else if (inZone && this.game.input.pressed(wantA ? 'KeyD' : 'KeyA')) {
      this.game.shake += 0.01;
      this.game.bus.emit('toast', { big: 'WRONG HAND', small: `Next beat wants ${wantA ? 'A' : 'D'}` });
    }
    const body = `${this.good}/${RECITAL_BEATS} BEATS - next: ${this.expectA ? 'A' : 'D'} in the green zone - ${Math.max(0, Math.ceil(this.mLeft))} s`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.good / RECITAL_BEATS * 100).toFixed(1)}%`;
    this.pMark.style.left = `${(m * 100).toFixed(1)}%`;
    if (this.mLeft <= 0) this.endMode(false, 'recital');
  }

  private startAudition(spot: { x: number; z: number }) {
    if (this.game.player.cash < 10) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'The audition fee is 10 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -10, reason: 'conservatory audition' });
    this.mode = 'audition'; this.mLeft = AUDIT_TIME; this.hits = 0; this.phase = 0;
    this.startX = spot.x; this.startZ = spot.z;
    this.show('PIANO AUDITION'); this.pBody.textContent = 'Hit E in the green zone 3 times';
  }

  private startRecital() {
    this.mode = 'recital'; this.mLeft = RECITAL_TIME; this.good = 0; this.expectA = true; this.phase = 0;
    this.startX = this.stagePos.x; this.startZ = this.stagePos.z;
    this.show('RECITAL ENSEMBLE'); this.pBody.textContent = 'Alternate A / D on the beat';
  }

  private buyScore() {
    if (this.game.time < this.scoreReady) return;
    if (this.game.player.cash < 6) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A score costs 6 dollars' }); return; }
    this.game.bus.emit('cash', { amount: -6, reason: 'conservatory score' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.scoreReady = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'SCORE BOUGHT', small: 'Fresh sheet music - +10 HP' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    if (Math.hypot(p.x - CX, p.z - CZ) < 600) this.stepTempo(dt);
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 7) { this.endMode(false, this.mode); return; }
      if (this.mode === 'chase' && this.dist(this.stagePos.x, this.stagePos.z) < 4) {
        (this.game as any).interact?.offer({ id: 'conservatory-chase-play', x: this.stagePos.x, y: 1, z: this.stagePos.z, r: 4, priority: 6, hold: 0.25, label: 'Play on the beat - hold on the baton flash', act: () => this.playBeat() });
      }
      if (this.mode === 'audition') this.updateAudition(dt);
      else if (this.mode === 'chase') this.updateChase(dt);
      else this.updateRecital(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE BAYLINE CONSERVATORY - CLOSED (08:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    this.hint.style.opacity = '0';
    const interact = (this.game as any).interact;
    if (!interact) return;
    for (const s of this.pianoSpots) if (this.dist(s.x, s.z) < 2.6) {
      interact.offer({ id: 'conservatory-audition', x: s.x, y: 1, z: s.z, r: 3, priority: 4, label: 'Piano audition - 10 dollars, 3 hits in 30 s', act: () => this.startAudition(s) });
    }
    if (this.dist(this.stagePos.x, this.stagePos.z) < 3.2) {
      if (this.recitalOpen()) interact.offer({ id: 'conservatory-recital', x: this.stagePos.x, y: 1, z: this.stagePos.z, r: 4, priority: 5, label: 'Join the recital ensemble - 20 beats, 150-300 dollars', act: () => this.startRecital() });
      else interact.offer({ id: 'conservatory-chase', x: this.stagePos.x, y: 1, z: this.stagePos.z, r: 4, priority: 4, label: `Tempo Chase - ${PAY.petty} dollars, 8 beats in 90 s`, act: () => this.startChase() });
    }
    if (this.dist(this.scorePos.x, this.scorePos.z) < 2.6 && this.game.time >= this.scoreReady) {
      interact.offer({ id: 'conservatory-score', x: this.scorePos.x, y: 1, z: this.scorePos.z, r: 3, priority: 4, label: 'Buy a score - 6 dollars, +10 HP', act: () => this.buyScore() });
    }
  }

  dispose() {
    this.mode = 'none';
    this.hint.remove(); this.panel.remove();
    this.tempoMat?.dispose();
    this.root?.parent?.remove(this.root);
    delete (this.game as any).conservatory;
  }
}

const GREEN0 = 0x3f8a4a;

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
