import * as THREE from 'three';

const N = 4000; // ring-buffer segments
const FADE = 40;

const VERT = /* glsl */ `
attribute vec3 aInfo; // birth, intensity, side
varying vec3 vInfo;
void main(){ vInfo = aInfo; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG = /* glsl */ `
uniform float uNow; varying vec3 vInfo;
void main(){
  float age = uNow - vInfo.x;
  float a = vInfo.y * 0.6 * (1.0 - smoothstep(${(FADE * 0.35).toFixed(1)}, ${FADE.toFixed(1)}, age)) * (1.0 - smoothstep(0.55, 1.0, abs(vInfo.z)));
  if (a < 0.004) discard;
  gl_FragColor = vec4(0.012, 0.012, 0.014, a);
}`;

export interface Track { has: number; cx: number; cz: number; lx: number; lz: number; rx: number; rz: number; y: number; }
export const newTrack = (): Track => ({ has: 0, cx: 0, cz: 0, lx: 0, lz: 0, rx: 0, rz: 0, y: 0 });

/** One draw call, ring-buffered quad strips of tyre marks laid on the road. */
export class SkidMarks {
  mesh: THREE.Mesh;
  private pos: THREE.BufferAttribute;
  private info: THREE.BufferAttribute;
  private head = 0;
  private dMin = -1; private dMax = -1;
  private uNow = { value: 0 };
  y = 0.04;
  halfWidth = 0.15;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array(N * 12), 3).setUsage(THREE.DynamicDrawUsage);
    const inf = new Float32Array(N * 12);
    for (let i = 0; i < N * 4; i++) inf[i * 3] = -1e5;
    this.info = new THREE.BufferAttribute(inf, 3).setUsage(THREE.DynamicDrawUsage);
    const idx = new Uint16Array(N * 6);
    for (let i = 0; i < N; i++) { const b = i * 4; idx.set([b, b + 1, b + 2, b + 1, b + 3, b + 2], i * 6); }
    geo.setAttribute('position', this.pos); geo.setAttribute('aInfo', this.info); geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uNow: this.uNow }, vertexShader: VERT, fragmentShader: FRAG,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    scene.add(this.mesh);
  }

  /** Extend a wheel's track to (x,z); y = height of the road there (hill roads, bridges). */
  mark(t: Track, x: number, z: number, intensity: number, now: number, y = this.y) {
    if (t.has === 0) { t.cx = x; t.cz = z; t.y = y; t.has = 1; return; }
    const dx = x - t.cx, dz = z - t.cz, len = Math.hypot(dx, dz);
    if (len < 0.35) return;
    if (len > 6) { t.cx = x; t.cz = z; t.y = y; t.has = 1; return; } // teleport / respawn
    const px = -dz / len * this.halfWidth, pz = dx / len * this.halfWidth;
    if (t.has === 1) { t.lx = t.cx - px; t.lz = t.cz - pz; t.rx = t.cx + px; t.rz = t.cz + pz; t.has = 2; }
    const clx = x - px, clz = z - pz, crx = x + px, crz = z + pz;
    this.quad(t.lx, t.lz, t.rx, t.rz, clx, clz, crx, crz, intensity, now, t.y, y);
    t.lx = clx; t.lz = clz; t.rx = crx; t.rz = crz; t.cx = x; t.cz = z; t.y = y;
  }
  lift(t: Track) { t.has = 0; }

  private quad(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number, k: number, now: number, y0: number, y1: number) {
    const i = this.head; this.head = (this.head + 1) % N;
    const p = this.pos.array as Float32Array, f = this.info.array as Float32Array, o = i * 12;
    p[o] = ax; p[o + 1] = y0; p[o + 2] = az; p[o + 3] = bx; p[o + 4] = y0; p[o + 5] = bz;
    p[o + 6] = cx; p[o + 7] = y1; p[o + 8] = cz; p[o + 9] = dx; p[o + 10] = y1; p[o + 11] = dz;
    for (let v = 0; v < 4; v++) { f[o + v * 3] = now; f[o + v * 3 + 1] = k; f[o + v * 3 + 2] = v & 1 ? 1 : -1; }
    if (this.dMin < 0) { this.dMin = this.dMax = i; } else { if (i < this.dMin) this.dMin = i; if (i > this.dMax) this.dMax = i; }
  }

  update(now: number) {
    this.uNow.value = now;
    if (this.dMin < 0) return;
    for (const a of [this.pos, this.info]) { a.clearUpdateRanges(); a.addUpdateRange(this.dMin * 12, (this.dMax - this.dMin + 1) * 12); a.needsUpdate = true; }
    this.dMin = this.dMax = -1;
  }
}
