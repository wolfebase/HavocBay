import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';

/**
 * What stands wholly behind a big building is not drawn in the main pass. Exact and stateless: every frame the 24 building boxes
 * that cover most of the view each give a shadow volume seen from the camera (planes through the eye and the box's outline + its
 * front faces); a bounding sphere entirely inside one of them cannot be seen. No rays, no history, so nothing pops: a thing
 * is skipped only while it is really covered. Shadow passes and other cameras are not touched.
 *
 * Used by StaticCull.main (whole static groups, ChunkCull.ts) and by the main-pass mesh test in Culling.ts (everything else).
 * Occluders: `city.buildings` boxes (opaque facades, walls at the box faces), never the round ones; houses wall to wall count as one.
 * On by default on desktop: 17 views compared pixel by pixel (tools/qa/examples/occl-proof.mjs). `?occl=0` = off, `?occl=1` = on.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
export const occl = { on: Q.has('occl') ? Q.get('occl') === '1' : !IS_MOBILE, boxes: 0, used: 0, hidden: 0 };
(globalThis as any).__occl = occl;

/** Live A/B (`?auto&occlab=1`; the picture is the same either way): 2 s on, 2 s off, ms from the main cull to the end of the main pass
 *  while at least 100 things are covered. PerfBeacon sends it as `occlAB` and starts over. 2026-12-22 on the stream: on was faster in 10 of 10 minutes, mostly 0.7-1.0 ms of 6.5-10. */
const ab = { run: Q.has('auto') && !Q.has('occl') && !IS_MOBILE && Q.get('occlab') === '1', t0: 0, frame: 0, dense: false, n: [0, 0], ms: [0, 0] };
export function occlAB() {
  if (!ab.run) return null;
  const f = (i: number) => (ab.n[i] ? +(ab.ms[i] / ab.n[i]).toFixed(2) : 0), r = { off: f(0), on: f(1), framesOff: ab.n[0], framesOn: ab.n[1] };
  ab.n[0] = ab.n[1] = ab.ms[0] = ab.ms[1] = 0; return r;
}
/** the main pass is over (StaticCull.restoreAll) */
export function occlEnd() {
  if (!ab.t0) return;
  const d = performance.now() - ab.t0, k = Math.floor(ab.t0 / 2000), on = k % 2; ab.t0 = 0;
  if (occl.on) ab.dense = occl.hidden >= 100;
  // the first frames after a flip rebuild instance lists: left out; one very slow frame says nothing about culling
  if (ab.dense && ++ab.frame > 10 && d < 80) { ab.n[on]++; ab.ms[on] += d; }
}

const MAX = 24, RANGE = 260, MIN_W = 7, MIN_H = 7, INSET = 0.25, MAX_R = 45;
interface Box { x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }
let boxes: Box[] = [];
/** 4 numbers a plane (inward normal, offset), up to 10 planes a box */
const planes = new Float64Array(MAX * 10 * 4), count = new Uint8Array(MAX);
const pick: { b: Box; s: number }[] = [];
const _f = new THREE.Frustum(), _m = new THREE.Matrix4(), _s = new THREE.Sphere();
let nb = 0, ready = false, ex = 0, ey = 0, ez = 0;

export function setOccluders(list: { x: number; z: number; w: number; d: number; h: number; y0?: number; round?: boolean }[]) {
  boxes = [];
  for (const b of list) {
    const y0 = b.y0 ?? 0, y1 = b.h + 0.18;
    if (b.round || b.w < MIN_W || b.d < MIN_W || y1 - y0 < MIN_H) continue;
    // from the ground: the ground below the walls hides what is under it, so the box goes down
    boxes.push({ x0: b.x - b.w / 2 + INSET, x1: b.x + b.w / 2 - INSET, z0: b.z - b.d / 2 + INSET, z1: b.z + b.d / 2 - INSET, y0: y0 > 1 ? y0 : -40, y1: y1 - INSET });
  }
  rows();
  occl.boxes = boxes.length;
}

/** Houses that stand wall to wall hide more together than one by one: the box inside a row (common depth, lowest roof, no gap) is solid too. */
function rows() {
  const single = boxes, all = new Map<string, Box>(), key = (b: Box) => [b.x0, b.x1, b.y0, b.y1, b.z0, b.z1].map((v) => v.toFixed(1)).join();
  for (const b of single) all.set(key(b), b);
  const GAP = 2 * INSET + 0.15; // both were inset
  for (const a of single) for (const ax of ['x', 'z'] as const) {
    if (a.y0 > 0) continue;
    const cur = { ...a }, u0 = ax === 'x' ? 'x0' : 'z0', u1 = ax === 'x' ? 'x1' : 'z1', v0 = ax === 'x' ? 'z0' : 'x0', v1 = ax === 'x' ? 'z1' : 'x1';
    for (let n = 0; n < 12; n++) {
      let best: Box | null = null, area = (cur[u1] - cur[u0]) * cur.y1;
      for (const b of single) {
        if (b.y0 > 0 || b[u0] > cur[u1] + GAP || b[u1] <= cur[u1] + 1 || b[u0] < cur[u0]) continue;
        const c = { ...cur }; c[u1] = b[u1]; c[v0] = Math.max(cur[v0], b[v0]); c[v1] = Math.min(cur[v1], b[v1]); c.y1 = Math.min(cur.y1, b.y1);
        if (c[v1] - c[v0] < 4 || c.y1 < MIN_H) continue;
        const s = (c[u1] - c[u0]) * c.y1; if (s > area) { area = s; best = c; }
      }
      if (!best) break;
      Object.assign(cur, best); all.set(key(cur), { ...cur });
    }
  }
  boxes = [...all.values()];
}

