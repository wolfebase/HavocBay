/**
 * S2867 — The Gilded Lantern, now a real theatre front: a 22 x 13 m walk-in magic
 * theatre at (-205, 369), south door facing +z, on the Room pattern (id 'magic').
 * Inside: red curtain front, footlights pulsing with applause, top-hat table,
 * rabbit hutch, card box, levitation chair, prop cabinet, 30 seats, 1 magician,
 * 1 assistant, 8 audience members. A 3-minute act picks 6 tricks in order
 * (A/D or stick, then hold): high applause pays double, low pays half, a wrong
 * pick drops the applause bar. A 5-minute shift fetches 6 props; the hat tips
 * 5 dollars for +10 HP. Open 14:00-23:00. Front: 6 PropKit props (stage, neon
 * MAGIC, lamp, desk, stall, floodlight). debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, dropInteriors, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';

const _col = new THREE.Color();
const _m4 = new THREE.Matrix4();

const CX = -205, CZ = 369;
const W = 22, D = 13, FY = 0.18, H = 4.4, HW = W / 2, HD = D / 2;
const RED = 0x8a1f2e, RED_D = 0x6a1420, GOLD = 0xd9a83a, CREAM = 0xf2ead8, DARK = 0x1c1e26, WOOD = 0x7a5230, WALL = 0x5e1622, WALL_D = 0x2b1c22, TEAL = 0x1f6a6e;
const TRICKS = ['VANISH', 'LEVITATE', 'CARD', 'RABBIT', 'FIRE', 'ESCAPE'];
const ACT_LEN = 180, SHIFT_LEN = 300, TIP = 5, TIP_HEAL = 10, TRICK_PAY = 35;
const STAGE_Y = FY + 0.4, STAGE_FRONT = -2.4;

interface Seat { x: number; z: number; y: number }
interface Task { x: number; z: number; label: string }

export class RoomMagicTheatre implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private disposed = false;
  private root!: THREE.Group;
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private lastProg = -1;
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pApFill: HTMLDivElement;
  private footlights!: InstBatch;
  private stageRing!: InstHandle;
  private lastApShown = -1;
  private lastFootBucket = -1;
  private audience: CharacterModel[] = [];
  private magician!: CharacterModel;
  private assistant!: CharacterModel;
  private seats: Seat[] = [];
  private stagePt = { x: CX + 1.5, z: CZ + STAGE_FRONT + 1.2 };
  private hatPt = { x: CX - 3.4, z: CZ + STAGE_FRONT + 1.2 };
  private cabinet = { x: CX + 10.1, z: CZ + 0.6 };
  private actPt = { x: CX + 1.5, z: CZ + STAGE_FRONT + 1.2 };
  private acting = false;
  private actLeft = 0;
  private trickIdx = 0;
  private sel = 0;
  private selAxis = 0;
  private hold = 0;
  private tricksDone = 0;
  private applause = 0.45;
  private earned = 0;
  private shifting = false;
  private shiftLeft = 0;
  private tasks: Task[] = [];
  private taskIdx = 0;
  private taskDoneAt = -99;
  private lastTip = -999;
  private tips = 0;
  private rig!: THREE.Group;
  private spotMat!: THREE.MeshBasicMaterial;
  private aFrom = new THREE.Vector3(CX - 3.4, STAGE_Y, CZ - 4.4);
  private aTo = new THREE.Vector3(this.cabinet.x - 1.2, FY, this.cabinet.z);
  private aPos = new THREE.Vector3(CX - 3.4, STAGE_Y, CZ - 4.4);
  private aDir = 1;

  constructor(private game: Game) {
    (game as any).magic = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'width:460px;max-width:92vw;margin:0 auto;box-sizing:border-box;background:rgba(24,10,20,.92);border:1px solid #d9a83a;border-radius:10px;padding:12px 16px;color:#ffe9a8;font-family:Rajdhani,sans-serif;display:none;box-shadow:0 0 26px rgba(217,168,58,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#8a1f2e,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#2a1418;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    const apLabel = document.createElement('div');
    apLabel.style.cssText = 'font-size:12px;font-weight:800;letter-spacing:2px;color:#ffd23f;text-align:center;margin-top:10px';
    apLabel.textContent = 'APPLAUSE';
    this.pApFill = document.createElement('div');
    this.pApFill.style.cssText = 'height:100%;width:45%;background:linear-gradient(90deg,#6a1420,#ff9d3a,#ffd23f)';
    const apBar = document.createElement('div');
    apBar.style.cssText = 'position:relative;height:12px;margin-top:4px;background:#2a1418;border:1px solid #d9a83a;border-radius:6px;overflow:hidden';
    apBar.append(this.pApFill);
    this.panel.append(this.pTitle, this.pBody, bar, apLabel, apBar);
    game.hud.region('bc').appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    if (this.disposed) return { active: false, visible: false };
    return { active: this.open() || this.acting || this.shifting, visible: this.room.group.visible, audience: this.audience.length,
      tricks: this.trickIdx, acting: this.acting, shifting: this.shifting, tips: this.tips, applause: +this.applause.toFixed(2),
      earned: this.earned, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  busy() { return this.acting || this.shifting; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'magic-theatre-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Magic', this.game.world, root, 0xffdf9a);
    this.room = r;
    const k = r.kit;
    // floor: muted gold parquet lobby (south) + dark red carpet auditorium
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      const v = -HD + 0.25 + j * 1.0;
      k.box(this.X(-HW + 0.25 + i * 1.0), FY, this.Z(v), 1.0, 0.02, 1.0, v > 2.2 ? ((i + j) % 2 ? 0x8a6420 : 0x6b4a1f) : (i % 2 ? RED_D : 0x571019), 0, 0, 4);
    }
    // stage platform + steps
    k.box(CX, FY + 0.2, this.Z(-4.6), 16, 0.42, 3.6, WOOD, 0, 0, 4);
    r.solid(CX, FY + 0.2, this.Z(-4.6), 8, 0.21, 1.8);
    k.box(CX, FY + 0.06, this.Z(-2.55), 2.4, 0.12, 0.5, WOOD);
    // walls: deep-red stage back, near-black maroon sides, south with door gap at centre
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, WALL);
    r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL_D);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.55), FY, this.Z(HD), 4.55, H, 0.15, WALL_D);
      r.solid(this.X(s * 6.55), FY, this.Z(HD), 2.28, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(HD), 2.2, H - 2.55, 0.15, WALL_D);
    r.solid(CX, FY + 2.55, this.Z(HD), 1.1, (H - 2.55) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x2e2622, false);
    for (const u of [-8, -4, 0, 4, 8]) for (const v of [-4.5, 0.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 3.6);
    r.pendant(CX - 3.4, FY + H, this.Z(-4.4), 1.1, 0x2a1a20, 4);
    r.pendant(this.cabinet.x - 1.2, FY + H, this.cabinet.z, 1.1, 0x2a1a20, 4);
    // backdrop: starfield canvas panel + gold frame
    k.box(CX, FY + 1.9, this.Z(-HD) + 0.12, 13.2, 3.6, 0.1, GOLD, 0, 1.0);
    k.box(CX, FY + 1.9, this.Z(-HD) + 0.18, 12.8, 3.2, 0.06, 0x10142a, 0, 0.3);
    for (let i = 0; i < 40; i++) k.lump(this.X(-6 + (i % 10) * 1.35), FY + 0.6 + ((i * 37) % 10) * 0.32, this.Z(-HD) + 0.23, 0.05, 0.05, 0.05, 0xfff0c8, 0, 2.2);
    // red curtain front: valance with gold hem + folded side drapes + tie-backs
    for (let i = 0; i < 12; i++) k.box(this.X(-8.3 + i * 1.52), FY + 3.55, this.Z(STAGE_FRONT - 0.1), 1.5, 0.75, 0.16, RED, 0, 0.6);
    k.box(CX, FY + 3.12, this.Z(STAGE_FRONT - 0.02), 17.2, 0.12, 0.18, GOLD, 0, 1.2);
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++)
      k.box(this.X(s * 8.35), FY + 1.7 + (i % 2) * 0.15, this.Z(STAGE_FRONT + 0.35 + i * 0.35), 1.1, 3.4, 0.22, i % 2 ? RED_D : RED, 0, 0.5);
    k.lump(this.X(-8.35), FY + 1.0, this.Z(STAGE_FRONT + 1.6), 0.3, 0.3, 0.3, GOLD, 0, 1.4);
    k.lump(this.X(8.35), FY + 1.0, this.Z(STAGE_FRONT + 1.6), 0.3, 0.3, 0.3, GOLD, 0, 1.4);
    // footlight row (SharedInst orbs; colour pulses with applause in update())
    this.footlights = inst.batch('orb', 14, { owner: r.group, base: new THREE.Matrix4().makeScale(0.09, 0.09, 0.09), color: 0xffd98a });
    for (let i = 0; i < 14; i++) { _m4.makeTranslation(this.X(-7.5 + i * 1.15), FY + 0.12, this.Z(STAGE_FRONT + 0.15)); this.footlights.setMatrixAt(i, _m4); }
    this.stageRing = inst.add('ring', { x: this.actPt.x, y: FY + 0.05, z: this.actPt.z, scale: 1.6, color: 0xffd23f, owner: r.group });
    this.stageRing.setVisible(false);
    // lighting rig: truss + sweeping spot cones
    k.box(CX, FY + H - 0.5, this.Z(-4.6), 16, 0.18, 0.18, DARK);
    for (const u of [-6, -2, 2, 6]) { k.lump(this.X(u), FY + H - 0.75, this.Z(-4.6), 0.16, 0.16, 0.16, 0xffd23f, 0, 2.0); k.box(this.X(u), FY + H - 0.95, this.Z(-4.6), 0.22, 0.35, 0.22, DARK); }
    this.rig = new THREE.Group(); this.rig.name = 'magic-rig'; r.group.add(this.rig);
    this.spotMat = mats.uniqueBasic({ color: 0xffe9b8, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < 4; i++) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3, 6.4, 12, 1, true), this.spotMat);
      cone.geometry.translate(0, -3.2, 0);
      cone.position.set(this.X(-6 + i * 4), FY + H - 1.1, this.Z(-4.6)); cone.name = 'magic-spot';
      this.rig.add(cone);
    }
    // ---- magician's table, top hat, rabbit hutch, card box, levitation chair ----
    const tx = CX - 3.4, tz = this.Z(-4.4);
    k.box(tx, STAGE_Y, tz, 2.6, 0.08, 1.1, WOOD, 0, 0, 2);
    for (const s of [-1, 1]) for (const s2 of [-1, 1]) k.box(tx + s * 1.2, STAGE_Y + 0.35, tz + s2 * 0.45, 0.08, 0.7, 0.08, DARK);
    k.box(tx - 0.8, STAGE_Y + 0.08, tz, 0.55, 0.3, 0.55, 0x14141c); // top hat
    k.box(tx - 0.8, STAGE_Y + 0.01, tz, 0.56, 0.05, 0.56, GOLD); // gold hat band
    k.box(tx - 0.8, STAGE_Y + 0.05, tz, 0.72, 0.04, 0.72, 0x14141c);
    k.lump(tx + 0.1, STAGE_Y + 0.1, tz, 0.12, 0.09, 0.12, 0xffffff, 0, 0.4); // cards
    k.box(tx + 0.85, STAGE_Y + 0.08, tz, 0.35, 0.16, 0.25, GOLD, 0, 0.6); // card box
    const hx = CX + 4.2, hz = this.Z(-4.5); // rabbit hutch
    k.box(hx, STAGE_Y + 0.35, hz, 1.6, 0.7, 0.9, WOOD);
    k.box(hx, STAGE_Y + 0.74, hz, 1.75, 0.08, 1.05, RED);
    for (let i = 0; i < 4; i++) k.box(hx - 0.65 + i * 0.44, STAGE_Y + 0.55, hz + 0.47, 0.04, 0.35, 0.04, DARK);
    k.lump(hx - 0.3, STAGE_Y + 0.55, hz, 0.16, 0.2, 0.16, 0xf0ece4, 0, 0); // rabbit
    k.lump(hx + 0.35, STAGE_Y + 0.55, hz, 0.15, 0.18, 0.15, 0xd8c8b8, 0, 0);
    const cx2 = CX + 1.2, cz2 = this.Z(-4.3); // levitation chair
    k.box(cx2, STAGE_Y + 0.45, cz2, 0.55, 0.08, 0.5, TEAL);
    k.box(cx2, STAGE_Y + 0.85, cz2 - 0.26, 0.55, 0.75, 0.08, TEAL);
    for (const s of [-1, 1]) k.box(cx2 + s * 0.24, STAGE_Y + 0.22, cz2, 0.07, 0.45, 0.07, DARK);
    r.solid(tx, STAGE_Y, tz, 1.3, 0.4, 0.55); r.solid(hx, STAGE_Y, hz, 0.8, 0.4, 0.45);
    // ---- prop cabinet (east wall) ----
    k.box(this.cabinet.x, FY, this.cabinet.z, 0.8, 2.4, 4.6, WOOD);
    for (let i = 0; i < 4; i++) { k.box(this.cabinet.x - 0.45, FY + 0.45 + i * 0.55, this.cabinet.z - 1.8 + i * 1.2, 0.06, 0.42, 1.0, GOLD, 0, 0.8); }
    k.box(this.cabinet.x - 0.45, FY + 2.05, this.cabinet.z, 0.06, 0.12, 4.4, 0xffd23f, 0, 1.6);
    r.solid(this.cabinet.x, FY, this.cabinet.z, 0.4, 1.2, 2.3); r.look(this.cabinet.x - 1.2, FY, this.cabinet.z, -Math.PI / 2);
    // backstage hatch (west wall)
    k.box(this.X(-HW) + 0.1, FY + 1.1, this.Z(-4.0), 0.06, 2.2, 1.2, DARK);
    k.lump(this.X(-HW) + 0.14, FY + 1.1, this.Z(-4.0), 0.05, 0.05, 0.05, 0xffd23f, 0, 1.6);
    // ---- 30 instanced seats: 4 rows, facing the stage (north) ----
    const cushion = new THREE.BoxGeometry(0.62, 0.12, 0.55).translate(0, 0.45, 0);
    const back = new THREE.BoxGeometry(0.62, 0.72, 0.12).translate(0, 0.86, 0.28);
    const seatGeo = mergeGeometries([cushion, back])!;
    const seatMesh = new THREE.InstancedMesh(seatGeo, mats.std({ color: 0x9a2436, roughness: 0.7 }), 30);
    const dummy = new THREE.Object3D();
    const rows: [number, number][] = [[-0.5, 8], [1.4, 8], [3.3, 7], [5.0, 7]];
    let si = 0;
    for (const [v, count] of rows) {
      const y = FY, z = this.Z(v);
      k.box(CX, y - 0.07, z, 17.6, 0.14, 1.5, 0x571019, 0, 0, 4);
      const x0 = -((count - 1) * 2.2) / 2;
      for (let c = 0; c < count; c++) {
        const x = this.X(x0 + c * 2.2);
        this.seats.push({ x, z, y });
        dummy.position.set(x, y, z); dummy.rotation.set(0, Math.PI, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
        seatMesh.setMatrixAt(si++, dummy.matrix);
        r.seat(x, y, z, Math.PI);
      }
      r.solid(CX, y, z, 8.8, 0.25, 0.35);
    }
    seatMesh.name = 'magic-seats'; seatMesh.instanceMatrix.needsUpdate = true;
    r.group.add(seatMesh);
    // ---- props instanced on the table / cabinet: cards, wands, balls ----
    const propGeo = new THREE.BoxGeometry(0.12, 0.3, 0.12);
    const propMesh = new THREE.InstancedMesh(propGeo, mats.std({ roughness: 0.5 }), 12);
    const propCols = [0xffd23f, 0xc94a3a, 0x3aa84a, 0x7a3ac9, 0x36d8ff, 0xffe9a8];
    const spots: [number, number, number][] = [
      [tx - 0.4, STAGE_Y + 0.23, tz], [tx + 0.4, STAGE_Y + 0.23, tz], [hx - 0.5, STAGE_Y + 0.85, hz], [hx + 0.5, STAGE_Y + 0.85, hz],
      [this.cabinet.x - 0.5, FY + 0.7, this.cabinet.z - 1.8], [this.cabinet.x - 0.5, FY + 1.25, this.cabinet.z - 0.6], [this.cabinet.x - 0.5, FY + 1.8, this.cabinet.z + 0.6], [this.cabinet.x - 0.5, FY + 0.7, this.cabinet.z + 1.8],
      [cx2 - 0.4, STAGE_Y + 0.55, cz2], [cx2 + 0.4, STAGE_Y + 0.55, cz2], [CX - 6, STAGE_Y + 0.5, this.Z(-4.6)], [CX + 6, STAGE_Y + 0.5, this.Z(-4.6)],
    ];
    spots.forEach(([x, y, z], i) => {
      dummy.position.set(x, y, z); dummy.rotation.set(0, i * 0.7, i % 2 ? 0.25 : -0.25); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      propMesh.setMatrixAt(i, dummy.matrix);
      propMesh.setColorAt(i, new THREE.Color(propCols[i % propCols.length]));
    });
    propMesh.instanceMatrix.needsUpdate = true;
    if (propMesh.instanceColor) propMesh.instanceColor.needsUpdate = true;
    propMesh.name = 'magic-props';
    r.group.add(propMesh);
    r.door('swing', CX, FY, this.Z(HD), 0, 1, 2.2, 2.5, doorMaterial(), RED);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.cabinet.x - 1.2, y: FY, z: this.cabinet.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(HD), nx: 0, nz: 1, dist: 32 });
    // exterior shell (deep-red facade, gold roof trim) + theatre front, visible while culled
    const ex = new DressKit(256); // shell
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2e2622);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0x6e1f2a, false, 4);
    ex.flush(r.ext, 'magic-shell', sharedDressMaterial(), 420, true);
    // six PropKit props only: MAGIC marquee over the south door, a forecourt stage
    // on the north side (the show spot), lamp, ticket desk, popcorn stall, floodlight
    props.add(r.ext, 'neon', { x: CX, y: 3.3, z: this.Z(HD) + 0.2, text: 'MAGIC', color: 0xffd23f });
    props.add(r.ext, 'stage', { x: CX, z: 355.5, rotY: Math.PI, scale: 0.85, text: 'GILDED LANTERN', color: 0xd9a83a });
    props.add(r.ext, 'lamp', { x: CX + 7, z: 354.5, color: 0xd9a83a });
    props.add(r.ext, 'desk', { x: CX - 5.5, z: this.Z(HD) + 2.2, text: 'TICKETS', color: 0xd9a83a });
    props.add(r.ext, 'stall', { x: CX + 5.5, z: this.Z(HD) + 2.2, rotY: 0.12, text: 'POPCORN', color: 0xd9a83a });
    props.add(r.ext, 'floodlight', { x: CX - 8, z: 356.5, rotY: Math.PI, color: 0xffd23f });
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(HD) + 0.1, 6, 2.6, 0.1, 0xffd9a0, 'magic-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'sit' | 'walk') {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.audience.length * 0.11 + this.tips * 0.03));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    return m;
  }

  private buildPeople() {
    const picks = [1, 4, 7, 10, 13, 16, 19, 22];
    for (let i = 0; i < picks.length; i++) {
      const s = this.seats[picks[i]];
      this.audience.push(this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, s.x, s.y + 0.1, s.z, Math.PI, 'sit'));
    }
    this.magician = this.person(MODELS.man, false, CX - 1.2, STAGE_Y, this.Z(-4.4), Math.PI, 'idle');
    this.assistant = this.person(MODELS.woman, true, this.aPos.x, this.aPos.y, this.aPos.z, 0, 'walk');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const applauding = (t % 20) < 3;
    const picks = [1, 4, 7, 10, 13, 16, 19, 22];
    for (let i = 0; i < this.audience.length; i++) {
      const m = this.audience[i];
      m.object.visible = open;
      if (!open) continue;
      m.update(dt);
      m.object.position.y = this.seats[picks[i]].y + 0.1 + (applauding ? Math.abs(Math.sin(t * 7 + i)) * 0.06 : 0);
      m.object.rotation.y = Math.PI + Math.sin(t * 0.6 + i * 1.3) * 0.08;
    }
    if (this.magician) {
      this.magician.object.visible = open;
      if (open) {
        this.magician.update(dt);
        this.magician.object.position.y = STAGE_Y + (this.acting ? Math.abs(Math.sin(t * 5)) * 0.22 : 0);
        this.magician.object.rotation.y = Math.PI + Math.sin(t * 0.5) * 0.45;
      }
    }
    if (this.assistant) {
      this.assistant.object.visible = open;
      if (open) {
        this.assistant.update(dt);
        const dx = this.aTo.x - this.aFrom.x, dz = this.aTo.z - this.aFrom.z;
        const len = Math.hypot(dx, dz);
        const prog = 0.5 + 0.5 * Math.sin(t * 0.25);
        this.aPos.set(this.aFrom.x + dx * prog, this.aFrom.y + (this.aTo.y - this.aFrom.y) * prog, this.aFrom.z + dz * prog);
        this.assistant.object.position.copy(this.aPos);
        this.assistant.object.rotation.y = Math.atan2(this.aDir * dx, this.aDir * dz);
        this.aDir = Math.cos(t * 0.25) >= 0 ? 1 : -1;
      }
    }
    const show = open && (this.acting || this.game.gfx.night > 0.4);
    this.rig.visible = show;
    if (show) for (let i = 0; i < this.rig.children.length; i++) {
      const c = this.rig.children[i];
      c.rotation.x = 0.35 + Math.sin(t * 0.7 + i * 1.9) * 0.22;
      c.rotation.z = Math.sin(t * 0.55 + i * 2.4) * 0.35;
    }
    this.spotMat.opacity = this.acting ? 0.14 + 0.12 * this.applause : 0.13;
  }

  private startAct() {
    if (this.acting || this.shifting) return;
    this.acting = true; this.actLeft = ACT_LEN; this.trickIdx = 0; this.sel = 0; this.selAxis = 0; this.hold = 0;
    this.tricksDone = 0; this.applause = 0.45; this.earned = 0;
    this.pTitle.textContent = 'THE GILDED LANTERN PRESENTS';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'MAGIC ACT!', small: 'A/D to pick the trick, hold E for 2 s at the stage' });
  }

  private finishAct(completed: boolean) {
    const was = this.acting;
    this.acting = false; this.panel.style.display = 'none';
    if (was && completed) this.game.bus.emit('toast', { big: 'STANDING OVATION!', small: `All 6 tricks - ${this.earned} dollars banked` });
    else if (was) this.game.bus.emit('toast', { big: 'ACT OVER', small: `The curtain falls early - ${this.earned} dollars kept` });
  }

  private apLabel() { return this.applause >= 0.65 ? 'x2 DOUBLE' : this.applause < 0.35 ? 'x0.5 quiet' : 'x1'; }

  private performTrick() {
    if (!this.acting || this.trickIdx >= TRICKS.length) return;
    if (this.sel === this.trickIdx) {
      const pay = this.applause >= 0.65 ? TRICK_PAY * 2 : this.applause < 0.35 ? Math.round(TRICK_PAY / 2) : TRICK_PAY;
      this.earned += pay;
      this.game.bus.emit('cash', { amount: pay, reason: 'magic trick' });
      this.game.bus.emit('toast', { big: `${TRICKS[this.trickIdx]}!`, small: `Trick ${this.trickIdx + 1}/6 - +${pay} dollars (${this.apLabel()}), applause ${Math.round(this.applause * 100)}%` });
      this.applause = Math.min(1, this.applause + 0.5);
      this.tricksDone++;
      this.trickIdx++;
      // sel stays put: the next trick needs a fresh A/D steer, not a freebie
      if (this.trickIdx >= TRICKS.length) { this.finishAct(true); return; }
    } else {
      // wrong pick: the applause bar drops (and the pick stays, so the player must steer back)
      this.applause = Math.max(0, this.applause - 0.45);
      this.game.bus.emit('toast', { big: 'WRONG TRICK!', small: `Applause ${Math.round(this.applause * 100)}% - next trick is ${TRICKS[this.trickIdx]}` });
    }
    this.hold = 0;
  }

  private startShift() {
    if (this.shifting || this.acting) return;
    this.shifting = true; this.shiftLeft = SHIFT_LEN; this.taskIdx = 0; this.hold = 0; this.taskDoneAt = -99;
    const spots: [number, number, string][] = [
      [this.cabinet.x - 1.2, this.cabinet.z, 'Fetch a wand from the prop cabinet'],
      [CX - 3.4, this.Z(-3.4), 'Fetch the top hat'],
      [CX + 4.2, this.Z(-3.4), 'Fetch a rabbit from the hutch'],
      [CX + 1.2, this.Z(-3.4), 'Fetch the levitation chair'],
      [this.X(-HW) + 1.2, this.Z(-4.0), 'Fetch a prop from the backstage hatch'],
      [CX + 1.5, this.Z(-3.4), 'Set the card box on the stage'],
    ];
    this.tasks = spots.map(([x, z, label]) => ({ x, z, label }));
    this.pTitle.textContent = 'ASSISTANT SHIFT';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'ASSISTANT SHIFT', small: 'Fetch 6 props in order - hold E 2 s at each' });
  }

  private finishShift(pay: boolean) {
    const was = this.shifting;
    this.shifting = false; this.panel.style.display = 'none';
    if (was && pay) {
      const amt = 120 + Math.round(Math.random() * 130);
      this.game.bus.emit('cash', { amount: amt, reason: 'assistant shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `Well assisted - +${amt} dollars` });
    } else if (was) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'The magician needs his props' });
  }

  private fetchProp() {
    if (!this.shifting || this.taskIdx >= this.tasks.length) return;
    this.hold = 0;
    if (this.game.time - this.taskDoneAt < 2.6) return; // the offer and the E-hold both complete a fetch
    this.taskDoneAt = this.game.time;
    this.taskIdx++;
    if (this.taskIdx >= this.tasks.length) { this.finishShift(true); return; }
    this.game.bus.emit('toast', { big: 'PROP FETCHED!', small: `${this.taskIdx}/${this.tasks.length} complete` });
  }

  private buyTip() {
    if (this.game.time - this.lastTip < 30) { this.game.bus.emit('toast', { big: 'HAT', small: 'One tip per 30 seconds' }); return; }
    if (this.game.player.cash < TIP) { this.game.bus.emit('toast', { big: 'HAT', small: `${TIP} dollars for the hat` }); return; }
    this.game.bus.emit('cash', { amount: -TIP, reason: 'magic hat tip' });
    this.lastTip = this.game.time; this.tips++;
    this.game.player.health = Math.min(100, this.game.player.health + TIP_HEAL);
    this.game.bus.emit('toast', { big: 'TIP IN THE HAT!', small: `+${TIP_HEAL} HP - the magician bows` });
  }

  private setProg(pct: number) {
    if (pct === this.lastProg) return;
    this.lastProg = pct;
    this.pFill.style.width = `${pct}%`;
  }

  private setApBar() {
    const pct = Math.round(this.applause * 100);
    if (pct === this.lastApShown) return;
    this.lastApShown = pct;
    this.pApFill.style.width = `${pct}%`;
  }

  private pulseFootlights(t: number) {
    // applause during an act, 20 s clap cycle when idle: quantised, so the GPU only hears changes
    const pulse = this.acting ? this.applause : ((t % 20) < 3 ? 0.9 : 0.25);
    const bucket = Math.round(pulse * 8);
    if (bucket === this.lastFootBucket) return;
    this.lastFootBucket = bucket;
    _col.setHex(0xffd98a).multiplyScalar(0.35 + 0.65 * pulse);
    for (let i = 0; i < 14; i++) this.footlights.setColorAt(i, _col);
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    if (this.acting) {
      this.actLeft -= dt;
      this.applause = Math.max(0, this.applause - dt * 0.025); // applause is the clock: it fades while you dawdle
      const ax = this.game.input.axis('KeyA', 'KeyD'); // keys and the phone stick alike
      if (ax > 0 && this.selAxis <= 0) this.sel = (this.sel + 1) % TRICKS.length;
      else if (ax < 0 && this.selAxis >= 0) this.sel = (this.sel + TRICKS.length - 1) % TRICKS.length;
      this.selAxis = ax;
      const near = this.dist(this.actPt.x, this.actPt.z) < 3.4 && !this.game.player.vehicle;
      this.stageRing.setVisible(near);
      if (near) (this.game as any).interact?.offer({
        id: 'magic-trick', x: this.actPt.x, y: 1, z: this.actPt.z, r: 3.4, priority: 5, hold: 2,
        label: `Perform ${TRICKS[this.sel]} - applause ${Math.round(this.applause * 100)}% (${this.apLabel()})`,
        act: () => this.performTrick(),
      });
      this.pBody.textContent = near ? `Trick ${this.trickIdx + 1}/6: ${TRICKS[this.trickIdx]} (pick: ${TRICKS[this.sel]}) - applause ${Math.round(this.applause * 100)}% ${this.apLabel()} - ${Math.ceil(this.actLeft)} s left`
        : `BACK TO THE STAGE - ${Math.ceil(this.actLeft)} s left`;
      this.setProg(Math.round((this.trickIdx / TRICKS.length) * 100));
      this.setApBar();
      this.pulseFootlights(this.game.time);
      if (this.actLeft <= 0) this.finishAct(false);
      return;
    }
    if (this.shifting) {
      this.shiftLeft -= dt;
      const task = this.tasks[this.taskIdx];
      if (task) {
        if (this.dist(task.x, task.z) < 2.6 && !this.game.player.vehicle) {
          (this.game as any).interact?.offer({
            id: `magic-fetch-${this.taskIdx}`, x: task.x, y: 1, z: task.z, r: 2.6, priority: 5, hold: 2,
            label: `Fetch: ${task.label}`, act: () => this.fetchProp(),
          });
          if (this.game.input.down('KeyE') && this.game.time - this.taskDoneAt > 2.6) this.hold += dt;
          else if (!this.game.input.down('KeyE')) this.hold = 0;
        } else if (!this.game.input.down('KeyE')) this.hold = 0;
        if (this.hold >= 2) this.fetchProp();
      }
      this.pBody.textContent = task ? `${task.label} (${this.taskIdx + 1}/${this.tasks.length}) - hold E ${this.hold.toFixed(1)}/2.0 s - ${Math.ceil(this.shiftLeft)} s left` : '';
      this.pFill.style.width = `${Math.min(100, (this.hold / 2) * 100)}%`;
      if (this.shiftLeft <= 0) this.finishShift(false);
      return;
    }
    this.stageRing.setVisible(false);
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    this.pulseFootlights(this.game.time);
    if (!this.open()) {
      this.hint.textContent = 'THE GILDED LANTERN - CLOSED (14:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearStage = this.dist(this.stagePt.x, this.stagePt.z) < 2.6;
    const nearHat = this.dist(this.hatPt.x, this.hatPt.z) < 2.2;
    const nearCab = this.dist(this.cabinet.x - 1.2, this.cabinet.z) < 2.6;
    this.hint.textContent = nearStage ? 'E - Magic act · 3 min · 6 tricks · applause pays' :
      nearHat ? `E - Tip the hat · ${TIP} dollars · +${TIP_HEAL} HP` :
      nearCab ? 'E - Assistant shift · 5 min · fetch 6 props · 120-250 dollars' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    const inter = (this.game as any).interact;
    if (nearStage) inter?.offer({ id: 'magic-act', x: this.stagePt.x, y: 1, z: this.stagePt.z, r: 2.6, priority: 4, label: 'Magic act - 6 tricks, applause pays double', act: () => this.startAct() });
    else if (nearHat) inter?.offer({ id: 'magic-tip', x: this.hatPt.x, y: 1, z: this.hatPt.z, r: 2.2, priority: 4, label: `Tip the hat - ${TIP} dollars, +${TIP_HEAL} HP`, act: () => this.buyTip() });
    else if (nearCab) inter?.offer({ id: 'magic-shift', x: this.cabinet.x - 1.2, y: 1, z: this.cabinet.z, r: 2.6, priority: 4, label: 'Assistant shift - fetch 6 props', act: () => this.startShift() });
    if (!this.game.input.pressed('KeyE')) return;
    if (nearStage) this.startAct();
    else if (nearHat) this.buyTip();
    else if (nearCab) this.startShift();
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.acting = false; this.shifting = false;
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
    if (this.room) { this.room.tick = undefined; for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } } }
    try { this.footlights?.dispose(); } catch { /* already gone */ }
    try { this.stageRing?.remove(); } catch { /* already gone */ }
    this.spotMat?.dispose();
    const skip = new Set<THREE.Object3D>([...this.audience.map((m) => m.object as THREE.Object3D), ...(this.magician ? [this.magician.object as THREE.Object3D] : []), ...(this.assistant ? [this.assistant.object as THREE.Object3D] : [])]);
    const walk = (o: THREE.Object3D) => {
      if (skip.has(o) || o.userData.prop) return; // people + shared PropKit geometry stay
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if ((m as THREE.InstancedMesh).isInstancedMesh) (m as THREE.InstancedMesh).dispose(); }
      for (const c of [...o.children]) walk(c);
    };
    if (this.root) { this.game.gfx.scene.remove(this.root); walk(this.root); }
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).magic;
  }
}
