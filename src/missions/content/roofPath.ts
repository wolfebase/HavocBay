/**
 * Walkable waypoint chains over the world lane's rooftop parkour routes (src/world/RoofRoutes.ts roofRoutes()).
 * Pure geometry (no Game): the route's raw nodes are fire-escape flight foot/head pairs, then roof centre / connector
 * midpoint / roof centre ... This turns them into a line a runner (player, rival, test bot) can actually follow:
 *   - fire escape: every flight foot + head, then a step through the roof-edge gate onto the first roof
 *   - each connector (timber plank over a gap, steel stair between heights, or a flush step): line-up point, edge
 *     point, the connector itself and a landing on the next roof, all on the connector's own axis
 *   - roof centres are NOT used (the stair bulkhead can sit on them on small roofs); each roof is crossed straight
 *     from landing to the next line-up point, with a corner detour around the bulkhead when it is in the way
 * Bulkhead / plank / stair numbers mirror RoofRoutes.ts (bulkhead(): corner inset 2.6 / 2.4, cap ½ 1.45 × 1.25;
 * plankOK / stairRun) — keep in step if the world lane changes them.
 */
export interface RoofPart { x: number; z: number; w: number; d: number; y0: number; h: number }
export interface RoofRouteLike { start: readonly number[]; nodes: ArrayLike<number>; roofs: number }
export type WpTag = 'start' | 'esc' | 'entry' | 'align' | 'edge' | 'plank' | 'land' | 'detour' | 'drop' | 'finish';
export interface RoofWp { x: number; y: number; z: number; r: number; tag: WpTag; roof: number; hold?: number }
export interface RoofInfo { x: number; z: number; w: number; d: number; top: number; bulk: { x: number; z: number }; door: { x: number; z: number } | null; link: 'plank' | 'stair' | 'step' | null }
export interface RoofPlan { wps: RoofWp[]; roofs: RoofInfo[]; entry: number; length: number }

const plankOK = (gap: number, diff: number) => gap > 0.5 ? diff <= Math.max(0.45, 0.55 * gap) : diff <= 0.4;
const stairRun = (diff: number) => Math.max(1.5, diff / 0.72);
const BULK_HX = 1.45, BULK_HZ = 1.25, CLEAR = 0.6;

/** roof part whose (centre, top) matches a route roof node */
function partAt(parts: readonly RoofPart[], x: number, y: number, z: number): RoofPart | null {
  for (const p of parts) if (Math.abs(p.x - x) < 0.05 && Math.abs(p.z - z) < 0.05 && Math.abs(p.y0 + p.h - y) < 0.05) return p;
  return null;
}

/** segment a→b vs the bulkhead box grown by CLEAR (sampled; boxes are small) */
function hitsBox(ax: number, az: number, bx: number, bz: number, cx: number, cz: number) {
  const hx = BULK_HX + CLEAR, hz = BULK_HZ + CLEAR, n = Math.max(2, Math.ceil(Math.hypot(bx - ax, bz - az) / 0.4));
  for (let i = 0; i <= n; i++) { const t = i / n, x = ax + (bx - ax) * t, z = az + (bz - az) * t; if (Math.abs(x - cx) < hx && Math.abs(z - cz) < hz) return true; }
  return false;
}
const inBox = (x: number, z: number, cx: number, cz: number, m = CLEAR) => Math.abs(x - cx) < BULK_HX + m && Math.abs(z - cz) < BULK_HZ + m;

