import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { PoliceHeli, type ShootTarget } from './Helicopter';

/**
 * Police helicopter dispatcher.
 *  - wanted >= 3: one helicopter, wanted 5: two. Replacement ~45 s after one is shot down (if still wanted).
 *  - ONE shared THREE.SpotLight (created once, never toggled -> no shader recompiles) follows the nearest heli's beam;
 *    every heli has its own cheap volumetric cone + ground disc.
 *  - Side effect (documented): while any police heli has line of sight to the player it sets `game.wanted.unseen = 0`
 *    so heat does not decay and the "evading" state never starts. Break line of sight (tunnels, under cover) to lose it.
 *  - Shootable targets live in `game.airTargets` (generic registry; Weapons.rayHit consults it).
 */
// Far-beam sleep, folded in from the deleted separate sleep system: a heli
// beyond 350 m from the camera holds one frozen beam snapshot instead of
// redrawing the cone + disc every frame. Never frozen while pursuing
// (line of sight), over the player, leaving, or within 60 m of the camera
// or the player; release uses 300 m camera hysteresis so it cannot flap.
// Pursuit, flight, vision and gunner live in Helicopter.ts and are untouched:
// this only skips updateBeam(1) for frozen helis and pins beamPt back.
const BEAM_FREEZE_R2 = 350 * 350;
const BEAM_RESTORE_R2 = 300 * 300; // 50 m hysteresis on the camera distance
const BEAM_GUARD_R2 = 60 * 60; // heli and beam point stay live within 60 m

interface FrozenBeam {
  frozen: THREE.Vector3; // snapshot of beamPt
  lamp: THREE.Vector3; // snapshot of the lamp at freeze time
  conePos: THREE.Vector3; coneQuat: THREE.Quaternion; coneScale: THREE.Vector3;
  discPos: THREE.Vector3; discQuat: THREE.Quaternion; discScale: THREE.Vector3;
}

function d2(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number): number {
  const dx = x1 - x2, dy = y1 - y2, dz = z1 - z2;
  return dx * dx + dy * dy + dz * dz;
}

export class PoliceHeliSystem implements System {
  helis: PoliceHeli[] = [];
  readonly light: THREE.SpotLight;
  private spawnCd = 0;
  private excess = 0;
  private leaveT = 0;
  private staged = false;
  private frozen = new Map<PoliceHeli, FrozenBeam>();

  constructor(private game: Game) {
    (game as any).airTargets ??= [];
    (game as any).policeHeli = this;
    this.light = new THREE.SpotLight(0xe6f0ff, 0, 180, 0.13, 0.5, 1.4);
    this.light.castShadow = false;
    game.gfx.scene.add(this.light, this.light.target);
    game.bus.on('explosion', (e) => { for (const h of this.helis) h.blast(e.position, 12); });
  }

  /**
   * A helicopter for a filmed chase: circles over the player's car with its searchlight on, no wanted level needed, never shoots.
   * stage(true) when the scene starts (it comes in from 120 m behind the camera), stage(false) on the cut: gone at once.
   */
  stage(on: boolean) {
    if (on === this.staged) return;
    this.staged = on;
    if (on && !this.helis.length) this.spawn(120);
    if (!on && ((this.game as any).wanted?.level ?? 0) < 3) for (const h of [...this.helis]) this.remove(h);
  }

  private spawn(far = 520) {
    const g = this.game, pp = g.player.position;
    // comes in from behind the camera
    const a = Math.PI / 2 - g.camYaw + (Math.random() - 0.5) * 1.6;
    const h = new PoliceHeli(g, new THREE.Vector3(pp.x + Math.cos(a) * far, 75, pp.z + Math.sin(a) * far), () => { this.spawnCd = Math.max(this.spawnCd, 45); });
    if (this.staged) h.low();
    this.helis.push(h);
    ((g as any).airTargets as ShootTarget[]).push(h);
  }

  /** One live draw from the current beamPt, then capture the pose it produced. */
  private freezeBeam(h: PoliceHeli): FrozenBeam {
    h.beam.update(h.lamp, h.beamPt, 1);
    h.beam.visible = true;
    h.model.glows.lamp.visible = true;
    const snap: FrozenBeam = {
      frozen: h.beamPt.clone(), lamp: h.lamp.clone(),
      conePos: h.beam.cone.position.clone(), coneQuat: h.beam.cone.quaternion.clone(), coneScale: h.beam.cone.scale.clone(),
      discPos: h.beam.disc.position.clone(), discQuat: h.beam.disc.quaternion.clone(), discScale: h.beam.disc.scale.clone(),
    };
    this.frozen.set(h, snap);
    return snap;
  }

