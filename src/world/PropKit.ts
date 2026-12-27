import * as THREE from 'three';
import { Assets } from '../render/Assets';
import { chunked, mergeGeos, tint, xf, CHUNK, type Chunked, type Shadow, type Lod } from './Materials';
import { boxLod, boxesLod, prismLod } from './LodGeo';

/**
 * An instanced prop type. Matrices are in metres (T*R, plus optional per-instance scale).
 * Shows `fallback` geometry immediately; if `url` is given the Kenney GLB is merged into one geometry,
 * scaled by `scale` and swapped in when loaded (never throws on a missing asset).
 */
export class PropBatch {
  mats: THREE.Matrix4[] = [];
  cols: THREE.Color[] = [];
  /** Spatially chunked meshes (see locate()). */
  chunks: Chunked | null = null;
  /** distance LOD (Materials.chunked): explicit tiers, or lodBoxAt = switch distance to a bounds box of the loaded GLB */
  lod?: Lod; lodBoxAt = 0; cell = CHUNK; off = 0;
  constructor(public type: string, public fallback: THREE.BufferGeometry | null, public material: THREE.Material,
    public url?: string, public scale = 1, public shadow: Shadow = 'none') {}

  add(m: THREE.Matrix4, c?: THREE.Color): number { this.mats.push(m); if (c) this.cols.push(c); return this.mats.length - 1; }

  /** Mesh + local instance index for global instance i (as stored in city.props[].index). */
  locate(i: number): { mesh: THREE.InstancedMesh; index: number } | null {
    if (!this.chunks || i < 0 || i >= this.chunks.where.length) return null;
    return { mesh: this.chunks.meshes[this.chunks.where[i]], index: this.chunks.local[i] };
  }

  build(group: THREE.Group) {
    if (!this.mats.length) return;
    const geo = this.fallback ?? new THREE.BoxGeometry(0.001, 0.001, 0.001);
    const lod = this.lod ?? (this.lodBoxAt > 0 ? { at: [this.lodBoxAt], tiers: [{ geo: new THREE.BoxGeometry(0.001, 0.001, 0.001), shadow: 'none' as Shadow }] } : undefined);
    this.chunks = chunked('prop:' + this.type, geo, this.material, this.mats, this.cols.length === this.mats.length ? this.cols : undefined, this.shadow, this.cell, lod, this.off);
    if (!this.fallback) this.chunks.group.visible = false;
    group.add(this.chunks.group);
    if (this.url) {
      loadMerged(this.url, this.scale).then((r) => {
        if (!r || !this.chunks) return;
        for (const m of this.chunks.meshes) { m.geometry = r.geo; m.material = r.mat; m.computeBoundingSphere(); }
        if (this.lodBoxAt > 0 && this.chunks.lods.length) {
          const far = boxLod(r.geo);
          for (const m of this.chunks.lods) { m.geometry = far; m.material = r.mat; } // bounding spheres are shared (updated in place)
        }
        this.chunks.group.visible = true;
      }).catch(() => { /* keep fallback */ });
    }
  }
}

const kitMats = new Map<string, THREE.Material>();

/** Load a GLB, bake node transforms and merge all meshes into one geometry (first material wins - Kenney kits share a colormap). */
export async function loadMerged(url: string, scale: number): Promise<{ geo: THREE.BufferGeometry; mat: THREE.Material } | null> {
  try {
    const gltf = await Assets.load(url);
    gltf.scene.updateMatrixWorld(true);
    const geos: THREE.BufferGeometry[] = [];
    let mat: THREE.Material | null = null;
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const g = (m.geometry as THREE.BufferGeometry).clone();
      g.applyMatrix4(m.matrixWorld);
      geos.push(g);
      if (!mat) mat = Array.isArray(m.material) ? m.material[0] : m.material;
    });
    if (!geos.length || !mat) return null;
    const geo = mergeGeos(geos);
    geo.scale(scale, scale, scale);
    geo.computeBoundingSphere();
    const kit = url.split('/').slice(0, -1).join('/');
    let shared = kitMats.get(kit);
    if (!shared) {
      const src = mat as THREE.MeshStandardMaterial;
      shared = new THREE.MeshStandardMaterial({ map: src.map ?? null, color: src.color ?? new THREE.Color(1, 1, 1), roughness: 0.7, metalness: 0.05, side: THREE.FrontSide });
      kitMats.set(kit, shared);
    }
    return { geo, mat: shared };
  } catch {
    return null;
  }
}

