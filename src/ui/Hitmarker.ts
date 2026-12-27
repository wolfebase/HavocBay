import * as THREE from 'three';
import type { Game } from '../core/Game';

/** White X flash on hit, red on kill (bigger + gold-rimmed on a headshot). Stored at `(game as any).hitmarker`. */
export class Hitmarker {
  private el: HTMLElement;
  private ticks: HTMLElement[] = [];
  private t = 0;
  private kind: 'hit' | 'kill' = 'hit';
  private head = false;

  constructor(game: Game) {
    (game as any).hitmarker = this;
    this.el = document.createElement('div');
    this.el.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none;opacity:0;';
    for (let i = 0; i < 4; i++) {
      const t = document.createElement('i');
      t.style.cssText = 'position:absolute;left:-1.5px;top:-9px;width:3px;height:8px;background:#fff;box-shadow:0 0 4px #000;transform-origin:1.5px 9px;';
      t.style.transform = `rotate(${45 + i * 90}deg) translateY(-6px)`;
      this.el.appendChild(t);
      this.ticks.push(t);
    }
    document.getElementById('ui')!.appendChild(this.el);
  }

  private kc: HTMLElement | null = null;
  private kcT = 0;

  flash(kill: boolean, head = false) {
    if (kill) {
      if (!this.kc) {
        this.kc = document.createElement('div');
        this.kc.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,34px);color:#ff3b3b;font:28px 'Bebas Neue',sans-serif;letter-spacing:4px;text-shadow:0 0 10px #000,0 2px 4px #000;pointer-events:none;opacity:0";
        this.kc.textContent = 'ELIMINATED';
        this.el.parentElement?.appendChild(this.kc);
      }
      this.kcT = 0.9; this.kc.textContent = head ? 'HEADSHOT KILL' : 'ELIMINATED';
    }
    this.t = kill ? 0.45 : 0.22;
    this.kind = kill ? 'kill' : 'hit';
    this.head = head;
    const col = kill ? '#ff2a2a' : head ? '#ffe36b' : '#ffffff';
    for (const t of this.ticks) t.style.background = col;
    this.el.style.transform = `scale(${head || kill ? 1.35 : 1})`;
  }

  update(dt: number) {
    if (this.kcT > 0 && this.kc) { this.kcT -= dt; this.kc.style.opacity = String(Math.max(0, Math.min(1, this.kcT * 2.2))); }
    if (this.t <= 0) return;
    this.t -= dt;
    const life = this.kind === 'kill' ? 0.45 : 0.22;
    this.el.style.opacity = this.t > 0 ? String(Math.min(1, (this.t / life) * 1.6)) : '0';
  }
}

/** Red damage vignette pulse, directional damage arcs towards shooters, low-health pulse + `lowHealth` bus event. */
let actx: AudioContext | null = null;
/** tiny synthesized cues (no asset dependency): near-miss whiz and a hurt thump */
function cue(kind: 'whiz' | 'hurt') {
  try {
    actx ??= new AudioContext();
    if (actx.state === 'suspended') void actx.resume();
    const t = actx.currentTime, g = actx.createGain();
    g.connect(actx.destination);
    if (kind === 'whiz') {
      const o = actx.createOscillator(); o.type = 'sawtooth';
      o.frequency.setValueAtTime(2600 + Math.random() * 600, t); o.frequency.exponentialRampToValueAtTime(500, t + 0.16);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.12, t + 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
      o.connect(g); o.start(t); o.stop(t + 0.2);
    } else {
      const o = actx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(48, t + 0.22);
      g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      o.connect(g); o.start(t); o.stop(t + 0.32);
      const n = actx.createBufferSource(), buf = actx.createBuffer(1, 4410, 44100), d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length);
      n.buffer = buf; const f = actx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900; const ng = actx.createGain(); ng.gain.value = 0.35;
      n.connect(f); f.connect(ng); ng.connect(actx.destination); n.start(t);
    }
  } catch { /* audio unavailable */ }
}

export class HealthFx {
  private vig: HTMLElement;
  private arcs: { el: HTMLElement; t: number; ang: number }[] = [];
  private pulse = 0;
  private last = 100;
  private lowSent = false;
  private cueCd = 0;
  private root: HTMLElement;

