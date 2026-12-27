import * as THREE from 'three';
import { hook, baseHook, texDiff, texNor } from './Materials';
import { shopNameAtlas } from './ShopNames';
import { TRIM_GLSL, TRIM_VERT } from './FacadeTrim';
import { cityArt } from './CityArt';
import { FACADE_FRAG, FACADE_MAIN } from './FacadeGlsl';

/** Facade styles (aB.x). */
export const STYLE = { GLASS: 0, BRICK: 1, DECO: 2, BRUTAL: 3, INDUSTRIAL: 4, OFFICE: 5, HOUSE: 6, CASINO: 7 } as const;
export type StyleId = (typeof STYLE)[keyof typeof STYLE];
/** Typical storey height per style (aB.w). */
export const FLOOR_H: Record<number, number> = { 0: 3.8, 1: 3.3, 2: 3.2, 3: 3.7, 4: 5.0, 5: 3.5, 6: 3.0, 7: 4.2 };

/**
 * Building shell geometry: outer walls (y 0..1), parapet cap, inner parapet walls and a recessed roof.
 * Attribute aIn: 0 outer, 1 inner-ring top (inset in the vertex shader by a fixed world distance), 2 roof level.
 * outline: unit footprint polygon (CCW seen from above), smooth = smooth normals (round towers).
 */
