import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { INTERIORS, type Interior } from '../world/Interiors';

/**
 * Character culler. Features place thousands of animated, skinned characters (every CharacterModel is a ~22-65 bone rig)
 * all over the map; measured on the rig they were ~75 % of the scene graph (75k of 107k nodes), and three re-multiplied
 * every bone's world matrix every frame (scene.updateMatrixWorld ~32 ms on the rig) and walked them in the main pass and
 * in every shadow cascade, mostly for characters behind the camera or far away.
 *
 * A "unit" is the lowest common ancestor of a SkinnedMesh and its skeleton's root bone (one per character, found
 * automatically, so every future feature is covered). Each frame, right before gfx.render and with the final camera:
 *  - culled = farther than FAR (+radius), or outside the view frustum (sphere grown by a shadow margin) and farther
 *    than NEAR_KEEP;
 *  - a culled unit is hidden for the duration of gfx.render only (gameplay code never sees `visible` change) and its
 *    subtree skips updateMatrixWorld (the unit node itself still updates, so its position stays current);
 *  - AnimationMixers whose root holds a culled unit bank their dt and skip the update; the banked time is applied the
 *    next time the unit's owner updates it after it comes back (one frame later).
 *  - indoors: a unit inside an interior room's box while the camera is outside that room is culled unless the camera is
 *    in front of one of the room's openings (glass / doorway, outward normal) within INDOOR_VIEW m. Rooms without
 *    recorded openings are never treated this way.
 * Opt-out: `userData.noCull = true` on the unit or any ancestor. Kill switch: game.charCull.enabled = false.
 */
const INDOOR_VIEW = 70;
const FAR = 170, HYST = 15, NEAR_KEEP = 28, SHADOW_MARGIN = 10, MAX_R = 40, SCAN_S = 4;
const protoUMW = THREE.Object3D.prototype.updateMatrixWorld;
const protoMixerUpdate = THREE.AnimationMixer.prototype.update;

interface Unit {
  /** o: unit root (skip / hide node); c: the rig's top bone (where the character really is: some features move bones) */
  o: THREE.Object3D; c: THREE.Object3D; r: number; off: THREE.Vector3; room: Interior | null; roomAt: number; culled: boolean; force: boolean; seen: number;
  fn: (force?: boolean) => void; prev: ((force?: boolean) => void) | null; mixers: THREE.AnimationMixer[];
  /** largest shadow-casting mesh radius (world, m) as the sun's caster test sees it; -1 = not measured yet; 0 = no caster */
  meshR: number;
}

const units = new WeakMap<THREE.Object3D, Unit>();
const _v = new THREE.Vector3();
const _s = new THREE.Sphere();
const _f = new THREE.Frustum();
const _m = new THREE.Matrix4();
const _mi = new THREE.Matrix4();
const _p = new THREE.Vector3();

function selfOnly(o: THREE.Object3D, force?: boolean): boolean {
  if (o.matrixAutoUpdate) o.updateMatrix();
  if (o.matrixWorldNeedsUpdate || force) {
    if (o.matrixWorldAutoUpdate) {
      if (o.parent === null) o.matrixWorld.copy(o.matrix);
      else o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix);
    }
    o.matrixWorldNeedsUpdate = false;
    return true;
  }
  return false;
}

/** the interior room whose box holds p (null: outdoors). Rooms without openings are ignored. */
function roomAt(p: THREE.Vector3): Interior | null {
  for (let i = 0; i < INTERIORS.length; i++) {
    const r = INTERIORS[i];
    if (!r.windows || r.windows.length < 6) continue;
    if (p.x > r.min.x && p.x < r.max.x && p.y > r.min.y - 0.5 && p.y < r.max.y && p.z > r.min.z && p.z < r.max.z) return r;
  }
  return null;
}
/** camera inside the room (2 m pad), or in front of one of its openings within INDOOR_VIEW m */
function canSee(r: Interior, x: number, y: number, z: number): boolean {
  const P = 2;
  if (x > r.min.x - P && x < r.max.x + P && y > r.min.y - P && y < r.max.y + P && z > r.min.z - P && z < r.max.z + P) return true;
  const w = r.windows;
  for (let i = 0; i + 5 < w.length; i += 6) {
    const dx = x - w[i], dy = y - w[i + 1], dz = z - w[i + 2];
    if (dx * w[i + 3] + dz * w[i + 4] < -0.5) continue; // behind this opening's plane
    if (dx * dx + dy * dy + dz * dz < INDOOR_VIEW * INDOOR_VIEW) return true;
  }
  return false;
}

