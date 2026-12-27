/**
 * S1289 - Lost Drone Recovery. The sky lost them, you find them.
 * Phone app DRONE FIND lists up to 5 lost drones, each on a 3-minute battery
 * countdown. Chase one down (blip only shows within 120 m), hold the prompt
 * for 1.5 s to recover it for PAY.petty (+ battery bonus over half charge).
 * A dead battery is lost forever. A cop ped on patrol adds 25 heat if he
 * spots you within 5 m. Four recoveries bank PAY.big.
 * DroneDelivery exposes no reusable drone APIs (only a player-drone
 * position), so lost drones are local instanced spheres around (164, 164).
 *
 * How a run plays: open DRONE FIND, tap a drone to mark it on the GPS, then
 * close in - the ground ring and minimap blip only appear within 120 m, so
 * the last stretch is a hunt. Hold the prompt beside the drone to land it
 * before its battery hits zero. Four landings bank the big payout.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = 164;
const NEAR = 320;
const BATTERY_S = 180;
const MAX_DRONES = 5;
const GOAL = 4;
const BLIP_RANGE = 120;
const RESPAWN_DELAY = 15;

interface Drone {
  active: boolean;
  x: number; z: number; y: number;
  phase: number; speed: number; radius: number; cx: number; cz: number;
  battery: number; // seconds remaining
  respawnIn: number;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

export class DroneRecoveryRun implements System {
  static anchor = { x: CX, z: CZ, r: 160 };
  private group = new THREE.Group();
  private drones: InstBatch | null = null;
  private rings: InstHandle[] = [];
  private cop: CharacterModel | null = null;
  private copAngle = 0;
  private copSpotCd = 0;
  private list: Drone[] = [];
  private running = false;
  private recoveries = 0;
  private bigPaid = false;
  private acc = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f1a', size: 9 };
  private focused = -1;

  constructor(private game: Game) {
    (game as any).droneRecoveryRun = this;
    this.group.name = 'drone-recovery-run';
    this.game.gfx.scene.add(this.group);
    this.drones = inst.batch('sphere', MAX_DRONES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.35, 0.55) });
    for (let i = 0; i < MAX_DRONES; i++) {
      this.rings.push(inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.6, color: 0xff9f1a, owner: this.group, visible: false }));
      this.list.push(this.makeDrone(i * 12, true));
    }
    this.buildCop();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'dronefind', name: 'DRONE FIND', glyph: 'D', bg: 'linear-gradient(135deg,#ff9f1a,#d35400)',
        rows: () => this.appRows(),
      });
    }
  }

  busy(): boolean {
    return this.running;
  }

  debug() {
    const live = this.list.filter((d) => d.active).length;
    return { active: this.running, visible: this.group.visible, drones: live, recoveries: this.recoveries, bigPaid: this.bigPaid };
  }

  start() {
    if (this.disposed || this.running) return;
    this.running = true;
    this.recoveries = 0;
    this.bigPaid = false;
    for (let i = 0; i < this.list.length; i++) this.list[i] = this.makeDrone(i * 12, true);
    this.focused = -1;
    this.setHud(`DRONE FIND ${this.list.length} live - recover ${GOAL}`);
    this.game.bus.emit('mission', { kind: 'start', id: 'drone-recovery', text: 'Recover the lost drones' });
    this.game.hud.toast('DRONE SWEEP STARTED', `Recover ${GOAL} drones before their batteries flatline`);
  }

  private startFromMark() {
    if (this.disposed || this.running) return;
    this.running = true;
    this.recoveries = 0;
    this.bigPaid = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'drone-recovery', text: 'Recover the lost drones' });
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false;
    this.focused = -1;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'drone-recovery' });
  }

  private makeDrone(batteryOffset: number, fresh: boolean): Drone {
    const a = Math.random() * Math.PI * 2;
    const dist = 25 + Math.random() * 65;
    return {
      active: fresh,
      x: CX + Math.cos(a) * dist, z: CZ + Math.sin(a) * dist,
      y: 7 + Math.random() * 4,
      phase: Math.random() * Math.PI * 2, speed: 0.25 + Math.random() * 0.35,
      radius: 6 + Math.random() * 10, cx: CX + Math.cos(a) * dist, cz: CZ + Math.sin(a) * dist,
      battery: Math.max(60, BATTERY_S - batteryOffset - Math.random() * 20),
      respawnIn: 0,
    };
  }

  private buildCop() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.37));
    m.object.position.set(CX + 14, 0, CZ - 10);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.cop = m;
  }

  private batteryColor(d: Drone): number {
    const f = d.battery / BATTERY_S;
    return f > 0.5 ? 0x3cdc5a : f > 0.25 ? 0xffd23f : 0xff4040;
  }

  private fmtBattery(s: number): string {
    const t = Math.max(0, Math.ceil(s));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  }

  private appRows() {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: `Recovered ${this.recoveries}/${GOAL}`, s: this.running ? 'Sweep running - recover drones before their batteries flatline' : 'No sweep running - start one to recover drones', c: '#ffd23f' },
      { t: this.running ? 'Sweep running' : 'Start sweep', s: this.running ? `Recover ${GOAL} for the big payout` : `${GOAL} recoveries bank ${PAY.big} dollars`, c: this.running ? '#3cdc5a' : '#ffd23f', act: () => { if (!this.running) this.start(); } },
      { t: 'Stop sweep', s: this.running ? 'End the run, drones keep flying on their own' : 'No sweep to stop', c: '#999999', act: () => this.stop() },
    ];
    const p = this.game.player.position;
    for (let i = 0; i < this.list.length; i++) {
      const d = this.list[i];
      if (!d.active) { rows.push({ t: `Drone ${i + 1} - lost`, s: 'Battery flat', c: '#777777', dim: true }); continue; }
      const dist = Math.round(Math.hypot(p.x - d.x, p.z - d.z));
      rows.push({
        t: `Drone ${i + 1} - ${this.fmtBattery(d.battery)} left`,
        s: `${dist} m away - blip appears under 120 m`,
        c: this.batteryColor(d) === 0x3cdc5a ? '#3cdc5a' : this.batteryColor(d) === 0xffd23f ? '#ffd23f' : '#ff4040',
        act: () => {
          this.startFromMark();
          this.focused = i;
          (this.game as any).waypoint = { x: d.x, z: d.z };
          this.game.hud.toast(`DRONE ${i + 1} MARKED`, `${this.fmtBattery(d.battery)} of battery left - close in and hold the prompt`);
        },
      });
    }
    rows.push({ t: 'Fresh wave', s: 'Start a sweep with full batteries', act: () => { if (!this.running) this.start(); else this.resetWave(); } });
    return rows;
  }

  private resetWave() {
    for (let i = 0; i < this.list.length; i++) this.list[i] = this.makeDrone(i * 12, true);
    this.focused = -1;
    this.game.hud.toast('DRONE FIND', 'Fresh wave of lost drones - 3 minutes each');
  }

  private recover(i: number) {
    const d = this.list[i];
    if (!this.running || !d.active) return;
    const frac = d.battery / BATTERY_S;
    const bonus = frac > 0.5 ? Math.round(PAY.petty * frac) : 0;
    const pay = PAY.petty + bonus;
    d.active = false;
    d.respawnIn = RESPAWN_DELAY;
    if (this.focused === i) this.focused = -1;
    this.recoveries++;
    this.game.bus.emit('cash', { amount: pay, reason: 'drone recovery' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'drone-recovery' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1, d.z) });
    if (this.recoveries >= GOAL && !this.bigPaid) {
      this.bigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'drone recovery bonus' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'drone-recovery' });
      this.game.hud.toast('SWEEP COMPLETE!', `${GOAL} drones recovered - +${PAY.big} dollars`);
      this.recoveries = 0;
      this.running = false;
      this.focused = -1;
      this.setHud('');
    } else {
      this.game.hud.toast('DRONE RECOVERED!', `+${pay} dollars${bonus ? ` (battery bonus ${bonus})` : ''} - ${this.recoveries}/${GOAL}`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!this.running) this.setHud('');
    if (!near) return;
    const p = this.game.player.position;
    // Start offer on the sidewalk by the anchor (phones: DRONE FIND app, Start sweep).
    if (!this.running && !this.game.dead && Math.hypot(p.x - (CX + 11), p.z - (CZ + 11)) < 7) {
      (this.game as any).interact?.offer({
        id: 'drone-recovery-start', x: CX + 11, y: 1, z: CZ + 11, r: 7, priority: 3,
        label: `Start drone sweep - recover ${GOAL} for ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
    this.copSpotCd = Math.max(0, this.copSpotCd - dt);

    // Hover: drift on a small circle, bob with the clock.
    const t = this.game.time;
    for (let i = 0; i < this.list.length; i++) {
      const d = this.list[i];
      if (!d.active) {
        if (this.drones) { _q.identity(); _p.set(0, -50, 0); _s.setScalar(0.001); _m.compose(_p, _q, _s); this.drones.setMatrixAt(i, _m); }
        this.rings[i].setVisible(false);
        continue;
      }
      const a = d.phase + t * d.speed;
      d.x = d.cx + Math.cos(a) * d.radius;
      d.z = d.cz + Math.sin(a) * d.radius;
      const yy = d.y + Math.sin(t * 2 + d.phase * 3) * 0.5;
      if (this.drones) {
        _q.identity(); _p.set(d.x, yy, d.z); _s.set(1, 1, 1); _m.compose(_p, _q, _s);
        this.drones.setMatrixAt(i, _m);
        this.drones.setColorAt(i, _c.setHex(this.batteryColor(d)));
      }
      const pd = Math.hypot(p.x - d.x, p.z - d.z);
      this.rings[i].set(d.x, 0.06, d.z, pd < BLIP_RANGE ? 1.6 : 1.2).setColor(this.batteryColor(d)).setVisible(pd < BLIP_RANGE);
      // Recovery offer: hold 1.5 s, works on foot or driving. Only during a run.
      if (this.running && !this.game.dead && pd < 6 && (this.focused < 0 || this.focused === i)) {
        (this.game as any).interact?.offer({
          id: `drone-recovery-${i}`, x: d.x, y: 1, z: d.z, r: 6, priority: 4, hold: 1.5, vehicleOk: true,
          label: `Recover drone ${i + 1} - ${this.fmtBattery(d.battery)} battery`,
          act: () => this.recover(i),
        });
      }
    }
    // One blip: nearest live drone, only during a run and within 120 m of the player.
    let bestI = -1, bestD = BLIP_RANGE;
    if (this.running) for (let i = 0; i < this.list.length; i++) {
      const d = this.list[i];
      if (!d.active) continue;
      const dd = Math.hypot(p.x - d.x, p.z - d.z);
      if (dd < bestD) { bestD = dd; bestI = i; }
    }
    if (bestI >= 0) {
      const d = this.list[bestI];
      this.blip.x = d.x; this.blip.z = d.z;
      this.blip.color = this.batteryColor(d) === 0x3cdc5a ? '#3cdc5a' : this.batteryColor(d) === 0xffd23f ? '#ffd23f' : '#ff4040';
      this.game.frameBlips.push(this.blip);
    }

    // Cop ped: slow patrol, turns to face the player, spots within 5 m.
    if (this.cop) {
      const copPos = this.cop.object.position;
      this.copAngle += dt * 0.25;
      const tx = CX + 14 + Math.cos(this.copAngle) * 18;
      const tz = CZ - 10 + Math.sin(this.copAngle) * 18;
      copPos.x += (tx - copPos.x) * Math.min(1, dt * 0.6);
      copPos.z += (tz - copPos.z) * Math.min(1, dt * 0.6);
      const cpDist = Math.hypot(p.x - copPos.x, p.z - copPos.z);
      if (cpDist < 30) {
        this.cop.object.rotation.y = Math.atan2(p.x - copPos.x, p.z - copPos.z);
        if (this.cop.ready && this.cop.current !== 'idle') this.cop.play('idle', 0);
      } else if (this.cop.ready && this.cop.current !== 'walk') {
        this.cop.play('walk', 0.2);
      }
      if (cpDist < 5 && this.copSpotCd <= 0 && !this.game.dead) {
        this.copSpotCd = 10;
        this.game.wanted?.addHeat(25);
        this.game.hud.toast('COP SPOTTED YOU!', '+25 heat - the officer saw the recovery');
      }
      this.cop.update(dt);
    }

    // 1 Hz battery drain / respawn.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      for (let i = 0; i < this.list.length; i++) {
        const d = this.list[i];
        if (d.active) {
          d.battery -= 1;
          if (d.battery <= 0) {
            d.active = false;
            if (this.focused === i) this.focused = -1;
            d.respawnIn = RESPAWN_DELAY;
            this.game.hud.toast(`DRONE ${i + 1} LOST`, 'Battery flat - gone for good');
          }
        } else if (d.respawnIn > 0) {
          d.respawnIn -= 1;
          if (d.respawnIn <= 0) this.list[i] = this.makeDrone(0, true);
        }
      }
      const live = this.list.filter((d) => d.active).length;
      if (!this.running) { this.setHud(''); }
      else if (live === 0) {
        // Loss: every drone is down (recovered or battery flat) before the goal.
        this.running = false;
        this.focused = -1;
        this.setHud('');
        this.game.bus.emit('mission', { kind: 'fail', id: 'drone-recovery' });
        this.game.hud.toast('SWEEP FAILED', `${this.recoveries}/${GOAL} recovered - no drones left flying`);
      } else {
        this.setHud(`DRONE FIND ${live} live - recovered ${this.recoveries}/${GOAL}`);
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.drones?.dispose();
    this.drones = null;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.cop = null;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).droneRecoveryRun;
  }
}
