/**
 * S3261 - Racquet Hall, now the net picks the side (Palm Flats): 24 x 14 m
 * walk-in hall at (525, -273), north door at (525, -281) facing -z, on the
 * Room / INTERIORS pattern (id 'racquet'). Stucco hall front with coral posts
 * and a neon RACQUET sign over the courts. West: two squash courts. East: two
 * badminton courts served by ONE movable net and ONE batch of balls.
 * The Drift Rally (desk outside the door, PAY.petty entry): a 90 s rally in
 * which the net drifts one court every 15 s - hold 1 s on the open court for
 * PAY.petty, a closed court costs 10 s; 5 rallies pay PAY.job. Squash, smash,
 * rental, hire and coaching offers stay. Open 07:00-22:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System, Blip } from '../core/Game';
import { Room, doorMaterial, pane, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 525, CZ = -273;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WALL = 0xd8dde2, WALL2 = 0x8fa8b8, FLOOR = 0x3a4250, WOOD = 0x7a5a38, WOOD_D = 0x543e24;
const SQUASH_FLOOR = 0x1f6a4a, BAD_FLOOR = 0x2a5a8a, LINE = 0xf4f8ff;
const SQUASH = { a: { x: -8, z: 0 }, b: { x: -1, z: 0 } };
const BAD = [{ x: 7, z: -3 }, { x: 7, z: 3.5 }];
const RALLY_COST = 10, SMASH_COST = 5, RENTAL_COST = 5, RALLY_TIME = 300;
const DRIFT_TIME = 90, DRIFT_SHIFT = 15, DRIFT_NEED = 5, BALLS = 6;
const DESK = { x: CX + 3, z: CZ - HD - 2.0 };
const COACH = { x: CX + 7.6, z: CZ + 5.4 };
const PRO = { x: CX - 8, z: CZ - 4.5 };
const CORAL = 0xff6a5a;
const _s = new THREE.Vector3();

interface Person { model: CharacterModel; phase: number; kind: 'coach' | 'pro' | 'player'; s: number; }

export class RoomRacquetHall implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private room!: Room;
  private root!: THREE.Group;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private netGroup!: THREE.Group;
  private netGeo!: THREE.BufferGeometry;
  private balls!: InstBatch;
  private _m = new THREE.Matrix4();
  private blip: Blip = { x: CX, z: CZ, color: '#4aa8ff' };
  private rallyOn = false; private rallyLeft = 0; private shiftT = 0;
  private openIdx = 0; private worked = false; private rallies = 0;
  private netFromZ = CZ + BAD[0].z; private netToZ = CZ + BAD[0].z; private netAnim = 1;
  private disposed = false;
  private people: Person[] = [];
  private ball!: THREE.Mesh;      // squash ball
  private shuttle!: THREE.Mesh;   // badminton shuttlecock
  private shopPos = { x: CX + 9.4, z: CZ + 5.4 };
  private mode: 'squash' | 'smash' | null = null;
  private modeLeft = 0;
  private scoreP = 0; private scoreAI = 0;
  private ballT = 0.15; private ballDir = 1; private playerX = 0;
  private smashHits = 0; private sweep = 0; private sweepDir = 1; private greenLo = 0.42; private greenHi = 0.58;
  private dayIndex = 0; private lastHour = -1; private rentalDay = -1;
  private visible = false; private dimmed = false;   private lastBody = '';


  constructor(private game: Game) {
    (game as any).racquet = this;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,18,30,.92);border:1px solid #4aa8ff;border-radius:10px;padding:12px 16px;color:#d8f0ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(74,168,255,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#8ac8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#2a5a8a,#ffd76a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#12202e;border:1px solid #4aa8ff;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open() || this.rallyOn, visible: this.visible, x: CX, z: CZ,
      players: this.people.filter((p) => p.kind === 'player').length,
      rallies: this.mode === 'squash' ? { p: this.scoreP, ai: this.scoreAI } : 0,
      smash: this.mode === 'smash' ? this.smashHits : 0,
      drift: { on: this.rallyOn, open: this.openIdx + 1, rallies: this.rallies, left: Math.ceil(this.rallyLeft) },
      mode: this.mode, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  busy() { return this.rallyOn || this.mode !== null; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small?: string) { this.game.bus.emit('toast', { big, small }); }
  private heal(n: number) { const p = this.game.player; p.health = Math.min((p as any).maxHealth ?? 100, p.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'racquet-root'; this.game.gfx.scene.add(root);
    this.root = root;
    const r = new Room('RacquetHall', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    // floor + walls (north wall gets the door gap, south wall solid)
    k.box(CX, FY, CZ, W, 0.06, D, FLOOR);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(this.X(-11.2), FY, this.Z(-HD), 1.6, H, 0.15, WALL);
    k.box(this.X(11.2), FY, this.Z(-HD), 1.6, H, 0.15, WALL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.4, H - 2.6, 0.15, WALL);
    r.solid(this.X(-11.2), FY, this.Z(-HD), 0.8, H / 2, 0.08);
    r.solid(this.X(11.2), FY, this.Z(-HD), 0.8, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.2, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL2);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * HW), FY + 1.1, CZ, 0.15, 0.05, D, LINE);
    }
    r.ceiling(-HW, -HD, HW, HD, FY + H, 0xe8e4da);
    for (const [u, v] of [[-8, -4], [-8, 4], [-1, -4], [-1, 4], [7, -4.5], [7, 3.5], [0, 0], [4.5, 0]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.3, this.Z(v), 4.2);
    // ---- squash courts (west): coloured floor, white lines, low side walls, glass backs ----
    for (const c of [SQUASH.a, SQUASH.b]) {
      k.box(this.X(c.x), FY + 0.03, this.Z(c.z), 6, 0.04, 12, SQUASH_FLOOR);
      k.box(this.X(c.x - 2.6), FY + 0.06, this.Z(c.z), 0.08, 0.03, 12, LINE);
      k.box(this.X(c.x + 2.6), FY + 0.06, this.Z(c.z), 0.08, 0.03, 12, LINE);
      for (const v of [-5.6, 0, 5.6]) k.box(this.X(c.x), FY + 0.06, this.Z(v), 6, 0.03, 0.08, LINE);
      k.box(this.X(c.x - 3.05), FY, this.Z(c.z), 0.1, 1.1, 12, WALL2);
      k.box(this.X(c.x + 3.05), FY, this.Z(c.z), 0.1, 1.1, 12, WALL2);
      r.solid(this.X(c.x - 3.05), FY, this.Z(c.z), 0.06, 0.55, 6);
      r.solid(this.X(c.x + 3.05), FY, this.Z(c.z), 0.06, 0.55, 6);
      pane(r.ext, this.X(c.x), FY + 1.1, this.Z(-6.4), 6, 2.2, 0.03, `racquet-squash-glass-${c.x}`);
      pane(r.ext, this.X(c.x), FY + 1.1, this.Z(6.4), 6, 2.2, 0.03, `racquet-squash-glass-s${c.x}`);
      r.window(this.X(c.x), FY + 1.8, this.Z(-6.4), 0, -1, 3);
      r.look(this.X(c.x), FY, this.Z(c.z), Math.PI / 2);
    }
    // glass divider between the two squash courts
    pane(r.ext, this.X(-4.5), FY + 1.1, CZ, 0.03, 2.2, 12, 'racquet-divider');
    // ---- badminton courts (east): blue floor, lines, nets ----
    for (const c of BAD) {
      k.box(this.X(c.x), FY + 0.03, this.Z(c.z), 8, 0.04, 5.4, BAD_FLOOR);
      k.box(this.X(c.x), FY + 0.06, this.Z(c.z - 2.4), 8, 0.03, 0.08, LINE);
      k.box(this.X(c.x), FY + 0.06, this.Z(c.z + 2.4), 8, 0.03, 0.08, LINE);
      k.box(this.X(c.x - 3.6), FY + 0.06, this.Z(c.z), 0.08, 0.03, 5.4, LINE);
      k.box(this.X(c.x + 3.6), FY + 0.06, this.Z(c.z), 0.08, 0.03, 5.4, LINE);
      k.box(this.X(c.x), FY + 0.06, this.Z(c.z), 8, 0.03, 0.05, LINE);
      // the net is ONE movable mesh (buildNet), it drifts between these courts
      r.look(this.X(c.x), FY, this.Z(c.z), Math.PI / 2);
    }
    // ---- pro shop counter, shoe rack, water station ----
    const sp = this.shopPos;
    k.box(sp.x, FY, sp.z, 4.6, 1.1, 1.0, WOOD);
    k.box(sp.x, FY + 1.1, sp.z, 4.9, 0.07, 1.2, WOOD_D);
    for (let i = 0; i < 6; i++) { // racket display uprights
      const rx = sp.x - 2 + i * 0.8;
      k.prism(rx, FY + 1.35, sp.z, 0.09, 0.5, [0xd84a3a, 0x3a8ad8, 0xffd23f][i % 3], 6);
      k.box(rx, FY + 1.12, sp.z, 0.3, 0.04, 0.2, LINE);
    }
    r.solid(sp.x, FY, sp.z, 2.3, 0.55, 0.5);
    r.lamp(sp.x, FY + 1.7, sp.z, 3.4);
    k.box(this.X(10.6), FY, this.Z(2.2), 0.9, 2.0, 0.6, WOOD_D); // shoe rack
    for (let i = 0; i < 3; i++) k.box(this.X(10.6), FY + 0.3 + i * 0.6, this.Z(2.2), 0.95, 0.05, 0.7, WOOD);
    r.solid(this.X(10.6), FY, this.Z(2.2), 0.45, 1.0, 0.3);
    k.box(this.X(1.8), FY, this.Z(5.6), 0.7, 1.2, 0.5, 0x3a6ab8); // water station
    k.box(this.X(1.8), FY + 1.2, this.Z(5.6), 0.9, 0.08, 0.7, 0x7fe8f0, 0, 1.0);
    r.solid(this.X(1.8), FY, this.Z(5.6), 0.35, 0.6, 0.25);
    // scoreboard on the south wall
    k.box(this.X(-4), FY + 2.6, this.Z(HD - 0.12), 4.4, 1.0, 0.08, 0x14202e);
    k.box(this.X(-4), FY + 2.6, this.Z(HD - 0.17), 4.0, 0.8, 0.04, 0x0a1826, 0, 0.9);
    // ---- squash ball + shuttlecock (animated during minigames) ----
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.4, roughness: 0.4 }));
    this.ball.name = 'racquet-squash-ball'; this.ball.visible = false; r.group.add(this.ball);
    const shuttleGeo = new THREE.ConeGeometry(0.09, 0.18, 8).rotateX(Math.PI);
    this.shuttle = new THREE.Mesh(shuttleGeo, mats.std({ color: 0xf4f8ff, emissive: 0x9ad8ff, emissiveIntensity: 0.8, roughness: 0.4 }));
    this.shuttle.name = 'racquet-shuttle'; this.shuttle.visible = false; r.group.add(this.shuttle);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xffe08a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: sp.x + 2.8, y: FY, z: sp.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.buildNet(r);
    this.balls = inst.batch('sphere', BALLS, { owner: r.group, color: 0xffd23f });
    this.balls.visible = false;
    for (let i = 0; i < BALLS; i++) { this._m.makeScale(0.001, 0.001, 0.001); this.balls.setMatrixAt(i, this._m); }
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-RacquetHall@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior roof trim + neon sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, 0x2a5a8a); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, 0x2a5a8a); }
    // stucco hall front over the north door + coral posts flanking the courts
    ex.box(CX, FY + 0.4, this.Z(-HD) - 0.18, W - 4, 1.1, 0.22, 0xe8dcc4);
    ex.box(CX, FY + H - 0.5, this.Z(-HD) - 0.18, W - 4, 1.0, 0.22, 0xe8dcc4);
    for (const s of [-1, 1]) {
      ex.prism(this.X(s * 9.5), 0, this.Z(-HD) - 0.6, 0.22, 3.5, CORAL, 8);
      ex.box(this.X(s * 9.5), 3.5, this.Z(-HD) - 0.6, 0.6, 0.12, 0.6, CORAL);
      ex.prism(this.X(7), 0, this.Z(-4.6), 0.16, 1.2, CORAL, 8);
      ex.prism(this.X(7), 0, this.Z(4.6), 0.16, 1.2, CORAL, 8);
    }
    roomShell(r, ex, 0xd8dde2, true, 2);
    ex.flush(r.ext, 'racquet-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 92, (g) => {
      g.fillStyle = '#0a1a2e'; g.fillRect(0, 0, 760, 92);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#4aa8ff'; g.shadowBlur = 16; g.fillStyle = '#d8f0ff'; g.fillText('SQUASH & BADMINTON HALL', 380, 48);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.45), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'racquet-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    // six PropKit props on the north front: lettered neon over the courts, desk for the Drift Rally
    props.add(r.ext, 'neon', { x: CX, y: FY + H + 1.2, z: this.Z(-HD) - 0.45, rotY: Math.PI, text: 'RACQUET', color: CORAL });
    props.add(r.ext, 'desk', { x: DESK.x, z: DESK.z, rotY: Math.PI, text: 'DRIFT RALLY', color: CORAL });
    props.add(r.ext, 'stall', { x: CX - 7, z: this.Z(-HD) - 2.2, rotY: Math.PI, text: 'RACKETS', color: 0x2a8ad8 });
    props.add(r.ext, 'sign', { x: CX - 3.4, z: this.Z(-HD) - 2.2, rotY: Math.PI, text: 'OPEN 07-22', color: 0xffd23f });
    props.add(r.ext, 'lamp', { x: CX - 9.6, z: this.Z(-HD) - 2.2, color: 0xffd98a });
    props.add(r.ext, 'floodlight', { x: CX + 9.6, z: this.Z(-HD) - 2.2, rotY: Math.PI, color: 0x9ad8ff });
  }

  /** One movable net: tape + strands + coral end posts, merged into a single vertex-coloured mesh. */
  private buildNet(r: Room) {
    const parts: THREE.BufferGeometry[] = [];
    const part = (hex: number, w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count;
      const col = new Float32Array(n * 3);
      const c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    part(0xf4f8ff, 8, 0.07, 0.07, 0, FY + 0.88, 0);
    for (let i = 0; i <= 16; i++) part(0x9aa8b8, 0.015, 0.84, 0.015, -3.9 + i * 0.5, FY + 0.45, 0);
    for (let i = 0; i <= 4; i++) part(0x9aa8b8, 8, 0.015, 0.015, 0, FY + 0.12 + i * 0.18, 0);
    part(CORAL, 0.09, 1.15, 0.09, -4.05, FY + 0.57, 0);
    part(CORAL, 0.09, 1.15, 0.09, 4.05, FY + 0.57, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.netGeo = geo;
    this.netGroup = new THREE.Group();
    this.netGroup.name = 'racquet-drift-net';
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = false;
    this.netGroup.add(mesh);
    this.netGroup.position.set(this.X(7), 0, CZ + BAD[0].z);
    r.group.add(this.netGroup);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], s = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s });
    return m;
  }

  private buildPeople() {
    this.person(false, this.X(7.6), this.Z(5.4), -Math.PI / 2, 'idle', 'coach');       // coach at pro shop
    this.person(false, this.X(-8), this.Z(-4.5), Math.PI / 2, 'idle', 'pro');           // pro, court A
    this.person(true, this.X(-1), this.Z(4.5), -Math.PI / 2, 'idle', 'pro');           // pro, court B
    for (let i = 0; i < 6; i++) this.person(i % 2 === 1, 0, 0, 0, 'walk', 'player', i * 3.1);
  }

  /** Players stroll the east badminton hall rectangle. */
  private pathPos(s: number, out: { x: number; z: number; yaw: number }) {
    const x0 = 3.4, x1 = 10.2, z0 = -5.2, z1 = 5.2;
    const L1 = x1 - x0, L2 = z1 - z0, per = 2 * L1 + 2 * L2;
    s = ((s % per) + per) % per;
    if (s < L1) { out.x = x0 + s; out.z = z0; out.yaw = Math.PI / 2; }
    else if (s < L1 + L2) { out.x = x1; out.z = z0 + (s - L1); out.yaw = 0; }
    else if (s < 2 * L1 + L2) { out.x = x1 - (s - L1 - L2); out.z = z1; out.yaw = -Math.PI / 2; }
    else { out.x = x0; out.z = z1 - (s - 2 * L1 - L2); out.yaw = Math.PI; }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const out = { x: 0, z: 0, yaw: 0 };
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'player') {
        p.s += dt * 0.85;
        this.pathPos(p.s, out);
        p.model.object.position.set(this.X(out.x), FY, this.Z(out.z));
        p.model.object.rotation.y = out.yaw;
      } else p.model.object.rotation.y += Math.sin(t * 0.35 + p.phase) * 0.004;
    }
    // animated rally ball / shuttle follow the minigame state
    if (this.mode === 'squash') {
      const bx = -2.5 + this.ballT * 5;
      this.ball.position.set(this.X(SQUASH.a.x + bx), FY + 0.35 + Math.abs(Math.sin(this.ballT * 9)) * 0.55, this.Z(0));
      this.ball.visible = true;
    } else this.ball.visible = false;
    if (this.mode === 'smash') {
      this.shuttle.position.set(this.X(BAD[0].x + (this.sweep - 0.5) * 6.4), FY + 1.15 + Math.abs(Math.sin(this.sweep * 12)) * 0.35, this.Z(BAD[0].z));
      this.shuttle.visible = true;
    } else this.shuttle.visible = false;
  }

  private startDrift() {
    if (this.rallyOn || this.mode || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'drift rally entry')) { this.toast('DRIFT RALLY', `${PAY.petty} dollars to enter`); return; }
    this.rallyOn = true; this.rallyLeft = DRIFT_TIME; this.shiftT = 0;
    this.openIdx = 0; this.worked = false; this.rallies = 0;
    this.netFromZ = CZ + BAD[0].z; this.netToZ = this.netFromZ; this.netAnim = 1;
    this.game.bus.emit('mission', { kind: 'start', id: 'racquet-drift-rally', text: 'Drift Rally: work the open court' });
    this.toast('DRIFT RALLY', `Net drifts every ${DRIFT_SHIFT} s - work the open court for ${PAY.petty} dollars`);
  }

  private endDrift(done: boolean) {
    if (!this.rallyOn) return;
    this.rallyOn = false; this.balls.visible = false;
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'racquet-drift-rally' });
    if (done) this.toast('DRIFT RALLY', `${this.rallies}/${DRIFT_NEED} rallies - the net stays put for now`);
    else this.toast('DRIFT RALLY OVER', `${this.rallies}/${DRIFT_NEED} rallies banked`);
    this.setHud('');
  }

  private shiftNet() {
    this.openIdx = 1 - this.openIdx;
    this.worked = false; this.shiftT = 0;
    this.netFromZ = this.netGroup.position.z; this.netToZ = CZ + BAD[this.openIdx].z; this.netAnim = 0;
    this.toast('NET DRIFTS', `Open court is now court ${this.openIdx + 1} - work it before it moves again`);
  }

  private bankRally(i: number) {
    if (!this.rallyOn || i !== this.openIdx) return;
    if (this.worked) { this.toast('COURT WORKED', 'This court is done - wait for the net to drift'); return; }
    this.worked = true; this.rallies++;
    this.pay(PAY.petty, 'drift rally - open court');
    this.toast('RALLY BANKED', `Court ${i + 1} - +${PAY.petty} dollars (${this.rallies}/${DRIFT_NEED})`);
    if (this.rallies >= DRIFT_NEED) {
      this.rallies = 0;
      this.pay(PAY.job, 'drift rally - five rallies');
      this.toast('FIVE RALLIES', `+${PAY.job} dollars - the hall owes you one`);
    }
  }

  private closedCourt(i: number) {
    if (!this.rallyOn) return;
    this.rallyLeft -= 10;
    this.toast('CLOSED COURT', `The net is on court ${this.openIdx + 1} - 10 s lost`);
    if (this.rallyLeft <= 0) this.endDrift(false);
  }

  private coachPlayer() {
    if (!charge(this.game, PAY.petty, 'racquet coaching')) { this.toast('COACHING', `${PAY.petty} dollars for a session`); return; }
    this.heal(5);
    this.toast('COACHING', 'Footwork first - +5 HP, the net drifts, you do not');
  }

  private hirePro() {
    if (!charge(this.game, PAY.petty, 'hire a racquet pro')) { this.toast('HIRE A PRO', `${PAY.petty} dollars to hire`); return; }
    this.startSquash(true);
  }

  private startSquash(free = false) {
    this.mode = 'squash'; this.modeLeft = RALLY_TIME;
    this.scoreP = 0; this.scoreAI = 0; this.ballT = 0.15; this.ballDir = 1; this.playerX = 0;
    this.pTitle.textContent = 'SQUASH RALLY - FIRST TO 7';
    this.panel.style.display = 'block';
    if (!free) this.pay(-RALLY_COST, 'squash rally entry');
    this.toast('SQUASH RALLY', 'A/D to move - hold E as the ball reaches your end');
  }

  private endSquash(won: boolean) {
    this.mode = null; this.panel.style.display = 'none';
    if (won) {
      const amount = 100 + Math.min(150, (this.scoreAI ? 15 * (7 - this.scoreAI) : 150) + Math.ceil(this.modeLeft / 30) * 2);
      this.pay(amount, 'squash rally win');
      this.toast('RALLY WON', `You take it ${this.scoreP}-${this.scoreAI}: +${amount} dollars`);
    } else this.toast('RALLY LOST', `Final score ${this.scoreP}-${this.scoreAI}`);
  }

  private startSmash() {
    this.mode = 'smash'; this.modeLeft = 60; this.smashHits = 0;
    this.sweep = 0; this.sweepDir = 1; this.greenLo = 0.42; this.greenHi = 0.58;
    this.pTitle.textContent = 'BADMINTON SMASH - 3 HITS';
    this.panel.style.display = 'block';
    this.pay(-SMASH_COST, 'badminton smash entry');
    this.toast('SMASH CHALLENGE', 'Press E when the marker is in the green zone');
  }

  private endSmash(won: boolean) {
    this.mode = null; this.panel.style.display = 'none';
    if (won) { this.pay(50, 'badminton smash win'); this.toast('SMASH WINNER', 'Three clean smashes: +50 dollars'); }
    else this.toast('SMASH OVER', `${this.smashHits}/3 smashes - no prize this time`);
  }

  private updateMode(dt: number) {
    this.modeLeft -= dt;
    if (this.modeLeft <= 0) {
      if (this.mode === 'squash') this.endSquash(this.scoreP > this.scoreAI);
      else this.endSmash(false);
      return;
    }
    if (this.mode === 'squash') {
      if (this.game.input.down('KeyA')) this.playerX = Math.max(-2.6, this.playerX - dt * 3.2);
      if (this.game.input.down('KeyD')) this.playerX = Math.min(2.6, this.playerX + dt * 3.2);
      this.ballT += dt * 0.32 * this.ballDir;
      if (this.ballT >= 1) {
        // ball reaches the player's end: hit if holding E and lined up
        if (this.game.input.down('KeyE') && Math.abs(this.playerX - 2.5) < 1.35) this.scoreP++;
        else this.scoreAI++;
        this.ballT = 0.85; this.ballDir = -1;
        if (this.scoreP >= 7) this.endSquash(true);
        else if (this.scoreAI >= 7) this.endSquash(false);
        return;
      }
      if (this.ballT <= 0) { this.ballT = 0.15; this.ballDir = 1; }
      const label = `YOU ${this.scoreP} - ${this.scoreAI} OPPONENT - A/D move, hold E at your end - ${Math.ceil(this.modeLeft)} s`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      this.pFill.style.width = `${(this.ballT * 100).toFixed(0)}%`;
    } else if (this.mode === 'smash') {
      this.sweep += dt * 0.9 * this.sweepDir;
      if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; }
      if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
      const inGreen = this.sweep >= this.greenLo && this.sweep <= this.greenHi;
      const label = `SMASHES ${this.smashHits}/3 - ${inGreen ? 'GREEN! PRESS E NOW' : 'wait for the green...'} - ${Math.ceil(this.modeLeft)} s`;
      if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
      this.pFill.style.width = `${(this.sweep * 100).toFixed(0)}%`;
      if (this.game.input.pressed('KeyE')) {
        if (inGreen) {
          this.smashHits++;
          this.greenLo = 0.38 + ((this.smashHits * 37) % 20) / 100;
          this.greenHi = this.greenLo + 0.16;
          if (this.smashHits >= 3) this.endSmash(true);
        } else this.toast('SMASH MISSED', 'The marker was outside the green zone');
      }
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dHome = Math.hypot(p.x - CX, p.z - CZ);
    if (dHome < 150) this.game.frameBlips.push(this.blip);
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const hour = this.game.gfx.timeOfDay;
    if (this.lastHour >= 0 && hour < this.lastHour) this.dayIndex++;
    this.lastHour = hour;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.mode) {
      if (dHome > 600 || this.game.player.vehicle || !this.open()) { this.mode = null; this.panel.style.display = 'none'; return; }
      this.updateMode(dt);
      return;
    }
    if (dHome > 600) { this.setHud(''); return; }
    // drift rally: net shifts one court every DRIFT_SHIFT s, balls ride the open court
    if (this.rallyOn) {
      if (!this.open() || this.game.player.vehicle) this.endDrift(false);
      else {
        this.rallyLeft -= dt; this.shiftT += dt;
        if (this.shiftT >= DRIFT_SHIFT) this.shiftNet();
        if (this.rallyLeft <= 0) this.endDrift(false);
        else {
          this.setHud(`DRIFT RALLY ${this.rallies}/${DRIFT_NEED} - open court ${this.openIdx + 1} - ${Math.ceil(this.rallyLeft)} s`);
          this.balls.visible = true;
          const t = this.game.time;
          for (let i = 0; i < BALLS; i++) {
            const bx = this.X(7) + (i - (BALLS - 1) / 2) * 1.15;
            const by = FY + 0.15 + Math.abs(Math.sin(t * 3.2 + i * 1.1)) * 0.55;
            this._m.makeTranslation(bx, by, this.Z(BAD[this.openIdx].z) + Math.sin(t * 2 + i) * 0.3).scale(_s.set(0.12, 0.12, 0.12));
            this.balls.setMatrixAt(i, this._m);
          }
        }
      }
    }
    if (this.netAnim < 1) {
      this.netAnim = Math.min(1, this.netAnim + dt * 2.2);
      this.netGroup.position.z = this.netFromZ + (this.netToZ - this.netFromZ) * (1 - (1 - this.netAnim) * (1 - this.netAnim));
    }
    if (!this.open() || this.game.player.vehicle || this.game.dead) return;
    const offer = (o: { id: string; x: number; y: number; z: number; r: number; priority: number; label: string; act: () => void; hold?: number }) =>
      (this.game as any).interact?.offer(o);
    if (!this.rallyOn && this.dist(DESK.x, DESK.z) < 6) {
      offer({ id: 'racquet-drift-start', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 6, label: `Drift Rally - ${PAY.petty} dollars - 90 s, net drifts`, act: () => this.startDrift() });
    }
    for (let i = 0; i < BAD.length; i++) {
      if (this.dist(this.X(BAD[i].x), this.Z(BAD[i].z)) > 6) continue;
      if (this.rallyOn) {
        const open = i === this.openIdx;
        offer({ id: `racquet-court-${i + 1}`, x: this.X(BAD[i].x), y: 1, z: this.Z(BAD[i].z), r: 4, priority: 7, hold: 1,
          label: open ? (this.worked ? `Court ${i + 1} worked - wait for the net` : `Work the open court ${i + 1} - hold, +${PAY.petty} dollars`) : `Court ${i + 1} is closed - hold costs 10 s`,
          act: () => (open ? this.bankRally(i) : this.closedCourt(i)) });
      } else if (this.dist(this.X(BAD[i].x), this.Z(BAD[i].z)) < 3.5) {
        offer({ id: `racquet-smash-${i + 1}`, x: this.X(BAD[i].x), y: 1, z: this.Z(BAD[i].z), r: 3.5, priority: 4, label: `Badminton smashes - ${SMASH_COST} dollars - 3 hits`, act: () => this.startSmash() });
      }
    }
    for (const [k, sq] of [['a', SQUASH.a], ['b', SQUASH.b]] as const) {
      if (this.dist(this.X(sq.x), this.Z(0)) < 3.5) {
        offer({ id: `racquet-squash-${k}`, x: this.X(sq.x), y: 1, z: this.Z(0), r: 3.5, priority: 4, label: `Squash rally - ${RALLY_COST} dollars - first to 7`, act: () => this.startSquash() });
      }
    }
    if (this.dist(PRO.x, PRO.z) < 4) {
      offer({ id: 'racquet-hire-pro', x: PRO.x, y: 1, z: PRO.z, r: 4, priority: 5, hold: 1, label: `Hire a pro - ${PAY.petty} dollars`, act: () => this.hirePro() });
    }
    if (this.dist(COACH.x, COACH.z) < 4) {
      offer({ id: 'racquet-coaching', x: COACH.x, y: 1, z: COACH.z, r: 4, priority: 5, hold: 1, label: `Coaching - ${PAY.petty} dollars`, act: () => this.coachPlayer() });
    }
    if (this.dist(this.shopPos.x, this.shopPos.z) < 3.5) {
      offer({ id: 'racquet-rental', x: this.shopPos.x, y: 1, z: this.shopPos.z, r: 3.5, priority: 3,
        label: this.rentalDay === this.dayIndex ? 'Racket rental - already rented today' : `Racket rental - ${RENTAL_COST} dollars - +10 HP`,
        act: () => {
          if (this.rentalDay === this.dayIndex) { this.toast('PRO SHOP', 'Already rented a racket today'); return; }
          this.rentalDay = this.dayIndex;
          this.pay(-RENTAL_COST, 'racket rental'); this.heal(10);
          this.toast('RACKET RENTAL', '+10 HP - fresh grip, good luck out there');
        } });
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.rallyOn = false; this.mode = null;
    this.setHud('');
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
    if (this.room) { this.room.tick = undefined; for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } } }
    this.balls?.dispose();
    this.game.gfx.scene.remove(this.root);
    const walk = (o: THREE.Object3D) => {
      if (o.userData.prop) return; // PropKit geometries/materials are shared
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if ((m as THREE.InstancedMesh).isInstancedMesh) (m as THREE.InstancedMesh).dispose(); }
      for (const c of [...o.children]) walk(c);
    };
    walk(this.root);
    this.netGeo?.dispose();
    this.signMat?.dispose();
    this.panel.remove(); this.hud?.remove();
    delete (this.game as any).racquet;
  }
}
