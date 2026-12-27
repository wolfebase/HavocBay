import * as THREE from 'three';
import type { Game } from '../core/Game';
import { IS_TOUCH } from '../core/Tier';
import { los } from '../ai/Cover';

/** thumbs get a wide, strong pull that also works without the AIM button; a mouse only gets a nudge while aiming */
const CONE = IS_TOUCH ? 0.6 : 0.21, RANGE = 80, PULL = IS_TOUCH ? 9 : 3.5, BEND = IS_TOUCH ? 0.07 : 0.016;
const _e = new THREE.Vector3(), _f = new THREE.Vector3();

export const chestOf = (t: any, out: THREE.Vector3) => out.set(t.position.x, t.position.y + (t.crouched ? 0.75 : Math.min(1.25, (t.height ?? 1.8) * 0.7)), t.position.z);

/**
 * Keeps one target while the player fights it. The old assist re-picked the smallest angle every frame, so two enemies side by side
 * pulled the view back and forth, it fought the mouse, and a thumb that only tapped FIRE got no help at all.
 */
export class AimAssist {
  target: any = null;
  private pickT = 0;
  private fireT = 0;

  constructor(private game: Game) {}

  /** the trigger was pulled: phones hold their target a moment without the AIM button */
  fired() { if (IS_TOUCH) this.fireT = 0.5; }

  private angle(t: any, fwd: THREE.Vector3): number {
    const c = this.game.gfx.camera.position;
    chestOf(t, _e).sub(c);
    const d = _e.length();
    return d > RANGE || d < 0.8 ? 9 : Math.acos(Math.min(1, _e.dot(fwd) / d));
  }

  private pick(fwd: THREE.Vector3) {
    const g = this.game, pp = g.player.position, list: any[] = (g as any).targets?.list ?? [];
    let best: any = null, bs = 1e9;
    for (let i = 0; i < list.length; i++) {
      const t = list[i];
      if (!t.alive || t.avoid || !('hostile' in t) || t.hostile === false) continue;
      const a = this.angle(t, fwd);
      if (a > CONE) continue;
      const d = Math.hypot(t.position.x - pp.x, t.position.z - pp.z);
      const s = a + d * 0.004 - (t === this.target ? 0.08 : 0);
      if (s < bs && los(g, g.gfx.camera.position, chestOf(t, _e))) { bs = s; best = t; }
    }
    this.target = best;
  }

  /** turn the view towards the target; `aiming` = the aim button is held */
  update(dt: number, aiming: boolean, wantFire: boolean) {
    const g = this.game;
    this.fireT -= dt; this.pickT -= dt;
    if (IS_TOUCH && wantFire) this.fireT = 0.35;
    if (!aiming && this.fireT <= 0) { this.target = null; this.pickT = 0; return; }
    const cam = g.gfx.camera, fwd = cam.getWorldDirection(_f);
    if (this.pickT <= 0 || (this.target && !this.target.alive)) { this.pickT = 0.12; this.pick(fwd); }
    const t = this.target;
    if (!t) return;
    chestOf(t, _e).sub(cam.position).normalize();
    const yaw = Math.atan2(-_e.x, -_e.z), pitch = Math.asin(THREE.MathUtils.clamp(-_e.y, -1, 1));
    const dy = Math.atan2(Math.sin(yaw - g.camYaw), Math.cos(yaw - g.camYaw)), dp = pitch - g.camPitch;
    // the player's own hand always wins: a clear push away from the target lets go
    const push = Math.abs(g.input.mouseDX) + Math.abs(g.input.mouseDY), k = Math.min(1, PULL * dt) / (1 + push * (IS_TOUCH ? 0.05 : 0.2));
    g.camYaw += dy * k;
    g.camPitch = THREE.MathUtils.clamp(g.camPitch + dp * k, -0.35, 1.25);
  }

  /** a shot that would pass just beside a target is bent onto it. Returns true when it moved `aim`. */
  bend(aim: THREE.Vector3): boolean {
    const g = this.game, cam = g.gfx.camera, fwd = cam.getWorldDirection(_f);
    if (!this.target || !this.target.alive) this.pick(fwd);
    const t = this.target;
    if (!t || !t.alive || this.angle(t, fwd) > BEND) return false;
    chestOf(t, aim);
    return true;
  }
}
