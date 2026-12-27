/**
 * S96 — The Tidewater Playhouse: a 24 x 14 m walk-in theatre at block centre (287, -205),
 * north door at (287, -213) facing -z. Built on the Room pattern (id 'playhouse'), so
 * InteriorLife opens the door and portal-culls it. Inside: a raised stage with a red
 * curtain and backdrop, 40 instanced seats in 5 rows, a lighting rig, a box office, a
 * bar and a stage-manager desk; 1 stage manager, 4 actors rehearsing blocking on
 * stage and 12 seated audience members who applaud on a 20 s cycle.
 * DO: E at the box office for a 12 dollar ticket, then E at a seat to watch one of
 * 3 original 90 s short plays drawn live on the backdrop canvas at 12 Hz; E at the
 * bar for an 8 dollar interval drink (+20 HP, 30 s cooldown); E at the stage-manager
 * desk for a 5-minute usher shift (usher 6 patrons, clear 3 programmes) for
 * 150-300 dollars. Open 14:00-23:00; house lights dim during a play.
 * debug() for the on-air test.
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

const CX = 287, CZ = -205;
const W = 24, D = 14, FY = 0.18, H = 4.6, HW = W / 2, HD = D / 2;
const RED = 0x8a1f2e, RED_D = 0x6a1420, GOLD = 0xd9a83a, CREAM = 0xf2ead8, DARK = 0x1c1e26, WOOD = 0x7a5230, TEAL = 0x1f6a6e;
const PLAYS = ['HARBOUR ROMANCE', 'GHOST SHIP', 'HEIST COMEDY'];
const TICKET = 12, DRINK = 8, DRINK_HEAL = 20, PLAY_LEN = 90, SHIFT_LEN = 300;
const STAGE_Y = FY + 0.45, STAGE_FRONT = 3.2;

interface Seat { x: number; z: number; y: number }
interface Task { x: number; z: number; label: string }
interface Actor { model: CharacterModel; bx: number; bz: number; phase: number }

export class RoomPlayhouse implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private audience: CharacterModel[] = [];
  private actors: Actor[] = [];
  private manager!: CharacterModel;
  private seats: Seat[] = [];
  private boxOffice = { x: CX - 8.6, z: CZ - 5.9 };
  private barPos = { x: CX + 8.6, z: CZ - 5.9 };
  private desk = { x: CX - 10.7, z: CZ - 0.5 };
  private playCanvas = document.createElement('canvas');
  private playCtx: CanvasRenderingContext2D;
  private playTex: THREE.CanvasTexture;
  private drawAcc = 0;
  private play = -1;
  private playT = 0;
  private nextPlay = 0;
  private hasTicket = false;
  private lastDrink = -999;
  private dim = 1;
  private visible = false;
  private shifting = false;
  private shiftLeft = 0;
  private tasks: Task[] = [];
  private taskIdx = 0;
  private rig!: THREE.Group;
  private spotMat!: THREE.MeshBasicMaterial;

  constructor(private game: Game) {
    (game as any).playhouse = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(24,10,14,.92);border:1px solid #d9a83a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(217,168,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#8a1f2e,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1418;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.playCanvas.width = 512; this.playCanvas.height = 288;
    this.playCtx = this.playCanvas.getContext('2d')!;
    this.playTex = new THREE.CanvasTexture(this.playCanvas);
    this.playTex.colorSpace = THREE.SRGBColorSpace;
    this.build();
    this.buildPeople();
    this.drawPlay(0, this.nextPlay);
  }

  debug() {
    return { active: this.open() || this.play >= 0, visible: this.visible, play: this.play, audience: this.audience.length,
      actors: this.actors.length, ticket: this.hasTicket, shifting: this.shifting, task: this.taskIdx, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'playhouse-root'; this.game.gfx.scene.add(root);
    const r = new Room('Tidewater Playhouse', this.game.world, root, 0xffe6b0);
    this.room = r;
    const k = r.kit;
    // floor: parquet lobby (north) + dark red carpet auditorium + wood stage
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++) {
      const v = -HD + 0.3 + j * 1.0;
      k.box(this.X(-HW + 0.3 + i * 1.0), FY, this.Z(v), 1.0, 0.02, 1.0, v < -1.5 ? ((i + j) % 2 ? 0x8a6238 : 0x75502e) : (i % 2 ? RED_D : 0x571019), 0, 0, 4);
    }
    // stage platform + steps
    k.box(CX, FY + 0.22, this.Z(5.1), 18.4, 0.46, 3.8, 0x8a6238, 0, 0, 4);
    r.solid(CX, FY + 0.22, this.Z(5.1), 9.2, 0.23, 1.9);
    k.box(CX, FY + 0.07, this.Z(3.02), 2.4, 0.14, 0.5, WOOD);
    k.box(CX, FY + 0.3, this.Z(3.3), 2.4, 0.24, 0.4, WOOD);
    // walls: north with door gap at centre, south, sides
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.55), FY, this.Z(-HD), 11.7, H, 0.15, 0x3a2a26);
      r.solid(this.X(s * 6.55), FY, this.Z(-HD), 5.85, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, 0x3a2a26);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x2e211e);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x33261f);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x2e2622, false);
    for (const u of [-8, -4, 0, 4, 8]) for (const v of [-4.5, 0.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 3.6);
    r.pendant(this.boxOffice.x, FY + H, this.boxOffice.z, 1.2, 0x2a1a20, 4);
    r.pendant(this.barPos.x, FY + H, this.barPos.z, 1.2, 0x2a1a20, 4);
    // backdrop (canvas, plays) + gold frame
    k.box(CX, FY + 1.9, this.Z(HD) - 0.12, 15.2, 3.8, 0.1, GOLD, 0, 1.0);
    const backdrop = new THREE.Mesh(new THREE.PlaneGeometry(14.8, 3.4), mats.basic({ map: this.playTex }));
    backdrop.position.set(CX, FY + 1.95, this.Z(HD) - 0.18); backdrop.rotation.y = Math.PI; backdrop.name = 'playhouse-backdrop';
    r.group.add(backdrop);
    // red curtain: valance + folded side drapes + tie-backs
    for (let i = 0; i < 13; i++) k.box(this.X(-8.8 + i * 1.45), FY + 3.55, this.Z(STAGE_FRONT - 0.15), 1.4, 0.75, 0.16, RED, 0, 0.6);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++)
      k.box(this.X(s * 9.3), FY + 1.7 + (i % 2) * 0.15, this.Z(STAGE_FRONT + 0.4 + i * 0.35), 0.9, 3.4, 0.22, i % 2 ? RED_D : RED, 0, 0.5);
    k.lump(this.X(-9.3), FY + 1.0, this.Z(STAGE_FRONT + 1.7), 0.3, 0.3, 0.3, GOLD, 0, 1.4);
    k.lump(this.X(9.3), FY + 1.0, this.Z(STAGE_FRONT + 1.7), 0.3, 0.3, 0.3, GOLD, 0, 1.4);
    // lighting rig: truss + sweeping spot cones
    k.box(CX, FY + H - 0.5, this.Z(5.1), 18, 0.18, 0.18, DARK);
    for (const u of [-8, -4, 0, 4, 8]) { k.lump(this.X(u), FY + H - 0.75, this.Z(5.1), 0.16, 0.16, 0.16, 0xffd23f, 0, 2.0); k.box(this.X(u), FY + H - 0.95, this.Z(5.1), 0.22, 0.35, 0.22, DARK); }
    this.rig = new THREE.Group(); this.rig.name = 'playhouse-rig'; r.group.add(this.rig);
    this.spotMat = mats.uniqueBasic({ color: 0xffe9b8, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < 4; i++) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3, 6.4, 12, 1, true), this.spotMat);
      cone.geometry.translate(0, -3.2, 0);
      cone.position.set(this.X(-6 + i * 4), FY + H - 1.1, this.Z(5.1)); cone.name = 'playhouse-spot';
      this.rig.add(cone);
    }
    // ---- 40 instanced seats: 5 rows x 8, cushion + back (back on the north side) ----
    const cushion = new THREE.BoxGeometry(0.62, 0.12, 0.55).translate(0, 0.45, 0);
    const back = new THREE.BoxGeometry(0.62, 0.72, 0.12).translate(0, 0.86, -0.28);
    const seatGeo = mergeGeometries([cushion, back])!;
    const seatMesh = new THREE.InstancedMesh(seatGeo, mats.std({ color: 0x9a2436, roughness: 0.7 }), 40);
    const dummy = new THREE.Object3D();
    let si = 0;
    for (let row = 0; row < 5; row++) {
      const y = FY + row * 0.14, z = this.Z(-5.0 + row * 1.85);
      k.box(CX, y - 0.07, z, 17.6, 0.14, 1.6, 0x571019, 0, 0, 4);
      for (let c = 0; c < 8; c++) {
        const x = this.X(-7.7 + c * 2.2);
        this.seats.push({ x, z, y });
        dummy.position.set(x, y, z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
        seatMesh.setMatrixAt(si++, dummy.matrix);
        r.seat(x, y, z, 0);
      }
      r.solid(CX, FY, z, 8.8, (y + 0.07 - FY) / 2, 0.925); // the step of the row
      for (const s of [-1, 1]) r.solid(this.X(s * 4.75), y, z, 4.05, 0.25, 0.35); // seats, a middle aisle between them
    }
    seatMesh.name = 'playhouse-seats'; seatMesh.instanceMatrix.needsUpdate = true;
    r.group.add(seatMesh);
    // aisle lamps + star pendants on the side walls
    for (const s of [-1, 1]) for (let i = 0; i < 5; i++) {
      k.box(this.X(s * 10.9), FY, this.Z(-4.8 + i * 1.85), 0.5, 0.03, 0.9, GOLD, 0, 1.0);
      k.lump(this.X(s * 11.7), FY + 2.4, this.Z(-4.8 + i * 1.85), 0.14, 0.14, 0.14, 0xffd23f, 0, 1.6);
    }
    // ---- box office (west lobby) ----
    k.box(this.boxOffice.x, FY, this.boxOffice.z, 3.4, 1.1, 0.9, WOOD);
    k.box(this.boxOffice.x, FY + 1.1, this.boxOffice.z, 3.6, 0.08, 1.1, GOLD, 0, 1.0);
    k.lump(this.boxOffice.x - 0.8, FY + 1.25, this.boxOffice.z, 0.2, 0.1, 0.12, 0xffd23f, 0, 1.6);
    k.lump(this.boxOffice.x + 0.8, FY + 1.25, this.boxOffice.z, 0.2, 0.1, 0.12, 0xffd23f, 0, 1.6);
    k.box(this.boxOffice.x, FY + 1.45, this.boxOffice.z, 1.4, 0.6, 0.5, DARK);
    r.solid(this.boxOffice.x, FY, this.boxOffice.z, 1.7, 0.55, 0.45); r.look(this.boxOffice.x, FY, this.boxOffice.z + 1.2, 0);
    // ---- bar (east lobby): counter, bottles, stools ----
    k.box(this.barPos.x, FY, this.barPos.z, 3.4, 1.1, 0.9, TEAL);
    k.box(this.barPos.x, FY + 1.1, this.barPos.z, 3.6, 0.08, 1.1, GOLD, 0, 1.0);
    for (let i = 0; i < 6; i++) k.lump(this.barPos.x - 1.4 + i * 0.55, FY + 1.35, this.Z(-6.55), 0.09, 0.28, 0.09, [0xc94a3a, 0x3aa84a, 0xd9a83a, 0x7a3ac9][i % 4], 0, 0.7);
    for (let i = 0; i < 3; i++) k.prism(this.barPos.x - 1.1 + i * 1.1, FY + 0.35, this.Z(-4.7), 0.2, 0.35, RED, 8, 0.4);
    r.solid(this.barPos.x, FY, this.barPos.z, 1.7, 0.55, 0.45); r.look(this.barPos.x, FY, this.barPos.z + 1.2, 0);
    // ---- stage-manager desk (west wall) + programme table ----
    k.box(this.desk.x, FY, this.desk.z, 0.9, 1.0, 2.4, WOOD);
    k.box(this.desk.x, FY + 1.0, this.desk.z, 1.0, 0.08, 2.6, GOLD, 0, 1.0);
    k.lump(this.desk.x, FY + 1.15, this.desk.z, 0.18, 0.12, 0.12, 0x9be8ff, 0, 1.4);
    r.solid(this.desk.x, FY, this.desk.z, 0.45, 0.5, 1.2); r.look(this.desk.x + 1.2, FY, this.desk.z, Math.PI / 2);
    k.box(this.X(-5), FY, this.Z(-6.3), 2.2, 0.8, 0.8, WOOD);
    k.box(this.X(-5), FY + 0.85, this.Z(-6.3), 2.4, 0.05, 0.95, CREAM, 0, 0.3);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), RED);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.boxOffice.x, y: FY, z: this.boxOffice.z + 1.2, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Tidewater')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2e2622);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0xa88a5e, false, 2);
    ex.flush(r.ext, 'playhouse-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#1a0e14'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 52px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff5a7a'; g.shadowBlur = 20; g.fillStyle = '#ffe9a8'; g.fillText('TIDEWATER PLAYHOUSE', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.38), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'playhouse-sign';
    r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0xffd9a0, 'playhouse-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'sit'): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.audience.length * 0.11 + this.actors.length * 0.07));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    return m;
  }

  private buildPeople() {
    const picks = [2, 5, 9, 12, 16, 20, 25, 28, 32, 36, 38, 3];
    for (let i = 0; i < picks.length; i++) {
      const s = this.seats[picks[i]];
      this.audience.push(this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, s.x, s.y + 0.1, s.z, 0, 'sit'));
    }
    const bases: [number, number][] = [[-4.5, 4.2], [-1.5, 5.2], [2.0, 4.4], [5.0, 5.4]];
    bases.forEach(([u, v], i) => {
      const m = this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, this.X(u), STAGE_Y, this.Z(v), 0, 'idle');
      this.actors.push({ model: m, bx: this.X(u), bz: this.Z(v), phase: i * 1.7 });
    });
    this.manager = this.person(MODELS.man, false, this.desk.x + 1.2, FY, this.desk.z, Math.PI / 2, 'idle');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const applauding = (t % 20) < 3;
    for (let i = 0; i < this.audience.length; i++) {
      const m = this.audience[i];
      m.object.visible = open;
      if (!open) continue;
      m.update(dt);
      m.object.position.y = (this.seats[[2, 5, 9, 12, 16, 20, 25, 28, 32, 36, 38, 3][i]].y + 0.1) + (applauding ? Math.abs(Math.sin(t * 7 + i)) * 0.06 : 0);
      m.object.rotation.y = Math.sin(t * 0.6 + i * 1.3) * 0.08;
    }
    for (const a of this.actors) {
      a.model.object.visible = open;
      if (!open) continue;
      a.model.update(dt);
      a.model.object.position.x = a.bx + Math.sin(t * 0.45 + a.phase) * 1.7;
      a.model.object.position.z = a.bz + Math.cos(t * 0.32 + a.phase) * 0.7;
      a.model.object.rotation.y = Math.sin(t * 0.5 + a.phase) * 0.7;
    }
    if (this.manager) {
      this.manager.object.visible = open;
      if (open) { this.manager.update(dt); this.manager.object.rotation.y = Math.PI / 2 + Math.sin(t * 0.7) * 0.35; }
    }
    const show = open && (this.play >= 0 || this.game.gfx.night > 0.4);
    this.rig.visible = show;
    if (show) for (let i = 0; i < this.rig.children.length; i++) {
      const c = this.rig.children[i];
      c.rotation.x = 0.35 + Math.sin(t * 0.7 + i * 1.9) * 0.22;
      c.rotation.z = Math.sin(t * 0.55 + i * 2.4) * 0.35;
    }
    this.spotMat.opacity = this.play >= 0 ? 0.22 : 0.12;
  }

  private drawPlay(t: number, idx: number) {
    const g = this.playCtx, Wd = 512, Ht = 288;
    if (idx === 0) {
      const sky = g.createLinearGradient(0, 0, 0, 180); sky.addColorStop(0, '#79c8e8'); sky.addColorStop(1, '#ffe9c8');
      g.fillStyle = sky; g.fillRect(0, 0, Wd, 180);
      g.fillStyle = '#1a7aa8'; g.fillRect(0, 180, Wd, 108);
      g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(90, 55, 28, 0, 7); g.fill();
      const hx = 120 + Math.sin(t * 0.5) * 40;
      g.fillStyle = '#8a5a3a'; g.fillRect(hx, 150, 90, 42); g.fillStyle = '#6a3a24'; g.fillRect(hx + 10, 132, 30, 20); g.fillRect(hx + 50, 132, 30, 20);
      g.strokeStyle = '#3a2a1a'; g.lineWidth = 3; g.beginPath(); g.moveTo(hx + 20, 192); g.lineTo(hx + 14, 230); g.moveTo(hx + 70, 192); g.lineTo(hx + 76, 230); g.stroke();
      const px = hx + 45 + Math.sin(t * 2.2) * 4;
      g.fillStyle = '#c94a6a'; g.beginPath(); g.arc(px, 140, 9, 0, 7); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('HARBOUR ROMANCE', 24, 40);
    } else if (idx === 1) {
      g.fillStyle = '#101622'; g.fillRect(0, 0, Wd, Ht);
      g.strokeStyle = 'rgba(140,200,255,.4)'; g.lineWidth = 1;
      for (let x = 0; x < Wd; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, Ht); g.stroke(); }
      for (let y = 0; y < Ht; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(Wd, y); g.stroke(); }
      const cx = 256 + Math.sin(t * 0.7) * 90, cy = 150 + Math.cos(t * 1.1) * 24;
      g.fillStyle = '#7a8aa0'; g.fillRect(cx - 40, cy - 16, 80, 34);
      g.fillStyle = '#3a4a5e'; g.beginPath(); g.moveTo(cx - 34, cy - 16); g.lineTo(cx - 12, cy - 52); g.lineTo(cx - 6, cy - 16); g.fill();
      g.beginPath(); g.moveTo(cx + 34, cy - 16); g.lineTo(cx + 12, cy - 52); g.lineTo(cx + 6, cy - 16); g.fill();
      g.fillStyle = '#8fd8ff'; g.fillRect(cx - 22, cy - 6, 44, 10);
      g.fillStyle = '#0e1420'; g.fillRect(cx - 28, cy + 18, 56, 8);
      g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('GHOST SHIP', 24, 40);
    } else {
      const sky = g.createLinearGradient(0, 0, 0, Ht); sky.addColorStop(0, '#2a1440'); sky.addColorStop(0.55, '#c94a2a'); sky.addColorStop(1, '#ff9a3a');
      g.fillStyle = sky; g.fillRect(0, 0, Wd, Ht);
      g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(386, 110, 32, 0, 7); g.fill();
      g.fillStyle = '#241a12'; g.fillRect(0, 232, Wd, 56);
      g.fillStyle = '#c9d4e0'; g.fillRect(80, 152, 90, 80); g.fillStyle = '#8a9ab0'; g.fillRect(104, 178, 42, 28);
      const fx = 200 + ((t * 16) % 240);
      g.fillStyle = '#14161c'; g.beginPath(); g.arc(fx, 170, 12, 0, 7); g.fill(); g.fillRect(fx - 7, 182, 14, 46);
      g.fillStyle = '#ffd23f'; g.fillRect(fx - 62, 218, 52, 14);
      g.fillStyle = '#fff'; g.font = 'bold 26px sans-serif'; g.fillText('HEIST COMEDY', 24, 40);
    }
    if (t < 3) {
      g.fillStyle = 'rgba(0,0,0,.72)'; g.fillRect(0, 0, Wd, Ht);
      g.fillStyle = '#ffd23f'; g.font = 'bold 40px sans-serif'; g.textAlign = 'center';
      g.fillText('TIDEWATER PLAYHOUSE', Wd / 2, 120); g.fillText(PLAYS[idx], Wd / 2, 175);
      g.textAlign = 'left';
    }
    this.playTex.needsUpdate = true;
  }

  private startPlay(seat: Seat) {
    this.play = this.nextPlay; this.nextPlay = (this.nextPlay + 1) % 3; this.playT = 0; this.drawAcc = 0;
    this.hasTicket = false;
    this.game.player.frozen = true;
    this.game.player.teleport(new THREE.Vector3(seat.x, seat.y, seat.z));
    this.game.player.facing = 0;
    this.pTitle.textContent = `NOW ON STAGE - ${PLAYS[this.play]}`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: PLAYS[this.play], small: 'Curtain up - E to leave your seat' });
  }

  private endPlay() {
    this.play = -1;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, this.Z(-5.2)));
    this.game.player.facing = 0;
    this.panel.style.display = 'none';
    this.game.bus.emit('toast', { big: 'CURTAIN CALL', small: 'The audience applauds' });
  }

  private startShift() {
    this.shifting = true; this.shiftLeft = SHIFT_LEN; this.taskIdx = 0;
    this.tasks = [];
    const usherSeats = this.seats.filter((_, i) => i % 7 === 0).slice(0, 6);
    for (const s of usherSeats) this.tasks.push({ x: s.x, z: s.z - 1.1, label: 'Usher a patron to their seat' });
    this.tasks.push({ x: this.barPos.x, z: this.barPos.z + 1.2, label: 'Clear a programme by the bar' });
    this.tasks.push({ x: this.boxOffice.x, z: this.boxOffice.z + 1.2, label: 'Clear a programme at the box office' });
    this.tasks.push({ x: this.X(-5), z: this.Z(-5.2), label: 'Clear a programme from the table' });
    this.pTitle.textContent = 'USHER SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'USHER SHIFT STARTED', small: 'Usher 6 patrons, clear 3 programmes - 5 minutes' });
  }

  private finishShift(pay: boolean) {
    const was = this.shifting;
    this.shifting = false; this.panel.style.display = 'none';
    if (was && pay) {
      const payAmt = 150 + Math.round(Math.random() * 150);
      this.game.bus.emit('cash', { amount: payAmt, reason: 'usher shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `Well worked - +${payAmt} dollars` });
    } else if (was) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The manager shakes his head' });
  }

  private buyDrink() {
    if (this.game.time - this.lastDrink < 30) { this.game.bus.emit('toast', { big: 'BAR', small: 'One interval drink per 30 seconds' }); return; }
    if (this.game.player.cash < DRINK) { this.game.bus.emit('toast', { big: 'BAR', small: `${DRINK} dollars a drink` }); return; }
    this.game.bus.emit('cash', { amount: -DRINK, reason: 'playhouse drink' });
    this.lastDrink = this.game.time;
    this.game.player.health = Math.min(100, this.game.player.health + DRINK_HEAL);
    this.game.bus.emit('toast', { big: 'INTERVAL DRINK!', small: `+${DRINK_HEAL} HP - raise a glass` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd23f' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const wantDim = this.play >= 0 ? 0.3 : this.open() ? 1 : 0.45;
    if (wantDim !== this.dim) {
      this.dim = wantDim;
      if (this.kitMat) this.kitMat.color.setScalar(wantDim);
    }
    if (this.play >= 0) {
      this.playT += dt; this.drawAcc += dt;
      if (Math.hypot(p.x - CX, p.z - CZ) < 600 && this.drawAcc >= 1 / 12) { this.drawAcc = 0; this.drawPlay(this.playT, this.play); }
      this.pBody.textContent = `${PLAYS[this.play]} - ${Math.ceil(PLAY_LEN - this.playT)} s left - E to leave`;
      this.pFill.style.width = `${(this.playT / PLAY_LEN) * 100}%`;
      if (this.game.input.pressed('KeyE') || this.playT >= PLAY_LEN) this.endPlay();
      return;
    }
    if (this.shifting) {
      this.shiftLeft -= dt;
      const task = this.tasks[this.taskIdx];
      this.pBody.textContent = task ? `${task.label} (${this.taskIdx + 1}/${this.tasks.length}) - ${Math.ceil(this.shiftLeft)} s left` : '';
      this.pFill.style.width = `${(this.shiftLeft / SHIFT_LEN) * 100}%`;
      if (this.shiftLeft <= 0) { this.finishShift(false); return; }
      if (task && Math.hypot(p.x - task.x, p.z - task.z) < 2.6 && this.game.input.pressed('KeyE')) {
        this.taskIdx++;
        if (this.taskIdx >= this.tasks.length) this.finishShift(true);
        else this.game.bus.emit('toast', { big: 'DONE!', small: `${this.taskIdx}/${this.tasks.length} complete` });
        return;
      }
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER PLAYHOUSE - CLOSED (14:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBox = this.dist(this.boxOffice.x, this.boxOffice.z + 1.2) < 2.5;
    const nearBar = this.dist(this.barPos.x, this.barPos.z + 1.2) < 2.5;
    const nearDesk = this.dist(this.desk.x + 1.2, this.desk.z) < 2.5;
    let nearSeat: Seat | null = null;
    for (const s of this.seats) if (this.dist(s.x, s.z - 0.9) < 2.2) { nearSeat = s; break; }
    this.hint.textContent = nearBox ? (this.hasTicket ? 'TICKET IN HAND - take a seat' : `E - Ticket · ${TICKET} dollars`) :
      nearBar ? `E - Interval drink · ${DRINK} dollars · +${DRINK_HEAL} HP` :
      nearDesk ? (this.shifting ? 'Shift in progress - follow the task' : 'E - Usher shift · 5 min · 150-300 dollars') :
      nearSeat ? (this.hasTicket ? `E - Watch ${PLAYS[this.nextPlay]}` : 'E - No ticket: buy one at the box office') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBox && !this.hasTicket) {
      if (this.game.player.cash < TICKET) this.game.bus.emit('toast', { big: 'TICKET', small: `${TICKET} dollars at the box office` });
      else { this.game.bus.emit('cash', { amount: -TICKET, reason: 'playhouse ticket' }); this.hasTicket = true; this.game.bus.emit('toast', { big: 'TICKET!', small: `Next up: ${PLAYS[this.nextPlay]} - pick a seat` }); }
    } else if (nearBar) this.buyDrink();
    else if (nearDesk && !this.shifting) this.startShift();
    else if (nearSeat && this.hasTicket) this.startPlay(nearSeat);
    else if (nearSeat) this.game.bus.emit('toast', { big: 'NO TICKET', small: 'Buy a ticket at the box office first' });
  }
}
