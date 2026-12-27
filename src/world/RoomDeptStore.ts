/**
 * S3688 — "Grand Store": three-floor department store at (123, -205), 28 x 16 m, north door
 * (123, -213) facing -z. Glass-and-steel front, lit glass lift beside the escalators, parked
 * car at the kerb bay. Lucky Load: carry crates up the escalator - each crate pays more,
 * the 5th in a streak slips the load (-10 s). 6 banked crates pay the job bonus.
 * Open 09:00-22:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst } from '../render/SharedInst';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Outfits } from '../entities/Outfits';

const CX = 123, CZ = -205;
const W = 28, D = 16, FY = 0.18, F2 = FY + 4.6, F3 = FY + 9.2, ROOF = FY + 13.8;
const TEAL = 0x1f7a72, GOLD = 0xc9a227, DARK = 0x23252a, WOOD = 0x8a5a34, CREAM = 0xf2ead8, RED = 0xc23a3a;
const OUT: { key: string; name: string; outfit: string; price: number; blurb: string }[] = [
  { key: 'street', name: 'STREET', outfit: 'track', price: 40, blurb: 'cobalt tracksuit, white trainers' },
  { key: 'smart', name: 'SMART', outfit: 'suit', price: 70, blurb: 'charcoal two-piece, tie' },
  { key: 'neon', name: 'NEON', outfit: 'hivis', price: 90, blurb: 'hi-vis shell, reflective bands' },
];
interface Shopper { m: CharacterModel; pos: THREE.Vector3; wp: [number, number][]; idx: number; speed: number; floor: number }
interface Shelf { x: number; z: number }
interface Esc { x: number; z0: number; z1: number; y0: number; y1: number; steps: THREE.Mesh[]; off: number }

export class RoomDeptStore implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private disposed = false;
  private group = new THREE.Group();
  private stepMat = mats.unique({ color: 0xb8bec4, roughness: 0.35, metalness: 0.7, emissive: 0xffd76a, emissiveIntensity: 0.4 });
  private liftCabin!: THREE.Mesh;
  private car: Vehicle | null = null;
  private crateH = inst.add('box', { x: CX, y: 1, z: CZ, sx: 0.7, sy: 0.7, sz: 0.7, color: 0xb07a3a, owner: null });
  private luckyHud: HTMLDivElement; private lastLucky = '';
  private load = false; private loadLeft = 0; private banked = 0; private streak = 0; private carrying = false;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement; private pTitle: HTMLDivElement; private pBody: HTMLDivElement; private pFill: HTMLDivElement;
  private pFillInner!: HTMLDivElement;
  private lastHint = ''; private lastHintOp = '';
  private lastShiftBody = ''; private lastShiftFill = '';
  private lastMenuTitle = ''; private lastMenuBody = ''; private lastPanelDisp = '';
  private teleportVec = new THREE.Vector3();
  private doorPivot = new THREE.Group(); private doorCol!: RAPIER.Collider; private doorOpen = 0;
  private light = new THREE.PointLight(0xffe2b8, 0, 40, 1.5);
  private light2 = new THREE.PointLight(0xffe2b8, 0, 40, 1.5);
  private light3 = new THREE.PointLight(0xffe2b8, 0, 40, 1.5);
  private people: CharacterModel[] = []; private shoppers: Shopper[] = [];
  private shelves: Shelf[] = []; private markers: THREE.Mesh[] = [];
  private escs: Esc[] = []; private dummy = new THREE.Object3D(); private col = new THREE.Color();
  private visible = false; private mode: 'none' | 'shift' | 'menu' = 'none';
  private shiftNext = 0; private shiftLeft = 0; private holdT = 0;
  private menuSel = 0; private menuPrev: ReturnType<typeof Outfits.load> | null = null;
  private riding = false; private rideT = 0; private rideEsc!: Esc; private rideUp = true; private rides = 0;
  private snackCd = 0; private thiefT = 90; private thief: CharacterModel | null = null; private thiefIdx = 0; private thiefPos = new THREE.Vector3();
  private outfit = (() => { try { return localStorage.getItem('havocbay-deptstore') ?? ''; } catch { return ''; } })();

  constructor(private game: Game) {
    (game as any).deptstore = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center;white-space:nowrap';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;background:rgba(20,28,32,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:40;display:none;text-align:center;box-shadow:0 0 34px rgba(201,162,39,.3)';
    this.pTitle = document.createElement('div'); this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;margin-bottom:6px;color:#ffd76a';
    this.pBody = document.createElement('div'); this.pBody.style.cssText = 'font-size:17px;line-height:1.5;min-height:50px';
    this.pFill = document.createElement('div'); this.pFill.style.cssText = 'height:12px;margin-top:10px;background:#2a2a22;border:1px solid #c9a227;border-radius:6px;overflow:hidden';
    const fillInner = document.createElement('div'); fillInner.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#3a9a5a,#ffd76a)'; fillInner.id = 'deptstore-fill';
    this.pFillInner = fillInner;
    this.pFill.appendChild(fillInner);
    this.panel.append(this.pTitle, this.pBody, this.pFill);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.luckyHud = document.createElement('div');
    this.luckyHud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.luckyHud);
    this.build(); this.buildFront(); this.buildPeople();
    if ('sedan' in VEHICLE_SPECS) { this.car = game.spawnVehicle('sedan', new THREE.Vector3(CX - 6, 0.9, -239.5), Math.PI / 2, 0x2a6fd8); this.car.input.handbrake = true; }
    this.crateH.setVisible(false);
    this.light.position.set(CX, FY + 3.6, CZ); this.light2.position.set(CX, F2 + 3.2, CZ); this.light3.position.set(CX, F3 + 3.2, CZ);
    this.group.add(this.light, this.light2, this.light3);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    const p = this.game.player.position;
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, floors: 3, shoppers: this.shoppers.length,
      people: this.people.length, restocking: this.mode === 'shift', shift: this.mode === 'shift' ? this.shiftNext : 0,
      outfit: this.outfit, riding: this.riding, rides: this.rides, shoplifter: !!this.thief, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
      luckyLoad: this.load, banked: this.banked, streak: this.streak, carrying: this.carrying, loadLeft: Math.ceil(this.loadLeft) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    return this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.8));
  }
  private sign(text: string, w: number, color: string): THREE.Mesh {
    const h = w * 0.16;
    const tex = canvasTex(Math.max(256, w * 64), Math.round(Math.max(256, w * 64) * 0.16), (g) => {
      const cw = g.canvas.width, ch = g.canvas.height;
      g.fillStyle = '#10131a'; g.fillRect(0, 0, cw, ch);
      g.font = `bold ${Math.round(ch * 0.5)}px Rajdhani, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = color; g.shadowBlur = 14; g.fillStyle = '#ffffff'; g.fillText(text, cw / 2, ch / 2);
    });
    return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
  }

  private build() {
    const k = new DressKit(256);
    k.box(CX, FY - 0.12, CZ, W + 0.6, 0.12, D + 0.6, 0x8a8a86);
    for (const fy of [FY, F2, F3]) { // floor tiles + upper deck slabs
      for (let u = -W / 2; u < W / 2 - 0.1; u += 2) for (let v = -D / 2; v < D / 2 - 0.1; v += 2)
        k.box(this.X(u + 1), fy, this.Z(v + 1), 2, 0.02, 2, ((u / 2 + v / 2 + (fy === F2 ? 1 : 0)) | 0) % 2 ? 0xd8d2c4 : 0xece6d8, 0, 0, 2);
    }
    // shell: north wall with 4 m door gap, other walls full height
    for (const s of [-1, 1]) {
      k.box(this.X(s * 11), FY, this.Z(-D / 2), 10, ROOF - FY, 0.15, CREAM);
      k.box(this.X(s * W / 2), FY, CZ, 0.15, ROOF - FY, D, CREAM);
      k.box(this.X(s * 11), FY, this.Z(D / 2), 10, ROOF - FY, 0.15, CREAM);
    }
    k.box(CX, FY + 2.6, this.Z(-D / 2), 4, ROOF - FY - 2.6, 0.15, CREAM);
    // glass roof
    for (let i = -3; i <= 3; i++) k.box(CX, ROOF, this.Z(i * 2.2), W, 0.18, 0.18, TEAL);
    const roofGlass = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.4, D - 0.4), mats.std({ color: 0xbfe4f0, transparent: true, opacity: 0.16, roughness: 0.05, metalness: 0.4, depthWrite: false, side: THREE.DoubleSide }));
    roofGlass.rotation.x = -Math.PI / 2; roofGlass.position.set(CX, ROOF + 0.1, CZ); roofGlass.renderOrder = 3; this.group.add(roofGlass);
    // deck colliders (full slabs; escalator rides teleport over them)
    this.solid(CX, F2 - 0.1, CZ, W / 2, 0.1, D / 2); this.solid(CX, F3 - 0.1, CZ, W / 2, 0.1, D / 2);
    this.solid(CX, FY, this.Z(-D / 2), W / 2, (ROOF - FY) / 2, 0.08);
    for (const s of [-1, 1]) { this.solid(this.X(s * 11), FY, this.Z(-D / 2), 5, (ROOF - FY) / 2, 0.08); this.solid(this.X(s * W / 2), FY, CZ, 0.08, (ROOF - FY) / 2, D / 2); this.solid(this.X(s * 11), FY, this.Z(D / 2), 5, (ROOF - FY) / 2, 0.08); }
    this.solid(CX, FY + 2.6, this.Z(-D / 2), 2, (ROOF - FY - 2.6) / 2, 0.08);
    const dg = new THREE.BoxGeometry(4, 2.58, 0.05).translate(2, 1.29, 0);
    this.doorPivot.add(new THREE.Mesh(dg, mats.std({ color: TEAL, roughness: 0.35, metalness: 0.5 })));
    this.doorPivot.position.set(this.X(-2), FY, this.Z(-D / 2)); this.group.add(this.doorPivot);
    this.doorCol = this.solid(CX, FY, this.Z(-D / 2), 2, 1.3, 0.06);
    const main = this.sign('GRAND STORE', 13, '#ffd76a'); main.position.set(CX, ROOF + 1.1, this.Z(-D / 2) - 0.15); main.rotation.y = Math.PI; this.group.add(main);
    this.escalator(k, 10, FY, F2); this.escalator(k, -10, F2, F3);
    this.groundFloor(k); this.secondFloor(k); this.thirdFloor(k);
    for (const fy of [FY, F2, F3]) for (const [u, v] of [[-10, -4], [0, -4], [10, -4], [-10, 4], [0, 4], [10, 4]] as [number, number][]) {
      k.box(this.X(u), fy + 4.2, this.Z(v), 0.015, 0.5, 0.015, DARK);
      k.prism(this.X(u), fy + 3.55, this.Z(v), 0.22, 0.24, GOLD, 10);
      k.lump(this.X(u), fy + 3.4, this.Z(v), 0.09, 0.09, 0.09, 0xfff0d0, 0, 1.8);
    }
    k.flush(this.group, 'deptstore', sharedDressMaterial(), 420, true);
  }

  private escalator(k: DressKit, x: number, y0: number, y1: number) {
    const z0 = 2.5, z1 = -4.5, len = Math.hypot(z1 - z0, y1 - y0);
    const g = new THREE.Group(); g.position.set(this.X(x), (y0 + y1) / 2, this.Z((z0 + z1) / 2)); g.rotation.x = 0.47; this.group.add(g);
    g.add(new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.16, len + 0.4), mats.std({ color: 0x3a3d42, roughness: 0.5, metalness: 0.5 })));
    const steps: THREE.Mesh[] = [];
    for (let i = 0; i < 12; i++) { const s = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.06, 0.34), this.stepMat); s.position.set(0, 0.12, -len / 2 + 0.4 + i * (len - 0.6) / 11); g.add(s); steps.push(s); }
    for (const s of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.07, len + 0.4), mats.std({ color: GOLD, roughness: 0.3, metalness: 0.7 }));
      rail.position.set(s * 0.58, 0.85, 0); g.add(rail);
    }
    this.escs.push({ x: this.X(x), z0: this.Z(z0), z1: this.Z(z1), y0, y1, steps, off: 0 });
    k.box(this.X(x), y0, this.Z(z0 + 0.3), 1.3, 0.9, 0.15, DARK); k.box(this.X(x), y1, this.Z(z1 - 0.3), 1.3, 0.9, 0.15, DARK);
  }

  private groundFloor(k: DressKit) {
    // 4 grocery shelf rows (west/central) + housewares east; goods are one InstancedMesh
    const goods: { x: number; y: number; z: number; c: number }[] = [];
    const cols = [0xf2c230, 0x36d8ff, 0xff5a6a, 0x3a9a5a, 0xe8e0d0, 0x8a5ae0];
    for (let r = 0; r < 4; r++) {
      const u = -10.5 + r * 3.2, z = this.Z(-2);
      k.box(this.X(u), FY, z, 1.1, 1.9, 10, WOOD); k.box(this.X(u), FY + 1.95, z, 1.2, 0.08, 10.1, TEAL);
      this.solid(this.X(u), FY, z, 0.55, 0.95, 5);
      for (let lv = 0; lv < 3; lv++) for (let i = 0; i < 12; i++)
        goods.push({ x: this.X(u) + (i % 2 ? 0.32 : -0.32), y: FY + 0.45 + lv * 0.55, z: z - 4.5 + i * 0.82, c: cols[(i + lv * 2) % 6] });
      this.shelves.push({ x: this.X(u) + 1.2, z: z - 2.5 });
    }
    for (let i = 0; i < 3; i++) { // housewares wall units, east
      k.box(this.X(12.6), FY, this.Z(-4 + i * 4), 0.8, 2.1, 3.4, DARK);
      this.solid(this.X(12.6), FY, this.Z(-4 + i * 4), 0.4, 1.05, 1.7);
    }
    // tills along the south wall
    for (let i = -1; i <= 1; i++) {
      k.box(this.X(i * 7), FY, this.Z(6.6), 3.4, 1.0, 0.8, WOOD); k.box(this.X(i * 7), FY + 1.0, this.Z(6.6), 3.5, 0.05, 0.85, CREAM);
      k.box(this.X(i * 7 - 0.8), FY + 1.3, this.Z(6.6), 0.6, 0.5, 0.4, DARK); // till / scanner
      this.solid(this.X(i * 7), FY, this.Z(6.6), 1.7, 0.5, 0.4);
    }
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.42, 0.3), mats.std({ roughness: 0.5 }), goods.length);
    goods.forEach((g, i) => { this.dummy.position.set(g.x, g.y, g.z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); mesh.setMatrixAt(i, this.dummy.matrix); mesh.setColorAt(i, this.col.setHex(g.c)); });
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.name = 'deptstore-goods'; this.group.add(mesh);
    // shift markers (hidden until a shift runs)
    for (const s of this.shelves) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.7, 0.16), mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.8, roughness: 0.4 }));
      m.position.set(s.x, FY + 0.45, s.z); m.visible = false; m.name = 'deptstore-marker'; this.group.add(m); this.markers.push(m);
    }
    const s = this.sign('GROCERIES', 4.5, '#3a9a5a'); s.position.set(this.X(-6), FY + 3.1, this.Z(-7.85)); this.group.add(s);
  }

  private secondFloor(k: DressKit) {
    const depts: [string, number, number, number][] = [['THREADS', -9, -4, 0x36d8ff], ['KICKS', 9, -4, 0xff5a6a], ['HATS & COATS', -9, 4, 0xf2c230], ['NEON LAB', 9, 4, 0xb46ae0]];
    const racks: { x: number; z: number; c: number }[] = [];
    for (const [name, u, v, accent] of depts) {
      for (let r = 0; r < 3; r++) {
        const rx = this.X(u - 2.4 + r * 2.4), rz = this.Z(v);
        k.box(rx, F2, rz, 0.1, 1.7, 3.6, DARK); k.box(rx, F2 + 1.7, rz, 2.2, 0.06, 3.6, accent, 0, 0.3);
        this.solid(rx, F2, rz, 0.06, 0.85, 1.8);
        for (let i = 0; i < 8; i++) racks.push({ x: rx + (i % 2 ? 0.9 : -0.9), z: rz - 1.5 + i * 0.43, c: [0xe86a3a, 0x36d8ff, 0xf2d23a, 0xffffff, 0x3a9a5a, 0xff5a6a][i % 6] });
      }
      // mannequin: stand + torso prism
      k.prism(this.X(u), F2, this.Z(v - 2.2), 0.05, 1.4, DARK, 6); k.prism(this.X(u), F2 + 1.6, this.Z(v - 2.2), 0.42, 1.0, accent, 10);
      const sg = this.sign(name, 4.2, '#ffffff'); sg.position.set(this.X(u), F2 + 3.0, this.Z(v - 2.6)); this.group.add(sg);
    }
    // changing rooms on the north wall
    for (const u of [-4, 4]) {
      k.box(this.X(u), F2, this.Z(-7.4), 3.2, 2.4, 0.12, WOOD);
      k.box(this.X(u), F2, this.Z(-7.4), 3.2, 0.08, 0.2, TEAL);
      this.solid(this.X(u), F2, this.Z(-7.4), 1.6, 1.2, 0.1);
      const sg = this.sign('CHANGING ROOM', 3.2, '#ffd76a'); sg.position.set(this.X(u), F2 + 2.8, this.Z(-7.3)); this.group.add(sg);
    }
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.34, 0.5, 0.34), mats.std({ roughness: 0.6 }), racks.length);
    racks.forEach((r, i) => { this.dummy.position.set(r.x, F2 + 1.35, r.z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix(); mesh.setMatrixAt(i, this.dummy.matrix); mesh.setColorAt(i, this.col.setHex(r.c)); });
    mesh.instanceMatrix.needsUpdate = true; if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.name = 'deptstore-racks'; this.group.add(mesh);
  }

  private thirdFloor(k: DressKit) {
    // food court tables (west), toy counter (east), terrace strip along the south
    for (const [u, v] of [[-9, -3], [-9, 3], [-4, -3], [-4, 3]] as [number, number][]) {
      k.prism(this.X(u), F3, this.Z(v), 0.05, 0.72, DARK, 6); k.prism(this.X(u), F3 + 0.72, this.Z(v), 0.55, 0.05, WOOD, 12);
      for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) k.box(this.X(u + Math.cos(a) * 0.85), F3, this.Z(v + Math.sin(a) * 0.85), 0.42, 0.45, 0.42, TEAL);
      this.solid(this.X(u), F3, this.Z(v), 0.5, 0.4, 0.5);
    }
    k.box(this.X(9), F3, this.Z(0), 5.5, 1.05, 1.2, WOOD); k.box(this.X(9), F3 + 1.05, this.Z(0), 5.6, 0.05, 1.3, RED, 0, 0.3);
    for (let i = 0; i < 7; i++) k.lump(this.X(7.2 + i * 0.6), F3 + 1.2, this.Z(0), 0.16, 0.14, 0.16, [0xf2d23a, 0xff5a6a, 0x36d8ff, 0x8a5ae0][i % 4], 0, 0.4);
    this.solid(this.X(9), F3, this.Z(0), 2.75, 0.52, 0.6);
    const toy = this.sign('TOYS', 3.4, '#ff5a6a'); toy.position.set(this.X(9), F3 + 2.6, this.Z(0.75)); toy.rotation.y = Math.PI; this.group.add(toy);
    // roof terrace: planter line + pergola beams along the south edge
    for (let i = 0; i < 6; i++) {
      k.box(this.X(-12 + i * 4.8), F3, this.Z(7.2), 3.6, 0.5, 0.8, 0x6a6a5a);
      k.lump(this.X(-12 + i * 4.8), F3 + 0.7, this.Z(7.2), 0.5, 0.4, 0.4, 0x3a9a5a, 0, 0.1);
    }
    for (let i = 0; i <= 6; i++) k.box(this.X(-13 + i * 4.3), F3 + 2.4, this.Z(6.4), 0.15, 0.15, 2.2, WOOD);
    k.box(CX, F3 + 2.6, this.Z(7.4), W - 1, 0.12, 0.12, WOOD);
  }

  private buildFront() {
    const steel = mats.std({ color: 0x6a7078, roughness: 0.4, metalness: 0.8 });
    const glass = mats.std({ color: 0xbfe4f0, transparent: true, opacity: 0.22, roughness: 0.05, metalness: 0.4, depthWrite: false, side: THREE.DoubleSide });
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); parts.push(g); };
    for (let i = 0; i <= 7; i++) add(0.18, 3.4, 0.18, CX - 13.5 + i * 3.86, FY + 1.7, -213.35); // mullions
    add(28, 0.3, 0.3, CX, FY + 3.5, -213.35); add(28, 0.25, 2.4, CX, FY + 3.45, -212.2); // header + canopy
    for (const s of [-1, 1]) add(0.18, 3.45, 0.18, CX + s * 13.8, FY + 1.7, -214.4); // canopy posts
    const lx = this.X(12.3), lz = this.Z(-1);
    for (const [dx, dz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]] as const) add(0.12, 9.2, 0.12, lx + dx, FY + 4.6, lz + dz); // lift shaft posts
    const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (merged) { const m = new THREE.Mesh(merged, steel); m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    for (let i = 0; i < 7; i++) { const p = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 3.3), glass); p.position.set(CX - 11.57 + i * 3.86, FY + 1.65, -213.35); p.rotation.y = Math.PI; this.group.add(p); }
    // glass lift shaft beside the first escalator, with a travelling cabin and lamp strip
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(1.4, 9.2, 1.4), glass); shaft.position.set(lx, FY + 4.6, lz); this.group.add(shaft);
    this.liftCabin = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.7, 1.1), this.stepMat); this.liftCabin.position.set(lx, FY + 1, lz); this.group.add(this.liftCabin);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.08, 0.08), this.stepMat); lamp.position.set(lx, ROOF + 0.2, lz - 0.75); this.group.add(lamp);
    props.add(this.group, 'sign', { x: CX - 10, z: -215.2, rotY: Math.PI, scale: 1.7, text: 'GRAND STORE', color: GOLD });
    props.add(this.group, 'lamp', { x: CX + 10, z: -215.2, rotY: Math.PI });
    props.add(this.group, 'floodlight', { x: CX + 12.5, z: -212.2, rotY: Math.PI, color: 0xffe2a8 });
    props.add(this.group, 'stall', { x: CX - 5, z: -215.5, rotY: Math.PI, text: 'LUCKY LOAD', color: GOLD });
    props.add(this.group, 'desk', { x: CX + 5, z: -215.5, rotY: Math.PI, text: 'TICKETS' });
    props.add(this.group, 'cones', { x: CX, z: -216.8, rotY: Math.PI });
  }
  private setLucky(s: string) { if (s !== this.lastLucky) { this.lastLucky = s; this.luckyHud.textContent = s; this.luckyHud.style.display = s ? '' : 'none'; } }
  private startLoad() { if (this.load) return; this.load = true; this.loadLeft = 120; this.banked = 0; this.streak = 0; this.carrying = false; this.crateH.setVisible(false); this.game.bus.emit('toast', { big: 'LUCKY LOAD', small: 'Carry crates up the escalator - 6 banked pays the bonus' }); }
  private endLoad(payBonus: boolean) {
    const done = this.banked; this.load = false; this.carrying = false; this.crateH.setVisible(false); this.setLucky('');
    if (payBonus && done >= 6) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'lucky load bonus' }); this.game.bus.emit('toast', { big: 'LOAD BANKED', small: `${done} crates: +${PAY.job} dollars bonus` }); }
    else this.game.bus.emit('toast', { big: 'LOAD OVER', small: `${done} crates banked` });
  }
  private bankCrate() {
    if (this.streak >= 4) { // slipped step: whole load back, -10 s, streak resets
      this.streak = 0; this.loadLeft = Math.max(0, this.loadLeft - 10); this.game.bus.emit('toast', { big: 'SLIPPED!', small: 'The load went back down - 10 seconds lost' });
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.banked++; this.streak++;
      const pay = Math.round(PAY.petty * Math.pow(1.25, this.streak - 1));
      this.game.bus.emit('cash', { amount: pay, reason: 'lucky load crate' });
      this.game.bus.emit('toast', { big: `CRATE ${this.banked}/6`, small: `+${pay} dollars - next pays ${Math.round(PAY.petty * Math.pow(1.25, this.streak))}` });
    }
    this.carrying = false; this.crateH.setVisible(false);
    if (this.banked >= 6) this.endLoad(true); else if (this.loadLeft <= 0) this.endLoad(false);
  }
  private offerLoad() {
    const p = this.game.player.position, interact = (this.game as any).interact;
    if (!interact?.offer || this.game.player.vehicle || this.game.dead || this.mode !== 'none' || this.riding) return;
    const near = (x: number, z: number, r: number, fy: number) => Math.hypot(p.x - x, p.z - z) < r && Math.abs(p.y - fy) < 2.5;
    if (!this.load) { if (near(CX, -215.5, 3.5, FY)) interact.offer({ id: 'deptstore-lucky', x: CX, y: 1, z: -215.5, r: 3.5, priority: 3, label: `Lucky Load - carry crates up, 6 banked pays ${PAY.job} dollars`, act: () => this.startLoad() }); return; }
    if (this.carrying) return;
    if (near(this.X(10), this.Z(2.5), 3, FY)) interact.offer({ id: 'deptstore-carry', x: this.X(10), y: 1, z: this.Z(2.5), r: 3, priority: 4, label: this.streak >= 4 ? 'Carry a crate up - it will slip!' : `Carry a crate up - next pays ${Math.round(PAY.petty * Math.pow(1.25, this.streak))} dollars`, act: () => { this.carrying = true; this.crateH.setVisible(true); this.riding = true; this.rideUp = true; this.rideEsc = this.escs[0]; this.rideT = 0; this.game.player.frozen = true; this.teleportVec.set(this.rideEsc.x, this.rideEsc.y0, this.rideEsc.z0); this.game.player.teleport(this.teleportVec); } });
    else if (near(CX, -215.5, 3.5, FY)) interact.offer({ id: 'deptstore-bank', x: CX, y: 1, z: -215.5, r: 3.5, priority: 3, label: 'End Lucky Load', act: () => this.endLoad(this.banked >= 6) });
  }
  private person(floor: number, x: number, z: number, yaw: number, clip: 'idle' | 'walk'): CharacterModel {
    const m = new CharacterModel(Math.random() < 0.5 ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', Math.random() < 0.5, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, floor, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push(m);
    return m;
  }

  private buildPeople() {
    const floors: { y: number; loops: [number, number][][] }[] = [
      { y: FY, loops: [[[ -6, -4], [6, -4], [6, 4], [-6, 4]], [[-12, 0], [-2, 0], [-12, 5], [-2, 5]]] },
      { y: F2, loops: [[[-12, -5], [12, -5], [12, 5], [-12, 5]], [[-12, 0], [12, 0], [12, 3], [-12, 3]]] },
      { y: F3, loops: [[[-12, -4], [-2, -4], [-2, 4], [-12, 4]], [[0, -4], [12, -4], [12, 4], [0, 4]]] },
    ];
    for (let f = 0; f < 3; f++) for (let i = 0; i < (f === 2 ? 4 : 6); i++) {
      const loop = floors[f].loops[i % 2], start = loop[i % loop.length];
      const m = this.person(floors[f].y, this.X(start[0]), this.Z(start[1]), 0, 'walk');
      this.shoppers.push({ m, pos: new THREE.Vector3(this.X(start[0]), floors[f].y, this.Z(start[1])), wp: loop.map(([u, v]) => [this.X(u), this.Z(v)] as [number, number]), idx: (i % loop.length + 1) % loop.length, speed: 1.0 + (i % 3) * 0.15, floor: floors[f].y });
    }
    // 2 staff + 1 security guard, idle
    this.person(FY, this.X(0), this.Z(5.4), Math.PI, 'idle');
    this.person(F2, this.X(-9), this.Z(-2.4), Math.PI / 2, 'idle');
    this.person(F2, this.X(9), this.Z(2.4), -Math.PI / 2, 'idle');
  }

  private startShift() {
    this.mode = 'shift'; this.shiftNext = 0; this.shiftLeft = 300; this.holdT = 0;
    this.lastPanelDisp = 'block'; this.panel.style.display = 'block'; this.pTitle.textContent = 'RESTOCK SHIFT';
    this.game.bus.emit('toast', { big: 'SHIFT STARTED', small: 'Restock the 8 marked shelves in order - hold E for 2 s each' });
  }
  private endShift(pay: boolean) {
    const done = this.shiftNext; this.mode = 'none'; this.holdT = 0; this.lastPanelDisp = 'none'; this.panel.style.display = 'none';
    for (const m of this.markers) m.visible = false;
    if (pay && done > 0) {
      const amount = Math.min(300, 150 + 18 * done);
      this.game.bus.emit('cash', { amount, reason: 'deptstore restock shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${done}/8 shelves restocked: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No shelves restocked - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The till clerk shakes her head' });
  }
  private setHint(s: string, op: string) { if (s !== this.lastHint) { this.lastHint = s; this.hint.textContent = s; } if (op !== this.lastHintOp) { this.lastHintOp = op; this.hint.style.opacity = op; } }
  private setPanel(d: string) { if (d !== this.lastPanelDisp) { this.lastPanelDisp = d; this.panel.style.display = d; } }
  private updateShift(dt: number) {
    this.shiftLeft -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    const s = this.shelves[this.shiftNext];
    if (!s) { this.endShift(true); return; }
    for (let i = 0; i < this.markers.length; i++) this.markers[i].visible = i === this.shiftNext;
    const p = this.game.player.position;
    const near = Math.hypot(p.x - s.x, p.z - s.z) < 2.2 && Math.abs(p.y - FY) < 2.5;
    if (near && this.game.input.down('KeyE')) {
      this.holdT += dt;
      const pct = Math.round(this.holdT / 2 * 100);
      const body = `SHELF ${this.shiftNext + 1}/8 - HOLD E ${pct}% - ${Math.ceil(this.shiftLeft)} s left`;
      if (body !== this.lastShiftBody) { this.lastShiftBody = body; this.pBody.textContent = body; }
      const fill = `${pct}%`;
      if (fill !== this.lastShiftFill) { this.lastShiftFill = fill; this.pFillInner.style.width = fill; }
      if (this.holdT >= 2) { this.holdT = 0; this.shiftNext++; this.lastShiftFill = ''; this.pFillInner.style.width = '0%'; if (this.shiftNext >= this.shelves.length) this.endShift(true); }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      const body = `NEXT SHELF ${this.shiftNext + 1}/8 - go to the pulsing marker - ${Math.ceil(this.shiftLeft)} s left`;
      if (body !== this.lastShiftBody) { this.lastShiftBody = body; this.pBody.textContent = body; }
      const fill = `${Math.round(this.holdT / 2 * 100)}%`;
      if (fill !== this.lastShiftFill) { this.lastShiftFill = fill; this.pFillInner.style.width = fill; }
    }
  }

  private openMenu() {
    this.mode = 'menu'; this.menuSel = 0; this.menuPrev = Outfits.load();
    this.lastPanelDisp = 'block'; this.panel.style.display = 'block';
  }
  private endMenu(buy: boolean) {
    if (!this.menuPrev) return;
    if (!buy) this.game.player.applyLook(Outfits.look(this.menuPrev));
    this.menuPrev = null; this.mode = 'none'; this.lastPanelDisp = 'none'; this.panel.style.display = 'none';
    if (!buy) return;
    const d = OUT[this.menuSel];
    if (this.game.player.cash < d.price) { this.game.bus.emit('toast', { big: 'TIDEWATER & MAIN', small: `${d.name} is ${d.price} dollars` }); return; }
    this.game.bus.emit('cash', { amount: -d.price, reason: `deptstore ${d.key} outfit` });
    this.game.player.setOutfit(d.outfit);
    try { localStorage.setItem('havocbay-deptstore', d.key); } catch { /* ignore */ }
    this.outfit = d.key;
    this.game.bus.emit('toast', { big: 'TRYING ON', small: `${d.name} - ${d.blurb} - ${d.price} dollars` });
  }

  update(dt: number) {
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < 600;
    if (!near) { if (this.visible) { this.visible = false; this.group.visible = false; this.setHint(this.lastHint, '0'); this.setPanel('none'); if (this.mode === 'shift') this.mode = 'none'; } if (this.load) this.endLoad(false); this.setLucky(''); return; }
    if (!this.visible) { this.visible = true; this.group.visible = true; }
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    this.snackCd = Math.max(0, this.snackCd - dt);
    this.light.intensity = 0.4 + this.game.gfx.night * 3.2;
    this.light2.intensity = 0.4 + this.game.gfx.night * 3.2;
    this.light3.intensity = 0.4 + this.game.gfx.night * 3.2;
    const dDoor = Math.hypot(p.x - CX, p.z - this.Z(-D / 2));
    this.doorOpen = THREE.MathUtils.clamp(this.doorOpen + ((dDoor < 2.4 && Math.abs(p.y - FY) < 2.5 ? 1 : -1)) * dt / 0.4, 0, 1);
    if (this.doorOpen > 0 && this.doorCol.isEnabled()) this.doorCol.setEnabled(false);
    if (this.doorOpen === 0 && !this.doorCol.isEnabled()) this.doorCol.setEnabled(true);
    this.doorPivot.rotation.y = this.doorOpen * this.doorOpen * (3 - 2 * this.doorOpen) * 1.9;
    for (const e of this.escs) {
      e.off = (((e.off + dt * 0.9) % 7.6) + 7.6) % 7.6;
      for (let i = 0; i < e.steps.length; i++) e.steps[i].position.z = -3.8 + ((i * 7.6 / 12 + e.off) % 7.6);
    }
    this.stepMat.emissiveIntensity = 0.35 + 0.25 * Math.sin(this.game.time * 3);
    const liftPhase = this.game.time * 0.12 % 2; this.liftCabin.position.y = FY + 1 + (liftPhase < 1 ? liftPhase : 2 - liftPhase) * 7.2;
    if (this.load) {
      this.loadLeft -= dt;
      if (this.loadLeft <= 0) this.endLoad(false);
      else { this.setLucky(`LUCKY LOAD ${this.banked}/6 - ${Math.ceil(this.loadLeft)}s - streak ${this.streak}`); this.game.frameBlips.push({ x: this.X(10), z: this.Z(2.5), color: '#ffd23f' }); }
      if (this.carrying) this.crateH.set(p.x, p.y + 1.1, p.z, 0.7);
    }
    this.offerLoad();
    if (this.riding) {
      this.rideT += dt;
      const e = THREE.MathUtils.clamp(this.rideT / 4.5, 0, 1), s = e * e * (3 - 2 * e);
      const fromZ = this.rideUp ? this.rideEsc.z0 : this.rideEsc.z1, toZ = this.rideUp ? this.rideEsc.z1 : this.rideEsc.z0;
      const fromY = this.rideUp ? this.rideEsc.y0 : this.rideEsc.y1, toY = this.rideUp ? this.rideEsc.y1 : this.rideEsc.y0;
      this.teleportVec.set(this.rideEsc.x, fromY + (toY - fromY) * s, fromZ + (toZ - fromZ) * s);
      this.game.player.teleport(this.teleportVec);
      if (e >= 1) { this.riding = false; this.game.player.frozen = false; this.rides++; if (this.carrying) this.bankCrate(); else this.game.bus.emit('toast', { big: this.rideUp ? 'UP A FLOOR' : 'DOWN A FLOOR', small: 'Escalator ride complete. Mind the step.' }); }
    }
    const open = this.open();
    for (const m of this.people) { m.object.visible = open; if (open) m.update(dt); }
    if (open) for (const s of this.shoppers) {
      const target = s.wp[s.idx], dx = target[0] - s.pos.x, dz = target[1] - s.pos.z, dist = Math.hypot(dx, dz);
      if (dist < 0.3) s.idx = (s.idx + 1) % s.wp.length;
      else { const step = Math.min(s.speed * dt, dist); s.pos.x += (dx / dist) * step; s.pos.z += (dz / dist) * step; s.m.object.position.copy(s.pos); s.m.object.rotation.y = Math.atan2(dx, dz); }
    }
    // shoplifter: spawn, race the ground-floor loop, catch within 5 m
    if (open && !this.thief) {
      this.thiefT -= dt;
      if (this.thiefT <= 0) {
        this.thiefT = 75 + Math.random() * 45;
        const m = this.person(FY, this.X(-12), this.Z(-6), 0, 'walk');
        this.thief = m; this.thiefIdx = 0; this.thiefPos.set(this.X(-12), FY, this.Z(-6));
        this.game.bus.emit('toast', { big: 'SHOPLIFTER!', small: 'A runner is bolting down the ground floor - catch them for 50 dollars' });
      }
    } else if (this.thief) {
      const loop: [number, number][] = [[-12, -6], [12, -6], [12, 6], [-12, 6]];
      const target = loop[this.thiefIdx];
      const dx = this.X(target[0]) - this.thiefPos.x, dz = this.Z(target[1]) - this.thiefPos.z, dist = Math.hypot(dx, dz);
      if (dist < 0.5) { this.thiefIdx = (this.thiefIdx + 1) % 4; if (this.thiefIdx === 0 && this.thiefPos.x > CX) { this.thief.object.visible = false; this.thief = null; } }
      else { const step = Math.min(3.6 * dt, dist); this.thiefPos.x += (dx / dist) * step; this.thiefPos.z += (dz / dist) * step; this.thief.object.position.copy(this.thiefPos); this.thief.object.rotation.y = Math.atan2(dx, dz); }
      if (this.thief && Math.hypot(p.x - this.thiefPos.x, p.z - this.thiefPos.z) < 5 && Math.abs(p.y - FY) < 2.5) {
        this.game.bus.emit('cash', { amount: 50, reason: 'shoplifter caught' });
        this.game.bus.emit('toast', { big: 'CAUGHT!', small: 'Shoplifter stopped - +50 dollars' });
        this.thief.object.visible = false; this.thief = null;
      }
    }
    if (this.mode === 'shift') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !open) { this.endShift(false); return; }
      this.updateShift(dt); this.setHint(this.lastHint, '0'); return;
    }
    if (this.mode === 'menu') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.endMenu(false); this.setHint(this.lastHint, '0'); return; }
      if (this.game.input.pressed('KeyA')) this.menuSel = (this.menuSel + OUT.length - 1) % OUT.length;
      if (this.game.input.pressed('KeyD')) this.menuSel = (this.menuSel + 1) % OUT.length;
      const d = OUT[this.menuSel];
      if (this.menuPrev) { const cur = Outfits.load(); cur.outfit = d.outfit; this.game.player.applyLook(Outfits.look(cur)); }
      const mt = `TRY ON: ${d.name} - ${d.price} DOLLARS`, mb = `${d.blurb} - A/D to browse, E to buy, Q to put it back`;
      if (mt !== this.lastMenuTitle) { this.lastMenuTitle = mt; this.pTitle.textContent = mt; }
      if (mb !== this.lastMenuBody) { this.lastMenuBody = mb; this.pBody.textContent = mb; }
      this.setPanel('block');
      if (this.game.input.pressed('KeyE')) { this.endMenu(true); this.setHint(this.lastHint, '0'); }
      else if (this.game.input.pressed('KeyQ')) { this.endMenu(false); this.setHint(this.lastHint, '0'); }
      return;
    }
    if (this.riding || this.game.player.vehicle) { this.setHint(this.lastHint, '0'); return; }
    if (!open) { this.setHint('TIDEWATER & MAIN - CLOSED (09:00-22:00)', Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0'); return; }
    let dTill = 99, dChange = 99, dSnack = 99, dEsc = 99;
    if (Math.abs(p.y - FY) < 2.5) for (const u of [-7, 0, 7]) { const dd = Math.hypot(p.x - this.X(u), p.z - this.Z(5.2)); if (dd < dTill) dTill = dd; }
    if (Math.abs(p.y - F2) < 2.5) for (const u of [-4, 4]) { const dd = Math.hypot(p.x - this.X(u), p.z - this.Z(-6.4)); if (dd < dChange) dChange = dd; }
    if (Math.abs(p.y - F3) < 2.5) for (const uv of [[-9, -3], [-9, 3], [-4, -3], [-4, 3]] as const) { const dd = Math.hypot(p.x - this.X(uv[0]), p.z - this.Z(uv[1])); if (dd < dSnack) dSnack = dd; }
    let escUp: Esc | undefined, escDown: Esc | undefined;
    for (const e of this.escs) {
      if (Math.abs(p.y - e.y0) < 2.5) { const dd = Math.hypot(p.x - e.x, p.z - (e.z0 + 1)); if (dd < dEsc) dEsc = dd; if (dd < 2.2 && !escUp) escUp = e; }
      if (Math.abs(p.y - e.y1) < 2.5) { const dd = Math.hypot(p.x - e.x, p.z - (e.z1 - 1)); if (dd < dEsc) dEsc = dd; if (dd < 2.2 && !escDown) escDown = e; }
    }
    const hintText = escUp ? 'E - Ride escalator up' : escDown ? 'E - Ride escalator down' : dTill < 2.4 ? 'E - Start restock shift (5 min)' : dChange < 2.4 ? 'E - Try on an outfit' : dSnack < 2.4 ? 'E - Food court snack · 8 dollars · +20 HP' : '';
    this.setHint(hintText, hintText ? '1' : '0');
    if (!this.game.input.pressed('KeyE') || (dEsc > 2.2 && dTill >= 2.4 && dChange >= 2.4 && dSnack >= 2.4)) return;
    if (escUp && !this.load) { this.riding = true; this.rideUp = true; this.rideEsc = escUp; this.rideT = 0; this.game.player.frozen = true; this.teleportVec.set(escUp.x, escUp.y0, escUp.z0); this.game.player.teleport(this.teleportVec); }
    else if (escDown) { this.riding = true; this.rideUp = false; this.rideEsc = escDown; this.rideT = 0; this.game.player.frozen = true; this.teleportVec.set(escDown.x, escDown.y1, escDown.z1); this.game.player.teleport(this.teleportVec); }
    else if (dTill < 2.4) this.startShift();
    else if (dChange < 2.4) this.openMenu();
    else if (dSnack < 2.4 && this.snackCd <= 0) {
      this.snackCd = 30;
      if (this.game.player.cash < 8) this.game.bus.emit('toast', { big: 'FOOD COURT', small: 'A snack is 8 dollars' });
      else { this.game.bus.emit('cash', { amount: -8, reason: 'food court snack' }); this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 20); this.game.bus.emit('toast', { big: 'SNACK GET', small: 'Hot and fresh from the third floor. +20 HP' }); }
    }
  }
  busy() { return this.load; }
  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.load = false; this.setLucky(''); this.crateH.setVisible(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.hint?.remove(); this.panel?.remove(); this.luckyHud?.remove();
    this.stepMat.dispose(); this.crateH.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    delete (this.game as any).deptstore;
  }
}
