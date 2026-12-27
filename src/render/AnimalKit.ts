import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { mats } from './Mats';
import { InstBatch, type InstHandle } from './SharedInst';
import { parseAnimal, animalMaterials, type AnimalData, type Clip } from './AnimalData';

/**
 * AnimalKit - real animals (skinned, walking, trotting, galloping, grazing) for the whole game. One instanced draw per kind and
 * level of detail for ALL herds of the city together, bone animation on the graphics card (AnimalData.ts), 0 draws when none is in view.
 *
 * A) your feature moves its animals itself:
 *      this.herd = herd('goat', 6, { owner: this.group });             // constructor; owner hidden or removed = herd hidden
 *      this.herd.setAt(i, x, y, z, yaw);                                // update(): y = ground, yaw as atan2(dx, dz), looks to +z at 0
 *      this.herd.dispose();                                             // dispose()
 * B) the feature already has box animals (InstancedMesh, or one Object3D per animal) and moves them: ONE line, everything else stays
 *      this.herd = dress(this.goatsMesh, 'goat');                       // InstancedMesh, inst.batch(...), or [dogA, dogB]; { yaw: Math.PI } when the box animal looked to -z
 *    The old boxes stay as the fallback until the model is loaded (and with ?animals=0) and are never drawn after that.
 * C) animals that live by themselves (graze, wander, run from cars and shots): new Flock(...) in src/systems/AnimalFlock.ts
 *
 * Kinds: cow horse llama pig sheep goat deer stag dog wolf fox cat chicken (sizes in metres are the real ones; opts.scale changes them).
 * The leg phase follows the distance an animal really moved, the gait follows its speed: feet do not slide, whatever moves it.
 * Off: ANIMALS_LIVE below, or ?animals=0. Numbers: __animals.debug() in the console.
 */
export type AnimalKind = 'cow' | 'horse' | 'llama' | 'pig' | 'sheep' | 'goat' | 'deer' | 'stag' | 'dog' | 'wolf' | 'fox' | 'cat' | 'chicken';
export interface HerdOpts {
  /** the herd shows only while this object is in the scene and visible (your feature's group) */
  owner: THREE.Object3D;
  scale?: number;
  /** coat colours to pick from (multiplies the coat, not hooves, eyes, horns); default: the usual ones of the kind */
  colors?: THREE.ColorRepresentation[];
  /** dog, wolf, fox, cat: sit down while standing still */
  sit?: boolean;
  /** not checked in a browser yet: stays the old boxes on stream, real animals only with ?animals=1 */
  trial?: boolean;
}
/** what the old animals are: an InstancedMesh, inst.batch(...), or one Object3D (mesh, group, CharacterModel.object) per animal */
export type DressTarget = THREE.Object3D | THREE.Object3D[] | InstBatch;
export interface DressOpts extends Partial<HerdOpts> {
  /** added to the heading / height of the old object (height: the old one is placed by its middle? then minus that much) */
  yaw?: number; y?: number;
  /** more parts of the old animals to take off the picture (heads, tails, collars that were meshes of their own) */
  also?: (THREE.Object3D | InstBatch)[];
  /** only these ones (two dress() calls make a mixed herd of one old mesh) */
  only?: (i: number) => boolean;
  /** stand on city.heightAt() and not at the old height: for old animals that hopped up and down as their walk */
  ground?: boolean;
  /** do not take over the scale of the old object */
  fixed?: boolean;
}

/** THE switch: false brings back the old box animals everywhere (after a reload). ?animals=0 / ?animals=1 in the address overrules it */
const ANIMALS_LIVE: boolean = true;
const asked = typeof location === 'undefined' ? null : /[?&]animals=([01])/.exec(location.search);
export const animalsOn = asked ? asked[1] === '1' : ANIMALS_LIVE;
/** herds with trial: true (not checked in a browser yet) are real only with ?animals=1 */
export const trialOn = asked?.[1] === '1';

