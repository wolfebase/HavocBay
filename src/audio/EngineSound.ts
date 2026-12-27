import * as THREE from 'three';
import type { Vehicle, VehicleSpec } from '../entities/Vehicle';
import { AUDIO, AudioEngine, LoopHandle, NULL_LOOP } from './AudioEngine';
import { makePops } from './Synth';

const E = AUDIO + 'oga/engine/';
const M = E + 'motor_loops/';

export interface EngineProfile { pitch: number; layers: [string, string, string]; motor: string | null; motorGain: number; burble: boolean; filter: number; }

/** Pick a sound character from the vehicle's mass / power-to-weight. */
export function profileFor(spec: VehicleSpec): EngineProfile {
  const pw = spec.enginePower / spec.mass;
  if (spec.mass >= 2000) return { pitch: spec.mass > 2300 ? 0.68 : 0.78, layers: [E + 'engine_loop_0.wav', E + 'engine_loop_1_0.wav', E + 'engine_loop_2_0.wav'], motor: null, motorGain: 0, burble: false, filter: 0.8 };
  if (pw >= 13) return { pitch: 1.28, layers: [E + 'engine_loop_1_0.wav', E + 'engine_loop_4_0.wav', E + 'engine_loop_5_0.wav'], motor: M + 'motorseamless13.wav', motorGain: 0.3, burble: true, filter: 1.25 };
  if (spec.mass >= 1500 && pw >= 10) return { pitch: 0.88, layers: [E + 'engine_loop_0.wav', E + 'engine_loop_2_0.wav', E + 'engine_loop_3_0.wav'], motor: M + 'motorseamless06.wav', motorGain: 0.28, burble: true, filter: 1 };
  return { pitch: 1.0, layers: [E + 'engine_loop_1_0.wav', E + 'engine_loop_3_0.wav', E + 'engine_loop_4_0.wav'], motor: M + 'motorseamless02.wav', motorGain: 0.12, burble: false, filter: 0.9 };
}

const LIMITS = [0.16, 0.31, 0.48, 0.66, 0.84, 1.01];
const CENTRES = [0.15, 0.5, 0.85];
const VREF = 0.6;

/** Full multi-layer engine for the player's car: simulated RPM with 6 fake gears, crossfaded loops, throttle-driven lowpass, overrun pops. */
export class PlayerEngine {
  rpm = 0.12; gear = 0; shiftT = 0; prevThr = 0; popCd = 0; thrS = 0;
  private prof: EngineProfile;
  private layers: LoopHandle[] = [NULL_LOOP, NULL_LOOP, NULL_LOOP];
  private motor: LoopHandle = NULL_LOOP;
  private mix: GainNode | null = null; private lp: BiquadFilterNode | null = null;
  private w = [0, 0, 0];
  private pops: (AudioBuffer | null)[] = [];
  private tmp = new THREE.Vector3();
  constructor(private eng: AudioEngine, public v: Vehicle) { this.prof = profileFor(v.spec); }

  private ensure(): boolean {
    const e = this.eng, ctx = e.ctx;
    if (!ctx || !e.ready) return false;
    if (!this.mix) {
      this.mix = ctx.createGain(); this.mix.gain.value = 0;
      this.lp = ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.frequency.value = 1200; this.lp.Q.value = 0.7;
      this.mix.connect(this.lp); this.lp.connect(e.bus('sfx'));
      for (let i = 0; i < 3; i++) this.pops.push(makePops(e, 2 + i));
    }
    for (let i = 0; i < 3; i++) if (!this.layers[i].alive) this.layers[i] = e.loop(this.prof.layers[i], { volume: 0, dest: this.mix });
    if (this.prof.motor && !this.motor.alive) this.motor = e.loop(this.prof.motor, { volume: 0, dest: this.mix });
    return true;
  }

