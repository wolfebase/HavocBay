/**
 * S4328 East Harvest Film Shoot (roll rebuild) at 2120, 630 (ground y 71.7,
 * flat level plot, countryside stone / rust / gold). The roll is the take:
 * a harvest cart runs back and forth on a rail past the timber set front,
 * and a take only counts while the cart is still rolling. Pay PAY.petty to
 * start a 150 s shoot, then tap the roll offer as the cart passes; acting
 * while the cart sits still costs 10 s. Six clean takes bank PAY.job.
 * At rest only the HARVEST neon and one 3 m ring are lit; the cart is parked.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 2120, CZ = 630, GY = 71.7;
const NEAR = 300;
const DUR = 150, NEED = 6;
const RAIL_HALF = 12; // cart travels CX-12 .. CX+12 along z 630
const LEG = 6, DWELL = 2.5, CYCLE = LEG * 2 + DWELL * 2; // 17 s: roll, pause, roll back, pause
const RUST = 0xb05028, GOLD = 0xd8a23a, TIMBER = 0x8a5a3a, DARK = 0x2b2f38;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class EastHarvestFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 56 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: GY + 0.05, z: CZ, scale: 3, color: 0x8a8fa0, owner: this.group });
  private cartGroup = new THREE.Group();
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc23a, emissiveIntensity: 0.15, roughness: 0.4 });
  private lamp: THREE.Mesh | null = null;
  private lampX = -1; // last front direction, for the lamp position
  private myGeos: THREE.BufferGeometry[] = [];
  private crew: CharacterModel[] = [];
  private parked: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private live = false;
  private startAt = 0;
  private takes = 0;
  private readyAt = 0;
  private hzAcc = 0;
  private cartX = CX - RAIL_HALF;
  private rolling = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).eastHarvestFilmShoot = this;
    this.group.name = 'east-harvest-film-shoot';
    this.group.add(this.liveGroup);
    this.liveGroup.visible = false;
    this.buildProps();
    this.buildSetFront();
    this.buildCameraAndRail();
    this.buildCart();
    this.buildCrew();
    this.spawnParkedCar();
    this.group.add(this.cartGroup);
    game.gfx.scene.add(this.group);
    this.placeCart(-1, false);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: the shoot still works */ }
  }

  private merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    return mesh;
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: GY + 3.55, z: 637.75, rotY: Math.PI, text: 'HARVEST', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 2131, z: 623, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: 2110, z: 623, color: 0xffe9a8 });
    props.add(this.group, 'stall', { x: 2111, z: 637, rotY: Math.PI, text: 'HARVEST', color: 0xd8a23a });
    props.add(this.group, 'cones', { x: 2129, z: 622.5, color: 0xd84a2a });
    props.add(this.group, 'barrier', { x: 2113, z: 622.5, rotY: 0.3, color: 0xd8a23a });
  }

  private buildSetFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    // Timber set front, 10 m wide, front facing -z (towards the show camera).
    add(new THREE.BoxGeometry(10, 3.3, 0.22), CX, GY + 1.65, 638.1, TIMBER);
    add(new THREE.BoxGeometry(10, 0.55, 0.3), CX, GY + 0.28, 638.1, 0x5e3c24);
    add(new THREE.BoxGeometry(10.3, 0.28, 0.42), CX, GY + 3.45, 638.1, GOLD);
    add(new THREE.BoxGeometry(10.3, 0.18, 0.4), CX, GY + 4.05, 638.1, RUST);
    add(new THREE.BoxGeometry(10, 0.1, 0.05), CX, GY + 3.0, 637.96, GOLD);
    for (const px of [CX - 4.8, CX, CX + 4.8]) {
      add(new THREE.BoxGeometry(0.34, 4.1, 0.4), px, GY + 2.05, 638.1, 0x6e452a);
      add(new THREE.BoxGeometry(0.42, 0.2, 0.46), px, GY + 4.12, 638.1, GOLD);
    }
    for (let i = 0; i < 4; i++) add(new THREE.BoxGeometry(0.14, 2.4, 0.06), CX - 3.4 + i * 2.25, GY + 1.65, 637.95, 0xc9922a);
    add(new THREE.BoxGeometry(9.4, 0.7, 0.05), CX, GY + 0.75, 637.95, 0x7aa832);
    const mesh = this.merged(parts);
    if (mesh) this.group.add(mesh);
  }

  private buildCameraAndRail() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    // Cart rail along x at z 630, sleepers every 2 m.
    add(new THREE.BoxGeometry(RAIL_HALF * 2 + 1, 0.16, 0.12), CX, GY + 0.08, CZ - 0.45, DARK);
    add(new THREE.BoxGeometry(RAIL_HALF * 2 + 1, 0.16, 0.12), CX, GY + 0.08, CZ + 0.45, DARK);
    for (let x = CX - RAIL_HALF; x <= CX + RAIL_HALF; x += 2)
      add(new THREE.BoxGeometry(0.35, 0.1, 1.35), x, GY + 0.03, CZ, 0x6e452a);
    // Film camera on a tripod, north of the rail, lens facing south (+z).
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = new THREE.CylinderGeometry(0.04, 0.05, 1.55, 8);
      leg.rotateX(0.38); leg.rotateY(a);
      const t = leg.toNonIndexed();
      t.translate(CX + Math.sin(a) * 0.42, GY + 0.68, 622 + Math.cos(a) * 0.42);
      parts.push(tint(t, DARK));
    }
    add(new THREE.BoxGeometry(0.72, 0.48, 0.6), CX, GY + 1.55, 622, 0x23262e);
    add(new THREE.BoxGeometry(0.78, 0.1, 0.66), CX, GY + 1.33, 622, 0x17191f);
    add(new THREE.BoxGeometry(0.3, 0.22, 0.3), CX - 0.1, GY + 1.9, 621.9, 0x2e333d);
    const lens = new THREE.CylinderGeometry(0.19, 0.23, 0.55, 18); lens.rotateX(Math.PI / 2);
    add(lens, CX, GY + 1.55, 622.55, 0x3a4150);
    const glass = new THREE.CylinderGeometry(0.13, 0.13, 0.05, 18); glass.rotateX(Math.PI / 2);
    add(glass, CX, GY + 1.55, 622.85, 0xffd23f);
    const mesh = this.merged(parts);
    if (mesh) this.group.add(mesh);
  }

  private buildCart() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(2.3, 0.45, 1.25), 0, 0.72, 0, RUST);
    add(new THREE.BoxGeometry(2.3, 0.3, 0.1), 0, 1.08, -0.58, GOLD);
    add(new THREE.BoxGeometry(2.3, 0.3, 0.1), 0, 1.08, 0.58, GOLD);
    add(new THREE.BoxGeometry(0.1, 0.3, 1.25), -1.15, 1.08, 0, DARK);
    add(new THREE.BoxGeometry(0.8, 0.55, 0.8), -0.55, 1.22, 0, 0xd8b98a);
    add(new THREE.BoxGeometry(0.8, 0.55, 0.8), 0.55, 1.22, 0, 0xc9a24a);
    add(new THREE.BoxGeometry(0.7, 0.18, 0.7), 0, 1.62, 0, 0x7aa832);
    for (const wx of [-0.8, 0.8]) for (const wz of [-0.55, 0.55]) {
      const wheel = new THREE.CylinderGeometry(0.36, 0.36, 0.14, 14); wheel.rotateX(Math.PI / 2);
      add(wheel, wx, 0.36, wz, DARK);
    }
    const mesh = this.merged(parts);
    if (mesh) this.cartGroup.add(mesh);
    const lampGeo = new THREE.BoxGeometry(0.22, 0.22, 0.16);
    this.myGeos.push(lampGeo);
    this.lamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.lamp.castShadow = false;
    this.cartGroup.add(this.lamp);
  }

  private buildCrew() {
    const spots: Array<[number, number, number]> = [
      [2116, 623, Math.PI], [2124, 623, Math.PI], [2115, 627, 0],
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('worker', i % 2 === 1, () => 0.53 + i * 0.19)); } catch { /* queued until ready */ }
      m.object.position.set(spots[i][0], GY, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* loading */ } } }).catch(() => {});
      this.liveGroup.add(m.object);
      this.crew.push(m);
    }
  }

  private spawnParkedCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      this.parked = this.game.spawnVehicle(kind, new THREE.Vector3(2136, GY + 0.9, 622), -Math.PI / 2, 0x8a3324);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  start() { this.startShoot(true); }
  stop() { if (this.live) this.endShoot(false); }
  busy() { return this.live; }

  private startShoot(free: boolean) {
    if (this.live || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'east harvest film shoot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the shoot`);
      return;
    }
    this.live = true;
    this.startAt = this.game.time;
    this.takes = 0;
    this.readyAt = 0;
    this.hzAcc = 0;
    this.liveGroup.visible = true;
    this.ring.setColor(0xffd23f);
    this.game.hud.toast('HARVEST SHOOT', 'Act only while the cart is rolling');
    this.game.bus.emit('mission', { kind: 'start', id: 'east-harvest-roll-take', text: 'Six rolling takes' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4 });
  }

  private endShoot(banked: boolean) {
    this.live = false;
    this.liveGroup.visible = false;
    this.ring.setColor(0x8a8fa0);
    this.placeCart(-1, false);
    this.setHud('');
    if (banked) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'east-harvest-roll-take' });
    } else if (this.takes > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'east-harvest-roll-take' });
    }
  }

  private actTake() {
    if (!this.live || this.disposed || this.game.time < this.readyAt) return;
    if (this.rolling) {
      this.readyAt = this.game.time + 1.2;
      this.takes++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.takes >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'east harvest roll take' });
        this.game.hud.toast('SHOOT BANKED', `Six clean takes - +${PAY.job} dollars`);
        this.endShoot(true);
      } else {
        this.game.hud.toast('CLEAN TAKE', `${this.takes}/${NEED} takes on the roll`);
      }
    } else {
      this.readyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('CART STOPPED', 'The cart is not rolling - 10 seconds off the set');
    }
  }

  /** Pure function of shoot time: roll east 6 s, pause, roll west 6 s, pause. */
  private cartPose(elapsed: number): { x: number; rolling: boolean; dir: number } {
    const phase = elapsed % CYCLE;
    if (phase < LEG) return { x: CX - RAIL_HALF + (phase / LEG) * RAIL_HALF * 2, rolling: true, dir: 1 };
    if (phase < LEG + DWELL) return { x: CX + RAIL_HALF, rolling: false, dir: 1 };
    if (phase < LEG * 2 + DWELL) return { x: CX + RAIL_HALF - ((phase - LEG - DWELL) / LEG) * RAIL_HALF * 2, rolling: true, dir: -1 };
    return { x: CX - RAIL_HALF, rolling: false, dir: -1 };
  }

  private placeCart(dir: number, rolling: boolean) {
    this.cartGroup.position.set(this.cartX, GY, CZ);
    if (dir !== 0 && dir !== this.lampX) {
      this.lampX = dir;
      if (this.lamp) this.lamp.position.set(dir * 1.2, 1.35, 0);
    }
    const want = rolling ? 2.2 : 0.15;
    if (Math.abs(this.lampMat.emissiveIntensity - want) > 0.05) this.lampMat.emissiveIntensity = want;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.group.visible = false; this.setHud('');
      if (this.live && this.game.time - this.startAt >= DUR) this.endShoot(false);
      return;
    }
    this.group.visible = true;
    if (this.live && this.game.time - this.startAt >= DUR) { this.endShoot(false); return; }
    const p = this.game.player.position;
    if (!this.live) {
      this.cartX = CX - RAIL_HALF; this.rolling = false; this.placeCart(-1, false);
      this.setHud('');
      if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function')
          inter.offer({ id: 'east-harvest-roll-take', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4,
            label: `Start HARVEST shoot - ${PAY.petty} dollars`, act: () => this.startShoot(false) });
      }
      return;
    }
    const pose = this.cartPose(this.game.time - this.startAt);
    this.cartX = pose.x; this.rolling = pose.rolling;
    this.placeCart(pose.dir, pose.rolling);
    for (const c of this.crew) c.update(dt);
    this.game.frameBlips.push(this.blip);
    this.hzAcc += dt;
    if (this.hzAcc >= 0.25) {
      this.hzAcc = 0;
      const left = Math.max(0, Math.ceil(DUR - (this.game.time - this.startAt)));
      if (this.game.time < this.readyAt) this.setHud(`CART STOPPED - ${Math.ceil(this.readyAt - this.game.time)}s off the set, ${this.takes}/${NEED} takes`);
      else if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625)
        this.setHud(this.rolling ? `CART ROLLING - act now, ${this.takes}/${NEED} takes, ${left}s` : `Cart stopped - wait for the roll, ${this.takes}/${NEED}, ${left}s`);
      else this.setHud('');
    }
    if (this.game.player.vehicle || this.game.dead) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    inter.offer({
      id: 'east-harvest-roll-take', x: this.cartX, y: GY + 1, z: CZ, r: 5, priority: 4,
      label: this.rolling ? `ROLL TAKE ${this.takes + 1}/${NEED} - cart rolling` : `ROLL TAKE ${this.takes + 1}/${NEED} - cart stopped`,
      act: () => this.actTake(),
    });
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      takes: this.takes,
      rolling: this.rolling,
      cartX: Math.round(this.cartX * 10) / 10,
      shootLeft: this.live ? Math.max(0, Math.round(DUR - (this.game.time - this.startAt))) : 0,
      crew: this.crew.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.parked && !this.parked.destroyed && this.game.player.vehicle !== this.parked) {
      try { this.game.removeVehicle(this.parked); } catch { /* already gone */ }
    }
    this.parked = null;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).eastHarvestFilmShoot;
  }
}
