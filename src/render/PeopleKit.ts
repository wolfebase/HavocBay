import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { BLOCK, HALF, PITCH, SLAB } from '../world/Layout';
import { randomLook, type LookKind } from '../entities/CharacterModel';
import { Source, type DressOpts, type DressTarget } from './AnimalKit';
import { bakeBody, bakeStat, folkTex, lap, pause, ROWS, type Act, type ClipName, type FolkBody, type FolkLook } from './PeopleBake';

/**
 * PeopleKit - real people for every crowd of the city: the game's own characters (all hair, clothes, hats, builds) as instances. Two bodies x two detail
 * levels = 4 draws for ALL crowds together, animation on the graphics card (PeopleBake.ts), 0 draws when nobody is in view.
 *
 * A) you move them yourself:
 *      this.folk = crowd('casual', 12, { owner: this.group });          // constructor. Kinds: casual business beach worker gang police
 *      this.folk.setAt(i, x, y, z, yaw);                                 // update(): y = ground, yaw as atan2(dx, dz); walks or runs by how fast you move it
 *      this.folk.act(i, 'cheer');                                        // what they do while they stand still; dispose(): this.folk.dispose()
 * B) the feature already has box people (InstancedMesh, inst.batch, or one Object3D each): ONE line, everything else stays
 *      this.folk = dressPeople(this.people, 'casual', { owner: this.group });
 *    Options: still: (i) => boolean for riders of something that moves; act, one or (i) => one of (stand cheer clap sit sitTalk talk work kneel dance swim lie; games, with sport: true: shoot dribble ready swing), look: (i) => ({ top: 0xff0000 }) for uniforms and teams (scarf: 0xff0000; legs: 'shorts', socks: 0xffffff), women (share, 0.5), yaw, y, scale, fixed, also, trial.
 * Off: CROWDS_LIVE below or ?crowds=0. trial: true = real only with ?crowds=1. Numbers: __folk.debug()
 */
const CROWDS_LIVE: boolean = true;
const asked = typeof location === 'undefined' ? null : /[?&]crowds=([01])/.exec(location.search);
export const crowdsOn = asked ? asked[1] === '1' : CROWDS_LIVE;
export const crowdTrial = asked?.[1] === '1';
export interface CrowdOpts { owner: THREE.Object3D; scale?: number; act?: Act | ((i: number) => Act); /** these never walk by themselves (riders in a tram, on a boat) */ still?: (i: number) => boolean; look?: (i: number) => Partial<FolkLook>; women?: number; /** never folds the arms (players, guards on the move) */ alert?: boolean; /** ball games: jumps are kept (else a hop counts as a box person's step), the legs turn into a sidestep */ sport?: boolean; trial?: boolean }
export type DressPeopleOpts = Partial<CrowdOpts> & Pick<DressOpts, 'yaw' | 'y' | 'also' | 'only' | 'fixed' | 'ground'>;

const NEAR_CAP = IS_MOBILE ? 0 : 40, NEAR = 26, FAR = IS_MOBILE ? 110 : 260, TAU = Math.PI * 2;
const STANDS: ClipName[] = ['stand1', 'stand2', 'stand3'], stance = (alert: boolean) => STANDS[(Math.random() * (alert ? 2 : 3)) | 0]; // stand3 folds the arms
const once = (c: string) => c === 'shoot' || c === 'swing', KEEP = new Set<Act>(['swim', 'lie', 'skate', 'blade', 'row', 'cycle', 'horn', 'drum']), fixed = (a: Act) => KEEP.has(a), march = (a: Act) => a === 'horn' || a === 'drum';
const gait = (c: ClipName) => c === 'walk' || c === 'stroll' || c === 'run' || c === 'dribbleWalk' || c === 'dribbleRun';
const _m = new THREE.Matrix4(), _o = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _cam = new THREE.Vector3(), _sph = new THREE.Sphere(), _fr = new THREE.Frustum(), _pv = new THREE.Matrix4();

