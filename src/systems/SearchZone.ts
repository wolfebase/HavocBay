import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';

/** Search-zone radius (m) and unseen-outside time (s) that costs one star, indexed by wanted level 0..5. */
const RADIUS = [0, 80, 120, 170, 230, 300];
const ESCAPE = [0, 8, 12, 18, 25, 35];
/** The zone only draws once no wanted unit is this close (m). */
const NEAR_M = 60;
/** Drop the star half a second before PursuitTiers' full clear can fire on the same escape. */
const HEAD_START = 0.5;
const TICK = 0.5;

interface WantedUnitLike {
  car: { position: THREE.Vector3; destroyed?: boolean };
  sees: boolean;
}
interface WantedLike {
  level: number;
  unseen: number;
  evading: boolean;
  units: WantedUnitLike[];
  addHeat(h: number): void;
}

/**
 * S632 - the circle they hunt in. When stars are up and no wanted unit is
 * close, the minimap shows a translucent search circle around the last
 * place a unit saw the player. Leave it and stay unseen for the level's
 * time and one star is shed (PursuitTiers, when it fires first, still
 * clears the whole heat - this zone is the gentler, one-star path and it
 * fires a breath earlier so the player watches a star, not a wipe).
 * `Wanted.lastKnown` is private, so the anchor is tracked here from
 * `units[].sees` and the runtime `lastKnown` field when it is present.
 */
export class SearchZone implements System {
  private anchor = new THREE.Vector3();
  private anchorSeen = new THREE.Vector3();
  private hasAnchor = false;
  private trackedLevel = 0;
  private tickAcc = 0;
  private elapsed = 0;
  private escapeLevel = 0;
  private active = false;
  private visible = false;
  private anySees = false;
  private nearUnit = false;
  private lastDropAt = -10;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: 0, z: 0, color: 'rgba(255,90,60,0.22)', size: 80 };

  constructor(private game: Game) {
    (game as any).searchZone = this;
    try {
      const el = document.createElement('div');
      el.id = 'search-zone-line';
      el.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#ffb0a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;letter-spacing:1px';
      game.hud.region('bc').appendChild(el);
      this.hud = el;
    } catch {
      this.hud = null;
    }
    game.bus.on('wantedChanged', (e) => {
      if (this.disposed) return;
      const nl = Math.max(0, Math.min(5, e.level | 0));
      if (nl > this.trackedLevel && nl > 0) {
        // Level rose: the player is where they were caught - anchor there.
        this.anchor.copy(game.player.position);
        this.hasAnchor = true;
      }
      if (nl !== this.trackedLevel) {
        this.trackedLevel = nl;
        this.elapsed = 0;
        this.escapeLevel = 0;
      }
    });
  }

  private wanted(): WantedLike | undefined {
    return (this.game as any).wanted as WantedLike | undefined;
  }

  private radiusFor(level: number): number {
    return RADIUS[Math.max(0, Math.min(5, level))] || 80;
  }

  private needFor(level: number): number {
    return ESCAPE[Math.max(0, Math.min(5, level))] || 8;
  }

  /** Pick up Wanted's private lastKnown when it is available at runtime. */
  private syncWantedAnchor(): void {
    const lk = (this.wanted() as any)?.lastKnown;
    if (lk && typeof lk.x === 'number' && typeof lk.z === 'number'
      && (lk.x !== this.anchorSeen.x || lk.z !== this.anchorSeen.z)) {
      this.anchor.set(lk.x, 0, lk.z);
      this.anchorSeen.copy(this.anchor);
      this.hasAnchor = true;
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud) return;
    this.lastHud = s;
    if (!this.hud) return;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private dropStar(level: number): void {
    const before = this.wanted()?.level ?? level;
    if (before <= 0 || this.game.time - this.lastDropAt < 1) return;
    this.lastDropAt = this.game.time;
    this.elapsed = 0;
    this.escapeLevel = 0;
    this.wanted()?.addHeat(-100);
    const after = this.wanted()?.level ?? before;
    if (after < before) {
      this.game.hud.toast('STAR LOST', `${'★'.repeat(Math.max(0, after)) || 'no stars'} left - stay unseen`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    const w = this.wanted();
    const level = w?.level ?? 0;
    if (!w || level <= 0 || this.game.dead) {
      this.active = false;
      this.visible = false;
      this.elapsed = 0;
      this.escapeLevel = 0;
      this.setHud('');
      return;
    }
    const pp = this.game.player.position;
    let anySees = false;
    let near = false;
    for (const u of w.units) {
      if (!u || u.car.destroyed) continue;
      if (u.sees) anySees = true;
      const dx = u.car.position.x - pp.x;
      const dz = u.car.position.z - pp.z;
      if (dx * dx + dz * dz < NEAR_M * NEAR_M) near = true;
    }
    this.anySees = anySees;
    this.nearUnit = near;
    if (anySees) {
      this.anchor.copy(pp);
      this.anchorSeen.copy(pp);
      this.hasAnchor = true;
      this.elapsed = 0;
      this.escapeLevel = 0;
    } else {
      this.syncWantedAnchor();
    }
    if (near || !this.hasAnchor) {
      this.active = false;
      this.visible = false;
      this.elapsed = 0;
      this.escapeLevel = 0;
      this.setHud('');
      return;
    }
    this.active = true;
    this.visible = true;
    const radius = this.radiusFor(level);
    // One frame blip: translucent disc on the minimap, pulsing between 0.18 and 0.28.
    this.blip.x = this.anchor.x;
    this.blip.z = this.anchor.z;
    this.blip.size = radius;
    this.blip.color = `rgba(255,90,60,${(0.23 + Math.sin(this.game.time * 3) * 0.05).toFixed(3)})`;
    this.game.frameBlips.push(this.blip);

    this.tickAcc += dt;
    if (this.tickAcc < TICK) return;
    const step = this.tickAcc;
    this.tickAcc = 0;
    const dist = Math.hypot(pp.x - this.anchor.x, pp.z - this.anchor.z);
    if (anySees || dist <= radius) {
      this.elapsed = 0;
      this.escapeLevel = 0;
      this.setHud(`SEARCH ZONE · ${dist > radius ? 'outside' : Math.round(dist)}m from last sighting - break line of sight`);
      return;
    }
    if (this.escapeLevel !== level) {
      this.escapeLevel = level;
      this.elapsed = 0;
    }
    this.elapsed += step;
    const need = this.needFor(level);
    const remaining = Math.max(1, Math.ceil(need - this.elapsed));
    if (this.elapsed >= need - HEAD_START) {
      this.dropStar(level);
      this.setHud('');
      return;
    }
    this.setHud(`UNSEEN ${remaining}s - outside the search zone, one star drops`);
  }

  debug(): { active: boolean; visible: boolean; level: number; radius: number; anchor: { x: number; z: number }; dist: number; remaining: number; seen: boolean; nearUnit: boolean } {
    const level = this.wanted()?.level ?? 0;
    const pp = this.game.player.position;
    const need = this.needFor(this.escapeLevel || level);
    return {
      active: this.active,
      visible: this.visible,
      level,
      radius: level > 0 ? this.radiusFor(level) : 0,
      anchor: { x: this.anchor.x, z: this.anchor.z },
      dist: Math.round(Math.hypot(pp.x - this.anchor.x, pp.z - this.anchor.z)),
      remaining: this.escapeLevel ? Math.max(0, Math.ceil(need - this.elapsed)) : need,
      seen: this.anySees,
      nearUnit: this.nearUnit,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).searchZone;
  }
}
