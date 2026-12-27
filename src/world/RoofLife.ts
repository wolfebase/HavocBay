/**
 * S1398 - Rooftops worth flying over. From 80-200 m the city IS its roofs, so
 * downtown flat roofs get big, unmistakable silhouettes: pools with loungers,
 * wooden water towers, solar rows, helipads with a painted H, laundry lines,
 * a rooftop cinema, glowing skylights and planted gardens. Seeded per roof,
 * neighbour blocks forced to differ. 8 InstancedMesh draw calls total.
 * Helipad touchdown bonus for planes / helis (vehicleOk offer).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash2 = (x: number, z: number) => (Math.round(x * 7.13) * 374761393 + Math.round(z * 9.71) * 668265263) | 0;

type Part = THREE.BufferGeometry;
function paint(g: Part, hex: number) {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function box(parts: Part[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, yaw = 0, tiltX = 0) {
  const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
  if (tiltX) g.rotateX(tiltX);
  if (yaw) g.rotateY(yaw);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function cyl(parts: Part[], x: number, y: number, z: number, rTop: number, rBot: number, h: number, hex: number, seg = 12) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, seg).toNonIndexed();
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function cone(parts: Part[], x: number, y: number, z: number, r: number, h: number, hex: number) {
  const g = new THREE.ConeGeometry(r, h, 10).toNonIndexed();
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function shrub(parts: Part[], x: number, y: number, z: number, r: number, hex: number) {
  const g = new THREE.IcosahedronGeometry(r, 1).toNonIndexed();
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merge(parts: Part[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

interface Pl { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tint: number; }
interface Pad { x: number; y: number; z: number; lastClaim: number; }

const KIND = ['pool', 'tower', 'solar', 'helipad', 'laundry', 'cinema', 'garden'] as const;
type Kind = (typeof KIND)[number];

export class RoofLife implements System {
  static anchor = { x: 0, z: 0, r: 520 };
  private group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private skyMat: THREE.MeshStandardMaterial;
  private cinemaMat: THREE.MeshStandardMaterial;
  private pads: Pad[] = [];
  private disposed = false;
  private lastNight = -1;
  private pulseT = 0;
  private blip = { x: 0, z: 0, color: '#ffd23f', size: 10 };

  constructor(private game: Game) {
    (game as any).roofLife = this;
    this.group.name = 'roof-life';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.skyMat = mats.unique({ color: 0xbfd8e2, roughness: 0.15, metalness: 0.1, emissive: 0xffc878, emissiveIntensity: 0.1, vertexColors: true });
    this.cinemaMat = mats.unique({ color: 0xffffff, roughness: 0.8, emissive: 0xffd9a0, emissiveIntensity: 0, vertexColors: true });
    const vc = mats.std({ vertexColors: true, roughness: 0.85 });
    const placed: Record<Kind, Pl[]> = { pool: [], tower: [], solar: [], helipad: [], laundry: [], cinema: [], garden: [] };
    this.buildPlacements(placed);
    const geos: Record<string, THREE.BufferGeometry | null> = {
      pool: this.poolGeo(), tower: this.towerGeo(), solar: this.solarGeo(), helipad: this.helipadGeo(),
      laundry: this.laundryGeo(), cinema: this.cinemaGeo(), garden: this.gardenGeo(),
      sky: (this as any)._geosSky ?? null,
    };
    const mk = (key: Kind, mat: THREE.Material) => {
      const geo = geos[key]; const list = placed[key];
      if (!geo || !list.length) return;
      const m = new THREE.InstancedMesh(geo, mat, list.length);
      m.name = 'roof-' + key; m.frustumCulled = false; m.castShadow = false; m.receiveShadow = false;
      const mat4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eu = new THREE.Euler();
      const pos = new THREE.Vector3(), scl = new THREE.Vector3();
      const col = new THREE.Color();
      list.forEach((p, i) => {
        eu.set(0, p.yaw, 0); q.setFromEuler(eu); pos.set(p.x, p.y, p.z); scl.set(p.sx, p.sy, p.sz);
        mat4.compose(pos, q, scl); m.setMatrixAt(i, mat4);
        if (p.tint) { col.setHex(p.tint); m.setColorAt(i, col); }
      });
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
      this.myGeos.push(geo); this.meshes.push(m); this.group.add(m);
    };
    mk('pool', vc); mk('tower', vc); mk('solar', vc); mk('helipad', vc); mk('laundry', vc);
    mk('cinema', this.cinemaMat); mk('garden', vc);
    // skylights are separate (night-glow material)
    const skyList: Pl[] = (this as any)._sky as Pl[];
    if (skyList?.length && geos.sky) {
      const m = new THREE.InstancedMesh(geos.sky, this.skyMat, skyList.length);
      m.name = 'roof-skylight'; m.frustumCulled = false; m.castShadow = false;
      const mat4 = new THREE.Matrix4(), q = new THREE.Quaternion(), eu = new THREE.Euler();
      const pos = new THREE.Vector3(), scl = new THREE.Vector3();
      skyList.forEach((p, i) => { eu.set(0, p.yaw, 0); q.setFromEuler(eu); pos.set(p.x, p.y, p.z); scl.set(p.sx, p.sy, p.sz); mat4.compose(pos, q, scl); m.setMatrixAt(i, mat4); });
      m.instanceMatrix.needsUpdate = true;
      this.myGeos.push(geos.sky); this.meshes.push(m); this.group.add(m);
    }
  }

  private buildPlacements(placed: Record<Kind, Pl[]>) {
    const bs: any[] = Array.isArray((this.game.city as any)?.buildings) ? (this.game.city as any).buildings : [];
    const lastByCell = new Map<string, Kind>();
    const cells = bs
      .filter((b) => b && Math.abs(b.x) <= 492 && Math.abs(b.z) <= 492 && b.w >= 12 && b.d >= 12 && b.h >= 13)
      .sort((a, b) => a.x - b.x || a.z - b.z);
    for (const b of cells) {
      const rng = mulberry32(hash2(b.x, b.z));
      const y = b.h + 0.3;
      const iw = b.w / 2 - 2.6, id = b.d / 2 - 2.6;
      if (iw < 2 || id < 2) continue;
      const off = (lim: number) => (rng() * 2 - 1) * lim * 0.55;
      const bx = Math.round(b.x / 82), bz = Math.round(b.z / 82);
      const cands: Kind[] = ['garden', 'tower', 'laundry', 'solar'];
      if (b.w >= 16 && b.d >= 13) cands.push('pool');
      if (b.w >= 18 && b.d >= 16) cands.push('cinema');
      if (Math.min(b.w, b.d) >= 20 && b.h >= 34 && b.h < 100) cands.push('helipad');
      let idx = Math.floor(rng() * cands.length);
      // neighbour blocks must not repeat the same headline feature
      for (let tries = 0; tries < 6; tries++) {
        const k = cands[idx];
        const clash = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => lastByCell.get(`${bx + dx},${bz + dz}`) === k);
        if (!clash) break;
        idx = (idx + 1 + Math.floor(rng() * 2)) % cands.length;
      }
      const kind = cands[idx];
      lastByCell.set(`${bx},${bz}`, kind);
      const fit = (sx: number, sz: number, yaw: number) => (yaw ? sz <= b.w - 4 && sx <= b.d - 4 : sx <= b.w - 4 && sz <= b.d - 4);
      if (kind === 'pool') {
        const yaw = rng() < 0.5 ? 0 : Math.PI / 2;
        const s = 0.9 + rng() * 0.35;
        if (fit(10.5 * s, 7 * s, yaw)) placed.pool.push({ x: b.x + off(iw), y, z: b.z + off(id), yaw, sx: s, sy: 1, sz: s, tint: 0 });
      } else if (kind === 'tower') {
        const s = 1.1 + rng() * 0.45;
        placed.tower.push({ x: b.x + off(iw), y, z: b.z + off(id), yaw: Math.round(rng() * 3) * Math.PI / 2, sx: s, sy: s, sz: s, tint: [0xffffff, 0xd8c8b0, 0xc0c8d0, 0xe8d0c0][Math.floor(rng() * 4)] });
      } else if (kind === 'helipad') {
        const s = Math.max(1, Math.min(1.3, (Math.min(b.w, b.d) - 2) / 15));
        placed.helipad.push({ x: b.x, y, z: b.z, yaw: 0, sx: s, sy: 1, sz: s, tint: 0 });
        this.pads.push({ x: b.x, y, z: b.z, lastClaim: -1e9 });
      } else if (kind === 'cinema') {
        placed.cinema.push({ x: b.x + off(iw * 0.5), y, z: b.z + off(id * 0.5), yaw: Math.round(rng() * 3) * Math.PI / 2, sx: 1, sy: 1, sz: 1, tint: 0 });
      } else if (kind === 'laundry') {
        const n = 1 + (rng() < 0.5 ? 1 : 0);
        for (let i = 0; i < n; i++) placed.laundry.push({ x: b.x + off(iw), y, z: b.z + off(id), yaw: rng() < 0.5 ? 0 : Math.PI / 2, sx: 1, sy: 1, sz: 1, tint: [0xffffff, 0xffd0d8, 0xb8d8ff, 0xfff0b0, 0xc8f0c0][Math.floor(rng() * 5)] });
      } else if (kind === 'solar') {
        const cols = Math.max(2, Math.floor((b.w - 6) / 3.4)), rows = rng() < 0.6 ? 2 : 1;
        for (let rI = 0; rI < rows; rI++) for (let cI = 0; cI < cols; cI++) {
          const x = b.x - (cols - 1) * 1.75 + cI * 3.5, z = b.z + (rI - (rows - 1) / 2) * 3.2 + (rng() - 0.5) * 0.4;
          if (Math.abs(x - b.x) < iw && Math.abs(z - b.z) < id) placed.solar.push({ x, y, z, yaw: 0, sx: 1, sy: 1, sz: 1, tint: 0 });
        }
      } else {
        placed.garden.push({ x: b.x + off(iw), y, z: b.z + off(id), yaw: Math.round(rng() * 3) * Math.PI / 2, sx: 1, sy: 1, sz: 1, tint: 0 });
      }
      // secondary life on most roofs, clear of the NE landing corner
      if (kind !== 'helipad' && rng() < 0.75) {
        const n = 1 + Math.floor(rng() * 3);
        for (let i = 0; i < n; i++) {
          const x = b.x - iw + rng() * iw * 1.4, z = b.z - id + rng() * id * 1.4;
          if (x > b.x + iw * 0.45 && z < b.z - id * 0.45) continue;
          (this as any)._sky ??= []; (this as any)._sky.push({ x, y, z, yaw: Math.round(rng() * 3) * Math.PI / 2, sx: 1 + rng() * 0.5, sy: 1, sz: 1, tint: 0 });
        }
      }
      if (kind !== 'solar' && kind !== 'pool' && rng() < 0.45) {
        const n = 2 + Math.floor(rng() * 3);
        for (let i = 0; i < n; i++) placed.solar.push({ x: b.x - iw + rng() * iw * 1.6, y, z: b.z - id + rng() * id * 1.6, yaw: 0, sx: 1, sy: 1, sz: 1, tint: 0 });
      }
      if (kind !== 'garden' && kind !== 'pool' && rng() < 0.35) placed.garden.push({ x: b.x - iw * 0.8, y, z: b.z + id * 0.8, yaw: 0, sx: 0.9, sy: 1, sz: 0.9, tint: 0 });
    }
    // skylight geometry is built lazily below (needs the list first)
    (this as any)._geosSky = this.skyGeo();
  }

  private skyGeo() { const p: Part[] = []; box(p, 0, 0.28, 0, 2.4, 0.55, 1.7, 0x6a6e72); box(p, 0, 0.6, 0, 2.1, 0.12, 1.45, 0xd8ecf4); return merge(p); }
  private poolGeo() {
    const p: Part[] = [];
    box(p, 0, 0.08, 0, 10.5, 0.16, 7, 0x9aa0a4);
    box(p, 0, 0.3, 0, 9, 0.55, 5.5, 0xe8e6e0);
    box(p, 0, 0.52, 0, 8, 0.12, 4.5, 0x2aa8c8);
    box(p, -5.4, 0.4, -1.2, 0.7, 0.35, 2.0, 0xff7040);
    box(p, -5.4, 0.4, 1.2, 0.7, 0.35, 2.0, 0x40c8ff);
    box(p, 5.4, 0.4, 0, 0.7, 0.35, 2.0, 0xffe040);
    cone(p, -5.4, 1.5, 0, 1.1, 1.1, 0xffd23f);
    box(p, 3.2, 0.25, 2.6, 1.6, 0.5, 0.8, 0xffffff);
    return merge(p);
  }
  private towerGeo() {
    const p: Part[] = [];
    for (const [x, z] of [[-1.2, -1.2], [1.2, -1.2], [1.2, 1.2], [-1.2, 1.2]]) box(p, x, 1.5, z, 0.28, 3, 0.28, 0x7a5a38);
    box(p, 0, 0.3, 0, 3.2, 0.3, 3.2, 0x8a6a44);
    cyl(p, 0, 4.4, 0, 1.7, 1.7, 2.8, 0xb06a40);
    cone(p, 0, 6.3, 0, 2.0, 1.2, 0x5a4632);
    box(p, 0, 1.2, 1.7, 0.2, 2.4, 0.2, 0x5a4632);
    return merge(p);
  }
  private solarGeo() {
    const p: Part[] = [];
    box(p, 0, 0.5, 0, 0.18, 1.0, 0.18, 0x8a8f94);
    box(p, 0, 1.15, 0, 3.0, 0.14, 2.0, 0x1c4a7a, 0, -0.45);
    box(p, 0, 1.28, -0.55, 3.05, 0.06, 0.08, 0x9fd8ff, 0, -0.45);
    box(p, 0, 1.28, 0.55, 3.05, 0.06, 0.08, 0x9fd8ff, 0, -0.45);
    return merge(p);
  }
  private helipadGeo() {
    const p: Part[] = [];
    cyl(p, 0, 0.15, 0, 7, 7, 0.3, 0x3a3d40, 20);
    box(p, 0, 0.36, 0, 1.3, 0.1, 6.6, 0xe8e8e0);
    box(p, 0, 0.36, 0, 3.6, 0.1, 1.3, 0xe8e8e0);
    cyl(p, 0, 0.35, 0, 6.6, 6.6, 0.12, 0xd8d8d0, 20);
    for (const [x, z] of [[-6, -6], [6, -6], [6, 6], [-6, 6]]) { box(p, x, 0.4, z, 0.35, 0.8, 0.35, 0xd8c820); cyl(p, x, 0.95, z, 0.28, 0.28, 0.25, 0xff4040, 8); }
    return merge(p);
  }
  private laundryGeo() {
    const p: Part[] = [];
    box(p, -3.6, 1.3, 0, 0.14, 2.6, 0.14, 0x8a8f94);
    box(p, 3.6, 1.3, 0, 0.14, 2.6, 0.14, 0x8a8f94);
    box(p, 0, 2.55, 0, 7.3, 0.05, 0.05, 0xcccccc);
    box(p, -2.6, 1.85, 0, 1.15, 1.35, 0.07, 0xffffff);
    box(p, -0.9, 1.95, 0, 1.0, 1.15, 0.07, 0xd8d8d8);
    box(p, 0.9, 1.8, 0, 1.15, 1.45, 0.07, 0xffffff);
    box(p, 2.6, 1.95, 0, 1.0, 1.15, 0.07, 0xd8d8d8);
    return merge(p);
  }
  private cinemaGeo() {
    const p: Part[] = [];
    box(p, 0, 0.08, 0, 11, 0.16, 7, 0x55575a);
    box(p, 0, 1.8, -2.8, 9, 3.6, 0.35, 0xf4f0e0);
    box(p, -4.6, 0.6, -2.8, 0.7, 1.2, 0.7, 0x2a2c2e);
    box(p, 4.6, 0.6, -2.8, 0.7, 1.2, 0.7, 0x2a2c2e);
    for (let i = 0; i < 4; i++) box(p, 0, 0.35, -1.2 + i * 1.1, 7, 0.5, 0.9, 0x6a4a3a);
    box(p, 0, 1.1, -2.4, 10.6, 0.25, 0.25, 0x8a8f94);
    return merge(p);
  }
  private gardenGeo() {
    const p: Part[] = [];
    box(p, 0, 0.35, 0, 4.2, 0.7, 2.4, 0x7a5a38);
    box(p, 0, 0.75, 0, 3.8, 0.15, 2.0, 0x3a6a28);
    shrub(p, -1.2, 1.4, 0, 0.9, 0x4a8a34);
    shrub(p, 1.2, 1.5, 0.2, 1.0, 0x5aa040);
    shrub(p, 0, 1.25, -0.6, 0.7, 0x3a7a2a);
    box(p, 2.6, 0.5, 0, 0.5, 1.0, 0.5, 0x8a8f94);
    return merge(p);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = Math.abs(cam.x) < 850 && Math.abs(cam.z) < 850;
    this.group.visible = near;
    if (!near) return;
    this.pulseT += dt;
    const night = this.game.gfx.night;
    if (this.pulseT > 0.25 || Math.abs(night - this.lastNight) > 0.05) {
      this.pulseT = 0; this.lastNight = night;
      this.skyMat.emissiveIntensity = 0.12 + night * 2.4;
      this.cinemaMat.emissiveIntensity = night * 0.9;
    }
    const flying = (this.game as any).flying;
    if (!flying || this.game.dead) return;
    const p = this.game.player.position;
    let best: Pad | null = null; let bd = 22 * 22;
    for (const pad of this.pads) {
      const d2 = (p.x - pad.x) ** 2 + (p.z - pad.z) ** 2;
      if (d2 < bd) { bd = d2; best = pad; }
    }
    if (best && p.y > best.y + 1 && p.y < best.y + 14) {
      this.blip.x = best.x; this.blip.z = best.z;
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'roof-helipad', x: best.x, y: best.y + 2, z: best.z, r: 18, priority: 4, vehicleOk: true,
        label: 'Touch down - roof breather bonus',
        act: () => {
          if (this.game.time - best!.lastClaim < 30) return;
          best!.lastClaim = this.game.time;
          this.game.bus.emit('cash', { amount: 40, reason: 'rooftop helipad touchdown' });
          this.game.hud.toast('HELIPAD', '+40 dollars - clean touchdown');
        },
      });
    }
  }

  debug() {
    return { active: this.group.visible, visible: this.group.visible, pads: this.pads.length, meshes: this.meshes.length, night: +this.game.gfx.night.toFixed(2) };
  }
  busy() { return false; }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.skyMat.dispose(); this.cinemaMat.dispose();
    delete (this.game as any).roofLife;
  }
}
