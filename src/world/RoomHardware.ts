/**
 * S269 - The Tidewater Hardware Store: a 24 x 14 m walk-in hardware store.
 * The spec pad (205, 41) is taken by the Velvet Moth boutique, so this
 * falls back to the nearest free block centre, (-369, 123), north door
 * at (-369, 115) facing -z. Room / INTERIORS pattern (id 'hardware'), so
 * InteriorLife opens the door and portal-culls it. Inside: 6 tool aisles
 * of instanced goods, a paint-mixing counter, a flat-pack build bench,
 * a tool-rental cage, a garden section and a till; 2 staff and 6
 * shoppers on aisle loops. DO: E at the paint counter runs a 3-step
 * colour mix (A/D pick base / tint / finish, hold E 1 s) paying
 * 30-60 dollars; E at the build bench runs a 5-minute flat-pack shift
 * (assemble 6 parts in order, hold E 2 s) paying 150-300 dollars; E at
 * the rental cage borrows a tool for 10 dollars (once per day, +10 HP).
 * Open 07:00-21:00, aisle lamps at night. Procedural only: no assets.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
const CX = -369, CZ = 123;
const W = 24, D = 14, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WALL = 0x8a7f6a, FLOOR_A = 0x6e665c, FLOOR_B = 0x655e54, STEEL = 0x9aa4ac, STEEL_D = 0x5c646c;
const AMBER = 0xffb03a, CYAN = 0x2ad8e8, GREEN = 0x3ae07a, RED = 0xe83a3a, WOOD = 0x6a5236, CREAM = 0xe8ddc8;
const GOODS = [0xc84040, 0x3a86c8, 0x3aa85a, 0xffb03a, 0xe8ddc8, 0x9aa4ac, 0x7a5ac8, 0xd87a2a];
const PARTS = ['PANEL', 'LEG', 'BRACE', 'SHELF', 'SCREW SET', 'TOP'];
const MIX = ['BASE: WHITE', 'BASE: OCHRE', 'BASE: SLATE', 'TINT: BAY RED', 'TINT: HARBOUR TEAL', 'TINT: SAND', 'FINISH: MATT', 'FINISH: SATIN', 'FINISH: GLOSS'];
interface Person { model: CharacterModel; phase: number; kind: 'staff' | 'shopper'; ax: number; az: number; amp: number; speed: number; }
interface Mix { step: number; sel: number; hold: number; target: number; }
interface Build { step: number; hold: number; left: number; }
export class RoomHardware implements System {
  private hint: HTMLDivElement; private panel: HTMLDivElement; private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement; private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial; private kitMat: THREE.MeshStandardMaterial | null = null;
  private counterGlowMat!: THREE.MeshStandardMaterial;
  private people: Person[] = []; private room!: Room;
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private visible = false; private dimmed = false; private lastBody = '';
  private mix: Mix | null = null; private build: Build | null = null;
  private paintPos = { x: CX - 9.6, z: CZ }; private benchPos = { x: CX - 7.4, z: CZ + 4.8 };
  private cagePos = { x: CX + 8.6, z: CZ - 3.8 }; private tillPos = { x: CX + 9.2, z: CZ - 5.2 };
  private borrowed = false;
  constructor(private game: Game) {
    (game as any).hardware = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffd76a;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(24,18,10,.94);border:1px solid #ffb03a;border-radius:10px;padding:12px 16px;color:#ffe8c0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,176,58,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#ffd76a;position:absolute;top:0;left:0';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#241a0c;border:1px solid #ffb03a;border-radius:7px;overflow:hidden';
    bar.append(this.pFill); this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.buildRoom(); this.buildPeople();
  }
  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, shoppers: this.people.filter((p) => p.kind === 'shopper').length,
      building: !!this.build, buildStep: this.build?.step ?? 0, mixing: !!this.mix, tool: this.borrowed, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }
  private X(u: number) { return CX + u; } private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private solid(r: Room, x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = r.solid(x, y, z, hx, hy, hz); this.cols.push(c); return c;
  }
  private door(r: Room, kind: 'swing' | 'slide', x: number, y: number, z: number, nx: number, nz: number, w: number, h: number, mat: THREE.Material, color?: number) {
    const d = r.door(kind, x, y, z, nx, nz, w, h, mat, color); this.cols.push(d.collider); return d;
  }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.hint.remove(); this.panel.remove();
    delete (this.game as any).hardware;
    if (this.room) { this.room.tick = undefined; this.game.gfx.scene.remove(this.room.parent); }
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private buildRoom() {
    const root = new THREE.Group(); root.name = 'hardware-root'; this.game.gfx.scene.add(root);
    const r = new Room('Hardware Store', this.game.world, root, 0xffd9a0); this.room = r;
    const k = r.kit;
    for (let i = 0; i < 24; i++) for (let j = 0; j < 14; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? FLOOR_A : FLOOR_B, 0, 0, 4);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL); this.solid(r, CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL); this.solid(r, this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-8.2), FY, this.Z(-HD), 7.5, H, 0.15, WALL); k.box(this.X(8.2), FY, this.Z(-HD), 7.5, H, 0.15, WALL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.8, H - 2.6, 0.15, WALL);
    this.solid(r, this.X(-8.2), FY, this.Z(-HD), 3.75, H / 2, 0.08); this.solid(r, this.X(8.2), FY, this.Z(-HD), 3.75, H / 2, 0.08);
    this.solid(r, CX, FY + 2.6, this.Z(-HD), 1.4, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.3), FY, this.Z(-HD), 2.4, 1.1, 0.15, WALL);
      k.box(this.X(s * 5.3), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 5.3), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'hardware-glass');
      r.window(this.X(s * 5.3), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 5.3), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffe2b8, 'hardware-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c8, true);
    for (const u of [-8, 0, 8]) for (const v of [-4, 0, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.8, 0.7, 4.6);
    this.buildAisles(k, r); this.buildPaint(k, r); this.buildBench(k, r);
    this.buildCage(k, r); this.buildGarden(k, r); this.buildTill(k, r);
    this.door(r, 'swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), AMBER);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.tillPos.x, y: FY, z: this.tillPos.z + 1.4, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    r.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Hardware Store@')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4238);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, AMBER); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, AMBER); }
    roomShell(r, ex, 0x8a7f6a, false, 4);
    ex.flush(r.ext, 'hardware-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(760, 88, (g) => {
      g.fillStyle = '#1a1408'; g.fillRect(0, 0, 760, 88);
      g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb03a'; g.shadowBlur = 16; g.fillStyle = '#fff0cc'; g.fillText('TIDEWATER HARDWARE', 380, 46);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.39), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'hardware-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
  }
  private buildAisles(k: DressKit, r: Room) {
    const goods = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.3, 0.26), mats.std({ roughness: 0.6 }), 216);
    const dummy = new THREE.Object3D(); const col = new THREE.Color(); let gi = 0;
    for (const row of [-3.8, 2.2]) for (const u of [-7.2, -2.4, 2.4]) {
      k.box(this.X(u), FY, this.Z(row), 5.2, 0.08, 0.9, STEEL_D);
      for (const lv of [0.55, 1.25, 1.95]) k.box(this.X(u), FY + lv, this.Z(row), 5.2, 0.05, 0.9, STEEL);
      for (const s of [-0.38, 0.38]) { k.box(this.X(u - 2.6), FY + 1.1, this.Z(row + s), 0.06, 2.2, 0.06, STEEL_D); k.box(this.X(u + 2.6), FY + 1.1, this.Z(row + s), 0.06, 2.2, 0.06, STEEL_D); }
      this.solid(r, this.X(u), FY, this.Z(row), 2.6, 1.1, 0.45);
      for (const lv of [0.62, 1.32, 2.02]) for (const s of [-0.28, 0.28]) for (let i = 0; i < 6; i++) {
        dummy.position.set(this.X(u - 2.1 + i * 0.84), FY + lv, this.Z(row + s));
        dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(1); dummy.updateMatrix();
        goods.setMatrixAt(gi, dummy.matrix); goods.setColorAt(gi, col.setHex(GOODS[(gi + Math.floor(lv * 3)) % GOODS.length])); gi++;
      }
      k.lump(this.X(u), FY + 2.15, this.Z(row), 2.4, 0.12, 0.4, AMBER, 0, 0.7);
      r.look(this.X(u), FY, this.Z(row - 1.5), 0); r.look(this.X(u), FY, this.Z(row + 1.5), Math.PI);
    }
    goods.name = 'hardware-goods'; goods.instanceMatrix.needsUpdate = true;
    if (goods.instanceColor) goods.instanceColor.needsUpdate = true;
    r.group.add(goods);
  }
  private buildPaint(k: DressKit, r: Room) {
    const px = this.paintPos.x, pz = this.paintPos.z;
    k.box(px, FY, pz, 1.0, 1.05, 4.6, WOOD); k.box(px, FY + 1.05, pz, 1.2, 0.06, 4.8, 0x8a6a42);
    this.solid(r, px, FY, pz, 0.5, 0.52, 2.3);
    for (let i = 0; i < 9; i++) k.lump(px + 0.25, FY + 1.18, pz - 2 + i * 0.5, 0.14, 0.2, 0.14, GOODS[i % GOODS.length], 0, 0.4);
    k.box(px - 0.4, FY + 1.1, pz, 0.7, 0.04, 4.2, CREAM);
    this.counterGlowMat = mats.unique({ color: 0x241a08, emissive: AMBER, emissiveIntensity: 0.8, roughness: 0.4 });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.05, 4.2), this.counterGlowMat);
    strip.position.set(px - 0.5, FY + 1.12, pz); strip.name = 'hardware-paint-glow'; r.group.add(strip);
    r.lamp(px, FY + 2.4, pz, 4.0); r.look(px + 1.6, FY, pz, -Math.PI / 2);
  }
  private buildBench(k: DressKit, r: Room) {
    const bx = this.benchPos.x, bz = this.benchPos.z;
    k.box(bx, FY, bz, 5.4, 0.95, 1.4, WOOD); k.box(bx, FY + 0.95, bz, 5.6, 0.06, 1.5, 0x8a6a42);
    this.solid(r, bx, FY, bz, 2.7, 0.47, 0.7);
    for (let i = 0; i < PARTS.length; i++) k.box(bx - 2.2 + i * 0.85, FY + 1.03, bz, 0.6, 0.08, 0.7, i === 0 ? AMBER : STEEL_D);
    for (const s of [-1, 1]) { k.prism(bx + s * 2.5, FY + 1.6, bz - 0.5, 0.22, 0.3, STEEL_D, 6); k.box(bx + s * 2.5, FY + 1.8, bz - 0.5, 0.9, 0.04, 0.5, 0x14181c); }
    r.lamp(bx, FY + 2.4, bz, 4.0); r.look(bx, FY, bz + 1.6, Math.PI);
  }
  private buildCage(k: DressKit, r: Room) {
    const cxp = this.cagePos.x, czp = this.cagePos.z;
    k.box(cxp, FY, czp, 3.6, 0.1, 2.4, STEEL_D);
    for (const u of [-1.8, 0, 1.8]) { k.box(cxp + u, FY + 1.1, czp - 1.2, 0.06, 2.2, 0.06, STEEL); k.box(cxp + u, FY + 1.1, czp + 1.2, 0.06, 2.2, 0.06, STEEL); }
    for (const v of [-1.2, 0, 1.2]) { k.box(cxp - 1.8, FY + 1.1, czp + v, 0.06, 2.2, 0.06, STEEL); k.box(cxp + 1.8, FY + 1.1, czp + v, 0.06, 2.2, 0.06, STEEL); }
    for (let lv = 0; lv < 5; lv++) { k.box(cxp, FY + 0.4 + lv * 0.42, czp - 1.2, 3.6, 0.04, 0.04, STEEL); k.box(cxp, FY + 0.4 + lv * 0.42, czp + 1.2, 3.6, 0.04, 0.04, STEEL); }
    for (let i = 0; i < 8; i++) k.lump(cxp - 1.4 + (i % 4) * 0.95, FY + 0.2, czp - 0.6 + Math.floor(i / 4) * 1.2, 0.22, 0.14, 0.22, GOODS[i % GOODS.length]);
    this.solid(r, cxp, FY, czp, 1.8, 0.1, 1.2); r.lamp(cxp, FY + 2.4, czp, 3.4); r.look(cxp, FY, czp + 2.0, Math.PI);
  }
  private buildGarden(k: DressKit, r: Room) {
    const gx = this.X(8.6), gz = this.Z(4.6);
    for (const s of [-1, 1]) k.box(gx + s * 2.4, FY, gz, 0.5, 0.7, 4.6, 0x6a4a30);
    for (let i = 0; i < 8; i++) { k.lump(gx - 2.4 + (i % 4) * 1.6, FY + 0.85, gz - 1.8 + Math.floor(i / 4) * 3.6, 0.4, 0.45, 0.4, i % 2 ? 0x3aa85a : 0x5aa84a); k.lump(gx - 2.4 + (i % 4) * 1.6, FY + 0.4, gz - 1.8 + Math.floor(i / 4) * 3.6, 0.35, 0.25, 0.35, 0xb0552a); }
    k.box(gx, FY, gz + 2.8, 5.2, 0.9, 0.8, WOOD); this.solid(r, gx, FY, gz + 2.8, 2.6, 0.45, 0.4);
    r.lamp(gx, FY + 2.4, gz, 3.4);
  }
  private buildTill(k: DressKit, r: Room) {
    const tx = this.tillPos.x, tz = this.tillPos.z;
    k.box(tx, FY, tz, 3.4, 1.05, 0.9, STEEL_D); k.box(tx, FY + 1.05, tz, 3.6, 0.06, 1.05, 0x8a8f94);
    this.solid(r, tx, FY, tz, 1.7, 0.52, 0.45);
    k.box(tx - 1.2, FY + 1.1, tz, 0.7, 0.25, 0.4, 0x14181c); k.prism(tx + 1.2, FY + 1.2, tz, 0.2, 0.2, RED, 6, 1.2);
    r.lamp(tx, FY + 2.3, tz, 3.4); r.seat(tx, FY, tz + 1.5, Math.PI); r.look(tx, FY, tz + 1.7, Math.PI);
  }
  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], amp = 0, speed = 1) {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.15 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.31, kind, ax: x, az: z, amp, speed });
    return m;
  }
  private buildPeople() {
    this.person(false, this.paintPos.x + 1.6, this.paintPos.z, -Math.PI / 2, 'idle', 'staff');
    this.person(true, this.tillPos.x, this.tillPos.z + 1.5, Math.PI, 'idle', 'staff');
    const spots: [number, number, number][] = [[-7.2, -2.2, 0], [-2.4, -2.2, 0], [2.4, -2.2, 0], [-7.2, 3.8, Math.PI], [-2.4, 3.8, Math.PI], [2.4, 3.8, Math.PI]];
    spots.forEach(([u, v, yaw], i) => this.person(i % 2 === 0, this.X(u), this.Z(v), yaw, 'walk', 'shopper', 1.6, 0.25 + (i % 3) * 0.08));
  }
  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open || !near) continue;
      p.model.update(dt);
      if (p.kind === 'shopper') {
        p.model.object.position.x = p.ax + Math.sin(t * p.speed + p.phase) * p.amp;
        p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.002;
      } else p.model.object.rotation.y += Math.sin(t * 0.6 + p.phase) * 0.0015;
    }
    if (this.counterGlowMat) this.counterGlowMat.emissiveIntensity = 0.6 + this.game.gfx.night * 0.9 + (this.mix ? 0.7 : 0);
  }
  private showMix() { this.pTitle.textContent = 'PAINT MIXER - 3 STEPS'; this.panel.style.display = 'block'; }
  private startMix() { this.mix = { step: 0, sel: 0, hold: 0, target: Math.floor(Math.random() * 3) }; this.showMix(); this.game.bus.emit('toast', { big: 'PAINT MIX', small: `Pick the right ${['BASE', 'TINT', 'FINISH'][0]} - A/D choose, hold E 1 s` }); }
  private endMix(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok && this.mix) { const pay = 30 + Math.floor(Math.random() * 31); this.game.bus.emit('cash', { amount: pay, reason: 'paint mix' }); this.game.bus.emit('toast', { big: 'COLOUR MATCHED', small: `Base, tint and finish set: ${pay} dollars` }); }
    this.mix = null;
  }
  private startBuild() { this.build = { step: 0, hold: 0, left: 300 }; this.pTitle.textContent = 'FLAT-PACK SHIFT - 6 PARTS'; this.panel.style.display = 'block'; this.game.bus.emit('toast', { big: 'FLAT-PACK SHIFT', small: `Fit ${PARTS[0]} first - hold E 2 s, 6 parts in order` }); }
  private endBuild(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok && this.build) { const pay = 150 + Math.floor(Math.random() * 151); this.game.bus.emit('cash', { amount: pay, reason: 'flat-pack shift' }); this.game.bus.emit('toast', { big: 'FLAT-PACK BUILT', small: `All 6 parts fitted: ${pay} dollars` }); }
    else if (this.build && this.build.step > 0) this.game.bus.emit('toast', { big: 'SHIFT ENDED', small: `Only ${this.build.step}/6 parts - no pay` });
    this.build = null;
  }
  private setBody(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }
  private updateMix(dt: number) {
    if (!this.mix) return;
    const opts = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((i) => Math.floor(i / 3) === this.mix!.step);
    if (this.game.input.pressed('KeyA')) this.mix.sel = (this.mix.sel + opts.length - 1) % opts.length;
    if (this.game.input.pressed('KeyD')) this.mix.sel = (this.mix.sel + 1) % opts.length;
    const chosen = opts[this.mix.sel];
    this.setBody(`STEP ${this.mix.step + 1}/3 - ${['BASE', 'TINT', 'FINISH'][this.mix.step]} - selected: ${MIX[chosen]} - hold ${(this.mix.hold * 100).toFixed(0)}%`);
    this.pFill.style.width = `${Math.min(100, this.mix.hold * 100)}%`;
    if (this.game.input.down('KeyE')) {
      this.mix.hold += dt;
      if (this.mix.hold >= 1) {
        if (this.mix.sel !== this.mix.target) {
          this.game.bus.emit('toast', { big: 'WRONG MIX', small: `${MIX[chosen]} is not the colour the customer wanted - reset` });
          this.mix.hold = 0; this.mix.sel = 0; return;
        }
        if (this.mix.step >= 2) { this.endMix(true); return; }
        this.mix.step++; this.mix.sel = 0; this.mix.hold = 0; this.mix.target = Math.floor(Math.random() * 3);
        this.game.bus.emit('toast', { big: 'MIX STEP DONE', small: `Next: ${['BASE', 'TINT', 'FINISH'][this.mix.step]} - A/D choose, hold E 1 s` });
      }
    } else this.mix.hold = Math.max(0, this.mix.hold - dt * 2);
  }
  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (pd < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb03a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    if (this.mix) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.dist(this.paintPos.x + 1.6, this.paintPos.z) > 3.2) { this.endMix(false); return; }
      this.updateMix(dt); this.hint.style.opacity = '0'; return;
    }
    if (this.build) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.dist(this.benchPos.x, this.benchPos.z + 1.6) > 3.2) { this.endBuild(false); return; }
      this.build.left -= dt;
      if (this.build.left <= 0) { this.endBuild(false); return; }
      this.setBody(`PART ${this.build.step + 1}/6 - ${PARTS[this.build.step]} - hold E 2 s - ${Math.ceil(this.build.left)} s`);
      this.pFill.style.width = `${Math.min(100, this.build.hold * 50)}%`;
      if (this.game.input.down('KeyE')) {
        this.build.hold += dt;
        if (this.build.hold >= 2) {
          this.build.step++; this.build.hold = 0;
          if (this.build.step >= 6) { this.endBuild(true); return; }
          this.game.bus.emit('toast', { big: 'PART FITTED', small: `Next: ${PARTS[this.build.step]} - hold E 2 s` });
        }
      } else this.build.hold = Math.max(0, this.build.hold - dt * 2);
      this.hint.style.opacity = '0'; return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) { this.hint.textContent = 'TIDEWATER HARDWARE - CLOSED (07:00-21:00)'; this.hint.style.opacity = pd < 60 ? '1' : '0'; return; }
    const nearPaint = this.dist(this.paintPos.x + 1.6, this.paintPos.z) < 2.8;
    const nearBench = this.dist(this.benchPos.x, this.benchPos.z + 1.6) < 2.8;
    const nearCage = this.dist(this.cagePos.x, this.cagePos.z + 2.0) < 2.8;
    this.hint.textContent = nearPaint ? 'E - Paint mix: 3 steps, 30-60 dollars'
      : nearBench ? 'E - Flat-pack shift: 5 min, 6 parts, 150-300 dollars'
      : nearCage ? 'E - Borrow a tool: 10 dollars, +10 HP (once a day)' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearPaint) this.startMix();
    else if (nearBench) this.startBuild();
    else if (nearCage) {
      const today = new Date().toISOString().slice(0, 10);
      if (localStorage.getItem('havocbay-tool') === today) this.game.bus.emit('toast', { big: 'TOOL CAGE', small: 'Already borrowed a tool today - come back tomorrow' });
      else if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'TOOL CAGE', small: 'A tool loan is 10 dollars' });
      else {
        localStorage.setItem('havocbay-tool', today);
        this.game.bus.emit('cash', { amount: -10, reason: 'tool loan' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.borrowed = true;
        this.game.bus.emit('toast', { big: 'TOOL BORROWED', small: '+10 HP - return it at the till when you are done' });
      }
    }
  }
}
