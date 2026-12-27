import * as THREE from 'three';

/**
 * Mats - shared material registry. ONE material object per look, shared by every feature.
 *
 * USAGE (copy this):
 *
 *   import { mats } from '../render/Mats';
 *
 *   const wall  = mats.std({ color: 0x8a8f96, roughness: 0.8 });               // lit, plain colour
 *   const metal = mats.std({ color: 0x3a3d42, roughness: 0.4, metalness: 0.8 });
 *   const glow  = mats.basic({ color: 0xffd23e });                             // unlit, ignores lights
 *   const neon  = mats.std({ color: 0x111111, emissive: 0xff2266, emissiveIntensity: 1.5 });
 *   const glass = mats.std({ color: 0x6aa0c8, roughness: 0.1, transparent: true, opacity: 0.45 });
 *   const bark  = mats.look('wood');                                           // named common looks, see LOOKS
 *   mesh = new THREE.Mesh(geo, wall);
 *
 *   // ANIMATED material (you change colour / opacity / emissive at runtime): take your own copy
 *   const sign = mats.unique({ color: 0x000000, emissive: 0xff0000 }); // a NEW material, yours to change
 *
 * RULES
 *  - A material from std / basic / lambert / look is SHARED. Never change it after you get it (no .color.set,
 *    .opacity =, .emissiveIntensity =, .visible =, .map =, .needsUpdate). Mats checks every few seconds and reports
 *    "[Mats] shared material changed" in game.errors when one was changed.
 *  - Need to change it? Use mats.unique(...) (std params) or mats.uniqueBasic(...) for that one material.
 *  - dispose() on a shared material does nothing (safe to leave old dispose code in place).
 *
 * WHY: three.js pays per material on every frame (uniform uploads on each material switch) and every distinct
 * material set-up can mean another shader program. ~5,600 materials in the scene had only ~1,760 different looks.
 * Values are snapped (roughness / metalness / opacity / emissiveIntensity to 0.05 steps) so near-identical looks share.
 */

export interface StdParams {
  color?: THREE.ColorRepresentation;
  roughness?: number;
  metalness?: number;
  emissive?: THREE.ColorRepresentation;
  emissiveIntensity?: number;
  map?: THREE.Texture | null;
  normalMap?: THREE.Texture | null;
  transparent?: boolean;
  opacity?: number;
  side?: THREE.Side;
  vertexColors?: boolean;
  flatShading?: boolean;
  depthWrite?: boolean;
  fog?: boolean;
  toneMapped?: boolean;
}

export interface BasicParams {
  color?: THREE.ColorRepresentation;
  map?: THREE.Texture | null;
  transparent?: boolean;
  opacity?: number;
  side?: THREE.Side;
  vertexColors?: boolean;
  depthWrite?: boolean;
  blending?: THREE.Blending;
  fog?: boolean;
  toneMapped?: boolean;
}

/** named looks used all over the city (std params) */
export const LOOKS = {
  concrete: { color: 0x9a9a96, roughness: 0.9 },
  asphalt: { color: 0x2c2d30, roughness: 0.95 },
  brick: { color: 0x8a4b3a, roughness: 0.9 },
  wood: { color: 0x6b4a2e, roughness: 0.8 },
  darkwood: { color: 0x3b2a1c, roughness: 0.75 },
  metal: { color: 0x8c9096, roughness: 0.4, metalness: 0.8 },
  darkmetal: { color: 0x2e3136, roughness: 0.5, metalness: 0.7 },
  chrome: { color: 0xdfe4e8, roughness: 0.18, metalness: 1 },
  steel: { color: 0x5a5e64, roughness: 0.45, metalness: 0.8 },
  rubber: { color: 0x101010, roughness: 0.9 },
  plastic: { color: 0xd8d8d8, roughness: 0.6 },
  black: { color: 0x15171a, roughness: 0.6 },
  white: { color: 0xeeeeee, roughness: 0.7 },
  grass: { color: 0x4f7a32, roughness: 0.95 },
  dirt: { color: 0x6e5a40, roughness: 0.95 },
  sand: { color: 0xd8c49a, roughness: 0.95 },
  stone: { color: 0x7d7a72, roughness: 0.85 },
  glass: { color: 0x6aa0c8, roughness: 0.1, transparent: true, opacity: 0.45 },
  fabric: { color: 0x7a3a3a, roughness: 0.95 },
  gold: { color: 0xd8a63a, roughness: 0.3, metalness: 1 },
} satisfies Record<string, StdParams>;
export type LookName = keyof typeof LOOKS;

