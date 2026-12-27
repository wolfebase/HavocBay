import * as THREE from 'three';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** Chunky flying debris: ONE InstancedMesh, ring-buffered, tumbling + bouncing on y=ground, fades by shrinking after `life`. */
const DS = 18; // stride
export class DebrisPool {
  mesh: THREE.InstancedMesh;
  n = 0;
  private d: Float32Array;
  /** called while a piece is airborne & fast: (x,y,z,age) -> lets the director drop a smoke/fire trail */
  trail: ((x: number, y: number, z: number, age: number) => void) | null = null;
  constructor(public cap: number) {
    this.d = new Float32Array(cap * DS);
    const geo = new THREE.BoxGeometry(1, 1, 1);
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0.35 });
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3);
    this.mesh.frustumCulled = false; this.mesh.castShadow = false; this.mesh.receiveShadow = false; this.mesh.count = 0;
    this.mesh.userData.noLod = true;
  }
  add(x: number, y: number, z: number, vx: number, vy: number, vz: number, size: number, color: number, life = 4) {
    let i: number;
    if (this.n < this.cap) i = this.n++; else i = (Math.random() * this.cap) | 0; // overwrite a random one when full
    const d = this.d, o = i * DS;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz;
    d[o + 6] = 0; d[o + 7] = life * rnd(0.8, 1.15);
    d[o + 8] = rnd(0, 6.28); d[o + 9] = rnd(0, 6.28); d[o + 10] = rnd(0, 6.28); // euler
    d[o + 11] = rnd(-9, 9); d[o + 12] = rnd(-9, 9); d[o + 13] = rnd(-9, 9); // spin
    d[o + 14] = size * rnd(0.5, 1.4); d[o + 15] = size * rnd(0.25, 1.0); d[o + 16] = size * rnd(0.4, 1.2);
    _c.setHex(color).multiplyScalar(rnd(0.6, 1.2));
    this.mesh.setColorAt(i, _c);
    d[o + 17] = 0;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
  step(dt: number, gy = 0) {
    const d = this.d;
    for (let i = this.n - 1; i >= 0; i--) {
      const o = i * DS;
      d[o + 6] += dt;
      if (d[o + 6] >= d[o + 7]) {
        const last = --this.n;
        if (i !== last) {
          d.copyWithin(o, last * DS, last * DS + DS);
          this.mesh.getColorAt(last, _c); this.mesh.setColorAt(i, _c);
          if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
        }
        continue;
      }
      if (d[o + 17] === 0) {
        d[o + 4] -= 22 * dt;
        d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
        const h = Math.max(d[o + 14], d[o + 15], d[o + 16]) * 0.4;
        if (d[o + 1] < gy + h) {
          d[o + 1] = gy + h;
          if (d[o + 4] < -2.5) { d[o + 4] *= -0.38; d[o + 3] *= 0.6; d[o + 5] *= 0.6; d[o + 11] *= 0.6; d[o + 12] *= 0.6; d[o + 13] *= 0.6; }
          else { d[o + 4] = 0; d[o + 3] *= 0.7; d[o + 5] *= 0.7; d[o + 11] *= 0.7; d[o + 12] *= 0.7; d[o + 13] *= 0.7; if (Math.abs(d[o + 3]) + Math.abs(d[o + 5]) < 0.25) d[o + 17] = 1; }
        }
        d[o + 8] += d[o + 11] * dt; d[o + 9] += d[o + 12] * dt; d[o + 10] += d[o + 13] * dt;
        if (this.trail && d[o + 6] < 1.6) this.trail(d[o], d[o + 1], d[o + 2], d[o + 6]);
      }
    }
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const o = i * DS, left = d[o + 7] - d[o + 6], sh = left < 0.6 ? left / 0.6 : 1;
      _q.setFromEuler(_e.set(d[o + 8], d[o + 9], d[o + 10]));
      _m.compose(_p.set(d[o], d[o + 1], d[o + 2]), _q, _s.set(d[o + 14] * sh, d[o + 15] * sh, d[o + 16] * sh));
      this.mesh.setMatrixAt(i, _m);
    }
    this.mesh.count = n;
    if (n) this.mesh.instanceMatrix.needsUpdate = true;
  }
}

/** Bullet-hole decals: 64 pooled quads in ONE instanced draw; fade out after ~55 s by shrinking. */
export class HolePool {
  mesh: THREE.InstancedMesh;
  private head = 0; private count = 0;
  private born: Float32Array;
  private store: Float32Array; // x y z nx ny nz size
  private slow = 0;
  constructor(public cap = 64) {
    this.born = new Float32Array(cap).fill(-1e9);
    this.store = new Float32Array(cap * 7);
    const cv = document.createElement('canvas'); cv.width = cv.height = 64;
    const g = cv.getContext('2d')!;
    const grd = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    grd.addColorStop(0, 'rgba(0,0,0,0.95)'); grd.addColorStop(0.28, 'rgba(8,8,8,0.9)'); grd.addColorStop(0.55, 'rgba(30,28,26,0.45)'); grd.addColorStop(1, 'rgba(30,28,26,0)');
    g.fillStyle = grd; g.fillRect(0, 0, 64, 64);
    g.strokeStyle = 'rgba(20,20,20,0.5)'; g.lineWidth = 1.2;
    for (let i = 0; i < 7; i++) { const a = Math.random() * 6.28, r = 12 + Math.random() * 18; g.beginPath(); g.moveTo(32, 32); g.lineTo(32 + Math.cos(a) * r, 32 + Math.sin(a) * r); g.stroke(); }
    const tex = new THREE.CanvasTexture(cv);
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    this.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mat, cap);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 4; this.mesh.userData.noLod = true;
    _m.makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) this.mesh.setMatrixAt(i, _m);
  }
  add(x: number, y: number, z: number, nx: number, ny: number, nz: number, size: number, now: number) {
    const i = this.head; this.head = (this.head + 1) % this.cap; this.count = Math.min(this.cap, this.count + 1);
    this.born[i] = now;
    const s = this.store, o = i * 7; s[o] = x; s[o + 1] = y; s[o + 2] = z; s[o + 3] = nx; s[o + 4] = ny; s[o + 5] = nz; s[o + 6] = size;
    this.place(i, 1);
  }
  private place(i: number, k: number) {
    const s = this.store, o = i * 7;
    _p.set(s[o + 3], s[o + 4], s[o + 5]);
    _q.setFromUnitVectors(_s.set(0, 0, 1), _p);
    _e.set(0, 0, 0); _m.compose(_p.set(s[o] + s[o + 3] * 0.012, s[o + 1] + s[o + 4] * 0.012, s[o + 2] + s[o + 5] * 0.012), _q, _s.set(s[o + 6] * k, s[o + 6] * k, 1));
    this.mesh.setMatrixAt(i, _m); this.mesh.instanceMatrix.needsUpdate = true;
  }
  update(now: number, dt: number) {
    this.slow += dt;
    if (this.slow < 1) return;
    this.slow = 0;
    for (let i = 0; i < this.cap; i++) {
      const age = now - this.born[i];
      if (age > 55 && age < 60.5) this.place(i, Math.max(0.001, 1 - (age - 55) / 5));
      else if (age >= 60.5 && age < 62) { _m.makeScale(0, 0, 0); this.mesh.setMatrixAt(i, _m); this.mesh.instanceMatrix.needsUpdate = true; this.born[i] = -1e9; }
    }
  }
  get live() { return this.count; }
}
