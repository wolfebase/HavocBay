import type * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * Cheap distance LOD for pedestrians and small primitive meshes (vehicles: src/systems/VehicleLod.ts, the only owner).
 * (Cascaded shadows multiply every shadow-casting mesh by the cascade count.)
 */
export class Lod implements System {
  private frame = 0;
  private pass = 0;
  private cache = new WeakMap<THREE.Object3D, { meshes: THREE.Object3D[]; count: number; shadow: boolean }>();
  static HIDE_DIST = 260;

  constructor(private game: Game) {}

  private apply(obj: THREE.Object3D, wantShadow: boolean, visible: boolean) {
    obj.visible = visible;
    let c = this.cache.get(obj);
    let n = c ? c.count : -1;
    if (!c || ((this.pass + (c.count & 7) + (obj.id & 7)) & 7) === 0) { n = 0; obj.traverse(() => n++); }
    if (!c || c.count !== n) {
      const meshes: THREE.Object3D[] = [];
      obj.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o); });
      c = { meshes, count: n, shadow: !wantShadow };
      this.cache.set(obj, c);
    }
    if (c.shadow !== wantShadow) { c.shadow = wantShadow; for (const m of c.meshes) m.castShadow = wantShadow; }
  }

  /** Small primitive meshes (bike parts, light boxes, pickup rings…): far ones go to a hidden layer, only near ones cast shadows. */
  private static PRIMS = new Set(['BoxGeometry', 'CylinderGeometry', 'RingGeometry', 'OctahedronGeometry', 'SphereGeometry', 'CircleGeometry', 'TorusGeometry', 'PlaneGeometry', 'ConeGeometry', 'CapsuleGeometry']);
  private prims: THREE.Mesh[] = [];
  private primScan = 0;
  private primI = 0;
  private cullPrims() {
    const g = this.game, cam = g.gfx.camera.position;
    if (--this.primScan <= 0) {
      this.primScan = 20; // rescan the scene every ~2 s
      this.prims.length = 0;
      const city = (g as any).city?.group;
      const walk = (o: THREE.Object3D) => {
        if (o === city || (o as any).isInstancedMesh || o.userData.noLod) return;
        const m = o as THREE.Mesh;
        if (m.isMesh && Lod.PRIMS.has((m.geometry as any)?.type)) {
          if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
          const e = m.matrixWorld.elements;
          const sc = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
          if (m.userData.lodFar === true) this.prims.push(m);
          else if ((m.geometry.boundingSphere?.radius ?? 99) * sc < 5 && m.layers.mask === 1) this.prims.push(m);
        }
        for (const c of o.children) walk(c);
      };
      walk(g.gfx.scene);
    }
    const n = this.prims.length;
    for (let k = 0; k < n; k++) {
      const m = this.prims[k], e = m.matrixWorld.elements;
      const dx = e[12] - cam.x, dy = e[13] - cam.y, dz = e[14] - cam.z, d2 = dx * dx + dy * dy + dz * dz;
      const far = d2 > 150 * 150;
      if (far !== (m.userData.lodFar === true)) { m.userData.lodFar = far; if (far) { m.userData.lodMask = m.layers.mask; m.layers.set(31); } else if (m.userData.lodMask !== undefined) m.layers.mask = m.userData.lodMask; }
      if (m.userData.lodCast === undefined) m.userData.lodCast = m.castShadow;
      if (m.userData.lodCast) m.castShadow = d2 < 45 * 45;
    }
  }

  update() {
    if (this.frame++ % 6) return;
    this.pass++;
    this.cullPrims();
    const cam = this.game.gfx.camera.position;
    // Pedestrians: multi-mesh skinned characters are expensive in every shadow cascade.
    const peds = (this.game as any).pedestrians?.peds as { position: THREE.Vector3; model?: { object?: THREE.Object3D } }[] | undefined;
    if (peds) for (const p of peds) {
      const obj = p.model?.object;
      if (!obj) continue;
      const d = p.position.distanceTo(cam);
      this.apply(obj, d < 28, d < 190);
    }
  }
}
