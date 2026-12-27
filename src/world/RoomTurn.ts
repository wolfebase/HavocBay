/**
 * Turns a finished Room half round about its centre, so that a room written with a north door gets a south door.
 * Call it once, last in the constructor (after the room, its people and its signs are built):
 *   turnRoom(this.room, CX, CZ);
 * The room's code keeps its own coordinates. So compare the PLAYER in those coordinates:
 *   private at() { return turned(this.game.player.position, CX, CZ); }   // instead of this.game.player.position
 * and give map markers that are not at the centre as (2 * CX - x, 2 * CZ - z).
 */
import * as THREE from 'three';
import { INTERIORS, type Room, type Spot4 } from './Interiors';

const _p = new THREE.Vector3();
/** the point seen from the turned room; one shared vector, read it at once */
export function turned(p: { x: number; y: number; z: number }, cx: number, cz: number): THREE.Vector3 { return _p.set(2 * cx - p.x, p.y, 2 * cz - p.z); }

export function turnRoom(r: Room, cx: number, cz: number) {
  const X = 2 * cx, Z = 2 * cz, root = r.parent;
  root.rotation.y = Math.PI; root.position.set(X, 0, Z); root.updateMatrix(); root.updateMatrixWorld(true);
  for (const c of r.bodies) {
    const p = c.translation(), q = c.rotation();
    c.setTranslation({ x: X - p.x, y: p.y, z: Z - p.z });
    c.setRotation({ x: q.z, y: q.w, z: -q.x, w: -q.y }); // half turn about y, before the old rotation
  }
  for (const l of r.lamps) if (l.w > 0) { l.x = X - l.x; l.z = Z - l.z; }
  const it = INTERIORS.find((q) => q.group === r.group); if (!it) return;
  const w = it.windows; for (let i = 0; i < w.length; i += 6) { w[i] = X - w[i]; w[i + 2] = Z - w[i + 2]; w[i + 3] = -w[i + 3]; w[i + 4] = -w[i + 4]; }
  for (const d of it.doors) { d.x = X - d.x; d.z = Z - d.z; d.nx = -d.nx; d.nz = -d.nz; }
  if (it.glass) { const g = it.glass; it.glass = { ...g, x: X - g.x, z: Z - g.z, nx: -g.nx, nz: -g.nz }; }
  const c = it.clerk; it.clerk = { x: X - c.x, y: c.y, z: Z - c.z, yaw: c.yaw + Math.PI };
  for (const a of [it.spots.seats, it.spots.browse]) for (let i = 0; i < a.length; i += 4) { a[i] = X - a[i]; a[i + 2] = Z - a[i + 2]; a[i + 3] += Math.PI; }
  for (const k of Object.keys(it.spots.extra)) { const s = it.spots.extra[k]; it.spots.extra[k] = [X - s[0], s[1], Z - s[2], s[3] + Math.PI] as Spot4; }
}
