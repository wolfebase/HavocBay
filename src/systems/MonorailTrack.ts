/**
 * The Bayline's way through the city: a closed loop above the middle lines of four streets (z = 0, x = 246, z = -246, x = -328), wide
 * curves over the crossings, piers in the median only. No house is nearer than 6 m to the line (checked against tools/footprints.txt).
 * CONTRACT: s = 0 is (-246, 0) and the line runs east from there; the show's train scene (src/dev/ShowExtras.ts) counts on it.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

export const RAIL_Y = 12;
const W = -328, E = 246, S = 0, N = -246, R = 24, PITCH = 82;
/** x, z on the line; the platform, the lift and the kiosk are on the outer side of the loop */
export const STATIONS = [
  { x: -205, z: S, name: 'RUST DOCKS TERMINUS' },
  { x: -41, z: S, name: 'CROWN CENTRAL' },
  { x: 205, z: S, name: 'NEON GATE' },
  { x: E, z: -107, name: 'EAST LIGHTS' },
  { x: 123, z: N, name: 'MIDLINE EAST' },
  { x: -123, z: N, name: 'MIDLINE WEST' },
  { x: -287, z: N, name: 'WEST DOCKS' },
  { x: W, z: -41, name: 'HARBOUR VIEW' },
];

/** straight piece (r = 0) or a left-hand quarter turn round (cx, cz) */
interface Piece { x: number; z: number; dx: number; dz: number; r: number; cx: number; cz: number; len: number; cum: number }
const PIECES: Piece[] = [];
export let TOTAL = 0;
function line(x1: number, z1: number, x2: number, z2: number) {
  const len = Math.hypot(x2 - x1, z2 - z1);
  PIECES.push({ x: x1, z: z1, dx: (x2 - x1) / len, dz: (z2 - z1) / len, r: 0, cx: 0, cz: 0, len, cum: TOTAL }); TOTAL += len;
}
function turn(x: number, z: number, dx: number, dz: number) { // left of (dx, dz) is (dz, -dx)
  const len = R * Math.PI / 2;
  PIECES.push({ x, z, dx, dz, r: R, cx: x + dz * R, cz: z - dx * R, len, cum: TOTAL }); TOTAL += len;
}
line(-246, S, E - R, S); turn(E - R, S, 1, 0);
line(E, S - R, E, N + R); turn(E, N + R, 0, -1);
line(E - R, N, W + R, N); turn(W + R, N, -1, 0);
line(W, N + R, W, S - R); turn(W, S - R, 0, 1);
line(W + R, S, -246, S);

export interface Pose { x: number; z: number; yaw: number }
export function positionAt(s: number, out: Pose) {
  let w = s % TOTAL; if (w < 0) w += TOTAL;
  let i = PIECES.length - 1; while (i > 0 && w < PIECES[i].cum) i--;
  const p = PIECES[i], d = w - p.cum;
  if (!p.r) { out.x = p.x + p.dx * d; out.z = p.z + p.dz * d; out.yaw = Math.atan2(-p.dz, p.dx); return; }
  const a = d / p.r, c = Math.cos(a), n = Math.sin(a), rx = p.x - p.cx, rz = p.z - p.cz; // turning left = yaw grows
  out.x = p.cx + rx * c + rz * n; out.z = p.cz + rz * c - rx * n; out.yaw = Math.atan2(-p.dz, p.dx) + a;
}
/** 8.5 m/s in and just before a curve, `top` elsewhere */
export function speedLimit(s: number, top: number): number {
  const w = ((s % TOTAL) + TOTAL) % TOTAL;
  for (const p of PIECES) if (p.r && w > p.cum - 16 && w < p.cum + p.len + 20) return Math.min(top, 8.5);
  return top;
}
export const stationS = STATIONS.map((s) => {
  for (const p of PIECES) if (!p.r) { const d = (s.x - p.x) * p.dx + (s.z - p.z) * p.dz; if (d >= 0 && d <= p.len && Math.abs((s.x - p.x) * p.dz - (s.z - p.z) * p.dx) < 0.1) return p.cum + d; }
  throw new Error(`station ${s.name} is not on the line`);
});
const tmp: Pose = { x: 0, z: 0, yaw: 0 };
/** along the line (dx, dz) and outwards (px, pz) at station i */
function frame(i: number) { positionAt(stationS[i], tmp); const dx = Math.cos(tmp.yaw), dz = -Math.sin(tmp.yaw); return { dx, dz, px: -dz, pz: dx }; }
const at = (i: number, along: number, out: number) => { const f = frame(i), s = STATIONS[i]; return { x: s.x + f.dx * along + f.px * out, z: s.z + f.dz * along + f.pz * out }; };
/** ticket kiosk on the pavement, where the player boards and gets off */
export const KIOSKS = STATIONS.map((_, i) => at(i, 6, 11.6));
/** four waiting people per station: two at the kiosk, two up on the platform */
export const WAITING = STATIONS.flatMap((_, i) => [{ ...at(i, 3.6, 11.4), y: 0.15 }, { ...at(i, 8.2, 11.2), y: 0.15 }, { ...at(i, -2.6, 3.7), y: RAIL_Y }, { ...at(i, 2.2, 3.4), y: RAIL_Y }]);
export const DEPOT = at(1, -9, 11.6);

