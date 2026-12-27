/**
 * Far city LOD: one merged low-detail mesh per 512 m tile (4 tiles) of all building parts (boxes / octagonal
 * towers + roof caps, averaged facade colour, procedural night windows). A tile switches to its far mesh when the
 * camera is far from it, and the detailed building/roof/sign chunks of that tile are hidden (never drawn twice).
 * 4 extra draws max, no shadows.
 */
import * as THREE from 'three';
import type { Part } from './BlockPlan';
import { hook, baseHook, mergeGeos, tint, mat4 } from './Materials';
import { gableGeo, hipGeo } from './Buildings';

const TILE = 512;
/** camera distance (m, to the tile's bounding sphere surface) beyond which the far mesh is used */
const FAR_D = 700;
/** detailed batches swapped out with their tile (VIEW_DIST-culled batches are left alone) */
const SWAP = ['buildings@', 'buildings-round@', 'roofs-gable@', 'roofs-hip@', 'neon-signs@', 'marquees@', 'billboard-faces@', 'billboard-backs@'];

/** flat roofs from above: felt, gravel, concrete */
const ROOF = [0x6d6a66, 0x82796c, 0x595b5f, 0x8f8a82];

interface Tile { far: THREE.Mesh; near: THREE.Object3D[]; s: THREE.Sphere; isFar: boolean }
const tiles: Tile[] = [];
const tileKey = (x: number, z: number) => `${Math.floor(x / TILE)},${Math.floor(z / TILE)}`;

function farMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75 });
  return hook(m, 'farcity-v2', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      {
        vec3 n = normalize(vHbN);
        float side = 1.0 - step(0.5, abs(n.y));
        float u = abs(n.x) > 0.5 ? vHbW.z : vHbW.x;
        vec2 cell = floor(vec2(u / 3.4, (vHbW.y - 1.0) / 3.3));
        float lit = step(hbH1(cell + floor(vHbW.xz / 40.0) * 7.0), 0.34);
        vec2 f = fract(vec2(u / 3.4, (vHbW.y - 1.0) / 3.3));
        float pane = step(0.2, f.x) * step(f.x, 0.8) * step(0.25, f.y) * step(f.y, 0.8);
        float aa = clamp(max(fwidth(u), fwidth(vHbW.y)) / 2.0, 0.0, 1.0);
        float w = mix(lit * pane, 0.34 * 0.33, aa) * step(3.0, vHbW.y);
        totalEmissiveRadiance += vec3(1.0, 0.78, 0.5) * w * side * 1.05 * uNight;
        // by day: dark glass; from further away than single windows can be seen, groups of them (3 x 2) stand for the pattern
        vec2 g3 = vec2(u / 10.2, (vHbW.y - 1.0) / 6.6), f3 = fract(g3);
        float grp = step(0.12, f3.x) * step(0.3, f3.y) * (0.55 + 0.45 * hbH1(floor(g3) + 3.0));
        float a3 = clamp(max(fwidth(u) / 5.1, fwidth(vHbW.y) / 3.3), 0.0, 1.0);
        float glass = side * step(3.0, vHbW.y) * mix(0.75 * pane, mix(0.62 * grp, 0.3, a3), aa);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.06, 0.08), glass);
        diffuseColor.rgb *= mix(0.82 + 0.3 * hbN2(vHbW.xz * 0.13), 1.0, side);
      }`);
  });
}

/** Build the far tiles from the plan's building parts; detailed chunks are found by name under `root`. */
export function buildFarCity(group: THREE.Group, root: THREE.Object3D, parts: Part[]) {
  const byTile = new Map<string, THREE.BufferGeometry[]>();
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  const oct = new THREE.CylinderGeometry(0.5, 0.5, 1, 8); oct.translate(0, 0.5, 0);
  const c = new THREE.Color(), gable = gableGeo(), hip = hipGeo();
  for (const p of parts) {
    const k = tileKey(p.x, p.z);
    let l = byTile.get(k); if (!l) byTile.set(k, (l = []));
    const h = p.h;
    c.setHex(p.color).multiplyScalar(0.85);
    const b = tint((p.round ? oct : box).clone(), c.getHex()), n = b.attributes.normal, col = b.attributes.color;
    c.setHex(p.roof ? p.roofColor : ROOF[Math.floor(p.seed * 7.3) % ROOF.length]).multiplyScalar(0.8);
    for (let i = 0; i < n.count; i++) if (n.getY(i) > 0.7) col.setXYZ(i, c.r, c.g, c.b);
    l.push(b.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y0, p.z), new THREE.Quaternion(), new THREE.Vector3(p.w, h, p.d))));
    if (p.roof) { // pitched roofs as on the near house (Buildings.ts): without them Palm Flats was a field of pale boxes
      const X = p.w >= p.d, ov = 0.5;
      l.push(tint((p.roof === 1 ? gable : hip).clone(), c.getHex()).applyMatrix4(mat4(p.x, p.y0 + h, p.z, X ? 0 : Math.PI / 2, (X ? p.w : p.d) + ov * 2, p.roofH, (X ? p.d : p.w) + ov * 2)));
    }
  }
  const mat = farMaterial();
  for (const [k, geos] of byTile) {
    const far = new THREE.Mesh(mergeGeos(geos, true), mat);
    far.name = `far-city@${k}`;
    far.castShadow = false; far.receiveShadow = false;
    far.visible = false;
    far.userData.landmark = true; // FrameBudgetGovernor hides far meshes on a slow PC: this IS the far version (and it showed it again on top of the near walls)
    group.add(far);
    far.geometry.computeBoundingSphere();
    tiles.push({ far, near: [], s: far.geometry.boundingSphere!.clone(), isFar: false });
  }
  const find = (k: string) => tiles.find((t) => t.far.name === `far-city@${k}`);
  root.traverse((o) => {
    const i = o.name.indexOf('@');
    if (i < 0 || !SWAP.some((p) => o.name.startsWith(p))) return;
    const [cx, cz] = o.name.slice(i + 1).split(',').map(Number);
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) return;
    const t = find(`${Math.floor(cx / 2)},${Math.floor(cz / 2)}`); // 256 m chunk -> 512 m tile
    if (t) t.near.push(o);
  });
}

/** Per frame (no allocations): swap tiles between detailed and far representation. */
export function updateFarCity(cam: THREE.Vector3) {
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const far = cam.distanceTo(t.s.center) - t.s.radius > (t.isFar ? FAR_D - 40 : FAR_D);
    if (t.far.visible !== far) t.far.visible = far; // nobody else decides this
    if (far === t.isFar) continue;
    t.isFar = far;
    for (let j = 0; j < t.near.length; j++) t.near[j].visible = !far;
  }
}
