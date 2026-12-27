/**
 * S172 — The Ascent climbing gym: a 24 x 14 m walk-in climbing gym at block centre
 * (-41, -41) in Crown Heights, north door on the wall at z=-48 facing -z. Built on the
 * Room / INTERIORS pattern (id 'climbinggym'), so InteriorLife opens the door and
 * portal-culls the room. Inside: a 9 m training wall with 3 colour-coded routes
 * (red / green / blue), a bouldering pit with crash mats, a top-out ledge, a chalk
 * station, a shoe rack and a belay desk; a coach, a belayer and 8 climbers with
 * 09:00-23:00 routines. Real play: E at the belay desk starts a 10 dollar 5-minute
 * climb (A/D to move across holds, hold E for 2 s to clip, top out for 100-250
 * dollars by route), E at the chalk station buys a 5 dollar chalk bag (+10 HP),
 * E at the shoe rack starts a 5-minute belay shift (hold 6 marked climbers in
 * order for 120-250 dollars). Open 09:00-23:00. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -41, CZ = -41;
const W = 24, D = 14, FY = 0.18, H = 10.2, WALL_H = 9;
const WALL_Z = CZ + 6.6;
const ORANGE = 0xff7a1a, TEAL = 0x14a8a0, STEEL = 0x8a9096, DARK = 0x22242a;
const RED = 0xe83a3a, GREEN = 0x3ac86a, BLUE = 0x3a8ae8, WHITE = 0xf2f0e8, WOOD = 0x9a6a42, WOOD2 = 0x7d5432;
const CLIMB_PRICE = PAY.petty, CLIMB_TIME = 120, CLIP_TIME = 2, CLIP_STEP = 1.5;
const HOLD_COUNT = 6, HOLD_WORK = 1, SLIP_COST = 10;
const HOLD_COLORS = [RED, GREEN, BLUE, 0xffc93a, WHITE];
const CHALK_PRICE = 5, CHALK_CD = 30, BELAY_TIME = 300;

interface Person { model: CharacterModel; baseY: number; phase: number; kind: 'coach' | 'belayer' | 'wall' | 'chalk' | 'spot' | 'queue'; homeX: number; homeZ: number; }

export class RoomClimbingGym implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  static spot = [-41, 2, -58, 16, -41, 2, -41]; // north front: stone face, CLIMB neon, belay desk and kerb car
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private pMark: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private people: Person[] = [];
  private patrons: CharacterModel[] = [];
  private belayPos = { x: CX + 7.5, z: CZ - 4.6 };
  private chalkPos = { x: CX - 9.4, z: CZ + 0.5 };
  private shoePos = { x: CX + 9.6, z: CZ - 1.5 };
  private belayTargets: { x: number; z: number }[] = [];
  private mode: 'none' | 'climb' | 'belay' = 'none';
  private left = 0;
  private height = 0;
  private clipProg = 0;
  private lateral = 0;
  private marker = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), mats.std({ color: 0xffd23f, emissive: 0xffd23f, emissiveIntensity: 2 }));
  private belayRing = new THREE.Mesh(new THREE.TorusGeometry(0.85, 0.06, 8, 22), mats.std({ color: 0x3ac86a, emissive: 0x3ac86a, emissiveIntensity: 1.6 }));
  private belayIdx = 0;
  private holdProg = 0;
  private chalkUntil = 0;
  private startX = 0;
  private startZ = 0;
  private visible = false;
  private dimmed = false;
  private lastBody = '';
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private wallPivot = new THREE.Group();
  private chalkMark = new THREE.Mesh(new THREE.SphereGeometry(0.2, 10, 8), mats.uniqueBasic({ color: 0xffffff }));
  private bell = new THREE.Group();
  private bellMat = mats.unique({ color: 0xd8a028, metalness: 0.85, roughness: 0.3, emissive: 0x552200 });
  private lampMat = mats.unique({ color: 0x2a2a12, emissive: 0xffc93a, emissiveIntensity: 1.2, roughness: 0.4 });
  private ropeA: THREE.Mesh | null = null;
  private ropeB: THREE.Mesh | null = null;
  private lampHead: THREE.Mesh | null = null;
  private holds = 0;
  private watching = false;
  private watchT = 0;
  private anchorX = 0;
  private anchorZ = 0;
  private moveWin = 0;
  private inZone = false;
  private falls = 0;
  private bellRung = false;
  private parked: Vehicle | null = null;
  private frontRing: InstHandle | null = null;
  private frontObjs: THREE.Object3D[] = [];
  private disposed = false;
  private _v = new THREE.Vector3();
  private _a = new THREE.Vector3();
  private _b = new THREE.Vector3();
  private _c = new THREE.Vector3();
  private _q = new THREE.Quaternion();
  private _up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).climbingGym = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:440px;background:rgba(16,12,8,.92);border:1px solid #ff7a1a;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,122,26,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffb36a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a2018;border:1px solid #ff7a1a;border-radius:7px;overflow:hidden';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#ff7a1a,#ffd76a)';
    this.pMark = document.createElement('div');
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff;display:none';
    this.pBar.append(this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hud); }
    this.build();
    this.buildFront();
    this.buildPeople();
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) { try { this.game.removeVehicle(this.parked); } catch { /* already gone */ } }
    this.parked = null;
    this.frontRing?.remove(); this.frontRing = null;
    for (const o of this.frontObjs) o.parent?.remove(o); this.frontObjs.length = 0;
    this.lampMat.dispose();
    try { this.room.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); } catch { /* room may be gone */ }
    this.hud?.remove(); this.hint?.remove(); this.panel?.remove();
    delete (this.game as any).climbingGym;
  }

  /** Reacting Belay front: stone face, gold CLIMB neon, one belay desk, one kerb car, one ring. */
  private buildFront() {
    const HD = D / 2;
    const parent = this.game.gfx.scene;
    const stone = mats.look('stone');
    const green = mats.std({ color: 0x1f7a4d, roughness: 0.8 });
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, x: number, y: number, z: number) => { const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g); };
    push((W - 2.2) / 2, H, 0.12, CX - (1.1 + (W - 2.2) / 4), FY + H / 2, this.Z(-HD) - 0.18);
    push((W - 2.2) / 2, H, 0.12, CX + (1.1 + (W - 2.2) / 4), FY + H / 2, this.Z(-HD) - 0.18);
    push(W + 0.6, 0.5, 0.3, CX, FY + H + 0.25, this.Z(-HD) - 0.18);
    push((W - 2.2) / 2, 0.35, 0.3, CX - (1.1 + (W - 2.2) / 4), FY + 0.35, this.Z(-HD) - 0.2);
    push((W - 2.2) / 2, 0.35, 0.3, CX + (1.1 + (W - 2.2) / 4), FY + 0.35, this.Z(-HD) - 0.2);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, stone); m.name = 'climb-stone-front'; m.castShadow = false; m.receiveShadow = true; parent.add(m); this.frontObjs.push(m); }
    const trim: THREE.BufferGeometry[] = [];
    const t1 = new THREE.BoxGeometry(W + 0.4, 0.28, 0.16).toNonIndexed(); t1.translate(CX, FY + H - 0.5, this.Z(-HD) - 0.26); trim.push(t1);
    const t2 = new THREE.BoxGeometry(0.28, H - 1, 0.16).toNonIndexed(); t2.translate(CX - W / 2 - 0.1, FY + H / 2, this.Z(-HD) - 0.26); trim.push(t2);
    const t3 = new THREE.BoxGeometry(0.28, H - 1, 0.16).toNonIndexed(); t3.translate(CX + W / 2 + 0.1, FY + H / 2, this.Z(-HD) - 0.26); trim.push(t3);
    const tgeo = mergeGeometries(trim, false); trim.forEach((g) => g.dispose());
    if (tgeo) { const m = new THREE.Mesh(tgeo, green); m.name = 'climb-green-trim'; parent.add(m); this.frontObjs.push(m); }
    this.frontObjs.push(props.add(parent, 'neon', { x: CX, y: FY + 7.2, z: this.Z(-HD) - 0.5, rotY: Math.PI, text: 'CLIMB', color: 0xffc93a }));
    this.frontObjs.push(props.add(parent, 'desk', { x: CX - 6.5, z: this.Z(-HD) - 2.6, rotY: Math.PI, text: 'BELAY', color: 0x2f8f5b }));
    this.frontObjs.push(props.add(parent, 'lamp', { x: CX - 9.5, z: this.Z(-HD) - 2.4, color: 0xffd98a }));
    this.frontObjs.push(props.add(parent, 'floodlight', { x: CX + 13.5, z: this.Z(-HD) - 2.4, rotY: Math.PI, color: 0xfff2cc }));
    this.frontObjs.push(props.add(parent, 'cones', { x: CX + 5, z: this.Z(-HD) - 2.2, rotY: Math.PI / 2, color: 0xff7a1a }));
    this.frontRing = inst.add('ring', { x: CX - 6.5, y: 0.05, z: this.Z(-HD) - 3.6, scale: 3, color: 0xffc93a, owner: parent });
    try {
      this.parked = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 9.5, 0.9, this.Z(-HD) - 2.2), Math.PI / 2, 0x1f7a4d);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  debug() {
    return {
      active: this.mode !== 'none', visible: this.visible, x: CX, z: CZ,
      climbers: this.patrons.length, climbing: this.mode,
      height: +this.height.toFixed(1), holds: this.holds, left: Math.ceil(this.left), route: this.lateral < -6 ? 'red' : this.lateral > 6 ? 'blue' : 'green',
      belayIdx: this.belayIdx, tod: +this.game.gfx.timeOfDay.toFixed(2),
      watching: this.watching, falls: this.falls, parked: !!this.parked,
    };
  }

  /** End whatever run is going (no arguments): also the on-air test's way out. */
  stop() { if (this.mode !== 'none') this.endActivity(false); this.setHud(''); }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(url: string, volume = 0.5) {
    try { (this.game as any).audio?.play(url, { volume, position: this._v.set(CX, FY + this.height + 1, WALL_Z) }); } catch { /* optional */ }
  }

  private build() {
    const root = new THREE.Group(); root.name = 'climbing-gym-root'; this.game.gfx.scene.add(root);
    const r = new Room('ClimbingGym', this.game.world, root, 0xffd9a0);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // rubber-tile floor, slightly darker in the pit zone
    for (let i = 0; i < 40; i++) for (let j = 0; j < 23; j++) {
      const u = -HW + 0.3 + i * 0.6, v = -HD + 0.3 + j * 0.6;
      k.box(this.X(u), FY, this.Z(v), 0.6, 0.02, 0.6, v > 2 ? 0x3a3d46 : (i + j) % 2 ? 0x2c2e34 : 0x27292f, 0, 0, 4);
    }
    // side + south walls (climbing wall mounts on the south face)
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x5a4c3c);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      k.box(this.X(s * 5.6), FY, this.Z(HD), 3.4, 1.05, 0.15, 0x4a3c2c);
      k.box(this.X(s * 5.6), FY + 2.55, this.Z(HD), 3.4, H - 2.55, 0.15, 0x4a3c2c);
      k.box(this.X(s * 5.6), FY + 1.05, this.Z(HD + 0.05), 3.4, 0.05, 0.05, ORANGE, 0, 1.4);
      r.window(this.X(s * 5.6), FY + 1.8, this.Z(HD), 0, 1, 1.7);
      pane(r.ext, this.X(s * 5.6), FY + 1.05, this.Z(HD), 3.4, 1.5, 0.03, 'climb-glass');
      r.impostor(glowPanel(this.X(s * 5.6), FY + 1.05, this.Z(HD + 0.25), 3.4, 1.5, 0.02, 0xff8a3a, 'climb-impostor'));
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x4a3c2c);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    // north wall with door gap at u=0
    for (const s of [-1, 1]) {
      k.box(this.X(s * 10.9), FY, this.Z(-HD), 10.9, H, 0.15, 0x6a5a44);
      r.solid(this.X(s * 10.9), FY, this.Z(-HD), 5.45, H / 2, 0.08);
      k.box(this.X(s * 3.3), FY, this.Z(-HD), 4.4, H, 0.15, 0x6a5a44);
      r.solid(this.X(s * 3.3), FY, this.Z(-HD), 2.2, H / 2, 0.08);
    }
    k.box(CX, FY + 2.55, this.Z(-HD), 2.2, H - 2.55, 0.15, 0x6a5a44);
    r.solid(CX, FY + 2.55, this.Z(-HD), 1.1, (H - 2.55) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xd8d2c8, true);
    for (const u of [-9, -4.5, 0, 4.5, 9]) for (const v of [-4, 4]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.6);
    for (const [u, v] of [[-8, 0], [8, 0], [0, -4]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.5, 0x2a2c30, 3.6);
    // ---- 9 m training wall on the south face: pivots at its foot and leans toward the
    // player (0-12 deg, 6 s cycle). Wall panels + holds are two merged vertex-colour meshes.
    this.wallPivot.name = 'climb-wall-pivot';
    this.wallPivot.position.set(CX, FY, WALL_Z);
    r.group.add(this.wallPivot);
    {
      const col = new THREE.Color();
      const tint = (g: THREE.BufferGeometry, hex: number) => {
        const n = g.attributes.position.count, a = new Float32Array(n * 3);
        col.set(hex); for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; }
        g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
      };
      const wallParts: THREE.BufferGeometry[] = [];
      for (const seg of [-1, 0, 1]) {
        wallParts.push(tint(new THREE.BoxGeometry(6.6, WALL_H, 0.5).toNonIndexed().translate(seg * 6.7, WALL_H / 2, 0), seg === 0 ? 0x8a7a5c : 0x7d6c52));
        wallParts.push(tint(new THREE.BoxGeometry(6.8, 0.25, 0.6).toNonIndexed().translate(seg * 6.7, WALL_H + 0.12, 0), DARK));
        wallParts.push(tint(new THREE.BoxGeometry(0.18, WALL_H, 0.05).toNonIndexed().translate(seg * 6.7 - 3.3, WALL_H / 2, -0.28), 0x4a4238));
      }
      for (const [u, c] of [[-8.6, RED], [0, GREEN], [8.6, BLUE]] as [number, number][]) {
        for (let yy = 1; yy < WALL_H; yy += 1.5) wallParts.push(tint(new THREE.BoxGeometry(0.18, 0.18, 0.04).toNonIndexed().translate(u, yy, -0.28), c));
        wallParts.push(tint(new THREE.BoxGeometry(1.6, 0.3, 0.06).toNonIndexed().translate(u, WALL_H - 0.15, -0.3), c));
      }
      const wallGeo = mergeGeometries(wallParts, false); wallParts.forEach((g) => g.dispose());
      if (wallGeo) { const m = new THREE.Mesh(wallGeo, mats.std({ vertexColors: true, roughness: 0.85 })); m.name = 'climb-wall'; this.wallPivot.add(m); }
      // rounded holds in five colours (flattened, randomly squashed spheres)
      const holdParts: THREE.BufferGeometry[] = [];
      for (let row = 0; row < 10; row++) for (let ci = 0; ci < 12; ci++) {
        const u = -10.5 + ci * 1.9 + (row % 2 ? 0.95 : 0) + Math.sin(row * 7.3 + ci * 3.1) * 0.35;
        const y = 0.9 + row * 0.85 + Math.sin(row * 3.7 + ci) * 0.12;
        const g = new THREE.SphereGeometry(0.16, 9, 7).toNonIndexed();
        g.scale(1 + ((row * 3 + ci) % 3) * 0.22, 0.75 + ((row + ci * 2) % 3) * 0.18, 0.6);
        g.rotateZ(Math.sin(row * 2 + ci) * 0.3); g.rotateY(Math.cos(row + ci * 1.7) * 0.4);
        g.translate(u, y, -0.32);
        holdParts.push(tint(g, HOLD_COLORS[(row * 12 + ci) % HOLD_COLORS.length]));
      }
      const holdGeo = mergeGeometries(holdParts, false); holdParts.forEach((g) => g.dispose());
      if (holdGeo) { const m = new THREE.Mesh(holdGeo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.02 })); m.name = 'climb-holds'; this.wallPivot.add(m); }
    }
    r.solid(CX, FY, WALL_Z, 11, WALL_H / 2, 0.3);
    // top-out ledge across the top of the wall
    k.box(CX, FY + WALL_H + 0.18, WALL_Z - 0.7, 20, 0.25, 1.3, WOOD);
    k.box(CX, FY + WALL_H + 0.55, WALL_Z - 1.25, 20, 0.08, 0.08, STEEL);
    // bell at the top (ring it by topping out) + chalk mark + rope, all in the room group
    this.bell.name = 'climb-bell';
    this.bell.position.set(CX, FY + WALL_H + 0.75, WALL_Z - 0.7);
    const bellBody = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.32, 12), this.bellMat); bellBody.position.y = -0.16;
    const bellTop = new THREE.Mesh(new THREE.SphereGeometry(0.1, 10, 8), mats.std({ color: 0x8a9096, metalness: 0.8, roughness: 0.35 }));
    const bellBar = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.35, 0.08), mats.std({ color: DARK, metalness: 0.6, roughness: 0.4 })); bellBar.position.y = 0.18;
    this.bell.add(bellBody, bellTop, bellBar); r.group.add(this.bell);
    this.chalkMark.name = 'climb-chalk-mark'; this.chalkMark.visible = false; r.group.add(this.chalkMark);
    const ropeGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 6);
    this.ropeA = new THREE.Mesh(ropeGeo, this.lampMat); this.ropeA.name = 'climb-rope-a'; this.ropeA.visible = false; this.ropeA.frustumCulled = false; r.group.add(this.ropeA);
    this.ropeB = new THREE.Mesh(ropeGeo, this.lampMat); this.ropeB.name = 'climb-rope-b'; this.ropeB.visible = false; this.ropeB.frustumCulled = false; r.group.add(this.ropeB);
    this.lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.18, 0.18), this.lampMat); this.lampHead.name = 'climb-wall-lamp'; this.lampHead.position.set(CX - 10.5, FY + 8.2, WALL_Z - 0.35); r.group.add(this.lampHead);
    // ---- bouldering pit: crash mats + foam blocks in front of the wall ----
    const matCols = [0x2a6ac8, 0xe8e0d0, 0xc83a6a, 0x2a9ac8];
    for (let i = 0; i < 8; i++) {
      const x = this.X(-9.4 + i * 2.7), z = this.Z(4.4);
      k.box(x, FY, z, 2.6, 0.22, 3.2, matCols[i % 4]);
      k.box(x, FY + 0.24, z, 2.4, 0.06, 3.0, 0xf4f2ee, 0, 0, 3);
      r.solid(x, FY, z, 1.3, 0.12, 1.6);
    }
    for (const [u, v] of [[-4, 5.6], [3, 5.6], [7, 4.8]] as [number, number][]) k.box(this.X(u), FY, this.Z(v), 1.1, 0.5, 1.1, 0x3a3d46);
    // ---- chalk station on the west wall ----
    const chx = this.chalkPos.x, chz = this.chalkPos.z;
    k.box(chx, FY, chz, 2.6, 0.85, 1.0, WOOD);
    k.box(chx, FY + 0.85, chz, 2.8, 0.06, 1.1, WOOD2);
    for (let i = 0; i < 5; i++) k.lump(chx - 1 + i * 0.5, FY + 0.9, chz, 0.14, 0.14, 0.14, i % 2 ? 0xf2f0e8 : 0x9ad8e8, 0, 1.2);
    k.box(chx, FY, chz - 0.9, 0.8, 0.9, 0.8, DARK);
    r.solid(chx, FY, chz, 1.3, 0.45, 0.5);
    r.look(chx + 1.6, FY, chz, Math.PI / 2);
    // ---- shoe rack on the east wall ----
    const shx = this.shoePos.x, shz = this.shoePos.z;
    for (let shelf = 0; shelf < 3; shelf++) {
      k.box(shx, FY + 0.4 + shelf * 0.75, shz, 1.0, 0.05, 4.2, WOOD);
      for (let i = 0; i < 5; i++) k.box(shx - 0.25, FY + 0.5 + shelf * 0.75, shz - 1.8 + i * 0.9, 0.4, 0.18, 0.55, [RED, GREEN, BLUE, ORANGE, WHITE][(i + shelf) % 5]);
    }
    r.solid(shx, FY, shz, 0.55, 1.4, 2.1);
    r.look(shx - 1.4, FY, shz, -Math.PI / 2);
    // ---- belay desk, north-east ----
    const bx = this.belayPos.x, bz = this.belayPos.z;
    k.box(bx, FY, bz, 3.6, 0.85, 0.9, WOOD);
    k.box(bx, FY + 0.85, bz, 3.8, 0.06, 1.0, WOOD2);
    k.box(bx - 1.1, FY + 0.92, bz, 0.9, 0.45, 0.55, DARK);
    k.lump(bx - 1.1, FY + 1.17, bz, 0.3, 0.1, 0.22, 0x7fe8ff, 0, 1.6);
    k.box(bx + 0.9, FY + 0.92, bz, 0.5, 0.3, 0.4, ORANGE, 0, 1.0);
    r.solid(bx, FY, bz, 1.8, 0.45, 0.45);
    r.look(bx, FY, bz - 1.4, Math.PI);
    // belay targets: 6 climber spots along the pit / wall base
    this.belayTargets = [-9, -5.5, -2, 2, 5.5, 9].map((u) => ({ x: this.X(u), z: this.Z(4.6) }));
    // climb marker + belay ring live in the room group (portal-culled with it)
    this.marker.visible = false; this.marker.name = 'climb-marker'; r.group.add(this.marker);
    this.belayRing.rotation.x = -Math.PI / 2; this.belayRing.visible = false; this.belayRing.name = 'belay-ring'; r.group.add(this.belayRing);
    // ---- route chart on the north wall ----
    const chart = canvasTex(512, 256, (g) => {
      g.fillStyle = '#f4ecd8'; g.fillRect(0, 0, 512, 256);
      g.fillStyle = '#c83a3a'; g.font = 'bold 40px Rajdhani, sans-serif'; g.textAlign = 'left'; g.fillText('RED 100', 30, 60);
      g.fillStyle = '#2a9a5a'; g.fillText('GREEN 175', 30, 125);
      g.fillStyle = '#2a6ac8'; g.fillText('BLUE 250', 30, 190);
      g.fillStyle = '#1a1a1c'; g.font = 'bold 26px Rajdhani, sans-serif'; g.fillText('TOP OUT = PAY', 300, 240);
    });
    const chartMesh = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 1.7), mats.std({ map: chart, roughness: 0.8 }));
    chartMesh.position.set(this.X(-7), FY + 2.1, this.Z(-HD) + 0.1); chartMesh.name = 'climb-chart'; r.group.add(chartMesh);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), ORANGE);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: bx, y: FY, z: bz - 1.2, yaw: Math.PI }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-ClimbingGym@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    // exterior shell + neon sign (north face, approach from the block interior)
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x3a352c);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, ORANGE); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, ORANGE); }
    roomShell(r, ex, 0x6a5a44);
    ex.flush(r.ext, 'climb-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#1a0e06'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff7a1a'; g.shadowBlur = 16; g.fillStyle = '#ffe2c8'; g.fillText('THE ASCENT', 320, 42);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), this.signMat);
    sign.position.set(CX, FY + H + 0.62, this.Z(-HD) - 0.12); sign.name = 'climb-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', kind: Person['kind']): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('worker', female, () => 0.2 + this.people.length * 0.11));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    this.people.push({ model: m, baseY: FY, phase: this.people.length * 1.37, kind, homeX: x, homeZ: z });
    return m;
  }

  private buildPeople() {
    this.person(MODELS.man, false, this.X(6.2), this.Z(-3.4), 0.4, 'idle', 'coach');
    this.person(MODELS.woman, true, this.X(7.5), this.Z(-3.1), Math.PI, 'idle', 'belayer');
    // climbers hanging on the wall face (south wall)
    this.person(MODELS.man, false, this.X(-8.6), this.Z(5.6), Math.PI, 'idle', 'wall');
    this.person(MODELS.woman, true, this.X(-2), this.Z(5.6), Math.PI, 'idle', 'wall');
    this.person(MODELS.man, false, this.X(3.5), this.Z(5.6), Math.PI, 'idle', 'wall');
    this.person(MODELS.woman, true, this.X(8.6), this.Z(5.6), Math.PI, 'idle', 'wall');
    this.person(MODELS.man, false, this.X(-10.4), this.Z(-1), Math.PI / 2, 'idle', 'chalk');
    this.person(MODELS.woman, true, this.X(-5), this.Z(3.4), 0.6, 'idle', 'spot');
    this.person(MODELS.man, false, this.X(5.2), this.Z(-3.4), 0.4, 'idle', 'queue');
    this.person(MODELS.woman, true, this.X(9.2), this.Z(2.6), -Math.PI / 2, 'idle', 'queue');
    this.patrons = this.people.slice(2).map((p) => p.model);
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      const o = p.model.object;
      if (p.kind === 'wall') {
        // hanging on a route: slow bob + sway, facing the wall
        o.position.y = FY + 1.6 + Math.abs(Math.sin(t * 0.8 + p.phase)) * 0.35;
        o.rotation.y = Math.PI + Math.sin(t * 0.5 + p.phase) * 0.12;
      } else if (p.kind === 'chalk') {
        o.rotation.y = Math.PI / 2 + Math.sin(t * 1.2 + p.phase) * 0.3;
        o.position.y = FY + Math.abs(Math.sin(t * 2.2 + p.phase)) * 0.04;
      } else if (p.kind === 'belayer') {
        if (this.mode === 'climb') {
          // Reacting belayer: turn to face the wall (+z, yaw 0) while watching, look away while settling / slipped.
          const want = this.watching ? 0 : Math.PI;
          let off = want - o.rotation.y; while (off > Math.PI) off -= Math.PI * 2; while (off < -Math.PI) off += Math.PI * 2;
          o.rotation.y += off * Math.min(1, dt * 3.2);
        } else o.rotation.y = Math.PI + Math.sin(t * 0.7 + p.phase) * 0.2;
      } else {
        o.rotation.y = (p.kind === 'coach' ? 0.4 : p.kind === 'spot' ? 0.6 : -Math.PI / 2) + Math.sin(t * 0.5 + p.phase) * 0.25;
      }
    }
  }

  private endActivity(pay: boolean) {
    if (this.mode === 'climb') {
      this.marker.visible = false; this.chalkMark.visible = false;
      if (this.ropeA) this.ropeA.visible = false; if (this.ropeB) this.ropeB.visible = false;
      this.bell.rotation.z = 0; this.bellRung = false;
      this.setHud('');
      if (pay) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'belay climb - 6 holds' });
        this.game.bus.emit('toast', { big: 'CLIMB BANKED', small: `6 holds, belayer held - +${PAY.job} dollars` });
      } else if (this.falls > 0) this.game.bus.emit('toast', { big: 'TIME UP', small: `${this.falls} belayer slip${this.falls === 1 ? '' : 's'} - climb in bursts while he watches` });
      else this.game.bus.emit('toast', { big: 'TIME UP', small: `${this.holds} of 6 holds - hold only while the belayer watches` });
    }
    if (this.mode === 'belay') {
      this.belayRing.visible = false;
      if (pay) {
        const payAmt = Math.min(250, 120 + Math.round(this.left * 3));
        this.game.bus.emit('cash', { amount: payAmt, reason: 'belay shift' });
        this.game.bus.emit('toast', { big: 'BELAY SHIFT DONE', small: `6 climbers held - +${payAmt} dollars` });
      }
    }
    this.mode = 'none'; this.lastBody = '';
    this.panel.style.display = 'none';
  }

  private updateClimb(dt: number) {
    this.left -= dt;
    // Belayer cycle: watch the wall for a while, then settle and look away. Holds only land while watching.
    this.watchT -= dt;
    if (this.watchT <= 0) {
      this.watching = !this.watching;
      this.watchT = this.watching ? 4.5 : 3.2;
      if (this.watching) this.game.bus.emit('toast', { big: 'BELAYER WATCHING', small: 'Hold to take a hold now' });
    }
    this.lampMat.emissiveIntensity = this.watching ? 2.2 : 0.45;
    // Slip check: only inside the climb zone (by the wall face). >4 m travelled in a 3 s window slips him: -10 s.
    const p = this.game.player.position;
    this.inZone = p.z > WALL_Z - 4.2 && p.z < WALL_Z + 1 && Math.abs(p.x - CX) < 11;
    if (this.inZone) {
      this.moveWin += dt;
      if (Math.hypot(p.x - this.anchorX, p.z - this.anchorZ) > 4) {
        this.falls++; this.left -= SLIP_COST; this.watching = false; this.watchT = 3.2;
        this.anchorX = p.x; this.anchorZ = p.z; this.moveWin = 0;
        this.game.bus.emit('toast', { big: 'BELAYER SLIPPED', small: `Too fast - -${SLIP_COST} s, let him settle` });
        this.sound('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', 0.5);
      }
      if (this.moveWin >= 3) { this.anchorX = p.x; this.anchorZ = p.z; this.moveWin = 0; }
    } else { this.anchorX = p.x; this.anchorZ = p.z; this.moveWin = 0; }
    // Hold offer: hold 1 s, only while watching and in the zone. act() re-checks watching.
    if (this.watching && this.inZone && this.holds < HOLD_COUNT && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({ id: 'climb-hold', x: p.x, y: 1, z: p.z, r: 3, priority: 9, hold: HOLD_WORK, label: `Take hold ${this.holds + 1} / ${HOLD_COUNT} - belayer watching`, act: () => this.takeHold() });
    }
    // Climber marker at the wall face, height from holds.
    const faceZ = WALL_Z - 0.55;
    this.marker.visible = true;
    this.marker.position.set(this.X(this.lateral), FY + this.height + 0.5, faceZ);
    this.marker.scale.setScalar(1 + Math.sin(this.game.time * 6) * 0.12);
    this.chalkMark.visible = this.holds < HOLD_COUNT;
    if (this.chalkMark.visible) {
      this.chalkMark.position.set(this.X(this.lateral), FY + this.height + CLIP_STEP, faceZ);
      (this.chalkMark.material as THREE.MeshBasicMaterial).color.setHex(this.watching ? 0xffffff : 0xff4444);
    }
    // Rope: two sagging segments from the top anchor to the climber, on the lamp material.
    if (this.ropeA && this.ropeB) {
      this._a.set(this.X(this.lateral), FY + WALL_H + 0.4, WALL_Z - 0.7);
      this._b.set(this.X(this.lateral), FY + this.height + 0.5, faceZ);
      this._c.copy(this._a).add(this._b).multiplyScalar(0.5); this._c.y -= 0.35 + (this.watching ? 0 : 0.4); this._c.z += 0.3;
      this.placeRope(this.ropeA, this._a, this._c); this.placeRope(this.ropeB, this._c, this._b);
      this.ropeA.visible = true; this.ropeB.visible = true;
    }
    const body = `${this.watching ? 'BELAYER WATCHING - hold to take a hold' : 'BELAYER SETTLING - wait for him to look up'} - ${this.holds} / ${HOLD_COUNT} holds - ${this.height.toFixed(1)} m - ${Math.max(0, Math.ceil(this.left))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.holds / HOLD_COUNT * 100).toFixed(1)}%`;
    this.setHud(`BELAY ${this.holds}/${HOLD_COUNT}  ${this.watching ? 'WATCHING - HOLD' : 'SETTLING...'}  ${Math.max(0, Math.ceil(this.left))}s`);
    if (this.left <= 0) this.endActivity(false);
  }

  private placeRope(m: THREE.Mesh, from: THREE.Vector3, to: THREE.Vector3) {
    this._v.copy(to).sub(from); const len = this._v.length() || 0.001;
    m.position.copy(from).add(to).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(this._up, this._v.normalize());
    m.scale.set(1, len, 1);
  }

  private takeHold() {
    if (this.mode !== 'climb' || !this.watching || this.holds >= HOLD_COUNT) return;
    this.holds++; this.height = Math.min(WALL_H, this.holds * CLIP_STEP);
    this.lateral = Math.max(-9, Math.min(9, this.lateral + ((this.holds % 2) ? 1.2 : -1.2)));
    this.game.shake += 0.004;
    this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
    if (this.holds >= HOLD_COUNT) { this.ringBell(); this.endActivity(true); }
  }

  private ringBell() {
    if (this.bellRung) return; this.bellRung = true;
    this.bell.rotation.z = 0.18;
    this.sound('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', 0.8);
    this.game.bus.emit('toast', { big: 'BELL!', small: 'Top out - the wall leans no more' });
  }

  private updateBelay(dt: number) {
    this.left -= dt;
    const target = this.belayTargets[this.belayIdx];
    this.belayRing.visible = true;
    this.belayRing.position.set(target.x, FY + 0.06, target.z);
    this.belayRing.scale.setScalar(1 + Math.sin(this.game.time * 5) * 0.08);
    const near = this.dist(target.x, target.z) < 2.6;
    if (near && this.game.input.down('KeyE')) this.holdProg += dt; else this.holdProg = Math.max(0, this.holdProg - dt * 1.4);
    if (this.holdProg >= CLIP_TIME) {
      this.holdProg = 0; this.belayIdx++;
      this.game.shake += 0.003;
      if (this.belayIdx >= this.belayTargets.length) { this.endActivity(true); return; }
    }
    const body = `Hold climber ${this.belayIdx + 1} / 6 - ${near ? `HOLD E (${this.holdProg.toFixed(1)}/${CLIP_TIME} s)` : `go to the green ring (${Math.round(this.dist(target.x, target.z))} m)`} - ${Math.max(0, Math.ceil(this.left))} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.holdProg / CLIP_TIME * 100).toFixed(1)}%`;
    if (this.left <= 0) this.endActivity(false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    const dc = Math.hypot(p.x - CX, p.z - CZ);
    if (dc > 300 && this.mode === 'none') return;
    this.visible = this.room.group.visible;
    if (dc < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff7a1a' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    this.bell.rotation.z *= 0.9;
    const dim = !this.open();
    if (dim !== this.dimmed) {
      this.dimmed = dim;
      if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1);
    }
    if (this.mode !== 'none') {
      if (!this.open()) { this.endActivity(false); this.hint.style.opacity = '0'; return; }
      if (this.mode === 'climb') this.updateClimb(dt); else this.updateBelay(dt);
      return;
    }
    if (this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'THE ASCENT - CLOSED (09:00-23:00)';
      this.hint.style.opacity = dc < 60 ? '1' : '0';
      return;
    }
    this.hint.style.opacity = '0';
    if (this.dist(this.belayPos.x, this.belayPos.z - 1.3) < 3.2) {
      (this.game as any).interact?.offer({ id: 'climb-belay-desk', x: this.belayPos.x, y: 1, z: this.belayPos.z - 1.3, r: 3.2, priority: 5, label: `Belay climb - ${PAY.petty} dollars, 6 holds pay ${PAY.job} dollars`, act: () => this.startClimb() });
    }
    if (this.dist(this.chalkPos.x + 1.6, this.chalkPos.z) < 3.2) {
      if (this.game.time >= this.chalkUntil) (this.game as any).interact?.offer({ id: 'climb-chalk', x: this.chalkPos.x + 1.6, y: 1, z: this.chalkPos.z, r: 3.2, priority: 4, label: `Chalk bag - ${CHALK_PRICE} dollars, +10 HP`, act: () => this.buyChalk() });
    }
    if (this.dist(this.shoePos.x - 1.4, this.shoePos.z) < 3.2) {
      (this.game as any).interact?.offer({ id: 'climb-belay-shift', x: this.shoePos.x - 1.4, y: 1, z: this.shoePos.z, r: 3.2, priority: 4, label: 'Belay shift - hold 6 climbers for 120-250 dollars', act: () => this.startBelayShift() });
    }
  }

  private startClimb() {
    if (this.mode !== 'none' || !this.open()) return;
    if (!charge(this.game, CLIMB_PRICE, 'climbing gym belay climb')) { this.game.bus.emit('toast', { big: 'BELAY DESK', small: `A climb is ${CLIMB_PRICE} dollars` }); return; }
    const p = this.game.player.position;
    this.mode = 'climb'; this.left = CLIMB_TIME; this.height = 0; this.holds = 0; this.lateral = 0;
    this.watching = false; this.watchT = 1.5; this.falls = 0; this.bellRung = false;
    this.anchorX = p.x; this.anchorZ = p.z; this.moveWin = 0; this.inZone = false;
    this.startX = p.x; this.startZ = p.z;
    this.pTitle.textContent = 'BELAY CLIMB - 6 HOLDS'; this.pMark.style.display = 'none';
    this.panel.style.display = 'block';
  }

  private buyChalk() {
    if (this.game.time < this.chalkUntil) return;
    if (!charge(this.game, CHALK_PRICE, 'chalk bag')) { this.game.bus.emit('toast', { big: 'CHALK STATION', small: `A chalk bag is ${CHALK_PRICE} dollars` }); return; }
    this.chalkUntil = this.game.time + CHALK_CD;
    const max = (this.game.player as any).maxHealth ?? 100;
    this.game.player.health = Math.min(max, this.game.player.health + 10);
    this.game.bus.emit('toast', { big: 'CHALKED UP', small: 'Hands dry, +10 HP' });
  }

  private startBelayShift() {
    if (this.mode !== 'none') return;
    const p = this.game.player.position;
    this.mode = 'belay'; this.left = BELAY_TIME; this.belayIdx = 0; this.holdProg = 0;
    this.startX = p.x; this.startZ = p.z;
    this.pTitle.textContent = 'BELAY SHIFT - HOLD 6 CLIMBERS'; this.pMark.style.display = 'none';
    this.panel.style.display = 'block';
  }
}
