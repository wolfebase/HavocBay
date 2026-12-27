/**
 * Rooftop parkour routes: chains of 4 adjacent flat mid-rise roofs (10-34 m), entered by an exterior switchback fire
 * escape on a non-street face of the first building (walkable: ramp colliders per flight, landings, rails), roofs
 * linked by timber planks across gaps (<= 6 m, gentle slope) or step blocks where roofs touch at different heights,
 * plus a stairwell bulkhead with a door on every route roof. roofRoutes() exports the routes for missions.
 * Deterministic selection without RNG (layout-stable).
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { BLOCK, SIDEWALK, PITCH } from './Layout';
import type { Plan, Part } from './BlockPlan';
import { DressKit, dressMaterial } from './DressKit';

export interface RoofRoute { id: string; start: [number, number, number]; nodes: Float32Array; roofs: number }
const ROUTES: RoofRoute[] = [];
/**
 * Rooftop routes (stable after City build): start = street foot of the fire escape (x, y, z); nodes = (x, y, z)
 * waypoints in order: per fire-escape flight its foot + head (the last head is the roof-level landing), then for each roof
 * its centre (walk level) and the connector midpoint (plank / stair) to the next roof.
 */
export function roofRoutes(): readonly RoofRoute[] { return ROUTES; }

const STEEL = 0x2a2c30, RAIL = 0x3a3c40, WOOD = 0x8a6a48, BULK = 0x9a958c;
const topOf = (p: Part) => p.y0 + p.h;

const plankOK = (gap: number, diff: number) => gap > 0.5 ? diff <= Math.max(0.45, 0.55 * gap) : diff <= 0.4;
const stairRun = (diff: number) => Math.max(1.5, diff / 0.72);
interface Link { j: number; axis: 'x' | 'z'; gap: number; lo: number; hi: number }

export function buildRoofRoutes(group: THREE.Group, world: RAPIER.World, plan: Plan, want = 3) {
  ROUTES.length = 0;
  const P = plan.parts;
  const cand: number[] = [];
  P.forEach((p, i) => { const t = topOf(p); if (p.top && !p.roof && !p.round && p.y0 < 1 && t >= 8 && t <= 40 && Math.min(p.w, p.d) >= 6) cand.push(i); });
  const links = new Map<number, Link[]>();
  for (const i of cand) links.set(i, []);
  for (let a = 0; a < cand.length; a++) for (let b = a + 1; b < cand.length; b++) {
    const p = P[cand[a]], q = P[cand[b]];
    if (Math.abs(p.x - q.x) > 60 || Math.abs(p.z - q.z) > 60) continue;
    const diff = Math.abs(topOf(p) - topOf(q));
    for (const axis of ['x', 'z'] as const) {
      const gap = axis === 'x' ? Math.abs(p.x - q.x) - (p.w + q.w) / 2 : Math.abs(p.z - q.z) - (p.d + q.d) / 2;
      const lo = axis === 'x' ? Math.max(p.z - p.d / 2, q.z - q.d / 2) : Math.max(p.x - p.w / 2, q.x - q.w / 2);
      const hi = axis === 'x' ? Math.min(p.z + p.d / 2, q.z + q.d / 2) : Math.min(p.x + p.w / 2, q.x + q.w / 2);
      if (gap < -0.05 || gap > 8 || hi - lo < 3 || diff > 9) continue;
      if (!plankOK(gap, diff)) { // steel stair from the lower roof: needs room for the run on the lower roof
        const low = topOf(p) < topOf(q) ? p : q, depth = axis === 'x' ? low.w : low.d;
        if (stairRun(diff) > depth - 2.5) continue;
      }
      links.get(cand[a])!.push({ j: cand[b], axis, gap, lo, hi }); links.get(cand[b])!.push({ j: cand[a], axis, gap, lo, hi });
    }
  }
  const kit = new DressKit(128), used = new Set<number>(), starts: THREE.Vector2[] = [];
  const order = [...cand].sort((a, b) => Math.hypot(P[a].x + 100, P[a].z - 60) - Math.hypot(P[b].x + 100, P[b].z - 60));
  for (const s of order) {
    if (ROUTES.length >= want || used.has(s)) continue;
    if (starts.some((v) => Math.hypot(v.x - P[s].x, v.y - P[s].z) < 110)) continue;
    const face = escapeFace(plan, s);
    if (!face) { DIAG.noFace++; continue; }
    const path = [s], lk: Link[] = [];
    const dfs = (): boolean => {
      if (path.length === 4) return true;
      for (const l of links.get(path[path.length - 1])!) {
        if (path.includes(l.j) || used.has(l.j)) continue;
        path.push(l.j); lk.push(l);
        if (dfs()) return true;
        path.pop(); lk.pop();
      }
      return false;
    };
    if (!dfs()) { DIAG.noPath++; continue; }
    for (const i of path) used.add(i);
    starts.push(new THREE.Vector2(P[s].x, P[s].z));
    const nodes: number[] = [];
    const start = fireEscape(kit, world, P[s], face, nodes);
    path.forEach((i, k) => {
      const p = P[i];
      nodes.push(p.x, topOf(p), p.z);
      bulkhead(kit, world, p, k);
      if (k < 3) connect(kit, world, p, P[path[k + 1]], lk[k], nodes);
    });
    ROUTES.push({ id: `roof-route-${ROUTES.length + 1}`, start, nodes: new Float32Array(nodes), roofs: 4 });
  }
  kit.flush(group, 'roof-routes', dressMaterial(), 420, true);
  DIAG.cand = cand.length; DIAG.links = [...links.values()].reduce((a, l) => a + l.length, 0) / 2;
}
export const DIAG = { cand: 0, links: 0, noFace: 0, noPath: 0 };

