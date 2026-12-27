import type { Game, System } from '../core/Game';
import type { Act, Ped, PedState } from '../ai/PedTypes';

/**
 * S1674 Crowd Wave Consolidation - one crowd pass, no wave fights.
 *
 * The three old crowd diets (CrowdIdleDiet, CrowdIdleDiet2,
 * PedAnimationDiet) each scanned the crowd on their own clock with their
 * own caps (120/90, 150/110, 180/130, 300/250, 200/150 m). None of them
 * is registered in Game.ts any more; PedConsolidated carried the same
 * rule but halved animation and forced an LOD tier. This file is now the
 * single owner, with one rule for every crowd, on one 1 Hz clock:
 *
 *   > 350 m from the camera : calmed - walkers stand still, idle-crowd
 *                             behaviour timers are parked, animation is
 *                             frozen (mixer timeScale 0)
 *   <= 300 m                : full walk and animation again
 *   within 60 m of the camera OR the player, or on / within 60 m of the
 *   player's ride (game.player.vehicle ?? game.flying): never touched
 *
 * 350/300 is the widest hysteresis of the old diets, so inside 300 m
 * every ped walks in full and a return from 400 m restores the exact
 * snapshot taken on entry - no pop, no double freeze. One cached ped
 * entry list keyed by kind ('walk' | 'idle'), refreshed once per pass,
 * no per-frame work and no allocations in the pass beyond one-time
 * entry objects.
 *
 * Walkers keep the CrowdIdleDiet lever: snapshot { state, timer, tx,
 * tz, cur }, plant state 'idle' with a 3600 s timer, restore only while
 * the marker (state 'idle' && timer > 100) still says we own the hold -
 * a flee, hit or goTo mid-hold is left exactly as that system put it.
 * Idle-crowd peds keep the CrowdIdleDiet2 lever: snapshot
 * { act, actT, cd, dnT, timer }, park every countdown at 3600 s, and
 * pose-hold dancers only. Restores happen only while state is still
 * 'idle' with the same act. The animation freeze is the
 * PedAnimationDiet lever, claimed only when the mixer is not already
 * frozen by someone else, and undone only while it is still the 0 we
 * set. Nobody is hidden: a calmed ped stays visible, just still.
 *
 * Never calmed: hero / mission / scripted peds, police, vehicle peds,
 * followers / direct-mode peds, peds with a goal / arrive / incident /
 * group, interior staff, countryside peds, peds with an act that is not
 * crowd life, hands-up peds, fleeing / tumbling / down / getting-up /
 * dead peds, and peds holding a pose someone else owns.
 *
 * Foot cops (the old CharacterCullingDiet lever) share this same clock:
 * their mixer pauses past ON and resumes inside OFF, under the same 60 m
 * camera / player guard, never in combat or while dancing. A ped the
 * player is interacting with is never calmed either: interaction is an
 * offer within metres of the player, and any ped with a live arrive /
 * goal / incident is already excluded above, so the 60 m player guard
 * covers the rest.
 */

const PASS_S = 1; // seconds between scans (R14 1 Hz logic)
const ON = 350; // camera distance that calms a ped
const OFF = 300; // ...and restores full walk (50 m hysteresis)
const NEAR = 60; // within this of the camera, the player or the ride: never touched
const HOLD_T = 3600; // timer planted on a held ped (never expires between passes)
const OWNED_TIMER = 100; // timer above this + state 'idle' => we still own a walk hold

/** Idle acts that are crowd life, not work or reaction. */
const CROWD_ACTS: Record<Act, boolean> = {
  none: false, sit: true, wait: true, stand: true, perform: true, watch: true,
  sunbathe: true, film: false, gather: true, cower: false, shelter: false,
  look: true, waitcross: false, angry: false, fight: false, play: false,
};

type Kind = 'walk' | 'idle';

interface Entry {
  calmed: boolean;
  kind: Kind | null;
  /** walk hold: snapshot of the live routine, restored only while owned */
  wState: PedState; wTimer: number; wTx: number; wTz: number; wCur: number;
  held: boolean;
  /** idle hold: behaviour snapshot, restored only while owned */
  cAct: Act; cActT: number; cCd: number; cDnT: number; cTimer: number;
  mixerOwned: boolean; prevScale: number; // animation freeze: only our 0 is undone
  holdOwned: boolean; // dancers only
}

