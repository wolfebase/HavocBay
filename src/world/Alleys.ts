import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { BLOCK, SIDEWALK, SLAB, rng, type District } from './Layout';
import type { Plan, Part } from './BlockPlan';
import type { DressKit } from './DressKit';
import { addKeepOut, keepOut } from './KeepOut';
import { roofRoutes } from './RoofRoutes';
import { DecalKit, GRAFFITI_CELLS, PUDDLE_CELLS } from './AlleyDecals';

/**
 * Alleys + back lots: straight corridors that cross a whole lot between its buildings (street to street), found on a
 * 0.25 m occupancy raster of the ground-floor parts AND every static collider already in the lot below 3 m (shop
 * shells, roof-route fire escapes, ...). Width >= 4 m -> drivable: the lane (+ both sidewalk mouths) is registered in
 * KeepOut so street furniture / wall clutter / props skip it, and only wall-hugging dressing goes beside it.
 * Dressing: dumpsters, loading docks (raised platform + roll-up door + canopy + steps), jumpable plank fences across
 * narrow walk-only alleys (0.85 m), pallets / drums / skips in back lots, procedural graffiti on the side walls and rain
 * puddles (AlleyDecals). Fire escapes on alley walls come from StreetDress. All solids have cuboid colliders.
 * alleys(): Float32Array of x0, z0, x1, z1, width per alley (kerb to kerb, centre line).
 */
export interface Alley {
  x0: number; z0: number; x1: number; z1: number; w: number;
  axis: 'x' | 'z'; c: number; lo: number; hi: number; cx: number; cz: number; dk: District['key']; drive: boolean; lane: number;
}

const L = BLOCK / 2 - SIDEWALK, RES = 0.25, N = Math.round((2 * L) / RES), KERB = BLOCK / 2;
const DK = new Set(['downtown', 'midtown', 'neon', 'docks', 'beach']);
let LIST: Alley[] = [];
let PACKED = new Float32Array(0);

/** x0, z0, x1, z1, width per alley (centre line kerb to kerb; drivable where width >= 4). */
export function alleys(): Float32Array { return PACKED; }
export function alleyList(): readonly Alley[] { return LIST; }
let STATS: Record<string, number> = {};
let FENCES: number[] = [];
/** jumpable fences: x, z, alley axis (0 = along x, 1 = along z) per fence (parkour / chase hooks) */
export function alleyFences(): readonly number[] { return FENCES; }
/** dressing counts of the last build (diagnostics) */
export function alleyStats(): Readonly<Record<string, number>> { return STATS; }

type Rect = [number, number, number, number]; // x0 z0 x1 z1

/** world AABB (xz) of a static collider whose vertical span touches 0.3 .. 3 m; null otherwise */
function lowRect(c: RAPIER.Collider): Rect | null {
  if (c.isSensor()) return null;
  const b = c.parent(); if (b && !b.isFixed()) return null;
  const t = c.translation(), sh = c.shape;
  let hx = 0, hy = 0, hz = 0;
  if (sh.type === RAPIER.ShapeType.Cuboid) {
    const he = (sh as RAPIER.Cuboid).halfExtents, q = c.rotation();
    const m = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).elements;
    hx = Math.abs(m[0]) * he.x + Math.abs(m[4]) * he.y + Math.abs(m[8]) * he.z;
    hy = Math.abs(m[1]) * he.x + Math.abs(m[5]) * he.y + Math.abs(m[9]) * he.z;
    hz = Math.abs(m[2]) * he.x + Math.abs(m[6]) * he.y + Math.abs(m[10]) * he.z;
  } else if (sh.type === RAPIER.ShapeType.Cylinder || sh.type === RAPIER.ShapeType.Capsule) {
    const s = sh as RAPIER.Cylinder; hx = hz = s.radius; hy = s.halfHeight + (sh.type === RAPIER.ShapeType.Capsule ? s.radius : 0);
  } else if (sh.type === RAPIER.ShapeType.Ball) { hx = hy = hz = (sh as RAPIER.Ball).radius; }
  else return null;
  if (t.y - hy > 3 || t.y + hy < SLAB + 0.3 || hx > 45 || hz > 45) return null;
  return [t.x - hx, t.z - hz, t.x + hx, t.z + hz];
}