/** A non-street face of part i with >= 6.5 m length, 1.7 m clear outside it and inside the lot. */
function escapeFace(plan: Plan, i: number): { nx: number; nz: number } | null {
  const p = plan.parts[i], L = BLOCK / 2 - SIDEWALK - 0.2;
  const bcx = (Math.floor(p.x / PITCH) + 0.5) * PITCH, bcz = (Math.floor(p.z / PITCH) + 0.5) * PITCH;
  for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    if ((nx ? p.d : p.w) < 6.5) continue;
    if (plan.frontages.some((f) => f.part === i && Math.round(f.nx) === nx && Math.round(f.nz) === nz)) continue;
    const hx = nx ? 1.35 : 3.0, hz = nz ? 1.35 : 3.0;
    const sx = nx ? p.x + nx * (p.w / 2 + 1.35) : p.x - p.w / 2 + 3.2, sz = nz ? p.z + nz * (p.d / 2 + 1.35) : p.z - p.d / 2 + 3.2;
    if (Math.abs(sx - bcx) + hx > L || Math.abs(sz - bcz) + hz > L) continue;
    const blocked = plan.parts.some((q, j) => j !== i && q.y0 < 4 && Math.abs(q.x - sx) < q.w / 2 + hx + 0.3 && Math.abs(q.z - sz) < q.d / 2 + hz + 0.3);
    if (!blocked) return { nx, nz };
  }
  return null;
}

const _q = new THREE.Quaternion(), _e = new THREE.Euler();
function ramp(world: RAPIER.World, x: number, y: number, z: number, hx: number, hy: number, hz: number, yaw: number, pitch: number) {
  _q.setFromEuler(_e.set(pitch, yaw, 0, 'YXZ'));
  world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }).setFriction(0.9));
}
const solid = (world: RAPIER.World, x: number, y: number, z: number, hx: number, hy: number, hz: number) => world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9));

