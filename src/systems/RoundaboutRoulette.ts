/**
 * S1321 - Roundabout Roulette at (-120, 96). A vehicleOk offer starts a
 * 3-minute spin: drive 4 laps of a 40 m roundabout (radius 20). Circulating
 * traffic is scripted along the ring (GhostCarChase-style body teleports,
 * like Stunts' near-miss scan: centre gap of ~2 m, confirmed after 1 s clear).
 * A near-miss banks PAY.petty, a clean lap (no near-miss, no impact) pays
 * double. Traffic reshuffles every 25 s (mid-lap shuffle costs 10 s) and a
 * rival driver laps the same ring (being overtaken costs 10 s). 4 laps
 * pays PAY.big. Max 6 traffic cars + 1 rival, one ring marker, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = -120, CZ = 96;
const NEAR = 300;
const RADIUS = 20, LAP_SECS = 180, GOAL = 4, TRAFFIC_N = 6;
const SHUFFLE_EVERY = 25, PENALTY = 10;
const NEAR_GAP = 2.0, MIN_SPEED = 8, CONFIRM = 1.0;
const KINDS = ['sedan', 'suv', 'taxi', 'muscle', 'van', 'sedan-sports'];
const PAINTS = [0xc23b3b, 0x2a6fd8, 0xd8c83a, 0x3a9a5a, 0xd97a12, 0x8a8f96];

interface Circ { v: Vehicle; angle: number; speed: number; radius: number; pending: number; cooldown: number; }

export class RoundaboutRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private laps = 0;
  private misses = 0;
  private rivalLaps = 0;
  private prevAngle = 0;
  private hasAngle = false;
  private turnAccum = 0;
  private lapNear = 0;
  private lapImpact = false;
  private traffic: Circ[] = [];
  private rival: Circ | null = null;
  private shuffleT = SHUFFLE_EVERY;
  private hzAcc = 0;
  private ring!: InstHandle;
  private blip: Blip = { x: CX + RADIUS, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private best = 0;
  private geo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).roundaboutRoulette = this;
    this.group.name = 'roundabout-roulette';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-roundabout-roulette') ?? '{}').best) || 0; } catch { /* first run */ }
    // One merged centre island: a low disc the ring laps around.
    const disc = new THREE.CylinderGeometry(8, 8.6, 0.5, 28);
    disc.translate(CX, 0.25, CZ);
    this.geo = disc;
    const island = new THREE.Mesh(disc, mats.std({ color: 0x3f5a44, roughness: 0.95 }));
    island.castShadow = false; island.receiveShadow = true;
    island.matrixAutoUpdate = false; island.updateMatrix();
    this.group.add(island);
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: RADIUS, color: 0xffd23f, owner: this.group, visible: false }); // 40 m wide, across the road: only during a run
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'wiped out on the roundabout'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'roundabout', name: 'ROULETTE', glyph: 'R', bg: '#c0392b', rows: () => [
          { t: 'Roundabout Roulette', s: this.active ? `${this.laps}/${GOAL} laps - ${Math.ceil(this.timeLeft)}s left` : `4 laps, near-misses pay ${PAY.petty} dollars, ${PAY.big} dollars to finish`, c: '#ffd23f' },
          { t: 'Start a spin', s: 'Bring a car to the ring entry', act: () => this.start() },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  busy(): boolean { return this.active; }

  private spawn(kind: string, angle: number, radius: number, color: number): Vehicle | null {
    const k = kind in VEHICLE_SPECS ? kind : 'sedan';
    try {
      const x = CX + Math.cos(angle) * radius, z = CZ + Math.sin(angle) * radius;
      const v = this.game.spawnVehicle(k, new THREE.Vector3(x, 0.9, z), Math.atan2(-Math.sin(angle), Math.cos(angle)), color);
      v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      v.driver = 'ai';
      return v;
    } catch { return null; }
  }

  private start(): void {
    if (this.active || this.disposed || this.game.dead) return;
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.game.hud.toast('NEED A CAR', 'Spin the roundabout from inside a vehicle'); return; }
    this.clearCars();
    this.active = true; this.timeLeft = LAP_SECS; this.laps = 0; this.misses = 0;
    this.rivalLaps = 0; this.turnAccum = 0; this.lapNear = 0; this.lapImpact = false;
    this.hasAngle = false; this.shuffleT = SHUFFLE_EVERY; this.hzAcc = 0;
    for (let i = 0; i < TRAFFIC_N; i++) {
      const v = this.spawn(KINDS[i], (i / TRAFFIC_N) * Math.PI * 2 + 0.3, 18 + (i % 3), PAINTS[i]);
      if (v) this.traffic.push({ v, angle: (i / TRAFFIC_N) * Math.PI * 2 + 0.3, speed: 7 + Math.random() * 2.5, radius: 18 + (i % 3), pending: 0, cooldown: 0 });
    }
    const rv = this.spawn('sports', 0.9, 17.5, 0x111111);
    if (rv) this.rival = { v: rv, angle: 0.9, speed: 9.5, radius: 17.5, pending: 0, cooldown: 0 };
    if (!this.traffic.length && !this.rival) { this.active = false; this.game.hud.toast('NO CARS', 'The ring is empty - try again in a moment'); return; }
    this.ring.setColor(0xff4444); this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'roundabout-roulette', text: `Drive ${GOAL} laps of the roundabout` });
    this.game.hud.toast('ROULETTE!', `4 laps in 3 minutes - near-miss ${PAY.petty} dollars, clean lap double, ${PAY.big} dollars to finish`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private clearCars(): void {
    for (const c of this.traffic) if (!c.v.destroyed && this.game.player.vehicle !== c.v) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    this.traffic.length = 0;
    if (this.rival) { const v = this.rival.v; this.rival = null; if (!v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } } }
  }

  /** Kinematic ring drive: zero velocity, then teleport along the circle. */
  private moveCirc(c: Circ, dt: number): void {
    if (c.v.destroyed) return;
    c.angle += (c.speed / c.radius) * dt;
    const x = CX + Math.cos(c.angle) * c.radius, z = CZ + Math.sin(c.angle) * c.radius;
    try {
      c.v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      c.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      const half = Math.atan2(-Math.sin(c.angle), Math.cos(c.angle)) / 2;
      c.v.body.setRotation({ x: 0, y: Math.sin(half), z: 0, w: Math.cos(half) }, true);
      c.v.body.setTranslation({ x, y: 0.9, z }, true);
      c.v.speed = c.speed;
    } catch { /* physics busy */ }
  }

  private shuffle(): void {
    for (const c of this.traffic) {
      c.speed = 6.5 + Math.random() * 3.5;
      c.radius = 17.5 + Math.random() * 4.5;
      c.angle += (Math.random() - 0.5) * 0.9;
    }
    if (this.rival) this.rival.speed = 9 + Math.random() * 1.6;
    const mid = Math.abs(this.turnAccum) > 0.4 && Math.abs(this.turnAccum) < Math.PI * 2 - 0.4;
    if (mid) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast('TRAFFIC SHUFFLED', `Mid-lap shuffle - -${PENALTY}s`);
    } else {
      this.game.hud.toast('TRAFFIC SHUFFLED', 'Circulating cars changed speed and lane');
    }
  }

  private bankNear(c: Circ): void {
    c.pending = 0; this.misses++; this.lapNear++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'roundabout near-miss' });
    this.game.hud.toast('NEAR MISS', `+${PAY.petty} dollars - ${this.misses} banked`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1.5, CZ) });
  }

  private completeLap(): void {
    this.laps++;
    const clean = this.lapNear === 0 && !this.lapImpact;
    if (clean) {
      const pay = PAY.petty * 2;
      this.game.bus.emit('cash', { amount: pay, reason: 'roundabout clean lap' });
      this.game.hud.toast('CLEAN LAP', `+${pay} dollars - lap ${this.laps}/${GOAL}`);
    } else {
      this.game.hud.toast('LAP DONE', `Lap ${this.laps}/${GOAL} - ${this.lapNear} near-miss${this.lapNear === 1 ? '' : 'es'} on it`);
    }
    this.lapNear = 0; this.lapImpact = false;
    if (this.laps > this.best) { this.best = this.laps; try { localStorage.setItem('havocbay-roundabout-roulette', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    if (this.laps >= GOAL) this.end(true, 'four laps banked');
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    this.ring.setColor(0xffd23f); this.ring.setVisible(false);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'roundabout roulette complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'roundabout-roulette', text: why });
      this.game.hud.toast('ROULETTE WON', `+${PAY.big} dollars - ${GOAL} laps, ${this.misses} near misses, rival at ${this.rivalLaps}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'roundabout-roulette', text: why });
      this.game.hud.toast('ROULETTE OVER', why);
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateSpin(dt: number): void {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'out of time - the ring swallowed you'); return; }
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.end(false, 'left the vehicle'); return; }
    if (pv.impact > 20) this.lapImpact = true;
    const p = pv.position;
    const dx = p.x - CX, dz = p.z - CZ;
    const dist = Math.hypot(dx, dz);
    if (dist >= 8 && dist <= 32 && Math.abs(pv.speed) > 3) {
      const a = Math.atan2(dz, dx);
      if (this.hasAngle) {
        let d = a - this.prevAngle;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        this.turnAccum += d;
        if (Math.abs(this.turnAccum) >= Math.PI * 2) { this.turnAccum -= Math.sign(this.turnAccum) * Math.PI * 2; this.completeLap(); if (!this.active) return; }
      }
      this.prevAngle = a; this.hasAngle = true;
    } else this.hasAngle = false;
    for (const c of this.traffic) { this.moveCirc(c, dt); c.cooldown = Math.max(0, c.cooldown - dt); }
    if (this.rival) {
      const before = Math.floor(this.rival.angle / (Math.PI * 2));
      this.moveCirc(this.rival, dt);
      const now = Math.floor(this.rival.angle / (Math.PI * 2));
      if (now > before) {
        this.rivalLaps++;
        if (this.rivalLaps > this.laps) { this.timeLeft = Math.max(0, this.timeLeft - PENALTY); this.game.hud.toast('OVERTAKEN', `Rival takes lap ${this.rivalLaps} - -${PENALTY}s`); }
      }
    }
    // Near-miss: Stunts-style pending confirmation, centre gap ~2 m, speed-gated.
    if (Math.abs(pv.speed) >= MIN_SPEED) {
      const reach = pv.spec.hz;
      for (const c of this.traffic) {
        if (c.v.destroyed) continue;
        const d = p.distanceTo(c.v.position);
        if (c.pending > 0) {
          c.pending -= dt;
          if (pv.impact > 20) { c.pending = 0; continue; }
          if (d > reach + c.v.spec.hz + 3.5) this.bankNear(c);
          else if (c.pending <= 0) c.pending = 0;
        } else if (c.cooldown <= 0 && d < reach + c.v.spec.hz + NEAR_GAP && d > reach + c.v.spec.hz - 1.0) {
          c.pending = CONFIRM; c.cooldown = 2.5;
        }
      }
    } else {
      for (const c of this.traffic) if (c.pending > 0) { c.pending -= dt; if (c.pending <= 0) c.pending = 0; }
    }
    // 1 Hz: shuffle countdown + rival pressure check runs here, not per frame.
    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      this.shuffleT -= 1;
      if (this.shuffleT <= 0) { this.shuffleT = SHUFFLE_EVERY; this.shuffle(); if (!this.active) return; }
    }
    this.blip.x = CX + Math.cos(this.prevAngle) * RADIUS; this.blip.z = CZ + Math.sin(this.prevAngle) * RADIUS;
    this.blip.color = this.rivalLaps > this.laps ? '#ff5555' : '#ffd23f';
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`ROULETTE LAP ${Math.min(this.laps + 1, GOAL)}/${GOAL} - ${this.misses} near misses - rival ${this.rivalLaps} - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    // Island + ring only while a spin is live or the player is within 60 m.
    const pp = this.game.player.position;
    this.group.visible = this.active || Math.hypot(pp.x - CX, pp.z - CZ) < 60;
    if (!near && !this.active && Math.hypot(pp.x - CX, pp.z - CZ) >= 60) { this.setHud(''); return; }
    if (this.active) { this.updateSpin(dt); return; }
    const p = this.game.player.position;
    const entryX = CX + RADIUS, entryZ = CZ;
    const close = (p.x - entryX) ** 2 + (p.z - entryZ) ** 2 < 81;
    if (this.game.player.vehicle && !this.game.dead && close) {
      (this.game as any).interact?.offer({
        id: 'roundabout-roulette-start', x: entryX, y: 1, z: entryZ, r: 9, priority: 5, vehicleOk: true,
        label: `Roundabout Roulette - ${GOAL} laps in 3 min, ${PAY.petty} dollars a near-miss, ${PAY.big} dollars to finish`,
        act: () => this.start(),
      });
      this.setHud(`ROULETTE - 40 m ring at ${CX}, ${CZ} - ${GOAL} laps, near-miss ${PAY.petty} dollars, clean lap double${this.best ? ` (best ${this.best} laps)` : ''}`);
    } else {
      this.setHud(this.game.player.vehicle ? `ROULETTE - drive to the ring entry at ${entryX}, ${CZ} to start` : 'ROULETTE - get a car and drive to the ring entry to spin it');
    }
    // One blip at the entry whenever idle and near, so the ring is findable.
    this.blip.x = entryX; this.blip.z = entryZ; this.blip.color = '#ffd23f';
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, laps: this.laps, misses: this.misses, rivalLaps: this.rivalLaps, timeLeft: Math.ceil(this.timeLeft), traffic: this.traffic.length, best: this.best };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    this.game.gfx.scene.remove(this.group);
    this.geo?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).roundaboutRoulette;
  }
}
