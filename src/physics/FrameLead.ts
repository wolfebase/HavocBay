/**
 * Physics runs in fixed 1/60 s steps, pictures do not: at 50 fps a car moves one step in most pictures and two in every fifth, which reads
 * as a shiver at speed. While a picture is being made, every car is therefore shown (and `vehicle.position` answers) where it is NOW:
 * last step + its speed x the time left over. Set by Player.update right after the steps, cleared by Input.endFrame, so physics code never sees it.
 * Off: ?lead=0
 */
export const LEAD = {
  /** seconds since the last physics step (0 outside the picture part of a frame) */ t: 0,
  on: (() => { try { return new URLSearchParams(location.search).get('lead') !== '0'; } catch { return true; } })(),
};
export function leadFrom(acc: number) { LEAD.t = LEAD.on && acc > 0 ? Math.min(acc, 1 / 60) : 0; }