/** Switchback steel fire escape against face n of part p (flights of <= 2 m rise over 3 m, 1.2 m landings). */
function fireEscape(k: DressKit, world: RAPIER.World, p: Part, f: { nx: number; nz: number }, nodes: number[]): [number, number, number] {
  const top = topOf(p), F = p.y0, nx = f.nx, nz = f.nz, tx = nz !== 0 ? 1 : 0, tz = nx !== 0 ? 1 : 0;
  const len = nx ? p.d : p.w, a0 = -len / 2 + 0.4;
  const fcx = p.x + nx * p.w / 2, fcz = p.z + nz * p.d / 2;
  const Pt = (a: number, o: number): [number, number] => [fcx + tx * a + nx * o, fcz + tz * a + nz * o];
  const yawT = Math.atan2(tx, tz), n = Math.max(1, Math.ceil((top - F) / 2.0)), rise = (top - F) / n, run = 3.0;
  const slope = Math.atan2(rise, run), flen = Math.hypot(run, rise);
  const box = (a: number, o: number, y: number, la: number, h: number, lo: number, c: number) => { const [x, z] = Pt(a, o); k.box(x, y, z, tx ? la : lo, h, tz ? la : lo, c); };
  for (let i = 0; i < n; i++) {
    // two lanes so each flight has full headroom: even flights hug the wall, odd flights run outside them
    const y0 = F + i * rise, dir = i % 2 ? -1 : 1, yaw = dir > 0 ? yawT : yawT + Math.PI, o = i % 2 ? 1.85 : 0.65;
    const aS = dir > 0 ? a0 + 1.2 : a0 + 4.2, aM = aS + dir * run / 2;
    const [mx, mz] = Pt(aM, o);
    for (const so of [-0.52, 0.52]) { const [sx, sz] = Pt(aM, o + so); k.boxC(sx, y0 + rise / 2, sz, 0.05, 0.22, flen, STEEL, yaw, -slope); }
    const m = Math.round(rise / 0.2);
    for (let j = 0; j < m; j++) { const [qx, qz] = Pt(aS + dir * (j + 0.5) * run / m, o); k.boxC(qx, y0 + (j + 1) * rise / m - 0.02, qz, 1.0, 0.04, run / m * 0.9, 0x4a4c50, yaw); }
    const [rx, rz] = Pt(aM, o + 0.55); k.boxC(rx, y0 + rise / 2 + 0.95, rz, 0.04, 0.04, flen, RAIL, yaw, -slope);
    ramp(world, mx, y0 + rise / 2 - 0.06, mz, 0.55, 0.05, flen / 2, yaw, -slope);
    // landing at the top of this flight (spans both lanes): grating, outer rail + posts, bracket, colliders
    const aL = dir > 0 ? a0 + 4.8 : a0 + 0.6, yL = y0 + rise;
    box(aL, 1.25, yL - 0.06, 1.2, 0.06, 2.3, 0x4a4c50);
    for (const da of [-0.55, 0.55]) box(aL + da, 2.42, yL, 0.05, 1.0, 0.05, RAIL);
    box(aL, 2.45, yL + 0.95, 1.2, 0.04, 0.04, RAIL);
    { const [lx, lz] = Pt(aL, 1.25); solid(world, lx, yL - 0.12, lz, tx ? 0.6 : 1.15, 0.06, tz ? 0.6 : 1.15); }
    { const [ox, oz] = Pt(aL, 2.47); world.createCollider(RAPIER.ColliderDesc.cuboid(tx ? 0.6 : 0.03, 0.5, tz ? 0.6 : 0.03).setTranslation(ox, yL + 0.5, oz)); }
    box(aL, 0.1, yL - 0.4, 0.08, 0.4, 0.2, STEEL);
    const [bx, bz] = Pt(aS - dir * 0.2, o), [ex, ez] = Pt(aS + dir * (run + 0.25), o);
    nodes.push(bx, y0, bz, ex, yL, ez);
  }
  const aTop = n % 2 ? a0 + 4.8 : a0 + 0.6;
  for (const da of [-0.5, 0.5]) { const [gx, gz] = Pt(aTop + da, 0.12); k.box(gx, top, gz, 0.05, 1.0, 0.05, RAIL); }
  const [sx0, sz0] = Pt(a0 + 0.3, 0.65);
  return [sx0, F, sz0];
}

/** Stair bulkhead with a steel door + lamp on a roof corner (deterministic per route index). */
function bulkhead(k: DressKit, world: RAPIER.World, p: Part, idx: number) {
  const t = topOf(p), sx = idx % 2 ? 1 : -1, sz = idx % 3 ? 1 : -1;
  const x = p.x + sx * (p.w / 2 - 2.6), z = p.z + sz * (p.d / 2 - 2.4);
  k.box(x, t, z, 2.6, 2.6, 2.2, BULK); k.box(x, t + 2.6, z, 2.9, 0.12, 2.5, 0x5a5650);
  k.box(x, t, z - sz * 1.11, 0.95, 2.1, 0.04, 0x3a4a5a); k.box(x + 0.32, t + 1.0, z - sz * 1.14, 0.12, 0.04, 0.04, 0xc8ccd0);
  k.box(x, t + 2.25, z - sz * 1.13, 0.3, 0.16, 0.03, 0xffe0a0, 0, 1.2);
  solid(world, x, t, z, 1.3, 1.3, 1.1);
}

