import * as THREE from 'three';
import { Effect, EffectAttribute, BlendFunction } from 'postprocessing';

/**
 * Adaptive resolution governor (target 144 fps = 6.94 ms).
 *  - every 1 s window: average frame time > `slowMs` (8.5) -> render scale down one 5 % step (floor 0.7);
 *  - average < `fastMs` (6) -> one step up. Under vsync the frame never reads < 6.9 ms, so "holding the cap" (<= capMs)
 *    for `probeWait` windows also probes one step up; a probe that drops below the cap again doubles the wait.
 *  - CPU-bound guard: if a step down did not make the next window >= 3 % faster, the frame is not pixel-bound -> the step
 *    is undone and the governor holds for 30 s (no blur for nothing).
 * Gfx applies `scale` to the pixel ratio; a light sharpen pass runs while scale < 1.
 */
/** degrade levers of the shared-GPU mode, applied in this order (Gfx implements them) */
export const SHARED_LEVERS = ['shadows', 'ao', 'ssr', 'clutter'] as const;

/**
 * Adaptive resolution governor.
 * NORMAL mode (target 144 fps = 6.94 ms):
 *  - every 1 s window: average frame time > `slowMs` (8.5) -> render scale down one 5 % step (floor 0.7);
 *  - average < `fastMs` (6) -> one step up. Under vsync the frame never reads < 6.9 ms, so "holding the cap" (<= capMs)
 *    for `probeWait` windows also probes one step up; a probe that drops below the cap again doubles the wait.
 *  - CPU-bound guard: if a step down did not make the next window >= 3 % faster, the frame is not pixel-bound -> the step
 *    is undone and the governor holds for 30 s (no blur for nothing).
 * SHARED mode (the GPU is shared, e.g. with a local LLM: frame times are long and noisy while JS is idle; target a
 * steady 60 fps): entered on `?auto` (the stream page) or after 5 windows with frame > 14 ms and JS < 60 % of it.
 *  - decisions on the median of the last 3 windows, never sooner than `hysteresisS` after the previous change;
 *  - too slow (> 17.5 ms): one 15 % resolution step (floor 0.6), judged over 3 windows; if it did not pay (< 8 %) it is
 *    undone and resolution is left alone for 60 s, and the next lever is pulled instead: shadow distance / cascade rate
 *    -> AO off -> wet/SSR pass off -> clutter draw distance (`level` 1..4, see SHARED_LEVERS);
 *  - fast (< 12.5 ms) for `recoverS` seconds: undo the last change (stack order). A recovery that makes it slow again is
 *    re-applied and the recovery wait doubles (max 120 s).
 * Gfx applies `scale` to the pixel ratio and `level` to the levers; a light sharpen pass runs while scale < 1.
 */
export class ResGovernor {
  enabled = true;
  /** current render scale (1 = preset pixel ratio) */
  scale = 1;
  floor = 0.7;
  step = 0.05;
  slowMs = 8.5;
  fastMs = 6;
  /** a window at or under this counts as "holding vsync" */
  capMs = 7.3;
  /** last 1 s average frame time (ms) */
  frameMs = 0;
  /** last 1 s average main-thread JS per frame (ms; HitchLog) */
  jsMs = 0;
  /** true while holding because resolution did not help (CPU / submission bound) */
  cpuBound = false;
  /** 'shared': GPU shared with another heavy process, 60 fps target with degrade levers (see class doc) */
  mode: 'normal' | 'shared' = 'normal';
  /** force shared mode (Gfx sets it for ?auto) */
  forceShared = false;
  /** shared mode: number of levers pulled (SHARED_LEVERS order) */
  level = 0;
  readonly shared = { slowMs: 17.5, fastMs: 12.5, floor: 0.6, step: 0.15, hysteresisS: 10, recoverS: 10, med: 0, lastAction: '', resPaused: 0 };
  private acc = 0;
  private accJs = 0;
  private n = 0;
  private clock = 0;
  private holdUntil = 0;
  private capWindows = 0;
  private probeWait = 3;
  /** seconds to stay at full scale after a step down did not pay (doubles while it keeps not paying, max 120) */
  private cpuHold = 30;
  private pending: { from: number; ms: number; probe: boolean } | null = null;
  // shared mode state
  private hist: number[] = [];
  private sharedWins = 0;
  private calmWins = 0;
  private stack: ('res' | 'lever')[] = [];
  private judge: { kind: 'res' | 'lever' | 'recover'; what: 'res' | 'lever'; before: number; from: number; wins: number } | null = null;
  private nextChange = 0;
  private resPausedUntil = 0;
  private fastFor = 0;
  private recoverWait = 10;

