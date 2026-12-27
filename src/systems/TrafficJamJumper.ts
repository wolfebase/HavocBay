/**
 * S1294 - Traffic Jam Jumper. 08:00-18:00, sign at (-52, -68) in the downtown
 * plaza; the 200 m jam itself runs on the real road z = -82, spawned only
 * while a run is live. Without a run a visitor sees only that one sign - the
 * start/finish rings and every other kit part appear only while a run is live.
 * A vehicleOk offer starts a 3-minute jump: thread a 200 m jam of 8 stopped
 * cars (local spawnVehicle fallback - Traffic has drivers/adopt only, no jam
 * API) and bank near-misses: a clean pass within 2 m of a stopped car pays
 * PAY.petty, 3 in a chain without braking pays double, 6 banks PAY.big.
 * An ambulance crosses the jam every 30 s; clipping it costs 10 s and 25 heat.
 * Stopping for over 5 s clears the jam and ends the jump.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -52, CZ = -68; // the one sign that stays
const JAM_CX = -32, JAM_CZ = -64; // jam centre (unchanged)
const JAM_Z = -82; // real east-west road the jam blocks while a run is live
const START_X = JAM_CX - 110, FINISH_X = JAM_CX + 110;
const NEAR = 300;
const OPEN_H = 8, CLOSE_H = 18;
const JUMP_SECS = 180, GOAL = 6, JAM_CARS = 8;
const NEAR_GAP = 2.0, MIN_SPEED = 8, CONFIRM = 1.0;
const AMB_EVERY = 30, AMB_TIME_COST = 10, AMB_HEAT = 25;
const STOP_LIMIT = 5, STOP_SPEED = 1.5;
const KINDS = ['sedan', 'suv', 'taxi', 'sedan-sports', 'van', 'hatchback-sports', 'delivery', 'muscle'];
const PAINTS = [0xc23b3b, 0x2a6fd8, 0xd8c83a, 0x3a9a5a, 0x8a8f96, 0xd97a12, 0x5a4a8a, 0xbfc5cc];

interface JamCar { v: Vehicle; x: number; z: number; pending: number; scored: boolean; }
interface Amb { v: Vehicle; x: number; hitCd: number; age: number; }

export class TrafficJamJumper implements System {
  static anchor = { x: CX, z: CZ, r: 150 }; // covers sign and whole jam
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private misses = 0;
  private chain = 0;
  private stopAcc = 0;
  private ambT = AMB_EVERY;
  private amb: Amb | null = null;
  private jam: JamCar[] = [];
  private startRing!: InstHandle;
  private finishRing!: InstHandle;
  private restRing!: InstHandle;
  private blip: Blip = { x: START_X, z: JAM_Z, color: '#ffb03a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private hzAcc = 0;
  private best = 0;
  private trafficChecked = false;

  constructor(private game: Game) {
    (game as any).trafficJamJumper = this;
    this.group.name = 'traffic-jam-jumper';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-traffic-jam-jumper') ?? '{}').best) || 0; } catch { /* first run */ }
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb03a, owner: this.group });
    this.startRing = inst.add('ring', { x: START_X, y: 0.08, z: JAM_Z, scale: 3, color: 0xffb03a, owner: this.group, visible: false }); // run only
    this.finishRing = inst.add('ring', { x: FINISH_X, y: 0.08, z: JAM_Z, scale: 3, color: 0x3cdc5a, owner: this.group, visible: false }); // run only
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 4, text: 'TRAFFIC JAM', color: 0xb06010 }); // the one thing that stays
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'caught in the jam'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'traffic-jam', name: 'TRAFFIC JAM', glyph: 'J', bg: '#b06010', rows: () => [
          { t: 'Traffic Jam Jumper', s: this.active ? `${this.misses}/${GOAL} near-misses - ${Math.ceil(this.timeLeft)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - ${PAY.petty} dollars a near-miss, ${PAY.big} dollars for ${GOAL}`, c: '#ffb03a' },
          { t: 'Start the jump', s: `${JUMP_SECS}s - do not stop, dodge the ambulance`, act: () => this.start() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private probeTraffic(): void {
    if (this.trafficChecked) return;
    this.trafficChecked = true;
    // Traffic exposes drivers/adopt for moving AI only - no jam API to reuse,
    // so the jam cars below are local, stopped spawnVehicle cars.
    const t = this.game.feature<{ drivers?: unknown }>('Traffic');
    void t;
  }

  private start(): void {
    if (this.active || this.disposed || !this.open() || this.game.dead) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.game.hud.toast('NEED A CAR', 'Jump the jam from inside a vehicle'); return; }
    this.probeTraffic();
    this.clearJam();
    this.active = true; this.timeLeft = JUMP_SECS; this.misses = 0; this.chain = 0;
    this.stopAcc = 0; this.ambT = AMB_EVERY; this.amb = null;
    for (let i = 0; i < JAM_CARS; i++) {
      const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
      const x = JAM_CX - 90 + i * 25.7;
      const z = JAM_Z + (i % 2 === 0 ? -3.4 : 3.4);
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), Math.PI / 2, PAINTS[i]);
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      this.jam.push({ v, x, z, pending: 0, scored: false });
    }
    this.startRing.setVisible(true);
    this.finishRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'traffic-jam-jumper', text: `Bank ${GOAL} near-misses through the jam` });
    this.game.hud.toast('TRAFFIC JAM JUMP', `Thread the jam - ${GOAL} near-misses in ${JUMP_SECS}s - do not stop`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START_X, 1.5, JAM_Z) });
  }

  private clearJam(): void {
    for (const j of this.jam) {
      if (!j.v.destroyed && this.game.player.vehicle !== j.v) {
        try { j.v.input.throttle = 0; j.v.input.steer = 0; j.v.input.handbrake = true; this.game.removeVehicle(j.v); } catch { /* gone */ }
      }
    }
    this.jam.length = 0;
    if (this.amb) { this.removeAmb(); }
  }

  private removeAmb(): void {
    if (!this.amb) return;
    const v = this.amb.v; this.amb = null;
    if (!v.destroyed && this.game.player.vehicle !== v) {
      try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private spawnAmb(): void {
    const kind = 'ambulance' in VEHICLE_SPECS ? 'ambulance' : 'van';
    const x = JAM_CX - 70 + Math.floor(Math.random() * 140);
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, JAM_Z - 55), 0);
    v.input.steer = 0; v.input.handbrake = false; v.input.throttle = 0.9;
    v.headlightsOn = true;
    this.amb = { v, x, hitCd: 0, age: 0 };
    this.game.hud.toast('AMBULANCE CROSSING', 'Lifeline is cutting through the jam - give it room');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(x, 1.5, JAM_Z) });
  }

  private bankNear(j: JamCar): void {
    j.scored = true; this.misses++;
    const dbl = this.chain >= 2; // this miss makes a chain of 3 without braking
    const pay = dbl ? PAY.petty * 2 : PAY.petty;
    this.chain++;
    this.game.bus.emit('cash', { amount: pay, reason: 'jam near-miss' });
    this.game.hud.toast('NEAR MISS', `+${pay} dollars${dbl ? ' - chain of 3, double pay' : ''} - ${this.misses}/${GOAL}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(j.x, 1.5, j.z) });
    if (this.misses > this.best) { this.best = this.misses; try { localStorage.setItem('havocbay-traffic-jam-jumper', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    if (this.misses >= GOAL) this.end(true, 'six clean threads');
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false; this.clearJam(); this.startRing.setVisible(false); this.finishRing.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'traffic jam jumper complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'traffic-jam-jumper', text: why });
      this.game.hud.toast('JAM JUMPED', `+${PAY.big} dollars - ${GOAL} near-misses banked`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'traffic-jam-jumper', text: why });
      this.game.hud.toast('JAM OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateJam(dt: number): void {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'out of time - the jam swallowed you'); return; }
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.end(false, 'left the vehicle'); return; }
    if (pv.braking && Math.abs(pv.speed) > 2) this.chain = 0;
    if (Math.abs(pv.speed) < STOP_SPEED) {
      this.stopAcc += dt;
      if (this.stopAcc > STOP_LIMIT) { this.end(false, 'stopped over 5s - the jam cleared'); return; }
    } else this.stopAcc = 0;

    this.ambT -= dt;
    if (this.ambT <= 0) { this.ambT = AMB_EVERY; if (!this.amb) this.spawnAmb(); }
    if (this.amb) {
      this.amb.age += dt; this.amb.hitCd = Math.max(0, this.amb.hitCd - dt);
      if (this.amb.v.destroyed || this.amb.age > 25 || this.amb.v.position.z > JAM_Z + 55) this.removeAmb();
    }
    // 1 Hz ambulance hit check (spec: cheap, not per-frame distance work).
    this.hzAcc += dt;
    if (this.hzAcc >= 1 && this.amb && !this.amb.v.destroyed && this.amb.hitCd <= 0) {
      this.hzAcc = 0;
      const d = pv.position.distanceTo(this.amb.v.position);
      if (d < pv.spec.hz + this.amb.v.spec.hz + 0.5) {
        this.amb.hitCd = 3; this.timeLeft = Math.max(0, this.timeLeft - AMB_TIME_COST);
        try { this.game.wanted.addHeat(AMB_HEAT); } catch { /* wanted optional */ }
        this.game.hud.toast('AMBULANCE CLIPPED', `-${AMB_TIME_COST}s and +${AMB_HEAT} heat`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6, position: new THREE.Vector3(JAM_CX, 1.5, JAM_Z) });
      }
    } else if (this.hzAcc >= 1) this.hzAcc = 0;

    const sp = Math.abs(pv.speed);
    for (const j of this.jam) {
      if (j.scored || j.v.destroyed) continue;
      const reach = pv.spec.hz + j.v.spec.hz;
      const d = pv.position.distanceTo(j.v.position);
      if (j.pending > 0) {
        j.pending -= dt;
        if (pv.impact > 20) { j.pending = 0; continue; }
        if (d > reach + 3.5) { j.pending = 0; this.bankNear(j); if (!this.active) return; }
        else if (j.pending <= 0) j.pending = 0;
      } else if (sp >= MIN_SPEED && d < reach + NEAR_GAP && d > reach - 1.0) {
        j.pending = CONFIRM;
      }
    }
    const next = this.jam.find((j) => !j.scored && !j.v.destroyed);
    this.blip.x = next ? next.x : FINISH_X; this.blip.z = next ? next.z : JAM_Z;
    this.blip.color = next ? '#ffb03a' : '#3cdc5a';
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`TRAFFIC JAM ${this.misses}/${GOAL} - chain ${this.chain} - ${mins}:${String(secs).padStart(2, '0')} left${this.stopAcc > 1 ? ` - STOPPING ${Math.ceil(STOP_LIMIT - this.stopAcc)}s` : ''}${this.amb ? ' - AMBULANCE!' : ''}`);
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.restRing.setVisible(near && !this.active); // at rest: one sign + one 3 m ring
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.startRing.setVisible(false); // run only
      this.finishRing.setVisible(false); // run only
      if (this.open() && this.game.player.vehicle && !this.game.dead && (p.x - START_X) ** 2 + (p.z - JAM_Z) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'traffic-jam-jumper-start', x: START_X, y: 1, z: JAM_Z, r: 9, priority: 5, vehicleOk: true,
          label: `Traffic Jam Jumper - ${GOAL} near-misses in ${JUMP_SECS}s, ${PAY.petty} dollars each, ${PAY.big} dollars to finish`,
          act: () => this.start(),
        });
        this.setHud(`TRAFFIC JAM - 200 m, ${JAM_CARS} stopped cars - ${PAY.big} dollars for ${GOAL} near-misses${this.best ? ` (best ${this.best})` : ''}`);
      } else this.setHud('');
      return;
    }
    this.updateJam(dt);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, misses: this.misses, chain: this.chain,
      timeLeft: Math.ceil(this.timeLeft), jamCars: this.jam.length, ambulance: !!this.amb,
      open: this.open(), best: this.best,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearJam();
    this.game.gfx.scene.remove(this.group);
    this.restRing.remove(); this.startRing.remove(); this.finishRing.remove();
    this.hud?.remove();
    delete (this.game as any).trafficJamJumper;
  }
}
