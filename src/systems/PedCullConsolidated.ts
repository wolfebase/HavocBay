import type { Game, System } from '../core/Game';
import type { Act, Ped, PedState } from '../ai/PedTypes';

/**
 * S2457 Ped Cull, one pass for four diets.
 *
 * Merges PedFarDiet, PedFarDiet3, PedWalkFarDiet and PedAnimationDiet
 * (none of the four is registered in Game.ts any more: the first three
 * are unregistered delegating shells to PedConsolidated and the fourth
 * was already unregistered; their files are left in place, unregistered,
 * exactly as PedConsolidated's header prescribed). One 1 Hz pass now
 * buckets every ped in `game.pedestrians.peds` by camera distance:
 *
 *   under 40 m   full walk and full animation
 *   40-150 m    walk only - locomotion runs, animation runs at half rate
 *   over 150 m  static - walk / crowd behaviour held, animation frozen
 *
 * Hysteresis keeps boundaries from fluttering: mid drops at 35 m, far
 * drops at 140 m. Hard guards beat every bucket, with no hysteresis:
 * never touch a ped within 15 m of the camera or of the player, never
 * touch a ped on / within 15 m of the player's ride
 * (game.player.vehicle ?? game.flying), and never touch a protected ped
 * (hero / mission / scripted, police, vehicle, follow / direct mode,
 * arrive / goal / incident / group, interior or countryside, hands-up,
 * non-crowd act, flee / tumble / down / getup / dead, or a pose someone
 * else holds). Guards and protection restore a held ped at once.
 *
 * Levers (all claimed only while we own them, undone only while ours):
 *  - animation: CharacterModel.mixer.timeScale 1 -> 0.5 (mid) -> 0 (far).
 *    A mixer already at 0 or 0.5 belongs to a sibling (CrowdWave /
 *    PedConsolidated past 350 m, PedAnimationDiet) and is never stolen
 *    or restored by us.
 *  - far walk: snapshot { state, timer, tx, tz, cur }, plant state
 *    'idle' with a 3600 s timer, and set p.hold as a shield so the 350 m
 *    owners skip the ped (their candidate() checks p.hold). Restored
 *    only while the marker (state 'idle' && timer > 100) still says the
 *    hold is ours; a flee / hit / goTo mid-hold is left exactly as that
 *    system put it. Far idle-crowd: snapshot { act, actT, cd, dnT,
 *    timer }, park every countdown at 3600 s, same marker rule.
 *  - p.hold is cleared only on a marker-owned restore, so a pose someone
 *    else took over (die frame, ...) is never un-frozen by us.
 *
 * No meshes, no DOM, no lights, no scene.traverse, no per-frame work:
 * one cached ped-array reference, one pass per second, and the only
 * allocation is a one-time Entry per ped. The pass is O(peds) with a
 * single sqrt per ped, far under the 0.3 ms target.
 */

const PASS_S = 1; // seconds between passes (R14 1 Hz logic)
const GUARD = 15; // within this of camera / player / ride: never touched
const MID_ON = 40; // camera distance that halves animation
const MID_OFF = 35; // ...and restores full animation (5 m hysteresis)
const FAR_ON = 150; // camera distance that makes a ped static
const FAR_OFF = 140; // ...and lets it walk again (10 m hysteresis)
const HALF = 0.5; // animation rate in the mid bucket
const HOLD_T = 3600; // timer planted on a held ped (never expires between passes)
const OWNED_TIMER = 100; // timer above this + state 'idle' => we still own a walk hold

/** Idle acts that are crowd life, not work or reaction. */
const CROWD_ACTS: Record<Act, boolean> = {
  none: false, sit: true, wait: true, stand: true, perform: true, watch: true,
  sunbathe: true, film: false, gather: true, cower: false, shelter: false,
  look: true, waitcross: false, angry: false, fight: false, play: false,
};

interface Entry {
  level: 0 | 1 | 2; // 0 full, 1 mid (walk only), 2 far (static)
  kind: 'walk' | 'idle' | null;
  wState: PedState; wTimer: number; wTx: number; wTz: number; wCur: number;
  held: boolean; // walk hold planted
  holdFlag: boolean; // p.hold set by us (shield + syncVisual freeze)
  cAct: Act; cActT: number; cCd: number; cDnT: number; cTimer: number;
  mixerOwned: boolean; prevScale: number; applied: number; // applied: 0.5 / 0 we set
}

