import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 82, CZ = 184;          // road runs along z at x = 82; stall strip moved +20 m along the sidewalk (z 184 is 20 m off the z = 164 road)
const SX = 93;                    // sidewalk 11 m off the road centre
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const DURATION = 180;             // 3-minute dance
const TARGET = 40;                // synced seconds needed to bank the gig
const DELAY = 2;                  // seconds behind the rival
const SAMPLE = 0.1;               // 10 Hz mirror check
const DELAY_SAMPLES = Math.round(DELAY / SAMPLE);
const TOL = 0.38;                  // |steer difference| that still counts as a match
const Z_LO = 118, Z_HI = 222;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

/** The fun is a delayed mirror: the rival dances a steering pattern down the marked
 *  road and your car scores only when your steering matches the rival's steering
 *  from 2 s ago - dance on memory and feel, not on a blip. */
export class FenderBallet implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private blip: Blip = { x: SX, z: CZ, color: '#ff3b8d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = DURATION;
  private elapsed = 0;
  private hold = 0;              // synced seconds banked toward TARGET
  private desyncT = 0;           // seconds of bad mirror in a row
  private synced = false;
  private sampleAcc = 0;
  private hist: number[] = [];   // rival steer, one entry per SAMPLE, oldest first
  private rival: Vehicle | null = null;
  private playerCar: Vehicle | null = null;  // spawned only when the player has no car
  private dir = 1;               // rival direction of travel along z
  private crashCd = 0;
  private best = 0;
  private arch: THREE.Group | null = null;

