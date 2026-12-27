import { piers } from '../systems/MonorailTrack';

/**
 * The monorail's piers stand on the middle line of four streets. Cars crossing that line (going round something, police closing in from
 * both sides, roadblocks) ask here first. Positions along each street, no allocations after the first call.
 */
let lines: { z: boolean; line: number; at: number[] }[] | null = null;
function table() {
  if (lines) return lines;
  lines = [];
  for (const p of piers()) {
    const z = Math.abs(Math.sin(p.yaw)) > 0.5, line = z ? p.x : p.z; // yaw 0 = along x
    let l = lines.find((q) => q.z === z && Math.abs(q.line - line) < 0.5);
    if (!l) lines.push((l = { z, line, at: [] }));
    l.at.push(z ? p.z : p.x);
  }
  return lines;
}

/** a pier on street `line` (axis 'z' = the street runs along z) between `back` metres behind and `ahead` metres in front of `along`, driving in `dir` */
export function pierOnLine(axis: 'x' | 'z', line: number, along: number, dir: number, back: number, ahead: number): boolean {
  for (const l of table()) {
    if (l.z !== (axis === 'z') || Math.abs(l.line - line) > 1) continue;
    for (const a of l.at) { const d = (a - along) * dir; if (d > -back && d < ahead) return true; }
  }
  return false;
}

/** a pier within `far` metres straight ahead of (x, z) and less than `half` metres to either side; (fx, fz) = unit direction */
export function pierAhead(x: number, z: number, fx: number, fz: number, far: number, half: number): boolean {
  for (const l of table()) {
    const off = (l.z ? x : z) - l.line;
    if (off > far + half || off < -far - half) continue;
    for (const p of l.at) {
      const dx = (l.z ? l.line : p) - x, dz = (l.z ? p : l.line) - z, a = dx * fx + dz * fz;
      if (a > -3 && a < far && Math.abs(dx * fz - dz * fx) < half) return true;
    }
  }
  return false;
}

/** how far to the right of (x, z) a point must move so that it passes `room` metres right of a pier next to it; (tx, tz) = driving direction. 0 = no pier there */
export function pierShift(x: number, z: number, tx: number, tz: number, room: number): number {
  for (const l of table()) {
    if (Math.abs((l.z ? x : z) - l.line) > room || Math.abs(l.z ? tz : tx) < 0.7) continue;
    for (const p of l.at) {
      const dx = (l.z ? l.line : p) - x, dz = (l.z ? p : l.line) - z;
      if (Math.abs(dx * tx + dz * tz) > 5) continue;
      return Math.max(0, dz * tx - dx * tz + room);
    }
  }
  return 0;
}
