import * as THREE from 'three';

/** One additive instanced draw: HDR sparks / embers / droplets / speed lines, stretched along their screen-space velocity. */
const VERT = /* glsl */ `
attribute vec4 aP; attribute vec4 aV; attribute vec4 aC;
varying vec4 vC; varying vec2 vUv;
void main(){
  vec3 p0 = aP.xyz, p1 = p0 - aV.xyz * aV.w;
  vec4 m0 = viewMatrix * vec4(p0, 1.0), m1 = viewMatrix * vec4(p1, 1.0);
  vec2 d = m0.xy - m1.xy; float l = length(d);
  vec2 dir = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  vec2 perp = vec2(-dir.y, dir.x);
  vec4 m = mix(m1, m0, position.y + 0.5);
  m.xy += perp * position.x * aP.w + dir * position.y * aP.w * 0.6;
  gl_Position = projectionMatrix * m;
  vUv = position.xy + 0.5; vC = aC;
}`;
const FRAG = /* glsl */ `
varying vec4 vC; varying vec2 vUv;
void main(){
  float across = abs(vUv.x - 0.5) * 2.0;
  float core = pow(max(0.0, 1.0 - across), 1.4) * (0.25 + 0.75 * smoothstep(0.0, 0.95, vUv.y)) * (1.0 - smoothstep(0.9, 1.0, vUv.y));
  float a = vC.a * core;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vC.rgb * (0.6 + 0.8 * core), a);
}`;

const STRIDE = 20;
export interface StreakSpawn {
  x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; w: number; stretch: number;
  r0: number; g0: number; b0: number; r1: number; g1: number; b1: number; a: number; drag: number; grav: number; bounce: number;
}
export const SS: StreakSpawn = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 1, w: 0.05, stretch: 0.04, r0: 1, g0: 1, b0: 1, r1: 1, g1: 1, b1: 1, a: 1, drag: 0, grav: 0, bounce: 0 };

export class StreakBatch {
  mesh: THREE.Mesh;
  n = 0;
  private d: Float32Array;
  private P: THREE.InstancedBufferAttribute; private V: THREE.InstancedBufferAttribute; private C: THREE.InstancedBufferAttribute;
  private geo = new THREE.InstancedBufferGeometry();
  groundY = 0.05;
  constructor(public cap: number) {
    this.d = new Float32Array(cap * STRIDE);
    const plane = new THREE.PlaneGeometry(1, 1);
    this.geo.index = plane.index; this.geo.setAttribute('position', plane.getAttribute('position'));
    const mk = () => { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.P = mk(); this.V = mk(); this.C = mk();
    this.geo.setAttribute('aP', this.P); this.geo.setAttribute('aV', this.V); this.geo.setAttribute('aC', this.C);
    this.geo.instanceCount = 0;
    const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 7; this.mesh.userData.noLod = true;
  }

  add(): boolean {
    if (this.n >= this.cap) return false;
    const d = this.d, o = this.n++ * STRIDE, s = SS;
    d[o] = s.x; d[o + 1] = s.y; d[o + 2] = s.z; d[o + 3] = s.vx; d[o + 4] = s.vy; d[o + 5] = s.vz; d[o + 6] = 0; d[o + 7] = s.life;
    d[o + 8] = s.w; d[o + 9] = s.stretch; d[o + 10] = s.r0; d[o + 11] = s.g0; d[o + 12] = s.b0; d[o + 13] = s.r1; d[o + 14] = s.g1; d[o + 15] = s.b1;
    d[o + 16] = s.a; d[o + 17] = s.drag; d[o + 18] = s.grav; d[o + 19] = s.bounce;
    return true;
  }

  step(dt: number) {
    const d = this.d, gy = this.groundY;
    for (let i = this.n - 1; i >= 0; i--) {
      const o = i * STRIDE;
      d[o + 6] += dt;
      if (d[o + 6] >= d[o + 7]) { const last = --this.n; if (i !== last) d.copyWithin(o, last * STRIDE, last * STRIDE + STRIDE); continue; }
      const k = Math.exp(-d[o + 17] * dt);
      d[o + 3] *= k; d[o + 4] = d[o + 4] * k - d[o + 18] * dt; d[o + 5] *= k;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
      if (d[o + 18] > 0 && d[o + 1] < gy) {
        d[o + 1] = gy;
        if (d[o + 19] > 0 && d[o + 4] < -1.5) { d[o + 4] = -d[o + 4] * d[o + 19]; d[o + 3] *= 0.65; d[o + 5] *= 0.65; }
        else { d[o + 4] = 0; d[o + 3] *= 0.8; d[o + 5] *= 0.8; }
      }
    }
    const n = this.n, P = this.P.array as Float32Array, V = this.V.array as Float32Array, C = this.C.array as Float32Array;
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE, w = i * 4, t = d[o + 6] / d[o + 7];
      P[w] = d[o]; P[w + 1] = d[o + 1]; P[w + 2] = d[o + 2]; P[w + 3] = d[o + 8] * (1 - 0.5 * t);
      V[w] = d[o + 3]; V[w + 1] = d[o + 4]; V[w + 2] = d[o + 5]; V[w + 3] = d[o + 9];
      C[w] = d[o + 10] + (d[o + 13] - d[o + 10]) * t; C[w + 1] = d[o + 11] + (d[o + 14] - d[o + 11]) * t; C[w + 2] = d[o + 12] + (d[o + 15] - d[o + 12]) * t;
      C[w + 3] = d[o + 16] * Math.pow(1 - t, 0.6);
    }
    this.geo.instanceCount = n;
    for (const a of [this.P, this.V, this.C]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
  }
}