let mixerPatched = false;
let globalEnabled = true;
function patchMixer() {
  if (mixerPatched) return;
  mixerPatched = true;
  THREE.AnimationMixer.prototype.update = function (this: THREE.AnimationMixer & { __hbU?: Unit | null; __hbAcc?: number; __hbN?: number }, dt: number) {
    try {
      if (globalEnabled) {
        let u = this.__hbU;
        if (u && units.get(u.o) !== u) u = undefined; // that unit was released (left the scene / culler toggled)
        if (u === undefined || (u === null && ((this.__hbN = (this.__hbN ?? 0) + 1) % 120) === 0)) {
          u = null;
          const root = this.getRoot() as THREE.Object3D;
          if (root && (root as any).isObject3D) {
            for (let p: THREE.Object3D | null = root; p && !u; p = p.parent) { const k = units.get(p); if (k) u = k; } // unit above the mixer root
            const st: THREE.Object3D[] = u ? [] : [root];
            while (st.length && !u) { const x = st.pop()!; const k = units.get(x); if (k) u = k; else for (const c of x.children) st.push(c); }
          }
          this.__hbU = u;
          if (u && !u.mixers.includes(this)) u.mixers.push(this);
        }
        // culled: bank the time; still run one real update per ~second so clip-end events / one-shots never stall
        if (u && u.culled) { const acc = (this.__hbAcc ?? 0) + dt; if (acc < 1) { this.__hbAcc = acc; return this; } this.__hbAcc = 0; return protoMixerUpdate.call(this, acc); }
      }
      if (this.__hbAcc) { dt += this.__hbAcc; this.__hbAcc = 0; }
    } catch { /* fall through to a normal update */ }
    return protoMixerUpdate.call(this, dt);
  };
}

export class CharCull implements System {
  enabled = true;
  private list: Unit[] = [];
  private scanT = 1;
  private gen = 0;
  private hid: THREE.Object3D[] = [];
  private stats = { units: 0, culled: 0, far: 0, offscreen: 0, indoor: 0, skipped: 0, scanMs: 0, decideMs: 0 };
  private frame = 0;
  /** per frame: can the camera see into this room (inside it, or in front of an opening and near enough) */
  private roomSeen = new Map<Interior, boolean>();

  constructor(private game: Game) {
    (game as any).charCull = this;
    patchMixer();
    const gfx = game.gfx as any;
    const render = gfx.render;
    const self = this;
    this.hookShadow();
    gfx.render = function (this: unknown, dt: number) {
      let on = false;
      try { on = self.before(); } catch (e) { on = false; self.restore(); console.warn('[CharCull]', e); }
      try { return render.call(this, dt); } finally { if (on) self.restore(); }
    };
  }

  debug() { return { enabled: this.enabled, ...this.stats, units: this.list.length, shadowSkipped: this.shadowSkipped }; }

  /** dev: why the characters under `root` are (not) culled */
  inspect(root: THREE.Object3D) {
    const out: string[] = [];
    root.traverse((x) => {
      const sm = x as THREE.SkinnedMesh;
      if (!sm.isSkinnedMesh || out.length > 40) return;
      const bone = sm.skeleton?.bones?.[0];
      let a: THREE.Object3D | null = bone ?? null;
      const anc = new Set<THREE.Object3D>(); for (let p: THREE.Object3D | null = sm; p; p = p.parent) anc.add(p);
      while (a && !anc.has(a)) a = a.parent;
      const u = a ? units.get(a) : undefined;
      let tracked = '';
      for (let p: THREE.Object3D | null = sm; p; p = p.parent) { const k = units.get(p); if (k) { tracked = `${p.name || p.type} culled=${k.culled} r=${k.r.toFixed(1)}`; break; } }
      out.push(`${sm.name} vis=${sm.visible} lca=${a ? a.name || a.type : '-'} lcaUnit=${!!u} r=${a && !u && a !== this.game.gfx.scene ? this.radius(a, bone!).toFixed(1) : '-'} under=${tracked || 'none'}`);
    });
    return out;
  }

