import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -82, CZ = -144;          // 20 m north along the x=-82 sidewalk (z=-164 was a road centre)
const SX = -71;                      // sidewalk 11 m east of the road centre
const FRONT_X = -70, FRONT_Z = -144; // at-rest front: COUNT sign + ring, 12 m east of the x=-82 road
const NEAR = 300;
const OPEN_H = 16, CLOSE_H = 22;
const BUDGET = 240;                  // 4-minute clock, but it only drains while the car moves
const DROPS: readonly (readonly [number, number])[] = [
  [-71, -188], [-93, -102], [-71, -98],
];
const SAMPLE = 0.1;                  // 10 Hz clock / patrol check, only in a car
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Patrol { v: Vehicle; laneX: number; dir: number; }

/** The fun is a clock that stops when you stop: the cartel timer only
 *  drains while your car is moving, so hiding still is free - but a stop
 *  over 15 s costs 10 s and patrols close in while you sit, so you creep,
 *  hide and burst instead of driving flat out. Deliver 3 drops on the
 *  moving clock and bank the gig. */
export class CountdownCartel implements System {
  static anchor = { x: SX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // stall / gantry / lamps: only while a run is live
  private startRing!: InstHandle;
  private dropRings: InstHandle[] = [];
  private cones!: InstBatch;
  private blip: Blip = { x: SX, z: CZ, color: '#ff5a2a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private clock = BUDGET;
  private delivered = 0;
  private sampleAcc = 0;
  private stoppedT = 0;
  private stopPenalized = false;
  private hasDriven = false;
  private heatCd = 0;
  private van: Vehicle | null = null;
  private patrols: Patrol[] = [];

  constructor(private game: Game) {
    (game as any).countdownCartel = this;
    void (game as any).spawnVehicle; void game.player?.vehicle; void game.vehicles; void game.wanted?.addHeat;
    this.group.name = 'countdown-cartel';
    this.liveGroup.name = 'countdown-live';
    this.liveGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.liveGroup);
    // At rest: only the COUNT sign on the pavement and the ring.
    props.add(this.group, 'sign', { x: FRONT_X, z: FRONT_Z - 2.8, rotY: -Math.PI / 2, text: 'COUNT', color: 0xff5a2a });
    this.build();
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.32, 0.7, 0.32) });
    for (let i = 0; i < 8; i++) {
      const side = i < 4 ? -1 : 1;
      _m.makeTranslation(SX + side * 1.2, 0, CZ - 7.5 + (i % 4) * 5);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(i % 2 ? 0xffd23f : 0xff5a2a));
    }
    this.startRing = inst.add('ring', { x: FRONT_X, y: 0.06, z: FRONT_Z, scale: 2.5, color: 0xff5a2a, owner: this.group });
    for (const [x, z] of DROPS) this.dropRings.push(inst.add('ring', { x, y: 0.06, z, scale: 3.2, color: 0xffd23f, owner: this.group }));
    for (const r of this.dropRings) r.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    props.add(this.liveGroup, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'COUNTDOWN', color: 0xff5a2a });
    props.add(this.liveGroup, 'neon', { x: SX - 0.3, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'TICK', color: 0xff3b1f });
    props.add(this.liveGroup, 'stall', { x: SX + 2.2, z: CZ, rotY: -Math.PI / 2, text: 'CARTEL TICKETS', color: 0xff5a2a });
    props.add(this.liveGroup, 'lamp', { x: SX + 2.4, z: CZ + 8 });
    props.add(this.liveGroup, 'lamp', { x: SX + 2.4, z: CZ - 8 });
    props.add(this.liveGroup, 'crates', { x: SX + 3.2, z: CZ + 3.6, rotY: 0.3 });
    props.add(this.liveGroup, 'tyres', { x: SX + 3.2, z: CZ - 3.6, rotY: 0.2 });
    props.add(this.liveGroup, 'cones', { x: SX + 2.4, z: CZ + 5.4, rotY: -Math.PI / 2 });
    props.add(this.liveGroup, 'cones', { x: SX + 2.4, z: CZ - 5.4, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'barrier', { x: SX + 1, z: CZ + 11, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'barrier', { x: SX + 1, z: CZ - 11, rotY: Math.PI / 2 });
    props.add(this.liveGroup, 'floodlight', { x: SX + 4, z: CZ + 7, rotY: -Math.PI / 2 });
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CARTEL CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true;
    this.liveGroup.visible = true;
    this.clock = BUDGET; this.delivered = 0;
    this.sampleAcc = 0; this.stoppedT = 0; this.stopPenalized = false; this.heatCd = 0; this.hasDriven = false;
    if (!this.game.player.vehicle && typeof (this.game as any).spawnVehicle === 'function') {
      const v = this.game.spawnVehicle('van', new THREE.Vector3(-85.2, 0.9, -136), 0, 0xff5a2a);
      v.input.handbrake = true;
      this.van = v;
      this.game.hud.toast('CARTEL VAN READY', 'Hop in - the clock only ticks while you move');
    } else {
      this.game.hud.toast('COUNTDOWN STARTED', 'Deliver 3 drops - stop over 15 s costs 10 s');
    }
    this.spawnPatrols();
    this.game.bus.emit('mission', { kind: 'start', id: 'countdown-cartel', text: 'Deliver 3 drops on a clock that only ticks when you move' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, CZ) });
    this.refreshDropRings();
  }

  stop(won = false) {
    if (!this.active) { this.clearRun(); return; }
    this.active = false;
    this.clearRun();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'countdown cartel gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'countdown-cartel', text: `3 drops, ${Math.ceil(this.clock)}s of moving clock left` });
      this.game.hud.toast('GIG BANKED!', `3 drops - +${PAY.gig} dollars`);
    }
  }

  busy(): boolean { return this.active; }

  private clearRun() {
    this.liveGroup.visible = false;
    for (const p of this.patrols) if (!p.v.destroyed && this.game.player.vehicle !== p.v) { try { this.game.removeVehicle(p.v); } catch { /* gone */ } }
    this.patrols.length = 0;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* gone */ } }
    this.van = null;
    for (const r of this.dropRings) r.setVisible(false);
  }

  private spawnPatrols() {
    this.clearPatrolsOnly();
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    const starts: readonly (readonly [number, number, number])[] = [
      [-85.2, -176, 1], [-78.8, -114, -1], [-85.2, -118, 1], [-78.8, -178, -1],
    ];
    for (const [laneX, z, dir] of starts) {
      const v = this.game.spawnVehicle('police', new THREE.Vector3(laneX, 0.9, z), dir > 0 ? 0 : Math.PI, 0x2255dd);
      v.driver = 'ai';
      v.input.handbrake = false;
      this.patrols.push({ v, laneX, dir });
    }
  }

  private clearPatrolsOnly() {
    for (const p of this.patrols) if (!p.v.destroyed && this.game.player.vehicle !== p.v) { try { this.game.removeVehicle(p.v); } catch { /* gone */ } }
    this.patrols.length = 0;
  }

  private refreshDropRings() {
    this.dropRings.forEach((r, i) => {
      r.setVisible(this.active && i === this.delivered);
      if (this.active && i === this.delivered) r.setColor(0xffd23f);
    });
  }

  /** 10 Hz, only in a car: drain the clock while moving, penalise long stops, flag patrol contact. */
  private sample() {
    const car = this.game.player.vehicle;
    this.heatCd = Math.max(0, this.heatCd - SAMPLE);
    if (!car || car.destroyed) { this.tickStopped(); return; }
    const moving = Math.abs(car.speed) > 1;
    if (moving) {
      if (!this.hasDriven) this.stoppedT = 0;
      this.hasDriven = true;
      this.clock -= SAMPLE;
      this.stoppedT = 0; this.stopPenalized = false;
    } else this.tickStopped();
    // Patrol contact at speed: fast pass beside a patrol costs heat.
    if (this.heatCd <= 0 && Math.abs(car.speed) > 8) {
      for (const p of this.patrols) {
        if (p.v.destroyed) continue;
        const pp = p.v.position;
        if ((car.position.x - pp.x) ** 2 + (car.position.z - pp.z) ** 2 < 100) {
          this.heatCd = 3;
          try { this.game.wanted?.addHeat?.(10); } catch { /* heat optional */ }
          this.game.hud.toast('PATROL CONTACT!', 'Fast pass beside a patrol - +10 heat');
          break;
        }
      }
    }
    // Delivery: drive into the current drop ring.
    if (this.delivered < DROPS.length) {
      const d = DROPS[this.delivered];
      if ((car.position.x - d[0]) ** 2 + (car.position.z - d[1]) ** 2 < 49) {
        this.delivered++;
        this.game.hud.toast(`DROP ${this.delivered}/3!`, this.delivered >= DROPS.length ? 'All drops done - bank it!' : `Next drop - ${Math.ceil(this.clock)}s of moving clock left`);
        (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: car.position });
        this.refreshDropRings();
        if (this.delivered >= DROPS.length) this.stop(true);
      }
    }
    if (this.clock <= 0 && this.active) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'countdown-cartel', text: `${this.delivered} of 3 drops - the clock hit zero` });
      this.game.hud.toast('CLOCK DEAD', `${this.delivered} of 3 drops - no gig`);
      this.stop(false);
    }
  }

  private tickStopped() {
    if (!this.hasDriven) { // still hopping into the van
      this.stoppedT += SAMPLE;
      if (this.stoppedT > 60) { this.game.bus.emit('mission', { kind: 'fail', id: 'countdown-cartel', text: 'Nobody took the van' }); this.game.hud.toast('VAN GONE', 'Nobody took it'); this.stop(false); }
      return;
    }
    this.stoppedT += SAMPLE;
    if (this.stoppedT >= 15 && !this.stopPenalized) {
      this.stopPenalized = true;
      this.clock -= 10;
      this.game.hud.toast('TOO LONG STILL', 'Stop over 15 s -10 s. Creep, hide, burst.');
      if (this.clock <= 0 && this.active) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'countdown-cartel', text: `${this.delivered} of 3 drops - stop penalty killed the clock` });
        this.game.hud.toast('CLOCK DEAD', `${this.delivered} of 3 drops - no gig`);
        this.stop(false);
      }
    }
  }

  private steerPatrols(d: number) {
    const car = this.game.player.vehicle;
    const closing = this.stoppedT > 4; // sitting still: patrols come looking
    for (const p of this.patrols) {
      const v = p.v;
      if (v.destroyed || v.health <= 0) continue;
      const pos = v.position;
      if (pos.z > -98) p.dir = -1; else if (pos.z < -192) p.dir = 1;
      if (!car && Math.abs(pos.z - CZ) > 90) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; continue; }
      v.input.handbrake = false;
      v.input.throttle = p.dir * (closing ? 0.55 : 0.32);
      v.input.steer = steerLane(v, 'x', p.laneX);
    }
    void d;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) return;
    const d = Math.min(dt, 0.05);
    if (this.active) {
      if (this.game.player.vehicle) {
        this.sampleAcc += d;
        if (this.sampleAcc >= SAMPLE) { this.sampleAcc = 0; if (this.active) this.sample(); }
      } else {
        // Out of the car: the 15 s still-rule still applies, at 10 Hz.
        this.sampleAcc += d;
        if (this.sampleAcc >= SAMPLE) { this.sampleAcc = 0; if (this.active) this.tickStopped(); }
      }
      if (this.active) this.steerPatrols(d);
      const car = this.game.player.vehicle;
      const moving = !!car && Math.abs(car.speed) > 1;
      this.setHud(`TICK ${this.delivered}/3 - ${Math.max(0, Math.ceil(this.clock))}s ${moving ? 'MOVING' : 'HELD - patrols closing'}`);
      if (this.delivered < DROPS.length) {
        const drop = DROPS[this.delivered];
        this.blip.x = drop[0]; this.blip.z = drop[1];
        this.game.frameBlips.push(this.blip);
      }
    } else {
      this.setHud(near && (this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 900
        ? `COUNTDOWN CARTEL - ${OPEN_H}:00-${CLOSE_H}:00 - 3 drops pay ${PAY.gig} dollars` : '');
      if (near) this.game.frameBlips.push(this.blip);
      if (near && (this.game.player.position.x - SX) ** 2 + (this.game.player.position.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'countdown-cartel-start', x: SX, y: 1, z: CZ, r: 12, priority: 4, vehicleOk: true,
          label: this.open() ? `Start the countdown - 3 drops pay ${PAY.gig} dollars` : 'Countdown Cartel opens 16:00-22:00',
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
    return { active: this.active, visible: this.group.visible, delivered: this.delivered, clock: Math.max(0, Math.round(this.clock)), stoppedT: Math.round(this.stoppedT * 10) / 10, patrols: this.patrols.length, hasVan: !!this.van, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.cones?.dispose();
    this.startRing?.remove();
    for (const r of this.dropRings) r.remove();
    this.dropRings.length = 0;
    this.hud?.remove();
    delete (this.game as any).countdownCartel;
  }
}
