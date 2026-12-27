import * as THREE from 'three';
import { MODEL_FIT } from './VehicleModels';
import { KIND_MODEL, NEW_MODELS, type NewModel } from './VehicleModelsNew';
import { IS_MOBILE } from '../core/Tier';
import { CARS as STYLES, type CarStyle } from './HeroCarStyles';
import { TRUCKS } from './HeroTrucks';
import { TRACTORS, buildTractor, tractorCard, tractorWheel } from './HeroTractors';
const CARS: Record<string, CarStyle> = { ...STYLES, ...TRUCKS };

/**
 * HeroCars - the city's cars, modelled in code from original designs (HeroCarStyles.ts): smooth bodywork with real wheel arches, glass house
 * with pillars, lamps with housings and light signatures, grilles, shut lines, mirrors, alloy wheels with tyres, discs and calipers.
 * A template is built once per kind and speaks the same language as the GLB cars (nodes body / wheel-* / lod1 / lod2, materials named by role),
 * so paint, dents, dirt, lamps, wheels and levels of detail (VehicleNew.ts, VehicleDetail.ts) work on it unchanged, at the same draw calls.
 * Sizes come from the car's physics box (MODEL_FIT), so nothing about driving changes. `?herocars=0` = the old models.
 */
type V3 = [number, number, number];
const { abs, cos, exp, hypot, max, min, PI, pow, sign, sin, sqrt } = Math;
const clamp = (v: number, a = 0, b = 1) => min(b, max(a, v)), mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ss = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** monotone cubic through [x, y] points (x rising) */
export function curve(p: [number, number][]) {
  const n = p.length, d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
  for (let i = 0; i < n; i++) m.push(i === 0 ? d[0] : i === n - 1 ? d[n - 2] : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  return (x: number) => {
    if (x <= p[0][0]) return p[0][1]; if (x >= p[n - 1][0]) return p[n - 1][1];
    let i = 0; while (x > p[i + 1][0]) i++;
    const h = p[i + 1][0] - p[i][0], t = (x - p[i][0]) / h, t2 = t * t, t3 = t2 * t;
    return p[i][1] * (2 * t3 - 3 * t2 + 1) + h * m[i] * (t3 - 2 * t2 + t) + p[i + 1][1] * (3 * t2 - 2 * t3) + h * m[i + 1] * (t3 - t2);
  };
}

/** triangles of one material role */
class Buf { p: number[] = []; n: number[] = []; i: number[] = []; }
export class Skin {
  bufs = new Map<string, Buf>();
  constructor(readonly colours: Record<string, number>) {}
  buf(role: string) { let b = this.bufs.get(role); if (!b) this.bufs.set(role, (b = new Buf())); return b; }
  /**
   * A grid of points (rows x cols) as a smooth sheet on the right half (x >= 0) and its mirror image. `out` tells which way is outside.
   * roleAt picks the material of a quad (null = hole). Normals come from the grid itself.
   */
  sheet(g: V3[][], out: (p: V3) => V3, roleAt: (r: number, c: number) => string | null, o: { mirror?: boolean; lift?: number; symRow?: boolean } = {}) {
    const R = g.length, C = g[0].length, N: V3[][] = [];
    const at = (r: number, c: number): V3 => g[clamp(r, 0, R - 1)][clamp(c, 0, C - 1)];
    for (let r = 0; r < R; r++) { N.push([]); for (let c = 0; c < C; c++) {
      let a = at(r - 1, c), b = at(r + 1, c), d = at(r, c - 1), e = at(r, c + 1);
      const p = g[r][c]; // on the centre line the neighbour is the mirror image: no crease down the middle
      if (abs(p[0]) < 1e-4 && o.mirror !== false) { if (c === 0) d = [-e[0], e[1], e[2]]; else if (c === C - 1) e = [-d[0], d[1], d[2]]; if (r === R - 1 && R > 1 && abs(a[0]) > 1e-3) b = [-a[0], a[1], a[2]]; }
      const u: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v: V3 = [e[0] - d[0], e[1] - d[1], e[2] - d[2]];
      let n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]; const w = out(p), l = hypot(...n);
      if (l < 1e-9) n = w; else { const k = (n[0] * w[0] + n[1] * w[1] + n[2] * w[2] < 0 ? -1 : 1) / l; n = [n[0] * k, n[1] * k, n[2] * k]; }
      N[r].push(n);
    } }
    if (o.lift) for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) { const p = g[r][c], n = N[r][c]; g[r][c] = [p[0] + n[0] * o.lift, p[1] + n[1] * o.lift, p[2] + n[2] * o.lift]; }
    for (const m of o.mirror === false ? [1] : [1, -1]) {
      const id = new Map<string, number>();
      const vert = (role: string, r: number, c: number) => { const k = role + r + ',' + c, h = id.get(k); if (h !== undefined) return h; const b = this.buf(role), i = b.p.length / 3, p = g[r][c], n = N[r][c]; b.p.push(p[0] * m, p[1], p[2]); b.n.push(n[0] * m, n[1], n[2]); id.set(k, i); return i; };
      for (let r = 0; r < R - 1; r++) for (let c = 0; c < C - 1; c++) {
        const role = roleAt(r, c); if (!role) continue;
        const q: [number, number][] = [[r, c], [r, c + 1], [r + 1, c + 1], [r + 1, c]];
        for (const t of [[0, 1, 2], [0, 2, 3]]) {
          const [A, B, D] = t.map((k) => g[q[k][0]][q[k][1]]), n = N[q[t[0]][0]][q[t[0]][1]], n2 = N[q[t[2]][0]][q[t[2]][1]];
          const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = D[0] - A[0], vy = D[1] - A[1], vz = D[2] - A[2];
          const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx; if (cx * cx + cy * cy + cz * cz < 1e-14) continue;
          const f = cx * (n[0] + n2[0]) + cy * (n[1] + n2[1]) + cz * (n[2] + n2[2]) > 0 !== (m < 0), ii = t.map((k) => vert(role, q[k][0], q[k][1]));
          this.buf(role).i.push(ii[0], ii[f ? 1 : 2], ii[f ? 2 : 1]);
        }
      }
    }
  }
  /** any ready geometry */
  add(geo: THREE.BufferGeometry, role: string, x = 0, y = 0, z = 0) {
    const b = this.buf(role), o = b.p.length / 3, p = geo.attributes.position, n = geo.attributes.normal, ix = geo.index;
    for (let i = 0; i < p.count; i++) { b.p.push(p.getX(i) + x, p.getY(i) + y, p.getZ(i) + z); b.n.push(n.getX(i), n.getY(i), n.getZ(i)); }
    for (let i = 0; i < (ix ? ix.count : p.count); i++) b.i.push(o + (ix ? ix.getX(i) : i));
    geo.dispose();
  }
  box(w: number, h: number, d: number, x: number, y: number, z: number, role: string, rx = 0, ry = 0) { this.add(new THREE.BoxGeometry(w, h, d).rotateX(rx).rotateY(ry), role, x, y, z); }
  both(w: number, h: number, d: number, x: number, y: number, z: number, role: string, rx = 0, ry = 0) { this.box(w, h, d, x, y, z, role, rx, ry); this.box(w, h, d, -x, y, z, role, rx, -ry); }
  node(name: string) {
    const g = new THREE.Group(); g.name = name;
    for (const [role, b] of this.bufs) {
      if (!b.i.length) continue;
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3)); geo.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3)); geo.setIndex(b.i);
      const m = new THREE.MeshBasicMaterial({ color: this.colours[role] ?? 0x888888 }); m.name = role; // only a role label + colour: VehicleNew.NamedMats picks the real material
      g.add(new THREE.Mesh(geo, m));
    }
    return g;
  }
  get tris() { let t = 0; for (const b of this.bufs.values()) t += b.i.length / 3; return t; }
}

