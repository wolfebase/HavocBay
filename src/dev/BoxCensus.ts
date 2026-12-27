import * as THREE from 'three';
import type { Game } from '../core/Game';

/** figures made of a few boxes and a ball, by owner: seconds in the picture, most at once, where last, colours */
interface Row { sec: number; most: number; at: string; look: string }
interface Man { x: number; y: number; z: number; owner: string; look: string }
const _f = new THREE.Frustum(), _m = new THREE.Matrix4(), _p = new THREE.Vector3();
/**
 * Which plain figures the stream really shows, for the list of people to be replaced (node tools/box-people.mjs writes logs/box-people.json from
 * the runtime log). Clutter.gather() hands over the figures it meets anyway; once a second those within 45 m and inside the picture count.
 * What stands in front of them is not looked at. Kept over a page load.
 */
export class BoxCensus {
  private men: Man[] = []; private rows: Record<string, Row> = {}; private wait = 0; private secs = 0; private n: Record<string, number> = {}; private since = Date.now();
  private shape = new WeakMap<THREE.BufferGeometry, boolean>();
  constructor(private game: Game) {
    try { const s = JSON.parse(sessionStorage.getItem('havoc.boxpeople') ?? 'null'); if (s?.rows) { this.rows = s.rows; this.secs = s.secs; this.since = s.since; delete this.rows.CanalPbr; /* bollards, not people */ } } catch { /* starts empty */ }
  }
  /** a new list begins (each gather) */
  begin() { this.men.length = 0; }
  add(x: number, y: number, z: number, owner: string, look: () => string) {
    if (this.men.length < 150) this.men.push({ x, y, z, owner, look: this.rows[owner]?.look || look() });
  }
  /** a narrow head over a wider body, few corners, not one of PeopleKit's */
  figure(g: THREE.BufferGeometry): boolean {
    let k = this.shape.get(g); if (k !== undefined) return k;
    const p = g.attributes.position, n = p?.count ?? 0, b = g.boundingBox; k = false;
    if (b && n >= 60 && n <= 900 && !g.attributes.aAnim) {
      const h = b.max.y - b.min.y, w = [0, 0, 0]; // half width of head, body, legs
      const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
      for (let i = 0; i < n; i++) { const t = (p.getY(i) - b.min.y) / h, r = Math.max(Math.abs(p.getX(i) - cx), Math.abs(p.getZ(i) - cz)), j = t > 0.86 ? 0 : t > 0.35 ? 1 : 2; if (r > w[j]) w[j] = r; }
      k = w[0] > 0.06 * h && w[0] < 0.17 * h && w[1] > w[0] * 1.05 && w[1] < 0.4 * h && w[2] > 0.04 * h;
    }
    this.shape.set(g, k); return k;
  }
  /** `r` real seconds, for every picture */
  step(r: number) {
    if ((this.wait += r) < 1) return;
    const dt = this.wait; this.wait = 0; this.secs += dt; if (!this.men.length) return;
    const cam = this.game.gfx.camera, c = cam.position; _f.setFromProjectionMatrix(_m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    this.n = {}; let any = false;
    for (const m of this.men) {
      _p.set(m.x, m.y, m.z); if (_p.distanceToSquared(c) > 2025 || !_f.containsPoint(_p)) continue;
      any = true; const row = (this.rows[m.owner] ??= { sec: 0, most: 0, at: '', look: m.look }), k = (this.n[m.owner] = (this.n[m.owner] ?? 0) + 1);
      if (k === 1) { row.sec = +(row.sec + dt).toFixed(1); row.at = `${m.x.toFixed(0)},${m.z.toFixed(0)}`; } if (k > row.most) row.most = k;
    }
    if (any) try { sessionStorage.setItem('havoc.boxpeople', JSON.stringify({ rows: this.rows, secs: this.secs, since: this.since })); } catch { /* full */ }
  }
  debug() {
    return { since: this.since, watched: Math.round(this.secs), owners: Object.entries(this.rows).sort((a, b) => b[1].sec - a[1].sec).slice(0, 60).map(([owner, r]) => ({ owner, ...r })) };
  }
}
