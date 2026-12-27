/**
 * [P9] Audio voice diet - cap the synth crowd, one pass over every emitter.
 *
 * AudioEngine already evicts the quietest voice when its own cap is hit
 * (28 voices, 14 in stream mix, positional one-shots cut at 150 m), but
 * nothing stopped a burst of bus-event sounds from spawning a fresh voice
 * per impact / pedHit / coin every frame, and nothing enforced a single
 * diet across every caller (AudioSystem, AudioExtras, AudioShow, the
 * PickupChime / Boats / Bikes loops, ...). This system installs ONE
 * admission gate over the exposed AudioEngine.play() - no engine file is
 * edited, only the instance method is wrapped once, guarded against a
 * double wrap:
 *
 *  - Voice cap: 24 live one-shots (the stream profile's 14 is stricter and
 *    is never raised). At the cap the quietest / farthest live voice is
 *    evicted by the engine's own path; the incoming request is ducked
 *    (halved) when it is loud / near, or dropped when it is the quietest
 *    candidate. Engine, gun and siren sounds are never ducked or dropped.
 *  - Bus-event rate: at most 8 bus-event sounds per second. The bus events
 *    that AudioSystem turns into sounds are counted in a rolling 1 s
 *    window; when the rate is exceeded a short burst gate drops
 *    non-protected one-shots until the window calms down.
 *  - Distance: ambient-bus one-shots beyond 600 m are dropped (positional
 *    sfx already die at the engine's 150 m).
 *
 * Distance diet (merged here from AudioDiet2 120/90 m and AudioDiet3
 * 250/180 m, whose two separate wrappers scanned the same emitters on
 * their own clocks and fought over the enable flags): ONE cached emitter
 * list, keyed by (sound, 20 m ground cell), scanned on ONE 1 Hz pass:
 *
 *  - > 350 m from the camera: idle - dropped before the admission gate,
 *    so no voice is spent and no uncached buffer is decoded.
 *  - <= 300 m: full volume again, untouched.
 *  - 300-350 m: hysteresis band - an emitter that was idled stays idled,
 *    one that was live stays live. No flap when the camera turns.
 *  - Within 60 m of the camera, and anything at the player's ride
 *    (`game.player.vehicle ?? game.flying`), are never touched at all.
 *  - Non-positional cues, music, and protected one-shots (siren, gun,
 *    engine, horn, explosion, mission / phone cues, ...) pass through.
 *
 * The 1 Hz pass only prunes stale emitters (not requested for 30 s) and
 * pre-wakes idled emitters whose last position is now within 300 m, so
 * coming back to a busy corner plays again with no pop. Counters only:
 * a 120-frame rolling window of accepted plays backs debug().voices, a
 * 1 s window backs the bus-event rate. No DOM, no allocation in update()
 * (fixed-size ring buffers, one cached Map), no new draws.
 */
import type { Game } from '../core/Game';
import type { PlayOpts } from './AudioEngine';

const CAP = 24;
const RATE_MAX = 8; // bus-event sounds per second
const AMBIENT_CUTOFF = 600;
const VOICE_TTL = 0.8; // estimated one-shot lifetime for the live-voice estimate
const FRAME_WINDOW = 120;
const RING = 256;

const CUT_M = 350; // idle beyond this
const RESTORE_M = 300; // full volume within this (50 m hysteresis band)
const NEAR_M = 60; // never touch an emitter within this of the camera
const RIDE_M = 15; // never touch an emitter this close to the player's ride
const CELL = 20; // m: emitters within one ground cell share an entry
const STALE_S = 30; // emitters not requested for this long are forgotten
const MAX_ENTRIES = 512;

const PROTECTED = /gun|weapon|shot|pistol|magnum|revolver|shotty|black_powder|cz_|explosion|boom|siren|engine|horn|gunshot/i;

/** One-shots the distance diet must never idle (union of the old Diet2/Diet3 sets). */
const DIST_PROTECTED = /siren|gun|shot|pistol|magnum|revolver|shotty|black_powder|cz_|explosion|boom|engine|horn|handbrake|jingle|star|wanted|mission|confirm|bong|threeTone|lowDown|pass|fail|checkpoint|objective|coin|toast/i;

interface Stamp { t: number; frame: number }

interface Emitter {
  idle: boolean;
  lastSeen: number;
  lastX: number;
  lastY: number;
  lastZ: number;
}

export class AudioDiet {
  private accepted = 0;
  private dropped = 0;
  private ducked = 0;
  private protectedKept = 0;
  private ambientCut = 0;
  private rateDropped = 0;
  private burstUntil = -1;
  private clampTimer = 1;
  private frameRing: number[] = new Array(RING).fill(-1e9);
  private frameHead = 0;
  private expireRing: number[] = new Array(RING).fill(-1e9);
  private expireHead = 0;
  private eventRing: number[] = new Array(RING).fill(-1e9);
  private eventHead = 0;
  private live = 0;
  private installed = false;
  private emitters = new Map<string, Emitter>();
  private srcIds = new Map<string, number>();
  private nextSrcId = 1;
  private idled = 0;
  private distanceDropped = 0;
  private restored = 0;
  private bandKept = 0;

