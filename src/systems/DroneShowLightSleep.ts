import type { Game, System } from '../core/Game';

/**
 * S1263 [P] Drone Show Light Sleep - far shows hold their pattern, drones still fly.
 *
 * Builds on src/world/DroneShow.ts (verified first, not duplicated):
 *   - DroneShow.setLightSleep(on) / isLightSleeping() freezes ONLY its 12 s
 *     pattern cycle and per-drone light-colour sync. Its flight loop
 *     (positions, wobble, ring spin) runs untouched, and its colour clock
 *     stops with the cycle, so waking resumes the exact frozen colours.
 *   - DroneShow.centre is the show's (x, z); debug() reports active/visible.
 *   - This system never writes a position, colour or formation itself.
 *
 * 1 Hz decision pass only. A show sleeps when the CAMERA is beyond 400 m
 * from its centre and wakes when inside 350 m (50 m hysteresis band:
 * keep the current state). The PLAYER is never protected by camera
 * distance alone - a show the player is within 60 m of never sleeps, even
 * if the camera is far (e.g. a chase cam). Frozen shows are stored by
 * identity in `frozen`, so a vanished / streamed-out show is woken by
 * its own stored reference before the set is cleared.
 *
 * Perf: one cached show reference, one 1 Hz scan, no per-frame allocation,
 * early return when no show is live. World-wide logic with a single show
 * anchor (260, 760, r 650) so phones stay loaded for the whole 400 m
 * freeze band. A diet must never break the city: the scan is guarded.
 */

const SCAN_S = 1;
const SLEEP_R = 400;
const WAKE_R = 350; // SLEEP_R - 50 m hysteresis
const PROTECT_R = 60; // player within this: never sleep
const SLEEP_R2 = SLEEP_R * SLEEP_R;
const WAKE_R2 = WAKE_R * WAKE_R;
const PROTECT_R2 = PROTECT_R * PROTECT_R;

interface DroneShowLike {
  centre?: { x: number; z: number };
  setLightSleep?: (on: boolean) => void;
  isLightSleeping?: () => boolean;
  debug?: () => { active?: boolean; visible?: boolean };
}

export class DroneShowLightSleep implements System {
  static anchor = { x: 260, z: 760, r: 650 };

  private disposed = false;
  private scanAcc = 0;
  private show: DroneShowLike | null = null;
  private frozen = new Set<DroneShowLike>();
  private scans = 0;
  private transitions = 0;
  private sleeping = false;
  private showLive = false;
  private lastCamDist = -1;
  private lastPlayerDist = -1;
  private lastDecision = 'none';

  constructor(private game: Game) {
    (game as any).droneShowLightSleep = this;
  }

  update(dt: number): void {
    if (this.disposed) return;
    // Cheap live check between scans: no show instance at all means
    // nothing can sleep, and a stale frozen entry must still be woken.
    if (!this.show && this.frozen.size === 0) {
      const found = this.resolveShow();
      if (!found) return;
    }
    this.scanAcc += dt;
    if (this.scanAcc < SCAN_S) return;
    this.scanAcc = 0;
    try {
      this.scan();
    } catch {
      // Leave the show exactly as it was; next scan gets a fresh try.
    }
  }

  private resolveShow(): DroneShowLike | null {
    const candidate = ((this.game as any).droneShow ??
      this.game.feature<DroneShowLike>('DroneShow')) as DroneShowLike | undefined;
    this.show = candidate ?? null;
    return this.show;
  }

  private isLive(show: DroneShowLike): boolean {
    if (typeof show.debug !== 'function') return false;
    try {
      const d = show.debug();
      return d?.active === true && d?.visible === true;
    } catch {
      return false;
    }
  }

  private apply(show: DroneShowLike, on: boolean): void {
    if (typeof show.setLightSleep !== 'function') return;
    try {
      show.setLightSleep(on);
    } catch {
      return;
    }
    this.transitions++;
    if (on) {
      this.frozen.add(show);
      this.sleeping = true;
      this.lastDecision = 'sleep';
    } else {
      this.frozen.delete(show);
      if (this.frozen.size === 0) this.sleeping = false;
      this.lastDecision = 'wake';
    }
  }

  private wakeOne(show: DroneShowLike): void {
    if (typeof show.setLightSleep === 'function') {
      try { show.setLightSleep(false); } catch { /* already gone */ }
    }
    this.frozen.delete(show);
    if (this.frozen.size === 0) this.sleeping = false;
  }

  private wakeAll(): void {
    // Wake by stored identity, not by the current lookup: the show may
    // have been streamed out, and its flag must not survive teardown.
    for (const show of this.frozen) {
      if (typeof show.setLightSleep === 'function') {
        try { show.setLightSleep(false); } catch { /* already gone */ }
      }
    }
    this.frozen.clear();
    this.sleeping = false;
  }

  private scan(): void {
    const prev = this.show;
    const show = this.resolveShow();
    if (prev && show && prev !== show && this.frozen.has(prev)) this.wakeOne(prev);
    if (!show) {
      if (this.frozen.size > 0) this.wakeAll();
      this.showLive = false;
      this.lastDecision = 'no-show';
      return;
    }
    this.showLive = this.isLive(show);
    if (!this.showLive) {
      // Show off / out of its window: never leave lights frozen behind.
      if (this.frozen.has(show)) this.apply(show, false);
      else if (this.frozen.size > 0) this.wakeAll();
      this.showLive = false;
      this.lastDecision = 'not-live';
      return;
    }
    const centre = show.centre ?? { x: 260, z: 760 };
    const cam = this.game.gfx?.camera?.position;
    const player = this.game.player?.position;
    if (!cam || !player) return;

    const dcx = cam.x - centre.x;
    const dcz = cam.z - centre.z;
    const camD2 = dcx * dcx + dcz * dcz;
    const dpx = player.x - centre.x;
    const dpz = player.z - centre.z;
    const playerD2 = dpx * dpx + dpz * dpz;
    this.lastCamDist = Math.sqrt(camD2);
    this.lastPlayerDist = Math.sqrt(playerD2);

    const isFrozen = this.frozen.has(show);
    if (playerD2 <= PROTECT_R2) {
      if (isFrozen) this.apply(show, false);
      else this.lastDecision = 'protected';
    } else if (camD2 > SLEEP_R2) {
      if (!isFrozen) this.apply(show, true);
    } else if (camD2 < WAKE_R2) {
      if (isFrozen) this.apply(show, false);
    } else {
      // Hysteresis band: keep whatever state the last scan decided.
      this.lastDecision = isFrozen ? 'hold-sleep' : 'hold-awake';
    }
    this.scans++;
  }

  busy(): boolean { return this.sleeping; }

  debug() {
    return {
      active: !this.disposed,
      visible: this.showLive || this.sleeping,
      sleeping: this.sleeping,
      frozen: this.frozen.size,
      showLive: this.showLive,
      hasShow: this.show !== null,
      camDist: this.lastCamDist < 0 ? -1 : +this.lastCamDist.toFixed(1),
      playerDist: this.lastPlayerDist < 0 ? -1 : +this.lastPlayerDist.toFixed(1),
      decision: this.lastDecision,
      scans: this.scans,
      transitions: this.transitions,
      sleepRadius: SLEEP_R,
      wakeRadius: WAKE_R,
      hysteresis: SLEEP_R - WAKE_R,
      protectRadius: PROTECT_R,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.wakeAll();
    this.show = null;
    this.showLive = false;
    this.scanAcc = 0;
    delete (this.game as any).droneShowLightSleep;
  }
}
