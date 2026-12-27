import type { Game } from '../../core/Game';
import { PITCH, HALF } from '../../world/Layout';
import { inLane } from '../../render/RoadGantry';
import { NR, RuralNav } from '../../ai/RuralNav';

/** The player's car wedged off the road (storm drain, a yard, a roof): GAS or BRAKE held, but the car has not left a 3 m circle for
 *  STUCK_S seconds -> it stands on the right-hand lane of the nearest road again: a city road, or outside the city a country road at most FAR metres away.
 *  On a road nothing happens: there BRAKE frees it. */
const STUCK_S = 5, R = 3, EDGE = HALF * PITCH, NEAR = 60, FAR = 150;

type Car = NonNullable<Game['player']['vehicle']>;

export class Unstuck {
  count = 0;
  private t = 0; private x = NaN; private z = NaN; private car: unknown = null;
  constructor(private game: Game) {}

  update(dt: number) {
    const g = this.game as any, v = this.game.player.vehicle;
    if (!v || g.flying || g.dead || v.destroyed) { this.t = 0; this.car = null; return; }
    const p = v.position;
    if (v !== this.car || Number.isNaN(this.x) || Math.hypot(p.x - this.x, p.z - this.z) > R) { this.car = v; this.x = p.x; this.z = p.z; this.t = 0; return; }
    if (!v.input.throttle || v.input.handbrake || !v.body.isDynamic()) return; // standing still is allowed
    if (inLane(p.x, p.z) && p.y > -1 && p.y < 3) { this.t = 0; return; }
    this.t += Math.min(dt, 0.1);
    if (this.t >= STUCK_S) { this.t = 0; this.x = NaN; if (Math.abs(p.x) > EDGE + NEAR || Math.abs(p.z) > EDGE + NEAR) this.putRural(v, p.x, p.y, p.z); else this.put(v, p.x, p.z); }
  }

  private put(v: Car, x: number, z: number) {
    const line = (n: number) => Math.max(-HALF, Math.min(HALF, Math.round(n / PITCH))) * PITCH;
    const lx = line(x), lz = line(z), ns = Math.abs(x - lx) < Math.abs(z - lz); // ns: a north-south road is nearer
    const yaw = v.yaw, dir = (ns ? Math.cos(yaw) : Math.sin(yaw)) >= 0 ? 1 : -1; // keep going the way the car looks
    const side = 4.6; // the right lane: driving +z it is on -x, driving +x on +z
    const at = (d: number) => ns ? { x: lx - dir * side, z: Math.max(-EDGE, Math.min(EDGE, z + dir * d)) } : { x: Math.max(-EDGE, Math.min(EDGE, x + dir * d)), z: lz + dir * side };
    let q = at(0);
    for (const d of [0, 9, -9, 18, -18, 27]) { const c = at(d); if (this.free(v, c.x, c.z)) { q = c; break; } }
    this.set(v, q.x, 1, q.z, ns ? (dir > 0 ? 0 : Math.PI) : (dir * Math.PI) / 2);
  }

  /** country and island roads: the nearest road point, on the lane that goes the way the car looks */
  private putRural(v: Car, x: number, y: number, z: number) {
    const nav = RuralNav.get();
    if (!nav || !nav.nearest(x, z, FAR)) return;
    const r = nav.roads[NR.road], i0 = NR.idx;
    if (NR.d2 < (r.width / 2) ** 2 && Math.abs(y - r.y[i0]) < 3) return; // on the road already
    const yaw = v.yaw, dir = Math.sin(yaw) * r.tx[i0] + Math.cos(yaw) * r.tz[i0] >= 0 ? 1 : -1;
    const px = (i: number) => r.x[i] - r.tz[i] * r.laneOff * dir, pz = (i: number) => r.z[i] + r.tx[i] * r.laneOff * dir;
    let i = i0;
    for (let k = 0; k < 40; k++) { const j = i0 + (k % 2 ? -1 : 1) * Math.ceil(k / 2); if (j >= 0 && j < r.n && this.free(v, px(j), pz(j))) { i = j; break; } }
    this.set(v, px(i), r.y[i] + 1, pz(i), Math.atan2(r.tx[i] * dir, r.tz[i] * dir));
  }

  private free(v: Car, x: number, z: number) { return !this.game.vehicles.some((o) => o !== v && Math.hypot(o.position.x - x, o.position.z - z) < 7); }

  private set(v: Car, x: number, y: number, z: number, a: number) {
    const b = v.body;
    b.setTranslation({ x, y, z }, true);
    b.setRotation({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) }, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true); b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.count++;
  }
}
