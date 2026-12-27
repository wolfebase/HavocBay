import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * [P22] Static Freeze Pass - the city stops recomputing itself.
 *
 * Builds on StaticFreeze (game.staticFreeze): that pass freezes leaf meshes in
 * suffix-named groups (-chunk, -dress, -kit, landmarks, street-detail) once,
 * when the scene shape changes. This pass covers what it misses: any top-level
 * group whose name contains 'static' or 'dress', frozen only after the mesh
 * has been *observed* still - its transform signature is unchanged across a
 * 30 s rescan and its userData.lastWrite timestamp is at least 30 s old.
 *
 * Newly placed props do not wait for the next 30 s tick: a cheap scene-shape
 * signature (top-level child counts) is checked every frame, and a change
 * starts a fresh collection immediately, seeding the new meshes at once so
 * they freeze on the next rescan - within 30 s of being placed.
 *
 * The scan is staggered: at most 200 groups per 0.5 s, no per-frame traverse.
 * Never touches hero / landmark groups, groups marked userData.noBatch or
 * userData.frozen, or anything under a dynamic / skinned / LOD node. Only
 * leaf meshes are frozen (a frozen parent would break its children's
 * matrices); meshes already frozen by another system are left alone and
 * never claimed, so restore() only ever undoes our own freezes.
 */

const RESCAN_INTERVAL = 30;
const STILL_SECONDS = 30;
const DRAIN_INTERVAL = 0.5;
const DRAIN_BATCH = 200;
const BAD_NAME = /moving|anim|dynamic|player|vehicle|ped/i;

function nameMatches(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes('static') || n.includes('dress');
}

function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  if (!u) return false;
  return u.noBatch === true || u.frozen === true || u.hero === true || u.landmark === true || u.dynamic === true;
}

/** Cheap transform fingerprint: position + quaternion + scale, rounded. */
function signatureOf(o: THREE.Object3D): number {
  const p = o.position, q = o.quaternion, s = o.scale;
  let h = 2166136261;
  h = Math.imul(h ^ Math.round(p.x * 1024), 16777619);
  h = Math.imul(h ^ Math.round(p.y * 1024), 16777619);
  h = Math.imul(h ^ Math.round(p.z * 1024), 16777619);
  h = Math.imul(h ^ Math.round(q.x * 8192), 16777619);
  h = Math.imul(h ^ Math.round(q.y * 8192), 16777619);
  h = Math.imul(h ^ Math.round(q.z * 8192), 16777619);
  h = Math.imul(h ^ Math.round(q.w * 8192), 16777619);
  h = Math.imul(h ^ Math.round(s.x * 1024), 16777619);
  h = Math.imul(h ^ Math.round(s.y * 1024), 16777619);
  h = Math.imul(h ^ Math.round(s.z * 1024), 16777619);
  return h >>> 0;
}

export class StaticFreezePass implements System {
  private game: Game;
  private started = false;
  private disposed = false;
  private queue: THREE.Object3D[] = [];
  private drainTimer = 0;
  private rescanTimer = RESCAN_INTERVAL;
  private signature = -1;
  private elapsed = 0;
  private frozen = new Set<THREE.Mesh>();
  private scannedGroups = 0;
  private skipped = 0;
  private passes = 0;
  private lastPassAt = -1;
  private stack: THREE.Object3D[] = [];

  constructor(game: Game) {
    this.game = game;
    (game as any).staticFreezePass = this;
  }

  private now(): number {
    const t = (this.game as any).time;
    return typeof t === 'number' && isFinite(t) ? t : this.elapsed;
  }

  /** Top-level child counts fingerprint; same idea as StaticFreeze. */
  private takeSignature(): number {
    let h = this.game.gfx.scene.children.length;
    for (const c of this.game.gfx.scene.children) h = h * 31 + c.children.length;
    return h;
  }

  private collect(): void {
    const scene = this.game.gfx.scene;
    this.queue.length = 0;
    for (const c of scene.children) {
      if (nameMatches(c.name) && !blocked(c)) this.queue.push(c);
      else for (const g of c.children) if (nameMatches(g.name) && !blocked(g)) this.queue.push(g);
    }
    this.drainTimer = 0;
  }

