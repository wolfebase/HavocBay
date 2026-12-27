/**
 * S1707 - Sky Fx Consolidation: one rule for every sky effect.
 *
 * Replaces SkyEventsFarDiet, FireworksFarDiet and LightningFarDiet, which
 * each throttled the sky on its own clock (350/300 m, 400/350 m, 350/300 m,
 * player guards 40 m). One cached entry list keyed by kind now runs a
 * single 1 Hz pass from the camera:
 *   - full brightness inside 250 m
 *   - dimmed past 400 m (restores inside 350 m: 50 m hysteresis)
 *   - silent past 600 m (restores inside 550 m)
 *   - never dimmed within 60 m of the camera (or the player)
 *
 * Owners expose no brightness knob (verified in src/world/Fireworks.ts,
 * Lightning.ts, SkyEvents.ts, Meteors.ts, Eclipse.ts), so dimming uses
 * the tightest cap each old diet had, unified:
 *   - fireworks: launch() gated past 400 m (in-flight shells finish);
 *     update() also gated past 600 m so the particle pool holds still.
 *   - everything else: update() gated past 400 m, so strobes, bursts,
 *     curtains and craters hold their exact state and resume with no
 *     pop-in. SkyEvents is only gated while a rainbow is live - aurora
 *     and shooting stars are camera-anchored and always near.
 *   - meteors are only gated while live, so gating can never block their
 *     day-start logic. The eclipse is never gated (it lights the whole map).
 * Perf: one cached entry list, one 1 Hz pass, reused anchor pool,
 * squared distances, no per-frame allocation. No scene objects.
 */
import type { Game, System } from '../core/Game';

const FULL_R = 250;
const DIM_R = 400, DIM_RESUME_R = 350;
const SILENT_R = 600, SILENT_RESUME_R = 550;
const PROTECT_R = 60;
const DIM_R2 = DIM_R * DIM_R, DIM_RESUME_R2 = DIM_RESUME_R * DIM_RESUME_R;
const SILENT_R2 = SILENT_R * SILENT_R, SILENT_RESUME_R2 = SILENT_RESUME_R * SILENT_RESUME_R;
const PROTECT_R2 = PROTECT_R * PROTECT_R;
const PASS_DT = 1;

type Kind = 'fireworks' | 'sky' | 'meteors' | 'eclipse' | 'lightning';
type Tier = 0 | 1 | 2; // 0 full, 1 dim, 2 silent

interface Entry {
  kind: Kind;
  feature: string;
  prop: string;
  target: any;
  tier: Tier;
  live: boolean;
  wrappedUpdate: boolean;
  wrappedLaunch: boolean;
  origUpdate: ((...args: any[]) => void) | null;
  origLaunch: ((...args: any[]) => void) | null;
  lastCamDist: number;
  lastPlayerDist: number;
}

// Reused anchor pool, refilled on every 1 Hz pass (never allocated there).
const ANCHORS: { x: number; z: number }[] = Array.from({ length: 16 }, () => ({ x: 0, z: 0 }));