  constructor(private game: Game) {
    (game as any).fenderBallet = this;
    this.group.name = 'fender-ballet';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 12, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.layoutRings();
    try { this.best = Number(localStorage.getItem('havocbay-fender-best') || 0) || 0; } catch { /* first run */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const arch = props.add(this.group, 'gantrywide', { x: CX, z: CZ - 24, text: 'FENDER BALLET', color: 0xff3b8d });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: SX, z: CZ, rotY: -Math.PI / 2, text: 'FENDER BALLET', color: 0xff3b8d });
    props.add(this.group, 'stall', { x: SX + 2, z: CZ, rotY: -Math.PI / 2, text: 'FENDER BALLET', color: 0xff3b8d });
    props.add(this.group, 'cones', { x: SX + 2, z: CZ + 5, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: SX + 2, z: CZ - 5, rotY: Math.PI / 2 });
    props.add(this.group, 'lamp', { x: SX + 2, z: CZ + 8 });
    props.add(this.group, 'lamp', { x: SX + 2, z: CZ - 8 });
    props.add(this.group, 'barrier', { x: SX + 1, z: CZ + 11, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: SX + 1, z: CZ - 11, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: SX + 3, z: CZ + 3.4, rotY: 0.3 });
    props.add(this.group, 'tyres', { x: SX + 3, z: CZ - 3.4, rotY: 0.2 });
    // start marker on the road edge, visible even when no dance is live
    inst.add('ring', { x: CX - 6.5, y: 0.06, z: CZ, scale: 2.4, color: 0xff3b8d, owner: this.group });
    inst.add('arrow', { x: CX, y: 3.2, z: CZ, scale: 0.7, color: 0xff3b8d, owner: this.group });
  }

  private layoutRings() {
    for (let i = 0; i < 12; i++) {
      const z = Z_LO + 4 + i * 9.5;
      const x = i % 2 === 0 ? CX - 6.5 : CX + 6.5;
      _m.makeTranslation(x, 0.05, z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0xff3b8d));
    }
    this.rings.instanceMatrix.needsUpdate = false;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('DANCE CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    this.active = true; this.timeLeft = DURATION; this.elapsed = 0;
    this.hold = 0; this.desyncT = 0; this.synced = false; this.sampleAcc = 0;
    this.hist.length = 0; this.dir = 1; this.crashCd = 0;
    if (this.arch) this.arch.visible = true;
    this.spawnRival();
    const pv = this.game.player.vehicle;
    if (!pv) {
      this.playerCar = this.game.spawnVehicle('sedan', new THREE.Vector3(CX, 0.9, CZ + 18), 0, 0x2fd8ff);
      this.playerCar.input.handbrake = true;
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'fender-ballet', text: 'Mirror the rival, 2 seconds behind, for 40 seconds' });
    this.game.hud.toast('FENDER BALLET', 'Mirror the rival steer, 2 s behind - hold 40 s for the gig');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
  }

  stop(won = false) {
    if (this.arch) this.arch.visible = false;
    if (!this.active) { this.clearCars(); return; }
    this.active = false;
    if (this.rival) this.rival.input.throttle = 0, this.rival.input.steer = 0, this.rival.input.handbrake = true;
    this.clearCars();
    this.setHud('');
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'fender-ballet', text: `40 s mirrored - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `40 seconds mirrored - +${PAY.gig} dollars`);
    }
  }

  busy(): boolean { return this.active; }

  private spawnRival() {
    this.clearRival();
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 0.9, Z_LO + 6), 0, 0xff3b8d);
    v.driver = 'ai';
    this.rival = v;
  }

  private clearRival() {
    const v = this.rival; this.rival = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  private clearCars() {
    this.clearRival();
    const v = this.playerCar; this.playerCar = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  /** Rival steering schedule: two sines plus a centre-keeping term, recorded as set. */
  private rivalSteer(t: number, x: number, z: number): number {
    if (z > Z_HI) this.dir = -1; else if (z < Z_LO) this.dir = 1;
    let s = 0.55 * Math.sin(t * 0.9) + 0.35 * Math.sin(t * 1.7 + 1.3);
    s -= this.dir * Math.max(-0.25, Math.min(0.25, (CX - x) * 0.1));
    if (Math.abs(x - CX) > 7) s = Math.sign(x - CX) * this.dir * 0.9;
    return Math.max(-1, Math.min(1, s));
  }

  private sample() {
    const r = this.rival;
    const steer = r && !r.destroyed ? r.input.steer : 0;
    this.hist.push(steer);
    if (this.hist.length > 240) this.hist.shift();   // keep 24 s of history
    if (!this.active || this.hist.length <= DELAY_SAMPLES + 1) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.synced = false; return; }
    const target = this.hist[this.hist.length - 1 - DELAY_SAMPLES]!;
    const ok = Math.abs(pv.input.steer - target) <= TOL && Math.abs(pv.speed) > 3;
    if (ok) {
      this.synced = true; this.desyncT = Math.max(0, this.desyncT - SAMPLE);
      this.hold += SAMPLE;
      if (this.hold >= TARGET) this.finish();
    } else {
      this.synced = false; this.desyncT += SAMPLE;
      if (this.desyncT > 3) {
        this.desyncT = 0; this.hold = Math.max(0, this.hold - 10);
        this.game.hud.toast('DESYNC!', 'Mirror slipped for 3 s - 10 s of hold lost');
      }
    }
  }

  private finish() {
    if (this.hold > this.best) {
      this.best = this.hold;
      try { localStorage.setItem('havocbay-fender-best', String(Math.round(this.best))); } catch { /* private mode */ }
    }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fender ballet gig' });
    this.stop(true);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.crashCd = Math.max(0, this.crashCd - d);
    if (this.active) {
      this.elapsed += d; this.timeLeft -= d;
      // drive the rival hands-free and keep its steer in the history
      const r = this.rival;
      if (r && !r.destroyed) {
        const p = r.position;
        r.input.throttle = this.dir * 0.4;
        r.input.steer = this.rivalSteer(this.elapsed, p.x, p.z);
        r.input.handbrake = false;
        if (r.health <= 0 || r.destroyed) this.spawnRival();
      } else this.spawnRival();
      // collision over 8 m/s: speed lost in a step
      const pv = this.game.player.vehicle;
      if (pv && !pv.destroyed && pv.impact > 8 && this.crashCd <= 0) {
        this.crashCd = 3;
        try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
        this.game.hud.toast('FENDER BENDER!', 'Hard hit over 8 m/s - +10 heat');
      }
      this.sampleAcc += d;
      if (this.sampleAcc >= SAMPLE) { this.sampleAcc = 0; this.sample(); }
      if (this.timeLeft <= 0 && this.active) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'fender-ballet', text: `${Math.round(this.hold)} s mirrored - gig needs ${TARGET} s` });
        this.game.hud.toast('DANCE OVER', `${Math.round(this.hold)} of ${TARGET} s mirrored - no gig`);
        this.stop(false);
      }
      this.game.frameBlips.push(this.blip);
      this.setHud(`FENDER BALLET ${Math.round(this.hold)}/${TARGET}s ${this.synced ? 'IN SYNC' : 'OUT OF SYNC'} - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    } else {
      this.setHud(near && (this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 900
        ? `FENDER BALLET - ${OPEN_H}:00-${CLOSE_H}:00 - mirror the rival 2 s behind, ${TARGET}s pays ${PAY.gig} dollars` : '');
      if (near) this.game.frameBlips.push(this.blip);
      // offer only while open; the label says so when shut
      if ((this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'fender-ballet-start', x: SX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: this.open() ? `Start the dance - mirror 2 s behind, ${TARGET}s pays ${PAY.gig} dollars` : 'Fender Ballet opens 12:00-20:00',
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
    return { active: this.active, visible: this.group.visible, hold: Math.round(this.hold), target: TARGET, timeLeft: Math.max(0, Math.round(this.timeLeft)), synced: this.synced, best: Math.round(this.best), open: this.open(), rival: !!this.rival };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.rings?.dispose();
    this.hud?.remove();
    delete (this.game as any).fenderBallet;
  }
}