const snap = (v: number | undefined, d: number) => (v === undefined ? d : Math.round(v * 20) / 20);
const hex = (c: THREE.ColorRepresentation | undefined, d: number) => (c === undefined ? d : new THREE.Color(c).getHex());
const tex = (t: THREE.Texture | null | undefined) => (t ? t.uuid : '');
const noDispose = () => {};

interface Entry { m: THREE.Material; key: string; sig: string }

class MatRegistry {
  private cache = new Map<string, Entry>();
  private warned = new Set<string>();
  /** materials handed out / distinct looks (stats) */
  stats = { requests: 0, shared: 0, unique: 0, changed: 0 };

  /** Shared lit material (MeshStandardMaterial). Do not mutate. */
  std(p: StdParams = {}): THREE.MeshStandardMaterial {
    const n = this.normStd(p);
    const key = 'std|' + JSON.stringify(n);
    return this.get(key, () => this.makeStd(n, p)) as THREE.MeshStandardMaterial;
  }

  /** Shared unlit material (MeshBasicMaterial): markers, glows, signs that ignore lights. Do not mutate. */
  basic(p: BasicParams = {}): THREE.MeshBasicMaterial {
    const n = this.normBasic(p);
    const key = 'basic|' + JSON.stringify(n);
    return this.get(key, () => this.makeBasic(n, p)) as THREE.MeshBasicMaterial;
  }

  /** Shared cheap lit material (MeshLambertMaterial, no roughness / metalness). Do not mutate. */
  lambert(p: { color?: THREE.ColorRepresentation; map?: THREE.Texture | null; vertexColors?: boolean; side?: THREE.Side } = {}): THREE.MeshLambertMaterial {
    const n = { c: hex(p.color, 0xffffff), map: tex(p.map), vc: !!p.vertexColors, side: p.side ?? THREE.FrontSide };
    const key = 'lambert|' + JSON.stringify(n);
    return this.get(key, () => { const m = new THREE.MeshLambertMaterial({ color: n.c, map: p.map ?? null, vertexColors: n.vc, side: n.side }); m.name = 'mats:lambert'; return m; }) as THREE.MeshLambertMaterial;
  }

  /** Shared material for a named look (see LOOKS). */
  look(name: LookName): THREE.MeshStandardMaterial { return this.std(LOOKS[name] ?? LOOKS.concrete); }

  /** A NEW MeshStandardMaterial that is yours to change at runtime (animated colour / opacity / emissive). */
  unique(p: StdParams = {}): THREE.MeshStandardMaterial { this.stats.unique++; return this.makeStd(this.normStd(p), p); }
  /** A NEW MeshBasicMaterial that is yours to change at runtime. */
  uniqueBasic(p: BasicParams = {}): THREE.MeshBasicMaterial { this.stats.unique++; return this.makeBasic(this.normBasic(p), p); }

  /**
   * Re-skinning ANOTHER feature's mesh (texture upgrades that find meshes by name, colour tints)? Call this first:
   *   const m = mats.own(mesh, 'my-feature') as THREE.MeshStandardMaterial; m.map = tex;
   * If the mesh's material is shared it is swapped for a private copy, so the change cannot leak into other features.
   * Meshes that shared one material get ONE copy per tag (a re-skin pass keeps its material count). A material that
   * is not shared is returned as is. Material arrays are returned unchanged.
   */
  own(mesh: THREE.Mesh, tag = 'default'): THREE.Material {
    const m = mesh.material as THREE.Material;
    if (Array.isArray(m) || !m || !(m.userData as any)?.sharedMat) return m;
    let byMat = this.owned.get(tag);
    if (!byMat) { byMat = new WeakMap(); this.owned.set(tag, byMat); }
    let c = byMat.get(m);
    if (!c) {
      c = m.clone();
      (c.userData as any).sharedMat = false;
      byMat.set(m, c);
      this.stats.unique++;
    }
    mesh.material = c;
    return c;
  }
  private owned = new Map<string, WeakMap<THREE.Material, THREE.Material>>();