export class PedCullConsolidated implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private states = new Map<Ped, Entry>();
  private peds: Ped[] | null = null;
  private mid = 0;
  private far = 0;
  private near = 0;
  private total = 0;
  private protectedCount = 0;
  private passes = 0;
  private disposed = false;

  constructor(public game: Game) {
    (game as any).pedCullConsolidated = this;
  }

  dispose() {
    this.disposed = true;
    for (const [p, e] of this.states) this.restore(p, e);
    this.states.clear();
    this.peds = null;
    if ((this.game as any).pedCullConsolidated === this) delete (this.game as any).pedCullConsolidated;
  }

  /** What (if anything) this ped may be culled as, or null if protected. */
  private candidate(p: Ped): 'walk' | 'idle' | null {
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
    if (p.hold) return null; // someone else holds this pose
    if (p.state === 'walk' || p.state === 'cross') return p.act === 'none' ? 'walk' : null;
    if (p.state === 'idle') return p.act === 'none' || CROWD_ACTS[p.act] || p.model.dancing ? 'idle' : null;
    return null; // flee / tumble / down / getup / dead
  }

  private ownsWalkHold(p: Ped): boolean { return p.state === 'idle' && p.timer > OWNED_TIMER; }
  private ownsIdle(p: Ped, e: Entry): boolean { return p.state === 'idle' && p.act === e.cAct; }

  /** Set the mixer to scale (0.5 mid, 0 far); only claim a mixer nobody else owns. */
  private applyAnim(p: Ped, e: Entry, scale: number) {
    const mixer = p.model.mixer;
    if (!mixer) { e.mixerOwned = false; return; }
    if (e.mixerOwned) {
      // already ours: move between our own rates, restore only our value
      if (mixer.timeScale === e.applied) { mixer.timeScale = scale; e.applied = scale; }
      return;
    }
    // a sibling's 0 (frozen) or 0.5 (halved) is theirs: never steal it
    if (mixer.timeScale === 0 || mixer.timeScale === HALF) return;
    e.prevScale = mixer.timeScale; mixer.timeScale = scale;
    e.mixerOwned = true; e.applied = scale;
  }

  /** Restore only the mixer rate we set; leave a sibling's value alone. */
  private restoreAnim(p: Ped, e: Entry) {
    if (!e.mixerOwned) return;
    e.mixerOwned = false;
    const mixer = p.model.mixer;
    if (mixer && mixer.timeScale === e.applied) mixer.timeScale = e.prevScale;
  }

  private enterFar(p: Ped, e: Entry, kind: 'walk' | 'idle') {
    e.kind = kind;
    if (kind === 'walk') {
      e.wState = p.state; e.wTimer = p.timer; e.wTx = p.tx; e.wTz = p.tz; e.wCur = p.cur;
      p.state = 'idle'; p.timer = HOLD_T; p.cur = 0;
      p.tx = p.position.x; p.tz = p.position.z;
      e.held = true;
    } else {
      e.cAct = p.act; e.cActT = p.actT; e.cCd = p.cd; e.cDnT = p.dnT; e.cTimer = p.timer;
      p.actT = HOLD_T; p.cd = HOLD_T; p.dnT = HOLD_T; p.timer = HOLD_T;
    }
    if (!p.hold) { p.hold = true; e.holdFlag = true; }
    this.applyAnim(p, e, 0);
    e.level = 2;
  }

  /** Undo a far hold; walk/idle fields only while the marker still says ours. */
  private restoreHold(p: Ped, e: Entry) {
    if (e.kind === 'walk' && e.held && this.ownsWalkHold(p)) {
      p.state = e.wState; p.timer = e.wTimer; p.tx = e.wTx; p.tz = e.wTz; p.cur = e.wCur;
      if (e.holdFlag) p.hold = false;
    }
    if (e.kind === 'idle' && this.ownsIdle(p, e)) {
      p.actT = e.cActT; p.cd = e.cCd; p.dnT = e.cDnT; p.timer = e.cTimer;
      if (e.holdFlag) p.hold = false;
    }
    // marker lost: an external interrupt owns the ped now - leave every
    // field, including p.hold, exactly as that system put it.
    e.kind = null; e.held = false; e.holdFlag = false;
  }

  /** Full restore: far hold (if any) then animation, back to level 0. */
  private restore(p: Ped, e: Entry) {
    if (e.level === 2) this.restoreHold(p, e);
    this.restoreAnim(p, e);
    e.level = 0;
  }

  private pass() {
    this.passes++;
    this.peds = (this.game as any).pedestrians?.peds ?? null;
    if (!this.peds || this.peds.length === 0) {
      for (const [p, e] of this.states) this.restore(p, e);
      this.states.clear();
      this.mid = this.far = this.near = this.total = this.protectedCount = 0;
      return;
    }
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    const ride = this.game.player.vehicle ?? (this.game as any).flying ?? null;
    const ridePos = ride ? (ride as { position?: { x: number; z: number } }).position : undefined;
    const rideX = ridePos?.x, rideZ = ridePos?.z;
    const peds = this.peds;
    this.mid = this.far = this.near = this.total = this.protectedCount = 0;

    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.alive || !p.model) continue;
      this.total++;
      const dx = p.position.x - cam.x, dz = p.position.z - cam.z;
      const dCam2 = dx * dx + dz * dz;
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      const dPlayer2 = dxp * dxp + dzp * dzp;
      let e = this.states.get(p);
      if (!e) { e = { level: 0, kind: null, wState: 'walk', wTimer: 0, wTx: 0, wTz: 0, wCur: 0, held: false, holdFlag: false, cAct: 'none', cActT: 0, cCd: 0, cDnT: 0, cTimer: 0, mixerOwned: false, prevScale: 1, applied: 1 }; this.states.set(p, e); }

      let guarded = dCam2 < GUARD * GUARD || dPlayer2 < GUARD * GUARD;
      if (!guarded && ride) {
        if ((p as unknown as Record<string, unknown>).vehicle === ride) guarded = true;
        else if (typeof rideX === 'number' && typeof rideZ === 'number') {
          const dxr = p.position.x - rideX, dzr = p.position.z - rideZ;
          if (dxr * dxr + dzr * dzr < GUARD * GUARD) guarded = true;
        }
      }
      if (guarded) { this.near++; this.restore(p, e); continue; }

      // hysteresis from the current level, so a ped does not flutter
      const dCam = Math.sqrt(dCam2);
      let target: 0 | 1 | 2;
      if (e.level === 2) target = dCam > FAR_OFF ? 2 : dCam > MID_OFF ? 1 : 0;
      else if (e.level === 1) target = dCam > FAR_ON ? 2 : dCam > MID_OFF ? 1 : 0;
      else target = dCam > FAR_ON ? 2 : dCam > MID_ON ? 1 : 0;

      if (target > 0) {
        // re-decide eligibility every pass: a held ped that was taken over
        // (flee, mission, ...) must be let go, not re-planted
        const ownHold = e.level === 2 && e.kind !== null;
        if (!ownHold && this.candidate(p) === null) {
          this.protectedCount++;
          if (e.level !== 0) this.restore(p, e);
          continue;
        }
        if (e.level === 2 && target === 2) {
          // still far: refresh the hold so its 3600 s timer never lapses,
          // only while the marker still says the hold is ours
          if (e.kind === 'walk' && e.held && this.ownsWalkHold(p)) { p.timer = HOLD_T; p.tx = p.position.x; p.tz = p.position.z; }
          else if (e.kind === 'idle' && this.ownsIdle(p, e)) { p.actT = HOLD_T; p.cd = HOLD_T; p.dnT = HOLD_T; p.timer = HOLD_T; }
          else { this.restore(p, e); target = 1; } // lost the hold: fall through as a fresh ped
        }
        if (target === 2 && e.level !== 2) {
          const kind = ownHold ? e.kind : this.candidate(p);
          if (!kind) { this.protectedCount++; if (e.level !== 0) this.restore(p, e); continue; }
          if (e.level === 1) this.restoreAnim(p, e); // mid -> far: re-claim from full, keep prevScale honest
          this.enterFar(p, e, kind);
        } else if (target === 1 && e.level !== 1) {
          if (e.level === 2) {
            this.restoreHold(p, e);
            if (this.candidate(p) === null) { this.protectedCount++; this.restoreAnim(p, e); e.level = 0; continue; }
          }
          this.applyAnim(p, e, HALF);
          e.level = 1;
        }
        if (e.level === 1) this.mid++; else if (e.level === 2) this.far++;
      } else if (e.level !== 0) {
        this.restore(p, e);
      }
    }
    // peds released since the last pass: restore any hold we own, then forget
    for (const [p, e] of this.states) {
      if (!p.alive) {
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
    try { this.pass(); } catch { /* a cull must never break the crowd */ }
  }

  debug() {
    return {
      active: this.total > 0,
      visible: this.total > 0,
      near: this.near,
      mid: this.mid,
      far: this.far,
      frozen: this.far,
      dieted: this.mid + this.far,
      total: this.total,
      protected: this.protectedCount,
      passes: this.passes,
    };
  }
}