  update(dt: number) {
    globalEnabled = this.enabled;
    if (!this.enabled) { if (this.list.length) this.releaseAll(); this.st.length = 0; this.scanning = false; return; }
    if (!this.scanning) {
      this.scanT -= dt;
      if (this.scanT > 0) return;
      this.scanning = true; this.gen++; this.st.length = 0; this.st.push(this.game.gfx.scene); this.scanAcc = 0;
    }
    const t = performance.now();
    this.scanStep(t);
    this.scanAcc += performance.now() - t;
    if (!this.st.length) {
      this.finish();
      this.scanning = false; this.scanT = SCAN_S;
      this.stats.scanMs = Math.round(this.scanAcc * 10) / 10;
    }
  }

  private st: THREE.Object3D[] = [];
  private scanning = false;
  private scanAcc = 0;

  /** Incremental scene walk (~1.5 ms per frame): no hitch on the stream, even on the first pass over 100k nodes. */
  private scanStep(t0: number) {
    const scene = this.game.gfx.scene, gen = this.gen, st = this.st;
    let k = 0;
    while (st.length) {
      if ((++k & 255) === 0 && performance.now() - t0 > 1.5) return;
      const o = st.pop()!;
      const u = units.get(o);
      if (u) { u.seen = gen; continue; } // known unit: nothing new below it
      if (o.userData.noCull) continue;
      if ((o as THREE.SkinnedMesh).isSkinnedMesh) this.consider(o as THREE.SkinnedMesh, scene, gen);
      const ch = o.children;
      for (let i = 0; i < ch.length; i++) st.push(ch[i]);
    }
  }

  private consider(sm: THREE.SkinnedMesh, scene: THREE.Object3D, gen: number) {
    const bone = sm.skeleton?.bones?.[0];
    if (!bone) return;
    const anc = new Set<THREE.Object3D>();
    for (let p: THREE.Object3D | null = sm; p; p = p.parent) anc.add(p);
    let a: THREE.Object3D | null = bone;
    while (a && !anc.has(a)) a = a.parent;
    if (!a || a === scene) return;
    const known = units.get(a);
    if (known) { known.seen = gen; known.meshR = -1; return; }
    // never a node that already holds a known unit (e.g. a parent of two characters sharing a rig)
    let nested = false;
    a.traverse((x) => { if (x !== a && units.has(x)) nested = true; });
    if (nested) return;
    let c: THREE.Object3D = bone;
    while (c.parent && (c.parent as THREE.Bone).isBone && c.parent !== a) c = c.parent;
    // lift the unit through single-child wrappers (CharacterModel: object > wrap > holder > scene > Armature): the
    // skipped / hidden content is identical, but four more nodes per character drop out of the matrix walk
    let top = a;
    for (let p = top.parent; p && p !== scene && p.parent !== scene && p.children.length === 1 && !p.userData.noCull && !units.has(p); p = p.parent) top = p;
    if (top !== a) {
      const k = units.get(top); if (k) { k.seen = gen; k.meshR = -1; return; }
    }
    const r = this.radius(a, c);
    if (!(r <= MAX_R)) return; // big or odd rigs (mesh far from its bones) are never culled
    this.track(top, c, r, gen);
  }

  /** end of a walk: drop units that left the scene */
  private finish() {
    const gen = this.gen;
    let n = 0;
    for (const u of this.list) {
      if (u.seen === gen) this.list[n++] = u;
      else this.release(u);
    }
    this.list.length = n;
  }

  /** bounding radius around the top bone: every mesh's bind-pose sphere and every bone */
  private radius(a: THREE.Object3D, c: THREE.Object3D): number {
    c.updateWorldMatrix(true, false);
    _v.setFromMatrixPosition(c.matrixWorld);
    let r = 1.5;
    a.traverse((x) => {
      const m = x as THREE.Mesh;
      if ((x as THREE.Bone).isBone) { x.updateWorldMatrix(true, false); _s.center.setFromMatrixPosition(x.matrixWorld); r = Math.max(r, _s.center.distanceTo(_v) + 0.5); return; }
      if (!m.isMesh || !m.geometry) return;
      const g = m.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      if (!g.boundingSphere) return;
      x.updateWorldMatrix(true, false);
      _s.copy(g.boundingSphere).applyMatrix4(x.matrixWorld);
      if (isFinite(_s.radius)) r = Math.max(r, _s.center.distanceTo(_v) + _s.radius);
    });
    return r;
  }