/** many features put people at road height on a pavement that is SLAB higher: how much to raise them (same rule as CharacterModel.toSlab) */
function kerb(x: number, y: number, z: number): number {
  if (y <= -0.03 || y >= SLAB - 0.03) return 0;
  const i = Math.floor(x / PITCH), j = Math.floor(z / PITCH); if (i < -HALF || i >= HALF || j < -HALF || j >= HALF) return 0;
  const a = BLOCK / 2 - Math.abs(x - (i + 0.5) * PITCH), b = BLOCK / 2 - Math.abs(z - (j + 0.5) * PITCH);
  return a > 0 && b > 0 && (a > 3 || b > 3 || (3 - a) * (3 - a) + (3 - b) * (3 - b) < 9) ? SLAB - y : 0;
}

class Person {
  x = 0; y = 0; z = 0; yaw = 0; scale = 1; base = 1; on = false; set = false; px = 0; pz = 0; sy = 0; v = 0; hint = -1;
  female = false; still = false; alert = false; sport = false; gy = 0; lift = -1; row = -1; look: FolkLook | null = null; act: Act = 'stand'; clip: ClipName = 'stand1'; walk: ClipName = Math.random() < 0.55 ? 'walk' : 'stroll';
  beat = -1; tilt: THREE.Quaternion | null = null; phase = Math.random(); rate = 0.86 + Math.random() * 0.28; fromU = 0; mix = 1; fade = 0.3; hold = Math.random() * 9;
}

export class Crowd {
  readonly beasts: Person[] = [];
  /** called when everybody stands where this frame shows them: place what they hold (hand) */ after: (() => void) | null = null;
  disposed = false; lost = 0; near = false; private live: boolean;
  constructor(readonly kind: LookKind, n: number, public owner: THREE.Object3D, o: Partial<CrowdOpts>, readonly src: Source | null = null) {
    for (let i = 0; i < n; i++) {
      const p = new Person(), extra = o.look?.(i); p.female = Math.random() < (o.women ?? 0.5); p.look = { ...randomLook(kind, p.female), ...extra };
      p.base = p.scale = (o.scale ?? 1) * (0.955 + Math.random() * 0.09); p.act = (typeof o.act === 'function' ? o.act(i) : o.act) ?? 'stand'; p.still = o.still?.(i) ?? false; p.alert = !!o.alert; p.sport = !!o.sport; p.clip = stance(p.alert); if (p.act !== 'stand') p.clip = p.act; this.beasts.push(p);
    }
    this.live = crowdsOn && (!o.trial || crowdTrial); if (this.live) pool.add(this); else if (crowdsOn) pool.held.add(this);
  }
  /** loaded, dressed and drawn: hide your own fallback when this is true */
  get ready() { return this.live && !this.disposed && pool.ready && this.beasts.every((p) => p.row >= 0); }
  get count() { return this.beasts.length; }
  setAt(i: number, x: number, y: number, z: number, yaw: number, speed = -1) {
    const b = this.beasts[i]; if (!b || !Number.isFinite(x + y + z + yaw)) return;
    b.x = x; b.y = y; b.z = z; b.yaw = yaw; b.hint = speed; b.on = true; if (!b.set) { b.set = true; b.gy = y; b.px = x; b.pz = z; b.sy = yaw; }
  }
  setVisible(i: number, v: boolean) { const b = this.beasts[i]; if (b) b.on = v && b.set; }
  setScale(i: number, s: number) { const b = this.beasts[i]; if (b) b.scale = s; }
  /** tests only: switch a trial crowd on */
  wake() { if (!this.live && !this.disposed) { this.live = true; pool.held.delete(this); pool.add(this); } }
  /** what person i (or everybody: -1) does while standing still */
  act(i: number, a: Act) { if (i < 0) for (const b of this.beasts) b.act = a; else if (this.beasts[i]) this.beasts[i].act = a; }
  /** where in its round (0..1) the pose of person i is, every frame: a crew in time, pedals at the bicycle's speed */
  beat(i: number, k: number) { const b = this.beasts[i]; if (b) b.beat = ((k % 1) + 1) % 1; }
  /** the whole body leans with what carries it (all of its rotation, yaw too); null = upright again */
  tilt(i: number, q: THREE.Quaternion | null) { const b = this.beasts[i]; if (b) b.tilt = q ? (b.tilt ?? new THREE.Quaternion()).copy(q) : null; }
  /** the right hand of person i in the world (y along a racket; horn, drum: the instrument), for something you draw yourself; part 1, 2: left, right sole or (row) fist. false = not drawn */
  hand(i: number, out: THREE.Matrix4, part: 0 | 1 | 2 = 0): boolean { const b = this.beasts[i]; return !!b && b.on && this.ready && pool.hand(b, out, part); }
  dispose() { if (this.disposed) return; this.disposed = true; this.src?.restore(); pool.remove(this); }
}

