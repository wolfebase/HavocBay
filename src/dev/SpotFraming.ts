import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Spot } from './Showreel';
import { FeatureProbe } from './FeatureProbe';
import { boxPeople } from './ViewGuard';
import { inst } from '../render/SharedInst';
import { inClearing } from '../world/Clearings';
import { forestMask, inRural } from '../world/RuralLayout';

/** a mesh, or one instance of the shared pool */
interface Shown { visible: boolean; matrixWorld: { elements: ArrayLike<number> } }

/**
 * Finds the camera for a spotlight and proves it before the stream sees it (used by Showreel while the cut is still black).
 *  1. SUBJECT: the featured system's own visible objects near the spot (FeatureProbe.roots); else the look / anchor point.
 *  2. CANDIDATES: the shipped view plus a ring of angles, heights and distances around the subject. Physics rays drop eyes
 *     inside or against a wall and views whose line of sight is blocked; the rest are scored (framing size, slight height,
 *     open foreground, close to the shipped direction) and the best few are kept.
 *  3. PROOF: each is rendered at 160x90, once with and once without the subject. The difference is what of it is really visible
 *     (signs, trees and merged meshes have no collider, so rays alone cannot know). A flat picture is refused.
 * Nothing passes = no view: the showreel moves on. All verdicts of bad Show spots are kept in `bad` for the local model.
 */
export interface View { eye: THREE.Vector3; look: THREE.Vector3; score: number; asShipped: boolean }
interface Subject { c: THREE.Vector3; half: THREE.Vector3; r: number; focus: Shown[];
  /** focus + the feature's other props near it: all of that counts as 'the feature can be seen' */ all: Shown[];
  /** m2 of picture its parts fill, seen from the side: a few cones on a wide lot need a much closer camera than a shed of the same width */ area: number; big: Shown[]; own: boolean; why: string }
export interface BadSpot { at: number; sys: string; spot: string; why: string; used: string }

const W = 160, H = 90, TRIES = 13;
const UP = new THREE.Vector3(0, 1, 0);
/** where the subject goes on screen (ndc): right of the LOCAL MODEL panels, above the caption card */
export const FRAME_X = 0.1, FRAME_Y = 0.16;

export class SpotFramer {
  readonly bad: BadSpot[] = [];
  /** fill light for night spots: the shared event light, so the light count (and every shader) stays the same */
  readonly fill = new THREE.PointLight(0xffe9c8, 0, 60, 2);
  subject: Subject | null = null;
  views: View[] = [];
  private i = 0; private wait = 0; private t = 0; private ready = false; private night = false;
  private notes: string[] = []; private best: { v: View; score: number } | null = null; private cover = 0;
  private rt: THREE.WebGLRenderTarget | null = null;
  private a = new Uint8Array(W * H * 4); private b = new Uint8Array(W * H * 4);
  private d = new THREE.Vector3(); private v = new THREE.Vector3(); private bx = new THREE.Box3();
  last: Record<string, unknown> = {};

  constructor(private game: Game) {
    this.fill.name = 'spot-fill';
    game.gfx.eventLights.register(this.fill);
    try { const s = JSON.parse(sessionStorage.getItem('havoc.badspots2') ?? '[]'); if (Array.isArray(s)) this.bad.push(...s); } catch { /* none */ }
  }

