/** Merge-bucket kit for rural POI geometry: the 8 caller buckets collapse to 4 materials (solid, boards, tin, glow),
 *  one mesh per material per 512 m cell. With `viewDist` set, solids are distance-culled there and night glows at 1.5x
 *  (outskirts POIs: nothing drawn from downtown; island sites keep Infinity for the skyline). The cull pass itself
 *  re-evaluates only once the camera has moved >= 1 m, so no per-frame work runs while the camera is still. */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { terrainHeight as sampleH, type Rng } from './Layout';
import { mergeGeos, tint, xf, hook, baseHook, weatherHook, cullByDistance, type Hook } from './Materials';
import { nightMat } from './RuralDress';
import type { RuralCtx } from './RuralWorld';

export type Bucket = 'wall' | 'metal' | 'warm' | 'pink' | 'cyan' | 'white' | 'boards' | 'tin';
/** Internal material kinds: wall and metal share one solid material, all four glows share one vertex-coloured glow. */
type Kind = 'solid' | 'boards' | 'tin' | 'glow';
const KIND: Record<Bucket, Kind> = { wall: 'solid', metal: 'solid', boards: 'boards', tin: 'tin', warm: 'glow', pink: 'glow', cyan: 'glow', white: 'glow' };
/** Glow emissive colour + night intensity per glow bucket, baked into the vertex colour so one material serves all. */
const GLOW: Record<'warm' | 'pink' | 'cyan' | 'white', [number, number, number, number]> = {
  warm: [1.0, 0.72, 0.4, 1.0], pink: [1.0, 0.25, 0.6, 2.4], cyan: [0.25, 0.9, 1.0, 2.2], white: [1.0, 0.97, 0.9, 1.6],
};
export class Kit {
  private b = new Map<string, THREE.BufferGeometry[]>();
  constructor(private c: RuralCtx, private viewDist = Infinity) {}
  add(bucket: Bucket, g: THREE.BufferGeometry) {
    if (KIND[bucket] === 'glow') {
      const [r, gn, b, k] = GLOW[bucket as 'warm' | 'pink' | 'cyan' | 'white'];
      g = tint(g, 0xffffff);
      const attr = g.attributes.color as THREE.BufferAttribute, s = k / 1.6; // normalise intensity into vColor
      for (let i = 0; i < attr.count; i++) attr.setXYZ(i, r * s, gn * s, b * s);
    }
    if (!g.boundingBox) g.computeBoundingBox();
    const bb = g.boundingBox!, k = `${KIND[bucket]}|${Math.floor((bb.min.x + bb.max.x) / 512)},${Math.floor((bb.min.z + bb.max.z) / 512)}`;
    const l = this.b.get(k) ?? []; l.push(g); this.b.set(k, l);
  }
  /** Box with base at y (centre x/z), optional yaw; adds a cuboid collider when solid. */
  box(bucket: Bucket, x: number, y: number, z: number, w: number, h: number, d: number, color: number, yaw = 0, solid = true) {
    this.add(bucket, tint(xf(new THREE.BoxGeometry(w, h, d), 0, h / 2, 0), color).applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).setPosition(x, y, z)));
    if (solid) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.c.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y + h / 2, z).setRotation(q).setFriction(0.9));
    }
  }
  /** Vertical cylinder with base at y. */
  cyl(bucket: Bucket, x: number, y: number, z: number, r: number, h: number, color: number, segs = 10, solid = false) {
    this.add(bucket, tint(xf(new THREE.CylinderGeometry(r, r, h, segs), 0, h / 2, 0), color).translate(x, y, z));
    if (solid) this.c.world.createCollider(RAPIER.ColliderDesc.cylinder(h / 2, r).setTranslation(x, y + h / 2, z));
  }
  /** Any geometry, tinted, placed by a matrix. */
  put(bucket: Bucket, g: THREE.BufferGeometry, color: number, m: THREE.Matrix4) { this.add(bucket, tint(g, color).applyMatrix4(m)); }
  /** Axis-aligned solid collider only. */
  solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    this.c.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.9));
  }
  /** Building on sloped ground: foundation down to the lowest corner, returns floor height. */
  building(x: number, z: number, w: number, d: number, h: number, color: number, yaw = 0, roof = 0, roofColor = 0x7a4a3a): number {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    let lo = Infinity, hi = -Infinity;
    for (const [a, b] of [[-w / 2, -d / 2], [w / 2, -d / 2], [-w / 2, d / 2], [w / 2, d / 2]]) {
      const y = sampleH(x + a * c + b * s, z - a * s + b * c); lo = Math.min(lo, y); hi = Math.max(hi, y);
    }
    const floor = hi + 0.15;
    this.box('wall', x, lo - 0.5, z, w + 0.4, floor - lo + 0.5, d + 0.4, 0x8d8a84, yaw);
    this.box('wall', x, floor, z, w, h, d, color, yaw);
    if (roof > 0) { // gable prism along local x
      const g = new THREE.CylinderGeometry(1, 1, 1, 3, 1);
      g.rotateZ(Math.PI / 2); g.rotateX(-Math.PI / 2); // axis along x, apex up (apex y=1, base y=-0.5, base half-width 0.866)
      this.add('wall', tint(g, roofColor).applyMatrix4(new THREE.Matrix4().makeRotationY(yaw).multiply(new THREE.Matrix4().makeScale(w + 0.8, roof / 1.5, (d + 0.8) / 1.732))).translate(x, floor + h + roof / 3, z));
    }
    return floor;
  }
  /** Warm lit windows on the +z/-z faces (local) of a building. */
  windows(x: number, z: number, w: number, d: number, floor: number, floors: number, yaw: number, R: Rng) {
    for (let f = 0; f < floors; f++) for (let wx = -w / 2 + 1.6; wx <= w / 2 - 1.4; wx += 2.6) for (const side of [-1, 1]) {
      if (R() < 0.35) continue;
      const g = new THREE.PlaneGeometry(1.1, 1.3);
      if (side < 0) g.rotateY(Math.PI);
      g.translate(wx, floor + 1.5 + f * 3, side * (d / 2 + 0.03));
      this.add('warm', g.applyMatrix4(new THREE.Matrix4().makeRotationY(yaw)).translate(x, 0, z));
    }
  }
  flush() {
    // Exactly four materials for the whole kit; the merge key already groups by material kind, so each cell is one mesh.
    const mats: Record<Kind, THREE.Material> = {
      solid: hook(nightMat({ vertexColors: true, roughness: 0.7, metalness: 0.2 }), 'kit-solid-v1', weatherHook({ amt: 0.22, streak: 0.16 })),
      boards: hook(nightMat({ vertexColors: true, roughness: 0.9 }), 'kit-boards-v1', BOARDS_HOOK, weatherHook({ amt: 0.18, streak: 0.22 })),
      tin: hook(nightMat({ vertexColors: true, roughness: 0.5, metalness: 0.5 }), 'kit-tin-v1', TIN_HOOK, weatherHook({ amt: 0.15, streak: 0.1 })),
      glow: hook(new THREE.MeshStandardMaterial({ vertexColors: true, color: 0x404040, roughness: 0.4 }), 'kit-glow-v1', baseHook, GLOW_HOOK),
    };
    for (const [key, list] of this.b) {
      const [k, cell] = key.split('|') as [Kind, string], solid = k !== 'glow';
      const m = new THREE.Mesh(mergeGeos(list, true), mats[k]);
      m.name = `rural-poi-${k}@${cell}`;
      m.castShadow = solid; m.receiveShadow = true;
      m.geometry.computeBoundingSphere();
      if (this.viewDist < Infinity) cullByDistance(m, m.geometry.boundingSphere!, solid ? this.viewDist : this.viewDist * 1.5);
      this.c.group.add(m);
      for (const g of list) g.dispose(); // mergeGeos cloned every part; the originals are never rendered
    }
    this.b.clear();
  }
}


