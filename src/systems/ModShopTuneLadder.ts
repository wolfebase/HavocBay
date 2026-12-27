/**
 * S847/S2689 - Mod Shop Tune Ladder: the lift is the scoreboard.
 * Open-front mod bay at -287, -123 (10:00-22:00). A vehicleOk interact.offer
 * starts a 3-minute tune at the two-post lift: 4 tunes in order (engine,
 * brakes, tyres, armour). Each fit raises the real display car one notch
 * on the lift and lights the next shelf of the parts wall; a lost jam
 * raises nothing. Hold to work 1 s to fit each for PAY.petty; fitting all
 * 4 pays PAY.job on top. A faulty part (35% per bay, at least one) jams -
 * hold to work 1 s to reseat it within 15 s or lose that bay. A show fit
 * (20% per bay, at least one) pays double. Tiers use ModShop's own table
 * and formulas - the ladder quotes those prices and applies the same
 * userData.mods / profile('garage') state ModShop reads. One vehicle,
 * one blip, skip on foot.
 * Show spot: -287,3,-107,18,-287,2.5,-123 (10 m south of the open front, looking north at the lift: display car raised on the two-post lift, parts wall on the back wall, lit MOD SHOP and TUNE LADDER signs, nothing between camera and front).
 * The static centrepiece at -299.5,-123 (car on a lift, tool wall, tyre stack, engine crane) is a second hero to the west.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -287, CZ = -123;
// Static Show centrepiece: its own two-post lift, 12.5 m west of the bay
// on free ground, open side facing west.
const DCX = -299.5, DCZ = -123, DLIFT_Y = 2.0;
const SHOW_X = -287, SHOW_Z = -107;
const NEAR = 300;
const RUN_SECONDS = 180;
const JAM_SECONDS = 15;
const OPEN_H = 10, CLOSE_H = 22;
const MAX_ENGINE = 4, MAX_SMALL = 3;
const LIFT_NOTCH = 0.55, LIFT_MAX = LIFT_NOTCH * 4;
const CAR_Y = 0.9; // spawned-car body height on the ground

// One lift, four tunes: the sequence is the scoreboard, not four stalls.
const BAYS = [
  { key: 'engine', name: 'ENGINE', color: 0xff4757, x: CX, z: CZ },
  { key: 'brakes', name: 'BRAKES', color: 0xffa502, x: CX, z: CZ },
  { key: 'tyres', name: 'TYRES', color: 0x2ed573, x: CX, z: CZ },
  { key: 'armour', name: 'ARMOUR', color: 0x1e90ff, x: CX, z: CZ },
] as const;
type BayKey = typeof BAYS[number]['key'];

interface ModState { engine: number; brakes: number; tyres: number; armour: number; glow: number; tint: number; plate: string; }
const emptyMods = (): ModState => ({ engine: 0, brakes: 0, tyres: 0, armour: 0, glow: -1, tint: 0, plate: '' });

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3); const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class ModShopTuneLadder implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  static spot = [-284, 2.6, -112.5, -287, 1.4, -123]; // close to the lift
  private group = new THREE.Group();
  private ring!: InstHandle;
  private jamMark!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#22d3ee', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private vehicle: Vehicle | null = null;
  private index = 0;
  private timeLeft = 0;
  private jammed = false;
  private jamT = 0;
  private fitted = 0;
  private lost = 0;
  private tunes = 0;
  private bays: { jam: boolean; show: boolean; done: boolean }[] = [];
  private modShopLive = false;
  private garageLive = false;
  private liftGroup = new THREE.Group();
  private liftY = 0;
  private liftTarget = 0;
  private liftApplied = -1;
  private shelfMats: THREE.MeshBasicMaterial[] = [];
  private displayCar: Vehicle | null = null;
  private showCar: Vehicle | null = null;
  private mechanic: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).modShopTuneLadder = this;
    this.group.name = 'mod-shop-tune-ladder';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildCentrepiece();
    this.spawnDisplayCar();
    this.spawnShowCar();
    this.liftY = 2.0; this.liftTarget = 2.0; this.applyLift(); // idle hero: car raised on the lift
    this.makeMechanic();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.4, color: 0xffc93c, owner: this.group, visible: false });
    this.jamMark = inst.add('cone', { x: CX, y: 1, z: CZ, scale: 1, color: 0xff4757, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-tune'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tune-ladder', name: 'TUNE LADDER', glyph: 'T', bg: '#8a6d1f',
        rows: () => [
          { t: 'Mod Shop Tune Ladder', s: this.active ? `Tune ${this.index + 1}/4 - car at ${Math.round(this.liftY / LIFT_NOTCH)}/4 notches - ${Math.ceil(this.timeLeft)}s left` : `10:00-22:00, 4 tunes raise the lift car, finish pays ${PAY.job} dollars`, c: '#ffe08a' },
          { t: 'Start a tune', s: this.active ? 'Tune live' : `Each tune ${PAY.petty} dollars, show fit double`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Open-front bay: back + side walls, roof, no front wall (drive-in).
    part(parts, new THREE.BoxGeometry(15, 0.2, 11), 0x565d66, CX, 0.1, CZ);
    part(parts, new THREE.BoxGeometry(15, 5.6, 0.4), 0x3d4a57, CX, 2.8, CZ - 5.2);
    part(parts, new THREE.BoxGeometry(0.4, 5.6, 6), 0x44505e, CX - 7.3, 2.8, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(0.4, 5.6, 6), 0x44505e, CX + 7.3, 2.8, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(15.6, 0.25, 11.6), 0x22262b, CX, 5.7, CZ);
    part(parts, new THREE.BoxGeometry(15.6, 0.12, 0.3), 0x8a1f1f, CX, 5.55, CZ + 5.75); // dark-red roof edge
    for (let i = 0; i < 7; i++) part(parts, new THREE.BoxGeometry(0.18, 5.4, 0.15), 0x5a6a78, CX - 6 + i * 2, 2.7, CZ - 4.95); // back-wall ribs
    // Two-post lift posts (the moving platform is its own group below).
    part(parts, new THREE.BoxGeometry(0.4, 5.4, 0.4), 0x8a929a, CX - 2.8, 2.7, CZ);
    part(parts, new THREE.BoxGeometry(0.4, 5.4, 0.4), 0x8a929a, CX + 2.8, 2.7, CZ);
    part(parts, new THREE.BoxGeometry(0.55, 0.35, 0.55), 0xffc93c, CX - 2.8, 0.18, CZ);
    part(parts, new THREE.BoxGeometry(0.55, 0.35, 0.55), 0xffc93c, CX + 2.8, 0.18, CZ);
    // Height ruler on the right post: five notches, ground to roof.
    part(parts, new THREE.BoxGeometry(0.12, 4.4, 0.12), 0xffc93c, CX + 3.35, 2.4, CZ);
    for (let i = 0; i <= 4; i++) part(parts, new THREE.BoxGeometry(0.7, 0.12, 0.12), i === 0 ? 0x888888 : BAYS[i - 1].color, CX + 3.35, 0.4 + i * LIFT_NOTCH, CZ);
    // Parts wall: four shelves on the back wall, one per tune.
    for (let i = 0; i < BAYS.length; i++) {
      const y = 1.25 + i * 0.95, col = BAYS[i].color;
      part(parts, new THREE.BoxGeometry(6.6, 0.12, 0.85), 0x6b4a28, CX - 3.4, y, CZ - 4.8);
      part(parts, new THREE.BoxGeometry(6.6, 0.1, 0.1), 0x3a3f46, CX - 3.4, y + 0.55, CZ - 4.45); // shelf rail
      if (i === 0) { // engine: cans + block
        part(parts, new THREE.BoxGeometry(1.1, 0.7, 0.7), 0x9aa4ae, CX - 5.6, y + 0.42, CZ - 4.8);
        part(parts, new THREE.CylinderGeometry(0.22, 0.22, 0.5, 10), col, CX - 4.4, y + 0.31, CZ - 4.8);
        part(parts, new THREE.CylinderGeometry(0.22, 0.22, 0.5, 10), 0xd8dde2, CX - 3.9, y + 0.31, CZ - 4.8);
      } else if (i === 1) { // brakes: discs
        part(parts, new THREE.CylinderGeometry(0.32, 0.32, 0.12, 14).rotateX(Math.PI / 2), col, CX - 5.4, y + 0.38, CZ - 4.8);
        part(parts, new THREE.CylinderGeometry(0.32, 0.32, 0.12, 14).rotateX(Math.PI / 2), 0xd8dde2, CX - 4.6, y + 0.38, CZ - 4.8);
        part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.5), 0x8a929a, CX - 3.6, y + 0.26, CZ - 4.8);
      } else if (i === 2) { // tyres: stack
        for (let k = 0; k < 3; k++) part(parts, new THREE.CylinderGeometry(0.38, 0.38, 0.22, 12), k % 2 ? 0x151515 : 0x2a2a2a, CX - 5.2, y + 0.17 + k * 0.24, CZ - 4.8);
        part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.5), col, CX - 3.8, y + 0.26, CZ - 4.8);
      } else { // armour: plates
        part(parts, new THREE.BoxGeometry(1.1, 0.7, 0.15), col, CX - 5.5, y + 0.41, CZ - 4.8);
        part(parts, new THREE.BoxGeometry(1.1, 0.7, 0.15), 0x9aa4ae, CX - 4.3, y + 0.41, CZ - 4.8);
        part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.5), 0x8a929a, CX - 3.1, y + 0.26, CZ - 4.8);
      }
      // One lit strip per shelf: dim until its tune is fitted.
      const stripMat = mats.uniqueBasic({ color: 0x2a2f36 });
      this.shelfMats.push(stripMat);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(6.6, 0.12, 0.08), stripMat);
      strip.position.set(CX - 3.4, y + 0.06, CZ - 4.34); strip.castShadow = false;
      this.group.add(strip);
    }
    // Creeper board under the mechanic.
    const creeper = new THREE.BoxGeometry(1.7, 0.12, 0.75);
    creeper.rotateY(-0.5);
    part(parts, creeper, 0xc23b2e, CX + 3.6, 0.07, CZ + 2.4);
    part(parts, new THREE.BoxGeometry(1.6, 1.1, 0.6), 0x7a4a28, CX + 6.2, 0.55, CZ - 3.4); // tool cabinet
    part(parts, new THREE.BoxGeometry(1.6, 1.1, 0.6), 0x3f6b52, CX - 6.2, 0.55, CZ - 3.4);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 }));
      mesh.name = 'mod-bay'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Moving lift platform (rails, arms, pads). Only its y changes, and only on a tune.
    const lp: THREE.BufferGeometry[] = [];
    part(lp, new THREE.BoxGeometry(0.32, 0.16, 4.8), 0x8a929a, CX - 1.25, 0.08, CZ);
    part(lp, new THREE.BoxGeometry(0.32, 0.16, 4.8), 0x8a929a, CX + 1.25, 0.08, CZ);
    part(lp, new THREE.BoxGeometry(3.1, 0.2, 0.45), 0xffc93c, CX, 0.16, CZ - 1.7);
    part(lp, new THREE.BoxGeometry(3.1, 0.2, 0.45), 0xffc93c, CX, 0.16, CZ + 1.7);
    part(lp, new THREE.BoxGeometry(0.55, 0.2, 0.55), 0x2f6f6a, CX - 1.25, 0.28, CZ - 1.7);
    part(lp, new THREE.BoxGeometry(0.55, 0.2, 0.55), 0x2f6f6a, CX - 1.25, 0.28, CZ + 1.7);
    part(lp, new THREE.BoxGeometry(0.55, 0.2, 0.55), 0x2f6f6a, CX + 1.25, 0.28, CZ - 1.7);
    part(lp, new THREE.BoxGeometry(0.55, 0.2, 0.55), 0x2f6f6a, CX + 1.25, 0.28, CZ + 1.7);
    const lgeo = mergeGeometries(lp, false);
    lp.forEach((g) => g.dispose());
    if (lgeo) {
      const m = new THREE.Mesh(lgeo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.4 }));
      m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
      this.liftGroup.add(m);
    }
    this.liftGroup.name = 'tune-lift';
    this.group.add(this.liftGroup);
    // Dressing: neon sign on the back wall, lamps and props outside the open front.
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ + 5.9, text: 'MOD SHOP', color: 0x22d3ee }); // front-centre lit sign, read from the Show spot
    props.add(this.group, 'neon', { x: CX, y: 6.15, z: CZ + 5.8, text: 'TUNE LADDER', color: 0xd43a2f }); // roof sign
    props.add(this.group, 'neon', { x: CX, y: 4.75, z: CZ - 4.9, text: 'TUNE', color: 0xffc93c });
    props.add(this.group, 'sign', { x: CX + 5.6, z: CZ + 5.2, rotY: 0, text: 'MOD SHOP', color: 0x22d3ee });
    props.add(this.group, 'lamp', { x: CX - 8.4, z: CZ + 3.5, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 8.4, z: CZ - 3.5, rotY: -Math.PI / 2, color: 0x22d3ee });
    props.add(this.group, 'tyres', { x: CX - 5.4, z: CZ + 5.6, rotY: 0.3, color: 0xd8322a });
    props.add(this.group, 'crates', { x: CX + 5.4, z: CZ + 5.6, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 6.6, z: CZ + 1.2, rotY: 0.2, color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: CX - 6.5, z: CZ + 7.2, rotY: Math.PI / 2, color: 0xff6a2a }); // off the camera-to-lift axis
  }

  private spawnDisplayCar() {
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, CAR_Y, CZ), 0, 0xffc93c);
      car.input.handbrake = true; car.input.throttle = 0; car.input.steer = 0;
      (car as any).noFar = true; // FarCars must not promote it back to Dynamic and drop it
      car.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.displayCar = car;
    } catch { this.displayCar = null; /* bay still works, lift just has no car */ }
  }

  /** Big static hero for the Show spot: two-post lift 2 m up, tool wall, tyre stack, engine crane, lit sign. One merged mesh. */
  private buildCentrepiece() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(9, 0.25, 7), 0x3a3f46, DCX, 0.12, DCZ); // pad
    part(parts, new THREE.BoxGeometry(9, 0.06, 0.3), 0x8a1f1f, DCX, 0.28, DCZ - 3.3);
    part(parts, new THREE.BoxGeometry(9, 0.06, 0.3), 0x8a1f1f, DCX, 0.28, DCZ + 3.3);
    for (const s of [-1, 1]) { // two-post lift
      part(parts, new THREE.BoxGeometry(0.4, 4.4, 0.4), 0x8a929a, DCX + s * 2.8, 2.2, DCZ);
      part(parts, new THREE.BoxGeometry(0.7, 0.3, 0.7), 0xffc93c, DCX + s * 2.8, 0.15, DCZ);
    }
    part(parts, new THREE.BoxGeometry(6.2, 0.35, 0.35), 0xffc93c, DCX, 4.35, DCZ); // crossbeam
    part(parts, new THREE.BoxGeometry(0.32, 0.16, 4.8), 0x8a929a, DCX - 1.25, DLIFT_Y + 0.08, DCZ); // rails at 2 m
    part(parts, new THREE.BoxGeometry(0.32, 0.16, 4.8), 0x8a929a, DCX + 1.25, DLIFT_Y + 0.08, DCZ);
    part(parts, new THREE.BoxGeometry(3.1, 0.2, 0.45), 0xffc93c, DCX, DLIFT_Y + 0.16, DCZ - 1.7);
    part(parts, new THREE.BoxGeometry(3.1, 0.2, 0.45), 0xffc93c, DCX, DLIFT_Y + 0.16, DCZ + 1.7);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      part(parts, new THREE.BoxGeometry(0.55, 0.2, 0.55), 0x2f6f6a, DCX + sx * 1.25, DLIFT_Y + 0.3, DCZ + sz * 1.7);
    // Tool wall behind the lift (east side, backdrop from the Show spot).
    part(parts, new THREE.BoxGeometry(0.18, 3.4, 5.6), 0x39424a, DCX + 3.9, 1.7, DCZ);
    for (const y of [1.0, 2.0, 2.9]) part(parts, new THREE.BoxGeometry(0.3, 0.1, 5.2), 0x7a5a32, DCX + 3.85, y, DCZ);
    const tools: [number, number, number][] = [[1.35, -2.2, 0xff4757], [1.35, -1.4, 0xffa502], [1.35, -0.6, 0x2ed573], [1.35, 0.3, 0x1e90ff], [2.35, -1.8, 0xd8dde2], [2.35, -0.9, 0xffc93c], [2.35, 0.2, 0x9aa4ae], [2.35, 1.1, 0xff4757]];
    for (const [y, z, c] of tools) part(parts, new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8).rotateZ(Math.PI / 2), c, DCX + 3.7, y, DCZ + z);
    part(parts, new THREE.BoxGeometry(0.9, 0.6, 0.6), 0x9aa4ae, DCX + 3.7, 2.65, DCZ - 2.3); // spare block on top shelf
    // Tyre stack, west corner.
    for (let k = 0; k < 4; k++) part(parts, new THREE.CylinderGeometry(0.42, 0.42, 0.28, 12), k % 2 ? 0x151515 : 0x2a2a2a, DCX - 4.6, 0.14 + k * 0.3, DCZ - 3.2);
    part(parts, new THREE.CylinderGeometry(0.3, 0.3, 0.28, 12), 0xd8322a, DCX - 4.6, 0.14 + 4 * 0.3, DCZ - 3.2);
    // Engine crane with a hanging engine, west side.
    part(parts, new THREE.BoxGeometry(0.9, 0.25, 0.9), 0x555d66, DCX - 4.4, 0.12, DCZ + 3.2);
    part(parts, new THREE.BoxGeometry(0.25, 3.2, 0.25), 0x8a929a, DCX - 4.4, 1.6, DCZ + 3.2);
    part(parts, new THREE.BoxGeometry(3.4, 0.22, 0.22), 0xffa502, DCX - 3.2, 3.15, DCZ + 3.2);
    part(parts, new THREE.BoxGeometry(0.06, 1.4, 0.06), 0xd8dde2, DCX - 2.0, 2.45, DCZ + 3.2);
    part(parts, new THREE.BoxGeometry(0.3, 0.35, 0.3), 0xffc93c, DCX - 2.0, 1.6, DCZ + 3.2);
    part(parts, new THREE.BoxGeometry(0.9, 0.7, 0.7), 0x9aa4ae, DCX - 2.0, 1.05, DCZ + 3.2);
    part(parts, new THREE.BoxGeometry(0.95, 0.12, 0.75), 0xff3344, DCX - 2.0, 1.46, DCZ + 3.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
      mesh.name = 'mod-shop-centrepiece'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'lamp', { x: DCX - 4.2, z: DCZ + 1.2, color: 0xffd23f });
  }

  private spawnShowCar() {
    try {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const car = this.game.spawnVehicle(kind, new THREE.Vector3(DCX, CAR_Y + DLIFT_Y, DCZ), 0, 0x22d3ee);
      car.input.handbrake = true; car.input.throttle = 0; car.input.steer = 0;
      (car as any).noFar = true;
      car.body.setBodyType(RAPIER.RigidBodyType.Fixed, true);
      car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.showCar = car;
    } catch { this.showCar = null; }
  }

  private makeMechanic() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(CX + 3.6, 0.12, CZ + 2.4);
      m.object.rotation.y = Math.PI; // faces the lift
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.mechanic = m;
    } catch { this.mechanic = null; }
  }

  /** Light (or dim) one parts-wall shelf. */
  private setShelf(i: number, lit: boolean) {
    const mat = this.shelfMats[i]; if (!mat) return;
    mat.color.setHex(lit ? BAYS[i].color : 0x2a2f36);
  }

  /** Move the lift platform and its car to liftY; called only when liftY actually changed. */
  private applyLift() {
    if (Math.abs(this.liftY - this.liftApplied) < 0.004) return;
    this.liftApplied = this.liftY;
    this.liftGroup.position.y = this.liftY;
    const car = this.displayCar;
    if (car && !car.destroyed && car.body.isValid()) {
      try {
        car.body.setTranslation({ x: CX, y: CAR_Y + this.liftY, z: CZ }, true);
        car.body.setLinvel({ x: 0, y: 0, z: 0 }, false);
      } catch { /* body gone */ }
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private consult() {
    try {
      const ms = this.game.feature<{ debug?: () => unknown }>('ModShop');
      this.modShopLive = !!ms && typeof ms.debug === 'function';
      this.garageLive = !!this.game.feature('Garage');
    } catch { this.modShopLive = false; this.garageLive = false; }
  }

  /** ModShop's own next-tier price for a bay, from its rows() table. */
  private modShopPrice(key: BayKey, mods: ModState): number {
    const lvl = mods[key];
    return key === 'engine' ? PAY.score * (lvl + 1) : PAY.job * (lvl + 1);
  }

  private modsOf(v: Vehicle): ModState {
    const saved = (this.game as any).profile?.get?.('garage', v.kind, null) as ModState | null;
    if (saved && typeof saved.engine === 'number') return { ...emptyMods(), ...saved };
    const live = v.userData.mods as ModState | undefined;
    return live ? { ...live } : emptyMods();
  }

  /** Apply one fitted tier with ModShop's formulas, preserving all other mods. */
  private applyTier(v: Vehicle, key: BayKey) {
    const s = this.modsOf(v);
    const max = key === 'engine' ? MAX_ENGINE : MAX_SMALL;
    if (s[key] >= max) return s;
    s[key]++;
    if (key === 'engine') {
      if (v.userData.basePower === undefined) v.userData.basePower = (v as any).powerScale ?? 1;
      (v as any).powerScale = v.userData.basePower * Math.pow(1.08, s.engine);
    } else if (key === 'tyres') {
      if (!v.userData.modSpec) { v.userData.modSpec = { ...v.spec }; v.userData.baseGrip = v.spec.grip; v.spec = v.userData.modSpec; }
      v.spec.grip = v.userData.baseGrip * Math.pow(1.05, s.tyres);
    } else if (key === 'armour') {
      const maxHp = 100 * Math.pow(1.15, s.armour);
      const prev = (v.userData.mods as ModState | undefined)?.armour ?? 0;
      (v as any).armourMax = maxHp;
      if (s.armour > prev) v.health = Math.min(maxHp, Math.max(v.health, 0) * Math.pow(1.15, s.armour - prev));
    }
    // brakes: ModShop.fixedUpdate reads userData.mods.brakes for the brake impulse.
    v.userData.mods = { ...s };
    try { (this.game as any).profile?.set?.('garage', v.kind, { ...s }); } catch { /* profile optional */ }
    return s;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    const v = this.game.player.vehicle;
    if (!v || v.driver !== 'player' || v.destroyed) { this.game.hud.toast('TUNE LADDER', 'Drive your car to the lift first'); return; }
    if (Math.abs(v.speed) * 3.6 >= 8) { this.game.hud.toast('TUNE LADDER', 'Park up first - under 8 km/h'); return; }
    if (Math.hypot(v.position.x - CX, v.position.z - CZ) > 9) { this.game.hud.toast('TUNE LADDER', 'Go to the mod shop lift first'); return; }
    if (!this.openHours()) { this.game.hud.toast('TUNE LADDER CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('SHORT ON CASH', `need ${PAY.petty} dollars per bay`); return; }
    this.consult();
    this.vehicle = v;
    this.bays = BAYS.map(() => ({ jam: Math.random() < 0.35, show: Math.random() < 0.2, done: false }));
    if (!this.bays.some((b) => b.jam)) this.bays[Math.floor(Math.random() * BAYS.length)].jam = true;
    if (!this.bays.some((b) => b.show)) { let i = Math.floor(Math.random() * BAYS.length); if (this.bays[i].jam) i = (i + 1) % BAYS.length; this.bays[i].show = true; }
    this.index = 0; this.fitted = 0; this.lost = 0; this.timeLeft = RUN_SECONDS;
    this.active = true; this.jammed = false; this.jamT = 0;
    this.liftTarget = 0; this.liftY = 0; this.liftApplied = -1;
    for (let i = 0; i < BAYS.length; i++) this.setShelf(i, false);
    this.applyLift();
    this.game.bus.emit('mission', { kind: 'start', id: 'mod-shop-tune-ladder', text: 'Tune 4 lifts: engine, brakes, tyres, armour' });
    this.game.hud.toast('TUNE LADDER', `Car on the lift - 4 tunes raise it to the roof, each ${PAY.petty} dollars, finish ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showBay();
  }

  private showBay() {
    const b = this.bays[this.index]; const bay = BAYS[this.index];
    if (!b || !bay) return;
    this.jammed = b.jam && !b.done;
    this.jamT = JAM_SECONDS;
    this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.jammed ? '#ff9a3a' : b.show ? '#ffd23f' : '#22d3ee'; this.blip.size = 10;
    this.ring.set(CX, 0.06, CZ, 3.4 + Math.sin(this.game.time * 4) * 0.15); this.ring.setColor(bay.color); this.ring.setVisible(true);
    this.jamMark.set(CX, 1 + Math.sin(this.game.time * 5) * 0.15, CZ, 1); this.jamMark.setVisible(this.jammed);
    if (this.jammed) this.game.hud.toast('FAULTY PART', `${bay.name} part jammed - reseat it fast or lose the tune`);
  }

  private reseat() {
    if (!this.active || !this.jammed) return;
    this.jammed = false;
    this.game.hud.toast('RESEATED', `${BAYS[this.index].name} part reseated - fit it now`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showBayFit();
  }

  private showBayFit() {
    const bay = BAYS[this.index];
    this.blip.color = this.bays[this.index].show ? '#ffd23f' : '#22d3ee';
    this.ring.set(CX, 0.06, CZ, 3.4); this.ring.setColor(bay.color); this.ring.setVisible(true);
    this.jamMark.setVisible(false);
  }

  private fit() {
    if (!this.active || !this.vehicle || this.jammed) return;
    const v = this.vehicle; if (v.destroyed || this.game.player.vehicle !== v) { this.end(false, 'You left the car'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('SHORT ON CASH', `need ${PAY.petty} dollars per bay`); this.end(false, 'Out of cash mid-tune'); return; }
    const bay = BAYS[this.index]; const st = this.bays[this.index];
    const before = this.modsOf(v);
    const mods = this.applyTier(v, bay.key);
    const maxed = mods[bay.key] === before[bay.key];
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: `tune ladder: ${bay.name.toLowerCase()}` });
    const pay = st.show ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `tune ladder: ${bay.name.toLowerCase()} fit` });
    this.game.shake = Math.max(this.game.shake, 0.03);
    this.fitted++; st.done = true;
    this.liftTarget = Math.min(LIFT_MAX, this.liftTarget + LIFT_NOTCH); // the scoreboard: one notch per tune
    this.setShelf(this.index, true);
    this.game.hud.toast(st.show ? `SHOW FIT - ${bay.name} PAID DOUBLE` : `${bay.name} FITTED - CAR UP A NOTCH`,
      maxed ? `already maxed L${mods[bay.key]} - shelf ${this.fitted}/4 lit - +${pay} dollars anyway` : `L${before[bay.key]} -> L${mods[bay.key]} (ModShop next: ${this.modShopPrice(bay.key, mods)} dollars) - shelf ${this.fitted}/4 lit - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    try { (this.game as any).fx?.emit?.('sparks', new THREE.Vector3(bay.x, 1, bay.z), { count: 14, intensity: 1 }); } catch { /* fx optional */ }
    this.advance();
  }

  private loseBay() {
    const st = this.bays[this.index];
    if (st) st.done = true;
    this.lost++;
    this.setShelf(this.index, false);
    this.game.hud.toast('TUNE LOST', `${BAYS[this.index].name} jammed part not reseated - lift stays down`);
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= BAYS.length) { this.finish(); return; }
    this.showBay();
  }

  private finish() {
    const all = this.fitted >= BAYS.length;
    if (all) {
      this.tunes++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tune ladder complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mod-shop-tune-ladder', text: `4 bays tuned - +${PAY.job} dollars` });
      this.game.hud.toast('TUNE COMPLETE!', `All 4 bays - finish bonus +${PAY.job} dollars - feel it on the road`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mod-shop-tune-ladder', text: `${this.fitted}/4 bays tuned, ${this.lost} lost` });
      this.game.hud.toast('TUNE OVER', `${this.fitted}/4 fitted, ${this.lost} lost - no finish bonus`);
    }
    this.end(true);
  }

  private end(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.vehicle = null; this.index = 0; this.jammed = false;
    this.ring.setVisible(false); this.jamMark.setVisible(false);
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'mod-shop-tune-ladder', text: why }); this.game.hud.toast('TUNE OVER', why); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    // Lift moves only between notches (on a tune), never idles.
    if (Math.abs(this.liftY - this.liftTarget) > 0.001) {
      this.liftY += Math.sign(this.liftTarget - this.liftY) * Math.min(Math.abs(this.liftTarget - this.liftY), 1.3 * dt);
      this.applyLift();
    }
    if (this.mechanic && camNear) this.mechanic.update(dt);
    if (!camNear && !this.active) return;

    if (!this.active) {
      const v = this.game.player.vehicle;
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffc93c' : '#888888'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && v && v.driver === 'player' && !v.destroyed && Math.abs(v.speed) * 3.6 < 8
        && Math.hypot(v.position.x - CX, v.position.z - CZ) < 9) {
        const mods = this.modsOf(v);
        const next = `engine L${mods.engine}/4 - ModShop next ${this.modShopPrice('engine', mods)} dollars`;
        (this.game as any).interact?.offer({
          id: 'mod-shop-tune-ladder-start', x: CX, y: 1, z: CZ, r: 9, priority: 4, vehicleOk: true,
          label: this.openHours()
            ? `Start tune ladder - 4 tunes raise the car on the lift, each ${PAY.petty} dollars, finish ${PAY.job} dollars (${next})`
            : 'Tune ladder closed - open 10:00-22:00',
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? `TUNE LADDER - lift car, 4 tunes: engine, brakes, tyres, armour - each ${PAY.petty} dollars, show fit double, finish ${PAY.job} dollars - tunes ${this.tunes}` : '');
      return;
    }

    // Active tune: stay parked at the lift, one offer, one blip.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the 3 minutes ran out'); return; }
    const v = this.vehicle;
    if (!v || v.destroyed || this.game.player.vehicle !== v || Math.abs(v.speed) > 1.2) { this.end(false, 'You left the car or drove off mid-tune'); return; }
    if (this.jammed) {
      this.jamT -= dt;
      if (this.jamT <= 0) { this.loseBay(); if (!this.active) return; }
    }
    const bay = BAYS[this.index]; const st = this.bays[this.index];
    if (!bay || !st) return;
    const near = Math.hypot(v.position.x - CX, v.position.z - CZ) < 9;
    this.game.frameBlips.push(this.blip);
    this.ring.set(CX, 0.06, CZ, 3.4 + Math.sin(this.game.time * 5) * 0.15); this.ring.setVisible(true);
    this.jamMark.set(CX, 1 + Math.sin(this.game.time * 6) * 0.15, CZ, 1); this.jamMark.setVisible(this.jammed);
    if (near && !this.game.dead) {
      if (this.jammed) {
        (this.game as any).interact?.offer({
          id: `tune-ladder-jam-${this.index}`, x: CX, y: 1.2, z: CZ, r: 7, priority: 6, hold: 1, vehicleOk: true,
          label: `Reseat jammed ${bay.name} part - hold to work - ${Math.ceil(this.jamT)}s or tune lost`,
          act: () => this.reseat(),
        });
      } else {
        const mods = this.modsOf(v);
        (this.game as any).interact?.offer({
          id: `tune-ladder-fit-${this.index}`, x: CX, y: 1.2, z: CZ, r: 7, priority: 6, hold: 1, vehicleOk: true,
          label: `Fit ${bay.name} ${this.index + 1}/4 - hold to work, +${st.show ? PAY.petty * 2 : PAY.petty} dollars${st.show ? ' (show fit double)' : ''} - raises the car - ModShop tier L${mods[bay.key]}/4`,
          act: () => this.fit(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.jammed
      ? `TUNE ${this.index + 1}/4 ${bay.name} - JAMMED - RESEAT - ${Math.ceil(this.jamT)}s - ${mins}:${String(secs).padStart(2, '0')} left - car at ${Math.round(this.liftY / LIFT_NOTCH)}/4 notches`
      : `TUNE ${this.index + 1}/4 ${bay.name} - FIT IT - ${mins}:${String(secs).padStart(2, '0')} left - car at ${Math.round(this.liftY / LIFT_NOTCH)}/4 notches, fitted ${this.fitted}, lost ${this.lost}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, bay: this.index, fitted: this.fitted, lost: this.lost,
      jammed: this.jammed, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      tunes: this.tunes, open: this.openHours(), modShopLive: this.modShopLive, garageLive: this.garageLive, x: CX, z: CZ,
      liftY: Math.round(this.liftY * 100) / 100, liftTarget: this.liftTarget,
      shelvesLit: this.shelfMats.filter((m) => m.color.getHex() === BAYS[0].color || m.color.getHex() === BAYS[1].color || m.color.getHex() === BAYS[2].color || m.color.getHex() === BAYS[3].color).length,
      displayCar: !!this.displayCar && !this.displayCar.destroyed, mechanic: !!this.mechanic,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.jamMark.remove(); } catch { /* already gone */ }
    if (this.displayCar && !this.displayCar.destroyed && this.game.player.vehicle !== this.displayCar) {
      try { this.game.removeVehicle(this.displayCar); } catch { /* gone */ }
    }
    this.displayCar = null;
    if (this.showCar && !this.showCar.destroyed && this.game.player.vehicle !== this.showCar) {
      try { this.game.removeVehicle(this.showCar); } catch { /* gone */ }
    }
    this.showCar = null;
    // Mechanic uses shared cached GLB geometry: detach it, do not dispose its meshes.
    if (this.mechanic) { this.group.remove(this.mechanic.object); this.mechanic = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.shelfMats) m.dispose();
    this.shelfMats.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).modShopTuneLadder;
  }
}
