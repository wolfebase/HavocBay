import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';
import { dynMark, markDynamic } from './DynLight';
import { FeatureGate } from './FeatureGate';

/**
 * No frame waits for a shader. three.js compiles a new program in the driver's background threads, but asks for its uniforms in the same draw call, and that blocks until the driver is
 * done: on the stream 140-620 ms per program, ~1 a minute (features and cars that are built after the warm-up; materials that change their variant). Two parts:
 *  1. AHEAD: whatever joins the scene gets its programs ordered at once, a little per frame (three's own program choice runs with the main scene's lights, but nothing is drawn or uploaded).
 *     The show builds the next place some seconds before the cut, so its shaders are ready when it is shown.
 *     Also for whatever is hung into a group that is there already (`later`), and `twins`: a shared material (mats:std) that is only used by instanced meshes so far gets its program for a
 *     single object too. That one was asked for in the middle of a scene: 24 Dec four of the eight longest stops, 217-269 ms each.
 *     Same switch: the shadow shader of instanced people and animals, the cracked car glass, and the night-light mark (HB_DYN) at the moment something is hung in, not up to 2 s later
 *     as a second shader.
 *  2. HOLD: a draw whose program is still not ready does not wait. The object is drawn as it was last drawn (previous program, or previous material); one that was never drawn is left out
 *     for those frames (`notYet`), a car or a person for MAX_FRAMES at most, then the frame waits as before. `gone` = drawn before and left out now: should stay near 0.
 *     Surface skins (`isSkin`: the *Pbr patches, a coat on a surface that is there anyway) may come later whatever their size: `skins`. Without this 580-860 ms each on 24 Dec.
 * Only for the main scene seen by the main camera: shadow maps and post passes may be drawn just once. Install it BEFORE every other wrapper of renderBufferDirect / info.programs.push.
 * Stream page only; `?proghold=0` = off, `?progahead=0` = part 2 alone.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
/** `?twins=0` = without `twins`, `later`, shadow shaders, glass and the early mark */
const TWINS = Q.get('twins') !== '0';
const MAX_MS = 3000, MAX_FRAMES = 10, SKIN_FRAMES = 120, AHEAD_MS = 2, BIG = 0.08;
// 24 Dec: four page lives on the stream in turn: with it 0.70 ms less per frame than without (se 0.35), so it costs nothing that can be measured
export const progHold = { on: Q.has('auto') && !IS_MOBILE && Q.get('proghold') !== '0', ahead: Q.get('progahead') !== '0', parallel: false, held: 0, waitedMs: 0, maxMs: 0, asBefore: 0, notYet: 0, gone: 0, gaveUp: 0,
  /** never drawn before and left out: how many objects, the longest row of frames (and who), cars / people that reached the limit */
  skins: 0, big: 0, bigLog: [] as { who: string; size: number; d: number; at: number }[], seen: 0, lateLog: [] as { who: string; n: number; size: number; d: number; at: number }[], late: 0, lateFrames: 0, lateWho: '', limit: 0, ordered: 0, twins: 0, later: 0, roots: 0, queue: 0, aheadMaxMs: 0 };
const HOLD = { hold: true };
const who = (o: any) => { let n = ''; for (let p = o; p && !p.isScene; p = p.parent) if (p.name) n = n ? `${n.split(' < ')[0]} < ${p.name}` : p.name; return n || o?.type || '?'; };
/** see-through, writes no depth, pulled towards the camera: a coat on another surface, never the surface itself */
const isSkin = (o: any, m: any) => !!m && m.transparent && !m.depthWrite && m.polygonOffset && m.polygonOffsetFactor < 0 && !o.isSkinnedMesh;
const isActor = (o: any) => { if (o.isSkinnedMesh) return true; for (let p = o; p; p = p.parent) if (typeof p.name === 'string' && p.name.startsWith('vehicle:')) return true; return false; };

