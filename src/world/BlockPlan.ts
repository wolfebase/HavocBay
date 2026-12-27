import { BLOCK, SIDEWALK, PITCH, EXTENT, SLAB, districtAt, fixedBlockKind, type District, type Rng, type BlockKind } from './Layout';
import { STYLE, FLOOR_H } from './Facade';

/** One extruded building volume. y0 = base height (SLAB for ground parts). */
export interface Part {
  x: number; z: number; w: number; d: number; h: number; y0: number;
  style: number; color: number; seed: number; shop: boolean; round: boolean;
  /** 0 flat roof (parapet), 1 gable, 2 hip */
  roof: 0 | 1 | 2; roofH: number; roofColor: number;
  /** true when nothing sits on top of this part (gets rooftop clutter) */
  top: boolean; dk: District['key'];
}
/** A street-facing ground-floor face (for awnings, signs). nx/nz = outward normal. */
export interface Frontage { x: number; z: number; nx: number; nz: number; len: number; h: number; part: number; dk: District['key']; }
export interface Lot { kind: BlockKind; bi: number; bj: number; cx: number; cz: number; dist: District; }
export interface HouseLot { x: number; z: number; w: number; d: number; fx: number; fz: number; }

export interface Plan { parts: Part[]; frontages: Frontage[]; lots: Lot[]; houses: HouseLot[]; }

const L = BLOCK / 2 - SIDEWALK; // 27.5 half lot
const GLASS_TINTS = [0x4a7a9a, 0x3f7f78, 0x8a6a40, 0x9aa6b0, 0x2a3a4a, 0x5a8aa8, 0x6a5a48];
const GOLD_TINTS = [0xb08a50, 0xa0607a, 0x9a7040, 0x6a4a8a];
const BRICK_TINTS = [0xa85f48, 0xc08a62, 0x7e7a78, 0xc9a98c, 0x8a4a3c]; // red, ochre, charcoal, cream, oxblood
const CONC_TINTS = [0x9a8f80, 0xb8aea0, 0x7c8288, 0xcabda4, 0xa89a88];
const IND_TINTS = [0x8a4a32, 0x3f6a6f, 0x9a9a92, 0x6a7a4a, 0xb0a080, 0x2f4f7f, 0x7a2a22];
const ROOF_TILE = [0xa8502e, 0x8a3a24, 0x5a5f66, 0x3f4a5a, 0x9a6a4a, 0x6a6a6a];

const pick = <T>(R: Rng, a: readonly T[]) => a[Math.floor(R() * a.length)];

export function planCity(R: Rng, half: number): Plan {
  const plan: Plan = { parts: [], frontages: [], lots: [], houses: [] };
  for (let bi = -half; bi < half; bi++) {
    for (let bj = -half; bj < half; bj++) {
      const cx = (bi + 0.5) * PITCH, cz = (bj + 0.5) * PITCH;
      const dist = districtAt(cx, cz);
      let kind: BlockKind = fixedBlockKind(bi, bj) ?? 'build';
      if (kind === 'build') {
        const r = R();
        if (dist.key === 'docks' && r < 0.3) kind = 'yard';
        else if (dist.key === 'downtown' && r < 0.08) kind = 'plaza';
        else if (r < (dist.key === 'downtown' ? 0.04 : dist.key === 'suburbs' ? 0.12 : 0.09)) kind = 'park';
      }
      plan.lots.push({ kind, bi, bj, cx, cz, dist });
      if (kind !== 'build') continue;
      const P = new Planner(plan, R, cx, cz, dist);
      switch (dist.key) {
        case 'downtown': P.downtown(); break;
        case 'midtown': P.midtown(); break;
        case 'neon': P.neon(); break;
        case 'docks': P.docks(); break;
        case 'suburbs': P.suburbs(); break;
        case 'beach': P.beach(bj === half - 1); break;
      }
    }
  }
  return plan;
}

class Planner {
  centre: number;
  constructor(private plan: Plan, private R: Rng, private cx: number, private cz: number, private dist: District) {
    this.centre = 1 - Math.min(1, Math.hypot(cx, cz) / (EXTENT * 0.55));
  }

  private floors(style: number, h: number) { const f = FLOOR_H[style]; return Math.max(f, Math.round(h / f) * f) + 0.6; }

