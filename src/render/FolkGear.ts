import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from './Mats';

/**
 * FolkGear - what PeopleKit's people ride, wear on their feet or play, made to fit the poses of PeoplePoses.ts. One InstancedMesh each:
 *   const bikes = gear(bikeGeometry(), 12, this.group); each frame: place(bikes, i, matrix); hide them while `folk.ready` is false.
 * White parts take the instance colour. Origins: skateboard, bicycle = the ground below; inline skate = the sole (crowd.hand part 1, 2);
 * oar = the fist, blade along z; trumpet = the mouth, bell along z; drum = its middle.
 */
function part(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const f = g.index ? g.toNonIndexed() : g; f.deleteAttribute('uv'); f.rotateX(rx); f.rotateY(ry); f.rotateZ(rz); f.translate(x, y, z);
  const c = new THREE.Color(hex), n = f.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) c.toArray(a, i * 3);
  f.setAttribute('color', new THREE.BufferAttribute(a, 3)); return f;
}
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d), tube = (r: number, l: number, n = 7, r2 = r) => new THREE.CylinderGeometry(r, r2, l, n);
/** a tube from a to b */
function rod(r: number, a: number[], b: number[], hex: number): THREE.BufferGeometry {
  const A = new THREE.Vector3().fromArray(a), d = new THREE.Vector3().fromArray(b).sub(A), g = tube(r, d.length(), 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize())); A.addScaledVector(d, 0.5); return part(g, hex, A.x, A.y, A.z);
}
const done = (p: THREE.BufferGeometry[]) => mergeGeometries(p, false)!;

