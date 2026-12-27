import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 410, CZ = 164; // flood course: flat sheet over the road (z = multiple of 82)
const DX = 421, DZ = 184; // start dressing: 20 m north of the road centre, on the east sidewalk
const OX = DX, OZ = DZ + 11; // start offer: 11 m off the road centre, on the sidewalk
const NEAR = 300;
const RUN_S = 180, PENALTY = 10, HIT_SPEED = 6;
const WATER_X0 = 235, WATER_X1 = 435, WATER_Z0 = 155, WATER_Z1 = 173;
const BUOYS: ReadonlyArray<readonly [number, number]> = [
  [382, 158], [352, 170], [322, 158], [292, 170], [262, 164],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface WeatherLike { name?: string; auto?: boolean; setWeather?: (n: string, i?: boolean) => void }

export class FloatYourCar implements System {
  static anchor = { x: 421, z: 195, r: 140 };
  private group = new THREE.Group();
  private buoys: InstBatch;
  private nextRing = inst.add('ring', { x: BUOYS[0][0], y: 0.4, z: BUOYS[0][1], scale: 3.2, color: 0x35e0ff, owner: null, visible: false });
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private car: Vehicle | null = null; // car we spawned (null when the player brought their own)
  private cleared: boolean[] = BUOYS.map(() => false);
  private timeLeft = RUN_S;
  private checkAcc = 0;
  private groundCd = 0;
  private buoyCd = 0;
  private prevWeather: string | null = null;
  private prevAuto: boolean | null = null;
  private waterMat: THREE.MeshBasicMaterial | null = null;
  private waterGeo: THREE.PlaneGeometry | null = null;
  private water: THREE.Mesh | null = null;

  constructor(private game: Game) {
    (game as any).floatYourCar = this;
    this.group.name = 'float-your-car';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buoys = inst.batch('cone', BUOYS.length, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 1.4, 0.7), color: 0xff6a1a,
    });
    for (let i = 0; i < BUOYS.length; i++) {
      _m.makeTranslation(BUOYS[i][0], 0.35, BUOYS[i][1]);
      this.buoys.setMatrixAt(i, _m);
      this.buoys.setColorAt(i, _c.setHex(0xff6a1a));
    }
    this.nextRing.owner = this.group;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9ee8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    // Flood sheet over the road: one plane, shared by every look at the street.
    this.waterGeo = new THREE.PlaneGeometry(WATER_X1 - WATER_X0, WATER_Z1 - WATER_Z0).rotateX(-Math.PI / 2);
    this.waterMat = mats.uniqueBasic({ color: 0x2a7fd8, transparent: true, opacity: 0.55, depthWrite: false });
    this.water = new THREE.Mesh(this.waterGeo, this.waterMat);
    this.water.position.set((WATER_X0 + WATER_X1) / 2, 0.32, CZ);
    this.water.renderOrder = 2;
    this.water.castShadow = false;
    this.group.add(this.water);
    // Start dressing, all on the east sidewalk (x >= 421, 11 m off the x = 410 road,
    // z 14 m or more off the z = 164 road). The flood sheet and buoys are flat course
    // paint over the road itself. // road: only during a run
    props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'FLOAT', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: DX, y: 4.2, z: OZ, rotY: -Math.PI / 2, text: 'FLOAT', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: DX, z: DZ - 6, rotY: -Math.PI / 2, color: 0xff6a1a });
    props.add(this.group, 'crates', { x: DX + 1, z: DZ - 32, rotY: 0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: DX + 1, z: DZ + 18, rotY: -0.2, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: DX, z: OZ + 4, rotY: Math.PI / 2 });
    this.nextRing.setVisible(false);
  }

  private weather(): WeatherLike | undefined { return (this.game as any).weather as WeatherLike | undefined; }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active && !this.disposed; }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('FLOAT IS CLOSED', 'Open 10:00-18:00'); return; }
    let v = this.game.player.vehicle;
    if (!v) {
      if (typeof this.game.spawnVehicle !== 'function') return;
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback-sports';
      try { v = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ), -Math.PI / 2, 0x2a6fd8); } catch { return; }
      this.car = v;
      try { this.game.traffic?.release?.(v); } catch { /* traffic optional */ }
      try { this.game.player.enter(v); this.game.bus.emit('playerEnterVehicle', { vehicle: v }); } catch { /* player gets in by hand */ }
    }
    this.active = true;
    this.cleared = BUOYS.map(() => false);
    this.timeLeft = RUN_S; this.checkAcc = 0; this.groundCd = 0; this.buoyCd = 0;
    const wx = this.weather();
    if (wx?.setWeather) {
      this.prevWeather = wx.name ?? null; this.prevAuto = wx.auto ?? null;
      try { wx.auto = false; wx.setWeather('rain', true); } catch { this.prevWeather = null; this.prevAuto = null; }
    }
    this.refreshBuoyColors();
    const next = this.nextBuoy();
    if (next >= 0) { this.nextRing.set(BUOYS[next][0], 0.42, BUOYS[next][1], 3.2); this.nextRing.setVisible(true); }
    this.game.bus.emit('mission', { kind: 'start', id: 'float-your-car', text: 'Float through 5 buoys' });
    this.game.hud.toast('FLOAT YOUR CAR', `5 buoys in ${RUN_S / 60}:00 - ride the flood, do not ground out`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.nextRing.setVisible(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    const wx = this.weather();
    if (wx?.setWeather && this.prevWeather) {
      try { wx.setWeather(this.prevWeather, true); if (this.prevAuto !== null) wx.auto = this.prevAuto; } catch { /* weather optional */ }
    }
    this.prevWeather = null; this.prevAuto = null;
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'float-your-car' });
    else if (this.cleared.some(Boolean)) this.game.bus.emit('mission', { kind: 'fail', id: 'float-your-car' });
    this.setHud('');
  }

  private nextBuoy(): number { for (let i = 0; i < this.cleared.length; i++) if (!this.cleared[i]) return i; return -1; }
  private clearedCount(): number { let n = 0; for (const c of this.cleared) if (c) n++; return n; }

  private refreshBuoyColors() {
    for (let i = 0; i < BUOYS.length; i++) {
      this.buoys.setColorAt(i, _c.setHex(this.cleared[i] ? 0x3cdc5a : i === this.nextBuoy() ? 0x35e0ff : 0xff6a1a));
    }
  }

  private penalize(label: string) {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast(label, `-${PENALTY} seconds`);
    this.game.bus.emit('splash', { position: this.game.player.position, speed: 4 });
  }

  // Buoyancy + current + heavy lateral drag: steering becomes a rudder, the flood pushes you west.
  fixedUpdate(dt: number) {
    if (!this.active) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || !v.body.isValid()) return;
    const t = v.body.translation(); if (!t) return;
    if (t.x < WATER_X0 || t.x > WATER_X1 || Math.abs(t.z - CZ) > 9.5) return;
    const lv = v.body.linvel(); if (!lv) return;
    const m = v.spec.mass;
    const impY = m * ((0.55 - t.y) * 10 - lv.y * 1.4) * dt;
    v.body.applyImpulse({ x: 0, y: impY, z: 0 }, true);
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const rx = fz, rz = -fx;
    const lat = lv.x * rx + lv.z * rz;
    const kill = Math.min(1, 3.2 * dt);
    v.body.applyImpulse({ x: -lat * rx * m * kill, y: 0, z: -lat * rz * m * kill }, true);
    v.body.applyImpulse({ x: -0.55 * m * dt, y: 0, z: 0 }, true); // westward current
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    // Bob the buoys on the flood (cheap, only while the camera is near).
    const bob = Math.sin(this.game.time * 1.6) * 0.12;
    for (let i = 0; i < BUOYS.length; i++) {
      _m.makeTranslation(BUOYS[i][0], 0.35 + bob, BUOYS[i][1]);
      this.buoys.setMatrixAt(i, _m);
    }
    if (this.active) {
      const v = this.game.player.vehicle;
      if (!v || v.destroyed) { this.stop(false); return; }
      this.timeLeft -= dt;
      this.groundCd -= dt; this.buoyCd -= dt;
      if (this.timeLeft <= 0) {
        this.game.hud.toast('FLOOD DRAINED', `${this.clearedCount()}/5 buoys - no gig`);
        this.stop(false); return;
      }
      // Drift / grounding / buoy checks only at 10 Hz, only in a car.
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const p = v.position;
        const lv = v.body.isValid() ? v.body.linvel() : null;
        const speed = lv ? Math.hypot(lv.x, lv.z) : v.speedKmh / 3.6;
        const nx = this.nextBuoy();
        if (nx >= 0) {
          const d = Math.hypot(p.x - BUOYS[nx][0], p.z - BUOYS[nx][1]);
          if (d < 2.4) {
            this.cleared[nx] = true;
            this.game.hud.toast(`BUOY ${this.clearedCount()}/5`, 'Threaded clean');
            (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(BUOYS[nx][0], 1, BUOYS[nx][1]) });
            const nxt = this.nextBuoy();
            if (nxt >= 0) { this.nextRing.set(BUOYS[nxt][0], 0.42, BUOYS[nxt][1], 3.2); }
            else { this.nextRing.setVisible(false); this.win(); return; }
            this.refreshBuoyColors();
          } else if (d < 3.6 && speed > HIT_SPEED && this.buoyCd <= 0) {
            this.buoyCd = 2; this.penalize('BUOY SMACKED');
          }
        }
        if (Math.abs(p.z - CZ) > 9.5 && p.x > WATER_X0 - 5 && p.x < WATER_X1 + 5 && speed > HIT_SPEED && this.groundCd <= 0) {
          this.groundCd = 3; this.penalize('GROUNDED OUT');
        }
      }
      this.blip.x = BUOYS[this.nextBuoy()]?.[0] ?? CX; this.blip.z = BUOYS[this.nextBuoy()]?.[1] ?? CZ;
      this.game.frameBlips.push(this.blip);
      const nx = this.nextBuoy();
      if (nx >= 0) this.nextRing.set(BUOYS[nx][0], 0.42 + bob, BUOYS[nx][1], 3.2 + Math.sin(this.game.time * 4) * 0.3);
      this.setHud(`FLOAT ${this.clearedCount()}/5 - ${Math.ceil(Math.max(0, this.timeLeft))}s left`);
      return;
    }
    // Idle: invite at the start, one blip near the dressing.
    const p = this.game.player.position;
    const nearStart = (p.x - OX) ** 2 + (p.z - OZ) ** 2 < 36;
    if (nearStart && !this.game.dead && this.open()) {
      (this.game as any).interact?.offer({
        id: 'float-your-car', x: OX, y: 1, z: OZ, r: 6, priority: 3, vehicleOk: true,
        label: `Float your car - 5 buoys, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`FLOAT - 10:00-18:00 - 5 buoys pay ${PAY.gig} dollars`);
    } else if (nearStart && !this.game.dead) {
      this.setHud('FLOAT opens 10:00-18:00');
    } else {
      if (dx * dx + dz * dz < 140 * 140) this.game.frameBlips.push(this.blip);
      this.setHud('');
    }
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'float your car' });
    this.game.hud.toast('FLOAT GIG BANKED', `+${PAY.gig} dollars - all 5 buoys`);
    this.stop(true);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, buoys: this.clearedCount(), timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.nextRing.setVisible(false); }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    const wx = this.weather();
    if (wx?.setWeather && this.prevWeather) { try { wx.setWeather(this.prevWeather, true); if (this.prevAuto !== null) wx.auto = this.prevAuto; } catch { /* ignore */ } }
    this.buoys.dispose();
    this.nextRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.waterGeo?.dispose(); this.waterMat?.dispose();
    delete (this.game as any).floatYourCar;
  }
}
