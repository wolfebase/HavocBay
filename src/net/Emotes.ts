/**
 * S427 [N9] — Emotes and Sit Anywhere.
 * Hold H on foot to open a radial wheel of the 8 EMOTES from protocol.ts;
 * the pointer direction picks one on release (keys 1-8 pick instantly).
 * `/e <name>` (ChatUI) calls play() directly. Playback drives the player's
 * CharacterModel; Net.ts replicates it through the STATE anim byte
 * (100 + index) via `game.emotes.current`, so remotes see it for free.
 * Works offline: no net state is required, `current` is simply unused.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { EMOTES, type Emote } from './protocol';
import type { CharacterModel } from '../entities/CharacterModel';
import { interiorSpots } from '../world/Interiors';

const DURATIONS = [2.5, 8, 20, 2.2, 2.5, 2.2, 3, 3.5]; // wave, dance, sit, point, cheer, shrug, facepalm, clap
const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'] as const;
const WHEEL_R = 92; // px from centre to a wedge
const PICK_R = 34; // px: releasing inside this radius cancels

/** Find a bone by name under the model root (null when the GLB has not loaded yet). */
function bone(model: CharacterModel, name: string): THREE.Object3D | null {
  try { return model.object.getObjectByName(name) ?? null; } catch { return null; }
}

/**
 * Drive one emote on any CharacterModel (local player or a remote avatar).
 * Called every frame while the emote is active: clips that Player.update()
 * would otherwise overwrite are re-asserted here, and arm tilts are applied
 * after the mixer step so they survive exactly one render.
 */
export function playEmoteOn(model: CharacterModel, index: number, t: number): void {
  if (!model || index < 0 || index >= EMOTES.length) return;
  switch (EMOTES[index] as Emote) {
    case 'wave':
      if (model.current !== 'punch') model.play('punch', 0.05);
      model.setTimeScale(0.5); // slow punch = a wave
      break;
    case 'dance':
      model.dance(1, 118);
      break;
    case 'sit':
      if (model.current !== 'sit') model.play('sit', 0.1);
      break;
    case 'point':
      if (model.current !== 'aim') model.play('aim', 0.1);
      break;
    case 'cheer':
      if (model.current !== 'jump') model.play('jump', 0.1);
      break;
    case 'shrug': {
      if (model.current !== 'idle') model.play('idle', 0.1);
      const l = bone(model, 'upperarm_l'); if (l) l.rotation.z = 0.55;
      const r = bone(model, 'upperarm_r'); if (r) r.rotation.z = -0.55;
      break;
    }
    case 'facepalm': {
      if (model.current !== 'idle') model.play('idle', 0.1);
      const r = bone(model, 'upperarm_r'); if (r) r.rotation.x = -2.3;
      const rl = bone(model, 'lowerarm_r'); if (rl) rl.rotation.x = -0.5;
      break;
    }
    case 'clap': {
      if (model.current !== 'idle') model.play('idle', 0.1);
      const sway = Math.sin(t * 9) * 0.18;
      const l = bone(model, 'upperarm_l'); if (l) l.rotation.x = -1.05 + sway;
      const r = bone(model, 'upperarm_r'); if (r) r.rotation.x = -1.05 - sway;
      const ll = bone(model, 'lowerarm_l'); if (ll) ll.rotation.x = -0.9;
      const rl = bone(model, 'lowerarm_r'); if (rl) rl.rotation.x = -0.9;
      break;
    }
  }
}

export class Emotes implements System {
  /** Emote index while playing, else null — Net.ts reads this for the STATE anim byte. */
  current: number | null = null;
  private readonly game: Game;
  private wheelOpen = false;
  private hDown = false;
  private left = -1;
  private top = -1;
  private sel = -1;
  private remain = 0;
  private root: HTMLDivElement | null = null;
  private wedges: HTMLButtonElement[] = [];
  private readonly onPointer = (e: PointerEvent) => { this.left = e.clientX; this.top = e.clientY; };

