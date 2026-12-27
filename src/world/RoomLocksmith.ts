/**
 * S366 - The Keystone Locksmith: an 18 x 12 m walk-in locksmith at (205, -559),
 * south door at (205, -553) facing +z. Built on the Room / INTERIORS pattern (id 'locksmith'),
 * so InteriorLife opens the door and portal-culls the room. Inside: a key-cutting bench with
 * 6 brass blank racks, a lock-picking bench, a safe display wall, a car-key desk and a parts
 * shelf. DO: E at the key bench for a 5 dollar key cut (timing bar, 4 hits in the green zone,
 * 3 misses ruins the blank); E at the picking bench for a 5-minute job - pick 6 locks in order
 * (A/D pick the pin, hold E 2 s, wrong pin resets, 150-300 dollars); E at the stranded-ped
 * blip near the shop to open their locked car for 40-90 dollars. Open 08:00-22:00.
 * Procedural only - no downloads needed, the instanced brass/lock kit is the fallback itself.
 * Written with a north door; turnRoom() turns it round, so player positions go through turned().
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { turnRoom, turned } from './RoomTurn';
import { canvasTex } from './Materials';

const CX = 205, CZ = -559;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x6b4526, WOOD_D = 0x402a16, CREAM = 0xe8e0d0, CREAM2 = 0xf2ead8, TEAL = 0x2a6a72,
  GOLD = 0xd8a838, BRASS = 0xc9a24a, STEEL = 0x8a939c, DARK = 0x2a2c2e, GLASS_C = 0x9ab8c4,
  RED = 0x8e2323, GREEN = 0x2f6b4a, BLUE = 0x3a6ab8, PURPLE = 0x6b4a8a;
const KEY_X = -5.5, KEY_Z = 4.2, PICK_X = 5.5, PICK_Z = 4.2, DESK_Z = -3.2;
const STR_X = CX + 17, STR_Z = CZ + 4;

export class RoomLocksmith implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people!: THREE.InstancedMesh;
  private folk!: Crowd; // real people, see docs/COOKBOOK.md R25
  private pSpot: { x: number; z: number; yaw: number; phase: number; c: number }[] = [];
  private locks!: THREE.InstancedMesh;
  private blanks!: THREE.InstancedMesh;
  private cut: { hits: number; misses: number; pos: number; dir: number; t: number } | null = null;
  private job: { idx: number; pin: number; hold: number; needed: number } | null = null;
  private jobLeft = 0;
  private keysCut = 0;
  private picked = 0;
  private carOpens = 0;
  private strandedCd = 0;
  private strandedDone = false;
  private visible = false;
  private dimmed = false;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).locksmith = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:520px;background:rgba(12,14,20,.95);border:1px solid #c9a24a;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(201,162,74,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4';
    this.pOpts = document.createElement('div');
    this.pOpts.style.cssText = 'font-size:16px;text-align:left;margin-top:8px;line-height:1.7;color:#ffe9b8;white-space:pre-wrap';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    turnRoom(this.room, CX, CZ);
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      customers: Math.max(0, this.pSpot.length - 2), picked: this.picked, keysCut: this.keysCut,
      carOpens: this.carOpens, job: this.job !== null, cut: this.cut !== null,
      stranded: !this.strandedDone, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 22; }
  private dist(x: number, z: number) { const p = turned(this.game.player.position, CX, CZ); return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const root = new THREE.Group(); root.name = 'locksmith-root'; this.game.gfx.scene.add(root);
    const r = new Room('Locksmith', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 9; i++) for (let j = 0; j < 6; j++)
      k.box(this.X(-8.5 + i * 2), FY, this.Z(-5 + j * 2), 2, 0.02, 2, (i + j) % 2 ? CREAM : 0x9a958c, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM2);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM2); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    const nw = (cx: number, w: number, y0: number, h: number) => { k.box(cx, y0, this.Z(-HD), w, h, 0.15, CREAM2); r.solid(cx, y0, this.Z(-HD), w / 2, h / 2, 0.08); };
    for (const s of [-1, 1]) {
      nw(this.X(s * 7.3), 3.4, FY, H); nw(this.X(s * 2.3), 1.6, FY, H);
      nw(this.X(s * 4.8), 2.2, FY, 1.1); nw(this.X(s * 4.8), 2.2, FY + 2.5, H - 2.5);
      r.solid(this.X(s * 4.8), FY + 1.1, this.Z(-HD), 1.1, 0.7, 0.05);
      pane(r.ext, this.X(s * 4.8), FY + 1.1, this.Z(-HD) - 0.09, 2.2, 1.4, 0.03, 'locksmith-glass');
      r.window(this.X(s * 4.8), FY + 1.8, this.Z(-HD), 0, -1, 1.1);
      r.impostor(glowPanel(this.X(s * 4.8), FY + 1.1, this.Z(-HD - 0.25), 2.2, 1.4, 0.02, 0xffd9a0, 'locksmith-impostor'));
    }
    nw(CX, 2.8, FY + 2.7, H - 2.7);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-6.5, -3.2, 0, 3.2, 6.5]) for (const v of [-3.6, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(this.X(KEY_X), FY + H, this.Z(KEY_Z), 0.7, DARK, 4.5);
    r.pendant(this.X(PICK_X), FY + H, this.Z(PICK_Z), 0.7, DARK, 4.5);
    r.pendant(this.X(0), FY + H, this.Z(0), 0.7, DARK, 4.5);
    // key-cutting bench (south-west): vise, cutter head, blank rack rail
    k.box(this.X(KEY_X), FY, this.Z(KEY_Z), 4.2, 1.0, 1.1, WOOD, 0, 0, 4);
    k.box(this.X(KEY_X), FY + 1.0, this.Z(KEY_Z), 4.4, 0.05, 1.2, 0xb8b0a0, 0, 0.3);
    k.box(this.X(KEY_X - 1.2), FY + 1.05, this.Z(KEY_Z), 0.5, 0.35, 0.4, STEEL, 0, 0.4);
    k.box(this.X(KEY_X + 1.2), FY + 1.05, this.Z(KEY_Z), 0.4, 0.3, 0.4, BRASS, 0, 0.5);
    k.box(this.X(KEY_X), FY + 1.6, this.Z(KEY_Z - 0.45), 4.2, 0.08, 0.08, BRASS, 0, 0.4);
    r.solid(this.X(KEY_X), FY, this.Z(KEY_Z), 2.1, 0.5, 0.55);
    r.look(this.X(KEY_X), FY, this.Z(2.6), Math.PI);
    this.buildBlanks(r);
    // lock-picking bench (south-east): pin tray + 6 instanced padlocks
    k.box(this.X(PICK_X), FY, this.Z(PICK_Z), 4.2, 1.0, 1.1, WOOD, 0, 0, 4);
    k.box(this.X(PICK_X), FY + 1.0, this.Z(PICK_Z), 4.4, 0.05, 1.2, 0xb8b0a0, 0, 0.3);
    k.box(this.X(PICK_X - 1.5), FY + 1.05, this.Z(PICK_Z), 0.9, 0.12, 0.6, TEAL, 0, 0.4);
    r.solid(this.X(PICK_X), FY, this.Z(PICK_Z), 2.1, 0.5, 0.55);
    r.look(this.X(PICK_X), FY, this.Z(2.6), Math.PI);
    this.buildLocks(r);
    // safe display wall (east)
    for (let i = 0; i < 3; i++) {
      const sy = FY + 0.7 + i * 0.95;
      k.box(this.X(HW - 0.45), sy, this.Z(-2.6 + i * 2.6), 0.9, 0.8, 1.5, i === 1 ? STEEL : DARK, 0, 0, 4);
      k.box(this.X(HW - 0.85), sy, this.Z(-2.6 + i * 2.6), 0.08, 0.5, 1.1, BRASS, 0, 0.5);
      k.lump(this.X(HW - 0.92), sy, this.Z(-2.6 + i * 2.6), 0.12, 0.12, 0.12, GOLD, 0, 1.2);
    }
    k.box(this.X(HW - 0.1), FY, this.Z(-1), 0.2, 2.4, 8, WOOD, 0, 0, 4);
    r.solid(this.X(HW - 0.45), FY, this.Z(-1), 0.45, 1.2, 4);
    r.look(this.X(7.6), FY, this.Z(-1), Math.PI / 2);
    // car-key desk (north, clerk side)
    k.box(this.X(0), FY, this.Z(DESK_Z), 5.4, 1.02, 1.3, WOOD, 0, 0, 4);
    k.box(this.X(0), FY + 1.02, this.Z(DESK_Z), 5.6, 0.05, 1.4, 0xd8cfae, 0, 0.3);
    k.box(this.X(-1.6), FY + 1.07, this.Z(DESK_Z), 0.7, 0.25, 0.5, TEAL, 0, 0.4);
    k.box(this.X(1.6), FY + 1.07, this.Z(DESK_Z), 0.7, 0.25, 0.5, BRASS, 0, 0.4);
    r.solid(this.X(0), FY, this.Z(DESK_Z), 2.7, 0.51, 0.65);
    r.look(this.X(0), FY, this.Z(-2.2), Math.PI);
    // parts shelf (west wall): drawers + tool rows
    k.box(this.X(-HW + 0.35), FY, this.Z(-1), 0.7, 2.1, 5.4, WOOD_D, 0, 0, 4);
    for (let i = 0; i < 4; i++) {
      k.box(this.X(-HW + 0.75), FY + 0.4 + i * 0.45, this.Z(-2.6 + i * 1.4), 0.06, 0.32, 1.0, WOOD, 0, 0.3);
      k.lump(this.X(-HW + 0.82), FY + 0.4 + i * 0.45, this.Z(-2.6 + i * 1.4), 0.05, 0.05, 0.12, GOLD, 0, 1.0);
    }
    r.solid(this.X(-HW + 0.35), FY, this.Z(-1), 0.35, 1.05, 2.7);
    r.look(this.X(-8.2), FY, this.Z(-1), -Math.PI / 2);
    // waiting chairs + price board
    for (const u of [-2.2, -0.7, 0.8]) { k.box(this.X(u), FY, this.Z(0.4), 0.7, 0.45, 0.7, TEAL, 0, 0, 4); k.box(this.X(u), FY + 0.45, this.Z(0.1), 0.7, 0.55, 0.12, TEAL, 0, 0.3); }
    k.box(this.X(8.55), FY + 1.2, this.Z(3.8), 0.12, 1.6, 3.0, WOOD_D, 0, 0, 4);
    const boardTex = canvasTex(512, 256, (g) => {
      g.fillStyle = '#1c1610'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#ffd76a'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('KEYSTONE LOCKSMITH', 256, 42);
      g.fillStyle = '#f4e6c0'; g.font = 'bold 26px Rajdhani, sans-serif';
      ['KEY CUT  5', 'LOCK PICK  JOB', 'CAR KEYS  25', 'SAFES  FROM 120'].forEach((s, i) => g.fillText(s, 256, 92 + i * 32));
    });
    const boardMat = new THREE.MeshStandardMaterial({ map: boardTex, emissiveMap: boardTex, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.5 });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.4), boardMat);
    board.position.set(this.X(8.48), FY + 1.2, this.Z(3.8)); board.rotation.y = -Math.PI / 2; board.name = 'locksmith-board'; r.group.add(board);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), BRASS);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(0), y: FY, z: this.Z(-3.9), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    r.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Locksmith@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0x9a5a3a, true, 4);
    ex.flush(r.ext, 'locksmith-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#141210'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('KEYSTONE LOCKSMITH', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'locksmith-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildLocks(r: Room) {
    const geo = new THREE.BoxGeometry(0.34, 0.4, 0.18);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 3).fill(1), 3));
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.3, metalness: 0.7 }), 6);
    mesh.name = 'locksmith-locks';
    const col = new THREE.Color(); const d = this.dummy;
    for (let i = 0; i < 6; i++) {
      d.position.set(this.X(PICK_X - 1.75 + i * 0.7), FY + 1.25, this.Z(PICK_Z));
      d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      mesh.setColorAt(i, col.setHex(i % 2 ? BRASS : STEEL));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.locks = mesh; r.group.add(mesh);
  }

  private buildBlanks(r: Room) {
    const geo = new THREE.BoxGeometry(0.42, 0.07, 0.16);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 3).fill(1), 3));
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.8 }), 6);
    mesh.name = 'locksmith-blanks';
    const col = new THREE.Color(); const d = this.dummy;
    for (let i = 0; i < 6; i++) {
      d.position.set(this.X(KEY_X - 1.75 + i * 0.7), FY + 1.75, this.Z(KEY_Z - 0.45));
      d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      mesh.setColorAt(i, col.setHex(BRASS));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.blanks = mesh; r.group.add(mesh);
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; phase: number; c: number }[] = [
      { x: this.X(KEY_X), z: this.Z(3.2), yaw: 0, phase: 0, c: GOLD },
      { x: this.X(PICK_X), z: this.Z(3.2), yaw: 0, phase: 1.3, c: TEAL },
      { x: this.X(KEY_X - 1.1), z: this.Z(2.7), yaw: 0.6, phase: 2.1, c: BLUE },
      { x: this.X(7.6), z: this.Z(-1), yaw: Math.PI / 2, phase: 3, c: RED },
      { x: this.X(-2.2), z: this.Z(1.2), yaw: Math.PI, phase: 4, c: GREEN },
      { x: this.X(-0.7), z: this.Z(1.2), yaw: Math.PI, phase: 5, c: PURPLE },
      { x: this.X(0.8), z: this.Z(1.2), yaw: Math.PI, phase: 6, c: 0x8a5a2a },
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8);
    head.translate(0, 0.9, 0);
    const geo = new THREE.BufferGeometry();
    const pos: number[] = [], col: number[] = [];
    for (const g of [body, head]) {
      const gg = g.index ? g.toNonIndexed() : g;
      const p = gg.getAttribute('position');
      for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(1, 1, 1); }
    }
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.computeVertexNormals();
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'locksmith-people';
    const c = new THREE.Color();
    for (const s of spots) { this.pSpot.push(s); mesh.setColorAt(this.pSpot.length - 1, c.setHex(s.c)); }
    r.group.add(mesh);
    this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: r.group, act: (i) => i < 2 ? 'work' : i > 4 ? 'talk' : 'stand', look: (i) => i < 2 ? { top: 0xe8e0cc, jacket: 0x6b4a2a, bottom: 0x2b2f3a, dress: false } : {} });
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    if (this.people) this.people.visible = open;
    if (!open || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    const sway = this.folk.ready ? 0 : 0.12;
    this.pSpot.forEach((s, i) => {
      this.dummy.position.set(s.x, FY, s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.6 + s.phase) * sway, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    });
    this.people.instanceMatrix.needsUpdate = true;
    if (this.locks) {
      for (let i = 0; i < 6; i++) {
        const cur = this.job && i === this.job.idx;
        this.dummy.position.set(this.X(PICK_X - 1.75 + i * 0.7), FY + 1.25, this.Z(PICK_Z));
        this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(cur ? 1 + 0.18 * Math.sin(t * 6) : 1); this.dummy.updateMatrix();
        this.locks.setMatrixAt(i, this.dummy.matrix);
      }
      this.locks.instanceMatrix.needsUpdate = true;
    }
    void dt;
  }

  private startCut() {
    this.pay(-5, 'key cut');
    this.cut = { hits: 0, misses: 0, pos: 0, dir: 1, t: 0 };
    this.toast('KEY CUT', 'Stop the marker in the green zone - 4 hits, 3 misses ruins the blank');
  }

  private renderCut() {
    if (!this.cut) return;
    const c = this.cut;
    const inGreen = c.pos >= 0.42 && c.pos <= 0.58;
    const bar = '='.repeat(Math.round(c.pos * 24)) + (inGreen ? 'X' : 'o') + '-'.repeat(24 - Math.round(c.pos * 24));
    this.pTitle.textContent = `KEY CUT - ${c.hits}/4 HITS - ${c.misses}/3 MISSES`;
    this.pBody.textContent = 'The cutter chatters - stop the marker dead in the green zone.';
    this.pOpts.textContent = `${bar}   ${inGreen ? '[GREEN]' : ''}\nPress E in the green zone - ${Math.max(0, Math.ceil(30 - c.t))} s left`;
    this.panel.style.display = 'block';
  }

  private startJob() {
    this.job = { idx: 0, pin: 0, hold: 0, needed: Math.floor(Math.random() * 5) };
    this.jobLeft = 300;
    this.toast('PICKING JOB', 'Pick 6 locks in order - A/D pin, hold E 2 s, wrong pin resets');
  }

  private renderJob() {
    if (!this.job) return;
    this.pTitle.textContent = `PICKING JOB - LOCK ${this.job.idx + 1}/6`;
    this.pBody.textContent = `Pin needed: ${this.job.needed + 1} - your pick is on pin ${this.job.pin + 1}`;
    this.pOpts.textContent = `A / D pick pin (1-5) - hold E to work the pin (${Math.round(this.job.hold)} / 2 s) - ${Math.ceil(this.jobLeft)} s left`;
    this.panel.style.display = 'block';
  }

  private finishJob() {
    const amt = 150 + Math.floor(Math.random() * 151);
    this.job = null; this.jobLeft = 0; this.panel.style.display = 'none'; this.picked += 6;
    this.pay(amt, 'picking job');
    this.toast('ALL LOCKS PICKED', `6 locks clean - ${amt} dollars`);
  }

  update(dt: number) {
    const p = turned(this.game.player.position, CX, CZ);
    const dRoom = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (this.strandedCd > 0) { this.strandedCd -= dt; if (this.strandedCd <= 0) this.strandedDone = false; }
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.cut) {
      const c = this.cut;
      c.t += dt; c.pos += c.dir * dt * 0.9;
      if (c.pos >= 1) { c.pos = 1; c.dir = -1; }
      if (c.pos <= 0) { c.pos = 0; c.dir = 1; }
      if (this.game.input.pressed('KeyE')) {
        if (c.pos >= 0.42 && c.pos <= 0.58) {
          c.hits++;
          if (c.hits >= 4) { this.cut = null; this.panel.style.display = 'none'; this.keysCut++; this.toast('KEY CUT', 'The new key turns first try - job done'); return; }
        } else {
          c.misses++;
          if (c.misses >= 3) { this.cut = null; this.panel.style.display = 'none'; this.toast('BLANK RUINED', 'Three misses - the blank is scrap, no key'); return; }
          this.toast('OFF CUT', 'The marker missed the green zone');
        }
      }
      if (c.t >= 30) { this.cut = null; this.panel.style.display = 'none'; this.toast('CUTTER COOLING', 'Out of time - the blank waits'); return; }
      this.renderCut();
      return;
    }
    if (this.job) {
      const j = this.job;
      this.jobLeft -= dt;
      if (this.game.input.pressed('KeyA')) j.pin = (j.pin + 4) % 5;
      if (this.game.input.pressed('KeyD')) j.pin = (j.pin + 1) % 5;
      if (this.game.input.down('KeyE')) {
        j.hold += dt;
        if (j.hold >= 2) {
          if (j.pin === j.needed) {
            j.idx++; j.hold = 0;
            if (j.idx >= 6) this.finishJob();
            else j.needed = Math.floor(Math.random() * 5);
          } else {
            j.hold = 0;
            this.toast('WRONG PIN', `That lock wants pin ${j.needed + 1} - reset and try again`);
          }
        }
      } else j.hold = 0;
      if (this.jobLeft <= 0 && this.job) { this.job = null; this.panel.style.display = 'none'; this.toast('JOB OVER', 'Time ran out - no pay this time'); }
      if (this.job) this.renderJob();
      return;
    }
    if (dRoom > 600 || this.game.player.vehicle) return;
    if (dRoom < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (!this.strandedDone && dRoom < 150) this.game.frameBlips.push({ x: 2 * CX - STR_X, z: 2 * CZ - STR_Z, color: '#ff8a6a' });
    const nearKey = this.dist(this.X(KEY_X), this.Z(KEY_Z)) < 2.8;
    const nearPick = this.dist(this.X(PICK_X), this.Z(PICK_Z)) < 2.8;
    const nearDesk = this.dist(this.X(0), this.Z(DESK_Z)) < 2.8;
    const nearStranded = !this.strandedDone && this.dist(STR_X, STR_Z) < 3;
    this.hint.style.opacity = '0';
    if (!this.open()) {
      this.hint.textContent = 'KEYSTONE LOCKSMITH - CLOSED (08:00-22:00)';
      this.hint.style.opacity = '1';
      return;
    }
    if (nearStranded) this.hint.textContent = 'E - Open the locked car - 40-90 dollars';
    else if (nearKey) this.hint.textContent = 'E - Key cut - 5 dollars - timing bar';
    else if (nearPick) this.hint.textContent = 'E - Picking job - 6 locks - 150-300 dollars';
    else if (nearDesk) this.hint.textContent = 'KEYSTONE - car keys 25 dollars, safes from 120';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearStranded) {
      const amt = 40 + Math.floor(Math.random() * 51);
      this.strandedDone = true; this.strandedCd = 90; this.carOpens++;
      this.pay(amt, 'locked car opened');
      this.toast('CAR OPENED', `Locked out? Not any more - ${amt} dollars`);
    } else if (nearKey) this.startCut();
    else if (nearPick) this.startJob();
    else if (nearDesk) this.toast('CAR KEY DESK', 'Car keys 25 dollars, safes from 120 - the benches pay better');
  }
}