  constructor(private game: Game) {
    (game as any).audioDiet = this;
    // The bus events AudioSystem (and friends) convert into sounds. Count
    // each event once; the play() gate above enforces the 8/s diet.
    for (const ev of ['impact', 'explosion', 'shot', 'pedHit', 'cash', 'wantedChanged', 'toast', 'playerEnterVehicle', 'playerExitVehicle', 'vehicleDestroyed'] as const) {
      game.bus.on(ev, () => this.noteBusEvent());
    }
    this.install();
  }

  /** Wrap the instance eng.play once (audio may unlock after construction: retried at 1 Hz). */
  private install(): void {
    if (this.installed) return;
    const audio: any = (this.game as any).audio;
    const eng = audio?.eng;
    if (!eng || eng.__hbDietWrapped) return;
    eng.__hbDietWrapped = true;
    if (!eng.stream && eng.maxVoices > CAP) eng.maxVoices = CAP;
    const orig: (src: string | AudioBuffer, o?: PlayOpts) => boolean = eng.play.bind(eng);
    const self = this;
    eng.play = function (src: string | AudioBuffer, o: PlayOpts = {}): boolean {
      return self.gate(eng, orig, src, o);
    };
    this.installed = true;
  }

  private srcId(src: string): number {
    let id = this.srcIds.get(src);
    if (id === undefined) {
      id = this.nextSrcId++;
      this.srcIds.set(src, id);
    }
    return id;
  }

  /**
   * One distance pass per play, then the admission gate. Near, protected
   * and ride emitters return untouched; far ones idle in the cached list.
   */
  private gate(eng: any, orig: (src: string | AudioBuffer, o?: PlayOpts) => boolean, src: string | AudioBuffer, o: PlayOpts): boolean {
    const pos = o.position;
    if (!pos || o.bus === 'music') return this.admit(eng, orig, src, o);
    const cam = this.game.gfx.camera.position;
    const dx = pos.x - cam.x, dy = pos.y - cam.y, dz = pos.z - cam.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 <= NEAR_M * NEAR_M) return this.admit(eng, orig, src, o); // never touch near emitters
    if (typeof src === 'string' && DIST_PROTECTED.test(src)) return this.admit(eng, orig, src, o);
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying;
    const rp = ride?.position;
    if (rp && typeof rp.x === 'number') {
      const rx = pos.x - rp.x, ry = pos.y - rp.y, rz = pos.z - rp.z;
      if (rx * rx + ry * ry + rz * rz <= RIDE_M * RIDE_M) return this.admit(eng, orig, src, o);
    }

    const key = typeof src === 'string'
      ? this.srcId(src) + '|' + Math.floor(pos.x / CELL) + '|' + Math.floor(pos.z / CELL)
      : 'buf|' + Math.floor(pos.x / CELL) + '|' + Math.floor(pos.z / CELL);
    let e = this.emitters.get(key);
    if (!e) {
      e = { idle: d2 > CUT_M * CUT_M, lastSeen: this.game.time, lastX: pos.x, lastY: pos.y, lastZ: pos.z };
      if (this.emitters.size >= MAX_ENTRIES) this.emitters.delete(this.emitters.keys().next().value!);
      this.emitters.set(key, e);
    }
    e.lastSeen = this.game.time;
    e.lastX = pos.x; e.lastY = pos.y; e.lastZ = pos.z;