class FolkPool {
  readonly crowds = new Set<Crowd>(); /** trial crowds that are off */ readonly held = new Set<Crowd>();
  private bodies: FolkBody[] = []; private loading = false; private failed = ''; private scene: THREE.Scene | null = null; private polling = false; private last = 0; private broken = 0;
  private free: number[] = []; private next = 0; private meshes: (THREE.InstancedMesh | null)[] = [null, null, null, null]; private n = [0, 0, 0, 0];
  stats = { ms: 0, people: 0, near: 0, far: 0, draws: 0, bakeMs: 0, warmMs: 0 };
  private newRow() { return this.free.pop() ?? (this.next < ROWS ? this.next++ : -1); }
  get ready() { return this.bodies.length === 2 && this.broken < 5; }
  add(c: Crowd) { this.crowds.add(c); this.poll(); }
  remove(c: Crowd) { this.crowds.delete(c); this.held.delete(c); for (const p of c.beasts) if (p.row >= 0) { this.free.push(p.row); p.row = -1; } }
  /** never hook from inside a feature's constructor (see AnimalKit) */
  private poll() { if (!this.scene && !this.polling && typeof requestAnimationFrame === 'function') { this.polling = true; requestAnimationFrame(this.find); } }
  private find = () => {
    this.polling = false; if (this.scene) return;
    for (const c of this.crowds) { let p: THREE.Object3D | null = c.owner; while (p?.parent) p = p.parent; if ((p as THREE.Scene)?.isScene) { this.attach(p as THREE.Scene); return; } }
    if (this.crowds.size) this.poll();
  };
  private load() {
    if (this.loading || this.failed || this.bodies.length) return; this.loading = true; const t = performance.now();
    void (async () => { const man = await bakeBody(false), woman = await bakeBody(true); this.stats.bakeMs = Math.round(performance.now() - t); await this.warm([man, woman]); this.bodies.push(man, woman); })()
      .catch((e) => { this.failed = String(e); console.warn('[PeopleKit] bodies', e); }).finally(() => { this.loading = false; });
  }
  /** build the shader before the first crowd shows (parallel compile, as MeshMerge does), in small steps: lights of the scene, textures, one body at a time */
  private async warm(bodies: FolkBody[]) {
    const gfx = (globalThis as any).game?.gfx, R = gfx?.renderer as THREE.WebGLRenderer | undefined, scene = this.scene; if (!R || !scene) return;
    const t0 = performance.now(), cam = gfx.camera as THREE.Camera, lights: THREE.Object3D[] = [], todo: THREE.Object3D[] = [scene]; let t = t0;
    while (todo.length) { // three would walk the whole city in one go to find them
      const o = todo.pop()!; if (!o.visible) continue; if ((o as THREE.Light).isLight && o.layers.test(cam.layers)) lights.push(o); for (const c of o.children) todo.push(c);
      if (performance.now() - t > 2) { lap('find lights', t); await pause(); t = performance.now(); }
    }
    const lit = Object.create(scene) as THREE.Scene; lit.traverseVisible = (f) => { for (const l of lights) f(l); };
    for (const x of [folkTex, ...bodies.map((b) => b.table)]) { await pause(); t = performance.now(); R.initTexture(x); lap('texture', t); }
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType }), jobs: Promise<unknown>[] = [], made: THREE.InstancedMesh[] = [];
    for (const b of bodies) {
      await pause(); t = performance.now(); const g = new THREE.BufferGeometry(); for (const k in b.geos[1].attributes) g.setAttribute(k, b.geos[1].attributes[k]); g.setIndex(b.geos[1].index);
      g.setAttribute('aAnim', new THREE.InstancedBufferAttribute(new Float32Array(4), 4)); const m = new THREE.InstancedMesh(g, b.lit, 1), prev = R.getRenderTarget(); m.receiveShadow = true; made.push(m);
      R.setRenderTarget(rt); try { jobs.push(R.compileAsync(m, cam, lit).catch(() => 0)); } catch { /* compiled when first drawn */ } finally { R.setRenderTarget(prev); }
      lap('shader start', t);
    }
    await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, 20000))]);
    this.stats.warmMs = Math.round(performance.now() - t0); rt.dispose(); for (const m of made) m.dispose();
  }
  private attach(scene: THREE.Scene) {
    this.scene = scene; const self = this, prev = scene.onBeforeRender;
    scene.onBeforeRender = function (this: THREE.Scene, ...a: Parameters<THREE.Scene['onBeforeRender']>) {
      const now = performance.now();
      if (now - self.last > 4 && self.broken < 5) {
        const dt = self.last ? Math.min(0.1, (now - self.last) / 1000) : 0; self.last = now;
        try { self.sync(scene, ((globalThis as any).game?.gfx?.camera ?? a[2]) as THREE.Camera, dt); } catch (e) { if (!self.broken++) console.warn('[PeopleKit] sync failed', e); }
        self.stats.ms += (performance.now() - now - self.stats.ms) * 0.05;
      }
      return prev.apply(this, a);
    };
  }
  /** somebody hid or showed features between two pictures of one frame (SpotFraming): follow now, nobody moves on */
  resync() { const cam = (globalThis as any).game?.gfx?.camera; if (this.scene && cam && this.broken < 5) { this.sync(this.scene, cam, 0); this.last = performance.now() + 30; } }
  private sync(scene: THREE.Scene, cam: THREE.Camera, dt: number) {
    if (!this.crowds.size && !this.stats.people) return;
    this.n[0] = this.n[1] = this.n[2] = this.n[3] = 0; let total = 0, budget = 6; const t0 = performance.now(); // new people dressed per frame: 6, or 2 ms
    _pv.multiplyMatrices(cam.projectionMatrix, _o.copy(cam.matrixWorld).invert()); _fr.setFromProjectionMatrix(_pv); _cam.setFromMatrixPosition(cam.matrixWorld);
    for (const c of this.crowds) {
      let p: THREE.Object3D | null = c.owner, vis = true; while (p && p !== scene) { if (!p.visible) vis = false; p = p.parent; }
      if (!p) { if ((c.lost += dt) > 90) c.dispose(); continue; } c.lost = 0; if (!vis) continue;
      if (!this.bodies.length) { this.load(); continue; }
      if (c.src) c.src.read(c, scene);
      if (!c.near) { for (const b of c.beasts) if (b.on && Math.abs(b.x - _cam.x) < FAR && Math.abs(b.z - _cam.z) < FAR) { c.near = true; break; } if (!c.near) continue; } // dressed when first come near
      let dressed = true;
      for (const b of c.beasts) if (b.row < 0) { if (budget <= 0 || performance.now() - t0 > 2) { dressed = false; break; } const r = this.newRow(); if (r < 0) { dressed = false; break; } budget--; const t = performance.now(); this.bodies[b.female ? 1 : 0].dress(r, b.look!); b.row = r; lap('dress one', t); }
      if (!dressed) continue;
      c.src?.hide(scene);
      total += this.crowd(c, scene, dt); c.after?.();
    }
    let draws = 0;
    for (let i = 0; i < 4; i++) { const m = this.meshes[i], n = this.n[i]; if (!m) continue; m.count = n; m.visible = n > 0; if (!n) continue; draws++;
      m.castShadow = !(i & 1) && !IS_MOBILE; // FrameGovernor drops the shadow of what is 30 m off, measured to the mesh's origin: ours is the city centre, the near ones stand beside the camera
      const a = m.geometry.attributes.aAnim as THREE.InstancedBufferAttribute; m.instanceMatrix.clearUpdateRanges(); m.instanceMatrix.addUpdateRange(0, n * 16); m.instanceMatrix.needsUpdate = true; a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
    lap('sync', t0); const s = this.stats; s.people = total; s.near = this.n[0] + this.n[2]; s.far = this.n[1] + this.n[3]; s.draws = draws;
  }
  private crowd(c: Crowd, scene: THREE.Scene, dt: number): number {
    let n = 0;
    for (const b of c.beasts) {
      if (!b.on) continue; n++;
      const dx = b.x - _cam.x, dy = b.y - _cam.y, dz = b.z - _cam.z, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > FAR) { b.px = b.x; b.pz = b.z; continue; }
      const body = this.bodies[b.female ? 1 : 0]; this.step(b, body, dt);
      _sph.center.set(b.x, b.y + 0.95 * b.scale, b.z); _sph.radius = 1.3 * b.scale; if (d > 10 && !_fr.intersectsSphere(_sph)) continue;
      const lod = d < NEAR && this.n[0] + this.n[2] < NEAR_CAP ? 0 : 1, k = (b.female ? 2 : 0) + lod, j = this.n[k]++, m = this.mesh(scene, k, body, lod, j + 1), a = m.geometry.attributes.aAnim.array as Float32Array;
      if (b.tilt) _q.copy(b.tilt); else _q.setFromAxisAngle(_up, b.sy); _m.compose(_p.set(b.x, b.gy + b.lift, b.z), _q, _s.setScalar(b.scale)).toArray(m.instanceMatrix.array as Float32Array, j * 16);
      a[j * 4] = this.column(body, b); a[j * 4 + 1] = b.fromU; a[j * 4 + 2] = b.mix >= 1 ? 1 : b.mix * b.mix * (3 - 2 * b.mix); a[j * 4 + 3] = b.row;
    }
    return n;
  }
  private mesh(scene: THREE.Scene, k: number, body: FolkBody, lod: number, n: number): THREE.InstancedMesh {
    const old = this.meshes[k]; if (old && old.instanceMatrix.count >= n) return old;
    let cap = lod ? 512 : 64; while (cap < n) cap *= 2;
    // the body itself is shared, not copied: a bigger batch sends nothing but its new places to the graphics card
    const shape = body.geos[lod], g = new THREE.BufferGeometry(); for (const a in shape.attributes) g.setAttribute(a, shape.attributes[a]); g.setIndex(shape.index); g.setAttribute('aAnim', new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage)); g.boundingSphere = body.geos[lod].boundingSphere;
    const m = new THREE.InstancedMesh(g, body.lit, cap); m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); m.name = `shared-inst:folk-${body.female ? 'woman' : 'man'}-${lod}`;
    m.frustumCulled = false; m.matrixAutoUpdate = false; m.raycast = () => {}; m.receiveShadow = true; m.castShadow = !lod && !IS_MOBILE; m.customDepthMaterial = body.depth;
    Object.assign(m.userData, { dynamic: true, noCull: true, noSizeCull: true, noLod: true, noBatch: true, alwaysMatrix: true, keepLight: true, hbElem: 1 });
    if (old) { (m.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array); (g.attributes.aAnim.array as Float32Array).set(old.geometry.attributes.aAnim.array as Float32Array); old.removeFromParent(); for (const a in shape.attributes) old.geometry.deleteAttribute(a); old.geometry.setIndex(null); old.geometry.dispose(); old.dispose(); }
    scene.add(m); this.meshes[k] = m; return m;
  }
  private column(body: FolkBody, b: Person): number { const c = body.clips[b.clip]; return (c.at + b.phase * c.n + 0.5) / body.width; }
  hand(b: Person, out: THREE.Matrix4, part: number): boolean {
    const body = this.bodies[b.female ? 1 : 0], c = body.clips[b.clip], u = c.at + b.phase * c.n, j = Math.floor(u), k = u - j, h = body.hand, e = _o.elements, at = j * 48 + part * 16;
    for (let q = 0; q < 16; q++) e[q] = h[at + q] * (1 - k) + h[at + 48 + q] * k;
    out.compose(_p.set(b.x, b.gy + b.lift, b.z), b.tilt ? _q.copy(b.tilt) : _q.setFromAxisAngle(_up, b.sy), _s.setScalar(b.scale)).multiply(_o); return true;
  }
  private to(b: Person, body: FolkBody, clip: ClipName, fade: number) {
    if (clip === b.clip || b.mix < 1 && !once(clip)) return; const keep = gait(clip) && gait(b.clip);
    b.fromU = this.column(body, b); b.clip = clip; b.mix = 0; b.fade = fade; if (once(clip)) b.phase = 0; else if (!keep) b.phase = Math.random();
  }
  private step(b: Person, body: FolkBody, dt: number) {
    if (dt <= 0) { if (b.lift < 0) b.lift = 0; return; }
    let mx = b.x - b.px, mz = b.z - b.pz, dist = Math.hypot(mx, mz); b.px = b.x; b.pz = b.z;
    // box people hopped as their walk: stand on the lowest height of the last moment
    if (b.sport || b.y <= b.gy || b.y - b.gy > 0.5) b.gy = b.y; else b.gy += (b.y - b.gy) * Math.min(1, dt * 1.2);
    if (dist > 2 + 30 * dt) { dist = mx = mz = 0; b.sy = b.yaw; }
    const up = b.still || fixed(b.act) && !march(b.act) || b.act === 'sit' || b.act === 'sitTalk' ? 0 : kerb(b.x, b.gy, b.z); b.lift = b.lift < 0 || dist > 2 ? up : b.lift + (up - b.lift) * Math.min(1, dt * 12);
    if (b.still) { dist = 0; if (b.v > 0) b.v = 0; b.sy = b.yaw; }
    if (dist < 1e-6 && b.hint > 0) { dist = b.hint * dt; mx = Math.sin(b.yaw) * dist; mz = Math.cos(b.yaw) * dist; }
    let want = b.yaw; if (b.sport && b.v > 0.4 && dist > 1e-5) { let r = (Math.atan2(mx, mz) - b.yaw) % TAU; if (r > Math.PI) r -= TAU; else if (r < -Math.PI) r += TAU; if (Math.abs(r) > 2) r -= Math.sign(r) * Math.PI; want += Math.max(-0.9, Math.min(0.9, r)); }
    let off = (want - b.sy) % TAU; if (off > Math.PI) off -= TAU; else if (off < -Math.PI) off += TAU; b.sy += off * Math.min(1, dt * 8);
    b.v += (dist / dt - b.v) * Math.min(1, dt * 6);
    const v = b.v / b.scale, going = gait(b.clip), ball = b.act === 'dribble', run = b.clip === 'run' || b.clip === 'dribbleRun' ? v > 1.9 : v > 2.3;
    if (once(b.act)) this.to(b, body, b.act as ClipName, 0.1);
    else if (fixed(b.act)) this.to(b, body, b.act as ClipName, 0.35);
    else if (v > (going ? 0.12 : 0.22)) this.to(b, body, run ? ball ? 'dribbleRun' : 'run' : ball ? 'dribbleWalk' : b.walk, going ? 0.2 : 0.28);
    else if (going || b.act !== 'stand' && b.clip !== b.act || b.act === 'stand' && !STANDS.includes(b.clip)) this.to(b, body, b.act === 'stand' ? stance(b.alert) : b.act, 0.35);
    else if (b.act === 'stand' && (b.hold -= dt) < 0) { b.hold = 6 + Math.random() * 11; this.to(b, body, stance(b.alert), 0.8); }
    if (b.mix < 1) b.mix = Math.min(1, b.mix + dt / b.fade);
    const c = body.clips[b.clip];
    if (b.beat >= 0) b.phase = b.beat;
    else if (c.speed) { const back = mx * Math.sin(b.sy) + mz * Math.cos(b.sy) < -dist * 0.5 ? -1 : 1; b.phase = (b.phase + back * dist / (c.speed * c.sec * b.scale) + 1) % 1; }
    else if (once(b.clip)) b.phase = Math.min(1 - 1 / c.n, b.phase + dt / c.sec);
    else b.phase = (b.phase + dt * b.rate / c.sec) % 1;
  }
  debug() { return { on: crowdsOn, active: true, visible: this.stats.draws > 0, ready: this.ready, failed: this.failed, crowds: this.crowds.size, rows: this.next - this.free.length, ...this.stats, ms: +this.stats.ms.toFixed(3), steps: { ...bakeStat }, held: this.held.size, tris: this.bodies.map((b) => b.tris) }; }
}
const pool = new FolkPool(); void folkTex;
(globalThis as any).__folk = pool;

/** n people that you place with setAt() */
export function crowd(kind: LookKind, n: number, o: CrowdOpts): Crowd { return new Crowd(kind, n, o.owner, o); }
/** real people in place of box people that a feature already builds and moves (B above) */
export function dressPeople(t: DressTarget, kind: LookKind, o: DressPeopleOpts = {}): Crowd {
  const s = new Source(t, o); let own: THREE.Object3D | null = o.owner ?? null;
  if (!own) { own = Array.isArray(t) ? t[0] : (t as THREE.Object3D).isObject3D ? t as THREE.Object3D : (t as unknown as { owner: THREE.Object3D }).owner; while (own?.parent && !(own.parent as THREE.Scene).isScene) own = own.parent; }
  return new Crowd(kind, s.size, own, o, s);
}
