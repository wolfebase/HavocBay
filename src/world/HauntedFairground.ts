/**
 * S360 — The Haunted Fairground. Only materialises 01:00–04:00 on the
 * Rust Docks block centre (-369, 369): a ghost ferris wheel, 6 translucent
 * stalls, a haunted carousel, flickering string lights and 5 flickering
 * ghosts. E at the gate (10 dollars) for 3 ghost games (ring toss, strength
 * tester, fortune teller) — each a 3-hit timing bar; winning all 3 pays
 * 150–350 dollars. Sprinting past a stall scares its ghost off and loses
 * that game's prize. A 4th game, the mirror maze, pays 50 dollars for
 * reaching the exit beacon in 90 s. One merged kit, one wheel rim, one
 * instanced set each for gondolas, bulbs, ghosts and rings; portal-culled
 * outside the window or beyond 600 m.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { carouselBase, carouselRoof, carouselTurning, horseBody, horseTack } from './CarouselModel';

const CAR_R = 4.6, CAR_DECK_H = 0.35, CAR_HEIGHT = 3.4, CAR_RING = 3.2, CAR_HORSES = 6;
// Horses stand still at crooked heights, like the old box horses varied by 0.25 m.
const CAR_CROOK = [-0.18, 0.12, -0.05, 0.2, -0.12, 0.08];

const CX = -369, CZ = 369, GATE_Z = 353;
const START_H = 1, END_H = 4, ENTRY = 10, MAX_DIST = 600;
const WHEEL = { x: -388, z: 374, hub: 14, r: 11 };
const CAROUSEL = { x: -352, z: 358 };
const MAZE = { x: -378, z: 373 };
const STALL_NAMES = ['RING TOSS', 'STRENGTH TESTER', 'FORTUNE TELLER', 'GHOST CANDY', 'PALM READER', 'PRIZE BOOTH'];
const STALL_X = [-394, -385, -376, -367, -358, -349];
const STALL_Z = 382;
const GAME_STALLS = [0, 1, 2]; // stalls 0..2 are the playable ghost games
const MAZE_WPS: [number, number][] = [[-384, 368], [-372, 378], [-360, 368], [-354, 374]];
const COLS = [0x7a2fd6, 0x1f7a8c, 0x8c1f3a, 0x3a5a8c, 0x6a4a9a, 0x2a6a5a];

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
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class HauntedFairground implements System {
  private group = new THREE.Group();
  private wheelGroup = new THREE.Group();
  private gondolas!: THREE.InstancedMesh;
  private ghosts!: THREE.InstancedMesh;
  private rings!: THREE.InstancedMesh;
  private flood = new THREE.PointLight(0x8a5aff, 0, 80, 1.7);
  private hint: HTMLDivElement;
  private lastHint = '';
  private announced = false;
  private wheelAngle = 0;
  private gy = 0.18;
  private gx = new Float32Array(5); private gz = new Float32Array(5);
  private gyaw = new Float32Array(5); private gphase = new Float32Array(5);
  private gtx = new Float32Array(5); private gtz = new Float32Array(5);
  private ghostShader: any = null;
  private session = false;
  private gameIdx = 0;
  private hits = 0; private misses = 0;
  private won = [false, false, false];
  private lost = [false, false, false];
  private maze = false; private mazeWp = 0; private mazeLeft = 0;
  private prevD = Infinity; private prevX = 0; private prevZ = 0;
  private carRide = new THREE.Group();
  private carTurn = 0; private carGeos: THREE.BufferGeometry[] = [];
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).hauntedFair = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8b8ff;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.buildKit(); this.buildWheel(); this.buildGhosts(); this.buildRings(); this.buildCarousel();
    for (let i = 0; i < 5; i++) {
      this.gx[i] = CX - 20 + i * 9; this.gz[i] = CZ + 6 + (i % 2) * 8;
      this.gphase[i] = i * 0.37; this.gtx[i] = this.gx[i]; this.gtz[i] = this.gz[i];
    }
    this.flood.position.set(CX, this.gy + 8, CZ);
    this.group.add(this.flood);
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.session, visible: this.group.visible, ghosts: 5,
      games: this.won.filter(Boolean).length, lost: this.lost.filter(Boolean).length,
      gameIdx: this.gameIdx, maze: this.maze, mazeLeft: +this.mazeLeft.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private inWindow() { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private near() { const p = this.game.player.position; return Math.hypot(p.x - CX, p.z - CZ) <= MAX_DIST; }
  private stallX(i: number) { return STALL_X[i]; }

  private buildKit() {
    const y = this.gy, parts: THREE.BufferGeometry[] = [];
    // ground cloth: dark striped fairground mat
    part(parts, new THREE.BoxGeometry(62, 0.12, 34), CX, y + 0.06, CZ + 2, 0, 0, 0, 0x241a33);
    for (let i = 0; i < 12; i++) part(parts, new THREE.BoxGeometry(4.4, 0.06, 34), CX - 29 + i * 5.2, y + 0.13, CZ + 2, 0, 0, 0, i % 2 ? 0x2e2145 : 0x1d1530);
    // entry gate (north edge)
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(0.5, 5.4, 0.5), CX + s * 6, y + 2.7, GATE_Z, 0, 0, 0, 0x5a2a7a);
    part(parts, new THREE.BoxGeometry(12.6, 0.7, 0.5), CX, y + 5.5, GATE_Z, 0, 0, 0, 0x8a4aff);
    part(parts, new THREE.BoxGeometry(8, 0.5, 0.15), CX, y + 4.6, GATE_Z + 0.35, 0, 0, 0, 0x2a0a44);
    // 6 ghost stalls along the south row
    for (let i = 0; i < 6; i++) {
      const x = STALL_X[i], pal = COLS[i];
      part(parts, new THREE.BoxGeometry(4.6, 2.2, 3.2), x, y + 1.1, STALL_Z, 0, 0, 0, pal);
      part(parts, new THREE.BoxGeometry(5.2, 0.14, 3.8), x, y + 2.3, STALL_Z, 0, 0, 0, 0x1a1026);
      for (let k = 0; k < 6; k++) part(parts, new THREE.BoxGeometry(0.85, 0.1, 3.4), x - 2.1 + k * 0.85, y + 2.55, STALL_Z, 0, 0, 0, k % 2 ? 0xd8c8f0 : pal);
      part(parts, new THREE.BoxGeometry(0.3, 1.0, 0.3), x - 2, y + 2.9, STALL_Z - 1.4, 0, 0, 0, 0x9a7ac8);
      part(parts, new THREE.BoxGeometry(0.3, 1.0, 0.3), x + 2, y + 2.9, STALL_Z - 1.4, 0, 0, 0, 0x9a7ac8);
      part(parts, new THREE.BoxGeometry(2.2, 0.9, 0.15), x, y + 1.7, STALL_Z - 1.65, 0, 0, 0, 0x120a1e);
      part(parts, new THREE.SphereGeometry(0.22, 8, 6), x - 1.2, y + 2.5, STALL_Z - 1.2, 0, 0, 0, 0xc8a8ff);
      part(parts, new THREE.SphereGeometry(0.22, 8, 6), x + 1.2, y + 2.5, STALL_Z - 1.2, 0, 0, 0, 0xc8a8ff);
      // prize shelf / strength bell / fortune crystal
      if (i === 0) for (let k = 0; k < 4; k++) part(parts, new THREE.TorusGeometry(0.18, 0.04, 6, 12), x - 1.5 + k * 0.8, y + 1.15, STALL_Z - 1.2, 0, 0, 0, 0xffd76a);
      if (i === 1) { part(parts, new THREE.CylinderGeometry(0.3, 0.4, 1.4, 10), x, y + 0.7, STALL_Z - 1.1, 0, 0, 0, 0x8a8a9a); part(parts, new THREE.SphereGeometry(0.32, 10, 8), x, y + 1.7, STALL_Z - 1.1, 0, 0, 0, 0xffd76a); }
      if (i === 2) part(parts, new THREE.OctahedronGeometry(0.45), x, y + 1.6, STALL_Z - 1.1, 0, 0, 0, 0x9fe8ff);
      else if (i >= 3) part(parts, new THREE.BoxGeometry(1.2, 0.7, 0.7), x + (i % 2 ? 1 : -1) * 1.2, y + 1.0, STALL_Z - 1.1, 0, 0, Math.PI / 6, 0xe8d8ff);
    }
    // haunted carousel: built by buildCarousel() from CarouselModel, violet-tinted.
    // mirror-maze walls (visual; waypoints guide the run)
    const walls: [number, number, number, number][] = [
      [MAZE.x - 7, MAZE.z - 5, 14, 0.4], [MAZE.x + 7, MAZE.z - 5, 14, 0.4], [MAZE.x - 7, MAZE.z + 5, 14, 0.4], [MAZE.x + 7, MAZE.z + 5, 14, 0.4],
      [MAZE.x - 7, MAZE.z, 0.4, 10], [MAZE.x + 7, MAZE.z, 0.4, 10],
      [MAZE.x - 3.5, MAZE.z - 2, 7, 0.35], [MAZE.x + 3.5, MAZE.z + 2, 7, 0.35],
      [MAZE.x, MAZE.z - 4, 0.35, 4], [MAZE.x, MAZE.z + 4, 0.35, 4],
    ];
    for (const [wx, wz, sx, sz] of walls) {
      part(parts, new THREE.BoxGeometry(sx, 2.2, sz), wx, y + 1.1, wz, 0, 0, 0, 0x4a2f6a);
      part(parts, new THREE.BoxGeometry(sx + 0.1, 0.18, sz + 0.1), wx, y + 2.3, wz, 0, 0, 0, 0xb8e8ff);
    }
    // string-light poles + sagging bulb strings
    const rng = mulberry32(360);
    for (let i = 0; i < 6; i++) {
      const x = CX - 27 + i * 11, z = CZ - 13;
      part(parts, new THREE.CylinderGeometry(0.09, 0.11, 4.4, 6), x, y + 2.2, z, 0, 0, 0, 0x2a1a44);
      part(parts, new THREE.CylinderGeometry(0.09, 0.11, 4.4, 6), x, y + 2.2, CZ + 15, 0, 0, 0, 0x2a1a44);
      for (let k = 1; k < 7; k++) {
        const t = k / 7, sag = Math.sin(Math.PI * t) * 0.7;
        part(parts, new THREE.SphereGeometry(0.13, 6, 5), x + t * 11, y + 4.3 - sag, CZ + 1, 0, 0, 0, [0x8a5aff, 0x4fd8ff, 0xffd76a, 0xff6ad5][Math.floor(rng() * 4)]);
      }
    }
    // wheel A-frame supports
    for (const s of [-1, 1]) {
      const len = Math.hypot(9, WHEEL.hub - y);
      part(parts, new THREE.BoxGeometry(0.7, len, 0.7), WHEEL.x + s * 4.5, y + (WHEEL.hub - y) / 2, WHEEL.z, 0, 0, Math.atan2(s * 9, WHEEL.hub - y), 0x3a2a5a);
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
    kit.name = 'haunted-fair-kit'; kit.frustumCulled = false;
    this.group.add(kit);
  }

  private mergeCar(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    const g = mergeGeometries(list, false);
    list.forEach((x) => x.dispose());
    if (g) this.carGeos.push(g);
    return g;
  }
  private buildCarousel() {
    // One violet tint over every CarouselModel colour: dark, haunted, and still readable at night.
    const carMat = mats.std({ vertexColors: true, color: 0x8a78b0, roughness: 0.7 });
    const statik: THREE.BufferGeometry[] = [];
    for (const g of carouselBase(CAR_R, CAR_DECK_H)) { g.translate(CAROUSEL.x, this.gy, CAROUSEL.z); statik.push(g); }
    for (const g of carouselRoof(CAR_R + 0.2, 1.8)) { g.translate(CAROUSEL.x, this.gy + CAR_DECK_H + CAR_HEIGHT + 0.05, CAROUSEL.z); statik.push(g); }
    const sg = this.mergeCar(statik);
    if (sg) { const m = new THREE.Mesh(sg, carMat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    this.carRide.name = 'haunted-carousel';
    this.carRide.position.set(CAROUSEL.x, this.gy + CAR_DECK_H, CAROUSEL.z);
    const dg = this.mergeCar(carouselTurning(CAR_R, CAR_RING, CAR_HORSES, CAR_HEIGHT));
    if (dg) { const m = new THREE.Mesh(dg, carMat); m.castShadow = false; m.receiveShadow = true; m.userData.noBatch = true; this.carRide.add(m); }
    const hg = this.mergeCar([...horseBody(), ...horseTack()]);
    if (hg) {
      const horses = new THREE.InstancedMesh(hg, carMat, CAR_HORSES);
      horses.name = 'haunted-horses'; horses.castShadow = false; horses.receiveShadow = true;
      horses.userData.noBatch = true; horses.frustumCulled = false;
      const coats = [0x9a8ab8, 0x6a5a8a, 0x7a6aa0, 0x5a4a7a, 0x8a78b0, 0x4a3a6a];
      for (let i = 0; i < CAR_HORSES; i++) {
        const a = i / CAR_HORSES * Math.PI * 2;
        this.euler.set(0, a + Math.PI / 2, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
        this.mat.compose(this.pos.set(Math.sin(a) * CAR_RING, 1.36 + CAR_CROOK[i % CAR_CROOK.length], Math.cos(a) * CAR_RING), this.quat, this.scl.setScalar(1));
        horses.setMatrixAt(i, this.mat);
        horses.setColorAt(i, this.tmp.setHex(coats[i % coats.length]));
      }
      if (horses.instanceColor) horses.instanceColor.needsUpdate = true;
      horses.instanceMatrix.needsUpdate = true;
      this.carRide.add(horses);
    }
    this.group.add(this.carRide);
  }

  private buildWheel() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(new THREE.TorusGeometry(WHEEL.r, 0.3, 8, 48));
    parts.push(new THREE.TorusGeometry(WHEEL.r * 0.55, 0.16, 6, 36));
    for (let i = 0; i < 8; i++) {
      const g = new THREE.BoxGeometry(0.16, WHEEL.r, 0.16); g.translate(0, WHEEL.r / 2, 0);
      g.rotateZ((i / 8) * Math.PI * 2); parts.push(g);
    }
    const hub = new THREE.CylinderGeometry(1.0, 1.0, 5, 10); hub.rotateX(Math.PI / 2); parts.push(hub);
    const steel = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ color: 0x9a8ab8, roughness: 0.4, metalness: 0.6 }));
    steel.name = 'haunted-wheel'; steel.frustumCulled = false;
    this.wheelGroup.add(steel);
    const bulbs = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.26), mats.basic({ toneMapped: false }), 32);
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      this.mat.makeTranslation(Math.cos(a) * WHEEL.r, Math.sin(a) * WHEEL.r, i % 2 ? 0.4 : -0.4);
      bulbs.setMatrixAt(i, this.mat);
      this.tmp.setHSL((i * 0.618) % 1, 0.9, 0.6); bulbs.setColorAt(i, this.tmp);
    }
    if (bulbs.instanceColor) bulbs.instanceColor.needsUpdate = true;
    bulbs.frustumCulled = false; bulbs.name = 'haunted-wheel-bulbs';
    this.wheelGroup.add(bulbs);
    this.wheelGroup.position.set(WHEEL.x, this.gy + WHEEL.hub, WHEEL.z);
    this.group.add(this.wheelGroup);
    const gp: THREE.BufferGeometry[] = [];
    part(gp, new THREE.CylinderGeometry(0.07, 0.07, 1.0, 6), 0, -0.5, 0, 0, 0, 0, 0x666688);
    part(gp, new THREE.BoxGeometry(2.0, 1.6, 1.7), 0, -1.8, 0, 0, 0, 0, 0xffffff);
    part(gp, new THREE.BoxGeometry(2.2, 0.16, 1.9), 0, -1.02, 0, 0, 0, 0, 0xffffff);
    this.gondolas = new THREE.InstancedMesh(mergeGeometries(gp, false)!, mats.std({ vertexColors: true, roughness: 0.5 }), 8);
    this.gondolas.name = 'haunted-gondolas'; this.gondolas.frustumCulled = false;
    this.gondolas.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) { this.tmp.setHex(COLS[i % COLS.length]); this.gondolas.setColorAt(i, this.tmp); }
    if (this.gondolas.instanceColor) this.gondolas.instanceColor.needsUpdate = true;
    this.group.add(this.gondolas);
    this.refreshGondolas();
  }

  private refreshGondolas() {
    for (let i = 0; i < 8; i++) {
      const a = this.wheelAngle + (i / 8) * Math.PI * 2;
      this.euler.set(0, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(WHEEL.x + Math.cos(a) * WHEEL.r, this.gy + WHEEL.hub + Math.sin(a) * WHEEL.r - 1.6, WHEEL.z), this.quat, this.scl.set(1, 1, 1));
      this.gondolas.setMatrixAt(i, this.mat);
    }
    this.gondolas.instanceMatrix.needsUpdate = true;
  }

  private ghostGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(flat(new THREE.CylinderGeometry(0.34, 0.54, 1.5, 10).translate(0, 0.78, 0)), 0xd8c8ff));
    parts.push(tint(flat(new THREE.SphereGeometry(0.24, 10, 8).translate(0, 1.68, 0)), 0xf0eaff));
    parts.push(tint(flat(new THREE.ConeGeometry(0.3, 0.55, 10).translate(0, 1.98, 0)), 0xcaaaff));
    for (const s of [-1, 1]) parts.push(tint(flat(new THREE.CylinderGeometry(0.06, 0.05, 0.85, 6).rotateZ(s * 0.7).translate(s * 0.42, 1.05, 0)), 0xd8c8ff));
    const geo = mergeGeometries(parts, false)!;
    const phase = new Float32Array(5);
    for (let i = 0; i < 5; i++) phase[i] = (i * 0.37) % 1;
    geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
    return geo;
  }

  private buildGhosts() {
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true, transparent: true, opacity: 0.6, roughness: 0.35,
      emissive: 0x8a5aff, emissiveIntensity: 0.5, depthWrite: false,
    });
    mat.onBeforeCompile = (s) => {
      this.ghostShader = s;
      s.uniforms.uGTime = { value: 0 };
      s.vertexShader = 'attribute float aPhase;\nuniform float uGTime;\nvarying float vGPh;\n'
        + s.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGPh = aPhase * 6.28318 + uGTime * 1.7;');
      s.fragmentShader = 'varying float vGPh;\n' + s.fragmentShader.replace('#include <color_fragment>',
        '#include <color_fragment>\ndiffuseColor.a *= 0.6 + 0.4 * sin(vGPh * 3.0) * sin(vGPh * 1.3 + 1.7);');
    };
    this.ghosts = new THREE.InstancedMesh(this.ghostGeometry(), mat, 5);
    this.ghosts.name = 'haunted-ghosts'; this.ghosts.frustumCulled = false;
    this.ghosts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.ghosts);
  }

  private buildRings() {
    const geo = new THREE.TorusGeometry(1.6, 0.09, 8, 28); geo.rotateX(Math.PI / 2);
    this.rings = new THREE.InstancedMesh(geo, mats.basic({ color: 0xb88aff, transparent: true, opacity: 0.9 }), 5);
    this.rings.name = 'haunted-rings'; this.rings.frustumCulled = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 5; i++) this.tmp.setHex(i === 4 ? 0x7ff2ff : 0xb88aff), this.rings.setColorAt(i, this.tmp);
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.group.add(this.rings);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text; this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: what, small: `Costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what });
    return true;
  }

  private startSession() {
    if (!this.charge(ENTRY, 'HAUNTED FAIR ENTRY')) return;
    this.session = true; this.gameIdx = 0; this.hits = 0; this.misses = 0;
    this.won.fill(false); this.lost.fill(false); this.prevD = Infinity;
    this.game.bus.emit('ghost', { kind: 'start', position: { x: CX, y: this.gy + 2, z: GATE_Z }, stop: 0 });
    this.game.bus.emit('toast', { big: 'THE HAUNTED FAIR', small: '3 ghost games, then the mirror maze. Do not sprint past a stall.' });
  }

  private resolveGame(win: boolean) {
    if (win) this.won[this.gameIdx] = true; else this.lost[this.gameIdx] = true;
    this.game.bus.emit('toast', {
      big: win ? `${STALL_NAMES[GAME_STALLS[this.gameIdx]]} WON` : `${STALL_NAMES[GAME_STALLS[this.gameIdx]]} LOST`,
      small: win ? 'The ghost bows. Next stall.' : 'The ghost drifts away — prize lost.',
    });
    this.gameIdx++;
    this.hits = 0; this.misses = 0; this.prevD = Infinity;
    if (this.gameIdx >= 3) this.finishGames();
  }

  private finishGames() {
    const wins = this.won.filter(Boolean).length;
    if (wins === 3) {
      this.game.bus.emit('cash', { amount: 350, reason: 'haunted fair' });
      this.game.bus.emit('toast', { big: 'ALL THREE GHOST GAMES WON', small: '+350 dollars — the fair applauds in whispers' });
    } else {
      this.game.bus.emit('toast', { big: 'THE FAIR FADES', small: `${wins} of 3 games won. The mirror maze still glows...` });
    }
    this.session = false;
    this.game.bus.emit('ghost', { kind: 'end', position: { x: CX, y: this.gy + 2, z: GATE_Z }, stop: 3 });
  }

  private tryHit() {
    const zone = Math.abs(Math.sin(this.game.time * 2.6));
    if (zone < 0.24) {
      this.hits++;
      this.game.shake += 0.02;
      if (this.hits >= 3) this.resolveGame(true);
      else this.game.bus.emit('toast', { big: `${this.hits}/3 — THE GHOST FLINCHES`, small: 'Hit E in the green again' });
    } else {
      this.misses++;
      if (this.misses >= 3) this.resolveGame(false);
      else this.game.bus.emit('toast', { big: 'MISS', small: `${this.misses}/3 misses — the ghost steadies` });
    }
  }

  private scareCurrent() {
    if (this.gameIdx >= 3) return;
    this.game.shake += 0.4;
    this.game.bus.emit('ghost', { kind: 'scared', position: { x: this.stallX(GAME_STALLS[this.gameIdx]), y: this.gy + 1.5, z: STALL_Z }, stop: this.gameIdx });
    this.game.bus.emit('toast', { big: 'THE GHOST SCATTERS', small: `You sprinted past ${STALL_NAMES[GAME_STALLS[this.gameIdx]]}. Prize lost.` });
    this.resolveGame(false);
  }

  private startMaze() {
    this.maze = true; this.mazeWp = 0; this.mazeLeft = 90;
    this.game.bus.emit('toast', { big: 'MIRROR MAZE', small: 'Reach the glowing waypoints, then the exit. 90 seconds.' });
  }

  private refreshRings() {
    for (let i = 0; i < 5; i++) {
      let x = 0, z = 0, on = false;
      if (this.session && i < 3 && !this.won[i] && !this.lost[i] && i === this.gameIdx) { x = this.stallX(GAME_STALLS[i]); z = STALL_Z; on = true; }
      if (this.maze && i === 4) { x = MAZE_WPS[Math.min(this.mazeWp, MAZE_WPS.length - 1)][0]; z = MAZE_WPS[Math.min(this.mazeWp, MAZE_WPS.length - 1)][1]; on = true; }
      const s = on ? 1 : 0.001;
      this.mat.compose(this.pos.set(x, this.gy + 0.3, z), this.quat.identity(), this.scl.set(s, s, s));
      this.rings.setMatrixAt(i, this.mat);
    }
    this.rings.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const open = this.inWindow(), vis = open && this.near();
    if (this.group.visible !== vis) {
      this.group.visible = vis;
      if (!vis) { if (this.session) this.session = false; this.maze = false; this.setHint(''); }
    }
    if (!open) { this.announced = false; return; }
    if (!vis) return;
    // The haunted carousel only creeps round at night, horses frozen at crooked heights.
    if (this.game.gfx.night > 0.2) { this.carTurn += dt * 0.06; this.carRide.rotation.y = this.carTurn; }
    if (!this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'THE HAUNTED FAIR', small: `01:00–04:00 · gate at (-369, ${GATE_Z}) · ${ENTRY} dollars in` });
    }
    g.frameBlips.push({ x: CX, z: GATE_Z, color: '#b88aff', size: 2 });
    this.flood.intensity = g.gfx.night * 70;
    this.wheelAngle += dt * 0.05;
    this.wheelGroup.rotation.z = this.wheelAngle;
    this.refreshGondolas();
    if (this.ghostShader) this.ghostShader.uniforms.uGTime.value = g.time;
    // ghosts drift near the active stall (or the gate when idle)
    const ax = this.session && this.gameIdx < 3 ? this.stallX(GAME_STALLS[this.gameIdx]) : CX;
    const az = this.session && this.gameIdx < 3 ? STALL_Z : GATE_Z + 4;
    for (let i = 0; i < 5; i++) {
      const dx = this.gtx[i] - this.gx[i], dz = this.gtz[i] - this.gz[i], d = Math.hypot(dx, dz);
      if (d < 1.5) {
        const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 8;
        this.gtx[i] = ax + Math.cos(a) * r; this.gtz[i] = az + Math.sin(a) * r;
      } else {
        const sp = 1.6 * Math.min(1, dt * 3 + 0.2);
        this.gx[i] += (dx / d) * sp; this.gz[i] += (dz / d) * sp;
        this.gyaw[i] = Math.atan2(dx, dz);
      }
      this.euler.set(0, this.gyaw[i], 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(this.gx[i], this.gy + 0.5 + Math.sin(g.time * 1.6 + this.gphase[i]) * 0.22, this.gz[i]), this.quat, this.scl.set(1, 1, 1));
      this.ghosts.setMatrixAt(i, this.mat);
    }
    this.ghosts.instanceMatrix.needsUpdate = true;
    this.refreshRings();

    if (g.player.vehicle || g.dead) { this.setHint(''); return; }

    // sprinting past the active stall scares its ghost off
    if (this.session && this.gameIdx < 3) {
      const d = Math.hypot(p.x - this.stallX(GAME_STALLS[this.gameIdx]), p.z - STALL_Z);
      const speed = dt > 0 ? Math.hypot(p.x - this.prevX, p.z - this.prevZ) / dt : 0;
      if (this.prevD < 10 && d >= 10 && speed > 5) this.scareCurrent();
      this.prevD = d;
    }
    this.prevX = p.x; this.prevZ = p.z;

    if (this.maze) {
      this.mazeLeft -= dt;
      const wp = MAZE_WPS[this.mazeWp];
      const d = Math.hypot(p.x - wp[0], p.z - wp[1]);
      let hint = `MIRROR MAZE · ${Math.ceil(this.mazeLeft)}s · waypoint ${Math.min(this.mazeWp + 1, MAZE_WPS.length)}/${MAZE_WPS.length}`;
      if (d < 2.5) {
        this.mazeWp++;
        if (this.mazeWp >= MAZE_WPS.length) {
          this.maze = false;
          g.bus.emit('cash', { amount: 50, reason: 'mirror maze exit' });
          g.bus.emit('toast', { big: 'YOU ESCAPED THE MAZE', small: '+50 dollars — the mirrors applaud' });
          hint = '';
        } else hint = `WAYPOINT REACHED · next of ${MAZE_WPS.length}`;
      }
      if (this.mazeLeft <= 0 && this.maze) {
        this.maze = false;
        g.bus.emit('toast', { big: 'THE MAZE CLOSES', small: 'The mirrors go dark. No prize tonight.' });
        hint = '';
      }
      this.setHint(hint);
      return;
    }

    // entry / active game / maze entry
    if (!this.session) {
      if (Math.hypot(p.x - CX, p.z - (GATE_Z + 3)) < 4) {
        this.setHint(`E — Enter the haunted fair · ${ENTRY} dollars`);
        if (g.input.pressed('KeyE')) this.startSession();
      } else if (Math.hypot(p.x - MAZE.x, p.z - (MAZE.z - 6)) < 4) {
        this.setHint('E — Enter the mirror maze · 50 dollars for the exit');
        if (g.input.pressed('KeyE')) this.startMaze();
      } else this.setHint('');
      return;
    }
    // active game: timing bar at the current stall
    const sx = this.stallX(GAME_STALLS[this.gameIdx]), sz = STALL_Z;
    if (Math.hypot(p.x - sx, p.z - sz) < 5) {
      const zone = Math.abs(Math.sin(g.time * 2.6));
      const blocks = Math.round(zone * 12);
      this.setHint(`${STALL_NAMES[GAME_STALLS[this.gameIdx]]} · hits ${this.hits}/3 · misses ${this.misses}/3\nE to play · ${'▓'.repeat(blocks)}${'░'.repeat(12 - blocks)}${zone < 0.24 ? ' GREEN!' : ''}`);
      if (g.input.pressed('KeyE')) this.tryHit();
    } else {
      this.setHint(`${STALL_NAMES[GAME_STALLS[this.gameIdx]]} · hits ${this.hits}/3 · misses ${this.misses}/3\nHead to the glowing ring at stall ${this.gameIdx + 1}`);
    }
  }
  dispose() {
    this.game.gfx.scene.remove(this.group);
    for (const g of this.carGeos) g.dispose();
    this.carGeos.length = 0;
    this.hint?.remove();
    delete (this.game as any).hauntedFair;
  }
}
