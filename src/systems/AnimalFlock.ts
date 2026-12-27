import * as THREE from 'three';
import type { Game } from '../core/Game';
import { herd, type AnimalKind, type Herd, type HerdOpts } from '../render/AnimalKit';

/**
 * AnimalFlock - animals that live by themselves: they graze, look round, wander a few steps, keep together, turn smoothly, and run from
 * cars, shots and explosions, then calm down and come back.
 *
 *   this.flock = new Flock(game, 'sheep', 12, { owner: this.group, x: CX, z: CZ, r: 14 });   // constructor
 *   this.flock.update(dt);                                                                   // update(), after the far check
 *   this.flock.dispose();                                                                    // dispose()
 * Options: block(x, z) = true where they must not walk (a wall, a road); shy = metres at which they run from a person on foot (0 = tame);
 * walk / run = m/s. scare(x, z, r) starts a run by hand. animals[i] has x, z, yaw, fear for your own rules (petting, counting, catching).
 */
export interface FlockOpts extends HerdOpts { x: number; z: number; r: number; walk?: number; run?: number; shy?: number; block?: (x: number, z: number) => boolean; y?: (x: number, z: number) => number }
export interface FlockAnimal { x: number; z: number; y: number; yaw: number; v: number; fear: number; tx: number; tz: number; wait: number; fx: number; fz: number }
const RUN: Record<AnimalKind, number> = { cow: 5, horse: 9, llama: 6.5, pig: 3.6, sheep: 5, goat: 5, deer: 9, stag: 9, dog: 6.5, wolf: 7.5, fox: 6, cat: 5.5, chicken: 2.6 };
const WALK: Record<AnimalKind, number> = { cow: 0.8, horse: 1.3, llama: 0.9, pig: 0.55, sheep: 0.6, goat: 0.7, deer: 0.8, stag: 0.9, dog: 0.9, wolf: 1.0, fox: 0.7, cat: 0.45, chicken: 0.3 };

/** last loud noises of the city (one listener on the bus for all flocks: the bus has no off()) */
const noise = { x: 0, z: 0, r: 0, n: 0 };
const heard = new WeakSet<object>();
function listen(game: Game) {
  if (heard.has(game.bus)) return; heard.add(game.bus);
  const put = (p: THREE.Vector3, r: number) => { noise.x = p.x; noise.z = p.z; noise.r = r; noise.n++; };
  game.bus.on('explosion', (e) => put(e.position, 45 + e.radius * 2));
  game.bus.on('crime', (e) => { if (/shot|gun|fire|assault|shoot/i.test(e.kind)) put(e.position, 45); });
}