  /** Feed one frame's duration (ms) and its main-thread JS (ms). Returns the new scale when it changes, else null. */
  sample(ms: number, js = 0): number | null {
    if (ms > 100) return null; // hitch / background tab
    this.acc += ms; this.accJs += js; this.n++; this.clock += ms / 1000;
    if (this.acc < 1000) return null;
    const avg = this.acc / this.n;
    this.jsMs = this.accJs / this.n;
    this.acc = 0; this.accJs = 0; this.n = 0;
    this.frameMs = avg;
    if (!this.enabled) return null;
    // ---- mode detection
    if (this.forceShared) this.mode = 'shared';
    else if (this.mode === 'normal') {
      this.sharedWins = avg > 14 && this.jsMs < 0.6 * avg ? this.sharedWins + 1 : 0;
      if (this.sharedWins >= 5) { this.mode = 'shared'; this.pending = null; this.cpuBound = false; this.shared.lastAction = 'enter shared mode'; }
    } else {
      this.calmWins = avg < 9 && this.level === 0 && this.scale >= 1 ? this.calmWins + 1 : 0;
      if (this.calmWins >= 30) { this.mode = 'normal'; this.calmWins = 0; this.sharedWins = 0; this.shared.lastAction = 'leave shared mode'; }
    }
    if (this.mode === 'shared') return this.sampleShared(avg);
    const p = this.pending;
    this.pending = null;
    if (p) {
      // judge the last change
      if (!p.probe && p.from > this.scale && avg > p.ms * 0.97) {
        // resolution does not pay: go straight back to full scale and hold there
        this.cpuBound = true; this.holdUntil = this.clock + this.cpuHold;
        this.cpuHold = Math.min(120, this.cpuHold * 2);
        return this.set(1, null);
      }
      if (!p.probe && p.from > this.scale) this.cpuHold = 30; // the step paid: GPU-bound again
      if (p.probe && avg > this.slowMs) { this.probeWait = Math.min(60, this.probeWait * 2); return this.set(p.from, null); }
    }
    if (this.clock < this.holdUntil) return this.scale < 1 ? this.set(1, null) : null;
    this.cpuBound = false;
    if (avg > this.slowMs && this.scale > this.floor + 1e-3) {
      this.capWindows = 0;
      return this.set(Math.max(this.floor, this.scale - this.step), { from: this.scale, ms: avg, probe: false });
    }
    if (this.scale < 1 - 1e-3) {
      if (avg < this.fastMs) return this.set(Math.min(1, this.scale + this.step), { from: this.scale, ms: avg, probe: true });
      if (avg <= this.capMs) {
        if (++this.capWindows >= this.probeWait) { this.capWindows = 0; return this.set(Math.min(1, this.scale + this.step), { from: this.scale, ms: avg, probe: true }); }
      } else this.capWindows = 0;
    }
    return null;
  }

  private act(what: string) { this.shared.lastAction = `${Math.round(this.clock)}s ${what}`; }