/** colours of the trim roles (sRGB); __gloss, __chrome and lamps get their shine from the detail shader */
const TRIM: Record<string, number> = {
  trim__black: 0x0b0c0e, trim__gloss: 0x08090b, trim__chrome: 0xb9bec6, trim__grey: 0x3a3d43, trim__red: 0xb01218, trim__well: 0x050506, trim__steel: 0x6f747c, trim__sign: 0xf2c230,
  light_head: 0xf4f7ff, light_tail: 0x7a0a0a, tire: 0x26272a, rim: 0x7a7d85, glass: 0x101820, siren_red: 0xc01020, siren_blue: 0x1040c0, trim__amber: 0xd9780a,
};

interface St { x: number; z: number } // station on the plan outline: x 0..1 of the half width, z in metres

export function buildCar(kind: string, S: CarStyle, lod: 0 | 1 | 2) {
  const L = S.len ?? 2 * MODEL_FIT[S.fit].hz * 1.06, Lh = L / 2, W = S.W, R = S.wheel, Ra = R + S.gap, zF = S.zf, zR = -S.zr, wy = R;
  const sk = new Skin({ ...TRIM, ...S.colours }), top0 = curve(S.shoulder), plan = curve(S.plan ?? [[-1, 0.95], [-0.6, 1], [0, 0.965], [0.55, 0.995], [1, 0.95]]);
  const need = [zF, zR].map((a) => [a, max(0, wy + Ra + 0.07 - top0(a / Lh))]), bulge = (z: number) => { let b = 0; for (const [a, k] of need) b += k * exp(-(((z - a) / (Ra * 1.05)) ** 4)); return b; }; // wings rise over the wheels where the bonnet is lower than the arch
  const yS = (z: number) => top0(z / Lh) + bulge(z), sect = curve(S.section ?? [[0, 0.925], [0.2, 0.975], [0.5, 1], [0.8, 0.985], [0.93, 0.955], [1, 0.915]]);
  const sill = (z: number) => S.sill + (z > 0 ? S.lipF * ss(0.78, 1, z / Lh) : S.lipR * ss(0.78, 1, -z / Lh));
  const nose = curve(S.nose), tail = curve(S.tail), tyreX = W / 2 - S.tread + S.tyre * 0.575;
  const halfW = (z: number, y: number) => {
    const h = clamp((y - S.sill) / (yS(z) - S.sill)); let w = (W / 2) * plan(z / Lh) * sect(h);
    for (const a of [zF, zR]) { const d = hypot(z - a, y - wy); w += S.flare * exp(-(((d - Ra) / 0.12) ** 2)) * ss(-0.35, 0.2, (y - wy) / Ra + 0.4); }
    if (S.crease) w -= S.crease * (exp(-(((h - 0.4) / 0.13) ** 2)) * ss(zR + Ra, zR + Ra + 0.25, z) * (1 - ss(zF - Ra - 0.25, zF - Ra, z))); // scalloped doors
    for (const a of [zF, zR]) { const d = (hypot(z - a, y - wy) - Ra) / 0.2; w += max(0, tyreX + 0.012 - w) * exp(-(d ** 4)); } // the wing always reaches over the tyre
    return w;
  };
  /** the lower body skin */
  const body = (s: St, y: number): V3 => {
    const e = abs(s.z) / Lh, k = ss(0.72, 1, e), z = s.z + (s.z > 0 ? -nose(y) : tail(y)) * k;
    return [s.x * halfW(s.z, y), y, z];
  };
  // plan corners start only over the wheel: ahead of it the wing must still cover the tyre (a curve over the whole length left the wheels standing free)
  const nF = 1, nR = -1, corner = (e: number) => (e > 0 ? { z0: S.boxy ? max(zF + Ra * 0.55, Lh - S.boxy) : zF + Ra * 0.55, n: clamp(S.cornerF * 0.55, 2.1, 3.6) } : { z0: S.boxy ? max(-zR + Ra * 0.55, Lh - S.boxy) : -zR + Ra * 0.55, n: clamp(S.cornerR * 0.5, 2.3, 3.6) }), cF = corner(1), cR = corner(-1);
  const zOf = (x: number, e: number) => { const c = e > 0 ? cF : cR; return c.z0 + (Lh - c.z0) * pow(max(0, 1 - pow(x, c.n)), 1 / c.n); }, xOf = (z: number) => { const c = z > 0 ? cF : cR, u = (abs(z) - c.z0) / (Lh - c.z0); return u <= 0 ? 1 : pow(max(0, 1 - pow(min(1, u), c.n)), 1 / c.n); };
  // ---- stations round the right half: nose centre -> side -> tail centre
  const st: St[] = [], fx = lod === 0 ? [0, 0.12, 0.24, 0.36, 0.48, 0.6, 0.7, 0.78, 0.85, 0.905, 0.945, 0.972, 0.988] : lod === 1 ? [0, 0.4, 0.75, 0.93] : [0, 0.8];
  const fF = fx.filter((x) => zOf(x, nF) > zF + Ra + 0.03), fR = fx.filter((x) => zOf(x, nR) > -zR + Ra + 0.03); // the plan curve must not eat into the wheel arches
  for (const x of fF) st.push({ x, z: zOf(x, nF) });
  const zs: number[] = [], nA = lod === 0 ? (IS_MOBILE ? 12 : 20) : lod === 1 ? 6 : 0;
  for (const a of [zF, zR]) for (let i = 0; i <= nA; i++) { if (!nA) break; const c = cos((PI * i) / nA); zs.push(a + Ra * 1.0005 * c); }
  if (nA) for (const a of [zF, zR]) zs.push(a + Ra * 1.012, a - Ra * 1.012); // the arch ends in an upright edge, not in a slope down to the next station
  if (S.bed && nA) zs.push(S.bed.z0 + 0.003, S.bed.z0 - 0.003, S.bed.z1 + 0.003, S.bed.z1 - 0.003);
  const fill = (lod === 0 ? 0.13 : lod === 1 ? 0.45 : 1.2) * max(1, L / 6), zf0 = st[st.length - 1].z, zr0 = -zOf(fR[fR.length - 1], nR);
  zs.sort((a, b) => b - a); const all = [zf0, ...zs.filter((z) => z < zf0 - 0.003 && z > zr0 + 0.003), zr0];
  for (let i = 0; i < all.length - 1; i++) { const n = max(1, Math.round((all[i] - all[i + 1]) / fill)); for (let k = i === 0 ? 1 : 0; k < n; k++) { const z = mix(all[i], all[i + 1], k / n); st.push({ x: xOf(z), z }); } }
  for (const x of [...fR].reverse()) st.push({ x, z: -zOf(x, nR) });
  const C = st.length, archY = (z: number) => { let y = sill(z); if (nA) for (const a of [zF, zR]) { const d = abs(z - a); if (d <= Ra * 1.0006) y = max(y, wy + sqrt(max(0, Ra * Ra - d * d))); } return y; };
  const outw = (p: V3): V3 => [p[0], 0.15, pow(abs(p[2]) / Lh, 5) * sign(p[2]) * 1.2];
  // ---- side, nose and tail skin
  const rows = lod === 0 ? IS_MOBILE ? [0, 0.12, 0.32, 0.56, 0.79, 0.93, 1] : [0, 0.09, 0.2, 0.32, 0.44, 0.56, 0.68, 0.79, 0.88, 0.95, 1] : lod === 1 ? [0, 0.35, 0.8, 1] : [0, 1];
  const side = rows.map((t) => st.map((s) => { const lo = archY(s.z), hi = yS(s.z); return body(s, mix(lo, hi, t)); }));
  const lowRole = S.cladding;
  sk.sheet(side, outw, (r, c) => (lowRole && lod === 0 && r === 0 && abs(st[c].z) < Lh * 0.9 && (S.two || archY(st[c].z) < sill(st[c].z) + 0.01 && archY(st[min(C - 1, c + 1)].z) < sill(st[c].z) + 0.03) ? lowRole : S.two && rows[r] < S.two.h && !(lod === 2) ? S.two.role : S.paintAt?.(st[c].z / Lh, rows[r]) ?? S.paint));
  // ---- top skin: bonnet, shoulder ledge and boot; open where the cabin stands
  const G = S.cabin, gN = G.n ?? 5, base = (t: number) => ({ zf: mix(G.f0, G.f1, t), zr: mix(G.r0, G.r1, t), w: mix(G.w0, G.w1, t) });
  const cabX = (z: number, t: number) => { if (S.bed && lod < 2 && z < S.bed.z0 && z > S.bed.z1) return W / 2 - 0.115; const b = base(t), c = (b.zf + b.zr) / 2, l = (b.zf - b.zr) / 2, q = abs(z - c) / l; return q >= 1 ? 0 : b.w * pow(1 - pow(q, gN), 1 / gN); };
  const crown = curve(S.crown), deckY = (z: number, x: number, xw: number) => { const q = xw > 1e-4 ? min(1, x / xw) : 1, e = ss(0, 0.32, Lh - abs(z)); return yS(z) - bulge(z) * (1 - q * q) + e * (crown(z / Lh) * (1 - pow(q, 2.6)) + (S.hood?.(z / Lh, x, q) ?? 0) * (1 - pow(q, 8))); };
  const dr = lod === 0 ? IS_MOBILE ? [0, 0.12, 0.4, 0.7, 1] : [0, 0.04, 0.12, 0.25, 0.4, 0.55, 0.7, 0.85, 1] : lod === 1 ? [0, 0.3, 1] : [0, 1];
  const deck = dr.map((t) => st.map((s): V3 => { const e = body(s, yS(s.z)), xi = max(0, cabX(e[2], 0) - 0.03), x = mix(e[0], min(xi, e[0]), t); return [x, deckY(s.z, x, e[0]), e[2]]; }));
  sk.sheet(deck, () => [0, 1, 0], (_r, c) => (S.bed && lod === 2 && st[c].z < S.bed.z0 + 0.4 ? 'trim__black' : S.deckAt?.(st[c].z / Lh) ?? S.paint));
  // ---- the glass house
  const cu = lod === 0 ? [0, 0.2, 0.4, 0.58, 0.74, 0.89] : lod === 1 ? [0, 0.6, 0.89] : [0, 0.87]; // share of the half width across the screens
  const zAt = (x: number) => pow(max(0, 1 - pow(x, gN)), 1 / gN), xAt = (q: number) => pow(max(0, 1 - pow(abs(q), gN)), 1 / gN);
  const col: { x: number; q: number; part: string }[] = cu.map((x) => ({ x, q: zAt(x), part: 'screen' }));
  col[col.length - 1].part = 'pillarA';
  const w = S.windows.map((v) => [...v] as [number, number]); w[0][0] = zAt(cu[cu.length - 1]) - 0.11 / (G.f0 - G.r0); // slim front pillar
  // side windows as [from, to] in q (1 front .. -1 rear), pillars between
  const sideQ: [number, string][] = [];
  for (const [i, [a, b]] of w.entries()) { const n = lod === 0 ? 5 : 1; for (let k = 0; k < n; k++) sideQ.push([mix(a, b, k / n), 'side']); sideQ.push([b, i < w.length - 1 ? 'pillarB' : 'pillarC']); }
  for (const [q, part] of sideQ) col.push({ x: xAt(q), q, part });
  if (S.wall !== undefined) { const a = w[w.length - 1][1], b = -zAt(cu[cu.length - 1]) + 0.02, n = lod === 0 ? 8 : 2; for (let k = 1; k < n; k++) { const q = mix(a, b, k / n); col.push({ x: xAt(q), q, part: 'panel' }); } } // closed side wall of a van
  for (const x of [...cu].reverse()) col.push({ x, q: -zAt(x), part: 'rear' });
  const tw = lod === 0 ? [0, 0.12, 0.3, 0.5, 0.7, 0.87, 0.95, 1] : lod === 1 ? [0, 0.12, 0.87, 1] : [0, 0.87, 1], yB = G.y0 ?? yS((G.f0 + G.r0) / 2) - 0.05;
  const roofY = (q: number, x01: number) => G.y1 + G.arch * (1 - q * q) + G.crown * (1 - x01 * x01) - (G.drop ?? 0) * max(0, -q);
  const cab = (t: number, x: number, q: number): V3 => {
    const b = base(t), k = t > 0.87 ? ((t - 0.87) / 0.13) ** 2 * 0.045 : 0, c = (b.zf + b.zr) / 2, l = (b.zf - b.zr) / 2 - k, bow = 0.03 * sin(PI * t);
    const yb = deckY(clamp(c + l * q, G.r0, G.f0), 0, 1) - 0.05; return [x * (b.w - k + bow * 0.6), mix(min(yb, yB + 0.4), roofY(q, abs(x)), t), c + l * q + bow * q];
  };
  if (!S.open) {
    const cg = tw.map((t) => col.map((c) => cab(t, c.x, c.q)));
    const glassy = (r: number, c: number) => { const p = col[c].part, t0 = tw[r]; if (lod !== 2 && (t0 < 0.1 || t0 > 0.86)) return S.roofRole ?? S.paint; if (lod === 2 && t0 > 0.8) return S.roofRole ?? S.paint; if (p === 'panel' || p === 'pillarC') { const b = S.panelAt?.(mix(G.r0, G.f0, (col[c].q + 1) / 2), t0 + 0.01); if (b) return b; if (p === 'panel') return S.paint; } return p === 'screen' || p === 'side' || p === 'rear' && !S.panelVan ? 'glass' : p === 'pillarB' ? 'trim__gloss' : S.pillar ?? S.paint; };
    sk.sheet(cg, (p) => [p[0], 0.3, p[2] - (G.f0 + G.r0) / 2], glassy);
    const roof = (lod === 0 ? [1, 0.93, 0.8, 0.6, 0.35, 0] : lod === 1 ? [1, 0.6, 0] : [1, 0]).map((k) => col.map((c): V3 => { const e = cab(1, c.x, c.q); return [e[0] * k, roofY(c.q, k * c.x), e[2]]; }));
    sk.sheet(roof, () => [0, 1, 0], () => S.roofRole ?? S.paint);
  }
  const tailZ = body({ x: 0, z: -Lh }, S.plateR)[2], noseZ = body({ x: 0, z: Lh }, S.plateF)[2];
  /** a panel lying on the skin: x01 = share of the half width, or (when z is given) metres along the side */
  const skinAt = (end: 1 | -1, x: number, y: number): V3 => { const zl = end > 0 ? zF + Ra + 0.035 : -(zR - Ra - 0.035), n = end > 0 ? nF : nR, q = min(x, xOf(end * zl)); return body({ x: q, z: end * zOf(q, n) }, y); };
  const patch = (end: 1 | -1, x0: number, x1: number, y0: [number, number], y1: [number, number], role: string, lift: number, nx = 6, ny = 2) => {
    const n = lod ? max(1, nx >> 2) : nx > 2 ? Math.round(nx * 1.5) : nx, m = lod ? 1 : y1[0] - y0[0] > 0.05 ? max(3, ny) : 1, g: V3[][] = [];
    for (let r = 0; r <= m; r++) { const v = r / m; g.push([]); for (let c = 0; c <= n; c++) { const t = c / n; g[r].push(skinAt(end, mix(x0, x1, t), mix(mix(y0[0], y0[1], t), mix(y1[0], y1[1], t), v))); } }
    sk.sheet(g, (p) => [p[0] * 0.6, 0, end], () => role, { lift: lift + (lod ? 0.035 : 0.004) });
  };
  const sidePatch = (z0: number, z1: number, y0: number, y1: number, role: string, lift: number, nz = 6, ny = 1, slant = 0) => {
    const g: V3[][] = []; for (let r = 0; r <= ny; r++) { g.push([]); for (let c = 0; c <= nz; c++) { const y = mix(y0, y1, r / ny), z = mix(z0, z1, c / nz) + slant * (r / ny); g[r].push(body({ x: xOf(z), z }, y)); } }
    sk.sheet(g, (p) => [p[0], 0, 0], () => role, { lift });
  };
  const ctx = { sk, patch, sidePatch, body, deckY, yS, xOf, skinAt, cab, W, L, Lh, H: G.y1, zF, zR, R, Ra, lod, tailZ, noseZ, S, halfW, archY, base };
  if (lod < 2) {
    // wheel wells, sills, floor: dark, so nobody looks through the car
    const low = [0, 1].map((k) => st.map((s): V3 => { const y = archY(s.z), p = body(s, y), inA = y > sill(s.z) + 0.01; return k ? [max(0, p[0] - (inA ? 0.34 : 0.16)), p[1] + (inA ? -0.09 : 0.01), p[2] * (inA ? 1 : 0.97)] : p; }));
    sk.sheet(low, (p) => { for (const a of [zF, zR]) if (hypot(p[2] - a, p[1] - wy) < Ra * 1.02) return [0, wy - p[1] - 0.01, a - p[2]]; return [0, -1, 0]; }, (_r, c) => (archY(st[c].z) > sill(st[c].z) + 0.01 || archY(st[min(C - 1, c + 1)].z) > sill(st[min(C - 1, c + 1)].z) + 0.01 ? 'trim__well' : 'trim__black'));
    sk.box(W * 0.56, 0.04, L * 0.9, 0, S.sill + 0.03, 0, 'trim__well'); for (const a of [zF, zR]) { const y = min(wy + Ra - 0.05, yS(a) - 0.12, yS(a + 0.65 * Ra) - 0.12); sk.box(W - 0.72, y - S.sill, 1.3 * Ra, 0, (y + S.sill) / 2, a, 'trim__well'); } // nobody looks through the arches
    sk.box(W * 0.84, 0.04, zF - zR - 2 * Ra, 0, S.sill + 0.03, (zF + zR) / 2, 'trim__well');
  }
  if (lod === 0) {
    // shut lines, handles, fuel flap, mirrors, brake calipers
    const seam = (z0: number, z1: number, y0: number, y1: number, slant = 0) => sidePatch(z0, z0 - 0.009, y0, y1, 'trim__well', 0.006, 1, 12, z1 - z0 + slant);
    for (const d of S.doors) { seam(d[0], d[0] + 0.05, S.sill + 0.09, yS(d[0]) - 0.02); seam(d[1], d[1] - 0.12, S.sill + 0.16, yS(d[1]) - 0.02); sidePatch(d[0], d[1], S.sill + 0.09, S.sill + 0.1, 'trim__well', 0.006, 16); sidePatch(d[1] + 0.2, d[1] + 0.04, yS(d[1]) - 0.135, yS(d[1]) - 0.105, S.handle ?? 'trim__chrome', 0.014, 2); }
    if (S.mirrors !== false) { const mz = G.f0 - 0.42, mx = W * 0.47, my = yS(mz) + 0.1; for (const s of [1, -1]) { sk.add(mirrorShell(), S.mirrorRole ?? S.paint, s * (mx + 0.05), my, mz); sk.add(new THREE.CircleGeometry(1, 12).scale(0.095, 0.05, 1).rotateY(PI), 'trim__chrome', s * (mx + 0.05), my, mz - 0.034); sk.box(0.12, 0.025, 0.05, s * (mx - 0.05), my - 0.05, mz, 'trim__gloss', 0, 0); } }
    for (const a of [zF, zR]) for (const s of [1, -1]) sk.box(0.05, 0.11, 0.17, s * (W * 0.5 - 0.17), wy + 0.02, a - 0.17, S.caliper ?? 'trim__red');
    // window line: a thin gloss trim along the belt
    for (const y of [0.1]) { const g = [0, 1].map((k) => col.filter((c) => c.part !== 'screen' && c.part !== 'rear').map((c) => cab(y + k * 0.028, c.x, c.q))); if (!S.open) sk.sheet(g, (p) => [p[0], 0, 0], () => S.belt ?? 'trim__gloss', { lift: 0.004 }); }
  }
  S.detail?.(ctx);
  return { skin: sk, ctx, C };
}
/** mirror housing: a teardrop, flat towards the driver */
function mirrorShell() { const g = new THREE.SphereGeometry(1, 12, 8).scale(0.12, 0.07, 0.085), p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getZ(i) < -0.03) p.setZ(i, -0.03); g.computeVertexNormals(); return g; }
export type CarCtx = ReturnType<typeof buildCar>['ctx'];