/** coat tints in linear light: [r, g, b] times the painted coat */
const COATS: Record<AnimalKind, number[][]> = {
  cow: [[1, 1, 1], [1, 1, 1], [.62, .33, .17], [.92, .8, .62], [.16, .13, .12]], horse: [[1, 1, 1], [1.5, 1.35, 1.1], [.3, .32, .4], [2.3, 2.7, 2.6], [.75, .7, .7]],
  llama: [[1, 1, 1], [1.5, 1.7, 2], [.5, .4, .35], [.9, .75, .6]], pig: [[1, 1, 1], [1.05, .95, .9], [.95, .85, .8], [.4, .35, .35]], sheep: [[1, 1, 1], [.95, .93, .88], [1, .97, .92], [.45, .36, .3]],
  goat: [[1, 1, 1], [.95, .9, .82], [.42, .27, .18], [.14, .12, .11], [.62, .56, .5]], deer: [[1, 1, 1], [.9, .85, .8], [1.12, 1.05, 1]], stag: [[1, 1, 1], [.85, .8, .78]],
  dog: [[1, 1, 1], [.13, .16, .25], [1.45, 1.5, 1.5], [1.7, 2.5, 4.5], [.55, .45, .45]], wolf: [[1, 1, 1], [.65, .65, .68], [1.3, 1.3, 1.3]], fox: [[1, 1, 1], [.88, .85, .8]],
  cat: [[1.2, .95, .6], [.45, .85, 2.3], [.07, .14, .4], [1.6, 2.9, 7], [1, 1, 1]], chicken: [[1, 1, 1], [.55, .24, .1], [.12, .11, .12], [.95, .85, .7]],
};
const SPEEDS = [0.045, 0.60, 1.55]; // (speed / sqrt(g * leg)) where walk, trot and run begin
const GAITS = ['walk', 'trot', 'run'] as const;
const NEAR_CAP = IS_MOBILE ? 14 : 48, NEAR_K = IS_MOBILE ? 14 : 27, FAR_K = IS_MOBILE ? 220 : 420; // distances in back heights

const _m = new THREE.Matrix4(), _o = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _c = new THREE.Color(), _sph = new THREE.Sphere();
const _fr = new THREE.Frustum(), _pv = new THREE.Matrix4(), _cam = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _right = new THREE.Vector3(1, 0, 0), _qp = new THREE.Quaternion();
const TAU = Math.PI * 2;

/** state of one animal */
class Beast {
  x = 0; y = 0; z = 0; yaw = 0; scale = 1; base = 1; on = false; set = false;
  px = 0; pz = 0; sy = 0; v = 0; hint = -1; phase = Math.random(); idle = Math.random() * 0.4; rate = 0.8 + Math.random() * 0.4;
  gait = 0; from = -1; fromU = 0; mix = 1; r = 1; g = 1; b = 1; pitch = 0; slope = 0; hx = 1e9; hz = 0; hyaw = 0; sit = false;
}

