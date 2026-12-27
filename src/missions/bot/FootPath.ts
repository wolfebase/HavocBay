import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../../core/Game';
import type { P } from './pilots';
import { bridgeDeckAt } from '../../world/IslandLayout';

const W = 129, H = W >> 1, N = W * W, SLICE = 170;
const DX = [1, -1, 0, 0, 1, 1, -1, -1], DZ = [0, 0, 1, -1, 1, -1, 1, -1];

/** ground, or the deck of the Fortuna Bridge */
export const floorAt = (g: Game, x: number, z: number) => bridgeDeckAt(x, z) ?? g.city.heightAt(x, z);

/**
 * Walking route for the mission bot: A* on a 1 m grid (±64 m) over what is really standing there (physics overlap, tested only for the
 * cells the search touches), spread over frames (SLICE cells each). No way through: walks to the reachable cell nearest the goal and
 * looks again from there (shop doors open when somebody comes near). Fixed buffers, nothing allocated while searching.
 */
export class FootPath {
  private g = new Float32Array(N); private f = new Float32Array(N); private from = new Int32Array(N); private st = new Uint8Array(N); // st: 0 new, 1 open, 2 done
  private solid = new Uint8Array(N); // 0 unknown, 1 free, 2 blocked
  private heap = new Int32Array(N * 2); private hn = 0;
  private ox = 0; private oz = 0; private goal = 0; private best = 0; private bestD = 0; private busy = false;
  private px = new Float32Array(1200); private pz = new Float32Array(1200); private n = 0; private i = 0;
  private gx = NaN; private gz = NaN; private age = 99;
  private out: P = { x: 0, z: 0 };
  /** the last search found no way to the goal itself */
  short = false;
  private ball = new RAPIER.Ball(0.42); private slim = new RAPIER.Ball(0.22); private at = { x: 0, y: 0, z: 0 }; private rot = { x: 0, y: 0, z: 0, w: 1 };

  private down = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

  /** a shop door (Interiors.ts door(): a 12 cm slab) opens for whoever walks up: not in the way */
  private notDoor = (c: RAPIER.Collider) => { const h = (c as any).halfExtents?.(); return !(h && h.y > 0.9 && h.y < 1.7 && Math.min(h.x, h.z) < 0.07 && Math.max(h.x, h.z) < 2.6); };

  reset() { this.n = 0; this.short = false; this.busy = false; this.gx = NaN; this.age = 99; }

  /** the next point to walk to on the way to t (t within 60 m); null while the first search runs or when it is a straight walk */
  next(game: Game, t: P, dt: number): P | null {
    const p = game.player.position;
    this.age += dt;
    const moved = !(Math.hypot(t.x - this.gx, t.z - this.gz) < 3);
    if (!this.busy && (moved ? this.age > 0.4 : this.age > 2)) this.start(game, p.x, p.z, t);
    if (this.busy) this.search(game, Math.min(1000, Math.round(SLICE * Math.max(1, dt * 60)))); // the same search per second on a slow machine
    if (!this.n) return null;
    let bd = 1e9, bi = this.i;
    for (let j = this.i; j < Math.min(this.n, this.i + 12); j++) { const d = (this.px[j] - p.x) ** 2 + (this.pz[j] - p.z) ** 2; if (d < bd) { bd = d; bi = j; } }
    this.i = bi;
    if (bd > 25) { this.age = 99; return null; }
    if (bi >= this.n - 2) return null;
    const j = Math.min(this.n - 1, bi + 2);
    this.out.x = this.px[j]; this.out.z = this.pz[j];
    return this.out;
  }