// ---------------- wheels ----------------
/** one wheel round its hub, x = outside for the left (+x) side. Tyre with a rounded shoulder and tread, stepped rim barrel, spokes, disc, hub cap. */
function buildWheel(name: string, r: number, wd: number, S: CarStyle, sideSign: number, lod: number) {
  const sk = new Skin({ tire: 0x26272a, rim: S.rim ?? 0x8d9199, rim__dark: 0x1a1b1e, rim__disc: 0x55585e }), seg = lod === 2 ? 9 : lod ? 12 : 26, h = wd / 2, ri = r * (S.rimSize ?? 0.74) * 0.94;
  const lathe = (pts: [number, number][], role: string) => sk.add(new THREE.LatheGeometry(pts.map(([rad, x]) => new THREE.Vector2(rad, x)), seg).rotateZ(-PI / 2), role); // lathe axis y -> x
  if (lod === 2) lathe([[r, -h * 0.9], [r, h * 0.8], [ri, h * 0.86]], 'tire'); // far away: tread and side wall only
  else lathe([[ri, h * 0.86], [ri + (r - ri) * 0.35, h * 1.0], [r * 0.955, h * 0.94], [r, h * 0.66], [r, 0], [r, -h * 0.66], [r * 0.955, -h * 0.94], [ri, -h * 0.9]].reverse() as [number, number][], 'tire');
  if (lod) { sk.add(new THREE.CircleGeometry(ri, seg).rotateY(PI / 2), 'rim', h * 0.8); }
  else {
    lathe([[ri * 1.015, h * 0.9], [ri * 0.95, h * 0.88], [ri * 0.92, h * 0.3], [ri * 0.9, -h * 0.5]], 'rim'); // lip and barrel (seen from outside)
    sk.add(new THREE.CircleGeometry(ri * 0.9, seg).rotateY(PI / 2), 'rim__dark', -h * 0.45);
    sk.add(new THREE.RingGeometry(ri * 0.36, ri * 0.78, seg).rotateY(PI / 2), 'rim__disc', -h * 0.05);
    const n = S.spokes ?? 5, twin = S.twin ?? true;
    for (let i = 0; i < n; i++) for (const o of twin ? [-1, 1] : [0]) {
      const a = (i / n) * PI * 2 + o * (0.62 / n), g = new THREE.BoxGeometry(wd * 0.16, ri * 0.8, ri * (twin ? 0.115 : 0.2)), p = g.attributes.position;
      for (let k = 0; k < p.count; k++) { const out = p.getY(k) > 0; p.setZ(k, p.getZ(k) * (out ? 0.8 : 1.25)); p.setX(k, p.getX(k) + (out ? h * 0.1 : -h * 0.06)); }
      g.computeVertexNormals(); sk.add(g.translate(h * 0.62, ri * 0.54, 0).rotateX(a), 'rim');
    }
    sk.add(new THREE.CylinderGeometry(ri * 0.17, ri * 0.21, wd * 0.2, 12).rotateZ(-PI / 2), 'rim', h * 0.62);
  }
  const g = sk.node(name); if (sideSign < 0) for (const m of g.children as THREE.Mesh[]) m.geometry.rotateY(PI);
  return g;
}

