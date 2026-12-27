import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const START_X = -205, ROAD_Z = -328, SIDE_Z = ROAD_Z + 11;
const LIGHT_XS = [-164, -82, 0, 82, 164];
// Poles sit on pavement, never in a crossing lane: 20-24 m east of the first
// three crossings (11 m off the road), 12 m west of x=82 at z=-310 and
// 24 m east of x=164 - all checked free with tools/near.mjs.
const POLE_XS = [-144, -62, 20, 70, 188];
const POLE_ZS = [-317, -317, -317, -310, -317];
const WAVE_SPEED = 14; // m/s - the unseen speed: about 50 km/h
const WAVE_KMH = Math.round(WAVE_SPEED * 3.6);
const PERIOD = 12, GREEN = 5, AMBER = 1;
const RUN_TIME = 120;
const NEAR = 300;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return g;
}

export class GreenWave implements System {
  static anchor = { x: -205, z: -328, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private lamps: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private nextRing: InstHandle | null = null;
  private poleGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: ROAD_Z, color: '#3cdc5a', size: 9 };
  private lastStates = new Int8Array(LIGHT_XS.length).fill(-1);

  private active = false;
  private elapsed = 0;
  private remaining = RUN_TIME;
  private cleared: boolean[] = new Array(LIGHT_XS.length).fill(false);
  private clearedCount = 0;
  private prevX = START_X;
  private tickAcc = 0;
  private peakSpeed = 0;
  private peakAge = 0;
  private brakeCool = 0;
  private lastPenalty = new Float32Array(LIGHT_XS.length).fill(-10);
  private loanCar: Vehicle | null = null;
  private best = 0;

