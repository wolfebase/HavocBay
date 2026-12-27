import type { Game, System } from '../core/Game';
import type { Act, Ped, PedState } from '../ai/PedTypes';

/**
 * S1582 Ped Consolidation, completed by S2636 - one ped pass, no diet
 * fights. This is now the ONLY far-ped scan: the delegating shells
 * PedFarDiet, PedFarDiet3 and PedWalkFarDiet were never registered in
 * Game.ts (grep-verified) and their files have been deleted, so no
 * second scan of the ped list exists. One cached ped list, one 1 Hz
 * pass, one rule for every person - the nearest (tightest) rule wins:
 * the hold / walk freeze / animation skip all come from this one
 * 350 m in / 300 m out band, and a mixer already at 0 or 0.5 belongs
 * to a nearer system (PedCullConsolidated) and is never claimed here.
 * Holds are re-planted only when their timer has actually decayed
 * (writes only on change), entries are stamped with the pass that
 * last saw them so peds dropped from the list are restored and
 * forgotten, and scratch is module-level / stack locals only: no
 * allocations and no scene.traverse in the pass.
 *
 *   > 350 m from the camera : thinned - walkers stand still, idle-crowd
 *                             behaviour timers are parked, animation runs
 *                             at half speed, and the refresh of each hold is
 *                             staggered over four passes by ped phase
 *   <= 300 m                : full walk and animation again
 *   within 60 m of the camera OR the player: never touched, no hysteresis
 *   the player's ride (game.player.vehicle ?? game.flying): never touched
 *   a ped the player is facing (within ~53 degrees of the player's facing,
 *   or the ride's yaw while driving): never thinned, and restored at
 *   once if a turn brings one into the facing cone
 *
 * 350/300 is the widest hysteresis of the old diets (120/90,
 * 150/110, 180/130, 200/150), so inside 300 m every ped walks in full.
 * Nobody is hidden: a thinned ped stays on the far LOD tier
 * (model.lodFixed = 2) and is put back exactly as found on release.
 *
 * Walkers keep the state-machine lever: snapshot { state, timer, tx, tz,
 * cur }, plant state 'idle' with a 3600 s timer, restore only while the
 * marker (state 'idle' && timer > 100) still says we own the hold - a
 * flee, hit or goTo mid-hold is left exactly as that system put it.
 * Idle-crowd peds keep the behaviour lever: snapshot
 * { act, actT, cd, dnT, timer }, park every countdown at 3600 s, and
 * pose-hold dancers only. Restores happen only while state is still
 * 'idle' with the same act.
 *
 * Animation halving (the PedAnimationDiet lever, tightened): mixer
 * timeScale 0.5 instead of 0, claimed only when nobody else has frozen
 * the mixer, and restored only while it is still the 0.5 we set. The
 * staggered refresh (the PedUpdateStagger lever, without wrapping
 * Pedestrians.updatePed) only defers re-planting a hold that still has
 * ~3596 s of timer left, so no ped's behaviour changes between passes.
 *
 * Never dieted: hero / mission / scripted peds, police, vehicle peds,
 * followers / direct-mode peds, peds with a goal / arrive / incident /
 * group, interior staff, countryside peds, peds with an act that is not
 * crowd life, hands-up peds, fleeing / tumbling / down / getting-up /
 * dead peds, and peds holding a pose someone else owns. No meshes, no
 * DOM, no per-frame work, no allocations in the pass beyond one-time
 * state entries.
 */

const PASS_S = 1; // seconds between scans (R14 1 Hz logic)
const ON = 350; // camera distance that thins a ped
const OFF = 300; // ...and restores full walk (50 m hysteresis)
const NEAR = 60; // within this of the camera, the player or the ride: never touched
const FACED_DOT = 0.6; // ped within ~53 deg of the player's facing: never thinned
const HOLD_T = 3600; // timer planted on a held ped (never expires between passes)
const OWNED_TIMER = 100; // timer above this + state 'idle' => we still own a walk hold
const HALF = 0.5; // animation rate while thinned
const PHASES = 4; // staggered refresh: one quarter of the holds re-planted per pass
const REFRESH_AFTER = 60; // re-plant a hold only once its 3600 s timer has decayed this far