// ---------------- templates ----------------
const ON = (() => { try { return new URLSearchParams(location.search).get('herocars') !== '0'; } catch { return true; } })();
const models = new Map<string, NewModel | null>(), scenes = new Map<string, THREE.Group>();

/** the model card of a hero car (sizes for the interior, plates, wheels), or undefined when this kind has none */
export function heroModelFor(kind: string): NewModel | undefined {
  if (!ON) return undefined;
  let m = models.get(kind); if (m !== undefined) return m ?? undefined;
  const T = TRACTORS[kind]; if (T) { try { m = tractorCard(kind, T) as NewModel; models.set(kind, m); heroScene(kind); } catch (e) { m = null; console.error('[herocars] ' + kind, e); } models.set(kind, m); return m ?? undefined; }
  const S = CARS[kind], old = NEW_MODELS[KIND_MODEL[kind] ?? 'truck']; m = null;
  if (S && old) {
    try {
      const L = S.len ?? 2 * MODEL_FIT[S.fit].hz * 1.06, G = S.cabin, R0 = S.wheel / 1.5, x = S.W / 2 - S.tread; // the fitter draws wheels up to 1.5 x their size (fitNew): ask for exactly S.wheel
      const y0 = curve(S.shoulder)(0) + 0.02, u = -0.5 * R0, zN = L / 2 - curve(S.nose)(S.plateF) + 0.022, zT = -L / 2 + curve(S.tail)(S.plateR) - 0.022; // u: fitNew lifts the body by half the asked wheel radius, so everything sits lower by that
      m = { ...old, url: 'hero:' + kind, len: L, wid: S.W, hgt: G.y1 + G.arch + 0.02, wheel: { fl: [x, R0, S.zf], fr: [-x, R0, S.zf], bl: [x, R0, -S.zr], br: [-x, R0, -S.zr] }, wr: R0, wrr: R0, ww: S.tyre,
        head: [S.W * 0.36, S.headY + u, L / 2 - 0.12], tail: [S.W * 0.36, S.tailY + u, -L / 2 + 0.02], roof: [G.y1 + G.arch + u, (G.f1 + G.r1) / 2], lod: [0, 0, 0],
        plate: { fy: S.plateF + u, fz: zN, ry: S.plateR + u, rz: zT }, cabin: { x: G.w0, y0: y0 + u, y1: (S.open ? 1.25 : G.y1) + u, z0: G.r0 + (S.seatsFrom ?? 0.45), z1: G.f0 - 0.1 }, wind: { lo: [0, y0 + u, G.f0], hi: [0, G.y1 - 0.02 + u, G.f1], x: G.w1 * 0.9 }, hero: S };
      models.set(kind, m); heroScene(kind); // build it now: a failure falls back to the old model
    } catch (e) { m = null; console.error('[herocars] ' + kind, e); }
  }
  models.set(kind, m); return m ?? undefined;
}
/** the template scene of a hero car; geometry is cloned by VehicleNew.mergeNode, so one template serves every car of the kind */
export function heroScene(kind: string): THREE.Object3D {
  let g = scenes.get(kind); if (g && g.children.length >= 7) return g; // body, lod1, lod2 and four wheels
  if (g) console.warn('[herocars] template of ' + kind + ' lost parts, built again; left: ' + g.children.map((o) => o.name).join(' '));
  const T = TRACTORS[kind];
  if (T) {
    const down = -0.5 * (T.rf / 1.5), wheels = [['front-left', T.xf, T.zf, T.rf, T.tf], ['front-right', -T.xf, T.zf, T.rf, T.tf], ['back-left', T.xr, -T.zr, T.rr, T.tr], ['back-right', -T.xr, -T.zr, T.rr, T.tr]] as const, tris: number[] = [];
    const wheel = (name: string, x: number, r: number, w: number, lod: number) => { const k = new Skin({ tire: 0x232426, rim: T.rim, rim__dark: 0x1a1b1e, rim__disc: 0x55585e }); tractorWheel(k, r, w, lod); const n = k.node(name); if (x < 0) for (const m of n.children as THREE.Mesh[]) m.geometry.rotateY(PI); return n; };
    g = new THREE.Group();
    for (const lod of [0, 1, 2] as const) {
      const sk = new Skin({ ...TRIM, ...T.colours }); buildTractor(T, sk, lod); const n = sk.node(['body', 'lod1', 'lod2'][lod]); tris.push(sk.tris);
      if (lod) for (const [, x, z, r, w] of wheels) for (const m of [...wheel('w', x, r, w, lod).children] as THREE.Mesh[]) { m.geometry.translate(x, r, z); n.add(m); }
      for (const m of n.children as THREE.Mesh[]) m.geometry.translate(0, down, 0); g.add(n);
    }
    for (const [n, x, , r, w] of wheels) g.add(wheel('wheel-' + n, x, r / 1.5, w / 1.15, 0)); // the fitter draws wheels 1.5 x their size (see below)
    g.userData.tris = tris; scenes.set(kind, g); return g;
  }
  const S = CARS[kind], lift = 0.5 * (S.wheel / 1.5), up = (o: THREE.Object3D) => { for (const m of o.children as THREE.Mesh[]) m.geometry.translate(0, -lift, 0); return o; }; // fitNew lifts the body by this much
  g = new THREE.Group(); const nm = heroModelFor(kind)!;
  const a = buildCar(kind, S, 0), b = buildCar(kind, S, 1), c = buildCar(kind, S, 2);
  const x = S.W / 2 - S.tread;
  const parked = (sk: THREE.Object3D, lod: number) => { for (const [sx, z] of [[1, S.zf], [-1, S.zf], [1, -S.zr], [-1, -S.zr]]) { const w = buildWheel('w', S.wheel, S.tyre * 1.15, S, sx, lod); for (const m of [...w.children] as THREE.Mesh[]) { m.geometry.translate(sx * x, S.wheel, z); sk.add(m); } } };
  const n1 = b.skin.node('lod1'), n2 = c.skin.node('lod2'); parked(n1, 1); parked(n2, 2);
  g.add(up(a.skin.node('body')), up(n1), up(n2));
  for (const [i, n] of ['wheel-front-left', 'wheel-front-right', 'wheel-back-left', 'wheel-back-right'].entries()) g.add(buildWheel(n, nm.wr, S.tyre, S, i % 2 ? -1 : 1, 0));
  g.userData.tris = [a.skin.tris, b.skin.tris, c.skin.tris];
  scenes.set(kind, g); return g;
}

