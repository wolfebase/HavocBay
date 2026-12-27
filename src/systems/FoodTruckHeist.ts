import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 41, CZ = 164; // z=164 street reference only; all props sit on its south pavement
const SIGN_X = 41, SIGN_Z = 152; // at rest: only TRUCK sign + one ring, 12 m north of the street
const STAND_Z = 151; // stand platform centre: 9 m clear of the z=164 lanes
const TRUCK_X = 58, TRUCK_Z = 151; // parked east of the stand on the pavement, parallel to the street
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const WORK_R = 6;
const START_R = 8;
const SPOT_R = 3;
const SPOT_COST = 10;
const BURN_PERIOD = 30;
const BURN_LEN = 5;
const OPEN_H = 17, CLOSE_H = 23;
const COOLDOWN = 20;

const STOPS: readonly (readonly [number, number])[] = [
  [41, 176], [72, 178], [11.5, 142], [70.5, 120],
];
const VENDOR_WAYPOINTS: readonly (readonly [number, number])[] = [
  [TRUCK_X, TRUCK_Z], [41, 176], [72, 178], [11.5, 142], [70.5, 120],
];

export class FoodTruckHeist implements System {
  static anchor = { x: CX, z: STAND_Z, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private cones: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: TRUCK_X, z: TRUCK_Z, color: '#ffb02e', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private truck: Vehicle | null = null;
  private fryMat = mats.unique({ color: 0x3a2410, emissive: 0xff8c1a, emissiveIntensity: 0.7, roughness: 0.6 });
  private vendor: CharacterModel | null = null;
  private vendorWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private spotCd = 0;
  private burnTimer = BURN_PERIOD;
  private burnT = 0;
  private heists = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).foodTruckHeist = this;
    this.group.name = 'food-truck-heist';
    this.dynGroup.name = 'food-truck-heist-dyn';
    this.dynGroup.visible = false;
    this.buildStand();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    props.add(this.group, 'neon', { x: SIGN_X, y: 2.2, z: SIGN_Z, text: 'TRUCK', color: 0xffb02e });
    this.ring = inst.add('ring', { x: SIGN_X, y: 0.06, z: SIGN_Z, scale: 3, color: 0xffb02e, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), STOPS.length, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35) });
    this.cones.visible = false; // stop cones only while a run is live
    const m = new THREE.Matrix4();
    for (let i = 0; i < STOPS.length; i++) {
      m.makeTranslation(STOPS[i][0], 0, STOPS[i][1]); // cone on the stop itself: every stop is >8 m from a street line
      this.cones.setMatrixAt(i, m);
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'foodtruck', name: 'FOOD TRUCK', glyph: 'F', bg: '#b3541e',
        rows: () => [
          { t: 'Food truck', s: this.state === 'active' ? `Heist live - stop ${this.idx + 1}/4, ${Math.ceil(this.timeLeft)}s` : (this.hoursOpen() ? `Open 17:00-23:00 - finish pays ${PAY.heist} dollars` : 'Closed 17:00-23:00'), c: '#ffd23f' },
          { t: 'Start the heist', s: `${PAY.petty} dollars per stop, in a vehicle`, act: () => this.startHeist() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      plated: this.idx,
      stops: STOPS.length,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      burning: this.burnT > 0,
      hoursOpen: this.hoursOpen(),
      truck: !!this.truck && !this.truck.destroyed,
      heists: this.heists,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildStand() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    box(26, 0.2, 8, CX, 0.1, STAND_Z); // platform 147..155: 9 m clear of the z=164 lanes
    box(26, 0.6, 0.3, CX, 0.3, STAND_Z - 3.9);
    box(26, 0.6, 0.3, CX, 0.3, STAND_Z + 3.9);
    for (let i = 0; i < 5; i++) {
      const x = CX - 11 + i * 5.5;
      cyl(0.09, 3.4, x, 1.7, STAND_Z - 3.6);
      cyl(0.09, 3.4, x, 1.7, STAND_Z + 3.6);
      box(1.7, 0.12, 1.7, x, 3.45, STAND_Z - 3.6);
      box(1.7, 0.12, 1.7, x, 3.45, STAND_Z + 3.6);
    }
    box(5, 1.6, 0.2, CX, 2.6, STAND_Z - 3.9);
    box(4, 0.9, 1.4, CX + 6, 0.45, STAND_Z);
    box(3.4, 0.1, 1.2, CX + 6, 0.95, STAND_Z);
    box(6, 0.12, 0.5, CX - 6, 0.9, STAND_Z + 2);
    box(2.4, 0.5, 0.2, CX - 6, 1.5, STAND_Z + 2);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x8a5a34, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dynGroup.add(mesh);
    const fryGeo = new THREE.BoxGeometry(1.4, 0.8, 0.8);
    this.geos.push(fryGeo);
    const fryer = new THREE.Mesh(fryGeo, this.fryMat);
    fryer.position.set(CX + 6, 1.3, STAND_Z);
    fryer.castShadow = false;
    fryer.userData.noBatch = true;
    this.dynGroup.add(fryer);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private truckKind(): string {
    for (const k of ['truck', 'delivery', 'van']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private spawnTruck() {
    if (this.truck && !this.truck.destroyed) return;
    try {
      this.truck = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(TRUCK_X, 0.9, TRUCK_Z), Math.PI / 2, 0xff8c2a);
      this.truck.input.handbrake = true;
      this.truck.input.throttle = 0;
      this.truck.input.steer = 0;
    } catch { this.truck = null; }
  }

  private spawnVendor() {
    if (this.vendor) return;
    try {
      const m = new CharacterModel(MODELS.woman ?? MODELS.man);
      m.applyLook(randomLook('worker', true, () => 0.51));
      const [x, z] = VENDOR_WAYPOINTS[0];
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.vendor = m;
    } catch { this.vendor = null; }
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TRUCK CLOSED', 'Food truck heists run 17:00-23:00'); return; }
    if (!this.game.player?.vehicle) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.spotCd = 0;
    this.burnTimer = BURN_PERIOD;
    this.burnT = 0;
    this.vendorWp = 0;
    this.spawnVendor();
    this.spawnTruck();
    this.dynGroup.visible = true;
    this.cones.visible = true;
    this.markStop();
    try {
      this.game.bus.emit('crime', { kind: 'food-truck-heist', heat: 30, position: this.game.player.position.clone() });
      this.game.wanted.addHeat(20);
    } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'food-truck-heist', text: 'Plate 4 service stops in 4 minutes' });
    this.game.hud.toast('FOOD TRUCK HEIST', 'Plate 4 stops - keep the fries hot, dodge the vendor');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markStop() {
    const s = STOPS[this.idx];
    if (!s) return;
    this.ring.set(s[0], 0.06, s[1], 5);
    this.ring.setColor(this.burnT > 0 ? 0xff4444 : 0xffb02e);
    this.ring.setVisible(true);
    this.blip.x = s[0]; this.blip.z = s[1];
  }

  private plateCurrent() {
    if (this.state !== 'active') return;
    const s = STOPS[this.idx];
    if (!s) return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'food truck order plated' });
    if (this.burnT > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      try { this.game.wanted.addHeat(20); } catch { /* optional */ }
      this.game.hud.toast('PLATED MID-BURN', `-${SPOT_COST} seconds and +20 heat`);
    } else {
      this.game.hud.toast(`STOP ${this.idx}/4 PLATED`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= STOPS.length) this.finish(true);
    else this.markStop();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.heists++;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'food truck heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'food-truck-heist' });
      this.game.hud.toast('HEIST BANKED', `All 4 stops - bonus +${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'food-truck-heist' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time - the fries went cold');
    }
    this.clearHeist();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearHeist() {
    if (this.vendor) { this.dynGroup.remove(this.vendor.object); this.vendor = null; }
    if (this.truck && !this.truck.destroyed && this.game.player?.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    this.dynGroup.visible = false;
    this.cones.visible = false;
    this.ring.setVisible(false);
    this.burnT = 0;
  }

  private updateVendor(dt: number) {
    const v = this.vendor;
    if (!v) return;
    const [tx, tz] = VENDOR_WAYPOINTS[this.vendorWp];
    const o = v.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) this.vendorWp = (this.vendorWp + 1) % VENDOR_WAYPOINTS.length;
    else {
      const speed = 1.8;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { v.play('walk', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      try { this.game.wanted.addHeat(20); } catch { /* optional */ }
      this.game.hud.toast('CAUGHT BY THE VENDOR', `-${SPOT_COST} seconds - keep driving`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private updateFryer(t: number) {
    if (this.burnT > 0) {
      this.fryMat.emissive.setHex(0xff2222);
      this.fryMat.emissiveIntensity = 2 + Math.sin(t * 12) * 0.6;
    } else {
      this.fryMat.emissive.setHex(0xff8c1a);
      this.fryMat.emissiveIntensity = 0.7 + Math.sin(t * 4) * 0.25;
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Heist over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (!camFar && this.dynGroup.visible) this.updateFryer(this.game.time);

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the fries went cold'); return; }
      if (this.burnT > 0) {
        this.burnT -= dt;
        if (this.burnT <= 0) { this.burnT = 0; this.markStop(); }
      } else {
        this.burnTimer -= dt;
        if (this.burnTimer <= 0) {
          this.burnTimer = BURN_PERIOD;
          this.burnT = BURN_LEN;
          this.markStop();
          this.game.hud.toast('FRIES BURNING', 'Do not plate an order while the batch burns');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
        }
      }
      const s = STOPS[this.idx];
      const wanted = (this.game.wanted?.level ?? 0) > 0;
      this.setHud(s ? `FOOD TRUCK HEIST - STOP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s${this.burnT > 0 ? ' - FRIES BURNING!' : ` - fries ${Math.ceil(this.burnTimer)}s`}${wanted ? ' - wanted +25%' : ''}` : '');
      if (!camFar && s) {
        this.game.frameBlips.push(this.blip);
        this.ring.setColor(this.burnT > 0 ? 0xff4444 : 0xffb02e);
        this.updateVendor(dt);
        const inter = (this.game as any).interact;
        if (inter && this.game.player.vehicle && Math.hypot(p.x - s[0], p.z - s[1]) < WORK_R) {
          inter.offer({
            id: 'food-truck-plate', x: s[0], y: 1, z: s[1], r: WORK_R, priority: 8, hold: HOLD_S, vehicleOk: true,
            label: `Plate stop ${this.idx + 1}/4 - hold, +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
            act: () => this.plateCurrent(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.ring.set(SIGN_X, 0.06, SIGN_Z, 3); this.ring.setVisible(true);
    if (!this.hoursOpen()) {
      this.ring.setColor(0x888888);
      this.setHud(`FOOD TRUCK HEISTS 17:00-23:00 - finish pays ${PAY.heist} dollars`);
      const inter = (this.game as any).interact;
      if (inter && this.game.player.vehicle && Math.hypot(p.x - SIGN_X, p.z - SIGN_Z) < START_R) {
        inter.offer({
          id: 'food-truck-closed', x: SIGN_X, y: 1, z: SIGN_Z, r: START_R, priority: 3, vehicleOk: true,
          label: 'Food truck heists 17:00-23:00',
          act: () => this.game.hud.toast('TRUCK CLOSED', 'Food truck heists run 17:00-23:00'),
        });
      }
      return;
    }
    this.ring.setColor(0xffb02e);
    if (this.cooldown > 0) {
      this.setHud(`FOOD TRUCK HEIST - restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.blip.x = SIGN_X; this.blip.z = SIGN_Z;
    this.game.frameBlips.push(this.blip);
    this.setHud(`FOOD TRUCK HEIST - 4 stops, each ${PAY.petty} dollars, finish ${PAY.heist} dollars`);
    const inter = (this.game as any).interact;
    if (inter && this.game.player.vehicle && Math.hypot(p.x - SIGN_X, p.z - SIGN_Z) < START_R) {
      inter.offer({
        id: 'food-truck-start', x: SIGN_X, y: 1, z: SIGN_Z, r: START_R, priority: 6, vehicleOk: true,
        label: `Steal the food truck - 4 stops, finish ${PAY.heist} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearHeist();
    if (this.truck && !this.truck.destroyed && this.game.player?.vehicle !== this.truck) {
      try { this.game.removeVehicle(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.fryMat.dispose();
    this.ring.remove();
    this.cones.dispose();
    this.hud?.remove();
    delete (this.game as any).foodTruckHeist;
  }
}
