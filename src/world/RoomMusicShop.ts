/**
 * S89 — The Music & Instrument Shop: a 20 x 12 m walk-in shop at
 * (102, -520), north door at (102, -528) facing -z. Room /
 * INTERIORS pattern (id 'musicshop'), so InteriorLife opens the door and
 * portal-culls it. Inside: 20 instruments in 4 kinds on one InstancedMesh,
 * a listening corner with 2 headphones, a repair bench, a demo stage and a
 * used-instrument shelf; 1 owner, 1 repair tech and 4 customers.
 * DO: E at an instrument for a 5-dollar 20 s try (A/D move the note cursor,
 * E strikes, 6 correct notes pays 10-30 dollars); E at the repair bench for
 * a 5 min shift (fix 6 instruments in order, A/D pick the part, hold E 2 s,
 * wrong part resets that instrument, 150-300 dollars); E at the counter to
 * rent an instrument for 15 dollars for 2 in-game hours (persisted).
 * Open 10:00-22:00, neon sign and stage glow at night. debug() for the test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = 102, CZ = -520;
const W = 20, D = 12, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x7a5230, WOOD_D = 0x4a3018, CREAM = 0xe8e0cc, DARK = 0x2a2430;
const NEON = 0xff5ad8, TEAL = 0x27d8c8, GOLD = 0xd8a838, RED = 0xe83a4a;
const KINDS = ['guitar', 'keyboard', 'drums', 'brass'] as const;
const KIND_COLS = [0xc8452a, 0x2a6ab8, 0xd8a838, 0xd8c87a];
const NOTES = ['C', 'D', 'E', 'F', 'G', 'A'];
const PARTS = ['strings', 'pickups', 'valve', 'tuning', 'membrane', 'bell'];

type Mode = 'none' | 'try' | 'repair';

interface Spot { x: number; z: number; yaw: number; phase: number }

export class RoomMusicShop implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private vcMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private peopleVisible = false;
  private pYaw: number[] = [];
  private pRoll: number[] = [];
  private lastSignGlow = -1;
  private lastHintText = '\0';
  private lastHintOp = '';
  private lastFill = '';
  private pSpot: Spot[] = [];
  private instrMesh!: THREE.InstancedMesh;
  private instr: { x: number; z: number; yaw: number; kind: number }[] = [];
  private benchPos = { x: CX - 7.4, z: CZ + 3.6 };
  private counterPos = { x: CX + 6.8, z: CZ + 4.2 };
  private mode: Mode = 'none';
  private modeT = 0;
  private seq: number[] = [];
  private tryKind = 0;
  private seqIdx = 0;
  private cursor = 0;
  private meter = 0;
  private streak = 0;
  private bonusRun = false;
  private repairStep = 0;
  private repairTarget = 0;
  private repairSel = 0;
  private hold = 0;
  private rentedKind = '';
  private rentedUntil = -1;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).musicshop = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffb8ec;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(20,8,24,.95);border:1px solid #ff5ad8;border-radius:10px;padding:12px 16px;color:#ffe9f8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,90,216,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ae0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #ff8ae0;border-radius:8px;overflow:hidden;background:rgba(255,255,255,.08)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#27d8c8,#ff5ad8);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try { const s = JSON.parse(localStorage.getItem('havocbay-music-rental') ?? '{}'); if (typeof s.kind === 'string') { this.rentedKind = s.kind; this.rentedUntil = typeof s.until === 'number' ? s.until : -1; } } catch { /* no saved rental */ }
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      instruments: this.instrMesh ? this.instrMesh.count : 20, shift: this.mode === 'repair',
      mode: this.mode, meter: this.meter, streak: this.streak, bonusRun: this.bonusRun, rented: this.rentedKind !== '' && this.rentedActive(),
      rentedKind: this.rentedKind, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private setHint(text: string, op?: string) {
    if (text !== this.lastHintText) { this.lastHintText = text; this.hint.textContent = text; }
    const o = op ?? (text ? '1' : '0');
    if (o !== this.lastHintOp) { this.lastHintOp = o; this.hint.style.opacity = o; }
  }
  private setFill(s: string) { if (s !== this.lastFill) { this.lastFill = s; this.pFill.style.width = s; } }
  private rentedActive() { if (!this.rentedKind) return false; const rem = (this.rentedUntil - this.game.gfx.timeOfDay + 24) % 24; return rem > 0 && rem <= 2.001; }
  private nearestInstr(): number { let best = -1, bd = 2.6; for (let i = 0; i < this.instr.length; i++) { const d = this.dist(this.instr[i].x, this.instr[i].z); if (d < bd) { bd = d; best = i; } } return best; }

  private build() {
    // One shared vertex-colour material for every standing / instanced part
    // (instruments, people, door leaf); the DressKit flushes and the sign
    // texture are the only other materials in this file.
    this.vcMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.1 });
    const root = new THREE.Group(); root.name = 'musicshop-root'; this.game.gfx.scene.add(root);
    const r = new Room('MusicShop', this.game.world, root, 0xffc8ec);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.91), FY, this.Z(-HD + 0.46 + j * 0.92), 0.91, 0.02, 0.92, (i + j) % 2 ? 0x33263a : 0x3f3046, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 1.2, 0.02, D - 1, GOLD, 0, 0, 4);
    // walls: south + sides solid; north with door gap and lintel
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-5.15), FY, this.Z(-HD), 7.7, H, 0.15, CREAM);
    k.box(this.X(5.15), FY, this.Z(-HD), 7.7, H, 0.15, CREAM);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.6, H - 2.7, 0.15, CREAM);
    r.solid(this.X(-5.15), FY, this.Z(-HD), 3.85, H / 2, 0.08);
    r.solid(this.X(5.15), FY, this.Z(-HD), 3.85, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.3, (H - 2.7) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x2a2230, true);
    for (const u of [-6, 0, 6]) for (const v of [-3.4, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    // demo stage (north-east) with glowing backdrop
    k.box(this.X(7.2), FY, this.Z(-3.6), 4.6, 0.32, 3.6, WOOD_D);
    k.box(this.X(7.2), FY + 0.32, this.Z(-4.85), 4.6, 2.4, 0.1, DARK);
    k.box(this.X(7.2), FY + 0.45, this.Z(-4.82), 4.2, 1.8, 0.06, NEON, 0, 1.4); // glowing backdrop, in the one kit batch
    for (const s of [-1, 1]) k.box(this.X(7.2 + s * 1.6), FY + 0.32, this.Z(-3.6), 0.08, 2.2, 0.08, 0x111111);
    k.prism(this.X(7.2), FY + 0.32, this.Z(-3.6), 0.05, 1.6, 0x111111, 6);
    r.solid(this.X(7.2), FY, this.Z(-3.6), 2.3, 0.16, 1.8);
    r.pendant(this.X(7.2), FY + H, this.Z(-3.6), 0.6, NEON, 4.2);
    r.look(this.X(7.2), FY, this.Z(-1.6), Math.PI);
    // listening corner: two headphone stands + stools
    for (const u of [-3.4, -1.6]) {
      k.box(this.X(u), FY, this.Z(-4.4), 0.5, 1.1, 0.5, WOOD);
      k.box(this.X(u), FY + 1.1, this.Z(-4.4), 0.7, 0.06, 0.7, TEAL, 0, 0.8);
      k.prism(this.X(u), FY + 1.16, this.Z(-4.4), 0.16, 0.08, 0x111111, 10);
      k.box(this.X(u), FY, this.Z(-3.3), 0.5, 0.45, 0.5, RED);
    }
    r.solid(this.X(-2.5), FY, this.Z(-4.4), 1.3, 0.55, 0.3);
    r.seat(this.X(-2.5), FY, this.Z(-3.3), Math.PI);
    // repair bench (south-west) with tool wall + spare parts
    const b = this.benchPos;
    k.box(b.x, FY, b.z, 4.2, 1.0, 1.0, WOOD);
    k.box(b.x, FY + 1.0, b.z, 4.4, 0.06, 1.2, WOOD_D);
    for (let i = 0; i < 6; i++) k.box(b.x - 1.7 + i * 0.68, FY + 1.1, b.z, 0.4, 0.14, 0.3, [0xd8d8d8, RED, GOLD, TEAL, 0x2a6ab8, 0x6b4a8a][i], 0, 0.3);
    for (let i = 0; i < 5; i++) k.box(b.x - 1.6 + i * 0.8, FY + 1.8, this.Z(5.55), 0.5, 0.5, 0.04, [TEAL, GOLD, RED, 0x2a6ab8, 0x6b4a8a][i], 0, 0.6);
    r.solid(b.x, FY, b.z, 2.1, 0.5, 0.5);
    r.look(b.x, FY, b.z - 1.4, 0);
    // counter (south-east) with till + rental board
    const c = this.counterPos;
    k.box(c.x, FY, c.z, 4.4, 1.05, 0.9, WOOD);
    k.box(c.x, FY + 1.05, c.z, 4.6, 0.06, 1.1, WOOD_D);
    k.box(c.x - 1.2, FY + 1.11, c.z - 0.1, 0.7, 0.4, 0.5, DARK, 0, 0.4);
    k.box(c.x + 1.3, FY + 1.11, c.z, 0.8, 0.02, 0.5, GOLD, 0, 0.5);
    r.solid(c.x, FY, c.z, 2.2, 0.52, 0.45);
    r.look(c.x, FY, c.z - 1.5, 0);
    // used-instrument shelf along the south wall
    for (let i = 0; i < 6; i++) {
      k.box(this.X(-4.4 + i * 1.15), FY + 0.5, this.Z(5.55), 0.9, 0.04, 0.7, WOOD);
      k.prism(this.X(-4.4 + i * 1.15), FY + 0.54, this.Z(5.55), 0.14, 0.55, KIND_COLS[i % 4], 8);
    }
    this.buildInstruments(r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.7, this.vcMat, NEON);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: c.x, y: FY, z: c.z - 1.4, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xff8ae0, 0, 1.2); // exterior glow panel, in the shell batch
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x33223a);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, NEON, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, NEON, 0, 1.2); }
    roomShell(r, ex, 0xf0e4c8, true, 1);
    ex.flush(r.ext, 'musicshop-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#16081c'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff5ad8'; g.shadowBlur = 16; g.fillStyle = '#ffd6f4'; g.fillText('STRUM & STRING', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'musicshop-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildInstruments(r: Room) {
    const body = new THREE.BoxGeometry(0.72, 0.52, 0.12);
    const neck = new THREE.BoxGeometry(0.12, 0.95, 0.08); neck.translate(0, 0.7, 0);
    const head = new THREE.BoxGeometry(0.2, 0.26, 0.08); head.translate(0, 1.28, 0);
    const geo = mergeGeo([body, neck, head]);
    const mat = this.vcMat;
    const slots: { u: number; v: number; yaw: number }[] = [];
    for (let i = 0; i < 6; i++) slots.push({ u: -9.3, v: -4.2 + i * 1.68, yaw: Math.PI / 2 });
    for (let i = 0; i < 6; i++) slots.push({ u: 9.3, v: -4.2 + i * 1.68, yaw: -Math.PI / 2 });
    for (let i = 0; i < 8; i++) slots.push({ u: -7.6 + i * 2.17, v: 5.2, yaw: Math.PI });
    const mesh = new THREE.InstancedMesh(geo, mat, slots.length);
    slots.forEach((s, i) => {
      const x = this.X(s.u), z = this.Z(s.v);
      this.instr.push({ x, z, yaw: s.yaw, kind: i % 4 });
      this.dummy.position.set(x, FY + 0.95, z);
      this.dummy.rotation.set(0, s.yaw, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      mesh.setColorAt(i, this.col.setHex(KIND_COLS[i % 4]));
      k_rack(r, x, z, s.yaw);
    });
    mesh.name = 'musicshop-instruments'; mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh); this.instrMesh = mesh;
    r.solid(this.X(-9.3), FY, CZ, 0.25, 1.0, 5.2);
    r.solid(this.X(9.3), FY, CZ, 0.25, 1.0, 5.2);
    r.look(this.X(-8.5), FY, CZ, Math.PI / 2);
    r.look(this.X(8.5), FY, CZ, -Math.PI / 2);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number][] = [
      [6.8, 3.0, 0], [-7.4, 2.4, 0], [-8.4, -2.0, 1.57], [8.4, 2.4, -1.57],
      [-2.5, -3.3, 3.14], [3.0, -1.0, 0.6], [7.2, -1.8, 3.14],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]), this.vcMat, spots.length);
    mesh.name = 'musicshop-people'; mesh.visible = false;
    const cols = [0x2a6a72, 0x6b4a8a, 0xd8a838, 0x3a6ab8, 0x2f8a6b, 0xb85a2a, 0xe83a4a];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3 });
      this.pYaw.push(s[2]); this.pRoll.push(0);
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
      this.dummy.position.set(this.X(s[0]), FY, this.Z(s[1]));
      this.dummy.rotation.set(0, s[2], 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
    });
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh); this.people = mesh;
  }

  private tickRoom(t: number, dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (camD2 > 300 * 300) return; // far: no work, hide nothing
    void dt;
    if (!this.open()) {
      if (camD2 > 60 * 60 && this.peopleVisible) { this.peopleVisible = false; this.people.visible = false; }
      return;
    }
    if (!this.peopleVisible) { this.peopleVisible = true; this.people.visible = true; }
    let changed = false;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const yaw = s.yaw + Math.sin(t * 1.4 + s.phase) * 0.18, roll = Math.sin(t * 2.2 + s.phase) * 0.04;
      if (Math.abs(yaw - this.pYaw[i]) < 0.0015 && Math.abs(roll - this.pRoll[i]) < 0.0015) continue;
      this.pYaw[i] = yaw; this.pRoll[i] = roll;
      this.dummy.position.set(s.x, FY, s.z);
      this.dummy.rotation.set(0, yaw, roll); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
      changed = true;
    }
    if (changed) this.people.instanceMatrix.needsUpdate = true;
  }

  private show(title: string, body: string, bar: boolean) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBar.style.display = bar ? '' : 'none';
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; }

  private startTry(idx: number, bonus = false) {
    if (!bonus) {
      if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'TRY AN INSTRUMENT', small: 'A 20 s try is 5 dollars' }); return; }
      this.pay(-5, 'instrument try');
    }
    this.mode = 'try'; this.modeT = 20; this.cursor = 0; this.seqIdx = 0; this.meter = 0; this.streak = 0; this.bonusRun = bonus; this.tryKind = this.instr[idx].kind;
    this.seq = Array.from({ length: 6 }, () => Math.floor(Math.random() * NOTES.length));
    this.show(`TRY: ${KINDS[this.instr[idx].kind].toUpperCase()}${bonus ? ' — BONUS' : ''}`, `${bonus ? 'Bonus try - double pay! ' : ''}Play: ${this.seq.map((n) => NOTES[n]).join(' - ')}. A/D move, E strike.`, true);
    this.setFill('0%');
  }
  private startRepair() {
    this.mode = 'repair'; this.modeT = 300; this.repairStep = 0; this.repairSel = 0; this.hold = 0;
    this.repairTarget = Math.floor(Math.random() * PARTS.length);
    this.show('REPAIR SHIFT', this.repairBody(), true);
  }
  private repairBody() {
    return `Fix ${this.repairStep + 1}/6 — replace the ${PARTS[this.repairTarget]}. Selected: ${PARTS[this.repairSel]}. A/D pick, hold E 2 s.`;
  }
  private rent() {
    if (this.rentedActive()) { this.game.bus.emit('toast', { big: 'RENTAL', small: `You already have a ${this.rentedKind} out until ${this.rentedUntil.toFixed(0)}:00` }); return; }
    if (this.game.player.cash < 15) { this.game.bus.emit('toast', { big: 'RENTAL', small: 'Renting an instrument is 15 dollars' }); return; }
    const kind = KINDS[Math.floor(Math.random() * KINDS.length)];
    this.rentedKind = kind; this.rentedUntil = (this.game.gfx.timeOfDay + 2) % 24;
    try { localStorage.setItem('havocbay-music-rental', JSON.stringify({ kind, until: this.rentedUntil })); } catch { /* storage full or blocked */ }
    this.pay(-15, 'instrument rental');
    this.game.bus.emit('toast', { big: 'INSTRUMENT RENTED', small: `A ${kind} for 2 hours - see debug() rented=${kind}` });
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    if (this.mode === 'try') {
      this.modeT -= dt;
      if (inp.pressed('KeyA')) this.cursor = (this.cursor + NOTES.length - 1) % NOTES.length;
      else if (inp.pressed('KeyD')) this.cursor = (this.cursor + 1) % NOTES.length;
      else if (inp.pressed('KeyE')) {
        if (this.cursor === this.seq[this.seqIdx]) {
          this.seqIdx++; this.streak++; this.meter = this.streak;
          if (this.seqIdx >= 6) {
            const base = 10 + Math.floor(Math.random() * 21);
            const amt = this.bonusRun ? base * 2 : base;
            this.pay(amt, this.bonusRun ? 'bonus instrument try' : 'instrument try');
            const perfect = this.streak >= 6;
            this.game.bus.emit('toast', { big: this.bonusRun ? 'BONUS CLEAN RUN!' : perfect ? 'FULL METER!' : 'CLEAN RUN!', small: `All 6 notes - ${amt} dollars${perfect && !this.bonusRun ? ' - bonus try unlocked!' : ''}` });
            if (perfect && !this.bonusRun) { const idx = this.nearestInstr(); if (idx >= 0) { this.startTry(idx, true); return; } }
            this.endMode(); return;
          }
          this.show(`TRY: ${KINDS[this.tryKind].toUpperCase()}${this.bonusRun ? ' — BONUS' : ''}`, `Next: ${NOTES[this.seq[this.seqIdx]]} — cursor on ${NOTES[this.cursor]}. Meter ${this.meter}/6 in a row. ${Math.ceil(this.modeT)} s left.`, true);
        } else {
          this.streak = 0; this.meter = 0;
          this.pBody.textContent = `Wrong note - meter fell to 0. Play ${NOTES[this.seq[this.seqIdx]]}, cursor is on ${NOTES[this.cursor]}.`;
        }
      }
      this.setFill(`${(this.meter / 6 * 100).toFixed(1)}%`);
      if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'TIME UP', small: `${this.seqIdx}/6 notes - no pay` }); this.endMode(); }
      return;
    }
    if (this.mode === 'repair') {
      this.modeT -= dt;
      if (inp.pressed('KeyA')) this.repairSel = (this.repairSel + PARTS.length - 1) % PARTS.length;
      else if (inp.pressed('KeyD')) this.repairSel = (this.repairSel + 1) % PARTS.length;
      if (inp.down('KeyE')) {
        this.hold += dt;
        if (this.hold >= 2) {
          if (this.repairSel === this.repairTarget) {
            this.repairStep++; this.hold = 0;
            if (this.repairStep >= 6) {
              const amt = 150 + Math.floor(Math.random() * 151);
              this.pay(amt, 'repair shift');
              this.game.bus.emit('toast', { big: 'SHOP TUNED', small: `6 instruments repaired - ${amt} dollars` });
              this.endMode(); return;
            }
            this.repairTarget = Math.floor(Math.random() * PARTS.length); this.repairSel = 0;
            this.show('REPAIR SHIFT', this.repairBody(), true);
          } else {
            this.hold = 0;
            this.game.bus.emit('toast', { big: 'WRONG PART', small: `That was not the ${PARTS[this.repairTarget]} - hold reset` });
          }
        }
      } else this.hold = Math.max(0, this.hold - dt * 2);
      this.setFill(`${(this.hold / 2 * 100).toFixed(1)}%`);
      if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.repairStep}/6 fixed - no pay` }); this.endMode(); }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > 300 * 300) return; // far: no work, hide nothing
    this.visible = this.room.group.visible;
    const p = this.game.player.position;
    const pD2 = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);
    if (pD2 < 150 * 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff5ad8' });
    const glow = Math.round((1.2 + this.game.gfx.night * 0.5) * 20) / 20;
    if (glow !== this.lastSignGlow) { this.lastSignGlow = glow; this.signMat.emissiveIntensity = glow; }
    if (this.mode !== 'none') {
      if (this.game.player.vehicle || pD2 > 600 * 600 || !this.open()) { this.endMode(); this.game.bus.emit('toast', { big: 'SESSION ENDED', small: 'You left the shop' }); }
      else this.updateMode(dt);
      return;
    }
    if (this.game.player.vehicle || pD2 > 600 * 600) { this.setHint(''); return; }
    if (!this.open()) {
      this.setHint('STRUM & STRING — CLOSED (10:00-22:00)', pD2 < 60 * 60 ? '1' : '0');
      return;
    }
    const nearInstr = this.nearestInstr();
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z) < 2.6;
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.6;
    this.setHint(nearInstr >= 0 ? `E — Try the ${KINDS[this.instr[nearInstr].kind]} · 5 dollars · 20 s`
      : nearBench ? 'E — Repair shift (6 instruments, 150-300 dollars)'
      : nearCounter ? (this.rentedActive() ? `RENTED: ${this.rentedKind} until ${this.rentedUntil.toFixed(0)}:00` : 'E — Rent an instrument · 15 dollars · 2 hours') : '');
    if (!this.game.input.pressed('KeyE')) return;
    if (nearInstr >= 0) this.startTry(nearInstr);
    else if (nearBench) this.startRepair();
    else if (nearCounter) this.rent();
  }
}

function k_rack(r: Room, x: number, z: number, yaw: number) {
  const k = r.kit;
  k.boxC(x, FY + 0.05, z, 0.5, 0.1, 0.5, WOOD_D, yaw);
  k.boxC(x, FY + 0.55, z, 0.08, 1.0, 0.08, WOOD_D, yaw);
  k.boxC(x, FY + 1.02, z, 0.5, 0.08, 0.5, WOOD_D, yaw);
  void k;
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
