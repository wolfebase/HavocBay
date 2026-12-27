/**
 * S135 / S2705 - Downtown facade PBR upgrade. Full-height PBR patch planes over the procedural
 * facade shader for buildings within |x|<=246, |z|<=246: brick / plaster / sandstone sets
 * (already-credited CC0 1k Poly Haven maps on disk, loaded through Assets.texture; a failed
 * load leaves the procedural facade untouched). UVs are baked per-plane at 3.2 m per tile,
 * patches fade out 92-120 m and wet-darken with uWet.
 * S2705: every 128 m chunk is merged ONCE at load into at most one mesh per material
 * (3 shared materials, so <=3 draw calls per chunk) and only visibility is toggled afterwards;
 * a chunk revisit never rebuilds geometry. One InstancedMesh carries grime / graffiti /
 * rain-streak decals, a second striped shopfront awnings. 12 marked grime spots can be
 * power-washed with hold-E; they re-dirty overnight. A power-wash changes spot state only -
 * the merged patch geometry is never rebuilt after load.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Assets } from '../render/Assets';
import { globalUniforms } from '../render/Gfx';
import { baseHook, hook, wetHook } from './Materials';
import { PITCH } from './Layout';
import { cityArt } from './CityArt';
import type { Game, System } from '../core/Game';

const FADE_NEAR = 92, FADE_FAR = 120, CELL = 128, MAX_H = 48, EXTENT = 246;
const HOLD = 3, CLEAN_SECS = 1200, VIS_CELL = 16;
const CHUNK_MIN = Math.floor(-EXTENT / CELL); // -2
const CHUNK_MAX = Math.floor(EXTENT / CELL); // 1

interface Face { x: number; z: number; y: number; w: number; nx: number; nz: number; }
interface Spot extends Face { id: number; district: string; cleanUntil: number; hold: number; }
interface Chunk { cx: number; cz: number; x0: number; z0: number; meshes: THREE.Mesh[]; }

const _dummy = new THREE.Object3D();
const _col = new THREE.Color();

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function tex(dir: string, name: string, kind: string, srgb: boolean) {
  return Assets.texture(`assets/textures/${dir}/${name}_${kind}_1k.jpg`, { srgb, aniso: 4 });
}
function fadeHook() {
  return (s: THREE.WebGLProgramParametersWithUniforms) => {
    s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
      diffuseColor.a *= smoothstep(${FADE_FAR.toFixed(1)}, ${FADE_NEAR.toFixed(1)}, length(cameraPosition - vHbW)) * 0.96;`);
  };
}
function pbrMat(key: string, dir: string, name: string): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    map: tex(dir, name, 'diff', true), normalMap: tex(dir, name, 'nor_gl', false),
    roughnessMap: tex(dir, name, 'rough', false), roughness: 1, metalness: 0,
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  return hook(m, key, baseHook, fadeHook(), wetHook(1.0));
}
/** Bake per-plane UVs at 3.2 m / tile so one material serves every patch size. */
function tileUV(g: THREE.BufferGeometry, w: number, h: number) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / 3.2), uv.getY(i) * (h / 3.2));
  return g;
}
function yawOf(f: Face) { return f.nx !== 0 ? (f.nx < 0 ? -Math.PI / 2 : Math.PI / 2) : f.nz < 0 ? Math.PI : 0; }
function facePlane(f: Face, w: number, h: number, off = 0.09): THREE.BufferGeometry {
  const g = tileUV(new THREE.PlaneGeometry(w, h), w, h);
  g.rotateY(yawOf(f));
  g.translate(f.x + f.nx * off, f.y, f.z + f.nz * off);
  return g;
}
function awningTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 256; c.height = 32;
  const ctx = c.getContext('2d')!;
  for (let i = 0; i < 8; i++) { ctx.fillStyle = i % 2 ? '#e8e2d0' : '#c03a2e'; ctx.fillRect(i * 32, 0, 32, 32); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; return t;
}