/** piers stand 17, 41 and 65 m behind a crossing in the median of a straight; next to a curve right at its ends */
export function piers(): Pose[] {
  const out: Pose[] = [];
  for (const p of PIECES) {
    if (p.r) continue;
    const ds: number[] = [], base = p.dx ? p.x : p.z, dir = p.dx || p.dz;
    for (let d = 0; d <= p.len; d += 1) { const m = (((base + dir * d) % PITCH) + PITCH) % PITCH; if (m === 17 || m === 41 || m === 65) ds.push(d); }
    for (const e of [2, p.len - 2]) { positionAt(p.cum + e, tmp); const m = Math.abs((p.dx ? tmp.x : tmp.z) - Math.round((p.dx ? tmp.x : tmp.z) / PITCH) * PITCH); if (m > 13 && !ds.some((d) => Math.abs(d - e) < 9)) ds.push(e); }
    for (const d of ds) { const q = { x: 0, z: 0, yaw: 0 }; positionAt(p.cum + d, q); out.push(q); }
  }
  return out;
}

type Box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number, yaw?: number) => THREE.BufferGeometry;
export function buildTrack(box: Box): { track: THREE.BufferGeometry[]; stations: THREE.BufferGeometry[] } {
  const track: THREE.BufferGeometry[] = [], st: THREE.BufferGeometry[] = [];
  const beam = (s: number, len: number) => {
    positionAt(s + len / 2, tmp); const { x, z, yaw } = tmp;
    track.push(box(x, RAIL_Y - 0.35, z, len, 0.7, 1.6, 0x77787a, yaw), box(x, RAIL_Y + 0.08, z, len, 0.16, 0.5, 0x9aa4ad, yaw), box(x, RAIL_Y - 1.05, z, len, 0.7, 1.1, 0x8b8a85, yaw));
  };
  for (const p of PIECES) if (!p.r) beam(p.cum, p.len); else for (let k = 0, n = 14, l = p.len / n; k < n; k++) beam(p.cum + k * l - 0.06, l + 0.12);
  for (const q of piers()) {
    // concrete column on a kerbed foot, painted warning bands, a head that carries the beam
    track.push(box(q.x, 5.2, q.z, 1.1, 10.4, 1.1, 0x9b9a94), box(q.x, 10.05, q.z, 1.7, 0.5, 1.7, 0x8b8a85), box(q.x, 10.45, q.z, 2.2, 0.3, 2.2, 0x7c7b77), box(q.x, 0.17, q.z, 1.7, 0.34, 1.7, 0xa9a69c));
    for (let k = 0; k < 4; k++) track.push(box(q.x, 0.52 + k * 0.28, q.z, 1.14, 0.28, 1.14, k % 2 ? 0x23262b : 0xd8a51e));
  }
  for (let i = 0; i < STATIONS.length; i++) {
    positionAt(stationS[i], tmp); const yaw = tmp.yaw;
    const b = (along: number, y: number, out: number, l: number, h: number, w: number, hex: number) => { const q = at(i, along, out); st.push(box(q.x, y, q.z, l, h, w, hex, yaw)); };
    // platform on two brackets under the beam, yellow edge line, glass rail at the back, roof on four posts, name board
    b(0, RAIL_Y - 0.25, 3.5, 24, 0.4, 3.6, 0x8f9296); b(0, RAIL_Y - 0.03, 1.95, 24, 0.06, 0.3, 0xffc93c);
    for (const o of [-8, 8]) b(o, RAIL_Y - 0.85, 2.2, 0.7, 0.8, 5.2, 0x6b6e74);
    for (const o of [-7.2, 7.2]) b(o, RAIL_Y + 0.55, 5.2, 9.4, 1.1, 0.08, 0x9fd8e6);
    b(0, RAIL_Y + 3.1, 3.6, 20, 0.16, 3.6, 0x17809a); b(0, RAIL_Y + 3.0, 1.85, 20, 0.3, 0.1, 0xffc93c);
    for (const o of [-9, -3.2, 3.2, 9]) b(o, RAIL_Y + 1.5, 5, 0.14, 3, 0.14, 0x2c333a);
    b(-6, RAIL_Y + 2.45, 3.6, 5, 0.7, 0.12, 0x123b46); b(-6, RAIL_Y + 2.05, 3.6, 5, 0.1, 0.16, 0xffc93c);
    // footbridge over the lanes to a lift tower on the pavement
    b(0, RAIL_Y - 0.25, 7.8, 2.2, 0.4, 5.2, 0x8f9296); for (const o of [-1.05, 1.05]) b(o, RAIL_Y + 0.55, 7.8, 0.08, 1.1, 5.2, 0x9fd8e6);
    b(0, 7.6, 11.5, 2.0, 15.2, 2.0, 0x4c7f8e); b(0, 15.35, 11.5, 2.6, 0.3, 2.6, 0x17809a); b(0, 1.25, 11.5, 2.04, 2.3, 1.1, 0x23303a); b(0, 0.12, 11.5, 2.5, 0.24, 2.5, 0xa9a69c);
    for (const ox of [-1, 1]) for (const oz of [-1, 1]) b(ox, 7.6, 11.5 + oz, 0.2, 15.2, 0.2, 0x2c333a);
    for (let y = 3; y < 15; y += 3) b(0, y, 11.5, 2.12, 0.14, 2.12, 0x2c333a);
    // ticket kiosk
    b(6, 1.1, 12.6, 1.6, 2.2, 1.0, 0x2c333a); b(6, 2.35, 12.5, 2.2, 0.3, 1.6, 0xffc93c); b(6, 1.35, 12.08, 1.2, 0.8, 0.06, 0x9fd8e6);
  }
  // the drivers' booth at Crown Central (shift start)
  st.push(box(DEPOT.x, 1.2, DEPOT.z + 1.2, 2, 2.4, 1.2, 0x17809a), box(DEPOT.x, 2.5, DEPOT.z + 1.1, 2.4, 0.2, 1.6, 0xffc93c));
  return { track, stations: st };
}

/** piers, lift towers and kiosks are solid (the old line had no colliders: cars drove through the concrete) */
export function addColliders(world: RAPIER.World) {
  const add = (x: number, z: number, hx: number, hy: number, hz: number) => world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, hy, z));
  for (const q of piers()) add(q.x, q.z, 0.57, 5.2, 0.57);
  for (let i = 0; i < STATIONS.length; i++) {
    const a = at(i, 0, 11.5), k = at(i, 6, 12.6), f = frame(i), ew = Math.abs(f.dx) > 0.5; add(a.x, a.z, 1.05, 7.6, 1.05); add(k.x, k.z, ew ? 0.8 : 0.5, 1.1, ew ? 0.5 : 0.8);
  }
  add(DEPOT.x, DEPOT.z + 1.2, 1, 1.2, 0.6);
}
