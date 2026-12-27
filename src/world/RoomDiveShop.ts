/**
 * S3283 - Sunset Shore dive shop: stucco front, coral tank rack and a lettered
 * neon DIVE sign over the front door at block centre (-287, 287). The fun is:
 * the air is a rival - every shell you take costs breath, so you push your
 * luck against your own lungs. The Breath Run (PAY.petty at the gear bench)
 * starts a 120-second dive: shells while the gauge is above half are free,
 * a shell below half costs 10 s of air, and 4 shells pay PAY.job. Shell
 * picks are tap offers. Keepers: rental counter, repair bench, dive buddy
 * and the shell bed at (-287, 620) (W/S depth, 3-minute rental air).
 * Open 08:00-19:00.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel, dropInteriors } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { mats } from '../render/Mats';
import { canvasTex } from './Materials';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Player } from '../entities/Player';
import { waterHeight } from '../entities/Boat';

const CX = -287, CZ = 287;
const W = 18, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const SAND = { x: -287, z: 620 }; // shell bed south in the bay
const RENT_PRICE = 20, RENT_TIME = 600, AIR_TIME = 180, MAX_DEPTH = 8.5, BREATH_TIME = 120;
const RENT = { x: CX + 6.6, z: CZ + 3.4 }; // rental counter, south-east
const BENCH = { x: CX - 6.4, z: CZ - 3.4 }; // repair bench / gear bench, north-west
const CHART = { x: CX + 6.4, z: CZ - 4.2 }; // chart wall spot
const TEAL = 0x0f8a8a, DEEP = 0x0a3d4d, WOOD2 = 0x7d5432, CORAL = 0xff6a4a, YEL = 0xffd23f, WHITE = 0xeef4f6;

interface Shell { x: number; y: number; z: number; taken: boolean; value: number; }

export class RoomDiveShop implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private room!: Room;
  private root = new THREE.Group();
  private disposed = false;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private chartMat!: THREE.MeshStandardMaterial;
  private breathMat!: THREE.MeshStandardMaterial;
  private gaugeFill!: THREE.Mesh;
  private people: { m: CharacterModel; x: number; z: number; yaw: number; ph: number; kind: string }[] = [];
  private racks!: THREE.InstancedMesh;
  private tanks!: THREE.InstancedMesh;
  private shells: Shell[] = [];
  private shellMesh!: THREE.InstancedMesh;
  private shellKey = -1;
  private breathRun = false;
  private breathLeft = 0;
  private rentalUntil = -1;
  private air = AIR_TIME;
  private diveDepth = 0;
  private diving = false;
  private repair = 0; // 0 idle, 1..3 hits needed
  private repairLeft = 0;
  private repairGood = 0;
  private repairPos = 0;
  private repairDir = 1;
  private loaded = 0;
  private visible = false;
  private lastBody = '';
  private lastHint = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e8ff' };
  private buddy: CharacterModel | null = null;
  private buddyUntil = -1;
  private buddyNear = false;

  constructor(private game: Game) {
    (game as any).diveshop = this;
    this.root.name = 'diveshop-root';
    const bc = game.hud.region('bc');
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#c8f4ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    bc.appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'width:440px;max-width:92vw;background:rgba(6,30,38,.92);border:1px solid #0f8a8a;border-radius:10px;padding:12px 16px;color:#dffaff;font-family:Rajdhani,sans-serif;display:none;box-shadow:0 0 26px rgba(15,138,138,.3)';
    const mk = (css: string) => { const e = document.createElement('div'); e.style.cssText = css; return e; };
    this.pTitle = mk('font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8e0;text-align:center');
    this.pBody = mk('font-size:16px;text-align:center;margin-top:4px;min-height:22px');
    this.pFill = mk('height:100%;width:100%;background:linear-gradient(90deg,#0f8a8a,#ffd23f)');
    this.pMark = mk('position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff');
    const bar = mk('position:relative;height:14px;margin-top:10px;background:#08222a;border:1px solid #0f8a8a;border-radius:7px;overflow:hidden');
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    bc.appendChild(this.panel);
    // One unique emissive material for the air gauge and every shell: they pulse together as the dive deepens.
    this.breathMat = mats.unique({ color: 0xffe9f2, emissive: 0xff7ab0, emissiveIntensity: 1.2, roughness: 0.3 });
    this.build();
    this.buildShells();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      customers: this.people.length, diving: this.diving, rental: this.game.time < this.rentalUntil,
      air: Math.max(0, Math.round(this.air)), depth: +this.diveDepth.toFixed(1),
      shells: this.shells.filter((s) => !s.taken).length, repair: this.repair, loaded: this.loaded,
      buddy: !!this.buddy, buddyNear: this.buddyNear, tod: +this.game.gfx.timeOfDay.toFixed(2),
      breath: this.breathRun, breathLeft: Math.max(0, Math.round(this.breathLeft)), shellsTaken: this.shells.filter((s) => s.taken).length,
      boats: Array.isArray((this.game as any).boats?.boats) && (this.game as any).boats.boats.length > 0,
    };
  }

  busy() { return this.diving || this.repair > 0 || !!this.buddy || this.breathRun; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private raining() { const w = (this.game as any).weather; return w?.raining === true || w?.name === 'rain' || w?.name === 'storm' || (typeof w?.cur?.rain === 'number' && w.cur.rain > 0.3); }
  private setHint(s: string) {
    if (s === this.lastHint || !this.hint) return;
    this.lastHint = s; this.hint.textContent = s; this.hint.style.display = s ? '' : 'none';
  }
  private showPanel(title: string, body: string) {
    if (body !== this.lastBody) { this.lastBody = body; this.pTitle.textContent = title; this.pBody.textContent = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }

  private build() {
    this.game.gfx.scene.add(this.root);
    const r = new Room('Diveshop', this.game.world, this.root, 0x35e8ff);
    this.room = r;
    const k = r.kit;
    // boardwalk floor: planks running north-south, wet sheen
    for (let i = 0; i < 30; i++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, CZ, 0.56, 0.06, D, (i % 2) ? 0x8a6a48 : 0x755a3a, 0, 0.35);
    // front wall: stucco dive front (4.2 m door gap, lintel above) with a coral band
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.55), FY, this.Z(-HD), 6.9, H, 0.15, 0xe6d9c0);
      r.solid(this.X(s * 5.55), FY, this.Z(-HD), 3.45, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 4.2, H - 2.6, 0.15, 0xe6d9c0);
    k.box(CX, FY + 2.32, this.Z(-HD) - 0.04, W - 0.2, 0.28, 0.1, CORAL, 0, 0.4);
    r.solid(CX, FY + 2.6, this.Z(-HD), 2.1, (H - 2.6) / 2, 0.08);
    // teal strip lamps under the lintel + along the south wall (glow at dusk)
    for (const u of [-1.6, 1.6]) { k.box(this.X(u), FY + H - 0.06, this.Z(-HD + 0.14), 3.0, 0.04, 0.12, 0x35e8ff, 0, 2.2); r.lamp(this.X(u), FY + H - 0.2, this.Z(-HD + 0.5), 4.5); }
    for (const s of [-1, 1]) k.box(this.X(s * 4.5), FY + H - 0.06, this.Z(HD - 0.14), 3.6, 0.04, 0.12, 0x35e8ff, 0, 2.2);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xdcc9a8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * HW / 2), FY, this.Z(HD), HW, H, 0.15, 0xe6d9c0);
      r.solid(this.X(s * HW / 2), FY, this.Z(HD), HW / 2, H / 2, 0.08);
    }
    // windows on the south wall
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.5), FY, this.Z(HD) - 0.05, 3.6, 1.05, 0.05, 0x7fe8e0, 0, 1.2);
      r.window(this.X(s * 4.5), FY + 1.8, this.Z(HD), 0, 1, 1.8);
      pane(r.ext, this.X(s * 4.5), FY + 1.05, this.Z(HD), 3.6, 1.5, 0.03, 'dive-glass');
      r.impostor(glowPanel(this.X(s * 4.5), FY + 1.05, this.Z(HD) + 0.25, 3.6, 1.5, 0.02, 0x2aa8c4, 'dive-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xe8f2f4, true);
    for (const u of [-6, -2, 2, 6]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, 0], [0, -4], [3, 4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, DEEP, 3.4);
    // ---- 8 wetsuit racks on the west wall (one InstancedMesh) ----
    const rackGeo = mergeGeometries([
      new THREE.BoxGeometry(0.08, 1.9, 0.5).translate(0, 0.95, 0),
      new THREE.BoxGeometry(0.5, 0.08, 0.08).translate(0, 1.85, 0),
      new THREE.BoxGeometry(0.55, 0.85, 0.06).translate(0, 1.15, 0),
      new THREE.BoxGeometry(0.55, 0.12, 0.08).translate(0, 0.55, 0.12),
    ])!;
    this.racks = new THREE.InstancedMesh(rackGeo, mats.std({ roughness: 0.7, metalness: 0.2 }), 8);
    const dummy = new THREE.Object3D();
    const suitCols = [0x14181c, 0x1a4a5a, 0x6a2a1a, 0x1a3a1a, 0x3a2a5a, 0x222222, 0x0f6a6a, 0x5a3a1a];
    for (let i = 0; i < 8; i++) { dummy.position.set(this.X(-8.55), FY, this.Z(-4.5 + i * 1.28)); dummy.rotation.y = Math.PI / 2; dummy.scale.setScalar(1); dummy.updateMatrix(); this.racks.setMatrixAt(i, dummy.matrix); this.racks.setColorAt(i, new THREE.Color(suitCols[i])); r.solid(this.X(-8.55), FY, this.Z(-4.5 + i * 1.28), 0.06, 0.95, 0.35); }
    this.racks.instanceMatrix.needsUpdate = true; this.racks.name = 'dive-racks'; r.group.add(this.racks);
    // ---- tank rack on the east wall: frame bars + 6 real cylinders (one InstancedMesh) ----
    for (const y of [FY + 0.45, FY + 1.25]) k.box(this.X(8.62), y, CZ, 0.1, 0.08, 8.4, 0x39434e, 0, 0.2);
    for (const v of [-4.2, 3.8]) k.box(this.X(8.62), FY, this.Z(v), 0.1, 1.5, 0.1, 0x39434e, 0, 0.2);
    const tankGeo = mergeGeometries([
      new THREE.CylinderGeometry(0.19, 0.19, 1.25, 10).translate(0, 0.65, 0),
      new THREE.SphereGeometry(0.19, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.27, 0),
      new THREE.CylinderGeometry(0.07, 0.07, 0.18, 8).translate(0, 1.5, 0),
      new THREE.BoxGeometry(0.5, 0.06, 0.5).translate(0, 0.03, 0),
    ])!;
    this.tanks = new THREE.InstancedMesh(tankGeo, mats.std({ roughness: 0.25, metalness: 0.75 }), 6);
    const tankCols = [0xff6a4a, 0xff8a5a, 0xff6a4a, 0xffd23f, 0xff6a4a, 0x35c1c9]; // coral tank rack
    for (let i = 0; i < 6; i++) { dummy.position.set(this.X(8.35), FY, this.Z(-4 + i * 1.6)); dummy.rotation.y = 0; dummy.scale.setScalar(1); dummy.updateMatrix(); this.tanks.setMatrixAt(i, dummy.matrix); this.tanks.setColorAt(i, new THREE.Color(tankCols[i])); k.lump(this.X(8.35), FY + 1.68, this.Z(-4 + i * 1.6), 0.1, 0.06, 0.1, 0x9ae8ff, 0, 1.6); }
    this.tanks.instanceMatrix.needsUpdate = true; this.tanks.name = 'dive-tanks'; r.group.add(this.tanks);
    // ---- repair bench (north-west) + tool wall + gear-bench desk prop ----
    k.box(BENCH.x, FY, BENCH.z, 2.6, 1.0, 1.1, WOOD2); k.box(BENCH.x, FY + 1.0, BENCH.z, 2.8, 0.07, 1.25, 0x9a6a42);
    k.box(BENCH.x - 0.9, FY + 1.1, BENCH.z, 0.3, 0.25, 0.3, 0xd8dde2, 0, 0.5);
    k.box(BENCH.x, FY + 1.1, BENCH.z, 0.4, 0.15, 0.25, CORAL); k.box(BENCH.x + 0.9, FY + 1.1, BENCH.z, 0.35, 0.12, 0.25, YEL);
    for (let i = 0; i < 5; i++) k.box(BENCH.x - 1 + i * 0.5, FY + 2.0, this.Z(-HD + 0.08), 0.3, 0.12, 0.06, [0xd8dde2, 0xffd23f, 0x35c1c9, 0xff6a4a, 0x9ae8ff][i], 0, 0.4);
    r.solid(BENCH.x, FY, BENCH.z, 1.3, 0.5, 0.55); r.look(BENCH.x, FY, BENCH.z + 1.4, 0);
    props.add(r.group, 'desk', { x: BENCH.x, y: FY, z: BENCH.z + 1.7, rotY: Math.PI, text: 'GEAR BENCH', color: TEAL });
    // air gauge on the front wall by the bench: the fill is the same breathMat as the shells
    k.box(BENCH.x + 1.7, FY + 1.85, this.Z(-HD) + 0.08, 0.75, 1.55, 0.08, 0x39434e);
    const gaugeGeo = new THREE.BoxGeometry(0.55, 1.3, 0.06).translate(0, 0.65, 0);
    this.gaugeFill = new THREE.Mesh(gaugeGeo, this.breathMat); this.gaugeFill.position.set(BENCH.x + 1.7, FY + 1.18, this.Z(-HD) + 0.14); this.gaugeFill.name = 'dive-air-gauge'; r.group.add(this.gaugeFill);
    // ---- rental counter (south-east) + rebreather display ----
    k.box(RENT.x, FY, RENT.z, 3.2, 1.05, 1.1, TEAL); k.box(RENT.x, FY + 1.05, RENT.z, 3.4, 0.06, 1.25, WHITE);
    k.box(RENT.x - 0.8, FY + 1.15, RENT.z, 0.5, 0.45, 0.4, 0x9ae8ff, 0, 1.4);
    k.box(RENT.x + 0.8, FY + 1.15, RENT.z, 0.35, 0.3, 0.35, 0x222222);
    r.solid(RENT.x, FY, RENT.z, 1.6, 0.53, 0.55); r.look(RENT.x, FY, RENT.z - 1.4, Math.PI);
    // ---- dive chart wall (north) + wash station (south-west) ----
    const chartTex = canvasTex(512, 320, (g) => {
      g.fillStyle = '#0a3542'; g.fillRect(0, 0, 512, 320);
      g.strokeStyle = '#7fe8e0'; g.lineWidth = 3;
      for (let i = 0; i < 6; i++) { g.beginPath(); g.arc(256, 170, 24 + i * 26, 0, Math.PI * 2); g.stroke(); }
      g.beginPath(); g.moveTo(40, 280); g.bezierCurveTo(160, 180, 340, 230, 480, 90); g.stroke();
      g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(256, 170, 10, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#dffaff'; g.font = 'bold 30px Rajdhani, sans-serif'; g.textAlign = 'center';
      g.fillText('REEF SHELL BED', 256, 52); g.font = 'bold 20px Rajdhani, sans-serif'; g.fillText('DEPTH 8 m - 4 SHELLS', 256, 292);
    });
    k.box(CHART.x, FY + 1.9, this.Z(-HD) + 0.07, 3.6, 2.3, 0.08, 0x39434e);
    this.chartMat = mats.unique({ map: chartTex, emissive: 0xffffff, emissiveIntensity: 0.2, roughness: 0.6 });
    const chart = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 2.1), this.chartMat); chart.position.set(CHART.x, FY + 1.9, this.Z(-HD) + 0.12); chart.name = 'dive-chart'; r.group.add(chart);
    r.look(CHART.x, FY, CHART.z + 1.5, 0);
    k.box(this.X(-6), FY, this.Z(4.4), 2.2, 0.9, 1.0, 0x5a7a8a); k.box(this.X(-6), FY + 0.9, this.Z(4.4), 2.4, 0.06, 1.1, 0xd8dde2);
    k.lump(this.X(-6.6), FY + 0.95, this.Z(4.4), 0.22, 0.12, 0.22, 0x9ae8ff, 0, 1.2);
    r.solid(this.X(-6), FY, this.Z(4.4), 1.1, 0.45, 0.5);
    // centre: fins + mask rack, buoyancy vest lumps, a drying buoy
    for (let i = 0; i < 4; i++) {
      k.box(CX - 2.2 + i * 1.4, FY, CZ, 0.5, 0.5, 0.9, [0xff6a4a, 0x35c1c9, 0xffd23f, 0x9ae8ff][i], 0, 0.4);
      k.box(CX - 2.2 + i * 1.4, FY + 0.5, CZ, 0.35, 0.25, 0.3, 0x222222);
    }
    k.lump(CX, FY, CZ + 2.2, 0.3, 0.3, 0.3, YEL, 0, 0.8);
    r.seat(CX, FY, CZ + 2.2, 0);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.0, 2.5, doorMaterial(), 0x9ae8ff);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: RENT.x, y: FY, z: RENT.z - 1.1, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior: boardwalk deck out the wet-deck front + roof trim
    const ex = new DressKit(256);
    for (let i = 0; i < 18; i++) ex.box(CX - HW + 0.5 + i, 0.05, 279, 0.9, 0.12, 4.2, (i % 2) ? 0x8a6a48 : 0x755a3a, 0, 0.3);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x14444f);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, 0x9ae8ff); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, 0x9ae8ff); }
    roomShell(r, ex, 0x8a7a92, false, 1);
    ex.flush(r.ext, 'diveshop-shell', sharedDressMaterial(), 420, true);
    // front dressing: 6 PropKit props (desk inside + these five, coral barrels on the deck edge)
    props.add(r.ext, 'lamp', { x: CX - 7.5, z: 278.2, color: 0x35e8ff });
    props.add(r.ext, 'stall', { x: CX - 7.5, z: 278.6, rotY: Math.PI, text: 'GEAR', color: 0x35c1c9 });
    props.add(r.ext, 'barrels', { x: CX + 7.6, z: 278.2, color: CORAL });
    props.add(r.ext, 'floodlight', { x: CX + 8.5, z: 278.6, color: 0x35e8ff });
    props.add(r.ext, 'neon', { x: CX, y: 4.3, z: 280.75, rotY: Math.PI, text: 'DIVE', color: 0x35e8ff });
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#06222c'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#35e8ff'; g.shadowBlur = 16; g.fillStyle = '#dffaff'; g.fillText('REEF DIVE SHOP', 320, 42);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.rotation.y = Math.PI; sign.name = 'diveshop-sign'; r.ext.add(sign);
    // people: instructor at the chart, 4 customers at racks / bench / wash
    const defs: [typeof MODELS.man, boolean, number, number, number, string][] = [
      [MODELS.man, false, CHART.x - 0.6, CHART.z + 1.4, Math.PI, 'instructor'],
      [MODELS.woman, true, this.X(-7.8), this.Z(-2.6), Math.PI / 2, 'customer'],
      [MODELS.man, false, this.X(-7.8), this.Z(1.4), Math.PI / 2, 'customer'],
      [MODELS.woman, true, BENCH.x + 1.8, BENCH.z + 1.2, 0.4, 'customer'],
      [MODELS.man, false, this.X(-5.2), this.Z(4.2), -0.6, 'customer'],
    ];
    for (const [def, fem, x, z, yaw, kind] of defs) { const m = new CharacterModel(def); m.applyLook(randomLook('beach', fem, () => 0.2 + this.people.length * 0.13)); m.object.position.set(x, FY, z); m.object.rotation.y = yaw; r.group.add(m.object); m.whenReady.then(() => m.play(kind === 'instructor' ? 'idle' : 'walk', 0)).catch(() => {}); this.people.push({ m, x, z, yaw, ph: this.people.length * 1.7, kind }); }
  }

  private buildShells() {
    const offs: [number, number][] = [[-3.5, -2.5], [2.5, 1.5], [-1, 3.5], [4, -3]];
    for (const [dx, dz] of offs)
      this.shells.push({ x: SAND.x + dx, y: -8.2, z: SAND.z + dz, taken: false, value: 50 + ((Math.abs(dx * 31 + dz * 17) | 0) % 71) });
    // one InstancedMesh for all 4 shells, on the shared breath glow material
    const geo = new THREE.SphereGeometry(0.35, 10, 8, 0, Math.PI * 2, 0, Math.PI / 1.6);
    this.shellMesh = new THREE.InstancedMesh(geo, this.breathMat, this.shells.length);
    this.shellMesh.name = 'dive-shells'; this.shellMesh.frustumCulled = false; this.shellMesh.visible = false;
    this.game.gfx.scene.add(this.shellMesh);
    this.refreshShells();
  }

  private refreshShells() {
    if (!this.shellMesh) return;
    const dummy = new THREE.Object3D();
    for (let i = 0; i < this.shells.length; i++) { const s = this.shells[i]; dummy.position.set(s.x, s.y, s.z); dummy.rotation.set(0, 0, 0); dummy.scale.set(s.taken ? 0 : 1, s.taken ? 0 : 0.7, s.taken ? 0 : 1); dummy.updateMatrix(); this.shellMesh.setMatrixAt(i, dummy.matrix); }
    this.shellMesh.instanceMatrix.needsUpdate = true;
    this.shellMesh.visible = (this.breathRun || this.game.time < this.rentalUntil) && this.shells.some((s) => !s.taken);
  }

  private tickRoom(t: number, dt: number) {
    for (const p of this.people) {
      p.m.object.position.x = p.x + Math.sin(t * 0.4 + p.ph) * 0.25;
      p.m.object.rotation.y = p.yaw + Math.sin(t * 0.5 + p.ph * 2) * 0.12;
    }
    void dt;
  }

  private rent() {
    if (!charge(this.game, RENT_PRICE, 'dive rental')) { this.game.bus.emit('toast', { big: 'REEF DIVE SHOP', small: `Rental costs ${RENT_PRICE} dollars` }); return; }
    this.rentalUntil = this.game.time + RENT_TIME; this.air = AIR_TIME; this.diveDepth = 0;
    for (const s of this.shells) s.taken = false;
    this.shellKey = -1;
    this.game.bus.emit('toast', { big: 'DIVE KIT READY', small: 'Swim to (-287, 620), W/S to dive to 8 m, grab 4 shells' });
  }

  private boatsLinked() { const b = (this.game as any).boats; return Array.isArray(b?.boats) && b.boats.length > 0; }

  private startBreath() {
    if (this.breathRun || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'breath run')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a Breath Run`); return; }
    for (const s of this.shells) s.taken = false;
    this.shellKey = -1; this.breathRun = true; this.breathLeft = BREATH_TIME; this.air = BREATH_TIME; this.diveDepth = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dive-breath-run', text: 'Breath Run - 4 shells in 120 seconds' });
    this.game.bus.emit('toast', { big: 'BREATH RUN', small: `120 s air - free shells above half, 10 s below - 4 pay ${PAY.job} dollars${this.boatsLinked() ? ' - take a boat out' : ''}` });
  }

  private takeBreathShell(i: number) {
    const s = this.shells[i];
    if (!this.breathRun || !s || s.taken) return;
    s.taken = true; this.shellKey = -1;
    const found = this.shells.filter((x) => x.taken).length;
    if (this.breathLeft <= BREATH_TIME / 2) {
      this.breathLeft = Math.max(0, this.breathLeft - 10); this.air = this.breathLeft;
      this.game.bus.emit('toast', { big: 'SHELL -10 s', small: `Low air: ${found}/4 shells - ${Math.ceil(this.breathLeft)} s left` });
    } else this.game.bus.emit('toast', { big: 'SHELL!', small: `Free air above half: ${found}/4 shells - ${Math.ceil(this.breathLeft)} s left` });
    if (found >= 4) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'breath run shells' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dive-breath-run' });
      this.endBreath(true);
    }
  }

  private endBreath(paid: boolean) {
    if (!this.breathRun) return;
    this.breathRun = false; this.diveDepth = 0;
    if (!paid) { for (const s of this.shells) s.taken = false; this.game.bus.emit('mission', { kind: 'fail', id: 'dive-breath-run' }); this.game.bus.emit('toast', { big: 'SURFACED', small: 'Air gone - the shells stayed on the bed. Try again at the bench' }); }
    else this.game.bus.emit('toast', { big: 'BREATH RUN DONE!', small: `Surfaced with 4 shells - +${PAY.job} dollars` });
    this.shellKey = -1;
  }

  private endRental(reason: string) {
    this.rentalUntil = -1; this.diveDepth = 0; this.diving = false;
    this.removeBuddy();
    this.game.bus.emit('toast', { big: 'DIVE ENDED', small: reason });
  }

  private hireBuddy() {
    if (this.buddy || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'dive buddy')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to rent a buddy`); return; }
    const m = new CharacterModel(MODELS.woman); m.applyLook(randomLook('beach', true, () => 0.31));
    m.object.position.set(BENCH.x, FY, BENCH.z + 1.8); m.object.rotation.y = 0; m.object.name = 'dive-buddy';
    this.game.gfx.scene.add(m.object); m.whenReady.then(() => { if (!this.disposed) m.play('walk', 0); }).catch(() => {});
    this.buddy = m; this.buddyUntil = this.game.time + RENT_TIME; this.buddyNear = false;
    this.game.bus.emit('toast', { big: 'BUDDY HIRED', small: `Stay within 4 m and your air drains half as fast - ${PAY.petty} dollars` });
  }

  private removeBuddy() {
    if (!this.buddy) return;
    this.game.gfx.scene.remove(this.buddy.object);
    this.buddy = null; this.buddyNear = false;
  }

  private updateBuddy(dt: number) {
    const b = this.buddy;
    if (!b) { this.buddyNear = false; return; }
    if (this.game.time > this.buddyUntil) { this.removeBuddy(); this.game.bus.emit('toast', { big: 'BUDDY LEFT', small: 'Buddy rental over - hire again at the gear bench' }); return; }
    const p = this.game.player.position;
    const drift = this.raining() ? 1.6 : 1;
    const ang = this.game.time * 0.35;
    const wx = Math.sin(ang) * 2.2 + Math.sin(this.game.time * 0.7) * 1.3 * drift;
    const wz = Math.cos(ang) * 2.2 + Math.cos(this.game.time * 0.55) * 1.1 * drift;
    const dx = p.x + wx - b.object.position.x, dz = p.z + wz - b.object.position.z;
    const dy = (this.diving ? p.y : 0) - b.object.position.y;
    const dist = Math.sqrt(dx * dx + dz * dz + dy * dy);
    this.buddyNear = Math.hypot(p.x - b.object.position.x, p.y - b.object.position.y, p.z - b.object.position.z) <= 4;
    const speed = dist > 0.3 ? Math.min(7.5, Math.max(2.5, dist * 2.2)) : 0;
    if (speed > 0.1) { b.object.position.x += (dx / dist) * speed * dt; b.object.position.z += (dz / dist) * speed * dt; b.object.position.y += (dy / dist) * speed * dt; b.object.rotation.y = Math.atan2(dx, dz); b.locomote(speed); } else b.locomote(0);
    b.update(dt);
  }

  private startRepair() {
    this.repair = 1; this.repairGood = 0; this.repairLeft = 30; this.repairPos = 0.5; this.repairDir = 1;
    this.showPanel('REPAIR BENCH', 'Hit E when the marker is in the green - 3 hits, 2 good to pay');
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dCenter = Math.hypot(p.x - CX, p.z - CZ);
    if (dCenter < 150) this.game.frameBlips.push(this.blip);
    if (this.signMat) this.signMat.emissiveIntensity = 0.5 + this.game.gfx.night * 1.1;
    // Breath Run air is the countdown: it drains wherever you are, shells cost extra below half.
    if (this.breathRun) {
      this.breathLeft -= dt; this.air = Math.max(0, this.breathLeft);
      if (this.breathLeft <= 0) this.endBreath(false);
    }
    // one glow for gauge + shells: deeper dive, faster and brighter pulse
    const depthF = this.diving ? this.diveDepth / MAX_DEPTH : this.breathRun ? 0.3 : 0;
    if (this.breathMat) this.breathMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * (this.diving ? 6 : 2)) * (0.25 + depthF * 0.8);
    if (this.gaugeFill) this.gaugeFill.scale.y = Math.max(0.02, this.breathRun ? this.breathLeft / BREATH_TIME : this.game.time < this.rentalUntil ? Math.max(0, this.air) / AIR_TIME : 1);
    let key = (this.game.time < this.rentalUntil ? 1 : 0) | (this.breathRun ? 2 : 0);
    for (let i = 0; i < this.shells.length; i++) if (this.shells[i].taken) key |= 1 << (2 + i);
    if (key !== this.shellKey) { this.shellKey = key; this.refreshShells(); }
    if (dCenter > 600) { this.setHint(''); return; }
    const sw = (this.game as any).swimming;
    this.diving = (this.breathRun || this.game.time < this.rentalUntil) && !!sw?.swimming && !this.game.player.vehicle && !this.game.dead;
    this.updateBuddy(dt);
    if (this.diving) {
      if (this.game.input.down('KeyS')) this.diveDepth = Math.min(MAX_DEPTH, this.diveDepth + dt * 1.8);
      if (this.game.input.down('KeyW')) this.diveDepth = Math.max(0, this.diveDepth - dt * 1.8);
      const surf = waterHeight(p.x, p.z, this.game.time);
      const body = this.game.player.body.translation();
      this.game.player.body.setTranslation({ x: body.x, y: surf - 1.05 - this.diveDepth + Player.HALF_H + Player.RADIUS, z: body.z }, true);
      this.game.player.position.y = surf - 1.05 - this.diveDepth;
      this.game.player.velocity.y = 0;
      if (!this.breathRun) {
        this.air -= dt * (this.buddyNear ? 0.5 : 1);
        if (this.air <= 0) { this.air = 0; this.endRental('Out of air - rental lost'); }
        else if (this.game.time > this.rentalUntil) this.endRental('Rental expired');
        // rental shells: need real depth, auto-pick
        if (this.diveDepth >= 5) for (const s of this.shells) {
          if (s.taken || Math.hypot(p.x - s.x, p.z - s.z) > 2.2) continue;
          s.taken = true; this.shellKey = -1;
          this.game.bus.emit('cash', { amount: s.value, reason: 'dive shell' });
          this.game.bus.emit('toast', { big: 'SHELL!', small: `+${s.value} dollars - ${this.shells.filter((x) => x.taken).length}/4 found` });
          if (this.shells.every((x) => x.taken)) this.endRental('Shell bed cleared - all 4 shells!');
        }
      }
      const air = this.breathRun ? Math.max(0, Math.ceil(this.breathLeft)) : Math.max(0, Math.ceil(this.air));
      const frac = this.breathRun ? this.breathLeft / BREATH_TIME : this.diveDepth / MAX_DEPTH;
      this.showPanel(this.breathRun ? 'BREATH RUN' : 'FREEDIVING', `Depth ${this.diveDepth.toFixed(1)} m - air ${air} s${this.breathRun ? ` - shells ${this.shells.filter((s) => s.taken).length}/4 - ${this.breathLeft > BREATH_TIME / 2 ? 'free shells' : 'shells cost 10 s'}` : ` - shells ${this.shells.filter((s) => !s.taken).length} left${this.raining() ? ' - RAIN' : ''}`}`);
      this.pFill.style.width = `${frac * 100}%`; this.pMark.style.left = `${this.breathRun ? 50 : frac * 100}%`;
    } else if (this.breathRun) {
      this.showPanel('BREATH RUN', `Air ${Math.max(0, Math.ceil(this.breathLeft))} s - shells ${this.shells.filter((s) => s.taken).length}/4 - swim to (-287, 620) and dive`);
      this.pFill.style.width = `${(this.breathLeft / BREATH_TIME) * 100}%`; this.pMark.style.left = '50%';
    } else if (this.repair === 0) this.hidePanel();
    // repair minigame (hits still on the E key, as before)
    if (this.repair > 0) {
      this.repairLeft -= dt; this.repairPos += this.repairDir * dt * 0.9;
      if (this.repairPos > 1) { this.repairPos = 1; this.repairDir = -1; }
      if (this.repairPos < 0) { this.repairPos = 0; this.repairDir = 1; }
      const green = this.repair * 0.22 + 0.1;
      this.showPanel('REPAIR BENCH', `Hit ${this.repair}/3 - ${Math.max(0, Math.ceil(this.repairLeft))} s left - green at ${Math.round(green * 100)}%`);
      this.pFill.style.width = `${this.repairPos * 100}%`; this.pMark.style.left = `${green * 100}%`;
      if (this.game.input.pressed('KeyE')) {
        if (Math.abs(this.repairPos - green) < 0.09) { this.repairGood++; this.game.bus.emit('toast', { big: 'CLEAN REPAIR', small: `${this.repairGood} good hits` }); }
        else this.game.bus.emit('toast', { big: 'ROUGH HIT', small: 'Still counts - keep going' });
        if (++this.repair > 3) {
          this.repair = 0; this.hidePanel();
          if (this.repairGood >= 2) { const pay = 50 + ((this.repairGood * 37 + (this.game.time | 0)) % 51); this.game.bus.emit('cash', { amount: pay, reason: 'gear repair' }); this.game.bus.emit('toast', { big: 'GEAR RESTORED!', small: `+${pay} dollars` }); }
          else this.game.bus.emit('toast', { big: 'REPAIR FAILED', small: 'Needed 2 good hits' });
        }
      }
      if (this.repair > 0 && this.repairLeft <= 0) { this.repair = 0; this.hidePanel(); this.game.bus.emit('toast', { big: 'BENCH TIME UP', small: 'Repair abandoned' }); }
    }
    // Breath Run shell picks are tap offers, deep water only (while diving, so before the vehicle return)
    if (this.breathRun && this.diveDepth >= 5) for (let i = 0; i < this.shells.length; i++) {
      const s = this.shells[i];
      if (!s.taken && Math.hypot(p.x - s.x, p.z - s.z) < 3.5)
        (this.game as any).interact?.offer({ id: `dive-shell-${i}`, x: s.x, y: s.y + 1, z: s.z, r: 3.5, priority: 6, label: `Take shell - ${this.breathLeft > BREATH_TIME / 2 ? 'free air' : 'costs 10 s air'}`, act: () => this.takeBreathShell(i) });
    }
    if (this.game.player.vehicle || this.diving) { this.setHint(''); return; }
    if (!this.open()) { this.setHint(dCenter < 60 ? 'REEF DIVE SHOP - CLOSED (08:00-19:00)' : ''); return; }
    const interact = (this.game as any).interact;
    if (!this.breathRun && this.repair === 0 && !this.game.dead) {
      if (this.dist(BENCH.x, BENCH.z + 1.4) < 2.6) {
        interact?.offer({ id: 'dive-breath', x: BENCH.x, y: 1, z: BENCH.z + 1.4, r: 3, priority: 6, label: `Breath Run - ${PAY.petty} dollars, 120 s air, 4 shells`, act: () => this.startBreath() });
        interact?.offer({ id: 'dive-repair', x: BENCH.x, y: 1, z: BENCH.z + 1.4, r: 3, priority: 5, label: 'Repair bench - 3 timing hits', act: () => this.startRepair() });
        if (!this.buddy) interact?.offer({ id: 'dive-buddy', x: BENCH.x, y: 1, z: BENCH.z + 1.4, r: 3, priority: 4, label: `Rent a dive buddy - ${PAY.petty} dollars (halves air within 4 m)`, act: () => this.hireBuddy() });
      }
      if (this.dist(RENT.x, RENT.z - 1.4) < 2.4 && this.game.time >= this.rentalUntil)
        interact?.offer({ id: 'dive-rental', x: RENT.x, y: 1, z: RENT.z - 1.4, r: 3, priority: 5, label: `Rent wetsuit + rebreather - ${RENT_PRICE} dollars, 10 min`, act: () => this.rent() });
      if (this.dist(CHART.x, CHART.z + 1.5) < 2.5)
        interact?.offer({ id: 'dive-chart', x: CHART.x, y: 1, z: CHART.z + 1.5, r: 3, priority: 3, label: 'Dive chart - shell bed at (-287, 620)', act: () => this.game.bus.emit('toast', { big: 'DIVE CHART', small: 'Shell bed (-287, 620) - 8 m deep, 4 shells, 3 min air' }) });
    }
    this.setHint('');
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.removeBuddy();
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* already gone */ }
    if (this.room) { this.room.tick = undefined; for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } } }
    this.game.gfx.scene.remove(this.root);
    if (this.shellMesh) { this.game.gfx.scene.remove(this.shellMesh); this.shellMesh.geometry.dispose(); this.shellMesh.dispose(); }
    const walk = (o: THREE.Object3D) => {
      if (o.userData.prop) return; // PropKit geometries are shared - never dispose them
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); if ((m as THREE.InstancedMesh).isInstancedMesh) (m as THREE.InstancedMesh).dispose(); }
      for (const c of [...o.children]) walk(c);
    };
    walk(this.root);
    this.signMat?.dispose(); this.chartMat?.dispose(); this.breathMat?.dispose();
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).diveshop;
  }
}