/** Night glow from the baked vertex colour (GLOW above): all four glow buckets share this one material. */
const GLOW_HOOK: Hook = (s) => {
  s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
    totalEmissiveRadiance += vColor.rgb * (0.12 + 1.6 * uNight);`);
};
/** Board-and-batten siding on vertical faces: 0.3 m boards with tone variation, raised battens, paint wear to grey wood. */
const BOARDS_HOOK = (s: THREE.WebGLProgramParametersWithUniforms) => {
  s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
    { vec3 bn = abs(vHbN);
      if (bn.y < 0.5) {
        float u = bn.x > bn.z ? vHbW.z : vHbW.x, id = floor(u / 0.3), fu = fract(u / 0.3);
        float bat = 1.0 - smoothstep(0.035, 0.06, abs(fu - 0.5) - 0.42);
        float tone = 0.86 + 0.22 * hbH1(vec2(id, 3.1)) + 0.08 * (hbN2(vec2(id * 3.0, vHbW.y * 2.5)) - 0.5);
        float gap = 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.03, abs(fu - 0.5) - 0.455));
        float wear = smoothstep(0.62, 0.86, hbN2(vec2(u * 1.3, vHbW.y * 0.6)));
        diffuseColor.rgb = mix(diffuseColor.rgb * tone, vec3(0.46, 0.42, 0.36) * tone, wear * 0.7);
        diffuseColor.rgb *= gap * (1.0 + 0.1 * bat);
      } }`);
};
/** Corrugated sheet roofing: ribs every 0.15 m along the eave direction, glints, rust streaks running down the slope. */
const TIN_HOOK = (s: THREE.WebGLProgramParametersWithUniforms) => {
  s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
    { vec3 tn = abs(vHbN);
      float u = tn.x > tn.z ? vHbW.z : vHbW.x;
      float rib = 0.5 + 0.5 * sin(u * 41.9);
      float rust = smoothstep(0.55, 0.85, hbN2(vec2(u * 0.7, vHbW.y * 0.9)) + 0.15 * hbN2(vec2(u * 4.0, vHbW.y * 3.0)));
      diffuseColor.rgb *= 0.8 + 0.3 * rib;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.22, 0.1), rust * 0.55); }`);
};
