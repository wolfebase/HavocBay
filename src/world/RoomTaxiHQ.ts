/**
 * S267 - The Bayline Taxi HQ and night rank: 22 x 13 m walk-in dispatch HQ at
 * block centre (-123, -287), north door at (-123, -295) facing -z.
 * Room/INTERIORS pattern (id 'taxihq'). Dispatch board with 8 flagged jobs,
 * radio desk, rank queue rail, 4 cab bays, parts shelf, coffee counter;
 * 1 dispatcher and 6 drivers.
 * DO: E at the dispatch board runs a 5-minute rank shift - pick up 6 flagged
 * passengers in order (each within 90 s, late drops the tip; 30-80 dollars
 * each); E at the radio desk runs a 3-step timing call-out (2 good hits pay
 * 50 dollars); E at the coffee counter buys coffee (5 dollars, +10 HP).
 * Open 06:00-24:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = -287;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const FLOOR = 0x3a3a44, FLOOR_D = 0x2e2e38, CHECK = 0xf0e8d8;
const WALL = 0x2c3a4a, WALL_D = 0x22303e, WOOD = 0x8a6a42, WOOD_D = 0x5e4630;
const STEEL = 0x8a94a0, YELLOW = 0xf2c531, BLACK = 0x1c1c22, RED = 0xd83a2e;
const CAB_COLS = [YELLOW, 0x2a9ad8, 0xe86a1a, 0x3fbf5a];
const SHIFT_TIME = 300, HOLD = 1.5, COFFEE_PRICE = 5;
const TARGETS: [number, number][] = [[-164, -246], [-82, -246], [-164, -328], [-82, -328], [-123, -164], [-41, -287]];

interface Person { model: CharacterModel; phase: number; kind: 'dispatcher' | 'driver'; s: number; lane: number }

export class RoomTaxiHQ implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private boardMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private drivers: CharacterModel[] = [];
  private cabs!: THREE.InstancedMesh;
  private marker!: THREE.Mesh;
  private markerMat!: THREE.MeshStandardMaterial;
  private boardPos = { x: CX - 7.5, z: CZ - 3.4 };
  private radioPos = { x: CX - 4, z: CZ + 4.2 };
  private coffeePos = { x: CX + 7.5, z: CZ + 4.2 };
  private shiftOn = false;
  private shiftLeft = SHIFT_TIME;
  private shiftNext = 0;
  private shiftHold = 0;
  private shiftLate = false;
  private shiftTimer = 90;
  private radioOn = false;
  private radioStep = 0;
  private radioGood = 0;
  private radioHold = 0;
  private radioPos2 = 0;
  private radioDir = 1;
  private coffeeCdUntil = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private extGroup = new THREE.Group();
  private rankGlow!: THREE.MeshStandardMaterial;
  private parkedCar: Vehicle | null = null;
  private rankTaxi: Vehicle | null = null;
  private rankHud: HTMLDivElement | null = null;
  private lastRankHud = '';
  private rankT = 0;
  private rankCycle = 0;
  private skidding = false;
  private taxiStopped = false;
  private bookingsThisSkid = 0;
  private driftCount = 0;
  private driftLock = 0;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).taxihq = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(30,25,10,.92);border:1px solid #f2c531;border-radius:10px;padding:12px 16px;color:#ffedb0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(242,197,49,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd94d;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#f2c531,#2a9ad8)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2208;border:1px solid #f2c531;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.rankHud = document.createElement('div');
    this.rankHud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.rankHud);
    this.build();
    this.buildPeople();
    this.buildExterior();
  }

  private setRankHud(s: string) {
    if (s === this.lastRankHud || !this.rankHud) return;
    this.lastRankHud = s; this.rankHud.textContent = s; this.rankHud.style.display = s ? '' : 'none';
  }

  private buildExterior() {
    const g = this.extGroup; g.name = 'taxihq-front'; this.game.gfx.scene.add(g);
    this.rankGlow = mats.unique({ color: 0x332200, emissive: 0xffd23f, emissiveIntensity: 1.6, roughness: 0.4 });
    const steel = mats.std({ color: 0x9aa4b0, roughness: 0.35, metalness: 0.7 });
    const yellow = mats.std({ color: YELLOW, roughness: 0.4, metalness: 0.4 });
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed(); geo.translate(x, y, z); parts.push(geo);
    };
    // Steel taxi front: fascia, canopy slab, posts, kick plates over the north wall (z=-293.5).
    add(20, 1.1, 0.3, CX, FY + 3.1, -295.2);
    add(20, 0.22, 3.6, CX, FY + 3.75, -294.6);
    add(20.4, 0.18, 3.8, CX, FY + 3.6, -294.6);
    for (const s of [-9.5, -4.8, 4.8, 9.5]) add(0.28, 3.75, 0.28, CX + s, FY + 1.88, -296.3);
    add(20, 0.5, 0.12, CX, FY + 0.25, -295.2);
    const geo = mergeGeometries(parts, false); parts.forEach((p) => p.dispose());
    if (geo) { const m = new THREE.Mesh(geo, steel); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); g.add(m); }
    // Canopy glow strip + rank lamps, one unique emissive material.
    const stripGeo = new THREE.BoxGeometry(19.4, 0.08, 0.5); stripGeo.translate(CX, FY + 3.6, -296.0);
    const strip = new THREE.Mesh(stripGeo, this.rankGlow); strip.matrixAutoUpdate = false; strip.updateMatrix(); g.add(strip);
    const lampParts: THREE.BufferGeometry[] = [];
    for (const s of [-8.5, -4.2, 0, 4.2, 8.5]) { const sg = new THREE.SphereGeometry(0.22, 10, 8); sg.translate(CX + s, FY + 3.55, -296.3); lampParts.push(sg); }
    const lampGeo = mergeGeometries(lampParts, false); lampParts.forEach((p) => p.dispose());
    if (lampGeo) { const lamps = new THREE.Mesh(lampGeo, this.rankGlow); lamps.matrixAutoUpdate = false; lamps.updateMatrix(); g.add(lamps); }
    const fascia = new THREE.Mesh(new THREE.BoxGeometry(20, 0.16, 0.34), yellow);
    fascia.position.set(CX, FY + 3.75, -295.05); fascia.matrixAutoUpdate = false; fascia.updateMatrix(); g.add(fascia);
    // PropKit dress: exactly 6 props, all on the sidewalk strip north of the door, off the road lanes.
    props.add(g, 'sign', { x: CX, z: -297.5, rotY: Math.PI, text: 'TAXI HQ', color: YELLOW, scale: 1.6 });
    props.add(g, 'lamp', { x: CX - 11, z: -298.5 });
    props.add(g, 'lamp', { x: CX + 11, z: -298.5 });
    props.add(g, 'floodlight', { x: CX - 11.5, z: -296.8, rotY: 0.5 });
    props.add(g, 'desk', { x: -119, z: -298.2, rotY: Math.PI, text: 'RANK' });
    props.add(g, 'cones', { x: -135, z: -298.8, rotY: Math.PI / 2 });
    this.spawnParkedCar();
  }

  private spawnParkedCar() {
    if (this.parkedCar && !this.parkedCar.destroyed) return;
    const v = this.game.spawnVehicle('taxi', new THREE.Vector3(-128, 0.9, -302.5), Math.PI / 2, YELLOW);
    v.input.handbrake = true; v.driver = null; this.parkedCar = v;
  }

  private spawnRankTaxi() {
    if (this.rankTaxi && !this.rankTaxi.destroyed && this.game.player.vehicle !== this.rankTaxi) this.game.removeVehicle(this.rankTaxi);
    this.rankTaxi = this.game.spawnVehicle('taxi', new THREE.Vector3(-142, 0.9, -299.5), Math.PI / 2, YELLOW);
    this.rankTaxi.driver = 'ai'; this.rankTaxi.input.handbrake = true;
    this.rankT = 0; this.skidding = false; this.taxiStopped = false; this.bookingsThisSkid = 0;
  }

  private updateRank(dt: number) {
    if (this.driftLock > 0) this.driftLock -= dt;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < 250;
    if (!near || !this.open()) { if (this.rankTaxi && !this.rankTaxi.destroyed && this.game.player.vehicle !== this.rankTaxi) this.game.removeVehicle(this.rankTaxi); this.rankTaxi = null; this.skidding = false; this.taxiStopped = false; return; }
    if (!this.parkedCar || this.parkedCar.destroyed) this.spawnParkedCar();
    if (!this.rankTaxi || this.rankTaxi.destroyed || this.game.player.vehicle === this.rankTaxi) { this.spawnRankTaxi(); return; }
    this.rankT += dt;
    const SKID = 3.2, DWELL = 4.5, EXIT = 2.5;
    const cycle = SKID + DWELL + EXIT;
    const t = this.rankT % cycle;
    this.rankCycle = Math.floor(this.rankT / cycle);
    if (t < SKID) {
      const u = t / SKID;
      const x = -142 + ( -119 + 142 ) * u;
      const z = -299.5 + Math.sin(u * Math.PI) * 0.7;
      const yaw = Math.PI / 2 - Math.sin(u * Math.PI) * 0.38;
      this.placeTaxi(x, z, yaw);
      this.skidding = u > 0.12 && u < 0.78 && this.bookingsThisSkid < 2;
      this.taxiStopped = false;
    } else if (t < SKID + DWELL) {
      this.placeTaxi(-119, -299.5, Math.PI / 2);
      this.skidding = false; this.taxiStopped = true;
    } else {
      const u = (t - SKID - DWELL) / EXIT;
      this.placeTaxi(-119 + u * 23, -299.5, Math.PI / 2);
      this.skidding = false; this.taxiStopped = false;
      if (u >= 1) { this.game.removeVehicle(this.rankTaxi); this.rankTaxi = null; }
    }
  }

  private placeTaxi(x: number, z: number, yaw: number) {
    const v = this.rankTaxi; if (!v || v.destroyed) return;
    try {
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setRotation({ x: 0, y: Math.cos(yaw / 2), z: 0, w: Math.sin(yaw / 2) }, true);
    } catch { /* physics not ready */ }
  }

  private bookDrift() {
    if (!this.skidding || this.driftLock > 0) return;
    this.driftCount++; this.bookingsThisSkid++;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(-119, 1, -299.5) });
    if (this.driftCount >= 5) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'drift bookings - Taxi HQ' });
      this.game.bus.emit('toast', { big: 'RANK BANKED', small: `5 drift bookings - +${PAY.job} dollars` });
      this.driftCount = 0;
    } else {
      this.game.bus.emit('toast', { big: 'DRIFT BOOKED', small: `${this.driftCount}/5 on the skid - ${PAY.job} dollars at 5` });
    }
  }

  private bookStopped() {
    if (this.driftLock > 0 || !this.taxiStopped) return;
    this.driftLock = 10;
    this.game.bus.emit('toast', { big: 'STOPPED TAXI', small: 'No skid, no fare - 10 s lost' });
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, drivers: this.drivers.length,
      shift: this.shiftOn, shiftNext: this.shiftNext, radio: this.radioOn, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { return this.game.gfx.timeOfDay >= 6; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'taxihq-root'; this.game.gfx.scene.add(root);
    const r = new Room('Bayline Taxi HQ', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 28; i++) for (let j = 0; j < 17; j++)
      k.box(this.X(-HW + 0.4 + i * 0.8), FY, this.Z(-HD + 0.4 + j * 0.8), 0.8, 0.02, 0.8, (i + j) % 2 === 0 ? CHECK : FLOOR_D, 0, 0, 4);
    k.box(this.X(-5.5), FY, this.Z(-HD), 10, H, 0.15, WALL);
    k.box(this.X(5.5), FY, this.Z(-HD), 10, H, 0.15, WALL);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, WALL);
    r.solid(this.X(-5.5), FY, this.Z(-HD), 5, H / 2, 0.08);
    r.solid(this.X(5.5), FY, this.Z(-HD), 5, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.6), FY, this.Z(-HD), 2.4, 1.1, 0.15, WALL);
      k.box(this.X(s * 4.6), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, WALL);
      pane(r.ext, this.X(s * 4.6), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'taxihq-glass');
      r.window(this.X(s * 4.6), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.6), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd94d, 'taxihq-impostor'));
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, WALL_D);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, WALL_D); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(CX, FY + H, CZ, W + 0.2, 0.12, D + 0.2, WALL_D);
    for (const [u, v] of [[-7.5, -3.4], [-2, 0], [2, 0], [7.5, -3.4], [0, 4.2]] as [number, number][]) r.lamp(this.X(u), FY + H - 0.25, this.Z(v), 4.4);
    this.buildBoard(r);
    this.buildDesks(r);
    this.buildCabs(r);
    this.buildMarker();
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0xf2c531);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.boardPos.x + 1.4, y: FY, z: this.boardPos.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Bayline Taxi HQ@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WALL_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, YELLOW); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, YELLOW); }
    roomShell(r, ex, 0xb59a74);
    ex.flush(r.ext, 'taxihq-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 84, (g) => {
      g.fillStyle = '#101418'; g.fillRect(0, 0, 720, 84);
      g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#f2c531'; g.shadowBlur = 16; g.fillStyle = '#ffe9a8'; g.fillText('BAYLINE TAXI HQ', 360, 44);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11.5, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'taxihq-sign'; sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildBoard(r: Room) {
    const k = r.kit;
    k.box(this.boardPos.x, FY, this.boardPos.z, 5.4, 2.2, 0.5, WOOD_D);
    k.box(this.boardPos.x, FY + 2.25, this.boardPos.z, 5.5, 0.1, 0.6, WOOD);
    r.solid(this.boardPos.x, FY, this.boardPos.z, 2.7, 1.1, 0.25);
    const tex = canvasTex(512, 256, (g) => {
      g.fillStyle = '#12202e'; g.fillRect(0, 0, 512, 256);
      g.font = 'bold 26px Rajdhani, sans-serif'; g.fillStyle = '#ffd94d'; g.fillText('DISPATCH BOARD', 18, 36);
      const names = ['PIER 262', 'NEON 164', 'DOCKS -369', 'SHORE 369', 'MIDLINE 41', 'CROWN -41', 'FORT 0', 'RIDGE 451'];
      g.font = 'bold 21px Rajdhani, sans-serif';
      names.forEach((n, i) => { g.fillStyle = i % 2 ? '#ffedb0' : '#7fd4ff'; g.fillText(`■ ${n}  ${8 + i * 3} min`, 18, 78 + i * 22); });
    });
    this.boardMat = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.9, roughness: 0.5 });
    const board = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 2.3), this.boardMat);
    board.position.set(this.boardPos.x + 0.28, FY + 1.15, this.boardPos.z); board.rotation.y = Math.PI / 2; board.name = 'taxihq-board'; r.group.add(board);
    for (let i = 0; i < 4; i++) k.lump(this.boardPos.x - 2 + i * 1.3, FY + 0.35, this.boardPos.z + 0.55, 0.16, 0.12, 0.16, i % 2 ? RED : YELLOW, 0, 1.2);
  }

  private buildDesks(r: Room) {
    const k = r.kit;
    // Radio desk (south-west)
    k.box(this.radioPos.x, FY, this.radioPos.z, 4.2, 0.9, 1.5, WOOD);
    k.box(this.radioPos.x, FY + 0.92, this.radioPos.z, 4.3, 0.06, 1.6, WOOD_D);
    for (let i = 0; i < 3; i++) k.lump(this.radioPos.x - 1.4 + i * 1.4, FY + 1.1, this.radioPos.z, 0.2, 0.24, 0.2, [RED, YELLOW, STEEL][i], 0, 1.2);
    r.solid(this.radioPos.x, FY, this.radioPos.z, 2.1, 0.45, 0.75);
    r.lamp(this.radioPos.x, FY + 2.1, this.radioPos.z, 3.4);
    // Coffee counter (south-east)
    k.box(this.coffeePos.x, FY, this.coffeePos.z, 4.0, 0.9, 1.5, WOOD);
    k.box(this.coffeePos.x, FY + 0.92, this.coffeePos.z, 4.1, 0.06, 1.6, 0xe8e0d0);
    for (let i = 0; i < 4; i++) k.lump(this.coffeePos.x - 1.5 + i * 1.0, FY + 1.05, this.coffeePos.z, 0.11, 0.16, 0.11, 0xffffff, 0, 0.4);
    r.solid(this.coffeePos.x, FY, this.coffeePos.z, 2, 0.45, 0.75);
    r.lamp(this.coffeePos.x, FY + 2.1, this.coffeePos.z, 3.4);
    // Parts shelf (east wall)
    k.box(this.X(9.4), FY, this.Z(-1), 1.2, 2.2, 6.0, WOOD_D);
    for (let i = 0; i < 8; i++) k.box(this.X(9.4), FY + 0.4 + Math.floor(i / 4) * 0.9, this.Z(-3.2 + (i % 4) * 1.6), 1.0, 0.5, 1.1, [STEEL, RED, BLACK, YELLOW][i % 4]);
    r.solid(this.X(9.4), FY, this.Z(-1), 0.6, 1.1, 3.0);
    // Rank queue rail (centre) - two chrome poles + bar
    k.box(this.X(-3), FY, CZ + 1.2, 0.12, 1.05, 0.12, STEEL);
    k.box(this.X(3), FY, CZ + 1.2, 0.12, 1.05, 0.12, STEEL);
    k.box(CX, FY + 1.05, CZ + 1.2, 6.1, 0.08, 0.08, STEEL);
    for (let i = 0; i < 5; i++) k.lump(this.X(-2.5 + i * 1.25), FY + 0.02, CZ + 2.3, 0.22, 0.03, 0.22, i % 2 ? YELLOW : STEEL, 0, 0.8);
  }

  private buildCabs(r: Room) {
    const bodyGeo = new THREE.BoxGeometry(1.8, 0.65, 4.2);
    const cabMat = mats.std({ roughness: 0.35, metalness: 0.55 });
    const cabs = new THREE.InstancedMesh(bodyGeo, cabMat, 4);
    cabs.name = 'taxihq-cabs';
    for (let i = 0; i < 4; i++) {
      this.dummy.position.set(this.X(-7.5 + i * 5), FY + 0.55, this.Z(1.6));
      this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      cabs.setMatrixAt(i, this.dummy.matrix);
      cabs.setColorAt(i, this.col.setHex(CAB_COLS[i]));
    }
    if (cabs.instanceColor) cabs.instanceColor.needsUpdate = true;
    cabs.instanceMatrix.needsUpdate = true;
    r.group.add(cabs);
    this.cabs = cabs;
    const k = r.kit;
    for (let i = 0; i < 4; i++) {
      k.box(this.X(-7.5 + i * 5), FY + 1.25, this.Z(1.6), 1.5, 0.45, 1.9, 0x9ac4d8);
      k.box(this.X(-7.5 + i * 5), FY + 1.55, this.Z(1.6), 0.5, 0.35, 0.5, BLACK);
      for (const s of [-1, 1]) { k.lump(this.X(-7.5 + i * 5 + s * 0.95), FY + 0.28, this.Z(1.6 - 1.5), 0.32, 0.28, 0.32, BLACK); k.lump(this.X(-7.5 + i * 5 + s * 0.95), FY + 0.28, this.Z(1.6 + 1.5), 0.32, 0.28, 0.32, BLACK); }
      r.solid(this.X(-7.5 + i * 5), FY, this.Z(1.6), 0.9, 0.5, 2.1);
      k.lump(this.X(-7.5 + i * 5), FY + 0.02, this.Z(3.9), 0.5, 0.03, 0.5, YELLOW, 0, 1.0);
    }
  }

  private buildMarker() {
    this.markerMat = mats.std({ color: YELLOW, emissive: 0xffd23f, emissiveIntensity: 2.2, roughness: 0.4 });
    this.marker = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 0.08, 20), this.markerMat);
    this.marker.name = 'taxihq-pickup-marker'; this.marker.visible = false;
    this.game.gfx.scene.add(this.marker);
  }

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind'], lane = 0): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind, s: lane * 4.1, lane });
    return m;
  }

  private buildPeople() {
    this.person(false, this.boardPos.x + 1.4, this.boardPos.z + 0.6, -Math.PI / 2, 'idle', 'dispatcher');
    for (let i = 0; i < 6; i++) this.drivers.push(this.person(i % 2 === 0, 0, 0, 0, 'walk', 'driver', i));
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (p.kind === 'dispatcher') { p.model.object.rotation.y = -Math.PI / 2 + Math.sin(t * 0.8 + p.phase) * 0.25; continue; }
      const u = -8 + ((p.s + t * 0.9) % 16);
      p.model.object.position.set(this.X(u), FY, this.Z(0.6 + Math.sin(p.phase + t * 0.4) * 0.4));
      p.model.object.rotation.y = Math.cos(((p.s + t * 0.9) % 16) / 16 * Math.PI * 2) >= 0 ? Math.PI / 2 : -Math.PI / 2;
    }
    if (this.boardMat) this.boardMat.emissiveIntensity = 0.8 + Math.sin(t * 2.2) * 0.15;
  }

  private startShift() {
    this.shiftOn = true; this.shiftLeft = SHIFT_TIME; this.shiftNext = 0; this.shiftHold = 0; this.shiftTimer = 90; this.shiftLate = false;
    this.pTitle.textContent = 'RANK SHIFT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'RANK SHIFT', small: 'Pick up 6 flagged passengers in order - hold E at each blip' });
  }

  private endShift(pay: boolean) {
    const done = this.shiftNext;
    this.shiftOn = false; this.shiftHold = 0; this.panel.style.display = 'none'; this.marker.visible = false;
    if (pay && done > 0) this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `${done}/6 pickups handled - the board thanks you` });
    else if (pay) this.game.bus.emit('toast', { big: 'SHIFT OVER', small: 'No pickups handled - no pay' });
    else this.game.bus.emit('toast', { big: 'SHIFT ABANDONED', small: 'The rank moves on without you' });
  }

  private updateShift(dt: number) {
    this.shiftLeft -= dt; this.shiftTimer -= dt;
    if (this.shiftLeft <= 0) { this.endShift(true); return; }
    const tg = TARGETS[this.shiftNext];
    if (!tg) { this.endShift(true); return; }
    if (this.shiftTimer <= 0 && !this.shiftLate) { this.shiftLate = true; this.game.bus.emit('toast', { big: 'LATE DROP', small: 'The tip is gone - still collect the passenger' }); }
    this.marker.visible = true;
    this.marker.position.set(tg[0], 0.25 + Math.sin(this.game.time * 3) * 0.06, tg[1]);
    this.marker.scale.setScalar(1.15 + Math.sin(this.game.time * 5) * 0.12);
    this.game.frameBlips.push({ x: tg[0], z: tg[1], color: '#ffd94d' });
    if (this.dist(tg[0], tg[1]) < 2.6 && this.game.input.down('KeyE')) {
      this.shiftHold += dt;
      this.pFill.style.width = `${(this.shiftHold / HOLD * 100).toFixed(0)}%`;
      if (this.shiftHold >= HOLD) {
        const pay = this.shiftLate ? 30 + ((this.shiftNext * 13) % 41) : 30 + ((this.shiftNext * 13) % 41) + 20;
        this.game.bus.emit('cash', { amount: pay, reason: 'taxi rank pickup' });
        this.game.bus.emit('toast', { big: 'PASSENGER PICKED UP', small: `+${pay} dollars${this.shiftLate ? ' - no tip' : ' - tip included'} - ${this.shiftNext + 1}/6` });
        this.shiftNext++; this.shiftHold = 0; this.shiftTimer = 90; this.shiftLate = false;
        if (this.shiftNext >= TARGETS.length) this.endShift(true);
      }
    } else {
      this.shiftHold = Math.max(0, this.shiftHold - dt * 2);
      this.pFill.style.width = `${(this.shiftHold / HOLD * 100).toFixed(0)}%`;
    }
    const label = `PICKUP ${Math.min(this.shiftNext + 1, 6)}/6 at (${tg[0]}, ${tg[1]}) - hold E ${(this.shiftHold / HOLD * 100).toFixed(0)}% - ${this.shiftLate ? 'LATE' : Math.ceil(this.shiftTimer) + ' s to keep tip'} - ${Math.ceil(this.shiftLeft)} s left`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
  }

  private startRadio() {
    this.radioOn = true; this.radioStep = 0; this.radioGood = 0; this.radioHold = 0; this.radioPos2 = 0; this.radioDir = 1;
    this.pTitle.textContent = 'RADIO CALL-OUT'; this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'RADIO CALL-OUT', small: 'Hold E for 1 s and stop the sweep in the green (45-60%) - 2 good hits pay 50 dollars' });
  }

  private endRadio() {
    this.radioOn = false; this.radioHold = 0; this.panel.style.display = 'none';
    if (this.radioGood >= 2) { this.game.bus.emit('cash', { amount: 50, reason: 'taxi radio call-out' }); this.game.bus.emit('toast', { big: 'CALL-OUT CLEAR', small: `${this.radioGood}/3 good hits - +50 dollars` }); }
    else this.game.bus.emit('toast', { big: 'CALL-OUT MANGLED', small: `${this.radioGood}/3 good hits - needs 2 for pay` });
  }

  private updateRadio(dt: number) {
    this.radioPos2 += this.radioDir * dt * 1.3;
    if (this.radioPos2 > 1) { this.radioPos2 = 1; this.radioDir = -1; }
    if (this.radioPos2 < 0) { this.radioPos2 = 0; this.radioDir = 1; }
    if (this.dist(this.radioPos.x, this.radioPos.z) < 2.6 && this.game.input.down('KeyE')) {
      this.radioHold += dt;
      if (this.radioHold >= 1) {
        const good = this.radioPos2 >= 0.45 && this.radioPos2 <= 0.6;
        if (good) this.radioGood++;
        this.radioStep++; this.radioHold = 0;
        this.game.bus.emit('toast', { big: good ? 'CHANNEL CLEAR' : 'STATIC', small: `${this.radioStep}/3 - ${this.radioGood} good hits` });
        if (this.radioStep >= 3) this.endRadio();
      }
    } else this.radioHold = Math.max(0, this.radioHold - dt * 2);
    this.pFill.style.width = `${(this.radioPos2 * 100).toFixed(0)}%`;
    const label = `CALL ${this.radioStep + 1}/3 - ${this.radioGood} good - SWEEP ${(this.radioPos2 * 100).toFixed(0)}% (green 45-60%) - HOLD E ${(this.radioHold * 100).toFixed(0)}%`;
    if (label !== this.lastBody) { this.pBody.textContent = label; this.lastBody = label; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd94d' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    if (Math.hypot(p.x - CX, p.z - CZ) < 600) {
      this.rankGlow.emissiveIntensity = 1.35 + Math.sin(this.game.time * 3.1) * 0.5 + this.game.gfx.night * 0.4;
      this.updateRank(dt);
      if (this.open() && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x + 119, p.z + 299.5) < 6) {
        if (this.skidding && this.driftLock <= 0) (this.game as any).interact?.offer({ id: 'taxihq-drift', x: -119, y: 1, z: -299.5, r: 6, priority: 4, label: `Book on the drift - ${this.driftCount + 1}/5 (${PAY.job} dollars at 5)`, act: () => this.bookDrift() });
        else if (this.taxiStopped && this.driftLock <= 0) (this.game as any).interact?.offer({ id: 'taxihq-stopped', x: -119, y: 1, z: -299.5, r: 6, priority: 4, label: 'Book stopped taxi - 10 s lost', act: () => this.bookStopped() });
        else if (this.driftLock > 0) (this.game as any).interact?.offer({ id: 'taxihq-locked', x: -119, y: 1, z: -299.5, r: 6, priority: 3, label: `Skid penalty - ${Math.ceil(this.driftLock)} s`, act: () => {} });
      }
      this.setRankHud(this.driftCount > 0 && Math.hypot(p.x - CX, p.z - CZ) < 60 ? `DRIFT BOOKINGS ${this.driftCount}/5 - bank ${PAY.job} dollars` : '');
    } else this.setRankHud('');
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.shiftOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      this.updateShift(dt); this.hint.style.opacity = '0'; return;
    }
    if (this.radioOn) {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endRadio(); return; }
      this.updateRadio(dt); this.hint.style.opacity = '0'; return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE TAXI HQ - CLOSED UNTIL 06:00';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBoard = this.dist(this.boardPos.x, this.boardPos.z) < 3.0;
    const nearRadio = this.dist(this.radioPos.x, this.radioPos.z) < 2.4;
    const nearCoffee = this.dist(this.coffeePos.x, this.coffeePos.z) < 2.4;
    this.hint.textContent = nearBoard ? 'E - Rank shift (5 min, 6 pickups)' : nearRadio ? 'E - Radio call-out (3 steps)' : nearCoffee ? `E - Coffee - ${COFFEE_PRICE} dollars - +10 HP` : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBoard) this.startShift();
    else if (nearRadio) this.startRadio();
    else if (nearCoffee) {
      if (this.game.time < this.coffeeCdUntil) { this.game.bus.emit('toast', { big: 'COFFEE COUNTER', small: 'The pot is still brewing - give it a moment' }); return; }
      if (this.game.player.cash < COFFEE_PRICE) this.game.bus.emit('toast', { big: 'COFFEE COUNTER', small: `Coffee is ${COFFEE_PRICE} dollars` });
      else {
        this.game.bus.emit('cash', { amount: -COFFEE_PRICE, reason: 'taxi HQ coffee' });
        this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
        this.coffeeCdUntil = this.game.time + 30;
        this.game.bus.emit('toast', { big: 'COFFEE', small: '+10 HP - black as the rank at 3 AM' });
      }
    }
  }

  dispose() {
    for (const v of [this.parkedCar, this.rankTaxi]) if (v && !v.destroyed && this.game.player.vehicle !== v) this.game.removeVehicle(v);
    this.parkedCar = null; this.rankTaxi = null;
    this.game.gfx.scene.remove(this.extGroup);
    this.extGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.rankGlow?.dispose();
    this.hint?.remove(); this.panel?.remove(); this.rankHud?.remove();
    this.signMat?.dispose(); this.boardMat?.dispose();
    this.game.gfx.scene.remove(this.marker);
    delete (this.game as any).taxihq;
  }
}