  /** s after the cut before 'its objects are hidden' is believed */
  patience = 2.4;
  private alt: THREE.Vector3 | null = null; private strict = true;
  /** `alt`: the classic camera position over the spot, one more candidate; `strict`: a feature with nothing to show is skipped (tests run anyway) */
  begin(s: Spot, night: boolean, alt: THREE.Vector3 | null = null, strict = true) {
    this.alt = alt; this.strict = strict; this.hurried = false;
    this.views = []; this.i = 0; this.wait = 0; this.t = 0; this.ready = false; this.night = night; this.notes = []; this.best = null; this.bestBig = null; this.subject = null; this.fill.intensity = 0;
    const g = this.game as any;
    if (s.sys && !g[s.sys]) { try { g.streamPolicy?.want?.(s.sys); } catch { /* reported by the on-air test */ } }
  }
  end() { this.fill.intensity = 0; }
  /** show scenes (not tests): refuse a big empty foreground, a bare field and a subject too small to notice */
  picky = false;
  /** no alleys, yards and steep views (also for tests: without a street view they run as a card only, StreamTests.offAir) */
  street = false;
  /** take the subject off the picture / put it back (the before / after wipe). false = there is nothing to take off */
  private offAir: boolean[] | null = null;
  hide(): boolean { const q = this.subject; if (!q?.own || !q.all.length || this.offAir) return false; this.offAir = q.all.map((o) => o.visible); this.toggle(null); return true; }
  unhide() { if (this.offAir && this.subject) this.toggle(this.offAir); this.offAir = null; }
  /** what is wrong with the picture from here ('' = nothing); one small render, for camera flights without a subject */
  judge(): string {
    this.rt ??= new THREE.WebGLRenderTarget(W, H, { depthBuffer: true });
    this.grab(this.a);
    let mean = 0; const a = this.a; for (let i = 0; i < a.length; i += 4) mean += a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11;
    mean = mean / (W * H) || 0.5;
    if (mean < 1) return 'almost black';
    const f = this.floor(mean); this.last = { flight: true, mean: +mean.toFixed(1), floor: f.map((n) => +n.toFixed(2)) };
    return f[2] > 0.8 ? 'one flat surface' : '';
  }
  /** [share of the lower half that is one colour, share of it that is grass, share of the whole picture that is one colour] */
  private floor(mean: number): number[] {
    const a = this.a, lo = new Map<number, number>(), all = new Map<number, number>(); let n = 0, grass = 0, top = 0, m = 0, topAll = 0;
    const k = (c: number) => (Math.pow(Math.min(1, (c / mean) * 0.2), 0.45) * 7) | 0;
    for (let y = 0; y < H; y += 2) for (let x = (W * 0.25) | 0; x < W; x += 2) {
      const i = (y * W + x) * 4, r = a[i], g = a[i + 1], b = a[i + 2], key = k(r) * 64 + k(g) * 8 + k(b);
      m++; const q = (all.get(key) ?? 0) + 1; all.set(key, q); if (q > topAll) topAll = q;
      if (y >= H * 0.5) continue;
      n++; const c = (lo.get(key) ?? 0) + 1; lo.set(key, c); if (c > top) top = c;
      if (g > r * 1.06 && g > b * 1.5) grass++;
    }
    return [top / n, grass / n, topAll / m];
  }
  /** the feature had nothing to show when it was framed; has it now (its event started)? */
  appeared(s: Spot): boolean { return !!this.subject && !this.subject.own && this.findSubject(s).own; }
  private m0 = new THREE.Vector3();
  private mean(out: THREE.Vector3): boolean {
    const f = this.subject?.focus; out.set(0, 0, 0); if (!f?.length) return false;
    for (let i = 0; i < f.length; i++) { const e = f[i].matrixWorld.elements; out.x += e[12]; out.y += e[13]; out.z += e[14]; }
    out.divideScalar(f.length); return true;
  }
  /** where the look point has moved to since the view was chosen (decks, trains, animals); false = unknown or gone */
  moved(look: THREE.Vector3): boolean {
    if (!this.mean(this.v)) return false;
    this.v.sub(this.m0); if (this.v.lengthSq() > 1600) return false;
    look.copy(this.subject!.c).add(this.v); return true;
  }

  /** once per frame behind the black cut, with the camera parked on `park()`. null = still working, false = no usable view */
  step(s: Spot, dt: number, late = false): View | false | null {
    this.t += dt;
    if (!this.ready) {
      if (this.t < 0.6) return null; // let the feature see the player arrive and switch its group on
      if (this.subject && (this.wait += dt) < 0.25) return null;
      this.wait = 0;
      this.subject = this.findSubject(s);
      if (this.subject.why && !late && this.t < this.patience) return null; // many check the distance only once or twice a second: look again
      this.ready = true;
      if (this.strict && this.subject.why) return this.fail(s, this.subject.why);
      this.tight = 0; this.views = this.candidates(s, this.subject);
      this.light();
      if (!this.views.length) return this.fail(s, this.tight > 3 ? 'it can only be seen from an alley, a yard or straight from above: it needs a front towards the street' : 'every camera position around it is inside or behind a building');
      return null;
    }
    if ((this.wait += dt) < 0.2) return null; // culling and streaming follow the camera: give them some frames there
    this.wait = 0;
    let v = this.views[this.i]; const why = this.proof(v);
    // seen, but small: keep looking for a better one, come back to it if there is none
    if (!why && (!this.best || this.cover * this.nice > this.best.score)) this.best = { v, score: this.cover * this.nice };
    // the small props cannot be seen, but the structure they belong to can (a crane, a ramp): second choice
    if (this.bigCover > 0.008 && this.nice > 0.4 && (!this.bestBig || this.bigCover > this.bestBig.score)) this.bestBig = { v, score: this.bigCover };
    const lastOne = late || this.i >= this.views.length - 1;
    if (lastOne && !this.best) this.best = this.bestBig;
    if (this.best && (lastOne || (!why && this.cover >= 0.012 && this.nice > 0.6))) {
      if (this.best.v !== v) { v = this.best.v; this.i = this.views.indexOf(v); }
      this.light(); if (this.mean(this.v)) this.m0.copy(this.v);
      if (!v.asShipped && !this.subject!.why) this.record(s, this.notes[0] ?? 'the subject was too small, covered or off to the side', `camera ${v.eye.x.toFixed(0)},${v.eye.y.toFixed(0)},${v.eye.z.toFixed(0)} looking at ${v.look.x.toFixed(0)},${v.look.y.toFixed(0)},${v.look.z.toFixed(0)}`);
      else if (this.subject!.why) this.record(s, this.subject!.why, 'the place, without the feature');
      return v;
    }
    if (why || v.asShipped) this.notes.push(`${v.asShipped ? 'the shipped view: ' : ''}${why || (this.cover < 0.012 ? 'the feature is tiny in the picture' : 'something stands in front of it, or it is off to the side')}`);
    if (++this.i >= this.views.length || late) {
      this.hurried = this.i < this.views.length; // the still ran out before the other positions had their turn: says nothing about the spot
      return this.fail(s, `${this.i} of ${this.views.length} camera positions tried${this.hurried ? ' (no time for the others)' : ''}, ${this.notes[this.notes.length - 1]}`);
    }
    return null;
  }
  park(): View | null { return this.views[this.i] ?? null; }