  private visitMesh(m: THREE.Mesh, now: number): void {
    const u = m.userData as Record<string, unknown>;
    if (u.dynamic === true || (m as any).isSkinnedMesh || (m as any).isLOD) { this.skipped++; return; }
    const sig = signatureOf(m);
    const prev = u.sffSig as number | undefined;
    const lastWrite = u.lastWrite as number | undefined;
    if (this.frozen.has(m)) {
      if (sig !== prev) {
        // Moved under us: hand the mesh back, re-seed its stillness clock.
        m.matrixAutoUpdate = true;
        m.updateMatrix();
        this.frozen.delete(m);
        u.sffFrozen = false;
        u.sffSig = sig;
        u.lastWrite = now;
        u.sffStillSince = now;
      }
      return;
    }
    if (!m.matrixAutoUpdate) return; // frozen by StaticFreeze / SceneDiet / author: never claim it
    if (prev === undefined) {
      // First sight: seed the stillness clock (and honour a pre-existing
      // lastWrite older than STILL_SECONDS, e.g. stamped at build time).
      u.sffSig = sig;
      const seeded = typeof lastWrite === 'number' && now - lastWrite >= STILL_SECONDS ? now - STILL_SECONDS : now;
      u.sffStillSince = seeded;
      u.lastWrite = now;
      return;
    }
    if (sig !== prev) {
      u.sffSig = sig;
      u.sffStillSince = now;
      u.lastWrite = now;
      return;
    }
    const stillSince = u.sffStillSince as number | undefined;
    if (stillSince !== undefined && now - stillSince >= STILL_SECONDS) {
      m.updateMatrix(); // bake the current transform before stopping updates
      m.matrixAutoUpdate = false;
      m.frustumCulled = true;
      u.sffFrozen = true;
      this.frozen.add(m);
    }
  }

  private processGroup(root: THREE.Object3D): void {
    const now = this.now();
    this.stack.length = 0;
    this.stack.push(root);
    while (this.stack.length) {
      const n = this.stack.pop()!;
      if (n !== root) {
        if (blocked(n)) continue;
        if (BAD_NAME.test(n.name)) { this.skipped++; continue; }
        const a = n as any;
        if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) continue;
        if (a.isMesh && n.children.length === 0) {
          this.visitMesh(n as THREE.Mesh, now);
          continue;
        }
        if (a.isMesh) { this.skipped++; continue; } // non-leaf mesh: freezing it would break children
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
  }

  private drain(): void {
    const end = Math.min(this.queue.length, DRAIN_BATCH);
    for (let i = 0; i < end; i++) this.processGroup(this.queue[i]);
    this.queue.splice(0, end);
    this.scannedGroups += end;
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene) return;
    this.elapsed += dt;
    if (!this.started) {
      this.started = true;
      this.collect();
      this.signature = this.takeSignature();
      this.passes++;
      this.lastPassAt = this.now();
      return;
    }
    // New groups / children appear between rescans: re-collect at once.
    if (this.takeSignature() !== this.signature) {
      this.signature = this.takeSignature();
      this.collect();
      this.passes++;
      this.lastPassAt = this.now();
      this.rescanTimer = RESCAN_INTERVAL;
      return;
    }
    this.rescanTimer -= dt;
    if (this.rescanTimer <= 0) {
      this.rescanTimer = RESCAN_INTERVAL;
      this.collect();
      this.passes++;
      this.lastPassAt = this.now();
      return;
    }
    if (this.queue.length) {
      this.drainTimer += dt;
      if (this.drainTimer >= DRAIN_INTERVAL) {
        this.drainTimer = 0;
        this.drain();
      }
    }
  }

  busy(): boolean {
    return this.queue.length > 0;
  }

  /** Re-enable every mesh this pass froze; safe to call repeatedly. */
  restore(): void {
    for (const m of this.frozen) {
      if (m.parent) m.matrixAutoUpdate = true;
      (m.userData as Record<string, unknown>).sffFrozen = false;
    }
    this.frozen.clear();
  }

  debug(): { active: boolean; visible: boolean; frozen: number; scanned: number; skipped: number; passes: number; queued: number; lastPass: number } {
    return {
      active: this.frozen.size > 0 || this.passes > 0,
      visible: true,
      frozen: this.frozen.size,
      scanned: this.scannedGroups,
      skipped: this.skipped,
      passes: this.passes,
      queued: this.queue.length,
      lastPass: this.lastPassAt,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.restore();
    this.queue.length = 0;
    delete (this.game as any).staticFreezePass;
  }
}
