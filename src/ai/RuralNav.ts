import { City } from '../world/City';
import { HIGHWAY_Y, HIGHWAY_Z } from '../world/Layout';

/**
 * Outskirts navigation data: indexed copies of `city.rural.roads` (typed arrays, tangents, curvature speed caps, spatial hash),
 * road-to-road links, city connections, and an A* router over (city grid + rural polylines).
 * Everything is built once (lazily) from the immutable rural data. Call `RuralNav.init(city)` once (Traffic does).
 */
export type RKind = 'highway' | 'road' | 'mountain' | 'street' | 'dirt';
export interface GridEntry { axis: 'x' | 'z'; line: number; dir: 1 | -1 }
export interface RLink { idx: number; other: number; oidx: number }
export interface RRoad {
  id: number; name: string; kind: RKind; width: number; lanes: number; n: number;
  x: Float32Array; y: Float32Array; z: Float32Array; cum: Float32Array;
  /** unit tangent in the direction of increasing index */
  tx: Float32Array; tz: Float32Array;
  /** curvature-limited speed (m/s) at each point */
  vcap: Float32Array;
  /** posted speed limit (m/s) and lane-centre offset right of the centreline (m) */
  speed: number; laneOff: number; laneOff2: number;
  /** relative ambient traffic density */
  density: number;
  links: RLink[];
  /** where the road's start (0) / end (1) joins the city grid, if it does */
  endGrid: [GridEntry | null, GridEntry | null];
  pts: [number, number, number][];
}
export interface RoutePt { x: number; y: number; z: number }

const CELL = 40;
const KSPEED: Record<RKind, number> = { highway: 33, road: 22, mountain: 15, street: 12.5, dirt: 11 };
const KLAT: Record<RKind, number> = { highway: 4.5, road: 4, mountain: 3, street: 3.4, dirt: 3 };
const KDENS: Record<RKind, number> = { highway: 1, road: 0.5, mountain: 0.22, street: 0.3, dirt: 0 };
const KROUTE: Record<RKind, number> = { highway: 1, road: 0.8, mountain: 0.55, street: 0.55, dirt: 0.45 };
const hkey = (cx: number, cz: number) => (cx + 64) * 128 + (cz + 64);

/** shared result of the last `nearest` call (no allocation) */
export const NR = { road: -1, idx: 0, d2: 0 };

interface Edge { to: number; cost: number; t: 0 | 1 | 2 | 3; road: number; ia: number; ib: number }

let inst: RuralNav | null = null;

export class RuralNav {
  roads: RRoad[] = [];
  byName = new Map<string, RRoad>();
  private hash = new Map<number, Int32Array>();
  // routing graph
  private nx: number[] = []; private ny: number[] = []; private nz: number[] = [];
  private adj: Edge[][] = [];
  private nStatic = 0;
  private anchors = new Map<number, number>();
  private roadAnchors: number[][] = [];
  private city: City;

  static init(city: City): RuralNav { if (!inst) inst = new RuralNav(city); return inst; }
  static get(): RuralNav | null { return inst; }
  /** (tests) drop the singleton so init() rebuilds from another city */
  static reset() { inst = null; }
  /** A road's centreline [x,y,z] every 4 m (for showreel / missions), or null. e.g. RuralNav.loop('Mount Havoc Road'). */
  static loop(name: string): [number, number, number][] | null { return inst?.loop(name) ?? null; }
  /** Road names. */
  static names(): string[] { return inst ? inst.roads.map((r) => r.name) : []; }

  private constructor(city: City) {
    this.city = city;
    const rr = city.rural?.roads ?? [];
    rr.forEach((r, id) => this.roads.push(this.index(r, id)));
    for (const r of this.roads) this.byName.set(r.name, r);
    const cells = new Map<number, number[]>();
    for (const r of this.roads) for (let i = 0; i < r.n; i++) {
      const k = hkey(Math.floor(r.x[i] / CELL), Math.floor(r.z[i] / CELL));
      let a = cells.get(k); if (!a) cells.set(k, (a = []));
      a.push(r.id * 8192 + i);
    }
    for (const [k, a] of cells) this.hash.set(k, Int32Array.from(a));
    this.findEnds();
    this.buildGraph();
  }

