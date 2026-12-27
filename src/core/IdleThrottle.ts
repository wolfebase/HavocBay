import type { Game, System } from './Game';
import { IS_MOBILE } from './Tier';

/**
 * Idle features far away do not need every frame. A system with a `static anchor` runs every 4th frame (staggered, with the summed dt, so
 * its timers stay right) while all of this holds:
 *  - player and camera are both more than anchor.r + FAR metres from the anchor,
 *  - no run is on: none of its usual flags is true (active, running, live, ...), busy() is not true, `state` / `phase` is a resting word,
 *  - its last update pushed no minimap blip (a run far from its anchor nearly always shows its target there).
 * Checked again after every update, so a run that starts gets every frame from its next update on. fixedUpdate is never touched.
 * `?idle=0` = off. `__idle` in the console shows how many are resting.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const FAR = 180, EVERY = 4;
const FLAGS = ['active', 'running', 'live', 'started', 'playing', 'racing', 'inRun', 'on', 'engaged', 'riding', 'boarded', 'carrying'];
const REST = /^(idle|off|closed|wait|waiting|ready|cool|cooldown|done|none|sleep|rest|)$/i;
interface Rec { x: number; z: number; r: number; rest: boolean; acc: number; k: number; b: number }

export const idle = { on: Q.get('idle') !== '0' && !IS_MOBILE, resting: 0, features: 0, skipped: 0 };
(globalThis as any).__idle = idle;
/** live A/B (`?auto&idleab=1`): 2 s on, 2 s off, ms of the whole system loop; PerfBeacon sends it as `idleAB`.
 *  2026-12-22 on the stream: 6.44 -> 5.70 ms, faster in 28 of 28 minutes. */
const ab = { run: Q.has('auto') && !Q.has('idle') && !IS_MOBILE && Q.get('idleab') === '1', t0: 0, last: 0, warm: 0, n: [0, 0], ms: [0, 0] };
export function idleAB() {
  if (!ab.run) return null;
  const f = (i: number) => (ab.n[i] ? +(ab.ms[i] / ab.n[i]).toFixed(3) : 0), r = { off: f(0), on: f(1), framesOff: ab.n[0], framesOn: ab.n[1], resting: idle.resting, features: idle.features };
  ab.n[0] = ab.n[1] = ab.ms[0] = ab.ms[1] = 0; return r;
}

export class IdleThrottle {
  private recs = new WeakMap<System, Rec | null>();
  private seq = 0; private resting = 0; private feats = 0;
  constructor(private game: Game) {}

  begin() {
    this.resting = this.feats = 0;
    if (!ab.run) return;
    ab.t0 = performance.now();
    const on = Math.floor(ab.t0 / 2000) % 2; if (on !== ab.last) { ab.last = on; ab.warm = 0; } idle.on = on === 1;
  }
  end() {
    idle.resting = this.resting; idle.features = this.feats;
    if (!ab.t0) return;
    const d = performance.now() - ab.t0; ab.t0 = 0;
    if (++ab.warm > 8 && d < 60) { ab.n[ab.last]++; ab.ms[ab.last] += d; }
  }

  /** the dt to run `s` with now, or -1 = not this frame */
  dt(s: System, dt: number): number {
    let r = this.recs.get(s);
    if (r === undefined) {
      const a = (s.constructor as any).anchor;
      r = a && Number.isFinite(a.x) && Number.isFinite(a.z) ? { x: a.x, z: a.z, r: (a.r ?? 60) + FAR, rest: false, acc: 0, k: this.seq++ % EVERY, b: 0 } : null;
      this.recs.set(s, r);
    }
    if (r === null) return dt;
    this.feats++;
    r.b = this.game.frameBlips.length;
    if (!r.rest) return dt;
    this.resting++;
    r.acc += dt;
    if (idle.on && (this.game.frame + r.k) % EVERY !== 0 && !this.near(r)) { idle.skipped++; return -1; }
    const d = r.acc; r.acc = 0;
    return d;
  }

  /** after its update: may it rest until the next one? */
  after(s: System) {
    const r = this.recs.get(s); if (!r) return;
    const was = r.rest;
    try { r.rest = this.game.frameBlips.length === r.b && !this.near(r) && !this.busy(s as any); } catch { r.rest = false; } // a getter that throws
    if (was !== r.rest) r.acc = 0;
  }

  private near(r: Rec) {
    const p = this.game.player.position, c = this.game.gfx.camera.position, q = r.r * r.r;
    return (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < q || (c.x - r.x) ** 2 + (c.z - r.z) ** 2 < q;
  }
  private busy(s: any): boolean {
    for (let i = 0; i < FLAGS.length; i++) if (s[FLAGS[i]] === true) return true;
    const a = s.state, b = s.phase;
    if ((typeof a === 'string' && !REST.test(a)) || (typeof b === 'string' && !REST.test(b))) return true;
    if (typeof s.busy === 'function') { try { return s.busy() === true; } catch { return true; } }
    return false;
  }
}