  /** the last framing was cut short by the clock: try that spot again later, and do not blame it */
  hurried = false;
  private fail(s: Spot, why: string): false { this.record(s, this.subject?.why || why, 'skipped, the stream showed something else'); return false; }

  private record(s: Spot, why: string, used: string) {
    this.last = { sys: s.sys, why, used, notes: this.notes.slice() };
    if (this.hurried) { console.warn(`[show-spot] ${s.sys}: ${why} -> later`); return; }
    if (!s.local || !s.sys) return;
    const spot = [s.x, s.y, s.z, s.tod ?? '', ...(s.look ?? [])].join(',');
    const k = this.bad.findIndex((b) => b.sys === s.sys); if (k >= 0) this.bad.splice(k, 1);
    this.bad.unshift({ at: Date.now(), sys: s.sys, spot, why, used }); if (this.bad.length > 12) this.bad.length = 12;
    try { sessionStorage.setItem('havoc.badspots2', JSON.stringify(this.bad)); } catch { /* full */ }
    console.warn(`[show-spot] ${s.sys} ${spot}: ${why} -> ${used}`);
  }
  /** lines for the builder's runtime report (src/main.ts): spots that had to be skipped in the last 20 min, newest first */
  report(): string[] {
    const now = Date.now();
    return this.bad.filter((b) => now - b.at < 1200000 && !b.used.startsWith('camera')).slice(0, 2)
      .map((b) => `Show spot of ${b.sys} (${b.spot}) could not be shown properly on stream: ${b.why}. Move the feature or its spot to open street (docs/COOKBOOK.md, "Choosing a Show spot").`);
  }

