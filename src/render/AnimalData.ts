import * as THREE from 'three';
import type { mats as Mats } from './Mats';

/**
 * AnimalData - reads public/assets/models/animals/<kind>.bin (made by tools/animals/bake.py from CC0 models) and builds its materials.
 * File: uint32 header length, JSON header, then per detail level the vertices (20 bytes: int16 x 4 position, int8 x 4 normal, uint8 x 4 colour + coat mask,
 * uint8 x 4 two bones + weight) and uint16 indices, then the animation table: one row of texels per bone matrix row, one column per frame (half floats).
 * The vertex shader takes the frame between two columns with the texture filter, so 18 bones x 160 frames are smooth and only about 70 KB.
 */
export interface Clip { at: number; n: number; sec: number; stride: number }
interface Header { scale: number; lod: { v: number; t: number; vo: number; io: number }[]; tex: { w: number; h: number; at: number }; clips: Record<string, Clip>; leg: number; back: number }
export interface AnimalData {
  leg: number; back: number; width: number; clips: { idle: Clip; walk: Clip; trot: Clip; run: Clip; sit?: Clip };
  table: THREE.DataTexture; geometry(lod: 0 | 1): THREE.BufferGeometry; mats?: { lit: THREE.Material; depth: THREE.Material };
}
export function parseAnimal(buf: ArrayBuffer): AnimalData {
  const dv = new DataView(buf), hl = dv.getUint32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl))) as Header, at = 4 + hl;
  const table = new THREE.DataTexture(new Uint16Array(buf.slice(at + h.tex.at, at + h.tex.at + h.tex.w * h.tex.h * 8)), h.tex.w, h.tex.h, THREE.RGBAFormat, THREE.HalfFloatType);
  table.magFilter = table.minFilter = THREE.LinearFilter; table.generateMipmaps = false; table.wrapS = table.wrapT = THREE.ClampToEdgeWrapping; table.needsUpdate = true;
  const parts = h.lod.map((l) => {
    const pos = new Float32Array(l.v * 3), nor = new Float32Array(l.v * 3), col = new Uint8Array(l.v * 4), skin = new Uint8Array(l.v * 4), k = h.scale / 32767;
    for (let i = 0; i < l.v; i++) {
      const o = at + l.vo + i * 20;
      for (let c = 0; c < 3; c++) { pos[i * 3 + c] = dv.getInt16(o + c * 2, true) * k; nor[i * 3 + c] = dv.getInt8(o + 8 + c) / 127; }
      for (let c = 0; c < 4; c++) { col[i * 4 + c] = dv.getUint8(o + 12 + c); skin[i * 4 + c] = dv.getUint8(o + 16 + c); }
    }
    return { pos, nor, col, skin, idx: new Uint16Array(buf.slice(at + l.io, at + l.io + l.t * 6)) };
  });
  return {
    leg: h.leg, back: h.back, width: h.tex.w, clips: h.clips as unknown as AnimalData['clips'], table,
    geometry(lod) {
      const p = parts[lod], g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(p.pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(p.nor, 3));
      g.setAttribute('aCoat', new THREE.BufferAttribute(p.col, 4, true)); g.setAttribute('aSkin', new THREE.BufferAttribute(p.skin, 4));
      g.setIndex(new THREE.BufferAttribute(p.idx, 1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, h.back * 0.6, 0), h.back * 2);
      return g;
    },
  };
}

const PARS = `
attribute vec4 aSkin; attribute vec3 aAnim; uniform sampler2D uAnTab;
vec4 anR0, anR1, anR2;
void anAdd(float bone, float u, float w) {
  float r = (bone * 3.0 + 0.5) / 54.0;
  anR0 += textureLod(uAnTab, vec2(u, r), 0.0) * w; anR1 += textureLod(uAnTab, vec2(u, r + 1.0 / 54.0), 0.0) * w; anR2 += textureLod(uAnTab, vec2(u, r + 2.0 / 54.0), 0.0) * w;
}
void anPose() {
  float w = aSkin.z / 255.0; anR0 = anR1 = anR2 = vec4(0.0);
  anAdd(aSkin.x, aAnim.x, w * aAnim.z); if (w < 0.999) anAdd(aSkin.y, aAnim.x, (1.0 - w) * aAnim.z);
  if (aAnim.z < 0.999) { anAdd(aSkin.x, aAnim.y, w * (1.0 - aAnim.z)); if (w < 0.999) anAdd(aSkin.y, aAnim.y, (1.0 - w) * (1.0 - aAnim.z)); }
}
`;
const POS = 'vec4 anP = vec4(position, 1.0); vec3 transformed = vec3(dot(anR0, anP), dot(anR1, anP), dot(anR2, anP));';
export function animalMaterials(d: AnimalData, mats: typeof Mats): { lit: THREE.Material; depth: THREE.Material } {
  if (d.mats) return d.mats;
  const lit = mats.unique({ color: 0xffffff, roughness: 0.92, metalness: 0 }), depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  lit.onBeforeCompile = (s) => {
    s.uniforms.uAnTab = { value: d.table };
    s.vertexShader = (`attribute vec4 aCoat; attribute vec3 aTint; varying vec3 vAnCol;\n${PARS}${s.vertexShader}`).replace('void main() {', 'void main() {\nanPose(); vAnCol = aCoat.rgb * aCoat.rgb * mix(vec3(1.0), aTint, aCoat.a);')
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = normalize(vec3(dot(anR0.xyz, normal), dot(anR1.xyz, normal), dot(anR2.xyz, normal)));').replace('#include <begin_vertex>', POS);
    s.fragmentShader = `varying vec3 vAnCol;\n${s.fragmentShader}`.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= min(vAnCol, vec3(0.9));');
  };
  lit.customProgramCacheKey = () => 'animal-lit';
  depth.onBeforeCompile = (s) => { s.uniforms.uAnTab = { value: d.table }; s.vertexShader = (PARS + s.vertexShader).replace('void main() {', 'void main() {\nanPose();').replace('#include <begin_vertex>', POS); };
  depth.customProgramCacheKey = () => 'animal-depth';
  d.mats = { lit, depth };
  return d.mats;
}
