import * as THREE from 'three';
import type { AudioEngine } from './AudioEngine';

/** Code-synthesised one-shots (no asset files needed). All safe before unlock. */

export function thump(e: AudioEngine, vol: number, delay: number, lowpass = 0) {
  const ctx = e.ctx;
  if (!ctx || !e.ready || vol < 0.01) return;
  try {
    const t = ctx.currentTime + delay;
    const out = ctx.createGain(); out.gain.value = vol;
    let dest: AudioNode = out;
    if (lowpass) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lowpass; out.connect(f); dest = f; }
    dest.connect(e.bus('sfx'));
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.type = 'sine'; o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(24, t + 1.3);
    og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(1, t + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, t + 1.5);
    o.connect(og); og.connect(out); o.start(t); o.stop(t + 1.6);
    const nb = e.noise();
    if (nb) {
      const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t); lp.frequency.exponentialRampToValueAtTime(80, t + 1);
      const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(0.9, t + 0.015); ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
      s.connect(lp); lp.connect(ng); ng.connect(out); s.start(t, Math.random()); s.stop(t + 1.2);
    }
    o.onended = () => { try { out.disconnect(); } catch { /* ignore */ } };
  } catch { /* ignore */ }
}

export function whoosh(e: AudioEngine, vol = 0.12) {
  const ctx = e.ctx, nb = e.noise();
  if (!ctx || !nb || !e.ready) return;
  try {
    const t = ctx.currentTime;
    const s = ctx.createBufferSource(); s.buffer = nb; s.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(500, t); bp.frequency.exponentialRampToValueAtTime(3200, t + 0.28);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.08); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.32);
    s.connect(bp); bp.connect(g); g.connect(e.bus('sfx')); s.start(t, Math.random()); s.stop(t + 0.4);
    s.onended = () => { try { g.disconnect(); } catch { /* ignore */ } };
  } catch { /* ignore */ }
}

/** Short synthesised yelp, positional. */
export function yelp(e: AudioEngine, pos: THREE.Vector3, killed: boolean, vol = 0.3) {
  const ctx = e.ctx;
  if (!ctx || !e.ready) return;
  const d = e.dist(pos.x, pos.y, pos.z);
  if (d > 90) return;
  try {
    const t = ctx.currentTime, len = killed ? 0.55 : 0.32;
    const base = 420 + Math.random() * 220;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(base, t); o.frequency.linearRampToValueAtTime(base * (killed ? 1.9 : 1.5), t + len * 0.25); o.frequency.exponentialRampToValueAtTime(base * (killed ? 0.5 : 0.8), t + len);
    const f1 = ctx.createBiquadFilter(); f1.type = 'bandpass'; f1.frequency.value = 900; f1.Q.value = 4;
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    const p = e.makePanner(pos.x, pos.y + 1.2, pos.z, true);
    o.connect(f1); f1.connect(g); g.connect(p); p.connect(e.bus('sfx'));
    o.start(t); o.stop(t + len + 0.05);
    o.onended = () => { try { p.disconnect(); } catch { /* ignore */ } };
  } catch { /* ignore */ }
}

/** A few exhaust pops/crackles in one buffer. */
export function makePops(e: AudioEngine, count: number): AudioBuffer | null {
  const ctx = e.ctx;
  if (!ctx) return null;
  const sr = ctx.sampleRate, len = Math.floor(sr * 0.5), b = ctx.createBuffer(1, len, sr), d = b.getChannelData(0);
  let at = 0;
  for (let k = 0; k < count; k++) {
    at += Math.floor(sr * (0.015 + Math.random() * 0.09));
    const dur = Math.floor(sr * (0.02 + Math.random() * 0.03)), amp = 0.5 + Math.random() * 0.5;
    let lp = 0;
    for (let i = 0; i < dur && at + i < len; i++) {
      lp += ((Math.random() * 2 - 1) - lp) * 0.35;
      d[at + i] += lp * amp * Math.exp(-i / (dur * 0.25));
    }
  }
  return b;
}
