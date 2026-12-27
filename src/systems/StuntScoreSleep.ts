/**
 * S1262 - Stunt Score Sleep: far near-miss scans nap, live combos stay hot.
 *
 * Reality check (src/systems/Stunts.ts):
 *  - update() returns early when the player has no vehicle (Stunts.ts:861),
 *    resetting airTime / driftTime / pendingNear, and only then calls
 *    trackNearMisses(pv, sp) (Stunts.ts:928). Airtime, drift, flips and
 *    top-speed are all scored inside that driving-only section, so gating
 *    ONLY trackNearMisses can never pause airtime or drift detection.
 *  - trackNearMisses itself is the all-vehicle scan: it loops game.vehicles
 *    every frame, keeps a per-vehicle cooldown Map and a pendingNear
 *    confirm list, and only scores a NEAR MISS after the other car clears
 *    6.5 m (Stunts.ts:931-951). That loop is what this diet sleeps.
 *  - Stunts has no debug() and no public pause switch, so the gate is one
 *    read of (game as any).stuntScoreSleep?.nearMissPaused at the top of
 *    trackNearMisses. This file owns the flag; Stunts owns all scoring.
 *
 * Behaviour:
 *  - 1 Hz scan (R14): when the player is on foot and the camera is beyond
 *    250 m from the nearest moving vehicle, nearMissPaused goes true.
 *    Inside 240 m it goes false again (10 m hysteresis, no flapping).
 *  - Entering a vehicle resumes immediately: update() checks
 *    game.player.vehicle every frame and clears the flag at once, without
 *    waiting for the next 1 Hz scan.
 *  - No pop-in on resume: Stunts clears pendingNear whenever the player
 *    is on foot, so the first scan after hopping in only arms fresh
 *    pendingNear confirmations (1.2 s, as normal) - nothing is scored
 *    from a pass that happened while asleep.
 *
 * Perf: one cached nearest-moving-vehicle distance, refreshed only on the
 * 1 Hz scan; the per-frame path is a single vehicle-null check. No
 * allocations, no scene objects, no lights, no materials. World-wide, so
 * no static anchor (same shape as BoatWakeSleepDiet / FarBlipSleep).
 */
import type { Game, System } from '../core/Game';

const SLEEP_M = 250; // beyond this from nearest moving vehicle: nap
const WAKE_M = 240; // inside this: wake (10 m hysteresis)
const SLEEP_D2 = SLEEP_M * SLEEP_M;
const WAKE_D2 = WAKE_M * WAKE_M;
const MOVING_MIN = 4; // |speed| >= 4 matches Stunts' own moving test
const SCAN_S = 1; // 1 Hz decision pass
const RESUME_HINT_S = 2; // brief "scan hot" HUD line after a wake

export class StuntScoreSleep implements System {
  /** Read by Stunts.trackNearMisses; true = skip the all-vehicle scan. */
  nearMissPaused = false;
  private disposed = false;
  private acc = 0;
  private scans = 0;
  private sleepCount = 0;
  private wakeCount = 0;
  private nearestDist = Infinity; // cached from the last 1 Hz scan
  private movingCount = 0;
  private stuntsPresent = false;
  private resumeUntil = -1; // game.time until the resume hint shows
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).stuntScoreSleep = this;
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 15px Rajdhani,sans-serif;color:#9ad8ff;text-shadow:0 2px 5px #000;pointer-events:none;text-align:center;display:none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is feedback only; the flag still works without it */ }
  }

  /** True while the near-miss scan is napping. Airtime/drift never sleep. */
  isPaused(): boolean { return this.nearMissPaused; }
  /** Cached distance (m) from camera to nearest moving vehicle; -1 if none scanned. */
  nearestMovingDistance(): number { return Number.isFinite(this.nearestDist) ? this.nearestDist : -1; }
  busy(): boolean { return false; }

  update(dt: number) {
    if (this.disposed) return;
    // Resume immediately on entering a vehicle: a single null check, no
    // scan, no allocation. (Stunts runs earlier in the system list, so
    // the earliest a fresh pass can score is the following frame - same
    // as a normal first frame in a car, no pop-in either way.)
    if (this.nearMissPaused && this.game.player?.vehicle) this.setPaused(false, true);
    this.acc += dt;
    if (this.acc < SCAN_S) { this.refreshHud(); return; }
    this.acc = 0;
    try { this.scan(); } catch { /* a diet must never break Stunts */ }
    this.refreshHud();
  }

  /** 1 Hz pass: one sweep of game.vehicles, one cached distance. */
  private scan() {
    this.scans++;
    this.stuntsPresent = !!(this.game as any).stunts;
    if (this.game.player?.vehicle) { if (this.nearMissPaused) this.setPaused(false, true); return; }
    const cam = this.game.gfx?.camera?.position ?? this.game.player?.position;
    if (!cam) return;
    const cx = cam.x, cz = cam.z;
    let best = Infinity;
    let moving = 0;
    for (const v of this.game.vehicles ?? []) {
      if (!v || v.destroyed || !v.driver || Math.abs(v.speed) < MOVING_MIN) continue;
      if (!Number.isFinite(v.position.x) || !Number.isFinite(v.position.z)) continue;
      moving++;
      const dx = v.position.x - cx, dz = v.position.z - cz;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    this.movingCount = moving;
    this.nearestDist = Math.sqrt(best); // Infinity when no moving vehicle: far = nap
    if (!this.nearMissPaused && best > SLEEP_D2) this.setPaused(true, false);
    else if (this.nearMissPaused && best <= WAKE_D2) this.setPaused(false, true);
    // Inside the 240-250 m band the cached state is kept: no flapping.
  }

  private setPaused(paused: boolean, resumed: boolean) {
    if (this.nearMissPaused === paused) return;
    this.nearMissPaused = paused;
    if (paused) this.sleepCount++;
    else if (resumed) { this.wakeCount++; this.resumeUntil = this.game.time + RESUME_HINT_S; }
  }

  private refreshHud() {
    let s = '';
    if (this.nearMissPaused) {
      s = 'STUNT SCAN SLEEPING - near-miss nap, air and drift still live';
    } else if (this.game.time < this.resumeUntil) {
      s = 'STUNT SCAN HOT - near-miss combos live again';
    }
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return {
      active: !this.disposed,
      visible: !this.disposed,
      paused: this.nearMissPaused,
      nearMissPaused: this.nearMissPaused,
      airtimePaused: false, // never: airtime/drift detection is untouched
      driftPaused: false,
      inVehicle: !!this.game.player?.vehicle,
      nearestDist: Number.isFinite(this.nearestDist) ? +this.nearestDist.toFixed(1) : -1,
      movingVehicles: this.movingCount,
      sleepM: SLEEP_M,
      wakeM: WAKE_M,
      scans: this.scans,
      sleeps: this.sleepCount,
      wakes: this.wakeCount,
      stuntsPresent: this.stuntsPresent,
      hudVisible: this.hud ? this.hud.style.display !== 'none' : false,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.nearMissPaused = false; // never leave Stunts asleep after streaming out
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).stuntScoreSleep;
  }
}
