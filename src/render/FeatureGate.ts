import * as THREE from 'three';

/**
 * A feature that is built during the show appears when all its shaders are ready, not before. Until then its new top objects are left out of the main picture (ProgramHold asks `out()` before a
 * draw), at most MAX_MS; its shaders are ordered at once. Without this a big surface that is built in view (24 Dec: the park lake, 487 ms) stops the picture, because ProgramHold does not leave
 * big objects out: they could be part of what the viewer already sees. Objects of a fresh feature never are.
 * Nothing is hidden by `visible` (features set that themselves) and shadows are not touched. Not for vehicles, nor for anything that was drawn before.
 * Why not renderer.compileAsync: it orders the same programs and then asks the same question (isReady), but does it all in one frame, without the shadow shaders of instanced people and without
 * the twins. Desktop stream only, `?featgate=0` = off.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const MAX_MS = 3000;
interface Gate { who: string; tops: THREE.Object3D[]; t0: number; mats: Set<any> | null; skipped: number; frames: number }
export const featGate = { on: Q.get('featgate') !== '0', built: 0, gated: 0, timeouts: 0, maxMs: 0, skipped: 0, log: [] as { who: string; ms: number; frames: number; skipped: number; mats: number; late: boolean }[] };

export class FeatureGate {
  private gates: Gate[] = []; private of = new WeakMap<object, Gate>(); private cur: Gate | null = null; private hooked = false;
  constructor(private scene: THREE.Scene, private props: { get(m: object): any }) { }

  /** once the streamer is there: remember what the feature being built adds to the scene */
  hook() {
    if (this.hooked || !featGate.on) return;
    const fs = (globalThis as any).game?.featureStreamer; if (typeof fs?.construct !== 'function') return;
    this.hooked = true; const build = fs.construct, self = this;
    fs.construct = function (this: unknown, name: string, ...a: unknown[]) {
      const was = self.cur, g: Gate = self.cur = { who: String(name), tops: [], t0: 0, mats: null, skipped: 0, frames: 0 };
      try { return build.call(this, name, ...a); }
      finally { self.cur = was; featGate.built++; if (g.tops.length) { g.t0 = performance.now(); self.gates.push(g); featGate.gated++; } }
    };
  }

  /** something joined the scene; true = it belongs to a feature that is being built */
  joined(o: THREE.Object3D): boolean {
    if (!this.cur || !featGate.on || o.name.startsWith('vehicle:') || (o as THREE.Light).isLight) return false;
    this.cur.tops.push(o); this.of.set(o, this.cur); return true;
  }

  has(o: THREE.Object3D) { return this.of.has(o); }
  get busy() { return this.gates.length > 0; }

  /** leave this object out of the picture for now? (only asked while a gate is closed) */
  out(o: THREE.Object3D): boolean {
    const g = this.of.get(this.top(o)); if (!g || !g.t0 || performance.now() - g.t0 > MAX_MS + 500) return false; // never longer, even if tick() is no longer called
    g.skipped++; featGate.skipped++; return true;
  }

  private top(o: THREE.Object3D) { let p = o; while (p.parent && p.parent !== this.scene) p = p.parent; return p; }

  /** once per frame, with what ProgramHold has still to look at and to order: a gate waits for its own shaders only */
  tick(roots: { o: any; again: boolean }[], todo: { o: any }[]) {
    const waits = new Set<Gate | undefined>(); for (const r of roots) if (r.again) waits.add(this.of.get(r.o)); for (const d of todo) waits.add(this.of.get(this.top(d.o)));
    const now = performance.now();
    for (let i = this.gates.length - 1; i >= 0; i--) {
      const g = this.gates[i], ms = now - g.t0; g.frames++;
      if (!g.mats && !waits.has(g) && g.frames > 1) {
        g.mats = new Set();
        for (const t of g.tops) t.traverse((o: any) => { if (o.material) for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) g.mats!.add(m); });
      }
      let ready = !!g.mats;
      if (g.mats) for (const m of g.mats) { const ps = this.props.get(m).programs as Map<string, any> | undefined; if (ps) for (const p of ps.values()) if (!p.isReady()) { ready = false; break; } if (!ready) break; }
      if (!ready && ms < MAX_MS) continue;
      for (const t of g.tops) this.of.delete(t);
      this.gates.splice(i, 1);
      if (!ready) featGate.timeouts++;
      if (ms > featGate.maxMs) featGate.maxMs = Math.round(ms);
      if (featGate.log.length > 30) featGate.log.shift();
      featGate.log.push({ who: g.who, ms: Math.round(ms), frames: g.frames, skipped: g.skipped, mats: g.mats?.size ?? 0, late: !ready });
    }
  }
}
