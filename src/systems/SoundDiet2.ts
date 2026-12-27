/**
 * [P] Sound Diet 2 - far sirens stop hogging the mix.
 *
 * SoundDiet (and AudioDietConsolidated, which owns the far `play()` gate
 * today) only gate one-shots. The sounds that hog the mix in a busy plaza
 * are positional LOOPS - sirens, AI engine voices, tyre screech - created
 * once through `eng.loop()` and then pushed a fresh `setVolume` every frame
 * by AudioSystem. A loop's gain therefore never ages out, however far it
 * drifts, and nothing caps how many 3D loops are live at once.
 *
 * This system chains one wrapper on the instance `eng.loop` (the same
 * precedent SoundDiet / AudioBudgetConsolidated use, never a prototype)
 * and tracks only positional, non-music loops. A 0.5 s pass, not a
 * per-frame check, then decides:
 *
 *   - beyond 200 m from the camera: suppressed (gain held at 0)
 *   - more than 12 live 3D loops: only the 12 nearest keep sounding
 *   - a siren within 120 m is never muted and never counts against the
 *     cap; a loop on the player's own ride (<= 15 m) is likewise kept
 *
 * Suppression is applied exactly once, when a loop crosses into a
 * suppressed state; while suppressed the owner's per-frame `setVolume`
 * calls are recorded but not forwarded (the gain is already 0), and on
 * restore the last requested volume is forwarded once. The wrapper never
 * stops a loop and never touches music, non-positional cues or
 * `game.music`. Registered after AudioBudgetConsolidated so its loop
 * proxy sits inside ours and still applies its own ducking.
 *
 * Perf: one cached entry set, one 0.5 s pass, no work between passes and
 * no allocation in update(). debug() reports the counts for the census.
 */
import type { Game, System } from '../core/Game';
import type { LoopHandle, LoopOpts } from '../audio/AudioEngine';

const FAR_M = 200; // beyond this a positional loop is held at gain 0
const CAP = 12; // maximum simultaneous 3D loop sounds
const SIREN_M = 120; // wanted sirens within this are never muted
const RIDE_M = 15; // loops this close to the player's own ride are kept
const PASS_S = 0.5;

interface Entry {
  handle: LoopHandle;
  isSiren: boolean;
  x: number;
  y: number;
  z: number;
  lastVol: number;
  lastTau: number;
  suppressed: boolean;
  dead: boolean;
}

interface Eng {
  loop: (src: string | AudioBuffer, o?: LoopOpts) => LoopHandle;
  ready?: boolean;
  __hbSoundDiet2Wrapped?: boolean;
  __hbSoundDiet2Loop?: (src: string | AudioBuffer, o?: LoopOpts) => LoopHandle;
}

export class SoundDiet2 implements System {
  private installed = false;
  private disposed = false;
  private acc = 0;
  private entries = new Set<Entry>();
  private ranked: Entry[] = []; // scratch for the 0.5 s pass, reused
  private dists: number[] = []; // scratch distances, parallel to ranked
  private checked = 0;
  private muted = 0; // transitions into suppression
  private restored = 0; // transitions back to audible
  private held = 0; // per-frame setVolume calls swallowed while suppressed
  private farMuted = 0; // passes where a loop was suppressed for distance
  private capped = 0; // passes where a loop was suppressed by the cap

  constructor(private game: Game) {
    (game as any).soundDiet2 = this;
    this.install();
  }

  private eng(): Eng | undefined { return (this.game as any).audio?.eng as Eng | undefined; }

  /** Chain onto whatever eng.loop is current (AudioBudgetConsolidated's proxy). */
  private install() {
    if (this.installed || this.disposed) return;
    const eng = this.eng();
    if (!eng || eng.__hbSoundDiet2Wrapped) return;
    eng.__hbSoundDiet2Wrapped = true;
    const prev = eng.loop.bind(eng);
    eng.__hbSoundDiet2Loop = prev;
    const self = this;
    eng.loop = function (src: string | AudioBuffer, o: LoopOpts = {}): LoopHandle {
      return self.wrapLoop(prev, src, o);
    };
    (eng.loop as any).__hbSoundDiet2Owner = this;
    this.installed = true;
  }

  private wrapLoop(
    prev: (src: string | AudioBuffer, o?: LoopOpts) => LoopHandle,
    src: string | AudioBuffer,
    o: LoopOpts,
  ): LoopHandle {
    // Non-positional, music-bus and dest-routed loops have no 3D distance
    // to diet on; leave their handles exactly as the owner got them.
    if (this.disposed || !o.position || o.bus === 'music' || o.dest) return prev(src, o);
    const handle = prev(src, o);
    if (!handle || !handle.alive) return handle; // failed load / NULL_LOOP
    const e: Entry = {
      handle,
      isSiren: typeof src === 'string' && /siren/i.test(src),
      x: o.position.x, y: o.position.y, z: o.position.z,
      lastVol: o.volume ?? 1,
      lastTau: 0.06,
      suppressed: false,
      dead: false,
    };
    this.entries.add(e);
    const self = this;
    const proxy: LoopHandle = {
      get alive() { return !e.dead && handle.alive; },
      setVolume(v: number, tau?: number) {
        e.lastVol = v;
        if (tau !== undefined) e.lastTau = tau;
        if (e.suppressed || e.dead) { self.held++; return; } // gain already 0
        handle.setVolume(v, tau);
      },
      setRate(r: number, tau?: number) { if (!e.dead) handle.setRate(r, tau); },
      setPosition(p) { e.x = p.x; e.y = p.y; e.z = p.z; },
      setPositionXYZ(x: number, y: number, z: number) { e.x = x; e.y = y; e.z = z; },
      setFilter(hz: number, tau?: number) { if (!e.dead) handle.setFilter(hz, tau); },
      stop() { e.dead = true; self.entries.delete(e); handle.stop(); },
    };
    return proxy;
  }

