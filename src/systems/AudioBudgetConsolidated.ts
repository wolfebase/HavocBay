/**
 * Audio Budget Consolidation - one rule for every sound, one 1 Hz pass.
 *
 * This replaces SoundDiet (180 m cut / 100 m halve, every positional
 * one-shot), AudioDiet2 (120 m cut / 90 m restore, every positional
 * one-shot) and AudioDiet3 (ambient only: 250 m cut / 180 m restore).
 * Those three wrapped eng.play on three clocks and fought over the same
 * emitters. AudioDiet (src/audio/AudioDiet.ts, still registered) keeps its
 * voice cap, bus rate and 350 m emitter idle; this system is the single
 * distance rule underneath it and owns persistent ambient loops, which
 * eng.play never sees.
 *
 * ONE cached entry list, keyed by kind + sound + 20 m ground cell:
 *   full   inside 150 m
 *   ducked past 250 m (35% gain, 900 Hz low-pass)
 *   silent past 400 m (one-shots dropped, loops set to gain 0)
 * Hysteresis on the way back (ducked restores at 230 m, silent at 380 m)
 * so walking the same band back and forth fades a source once, not every
 * second. The nearest sources stay audible; far ones fade out.
 *
 * Never ducked: non-positional cues, bus 'music', protected one-shots,
 * anything within 15 m of the player's ride (game.player.vehicle ??
 * game.flying), and everything while a dialogue is playing
 * (game.dialogue.debug().playing). game.music is never touched.
 *
 * Loops: eng.loop handles get a proxy remembering the owner's requested
 * volume / filter, with the budget factor on top. The 1 Hz scan re-scores
 * static loops from their last position. update() only accumulates the
 * 1 Hz timer; gates allocate only when a play is ducked.
 */
import type { Game, System } from '../core/Game';
import type { LoopHandle, LoopOpts, PlayOpts } from '../audio/AudioEngine';

const FULL_M = 150;
const DUCK_M = 250;
const SILENT_M = 400;
const HYST_M = 20;
const DUCK_K = 0.35;
const DUCK_LP = 900;
const CELL = 20;
const RIDE_M = 15;
const STALE_S = 30;
const MAX_ENTRIES = 512;

const FULL = 0, DUCKED = 1, SILENT = 2;

const PROTECTED = /siren|gun|shot|pistol|magnum|revolver|shotty|black_powder|cz_|explosion|boom|engine|horn|handbrake|jingle|star|wanted|mission|confirm|bong|threeTone|lowDown|pass|fail|checkpoint|objective|coin|toast|screech/i;
const AMBIENT = /ambience|ambient|crowd|laugh|chatter|clink|bird|seagull|gull|rain|wind|wave|ocean|beach|market|fair|carnival|whistle|distant|calliope|pier/i;

type Kind = 'ambient' | 'sfx' | 'loop';

interface TrackedLoop {
  handle: LoopHandle;
  baseVol: number;
  baseFilter: number | undefined;
  dead: boolean;
}

interface Entry {
  kind: Kind;
  state: number;
  lastSeen: number;
  x: number; y: number; z: number;
  loop: TrackedLoop | null;
}

interface Eng {
  play: (src: string | AudioBuffer, o?: PlayOpts) => boolean;
  loop: (src: string | AudioBuffer, o?: LoopOpts) => LoopHandle;
  ready?: boolean;
  __hbBudgetPlayWrapped?: boolean;
  __hbBudgetPlay?: (src: string | AudioBuffer, o?: PlayOpts) => boolean;
  __hbBudgetLoopWrapped?: boolean;
  __hbBudgetLoop?: (src: string | AudioBuffer, o?: LoopOpts) => LoopHandle;
}

export class AudioBudgetConsolidated implements System {
  private installedPlay = false;
  private installedLoop = false;
  private disposed = false;
  private acc = 0;
  private entries = new Map<string, Entry>();
  private srcIds = new Map<string, number>();
  private nextSrcId = 1;
  private checked = 0;
  private passed = 0;
  private ducked = 0;
  private dropped = 0;
  private restored = 0;
  private silenced = 0;

  constructor(private game: Game) {
    (game as any).audioBudgetConsolidated = this; this.install();
  }

