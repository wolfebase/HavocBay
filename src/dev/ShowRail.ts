import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Subject } from './FilmCam';
import { RAIL_Y, TOTAL, positionAt, stationS } from '../systems/MonorailTrack';

const TOP = 14, CAR = 9.5; // as in systems/Monorail.ts
/** The Bayline monorail as a film subject: followed by the helicopter, seen from its own roof, and from the pavement as it passes overhead. */
export class ShowRail {
  private train: any = null; private p = { x: 0, z: 0, yaw: 0 };
  constructor(private game: Game) {}
  private place(t: any, s: number, speed: number) { t.s = ((s % TOTAL) + TOTAL) % TOTAL; t.speed = speed; t.dwell = 0; t.station = -1; const n = stationS.findIndex((v) => v > t.s + 1); t.next = n < 0 ? 0 : n; }
  /** the first train under way at full speed, `s` m along the line, the other one on the far side of the loop; null = somebody drives it */
  start(s: number): Subject | null {
    const m = (this.game as any).monorail, t = m?.trains?.[0]; if (!t || t.driven || m.ride) return null;
    this.place(t, s, TOP); if (m.trains[1]) this.place(m.trains[1], s + TOTAL / 2, 0); this.train = t;
    const v = new THREE.Vector3(), q = this.p, at = (d: number, out: THREE.Vector3) => { positionAt(t.s - CAR + d, q); return out.set(q.x, RAIL_Y + 1.6, q.z); }; // the middle of its three cars
    return { get position() { return at(0, v); }, get yaw() { positionAt(t.s - CAR, q); return q.yaw + Math.PI / 2; }, get speed() { return t.speed; }, spec: { hx: 1.4, hy: 1.4, hz: 5 }, at };
  }
  /** a ride through the middle of town, from just behind Crown Central to Neon Gate */
  ride(): Subject | null { return this.start(stationS[1] + 10); }
  /** the helicopter stays above and behind it */
  follow(c: any) {
    const t = this.train; if (!t) return; positionAt(t.s - 27, this.p); const p = c.position, x = this.p.x, z = this.p.z, k = THREE.MathUtils.clamp;
    c.body.setLinvel({ x: Math.cos(this.p.yaw) * t.speed + k((x - p.x) * 0.8, -6, 6), y: k((24 - p.y) * 1.2, -4, 4), z: -Math.sin(this.p.yaw) * t.speed + k((z - p.z) * 1.2, -6, 6) }, true);
  }
  clear() { this.train = null; }
}
