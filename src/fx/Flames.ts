import * as THREE from 'three';
import { globalUniforms } from '../render/Gfx';
import { smokeLens } from './Lens';

/**
 * Procedural fire + smoke billboards. ONE draw call (instanced, alpha-premultiplied), no atlas: density comes from a tiny CPU-baked
 * tileable fbm texture sampled with turbulent UV warp in the fragment shader. Fire colour ramp (white-hot -> yellow -> orange -> red
 * -> black) is driven by particle age, so the same material draws fireballs, flames, nitro jets and black/white smoke.
 * kind: 0 fire, 1 smoke (day/night lit), 2 nitro (blue) flame, 3 smoke self-lit (explosion smoke: warm core fades to soot).
 */
export const K_FIRE = 0, K_SMOKE = 1, K_NITRO = 2, K_SOOT = 3;

function makeNoise(): THREE.DataTexture {
  const N = 128, d = new Uint8Array(N * N * 4);
  const lat = (p: number, seed: number, x: number, y: number) => {
    let h = ((x % p) + p) % p * 374761393 + (((y % p) + p) % p) * 668265263 + seed * 2246822519;
    h = Math.imul(h ^ (h >>> 13), 1274126177); h ^= h >>> 16;
    return (h >>> 0) / 4294967295;
  };
  for (let c = 0; c < 4; c++) {
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      let v = 0, amp = 0.5, tot = 0;
      for (let o = 0; o < 4; o++) {
        const p = 4 << o, fx = (x / N) * p, fy = (y / N) * p, ix = Math.floor(fx), iy = Math.floor(fy);
        let tx = fx - ix, ty = fy - iy; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
        const a = lat(p, c * 17 + o, ix, iy), b = lat(p, c * 17 + o, ix + 1, iy), cc = lat(p, c * 17 + o, ix, iy + 1), dd = lat(p, c * 17 + o, ix + 1, iy + 1);
        v += amp * (a + (b - a) * tx + (cc - a) * ty + (a - b - cc + dd) * tx * ty); tot += amp; amp *= 0.5;
      }
      d[(y * N + x) * 4 + c] = Math.max(0, Math.min(255, ((v / tot - 0.5) * 1.7 + 0.5) * 255));
    }
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

const VERT = /* glsl */ `
attribute vec4 aA; attribute vec4 aB; attribute vec4 aC;
varying vec2 vP; varying vec4 vB; varying vec4 vC; varying float vNear;
uniform float uLens; // see smokeLens
void main(){
  float c = cos(aB.x), s = sin(aB.x);
  vec2 q = position.xy * 2.0;
  vec2 r = vec2(c*q.x - s*q.y, s*q.x + c*q.y);
  vec4 mv = viewMatrix * vec4(aA.xyz, 1.0);
  vNear = smoothstep(0.4 + uLens * 0.3, 2.5 + aA.w * 0.6 + uLens * 0.6, -mv.z);
  mv.xy += r * aA.w * 0.5;
  gl_Position = projectionMatrix * mv;
  vP = position.xy * 2.0; vB = aB; vC = aC;
}`;

const FRAG = /* glsl */ `
uniform sampler2D uNoise; uniform float uNight;
varying vec2 vP; varying vec4 vB; varying vec4 vC; varying float vNear;
vec3 ramp(float h){
  vec3 c = mix(vec3(0.0), vec3(0.9, 0.07, 0.01), smoothstep(0.0, 0.25, h));
  c = mix(c, vec3(3.2, 0.9, 0.08), smoothstep(0.2, 0.5, h));
  c = mix(c, vec3(6.0, 3.6, 0.9), smoothstep(0.45, 0.75, h));
  return mix(c, vec3(11.0, 9.0, 6.0), smoothstep(0.72, 1.0, h));
}
void main(){
  float t = vB.y, seed = vB.z, kind = vB.w;
  float r0 = length(vP);
  if (r0 > 1.0) discard;
  vec2 o = vec2(seed * 7.13, seed * 3.71);
  bool fire = kind < 0.5 || (kind > 1.5 && kind < 2.5);
  float sc = fire ? 1.25 : 0.55;
  vec2 w = texture2D(uNoise, vP * 0.30 + o + vec2(0.0, -t * (fire ? 0.9 : 0.12))).rg - 0.5;
  vec2 q = vP + w * (fire ? 1.0 : 0.7);
  vec4 n = texture2D(uNoise, q * 0.42 * sc + o * 1.7 + vec2(0.0, -t * (fire ? 1.6 : 0.18)));
  float n2 = texture2D(uNoise, q * 0.95 * sc + o * 2.3 - vec2(0.0, t * (fire ? 2.2 : 0.3))).b;
  float nn = n.b * 0.62 + n2 * 0.38;
  float edge = 1.0 - length(q) * 0.85;
  float dens = clamp((edge + (nn - 0.5) * 1.05 - (fire ? t * 0.55 : t * 0.1)) * 2.4, 0.0, 1.0);
  dens *= 1.0 - smoothstep(0.8, 1.0, r0);
  if (dens < 0.01) discard;
  vec3 col; float a;
  if (fire) {
    float hot = clamp((1.0 - t) * (0.35 + 0.95 * dens) + (nn - 0.5) * 0.35, 0.0, 1.0);
    col = ramp(hot);
    if (kind > 1.5) col = col.bgr * vec3(0.55, 0.9, 1.5) + vec3(0.0, 0.0, 0.4) * hot;   // nitro: blue-white
    col *= vC.rgb;
    a = dens * vC.a * (0.22 + 0.55 * (1.0 - hot)) * smoothstep(0.0, 0.06, t);
  } else {
    float lit = 0.62 + 0.75 * (n.b - n.a * 0.8 + 0.2);   // fake volume: brighter on one side of the noise gradient
    vec3 base = vC.rgb * clamp(lit, 0.35, 1.5);
    if (kind > 2.5) col = base * mix(vec3(2.6, 1.0, 0.3), vec3(1.0), smoothstep(0.0, 0.4, t));
    else col = base * mix(1.0, 0.1, uNight);
    a = dens * vC.a * smoothstep(0.0, 0.1, t) * (1.0 - smoothstep(0.55, 1.0, t));
  }
  a *= vNear;
  gl_FragColor = vec4(col * (kind < 0.5 || kind > 1.5 && kind < 2.5 ? a * 1.6 : a), a);
}`;

const STRIDE = 24;
export interface FlameSpawn {
  x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; s0: number; s1: number;
  rot: number; rv: number; kind: number; r: number; g: number; b: number; a: number; drag: number; buoy: number; wind: number;
}
export const FS: FlameSpawn = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 1, s0: 1, s1: 2, rot: 0, rv: 0, kind: 0, r: 1, g: 1, b: 1, a: 1, drag: 1, buoy: 0, wind: 0 };

