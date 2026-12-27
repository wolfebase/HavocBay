import { EXTENT, HIGHWAY_Z, PITCH, ROAD } from '../world/Layout';

/**
 * Steering a car with a thumb (TouchControls): stick -> steering input -1..1. A controller's stick takes the same way; the keyboard never comes through here.
 *  - soft centre: small moves steer gently, more so at speed. The limit by speed itself is in DriveFeel.steerFor.
 *  - straights: with the thumb near the middle on a city street or the highway, the car lines up with the road and stays off the kerb.
 *    It fades as soon as you steer, and does nothing while you cross a road or turn. Off: ?linehelp=0
 * Checked with a sloppy thumb in node: node tools/drive-bench/run.mjs thumb
 */
export const LINE_HELP = (() => { try { return new URLSearchParams(location.search).get('linehelp') !== '0'; } catch { return true; } })();
/** how firmly it helps (bench: thumb) */
export const HELP = { turn: 2.6, edge: 0.07, max: 0.35, fade: 0.45, inner: 4, damp: 0.4, soft: 0.55 };
const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

export function stickCurve(ax: number, dead: number, speed: number): number {
  const a = clamp((Math.abs(ax) - dead) / (0.92 - dead), 0, 1);
  return Math.sign(ax) * Math.pow(a, 1.35 + HELP.soft * clamp((speed - 10) / 30, 0, 1));
}

/** the whole way from a stick (thumb or controller) to the steering of this car */
export function stickWheel(v: any, ax: number, dead: number): number {
  if (!v?.body) return 0;
  const p = v.position, l = v.body.linvel(), s = stickCurve(ax, dead, Math.hypot(l.x, l.z));
  return clamp(s + (LINE_HELP && v.feel && v.speed > 0 ? lineHelp(p.x, p.z, l.x, l.z, s, v.feel.turnRate) : 0), -1, 1);
}

/** Steering to add (+ = right) for a car at x,z travelling with vx,vz while the thumb asks for `steer`; `turning` = its turn rate (rad/s, + = left), which calms the swing of a late thumb. */
export function lineHelp(x: number, z: number, vx: number, vz: number, steer: number, turning = 0): number {
  const sp = Math.hypot(vx, vz);
  if (sp < 8) return 0;
  const w = clamp(1 - Math.abs(steer) / HELP.fade, 0, 1) * clamp((sp - 8) / 8, 0, 1);
  if (w <= 0) return 0;
  const alongX = Math.abs(vx) > Math.abs(vz), dir = Math.sign(alongX ? vx : vz);
  const err = Math.atan2(alongX ? vz : vx, Math.abs(alongX ? vx : vz)); // heading off the road line, + = towards +z / +x
  if (Math.abs(err) > 0.3) return 0; // on its way somewhere else
  const along = alongX ? x : z, across = alongX ? z : x;
  let lat: number;
  if (alongX && Math.abs(z - HIGHWAY_Z) < ROAD / 2) lat = z - HIGHWAY_Z;
  else if (Math.abs(along) < EXTENT && Math.abs(across) < EXTENT + ROAD / 2) lat = across - Math.round(across / PITCH) * PITCH;
  else return 0;
  if (Math.abs(lat) > ROAD / 2) return 0; // not on a road
  const edge = Math.max(0, Math.abs(lat) - HELP.inner) * Math.sign(lat); // free choice of lane, only the kerb pushes back
  const turn = -err * HELP.turn - clamp(edge * HELP.edge, -0.2, 0.2); // wanted turn towards +axis
  // travelling along +z, +x is the car's left; along +x, +z is its right
  const right = alongX ? dir : -dir;
  return clamp(turning * HELP.damp, -0.3, 0.3) * w + clamp(turn * right, -HELP.max, HELP.max) * w * (1 - Math.abs(err) / 0.3 * 0.5);
}
