import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { alleyList } from '../world/Alleys';
import { PAY } from './Bank';

/** Search-zone radii by wanted level 0..5 (mirrors SearchZone / PursuitTiers). */
const RADIUS = [0, 80, 120, 170, 230, 300];
const HOLD_S = 2;
const SPOT_RADIUS = 6;
const EDGE_BAND = 16;
const WORK_CD_S = 8;

interface Spot {
  x: number;
  z: number;
  kind: 'venue' | 'alley' | 'garage' | 'ring';
  name: string;
}

interface ZoneInfo {
  active: boolean;
  radius: number;
  ax: number;
  az: number;
  dist: number;
  remaining: number;
  seen: boolean;
}

/**
 * S692 - Search Zone Runner. When stars are up and a search zone is live, a
 * blip marks a lie-low spot outside the circle (venue, alley or garage).
 * Holding the lie-low offer for 2 s halves the search zone's unseen timer
 * (and feeds Wanted.unseen), and every star shed after a successful hide
 * pays PAY.job. No anchor: the hunt can start anywhere in the city.
 */
export class SearchZoneRunner implements System {
  private group = new THREE.Group();
  private ring: InstHandle;
  private beam: InstHandle;
  private blip: Blip = { x: 0, z: 0, color: '#3df0c8', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private pollAcc = 0;
  private disposed = false;
  private active = false;
  private visible = false;
  private spot: Spot | null = null;
  private zone: ZoneInfo | null = null;
  private prevLevel = 0;
  private worked = false;
  private paid = 0;
  private workCdUntil = -1;
  private spotDirty = true;
  private level = 0;

  constructor(private game: Game) {
    (game as any).searchZoneRunner = this;
    this.group.name = 'search-zone-runner';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 3, color: 0x3df0c8, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 0.7, sy: 14, sz: 0.7, color: 0x3df0c8, owner: this.group });
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    try {
      const el = document.createElement('div');
      el.id = 'search-zone-runner-line';
      el.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#8ef2e0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:1px';
      this.game.hud.region('bc').appendChild(el);
      this.hud = el;
    } catch {
      this.hud = null;
    }
  }

  private wanted(): { level: number; unseen: number; units: { car: { position: THREE.Vector3 }; sees: boolean }[] } | undefined {
    return (this.game as any).wanted;
  }

  private anySees(): boolean {
    const w = this.wanted();
    if (!w) return false;
    for (const u of w.units) if (u && u.sees) return true;
    return false;
  }

  private zoneInfo(): ZoneInfo {
    const sz = (this.game as any).searchZone as { debug?: () => { active: boolean; radius: number; anchor: { x: number; z: number }; dist: number; remaining: number; seen: boolean } } | undefined;
    const pp = this.game.player.position;
    if (sz && typeof sz.debug === 'function') {
      try {
        const d = sz.debug();
        return { active: d.active, radius: d.radius || RADIUS[this.level] || 80, ax: d.anchor.x, az: d.anchor.z, dist: d.dist, remaining: d.remaining, seen: d.seen };
      } catch { /* fall through to the radius-table estimate */ }
    }
    const lk = (this.wanted() as any)?.lastKnown as THREE.Vector3 | undefined;
    const ax = lk ? lk.x : pp.x;
    const az = lk ? lk.z : pp.z;
    return {
      active: this.level > 0 && ((this.wanted()?.unseen ?? 0) > 2),
      radius: RADIUS[Math.max(0, Math.min(5, this.level))] || 80,
      ax, az,
      dist: Math.hypot(pp.x - ax, pp.z - az),
      remaining: 0,
      seen: this.anySees(),
    };
  }

  private pickSpot(z: ZoneInfo): Spot {
    const pp = this.game.player.position;
    const minFromAnchor = z.radius + 12;
    let best: Spot | null = null;
    let bestScore = Infinity;
    const consider = (x: number, pz: number, kind: Spot['kind'], name: string, bonus: number) => {
      const dAnchor = Math.hypot(x - z.ax, pz - z.az);
      if (dAnchor < minFromAnchor) return;
      const dPlayer = Math.hypot(x - pp.x, pz - pp.z);
      if (dPlayer < 18 || dPlayer > 340) return;
      const score = dPlayer - bonus;
      if (score < bestScore) { bestScore = score; best = { x, z: pz, kind, name }; }
    };
    const venues = (this.game as any).venues as { venues?: { cx: number; cz: number; name: string }[] } | undefined;
    if (venues?.venues) for (const v of venues.venues) consider(v.cx, v.cz, 'venue', v.name, 35);
    try {
      for (const a of alleyList()) consider((a.x0 + a.x1) / 2, (a.z0 + a.z1) / 2, 'alley', 'Alley hideout', 15);
    } catch { /* alleys not built yet */ }
    consider(-246, 164, 'garage', 'Bayside Customs garage', 0);
    consider(328, -246, 'garage', 'Bayside Customs garage', 0);
    if (best) return best;
    // Fallback: a point on the ring just outside the circle, away from the anchor.
    const ang = Math.atan2(pp.z - z.az, pp.x - z.ax) || 0;
    const r = z.radius + 28;
    return { x: z.ax + Math.cos(ang) * r, z: z.az + Math.sin(ang) * r, kind: 'ring', name: 'Open ground outside the circle' };
  }

  private halveTimer(): void {
    const sz = (this.game as any).searchZone as { debug?: () => { remaining: number; dist: number; radius: number }; elapsed?: number } | undefined;
    let remaining = 0;
    if (sz && typeof sz.debug === 'function') {
      try { remaining = sz.debug().remaining; } catch { remaining = 0; }
    }
    if (sz && typeof sz.elapsed === 'number' && remaining > 0) {
      sz.elapsed += remaining / 2; // TS-private only: halves the unseen timer
    }
    const w = this.wanted();
    if (w) w.unseen += Math.max(2, remaining / 2);
    this.worked = true;
    this.workCdUntil = this.game.time + WORK_CD_S;
    this.spotDirty = true; // fresh spot for the next leg of the run
    const left = Math.max(0, Math.ceil(remaining / 2));
    this.game.hud.toast('LYING LOW', `Search timer halved - about ${left}s left`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position.clone() });
  }

  private workSpot(): void {
    if (this.disposed || !this.spot || this.game.dead) return;
    const w = this.wanted();
    if (!w || w.level <= 0 || this.game.time < this.workCdUntil) return;
    const z = this.zoneInfo();
    if (z.seen || z.dist <= z.radius) return; // seen, or still inside the circle: the timer resets anyway
    this.halveTimer();
  }

  private poll(): void {
    const w = this.wanted();
    const level = w?.level ?? 0;
    this.level = level;
    if (level !== this.prevLevel) {
      if (level < this.prevLevel && this.worked) {
        const dropped = this.prevLevel - level;
        const amt = dropped * PAY.job;
        this.paid += amt;
        this.game.bus.emit('cash', { amount: amt, reason: 'search zone runner' });
        this.game.hud.toast(level === 0 ? 'HEAT CLEAR' : 'STAR LOST', `+${amt} dollars - ${dropped} star${dropped > 1 ? 's' : ''} shed`);
      }
      if (level === 0) { this.worked = false; this.spot = null; this.spotDirty = true; }
      this.prevLevel = level;
    }
    if (level <= 0 || this.game.dead) {
      this.active = false;
      this.visible = false;
      this.setHud('');
      this.ring.setVisible(false);
      this.beam.setVisible(false);
      return;
    }
    const z = this.zoneInfo();
    this.zone = z;
    this.active = true;
    if (this.spotDirty || !this.spot || Math.hypot(this.spot.x - z.ax, this.spot.z - z.az) <= z.radius + 4) {
      this.spot = this.pickSpot(z);
      this.spotDirty = false;
    }
    this.visible = !!this.spot;
    const pp = this.game.player.position;
    const dSpot = this.spot ? Math.hypot(pp.x - this.spot.x, pp.z - this.spot.z) : 0;
    if (this.game.time < this.workCdUntil) this.setHud(`LYING LOW · next hide in ${Math.ceil(this.workCdUntil - this.game.time)}s - keep moving`);
    else if (dSpot <= SPOT_RADIUS) this.setHud(`LYING LOW · hold the offer at ${this.spot!.name} - halve the search timer`);
    else if (z.remaining > 0) this.setHud(`RUN THE CIRCLE · lie low at ${this.spot!.name} (${Math.round(dSpot)}m) - unseen ${z.remaining}s`);
    else this.setHud(`RUN THE CIRCLE · lie low at ${this.spot!.name} (${Math.round(dSpot)}m) - break line of sight`);
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.pollAcc += dt;
    if (this.pollAcc >= 1) {
      this.pollAcc = 0;
      this.poll();
    }
    if (!this.active || !this.spot || this.game.dead) {
      if (this.visible) { this.ring.setVisible(false); this.beam.setVisible(false); this.visible = false; }
      return;
    }
    const s = this.spot;
    this.blip.x = s.x;
    this.blip.z = s.z;
    this.game.frameBlips.push(this.blip);
    const pulse = 2.6 + Math.sin(this.game.time * 4) * 0.5;
    this.ring.set(s.x, 0.06, s.z, pulse);
    this.beam.setTRS(s.x, 0, s.z, 0.7, 14, 0.7);
    this.ring.setVisible(true);
    this.beam.setVisible(true);
    const pp = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const dSpot2 = (pp.x - s.x) ** 2 + (pp.z - s.z) ** 2;
    if (dSpot2 <= SPOT_RADIUS * SPOT_RADIUS && this.game.time >= this.workCdUntil && !this.game.player.vehicle) {
      interact.offer({
        id: 'search-zone-runner-lielow',
        x: s.x, y: 1, z: s.z, r: SPOT_RADIUS, priority: 4, hold: HOLD_S,
        label: `Lie low at ${s.name} - halve the search timer`,
        act: () => this.workSpot(),
      });
    }
    // Zone-edge scout: at the circle's edge, re-pick a better blip for the next leg.
    const z = this.zone;
    if (z && z.dist > z.radius - EDGE_BAND && z.dist < z.radius + EDGE_BAND) {
      interact.offer({
        id: 'search-zone-runner-edge',
        x: pp.x, y: 1, z: pp.z, r: 5, priority: 2,
        label: 'Scout a new lie-low spot',
        act: () => { this.spotDirty = true; this.poll(); },
      });
    }
  }

  busy(): boolean { return this.active && this.spot !== null && this.level > 0; }

  debug(): { active: boolean; visible: boolean; level: number; spot: { x: number; z: number; kind: string; name: string } | null; remaining: number; worked: boolean; paid: number } {
    return {
      active: this.active,
      visible: this.visible,
      level: this.level,
      spot: this.spot ? { x: Math.round(this.spot.x), z: Math.round(this.spot.z), kind: this.spot.kind, name: this.spot.name } : null,
      remaining: this.zone?.remaining ?? 0,
      worked: this.worked,
      paid: this.paid,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.ring.remove();
    this.beam.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).searchZoneRunner;
  }
}