export class FlameBatch {
  mesh: THREE.Mesh;
  n = 0;
  readonly d: Float32Array;
  private A: THREE.InstancedBufferAttribute; private B: THREE.InstancedBufferAttribute; private C: THREE.InstancedBufferAttribute;
  private geo = new THREE.InstancedBufferGeometry();
  private keys: Float64Array;
  private order: Uint32Array;
  /** world wind (m/s), set each frame by the director */
  wx = 0; wz = 0;
  constructor(public cap: number) {
    this.d = new Float32Array(cap * STRIDE);
    const plane = new THREE.PlaneGeometry(1, 1);
    this.geo.index = plane.index; this.geo.setAttribute('position', plane.getAttribute('position'));
    const mk = () => { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.A = mk(); this.B = mk(); this.C = mk();
    this.geo.setAttribute('aA', this.A); this.geo.setAttribute('aB', this.B); this.geo.setAttribute('aC', this.C);
    this.geo.instanceCount = 0;
    this.keys = new Float64Array(cap); this.order = new Uint32Array(cap);
    const mat = new THREE.ShaderMaterial({
      uniforms: { uLens: smokeLens, uNoise: { value: makeNoise() }, uNight: globalUniforms.uNight },
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 6; this.mesh.userData.noLod = true;
  }

  add(): boolean {
    if (this.n >= this.cap) return false;
    const d = this.d, o = this.n++ * STRIDE, s = FS;
    d[o] = s.x; d[o + 1] = s.y; d[o + 2] = s.z; d[o + 3] = s.vx; d[o + 4] = s.vy; d[o + 5] = s.vz;
    d[o + 6] = 0; d[o + 7] = s.life; d[o + 8] = s.s0; d[o + 9] = s.s1; d[o + 10] = s.rot; d[o + 11] = s.rv;
    d[o + 12] = Math.random() * 40; d[o + 13] = s.kind; d[o + 14] = s.r; d[o + 15] = s.g; d[o + 16] = s.b; d[o + 17] = s.a;
    d[o + 18] = s.drag; d[o + 19] = s.buoy; d[o + 20] = s.wind;
    return true;
  }

  step(dt: number, cam: THREE.Camera, fwd: THREE.Vector3) {
    const d = this.d, wx = this.wx, wz = this.wz;
    for (let i = this.n - 1; i >= 0; i--) {
      const o = i * STRIDE;
      d[o + 6] += dt;
      if (d[o + 6] >= d[o + 7]) {
        const last = --this.n;
        if (i !== last) d.copyWithin(o, last * STRIDE, last * STRIDE + STRIDE);
        continue;
      }
      const k = Math.exp(-d[o + 18] * dt), wk = d[o + 20] * dt * (0.4 + d[o + 1] * 0.08);
      d[o + 3] = d[o + 3] * k + (wx - d[o + 3]) * Math.min(1, wk);
      d[o + 5] = d[o + 5] * k + (wz - d[o + 5]) * Math.min(1, wk);
      d[o + 4] = d[o + 4] * k + d[o + 19] * dt;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
    }
    const n = this.n, A = this.A.array as Float32Array, B = this.B.array as Float32Array, C = this.C.array as Float32Array;
    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    const keys = this.keys;
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE;
      const depth = (d[o] - cx) * fwd.x + (d[o + 1] - cy) * fwd.y + (d[o + 2] - cz) * fwd.z;
      keys[i] = Math.floor((2000 - Math.min(2000, Math.max(-50, depth))) * 64) * 4096 + i; // far first; index in low bits
    }
    keys.subarray(0, n).sort();
    for (let j = 0; j < n; j++) {
      const idx = keys[j] % 4096;
      const o = idx * STRIDE, w = j * 4;
      const t = d[o + 6] / d[o + 7], e = 1 - (1 - t) * (1 - t);
      A[w] = d[o]; A[w + 1] = d[o + 1]; A[w + 2] = d[o + 2]; A[w + 3] = d[o + 8] + (d[o + 9] - d[o + 8]) * e;
      B[w] = d[o + 10] + d[o + 11] * d[o + 6]; B[w + 1] = t; B[w + 2] = d[o + 12]; B[w + 3] = d[o + 13];
      C[w] = d[o + 14]; C[w + 1] = d[o + 15]; C[w + 2] = d[o + 16]; C[w + 3] = d[o + 17];
    }
    this.geo.instanceCount = n;
    for (const a of [this.A, this.B, this.C]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
  }
}
