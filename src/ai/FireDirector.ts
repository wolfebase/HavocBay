import type * as THREE from 'three';
import type { Game } from '../core/Game';
import { IS_TOUCH } from '../core/Tier';

const Q = typeof location !== 'undefined' ? location.search : '';
/** `?combat=old` = the fights as they were before 2026-12-23, `?police=old` = the police as they were */
export const COMBAT_V2 = !/[?&]combat=old\b/.test(Q);
export const POLICE_V2 = !/[?&]police=old\b/.test(Q);

/** one shooter's place in the queue; every enemy that can shoot at the player owns one (newTurn()) */
export interface Turn {
  /** 0 = waiting, 1 = taking aim (the warning), 2 = firing a burst */
  st: 0 | 1 | 2;
  t: number; left: number; n: number; asked: number; wait: number; aimFrom: number;
  /** weapon tip while aiming, for the glint */
  x: number; y: number; z: number; police: boolean;
}
export const newTurn = (police = false): Turn => ({ st: 0, t: 0, left: 0, n: 0, asked: -9, wait: 0, aimFrom: 0, x: 0, y: 0, z: 0, police });

export interface Burst { aim: number; shots: number; gap: number; pause: number }
export const BURSTS: Record<string, Burst> = {
  pistol: { aim: 0.55, shots: 3, gap: 0.3, pause: 1.3 },
  smg: { aim: 0.6, shots: 6, gap: 0.11, pause: 1.6 },
  tactical: { aim: 0.45, shots: 4, gap: 0.13, pause: 1.2 },
  car: { aim: 0.5, shots: 2, gap: 0.35, pause: 1.6 },
};

/**
 * Who may shoot at the player, when, and how well. Everybody used to fire on their own timer, so four enemies meant four random damage
 * dice and nothing to react to. Now a few of them hold a turn at a time: take aim (a glint you can see), fire a short burst that gets
 * more accurate shot by shot, then pass the turn on while they move or hide. Shared by gangs, mission gunmen and police.
 */
export class FireDirector {
  readonly turns: Turn[] = [];
  /** seconds the player has stayed within a few metres of one spot: time to flush them out */
  camped = 0;
  granted = 0; shots = 0; hits = 0;
  private ax = 0; private az = 0; private last = 0; private lastGrant = -9;
  private coverT = -9; private openT = 0;
  /** last time a gunman or gang member (not police) had the player in sight */
  private crewT = -9;

  constructor(private game: Game) { (game as any).fireDirector = this; }

  /** how many may aim or shoot at once */
  slots(): number {
    const g = this.game, lv = g.wanted?.level ?? 0;
    return (IS_TOUCH ? 2 : lv >= 5 ? 4 : lv >= 3 ? 3 : 2) + (g.player.vehicle ? 1 : 0);
  }

  /** once per frame (CombatFeel) */
  tick(dt: number) {
    const g = this.game, p = g.player, now = g.time;
    if (now < this.last) { this.turns.length = 0; this.lastGrant = this.crewT = -9; }
    this.last = now;
    for (let i = this.turns.length - 1; i >= 0; i--) if (now - this.turns[i].asked > 0.6) { this.turns[i].st = 0; this.turns.splice(i, 1); }
    const dx = p.position.x - this.ax, dz = p.position.z - this.az;
    if (dx * dx + dz * dz > 25) { this.ax = p.position.x; this.az = p.position.z; this.camped = 0; } else this.camped += dt;
    if (p.crouch && !p.aimHold) this.coverT = now;
    this.openT = p.moveSpeed < 1 && !p.crouch ? this.openT + dt : 0;
  }

