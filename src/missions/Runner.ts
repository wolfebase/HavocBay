/**
 * Somebody who runs away on foot along a pavement: seen, never through a house, and out of breath after a while, so the player always gets them.
 * (Spin Cycle's shopkeeper was an arrow without a person, ran through buildings and never got tired.)
 */
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { groundY, type Vec } from './Geo';
import type { Run } from './types';

/** they start to run when the player is this close */
export const NOTICE = 45;
/** m/s after `ran` seconds; the player runs 8.2 */
export const fleeSpeed = (ran: number) => (ran < 6 ? 5.2 : Math.max(2, 5.2 - (ran - 6) * 0.4));

export class Runner {
  x: number; z: number;
  private ran = 0; private dir = 0;
  model: CharacterModel | null = null;
  get y() { return groundY(this.x, this.z); }
  /** runs along z between z0 and z1 */
  constructor(at: Vec, private z0: number, private z1: number) { this.x = at.x; this.z = at.z; }

  show(r: Run) {
    r.vars.keeper = this; // the talk after the chase turns to him (Contacts.ts)
    const m = (this.model = new CharacterModel(MODELS.man));
    m.applyLook(randomLook('worker', false, () => 0.55));
    m.object.position.set(this.x, groundY(this.x, this.z), this.z);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    r.game.gfx.scene.add(m.object);
    r.onEnd(() => this.hide(r));
  }
  hide(r: Run) { if (this.model) { r.game.gfx.scene.remove(this.model.object); this.model = null; } delete r.vars.keeper; }

  /** a calm walk along the same line (somebody to follow); true at its end */
  walk(v: number, dt: number): boolean {
    this.z = Math.max(this.z0, Math.min(this.z1, this.z + v * dt));
    const m = this.model, end = v < 0 ? this.z <= this.z0 : this.z >= this.z1;
    if (m) { m.object.position.set(this.x, groundY(this.x, this.z), this.z); m.object.rotation.y = v > 0 ? 0 : Math.PI; m.locomote(end ? 0 : Math.abs(v)); m.update(dt); }
    return end;
  }

  /** returns the distance to the player */
  update(px: number, pz: number, dt: number): number {
    const d = Math.hypot(px - this.x, pz - this.z);
    let v = 0;
    if (d < NOTICE || this.ran > 0) {
      if (!this.dir) this.dir = this.z >= pz ? 1 : -1;
      if (d < NOTICE) { this.ran += dt; v = fleeSpeed(this.ran); }
      this.z += this.dir * v * dt;
      if (this.z >= this.z1 || this.z <= this.z0) { this.z = Math.max(this.z0, Math.min(this.z1, this.z)); v = 0; } // the end of the street: gives up
    }
    const m = this.model;
    if (m) {
      m.object.position.set(this.x, groundY(this.x, this.z), this.z);
      if (this.dir) m.object.rotation.y = this.dir > 0 ? 0 : Math.PI;
      m.locomote(v); m.update(dt);
    }
    return d;
  }
}