// ---------------- procedural street furniture (vertex-coloured, metres, origin at ground) ----------------
const B = (w: number, h: number, d: number, x: number, y: number, z: number, c: number, yaw = 0) => tint(xf(new THREE.BoxGeometry(w, h, d), x, y, z, yaw), c);
const C = (r0: number, r1: number, h: number, x: number, y: number, z: number, c: number, seg = 10) => tint(xf(new THREE.CylinderGeometry(r0, r1, h, seg), x, y, z), c);

export const furniture = {
  /** 1.425 m of picket fence along x, near white: the instance colour paints it (white, cedar, weathered). far = one thin board */
  picket(far = false): THREE.BufferGeometry {
    const W = 1.425, n = 9, paint = 0xf4f1ea, rail = 0xdcd8ce;
    if (far) return mergeGeos([B(W, 0.9, 0.03, 0, 0.5, 0, 0xc9c5ba)], true);
    const parts = [B(W, 0.07, 0.035, 0, 0.3, 0.03, rail), B(W, 0.07, 0.035, 0, 0.76, 0.03, rail), B(0.1, 1.08, 0.1, -W / 2, 0.54, 0.05, paint), B(0.14, 0.04, 0.14, -W / 2, 1.1, 0.05, paint)];
    const s = new THREE.Shape(); s.moveTo(-0.045, 0.06); s.lineTo(0.045, 0.06); s.lineTo(0.045, 0.92); s.lineTo(0, 1); s.lineTo(-0.045, 0.92); s.closePath();
    for (let i = 0; i < n; i++) parts.push(tint(xf(new THREE.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: false }), (i + 0.5) * W / n - W / 2, 0, -0.012), paint));
    return mergeGeos(parts, true);
  },
  bench(): THREE.BufferGeometry {
    const wood = 0x8a5a34, iron = 0x26282a, parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) parts.push(B(1.8, 0.05, 0.12, 0, 0.45, -0.18 + i * 0.15, wood));
    for (let i = 0; i < 2; i++) parts.push(tint(xf(new THREE.BoxGeometry(1.8, 0.11, 0.04), 0, 0.68 + i * 0.16, 0.2, 0, 1, 1, 1, -0.2), wood));
    for (const x of [-0.75, 0.75]) { parts.push(B(0.06, 0.45, 0.5, x, 0.22, 0, iron)); parts.push(B(0.06, 0.45, 0.05, x, 0.68, 0.22, iron)); }
    return mergeGeos(parts, true);
  },
  bin(): THREE.BufferGeometry {
    return mergeGeos([C(0.3, 0.27, 0.9, 0, 0.45, 0, 0x2f4a36), C(0.33, 0.33, 0.06, 0, 0.92, 0, 0x1e2420), C(0.31, 0.31, 0.04, 0, 0.6, 0, 0x9aa0a0)], true);
  },
  hydrant(): THREE.BufferGeometry {
    return mergeGeos([C(0.16, 0.18, 0.6, 0, 0.3, 0, 0xc0281c), C(0.2, 0.2, 0.06, 0, 0.62, 0, 0xc0281c), tint(xf(new THREE.SphereGeometry(0.15, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), 0, 0.64, 0), 0xd8b020),
      tint(xf(new THREE.CylinderGeometry(0.06, 0.06, 0.46, 8), 0, 0.42, 0, 0, 1, 1, 1, 0, Math.PI / 2), 0xd8b020), C(0.22, 0.22, 0.05, 0, 0.025, 0, 0x8a2018)], true);
  },
  newsbox(): THREE.BufferGeometry {
    return mergeGeos([B(0.5, 0.75, 0.45, 0, 0.62, 0, 0xffffff), B(0.4, 0.3, 0.02, 0, 0.78, -0.235, 0x222830), B(0.06, 0.25, 0.06, -0.18, 0.12, 0, 0x333333), B(0.06, 0.25, 0.06, 0.18, 0.12, 0, 0x333333)], true);
  },
  bollard(): THREE.BufferGeometry {
    return mergeGeos([C(0.11, 0.12, 0.95, 0, 0.475, 0, 0x2a2c2e, 8), C(0.115, 0.115, 0.08, 0, 0.82, 0, 0xd0d0c0, 8), tint(xf(new THREE.SphereGeometry(0.11, 8, 4, 0, Math.PI * 2, 0, Math.PI / 2), 0, 0.95, 0), 0x2a2c2e)], true);
  },
  meter(): THREE.BufferGeometry {
    return mergeGeos([C(0.04, 0.04, 1.2, 0, 0.6, 0, 0x3a3d40, 6), B(0.2, 0.32, 0.14, 0, 1.32, 0, 0x5a6066), B(0.14, 0.1, 0.02, 0, 1.38, -0.075, 0x9ab0b8)], true);
  },
  busStop(): THREE.BufferGeometry {
    const frame = 0x3a4048, p: THREE.BufferGeometry[] = [];
    p.push(B(4.2, 0.12, 1.7, 0, 2.6, 0, frame));
    for (const x of [-2.0, 2.0]) for (const z of [-0.75, 0.75]) p.push(B(0.08, 2.6, 0.08, x, 1.3, z, frame));
    for (const y of [0.4, 2.4]) { p.push(B(4.0, 0.04, 0.06, 0, y, 0.78, frame)); p.push(B(0.06, 0.04, 1.4, -2.0, y, 0, frame)); }
    p.push(B(2.4, 0.06, 0.4, 0.4, 0.48, 0.5, 0x8a8f94));
    p.push(B(0.06, 0.44, 0.3, -0.7, 0.24, 0.5, frame), B(0.06, 0.44, 0.3, 1.5, 0.24, 0.5, frame));
    p.push(B(0.25, 0.9, 0.08, 1.9, 3.3, 0, 0x1a5a9a)); p.push(B(0.06, 0.8, 0.06, 1.9, 2.95, 0, frame));
    return mergeGeos(p, true);
  },
  busGlass(): THREE.BufferGeometry {
    return mergeGeos([xf(new THREE.BoxGeometry(4.0, 2.0, 0.04), 0, 1.4, 0.78), xf(new THREE.BoxGeometry(0.04, 2.0, 1.4), -2.0, 1.4, 0)]);
  },
  /** Emissive ad panel of the bus shelter (separate mesh so it can glow). */
  adPanel(): THREE.BufferGeometry {
    return xf(new THREE.BoxGeometry(0.06, 1.7, 1.2), 2.04, 1.35, 0);
  },
  treeGrate(): THREE.BufferGeometry {
    return mergeGeos([B(1.4, 0.04, 1.4, 0, 0.2, 0, 0x2a2a28), B(1.0, 0.045, 1.0, 0, 0.205, 0, 0x3d3020)], true);
  },
  /** Galvanised street light: slim tapered pole, small base flange, curved arm to -Z, head at (0, 8.2, -2.4). */
  lampPost(): THREE.BufferGeometry {
    const c = 0x8c9196, d = 0x5c6166, p: THREE.BufferGeometry[] = [];
    p.push(C(0.16, 0.18, 0.35, 0, 0.175, 0, d, 6), C(0.075, 0.11, 7.05, 0, 3.7, 0, c, 6));
    // curved arm: short segments on a quarter arc rising then running out to -Z
    const segs = 3, rad = 1.0;
    for (let i = 0; i < segs; i++) {
      const a0 = (i / segs) * Math.PI / 2, a1 = ((i + 1) / segs) * Math.PI / 2;
      const y0 = 7.2 + Math.sin(a0) * rad, z0 = -(1 - Math.cos(a0)) * rad, y1 = 7.2 + Math.sin(a1) * rad, z1 = -(1 - Math.cos(a1)) * rad;
      const len = Math.hypot(y1 - y0, z1 - z0);
      p.push(tint(xf(new THREE.CylinderGeometry(0.05, 0.05, len + 0.04, 4, 1, true), 0, (y0 + y1) / 2, (z0 + z1) / 2, 0, 1, 1, 1, Math.atan2(z1 - z0, y1 - y0)), c));
    }
    p.push(tint(xf(new THREE.CylinderGeometry(0.045, 0.045, 1.5, 4, 1, true), 0, 8.2, -1.75, 0, 1, 1, 1, Math.PI / 2), c));
    p.push(B(0.36, 0.12, 0.95, 0, 8.16, -2.4, d), B(0.3, 0.04, 0.85, 0, 8.08, -2.4, 0x2a2c2e));
    return mergeGeos(p, true);
  },
  /** Variant: straight square-section pole with a flat shoebox head on a horizontal arm (same head position). */
  lampPostSq(): THREE.BufferGeometry {
    const c = 0x3c4044, d = 0x2a2d30;
    return mergeGeos([B(0.3, 0.3, 0.3, 0, 0.15, 0, d), B(0.13, 8.2, 0.13, 0, 4.2, 0, c), B(0.08, 0.08, 2.4, 0, 8.22, -1.2, c), B(0.4, 0.16, 1.05, 0, 8.16, -2.4, d)], true);
  },
  /** Mast-arm traffic signal serving traffic moving +Z: pole at origin, arm along +X, heads face -Z. */
  signalPole(): THREE.BufferGeometry {
    const pole = 0x3a3f44, head = 0x1d2024, p: THREE.BufferGeometry[] = [];
    p.push(C(0.12, 0.16, 6.4, 0, 3.2, 0, pole, 6));
    p.push(tint(xf(new THREE.CylinderGeometry(0.07, 0.09, 9.2, 5, 1, true), 4.6, 6.2, 0, 0, 1, 1, 1, 0, Math.PI / 2), pole));
    for (const hx of SIGNAL_HEADS) { p.push(B(0.42, 1.3, 0.32, hx, 5.05, 0, head)); p.push(B(0.05, 0.5, 0.05, hx, 5.95, 0, pole)); p.push(B(0.6, 1.5, 0.04, hx, 5.05, 0.17, 0x111214)); }
    p.push(B(0.36, 1.1, 0.3, 0.35, 3.0, -0.05, head));
    p.push(B(0.1, 0.6, 1.0, 2.0, 5.6, 0.0, 0x2a6a3a)); // street name blade
    p.push(B(0.5, 0.85, 0.3, 0, 1.55, 0.3, 0x6a7076), B(0.1, 0.1, 0.12, 0, 1.0, 0.18, pole)); // pole-mounted controller cabinet + bracket
    p.push(B(0.14, 0.2, 0.08, -0.17, 1.1, 0, 0xd8c020)); // ped push button
    // lens discs (facing -Z) merged in: vertex attribute aLens = lens colour (0 red, 1 amber, 2 green), -1 = housing
    const body = mergeGeos(p, true), lenses: THREE.BufferGeometry[] = [], lc: number[] = [];
    const lens = (x: number, y: number, z: number, s: number, c: number) => { const g = new THREE.CircleGeometry(0.13 * s, 8).rotateY(Math.PI).translate(x, y, z); lenses.push(g); lc.push(c); };
    for (const hx of SIGNAL_HEADS) for (let c = 0; c < 3; c++) lens(hx, 5.45 - c * 0.4, -0.17, 1, c);
    for (let c = 0; c < 3; c++) lens(0.35, 3.33 - c * 0.33, -0.21, 0.8, c);
    const lg = mergeGeos(lenses.map((g) => tint(g, 0x0a0a0a)), true);
    const out = mergeGeos([body, lg], true), nb = body.getAttribute('position').count, per = lg.getAttribute('position').count / lc.length;
    const al = new Float32Array(out.getAttribute('position').count).fill(-1);
    for (let i = 0; i < lc.length; i++) al.fill(lc[i], nb + i * per, nb + (i + 1) * per);
    out.setAttribute('aLens', new THREE.BufferAttribute(al, 1));
    return out;
  },
};
/** Far-tier curved lamp post (~30 tris vs ~110): pole, straight arm, head. */
export function lampFar(): THREE.BufferGeometry {
  const c = 0x8c9196, d = 0x5c6166;
  return boxesLod([[0.17, 8.2, 0.17, 0, 4.1, 0, c], [0.09, 0.09, 2.2, 0, 8.2, -1.1, c], [0.36, 0.14, 0.95, 0, 8.14, -2.4, d]]);
}
/** Far tier for small round street props: capped 6-sided prism with the source's colours. */
export const roundFar = (src: THREE.BufferGeometry, r0: number, r1: number, h: number) => prismLod(src, 6, r0, r1, 0, h, true);
/** Far-tier signal pole (~60 tris vs ~240): pole, arm, two head boxes, the six hanging lenses (aLens kept so the far
 *  lights still cycle and glow at night). */
