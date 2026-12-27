import * as THREE from 'three';
import { inst } from '../render/SharedInst';
import { cityArt } from './CityArt';
import { tint, xf, mergeGeos, hook, baseHook, nightGroundHook } from './Materials';
import { leafTexture, leafCardHook } from './TreeArt';
import { pineTexture, pine } from './PineArt';
import { wholeTree, bush } from './TreeKinds';

/**
 * TreeInst - real trees and bushes for features that plant their own, in place of a cylinder with a ball on top:
 *
 *   inst.add(tree('wide'), { x, y: terrainHeight(x, z), z, rotY: i * 2.4, scale: 1.1, owner: this.group });
 *
 * Foot at y. Sizes at scale 1 (height x width): round 6.5 x 4.8, wide 7.4 x 6.9, tall 7.5 x 3.9, bush 1.1 x 2, pine 12.5 x 8.2 m. One draw per kind for the whole
 * map; no shadows (as all SharedInst kinds). Leave `color` out. Not for rows of hundreds: that is Vegetation.ts / RuralDress.ts.
 */
export type TreeKind = 'round' | 'wide' | 'tall' | 'bush' | 'pine';
const LEAF: Record<TreeKind, number[]> = { round: [0.23, 0.35, 0.13], wide: [0.24, 0.36, 0.13], tall: [0.2, 0.31, 0.13], bush: [0.22, 0.34, 0.12], pine: [0.12, 0.22, 0.1] };
// same key and hooks as the country trees (RuralDress.ts): no shader of its own
const leafMat = (map: THREE.Texture) => hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, map, alphaTest: 0.4, side: THREE.DoubleSide }), 'rural-leaf-v1', baseHook, nightGroundHook(0.5, 0.6), leafCardHook);
let leaf: THREE.Material | null = null, needle: THREE.Material | null = null, plain: THREE.Material | null = null;

/** geometry (own copy) and shared material of a tree, for a feature with its own instanced mesh; null = leaves are off (phones, ?leaves=0) */
export function treeArt(kind: 'round' | 'wide' | 'tall', k = 0.6): { geo: THREE.BufferGeometry; mat: THREE.Material } | null {
  return cityArt.leaves ? { geo: wholeTree(kind, k, 7, LEAF[kind]), mat: (leaf ??= leafMat(leafTexture())) } : null;
}

export function tree(kind: TreeKind): string {
  const name = 'tree-' + kind;
  if (inst.hasKind(name)) return name;
  if (cityArt.leaves) {
    const geo = kind === 'pine' ? pine(7, 6, 6) : kind === 'bush' ? bush(7, 1, LEAF.bush) : wholeTree(kind, 0.6, 7, LEAF[kind]);
    inst.defineKind(name, geo, kind === 'pine' ? (needle ??= leafMat(pineTexture())) : (leaf ??= leafMat(leafTexture())));
  } else {
    const c = new THREE.Color(...(LEAF[kind] as [number, number, number])).getHex(), ball = (r: number, s: number, y: number) => tint(xf(new THREE.IcosahedronGeometry(r, 0).scale(1, s, 1), 0, y, 0), c), stem = (h: number) => tint(xf(new THREE.CylinderGeometry(0.1, 0.16, h, 5), 0, h / 2, 0), 0x6a5238);
    const geo = kind === 'pine' ? mergeGeos([stem(1), tint(xf(new THREE.ConeGeometry(1.5, 5.5, 6), 0, 3.6, 0), c)], true) : kind === 'bush' ? ball(0.75, 0.7, 0.45) : mergeGeos([stem(2.9), ball(kind === 'wide' ? 2.2 : 1.6, kind === 'tall' ? 1.5 : kind === 'wide' ? 0.65 : 0.95, kind === 'tall' ? 4.2 : 3.7)], true);
    const [a, b] = { round: [1.7, 1.3], wide: [1.8, 1.5], tall: [1.45, 1.2], bush: [1.4, 1.2], pine: [2.4, 1.95] }[kind]; geo.scale(a, b, a);
    inst.defineKind(name, geo, (plain ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 })));
  }
  return name;
}
