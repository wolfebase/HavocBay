import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

// Rest front: one BUS sign pole + 2.5 m ring at (176, -260), on the x=164 pavement.
// Stops wait in the kerb bay 6.5 m east of the street centre (x=170.5), never in a lane.
const CX = 176;
const CZ = -260;
const NEAR = 300;
const RUN_S = 240;
const DOOR_S = 10;
const OPEN_M = 45;
const STOPS: readonly (readonly [number, number])[] = [
  [170.5, -164], [170.5, -205], [170.5, -246], [170.5, -287], [170.5, -328],
];
const BUS_COLORS = [0x2f7fd8, 0xd8a02f, 0x3fae6a, 0xc74f3a, 0x7a5ad8];
const _m = new THREE.Matrix4();
const _sv = new THREE.Vector3();

interface StopState { shownColor: number; shownScale: number; shownVisible: boolean; }
interface Ped { model: CharacterModel; x: number; z: number; flee: number; fx: number; fz: number; }

export class LastSeatBus implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private stopIdx = 0;
  private stolen = 0;
  private doorT = DOOR_S;
  private doorArmed = false;
  private acc = 0;
  private bus: Vehicle | null = null;
  private lastBus: Vehicle | null = null;
  private peds: Ped[] = [];
  private stopBatch: InstBatch | null = null;
  private stopStates: StopState[] = [];
  private startRing: InstHandle;
  private doorArrow: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#bf9a3f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).lastSeatBus = this;
    this.group.name = 'last-seat-bus';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xbf9a3f, owner: this.group });
    this.doorArrow = inst.add('arrow', { x: CX, y: 3, z: CZ, scale: 1.2, color: 0xb05050, owner: this.group });
    this.stopBatch = inst.batch('ring', STOPS.length, { owner: this.group });
    for (let i = 0; i < STOPS.length; i++) this.stopStates.push({ shownColor: -1, shownScale: -1, shownVisible: true });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
    this.makePeds();
  }

  private build() {
    // At rest: only the BUS sign pole. Face +x, along the pavement, 2 m clear of the ring centre.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'BUS', color: 0xbf9a3f });
  }

  private makePeds() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.17));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      m.object.visible = false; // hidden at rest; shown only while a run is live
      this.group.add(m.object);
      this.peds.push({ model: m, x: CX + 2, z: CZ + 4, flee: 0, fx: 0, fz: 0 });
    }
  }

  private setPedsVisible(v: boolean) { for (const ped of this.peds) ped.model.object.visible = v; }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 7 && h < 19;
  }

  busy(): boolean { return this.active; }

  private busKind(): string {
    return 'bus' in VEHICLE_SPECS ? 'bus' : 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
  }

  private trySpawnBus(x: number, z: number, yaw: number, color: number): Vehicle | null {
    if (typeof this.game.spawnVehicle !== 'function') return null;
    try {
      const v = this.game.spawnVehicle(this.busKind(), new THREE.Vector3(x, 0.9, z), yaw, color);
      v.driver = null;
      v.input.throttle = 0;
      v.input.steer = 0;
      v.input.handbrake = true;
      v.doorsOpen = true;
      return v;
    } catch { return null; }
  }

  private dropVehicle(v: Vehicle | null) {
    if (!v || v.destroyed) return;
    if (this.game.player.vehicle === v) { try { this.game.player.exit(); } catch { /* already out */ } }
    try { this.game.removeVehicle(v); } catch { /* already gone */ }
  }

  private start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.setPedsVisible(true);
    this.timeLeft = RUN_S;
    this.stopIdx = 0;
    this.stolen = 0;
    this.doorT = DOOR_S;
    this.doorArmed = false;
    this.acc = 0;
    for (const s of this.stopStates) s.shownColor = -1;
    this.spawnStopBus();
    this.game.bus.emit('mission', { kind: 'start', id: 'last-seat-bus', text: 'Last seat - steal 5 buses before their doors seal' });
    this.game.hud.toast('LAST SEAT', 'Sprint the door. Take the cab before the bell seals it.');
    this.setHud('');
  }

  private spawnStopBus() {
    this.dropVehicle(this.bus);
    this.bus = null;
    if (this.lastBus && this.game.player.vehicle !== this.lastBus) { this.dropVehicle(this.lastBus); this.lastBus = null; }
    const stop = STOPS[this.stopIdx];
    if (!stop) return;
    this.bus = this.trySpawnBus(stop[0], stop[1], Math.PI / 2, BUS_COLORS[this.stopIdx % BUS_COLORS.length]);
    this.doorT = DOOR_S;
    this.doorArmed = false;
    if (this.bus) this.placePeds(stop[0], stop[1], Math.PI / 2, false);
  }

  private doorPos(b: Vehicle, out: THREE.Vector3): THREE.Vector3 {
    const p = b.position;
    const yaw = b.yaw;
    out.set(p.x - Math.cos(yaw) * 2.1 + Math.sin(yaw) * 2.2, 1, p.z + Math.sin(yaw) * 2.1 + Math.cos(yaw) * 2.2);
    return out;
  }

  private placePeds(x: number, z: number, yaw: number, flee: boolean) {
    const px = -Math.cos(yaw), pz = Math.sin(yaw);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    for (let i = 0; i < this.peds.length; i++) {
      const ped = this.peds[i];
      ped.x = x + px * (2.4 + (i % 2) * 0.5) + fx * (-1.5 + i * 1.1);
      ped.z = z + pz * (2.4 + (i % 2) * 0.5) + fz * (-1.5 + i * 1.1);
      ped.flee = flee ? 1 : 0;
      if (flee) {
        ped.fx = px + (Math.random() - 0.5) * 1.6;
        ped.fz = pz + (Math.random() - 0.5) * 1.6;
        ped.model.play('run', 0.1);
      } else {
        ped.fx = 0; ped.fz = 0;
        ped.model.play('idle', 0.2);
      }
      ped.model.object.position.set(ped.x, 0, ped.z);
      ped.model.object.rotation.y = yaw;
    }
  }

  private steal() {
    const b = this.bus;
    if (!this.active || !b || b.destroyed || this.doorT <= 0) return;
    if (this.game.player.vehicle && this.game.player.vehicle !== b) {
      try { this.game.player.exit(); } catch { /* keep going */ }
    }
    try { this.game.player.enter(b); } catch { return; }
    b.doorsOpen = false;
    b.hazards = false;
    this.stolen++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bus door steal' });
    try { this.game.wanted?.addHeat?.(35); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'bus-theft', heat: 35, position: this.game.player.position.clone() });
    this.game.hud.toast('DOOR STEAL', `+${PAY.job} dollars - passengers scatter, doors shut`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.placePeds(b.position.x, b.position.z, b.yaw, true);
    this.lastBus = b;
    this.bus = null;
    if (this.stopIdx >= STOPS.length - 1) { this.finish(); return; }
    this.stopIdx++;
    this.spawnStopBus();
  }

  private seal() {
    if (!this.active) return;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat?.(20); } catch { /* wanted optional */ }
    this.game.hud.toast('DOORS SEALED', '-10 seconds - the bus pulled away');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 });
    if (this.stopIdx >= STOPS.length - 1) { this.finish(); return; }
    this.stopIdx++;
    this.spawnStopBus();
  }

  private finish() {
    const all = this.stolen >= STOPS.length;
    if (all) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'last seat gig - all five buses' });
      this.game.hud.toast('LAST SEAT - GIG BANKED', `All five buses - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('RUN DONE', `${this.stolen} of ${STOPS.length} buses stolen`);
    }
    this.game.bus.emit('mission', { kind: all ? 'pass' : 'fail', id: 'last-seat-bus' });
    this.stop(true);
  }

  stop(finished = true) {
    if (!this.active) return;
    this.active = false;
    this.dropVehicle(this.bus);
    this.bus = null;
    if (this.lastBus && this.game.player.vehicle !== this.lastBus) this.dropVehicle(this.lastBus);
    this.lastBus = null;
    this.setHud('');
    if (!finished) this.game.bus.emit('mission', { kind: 'abandon', id: 'last-seat-bus' });
    this.setPedsVisible(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private doorTick() {
    if (!this.active || !this.bus) return;
    const stop = STOPS[this.stopIdx];
    if (!stop) return;
    const p = this.game.player.position;
    if (!this.doorArmed) {
      const dx = p.x - stop[0], dz = p.z - stop[1];
      if (dx * dx + dz * dz < OPEN_M * OPEN_M) this.doorArmed = true;
      return;
    }
    this.doorT -= 1;
    if (this.doorT <= 0) {
      this.bus.doorsOpen = false;
      this.seal();
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam) return;
    this.startRing.setVisible(true);
    const doorBus = this.active ? this.bus : null;
    if (doorBus && !doorBus.destroyed) {
      const dp = this.doorPos(doorBus, _sv);
      this.doorArrow.set(dp.x, 3 + Math.sin(this.game.time * 4) * 0.3, dp.z, 1.1);
      this.doorArrow.setColor(this.active && this.doorArmed ? (this.doorT <= 3 ? 0xb05050 : 0xbf9a3f) : 0xbf9a3f);
      this.doorArrow.setVisible(true);
    } else this.doorArrow.setVisible(false);
    if (this.stopBatch) {
      for (let i = 0; i < STOPS.length; i++) {
        const st = this.stopStates[i];
        const vis = this.active && i >= this.stopIdx;
        const col = i === this.stopIdx ? 0xffd23f : i < this.stopIdx ? 0x3cdc5a : 0x7a6a3a;
        const sc = i === this.stopIdx ? 10 + Math.sin(this.game.time * 3) * 0.8 : 9;
        if (vis !== st.shownVisible || col !== st.shownColor || Math.abs(sc - st.shownScale) > 0.01) {
          _m.makeTranslation(STOPS[i][0], 0.06, STOPS[i][1]).scale(_sv.set(sc, sc, sc));
          this.stopBatch.setMatrixAt(i, _m);
          this.stopBatch.handles[i].setColor(col);
          this.stopBatch.handles[i].setVisible(vis);
          st.shownVisible = vis; st.shownColor = col; st.shownScale = sc;
        }
      }
    }
    for (const ped of this.peds) {
      if (ped.flee > 0) {
        ped.x += ped.fx * 4.5 * dt;
        ped.z += ped.fz * 4.5 * dt;
        ped.model.object.position.set(ped.x, 0, ped.z);
        ped.model.locomote(4.5);
      }
      ped.model.update(dt);
    }
    const p = this.game.player.position;
    if (!this.active) {
      const pdx = p.x - CX, pdz = p.z - CZ;
      if (pdx * pdx + pdz * pdz < 49 && !this.game.dead) {
        const h = this.game.gfx.timeOfDay;
        (this.game as any).interact?.offer({
          id: 'last-seat-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: this.open() ? `Last seat - steal 5 buses, 10s per door` : `Last seat opens 07:00 to 19:00 (now ${Math.floor(h)}:00)`,
          act: () => { if (this.open()) this.start(); else this.game.hud.toast('TOO LATE TODAY', 'Last seat opens 07:00 to 19:00'); },
        });
      }
      this.setHud(pdx * pdx + pdz * pdz < 49 && this.open() ? 'LAST SEAT - steal the bus before the doors seal' : '');
      return;
    }
    this.timeLeft -= dt;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.doorTick(); }
    if (this.timeLeft <= 0) {
      this.game.hud.toast('OUT OF TIME', 'The last bus pulled away');
      this.game.bus.emit('mission', { kind: 'fail', id: 'last-seat-bus' });
      this.stop(false);
      return;
    }
    const stop = STOPS[this.stopIdx];
    if (stop) { this.blip.x = stop[0]; this.blip.z = stop[1]; }
    this.game.frameBlips.push(this.blip);
    if (this.bus && !this.bus.destroyed && this.doorArmed && this.doorT > 0) {
      const dp = this.doorPos(this.bus, _sv);
      const ddx = p.x - dp.x, ddz = p.z - dp.z;
      if (ddx * ddx + ddz * ddz < 25 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'last-seat-steal', x: dp.x, y: 1, z: dp.z, r: 5, priority: 5, vehicleOk: true,
          label: `Steal the bus - doors seal in ${Math.ceil(this.doorT)}s`,
          act: () => this.steal(),
        });
      }
    }
    const armedTxt = this.doorArmed ? `DOORS ${Math.max(0, Math.ceil(this.doorT))}s` : 'DOORS OPEN - GET CLOSE';
    this.setHud(`LAST SEAT ${this.stolen}/5 - STOP ${this.stopIdx + 1}/5 - ${Math.ceil(this.timeLeft)}s - ${armedTxt}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stolen: this.stolen,
      stop: this.stopIdx + 1, timeLeft: Math.round(this.timeLeft),
      doorT: Math.round(this.doorT), doorArmed: this.doorArmed, open: this.open(),
      hasBus: !!this.bus, peds: this.peds.length,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    for (const ped of this.peds) this.group.remove(ped.model.object);
    this.peds.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.startRing.remove();
    this.doorArrow.remove();
    this.stopBatch?.dispose();
    this.hud?.remove();
    delete (this.game as any).lastSeatBus;
  }
}