  private track(o: THREE.Object3D, c: THREE.Object3D, r: number, gen: number) {
    const u: Unit = { o, c, r, off: new THREE.Vector3(), room: null, roomAt: -1e9, culled: false, force: false, seen: gen, fn: null as any, prev: null, mixers: [], meshR: -1 };
    this.install(u);
    units.set(o, u);
    this.list.push(u);
  }

  private install(u: Unit) {
    const o = u.o as any;
    u.prev = Object.prototype.hasOwnProperty.call(o, 'updateMatrixWorld') ? o.updateMatrixWorld : null;
    const prev = u.prev;
    u.fn = function (this: THREE.Object3D, force?: boolean) {
      if (u.culled) { if (selfOnly(this, force)) u.force = true; return; }
      if (u.force) { u.force = false; force = true; }
      (prev ?? protoUMW).call(this, force);
    };
    o.updateMatrixWorld = u.fn;
  }

  private release(u: Unit) {
    const o = u.o as any;
    u.culled = false;
    if (o.updateMatrixWorld === u.fn) { if (u.prev) o.updateMatrixWorld = u.prev; else delete o.updateMatrixWorld; }
    o.matrixWorldNeedsUpdate = true;
    this.flush(u);
    units.delete(u.o);
  }

  private releaseAll() { for (const u of this.list) this.release(u); this.list.length = 0; }

  private flush(u: Unit) {
    for (const m of u.mixers as (THREE.AnimationMixer & { __hbAcc?: number })[]) {
      const acc = m.__hbAcc ?? 0;
      if (acc > 0) { m.__hbAcc = 0; try { protoMixerUpdate.call(m, acc); } catch { /* ignore */ } }
    }
  }

  /** Right before gfx.render: decide with the final camera, hide culled units for the render. Returns true if anything was hidden. */
  private before(): boolean {
    if (!this.enabled || !this.list.length) return false;
    if ((this.game.gfx as any).shadow?.hooks !== this.shHooks) this.hookShadow();
    const t0 = performance.now();
    const cam = this.game.gfx.camera;
    cam.updateMatrixWorld();
    _m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    _f.setFromProjectionMatrix(_m);
    const cx = cam.matrixWorld.elements[12], cy = cam.matrixWorld.elements[13], cz = cam.matrixWorld.elements[14];
    let culled = 0, far = 0, off = 0, indoor = 0;
    const fr = ++this.frame;
    this.roomSeen.clear();
    for (const u of this.list) {
      const o = u.o as any;
      if (o.updateMatrixWorld !== u.fn) this.install(u); // the scene diet re-pruned / released this node
      // where is it: the top bone, brought up to date through its ancestors while the unit's own matrix walk is skipped
      // (far culled units only every 8th frame)
      // where it is: the top bone (last frame's walk); while culled the bones are frozen relative to the unit node, whose
      // own matrix is still kept current, so the bone's offset in that node's frame (taken at cull time) is carried along
      if (u.culled) _p.copy(u.off).applyMatrix4(u.o.matrixWorld);
      else _p.setFromMatrixPosition(u.c.matrixWorld);
      const dx = _p.x - cx, dy = _p.y - cy, dz = _p.z - cz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const lim = FAR + u.r + (u.culled ? 0 : HYST);
      let c = false;
      if (d > lim) { c = true; far++; }
      else if (d > NEAR_KEEP + u.r) {
        _s.center.copy(_p); _s.radius = u.r + SHADOW_MARGIN;
        if (!_f.intersectsSphere(_s)) { c = true; off++; }
        else {
          // which room is it in (re-checked about once a second, staggered)
          if (fr - u.roomAt > 60) { u.roomAt = fr - ((Math.random() * 20) | 0); u.room = roomAt(_p); }
          const rm = u.room;
          if (rm && rm.group.parent) {
            let seen = this.roomSeen.get(rm);
            if (seen === undefined) { seen = canSee(rm, cx, cy, cz); this.roomSeen.set(rm, seen); }
            if (!seen) { c = true; indoor++; }
          }
        }
      }
      if (c !== u.culled) {
        u.culled = c;
        // the bones may still stand where the unit was: its owner had it hidden, and SceneDiet leaves hidden subtrees out of the matrix walk. An offset
        // taken from such a bone was kilometres long and kept the character off the picture for good (no driver in the player's car, 2026-12-24)
        u.c.updateWorldMatrix(true, false); _p.setFromMatrixPosition(u.c.matrixWorld);
        // (banked animation time is applied by the mixer's next update: flushing here cost ~20 ms at camera cuts)
        if (!c) u.force = true;
        else u.off.copy(_p).applyMatrix4(_mi.copy(u.o.matrixWorld).invert());
      }
      if (c) {
        culled++;
        if (u.o.visible) { u.o.visible = false; this.hid.push(u.o); }
      }
    }
    const s = this.stats;
    s.culled = culled; s.far = far; s.offscreen = off; s.indoor = indoor;
    s.decideMs = Math.round((performance.now() - t0) * 100) / 100;
    return this.hid.length > 0;
  }