export class FacadePbr implements System {
  private group = new THREE.Group();
  private chunks: Chunk[] = [];
  private patchMats: THREE.MeshStandardMaterial[] = [];
  private decalMesh!: THREE.InstancedMesh;
  private awningMesh!: THREE.InstancedMesh;
  private markerMesh!: THREE.InstancedMesh;
  private awningTex: THREE.CanvasTexture | null = null;
  private spots: Spot[] = [];
  private patchCount = 0;
  private visX = Number.NaN; private visZ = Number.NaN;
  private hint = document.createElement('div');
  private hintText = ''; private hintOn = false;
  private lastHour = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).facadePbr = this;
    this.group.name = 'facade-pbr';
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try {
      game.gfx.scene.add(this.group);
      const decalMat = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.82, roughness: 0.9, metalness: 0, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3, depthWrite: false });
      this.decalMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), decalMat, 40);
      this.decalMesh.renderOrder = 4; this.decalMesh.frustumCulled = false; this.decalMesh.visible = false; this.decalMesh.count = 0;
      this.group.add(this.decalMesh);
      this.awningTex = awningTexture();
      this.awningMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), mats.std({ map: this.awningTex, roughness: 0.85, side: THREE.DoubleSide }), 12);
      this.awningMesh.frustumCulled = false; this.awningMesh.visible = false; this.awningMesh.count = 0;
      this.group.add(this.awningMesh);
      const markMat = mats.basic({ color: 0xffd25a, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false });
      this.markerMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.4, 1.4), markMat, 12);
      this.markerMesh.renderOrder = 5; this.markerMesh.frustumCulled = false; this.markerMesh.visible = false;
      this.group.add(this.markerMesh);
      // Load-only build: chunks (when sheets are on) and all instanced decals/awnings are
      // merged/filled once here and never rebuilt on a chunk revisit.
      if (cityArt.sheets) {
        this.patchMats = [
          pbrMat('facade-pbr-brick-v1', 'brick_wall_02', 'brick_wall_02'),
          pbrMat('facade-pbr-plaster-v1', 'plastered_wall_02', 'plastered_wall_02'),
          pbrMat('facade-pbr-stone-v1', 'tide', 'large_sandstone_blocks_01'),
        ];
        this.buildChunks();
      }
      this.buildSpots();
    } catch {
      this.disposed = true;
    }
  }

  private roadFaces(): { face: Face; h: number }[] {
    const out: { face: Face; h: number }[] = [];
    for (const b of this.game.city.buildings) {
      if (b.h < 6 || b.w < 8 || b.d < 8 || b.w === b.d) continue;
      if (Math.abs(b.x) > EXTENT || Math.abs(b.z) > EXTENT) continue;
      const faces: [number, number, number, number][] = [
        [b.w, -b.d / 2, 0, -1], [b.w, b.d / 2, 0, 1], [b.d, -b.w / 2, -1, 0], [b.d, b.w / 2, 1, 0],
      ];
      for (const f of faces) {
        const fx = b.x + f[2] * (b.w / 2 + 0.12), fz = b.z + f[3] * (b.d / 2 + 0.12);
        const d = f[2] !== 0 ? Math.abs(fx - Math.round(fx / PITCH) * PITCH) : Math.abs(fz - Math.round(fz / PITCH) * PITCH);
        if (d > 8.4 && d < 14) out.push({ face: { x: fx, z: fz, y: 0, w: f[0], nx: f[2], nz: f[3] }, h: b.h });
      }
    }
    return out;
  }

  /** Merge every road-facing downtown face once, bucketed by 128 m chunk and material. */
  private buildChunks() {
    const rng = mulberry(135);
    const nChunks = (CHUNK_MAX - CHUNK_MIN + 1) * (CHUNK_MAX - CHUNK_MIN + 1);
    const buckets: THREE.BufferGeometry[][][] = [];
    for (let i = 0; i < nChunks; i++) buckets.push([[], [], []]);
    for (const b of this.game.city.buildings) {
      if (b.h < 6 || b.w < 8 || b.d < 8 || b.w === b.d) continue;
      if (Math.abs(b.x) > EXTENT || Math.abs(b.z) > EXTENT) continue;
      const faces: [number, number, number, number][] = [
        [b.w, -b.d / 2, 0, -1], [b.w, b.d / 2, 0, 1], [b.d, -b.w / 2, -1, 0], [b.d, b.w / 2, 1, 0],
      ];
      for (const f of faces) {
        const fx = b.x + f[2] * (b.w / 2 + 0.12), fz = b.z + f[3] * (b.d / 2 + 0.12);
        const d = f[2] !== 0 ? Math.abs(fx - Math.round(fx / PITCH) * PITCH) : Math.abs(fz - Math.round(fz / PITCH) * PITCH);
        if (d <= 8.4 || d >= 14) continue;
        const cx = Math.max(CHUNK_MIN, Math.min(CHUNK_MAX, Math.floor(fx / CELL)));
        const cz = Math.max(CHUNK_MIN, Math.min(CHUNK_MAX, Math.floor(fz / CELL)));
        const h = Math.min(b.h, MAX_H);
        const g = facePlane({ x: fx, z: fz, y: (b.y0 ?? 0) + h / 2, w: f[0] - 1, nx: f[2], nz: f[3] }, f[0] - 1, h);
        buckets[(cx - CHUNK_MIN) * (CHUNK_MAX - CHUNK_MIN + 1) + (cz - CHUNK_MIN)][Math.floor(rng() * 3)].push(g);
      }
    }
    let ci = 0;
    for (let cx = CHUNK_MIN; cx <= CHUNK_MAX; cx++) for (let cz = CHUNK_MIN; cz <= CHUNK_MAX; cz++) {
      const chunk: Chunk = { cx, cz, x0: cx * CELL, z0: cz * CELL, meshes: [] };
      for (let m = 0; m < 3; m++) {
        const parts = buckets[ci][m];
        if (!parts.length) continue;
        const merged = mergeGeometries(parts);
        parts.forEach((g) => g.dispose());
        if (!merged) continue;
        const mesh = new THREE.Mesh(merged, this.patchMats[m]);
        mesh.name = `facade-pbr-${cx},${cz}-${m}`; mesh.renderOrder = 3; mesh.receiveShadow = true;
        mesh.visible = false; mesh.frustumCulled = false; mesh.matrixAutoUpdate = false;
        this.group.add(mesh); chunk.meshes.push(mesh); this.patchCount += parts.length;
      }
      if (chunk.meshes.length) this.chunks.push(chunk);
      ci++;
    }
  }

  private buildSpots() {
    const rng = mulberry(135);
    const byDistrict = new Map<string, { face: Face; h: number }[]>();
    for (const c of this.roadFaces()) {
      const d = this.game.city.districtAt(c.face.x, c.face.z).name;
      const arr = byDistrict.get(d) ?? []; arr.push(c); byDistrict.set(d, arr);
    }
    let id = 0;
    for (const [name, arr] of byDistrict) {
      if (this.spots.length >= 12) break;
      arr.sort((a, b2) => (a.face.x * 7 + a.face.z * 13) - (b2.face.x * 7 + b2.face.z * 13));
      const take = Math.min(4, arr.length, 12 - this.spots.length);
      for (let i = 0; i < take; i++) {
        const c = arr[Math.floor(rng() * arr.length)];
        this.spots.push({ ...c.face, y: 1.8, district: name, cleanUntil: 0, hold: 0, id: id++ });
      }
    }
    this.markerMesh.count = this.spots.length;
    if (!cityArt.sheets) return; // markers still wash; decals/awnings ride the same sheets gate
    // Decals: 24 grime/graffiti on random road faces + 8 rain streaks on the tallest.
    const faces = this.roadFaces();
    let placed = 0;
    for (let i = 0; i < 24 && faces.length; i++) {
      const c = faces[Math.floor(rng() * faces.length)];
      const streak = i >= 16;
      const w = streak ? 0.5 : 3 + rng() * 3.5, h = streak ? 5 + rng() * 4 : 1.4 + rng() * 1.6;
      const f: Face = { ...c.face, y: streak ? 6 + rng() * 8 : 1 + rng() * 2.2 };
      _dummy.position.set(f.x + f.nx * 0.14, f.y, f.z + f.nz * 0.14);
      _dummy.rotation.set(0, yawOf(f), 0);
      _dummy.scale.set(w, h, 1); _dummy.updateMatrix();
      this.decalMesh.setMatrixAt(placed, _dummy.matrix);
      _col.setHSL(streak ? 0.6 : rng() * 0.15 + 0.05, streak ? 0.1 : 0.45 + rng() * 0.4, streak ? 0.5 : 0.28 + rng() * 0.25);
      if (streak) _col.set(0x8a929a);
      this.decalMesh.setColorAt(placed, _col); placed++;
    }
    this.decalMesh.count = placed;
    // Awnings: 12 ground-floor stripes tilted out from shopfront faces.
    const shopFaces = faces.filter((c) => c.h >= 8);
    for (let i = 0; i < 12 && shopFaces.length; i++) {
      const c = shopFaces[Math.floor(rng() * shopFaces.length)];
      const w = Math.min(6, c.face.w - 2);
      _dummy.position.set(c.face.x + c.face.nx * 1.1, 3.1, c.face.z + c.face.nz * 1.1);
      _dummy.rotation.set(-0.5, yawOf(c.face), 0);
      _dummy.scale.set(w, 1.6, 1); _dummy.updateMatrix();
      this.awningMesh.setMatrixAt(i, _dummy.matrix);
    }
    this.awningMesh.count = shopFaces.length ? 12 : 0;
    this.decalMesh.instanceMatrix.needsUpdate = true; this.awningMesh.instanceMatrix.needsUpdate = true;
    if (this.decalMesh.instanceColor) this.decalMesh.instanceColor.needsUpdate = true;
  }

  /** Toggle merged chunk meshes by closest-point distance (fade band); called only on VIS_CELL moves. */
  private refreshChunks(px: number, pz: number) {
    const lim = FADE_FAR * FADE_FAR;
    for (let i = 0; i < this.chunks.length; i++) {
      const c = this.chunks[i];
      const qx = px < c.x0 ? c.x0 : px > c.x0 + CELL ? c.x0 + CELL : px;
      const qz = pz < c.z0 ? c.z0 : pz > c.z0 + CELL ? c.z0 + CELL : pz;
      const vis = (px - qx) * (px - qx) + (pz - qz) * (pz - qz) <= lim;
      for (let j = 0; j < c.meshes.length; j++) if (c.meshes[j].visible !== vis) c.meshes[j].visible = vis;
    }
  }

  private setHint(text: string, on: boolean) {
    if (text !== this.hintText) { this.hintText = text; this.hint.textContent = text; }
    if (on !== this.hintOn) { this.hintOn = on; this.hint.style.opacity = on ? '1' : '0'; }
  }

  update(dt: number) {
    if (this.disposed || !this.markerMesh) return;
    const p = this.game.player.position;
    const inDowntown = Math.abs(p.x) <= 300 && Math.abs(p.z) <= 300;
    const hour = this.game.gfx.timeOfDay;
    if (hour < this.lastHour - 6) for (const s of this.spots) s.cleanUntil = 0; // re-dirty overnight
    this.lastHour = hour;
    // No rebuild here ever: visibility only, and only when the player crossed a 16 m cell.
    const vx = Math.floor(p.x / VIS_CELL), vz = Math.floor(p.z / VIS_CELL);
    if (vx !== this.visX || vz !== this.visZ) { this.visX = vx; this.visZ = vz; this.refreshChunks(p.x, p.z); }
    const sheets = cityArt.sheets && inDowntown;
    this.decalMesh.visible = sheets; this.awningMesh.visible = sheets;
    this.markerMesh.visible = inDowntown;
    if (!inDowntown) { this.setHint('', false); return; }
    // Grime spots: blip, marker pulse, hold-E power-wash.
    let nearest: Spot | null = null, nd = 2.6;
    for (const s of this.spots) {
      const d = Math.hypot(p.x - s.x, p.z - s.z);
      if (d < 150) this.game.frameBlips.push({ x: s.x, z: s.z, color: s.cleanUntil > this.game.time ? '#7fd8ff' : '#ffd25a', size: 10 });
      const clean = s.cleanUntil > this.game.time;
      const pulse = 1 + Math.sin(this.game.time * 3 + s.id) * 0.18;
      _dummy.position.set(s.x + s.nx * 0.18, s.y, s.z + s.nz * 0.18);
      _dummy.rotation.set(0, yawOf(s), 0);
      _dummy.scale.setScalar(clean ? 0.4 : pulse); _dummy.updateMatrix();
      this.markerMesh.setMatrixAt(s.id, _dummy.matrix);
      if (!clean && d < nd) { nearest = s; nd = d; }
    }
    if (this.spots.length) this.markerMesh.instanceMatrix.needsUpdate = true;
    if (nearest) {
      if (this.game.input.down('KeyE') && !this.game.player.vehicle) {
        nearest.hold += dt;
        this.setHint(`POWER-WASHING ${nearest.district} - ${nearest.hold.toFixed(1)} / ${HOLD}s`, true);
        if (nearest.hold >= HOLD) {
          nearest.hold = 0; nearest.cleanUntil = this.game.time + CLEAN_SECS;
          const pay = 40 + Math.floor(Math.random() * 51);
          this.game.bus.emit('cash', { amount: pay, reason: 'powerwash' });
          this.game.bus.emit('toast', { big: 'FACADE SPARKLING', small: `+${pay} dollars - ${nearest.district} grime washed away` });
        }
      } else { nearest.hold = Math.max(0, nearest.hold - dt * 2); this.setHint(`HOLD E - POWER-WASH (${nearest.hold.toFixed(1)} / ${HOLD}s)`, true); }
    } else this.setHint('', false);
    void globalUniforms;
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.patchMats) m.dispose();
    if (this.awningTex) this.awningTex.dispose();
    this.hint.remove();
    delete (this.game as any).facadePbr;
  }

  debug() {
    if (this.disposed || !this.markerMesh) return { active: false, visible: false, patches: 0, clean: 0 };
    const p = this.game.player.position;
    return { active: true, visible: this.markerMesh.visible || this.chunks.some((c) => c.meshes.some((m) => m.visible)), patches: this.patchCount, chunks: this.chunks.length, clean: this.spots.filter((s) => s.cleanUntil > this.game.time).length, spots: this.spots.length, decals: this.decalMesh.count, downtown: Math.abs(p.x) <= EXTENT && Math.abs(p.z) <= EXTENT, wet: +globalUniforms.uWet.value.toFixed(2) };
  }
}