  add(o: Partial<Part> & { x: number; z: number; w: number; d: number; h: number; style: number }): number {
    const R = this.R;
    const p: Part = {
      y0: SLAB, color: 0xffffff, seed: R(), shop: false, round: false, roof: 0, roofH: 0, roofColor: pick(R, ROOF_TILE), top: true, dk: this.dist.key,
      ...o,
    };
    if (o.color === undefined) p.color = this.colorFor(p.style);
    const idx = this.plan.parts.push(p) - 1;
    // mark parts below as covered
    for (const q of this.plan.parts) {
      if (q === p || q.y0 + q.h > p.y0 + 0.5 || q.y0 + q.h < p.y0 - 0.5) continue;
      if (Math.abs(q.x - p.x) < q.w / 2 && Math.abs(q.z - p.z) < q.d / 2) q.top = false;
    }
    if (p.y0 < 1) {
      const lx = this.cx, lz = this.cz;
      const faces: [number, number, number, number, number][] = [
        [p.x - p.w / 2, p.z, -1, 0, p.d], [p.x + p.w / 2, p.z, 1, 0, p.d], [p.x, p.z - p.d / 2, 0, -1, p.w], [p.x, p.z + p.d / 2, 0, 1, p.w],
      ];
      for (const [fx, fz, nx, nz, len] of faces) {
        const edge = nx !== 0 ? Math.abs(Math.abs(fx - lx) - L) : Math.abs(Math.abs(fz - lz) - L);
        const outward = nx !== 0 ? Math.sign(fx - lx) === nx : Math.sign(fz - lz) === nz;
        if (edge < 2.5 && outward && len > 6) this.plan.frontages.push({ x: fx, z: fz, nx, nz, len, h: p.h, part: idx, dk: p.dk });
      }
    }
    return idx;
  }

  colorFor(style: number): number {
    const R = this.R;
    switch (style) {
      case STYLE.GLASS: return this.dist.key === 'neon' ? pick(R, GOLD_TINTS) : pick(R, GLASS_TINTS);
      case STYLE.BRICK: return pick(R, BRICK_TINTS);
      case STYLE.BRUTAL: case STYLE.OFFICE: return pick(R, CONC_TINTS);
      case STYLE.INDUSTRIAL: return pick(R, IND_TINTS);
      default: return pick(R, this.dist.palette);
    }
  }

  /** Tower with optional setbacks; returns top part index. */
  tower(x: number, z: number, w: number, d: number, y0: number, h: number, style: number, round = false) {
    const R = this.R;
    let tiers = h > 70 && !round ? 1 + Math.floor(R() * 2.4) : 0;
    let cy = y0, cw = w, cd = d, left = h;
    const color = this.colorFor(style);
    while (true) {
      const th = tiers > 0 ? this.floors(style, left * (0.55 + R() * 0.25)) : left;
      this.add({ x, z, w: cw, d: cd, h: th, y0: cy, style, round, color, shop: cy < 1 });
      cy += th; left -= th;
      if (tiers-- <= 0 || left < 12) break;
      cw *= 0.72 + R() * 0.12; cd *= 0.72 + R() * 0.12;
    }
  }