  private index(r: any, id: number): RRoad {
    const pts = r.pts as [number, number, number][], n = pts.length;
    const kind = r.kind as RKind;
    const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n), cum = new Float32Array(n);
    const tx = new Float32Array(n), tz = new Float32Array(n), vcap = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = pts[i][0]; y[i] = pts[i][1]; z[i] = pts[i][2];
      if (i) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], z[i] - z[i - 1]);
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
      const dx = x[b] - x[a], dz = z[b] - z[a], l = Math.hypot(dx, dz) || 1;
      tx[i] = dx / l; tz[i] = dz / l;
    }
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - 3), b = Math.min(n - 1, i + 3);
      const ang = Math.acos(Math.max(-1, Math.min(1, tx[a] * tx[b] + tz[a] * tz[b])));
      const arc = Math.max(8, cum[b] - cum[a]);
      const kap = Math.max(ang / arc, 1e-4);
      vcap[i] = Math.max(4.5, Math.min(60, Math.sqrt(KLAT[kind] / kap)));
    }
    const lanes = r.lanesPerDir as number;
    const off = kind === 'highway' ? 2.2 : kind === 'dirt' ? 1.2 : 2.5;
    return { id, name: r.name, kind, width: r.width, lanes, n, x, y, z, cum, tx, tz, vcap, speed: KSPEED[kind], laneOff: off, laneOff2: kind === 'highway' ? 6.0 : off, density: lanes > 0 ? KDENS[kind] : 0, links: [], endGrid: [null, null], pts };
  }

  // ---------- queries ----------
  /** Nearest road point within maxD (spatial hash). Result in NR. */
  nearest(x: number, z: number, maxD: number): boolean {
    const cx = Math.floor(x / CELL), cz = Math.floor(z / CELL), rr = Math.ceil(maxD / CELL);
    let best = maxD * maxD, br = -1, bi = 0;
    for (let a = cx - rr; a <= cx + rr; a++) for (let b = cz - rr; b <= cz + rr; b++) {
      const l = this.hash.get(hkey(a, b)); if (!l) continue;
      for (let q = 0; q < l.length; q++) {
        const rid = l[q] >> 13, i = l[q] & 8191, r = this.roads[rid];
        const dx = r.x[i] - x, dz = r.z[i] - z, d2 = dx * dx + dz * dz;
        if (d2 < best) { best = d2; br = rid; bi = i; }
      }
    }
    if (br < 0) return false;
    NR.road = br; NR.idx = bi; NR.d2 = best;
    return true;
  }

  /** Brute-force nearest (any distance); used only for routing. */
  private nearestAny(x: number, z: number): boolean {
    let best = Infinity;
    for (const r of this.roads) for (let i = 0; i < r.n; i += 2) {
      const dx = r.x[i] - x, dz = r.z[i] - z, d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; NR.road = r.id; NR.idx = i; NR.d2 = d2; }
    }
    return best < Infinity;
  }

  /** Incremental: nearest index on `r` within +-win of `from`. Returns squared distance. */
  advance(r: RRoad, from: number, x: number, z: number, win = 10): number {
    let best = Infinity, bi = from;
    const a = Math.max(0, from - win), b = Math.min(r.n - 1, from + win);
    for (let i = a; i <= b; i++) {
      const dx = r.x[i] - x, dz = r.z[i] - z, d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bi = i; }
    }
    NR.idx = bi;
    return best;
  }

  /** Pick a random road point 'minD..maxD' from (x,z), weighted by density, using the hash. Result in NR; false if none. */
  randomNear(x: number, z: number, minD: number, maxD: number): boolean {
    for (let t = 0; t < 14; t++) {
      const a = Math.random() * Math.PI * 2, d = minD + Math.random() * (maxD - minD);
      if (!this.nearest(x + Math.cos(a) * d, z + Math.sin(a) * d, 30)) continue;
      const r = this.roads[NR.road];
      if (r.density <= 0 || Math.random() > r.density) continue;
      const dd = Math.hypot(r.x[NR.idx] - x, r.z[NR.idx] - z);
      if (dd < minD * 0.8 || dd > maxD * 1.2) continue;
      return true;
    }
    return false;
  }

  /** lowest posted speed cap ahead: min over the next `look` metres of sqrt(vcap^2 + 2 a d) (hairpin braking). */
  curveSpeed(r: RRoad, idx: number, dir: 1 | -1, look = 60): number {
    let m = 99;
    const steps = Math.min(Math.ceil(look / 4), 16);
    for (let k = 0; k <= steps; k++) {
      const j = idx + dir * k;
      if (j < 0 || j >= r.n) break;
      const v = Math.sqrt(r.vcap[j] * r.vcap[j] + 2 * 3.2 * k * 4);
      if (v < m) m = v;
    }
    return m;
  }

  /** grid intersections from which a rural road leads out of the city */
  exits: { x: number; z: number; axis: 'x' | 'z'; line: number }[] = [];

  /** Best grid exit toward an off-grid goal (min of drive-to-exit + exit-to-goal), or null. */
  exitFor(px: number, pz: number, gx: number, gz: number): { x: number; z: number; axis: 'x' | 'z'; line: number } | null {
    let best = Infinity, b = null as (typeof this.exits)[number] | null;
    for (const e of this.exits) { const c = Math.abs(e.x - px) + Math.abs(e.z - pz) + Math.hypot(e.x - gx, e.z - gz); if (c < best) { best = c; b = e; } }
    return b;
  }

  private findEnds() {
    const E = City.EXTENT;
    for (const r of this.roads) for (const e of [0, 1] as const) {
      const i = e ? r.n - 1 : 0, x = r.x[i], z = r.z[i];
      const gx = City.snapRoad(x), gz = City.snapRoad(z);
      if (Math.abs(x - gx) < 3 && Math.abs(z) >= E - 1 && Math.abs(z) <= E + 12) { r.endGrid[e] = { axis: 'z', line: gx, dir: z > 0 ? -1 : 1 }; this.exits.push({ x: gx, z: Math.sign(z) * E, axis: 'z', line: gx }); }
      else if (Math.abs(z - gz) < 3 && Math.abs(x) >= E - 1 && Math.abs(x) <= E + 12) { r.endGrid[e] = { axis: 'x', line: gz, dir: x > 0 ? -1 : 1 }; this.exits.push({ x: Math.sign(x) * E, z: gz, axis: 'x', line: gz }); }
    }
  }

  /** Is travelling out of the grid at (axis, line, dir) possible onto a rural road? (used by grid drivers at the edge) */
  hasExit(axis: 'x' | 'z', line: number, dir: 1 | -1): boolean {
    for (const r of this.roads) for (const e of [0, 1] as const) {
      const g = r.endGrid[e];
      if (g && g.axis === axis && Math.abs(g.line - line) < 1 && g.dir === -dir) return true;
    }
    return false;
  }

  /** Is (x,z) well outside the city grid? */
  static offGrid(x: number, z: number, m = 12) { return Math.abs(x) > City.EXTENT + m || Math.abs(z) > City.EXTENT + m; }

  loop(name: string): [number, number, number][] | null { return this.byName.get(name)?.pts ?? null; }

  // ---------- graph ----------
  private addNode(x: number, y: number, z: number) { this.nx.push(x); this.ny.push(y); this.nz.push(z); this.adj.push([]); return this.nx.length - 1; }
  private link(a: number, b: number, cost: number, t: 0 | 1 | 2 | 3, road = -1, ia = 0, ib = 0) {
    this.adj[a].push({ to: b, cost, t, road, ia, ib });
    this.adj[b].push({ to: a, cost, t, road, ia: ib, ib: ia });
  }
  private anchor(r: RRoad, idx: number): number {
    const k = r.id * 8192 + idx;
    let n = this.anchors.get(k);
    if (n === undefined) { n = this.addNode(r.x[idx], r.y[idx], r.z[idx]); this.anchors.set(k, n); (this.roadAnchors[r.id] ??= []).push(idx); }
    return n;
  }
  private nearIdx(r: RRoad, x: number, z: number): number {
    let best = Infinity, bi = 0;
    for (let i = 0; i < r.n; i++) { const d = (r.x[i] - x) ** 2 + (r.z[i] - z) ** 2; if (d < best) { best = d; bi = i; } }
    NR.d2 = best;
    return bi;
  }

  private buildGraph() {
    const H = City.HALF, P = City.PITCH;
    for (let i = -H; i <= H; i++) for (let j = -H; j <= H; j++) this.addNode(i * P, 0, j * P);
    const gid = (i: number, j: number) => (i + H) * (2 * H + 1) + (j + H);
    for (let i = -H; i <= H; i++) for (let j = -H; j <= H; j++) {
      if (i < H) this.link(gid(i, j), gid(i + 1, j), P, 0);
      if (j < H) this.link(gid(i, j), gid(i, j + 1), P, 0);
    }
    for (const r of this.roads) { this.anchor(r, 0); this.anchor(r, r.n - 1); }
    const jn: { n: number; x: number; z: number; name: string }[] = [];
    for (const j of this.city.rural?.junctions ?? []) {
      const jnode = this.addNode(j.x, j.y, j.z);
      jn.push({ n: jnode, x: j.x, z: j.z, name: j.name });
      const rs: RRoad[] = [];
      for (const nm of [j.major, j.minor]) {
        const r = this.byName.get(nm); if (!r) continue;
        const idx = this.nearIdx(r, j.x, j.z);
        if (NR.d2 > 45 * 45) continue;
        rs.push(r);
        this.link(jnode, this.anchor(r, idx), Math.max(1, Math.sqrt(NR.d2)), 2);
        (r as any)._tmpIdx = idx;
      }
      if (rs.length === 2) {
        const [a, b] = rs, ia = (a as any)._tmpIdx as number, ib = (b as any)._tmpIdx as number;
        a.links.push({ idx: ia, other: b.id, oidx: ib }); b.links.push({ idx: ib, other: a.id, oidx: ia });
      }
      if (j.major === 'city grid') {
        const gi = Math.max(-H, Math.min(H, Math.round(j.x / P))), gj = Math.max(-H, Math.min(H, Math.round(j.z / P)));
        this.link(jnode, gid(gi, gj), Math.hypot(j.x - gi * P, j.z - gj * P), 2);
      }
    }
    // the elevated Skyway links its two connection points
    const w = jn.find((q) => q.name.startsWith('Skyway West')), e = jn.find((q) => q.name.startsWith('Skyway East'));
    if (w && e) this.link(w.n, e.n, Math.abs(e.x - w.x), 3);
    // road edges between consecutive anchors
    for (const r of this.roads) {
      const idxs = Array.from(new Set(this.roadAnchors[r.id] ?? [])).sort((a, b) => a - b);
      for (let q = 1; q < idxs.length; q++) {
        const ia = idxs[q - 1], ib = idxs[q];
        this.link(this.anchors.get(r.id * 8192 + ia)!, this.anchors.get(r.id * 8192 + ib)!, (r.cum[ib] - r.cum[ia]) / KROUTE[r.kind], 1, r.id, ia, ib);
      }
    }
    this.nStatic = this.nx.length;
  }

  // ---------- A* ----------
  private tmpEdges: Edge[][] = [];
  private tmpFrom: number[] = [];

  private tlink(a: number, b: number, cost: number, t: 0 | 1 | 2 | 3, road = -1, ia = 0, ib = 0) {
    for (const [p, q, i1, i2] of [[a, b, ia, ib], [b, a, ib, ia]] as [number, number, number, number][]) {
      (this.tmpEdges[p] ??= []).push({ to: q, cost, t, road, ia: i1, ib: i2 });
      this.tmpFrom.push(p);
    }
  }
  private tnode(x: number, y: number, z: number) { return this.addNode(x, y, z); }

  /** attach a temp point T (node t) to the network. */
  private attach(t: number, x: number, z: number): { key: string; lo: number; hi: number; el: number } | null {
    const H = City.HALF, P = City.PITCH, E = City.EXTENT + 9.5;
    const gid = (i: number, j: number) => (i + H) * (2 * H + 1) + (j + H);
    if (Math.abs(x) <= E && Math.abs(z) <= E) {
      const sx = City.snapRoad(x), sz = City.snapRoad(z);
      if (Math.abs(x - sx) <= Math.abs(z - sz)) {
        const el = this.tnode(sx, 0, z); this.tlink(t, el, Math.abs(x - sx), 2);
        const j0 = Math.max(-H, Math.min(H - 1, Math.floor(z / P))), i = Math.round(sx / P);
        this.tlink(el, gid(i, j0), Math.abs(z - j0 * P), 2); this.tlink(el, gid(i, j0 + 1), Math.abs((j0 + 1) * P - z), 2);
        return { key: 'z' + sx, lo: j0, hi: j0 + 1, el };
      }
      const el = this.tnode(x, 0, sz); this.tlink(t, el, Math.abs(z - sz), 2);
      const i0 = Math.max(-H, Math.min(H - 1, Math.floor(x / P))), j = Math.round(sz / P);
      this.tlink(el, gid(i0, j), Math.abs(x - i0 * P), 2); this.tlink(el, gid(i0 + 1, j), Math.abs((i0 + 1) * P - x), 2);
      return { key: 'x' + sz, lo: i0, hi: i0 + 1, el };
    }
    // rural: onto the nearest road point
    if (!this.nearest(x, z, 40)) this.nearestAny(x, z);
    const r = this.roads[NR.road], idx = NR.idx, d = Math.sqrt(NR.d2);
    const rn = this.tnode(r.x[idx], r.y[idx], r.z[idx]);
    this.tlink(t, rn, d, 2);
    const list = Array.from(new Set(this.roadAnchors[r.id])).sort((a, b) => a - b);
    let lo = list[0], hi = list[list.length - 1];
    for (const a of list) { if (a <= idx) lo = a; }
    for (let q = list.length - 1; q >= 0; q--) if (list[q] >= idx) hi = list[q];
    if (lo <= idx) this.tlink(rn, this.anchors.get(r.id * 8192 + lo)!, (r.cum[idx] - r.cum[lo]) / KROUTE[r.kind], 1, r.id, idx, lo);
    if (hi >= idx && hi !== lo) this.tlink(rn, this.anchors.get(r.id * 8192 + hi)!, (r.cum[hi] - r.cum[idx]) / KROUTE[r.kind], 1, r.id, idx, hi);
    return null;
  }

  /** Route over grid + rural roads. Points carry the final ribbon height (road y + 0.1). null if unreachable. */
  route(fx: number, fz: number, tx: number, tz: number): RoutePt[] | null {
    const sBase = this.nStatic;
    this.tmpEdges.length = 0; this.tmpFrom.length = 0;
    const s = this.tnode(fx, 0, fz), t = this.tnode(tx, 0, tz);
    const as = this.attach(s, fx, fz), at = this.attach(t, tx, tz);
    if (as && at && as.key === at.key && as.lo === at.lo && as.hi === at.hi) this.tlink(as.el, at.el, Math.hypot(this.nx[as.el] - this.nx[at.el], this.nz[as.el] - this.nz[at.el]), 2);
    const N = this.nx.length;
    const g = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), pe = new Array<Edge | null>(N).fill(null);
    const closed = new Uint8Array(N);
    const open: number[] = [s], f = new Float64Array(N);
    const h = (n: number) => Math.hypot(this.nx[n] - tx, this.nz[n] - tz);
    g[s] = 0; f[s] = h(s);
    let found = false;
    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
      const u = open[bi]; open[bi] = open[open.length - 1]; open.pop();
      if (closed[u]) continue;
      closed[u] = 1;
      if (u === t) { found = true; break; }
      const relax = (e: Edge) => {
        if (closed[e.to]) return;
        const ng = g[u] + e.cost;
        if (ng < g[e.to]) { g[e.to] = ng; prev[e.to] = u; pe[e.to] = e; f[e.to] = ng + h(e.to); open.push(e.to); }
      };
      if (u < sBase) for (const e of this.adj[u]) relax(e);
      const te = this.tmpEdges[u]; if (te) for (const e of te) relax(e);
    }
    let out: RoutePt[] | null = null;
    if (found) {
      const chain: number[] = [];
      for (let n = t; n >= 0; n = prev[n]) chain.push(n);
      chain.reverse();
      out = [{ x: fx, y: 0.16, z: fz }];
      for (let q = 1; q < chain.length; q++) this.emit(out, chain[q - 1], chain[q], pe[chain[q]]!);
    }
    // drop the temp nodes
    this.nx.length = this.ny.length = this.nz.length = this.adj.length = sBase;
    this.tmpEdges.length = 0;
    return out;
  }

  private emit(out: RoutePt[], a: number, b: number, e: Edge) {
    const add = (x: number, y: number, z: number) => {
      const l = out[out.length - 1];
      if (!l || Math.hypot(x - l.x, z - l.z) > 0.5) out.push({ x, y, z });
    };
    if (e.t === 1) {
      const r = this.roads[e.road], st = e.ib >= e.ia ? 1 : -1;
      for (let i = e.ia; st > 0 ? i < e.ib : i > e.ib; i += 2 * st) add(r.x[i], r.y[i] + 0.1, r.z[i]);
      add(r.x[e.ib], r.y[e.ib] + 0.1, r.z[e.ib]);
      return;
    }
    const x0 = this.nx[a], z0 = this.nz[a], x1 = this.nx[b], z1 = this.nz[b];
    const len = Math.hypot(x1 - x0, z1 - z0), n = e.t === 0 ? 1 : Math.max(1, Math.ceil(len / (e.t === 3 ? 14 : 10)));
    for (let k = 1; k <= n; k++) {
      const u = k / n, x = x0 + (x1 - x0) * u, z = z0 + (z1 - z0) * u;
      let y = 0.16;
      if (e.t === 3) { const ease = Math.min(1, Math.max(0, Math.min((x + 470) / 150, (500 - x) / 150))); y = HIGHWAY_Y * ease * ease * (3 - 2 * ease) + 0.1; void HIGHWAY_Z; }
      else if (e.t === 2 && City.EXTENT + 9.5 < Math.max(Math.abs(x), Math.abs(z))) y = this.city.rural.heightAt(x, z) + 0.15;
      add(x, y, z);
    }
  }
}

/**
 * Nearest rural-road lane centre to (x,z): {x,y,z,yaw,road} for traffic travelling in the direction of increasing point
 * index (right-hand lane; yaw = heading), or null when no rural road lies within its width + 8 m. For missions / UI.
 */
export function ruralLaneNear(x: number, z: number): { x: number; y: number; z: number; yaw: number; road: string } | null {
  const n = inst;
  if (!n || !n.nearest(x, z, 60)) return null;
  const r = n.roads[NR.road], i = NR.idx;
  if (Math.sqrt(NR.d2) > r.width / 2 + 8) return null;
  const tx = r.tx[i], tz = r.tz[i];
  return { x: r.x[i] - tz * r.laneOff, y: r.y[i], z: r.z[i] + tx * r.laneOff, yaw: Math.atan2(tx, tz), road: r.name };
}