export class Herd {
  readonly beasts: Beast[] = [];
  disposed = false; lost = 0; private live: boolean;
  constructor(readonly kind: AnimalKind, n: number, public owner: THREE.Object3D, o: Partial<HerdOpts>, readonly src: Source | null = null) {
    this.grow(n, o); this.live = animalsOn && (!o.trial || trialOn);
    if (this.live) kit.add(this);
  }
  private grow(n: number, o: Partial<HerdOpts>) {
    const coats = COATS[this.kind], first = (Math.random() * coats.length) | 0;
    for (let i = this.beasts.length; i < n; i++) {
      const b = new Beast(), c = coats[(first + ((i * 7) >> 1)) % coats.length], l = 0.88 + Math.random() * 0.2;
      if (o.colors?.length) { _c.set(o.colors[i % o.colors.length]); b.r = _c.r; b.g = _c.g; b.b = _c.b; } else { b.r = c[0] * l; b.g = c[1] * l; b.b = c[2] * l; }
      b.scale = b.base = (o.scale ?? 1) * (0.93 + Math.random() * 0.14); b.sit = !!o.sit;
      this.beasts.push(b);
    }
  }
  /** model loaded and switched on: hide your own fallback mesh when this is true */
  get ready() { return this.live && !this.disposed && kit.ready(this.kind); }
  get count() { return this.beasts.length; }
  /** place animal i; y = ground. speed (m/s) is only needed for an animal that walks on the spot */
  setAt(i: number, x: number, y: number, z: number, yaw: number, speed = -1) {
    const b = this.beasts[i]; if (!b || !Number.isFinite(x + y + z + yaw)) return;
    b.x = x; b.y = y; b.z = z; b.yaw = yaw; b.hint = speed; b.on = true;
    if (!b.set) { b.set = true; b.px = x; b.pz = z; b.sy = yaw; }
  }
  setVisible(i: number, v: boolean) { const b = this.beasts[i]; if (b) { b.on = v && b.set; } }
  setScale(i: number, s: number) { const b = this.beasts[i]; if (b) b.scale = s; }
  setColor(i: number, c: THREE.ColorRepresentation) { const b = this.beasts[i]; if (b) { _c.set(c); b.r = _c.r; b.g = _c.g; b.b = _c.b; } }
  /** sit down (dog, wolf, fox, cat) whenever it stands still */
  sit(i: number, v: boolean) { const b = this.beasts[i]; if (b) b.sit = v; }
  dispose() { if (this.disposed) return; this.disposed = true; this.src?.restore(); kit.herds.delete(this); }
}

