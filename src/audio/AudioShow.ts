import type { Game } from '../core/Game';
import { AudioEngine, BusName } from './AudioEngine';

const SHOW = { x: 260, y: 90, z: 760 };
const MAX_VOICES = 24;
const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
type P3 = { x: number; y: number; z: number };

interface Loop { name: string; g: GainNode; pan: PannerNode; stop: () => void; target: number; low: number; }

/**
 * Stream-showcase audio: drone-show rotor hum + formation chord swell, fireworks (bus 'firework' or `game.fireworks`), parade drum
 * (`game.parade.beat`), blimp drone (`game.blimp`), UFO warble (`game.ufo`), gulls (`game.birds` exists), whale / dolphin splashes
 * (bus 'splash' with kind), plus stream hygiene (a "click to enable sound" chip while the context is locked) and the showreel music duck.
 * Everything is polled defensively (other systems may not exist yet); nothing is imported from their files. Synth only, <= 24 voices.
 */
export class AudioShow {
  private loops = new Map<string, Loop>();
  private voices = 0;
  private pollT = 0; private chipT = 0; private chip: HTMLElement | null = null;
  private lastForm = ''; private active = false; private fade = 0; private showD = 999;
  private spot = false;
  private lastBeat: any = undefined; private beatN = 0;
  private gullT = 5; private fwSeen = 0;
  private fireworksBursts = 0;
  lastError = '';
  private info: Record<string, any> = {};

  constructor(private game: Game, private e: AudioEngine, private places: { bd: number }) {
    game.bus.on('firework', (ev: any) => { try { this.firework(ev.pos, ev.kind); } catch (err: any) { this.lastError = 'firework: ' + err?.message; } });
    (game.bus as any).on('splash', (ev: any) => { if (ev && (ev.kind === 'whale' || ev.kind === 'dolphin')) { try { this.splash(ev.position, ev.kind); } catch (err: any) { this.lastError = 'splash: ' + err?.message; } } });
  }

