import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const RUN_S = 240;
const POINTS = 5;
const SLIP_R = 7;
const HOLD_S = 1;
const PATROL_CHANCE = 0.35;
const PATROL_S = 10;
const LIMIT = 440;
const RADIUS_TABLE = [0, 80, 120, 170, 230, 300];
const OFFER_S = 12;
const COOLDOWN_S = 180;

interface Pt { x: number; z: number; name: string; }
interface ZoneDebug { active: boolean; radius: number; anchor: { x: number; z: number }; dist: number; remaining: number; seen: boolean }
interface RunnerDebug { active: boolean; visible: boolean; spot: { x: number; z: number; kind: string; name: string } | null }

/**
 * S769 - Search Zone Runner Pro. At 2+ stars, run a 4-minute breakaway:
 * slip 5 blipped points in order (hold 1s each, -50 heat each), juke the
 * occasional patrol cut-off (hold 1s, or +50 heat), and finishing drops
 * the last star and pays PAY.job. Built on SearchZone's circle and
 * SearchZoneRunner's lie-low spot (both read with ?., may be absent).
 */
export class SearchZoneRunnerPro implements System {
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private patrolRing: InstHandle;
  private blip: Blip = { x: 0, z: 0, color: '#ffb340', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pollAcc = 0;
  private disposed = false;
  private eligible = false;
  private active = false;
  private visible = false;
  private points: Pt[] = [];
  private idx = 0;
  private left = 0;
  private patrol: { car: any; until: number } | null = null;
  private startLevel = 0;
  private slipped = 0;
  private prevLevel: number | null = null;
  private offerUntil = 0;
  private nextOfferAt = 0;

  constructor(private game: Game) {
    (game as any).searchZoneRunnerPro = this;
    this.group.name = 'search-zone-runner-pro';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 4, color: 0xffb340, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 0.7, sy: 14, sz: 0.7, color: 0xffb340, owner: this.group });
    this.patrolRing = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 5, color: 0xff3344, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.patrolRing.setVisible(false);
    try {
      const el = document.createElement('div');
      el.id = 'search-zone-runner-pro-line';
      el.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:1px';
      game.hud.region('bc').appendChild(el);
      this.hud = el;
    } catch { this.hud = null; }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, true); });
  }

  private zone(): ZoneDebug | undefined {
    try { return this.game.feature<{ debug(): ZoneDebug }>('SearchZone')?.debug?.(); } catch { return undefined; }
  }
  private runnerSpot(): Pt | undefined {
    try {
      const d = this.game.feature<{ debug(): RunnerDebug }>('SearchZoneRunner')?.debug?.();
      return d?.spot ? { x: d.spot.x, z: d.spot.z, name: d.spot.name } : undefined;
    } catch { return undefined; }
  }

  private makePoints(): Pt[] {
    const pp = this.game.player.position;
    const z = this.zone();
    const out: Pt[] = [];
    const spot = this.runnerSpot();
    if (spot) {
      out.push(spot);
      let ang = Math.atan2(pp.z - spot.z, pp.x - spot.x) || 0;
      for (let i = 1; i < POINTS; i++) {
        ang += 0.55 + Math.random() * 0.2;
        const d = 58 + Math.random() * 14;
        out.push({ x: Math.max(-LIMIT, Math.min(LIMIT, out[i - 1].x + Math.cos(ang) * d)), z: Math.max(-LIMIT, Math.min(LIMIT, out[i - 1].z + Math.sin(ang) * d)), name: `Breakaway ${i + 1}` });
      }
      return out;
    }
    const ax = z?.active ? z.anchor.x : pp.x;
    const az = z?.active ? z.anchor.z : pp.z;
    const radius = z?.active ? z.radius || RADIUS_TABLE[Math.max(0, Math.min(5, this.game.wanted.level))] : 0;
    let ang = Math.hypot(pp.x - ax, pp.z - az) > 1 ? Math.atan2(pp.z - az, pp.x - ax) : Math.random() * Math.PI * 2;
    for (let i = 0; i < POINTS; i++) {
      const d = radius ? radius + 35 + i * 58 : 55 + i * 38;
      out.push({ x: Math.max(-LIMIT, Math.min(LIMIT, ax + Math.cos(ang) * d)), z: Math.max(-LIMIT, Math.min(LIMIT, az + Math.sin(ang) * d)), name: `Breakaway ${i + 1}` });
      ang += 0.5 + Math.random() * 0.25;
    }
    return out;
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.wanted.level < 2) return;
    this.points = this.makePoints();
    if (this.points.length < POINTS) return;
    this.idx = 0; this.slipped = 0; this.left = RUN_S;
    this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S;
    this.startLevel = this.game.wanted.level;
    this.active = true; this.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'search-zone-runner-pro', text: 'Outrun the circle - 5 breakaway points' });
    this.game.hud.toast('OUTRUN THE CIRCLE', `5 breakaway points - ${RUN_S / 60} minutes`);
    this.setHud(`OUTRUN THE CIRCLE · point 1/${POINTS} - slip each to shed heat`);
  }

  private slip(): void {
    if (!this.active || this.disposed || this.game.dead || this.patrol) return;
    const pt = this.points[this.idx];
    if (!pt) return;
    this.game.wanted.addHeat(-50);
    this.slipped++;
    const after = this.game.wanted.level;
    this.game.hud.toast(`SLIPPED ${this.slipped}/${POINTS}`, after > 0 ? `${'★'.repeat(after)} left - half a star shed` : 'Heat is gone');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position.clone() });
    this.idx++;
    if (this.idx >= POINTS) { this.finish(); return; }
    if (Math.random() < PATROL_CHANCE) this.spawnPatrol();
    const nxt = this.points[this.idx];
    this.setHud(this.patrol ? `PATROL CUT-OFF · juke it before the next point - ${nxt?.name ?? ''} ahead` : `OUTRUN THE CIRCLE · point ${this.idx + 1}/${POINTS} - ${nxt?.name ?? ''}`);
  }

  private spawnPatrol(): void {
    const pp = this.game.player.position;
    const nxt = this.points[this.idx];
    if (!nxt || this.patrol) return;
    const ang = Math.atan2(nxt.z - pp.z, nxt.x - pp.x);
    const pos = new THREE.Vector3(pp.x + Math.cos(ang) * 26, 0.9, pp.z + Math.sin(ang) * 26);
    try {
      const car = this.game.spawnVehicle('police', pos, Math.atan2(Math.cos(ang), Math.sin(ang)));
      if (!car) return;
      car.input.handbrake = true; car.input.throttle = 0; car.input.steer = 0;
      car.siren = true; car.driver = 'ai';
      this.patrol = { car, until: this.game.time + PATROL_S };
      this.game.hud.toast('PATROL CUT-OFF', 'Juke it - hold the offer, or take a half star');
    } catch { this.patrol = null; }
  }

  private juke(): void {
    if (!this.patrol || this.disposed) return;
    this.clearPatrol();
    this.game.hud.toast('JUKE!', 'Patrol cut-off shaken off');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position.clone() });
    const nxt = this.points[this.idx];
    if (this.active && nxt) this.setHud(`OUTRUN THE CIRCLE · point ${this.idx + 1}/${POINTS} - ${nxt.name}`);
  }

  private clearPatrol(): void {
    if (!this.patrol) return;
    const c = this.patrol.car;
    this.patrol = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    this.patrolRing.setVisible(false);
  }

  private patrolExpired(): void {
    this.clearPatrol();
    this.game.wanted.addHeat(50);
    this.game.hud.toast('PATROL CAUGHT UP', '+half a star of heat');
    const nxt = this.points[this.idx];
    if (this.active && nxt) this.setHud(`OUTRUN THE CIRCLE · point ${this.idx + 1}/${POINTS} - ${nxt.name} (${Math.max(0, Math.ceil(this.left))}s left)`);
  }

  private finish(): void {
    const before = this.game.wanted.level;
    if (before > 0) this.game.wanted.addHeat(-100); // clears the last star
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'outrun the circle' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'search-zone-runner-pro' });
    this.game.hud.toast('CIRCLE OUTRUN', `+${PAY.job} dollars - heat cleared`);
    this.end(false, true);
  }

  private end(_ok: boolean, quiet: boolean): void {
    if (!this.active && !this.patrol) return;
    this.clearPatrol();
    if (!quiet && this.active) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'search-zone-runner-pro' });
      this.game.hud.toast('RUN FAILED', 'Out of time - the circle holds');
    }
    this.active = false; this.visible = false; this.points = []; this.idx = 0;
    this.setHud('');
    this.ring.setVisible(false); this.beam.setVisible(false);
  }

  private poll(): void {
    this.eligible = !this.game.dead && this.game.wanted.level >= 2;
    if (!this.eligible && !this.active) this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed || this.game.dead && !this.active) { if (this.game.dead && this.active) this.end(false, true); return; }
    this.pollAcc += dt;
    if (this.pollAcc >= 1) { this.pollAcc = 0; this.poll(); }

    const interact = (this.game as any).interact;
    if (!this.active) {
      const lv = this.game.wanted.level;
      if ((this.prevLevel === null || lv > this.prevLevel) && lv >= 2 && this.game.time >= this.nextOfferAt) this.offerUntil = this.game.time + OFFER_S;
      this.prevLevel = lv;
      if (this.offerUntil > 0 && this.game.time > this.offerUntil) { this.offerUntil = 0; this.nextOfferAt = this.game.time + COOLDOWN_S; }
      if (this.eligible && this.offerUntil > 0 && interact?.offer) {
        const pp = this.game.player.position;
        interact.offer({ id: 'szrp-start', x: pp.x, y: 1, z: pp.z, r: 6, priority: 1, vehicleOk: true, label: `Outrun the circle - 5 breakaway points, ${PAY.job} dollars`, act: () => this.start() });
      }
      if (!this.visible) return;
      this.ring.setVisible(false); this.beam.setVisible(false); this.visible = false;
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.end(false, false); return; }

    const pt = this.points[this.idx];
    if (!pt) { this.end(false, true); return; }
    const pp = this.game.player.position;
    const d2 = (pp.x - pt.x) ** 2 + (pp.z - pt.z) ** 2;

    this.blip.x = pt.x; this.blip.z = pt.z;
    this.game.frameBlips.push(this.blip);
    const pulse = 4 + Math.sin(this.game.time * 4) * 0.6;
    this.ring.set(pt.x, 0.06, pt.z, pulse);
    this.beam.setTRS(pt.x, 0, pt.z, 0.7, 14, 0.7);
    this.ring.setVisible(true); this.beam.setVisible(true); this.visible = true;

    if (this.patrol) {
      const c = this.patrol.car;
      if (!c || c.destroyed) { this.patrol = null; this.patrolRing.setVisible(false); }
      else {
        this.patrolRing.set(c.position.x, 0.06, c.position.z, 5 + Math.sin(this.game.time * 6) * 0.5);
        this.patrolRing.setVisible(true);
        if (this.game.time >= this.patrol.until) this.patrolExpired();
        else if (interact?.offer) interact.offer({ id: 'szrp-juke', x: pp.x, y: 1, z: pp.z, r: 6, priority: 5, hold: HOLD_S, vehicleOk: true, label: `Juke the patrol cut-off (${Math.ceil(this.patrol.until - this.game.time)}s)`, act: () => this.juke() });
      }
    } else if (interact?.offer && d2 <= SLIP_R * SLIP_R) {
      interact.offer({ id: 'szrp-slip', x: pt.x, y: 1, z: pt.z, r: SLIP_R, priority: 4, hold: HOLD_S, vehicleOk: true, label: `Slip point ${this.idx + 1}/${POINTS} - ${pt.name}, hold to break free`, act: () => this.slip() });
    }
    if (this.game.time % 1 < dt) {
      const dist = Math.round(Math.hypot(pp.x - pt.x, pp.z - pt.z));
      this.setHud(this.patrol ? `PATROL CUT-OFF · juke it (${Math.ceil(this.patrol.until - this.game.time)}s) - ${Math.max(0, Math.ceil(this.left))}s left` : `OUTRUN THE CIRCLE · point ${this.idx + 1}/${POINTS} - ${pt.name} (${dist}m) - ${Math.max(0, Math.ceil(this.left))}s left`);
    }
  }

  busy(): boolean { return this.active; }

  debug(): { active: boolean; visible: boolean; eligible: boolean; index: number; slipped: number; left: number; patrol: boolean; level: number; point: { x: number; z: number; name: string } | null } {
    const pt = this.points[this.idx];
    return { active: this.active, visible: this.visible, eligible: this.eligible, index: this.idx, slipped: this.slipped, left: Math.max(0, Math.ceil(this.left)), patrol: !!this.patrol, level: this.game.wanted.level, point: pt ? { x: Math.round(pt.x), z: Math.round(pt.z), name: pt.name } : null };
  }

  dispose(): void {
    this.disposed = true;
    this.clearPatrol();
    this.ring.remove(); this.beam.remove(); this.patrolRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).searchZoneRunnerPro;
  }
}