export function signalFar(): THREE.BufferGeometry {
  const pole = 0x3a3f44, head = 0x1d2024;
  const body = mergeGeos([B(0.26, 6.4, 0.26, 0, 3.2, 0, pole), B(9.2, 0.14, 0.14, 4.6, 6.2, 0, pole), ...SIGNAL_HEADS.map((hx) => B(0.5, 1.4, 0.34, hx, 5.05, 0, head))], true);
  const lenses: THREE.BufferGeometry[] = [], lc: number[] = [];
  for (const hx of SIGNAL_HEADS) for (let c = 0; c < 3; c++) { lenses.push(tint(new THREE.PlaneGeometry(0.26, 0.26).rotateY(Math.PI).translate(hx, 5.45 - c * 0.4, -0.18), 0x0a0a0a)); lc.push(c); }
  const lg = mergeGeos(lenses, true), out = mergeGeos([body, lg], true), nb = body.getAttribute('position').count, per = lg.getAttribute('position').count / lc.length;
  const al = new Float32Array(out.getAttribute('position').count).fill(-1);
  for (let i = 0; i < lc.length; i++) al.fill(lc[i], nb + i * per, nb + (i + 1) * per);
  out.setAttribute('aLens', new THREE.BufferAttribute(al, 1));
  return out;
}
/** Arm offsets of the hanging signal heads (over the 6.4 m and 2.2 m lanes when the pole is 10.8 m from the road centre). */
export const SIGNAL_HEADS = [4.4, 8.6];
