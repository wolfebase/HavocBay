import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Ped } from '../ai/PedTypes';

/**
 * S743 [P] Ped Animation Diet - far peds stand still, near peds live.
 *
 * A 1 Hz, render-only overlay on `game.pedestrians` (Pedestrians). It
 * rebuilds nothing and never moves a ped: once a second it scans
 * `pedestrians.peds` once and freezes the animation of every plain walker
 * whose CAMERA distance is past 120 m, restoring it below 90 m (30 m
 * hysteresis). Position, heading, speed, avoidance and arrival keep running
 * in Pedestrians.updatePed / syncVisual exactly as before - only the
 * CharacterModel mixer stops advancing, so the ped glides along its route
 * holding its last pose instead of stepping. Walk back within 90 m and the
 * mixer resumes from the clip it was holding.
 *
 * Freeze lever: `model.mixer.timeScale = 0`. CharacterModel.update(dt)
 * still runs (it drives the LOD throttle and dance bookkeeping), but the
 * mixer advances by dt * 0, so play() / locomote() switching actions
 * while frozen cannot move a bone. This composes with
 * CharacterCullingDiet, which uses the same lever at 150/120 m:
 *  - if the mixer is already 0 when this pass wants a freeze, someone else
 *    owns the freeze and this entry records owned=false (it never
 *    "restores" a 0 it did not save);
 *  - only a freeze this system actually applied is undone by this system,
 *    restoring the exact scale captured beforehand.
 * So in the 91-120 m band the tighter diet here keeps peds frozen after
 * the sibling resumes, and in the 121-150 m band the sibling's freeze
 * hands over to this one without a flicker.
 *
 * Never frozen: peds within 40 m of the PLAYER (camera-independent),
 * police, anyone mid-activity (act !== 'none'), held / dancing /
 * following / grouped peds, fleeing / tumbling / down / getting-up /
 * dead peds, interior staff and countryside peds, peds with an arrive
 * callback, a goal, or an incident (mission / scripted work), and any ped
 * flagged hero / mission / scripted on the ped record or its model root.
 *
 * Orthogonal by design: PedFarDiet owns LOD tiers (lodFixed, 200/150 m)
 * and PedPoolDiet owns look recycling - both are consulted here only for
 * liveness counts in debug(), never re-decided. No new draws, no meshes,
 * no DOM, no lights, no per-frame work: one cached ped-array reference
 * (Pedestrians mutates that array in place), one distance pass per second.
 */

const PASS_S = 1; // seconds between scans (R14 1 Hz logic)
const FREEZE_ON = 120; // camera distance that freezes a walker
const FREEZE_OFF = 90; // ...and resumes it (30 m hysteresis)
const NEAR_PLAYER = 40; // within this of the player, always animate
const NEAR_CAM = 90; // debug() "near" bucket (resume threshold)

interface Entry {
  /** true while this pass wants the ped frozen (hysteresis state) */
  frozen: boolean;
  /** true while THIS system set mixer.timeScale = 0 (safe to restore) */
  owned: boolean;
  /** mixer.timeScale captured on freeze, restored on resume */
  prevScale: number;
}