  private eng(): Eng | undefined { return (this.game as any).audio?.eng as Eng | undefined; }

  private srcId(src: string): number {
    let id = this.srcIds.get(src);
    if (id === undefined) this.srcIds.set(src, (id = this.nextSrcId++));
    return id;
  }

  private install() {
    if (this.disposed) return;
    const eng = this.eng();
    if (!eng) return;
    if (!this.installedPlay && !eng.__hbBudgetPlayWrapped) {
      eng.__hbBudgetPlayWrapped = true;
      const prev = eng.play.bind(eng); eng.__hbBudgetPlay = prev;
      const self = this;
      eng.play = function (src: string | AudioBuffer, o: PlayOpts = {}): boolean { return self.gatePlay(prev, src, o); };
      (eng.play as any).__hbBudgetOwner = this; this.installedPlay = true;
    }
    if (!this.installedLoop && !eng.__hbBudgetLoopWrapped) {
      eng.__hbBudgetLoopWrapped = true;
      const prev = eng.loop.bind(eng); eng.__hbBudgetLoop = prev;
      const self = this;
      eng.loop = function (src: string | AudioBuffer, o: LoopOpts = {}): LoopHandle { return self.wrapLoop(prev, src, o); };
      (eng.loop as any).__hbBudgetOwner = this; this.installedLoop = true;
    }
  }

  private dialogueCache = false;
  private dialogueAt = -1;
  private dialogueActive(): boolean {
    if (this.game.time - this.dialogueAt < 0.5) return this.dialogueCache;
    this.dialogueAt = this.game.time;
    try { const d = (this.game as any).dialogue?.debug?.(); this.dialogueCache = d?.playing === true || d?.active === true; }
    catch { this.dialogueCache = false; }
    return this.dialogueCache;
  }

  /** True when the source sits on the player's ride (or the player, if the ride has no position). */
  private nearRide(x: number, y: number, z: number): boolean {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    const rp = ride?.position;
    if (rp && typeof rp.x === 'number') {
      const dx = x - rp.x, dy = y - rp.y, dz = z - rp.z;
      if (dx * dx + dy * dy + dz * dz <= RIDE_M * RIDE_M) return true;
    }
    const pp = this.game.player?.position;
    if (pp) {
      const dx = x - pp.x, dy = y - pp.y, dz = z - pp.z;
      if (dx * dx + dy * dy + dz * dz <= RIDE_M * RIDE_M) return true;
    }
    return false;
  }

  /** Next state for a distance, keeping the current state inside the hysteresis band. */
  private nextState(state: number, d: number): number {
    if (state === SILENT) {
      if (d <= DUCK_M - HYST_M) return FULL;
      if (d <= SILENT_M - HYST_M) return DUCKED;
      return SILENT;
    }
    if (state === DUCKED) {
      if (d <= DUCK_M - HYST_M) return FULL;
      if (d > SILENT_M) return SILENT;
      return DUCKED;
    }
    if (d > SILENT_M) return SILENT;
    if (d > DUCK_M) return DUCKED;
    return FULL;
  }

  private makeEntry(kind: Kind, x: number, y: number, z: number, d: number): Entry {
    return { kind, state: d > SILENT_M ? SILENT : d > DUCK_M ? DUCKED : FULL, lastSeen: this.game.time, x, y, z, loop: null };
  }

