import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';

/**
 * Take Cover (S422 / C1): press V on foot to snap behind the nearest wall, crate or
 * parked car. A/D slides along the wall, right mouse peeks (stands up, targetY
 * rises), blind fire maxes weapon bloom, and V / sprint / stepping away leaves.
 * Combat AI already aims at game.player.targetY, so crouched cover lowers the
 * aim point automatically. Rays only on V press and on throttled edge checks.
 */
const RAY_LEN = 2.5;
const OFF = 0.45; // capsule centre kept off the surface
const SLIDE_SPEED = 1.6;
const EDGE_EVERY = 0.125; // ~8 Hz edge / cover-presence checks while sliding

export class PlayerCover implements System {
  private game: Game;
  inCover = false;
  low = false;
  slides = 0;
  private nx = 0; // cover normal, pointing from surface toward the player
  private nz = 1;
  private tx = 1; // wall tangent the player faces while in cover
  private tz = 0;
  private anchor = new THREE.Vector3(); // feet position pinned to the cover line
  private edgeT = 0;
  private prevW = false;
  private prevS = false;
  private camFrom = 0;
  private camTo = 0;
  private camT = 1; // 1 = ease finished
  private lastSlideDir = 0;
  private chip: HTMLDivElement | null = null;
  private chipShown = false;
  private _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
  private _cand = new THREE.Vector3();
  private edgeBlocked = false;
  private _probe = new THREE.Vector3();

  constructor(game: Game) {
    this.game = game;
    (game as any).cover = this;
    this.buildChip();
    game.bus.on('shot', (e: any) => {
      if (this.inCover && e.byPlayer && !game.player.aimHold) {
        const w = (game as any).weapons;
        if (w) w.bloom = 1; // blind fire: full spread bloom for the next shot
      }
    });
  }

  debug() {
    return { active: true, visible: this.chipShown, inCover: this.inCover, low: this.low, slides: this.slides };
  }

  private buildChip() {
    this.chip = document.createElement('div');
    this.chip.id = 'cover-chip';
    this.chip.textContent = 'IN COVER · A/D slide · RMB peek · V leave';
    this.chip.style.cssText =
      'position:fixed;left:50%;bottom:88px;transform:translateX(-50%);z-index:60;pointer-events:none;' +
      'font:600 13px/1.4 system-ui,sans-serif;letter-spacing:.12em;color:#cfe8ff;' +
      'background:rgba(10,26,44,.72);border:1px solid rgba(120,190,255,.65);border-radius:999px;padding:7px 14px;';
    this.chip.style.display = 'none';
    (document.getElementById('chips') ?? document.getElementById('ui') ?? document.body).appendChild(this.chip);
  }

  private setChip(on: boolean) {
    if (on === this.chipShown || !this.chip) return;
    this.chipShown = on;
    this.chip.style.display = on ? '' : 'none';
  }

  private modeIsPlay(): boolean {
    const ui = document.getElementById('ui');
    return !ui || ui.dataset.mode === 'play';
  }

  /** cast a horizontal ray at chest height; returns toi or -1, fills out normal */
  private rayAt(x: number, y: number, z: number, dx: number, dz: number, len: number, out: { x: number; z: number }): number {
    this._ray.origin.x = x; this._ray.origin.y = y; this._ray.origin.z = z;
    this._ray.dir.x = dx; this._ray.dir.y = 0; this._ray.dir.z = dz;
    const hit = this.game.world.castRayAndGetNormal(this._ray, len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.game.player.collider, undefined, (c) => c.parent() !== this.game.player.body);
    if (!hit) return -1;
    out.x = hit.normal.x; out.z = hit.normal.z;
    return hit.timeOfImpact;
  }

  /** is cover still present at (x,z)? ray out from 1.2 m off the wall toward the surface */
  private coverAt(x: number, z: number): boolean {
    return this.rayAt(x + this.nx * 1.2, this.anchor.y + 1.0, z + this.nz * 1.2, -this.nx, -this.nz, 1.2, this._n) >= 0;
  }
  private _n = { x: 0, z: 0 };

