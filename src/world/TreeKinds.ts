import type * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { leafCrown, leafHedge, barkTrunk, LEAF, type Lobe } from './TreeArt';
import { S } from '../render/PropSurface';

/** The city's plants made of leaf cards: unit trees, trunk foot at y 0 (sizes as the lumps they replace, see Vegetation.ts). */
const ROUND: Lobe[] = [{ x: 0.95, y: 4.0, z: 0.35, r: 1.05 }, { x: -0.8, y: 4.15, z: 0.75, r: 1.1 }, { x: -0.1, y: 3.95, z: -0.95, r: 1.05 }, { x: 0.05, y: 5.05, z: 0, r: 1.15 }];
const WIDE: Lobe[] = [{ x: 1.65, y: 4.8, z: 0.5, r: 1.35, s: 0.75 }, { x: -1.35, y: 5.0, z: 1.25, r: 1.4, s: 0.75 }, { x: -0.5, y: 4.7, z: -1.6, r: 1.35, s: 0.75 }, { x: 0.3, y: 5.75, z: 0.1, r: 1.6, s: 0.72 }, { x: 0.6, y: 5.0, z: 1.75, r: 0.95, s: 0.8 }];
const TALL: Lobe[] = [{ x: 0.35, y: 3.7, z: 0.2, r: 0.95, s: 1.3 }, { x: -0.35, y: 4.6, z: 0.15, r: 1.0, s: 1.4 }, { x: 0.1, y: 5.9, z: -0.15, r: 0.85, s: 1.5 }];
const CYP: Lobe[] = [[1.4, 0.66], [2.3, 0.74], [3.2, 0.72], [4.1, 0.64], [4.9, 0.54], [5.7, 0.42], [6.4, 0.3], [6.95, 0.18]].map(([y, r]) => ({ x: 0, y, z: 0, r, s: 1.5 }));
/** the leaf picture averages a third of white: this brings the leaves back to the colour the instance asks for */
const W = [2.05, 1.98, 1.95];
export const lobesOf = { round: ROUND, wide: WIDE, tall: TALL };
export const crowns = {
  round: (k = 1) => leafCrown(ROUND, 150 * k, 0.95 / Math.sqrt(k), 11, W), wide: (k = 1) => leafCrown(WIDE, 210 * k, 1.1 / Math.sqrt(k), 23, W), tall: (k = 1) => leafCrown(TALL, 140 * k, 0.85 / Math.sqrt(k), 37, W),
};
export const trunk = (sides = 8) => barkTrunk(2.9, 0.17, ROUND.slice(0, 3).map((l) => ({ ...l, x: l.x * 0.85, z: l.z * 0.85 })), 5, S.bark, [1, 1, 1], sides);
const brown = (c: number[]) => c.map((v, i) => v / LEAF[i]);
/** leaves and trunk in one piece, on the leaf material */
const join = (...g: THREE.BufferGeometry[]) => { const o = mergeGeometries(g, false)!; for (const x of g) x.dispose(); return o; };
export const cypress = (k = 1) => join(leafCrown(CYP, 230 * k, 0.55 / Math.sqrt(k), 41, [0.19, 0.28, 0.14]), barkTrunk(1.2, 0.13, [], 9, 1, brown([0.09, 0.07, 0.05]), 6));
export const hedge = () => leafHedge(2.2, 1.1, 0.9, 3, [0.17, 0.27, 0.11]);
export const bush = (seed = 7, k = 1, tint = W) => leafCrown([{ x: 0.2, y: 0.42, z: 0.1, r: 0.55, s: 0.85 }, { x: -0.35, y: 0.36, z: -0.05, r: 0.46, s: 0.85 }, { x: 0.05, y: 0.33, z: -0.35, r: 0.42, s: 0.85 }], 50 * k, 0.55 / Math.sqrt(k), seed, tint);
/** whole tree in one mesh for the country and the parks: `leaf` = linear leaf colour (left out: white, for an instance colour) */
export const wholeTree = (kind: 'round' | 'wide' | 'tall', k: number, sides: number, leaf = W, bark = [0.16, 0.12, 0.085]) => {
  const l = lobesOf[kind], n = kind === 'wide' ? 210 : 145, size = (kind === 'wide' ? 1.1 : 0.95) / Math.sqrt(k);
  return join(leafCrown(l, n * k, size, 11 + n, leaf), barkTrunk(2.9, 0.18, kind === 'tall' ? [] : l.slice(0, 3).map((o) => ({ ...o, x: o.x * 0.85, z: o.z * 0.85 })), 5, 1, brown(bark), sides));
};
export const treeKinds = (): { name: string; leaf: THREE.BufferGeometry; trunk?: THREE.BufferGeometry; col?: number }[] => [
  { name: 'round', leaf: crowns.round(), trunk: trunk(), col: 0x5f7d38 }, { name: 'wide', leaf: crowns.wide(), trunk: trunk(), col: 0x4c6b30 }, { name: 'tall', leaf: crowns.tall(), trunk: trunk(), col: 0x6c7f3a },
  { name: 'round mid', leaf: crowns.round(0.4), trunk: trunk(5), col: 0x8a62c8 }, { name: 'cypress', leaf: cypress() }, { name: 'hedge', leaf: hedge() }, { name: 'bush', leaf: bush(), col: 0x56702f }, { name: 'whole', leaf: wholeTree('wide', 0.5, 6, [0.24, 0.33, 0.13]) }, { name: 'far', leaf: crowns.wide(0.28), trunk: trunk(5), col: 0x4c6b30 },
];
