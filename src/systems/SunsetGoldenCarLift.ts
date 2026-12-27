/**
 * S4294 - Sunset Golden Car Lift, easing rebuild.
 * The tide pull eases up then holds (yanks). A lifted car only lands clean
 * while the pull is still easing - land on the ease, never on the yank.
 * A yanked landing costs 10 s. Six clean landings in 150 s pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 369, CZ = 540;
const GY = -0.2; // Sunset Shore sand
const NEAR = 300;
const LIFT_S = 150;
const NEED = 6;
const TIDE_CYCLE = 11; // pull eases for 55% of this, then holds
const PIVOT_Y = 13.2, CABLE = 10.2;

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetGoldenCarLift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing!: InstHandle;
  private swing = new THREE.Group();
  private lampMat = mats.unique({ color: 0x12323a, emissive: 0x2fd8ff, emissiveIntensity: 1 });
  private lamp!: THREE.Mesh;
  private craneMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 });
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffb347', size: 9 };
  private car: Vehicle | null = null;
  private live = false;
  private lowering = false;
  private lowerT = 0;
  private timeLeft = 0;
  private sets = 0;
  private lean = 0;
  private leanV = 0;
  private leanX = 0;
  private tideT = 0;
  private landCd = 0;
  private landed = 0; // >0: clean landing dip, counts down from 1.2
  private easing = false;
  private pull = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetGoldenCarLift = this;
    this.group.name = 'sunset-golden-car-lift';
    this.runGroup.name = 'sunset-golden-car-lift-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildCrane();
    // The one rest sign: turquoise LIFT on the crane front (faces the Show spot, -z).
    props.add(this.group, 'neon', { x: CX, y: 3.1 + GY, z: CZ - 5.35, rotY: Math.PI, text: 'LIFT', color: 0x2fd8ff });
    this.restRing = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 2.5, color: 0x2fd8ff, owner: this.group });
    // Run-only dressing: at most 6 PropKit props in total (neon above + these 5).
    props.add(this.runGroup, 'lamp', { x: CX - 7.5, z: CZ + 4.5, color: 0xffd27a });
    props.add(this.runGroup, 'floodlight', { x: CX + 7.5, z: CZ + 4.5, rotY: Math.PI, color: 0xfff2cc });
    props.add(this.runGroup, 'cones', { x: CX + 6, z: CZ - 2, rotY: Math.PI / 2, color: 0xff6622 });
    props.add(this.runGroup, 'crates', { x: CX + 7.5, z: CZ - 5.5, rotY: Math.PI, color: 0xff6f61 });
    props.add(this.runGroup, 'barrier', { x: CX - 7, z: CZ - 2, rotY: Math.PI / 2, color: 0xff8a3c });
    // Swinging load: pivot at the top beam, cable + hook in one vertex-colour mesh.
    this.swing.position.set(CX, PIVOT_Y, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const cableGeo = new THREE.BoxGeometry(0.14, CABLE, 0.14).toNonIndexed();
    cableGeo.translate(0, -CABLE / 2, 0);
    parts.push(tint(cableGeo, 0x333a42));
    const hookGeo = new THREE.BoxGeometry(3.4, 0.25, 1.7).toNonIndexed();
    hookGeo.translate(0, -CABLE - 0.1, 0);
    parts.push(tint(hookGeo, 0xff6f61));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const cable = new THREE.Mesh(geo, this.craneMat);
      cable.castShadow = false;
      this.swing.add(cable);
    }
    // Front lamp: the one unique emissive material; pulses while the pull eases.
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10), this.lampMat);
    this.geos.push(this.lamp.geometry as THREE.SphereGeometry);
    this.lamp.position.set(CX, 4.6 + GY, CZ - 5.05);
    this.group.add(this.lamp);
    this.runGroup.add(this.swing);
    this.game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
  }

  private buildCrane() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) => {
      const t = g.toNonIndexed();
      if (rx) t.rotateX(rx); if (ry) t.rotateY(ry); if (rz) t.rotateZ(rz);
      t.translate(x, y, z); parts.push(tint(t, hex));
    };
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const front = sz < 0;
      add(new THREE.BoxGeometry(0.55, PIVOT_Y + 0.4, 0.55), CX + sx * 4.4, (PIVOT_Y + 0.4) / 2, CZ + sz * 4.4, front ? 0xff6f61 : 0x6e7c8c);
      add(new THREE.BoxGeometry(1.4, 0.35, 1.4), CX + sx * 4.4, 0.18, CZ + sz * 4.4, 0x4a4238);
      add(new THREE.BoxGeometry(1.1, 0.3, 0.3), CX + sx * 4.4, 0.85, CZ + sz * 4.4, front ? 0x2fd8ff : 0xffa62b);
    }
    add(new THREE.BoxGeometry(9.3, 0.45, 0.45), CX, PIVOT_Y + 0.35, CZ - 4.4, 0xff6f61);
    add(new THREE.BoxGeometry(9.3, 0.45, 0.45), CX, PIVOT_Y + 0.35, CZ + 4.4, 0x55606c);
    add(new THREE.BoxGeometry(0.45, 0.45, 9.3), CX - 4.4, PIVOT_Y + 0.35, CZ, 0x55606c);
    add(new THREE.BoxGeometry(0.45, 0.45, 9.3), CX + 4.4, PIVOT_Y + 0.35, CZ, 0x55606c);
    add(new THREE.BoxGeometry(0.3, 0.3, 9.4), CX, 8.5, CZ, 0x8a6a40, 0, 0, 0.62);
    add(new THREE.BoxGeometry(0.3, 0.3, 9.4), CX, 8.5, CZ, 0x8a6a40, 0, 0, -0.62);
    add(new THREE.BoxGeometry(9.4, 0.3, 0.3), CX, 8.5, CZ, 0x8a6a40, 0.62, 0, 0);
    add(new THREE.BoxGeometry(9.4, 0.3, 0.3), CX, 8.5, CZ, 0x8a6a40, -0.62, 0, 0);
    add(new THREE.CylinderGeometry(3.2, 3.6, 0.45, 20), CX, 0.35, CZ, 0x2e6f8e);
    add(new THREE.BoxGeometry(4.6, 2.4, 0.25), CX, 3.1, CZ - 4.9, 0xff6f61);
    // Landing dock under the sling: turquoise deck, coral edge, turquoise sling rail above.
    add(new THREE.BoxGeometry(5.4, 0.5, 4.2), CX, 0.25, CZ, 0x2f8f9e);
    add(new THREE.BoxGeometry(5.6, 0.18, 0.3), CX, 0.55, CZ - 2.1, 0xff6f61);
    add(new THREE.BoxGeometry(5.6, 0.18, 0.3), CX, 0.55, CZ + 2.1, 0xff6f61);
    add(new THREE.BoxGeometry(0.3, 0.18, 4.4), CX - 2.7, 0.55, CZ, 0xff6f61);
    add(new THREE.BoxGeometry(0.3, 0.18, 4.4), CX + 2.7, 0.55, CZ, 0xff6f61);
    add(new THREE.BoxGeometry(10.4, 0.32, 0.32), CX, PIVOT_Y + 1.1, CZ, 0x2fd8ff);
    add(new THREE.BoxGeometry(0.32, 0.32, 10.4), CX, PIVOT_Y + 1.1, CZ, 0x2fd8ff);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.craneMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.position.y = GY;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  start(force = false) {
    if (this.disposed || this.live || this.lowering) return;
    if (!force && !charge(this.game, PAY.petty, 'tide lift entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    let car: Vehicle | null = null;
    try { car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 1.7 + GY, CZ), 0, 0xffc93c); } catch { car = null; }
    if (!car) return;
    car.input.handbrake = true; car.input.throttle = 0; car.input.steer = 0;
    this.car = car;
    this.live = true; this.lowering = false;
    this.runGroup.visible = true; this.restRing.setVisible(false);
    this.timeLeft = LIFT_S; this.sets = 0;
    this.lean = 0; this.leanV = 0; this.leanX = 0; this.tideT = 0; this.landCd = 0; this.landed = 0;
    this.easing = false; this.pull = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-golden-car-lift', text: 'Easing landing: land the golden car only while the tide pull eases, 6 landings' });
    this.game.hud.toast('TIDE LIFT LIVE', 'Land the golden car only while the tide pull eases');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 2, CZ) });
  }

  stop() {
    if (!this.live && !this.lowering) return;
    this.live = false;
    this.lowering = true;
    this.lowerT = 0;
  }

  busy(): boolean { return this.live || this.lowering; }

  private endLift(won: boolean) {
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tide lift: six clean landings' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-golden-car-lift' });
      this.game.hud.toast('LIFT BANKED', `+${PAY.job} dollars - six clean landings`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-golden-car-lift' });
      this.game.hud.toast('LIFT ENDED', 'The tide drops the car back on the sand');
    }
    this.live = false;
    this.lowering = true;
    this.lowerT = 0;
  }

  private doLand() {
    if (!this.live || this.landCd > 0 || this.landed > 0) return;
    this.landCd = 1;
    if (this.easing && Math.abs(this.lean) < 0.4 && Math.abs(this.leanX) < 0.4) {
      this.sets++;
      this.landed = 1.2;
      this.lean = 0; this.leanV = 0; this.leanX = 0;
      this.game.hud.toast(`LANDED ${this.sets}/${NEED}`, this.sets === NEED ? 'Top landing - banking the lift!' : 'Clean landing on the ease');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.sets >= NEED) this.endLift(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.leanV += (Math.random() < 0.5 ? -1.1 : 1.1);
      this.game.hud.toast('YANKED LANDING!', 'It cost 10 seconds - land only while the pull eases');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
    }
  }

  private dropCar() {
    const car = this.car;
    this.car = null;
    if (!car || car.destroyed) return;
    if (this.game.player.vehicle === car) return;
    try {
      car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true;
      this.game.removeVehicle(car);
    } catch { /* already gone */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const pd2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const interact = (this.game as any).interact;

    if (this.live) {
      this.timeLeft -= d;
      this.landCd = Math.max(0, this.landCd - d);
      this.landed = Math.max(0, this.landed - d);
      this.tideT += d;
      // Pull eases up (ease-out) for 55% of the cycle, then holds at full yank.
      const t = (this.tideT % TIDE_CYCLE) / TIDE_CYCLE;
      this.pull = t < 0.55 ? 1 - (1 - t / 0.55) * (1 - t / 0.55) : 1;
      this.easing = t < 0.55 && this.pull > 0.15 && this.landed <= 0;
      if (this.easing) {
        // On the ease the sling settles: lean damps fast toward level.
        this.leanV += (-this.lean * 7 - this.leanV * 3.2) * d;
        this.leanX += (-this.leanX * 6 - Math.sin(this.game.time * 0.7 + 1.3) * 0.12) * d;
      } else {
        // Holding: the yank swings the load free.
        const drive = Math.sin(this.game.time * 0.9) * 0.9 + Math.sin(this.game.time * 2.3) * 0.35;
        this.leanV += (drive - this.lean * 1.6 - this.leanV * 0.45) * d;
        this.leanX += (Math.sin(this.game.time * 0.7 + 1.3) * 0.35 - this.leanX * 1.4) * d;
      }
      this.lean += this.leanV * d;
      this.lean = Math.max(-0.85, Math.min(0.85, this.lean));
      this.leanX = Math.max(-0.8, Math.min(0.8, this.leanX));
      this.swing.rotation.z = this.lean * 0.55;
      this.swing.rotation.x = this.leanX * 0.4;
      // Front lamp: the one unique emissive material - pulses turquoise on the ease, orange on the yank.
      this.lampMat.emissive.setHex(this.easing ? 0x2fd8ff : 0xff6f61);
      this.lampMat.emissiveIntensity = this.easing ? 2.2 + Math.sin(this.game.time * 9) * 0.9 : 0.6 + Math.sin(this.game.time * 3) * 0.2;
      if (pd2 < 49 && !this.game.player.vehicle && !this.game.dead) {
        interact?.offer({
          id: 'sunset-golden-land', x: CX, y: 2, z: CZ, r: 6, priority: 5,
          label: this.easing ? `LAND ON THE EASE - ${this.sets}/${NEED}` : `Land - yank holding, -10 seconds (${this.sets}/${NEED})`,
          act: () => this.doLand(),
        });
      }
      this.setHud(`LANDINGS ${this.sets}/${NEED} - ${Math.ceil(Math.max(0, this.timeLeft))}s - ${this.easing ? 'EASING - LAND NOW!' : 'Holding - wait for the ease'}`);
      if (this.timeLeft <= 0) this.endLift(false);
    } else if (this.lowering) {
      this.lowerT += d;
      this.lean *= 1 - d * 3; this.leanX *= 1 - d * 3;
      this.swing.rotation.z = this.lean * 0.55;
      if (this.lowerT > 1.2) {
        this.lowering = false;
        this.lean = 0; this.leanV = 0; this.leanX = 0;
        this.dropCar();
        this.runGroup.visible = false; this.restRing.setVisible(true);
        this.setHud('');
      }
    } else {
      this.runGroup.visible = false; this.restRing.setVisible(true);
      this.lampMat.emissive.setHex(0x2fd8ff);
      this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 2.5) * 0.5;
      if (pd2 < 36 && !this.game.player.vehicle && !this.game.dead) {
        interact?.offer({
          id: 'sunset-golden-start', x: CX, y: 1, z: CZ, r: 4, priority: 3,
          label: `Start tide lift - ${PAY.petty} dollars, 6 landings pay ${PAY.job}`,
          act: () => this.start(false),
        });
        this.setHud(`TIDE LIFT - tap to start, 6 landings pay ${PAY.job} dollars`);
      } else this.setHud('');
    }
    if (pd2 < 900) this.game.frameBlips.push(this.blip);
  }

  fixedUpdate(_dt: number) {
    if (!this.live && !this.lowering) return;
    const car = this.car;
    if (!car || car.destroyed || this.game.player.vehicle === car) return;
    try {
      car.input.throttle = 0; car.input.steer = 0; car.input.handbrake = true;
      // Car rides the sling: hook swings with the load, dock dip on a clean landing.
      const px = CX + Math.sin(this.lean * 0.55) * CABLE;
      const pz = CZ + Math.sin(this.leanX * 0.4) * CABLE;
      let py = (PIVOT_Y + GY) - Math.cos(this.lean * 0.55) * CABLE - 1.3;
      if (this.landed > 0) py = py + (GY + 0.9 - py) * (1 - this.landed / 1.2);
      _e.set(this.leanX * 0.35, 0, this.lean * 0.45);
      _q.setFromEuler(_e);
      car.body.setTranslation({ x: px, y: py, z: pz }, true);
      car.body.setRotation(_q, true);
      car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* car already gone */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.live || this.lowering,
      visible: this.group.visible,
      sets: this.sets,
      lean: Math.round(this.lean * 100) / 100,
      easing: this.easing,
      pull: Math.round(this.pull * 100) / 100,
      left: this.live ? Math.max(0, Math.ceil(this.timeLeft)) : 0,
      hasCar: this.car !== null && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.lowering = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.restRing.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    this.lastHud = '';
    delete (this.game as any).sunsetGoldenCarLift;
  }
}
