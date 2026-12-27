import * as THREE from 'three';

/**
 * Hair that covers the head it sits on. The styles were cut for one of the two heads and only shifted onto the other (VERT_BUILD in CharacterLook): the woman's
 * parted hair left the back of her head bare, his buzz cut half of it. Each head has one short cut of its own that fits; it replaces the foreign one, and lies
 * as a cap under the parted hair where the skull came through. Everything short moves with the skin below it, or the nape comes through when the head bends.
 */
const HAIR = 8, BUZZ_M = 2, BUZZ_F = 3, PARTED = 5, SHIFT = 0.0426;
const layerOf = (g: THREE.BufferGeometry) => g.attributes.aLayer.getX(0), isHair = (g: THREE.BufferGeometry, l: number) => g.attributes.aSlot.getX(0) === HAIR && layerOf(g) === l;

/** `l`: the pieces of one detail level, changed in place */
export function fitHair(l: THREE.BufferGeometry[], female: boolean, lod: number) {
  const own = l.find((g) => isHair(g, female ? BUZZ_F : BUZZ_M)); if (!own?.index) return;
  seat(own, l.filter((g) => g.attributes.aSlot.getX(0) === 0 && layerOf(g) === 0), female);
  const up = female ? SHIFT : -SHIFT, foreign = female ? BUZZ_M : BUZZ_F, at = l.findIndex((g) => isHair(g, foreign)); // the shader takes the shift off again
  if (at >= 0) { for (let i = l.length - 1; i > at; i--) if (isHair(l[i], foreign)) l.splice(i, 1); l[at] = copy(own, foreign, up); }
  if ((female || lod > 0) && l.some((g) => isHair(g, PARTED))) l.push(copy(own, PARTED, female ? up : 0, 0.035));
}

/** the same cut under another layer number; with `front`: only what lies behind that z, a hair's breadth higher */
function copy(src: THREE.BufferGeometry, layer: number, up: number, front?: number): THREE.BufferGeometry {
  const g = src.clone(), p = g.attributes.position, n = g.attributes.normal; (g.attributes.aLayer.array as Float32Array).fill(layer);
  for (let i = 0; i < p.count; i++) { const k = front === undefined ? 0 : 0.0005; p.setXYZ(i, p.getX(i) + n.getX(i) * k, p.getY(i) + n.getY(i) * k + up, p.getZ(i) + n.getZ(i) * k); }
  if (front !== undefined) { const ix = g.index!.array, keep: number[] = []; for (let t = 0; t < ix.length; t += 3) if (p.getZ(ix[t]) < front && p.getZ(ix[t + 1]) < front && p.getZ(ix[t + 2]) < front) keep.push(ix[t], ix[t + 1], ix[t + 2]); g.setIndex(new THREE.BufferAttribute(Uint32Array.from(keep), 1)); }
  return g;
}

/** hair low on the back of the head takes the joint weights of the nearest skin */
function seat(hair: THREE.BufferGeometry, skins: THREE.BufferGeometry[], female: boolean) {
  const top = female ? 1.68 : 1.72, near: [THREE.BufferGeometry, number][] = [], at: number[] = [];
  for (const g of skins) { const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getZ(i) < 0.01 && p.getY(i) > 1.5 && p.getY(i) < top + 0.03) { near.push([g, i]); at.push(p.getX(i), p.getY(i), p.getZ(i)); } }
  const spots = Float64Array.from(at);
  if (!near.length) return; const p = hair.attributes.position, si = hair.attributes.skinIndex, sw = hair.attributes.skinWeight;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i); if (z > 0 || y > top) continue; let hit = 0, m = 9;
    for (let j = 0; j < spots.length; j += 3) { const u = spots[j] - x, v = spots[j + 1] - y, w = spots[j + 2] - z, d = u * u + v * v + w * w; if (d < m) { m = d; hit = j / 3; } }
    const best = near[hit], a = best[0].attributes.skinIndex, b = best[0].attributes.skinWeight, k = best[1]; si.setXYZW(i, a.getX(k), a.getY(k), a.getZ(k), a.getW(k)); sw.setXYZW(i, b.getX(k), b.getY(k), b.getZ(k), b.getW(k));
  }
}