  // ------------------------------------------------------------------ subject
  private findSubject(s: Spot): Subject {
    const g = this.game as any;
    const ref = new THREE.Vector3(...(s.look ?? [s.x, s.y, s.z]) as [number, number, number]);
    const obj = s.sys ? g[s.sys] ?? g.named?.get?.(s.sys) : null;
    const out: Subject = { c: ref.clone(), half: new THREE.Vector3(1.5, 1.5, 1.5), r: 2.6, focus: [], all: [], area: 400, big: [], own: false, why: '' };
    const an = obj?.constructor?.anchor;
    if (!s.look && an && typeof an.x === 'number' && Math.hypot(an.x - s.x, an.z - s.z) < 60) out.c.set(an.x, this.game.city.heightAt(an.x, an.z) + 1.6, an.z);
    if (!obj || typeof obj !== 'object') return out;
    const roots = new FeatureProbe(this.game, obj).roots();
    if (!roots.length) return out; // phone app, HUD-only: show the place
    const parts: { b: THREE.Box3; d: number; o: Shown; big: boolean }[] = [];
    let hidden = true; const wide: any[] = [];
    for (const r of roots) {
      let shown = true; for (let p: THREE.Object3D | null = r; p; p = p.parent) if (!p.visible) shown = false;
      if (!shown) continue;
      r.updateWorldMatrix(true, true);
      r.traverseVisible((o: any) => {
        if (!(o.isMesh || o.isPoints || o.isSprite) || !o.geometry?.attributes?.position?.count || (o.isInstancedMesh && !o.count)) return;
        const m = Array.isArray(o.material) ? o.material[0] : o.material; if (m && m.transparent && m.opacity < 0.05) return;
        const b = new THREE.Box3();
        try {
          if (o.isInstancedMesh) { o.computeBoundingBox(); b.copy(o.boundingBox).applyMatrix4(o.matrixWorld); }
          else { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); b.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld); }
        } catch { return; }
        if (b.isEmpty() || !Number.isFinite(b.min.x)) return;
        hidden = false;
        b.getSize(this.v); if (Math.max(this.v.x, this.v.z) > (o.isInstancedMesh ? 160 : 70) || Math.max(this.v.x, this.v.y, this.v.z) < 0.05) { wide.push(o); return; } // ground sheets, domes, things strewn over the map
        parts.push({ b, d: b.distanceToPoint(ref), o, big: !o.isInstancedMesh && Math.max(this.v.x, this.v.y, this.v.z) > 14 }); // a row of instances is many small props, not a shed
      });
    }
    // things drawn from the shared pool (inst.batch / inst.add) are the feature's own too; its flat start rings are not the subject
    for (const h of this.pooled(obj)) {
      const geo = h.kind.geo as THREE.BufferGeometry; if (/ring|beam|disc|glow/i.test(h.kind.name)) continue;
      if (!geo.boundingBox) geo.computeBoundingBox();
      const b = geo.boundingBox!.clone().applyMatrix4(new THREE.Matrix4().fromArray(h.m)); if (b.isEmpty() || !Number.isFinite(b.min.x)) continue;
      hidden = false;
      parts.push({ b, d: b.distanceToPoint(ref), o: { get visible() { return h.visible; }, set visible(v: boolean) { h.setVisible(v); }, matrixWorld: { elements: h.m } }, big: false });
    }
    // only things strewn over a wide area (lamps, buoys, windows in one mesh): film the ones nearest to the look point
    if (!parts.length) for (const o of wide) {
      const p = this.nearest(o, ref); if (!p) continue;
      const b = new THREE.Box3().setFromCenterAndSize(p, new THREE.Vector3(8, 5, 8)); parts.push({ b, d: p.distanceTo(ref), o, big: false });
    }
    if (!parts.length && this.marker(obj, ref, out.c)) return out; // only its start ring so far: film that
    if (!parts.length) { if (hidden) out.why = `its objects are hidden at ${Math.floor(g.gfx.timeOfDay)}:00 while the player stands at the spot`; return out; }
    // the interesting part is the props, people and machines, not the shed around them (which may hide them from outside)
    if (parts.some((p) => !p.big && p.d < 60)) for (let i = parts.length - 1; i >= 0; i--) if (parts[i].big) out.big.push(parts.splice(i, 1)[0].o);
    parts.sort((p, q) => p.d - q.d);
    if (parts[0].d > 90) { out.why = `its nearest object is ${Math.round(parts[0].d)} m away from the spot`; return out; }
    const box = parts[0].b.clone(); box.getSize(this.v); const lim = Math.max(this.v.x, this.v.z) > 14 ? 70 : 16;
    for (const p of parts) { const u = this.bx.copy(box).union(p.b); u.getSize(this.v); if (p === parts[0] || (p.d < parts[0].d + 20 && Math.max(this.v.x, this.v.z) < lim && this.v.y < 24)) { box.copy(u); out.focus.push(p.o); } }
    out.area = 0;
    for (const p of parts) { if (p.big || this.bx.copy(p.b).distanceToPoint(box.getCenter(this.d)) > 40) continue; out.all.push(p.o); if (out.focus.includes(p.o)) { p.b.getSize(this.v); out.area += Math.max(this.v.x, this.v.z) * Math.max(this.v.y, 0.2) * 0.6; } }
    for (const o of out.focus) if (!out.all.includes(o)) out.all.push(o);
    box.getCenter(out.c); box.getSize(out.half).multiplyScalar(0.5);
    // a long row: film the part nearest to the look point, along the row, not all of it from far away
    if (!parts[0].big && Math.max(out.half.x, out.half.z) > 10) {
      const y = out.c.y; box.clampPoint(ref, this.v); out.half.set(Math.min(out.half.x, 6), out.half.y, Math.min(out.half.z, 6)); out.c.set(this.v.x, y, this.v.z);
    }
    out.r = THREE.MathUtils.clamp(out.half.length(), 1.2, 22); out.own = true;
    return out;
  }

  private nearest(o: any, ref: THREE.Vector3): THREE.Vector3 | null {
    const a = o.geometry.attributes.position, n = o.isInstancedMesh ? o.count : a.count, step = Math.max(1, Math.floor(n / 20000)), M = new THREE.Matrix4(), p = new THREE.Vector3(), out = new THREE.Vector3(); let best = Infinity;
    for (let i = 0; i < n; i += step) {
      if (o.isInstancedMesh) { o.getMatrixAt(i, M); if (M.elements[0] === 0 && M.elements[5] === 0) continue; p.setFromMatrixPosition(M); } else p.fromBufferAttribute(a, i);
      const d = p.applyMatrix4(o.matrixWorld).distanceToSquared(ref); if (d < best) { best = d; out.copy(p); }
    }
    return Number.isFinite(best) ? out : null;
  }

  /** nearest shown marker from the shared pool (src/render/SharedInst.ts) that this feature owns, within 70 m */
  private marker(obj: any, ref: THREE.Vector3, out: THREE.Vector3): boolean {
    let best = 70;
    for (const h of this.pooled(obj)) {
      const d = Math.hypot(h.m[12] - ref.x, h.m[14] - ref.z);
      if (d < best) { best = d; out.set(h.m[12], h.m[13] + 0.8, h.m[14]); }
    }
    return best < 70;
  }
  /** its shown instances in the shared pool */
  private pooled(obj: any): any[] {
    const out: any[] = [];
    const test = (h: any) => {
      if (!h || typeof h !== 'object' || out.length > 300) return;
      if (Array.isArray(h.handles)) { for (const x of h.handles) test(x); return; }
      if (h.visible === false || h.removed || !h.owner?.isObject3D || !(h.m instanceof Float32Array)) return;
      for (let p = h.owner; p; p = p.parent) if (!p.visible) return;
      out.push(h);
    };
    for (const k of Object.keys(obj)) { const v = obj[k]; if (k === 'game') continue; if (Array.isArray(v)) for (let i = 0; i < v.length && i < 60; i++) test(v[i]); else test(v); }
    return out;
  }
  /** hide / show the subject for a comparison render; the shared pool packs only once per frame, so ask it to do so now */
  private toggle(on: boolean[] | null) {
    const f = this.subject!.all; let pool = false;
    for (let i = 0; i < f.length; i++) { f[i].visible = on ? on[i] : false; if (!(f[i] as any).isObject3D) pool = true; }
    if (pool) inst.sync(this.game.gfx.scene, 0);
    (globalThis as any).__folk?.resync(); (globalThis as any).__animals?.resync(); // real people and animals are drawn for the feature by their kits
  }

  // ------------------------------------------------------------------ rays
  private ray(o: THREE.Vector3, d: THREE.Vector3, len: number): number {
    const hit = this.game.world.castRay(new RAPIER.Ray({ x: o.x, y: o.y, z: o.z }, { x: d.x, y: d.y, z: d.z }), len, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); });
    return hit ? hit.timeOfImpact : len;
  }
  clear(e: THREE.Vector3): boolean {
    const d = this.d;
    for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (this.ray(e, d.set(x, y, z), 1.1) < 1.05) return false;
    return true;
  }
  /** share of the subject the eye can see past fixed geometry (its own colliders do not count as blockers) */
  sight(e: THREE.Vector3, s: { c: THREE.Vector3; half: THREE.Vector3 }): number {
    let n = 0; const box = this.bx.setFromCenterAndSize(s.c, this.v.copy(s.half).multiplyScalar(2)).expandByScalar(0.9), p = new THREE.Vector3(), d = new THREE.Vector3();
    const T = [[0, 0, 0], [0, 0.8, 0], [0.7, 0.2, 0], [-0.7, 0.2, 0], [0, 0.2, 0.7], [0, 0.2, -0.7]];
    for (const [x, y, z] of T) {
      p.set(s.c.x + s.half.x * x, s.c.y + s.half.y * y, s.c.z + s.half.z * z);
      d.copy(p).sub(e); const len = d.length() || 1; d.divideScalar(len);
      const h = this.ray(e, d, len);
      if (h >= len - 0.5 || box.containsPoint(p.copy(e).addScaledVector(d, h))) n++;
    }
    return n / T.length;
  }

  private candidates(s: Spot, q: Subject): View[] {
    const city = this.game.city, out: View[] = [], sx = s.x - q.c.x, sz = s.z - q.c.z;
    const az0 = Math.hypot(sx, sz) > 2 ? Math.atan2(sx, sz) : null, base = THREE.MathUtils.clamp(Math.min(q.r / 0.235, Math.max(q.r * 1.3, 3 * Math.sqrt(q.area))), 7, 75);
    const sun = (this.game.gfx as any).sunDir as THREE.Vector3 | undefined;
    const men = this.picky ? boxPeople(this.game, q.c, 45, q.all) : []; // simple figures close to the lens spoil the picture: rather another side
    const consider = (eye: THREE.Vector3, asShipped: boolean, el: number) => {
      const g = city.heightAt(eye.x, eye.z);
      if (q.c.y > g - 3 && eye.y < g + 1.5) eye.y = g + 1.5;
      // hills: the line of sight must pass over the ground too (rays miss terrain that has no collider yet); go up until it does
      if (q.c.y > city.heightAt(q.c.x, q.c.z) - 1) {
        const y0 = eye.y;
        for (let i = 1; i < 8; i++) {
          const t = i / 8, need = city.heightAt(eye.x + (q.c.x - eye.x) * t, eye.z + (q.c.z - eye.z) * t) + 0.9 * (1 - t);
          if (eye.y + (q.c.y - eye.y) * t < need) eye.y = Math.max(eye.y, (need - q.c.y * t) / (1 - t));
        }
        const lift = eye.y - y0, flat = Math.hypot(eye.x - q.c.x, eye.z - q.c.z);
        if (lift > 0.01) { if (eye.y - q.c.y > flat * 2.2) return; el = Math.atan2(eye.y - q.c.y, flat); if (asShipped) { asShipped = false; this.notes.push('the shipped view: the hillside stands between the camera and the feature'); } }
      }
      if (!this.clear(eye)) { if (asShipped) this.notes.push('the shipped view: the camera is inside or against a wall'); return; }
      const los = this.sight(eye, q);
      if (los < 0.5) { if (asShipped) this.notes.push('the shipped view: a building stands between the camera and the feature'); return; }
      if (this.street && Math.abs(eye.x) < 506 && Math.abs(eye.z) < 506 && this.alley(eye, q, el)) { this.tight++; if (asShipped) this.notes.push('the shipped view: from an alley or yard, walls close on several sides'); return; }
      const f = new THREE.Vector3().copy(q.c).sub(eye), dist = f.length(); f.divideScalar(dist || 1);
      const right = new THREE.Vector3().crossVectors(f, UP).normalize(), up = new THREE.Vector3().crossVectors(right, f);
      let near = 0, k = 0; const d = new THREE.Vector3();
      for (const x of [-0.75, -0.3, 0.3, 0.75]) for (const y of [-0.15, 0.15, 0.4]) { k++; if (this.ray(eye, d.copy(f).addScaledVector(right, x).addScaledVector(up, y).normalize(), 6) < Math.min(6, dist * 0.6)) near++; }
      const az = Math.atan2(eye.x - q.c.x, eye.z - q.c.z), size = base / dist;
      let sc = 4 * los - 3 * (near / k) - 0.7 * Math.abs(Math.log(size)) - 1.2 * Math.abs(el - 0.28);
      if (az0 !== null) sc += 0.6 * Math.cos(az - az0);
      if (sun && !this.night) sc -= 0.4 * (f.x * sun.x + f.z * sun.z); // not straight into the sun
      // forest: trees have no collider, so rays do not see them; stay inside the feature's clearing or above the crowns
      const gy = city.heightAt(eye.x, eye.z);
      if (inRural(eye.x, eye.z) && eye.y < gy + 14 && !inClearing(eye.x, eye.z)) sc -= 2 * forestMask(eye.x, eye.z, gy);
      if (asShipped) sc += 0.8;
      let crowd = 0; for (const p of men) { d.copy(p).sub(eye); d.y += 1; const l = d.length(); if (l < 8 && (l < 1.5 || d.dot(f) / l > 0.6)) crowd++; }
      sc -= Math.min(3, crowd * 1.5);
      out.push({ eye, look: q.c.clone(), score: sc, asShipped });
    };
    const e0 = new THREE.Vector3(s.x, s.y + 1.7, s.z), d0 = e0.distanceTo(q.c);
    if (d0 > 3) consider(e0, true, Math.atan2(e0.y - q.c.y, Math.hypot(sx, sz)));
    if (this.alt && this.alt.distanceTo(e0) > 2 && this.alt.distanceTo(q.c) > 3) consider(this.alt.clone(), false, Math.atan2(this.alt.y - q.c.y, Math.hypot(this.alt.x - q.c.x, this.alt.z - q.c.z)));
    // the author's direction, a little higher and further back: over the heads of whatever crowds the spot itself
    if (d0 > 3) for (const [bk, h] of [[0, 2.5], [4, 3], [8, 5]]) {
      const l = Math.hypot(sx, sz) || 1, e = new THREE.Vector3(e0.x + (sx / l) * bk, e0.y + h, e0.z + (sz / l) * bk);
      consider(e, false, Math.atan2(e.y - q.c.y, Math.hypot(e.x - q.c.x, e.z - q.c.z)));
    }
    for (const m of [1, 1.6, 2.6, 0.65, 0.4]) for (const el of [0.1, 0.3, 0.6, 1.0]) for (let i = 0; i < 12; i++) {
      const a = (az0 ?? 0) + (i / 12) * Math.PI * 2, D = Math.max(4.5, base * m), h = Math.cos(el) * D;
      consider(new THREE.Vector3(q.c.x + Math.sin(a) * h, q.c.y + Math.sin(el) * D, q.c.z + Math.cos(a) * h), false, el);
    }
    out.sort((p, r) => r.score - p.score);
    // the best few that really differ, so a second try is not the same picture again
    const pick: View[] = [];
    for (const v of out) { if (pick.length >= TRIES) break; if (pick.every((p) => p.eye.distanceTo(v.eye) > Math.max(4, base * 0.45))) pick.push(v); }
    const own = out.find((v) => v.asShipped); if (own && !pick.includes(own) && this.notes.length === 0) this.notes.push('the shipped view: the feature is small or the foreground is blocked');
    return pick;
  }

  /** show scenes in the street grid: no looking straight down, no camera between walls, and off the street only from well above it */
  private alley(eye: THREE.Vector3, q: Subject, el: number): boolean {
    if (el > 0.72 && q.r < 14) return true;
    let walls = 0;
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; if (this.ray(eye, this.d.set(Math.sin(a), 0, Math.cos(a)), 8) < 8) walls++; }
    if (walls >= 3) return true;
    // what the picture's edges look at must not be a wall next to the lens (the subject itself may be close)
    const yaw = Math.atan2(q.c.x - eye.x, q.c.z - eye.z), dist = eye.distanceTo(q.c), far = Math.min(9, dist * 0.7); let near = 0;
    for (const o of [-0.7, -0.45, 0.45, 0.7]) if (this.ray(eye, this.d.set(Math.sin(yaw + o), -0.1, Math.cos(yaw + o)), far) < far) near++;
    if (near >= 2) return true;
    const road = (v: number) => Math.abs(v - Math.round(v / 82) * 82);
    return Math.min(road(eye.x), road(eye.z)) > 17 && eye.y < this.game.city.heightAt(eye.x, eye.z) + 9;
  }

  private tight = 0;
  private light() {
    const q = this.subject; if (!q || !this.night) return;
    const v = this.views[this.i]; if (!v) return;
    // over the camera-side shoulder of the subject, 1.3 radii out
    const d = this.d.copy(v.eye).sub(q.c).normalize(), k = Math.min(Math.max(3, q.r * 1.2), v.eye.distanceTo(q.c) * 0.8, 14);
    this.fill.position.copy(q.c).addScaledVector(d, k); this.fill.position.y += Math.min(6, 1 + q.r * 0.5);
    const l = this.fill.position.distanceTo(q.c);
    this.fill.distance = l * 6; this.fill.intensity = 2.2 * l * l;
  }

  // ------------------------------------------------------------------ proof by picture
  /** rig A/B (tools/qa/examples/proof-ab.mjs): false = the old way, every picture with its own shadow maps and matrix walk */
  lean = true; grabs = 0;
  private grab(buf: Uint8Array, again = false) {
    const R = this.game.gfx.renderer, S = this.game.gfx.scene, old = R.getRenderTarget(), au = R.shadowMap.autoUpdate, mu = S.matrixWorldAutoUpdate;
    // up to 4 pictures a try, 13 tries (6-8 ms a frame while framing). The camera has stood here for 0.2 s: the frame's shadow maps
    // fit, and nothing moves between two pictures of one try
    if (this.lean) { R.shadowMap.autoUpdate = false; if (again) S.matrixWorldAutoUpdate = false; }
    this.grabs++;
    try { R.setRenderTarget(this.rt); R.clear(); R.render(S, this.game.gfx.camera); R.readRenderTargetPixels(this.rt!, 0, 0, W, H, buf); }
    finally { R.setRenderTarget(old); R.shadowMap.autoUpdate = au; S.matrixWorldAutoUpdate = mu; }
  }
  /** share of the picture's middle taken by things well in front of the subject (a tree, a rail at the lens), 0-1 */
  private foreground(v: View): number {
    const { gfx } = this.game, scene = gfx.scene, cam = gfx.camera, R = gfx.renderer, q = this.subject!;
    const bg = scene.background, om = scene.overrideMaterial, far = cam.far, au = R.shadowMap.autoUpdate, alpha = R.getClearAlpha(), vis = q.all.map((m) => m.visible);
    R.getClearColor(this.clr);
    // glass, beams, mist and sky layers do not block the view: out of the solid mask
    const air: THREE.Object3D[] = [];
    scene.traverseVisible((o: any) => { const m = Array.isArray(o.material) ? o.material[0] : o.material; if (m && (m.transparent || m.depthWrite === false || m.side === THREE.BackSide || o.isSprite || o.isPoints)) air.push(o); });
    try {
      for (const o of air) o.visible = false;
      this.toggle(null);
      scene.background = null; scene.overrideMaterial = this.flatMat; R.shadowMap.autoUpdate = false; R.setClearColor(0x000000, 0);
      cam.far = Math.max(cam.near * 2, v.eye.distanceTo(q.c) * 0.6); cam.updateProjectionMatrix();
      this.grab(this.b, true);
      // the feature's own big parts (a canopy, a platform) right beside the lens spoil a picture just as well
      if (this.street) {
        this.close = 0; this.toggle(vis); cam.far = Math.max(cam.near * 2, Math.min(7, v.eye.distanceTo(q.c) * 0.5)); cam.updateProjectionMatrix(); this.grab(this.c2 ??= new Uint8Array(this.b.length), true);
        let k = 0, m = 0; for (let y = (H * 0.25) | 0; y < H; y++) for (let x = (W * 0.12) | 0; x < W; x++) { m++; if (this.c2[(y * W + x) * 4] > 60) k++; }
        this.close = k / m;
      }
    } finally {
      for (const o of air) o.visible = true;
      this.toggle(vis);
      scene.background = bg; scene.overrideMaterial = om; R.shadowMap.autoUpdate = au; R.setClearColor(this.clr, alpha);
      cam.far = far; cam.updateProjectionMatrix();
    }
    let hit = 0, n = 0;
    for (let y = (H * 0.25) | 0; y < H * 0.85; y++) for (let x = (W * 0.3) | 0; x < W * 0.8; x++) { n++; if (this.b[(y * W + x) * 4] > 60) hit++; }
    return hit / n;
  }
  private close = 0; private c2: Uint8Array | null = null;
  private bestBig: { v: View; score: number } | null = null; private bigCover = 0;
  private clr = new THREE.Color(); private nice = 1;
  private flatMat = new THREE.MeshBasicMaterial({ color: 0xffffff, fog: false, side: THREE.DoubleSide });

  /** '' = good picture, else what is wrong with it */
  private proof(v: View): string {
    this.light();
    this.rt ??= new THREE.WebGLRenderTarget(W, H, { depthBuffer: true });
    const { a, b } = this, q = this.subject!;
    this.grab(a);
    // exposure-free look at the picture: how much of it is one colour, how much contrast has it
    let mean = 0; for (let i = 0; i < a.length; i += 4) mean += a[i] * 0.3 + a[i + 1] * 0.59 + a[i + 2] * 0.11;
    mean = mean / (W * H) || 0.5;
    const hist = new Map<number, number>(); let s1 = 0, s2 = 0, n = 0, top = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, k = (c: number) => Math.pow(Math.min(1, (c / mean) * 0.2), 0.45);
      const r = k(a[i]), g = k(a[i + 1]), l = k(a[i + 2]), Y = r * 0.3 + g * 0.59 + l * 0.11;
      s1 += Y; s2 += Y * Y; n++;
      const key = ((r * 7) | 0) * 64 + ((g * 7) | 0) * 8 + ((l * 7) | 0), c = (hist.get(key) ?? 0) + 1; hist.set(key, c); if (c > top) top = c;
    }
    const std = Math.sqrt(Math.max(0, s2 / n - (s1 / n) ** 2)), flat = top / n;
    let cover = -1, cx = 0, cy = 0; this.bigCover = 0;
    if (q.own) {
      const vis = q.all.map((r) => r.visible);
      try { this.toggle(null); this.grab(b, true); } finally { this.toggle(vis); }
      cover = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 3) { cover++; cx += x; cy += y; } }
      if (cover) { cx /= cover; cy /= cover; }
      cover /= W * H;
      if (cover < 0.003 && q.big.length) {
        const small = q.all; q.all = q.big; const v0 = q.big.map((o) => o.visible); let n1 = 0, x1 = 0;
        try { this.toggle(null); this.grab(b, true); } finally { this.toggle(v0); q.all = small; }
        for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 3) { n1++; x1 += (i / 4) % W; }
        if (n1 && x1 / n1 / W > 0.3 && flat < 0.5) this.bigCover = n1 / (W * H);
      }
    }
    const los = this.sight(v.eye, q), 
      // a picture that fails anyway needs no look at its foreground (unless it may still be the second choice)
      near = this.lean && !this.bigCover && (flat > 0.72 || std < 0.06 || mean < 5 || (cover >= 0 && cover < 0.003)) ? 1 : this.foreground(v), off = cover > 0 ? Math.max(0, Math.abs(cx / W - 0.55) - 0.17) : 0;
    this.nice = Math.max(0.05, (1 - 1.6 * near) * (1 - 2 * off));
    this.last = { near: +near.toFixed(2), eye: v.eye.toArray().map(Math.round), std: +std.toFixed(3), flat: +flat.toFixed(2), cover: +cover.toFixed(4), at: [+(cx / W).toFixed(2), +(1 - cy / H).toFixed(2)], mean: +mean.toFixed(1), los };
    if (this.picky) {
      const f = this.floor(mean); Object.assign(this.last, { floor: f.map((n) => +n.toFixed(2)) });
      if (f[0] > 0.6) { this.cover = 0; this.bigCover = 0; return 'the lower half is one empty surface'; }
      if (f[1] > 0.72) { this.cover = 0; this.bigCover = 0; return 'mostly bare grass'; }
      if (cover >= 0 && cover < 0.02 && this.bigCover < 0.04) { this.cover = 0; this.bigCover = 0; return 'the feature is tiny in the picture'; }
    }
    if (flat > 0.72 || std < 0.06) return 'the picture is one flat surface';
    if (mean < 5) return 'the picture is almost black';
    this.cover = cover < 0 ? 1 : cover;
    if (cover >= 0 && cover < 0.003) return 'nothing of the feature can be seen';
    if (this.street && near < 1 && this.close > 0.15) return 'something big stands close beside the camera';
    if (near > 0.45) return 'something stands right in front of the camera';
    if (cover >= 0.003 && (cx / W < 0.24 || cy / H < 0.2)) return 'the feature is behind the panels or the caption';
    return '';
  }

  debug() { return { active: this.ready, visible: this.fill.intensity > 0, last: this.last, bad: this.bad, views: this.views.length, subject: this.subject && { c: this.subject.c.toArray().map((n) => +n.toFixed(1)), r: +this.subject.r.toFixed(1), own: this.subject.own, why: this.subject.why } }; }
}