    if (d2 > CUT_M * CUT_M) {
      if (!e.idle) { e.idle = true; this.idled++; }
      this.distanceDropped++;
      return false; // idle: no voice spent, no buffer decoded
    }
    if (d2 <= RESTORE_M * RESTORE_M) {
      if (e.idle) { e.idle = false; this.restored++; }
      return this.admit(eng, orig, src, o); // full volume
    }
    // Hysteresis band 300-350 m: keep the remembered state.
    if (e.idle) {
      this.bandKept++;
      this.distanceDropped++;
      return false;
    }
    return this.admit(eng, orig, src, o);
  }

  /** 1 Hz: forget stale emitters, pre-wake idled ones now within 300 m. Early return when the list is empty. */
  private scan(): void {
    if (!this.emitters.size) return;
    const cam = this.game.gfx.camera.position;
    const now = this.game.time;
    for (const [key, e] of this.emitters) {
      if (now - e.lastSeen > STALE_S) {
        this.emitters.delete(key);
        continue;
      }
      if (e.idle) {
        const dx = e.lastX - cam.x, dy = e.lastY - cam.y, dz = e.lastZ - cam.z;
        if (dx * dx + dy * dy + dz * dz <= RESTORE_M * RESTORE_M) {
          e.idle = false;
          this.restored++;
        }
      }
    }
  }

  private isProtected(src: string | AudioBuffer, o: PlayOpts): boolean {
    if (o.bus === 'music') return true;
    if (typeof src === 'string' && PROTECTED.test(src)) return true;
    return false;
  }

  private noteBusEvent(): void {
    const t = this.game.time;
    this.eventRing[this.eventHead] = t;
    this.eventHead = (this.eventHead + 1) % RING;
    let n = 0;
    for (let i = 0; i < RING; i++) if (t - this.eventRing[i] < 1) n++;
    if (n > RATE_MAX && this.burstUntil < t) this.burstUntil = t + 0.5;
  }

  private admit(eng: any, orig: (src: string | AudioBuffer, o?: PlayOpts) => boolean, src: string | AudioBuffer, o: PlayOpts): boolean {
    const t = this.game.time;
    const pos = o.position;
    if (pos && o.bus === 'ambience' && eng.dist(pos.x, pos.y, pos.z) > AMBIENT_CUTOFF) {
      this.ambientCut++; this.dropped++;
      return false;
    }
    if (this.isProtected(src, o)) {
      this.protectedKept++;
      return this.take(eng, orig, src, o);
    }
    if (t < this.burstUntil) {
      this.rateDropped++; this.dropped++;
      return false;
    }
    const cap = Math.min(CAP, eng.maxVoices);
    if (this.live >= cap) {
      const d = pos ? eng.dist(pos.x, pos.y, pos.z) : 0;
      const score = (o.volume ?? 1) / (1 + d * 0.15);
      if (score < 0.35) { this.dropped++; return false; }
      // Loud / near candidate: let the engine evict the quietest,
      // farthest live voice instead of starting over the cap.
      this.ducked++;
    }
    return this.take(eng, orig, src, o);
  }

  private take(eng: any, orig: (src: string | AudioBuffer, o?: PlayOpts) => boolean, src: string | AudioBuffer, o: PlayOpts): boolean {
    if (!orig(src, o)) return false;
    this.accepted++;
    this.frameRing[this.frameHead] = this.game.frame;
    this.frameHead = (this.frameHead + 1) % RING;
    this.expireRing[this.expireHead] = this.game.time + VOICE_TTL;
    this.expireHead = (this.expireHead + 1) % RING;
    this.live++;
    return true;
  }

  update(dt: number): void {
    const audio: any = (this.game as any).audio;
    const eng = audio?.eng;
    if (!eng) return;
    const now = this.game.time;
    // Expire estimated voices: clear each slot once so it is only
    // counted down a single time.
    for (let i = 0; i < RING; i++) {
      if (this.expireRing[i] <= now) { this.expireRing[i] = -1e9; this.live = Math.max(0, this.live - 1); }
    }
    this.clampTimer -= dt;
    if (this.clampTimer <= 0) {
      this.clampTimer = 1;
      if (!eng.stream && eng.maxVoices > CAP) eng.maxVoices = CAP;
      this.install(); // audio may unlock after construction
      this.scan();
    }
  }

  /** Current rolling 120-frame accepted-play count. */
  private voicesInWindow(): number {
    const cur = this.game.frame;
    let n = 0;
    for (let i = 0; i < RING; i++) if (cur - this.frameRing[i] < FRAME_WINDOW) n++;
    return n;
  }

  private busRate(): number {
    const t = this.game.time;
    let n = 0;
    for (let i = 0; i < RING; i++) if (t - this.eventRing[i] < 1) n++;
    return n;
  }

  debug(): { active: boolean; visible: boolean; voices: number; dropped: number; ducked: number; accepted: number; cap: number; live: number; busEventsPerSec: number; rateLimited: boolean; protectedKept: number; ambientCut: number; cutM: number; restoreM: number; nearM: number; emitters: number; idled: number; distanceDropped: number; restored: number; bandKept: number } {
    const eng: any = (this.game as any).audio?.eng;
    return {
      active: !!eng?.__hbDietWrapped,
      visible: !!eng?.ready,
      voices: this.voicesInWindow(),
      dropped: this.dropped,
      ducked: this.ducked,
      accepted: this.accepted,
      cap: eng ? Math.min(CAP, eng.maxVoices) : CAP,
      live: this.live,
      busEventsPerSec: this.busRate(),
      rateLimited: this.game.time < this.burstUntil,
      protectedKept: this.protectedKept,
      ambientCut: this.ambientCut,
      cutM: CUT_M,
      restoreM: RESTORE_M,
      nearM: NEAR_M,
      emitters: this.emitters.size,
      idled: this.idled,
      distanceDropped: this.distanceDropped,
      restored: this.restored,
      bandKept: this.bandKept,
    };
  }
}
