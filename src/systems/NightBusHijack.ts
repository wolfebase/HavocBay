/**
 * S1955 - Night Bus Hijack: the driver reads the room.
 * One night bus, driver-driven hands-free, 3 passengers to work through the
 * cabin while it rolls. The driver keeps driving while you stand by; take
 * the wheel and he turns hostile. Passengers scan the aisle - move one only
 * when he is not looking at you, or it costs 10 s and 20 heat. Reach the
 * terminus with all 3 moved in 4 minutes for PAY.heist.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 328, CZ = 41;            // road line (x = 328) and the stop's along-road coord
const STOP_X = 317, STOP_Z = 41;    // sidewalk, 11 m off the road centre
const LANE_X = 325.8;               // right-hand lane heading +z
const PARK_X = 320.3;               // kerb bay: 7.7 m off the x = 328 street, parallel (yaw 0)
const TERM_X = 500, TERM_Z = 328;   // terminus: north to z=328, then east
const RUN_S = 240;
const NEAR = 300;

interface Pax {
  m: CharacterModel;
  side: number;          // -1 kerb side, +1 far side (bus-local x)
  along: number;         // bus-local z (seat position)
  phase: number;         // scan phase
  moved: boolean;
  seenCd: number;        // seconds until this passenger can spot you again
  alertT: number;        // >0: staring at the player after a spot
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class NightBusHijack implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private rings!: InstBatch;
  private blip: Blip = { x: TERM_X, z: TERM_Z, color: '#ff3b8d', size: 9 };
  private startBlip: Blip = { x: STOP_X, z: STOP_Z, color: '#ffd23f', size: 8 };

  private bus: Vehicle | null = null;
  private driver: Driver | null = null;
  private driverPed: CharacterModel;
  private pax: Pax[] = [];
  private disposed = false;

  private active = false;
  private timeLeft = RUN_S;
  private sightAcc = 0;
  private wheelT = 0;
  private wheelWarned = false;
  private hostile = false;
  private elapsed = 0;

  constructor(private game: Game) {
    (game as any).nightBusHijack = this;
    void (game as any).pedestrians?.peds; // city crowd checked first; local peds below are the guarantee
    this.group.name = 'night-bus-hijack';
    this.game.gfx.scene.add(this.group);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);

    // Dressed stop on the sidewalk, 11 m off the road centre.
    props.add(this.group, 'stall', { x: STOP_X, z: STOP_Z, rotY: Math.PI / 2, text: 'NIGHT BUS', color: 0xff3b8d });
    props.add(this.group, 'lamp', { x: STOP_X + 1.2, z: STOP_Z + 7, color: 0x2fd8ff });
    props.add(this.group, 'neon', { x: STOP_X, y: 4.2, z: STOP_Z - 3.2, rotY: Math.PI / 2, text: 'BUS', color: 0xff3b8d });
    props.add(this.group, 'bench', { x: STOP_X - 1.5, z: STOP_Z + 3.4, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: STOP_X - 2.6, z: STOP_Z - 3.8, rotY: 0.4 });

    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.5, 1.5, 1.5) });
    this.rings.visible = false;

    this.driverPed = this.makePed(0, true);
    for (let i = 0; i < 3; i++) {
      const m = this.makePed(i, i % 2 === 1);
      this.pax.push({ m, side: i % 2 ? 1 : -1, along: -3.2 + i * 3.2, phase: i * 2.1, moved: false, seenCd: 0, alertT: 0 });
    }
    this.hideCabin();
    this.parkBus();

    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'Busted - the ride is over'); });
  }

  private makePed(i: number, female: boolean): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.17 + i * 0.31));
    m.object.visible = false;
    this.group.add(m.object);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    return m;
  }

  private parkBus() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      this.bus = this.game.spawnVehicle('bus', new THREE.Vector3(PARK_X, 0.9, STOP_Z), 0);
      const adopt = (this.game as any).traffic?.adopt as ((v: Vehicle, a?: number) => Driver) | undefined;
      if (adopt) {
        this.driver = adopt.call((this.game as any).traffic, this.bus);
        this.driver.civilian = false;
        this.driver.cruise = 5.5;
        this.driver.obeySignals = true;
        this.driver.hold = true;
        this.driver.goal = null;
      }
      this.bus.input.handbrake = true;
    } catch { this.bus = null; this.driver = null; }
  }

  private respawnParked() {
    const old = this.bus;
    if (old && !old.destroyed && this.game.player.vehicle !== old) {
      try { this.game.removeVehicle(old); } catch { /* already gone */ }
    }
    this.bus = null; this.driver = null;
    this.parkBus();
  }

  private hideCabin() {
    this.driverPed.object.visible = false;
    for (const p of this.pax) p.m.object.visible = false;
    this.rings.visible = false;
  }

  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (h < 20 || h >= 23) { this.game.hud.toast('BUS CLOSED', 'Night bus hijacks run 20:00-23:00'); return; }
    if (!this.bus || this.bus.destroyed) {
      this.parkBus();
      if (!this.bus) { this.game.hud.toast('NO BUS TONIGHT', 'The night bus is not running'); return; }
    }
    this.active = true;
    this.timeLeft = RUN_S;
    this.elapsed = 0;
    this.sightAcc = 0;
    this.wheelT = 0;
    this.wheelWarned = false;
    this.hostile = false;
    for (const p of this.pax) { p.moved = false; p.seenCd = 0; p.alertT = 0; }
    try { // pull out of the kerb bay into the lane only now that the run starts
      this.bus.body.setTranslation({ x: LANE_X, y: 0.9, z: STOP_Z }, true);
      this.bus.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.bus.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* driver will pull away from the bay */ }
    if (this.driver) {
      this.driver.hold = false;
      this.driver.civilian = false;
      this.driver.cruise = 5.5;
      this.driver.goal = new THREE.Vector3(TERM_X, 0, TERM_Z);
    }
    this.bus.input.handbrake = false;
    this.driverPed.object.visible = true;
    for (const p of this.pax) p.m.object.visible = true;
    this.rings.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'night-bus-hijack', text: 'Move 3 passengers unseen, reach the terminus' });
    this.game.bus.emit('toast', { big: 'NIGHT BUS ROLLING', small: 'Work the cabin - do not take the wheel' });
  }

  stop() { if (this.active) this.endRun(false, 'Ride abandoned'); }

  private endRun(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'night-bus-hijack' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'night bus hijack' });
      this.game.hud.toast('TERMINUS REACHED', `All 3 moved unseen - +${PAY.heist} dollars`);
    } else {
      this.game.hud.toast('RIDE FAILED', why);
    }
    this.hideCabin();
    this.setHud('');
    // Re-park a fresh bus at the stop so the show spot always has one.
    if (this.bus && this.game.player.vehicle !== this.bus) this.respawnParked();
    else { this.driver = null; this.bus = null; this.parkBus(); }
  }

  private movedCount() { let n = 0; for (const p of this.pax) if (p.moved) n++; return n; }

  private angleTo(busYaw: number, facing: number, px: number, pz: number, x: number, z: number) {
    const toP = Math.atan2(px - x, pz - z);
    let d = toP - facing;
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
  }

  /** World position of a bus-local point; returns false if no bus. */
  private localToWorld(lx: number, lz: number, out: { x: number; z: number }) {
    if (!this.bus) return false;
    const s = Math.sin(this.bus.yaw), c = Math.cos(this.bus.yaw);
    out.x = this.bus.position.x + lx * c + lz * s;
    out.z = this.bus.position.z - lx * s + lz * c;
    return true;
  }

  private movePassenger(p: Pax) {
    if (!this.active || p.moved) return;
    p.moved = true;
    p.side = -p.side; // across the cabin
    p.seenCd = 0; p.alertT = 0;
    this.game.hud.toast(`PASSENGER MOVED ${this.movedCount()}/3`, p.moved ? 'Eyes down - keep it quiet' : '');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    if (this.movedCount() === 3) this.game.hud.toast('CABIN CLEAR', 'All moved - ride to the terminus');
  }

  private seenBy(p: Pax) {
    if (p.seenCd > 0) return;
    p.seenCd = 3;
    p.alertT = 2;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(20); } catch { /* wanted optional */ }
    this.game.hud.toast('SEEN!', 'A passenger called it in - 10s lost, +20 heat');
    (this.game as any).pedestrians?.scare?.(this.game.player.position, 12);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) return;
    this.group.visible = true;

    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    const open = h >= 20 && h < 23;

    // Start offer on the sidewalk (on foot only).
    if (!this.active && !this.game.player.vehicle && !this.game.dead) {
      const d2 = (p.x - STOP_X) ** 2 + (p.z - STOP_Z) ** 2;
      if (d2 < 36) {
        (this.game as any).interact?.offer({
          id: 'night-bus-start', x: STOP_X, y: 1, z: STOP_Z, r: 5, priority: 4,
          label: open ? `Take the night bus - move 3 unseen, +${PAY.heist} dollars` : 'Night bus runs 20:00-23:00',
          act: () => this.start(),
        });
        this.setHud(open ? 'NIGHT BUS - move 3 passengers unseen' : 'Night bus 20:00-23:00');
      } else this.setHud('');
      if (near && open) this.game.frameBlips.push(this.startBlip);
    }

    if (!this.active) return;
    const v = this.bus;
    if (!v || v.destroyed || !this.game.vehicles.includes(v)) { this.endRun(false, 'Bus lost'); return; }

    this.elapsed += dt;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time - the terminus never came'); return; }

    // Driver reads the room: taking the wheel turns him hostile.
    if (this.game.player.vehicle === v) {
      this.wheelT += dt;
      if (!this.wheelWarned) {
        this.wheelWarned = true;
        this.hostile = true;
        this.game.hud.toast('DRIVER HOSTILE!', 'Get out of the wheel - he has called it in');
        try { this.game.wanted?.addHeat(20); } catch { /* wanted optional */ }
      }
      if (this.wheelT > 3) { this.endRun(false, 'Driver called it in - you took the wheel'); return; }
    } else { this.wheelT = 0; this.wheelWarned = false; this.hostile = false; }

    const done = this.movedCount() === 3;
    const distTerm = Math.hypot(v.position.x - TERM_X, v.position.z - TERM_Z);
    if (distTerm < 18) {
      this.endRun(done, done ? '' : 'Terminus reached - passengers still on board');
      return;
    }
    this.game.frameBlips.push(this.blip);

    // Cabin visuals + sight check (10 Hz, on the bus only).
    const wp = { x: 0, z: 0 };
    for (let i = 0; i < this.pax.length; i++) {
      const px = this.pax[i];
      if (!this.localToWorld(px.side * 1.55, px.along, wp)) continue;
      px.m.object.position.set(wp.x, 0, wp.z);
      if (px.moved) {
        px.m.object.rotation.y = v.yaw - Math.PI / 2 * px.side; // eyes down, facing the bus
      } else {
        const scan = Math.sin(this.elapsed * 0.6 + px.phase) * 1.05;
        px.m.object.rotation.y = v.yaw + scan;
        if (px.alertT > 0) px.m.object.rotation.y = Math.atan2(p.x - wp.x, p.z - wp.z);
      }
      _m.makeTranslation(wp.x, 0.05, wp.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(px.alertT > 0 ? 0xff4433 : px.moved ? 0x3cdc5a : 0xffd23f));
      px.m.update(dt);
    }
    // Terminus ring.
    _m.makeTranslation(TERM_X, 0.05, TERM_Z);
    this.rings.setMatrixAt(3, _m);
    this.rings.setColorAt(3, _c.setHex(done ? 0x3cdc5a : 0xff3b8d));

    // Driver ped rides at the front, kerb side.
    if (this.localToWorld(-1.55, 4.6, wp)) {
      this.driverPed.object.position.set(wp.x, 0, wp.z);
      this.driverPed.object.rotation.y = this.hostile ? Math.atan2(p.x - wp.x, p.z - wp.z) : v.yaw;
      this.driverPed.update(dt);
    }

    // 10 Hz sight check.
    this.sightAcc += dt;
    if (this.sightAcc >= 0.1) {
      this.sightAcc = 0;
      for (const px of this.pax) {
        if (px.moved || px.seenCd > 0) continue;
        if (!this.localToWorld(px.side * 1.55, px.along, wp)) continue;
        const dist = Math.hypot(p.x - wp.x, p.z - wp.z);
        const range = this.game.player.crouch ? 5 : 9;
        if (dist > range) continue;
        const facing = px.alertT > 0 ? Math.atan2(p.x - wp.x, p.z - wp.z) : v.yaw + Math.sin(this.elapsed * 0.6 + px.phase) * 1.05;
        if (this.angleTo(v.yaw, facing, p.x, p.z, wp.x, wp.z) < 0.55) this.seenBy(px);
      }
    }
    for (const px of this.pax) {
      if (px.seenCd > 0) px.seenCd -= dt;
      if (px.alertT > 0) px.alertT -= dt;
    }

    // Cabin offers: only when the passenger is not looking at the player.
    if (!this.game.player.vehicle && !this.game.dead) {
      for (let i = 0; i < this.pax.length; i++) {
        const px = this.pax[i];
        if (px.moved) continue;
        if (!this.localToWorld(px.side * 1.55, px.along, wp)) continue;
        const dist = Math.hypot(p.x - wp.x, p.z - wp.z);
        if (dist > 4.5) continue;
        const facing = v.yaw + Math.sin(this.elapsed * 0.6 + px.phase) * 1.05;
        if (this.angleTo(v.yaw, facing, p.x, p.z, wp.x, wp.z) < 0.8) continue; // looking at you - wait for the scan
        (this.game as any).interact?.offer({
          id: `night-bus-pax-${i}`, x: wp.x, y: 1, z: wp.z, r: 4.5, priority: 6, hold: 1,
          label: `Move passenger ${i + 1} across the cabin`,
          act: () => this.movePassenger(px),
        });
      }
    }

    this.setHud(`NIGHT BUS ${this.movedCount()}/3 moved - ${Math.ceil(this.timeLeft)}s - terminus ${Math.round(distTerm)}m`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      bus: !!this.bus, moved: this.movedCount(), timeLeft: Math.ceil(this.timeLeft),
      hostile: this.hostile, hoursOpen: this.game.gfx.timeOfDay >= 20 && this.game.gfx.timeOfDay < 23,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hideCabin();
    if (this.bus && !this.bus.destroyed && this.game.player.vehicle !== this.bus) {
      try { this.game.removeVehicle(this.bus); } catch { /* already gone */ }
    }
    this.bus = null; this.driver = null;
    this.rings.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).nightBusHijack;
  }
}