  /** Pin beamPt and the cone/disc transforms back to the freeze-time snapshot. */
  private holdBeam(h: PoliceHeli, snap: FrozenBeam): void {
    h.beamPt.copy(snap.frozen);
    h.beam.cone.position.copy(snap.conePos);
    h.beam.cone.quaternion.copy(snap.coneQuat);
    h.beam.cone.scale.copy(snap.coneScale);
    h.beam.disc.position.copy(snap.discPos);
    h.beam.disc.quaternion.copy(snap.discQuat);
    h.beam.disc.scale.copy(snap.discScale);
    h.beam.visible = true;
    h.model.glows.lamp.visible = true;
  }

  private remove(h: PoliceHeli) {
    this.frozen.delete(h);
    const i = this.helis.indexOf(h);
    if (i >= 0) this.helis.splice(i, 1);
    const t = (this.game as any).airTargets as ShootTarget[];
    const j = t.indexOf(h);
    if (j >= 0) t.splice(j, 1);
    h.dispose();
  }

  update(dt: number) {
    const g = this.game, lvl = (g as any).wanted?.level ?? 0;
    const want = g.dead ? 0 : lvl >= 5 ? 2 : lvl >= 3 || this.staged ? 1 : 0;
    const active = this.helis.filter((h) => h.alive && !h.leaving);
    this.leaveT = want > 0 ? 0 : this.leaveT + dt;
    this.spawnCd -= dt;
    if (active.length < want && this.spawnCd <= 0) { this.spawn(); this.spawnCd = 6; }
    // stand down: wanted dropped / extra heli no longer needed
    this.excess = active.length > want ? this.excess + dt : 0;
    if (this.excess > 8 || (want === 0 && active.length && this.leaveT > 8)) { active[active.length - 1].leaving = true; this.excess = 4; }

    const cam = g.gfx.camera.position;
    let best: PoliceHeli | null = null, bd = Infinity;
    const pp = g.player.position;
    for (let i = this.helis.length - 1; i >= 0; i--) {
      const h = this.helis[i];
      h.update(dt, lvl);
      if (h.state === 'done' || (h.leaving && h.pos.distanceTo(pp) > 650)) { this.remove(h); continue; }
      // Far-beam sleep: decided here, in the same loop that draws the beam,
      // so the beam is never pinned by one system and redrawn by another.
      let snap = this.frozen.get(h);
      if (snap && (h.state !== 'fly' || h.leaving || h.sees
        || d2(h.pos.x, h.pos.y, h.pos.z, cam.x, cam.y, cam.z) <= BEAM_RESTORE_R2
        || d2(h.pos.x, h.pos.y, h.pos.z, pp.x, pp.y, pp.z) <= BEAM_GUARD_R2
        || d2(h.beamPt.x, h.beamPt.y, h.beamPt.z, pp.x, pp.y, pp.z) <= BEAM_GUARD_R2)) {
        this.frozen.delete(h); snap = undefined;
      }
      if (!snap && h.state === 'fly' && !h.leaving && !h.sees
        && d2(h.pos.x, h.pos.y, h.pos.z, cam.x, cam.y, cam.z) > BEAM_FREEZE_R2
        && d2(h.pos.x, h.pos.y, h.pos.z, pp.x, pp.y, pp.z) > BEAM_GUARD_R2
        && d2(h.beamPt.x, h.beamPt.y, h.beamPt.z, pp.x, pp.y, pp.z) > BEAM_GUARD_R2) {
        snap = this.freezeBeam(h);
      }
      if (snap) this.holdBeam(h, snap);
      else h.updateBeam(1);
      if (h.state === 'fly') {
        const d = h.pos.distanceTo(cam);
        if (d < bd) { bd = d; best = h; }
        g.frameBlips.push({ x: h.pos.x, z: h.pos.z, color: Math.floor(g.time * 3) % 2 ? '#ffffff' : '#3377ff' });
      }
    }
    const L = this.light;
    if (best) {
      const snap = this.frozen.get(best);
      if (snap) { L.position.copy(snap.lamp); L.target.position.copy(snap.frozen); }
      else { L.position.copy(best.lamp); L.target.position.copy(best.beamPt); }
      L.intensity = 60;
    } else L.intensity = 0;
  }
}