  // ---------------- helpers ----------------
  private take(sec: number): boolean {
    if (this.voices >= MAX_VOICES) return false;
    this.voices++; setTimeout(() => { this.voices--; }, sec * 1000 + 100); return true;
  }
  private pdest(bus: BusName, p: P3, sec: number): AudioNode {
    const pan = this.e.makePanner(p.x, p.y, p.z, false); pan.connect(this.e.bus(bus));
    setTimeout(() => { try { pan.disconnect(); } catch { /* ignore */ } }, sec * 1000 + 500);
    return pan;
  }
  private osc(dst: AudioNode, type: OscillatorType, f: number, t: number, dur: number, vol: number, atk = 0.01, f1?: number, lp = 0) {
    const ctx = this.e.ctx!, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t); if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol), t + atk); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); let n: AudioNode = g;
    if (lp) { const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = lp; n.connect(fl); n = fl; }
    n.connect(dst); o.start(t); o.stop(t + dur + 0.05);
  }
  private noise(dst: AudioNode, t: number, dur: number, vol: number, f0: number, f1: number, q = 1, type: BiquadFilterType = 'bandpass', atk = 0.01) {
    const ctx = this.e.ctx!, b = this.e.noise(); if (!b) return;
    const s = ctx.createBufferSource(); s.buffer = b; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q; f.frequency.setValueAtTime(f0, t); f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + atk); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f); f.connect(g); g.connect(dst); s.start(t, Math.random() * 1.5); s.stop(t + dur + 0.05);
  }
  /** continuous positional loop layer (counts as one voice) */
  private loop(name: string, bus: BusName, p: P3, build: (dst: AudioNode) => () => void): Loop {
    let l = this.loops.get(name);
    if (l) return l;
    const ctx = this.e.ctx!, g = ctx.createGain(); g.gain.value = 0;
    const pan = this.e.makePanner(p.x, p.y, p.z, false); pan.refDistance = 40; pan.rolloffFactor = 1; g.connect(pan); pan.connect(this.e.bus(bus));
    const stop = build(g);
    l = { name, g, pan, stop: () => { stop(); try { g.disconnect(); pan.disconnect(); } catch { /* ignore */ } }, target: 0, low: 0 };
    this.loops.set(name, l); this.voices++;
    return l;
  }
  private drive(name: string, target: number, p?: P3) {
    const l = this.loops.get(name); if (!l) return;
    if (p && l.pan.positionX) { l.pan.positionX.value = p.x; l.pan.positionY.value = p.y; l.pan.positionZ.value = p.z; }
    if (Math.abs(l.target - target) > 0.004 || (target === 0 && l.target !== 0)) { l.target = target; l.g.gain.setTargetAtTime(target, this.e.now, 0.5); }
  }
  private reap(dt: number) {
    for (const [k, l] of this.loops) {
      if (l.target > 0.0005) { l.low = 0; continue; }
      l.low += dt; if (l.low > 4) { l.stop(); this.loops.delete(k); this.voices--; }
    }
  }

  // ---------------- loop builders ----------------
  /** massed rotor hum: detuned saws + AM'd whir noise */
  private rotors(dst: AudioNode) {
    const ctx = this.e.ctx!, nodes: OscillatorNode[] = [];
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700; lp.connect(dst);
    for (let i = 0; i < 6; i++) { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sawtooth'; o.frequency.value = 104 + i * 6.3 + (i % 2) * 2.1; g.gain.value = 0.05; o.connect(g); g.connect(lp); o.start(); nodes.push(o); }
    const am = ctx.createOscillator(), ag = ctx.createGain(); am.frequency.value = 7.3; ag.gain.value = 0.02; const wg = ctx.createGain(); wg.gain.value = 0.03; am.connect(ag); ag.connect(wg.gain); am.start(); nodes.push(am);
    const nb = this.e.noise()!, s = ctx.createBufferSource(); s.buffer = nb; s.loop = true; const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 1.4; s.connect(bp); bp.connect(wg); wg.connect(dst); s.start(0, Math.random());
    return () => { for (const o of nodes) { try { o.stop(); } catch { /* ignore */ } } try { s.stop(); } catch { /* ignore */ } };
  }
  private blimpDrone(dst: AudioNode) {
    const ctx = this.e.ctx!, nodes: OscillatorNode[] = [];
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 320; lp.connect(dst);
    for (const [f, v] of [[46, 0.16], [46.7, 0.14], [92.4, 0.07]] as [number, number][]) { const o = ctx.createOscillator(), g = ctx.createGain(); o.type = 'sawtooth'; o.frequency.value = f; g.gain.value = v; o.connect(g); g.connect(lp); o.start(); nodes.push(o); }
    const l = ctx.createOscillator(), lg = ctx.createGain(); l.frequency.value = 0.4; lg.gain.value = 40; l.connect(lg); lg.connect(lp.frequency); l.start(); nodes.push(l);
    return () => { for (const o of nodes) { try { o.stop(); } catch { /* ignore */ } } };
  }
  /** theremin-ish warble: sine + vibrato + slow wandering glide */
  private ufoWarble(dst: AudioNode) {
    const ctx = this.e.ctx!, o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain(), g2 = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 640; o2.type = 'triangle'; o2.frequency.value = 641; g.gain.value = 0.2; g2.gain.value = 0.05; o.connect(g); o2.connect(g2); g.connect(dst); g2.connect(dst);
    const vib = ctx.createOscillator(), vg = ctx.createGain(); vib.frequency.value = 5.6; vg.gain.value = 22; vib.connect(vg); vg.connect(o.frequency); vg.connect(o2.frequency);
    const wan = ctx.createOscillator(), wg = ctx.createGain(); wan.frequency.value = 0.37; wg.gain.value = 260; wan.connect(wg); wg.connect(o.frequency); wg.connect(o2.frequency);
    o.start(); o2.start(); vib.start(); wan.start();
    return () => { for (const x of [o, o2, vib, wan]) { try { x.stop(); } catch { /* ignore */ } } };
  }

  // ---------------- one-shots ----------------
  private swell(p: P3, idx: number) {
    if (!this.take(3.2)) return;
    const t = this.e.now + 0.02, d = this.pdest('ambience', p, 3.5), root = [57, 59, 55, 62, 60, 64][idx % 6];
    for (const iv of [0, 7, 12, 16, 19]) { this.osc(d, 'sine', mtof(root + iv) * 0.998, t, 3, 0.05, 1.1); this.osc(d, 'sine', mtof(root + iv) * 1.003, t, 3, 0.04, 1.1); }
    for (let i = 0; i < 5; i++) this.osc(d, 'sine', mtof(root + 36 + [0, 4, 7, 11, 14][i]), t + 0.3 + i * 0.12, 1.2, 0.02, 0.01); // shimmer
  }
  private firework(p: P3, kind?: string) {
    const e = this.e; if (!e.ready || e.dist(p.x, p.y, p.z) > 700 || !this.take(1.6)) return;
    const t = e.now + 0.01, d = this.pdest('sfx', p, 2);
    if (kind === 'launch') { this.noise(d, t, 0.9, 0.12, 900, 3500, 1.2, 'bandpass', 0.05); this.osc(d, 'sine', 500, t, 0.85, 0.03, 0.05, 1900); return; }
    // burst: delayed by distance (speed of sound, capped for the stream), crack + low thump + crackle tail
    const delay = Math.min(1.8, e.dist(p.x, p.y, p.z) / 343), t2 = t + delay;
    this.noise(d, t2, 0.35, 0.28, 5000, 800, 0.7, 'highpass', 0.002);
    this.osc(d, 'sine', 120, t2, 0.35, 0.3, 0.004, 40);
    for (let i = 0; i < 5; i++) this.noise(d, t2 + 0.15 + Math.random() * 0.9, 0.04, 0.07, 4500 + Math.random() * 2500, 3500, 1, 'highpass', 0.002);
  }
  private drum(vol: number) {
    if (!this.take(0.4)) return;
    const g = this.game.player.position, t = this.e.now + 0.005, d = this.pdest('ambience', { x: g.x + 25, y: 2, z: g.z + 25 }, 0.5);
    this.osc(d, 'sine', 140, t, 0.2, vol, 0.002, 55); this.noise(d, t, 0.06, vol * 0.5, 2500, 1200, 0.8);
  }
  private gull(p: P3) {
    if (!this.take(1.1)) return;
    const t = this.e.now + 0.01, d = this.pdest('ambience', p, 1.3), f = 1500 + Math.random() * 500;
    for (let i = 0; i < 2 + ((Math.random() * 2) | 0); i++) { const tt = t + i * 0.28; this.osc(d, 'sawtooth', f, tt, 0.24, 0.045, 0.02, f * 0.55, 3200); this.osc(d, 'sawtooth', f * 1.5, tt, 0.2, 0.015, 0.02, f * 0.8, 3600); }
  }
  private splash(p: P3, kind: string) {
    if (!this.take(1.6)) return;
    const t = this.e.now + 0.01, d = this.pdest('ambience', p, 2);
    this.noise(d, t, kind === 'whale' ? 1.4 : 0.7, kind === 'whale' ? 0.3 : 0.2, 2200, 300, 0.6, 'lowpass', 0.02);
    this.osc(d, 'sine', kind === 'whale' ? 90 : 160, t, 0.5, 0.15, 0.01, 50);
    if (kind === 'dolphin') for (let i = 0; i < 3; i++) this.osc(d, 'sine', 2200 + i * 500, t + 0.3 + i * 0.09, 0.1, 0.03, 0.005, 3800);
  }

  // ---------------- per-frame ----------------
  update(dt: number) {
    const g = this.game as any, e = this.e, pp = g.player.position;
    this.chipT -= dt;
    if (this.chipT <= 0) { this.chipT = 0.5; this.updateChip(); }
    if (!e.ready || !e.ctx) return;
    try {
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 0.25;
        const ds = g.droneShow?.debug?.();
        if (ds) {
          this.active = !!ds.active; this.fade = ds.fade ?? 1; this.showD = Math.hypot(pp.x - SHOW.x, pp.z - SHOW.z);
          if (this.active && ds.formation !== this.lastForm) { if (this.lastForm) this.swell(SHOW, this.beatN++); this.lastForm = ds.formation; }
          if (!this.active) this.lastForm = '';
        } else this.active = false;
        const sr = g.showreel?.debug?.(); const spot = !!sr && (sr.shot === 'spot' || sr.shot === 'bay');
        if (spot !== this.spot) { this.spot = spot; e.setMusicDuck(spot ? 3 : 0); }
        this.info = { droneShow: !!ds, showD: Math.round(this.showD), fireworks: !!g.fireworks, parade: !!g.parade, blimp: !!g.blimp, ufo: !!g.ufo, birds: !!g.birds, spotDuck: this.spot, voices: this.voices };
      }
      // drone show hum
      const hk = this.active ? Math.max(0, 1 - this.showD / 500) * this.fade : 0;
      if (hk > 0.01) { this.loop('show:rotors', 'ambience', SHOW, (dst) => this.rotors(dst)); this.drive('show:rotors', 0.6 * hk * hk + 0.05 * hk); } else this.drive('show:rotors', 0);
      // fireworks object (defensive): poll an array-ish `bursts`/`launches` count if present
      const fw = g.fireworks;
      if (fw && typeof fw.bursts === 'number' && fw.bursts !== this.fireworksBursts) { this.fireworksBursts = fw.bursts; const p = fw.lastBurst ?? fw.lastPos; if (p) this.firework(p, 'burst'); }
      // parade drum: `beat` is a counter, a boolean pulse, or a 0..1 phase that wraps
      const par = g.parade;
      if (par && par.beat !== undefined) {
        const b = par.beat;
        let hit = false;
        if (typeof b === 'number') hit = this.lastBeat !== undefined && (b !== this.lastBeat && (Number.isInteger(b) || b < this.lastBeat)) ;
        else hit = !!b && !this.lastBeat;
        if (hit) this.drum(0.22);
        this.lastBeat = b;
      } else this.lastBeat = undefined;
      // blimp drone
      const bl = g.blimp, bp = bl && (bl.position ?? bl.mesh?.position ?? bl.group?.position ?? bl.obj?.position);
      if (bp && bl.visible !== false) { const d = Math.hypot(pp.x - bp.x, pp.z - bp.z); const k = Math.max(0, 1 - d / 380); if (k > 0.01) { this.loop('blimp', 'ambience', bp, (dst) => this.blimpDrone(dst)); this.drive('blimp', 0.5 * k * k, bp); } else this.drive('blimp', 0); } else this.drive('blimp', 0);
      // UFO warble
      const uf = g.ufo, up = uf && (uf.position ?? uf.mesh?.position ?? uf.group?.position ?? uf.obj?.position);
      if (up && uf.visible !== false && uf.active !== false) { const d = Math.hypot(pp.x - up.x, pp.z - up.z); const k = Math.max(0, 1 - d / 420); if (k > 0.01) { this.loop('ufo', 'ambience', up, (dst) => this.ufoWarble(dst)); this.drive('ufo', 0.45 * k * k, up); } else this.drive('ufo', 0); } else this.drive('ufo', 0);
      // gulls over the beach when `game.birds` exists
      if (g.birds && this.places.bd < 120 && g.gfx.night < 0.5) {
        this.gullT -= dt;
        if (this.gullT <= 0) { this.gullT = 4 + Math.random() * 7; this.gull(this.tmp(pp.x + (Math.random() - 0.5) * 60, 14 + Math.random() * 10, pp.z + (Math.random() - 0.5) * 60)); }
      }
      this.reap(dt);
    } catch (err: any) { this.lastError = String(err?.stack ?? err); }
  }
  private _t = { x: 0, y: 0, z: 0 };
  private tmp(x: number, y: number, z: number): P3 { this._t.x = x; this._t.y = y; this._t.z = z; return this._t; }

  private updateChip() {
    if (typeof document === 'undefined') return;
    if (!this.chip) {
      const c = document.createElement('div');
      c.className = 'hb-sound-hint';
      // Phones: say "tap" and sit top-centre inside the safe area (bottom-centre is the touch HUD's action prompt slot).
      const touch = document.body.classList.contains('hb-touch');
      c.textContent = touch ? '🔇 tap to enable sound' : '🔇 click to enable sound';
      c.style.cssText = (touch ? 'position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom) + 14px);' /* top centre is the short-screen cash row */ : 'position:fixed;left:50%;bottom:14px;') + 'transform:translateX(-50%);padding:4px 12px;border-radius:12px;background:rgba(0,0,0,.55);color:#fff;font:12px system-ui,sans-serif;opacity:.85;pointer-events:none;z-index:99999;display:none;';
      document.body.appendChild(c); this.chip = c;
    }
    // Touch: every tap already resumes audio (TouchControls), so once the player has touched the game the chip has nothing
    // to ask for (still silent = the phone's silent switch); hide it then — on short screens it covered the cash row.
    const touched = document.body.classList.contains('hb-touch-active');
    this.chip.style.display = this.e.ready || touched ? 'none' : 'block';
  }

  voiceCount() { return this.voices; }
  debug() { return { lastError: this.lastError, ...this.info, loops: [...this.loops.values()].map((l) => ({ name: l.name, target: +l.target.toFixed(3), gain: +l.g.gain.value.toFixed(3) })) }; }
}
