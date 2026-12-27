/**
 * S29 — showroom models. Twelve cars parked along the x=82 avenue (bodies of entities/HeroCars.ts; with `?herocars=0` the Kenney Car Kit GLBs,
 * merged to one vertex-coloured geometry per kind so each kind is a single InstancedMesh, wheels
 * kept as one shared instanced cylinder set that steers when the player passes within 6 m), 40
 * street trees on the four empty corner plots (Kenney Nature Kit) and 8 benches / shelters (Kenney
 * Furniture Kit + procedural shelters). Every GLB is loaded once through Assets.clone() and merged;
 * if a file fails, a procedural fallback of the same kind takes its place. Night headlights are
 * one InstancedMesh of additive cones. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Assets } from '../render/Assets';
import { fleetCar, fleetWheel } from '../entities/HeroCars';
import { IS_MOBILE } from '../core/Tier';
import { treeArt } from './TreeInst';

interface Inst { x: number; y: number; z: number; yaw: number; scale: number }
interface Kind { name: string; url: string; paint: number; axis: 'y' | 'xz'; target: number; mesh: THREE.InstancedMesh | null; places: Inst[]; wheelPos?: [number, number, number][];
  /** a tree from TreeInst.ts */ art?: THREE.Material;
  /** a body from HeroCars.ts */ fit?: NonNullable<ReturnType<typeof fleetCar>> }
const CORNERS: [number, number][] = [[-41, -41], [-123, -41], [41, 41], [205, -41]];

function part(g: THREE.BufferGeometry, x: number, y: number, z: number, yaw: number, color: number, sy = 1): THREE.BufferGeometry {
  const gg = g.index ? g.toNonIndexed() : g;
  if (gg !== g) g.dispose();
  if (!gg.attributes.uv) gg.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(gg.attributes.position.count * 2), 2));
  const c = new THREE.Color(color), n = gg.attributes.position.count, arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
  gg.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return gg.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(sy, sy, sy)));
}
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry { const out = mergeGeometries(parts)!; parts.forEach((p) => p.dispose()); return out; }
const matOf = () => mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.15 });

function carBodyGeo(paint: number): THREE.BufferGeometry {
  return mergeParts([
    part(new THREE.BoxGeometry(1.9, 0.55, 3.6), 0, 0.55, 0, 0, paint),
    part(new THREE.BoxGeometry(1.7, 0.5, 1.9), 0, 1.05, -0.2, 0, 0x1c2733),
    part(new THREE.BoxGeometry(0.36, 0.12, 0.06), -0.62, 0.62, 1.82, 0, 0xfff2b0),
    part(new THREE.BoxGeometry(0.36, 0.12, 0.06), 0.62, 0.62, 1.82, 0, 0xfff2b0),
    part(new THREE.BoxGeometry(0.36, 0.12, 0.06), -0.62, 0.62, -1.82, 0, 0xff2a2a),
    part(new THREE.BoxGeometry(0.36, 0.12, 0.06), 0.62, 0.62, -1.82, 0, 0xff2a2a),
    part(new THREE.BoxGeometry(2.0, 0.18, 0.3), 0, 0.35, 1.85, 0, 0x222222),
    part(new THREE.BoxGeometry(2.0, 0.18, 0.3), 0, 0.35, -1.85, 0, 0x222222),
  ]);
}
function treeGeo(): THREE.BufferGeometry {
  const trunk = new THREE.CylinderGeometry(0.16, 0.24, 2.2, 8);
  return mergeParts([
    part(trunk, 0, 1.1, 0, 0, 0x6b4a2e),
    part(new THREE.IcosahedronGeometry(1.7, 1), 0, 3.6, 0, 0, 0x2e7a3a),
    part(new THREE.IcosahedronGeometry(1.2, 1), 0.9, 4.5, 0.3, 0, 0x3c9a4a),
    part(new THREE.IcosahedronGeometry(1.0, 1), -0.8, 4.6, -0.4, 0, 0x27903c),
  ]);
}
function benchGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = -1; i <= 1; i++) parts.push(part(new THREE.BoxGeometry(1.8, 0.07, 0.16), 0, 0.48, i * 0.24, 0, 0x8a5f33));
  for (let i = -1; i <= 1; i++) parts.push(part(new THREE.BoxGeometry(1.8, 0.16, 0.05), 0, 0.85 + i * 0.18, -0.28, 0, 0x8a5f33));
  for (const s of [-0.8, 0.8]) { parts.push(part(new THREE.BoxGeometry(0.08, 0.48, 0.5), s, 0.24, 0, 0, 0x333333)); parts.push(part(new THREE.BoxGeometry(0.08, 0.9, 0.08), s, 0.45, -0.28, 0, 0x333333)); }
  return mergeParts(parts);
}
function shelterGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) parts.push(part(new THREE.BoxGeometry(0.12, 2.6, 0.12), x, 1.3, z, 0, 0x555a60));
  const roof = new THREE.BoxGeometry(2.6, 0.08, 2.6); roof.rotateX(0.12);
  parts.push(part(roof, 0, 2.7, 0, 0, 0x2a6f8a));
  parts.push(part(new THREE.BoxGeometry(2.6, 0.5, 0.06), 0, 2.35, -1.28, 0, 0xf5d76e));
  return mergeParts(parts);
}

