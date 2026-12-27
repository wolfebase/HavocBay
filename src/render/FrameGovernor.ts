import { SceneSlice, SLICE } from './SceneSlice';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S497 - Frame Governor ([P5]).
 *
 * The stream runs at ~19 fps on a GPU shared with the local model. Gfx already
 * adapts resolution (ResGovernor / DynRes), so this governor owns the levers
 * that one does not: shadow-caster diet, a hard pixel-ratio floor, and
 * snoozing far showcase systems. It measures the real frame delta over a
 * rolling 120-frame window and steps down one level (max 3) after the average
 * exceeds 20 ms for 2 s; it steps back up after 10 s above 45 fps.
 *
 *   level 1 - shadow diet: every second, meshes more than 30 m from the camera
 *             lose castShadow (hero / skyline / player / vehicle meshes never
 *             do); restored when they come back into range.
 *   level 2 - pixel ratio: takes over from Gfx.govern, drops the renderer to
 *             75% of its current ratio (floor 0.75) and disables dynamicRes;
 *             stepping below 2 hands dynamicRes back to Gfx.
 *   level 3 - far snooze: showcase systems already wrapped by another
 *             director are never touched; the rest are wrapped once and their
 *             update/fixedUpdate skip while the player is > 150 m from their
 *             anchor (and their group is hidden). Player, traffic, weather
 *             and physics are never wrapped.
 *
 * The last level is persisted (game.profile ns 'framegovernor', localStorage
 * fallback) so a bad start does not re-probe. Zero new draw calls; the only
 * scene walk is the 1 Hz shadow scan, and only while level >= 1.
 */

const WINDOW = 120;
const DOWN_MS = 20;      // step down when the rolling average exceeds this
const UP_MS = 22;        // step back up once the average is under this (45 fps)
const DOWN_HOLD = 2;     // seconds sustained before stepping down
const UP_HOLD = 10;      // seconds sustained above 45 fps before stepping up
const SHADOW_DIST = 30;  // metres: casters beyond this lose their shadow
const SNOOZE_DIST = 150; // metres: far showcase systems sleep beyond this

interface TargetCfg { key: string; x: number; z: number; hide: string[] }

const TARGETS: TargetCfg[] = [
  { key: 'carnival', x: 270, z: 650, hide: ['group'] },
  { key: 'concert', x: 451, z: 205, hide: ['group'] },
  { key: 'wildlife', x: 1100, z: -650, hide: ['deer', 'foxes', 'herons'] },
  { key: 'parade', x: 0, z: 0, hide: ['group'] },
  { key: 'marathon', x: 100, z: 369, hide: ['group'] },
  { key: 'orchestra', x: 91, z: -73, hide: ['group'] },
];

interface Wrapped {
  cfg: TargetCfg;
  target: Record<string, any>;
  origUpdate: ((dt: number) => void) | undefined;
  origFixed: ((dt: number) => void) | undefined;
  asleep: boolean;
}

export class FrameGovernor implements System {
  private game: Game;
  private samples = new Float64Array(WINDOW);
  private head = 0;
  private count = 0;
  private sum = 0;
  /** Sole quality decision: the only place that compares frame times with
   *  a limit. FrameBudgetGovernor mirrors this instead of measuring fps. */
  level = 0;
  private downHold = 0;
  private upHold = 0;
  private scanTimer = 0;
  private shadowOff = new Map<THREE.Mesh, boolean>();
  private dynResOrig: boolean | null = null;
  private pending: TargetCfg[] = [...TARGETS];
  private wrapped: Wrapped[] = [];
  private _v = new THREE.Vector3();
  private px = 0;
  private pz = 0;

  constructor(game: Game) {
    this.game = game;
    (game as any).frameGovernor = this;
    const saved = this.readPersisted();
    if (saved > 0) {
      this.level = Math.min(3, saved);
      this.applyLevel(true);
    }
  }

  private readPersisted(): number {
    try {
      const p = (this.game as any).profile as
        | { get?: <T>(ns: string, key: string, def: T) => T }
        | undefined;
      if (p?.get) {
        const v = p.get('framegovernor', 'level', 0);
        if (typeof v === 'number' && v > 0) return Math.min(3, v);
      }
    } catch { /* profile absent: localStorage fallback below */ }
    try {
      const v = Number(localStorage.getItem('havocbay-framegovernor'));
      if (Number.isFinite(v) && v > 0) return Math.min(3, v);
    } catch { /* storage unavailable */ }
    return 0;
  }