/** For fleets drawn as instances (HeroTraffic): the whole body at the middle level as ONE vertex-coloured geometry, y = 0 the road, closed dark glass, no wheels; plus where the wheels and lamps sit. */
export function fleetCar(kind: string, paint: number) {
  if (!heroModelFor(kind)) return null;
  const S = CARS[kind], L = S.len ?? 2 * MODEL_FIT[S.fit].hz * 1.06, dark = new THREE.Color(0x0c1319), body = new THREE.Color(paint);
  return { geo: oneMesh(buildCar(kind, S, 1).skin.node('fleet'), (n, c) => (n === 'paint' ? body : n === 'glass' ? dark : c)), len: L, wid: S.W, wheelR: S.wheel, wheelX: S.W / 2 - S.tread, zf: S.zf, zr: -S.zr, headY: S.headY, tailY: S.tailY };
}
/** one wheel for such a fleet: radius 0.36, the outside towards +x */
export function fleetWheel(lod: 0 | 1): THREE.BufferGeometry { return oneMesh(buildWheel('fleet', 0.36, 0.24, CARS.sedan, 1, lod), (_n, c) => c); }
function oneMesh(o: THREE.Object3D, colour: (role: string, own: THREE.Color) => THREE.Color): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [];
  for (const m of o.children as THREE.Mesh[]) {
    const g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry, p = g.attributes.position, n = g.attributes.normal, mat = m.material as THREE.MeshStandardMaterial, c = colour(mat.name, mat.color);
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); col.push(c.r, c.g, c.b); }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}
