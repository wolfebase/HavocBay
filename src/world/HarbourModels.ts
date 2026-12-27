/**
 * S405 - Harbour Models. Real CC0 Kenney Watercraft boats and buoys on the
 * pier and quay (x 82-369, z 620-760), merged once and instanced by kind,
 * with a procedural fish-market kit (4 stalls, 4 net racks, 12 crates).
 * Hold the prompt at a marked crate to unload 6 crates in order for
 * 100-220 dollars. Procedural fallback for every GLB. <= 6 draw calls,
 * all work skipped beyond 600 m from the quay.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Assets } from '../render/Assets';
import { keepOut } from './KeepOut';
import { keyHint, keyHintCap } from '../ui/KeyHint';

const CX = 262, CZ = 690, MAX_DIST = 600;
const SHIFT_SECS = 300, HOLD_SECS = 2, TARGETS = 6;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  const n = g.index ? g.toNonIndexed() : g;
  if (n.getAttribute('uv')) n.deleteAttribute('uv');
  return n;
};
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

interface BoatKind { name: string; url: string; target: number; tint: number; spots: [number, number][]; mesh: THREE.InstancedMesh | null; geo: THREE.BufferGeometry | null; }
interface Spot { x: number; y: number; z: number; yaw: number; }

export class HarbourModels implements System {
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private crates!: THREE.InstancedMesh;
  private ring!: THREE.InstancedMesh;
  private kinds: BoatKind[] = [];
  private crateSpots: Spot[] = [];
  private loaded = 0;
  private shift: { order: number[]; idx: number; left: number } | null = null;
  private wasActive = false;
  private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).harbourModels = this;
    this.group.name = 'harbour-models';
    this.group.visible = false;
    const rng = mulberry32(405405);
    const boats: [string, string, number, number, [number, number][]][] = [
      ['fishing', 'assets/models/harbour/boat-fishing-small.glb', 7.5, 0x3f7d8c, [[118, 728], [250, 722], [286, 725]]],
      ['tug', 'assets/models/harbour/boat-tug-a.glb', 9.5, 0xc8552e, [[112, 700], [345, 735], [366, 700]]],
    ];
    for (const [name, url, target, tintHex, spots] of boats) {
      const ok: [number, number][] = [];
      for (const [x, z] of spots) {
        try { if (this.game.city.waterLevel(x, z) !== null) ok.push([x, z]); } catch { ok.push([x, z]); }
      }
      const kind: BoatKind = { name, url, target, tint: tintHex, spots: ok, mesh: null, geo: null };
      this.kinds.push(kind);
      this.buildKind(kind, this.fallbackBoat(name));
    }
    // no buoys: the channel is marked by IslandMarine, everything else in the water is run only
    this.buildKit(rng);
    this.buildCrates(rng);
    // pulsing target ring (one instance, moved to the current crate)
    const ringGeo = new THREE.RingGeometry(0.85, 1.05, 28).rotateX(-Math.PI / 2);
    this.ring = new THREE.InstancedMesh(ringGeo, mats.basic({ color: 0xffd23e, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide }), 1);
    this.ring.name = 'harbour-target-ring'; this.ring.frustumCulled = false; this.ring.renderOrder = 5;
    this.group.add(this.ring);
    this.game.gfx.scene.add(this.group);
    void this.loadAll();
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.shift !== null, visible: this.group.visible, boats: this.kinds.reduce((s, k) => s + k.spots.length, 0),
      loaded: this.loaded, crates: this.crateSpots.length,
      shiftIdx: this.shift ? this.shift.idx : -1, shiftLeft: this.shift ? Math.round(this.shift.left) : 0,
      dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private groundY(x: number, z: number, fallback: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return fallback;
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea */ }
    return -0.6;
  }
  /** Reject spots inside keep-out rects or within 3.5 m of a lamp; nudge up to 4 m east. */
  private clearSpot(x: number, z: number): [number, number] {
    for (let n = 0; n < 5; n++) {
      const cx = x + n * 2;
      if (keepOut(cx, z, 2.5)) continue;
      let bad = false;
      for (const l of this.game.city.lamps) if (Math.hypot(l.x - cx, l.z - z) < 3.5) { bad = true; break; }
      if (!bad) return [cx, z];
    }
    return [x + 8, z];
  }

  private fallbackBoat(name: string): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(2.6, 1.1, 7.5); hull.translate(0, 0.55, 0); parts.push(tint(flat(hull), name === 'tug' ? 0xc8552e : 0x3f7d8c));
    const bow = new THREE.ConeGeometry(1.45, 1.8, 4); bow.rotateX(Math.PI / 2); bow.rotateY(Math.PI / 4); bow.scale(1, 1, 1); bow.translate(0, 0.55, 4.5); parts.push(tint(flat(bow), name === 'tug' ? 0xb34a26 : 0x356b79));
    const deck = new THREE.BoxGeometry(2.2, 0.15, 6.4); deck.translate(0, 1.15, -0.2); parts.push(tint(flat(deck), 0x8a6f4d));
    parts.push(box(1.7, 1.3, 1.7, 0, 1.8, -1.4, 0xf2ecd8));
    parts.push(box(1.5, 0.9, 0.1, 0, 1.9, -0.5, 0x9fd4e8));
    const mast = new THREE.CylinderGeometry(0.07, 0.07, 3.6, 6); mast.translate(0, 2.6, 1.6); parts.push(tint(flat(mast), 0x5a4632));
    parts.push(box(1.6, 0.5, 1.1, 0, 1.45, 2.6, 0xe25822));
    return mergeGeometries(parts, false)!;
  }
  private crateGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(1.15, 0.8, 0.95, 0, 0.4, 0, 0x9a7a4a));
    for (const dz of [-0.32, 0, 0.32]) parts.push(box(1.2, 0.1, 0.06, 0, 0.4, dz, 0xb08a54));
    parts.push(box(1.22, 0.07, 1.02, 0, 0.84, 0, 0xc9a86a));
    parts.push(box(1.1, 0.5, 0.7, 0, 0.65, 0, 0x7fb3c8));
    return mergeGeometries(parts, false)!;
  }

  private buildKind(kind: BoatKind, geo: THREE.BufferGeometry) {
    if (kind.mesh) { this.group.remove(kind.mesh); kind.geo?.dispose(); kind.mesh.dispose(); }
    kind.geo = geo;
    const m = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }), Math.max(1, kind.spots.length));
    m.name = 'harbour-' + kind.name; m.frustumCulled = false; m.castShadow = false;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    kind.mesh = m; this.group.add(m);
  }

  private buildKit(rng: () => number) {
    const parts: THREE.BufferGeometry[] = [];
    const stallDefs: [number, number, number][] = [[150, 662, 0.4], [220, 662, -0.3], [290, 662, 0.25], [352, 662, -0.45]];
    for (const [sx, sz, ry] of stallDefs) {
      const [x, z] = this.clearSpot(sx, sz);
      const y = this.groundY(x, z, 0.18);
      const col = rng() > 0.5 ? 0xe25822 : 0x2e86ab;
      for (const dx of [-2.6, -0.9, 0.9, 2.6]) parts.push(box(0.14, 2.6, 0.14, x + dx, y + 1.3, z - 1.2, 0x6b4a2e, ry));
      parts.push(box(6.2, 0.12, 3.4, x, y + 2.65, z - 0.6, 0xf2ecd8, ry));
      for (let i = 0; i < 5; i++) parts.push(box(1.24, 0.16, 3.4, x - 2.5 + i * 1.25, y + 2.8, z - 0.6, i % 2 ? col : 0xf2ecd8, ry));
      parts.push(box(5.6, 0.9, 1.1, x, y + 0.45, z + 0.9, 0x8a6f4d, ry));
      parts.push(box(5.8, 0.08, 1.3, x, y + 0.94, z + 0.9, 0xa98a5e, ry));
      parts.push(cyl(0.45, 0.4, 0.8, x - 2.2, y + 0.4, z + 0.2, 0x7a8a96));
      parts.push(cyl(0.45, 0.4, 0.8, x + 2.2, y + 0.4, z + 0.2, 0x7a8a96));
      parts.push(box(2.4, 0.7, 0.15, x, y + 2.1, z - 2.2, 0x2e86ab, ry));
      const rack = new THREE.BoxGeometry(0.5, 1.6, 0.5); rack.translate(x - 3.6, y + 0.8, z + 0.4); parts.push(tint(flat(rack), 0x5a4632));
    }
    // net racks: A-frame + hanging net strands
    const rackDefs: [number, number][] = [[185, 668], [262, 668], [330, 668], [368, 675]];
    for (const [sx, sz] of rackDefs) {
      const [x, z] = this.clearSpot(sx, sz);
      const y = this.groundY(x, z, 0.18);
      for (const s of [-1, 1]) {
        const leg = new THREE.BoxGeometry(0.16, 2.4, 0.16); leg.rotateZ(s * 0.35); leg.translate(x + s * 0.8, y + 1.1, z); parts.push(tint(flat(leg), 0x6b4a2e));
      }
      parts.push(box(3.2, 0.14, 0.14, x, y + 2.25, z, 0x6b4a2e));
      for (let i = 0; i < 5; i++) parts.push(box(0.05, 1.9, 0.05, x - 1.4 + i * 0.7, y + 1.3, z, 0x9db8c4));
      for (let i = 0; i < 3; i++) parts.push(box(2.9, 0.05, 0.05, x, y + 0.65 + i * 0.6, z, 0x9db8c4));
      parts.push(cyl(0.5, 0.45, 0.7, x, y + 0.35, z + 1.2, 0xe25822));
    }
    // mooring posts + rope hints along the quay edge
    for (const x of [120, 180, 240, 300, 360]) {
      const y = this.groundY(x, 655, 0.18);
      parts.push(cyl(0.14, 0.14, 1.0, x, y + 0.5, 655, 0x4a3a28, 8));
      parts.push(box(0.4, 0.12, 0.4, x, y + 1.0, 655, 0x6b5a3e));
    }
    const merged = mergeGeometries(parts, false);
    if (!merged) return;
    this.kit = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'harbour-kit'; this.kit.frustumCulled = false; this.kit.castShadow = false;
    this.group.add(this.kit);
  }

  private buildCrates(rng: () => number) {
    const defs: [number, number][] = [[148, 664], [152, 665], [218, 664], [222, 665], [288, 664], [292, 665], [350, 664], [354, 665], [186, 670], [263, 670], [331, 670], [367, 678]];
    for (const [sx, sz] of defs) {
      const [x, z] = this.clearSpot(sx, sz);
      this.crateSpots.push({ x, y: this.groundY(x, z, 0.18), z, yaw: (rng() - 0.5) * 0.6 });
    }
    this.crates = new THREE.InstancedMesh(this.crateGeo(), mats.std({ vertexColors: true, roughness: 0.9 }), Math.max(1, this.crateSpots.length));
    this.crates.name = 'harbour-crates'; this.crates.frustumCulled = false; this.crates.castShadow = false;
    this.crateSpots.forEach((s, i) => {
      this.euler.set(0, s.yaw, 0); this.quat.setFromEuler(this.euler);
      this.crates.setMatrixAt(i, this.mat.compose(this.pos.set(s.x, s.y, s.z), this.quat, this.scl.setScalar(1)));
    });
    this.crates.instanceMatrix.needsUpdate = true;
    this.group.add(this.crates);
  }

  private async loadAll() {
    for (const kind of this.kinds) {
      try {
        const { scene } = await Assets.clone(kind.url);
        const geo = this.mergeGlb(scene, kind);
        if (geo) { this.buildKind(kind, geo); this.loaded++; }
      } catch { /* procedural fallback stays */ }
    }
  }
  /** Bake a GLB into one vertex-coloured geometry, normalised to the kind's footprint, base at y=0. */
  private mergeGlb(root: THREE.Object3D, kind: BoatKind): THREE.BufferGeometry | null {
    root.updateMatrixWorld(true);
    const bbox = new THREE.Box3().setFromObject(root);
    const size = bbox.getSize(new THREE.Vector3());
    if (size.lengthSq() === 0 || size.y === 0) return null;
    const scale = kind.target / Math.max(size.x, size.z);
    const norm = new THREE.Matrix4().makeTranslation(-bbox.getCenter(new THREE.Vector3()).x * scale, -bbox.min.y * scale, -bbox.getCenter(new THREE.Vector3()).z * scale)
      .premultiply(new THREE.Matrix4().makeScale(scale, scale, scale));
    const parts: THREE.BufferGeometry[] = [];
    root.traverse((o) => {
      const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
      let g = mesh.geometry.clone(); g.applyMatrix4(mesh.matrixWorld); g.applyMatrix4(norm);
      if (g.index) g = g.toNonIndexed();
      if (g.getAttribute('uv')) g.deleteAttribute('uv');
      const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.MeshStandardMaterial | undefined;
      const base = mat?.color ? mat.color.clone() : new THREE.Color(0xffffff);
      if (base.getHex() === 0xffffff) base.setHex(kind.tint);
      else base.lerp(new THREE.Color(kind.tint), 0.35);
      const n = g.getAttribute('position').count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) arr.set([base.r, base.g, base.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(g);
    });
    if (!parts.length) return null;
    return mergeGeometries(parts, false);
  }

  private placeBoat(kind: BoatKind, i: number, t: number) {
    if (!kind.mesh) return;
    const s = kind.spots[i];
    const y = this.waterY(s[0], s[1]) - 0.15 + Math.sin(t * 0.9 + i * 1.7 + kind.name.length) * 0.08;
    this.euler.set(Math.sin(t * 0.7 + i * 2.1) * 0.04, Math.PI / 2 + Math.sin(t * 0.23 + i) * 0.1, Math.sin(t * 0.8 + i * 1.3) * 0.05);
    this.quat.setFromEuler(this.euler);
    kind.mesh.setMatrixAt(i, this.mat.compose(this.pos.set(s[0], y, s[1]), this.quat, this.scl.setScalar(1)));
  }

  private startShift() {
    const order = this.crateSpots.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const tmp = order[i]; order[i] = order[j]; order[j] = tmp; }
    this.shift = { order: order.slice(0, TARGETS), idx: 0, left: SHIFT_SECS };
    this.game.bus.emit('toast', { big: 'UNLOADING SHIFT', small: `${keyHintCap('E', true)} at the gold-ringed crate - ${TARGETS} crates, ${SHIFT_SECS / 60} min` });
  }
  private finishShift() {
    const pay = 100 + Math.floor(Math.random() * 121);
    this.shift = null;
    this.game.bus.emit('cash', { amount: pay, reason: 'harbour crate unloading' });
    this.game.bus.emit('toast', { big: 'SHIFT DONE', small: `+${pay} dollars - the catch is on ice` });
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.group.visible = dist <= MAX_DIST;
    this.wasActive = this.group.visible && this.shift !== null;
    if (!this.group.visible) return;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'FISH MARKET QUAY', small: `${keyHintCap('E', true)} at a crate to start an unloading shift` }); }
    const t = g.time;
    for (const kind of this.kinds) {
      for (let i = 0; i < kind.spots.length; i++) this.placeBoat(kind, i, t);
      if (kind.mesh) kind.mesh.instanceMatrix.needsUpdate = true;
    }
    // target ring: current shift crate, else the first crate
    const focus = this.shift ? this.shift.order[this.shift.idx] : 0;
    const s = this.crateSpots[focus];
    if (s) {
      const pulse = 1 + Math.sin(t * 4) * 0.08;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.ring.setMatrixAt(0, this.mat.compose(this.pos.set(s.x, s.y + 0.06, s.z), this.quat, this.scl.set(pulse, 1, pulse)));
      this.ring.instanceMatrix.needsUpdate = true;
    }
    if (this.shift) {
      this.shift.left -= dt;
      if (this.shift.left <= 0) { this.shift = null; g.bus.emit('toast', { big: 'SHIFT TIME UP', small: 'The crates wait for another morning' }); }
    }
    const interact = (g as any).interact as { offer?: (o: any) => void } | undefined;
    if (!interact?.offer || g.player.vehicle) return;
    // nearest crate within reach
    let near = -1, nd = 3.4;
    for (let i = 0; i < this.crateSpots.length; i++) {
      const d = Math.hypot(p.x - this.crateSpots[i].x, p.z - this.crateSpots[i].z);
      if (d < nd) { nd = d; near = i; }
    }
    if (near < 0) return;
    if (this.shift) {
      const want = this.shift.order[this.shift.idx];
      if (near === want) interact.offer({
        id: 'harbour-crate-' + want, x: this.crateSpots[want].x, y: this.crateSpots[want].y + 1, z: this.crateSpots[want].z, r: 3.2,
        hold: HOLD_SECS, priority: 4, label: `Carry crate ${this.shift.idx + 1} of ${TARGETS}`,
        act: () => { this.shift!.idx++; if (this.shift!.idx >= TARGETS) this.finishShift(); else g.bus.emit('toast', { big: 'CRATE STOWED', small: `${this.shift!.idx} of ${TARGETS} aboard the truck` }); },
      });
    } else {
      interact.offer({
        id: 'harbour-start', x: this.crateSpots[near].x, y: this.crateSpots[near].y + 1, z: this.crateSpots[near].z, r: 3.2,
        priority: 3, label: `Unloading shift (${TARGETS} crates)`,
        act: () => this.startShift(),
      });
    }
  }
}
