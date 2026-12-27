/**
 * S251 - The Tidewater Stadium. Outdoor 60 x 40 m pitch at (674, -506) on an
 * open flat field north-east of the city, 2-tier stands, 4 floodlight pylons, tunnel,
 * dugouts, live scoreboard and 4 concession kiosks.
 * 900 fans in groups (StadiumSeats.ts) + 22 instanced players run a
 * rolling pass-shoot loop in match hours (14:00-16:00, 19:00-23:00);
 * a goal fires a confetti Points burst and a crowd surge.
 * E at a kiosk: 12 dollars ticket, front-row seat for 180 s; cheer with W
 * before a home goal for a 50 dollar fan bonus. E at the corner flag:
 * 5-minute kickabout, hold E 1 s within 12 m of the east goal, 3 goals
 * pays 150-300 dollars. E at a concession: 8 dollars burger, +20 HP.
 * One merged kit + crowd + players + ball InstancedMeshes + one Points pool.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { PLAYERS, REF, StadiumMatch } from './StadiumMatch';
import { stadiumSeats } from './StadiumSeats';
import { ROOF_POSTS, standParts } from './StadiumStands';
import { IS_MOBILE } from '../core/Tier';

const CX = 674, CZ = -506;
const PX0 = 644, PX1 = 704, PZ0 = -526, PZ1 = -486; // pitch bounds
const GOAL = { x: PX1, z: -506 };
const KIOSKS: [number, number][] = [[648, -473], [700, -473], [648, -539], [700, -539]];
const SEAT = { x: 674, z: -478 };
const CORNER = { x: PX0 + 1, z: PZ0 + 1 };
const CONC = { x: 674, z: -541 };
const CROWD_N = IS_MOBILE ? 300 : 900;
const SEATS = stadiumSeats((PX1 - PX0) / 2, (PZ1 - PZ0) / 2, CROWD_N);
const HOME = 0xd8323a, AWAY = 0x2456d6;
const CONFETTI_N = 300;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function personGeo(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  part(p, new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff);
  part(p, new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xe8b88a);
  part(p, new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0xffffff);
  part(p, new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0xffffff);
  part(p, new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55);
  part(p, new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55);
  return mergeGeometries(p, false)!;
}

export class Stadium implements System {
  static anchor = { x: 674, z: -506, r: 140 };
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private group = new THREE.Group();
  private crowd!: THREE.InstancedMesh;
  private players!: THREE.InstancedMesh;
  private ball!: THREE.Mesh;
  private confetti!: THREE.Points;
  private confettiPos = new Float32Array(CONFETTI_N * 3);
  private confettiVel = new Float32Array(CONFETTI_N * 3);
  private confettiLife = 0;
  private scoreTex: THREE.CanvasTexture;
  private scoreCtx: CanvasRenderingContext2D;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = '';
  private near = false; private announced = false;
  private home = 0; private away = 0; private matchT = 0; private ballT = 0;
  private ballX = CX; private ballZ = CZ;
  private seated = false; private seatT = 0; private cheered = false;
  private kick = false; private kickT = 0; private goals = 0; private kickHold = 0;
  private foodCd = 0;
  private px = new Float32Array(22); private pz = new Float32Array(22);
  private match = new StadiumMatch((PX1 - PX0) / 2, (PZ1 - PZ0) / 2, 5, (home) => this.scored(home));
  private squad: Crowd | null = null; // the players as real people
  private surge = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1);
  private tmp = new THREE.Color();
  private flood!: THREE.PointLight;
  private vendors: CharacterModel[] = [];
  // One shared vertex-colour material for the merged kit, crowd, players and ball.
  private vcMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05, side: THREE.DoubleSide });
  private crowdFrozen = false;
  private crowdScanAcc = 0;

  constructor(private game: Game) {
    (game as any).stadium = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23e;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 128;
    this.scoreCtx = cv.getContext('2d')!; this.scoreTex = new THREE.CanvasTexture(cv);
    this.buildKit(); this.buildCrowd(); this.buildPlayers(); this.buildConfetti();
    this.ball = new THREE.Mesh(tint(flat(new THREE.SphereGeometry(0.22, 12, 10)), 0xffffff), this.vcMat);
    this.ball.name = 'stadium-ball'; this.ball.frustumCulled = false; this.group.add(this.ball);
    this.flood = new THREE.PointLight(0xfff3d8, 0, 90, 1.5);
    this.flood.position.set(CX, 16, CZ); this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.drawScore();
    for (let k = 0; k < PLAYERS; k++) { this.tmp.setHex(k === REF ? 0x15151a : k < 11 ? 0xd8323a : 0x2456d6); this.players.setColorAt(k, this.tmp); }
    if (this.players.instanceColor) this.players.instanceColor.needsUpdate = true;
    for (let i = 0; i < CROWD_N; i++) { this.tmp.setHSL((i * 0.6180339887) % 1, 0.65, 0.55); this.crowd.setColorAt(i, this.tmp); }
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    this.refreshCrowd(0, false); this.refreshPlayers(0, false);
  }

  debug() {
    return { active: this.isMatch(), visible: this.group.visible, crowd: this.near ? CROWD_N : 0, crowdFrozen: this.crowdFrozen, crowdVisible: this.crowd?.visible ?? false, playing: this.seated || this.kick, seated: this.seated, kick: this.kick, goals: this.goals, score: `${this.home}-${this.away}`, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  // 1 Hz scan: freeze the crowd past 150 m, restore inside 120 m (hysteresis).
  // Never freeze within 60 m of the camera or the player ride; visibility written only on a change.
  private scanCrowd() {
    const cam = this.game.gfx.camera.position;
    const camD = Math.hypot(cam.x - CX, cam.z - CZ);
    const pp = this.game.player.position;
    let near60 = camD < 60 || Math.hypot(pp.x - CX, pp.z - CZ) < 60;
    const ride: any = this.game.player.vehicle ?? (this.game as any).flying;
    const rp = ride?.position;
    if (rp && Math.hypot(rp.x - CX, rp.z - CZ) < 60) near60 = true; // protected by the ride
    const wantFrozen = !near60 && (this.crowdFrozen ? camD > 120 : camD > 150);
    if (wantFrozen === this.crowdFrozen) return;
    this.crowdFrozen = wantFrozen;
    if (this.crowd.visible === wantFrozen) this.crowd.visible = !wantFrozen;
  }
  private isMatch() { const h = this.game.gfx.timeOfDay; return (h >= 14 && h < 16) || (h >= 19 && h < 23); }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 23; }
  private nearDist() { return Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ); }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: what, small: `Costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what }); return true;
  }
  private setHint(t: string) { if (t === this.lastHint) return; this.lastHint = t; this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0'; }
  private setHud(t: string) { if (t === this.lastHud) return; this.lastHud = t; this.hud.textContent = t; this.hud.style.opacity = t ? '1' : '0'; }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    part(p, new THREE.BoxGeometry(PX1 - PX0 + 4, 0.2, PZ1 - PZ0 + 4), CX, -0.1, CZ, 0, 0, 0, 0x4a8a3a);
    for (let s = 0; s < 10; s++) part(p, new THREE.BoxGeometry((PX1 - PX0) / 10, 0.06, PZ1 - PZ0), PX0 + 3 + s * 6, 0.03, CZ, 0, 0, 0, s % 2 ? 0x54963f : 0x448a37);
    // lines: boundary, halfway, centre circle (thin boxes), penalty boxes
    const line = (x: number, z: number, w: number, d: number) => part(p, new THREE.BoxGeometry(w, 0.05, d), x, 0.08, z, 0, 0, 0, 0xf2f2f2);
    line(CX, PZ0, PX1 - PX0, 0.3); line(CX, PZ1, PX1 - PX0, 0.3); line(PX0, CZ, 0.3, PZ1 - PZ0); line(PX1, CZ, 0.3, PZ1 - PZ0);
    line(CX, CZ, 0.3, PZ1 - PZ0); line(PX0 + 10, CZ, 0.3, 20); line(PX1 - 10, CZ, 0.3, 20);
    line(PX0, PZ0 - 8, 1.6, 1.6); line(PX1, PZ0 - 8, 1.6, 1.6); line(PX0, PZ1 + 8, 1.6, 1.6); line(PX1, PZ1 + 8, 1.6, 1.6);
    part(p, new THREE.RingGeometry(5.85, 6.15, 40), CX, 0.11, CZ, -Math.PI / 2, 0, 0, 0xf2f2f2); // centre circle
    // goals (west / east)
    for (const gx of [PX0, PX1]) {
      part(p, new THREE.BoxGeometry(0.25, 2.6, 0.25), gx, 1.3, CZ - 5, 0, 0, 0, 0xf2f2f2);
      part(p, new THREE.BoxGeometry(0.25, 2.6, 0.25), gx, 1.3, CZ + 5, 0, 0, 0, 0xf2f2f2);
      part(p, new THREE.BoxGeometry(0.25, 0.25, 10.25), gx, 2.6, CZ, 0, 0, 0, 0xf2f2f2);
      // see-through net behind the line: thin strands, 1.7 m deep at the foot, 0.8 m at the bar
      const out = gx === PX0 ? -1 : 1, H = 2.55, FOOT = 1.7, TOP = 0.8, NET = 0xdfe5ea;
      const lean = Math.atan2(FOOT - TOP, H), slope = Math.hypot(FOOT - TOP, H);
      for (let k = 0; k <= 20; k++) { // back panel uprights and roof strands
        const z = CZ - 5 + k * 0.5;
        part(p, new THREE.BoxGeometry(0.03, slope, 0.03), gx + out * (FOOT + TOP) / 2, H / 2, z, 0, 0, out * lean, NET);
        part(p, new THREE.BoxGeometry(TOP, 0.03, 0.03), gx + out * TOP / 2, H, z, 0, 0, 0, NET);
      }
      for (let k = 0; k <= 5; k++) { // level strands: back panel and both sides
        const y = 0.05 + k * 0.5, d = FOOT - (FOOT - TOP) * (y / H);
        part(p, new THREE.BoxGeometry(0.03, 0.03, 10), gx + out * d, y, CZ, 0, 0, 0, NET);
        for (const dz of [-5, 5]) part(p, new THREE.BoxGeometry(d, 0.03, 0.03), gx + out * d / 2, y, CZ + dz, 0, 0, 0, NET);
      }
      for (const d of [0.4, 0.8, 1.2]) for (const dz of [-5, 5]) { // side uprights
        const h = d <= TOP ? H : H * (FOOT - d) / (FOOT - TOP);
        part(p, new THREE.BoxGeometry(0.03, h, 0.03), gx + out * d, h / 2, CZ + dz, 0, 0, 0, NET);
      }
      // penalty box side lines
      for (const dz of [-10, 10]) line(gx - out * 5, CZ + dz, 10, 0.3);
    }
    for (const g of standParts()) p.push(g.translate(CX, 0, CZ)); // concrete steps, seats, stairways, boards, roof (StadiumStands.ts)
    // floodlight pylons at corners
    for (const [fx, fz] of [[PX0 - 6, PZ0 - 6], [PX1 + 6, PZ0 - 6], [PX0 - 6, PZ1 + 6], [PX1 + 6, PZ1 + 6]]) {
      part(p, new THREE.CylinderGeometry(0.25, 0.35, 16, 8), fx, 8, fz, 0, 0, 0, 0x3a4156);
      part(p, new THREE.BoxGeometry(3.4, 1.6, 0.4), fx, 16.4, fz, 0, Math.atan2(CX - fx, CZ - fz), 0, 0xfff3d8);
    }
    // tunnel + dugouts
    part(p, new THREE.BoxGeometry(6, 3, 4), PX0 - 10, 1.5, CZ, 0, 0, 0, 0x9b30ff);
    for (const [dx, col] of [[CX - 14, 0x2456d6], [CX + 14, 0xd8323a]]) { // open to the pitch, clear of the first row
      part(p, new THREE.BoxGeometry(8, 1.9, 0.1), dx, 0.95, PZ1 + 2.3, 0, 0, 0, 0x2b323c);
      for (const e of [-3.95, 3.95]) part(p, new THREE.BoxGeometry(0.1, 1.9, 1.2), dx + e, 0.95, PZ1 + 1.7, 0, 0, 0, col);
      part(p, new THREE.BoxGeometry(8.2, 0.1, 1.6), dx, 1.98, PZ1 + 1.6, 0.1, 0, 0, col);
      part(p, new THREE.BoxGeometry(7.6, 0.1, 0.45), dx, 0.45, PZ1 + 1.95, 0, 0, 0, 0xe8ecef);
      for (let k = 0; k < 8; k++) part(p, new THREE.BoxGeometry(0.6, 0.5, 0.08), dx - 3.15 + k * 0.9, 0.78, PZ1 + 2.2, 0, 0, 0, col);
      for (const e of [-3, 0, 3]) part(p, new THREE.BoxGeometry(0.08, 0.42, 0.4), dx + e, 0.21, PZ1 + 1.95, 0, 0, 0, 0x6a7280);
    }
    // kiosks + corner flags (S1396 dressing: two-tone trim, counter shelf with burgers + ticket stubs, warm lamps)
    for (const [x, z] of KIOSKS) {
      part(p, new THREE.BoxGeometry(3, 2.6, 2), x, 1.3, z, 0, 0, 0, 0xc2262c);
      part(p, new THREE.BoxGeometry(3.4, 0.2, 2.4), x, 2.7, z, 0, 0, 0, 0xffd23e);
      // Kiosk sign folded into the merged kit (vertex colours, no texture/material of its own).
      part(p, new THREE.BoxGeometry(1.5, 0.95, 0.05), x, 1.8, z - 1.08, 0, 0, 0, 0x7a1418);
      part(p, new THREE.BoxGeometry(1.5, 0.09, 0.06), x, 2.27, z - 1.09, 0, 0, 0, 0xffd23e);
      part(p, new THREE.BoxGeometry(1.5, 0.09, 0.06), x, 1.33, z - 1.09, 0, 0, 0, 0xffd23e);
      part(p, new THREE.BoxGeometry(1.05, 0.13, 0.06), x, 1.98, z - 1.09, 0, 0, 0, 0xffd23e);
      part(p, new THREE.BoxGeometry(1.05, 0.11, 0.06), x, 1.62, z - 1.09, 0, 0, 0, 0xf4f0e0);
      part(p, new THREE.BoxGeometry(2.7, 0.08, 0.55), x, 1.12, z - 1.15, 0, 0, 0, 0xffd23e);
      part(p, new THREE.BoxGeometry(0.3, 0.14, 0.3), x - 0.8, 1.23, z - 1.15, 0, 0, 0, 0xd8a24a);
      part(p, new THREE.BoxGeometry(0.3, 0.14, 0.3), x - 0.45, 1.23, z - 1.15, 0, 0, 0, 0xd8a24a);
      part(p, new THREE.BoxGeometry(0.34, 0.1, 0.26), x + 0.5, 1.21, z - 1.15, 0, 0, 0, 0xf4f0e0);
      part(p, new THREE.BoxGeometry(0.34, 0.1, 0.26), x + 0.9, 1.21, z - 1.15, 0, 0, 0, 0xffd23e);
      for (const lx of [-1.5, 1.5]) part(p, new THREE.BoxGeometry(0.14, 0.14, 0.14), x + lx, 2.85, z - 1.05, 0, 0, 0, 0xffe9a0);
    }
    part(p, new THREE.CylinderGeometry(0.06, 0.06, 1.8, 6), CORNER.x, 0.9, CORNER.z, 0, 0, 0, 0xf2f2f2);
    part(p, new THREE.BoxGeometry(0.7, 0.45, 0.05), CORNER.x, 1.65, CORNER.z, 0, 0, 0, 0xffd23e);
    part(p, new THREE.BoxGeometry(4, 2.4, 2), CONC.x, 1.2, CONC.z, 0, 0, 0, 0x2fa84f);
    part(p, new THREE.BoxGeometry(4.4, 0.15, 2.4), CONC.x, 2.5, CONC.z, 0, 0, 0, 0xffd23e);
    // scoreboard frame: merged into the kit, the screen itself keeps its own texture material
    const SBZ = PZ0 - 14;
    part(p, new THREE.BoxGeometry(12.8, 0.5, 0.35), CX, 8.75, SBZ, 0, 0, 0, 0x2b323c);
    part(p, new THREE.BoxGeometry(12.8, 0.5, 0.35), CX, 5.25, SBZ, 0, 0, 0, 0x2b323c);
    part(p, new THREE.BoxGeometry(0.5, 4.0, 0.35), CX - 6.15, 7, SBZ, 0, 0, 0, 0x2b323c);
    part(p, new THREE.BoxGeometry(0.5, 4.0, 0.35), CX + 6.15, 7, SBZ, 0, 0, 0, 0x2b323c);
    part(p, new THREE.BoxGeometry(12.8, 0.12, 0.06), CX, 8.48, SBZ - 0.2, 0, 0, 0, 0xffd23e);
    part(p, new THREE.BoxGeometry(12.8, 0.12, 0.06), CX, 5.52, SBZ - 0.2, 0, 0, 0, 0xffd23e);
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, this.vcMat);
    kit.name = 'stadium-kit'; kit.frustumCulled = false; this.group.add(kit);
    KIOSKS.forEach(([x, z], i) => this.addVendor(x, 0, z - 1.5, 0, i % 2 ? 0x2456d6 : 0xd8323a, i % 2 === 1));
    const sb = new THREE.Mesh(new THREE.PlaneGeometry(12, 3), mats.basic({ map: this.scoreTex, toneMapped: false }));
    sb.position.set(CX, 7, PZ0 - 14); sb.rotation.y = Math.PI; sb.frustumCulled = false; this.group.add(sb);
    for (const [fx, fz] of [[PX0 - 6, PZ0 - 6], [PX1 + 6, PZ0 - 6], [PX0 - 6, PZ1 + 6], [PX1 + 6, PZ1 + 6]])
      this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.4, 8, 0.4).setTranslation(fx, 8, fz));
    for (const [x, z] of ROOF_POSTS) this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(0.25, 9, 0.25).setTranslation(CX + x, 9, CZ + z));
    for (const [x, z] of KIOSKS) this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(1.6, 1.3, 1.1).setTranslation(x, 1.3, z));
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(2.2, 1.2, 1.2).setTranslation(CONC.x, 1.2, CONC.z));
  }

  private addVendor(x: number, y: number, z: number, yaw: number, top: number, female: boolean) {
    let seed = 3100 + Math.round(x * 7 + z);
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    const look = randomLook('casual', female, () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; });
    look.top = top; look.jacket = null;
    m.applyLook(look);
    m.object.position.set(x, y, z); m.object.rotation.y = yaw;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.vendors.push(m);
  }
  private drawScore() {
    const c = this.scoreCtx; c.fillStyle = '#0c0f18'; c.fillRect(0, 0, 512, 128);
    c.fillStyle = '#ffd23e'; c.font = 'bold 42px Rajdhani, sans-serif'; c.textAlign = 'center';
    c.fillText('TIDEWATER  FC', 256, 50);
    c.fillStyle = '#fff'; c.font = 'bold 52px Rajdhani, sans-serif';
    c.fillText(`${this.home}  -  ${this.away}`, 256, 108);
    this.scoreTex.needsUpdate = true;
  }

  private buildCrowd() {
    this.crowd = new THREE.InstancedMesh(personGeo(), this.vcMat, CROWD_N);
    this.crowd.name = 'stadium-crowd'; this.crowd.frustumCulled = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.crowd);
    // fans: red in the west half, blue in the east half, most with a scarf
    this.folk = dressPeople(this.crowd, 'casual', { owner: this.group, act: (i) => SEATS[i].act, look: (i) => {
      const c = SEATS[i].home ? HOME : AWAY, k = (i * 7) % 10, scarf = k < 6 ? c : undefined, plain = { jacket: null, coat: false, hood: false, tie: null, scarf };
      return k < 4 ? { ...plain, top: c } : k < 6 ? { ...plain, top: 0xf2f2f2 } : k < 7 ? { ...plain, top: c, dress: false } : {};
    } });
  }
  private buildPlayers() {
    this.players = new THREE.InstancedMesh(personGeo(), this.vcMat, PLAYERS);
    this.players.name = 'stadium-players'; this.players.frustumCulled = false;
    this.players.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.players);
    // home red and white, away blue, keepers in their own colours, the referee in black
    this.squad = dressPeople(this.players, 'casual', { alert: true, owner: this.group, women: 0, look: (i) => {
      const [top, bottom, socks] = i === REF ? [0x15151a, 0x15151a, 0x15151a] : i === 0 ? [0xf2c81e, 0x15151a, 0xf2c81e] : i === 11 ? [0x35b85a, 0x15151a, 0x35b85a] : i < 11 ? [0xd8323a, 0xf2f2f2, 0xd8323a] : [0x2456d6, 0x1a2f7a, 0xf2f2f2];
      return { top, bottom, socks, legs: 'shorts', sleeves: i % 11 || i === REF ? 'short' : 'long', shoes: 0x15151a, dress: false, skirt: undefined, jacket: null, coat: false, hat: null, shades: false, face: null, tie: null, hood: false, bag: null, street: false };
    } });
  }
  private buildConfetti() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.confettiPos, 3));
    const col = new Float32Array(CONFETTI_N * 3);
    for (let i = 0; i < CONFETTI_N; i++) { this.tmp.setHSL((i * 0.37) % 1, 0.85, 0.6); col[i * 3] = this.tmp.r; col[i * 3 + 1] = this.tmp.g; col[i * 3 + 2] = this.tmp.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.confetti = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.28, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.confetti.name = 'stadium-confetti'; this.confetti.frustumCulled = false; this.confetti.visible = false;
    this.group.add(this.confetti);
  }

  private seatedDown = false; private mood = ''; private joy = 0; private joyHome = true;
  /** real people move by themselves: their places are written once. The boxes (kit off or still loading) hop as before */
  private refreshCrowd(t: number, match: boolean, dt = 0) {
    const cam = this.game.gfx.camera.position, dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 200 * 200) { if (this.crowd.visible) this.crowd.visible = false; return; }
    if (!this.crowd.visible && !this.crowdFrozen) this.crowd.visible = true;
    const real = !!this.folk?.ready; this.joy = Math.max(0, this.joy - dt);
    const mood = !match ? 'calm' : this.joy > 0 ? (this.joyHome ? 'home' : 'away') : 'match';
    if (real && mood !== this.mood) { this.mood = mood; for (let i = 0; i < CROWD_N; i++) { const s = SEATS[i], glad = mood === (s.home ? 'home' : 'away'); this.folk!.act(i, glad ? 'cheer' : s.act === 'sit' ? 'sit' : mood === 'match' ? s.act : s.act === 'clap' && mood === 'calm' ? 'talk' : 'stand'); } }
    if (real && this.seatedDown) return; this.seatedDown = real;
    const amp = real ? 0 : match ? 0.35 + this.surge * 1.2 : 0.04;
    for (let i = 0; i < CROWD_N; i++) {
      const s = SEATS[i], bob = Math.abs(Math.sin(t * (match ? 4.2 : 0.8) + i * 0.37 + (i % 4) * 0.9)) * amp;
      this.euler.set(0, s.yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(CX + s.x, s.y + bob, CZ + s.z), this.quat, this.scl);
      this.crowd.setMatrixAt(i, this.mat);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
  }

  /** StadiumMatch plays, the figures only follow it */
  private refreshPlayers(dt: number, match: boolean) {
    const cam = this.game.gfx.camera.position, dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > 200 * 200) { if (this.players.visible) this.players.visible = false; return; }
    if (!this.players.visible) this.players.visible = true;
    const m = this.match; m.step(dt, !match);
    this.ballX = CX + m.ballX; this.ballZ = CZ + m.ballZ;
    for (let k = 0; k < PLAYERS; k++) {
      this.euler.set(0, m.yaw[k], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(CX + m.x[k], 0.06, CZ + m.z[k]), this.quat, this.scl);
      this.players.setMatrixAt(k, this.mat);
    }
    this.players.instanceMatrix.needsUpdate = true;
    this.ball.position.set(this.ballX, 0.06 + m.ballY, this.ballZ);
  }
  private scored(home: boolean) {
    this.joy = 7; this.joyHome = home; // their fans are on their feet
    if (home) { this.home++; this.surge = 1; this.drawScore(); this.burst(); this.game.bus.emit('toast', { big: 'GOAL - TIDEWATER!', small: this.cheered ? 'You cheered it in - fan bonus paid' : 'Press W to cheer home goals for 50 dollars' }); if (this.seated && this.cheered) { this.game.bus.emit('cash', { amount: 50, reason: 'fan bonus' }); this.cheered = false; } }
    else { this.away++; this.surge = 1; this.drawScore(); this.burst(); this.game.bus.emit('toast', { big: 'GOAL - AWAY', small: `Score ${this.home} - ${this.away}` }); }
  }

  private burst() {
    for (let i = 0; i < CONFETTI_N; i++) {
      this.confettiPos[i * 3] = this.ballX; this.confettiPos[i * 3 + 1] = 4; this.confettiPos[i * 3 + 2] = this.ballZ;
      const a = (i * 2.399963) % (Math.PI * 2), sp = 4 + (i % 5);
      this.confettiVel[i * 3] = Math.cos(a) * sp; this.confettiVel[i * 3 + 1] = 5 + (i % 7); this.confettiVel[i * 3 + 2] = Math.sin(a) * sp;
    }
    this.confettiLife = 1.6; if (!this.confetti.visible) this.confetti.visible = true;
  }
  private tickConfetti(dt: number) {
    if (this.confettiLife <= 0) return;
    this.confettiLife -= dt;
    for (let i = 0; i < CONFETTI_N; i++) {
      this.confettiVel[i * 3 + 1] -= 6 * dt;
      this.confettiPos[i * 3] += this.confettiVel[i * 3] * dt;
      this.confettiPos[i * 3 + 1] += this.confettiVel[i * 3 + 1] * dt;
      this.confettiPos[i * 3 + 2] += this.confettiVel[i * 3 + 2] * dt;
      if (this.confettiPos[i * 3 + 1] < 0.1) this.confettiPos[i * 3 + 1] = 0.1;
    }
    (this.confetti.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    if (this.confettiLife <= 0 && this.confetti.visible) this.confetti.visible = false;
  }

  private startSeat() {
    if (!this.charge(12, 'STADIUM TICKET')) return;
    this.seated = true; this.seatT = 0; this.cheered = false;
    const p = this.game.player; p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(SEAT.x, 0.6, SEAT.z)); p.facing = Math.PI;
    this.game.bus.emit('toast', { big: 'TIDEWATER STADIUM', small: 'Front row - 180 s. Press W to cheer home goals' });
  }
  private endSeat(paid: boolean) {
    this.seated = false; this.setHud('');
    const p = this.game.player; p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(KIOSKS[0][0], 0.2, KIOSKS[0][1] - 3));
    if (paid) this.game.bus.emit('toast', { big: 'FULL TIME', small: `Final ${this.home} - ${this.away}` });
  }
  private startKick() {
    if (!this.charge(0, 'KICKABOUT')) return;
    this.kick = true; this.kickT = 0; this.goals = 0; this.kickHold = 0;
    this.game.bus.emit('toast', { big: 'KICKABOUT', small: 'Hold E for 1 s within 12 m of the east goal - 3 goals wins' });
  }
  private endKick(pay: number, reason: string) {
    this.kick = false; this.kickHold = 0; this.setHud('');
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'kickabout' });
    this.game.bus.emit('toast', { big: 'KICKABOUT', small: reason });
  }
  private buyBurger() {
    if (this.foodCd > 0) return;
    if (!this.charge(8, 'STADIUM BURGER')) return;
    this.foodCd = 30;
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.game.bus.emit('toast', { big: 'BURGER', small: '+20 HP - the Tidewater classic' });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    this.foodCd = Math.max(0, this.foodCd - dt);
    this.surge = Math.max(0, this.surge - dt * 0.5);
    this.crowdScanAcc += dt;
    if (this.crowdScanAcc >= 1) { this.crowdScanAcc = 0; this.scanCrowd(); }
    const near = this.nearDist() <= 600;
    if (this.near !== near) { this.near = near; this.group.visible = near; if (!near && this.seated) this.endSeat(false); if (!near && this.kick) this.endKick(0, 'Walked away - kickabout ended'); if (!near) this.setHint(''); }
    if (!near) return;
    for (const v of this.vendors) v.update(dt);
    const match = this.isMatch();
    if (this.seated && !this.isOpen()) this.endSeat(false);
    if (this.kick && !this.isOpen()) this.endKick(0, 'Stadium closed');
    if (match && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'TIDEWATER STADIUM', small: 'Match day - tickets 12 dollars at the kiosks' }); }
    if (!match && this.announced) this.announced = false;
    g.frameBlips.push({ x: KIOSKS[0][0], z: KIOSKS[0][1], color: match ? '#ffd23e' : '#8a8f99', size: 1.6 });
    this.flood.intensity = this.game.gfx.night > 0.3 ? 260 + Math.sin(g.time * 3) * 20 : 0;
    if (!this.crowdFrozen) this.refreshCrowd(g.time, match, dt);
    this.refreshPlayers(dt, match);
    this.tickConfetti(dt);
    if (this.seated) {
      this.seatT += dt;
      if (g.input.pressed('KeyW')) { this.cheered = true; this.surge = 1; }
      const p = g.player;
      p.teleport(new THREE.Vector3(SEAT.x + Math.sin(g.time * 0.4) * 0.15, 0.6, SEAT.z)); p.facing = Math.PI;
      const hudT = Math.ceil(Math.max(0, 180 - this.seatT));
      this.setHud(`TIDEWATER STADIUM  ·  ${this.home} - ${this.away}  ·  ${hudT}s left\nW to cheer  ·  E to leave`);
      if (g.input.pressed('KeyE') || this.seatT >= 180) this.endSeat(this.seatT >= 180);
      return;
    }
    if (this.kick) {
      this.kickT += dt;
      const d = Math.hypot(g.player.position.x - GOAL.x, g.player.position.z - GOAL.z);
      if (d < 12 && g.input.down('KeyE')) {
        this.kickHold += dt;
        if (this.kickHold >= 1) {
          this.kickHold = 0; this.goals++; this.burst();
          g.bus.emit('toast', { big: `GOAL! ${this.goals}/3`, small: this.goals >= 3 ? 'Hat-trick - paid out' : 'One more for the hat-trick' });
          if (this.goals >= 3) { const pay = 150 + Math.round(150 * Math.max(0, 1 - this.kickT / 300)); this.endKick(pay, `Hat-trick in ${Math.ceil(this.kickT)} s - +${pay} dollars`); return; }
        }
      } else if (this.kickHold > 0.25) { this.kickHold = 0; g.bus.emit('toast', { big: 'MISS', small: 'Hold E a full second inside 12 m' }); }
      else this.kickHold = 0;
      this.setHud(`KICKABOUT  ·  ${this.goals}/3 goals  ·  ${Math.ceil(300 - this.kickT)}s left\nHold E 1 s near the east goal`);
      if (this.kickT >= 300) this.endKick(0, 'Out of time - no hat-trick');
      return;
    }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const p = g.player.position;
    const cands: { d: number; text: string; act: () => void }[] = [];
    const trySpot = (x: number, z: number, text: string, act: () => void) => cands.push({ d: Math.hypot(p.x - x, p.z - z), text, act });
    if (this.isOpen()) for (const [x, z] of KIOSKS) trySpot(x, z, 'E - Match ticket · 12 dollars, front-row seat', () => this.startSeat());
    if (this.isOpen()) trySpot(CORNER.x, CORNER.z, 'E - Kickabout · free, 3 goals wins', () => this.startKick());
    trySpot(CONC.x, CONC.z, this.foodCd > 0 ? `Concession · burger ready in ${Math.ceil(this.foodCd)}s` : 'E - Burger · 8 dollars, +20 HP', () => this.buyBurger());
    cands.sort((a, b) => a.d - b.d);
    const best = cands[0];
    this.setHint(best && best.d < 3.5 ? best.text : '');
    if (best && best.d < 3.5 && g.input.pressed('KeyE') && best.text.startsWith('E -')) best.act();
  }
}
