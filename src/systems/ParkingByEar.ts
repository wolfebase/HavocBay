import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -123, CZ = 287; // anchor / show spot (block middle, looking east at the x=-82 road)
const ROAD_X = -82; // city road centre (multiple of 82)
const BAY_X = -93; // 11 m off the road centre, west kerb
const BAY_Z = [271, 287, 303]; // three bays, 16 m apart, parallel to the road
const STAGE = { x: BAY_X, z: 263 }; // start point, north end of the bay row
const SPAWN = { x: ROAD_X, z: 262, yaw: Math.PI }; // on the road, facing south
const OPEN_H = 12, CLOSE_H = 20, NEAR = 300;
const RUN_S = 180, HOLD_S = 1.2, LAT_TOL = 0.3, ALONG_TOL = 2.2, HEAD_TOL = 0.22;
const BEEP_URL = '/assets/audio/kenney-interface-sounds/click_001.ogg';
const OK_URL = '/assets/audio/kenney-interface-sounds/select_001.ogg';
const BAD_URL = '/assets/audio/kenney-interface-sounds/error_001.ogg';
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

export class ParkingByEar implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private disposed = false;
  private car: any = null;
  private fallback: THREE.Mesh | null = null;
  private rings: InstHandle[] = [];
  private cones!: InstBatch;
  private blip: Blip = { x: STAGE.x, z: STAGE.z, color: '#ff9f1c', size: 9 };
  private active = false;
  private idx = 0;
  private left = 0;
  private holdT = 0;
  private beepT = 0;
  private checkT = 0;
  private crashCool = 0;
  private parked = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private geo: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).parkingByEar = this;
    this.group.name = 'parking-by-ear';
    game.gfx.scene.add(this.group);
    // Dressing: arch over the road (hidden until a run starts), sign at the start, cones on the sidewalk, blind canopy over the bays.
    const arch = props.add(this.group, 'gantry', { x: ROAD_X, z: CZ, rotY: Math.PI / 2, text: 'BEEP PARK', color: 0xff9f1c });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: STAGE.x, z: STAGE.z, rotY: Math.PI / 2, text: 'BEEP PARK', color: 0xff9f1c });
    props.add(this.group, 'lamp', { x: BAY_X - 2, z: STAGE.z - 4 });
    props.add(this.group, 'crates', { x: BAY_X - 2.5, z: STAGE.z + 3, rotY: 0.3, color: 0xd8a33a });
    this.buildCanopy();
    // One cone batch: kerbside line along the bay row, clear of the driving lanes (x <= -89.5).
    this.cones = inst.batch(prop('coneUnit'), 12, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45) });
    for (let i = 0; i < 12; i++) {
      const z = 259 + i * 4.4;
      _m.makeTranslation(i % 2 ? -89.8 : -96.4, 0, z);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(0xff6a1c));
    }
    // Bay rings stay hidden during a run (the blind hides the paint): revealed green when a bay locks.
    for (const z of BAY_Z) {
      const r = inst.add('ring', { x: BAY_X, y: 0.05, z, scale: 2.4, color: 0x3cdc5a, owner: this.group, visible: false });
      this.rings.push(r);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    game.bus.on('impact', (e: any) => this.onImpact(e));
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'beep-park', name: 'BEEP PARK', glyph: 'P', bg: '#e67e22',
        rows: () => [
          { t: 'Parking by Ear', s: this.active ? `Bay ${this.idx + 1}/3 - ${Math.ceil(this.left)}s left, by ear only` : `Open ${OPEN_H}:00-${CLOSE_H}:00, 3 blind bays`, c: '#ff9f1c' },
          { t: 'Start a blind park', s: `${PAY.gig} dollars for 3 dead-centre parks`, act: () => this.start() },
        ],
      });
    }
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private headingErr(yaw: number): number {
    return Math.min(angDiff(yaw, 0), angDiff(yaw, Math.PI)); // parallel to the road, either way
  }

  private buildCanopy() {
    // Blind canopy: one merged roof slab + posts over the three bays, so the bay paint
    // is hidden from above and the player must park by ear. No colliders on the posts.
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    add(8.4, 0.25, 58, -94.8, 3.4, 287); // roof slab over the bays
    add(8.8, 0.12, 0.5, -94.8, 3.2, 259.5); // front trim
    add(8.8, 0.12, 0.5, -94.8, 3.2, 314.5);
    for (const px of [-98.6, -91]) for (const pz of [260.5, 287, 313.5]) add(0.35, 3.4, 0.35, px, 1.7, pz);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geo.push(geo);
    const roof = new THREE.Mesh(geo, mats.std({ color: 0x2b3440, roughness: 0.85 }));
    roof.castShadow = false; roof.receiveShadow = true;
    roof.matrixAutoUpdate = false; roof.updateMatrix();
    this.group.add(roof);
    // Thin hot trim strip along the east edge of the canopy.
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 58), mats.basic({ color: 0xff9f1c }));
    this.geo.push(strip.geometry);
    strip.position.set(-90.5, 3.3, 287);
    strip.castShadow = false; strip.matrixAutoUpdate = false; strip.updateMatrix();
    this.group.add(strip);
  }

  private spawnCar() {
    const g = this.game as any;
    if (typeof g.spawnVehicle === 'function') {
      try {
        this.car = g.spawnVehicle('sedan', new THREE.Vector3(SPAWN.x, 0.9, SPAWN.z), SPAWN.yaw, 0xff9f1c);
        this.car.input.handbrake = true;
        return;
      } catch { this.car = null; }
    }
    const geo = new THREE.BoxGeometry(1.9, 1.4, 4.4);
    this.geo.push(geo);
    this.fallback = new THREE.Mesh(geo, mats.std({ color: 0xff9f1c, roughness: 0.5, metalness: 0.3 }));
    this.fallback.position.set(SPAWN.x, 1.1, SPAWN.z);
    this.fallback.rotation.y = SPAWN.yaw;
    this.fallback.castShadow = false;
    this.group.add(this.fallback);
  }

  private start() {
    if (this.active || !this.open()) return;
    this.active = true; if (this.arch) this.arch.visible = true; this.idx = 0; this.parked = 0;
    this.left = RUN_S; this.holdT = 0; this.beepT = 0; this.checkT = 0; this.crashCool = 0;
    for (const r of this.rings) r.setVisible(false);
    if (!this.game.player?.vehicle) this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'parking-by-ear', text: 'Park 3 bays dead-centre, by ear only' });
    this.game.hud.toast('PARKING BY EAR', 'Blind bays: faster beeps = closer, higher pitch = squarer. Hold still dead-centre.');
  }

  private stop() {
    if (!this.active && !this.car && !this.fallback) return;
    this.active = false; if (this.arch) this.arch.visible = false; this.idx = 0; this.parked = 0; this.left = 0; this.holdT = 0;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.setHud('');
  }

  private onImpact(e: any) {
    if (this.disposed || !this.active || this.crashCool > 0) return;
    const v = this.game.player?.vehicle;
    if (!v || e.vehicle !== v) return;
    const proxy = Math.abs(e.force ?? 0) / Math.max(1, v.spec?.mass ?? 1500); // m/s proxy, as in other beep features
    if (proxy > 2) {
      this.crashCool = 1;
      this.left = Math.max(1, this.left - 10);
      (this.game as any).audio?.play(BAD_URL, { volume: 0.5 });
      if (proxy > 4) {
        this.game.wanted?.addHeat(10);
        this.game.hud.toast('HARD HIT', `Over 4 m/s - 10 heat, 10 s lost (${Math.round(this.left)}s)`);
      } else {
        this.game.hud.toast('SCRAPE', `Bumped - 10 s lost (${Math.round(this.left)}s)`);
      }
    }
  }

  private beep(d: number) {
    const v = this.game.player?.vehicle;
    if (!v) return;
    const bz = BAY_Z[this.idx];
    const dx = BAY_X - v.position.x, dz = bz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const lat = Math.abs(dx);
    const err = this.headingErr(v.yaw);
    // Faster as you centre (distance + lateral), pitch rises as you square up.
    let interval = Math.min(1.0, Math.max(0.12, 0.12 + dist * 0.03 + lat * 0.06));
    if (lat <= LAT_TOL && err <= HEAD_TOL) interval = 0.12; // lock tone
    this.beepT -= d;
    if (this.beepT > 0) return;
    this.beepT = interval;
    const rate = 0.6 + Math.max(0, 1 - err / (Math.PI / 2)) * 0.9; // 0.6 crooked .. 1.5 square
    const vol = Math.max(0.15, Math.min(0.6, 0.6 - dist * 0.003));
    (this.game as any).audio?.play(BEEP_URL, { volume: vol, rate });
  }

  private checkPark(dt: number) {
    const v = this.game.player?.vehicle;
    if (!v || Math.abs(v.speed) > 0.6) { this.holdT = 0; return; }
    const bz = BAY_Z[this.idx];
    const lat = Math.abs(v.position.x - BAY_X);
    const along = Math.abs(v.position.z - bz);
    const square = this.headingErr(v.yaw) <= HEAD_TOL;
    if (lat <= LAT_TOL && along <= ALONG_TOL && square) {
      this.holdT += dt;
      if (this.holdT >= HOLD_S) this.parkedBay();
    } else {
      this.holdT = 0;
      // Stopped but off: tell the player which axis is wrong (audio already says more).
      if (lat <= LAT_TOL && along <= ALONG_TOL) this.setHud(`BAY ${this.idx + 1}/3 - ${Math.ceil(this.left)}s - centred, square up`);
    }
  }

  private parkedBay() {
    const ring = this.rings[this.idx];
    ring?.setVisible(true);
    if (ring) ring.setColor(0x3cdc5a);
    this.parked++;
    this.idx++;
    this.holdT = 0;
    (this.game as any).audio?.play(OK_URL, { volume: 0.55 });
    if (this.idx >= BAY_Z.length) this.finish();
    else this.game.hud.toast(`BAY ${this.parked}/3 DEAD-CENTRE`, `Next bay: listen for the beeper (${Math.round(this.left)}s)`);
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'parking by ear' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'parking-by-ear' });
    this.game.hud.toast('ALL 3 BAYS BY EAR', `+${PAY.gig} dollars`);
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.crashCool = Math.max(0, this.crashCool - dt);
    const inter = (this.game as any).interact;
    if (this.active) {
      this.left -= dt;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'parking-by-ear' });
        this.game.hud.toast('TIME UP', `${this.parked}/3 bays parked`);
        this.stop();
        return;
      }
      this.game.frameBlips.push(this.blip);
      this.checkPark(dt);
      // Beep check at 10 Hz, only in a car.
      if (this.game.player?.vehicle) {
        this.checkT += dt;
        if (this.checkT >= 0.1) { this.checkT = 0; this.beep(0.1); }
      }
      if (!this.lastHud.includes('centred')) this.setHud(`BAY ${this.idx + 1}/3 - ${Math.ceil(this.left)}s - faster=closer, higher=squarer`);
      return;
    }
    const p = this.game.player?.position;
    if (p && (p.x - STAGE.x) ** 2 + (p.z - STAGE.z) ** 2 < 81) {
      this.game.frameBlips.push(this.blip);
      if (this.open()) {
        inter?.offer({
          id: 'parking-by-ear-start', x: STAGE.x, y: 1, z: STAGE.z, r: 9, priority: 4, vehicleOk: true,
          label: `Start blind parking - ${PAY.gig} dollars, 3 bays by ear`,
          act: () => this.start(),
        });
        this.setHud(`PARKING BY EAR - ${PAY.gig} dollars, 3 bays, beeper only`);
      } else {
        inter?.offer({
          id: 'parking-by-ear-closed', x: STAGE.x, y: 1, z: STAGE.z, r: 9, priority: 3, vehicleOk: true,
          label: `PARKING BY EAR opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`,
          act: () => this.game.hud.toast('PARKING BY EAR', `Open ${OPEN_H}:00-${CLOSE_H}:00`),
        });
        this.setHud('');
      }
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      parked: this.parked,
      bay: this.idx,
      left: Math.ceil(this.left),
      bays: BAY_Z.length,
      car: !!this.car || !!this.fallback,
      open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    try { this.cones?.dispose(); } catch { /* already disposed */ }
    for (const g of this.geo) g.dispose();
    this.geo.length = 0;
    this.hud?.remove();
    delete (this.game as any).parkingByEar;
  }
}
