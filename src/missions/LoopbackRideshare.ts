import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from '../systems/Bank';

/** S542 - Loopback rideshare: hail an echo-bot cab.
 *  Loopback only: every entry point returns immediately unless
 *  `game.net?.mode === 'loop'`, so single-player, the stream without
 *  `&net=loop` and real online play are untouched. No server messages.
 *  An interact offer anywhere on the grid hails a real 'taxi' vehicle
 *  (VEHICLE_SPECS.taxi, verified) that drives itself on the road grid
 *  using kinematic-velocity steering (the FarCars pattern: body switched
 *  to KinematicVelocityBased, Vehicle.fixedUpdate wrapped once to skip
 *  the suspension step while the bot drives). It picks the player up,
 *  drives to a blipped destination 200-500 m away, pays the fare by
 *  distance between PAY.petty and PAY.job, and chats one canned line
 *  at pickup and one at drop-off in a speech bubble over the cab. */

const PITCH = 82;
const HALF = 6;
const EXTENT = 492;
const CRUISE = 12; // m/s
const PICKUP_R = 4.5;
const DROP_R = 5;
const COOLDOWN_S = 10;
const FAR_M = 900;

const PICKUP_LINES = [
  'echo cab arriving. please do not wave at the loop',
  'your ride is an echo. still counts as a ride',
  'I am the taxi. the taxi is an echo. we are both fine with this',
  'loopback fare, zero lag. hop in before the snapshot catches up',
];
const DROP_LINES = [
  'arrived. tip the echo, it dreams in polygons',
  'destination reached. the loop approves of this trip',
  'you are here. I am here. the server is somewhere else',
  'fare paid. hail again whenever the echo calls',
];

type Phase = 'idle' | 'inbound' | 'riding' | 'done';

interface Waypoint { x: number; z: number }

export class LoopbackRideshare implements System {
  static anchor = { x: 0, z: 0, r: 500 };