export class Flock {
  readonly animals: FlockAnimal[] = [];
  readonly herd: Herd;
  private t = 0; private heardN = noise.n; private slow = 0;
  constructor(private game: Game, readonly kind: AnimalKind, n: number, private o: FlockOpts) {
    this.herd = herd(kind, n, o); listen(game);
    for (let i = 0; i < n; i++) {
      const a = i * 2.4, r = Math.sqrt((i + 0.5) / n) * o.r * 0.8, an: FlockAnimal = { x: o.x + Math.sin(a) * r, z: o.z + Math.cos(a) * r, y: 0, yaw: Math.random() * 6.28, v: 0, fear: 0, tx: 0, tz: 0, wait: Math.random() * 14, fx: 0, fz: 0 };
      an.tx = an.x; an.tz = an.z; an.y = this.ground(an.x, an.z); this.animals.push(an); this.herd.setAt(i, an.x, an.y, an.z, an.yaw);
    }
  }
  private ground(x: number, z: number) { return this.o.y ? this.o.y(x, z) : this.game.city.heightAt(x, z); }
  get scared() { let n = 0; for (const a of this.animals) if (a.fear > 0) n++; return n; }
  /** run away from this point */
  scare(x: number, z: number, r: number, s = 5) {
    for (const a of this.animals) {
      const dx = a.x - x, dz = a.z - z, d = Math.hypot(dx, dz); if (d > r) continue;
      a.fear = Math.max(a.fear, s * (0.7 + Math.random() * 0.6)); a.fx = dx / (d || 1); a.fz = dz / (d || 1);
    }
  }
  private danger() {
    if (noise.n !== this.heardN) { this.heardN = noise.n; this.scare(noise.x, noise.z, noise.r); }
    const { x, z, r } = this.o, p = this.game.player;
    for (const v of this.game.vehicles) {
      const q = v.position, dx = q.x - x, dz = q.z - z; if (dx * dx + dz * dz > (r * 2 + 25) ** 2) continue;
      const sp = Math.abs(v.speed); if (sp > 3) this.scare(q.x, q.z, 7 + sp * 0.5, 3);
    }
    const shy = this.o.shy ?? (this.kind === 'deer' || this.kind === 'stag' || this.kind === 'fox' ? 14 : this.kind === 'dog' || this.kind === 'horse' ? 0 : 2.2);
    if (shy && !p.vehicle) this.scare(p.position.x, p.position.z, shy, 1.6);
  }
  update(dt: number) {
    const d = Math.min(dt, 0.05), o = this.o, walk = o.walk ?? WALK[this.kind], run = o.run ?? RUN[this.kind];
    if ((this.t += d) > 0.2) { this.t = 0; this.danger(); }
    const list = this.animals, k = this.slow = (this.slow + 1) % list.length; // one neighbour pair test per animal and frame
    for (let i = 0; i < list.length; i++) {
      const a = list[i]; let want = 0, hx = 0, hz = 0;
      const cx = a.x - o.x, cz = a.z - o.z, out = Math.hypot(cx, cz);
      if (a.fear > 0) {
        a.fear -= d; want = run * (a.fear > 0.8 ? 1 : 0.6); hx = a.fx; hz = a.fz;
        if (out > o.r * 1.6) { const q = Math.min(1, (out - o.r * 1.6) / o.r); hx -= cx / out * q * 1.6; hz -= cz / out * q * 1.6; }
        if (a.fear <= 0) { a.wait = 0.5 + Math.random(); a.tx = a.x; a.tz = a.z; }
      } else {
        hx = a.tx - a.x; hz = a.tz - a.z; const left = Math.hypot(hx, hz);
        if (left > 0.4) want = out > o.r * 1.15 ? walk * 2 : walk;
        else if ((a.wait -= d) <= 0) {
          a.wait = 5 + Math.random() * 14; const g = Math.random() * 6.28, s = 1.5 + Math.random() * o.r * 0.5;
          if (out > o.r) { const w = Math.sqrt(Math.random()) * o.r * 0.7; a.tx = o.x + Math.sin(g) * w; a.tz = o.z + Math.cos(g) * w; } else { a.tx = a.x + Math.sin(g) * s; a.tz = a.z + Math.cos(g) * s; if (Math.hypot(a.tx - o.x, a.tz - o.z) > o.r) { a.tx = a.x; a.tz = a.z; a.wait = 1; } }
        }
      }
      const b = list[(i + k) % list.length];
      if (b !== a) { const sx = a.x - b.x, sz = a.z - b.z, s2 = sx * sx + sz * sz, m = this.gap; if (s2 < m * m && s2 > 1e-6) { const s = Math.sqrt(s2), q = Math.min(0.03, (m - s) * 0.12); if (a.v > 0.05) { a.x += sx / s * q; a.z += sz / s * q; } } }
      a.v += (want - a.v) * Math.min(1, d * (want > a.v ? 3.5 : 5)); if (a.v < 0.03 && !want) a.v = 0;
      if (a.v > 0) {
        if (want) { let off = Math.atan2(hx, hz) - a.yaw; off = Math.atan2(Math.sin(off), Math.cos(off)); a.yaw += Math.max(-1, Math.min(1, off * 2.5)) * d * (a.fear > 0 ? 5 : 1.8); }
        const nx = a.x + Math.sin(a.yaw) * a.v * d, nz = a.z + Math.cos(a.yaw) * a.v * d;
        if (o.block?.(nx, nz)) { a.tx = a.x; a.tz = a.z; a.v = 0; a.fx = -a.fx + (Math.random() - 0.5); a.fz = -a.fz + (Math.random() - 0.5); a.wait = Math.min(a.wait, 1); if (a.fear > 0) a.yaw += d * 6; } else { a.x = nx; a.z = nz; a.y = this.ground(nx, nz); }
      }
      this.herd.setAt(i, a.x, a.y, a.z, a.yaw);
    }
  }
  private get gap() { return this.kind === 'cow' || this.kind === 'horse' ? 2.4 : this.kind === 'chicken' || this.kind === 'cat' ? 0.5 : 1.3; }
  dispose() { this.herd.dispose(); }
}