  downtown() {
    const R = this.R, { cx, cz } = this;
    const v = R();
    const H = () => this.floors(STYLE.GLASS, 55 + (this.dist.maxH - 55) * Math.pow(R(), 1.3) * (0.45 + 0.55 * this.centre));
    const styleT = () => (R() < 0.68 ? STYLE.GLASS : R() < 0.6 ? STYLE.OFFICE : STYLE.BRUTAL);
    if (v < 0.42) {
      const ph = this.floors(STYLE.OFFICE, 9 + R() * 9);
      const ps = R() < 0.5 ? STYLE.OFFICE : STYLE.BRUTAL;
      this.add({ x: cx, z: cz, w: L * 2 - 1, d: L * 2 - 1, h: ph, style: ps, shop: true });
      const tw = 24 + R() * 14, td = 24 + R() * 14;
      this.tower(cx + (R() - 0.5) * (L * 2 - tw - 6), cz + (R() - 0.5) * (L * 2 - td - 6), tw, td, SLAB + ph, H(), styleT());
    } else if (v < 0.66) {
      const alongX = R() < 0.5;
      for (const s of [-1, 1]) {
        const w = alongX ? L - 2 : L * 2 - 2 - R() * 8, d = alongX ? L * 2 - 2 - R() * 8 : L - 2;
        const x = cx + (alongX ? s * (L / 2 + 0.5) : 0), z = cz + (alongX ? 0 : s * (L / 2 + 0.5));
        this.tower(x, z, w, d, SLAB, s < 0 ? H() : H() * (0.6 + R() * 0.3), styleT());
      }
    } else if (v < 0.8) {
      const ph = this.floors(STYLE.OFFICE, 8 + R() * 6);
      this.add({ x: cx, z: cz, w: L * 2 - 1, d: L * 2 - 1, h: ph, style: STYLE.OFFICE, shop: true });
      const dia = 28 + R() * 12;
      this.tower(cx, cz, dia, dia, SLAB + ph, H(), STYLE.GLASS, true);
    } else {
      // L-shape along two streets + low pavilion
      const sx = R() < 0.5 ? -1 : 1, sz = R() < 0.5 ? -1 : 1;
      const t = 20 + R() * 6;
      const st = styleT(), h1 = H(), h2 = h1 * (0.55 + R() * 0.3);
      this.add({ x: cx + sx * (L - t / 2), z: cz, w: t, d: L * 2, h: h1, style: st, shop: true });
      this.add({ x: cx - sx * t / 2, z: cz + sz * (L - t / 2), w: L * 2 - t, d: t, h: h2, style: st, shop: true });
      this.add({ x: cx - sx * (t / 2 - 2), z: cz - sz * (t / 2 - 2), w: 14, d: 14, h: 6.6, style: STYLE.GLASS });
    }
  }

