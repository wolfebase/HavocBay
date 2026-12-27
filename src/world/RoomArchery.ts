/**
 * S195 — The Archery Loft: a 20 x 12 m walk-in archery hall at (-153, -559),
 * south door at (-153, -553) facing +z. Built on the Room / INTERIORS pattern (id 'archery'),
 * so InteriorLife opens the door and portal-culls it. Inside: 4 indoor shooting lanes 12 m
 * deep with retractable round targets, a 3D course corner (fox + rabbit stands), a quiver
 * rack, a wax and string bench, a scoreboard and a viewing rail; 1 instructor and 6 archers.
 * Real play: E at a lane for a 10 dollar 3-minute session - A/D to aim, hold E to draw
 * (power sweeps 0-100%, overdrawing shakes the aim), release to loose; 8 hits on 10 arrows
 * pays 100-250 dollars, a bullseye pays a 25 dollar bonus. E at the 3D course for a 15
 * dollar pass - hit fox then rabbit in order within 5 minutes for 150-300 dollars.
 * E at the wax bench for a 5 dollar arrow wax restoring 10 HP (30 s cooldown).
 * Open 09:00-21:00. debug() for the on-air test.
 * Written with a north door; turnRoom() turns it round, so player positions go through turned().
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { turnRoom, turned } from './RoomTurn';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -153, CZ = -559;
const W = 20, D = 12, FY = 0.18, H = 4.2, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD2 = 0x6e4c28, MAT = 0x2f6a4a, DARK = 0x23242a, CREAM = 0xf2ead8;
const RED = 0xc0283a, GOLD = 0xd9a83a, TEAL = 0x1f7a8a, PURPLE = 0x6a2f8a, STEEL = 0x8a9096;
const LANE_X = [-7.5, -2.5, 2.5, 7.5];
const SHOOT_Z = 126.5, TARGET_Z = 118.6;
const LANE_COST = 10, COURSE_COST = 15, WAX_COST = 5, WAX_HEAL = 10;
const FOX = { x: 376.6, z: 124.6 }, RABBIT = { x: 361.4, z: 121.8 };

interface Person { model: CharacterModel; phase: number; kind: 'instructor' | 'archer'; lane: number; }
interface Arrow { active: boolean; t: number; from: THREE.Vector3; to: THREE.Vector3; hit: boolean; bull: boolean; kind: 'lane' | 'course'; }

export class RoomArchery implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private archers: CharacterModel[] = [];
  private targetMesh!: THREE.InstancedMesh;
  private bullMesh!: THREE.InstancedMesh;
  private arrowMesh!: THREE.InstancedMesh;
  private arrows: Arrow[] = [];
  private scoreCanvas = document.createElement('canvas');
  private scoreCtx: CanvasRenderingContext2D;
  private scoreTex: THREE.CanvasTexture;
  private phase: 'idle' | 'aim' | 'draw' | 'fly' = 'idle';
  private mode: 'lane' | 'course' = 'lane';
  private lane = 0;
  private aim = 0;
  private power = 0;
  private wasE = false;
  private timeLeft = 0;
  private shots = 0;
  private hits = 0;
  private bullseyes = 0;
  private courseIdx = 0;
  private flyT = 0;
  private waxPos = { x: CX - 8.2, z: CZ + 4.6 };
  private waxCd = 0;
  private visible = false;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).archery = this;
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
    for (let i = 0; i < 16; i++) this.arrows.push({ active: false, t: 0, from: new THREE.Vector3(), to: new THREE.Vector3(), hit: false, bull: false, kind: 'lane' });
    this.build();
    this.buildPeople();
    turnRoom(this.room, CX, CZ);
    this.updateTargets();
    this.drawScoreboard();
  }

  debug() {
    return { active: this.open(), visible: this.visible, archers: this.archers.length, session: this.phase,
      mode: this.mode, lane: this.lane, aim: +this.aim.toFixed(2), power: +this.power.toFixed(2),
      shots: this.shots, hits: this.hits, bullseyes: this.bullseyes, timeLeft: +this.timeLeft.toFixed(1),
      courseIdx: this.courseIdx, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 21; }
  private dist(x: number, z: number) { const p = turned(this.game.player.position, CX, CZ); return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'archery-root'; this.game.gfx.scene.add(root);
    const r = new Room('archery', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++) {
      const u = -HW + 0.5 + i * 1.0, v = -HD + 0.5 + j * 1.0;
      const onLane = LANE_X.some((lx) => Math.abs(u - lx) < 0.75) && v > -5.5;
      k.box(this.X(u), FY, this.Z(v), 1.0, 0.02, 1.0, onLane ? MAT : ((i + j) % 2 ? DARK : 0x2a2c34), 0, 0, 4);
    }
    // 4 lanes: side boards, shoot line, target stands
    for (const lx of LANE_X) {
      for (const s of [-0.78, 0.78]) k.box(this.X(lx + s), FY, CZ - 2.2, 0.08, 0.14, 9.5, GOLD, 0, 0.4);
      k.box(this.X(lx), FY, SHOOT_Z, 1.9, 0.04, 0.3, GOLD, 0, 0.6);
      k.box(this.X(lx), FY, TARGET_Z, 1.8, 0.9, 0.3, WOOD2);
      k.box(this.X(lx), FY + 0.9, TARGET_Z, 0.1, 0.5, 0.1, STEEL);
      k.box(this.X(lx), FY + 1.1, TARGET_Z + 0.15, 0.16, 0.1, 0.16, STEEL);
    }
    // walls with door gap on the north wall (z = CZ - HD)
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x3a2e22); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-7.6), FY, this.Z(-HD), 4.4, H, 0.15, 0x4a3a28);
    k.box(this.X(7.6), FY, this.Z(-HD), 4.4, H, 0.15, 0x4a3a28);
    k.box(this.X(-7.6), FY, this.Z(HD), 15.2, H, 0.15, 0x4a3a28);
    r.solid(this.X(-7.6), FY, this.Z(-HD), 2.2, H / 2, 0.08);
    r.solid(this.X(7.6), FY, this.Z(-HD), 2.2, H / 2, 0.08);
    r.solid(this.X(-7.6), FY, this.Z(HD), 7.6, H / 2, 0.08);
    k.box(CX, FY + 2.8, this.Z(-HD), 3.2, H - 2.8, 0.15, 0x4a3a28);
    r.solid(CX, FY + 2.8, this.Z(-HD), 1.6, (H - 2.8) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8e0d0, true);
    for (const u of [-8, -3, 3, 8]) r.panel(this.X(u), FY + H, CZ - 2, 1.4, 0.7, 4.2);
    for (const lx of LANE_X) r.pendant(this.X(lx), FY + H, CZ - 2, 0.55, 0x14161c, 3.2);
    // viewing rail along the south wall
    k.box(CX, FY + 0.95, this.Z(HD) - 0.35, 15, 0.06, 0.12, GOLD);
    for (let i = 0; i < 9; i++) k.box(this.X(-7 + i * 1.75), FY, this.Z(HD) - 0.35, 0.07, 0.95, 0.07, STEEL);
    // quiver rack + wax & string bench (south-west corner)
    k.box(this.X(-9.2), FY, this.Z(HD) - 1.2, 1.2, 1.1, 0.5, WOOD);
    for (let i = 0; i < 4; i++) k.lump(this.X(-9.5 + i * 0.2), FY + 1.15, this.Z(HD) - 1.2, 0.05, 0.32, 0.05, [0xc0283a, 0x1f7a8a, 0xd9a83a, 0x2f6a4a][i]);
    k.box(this.waxPos.x, FY, this.waxPos.z, 2.6, 0.9, 1.1, WOOD);
    k.box(this.waxPos.x, FY + 0.9, this.waxPos.z, 2.8, 0.06, 1.2, GOLD, 0, 1.0);
    for (let i = 0; i < 3; i++) k.lump(this.waxPos.x - 0.8 + i * 0.8, FY + 0.98, this.waxPos.z, 0.1, 0.1, 0.1, 0xf4f0e8, 0, 1.2);
    r.solid(this.waxPos.x, FY, this.waxPos.z, 1.3, 0.45, 0.55);
    r.look(this.waxPos.x, FY, this.waxPos.z + 1.2, Math.PI);
    // 3D course stands: fox (east) and rabbit (west) on low plinths
    this.buildAnimal(k, FOX.x, FOX.z, 0xc96a2e, 0.5);
    this.buildAnimal(k, RABBIT.x, RABBIT.z, 0x9a938a, 0.38);
    k.box(FOX.x, FY, FOX.z + 1.1, 1.4, 0.08, 0.4, GOLD, 0, 0.6);
    k.box(RABBIT.x, FY, RABBIT.z + 1.1, 1.4, 0.08, 0.4, GOLD, 0, 0.6);
    r.solid(FOX.x, FY, FOX.z, 0.6, 0.4, 0.6);
    r.solid(RABBIT.x, FY, RABBIT.z, 0.6, 0.4, 0.6);
    // targets: one instanced face per lane + bullseye discs
    const face = new THREE.CylinderGeometry(0.45, 0.45, 0.08, 20);
    this.targetMesh = new THREE.InstancedMesh(face, mats.std({ color: CREAM, roughness: 0.6 }), 4);
    this.targetMesh.name = 'archery-targets';
    const bull = new THREE.CylinderGeometry(0.16, 0.16, 0.1, 14);
    this.bullMesh = new THREE.InstancedMesh(bull, mats.std({ color: RED, roughness: 0.5 }), 4);
    this.bullMesh.name = 'archery-bullseyes';
    r.group.add(this.targetMesh, this.bullMesh);
    // arrows: one instanced shaft per pooled arrow
    const shaft = new THREE.CylinderGeometry(0.012, 0.012, 0.7, 5);
    this.arrowMesh = new THREE.InstancedMesh(shaft, mats.std({ color: WOOD, roughness: 0.6 }), 16);
    this.arrowMesh.name = 'archery-arrows';
    r.group.add(this.arrowMesh);
    // scoreboard over the north wall + neon boards
    const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5), mats.basic({ map: this.scoreTex }));
    board.position.set(CX - 5, FY + 2.6, this.Z(-HD) + 0.1); board.name = 'archery-scoreboard';
    r.group.add(board);
    for (const [u, txt, col] of [[-6, 'BULLSEYE!', RED], [6, 'ARCHERY', TEAL]] as [number, string, number][]) {
      const t = canvasTex(256, 64, (g) => {
        g.fillStyle = '#14161c'; g.fillRect(0, 0, 256, 64);
        g.font = 'bold 36px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.shadowColor = '#ffffff'; g.shadowBlur = 12; g.fillStyle = '#ffe9a8'; g.fillText(txt, 128, 34);
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 0.55), new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 }));
      m.position.set(this.X(u), FY + 3.4, this.Z(-HD) + 0.1); m.name = 'archery-neon';
      r.group.add(m);
    }
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.waxPos.x, y: FY, z: this.waxPos.z + 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-archery')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2521);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0x7a8a5a, true, 3);
    ex.flush(r.ext, 'archery-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#120a0a'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 54px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd23f'; g.shadowBlur = 20; g.fillStyle = '#ffe9a8'; g.fillText('ARCHERY LOFT', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'archery-sign';
    r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xffd9a0, 'archery-impostor'));
  }

  private buildAnimal(k: DressKit, x: number, z: number, coat: number, s: number) {
    k.box(x, FY, z, 0.9 * s + 0.3, 0.4, 0.5, coat);
    k.lump(x, FY + 0.45, z, 0.28 * s + 0.1, 0.26, 0.26, coat, 0, 0.2);
    for (const dz of [-0.22, 0.22]) k.lump(x, FY + 0.7, z + dz * s, 0.07, 0.14, 0.07, coat);
    k.box(x - 0.4 * s - 0.2, FY + 0.22, z, 0.4, 0.22, 0.22, 0x8a8a8a);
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
    if (kind === 'archer') this.archers.push(m);
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.waxPos.x, this.waxPos.z + 1.2, Math.PI, 'idle', 'instructor');
    this.person(MODELS.woman, true, this.X(LANE_X[0]), SHOOT_Z + 0.8, Math.PI, 'idle', 'archer', 0);
    this.person(MODELS.man, false, this.X(LANE_X[1]), SHOOT_Z + 0.8, Math.PI, 'idle', 'archer', 1);
    this.person(MODELS.woman, true, this.X(LANE_X[2]), SHOOT_Z + 0.8, Math.PI, 'idle', 'archer', 2);
    this.person(MODELS.man, false, this.X(LANE_X[3]), SHOOT_Z + 0.8, Math.PI, 'idle', 'archer', 3);
    this.person(MODELS.woman, true, FOX.x - 1.2, FOX.z + 1.2, -0.6, 'idle', 'archer');
    this.person(MODELS.man, false, RABBIT.x + 1.2, RABBIT.z + 1.2, 0.6, 'idle', 'archer');
  }

  private updateTargets() {
    for (let i = 0; i < 4; i++) {
      this.dummy.position.set(this.X(LANE_X[i]), FY + 1.35, TARGET_Z + 0.12);
      this.dummy.rotation.set(Math.PI / 2, 0, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.targetMesh.setMatrixAt(i, this.dummy.matrix);
      this.dummy.position.z = TARGET_Z + 0.09;
      this.dummy.updateMatrix(); this.bullMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.targetMesh.instanceMatrix.needsUpdate = true;
    this.bullMesh.instanceMatrix.needsUpdate = true;
    this.updateArrows();
  }

  private updateArrows() {
    for (let i = 0; i < this.arrows.length; i++) {
      const a = this.arrows[i];
      if (!a.active) { this.dummy.scale.set(0, 0, 0); }
      else {
        const pos = a.from.clone().lerp(a.to, a.t);
        pos.y += Math.sin(a.t * Math.PI) * 0.35;
        this.dummy.position.copy(pos);
        const dir = a.to.clone().sub(a.from);
        this.dummy.rotation.order = 'YXZ';
        this.dummy.rotation.set(-Math.PI / 2 + Math.asin(THREE.MathUtils.clamp(dir.y / dir.length(), -1, 1)), Math.atan2(dir.x, dir.z), 0);
        this.dummy.scale.set(1, 1, 1);
      }
      this.dummy.updateMatrix();
      this.arrowMesh.setMatrixAt(i, this.dummy.matrix);
    }
    this.arrowMesh.instanceMatrix.needsUpdate = true;
  }

  private drawScoreboard() {
    const g = this.scoreCtx;
    g.fillStyle = '#10131a'; g.fillRect(0, 0, 512, 128);
    g.fillStyle = '#ffd23f'; g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    g.fillText('ARCHERY LOFT', 18, 30);
    g.fillStyle = '#ffffff'; g.font = 'bold 24px Rajdhani, sans-serif';
    g.fillText(`SHOTS ${this.shots}  HITS ${this.hits}  BULLS ${this.bullseyes}`, 18, 72);
    g.fillText(this.phase === 'idle' ? 'OPEN 09:00 - 21:00' : `${this.mode.toUpperCase()} ${Math.ceil(this.timeLeft)}s  AIM ${this.aim.toFixed(2)}  POWER ${Math.round(this.power * 100)}%`, 18, 104);
    this.scoreTex.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'archer' && p.lane >= 0) p.model.object.rotation.y = Math.PI + Math.sin(t * 1.1 + p.phase) * 0.12;
      else p.model.object.rotation.y += Math.sin(t * 0.3 + p.phase) * 0.002;
    }
  }

  private pay(amount: number, reason: string) {
    this.game.bus.emit('cash', { amount, reason });
  }

  private startLane(lane: number) {
    if (this.game.player.cash < LANE_COST) { this.game.bus.emit('toast', { big: 'ARCHERY LOFT', small: `A lane session is ${LANE_COST} dollars` }); return; }
    this.pay(-LANE_COST, 'archery lane session');
    this.mode = 'lane'; this.lane = lane; this.phase = 'aim'; this.aim = 0; this.power = 0;
    this.shots = 0; this.hits = 0; this.bullseyes = 0; this.timeLeft = 180;
    this.pTitle.textContent = `LANE ${lane + 1} - 10 ARROWS`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: `LANE ${lane + 1}`, small: 'A/D to aim, hold E to draw, release to loose' });
    this.drawScoreboard();
  }

  private startCourse() {
    if (this.game.player.cash < COURSE_COST) { this.game.bus.emit('toast', { big: '3D COURSE', small: `A course pass is ${COURSE_COST} dollars` }); return; }
    this.pay(-COURSE_COST, 'archery 3D course');
    this.mode = 'course'; this.courseIdx = 0; this.phase = 'aim'; this.aim = 0; this.power = 0;
    this.timeLeft = 300;
    this.pTitle.textContent = '3D COURSE - FOX FIRST';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: '3D COURSE', small: 'Hit the fox, then the rabbit - hold E to draw' });
    this.drawScoreboard();
  }

  private loose() {
    const arrow = this.arrows.find((a) => !a.active);
    if (!arrow) return;
    const sx = this.mode === 'lane' ? this.X(LANE_X[this.lane]) : (this.courseIdx === 0 ? FOX.x : RABBIT.x);
    const sz = this.mode === 'lane' ? SHOOT_Z : (this.courseIdx === 0 ? FOX.z + 1.0 : RABBIT.z + 1.0);
    arrow.from.set(sx, FY + 1.35, sz);
    // lateral error from aim + under/overdraw + overdraw shake
    let err = this.aim * 9 + (this.power < 0.5 ? (0.5 - this.power) * 1.4 : (this.power - 0.85) * 1.8);
    if (this.power > 0.85) err += Math.sin(this.game.gfx.timeOfDay * 40 + this.shots * 3.1) * 0.35;
    const tx = this.mode === 'lane' ? this.X(LANE_X[this.lane]) + err : (this.courseIdx === 0 ? FOX.x + err * 0.6 : RABBIT.x + err * 0.6);
    const tz = this.mode === 'lane' ? TARGET_Z + 0.12 : (this.courseIdx === 0 ? FOX.z : RABBIT.z);
    arrow.to.set(tx, FY + 1.35, tz);
    arrow.t = 0; arrow.active = true; arrow.kind = this.mode;
    arrow.hit = this.mode === 'lane' ? Math.abs(err) < 0.9 : Math.abs(err) < 1.1 && this.power > 0.35 && this.power < 0.85;
    arrow.bull = this.mode === 'lane' && Math.abs(err) < 0.25;
    this.flyT = 0; this.phase = 'fly';
    if (this.mode === 'lane') this.shots++;
    this.pBody.textContent = `Arrow ${this.shots}/10 - power ${Math.round(this.power * 100)}%${this.power > 0.85 ? ' OVERDRAWN!' : ''}`;
    this.drawScoreboard();
  }

  private resolveFly() {
    const arrow = this.arrows.find((a) => a.active);
    if (!arrow) { this.phase = this.mode === 'course' ? 'aim' : (this.shots >= 10 ? 'idle' : 'aim'); return; }
    arrow.active = false; this.updateArrows();
    if (this.mode === 'lane') {
      if (arrow.hit) {
        this.hits++;
        this.game.bus.emit('toast', { big: arrow.bull ? 'BULLSEYE!' : 'HIT!', small: arrow.bull ? '+25 dollars' : `${this.hits} hit${this.hits === 1 ? '' : 's'} of ${this.shots}` });
        if (arrow.bull) { this.bullseyes++; this.pay(25, 'archery bullseye'); }
      } else this.game.bus.emit('toast', { big: 'MISS', small: `${this.hits} hit${this.hits === 1 ? '' : 's'} of ${this.shots}` });
      this.phase = this.shots >= 10 ? 'idle' : 'aim';
      if (this.phase === 'idle') {
        this.panel.style.display = 'none';
        if (this.hits >= 8) {
          const amount = Math.min(250, 100 + (this.hits - 8) * 50);
          this.pay(amount, 'archery lane session');
          this.game.bus.emit('toast', { big: 'SESSION COMPLETE', small: `${this.hits}/10 hits: +${amount} dollars` });
        } else this.game.bus.emit('toast', { big: 'SESSION OVER', small: `${this.hits}/10 - 8 hits needed to pay` });
      }
    } else {
      if (arrow.hit) {
        this.game.bus.emit('toast', { big: this.courseIdx === 0 ? 'FOX DOWN!' : 'RABBIT DOWN!', small: this.courseIdx === 0 ? 'Now the rabbit' : 'Course complete!' });
        this.courseIdx++;
        if (this.courseIdx >= 2) {
          this.phase = 'idle'; this.panel.style.display = 'none';
          const amount = Math.min(300, Math.round(150 + this.timeLeft / 300 * 150));
          this.pay(amount, 'archery 3D course');
          this.game.bus.emit('toast', { big: 'COURSE COMPLETE', small: `+${amount} dollars` });
          return;
        }
        this.pTitle.textContent = '3D COURSE - RABBIT NEXT';
      } else this.game.bus.emit('toast', { big: 'MISSED', small: `Aim with A/D, keep power 35-85%` });
      this.phase = 'aim';
    }
    this.drawScoreboard();
  }

  private buyWax() {
    if (this.waxCd > 0) { this.game.bus.emit('toast', { big: 'WAX BENCH', small: 'Wait a little - cooldown' }); return; }
    if (this.game.player.cash < WAX_COST) { this.game.bus.emit('toast', { big: 'WAX BENCH', small: `A wax is ${WAX_COST} dollars` }); return; }
    this.pay(-WAX_COST, 'archery wax');
    this.game.player.health = Math.min(100, this.game.player.health + WAX_HEAL);
    this.waxCd = 30;
    this.game.bus.emit('toast', { big: 'ARROWS WAXED', small: `+${WAX_HEAL} HP - smooth draw` });
  }

  update(dt: number) {
    const p = turned(this.game.player.position, CX, CZ);
    this.visible = this.room.group.visible;
    this.waxCd = Math.max(0, this.waxCd - dt);
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== (this as any)._dim) { (this as any)._dim = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.phase === 'fly') {
      this.flyT += dt;
      for (const a of this.arrows) if (a.active) a.t = Math.min(1, a.t + dt / 0.38);
      this.updateArrows();
      if (this.flyT >= 0.38) this.resolveFly();
      this.hint.style.opacity = '0';
      return;
    }
    if (this.phase === 'aim' || this.phase === 'draw') {
      const homeX = this.mode === 'lane' ? this.X(LANE_X[this.lane]) : (this.courseIdx === 0 ? FOX.x : RABBIT.x);
      const homeZ = this.mode === 'lane' ? SHOOT_Z : (this.courseIdx === 0 ? FOX.z + 1.0 : RABBIT.z + 1.0);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.phase = 'idle'; this.panel.style.display = 'none';
        this.game.bus.emit('toast', { big: this.mode === 'lane' ? 'TIME UP' : 'COURSE TIME UP', small: this.mode === 'lane' ? `${this.hits}/${this.shots} hits - no pay` : 'No pay - try again' });
        this.drawScoreboard(); this.hint.style.opacity = '0'; return;
      }
      if (Math.hypot(p.x - homeX, p.z - homeZ) > 4 || this.game.player.vehicle || !this.open()) {
        this.phase = 'idle'; this.panel.style.display = 'none'; this.hint.style.opacity = '0'; return;
      }
      if (this.phase === 'aim') {
        if (this.game.input.down('KeyA')) this.aim = Math.max(-0.4, this.aim - dt * 0.8);
        if (this.game.input.down('KeyD')) this.aim = Math.max(-0.4, Math.min(0.4, this.aim + dt * 0.8));
        this.pBody.textContent = `Aim ${this.aim.toFixed(2)} (A/D) - hold E to draw - ${Math.ceil(this.timeLeft)}s left`;
        this.pFill.style.width = '0%';
        if (this.game.input.pressed('KeyE')) { this.phase = 'draw'; this.power = 0; }
      } else {
        this.power = Math.min(1, this.power + dt / 1.1);
        const shake = this.power > 0.85 ? Math.sin(this.game.gfx.timeOfDay * 40) * 0.08 : 0;
        this.pBody.textContent = `Drawing ${Math.round(this.power * 100)}%${this.power > 0.85 ? ` - OVERDRAWN (shake ${shake.toFixed(2)})` : ''} - release E to loose`;
        this.pFill.style.width = `${this.power * 100}%`;
        if (this.wasE && !this.game.input.down('KeyE')) this.loose();
      }
      this.wasE = this.game.input.down('KeyE');
      this.hint.style.opacity = '0';
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'ARCHERY LOFT - CLOSED (09:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    let nearLane = -1;
    for (let i = 0; i < 4; i++) if (this.dist(this.X(LANE_X[i]), SHOOT_Z) < 2.4) { nearLane = i; break; }
    const nearCourse = this.dist(FOX.x, FOX.z + 1.1) < 2.4 || this.dist(RABBIT.x, RABBIT.z + 1.1) < 2.4;
    const nearWax = this.dist(this.waxPos.x, this.waxPos.z + 1.2) < 2.4;
    this.hint.textContent = nearLane >= 0 ? `E - Shoot lane ${nearLane + 1} · ${LANE_COST} dollars` : nearCourse ? `E - 3D course · ${COURSE_COST} dollars` : nearWax ? `E - Arrow wax · ${WAX_COST} dollars · +${WAX_HEAL} HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearLane >= 0) this.startLane(nearLane);
    else if (nearCourse) this.startCourse();
    else if (nearWax) this.buyWax();
  }
}
