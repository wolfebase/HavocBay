/**
 * S131 - The Tidewater Wedding Chapel: a 20 x 12 m walk-in chapel at block centre (30, -138),
 * north door on the z = -144 wall facing -z. Room / INTERIORS pattern (id 'wedding'), so
 * InteriorLife opens the door and portal-culls the room. Inside: a flower arch over the altar,
 * 12 pews, a flower wall, a cake table, a photo backdrop, a gift table and a honeymoon suite
 * behind a curtained door. DO: E at the gift table for a 50-dollar wedding licence, then E at
 * the altar for a 3-step ceremony (vows, rings, kiss) on a timing bar - success marries the
 * partner, persists it and makes her follow for 10 minutes, and pays 100 dollars; E at the cake
 * for a 10-dollar slice (+20 HP); E at the photographer for a 15-dollar portrait hint blip.
 * Open 09:00-22:00. Procedural only. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = 30, CZ = -138;
const W = 20, D = 12, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const IVORY = 0xf6ecd8, BLUSH = 0xe8b8c0, ROSE = 0xc23a5a, GOLD = 0xd8a838, WOOD = 0x8a5a34, WOOD_D = 0x5e3a20;
const CREAM = 0xf2e6c8, GREEN = 0x3a7a4a, WHITE = 0xf8f4e8, SLATE = 0x3a444c;
const STEPS = ['VOWS', 'RINGS', 'KISS'] as const;
const PARTNER = 'Wren Tidewater';
const HINT_SITES = [{ x: 205, z: 123, name: 'the jewel storefront' }, { x: -41, z: -123, name: 'the gallery' }, { x: 287, z: -205, name: 'the playhouse' }, { x: 123, z: -41, name: 'the tattoo parlour' }];

export class RoomWeddingChapel implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk!: Crowd; private bride!: Crowd; // real people, see docs/COOKBOOK.md R25
  private partnerMesh!: THREE.Mesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; seated: boolean }[] = [];
  private altarPos = { x: CX, z: CZ + 3.2 };
  private giftPos = { x: CX + 7, z: CZ - 3.5 };
  private cakePos = { x: CX - 7, z: CZ + 3.5 };
  private photoPos = { x: CX + 5, z: CZ - 2.2 };
  private mode = false;
  private step = 0;
  private sweep = 0;
  private sweepDir = 1;
  private hold = 0;
  private missT = 0;
  private misses = 0;
  private hasLicence = false;
  private married = false;
  private followUntil = 0;
  private partnerX = CX;
  private partnerZ = CZ + 3.2;
  private cakeCdUntil = 0;
  private ceremonyCdUntil = 0;
  private hintUntil = 0;
  private hintTarget = HINT_SITES[0];
  private dayIndex = 0;
  private prevTod = -1;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).wedding = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(46,20,30,.95);border:1px solid #e8a8bc;border-radius:10px;padding:12px 16px;color:#ffe9f0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(226,90,130,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #e8a8bc;border-radius:8px;overflow:hidden;background:linear-gradient(90deg,#3a1622 0 42%,#2ab05a 42% 58%,#3a1622 58% 100%)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    try {
      const saved = JSON.parse(localStorage.getItem('havocbay-marriage') ?? 'null') as { partner?: string; day?: number } | null;
      if (saved && saved.partner === PARTNER) this.married = true;
    } catch { /* storage unavailable */ }
    this.build();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, guests: this.pSpot.length, married: this.married, following: this.game.time < this.followUntil, licence: this.hasLicence, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const root = new THREE.Group(); root.name = 'wedding-root'; this.game.gfx.scene.add(root);
    const r = new Room('Wedding', this.game.world, root, 0xffe0c8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? IVORY : BLUSH, 0, 0, 4);
    // south wall (altar end) and side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, IVORY); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, IVORY); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall with a 2.4 m door gap at x = CX
    k.box(this.X(-5.7), FY, this.Z(-HD), 7.2, H, 0.15, IVORY); k.box(this.X(5.7), FY, this.Z(-HD), 7.2, H, 0.15, IVORY);
    k.box(CX, FY + 2.65, this.Z(-HD), 2.6, H - 2.65, 0.15, IVORY);
    r.solid(this.X(-5.7), FY, this.Z(-HD), 3.6, H / 2, 0.08); r.solid(this.X(5.7), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(CX, FY + 2.65, this.Z(-HD), 1.3, (H - 2.65) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffe0c8, 'wedding-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6ecd8, true);
    for (const u of [-7, -2.5, 2.5, 7]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, GOLD, 4.5);
    r.pendant(CX, FY + H, CZ + 3.2, 0.9, GOLD, 4.2);
    this.buildAltar(k, r);
    this.buildPews(k, r);
    this.buildTables(k, r);
    this.buildSuite(k, r);
    this.buildPeople(r);
    this.buildPartner(root);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.65, doorMaterial(), ROSE);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.photoPos.x, y: FY, z: this.photoPos.z, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD, 0, 1.2); }
    roomShell(r, ex, 0xf6ecd8, false, 4);
    ex.flush(r.ext, 'wedding-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#2a1020'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff7aa8'; g.shadowBlur = 16; g.fillStyle = '#ffe9f0'; g.fillText('TIDEWATER WEDDING CHAPEL', 380, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(13, 1.5), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'wedding-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildAltar(k: DressKit, r: Room) {
    // raised dais, altar table and flower arch
    k.box(CX, FY, this.Z(4.6), 8, 0.18, 1.8, BLUSH, 0, 0, 4); r.solid(CX, FY, this.Z(4.6), 4, 0.09, 0.9);
    k.box(CX, FY + 0.18, this.Z(4.9), 3.6, 1.05, 0.8, WHITE); k.box(CX, FY + 1.23, this.Z(4.9), 3.8, 0.05, 0.9, ROSE);
    r.solid(CX, FY + 0.18, this.Z(4.9), 1.8, 0.52, 0.4);
    for (const s of [-1, 1]) {
      k.prism(this.X(s * 2.5), FY + 0.18, this.Z(4.6), 0.14, 2.4, GOLD, 6, 0.6);
      k.box(this.X(s * 2.5), FY + 0.18 + 2.4, this.Z(4.6), 0.3, 0.08, 0.3, ROSE, 0, 0.8);
    }
    k.box(CX, FY + 0.18 + 2.4, this.Z(4.6), 5.4, 0.12, 0.12, GOLD, 0, 0.6);
    r.lamp(CX, FY + 2.2, this.Z(4.6), 4.5);
    r.look(this.X(-3.4), FY, this.Z(3.6), 0.5); r.look(this.X(3.4), FY, this.Z(3.6), -0.5);
    r.seat(CX, FY + 0.18, this.Z(3.2), Math.PI);
  }

  private buildPews(k: DressKit, r: Room) {
    const geo = new THREE.BoxGeometry(2.3, 0.42, 0.55);
    const mesh = new THREE.InstancedMesh(geo, mats.std({ roughness: 0.8 }), 12);
    mesh.name = 'wedding-pews';
    let idx = 0;
    for (const sx of [-3.4, 3.4]) for (let row = 0; row < 6; row++) {
      const x = this.X(sx), z = this.Z(-2.4 + row * 1.35);
      this.dummy.position.set(x, FY + 0.21, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(idx++, this.dummy.matrix);
      mesh.setColorAt(idx - 1, this.col.setHex(row % 2 ? 0x8a2a44 : 0xa83a58));
      k.box(x, FY + 0.45, z - 0.32, 2.3, 0.85, 0.06, 0x8a2a44);
      r.solid(x, FY, z, 1.15, 0.3, 0.3);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    r.group.add(mesh);
    // flower wall on the west wall
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4 + i * 1.6);
      k.lump(this.X(-9.6), FY + 1.2, z, 0.35, 0.35, 0.35, GREEN, 0, 0.2);
      k.lump(this.X(-9.6), FY + 1.55, z, 0.2, 0.18, 0.2, ROSE, 0, 0.5);
      k.lump(this.X(-9.6), FY + 1.2, z + 0.45, 0.18, 0.16, 0.18, WHITE, 0, 0.5);
      k.lump(this.X(-9.6), FY + 1.2, z - 0.45, 0.18, 0.16, 0.18, BLUSH, 0, 0.5);
    }
    r.look(this.X(-8.2), FY, this.Z(0), Math.PI / 2);
  }

  private buildTables(k: DressKit, r: Room) {
    // gift table (east, north) with stacked gifts
    const g = this.giftPos;
    k.box(g.x, FY, g.z, 3.2, 0.95, 1.1, WOOD); k.box(g.x, FY + 0.95, g.z, 3.3, 0.05, 1.2, WHITE);
    for (let i = 0; i < 4; i++) k.box(g.x - 1.2 + i * 0.8, FY + 1.0, g.z, 0.55, 0.32, 0.55, [ROSE, GOLD, BLUSH, GREEN][i], 0, 0.3);
    r.solid(g.x, FY, g.z, 1.6, 0.47, 0.55); r.lamp(g.x, FY + 2.1, g.z, 3.0);
    // cake table (west, south) with a tiered cake
    const c = this.cakePos;
    k.box(c.x, FY, c.z, 3.4, 0.95, 1.1, WOOD_D); k.box(c.x, FY + 0.95, c.z, 3.5, 0.05, 1.2, WHITE);
    k.box(c.x, FY + 1.0, c.z, 1.2, 0.3, 1.2, WHITE); k.box(c.x, FY + 1.3, c.z, 0.8, 0.25, 0.8, BLUSH); k.box(c.x, FY + 1.55, c.z, 0.45, 0.2, 0.45, WHITE);
    k.prism(c.x, FY + 1.75, c.z, 0.04, 0.35, GOLD, 5, 1.4);
    r.solid(c.x, FY, c.z, 1.7, 0.47, 0.55); r.lamp(c.x, FY + 2.1, c.z, 3.2);
    // photo backdrop board and photographer tripod
    k.box(this.X(7.4), FY, this.Z(-1.4), 0.1, 2.6, 3.4, SLATE); k.box(this.X(7.3), FY + 2.6, this.Z(-1.4), 3.6, 0.08, 0.12, GOLD, 0, 0.8);
    r.solid(this.X(7.4), FY, this.Z(-1.4), 0.06, 1.3, 1.7);
    k.prism(this.photoPos.x, FY, this.photoPos.z, 0.08, 1.3, 0x222222, 5);
    k.lump(this.photoPos.x, FY + 1.35, this.photoPos.z, 0.18, 0.14, 0.18, 0x111111, 0, 0.4);
    r.lamp(this.photoPos.x, FY + 2.4, this.photoPos.z, 3.0);
  }

  private buildSuite(k: DressKit, r: Room) {
    // honeymoon partition at the east end with a curtained gap at z = CZ + 2.5
    k.box(this.X(7.2), FY, this.Z(0.5), 0.12, H, 1.6, IVORY); k.box(this.X(7.2), FY, this.Z(4.6), 0.12, H, 3.6, IVORY);
    k.box(this.X(7.2), FY + 2.3, this.Z(2.5), 0.12, H - 2.3, 1.1, IVORY);
    r.solid(this.X(7.2), FY, this.Z(0.5), 0.06, H / 2, 0.8); r.solid(this.X(7.2), FY, this.Z(4.6), 0.06, H / 2, 1.8);
    r.solid(this.X(7.2), FY + 2.3, this.Z(2.5), 0.06, (H - 2.3) / 2, 0.55);
    k.box(this.X(7.2), FY, this.Z(2.5), 1.0, 2.3, 1.1, ROSE, 0, 0.6); // curtain
    // bed, nightstand and heart lamp inside
    k.box(this.X(8.8), FY, this.Z(4.6), 2.4, 0.45, 1.8, WOOD_D); k.box(this.X(8.8), FY + 0.45, this.Z(4.6), 2.3, 0.25, 1.7, WHITE);
    k.lump(this.X(8.8), FY + 0.7, this.Z(3.9), 0.5, 0.18, 0.3, BLUSH, 0, 0.3);
    k.box(this.X(8.8), FY, this.Z(5.6), 0.8, 0.7, 0.6, WOOD);
    r.solid(this.X(8.8), FY, this.Z(4.6), 1.2, 0.22, 0.9);
    r.lamp(this.X(8.8), FY + 1.9, this.Z(4.6), 2.6);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number, boolean][] = [
      [-1.5, 4.2, Math.PI, true], [1.5, 4.2, Math.PI, true],
      [-3.7, -2.08, 0, true], [3.2, -2.08, 0, true], // in the pews, looking at the altar: the spot is where their feet are
      [-3.1, 0.62, 0, false], [3.7, 0.62, 0, false], [-3.7, 3.32, 0, false], [3.2, 3.32, 0, false],
      [-6.0, 2.6, 0, false], [6.6, -2.5, Math.PI, false], // at the cake, at the gifts
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]), mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'wedding-people';
    const cols = [0x2a2a2e, 0x2a2a2e, 0xe8b8c0, 0x2a2a2e, 0x3a6ab8, 0xc02838, 0x6b4a2a, 0x2f8a6b, 0xb85a2a, 0x9a5a28];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.27, seated: s[3] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'business', { trial: true, owner: r.group, act: (i) => i > 1 && i < 8 ? i === 4 ? 'sitTalk' : 'sit' : i < 2 ? 'stand' : 'talk', look: (i) => i < 2 ? { top: 0xffffff, jacket: 0x2a2a2e, bottom: 0x2a2a2e, dress: false, tie: 'bow' } : i < 8 ? { dress: false } : {} });
    // flower heads: one instanced draw along the arch and flower wall
    const flowerPos: [number, number, number][] = [];
    for (let i = 0; i <= 10; i++) flowerPos.push([this.X(-2.5 + i * 0.5), FY + 2.55 + Math.sin(i / 10 * Math.PI) * 0.25, this.Z(4.6)]);
    for (let i = 0; i < 8; i++) flowerPos.push([this.X(-9.7), FY + 0.9 + i * 0.28, this.Z(-4 + (i % 6) * 1.6)]);
    const flowers = new THREE.InstancedMesh(new THREE.SphereGeometry(0.11, 8, 6), mats.std({ roughness: 0.6 }), flowerPos.length);
    flowers.name = 'wedding-flowers';
    flowerPos.forEach((p, i) => {
      this.dummy.position.set(p[0], p[1], p[2]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      flowers.setMatrixAt(i, this.dummy.matrix);
      flowers.setColorAt(i, this.col.setHex([ROSE, WHITE, BLUSH, GOLD][i % 4]));
    });
    flowers.instanceMatrix.needsUpdate = true;
    if (flowers.instanceColor) flowers.instanceColor.needsUpdate = true;
    r.group.add(flowers);
  }

  private buildPartner(root: THREE.Group) {
    const body = new THREE.CylinderGeometry(0.24, 0.42, 1.45, 10);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.95, 0);
    const geo = mergeGeo([body, head]);
    const mat = mats.std({ vertexColors: true, roughness: 0.65 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'wedding-partner'; mesh.castShadow = true;
    mesh.position.set(this.partnerX, FY, this.partnerZ);
    mesh.rotation.y = Math.PI;
    root.add(mesh); this.partnerMesh = mesh;
    this.bride = dressPeople([mesh], 'casual', { trial: true, owner: root, fixed: true, women: 1, look: () => ({ dress: true, top: 0xffffff, jacket: null, hat: null, sleeves: 'none', shoes: 0xf4f0e6 }) });
  }

  private tickRoom(t: number, dt: number) {
    void dt;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near || !this.people) { if (this.people) this.people.visible = false; return; }
    this.people.visible = true; const real = this.folk.ready;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const seated = i >= 2 && i <= 7;
      const bob = seated ? 0 : Math.sin(t * 0.9 + s.phase) * 0.025;
      this.dummy.position.set(s.x, real ? FY + (seated ? -0.08 : i < 2 ? 0.18 : 0) : FY + 0.675 + bob - (seated ? 0.55 : 0), s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * (seated ? 0.7 : 0.45) + s.phase) * (real ? 0 : 0.18), Math.sin(t * 2.1 + s.phase) * 0.04);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private endCeremony() { this.mode = false; this.panel.style.display = 'none'; this.hold = 0; this.missT = 0; this.misses = 0; this.step = 0; }
  private startCeremony() {
    this.mode = true; this.step = 0; this.sweep = 0; this.sweepDir = 1; this.hold = 0; this.missT = 0; this.misses = 0;
    this.toast('THE CEREMONY', 'Hold E in the green zone for VOWS, then RINGS, then KISS. 3 misses end it.');
    this.pTitle.textContent = 'THE CEREMONY'; this.pBar.style.display = '';
    this.panel.style.display = 'block';
  }
  private updateCeremony(dt: number) {
    if (this.dist(this.altarPos.x, this.altarPos.z) > 3.5 || this.game.player.vehicle) { this.toast('CEREMONY', 'You stepped away from the altar'); this.endCeremony(); return; }
    this.sweep += this.sweepDir * dt * 1.15;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; } else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pFill.style.width = `${(this.sweep * 100).toFixed(1)}%`;
    const inp = this.game.input;
    const inGreen = this.sweep >= 0.42 && this.sweep <= 0.58;
    if (inp.down('KeyE') && inGreen) {
      this.missT = 0;
      this.hold += dt;
      if (this.hold >= 0.5) {
        this.hold = 0; this.step++;
        this.toast(STEPS[this.step - 1], this.step >= 3 ? 'I do. And I do too.' : 'One more, then the rings.');
        if (this.step >= 3) {
          this.endCeremony();
          this.married = true; this.followUntil = this.game.time + 600;
          try { localStorage.setItem('havocbay-marriage', JSON.stringify({ partner: PARTNER, day: this.dayIndex })); } catch { /* storage unavailable */ }
          this.pay(100, 'wedding');
          this.game.shake += 0.05;
          this.toast('MARRIED', `${PARTNER} will follow you for 10 minutes. +100 dollars`);
          return;
        }
      }
    } else {
      this.hold = Math.max(0, this.hold - dt * 2);
      if (inp.down('KeyE') && !inGreen) {
        this.missT += dt;
        if (this.missT >= 0.4) {
          this.missT = 0; this.misses++;
          if (this.misses >= 3) {
            this.ceremonyCdUntil = this.game.time + 600;
            this.endCeremony();
            this.toast('CEREMONY FAILED', 'Three misses - try again in 10 minutes');
            return;
          }
          this.toast('MISSED', `${STEPS[this.step]} - hold E only in the green (${this.misses}/3 misses)`);
        }
      } else this.missT = 0;
    }
    this.pBody.textContent = `${STEPS[this.step]} - hold E in the green (${this.misses}/3 misses).`;
  }

  private updatePartner(dt: number) {
    const mesh = this.partnerMesh; if (!mesh) return;
    const following = this.game.time < this.followUntil && !this.game.player.vehicle;
    if (following) {
      const p = this.game.player.position;
      const dx = p.x - this.partnerX, dz = p.z - this.partnerZ, d = Math.hypot(dx, dz);
      if (d > 3.6) {
        const stepLen = Math.min(d - 3.6, 4.2 * dt);
        this.partnerX += (dx / d) * stepLen; this.partnerZ += (dz / d) * stepLen;
        mesh.rotation.y = Math.atan2(dx, dz);
      } else mesh.rotation.y = Math.atan2(dx, dz);
      mesh.visible = true;
    } else {
      if (this.partnerX !== CX || this.partnerZ !== CZ + 3.2) {
        const dx = CX - this.partnerX, dz = (CZ + 3.2) - this.partnerZ, d = Math.hypot(dx, dz);
        if (d > 0.1) { const s = Math.min(d, 3.5 * dt); this.partnerX += (dx / d) * s; this.partnerZ += (dz / d) * s; mesh.rotation.y = Math.atan2(dx, dz); }
        else mesh.rotation.y = Math.PI;
      }
      mesh.visible = this.visible;
    }
    mesh.position.set(this.partnerX, FY + 0.675 + Math.sin(this.game.time * 2.2) * 0.012, this.partnerZ);
  }

  update(dt: number) {
    this.visible = this.room?.group.visible ?? false;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) this.dayIndex++;
    this.prevTod = tod;
    if (this.signMat) this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.6;
    if (this.mode) { this.updateCeremony(dt); this.updatePartner(dt); return; }
    this.updatePartner(dt);
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff7aa8' });
    if (this.game.time < this.hintUntil && Math.hypot(this.game.player.position.x - this.hintTarget.x, this.game.player.position.z - this.hintTarget.z) < 600)
      this.game.frameBlips.push({ x: this.hintTarget.x, z: this.hintTarget.z, color: '#ffd76a', size: 2 });
    if (this.game.player.vehicle || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER WEDDING CHAPEL - CLOSED (09:00-22:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearAltar = this.dist(this.altarPos.x, this.altarPos.z) < 2.6;
    const nearGift = this.dist(this.giftPos.x, this.giftPos.z) < 2.4;
    const nearCake = this.dist(this.cakePos.x, this.cakePos.z) < 2.4;
    const nearPhoto = this.dist(this.photoPos.x, this.photoPos.z) < 2.4;
    if (nearAltar) {
      if (this.married) this.hint.textContent = `WED TO ${PARTNER.toUpperCase()} - the altar is yours`;
      else if (this.game.time < this.ceremonyCdUntil) this.hint.textContent = 'CEREMONY ON COOL-DOWN (10 min)';
      else if (!this.hasLicence) this.hint.textContent = 'E - Marry Wren (50-dollar licence first, at the gift table)';
      else this.hint.textContent = 'E - Begin the ceremony (VOWS, RINGS, KISS)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && !this.married && this.hasLicence && this.game.time >= this.ceremonyCdUntil) this.startCeremony();
      else if (this.game.input.pressed('KeyE') && !this.hasLicence) this.toast('LICENCE FIRST', 'Buy the 50-dollar wedding licence at the gift table');
    } else if (nearGift) {
      this.hint.textContent = this.hasLicence ? 'LICENCE IN HAND - head to the altar' : 'E - Wedding licence, 50 dollars';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && !this.hasLicence) {
        if (this.game.player.cash < 50) this.toast('LICENCE', 'A licence is 50 dollars');
        else { this.pay(-50, 'wedding licence'); this.hasLicence = true; this.toast('LICENCE SIGNED', 'Now press E at the altar'); }
      }
    } else if (nearCake) {
      this.hint.textContent = this.game.time < this.cakeCdUntil ? 'THE CAKE IS BEING SLICED' : 'E - Cake slice, 10 dollars (+20 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.cakeCdUntil) {
        if (this.game.player.cash < 10) this.toast('CAKE', 'A slice is 10 dollars');
        else { this.pay(-10, 'cake slice'); this.heal(20); this.cakeCdUntil = this.game.time + 30; this.toast('CAKE SLICE', 'Vanilla, top tier. +20 HP'); }
      }
    } else if (nearPhoto) {
      this.hint.textContent = 'E - Posed portrait, 15 dollars (job hint)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) {
        if (this.game.player.cash < 15) this.toast('PORTRAIT', 'A portrait is 15 dollars');
        else {
          this.pay(-15, 'portrait');
          this.hintTarget = HINT_SITES[Math.floor(Math.random() * HINT_SITES.length)];
          this.hintUntil = this.game.time + 600;
          this.toast('PORTRAIT TAKEN', `Hint blip: ${this.hintTarget.name} (10 min)`);
        }
      }
    } else this.hint.style.opacity = '0';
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
