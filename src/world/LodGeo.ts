import * as THREE from 'three';
import { mergeGeos } from './Materials';

/**
 * Low-poly stand-ins for distance LOD tiers (Materials.chunked lod): simple shapes fitted to a full mesh's bounds with
 * vertex colours baked from the nearest full-mesh vertex (so instance tints, leaf shading hooks and night darkening stay
 * identical). Results carry position / normal / color (+ uv baked the same way when the source has one).
 */

/** copy each vertex colour of `lo` from the nearest vertex of `hi` (normalised by hi's bounds) */
export function bakeColors(lo: THREE.BufferGeometry, hi: THREE.BufferGeometry): THREE.BufferGeometry {
  const hc = hi.getAttribute('color') as THREE.BufferAttribute | undefined, hu = hi.getAttribute('uv') as THREE.BufferAttribute | undefined;
  const lp = lo.getAttribute('position') as THREE.BufferAttribute, n = lp.count;
  const col = new Float32Array(n * 3).fill(1), uv = hu ? new Float32Array(n * 2) : null;
  if (hc || hu) {
    const hp = hi.getAttribute('position') as THREE.BufferAttribute;
    if (!hi.boundingBox) hi.computeBoundingBox();
    const sz = hi.boundingBox!.getSize(new THREE.Vector3()).max(new THREE.Vector3(0.01, 0.01, 0.01));
    for (let i = 0; i < n; i++) {
      const x = lp.getX(i), y = lp.getY(i), z = lp.getZ(i);
      let best = 1e18, bj = 0;
      for (let j = 0; j < hp.count; j++) {
        const dx = (hp.getX(j) - x) / sz.x, dy = (hp.getY(j) - y) / sz.y, dz = (hp.getZ(j) - z) / sz.z, d = dx * dx + dy * dy + dz * dz;
        if (d < best) { best = d; bj = j; }
      }
      if (hc) { col[i * 3] = hc.getX(bj); col[i * 3 + 1] = hc.getY(bj); col[i * 3 + 2] = hc.getZ(bj); }
      if (uv && hu) { uv[i * 2] = hu.getX(bj); uv[i * 2 + 1] = hu.getY(bj); }
    }
  }
  lo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  if (uv) lo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); // textured sources (Kenney kits): nearest texel
  return lo;
}

function boundsOf(g: THREE.BufferGeometry) {
  if (!g.boundingBox) g.computeBoundingBox();
  const b = g.boundingBox!;
  return { c: b.getCenter(new THREE.Vector3()), h: b.getSize(new THREE.Vector3()).multiplyScalar(0.5), b };
}

/** sphere (w x h segments) stretched to the source's bounding box (crowns, shrubs) */
export function blobLod(src: THREE.BufferGeometry, w: number, h: number, shrink = 0.92): THREE.BufferGeometry {
  const { c, h: hs } = boundsOf(src);
  const g = new THREE.SphereGeometry(1, w, h);
  g.scale(hs.x * shrink, hs.y * shrink, hs.z * shrink).translate(c.x, c.y, c.z);
  g.deleteAttribute('uv');
  return bakeColors(g, src);
}

/** open cone(s) [radius, y0, height] around the source's vertical axis (conifers) */
export function conesLod(src: THREE.BufferGeometry, cones: [number, number, number][], segs: number): THREE.BufferGeometry {
  const parts = cones.map(([r, y0, h]) => new THREE.ConeGeometry(r, h, segs, 1, true).translate(0, y0 + h / 2, 0));
  const g = mergeGeos(parts.map((p) => { p.deleteAttribute('uv'); return p; }), false);
  return bakeColors(g, src);
}

/** vertical open prism fitted to the source's footprint radius (trunks), from y0 to y1 */
export function prismLod(src: THREE.BufferGeometry, segs: number, r0: number, r1: number, y0: number, y1: number, caps = false): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, segs, 1, !caps).translate(0, (y0 + y1) / 2, 0);
  g.deleteAttribute('uv');
  return bakeColors(g, src);
}

/** axis-aligned box of the source's bounds (hedges, fences, far props); bottom face dropped */
export function boxLod(src: THREE.BufferGeometry): THREE.BufferGeometry {
  const { c, h } = boundsOf(src);
  const g = new THREE.BoxGeometry(h.x * 2, h.y * 2, h.z * 2).translate(c.x, c.y, c.z);
  // drop the -y face (indices 18..23 of the 36-index box: groups are +x -x +y -y +z -z)
  const idx = Array.from(g.index!.array as ArrayLike<number>);
  g.setIndex(idx.slice(0, 18).concat(idx.slice(24)));
  g.clearGroups();
  g.deleteAttribute('uv');
  return bakeColors(g, src);
}

/** merge boxes [w, h, d, x, y, z, colour] into one vertex-coloured mesh (hand-built far props) */
export function boxesLod(boxes: [number, number, number, number, number, number, number][]): THREE.BufferGeometry {
  const c = new THREE.Color();
  return mergeGeos(boxes.map(([w, h, d, x, y, z, col]) => {
    const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z);
    g.deleteAttribute('uv');
    c.setHex(col);
    const n = g.getAttribute('position').count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.Float32BufferAttribute(a, 3));
    return g;
  }), true);
}

/** triangle count of an indexed / non-indexed geometry */
export const triCount = (g: THREE.BufferGeometry) => (g.index ? g.index.count : g.getAttribute('position').count) / 3;
