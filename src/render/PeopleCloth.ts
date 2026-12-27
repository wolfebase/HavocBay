import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';

/**
 * Whole clothes for the crowds (PeopleKit) and, on the desktop, for all pedestrians. The characters' coarse detail levels were thinned piece by piece: from 26 m on, shirt and trousers no longer met (one
 * saw through the waist), sleeves had 6 triangles and shorts ended in points. Here the clothes of the FULL level, whose hems are straight, are thinned instead,
 * pieces that touch each other in one go so that their seams stay shut. Skin, head, hair and hats stay as they are.
 */
const LEGS = 2, ARM_A = 3, ARM_B = 4, LEG_A = 5, LEG_B = 6; // zones (aSlot) and layers (aLayer) as numbered in CharacterModel
type Part = [slot: number, layer: number];
/** pieces, triangles of the near body, triangles of the far body */
const GROUPS: [Part[], number, number][] = [
  [[[1, 17], [LEGS, 0], [13, 0], [LEG_A, 0], [ARM_A, 12]], 950, 430],
  [[[LEG_B, 16]], 260, 130], [[[LEG_B, 15]], 330, 140], [[[ARM_B, 14]], 220, 130], [[[ARM_A, 11]], 130, 60], [[[ARM_B, 13]], 220, 110],
  [[[10, 7], [16, 7], [17, 7]], 750, 380], // the jacket with its sleeves and bands
];
const zone = (g: THREE.BufferGeometry, i: number) => g.attributes.aSlot.getX(i) * 64 + g.attributes.aLayer.getX(i);

/** whole clothes for every pedestrian too (CharacterModel); off on phones, and with ?pedclothes=0 */
export const PED_CLOTHES = !IS_MOBILE && !/[?&]pedclothes=0/.test(typeof location === 'undefined' ? '' : location.search);
/** longest piece of work without a pause, ms, per step */
export const bakeStat: Record<string, number> = {};
export const lap = (step: string, since: number) => { const ms = Math.round((performance.now() - since) * 10) / 10; if (ms > (bakeStat[step] ?? 0)) bakeStat[step] = ms; };
export const pause = () => ((globalThis as any).__folkFast ? Promise.resolve() : new Promise<void>((r) => setTimeout(r, 12))); // __folkFast: tests only

/**
 * The detail levels all characters of a kind share get whole clothes: worked out in slices beside the game, then put into the SAME geometry objects in one go, so
 * that everybody changes in one frame. dispose() first: it frees the old buffers on the graphics card, the next draw sends the new ones.
 */
export async function clothe(full: THREE.BufferGeometry, levels: THREE.BufferGeometry[]): Promise<boolean> {
  const made: THREE.BufferGeometry[] = []; for (let i = 0; i < levels.length; i++) made.push(await wholeClothes(full, levels[i], i > 0, lap, pause));
  const t = performance.now();
  levels.forEach((g, i) => { g.dispose(); for (const a in made[i].attributes) g.setAttribute(a, made[i].attributes[a]); g.setIndex(made[i].index); });
  lap('cloth swap', t); return true;
}