  /** call every frame while the shooter has a clear line; 'shoot' = fire one round now */
  ask(t: Turn, x: number, y: number, z: number, b: Burst): 'wait' | 'aim' | 'shoot' {
    const now = this.game.time;
    t.asked = now; t.x = x; t.y = y; t.z = z;
    if (!t.police) this.crewT = now;
    if (t.st === 0) {
      // up to 3 stars (a gunfight alone gets you there) the police do not fire into somebody else's gunfight: one crew shoots at a time, never both at once
      if (t.police && now - this.crewT < 1 && this.turns.length > 0 && (this.game.wanted?.level ?? 0) <= 3) return 'wait';
      if (now < t.wait || this.turns.length >= this.slots() || now - this.lastGrant < 0.3 || this.game.dead) return 'wait';
      t.st = 1; t.aimFrom = now; t.t = now + b.aim * (0.85 + Math.random() * 0.4); t.n = 0;
      t.left = Math.max(1, b.shots + ((Math.random() * 3) | 0) - 1);
      this.lastGrant = now; this.granted++; this.turns.push(t);
      return 'aim';
    }
    if (now < t.t) return 'aim';
    t.st = 2; t.n++; t.left--; t.t = now + b.gap * (0.85 + Math.random() * 0.3);
    if (t.left <= 0) { this.drop(t); t.wait = now + b.pause * (0.8 + Math.random() * 0.6); }
    return 'shoot';
  }

  /** hit, scared or out of sight: the turn is gone for `rest` seconds */
  cancel(t: Turn, rest = 0.8) { if (t.st !== 0) this.drop(t); t.wait = Math.max(t.wait, this.game.time + rest); }
  private drop(t: Turn) { t.st = 0; const i = this.turns.indexOf(t); if (i >= 0) this.turns.splice(i, 1); }

  /** does this round hit? `skill` 1 = street thug, 1.3 = trained. Standing still in the open is what kills you; moving, cover and a roll save you. */
  roll(t: Turn, d: number, skill = 1): boolean {
    const p = this.game.player, now = this.game.time;
    this.shots++;
    if ((p as any).rolling) return false;
    let a = d <= 8 ? 0.55 : d <= 18 ? 0.55 - (d - 8) * 0.02 : d <= 45 ? 0.35 - (d - 18) * 0.009 : 0.1;
    a *= t.n <= 1 ? 0.55 : t.n === 2 ? 0.85 : 1.1; // the first round of a burst is mostly a warning
    if (p.vehicle) a *= 1 - Math.min(0.65, Math.abs(p.vehicle.speed) * 0.025);
    else {
      a *= p.moveSpeed > 6 ? 0.35 : p.moveSpeed > 2.5 ? 0.55 : p.moveSpeed > 1 ? 0.8 : 1;
      if (p.crouch && !p.aimHold) a *= 0.35;
      else if (now - this.coverT < 0.8) a *= 0.4; // just came up: they have to find you again
      if (this.openT > 3) a *= 1.25;
      if (p.health < 25) a *= 0.6; // a last chance to get away
    }
    const hit = Math.random() < Math.min(0.75, a * skill);
    if (hit) this.hits++;
    return hit;
  }

  /** where the round goes: a miss flies close past the player and on into whatever is behind */
  aimAt(from: THREE.Vector3, hit: boolean, out: THREE.Vector3): THREE.Vector3 {
    const p = this.game.player, y = p.position.y + (p.vehicle ? 0.4 : p.targetY);
    if (hit) return out.set(p.position.x + (Math.random() - 0.5) * 0.3, y + (Math.random() - 0.5) * 0.3, p.position.z + (Math.random() - 0.5) * 0.3);
    const dx = p.position.x - from.x, dz = p.position.z - from.z, L = Math.hypot(dx, dz) || 1, s = (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 1.1);
    const over = 1 + Math.min(1, 14 / L);
    return out.set(from.x + (dx - (dz / L) * s) * over, Math.max(0.05, from.y + (y + (Math.random() - 0.3) * 0.9 - from.y) * over), from.z + (dz + (dx / L) * s) * over);
  }

  debug() { return { active: true, visible: this.turns.length > 0, turns: this.turns.length, slots: this.slots(), camped: +this.camped.toFixed(1), granted: this.granted, shots: this.shots, hits: this.hits }; }
}

export function fireDirector(game: Game): FireDirector { return ((game as any).fireDirector as FireDirector | undefined) ?? new FireDirector(game); }
