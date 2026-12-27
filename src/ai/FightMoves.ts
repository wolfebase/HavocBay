import type * as THREE from 'three';
import type { Game } from '../core/Game';
import type { CharacterModel } from '../entities/CharacterModel';
import type { HeldWeapon } from '../entities/HeldWeapons';
import { BURSTS, fireDirector, type Burst, type Turn } from './FireDirector';

/** the parts of a fight that gang members, mission gunmen and officers share (state lives in the fighter, helpers here) */
export interface Fighter {
  position: THREE.Vector3; yaw: number; height: number; model: CharacterModel; turn: Turn;
  /** seconds left of: reeling from a hit, keeping the head down under fire, a melee swing */
  stunT: number; supT: number; swingT: number; swingCd: number;
  /** ducked behind something: smaller target, crouch pose (Weapons + AimAssist read it) */
  crouched: boolean;
}
export const fighterState = (police = false) => ({ turn: { st: 0 as 0 | 1 | 2, t: 0, left: 0, n: 0, asked: -9, wait: 0, aimFrom: 0, x: 0, y: 0, z: 0, police }, stunT: 0, supT: 0, swingT: 0, swingCd: 0, crouched: false });

const SWING = 0.55, REACH = 1.9;

/** a hit lands: the shooter loses the turn and reels. `stop` 0..1 comes from the weapon (t.__stop), a headshot rocks harder */
export function stagger(game: Game, f: Fighter, tough = 1) {
  const stop = ((f as any).__stop as number | undefined) || 0.3, head = !!(f as any).__head;
  const s = (0.25 + stop * 0.75 + (head ? 0.35 : 0)) * tough;
  f.stunT = Math.max(f.stunT, s); f.swingT = 0;
  fireDirector(game).cancel(f.turn, s + 0.35);
  f.model.play(head ? 'hitHead' : 'hit', 0.05, true);
}

/** rounds cracking past: heads down for a moment (a fighter already firing finishes the burst) */
export function suppress(game: Game, f: Fighter, seconds = 1.3) {
  if (f.turn.st === 2) return;
  f.supT = Math.max(f.supT, seconds);
  fireDirector(game).cancel(f.turn, seconds * 0.8);
}

/** distance of a bullet line to a fighter's chest, squared; Infinity when it is not on the way */
export function passes(from: THREE.Vector3, to: THREE.Vector3, p: THREE.Vector3): number {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z, L2 = dx * dx + dy * dy + dz * dz || 1;
  const rx = p.x - from.x, ry = p.y + 1.1 - from.y, rz = p.z - from.z;
  const t = (rx * dx + ry * dy + rz * dz) / L2;
  if (t < 0 || t > 1.15) return Infinity;
  const ex = rx - dx * t, ey = ry - dy * t, ez = rz - dz * t;
  return ex * ex + ey * ey + ez * ez;
}

/** one round at the player. Returns true on a hit; the caller deals its own damage */
export function shootPlayer(game: Game, f: Fighter, held: HeldWeapon | null, d: number, weapon: string, skill: number, from: THREE.Vector3, to: THREE.Vector3): boolean {
  const fd = fireDirector(game);
  if (!held || !held.muzzleWorld(from) || from.distanceToSquared(f.position) > 9) from.set(f.position.x + Math.sin(f.yaw) * 0.5, f.position.y + 1.4, f.position.z + Math.cos(f.yaw) * 0.5);
  const hit = fd.roll(f.turn, d, skill);
  const a = from.clone(), b = fd.aimAt(a, hit, to).clone(); // the bus keeps references
  game.bus.emit('shot', { from: a, to: b, weapon, byPlayer: false, hit });
  const fx = (game as any).fx;
  fx?.emit?.('muzzle', a, { dir: to.sub(a).normalize() });
  return hit;
}

export const burstOf = (weapon: string): Burst => BURSTS[weapon] ?? BURSTS.pistol;

/**
 * Close quarters: wind up (you see it coming), then hit. A punch thrown during the wind-up is a counter, a roll or a step back dodges.
 * Returns true while the fighter is busy with it.
 */
export function brawl(game: Game, f: Fighter, d: number, dt: number, damage: number, cause: string): boolean {
  const p = game.player;
  f.swingCd -= dt;
  if (f.swingT > 0) {
    f.swingT -= dt;
    if (f.swingT <= 0) {
      const melee = (game as any).melee;
      if (melee?.incoming === f) melee.incoming = null;
      if (d < REACH + 0.25 && !p.rolling && !p.vehicle && !game.dead) { game.hurtPlayer(damage, cause); (game as any).combatFeel?.hit('punch'); game.shake += 0.012; }
    }
    return true;
  }
  if (d > REACH - 0.25 || p.vehicle || game.dead || f.swingCd > 0 || Math.abs(p.position.y - f.position.y) > 1.2) return false;
  const melee = (game as any).melee;
  if (melee?.incoming) return false; // one at a time, or a counter is a guess
  f.swingT = SWING; f.swingCd = 1.5 + Math.random();
  fireDirector(game).cancel(f.turn, 1);
  if (melee) { melee.incoming = f; melee.incomingAt = game.time; }
  p.danger(3);
  f.model.play('cross', 0.12, true); f.model.setTimeScale(1.15);
  return true;
}

/** the enemy's body for this frame when nothing else owns it */
export function pose(f: Fighter, moveV: number, aiming: boolean) {
  if (f.stunT > 0 || f.swingT > 0) return;
  if (aiming) f.model.play('aim', 0.1);
  else if (f.crouched) f.model.sneak(moveV);
  else f.model.locomote(moveV, 0.15);
}