/** `level` (near or far body, with the character's own attribute names) with its clothes replaced by thinned ones of `full` */
export async function wholeClothes(full: THREE.BufferGeometry, level: THREE.BufferGeometry, far: boolean, step: (name: string, since: number) => void, pause: () => Promise<void>): Promise<THREE.BufferGeometry> {
  // @ts-ignore three ships this file without types
  const { MeshoptSimplifier: M } = await import('three/addons/libs/meshopt_simplifier.module.js'); await M.ready;
  const names = ['position', 'normal', 'uv', 'aAO', 'aSlot', 'aLayer', 'skinIndex', 'skinWeight'], swap = new Set<number>(), take: { g: THREE.BufferGeometry; ix: ArrayLike<number> }[] = [];
  const fx = full.index!.array, at = new Map<number, number[]>(); let t = performance.now();
  for (let k = 0; k < fx.length; k += 3) { const z = zone(full, fx[k]); let l = at.get(z); if (!l) at.set(z, l = []); l.push(fx[k], fx[k + 1], fx[k + 2]); }
  step('cloth sort', t); await pause();
  for (const [parts, near, away] of GROUPS) {
    t = performance.now(); const ix: number[] = []; for (const [s, l] of parts) { const z = s * 64 + l; swap.add(z); for (const v of at.get(z) ?? []) ix.push(v); }
    if (!ix.length) continue;
    const own = pick(full, ix, ['position']); // only its own points, or the simplifier walks the whole body
    const [thin] = M.simplify(own.ix, parts[0][0] === 1 ? armsDown(own.data.position) : own.data.position, 3, (far ? away : near) * 3, 0.2, []) as [Uint32Array];
    take.push({ g: full, ix: Array.from(thin, (v) => own.from[v]) }); step('cloth thin', t); await pause();
  }
  t = performance.now(); const lx = level.index!.array, rest: number[] = []; for (let k = 0; k < lx.length; k += 3) if (!swap.has(zone(level, lx[k]))) rest.push(lx[k], lx[k + 1], lx[k + 2]);
  take.push({ g: level, ix: rest }); step('cloth sort', t); await pause();
  const got: ReturnType<typeof pick>[] = []; for (const { g, ix } of take) { t = performance.now(); got.push(pick(g, ix, names)); step('cloth pick', t); await pause(); }
  t = performance.now(); const out = new THREE.BufferGeometry(), n = got.reduce((s, p) => s + p.from.length, 0);
  for (const a of names) {
    const src = level.getAttribute(a) as THREE.BufferAttribute, arr = new (src.array.constructor as any)(n * src.itemSize); let o = 0;
    for (const p of got) { arr.set(p.data[a], o); o += p.data[a].length; } out.setAttribute(a, new THREE.BufferAttribute(arr, src.itemSize, src.normalized));
  }
  const index = new Uint32Array(got.reduce((s, p) => s + p.ix.length, 0)); let o = 0, base = 0; for (const p of got) { for (const v of p.ix) index[o++] = v + base; base += p.from.length; }
  out.setIndex(new THREE.BufferAttribute(index, 1)); step('cloth join', t); return out;
}

/** the shirt is thinned as it is worn, arms down: with the arms spread the sleeve is a plain tube, and long triangles across the shoulder tore open when it bent */
function armsDown(p: Float32Array): Float32Array {
  const o = p.slice(); for (let i = 0; i < p.length; i += 3) {
    const x = Math.abs(p[i]), y = p[i + 1], t = y > 1.3 ? THREE.MathUtils.smoothstep(x, 0.1, 0.25) : 0; if (!t) continue; const a = -1.2 * t, u = x - 0.17, v = y - 1.45;
    o[i] = Math.sign(p[i]) * (0.17 + u * Math.cos(a) - v * Math.sin(a)); o[i + 1] = 1.45 + u * Math.sin(a) + v * Math.cos(a);
  } return o;
}

