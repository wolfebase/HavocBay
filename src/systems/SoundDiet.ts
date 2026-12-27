/**
 * [P20] Sound Diet - far one-shots stay home.
 *
 * No pre-play hook exists on AudioEngine / Synth (verified 2026-12-20):
 * `AudioEngine.play()` is a plain method and the Synth helpers are free
 * functions that build their own nodes. The established precedent in this
 * codebase is AudioDiet, which wraps the *instance* `eng.play` once, guarded
 * by a flag, and chains onto whatever is already there. This system does the
 * same, one layer further out, so it never touches the engine file and never
 * replaces a shared prototype:
 *
 *   - source > 180 m from the camera: skipped (no voice spent at all)
 *   - source > 100 m from the camera: played at 50% gain
 *   - near sounds: passed through untouched
 *
 * Music (`bus: 'music'`) and engine sounds are never touched: engine /
 * horn / siren one-shots are protected by name, engine loops go through
 * `eng.loop()` (not `play()`) and are untouched by construction. Plays with
 * no position have no source distance, so local UI cues (coin, toasts,
 * mission ticks) pass through unchanged.
 *
 * Synth helpers bypass `eng.play` entirely, so they need no gate here:
 * `yelp` already cuts at 90 m, `thump` is already scaled by the caller with
 * distance, and `whoosh` is a local UI cue.
 *
 * Perf: exactly one distance check per `play` call, no per-frame work -
 * `update()` only re-checks the install and samples camera speed at 1 Hz.
 * The far band only mutates the opts object it allocates for halved plays;
 * near / protected plays forward the caller's object as-is.
 */
import type { Game, System } from '../core/Game';
import type { PlayOpts } from '../audio/AudioEngine';

const CUT_M = 180;
const HALVE_M = 100;
const HALVE_K = 0.5;

/** One-shot filenames that are engine / vehicle-life sounds, not "crashes". */
const PROTECTED = /engine|horn|siren|handbrake/i;

interface Eng {
  play: (src: string | AudioBuffer, o?: PlayOpts) => boolean;
  ready?: boolean;
  __hbSoundDietWrapped?: boolean;
  __hbSoundDietPlay?: (src: string | AudioBuffer, o?: PlayOpts) => boolean;
}

export class SoundDiet implements System {
  private installed = false;
  private disposed = false;
  private checked = 0;
  private near = 0;
  private halved = 0;
  private skipped = 0;
  private acc = 0;
  private lastCamX = 0;
  private lastCamZ = 0;
  private camInit = false;
  private cameraSpeed = 0;

  constructor(private game: Game) {
    (game as any).soundDiet = this;
    this.install();
  }

  /** Chain onto the current `eng.play` (AudioDiet's wrapper, if present). */
  private install() {
    if (this.installed || this.disposed) return;
    const eng: Eng | undefined = (this.game as any).audio?.eng;
    if (!eng || eng.__hbSoundDietWrapped) return;
    eng.__hbSoundDietWrapped = true;
    const prev = eng.play.bind(eng);
    eng.__hbSoundDietPlay = prev;
    const self = this;
    eng.play = function (src: string | AudioBuffer, o: PlayOpts = {}): boolean {
      return self.gate(prev, src, o);
    };
    (eng.play as any).__hbSoundDietOwner = this;
    this.installed = true;
  }

  private gate(
    prev: (src: string | AudioBuffer, o?: PlayOpts) => boolean,
    src: string | AudioBuffer,
    o: PlayOpts,
  ): boolean {
    if (this.disposed) return prev(src, o);
    const pos = o.position;
    if (!pos || o.bus === 'music') return prev(src, o);
    if (typeof src === 'string' && PROTECTED.test(src)) return prev(src, o);
    const cam = this.game.gfx.camera.position;
    const dx = pos.x - cam.x, dy = pos.y - cam.y, dz = pos.z - cam.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > CUT_M) {
      this.skipped++;
      return false;
    }
    this.checked++;
    if (d > HALVE_M) {
      this.halved++;
      return prev(src, { ...o, volume: (o.volume ?? 1) * HALVE_K });
    }
    this.near++;
    return prev(src, o);
  }

  /** Distance factor for a source (0 = skip, 0.5 = halved, 1 = untouched). */
  factorAt(x: number, y: number, z: number): number {
    const cam = this.game.gfx.camera.position;
    const dx = x - cam.x, dy = y - cam.y, dz = z - cam.z;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d > CUT_M) return 0;
    if (d > HALVE_M) return HALVE_K;
    return 1;
  }

  update(dt: number) {
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.install();
    const cam = this.game.gfx.camera.position;
    if (this.camInit) {
      const dx = cam.x - this.lastCamX, dz = cam.z - this.lastCamZ;
      this.cameraSpeed = Math.sqrt(dx * dx + dz * dz); // metres per second
    }
    this.camInit = true;
    this.lastCamX = cam.x;
    this.lastCamZ = cam.z;
  }

  debug() {
    const eng: Eng | undefined = (this.game as any).audio?.eng;
    return {
      active: this.installed && !this.disposed,
      visible: this.installed,
      hooked: this.installed,
      audioReady: !!eng?.ready,
      cutM: CUT_M,
      halveM: HALVE_M,
      checked: this.checked,
      near: this.near,
      halved: this.halved,
      skipped: this.skipped,
      cameraSpeed: +this.cameraSpeed.toFixed(1),
    };
  }

  dispose() {
    this.disposed = true;
    const eng: Eng | undefined = (this.game as any).audio?.eng;
    if (eng && eng.__hbSoundDietWrapped && eng.__hbSoundDietPlay) {
      // Only restore if nobody chained a newer wrapper on top of ours.
      if (eng.play && (eng.play as any).__hbSoundDietOwner === this) {
        eng.play = eng.__hbSoundDietPlay;
      }
      eng.__hbSoundDietWrapped = false;
      eng.__hbSoundDietPlay = undefined;
    }
    this.installed = false;
    delete (this.game as any).soundDiet;
  }
}