  private persist(): void {
    try {
      const p = (this.game as any).profile as
        | { set?: (ns: string, key: string, value: unknown) => boolean }
        | undefined;
      if (p?.set) p.set('framegovernor', 'level', this.level);
    } catch { /* profile absent */ }
    try { localStorage.setItem('havocbay-framegovernor', String(this.level)); } catch { /* storage unavailable */ }
  }

  private avgMs(): number {
    return this.count > 0 ? (this.sum / this.count) * 1000 : 16.7;
  }

  private setLevel(next: number, initial = false): void {
    next = Math.max(0, Math.min(3, next));
    if (next === this.level && !initial) return;
    this.level = next;
    this.downHold = 0;
    this.upHold = 0;
    this.applyLevel(initial);
    this.persist();
  }

  private applyLevel(initial: boolean): void {
    if (this.level >= 2 && this.dynResOrig === null) {
      try { this.dynResOrig = this.game.gfx.dynamicRes; } catch { this.dynResOrig = true; }
    }
    if (this.level >= 2) {
      try {
        this.game.gfx.dynamicRes = false;
        const cur = this.game.gfx.renderer.getPixelRatio();
        this.game.gfx.renderer.setPixelRatio(Math.max(0.75, cur * 0.75));
      } catch { /* renderer not ready yet */ }
    } else if (this.dynResOrig !== null) {
      try { this.game.gfx.dynamicRes = this.dynResOrig; } catch { /* ignore */ }
      this.dynResOrig = null;
    }
    if (this.level === 0) this.restoreShadows();
    if (this.level >= 3 && !initial) this.tryWrapAll();
  }

  /** Hero / skyline / player / vehicle meshes keep their shadows at any level. */
  // perf: cached per mesh (the walk + toLowerCase per ancestor ran for all ~14k meshes every second)
  private heroCache = new WeakMap<THREE.Object3D, boolean>();
  private scanStamp = 0;
  private isHero(o: THREE.Object3D): boolean {
    const c = this.heroCache.get(o);
    if (c !== undefined) return c;
    const r = this.isHeroWalk(o);
    this.heroCache.set(o, r);
    return r;
  }
  private isHeroWalk(o: THREE.Object3D): boolean {
    let n: THREE.Object3D | null = o;
    while (n) {
      const name = n.name.toLowerCase();
      if (name.includes('hero') || name.includes('skyline') || name.includes('player') || name.includes('vehicle')) return true;
      n = n.parent;
    }
    return false;
  }

  /** 1 Hz scan (only while level >= 1): diet casters beyond 30 m, restore near ones. */
  private walk = new SceneSlice();
  private shadowScan(): void { if (this.walk.begin(this.game.gfx.scene)) this.scanStamp++; }
  /** one slice of the running scan (every frame; nothing to do between scans) */
  private shadowSlice(): void {
    if (!this.walk.running) return;
    const cam = this.game.gfx.camera;
    const stamp = this.scanStamp;
    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z, D2 = SHADOW_DIST * SHADOW_DIST;
    const ended = this.walk.step(SLICE, (o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const mesh = o as THREE.Mesh;
      (mesh as any).__fgSeen = stamp;
      if (this.isHero(mesh)) {
        if (this.shadowOff.has(mesh)) { mesh.castShadow = this.shadowOff.get(mesh)!; this.shadowOff.delete(mesh); }
        return;
      }
      // perf: last rendered frame's world matrix (getWorldPosition re-composed every ancestor of every mesh)
      const e = mesh.matrixWorld.elements;
      const dx = e[12] - cx, dy = e[13] - cy, dz = e[14] - cz;
      const far = dx * dx + dy * dy + dz * dz > D2;
      if (far && mesh.castShadow && !this.shadowOff.has(mesh)) {
        this.shadowOff.set(mesh, true);
        mesh.castShadow = false;
      } else if (!far && this.shadowOff.has(mesh)) {
        mesh.castShadow = this.shadowOff.get(mesh)!;
        this.shadowOff.delete(mesh);
      }
    });
    if (!ended) return;
    for (const mesh of [...this.shadowOff.keys()]) {
      if ((mesh as any).__fgSeen !== stamp && !mesh.parent) this.shadowOff.delete(mesh);
    }
  }

  private restoreShadows(): void {
    this.walk?.stop(); // (the constructor may get here before the field exists)
    for (const [mesh, was] of this.shadowOff) if (mesh.parent) mesh.castShadow = was;
    this.shadowOff.clear();
  }

