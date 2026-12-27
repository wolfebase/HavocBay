import type { Game, System } from './Game';

const NUM = ['camYaw', 'camPitch', 'camDist', 'camLift', 'shake'] as const;

/**
 * Knows which system is running right now, for two jobs:
 *  - camera guard: a non-finite camera pose (NaN / Infinity) is put back to the last good one right after the system that
 *    wrote it, and logged once with that system's name. Without it one bad value made every later system that reads the
 *    camera throw until the engine switched it off (audio, air traffic, helicopters).
 *  - owners: which system created a collider or a vehicle ("what is standing in the road here?").
 * Cost per system and frame: one sum of ten numbers, no allocations.
 */
export class SysWatch {
  /** the running system, or its name while it is being constructed */
  now: System | string | null = null;
  private g: any;
  private good = new Float64Array(19);
  private logged = new Set<string>();
  private names = new WeakMap<object, string>();
  private colliders = new Map<number, string>();
  private cars = new WeakMap<object, string>();

  constructor(game: Game) {
    this.g = game;
    const w = this.g.world, make = w.createCollider;
    w.createCollider = (...a: unknown[]) => { const c = make.apply(w, a); if (c) { if (this.now) this.colliders.set(c.handle, this.who(this.now)); else this.colliders.delete(c.handle); } return c; };
    this.keep();
  }

  /** registered name (class names are minified in release builds) */
  who(s: System | string): string {
    if (typeof s === 'string') return s;
    let n = this.names.get(s);
    if (n) return n;
    n = s.constructor.name;
    let known = false;
    for (const [k, v] of this.g.named as Map<string, System>) if (v === s) { n = k; known = true; break; }
    if (known) this.names.set(s, n);
    return n;
  }

  ownCar(v: object) { if (this.now) this.cars.set(v, this.who(this.now)); }
  carOwner(v: object) { return this.cars.get(v) ?? 'game (parked cars)'; }
  colliderOwner(handle: number) { return this.colliders.get(handle) ?? 'world (city)'; }

  /** right after system `s` ran */
  check(s: System | string) {
    const g = this.g, c = g.gfx.camera, p = c.position, q = c.quaternion;
    const t = p.x + p.y + p.z + q.x + q.w + c.fov + g.camYaw + g.camPitch + g.camDist + g.shake;
    if (t - t !== 0) this.restore(this.who(s));
  }

  /** end of the camera step: the smoothed camera state too, then remember this pose as the last good one */
  frame() {
    const g = this.g, a = g.camPos, b = g.camTarget, c = g.gfx.camera, p = c.position, q = c.quaternion;
    const t = a.x + a.y + a.z + b.x + b.y + b.z + g.camLift + p.x + p.y + p.z + q.x + q.y + q.z + q.w + c.fov + g.camYaw + g.camPitch + g.camDist + g.shake;
    if (t - t !== 0) {
      const at = g.player.position, v = g.player.vehicle, n = at.x + at.y + at.z;
      this.restore(n - n !== 0 ? 'player position' + (v ? ' in ' + v.kind + ' of ' + this.carOwner(v) : '') : 'Game.updateCamera');
    } else this.keep();
  }

  private keep() {
    const g = this.g, k = this.good, c = g.gfx.camera, a = g.camPos, b = g.camTarget;
    k[0] = c.position.x; k[1] = c.position.y; k[2] = c.position.z;
    k[3] = c.quaternion.x; k[4] = c.quaternion.y; k[5] = c.quaternion.z; k[6] = c.quaternion.w; k[7] = c.fov;
    k[8] = a.x; k[9] = a.y; k[10] = a.z; k[11] = b.x; k[12] = b.y; k[13] = b.z;
    for (let i = 0; i < 5; i++) k[14 + i] = g[NUM[i]];
  }

  private restore(who: string) {
    const g = this.g, k = this.good, c = g.gfx.camera, bad: string[] = [];
    const p = c.position, q = c.quaternion, a = g.camPos, b = g.camTarget;
    if (!Number.isFinite(p.x + p.y + p.z)) { bad.push('position'); p.set(k[0], k[1], k[2]); }
    if (!Number.isFinite(q.x + q.y + q.z + q.w)) { bad.push('rotation'); q.set(k[3], k[4], k[5], k[6]); }
    if (!Number.isFinite(c.fov)) { bad.push('fov'); c.fov = k[7]; c.updateProjectionMatrix(); }
    if (!Number.isFinite(a.x + a.y + a.z)) { bad.push('camPos'); a.set(k[8], k[9], k[10]); }
    if (!Number.isFinite(b.x + b.y + b.z)) { bad.push('camTarget'); b.set(k[11], k[12], k[13]); }
    for (let i = 0; i < 5; i++) if (!Number.isFinite(g[NUM[i]])) { bad.push(NUM[i]); g[NUM[i]] = k[14 + i]; }
    c.updateMatrixWorld();
    if (this.logged.has(who) || !bad.length) return;
    this.logged.add(who);
    const m = `[CamGuard] ${who} wrote a non-finite camera value (${bad.join(', ')}): kept the last good one`;
    console.error(m); g.errors.push(m);
  }
}