export class SkyFxConsolidated implements System {
  private entries: Entry[] = [];
  private acc = PASS_DT; // first pass on the first frame
  private passes = 0;
  private dims = 0;
  private silences = 0;
  private restores = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).skyFxConsolidated = this;
    const mk = (kind: Kind, feature: string, prop: string): Entry => ({
      kind, feature, prop, target: null, tier: 0, live: false,
      wrappedUpdate: false, wrappedLaunch: false, origUpdate: null, origLaunch: null,
      lastCamDist: -1, lastPlayerDist: -1,
    });
    this.entries.push(
      mk('fireworks', 'Fireworks', 'fireworks'),
      mk('sky', 'SkyEvents', 'skyEvents'),
      mk('meteors', 'Meteors', 'meteors'),
      mk('eclipse', 'Eclipse', 'eclipse'),
      mk('lightning', 'Lightning', 'lightning'),
    );
  }

  private resolve(e: Entry): any {
    try {
      const byName = this.game.feature?.(e.feature);
      if (byName && typeof byName === 'object') return byName;
    } catch { /* fall through to the legacy property */ }
    return (this.game as any)[e.prop] ?? null;
  }

  private wrapUpdate(e: Entry): void {
    if (e.wrappedUpdate || !e.target || typeof e.target.update !== 'function') return;
    if (e.target.__skyFxWrapped) { e.wrappedUpdate = true; return; }
    const orig: (...args: any[]) => any = e.target.update;
    e.origUpdate = orig;
    const entry = e;
    e.target.update = function (this: any, ...args: any[]) {
      if (entry.tier >= (entry.kind === 'fireworks' ? 2 : 1)) return;
      return orig.apply(this, args);
    };
    e.target.__skyFxWrapped = true;
    e.wrappedUpdate = true;
  }

  private unwrapUpdate(e: Entry): void {
    if (!e.wrappedUpdate || !e.target) { e.wrappedUpdate = false; e.origUpdate = null; return; }
    if (e.origUpdate && e.target.update !== e.origUpdate) e.target.update = e.origUpdate;
    if (e.target.__skyFxWrapped) e.target.__skyFxWrapped = false;
    e.wrappedUpdate = false;
    e.origUpdate = null;
  }

  private wrapLaunch(e: Entry): void {
    if (e.wrappedLaunch || !e.target || typeof e.target.launch !== 'function') return;
    if (e.target.__skyFxLaunchWrapped) { e.wrappedLaunch = true; return; }
    const orig: (...args: any[]) => any = e.target.launch;
    e.origLaunch = orig;
    const entry = e;
    e.target.launch = function (...args: any[]) {
      if (entry.tier >= 1) return;
      return orig.apply(entry.target, args);
    };
    e.target.__skyFxLaunchWrapped = true;
    e.wrappedLaunch = true;
  }

  private unwrapLaunch(e: Entry): void {
    if (!e.wrappedLaunch || !e.target) { e.wrappedLaunch = false; e.origLaunch = null; return; }
    if (e.origLaunch && e.target.launch !== e.origLaunch) e.target.launch = e.origLaunch;
    if (e.target.__skyFxLaunchWrapped) e.target.__skyFxLaunchWrapped = false;
    e.wrappedLaunch = false;
    e.origLaunch = null;
  }

  private readLive(e: Entry): boolean {
    const t = e.target;
    if (!t) return false;
    try {
      const d = typeof t.debug === 'function' ? t.debug() : null;
      if (d && typeof d === 'object') {
        if (e.kind === 'sky') return (d.rainbowLeft ?? 0) > 0 || (d.auroraIntensity ?? 0) > 0.01 || (d.starsActive ?? 0) > 0;
        if (e.kind === 'meteors') return d.active === true || (d.meteors ?? 0) > 0 || (d.particles ?? 0) > 0 || (d.craters ?? 0) > 0;
        if (e.kind === 'eclipse') return d.active === true;
        if (e.kind === 'fireworks') return d.active === true || (d.shells ?? 0) > 0 || (d.particles ?? 0) > 0;
        if (e.kind === 'lightning') return d.active === true;
      }
    } catch { /* fall back below */ }
    if (e.kind === 'sky') return (t.rainbowLeft ?? 0) > 0 || (t.auroraIntensity ?? 0) > 0.01;
    if (e.kind === 'meteors' || e.kind === 'eclipse') return t.active === true;
    return false;
  }

  /** Fill ANCHORS for e; returns the count. Camera-anchored kinds give 0. */
  private fillAnchors(e: Entry, dbg: any): number {
    const t = e.target;
    let n = 0;
    const push = (x: number, z: number) => { if (n < ANCHORS.length && Number.isFinite(x) && Number.isFinite(z)) { ANCHORS[n].x = x; ANCHORS[n].z = z; n++; } };
    if (e.kind === 'fireworks') push(320, 700); // BARGE_X / BARGE_Z, src/world/Fireworks.ts
    else if (e.kind === 'sky') { if ((t.rainbowLeft ?? 0) > 0) push(t.rainbowX, t.rainbowZ); } // aurora/stars follow the camera
    else if (e.kind === 'meteors') {
      const ms: any[] = Array.isArray(t.meteors) ? t.meteors : [];
      for (let i = 0; i < ms.length; i++) if (ms[i]?.active) push(ms[i].tx, ms[i].tz);
      const cs: any[] = Array.isArray(t.craters) ? t.craters : [];
      for (let i = 0; i < cs.length; i++) if (cs[i]?.active) push(cs[i].x, cs[i].z);
    } else if (e.kind === 'eclipse') {
      // no anchor = never gated: the sun is over the whole map. Pausing it far from the viewing decks froze totality and
      // left the country dark at noon for the rest of the session.
    } else if (e.kind === 'lightning') {
      if (dbg?.target) push(dbg.target.x, dbg.target.z);
      else if (t.target) push(t.target.x, t.target.z);
    }
    return n;
  }

  private applyGates(e: Entry): void {
    if (!e.target) return;
    if (e.kind === 'fireworks') {
      this.wrapLaunch(e);
      if (e.tier >= 2) this.wrapUpdate(e);
    } else if (e.tier >= 1) {
      this.wrapUpdate(e);
    }
    e.target.farDietPaused = e.tier >= 1;
    e.target.skyFxTier = e.tier;
  }

  private nextTier(e: Entry, camD2: number, playerD2: number): Tier {
    if (camD2 <= PROTECT_R2 || playerD2 <= PROTECT_R2) return 0;
    if (e.tier === 2) return camD2 <= SILENT_RESUME_R2 ? (camD2 > DIM_RESUME_R2 ? 1 : 0) : 2;
    if (e.tier === 1) return camD2 > SILENT_R2 ? 2 : camD2 <= DIM_RESUME_R2 ? 0 : 1;
    return camD2 > SILENT_R2 ? 2 : camD2 > DIM_R2 ? 1 : 0;
  }

  private pass(): void {
    if (!this.game.gfx?.camera) return;
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    for (const e of this.entries) {
      const current = this.resolve(e);
      if (current !== e.target) {
        if (e.target) { e.target.farDietPaused = false; e.target.skyFxTier = 0; this.unwrapUpdate(e); this.unwrapLaunch(e); }
        e.target = current; e.tier = 0; e.live = false;
        e.lastCamDist = -1; e.lastPlayerDist = -1;
      }
      if (!e.target) { e.live = false; continue; }

      // Live check (1 Hz debug() only). Fireworks / sky / meteors use the
      // debug snapshot for anchors too; others read their own state.
      let dbg: any = null;
      try { dbg = typeof e.target.debug === 'function' ? e.target.debug() : null; } catch { dbg = null; }
      e.live = dbg && typeof dbg === 'object' ? this.readLiveFromDbg(e, dbg) : this.readLive(e);
      const n = this.fillAnchors(e, dbg);
      if (!n) { // camera-anchored or no ground anchor: always full
        if (e.tier !== 0) { e.tier = 0; this.restores++; }
        this.applyGates(e); e.lastCamDist = -1; e.lastPlayerDist = -1;
        continue;
      }
      let camD2 = Infinity, playerD2 = Infinity;
      for (let i = 0; i < n; i++) {
        const dc = (cam.x - ANCHORS[i].x) ** 2 + (cam.z - ANCHORS[i].z) ** 2;
        if (dc < camD2) camD2 = dc;
        if (pp) {
          const dp = (pp.x - ANCHORS[i].x) ** 2 + (pp.z - ANCHORS[i].z) ** 2;
          if (dp < playerD2) playerD2 = dp;
        }
      }
      e.lastCamDist = camD2 === Infinity ? -1 : Math.sqrt(camD2);
      e.lastPlayerDist = playerD2 === Infinity ? -1 : Math.sqrt(playerD2);
      // Only gate live effects: gating an idle owner would freeze its
      // start / countdown logic. SkyEvents is special: aurora / stars are
      // camera-anchored, so only a live rainbow is ever dimmed.
      const gateable = e.live || e.tier >= 1;
      if (!gateable) { e.tier = 0; continue; }
      if (e.kind === 'sky' && (e.target.rainbowLeft ?? 0) <= 0) { e.tier = 0; this.applyGates(e); continue; }
      const next = this.nextTier(e, camD2, playerD2);
      if (next !== e.tier) {
        if (next === 1) this.dims++;
        else if (next === 2) this.silences++;
        else this.restores++;
        e.tier = next;
      }
      this.applyGates(e);
    }
  }

  private readLiveFromDbg(e: Entry, d: any): boolean {
    if (e.kind === 'sky') return (d.rainbowLeft ?? 0) > 0 || (d.auroraIntensity ?? 0) > 0.01 || (d.starsActive ?? 0) > 0;
    if (e.kind === 'meteors') return d.active === true || (d.meteors ?? 0) > 0 || (d.particles ?? 0) > 0 || (d.craters ?? 0) > 0;
    if (e.kind === 'eclipse') return d.active === true;
    if (e.kind === 'fireworks') return d.active === true || (d.shells ?? 0) > 0 || (d.particles ?? 0) > 0;
    if (e.kind === 'lightning') return d.active === true;
    return false;
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep phones loaded while anything is dimmed, so it wakes on approach. */
  busy(): boolean {
    for (const e of this.entries) if (e.tier >= 1) return true;
    return false;
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) {
      if (e.target) { e.target.farDietPaused = false; e.target.skyFxTier = 0; }
      this.unwrapUpdate(e);
      this.unwrapLaunch(e);
      e.target = null; e.tier = 0; e.live = false;
    }
    delete (this.game as any).skyFxConsolidated;
  }
}
