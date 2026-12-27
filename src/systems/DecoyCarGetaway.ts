/**
 * S994/S1354 - Decoy Car Getaway: leave them the wrong car.
 * Night hours 20:00-02:00 at (-60, -151) (pavement north of the z=-164 street). A 4-minute getaway with ONE reusable
 * decoy car: plant it at a blipped drop point and the nearest cop car breaks
 * off and investigates it, staying distracted for up to 30 s. Pick the decoy up
 * and re-plant it at another point to redirect the chase mid-run. The banked
 * payout scales with total cop-seconds distracted (15 dollars each), not with
 * plants (20 dollars each), so one well-placed decoy beats rushed re-plants.
 * Reach 90 distracted seconds to bank early; the timer expiring banks whatever
 * you earned (15+ distracted seconds). Heat drop: -100 at 60+ seconds, else -50.
 * If the cop car that hunts you stays within 9 m for 3 s the run ends. 2 cop cars, one
 * blip. PursuitPayday is probed with ?. only. Phone tier: plant, pick-up and
 * bank are hold/tap offers, driving is the tap-stick.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const HOME_X = -60, HOME_Z = -151;
const RUN_SECONDS = 240;
const COUNT = 4;
const HOLD = 1.5;
const PICKUP_HOLD = 0.8;
const DECOY_TTL = 30;
const DISTRACT_RADIUS = 35;
const SEC_RATE = 15;
const PLANT_PAY = 20;
const GOAL_DISTRACTED = 90;
const MIN_BANK = 15;
const CATCH_RANGE = 9;
const CATCH_TIME = 3;
const NEAR = 400;
const MAX_DECOYS = 1;
const MAX_COPS = 2;
// Drop points in order (offsets from home); the first is the show-spot north of home.
const OFFSETS: readonly (readonly [number, number])[] = [
  [-14, 44], [-56, -36], [-14, -32], [28, -6], // clear of the houses
];

interface Decoy { id: number; v: Vehicle; x: number; z: number; ttl: number }
interface Cop { v: Vehicle; mode: 'hunt' | 'investigate' | 'search'; decoy: Decoy | null; tx: number; tz: number; searchT: number }

export class DecoyCarGetaway implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 90 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private targetRing!: InstHandle;
  private targetBeam!: InstHandle;
  private beacon!: InstHandle;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ff3355', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private planted = 0;
  private distracted = 0;
  private carrying = false;
  private runs = 0;
  private catchT = 0;
  private poll = 0;
  private pursuitBusy = false;
  private decoySeq = 0;
  private visited: boolean[] = [];
  private points: { x: number; z: number }[] = [];
  private decoys: Decoy[] = [];
  private cops: Cop[] = [];
  private decoyKind: string;
  private copKind: string;

  constructor(private game: Game) {
    (game as any).decoyCarGetaway = this;
    this.group.name = 'decoy-car-getaway';
    game.gfx.scene.add(this.group);
    this.decoyKind = this.pickKind(['sedan', 'suv', 'muscle', 'hatchback-sports']);
    this.copKind = this.pickKind(['police', 'sedan']);
    this.buildHome();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3.2, color: 0xff3355, owner: this.group });
    this.targetRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.targetBeam = inst.add('beam', { x: HOME_X, y: 0, z: HOME_Z, sx: 0.5, sy: 9, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.beacon = inst.add('orb', { x: HOME_X, y: 1.4, z: HOME_Z, scale: 0.45, color: 0xff2244, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - run over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'decoy-car', name: 'DECOY CAR GETAWAY', glyph: 'D', bg: '#5a1016',
        rows: () => [
          { t: 'Decoy Car Getaway', s: this.running ? `${Math.floor(this.distracted)}s distracted - banked ${this.projectedPayout()} dollars - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? 'Open 20:00-02:00 - drive to the ring' : 'Closed - opens 20:00', c: '#ff3355' },
          { t: 'Start a getaway', s: this.running ? 'Getaway live' : `Plant a decoy, pull cops off you - ${SEC_RATE} dollars per cop-second`, act: () => { if (!this.running && this.isOpen()) this.startRun(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private pickKind(prefs: string[]): string {
    for (const k of prefs) if (k in VEHICLE_SPECS) return k;
    return Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 20 || h < 2;
  }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }

  private probePursuit() {
    try {
      const p = this.game.feature<{ debug?: () => { active?: boolean } }>('PursuitPayday');
      this.pursuitBusy = !!p && typeof p.debug === 'function' && p.debug()?.active === true;
    } catch { this.pursuitBusy = false; }
  }

  private buildHome() {
    const orange: THREE.BufferGeometry[] = []; const dark: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    add(orange, HOME_X, 0.75, HOME_Z - 3, 6, 0.45, 0.3);
    add(orange, HOME_X - 2.8, 0.35, HOME_Z - 3, 0.25, 0.7, 0.25); add(orange, HOME_X + 2.8, 0.35, HOME_Z - 3, 0.25, 0.7, 0.25);
    for (let i = 0; i < 4; i++) add(dark, HOME_X - 2.1 + i * 1.4, 0.75, HOME_Z - 3, 0.6, 0.46, 0.32);
    for (let i = 0; i < 3; i++) {
      add(orange, HOME_X - 4.5, 0.35, HOME_Z - 4 + i * 2, 0.5, 0.7, 0.5);
      add(orange, HOME_X + 4.5, 0.35, HOME_Z - 4 + i * 2, 0.5, 0.7, 0.5);
    }
    add(dark, HOME_X + 5.5, 1.4, HOME_Z + 1, 0.3, 2.8, 0.3); // beacon pole
    add(orange, HOME_X + 5.5, 3, HOME_Z + 1, 0.9, 0.5, 0.9);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    };
    mk(orange, mats.std({ color: 0xff3355, roughness: 0.7 }));
    mk(dark, mats.std({ color: 0x22242a, roughness: 0.6 }));
    props.add(this.group, 'sign', { x: HOME_X + 7, z: HOME_Z, rotY: -Math.PI / 2, text: 'DECOY\nCAR', color: 0xff3355 });
    props.add(this.group, 'lamp', { x: HOME_X - 7, z: HOME_Z + 2 });
  }

  private projectedPayout(): number {
    return Math.round(this.distracted * SEC_RATE) + this.planted * PLANT_PAY;
  }

  private startRun() {
    if (this.disposed || this.running || this.game.dead || !this.isOpen()) return;
    this.probePursuit();
    this.clearCars();
    this.points = OFFSETS.map(([dx, dz]) => ({
      x: HOME_X + dx + (Math.random() - 0.5) * 6,
      z: HOME_Z + dz + (Math.random() - 0.5) * 6,
    }));
    this.visited = this.points.map(() => false);
    this.running = true; this.timeLeft = RUN_SECONDS;
    this.planted = 0; this.distracted = 0; this.carrying = true; this.catchT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'decoy-car-getaway', text: 'Plant the decoy - nearest cop investigates for up to 30s' });
    this.game.hud.toast('DECOY CAR GETAWAY', `Plant the decoy at a blipped point - ${SEC_RATE} dollars per cop-second distracted`);
    this.spawnCops();
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private graceT = 0;
  private plantDecoy(pt: { x: number; z: number }, pointIndex: number) {
    if (!this.running || !this.carrying) return;
    const v = this.game.spawnVehicle(this.decoyKind, new THREE.Vector3(pt.x, 0.9, pt.z), Math.atan2(pt.x - HOME_X, pt.z - HOME_Z), 0x9a1f2e);
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
    const d: Decoy = { id: ++this.decoySeq, v, x: pt.x, z: pt.z, ttl: DECOY_TTL };
    this.decoys.push(d);
    this.carrying = false; this.catchT = 0; this.graceT = 7; // time to walk away before the cop car that comes for it counts
    if (pointIndex >= 0 && pointIndex < this.visited.length) this.visited[pointIndex] = true;
    this.planted++;
    this.assignNearestCop(d);
    this.game.hud.toast('DECOY PLANTED', `Now get 20 m away - the cop car comes here and must not see you`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private pickupDecoy() {
    const d = this.decoys[0]; if (!this.running || !d || this.carrying) return;
    this.removeDecoyCar(d);
    this.decoys.length = 0;
    this.carrying = true;
    for (const c of this.cops) if (c.mode === 'investigate' && c.decoy === d) {
      c.mode = 'search'; c.decoy = null; c.tx = d.x; c.tz = d.z; c.searchT = 4;
    }
    this.game.hud.toast('DECOY RECOVERED', 'Re-plant it at another point to redirect the chase');
  }

  private removeDecoyCar(d: Decoy) {
    if (!d.v.destroyed && this.game.player.vehicle !== d.v) {
      try { d.v.input.throttle = 0; d.v.input.steer = 0; d.v.input.handbrake = true; this.game.removeVehicle(d.v); } catch { /* gone */ }
    }
  }

  private assignNearestCop(d: Decoy) {
    let best: Cop | null = null; let bestDist = Infinity;
    for (const c of this.cops) {
      if (c.v.destroyed) continue;
      const dist = (c.v.position.x - d.x) ** 2 + (c.v.position.z - d.z) ** 2;
      if (dist < bestDist) { bestDist = dist; best = c; }
    }
    if (best) { best.mode = 'investigate'; best.decoy = d; }
  }

  private spawnCops() {
    const offsets: readonly (readonly [number, number])[] = [[-34, -22], [30, 26]];
    for (const [dx, dz] of offsets) {
      if (this.cops.length >= MAX_COPS) break;
      const v = this.game.spawnVehicle(this.copKind, new THREE.Vector3(HOME_X + dx, 0.9, HOME_Z + dz), Math.atan2(-dx, -dz));
      v.driver = 'ai'; v.input.handbrake = false;
      this.cops.push({ v, mode: 'hunt', decoy: null, tx: 0, tz: 0, searchT: 0 });
    }
  }

  private steerToward(c: Cop, x: number, z: number, arrive: number) {
    const v = c.v;
    const dx = x - v.position.x, dz = z - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < arrive) { v.input.throttle = v.speed > 1 ? -0.8 : 0; v.input.steer = 0; v.input.handbrake = v.speed <= 1; return; }
    const f = v.forward();
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    const want = Math.min(16, 3 + (dist - arrive) * 0.45); // slows down in time instead of rolling on into the player
    v.input.throttle = v.speed > want + 1 ? -0.7 : Math.abs(crossY) > dist * 0.85 ? 0.3 : 0.7;
    v.input.handbrake = false;
  }

  private steerCop(c: Cop, dt: number) {
    const v = c.v;
    if (v.destroyed) return;
    if (c.mode === 'investigate') {
      const d = c.decoy;
      if (!d || d.v.destroyed) { c.mode = 'search'; c.decoy = null; c.tx = d?.x ?? v.position.x; c.tz = d?.z ?? v.position.z; c.searchT = 4; return; }
      this.steerToward(c, d.v.position.x, d.v.position.z, 5);
    } else if (c.mode === 'search') {
      c.searchT -= dt;
      if (c.searchT <= 0) { c.mode = 'hunt'; c.decoy = null; return; }
      this.steerToward(c, c.tx, c.tz, 4);
    } else {
      const p = this.game.player.position;
      this.steerToward(c, p.x, p.z, 24); // shadows outside catch range until a decoy pulls it off
    }
  }

  private removeCop(c: Cop) {
    const i = this.cops.indexOf(c); if (i >= 0) this.cops.splice(i, 1);
    if (!c.v.destroyed && this.game.player.vehicle !== c.v) {
      try { c.v.input.throttle = 0; c.v.input.steer = 0; c.v.input.handbrake = true; this.game.removeVehicle(c.v); } catch { /* gone */ }
    }
  }

  private clearCars() {
    for (const d of this.decoys) {
      if (!d.v.destroyed && this.game.player.vehicle !== d.v) {
        try { d.v.input.throttle = 0; d.v.input.steer = 0; d.v.input.handbrake = true; this.game.removeVehicle(d.v); } catch { /* gone */ }
      }
    }
    this.decoys.length = 0;
    while (this.cops.length) this.removeCop(this.cops[0]);
  }

  private bankRun() {
    if (!this.running || this.distracted < MIN_BANK) return false;
    const payout = this.projectedPayout();
    const heatDrop = this.distracted >= 60 ? -100 : -50;
    this.runs++;
    this.game.bus.emit('cash', { amount: payout, reason: 'decoy car getaway - cop-seconds distracted' });
    this.addHeat(heatDrop);
    this.game.bus.emit('mission', { kind: 'pass', id: 'decoy-car-getaway', text: `${Math.floor(this.distracted)} cop-seconds distracted - +${payout} dollars, heat ${heatDrop}` });
    this.game.hud.toast('GETAWAY BANKED!', `${Math.floor(this.distracted)}s distracted - +${payout} dollars, heat ${heatDrop}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.endRun(true);
    return true;
  }

  private endRun(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.carrying = false;
    this.clearCars();
    this.targetRing.setVisible(false); this.targetBeam.setVisible(false); this.beacon.setVisible(false);
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'decoy-car-getaway', text: why }); this.game.hud.toast('GETAWAY OVER', why); }
  }

  private onTimeout() {
    if (this.distracted >= MIN_BANK) { this.game.hud.toast('TIME UP - BANKING', `${Math.floor(this.distracted)}s distracted`); this.bankRun(); return; }
    this.endRun(false, `Time up - only ${Math.floor(this.distracted)}s of cop distraction banked (need ${MIN_BANK}s)`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - HOME_X, cam.z - HOME_Z);
    const camNear = camDist < NEAR || this.running;
    this.group.visible = camNear;
    this.homeRing.setVisible(camNear && !this.running);
    if (!camNear && !this.running) { this.setHud(this.isOpen() ? '' : 'DECOY CAR GETAWAY - opens 20:00-02:00'); return; }
    this.poll -= dt;
    if (this.poll <= 0) { this.poll = 1; if (!this.running) this.probePursuit(); }
    if (!this.running) {
      if (this.isOpen() && !this.game.dead) {
        this.blip.x = HOME_X; this.blip.z = HOME_Z; this.blip.color = '#ff3355'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if ((p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'decoy-car-start', x: HOME_X, y: 1, z: HOME_Z, r: 6, priority: 4, vehicleOk: true,
            label: `Decoy Car Getaway - plant, distract cops, bank ${SEC_RATE} dollars per cop-second`,
            act: () => this.startRun(),
          });
        }
        this.setHud(this.pursuitBusy ? 'DECOY CAR GETAWAY - Pursuit Payday is live, still open' : '');
      } else {
        this.setHud('DECOY CAR GETAWAY - opens 20:00-02:00 (drive up)');
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    // Age the single decoy; on burn-out the kit returns and its cop searches on.
    const d = this.decoys[0];
    if (d) {
      d.ttl -= dt;
      if (d.ttl <= 0 || d.v.destroyed) {
        this.removeDecoyCar(d);
        this.decoys.length = 0;
        for (const c of this.cops) if (c.mode === 'investigate' && c.decoy === d) {
          c.mode = 'search'; c.decoy = null; c.tx = d.x; c.tz = d.z; c.searchT = 4;
        }
        this.carrying = true;
        this.game.hud.toast('DECOY BURNED OUT', 'Kit back in hand - plant it somewhere new');
      }
    }
    const active = this.decoys[0];
    if (active && !active.v.destroyed) {
      this.beacon.set(active.v.position.x, 1.4, active.v.position.z, 0.45 + Math.sin(this.game.time * 6) * 0.15);
      this.beacon.setVisible(true);
    } else this.beacon.setVisible(false);
    for (let i = this.cops.length - 1; i >= 0; i--) this.steerCop(this.cops[i], dt);
    // Distracted: a cop investigating a live decoy and closing in on it.
    for (const c of this.cops) {
      if (c.mode !== 'investigate' || !c.decoy || c.decoy.v.destroyed || c.v.destroyed) continue;
      if (Math.hypot(c.v.position.x - c.decoy.v.position.x, c.v.position.z - c.decoy.v.position.z) < DISTRACT_RADIUS) this.distracted += dt;
    }
    if (this.distracted >= GOAL_DISTRACTED) { this.bankRun(); return; }
    // Caught: a cop car on top of you for 3 s.
    const p = this.game.player.position;
    let copNear = false;
    for (const c of this.cops) if (c.mode === 'hunt' && !c.v.destroyed && Math.hypot(c.v.position.x - p.x, c.v.position.z - p.z) < CATCH_RANGE) { copNear = true; break; }
    this.graceT = Math.max(0, this.graceT - dt);
    this.catchT = copNear && this.graceT <= 0 ? this.catchT + dt : Math.max(0, this.catchT - dt * 2);
    if (this.catchT >= CATCH_TIME) { this.endRun(false, 'A cop car stayed on you - busted'); return; }
    // Blip / ring: next unvisited point while carrying, the planted decoy otherwise.
    let targetX = HOME_X, targetZ = HOME_Z, targetIdx = -1;
    if (this.carrying) {
      targetIdx = this.visited.findIndex((v) => !v);
      if (targetIdx < 0) targetIdx = 0;
      const pt = this.points[targetIdx]; if (pt) { targetX = pt.x; targetZ = pt.z; }
    } else if (active && !active.v.destroyed) {
      targetX = active.v.position.x; targetZ = active.v.position.z;
    }
    this.blip.x = targetX; this.blip.z = targetZ; this.blip.color = this.carrying ? '#ffd23f' : '#ff3355'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    const pulse = 3 + Math.sin(this.game.time * 5) * 0.3;
    this.targetRing.set(targetX, 0.06, targetZ, pulse); this.targetRing.setVisible(true);
    this.targetBeam.set(targetX, 0, targetZ, 1); this.targetBeam.setVisible(true);
    const dist = Math.hypot(p.x - targetX, p.z - targetZ);
    if (!this.game.dead) {
      if (this.carrying) {
        // Plant at whichever drop point the player is actually standing at.
        let nearIdx = -1; let nearDist = 5;
        for (let i = 0; i < this.points.length; i++) {
          const dd = Math.hypot(p.x - this.points[i].x, p.z - this.points[i].z);
          if (dd < nearDist) { nearDist = dd; nearIdx = i; }
        }
        if (nearIdx >= 0) {
          const pt = this.points[nearIdx];
          (this.game as any).interact?.offer({
            id: 'decoy-car-plant', x: pt.x, y: 1, z: pt.z, r: 5, priority: 5, hold: HOLD, vehicleOk: true,
            label: `Plant decoy car - hold to work${this.wantedLevel() > 0 ? ' (wanted)' : ''} - nearest cop investigates 30s`,
            act: () => this.plantDecoy(pt, nearIdx),
          });
        } else if (this.distracted >= MIN_BANK && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'decoy-car-bank', x: HOME_X, y: 1, z: HOME_Z, r: 6, priority: 3, vehicleOk: true,
            label: `Bank getaway - ${Math.floor(this.distracted)}s distracted pays ${this.projectedPayout()} dollars`,
            act: () => this.bankRun(),
          });
        }
      } else if (active && !active.v.destroyed && this.game.player.vehicle !== active.v && Math.hypot(p.x - active.v.position.x, p.z - active.v.position.z) < 5) {
        (this.game as any).interact?.offer({
          id: 'decoy-car-pickup', x: active.v.position.x, y: 1, z: active.v.position.z, r: 5, priority: 6, hold: PICKUP_HOLD, vehicleOk: true,
          label: 'Pick up decoy car - re-plant to redirect the cop',
          act: () => this.pickupDecoy(),
        });
      } else if (this.distracted >= MIN_BANK && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'decoy-car-bank', x: HOME_X, y: 1, z: HOME_Z, r: 6, priority: 3, vehicleOk: true,
          label: `Bank getaway - ${Math.floor(this.distracted)}s distracted pays ${this.projectedPayout()} dollars`,
          act: () => this.bankRun(),
        });
      }
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`${this.carrying ? 'CARRYING DECOY' : 'DECOY PLANTED'} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(dist)}m - ${Math.floor(this.distracted)}s distracted (${GOAL_DISTRACTED}s to bank early) - projected ${this.projectedPayout()} - plants ${this.planted}${copNear ? ` - COP CLOSE ${this.catchT.toFixed(1)}/3s` : ''}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      carrying: this.carrying, planted: this.planted, distracted: Math.round(this.distracted * 10) / 10,
      projectedPayout: this.projectedPayout(), decoys: this.decoys.length, cops: this.cops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      runs: this.runs, catchT: Math.round(this.catchT * 10) / 10,
      open: this.isOpen(), decoyKind: this.decoyKind, copKind: this.copKind,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearCars();
    try { this.homeRing.remove(); this.targetRing.remove(); this.targetBeam.remove(); this.beacon.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).decoyCarGetaway;
  }
}