  update(dt: number) {
    if (!this.ensure()) return;
    const v = this.v, spec = v.spec, p = this.prof;
    const thr = Math.abs(v.input.throttle);
    const sp = Math.min(1.05, Math.abs(v.speed) / spec.topSpeed);
    let g = 0; while (g < 5 && sp > LIMITS[g]) g++;
    if (g !== this.gear) {
      if (g > this.gear && sp > 0.05) { this.shiftT = 0.22; this.rpm -= 0.14; if (p.burble && thr > 0.5) this.pop(0.35); }
      else if (g < this.gear) this.rpm += 0.1;
      this.gear = g;
    }
    const lo = g ? LIMITS[g - 1] : 0, frac = Math.min(1, Math.max(0, (sp - lo) / (LIMITS[g] - lo)));
    let target = 0.17 + 0.8 * (0.12 + 0.88 * frac) + 0.05 * thr - 0.04 * (1 - thr);
    const rev = 0.12 + 0.55 * thr;
    target = sp < 0.02 ? rev : Math.max(target, rev * Math.max(0, 1 - sp * 12));
    if (v.feel && v.feel.drift > 0.2) target = Math.min(1, target + 0.22 * v.feel.drift * thr); // wheels spin up in a slide
    this.rpm += (target - this.rpm) * Math.min(1, dt * (target > this.rpm ? 9 : 5));
    this.rpm = Math.min(1, Math.max(0.08, this.rpm));
    if (this.shiftT > 0) this.shiftT -= dt;
    this.thrS += (thr - this.thrS) * Math.min(1, dt * 8);

    // overrun pops on lift-off
    this.popCd -= dt;
    if (p.burble && this.prevThr > 0.6 && thr < 0.15 && this.rpm > 0.5 && this.popCd <= 0) { this.pop(0.25 + this.rpm * 0.3); this.popCd = 0.5; }
    this.prevThr = thr;

    // layer weights (equal power)
    const r = this.rpm; let sum = 0;
    for (let i = 0; i < 3; i++) {
      let w = Math.max(0, 1 - Math.abs(r - CENTRES[i]) / 0.38);
      if ((i === 0 && r < CENTRES[0]) || (i === 2 && r > CENTRES[2])) w = 1;
      this.w[i] = w; sum += w;
    }
    const k = sum > 0 ? 1 / sum : 0, rb = VREF + 1.6 * r;
    for (let i = 0; i < 3; i++) {
      const l = this.layers[i];
      l.setVolume(Math.sqrt(this.w[i] * k), 0.04);
      l.setRate(Math.min(3, Math.max(0.5, p.pitch * rb / (VREF + 1.6 * CENTRES[i]))), 0.03);
    }
    if (this.motor.alive) { this.motor.setVolume(p.motorGain * (0.15 + 0.85 * this.thrS) * (0.3 + r), 0.06); this.motor.setRate(p.pitch * (0.7 + 1.3 * r), 0.03); }
    const cut = this.shiftT > 0 ? 0.5 : 1;
    this.mix!.gain.setTargetAtTime((0.3 + 0.55 * this.thrS) * cut * this.eng.engK, this.eng.now, 0.05);
    this.lp!.frequency.setTargetAtTime((700 + 5200 * (0.2 * r + 0.8 * this.thrS)) * p.filter, this.eng.now, 0.06);
  }

  private pop(vol: number) {
    const b = this.pops[(Math.random() * this.pops.length) | 0];
    if (b) this.eng.play(b, { volume: vol, rateJitter: 0.15, position: this.tmp.copy(this.v.position) });
  }

  stop() {
    for (const l of this.layers) l.stop();
    this.motor.stop();
    const m = this.mix;
    if (m) { m.gain.setTargetAtTime(0, this.eng.now, 0.05); setTimeout(() => { try { m.disconnect(); } catch { /* ignore */ } }, 400); }
    this.mix = null; this.layers = [NULL_LOOP, NULL_LOOP, NULL_LOOP]; this.motor = NULL_LOOP;
  }
}
