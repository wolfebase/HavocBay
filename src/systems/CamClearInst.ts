import * as THREE from 'three';

/**
 * CamClear for things drawn as instances: lamp posts, signals, trunks and tree tops share one InstancedMesh per kind and city chunk, so the mesh
 * cannot be hidden. Here the ONE instance between camera and car is scaled to nothing and put back a moment later. Whoever saves an instance's matrix must call game.camClear.showAll() first (Destructibles does).
 * Meshes that somebody else rewrites are left alone from then on. Off: ?polecut=0. No allocation while driving.
 */
const HOLD = 0.4, MAXI = 4000, MAXV = 9000;
type IM = THREE.InstancedMesh;
interface Cut { m: IM; at: THREE.InstancedBufferAttribute; i: number; saved: Float32Array; until: number }

export class CamClearInst {
  enabled = (() => { try { return new URLSearchParams(location.search).get('polecut') !== '0'; } catch { return true; } })();
  private all: IM[] = []; private known = new WeakSet<IM>(); private live = new WeakSet<object>(); private near: IM[] = []; private scanT = 0;
  private cuts: Cut[] = []; private pool: Cut[] = [];
  private one = new THREE.Mesh(); private hits: THREE.Intersection[] = []; private c = new THREE.Vector3(); private s = new THREE.Sphere();
  total = 0; last = '';

  /** CamClear walks the scene and hands over what it finds */
  add(m: IM) {
    const g = m.geometry, p = g?.attributes?.position;
    if (this.known.has(m) || !p) return;
    this.known.add(m);
    if (p.count > MAXV || m.instanceMatrix.usage === THREE.DynamicDrawUsage || m.instanceMatrix.count > MAXI) return;
    if (!Array.isArray(m.material) && m.material.depthWrite === false) return;
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingSphere) g.computeBoundingSphere();
    const b = g.boundingBox!; if (Math.max(b.max.x - b.min.x, b.max.z - b.min.z) > 16) return;
    this.all.push(m);
  }

  /** once a second: which of them are around; unloaded ones leave the list */
  scan(dt: number, at: THREE.Vector3, scene: THREE.Object3D) {
    if (!this.enabled || (this.scanT -= dt) > 0) return;
    this.scanT = 1; this.near.length = 0;
    let n = 0;
    for (let i = 0; i < this.all.length; i++) {
      const m = this.all[i];
      let top: THREE.Object3D = m; while (top.parent) top = top.parent;
      if (top !== scene) { this.known.delete(m); continue; }
      this.all[n++] = m;
      if (this.live.has(m.instanceMatrix)) continue;
      if (!m.boundingSphere) m.computeBoundingSphere();
      this.s.copy(m.boundingSphere!).applyMatrix4(m.matrixWorld);
      if (this.s.center.distanceTo(at) < this.s.radius + 70) this.near.push(m);
    }
    this.all.length = n;
  }

  /** a = camera, b = car, rays from CamClear (left / middle / right of the car) */
  check(a: THREE.Vector3, b: THREE.Vector3, D: number, rays: THREE.Raycaster[], now: number, scene: THREE.Object3D) {
    if (!this.enabled) return;
    const ux = (b.x - a.x) / D, uz = (b.z - a.z) / D, one = this.one;
    for (let q = 0; q < this.near.length; q++) {
      const m = this.near[q], g = m.geometry, M = m.instanceMatrix.array as Float32Array, w = m.matrixWorld.elements;
      if (m.count === 0 || m.layers.mask === 0 || this.live.has(m.instanceMatrix) || !shown(m, scene)) continue;
      const own = !(w[0] === 1 && w[5] === 1 && w[10] === 1 && w[12] === 0 && w[13] === 0 && w[14] === 0);
      for (let i = 0; i < m.count; i++) {
        const o = i * 16;
        const s = Math.max(Math.abs(M[o]) + Math.abs(M[o + 1]) + Math.abs(M[o + 2]), Math.abs(M[o + 4]) + Math.abs(M[o + 5]) + Math.abs(M[o + 6]), Math.abs(M[o + 8]) + Math.abs(M[o + 9]) + Math.abs(M[o + 10]));
        if (s === 0) continue;
        this.c.copy(g.boundingSphere!.center);
        one.matrixWorld.fromArray(M, o); if (own) one.matrixWorld.premultiply(m.matrixWorld);
        this.c.applyMatrix4(one.matrixWorld);
        const r = g.boundingSphere!.radius * s + 1.2, dx = this.c.x - a.x, dz = this.c.z - a.z, t = Math.max(0, Math.min(D, dx * ux + dz * uz));
        if ((dx - ux * t) ** 2 + (dz - uz * t) ** 2 > r * r) continue;
        one.geometry = g; one.material = m.material; this.hits.length = 0;
        for (let k = 0; k < rays.length && !this.hits.length; k++) one.raycast(rays[k], this.hits);
        if (this.hits.length) this.cut(m, i, now);
      }
    }
    // those already gone: still in the way? then a little longer
    for (const c of this.cuts) {
      if (c.at.array[c.i * 16] !== 0 || c.at.array[c.i * 16 + 5] !== 0) continue;
      one.geometry = c.m.geometry; one.material = c.m.material; one.matrixWorld.fromArray(c.saved).premultiply(c.m.matrixWorld); this.hits.length = 0;
      for (let k = 0; k < rays.length && !this.hits.length; k++) one.raycast(rays[k], this.hits);
      if (this.hits.length) c.until = now + HOLD;
    }
  }

  private cut(m: IM, i: number, now: number) {
    for (const q of this.cuts) if (q.at === m.instanceMatrix && q.i === i) { this.live.add(q.at); return; } // hidden, yet there again: its owner writes it
    const at = m.instanceMatrix, A = at.array as Float32Array, o = i * 16, c = this.pool.pop() ?? { m, at, i, saved: new Float32Array(16), until: 0 };
    c.m = m; c.at = at; c.i = i; c.until = now + HOLD;
    for (let k = 0; k < 16; k++) { c.saved[k] = A[o + k]; if (k < 12) A[o + k] = 0; } // the place stays: bounds do not move
    at.needsUpdate = true; // no update range: a second writer in the same frame without one would be lost
    this.cuts.push(c); this.total++; this.last = m.name || m.parent?.name || '';
  }

  release(now: number) {
    let n = 0;
    for (let q = 0; q < this.cuts.length; q++) {
      const c = this.cuts[q], A = c.at.array as Float32Array, o = c.i * 16;
      let mine = true; for (let k = 0; k < 12 && mine; k++) mine = A[o + k] === 0;
      if (mine && now < c.until) { this.cuts[n++] = c; continue; }
      if (mine) { A.set(c.saved, o); c.at.needsUpdate = true; }
      else this.live.add(c.at); // its owner writes it: never again
      this.pool.push(c);
    }
    this.cuts.length = n;
  }
  get hidden() { return this.cuts.length; }
  get indexed() { return this.all.length; }
}
function shown(m: THREE.Object3D, scene: THREE.Object3D) { let o: THREE.Object3D | null = m; for (; o && o !== scene; o = o.parent) if (!o.visible) return false; return o === scene; }