/** what Source fills: a Herd here, a Crowd in PeopleKit.ts */
export interface Placed { readonly beasts: { on: boolean; base: number }[]; setScale(i: number, s: number): void; setAt(i: number, x: number, y: number, z: number, yaw: number): void }
/** old box animals of a feature: where they stand is read from them every frame, they themselves are taken off the picture */
export class Source {
  private list: THREE.Object3D[]; private mesh: THREE.InstancedMesh | null; private batch: InstBatch | null; private hidden: THREE.Object3D[] = []; private wait = 0; private moved: [InstHandle, THREE.Object3D | null][] = [];
  constructor(t: DressTarget, private o: DressOpts) {
    this.batch = t instanceof InstBatch ? t : null;
    this.mesh = !Array.isArray(t) && !this.batch && (t as THREE.InstancedMesh).isInstancedMesh ? t as THREE.InstancedMesh : null;
    this.list = this.batch ? [] : Array.isArray(t) ? t : [t as THREE.Object3D];
  }
  get size() { return this.batch ? this.batch.handles.length : this.mesh ? this.mesh.instanceMatrix.count : this.list.length; }
  /** meshes: layer 0 off = never drawn, while the feature may go on switching `visible`. Batches: an owner that is never shown */
  hide(scene: THREE.Scene) {
    if (this.wait-- > 0) return; this.wait = 40; // again now and then: characters load their parts later
    const off = (c: THREE.Object3D) => { if ((c as THREE.Mesh).isMesh && c.layers.mask !== 0) { c.layers.mask = 0; this.hidden.push(c); } };
    for (const l of this.list) l.traverse(off);
    for (const a of [this.batch, ...(this.o.also ?? [])]) {
      if (!(a instanceof InstBatch)) { a?.traverse(off); continue; }
      if (!nowhere.parent) { nowhere.visible = false; nowhere.name = 'animalkit-hidden'; scene.add(nowhere); }
      for (const h of a.handles) if (h.owner !== nowhere) { this.moved.push([h, h.owner]); h.owner = nowhere; h.kind.dirty = true; }
    }
  }
  restore() { for (const c of this.hidden) c.layers.mask = 1; for (const [h, o] of this.moved) h.owner = o; this.hidden.length = this.moved.length = 0; this.wait = 0; }
  read(h: Placed, scene: THREE.Object3D) {
    const { mesh, list, batch, o } = this;
    for (let i = 0; i < h.beasts.length; i++) {
      const b = h.beasts[i]; if (o.only && !o.only(i)) continue;
      if (batch) { const q = batch.handles[i]; if (!q.visible || !q.placed || q.removed) { b.on = false; continue; } _m.fromArray(q.m); } else {
        const l = mesh ?? list[i]; let vis = !mesh || i < mesh.count, p: THREE.Object3D | null = l;
        while (vis && p && p !== scene) { if (!p.visible) vis = false; p = p.parent; }
        if (!vis || !p) { b.on = false; continue; }
        if (mesh) { mesh.getMatrixAt(i, _m); _m.premultiply(mesh.matrixWorld); } else _m.copy(l.matrixWorld);
      }
      const e = _m.elements, sx = Math.hypot(e[0], e[1], e[2]), sy = Math.hypot(e[4], e[5], e[6]);
      if (sx < 0.05 || sy < 0.05 || e[13] < -400 || (mesh && e[12] === 0 && e[14] === 0)) { b.on = false; continue; }
      if (!batch && !o.fixed && Math.abs(sx - sy) < 0.05 * sy) h.setScale(i, b.base * Math.min(3, Math.max(0.3, sy)));
      h.setAt(i, e[12], o.ground ? heightAt(e[12], e[14], e[13] + (o.y ?? 0)) : e[13] + (o.y ?? 0), e[14], Math.atan2(e[8], e[10]) + (o.yaw ?? 0));
    }
  }
}
const nowhere = new THREE.Object3D();
function heightAt(x: number, z: number, or: number): number { const y = (globalThis as any).game?.city?.heightAt?.(x, z); return Number.isFinite(y) ? y : or; }
/** lean of the ground under the animal, nose up = minus. Looked up again only after it moved or turned; a kerb (step) is no slope */
function lean(b: Beast, half: number) {
  if (Math.abs(b.x - b.hx) + Math.abs(b.z - b.hz) < half * 0.4 && Math.abs(b.sy - b.hyaw) < 0.2) return;
  b.hx = b.x; b.hz = b.z; b.hyaw = b.sy;
  const sx = Math.sin(b.sy) * half, sz = Math.cos(b.sy) * half, m = heightAt(b.x, b.z, 0), f = heightAt(b.x + sx, b.z + sz, m), r = heightAt(b.x - sx, b.z - sz, m);
  b.slope = Math.abs(m - b.y) > 0.6 || Math.abs((f + r) / 2 - m) > 0.05 + half * 0.08 ? 0 : Math.max(-0.5, Math.min(0.5, -Math.atan2(f - r, 2 * half)));
}

class Kind {
  data: AnimalData | null = null; near: THREE.InstancedMesh | null = null; far: THREE.InstancedMesh | null = null; loading = false; failed = 0;
  nNear = 0; nFar = 0;
  constructor(readonly name: AnimalKind) {}
  load() {
    if (this.loading || this.data || this.failed > 2) return;
    this.loading = true;
    fetch(`/assets/models/animals/${this.name}.bin`).then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer(); })
      .then((b) => { this.data = parseAnimal(b); })
      .catch((e) => { this.failed++; console.warn(`[AnimalKit] ${this.name} did not load`, e); })
      .finally(() => { this.loading = false; });
  }
  /** instanced mesh of one detail level with room for n */
  mesh(scene: THREE.Scene, lod: 0 | 1, n: number): THREE.InstancedMesh {
    const old = lod ? this.far : this.near; if (old && old.instanceMatrix.count >= n) return old;
    let cap = 16; while (cap < n) cap *= 2;
    const d = this.data!, geo = d.geometry(lod), m = animalMaterials(d, mats);
    geo.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAnim', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const mesh = new THREE.InstancedMesh(geo, m.lit, cap);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); mesh.name = `shared-inst:animal-${this.name}-${lod}`;
    mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.raycast = () => {}; mesh.receiveShadow = true;
    mesh.castShadow = !lod && !IS_MOBILE; mesh.customDepthMaterial = m.depth;
    Object.assign(mesh.userData, { dynamic: true, noCull: true, noSizeCull: true, noLod: true, noBatch: true, alwaysMatrix: true, keepLight: true, hbElem: 1 });
    mesh.count = 0; mesh.visible = false;
    if (old) { old.removeFromParent(); old.geometry.dispose(); old.dispose(); }
    scene.add(mesh); if (lod) this.far = mesh; else this.near = mesh;
    return mesh;
  }
}