export function roofPlan(route: RoofRouteLike, parts: readonly RoofPart[], o: { drops?: boolean } = {}): RoofPlan | null {
  const N = Math.floor(route.nodes.length / 3), R = route.roofs;
  const flights = (N - (2 * R - 1)) / 2;
  if (R < 2 || flights < 1 || flights !== Math.floor(flights)) return null;
  const node = (i: number) => ({ x: route.nodes[i * 3], y: route.nodes[i * 3 + 1], z: route.nodes[i * 3 + 2] });
  const esc = 2 * flights;
  const ps: RoofPart[] = [];
  for (let k = 0; k < R; k++) { const c = node(esc + 2 * k), p = partAt(parts, c.x, c.y, c.z); if (!p) return null; ps.push(p); }
  const top = (p: RoofPart) => p.y0 + p.h;
  const roofs: RoofInfo[] = ps.map((p, k) => {
    const sx = k % 2 ? 1 : -1, sz = k % 3 ? 1 : -1;
    const bulk = { x: p.x + sx * (p.w / 2 - 2.6), z: p.z + sz * (p.d / 2 - 2.4) };
    const door = { x: bulk.x, z: bulk.z - sz * (BULK_HZ + 1.5) }; // 1.65 m in front of the door
    const ok = Math.abs(door.z - p.z) < p.d / 2 - 0.7 && Math.abs(door.x - p.x) < p.w / 2 - 0.7;
    return { x: p.x, z: p.z, w: p.w, d: p.d, top: top(p), bulk, door: ok ? door : null, link: null };
  });
  /** clamp a point into roof k (inset m) */
  const clampIn = (k: number, x: number, z: number, m = 0.7) => {
    const f = roofs[k];
    return { x: Math.max(f.x - f.w / 2 + m, Math.min(f.x + f.w / 2 - m, x)), z: Math.max(f.z - f.d / 2 + m, Math.min(f.z + f.d / 2 - m, z)) };
  };
  const wps: RoofWp[] = [];
  const add = (x: number, y: number, z: number, r: number, tag: WpTag, roof: number, hold?: number) => wps.push({ x, y, z, r, tag, roof, hold });

  // ---- street → fire escape → roof 1
  add(route.start[0], route.start[1], route.start[2], 2.5, 'start', -1);
  for (let i = 0; i < esc; i++) { const n = node(i); add(n.x, n.y, n.z, 0.65, 'esc', -1); }
  const head = node(esc - 1), A0 = roofs[0];
  const onX = Math.abs(head.x - A0.x) > A0.w / 2 - 0.05;
  const ent = onX ? clampIn(0, A0.x + Math.sign(head.x - A0.x) * (A0.w / 2 - 1.0), head.z) : clampIn(0, head.x, A0.z + Math.sign(head.z - A0.z) * (A0.d / 2 - 1.0));
  add(ent.x, A0.top, ent.z, 1.2, 'entry', 0);
  const entry = wps.length - 1;

  /** walk across roof k from the last waypoint to (x, z), around its bulkhead */
  const cross = (k: number, x: number, z: number) => {
    const f = roofs[k], a = wps[wps.length - 1], b = f.bulk;
    if (!hitsBox(a.x, a.z, x, z, b.x, b.z)) return;
    const cs: { x: number; z: number }[] = [];
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const c = clampIn(k, b.x + sx * (BULK_HX + CLEAR + 0.5), b.z + sz * (BULK_HZ + CLEAR + 0.5), 0.6);
      if (!inBox(c.x, c.z, b.x, b.z, CLEAR + 0.1)) cs.push(c);
    }
    let best: { x: number; z: number }[] | null = null, bl = 1e9;
    const len = (pts: { x: number; z: number }[]) => { let l = 0, px = a.x, pz = a.z; for (const p of [...pts, { x, z }]) { l += Math.hypot(p.x - px, p.z - pz); px = p.x; pz = p.z; } return l; };
    const clear = (pts: { x: number; z: number }[]) => { let px = a.x, pz = a.z; for (const p of [...pts, { x, z }]) { if (hitsBox(px, pz, p.x, p.z, b.x, b.z)) return false; px = p.x; pz = p.z; } return true; };
    for (const c of cs) if (clear([c]) && len([c]) < bl) { best = [c]; bl = len([c]); }
    if (!best) for (const c of cs) for (const e of cs) if (c !== e && clear([c, e]) && len([c, e]) < bl) { best = [c, e]; bl = len([c, e]); }
    for (const p of best ?? []) add(p.x, f.top, p.z, 1.2, 'detour', k);
  };

  /** footprint of the previous connector's stair where it lies on this roof (don't line up on / walk under it) */
  let stair: { ax: boolean; lat: number; lo: number; hi: number } | null = null;
  const onStair = (p: { x: number; z: number }) => !!stair && Math.abs((stair.ax ? p.z : p.x) - stair.lat) < 1.1 && (stair.ax ? p.x : p.z) > stair.lo - 0.3 && (stair.ax ? p.x : p.z) < stair.hi + 0.3;
  for (let k = 0; k < R; k++) {
    const f = roofs[k];
    if (o.drops && f.door) { cross(k, f.door.x, f.door.z); add(f.door.x, f.top, f.door.z, 1.3, 'drop', k, 1.0); }
    if (k === R - 1) break;
    // connector k: roof k → roof k+1 on the link axis (the axis along which the two footprints are apart)
    const A = ps[k], B = ps[k + 1], C = node(esc + 2 * k + 1), fB = roofs[k + 1];
    const gx = Math.abs(B.x - A.x) - (A.w + B.w) / 2, gz = Math.abs(B.z - A.z) - (A.d + B.d) / 2;
    const ax = gx >= gz, gap = Math.max(0, ax ? gx : gz), diff = Math.abs(top(B) - top(A));
    const dir = Math.sign(ax ? B.x - A.x : B.z - A.z) || 1, lat = ax ? C.z : C.x, cu = ax ? C.x : C.z;
    const eA = (ax ? A.x : A.z) + dir * (ax ? A.w : A.d) / 2, eB = (ax ? B.x : B.z) - dir * (ax ? B.w : B.d) / 2;
    let uNear: number, uFar: number, kind: RoofInfo['link'];
    if (gap > 0.5 && plankOK(gap, diff)) { kind = 'plank'; uNear = eA - dir * 1.0; uFar = eB + dir * 1.2; }
    else if (diff > 0.4 || gap > 0.5) { kind = 'stair'; const hl = (stairRun(diff) + gap + 0.5) / 2; uNear = cu - dir * (hl + 0.9); uFar = cu + dir * (hl + 0.9); }
    else { kind = 'step'; uNear = eA - dir * 1.0; uFar = eB + dir * 1.2; }
    f.link = kind;
    const at = (u: number) => (ax ? { x: u, z: lat } : { x: lat, z: u });
    const ne = at(uNear), fa = at(uFar);
    const neC = clampIn(k, ne.x, ne.z, 0.4), faC = clampIn(k + 1, fa.x, fa.z, 0.6);
    let alC = neC;
    for (const back of [2.6, 1.8, 1.3]) { const a = at(uNear - dir * back), c = clampIn(k, a.x, a.z, 0.6); alC = c; if (!onStair(c)) break; }
    // short roofs: the landing of the last connector can already be on this line, past the line-up / edge point
    const ahead = (p: { x: number; z: number }) => { const w = wps[wps.length - 1]; return Math.abs((ax ? w.z : w.x) - lat) > 0.6 || ((ax ? p.x : p.z) - (ax ? w.x : w.z)) * dir > 0.3; };
    const alOk = !inBox(alC.x, alC.z, f.bulk.x, f.bulk.z) && !onStair(alC) && Math.hypot(alC.x - neC.x, alC.z - neC.z) > 1.2 && ahead(alC);
    if (alOk) { cross(k, alC.x, alC.z); add(alC.x, f.top, alC.z, 0.9, 'align', k); } else if (ahead(neC)) cross(k, neC.x, neC.z);
    if (ahead(neC)) add(neC.x, f.top, neC.z, 0.8, 'edge', k);
    if (kind !== 'step') add(C.x, C.y, C.z, 1.0, 'plank', k);
    if (kind === 'stair' && top(B) < top(A)) { const hl = (stairRun(diff) + gap + 0.5) / 2; stair = { ax, lat, lo: cu - hl, hi: cu + hl }; } else stair = null;
    add(faC.x, fB.top, faC.z, 1.2, 'land', k + 1);
  }
  // finish: the corner / edge middle of the last roof farthest from where you landed, clear of the bulkhead
  const kL = R - 1, fL = roofs[kL], last = wps[wps.length - 1];
  if (!o.drops) {
    let best: { x: number; z: number } | null = null, bd = -1;
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const c = clampIn(kL, fL.x + sx * fL.w / 2, fL.z + sz * fL.d / 2, 1.8);
      if (inBox(c.x, c.z, fL.bulk.x, fL.bulk.z, CLEAR + 0.6)) continue;
      const d = Math.hypot(c.x - last.x, c.z - last.z);
      if (d > bd) { bd = d; best = c; }
    }
    const fin = best ?? { x: fL.x, z: fL.z };
    cross(kL, fin.x, fin.z);
    add(fin.x, fL.top, fin.z, 1.6, 'finish', kL);
  } else wps[wps.length - 1].tag = 'finish';
  let length = 0;
  for (let i = 1; i < wps.length; i++) length += Math.hypot(wps[i].x - wps[i - 1].x, wps[i].y - wps[i - 1].y, wps[i].z - wps[i - 1].z);
  return { wps, roofs, entry, length };
}