  /** True when a loop sits on the player's own ride (vehicle ?? flying). */
  private nearRide(x: number, y: number, z: number): boolean {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    const rp = ride?.position;
    if (rp && typeof rp.x === 'number') {
      const dx = x - rp.x, dy = y - rp.y, dz = z - rp.z;
      return dx * dx + dy * dy + dz * dz <= RIDE_M * RIDE_M;
    }
    return false;
  }

  /** 0.5 s pass: rank live loops by distance, mute the far / the excess. */
  private pass() {
    if (!this.entries.size) return;
    const cam = this.game.gfx.camera.position;
    this.ranked.length = 0;
    this.dists.length = 0;
    for (const e of this.entries) {
      if (e.dead || !e.handle.alive) { this.entries.delete(e); continue; }
      const dx = e.x - cam.x, dy = e.y - cam.y, dz = e.z - cam.z;
      this.ranked.push(e);
      this.dists.push(Math.sqrt(dx * dx + dy * dy + dz * dz));
    }
    // Insertion sort: the set is small (dozens) and mostly already ordered.
    for (let i = 1; i < this.ranked.length; i++) {
      const e = this.ranked[i], d = this.dists[i];
      let j = i;
      while (j > 0 && this.dists[j - 1] > d) { this.ranked[j] = this.ranked[j - 1]; this.dists[j] = this.dists[j - 1]; j--; }
      this.ranked[j] = e; this.dists[j] = d;
    }
    let audible = 0; // non-exempt loops allowed through so far (nearest first)
    for (let i = 0; i < this.ranked.length; i++) {
      const e = this.ranked[i], d = this.dists[i];
      const exempt = (e.isSiren && d <= SIREN_M) || this.nearRide(e.x, e.y, e.z);
      const want = !exempt && (d > FAR_M || audible >= CAP);
      if (!exempt && !want) audible++;
      if (want === e.suppressed) continue;
      e.suppressed = want;
      this.checked++;
      if (want) {
        this.muted++;
        if (d > FAR_M) this.farMuted++; else this.capped++;
        e.handle.setVolume(0, 0.05); // once; per-frame calls are held below
      } else {
        this.restored++;
        e.handle.setVolume(e.lastVol, e.lastTau); // hand the owner its volume back
      }
    }
  }

  update(dt: number) {
    this.acc += dt;
    if (this.acc < PASS_S) return;
    this.acc = 0;
    this.install(); // audio may unlock / inner diets may install after us
    this.pass();
  }

  /** Distance-only factor at a position: 1 within range, 0 beyond 200 m. */
  factorAt(x: number, y: number, z: number): number {
    const cam = this.game.gfx.camera.position;
    return Math.sqrt((x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2) > FAR_M ? 0 : 1;
  }

  debug() {
    const eng = this.eng();
    let suppressedNow = 0, sirens = 0;
    for (const e of this.entries) { if (e.suppressed) suppressedNow++; if (e.isSiren) sirens++; }
    return {
      active: this.installed && !this.disposed,
      visible: this.installed && !!eng?.ready,
      installed: this.installed,
      audioReady: !!eng?.ready,
      soundDietPresent: this.game.feature('SoundDiet') !== undefined,
      budgetPresent: this.game.feature('AudioBudgetConsolidated') !== undefined,
      farM: FAR_M,
      cap: CAP,
      sirenM: SIREN_M,
      loops: this.entries.size,
      sirens,
      suppressedNow,
      transitions: this.checked,
      muted: this.muted,
      restored: this.restored,
      held: this.held,
      farMuted: this.farMuted,
      capped: this.capped,
    };
  }

  dispose() {
    this.disposed = true;
    const eng = this.eng();
    if (eng && eng.__hbSoundDiet2Wrapped && eng.__hbSoundDiet2Loop) {
      if (eng.loop && (eng.loop as any).__hbSoundDiet2Owner === this) eng.loop = eng.__hbSoundDiet2Loop;
      eng.__hbSoundDiet2Wrapped = false;
      eng.__hbSoundDiet2Loop = undefined;
    }
    this.installed = false;
    // Handles belong to their owners: unhook, never stop them here.
    this.entries.clear();
    this.ranked.length = 0;
    this.dists.length = 0;
    delete (this.game as any).soundDiet2;
  }
}