class AnimalPool {
  readonly herds = new Set<Herd>();
  private kinds = new Map<AnimalKind, Kind>();
  private scene: THREE.Scene | null = null;
  private last = 0; private polling = false; private broken = 0;
  stats = { ms: 0, animals: 0, near: 0, far: 0, draws: 0 };
  add(h: Herd) { this.herds.add(h); this.kindOf(h.kind).load(); this.poll(); }
  /** never hook from inside a feature's constructor: the phone streamer would think the feature wrapped the renderer */
  private poll() { if (!this.scene && !this.polling && typeof requestAnimationFrame === 'function') { this.polling = true; requestAnimationFrame(this.findScene); } }
  ready(k: AnimalKind) { return animalsOn && !!this.kinds.get(k)?.data && this.broken < 5; }
  private kindOf(k: AnimalKind) { let e = this.kinds.get(k); if (!e) this.kinds.set(k, e = new Kind(k)); return e; }
  /** hook into the scene (like SharedInst): runs after every system's update, right before three walks the scene */
  private findScene = () => {
    this.polling = false; if (this.scene) return;
    for (const h of this.herds) { let p: THREE.Object3D | null = h.owner; while (p?.parent) p = p.parent; if ((p as THREE.Scene)?.isScene) { this.attach(p as THREE.Scene); return; } }
    if (this.herds.size) this.poll();
  };
  private attach(scene: THREE.Scene) {
    this.scene = scene; const self = this, prev = scene.onBeforeRender;
    scene.onBeforeRender = function (this: THREE.Scene, ...a: Parameters<THREE.Scene['onBeforeRender']>) {
      const now = performance.now();
      if (now - self.last > 4 && self.broken < 5) {
        const dt = self.last ? Math.min(0.1, (now - self.last) / 1000) : 0; self.last = now;
        const cam = ((globalThis as any).game?.gfx?.camera ?? a[2]) as THREE.Camera;
        try { self.sync(scene, cam, dt); } catch (e) { if (!self.broken++) console.warn('[AnimalKit] sync failed', e); }
        self.stats.ms += (performance.now() - now - self.stats.ms) * 0.05;
      }
      return prev.apply(this, a);
    };
  }
  /** somebody hid or showed features between two pictures of one frame (SpotFraming): follow now, nobody moves on */
  resync() { const cam = (globalThis as any).game?.gfx?.camera; if (this.scene && cam && this.broken < 5) { this.sync(this.scene, cam, 0); this.last = performance.now() + 30; } }
  private sync(scene: THREE.Scene, cam: THREE.Camera, dt: number) {
    for (const k of this.kinds.values()) { k.nNear = 0; k.nFar = 0; }
    let total = 0;
    if (this.herds.size) {
      _pv.multiplyMatrices(cam.projectionMatrix, _o.copy(cam.matrixWorld).invert()); _fr.setFromProjectionMatrix(_pv); _cam.setFromMatrixPosition(cam.matrixWorld);
      for (const h of this.herds) total += this.herd(h, scene, dt);
    }
    let draws = 0, near = 0, far = 0;
    for (const k of this.kinds.values()) { near += k.nNear; far += k.nFar; draws += this.flush(k.near, k.nNear) + this.flush(k.far, k.nFar); }
    const s = this.stats; s.animals = total; s.near = near; s.far = far; s.draws = draws;
  }
  private flush(m: THREE.InstancedMesh | null, n: number): number {
    if (!m) return 0;
    m.count = n; m.visible = n > 0; if (!n) return 0;
    m.castShadow = m.name.endsWith('-0') && !IS_MOBILE; // FrameGovernor drops the shadow of what is 30 m off, measured to the mesh's origin: ours is the city centre, the near ones stand beside the camera
    const t = m.geometry.attributes.aTint as THREE.InstancedBufferAttribute, a = m.geometry.attributes.aAnim as THREE.InstancedBufferAttribute;
    m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true;
    t.clearUpdateRanges(); t.addUpdateRange(0, n * 3); t.needsUpdate = true;
    a.clearUpdateRanges(); a.addUpdateRange(0, n * 3); a.needsUpdate = true;
    return 1;
  }
  /** move the animation of one herd on and put what the camera sees into the buffers */
  private herd(h: Herd, scene: THREE.Scene, dt: number): number {
    const k = this.kindOf(h.kind), d = k.data; if (!d) return 0;
    let p: THREE.Object3D | null = h.owner; while (p && p !== scene) { if (!p.visible) return 0; p = p.parent; }
    if (!p) { if ((h.lost += dt) > 90) h.dispose(); return 0; } // the feature is gone and did not dispose()
    h.lost = 0;
    if (h.src) { h.src.hide(scene); h.src.read(h, scene); }
    let n = 0;
    for (const b of h.beasts) {
      if (!b.on) continue;
      n++;
      const dx = b.x - _cam.x, dy = b.y - _cam.y, dz = b.z - _cam.z, dist = Math.sqrt(dx * dx + dy * dy + dz * dz), size = d.back * b.scale;
      if (dist > size * FAR_K) { b.px = b.x; b.pz = b.z; continue; }
      this.step(b, d, dt);
      _sph.center.set(b.x, b.y + size * 0.6, b.z); _sph.radius = size * 1.6;
      if (dist > 12 && !_fr.intersectsSphere(_sph)) continue;
      const lod = dist < size * NEAR_K + 5 && k.nNear < NEAR_CAP ? 0 : 1, j = lod ? k.nFar++ : k.nNear++;
      const old = lod ? k.far : k.near; let m = old;
      if (!m || m.instanceMatrix.count <= j) { m = k.mesh(scene, lod, j + 1); if (old) this.copy(old, m, j); }
      if (!lod) lean(b, size * 0.45); b.pitch += (b.slope - b.pitch) * Math.min(1, dt * 6);
      _q.setFromAxisAngle(_up, b.sy); if (b.pitch) _q.multiply(_qp.setFromAxisAngle(_right, b.pitch)); _m.compose(_p.set(b.x, b.y, b.z), _q, _s.set(b.scale, b.scale, b.scale)).toArray(m.instanceMatrix.array as Float32Array, j * 16);
      const t = m.geometry.attributes.aTint.array as Float32Array, a = m.geometry.attributes.aAnim.array as Float32Array;
      t[j * 3] = b.r; t[j * 3 + 1] = b.g; t[j * 3 + 2] = b.b;
      a[j * 3] = this.column(d, b); a[j * 3 + 1] = b.fromU; a[j * 3 + 2] = b.mix >= 1 ? 1 : b.mix * b.mix * (3 - 2 * b.mix);
    }
    return n;
  }
  private copy(a: THREE.InstancedMesh, b: THREE.InstancedMesh, n: number) {
    (b.instanceMatrix.array as Float32Array).set((a.instanceMatrix.array as Float32Array).subarray(0, n * 16));
    for (const q of ['aTint', 'aAnim']) (b.geometry.attributes[q].array as Float32Array).set((a.geometry.attributes[q].array as Float32Array).subarray(0, n * 3));
  }
  /** column of the animation table for what the animal does now */
  private column(d: AnimalData, b: Beast): number {
    const c: Clip = b.gait === 0 ? (b.sit && d.clips.sit) || d.clips.idle : d.clips[GAITS[b.gait - 1]]!, f = b.gait === 0 ? b.idle : b.phase;
    return (c.at + f * c.n + 0.5) / d.width;
  }
  private step(b: Beast, d: AnimalData, dt: number) {
    if (dt <= 0) return;
    let mx = b.x - b.px, mz = b.z - b.pz, dist = Math.hypot(mx, mz); b.px = b.x; b.pz = b.z;
    if (dist > 2 + 30 * dt) { dist = mx = mz = 0; b.sy = b.yaw; } // moved to a new place, not walked there
    if (dist < 1e-6 && b.hint > 0) { dist = b.hint * dt; mx = Math.sin(b.yaw) * dist; mz = Math.cos(b.yaw) * dist; }
    let off = (b.yaw - b.sy) % TAU; if (off > Math.PI) off -= TAU; else if (off < -Math.PI) off += TAU;
    const turn = off * Math.min(1, dt * 9); b.sy += turn;
    if (dist < 1e-5 && Math.abs(turn) > 0.5 * dt) dist = Math.min(1.2, Math.abs(turn) / dt * 0.4) * d.leg * dt; // turning on the spot takes steps
    b.v += (dist / dt - b.v) * Math.min(1, dt * 7);
    // gait from speed for the size of the animal, with a margin so that it does not flip between two
    const fr = b.v / Math.sqrt(9.8 * d.leg * b.scale); let g = b.gait;
    while (g < 3 && fr > SPEEDS[g] * 1.12) g++;
    while (g > 0 && fr < SPEEDS[g - 1] * 0.88) g--;
    if (g !== b.gait && b.mix >= 1) { b.fromU = this.column(d, b); b.from = b.gait; if (g === 0) b.idle = Math.random() * 0.38; b.gait = g; b.mix = 0; }
    if (b.mix < 1) b.mix = Math.min(1, b.mix + dt / (b.gait === 0 || b.from === 0 ? 0.32 : 0.2));
    if (b.gait > 0) {
      const back = mx * Math.sin(b.sy) + mz * Math.cos(b.sy) < -dist * 0.5 ? -1 : 1;
      b.phase = (b.phase + back * dist / (d.clips[GAITS[b.gait - 1]]!.stride * b.scale) + 1) % 1;
    } else b.idle = (b.idle + dt * b.rate / ((b.sit && d.clips.sit) || d.clips.idle).sec) % 1;
  }
  debug() { const l: Record<string, string> = {}; for (const k of this.kinds.values()) l[k.name] = `${k.data ? 'ok' : k.loading ? 'loading' : 'failed'} near ${k.nNear} far ${k.nFar}`; return { on: animalsOn, active: true, visible: this.stats.draws > 0, herds: this.herds.size, ...this.stats, ms: +this.stats.ms.toFixed(3), kinds: l }; }
}
const kit = new AnimalPool();
(globalThis as any).__animals = kit;

/** n animals of one kind that you place with setAt() */
export function herd(kind: AnimalKind, n: number, o: HerdOpts): Herd { return new Herd(kind, n, o.owner, o); }
/** real animals in place of box animals that a feature already builds and moves (see B above) */
export function dress(t: DressTarget, kind: AnimalKind, o: DressOpts = {}): Herd {
  const s = new Source(t, o); let own: THREE.Object3D | null = o.owner ?? null;
  // without an owner: the top object of the feature (the old object's own visibility is read per animal)
  if (!own) { own = t instanceof InstBatch ? (t as unknown as { owner: THREE.Object3D }).owner : Array.isArray(t) ? t[0] : t; while (own?.parent && !(own.parent as THREE.Scene).isScene) own = own.parent; }
  return new Herd(kind, s.size, own, o, s);
}
