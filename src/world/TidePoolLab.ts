/**
 * S2819 - The Tide-Pool Lab (Palm Flats, 369, -205): a walk-in field lab with a raised
 * boardwalk over six glass tide pools. The tide is the clock: it drains over 60 s and
 * rises over 30 s in a 90 s cycle (game.time, so the showreel clock jumps cannot fake it).
 * Survey the six pools in order - hold 2 s at each, only while the tide is draining - and
 * a rising tide wipes every completed pool, so start a run against the gauge. Inside the
 * hut: a microscope timing-bar (3 hits for 50 dollars) and a tide briefing (5 dollars, +10 HP).
 * Hours 08:00-19:00; creatures are instanced and show only at low tide; skip past 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const CX = 369, CZ = -205;
const W = 20, D = 11, FY = 0.18, H = 3.4, HW = W / 2, HD = D / 2;
const WOOD = 0x8a6a42, WOOD_D = 0x5e452a, SAND = 0xe6d9b8, TEAL = 0x2a9ab8, TEAL_D = 0x1a5a6e;
const ROCK = 0x8a8478, ROCK_D = 0x4a4640, CREAM = 0xf2ead8, GLASSY = 0x7fe8ff, ALGAE = 0x3f9a5a;
const DECK_Y = 0.55, WATER_LO = 0.3, WATER_HI = 0.52;
const POOLS_N = 6, HOLD_S = 2, DRAIN_S = 60, CYCLE_S = 90;
const BRIEF_PRICE = 5, BRIEF_CD = 30;
const POOLS: { x: number; z: number; name: string }[] = [];
for (let i = 0; i < 3; i++) POOLS.push({ x: CX - 5 + i * 5, z: CZ - 12.5, name: `POOL ${i + 1}` });
for (let i = 0; i < 3; i++) POOLS.push({ x: CX - 5 + i * 5, z: CZ - 15.5, name: `POOL ${i + 4}` });

interface Person { model: CharacterModel; phase: number; kind: 'bio' | 'vol' | 'guide' | 'log'; }
const _dummy = new THREE.Object3D();
const _col = new THREE.Color();
const _m = new THREE.Matrix4();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function boxAt(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  parts.push(tinted(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex));
}

export class TidePoolLab implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private room!: Room;
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // boardwalk, pools, gauge, creatures: only while a survey is live
  private hud: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private people: Person[] = [];
  private creatures!: THREE.InstancedMesh;
  private creatureSpots: { x: number; y: number; z: number; kind: number; phase: number }[] = [];
  private water!: THREE.Mesh;
  private waterMat!: THREE.MeshStandardMaterial;
  private arm!: THREE.Mesh;
  private armMat!: THREE.MeshBasicMaterial;
  private boardGeo!: THREE.BufferGeometry;
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private restRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#7fe8ff', size: 8 };
  private mode: 'none' | 'survey' | 'scope' = 'none';
  private idx = 0;
  private startX = 0;
  private startZ = 0;
  private hits = 0;
  private misses = 0;
  private sweep = 0;
  private sweepDir = 1;
  private briefReady = 0;
  private visible = false;
  private lastHud = '';
  private lastBody = '';
  private lastRingIdx = -1;
  private prevCycle = -1;
  private lastTidePhase = '';
  private jarPos = { x: CX - 6, z: CZ - 3.8 };
  private scopePos = { x: CX + 2.5, z: CZ - 3.8 };
  private platformPos = { x: CX - 7.5, z: CZ + 3.0 };
  private deskPos = { x: CX + 7, z: CZ - 8.5 };

  constructor(private game: Game) {
    (game as any).tidePoolLab = this;
    this.group.name = 'tidepool-lab';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'tidepool-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.runGroup);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef1ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'width:420px;background:rgba(6,28,38,.92);border:1px solid #2a9ab8;border-radius:10px;padding:10px 14px;color:#d8f6ff;font-family:Rajdhani,sans-serif;display:none;box-shadow:0 0 26px rgba(42,154,184,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:20px;font-weight:800;letter-spacing:2px;color:#7fe8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:15px;text-align:center;margin-top:3px;min-height:20px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0;background:linear-gradient(90deg,#1e7a86,#7fe8ff)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:9px;background:#0e2832;border:1px solid #2a9ab8;border-radius:7px;overflow:hidden';
    bar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, bar);
    const region = this.game.hud.region('bc');
    region.append(this.hud, this.panel);
    this.buildHut();
    this.buildBoardwalk();
    this.buildPeople();
    // At rest: one TIDE POOL sign and one 2.5 m ring only; pools and rings appear on survey start.
    props.add(this.group, 'sign', { x: CX, z: CZ - HD - 1.2, rotY: Math.PI, text: 'TIDE POOL', color: 0x2a9ab8 });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x7fe8ff, owner: this.group });
    this.rings = POOLS.map((p, i) => inst.add('ring', { x: p.x, y: 0.06, z: p.z, scale: 2.1, color: i === 0 ? 0xffd23f : 0x2a9ab8, owner: this.group }));
    this.rings.forEach((r) => r.setVisible(false));
    this.startRing = inst.add('ring', { x: this.deskPos.x, y: 0.06, z: this.deskPos.z, scale: 2.2, color: 0x7fe8ff, owner: this.group });
    this.startRing.setVisible(false);
  }

  debug() {
    return { active: this.mode !== 'none', visible: this.visible, x: CX, z: CZ, pools: POOLS.length, creatures: this.creatureSpots.length, lowTide: this.isLowTide(), tide: +this.tideLevel().toFixed(2), phase: this.phase(), mode: this.mode, pool: this.idx, hits: this.hits, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  busy() { return this.mode !== 'none'; }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private phase(): 'draining' | 'rising' { return (this.game.time % CYCLE_S) < DRAIN_S ? 'draining' : 'rising'; }
  private tideLevel() {
    const c = this.game.time % CYCLE_S;
    return c < DRAIN_S ? 1 - 0.85 * (c / DRAIN_S) : 0.15 + 0.85 * ((c - DRAIN_S) / (CYCLE_S - DRAIN_S));
  }
  private isLowTide() { return this.tideLevel() < 0.35; }

  private solid(r: Room, x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    const c = r.solid(x, y, z, hx, hy, hz); this.cols.push(c); return c;
  }
  private door(r: Room, kind: 'swing' | 'slide', x: number, y: number, z: number, nx: number, nz: number, w: number, h: number, mat: THREE.Material, color?: number) {
    const d = r.door(kind, x, y, z, nx, nz, w, h, mat, color); this.cols.push(d.collider); return d;
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    this.hud.remove(); this.panel.remove();
    delete (this.game as any).tidePoolLab;
    for (const r of this.rings) r.remove();
    this.startRing.remove(); this.restRing.remove();
    if (this.room) { this.room.tick = undefined; this.game.gfx.scene.remove(this.room.parent); }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && m.geometry !== this.boardGeo) m.geometry.dispose(); });
    this.runGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && m.geometry !== this.boardGeo) m.geometry.dispose(); });
    if (this.boardGeo) this.boardGeo.dispose();
    if (this.waterMat) this.waterMat.dispose();
    if (this.armMat) this.armMat.dispose();
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
  }

  private buildHut() {
    const root = new THREE.Group(); root.name = 'tidepool-root'; this.game.gfx.scene.add(root);
    const r = new Room('Tide-Pool Lab', this.game.world, root, 0xcfeeff);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 11; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1.0, 0.02, 1.0, (i + j) % 2 ? SAND : 0xdccfae, 0, 0, 3);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    this.solid(r, CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, TEAL_D); this.solid(r, this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.05), FY, this.Z(-HD), 4.9, H, 0.15, CREAM);
      this.solid(r, this.X(s * 5.05), FY, this.Z(-HD), 2.45, H / 2, 0.08);
      k.box(this.X(s * 5.05), FY + 1.05, this.Z(-HD), 2.4, 0.05, 0.05, TEAL, 0, 1.2);
      pane(r.ext, this.X(s * 5.05), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'tidepool-glass');
      r.window(this.X(s * 5.05), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
    }
    k.box(CX, FY + 2.3, this.Z(-HD), 1.6, H - 2.3, 0.15, CREAM);
    this.solid(r, CX, FY + 2.3, this.Z(-HD), 0.8, (H - 2.3) / 2, 0.08);
    k.box(this.X(HW), FY + 2.3, this.Z(0), 0.15, H - 2.3, 4.4, CREAM);
    this.solid(r, this.X(HW), FY + 2.3, this.Z(0), 0.08, (H - 2.3) / 2, 2.2);
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.3);
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 'tidepool-glass');
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 2.6, 0xb8ecff, 'tidepool-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4f8f0, true);
    for (const u of [-7, -2, 3, 7.5]) for (const v of [-3.5, 3.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-6, -3.8], [2.5, -3.8], [0, 1.5], [6.5, 3.2]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, TEAL_D, 3.4);
    // bench + sample jars
    k.box(this.jarPos.x, FY, this.jarPos.z, 3.6, 0.9, 1.2, WOOD_D);
    k.box(this.jarPos.x, FY + 0.9, this.jarPos.z, 3.7, 0.06, 1.3, WOOD);
    for (let i = 0; i < 4; i++) { k.box(this.jarPos.x - 1.4 + i * 0.95, FY + 1.05, this.jarPos.z + 0.3, 0.5, 0.3, 0.4, i % 2 ? TEAL : CREAM); r.seat(this.jarPos.x - 1.4 + i * 0.95, FY, this.jarPos.z - 1.1, 0); }
    this.solid(r, this.jarPos.x, FY, this.jarPos.z, 1.8, 0.5, 0.6);
    r.look(this.jarPos.x, FY, this.jarPos.z - 1.3, 0);
    // microscope table
    k.box(this.scopePos.x, FY, this.scopePos.z, 2.2, 0.85, 1.1, WOOD_D);
    k.box(this.scopePos.x, FY + 0.85, this.scopePos.z, 2.3, 0.06, 1.2, WOOD);
    k.box(this.scopePos.x - 0.5, FY + 1.1, this.scopePos.z, 0.12, 0.5, 0.12, TEAL_D);
    k.prism(this.scopePos.x - 0.5, FY + 1.55, this.scopePos.z, 0.13, 0.3, TEAL, 8, 1.0);
    k.box(this.scopePos.x + 0.4, FY + 0.95, this.scopePos.z, 0.5, 0.2, 0.4, CREAM, 0, 0.6);
    k.box(this.scopePos.x + 0.4, FY + 1.06, this.scopePos.z, 0.4, 0.03, 0.3, 0x2f7a86, 0, 1.2);
    this.solid(r, this.scopePos.x, FY, this.scopePos.z, 1.1, 0.5, 0.55);
    r.look(this.scopePos.x, FY, this.scopePos.z - 1.3, 0);
    // viewing platform
    const p = this.platformPos;
    k.box(p.x, FY, p.z, 3.4, 0.35, 2.4, WOOD_D);
    k.box(p.x, FY + 0.35, p.z, 3.4, 0.05, 2.4, WOOD, 0, 0.6);
    for (const dx of [-1.6, 1.6]) for (const dz of [-1.1, 1.1]) k.box(p.x + dx, FY + 0.35, p.z + dz, 0.08, 1.0, 0.08, WOOD_D);
    k.box(p.x, FY + 1.35, p.z - 1.15, 3.4, 0.07, 0.07, WOOD_D);
    k.box(p.x, FY + 1.35, p.z + 1.15, 3.4, 0.07, 0.07, WOOD_D);
    this.solid(r, p.x, FY, p.z, 1.7, 0.2, 1.2);
    r.look(p.x, FY, p.z + 1.6, Math.PI);
    this.door(r, 'swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x2a9ab8);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-6), y: FY, z: this.Z(-2.4), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4a3c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, WOOD_D); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, WOOD_D); }
    roomShell(r, ex, 0xf2ead8, false, 2);
    ex.flush(r.ext, 'tidepool-shell', sharedDressMaterial(), 420, true);
  }

  private buildBoardwalk() {
    const parts: THREE.BufferGeometry[] = [];
    const X0 = CX - 8.5, X1 = CX + 8.5, Z0 = CZ - 10.5, Z1 = CZ - 17.5;
    // deck planks with pool cutouts: walkways between and around the two rows
    for (let x = X0 + 0.3; x < X1 - 0.2; x += 0.62) {
      boxAt(parts, WOOD, x, DECK_Y, CZ - 11.2, 0.55, 0.1, 1.7);
      boxAt(parts, WOOD, x, DECK_Y, CZ - 16.8, 0.55, 0.1, 1.7);
    }
    for (let x = X0 + 0.3; x < X1 - 0.2; x += 0.62) {
      boxAt(parts, x % 1.24 < 0.62 ? WOOD : 0x7a5a38, x, DECK_Y, CZ - 13.95, 0.55, 0.1, 1.15);
    }
    // posts + rails
    for (let x = X0; x <= X1; x += 3.4) {
      for (const z of [Z0, Z1]) parts.push(tinted(new THREE.CylinderGeometry(0.09, 0.11, DECK_Y, 7).translate(x, DECK_Y / 2, z), WOOD_D));
      boxAt(parts, WOOD_D, x, DECK_Y + 0.55, Z0, 0.1, 0.08, 0.1);
      boxAt(parts, WOOD_D, x, DECK_Y + 0.55, Z1, 0.1, 0.08, 0.1);
    }
    boxAt(parts, WOOD_D, CX, DECK_Y + 0.55, Z0, X1 - X0, 0.08, 0.1);
    boxAt(parts, WOOD_D, CX, DECK_Y + 0.55, Z1, X1 - X0, 0.08, 0.1);
    boxAt(parts, TEAL_D, CX, DECK_Y + 0.28, Z0, X1 - X0, 0.06, 0.08);
    boxAt(parts, TEAL_D, CX, DECK_Y + 0.28, Z1, X1 - X0, 0.06, 0.08);
    // pool basins: wet rock rim, dark wet interior, algae lumps
    for (const p of POOLS) {
      boxAt(parts, ROCK, p.x, 0.28, p.z, 3.4, 0.56, 2.1);
      boxAt(parts, ROCK_D, p.x, 0.52, p.z, 3.0, 0.1, 1.7);
      boxAt(parts, TEAL_D, p.x, 0.56, p.z - 1.05, 3.4, 0.08, 0.18);
      boxAt(parts, TEAL_D, p.x, 0.56, p.z + 1.05, 3.4, 0.08, 0.18);
      for (let j = 0; j < 4; j++) parts.push(tinted(new THREE.SphereGeometry(0.16, 7, 5).scale(1, 0.45, 1).translate(p.x - 1.1 + j * 0.73, 0.58, p.z - 0.55 + (j % 2) * 1.1), j % 2 ? ALGAE : ROCK));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.boardGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
    // one merged turquoise water sheet, lifted/dropped with the tide
    const wparts: THREE.BufferGeometry[] = [];
    for (const p of POOLS) wparts.push(tinted(new THREE.PlaneGeometry(2.9, 1.55).rotateX(-Math.PI / 2).translate(p.x, 0, p.z), 0xffffff));
    const wgeo = mergeGeometries(wparts, false);
    wparts.forEach((g) => g.dispose());
    if (!wgeo) return;
    this.waterMat = mats.unique({ color: 0x18c8d8, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.85, emissive: 0x0a6a7a, emissiveIntensity: 0.5 });
    this.water = new THREE.Mesh(wgeo, this.waterMat);
    this.water.name = 'tidepool-water'; this.water.renderOrder = 2;
    this.runGroup.add(this.water);
    // tide gauge: board + moving arm
    const gx = CX - 8.8, gz = CZ - 10.2;
    boxAt(parts, CREAM, gx, 1.7, gz, 0.12, 2.2, 1.1);
    const ggeo = mergeGeometries(parts, false);
    if (ggeo) { const gm = new THREE.Mesh(ggeo, mats.std({ vertexColors: true, roughness: 0.8 })); gm.matrixAutoUpdate = false; gm.updateMatrix(); this.runGroup.add(gm); }
    this.armMat = mats.uniqueBasic({ color: 0xffd23f });
    this.arm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 1.5, 0.06).translate(0, 0.75, 0), this.armMat);
    this.arm.position.set(gx + 0.12, 1.55, gz);
    this.runGroup.add(this.arm);
    // creatures: one instanced mesh, low tide only
    for (const p of POOLS) for (let c = 0; c < 3; c++)
      this.creatureSpots.push({ x: p.x - 1.0 + c * 1.0, y: 0.62, z: p.z - 0.45 + (c % 2) * 0.9, kind: c % 3, phase: p.x * 0.3 + c * 0.7 });
    const cgeo = new THREE.SphereGeometry(0.18, 7, 5);
    const cmat = mats.std({ roughness: 0.55, emissive: 0x7fe8ff, emissiveIntensity: 0.25 });
    this.creatures = new THREE.InstancedMesh(cgeo, cmat, this.creatureSpots.length);
    const cols = [0xe86a4a, 0xf2a03c, 0x7ab8a0, 0xe87aa0, 0x9ab8e8];
    for (let i = 0; i < this.creatureSpots.length; i++) {
      const s = this.creatureSpots[i];
      _dummy.position.set(s.x, s.y, s.z); _dummy.rotation.set(0, s.phase, 0);
      _dummy.scale.set(s.kind === 0 ? 1.5 : 1, s.kind === 2 ? 1.6 : 0.55, s.kind === 0 ? 1 : 1.4);
      _dummy.updateMatrix(); this.creatures.setMatrixAt(i, _dummy.matrix);
      this.creatures.setColorAt(i, _col.setHex(cols[i % cols.length]));
    }
    this.creatures.name = 'tidepool-creatures'; this.creatures.instanceMatrix.needsUpdate = true;
    if (this.creatures.instanceColor) this.creatures.instanceColor.needsUpdate = true;
    this.creatures.visible = false;
    this.runGroup.add(this.creatures);
    // No lamps, posts or stalls at rest: the boardwalk above is the run-only set.
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.people.push({ model: m, phase: this.people.length * 1.37, kind });
    return m;
  }
  private buildPeople() {
    this.person(MODELS.woman, true, this.jarPos.x, this.jarPos.z - 1.3, 0, 'bio');
    this.person(MODELS.man, false, this.scopePos.x, this.scopePos.z - 1.3, 0, 'bio');
    this.person(MODELS.woman, true, this.X(-3), this.Z(-3.8), 0, 'log');
    this.person(MODELS.man, false, this.X(4.5), this.Z(2.5), Math.PI, 'vol');
    this.person(MODELS.woman, true, this.X(1.5), this.Z(3.2), Math.PI, 'vol');
  }

  private tickRoom(t: number, dt: number) {
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 600) return;
    const open = this.open();
    for (const per of this.people) {
      per.model.object.visible = open;
      if (!open) continue;
      per.model.update(dt);
      const o = per.model.object;
      if (per.kind === 'bio') o.rotation.y = Math.sin(t * 1.6 + per.phase) * 0.25;
      else if (per.kind === 'guide') o.rotation.y = Math.PI / 2 + Math.sin(t * 0.7 + per.phase) * 0.4;
      else if (per.kind === 'log') o.position.y = FY + Math.abs(Math.sin(t * 0.8 + per.phase)) * 0.015;
      else o.rotation.y = Math.sin(t * 0.5 + per.phase) * 0.35;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }
  private showPanel(title: string, mark: boolean) {
    this.pTitle.textContent = title;
    this.pMark.style.display = mark ? 'block' : 'none';
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; }

  private endMode(pay: boolean) {
    if (this.mode === 'survey' && pay) {
      const gain = 150 + Math.round((1 - this.tideLevel()) * 100);
      this.game.bus.emit('cash', { amount: gain, reason: 'tidepool survey' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tidepool-survey', text: 'All six pools surveyed' });
      this.game.bus.emit('toast', { big: 'ALL SIX POOLS SURVEYED', small: `Beat the tide - +${gain} dollars` });
    } else if (this.mode === 'survey') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-survey', text: 'Survey ended' });
      this.game.bus.emit('toast', { big: 'SURVEY ENDED', small: 'The pools keep their secrets' });
    } else if (this.mode === 'scope' && pay) {
      this.game.bus.emit('cash', { amount: 50, reason: 'tidepool microscope run' });
      this.game.bus.emit('toast', { big: 'IDENTIFIED', small: 'Three clean reads - +50 dollars' });
    } else if (this.mode === 'scope') {
      this.game.bus.emit('toast', { big: 'MISIDENTIFIED', small: 'Three misses - no pay' });
    }
    this.mode = 'none'; this.idx = 0; this.lastBody = ''; this.hidePanel(); this.setHud('');
    this.runGroup.visible = false;
    for (const r of this.rings) r.setVisible(false);
    this.startRing.setVisible(false);
  }

  private surveyT = 0; private poolBlip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private startSurvey() {
    if (this.mode !== 'none' || !this.open()) return;
    this.mode = 'survey'; this.idx = 0; this.surveyT = 0;
    this.runGroup.visible = true;
    for (const r of this.rings) r.setVisible(true);
    this.startX = this.deskPos.x; this.startZ = this.deskPos.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'tidepool-survey', text: 'Survey six pools in order before the tide rises' });
    this.showPanel('SURVEY SHIFT', false);
    this.game.bus.emit('toast', { big: 'SURVEY START', small: `Pool 1 first - hold at each pool while the tide drains` });
  }
  private completePool() {
    const target = POOLS[this.idx];
    this.idx++;
    this.game.bus.emit('toast', { big: `${target.name} SURVEYED`, small: `${this.idx}/${POOLS_N} pools done` });
    if (this.idx >= POOLS_N) this.endMode(true);
  }
  private updateScope(dt: number) {
    this.sweep += this.sweepDir * dt * 85;
    if (this.sweep > 100) { this.sweep = 100; this.sweepDir = -1; }
    if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pMark.style.left = `${this.sweep.toFixed(1)}%`;
    const body = `MICROSCOPE - hits ${this.hits}/3, misses ${this.misses}/3 - tap when the marker is in the green (42-58%)`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.hits / 3 * 100).toFixed(1)}%`;
  }
  private tryHit() {
    if (this.mode !== 'scope') return;
    if (this.sweep >= 42 && this.sweep <= 58) {
      this.hits++;
      this.game.bus.emit('toast', { big: `SAMPLE ${this.hits}/3`, small: 'Clean read - keep it up' });
      if (this.hits >= 3) this.endMode(true);
    } else {
      this.misses++; this.game.shake += 0.01;
      this.game.bus.emit('toast', { big: 'BLURRED SAMPLE', small: `Marker at ${Math.round(this.sweep)}% - green zone is 42-58%` });
      if (this.misses >= 3) this.endMode(false);
    }
  }

  private buyBriefing() {
    if (this.game.time < this.briefReady) return;
    if (this.game.player.cash < BRIEF_PRICE) {
      this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `A tide briefing costs ${BRIEF_PRICE} dollars` });
      return;
    }
    this.game.bus.emit('cash', { amount: -BRIEF_PRICE, reason: 'tidepool briefing' });
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.briefReady = this.game.time + BRIEF_CD;
    let best = POOLS[0], bd = Infinity;
    for (const p of POOLS) { const d = this.dist(p.x, p.z); if (d < bd) { bd = d; best = p; } }
    this.game.frameBlips.push({ x: best.x, z: best.z, color: '#7fe8ff' });
    this.game.bus.emit('toast', { big: 'TIDE BRIEFING', small: `${this.isLowTide() ? 'Low tide - creatures are out' : this.phase() === 'draining' ? 'Tide draining - good survey window' : 'Tide rising - wait for the drain'} - nearest: ${best.name} - +10 HP` });
  }

  private offer(id: string, x: number, z: number, r: number, label: string, priority: number, hold: number | undefined, act: () => void) {
    (this.game as any).interact?.offer({ id, x, y: 1, z, r, label, priority, hold, act });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room?.group.visible ?? false;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push(this.blip);
    const d = Math.hypot(p.x - CX, p.z - CZ);
    if (d > 600) { this.setHud(''); this.runGroup.visible = false; if (this.mode !== 'none') this.endMode(false); return; }
    this.runGroup.visible = this.mode === 'survey';
    // tide: water + gauge arm, rising wipes a live survey
    const lvl = this.tideLevel();
    if (this.water) this.water.position.y = WATER_LO + lvl * (WATER_HI - WATER_LO);
    if (this.arm) this.arm.rotation.z = -1.0 + lvl * 2.0;
    const phase = this.phase();
    if (phase !== this.lastTidePhase) {
      if (phase === 'rising' && this.mode === 'survey' && this.idx > 0) {
        this.idx = 0;
        this.game.bus.emit('toast', { big: 'TIDE RISING', small: 'The rising water wiped your survey - wait for the drain' });
      }
      this.lastTidePhase = phase;
    }
    const low = this.isLowTide() && this.open();
    if (this.creatures.visible !== low) this.creatures.visible = low;
    if (low) {
      for (let i = 0; i < this.creatureSpots.length; i++) {
        const s = this.creatureSpots[i];
        _dummy.position.set(s.x + Math.sin(this.game.time * 0.7 + s.phase) * 0.12, s.y + (s.kind === 2 ? Math.sin(this.game.time * 1.3 + s.phase) * 0.03 : 0), s.z + Math.cos(this.game.time * 0.5 + s.phase) * 0.1);
        _dummy.rotation.set(0, s.phase + this.game.time * (s.kind === 0 ? 0.3 : 0.08), 0);
        _dummy.scale.set(s.kind === 0 ? 1.5 : 1, s.kind === 2 ? 1.6 : 0.55, s.kind === 0 ? 1 : 1.4);
        _dummy.updateMatrix(); this.creatures.setMatrixAt(i, _dummy.matrix);
      }
      this.creatures.instanceMatrix.needsUpdate = true;
    }
    if (this.mode !== 'none' && (!this.open() || Math.hypot(p.x - this.startX, p.z - this.startZ) > 40)) { this.endMode(false); return; }
    if (this.mode === 'survey') {
      const target = POOLS[this.idx];
      this.poolBlip.x = target.x; this.poolBlip.z = target.z; this.game.frameBlips.push(this.poolBlip); // where to go next
      this.surveyT += dt; if (this.surveyT > 240) { this.endMode(false); return; }
      const body = phase === 'rising'
        ? `SURVEY ${this.idx}/${POOLS_N} - TIDE RISING, wait for the drain - next: ${target.name}`
        : `SURVEY ${this.idx + 1}/${POOLS_N} - next: ${target.name} - hold 2 s at the yellow ring`;
      if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
      this.pFill.style.width = `${(this.idx / POOLS_N * 100).toFixed(1)}%`;
      this.pMark.style.display = 'none';
      if (this.idx !== this.lastRingIdx) {
        this.lastRingIdx = this.idx;
        this.rings.forEach((r, i) => r.setColor(i === this.idx ? 0xffd23f : i < this.idx ? 0x3cdc5a : 0x2a9ab8));
      }
      if (this.startRing.visible !== false) this.startRing.setVisible(false);
      if (phase === 'draining' && this.dist(target.x, target.z) < 3.2)
        this.offer('tidepool-pool', target.x, target.z, 3.2, `Survey ${target.name} - hold to work`, 6, HOLD_S, () => this.completePool());
      this.setHud('');
      return;
    }
    if (this.mode === 'scope') {
      for (const r of this.rings) r.setVisible(false);
      this.startRing.setVisible(false);
      this.updateScope(dt);
      if (this.dist(this.scopePos.x, this.scopePos.z - 1.3) < 3.2)
        this.offer('tidepool-scope', this.scopePos.x, this.scopePos.z, 3.2, 'Microscope - tap in the green', 6, undefined, () => this.tryHit());
      this.setHud('');
      return;
    }
    this.lastRingIdx = -1;
    if (this.rings[0]) this.rings.forEach((r) => r.setColor(0x2a9ab8));
    for (const r of this.rings) r.setVisible(false);
    this.startRing.setVisible(false);
    if (this.game.player.vehicle) { this.setHud(''); return; }
    if (!this.open()) {
      this.setHud(d < 60 ? 'THE TIDE-POOL LAB - CLOSED (08:00-19:00)' : '');
      return;
    }
    if (this.dist(this.deskPos.x, this.deskPos.z) < 3.5)
      this.offer('tidepool-start', this.deskPos.x, this.deskPos.z, 3.5, 'Start survey shift - 6 pools, 150-250 dollars', 5, undefined, () => this.startSurvey());
    if (this.dist(this.scopePos.x, this.scopePos.z - 1.3) < 3.2)
      this.offer('tidepool-scope-start', this.scopePos.x, this.scopePos.z, 3.2, 'Microscope: 3 hits in the green for 50 dollars', 5, undefined, () => {
        this.mode = 'scope'; this.hits = 0; this.misses = 0; this.sweep = 0; this.sweepDir = 1;
        this.startX = this.scopePos.x; this.startZ = this.scopePos.z;
        this.showPanel('MICROSCOPE', true);
      });
    if (this.dist(this.platformPos.x, this.platformPos.z) < 3)
      this.offer('tidepool-brief', this.platformPos.x, this.platformPos.z, 3, this.game.time < this.briefReady ? 'Briefing cooling...' : `Tide briefing: ${BRIEF_PRICE} dollars, +10 HP`, 5, undefined, () => this.buyBriefing());
    this.setHud(d < 40 ? `TIDE ${phase === 'draining' ? 'DRAINING' : 'RISING'} - ${Math.ceil(DRAIN_S - (this.game.time % CYCLE_S) > 0 ? DRAIN_S - (this.game.time % CYCLE_S) : (CYCLE_S - (this.game.time % CYCLE_S)))} s to ${phase === 'draining' ? 'low tide' : 'the drain'}` : '');
  }
}