export function shellGeometry(outline: [number, number][], smooth: boolean): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], ins: number[] = [];
  const n = outline.length;
  const push = (x: number, y: number, z: number, nx: number, ny: number, nz: number, a: number) => { pos.push(x, y, z); nor.push(nx, ny, nz); ins.push(a); };
  const quad = (a: number[], b: number[], c: number[], d: number[]) => { for (const v of [a, b, c, a, c, d]) push(v[0], v[1], v[2], v[3], v[4], v[5], v[6]); };
  for (let i = 0; i < n; i++) {
    const [x0, z0] = outline[i], [x1, z1] = outline[(i + 1) % n];
    let nx0: number, nz0: number, nx1: number, nz1: number;
    if (smooth) { const l0 = Math.hypot(x0, z0), l1 = Math.hypot(x1, z1); nx0 = x0 / l0; nz0 = z0 / l0; nx1 = x1 / l1; nz1 = z1 / l1; }
    else { const ex = x1 - x0, ez = z1 - z0, l = Math.hypot(ex, ez); nx0 = nx1 = ez / l; nz0 = nz1 = -ex / l; }
    // outer wall (outward normal). Winding: CCW from outside.
    quad([x0, 0, z0, nx0, 0, nz0, 0], [x0, 1, z0, nx0, 0, nz0, 0], [x1, 1, z1, nx1, 0, nz1, 0], [x1, 0, z1, nx1, 0, nz1, 0]);
    // parapet cap (up)
    quad([x0, 1, z0, 0, 1, 0, 0], [x0, 1, z0, 0, 1, 0, 1], [x1, 1, z1, 0, 1, 0, 1], [x1, 1, z1, 0, 1, 0, 0]);
    // inner parapet wall (inward normal)
    quad([x0, 1, z0, -nx0, 0, -nz0, 1], [x0, 1, z0, -nx0, 0, -nz0, 2], [x1, 1, z1, -nx1, 0, -nz1, 2], [x1, 1, z1, -nx1, 0, -nz1, 1]);
  }
  // roof floor (fan)
  for (let i = 0; i < n; i++) {
    const [x0, z0] = outline[i], [x1, z1] = outline[(i + 1) % n];
    push(0, 1, 0, 0, 1, 0, 2); push(x1, 1, z1, 0, 1, 0, 2); push(x0, 1, z0, 0, 1, 0, 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('aIn', new THREE.Float32BufferAttribute(ins, 1));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  // fix winding so front faces point along the stored normals
  const p = g.attributes.position.array as Float32Array, nn = g.attributes.normal.array as Float32Array;
  for (let t = 0; t < p.length; t += 9) {
    const ax = p[t + 3] - p[t], ay = p[t + 4] - p[t + 1], az = p[t + 5] - p[t + 2];
    const bx = p[t + 6] - p[t], by = p[t + 7] - p[t + 1], bz = p[t + 8] - p[t + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    const nx = nn[t] + nn[t + 3] + nn[t + 6], ny = nn[t + 1] + nn[t + 4] + nn[t + 7], nz = nn[t + 2] + nn[t + 5] + nn[t + 8];
    if (cx * nx + cy * ny + cz * nz < 0) {
      for (const arr of [p, nn]) for (let k = 0; k < 3; k++) { const tmp = arr[t + 3 + k]; arr[t + 3 + k] = arr[t + 6 + k]; arr[t + 6 + k] = tmp; }
      const ia = g.attributes.aIn.array as Float32Array, ti = t / 3;
      const tmp = ia[ti + 1]; ia[ti + 1] = ia[ti + 2]; ia[ti + 2] = tmp;
    }
  }
  g.computeBoundingSphere();
  return g;
}

export const BOX_OUTLINE: [number, number][] = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
export const roundOutline = (seg = 20): [number, number][] => Array.from({ length: seg }, (_, i) => [Math.cos((i / seg) * Math.PI * 2) * 0.5, -Math.sin((i / seg) * Math.PI * 2) * 0.5]);

/** The single facade material shared by every building instance (box and round variants). */
export function facadeMaterial(round: boolean, trim = false): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  // closed shells: render back faces into the shadow map so sun-facing walls can't self-shadow (acne bands)
  mat.shadowSide = THREE.BackSide;
  const defs: Record<string, string> = {};
  if (round) defs.ROUND = '';
  if (cityArt.deep) defs.HB_DEEP = '';
  if (cityArt.trim && !round) defs.HB_TRIM = '';
  if (trim) defs.HB_TRIMMESH = '';
  if (cityArt.district) defs.HB_DISTRICT = '';
  mat.defines = { ...mat.defines, ...defs };
  const tex = {
    tBrickA: { value: texDiff('red_brick_03') }, tBrickB: { value: texDiff('brick_wall_02') },
    tPlaster: { value: texDiff('plastered_wall_02') }, tWhite: { value: texDiff('white_plaster_02') },
    tConc: { value: texDiff('concrete_floor_02') }, tBrickN: { value: texNor('red_brick_03') }, tShopNames: { value: shopNameAtlas() },
  };
  return hook(mat, 'facade-v21' + (cityArt.district ? 'n' : '') + (round ? '-r' : '') + (trim ? '-t' : '') + (cityArt.deep ? 'd' : '') + (cityArt.trim ? 'l' : ''), baseHook, (s) => {
    Object.assign(s.uniforms, tex);
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aB; attribute float aIn; flat varying vec4 vB; flat varying vec4 vGeo; flat varying vec2 vCen; varying float vPart;' + (trim ? `\nattribute vec4 aL;\n${TRIM_GLSL}` : ''))
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        {
          vec3 sc = vec3(1.0); vec3 ip = vec3(0.0);
          #ifdef USE_INSTANCING
            sc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
            ip = instanceMatrix[3].xyz;
          #endif
          if (aIn > 0.5) transformed.xz *= max(vec2(0.0), 1.0 - 0.7 / sc.xz);
          if (aIn > 1.5) transformed.y = 1.0 - min(0.95, 0.3 * sc.y) / sc.y;
          vB = aB; vGeo = vec4(ip.y, sc.y, sc.x, sc.z); vCen = ip.xz; vPart = aIn;
          ${trim ? TRIM_VERT + 'vPart += aL.x > 1.5 ? 7.0 : 0.0;' : ''}
        }`);
    s.fragmentShader = s.fragmentShader
      .replace('void main() {', `${FACADE_FRAG}\nvoid main() {`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FACADE_MAIN}`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = hbRough;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = hbMetal;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        if (hbWall > 0.5) {
          vec3 Nw = normalize(vHbN); vec3 Tw = normalize(hbT - Nw * dot(hbT, Nw)); vec3 Bw = cross(Nw, Tw);
          vec3 pn = normalize(Tw * hbNt.x + Bw * hbNt.y + Nw * hbNt.z);
          normal = normalize((viewMatrix * vec4(pn, 0.0)).xyz);
        }`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += hbEmit;');
  });
}
