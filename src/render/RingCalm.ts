import * as THREE from 'three';

/**
 * RingCalm - marker rings and discs that lie across a driving lane while their feature is idle are drawn as a thin,
 * faint line there (hundreds of start markers used to cover the streets with bright bands). Off the lanes, during a run
 * (the feature's busy() is true) and for features without busy() nothing changes. Used by SharedInst; `?ringcalm=0` = off.
 */
const PITCH = 82, EDGE = 500, LANE = 8.2;
export const calmOn = !(typeof location !== 'undefined' && /[?&]ringcalm=0/.test(location.search));

/** Adds the per-instance `hbIdle` (0..1) to a flat marker material: fainter on lanes; rings (line = true) also thinner. */
export function laneCalm(m: THREE.Material, line: boolean) {
  const prev = m.onBeforeCompile, key = line ? 'inst-ring-line-calm2' : 'inst-disc-calm2';
  m.onBeforeCompile = (s, r) => {
    prev.call(m, s, r);
    // judged per pixel: a 150 m ring has corners 20 m apart, which would miss a 16 m wide road
    s.vertexShader = 'attribute float hbIdle;\nvarying vec4 vCalm;\nvarying float vEdge;\n' + s.vertexShader.replace('#include <project_vertex>', `
      vCalm = vec4(0.0); vEdge = 0.0;
      #ifdef USE_INSTANCING
      { vCalm = vec4((modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz, hbIdle);
        float hbS2 = length(instanceMatrix[0].xyz), hbR2 = length(position.xz);
        vEdge = hbR2 < 0.99 ? hbS2 * (1.0 - length(transformed.xz)) : 0.0; }
      #endif
      #include <project_vertex>`);
    s.fragmentShader = 'varying vec4 vCalm;\nvarying float vEdge;\n' + s.fragmentShader.replace('#include <opaque_fragment>', `#include <opaque_fragment>
      if (vCalm.w > 0.0 && vCalm.y < 3.0 && max(abs(vCalm.x), abs(vCalm.z)) < ${EDGE.toFixed(1)}) {
        vec2 hbD = abs(mod(vCalm.xz + ${(PITCH / 2).toFixed(1)}, ${PITCH.toFixed(1)}) - ${(PITCH / 2).toFixed(1)});
        float hbC = vCalm.w * (1.0 - smoothstep(${(LANE - 1).toFixed(1)}, ${(LANE + 1).toFixed(1)}, min(hbD.x, hbD.y)));
        ${line ? `float hbF = max(fwidth(vEdge), 0.001);
        gl_FragColor.a *= mix(1.0, 0.4 * (1.0 - smoothstep(0.22, 0.22 + hbF, vEdge)), hbC);` : 'gl_FragColor.a *= 1.0 - 0.75 * hbC;'}
      }
      if (vCalm.w > 0.0 && vCalm.y < 6.0 && vCalm.z > 512.0 && vCalm.z < 800.0 && abs(vCalm.x) < 700.0) { // beach and piers: an idle marker is a thin line, and only for who stands near it
        float hbB = vCalm.w * smoothstep(28.0, 42.0, distance(cameraPosition, vCalm.xyz));
        ${line ? `float hbG = max(fwidth(vEdge), 0.001); gl_FragColor.a *= mix(1.0, 0.5 * (1.0 - smoothstep(0.3, 0.3 + hbG, vEdge)), vCalm.w);` : ''}
        gl_FragColor.a *= 1.0 - hbB;
      }`);
  };
  m.customProgramCacheKey = () => key;
  return m;
}

interface Rec { owner: THREE.Object3D | null; idle: number; kind: { dirty: boolean; column?: boolean } }
type Sys = Record<string, unknown> & { busy?: () => unknown };

/** Finds which feature each marker belongs to (a few features per call) and keeps the markers' `idle` in step with busy(). */
export class RingCalm {
  private of = new WeakMap<object, Sys>();
  private at = 0;
  private idleNow = new Map<Sys, number>();
  constructor(private scene: THREE.Object3D) {}

  private learn(s: Sys) {
    if (typeof s.busy !== 'function') return;
    for (const k of Object.keys(s)) {
      const v = s[k];
      if (Array.isArray(v)) { for (let i = 0; i < v.length && i < 64; i++) this.note(v[i], s); } else this.note(v, s);
    }
  }
  private note(v: unknown, s: Sys) {
    if (!v || typeof v !== 'object' || v === this.scene) return;
    const o = v as { isObject3D?: boolean; isScene?: boolean; kind?: { recs?: unknown } };
    if ((o.isObject3D && !o.isScene) || o.kind?.recs) { if (!this.of.has(v)) this.of.set(v, s); }
  }

  /** call a few times per second */
  tick(systems: readonly unknown[], kinds: Iterable<{ recs: Rec[]; dirty: boolean; column?: boolean }>) {
    for (let i = 0; i < 40 && systems.length; i++) { this.at = (this.at + 1) % systems.length; try { this.learn(systems[this.at] as Sys); } catch { /* a getter threw */ } }
    const now = this.idleNow; now.clear();
    for (const k of kinds) for (const h of k.recs) {
      const s = this.of.get(h) ?? (h.owner ? this.of.get(h.owner) : undefined);
      let v = k.column ? 1 : 0; // light columns (BeamCalm) are quiet until a run is known, ground marks loud
      if (s) { const c = now.get(s); if (c !== undefined) v = c; else { try { v = s.busy!() ? 0 : 1; } catch { v = 0; } now.set(s, v); } }
      if (h.idle !== v) { h.idle = v; k.dirty = true; }
    }
  }
  /** debug: the feature a marker belongs to */
  ownerOf(h: object & { owner: THREE.Object3D | null }): string { const s = this.of.get(h) ?? (h.owner ? this.of.get(h.owner) : undefined); return s ? (s.constructor?.name ?? '?') : '? ' + (h.owner?.name ?? ''); }
}
