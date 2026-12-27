import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Ped, Pedestrians } from './Pedestrians';
import { OBST_CELL, sidewalkObstacles } from '../world/SidewalkObstacles';
import { PITCH, HALF } from '../world/Layout';

/** Local steering around sidewalk furniture (circle index from the world lane), parked cars and other peds.
 *  Each walking ped scans a short lookahead every ~0.2 s (staggered), picks the first blocking circle on its swept line and
 *  arcs around it on the side with more sidewalk room; `steerCur` is eased every frame so the heading blends instead of jittering.
 *  The few nearest circles are cached per ped for a hard push-out so nobody ever ends up inside a lamp post. No per-frame allocation. */
const BAND_LO = 27.8, BAND_HI = 31.7; // allowed distance from block centre while on the sidewalk (kerb at 32, shopfronts at 27.5)
const _f = new THREE.Vector3();

export class PedAvoid {
  /** peds currently arcing around something (debug) */
  avoiding = 0;
  constructor(private game: Game, private ps: Pedestrians) {}

  /** advance one ped; returns a speed multiplier (<1 in pinch points). `moving` = it wants to walk this frame. */
  step(p: Ped, dt: number, moving: boolean): number {
    p.avoidCd -= dt;
    if (!moving) { p.steer = 0; p.slow = 1; p.obN = 0; }
    else if (p.avoidCd <= 0) { p.avoidCd = 0.18 + (p.phase % 1) * 0.06; this.query(p); }
    p.steerCur += (p.steer - p.steerCur) * Math.min(1, (p.state === 'flee' ? 9 : 5) * dt);
    if (Math.abs(p.steerCur) < 0.002) p.steerCur = 0;
    // hard push-out of cached circles (cheap safety net)
    const ob = p.ob, pos = p.position;
    for (let i = 0; i < p.obN; i++) {
      const dx = pos.x - ob[i * 3], dz = pos.z - ob[i * 3 + 1], r = ob[i * 3 + 2] + 0.2, d2 = dx * dx + dz * dz;
      if (d2 < r * r && d2 > 1e-6) { const d = Math.sqrt(d2), k = (r - d) / d; pos.x += dx * k; pos.z += dz * k; }
    }
    return p.slow;
  }

  private query(p: Ped) {
    const px = p.position.x, pz = p.position.z, flee = p.state === 'flee';
    const L = flee ? 1.8 : 3.0;
    const hx = Math.sin(p.yaw), hz = Math.cos(p.yaw), nx = hz, nz = -hx; // n = right-hand side
    let bAlong = 1e9, bLat = 0, bR = 0, slow = 1;
    p.obN = 0;
    const consider = (x: number, z: number, r: number, cache: boolean) => {
      const rx = x - px, rz = z - pz, along = rx * hx + rz * hz;
      if (cache && p.obN < 4 && rx * rx + rz * rz < (r + 1.8) * (r + 1.8)) { const k = p.obN++ * 3; p.ob[k] = x; p.ob[k + 1] = z; p.ob[k + 2] = r; }
      if (along < -r * 0.5 || along > L + r) return;
      const lat = rx * nx + rz * nz;
      if (Math.abs(lat) >= r + 0.35) return;
      if (along < bAlong) { bAlong = along; bLat = lat; bR = r; }
    };
    const cx0 = Math.floor(px / OBST_CELL), cz0 = Math.floor(pz / OBST_CELL);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
      const arr = sidewalkObstacles(cx0 + a, cz0 + b);
      for (let i = 0; i < arr.length; i += 3) consider(arr[i], arr[i + 1], arr[i + 2], true);
    }
    // other pedestrians (own group walks side by side on purpose)
    for (const q of this.ps.peds) {
      if (q === p || (q.group && q.group === p.group) || q.state === 'tumble' || q.state === 'down' || q.state === 'dead') continue;
      const rx = q.position.x - px, rz = q.position.z - pz;
      if (rx * rx + rz * rz > 16) continue;
      const along = rx * hx + rz * hz, lat = rx * nx + rz * nz;
      if (along > 0.2 && along < 1.4 && Math.abs(lat) < 0.5) slow = Math.min(slow, 0.6);
      consider(q.position.x, q.position.z, 0.3, false);
    }
    const waiting = (this.game as any).missions?.people?.here as { x: number; z: number }[] | undefined; // the job givers (missions/Contacts.ts)
    if (waiting) for (let i = 0; i < waiting.length; i++) if (Math.abs(waiting[i].x - px) < 5 && Math.abs(waiting[i].z - pz) < 5) consider(waiting[i].x, waiting[i].z, 0.6, true);
    // parked / slow cars (three circles along the body)
    const vs = this.game.vehicles;
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i];
      if (v.destroyed || Math.abs(v.speed) > 2) continue;
      const vp = v.position;
      if (Math.abs(vp.x - px) > 8 || Math.abs(vp.z - pz) > 8) continue;
      v.forward(_f);
      const s = v.spec.hz * 0.55, r = v.spec.hx + 0.2;
      consider(vp.x, vp.z, r, false); consider(vp.x + _f.x * s, vp.z + _f.z * s, r, false); consider(vp.x - _f.x * s, vp.z - _f.z * s, r, false);
    }
    if (bAlong > 1e8) { p.steer = 0; p.slow = slow; return; }
    // choose the side
    const need = bR + 0.5 - Math.abs(bLat);
    let sg = bLat >= 0 ? -1 : 1;
    const i = Math.floor(px / PITCH), j = Math.floor(pz / PITCH);
    if (i >= -HALF && i < HALF && j >= -HALF && j < HALF) {
      const dx = px - (i + 0.5) * PITCH, dz = pz - (j + 0.5) * PITCH, hh = Math.max(Math.abs(dx), Math.abs(dz));
      if (hh > 26 && hh < 33) {
        const od = Math.abs(dx) >= Math.abs(dz) ? nx * Math.sign(dx) : nz * Math.sign(dz); // outward component of the right-hand vector
        if (Math.abs(od) > 0.3) {
          const ok = (s: number) => { const h2 = hh + s * need * od; return h2 > BAND_LO && h2 < BAND_HI; };
          if (Math.abs(bLat) < 0.12) { // dead centre: take the side with more room
            const toRoad = BAND_HI - hh, toWall = hh - BAND_LO;
            sg = (toRoad > toWall ? 1 : -1) * Math.sign(od);
          }
          if (!ok(sg)) { if (ok(-sg)) sg = -sg; else slow = Math.min(slow, 0.5); }
        }
      }
    }
    p.steer = sg * Math.min(0.9, Math.atan2(need + 0.1, Math.max(bAlong - bR * 0.3, 0.9)));
    p.slow = slow;
  }
}
