import * as THREE from 'three';

/** Flat ground effects: scorch decals + expanding shockwave rings. Two instanced meshes, pooled, zero per-frame allocation. */
const VERT = /* glsl */ `
attribute vec2 aBL; // birth, life
varying vec2 vUv; varying vec2 vBL;
void main(){ vUv = position.xy + 0.5; vBL = aBL; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`;

const SCORCH_FRAG = /* glsl */ `
uniform sampler2D uMap; uniform float uNow;
varying vec2 vUv; varying vec2 vBL;
void main(){
  float age = uNow - vBL.x;
  float fade = 1.0 - smoothstep(vBL.y * 0.55, vBL.y, age);
  float a = texture2D(uMap, vUv).a * 0.9 * fade;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vec3(0.015), a);
}`;

const RING_FRAG = /* glsl */ `
uniform float uNow;
varying vec2 vUv; varying vec2 vBL;
void main(){
  float t = (uNow - vBL.x) / vBL.y;
  if (t < 0.0 || t > 1.0) discard;
  float r = length(vUv - 0.5) * 2.0;
  float rr = 1.0 - pow(1.0 - t, 2.2);
  float w = 0.05 + 0.16 * (1.0 - t);
  float ring = smoothstep(w, 0.0, abs(r - rr * 0.95)) * pow(1.0 - t, 1.4);
  float fill = smoothstep(rr, rr * 0.3, r) * (1.0 - t) * 0.18 * step(r, 1.0);
  float a = ring + fill;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vec3(1.0, 0.72, 0.4) * 3.2, a);
}`;

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _e = new THREE.Euler();

class Pool {
  mesh: THREE.InstancedMesh;
  bl: THREE.InstancedBufferAttribute;
  head = 0;
  constructor(public n: number, mat: THREE.ShaderMaterial, order: number) {
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    this.bl = new THREE.InstancedBufferAttribute(new Float32Array(n * 2).fill(-1e5), 2);
    this.bl.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aBL', this.bl);
    this.mesh = new THREE.InstancedMesh(geo, mat, n);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < n; i++) this.mesh.setMatrixAt(i, _m);
  }
  add(x: number, y: number, z: number, size: number, rot: number, now: number, life: number) {
    const i = this.head++ % this.n;
    _e.set(0, rot, 0); _q.setFromEuler(_e);
    _m.compose(_p.set(x, y, z), _q, _s.set(size, 1, size));
    this.mesh.setMatrixAt(i, _m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.bl.setXY(i, now, life);
    this.bl.needsUpdate = true;
  }
}

export class Ground {
  scorch: Pool;
  rings: Pool;
  private uNow = { value: 0 };
  constructor(scene: THREE.Scene) {
    const tex = new THREE.TextureLoader().load('/assets/particles/kenney-particle-pack/png_transparent/scorch_02.png');
    const sm = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: tex }, uNow: this.uNow }, vertexShader: VERT, fragmentShader: SCORCH_FRAG,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    const rm = new THREE.ShaderMaterial({
      uniforms: { uNow: this.uNow }, vertexShader: VERT, fragmentShader: RING_FRAG,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    });
    this.scorch = new Pool(24, sm, 2);
    this.rings = new Pool(8, rm, 7);
    scene.add(this.scorch.mesh, this.rings.mesh);
  }
  addScorch(x: number, z: number, size: number, now: number) { this.scorch.add(x, 0.035, z, size, Math.random() * 6.28, now, 60); }
  addRing(x: number, z: number, radius: number, now: number, life = 0.6) { this.rings.add(x, 0.06, z, radius * 2, 0, now, life); }
  update(now: number) { this.uNow.value = now; }
}