  private tryEnter() {
    const g = this.game, p = g.player;
    if (p.vehicle || p.frozen || p.health <= 0 || !this.modeIsPlay()) return;
    const y = p.position.y + 1.0;
    let bestToi = Infinity, bestNx = 0, bestNz = 1;
    // 8 horizontal rays around the player
    for (let k = 0; k < 8; k++) {
      const a = (k * Math.PI) / 4;
      const dx = Math.sin(a), dz = Math.cos(a);
      const toi = this.rayAt(p.position.x, y, p.position.z, dx, dz, RAY_LEN, this._n);
      if (toi >= 0 && toi < bestToi) {
        // normal should point back toward the player
        let nx = -this._n.x, nz = -this._n.z;
        const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
        if (nx * dx + nz * dz > 0) { nx = -nx; nz = -nz; }
        bestToi = toi; bestNx = nx; bestNz = nz;
      }
    }
    // parked cars within reach are cover too (walls the ray may have missed at glancing angles)
    for (const v of g.vehicles) {
      if (v.destroyed || v.driver === 'player' || Math.abs(v.speed) > 2) continue;
      const dx = p.position.x - v.position.x, dz = p.position.z - v.position.z;
      if (dx * dx + dz * dz > 6.25) continue;
      const f = v.forward();
      const rx = -f.z, rz = f.x; // car's right side (-X for a +Z-facing car)
      const along = dx * f.x + dz * f.z, side = dx * rx + dz * rz;
      if (Math.abs(along) < v.spec.hz + 0.6 && Math.abs(side) < v.spec.hx + 0.6) {
        const pen = Math.abs(side) <= Math.abs(along) - 0 ? Math.max(0, v.spec.hx - Math.abs(side)) : Math.max(0, v.spec.hz - Math.abs(along));
        if (pen < bestToi) {
          bestToi = Math.max(0.15, pen);
          if (Math.abs(side) < Math.abs(along)) { bestNx = Math.sign(side || 1) * rx; bestNz = Math.sign(side || 1) * rz; }
          else { bestNx = Math.sign(along || 1) * f.x; bestNz = Math.sign(along || 1) * f.z; }
        }
      }
    }
    if (!isFinite(bestToi)) {
      g.hud?.toast?.('NO COVER', 'get closer to a wall or parked car');
      return;
    }
    this.nx = bestNx; this.nz = bestNz;
    this.tx = -this.nz; this.tz = this.nx; // tangent, perpendicular to the normal
    // The surface lies bestToi from the player along -normal; the capsule sits OFF from it.
    this.anchor.set(p.position.x - this.nx * bestToi + this.nx * OFF, p.position.y, p.position.z - this.nz * bestToi + this.nz * OFF);
    p.teleport(this.anchor);
    p.velocity.set(0, 0, 0);
    p.facing = Math.atan2(this.tx, this.tz);
    // low cover? a ray at 1.4 m toward the surface that misses means the cover is under chest height
    this.low = this.rayAt(this.anchor.x, this.anchor.y + 1.4, this.anchor.z, -this.nx, -this.nz, 1.2, this._n) < 0;
    p.crouch = this.low;
    this.inCover = true;
    this.edgeBlocked = false;
    this.slides = 0;
    this.lastSlideDir = 0;
    this.edgeT = 0;
    this.prevW = g.input.down('KeyW');
    this.prevS = g.input.down('KeyS');
    // ease the camera toward looking along the wall, at most 0.4 rad
    this.camFrom = g.camYaw;
    let want = Math.atan2(this.tx, this.tz) - Math.PI;
    let d = Math.atan2(Math.sin(want - this.camFrom), Math.cos(want - this.camFrom));
    d = Math.max(-0.4, Math.min(0.4, d));
    this.camTo = this.camFrom + d;
    this.camT = 0;
    this.setChip(true);
  }

  private exit() {
    if (!this.inCover) return;
    this.inCover = false;
    this.game.player.crouch = false;
    this.setChip(false);
  }

  update(dt: number) {
    const g = this.game, p = g.player, input = g.input;
    if (input.pressed('KeyV') && (this.inCover || !(g as any).melee?.kickable?.())) { // somebody or a car right in front: V is a kick
      if (this.inCover) this.exit();
      else this.tryEnter();
    }
    if (!this.inCover) return;
    if (p.vehicle || p.frozen || p.health <= 0 || !this.modeIsPlay() || input.down('ShiftLeft')) { this.exit(); return; }

    // W / S away from the wall (camera-facing) leaves cover
    const w = input.down('KeyW'), s = input.down('KeyS');
    const fx = -Math.sin(g.camYaw), fz = -Math.cos(g.camYaw); // camera forward
    const dot = fx * this.nx + fz * this.nz;
    if (w && !this.prevW && dot > 0.3) { this.exit(); return; }
    if (s && !this.prevS && dot < -0.3) { this.exit(); return; }
    this.prevW = w; this.prevS = s;

    // peek: aiming stands the player up; dropping aim restores crouch in low cover
    if (p.aimHold) { if (this.low) p.crouch = false; }
    else if (this.low) p.crouch = true;

    // camera ease on entry only
    if (this.camT < 1) {
      this.camT = Math.min(1, this.camT + dt / 0.3);
      g.camYaw = this.camFrom + (this.camTo - this.camFrom) * (1 - Math.cos(this.camT * Math.PI * 0.5));
    }

    // slide along the wall tangent (player's right = (-tz, tx) for facing (tx,tz))
    const dir = (input.down('KeyD') ? 1 : 0) - (input.down('KeyA') ? 1 : 0);
    if (dir !== 0) {
      if (dir !== this.lastSlideDir) { if (this.lastSlideDir !== 0) this.slides++; this.lastSlideDir = dir; }
      this.edgeT += dt;
      const rx = -this.tz * dir, rz = this.tx * dir; // slide direction
      this._cand.set(this.anchor.x + rx * SLIDE_SPEED * dt, this.anchor.y, this.anchor.z + rz * SLIDE_SPEED * dt);
      // ~8 Hz: probe 0.3 m past the candidate for cover; hold at the edge once found
      if (this.edgeT >= EDGE_EVERY) {
        this.edgeT = 0;
        this._probe.set(this._cand.x + rx * 0.3, this._cand.y, this._cand.z + rz * 0.3);
        this.edgeBlocked = !this.coverAt(this._probe.x, this._probe.z);
      }
      if (!this.edgeBlocked) this.anchor.copy(this._cand);
    } else {
      this.lastSlideDir = 0;
    }
    // pin the capsule to the cover line (physics runs before this update)
    p.teleport(this.anchor);
    p.velocity.set(0, 0, 0);
    p.facing = Math.atan2(this.tx, this.tz);
  }
}