export class ModelProps implements System {
  private carKinds: Kind[] = [];
  private treeKinds: Kind[] = [];
  private propKinds: Kind[] = [];
  private cars: { x: number; z: number; yaw: number; kind: number; m: THREE.Matrix4 }[] = [];
  private wheels!: THREE.InstancedMesh;
  private headlights!: THREE.InstancedMesh;
  private steer = new Float32Array(12);
  private cols: RAPIER.Collider[] = [];
  private disposed = false;
  private loaded = 0;
  private visible = false;
  private _m = new THREE.Matrix4(); private _t = new THREE.Matrix4(); private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3(); private _e = new THREE.Euler();

  private coll(d: RAPIER.ColliderDesc) { const c = this.game.world.createCollider(d); this.cols.push(c); return c; }

  constructor(private game: Game) {
    (game as any).modelProps = this;
    const carDefs: [string, string, number][] = [
      ['sedan', 'assets/models/kenney/cars/sedan.glb', 0xc0392b], ['sedan-sports', 'assets/models/kenney/cars/sedan-sports.glb', 0x2471a3],
      ['suv', 'assets/models/kenney/cars/suv.glb', 0x1e8449], ['taxi', 'assets/models/kenney/cars/taxi.glb', 0xf1c40f],
      ['race', 'assets/models/kenney/cars/race.glb', 0x8e44ad], ['hatchback-sports', 'assets/models/kenney/cars/hatchback-sports.glb', 0xe67e22],
    ];
    this.carKinds = carDefs.map(([name, url, paint]) => ({ name, url, paint, axis: 'xz', target: 3.6, mesh: null, places: [] }));
    const PAINT = [0x5a1518, 0x8d9299, 0x23303f, 0, 0x101214, 0x274a3a]; // one real car colour per kind (the taxi keeps its own)
    this.carKinds.forEach((k, i) => { try { const f = fleetCar(k.name === 'race' ? 'suv-luxury' : k.name, PAINT[i]); if (f) k.fit = f; } catch (e) { console.error('[modelProps] ' + k.name, e); } });
    // kerb parking, three cars per block, 22 m or more from every crossing (evenly spaced along the avenue, some stood in the crossings)
    for (let i = 0; i < 12; i++) {
      const side = i % 2 === 0 ? -1 : 1, z = (Math.floor(i / 3) - 1.5) * 82 + (i % 3 - 1) * 19, x = 82 + side * 7.75, yaw = side < 0 ? 0 : Math.PI, f = this.carKinds[i % 6].fit, y = f ? 0.015 : 0.18;
      const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1));
      this.cars.push({ x, z, yaw, kind: i % 6, m });
      this.carKinds[i % 6].places.push({ x, y, z, yaw, scale: 1 });
      this.coll(RAPIER.ColliderDesc.cuboid(0.98, 0.7, f ? f.len / 2 - 0.08 : 1.85).setTranslation(x, 0.88, z).setFriction(1.0));
    }
    this.treeKinds = [
      { name: 'tree_default', url: 'assets/models/kenney/trees/tree_default.glb', paint: 0x2e7a3a, axis: 'y', target: 6.8, mesh: null, places: [] },
      { name: 'tree_oak', url: 'assets/models/kenney/trees/tree_oak.glb', paint: 0x3c9a4a, axis: 'y', target: 6.8, mesh: null, places: [] },
      { name: 'tree_palmTall', url: 'assets/models/kenney/trees/tree_palmTall.glb', paint: 0x27903c, axis: 'y', target: 8.2, mesh: null, places: [] },
    ];
    CORNERS.forEach(([cx, cz], ci) => {
      for (let j = 0; j < 10; j++) {
        const ang = (j / 10) * Math.PI * 2 + ci * 0.7, r = 12 + ((j * 37 + ci * 11) % 16);
        const x = cx + Math.cos(ang) * r, z = cz + Math.sin(ang) * r;
        this.treeKinds[j % 3].places.push({ x, y: 0.18, z, yaw: ang, scale: 0.9 + ((j * 13 + ci) % 4) * 0.08 });
        this.coll(RAPIER.ColliderDesc.cylinder(3, 0.25).setTranslation(x, 3.18, z));
      }
      const bx = cx + 20, bz = cz + 20, byaw = Math.atan2(cx - bx, cz - bz);
      this.propKinds.push({ name: ci % 2 ? 'benchCushion' : 'bench', url: `assets/models/kenney/props/${ci % 2 ? 'benchCushion' : 'bench'}.glb`, paint: 0x8a5f33, axis: 'xz', target: 1.9, mesh: null, places: [{ x: bx, y: 0.18, z: bz, yaw: byaw, scale: 1 }] });
      this.coll(RAPIER.ColliderDesc.cuboid(0.9, 0.5, 0.3).setTranslation(bx, 0.68, bz).setRotation({ x: 0, y: Math.sin(byaw / 2), z: 0, w: Math.cos(byaw / 2) }));
      const sx = cx - 20, sz = cz - 20, syaw = Math.atan2(cx - sx, cz - sz);
      this.propKinds.push({ name: 'shelter', url: '', paint: 0x2a6f8a, axis: 'xz', target: 1, mesh: null, places: [{ x: sx, y: 0.18, z: sz, yaw: syaw, scale: 1 }] });
      this.coll(RAPIER.ColliderDesc.cuboid(1.3, 1.3, 1.3).setTranslation(sx, 1.48, sz).setRotation({ x: 0, y: Math.sin(syaw / 2), z: 0, w: Math.cos(syaw / 2) }));
    });
    for (const k of this.carKinds) this.buildKind(k, k.fit?.geo ?? carBodyGeo(k.paint), false);
    (['round', 'wide', 'tall'] as const).forEach((t, i) => { const k = this.treeKinds[i], a = treeArt(t); if (a) k.art = a.mat; this.buildKind(k, a?.geo ?? treeGeo(), !a); });
    for (const k of this.propKinds) if (k.url) this.buildKind(k, benchGeo(), true);
    this.buildShelter();
    this.buildWheels();
    this.buildHeadlights();
    void this.loadAll();
  }

  debug() {
    const p = this.game.player.position;
    let nearest = 1e9; for (const c of this.cars) nearest = Math.min(nearest, Math.hypot(p.x - c.x, p.z - c.z));
    return { active: true, visible: this.visible, cars: this.cars.length, trees: 40, props: 8, loaded: this.loaded, headlights: this.game.gfx.night > 0.3, nearestCar: +nearest.toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private buildKind(k: Kind, geo: THREE.BufferGeometry, tint: boolean) {
    if (this.disposed) { geo.dispose(); return; }
    const old = k.mesh; if (old) { this.game.gfx.scene.remove(old); old.geometry.dispose(); old.dispose(); }
    const m = new THREE.InstancedMesh(geo, k.art ?? (k.fit ? mats.std({ vertexColors: true, roughness: 0.34, metalness: 0.2 }) : matOf()), Math.max(1, k.places.length));
    m.name = 'modelprops-' + k.name; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
    const c = new THREE.Color();
    k.places.forEach((p, i) => {
      this._e.set(0, p.yaw, 0); this._q.setFromEuler(this._e);
      m.setMatrixAt(i, this._m.compose(this._v.set(p.x, p.y, p.z), this._q, new THREE.Vector3(p.scale, p.scale, p.scale)));
      if (tint) m.setColorAt(i, c.setHSL(0.32 + ((i * 7) % 5) * 0.012, 0.55, 0.5 + ((i * 3) % 4) * 0.05));
    });
    m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
    m.count = k.places.length; k.mesh = m; this.game.gfx.scene.add(m);
  }
  private buildShelter() {
    const k = this.propKinds.find((p) => p.name === 'shelter')!; this.buildKind(k, shelterGeo(), false);
  }
  private buildWheels() {
    let g: THREE.BufferGeometry | null = null;
    if (this.carKinds.some((k) => k.fit)) try { g = fleetWheel(IS_MOBILE ? 1 : 0); } catch (e) { console.error('[modelProps] wheel', e); }
    const m = new THREE.InstancedMesh(g ?? new THREE.CylinderGeometry(0.38, 0.38, 0.3, 14).rotateZ(Math.PI / 2), g ? mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.2 }) : mats.std({ color: 0x1a1a1a, roughness: 0.9 }), 48);
    m.name = 'modelprops-wheels'; m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
    this.wheels = m; this.game.gfx.scene.add(m); this.refreshWheels(-1);
  }
  private buildHeadlights() {
    const g = new THREE.ConeGeometry(0.55, 5.5, 12, 1, true); g.rotateX(Math.PI / 2); g.translate(0, 0, 2.75);
    const mat = mats.basic({ color: 0xfff2c0, transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const m = new THREE.InstancedMesh(g, mat, 24); m.name = 'modelprops-headlights'; m.frustumCulled = false; m.visible = false;
    this.headlights = m; this.game.gfx.scene.add(m);
    this.cars.forEach((car, i) => { const f = this.carKinds[car.kind].fit; for (const sx of [-0.65, 0.65]) { const idx = i * 2 + (sx < 0 ? 0 : 1); this._t.makeTranslation(sx, f ? f.headY : 0.62, f ? f.len / 2 - 0.1 : 1.8); m.setMatrixAt(idx, car.m.clone().multiply(this._t)); } });
    m.instanceMatrix.needsUpdate = true;
  }
  private refreshWheels(onlyCar: number) {
    const fallback: [number, number, number][] = [[-0.85, 0.38, 1.25], [0.85, 0.38, 1.25], [-0.85, 0.38, -1.25], [0.85, 0.38, -1.25]];
    this.cars.forEach((car, ci) => {
      if (onlyCar >= 0 && ci !== onlyCar) return;
      const f = this.carKinds[car.kind].fit, offs = f ? ([[-f.wheelX, f.wheelR, f.zf], [f.wheelX, f.wheelR, f.zf], [-f.wheelX, f.wheelR, f.zr], [f.wheelX, f.wheelR, f.zr]] as [number, number, number][]) : this.carKinds[car.kind].wheelPos ?? fallback;
      offs.forEach((o, wi) => {
        this._t.makeTranslation(o[0], o[1], o[2]);
        const mm = car.m.clone().multiply(this._t);
        if (o[2] > 0 && this.steer[ci] !== 0) { this._q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.steer[ci]); mm.multiply(new THREE.Matrix4().makeRotationFromQuaternion(this._q)); }
        if (f) { const sc = f.wheelR / 0.36; if (o[0] < 0) mm.multiply(this._t.makeRotationY(Math.PI)); mm.multiply(this._t.makeScale(sc, sc, sc)); } // the rim faces +x
        this.wheels.setMatrixAt(ci * 4 + wi, mm);
      });
    });
    this.wheels.instanceMatrix.needsUpdate = true;
  }

  private async loadAll() {
    const jobs: [Kind, boolean][] = [...this.carKinds.filter((k) => !k.fit).map((k): [Kind, boolean] => [k, false]), ...this.treeKinds.filter((k) => !k.art).map((k): [Kind, boolean] => [k, true]), ...this.propKinds.filter((k) => k.url).map((k): [Kind, boolean] => [k, true])];
    for (const [k, tint] of jobs) {
      if (this.disposed) return;
      try { const { scene } = await Assets.clone(k.url); if (this.disposed) return; const geo = this.mergeGlb(scene, k); if (geo) { this.buildKind(k, geo, tint); this.loaded++; if (k.axis === 'xz' && k.target <= 3.6) this.refreshWheels(-1); } }
      catch { /* procedural fallback stays */ }
    }
  }
  private mergeGlb(root: THREE.Object3D, k: Kind): THREE.BufferGeometry | null {
    root.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(root); const size = bbox.getSize(new THREE.Vector3()); const centre = bbox.getCenter(new THREE.Vector3());
    if (size.lengthSq() === 0 || size.y === 0) return null;
    const scale = k.axis === 'y' ? k.target / size.y : k.target / Math.max(size.x, size.z);
    const norm = new THREE.Matrix4().makeTranslation(-centre.x * scale, -bbox.min.y * scale, -centre.z * scale)
      .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale));
    const parts: THREE.BufferGeometry[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
      if (/wheel/i.test(mesh.name)) {
        if (k.axis === 'xz' && k.target <= 3.6) {
          const wb = new THREE.Box3().setFromObject(mesh); const wc = wb.getCenter(new THREE.Vector3()).applyMatrix4(norm);
          (k.wheelPos ??= []).push([wc.x, wc.y, wc.z]);
        }
        return;
      }
      let g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld); g.applyMatrix4(norm);
      if (g.index) { const nn = g.toNonIndexed(); g.dispose(); g = nn; }
      if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
      const sampler = this.sampler(mat?.map ?? null, mat?.color ?? new THREE.Color(0xffffff));
      const pos = g.attributes.position, uv = g.attributes.uv, n = pos.count, arr = new Float32Array(n * 3), col = new THREE.Color();
      for (let i = 0; i < n; i++) { sampler(uv.getX(i), uv.getY(i), col); arr.set([col.r, col.g, col.b], i * 3); }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    });
    if (!parts.length) return null;
    const geo = mergeParts(parts); if (!geo) return null;
    // benches: put the longest horizontal axis on Z so yaw faces the road sensibly
    if (k.name.startsWith('bench')) {
      const gb = new THREE.Box3().setFromBufferAttribute(geo.attributes.position as THREE.BufferAttribute);
      const gs = gb.getSize(new THREE.Vector3());
      if (gs.x > gs.z) geo.rotateY(Math.PI / 2);
    }
    return geo;
  }
  private sampler(tex: THREE.Texture | null, fallback: THREE.Color) {
    let img: ImageData | null = null, w = 0, h = 0;
    if (tex?.image) {
      try {
        const cv = document.createElement('canvas'); w = (tex.image as HTMLImageElement).naturalWidth || (tex.image as any).width; h = (tex.image as HTMLImageElement).naturalHeight || (tex.image as any).height;
        if (w && h) { cv.width = w; cv.height = h; cv.getContext('2d')!.drawImage(tex.image as CanvasImageSource, 0, 0); img = cv.getContext('2d')!.getImageData(0, 0, w, h); }
      } catch { img = null; }
    }
    return (u: number, v: number, out: THREE.Color) => {
      if (!img) { out.copy(fallback); return; }
      const px = Math.min(w - 1, Math.max(0, Math.floor(((u % 1 + 1) % 1) * w)));
      const py = Math.min(h - 1, Math.max(0, Math.floor(((v % 1) + 1) % 1 * h)));
      const o = (py * w + px) * 4;
      out.setRGB(img.data[o] / 255, img.data[o + 1] / 255, img.data[o + 2] / 255, THREE.SRGBColorSpace); // display colours, and glTF counts v downwards: before, everything came out pastel
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const k of [...this.carKinds, ...this.treeKinds, ...this.propKinds]) {
      const m = k.mesh; if (!m) continue;
      k.mesh = null;
      this.game.gfx.scene.remove(m);
      m.geometry.dispose();
      m.dispose();
    }
    if (this.wheels) { this.game.gfx.scene.remove(this.wheels); this.wheels.geometry.dispose(); this.wheels.dispose(); }
    if (this.headlights) { this.game.gfx.scene.remove(this.headlights); this.headlights.geometry.dispose(); this.headlights.dispose(); }
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    delete (this.game as any).modelProps;
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    const nearAvenue = Math.abs(p.x - 82) < 600 && Math.abs(p.z) < 600;
    const nearCorner = CORNERS.some(([cx, cz]) => Math.hypot(p.x - cx, p.z - cz) < 600);
    this.visible = nearAvenue || nearCorner;
    this.headlights.visible = this.visible && this.game.gfx.night > 0.3;
    if (!this.visible) return;
    for (let i = 0; i < this.cars.length; i++) {
      const d = Math.hypot(p.x - this.cars[i].x, p.z - this.cars[i].z);
      const target = d < 6 ? 0.35 * Math.sin(this.game.time * 1.6 + i * 1.3) : 0;
      if (Math.abs(target - this.steer[i]) > 0.004) { this.steer[i] = target; this.refreshWheels(i); }
    }
    void dt;
  }
}
