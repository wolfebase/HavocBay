import type { Objective, Run } from '../types';
import { DOORS, FY, PIER_Y, casinoBelow, isBelow, type DoorId } from '../../world/casinoBelow';
import { keyHint } from '../../ui/KeyHint';

/**
 * Steps that play below deck on the Casino Boat. below(step): on the pier the job points at the door and says so, below
 * it is the step itself; ashore(step) is the way back. The same on a first run, after a retry and after a wrong turn.
 */
function through(o: Objective, down: boolean, door: DoorId): Objective {
  let on = false, mk = -1, run: Run | null = null;
  const here = () => !!run && isBelow(run.game.player.position) === down;
  const d = DOORS[door], spot = down ? { x: d.x - 0.6, z: d.z, y: PIER_Y } : { x: d.foot.x, z: d.foot.z, y: FY };
  const way = down ? `Go below deck by the ${door === 'aft' ? 'crew stairs' : 'door on the pier'} — ${keyHint()}` : `Take the ${door === 'aft' ? 'crew stairs' : 'stairs'} up to the pier — ${keyHint()}`;
  // the step offers its own door: in a player's first minutes Interact.ts takes prompts from the running job only, not from the room
  const offer = {
    id: (down ? 'casino-below-' : 'casino-up-') + door, x: down ? d.x : d.foot.x, y: spot.y + 1, z: down ? d.z : d.foot.z, r: down ? 2.6 : 2.4, priority: 5,
    label: down ? d.label : door === 'aft' ? 'Crew stairs - up to the speedboats' : 'Stairs - up to the pier',
    act: () => { const b = run && casinoBelow(run.game); if (b) { if (down) b.enter(door); else b.leave(door); } },
  };
  const drop = () => { if (mk >= 0) run?.markers.remove(mk); mk = -1; };
  return {
    bg: o.bg,
    text: () => (here() ? (typeof o.text === 'function' ? o.text() : o.text) : way),
    start(r) { run = r; },
    update(r, dt) {
      if (!here()) {
        if (r.game.player.vehicle || !casinoBelow(r.game)) return false;
        if (mk < 0) mk = r.markers.add(spot.x, spot.z, { color: '#4dd8ff', height: down ? 34 : 2.6, radius: 1.8, y: spot.y + 0.08 });
        (r.game as any).interact?.offer?.(offer);
        return false;
      }
      drop();
      if (!on) { on = true; o.start?.(r); }
      return o.update(r, dt);
    },
    end(r) { drop(); if (on) o.end?.(r); },
    target: () => (here() ? (on ? o.target?.() : null) : spot),
    meter: () => (here() && on ? o.meter?.() ?? null : null),
    timeLeft: () => (here() && on ? o.timeLeft?.() ?? null : null),
  };
}
export const below = (o: Objective, door: DoorId = 'fore') => through(o, true, door);
export const ashore = (o: Objective, door: DoorId = 'fore') => through(o, false, door);

/** the timing bar of a panel: a green zone and a needle, in the middle of the lower screen */
export class TimingBar {
  private el = document.createElement('div'); private zone = document.createElement('div'); private pin = document.createElement('div');
  constructor(half: number) {
    this.el.style.cssText = 'position:fixed;left:50%;bottom:24%;width:min(420px,70vw);height:22px;transform:translateX(-50%);background:rgba(10,14,20,.8);border:2px solid #ffd76a;border-radius:6px;overflow:hidden;pointer-events:none;z-index:30';
    this.zone.style.cssText = `position:absolute;top:0;bottom:0;width:${half * 200}%;background:#3cdc5a`;
    this.pin.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:5px;margin-left:-2px;background:#fff;box-shadow:0 0 6px #fff';
    this.el.append(this.zone, this.pin); (document.getElementById('ui') ?? document.body).appendChild(this.el);
    this.half = half;
  }
  private half: number;
  set(needle: number, centre: number) { this.pin.style.left = `${needle * 100}%`; this.zone.style.left = `${(centre - this.half) * 100}%`; }
  remove() { this.el.remove(); }
}
