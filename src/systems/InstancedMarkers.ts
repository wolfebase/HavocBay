import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Draw-call diet for floating collectibles / rings / beacons.
 * A system keeps building its markers exactly as before (Group + Mesh, own spin/bob/visibility/material tweaks) and then calls
 * `markers(game).adopt(mesh)`. The marker mesh is moved to an unrendered layer and mirrored into ONE shared BatchedMesh per
 * material kind (opaque "lit-look" / additive glow): world matrix + colour are copied each frame, only for markers that are
 * visible (whole parent chain) and within RANGE of the camera; everything else is hidden. So all adopted markers cost 2 draws,
 * the owning systems' gameplay code does not change, and `mesh.visible` / group.visible / material.opacity / colour keep working.
 *   opaque pool  : colour = emissive*emissiveIntensity (+ a little base colour)  -> unlit "glowing" icon
 *   additive pool: colour = colour * opacity (additive blending makes that identical to the source material)
 */
const RANGE = 150, HIDE_LAYER = 30;
const GEO_KEYED = new Set(['RingGeometry', 'CircleGeometry', 'CylinderGeometry', 'BoxGeometry', 'SphereGeometry', 'OctahedronGeometry', 'TorusGeometry', 'IcosahedronGeometry', 'ConeGeometry']);

// last matrix + colour written to the batch: BatchedMesh.setMatrixAt / setColorAt flag the WHOLE matrices / colours texture for
// re-upload, so writing unchanged values every frame re-uploaded both textures every frame (and allocated per upload on WebKit)
interface Entry { mesh: THREE.Mesh; pool: Pool; id: number; shown: boolean; fresh: boolean; det: number; mw?: Float32Array; col?: Float32Array }

class Pool {
  bm: THREE.BatchedMesh;
  private geos = new Map<string, number>();
  constructor(scene: THREE.Scene, mat: THREE.Material, name: string, order: number) {
    this.bm = new THREE.BatchedMesh(1500, 40000, 120000, mat);
    this.bm.name = name; this.bm.frustumCulled = false; this.bm.renderOrder = order;
    this.bm.userData.noLod = true; this.bm.raycast = () => {};
    scene.add(this.bm);
  }
  geoId(geo: THREE.BufferGeometry): number {
    const p = (geo as any).parameters as Record<string, number> | undefined;
    let key = geo.uuid;
    if (p && GEO_KEYED.has(geo.type)) {
      geo.computeBoundingBox();
      const bb = geo.boundingBox!;
      const flatOk = (geo.type !== 'RingGeometry' && geo.type !== 'CircleGeometry') || (bb.max.z - bb.min.z < 1e-6 && bb.max.y - bb.min.y > 0.01);
      if (flatOk) key = geo.type + JSON.stringify(p);
    }
    let id = this.geos.get(key);
    if (id !== undefined) return id;
    // normalise to indexed position/normal/uv so BatchedMesh accepts it
    const src = geo;
    const pos = src.getAttribute('position') as THREE.BufferAttribute;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', pos.clone());
    const nrm = src.getAttribute('normal');
    if (nrm) g.setAttribute('normal', nrm.clone()); else { g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.count * 3), 3)); }
    const uv = src.getAttribute('uv');
    g.setAttribute('uv', uv ? uv.clone() : new THREE.Float32BufferAttribute(new Float32Array(pos.count * 2), 2));
    if (src.index) g.setIndex(src.index.clone());
    else { const ix = new Uint32Array(pos.count); for (let i = 0; i < ix.length; i++) ix[i] = i; g.setIndex(new THREE.BufferAttribute(ix, 1)); }
    if (!nrm) g.computeVertexNormals();
    id = this.bm.addGeometry(g);
    this.geos.set(key, id);
    return id;
  }
}