  /** Subdivide the lot into a grid of flush street-front buildings. */
  private grid(nx: number, nz: number, fn: (x: number, z: number, w: number, d: number, edge: boolean) => void) {
    const R = this.R, { cx, cz } = this;
    // random split positions
    const splits = (n: number) => { const s = [-L]; for (let i = 1; i < n; i++) s.push(-L + (2 * L * i) / n + (R() - 0.5) * (2 * L / n) * 0.4); s.push(L); return s; };
    const xs = splits(nx), zs = splits(nz);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const gx0 = i === 0 ? 0 : 1 + R() * 1.5, gx1 = i === nx - 1 ? 0 : 1 + R() * 1.5;
      const gz0 = j === 0 ? 0 : 1 + R() * 1.5, gz1 = j === nz - 1 ? 0 : 1 + R() * 1.5;
      const x0 = xs[i] + gx0, x1 = xs[i + 1] - gx1, z0 = zs[j] + gz0, z1 = zs[j + 1] - gz1;
      const edge = i === 0 || j === 0 || i === nx - 1 || j === nz - 1;
      fn(cx + (x0 + x1) / 2, cz + (z0 + z1) / 2, x1 - x0, z1 - z0, edge);
    }
  }

  midtown() {
    const R = this.R;
    this.grid(2 + Math.floor(R() * 2), 2 + Math.floor(R() * 2), (x, z, w, d, edge) => {
      if (R() > this.dist.density) return;
      const r = R();
      const style = r < 0.42 ? STYLE.BRICK : r < 0.72 ? STYLE.OFFICE : r < 0.82 ? STYLE.GLASS : r < 0.93 ? STYLE.BRUTAL : STYLE.DECO;
      const hMax = style === STYLE.BRICK ? 30 : this.dist.maxH;
      const h = this.floors(style, this.dist.minH + (hMax - this.dist.minH) * Math.pow(R(), 1.6) * (0.6 + 0.4 * this.centre));
      if (h > 40 && R() < 0.5) this.tower(x, z, w, d, SLAB, h, style);
      else this.add({ x, z, w, d, h, style, shop: edge && R() < 0.85 });
    });
  }

  neon() {
    const R = this.R, { cx, cz } = this;
    if (R() < 0.45) {
      // casino: wide low podium + hotel tower
      const ph = this.floors(STYLE.CASINO, 13 + R() * 8);
      this.add({ x: cx, z: cz, w: L * 2 - 1, d: L * 2 - 1, h: ph, style: STYLE.CASINO });
      const tw = 22 + R() * 10, td = 18 + R() * 10;
      const th = this.floors(STYLE.GLASS, 40 + R() * 50);
      this.tower(cx + (R() - 0.5) * 12, cz + (R() - 0.5) * 12, tw, td, SLAB + ph, th, R() < 0.6 ? STYLE.GLASS : STYLE.DECO);
    } else {
      this.grid(2 + Math.floor(R() * 2), 2, (x, z, w, d, edge) => {
        const r = R();
        const style = r < 0.45 ? STYLE.CASINO : r < 0.7 ? STYLE.DECO : r < 0.85 ? STYLE.BRICK : STYLE.OFFICE;
        this.add({ x, z, w, d, h: this.floors(style, 10 + Math.pow(R(), 1.5) * 26), style, shop: edge && style !== STYLE.CASINO });
      });
    }
  }

  docks() {
    const R = this.R;
    const alongX = R() < 0.5;
    this.grid(alongX ? 1 : 2, alongX ? 2 : 1, (x, z, w, d) => {
      const r = R();
      if (r < 0.62) {
        const h = 7 + R() * 6;
        const roofH = R() < 0.6 ? 2.5 + R() * 2 : 0;
        this.add({ x, z, w: w - 2, d: d - 2, h, style: STYLE.INDUSTRIAL, roof: roofH > 0 ? 1 : 0, roofH, roofColor: pick(R, [0x5a5f66, 0x7a3a2a, 0x3f5a6a, 0x8a8a84]) });
      } else {
        this.add({ x, z, w: w - 2, d: d - 2, h: this.floors(STYLE.BRICK, 12 + R() * 10), style: STYLE.BRICK, shop: false });
      }
    });
  }

  suburbs() {
    const R = this.R, { cx, cz } = this;
    // 3 x 3 parcels around a shared back garden; houses face their nearest street
    const n = 3, cell = (2 * L) / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i === 1 && j === 1) continue;
      if (R() > 0.9) continue;
      const px = cx - L + cell * (i + 0.5), pz = cz - L + cell * (j + 0.5);
      // front direction: towards the closest lot edge
      const fx = i === 0 ? -1 : i === n - 1 ? 1 : 0, fz = fx !== 0 ? 0 : j === 0 ? -1 : 1;
      const w = 9 + R() * 3.5, d = 8 + R() * 3;
      const set = 4.5 + R() * 1.5; // front lawn depth
      const hx = px + (fx !== 0 ? fx * (cell / 2 - set - w / 2) : (R() - 0.5) * 2);
      const hz = pz + (fz !== 0 ? fz * (cell / 2 - set - d / 2) : (R() - 0.5) * 2);
      const two = R() < 0.4;
      const h = two ? 6.4 : 3.4;
      const roof: 1 | 2 = R() < 0.55 ? 1 : 2;
      this.add({ x: hx, z: hz, w, d, h, style: STYLE.HOUSE, roof, roofH: 2.2 + R() * 1.4 });
      this.plan.houses.push({ x: px, z: pz, w: cell, d: cell, fx, fz });
    }
  }

  beach(front: boolean) {
    const R = this.R;
    this.grid(front ? 2 : 2 + Math.floor(R() * 2), 2, (x, z, w, d, edge) => {
      if (R() > this.dist.density) return;
      const r = R();
      const style = r < 0.62 ? STYLE.DECO : r < 0.8 ? STYLE.GLASS : STYLE.OFFICE;
      const h = this.floors(style, this.dist.minH + (this.dist.maxH - this.dist.minH) * Math.pow(R(), front ? 0.8 : 1.6));
      if (style === STYLE.DECO && h > 18 && R() < 0.7) {
        // stepped art-deco hotel
        const h1 = this.floors(style, h * 0.65);
        const color = this.colorFor(style);
        this.add({ x, z, w, d, h: h1, style, color, shop: edge });
        this.add({ x, z, w: w * 0.7, d: d * 0.7, h: this.floors(style, h - h1), y0: SLAB + h1, style, color });
      } else this.add({ x, z, w, d, h, style, shop: edge && R() < 0.8 });
    });
  }
}
