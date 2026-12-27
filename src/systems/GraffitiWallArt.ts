import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';

// Paint wall dressing for GraffitiTagWars: two brick wall pieces (stone cap,
// brick courses), a flat heron picture on the first and a bird-over-roofs
// picture on the second, plus a spray-can shelf, a drip ladder and a brush tin.
// One merged vertex-coloured mesh; pictures sit at x = cx + 0.21 so the run's
// tag planes (x = cx + 0.23) paint over them.
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function box(parts: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, rz = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(g.toNonIndexed(), hex));
}
function cyl(parts: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number, seg = 8) {
  const g = new THREE.CylinderGeometry(r, r, h, seg);
  g.translate(x, y, z);
  parts.push(tint(g.toNonIndexed(), hex));
}
// Flat picture shape in (u = metres along -z from the wall centre, v = height).
function shape(parts: THREE.BufferGeometry[], pts: [number, number][], cx: number, cz: number, hex: number) {
  const s = new THREE.Shape();
  s.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
  const g = new THREE.ShapeGeometry(s);
  g.rotateY(Math.PI / 2); // face +x; local +x becomes world -z
  g.translate(cx + 0.21, 0, cz);
  parts.push(tint(g.toNonIndexed(), hex));
}

export function buildPaintWallArt(group: THREE.Group, cx: number, z1: number, z2: number) {
  const parts: THREE.BufferGeometry[] = [];
  // Brick walls: courses of 0.8 m bricks with a stone cap and a base slab.
  for (const cz of [z1, z2]) {
    for (let row = 0; row < 9; row++) {
      const off = row % 2 ? -0.4 : 0;
      for (let b = -4; b <= 4; b++) {
        box(parts, cx, 0.22 + row * 0.29, cz + off + b * 0.8, 0.35, 0.26, 0.76, (row + b) % 2 ? 0x8d4f3f : 0x7d4638);
      }
    }
    box(parts, cx, 2.72, cz, 0.5, 0.18, 6.8, 0xb8b0a0);
    box(parts, cx, 0.09, cz, 1.1, 0.18, 7.4, 0x4a4f55);
  }
  // Picture 1: heron standing in reeds (slate body, coral beak, cream belly).
  const R = 0x2e7a3a;
  shape(parts, [[-1.1, 0.5], [-0.75, 0.5], [-0.6, 1.5], [-0.9, 1.7], [-0.55, 1.7], [-0.35, 1.2], [-0.5, 0.9], [-1.1, 0.85]], cx, z1, 0x4a525c);
  shape(parts, [[-0.75, 0.55], [-0.6, 1.55], [-0.9, 1.75], [-1.05, 1.55], [-1.0, 0.9]], cx, z1, 0xefe4cc);
  shape(parts, [[-0.9, 1.75], [-0.62, 1.95], [-0.55, 1.88], [-0.8, 1.72]], cx, z1, 0x4a525c);
  shape(parts, [[-0.62, 1.95], [-0.2, 2.0], [-0.2, 1.9], [-0.62, 1.88]], cx, z1, 0xd9705a);
  shape(parts, [[-0.85, 1.9], [-0.8, 1.88], [-0.79, 1.82], [-0.84, 1.83]], cx, z1, 0x14181c);
  box(parts, cx + 0.21, 0.42, z1 - 0.7, 0.03, 0.84, 0.03, 0x3a3a3a);
  box(parts, cx + 0.21, 0.42, z1 - 0.55, 0.03, 0.84, 0.03, 0x3a3a3a);
  for (const rz of [-2.4, -1.8, -1.2, 1.4, 2.1, 2.6]) {
    shape(parts, [[rz, 0.35], [rz + 0.04, 0.35], [rz + 0.03, 1.15 + (Math.abs(rz) % 0.4)], [rz, 1.15]], cx, z1, R);
  }
  shape(parts, [[-2.6, 0.35], [2.8, 0.35], [2.8, 0.5], [-2.6, 0.5]], cx, z1, 0x6f8894);
  // Picture 2: bird in flight over the roofs.
  shape(parts, [[-1.6, 1.9], [-0.4, 1.7], [0.2, 1.85], [-0.2, 2.05], [-0.9, 2.3]], cx, z2, 0x4a525c);
  shape(parts, [[-0.4, 1.7], [0.2, 1.85], [-1.4, 1.35], [-2.2, 1.15], [-1.5, 1.55]], cx, z2, 0x3d464f);
  shape(parts, [[-0.9, 2.3], [-0.2, 2.05], [0.6, 2.25], [1.5, 2.45], [0.4, 2.0]], cx, z2, 0x4a525c);
  shape(parts, [[1.5, 2.45], [0.4, 2.0], [1.2, 1.85], [2.0, 2.25]], cx, z2, 0xd9705a);
  shape(parts, [[-2.2, 1.15], [-1.6, 0.55], [-1.2, 0.55], [-1.5, 1.15]], cx, z2, 0x3d464f);
  for (const [rz, w, h] of [[-2.4, 1.4, 0.55], [-0.9, 1.6, 0.65], [0.7, 1.4, 0.55], [2.2, 1.3, 0.5]] as const) {
    shape(parts, [[rz - w / 2, 0.35], [rz + w / 2, 0.35], [rz + w / 2, 0.35 + h], [rz, 0.35 + h + 0.25], [rz - w / 2, 0.35 + h]], cx, z2, rz < 0 ? 0x3f5a47 : 0x8d4f3f);
    shape(parts, [[rz - 0.08, 0.35 + h], [rz + 0.08, 0.35 + h], [rz + 0.08, 0.35 + h + 0.3], [rz - 0.08, 0.35 + h + 0.3]], cx, z2, 0xb8b0a0);
  }
  shape(parts, [[-3.2, 0.35], [3.2, 0.35], [3.2, 0.5], [-3.2, 0.5]], cx, z2, 0xefe4cc);
  // Wooden shelf with 14 spray cans on the first wall.
  box(parts, cx + 0.4, 1.0, z1, 0.42, 0.06, 2.6, 0x6b4a33);
  const canCols = [0xd9705a, 0x4f9a94, 0xb8924e, 0xefe4cc, 0x8d4f3f, 0x4a525c, 0xa05a7a, 0x3f5a47, 0xd9705a, 0x4f9a94, 0xb8924e, 0xefe4cc, 0x8d4f3f, 0x4a525c];
  for (let i = 0; i < 14; i++) cyl(parts, cx + 0.4, 1.11, z1 - 1.15 + i * 0.18, 0.05, 0.18, canCols[i]!);
  // Ladder leaning on the second wall, with coral drips.
  box(parts, cx + 0.42, 1.45, z2 + 2.35, 0.06, 3.0, 0.06, 0x6b4a33, 0.22);
  box(parts, cx + 0.42, 1.45, z2 + 2.65, 0.06, 3.0, 0.06, 0x6b4a33, 0.22);
  for (let i = 0; i < 4; i++) box(parts, cx + 0.4 - i * 0.11, 0.55 + i * 0.6, z2 + 2.5, 0.05, 0.05, 0.36, 0x8a6a40);
  box(parts, cx + 0.24, 2.3, z2 + 2.35, 0.04, 0.5, 0.04, 0xd9705a);
  box(parts, cx + 0.26, 1.9, z2 + 2.6, 0.04, 0.35, 0.04, 0x4f9a94);
  // Brush tin by the ladder.
  cyl(parts, cx + 0.55, 0.12, z2 + 2.2, 0.16, 0.24, 0x8a8f96, 10);
  for (let i = 0; i < 4; i++) box(parts, cx + 0.55 + (i - 1.5) * 0.05, 0.32, z2 + 2.2 + (i % 2 ? 0.05 : -0.05), 0.03, 0.22, 0.03, i % 2 ? 0xd9705a : 0x4f9a94, 0.12);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  mesh.userData.noBatch = true;
  group.add(mesh);
}