  private tryWrapAll(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const cfg = this.pending[i];
      const target = (this.game as any)[cfg.key] as Record<string, any> | undefined;
      if (!target) continue;
      if (target.__snoozeWrapped || target.__snoozed || target.__fgWrapped) {
        this.pending.splice(i, 1);
        continue;
      }
      const w: Wrapped = {
        cfg, target, asleep: false,
        origUpdate: typeof target.update === 'function' ? target.update.bind(target) : undefined,
        origFixed: typeof target.fixedUpdate === 'function' ? target.fixedUpdate.bind(target) : undefined,
      };
      if (!w.origUpdate && !w.origFixed) { this.pending.splice(i, 1); continue; }
      target.__fgWrapped = true;
      if (w.origUpdate) target.update = (dt: number) => { if (!this.shouldRun(w)) return; w.origUpdate!(dt); };
      if (w.origFixed) target.fixedUpdate = (dt: number) => { if (!this.shouldRun(w)) return; w.origFixed!(dt); };
      this.wrapped.push(w);
      this.pending.splice(i, 1);
    }
  }

  private shouldRun(w: Wrapped): boolean {
    if (this.level < 3) {
      if (w.asleep) { w.asleep = false; this.showMeshes(w); }
      return true;
    }
    const dx = this.px - w.cfg.x, dz = this.pz - w.cfg.z;
    if (dx * dx + dz * dz <= SNOOZE_DIST * SNOOZE_DIST) {
      if (w.asleep) { w.asleep = false; this.showMeshes(w); }
      return true;
    }
    if (!w.asleep) { w.asleep = true; this.hideMeshes(w); }
    return false;
  }

  private hideMeshes(w: Wrapped): void {
    for (const name of w.cfg.hide) {
      const m = w.target[name];
      if (m && typeof m === 'object' && 'visible' in m) m.visible = false;
    }
  }

  private showMeshes(w: Wrapped): void {
    for (const name of w.cfg.hide) {
      const m = w.target[name];
      if (m && typeof m === 'object' && 'visible' in m) m.visible = true;
    }
  }

  update(dt: number): void {
    if (dt > 0 && dt < 0.25) {
      this.sum -= this.samples[this.head];
      this.samples[this.head] = dt;
      this.sum += dt;
      this.head = (this.head + 1) % WINDOW;
      if (this.count < WINDOW) this.count++;
    }
    const p = this.game.player?.position;
    if (p) { this.px = p.x; this.pz = p.z; }
    const avg = this.avgMs();
    if (avg > DOWN_MS) {
      this.upHold = 0;
      this.downHold += dt;
      if (this.downHold >= DOWN_HOLD && this.level < 3) this.setLevel(this.level + 1);
    } else {
      this.downHold = 0;
      if (avg < UP_MS) {
        this.upHold += dt;
        if (this.upHold >= UP_HOLD && this.level > 0) this.setLevel(this.level - 1);
      } else this.upHold = 0;
    }
    if (this.level >= 1) {
      this.scanTimer += dt;
      if (this.scanTimer >= 1) { this.scanTimer = 0; this.shadowScan(); }
      this.shadowSlice();
    }
    if (this.level >= 3 && this.pending.length) this.tryWrapAll();
  }

  dispose(): void {
    for (const w of this.wrapped) {
      if (w.origUpdate) w.target.update = w.origUpdate;
      if (w.origFixed) w.target.fixedUpdate = w.origFixed;
      delete w.target.__fgWrapped;
    }
    this.wrapped.length = 0;
    this.pending = [...TARGETS];
    this.restoreShadows();
    if (this.dynResOrig !== null) {
      try { this.game.gfx.dynamicRes = this.dynResOrig; } catch { /* ignore */ }
      this.dynResOrig = null;
    }
    this.level = 0;
  }

  debug() {
    let snoozed = 0;
    for (const w of this.wrapped) if (w.asleep) snoozed++;
    return {
      active: true,
      visible: true,
      fps: Math.round(1000 / Math.max(0.001, this.avgMs())),
      level: this.level,
      avgMs: +this.avgMs().toFixed(2),
      shadowDiet: this.level >= 1,
      shadowOff: this.shadowOff.size,
      snoozed,
      wrapped: this.wrapped.map((w) => w.cfg.key),
      pending: this.pending.map((c) => c.key),
    };
  }
}