  private phase: Phase = 'idle';
  private cab: Vehicle | null = null;
  private origFixed: ((dt: number) => void) | null = null;
  private route: Waypoint[] = [];
  private wpIdx = 0;
  private dest: { x: number; z: number } | null = null;
  private blip: { x: number; z: number; color: string } | null = null;
  private trips = 0;
  private cooldown = 0;
  private chatUntil = 0;
  private chatLine = '';
  private bubble: HTMLDivElement | null = null;
  private bubbleStyle: HTMLStyleElement | null = null;
  private readonly _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).loopbackRideshare = this;
  }

  private loop(): boolean {
    return ((this.game as any).net as { mode?: string } | undefined)?.mode === 'loop';
  }

  private groundY(x: number, z: number): number {
    try {
      const y = (this.game.city as any)?.heightAt?.(x, z);
      return typeof y === 'number' && Number.isFinite(y) ? y : 0;
    } catch { return 0; }
  }

  private nearestRoad(v: number): number {
    return Math.round(v / PITCH) * PITCH;
  }

  /** Manhattan grid route: first along x to the destination road, then along z. */
  private buildRoute(from: { x: number; z: number }, to: { x: number; z: number }): Waypoint[] {
    const pts: Waypoint[] = [];
    const fx = this.nearestRoad(from.x);
    const fz = this.nearestRoad(from.z);
    if (Math.abs(from.x - fx) > 2 || Math.abs(from.z - fz) > 2) pts.push({ x: fx, z: fz });
    if (Math.abs(to.x - fx) > 1) pts.push({ x: to.x, z: fz });
    if (Math.abs(to.z - fz) > 1) pts.push({ x: to.x, z: to.z });
    if (Math.abs(to.x - (pts.length ? pts[pts.length - 1].x : fx)) > 2 || Math.abs(to.z - (pts.length ? pts[pts.length - 1].z : fz)) > 2) pts.push({ x: to.x, z: to.z });
    if (!pts.length) pts.push({ x: to.x, z: to.z });
    return pts;
  }

  private pickDestination(from: { x: number; z: number }): { x: number; z: number } | null {
    for (let i = 0; i < 24; i++) {
      const x = (Math.floor(Math.random() * (HALF * 2 + 1)) - HALF) * PITCH;
      const z = (Math.floor(Math.random() * (HALF * 2 + 1)) - HALF) * PITCH;
      const d = Math.hypot(x - from.x, z - from.z);
      if (d >= 200 && d <= 500) return { x, z };
    }
    return null;
  }

  private pickStart(from: { x: number; z: number }): { x: number; z: number } {
    const x = this.nearestRoad(from.x + (Math.random() < 0.5 ? -1 : 1) * PITCH);
    const z = this.nearestRoad(from.z + (Math.random() < 0.5 ? -1 : 1) * PITCH);
    return { x: THREE.MathUtils.clamp(x, -EXTENT, EXTENT), z: THREE.MathUtils.clamp(z, -EXTENT, EXTENT) };
  }

  private makeBubble(): void {
    if (this.bubble) return;
    const style = document.createElement('style');
    style.textContent = '#hb-ride-bubble{position:fixed;display:none;max-width:270px;padding:7px 11px;pointer-events:none;' +
      'z-index:25;background:#101820;color:#ffe45e;border:1px solid rgba(255,214,40,.75);border-radius:10px;' +
      'font:600 14px/1.25 Rajdhani,system-ui,sans-serif;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.45)}' +
      '#hb-ride-bubble b{display:block;font-size:11px;letter-spacing:.08em;color:#9fd8ff;margin-bottom:1px}';
    document.head.appendChild(style);
    this.bubbleStyle = style;
    const el = document.createElement('div');
    el.id = 'hb-ride-bubble';
    el.innerHTML = '<b>ECHO CAB</b><span></span>';
    document.body.appendChild(el);
    this.bubble = el;
  }

  private chat(line: string): void {
    this.chatLine = line;
    this.chatUntil = this.game.time + 4.5;
    if (!this.bubble) this.makeBubble();
    const span = this.bubble?.querySelector('span');
    if (span) span.textContent = line;
  }

  private updateBubble(): void {
    if (!this.bubble || !this.cab || this.game.time > this.chatUntil) {
      if (this.bubble) this.bubble.style.display = 'none';
      return;
    }
    this._v.copy(this.cab.position); this._v.y += 2.8;
    if (this._v.distanceTo(this.game.gfx.camera.position) > 160) { this.bubble.style.display = 'none'; return; }
    this._v.project(this.game.gfx.camera);
    if (!Number.isFinite(this._v.x) || this._v.z > 1) { this.bubble.style.display = 'none'; return; }
    this.bubble.style.display = 'block';
    this.bubble.style.left = `${((this._v.x * 0.5 + 0.5) * window.innerWidth - 130).toFixed(1)}px`;
    this.bubble.style.top = `${((-this._v.y * 0.5 + 0.5) * window.innerHeight - 12).toFixed(1)}px`;
  }

  private hail(): void {
    if (this.phase !== 'idle' || this.cab || this.cooldown > 0 || !this.loop()) return;
    const p = this.game.player;
    if (!p || p.vehicle) return;
    const dest = this.pickDestination(p.position);
    if (!dest) return;
    const start = this.pickStart(p.position);
    const yaw = Math.atan2(dest.x - start.x, dest.z - start.z);
    let cab: Vehicle | null = null;
    try {
      cab = this.game.spawnVehicle('taxi', new THREE.Vector3(start.x, 0.9, start.z), yaw, 0xffc62e);
    } catch { cab = null; }
    if (!cab) return;
    // Bot drives the cab itself: kinematic velocity, no suspension step.
    this.cab = cab;
    this.origFixed = cab.fixedUpdate.bind(cab);
    const self = this;
    cab.fixedUpdate = function (dt: number) {
      const lv = this.body.linvel();
      this.speed = lv.x * Math.sin(this.yaw) + lv.z * Math.cos(this.yaw);
      this.impact = 0;
      void dt; void self;
    };
    cab.body.setBodyType(RAPIER.RigidBodyType.KinematicVelocityBased, true);
    cab.driver = 'ai';
    cab.input.handbrake = false;
    this.dest = dest;
    this.route = this.buildRoute(start, { x: p.position.x, z: p.position.z });
    this.wpIdx = 0;
    this.phase = 'inbound';
    this.blip = { x: dest.x, z: dest.z, color: '#ffc62e' };
    this.game.blips.push(this.blip);
    this.chat(PICKUP_LINES[Math.floor(Math.random() * PICKUP_LINES.length)]);
    this.game.hud?.toast('ECHO CAB HAILED', 'your bot taxi is on the grid - destination blipped', 4);
  }

  /** Steer the kinematic cab toward the current waypoint. Returns true when the final waypoint is reached. */
  private driveCab(dt: number, stopR: number): boolean {
    const cab = this.cab;
    if (!cab) return true;
    const wp = this.route[this.wpIdx];
    if (!wp) return true;
    const t = cab.body.translation();
    const dx = wp.x - t.x;
    const dz = wp.z - t.z;
    const dist = Math.hypot(dx, dz);
    const last = this.wpIdx >= this.route.length - 1;
    if (dist < stopR && last) return true;
    if (dist < 6 && !last) { this.wpIdx++; return this.driveCab(0, stopR); }
    const wantYaw = Math.atan2(dx, dz);
    const cur = cab.yaw;
    let diff = wantYaw - cur;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const yawRate = THREE.MathUtils.clamp(diff * 2.2, -1.1, 1.1);
    let speed = CRUISE * THREE.MathUtils.clamp(1 - Math.abs(diff) * 0.55, 0.3, 1);
    if (last && dist < 14) speed = Math.min(speed, 3 + dist * 0.35);
    cab.body.setLinvel({ x: Math.sin(cur) * speed, y: 0, z: Math.cos(cur) * speed }, true);
    cab.body.setAngvel({ x: 0, y: yawRate, z: 0 }, true);
    void dt;
    return false;
  }

  private stopCab(): void {
    if (!this.cab) return;
    this.cab.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.cab.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.cab.input.handbrake = true;
    this.cab.speed = 0;
  }

  private pickup(): void {
    const p = this.game.player;
    if (!p || !this.cab) return;
    if (p.vehicle) { this.endTrip(false); return; }
    p.enter(this.cab);
    this.game.bus.emit('playerEnterVehicle', { vehicle: this.cab });
    this.phase = 'riding';
    this.chat(PICKUP_LINES[Math.floor(Math.random() * PICKUP_LINES.length)]);
    this.game.hud?.toast('ON BOARD', 'echo cab en route to the blip', 3);
  }

  private dropoff(): void {
    const p = this.game.player;
    if (!p || !this.cab || !this.dest) return;
    p.exit();
    this.game.bus.emit('playerExitVehicle', { vehicle: this.cab });
    const dist = Math.hypot(this.dest.x - p.position.x, this.dest.z - p.position.z);
    const pay = Math.round(PAY.petty + ((Math.min(500, Math.max(200, dist)) - 200) / 300) * (PAY.job - PAY.petty));
    this.trips++;
    this.phase = 'done';
    this.chat(DROP_LINES[Math.floor(Math.random() * DROP_LINES.length)]);
    this.game.bus.emit('cash', { amount: pay, reason: 'loopback-rideshare' });
    this.game.hud?.toast('FARE PAID', `${pay} dollars - you are at the blip`, 4);
    this.removeBlip();
    this.stopCab();
    this.cooldown = COOLDOWN_S;
    // Park the cab a moment, then take it off the street.
    this.phase = 'idle';
    const cab = this.cab;
    this.cab = null;
    this.origFixed = null;
    try { this.game.removeVehicle(cab); } catch { /* already gone */ }
  }

  private removeBlip(): void {
    if (!this.blip) return;
    const i = this.game.blips.indexOf(this.blip);
    if (i >= 0) this.game.blips.splice(i, 1);
    this.blip = null;
  }

  private endTrip(won: boolean): void {
    void won;
    const p = this.game.player;
    const cab = this.cab;
    if (cab && p?.vehicle === cab) {
      try { p.exit(); this.game.bus.emit('playerExitVehicle', { vehicle: cab }); } catch { /* ignore */ }
    }
    if (this.cab) {
      try { this.game.removeVehicle(this.cab); } catch { /* already gone */ }
    }
    this.cab = null;
    this.origFixed = null;
    this.removeBlip();
    this.phase = 'idle';
    this.cooldown = COOLDOWN_S;
    if (this.bubble) this.bubble.style.display = 'none';
  }

  update(dt: number): void {
    if (!this.loop()) {
      if (this.cab) this.endTrip(false);
      if (this.bubble) this.bubble.style.display = 'none';
      return;
    }
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player;
    if (!p) return;
    if (this.phase === 'idle') {
      if (this.cab) this.endTrip(false);
      const inGrid = Math.abs(p.position.x) <= EXTENT && Math.abs(p.position.z) <= EXTENT && !p.vehicle && this.cooldown <= 0;
      const interact = (this.game as any).interact;
      if (inGrid && interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'loopback-rideshare-hail', x: p.position.x, y: this.groundY(p.position.x, p.position.z) + 1, z: p.position.z,
          r: 3.5, priority: 3, label: 'Hail an echo-bot cab', act: () => this.hail(),
        });
      }
      return;
    }
    if (!this.cab || this.cab.destroyed) { this.endTrip(false); return; }
    // Player got out / cab wrecked: bail out cleanly.
    if (this.phase === 'riding' && p.vehicle !== this.cab) { this.endTrip(false); return; }
    if (this.phase === 'inbound') {
      if (this.driveCab(dt, PICKUP_R)) {
        this.stopCab();
        // Only board if the player is still waiting nearby.
        if (Math.hypot(p.position.x - this.cab.position.x, p.position.z - this.cab.position.z) < 10) this.pickup();
        else this.endTrip(false);
      }
    } else if (this.phase === 'riding' && this.dest) {
      if (this.driveCab(dt, DROP_R)) this.dropoff();
    }
    this.updateBubble();
  }

  dispose(): void {
    if (this.cab) {
      const cab = this.cab;
      this.cab = null;
      try { this.game.removeVehicle(cab); } catch { /* already gone */ }
    }
    this.removeBlip();
    if (this.bubble) { this.bubble.remove(); this.bubble = null; }
    if (this.bubbleStyle) { this.bubbleStyle.remove(); this.bubbleStyle = null; }
    delete (this.game as any).loopbackRideshare;
  }

  debug(): { active: boolean; visible: boolean; riding: boolean; trips: number; phase: string } {
    return {
      active: this.loop(),
      visible: this.cab !== null && this.phase !== 'idle',
      riding: this.phase === 'riding',
      trips: this.trips,
      phase: this.phase,
    };
  }
}