  constructor(game: Game) {
    (game as any).emotes = this;
    this.game = game;
    this.buildWheel();
    window.addEventListener('pointermove', this.onPointer, { passive: true });
  }

  private buildWheel(): void {
    const style = document.createElement('style');
    style.textContent = [
      '#hb-emotes{position:fixed;inset:0;pointer-events:none;z-index:40;display:none}',
      '#hb-emotes .hb-ring{position:absolute;left:50%;top:50%;width:0;height:0}',
      '#hb-emotes .hb-wedge{position:absolute;left:0;top:0;width:64px;height:64px;margin:-32px 0 0 -32px;',
      'border:2px solid rgba(255,255,255,.55);border-radius:50%;background:rgba(16,20,30,.72);color:#fff;',
      'font:700 12px/1 Rajdhani,system-ui,sans-serif;text-transform:uppercase;letter-spacing:.05em;cursor:pointer}',
      '#hb-emotes .hb-wedge.sel{background:rgba(255,200,60,.92);color:#231a00;border-color:#ffe9a8;transform-origin:center}',
      '#hb-emotes .hb-core{position:absolute;left:0;top:0;width:56px;height:56px;margin:-28px 0 0 -28px;border-radius:50%;',
      'background:rgba(16,20,30,.85);border:2px solid rgba(255,255,255,.4);color:#ffd95e;display:flex;align-items:center;justify-content:center;',
      'font:700 11px/1 Rajdhani,system-ui,sans-serif}',
    ].join('');
    document.head.appendChild(style);
    const root = document.createElement('div');
    root.id = 'hb-emotes';
    const ring = document.createElement('div');
    ring.className = 'hb-ring';
    const core = document.createElement('div');
    core.className = 'hb-core';
    core.textContent = 'EMOTES';
    ring.appendChild(core);
    EMOTES.forEach((name, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hb-wedge';
      b.textContent = name;
      // First wedge straight up, then clockwise; the pointer angle picks the wedge.
      const deg = -90 + i * 45;
      b.style.transform = `rotate(${deg}deg) translateY(-${WHEEL_R}px) rotate(${-deg}deg)`;
      ring.appendChild(b);
      this.wedges.push(b);
    });
    root.appendChild(ring);
    document.body.appendChild(root);
    this.root = root;
  }

  private hudPlay(): boolean {
    try { const ui = document.getElementById('ui'); return !ui || ui.dataset.mode === 'play'; } catch { return true; }
  }

  private canWheel(): boolean {
    const g = this.game as any;
    const p = this.game.player;
    return !!this.game.started && !this.game.dead && this.hudPlay() && !p?.vehicle && !p?.frozen
      && !(g.photoMode?.active) && !(g.pauseMenu?.isOpen) && !(g.chat?.isOpen);
  }

  private model(): CharacterModel | null {
    try { return this.game.player.character ?? null; } catch { return null; }
  }

  /** Nearest seat (interiorSpots seats: x, y, z, yaw) within 2 m, or null. */
  private nearestSeat(): { x: number; y: number; z: number; yaw: number } | null {
    const p = this.game.player.position;
    let best: { x: number; y: number; z: number; yaw: number } | null = null;
    let bestD = 4; // 2 m squared
    try {
      for (const spot of interiorSpots()) {
        const s = spot.seats;
        for (let i = 0; i + 3 < s.length; i += 4) {
          const dx = s[i] - p.x, dz = s[i + 2] - p.z;
          const d = dx * dx + dz * dz;
          if (d < bestD && Math.abs(s[i + 1] - p.y) < 1.5) { bestD = d; best = { x: s[i], y: s[i + 1], z: s[i + 2], yaw: s[i + 3] }; }
        }
      }
    } catch { /* spots not built yet: sit in place */ }
    return best;
  }