  private restore() {
    const h = this.hid;
    for (let i = 0; i < h.length; i++) h[i].visible = true;
    h.length = 0;
  }

  // ---------------------------------------------------------------- sun shadow walk
  // three's shadow walk descends through every visible node for each cascade it renders - ~75 bones per character. A
  // character whose meshes the cascade would reject anyway (outside its caster frustum, or smaller than its minimum
  // caster radius: the mid / far cascades drop peds) is hidden for that cascade's walk only. Same shadows, fewer visits.
  private shHid: THREE.Object3D[] = [];
  private shHooks: unknown = null;
  shadowSkipped = 0;
  /** A/B switch for the shadow-walk skipping */
  shadowWalk = true;

  private hookShadow() {
    try {
      const sh = (this.game.gfx as any).shadow;
      const hk = sh?.hooks;
      if (!hk || hk === this.shHooks) return;
      const self = this;
      const mine = {
        shadowBegin() { hk.shadowBegin(); },
        cascade(f: THREE.Frustum) { hk.cascade(f); try { self.shadowCascade(f as THREE.Frustum & { minRadius?: number; skipAll?: boolean }); } catch { self.shadowRestore(); } },
        shadowEnd() { self.shadowRestore(); hk.shadowEnd(); },
      };
      sh.hooks = mine; this.shHooks = mine;
    } catch { /* no cascaded sun shadow: nothing to do */ }
  }

  private meshRadius(u: Unit): number {
    let r = 0;
    u.o.traverse((x) => {
      const m = x as THREE.Mesh & { boundingSphere?: THREE.Sphere | null; computeBoundingSphere?: () => void };
      if (!m.isMesh || !m.castShadow || !m.visible) return;
      let bs: THREE.Sphere | null | undefined;
      if (m.boundingSphere !== undefined) { if (m.boundingSphere === null) m.computeBoundingSphere?.(); bs = m.boundingSphere; }
      else { const g = m.geometry; if (g && !g.boundingSphere) g.computeBoundingSphere(); bs = g?.boundingSphere; }
      if (!bs || !isFinite(bs.radius)) { r = Infinity; return; }
      r = Math.max(r, bs.radius * m.matrixWorld.getMaxScaleOnAxis());
    });
    return r;
  }

  private shadowCascade(f: THREE.Frustum & { minRadius?: number; skipAll?: boolean }) {
    this.shadowRestore();
    if (!this.enabled || !this.shadowWalk || f.skipAll) return;
    const minR = f.minRadius ?? 0, h = this.shHid;
    for (const u of this.list) {
      const o = u.o;
      if (u.culled || !o.visible) continue;
      if (u.meshR < 0) u.meshR = this.meshRadius(u);
      let hide = u.meshR === 0 || (minR > 0 && u.meshR < minR);
      if (!hide) { _s.center.setFromMatrixPosition(u.c.matrixWorld); _s.radius = u.r; hide = !f.intersectsSphere(_s); }
      if (hide) { o.visible = false; h.push(o); }
    }
    this.shadowSkipped = h.length;
  }

  private shadowRestore() {
    const h = this.shHid;
    for (let i = 0; i < h.length; i++) h[i].visible = true;
    h.length = 0;
  }
}
