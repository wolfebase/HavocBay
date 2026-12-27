import * as THREE from 'three';
import type { Game } from '../core/Game';
import { inst } from '../render/SharedInst';

/** city, traffic, people and sky are known: only what features have put there is of interest */
const KNOWN = { test: (n: string) => /^batch:|@-?\d+,-?\d+$|^(beach-life|street-|CityCaretaker|TourBuses)|Traffic|Fleet|Pedestrian|Crowd|TreeSway|signal|tree-|trees|palm-|skyline|facade|terrain|cloud|^(City|Sky|Water|Ocean|Sea|Weather|Roads?|Ground)\b|^(road|water|sea|sky|ground|building|rain|snow|fog)\b/.test(n) };

/**
 * Who has put that there? Everything that a picture shows (or that stands near `spot`), with the feature that owns it, its colour, size and
 * place, nearest first. For the runtime log, once at the start of a scene and behind the still: it walks through the whole scene graph.
 */
export function whatIsSeen(game: Game, owner: (o: THREE.Object3D) => string, view: { eye: THREE.Vector3; look: THREE.Vector3; fov: number; near: number; far: number }, spot?: { x: number; z: number; r: number }): string[] {
  const cam = new THREE.PerspectiveCamera(view.fov, game.gfx.camera.aspect, 0.5, view.far), F = new THREE.Frustum(), v = new THREE.Vector3(), m4 = new THREE.Matrix4(), k = new THREE.Color(), kv = new THREE.Color(), size = new THREE.Vector3(), box = new THREE.Box3();
  cam.position.copy(view.eye); cam.lookAt(view.look); cam.updateMatrixWorld(); F.setFromProjectionMatrix(m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
  const cars = new Set<THREE.Object3D>(game.vehicles.map((c) => c.mesh)), rows = new Map<string, { d: number; s: string; n: number }>();
  const wanted = (p: THREE.Vector3) => (spot ? Math.hypot(p.x - spot.x, p.z - spot.z) < spot.r && p.y > 0.4 && p.y < 12 : false) || (p.y > (view.far > 100 ? -0.6 : 0.4) /* what floats lies at 0 */ && p.distanceTo(view.eye) > view.near && F.containsPoint(p));
  /** the first corner (or the middle of a small thing) that is wanted; -1 = none */
  const find = (g: THREE.BufferGeometry, m: THREE.Matrix4): number => {
    const a = g.attributes.position; if (!a || a.count > 80000) return -1; if (!g.boundingSphere) g.computeBoundingSphere();
    const r = g.boundingSphere!.radius * m.getMaxScaleOnAxis(); if (!(r > 0.4) || r > 900) return -1;
    if (r < 12) return wanted(v.copy(g.boundingSphere!.center).applyMatrix4(m)) ? 0 : -1;
    for (let i = 0; i < a.count; i += 5) if (wanted(v.fromBufferAttribute(a, i).applyMatrix4(m))) return i;
    return -1;
  };
  const put = (name: string, what: string, g: THREE.BufferGeometry, m: THREE.Matrix4, i: number, mat: THREE.MeshStandardMaterial | undefined, tint?: THREE.Color) => {
    if (KNOWN.test(name) || KNOWN.test(what)) return;
    k.copy(mat?.color ?? kv.set(0xffffff)); if (tint) k.multiply(tint); const c = g.attributes.color; if (c) k.multiply(kv.setRGB(c.getX(i), c.getY(i), c.getZ(i)));
    if (!g.boundingBox) g.computeBoundingBox(); box.copy(g.boundingBox!).applyMatrix4(m).getSize(size);
    const id = `${name} ${what} #${k.getHexString()}`, d = v.distanceTo(view.eye), q = rows.get(id);
    if (q) q.n++; if (q && q.d <= d) return;
    rows.set(id, { d, n: q?.n ?? 1, s: `${id} ${size.x.toFixed(1)}x${size.y.toFixed(1)}x${size.z.toFixed(1)} at ${v.x.toFixed(0)},${v.y.toFixed(1)},${v.z.toFixed(0)}` });
  };
  const first = (m: THREE.Material | THREE.Material[]) => (Array.isArray(m) ? m[0] : m) as THREE.MeshStandardMaterial | undefined;
  const walk = (o: THREE.Object3D) => {
    if (!o.visible || cars.has(o) || /^shared-inst/.test(o.name)) return; const m = o as THREE.InstancedMesh & { isBatchedMesh?: boolean; isSkinnedMesh?: boolean };
    if (m.isMesh && !m.isBatchedMesh && !m.isSkinnedMesh && m.layers.test(game.gfx.camera.layers) && first(m.material)?.visible) {
      const what = o.name || o.parent?.name || m.geometry.type;
      if (m.isInstancedMesh) for (let i = 0; i < m.count; i++) { m.getMatrixAt(i, m4); m4.premultiply(m.matrixWorld); const j = find(m.geometry, m4); if (j >= 0) put(owner(o), what, m.geometry, m4, j, first(m.material), m.instanceColor ? new THREE.Color().fromBufferAttribute(m.instanceColor, i) : undefined); }
      else { const j = find(m.geometry, m.matrixWorld); if (j >= 0) put(owner(o), what, m.geometry, m.matrixWorld, j, first(m.material)); }
    }
    for (const c of o.children) walk(c);
  };
  walk(game.gfx.scene);
  // props and markers drawn together for all features: each one knows whose it is
  for (const kind of ((inst as any).kinds as Map<unknown, any>).values()) for (const h of kind.recs) {
    if (!h.visible || h.parked || h.removed) continue; let on = !!h.owner; for (let p = h.owner; p; p = p.parent) if (!p.visible) on = false; if (!on) continue;
    m4.fromArray(h.m); const j = find(kind.geo, m4); if (j >= 0) put(owner(h.owner), `shared ${kind.name}`, kind.geo, m4, j, first(kind.mat), new THREE.Color(h.r, h.g, h.b));
  }
  return [...rows.values()].sort((a, b) => a.d - b.d).slice(0, 70).map((r) => `${Math.round(r.d)} m ${r.s}${r.n > 1 ? ` (${r.n})` : ''}`);
}

/** large flat sheets that glow or can be seen through (over 6 m wide, over 2.5 m deep or high, higher than 2.5 m above the ground) around a place: owner, colour, size, place. Behind a still only */
export function bigSheets(game: Game, owner: (o: THREE.Object3D) => string, at: THREE.Vector3, r: number): string[] {
  const out = new Set<string>(), box = new THREE.Box3(), s = new THREE.Vector3(), c = new THREE.Vector3(), m4 = new THREE.Matrix4(), k = new THREE.Color(), cars = new Set<THREE.Object3D>(game.vehicles.map((v) => v.mesh));
  const test = (g: THREE.BufferGeometry, m: THREE.Matrix4, mat: THREE.MeshStandardMaterial, who: THREE.Object3D, what: string, tint?: THREE.Color) => {
    if (!g.attributes.position) return; if (!g.boundingBox) g.computeBoundingBox(); const e = m.elements;
    g.boundingBox!.getSize(s).multiply(c.set(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]))); // its own size, however it is turned
    const d = [s.x, s.y, s.z].sort((a, b) => b - a); if (!(d[0] > 6 && d[1] > 2.5 && d[2] < 0.8) || d[0] > 80) return;
    box.copy(g.boundingBox!).applyMatrix4(m).getCenter(c); if (Math.hypot(c.x - at.x, c.z - at.z) > r || box.max.y < 2.5 || c.y > 60) return;
    const n = owner(who); if (KNOWN.test(n) || KNOWN.test(what)) return;
    k.copy(mat.color ?? k.set(0xffffff)); if (tint) k.multiply(tint);
    out.add(`${n} ${what} #${k.getHexString()} opacity ${mat.transparent ? mat.opacity.toFixed(2) : 1} ${d.map((x) => x.toFixed(1)).join('x')} at ${c.x.toFixed(0)},${c.y.toFixed(1)},${c.z.toFixed(0)}`);
  };
  const walk = (o: THREE.Object3D) => {
    if (!o.visible || cars.has(o) || /^shared-inst/.test(o.name)) return; const m = o as THREE.InstancedMesh & { isBatchedMesh?: boolean; isSkinnedMesh?: boolean };
    if (m.isMesh && !m.isBatchedMesh && !m.isSkinnedMesh && m.layers.test(game.gfx.camera.layers)) {
      const mat = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial, what = o.name || o.parent?.name || m.geometry.type;
      if (mat?.visible && (mat.transparent || (mat as any).isMeshBasicMaterial || mat.emissive?.getHex())) {
        if (m.isInstancedMesh) for (let i = 0; i < m.count; i++) { m.getMatrixAt(i, m4); test(m.geometry, m4.premultiply(m.matrixWorld), mat, o, what, m.instanceColor ? new THREE.Color().fromBufferAttribute(m.instanceColor, i) : undefined); }
        else test(m.geometry, m.matrixWorld, mat, o, what);
      }
    }
    for (const q of o.children) walk(q);
  };
  walk(game.gfx.scene);
  for (const kind of ((inst as any).kinds as Map<unknown, any>).values()) for (const h of kind.recs) {
    if (!h.visible || h.parked || h.removed) continue; let on = !!h.owner; for (let p = h.owner; p; p = p.parent) if (!p.visible) on = false;
    if (on) test(kind.geo, m4.fromArray(h.m), (Array.isArray(kind.mat) ? kind.mat[0] : kind.mat), h.owner, `shared ${kind.name}`, new THREE.Color(h.r, h.g, h.b));
  }
  return [...out];
}
