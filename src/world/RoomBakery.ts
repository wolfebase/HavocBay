/**
 * S123 — The Golden Crust Bakery: a 20 x 12 m walk-in bakery at block centre (-24, -190),
 * north door at (-24, -198) facing -z. Room / INTERIORS pattern (id 'bakery'), so
 * InteriorLife opens the door and portal-culls the room. Inside: 4 proofing racks,
 * 2 deck ovens with glowing mouths, a marble kneading bench, a display counter with
 * 12 instanced loaves, a flour-dust station, a pastry case and a till; 1 baker, 1
 * assistant and 6 customers. DO: E at the kneading bench for a 5-minute bake shift
 * (8 trays in order, A/D pick dough / filling / glaze, hold E 2 s, wrong pick
 * resets that tray) paying 150-300 dollars; E at the display counter for a 5-dollar
 * croissant (+15 HP, 30 s cooldown); E at the pastry case for a 3-hit cake-decorating
 * timing run paying 50 dollars. Open 06:00-20:00, oven glow and flour haze at dawn.
 * Procedural only. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';
import { Room, doorMaterial, dropInteriors, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';

const CX = -24, CZ = -190;
const W = 20, D = 12, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x9a6a3c, WOOD_D = 0x6a4522, CREAM = 0xf2e6c8, CREAM_D = 0xd8c8a4;
const MARBLE = 0xe8e4da, STEEL = 0xb8bcc0, STEEL_D = 0x5c646c, GOLD = 0xd8a838;
const FLOUR = 0xf8f4e8, DOUGH = 0xe0b060, CRUST = 0xb07830, CHERRY = 0xc02838;
const PICKS = ['dough', 'filling', 'glaze'] as const;

type Mode = 'none' | 'bake' | 'decorate' | 'proof';

export class RoomBakery implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private front = new THREE.Group();
  private ring!: InstHandle;
  private car: Vehicle | null = null;
  private lampMat!: THREE.MeshStandardMaterial;
  private lampPeak = false;
  private proofT = 0;
  private proofElapsed = 0;
  private peakLoaves = 0;
  private flatLoaves = 0;
  private proofPos = { x: CX - 8.6, z: CZ - 4.2 };
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private people!: THREE.InstancedMesh;
  private folk!: Crowd; // real people, see docs/COOKBOOK.md R25
  private loafMesh!: THREE.InstancedMesh;
  private pSpot: { x: number; z: number; yaw: number; phase: number; staff: boolean }[] = [];
  private benchPos = { x: CX - 4.5, z: CZ - 3.2 };
  private counterPos = { x: CX + 2.5, z: CZ + 3.6 };
  private casePos = { x: CX + 6.5, z: CZ + 3.6 };
  private mode: Mode = 'none';
  private modeT = 0;
  private sweep = 0;
  private sweepDir = 1;
  private tray = 0;
  private pick = 0;
  private hold = 0;
  private hits = 0;
  private seq: number[] = [];
  private croissantCdUntil = 0;
  private baked = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).bakery = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(40,24,10,.95);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #d8a838;border-radius:8px;overflow:hidden;background:linear-gradient(90deg,#3a2a10 0 42%,#2ab05a 42% 58%,#3a2a10 58% 100%)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildFront();
    this.ring = inst.add('ring', { x: this.proofPos.x, y: FY + 0.04, z: this.proofPos.z, scale: 1.5, color: 0xffd23f, owner: this.room.group });
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-12.6, 0.9, -192), Math.PI, 0x2a6a72);
      this.car.input.handbrake = true;
    } catch { /* kerb car is dressing only */ }
  }

  busy() { return this.mode !== 'none'; }

  debug() {
    return { active: this.open() || this.mode !== 'none', visible: this.visible, x: CX, z: CZ, customers: this.pSpot.filter((s) => !s.staff).length, baking: this.mode === 'bake', mode: this.mode, proofPeak: this.isPeak(), peakLoaves: this.peakLoaves, flatLoaves: this.flatLoaves, proofLeft: Math.max(0, Math.ceil(this.proofT)), loaves: this.loafMesh ? this.loafMesh.count : 12, trays: this.tray, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private buildFront() {
    this.front.name = 'bakery-front';
    this.game.gfx.scene.add(this.front);
    props.add(this.front, 'neon', { x: CX, y: 3.4, z: CZ - 6.15, rotY: Math.PI, text: 'BAKERY', color: 0xffd23f });
    props.add(this.front, 'lamp', { x: CX - 4, z: CZ - 7.5, color: 0xffd98a });
    props.add(this.front, 'floodlight', { x: CX + 4, z: CZ - 7.5, color: 0xffd23f });
    props.add(this.front, 'stall', { x: CX - 6.5, z: CZ - 8.5, rotY: Math.PI / 2, text: 'FRESH LOAVES', color: 0xd8a838 });
    props.add(this.front, 'desk', { x: CX + 6.5, z: CZ - 8.5, rotY: -Math.PI / 2, text: 'TILL' });
    props.add(this.front, 'cones', { x: CX - 3, z: CZ - 9.5, rotY: Math.PI / 2, color: 0xff7a2a });
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 6 && h < 20; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'bakery-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bakery', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? 0xd8c8a8 : 0xc8b898, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 1.2, 0.02, D - 1, CREAM_D, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-6.4), FY, this.Z(-HD), 7.2, H, 0.15, CREAM);
    k.box(this.X(6.4), FY, this.Z(-HD), 7.2, H, 0.15, CREAM);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.6, H - 2.7, 0.15, CREAM);
    r.solid(this.X(-6.4), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(this.X(6.4), FY, this.Z(-HD), 3.6, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.3, (H - 2.7) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xffd9a0, 'bakery-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf6ecd8, true);
    for (const u of [-7, -2.5, 2.5, 7]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, WOOD_D, 4.5);
    this.lampMat = mats.unique({ color: 0x2a1208, emissive: 0xff5a10, emissiveIntensity: 1.2, roughness: 0.6 });
    this.buildProofing(k, r);
    this.buildOvens(k, r);
    this.buildBenchAndCase(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.7, doorMaterial(), GOLD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.benchPos.x, y: FY, z: this.benchPos.z + 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x5a4228);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD, 0, 1.2); }
    roomShell(r, ex, 0xf2e6c8, false, 2);
    ex.flush(r.ext, 'bakery-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#241608'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8'; g.fillText('THE GOLDEN CRUST BAKERY', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'bakery-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildProofing(k: DressKit, r: Room) {
    for (let i = 0; i < 4; i++) {
      const x = this.X(-8.6 + i * 0.001), z = this.Z(-4.2 + i * 2.6);
      k.box(x, FY, z, 1.6, 0.9, 0.7, STEEL_D);
      for (let s = 0; s < 3; s++) {
        k.box(x, FY + 0.25 + s * 0.32, z, 1.5, 0.05, 0.6, STEEL);
        k.lump(x - 0.4, FY + 0.32 + s * 0.32, z, 0.18, 0.1, 0.16, DOUGH, 0, 0.3);
        k.lump(x + 0.4, FY + 0.32 + s * 0.32, z, 0.18, 0.1, 0.16, DOUGH, 0, 0.3);
      }
      r.solid(x, FY, z, 0.8, 0.45, 0.35);
      r.look(x + 1.4, FY, z, -Math.PI / 2);
    }
    // flour-dust station on the west wall
    k.box(this.X(-9.2), FY, this.Z(2.5), 1.4, 0.95, 0.8, WOOD);
    k.box(this.X(-9.2), FY + 0.95, this.Z(2.5), 1.5, 0.04, 0.9, FLOUR, 0, 0.4);
    k.lump(this.X(-9.2), FY + 1.08, this.Z(2.5), 0.12, 0.12, 0.12, 0xffffff, 0, 0.6);
    r.solid(this.X(-9.2), FY, this.Z(2.5), 0.7, 0.47, 0.4);
    // proof lamp over the first rack: shares the oven lamp material, green-gold only at the peak
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.5), this.lampMat);
    lamp.position.set(this.proofPos.x, FY + 1.35, this.proofPos.z); lamp.name = 'bakery-proof-lamp'; lamp.castShadow = false;
    r.group.add(lamp);
  }

  private buildOvens(k: DressKit, r: Room) {
    for (let i = 0; i < 2; i++) {
      const x = this.X(6.5 + i * 2.6), z = this.Z(-4.6);
      k.box(x, FY, z, 2.2, 2.1, 1.0, STEEL_D);
      k.box(x, FY + 2.1, z, 2.3, 0.12, 1.1, STEEL);
      const mouth = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.7), this.lampMat);
      mouth.position.set(x, FY + 0.85, z + 0.51); mouth.name = `bakery-oven-${i}`; r.group.add(mouth);
      k.box(x, FY + 1.45, z + 0.52, 1.7, 0.08, 0.04, STEEL, 0, 0.3);
      k.lump(x, FY + 1.55, z + 0.52, 0.07, 0.07, 0.07, GOLD, 0, 1.0);
      r.solid(x, FY, z, 1.1, 1.05, 0.5);
      r.lamp(x, FY + 1.9, z + 1.0, 3.0);
    }
    r.look(this.X(7.8), FY, this.Z(-3.2), Math.PI);
  }

  private buildBenchAndCase(k: DressKit, r: Room) {
    const b = this.benchPos;
    k.box(b.x, FY, b.z, 3.8, 1.02, 1.1, MARBLE);
    k.box(b.x, FY + 1.02, b.z, 3.9, 0.05, 1.2, STEEL_D);
    for (let i = 0; i < 4; i++) k.lump(b.x - 1.4 + i * 0.95, FY + 1.14, b.z, 0.22, 0.09, 0.18, DOUGH, 0, 0.3);
    k.box(b.x + 2.3, FY, b.z, 0.7, 1.0, 0.6, WOOD); // rolling pin stand
    k.prism(b.x + 2.3, FY + 1.0, b.z, 0.07, 0.5, WOOD, 6);
    r.solid(b.x, FY, b.z, 1.9, 0.51, 0.55);
    r.seat(b.x, FY, b.z + 1.2, Math.PI);
    // display counter with 12 instanced loaves
    const c = this.counterPos;
    k.box(c.x, FY, c.z, 4.4, 1.05, 1.0, WOOD_D);
    k.box(c.x, FY + 1.05, c.z, 4.5, 0.06, 1.1, WOOD);
    const loafGeo = new THREE.BoxGeometry(0.62, 0.2, 0.28);
    const loafMesh = new THREE.InstancedMesh(loafGeo, mats.std({ roughness: 0.75 }), 12);
    for (let i = 0; i < 12; i++) {
      this.dummy.position.set(c.x - 1.9 + (i % 4) * 1.27, FY + 1.18, c.z + (i < 6 ? -0.24 : 0.24));
      this.dummy.rotation.set(0, i % 2 ? 0.08 : -0.08, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      loafMesh.setMatrixAt(i, this.dummy.matrix);
      loafMesh.setColorAt(i, this.col.setHex(i % 3 === 0 ? DOUGH : i % 3 === 1 ? CRUST : CHERRY));
    }
    loafMesh.name = 'bakery-loaves'; loafMesh.instanceMatrix.needsUpdate = true;
    if (loafMesh.instanceColor) loafMesh.instanceColor.needsUpdate = true;
    r.group.add(loafMesh); this.loafMesh = loafMesh;
    r.glass(c.x, FY + 1.16, c.z, 4.3, 0.35, 0.9);
    r.solid(c.x, FY, c.z, 2.2, 0.52, 0.5);
    r.lamp(c.x, FY + 2.1, c.z, 3.2);
    r.seat(c.x, FY, c.z + 1.2, Math.PI);
    // pastry case + till on the south wall
    const pc = this.casePos;
    k.box(pc.x, FY, pc.z, 3.0, 1.0, 0.9, STEEL_D);
    k.box(pc.x, FY + 1.0, pc.z, 3.1, 0.06, 1.0, STEEL);
    for (let i = 0; i < 5; i++) k.lump(pc.x - 1.2 + i * 0.6, FY + 1.14, pc.z, 0.16, 0.09, 0.16, [CHERRY, DOUGH, GOLD, CREAM, CRUST][i], 0, 0.6);
    r.glass(pc.x, FY + 1.1, pc.z, 2.9, 0.35, 0.8);
    k.box(pc.x + 2.0, FY, pc.z, 0.8, 1.05, 0.7, WOOD); // till
    k.box(pc.x + 2.0, FY + 1.05, pc.z, 0.7, 0.35, 0.4, STEEL_D);
    k.lump(pc.x + 2.0, FY + 1.5, pc.z, 0.1, 0.1, 0.1, GOLD, 0, 1.2);
    r.solid(pc.x, FY, pc.z, 1.5, 0.5, 0.45);
    r.solid(pc.x + 2.0, FY, pc.z, 0.4, 0.52, 0.35);
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number, boolean][] = [
      [-4.5, -2.0, Math.PI, true], [-3.2, -2.0, Math.PI, true],
      [-2.5, 0.5, Math.PI / 2, false], [1.0, 1.2, -Math.PI / 2, false], [4.0, 2.55, 0, false], // the last one at the counter
      [-6.0, 2.6, 0.3, false], [0.5, -1.0, -0.5, false], [8.2, 0.8, -Math.PI / 2, false],
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]),
      mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'bakery-people';
    const cols = [0x9a5a28, 0xe8e0cc, 0x2a6a72, 0xc02838, 0x3a6ab8, 0x6b4a2a, 0x2f8a6b, 0xb85a2a];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: s[2], phase: i * 1.3, staff: s[3] });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: r.group, act: (i) => i < 2 ? 'work' : i < 5 ? 'talk' : 'stand', look: (i) => i < 2 ? { top: 0xf4f0e6, bottom: 0x6b4a2a, dress: false, jacket: null, hat: 'chef', hatColor: 0xffffff } : {} });
  }

  private tickRoom(t: number, dt: number) {
    const peak = this.mode === 'proof' && this.isPeak();
    if (peak !== this.lampPeak) { this.lampPeak = peak; this.lampMat.emissive.setHex(peak ? 0x7dff4a : 0xff5a10); }
    this.lampMat.emissiveIntensity = !this.open() && this.mode === 'none' ? 0.05 : peak ? 2.8 : 1.1 + Math.sin(t * 7) * 0.3 + Math.sin(t * 23) * 0.15;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near) { if (this.people) this.people.visible = false; return; }
    if (!this.people) return;
    this.people.visible = true;
    const sway = this.folk.ready ? 0 : 1;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const bob = s.staff ? Math.abs(Math.sin(t * 2.4 + s.phase)) * 0.05 : Math.sin(t * 0.9 + s.phase) * 0.02;
      this.dummy.position.set(s.x, FY + bob * sway, s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * (s.staff ? 1.6 : 0.5) + s.phase) * 0.22 * sway, Math.sin(t * 2.2 + s.phase) * 0.04);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
    void dt;
  }

  private show(title: string, body: string, bar: boolean) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBar.style.display = bar ? '' : 'none';
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hold = 0; this.hits = 0; }
  private inGreen() { return this.sweep >= 0.42 && this.sweep <= 0.58; }
  private isPeak() { const ph = (this.proofElapsed % 8) / 8; return ph >= 0.35 && ph <= 0.65; }
  private startProof() {
    if (this.mode !== 'none' || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'proof bake')) { this.game.bus.emit('toast', { big: 'PROOF BAKE', small: `${PAY.petty} dollars needed` }); return; }
    this.mode = 'proof'; this.proofT = 120; this.proofElapsed = 0; this.peakLoaves = 0; this.flatLoaves = 0;
    this.game.bus.emit('toast', { big: 'PROOF BAKE', small: `Hold at the rack on the green peak - 6 peak loaves pay ${PAY.job} dollars` });
    this.show('PROOF PEAK', 'Hold on the green peak. 6 peak loaves pay.', true);
  }
  private punchProof() {
    if (this.mode !== 'proof') return;
    if (this.isPeak()) {
      this.peakLoaves++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.proofPos.x, 1, this.proofPos.z) });
      if (this.peakLoaves >= 6) { this.pay(PAY.job, 'proof peak bake'); this.game.bus.emit('toast', { big: 'PROOF PEAK BANKED', small: `6 peak loaves - ${PAY.job} dollars` }); this.endMode(); return; }
      this.game.bus.emit('toast', { big: 'PEAK LOAF', small: `${this.peakLoaves}/6 - punched at the peak` });
    } else {
      this.flatLoaves++; this.proofT = Math.max(0, this.proofT - 10);
      this.game.bus.emit('toast', { big: 'FLAT LOAF', small: 'Too early or late - the dough collapsed. -10 s' });
    }
  }

  private startBake() {
    this.mode = 'bake'; this.modeT = 300; this.tray = 0; this.pick = 0; this.hold = 0; this.baked = 0;
    this.seq = Array.from({ length: 8 }, () => Math.floor(Math.random() * 3));
    this.game.bus.emit('toast', { big: 'BAKE SHIFT', small: '8 trays in order - A/D pick, hold E 2 s. Wrong pick resets the tray.' });
    this.show('BAKE SHIFT', this.bakeText(), true);
  }
  private bakeText() {
    const want = this.seq[Math.min(this.tray, 7)];
    return `Tray ${this.tray + 1}/8 - needs ${PICKS[want].toUpperCase()}. A/D: ${PICKS[this.pick].toUpperCase()} - hold E for 2 s (${Math.ceil(this.modeT)} s left).`;
  }
  private startDecorate() {
    this.mode = 'decorate'; this.hits = 0; this.sweep = 0; this.sweepDir = 1; this.hold = 0;
    this.game.bus.emit('toast', { big: 'CAKE DECORATING', small: 'Hold E in the green zone to pipe a swirl. 3 swirls for 50 dollars.' });
    this.show('DECORATE THE CAKE', 'Hold E while the marker is in the green. 3 swirls pays 50 dollars.', true);
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    if (this.mode === 'proof') {
      this.proofT -= dt; this.proofElapsed += dt;
      if (this.dist(this.proofPos.x, this.proofPos.z) > 3.5) { this.game.bus.emit('toast', { big: 'PROOF BAKE', small: 'Stay at the proofing rack!' }); this.endMode(); return; }
      if (this.proofT <= 0) { this.game.bus.emit('toast', { big: 'PROOF BAKE OVER', small: `Only ${this.peakLoaves}/6 peak loaves - no pay` }); this.endMode(); return; }
      if (!this.game.player.vehicle && !this.game.dead)
        (this.game as any).interact?.offer({ id: 'bakery-proof-punch', x: this.proofPos.x, y: FY + 1, z: this.proofPos.z, r: 3.5, priority: 5, hold: 1, label: this.isPeak() ? 'PUNCH LOAF - PEAK!' : `Punch loaf (${this.peakLoaves}/6 peak, ${this.flatLoaves} flat)` , act: () => this.punchProof() });
      this.show('PROOF PEAK', this.isPeak() ? `${this.peakLoaves}/6 peak loaves - PUNCH NOW! (${Math.ceil(this.proofT)} s left)` : `${this.peakLoaves}/6 peak, ${this.flatLoaves} flat - wait for the green peak (${Math.ceil(this.proofT)} s left)`, true);
      this.pFill.style.width = `${Math.min(100, this.peakLoaves / 6 * 100)}%`;
      return;
    }
    if (this.mode === 'bake') {
      this.modeT -= dt;
      if (inp.pressed('KeyA')) this.pick = (this.pick + 2) % 3;
      if (inp.pressed('KeyD')) this.pick = (this.pick + 1) % 3;
      if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.baked}/8 trays - no pay` }); this.endMode(); return; }
      if (this.dist(this.benchPos.x, this.benchPos.z) > 3.0) { this.game.bus.emit('toast', { big: 'BAKE SHIFT', small: 'Stay at the kneading bench!' }); this.endMode(); return; }
      const want = this.seq[this.tray];
      if (inp.down('KeyE') && this.pick === want) {
        this.hold += dt;
        if (this.hold >= 2) {
          this.hold = 0; this.baked++; this.tray++;
          if (this.tray >= 8) {
            const payAmt = 150 + Math.floor(Math.random() * 151);
            this.pay(payAmt, 'bake shift');
            this.game.bus.emit('toast', { big: 'BAKE SHIFT DONE', small: `8 trays fresh out of the ovens - ${payAmt} dollars` });
            this.endMode(); return;
          }
          this.pick = 0;
        }
      } else {
        if (inp.down('KeyE') && this.pick !== want && this.hold > 0) { this.hold = 0; this.game.bus.emit('toast', { big: 'WRONG PICK', small: `Tray ${this.tray + 1} needs ${PICKS[want]}, not ${PICKS[this.pick]} - resetting hold` }); }
        this.hold = Math.max(0, this.hold - dt * 2);
      }
      this.show('BAKE SHIFT', this.bakeText(), true);
      this.pFill.style.width = `${Math.min(100, this.hold / 2 * 100)}%`;
      return;
    }
    // decorate: sweeping marker, hold E in the green to bank a swirl
    this.sweep += this.sweepDir * dt * 1.25;
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; } else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pFill.style.width = `${(this.sweep * 100).toFixed(1)}%`;
    if (inp.down('KeyE') && this.inGreen()) {
      this.hold += dt;
      if (this.hold >= 0.5) {
        this.hold = 0; this.hits++;
        if (this.hits >= 3) { this.pay(50, 'cake decorating'); this.game.bus.emit('toast', { big: 'CAKE DONE', small: 'Three perfect swirls - 50 dollars' }); this.endMode(); return; }
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.show('DECORATE THE CAKE', `${this.hits}/3 swirls - hold E in the green zone.`, true);
  }

  update(dt: number) {
    this.visible = this.room.group.visible;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 300) { this.hint.style.opacity = '0'; return; }
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE GOLDEN CRUST BAKERY - CLOSED (06:00-20:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    if (this.dist(this.proofPos.x, this.proofPos.z) < 3.5) {
      this.hint.style.opacity = '0';
      (this.game as any).interact?.offer({ id: 'bakery-proof-start', x: this.proofPos.x, y: FY + 1, z: this.proofPos.z, r: 3.5, priority: 4, label: `Proof bake - ${PAY.petty} dollars` , act: () => this.startProof() });
      return;
    }
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z) < 2.6;
    const nearCounter = this.dist(this.counterPos.x, this.counterPos.z) < 2.5;
    const nearCase = this.dist(this.casePos.x, this.casePos.z) < 2.5;
    if (nearBench) {
      this.hint.textContent = 'E - Bake shift (8 trays, 150-300 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startBake();
    } else if (nearCounter) {
      this.hint.textContent = this.game.time < this.croissantCdUntil ? 'CROISSANT - the baker is piping one' : 'E - Croissant, 5 dollars (+15 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && this.game.time >= this.croissantCdUntil) {
        if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'CROISSANT', small: 'A croissant is 5 dollars' });
        else { this.pay(-5, 'croissant'); this.heal(15); this.croissantCdUntil = this.game.time + 30; this.game.bus.emit('toast', { big: 'CROISSANT', small: 'Warm from the deck oven. +15 HP' }); }
      }
    } else if (nearCase) {
      this.hint.textContent = 'E - Decorate a cake (3 swirls, 50 dollars)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startDecorate();
    } else this.hint.style.opacity = '0';
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.endMode();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { this.ring?.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.front);
    this.folk?.dispose();
    this.hint?.remove(); this.panel?.remove();
    try { this.lampMat?.dispose(); } catch { /* not built */ }
    try { this.signMat?.dispose(); } catch { /* not built */ }
    try { dropInteriors((r) => r.id === 'bakery'); } catch { /* no registry */ }
    if (this.room) { this.room.group.parent?.remove(this.room.group); this.room.ext.parent?.remove(this.room.ext); }
    delete (this.game as any).bakery;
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