/** the bare forearm began in a zigzag, half of it outside the short sleeve: its open upper edge goes up inside (the shader cuts skin at the hem) */
export function tuckArm(full: THREE.BufferGeometry) {
  const all = full.index!.array, arm: number[] = []; for (let k = 0; k < all.length; k += 3) if (zone(full, all[k]) === ARM_B * 64 + 13) arm.push(all[k], all[k + 1], all[k + 2]);
  if (!arm.length) return; const p = pick(full, arm, ['position']), P = full.attributes.position;
  const pos = p.data.position as Float32Array, edges = new Map<string, number[]>(), id = (i: number) => `${Math.round(pos[i * 3] * 4000)},${Math.round(pos[i * 3 + 1] * 4000)},${Math.round(pos[i * 3 + 2] * 4000)}`, ids = p.from.map((_, i) => id(i));
  let lo = 9; for (let i = 0; i < ids.length; i++) lo = Math.min(lo, Math.abs(pos[i * 3]));
  for (let k = 0; k < p.ix.length; k += 3) for (let c = 0; c < 3; c++) { const a = p.ix[k + c], b = p.ix[k + (c + 1) % 3], e = ids[a] < ids[b] ? `${ids[a]}|${ids[b]}` : `${ids[b]}|${ids[a]}`, l = edges.get(e); if (l) l.push(a, b); else edges.set(e, [a, b]); }
  const rim = new Set<string>(); for (const l of edges.values()) if (l.length === 2) for (const i of l) if (Math.abs(pos[i * 3]) < lo + 0.06) rim.add(ids[i]);
  for (let i = 0; i < ids.length; i++) if (rim.has(ids[i])) { pos[i * 3] = Math.sign(pos[i * 3]) * (lo - 0.01); pos[i * 3 + 1] = 1.42 + (pos[i * 3 + 1] - 1.42) * 0.97; }
  p.from.forEach((v, i) => P.setXYZ(v, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
}

/** the points these triangles use, renumbered, with their attributes */
function pick(g: THREE.BufferGeometry, ix: ArrayLike<number>, names: string[]) {
  const to = new Int32Array(g.attributes.position.count).fill(-1), from: number[] = [], out = new Uint32Array(ix.length), data: Record<string, any> = {};
  for (let k = 0; k < ix.length; k++) { const v = ix[k]; if (to[v] < 0) { to[v] = from.length; from.push(v); } out[k] = to[v]; }
  for (const a of names) { const s = g.getAttribute(a) as THREE.BufferAttribute, w = s.itemSize, q = s.array, d = new (q.constructor as any)(from.length * w); for (let i = 0; i < from.length; i++) for (let c = 0; c < w; c++) d[i * w + c] = q[from[i] * w + c]; data[a] = d; }
  return { from, ix: out, data };
}

/** half width, depth behind and in front of the axis (x 0, z -0.05) of a plain neck, by height */
const NECK = { man: { y: [1.46, 1.5, 1.54, 1.565, 1.6, 1.64, 1.68], a: [0.071, 0.071, 0.0695, 0.067, 0.063, 0.059, 0.058], b: [0.067, 0.066, 0.063, 0.057, 0.045, 0.034, 0.032], f: 0.065 },
  woman: { y: [1.44, 1.48, 1.51, 1.535, 1.57, 1.6, 1.64], a: [0.053, 0.0515, 0.049, 0.0465, 0.046, 0.049, 0.054], b: [0.047, 0.045, 0.042, 0.038, 0.033, 0.032, 0.04], f: 0.051 } };
const along = (y: number, ys: number[], v: number[]) => { let i = 0; while (i < ys.length - 2 && y > ys[i + 1]) i++; const t = Math.min(1, Math.max(0, (y - ys[i]) / (ys[i + 1] - ys[i]))); return v[i] + (v[i + 1] - v[i]) * t; };
/** radius of that neck in direction (s, c) = (x, z) / length; round in front, an oval behind */
function neckR(n: typeof NECK.man, y: number, s: number, c: number) { const h = 0.012, e = (v: number[]) => (along(y - h, n.y, v) + 2 * along(y, n.y, v) + along(y + h, n.y, v)) / 4, a = e(n.a), b = c < 0 ? e(n.b) : n.f; return 1 / Math.sqrt((s / a) ** 2 + (c / b) ** 2); }
function neckN(n: typeof NECK.man, y: number, x: number, z: number): [number, number, number] {
  const r = Math.hypot(x, z) || 1, s = x / r, c = z / r, d = 0.02, R = neckR(n, y, s, c), Rt = (neckR(n, y, s * Math.cos(d) + c * Math.sin(d), c * Math.cos(d) - s * Math.sin(d)) - neckR(n, y, s * Math.cos(d) - c * Math.sin(d), c * Math.cos(d) + s * Math.sin(d))) / (2 * d), Ry = (neckR(n, y + 0.01, s, c) - neckR(n, y - 0.01, s, c)) / 0.02;
  const nx = s - c * Rt / R, nz = c + s * Rt / R, l = Math.hypot(nx, nz, Ry); return [nx / l, -Ry / l, nz / l];
}
/** two cords and a deep valley ran down the nape, with a hard seam in the middle, and the neck ended in a shelf above the collar: lay the skin on a plain neck (all of it low down, only the back higher up) */
export function smoothNeck(g: THREE.BufferGeometry, female: boolean) {
  const n = female ? NECK.woman : NECK.man, P = g.attributes.position, N = g.attributes.normal, A = g.attributes.aAO, S = THREE.MathUtils.smoothstep, y0 = n.y[0] - 0.02, top = female ? 1.6 : 1.64, low = female ? 1.525 : 1.565;
  for (let i = 0; i < P.count; i++) {
    const y = P.getY(i); if (y < y0 || y > top + 0.03 || zone(g, i) !== 0) continue; const x = P.getX(i), z = P.getZ(i) + 0.05, r = Math.hypot(x, z); if (r > 0.11 || r < 0.01) continue;
    const t = Math.atan2(Math.abs(x), z) * 57.3, up = S(y, low, low + 0.03), at = S(t, 40 * up + 40, 40 * up + 75), w = at * (1 - S(y, top - 0.045, top)), v = at * (1 - S(y, top - 0.005, top + 0.03)); if (v <= 0) continue; // the light is evened out a little higher than the shape
    const R = neckR(n, y, x / r, z / r), k = 1 + (R / r - 1) * w, m = neckN(n, y, x, z); P.setXYZ(i, z < 0 && Math.abs(x) < 0.004 ? 0 : x * k, y, z * k - 0.05);
    A.setX(i, A.getX(i) + (1 - A.getX(i)) * w); const nx = N.getX(i) * (1 - v) + m[0] * v, ny = N.getY(i) * (1 - v) + m[1] * v, nz = N.getZ(i) * (1 - v) + m[2] * v, l = Math.hypot(nx, ny, nz) || 1; N.setXYZ(i, nx / l, ny / l, nz / l);
  }
  // the valley is painted into the skin too: the middle of the nape takes its colour from beside it, each half from its own side and its own patch of the texture
  const ix = g.index!.array, U = g.attributes.uv, side = new Map<number, number>(), up = new Map<number, number>(), patch = (i: number): number => { let q = i; while ((up.get(q) ?? q) !== q) q = up.get(q)!; return q; }, from: number[] = [], own = (i: number) => P.getY(i) > y0 && P.getY(i) < top + 0.02 && zone(g, i) === 0 && Math.hypot(P.getX(i), P.getZ(i) + 0.05) < 0.1, deg = (i: number) => Math.atan2(Math.abs(P.getX(i)), P.getZ(i) + 0.05) * 57.3;
  for (let k = 0; k < ix.length; k += 3) { const a = ix[k], b = ix[k + 1], c = ix[k + 2]; if (!own(a) || !own(b) || !own(c)) continue; const s = Math.sign(P.getX(a) + P.getX(b) + P.getX(c)); for (const v of [a, b, c]) { side.set(v, s); up.set(patch(v), patch(a)); } }
  for (const v of side.keys()) { const d = deg(v); if (d > 125 && d < 150) from.push(v); }
  const uv: [number, number, number][] = []; for (const [v, s] of side) { if (deg(v) < 150) continue; let best = -1, m = 9; for (const q of from) if (side.get(q) === s && patch(q) === patch(v)) { const d = Math.abs(P.getY(q) - P.getY(v)) + deg(q) * -0.0001; if (d < m) { m = d; best = q; } } if (best >= 0 && m < 0.03) uv.push([v, U.getX(best), U.getY(best)]); }
  for (const [v, a, b] of uv) U.setXY(v, a, b);
}

/** the man's neck has a notch on both sides, up to 4 cm above the collar (in the model itself): a strip of skin just behind it, moved like the skin next to it */
export function closeNeck(g: THREE.BufferGeometry) {
  const P = g.attributes.position, n0 = P.count, skin: number[] = [], pos: number[] = [], nor: number[] = [], like: number[] = [], ix: number[] = [], A = 7, H = 4;
  for (let i = 0; i < n0; i++) if (zone(g, i) === 0 && P.getY(i) > 1.47 && P.getY(i) < 1.61 && Math.hypot(P.getX(i), P.getZ(i) + 0.05) < 0.08) skin.push(i);
  for (const s of [1, -1]) for (let h = 0; h <= H; h++) for (let a = 0; a <= A; a++) {
    const t = (62 + a / A * 67) * Math.PI / 180, x = s * Math.sin(t), z = Math.cos(t), y = 1.475 + h / H * 0.108, r = neckR(NECK.man, y, x, z) - 0.0008, v = pos.length / 3; pos.push(x * r, y, z * r - 0.05); nor.push(...neckN(NECK.man, y, x, z));
    let best = 0, m = 9; for (const i of skin) { const d = Math.hypot(P.getX(i) - x * r, P.getY(i) - y, P.getZ(i) + 0.05 - z * r); if (d < m) { m = d; best = i; } } like.push(best);
    if (h < H && a < A) { const q = [v, v + 1, v + A + 1, v + 1, v + A + 2, v + A + 1]; ix.push(...(s > 0 ? q : [q[0], q[2], q[1], q[3], q[5], q[4]])); }
  }
  for (const name in g.attributes) {
    const o = g.attributes[name] as THREE.BufferAttribute, w = o.itemSize, arr = new (o.array.constructor as any)((n0 + like.length) * w); arr.set(o.array); const own = name === 'position' ? pos : name === 'normal' ? nor : null;
    for (let k = 0; k < like.length; k++) for (let c = 0; c < w; c++) arr[(n0 + k) * w + c] = own ? own[k * 3 + c] : o.array[like[k] * w + c]; g.setAttribute(name, new THREE.BufferAttribute(arr, w, o.normalized));
  }
  const old = g.index!.array, idx = new Uint32Array(old.length + ix.length); idx.set(old); ix.forEach((v, k) => { idx[old.length + k] = v + n0; }); g.setIndex(new THREE.BufferAttribute(idx, 1));
}