export const BOARD_TOP = 0.115;
export function boardGeometry(): THREE.BufferGeometry {
  const p = [part(box(0.21, 0.018, 0.6), 0xffffff, 0, 0.106, 0), part(box(0.2, 0.004, 0.6), 0x222226, 0, 0.116, 0)];
  for (const s of [-1, 1]) {
    p.push(part(box(0.2, 0.018, 0.16), 0xffffff, 0, 0.127, s * 0.37, -s * 0.28), part(box(0.05, 0.04, 0.07), 0x9aa0a8, 0, 0.075, s * 0.24), part(tube(0.012, 0.2), 0x9aa0a8, 0, 0.05, s * 0.24, 0, 0, Math.PI / 2));
    for (const x of [-0.09, 0.09]) p.push(part(tube(0.032, 0.035, 10), 0xf0e4c0, x, 0.032, s * 0.24, 0, 0, Math.PI / 2));
  }
  return done(p);
}
export function bladeGeometry(): THREE.BufferGeometry {
  const p = [part(box(0.115, 0.1, 0.29), 0xffffff, 0, 0.045, 0.06), part(box(0.105, 0.13, 0.13), 0xffffff, 0, 0.15, -0.005), part(box(0.11, 0.03, 0.14), 0x22252c, 0, 0.17, -0.005), part(box(0.035, 0.045, 0.29), 0xb8bec8, 0, -0.025, 0.06)];
  for (let i = 0; i < 4; i++) p.push(part(tube(0.036, 0.024, 10), 0x1a1a1e, 0, -0.058, -0.055 + i * 0.077, 0, 0, Math.PI / 2));
  return done(p);
}
export function bikeGeometry(frame = 0xffffff): THREE.BufferGeometry {
  const R = 0.34, D = 0x1b1d22, S = 0xb8bec8, bb = [0, 0.29, 0.02], seat = [0, 0.86, -0.2], head = [0, 0.84, 0.36], fork = [0, R, 0.56], p: THREE.BufferGeometry[] = [];
  for (const z of [-0.42, 0.56]) {
    p.push(part(new THREE.TorusGeometry(R - 0.018, 0.018, 6, 22), D, 0, R, z, 0, Math.PI / 2), part(tube(0.03, 0.09), S, 0, R, z, 0, 0, Math.PI / 2));
    for (let i = 0; i < 4; i++) p.push(part(tube(0.004, R * 1.92, 3), S, 0, R, z, i * Math.PI / 4));
  }
  p.push(rod(0.02, bb, seat, frame), rod(0.022, bb, head, frame), rod(0.018, [0, 0.82, -0.185], head, frame), rod(0.017, head, fork, frame));
  for (const x of [-0.045, 0.045]) p.push(rod(0.009, [x, R, -0.42], [x * 0.6, 0.29, 0], frame), rod(0.009, [x, R, -0.42], [0, 0.78, -0.17], frame));
  p.push(part(box(0.14, 0.05, 0.25), D, 0, 0.9, -0.2), rod(0.016, head, [0, 0.96, 0.4], S), rod(0.014, [-0.23, 0.97, 0.4], [0.23, 0.97, 0.4], S), part(tube(0.09, 0.012, 14), S, 0.05, 0.29, 0.02, 0, 0, Math.PI / 2));
  for (const x of [-0.21, 0.21]) p.push(rod(0.017, [x, 0.97, 0.4], [x, 0.965, 0.5], D));
  return done(p);
}
/** the turning part of a bicycle: cranks and pedals, turned round x at (0, 0.29, 0.02); beat 0 = left pedal on top */
export const CRANK = new THREE.Vector3(0, 0.29, 0.02);
export function crankGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = []; for (const s of [1, -1]) p.push(part(box(0.02, 0.17, 0.03), 0x9aa0a8, s * 0.075, s * 0.083, 0), part(box(0.09, 0.022, 0.09), 0x1b1d22, s * 0.125, s * 0.165, 0)); return done(p);
}
/** how much of the oar is between the fist and the rowlock (m) */
export function oarGeometry(): THREE.BufferGeometry {
  return done([part(tube(0.02, 2.4), 0xe8e2d0, 0, 0, 1.12, Math.PI / 2), part(tube(0.026, 0.2), 0x1b1d22, 0, 0, 0.02, Math.PI / 2), part(box(0.025, 0.19, 0.46), 0xffffff, 0, -0.02, 2.48)]);
}
export function trumpetGeometry(): THREE.BufferGeometry {
  const G = 0xe0b040, p = [part(tube(0.011, 0.44), G, 0, 0, 0.22, Math.PI / 2), part(tube(0.066, 0.13, 14, 0.014), G, 0, 0, 0.485, Math.PI / 2), part(tube(0.015, 0.02), G, 0, 0, 0.005, Math.PI / 2)];
  p.push(part(tube(0.01, 0.24), G, 0, -0.075, 0.23, Math.PI / 2)); for (const z of [0.11, 0.35]) p.push(part(tube(0.01, 0.075), G, 0, -0.037, z));
  for (const z of [0.18, 0.215, 0.25]) p.push(part(tube(0.013, 0.12), 0xf0d890, 0, -0.03, z)); return done(p);
}
export function drumGeometry(): THREE.BufferGeometry {
  const p = [part(tube(0.19, 0.24, 18), 0xffffff, 0, 0, 0), part(tube(0.185, 0.25, 18), 0xf4f0e6, 0, 0, 0)];
  for (const y of [-0.115, 0.115]) p.push(part(new THREE.TorusGeometry(0.193, 0.012, 5, 20), 0xd8b13a, 0, y, 0, Math.PI / 2)); return done(p);
}
/** act 'pistol': origin in the fists, barrel along z */
export function pistolGeometry(): THREE.BufferGeometry {
  return done([part(box(0.028, 0.034, 0.19), 0x2a2d33, 0, 0.05, 0.06), part(box(0.024, 0.02, 0.15), 0x3c4048, 0, 0.025, 0.05), part(box(0.027, 0.11, 0.045), 0x1b1d22, 0, -0.02, -0.01, 0.2), part(box(0.006, 0.008, 0.012), 0xf0f0f0, 0, 0.071, 0.145), part(box(0.01, 0.006, 0.05), 0x2a2d33, 0, 0.002, 0.045)]);
}

/** dog collar in the dog's own space (AnimalKit 'dog', scale 1): round the neck, with its ring on top at COLLAR */
export const COLLAR = new THREE.Vector3(0, 0.585, 0.315);
export function collarGeometry(): THREE.BufferGeometry {
  return done([part(new THREE.TorusGeometry(0.098, 0.014, 6, 18), 0xffffff, 0, 0.52, 0.355, -0.75), part(new THREE.TorusGeometry(0.016, 0.004, 4, 10), 0xd8b13a, COLLAR.x, COLLAR.y + 0.012, COLLAR.z)]);
}
/** one metre of leash along +z: scale z to the length */
export function leashGeometry(): THREE.BufferGeometry { return done([part(tube(0.008, 1), 0xffffff, 0, 0, 0.5, Math.PI / 2)]); }

/** n pieces in one draw, invisible until you say otherwise; col = colours of the white parts */
export function gear(g: THREE.BufferGeometry, n: number, parent: THREE.Object3D, name: string, col?: (i: number) => THREE.ColorRepresentation): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(g, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.15 }), n), c = new THREE.Color();
  m.name = name; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.frustumCulled = false; m.visible = false; m.castShadow = true;
  for (let i = 0; i < n; i++) { m.setMatrixAt(i, NOWHERE); if (col) m.setColorAt(i, c.set(col(i))); }
  parent.add(m); return m;
}
/** matrix for a piece that is not drawn */
export const NOWHERE = new THREE.Matrix4().makeScale(0, 0, 0);
