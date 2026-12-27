import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';

const ABOVE = 0.04;
/** turns a PlaneGeometry(long, wide) flat, its long side along the car (forward = +Z) */
const FLAT = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.PI / 2));
const _up = new THREE.Vector3();

/**
 * Lays a sheet of light (underglow) 4 cm above the road under a car. `v.position` is the MIDDLE of the car: a sheet placed there cuts through the body like mist.
 * It leans with the car, so on a slope it stays under the floor. `mesh` = PlaneGeometry(length, width); its own rotation is overwritten.
 * `side` = metres to the side of the car's middle line.
 */
export function layUnderCar(mesh: THREE.Object3D, v: Vehicle, side = 0) {
  mesh.quaternion.copy(v.quaternion);
  mesh.position.copy(v.position).add(_up.set(side, ABOVE - v.spec.fit.rideH, 0).applyQuaternion(mesh.quaternion));
  mesh.quaternion.multiply(FLAT);
}

/** Four shops can light a car. Only the light that was fitted last shows; the order of the fittings is kept over a reload. */
export type GlowShop = 'modshop' | 'tuner' | 'lab' | 'strips';
const KEY = 'havocbay-underglow-newest';
let fitted: Record<string, number> | null = null;
/** the lab's colour goes with the player to every car, the others belong to one kind of car */
const slot = (by: GlowShop, kind: string) => by === 'lab' ? by : by + '|' + kind;
function order(): Record<string, number> {
  if (fitted) return fitted;
  try { fitted = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {}; } catch { fitted = {}; }
  return fitted!;
}
/** call when the player has just bought a light */
export function glowFitted(v: Vehicle, by: GlowShop) {
  const o = order(); let n = 0; for (const k in o) if (o[k] > n) n = o[k];
  o[slot(by, v.kind)] = n + 1;
  try { localStorage.setItem(KEY, JSON.stringify(o)); } catch { /* private mode: until the reload */ }
}
const claims = new WeakMap<Vehicle, { by: GlowShop; seen: number }>();
/** ask every frame before showing a light: false = a newer one is on this car. A shop that no longer asks (streamed out, taken off) frees the car after 0.3 s. */
export function glowShows(v: Vehicle, by: GlowShop): boolean {
  const c = claims.get(v), now = performance.now();
  if (!c) { claims.set(v, { by, seen: now }); return true; }
  if (c.by !== by && now - c.seen < 300) { const o = order(); if ((o[slot(by, v.kind)] ?? 0) <= (o[slot(c.by, v.kind)] ?? 0)) return false; }
  c.by = by; c.seen = now; return true;
}