  /** the nearest cell we can really step to: right beside a wall our own place rounds into the wall, and a route from there led through it */
  private origin(game: Game, x: number, z: number): number {
    const mid = H * W + H, y = game.player.position.y + 0.95, r = this.side, o = r.origin, dir = r.dir;
    let best = mid, bd = 1e9;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const dx = this.ox + H + i - x, dz = this.oz + H + j - z, d = Math.hypot(dx, dz);
      if (d >= bd || d > 1.9 || !this.free(game, mid + i + j * W)) continue;
      if (d > 0.05) {
        o.x = x; o.y = y; o.z = z; dir.x = dx / d; dir.y = 0; dir.z = dz / d;
        if (game.world.castRay(r, d, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, (game.player as any).collider, undefined, this.notDoor)) continue;
      }
      bd = d; best = mid + i + j * W;
    }
    return best;
  }
  private side = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });

  private start(game: Game, x: number, z: number, t: P) {
    this.ox = Math.round(x) - H; this.oz = Math.round(z) - H; this.gx = t.x; this.gz = t.z; this.age = 0;
    const cx = Math.max(1, Math.min(W - 2, Math.round(t.x) - this.ox)), cz = Math.max(1, Math.min(W - 2, Math.round(t.z) - this.oz));
    this.goal = cz * W + cx;
    this.st.fill(0); this.solid.fill(0); this.hn = 0; this.busy = true;
    const s = this.origin(game, x, z);
    this.g[s] = 0; this.from[s] = -1; this.solid[s] = 1; this.best = s; this.bestD = 1e9; this.f[s] = this.h(s); this.st[s] = 1; this.push(s);
  }
  private h(c: number) { const dx = Math.abs((c % W) - (this.goal % W)), dz = Math.abs(((c / W) | 0) - ((this.goal / W) | 0)); return Math.max(dx, dz) + 0.414 * Math.min(dx, dz); }

  private free(game: Game, c: number): boolean {
    if (this.solid[c]) return this.solid[c] === 1;
    const p = game.player.position, x = (c % W) + this.ox, z = ((c / W) | 0) + this.oz;
    this.at.x = x; this.at.z = z;
    const here = floorAt(game, p.x, p.z); // on a pier or in a room below ground: level floor, whatever the sea bed does
    const level = Math.abs(p.y - here) > 1.2;
    this.at.y = p.y + 0.95 + (level ? 0 : floorAt(game, x, z) - here);
    // up on a pier: only where there are planks underfoot, never over the edge
    if (level) {
      const o = this.down.origin; o.x = x; o.y = this.at.y; o.z = z;
      if (!game.world.castRay(this.down, 2.2, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, (game.player as any).collider)) { this.solid[c] = 2; return false; }
    }
    const tight = Math.max(Math.abs(x - p.x), Math.abs(z - p.z)) < 2.6; // squeezed in beside a desk: we did get here, so there is a way out
    const hit = game.world.intersectionWithShape(this.at, this.rot, tight ? this.slim : this.ball, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, (game.player as any).collider, undefined, this.notDoor);
    this.solid[c] = hit ? 2 : 1;
    return !hit;
  }

  private search(game: Game, cells: number) {
    for (let k = 0; k < cells; k++) {
      if (!this.hn) { this.done(); return; }
      const c = this.pop();
      if (this.st[c] === 2) continue;
      this.st[c] = 2;
      const hc = this.h(c);
      if (hc < this.bestD) { this.bestD = hc; this.best = c; }
      if (c === this.goal || hc < 0.5) { this.done(); return; }
      const x = c % W, z = (c / W) | 0;
      if (x < 1 || z < 1 || x > W - 2 || z > W - 2) continue;
      for (let d = 0; d < 8; d++) {
        const n = c + DX[d] + DZ[d] * W;
        if (this.st[n] === 2) continue;
        if (!this.free(game, n)) continue;
        if (d > 3 && (!this.free(game, c + DX[d]) || !this.free(game, c + DZ[d] * W))) continue; // no cutting corners
        const ng = this.g[c] + (d > 3 ? 1.414 : 1);
        if (this.st[n] === 0 || ng < this.g[n]) { this.g[n] = ng; this.from[n] = c; this.f[n] = ng + this.h(n) * 1.05; this.st[n] = 1; if (this.hn < N * 2 - 1) this.push(n); }
      }
    }
  }
  private done() {
    this.busy = false; this.i = 0; this.short = this.bestD > 6;
    let n = 0;
    for (let c = this.best; c >= 0 && n < 1200; c = this.from[c]) n++;
    this.n = n;
    for (let c = this.best, k = n - 1; c >= 0 && k >= 0; c = this.from[c], k--) { this.px[k] = (c % W) + this.ox; this.pz[k] = ((c / W) | 0) + this.oz; }
  }

  private push(c: number) {
    const a = this.heap, f = this.f; let i = this.hn++; a[i] = c;
    while (i > 0) { const u = (i - 1) >> 1; if (f[a[u]] <= f[c]) break; a[i] = a[u]; i = u; }
    a[i] = c;
  }
  private pop(): number {
    const a = this.heap, f = this.f, top = a[0], c = a[--this.hn]; let i = 0;
    for (;;) { let k = 2 * i + 1; if (k >= this.hn) break; if (k + 1 < this.hn && f[a[k + 1]] < f[a[k]]) k++; if (f[a[k]] >= f[c]) break; a[i] = a[k]; i = k; }
    a[i] = c;
    return top;
  }
}