export class InstancedMarkers implements System {
  private lit: Pool;
  private add: Pool;
  private entries: Entry[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private _cam = new THREE.Vector3();
  private broken = false;

  constructor(private game: Game) {
    (game as any).markers = this;
    const scene = game.gfx.scene;
    this.lit = new Pool(scene, new THREE.MeshBasicMaterial({ name: 'markers-lit-mat' }), 'markers-lit', 0);
    this.add = new Pool(scene, new THREE.MeshBasicMaterial({ name: 'markers-glow-mat', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), 'markers-glow', 2);
    game.systems.push(this);
  }

  /** mirror `mesh` into the shared batches; returns false (mesh stays a normal mesh) if it can't be adopted */
  adopt(mesh: THREE.Mesh): boolean {
    if (this.broken) return false;
    try {
      const mat = mesh.material as THREE.Material & { blending?: number };
      if (Array.isArray(mat) || !(mesh.geometry as THREE.BufferGeometry).getAttribute('position')) return false;
      const pool = mat.blending === THREE.AdditiveBlending ? this.add : this.lit;
      const gid = pool.geoId(mesh.geometry);
      const id = pool.bm.addInstance(gid);
      pool.bm.setVisibleAt(id, false);
      mesh.layers.set(HIDE_LAYER);
      this.entries.push({ mesh, pool, id, shown: false, fresh: true, det: 0 });
      return true;
    } catch (e) { console.warn('[markers] adopt failed, leaving mesh as-is', e); return false; }
  }

  update(dt: number) {
    const g = this.game, scene = g.gfx.scene, cam = this._cam.copy(g.gfx.camera.position), r2 = RANGE * RANGE;
    const es = this.entries;
    for (let i = es.length - 1; i >= 0; i--) {
      const e = es[i], m = e.mesh;
      let vis = true, att = false;
      for (let o: THREE.Object3D | null = m; o; o = o.parent) { if (!o.visible) vis = false; if (o === scene) { att = true; break; } }
      if (!att) {
        // removed from the scene (expired drop etc.): free the slot after a short grace
        if (e.shown) { e.pool.bm.setVisibleAt(e.id, false); e.shown = false; }
        if ((e.det += dt) > 2) { e.pool.bm.deleteInstance(e.id); es[i] = es[es.length - 1]; es.pop(); }
        continue;
      }
      e.det = 0;
      if (vis) {
        if (e.fresh) { m.updateWorldMatrix(true, false); e.fresh = false; }
        const w = m.matrixWorld.elements, dx = w[12] - cam.x, dy = w[13] - cam.y, dz = w[14] - cam.z;
        if (dx * dx + dy * dy + dz * dz < r2) {
          const bm = e.pool.bm, mat = m.material as any, c = this._c;
          const mw = e.mw ?? (e.mw = new Float32Array(16).fill(NaN));
          let same = true;
          for (let k = 0; k < 16; k++) if (mw[k] !== Math.fround(w[k])) { same = false; break; }
          if (!same) { bm.setMatrixAt(e.id, m.matrixWorld); for (let k = 0; k < 16; k++) mw[k] = w[k]; }
          if (e.pool === this.add) c.copy(mat.color).multiplyScalar(mat.opacity ?? 1);
          else if (mat.emissiveIntensity > 0 && mat.emissive) { c.copy(mat.emissive).multiplyScalar(mat.emissiveIntensity); c.r += mat.color.r * 0.25; c.g += mat.color.g * 0.25; c.b += mat.color.b * 0.25; }
          else c.copy(mat.color);
          const col = e.col ?? (e.col = new Float32Array(3).fill(NaN));
          if (col[0] !== Math.fround(c.r) || col[1] !== Math.fround(c.g) || col[2] !== Math.fround(c.b)) { bm.setColorAt(e.id, c); col[0] = c.r; col[1] = c.g; col[2] = c.b; }
          if (!e.shown) { bm.setVisibleAt(e.id, true); e.shown = true; }
          continue;
        }
      }
      if (e.shown) { e.pool.bm.setVisibleAt(e.id, false); e.shown = false; }
    }
  }
}

/** the shared marker batcher for this game (created on first use) */
export function markers(game: Game): InstancedMarkers {
  return ((game as any).markers as InstancedMarkers) ?? new InstancedMarkers(game);
}
