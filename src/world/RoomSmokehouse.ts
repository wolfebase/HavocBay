/**
 * S127 — The Cinder & Smoke smokehouse: a 20 x 12 m walk-in smokehouse at block
 * centre (-451, 205) in Rust Docks, north door at (-451, 197) facing -z.
 * Room / INTERIORS pattern (id 'smokehouse'), so InteriorLife opens the door
 * and portal-culls the room. 4 brick smokers with glowing hatches and a live
 * smoke plume, a hanging fish-and-meat rack, brine vat, wood pile, tasting
 * counter and cold room. 2 smokers and 6 regulars idle inside. DO: E at a
 * smoker for a 5-minute tending shift (6 batches in order, A/D pick heat /
 * smoke / salt, hold E 2 s, wrong setting resets the hold) paying 150-300
 * dollars; E at the brine vat for a 4-minute curing shift (6 racks, hold E
 * 2 s each) paying 120-250 dollars; E at the counter for an 8-dollar platter
 * (+20 HP, 30 s cooldown). Open 11:00-22:00, fire glow and neon at night.
 * Procedural only. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = -451, CZ = 205;
const W = 20, D = 12, FY = 0.18, H = 3.6, HW = W / 2, HD = D / 2;
const BRICK = 0x9a4a38, BRICK_D = 0x7a382c, STONE = 0x8f8a80, WOOD = 0x9a7a52;
const WOOD_D = 0x6a4c2e, FLOOR = 0x7a6a52, FLOOR2 = 0x6a5a44, WALL = 0xd8cbb2;
const WALL_E = 0xcdbf9f, IRON = 0x4a4e54, STEEL = 0xb8bcc0, ORANGE = 0xff8a30;
const RED = 0xb83a30, BRINE = 0x9ad4b0;
const SETTINGS = ['heat', 'smoke', 'salt'] as const;

type Mode = 'none' | 'tend' | 'cure';

export class RoomSmokehouse implements System {
  private room!: Room;
  private root: THREE.Group | null = null;
  private disposed = false;
  private signTex: THREE.CanvasTexture | null = null;
  private boardTex: THREE.CanvasTexture | null = null;
  private smokeTex: THREE.CanvasTexture | null = null;
  private smokeMat: THREE.PointsMaterial | null = null;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private hatchMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private hang!: THREE.InstancedMesh;
  private smoke!: THREE.Points;
  private smokePos = new Float32Array(48 * 3);
  private smokeSeed: number[] = [];
  private pSpot: { x: number; z: number; yaw: number; phase: number; staff: boolean }[] = [];
  private tendPos = { x: CX - 8.4, z: CZ - 1.2 };
  private vatPos = { x: CX + 7.6, z: CZ + 4.2 };
  private counterPos = { x: CX, z: CZ + 4.6 };
  private mode: Mode = 'none';
  private modeT = 0;
  private step = 0;
  private pick = 0;
  private hold = 0;
  private seq: number[] = [];
  private platterCdUntil = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).smokehouse = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd9a0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(40,22,12,.95);border:1px solid #ff8a30;border-radius:10px;padding:12px 16px;color:#ffe8d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,138,48,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffb35c;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #ff8a30;border-radius:8px;overflow:hidden;background:rgba(80,40,14,.9)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, batches: this.step, regulars: this.pSpot.length, mode: this.mode, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min(100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'smokehouse-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Smokehouse', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? FLOOR : FLOOR2, 0, 0, 4);
    // north wall with door gap, south / east / west walls
    k.box(this.X(-6.1), FY, this.Z(-HD), 7.8, H, 0.15, WALL); k.box(this.X(6.1), FY, this.Z(-HD), 7.8, H, 0.15, WALL_E);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.4, H - 2.7, 0.15, WALL); r.solid(CX, FY + 2.7, this.Z(-HD), 1.2, (H - 2.7) / 2, 0.08);
    r.solid(this.X(-6.1), FY, this.Z(-HD), 3.9, H / 2, 0.08); r.solid(this.X(6.1), FY, this.Z(-HD), 3.9, H / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'smokehouse-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0e4c8, true);
    for (const u of [-6, 6]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.6, WOOD_D, 4.5);
    this.buildSmokers(k, r);
    this.buildHanging(k, r);
    this.buildVat(k, r);
    this.buildCounter(k, r);
    this.buildColdRoom(k, r);
    this.buildPeople(r);
    this.buildSmoke(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.7, doorMaterial(), ORANGE);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-5), y: FY, z: this.Z(-0.8), yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, RED, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, RED, 0, 1.2); }
    roomShell(r, ex, 0xd8cbb2, false, 3);
    ex.flush(r.ext, 'smokehouse-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(820, 96, (g) => {
      g.fillStyle = '#2a1408'; g.fillRect(0, 0, 820, 96);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff8a30'; g.shadowBlur = 16; g.fillStyle = '#ffe8c8'; g.fillText('CINDER & SMOKE', 410, 50);
    });
    this.signTex = signTex;
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.52), this.signMat);
    sign.position.set(CX, FY + H + 0.65, this.Z(-HD) - 0.12); sign.name = 'smokehouse-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildSmokers(k: DressKit, r: Room) {
    this.hatchMat = mats.unique({ color: 0x2a1408, emissive: 0xff6a18, emissiveIntensity: 1.1, roughness: 0.6 });
    const zs = [-3.6, -1.2, 1.2, 3.6];
    zs.forEach((v, i) => {
      const x = this.X(-9), z = this.Z(v);
      k.box(x, FY, z, 1.1, 2.0, 1.5, BRICK); // brick smoker body
      k.box(x, FY + 2.0, z, 1.25, 0.1, 1.65, STONE); // cap slab
      k.box(x + 0.58, FY + 0.75, z, 0.04, 0.55, 0.8, IRON); // hatch frame
      const hatch = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.45), this.hatchMat);
      hatch.position.set(x + 0.62, FY + 0.75, z); hatch.rotation.y = Math.PI / 2; hatch.name = 'smokehouse-hatch-' + i;
      r.group.add(hatch);
      k.box(x + 0.15, FY + 2.15, z, 0.18, 0.5, 0.18, IRON); // chimney stub
      k.box(x + 0.55, FY, z + 0.95, 0.6, 0.5, 0.5, WOOD_D); // coal scuttle
      r.solid(x, FY, z, 0.55, 1.0, 0.75);
      if (i === 1) this.tendPos = { x: x + 1.4, z }; // tend anchor in front of smoker 2
      r.look(x + 1.4, FY, z, Math.PI / 2);
    });
    // wood pile + firewood stacks along the north wall
    for (let i = 0; i < 6; i++) k.lump(this.X(-7.6 + i * 0.42), FY + 0.15, this.Z(-5.2), 0.18, 0.18, 0.5, i % 2 ? WOOD : WOOD_D, 0, 0.3);
    for (let i = 0; i < 5; i++) k.lump(this.X(-7.4 + i * 0.42), FY + 0.42, this.Z(-5.2), 0.18, 0.18, 0.5, i % 2 ? WOOD_D : WOOD, 0, 0.3);
    k.box(this.X(-6), FY, this.Z(-5.2), 3.2, 0.12, 0.9, WOOD_D); r.solid(this.X(-6), FY, this.Z(-5.2), 1.6, 0.06, 0.45);
    r.look(this.X(-6), FY, this.Z(-4.4), 0);
  }

  private buildHanging(k: DressKit, r: Room) {
    // hanging rack: two rails + posts on the east wall, goods instanced
    for (const v of [-4.2, -1.2, 1.8, 4.4]) k.box(this.X(HW - 0.3), FY, this.Z(v), 0.12, 1.0, 0.12, WOOD_D);
    k.box(this.X(HW - 0.3), FY + 2.1, this.Z(-0.4), 0.12, 0.08, 10.4, WOOD);
    k.box(this.X(HW - 0.3), FY + 2.6, this.Z(-0.4), 0.12, 0.08, 10.4, WOOD_D);
    const goods = mergeGeo([
      new THREE.BoxGeometry(0.16, 0.55, 0.1).translate(0, -0.35, 0), // fish / meat slab
      new THREE.CylinderGeometry(0.015, 0.015, 0.35, 5).translate(0, 0.12, 0), // hook
    ]);
    this.hang = new THREE.InstancedMesh(goods, mats.std({ roughness: 0.7 }), 24);
    const cols = [0xb8c4c8, 0xa8b8bc, 0xb05a44, 0x8a4632, 0xc8a888];
    let idx = 0;
    for (let row = 0; row < 2; row++) for (let i = 0; i < 12; i++) {
      const x = this.X(HW - 0.3), z = this.Z(-4.6 + i * 0.82), y = FY + (row ? 2.55 : 2.05);
      this.dummy.position.set(x, y, z); this.dummy.rotation.set(0, 0, Math.sin(i * 2.1 + row) * 0.12);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); this.hang.setMatrixAt(idx, this.dummy.matrix);
      this.hang.setColorAt(idx, this.col.setHex(cols[(i + row * 2) % cols.length]));
      idx++;
    }
    this.hang.name = 'smokehouse-hanging'; this.hang.instanceMatrix.needsUpdate = true;
    if (this.hang.instanceColor) this.hang.instanceColor.needsUpdate = true;
    r.group.add(this.hang);
    r.solid(this.X(HW - 0.3), FY, CZ, 0.06, 0.5, 5.2);
    r.look(this.X(8.6), FY, this.Z(-1), Math.PI / 2);
  }

  private buildVat(k: DressKit, r: Room) {
    // brine vat: big open barrel with green brine top, in the south-east
    const x = this.X(7.6), z = this.Z(4.2);
    k.box(x, FY, z, 1.5, 1.1, 1.5, WOOD_D);
    for (let i = 0; i < 3; i++) k.box(x, FY + 0.3 + i * 0.34, z, 1.56, 0.06, 1.56, IRON);
    k.box(x, FY + 1.12, z, 1.3, 0.05, 1.3, BRINE, 0, 0, 6);
    k.box(x + 1.2, FY, z, 0.8, 0.9, 0.6, WOOD); // curing rack crate
    k.box(x - 1.1, FY, z, 0.9, 0.7, 0.6, WOOD); k.box(x - 1.1, FY + 0.75, z, 0.8, 0.05, 0.5, WOOD_D);
    r.solid(x, FY, z, 0.75, 0.55, 0.75); r.solid(x + 1.2, FY, z, 0.4, 0.45, 0.3);
    r.lamp(x, FY + 1.9, z, 2.0);
    r.look(x + 1.2, FY, z - 0.9, Math.PI);
  }

  private buildCounter(k: DressKit, r: Room) {
    // tasting counter along the south wall with 4 stools
    k.box(CX, FY, this.Z(HD - 0.5), 10, 1.0, 0.9, WOOD_D);
    k.box(CX, FY + 1.0, this.Z(HD - 0.5), 10.2, 0.08, 1.0, WOOD);
    for (let i = 0; i < 5; i++) k.lump(this.X(-3.8 + i * 1.9), FY + 1.12, this.Z(HD - 0.5), 0.22, 0.1, 0.22, i % 2 ? ORANGE : RED, 0, 0.9);
    r.solid(CX, FY, this.Z(HD - 0.5), 5, 0.5, 0.45);
    for (const u of [-3.6, -1.2, 1.2, 3.6]) {
      k.box(this.X(u), FY, this.Z(HD - 1.6), 0.45, 0.6, 0.45, IRON);
      k.box(this.X(u), FY + 0.6, this.Z(HD - 1.6), 0.5, 0.05, 0.5, WOOD_D);
      r.seat(this.X(u), FY, this.Z(HD - 1.6), Math.PI);
    }
    this.counterPos = { x: CX, z: this.Z(HD - 1.8) };
    r.look(CX, FY, this.Z(HD - 2.4), Math.PI);
  }

  private buildColdRoom(k: DressKit, r: Room) {
    // cold room: partition at east-centre with a lintel gap, crates inside
    k.box(this.X(5.2), FY, this.Z(-1.2), 0.15, H, 2.8, WALL_E); k.box(this.X(5.2), FY, this.Z(2.4), 0.15, H, 2.8, WALL_E);
    k.box(this.X(5.2), FY + 2.4, CZ, 0.15, H - 2.4, 2.0, WALL_E);
    r.solid(this.X(5.2), FY, this.Z(-1.2), 0.08, H / 2, 1.4); r.solid(this.X(5.2), FY, this.Z(2.4), 0.08, H / 2, 1.4);
    r.solid(this.X(5.2), FY + 2.4, CZ, 0.08, (H - 2.4) / 2, 1.0);
    for (let i = 0; i < 4; i++) { k.box(this.X(7.2), FY, this.Z(-2.8 + i * 1.5), 1.3, 0.7, 1.1, WOOD_D); k.box(this.X(8.4), FY, this.Z(-2.8 + i * 1.5), 1.1, 0.55, 1.0, WOOD); }
    r.solid(this.X(7.2), FY, this.Z(-1.5), 0.65, 0.35, 2.2);
    // smoke-flavoured board on the south-west wall
    const boardTex = canvasTex(512, 256, (g) => {
      g.fillStyle = '#3a2412'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#ffe8c8'; g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('HOUSE SMOKES', 256, 52);
      g.font = '28px Rajdhani, sans-serif'; g.fillStyle = '#ffb35c';
      g.fillText('oak fish 12', 256, 110); g.fillText('cherry ham 16', 256, 152); g.fillText('apple ribs 14', 256, 194); g.fillText('mesquite 18', 256, 232);
    });
    this.boardTex = boardTex;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2),
      mats.std({ map: boardTex, roughness: 0.8 }));
    board.position.set(this.X(-5), FY + 1.8, this.Z(HD) - 0.1); board.rotation.y = Math.PI; board.name = 'smokehouse-board';
    r.group.add(board);
    r.look(this.X(-5), FY, this.Z(3.8), Math.PI);
  }

  private buildPeople(r: Room) {
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const spots: [number, number, number, boolean][] = [
      [-7.75, -3.6, -Math.PI / 2, true], [-7.75, 1.2, -Math.PI / 2, true], // smokers at the hatches
      [-3.6, 4.67, 0, false], [-1.2, 4.67, 0, false], [1.2, 4.67, 0, false], [3.6, 4.67, 0, false], // counter stools (0.65 m high, feet 0.27 m in front)
      [2.4, 3.2, 0, false], [8.13, 0.2, -Math.PI / 2, false], // queueing + eating
    ];
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]),
      mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'smokehouse-people';
    const cols = [0x8a5a34, 0x5a4632, 0xc02838, 0x3a8a5a, 0x2a4a8a, 0xb85a2a, 0xe8e0cc, 0x4a6a8a];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3, staff: s[3] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (i < 2 ? 'work' : i === 6 ? 'stand' : i % 2 ? 'sitTalk' : 'sit'), look: () => ({ bag: null }) });
  }

  private buildSmoke(r: Room) {
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
    grad.addColorStop(0, 'rgba(210,200,190,0.85)'); grad.addColorStop(0.6, 'rgba(160,150,145,0.35)'); grad.addColorStop(1, 'rgba(140,135,130,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    this.smokeTex = tex;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.smokePos, 3));
    const mat = new THREE.PointsMaterial({ map: tex, size: 1.4, transparent: true, opacity: 0.5, depthWrite: false, color: 0xd8cfc4 });
    this.smokeMat = mat;
    this.smoke = new THREE.Points(geo, mat);
    this.smoke.name = 'smokehouse-smoke'; this.smoke.frustumCulled = false;
    for (let i = 0; i < 48; i++) this.smokeSeed.push(i * 0.61803 % 1);
    r.group.add(this.smoke);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.mode = 'none';
    if (this.room) {
      try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
      for (const d of this.room.doors) { try { this.game.world.removeCollider(d.collider, false); } catch { /* already gone */ } }
    }
    if (this.root) {
      this.game.gfx.scene.remove(this.root);
      const seen = new Set<THREE.BufferGeometry>();
      this.root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); }
      });
      if (this.hang) this.hang.dispose();
      if (this.people) this.people.dispose();
      this.root = null;
    }
    if (this.signMat) this.signMat.dispose();
    if (this.hatchMat) this.hatchMat.dispose();
    if (this.smokeMat) this.smokeMat.dispose();
    if (this.signTex) this.signTex.dispose();
    if (this.boardTex) this.boardTex.dispose();
    if (this.smokeTex) this.smokeTex.dispose();
    this.hint?.remove();
    this.panel?.remove();
    delete (this.game as any).smokehouse;
  }

  private tickRoom(t: number, dt: number) {
    if (this.disposed) return;
    const night = this.game.gfx.night;
    if (this.hatchMat) this.hatchMat.emissiveIntensity = this.open() ? 0.9 + Math.sin(t * 9) * 0.25 + Math.sin(t * 23) * 0.15 : 0.1;
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + night * 0.6;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near) {
      if (this.people) this.people.visible = false;
      if (this.smoke) this.smoke.visible = false;
      return;
    }
    if (this.people) {
      this.people.visible = true;
      for (let i = 0; i < this.pSpot.length; i++) {
        const s = this.pSpot[i];
        const bob = i > 1 && i < 6 ? 0.13 : i === 7 ? 0.03 : 0; // the seats' height
        this.dummy.position.set(s.x, FY + bob, s.z);
        this.dummy.rotation.set(0, s.yaw + Math.sin(t * 0.5 + s.phase) * (i > 1 && i !== 6 ? 0.03 : 0.15), 0);
        this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
        this.people.setMatrixAt(i, this.dummy.matrix);
      }
      this.people.instanceMatrix.needsUpdate = true;
    }
    if (this.smoke) {
      this.smoke.visible = true;
      const zs = [-3.6, -1.2, 1.2, 3.6];
      for (let i = 0; i < 48; i++) {
        const smoker = i % 4, seed = this.smokeSeed[i];
        const age = ((t * 0.35 + seed) % 1);
        this.smokePos[i * 3] = this.X(-9) + 0.15 + Math.sin(t * 1.3 + seed * 9 + age * 6) * (0.15 + age * 0.7);
        this.smokePos[i * 3 + 1] = FY + 2.4 + age * 2.6;
        this.smokePos[i * 3 + 2] = this.Z(zs[smoker]) + Math.cos(t + seed * 7) * age * 0.5;
      }
      this.smoke.geometry.getAttribute('position').needsUpdate = true;
    }
    void dt;
  }

  private show(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hold = 0; this.step = 0; }
  private startTend() {
    this.mode = 'tend'; this.modeT = 300; this.step = 0; this.pick = 0; this.hold = 0;
    this.seq = Array.from({ length: 6 }, () => Math.floor(Math.random() * 3));
    this.game.bus.emit('toast', { big: 'TENDING SHIFT', small: '6 batches in order - A/D pick heat / smoke / salt, hold E 2 s. Wrong setting resets the hold.' });
    this.show('TENDING SHIFT', this.modeText());
  }
  private startCure() {
    this.mode = 'cure'; this.modeT = 240; this.step = 0; this.hold = 0;
    this.game.bus.emit('toast', { big: 'CURING SHIFT', small: '6 racks in order - hold E for 2 s at each.' });
    this.show('CURING SHIFT', this.modeText());
  }
  private modeText() {
    if (this.mode === 'tend') {
      const want = SETTINGS[this.seq[Math.min(this.step, 5)]];
      return `Batch ${this.step + 1}/6 needs ${want.toUpperCase()}. A/D: ${SETTINGS[this.pick].toUpperCase()} - hold E for 2 s (${Math.ceil(this.modeT)} s left).`;
    }
    return `Rack ${this.step + 1}/6 - hold E for 2 s (${Math.ceil(this.modeT)} s left).`;
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    const n = this.mode === 'tend' ? 6 : 6;
    this.modeT -= dt;
    if (this.mode === 'tend' && inp.pressed('KeyA')) this.pick = (this.pick + 2) % 3;
    if (this.mode === 'tend' && inp.pressed('KeyD')) this.pick = (this.pick + 1) % 3;
    if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.step}/${n} done - no pay` }); this.endMode(); return; }
    const anchor = this.mode === 'tend' ? this.tendPos : this.vatPos;
    if (this.dist(anchor.x, anchor.z) > 3.0) { this.game.bus.emit('toast', { big: 'SHIFT', small: 'Stay at the station!' }); this.endMode(); return; }
    const wantOk = this.mode === 'cure' || this.pick === this.seq[this.step];
    if (inp.down('KeyE') && wantOk) {
      this.hold += dt;
      if (this.hold >= 2) {
        this.hold = 0; this.step++;
        if (this.step >= n) {
          const amt = this.mode === 'tend' ? 150 + Math.floor(Math.random() * 151) : 120 + Math.floor(Math.random() * 131);
          this.pay(amt, this.mode === 'tend' ? 'tending shift' : 'curing shift');
          this.game.bus.emit('toast', { big: this.mode === 'tend' ? 'TENDING DONE' : 'CURING DONE', small: `${n}/${n} finished - ${amt} dollars` });
          this.endMode(); return;
        }
        this.pick = 0;
      }
    } else {
      if (inp.down('KeyE') && !wantOk && this.hold > 0) {
        this.hold = 0;
        this.game.bus.emit('toast', { big: 'WRONG SETTING', small: `Needs ${SETTINGS[this.seq[this.step]]}, not ${SETTINGS[this.pick]} - hold reset` });
      }
      this.hold = Math.max(0, this.hold - dt * 2);
    }
    this.show(this.mode === 'tend' ? 'TENDING SHIFT' : 'CURING SHIFT', this.modeText());
    this.pFill.style.width = `${Math.min(100, this.hold / 2 * 100)}%`;
  }

  update(dt: number) {
    if (this.disposed) return;
    this.visible = this.room.group.visible;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff8a30' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (this.game.player.vehicle || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'CINDER & SMOKE - CLOSED (11:00-22:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearT = this.dist(this.tendPos.x, this.tendPos.z) < 2.6;
    const nearV = this.dist(this.vatPos.x, this.vatPos.z) < 2.6;
    const nearC = this.dist(this.counterPos.x, this.counterPos.z) < 2.4;
    if (nearT) {
      this.hint.textContent = 'E - Tending shift (6 batches, 150-300 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startTend();
    } else if (nearV) {
      this.hint.textContent = 'E - Curing shift (6 racks, 120-250 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startCure();
    } else if (nearC) {
      this.hint.textContent = this.game.time < this.platterCdUntil ? 'PLATTER - the counter is restocking' : 'E - Smoked platter, 8 dollars (+20 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.platterCdUntil) {
        if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'SMOKED PLATTER', small: 'A platter is 8 dollars' });
        else { this.pay(-8, 'smoked platter'); this.heal(20); this.platterCdUntil = this.game.time + 30; this.game.bus.emit('toast', { big: 'SMOKED PLATTER', small: 'Oak fish, cherry ham, apple ribs. +20 HP' }); }
      }
    } else this.hint.style.opacity = '0';
    void dt;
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
  parts.forEach((g) => g.dispose());
  return geo;
}