  constructor(private game: Game) {
    this.vig = document.createElement('div');
    this.vig.style.cssText = 'position:absolute;inset:0;pointer-events:none;opacity:0;background:radial-gradient(ellipse at center,rgba(120,0,0,0) 42%,rgba(190,10,10,.55) 80%,rgba(120,0,0,.9) 100%);';
    this.root = document.createElement('div');
    this.root.style.cssText = 'position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none;';
    for (let i = 0; i < 5; i++) {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:-80px;top:-190px;width:160px;height:190px;opacity:0;transform-origin:80px 190px;' +
        'background:radial-gradient(ellipse 80px 26px at 50% 6%,rgba(255,40,40,.95),rgba(255,40,40,0) 72%);';
      this.root.appendChild(el);
      this.arcs.push({ el, t: 0, ang: 0 });
    }
    const ui = document.getElementById('ui')!;
    ui.append(this.vig, this.root);
    game.bus.on('shot', (e) => {
      if (e.byPlayer) return;
      if (!e.hit && !game.dead) {
        // near miss: closest approach of the bullet segment to the player's head within 1 m -> whiz + flinch
        const pp = game.player.position, hy = pp.y + (game.player.vehicle ? 1.0 : game.player.targetY + 0.3);
        const ax = e.from.x, ay = e.from.y, az = e.from.z, dx = e.to.x - ax, dy = e.to.y - ay, dz = e.to.z - az;
        const L2 = dx * dx + dy * dy + dz * dz || 1;
        const t = Math.max(0, Math.min(1, ((pp.x - ax) * dx + (hy - ay) * dy + (pp.z - az) * dz) / L2));
        const ex = ax + dx * t - pp.x, ey = ay + dy * t - hy, ez = az + dz * t - pp.z;
        if (ex * ex + ey * ey + ez * ez < 1 && t > 0.05) { cue('whiz'); game.shake += 0.006; }
        return;
      }
      if (!e.hit) return;
      const p = game.player;
      if (p.vehicle ? e.to.distanceToSquared(p.vehicle.position) > 16 : e.to.distanceToSquared(p.position) > 6) return;
      this.indicate(e.from);
    });
    game.bus.on('explosion', (e) => {
      const d = e.position.distanceTo(game.player.position);
      if (d < e.radius * 1.3) this.indicate(e.position);
    });
  }

  private indicate(from: THREE.Vector3) {
    const g = this.game, pp = g.player.position;
    const dx = from.x - pp.x, dz = from.z - pp.z;
    const f = { x: -Math.sin(g.camYaw), z: -Math.cos(g.camYaw) }; // camera forward on the ground
    const up = dx * f.x + dz * f.z, right = dx * -f.z + dz * f.x;
    const ang = Math.atan2(right, up);
    const a = this.arcs.reduce((m, x) => (x.t < m.t ? x : m));
    a.t = 1.6; a.ang = ang;
  }

  update(dt: number) {
    const g = this.game, p = g.player;
    if (g.dead) { this.vig.style.opacity = '0'; for (const a of this.arcs) a.el.style.opacity = '0'; return; }
    const lost = this.last - p.health;
    if (lost > 0.4) this.pulse = Math.min(1, this.pulse + lost / 35);
    if (lost > 2.5 && this.cueCd <= 0) { cue('hurt'); this.cueCd = 0.35; }
    this.cueCd -= dt;
    if (p.health > this.last + 20) this.pulse = 0;
    this.last = p.health;
    this.pulse = Math.max(0, this.pulse - dt * 1.4);
    // low health: slow heartbeat (two beats per second-ish)
    let base = 0;
    if (p.health < 30) {
      const ph = (g.time * 1.25) % 1;
      base = (1 - p.health / 30) * (0.35 + 0.45 * Math.max(Math.exp(-ph * 9), 0.6 * Math.exp(-Math.pow((ph - 0.28) * 9, 2))));
    }
    this.vig.style.opacity = String(Math.min(1, this.pulse * 0.9 + base));
    if (p.health < 25 && !this.lowSent) { this.lowSent = true; g.bus.emit('lowHealth', { health: p.health }); }
    else if (p.health > 45) this.lowSent = false;
    for (const a of this.arcs) {
      if (a.t <= 0) continue;
      a.t -= dt;
      a.el.style.opacity = a.t > 0 ? String(Math.min(1, a.t)) : '0';
      // keep pointing at the shooter as the camera turns is overkill; fixed at the angle when hit
      a.el.style.transform = `rotate(${a.ang}rad)`;
    }
  }
}