/** Idle acts that are crowd life, not work or reaction. */
const CROWD_ACTS: Record<Act, boolean> = {
  none: false, sit: true, wait: true, stand: true, perform: true, watch: true,
  sunbathe: true, film: false, gather: true, cower: false, shelter: false,
  look: true, waitcross: false, angry: false, fight: false, play: false,
};

type Kind = 'walk' | 'idle';

/** Module-level scratch: ride position reused by every pass, never allocated. */
const _ride = { has: false, x: 0, z: 0 };

interface Entry {
  dieted: boolean;
  kind: Kind | null;
  seen: number; // pass number that last saw this ped in the list; stale entries are pruned
  phase: number; // 0..PHASES-1, fixed when first seen: which pass refreshes this hold
  /** walk hold: snapshot of the live routine, restored only while owned */
  wState: PedState; wTimer: number; wTx: number; wTz: number; wCur: number;
  held: boolean;
  /** idle hold: behaviour snapshot, restored only while owned */
  cAct: Act; cActT: number; cCd: number; cDnT: number; cTimer: number;
  mixerOwned: boolean; prevScale: number; // halved animation: only our 0.5 is undone
  holdOwned: boolean; // dancers only
  lodForced: boolean;
}

export class PedConsolidated implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private states = new Map<Ped, Entry>();
  /** one cached reference to Pedestrians.peds, refreshed once per pass */
  private peds: Ped[] | null = null;
  private dieted = 0;
  private walkIdle = 0;
  private crowdFrozen = 0;
  private halved = 0;
  private deferred = 0; // refreshes staggered to a later pass this scan
  private near = 0;
  private faced = 0;
  private total = 0;
  private protectedCount = 0;
  private passes = 0;
  private disposed = false;

  constructor(public game: Game) {
    (game as any).pedConsolidated = this;
  }

  dispose() {
    this.disposed = true;
    for (const [p, e] of this.states) this.restore(p, e);
    this.states.clear();
    this.peds = null;
    // Only unpublish ourselves: a delegating shell may retire an orphan
    // owner after Game.ts registered a second, live one (S2122).
    if ((this.game as any).pedConsolidated === this) delete (this.game as any).pedConsolidated;
  }

  private freshEntry(phase: number): Entry {
    return { dieted: false, kind: null, seen: 0, phase, wState: 'walk', wTimer: 0, wTx: 0, wTz: 0, wCur: 0, held: false,
      cAct: 'none', cActT: 0, cCd: 0, cDnT: 0, cTimer: 0, mixerOwned: false, prevScale: 1, holdOwned: false, lodForced: false };
  }

  /** What (if anything) this ped may be thinned as, or null if protected. */
  private candidate(p: Ped, ownHold: boolean): Kind | null {
    const anyP = p as unknown as Record<string, unknown>;
    if (anyP.hero === true || anyP.mission === true || anyP.scripted === true) return null;
    const ud = p.model.object.userData as Record<string, unknown> | undefined;
    if (ud && (ud.hero === true || ud.mission === true)) return null;
    if (anyP.vehicle || anyP.inVehicle === true || anyP.driver === true) return null;
    if (p.model.current === 'drive') return null;
    if (p.kind === 'police') return null;
    if (p.mode === 'follow' || p.mode === 'direct') return null;
    if (p.arrive !== null || p.goal !== null || p.inc !== null || p.group !== null) return null;
    if (p.room >= 0 || p.home !== null) return null;
    if (p.hands || p.dnK === 3) return null;
    if (p.hold && !ownHold) return null;
    if (p.state === 'walk' || p.state === 'cross') return p.act === 'none' ? 'walk' : null;
    if (p.state === 'idle') return p.act === 'none' || CROWD_ACTS[p.act] || p.model.dancing ? 'idle' : null;
    return null; // flee / tumble / down / getup / dead
  }

  private ownsWalkHold(p: Ped): boolean { return p.state === 'idle' && p.timer > OWNED_TIMER; }
  private ownsIdle(p: Ped, e: Entry): boolean { return p.state === 'idle' && p.act === e.cAct; }
  private due(e: Entry): boolean { return (this.passes + e.phase) % PHASES === 0; }

  private plantWalk(p: Ped) {
    p.state = 'idle'; p.timer = HOLD_T; p.cur = 0;
    p.tx = p.position.x; p.tz = p.position.z;
  }

  private plantIdle(p: Ped) {
    p.actT = HOLD_T; p.cd = HOLD_T; p.dnT = HOLD_T; p.timer = HOLD_T;
  }

  /** Halve the mixer only from a full-rate one. A frozen (0) or halved (0.5)
   *  mixer belongs to a nearer system - never steal or re-claim it. */
  private halfAnim(p: Ped, e: Entry) {
    const mixer = p.model.mixer;
    if (!mixer || mixer.timeScale === 0 || mixer.timeScale === HALF) return;
    e.prevScale = mixer.timeScale; mixer.timeScale = HALF; e.mixerOwned = true;
  }

  private enter(p: Ped, e: Entry, kind: Kind) {
    e.dieted = true; e.kind = kind;
    if (kind === 'walk') {
      e.wState = p.state; e.wTimer = p.timer; e.wTx = p.tx; e.wTz = p.tz; e.wCur = p.cur;
      this.plantWalk(p); e.held = true;
    } else {
      e.cAct = p.act; e.cActT = p.actT; e.cCd = p.cd; e.cDnT = p.dnT; e.cTimer = p.timer;
      this.plantIdle(p);
      if (p.model.dancing && !p.hold) { p.hold = true; e.holdOwned = true; }
    }
    this.halfAnim(p, e);
    if (!e.lodForced) { p.model.lodFixed = 2; e.lodForced = true; }
  }

  private restore(p: Ped, e: Entry) {
    if (!e.dieted && !e.lodForced && !e.mixerOwned && !e.holdOwned) return;
    if (e.kind === 'walk' && e.held && this.ownsWalkHold(p)) {
      p.state = e.wState; p.timer = e.wTimer; p.tx = e.wTx; p.tz = e.wTz; p.cur = e.wCur;
    }
    // not marker-owned: an external interrupt owns the ped now - leave
    // every field exactly as that system put it.
    if (e.kind === 'idle' && this.ownsIdle(p, e)) {
      p.actT = e.cActT; p.cd = e.cCd; p.dnT = e.cDnT; p.timer = e.cTimer;
      if (e.holdOwned && p.hold) p.hold = false;
    }
    if (e.mixerOwned) {
      e.mixerOwned = false;
      if (p.model.mixer && p.model.mixer.timeScale === HALF) p.model.mixer.timeScale = e.prevScale;
    }
    if (e.lodForced) { e.lodForced = false; p.model.lodFixed = null; }
    e.dieted = false; e.kind = null; e.held = false; e.holdOwned = false;
  }

  private pass() {
    this.passes++;
    this.peds = (this.game as any).pedestrians?.peds ?? null;
    if (!this.peds || this.peds.length === 0) {
      // crowd gone (streamed out / boot): undo every hold and stop
      for (const [p, e] of this.states) this.restore(p, e);
      this.states.clear();
      this.dieted = this.walkIdle = this.crowdFrozen = this.halved = this.deferred =
        this.near = this.faced = this.total = this.protectedCount = 0;
      return;
    }
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    // the player's ride: a ped tied to it, or standing on it, is never dieted
    const ride = this.game.player.vehicle ?? (this.game as any).flying ?? null;
    const ridePos = ride ? (ride as { position?: { x: number; z: number } }).position : undefined;
    _ride.has = typeof ridePos?.x === 'number' && typeof ridePos?.z === 'number';
    if (_ride.has) { _ride.x = ridePos!.x; _ride.z = ridePos!.z; }
    const peds = this.peds;
    this.total = this.dieted = this.walkIdle = this.crowdFrozen = this.halved = this.deferred =
      this.near = this.faced = this.protectedCount = 0;
    // facing direction (ride yaw while driving, else player.facing):
    // fx = sin(yaw), fz = cos(yaw), the convention used across the codebase
    const rideYaw = (ride as { yaw?: number } | null)?.yaw;
    const facingYaw = typeof rideYaw === 'number' && Number.isFinite(rideYaw) ? rideYaw : this.game.player.facing;
    const fx = Math.sin(facingYaw), fz = Math.cos(facingYaw);

    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.alive || !p.model) continue;
      this.total++;
      const dx = p.position.x - cam.x, dz = p.position.z - cam.z;
      const dCam2 = dx * dx + dz * dz;
      if (dCam2 < NEAR * NEAR) this.near++;
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      let e = this.states.get(p);
      if (!e) { e = this.freshEntry(i % PHASES); this.states.set(p, e); }
      e.seen = this.passes;
      let onRide = false;
      if (ride) {
        if ((p as unknown as Record<string, unknown>).vehicle === ride) onRide = true;
        else if (_ride.has) {
          const dxr = p.position.x - _ride.x, dzr = p.position.z - _ride.z;
          if (dxr * dxr + dzr * dzr < NEAR * NEAR) onRide = true;
        }
      }
      if (dCam2 < NEAR * NEAR || dxp * dxp + dzp * dzp < NEAR * NEAR || onRide) {
        // near / ride guard wins over the hysteresis band, always
        if (e.dieted) this.protectedCount++;
        if (e.dieted || e.lodForced || e.mixerOwned || e.holdOwned) this.restore(p, e);
        continue;
      }
      const dPlayer2 = dxp * dxp + dzp * dzp;
      if (dxp * fx + dzp * fz > FACED_DOT * Math.sqrt(dPlayer2)) {
        // player is facing this ped: never thin it, and undo a hold at
        // once if the player turned to face it while it was thinned
        this.faced++;
        if (e.dieted) { this.protectedCount++; this.restore(p, e); }
        continue;
      }
      const dCam = Math.sqrt(dCam2);
      if (e.dieted) {
        // hysteresis: stay thinned until inside OFF, then restore fully
        if (dCam <= OFF) { this.restore(p, e); continue; }
        // re-plant only on this ped's staggered pass AND only once the
        // planted timer has decayed - an unchanged hold is left alone
        const stale = p.timer < HOLD_T - REFRESH_AFTER;
        if (e.kind === 'walk' && this.ownsWalkHold(p)) {
          if (stale && this.due(e)) this.plantWalk(p); else if (stale) this.deferred++;
          this.dieted++; this.walkIdle++; if (e.mixerOwned) this.halved++;
          continue;
        }
        if (e.kind === 'idle' && this.ownsIdle(p, e)) {
          if (stale && this.due(e)) this.plantIdle(p); else if (stale) this.deferred++;
          this.dieted++; this.crowdFrozen++; if (e.mixerOwned) this.halved++;
          continue;
        }
        this.restore(p, e); // lost the hold: fall through as a fresh ped
      }
      if (dCam <= ON) continue; // full walk inside ON (and never re-enter inside OFF)
      const kind = this.candidate(p, e.holdOwned);
      if (!kind) { this.protectedCount++; continue; }
      this.enter(p, e, kind);
      this.dieted++;
      if (kind === 'walk') this.walkIdle++; else this.crowdFrozen++;
      if (e.mixerOwned) this.halved++;
    }
    // peds dropped from the list (released, or replaced by a new array)
    // were not stamped this pass: restore any hold we own, then forget
    for (const [p, e] of this.states) {
      if (e.seen !== this.passes) {
        if (p.model) this.restore(p, e);
        this.states.delete(p);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = PASS_S;
    try { this.pass(); } catch { /* a diet must never break the crowd */ }
  }

  debug() {
    return {
      active: this.total > 0,
      visible: this.total > 0,
      dieted: this.dieted,
      idle: this.walkIdle,
      frozen: this.crowdFrozen,
      halved: this.halved,
      deferred: this.deferred,
      near: this.near,
      faced: this.faced,
      total: this.total,
      protected: this.protectedCount,
      passes: this.passes,
    };
  }
}
