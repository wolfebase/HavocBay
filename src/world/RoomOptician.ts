/**
 * S356 - The Bayline Optician: an 18 x 12 m walk-in optician at block centre (123, -369),
 * north door at the north wall facing -z. Built on the Room / INTERIORS pattern (id 'optician'),
 * so InteriorLife opens the door and portal-culls the room. Inside: 4 frame rails with 24
 * instanced frames, an eye-testing lane with a chart wall and phoropter chair, a mirror
 * station, a repair bench and a till. DO: E at the chair for a 60 s eye test (A/D to pick
 * the clearer line, hold E to confirm, 6 correct pays 50 dollars); E at a frame rail to try
 * on round / aviator / neon frames for 30 dollars (persisted in localStorage
 * 'havocbay-frames'); E at the repair bench for a 5-minute repair shift (fix 6 frames in
 * order, A/D to pick screw / lens / hinge, hold E for 2 s). Open 09:00-20:00.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { canvasTex } from './Materials';

const CX = 123, CZ = -369;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x6b4a2a, WOOD_D = 0x46301a, CREAM = 0xece6d8, TEAL = 0x2a6a72, NAVY = 0x24406e,
  GOLD = 0xd8a838, BRASS = 0x9a7434, GLASS_C = 0x9ab8c4, FLOOR = 0xb8b2a6, RED = 0x8a2a2a;
const PARTS = ['screw', 'lens', 'hinge'] as const;
const STYLES = ['round', 'aviator', 'neon'] as const;

export class RoomOptician implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private chartMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; c: number }[] = [];
  private frames!: THREE.InstancedMesh;
  private glasses = new THREE.Group();
  private glassesStyle = '';
  private eyeTest: { round: number; wrong: number; sel: number; hold: number; t: number; left: string; right: string; answer: number } | null = null;
  private menuOpen = false;
  private shift: { idx: number; choice: number; hold: number; needed: number } | null = null;
  private shiftLeft = 0;
  private testsDone = 0;
  private repairsDone = 0;
  private visible = false;
  private dimmed = false;
  private dummy = new THREE.Object3D();
  private chartRows: string[][] = [];
  private chartGroup = new THREE.Group();
  private chartStop = 0;
  private chartTimer = 0;
  private chartX = 0;
  private chartShownX = 1e9;
  private testLeft = 0;

  constructor(private game: Game) {
    (game as any).optician = this;
    try { this.glassesStyle = localStorage.getItem('havocbay-frames') ?? ''; } catch { /* private mode */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:520px;background:rgba(12,14,20,.95);border:1px solid #2a6a72;border-radius:10px;padding:12px 16px;color:#f4e6c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(42,106,114,.4)';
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
      customers: this.pSpot.length - 2, frames: this.glassesStyle || 'none', frameCount: 24,
      eyeTest: this.eyeTest !== null, chartStop: this.chartStop, chartX: +this.chartX.toFixed(2), testLeft: +this.testLeft.toFixed(1), shift: this.shift !== null,
      testsDone: this.testsDone, repairsDone: this.repairsDone,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'optician-root'; this.game.gfx.scene.add(root);
    const r = new Room('Optician', this.game.world, root, 0xc8ecff);
    this.room = r;
    const k = r.kit;
    // floor: pale tile with a teal border
    k.box(CX, FY, CZ, W, 0.02, D, FLOOR, 0, 0, 4);
    k.box(CX, FY, this.Z(-HD + 0.25), W, 0.03, 0.5, TEAL, 0, 0, 4);
    k.box(CX, FY, this.Z(HD - 0.25), W, 0.03, 0.5, TEAL, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap |u|<1.4, two window openings, lintels
    const nw = (cx: number, w: number, y0: number, h: number) => { k.box(cx, y0, this.Z(-HD), w, h, 0.15, CREAM); r.solid(cx, y0, this.Z(-HD), w / 2, h / 2, 0.08); };
    for (const s of [-1, 1]) {
      nw(this.X(s * 7.2), 3.6, FY, H); nw(this.X(s * 2.25), 1.7, FY, H);
      nw(this.X(s * 4.75), 2.1, FY, 1.1); nw(this.X(s * 4.75), 2.1, FY + 2.5, H - 2.5);
      r.solid(this.X(s * 4.75), FY + 1.1, this.Z(-HD), 1.05, 0.7, 0.05);
      pane(r.ext, this.X(s * 4.75), FY + 1.1, this.Z(-HD) - 0.09, 2.1, 1.4, 0.03, 'optician-glass');
      r.window(this.X(s * 4.75), FY + 1.8, this.Z(-HD), 0, -1, 1.05);
      r.impostor(glowPanel(this.X(s * 4.75), FY + 1.1, this.Z(-HD - 0.25), 2.1, 1.4, 0.02, 0xc8ecff, 'optician-impostor'));
    }
    nw(CX, 2.8, FY + 2.7, H - 2.7);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f2ee, true);
    for (const u of [-7, -3.5, 0, 3.5, 7]) for (const v of [-3.6, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    // ---- eye-testing lane (north-centre): chart wall + phoropter chair ----
    this.chartRows = [
      ['E', 'F', 'P', 'T', 'O', 'Z'], ['E', 'F', 'P', 'T', 'O', 'Z', 'H', 'N'],
      ['F', 'E', 'T', 'O', 'P', 'Z', 'H', 'N', 'M'], ['T', 'O', 'Z', 'M', 'H', 'N', 'P', 'E', 'K', 'U'],
      ['H', 'N', 'M', 'T', 'O', 'K', 'Z', 'P', 'E', 'U', 'D', 'C'], ['Z', 'M', 'H', 'E', 'P', 'T', 'K', 'U', 'D', 'C', 'R', 'L'],
    ];
    // chart wall rides a rail: it slides between 5 stops, so the player tracks it, not memorises it
    k.box(this.X(0), FY + 2.92, this.Z(-5.1), 7.4, 0.08, 0.14, BRASS, 0, 0, 4);
    k.box(this.X(-3.6), FY + 2.62, this.Z(-5.1), 0.12, 0.6, 0.14, BRASS, 0, 0, 4);
    k.box(this.X(3.6), FY + 2.62, this.Z(-5.1), 0.12, 0.6, 0.14, BRASS, 0, 0, 4);
    const chartTex = canvasTex(512, 384, (g) => {
      g.fillStyle = '#101828'; g.fillRect(0, 0, 512, 384);
      g.fillStyle = '#ffe9b8'; g.textAlign = 'center'; g.textBaseline = 'middle';
      this.chartRows.forEach((row, i) => { g.font = `bold ${Math.max(20, 54 - i * 6)}px Rajdhani, sans-serif`; g.fillText(row.join(' '), 256, 44 + i * 56); });
      g.font = 'bold 22px Rajdhani, sans-serif'; g.fillStyle = '#7fd0e8'; g.fillText('BAYLINE OPTICS', 256, 366);
    });
    this.chartMat = new THREE.MeshStandardMaterial({ map: chartTex, emissiveMap: chartTex, emissive: 0xffffff, emissiveIntensity: 0.7, roughness: 0.4 });
    this.chartGroup.name = 'optician-chart-wall';
    this.chartGroup.position.set(CX, FY, this.Z(-5.1));
    const backing = new THREE.Mesh(new THREE.BoxGeometry(5.6, 2.6, 0.12), mats.std({ color: NAVY, roughness: 0.7 }));
    backing.position.y = 1.3; backing.castShadow = false;
    const chart = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 2.4), this.chartMat);
    chart.position.set(0, 1.7, 0.07); chart.name = 'optician-chart';
    const wheelGeo = new THREE.BoxGeometry(0.18, 0.18, 0.18);
    const w1 = new THREE.Mesh(wheelGeo, mats.std({ color: GOLD, roughness: 0.35, metalness: 0.7 })); w1.position.set(-2.5, 0.09, 0.1);
    const w2 = new THREE.Mesh(wheelGeo, w1.material); w2.position.set(2.5, 0.09, 0.1);
    this.chartGroup.add(backing, chart, w1, w2);
    r.group.add(this.chartGroup);
    // phoropter chair at (0, -3.6), facing the chart (-z)
    k.box(this.X(0), FY, this.Z(-3.6), 0.9, 0.45, 0.85, TEAL, 0, 0, 4);
    k.box(this.X(0), FY + 0.45, this.Z(-3.28), 0.9, 0.85, 0.08, TEAL);
    k.box(this.X(0), FY + 0.95, this.Z(-3.05), 0.7, 0.35, 0.25, NAVY, 0, 0.5); // phoropter head
    k.box(this.X(0), FY + 1.12, this.Z(-3.05), 0.42, 0.06, 0.12, GOLD, 0, 1.2);
    r.solid(this.X(0), FY, this.Z(-3.6), 0.45, 0.45, 0.42);
    r.seat(this.X(0), FY, this.Z(-3.6), Math.PI);
    // ---- 4 frame rails along the west wall, 24 instanced frames ----
    for (let i = 0; i < 4; i++) {
      const z = this.Z(-4.5 + i * 3);
      k.box(this.X(-8.5), FY, z, 0.3, 1.5, 2.6, WOOD, 0, 0, 4);
      k.box(this.X(-8.5), FY + 1.5, z, 0.34, 0.05, 2.7, GOLD, 0, 0.5);
      r.solid(this.X(-8.5), FY, z, 0.15, 0.75, 1.3);
      r.look(this.X(-7.6), FY, z, -Math.PI / 2);
    }
    this.buildFrames();
    // ---- mirror station, east wall ----
    k.box(this.X(8.5), FY, this.Z(0), 0.3, 1.05, 3.2, WOOD, 0, 0, 4);
    k.box(this.X(8.32), FY + 1.05, this.Z(0), 0.3, 1.6, 2.2, GLASS_C, 0, 0.8);
    k.box(this.X(8.2), FY + 1.05, this.Z(0), 0.08, 0.06, 2.2, BRASS, 0, 0.4);
    r.solid(this.X(8.5), FY, this.Z(0), 0.15, 0.52, 1.6);
    r.look(this.X(7.6), FY, this.Z(0), Math.PI / 2);
    // ---- repair bench (south-west) ----
    k.box(this.X(-6), FY, this.Z(4.6), 3.8, 1.0, 1.0, WOOD, 0, 0, 4);
    k.box(this.X(-6), FY + 1.0, this.Z(4.6), 4.0, 0.05, 1.1, WOOD_D, 0, 0.3);
    for (let i = 0; i < 4; i++) k.box(this.X(-7.4 + i * 0.9), FY + 1.06, this.Z(4.6), 0.4, 0.06, 0.4, [RED, GOLD, TEAL, NAVY][i], 0, 0.4);
    r.solid(this.X(-6), FY, this.Z(4.6), 1.9, 0.5, 0.5);
    // ---- till (south-east) ----
    k.box(this.X(6), FY, this.Z(4.6), 3.6, 1.05, 0.9, WOOD, 0, 0, 4);
    k.box(this.X(6), FY + 1.05, this.Z(4.6), 3.8, 0.05, 1.0, WOOD_D, 0, 0.3);
    k.box(this.X(6.9), FY + 1.1, this.Z(4.6), 0.5, 0.35, 0.35, GOLD, 0, 0.8);
    k.box(this.X(5.2), FY + 1.1, this.Z(4.6), 0.7, 0.3, 0.4, CREAM, 0, 0.4);
    r.solid(this.X(6), FY, this.Z(4.6), 1.8, 0.52, 0.45);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.8, 2.7, doorMaterial(), 0x2a6a72);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(6), y: FY, z: this.Z(3.8), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    r.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Optician@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, BRASS); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, BRASS); }
    roomShell(r, ex, 0xece6d8, false, 1);
    ex.flush(r.ext, 'optician-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#101828'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7fd0e8'; g.shadowBlur = 16; g.fillStyle = '#c8ecff'; g.fillText('BAYLINE OPTICS', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'optician-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    this.buildGlasses();
  }

  private buildFrames() {
    const geo = new THREE.BoxGeometry(0.24, 0.16, 0.03);
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(geo.getAttribute('position').count * 3).fill(1), 3));
    const mesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.6 }), 24);
    mesh.name = 'optician-frames';
    const col = new THREE.Color();
    const d = this.dummy;
    let idx = 0;
    for (let rail = 0; rail < 4; rail++) {
      for (let i = 0; i < 6; i++) {
        d.position.set(this.X(-8.3), FY + 0.35 + (i % 2) * 0.55, this.Z(-4.5 + rail * 3 - 1.05 + i * 0.42));
        d.rotation.set(0, Math.PI / 2, 0); d.scale.setScalar(1); d.updateMatrix();
        mesh.setMatrixAt(idx, d.matrix);
        mesh.setColorAt(idx, col.setHex([0x222222, GOLD, RED, TEAL, NAVY, 0xd8c8f0][(idx + rail) % 6]));
        idx++;
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.frames = mesh;
    this.game.gfx.scene.add(mesh);
  }

  private buildPeople(r: Room) {
    const spots: { x: number; z: number; yaw: number; phase: number; c: number }[] = [
      { x: this.X(6), z: this.Z(3.7), yaw: Math.PI, phase: 0, c: TEAL }, // optometrist at till
      { x: this.X(-6), z: this.Z(3.7), yaw: Math.PI, phase: 1.3, c: NAVY }, // assistant at bench
    ];
    for (let i = 0; i < 5; i++) spots.push({
      x: i < 3 ? this.X(-7.6) : this.X(7.6), z: this.Z([-4.5, -1.5, 1.5, 0, 2.5][i]),
      yaw: i < 3 ? -Math.PI / 2 : Math.PI / 2, phase: i * 0.9 + 2, c: [RED, GOLD, 0x2f6b4a, 0x3a6ab8, 0x6b4a8a][i],
    });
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
    mesh.name = 'optician-people';
    const c = new THREE.Color();
    for (const s of spots) { this.pSpot.push(s); mesh.setColorAt(this.pSpot.length - 1, c.setHex(s.c)); }
    r.group.add(mesh);
    this.people = mesh;
  }

  private buildGlasses() {
    // preview pair shown in front of the player while the frame menu is open
    const ring = (x: number) => {
      const t = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.018, 6, 14), mats.unique({ color: 0x222222, roughness: 0.3, metalness: 0.7 })); // recoloured per frame style: own copy
      t.position.x = x; return t;
    };
    this.glasses.add(ring(-0.13), ring(0.13));
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.02, 0.02), mats.std({ color: 0x222222, roughness: 0.3, metalness: 0.7 }));
    this.glasses.visible = false;
    this.game.gfx.scene.add(this.glasses);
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

  private stepChart(dt: number) {
    this.chartTimer += dt;
    if (this.chartTimer >= 4) { this.chartTimer = 0; this.chartStop = (this.chartStop + 1) % 5; }
    const target = (this.chartStop - 2) * 1.1;
    const d = target - this.chartX;
    const step = 4.5 * dt;
    this.chartX = Math.abs(d) <= step ? target : this.chartX + Math.sign(d) * step;
    if (this.chartX !== this.chartShownX) { this.chartShownX = this.chartX; this.chartGroup.position.x = CX + this.chartX; }
  }

  private startEyeTest() {
    this.testLeft = 60;
    this.newRound(0);
    this.game.bus.emit('toast', { big: 'EYE TEST', small: 'Track the chart - A/D pick the clearer line, hold E to confirm' });
  }

  private newRound(round: number) {
    const row = this.chartRows[round % this.chartRows.length];
    const shuffled = [...row].sort(() => Math.random() - 0.5);
    const left = shuffled.slice(0, 4).join(' ');
    const right = shuffled.slice(4, 8).join(' ');
    this.eyeTest = { round, wrong: this.eyeTest?.wrong ?? 0, sel: 0, hold: 0, t: 0, left, right, answer: Math.random() < 0.5 ? 0 : 1 };
  }

  private renderEyeTest() {
    if (!this.eyeTest) return;
    const et = this.eyeTest;
    this.pTitle.textContent = `EYE TEST — LINE ${et.round + 1}/6`;
    this.pBody.textContent = `Which line is clearer? ${et.sel === 0 ? '[LEFT]' : ''} ${et.left}   |   ${et.sel === 1 ? '[RIGHT]' : ''} ${et.right} ${et.sel === 1 ? '[RIGHT]' : ''}`;
    this.pOpts.textContent = `A / D select · hold E to confirm · wrong: ${et.wrong}/3 · chart stop ${this.chartStop + 1}/5 · ${Math.ceil(this.testLeft)}s left${et.hold > 0 ? `\nConfirming… ${Math.round(et.hold / 0.25 * 100)}%` : ''}`;
    this.panel.style.display = 'block';
  }

  private confirmEyeTest() {
    const et = this.eyeTest; if (!et) return;
    if (et.sel === et.answer) {
      if (et.round >= 5) { this.eyeTest = null; this.panel.style.display = 'none'; this.testsDone++; this.pay(50, 'eye test'); this.game.bus.emit('toast', { big: '20/20', small: 'Perfect test — 50 dollars' }); return; }
      this.newRound(et.round + 1); return;
    }
    et.wrong++;
    if (et.wrong >= 3) { this.eyeTest = null; this.panel.style.display = 'none'; this.game.bus.emit('toast', { big: 'TEST OVER', small: 'Three misses — no pay this time' }); return; }
    this.game.bus.emit('toast', { big: 'NOT QUITE', small: 'That line was not the clearer one — try this line again' });
    // a wrong pick does not count: same line again, the chart keeps moving
  }

  private showMenu() {
    this.menuOpen = true;
    this.pTitle.textContent = 'TRY A PAIR — 30 DOLLARS';
    this.pBody.textContent = `Current frames: ${this.glassesStyle || 'none'}. Pick a style to preview and wear.`;
    this.pOpts.textContent = '1. Round — classic tortoiseshell\n2. Aviator — gold rim, green lens\n3. Neon — pink glow frames';
    this.panel.style.display = 'block';
    this.glasses.visible = true;
  }

  private pickStyle(i: number) {
    const style = STYLES[i];
    this.glassesStyle = style;
    try { localStorage.setItem('havocbay-frames', style); } catch { /* private mode */ }
    this.pay(-30, 'frames');
    const colors = [0x6b4a2a, GOLD, 0xff4ad8];
    this.glasses.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) (m.material as THREE.MeshStandardMaterial).color.setHex(colors[i]); });
    this.menuOpen = false; this.panel.style.display = 'none'; this.glasses.visible = false;
    this.game.bus.emit('toast', { big: 'NEW FRAMES', small: `${style} frames fitted — 30 dollars` });
  }

  private startShift() {
    this.shift = { idx: 0, choice: 0, hold: 0, needed: Math.floor(Math.random() * 3) };
    this.shiftLeft = 300;
    this.game.bus.emit('toast', { big: 'REPAIR SHIFT', small: 'Fix 6 frames in order — A/D part, hold E 2 s' });
  }

  private renderShift() {
    if (!this.shift) return;
    this.pTitle.textContent = `REPAIR SHIFT — FRAME ${this.shift.idx + 1}/6`;
    this.pBody.textContent = `Part needed: ${PARTS[this.shift.choice] === 'screw' ? 'screw' : PARTS[this.shift.choice] === 'lens' ? 'lens' : 'hinge'} (A/D to change)`;
    this.pOpts.textContent = `A / D pick part · hold E to fix (${Math.round(this.shift.hold)} / 2 s) · ${Math.ceil(this.shiftLeft)} s left`;
    this.panel.style.display = 'block';
  }

  private finishShift() {
    const pay = 120 + Math.floor(Math.random() * 131);
    this.shift = null; this.shiftLeft = 0; this.panel.style.display = 'none'; this.repairsDone++;
    this.pay(pay, 'repair shift');
    this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `All 6 frames repaired — ${pay} dollars` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    const dRoom = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (this.frames) this.frames.visible = this.open() && dRoom < 600;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.chartMat.emissiveIntensity = 0.4 + this.game.gfx.night * 0.9;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    const nearChair = this.dist(this.X(0), this.Z(-3.6)) < 2.6;
    const nearRail = this.dist(this.X(-7.6), CZ) < 3.2;
    const nearBench = this.dist(this.X(-6), this.Z(4.6)) < 2.6;
    if (dRoom < 600) this.stepChart(dt);
    this.hint.style.opacity = '0';
    if (this.eyeTest) {
      const et = this.eyeTest;
      et.t += dt;
      this.testLeft -= dt;
      if (this.game.input.pressed('Escape') || this.testLeft <= 0) {
        this.eyeTest = null; this.panel.style.display = 'none';
        this.game.bus.emit('toast', { big: 'TEST OVER', small: this.testLeft <= 0 ? 'Time ran out — no pay this time' : 'Test called off' });
        return;
      }
      if (this.game.input.pressed('KeyA')) et.sel = 0;
      if (this.game.input.pressed('KeyD')) et.sel = 1;
      if (this.game.input.down('KeyE')) { et.hold += dt; if (et.hold >= 0.25) { et.hold = 0; this.confirmEyeTest(); } }
      else et.hold = 0;
      if (this.eyeTest) this.renderEyeTest(); else this.panel.style.display = 'none';
      return;
    }
    if (this.menuOpen) {
      this.glasses.position.set(p.x + Math.sin(this.game.player.facing) * 0.45, p.y + 1.35, p.z + Math.cos(this.game.player.facing) * 0.45);
      this.glasses.rotation.y = this.game.player.facing;
      if (this.game.input.pressed('Digit1')) this.pickStyle(0);
      else if (this.game.input.pressed('Digit2')) this.pickStyle(1);
      else if (this.game.input.pressed('Digit3')) this.pickStyle(2);
      else if (this.game.input.pressed('Escape')) { this.menuOpen = false; this.panel.style.display = 'none'; this.glasses.visible = false; }
      return;
    }
    if (this.shift) {
      const s = this.shift;
      this.shiftLeft -= dt;
      if (this.game.input.pressed('KeyA')) s.choice = (s.choice + 2) % 3;
      if (this.game.input.pressed('KeyD')) s.choice = (s.choice + 1) % 3;
      if (this.game.input.down('KeyE')) {
        s.hold += dt;
        if (s.hold >= 2) {
          if (s.choice === s.needed) {
            s.idx++; s.hold = 0;
            if (s.idx >= 6) this.finishShift();
            else s.needed = Math.floor(Math.random() * 3);
          } else {
            s.hold = 0;
            this.game.bus.emit('toast', { big: 'WRONG PART', small: `That frame needs a ${PARTS[s.needed]} — try again` });
          }
        }
      } else s.hold = 0;
      if (this.shiftLeft <= 0 && this.shift) { this.shift = null; this.panel.style.display = 'none'; this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'Time ran out — no pay this time' }); }
      if (this.shift) this.renderShift();
      return;
    }
    if (dRoom > 600 || this.game.player.vehicle) return;
    if (dRoom < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#7fd0e8' });
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE OPTICS — CLOSED (09:00-20:00)';
      this.hint.style.opacity = '1';
      return;
    }
    if (nearChair) this.hint.textContent = 'E — Take the eye test · 6 lines · 50 dollars';
    else if (nearRail) this.hint.textContent = 'E — Try a pair of frames · 30 dollars';
    else if (nearBench) this.hint.textContent = 'E — Repair shift · 6 frames · 120-250 dollars';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.player.vehicle && !this.game.dead) {
      if (nearChair) (this.game as any).interact?.offer({ id: 'optician-eye-test', x: this.X(0), y: FY + 1, z: this.Z(-3.6), r: 3, priority: 4, label: 'Eye test - 6 lines on the moving chart, 50 dollars', act: () => this.startEyeTest() });
      else if (nearRail) (this.game as any).interact?.offer({ id: 'optician-frames', x: this.X(-7.6), y: FY + 1, z: CZ, r: 3.5, priority: 3, label: 'Try a pair of frames - 30 dollars', act: () => this.showMenu() });
      else if (nearBench) (this.game as any).interact?.offer({ id: 'optician-repair', x: this.X(-6), y: FY + 1, z: this.Z(4.6), r: 3, priority: 3, label: 'Repair shift - 6 frames, 120-250 dollars', act: () => this.startShift() });
    }
    if (!this.game.input.pressed('KeyE')) return;
    if (nearChair) this.startEyeTest();
    else if (nearRail) this.showMenu();
    else if (nearBench) this.startShift();
  }
}
