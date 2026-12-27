import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const PAD = { x: -18, z: -64 };
const SPAWN = { x: -18, z: -59 };
const PARK = { x: -41, z: 22 };
const TEST_TIME = 180;
const STORE_KEY = 'havocbay-academy';
const NEAR = 300;

const CONES: { x: number; z: number }[] = [
  { x: -24, z: -51 }, { x: -12, z: -43 }, { x: -24, z: -35 },
  { x: -12, z: -27 }, { x: -24, z: -19 }, { x: -12, z: -11 },
];

export class DrivingAcademy implements System {
  static anchor = { x: PAD.x, z: PAD.z, r: 80 };
  private group = new THREE.Group();
  private cones!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: PAD.x, z: PAD.z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private base = 0;
  private disposed = false;
  private active = false;
  private ownedCar: Vehicle | null = null;
  private propCar: Vehicle | null = null;
  private useOwned = false;
  private timeLeft = 0;
  private score = 100;
  private coneState: number[] = []; // 0 pending, 1 cleared, 2 hit
  private coneIdx = 0;
  private prevZ = 0;
  private parkT = 0;
  private outT = 0;
  private passes = 0;
  private best = 0;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  constructor(private game: Game) {
    (game as any).drivingAcademy = this;
    this.group.name = 'driving-academy';
    try { const y = game.city.heightAt(PAD.x, PAD.z); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.load();
    this.buildPad();
    this.cones = inst.batch(prop('coneUnit'), CONES.length, {
      owner: this.group,
      base: new THREE.Matrix4().makeScale(0.38, 0.8, 0.38),
      color: 0xff6a00,
    });
    // At rest: only the ACADEMY sign and this 2.5 m ring at the pad.
    this.ring = inst.add('ring', { x: PAD.x, y: this.base + 0.06, z: PAD.z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.refreshCones(0);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, score: this.score,
      cone: this.coneIdx, timeLeft: Math.ceil(this.timeLeft), passes: this.passes, best: this.best,
    };
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}'); this.passes = Math.max(0, Number(s.passes) || 0); this.best = Math.max(0, Number(s.best) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ passes: this.passes, best: this.best })); } catch { /* private mode */ }
  }

  private buildPad() {
    // No pad: the plaza is paved. Idle shows only the ACADEMY sign; the
    // cones and the park ring appear only while a test runs.
    props.add(this.group, 'sign', { x: PAD.x, z: PAD.z, rotY: Math.PI / 2, text: 'DRIVING\nACADEMY', color: 0xffd23f });
  }

  private refreshCones(t: number) {
    for (let i = 0; i < CONES.length; i++) {
      const s = this.active && i === this.coneIdx ? 1 + Math.sin(t * 6) * 0.15 : 1;
      this.quat.identity();
      this.pos.set(CONES[i].x, this.base, CONES[i].z);
      this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.cones.setMatrixAt(i, this.mat);
      const st = this.coneState[i] ?? 0;
      const hex = st === 2 ? 0xff2244 : st === 1 ? 0x3cdc5a : this.active && i === this.coneIdx ? 0x2fa84f : 0xff6a00;
      this.tmpColor.setHex(hex);
      this.cones.setColorAt(i, this.tmpColor);
    }
    this.cones.visible = this.active;
    this.cones.instanceMatrix.needsUpdate = true;
    if (this.cones.instanceColor) this.cones.instanceColor.needsUpdate = true;
  }

  private startTest() {
    if (this.active || this.game.dead) return;
    let car: Vehicle | null = null;
    this.useOwned = false;
    if ('sedan' in VEHICLE_SPECS) {
      try {
        car = this.game.spawnVehicle('sedan', new THREE.Vector3(SPAWN.x, this.base + 1.1, SPAWN.z), 0, 0xffd23f);
      } catch { car = null; }
    }
    if (!car) {
      // Fall back to the player's current car if no sedan can be spawned.
      const cur = this.game.player.vehicle;
      if (!cur || cur.destroyed) { this.game.hud.toast('NO TEST CAR', 'Step back and try again'); return; }
      car = cur; this.useOwned = true;
    }
    this.ownedCar = car;
    this.propCar = null;
    try {
      this.propCar = this.game.spawnVehicle('sedan', new THREE.Vector3(PARK.x - 6, this.base + 1.1, PARK.z), 0, 0x8a9ab0);
      this.propCar.input.handbrake = true;
    } catch { /* prop car is decoration only */ }
    this.active = true;
    this.timeLeft = TEST_TIME;
    this.score = 100;
    this.coneState = CONES.map(() => 0);
    this.coneIdx = 0;
    this.parkT = 0;
    this.outT = 0;
    this.prevZ = car.position.z;
    this.refreshCones(this.game.time);
    this.game.bus.emit('mission', { kind: 'start', id: 'driving-academy', text: 'Academy test: slalom, then park in the ring' });
    this.game.hud.toast('DRIVING ACADEMY', 'Slalom through 6 cones, then park in the ring. 3 minutes.');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private endTest(passed: boolean, reason: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: passed ? 'pass' : 'fail', id: 'driving-academy' });
    if (passed) {
      this.passes++;
      this.best = Math.max(this.best, this.score);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Driving academy pass' });
      this.awardDriving();
      this.game.hud.toast('ACADEMY PASSED!', `Score ${this.score}. +${PAY.job} dollars, driving +10. Passes: ${this.passes}`);
    } else {
      this.game.hud.toast('TEST FAILED', reason);
    }
    this.refreshCones(this.game.time);
    if (this.ownedCar && !this.useOwned && !this.ownedCar.destroyed && this.game.player.vehicle !== this.ownedCar) {
      try { this.game.removeVehicle(this.ownedCar); } catch { /* already gone */ }
    }
    this.ownedCar = null;
    if (this.propCar && !this.propCar.destroyed && this.game.player.vehicle !== this.propCar) {
      try { this.game.removeVehicle(this.propCar); } catch { /* already gone */ }
    }
    this.propCar = null;
    this.setHud('');
  }

