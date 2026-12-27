import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Speed-Bump Surf - the bump is the launchpad. Drive the x = -82 road and
// launch off one of six raised bumps: only a bump launch over 12 m/s with
// 0.8 s of airtime scores, a flat-road jump scores nothing. Four clean
// landings bank PAY.gig. 11:00-19:00, phone-friendly: tap-stick driving,
// bumps launch hands-free. Sidewalk dressing 11 m east of the road centre.
const CX = -82, CZ = 348; // start dressing moved 20 m south of the old z = 328: START x 11 m off the x = -82 road, z 20 m off the z = 328 road (bumps stay on the road as the course)
const NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;
const NEED = 4;
const MIN_SPEED = 12;
const MIN_AIR = 0.8;
const RUN_TIME = 120;
const BUMP_Z: number[] = [253, 283, 313, 343, 373, 403];
const START = { x: -71, z: CZ };
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class SpeedBumpSurf implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#35e0ff', size: 9 };
  private startRing: InstHandle | null = null;
  private arrows: InstHandle[] = [];
  private bumps: InstBatch | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private surfCar: Vehicle | null = null;
  private active = false;
  private clean = 0;
  private timeLeft = 0;
  private airborne = false;
  private airT = 0;
  private fromBump = false;
  private sampleAcc = 0;
  private prevZ = 0;
  private havePrev = false;
  private lastLaunch: number[] = new Array(BUMP_Z.length).fill(-10);
  private flatWarned = false;

  constructor(private game: Game) {
    (game as any).speedBumpSurf = this;
    this.group.name = 'speed-bump-surf';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'speedbump-surf', name: 'SURF', glyph: 'S', bg: '#0e7f96',
      rows: () => [
        { t: 'Speed-Bump Surf', s: this.active ? `${this.clean}/${NEED} clean - ${Math.ceil(this.timeLeft)}s` : `${OPEN_H}:00-${CLOSE_H}:00, 4 bump launches for ${PAY.gig} dollars`, c: '#35e0ff' },
        { t: 'Start a run', s: this.active ? 'Run live' : 'Hit bumps over 12 m/s', act: () => this.start() },
      ],
    });
  }

  private build() {
    // Dressing stays on the sidewalks (11 m off centre); only the gantry
    // spans the road, overhead, so both lanes stay drivable.
    const arch = props.add(this.group, 'gantry', { x: CX, z: CZ, text: 'SURF', color: 0x35e0ff });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: START.x, z: CZ, rotY: -Math.PI / 2, text: 'SURF', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: START.x, z: CZ + 7, rotY: -Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'cones', { x: CX - 11, z: CZ - 7, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: START.x, z: CZ + 4 });
    props.add(this.group, 'crates', { x: START.x, z: CZ + 11, rotY: 0.4 });
    props.add(this.group, 'tyres', { x: CX - 11, z: CZ + 11, rotY: -0.3, color: 0x35e0ff });
    // One batch for all six bumps: flat raised strips across the road.
    this.bumps = inst.batch('box', BUMP_Z.length, { owner: this.group, color: 0xffd23f });
    for (let i = 0; i < BUMP_Z.length; i++) {
      _m.compose(_p.set(CX, 0.07, BUMP_Z[i]), _q.identity(), _s.set(12, 0.14, 1.3));
      this.bumps.setMatrixAt(i, _m);
      this.bumps.setColorAt(i, _c.setHex(i % 2 ? 0xff8a1f : 0xffd23f));
    }
    // Approach chevrons on the sidewalk beside the first two bumps.
    for (let i = 0; i < 2; i++) {
      this.arrows.push(inst.add('arrow', { x: START.x, y: 0.05, z: BUMP_Z[i] + 6, rotY: Math.PI, color: 0x35e0ff, owner: this.group }));
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, clean: this.clean,
      timeLeft: Math.ceil(this.timeLeft), airborne: this.airborne,
      airT: +this.airT.toFixed(2), open: this.openHours(), bumps: BUMP_Z.length,
    };
  }

  private liveCar(): Vehicle | null {
    const pv = this.game.player?.vehicle ?? null;
    if (pv && !pv.destroyed) return pv;
    const sc = this.surfCar;
    if (sc && !sc.destroyed && (this.game as any).vehicles?.includes?.(sc)) return sc;
    return null;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.openHours()) { this.game.hud.toast('SURF CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.game.player?.vehicle && this.surfCar && !this.surfCar.destroyed && this.game.player?.vehicle !== this.surfCar) {
      this.removeSurfCar();
    }
    if (!this.game.player?.vehicle && !this.surfCar) {
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
      if (typeof spawn === 'function') {
        try { this.surfCar = spawn.call(this.game, kind, new THREE.Vector3(CX, 0.9, 238), 0, 0x35e0ff); } catch { this.surfCar = null; }
      }
    }
    this.active = true; if (this.arch) this.arch.visible = true; this.clean = 0; this.timeLeft = RUN_TIME;
    this.airborne = false; this.fromBump = false; this.airT = 0; this.havePrev = false; this.flatWarned = false;
    this.lastLaunch.fill(-10);
    this.game.bus.emit('mission', { kind: 'start', id: 'speed-bump-surf', text: `Launch off ${NEED} bumps for ${PAY.gig} dollars` });
    this.game.hud.toast('SPEED-BUMP SURF!', `Launch off ${NEED} bumps over 12 m/s - ${MIN_AIR}s air pays`);
  }

  private removeSurfCar() {
    const sc = this.surfCar; this.surfCar = null;
    if (!sc || sc.destroyed) return;
    if (this.game.player?.vehicle === sc) return; // never pull the car under the player
    try { this.game.removeVehicle(sc); } catch { /* already gone */ }
  }

  private stop(ok: boolean) {
    if (!this.active) return;
    this.active = false; if (this.arch) this.arch.visible = false; this.airborne = false; this.fromBump = false;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'speed-bump surf' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'speed-bump-surf', text: `${NEED} clean bump launches - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `${NEED} clean launches - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'speed-bump-surf', text: `${this.clean}/${NEED} clean launches` });
      this.game.hud.toast('RUN OVER', `${this.clean}/${NEED} clean launches - no gig`);
    }
    this.setHud('');
    this.removeSurfCar();
  }

  private launch(v: Vehicle, idx: number) {
    try {
      const lv = v.body.linvel();
      v.body.wakeUp();
      const vy = Math.max(lv.y, Math.min(11.5, 9.2 + (Math.abs(v.speed) - MIN_SPEED) * 0.15));
      v.body.setLinvel({ x: lv.x, y: vy, z: lv.z }, true);
    } catch { return; }
    this.airborne = true; this.airT = 0; this.fromBump = true;
    this.lastLaunch[idx] = this.game.time;
    this.game.hud.toast('LAUNCH!', `Bump ${idx + 1} - hold ${MIN_AIR}s of air`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private land(v: Vehicle) {
    const air = this.airT;
    this.airborne = false;
    if (this.fromBump) {
      this.fromBump = false;
      if (air >= MIN_AIR && v.upright >= 0.82) {
        this.clean++;
        this.game.hud.toast(`CLEAN LANDING ${this.clean}/${NEED}`, `${air.toFixed(1)}s of air - ${this.clean === NEED ? 'gig!' : 'one more bump'}`);
        if (this.clean >= NEED) { this.stop(true); return; }
      } else if (v.upright < 0.82) {
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.game.hud.toast('TWO WHEELS!', 'Bad landing - 10 seconds gone');
      } else {
        this.game.hud.toast('SHORT AIR', `${air.toFixed(1)}s - need ${MIN_AIR}s over the bump`);
      }
    } else if (air >= 0.5 && !this.flatWarned) {
      this.flatWarned = true;
      this.game.hud.toast('FLAT ROAD', 'Air only counts off a bump - score 0');
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.active) this.setHud(''); return; }

    const p = this.game.player?.position;
    if (this.openHours()) this.game.frameBlips.push(this.blip);

    if (!this.active) {
      if (p && !this.game.dead && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'speed-bump-surf', x: START.x, y: 1, z: START.z, r: 5, priority: 3, vehicleOk: true,
          label: `Speed-Bump Surf - ${NEED} launches, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`SURF - ${NEED} bump launches over 12 m/s, ${PAY.gig} dollars`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }

    const v = this.liveCar();
    if (!v) { this.setHud(`SURF ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s - get in a car`); return; }

    // Bump crossing: a z-plane flip inside the road band launches the car.
    if (!this.airborne && v.grounded >= 1) {
      const pos = v.position;
      if (this.havePrev && Math.abs(pos.x - CX) <= 7.5 && Math.abs(v.speed) > MIN_SPEED) {
        for (let i = 0; i < BUMP_Z.length; i++) {
          if (this.game.time - this.lastLaunch[i] < 2) continue;
          if ((this.prevZ - BUMP_Z[i]) * (pos.z - BUMP_Z[i]) < 0) { this.launch(v, i); break; }
        }
      }
      this.prevZ = pos.z; this.havePrev = true;
    }

    // Airtime: sampled at 10 Hz, and only near a bump or while airborne.
    if (this.airborne) {
      let nearBump = false;
      const pos = v.position;
      for (let i = 0; i < BUMP_Z.length; i++) if (Math.abs(pos.z - BUMP_Z[i]) < 45) { nearBump = true; break; }
      if (nearBump || v.grounded === 0) {
        this.sampleAcc += d;
        while (this.sampleAcc >= 0.1) {
          this.sampleAcc -= 0.1;
          if (v.grounded === 0) this.airT += 0.1;
          else if (v.grounded >= 2) { this.land(v); this.sampleAcc = 0; break; }
        }
      }
      if (this.airborne && v.grounded >= 2 && this.sampleAcc < 0.1) { /* landing handled above */ }
    } else {
      this.sampleAcc = 0;
    }

    if (this.active) {
      this.setHud(this.airborne
        ? `SURF ${this.clean}/${NEED} - ${this.airT.toFixed(1)}s AIR - ${Math.ceil(this.timeLeft)}s`
        : `SURF ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s - hit a bump over 12 m/s`);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false; if (this.arch) this.arch.visible = false;
    this.removeSurfCar();
    this.bumps?.dispose(); this.bumps = null;
    this.startRing?.remove(); this.startRing = null;
    for (const a of this.arrows) a.remove(); this.arrows.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const g of this.geos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).speedBumpSurf;
  }
}