/** Find the alleys of every built lot. Call after buildings, shops and roof routes exist, before street dressing. */
export function planAlleys(world: RAPIER.World, plan: Plan): readonly Alley[] {
  LIST = [];
  const lots = plan.lots.filter((l) => l.kind === 'build' && DK.has(l.dist.key));
  const idx = new Map<string, Rect[]>();
  const add = (r: Rect) => {
    for (const l of lots) if (r[2] > l.cx - L && r[0] < l.cx + L && r[3] > l.cz - L && r[1] < l.cz + L) {
      const k = `${l.bi},${l.bj}`; let a = idx.get(k); if (!a) idx.set(k, (a = [])); a.push(r);
    }
  };
  for (const p of plan.parts) if (p.y0 < 1) add([p.x - p.w / 2, p.z - p.d / 2, p.x + p.w / 2, p.z + p.d / 2]);
  world.forEachCollider((c) => { const r = lowRect(c); if (r) add(r); });
  const occ = new Uint8Array(N * N);
  for (const l of lots) {
    const rs = idx.get(`${l.bi},${l.bj}`);
    if (!rs || !rs.length) continue;
    occ.fill(0);
    const x0 = l.cx - L, z0 = l.cz - L;
    for (const r of rs) {
      const i0 = Math.max(0, Math.floor((r[0] - 0.15 - x0) / RES)), i1 = Math.min(N - 1, Math.floor((r[2] + 0.15 - x0) / RES));
      const j0 = Math.max(0, Math.floor((r[1] - 0.15 - z0) / RES)), j1 = Math.min(N - 1, Math.floor((r[3] + 0.15 - z0) / RES));
      for (let j = j0; j <= j1; j++) occ.fill(1, j * N + i0, j * N + i1 + 1);
    }
    for (const axis of ['z', 'x'] as const) {
      // a column (axis z: constant x) is free when no cell along the whole lot is occupied
      const free: boolean[] = [];
      for (let a = 0; a < N; a++) {
        let f = true;
        for (let b = 0; b < N && f; b++) if (occ[axis === 'z' ? b * N + a : a * N + b]) f = false;
        free.push(f);
      }
      for (let a = 0; a < N; ) {
        if (!free[a]) { a++; continue; }
        let e = a; while (e + 1 < N && free[e + 1]) e++;
        const touches = a === 0 || e === N - 1, w = (e - a + 1) * RES;
        if (!touches && w >= 2.0) {
          const base = axis === 'z' ? x0 : z0, lo = base + a * RES, hi = base + (e + 1) * RES, c = (lo + hi) / 2;
          const drive = w >= 4, lane = !drive ? 0 : Math.max(1.8, Math.min(2.5, w / 2 - 0.7)); // lane >= 3.6 m
          const al: Alley = axis === 'z'
            ? { x0: c, z0: l.cz - KERB, x1: c, z1: l.cz + KERB, w, axis, c, lo, hi, cx: l.cx, cz: l.cz, dk: l.dist.key, drive, lane }
            : { x0: l.cx - KERB, z0: c, x1: l.cx + KERB, z1: c, w, axis, c, lo, hi, cx: l.cx, cz: l.cz, dk: l.dist.key, drive, lane };
          LIST.push(al);
          if (drive) {
            if (axis === 'z') addKeepOut(c - lane, l.cz - KERB - 0.5, c + lane, l.cz + KERB + 0.5);
            else addKeepOut(l.cx - KERB - 0.5, c - lane, l.cx + KERB + 0.5, c + lane);
          }
        }
        a = e + 1;
      }
    }
  }
  PACKED = new Float32Array(LIST.length * 5);
  LIST.forEach((a, i) => PACKED.set([a.x0, a.z0, a.x1, a.z1, a.w], i * 5));
  return LIST;
}

