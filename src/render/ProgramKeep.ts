import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';

/**
 * A shader program that was needed once is needed again. three.js deletes a program as soon as the last material that uses it is disposed: when the last car with a kind of paint has been
 * recycled, or a feature is unloaded, the next one compiles it from scratch. 24 Dec on the stream: a van 10 m from the camera, three programs (lamps, paint, glass), one frame of 687 ms.
 * Kept until the page ends: everything of the cars from its first use, anything else from the second time it is made. KEEP_MAX programs at most, then three does as before.
 * Costs graphics memory for the program only, no material and no texture. Stream page only; `?progkeep=0` = off (then it only counts).
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const KEEP_MAX = 100, CAR = /havoc-(vehicle|wheel|glass|detail)/;
export const progKeep = { on: Q.has('auto') && !IS_MOBILE && Q.get('progkeep') !== '0', made: 0,
  /** made although the same one existed before: how many, the newest of them */
  again: 0, kept: 0,
  /** kept ones that no material uses at this moment = saved the next time */
  unused: 0,
  /** size of the kept ones' source text; the compiled form in the driver cannot be read */
  srcKB: 0, log: [] as { at: number; key: string }[] };

const hash = (s: string) => { let a = 0x811c9dc5, b = 5381; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = (Math.imul(b, 33) + c) | 0; } return `${a >>> 0}.${b >>> 0}.${s.length}`; };

export function installProgramKeep(renderer: THREE.WebGLRenderer) {
  if (!Q.has('auto') || IS_MOBILE) return;
  const programs = renderer.info.programs as any[], push = programs.push, gl = renderer.getContext(), seen = new Set<string>(), kept: any[] = [];
  programs.push = function (...ps: any[]) {
    const n = push.apply(this, ps);
    try {
      for (const p of ps) {
        const key = String(p.cacheKey), h = hash(key), again = seen.has(h); seen.add(h); progKeep.made++;
        if (again) { progKeep.again++; if (progKeep.log.length >= 30) progKeep.log.shift(); progKeep.log.push({ at: Math.round(performance.now() / 100) / 10, key: `${key.slice(0, 24)} … ${key.slice(-60)}` }); }
        if (progKeep.on && kept.length < KEEP_MAX && (again || CAR.test(key))) { p.usedTimes++; kept.push(p); progKeep.kept++; for (const sh of [p.vertexShader, p.fragmentShader]) if (sh) progKeep.srcKB += Math.round((gl.getShaderSource(sh)?.length ?? 0) / 1024); } // one user more than three knows of
      }
    } catch { /* as before */ }
    return n;
  };
  report = () => { let u = 0; for (const p of kept) if (p.usedTimes === 1) u++; progKeep.unused = u; return { ...progKeep }; };
}
let report: () => typeof progKeep = () => progKeep;
export const progKeepReport = () => report();
