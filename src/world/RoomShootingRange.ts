/**
 * S91 — The Backstop: a 22 x 13 m indoor shooting range at (-200, 205),
 * east door at (-189, 210) behind the firing line, facing +x. Built on the Room / INTERIORS pattern (id 'shootingrange'),
 * so InteriorLife opens the door and portal-culls the room. Six lanes with retractable paper
 * targets on steel carriers, a bullet-trap wall, a counter with four lockers, a safety-officer
 * desk and a viewing gallery. DO: E at the counter for a 10 dollar 3-minute lane rental — A/D to
 * aim, hold E to charge, release to fire at a moving / popping target set (10 targets, 6 hits
 * pays 50-120 dollars); 3 misses into the trap end the session early with no pay. E at the
 * gallery for a 5 dollar safety briefing (+10 HP, 5 minute double-score flag). Open 09:00-23:00.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Room, doorMaterial } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { gear, pistolGeometry } from '../render/FolkGear';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = -200, CZ = 205; // 5 m east of the block centre: a corner shop stands at x -232..-212
const W = 22, D = 13, FY = 0.18, H = 4.2;
const HW = W / 2, HD = D / 2;
const STEEL = 0x6a7078, DARK = 0x2a2d33, RUBBER = 0x3a3e46, CREAM = 0xe6e2d6, WOOD = 0x6b4a2a, WOOD_D = 0x46301a;
const ORANGE = 0xff7a1a, RED = 0xc0283a, GOLD = 0xffd23f, TEAL = 0x2a7a8a;
const LANES = [-8.25, -4.95, -1.65, 1.65, 4.95, 8.25].map((u) => CX + u); // world x
const FIRE_Z = CZ + 3.6, TARGET_Z = CZ - 5.9;
/** door in the east wall, behind the shooters (they stand at FIRE_Z + 0.9 and shoot to -z) */
const DOOR_V = 5.3;

