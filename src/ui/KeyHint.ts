import { IS_TOUCH } from '../core/Tier';

/**
 * Words for "press this key" that also read right on a phone (docs/COOKBOOK.md R19).
 * A phone has no keyboard: the action the player can do shows as the on-screen prompt button
 * (game.interact.offer, or a legacy hint line the play HUD turns into that button).
 *
 *   keyHint()            -> 'press E'          (desktop)   'tap the prompt'  (phone)
 *   keyHint('E', true)   -> 'hold E'                       'hold the prompt'
 *   keyHint('Y')         -> 'press Y'                      'tap the prompt'
 *
 *   game.hud.toast('SEAL COLONY', `${keyHint()} near a seal to feed it`);
 */
export function keyHint(key = 'E', hold = false): string {
  if (IS_TOUCH) return hold ? 'hold the prompt' : 'tap the prompt';
  return (hold ? 'hold ' : 'press ') + key;
}

/** The same with a capital first letter, for the start of a sentence. */
export function keyHintCap(key = 'E', hold = false): string {
  const s = keyHint(key, hold);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