export class PedAnimationDiet implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private states = new Map<Ped, Entry>();
  /** one cached reference to Pedestrians.peds, refreshed once per pass */
  private peds: Ped[] | null = null;
  private camPos = new THREE.Vector3();
  private frozen = 0;
  private near = 0;
  private total = 0;
  private protectedCount = 0;
  private passes = 0;
  private farDieted = 0;
  private poolPooled = 0;
  private disposed = false;

  constructor(public game: Game) {
    (game as any).pedAnimationDiet = this;
  }

  dispose() {
    this.disposed = true;
    // undo only freezes this system applied; a sibling's freeze is theirs
    for (const [p, e] of this.states) this.unfreeze(p, e);
    this.states.clear();
    this.peds = null;
    delete (this.game as any).pedAnimationDiet;
  }

  // ------------------------------------------------------------------ freeze lever

  private freeze(p: Ped, e: Entry) {
    if (e.frozen && e.owned) return; // already frozen by us; an unowned freeze may have been resumed by its owner
    e.frozen = true;
    const mixer = p.model.mixer;
    if (!mixer || mixer.timeScale === 0) { e.owned = false; return; } // no mixer yet, or a sibling owns the freeze
    e.prevScale = mixer.timeScale;
    mixer.timeScale = 0;
    e.owned = true;
  }

  private unfreeze(p: Ped, e: Entry) {
    if (!e.frozen) return;
    e.frozen = false;
    if (!e.owned) return; // never hand back a freeze we did not take
    e.owned = false;
    if (p.model.mixer && p.model.mixer.timeScale === 0) p.model.mixer.timeScale = e.prevScale;
  }

  /** Hysteresis decision for one ped; player proximity and protection always win. */
  private decide(e: Entry, dCam: number, dPlayer2: number, protectedNow: boolean): boolean {
    if (dPlayer2 < NEAR_PLAYER * NEAR_PLAYER || protectedNow) return false;
    return e.frozen ? dCam > FREEZE_OFF : dCam > FREEZE_ON;
  }

  // ------------------------------------------------------------------ eligibility

  /** Mission / scripted / hero work, plus anything that must keep moving. */
  private isProtected(p: Ped): boolean {
    const anyP = p as unknown as Record<string, unknown>;
    if (anyP.hero === true || anyP.mission === true || anyP.scripted === true) return true;
    const ud = p.model.object.userData as Record<string, unknown> | undefined;
    if (ud && (ud.hero === true || ud.mission === true)) return true;
    if (p.kind === 'police') return true;
    // mission / scripted peds: directed goTo (arrive), assigned goal, crowd incident, followers
    if (p.mode === 'follow' || p.arrive !== null || p.goal !== null || p.inc !== null) return true;
    if (p.act !== 'none' || p.hold || p.group !== null || p.model.dancing) return true;
    if (p.room >= 0 || p.home !== null) return true;
    const s = p.state;
    return s === 'flee' || s === 'tumble' || s === 'down' || s === 'getup' || s === 'dead';
  }

  // ------------------------------------------------------------------ pass

  private pass() {
    this.passes++;
    const g = this.game;
    // coordination only: report the sibling diets' own counts, never re-decide them
    this.farDieted = 0;
    this.poolPooled = 0;
    try { this.farDieted = (g as any).pedFarDiet?.debug?.()?.dieted ?? 0; } catch { /* diet absent */ }
    try { this.poolPooled = (g as any).pedPoolDiet?.debug?.()?.pooled ?? 0; } catch { /* diet absent */ }

    this.peds = (g as any).pedestrians?.peds ?? null;
    if (!this.peds || this.peds.length === 0) {
      for (const [p, e] of this.states) this.unfreeze(p, e);
      this.states.clear();
      this.frozen = this.near = this.total = this.protectedCount = 0;
      return;
    }
    g.gfx.camera.getWorldPosition(this.camPos);
    const pp = g.player.position;
    const peds = this.peds;
    this.total = 0;
    this.frozen = 0;
    this.near = 0;
    this.protectedCount = 0;

    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.alive || !p.model) continue;
      this.total++;
      const dx = p.position.x - this.camPos.x, dz = p.position.z - this.camPos.z;
      const dCam2 = dx * dx + dz * dz;
      if (dCam2 < NEAR_CAM * NEAR_CAM) this.near++;
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      const prot = this.isProtected(p);
      if (prot) this.protectedCount++;
      let e = this.states.get(p);
      if (!e) { e = { frozen: false, owned: false, prevScale: 1 }; this.states.set(p, e); }
      if (this.decide(e, Math.sqrt(dCam2), dxp * dxp + dzp * dzp, prot)) this.freeze(p, e);
      else this.unfreeze(p, e);
      if (e.frozen) this.frozen++;
    }
    // peds released since the last pass: restore any freeze we own, then forget
    for (const [p, e] of this.states) {
      if (!p.alive) {
        this.unfreeze(p, e);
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
      frozen: this.frozen,
      near: this.near,
      total: this.total,
      protected: this.protectedCount,
      passes: this.passes,
      pedFarDieted: this.farDieted,
      pedPoolPooled: this.poolPooled,
    };
  }
}