  private lookup(kind: Kind, src: string | AudioBuffer, pos: { x: number; y: number; z: number }, d: number): Entry {
    const key = (typeof src === 'string' ? this.srcId(src) : 0) + '|' + kind + '|' + Math.floor(pos.x / CELL) + '|' + Math.floor(pos.z / CELL);
    let e = this.entries.get(key);
    if (!e) {
      e = this.makeEntry(kind, pos.x, pos.y, pos.z, d);
      if (this.entries.size >= MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(key, e);
    }
    e.lastSeen = this.game.time; e.x = pos.x; e.y = pos.y; e.z = pos.z;
    return e;
  }

  private gatePlay(prev: (src: string | AudioBuffer, o?: PlayOpts) => boolean, src: string | AudioBuffer, o: PlayOpts): boolean {
    if (this.disposed) return prev(src, o);
    const pos = o.position;
    if (!pos || o.bus === 'music') return prev(src, o);
    if (typeof src === 'string' && PROTECTED.test(src)) return prev(src, o);
    if (this.dialogueActive()) return prev(src, o);
    if (this.nearRide(pos.x, pos.y, pos.z)) return prev(src, o);
    const cam = this.game.gfx.camera.position;
    const dx = pos.x - cam.x, dy = pos.y - cam.y, dz = pos.z - cam.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const kind: Kind = o.bus === 'ambience' || (typeof src === 'string' && AMBIENT.test(src)) ? 'ambient' : 'sfx';
    const e = this.lookup(kind, src, pos, d);
    const next = this.nextState(e.state, d);
    if (next !== e.state) { if (next === FULL) this.restored++; if (next === SILENT) this.silenced++; e.state = next; }
    this.checked++;
    if (e.state === SILENT) { this.dropped++; return false; }
    if (e.state === DUCKED) {
      this.ducked++;
      return prev(src, { ...o, volume: (o.volume ?? 1) * DUCK_K, lowpass: Math.min(o.lowpass ?? DUCK_LP, DUCK_LP) });
    }
    this.passed++;
    return prev(src, o);
  }

  private wrapLoop(prev: (src: string | AudioBuffer, o?: LoopOpts) => LoopHandle, src: string | AudioBuffer, o: LoopOpts): LoopHandle {
    if (this.disposed || !o.position) return prev(src, o);
    if (typeof src === 'string' && PROTECTED.test(src)) return prev(src, o);
    if (o.bus !== 'ambience' && !(typeof src === 'string' && AMBIENT.test(src))) return prev(src, o);
    const handle = prev(src, o);
    if (!handle || !handle.alive) return handle;
    const cam = this.game.gfx.camera.position;
    const d = Math.sqrt((o.position.x - cam.x) ** 2 + (o.position.y - cam.y) ** 2 + (o.position.z - cam.z) ** 2);
    const e = this.lookup('loop', src, o.position, d);
    const tracked: TrackedLoop = { handle, baseVol: o.volume ?? 1, baseFilter: o.filter, dead: false };
    e.loop = tracked;
    const self = this;
    const proxy: LoopHandle = {
      get alive() { return !tracked.dead && handle.alive; },
      setVolume(v: number, tau?: number) {
        tracked.baseVol = v;
        if (e.state === SILENT) handle.setVolume(0, tau);
        else if (e.state === DUCKED) handle.setVolume(v * DUCK_K, tau);
        else handle.setVolume(v, tau);
      },
      setRate(r: number, tau?: number) { handle.setRate(r, tau); },
      setPosition(p) { self.moveLoop(e, p.x, p.y, p.z); },
      setPositionXYZ(x: number, y: number, z: number) { self.moveLoop(e, x, y, z); },
      setFilter(hz: number, tau?: number) {
        tracked.baseFilter = hz;
        if (e.state === DUCKED) handle.setFilter(Math.min(hz, DUCK_LP), tau);
        else handle.setFilter(hz, tau);
      },
      stop() { tracked.dead = true; handle.stop(); }, // the 1 Hz scan prunes dead entries
    };
    // Initial state: only mute now if already far; setVolume(0) is a no-op gain, never stops the loop.
    if (e.state === SILENT) handle.setVolume(0, 0.1);
    else if (e.state === DUCKED) handle.setVolume((o.volume ?? 1) * DUCK_K, 0.1);
    return proxy;
  }

  private moveLoop(e: Entry, x: number, y: number, z: number) {
    if (e.loop?.dead) return;
    e.x = x; e.y = y; e.z = z; e.lastSeen = this.game.time;
    const cam = this.game.gfx.camera.position;
    const d = Math.sqrt((x - cam.x) ** 2 + (y - cam.y) ** 2 + (z - cam.z) ** 2);
    const next = this.nextState(e.state, d);
    if (next !== e.state) {
      if (next === FULL) this.restored++;
      if (next === SILENT) this.silenced++;
      e.state = next;
      this.applyLoop(e);
    }
  }

  private applyLoop(e: Entry) {
    const t = e.loop;
    if (!t || t.dead || !t.handle.alive) return;
    if (e.state === SILENT) t.handle.setVolume(0, 0.1);
    else if (e.state === DUCKED) {
      t.handle.setVolume(t.baseVol * DUCK_K, 0.1);
      if (t.baseFilter !== undefined) t.handle.setFilter(Math.min(t.baseFilter, DUCK_LP), 0.1);
    } else {
      t.handle.setVolume(t.baseVol, 0.1);
      if (t.baseFilter !== undefined) t.handle.setFilter(t.baseFilter, 0.1);
    }
  }

  /** 1 Hz: prune stale one-shot entries, drop dead loops, re-score everything from its last position. */
  private scan() {
    if (!this.entries.size) return;
    const cam = this.game.gfx.camera.position;
    const now = this.game.time;
    for (const [key, e] of this.entries) {
      if (e.loop) {
        if (e.loop.dead || !e.loop.handle.alive) { this.entries.delete(key); continue; }
      } else if (now - e.lastSeen > STALE_S) {
        this.entries.delete(key);
        continue;
      }
      const dx = e.x - cam.x, dy = e.y - cam.y, dz = e.z - cam.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const next = this.nextState(e.state, d);
      if (next !== e.state) {
        if (next === FULL) this.restored++;
        if (next === SILENT) this.silenced++;
        e.state = next;
        if (e.loop) this.applyLoop(e);
      }
    }
  }

  update(dt: number) {
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.install();
    this.scan();
  }

  /** Budget gain for a source at a position: 1 full, DUCK_K ducked, 0 silent. */
  factorAt(x: number, y: number, z: number): number {
    const c = this.game.gfx.camera.position;
    const d = Math.sqrt((x - c.x) ** 2 + (y - c.y) ** 2 + (z - c.z) ** 2);
    return d > SILENT_M ? 0 : d > DUCK_M ? DUCK_K : 1;
  }

  debug() {
    const eng = this.eng();
    let full = 0, ducked = 0, silent = 0, loops = 0;
    for (const e of this.entries.values()) {
      if (e.state === FULL) full++; else if (e.state === DUCKED) ducked++; else silent++;
      if (e.loop && !e.loop.dead) loops++;
    }
    return {
      active: this.installedPlay && this.installedLoop && !this.disposed,
      visible: this.installedPlay && !!eng?.ready,
      installedPlay: this.installedPlay, installedLoop: this.installedLoop, audioReady: !!eng?.ready,
      fullM: FULL_M, duckM: DUCK_M, silentM: SILENT_M, duckK: DUCK_K,
      entries: this.entries.size, full, ducked, silent, loops,
      checked: this.checked, passed: this.passed, duckedPlays: this.ducked, dropped: this.dropped,
      restored: this.restored, silenced: this.silenced,
      dialogueActive: this.dialogueActive(), musicPlaying: !!(this.game as any).music?.playing,
    };
  }

  dispose() {
    this.disposed = true;
    // Hand every tracked loop back its owner's full volume before unwrapping.
    for (const e of this.entries.values()) if (e.loop && !e.loop.dead && e.loop.handle.alive) {
      e.loop.handle.setVolume(e.loop.baseVol, 0.05);
      if (e.loop.baseFilter !== undefined) e.loop.handle.setFilter(e.loop.baseFilter, 0.05);
    }
    const eng = this.eng();
    if (eng?.__hbBudgetPlayWrapped && eng.__hbBudgetPlay) {
      if (eng.play && (eng.play as any).__hbBudgetOwner === this) eng.play = eng.__hbBudgetPlay;
      eng.__hbBudgetPlayWrapped = false; eng.__hbBudgetPlay = undefined;
    }
    if (eng?.__hbBudgetLoopWrapped && eng.__hbBudgetLoop) {
      if (eng.loop && (eng.loop as any).__hbBudgetOwner === this) eng.loop = eng.__hbBudgetLoop;
      eng.__hbBudgetLoopWrapped = false; eng.__hbBudgetLoop = undefined;
    }
    this.installedPlay = false;
    this.installedLoop = false;
    this.entries.clear();
    this.srcIds.clear();
    delete (this.game as any).audioBudgetConsolidated;
  }
}
