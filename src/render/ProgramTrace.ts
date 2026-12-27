import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';

/**
 * Which object forces a shader compile in the middle of a frame? Every program made by a draw (not by Warmup / MeshMerge) blocks the frame at its first use, on the
 * stream 100-300 ms each. For each one: the object and its feature group, the material, the parts of three's cache key that no older program of the same shader had,
 * and the ms the first use waited. Warmed programs that were used before the driver was done are listed as `early`. On with ?auto; `?progtrace=0` off. PerfBeacon sends it as `progTrace`.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
interface Rec { at?: number[]; geo?: string; t: number; had: number; vis: number; ms: number; how: 'draw' | 'early'; obj: string; mat: string; diff: string }
export const progTrace = { on: Q.has('auto') && !IS_MOBILE && Q.get('progtrace') !== '0', warmed: 0, drawn: 0, early: 0, waitMs: 0, list: [] as Rec[] };
const path = (o: any) => { const s: string[] = []; for (let p = o; p && !p.isScene && s.length < 6; p = p.parent) s.push(p.name || p.type); return s.join(' < '); };

export function installProgramTrace(renderer: THREE.WebGLRenderer) {
  if (!progTrace.on) return;
  try {
    const R = renderer as any, programs = renderer.info.programs as any[], rbd = R.renderBufferDirect;
    let obj: any = null, mat: any = null, shadow = false; const props = R.properties, born = new WeakMap<object, number>();
    R.renderBufferDirect = function (cam: unknown, scene: unknown, geo: unknown, m: unknown, o: unknown, g: unknown) {
      obj = o; mat = m; shadow = !scene; if (!born.has(o as object)) born.set(o as object, performance.now());
      try { return rbd.call(this, cam, scene, geo, m, o, g); } finally { obj = null; }
    };
    const push = programs.push;
    programs.push = function (...ps: any[]) {
      try { for (const p of ps) watch(p, obj !== null); } catch { /* trace only */ }
      return push.apply(this, ps);
    };
    const differs = (key: string) => {
      const a = key.split(','); let best = 1e9, out = 'new shader';
      for (const q of programs) {
        const b = String(q.cacheKey).split(','); if (b[0] !== a[0] || b.length !== a.length) continue;
        const d: string[] = []; for (let i = 0; i < a.length && d.length < best; i++) if (a[i] !== b[i]) d.push(`${i - a.length}:${b[i].slice(0, 40)}>${a[i].slice(0, 40)}`);
        if (d.length < best) { best = d.length; out = d.slice(0, 5).join(' '); }
      }
      return out;
    };
    /** the same material had another program before: which key fields changed (index from the front: 0 shader, defines in pairs, then three's parameters in order) */
    const own = (p: any) => {
      const ps = props.get(mat ?? {})?.programs as Map<string, any> | undefined; if (!ps || ps.size < 2) return '';
      const cut = (k: string) => k.replace('HB_DYN,,', ''), a = cut(String(p.cacheKey)).split(','), dyn = String(p.cacheKey).includes('HB_DYN'); let best = 1e9, out = '';
      for (const q of ps.values()) { if (q === p) continue; const b = cut(String(q.cacheKey)).split(','), d: string[] = []; if (dyn !== String(q.cacheKey).includes('HB_DYN')) d.push(dyn ? '+HB_DYN' : '-HB_DYN'); for (let i = 0; i < Math.max(a.length, b.length) && d.length < best; i++) if (a[i] !== b[i]) d.push(`${i}:${(b[i] ?? '').slice(-24)}>${(a[i] ?? '').slice(-24)}`); if (d.length < best) { best = d.length; out = `OWN(${d.length}) ` + d.slice(0, 6).join(' '); } }
      return out;
    };
    const watch = (p: any, drawn: boolean) => {
      const diff = differs(p.cacheKey), gu = p.getUniforms; if (drawn) progTrace.drawn++; else progTrace.warmed++;
      p.getUniforms = function () {
        delete p.getUniforms; if (p.getUniforms !== gu) p.getUniforms = gu;
        const t = performance.now(), r = gu.call(p), ms = performance.now() - t;
        if (drawn || ms > 5) {
          if (!drawn) progTrace.early++; progTrace.waitMs += ms;
          const l = progTrace.list; l.push({ at: obj ? [Math.round(obj.matrixWorld.elements[12]), Math.round(obj.matrixWorld.elements[14])] : undefined, geo: ms > 40 ? `${obj?.geometry?.type} ${obj?.geometry?.attributes?.position?.count}` : undefined, t: Math.round(t / 100) / 10, ms: Math.round(ms * 10) / 10, how: drawn ? 'draw' : 'early', had: props.get(mat ?? {})?.programs?.size ?? 0, vis: Math.round((t - (born.get(obj ?? {}) ?? t)) / 100) / 10, obj: (shadow ? '[shadow] ' : '') + path(obj), mat: `${mat?.type} ${mat?.name ?? ''}${mat?.transparent ? ' transp' : ''} side${mat?.side} ${String(p.name)}`, diff: own(p) || diff });
          if (l.length > 80) l.shift();
        }
        return r;
      };
    };
  } catch (e) { console.warn('[ProgramTrace]', e); }
}
/** for the beacon: totals and everything since the last call */
let sent = 0;
export function progTraceReport() {
  const T = progTrace; if (!T.on) return null;
  const l = T.list.filter((r) => r.t > sent); if (l.length) sent = l[l.length - 1].t;
  return { warmed: T.warmed, drawn: T.drawn, early: T.early, waitMs: Math.round(T.waitMs), list: l.slice(-25) };
}