export function installProgramHold(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
  if (!progHold.on) return;
  progHold.parallel = !!renderer.getContext().getExtension('KHR_parallel_shader_compile');
  if (!progHold.parallel && Q.get('proghold') !== '1') return; // isReady() is always true then (`?proghold=1`: install anyway, for the rig, which plays the driver)
  const R = renderer as any, props = R.properties, programs = renderer.info.programs as any[], push = programs.push, rbd = R.renderBufferDirect;
  let main = false, prime = false, force = false, frame = -1;
  const last = new WeakMap<object, { m: any; p: any }>(), late = new WeakMap<object, { n: number; f: number; e: { who: string; n: number; size: number; d: number; at: number } | null }>();
  programs.push = function (...ps: any[]) {
    for (const p of ps) {
      let get = p.getUniforms, t0 = 0, done = false;
      const mine = function () {
        if (prime) throw HOLD;
        if (done) return get.call(p);
        if (main && !force && !p.isReady()) {
          const t = performance.now(); if (!t0) { t0 = t; progHold.held++; }
          if (t - t0 < MAX_MS) throw HOLD;
          progHold.gaveUp++;
        }
        done = true; if (t0) { const ms = performance.now() - t0; progHold.waitedMs += ms; if (ms > progHold.maxMs) progHold.maxMs = Math.round(ms); }
        const r = get.call(p); if (p.getUniforms !== mine) { get = p.getUniforms; p.getUniforms = mine; } // ProgramTrace takes itself off at the first use
        return r;
      };
      p.getUniforms = mine;
    }
    return push.apply(this, ps);
  };

  // ---- 1. ahead
  const known = new WeakSet<object>(), asked = new WeakMap<object, Set<string>>(), roots: { o: any; at: number; again: boolean }[] = [], todo: { m: any; o: any; sc?: null }[] = [];
  let boot = true;
  const gate = new FeatureGate(scene, props);
  const kinds = new Set<string>();
  /** the single-object version of an instanced shared material, once per kind */
  const twin = (o: any, m: any) => {
    if (!TWINS || !o.isInstancedMesh || m?.name !== 'mats:std') return;
    const a = o.geometry.attributes, k = [m.side, m.transparent, m.vertexColors, m.flatShading, m.fog, m.alphaTest > 0, !!m.map, !!m.normalMap, !!m.roughnessMap, !!m.metalnessMap, !!m.emissiveMap, !!m.aoMap, !!m.envMap, o.receiveShadow, a.color?.itemSize, !!a.uv, !!a.normal, Object.keys(m.defines ?? {}).join(), m.customProgramCacheKey()].join('|');
    if (kinds.has(k) || kinds.size > 60) return; kinds.add(k);
    const p = new THREE.Mesh(o.geometry, m); p.receiveShadow = o.receiveShadow; (p as any).parent = scene; todo.push({ m, o: p }); progHold.twins++; // never a child of the scene, only asked for its program
  };
  /** the shadow shader of an instanced body, as three's shadow pass asks for it */
  const SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide }, shades = new Set<string>();
  const shade = (o: any) => {
    const d = o.customDepthMaterial, m = o.material; if (!TWINS || !o.isInstancedMesh || !d || !m || Array.isArray(m)) return; const k = d.customProgramCacheKey() + d.type; if (shades.has(k)) return; shades.add(k);
    d.side = m.shadowSide ?? SIDE[m.side as THREE.Side]; d.map = m.map; d.alphaMap = m.alphaMap; d.alphaTest = m.alphaTest; todo.push({ m: d, o, sc: null }); progHold.twins++;
  };
  if (TWINS) import('../entities/VehicleDetail').then(({ makeGlass }) => {
    const g = new THREE.BoxGeometry(0.1, 0.1, 0.1), n = g.attributes.position.count, m = makeGlass(); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute('aLamp', new THREE.BufferAttribute(new Float32Array(n), 1)); markDynamic(m);
    const p = new THREE.Mesh(g, m); (p as any).parent = scene; todo.push({ m, o: p }); progHold.twins++;
  }).catch(() => { /* at its first use, as before */ });
  const add = THREE.Object3D.prototype.add;
  THREE.Object3D.prototype.add = function (this: THREE.Object3D, ...os: THREE.Object3D[]) {
    const r = add.apply(this, os);
    if (!boot && (this as unknown) === scene) for (const o of os) if (o) { if (TWINS) dynMark.markIn?.(o, o); // the per-frame look at new roots goes by their number: one in, one out was missed
      if (progHold.ahead && !known.has(o) && gate.joined(o)) { roots.unshift({ o, at: 0, again: true }); progHold.roots++; } }
    if (TWINS && !boot && progHold.ahead && (this as unknown) !== scene && roots.length < 200) { let p: THREE.Object3D = this, top = p; while (p.parent) { top = p; p = p.parent; } if ((p as unknown) === scene) for (const o of os) { if (!o) continue; dynMark.markIn?.(top, o); roots.push({ o, at: performance.now(), again: false }); progHold.later++; } }
    return r;
  };
  const look = () => {
    const c = scene.children, now = performance.now();
    if (boot) { boot = false; for (const o of c) known.add(o); scene.traverse((o: any) => { if (o.isInstancedMesh) shade(o); if (o.isInstancedMesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) twin(o, m); }); return; } // the warm-up takes care of the rest
    for (let i = c.length - 1; i >= 0 && !known.has(c[i]); i--) { known.add(c[i]); if (gate.has(c[i])) continue; roots.push({ o: c[i], at: now + 100, again: true }); progHold.roots++; }
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i]; if (r.at > now) continue;
      if (r.again && r.o.parent) { r.again = false; r.at = now + 4000; } else { roots[i] = roots[roots.length - 1]; roots.pop(); i--; if (!r.o.parent) continue; } // a second look: models that finish loading later
      const first = gate.has(r.o), mine: { m: any; o: any }[] = [];
      r.o.traverse((o: any) => {
        if (!(o.isMesh || o.isPoints || o.isLine) || !o.geometry || !o.material) return; shade(o);
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          const k = `${+!!o.isInstancedMesh}${+!!o.instanceColor}${+!!o.isSkinnedMesh}${+!!o.isBatchedMesh}${+!!o.receiveShadow}${m?.version}`; let s = asked.get(m); if (!s) asked.set(m, (s = new Set()));
          if (m?.isMaterial && !s.has(k)) { s.add(k); if (first) mine.push({ m, o }); else todo.push({ m, o }); twin(o, m); }
        }
      });
      if (mine.length) todo.unshift(...mine); // a feature that waits to be shown goes first
      break; // one root per frame
    }
  };
  const order = (self: unknown) => {
    const t = performance.now(); prime = true;
    try {
      while (todo.length && performance.now() - t < AHEAD_MS) { const { m, o, sc } = todo.shift()!; if (!o.parent) continue; progHold.ordered++;
        const one = () => { try { R.renderBufferDirect.call(self, camera, sc === null ? null : scene, o.geometry, m, o, null); } catch { /* HOLD, or a fault that will show at its first real draw */ } };
        if (m.transparent && m.side === THREE.DoubleSide && !m.forceSinglePass) { m.side = THREE.BackSide; m.needsUpdate = true; one(); m.side = THREE.FrontSide; m.needsUpdate = true; one(); m.side = THREE.DoubleSide; m.needsUpdate = true; } else one(); // as three draws them
      }
    } finally { prime = false; }
    progHold.queue = todo.length; const ms = performance.now() - t; if (ms > progHold.aheadMaxMs) progHold.aheadMaxMs = Math.round(ms * 10) / 10;
  };

  // ---- 2. hold
  const at = new THREE.Vector3(), eye = new THREE.Vector3();
  /** radius / distance (about half its share of the picture's height); instances over the whole map count as far */
  const size = (o: any): [number, number] => { const b = o.boundingSphere ?? o.geometry?.boundingSphere; if (!b || o.isInstancedMesh && b.radius > 60) return [0, 999]; at.copy(b.center).applyMatrix4(o.matrixWorld); const d = at.distanceTo(eye.setFromMatrixPosition(camera.matrixWorld)); return [b.radius * o.matrixWorld.getMaxScaleOnAxis() / Math.max(d, 0.5), d]; };
  const covered = () => !!(globalThis as any).game?.showreel?.still?.up; // the cut's still picture lies over the game: nobody sees what is missing
  const leaveOut = (obj: any, mat: any): boolean => {
    if (covered()) return true;
    if (isSkin(obj, mat)) { const l = late.get(obj); if (!l) { late.set(obj, { n: 1, f: frame, e: null }); progHold.skins++; return true; } if (l.f !== frame) { l.f = frame; l.n++; } if (l.n <= SKIN_FRAMES) return true; progHold.limit++; return false; }
    const l = late.get(obj); if (!l) { const [q, d] = size(obj); if (q > BIG) { progHold.big++; if (progHold.bigLog.length > 40) progHold.bigLog.shift(); progHold.bigLog.push({ who: who(obj), size: Math.round(q * 100) / 100, d: Math.round(d), at: Math.round(performance.now() / 100) / 10 }); return false; } // it would pop up: the frame waits for it as before
      const e = q > 0.01 ? { who: who(obj) + (who(obj) === 'Mesh' ? ` ${obj.geometry?.type} ${obj.material?.type} ${obj.material?.name ?? ''} #${obj.material?.color?.getHexString?.() ?? ''}` : ''), n: 1, size: Math.round(q * 1000) / 1000, d: Math.round(d), at: Math.round(performance.now() / 100) / 10 } : null; if (e) { progHold.seen++; progHold.lateLog.push(e); if (progHold.lateLog.length > 40) progHold.lateLog.shift(); } late.set(obj, { n: 1, f: frame, e }); progHold.late++; return true; }
    if (l.f !== frame) { l.f = frame; l.n++; if (l.e) l.e.n = l.n; if (l.n > progHold.lateFrames) { progHold.lateFrames = l.n; progHold.lateWho = who(obj); } }
    if (l.n <= MAX_FRAMES || (!l.e && l.n <= 3 * MAX_FRAMES && !isActor(obj))) return true;
    progHold.limit++; return false;
  };
  R.renderBufferDirect = function (cam: unknown, sc: unknown, geo: unknown, mat: any, obj: any, grp: unknown) {
    if (prime) { rbd.call(this, cam, sc, geo, mat, obj, grp); return; }
    if (sc !== scene || cam !== camera) return rbd.call(this, cam, sc, geo, mat, obj, grp);
    const f = renderer.info.render.frame;
    if (f !== frame) { frame = f; if (progHold.ahead) try { gate.hook(); look(); if (todo.length) order(this); if (gate.busy) gate.tick(roots, todo); } catch (e) { progHold.ahead = false; console.warn('[ProgramHold] ahead off', e); } }
    if (gate.busy && !last.has(obj) && gate.out(obj)) return;
    main = true;
    try {
      rbd.call(this, cam, sc, geo, mat, obj, grp);
      const p = props.get(mat).currentProgram, l = last.get(obj);
      if (!l) last.set(obj, { m: mat, p }); else if (l.p !== p || l.m !== mat) { l.m = mat; l.p = p; }
    } catch (e) {
      if (e !== HOLD) throw e;
      // nothing was sent to the graphics card yet: three asks for the uniforms before it touches any state
      const l = last.get(obj);
      if (!l) { if (leaveOut(obj, mat)) progHold.notYet++; else { force = true; try { rbd.call(this, cam, sc, geo, mat, obj, grp); } finally { force = false; } } return; }
      const mp = props.get(l.m), now = mp.currentProgram, same = l.m === mat;
      if (!mp.programs || (same && (now === l.p || ![...mp.programs.values()].includes(l.p)))) { progHold.gone++; return; }
      if (same) { mp.currentProgram = l.p; mp.uniformsList = null; }
      try { rbd.call(this, cam, sc, geo, l.m, obj, grp); progHold.asBefore++; }
      catch (e2) { if (e2 !== HOLD) throw e2; progHold.gone++; }
      finally { if (same) { mp.currentProgram = now; mp.uniformsList = null; } }
    } finally { main = false; }
  };
}
