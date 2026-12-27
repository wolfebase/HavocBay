/**
 * Outer walls for a free-standing Room. A Room's own walls belong to its interior group, which is hidden while
 * you are not near the glass or the open door; without outer walls it is then a roof in the air. Call it after
 * r.finish(), with the room's outside kit, before that kit is flushed (same draw call, no new mesh):
 *   roomShell(r, ex, WALL);            on a city block
 *   roomShell(r, ex, WALL, true);      on open ground (y 0): adds a stone base, 3 m wide all round, and a
 *                                      path to the pavement of the ring road when that is close
 *   roomShell(r, ex, WALL, true, 2);   + a street front, so a row of rooms does not look like a row of boxes:
 *                                      1 awning + planters, 2 pilasters + false gable, 3 dado, bench + water tank, 4 dark plinth, porch + roof units
 *   bays = true: the room has open bays without a door (a car wash, a garage): leave them open.
 */
import type { DressKit } from './DressKit';
import { INTERIORS, type Room } from './Interiors';

const ACCENT = [0xb8452f, 0x2f6f8f, 0xd9a23a, 0x3f7a4a, 0x7a4a86, 0x31547a];

export function roomShell(r: Room, ex: DressKit, color: number, base = false, front = 0, bays = false) {
  const it = INTERIORS.find((q) => q.group === r.group); if (!it) return;
  const { min, max } = it, y0 = min.y, H = max.y - y0, T = 0.05, OFF = 0.105, w = it.windows, nw = w.length / 6;
  const cx = (min.x + max.x) / 2, cz = (min.z + max.z) / 2, W = max.x - min.x, D = max.z - min.z;
  const solids = r.bodies.map((c) => { const p = c.translation(), e = c.halfExtents()!; return { x: p.x, y: p.y, z: p.z, hx: e.x, hy: e.y, hz: e.z }; });
  for (const [nx, nz] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
    const alongX = nx === 0, half = (alongX ? W : D) / 2 + 0.13, mid = alongX ? cx : cz;
    const at = alongX ? (nz < 0 ? min.z : max.z) + nz * OFF : (nx < 0 ? min.x : max.x) + nx * OFF;
    const wall = (a: number, b: number, lo: number, hi: number) => {
      if (b - a < 0.02 || hi - lo < 0.02) return; const c = mid + (a + b) / 2;
      if (alongX) ex.box(c, y0 + lo, at, b - a, hi - lo, T, color); else ex.box(at, y0 + lo, c, T, hi - lo, b - a, color);
    };
    const holes: [number, number, number, number][] = []; // from, to (along the wall), sill, top
    for (let i = 0; i < nw; i++) {
      if (Math.abs(w[i * 6 + 3] - nx) > 0.1 || Math.abs(w[i * 6 + 4] - nz) > 0.1) continue;
      if (Math.abs((alongX ? w[i * 6 + 2] : w[i * 6]) + (alongX ? nz : nx) * OFF - at) > 0.6) continue;
      const c = (alongX ? w[i * 6] : w[i * 6 + 2]) - mid, h = w[i * 6 + 5], door = i >= nw - it.doors.length;
      holes.push([c - h, c + h, door ? 0 : 1.05, door ? 2.6 : 2.55]);
    }
    // a stretch of the wall without a collider (you could walk through it): make it solid, unless it is a real opening
    const shut = (t: number) => holes.some((h) => t > h[0] - 0.3 && t < h[1] + 0.3) || solids.some((s) => Math.abs((alongX ? s.z : s.x) - at) < (alongX ? s.hz : s.hx) + 0.35 && Math.abs((alongX ? s.x : s.z) - mid - t) < (alongX ? s.hx : s.hz) + 0.15 && Math.abs(s.y - y0 - 1.4) < s.hy + 0.1);
    let gap: number | null = null;
    for (let t = -half + 0.4; t < half; t += 0.2) {
      const o = t < half - 0.4 && !shut(t);
      if (o && gap === null) gap = t; else if (!o && gap !== null) {
        const c = (gap + t) / 2, h = (t - gap) / 2;
        if (h > 0.3) { if (bays) holes.push([gap - 0.1, t - 0.1, 0, H]); else if (alongX) r.solid(mid + c, y0, at, h, H / 2, 0.08); else r.solid(at, y0, mid + c, 0.08, H / 2, h); }
        gap = null;
      }
    }
    holes.sort((a, b) => a[0] - b[0]);
    let from = -half;
    for (const [a, b, lo, hi] of holes) { wall(from, a, 0, H); const s = Math.max(a, from); wall(s, b, 0, lo); wall(s, b, hi, H); from = Math.max(from, b); }
    wall(from, half, 0, H);
  }
  if (base) {
    ex.box(cx, y0 - 0.5, cz, W + 6, 0.48, D + 6, 0x9a958a); r.solid(cx, y0 - 0.5, cz, W / 2 + 3, 0.24, D / 2 + 3);
    const gz = -505.4 - (max.z + 3), gx = min.x - 3 - 505.4; // to the pavement of the ring road
    if (gz > 0 && gz < 14) ex.box(cx + W / 2 + 1.4, y0 - 0.5, max.z + 3 + gz / 2, 2.6, 0.46, gz, 0xb0aa9c);
    if (gx > 0 && gx < 14) ex.box(505.4 + gx / 2, y0 - 0.5, min.z - 1.4, gx, 0.46, 2.6, 0xb0aa9c);
  }
  const d = it.doors[0];
  if (front && d && d.nx === 0) {
    const s = d.nz, z = d.z + s * 0.13, a = ACCENT[(Math.abs(Math.round(cx * 7 + cz)) + front) % ACCENT.length], top = y0 + H;
    if (front === 1) {
      for (let i = 0; i < 7; i++) ex.box(d.x + (i - 3) * 0.6, y0 + 2.72, z + s * 0.75, 0.6, 0.1, 1.5, i % 2 ? 0xf2ede0 : a);
      ex.box(d.x, y0 + 2.5, z + s * 1.48, 4.2, 0.24, 0.05, a);
      for (const u of [-1, 1]) { ex.box(d.x + u * 2.6, y0, z + s * 0.8, 1.5, 0.55, 0.7, 0x7a5236); ex.lump(d.x + u * 2.6, y0 + 0.75, z + s * 0.8, 0.7, 0.4, 0.38, 0x4a8a3c); }
    } else if (front === 2) {
      for (const u of [-1, 1]) for (const e of [W / 2 + 0.05, W / 4]) if (e > 4) ex.box(cx + u * e, y0, z + s * 0.06, 0.5, H, 0.26, a);
      ex.box(cx, top, d.z - s * 0.2, W * 0.62, 1.45, 0.3, color); ex.box(cx, top + 1.45, d.z - s * 0.2, W * 0.66, 0.16, 0.5, a);
      ex.box(d.x, y0 + 2.7, z + s * 0.55, 3.2, 0.14, 1.1, a);
    } else if (front === 3) {
      for (const u of [-1, 1]) ex.box(d.x + u * (W / 4 + 1), y0, z + s * 0.04, W / 2 - 2.6, 0.8, 0.12, a);
      ex.box(d.x + 3.4, y0 + 0.42, z + s * 0.75, 1.9, 0.08, 0.5, 0x8a5f36); for (const u of [-0.75, 0.75]) ex.box(d.x + 3.4 + u, y0, z + s * 0.75, 0.1, 0.42, 0.45, 0x2a3038);
      const tx = cx - W / 4, tz = cz - s * D / 5; for (const u of [-0.8, 0.8]) for (const v of [-0.8, 0.8]) ex.box(tx + u, top + 0.1, tz + v, 0.14, 1.5, 0.14, 0x3a3f45);
      ex.prism(tx, top + 1.6, tz, 1.25, 2, 0x8a6a4a, 10); ex.prism(tx, top + 3.6, tz, 1.35, 0.18, 0x3a3f45, 10);
    } else {
      ex.box(cx, y0, z + s * 0.03, W + 0.3, 0.35, 0.1, 0x3a3a3e, 0);
      ex.box(d.x, y0 + 2.85, z + s * 1.1, 4.4, 0.18, 2.2, a); for (const u of [-2, 2]) ex.box(d.x + u, y0, z + s * 2, 0.16, 2.85, 0.16, 0xe8e2d4);
      ex.box(cx + W / 4, top + 0.12, cz, 2.6, 1.1, 1.8, 0xa8b0b4); ex.box(cx + W / 4 - 3.4, top + 0.12, cz + 1, 1.5, 0.8, 1.5, 0x8f989c);
    }
  }
}