/** Plank bridge (gap > 0.5 m) or step block (touching roofs at different heights) between roofs a and b. */
function connect(k: DressKit, world: RAPIER.World, a: Part, b: Part, l: Link, nodes: number[]) {
  const ta = topOf(a), tb = topOf(b), m = (l.lo + l.hi) / 2;
  const dirAB = l.axis === 'x' ? Math.sign(b.x - a.x) : Math.sign(b.z - a.z);
  const ea = l.axis === 'x' ? a.x + dirAB * a.w / 2 : a.z + dirAB * a.d / 2;
  const eb = ea + dirAB * Math.max(0, l.gap);
  const at = (u: number, y: number): [number, number, number] => l.axis === 'x' ? [u, y, m] : [m, y, u];
  if (l.gap > 0.5 && plankOK(l.gap, Math.abs(tb - ta))) {
    const u0 = ea - dirAB * 0.4, u1 = eb + dirAB * 0.4, len = Math.abs(u1 - u0), dy = tb - ta;
    const yaw = l.axis === 'x' ? (dirAB > 0 ? Math.PI / 2 : -Math.PI / 2) : (dirAB > 0 ? 0 : Math.PI), pitch = -Math.atan2(dy, len), L = Math.hypot(len, dy);
    const [cx, cy, cz] = at((u0 + u1) / 2, (ta + tb) / 2);
    for (const so of [-0.22, 0, 0.22]) { const ox = l.axis === 'x' ? 0 : so, oz = l.axis === 'x' ? so : 0; k.boxC(cx + ox, cy + 0.04, cz + oz, 0.2, 0.05, L, WOOD, yaw, pitch); }
    for (const t of [0.15, 0.5, 0.85]) { const [bx, by, bz] = at(u0 + (u1 - u0) * t, ta + dy * t); k.boxC(bx, by - 0.01, bz, l.axis === 'x' ? 0.08 : 0.7, 0.04, l.axis === 'x' ? 0.7 : 0.08, 0x6a4a30); }
    ramp(world, cx, cy + 0.02, cz, 0.35, 0.04, L / 2, yaw, pitch);
    nodes.push(cx, cy + 0.06, cz);
  } else if (Math.abs(tb - ta) > 0.4 || l.gap > 0.5) {
    // steel stair flight from the lower roof up onto the upper roof edge (stringers, treads, rails, ramp collider)
    const lowIsA = ta < tb, tL = Math.min(ta, tb), tU = Math.max(ta, tb), diff = tU - tL;
    const dLU = lowIsA ? dirAB : -dirAB, eU = lowIsA ? eb : ea;
    const run = stairRun(diff) + Math.max(0, l.gap), u1 = eU + dLU * 0.5, u0 = eU - dLU * run, hl = Math.abs(u1 - u0);
    const yaw = l.axis === 'x' ? (dLU > 0 ? Math.PI / 2 : -Math.PI / 2) : (dLU > 0 ? 0 : Math.PI), pitch = -Math.atan2(diff, hl), L = Math.hypot(hl, diff);
    const [cx, cy, cz] = at((u0 + u1) / 2, (tL + tU) / 2);
    for (const so of [-0.52, 0.52]) {
      const ox = l.axis === 'x' ? 0 : so, oz = l.axis === 'x' ? so : 0;
      k.boxC(cx + ox, cy, cz + oz, 0.05, 0.22, L, STEEL, yaw, pitch);
      k.boxC(cx + ox, cy + 0.95, cz + oz, 0.04, 0.04, L, RAIL, yaw, pitch);
      for (const t of [0.1, 0.5, 0.9]) { const [px, py, pz] = at(u0 + (u1 - u0) * t, tL + diff * t); k.box(px + ox, py, pz + oz, 0.04, 0.95, 0.04, RAIL); }
    }
    const m = Math.max(2, Math.round(diff / 0.2));
    for (let j = 0; j < m; j++) { const t = (j + 0.5) / m, [qx, qy, qz] = at(u0 + (u1 - u0) * t, tL + diff * (j + 1) / m - 0.02); k.boxC(qx, qy, qz, l.axis === 'x' ? hl / m * 0.9 : 1.0, 0.04, l.axis === 'x' ? 1.0 : hl / m * 0.9, 0x4a4c50); }
    ramp(world, cx, cy - 0.06, cz, 0.55, 0.05, L / 2, yaw, pitch);
    nodes.push(cx, cy, cz);
  } else {
    const [x, y, z] = at(ea, Math.max(ta, tb)); nodes.push(x, y, z);
  }
}
