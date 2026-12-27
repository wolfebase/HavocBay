/**
 * S1898 - Limbo Bar: duck the bar, keep the wheels rolling.
 * Road x=-82 running in z, start gantry at z=-219, eight bars from -231 to -315.
 * The fun is a falling ceiling: each bar sits lower than the last, and a crossing
 * only counts as a duck when you brake / steer wide / handbrake through it at a
 * rolling speed (2-6.8 m/s). Too fast and the car rides high into the bar; too
 * slow or stopped and you stall the run. 8 clean ducks pays PAY.gig.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const ROAD_X = -82;
const PAVE_X = ROAD_X - 11; // pavement start: 11 m off the lane, clear before a run
const START_Z = -219;
const BAR_COUNT = 8;
const BAR_STEP = 12;
const NEAR = 300;
const RUN_SECONDS = 120;
const DUCK_MIN = 2.0;
const DUCK_MAX = 6.8;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function barZ(i: number): number { return START_Z - 12 - i * BAR_STEP; }
function barHeight(i: number): number { return 2.3 - i * 0.17; }

export class LimboBar implements System {
  static anchor = { x: -123, z: -267, r: 140 };
  private group = new THREE.Group();
  private course = new THREE.Group(); // road course: gantry, posts, bars - run only
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private passed = 0;
  private hits = 0;
  private stops = 0;
  private timeLeft = 0;
  private checkAcc = 0;
  private prevZ = 0;
  private stopT = 0;
  private stopCd = 0;
  private noCarT = 0;
  private sinkT = 1;
  private sinkFrom = 2.3;
  private sinkTo = 2.3;
  private lastShown = -1;
  private bars: InstBatch | null = null;
  private postsGeo: THREE.BufferGeometry | null = null;
  private startRing!: InstHandle;
  private car: Vehicle | null = null;
  private blip: Blip = { x: PAVE_X, z: START_Z, color: '#ffd23f', size: 10 };
  private _near = false;

  constructor(private game: Game) {
    (game as any).limboBar = this;
    this.group.name = 'limbo-bar';
    this.course.name = 'limbo-bar-course';
    this.course.visible = false;
    this.group.add(this.course);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.course, 'gantry', { x: ROAD_X, z: START_Z, text: 'LIMBO\nBAR', color: 0xffd23f });
    props.add(this.group, 'neon', { x: ROAD_X - 11, y: 4.2, z: START_Z, rotY: Math.PI / 2, text: 'LOW', color: 0xff3355 });
    props.add(this.group, 'cones', { x: ROAD_X - 11, z: START_Z + 4, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'cones', { x: ROAD_X - 11, z: START_Z - 16, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: ROAD_X - 11, z: START_Z + 9 });
    props.add(this.group, 'crates', { x: ROAD_X - 11, z: START_Z + 11 });
    this.startRing = inst.add('ring', { x: PAVE_X, y: 0.05, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    // Two posts per bar, merged once into a single mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < BAR_COUNT; i++) {
      for (const px of [ROAD_X - 6.5, ROAD_X + 6.5]) {
        const g = new THREE.BoxGeometry(0.28, 3.3, 0.28).toNonIndexed();
        g.translate(px, 1.65, barZ(i));
        parts.push(g);
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.postsGeo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a8f96, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.course.add(mesh);
    }
    // One batch for all eight bars (box kind, stretched across the road).
    this.bars = inst.batch('box', BAR_COUNT, {
      owner: this.course,
      base: new THREE.Matrix4().makeScale(14, 0.35, 0.55),
      color: 0xff3355,
    });
    this.layoutBars(true);
  }

  private layoutBars(force = false) {
    if (!this.bars) return;
    for (let i = 0; i < BAR_COUNT; i++) {
      const y = this.active && i === this.passed && this.sinkT < 1
        ? this.sinkFrom + (this.sinkTo - this.sinkFrom) * (1 - this.sinkT)
        : barHeight(i);
      _m.makeTranslation(ROAD_X, y, barZ(i));
      this.bars.setMatrixAt(i, _m);
      if (!force && this.lastShown === i) continue;
      this.bars.setColorAt(i, _c.setHex(i < this.passed ? 0x3cdc5a : i === this.passed ? 0xffd23f : 0xff3355));
    }
    this.lastShown = this.passed;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private seated = false;
  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('LIMBO BAR CLOSED', 'Open 12:00-20:00'); return; }
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    let spawned: Vehicle | null = null;
    try { spawned = this.game.spawnVehicle?.(kind, new THREE.Vector3(ROAD_X, 0.9, START_Z + 8), Math.PI, 0xffd23f); } catch { spawned = null; }
    this.car = spawned;
    this.active = true;
    this.passed = 0; this.hits = 0; this.stops = 0; this.seated = !!this.game.player.vehicle; // on foot there is time to walk to the car
    this.timeLeft = RUN_SECONDS;
    this.checkAcc = 0; this.stopT = 0; this.stopCd = 0; this.noCarT = 0;
    this.sinkT = 1; this.sinkFrom = 2.3; this.sinkTo = 2.3;
    if (spawned) this.prevZ = START_Z + 8;
    this.layoutBars(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'limbo-bar', text: 'Duck 8 sinking bars without stopping' });
    this.game.hud.toast('LIMBO BAR', 'Take the yellow car. Under each bar: 8-24 km/h and brake or steer');
  }

  private finish(ok: boolean, clean: boolean) {
    const wasActive = this.active;
    this.active = false;
    this.setHud('');
    if (!wasActive) return;
    this.releaseCar();
    if (ok) {
      const pay = clean ? PAY.gig : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'limbo bar run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'limbo-bar' });
      this.game.hud.toast(clean ? 'LIMBO CHAMPION' : 'LIMBO COMPLETE', `+${pay} dollars - ${this.hits} hits, ${this.stops} stops`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'limbo-bar' });
      this.game.hud.toast('RUN OVER', this.timeLeft <= 0 ? 'Out of time' : 'Left the car');
    }
    this.layoutBars(true);
  }

  private releaseCar() {
    const c = this.car; this.car = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) {
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
  }

  private penalize(kind: 'hit' | 'stop', speed: number) {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    if (kind === 'hit') {
      this.hits++;
      this.game.hud.toast('BAR HIT', '-10 seconds');
      if (speed > 8) this.game.wanted?.addHeat(10);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_003.ogg', { volume: 0.5, position: new THREE.Vector3(ROAD_X, 1.5, barZ(this.passed)) });
    } else {
      this.stops++;
      this.game.hud.toast('STOPPED DEAD', '-10 seconds');
    }
  }

  private onCrossing() {
    const v = this.game.player.vehicle;
    if (!v || !this.active || this.passed >= BAR_COUNT) return;
    const speed = Math.abs(v.speed);
    const ducking = Math.abs(v.input.steer) > 0.2 || v.input.handbrake || v.input.throttle < -0.1;
    const clear = speed >= DUCK_MIN && speed <= DUCK_MAX && ducking;
    if (clear) {
      this.passed++;
      if (this.passed < BAR_COUNT) {
        this.sinkFrom = barHeight(this.passed - 1);
        this.sinkTo = barHeight(this.passed);
        this.sinkT = 0;
      }
      this.game.hud.toast(`BAR ${this.passed}/8`, 'Ducked - next one is lower');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(ROAD_X, 1.5, barZ(this.passed - 1)) });
      if (this.passed >= BAR_COUNT) this.finish(true, this.hits === 0 && this.stops === 0);
    } else {
      this.penalize('hit', speed);
      if (this.timeLeft <= 0) this.finish(false, false);
    }
  }

  private check10Hz() {
    const v = this.game.player.vehicle;
    if (!v) { this.noCarT += 0.1; if (this.noCarT > (this.seated ? 3 : 30)) this.finish(false, false); return; }
    this.seated = true;
    this.noCarT = 0;
    const z = v.position.z;
    if (this.passed < BAR_COUNT) {
      const bz = barZ(this.passed);
      if ((this.prevZ > bz && z <= bz) || (this.prevZ < bz && z >= bz)) this.onCrossing();
    }
    this.prevZ = z;
    this.stopCd -= 0.1;
    if (Math.abs(v.speed) < 0.35) {
      this.stopT += 0.1;
      if (this.stopT >= 0.8 && this.stopCd <= 0) {
        this.stopT = 0; this.stopCd = 3;
        this.penalize('stop', 0);
        if (this.timeLeft <= 0) this.finish(false, false);
      }
    } else this.stopT = 0;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - ROAD_X, dz = cam.z - START_Z - 48;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (near !== this._near) { this._near = near; this.group.visible = near; }
    this.course.visible = near && this.active;
    if (!near) return;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.finish(false, false); }
      else {
        const v = this.game.player.vehicle;
        const spd = v ? Math.round(Math.abs(v.speed) * 3.6) : 0;
        if (!v) this.setHud(`GET IN THE YELLOW CAR - ${Math.ceil(this.timeLeft)}s`);
        else this.setHud(`LIMBO ${this.passed}/8 - 8-24 km/h, brake or steer under the bar - ${Math.ceil(this.timeLeft)}s - ${spd} km/h - hits ${this.hits} stops ${this.stops}`);
        if (this.sinkT < 1) { this.sinkT = Math.min(1, this.sinkT + d * 1.4); this.layoutBars(); }
      }
      this.checkAcc += d;
      if (this.checkAcc >= 0.1 && this.active) { this.checkAcc = 0; this.check10Hz(); }
    } else {
      this.setHud('');
      if (this.open()) {
        const p = this.game.player.position;
        if (!this.game.dead && Math.abs(p.x - PAVE_X) < 14 && Math.abs(p.z - START_Z) < 14) {
          this.game.frameBlips.push(this.blip);
          (this.game as any).interact?.offer({
            id: 'limbo-bar-start', x: PAVE_X, y: 1, z: START_Z, r: 12, priority: 3, vehicleOk: true,
            label: `Start LIMBO run - 8 bars, ${PAY.gig} dollars clean`,
            act: () => this.start(),
          });
        }
      }
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible && this._near,
      passed: this.passed, hits: this.hits, stops: this.stops,
      timeLeft: Math.round(this.timeLeft), nextBar: this.active ? this.passed : -1,
      barHeight: this.passed < BAR_COUNT ? barHeight(this.passed) : 0, open: this.open(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.releaseCar();
    this.bars?.dispose(); this.bars = null;
    this.startRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.postsGeo?.dispose();
    this.hud?.remove();
    delete (this.game as any).limboBar;
  }
}