  private sampleShared(avg: number): number | null {
    const S = this.shared;
    this.hist.push(avg); if (this.hist.length > 3) this.hist.shift();
    const med = this.hist.length < 3 ? avg : this.hist.slice().sort((a, b) => a - b)[1];
    S.med = Math.round(med * 10) / 10;
    S.resPaused = Math.max(0, Math.round(this.resPausedUntil - this.clock));
    // CPU-bound window (main-thread JS is most of the frame): fewer pixels cannot help, so never trade resolution for it
    const cpuBound = this.jsMs > 0.8 * med;
    this.cpuBound = cpuBound;
    this.fastFor = med < S.fastMs ? this.fastFor + 1 : 0;
    const j = this.judge;
    if (j) {
      if (++j.wins < 3) return null;
      this.judge = null;
      this.nextChange = this.clock + S.hysteresisS;
      this.hist.length = 0; this.hist.push(avg);
      if (j.kind === 'res' && med > j.before * 0.92 && med > S.slowMs) {
        // resolution did not pay: undo, leave it for 60 s, pull a lever next time
        this.stack.pop(); this.resPausedUntil = this.clock + 60; this.act(`res ${this.scale} did not pay (${j.before.toFixed(1)} -> ${med.toFixed(1)} ms): undo`);
        return this.set(j.from, null);
      }
      if (j.kind === 'recover' && med > S.slowMs) {
        this.recoverWait = Math.min(120, this.recoverWait * 2);
        this.act(`recovery made it slow (${med.toFixed(1)} ms): re-apply, wait ${this.recoverWait}s`);
        this.stack.push(j.what);
        if (j.what === 'lever') { this.level++; return null; }
        return this.set(j.from, null);
      }
      if (j.kind === 'recover') this.recoverWait = Math.max(10, this.recoverWait * 0.75);
      return null;
    }
    if (this.clock < this.nextChange) return null;
    if (med > S.slowMs) {
      if (cpuBound && this.scale < 1 - 1e-3) {
        // a resolution step taken earlier (noise, or GPU-bound then) is pure blur now: give the pixels back
        const i = this.stack.lastIndexOf('res'); if (i >= 0) this.stack.splice(i, 1);
        const to = Math.min(1, this.scale + S.step);
        this.nextChange = this.clock + S.hysteresisS;
        this.act(`cpu-bound ${med.toFixed(1)} ms (js ${this.jsMs.toFixed(1)}): res -> ${to.toFixed(2)}`);
        return this.set(to, null);
      }
      if (!cpuBound && this.scale > S.floor + 1e-3 && this.clock >= this.resPausedUntil) {
        const to = Math.max(S.floor, this.scale - S.step);
        this.judge = { kind: 'res', what: 'res', before: med, from: this.scale, wins: 0 }; this.stack.push('res');
        this.act(`slow ${med.toFixed(1)} ms: res -> ${to.toFixed(2)}`);
        return this.set(to, null);
      }
      if (this.level < SHARED_LEVERS.length) {
        this.level++; this.stack.push('lever');
        this.judge = { kind: 'lever', what: 'lever', before: med, from: this.scale, wins: 0 };
        this.act(`slow ${med.toFixed(1)} ms: lever ${SHARED_LEVERS[this.level - 1]}`);
      }
      return null;
    }
    if (this.fastFor >= Math.max(S.recoverS, this.recoverWait) && this.stack.length) {
      this.fastFor = 0;
      const what = this.stack.pop()!;
      this.judge = { kind: 'recover', what, before: med, from: this.scale, wins: 0 };
      if (what === 'lever') { this.level--; this.act(`fast ${med.toFixed(1)} ms: undo lever ${SHARED_LEVERS[this.level]}`); return null; }
      const to = Math.min(1, this.scale + S.step);
      this.act(`fast ${med.toFixed(1)} ms: res -> ${to.toFixed(2)}`);
      return this.set(to, null);
    }
    return null;
  }

  /** compact state for the HUD / lead: mode, scale, level + lever names, window ms, JS ms, last action */
  state() {
    return { mode: this.mode, scale: this.scale, level: this.level, levers: SHARED_LEVERS.slice(0, this.level), frameMs: Math.round(this.frameMs * 10) / 10,
      jsMs: Math.round(this.jsMs * 10) / 10, med: this.shared.med, cpuBound: this.cpuBound, lastAction: this.shared.lastAction, resPausedS: this.shared.resPaused };
  }

  private set(s: number, pend: { from: number; ms: number; probe: boolean } | null): number | null {
    s = Math.round(s * 100) / 100;
    this.pending = pend;
    if (Math.abs(s - this.scale) < 1e-3) return null;
    this.scale = s;
    return s;
  }
}

/** Light contrast-adaptive sharpen (5 taps) to restore edge crispness while the render scale is below 1. */
export class SharpenEffect extends Effect {
  constructor() {
    super('HbSharpen', /* glsl */ `
      uniform float uSharp;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        vec3 c = inputColor.rgb;
        vec3 n = texture2D(inputBuffer, uv + vec2(0.0, texelSize.y)).rgb, s = texture2D(inputBuffer, uv - vec2(0.0, texelSize.y)).rgb;
        vec3 e = texture2D(inputBuffer, uv + vec2(texelSize.x, 0.0)).rgb, w = texture2D(inputBuffer, uv - vec2(texelSize.x, 0.0)).rgb;
        vec3 mn = min(c, min(min(n, s), min(e, w))), mx = max(c, max(max(n, s), max(e, w)));
        // CAS-style: less sharpening where local contrast is already high (no halos on hard edges)
        vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
        vec3 wgt = -amp * uSharp * 0.2;
        outputColor = vec4(clamp((c + (n + s + e + w) * wgt) / (1.0 + 4.0 * wgt), 0.0, 1.0), inputColor.a);
      }`,
    { blendFunction: BlendFunction.SRC, attributes: EffectAttribute.CONVOLUTION, uniforms: new Map([['uSharp', new THREE.Uniform(0)]]) });
  }
  set amount(v: number) { this.uniforms.get('uSharp')!.value = v; }
}
