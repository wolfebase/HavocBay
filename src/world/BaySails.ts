/**
 * BaySails - a quiet bay with life on it: five sailing boats on wide loops (off the beach, off the east shore, one far out past the
 * liner) and a handful of gulls that wheel over the fishing boat by the pier. The loops keep clear of the ferry, the liner, the casino
 * boat, the tours and the fishing boats (checked against every route: 12 to 45 m). Three draw calls, nothing to press, phones leave it out.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Assets } from '../render/Assets';
import { seaHeightAt } from '../render/Ocean';
import { SEA } from './Layout';
import { IS_MOBILE } from '../core/Tier';

const KIT = 'assets/vehicles/kenney-watercraft-kit/';
const SCALE = 2.4; // 9 m hull, 11 m mast
const FAR = 1300;
const GULLS = 9;
/** loop centre, radii, speed (m/s), start angle, hull a or b */
const LOOPS: [number, number, number, number, number, number, 0 | 1][] = [
  [-60, 716, 130, 48, 3.1, 0.6, 0], [-60, 716, 130, 48, 3.1, 3.5, 1],
  [600, 845, 120, 40, 3.4, 1.2, 1], [600, 845, 120, 40, 3.4, 4.4, 0],
  [420, 1110, 130, 50, 3.8, 2.0, 0],
];

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _p = new THREE.Vector3(), _s = new THREE.Vector3();

export class BaySails implements System {
  static anchor = { x: 200, z: 850, r: 700 };
  private group = new THREE.Group();
  private hulls: (THREE.InstancedMesh | null)[] = [null, null];
  private geos: THREE.BufferGeometry[] = [];
  private gulls: THREE.InstancedMesh;
  private ang = LOOPS.map((l) => l[5]);
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).baySails = this;
    this.group.name = 'bay-sails';
    // a gull from above is a shallow V: the wings beat by squeezing the V up and down
    const wing = (s: number) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(s > 0
      ? [0, 0, 0.28, 0, 0, -0.22, 0.95, 0.3, -0.12] : [0, 0, 0.28, -0.95, 0.3, -0.12, 0, 0, -0.22], 3));
    const body = new THREE.ConeGeometry(0.11, 0.85, 5).rotateX(Math.PI / 2).toNonIndexed();
    body.deleteAttribute('uv'); body.deleteAttribute('normal');
    const g = mergeGeometries([wing(1), wing(-1), body])!; g.computeVertexNormals(); this.geos.push(g);
    this.gulls = new THREE.InstancedMesh(g, mats.std({ color: 0xf4f6f7, roughness: 0.9, side: THREE.DoubleSide }), GULLS);
    this.gulls.name = 'bay-sails-gulls'; this.gulls.frustumCulled = false; this.gulls.castShadow = false;
    this.group.add(this.gulls);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    if (!IS_MOBILE) { void this.load(0, 'boat-sail-a.glb'); void this.load(1, 'boat-sail-b.glb'); }
  }

  private async load(i: number, file: string) {
    try {
      const { scene } = await Assets.clone(KIT + file);
      if (this.disposed) return;
      scene.updateMatrixWorld(true);
      const parts: THREE.BufferGeometry[] = []; let mat: THREE.Material | null = null;
      scene.traverse((o) => {
        const m = o as THREE.Mesh; if (!m.isMesh) return;
        mat ??= Array.isArray(m.material) ? m.material[0] : m.material;
        const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
        for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
        parts.push(g);
      });
      const geo = parts.length ? mergeGeometries(parts) : null;
      for (const p of parts) p.dispose();
      if (!geo || !mat) return;
      geo.scale(SCALE, SCALE, SCALE).translate(0, -0.35 * SCALE, 0);
      this.geos.push(geo);
      const im = new THREE.InstancedMesh(geo, mat, LOOPS.filter((l) => l[6] === i).length);
      im.name = 'bay-sails-' + 'ab'[i]; im.frustumCulled = false; im.castShadow = true;
      this.hulls[i] = im; this.group.add(im);
    } catch (e) { console.warn('[BaySails] ' + file, e); }
  }

  debug() { return { active: true, visible: this.visible, boats: LOOPS.length, hulls: this.hulls.filter(Boolean).length }; }

  update(dt: number) {
    const c = this.game.gfx.camera.position, tod = this.game.gfx.timeOfDay;
    this.visible = !IS_MOBILE && tod > 5.5 && tod < 21 && Math.hypot(c.x - 200, c.z - 850) < FAR;
    if (this.group.visible !== this.visible) this.group.visible = this.visible;
    if (!this.visible) return;
    const t = this.game.time;
    let na = 0, nb = 0;
    for (let i = 0; i < LOOPS.length; i++) {
      const [cx, cz, rx, rz, v, , kind] = LOOPS[i], a = this.ang[i], dx = -Math.sin(a) * rx, dz = Math.cos(a) * rz;
      this.ang[i] = (a + (v * dt) / Math.hypot(dx, dz)) % (Math.PI * 2);
      const n = kind ? nb++ : na++, im = this.hulls[kind];
      if (!im) continue;
      const x = cx + Math.cos(a) * rx, z = cz + Math.sin(a) * rz, yaw = Math.atan2(dx, dz);
      // the wind blows onto the beach (-z): a boat across it leans over, one before it stands upright
      _e.set(Math.sin(t * 0.8 + i) * 0.025, yaw, -0.17 * Math.sin(yaw) + Math.sin(t * 0.6 + i * 2) * 0.03);
      _m.compose(_p.set(x, SEA + seaHeightAt(x, z), z), _q.setFromEuler(_e), _s.set(1, 1, 1));
      im.setMatrixAt(n, _m);
    }
    for (const im of this.hulls) if (im) im.instanceMatrix.needsUpdate = true;
    this.fly(t);
  }

  /** gulls circle over the stern of the fishing boat nearest the pier */
  private fly(t: number) {
    const boat = (this.game as any).ferries?.fish?.[0]?.group?.position as THREE.Vector3 | undefined;
    this.gulls.visible = !!boat;
    if (!boat) return;
    for (let i = 0; i < GULLS; i++) {
      const w = 0.45 + (i % 4) * 0.09, a = t * w + i * 2.4, r = 4.5 + (i % 3) * 2.6;
      _e.set(0, -a, 0.35);
      const glide = Math.sin(t * 0.5 + i * 1.7) > 0.2, beat = glide ? 0.7 : Math.sin(t * 9 + i * 2);
      _m.compose(_p.set(boat.x + Math.cos(a) * r, SEA + 5.5 + (i % 5) * 1.3 + Math.sin(t * 0.7 + i) * 0.8, boat.z + Math.sin(a) * r), _q.setFromEuler(_e), _s.set(1, beat, 1));
      this.gulls.setMatrixAt(i, _m);
    }
    this.gulls.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.gulls.dispose(); for (const im of this.hulls) im?.dispose();
    if ((this.game as any).baySails === this) delete (this.game as any).baySails;
  }
}
