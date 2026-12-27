/**
 * S454 [N16] — Net Combat FX: every shot in town is heard.
 *
 * Zero cost in `off` mode (the stream page): no meshes, no DOM, no bus
 * subscriptions until `game.net.mode` is `loop` or `ws`.
 *
 * Outgoing (local -> town): player shots (rate-limited to 15/s, SMG bursts
 * coalesce to the latest shot), deaths, and player explosions (<= 6/s) are
 * forwarded as `{ t: 'ev', kind: ... }`. Never forwards `crime`, `cash`
 * or `pedHit`.
 *
 * Incoming (town -> local): remote shots draw a pooled tracer + muzzle
 * flash and re-emit `shot` with `byPlayer: false` so peds, traffic and
 * the audio lane react. Remote explosions are VISUAL ONLY via
 * `(game as any).fx.emit('explosion', ...)` — Damage.ts re-runs full
 * damage for any `explosion` bus event whose source is not itself, so a
 * bus event here would hurt the local player and every local vehicle.
 * Remote deaths get a red skull floater + a top-right kill-feed line.
 *
 * Perf: 1 LineSegments draw (24 tracers) + 8 pooled flash sprites + 4
 * pooled skull sprites. No per-frame allocations.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const TRACER_MAX = 24;
const FLASH_MAX = 8;
const SKULL_MAX = 4;
const SHOT_MIN_INTERVAL = 1 / 8; // keeps a phone well under the server's JSON rate limit
const EXPLOSION_PER_SEC = 6;
const SHOT_PANIC_RANGE = 150;
const TRACER_RANGE = 300;
const KILLFEED_MAX = 5;

interface NetLike {
  mode?: string;
  online?: boolean;
  localId?: number;
  on?: (type: string, fn: (msg: any) => void) => void;
  sendJson?: (o: Record<string, unknown>) => void;
  serverNow?: () => number;
  sample?: (id: number, tMs: number, out: Record<string, unknown>) => boolean;
}

interface PendingShot { from: [number, number, number]; to: [number, number, number]; weapon: string }
interface FeedEntry { el: HTMLDivElement; until: number }

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseVec(v: unknown): [number, number, number] | null {
  if (Array.isArray(v) && v.length >= 3) {
    const x = num(v[0], NaN); const y = num(v[1], NaN); const z = num(v[2], NaN);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    const x = num(o.x, NaN); const y = num(o.y, NaN); const z = num(o.z, NaN);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) return [x, y, z];
  }
  return null;
}

function radialTexture(inner: string, outer: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, inner);
  g.addColorStop(0.35, inner);
  g.addColorStop(1, outer);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

function skullTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64; c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ff3b30';
  ctx.beginPath(); ctx.arc(32, 28, 20, 0, Math.PI * 2); ctx.fill();
  ctx.fillRect(22, 38, 20, 12);
  ctx.fillStyle = '#12060a';
  ctx.beginPath(); ctx.arc(24, 28, 5, 0, Math.PI * 2); ctx.arc(40, 28, 5, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.moveTo(32, 33); ctx.lineTo(28, 40); ctx.lineTo(36, 40); ctx.fill();
  ctx.fillRect(27, 44, 3, 6); ctx.fillRect(34, 44, 3, 6);
  return new THREE.CanvasTexture(c);
}

export class NetCombat implements System {
  private readonly game: Game;
  private active = false;
  private shotsOut = 0;
  private shotsIn = 0;
  private lastShotSentAt = -10;
  private pendingShot: PendingShot | null = null;
  private expWindowStart = 0;
  private expInWindow = 0;
  private lastDiedSentAt = -10;
  private tracerNext = 0;
  private readonly tracerLife = new Float32Array(TRACER_MAX);
  private readonly tracerHidden = new Uint8Array(TRACER_MAX);
  private tracerGeo: THREE.BufferGeometry | null = null;
  private tracerPos: Float32Array | null = null;
  private readonly flashLife = new Float32Array(FLASH_MAX);
  private readonly flashMaxLife = new Float32Array(FLASH_MAX);
  private readonly flashScale = new Float32Array(FLASH_MAX);
  private readonly flashes: THREE.Sprite[] = [];
  private readonly skullLife = new Float32Array(SKULL_MAX);
  private readonly skullPos: THREE.Vector3[] = [];
  private readonly skulls: THREE.Sprite[] = [];
  private feedRoot: HTMLDivElement | null = null;
  private readonly feed: FeedEntry[] = [];
  private readonly sampleOut: Record<string, unknown> = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };

  constructor(game: Game) {
    (game as any).netCombat = this;
    this.game = game;
    const net = this.net();
    if (!net || net.mode === 'off' || typeof net.on !== 'function' || typeof net.sendJson !== 'function') return;
    this.active = true;
    this.buildVisuals();
    net.on('ev', (m: any) => this.onRemoteEv(m));
    this.game.bus.on('shot', (e) => this.forwardShot(e));
    this.game.bus.on('playerDied', () => this.forwardDied());
    this.game.bus.on('explosion', (e) => this.forwardExplosion(e));
  }

  private net(): NetLike | undefined {
    return (this.game as any).net as NetLike | undefined;
  }

  private buildVisuals(): void {
    const scene = this.game.gfx.scene;
    this.tracerGeo = new THREE.BufferGeometry();
    this.tracerPos = new Float32Array(TRACER_MAX * 6);
    this.tracerPos.fill(9999);
    const attr = new THREE.BufferAttribute(this.tracerPos, 3);
    attr.setUsage(THREE.DynamicDrawUsage);
    this.tracerGeo.setAttribute('position', attr);
    const lines = new THREE.LineSegments(this.tracerGeo, new THREE.LineBasicMaterial({
      color: 0xffe27a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    lines.frustumCulled = false;
    lines.name = 'net-combat-tracers';
    scene.add(lines);

    const flashTex = radialTexture('rgba(255,240,190,1)', 'rgba(255,120,20,0)');
    for (let i = 0; i < FLASH_MAX; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: flashTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
      }));
      s.visible = false;
      s.scale.setScalar(1);
      scene.add(s);
      this.flashes.push(s);
      this.skullPos.push(new THREE.Vector3());
    }
    const skullTex = skullTexture();
    for (let i = 0; i < SKULL_MAX; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({
        map: skullTex, transparent: true, opacity: 0, depthWrite: false, fog: false,
      }));
      s.visible = false;
      s.scale.setScalar(1.1);
      scene.add(s);
      this.skulls.push(s);
    }

    const root = document.createElement('div');
    root.id = 'hb-killfeed';
    root.style.cssText = 'position:fixed;top:64px;right:16px;z-index:34;pointer-events:none;text-align:right;font:600 13px/1.6 system-ui,sans-serif;text-shadow:0 1px 3px #000;';
    document.body.appendChild(root);
    this.feedRoot = root;
  }

  // ---- outgoing ----

  private forwardShot(e: { from: THREE.Vector3; to: THREE.Vector3; weapon: string; byPlayer: boolean }): void {
    if (!this.active || !e.byPlayer) return;
    const shot: PendingShot = {
      from: [Math.round(e.from.x * 10) / 10, Math.round(e.from.y * 10) / 10, Math.round(e.from.z * 10) / 10],
      to: [Math.round(e.to.x * 10) / 10, Math.round(e.to.y * 10) / 10, Math.round(e.to.z * 10) / 10],
      weapon: String(e.weapon || 'pistol').slice(0, 16),
    };
    const now = performance.now() / 1000;
    if (now - this.lastShotSentAt >= SHOT_MIN_INTERVAL) this.sendShot(shot);
    else this.pendingShot = shot; // coalesce SMG bursts: keep only the latest
  }

  private sendShot(shot: PendingShot): void {
    const net = this.net();
    if (!net || typeof net.sendJson !== 'function') return;
    net.sendJson({ t: 'ev', kind: 'shot', id: net.localId, from: shot.from, to: shot.to, weapon: shot.weapon });
    this.lastShotSentAt = performance.now() / 1000;
    this.shotsOut++;
    this.pendingShot = null;
  }

  private forwardDied(): void {
    if (!this.active) return;
    const now = performance.now() / 1000;
    if (now - this.lastDiedSentAt < 2) return;
    this.lastDiedSentAt = now;
    const net = this.net();
    if (net && typeof net.sendJson === 'function') net.sendJson({ t: 'ev', kind: 'died', id: net.localId });
  }

  private forwardExplosion(e: { position: THREE.Vector3; radius: number; source?: unknown }): void {
    if (!this.active) return;
    if (e.source !== 'player') return; // only explosions the local player caused (sourceless ones are world/AI)
    const now = performance.now() / 1000;
    if (now - this.expWindowStart >= 1) { this.expWindowStart = now; this.expInWindow = 0; }
    if (this.expInWindow >= EXPLOSION_PER_SEC) return;
    this.expInWindow++;
    const net = this.net();
    if (net && typeof net.sendJson === 'function') {
      net.sendJson({
        t: 'ev', kind: 'explode', id: net.localId,
        pos: [Math.round(e.position.x * 10) / 10, Math.round(e.position.y * 10) / 10, Math.round(e.position.z * 10) / 10],
        radius: Math.max(0.5, Math.min(30, num(e.radius, 6))),
      });
    }
  }

  // ---- incoming ----

  private onRemoteEv(m: any): void {
    if (!this.active || !m || typeof m.kind !== 'string') return;
    const net = this.net();
    if (net && typeof net.localId === 'number' && m.id === net.localId) return; // loopback echoes our own ev
    if (m.kind === 'shot') this.onRemoteShot(m);
    else if (m.kind === 'explode') this.onRemoteExplode(m);
    else if (m.kind === 'died') this.onRemoteDied(m);
  }

  private onRemoteShot(m: any): void {
    const from = parseVec(m.from);
    const to = parseVec(m.to);
    if (!from || !to) return;
    this.shotsIn++;
    const weapon = String(m.weapon || 'pistol').slice(0, 16);
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(from[0] - cam.x, from[1] - cam.y, from[2] - cam.z) < TRACER_RANGE;
    if (near) {
      this.spawnTracer(from, to);
      this.spawnFlash(from);
    }
    // Re-emit so peds/traffic panic and the audio lane plays the shot.
    if (Math.hypot(from[0] - cam.x, from[2] - cam.z) < SHOT_PANIC_RANGE) {
      this.game.bus.emit('shot', {
        from: new THREE.Vector3(from[0], from[1], from[2]),
        to: new THREE.Vector3(to[0], to[1], to[2]),
        weapon, byPlayer: false, hit: false,
      });
    }
  }

  private onRemoteExplode(m: any): void {
    const pos = parseVec(m.pos) ?? parseVec(m.position);
    if (!pos) return;
    const radius = Math.min(num(m.radius, 4), 6); // hard cap: visual only, never the Damage path
    const fx = (this.game as any).fx;
    if (fx && typeof fx.emit === 'function') {
      try { fx.emit('explosion', new THREE.Vector3(pos[0], pos[1], pos[2]), { radius, kind: 'bomb' }); } catch { /* fx not ready */ }
    }
    const cam = this.game.gfx.camera.position;
    const d = Math.hypot(pos[0] - cam.x, pos[1] - cam.y, pos[2] - cam.z);
    if (d < 45) this.game.shake += Math.min(0.2, 0.12 * (1 - d / 45));
  }

  private onRemoteDied(m: any): void {
    const id = Number(m.id);
    let name = typeof m.name === 'string' && m.name ? m.name : null;
    let pos: [number, number, number] | null = null;
    const net = this.net();
    if (net && Number.isFinite(id)) {
      const remote = (net as any).players?.get(id);
      if (!name && remote && typeof remote.name === 'string') name = remote.name;
      if (typeof net.sample === 'function' && typeof net.serverNow === 'function') {
        try {
          if (net.sample(id, net.serverNow() - 100, this.sampleOut)) {
            pos = [num(this.sampleOut.x), num(this.sampleOut.y), num(this.sampleOut.z)];
          }
        } catch { /* no sample: feed line only */ }
      }
    }
    if (!name) name = 'Someone';
    if (pos) this.spawnSkull(pos);
    this.pushFeed(name + ' ✖');
  }

  private spawnTracer(from: [number, number, number], to: [number, number, number]): void {
    if (!this.tracerPos) return;
    const i = this.tracerNext;
    this.tracerNext = (this.tracerNext + 1) % TRACER_MAX;
    const o = i * 6;
    this.tracerPos[o] = from[0]; this.tracerPos[o + 1] = from[1]; this.tracerPos[o + 2] = from[2];
    this.tracerPos[o + 3] = to[0]; this.tracerPos[o + 4] = to[1]; this.tracerPos[o + 5] = to[2];
    this.tracerLife[i] = 0.08;
    this.tracerHidden[i] = 0;
  }

  private spawnFlash(from: [number, number, number]): void {
    for (let i = 0; i < FLASH_MAX; i++) {
      if (this.flashLife[i] > 0) continue;
      const s = this.flashes[i];
      s.position.set(from[0], from[1], from[2]);
      this.flashScale[i] = 0.8 + Math.random() * 0.7;
      s.scale.setScalar(this.flashScale[i]);
      this.flashMaxLife[i] = 0.06;
      this.flashLife[i] = this.flashMaxLife[i];
      s.visible = true;
      return;
    }
  }

  private spawnSkull(pos: [number, number, number]): void {
    for (let i = 0; i < SKULL_MAX; i++) {
      if (this.skullLife[i] > 0) continue;
      this.skulls[i].position.set(pos[0], pos[1] + 2.2, pos[2]);
      this.skullPos[i].set(pos[0], pos[1] + 2.2, pos[2]);
      this.skullLife[i] = 2;
      this.skulls[i].visible = true;
      return;
    }
  }

  private pushFeed(text: string): void {
    if (!this.feedRoot) return;
    const el = document.createElement('div');
    el.style.cssText = 'color:#ff6b60;font-weight:700;';
    el.textContent = text;
    this.feedRoot.appendChild(el);
    this.feed.push({ el, until: performance.now() / 1000 + 4 });
    while (this.feed.length > KILLFEED_MAX) {
      const old = this.feed.shift();
      if (old) old.el.remove();
    }
  }

  update(dt: number): void {
    if (!this.active) return;
    if (this.pendingShot && performance.now() / 1000 - this.lastShotSentAt >= SHOT_MIN_INTERVAL) {
      const shot = this.pendingShot;
      this.pendingShot = null;
      this.sendShot(shot);
    }
    if (this.tracerPos && this.tracerGeo) {
      let dirty = false;
      for (let i = 0; i < TRACER_MAX; i++) {
        if (this.tracerLife[i] > 0) {
          this.tracerLife[i] -= dt;
          if (this.tracerLife[i] <= 0 && !this.tracerHidden[i]) {
            const o = i * 6;
            this.tracerPos[o + 3] = this.tracerPos[o]; this.tracerPos[o + 4] = this.tracerPos[o + 1]; this.tracerPos[o + 5] = this.tracerPos[o + 2];
            this.tracerHidden[i] = 1;
          }
          dirty = true;
        }
      }
      if (dirty) this.tracerGeo.getAttribute('position').needsUpdate = true;
    }
    for (let i = 0; i < FLASH_MAX; i++) {
      if (this.flashLife[i] <= 0) continue;
      this.flashLife[i] -= dt;
      const s = this.flashes[i];
      if (this.flashLife[i] <= 0) { s.visible = false; s.material.opacity = 0; continue; }
      s.material.opacity = Math.max(0, this.flashLife[i] / this.flashMaxLife[i]);
      s.scale.setScalar(this.flashScale[i] * (1 + 0.5 * (1 - this.flashLife[i] / this.flashMaxLife[i])));
    }
    for (let i = 0; i < SKULL_MAX; i++) {
      if (this.skullLife[i] <= 0) continue;
      this.skullLife[i] -= dt;
      const s = this.skulls[i];
      if (this.skullLife[i] <= 0) { s.visible = false; s.material.opacity = 0; continue; }
      s.position.y = this.skullPos[i].y + (2 - this.skullLife[i]) * 0.8;
      s.material.opacity = Math.min(1, this.skullLife[i]);
    }
    if (this.feed.length) {
      const now = performance.now() / 1000;
      for (let i = this.feed.length - 1; i >= 0; i--) {
        if (this.feed[i].until <= now) {
          this.feed[i].el.remove();
          this.feed.splice(i, 1);
        }
      }
    }
  }

  debug(): { active: boolean; visible: boolean; tracers: number; shotsIn: number; shotsOut: number } {
    let tracers = 0;
    for (let i = 0; i < TRACER_MAX; i++) if (this.tracerLife[i] > 0) tracers++;
    let flashes = 0;
    for (let i = 0; i < FLASH_MAX; i++) if (this.flashLife[i] > 0) flashes++;
    return {
      active: this.active,
      visible: this.active && (tracers > 0 || flashes > 0 || this.feed.length > 0),
      tracers,
      shotsIn: this.shotsIn,
      shotsOut: this.shotsOut,
    };
  }
}
