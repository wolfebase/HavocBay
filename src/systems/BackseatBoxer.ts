import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 164, CZ = -186;          // road runs along z at x = 164 and along x at z = -164; start 22 m south of it
const SX = 176;                     // pavement east of the road centre (x = 164)
const X_LANE = 160.8;               // taxi lane, 3.2 m west of centre so the other lane stays free
const Z_LO = -212, Z_HI = -160;
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const DURATION = 180;               // 3-minute ride
const TARGET = 6;                   // mirror-checked punches to win the cab
const SAMPLE = 0.1;                // 10 Hz mirror check, only while the ride is live
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();

/** The fun is a fight in a moving cab: the driver only fights back while he is
 *  looking in the mirror, so you wait for the mirror check, punch once, and he
 *  swerves. A punch while he watches the road costs 10 s (three cost the ride). */
export class BackseatBoxer implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private taxiRing!: InstHandle;
  private blip: Blip = { x: SX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = DURATION;
  private punches = 0;
  private badPunches = 0;
  private mirror = false;
  private phaseT = 0;               // time left in the current road / mirror phase
  private sampleAcc = 0;
  private dir = 1;                  // travel direction along z
  private swerveT = 0;             // >0: driver is swerving after a punch
  private swerveDir = 1;
  private heatCd = 0;
  private taxi: Vehicle | null = null;
  private driver: CharacterModel | null = null;
  private driverClip = '';

  constructor(private game: Game) {
    (game as any).backseatBoxer = this;
    void (game as any).pedestrians?.peds; void (game as any).wanted?.level; void game.player?.position; // verified first
    this.group.name = 'backseat-boxer';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(X_LANE, 0.05, Z_LO + 4 + i * 7.4);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xffd23f));
    }
    this.rings.visible = false; // taxi-lane markers only while a ride is live
    this.taxiRing = inst.add('ring', { x: SX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    // At rest: one BOXER sign only (the 2.5 m ring is added in the constructor).
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BOXER', color: 0xffd23f });
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CAB CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    this.active = true; this.timeLeft = DURATION; this.punches = 0; this.badPunches = 0;
    this.mirror = false; this.phaseT = 1.6 + Math.random() * 0.8; this.sampleAcc = 0;
    this.dir = 1; this.swerveT = 0; this.heatCd = 0;
    this.rings.visible = true;
    this.spawnTaxi();
    this.spawnDriver();
    this.game.bus.emit('mission', { kind: 'start', id: 'backseat-boxer', text: 'Land 6 mirror-checked punches in the moving cab' });
    this.game.hud.toast('BACKSEAT BOXER', 'Wait for the mirror check, then punch - road-watch punches cost 10 s');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(SX, 1, CZ) });
  }

  stop(won = false) {
    if (!this.active) { this.clearTaxi(); return; }
    this.active = false; this.mirror = false;
    this.rings.visible = false;
    this.taxiRing.set(SX, 0.06, CZ, 2.5);
    this.taxiRing.setColor(0xffd23f);
    this.clearTaxi();
    this.setHud('');
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'backseat-boxer', text: `Cab won - +${PAY.gig} dollars` });
      this.game.hud.toast('CAB WON!', `${TARGET} mirror punches - +${PAY.gig} dollars`);
    }
  }

  busy(): boolean { return this.active; }

  private spawnTaxi() {
    this.clearTaxi();
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    const v = this.game.spawnVehicle('taxi', new THREE.Vector3(X_LANE, 0.9, CZ + 8), 0, 0xffd23f);
    v.driver = 'ai';
    v.input.handbrake = true;
    this.taxi = v;
  }

  private spawnDriver() {
    this.clearDriver();
    const d = new CharacterModel(MODELS.man);
    d.applyLook(randomLook('worker', false, () => 0.3));
    d.whenReady.then(() => { if (!this.disposed && this.driver === d) d.play('drive', 0); }).catch(() => {});
    this.driver = d;
    this.driverClip = 'drive';
    this.group.add(d.object);
  }

  private clearTaxi() {
    const v = this.taxi; this.taxi = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.clearDriver();
  }

  private clearDriver() {
    if (this.driver) { this.group.remove(this.driver.object); this.driver = null; this.driverClip = ''; }
  }

  /** 10 Hz: advance the road-watch / mirror-check cycle and flag the window. */
  private sample() {
    this.phaseT -= SAMPLE;
    if (this.phaseT <= 0) {
      this.mirror = !this.mirror;
      this.phaseT = this.mirror ? 0.9 + Math.random() * 0.3 : 1.6 + Math.random() * 1.0;
    }
  }

  private punch() {
    if (!this.active || !this.taxi || this.taxi.destroyed) return;
    if (this.mirror) {
      this.punches++;
      this.swerveT = 1.2; this.swerveDir = Math.random() < 0.5 ? -1 : 1;
      if (this.driver) { this.driver.play('hit', 0.05); this.driverClip = 'hit'; }
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(this.taxi.position.x, 1, this.taxi.position.z) });
      this.game.hud.toast(`PUNCH ${this.punches}/${TARGET}!`, 'Mirror check - he swerves, you stay in');
      if (Math.abs(this.taxi.speed) > 8 && this.heatCd <= 0) {
        this.heatCd = 3;
        try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
        this.game.hud.toast('SWERVE!', 'Fast swerve over 8 m/s - +10 heat');
      }
      if (this.punches >= TARGET) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'backseat boxer gig' });
        this.stop(true);
      }
    } else {
      this.badPunches++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.swerveT = 1.6; this.swerveDir = Math.random() < 0.5 ? -1 : 1;
      if (this.driver) { this.driver.play('punch', 0.05); this.driverClip = 'punch'; }
      try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
      this.game.hud.toast('ROAD WATCH!', `He fights back -10 s, +10 heat (${this.badPunches}/3 bad punches)`);
      if (this.badPunches >= 3) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'backseat-boxer', text: 'Three road-watch punches - ride lost' });
        this.game.hud.toast('RIDE LOST', 'Three punches while he watched the road');
        this.stop(false);
      }
    }
  }

  private steerTaxi(d: number) {
    const v = this.taxi;
    if (!v || v.destroyed) { this.spawnTaxi(); return; }
    const p = v.position;
    if (p.z > Z_HI) this.dir = -1; else if (p.z < Z_LO) this.dir = 1;
    const pp = this.game.player.position;
    const dist = (pp.x - p.x) ** 2 + (pp.z - p.z) ** 2;
    if (dist > 324) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; return; } // wait for the player to catch up
    v.input.handbrake = false;
    v.input.throttle = this.dir * 0.18;
    let steer = steerLane(v, 'x', X_LANE);
    if (this.swerveT > 0) { this.swerveT -= d; steer += this.swerveDir * 0.55 * Math.min(1, this.swerveT); }
    v.input.steer = Math.max(-1, Math.min(1, steer));
    if (v.health <= 0) this.spawnTaxi();
    // hard hit over 8 m/s
    this.heatCd = Math.max(0, this.heatCd - d);
    if (v.impact > 8 && this.heatCd <= 0) {
      this.heatCd = 3;
      try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
      this.game.hud.toast('CAB CRASH!', 'Swerve hit over 8 m/s - +10 heat');
    }
  }

  private syncDriver(dt: number) {
    const v = this.taxi, d = this.driver;
    if (!v || !d || v.destroyed) return;
    d.update(dt);
    const p = v.position;
    _q.copy(v.quaternion);
    _v.set(0.55, 0.75, 0.7).applyQuaternion(_q);
    d.object.position.set(p.x + _v.x, p.y + _v.y, p.z + _v.z);
    const f = v.forward(_v);
    const yaw = Math.atan2(f.x, f.z) + (this.mirror ? -0.9 : 0);
    d.object.rotation.y = yaw;
    if (this.driverClip === 'hit' || this.driverClip === 'punch') {
      this.driverClip = ''; // one-shot played; fall back to driving pose next frame
    }
    if (!this.driverClip) { d.play('drive', 0.1); this.driverClip = 'drive'; }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (this.active) {
      this.timeLeft -= d;
      this.sampleAcc += d;
      if (this.sampleAcc >= SAMPLE) { this.sampleAcc = 0; this.sample(); }
      this.steerTaxi(d);
      if (this.taxi && !this.taxi.destroyed) {
        const p = this.taxi.position;
        this.taxiRing.set(p.x, 0.06, p.z, 2.5);
        this.taxiRing.setColor(this.mirror ? 0x3cdc5a : 0xff4444);
      }
      if (dx * dx + dz * dz < 14400) this.syncDriver(d);
      if (this.game.player.vehicle === this.taxi) {
        this.game.hud.toast('BACKSEAT ONLY', 'Step out of the cab and punch from the back seat');
        this.stop(false);
        return;
      }
      if (this.timeLeft <= 0 && this.active) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'backseat-boxer', text: `${this.punches} of ${TARGET} punches - time ran out` });
        this.game.hud.toast('TIME UP', `${this.punches} of ${TARGET} punches - no gig`);
        this.stop(false);
        return;
      }
      if (this.taxi) { this.blip.x = this.taxi.position.x; this.blip.z = this.taxi.position.z; }
      this.game.frameBlips.push(this.blip);
      this.setHud(`BOXER ${this.punches}/${TARGET} ${this.mirror ? 'MIRROR - PUNCH!' : 'ROAD WATCH - wait'} - stay beside the cab - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
      // punch offer follows the moving cab (tap on phones, E on desktop)
      if (this.taxi && !this.taxi.destroyed) {
        const p = this.taxi.position;
        if ((this.game.player.position.x - p.x) ** 2 + (this.game.player.position.z - p.z) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'backseat-boxer-punch', x: p.x, y: 1, z: p.z, r: 7, priority: 5,
            label: this.mirror ? `PUNCH the driver! Mirror check - ${this.punches}/${TARGET}` : `PUNCH (road watch - risky, ${this.punches}/${TARGET})`,
            act: () => this.punch(),
          });
        }
      }
    } else {
      this.taxiRing.set(SX, 0.06, CZ, 2.5);
      this.taxiRing.setColor(0xffd23f);
      this.setHud(near && (this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 900
        ? `BACKSEAT BOXER - ${OPEN_H}:00-${CLOSE_H}:00 - 6 mirror punches pay ${PAY.gig} dollars` : '');
      this.blip.x = SX; this.blip.z = CZ;
      if (near) this.game.frameBlips.push(this.blip);
      if ((this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'backseat-boxer-start', x: SX, y: 1, z: CZ, r: 12, priority: 4,
          label: this.open() ? `Ride the cab - 6 mirror punches pay ${PAY.gig} dollars` : 'Backseat Boxer opens 12:00-20:00',
          act: () => this.start(),
        });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, punches: this.punches, target: TARGET, mirror: this.mirror, badPunches: this.badPunches, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(), taxi: !!this.taxi, driver: !!this.driver };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearTaxi();
    this.game.gfx.scene.remove(this.group);
    this.rings?.dispose();
    this.taxiRing?.remove();
    this.hud?.remove();
    delete (this.game as any).backseatBoxer;
  }
}