export class RoomShootingRange implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private guns!: THREE.InstancedMesh;
  private peopleSpot: { x: number; z: number; yaw: number; phase: number; officer: boolean }[] = [];
  private targets!: THREE.InstancedMesh;
  private targetState: ('pending' | 'hit' | 'miss')[] = Array(10).fill('pending');
  private dummy = new THREE.Object3D();
  private tmpColor = new THREE.Color();
  private counterPos = { x: CX + 9.3, z: CZ + 1.5 };
  private galleryPos = { x: CX, z: CZ + 5.2 };
  private phase: 'idle' | 'aim' | 'charge' = 'idle';
  private timeLeft = 0;
  private aim = 0;
  private target = 0;
  private power = 0;
  private hits = 0;
  private misses = 0;
  private shots = 0;
  private wasE = false;
  private doubleUntil = 0;
  private visible = false;
  private sessions = 0;

  constructor(private game: Game) {
    (game as any).shootingRange = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(12,10,8,.94);border:1px solid #ff7a1a;border-radius:10px;padding:12px 16px;color:#f4e6d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,122,26,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff9a3f;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:10px;margin-top:10px;border-radius:5px;background:linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a);transition:width .1s linear';
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      shooters: this.peopleSpot.filter((s) => !s.officer).length,
      session: this.phase !== 'idle', hits: this.hits, misses: this.misses,
      shots: this.shots, sessions: this.sessions, double: this.game.time < this.doubleUntil,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const root = new THREE.Group(); root.name = 'shootingrange-root'; this.game.gfx.scene.add(root);
    const r = new Room('shootingrange', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    k.box(CX, FY, CZ, W, 0.02, D, RUBBER); // rubber lane floor
    for (const lx of LANES) k.box(lx, FY, CZ - 1, 2.2, 0.015, 10.5, DARK, 0, 0, 4); // lane strips
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x3c4048); // south wall
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    k.box(this.X(-HW), FY, CZ, 0.15, H, D, 0x3c4048); r.solid(this.X(-HW), FY, CZ, 0.08, H / 2, HD); // west wall
    // east wall: the door is behind the firing line, nobody walks in front of the guns
    const d0 = DOOR_V - 1.1, d1 = DOOR_V + 1.1;
    k.box(this.X(HW), FY, this.Z((d0 - HD) / 2), 0.15, H, d0 + HD, 0x3c4048); r.solid(this.X(HW), FY, this.Z((d0 - HD) / 2), 0.08, H / 2, (d0 + HD) / 2);
    k.box(this.X(HW), FY, this.Z((d1 + HD) / 2), 0.15, H, HD - d1, 0x3c4048); r.solid(this.X(HW), FY, this.Z((d1 + HD) / 2), 0.08, H / 2, (HD - d1) / 2);
    k.box(this.X(HW), FY + 2.6, this.Z(DOOR_V), 0.15, H - 2.6, 2.2, 0x3c4048); r.solid(this.X(HW), FY + 2.6, this.Z(DOOR_V), 0.08, (H - 2.6) / 2, 1.1);
    // north wall, closed, with the bullet trap in front of it over the whole width
    k.box(CX, FY, this.Z(-HD), W, H, 0.15, 0x3c4048); r.solid(CX, FY, this.Z(-HD), HW, H / 2, 0.08);
    k.box(CX, FY, this.Z(-HD + 0.45), W - 1.4, 3.1, 0.4, 0x1c1e22); r.solid(CX, FY, this.Z(-HD + 0.45), HW - 0.7, 1.55, 0.2);
    k.box(CX, FY + 3.1, this.Z(-HD + 0.45), W - 1.4, 0.08, 0.08, ORANGE, 0, 1.2); // trap glow strip
    for (let i = 0; i < 10; i++) { // carrier rails + posts
      const tx = this.X(-8.4 + i * 1.867);
      k.box(tx, FY, this.Z(-6.3), 0.12, 1.3, 0.12, STEEL);
      k.box(tx, FY + 1.3, this.Z(-6.3), 1.5, 0.06, 0.06, STEEL);
    }
    k.box(CX, FY, this.Z(-6.3), W - 1, 0.12, 0.08, STEEL); // main rail
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x23262c, true);
    for (const lx of LANES) r.panel(lx, FY + H, this.Z(0.5), 1.8, 0.7, 4.6); // lane lights
    r.pendant(this.X(9.5), FY + H, this.Z(1.5), 1.1, STEEL, 4); // counter lamp
    r.pendant(this.X(-9.5), FY + H, this.Z(1.5), 1.1, STEEL, 4); // officer lamp
    r.pendant(CX, FY + H, this.Z(5.2), 1.1, 0x1a1a1c, 4.5); // gallery lamp
    // lane dividers (waist height) + firing benches
    for (let i = 0; i <= 6; i++) {
      const bx = this.X(-9.9 + i * 3.3);
      k.box(bx, FY, this.Z(-1.2), 0.1, 1.15, 9.0, STEEL);
      k.box(bx, FY + 1.15, this.Z(-1.2), 0.16, 0.05, 9.0, ORANGE, 0, 0.5);
    }
    for (const lx of LANES) {
      k.box(lx, FY, FIRE_Z, 2.4, 0.95, 0.7, WOOD_D);
      k.box(lx, FY + 0.95, FIRE_Z, 2.5, 0.05, 0.8, WOOD);
      k.box(lx - 0.9, FY + 1.0, FIRE_Z - 0.15, 0.25, 0.5, 0.25, STEEL); // rifle rest
      k.box(lx + 0.9, FY + 1.0, FIRE_Z - 0.15, 0.25, 0.5, 0.25, STEEL);
      r.solid(lx, FY, FIRE_Z, 1.2, 0.48, 0.35);
    }
    // counter (east) with 4 lockers + ammo cans
    k.box(this.X(10.2), FY, this.Z(1.5), 0.9, 1.05, 5.4, WOOD);
    k.box(this.X(10.2), FY + 1.05, this.Z(1.5), 0.95, 0.05, 5.6, WOOD_D);
    for (let i = 0; i < 4; i++) {
      const lz = this.Z(-0.3 + i * 1.35);
      k.box(this.X(10.4), FY + 1.2, lz, 0.7, 1.6, 1.1, TEAL);
      k.box(this.X(10.05), FY + 1.35, lz, 0.06, 0.3, 0.3, GOLD, 0, 0.7);
      k.box(this.X(9.6), FY, lz, 0.5, 0.45, 0.9, ORANGE, 0, 0.4); // ammo can
    }
    r.solid(this.X(10.2), FY, this.Z(1.5), 0.45, 0.52, 2.7);
    // safety-officer desk (west)
    k.box(this.X(-10.2), FY, this.Z(1.5), 0.9, 1.0, 3.2, WOOD);
    k.box(this.X(-10.2), FY + 1.0, this.Z(1.5), 0.95, 0.05, 3.4, WOOD_D);
    k.box(this.X(-10.4), FY + 1.05, this.Z(0.8), 0.5, 0.4, 0.6, RED, 0, 0.6); // radio
    k.box(this.X(-10.4), FY + 1.05, this.Z(2.2), 0.5, 0.3, 0.7, CREAM); // clipboard
    r.solid(this.X(-10.2), FY, this.Z(1.5), 0.45, 0.5, 1.6);
    // viewing gallery (south): bench + railing + safety poster
    k.box(CX, FY, this.Z(5.4), 12, 0.55, 0.9, WOOD_D);
    for (const gx of [-5.5, -1.8, 1.8, 5.5]) k.box(this.X(gx), FY + 0.55, this.Z(5.4), 1.1, 0.45, 0.8, [RED, TEAL, GOLD, 0x2f8a6b][gx > 0 ? 1 : 0], 0, 0.3);
    k.box(CX, FY, this.Z(4.9), 12, 0.08, 0.08, STEEL);
    k.box(CX, FY + 0.9, this.Z(4.9), 12, 0.08, 0.08, STEEL);
    r.solid(CX, FY, this.Z(5.4), 6, 0.28, 0.45);
    k.box(this.X(-4.2), FY + 1.3, this.Z(HD - 0.12), 3.2, 1.5, 0.04, ORANGE, 0, 1.0); // safety poster glow
    r.look(CX, FY, this.Z(4.2), Math.PI);
    r.seat(this.X(9.3), FY, this.Z(1.5), -Math.PI / 2);
    this.buildPeople(r);
    this.buildTargets(r);
    r.door('swing', this.X(HW), FY, this.Z(DOOR_V), 1, 0, 2.1, 2.55, doorMaterial(), 0x1c3a44);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(9.3), y: FY, z: this.Z(1.5), yaw: -Math.PI / 2 }, { x: this.X(HW), z: this.Z(DOOR_V), nx: 1, nz: 0, dist: 35 });
    // exterior roof shell + neon sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a5058);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, ORANGE, 0, 1.0); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, ORANGE, 0, 1.0); }
    roomShell(r, ex, 0xa8a49a, false, 2);
    ex.flush(r.ext, 'shootingrange-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#1c1008'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff7a1a'; g.shadowBlur = 16; g.fillStyle = '#ffd9a0'; g.fillText('THE BACKSTOP', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(this.X(HW) + 0.16, FY + H + 0.6, CZ); sign.name = 'shootingrange-sign';
    sign.rotation.y = Math.PI / 2; r.ext.add(sign);
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; officer: boolean }[] = [
      { x: this.X(-9.4), z: this.Z(1.5), yaw: Math.PI / 2, officer: true },
      { x: LANES[0], z: FIRE_Z + 0.9, yaw: Math.PI, officer: false },
      { x: LANES[1], z: FIRE_Z + 0.9, yaw: Math.PI, officer: false },
      { x: LANES[3], z: FIRE_Z + 0.9, yaw: Math.PI, officer: false },
      { x: LANES[4], z: FIRE_Z + 0.9, yaw: Math.PI, officer: false },
      { x: LANES[2], z: FIRE_Z + 0.9, yaw: Math.PI, officer: false }, // lane 6 stays empty: the way in is beside it
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const geo = mergeGeo([body, head]);
    const mat = mats.std({ vertexColors: true, roughness: 0.7 });
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    mesh.name = 'shootingrange-people';
    const cols = [0x2a2a30, 0x3a6ab8, 0x8a2a2a, 0x2f8a6b, 0xb85a2a, 0x4a4a52];
    const col = new THREE.Color();
    spots.forEach((s, i) => {
      this.peopleSpot.push({ ...s, phase: i * 1.31 });
      mesh.setColorAt(i, col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh);
    this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, alert: true, act: (i) => (i ? 'pistol' : 'stand'), look: () => ({ bag: null }) });
    this.guns = gear(pistolGeometry(), spots.length - 1, r.group, 'shootingrange-guns');
    const inv = new THREE.Matrix4(), hand = new THREE.Matrix4(), folk = this.folk;
    folk.after = () => {
      this.guns.visible = folk.ready; if (!folk.ready) return;
      inv.copy(r.group.matrixWorld).invert();
      for (let i = 1; i < spots.length; i++) if (folk.hand(i, hand)) this.guns.setMatrixAt(i - 1, hand.premultiply(inv));
      this.guns.instanceMatrix.needsUpdate = true;
    };
  }

  private buildTargets(r: Room) {
    const geo = new THREE.BoxGeometry(0.9, 1.15, 0.06);
    const mat = mats.std({ color: 0xffffff, roughness: 0.8 });
    const mesh = new THREE.InstancedMesh(geo, mat, 10);
    mesh.name = 'shootingrange-targets';
    const col = new THREE.Color();
    for (let i = 0; i < 10; i++) mesh.setColorAt(i, col.setHex(i % 2 ? 0xe8e2d0 : 0xf4f0e4));
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    this.targets = mesh;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.people.visible = open;
    this.targets.visible = open;
    if (!open) return;
    void dt;
    this.peopleSpot.forEach((s, i) => {
      this.dummy.position.set(s.x, FY, s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.7 + s.phase) * (s.officer ? 0.35 : 0.02), 0);
      if (!s.officer) { // each at their own pace: four shots, then one round of only aiming
        const round = t / (1.7 + i * 0.23) + s.phase; this.folk?.beat(i, Math.floor(round) % 5 === 4 ? 0.6 : round % 1);
      }
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    });
    this.people.instanceMatrix.needsUpdate = true;
    const inSession = this.phase !== 'idle';
    for (let i = 0; i < 10; i++) {
      const phase = (t * 0.16 + i * 0.37) % 1; // pop up / retract cycle
      const retracted = !inSession && phase > 0.72;
      const sway = !inSession && i % 3 === 0 && !retracted ? Math.sin(t * 0.9 + i * 2.1) * 0.35 : 0;
      this.dummy.position.set(this.X(-8.4 + i * 1.867 + sway), FY + 1.5 - (retracted ? 0.85 : 0), TARGET_Z);
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.targets.setMatrixAt(i, this.dummy.matrix);
      const want = inSession ? (this.targetState[i] === 'hit' ? 0x39d854 : this.targetState[i] === 'miss' ? 0xe23a3a : i === this.shots ? GOLD : 0x8a8578) : (i % 2 ? 0xe8e2d0 : 0xf4f0e4);
      if (this.targets.instanceColor) { this.targets.setColorAt(i, this.tmpColor.setHex(want)); this.targets.instanceColor.needsUpdate = true; }
    }
    this.targets.instanceMatrix.needsUpdate = true;
  }

  private newTarget() {
    this.target = Math.random() * 2 - 1;
    this.aim = 0; this.power = 0; this.phase = 'aim';
  }

  private startSession() {
    if (this.game.player.cash < 10) { this.toast('NEED 10 DOLLARS', 'A lane rental is 10 dollars'); return; }
    this.pay(-10, 'lane rental');
    this.hits = 0; this.misses = 0; this.shots = 0;
    this.targetState = Array(10).fill('pending');
    this.timeLeft = 180;
    this.newTarget();
    this.pTitle.textContent = 'THE BACKSTOP — LANE RENTAL';
    this.panel.style.display = 'block';
    this.toast('LANE YOURS', 'A/D aim - hold E to charge - release to fire - 6 of 10 hits pays');
  }

  private fire() {
    const goodAim = Math.abs(this.aim - this.target) < 0.18;
    const goodPower = this.power > 0.55 && this.power < 0.92;
    this.shots++;
    if (this.shots <= 10) this.targetState[this.shots - 1] = goodAim && goodPower ? 'hit' : 'miss';
    if (goodAim && goodPower) {
      this.hits++;
      this.game.bus.emit('shot', { from: new THREE.Vector3(CX, FY + 1.4, FIRE_Z), to: new THREE.Vector3(this.X(this.target * 8.4), FY + 1.5, TARGET_Z), weapon: 'pistol', byPlayer: true, hit: true });
      this.toast('HIT!', `${this.hits} hits - ${this.misses} misses - ${10 - this.shots} targets left`);
    } else {
      this.misses++;
      this.game.bus.emit('shot', { from: new THREE.Vector3(CX, FY + 1.4, FIRE_Z), to: new THREE.Vector3(this.X(this.aim * 9), FY + 1.5, this.Z(-HD + 0.45)), weapon: 'pistol', byPlayer: true, hit: false });
      this.toast('INTO THE TRAP', goodAim ? 'Power out of the green zone (55-92%)' : 'Aim off the target');
    }
    if (this.misses >= 3) { this.endSession(false, '3 misses into the trap'); return; }
    if (this.shots >= 10) { this.endSession(this.hits >= 6, this.hits >= 6 ? 'range clean' : 'under 6 hits'); return; }
    this.newTarget();
  }

  private endSession(win: boolean, why: string) {
    this.phase = 'idle'; this.panel.style.display = 'none'; this.sessions++;
    if (win) {
      const pay = Math.round((50 + (this.hits - 6) * 14) * (this.game.time < this.doubleUntil ? 2 : 1));
      this.pay(pay, 'shooting range');
      this.toast('RANGE CLEAN', `${this.hits}/10 hits - ${pay} dollars${this.game.time < this.doubleUntil ? ' (double-score)' : ''}`);
    } else this.toast('SESSION OVER', `${why} - no pay this time`);
  }

  private updateSession(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endSession(this.hits >= 6, 'time up'); return; }
    if (this.phase === 'aim') {
      if (this.game.input.down('KeyA')) this.aim = Math.max(-1, this.aim - dt * 1.6);
      if (this.game.input.down('KeyD')) this.aim = Math.min(1, this.aim + dt * 1.6);
      this.pBody.textContent = `Aim ${Math.round(this.aim * 50 + 50)} - target ${Math.round(this.target * 50 + 50)} - hold E to charge - hits ${this.hits}/6 - misses ${this.misses}/3 - ${Math.ceil(this.timeLeft)}s`;
      this.pFill.style.width = `${Math.max(0, this.timeLeft / 180) * 100}%`;
      this.pFill.style.background = 'linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
      if (this.game.input.pressed('KeyE')) { this.phase = 'charge'; this.power = 0; }
    } else {
      this.power += dt * 1.4; if (this.power > 1) this.power = 1;
      this.pBody.textContent = `Power ${Math.round(this.power * 100)}% - release E in the green (55-92%) - hits ${this.hits}/6 - misses ${this.misses}/3`;
      this.pFill.style.width = `${this.power * 100}%`;
      this.pFill.style.background = this.power > 0.55 && this.power < 0.92 ? '#39d854' : 'linear-gradient(90deg,#1f7a8a,#ffd23f,#c0283a)';
      if (this.wasE && !this.game.input.down('KeyE')) { this.fire(); this.wasE = false; return; }
      if (this.power >= 1) this.fire();
    }
    this.wasE = this.game.input.down('KeyE');
  }

  private briefing() {
    if (this.game.player.cash < 5) { this.toast('NEED 5 DOLLARS', 'The safety briefing is 5 dollars'); return; }
    this.pay(-5, 'safety briefing');
    this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
    this.doubleUntil = this.game.time + 300;
    this.toast('BRIEFING DONE', '+10 HP - double-score for 5 minutes');
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff7a1a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    if (this.phase !== 'idle') {
      if (this.game.player.vehicle || Math.hypot(p.x - CX, p.z - FIRE_Z) > 12 || !this.open()) { this.endSession(false, 'walked away'); this.hint.style.opacity = '0'; return; }
      this.updateSession(dt); this.hint.style.opacity = '0'; return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE BACKSTOP — CLOSED (09:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.8;
    const nearGallery = this.dist(this.galleryPos.x, this.galleryPos.z) < 2.8;
    this.hint.textContent = nearCounter ? 'E — Rent a lane · 10 dollars · 3 minutes' : nearGallery ? 'E — Safety briefing · 5 dollars · +10 HP, double-score 5 min' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearCounter) this.startSession();
    else if (nearGallery) this.briefing();
  }
}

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
