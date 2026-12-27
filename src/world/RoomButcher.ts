/**
 * S361 - The Tidewater Butcher and Deli: a 20 x 12 m walk-in butcher at block centre (287, -369),
 * north door at (287, -377) facing -z. Built on the Room / INTERIORS pattern (id 'butcher'), so
 * InteriorLife opens the door and portal-culls the room. Inside: a marble display counter with 6
 * instanced meat beds, a hanging cure rack, a slicer bench, a sausage-making table, a deli board
 * and a till. DO: E at the slicer bench for a 5-minute slicing shift (A/D pick thick / thin /
 * cured, hold E 2 s, wrong cut resets the order, 6 cuts pay 150-300 dollars); E at the cure rack
 * for a 3-hit timing-bar hang run (50 dollars); E at the till for a 10 dollar deli platter (+15 HP,
 * 30 s cooldown). Open 08:00-20:00. Procedural only - no downloads needed.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 287, CZ = -369;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x6b4526, WOOD_D = 0x402a16, CREAM = 0xe8e0d0, RED = 0x8e2323, CREAM2 = 0xf2ead8,
  TEAL = 0x2a6a72, GOLD = 0xd8a838, BRASS = 0x9a7434, MARBLE = 0xd8d4cc, GLASS_C = 0x9ab8c4,
  MEAT = 0xb33a3a, PINK = 0xd88a8a, CURE = 0x7a3b2e, FAT = 0xe8dcc8;
const CUTS = ['thick', 'thin', 'cured'] as const;

export class RoomButcher implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private boardMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; c: number }[] = [];
  private meat!: THREE.InstancedMesh;
  private shift: { idx: number; choice: number; hold: number; needed: number; age: number; good: number } | null = null;
  private shiftLeft = 0;
  private cutRing: InstHandle | null = null;
  private flavourBar!: THREE.Mesh;
  private safetyBar!: THREE.Mesh;
  private flavourMat!: THREE.MeshStandardMaterial;
  private safetyMat!: THREE.MeshStandardMaterial;
  private gaugeShown = -1;
  private hang: { hits: number; pos: number; dir: number; t: number } | null = null;
  private sliced = 0;
  private hangsDone = 0;
  private platterCd = 0;
  private visible = false;
  private dimmed = false;
  private dummy = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).butcher = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:520px;background:rgba(12,14,20,.95);border:1px solid #8e2323;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(142,35,35,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4';
    this.pOpts = document.createElement('div');
    this.pOpts.style.cssText = 'font-size:16px;text-align:left;margin-top:8px;line-height:1.7;color:#ffe9b8;white-space:pre-wrap';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      customers: this.pSpot.length - 2, sliced: this.sliced, hangs: this.hangsDone,
      shift: this.shift !== null, cutAge: this.shift ? +this.shift.age.toFixed(1) : 0, goodCuts: this.shift?.good ?? 0, inGreen: this.shift ? this.inGreen(this.shift.age) : false, hang: this.hang !== null, meatBeds: 6,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private heal(n: number) { const p = this.game.player; p.health = Math.min((p as any).maxHealth ?? 100, p.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'butcher-root'; this.game.gfx.scene.add(root);
    const r = new Room('Butcher', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    // checker-tile floor
    for (let i = 0; i < 10; i++) for (let j = 0; j < 6; j++)
      k.box(this.X(-9.5 + i * 2), FY, this.Z(-5.5 + j * 2), 2, 0.02, 2, (i + j) % 2 ? CREAM : 0x9a958c, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM2);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM2); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap |u|<1.4, two window openings, lintels
    const nw = (cx: number, w: number, y0: number, h: number) => { k.box(cx, y0, this.Z(-HD), w, h, 0.15, CREAM2); r.solid(cx, y0, this.Z(-HD), w / 2, h / 2, 0.08); };
    for (const s of [-1, 1]) {
      nw(this.X(s * 7.3), 3.4, FY, H); nw(this.X(s * 2.3), 1.6, FY, H);
      nw(this.X(s * 4.8), 2.2, FY, 1.1); nw(this.X(s * 4.8), 2.2, FY + 2.5, H - 2.5);
      r.solid(this.X(s * 4.8), FY + 1.1, this.Z(-HD), 1.1, 0.7, 0.05);
      pane(r.ext, this.X(s * 4.8), FY + 1.1, this.Z(-HD) - 0.09, 2.2, 1.4, 0.03, 'butcher-glass');
      r.window(this.X(s * 4.8), FY + 1.8, this.Z(-HD), 0, -1, 1.1);
      r.impostor(glowPanel(this.X(s * 4.8), FY + 1.1, this.Z(-HD - 0.25), 2.2, 1.4, 0.02, 0xffd9a0, 'butcher-impostor'));
    }
    nw(CX, 2.8, FY + 2.7, H - 2.7);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-7, -3.5, 0, 3.5, 7]) for (const v of [-3.6, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(this.X(-4), FY + H, this.Z(-2.5), 0.7, 0x1a1a1c, 4.5);
    r.pendant(this.X(0), FY + H, this.Z(-2.5), 0.7, 0x1a1a1c, 4.5);
    r.pendant(this.X(4), FY + H, this.Z(-2.5), 0.7, 0x1a1a1c, 4.5);
    // ---- marble display counter (north side, 6 meat beds) ----
    k.box(CX, FY, this.Z(-2.5), 12, 1.02, 1.4, MARBLE, 0, 0, 4);
    k.box(CX, FY + 1.02, this.Z(-2.5), 12.2, 0.05, 1.5, 0xf4f2ee, 0, 0.3);
    k.box(CX, FY + 1.07, this.Z(-2.5), 12.2, 0.45, 0.06, GLASS_C, 0, 0.6); // glass case front
    k.box(CX, FY + 1.07, this.Z(-3.18), 12.2, 0.45, 0.06, GLASS_C, 0, 0.6);
    r.solid(CX, FY, this.Z(-2.5), 6, 0.51, 0.7);
    r.look(CX - 3, FY, this.Z(0.4), Math.PI); r.look(CX, FY, this.Z(0.4), Math.PI); r.look(CX + 3, FY, this.Z(0.4), Math.PI);
    this.buildMeat(r);
    // ---- slicer bench (south-west) ----
    k.box(this.X(-6.5), FY, this.Z(4.2), 4.2, 1.0, 1.1, WOOD, 0, 0, 4);
    k.box(this.X(-6.5), FY + 1.0, this.Z(4.2), 4.4, 0.05, 1.2, 0xb8b0a0, 0, 0.3);
    k.box(this.X(-7.2), FY + 1.05, this.Z(4.2), 1.1, 0.18, 0.5, BRASS, 0, 0.5); // slicer blade bed
    k.box(this.X(-5.6), FY + 1.05, this.Z(4.2), 0.5, 0.3, 0.4, MEAT, 0, 0.4);
    k.box(this.X(-8.4), FY + 1.05, this.Z(4.2), 0.45, 0.12, 0.5, WOOD_D, 0, 0.4); // cutting board
    r.solid(this.X(-6.5), FY, this.Z(4.2), 2.1, 0.5, 0.55);
    // gauge above the slicer: flavour needle rises 20 s, then the safety needle falls - cut in the green overlap
    const gauge = new THREE.Group();
    gauge.position.set(this.X(-6.5), FY + 1.95, this.Z(4.2)); gauge.rotation.y = Math.PI;
    const gaugeBoard = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.15, 0.06), mats.std({ color: WOOD_D, roughness: 0.8 }));
    const tick = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 0.02), mats.basic({ color: 0x3cdc5a }));
    tick.position.set(0, 0.12, -0.045);
    const barGeo = new THREE.BoxGeometry(0.22, 1, 0.05); barGeo.translate(0, 0.5, 0);
    this.flavourMat = mats.unique({ color: 0x8ad94a, emissive: 0x8ad94a, emissiveIntensity: 0.5, roughness: 0.4 });
    this.safetyMat = mats.unique({ color: 0xffc84a, emissive: 0xffc84a, emissiveIntensity: 0.5, roughness: 0.4 });
    this.flavourBar = new THREE.Mesh(barGeo, this.flavourMat); this.flavourBar.position.set(-0.42, -0.44, -0.05);
    this.safetyBar = new THREE.Mesh(barGeo, this.safetyMat); this.safetyBar.position.set(0.42, -0.44, -0.05);
    gauge.add(gaugeBoard, tick, this.flavourBar, this.safetyBar);
    gauge.name = 'butcher-gauge'; r.group.add(gauge);
    // ---- cure rack (west wall): rails, hooks, hanging hams ----
    for (const v of [-2.5, -0.5, 1.5]) {
      k.box(this.X(-9.55), FY + 1.9, this.Z(v), 0.25, 0.08, 1.4, BRASS, 0, 0.4);
      k.box(this.X(-9.55), FY + 1.9, this.Z(v), 0.25, 0.08, 1.4, BRASS, 0, 0.4);
      k.prism(this.X(-9.45), FY + 0.7, this.Z(v - 0.4), 0.28, 0.7, CURE, 8, 0.1);
      k.prism(this.X(-9.45), FY + 0.7, this.Z(v + 0.4), 0.28, 0.7, FAT, 8, 0.1);
    }
    k.box(this.X(-9.6), FY, this.Z(-0.5), 0.3, 1.9, 5.2, WOOD, 0, 0, 4);
    r.solid(this.X(-9.55), FY, this.Z(-0.5), 0.15, 0.95, 2.6);
    r.look(this.X(-8.6), FY, this.Z(-0.5), -Math.PI / 2);
    // ---- sausage table (east wall) ----
    k.box(this.X(8.7), FY, this.Z(1.2), 1.2, 1.0, 4.4, WOOD, 0, 0, 4);
    k.box(this.X(8.7), FY + 1.0, this.Z(1.2), 1.3, 0.05, 4.5, 0xb8b0a0, 0, 0.3);
    for (let i = 0; i < 5; i++) { k.prism(this.X(8.7), FY + 1.05, this.Z(0 - 1.6 + i * 0.8), 0.16, 0.5, i % 2 ? CURE : MEAT, 7, 0.1); }
    k.box(this.X(8.7), FY + 1.05, this.Z(3.4), 0.8, 0.25, 0.8, GOLD, 0, 0.4); // sausage stuffer
    r.solid(this.X(8.7), FY, this.Z(1.2), 0.6, 0.5, 2.2);
    r.look(this.X(7.6), FY, this.Z(1.2), Math.PI / 2);
    // ---- deli board (east wall, north end) ----
    k.box(this.X(9.55), FY, this.Z(-4.2), 0.12, 2.0, 3.6, WOOD_D, 0, 0, 4);
    const boardTex = canvasTex(512, 256, (g) => {
      g.fillStyle = '#1c1610'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#ffd76a'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('TODAY AT THE DELI', 256, 42);
      g.fillStyle = '#f4e6c0'; g.font = 'bold 26px Rajdhani, sans-serif';
      ['HAM  12', 'PORK  14', 'SAUSAGE  9', 'ROAST  16', 'CURED  18'].forEach((s, i) => g.fillText(s, 256, 92 + i * 32));
    });
    this.boardMat = new THREE.MeshStandardMaterial({ map: boardTex, emissiveMap: boardTex, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.5 });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.8), this.boardMat);
    board.position.set(this.X(9.48), FY + 1.3, this.Z(-4.2)); board.rotation.y = -Math.PI / 2; board.name = 'butcher-board'; r.group.add(board);
    // ---- till (south-east) ----
    k.box(this.X(6.5), FY, this.Z(4.2), 3.8, 1.05, 1.0, WOOD, 0, 0, 4);
    k.box(this.X(6.5), FY + 1.05, this.Z(4.2), 4.0, 0.05, 1.1, WOOD_D, 0, 0.3);
    k.box(this.X(7.6), FY + 1.1, this.Z(4.2), 0.55, 0.4, 0.4, GOLD, 0, 0.8); // till
    k.box(this.X(5.4), FY + 1.1, this.Z(4.2), 0.8, 0.3, 0.5, CREAM, 0, 0.4); // platter
    r.solid(this.X(6.5), FY, this.Z(4.2), 1.9, 0.52, 0.5);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x8e2323);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(0), y: FY, z: this.Z(-3.8), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    r.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Butcher@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0xf2ead8, false, 2);
    ex.flush(r.ext, 'butcher-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#1c1610'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff8a6a'; g.shadowBlur = 16; g.fillStyle = '#ffd9a0'; g.fillText('TIDEWATER BUTCHER', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'butcher-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildMeat(r: Room) {
    const geo = new THREE.BoxGeometry(1.6, 0.22, 0.9);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 3).fill(1), 3));
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.45 }), 6);
    mesh.name = 'butcher-meat';
    const col = new THREE.Color();
    const d = this.dummy;
    for (let i = 0; i < 6; i++) {
      d.position.set(this.X(-4.25 + i * 1.7), FY + 1.12, this.Z(-2.5));
      d.rotation.set(0, 0, 0); d.scale.setScalar(1); d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
      mesh.setColorAt(i, col.setHex([MEAT, PINK, CURE, FAT, MEAT, PINK][i]));
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.meat = mesh;
    r.group.add(mesh);
    this.cutRing = inst.add('ring', { x: this.X(-4.25), y: FY + 1.22, z: this.Z(-2.5), scale: 1.3, color: 0xffd23f, owner: r.group, visible: false });
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; phase: number; c: number }[] = [
      { x: this.X(0), z: this.Z(-3.8), yaw: 0, phase: 0, c: RED }, // butcher behind counter
      { x: this.X(-6.5), z: this.Z(3.6), yaw: Math.PI, phase: 1.3, c: TEAL }, // assistant at slicer
    ];
    for (let i = 0; i < 6; i++) {
      if (i < 3) spots.push({ x: this.X(-3 + i * 3), z: this.Z(0.2), yaw: Math.PI, phase: 2 + i, c: [GOLD, 0x2f6b4a, 0x3a6ab8, 0x6b4a8a, 0x4a6b3a, 0x8a5a2a][i] });
      else if (i === 3) spots.push({ x: this.X(-8.6), z: this.Z(-0.5), yaw: -Math.PI / 2, phase: 5, c: 0x6b4a8a });
      else if (i === 4) spots.push({ x: this.X(7.6), z: this.Z(1.2), yaw: Math.PI / 2, phase: 6, c: 0x4a6b3a });
      else spots.push({ x: this.X(5.2), z: this.Z(3.4), yaw: Math.PI, phase: 7, c: 0x8a5a2a });
    }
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
    mesh.name = 'butcher-people';
    const c = new THREE.Color();
    for (const s of spots) { this.pSpot.push(s); mesh.setColorAt(this.pSpot.length - 1, c.setHex(s.c)); }
    r.group.add(mesh);
    this.people = mesh;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    if (this.people) this.people.visible = open;
    if (!open || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) return;
    this.pSpot.forEach((s, i) => {
      this.dummy.position.set(s.x, FY, s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.6 + s.phase) * 0.12, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    });
    this.people.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private flavour(age: number) { return Math.min(1, age / 20); }
  private safety(age: number) { return age <= 20 ? 1 : Math.max(0, 1 - (age - 20) / 10); }
  private inGreen(age: number) { return this.flavour(age) >= 0.6 && this.safety(age) >= 0.5; }

  private updateGauge(age: number) {
    const f = this.flavour(age), s = this.safety(age), green = this.inGreen(age);
    const key = Math.round(f * 100) * 1000 + Math.round(s * 100) + (green ? 10000 : 0);
    if (key === this.gaugeShown) return;
    this.gaugeShown = key;
    this.flavourBar.scale.y = Math.max(0.01, f * 0.88);
    this.safetyBar.scale.y = Math.max(0.01, s * 0.88);
    this.flavourMat.color.setHex(green ? 0x3cdc5a : 0x8ad94a); this.flavourMat.emissive.setHex(green ? 0x3cdc5a : 0x8ad94a);
    this.safetyMat.color.setHex(green ? 0x3cdc5a : 0xffc84a); this.safetyMat.emissive.setHex(green ? 0x3cdc5a : 0xffc84a);
  }

  private showCutRing() {
    if (!this.shift || !this.cutRing) return;
    this.cutRing.setVisible(true);
    this.cutRing.set(this.X(-4.25 + this.shift.idx * 1.7), FY + 1.22, this.Z(-2.5), 1.3);
  }

  private startShift() {
    this.shift = { idx: 0, choice: 0, hold: 0, needed: Math.floor(Math.random() * 3), age: 0, good: 0 };
    this.shiftLeft = 180;
    this.showCutRing();
    this.game.bus.emit('toast', { big: 'SLICING SHIFT', small: 'Cut in the green overlap - flavour rises, safety falls' });
  }

  private nextCut() {
    if (!this.shift) return;
    this.shift.idx = (this.shift.idx + 1) % 6;
    this.shift.age = 0; this.shift.hold = 0;
    this.shift.needed = Math.floor(Math.random() * 3);
    this.showCutRing();
  }

  private renderShift() {
    if (!this.shift) return;
    const age = this.shift.age;
    const f = Math.round(this.flavour(age) * 10), s = Math.round(this.safety(age) * 10);
    this.pTitle.textContent = `SLICING SHIFT - CUT ${this.shift.idx + 1}/6 · GOOD ${this.shift.good}/6`;
    this.pBody.textContent = `Cut needed: ${CUTS[this.shift.needed]} - your slicer is set to ${CUTS[this.shift.choice]} · age ${age.toFixed(1)}s`;
    this.pOpts.textContent = `FLAVOUR ${'#'.repeat(f)}${'-'.repeat(10 - f)}  SAFETY ${'#'.repeat(s)}${'-'.repeat(10 - s)} ${this.inGreen(age) ? '[GREEN]' : ''}\nA / D pick cut · hold E to slice (${this.shift.hold.toFixed(1)} / 2 s) · ${Math.ceil(this.shiftLeft)} s left`;
    this.panel.style.display = 'block';
  }

  private finishShift() {
    const payAmt = 150 + Math.floor(Math.random() * 151);
    this.shift = null; this.shiftLeft = 0; this.panel.style.display = 'none'; this.sliced += 6;
    this.cutRing?.setVisible(false);
    this.pay(payAmt, 'slicing shift bonus');
    this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `6 good cuts - ${payAmt} dollars bonus` });
  }

  private renderHang() {
    if (!this.hang) return;
    const inGreen = this.hang.pos >= 0.42 && this.hang.pos <= 0.58;
    const bar = '='.repeat(Math.round(this.hang.pos * 24)) + (inGreen ? 'X' : 'o') + '-'.repeat(24 - Math.round(this.hang.pos * 24));
    this.pTitle.textContent = `CURE RACK - HANGS ${this.hang.hits}/3`;
    this.pBody.textContent = `Stop the marker in the green zone to hang a ham.`;
    this.pOpts.textContent = `${bar}   ${inGreen ? '[GREEN]' : ''}\nPress E in the green zone - ${Math.ceil(30 - this.hang.t)} s left`;
    this.panel.style.display = 'block';
  }

  update(dt: number) {
    const p = this.game.player.position;
    const dRoom = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (this.platterCd > 0) this.platterCd -= dt;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.boardMat.emissiveIntensity = 0.4 + this.game.gfx.night * 0.9;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    if (this.shift) {
      const s = this.shift;
      this.shiftLeft -= dt;
      s.age += dt;
      if (this.game.input.pressed('KeyA')) s.choice = (s.choice + 2) % 3;
      if (this.game.input.pressed('KeyD')) s.choice = (s.choice + 1) % 3;
      if (this.game.input.down('KeyE')) {
        s.hold += dt;
        if (s.hold >= 2) {
          if (s.choice !== s.needed) {
            s.hold = 0;
            this.game.bus.emit('toast', { big: 'WRONG CUT', small: `That order needs a ${CUTS[s.needed]} cut - try again` });
          } else if (s.age < 12) {
            s.hold = 0;
            this.game.bus.emit('toast', { big: 'TOO EARLY', small: 'Flavour is not ready yet - wait for the green overlap' });
          } else if (!this.inGreen(s.age)) {
            s.hold = 0; this.shiftLeft -= 10;
            this.pay(PAY.petty / 2, 'late cut');
            this.game.bus.emit('toast', { big: 'TOO LATE', small: `Safety faded - half pay (${PAY.petty / 2} dollars) and 10 s lost` });
            this.nextCut();
          } else {
            s.hold = 0; s.good++;
            this.pay(PAY.petty, 'good cut');
            if (s.good >= 6) { this.finishShift(); return; }
            this.game.bus.emit('toast', { big: 'GOOD CUT', small: `${PAY.petty} dollars - ${s.good}/6 good cuts` });
            this.nextCut();
          }
        }
      } else s.hold = 0;
      this.updateGauge(s.age);
      if (this.shiftLeft <= 0 && this.shift) { this.shift = null; this.panel.style.display = 'none'; this.cutRing?.setVisible(false); this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'Time ran out - the good cuts already paid keep' }); }
      if (this.shift) this.renderShift();
      return;
    }
    if (this.gaugeShown !== -2) { this.gaugeShown = -2; this.flavourBar.scale.y = 0.01; this.safetyBar.scale.y = 0.01; }
    if (this.hang) {
      const h = this.hang;
      h.t += dt;
      h.pos += h.dir * dt * 0.9;
      if (h.pos >= 1) { h.pos = 1; h.dir = -1; }
      if (h.pos <= 0) { h.pos = 0; h.dir = 1; }
      if (this.game.input.pressed('KeyE')) {
        if (h.pos >= 0.42 && h.pos <= 0.58) {
          h.hits++;
          if (h.hits >= 3) { this.hang = null; this.panel.style.display = 'none'; this.hangsDone++; this.pay(50, 'cure rack'); this.game.bus.emit('toast', { big: 'CURED!', small: '3 clean hangs - 50 dollars' }); return; }
        } else this.game.bus.emit('toast', { big: 'MISS', small: 'The marker was outside the green zone' });
      }
      if (h.t >= 30) { this.hang = null; this.panel.style.display = 'none'; this.game.bus.emit('toast', { big: 'RACK CLOSED', small: 'Out of time - the hams wait' }); return; }
      this.renderHang();
      return;
    }
    if (dRoom > 600 || this.game.player.vehicle) return;
    if (dRoom < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff8a6a' });
    const nearSlicer = this.dist(this.X(-6.5), this.Z(4.2)) < 2.8;
    const nearRack = this.dist(this.X(-8.6), this.Z(-0.5)) < 2.8;
    const nearTill = this.dist(this.X(6.5), this.Z(4.2)) < 2.8;
    this.hint.style.opacity = '0';
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER BUTCHER - CLOSED (08:00-20:00)';
      this.hint.style.opacity = '1';
      return;
    }
    if (nearSlicer) this.hint.textContent = 'E - Slicing shift - 6 cuts - 150-300 dollars';
    else if (nearRack) this.hint.textContent = 'E - Cure rack hang run - 3 hits - 50 dollars';
    else if (nearTill) this.hint.textContent = this.platterCd > 0 ? `DELI PLATTER READY IN ${Math.ceil(this.platterCd)} s` : 'E - Deli platter - 10 dollars - +15 HP';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.player.vehicle && !this.game.dead) {
      if (nearSlicer) (this.game as any).interact?.offer({ id: 'butcher-slicer', x: this.X(-6.5), y: FY + 1, z: this.Z(4.2), r: 3.5, priority: 4, label: `Slicing shift - cut in the green, 6 good pays 150-300 dollars`, act: () => this.startShift() });
      else if (nearRack) (this.game as any).interact?.offer({ id: 'butcher-cure-rack', x: this.X(-8.6), y: FY + 1, z: this.Z(-0.5), r: 3.5, priority: 3, label: 'Cure rack - 3 clean hangs, 50 dollars', act: () => { this.hang = { hits: 0, pos: 0, dir: 1, t: 0 }; this.renderHang(); } });
      else if (nearTill && this.platterCd <= 0) (this.game as any).interact?.offer({ id: 'butcher-platter', x: this.X(6.5), y: FY + 1, z: this.Z(4.2), r: 3.5, priority: 3, label: 'Deli platter - 10 dollars, +15 HP', act: () => { this.platterCd = 30; this.pay(-10, 'deli platter'); this.heal(15); this.game.bus.emit('toast', { big: 'DELI PLATTER', small: 'Roast, ham and cured meats - 10 dollars' }); } });
    }
    if (!this.game.input.pressed('KeyE')) return;
    if (nearSlicer) this.startShift();
    else if (nearRack) { this.hang = { hits: 0, pos: 0, dir: 1, t: 0 }; this.renderHang(); }
    else if (nearTill && this.platterCd <= 0) {
      this.platterCd = 30; this.pay(-10, 'deli platter'); this.heal(15);
      this.game.bus.emit('toast', { big: 'DELI PLATTER', small: 'Roast, ham and cured meats - 10 dollars' });
    }
  }
}