  constructor(private game: Game) {
    (game as any).greenWave = this;
    this.group.name = 'green-wave';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7dff9a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(localStorage.getItem('havocbay-green-wave-best') || 0) || 0; } catch { /* first run */ }
    game.bus.on('playerDied', () => { if (!this.disposed) this.stopRun(false, 'WIPED OUT'); });
  }

  private build() {
    props.add(this.group, 'gantrywide', { x: START_X, z: ROAD_Z, rotY: Math.PI / 2, text: 'GREEN WAVE', color: 0x3cdc5a });
    props.add(this.group, 'neon', { x: START_X, y: 4.2, z: SIDE_Z, rotY: Math.PI, text: 'WAVE', color: 0x3cdc5a });
    props.add(this.group, 'cones', { x: START_X - 8, z: SIDE_Z, rotY: Math.PI / 2, color: 0xff8a2a });
    props.add(this.group, 'lamp', { x: START_X + 9, z: SIDE_Z, color: 0x3cdc5a });
    props.add(this.group, 'barrier', { x: START_X - 14, z: SIDE_Z, rotY: 0.15, color: 0x3cdc5a });

    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < LIGHT_XS.length; i++) {
      const px = POLE_XS[i], pz = POLE_ZS[i];
      parts.push(box(0.28, 4.2, 0.28, px, 2.1, pz));
      parts.push(box(0.4, 1.5, 0.55, px - 0.4, 3.1, pz));
      parts.push(box(1.1, 0.14, 0.14, px - 0.4, 4.1, pz));
    }
    this.poleGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (this.poleGeo) {
      const mesh = new THREE.Mesh(this.poleGeo, mats.std({ color: 0x2b2f36, roughness: 0.55, metalness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    this.lamps = inst.batch('orb', LIGHT_XS.length * 3, { owner: this.group, base: new THREE.Matrix4().makeScale(0.27, 0.27, 0.27) });
    for (let i = 0; i < LIGHT_XS.length; i++) {
      const ys = [3.55, 3.1, 2.65];
      for (let k = 0; k < 3; k++) {
        _m.makeTranslation(POLE_XS[i] - 0.44, ys[k], POLE_ZS[i]);
        this.lamps.setMatrixAt(i * 3 + k, _m);
        this.lamps.setColorAt(i * 3 + k, _c.setHex(0x333333));
      }
    }
    this.startRing = inst.add('ring', { x: START_X, y: 0.06, z: ROAD_Z, scale: 3.2, color: 0x3cdc5a, owner: this.group });
    this.nextRing = inst.add('ring', { x: LIGHT_XS[0], y: 0.06, z: ROAD_Z, scale: 4.5, color: 0xffe23f, owner: this.group });
    this.nextRing.setVisible(false); // road marker: only while a run is on
  }

  /** 0 green, 1 amber, 2 red. Green window is centred on the ideal arrival at WAVE_SPEED. */
  private lightState(i: number, t: number): number {
    const ideal = (LIGHT_XS[i] - START_X) / WAVE_SPEED;
    let phase = (t - (ideal - GREEN / 2)) % PERIOD;
    if (phase < 0) phase += PERIOD;
    return phase < GREEN ? 0 : phase < GREEN + AMBER ? 1 : 2;
  }

  private refreshLamps(t: number) {
    if (!this.lamps) return;
    for (let i = 0; i < LIGHT_XS.length; i++) {
      const s = this.lightState(i, t);
      if (s === this.lastStates[i]) continue;
      this.lastStates[i] = s;
      const on = [0xff3524, 0xffb52e, 0x2dff6a];
      const off = [0x5a120c, 0x5a3d0a, 0x0e4a22];
      for (let k = 0; k < 3; k++) this.lamps.setColorAt(i * 3 + k, _c.setHex(k === s ? on[k] : off[k]));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startRun() {
    if (this.active) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 11 || h >= 19) { this.game.hud.toast('GREEN WAVE CLOSED', 'Opens 11:00 to 19:00'); return; }
    let car = this.game.player.vehicle ?? null;
    if (!car) {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      try {
        car = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, 0.9, ROAD_Z + 1.6), Math.PI / 2, 0x2fd8ff);
        this.loanCar = car;
      } catch { this.game.hud.toast('NO CAR', 'Get in a car to ride the wave'); return; }
    }
    try { car.input.handbrake = false; } catch { /* car gone */ }
    this.active = true;
    this.elapsed = 0; this.remaining = RUN_TIME; this.tickAcc = 0;
    this.cleared = new Array(LIGHT_XS.length).fill(false);
    this.clearedCount = 0;
    this.prevX = car.position.x;
    this.peakSpeed = 0; this.peakAge = 0; this.brakeCool = 0;
    this.lastPenalty.fill(-10);
    this.game.bus.emit('mission', { kind: 'start', id: 'green-wave', text: `Hold ${WAVE_KMH} km/h through 5 lights` });
    this.game.hud.toast('GREEN WAVE', `Hold ${WAVE_KMH} km/h - do not brake`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'green-wave', text: `Next light ${LIGHT_XS[0]}m east` });
  }

  private stopRun(pay: boolean, label: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (pay) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'green wave' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'green-wave' });
      this.game.hud.toast('GREEN WAVE BANKED', `+${PAY.gig} dollars`);
      if (this.clearedCount > this.best) {
        this.best = this.clearedCount;
        try { localStorage.setItem('havocbay-green-wave-best', String(this.best)); } catch { /* private mode */ }
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'green-wave' });
      this.game.hud.toast(label, `${this.clearedCount}/5 lights green`);
    }
  }

  private onTick() {
    const car = this.game.player.vehicle;
    if (!car || car.destroyed) { this.prevX = this.game.player.position.x; return; }
    const p = car.position;
    const sp = Math.abs(car.speed);
    this.brakeCool -= 0.1;
    if (sp > this.peakSpeed) { this.peakSpeed = sp; this.peakAge = 0; }
    else {
      this.peakAge += 0.1;
      if (this.brakeCool <= 0 && sp > 5 && this.peakSpeed > 8 && this.peakAge > 0.3 && sp < this.peakSpeed - 4) {
        this.remaining -= 10;
        this.brakeCool = 1.5;
        this.peakSpeed = sp; this.peakAge = 0;
        this.game.hud.toast('BRAKE!', 'Wave broken - 10 seconds off');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: p });
      }
    }
    if (Math.abs(p.z - ROAD_Z) > 9) { this.prevX = p.x; return; }
    for (let i = 0; i < LIGHT_XS.length; i++) {
      const lx = LIGHT_XS[i];
      if (this.prevX < lx && p.x >= lx) {
        const s = this.lightState(i, this.elapsed);
        if (s === 0 && !this.cleared[i]) {
          this.cleared[i] = true; this.clearedCount++;
          this.game.hud.toast(`GREEN ${this.clearedCount}/5`, 'Perfect speed - keep holding');
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: p });
          if (this.clearedCount >= LIGHT_XS.length) { this.stopRun(true, ''); return; }
        } else if (s === 2 && !this.cleared[i] && this.elapsed - this.lastPenalty[i] > 1.5) {
          this.lastPenalty[i] = this.elapsed;
          this.remaining -= 10;
          this.game.bus.emit('cash', { amount: -20, reason: 'red light' });
          try { (this.game as any).wanted?.addHeat?.(20); } catch { /* wanted optional */ }
          this.game.hud.toast('RED LIGHT!', '10 seconds and 20 dollars');
        } else if (s === 1 && !this.cleared[i]) {
          this.game.hud.toast('AMBER', 'Too late for this light - loop back');
        }
      }
    }
    this.prevX = p.x;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - START_X) * (cam.x - START_X) + (cam.z - ROAD_Z) * (cam.z - ROAD_Z) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    this.refreshLamps(this.active ? this.elapsed : this.game.time);

    const h = this.game.gfx.timeOfDay;
    const open = h >= 11 && h < 19;
    if (!this.active) {
      this.nextRing?.setVisible(false);
      const p = this.game.player.position;
      if (open && !this.game.dead && (p.x - START_X) ** 2 + (p.z - ROAD_Z) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'green-wave-start', x: START_X, y: 1, z: ROAD_Z, r: 8, priority: 3, vehicleOk: true,
          label: `Ride the Green Wave - ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
        this.setHud(`GREEN WAVE ${WAVE_KMH} km/h through 5 lights`);
      } else this.setHud('');
      return;
    }

    this.elapsed += dt;
    this.remaining -= dt;
    if (this.remaining <= 0) { this.remaining = 0; this.stopRun(false, 'TIME UP'); return; }
    this.tickAcc += dt;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      if (this.game.player.vehicle) this.onTick();
    }
    const next = this.cleared.findIndex((c) => !c);
    if (next >= 0 && this.nextRing) { this.nextRing.set(LIGHT_XS[next], 0.06, ROAD_Z, 4.5); this.nextRing.setVisible(true); }
    if (this.nextRing) this.nextRing.setColor(this.lightState(next < 0 ? 0 : next, this.elapsed) === 0 ? 0x3cdc5a : 0xffe23f);
    this.setHud(`GREEN WAVE ${this.clearedCount}/5 - ${Math.ceil(this.remaining)}s - hold ${WAVE_KMH} km/h`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      cleared: this.clearedCount,
      remaining: Math.round(this.remaining * 10) / 10,
      best: this.best,
      waveKmh: WAVE_KMH,
      lights: LIGHT_XS.map((_, i) => this.lightState(i, this.active ? this.elapsed : this.game.time)),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.poleGeo?.dispose(); this.poleGeo = null;
    this.lamps?.dispose(); this.lamps = null;
    this.startRing?.remove(); this.startRing = null;
    this.nextRing?.remove(); this.nextRing = null;
    if (this.loanCar && !this.loanCar.destroyed && this.game.player.vehicle !== this.loanCar) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
    }
    this.loanCar = null;
    delete (this.game as any).greenWave;
  }
}
