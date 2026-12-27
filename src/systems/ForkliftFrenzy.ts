/**
 * S1147 / S2738 - Forklift Frenzy: home ring on the z = 0 pavement at
 * (-369, -12), yard in the docks block south of it, 08:00-19:00: lift 4
 * pallets, carry slow, stack only when the mast sway settles. Fast driving
 * pumps the sway and spills the load. PAY.petty per stack (double for a
 * near-zero-sway perfect stack, +25% while wanted), PAY.gig for all four.
 * Sway integrates at 10 Hz, only while driving.
 * S2967 Show centrepiece: a display forklift at (-392, -40) with forks raised
 * carrying a 3 m crate stack, beside a loading ramp, under a FORKLIFT YARD
 * neon sign - filmed from Show spot (-392, 2, -26) looking at (-392, 2.2, -40).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { sampleH } from '../world/Heightfield';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -369, CZ = -12; // home ring on the z = 0 pavement; pickups/racks in the docks yard at CZ - 16 / CZ - 36
const NEAR = 320;
const RUN = 240;
const PENALTY = 10;
const GUST_EVERY = 30;
const CRATES_PER_STACK = 5;
const SWAY_OK = 0.25;      // |sway| at or under this: a stack lands
const SWAY_PERFECT = 0.12; // |sway| at or under this: double pay
const PICKUPS = [
  { x: -388, z: -28, name: 'West Pickup' },
  { x: -374, z: -28, name: 'Centre-West Pickup' },
  { x: -360, z: -28, name: 'Centre-East Pickup' },
  { x: -346, z: -28, name: 'East Pickup' },
];
const RACKS = [
  { x: -388, z: -48, name: 'West Rack' },
  { x: -374, z: -48, name: 'Centre-West Rack' },
  { x: -360, z: -48, name: 'Centre-East Rack' },
  { x: -346, z: -48, name: 'East Rack' },
];
const CRATE_COLORS = [0xb07a3a, 0x8a5a30, 0xc08a48, 0x6e8a3a, 0x7a6a8a];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}
export class ForkliftFrenzy implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private targetRing!: InstHandle;
  private crates: InstBatch | null = null;
  private crateBase: { x: number; y: number; z: number; ry: number }[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private idx = 0;
  private left = 0;
  private earned = 0;
  private frenzies = 0;
  private carrying = false;
  private lift = 0;        // 0..1 mast height of the carried pallet
  private sway = 0;        // -1..1, sampled at 10 Hz while driving
  private swayV = 0;
  private swayAcc = 0;      // 10 Hz accumulator
  private gustCd = GUST_EVERY;
  private catchCd = 0;
  private spotter: CharacterModel | null = null;
  private spotterWp = 0;
  private truck: Vehicle | null = null;
  private truckSpawned = false;
  private mast: THREE.Group | null = null;       // swaying mast + pallet, follows the player's vehicle
  private mastCarriage!: THREE.Group;            // tilts with sway, rises with lift
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _e = new THREE.Euler();
  private _c = new THREE.Color();
  constructor(private game: Game) {
    (game as any).forkliftFrenzy = this;
    this.group.name = 'forklift-frenzy';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildYard();
    this.buildCarriedMast();
    this.buildCrates();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group, visible: false });
    this.spawnSpotter();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'forklift-frenzy', name: 'FORKLIFT', glyph: 'F', bg: '#d8641e',
        rows: () => this.disposed ? [] : [
          { t: 'Forklift Frenzy', s: this.live ? `Load ${this.idx + 1}/4 - ${this.carrying ? 'sway settled? stack it' : 'lift the blipped pallet'}` : '08:00-19:00, 4 loads, calm hands pay', c: '#ffd23f' },
          { t: 'Start a frenzy', s: this.live ? 'Frenzy live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startFromOffer() },
        ],
      });
    } catch { /* phone optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endFrenzy(false, 'You went down'); });
  }
  private buildYard() {
    const parts: THREE.BufferGeometry[] = [];
    const YZ = CZ - 32; // yard centre (docks block, south of the home ring)
    const gy = sampleH(CX, YZ);
    parts.push(part(new THREE.BoxGeometry(52, 0.08, 44), CX, gy + 0.04, YZ, 0, 0, 0, 0x6a6e72));
    parts.push(part(new THREE.BoxGeometry(52, 0.02, 0.5), CX, gy + 0.09, YZ + 22, 0, 0, 0, 0xd8b020)); // yard edge stripes
    parts.push(part(new THREE.BoxGeometry(52, 0.02, 0.5), CX, gy + 0.09, YZ - 22, 0, 0, 0, 0xd8b020));
    parts.push(part(new THREE.BoxGeometry(10, 0.1, 2.4), CX - 6, gy + 0.1, YZ + 8, 0, 0, 0, 0xd8b020));
    parts.push(part(new THREE.BoxGeometry(10, 0.1, 2.4), CX + 6, gy + 0.1, YZ + 8, 0, 0, 0, 0xd8b020));
    for (const r of RACKS) {
      for (const dx of [-2.4, 2.4]) parts.push(part(new THREE.BoxGeometry(0.35, 4.6, 0.35), r.x + dx, gy + 2.3, r.z - 1.4, 0, 0, 0, 0x39424a));
      parts.push(part(new THREE.BoxGeometry(5.6, 0.45, 0.4), r.x, gy + 2.55, r.z - 1.4, 0, 0, 0, 0xb05018));
      parts.push(part(new THREE.BoxGeometry(5.6, 0.45, 0.4), r.x, gy + 1.25, r.z - 1.4, 0, 0, 0, 0xb05018));
      parts.push(part(new THREE.BoxGeometry(5.6, 0.35, 0.35), r.x, gy + 4.35, r.z - 1.4, 0, 0, 0, 0x39424a));
      parts.push(part(new THREE.BoxGeometry(4.6, 0.14, 4.6), r.x, gy + 0.07, r.z, 0, 0, 0, 0x8a7a5e));
    }
    const fence = (x: number, z: number, len: number, alongX: boolean) => {
      const n = Math.max(2, Math.round(len / 3.4));
      for (let i = 0; i <= n; i++) {
        const t = -len / 2 + (i / n) * len;
        parts.push(part(new THREE.BoxGeometry(0.18, 2.1, 0.18), x + (alongX ? t : 0), gy + 1.05, z + (alongX ? 0 : t), 0, 0, 0, 0xd8b020));
      }
      parts.push(part(new THREE.BoxGeometry(alongX ? len : 0.14, 0.12, alongX ? 0.14 : len), x, gy + 2.0, z, 0, 0, 0, 0xd8b020));
      parts.push(part(new THREE.BoxGeometry(alongX ? len : 0.12, 0.1, alongX ? 0.12 : len), x, gy + 1.1, z, 0, 0, 0, 0x8a8f96));
    };
    fence(CX, YZ + 22, 52, true); fence(CX - 26, YZ, 44, false); fence(CX + 26, YZ, 44, false);
    fence(CX - 18, YZ - 22, 16, true); fence(CX + 18, YZ - 22, 16, true); // south, gate gap x -375..-363
    parts.push(part(new THREE.BoxGeometry(4.5, 3.2, 3.4), CX + 22, gy + 1.6, YZ + 10, 0, -0.2, 0, 0x4a5a68));
    parts.push(part(new THREE.BoxGeometry(5, 0.18, 3.8), CX + 22, gy + 3.3, YZ + 10, 0, -0.2, 0, 0x2a2c30));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
    props.add(this.group, 'floodlight', { x: CX - 24, z: YZ - 13, color: 0xffb050 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: YZ - 11.5, text: 'STACK', color: 0xff9a2a });
    props.add(this.group, 'crates', { x: CX + 22, z: YZ + 20, rotY: 0.3, color: 0xb07a3a });
    props.add(this.group, 'barrels', { x: CX - 24, z: YZ + 22, rotY: -0.4, color: 0xd8641e });
    props.add(this.group, 'pallets', { x: CX + 20, z: YZ + 8, rotY: 0.5, color: 0x8a6a3a });
    props.add(this.group, 'cones', { x: CX - 16, z: YZ + 24, rotY: Math.PI / 2, color: 0xd8641e });
    this.buildHeroForklift();
    this.buildShowYard();
  }

  /** S2967: static show centrepiece - yellow forklift with a 3 m crate stack on raised forks, loading ramp, yard sign. */
  private buildShowYard() {
    const X = -392, Z = -40; // free yard ground, checked with tools/near.mjs
    const gy = sampleH(X, Z);
    // Loading ramp beside the forklift: low end at z -34, rising north to a platform at z -44.
    const ramp: THREE.BufferGeometry[] = [];
    const slab = new THREE.BoxGeometry(4.2, 0.3, 10.5); slab.rotateX(0.14); slab.translate(X + 3.6, gy + 0.95, Z + 1.0);
    ramp.push(tint(slab.toNonIndexed(), 0x5a6066));
    ramp.push(part(new THREE.BoxGeometry(4.2, 1.3, 3.4), X + 3.6, gy + 0.65, Z - 4.6, 0, 0, 0, 0x6a6e72));
    ramp.push(part(new THREE.BoxGeometry(4.2, 0.18, 3.4), X + 3.6, gy + 1.38, Z - 4.6, 0, 0, 0, 0xd8b020));
    for (const sx of [1.65, 5.55]) for (let i = 0; i < 4; i++) ramp.push(part(new THREE.BoxGeometry(0.16, 0.7 + i * 0.45, 0.16), X + sx, gy + 0.5 + i * 0.45, Z + 4.2 - i * 2.6, 0, 0, 0, 0xd8641e));
    for (let i = 0; i < 4; i++) ramp.push(part(new THREE.BoxGeometry(4.2, 0.1, 0.35), X + 3.6, gy + 0.35 + i * 0.35, Z + 4.2 - i * 2.6, 0, 0, 0, 0x8a8f96));
    const rgeo = mergeGeometries(ramp, false);
    ramp.forEach((g) => g.dispose());
    if (rgeo) {
      const mesh = new THREE.Mesh(rgeo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = 'forklift-show-ramp'; mesh.castShadow = false; mesh.receiveShadow = true;
      this.group.add(mesh);
    }
    // Display forklift: body, mast and raised forks with a 3 m crate stack (3 x 1.0 m crates on a pallet).
    const g = new THREE.Group();
    const body = this.merged([
      { g: new THREE.BoxGeometry(1.7, 0.8, 3.6), hex: 0xd8b020, x: 0, y: 0.8, z: 0 },
      { g: new THREE.BoxGeometry(1.6, 1.1, 1.15), hex: 0x22262b, x: 0, y: 1.6, z: -1.1 },
      { g: new THREE.BoxGeometry(1.45, 0.95, 0.7), hex: 0xd8b020, x: 0, y: 1.55, z: -1.7 },
      { g: new THREE.BoxGeometry(1.15, 0.5, 0.95), hex: 0x10151a, x: 0, y: 1.2, z: -0.6 },
      { g: new THREE.BoxGeometry(1.25, 0.55, 0.55), hex: 0x9adfff, x: 0, y: 1.65, z: -0.45 },
      { g: new THREE.CylinderGeometry(0.48, 0.48, 0.34, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: -0.92, y: 0.48, z: 1.25 },
      { g: new THREE.CylinderGeometry(0.48, 0.48, 0.34, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: -0.92, y: 0.48, z: -1.25 },
      { g: new THREE.CylinderGeometry(0.48, 0.48, 0.34, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: 0.92, y: 0.48, z: 1.25 },
      { g: new THREE.CylinderGeometry(0.48, 0.48, 0.34, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: 0.92, y: 0.48, z: -1.25 },
      { g: new THREE.BoxGeometry(0.14, 4.6, 0.14), hex: 0x39424a, x: -0.8, y: 2.7, z: 2.0 },
      { g: new THREE.BoxGeometry(0.14, 4.6, 0.14), hex: 0x39424a, x: 0.8, y: 2.7, z: 2.0 },
      { g: new THREE.BoxGeometry(1.74, 0.14, 0.14), hex: 0x39424a, x: 0, y: 4.9, z: 2.0 },
      { g: new THREE.BoxGeometry(0.14, 0.14, 2.2), hex: 0x9aa2ab, x: -0.8, y: 1.55, z: 2.95 },
      { g: new THREE.BoxGeometry(0.14, 0.14, 2.2), hex: 0x9aa2ab, x: 0.8, y: 1.55, z: 2.95 },
      { g: new THREE.BoxGeometry(1.74, 0.12, 0.34), hex: 0x9aa2ab, x: 0, y: 1.62, z: 4.0 },
      { g: new THREE.BoxGeometry(1.8, 0.12, 1.6), hex: 0x8a6a3a, x: 0, y: 1.75, z: 3.95 },
      { g: new THREE.BoxGeometry(1.35, 1.0, 1.35), hex: 0xb07a3a, x: 0, y: 2.32, z: 3.95 },
      { g: new THREE.BoxGeometry(1.35, 1.0, 1.35), hex: 0x8a5a30, x: 0, y: 3.34, z: 3.95 },
      { g: new THREE.BoxGeometry(1.35, 1.0, 1.35), hex: 0xc08a48, x: 0, y: 4.36, z: 3.95 },
      { g: new THREE.BoxGeometry(1.4, 0.1, 1.4), hex: 0x6e4a24, x: 0, y: 4.92, z: 3.95 },
      { g: new THREE.BoxGeometry(1.35, 1.0, 1.35), hex: 0x6e8a3a, x: 0, y: 0.55, z: 5.6 },
    ]);
    if (body) g.add(body);
    g.position.set(X, gy, Z);
    g.rotation.y = Math.PI; // forks point north (-z), stack reads from the Show spot
    g.name = 'forklift-frenzy-show';
    this.group.add(g);
    // Yard sign: big sign board + neon, facing north toward the Show spot.
    props.add(this.group, 'sign', { x: X, z: Z - 6.5, rotY: Math.PI, text: 'FORKLIFT\nYARD', color: 0xd8641e });
    props.add(this.group, 'neon', { x: X, y: 4.2, z: Z - 6.4, rotY: Math.PI, text: 'STACK', color: 0xff9a2a });
    props.add(this.group, 'floodlight', { x: X + 5.5, z: Z - 5.5, color: 0xffb050 });
    props.add(this.group, 'cones', { x: X - 4.5, z: Z + 3.5, rotY: 0.4, color: 0xd8641e });
  }
  private buildHeroForklift() {
    const g = new THREE.Group();
    const body = this.merged([
      { g: new THREE.BoxGeometry(1.6, 0.75, 3.4), hex: 0xd8641e, x: 0, y: 0.75, z: 0 },
      { g: new THREE.BoxGeometry(1.5, 1.05, 1.1), hex: 0x22262b, x: 0, y: 1.5, z: -1.05 },
      { g: new THREE.BoxGeometry(1.35, 0.95, 0.7), hex: 0xd8641e, x: 0, y: 1.45, z: -1.62 },
      { g: new THREE.BoxGeometry(1.1, 0.45, 0.9), hex: 0x10151a, x: 0, y: 1.15, z: -0.55 },
      { g: new THREE.BoxGeometry(1.2, 0.5, 0.5), hex: 0x9adfff, x: 0, y: 1.55, z: -0.42 },
      { g: new THREE.BoxGeometry(0.08, 1.2, 0.08), hex: 0x22262b, x: -0.72, y: 2.05, z: -0.65 },
      { g: new THREE.BoxGeometry(0.08, 1.2, 0.08), hex: 0x22262b, x: 0.72, y: 2.05, z: -0.65 },
      { g: new THREE.BoxGeometry(1.52, 0.08, 0.08), hex: 0x22262b, x: 0, y: 2.62, z: -0.65 },
      { g: new THREE.BoxGeometry(0.45, 0.35, 0.45), hex: 0x22262b, x: 0, y: 1.05, z: -1.35 },
      { g: new THREE.CylinderGeometry(0.45, 0.45, 0.32, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: -0.88, y: 0.45, z: 1.15 },
      { g: new THREE.CylinderGeometry(0.45, 0.45, 0.32, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: -0.88, y: 0.45, z: -1.15 },
      { g: new THREE.CylinderGeometry(0.45, 0.45, 0.32, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: 0.88, y: 0.45, z: 1.15 },
      { g: new THREE.CylinderGeometry(0.45, 0.45, 0.32, 12).rotateZ(Math.PI / 2), hex: 0x101010, x: 0.88, y: 0.45, z: -1.15 },
      { g: new THREE.BoxGeometry(0.14, 4.2, 0.14), hex: 0x39424a, x: -0.78, y: 2.6, z: 1.95 },
      { g: new THREE.BoxGeometry(0.14, 4.2, 0.14), hex: 0x39424a, x: 0.78, y: 2.6, z: 1.95 },
      { g: new THREE.BoxGeometry(1.7, 0.14, 0.14), hex: 0x39424a, x: 0, y: 4.6, z: 1.95 },
      { g: new THREE.BoxGeometry(1.7, 0.14, 0.14), hex: 0x39424a, x: 0, y: 3.1, z: 1.95 },
      { g: new THREE.BoxGeometry(0.14, 0.14, 2.0), hex: 0x9aa2ab, x: -0.78, y: 0.62, z: 2.9 },
      { g: new THREE.BoxGeometry(0.14, 0.14, 2.0), hex: 0x9aa2ab, x: 0.78, y: 0.62, z: 2.9 },
      { g: new THREE.BoxGeometry(1.7, 0.12, 0.3), hex: 0x9aa2ab, x: 0, y: 0.85, z: 3.8 },
      { g: new THREE.BoxGeometry(0.22, 0.18, 0.22), hex: 0xffaa00, x: 0, y: 2.78, z: -0.65 },
    ]);
    if (body) g.add(body);
    g.position.set(CX - 2, sampleH(CX - 2, CZ - 23), CZ - 23);
    g.rotation.y = Math.PI / 2;
    g.name = 'forklift-frenzy-hero';
    this.group.add(g);
  }
  private merged(parts: { g: THREE.BufferGeometry; hex: number; x: number; y: number; z: number }[]): THREE.Mesh | null {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      const n = p.g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(p.hex);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      p.g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      p.g.translate(p.x, p.y, p.z);
      geos.push(p.g.toNonIndexed());
    }
    const geo = mergeGeometries(geos, false);
    geos.forEach((x) => x.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }
  private buildCarriedMast() {
    const mast = new THREE.Group();
    const rails = this.merged([
      { g: new THREE.BoxGeometry(0.14, 3.4, 0.14), hex: 0x39424a, x: -0.78, y: 1.7, z: 0 },
      { g: new THREE.BoxGeometry(0.14, 3.4, 0.14), hex: 0x39424a, x: 0.78, y: 1.7, z: 0 },
      { g: new THREE.BoxGeometry(1.7, 0.14, 0.14), hex: 0x39424a, x: 0, y: 3.3, z: 0 },
      { g: new THREE.BoxGeometry(0.14, 0.14, 1.9), hex: 0x9aa2ab, x: -0.78, y: 0.12, z: 0.85 },
      { g: new THREE.BoxGeometry(0.14, 0.14, 1.9), hex: 0x9aa2ab, x: 0.78, y: 0.12, z: 0.85 },
    ]);
    if (rails) mast.add(rails);
    const carriage = new THREE.Group();
    const load = this.merged([
      { g: new THREE.BoxGeometry(1.7, 0.12, 1.5), hex: 0x8a6a3a, x: 0, y: 0.06, z: 0.7 },
      { g: new THREE.BoxGeometry(1.4, 1.4, 1.4), hex: 0xb07a3a, x: 0, y: 0.82, z: 0.7 },
      { g: new THREE.BoxGeometry(1.45, 0.12, 1.45), hex: 0x6e4a24, x: 0, y: 1.56, z: 0.7 },
    ]);
    if (load) carriage.add(load);
    mast.add(carriage);
    mast.visible = false;
    mast.name = 'forklift-frenzy-carried-mast';
    this.group.add(mast);
    this.mast = mast; this.mastCarriage = carriage;
  }
  private buildCrates() {
    if (!inst.hasKind('forklift-crate')) {
      inst.defineKind('forklift-crate', new THREE.BoxGeometry(1.4, 1.4, 1.4), mats.std({ color: 0xb07a3a, roughness: 0.9 }));
    }
    this.crates = inst.batch('forklift-crate', PICKUPS.length * CRATES_PER_STACK, { owner: this.group });
    this.layoutCrates();
  }
  private layoutCrates() {
    this.crateBase.length = 0;
    for (const s of PICKUPS) {
      const y = sampleH(s.x, s.z);
      const spots = [[-0.75, -0.75, 0.7], [0.75, -0.75, 1.4], [-0.75, 0.75, 2.1], [0.75, 0.75, 2.8], [0, 0, 3.5]];
      for (let k = 0; k < CRATES_PER_STACK; k++) {
        this.crateBase.push({ x: s.x + spots[k][0], y: y + 0.7 + Math.floor(k / 4) * 1.45, z: s.z + spots[k][1], ry: spots[k][2] });
      }
    }
    this.refreshCrates();
  }
  private refreshCrates() {
    if (!this.crates) return;
    for (let i = 0; i < this.crateBase.length; i++) {
      const b = this.crateBase[i];
      const load = Math.floor(i / CRATES_PER_STACK);
      const done = this.live && load < this.idx;                 // stacked on its rack beam
      const carried = this.live && load === this.idx && this.carrying; // riding the mast instead
      const y = sampleH(RACKS[load].x, RACKS[load].z);
      this._e.set(0, b.ry, 0);
      this._q.setFromEuler(this._e);
      if (carried) this._m.makeScale(0, 0, 0);
      else if (done) this._m.compose(this._v.set(RACKS[load].x - 0.75 + (i % 2) * 1.5, y + 3.25 + Math.floor(i / 4) * 1.45, RACKS[load].z - 1.4), this._q, this._s);
      else this._m.compose(this._v.set(b.x, b.y, b.z), this._q, this._s);
      this.crates.setMatrixAt(i, this._m);
      this.crates.setColorAt(i, this._c.setHex(CRATE_COLORS[i % CRATE_COLORS.length]));
    }
  }
  private spawnSpotter() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(PICKUPS[0].x, sampleH(PICKUPS[0].x, PICKUPS[0].z), PICKUPS[0].z + 3);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.spotter = m;
  }
  private ensureTruck() {
    if (this.truckSpawned || this.disposed) return;
    this.truckSpawned = true;
    const kind = 'truck-flat' in VEHICLE_SPECS ? 'truck-flat' : ('truck' in VEHICLE_SPECS ? 'truck' : 'sedan');
    try {
      const y = sampleH(CX + 25, CZ - 23);
      this.truck = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 25, y + 0.9, CZ - 23), -0.45, 0xd8b020);
      if (this.truck) this.truck.input.handbrake = true;
    } catch { this.truck = null; }
  }
  private startFromOffer() {
    if (this.live || this.game.dead) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A RIDE', 'Get in a vehicle first - the load rides with you'); return; }
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 81) { this.game.hud.toast('FORKLIFT FRENZY', 'Drive to the home ring first'); return; }
    this.startFrenzy();
  }
  private startFrenzy() {
    if (this.live || this.game.dead || !this.game.player.vehicle) return;
    this.live = true; this.idx = 0; this.left = RUN; this.earned = 0;
    this.carrying = false; this.lift = 0; this.sway = 0; this.swayV = 0; this.swayAcc = 0;
    this.gustCd = GUST_EVERY; this.catchCd = 0;
    if (this.mast) this.mast.visible = false;
    this.layoutCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'forklift-frenzy', text: 'Forklift Frenzy: lift 4 pallets, carry slow, stack on the sway settle' });
    this.game.hud.toast('FORKLIFT FRENZY', 'Lift the blipped pallet, drive slow to the rack - stack only when the sway settles');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }
  private liftPallet() {
    if (!this.live || this.carrying || !this.game.player.vehicle) return;
    this.carrying = true; this.lift = 0; this.sway = 0; this.swayV = 0; this.swayAcc = 0;
    if (this.mast) this.mast.visible = true;
    this.refreshCrates();
    this.game.hud.toast(`PALLET ${this.idx + 1}/4 LIFTED`, 'Slow and steady - the sway settles when you do');
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_000.ogg', { volume: 0.45, position: new THREE.Vector3(PICKUPS[this.idx].x, 1, PICKUPS[this.idx].z) });
  }
  private stackPallet() {
    if (!this.live || !this.carrying || !this.game.player.vehicle) return;
    const r = RACKS[this.idx];
    const speed = Math.abs(this.game.player.vehicle.speed);
    if (Math.abs(this.sway) > SWAY_OK) {
      this.game.hud.toast('SWAY TOO HIGH', `Wait for the sway to settle - it is at ${Math.round(Math.abs(this.sway) * 100)}%`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(r.x, 1, r.z) });
      return;
    }
    if (speed > 3) { this.game.hud.toast('TOO FAST TO STACK', `Roll in under 3 m/s - you are at ${speed.toFixed(1)} m/s`); return; }
    const perfect = Math.abs(this.sway) <= SWAY_PERFECT;
    let pay: number = PAY.petty * (perfect ? 2 : 1);
    const wanted = (this.game as any).wanted?.level ?? 0;
    if (wanted > 0) pay = Math.round(pay * 1.25);
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'forklift frenzy: ' + r.name });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'forklift-frenzy', text: `${r.name}: pallet stacked` });
    this.game.hud.toast(perfect ? 'PERFECT STACK' : 'PALLET STACKED', `${r.name} - +${pay} dollars${perfect ? ' (near-zero sway, double)' : ''}${wanted > 0 ? ' - wanted bonus +25%' : ''}`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/collision_001.ogg', { volume: 0.5, position: new THREE.Vector3(r.x, 1, r.z) });
    this.carrying = false; this.sway = 0; this.swayV = 0;
    if (this.mast) this.mast.visible = false;
    this.idx++;
    if (this.idx >= RACKS.length) this.endFrenzy(true, 'All four pallets stacked');
    else this.refreshCrates();
  }
  private spill(reason: string) {
    if (!this.live || !this.carrying) return;
    this.carrying = false; this.sway = 0; this.swayV = 0; this.lift = 0;
    if (this.mast) this.mast.visible = false;
    this.left = Math.max(0, this.left - PENALTY);
    this.game.hud.toast('LOAD SPILLED', `${reason} - -${PENALTY} seconds, lift it again`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/collision_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.refreshCrates();
  }
  private endFrenzy(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    this.carrying = false;
    if (this.mast) this.mast.visible = false;
    this.targetRing.setVisible(false);
    if (done) {
      this.frenzies++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Forklift Frenzy complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'forklift-frenzy' });
      this.game.hud.toast('FRENZY COMPLETE', `All 4 pallets stacked - +${PAY.gig} dollars gig payout (kept ${this.earned} on the way)`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'forklift-frenzy' });
      this.game.hud.toast('FRENZY OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
    this.refreshCrates();
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private driveSpotter(dt: number) {
    const m = this.spotter;
    if (!m) return;
    const wp = PICKUPS[this.spotterWp % PICKUPS.length];
    const tx = wp.x + ((this.spotterWp % 2) ? 4 : -4), tz = wp.z + 3;
    const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1) {
      const step = Math.min(dist, 3.2 * dt);
      m.object.position.x += (dx / dist) * step;
      m.object.position.z += (dz / dist) * step;
      m.object.position.y = sampleH(m.object.position.x, m.object.position.z);
      m.object.rotation.y = Math.atan2(dx, dz);
      m.play('walk', 0.1);
    } else {
      this.spotterWp++;
      m.play('idle', 0.1);
    }
    m.update(dt);
  }
  /** 10 Hz sway integration - only while driving with a load on the mast. */
  private stepSway(d: number) {
    const v = this.game.player.vehicle;
    if (!this.carrying || !v) return;
    const speed = Math.abs(v.speed);
    const steer = v.input.steer || 0;
    this.swayV += (-this.sway * 8 - this.swayV * 1.1 + steer * speed * 0.4 + (speed > 8 ? (speed - 8) * 0.14 : 0) + Math.sin(this.game.time * 1.7) * 0.1) * d;
    this.sway += this.swayV * d;
    if (this.sway > 1.4) this.sway = 1.4; else if (this.sway < -1.4) this.sway = -1.4;
    if (Math.abs(this.sway) > 1) this.spill('the sway ran past full lock');
  }
  private placeMast() {
    const v = this.game.player.vehicle;
    if (!this.mast || !this.carrying || !v) return;
    const yaw = v.yaw;
    this.mast.position.set(v.position.x + Math.sin(yaw) * 3.1, 0, v.position.z + Math.cos(yaw) * 3.1);
    this.mast.rotation.set(0, yaw, 0);
    if (this.lift < 1) this.lift = Math.min(1, this.lift + 0.011); // ~1.2 s to full height at 60 fps
    this.mastCarriage.position.y = this.lift * 1.9;
    this.mastCarriage.rotation.z = -this.sway * 0.38;
    this.mastCarriage.rotation.x = this.sway * 0.12;
  }
  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    if (!near) { this.setHud(''); if (this.mast) this.mast.visible = false; return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 8 && hour < 19;
    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle && !this.game.dead;
    const atHome = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    if (!this.live) {
      this.ensureTruck();
      if (open && inVehicle && atHome) {
        (this.game as any).interact?.offer({ id: 'forklift-frenzy-start', x: CX, y: 1, z: CZ, r: 9, priority: 4, vehicleOk: true,
          label: `Start a forklift frenzy - lift 4 pallets, stack on the sway settle, finish pays ${PAY.gig} dollars`, act: () => this.startFrenzy() });
      } else if (!open && atHome && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({ id: 'forklift-frenzy-closed', x: CX, y: 1, z: CZ, r: 9, priority: 2,
          label: 'Forklift frenzy runs 08:00-19:00', act: () => this.game.hud.toast('YARD CLOSED', 'The frenzy runs 08:00-19:00 - come back in daylight') });
      }
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.driveSpotter(dt);
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endFrenzy(false, 'The 4 minutes ran out'); return; }
    if (!this.game.player.vehicle) { this.spill('you got out with the load on'); return; } // spill() guards !live / !carrying
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.carrying) {
      this.gustCd -= dt;
      if (this.gustCd <= 0) {
        this.gustCd = GUST_EVERY;
        this.swayV += (Math.random() < 0.5 ? -1 : 1) * 0.7;
        this.game.hud.toast('GUST!', 'Wind kicked the load - wait for the sway to settle');
      }
    }
    if (this.carrying) {
      this.swayAcc += dt;
      while (this.swayAcc >= 0.1) { this.swayAcc -= 0.1; this.stepSway(0.1); if (!this.carrying) break; }
      if (this.carrying) this.placeMast();
    } else if (this.mast) this.mast.visible = false;
    const target = this.carrying ? RACKS[this.idx] : PICKUPS[this.idx];
    this.blip.x = target.x; this.blip.z = target.z;
    this.game.frameBlips.push(this.blip);
    const stackable = this.carrying && Math.abs(this.sway) <= SWAY_OK && Math.abs(this.game.player.vehicle.speed) <= 3;
    this.targetRing.set(target.x, sampleH(target.x, target.z) + 0.06, target.z, 3 + Math.sin(this.game.time * 4) * 0.25);
    this.targetRing.setColor(this.carrying ? (stackable ? 0x3cdc5a : 0xffd23f) : 0xffd23f);
    this.targetRing.setVisible(true);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.driveSpotter(dt);
    if (this.carrying && this.spotter && this.catchCd <= 0 && Math.abs(this.game.player.vehicle.speed) > 4) {
      const dx = p.x - this.spotter.object.position.x, dz = p.z - this.spotter.object.position.z;
      if (dx * dx + dz * dz < 9) {
        this.catchCd = 5;
        this.left = Math.max(0, this.left - PENALTY);
        try { this.game.wanted?.addHeat?.(20); } catch { /* wanted optional */ }
        this.game.hud.toast('SPOTTER WAVED YOU OFF', `Fast past the spotter - -${PENALTY} seconds, +20 heat`);
      }
    }
    if (inVehicle) {
      if (!this.carrying) {
        const pk = PICKUPS[this.idx];
        if ((p.x - pk.x) ** 2 + (p.z - pk.z) ** 2 < 20.25) {
          (this.game as any).interact?.offer({ id: 'forklift-frenzy-lift', x: pk.x, y: 1, z: pk.z, r: 4.5, priority: 6, vehicleOk: true,
            label: `Lift ${pk.name} - then carry slow to the rack`, act: () => this.liftPallet() });
        }
      } else {
        const rk = RACKS[this.idx];
        if ((p.x - rk.x) ** 2 + (p.z - rk.z) ** 2 < 20.25) {
          (this.game as any).interact?.offer({ id: 'forklift-frenzy-stack', x: rk.x, y: 1, z: rk.z, r: 4.5, priority: 7, vehicleOk: true,
            label: Math.abs(this.sway) <= SWAY_OK ? `Stack at ${rk.name} - sway settled` : `Stack at ${rk.name} - wait for the sway to settle (${Math.round(Math.abs(this.sway) * 100)}%)`, act: () => this.stackPallet() });
        }
      }
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(this.carrying
      ? `LOAD ${this.idx + 1}/4 - sway ${Math.round(Math.abs(this.sway) * 100)}% (stack under ${Math.round(SWAY_OK * 100)}%) · ${mm}:${ss} · earned ${this.earned} dollars`
      : `LOAD ${this.idx + 1}/4 - lift the blipped pallet · ${mm}:${ss} · earned ${this.earned} dollars`);
  }
  busy(): boolean { return this.live; }
  debug() {
    return { active: this.live, visible: this.group.visible, stack: this.idx, left: +Math.max(0, this.left).toFixed(1),
      earned: this.earned, frenzies: this.frenzies, carrying: this.carrying, sway: +this.sway.toFixed(3), lift: +this.lift.toFixed(2) };
  }
  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.spotter) { this.group.remove(this.spotter.object); this.spotter = null; }
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* already gone */ }
    }
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.crates?.dispose();
    this.homeRing.remove();
    this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).forkliftFrenzy;
  }
}
