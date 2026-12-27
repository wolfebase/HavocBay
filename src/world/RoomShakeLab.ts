/**
 * S307 — The Havoc Bay Shake Lab: a 22 x 13 m walk-in disaster lab at block centre
 * (-369, 287) in Rust Docks, north door at (-369, 279) facing -z. Room / INTERIORS
 * pattern (id 'shakelab'), so InteriorLife opens the door and portal-culls it.
 * Inside: a 3 x 3 m shake table on hydraulic rams (house + bridge models), a 6 m
 * tsunami tank with glass front and paddle gate, a sandbag wall, 3 seismometer
 * consoles with live waveform screens, a rescue-dummy rig and a flooded-street
 * diorama; 1 seismologist, 1 engineer and 5 trainees. DO: E at the shake table for
 * a 90 s ride (hold W to brace, A/D to shift; upright at 1.5 g+ for 30 s pays), E
 * at the tank for a 5-minute sandbag shift (hold E 2 s at 6 stations in order), E
 * at a seismometer for a 3-hit timing reading that restores 10 HP. Open 08:00-18:00.
 * Procedural only: at 13 fps live, this adds no draw calls beyond the room kit,
 * one animated platform and the people.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = 287;
const W = 22, D = 13, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const STEEL = 0x8a98a4, STEEL_D = 0x55616c, PANEL = 0x2e3438, PANEL2 = 0x3c454c;
const CYAN = 0x27d8e8, AMBER = 0xffb03a, RED = 0xe83a3a, GREEN = 0x3ae07a, WOOD = 0x6a5236, SAND = 0xc2a86a;
const TABLE_X = CX - 6.5, TABLE_Z = CZ - 1.5;      // shake table centre
const TANK_X = CX + 6.5, TANK_Z = CZ + 3.5;        // tsunami tank centre

interface Person { model: CharacterModel; phase: number; }
interface Station { x: number; z: number; beacon: THREE.Mesh; }
interface Ride { elapsed: number; highG: number; balance: number; paid: boolean; }
interface Shift { idx: number; left: number; hold: number; }
interface Read { elapsed: number; hits: number; misses: number; zoneLo: number; zoneHi: number; }

export class RoomShakeLab implements System {
  private room!: Room;
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pZone: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private warnMat!: THREE.MeshStandardMaterial;
  private tableMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private platform!: THREE.Group;      // shaking deck: house + bridge model on it
  private house!: THREE.Mesh;
  private tankWater!: THREE.Mesh;
  private dioramaWater!: THREE.Mesh;
  private screens: { tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D; phase: number }[] = [];
  private people: Person[] = [];
  private stations: Station[] = [];
  private ride: Ride | null = null;
  private shift: Shift | null = null;
  private read: Read | null = null;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private screenTimer = 0;

  constructor(private game: Game) {
    (game as any).shakeLab = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#a8f0ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(8,18,24,.94);border:1px solid #27d8e8;border-radius:10px;padding:12px 16px;color:#c8f4ff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(39,216,232,.4)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#7fe8f0;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:#ffd76a;position:absolute;top:0;left:0';
    this.pZone = document.createElement('div');
    this.pZone.style.cssText = 'position:absolute;top:-2px;bottom:-2px;background:rgba(58,224,122,.55);border:1px solid #3ae07a;box-shadow:0 0 10px rgba(58,224,122,.7)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#101e26;border:1px solid #27d8e8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pZone);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, shaking: !!this.ride, highG: this.ride ? +this.ride.highG.toFixed(1) : 0, trainees: this.people.length, shift: this.shift ? this.shift.idx : -1, reading: !!this.read, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 18; }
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
    delete (this.game as any).shakeLab;
    if (this.room) { this.room.tick = undefined; this.game.gfx.scene.remove(this.room.parent); }
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private build() {
    const root = new THREE.Group(); root.name = 'shakelab-root'; this.game.gfx.scene.add(root);
    const r = new Room('ShakeLab', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    // hazard-stripe floor + concrete slabs
    for (let i = 0; i < 22; i++) for (let j = 0; j < 13; j++) {
      const stripe = j === 1 || j === 11;
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, stripe ? ((i % 2) ? AMBER : 0x22262a) : ((i + j) % 2 ? PANEL2 : PANEL), 0, stripe ? 0.3 : 0, 4);
    }
    // walls: south + sides solid; north with door gap + two windows
    k.box(CX, FY, this.Z(HD), W, H, 0.15, PANEL);
    this.solid(r, CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, PANEL); this.solid(r, this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    k.box(this.X(-8.2), FY, this.Z(-HD), 6.3, H, 0.15, PANEL);
    k.box(this.X(8.2), FY, this.Z(-HD), 6.3, H, 0.15, PANEL);
    k.box(CX, FY + 2.6, this.Z(-HD), 3.4, H - 2.6, 0.15, PANEL);
    this.solid(r, this.X(-8.2), FY, this.Z(-HD), 3.15, H / 2, 0.08);
    this.solid(r, this.X(8.2), FY, this.Z(-HD), 3.15, H / 2, 0.08);
    this.solid(r, CX, FY + 2.6, this.Z(-HD), 1.7, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.2), FY, this.Z(-HD), 2.4, 1.1, 0.15, PANEL);
      k.box(this.X(s * 5.2), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, PANEL);
      pane(r.ext, this.X(s * 5.2), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'shakelab-glass');
      r.window(this.X(s * 5.2), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 5.2), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffd9a0, 'shakelab-impostor'));
    }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8dee2, true);
    for (const u of [-8, 0, 8]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    // red warning lamps (night)
    this.warnMat = mats.unique({ color: 0x550000, emissive: RED, emissiveIntensity: 0.2, roughness: 0.4 });
    for (const [u, v] of [[-9.5, -5.5], [9.5, -5.5], [-9.5, 5.5], [9.5, 5.5]] as [number, number][]) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), this.warnMat);
      m.position.set(this.X(u), FY + H - 0.35, this.Z(v)); m.name = 'shakelab-warning'; r.group.add(m);
      k.box(this.X(u), FY + H - 0.22, this.Z(v), 0.3, 0.06, 0.3, STEEL_D);
    }
    this.buildTable(k, r);
    this.buildTank(k, r);
    this.buildConsoles(k, r);
    this.buildExtras(k, r);
    this.door(r, 'swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), CYAN);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-8.8), y: FY, z: this.Z(-4.8), yaw: Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-ShakeLab@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a5560);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, CYAN); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, CYAN); }
    roomShell(r, ex, 0x6f8a8c, false, 1);
    ex.flush(r.ext, 'shakelab-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#140f06'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffb03a'; g.shadowBlur = 16; g.fillStyle = '#ffe9b8'; g.fillText('SHAKE LAB', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.55, this.Z(-HD) - 0.12); sign.name = 'shakelab-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildTable(k: DressKit, r: Room) {
    // hydraulic rams + frame, then the animated platform group (deck + house + bridge)
    for (const [dx, dz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]] as [number, number][]) {
      k.prism(TABLE_X + dx, FY, TABLE_Z + dz, 0.22, 0.85, STEEL_D, 8);
      k.prism(TABLE_X + dx, FY + 0.85, TABLE_Z + dz, 0.14, 0.25, STEEL, 8);
      k.box(TABLE_X + dx, FY, TABLE_Z + dz, 0.7, 0.12, 0.7, PANEL2);
    }
    k.box(TABLE_X, FY, TABLE_Z, 3.8, 0.35, 3.8, PANEL2); // base frame
    this.tableMat = mats.unique({ color: 0x7a5a28, roughness: 0.5, metalness: 0.4, emissive: AMBER, emissiveIntensity: 0.15 });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(3, 0.14, 3), this.tableMat);
    deck.position.set(TABLE_X, FY + 1.12, TABLE_Z); deck.name = 'shakelab-deck'; r.group.add(deck);
    this.platform = new THREE.Group(); this.platform.position.set(TABLE_X, FY + 1.19, TABLE_Z); r.group.add(this.platform);
    // house model: walls, roof, chimney
    const houseGeo = new THREE.BoxGeometry(1.1, 0.7, 0.9);
    houseGeo.translate(-0.7, 0.35, -0.6);
    this.house = new THREE.Mesh(houseGeo, mats.std({ color: 0xd8c8a8, roughness: 0.8 }));
    this.house.name = 'shakelab-house'; this.platform.add(this.house);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.08, 1.1), mats.std({ color: 0xa83a2a, roughness: 0.7 }));
    roof.position.set(-0.7, 0.78, -0.6); roof.rotation.z = 0.12; this.platform.add(roof);
    const chimney = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.4, 0.14), mats.std({ color: 0x8a8a8a, roughness: 0.9 }));
    chimney.position.set(-0.85, 0.95, -0.75); this.platform.add(chimney);
    // bridge deck model: span on two piers, rails
    const span = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.08, 0.5), mats.std({ color: 0x6a7a8a, roughness: 0.5, metalness: 0.5 }));
    span.position.set(0.55, 0.45, 0.55); this.platform.add(span);
    for (const dx of [-0.75, 0.75]) { const pier = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.45, 0.5), mats.std({ color: 0x9a9a9a, roughness: 0.9 })); pier.position.set(0.55 + dx, 0.22, 0.55); this.platform.add(pier); }
    for (const dz of [-0.22, 0.22]) { const rail = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.05, 0.04), mats.std({ color: AMBER, emissive: AMBER, emissiveIntensity: 0.4 })); rail.position.set(0.55, 0.62, 0.55 + dz); this.platform.add(rail); }
    this.solid(r, TABLE_X, FY, TABLE_Z, 1.9, 0.5, 1.9);
    r.lamp(TABLE_X, FY + 2.4, TABLE_Z, 4);
    r.look(TABLE_X, FY, TABLE_Z - 2.4, Math.PI);
  }

  private buildTank(k: DressKit, r: Room) {
    // 6 m glass tank along x, glass front to the south, paddle gate at west end
    k.box(TANK_X, FY, TANK_Z, 6.2, 0.4, 2.4, STEEL_D);
    k.box(TANK_X, FY + 0.4, TANK_Z + 1.1, 6.2, 1.5, 0.1, STEEL_D); // south frame
    r.glass(TANK_X, FY + 0.4, TANK_Z + 1.1, 6.2, 1.5, 0.06);
    k.box(TANK_X, FY + 0.4, TANK_Z - 1.1, 6.2, 1.5, 0.1, STEEL_D); // north wall
    for (const s of [-1, 1]) k.box(TANK_X + s * 3.1, FY + 0.4, TANK_Z, 0.1, 1.5, 2.4, STEEL_D);
    this.tankWater = new THREE.Mesh(new THREE.BoxGeometry(5.9, 0.85, 2.1), mats.std({ color: 0x2a9ab8, transparent: true, opacity: 0.72, roughness: 0.15, metalness: 0.3 }));
    this.tankWater.position.set(TANK_X, FY + 0.82, TANK_Z); this.tankWater.name = 'shakelab-tank-water'; r.group.add(this.tankWater);
    k.box(TANK_X - 3.3, FY + 0.4, TANK_Z, 0.14, 1.5, 2.2, AMBER, 0, 0.6); // paddle gate
    k.box(TANK_X - 3.3, FY + 1.9, TANK_Z, 0.5, 0.1, 0.4, STEEL); // paddle handle
    this.solid(r, TANK_X, FY, TANK_Z, 3.1, 0.2, 1.2);
    r.lamp(TANK_X, FY + 2.4, TANK_Z, 4);
    r.look(TANK_X, FY, TANK_Z + 2.6, 0);
    // 6 sandbag stations in a zig-zag south of the tank
    const pts: [number, number][] = [[-3.5, 4.6], [-1.2, 5.2], [1.2, 4.6], [3.5, 5.2], [5.2, 4.6], [8.2, 5.0]];
    for (const [u, v] of pts) {
      const x = this.X(u), z = this.Z(v);
      for (let i = 0; i < 3; i++) k.lump(x - 0.5 + i * 0.5, FY, z - 0.25, 0.32, 0.18, 0.28, SAND);
      for (let i = 0; i < 2; i++) k.lump(x - 0.3 + i * 0.5, FY + 0.2, z - 0.25, 0.3, 0.16, 0.26, 0xb89a5c);
      const bm = mats.unique({ color: 0x221a08, emissive: AMBER, emissiveIntensity: 0.3, roughness: 0.4 });
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.14, 10, 8), bm);
      beacon.position.set(x, FY + 1.15, z - 0.25); beacon.name = 'shakelab-station'; r.group.add(beacon);
      this.stations.push({ x, z, beacon });
    }
  }

  private buildConsoles(k: DressKit, r: Room) {
    for (let i = 0; i < 3; i++) {
      const x = this.X(-8 + i * 8), z = this.Z(5.1);
      k.box(x, FY, z, 3.2, 1.05, 0.9, STEEL_D);
      k.box(x, FY + 1.05, z, 3.4, 0.06, 1.1, STEEL);
      k.box(x - 1.1, FY + 1.1, z, 0.7, 0.25, 0.4, 0x1a2228);
      k.box(x + 1.2, FY + 1.1, z - 0.1, 0.16, 0.16, 0.16, RED, 0, 1.2);
      const tex = canvasTex(256, 72, () => {});
      const sm = new THREE.MeshStandardMaterial({ color: 0x0a1418, emissiveMap: tex, map: tex, emissive: 0xffffff, emissiveIntensity: 1.0, roughness: 0.3 });
      const scr = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.85, 0.08), sm);
      scr.position.set(x + 0.3, FY + 1.9, z - 0.3); scr.rotation.y = Math.PI; scr.name = `shakelab-screen-${i}`; r.group.add(scr);
      this.screens.push({ tex, ctx: tex.image.getContext('2d') as CanvasRenderingContext2D, phase: i * 2.1 });
      this.solid(r, x, FY, z, 1.6, 0.52, 0.45);
      r.lamp(x, FY + 2.4, z, 3.6);
      r.look(x, FY, z - 1.6, 0);
    }
  }

  private buildExtras(k: DressKit, r: Room) {
    // sandbag wall across the west bay + rescue-dummy rig in the NE corner
    for (let i = 0; i < 6; i++) k.lump(this.X(-9.2), FY, this.Z(-4.6 + i * 0.9), 0.4, 0.2, 0.4, SAND);
    for (let i = 0; i < 5; i++) k.lump(this.X(-9.2), FY + 0.22, this.Z(-4.2 + i * 0.9), 0.38, 0.18, 0.38, 0xb89a5c);
    k.box(this.X(-9.2), FY, this.Z(-4.6), 0.9, 1.0, 5.2, SAND); // solid-looking core behind the lumps
    this.solid(r, this.X(-9.2), FY, this.Z(-2.0), 0.45, 0.5, 2.6);
    k.box(this.X(9.2), FY, this.Z(-4.8), 1.2, 1.8, 1.2, WOOD); // rescue dummy crate
    k.box(this.X(9.2), FY + 1.8, this.Z(-4.8), 1.3, 0.08, 1.3, STEEL_D);
    k.lump(this.X(9.2), FY + 1.9, this.Z(-4.8), 0.35, 0.55, 0.35, 0xd8b090); // dummy torso
    k.prism(this.X(9.2), FY + 2.45, this.Z(-4.8), 0.16, 0.3, 0xd8b090, 8); // dummy head
    k.box(this.X(8.4), FY, this.Z(-4.8), 0.1, 2.6, 0.1, STEEL); // hoist post
    k.box(this.X(8.4), FY + 2.6, this.Z(-4.8), 1.8, 0.08, 0.1, STEEL);
    this.solid(r, this.X(9.2), FY, this.Z(-4.8), 0.7, 0.9, 0.7);
    // flooded-street diorama on a plinth in the NW corner
    k.box(this.X(-4.2), FY, this.Z(-4.6), 4.4, 0.45, 3.2, PANEL2);
    k.box(this.X(-4.2), FY + 0.45, this.Z(-4.6), 4.2, 0.06, 3.0, 0x39434c);
    k.box(this.X(-5.6), FY + 0.5, this.Z(-4.6), 0.8, 0.9, 0.8, 0xa83a2a); // mini house
    k.box(this.X(-2.8), FY + 0.5, this.Z(-4.6), 1.2, 0.35, 0.6, 0x8a98a4); // mini car
    this.dioramaWater = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 2.8), mats.std({ color: 0x3a9ac8, transparent: true, opacity: 0.6, roughness: 0.1, metalness: 0.4 }));
    this.dioramaWater.rotation.x = -Math.PI / 2; this.dioramaWater.position.set(this.X(-4.2), FY + 0.58, this.Z(-4.6)); this.dioramaWater.name = 'shakelab-diorama-water'; r.group.add(this.dioramaWater);
    this.solid(r, this.X(-4.2), FY, this.Z(-4.6), 2.2, 0.22, 1.6);
    r.lamp(this.X(-4.2), FY + 2.4, this.Z(-4.6), 3.4);
  }

  private person(female: boolean, x: number, z: number, yaw: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.17));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37 });
    return m;
  }

  private buildPeople() {
    const spots: [boolean, number, number, number][] = [
      [false, this.X(-8.8), this.Z(-4.8), Math.PI / 2], [false, this.X(-6.5), this.Z(1.2), 0],
      [true, this.X(-4.6), this.Z(4.6), Math.PI], [false, CX, this.Z(4.6), Math.PI],
      [true, this.X(8), this.Z(4.6), Math.PI], [false, this.X(3.5), this.Z(5.2), -Math.PI / 2],
      [true, this.X(9.2), this.Z(-3.2), -Math.PI / 2],
    ];
    for (const [f, x, z, y] of spots) this.person(f, x, z, y);
  }

  private drawScreens(t: number) {
    for (const s of this.screens) {
      const g = s.ctx; if (!g) continue;
      g.fillStyle = '#07120a'; g.fillRect(0, 0, 256, 72);
      g.strokeStyle = 'rgba(58,224,122,.25)'; g.lineWidth = 1;
      for (let x = 0; x <= 256; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 72); g.stroke(); }
      g.beginPath();
      const shaking = !!this.ride;
      for (let x = 0; x < 256; x++) {
        const y = 36 + Math.sin(x * 0.18 + t * 3 + s.phase) * (shaking ? 26 : 6) + Math.sin(x * 0.05 + t * 7 + s.phase) * (shaking ? 10 : 2.5);
        if (x === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.strokeStyle = shaking ? '#ff6a5a' : '#3ae07a'; g.lineWidth = 2; g.stroke();
      g.fillStyle = '#3ae07a'; g.font = 'bold 11px monospace'; g.fillText(shaking ? `SHAKE ${(0.5 + this.ride!.elapsed / 90 * 1.5).toFixed(1)} g` : 'TRACE OK', 6, 12);
      s.tex.needsUpdate = true;
    }
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      p.model.object.rotation.y += Math.sin(t * 0.5 + p.phase) * 0.0015;
    }
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!near) return;
    // table platform: vibrates only on a ride, otherwise a faint idle tremor
    const scale = this.ride ? 0.5 + (this.ride.elapsed / 90) * 1.5 : 0;
    if (scale > 0) {
      const a = 0.05 + scale * 0.055;
      this.platform.position.x = TABLE_X + Math.sin(t * 31) * a;
      this.platform.position.z = TABLE_Z + Math.cos(t * 27) * a * 0.7;
      this.platform.rotation.z = Math.sin(t * 23) * 0.02 * scale;
      this.platform.rotation.x = Math.cos(t * 29) * 0.015 * scale;
      this.house.rotation.z = Math.sin(t * 19) * 0.03 * scale;
      this.game.shake += dt * 0.4 * scale;
    } else {
      this.platform.position.set(TABLE_X, FY + 1.19, TABLE_Z);
      this.platform.rotation.set(0, 0, 0); this.house.rotation.z = 0;
    }
    this.tankWater.position.y = FY + 0.82 + Math.sin(t * 1.3) * 0.02;
    this.tankWater.scale.x = 1 + Math.sin(t * 1.3) * 0.008;
    this.dioramaWater.position.y = FY + 0.58 + Math.sin(t * 1.1) * 0.006;
    for (let i = 0; i < this.stations.length; i++) {
      const on = this.shift && this.shift.idx === i;
      (this.stations[i].beacon.material as THREE.MeshStandardMaterial).emissiveIntensity = on ? 1.6 + Math.sin(t * 6) * 1.0 : 0.3;
    }
    this.screenTimer -= dt;
    if (this.screenTimer <= 0) { this.screenTimer = 0.25; this.drawScreens(t); }
  }

  private startRide() {
    this.ride = { elapsed: 0, highG: 0, balance: 0, paid: false };
    this.pTitle.textContent = 'SHAKE TABLE RIDE';
    this.pZone.style.display = 'none';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHAKE TABLE RIDE', small: 'Hold W to brace, A/D to shift weight - stay upright at 1.5 g+ for 30 s' });
  }

  private endRide(success: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (success) {
      const pay = 150 + Math.floor(Math.random() * 151);
      this.game.bus.emit('cash', { amount: pay, reason: 'shake table ride' });
      this.game.bus.emit('toast', { big: 'STAYED UPRIGHT', small: `30 s at 1.5 g+ - paid ${pay} dollars` });
    } else if (this.ride) {
      this.game.bus.emit('toast', { big: 'FELL OFF', small: `High-g time ${this.ride.highG.toFixed(1)} s - no payout` });
    }
    this.ride = null;
  }

  private startShift() {
    this.shift = { idx: 0, left: 300, hold: 0 };
    this.pTitle.textContent = 'TSUNAMI SHIFT';
    this.pZone.style.display = 'none';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'WAVE-RUNNER SHIFT', small: 'Hold E for 2 s at each glowing station, in order' });
  }

  private endShift(success: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (success) {
      const pay = 180 + Math.floor(Math.random() * 171);
      this.game.bus.emit('cash', { amount: pay, reason: 'tsunami wave-runner shift' });
      this.game.bus.emit('toast', { big: 'SHIFT COMPLETE', small: `All 6 stations sandbagged - paid ${pay} dollars` });
    } else if (this.shift) {
      this.game.bus.emit('toast', { big: 'SHIFT FAILED', small: 'A station breached - the run resets, no payout' });
    }
    this.shift = null;
  }

  private startRead() {
    this.read = { elapsed: 0, hits: 0, misses: 0, zoneLo: 0.4, zoneHi: 0.56 };
    this.pTitle.textContent = 'SEISMOMETER READING';
    this.pZone.style.display = 'block';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SEISMOMETER READING', small: 'Press E in the green zone - 3 hits' });
  }

  private endRead(ok: boolean) {
    this.panel.style.display = 'none'; this.hint.style.opacity = '0';
    if (ok) {
      this.game.player.health = Math.min(100, this.game.player.health + 10);
      this.game.bus.emit('toast', { big: 'READING TAKEN', small: 'Clean trace - +10 HP' });
    } else if (this.read && this.read.hits > 0) {
      this.game.bus.emit('toast', { big: 'READING FAILED', small: `Only ${this.read.hits}/3 clean hits - no heal` });
    }
    this.read = null;
  }

  private newZone() {
    if (!this.read) return;
    const w = 0.13 + Math.random() * 0.07;
    const lo = 0.15 + Math.random() * (0.7 - w);
    this.read.zoneLo = lo; this.read.zoneHi = lo + w;
  }

  private sweepPos(): number {
    if (!this.read) return 0;
    const ph = (this.read.elapsed * 0.7) % 2;
    return ph < 1 ? ph : 2 - ph;
  }

  private setPanel(body: string, fill: number, zoneLo?: number, zoneHi?: number) {
    this.pFill.style.width = `${(Math.min(1, Math.max(0, fill)) * 100).toFixed(1)}%`;
    if (zoneLo !== undefined && zoneHi !== undefined) {
      this.pZone.style.left = `${(zoneLo * 100).toFixed(1)}%`;
      this.pZone.style.width = `${((zoneHi - zoneLo) * 100).toFixed(1)}%`;
    }
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
  }

  update(dt: number) {
    const p = this.game.player.position;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    this.visible = this.room.group.visible;
    if (pd < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffb03a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    this.warnMat.emissiveIntensity = this.game.gfx.night > 0.5 ? 1.2 + Math.sin(this.game.time * 4) * 0.9 : 0.2;
    this.tableMat.emissiveIntensity = this.ride ? 1.4 + Math.sin(this.game.time * 10) * 0.7 : 0.15 + this.game.gfx.night * 0.3;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }

    if (this.ride) {
      if (pd > 600 || this.game.player.vehicle || !this.open() || this.dist(TABLE_X, TABLE_Z) > 7) { this.endRide(false); return; }
      const r = this.ride;
      r.elapsed += dt;
      const scale = 0.5 + Math.min(1, r.elapsed / 90) * 1.5; // 0.5 -> 2.0 g
      // balance: random walk pushed by sway, damped by bracing (W), steered by A/D
      r.balance += (Math.sin(this.game.time * 1.7) * 0.55 + (Math.random() - 0.5) * 0.5) * scale * dt * 1.4;
      if (this.game.input.down('KeyW')) r.balance *= Math.max(0, 1 - dt * 1.6);
      if (this.game.input.down('KeyA')) r.balance -= dt * 1.15;
      if (this.game.input.down('KeyD')) r.balance += dt * 1.15;
      r.balance = Math.max(-1.6, Math.min(1.6, r.balance));
      if (scale >= 1.5 && Math.abs(r.balance) < 0.85) r.highG += dt;
      this.setPanel(`SHAKE ${scale.toFixed(1)} g - high-g ${r.highG.toFixed(1)} / 30 s - ${Math.ceil(90 - r.elapsed)} s left`, r.elapsed / 90);
      if (Math.abs(r.balance) >= 1) { this.endRide(false); return; }
      if (r.highG >= 30 && !r.paid) { r.paid = true; this.endRide(true); return; }
      if (r.elapsed >= 90) this.endRide(false);
      return;
    }
    if (this.shift) {
      if (pd > 600 || this.game.player.vehicle || !this.open()) { this.endShift(false); return; }
      const s = this.shift;
      s.left -= dt;
      const st = this.stations[s.idx];
      const d = this.dist(st.x, st.z);
      if (this.game.input.down('KeyE') && d < 2.6) {
        s.hold += dt;
        if (s.hold >= 2) {
          s.idx++; s.hold = 0;
          if (s.idx >= this.stations.length) { this.endShift(true); return; }
          this.game.bus.emit('toast', { big: 'STATION SANDBAGGED', small: `${s.idx}/6 done` });
        }
      } else if (s.hold > 0 && d >= 2.6) {
        // stepped away mid-hold: the station breaches and the run resets
        this.game.bus.emit('toast', { big: 'STATION BREACHED', small: 'You stepped away mid-hold - run reset' });
        s.idx = 0; s.hold = 0;
      } else if (!this.game.input.down('KeyE')) {
        s.hold = Math.max(0, s.hold - dt * 2);
      }
      this.setPanel(`STATION ${Math.min(6, s.idx + 1)}/6 - hold E 2 s here (${s.hold.toFixed(1)} s) - ${Math.ceil(s.left)} s left`, s.idx / 6);
      if (s.left <= 0) this.endShift(false);
      return;
    }
    if (this.read) {
      if (pd > 600 || this.game.player.vehicle || !this.open()) { this.endRead(false); return; }
      this.read.elapsed += dt;
      const pos = this.sweepPos();
      this.setPanel(`HITS ${this.read.hits}/3 - MISSES ${this.read.misses}/3 - E in the green`, pos, this.read.zoneLo, this.read.zoneHi);
      if (this.game.input.pressed('KeyE')) {
        if (pos >= this.read.zoneLo && pos <= this.read.zoneHi) {
          this.read.hits++; this.newZone();
          if (this.read.hits >= 3) { this.endRead(true); return; }
        } else {
          this.read.misses++;
          if (this.read.misses >= 3) { this.endRead(false); return; }
        }
      }
      return;
    }
    if (pd > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'SHAKE LAB - CLOSED (08:00-18:00)';
      this.hint.style.opacity = pd < 60 ? '1' : '0';
      return;
    }
    if (this.dist(TABLE_X, TABLE_Z - 2.2) < 2.6) {
      this.hint.textContent = 'E - Ride the shake table (90 s, brace with W, shift with A/D)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startRide();
    } else if (this.dist(TANK_X, TANK_Z + 2.6) < 2.8) {
      this.hint.textContent = 'E - Tsunami wave-runner shift (5 min, 6 sandbag stations)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startShift();
    } else if (this.dist(this.X(-8), this.Z(3.5)) < 2.6 || this.dist(CX, this.Z(3.5)) < 2.6 || this.dist(this.X(8), this.Z(3.5)) < 2.6) {
      this.hint.textContent = 'E - Take a seismometer reading (3 hits, +10 HP)';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE')) this.startRead();
    } else {
      this.hint.style.opacity = '0';
    }
  }
}