export class CrowdWaveConsolidated implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private states = new Map<Ped, Entry>();
  /** one cached reference to Pedestrians.peds, refreshed once per pass */
  private peds: Ped[] | null = null;
  private calmed = 0;
  private walkIdle = 0;
  private crowdFrozen = 0;
  private near = 0;
  private total = 0;
  private protectedCount = 0;
  private passes = 0;
  private disposed = false;
  /** Foot-cop animation pause (former CharacterCullingDiet), same ON/OFF/NEAR clock. */
  private copEntries = new Map<object, { paused: boolean; prevScale: number; owner: { alive: boolean } | null }>();
  private copPaused = 0;

  constructor(public game: Game) {
    (game as any).crowdWaveConsolidated = this;
  }

  dispose() {
    this.disposed = true;
    for (const [p, e] of this.states) this.restore(p, e);
    this.states.clear();
    for (const [model, e] of this.copEntries) if (e.paused) this.resumeCop(model, e);
    this.copEntries.clear();
    this.peds = null;
    delete (this.game as any).crowdWaveConsolidated;
  }

  private pauseCop(model: object, e: { paused: boolean; prevScale: number }) {
    const mixer = (model as { mixer?: { timeScale: number } }).mixer;
    if (!mixer || mixer.timeScale === 0 || e.paused) return;
    e.prevScale = mixer.timeScale; mixer.timeScale = 0; e.paused = true;
  }

  private resumeCop(model: object, e: { paused: boolean; prevScale: number }) {
    if (!e.paused) return;
    const mixer = (model as { mixer?: { timeScale: number } }).mixer;
    if (mixer && mixer.timeScale === 0) mixer.timeScale = e.prevScale;
    e.paused = false;
  }

  private freshEntry(): Entry {
    return { calmed: false, kind: null, wState: 'walk', wTimer: 0, wTx: 0, wTz: 0, wCur: 0, held: false,
      cAct: 'none', cActT: 0, cCd: 0, cDnT: 0, cTimer: 0, mixerOwned: false, prevScale: 1, holdOwned: false };
  }

  /** What (if anything) this ped may be calmed as, or null if protected. */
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

  private plantWalk(p: Ped) {
    p.state = 'idle'; p.timer = HOLD_T; p.cur = 0;
    p.tx = p.position.x; p.tz = p.position.z;
  }

  private plantIdle(p: Ped) {
    p.actT = HOLD_T; p.cd = HOLD_T; p.dnT = HOLD_T; p.timer = HOLD_T;
  }

  /** Freeze the mixer. A frozen (0) mixer belongs to a sibling - never steal it. */
  private freezeAnim(p: Ped, e: Entry) {
    const mixer = p.model.mixer;
    if (!mixer || mixer.timeScale === 0) { e.mixerOwned = false; return; }
    e.prevScale = mixer.timeScale; mixer.timeScale = 0; e.mixerOwned = true;
  }

  private enter(p: Ped, e: Entry, kind: Kind) {
    e.calmed = true; e.kind = kind;
    if (kind === 'walk') {
      e.wState = p.state; e.wTimer = p.timer; e.wTx = p.tx; e.wTz = p.tz; e.wCur = p.cur;
      this.plantWalk(p); e.held = true;
    } else {
      e.cAct = p.act; e.cActT = p.actT; e.cCd = p.cd; e.cDnT = p.dnT; e.cTimer = p.timer;
      this.plantIdle(p);
      if (p.model.dancing && !p.hold) { p.hold = true; e.holdOwned = true; }
    }
    this.freezeAnim(p, e);
  }

  private restore(p: Ped, e: Entry) {
    if (!e.calmed && !e.mixerOwned && !e.holdOwned) return;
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
      if (p.model.mixer && p.model.mixer.timeScale === 0) p.model.mixer.timeScale = e.prevScale;
    }
    e.calmed = false; e.kind = null; e.held = false; e.holdOwned = false;
  }

  private pass() {
    this.passes++;
    this.peds = (this.game as any).pedestrians?.peds ?? null;
    if (!this.peds || this.peds.length === 0) {
      // crowd gone (streamed out / boot): undo every hold, still run the cop clock
      for (const [p, e] of this.states) this.restore(p, e);
      this.states.clear();
      this.calmed = this.walkIdle = this.crowdFrozen = this.near = this.total = this.protectedCount = 0;
      this.passCops();
      return;
    }
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    // the player's ride: a ped tied to it, or standing on it, is never calmed
    const ride = this.game.player.vehicle ?? (this.game as any).flying ?? null;
    const ridePos = ride ? (ride as { position?: { x: number; z: number } }).position : undefined;
    const rideX = ridePos?.x, rideZ = ridePos?.z;
    const peds = this.peds;
    this.total = this.calmed = this.walkIdle = this.crowdFrozen = this.near = this.protectedCount = 0;

    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.alive || !p.model) continue;
      this.total++;
      const dx = p.position.x - cam.x, dz = p.position.z - cam.z;
      const dCam2 = dx * dx + dz * dz;
      if (dCam2 < NEAR * NEAR) this.near++;
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      let e = this.states.get(p);
      if (!e) { e = this.freshEntry(); this.states.set(p, e); }
      let onRide = false;
      if (ride) {
        if ((p as unknown as Record<string, unknown>).vehicle === ride) onRide = true;
        else if (typeof rideX === 'number' && typeof rideZ === 'number') {
          const dxr = p.position.x - rideX, dzr = p.position.z - rideZ;
          if (dxr * dxr + dzr * dzr < NEAR * NEAR) onRide = true;
        }
      }
      if (dCam2 < NEAR * NEAR || dxp * dxp + dzp * dzp < NEAR * NEAR || onRide) {
        // near / ride guard wins over the hysteresis band, always
        if (e.calmed) this.protectedCount++;
        this.restore(p, e);
        continue;
      }
      const dCam = Math.sqrt(dCam2);
      if (e.calmed) {
        // hysteresis: stay calmed until inside OFF, then restore fully
        if (dCam <= OFF) { this.restore(p, e); continue; }
        if (e.kind === 'walk' && this.ownsWalkHold(p)) {
          this.plantWalk(p); this.calmed++; this.walkIdle++;
          continue;
        }
        if (e.kind === 'idle' && this.ownsIdle(p, e)) {
          this.plantIdle(p); this.calmed++; this.crowdFrozen++;
          continue;
        }
        this.restore(p, e); // lost the hold: fall through as a fresh ped
      }
      if (dCam <= ON) continue; // full walk and animation inside ON
      const kind = this.candidate(p, e.holdOwned);
      if (!kind) { this.protectedCount++; continue; }
      this.enter(p, e, kind);
      this.calmed++;
      if (kind === 'walk') this.walkIdle++; else this.crowdFrozen++;
    }
    // peds released since the last pass: restore any hold we own, then forget
    for (const [p, e] of this.states) {
      if (!p.alive) {
        if (p.model) this.restore(p, e);
        this.states.delete(p);
      }
    }
    this.passCops();
  }

  /** Foot cops: same ON/OFF hysteresis and 60 m guards as peds, mixer only. */
  private passCops() {
    this.copPaused = 0;
    const cops: { position: { x: number; z: number }; alive: boolean; model: object & { mixer?: { timeScale: number }; dancing?: boolean }; mode?: string }[] | undefined =
      (this.game as any).footCops?.cops;
    if (!cops) return;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    const playerModel: object | null = (this.game.player as any)?.model ?? null;
    for (let i = 0; i < cops.length; i++) {
      const c = cops[i];
      if (!c.alive || !c.model || c.model === playerModel) continue;
      const dx = c.position.x - cam.x, dz = c.position.z - cam.z;
      const dCam2 = dx * dx + dz * dz;
      const dxp = c.position.x - pp.x, dzp = c.position.z - pp.z;
      let e = this.copEntries.get(c.model);
      if (!e) { e = { paused: false, prevScale: 1, owner: c }; this.copEntries.set(c.model, e); }
      e.owner = c;
      const prot = c.mode === 'combat' || c.model.dancing === true;
      if (prot || dCam2 < NEAR * NEAR || dxp * dxp + dzp * dzp < NEAR * NEAR) { this.resumeCop(c.model, e); continue; }
      const dCam = Math.sqrt(dCam2);
      if (e.paused ? dCam > OFF : dCam > ON) this.pauseCop(c.model, e); else this.resumeCop(c.model, e);
      if (e.paused) this.copPaused++;
    }
    for (const [model, e] of this.copEntries) {
      if (e.owner && !e.owner.alive) { this.resumeCop(model, e); this.copEntries.delete(model); }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = PASS_S;
    try { this.pass(); } catch { /* a crowd pass must never break the crowd */ }
  }

  debug() {
    return {
      active: this.total > 0,
      visible: this.total > 0,
      calmed: this.calmed,
      idle: this.walkIdle,
      frozen: this.crowdFrozen,
      near: this.near,
      total: this.total,
      protected: this.protectedCount,
      passes: this.passes,
      copPaused: this.copPaused,
      paused: this.crowdFrozen + this.copPaused,
    };
  }
}
