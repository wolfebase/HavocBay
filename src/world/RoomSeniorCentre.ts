/**
 * S334 — The Bayline Senior Citizens Centre: 22 x 13 m walk-in at (-276, 464),
 * north door on the north wall facing -z. Room / INTERIORS pattern (id 'seniorcentre'), so
 * InteriorLife opens the door and portal-culls the room. Inside: a bingo hall with 10 instanced
 * bingo tables and a dauber board, a tea counter with 4 urns, a chess corner, a pension desk
 * with a queue rail, a garden-window reading nook and a noticeboard; 1 warden, 1 tea lady
 * and 12 seniors. DO: E at the dauber board for a 5-minute bingo shift (A/D picks low / mid /
 * high, hold E 1 s, 6 calls, a wrong call resets that number, a flawless run pays double);
 * E at the tea counter for a 5 dollar tea (+10 HP); E at the pension desk to serve 4
 * pensioners in order (hold E 2 s each). Open 08:00-18:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -276, CZ = 464;
const W = 22, D = 13, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6242, WOOD_D = 0x5e4228, TEAL = 0x3a7a7a, TEAL_D = 0x2a5656;
const CREAM = 0xf2ead8, SAGE = 0xb9c4a8, SAGE_D = 0xa8b394, PAPER = 0xf6f2e4;
const RED = 0xa8322a, GOLD = 0xd9b24a, STEEL = 0x8a9096, DARK = 0x2c2620, PLANT = 0x4a7a3a;
const TEA_PRICE = 5, TEA_HEAL = 10;
const BINGO_TIME = 300, BINGO_COUNT = 6, HOLD_BINGO = 1;
const QUEUE_TIME = 300, QUEUE_COUNT = 4, HOLD_QUEUE = 2;
const BANDS = ['LOW (1-30)', 'MID (31-60)', 'HIGH (61-75)'];
const BALL_COLORS = [0x3a6ad8, 0xd8451c, 0x4a9a3a, 0xd9b24a, 0x8a4ad8];

interface Person { model: CharacterModel; phase: number; baseYaw: number; kind: 'warden' | 'tea' | 'seated' | 'queue' | 'chatter' | 'walker'; }

export class RoomSeniorCentre implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private room!: Room;
  private people: Person[] = [];
  private balls!: THREE.InstancedMesh;
  private ballBase: THREE.Vector3[] = [];
  private dauberPos = { x: CX - 7.8, z: CZ - 4.4 };
  private teaPos = { x: CX + 7.5, z: CZ - 3.8 };
  private pensionPos = { x: CX + 4.5, z: CZ + 4.3 };
  private mode: 'none' | 'bingo' | 'queue' = 'none';
  private wLeft = 0;
  private called = 0;
  private served = 0;
  private sel = 0;
  private targets: number[] = [0, 1, 2, 1, 0, 2];
  private misses = 0;
  private hold = 0;
  private startX = 0;
  private startZ = 0;
  private teaReady = 0;
  private lastBody = '';
  private ballM = new THREE.Matrix4();
  private ballV = new THREE.Vector3();
  private ballQ = new THREE.Quaternion();
  private ballE = new THREE.Euler();
  private ballS = new THREE.Vector3(1, 1, 1);

  constructor(private game: Game) {
    (game as any).seniorcentre = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#eaf5d8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(16,28,26,.92);border:1px solid #7ab8b0;border-radius:10px;padding:12px 16px;color:#eaf5d8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(122,184,176,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#c8f0e8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#3a7a7a,#c8f0e8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:14px;margin-top:10px;background:#142420;border:1px solid #7ab8b0;border-radius:7px;overflow:hidden';
    bar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.room.group.visible, x: CX, z: CZ,
      seniors: 12, called: this.called, served: this.served,
      bingo: this.mode === 'bingo', queue: this.mode === 'queue', mode: this.mode,
      balls: 12, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }
  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private say(body: string) { if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; } }
  private showPanel(title: string) { this.pTitle.textContent = title; this.panel.style.display = 'block'; this.hint.style.opacity = '0'; this.lastBody = ''; }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private heal(n: number) {
    const max = (this.game.player as any).maxHealth ?? 100;
    this.game.player.health = Math.min(max, this.game.player.health + n);
  }

  private build() {
    const root = new THREE.Group(); root.name = 'seniorcentre-root'; this.game.gfx.scene.add(root);
    const r = new Room('Senior Centre', this.game.world, root, 0xffe9b8);
    this.room = r;
    const k = r.kit;
    // checker floor
    for (let i = 0; i < 25; i++) for (let j = 0; j < 15; j++)
      k.box(this.X(-HW + 0.44 + i * 0.88), FY, this.Z(-HD + 0.43 + j * 0.88), 0.88, 0.02, 0.88, (i + j) % 2 ? CREAM : SAGE_D, 0, 0, 4);
    // south / east / west walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, TEAL_D); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TEAL_D); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap at u=0, garden windows either side
    for (const s of [-1, 1]) {
      k.box(this.X(s * 6.15), FY, this.Z(-HD), 9.7, H, 0.15, TEAL_D);
      r.solid(this.X(s * 6.15), FY, this.Z(-HD), 4.85, H / 2, 0.08);
      k.box(this.X(s * 6.15), FY + 2.6, this.Z(-HD), 9.7, H - 2.6, 0.15, TEAL_D);
      r.window(this.X(s * 6.15), FY + 1.8, this.Z(-HD), 0, -1, 2.4);
      pane(r.ext, this.X(s * 6.15), FY + 1.1, this.Z(-HD), 4.6, 1.5, 0.03, 'seniorcentre-glass');
      r.impostor(glowPanel(this.X(s * 6.15), FY + 1.1, this.Z(-HD - 0.25), 4.6, 1.5, 0.02, 0xffe9b8, 'seniorcentre-impostor'));
      k.box(this.X(s * 6.15), FY, this.Z(-HD) + 0.12, 4.8, 0.35, 0.3, WOOD);
      for (let pi = 0; pi < 3; pi++) k.lump(this.X(s * 6.15 - 1.6 + pi * 1.6), FY + 0.45, this.Z(-HD) + 0.12, 0.22, 0.4, 0.22, PLANT, pi * 1.3);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.6, H - 2.6, 0.15, TEAL_D);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.3, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-8, -4, 0, 4, 8]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-7.8, -4.6], [7.5, -4.2], [4.5, 4.6]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, GOLD, 3.4);
    this.buildBingo(k, r);
    this.buildTea(k, r);
    this.buildChess(k, r);
    this.buildPension(k, r);
    this.buildNook(k, r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.5, doorMaterial(), TEAL);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.teaPos.x, y: FY, z: this.teaPos.z, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x243a38);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0xe4dcc4, false, 1);
    ex.flush(r.ext, 'seniorcentre-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(860, 80, (g) => {
      g.fillStyle = '#16262a'; g.fillRect(0, 0, 860, 80);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#c8f0e8'; g.shadowBlur = 14; g.fillStyle = '#eaf5d8'; g.fillText('BAYLINE SENIOR CENTRE', 430, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11.5, 1.1), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'seniorcentre-sign';
    r.ext.add(sign);
  }

  private buildBingo(k: DressKit, r: Room) {
    // 10 instanced tables: merged top + 4 legs + dauber tray, in two columns of five
    const top = new THREE.BoxGeometry(1.8, 0.07, 1.0).translate(0, 0.75, 0);
    const tray = new THREE.BoxGeometry(1.5, 0.05, 0.35).translate(0, 0.82, 0.28);
    const parts: THREE.BufferGeometry[] = [top, tray];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(new THREE.BoxGeometry(0.07, 0.75, 0.07).translate(sx * 0.8, 0.375, sz * 0.42));
    const geo = mergeGeometries(parts) as THREE.BufferGeometry;
    const tables = new THREE.InstancedMesh(geo, mats.std({ color: 0x7a4a2a, roughness: 0.6 }), 10);
    const m = new THREE.Matrix4();
    let idx = 0;
    for (const u of [-8.8, -6.8]) for (let row = 0; row < 5; row++) {
      const v = -4.5 + row * 2.25;
      m.setPosition(this.X(u), FY, this.Z(v)); tables.setMatrixAt(idx++, m);
      for (const sz of [-1, 1]) { k.box(this.X(u), FY, this.Z(v + sz * 0.95), 0.5, 0.45, 0.45, WOOD_D); k.box(this.X(u), FY + 0.45, this.Z(v + sz * 0.95), 0.5, 0.06, 0.06, WOOD_D); }
      r.look(this.X(u), FY, this.Z(v + 1.3), Math.PI);
    }
    tables.name = 'seniorcentre-tables'; r.group.add(tables);
    // dauber board on the north wall + a tube of 12 instanced bingo balls
    const bx = this.dauberPos.x, bz = this.Z(-5.9);
    k.box(bx, FY + 1.45, bz, 3.4, 1.0, 0.08, DARK);
    for (let i = 0; i < 5; i++) k.box(bx - 1.3 + i * 0.65, FY + 1.45, bz + 0.06, 0.5, 0.55, 0.03, BALL_COLORS[i], 0, 0.6);
    k.box(bx, FY + 1.45, bz + 0.12, 3.2, 0.06, 0.06, GOLD);
    k.box(bx, FY, bz, 0.8, 1.0, 0.8, WOOD); // dauber stand
    r.solid(bx, FY, bz, 0.4, 0.5, 0.4);
    r.look(bx, FY, this.dauberPos.z, 0);
    const ballGeo = new THREE.SphereGeometry(0.09, 10, 8);
    this.balls = new THREE.InstancedMesh(ballGeo, mats.std({ color: 0xffffff, roughness: 0.3, emissive: 0x222222, emissiveIntensity: 0.4 }), 12);
    for (let i = 0; i < 12; i++) {
      const base = new THREE.Vector3(bx - 1.35 + i * 0.245, FY + 2.15, bz + 0.15);
      this.ballBase.push(base);
      this.balls.setMatrixAt(i, new THREE.Matrix4().setPosition(base));
      this.balls.setColorAt(i, new THREE.Color(BALL_COLORS[i % 5]));
    }
    this.balls.name = 'seniorcentre-balls'; r.group.add(this.balls);
  }

  private buildTea(k: DressKit, r: Room) {
    const x = this.X(7.5), z = this.Z(-4.8);
    k.box(x, FY, z, 4.6, 1.05, 0.9, TEAL);
    k.box(x, FY + 1.05, z, 4.8, 0.06, 1.0, WOOD_D);
    for (let i = 0; i < 4; i++) {
      k.lump(x - 1.65 + i * 1.1, FY + 1.11, z, 0.2, 0.26, 0.2, GOLD, i * 0.7, 0.8);
      k.lump(x - 1.65 + i * 1.1, FY + 1.12, z + 0.35, 0.09, 0.07, 0.09, PAPER, 0, 0.7); // cup
    }
    for (const s of [-1, 1]) k.box(x + s * 1.1, FY, z + 0.95, 0.45, 0.5, 0.45, WOOD_D); // stools
    r.solid(x, FY, z, 2.3, 0.55, 0.45);
    r.look(x, FY, z + 1.2, Math.PI);
  }

  private buildChess(k: DressKit, r: Room) {
    const x = this.X(8.6), z = this.Z(4.6);
    k.box(x, FY, z, 1.6, 0.7, 1.2, WOOD);
    k.box(x, FY + 0.7, z, 1.0, 0.04, 1.0, CREAM);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++)
      k.box(x - 0.36 + i * 0.24, FY + 0.74, z - 0.36 + j * 0.24, 0.2, 0.02, 0.2, (i + j) % 2 ? DARK : CREAM);
    for (let i = 0; i < 8; i++) k.lump(x - 0.36 + (i % 4) * 0.24, FY + 0.78, z - 0.36 + Math.floor(i / 4) * 0.72, 0.06, 0.12, 0.06, i < 4 ? DARK : PAPER, 0, 0.4);
    r.solid(x, FY, z, 0.8, 0.4, 0.6);
    r.look(x - 0.9, FY, z, Math.PI / 2);
  }

  private buildPension(k: DressKit, r: Room) {
    const x = this.pensionPos.x, z = this.Z(5.3);
    k.box(x, FY, z, 4.4, 1.1, 0.9, TEAL_D);
    k.box(x, FY + 1.1, z, 4.6, 0.06, 1.0, GOLD);
    k.box(x, FY + 1.5, z, 4.2, 0.5, 0.06, PAPER, 0, 0.8); // pension sign
    r.solid(x, FY, z, 2.2, 0.55, 0.45);
    r.look(x, FY, this.pensionPos.z, 0);
    for (let i = 0; i < 4; i++) { // queue rail: posts + rails
      const qx = this.X(3.4 + i * 0.7);
      k.box(qx, FY, this.Z(3.4), 0.06, 1.0, 0.06, STEEL);
      if (i < 3) k.box(qx + 0.35, FY + 0.95, this.Z(3.4), 0.7, 0.05, 0.05, STEEL);
    }
    r.solid(this.X(4.45), FY, this.Z(3.4), 1.1, 0.5, 0.05);
  }

  private buildNook(k: DressKit, r: Room) {
    const x = this.X(-8.8), z = this.Z(4.8);
    k.box(x, FY, z, 1.8, 0.55, 1.2, WOOD_D); // low table
    k.box(x, FY + 0.55, z, 1.9, 0.05, 1.3, WOOD);
    for (let i = 0; i < 5; i++) k.box(x - 0.6 + i * 0.3, FY + 0.6, z, 0.22, 0.3, 0.4, [RED, TEAL, GOLD, PLANT, DARK][i]);
    for (const s of [-1, 1]) { k.box(x + s * 1.35, FY, z, 0.7, 0.45, 0.7, TEAL); k.box(x + s * 1.35, FY + 0.45, z, 0.7, 0.5, 0.1, TEAL_D); }
    k.box(this.X(-HW + 0.12), FY + 1.2, this.Z(0.5), 0.08, 2.2, 3.2, WOOD_D); // noticeboard
    for (let i = 0; i < 6; i++) k.box(this.X(-HW + 0.2), FY + 0.5 + (i % 3) * 0.65, this.Z(0.5 - 1.2 + Math.floor(i / 3) * 2.4), 0.02, 0.55, 0.8, PAPER, 0, 0.5);
    r.solid(x, FY, z, 0.9, 0.3, 0.6);
    r.look(x + 1.0, FY, z, -Math.PI / 2);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk' | 'sit', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.12 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, baseYaw: yaw, kind });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.pensionPos.x, this.pensionPos.z, Math.PI, 'idle', 'warden');
    this.person(MODELS.woman, true, this.teaPos.x, this.teaPos.z, Math.PI, 'idle', 'tea');
    const seated: [number, number][] = [[-8.8, -4.5], [-6.8, -2.25], [-8.8, 0], [-6.8, 2.25], [-8.8, 4.5], [-6.8, -4.5]];
    let f = false;
    for (const [u, v] of seated) { this.person(f ? MODELS.woman : MODELS.man, f, this.X(u), this.Z(v + 1.15), Math.PI, 'sit', 'seated'); f = !f; }
    for (let i = 0; i < 4; i++) this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, this.X(3.6 + i * 0.7), this.Z(3.4), 0, 'idle', 'queue');
    this.person(MODELS.woman, true, this.X(-7.4), this.Z(4.8), -Math.PI / 2, 'idle', 'chatter');
    this.person(MODELS.man, false, this.X(-10.2), this.Z(4.8), Math.PI / 2, 'idle', 'chatter');
    this.person(MODELS.woman, true, CX, CZ, 0.4, 'walk', 'walker');
    this.person(MODELS.man, false, CX, CZ, 2.6, 'walk', 'walker');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'walker') {
        const a = t * 0.07 + p.phase;
        o.position.set(CX + Math.cos(a) * 6.5, FY, CZ + Math.sin(a) * 3.2);
        o.rotation.y = -a + Math.PI / 2 + (p.phase > 2 ? Math.PI : 0);
      } else if (p.kind === 'warden' || p.kind === 'tea') {
        o.rotation.y = p.baseYaw + Math.sin(t * 0.6 + p.phase) * 0.22;
      } else if (p.kind === 'chatter') {
        o.rotation.y = p.baseYaw + Math.sin(t * 0.4 + p.phase) * 0.15;
      } else if (p.kind === 'queue') {
        o.position.y = FY + Math.abs(Math.sin(t * 1.1 + p.phase)) * 0.015;
      }
    }
    if (!open) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600) return;
    for (let i = 0; i < 12; i++) {
      const b = this.ballBase[i];
      const calledBall = this.mode === 'bingo' && i < this.called;
      this.ballV.set(b.x, b.y + Math.sin(t * 2.2 + i * 1.1) * 0.02 + (calledBall ? 0.16 : 0), b.z);
      this.ballE.set(0, t * 0.8 + i, 0); this.ballQ.setFromEuler(this.ballE);
      this.ballS.setScalar(calledBall ? 1.35 : 1);
      this.ballM.compose(this.ballV, this.ballQ, this.ballS);
      this.balls.setMatrixAt(i, this.ballM);
    }
    this.balls.instanceMatrix.needsUpdate = true;
  }

  private endBingo(payIt: boolean) {
    if (payIt && this.called >= BINGO_COUNT) {
      let amount = Math.round(150 + (this.wLeft / BINGO_TIME) * 150);
      const fullHouse = this.misses === 0;
      if (fullHouse) amount *= 2;
      this.pay(amount, 'bingo shift');
      this.game.bus.emit('toast', { big: fullHouse ? 'FULL HOUSE!' : 'BINGO COMPLETE', small: `${BINGO_COUNT} calls, ${this.misses} misses: +${amount} dollars` });
    } else if (payIt) {
      this.game.bus.emit('toast', { big: 'BINGO OVER', small: `${this.called} of ${BINGO_COUNT} calls — keep daubing next time` });
    }
    this.mode = 'none'; this.hold = 0; this.hidePanel();
  }

  private updateBingo(dt: number) {
    this.wLeft -= dt;
    if (this.wLeft <= 0) { this.endBingo(true); return; }
    if (this.game.input.pressed('KeyA')) this.sel = (this.sel + BANDS.length - 1) % BANDS.length;
    if (this.game.input.pressed('KeyD')) this.sel = (this.sel + 1) % BANDS.length;
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD_BINGO) {
        this.hold = 0;
        if (this.sel === this.targets[this.called]) {
          this.called++; this.game.shake += 0.003;
          if (this.called >= BINGO_COUNT) { this.endBingo(true); return; }
        } else {
          this.misses++;
          this.game.bus.emit('toast', { big: 'WRONG BAND!', small: `Call ${this.called + 1} needed ${BANDS[this.targets[this.called]]} — call it again` });
        }
      }
    } else this.hold = Math.max(0, this.hold - dt * 3);
    this.say(`Call ${Math.min(this.called + 1, BINGO_COUNT)}/${BINGO_COUNT} — target: ${BANDS[this.targets[this.called]]} · A/D: ${BANDS[this.sel]} · hold E ${Math.min(this.hold, HOLD_BINGO).toFixed(1)} s · ${Math.ceil(this.wLeft)} s`);
    this.pFill.style.width = `${(this.hold / HOLD_BINGO * 100).toFixed(1)}%`;
  }

  private endQueue(payIt: boolean) {
    if (payIt && this.served >= QUEUE_COUNT) {
      const amount = Math.round(80 + (this.wLeft / QUEUE_TIME) * 70);
      this.pay(amount, 'pension queue');
      this.game.bus.emit('toast', { big: 'QUEUE DONE', small: `${QUEUE_COUNT} pensioners served: +${amount} dollars` });
    } else if (payIt) {
      this.game.bus.emit('toast', { big: 'QUEUE OVER', small: `${this.served} of ${QUEUE_COUNT} pensioners served` });
    }
    this.mode = 'none'; this.hold = 0; this.hidePanel();
  }

  private updateQueue(dt: number) {
    this.wLeft -= dt;
    if (this.wLeft <= 0) { this.endQueue(true); return; }
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= HOLD_QUEUE) {
        this.hold = 0; this.served++; this.game.shake += 0.003;
        if (this.served >= QUEUE_COUNT) { this.endQueue(true); return; }
      }
    } else this.hold = Math.max(0, this.hold - dt * 3);
    this.say(`Pensioner ${Math.min(this.served + 1, QUEUE_COUNT)}/${QUEUE_COUNT} — hold E ${Math.min(this.hold, HOLD_QUEUE).toFixed(1)} s · ${Math.ceil(this.wLeft)} s left`);
    this.pFill.style.width = `${(this.hold / HOLD_QUEUE * 100).toFixed(1)}%`;
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7ab8b0' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.5;
    if (this.mode === 'bingo' || this.mode === 'queue') {
      if (Math.hypot(p.x - this.startX, p.z - this.startZ) > 7 || !this.open() || this.game.player.vehicle) {
        if (this.mode === 'bingo') this.endBingo(false); else this.endQueue(false);
        this.hint.style.opacity = '0'; return;
      }
      if (this.mode === 'bingo') this.updateBingo(dt); else this.updateQueue(dt);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE SENIOR CENTRE — CLOSED (08:00–18:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDauber = this.dist(this.dauberPos.x, this.dauberPos.z) < 2.8;
    const nearTea = this.dist(this.teaPos.x, this.teaPos.z) < 2.8;
    const nearPension = this.dist(this.pensionPos.x, this.pensionPos.z) < 2.8;
    this.hint.textContent = nearDauber ? 'E — bingo shift: A/D band, hold E 1 s per call' : nearTea ? `E — tea · ${TEA_PRICE} dollars · +${TEA_HEAL} HP` : nearPension ? 'E — run the pension queue: hold E 2 s each' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDauber) {
      this.mode = 'bingo'; this.wLeft = BINGO_TIME; this.called = 0; this.sel = 0; this.hold = 0; this.misses = 0;
      for (let i = 0; i < BINGO_COUNT; i++) this.targets[i] = Math.floor(Math.random() * BANDS.length);
      this.startX = p.x; this.startZ = p.z; this.showPanel('BINGO SHIFT');
    } else if (nearTea) {
      if (this.game.time < this.teaReady) this.game.bus.emit('toast', { big: 'TEA COUNTER', small: 'The urns are still steeping…' });
      else if (this.game.player.cash < TEA_PRICE) this.game.bus.emit('toast', { big: 'TEA COUNTER', small: `A tea is ${TEA_PRICE} dollars` });
      else { this.pay(-TEA_PRICE, 'tea'); this.heal(TEA_HEAL); this.teaReady = this.game.time + 30; this.game.bus.emit('toast', { big: 'TEA TIME', small: `+${TEA_HEAL} HP — warm, strong, unhurried` }); }
    } else if (nearPension) {
      this.mode = 'queue'; this.wLeft = QUEUE_TIME; this.served = 0; this.hold = 0;
      this.startX = p.x; this.startZ = p.z; this.showPanel('PENSION QUEUE');
    }
  }
}