const DUMP = [0x2f5a3a, 0x2a4a7a, 0x7a3a22, 0x3a3d40, 0x5a6a2a];
const CONC = 0x8a8780, IRON = 0x24262a, WOOD = 0x8a6a48;

/**
 * Dress the planned alleys. k: no-shadow detail kit, esc: shadow-casting kit (both StreetDress chunk kits, so no new
 * draws); decals: graffiti + puddles. Returns counts.
 */
export function dressAlleys(k: DressKit, esc: DressKit, decals: DecalKit, world: RAPIER.World, plan: Plan, seed: number) {
  const R = rng(seed ^ 0xa11e7);
  FENCES = [];
  const S = SLAB;
  const feet: number[] = [];
  for (const r of roofRoutes()) for (let i = 0; i < r.nodes.length; i += 3) if (r.nodes[i + 1] < 1.5) feet.push(r.nodes[i], r.nodes[i + 2]);
  const nearFoot = (x: number, z: number, d: number) => { for (let i = 0; i < feet.length; i += 2) if (Math.hypot(feet[i] - x, feet[i + 1] - z) < d) return true; return false; };
  const ground = plan.parts.filter((p) => p.y0 < 1);
  const n = { alleys: LIST.length, drive: 0, dumpsters: 0, docks: 0, fences: 0, graffiti: 0, puddles: 0, clutter: 0 };
  const solids: Rect[] = [];
  const hitSolid = (x: number, z: number, r: number) => solids.some((s) => x > s[0] - r && x < s[2] + r && z > s[1] - r && z < s[3] + r);
  /** collider + keep-out for an axis-aligned solid (yaw 0 or pi/2) */
  const solid = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => {
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z));
    solids.push([x - hx, z - hz, x + hx, z + hz]);
    addKeepOut(x - hx, z - hz, x + hx, z + hz);
  };
  for (const a of LIST) {
    if (a.drive) n.drive++;
    const Z = a.axis === 'z';
    // world point from (u along the alley, v across)
    const P = (u: number, v: number): [number, number] => (Z ? [v, u] : [u, v]);
    const u0 = (Z ? a.cz : a.cx) - L, u1 = (Z ? a.cz : a.cx) + L;
    const yawAlong = Z ? 0 : Math.PI / 2; // local +z along the alley
    // side walls: ground parts whose face borders the corridor (graffiti + where wall items sit)
    for (const s of [-1, 1]) {
      const edge = s < 0 ? a.lo : a.hi;
      for (const p of ground) {
        const f = Z ? p.x - s * p.w / 2 : p.z - s * p.d / 2;
        if (s * (f - edge) < -0.01 || s * (f - edge) > 0.6) continue;
        const pa = Math.max(u0 + 1, (Z ? p.z - p.d / 2 : p.x - p.w / 2) + 0.6), pb = Math.min(u1 - 1, (Z ? p.z + p.d / 2 : p.x + p.w / 2) - 0.6);
        if (pb - pa < 3.5 || p.h < 3) continue;
        const pieces = R() < 0.65 ? 1 + Math.floor(R() * ((pb - pa) / 9)) : 0;
        for (let i = 0; i < pieces; i++) {
          const w = Math.min(pb - pa, 3.2 + R() * 2.6), h = w / (2.3 + R() * 0.6), uc = pa + w / 2 + R() * (pb - pa - w);
          const [x, z] = P(uc, f);
          decals.graffiti(Math.floor(R() * GRAFFITI_CELLS), x, S + 0.35 + h / 2 + R() * 0.25, z, Z ? -s : 0, Z ? 0 : -s, w, h);
          n.graffiti++;
        }
      }
    }
    // puddles (also in drive lanes: flat decals)
    for (let i = 0, m = 2 + Math.floor(R() * 4); i < m; i++) {
      const u = u0 + 3 + R() * (2 * L - 6), v = a.c + (R() - 0.5) * Math.max(0, a.w - 1.6);
      const [x, z] = P(u, v);
      decals.puddle(Math.floor(R() * PUDDLE_CELLS), x, S + 0.012, z, Math.min(a.w - 0.4, 1.4 + R() * 1.8), 0.8 + R() * 1.2, yawAlong + (R() - 0.5) * 0.6);
      n.puddles++;
    }
    // wall-side room for solids (beside the lane / leaving 1 m to walk)
    const room = a.drive ? a.w / 2 - a.lane : a.w - 1.0;
    const sideV = (s: number, depth: number) => (s < 0 ? a.lo + depth / 2 + 0.06 : a.hi - depth / 2 - 0.06);
    const ok = (u: number, v: number, hu: number, hv: number) => {
      const [x, z] = P(u, v), [hx, hz] = Z ? [hv, hu] : [hu, hv];
      if (u - hu < u0 + 2.5 || u + hu > u1 - 2.5 || nearFoot(x, z, 3.5) || hitSolid(x, z, Math.max(hx, hz) + 0.3)) return false;
      for (const [sx, sz] of [[0, 0], [-1, -1], [1, -1], [1, 1], [-1, 1]]) if (keepOut(x + sx * hx * 0.95, z + sz * hz * 0.95)) return false;
      return true;
    };
    /** exact wall face on side s covering u +- hu (a ground part within 0.6 m of the corridor edge), or null */
    const wallAt = (s: number, u: number, hu: number) => {
      const edge = s < 0 ? a.lo : a.hi;
      for (const p of ground) {
        const f = Z ? p.x - s * p.w / 2 : p.z - s * p.d / 2;
        if (s * (f - edge) < -0.01 || s * (f - edge) > 0.6 || p.h < 5) continue;
        if ((Z ? p.z - p.d / 2 : p.x - p.w / 2) < u - hu && (Z ? p.z + p.d / 2 : p.x + p.w / 2) > u + hu) return f;
      }
      return null;
    };
    const box = (kit: DressKit, u: number, v: number, y: number, lu: number, h: number, lv: number, c: number, yaw = 0) => {
      const [x, z] = P(u, v); kit.box(x, y, z, Z ? lv : lu, h, Z ? lu : lv, c, yaw);
    };
    const solidUV = (u: number, v: number, y: number, hu: number, hy: number, hv: number) => { const [x, z] = P(u, v); solid(x, y, z, Z ? hv : hu, hy, Z ? hu : hv); };
    // loading dock: docks district or wide lanes
    if (room >= 1.9 && (a.dk === 'docks' || a.w >= 7) && R() < (a.dk === 'docks' ? 0.85 : 0.5)) {
      const s = R() < 0.5 ? -1 : 1, u = u0 + 7 + R() * (2 * L - 14), wf = wallAt(s, u, 3.9);
      const v = wf === null ? 0 : wf - s * 0.96;
      if (wf !== null && ok(u - 0.6, v, 4.6, 0.9)) {
        const wallV = wf, out = -s;
        box(esc, u, v, S, 7.2, 1.05, 1.8, CONC);
        box(k, u, v + out * 0.88, S + 0.95, 7.2, 0.1, 0.06, 0xd8b020);
        for (const du of [-2.2, 2.2]) box(k, u + du, v + out * 0.93, S + 0.45, 0.3, 0.42, 0.14, 0x141414);
        // roll-up door on the wall + frame, canopy, lamp
        for (let q = 0; q < 8; q++) box(k, u, wallV + out * 0.05, S + 1.05 + q * 0.4, 3.6, 0.38, 0.06, q % 2 ? 0x9aa0a6 : 0x8a9096);
        box(k, u, wallV + out * 0.08, S + 4.25, 3.9, 0.25, 0.12, 0x3a3d40);
        box(esc, u, wallV + out * 1.1, S + 4.6, 7.6, 0.14, 2.2, 0x4a4f55);
        box(k, u + 3.2, wallV + out * 0.2, S + 3.9, 0.3, 0.2, 0.3, 0xfff0c8, 0);
        const [lx, lz] = P(u + 3.2, wallV + out * 0.2); k.boxC(lx, S + 3.85, lz, 0.25, 0.08, 0.25, 0xfff0c8, 0, 0, 0, 1);
        solidUV(u, v, S, 3.6, 0.525, 0.9);
        // steps up at one end (0.35 risers)
        for (let i = 0; i < 2; i++) { const su = u - 3.6 - 0.3 - i * 0.6, h = 0.7 - i * 0.35; box(esc, su, v, S, 0.6, h, 1.4, CONC); solidUV(su, v, S, 0.3, h / 2, 0.7); }
        n.docks++;
      }
    }
    // flush loading bay (narrow drivable alleys): roll-up door, bumpers, kerb stripe, canopy - all within 0.35 m of the wall
    else if (a.drive && room >= 0.4 && R() < (a.dk === 'docks' ? 0.9 : 0.35)) {
      const s = R() < 0.5 ? -1 : 1, u = u0 + 7 + R() * (2 * L - 14), wf = wallAt(s, u, 2.2);
      if (wf !== null && ok(u, wf - s * 0.2, 2.2, 0.2)) {
        const out = -s;
        for (let q = 0; q < 9; q++) box(k, u, wf + out * 0.04, S + q * 0.4, 3.4, 0.38, 0.06, q % 2 ? 0x9aa0a6 : 0x8a9096);
        box(k, u, wf + out * 0.07, S + 3.6, 3.7, 0.25, 0.1, 0x3a3d40);
        for (const du of [-1.9, 1.9]) { box(k, u + du, wf + out * 0.1, S + 0.5, 0.25, 0.5, 0.16, 0x141414); box(k, u + du, wf + out * 0.03, S, 0.3, 3.6, 0.05, 0xd8b020); }
        box(esc, u, wf + out * 0.9, S + 4.3, 4.6, 0.12, 1.8, 0x4a4f55);
        const [lx, lz] = P(u + 2.4, wf + out * 0.15); k.boxC(lx, S + 3.5, lz, 0.25, 0.08, 0.25, 0xfff0c8, 0, 0, 0, 1);
        n.docks++;
      }
    }
    // dumpsters against the walls
    for (let i = 0, m = room >= 1.2 ? 1 + Math.floor(R() * 2) : 0; i < m; i++) {
      const s = R() < 0.5 ? -1 : 1, u = u0 + 4 + R() * (2 * L - 8), v = sideV(s, 1.1), col = DUMP[Math.floor(R() * DUMP.length)];
      if (!ok(u, v, 1.0, 0.6)) continue;
      const out = -s;
      box(esc, u, v, S + 0.12, 1.9, 1.0, 1.1, col);
      box(k, u, v, S + 1.12, 2.0, 0.06, 1.2, 0x2a2c2e);
      const [lx, lz] = P(u, v + out * 0.05); k.boxC(lx, S + 1.24, lz, Z ? 1.1 : 1.95, 0.05, Z ? 1.95 : 1.1, 0x18191b, 0, Z ? 0 : -0.12 * s, Z ? 0.12 * s : 0);
      for (const du of [-0.75, 0.75]) for (const dv of [-0.4, 0.4]) box(k, u + du, v + dv, S, 0.12, 0.12, 0.12, 0x111111);
      for (const du of [-0.98, 0.98]) box(k, u + du, v, S + 0.6, 0.08, 0.12, 0.7, 0x2a2c2e);
      solidUV(u, v, S, 1.0, 0.62, 0.6);
      // trash bags beside it
      if (R() < 0.6) for (let b = 0; b < 3; b++) { const [x, z] = P(u + 1.4 + R() * 0.8, v + (R() - 0.5) * 0.4); k.lump(x, S, z, 0.3, 0.25, 0.3, [0x1a1b1d, 0x2a2c2e, 0x2a3a2a][b], R() * 3); }
      n.dumpsters++;
    }
    // back lots (wide): pallet stacks, oil drums, a roll-off skip
    if (room >= 2.6) for (let i = 0, m = 1 + Math.floor(R() * 3); i < m; i++) {
      const s = R() < 0.5 ? -1 : 1, kind = R();
      if (kind < 0.4) {
        const u = u0 + 4 + R() * (2 * L - 8), v = sideV(s, 1.2);
        if (!ok(u, v, 0.7, 0.6)) continue;
        const h = 0.14 * (2 + Math.floor(R() * 5));
        for (let q = 0; q * 0.14 < h; q++) box(k, u, v, S + q * 0.14, 1.2, 0.12, 1.0, q % 2 ? 0x9a7a50 : 0x8a6a42);
        solidUV(u, v, S, 0.6, h / 2, 0.5);
      } else if (kind < 0.75) {
        const u = u0 + 4 + R() * (2 * L - 8), v = sideV(s, 1.3);
        if (!ok(u, v, 0.7, 0.65)) continue;
        for (const [du, dv] of [[-0.32, -0.3], [0.32, -0.3], [0, 0.3]]) { const [x, z] = P(u + du, v + dv); esc.prism(x, S, z, 0.29, 0.88, [0x2a4a7a, 0x7a2a22, 0x2f5a3a][Math.floor(R() * 3)], 8); }
        solidUV(u, v, S, 0.62, 0.44, 0.6);
      } else if (room >= 2.7) {
        const u = u0 + 6 + R() * (2 * L - 12), v = sideV(s, 2.5);
        if (!ok(u, v, 3.1, 1.25)) continue;
        const col = DUMP[Math.floor(R() * DUMP.length)];
        box(esc, u, v, S, 6.0, 1.7, 2.4, col);
        for (let q = -2; q <= 2; q++) box(k, u + q * 1.2, v, S + 0.2, 0.1, 1.4, 2.46, 0x2a2c2e);
        solidUV(u, v, S, 3.0, 0.85, 1.2);
      }
      n.clutter++;
    }
    // jumpable plank fence across walk-only alleys (0.85 m; player jump apex ~1.08 m)
    if (!a.drive && R() < 0.55) {
      const u = u0 + 8 + R() * (2 * L - 16), [fx, fz] = P(u, a.c);
      const ends = [P(u, a.lo + 0.2), P(u, a.hi - 0.2)];
      if (!nearFoot(fx, fz, 7) && !hitSolid(fx, fz, a.w / 2 + 0.5) && !keepOut(fx, fz) && !ends.some(([x, z]) => keepOut(x, z))) {
        const H = 0.85, across = a.hi - a.lo;
        for (const s of [-1, 1]) box(esc, u, a.c + s * (across / 2 - 0.05), S, 0.1, H + 0.05, 0.1, 0x5a4632);
        for (const y of [0.25, 0.75]) box(k, u + 0.06, a.c, S + y, 0.05, 0.08, across, 0x6a5238);
        for (let v = a.lo + 0.12; v < a.hi - 0.1; v += 0.19) box(esc, u + 0.1, v, S, 0.03, H - (Math.floor(v * 5.3) % 2) * 0.04, 0.15, WOOD);
        solidUV(u + 0.05, a.c, S, 0.09, H / 2, across / 2);
        FENCES.push(fx, fz, Z ? 1 : 0);
        n.fences++;
      }
    }
  }
  STATS = n;
  return n;
}
