import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';
import type { LookKind } from '../entities/CharacterModel';
import * as LY from '../world/Layout';
import type { Ped, PedState } from './PedTypes';
import { G, groundY } from './PedTypes';
import type { Pedestrians } from './Pedestrians';
import { P, HALF, EXT, RH, INNER, CS, SLAB, cornerIdx, clampB, rnd, angDiff, ringSnap, edgePoint } from './PedCommon';


/** Sidewalk-ring routing, goals and crossings (mixed into Pedestrians.prototype). */
export const routeMethods = {
  // ------------------------------------------------------------------ routing (sidewalk ring of each block, crossings at corners)
  setTarget(this: Pedestrians, p: Ped) {
    const [sx, sz] = CS[p.ci], h = RH + p.lat;
    p.tx = (p.bi + 0.5) * P + sx * h;
    p.tz = (p.bj + 0.5) * P + sz * h;
    p.final = false;
    const g = p.goal;
    if (g && g.phase === 0 && g.bi === p.bi && g.bj === p.bj && (p.dir > 0 ? (p.ci + 3) % 4 : p.ci) === g.edge) {
      const ep = edgePoint(p.bi, p.bj, g.edge, g.s, h);
      const ax = ep.x - p.position.x, az = ep.z - p.position.z, cx = p.tx - p.position.x, cz = p.tz - p.position.z;
      if (ax * cx + az * cz > 0 && ax * ax + az * az <= cx * cx + cz * cz + 0.01) { p.tx = ep.x; p.tz = ep.z; p.final = true; }
    }
  },

  /** Back onto the sidewalk ring of the block the ped is in (keeps the current goal). */
  reanchor(this: Pedestrians, p: Ped) {
    if (p.home) { p.arrive = null; p.speedOv = 0; p.final = false; this.rural.next(p); return; }
    const x = p.position.x, z = p.position.z;
    p.arrive = null; p.speedOv = 0; p.final = false;
    if (z > LY.OUTER - 0.5 && Math.abs(x) < EXT + 60) {
      // boardwalk / beach: stroll along it
      p.mode = 'line'; p.state = 'walk';
      const z0 = Math.max(LY.OUTER + 1.5, z);
      p.tx = Math.max(-440, Math.min(440, x + rnd(50, 150))); p.tz = z0;
      p.lx = Math.max(-440, Math.min(440, x - rnd(50, 150))); p.lz = z0;
      return;
    }
    p.mode = 'ring';
    p.bi = clampB(Math.floor(x / P));
    p.bj = clampB(Math.floor(z / P));
    const ring = ringSnap(p.bi, p.bj, x, z, p.lat);
    p.ci = p.dir > 0 ? (ring.e + 1) % 4 : ring.e;
    this.setTarget(p);
    p.state = 'walk';
  },

  returnToRing(this: Pedestrians, p: Ped) {
    const x = p.position.x, z = p.position.z;
    if (z > LY.OUTER - 0.5 || Math.abs(x) > EXT + 14) { this.reanchor(p); return; }
    const bi = clampB(Math.floor(x / P)), bj = clampB(Math.floor(z / P)), sn = ringSnap(bi, bj, x, z, p.lat);
    if ((sn.x - x) ** 2 + (sn.z - z) ** 2 < 2.3) { this.reanchor(p); return; }
    p.mode = 'direct'; p.tx = sn.x; p.tz = sn.z; p.arrive = (q) => this.reanchor(q); p.state = 'walk'; p.stuck = 0; p.dprev = 1e9;
  },

  /** An activity ended: choose the next goal and rejoin the sidewalk network. */
  resume(this: Pedestrians, p: Ped) {
    p.state = 'walk'; p.cur = 0;
    if (p.home) { this.rural.next(p); return; }
    this.beh.assign(p);
    this.returnToRing(p);
  },

  arrive(this: Pedestrians, p: Ped) {
    if (p.mode === 'line') { const x = p.tx, z = p.tz; p.tx = p.lx; p.tz = p.lz; p.lx = x; p.lz = z; return; }
    if (p.mode === 'direct') {
      const cb = p.arrive;
      p.arrive = null; p.speedOv = 0;
      if (cb) cb(p);
      else if (p.goal && p.goal.phase === 1) this.beh.begin(p);
      else this.reanchor(p);
      return;
    }
    if (p.state === 'cross') {
      // arrived on the far side: adopt neighbour block
      const [sx, sz] = CS[p.ci];
      const horizontal = p.tx !== (p.bi + 0.5) * P + sx * (RH + p.lat);
      if (horizontal) { p.bi += sx; p.ci = cornerIdx(-sx, sz); } else { p.bj += sz; p.ci = cornerIdx(sx, -sz); }
      p.state = 'walk';
      p.cross = null;
    }
    this.arriveRing(p);
  },

  /** The ped stands on corner p.ci (or on its goal entry point): cross, turn, or start the goal's last leg. */
  arriveRing(this: Pedestrians, p: Ped) {
    if (p.final) { this.enterGoal(p); return; }
    const g = p.goal, [sx, sz] = CS[p.ci];
    let axis: 'x' | 'z' | null = null;
    if (g && g.phase === 0 && (g.bi !== p.bi || g.bj !== p.bj)) {
      const dxs = Math.sign(g.bi - p.bi), dzs = Math.sign(g.bj - p.bj);
      const okx = dxs !== 0 && sx === dxs, okz = dzs !== 0 && sz === dzs;
      if (okx && okz) axis = Math.abs(g.bi - p.bi) >= Math.abs(g.bj - p.bj) ? 'x' : 'z';
      else if (okx) axis = 'x'; else if (okz) axis = 'z';
    } else if (!g && Math.random() < 0.22) axis = Math.random() < 0.5 ? 'x' : 'z';
    if (axis && this.beginCross(p, axis)) return;
    this.pickDir(p);
    p.ci = (p.ci + p.dir + 4) % 4;
    p.hops++;
    if (!p.goal && p.hops >= 3 && Math.random() < 0.5 && !p.jog) this.beh.assign(p);
    this.setTarget(p);
    if (!p.goal && !p.jog && Math.random() < 0.1) { p.state = 'idle'; p.timer = rnd(2, 6); }
  },

  pickDir(this: Pedestrians, p: Ped) {
    const g = p.goal, c = p.ci;
    if (g && g.phase === 0) {
      if (g.bi === p.bi && g.bj === p.bj) {
        const kp = (g.edge - c + 4) % 4, km = (c + 3 - g.edge + 4) % 4;
        p.dir = kp < km ? 1 : kp > km ? -1 : (Math.random() < 0.5 ? 1 : -1);
        return;
      }
      const dxs = Math.sign(g.bi - p.bi), dzs = Math.sign(g.bj - p.bj);
      const useful = (ci: number) => { const [sx, sz] = CS[ci]; return (dxs !== 0 && sx === dxs) || (dzs !== 0 && sz === dzs); };
      const a = useful((c + 1) % 4), b = useful((c + 3) % 4);
      if (a !== b) { p.dir = a ? 1 : -1; return; }
    }
    if (Math.random() < 0.08) p.dir = p.dir > 0 ? -1 : 1;
  },

  enterGoal(this: Pedestrians, p: Ped) {
    const g = p.goal!;
    g.phase = 1; p.final = false;
    if ((g.dx - p.position.x) ** 2 + (g.dz - p.position.z) ** 2 < 0.64) { this.beh.begin(p); return; }
    p.mode = 'direct'; p.tx = g.dx; p.tz = g.dz; p.arrive = null; p.stuck = 0; p.dprev = 1e9;
  },

  /** Start crossing the road next to corner p.ci along `axis` (waiting for the walk phase unless jaywalking). */
  beginCross(this: Pedestrians, p: Ped, axis: 'x' | 'z'): boolean {
    const [sx, sz] = CS[p.ci], useX = axis === 'x';
    const nbi = p.bi + (useX ? sx : 0), nbj = p.bj + (useX ? 0 : sz);
    if (nbi < -HALF || nbi >= HALF || nbj < -HALF || nbj >= HALF) return false;
    const h = RH + p.lat;
    const tx = (nbi + 0.5) * P + (useX ? -sx : sx) * h, tz = (nbj + 0.5) * P + (useX ? sz : -sz) * h;
    const ix = p.bi + (sx > 0 ? 1 : 0), iz = p.bj + (sz > 0 ? 1 : 0);
    // pedestrians moving along x cross the road whose cars travel along z, and vice versa
    const c = { axis: (useX ? 'z' : 'x') as 'x' | 'z', ix, iz, tx, tz };
    if (p.jay || this.beh.canCross(c.axis, ix, iz)) { p.cross = c; this.startCross(p); return true; }
    this.beh.setAct(p, 'waitcross', 0, Math.atan2(tx - p.position.x, tz - p.position.z));
    p.cross = c;
    return true;
  },
  startCross(this: Pedestrians, p: Ped) {
    const c = p.cross;
    if (!c) { this.reanchor(p); return; }
    p.act = 'none'; p.lookYaw = null; p.state = 'cross'; p.tx = c.tx; p.tz = c.tz; p.mode = 'ring'; p.final = false;
  },

};
export type RouteMethods = typeof routeMethods;
