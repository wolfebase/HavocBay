/**
 * The one way to change the player's cash.
 *
 * Never write `player.cash -= x`: online the server owns the balance, only hears about `cash` bus events, and puts the
 * old value back within 5 s (that is how the hospital bill was free). These helpers check the balance, round the amount
 * and send the event: Game.ts applies it at once, NetWallet forwards it and the server's answer wins. A client gains
 * nothing new here: the server judges the same claims as before.
 */
import type { Game } from './Game';
import { IS_PLAY } from '../ui/play/mode';

const whole = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.round(n)) : 0);

/** Pay a price. False, and nothing is taken, when the player cannot afford it: then do not hand over the goods. */
export function charge(game: Game, price: number, reason: string): boolean {
  const n = whole(price);
  if (game.player.cash < n) return false;
  if (n > 0) game.bus.emit('cash', { amount: -n, reason });
  return true;
}

/** A fee or a loss (hospital, bail, dropped cash): takes at most what the player has. Returns what was really taken. */
export function takeUpTo(game: Game, fee: number, reason: string): number {
  const n = Math.min(whole(fee), Math.floor(Math.max(0, game.player.cash)));
  if (n > 0) game.bus.emit('cash', { amount: -n, reason });
  return n;
}

/** Until the first finished job a player pays nothing for an arrest or a death: no bail, no hospital bill, no dropped cash. */
export function onTheHouse(game: Game): boolean {
  return IS_PLAY && (game as any).missions?.progress?.done?.size === 0;
}

/**
 * The beginner's time for the police: until ROOKIE_JOBS jobs are done or ROOKIE_S seconds were played, whichever comes first. The clock is kept in
 * the browser, so a reload neither brings the time back nor starts it again. (The free hospital above ends earlier, with the first payout.)
 */
export const ROOKIE_JOBS = 3, ROOKIE_S = 720;
const ROOKIE_KEY = 'hb.rookie'; // seconds played; ROOKIE_S = over for good
let played = -1, saved = 0;
function clock(): number {
  if (played < 0) { try { played = Math.min(ROOKIE_S, Math.max(0, Number(localStorage.getItem(ROOKIE_KEY)) || 0)); } catch { played = 0; } saved = played; }
  return played;
}
function keep() { saved = played; try { localStorage.setItem(ROOKIE_KEY, String(Math.round(played))); } catch { /* private mode: counts for this visit */ } }
export function rookie(game: Game): boolean {
  if (!IS_PLAY || clock() >= ROOKIE_S) return false;
  const done = (game as any).missions?.progress?.done?.size ?? 0;
  if (done >= ROOKIE_JOBS) { played = ROOKIE_S; keep(); return false; }
  return true;
}
/** PlayHud calls this while the player really plays (no menu, map, phone or death screen); dt in real seconds */
export function rookieClock(game: Game, dt: number) {
  if (!rookie(game)) return;
  played = Math.min(ROOKIE_S, played + dt);
  if (played - saved >= 10 || played >= ROOKIE_S) keep();
}

/**
 * In that time clumsy driving never brings more than two stars (three begin at 220 heat). `attacked` = the player went for the police on purpose;
 * then the usual rules hold.
 */
export function heatLimit(game: Game, attacked: boolean): number {
  return !attacked && rookie(game) ? 210 : 599;
}

/** Give money (a reward, a refund). */
export function pay(game: Game, amount: number, reason: string): void {
  const n = whole(amount);
  if (n > 0) game.bus.emit('cash', { amount: n, reason });
}
