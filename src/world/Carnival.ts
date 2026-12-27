/**
 * S90 — The Pier Carnival. A pontoon midway over the bay at x 232..308,
 * z 590..690 (deck top y=2): a 40 m ferris wheel at (300, 660) with 8
 * instanced gondolas, a bumper-car pad, a ring-toss booth, a fortune-teller
 * tent, 8 stalls in two rows along the walkway (CarnivalDeck.ts) and
 * 110 people (dressPeople) under string lights.
 * E at the ticket booth: 10 dollars, 90 s gondola ride rising to 40 m.
 * E at the bumper pad: mount a low bumper car and bump 3 AI cars in 2 min
 * for 100-250 dollars (no bumper spec exists in VEHICLE_SPECS, so the cars
 * use a dedicated low-speed controller like SkatePark / KartCircuit).
 * E at ring toss: 5 dollars, 3 timing throws, win 25. Open 17:00-02:00
 * on every 3rd in-game day. One merged kit + instanced wheel / crowd.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { IS_MOBILE } from '../core/Tier';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { buildCarnivalDeck, DECK, MIDWAY, STALLS } from './CarnivalDeck';

const WHEEL = { x: 300, z: 660, hub: 24, r: 20 };
const BOOTH = { x: 292, z: 648 };
const BUMP_ENTRY = { x: 250, z: 644 };
const PAD = { x0: 240, x1: 263, z0: 622, z1: 642, cx: 251.5, cz: 632 }; // west of it (235.5, 640) stays free: the ferry puts people ashore there
const TOSS = { x: 284, z: 602 };
const TENT = { x: 284, z: 674 }; // between the wheel and the east stall; at (238, 602) it stood in the first west stall
const COLS = [0xd8323a, 0x2456d6, 0xf2c230, 0x2fa84f, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5];
const CROWD = IS_MOBILE ? 60 : 110;
const FORTUNES = [
  'A gold ring finds you before the tide turns.',
  'Your next bump will be the one they remember.',
  'The wheel loves you: ride it and the city bows.',
  'A stranger in red owes you ten dollars. Collect.',
  'Lucky number: three bumps, one big prize.',
  'Tonight the harbour keeps a secret with your name on it.',
];
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}
function personGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff);
  part(parts, new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xe8b88a);
  part(parts, new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0xffffff);
  part(parts, new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0xffffff);
  part(parts, new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55);
  part(parts, new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55);
  return mergeGeometries(parts, false)!;
}

export class Carnival implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private wheelGroup = new THREE.Group();
  private gondolas!: THREE.InstancedMesh;
  private wheelBulbs!: THREE.InstancedMesh;
  private crowd!: THREE.InstancedMesh;
  private bumpers!: THREE.InstancedMesh;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private dayCount = 0; private lastTod = 0;
  private wheelAngle = 0;
  private riding = false; private rideT = 0; private rideGon = 0;
  private bumping = false; private bumpT = 0; private bumps = 0;
  private bx = PAD.cx; private bz = PAD.cz; private byaw = 0; private bspeed = 0;
  private aiX = new Float32Array(3); private aiZ = new Float32Array(3);
  private aiYaw = new Float32Array(3); private aiSpd = new Float32Array(3);
  private aiTx = new Float32Array(3); private aiTz = new Float32Array(3); private aiWait = new Float32Array(3);
  private aiCool = new Float32Array(3);
  private tossActive = false; private tossLeft = 0;
  private cx = new Float32Array(CROWD); private cz = new Float32Array(CROWD);
  private cDir = new Float32Array(CROWD); private cSpd = new Float32Array(CROWD);
  private cPause = new Float32Array(CROWD); private cPhase = new Float32Array(CROWD);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).carnival = this;
    this.lastTod = game.gfx.timeOfDay;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildWheel(); this.buildCrowd(); this.buildBumpers();
    for (let i = 0; i < 3; i++) {
      this.aiX[i] = PAD.x0 + 4 + i * 8; this.aiZ[i] = PAD.cz - 4 + i * 4;
      this.aiYaw[i] = i * 2.1; this.aiSpd[i] = 4 + i; this.aiTx[i] = PAD.cx; this.aiTz[i] = PAD.cz; this.aiWait[i] = i;
    }
    for (let i = 0; i < CROWD; i++) {
      this.cDir[i] = i % 2 ? 1 : -1; this.cSpd[i] = 0.8 + ((i * 29) % 10) / 14;
      this.cPhase[i] = i * 1.37; this.cPause[i] = (i % 7 === 0) ? 3 : 0;
      this.cx[i] = i % 4 === 3 ? 278 + (i % 3) * 0.5 : MIDWAY.x - 1.9 + ((i * 1.7) % 3.8); this.cz[i] = MIDWAY.z0 + 4 + (i * 37.7) % (MIDWAY.z1 - MIDWAY.z0 - 8);
      this.tmp.setHSL((i * 0.6180339887) % 1, 0.65, 0.55);
      this.crowd.setColorAt(i, this.tmp);
    }
    if (this.crowd.instanceColor) this.crowd.instanceColor.needsUpdate = true;
    this.walkCrowd(0);
    this.refreshBumpers();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 90, 1.6);
    this.flood.position.set(DECK.x, DECK.y + 7, DECK.z);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.isOpen(),
      open: this.isOpen(), visible: this.group.visible,
      riders: this.riding ? 1 : 0, bumps: this.bumps,
      riding: this.riding, bumping: this.bumping, toss: this.tossLeft,
      day: this.dayCount, tod: +this.game.gfx.timeOfDay.toFixed(2),
      wheel: +this.wheelAngle.toFixed(2), x: +(this.riding ? this.gonPos(this.rideGon).x : this.game.player.position.x).toFixed(1),
      y: +(this.riding ? this.gonPos(this.rideGon).y : this.game.player.position.y).toFixed(1),
    };
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return this.dayCount % 3 === 0 && (h >= 17 || h < 2);
  }
  private nearDist() { return Math.hypot(this.game.player.position.x - DECK.x, this.game.player.position.z - DECK.z); }
  private gonPos(i: number): THREE.Vector3 {
    const a = this.wheelAngle + (i / 8) * Math.PI * 2;
    return new THREE.Vector3(WHEEL.x + Math.cos(a) * WHEEL.r, WHEEL.hub + Math.sin(a) * WHEEL.r - 1.6, WHEEL.z);
  }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: what, small: `Costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what });
    return true;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const y = DECK.y;
    for (let z = DECK.z - 48; z <= DECK.z + 48; z += 12) for (const s of [-1, 1]) {
      part(parts, new THREE.CylinderGeometry(0.28, 0.32, 6, 8), DECK.x + s * (DECK.hx - 1), y - 3, z, 0, 0, 0, 0x4a3a2c);
    }
    // ticket booth
    part(parts, new THREE.BoxGeometry(2.4, 2.6, 2.4), BOOTH.x, y + 1.3, BOOTH.z, 0, 0, 0, 0xc2262c);
    part(parts, new THREE.BoxGeometry(2.8, 0.15, 2.8), BOOTH.x, y + 2.7, BOOTH.z, 0, 0, 0, 0xffd23e);
    part(parts, new THREE.BoxGeometry(2.6, 0.6, 0.08), BOOTH.x, y + 3.4, BOOTH.z, 0, 0, 0, 0xffe9b0);
    // ring-toss booth
    part(parts, new THREE.BoxGeometry(3.4, 1.1, 1.2), TOSS.x, y + 0.55, TOSS.z, 0, 0, 0, 0x6a4a2a);
    part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.16, 14), TOSS.x - 1.1, y + 1.18, TOSS.z, Math.PI / 2, 0, 0, 0xfff3d8);
    part(parts, new THREE.CylinderGeometry(0.28, 0.28, 0.18, 12), TOSS.x - 1.1, y + 1.19, TOSS.z, Math.PI / 2, 0, 0, 0xc2262c);
    for (let k = 0; k < 4; k++) part(parts, new THREE.TorusGeometry(0.16, 0.035, 6, 12), TOSS.x - 0.3 + k * 0.35, y + 1.12, TOSS.z + 0.3, 0, 0, 0, 0xffd23e);
    part(parts, new THREE.BoxGeometry(4.2, 0.1, 2.4), TOSS.x, y + 2.6, TOSS.z, 0, 0, 0, 0x2ec4ff);
    for (const dx of [-2, 2]) for (const dz of [-1, 1]) part(parts, new THREE.CylinderGeometry(0.05, 0.05, 1.6, 6), TOSS.x + dx, y + 1.8, TOSS.z + dz, 0, 0, 0, 0x3a3a42);
    // fortune-teller tent
    part(parts, new THREE.ConeGeometry(2.6, 2.2, 10), TENT.x, y + 3.6, TENT.z, 0, 0, 0, 0x7d5a6e);
    part(parts, new THREE.CylinderGeometry(2.4, 2.6, 2.6, 10, 1, true), TENT.x, y + 1.3, TENT.z, 0, 0, 0, 0x644a58);
    part(parts, new THREE.BoxGeometry(1.2, 0.6, 0.08), TENT.x, y + 2.4, TENT.z + 2.2, 0, 0, 0, 0xffd23e);
    // bumper pad: dark-grey floor with a kerb round the edge + fence posts
    part(parts, new THREE.BoxGeometry(PAD.x1 - PAD.x0, 0.06, PAD.z1 - PAD.z0), PAD.cx, y + 0.05, PAD.cz, 0, 0, 0, 0x3a3f45);
    for (const z of [PAD.z0, PAD.z1]) part(parts, new THREE.BoxGeometry(PAD.x1 - PAD.x0 + 0.8, 0.35, 0.4), PAD.cx, y + 0.18, z, 0, 0, 0, 0x6a7078);
    for (const x of [PAD.x0, PAD.x1]) part(parts, new THREE.BoxGeometry(0.4, 0.35, PAD.z1 - PAD.z0), x, y + 0.18, PAD.cz, 0, 0, 0, 0x6a7078);
    for (let i = 0; i <= 6; i++) part(parts, new THREE.BoxGeometry(0.12, 1.1, 0.12), PAD.x0 + i * ((PAD.x1 - PAD.x0) / 6), y + 0.55, PAD.z0, 0, 0, 0, 0xd8d8dc);
    for (let i = 0; i <= 4; i++) part(parts, new THREE.BoxGeometry(0.12, 1.1, 0.12), PAD.x0 + i * ((PAD.x1 - PAD.x0) / 4), y + 0.55, PAD.z1, 0, 0, 0, 0xd8d8dc);
    // entry arch
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.4, 5, 0.4), DECK.x + s * 12, y + 2.5, DECK.z - 50, 0, 0, 0, 0xc2262c);
    part(parts, new THREE.BoxGeometry(24.4, 0.6, 0.4), DECK.x, y + 5.1, DECK.z - 50, 0, 0, 0, 0xffd23e);
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.04, side: THREE.DoubleSide }));
    kit.name = 'carnival-kit'; kit.frustumCulled = false;
    this.group.add(kit);
    const solid = (x: number, z: number, hx: number, hz: number) => this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 1.3, hz).setTranslation(x, y + 1.3, z));
    solid(BOOTH.x, BOOTH.z, 1.3, 1.3); solid(TOSS.x, TOSS.z, 1.8, 0.7); solid(TENT.x, TENT.z, 2.2, 2.2);
    buildCarnivalDeck(this.group, this.game.world, WHEEL);
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(DECK.hx, 0.25, DECK.hz).setTranslation(DECK.x, y - 0.25, DECK.z).setFriction(1));
    this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(8, 0.25, 10).setTranslation(WHEEL.x, y - 0.25, WHEEL.z).setFriction(1));
  }

  private buildWheel() {
    const parts: THREE.BufferGeometry[] = [];
    const rim = new THREE.TorusGeometry(WHEEL.r, 0.35, 8, 64); parts.push(rim);
    const inner = new THREE.TorusGeometry(WHEEL.r * 0.55, 0.18, 6, 48); parts.push(inner);
    for (let i = 0; i < 8; i++) {
      const g = new THREE.BoxGeometry(0.18, WHEEL.r, 0.18); g.translate(0, WHEEL.r / 2, 0);
      g.rotateZ((i / 8) * Math.PI * 2); parts.push(g);
    }
    const hub = new THREE.CylinderGeometry(1.1, 1.1, 6, 12); hub.rotateX(Math.PI / 2); parts.push(hub);
    const steel = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ color: 0xf2f0ea, roughness: 0.35, metalness: 0.6 }));
    steel.name = 'carnival-wheel'; steel.frustumCulled = false;
    this.wheelGroup.add(steel);
    const bulbs = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.28), mats.basic({ toneMapped: false }), 120);
    for (let i = 0; i < 120; i++) { // 64 on the rim, 7 on each spoke
      const a = i < 64 ? (i / 64) * Math.PI * 2 : ((i % 8) / 8) * Math.PI * 2, r = i < 64 ? WHEEL.r : 3 + Math.floor((i - 64) / 8) * 2.4;
      this.mat.makeTranslation(Math.cos(a) * r, Math.sin(a) * r, (i % 2 ? 1 : -1) * 0.45);
      bulbs.setMatrixAt(i, this.mat);
      this.tmp.setHSL((i * 0.618) % 1, 0.9, 0.62); bulbs.setColorAt(i, this.tmp);
    }
    if (bulbs.instanceColor) bulbs.instanceColor.needsUpdate = true;
    bulbs.frustumCulled = false; bulbs.name = 'carnival-wheel-bulbs';
    this.wheelGroup.add(bulbs);
    this.wheelGroup.position.set(WHEEL.x, WHEEL.hub, WHEEL.z);
    this.wheelGroup.name = 'carnival-wheel-group';
    this.group.add(this.wheelGroup);
    // A-frame supports (in the wheel plane, both sides of the axle)
    const sup: THREE.BufferGeometry[] = [];
    for (const zs of [-3.2, 3.2]) for (const s of [-1, 1]) {
      const footX = s * 11, H = WHEEL.hub - DECK.y, len = Math.hypot(footX, H);
      const g = new THREE.BoxGeometry(0.8, len, 0.8); g.rotateZ(Math.atan2(footX, H)); g.translate(footX / 2, H / 2, zs);
      sup.push(tint(flat(g), 0x3a5a8a));
    }
    const supMesh = new THREE.Mesh(mergeGeometries(sup, false)!, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.5 }));
    supMesh.position.set(WHEEL.x, DECK.y, WHEEL.z); supMesh.frustumCulled = false; supMesh.name = 'carnival-wheel-supports';
    this.group.add(supMesh);
    // gondolas
    const gp: THREE.BufferGeometry[] = [];
    part(gp, new THREE.CylinderGeometry(0.07, 0.07, 1.0, 6), 0, -0.5, 0, 0, 0, 0, 0x888888);
    part(gp, new THREE.BoxGeometry(2.2, 1.8, 1.8), 0, -1.9, 0, 0, 0, 0, 0xffffff);
    part(gp, new THREE.BoxGeometry(2.4, 0.18, 2.0), 0, -1.02, 0, 0, 0, 0, 0xffffff);
    part(gp, new THREE.BoxGeometry(2.0, 0.5, 1.6), 0, -1.45, 0, 0, 0, 0, 0x22304a);
    this.gondolas = new THREE.InstancedMesh(mergeGeometries(gp, false)!, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }), 8);
    this.gondolas.name = 'carnival-gondolas'; this.gondolas.frustumCulled = false;
    this.gondolas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) { this.tmp.setHex(COLS[i % COLS.length]); this.gondolas.setColorAt(i, this.tmp); }
    if (this.gondolas.instanceColor) this.gondolas.instanceColor.needsUpdate = true;
    this.group.add(this.gondolas);
    this.refreshGondolas(0);
  }

  private refreshGondolas(t: number) {
    for (let i = 0; i < 8; i++) {
      const p = this.gonPos(i);
      this.euler.set(0, 0, Math.sin(t * 1.4 + i * 1.7) * 0.05, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(p.x, p.y, p.z), this.quat, this.scl.set(1, 1, 1));
      this.gondolas.setMatrixAt(i, this.mat);
    }
    this.gondolas.instanceMatrix.needsUpdate = true;
  }

  private buildCrowd() {
    this.crowd = new THREE.InstancedMesh(personGeo(), mats.std({ vertexColors: true, roughness: 0.8 }), CROWD);
    this.crowd.name = 'carnival-crowd'; this.crowd.frustumCulled = false;
    this.crowd.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.crowd);
    this.folk = dressPeople(this.crowd, 'casual', { owner: this.crowd, act: (i) => (i < 24 ? (i % 4 ? 'talk' : 'cheer') : i < 32 ? 'work' : 'stand') }); // guests, keepers, strollers
  }

  private bumperGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(1.7, 0.5, 2.5), 0, 0.35, 0, 0, 0, 0, 0xffffff);
    part(parts, new THREE.BoxGeometry(1.5, 0.35, 0.9), 0, 0.72, -0.6, 0, 0, 0, 0x22304a);
    part(parts, new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.15, -0.6, 0, 0, 0, 0xffffff);
    part(parts, new THREE.SphereGeometry(0.15, 10, 8), 0, 1.62, -0.6, 0, 0, 0, 0xe8b88a);
    for (const s of [-1, 1]) for (const dz of [-0.8, 0.8])
      part(parts, new THREE.CylinderGeometry(0.3, 0.3, 0.25, 10), s * 0.85, 0.3, dz, 0, 0, Math.PI / 2, 0x141414);
    return mergeGeometries(parts, false)!;
  }
  private buildBumpers() {
    this.bumpers = new THREE.InstancedMesh(this.bumperGeo(), mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.3 }), 4);
    this.bumpers.name = 'carnival-bumpers'; this.bumpers.frustumCulled = false;
    this.bumpers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 4; i++) { this.tmp.setHex([0xf2c230, 0x2ec4ff, 0xd8323a, 0x2fa84f][i]); this.bumpers.setColorAt(i, this.tmp); }
    if (this.bumpers.instanceColor) this.bumpers.instanceColor.needsUpdate = true;
    this.group.add(this.bumpers);
  }
  private refreshBumpers() {
    const place = (idx: number, x: number, z: number, yaw: number) => {
      this.euler.set(0, yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(x, DECK.y, z), this.quat, this.scl.set(1, 1, 1));
      this.bumpers.setMatrixAt(idx, this.mat);
    };
    place(0, this.bx, this.bz, this.byaw);
    for (let i = 0; i < 3; i++) place(i + 1, this.aiX[i], this.aiZ[i], this.aiYaw[i]);
    this.bumpers.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }
  private setHud(text: string) {
    if (text === this.lastHud) return;
    this.lastHud = text; this.hud.textContent = text;
    this.hud.style.opacity = text ? '1' : '0';
  }

  private startRide() {
    if (!this.charge(10, 'WHEEL TICKET')) return;
    let best = 0, bd = 1e9;
    for (let i = 0; i < 8; i++) { const p = this.gonPos(i); const d = Math.abs(p.y - (DECK.y + 2)); if (d < bd) { bd = d; best = i; } }
    this.rideGon = best; this.riding = true; this.rideT = 0;
    const p = this.game.player;
    p.frozen = true; p.velocity.set(0, 0, 0);
    const gp = this.gonPos(best);
    p.teleport(new THREE.Vector3(gp.x, gp.y, gp.z));
    this.game.bus.emit('toast', { big: 'PIER WHEEL', small: '90 seconds to the top — E to get off early' });
  }
  private endRide(early: boolean) {
    this.riding = false; this.setHud('');
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(BOOTH.x, DECK.y, BOOTH.z + 2));
    this.game.bus.emit('toast', { big: 'WHEEL RIDE', small: early ? 'Off the wheel early' : 'Full circuit — best view in Havoc Bay' });
  }
  private startBump() {
    this.bumping = true; this.bumpT = 0; this.bumps = 0;
    this.bx = PAD.cx; this.bz = PAD.z1 - 1; this.byaw = Math.PI; this.bspeed = 0;
    for (let i = 0; i < 3; i++) { this.aiX[i] = PAD.x0 + 4 + i * 8; this.aiZ[i] = PAD.cz - 4 + i * 4; this.aiCool[i] = 0; }
    const p = this.game.player;
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.bx, DECK.y, this.bz));
    this.game.bus.emit('toast', { big: 'BUMPER CARS', small: 'W/S drive · A/D steer · bump 3 AI cars in 2 minutes' });
  }
  private endBump(pay: number) {
    this.bumping = false; this.setHud('');
    const p = this.game.player;
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(BUMP_ENTRY.x, DECK.y, BUMP_ENTRY.z));
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'bumper cars' });
    this.game.bus.emit('toast', { big: 'BUMPER CARS', small: pay > 0 ? `Three bumps — +${pay} dollars` : `Only ${this.bumps} bump${this.bumps === 1 ? '' : 's'} — no prize` });
  }
  private startToss() {
    if (!this.charge(5, 'RING TOSS')) return;
    this.tossActive = true; this.tossLeft = 3;
    this.game.bus.emit('toast', { big: 'RING TOSS', small: 'Press E when the marker is in the GREEN — 3 throws, win 25 dollars' });
  }
  private throwRing() {
    this.tossLeft--;
    if (Math.abs(Math.sin(this.game.time * 2.6)) < 0.28) {
      this.tossActive = false;
      this.game.bus.emit('cash', { amount: 25, reason: 'ring toss prize' });
      this.game.bus.emit('toast', { big: 'RING HOME!', small: 'Prize won — 25 dollars' });
    } else if (this.tossLeft <= 0) {
      this.tossActive = false;
      this.game.bus.emit('toast', { big: 'NO PRIZE', small: 'The rings bounced off — try again' });
    }
  }

  private updateRide(dt: number) {
    this.rideT += dt;
    const gp = this.gonPos(this.rideGon);
    this.game.player.teleport(new THREE.Vector3(gp.x, gp.y, gp.z));
    this.game.player.facing = Math.atan2(WHEEL.x - gp.x, WHEEL.z - gp.z);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.setHud(`WHEEL RIDE  ·  ${Math.ceil(Math.max(0, 90 - this.rideT))}s left  ·  ${Math.round(gp.y)} m up\nE to get off`);
    }
    if (this.game.input.pressed('KeyE') || this.rideT >= 90) this.endRide(this.rideT < 90);
  }
  private updateBump(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    this.bumpT += dt;
    if (this.bumpT >= 120) { this.endBump(0); return; }
    const turn = inp.axis('KeyA', 'KeyD');
    this.byaw += turn * 2.6 * dt * (this.bspeed < 0.3 ? 0.4 : 1) * (this.bspeed < 0 ? -1 : 1);
    const want = inp.down('KeyW') ? 7 : inp.down('KeyS') ? -3.5 : 0;
    this.bspeed += (want - this.bspeed) * Math.min(1, 3 * dt);
    this.bx += Math.sin(this.byaw) * this.bspeed * dt;
    this.bz += Math.cos(this.byaw) * this.bspeed * dt;
    if (this.bx < PAD.x0 + 1 || this.bx > PAD.x1 - 1) { this.bx = THREE.MathUtils.clamp(this.bx, PAD.x0 + 1, PAD.x1 - 1); this.bspeed *= -0.6; this.byaw = Math.PI - this.byaw; }
    if (this.bz < PAD.z0 + 1 || this.bz > PAD.z1 - 1) { this.bz = THREE.MathUtils.clamp(this.bz, PAD.z0 + 1, PAD.z1 - 1); this.bspeed *= -0.6; this.byaw = -this.byaw; }
    for (let i = 0; i < 3; i++) {
      this.aiCool[i] = Math.max(0, this.aiCool[i] - dt);
      this.aiWait[i] -= dt;
      if (this.aiWait[i] <= 0) { this.aiTx[i] = PAD.x0 + 2 + Math.random() * (PAD.x1 - PAD.x0 - 4); this.aiTz[i] = PAD.z0 + 2 + Math.random() * (PAD.z1 - PAD.z0 - 4); this.aiWait[i] = 2 + Math.random() * 2.5; }
      const dx = this.aiTx[i] - this.aiX[i], dz = this.aiTz[i] - this.aiZ[i];
      const wantYaw = Math.atan2(dx, dz);
      let dy = wantYaw - this.aiYaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.aiYaw[i] += THREE.MathUtils.clamp(dy, -2.2 * dt, 2.2 * dt);
      const lim = 4.5 + Math.sin(g.time * 0.7 + i * 2) * 1.2;
      this.aiSpd[i] += (lim - this.aiSpd[i]) * Math.min(1, 1.5 * dt);
      this.aiX[i] += Math.sin(this.aiYaw[i]) * this.aiSpd[i] * dt;
      this.aiZ[i] += Math.cos(this.aiYaw[i]) * this.aiSpd[i] * dt;
      if (this.aiX[i] < PAD.x0 + 1 || this.aiX[i] > PAD.x1 - 1) { this.aiX[i] = THREE.MathUtils.clamp(this.aiX[i], PAD.x0 + 1, PAD.x1 - 1); this.aiYaw[i] = Math.PI - this.aiYaw[i]; }
      if (this.aiZ[i] < PAD.z0 + 1 || this.aiZ[i] > PAD.z1 - 1) { this.aiZ[i] = THREE.MathUtils.clamp(this.aiZ[i], PAD.z0 + 1, PAD.z1 - 1); this.aiYaw[i] = -this.aiYaw[i]; }
      const ddx = this.bx - this.aiX[i], ddz = this.bz - this.aiZ[i], dist = Math.hypot(ddx, ddz);
      if (dist < 2.4 && dist > 0.001) {
        const push = (2.4 - dist);
        this.bx += (ddx / dist) * push * 0.6; this.bz += (ddz / dist) * push * 0.6;
        this.aiX[i] -= (ddx / dist) * push * 0.4; this.aiZ[i] -= (ddz / dist) * push * 0.4;
        if (this.aiCool[i] <= 0 && Math.abs(this.bspeed) > 2) {
          this.aiCool[i] = 1; this.bumps++; g.shake += 0.02;
          g.bus.emit('toast', { big: `BUMP ${this.bumps}/3!`, small: this.bumps >= 3 ? 'Prize time!' : 'Keep going' });
          if (this.bumps >= 3) {
            const pay = Math.min(250, 100 + Math.round(150 * (1 - this.bumpT / 120)));
            this.endBump(pay); return;
          }
        }
      }
    }
    p.teleport(new THREE.Vector3(this.bx, DECK.y, this.bz));
    p.facing = this.byaw;
    this.refreshBumpers();
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      this.setHud(`BUMPS ${this.bumps}/3  ·  ${Math.ceil(120 - this.bumpT)}s left\nW/S drive · A/D steer · E to hop out`);
    }
    if (inp.pressed('KeyE')) { this.endBump(0); }
  }

  /** 0-23 stand at the counters, 24-31 keep the stalls, the rest stroll along the midway and the lane east of it */
  private walkCrowd(dt: number) {
    const all = this.isOpen() || this.game.gfx.night > 0.2, t = this.game.time;
    for (let i = 0; i < CROWD; i++) {
      let x = this.cx[i], z = this.cz[i], yaw = 0, y = DECK.y + 0.02;
      if (i < 32) {
        const [sx, sz, f] = STALLS[i < 24 ? (i / 3) | 0 : i - 24], own = i >= 24;
        x = sx + f * (own ? 0.35 : 2.25 + (i % 2) * 0.3); z = sz + (own ? 0.6 : ((i % 3) - 1) * 1.8 + (i % 5) * 0.12); yaw = own ? f * Math.PI / 2 : -f * Math.PI / 2 + ((i % 3) - 1) * 0.25;
      } else {
        yaw = this.cDir[i] > 0 ? 0 : Math.PI;
        if (this.cPause[i] > 0) { this.cPause[i] -= dt; yaw = x > MIDWAY.x ? Math.PI / 2 : -Math.PI / 2; if (this.cPause[i] <= 0 && i % 2) this.cDir[i] *= -1; }
        else {
          z = this.cz[i] += this.cDir[i] * this.cSpd[i] * dt;
          if (z > MIDWAY.z1 - 6) this.cDir[i] = -1; else if (z < MIDWAY.z0 + 1) this.cDir[i] = 1;
          if (Math.random() < dt * 0.06) this.cPause[i] = 2 + Math.random() * 5;
          y += Math.abs(Math.sin(t * 6 + this.cPhase[i])) * 0.02;
        }
      }
      this.quat.setFromEuler(this.euler.set(0, yaw, 0, 'YXZ'));
      this.mat.compose(this.pos.set(x, y, z), this.quat, this.scl.setScalar(all || i % 3 === 0 || (i >= 24 && i < 32) ? 1 : 0));
      this.crowd.setMatrixAt(i, this.mat);
    }
    this.crowd.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { this.dayCount++; this.lastTod = tod; }
    const near = this.nearDist() <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (!near) { if (this.riding) this.endRide(true); if (this.bumping) this.endBump(0); this.tossActive = false; this.setHint(''); return; }
    const open = this.isOpen();
    if (!open) this.walkCrowd(dt); // the evening strollers walk on closed days too
    if (!open) {
      if (this.riding) this.endRide(true);
      if (this.bumping) this.endBump(0);
      this.tossActive = false; this.setHint(''); this.setHud('');
      g.frameBlips.push({ x: WHEEL.x, z: WHEEL.z, color: '#8a8f99', size: 1.4 });
      return;
    }
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'PIER CARNIVAL', small: 'Wheel rides, bumper cars and ring toss — on the pontoon tonight' });
    }
    g.frameBlips.push({ x: BOOTH.x, z: BOOTH.z, color: '#ffd23e', size: 1.6 });
    this.flood.intensity = g.gfx.night * 90;
    this.wheelAngle += dt * 0.055;
    this.wheelGroup.rotation.z = this.wheelAngle;
    this.refreshGondolas(g.time);
    if (this.riding) { this.updateRide(dt); return; }
    if (this.bumping) { this.updateBump(dt); if (this.bumping) return; }
    this.walkCrowd(dt);
    this.refreshBumpers();
    // interactions
    const p = g.player.position;
    if (this.tossActive) {
      const zone = Math.abs(Math.sin(g.time * 2.6));
      const blocks = Math.round(zone * 12);
      this.setHint(`RING TOSS — throws left ${this.tossLeft} · E to throw · ${'▓'.repeat(blocks)}${'░'.repeat(12 - blocks)}${zone < 0.28 ? ' GREEN!' : ''}`);
      if (g.input.pressed('KeyE')) this.throwRing();
      return;
    }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const cands: { d: number; text: string; act: () => void }[] = [];
    const trySpot = (x: number, z: number, text: string, act: () => void) => {
      cands.push({ d: Math.hypot(p.x - x, p.z - z), text, act });
    };
    trySpot(BOOTH.x, BOOTH.z, 'E — Wheel ride · 10 dollars, 90 s to the top', () => this.startRide());
    trySpot(BUMP_ENTRY.x, BUMP_ENTRY.z, 'E — Bumper cars · bump 3 in 2 minutes', () => this.startBump());
    trySpot(TOSS.x, TOSS.z, 'E — Ring toss · 5 dollars, 3 throws, win 25', () => this.startToss());
    trySpot(TENT.x, TENT.z, 'E — Fortune telling (free)', () => g.bus.emit('toast', { big: 'THE FORTUNE TELLER', small: FORTUNES[Math.floor(Math.random() * FORTUNES.length)] }));
    cands.sort((a, b) => a.d - b.d);
    const best = cands[0];
    this.setHint(best && best.d < 3.5 ? best.text : '');
    if (best && best.d < 3.5 && g.input.pressed('KeyE')) best.act();
  }
}