  private awardDriving() {
    const skills: any = (this.game as any).skills;
    let done = false;
    if (skills && typeof skills.award === 'function') {
      try { skills.award('driving', 10); done = true; } catch { done = false; }
    }
    if (!done && skills && typeof skills.driving === 'number') {
      try { skills.driving = Math.min(100, skills.driving + 10); } catch { /* skills not ready */ }
    }
  }

  private updateTest(dt: number) {
    const car = this.ownedCar;
    if (!car || car.destroyed) { this.endTest(false, 'The test car was wrecked'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endTest(false, 'Time is up'); return; }
    if (this.game.player.vehicle !== car) {
      this.outT += dt;
      if (this.outT > 5) { this.endTest(false, 'You left the test car'); return; }
    } else this.outT = 0;
    const p = car.position;
    if (this.coneIdx < CONES.length) {
      const cone = CONES[this.coneIdx];
      const crossed = (this.prevZ - cone.z) * (p.z - cone.z) < 0 || Math.abs(p.z - cone.z) < 0.05 && this.prevZ !== p.z;
      if (crossed) {
        if (Math.abs(p.x - cone.x) < 1.4) {
          this.coneState[this.coneIdx] = 2;
          this.score = Math.max(0, this.score - 20);
          this.game.hud.toast('CONE HIT', `-20 points. Score ${this.score}`);
        } else this.coneState[this.coneIdx] = 1;
        this.coneIdx++;
        this.refreshCones(this.game.time);
        if (this.coneIdx >= CONES.length) {
          this.game.hud.toast('SLALOM DONE', 'Now park in the gold ring');
        }
      }
    } else if (Math.hypot(p.x - PARK.x, p.z - PARK.z) < 2.2 && Math.abs(car.speed) < 1) {
      this.parkT += dt;
      if (this.parkT >= 2) {
        this.score = Math.min(100, this.score + 20);
        this.endTest(this.score >= 70, this.score >= 70 ? '' : `Score ${this.score} is below 70`);
        return;
      }
    } else this.parkT = 0;
    this.prevZ = p.z;
    const phase = this.coneIdx < CONES.length ? `Cone ${Math.min(this.coneIdx + 1, CONES.length)}/6` : this.parkT > 0 ? `Parking ${this.parkT.toFixed(1)}/2 s` : 'Park in the ring';
    this.setHud(`ACADEMY TEST  ${phase}  ·  Score ${this.score}  ·  ${Math.floor(this.timeLeft / 60)}:${String(Math.floor(this.timeLeft % 60)).padStart(2, '0')} left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - PAD.x, cam.z - PAD.z) < NEAR;
    this.group.visible = near || this.active;
    if (!near && !this.active) return;
    if (this.active) {
      this.ring.setVisible(true);
      this.ring.set(PARK.x, this.base + 0.06, PARK.z, 3.2 * (1 + Math.sin(this.game.time * 5) * 0.08));
      this.ring.setColor(0x2fa84f);
      const target = this.coneIdx < CONES.length ? CONES[this.coneIdx] : PARK;
      this.blip.x = target.x; this.blip.z = target.z; this.blip.color = '#2fa84f';
      this.game.frameBlips.push(this.blip);
      this.updateTest(dt);
      return;
    }
    if (this.coneIdx !== 0 || this.coneState.length) { this.coneIdx = 0; this.coneState = []; this.refreshCones(this.game.time); }
    this.ring.setVisible(true);
    this.ring.set(PAD.x, this.base + 0.06, PAD.z, 2.5);
    this.ring.setColor(0xffd23f);
    this.blip.x = PAD.x; this.blip.z = PAD.z; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - PAD.x, p.z - PAD.z) < 7) {
      (this.game as any).interact?.offer({
        id: 'driving-academy', x: PAD.x, y: this.base + 1, z: PAD.z, r: 7, priority: 3,
        label: `Take the academy test - ${PAY.job} dollars on a pass${this.passes ? ` (${this.passes} passed)` : ''}`,
        act: () => this.startTest(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.ownedCar && !this.ownedCar.destroyed && this.game.player.vehicle !== this.ownedCar) {
      try { this.game.removeVehicle(this.ownedCar); } catch { /* already gone */ }
    }
    if (this.propCar && !this.propCar.destroyed && this.game.player.vehicle !== this.propCar) {
      try { this.game.removeVehicle(this.propCar); } catch { /* already gone */ }
    }
    this.ownedCar = null; this.propCar = null;
    this.cones?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).drivingAcademy;
  }
}
