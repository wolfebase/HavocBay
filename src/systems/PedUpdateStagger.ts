import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Ped } from '../ai/PedTypes';
import { groundY } from '../ai/PedTypes';

/**
 * S653 [P2] - Ped Update Stagger: half the crowd thinks on alternate frames.
 *
 * Wraps Pedestrians.updatePed (instance, once, outside AiBudget's wrapper)
 * and splits the live ped list into two buckets by index parity. Only the
 * bucket whose parity matches the current frame runs the full steering
 * update; the other bucket takes a cheap straight-line step along its last
 * heading at its last speed, so no movement is removed - only the steering
 * cost (vehicle dodge scan, heading recompute, PedAvoid query, activity
 * ticks) is halved.
 *
 * Distance bands (camera distance, squared checks, one cached camera
 * position per frame):
 *   <= 40 m  near bucket: every ped thinks every frame, whatever its parity
 *   40-180 m mid band:   parity buckets alternate frames
 *   > 180 m  far band:   keep last heading - cheap straight-line step every
 *                        frame, never a steering re-think. The threshold is
 *                        scaled by snoozeTable.radiusScale when present.
 *
 * Never staggered: fleeing / tumbling / down / getup / dead peds, followers,
 * peds mid-activity (act !== 'none'), posed (hold) or dancing peds, cops,
 * and any ped that is not currently moving (cur <= 0.05: it needs a think
 * frame to arrive / re-anchor). Those keep the full update every frame.
 *
 * One cached list pass per frame in update() assigns each ped its parity
 * bucket; the wrapper reads that flag, so the hot path allocates nothing.
 * AiBudget still applies underneath on think frames (its own 60-150 m half
 * rate and >150 m path follow run unchanged), and dispose() restores the
 * previous updatePed.
 */

const NEAR = 40;
const NEAR2 = NEAR * NEAR;
const FAR = 180;
const MIN_CUR = 0.05;

type PedSys = {
  peds: Ped[];
  updatePed: (p: Ped, dt: number) => void;
  syncVisual: (p: Ped, dt: number, speed?: number) => void;
  confine: (pos: THREE.Vector3) => void;
};

export class PedUpdateStagger implements System {
  private game: Game;
  private ps: PedSys | null = null;
  private prevUpdatePed: ((p: Ped, dt: number) => void) | null = null;
  private depth = 0;
  private camX = 0;
  private camZ = 0;
  private camTmp = new THREE.Vector3();
  private far2 = FAR * FAR;
  private total = 0;
  private near = 0;
  private mid = 0;
  private far = 0;
  private thinking = 0;
  private cheapSteps = 0;
  private passes = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).pedUpdateStagger = this;
    this.wrapPeds();
  }

  private wrapPeds(): void {
    if (this.prevUpdatePed) return;
    const p = (this.game as any).pedestrians as PedSys | undefined;
    if (!p || typeof p.updatePed !== 'function' || (p as any).__pedUpdateStaggerWrapped) return;
    this.ps = p;
    this.prevUpdatePed = p.updatePed.bind(p);
    (p as any).__pedUpdateStaggerWrapped = true;
    const self = this;
    p.updatePed = function (ped: Ped, dt: number): void { self.onUpdatePed(ped, dt); };
  }

  /** Plain walking ped whose steering can safely wait one frame. */
  private staggerable(p: Ped): boolean {
    if (p.kind === 'police' || p.hold || p.mode === 'follow') return false;
    if (p.act !== 'none' || p.model?.dancing) return false;
    if (p.cur <= MIN_CUR) return false;
    const s = p.state;
    return s === 'walk' || s === 'cross';
  }

  private onUpdatePed(ped: Ped, dt: number): void {
    const prev = this.prevUpdatePed;
    if (!prev || !this.ps || this.depth > 0) {
      if (prev) { this.depth++; try { prev(ped, dt); } finally { this.depth--; } }
      return;
    }
    if (!this.staggerable(ped)) {
      this.depth++;
      try { prev(ped, dt); } finally { this.depth--; }
      return;
    }
    const dx = ped.position.x - this.camX, dz = ped.position.z - this.camZ;
    const d2 = dx * dx + dz * dz;
    if (d2 <= NEAR2) {
      // Near bucket: think every frame.
      this.thinking++;
      this.depth++;
      try { prev(ped, dt); } finally { this.depth--; }
      return;
    }
    if (d2 > this.far2) {
      // Far band: keep last heading, cheap straight-line step only.
      this.cheapStep(ped, dt);
      return;
    }
    const bucket = (ped as any)._staggerBucket === 1 ? 1 : 0;
    if (((this.game.frame ?? 0) & 1) === bucket) {
      this.thinking++;
      this.depth++;
      try { prev(ped, dt); } finally { this.depth--; }
      return;
    }
    this.cheapStep(ped, dt);
  }

  /** Move along the last heading at the last speed, then pose the model. */
  private cheapStep(ped: Ped, dt: number): void {
    const pos = ped.position;
    const v = ped.cur;
    pos.x += Math.sin(ped.yaw + ped.steerCur) * v * dt;
    pos.z += Math.cos(ped.yaw + ped.steerCur) * v * dt;
    if (this.ps) this.ps.confine(pos);
    pos.y += (groundY(pos.x, pos.z) - pos.y) * Math.min(1, 14 * dt);
    this.cheapSteps++;
    if (this.ps) this.ps.syncVisual(ped, dt, v);
  }

  update(dt: number): void {
    void dt;
    if (!this.prevUpdatePed) this.wrapPeds();
    const scale = (this.game as any).snoozeTable?.radiusScale ?? 1;
    const far = FAR * (scale > 0 ? scale : 1);
    this.far2 = far * far;
    const cam = this.game.gfx?.camera;
    if (cam) {
      cam.getWorldPosition(this.camTmp);
      this.camX = this.camTmp.x;
      this.camZ = this.camTmp.z;
    }
    const ps = this.ps ?? ((this.game as any).pedestrians as PedSys | undefined);
    const peds = ps?.peds;
    this.passes++;
    this.thinking = 0;
    this.cheapSteps = 0;
    if (!peds || !peds.length) {
      this.total = this.near = this.mid = this.far = 0;
      return;
    }
    this.total = peds.length;
    this.near = this.mid = this.far = 0;
    for (let i = 0; i < peds.length; i++) {
      const ped = peds[i];
      (ped as any)._staggerBucket = i & 1;
      const dx = ped.position.x - this.camX, dz = ped.position.z - this.camZ;
      const d2 = dx * dx + dz * dz;
      if (d2 <= NEAR2) this.near++;
      else if (d2 > this.far2) this.far++;
      else this.mid++;
    }
  }

  dispose(): void {
    if (this.ps && this.prevUpdatePed) {
      this.ps.updatePed = this.prevUpdatePed;
      delete (this.ps as any).__pedUpdateStaggerWrapped;
    }
    this.ps = null;
    this.prevUpdatePed = null;
    delete (this.game as any).pedUpdateStagger;
  }

  debug() {
    return {
      active: this.prevUpdatePed !== null && this.total > 0,
      visible: this.near > 0 || this.mid > 0,
      total: this.total,
      near: this.near,
      mid: this.mid,
      far: this.far,
      thinking: this.thinking,
      cheapSteps: this.cheapSteps,
      passes: this.passes,
    };
  }
}