  /** Start an emote by name or index. Returns false when the name is unknown. */
  play(name: string | number): boolean {
    const idx = typeof name === 'number' ? name : EMOTES.indexOf(name as Emote);
    if (idx < 0 || idx >= EMOTES.length) return false;
    const p = this.game.player;
    if (p?.vehicle || this.game.dead) return false;
    if (idx === 2) { // sit: snap to a nearby seat first, then play the clip in place
      const seat = this.nearestSeat();
      if (seat) {
        try { p.teleport(new THREE.Vector3(seat.x, seat.y, seat.z)); p.facing = seat.yaw; } catch { /* keep standing spot */ }
      }
    }
    this.current = idx;
    this.remain = DURATIONS[idx];
    return true;
  }

  private end(): void {
    if (this.current === null) return;
    this.current = null;
    this.remain = 0;
    try {
      const m = this.model();
      if (m) { if (m.dancing) m.dance(0); m.play('idle', 0.15); }
      const p = this.game.player as any;
      if (p) p.punchT = 0; // let Player.update resume locomotion immediately
    } catch { /* model not ready */ }
  }

  private openWheel(): void {
    this.wheelOpen = true;
    this.sel = -1;
    if (this.root) this.root.style.display = 'block';
  }

  private closeWheel(pick: boolean): void {
    this.wheelOpen = false;
    if (this.root) this.root.style.display = 'none';
    for (const w of this.wedges) w.classList.remove('sel');
    if (pick && this.sel >= 0) {
      if (this.play(this.sel)) {
        const net = (this.game as any).net;
        if (net && net.mode !== 'off' && typeof net.sendJson === 'function') {
          try { net.sendJson({ t: 'emote', id: this.sel }); } catch { /* offline / transport down */ }
        }
      }
    }
    this.sel = -1;
  }

  private refreshSel(): void {
    if (!this.wheelOpen || this.left < 0) return;
    const dx = this.left - window.innerWidth / 2;
    const dy = this.top - window.innerHeight / 2;
    if (Math.hypot(dx, dy) < PICK_R) { if (this.sel !== -1) { this.sel = -1; for (const w of this.wedges) w.classList.remove('sel'); } return; }
    // Angle measured from straight up, clockwise (matching the wedge layout).
    const deg = ((Math.atan2(dx, -dy) * 180 / Math.PI) % 360 + 360) % 360;
    const idx = Math.floor(((deg + 22.5) % 360) / 45);
    if (idx !== this.sel) {
      this.sel = idx;
      this.wedges.forEach((w, i) => w.classList.toggle('sel', i === idx));
    }
  }

  update(dt: number): void {
    const input = this.game.input;
    const down = input.down('KeyH');
    if (down && !this.hDown) {
      if (this.canWheel()) { this.end(); this.openWheel(); }
      else if (this.wheelOpen) this.closeWheel(false);
    } else if (!down && this.hDown && this.wheelOpen) {
      this.closeWheel(true);
    }
    this.hDown = down;
    if (this.wheelOpen) {
      this.refreshSel();
      for (let i = 0; i < 8; i++) if (input.pressed(`Digit${i + 1}`)) { this.closeWheel(false); this.play(i); break; }
      return; // wheel owns input while held
    }
    if (this.current === null) return;
    // Movement (or driving / death) cancels the emote.
    if (this.game.dead || this.game.player.vehicle || MOVE_KEYS.some((k) => input.down(k))) { this.end(); return; }
    this.remain -= dt;
    if (this.remain <= 0) { this.end(); return; }
    const m = this.model();
    if (!m) return;
    // Player.update() runs before systems and would locomote() over the clip;
    // pinning its one-shot overlay timer keeps the emote clip on the mixer.
    try { (this.game.player as any).punchT = 0.25; } catch { /* player replaced */ }
    playEmoteOn(m, this.current, this.game.time);
  }

  debug(): { active: boolean; visible: boolean; current: number | null; wheelOpen: boolean } {
    return { active: true, visible: this.wheelOpen || this.current !== null, current: this.current, wheelOpen: this.wheelOpen };
  }
}