  /** distinct shared looks handed out so far */
  get size() { return this.cache.size; }

  /** Report shared materials that were changed after they were handed out (called by the Mats audit every few s). */
  audit(report: (msg: string) => void) {
    for (const e of this.cache.values()) {
      const s = sigOf(e.m);
      if (s === e.sig) continue;
      this.stats.changed++;
      e.sig = s; // report once per change
      if (this.warned.has(e.key)) continue;
      this.warned.add(e.key);
      report(`[Mats] shared material changed after mats.${e.key.split('|')[0]}() (${e.m.name}): use mats.unique() for materials you animate, or mats.own(mesh, tag) before re-skinning another feature's mesh. key=${e.key.slice(0, 120)}`);
    }
  }

  private get(key: string, make: () => THREE.Material): THREE.Material {
    this.stats.requests++;
    let e = this.cache.get(key);
    if (!e) {
      const m = make(); (m.userData as any).sharedMat = true;
      // features dispose their materials when they rebuild: for a shared material that would only force every user to
      // recompile its shader on the next frame, so dispose() is a no-op here
      m.dispose = noDispose;
      e = { m, key, sig: sigOf(m) }; this.cache.set(key, e);
      // looks with their own texture (signs, posters): a disposed texture means its feature is gone, so forget the look too
      for (const t of [(m as any).map, (m as any).normalMap]) (t as THREE.Texture | null)?.addEventListener('dispose', (e: any) => { if (!e.target?.userData?.evicting && this.cache.get(key)?.m === m) this.cache.delete(key); });
    }
    else this.stats.shared++;
    return e.m;
  }

  private normStd(p: StdParams) {
    return {
      c: hex(p.color, 0xffffff), r: snap(p.roughness, 1), mt: snap(p.metalness, 0), e: hex(p.emissive, 0), ei: snap(p.emissiveIntensity, 1),
      map: tex(p.map), nm: tex(p.normalMap), t: !!p.transparent, o: snap(p.opacity, 1), side: p.side ?? THREE.FrontSide,
      vc: !!p.vertexColors, fl: !!p.flatShading, dw: p.depthWrite ?? true, fog: p.fog ?? true, tm: p.toneMapped ?? true,
    };
  }
  private makeStd(n: ReturnType<MatRegistry['normStd']>, p: StdParams) {
    const m = new THREE.MeshStandardMaterial({
      color: n.c, roughness: n.r, metalness: n.mt, emissive: n.e, emissiveIntensity: n.ei, map: p.map ?? null, normalMap: p.normalMap ?? null,
      transparent: n.t, opacity: n.o, side: n.side, vertexColors: n.vc, flatShading: n.fl, depthWrite: n.dw, fog: n.fog, toneMapped: n.tm,
    });
    m.name = 'mats:std';
    return m;
  }
  private normBasic(p: BasicParams) {
    return {
      c: hex(p.color, 0xffffff), map: tex(p.map), t: !!p.transparent, o: snap(p.opacity, 1), side: p.side ?? THREE.FrontSide, vc: !!p.vertexColors,
      dw: p.depthWrite ?? true, b: p.blending ?? THREE.NormalBlending, fog: p.fog ?? true, tm: p.toneMapped ?? true,
    };
  }
  private makeBasic(n: ReturnType<MatRegistry['normBasic']>, p: BasicParams) {
    const m = new THREE.MeshBasicMaterial({ color: n.c, map: p.map ?? null, transparent: n.t, opacity: n.o, side: n.side, vertexColors: n.vc, depthWrite: n.dw, blending: n.b, fog: n.fog, toneMapped: n.tm });
    m.name = 'mats:basic';
    return m;
  }
}

/** what the audit compares: the values a caller could change on a shared material */
function sigOf(m: THREE.Material): string {
  const a = m as any;
  return [a.color?.getHex?.(), a.emissive?.getHex?.(), a.emissiveIntensity, a.roughness, a.metalness, a.opacity, a.transparent, a.visible, a.map?.uuid, a.side, a.depthWrite].join('|');
}

export const mats = new MatRegistry();
(globalThis as any).__mats = mats;
