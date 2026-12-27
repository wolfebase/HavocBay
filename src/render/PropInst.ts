import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { inst } from './SharedInst';
import { props } from './PropKit';
import { artSingle, type Single } from './PropKitArt';

/**
 * PropInst - real cones, crates, barrels, barriers, pallets and tyres for features that move, throw or knock over their own pieces.
 *
 *   const h = inst.add(prop('cone'), { x, y: 0, z, owner: this.group });          // not inst.add('cone', ...): that one is a plain 2 m wide marker
 *   inst.add(prop('barrel'), { x, y, z, rotY: 0.4, color: 0xb04a3a, owner });     // colour multiplies: leave it out except for barrels
 *   inst.batch(prop('coneUnit'), 8, { owner, base: makeScale(0.35, 0.7, 0.35) }); // in place of inst.batch('cone', ...): same size rules, same colours
 *   prop('crateUnit') stands in for 'box' (1 m cube, centred), prop('barrelUnit') for 'pole' (radius 1, height 1, foot at y)
 *
 * Real size at scale 1, foot at y 0: cone 0.4 x 0.7 m, crate 1 x 1 x 1 m, barrel 0.6 x 0.89 m, barrier 2.8 x 0.92 x 0.6 m, pallet 1.2 x 0.13 x 1 m,
 * tyre 0.68 x 0.2 m. One draw per kind for the whole city. Things that stand still: props.add(...) of PropKit instead.
 */
/** stretch to radius 1 and height 1; the length of a normal is the surface code (PropSurface), so it is put back */
function unit(g: THREE.BufferGeometry, r: number, h: number) {
  const p = g.attributes.position, n = g.attributes.normal, v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) { p.setXYZ(i, p.getX(i) / r, p.getY(i) / h, p.getZ(i) / r); v.fromBufferAttribute(n, i); const l = v.length(); v.set(v.x * r, v.y * h, v.z * r).setLength(l); n.setXYZ(i, v.x, v.y, v.z); }
  g.computeBoundingSphere(); g.computeBoundingBox();
}
export function prop(kind: Single): string {
  const name = 'prop-' + kind;
  if (!inst.hasKind(name)) {
    const b = artSingle(kind), parts = [b.lit, b.metal, b.glow].filter((g): g is THREE.BufferGeometry => !!g), geo = parts.length > 1 ? mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false)! : parts[0];
    if (kind === 'coneUnit') unit(geo, 0.22, 0.705); else if (kind === 'barrelUnit') unit(geo, 0.296, 0.89);
    geo.name = name; inst.defineKind(name, geo, props.material);
  }
  return name;
}