/** plane through the eye and the edge a-b, facing the box (its centre is inside) */
function edge(o: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, b: Box): boolean {
  const ux = ax - ex, uy = ay - ey, uz = az - ez, vx = bx - ex, vy = by - ey, vz = bz - ez;
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz); if (l < 1e-6) return false;
  nx /= l; ny /= l; nz /= l;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, cz = (b.z0 + b.z1) / 2;
  if (nx * (cx - ex) + ny * (cy - ey) + nz * (cz - ez) < 0) { nx = -nx; ny = -ny; nz = -nz; }
  planes[o] = nx; planes[o + 1] = ny; planes[o + 2] = nz; planes[o + 3] = -(nx * ex + ny * ey + nz * ez);
  return true;
}

function build(b: Box, slot: number): boolean {
  let n = 0; const base = slot * 40;
  const face = (nx: number, ny: number, nz: number, d: number) => { const o = base + n * 4; planes[o] = nx; planes[o + 1] = ny; planes[o + 2] = nz; planes[o + 3] = d; n++; };
  // faces seen from the eye: behind them (inward normals)
  const fx = ex < b.x0 ? -1 : ex > b.x1 ? 1 : 0, fy = ey < b.y0 ? -1 : ey > b.y1 ? 1 : 0, fz = ez < b.z0 ? -1 : ez > b.z1 ? 1 : 0;
  if (!fx && !fy && !fz) return false; // inside
  if (fx < 0) face(1, 0, 0, -b.x0); else if (fx > 0) face(-1, 0, 0, b.x1);
  if (fy < 0) face(0, 1, 0, -b.y0); else if (fy > 0) face(0, -1, 0, b.y1);
  if (fz < 0) face(0, 0, 1, -b.z0); else if (fz > 0) face(0, 0, -1, b.z1);
  // outline edges: one of the two faces that meet there is seen, the other is not
  for (let sy = -1; sy <= 1; sy += 2) for (let sz = -1; sz <= 1; sz += 2) if ((fy === sy) !== (fz === sz)) { const y = sy < 0 ? b.y0 : b.y1, z = sz < 0 ? b.z0 : b.z1; if (!edge(base + n * 4, b.x0, y, z, b.x1, y, z, b)) return false; n++; }
  for (let sx = -1; sx <= 1; sx += 2) for (let sz = -1; sz <= 1; sz += 2) if ((fx === sx) !== (fz === sz)) { const x = sx < 0 ? b.x0 : b.x1, z = sz < 0 ? b.z0 : b.z1; if (!edge(base + n * 4, x, b.y0, z, x, b.y1, z, b)) return false; n++; }
  for (let sx = -1; sx <= 1; sx += 2) for (let sy = -1; sy <= 1; sy += 2) if ((fx === sx) !== (fy === sy)) { const x = sx < 0 ? b.x0 : b.x1, y = sy < 0 ? b.y0 : b.y1; if (!edge(base + n * 4, x, y, b.z0, x, y, b.z1, b)) return false; n++; }
  count[slot] = n;
  return true;
}

/** choose this frame's occluders (main pass, view camera) */
export function occlBegin(camera: THREE.Camera) {
  ready = false; nb = 0; occl.hidden = 0; occl.used = 0;
  if (ab.run) { ab.t0 = performance.now(); const on = Math.floor(ab.t0 / 2000) % 2 === 1; if (on !== occl.on) { occl.on = on; ab.frame = 0; } }
  if (!occl.on || !boxes.length || !(camera as THREE.PerspectiveCamera).isPerspectiveCamera) return;
  const e = camera.matrixWorld.elements; ex = e[12]; ey = e[13]; ez = e[14];
  _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  _f.setFromProjectionMatrix(_m, camera.coordinateSystem, (camera as any).reversedDepth);
  let np = 0;
  for (const b of boxes) {
    const dx = Math.max(b.x0 - ex, 0, ex - b.x1), dz = Math.max(b.z0 - ez, 0, ez - b.z1);
    if (dx > RANGE || dz > RANGE) continue;
    const dy = Math.max(b.y0 - ey, 0, ey - b.y1), d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > RANGE * RANGE || d2 < 0.36) continue; // touching or inside: no
    const s = ((b.x1 - b.x0 + b.z1 - b.z0) * Math.min(60, b.y1 - Math.max(0, b.y0))) / (d2 + 25);
    if (np === MAX && s <= pick[MAX - 1].s) continue;
    _s.center.set((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, (b.z0 + b.z1) / 2); _s.radius = Math.hypot(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0) / 2;
    if (!_f.intersectsSphere(_s)) continue;
    let i = np < MAX ? np++ : MAX - 1;
    const slot = pick[i] ?? (pick[i] = { b, s }); slot.b = b; slot.s = s;
    while (i > 0 && pick[i - 1].s < pick[i].s) { const t = pick[i]; pick[i] = pick[i - 1]; pick[i - 1] = t; i--; }
  }
  for (let i = 0; i < np; i++) if (build(pick[i].b, nb)) nb++;
  ready = nb > 0; occl.used = nb;
}

/** wholly behind one of this frame's buildings? */
export function occluded(x: number, y: number, z: number, r: number): boolean {
  if (!ready || r > MAX_R) return false;
  const q = r + 0.3;
  for (let i = 0; i < nb; i++) {
    let o = i * 40, k = count[i];
    for (; k > 0; k--, o += 4) if (planes[o] * x + planes[o + 1] * y + planes[o + 2] * z + planes[o + 3] < q) break;
    if (k === 0) { occl.hidden++; return true; }
  }
  return false;
}
