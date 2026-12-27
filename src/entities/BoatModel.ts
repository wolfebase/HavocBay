import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildFerryModel } from './FerryModel';
import { buildHeroBoat, heroBoat } from './HeroBoats';

export type BoatKind = 'runabout' | 'jetski' | 'skimmer' | 'tug' | 'fish' | 'dinghy' | 'yacht' | 'ferry';
export interface BoatStyle { kind: BoatKind; hull: number; stripe: number; deck: number; engines: number; }

/** local-frame levels (body origin ~ 0.3 m below the water line): keel, waterline, gunwale base */
export const KEEL = -0.2, WL = 0.3;
export const C = (h: number) => new THREE.Color(h);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();

/** coloured, uv-less, non-indexed copy so every piece merges into one geometry */
export function prep(g: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  let n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  if (!n.attributes.normal) n.computeVertexNormals();
  const cnt = n.attributes.position.count, col = new Float32Array(cnt * 3);
  for (let i = 0; i < cnt; i++) { col[i * 3] = color.r; col[i * 3 + 1] = color.g; col[i * 3 + 2] = color.b; }
  n.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return n;
}

/** lofted hull: stations stern->bow, rows keel->gunwale with per-row colours (rows may duplicate positions for crisp colour breaks) */
export function hullGeometry(len: number, wid: number, free: number, hull: number, stripe: number, deck: number, sheer = 0.38): THREE.BufferGeometry[] {
  const hl = len / 2, hw = wid / 2, N = 18;
  const dark = C(0x1b2330), white = C(hull), st = C(stripe), dk = C(deck);
  const rows: { g: number; f: number; c: THREE.Color }[] = [
    { g: 0, f: 0.0, c: dark }, { g: 0.3, f: 0.5, c: dark }, { g: 0.5, f: 0.8, c: dark }, { g: 0.5, f: 0.8, c: white },
    { g: 0.7, f: 0.9, c: white }, { g: 0.74, f: 0.92, c: st }, { g: 0.84, f: 0.96, c: st }, { g: 0.84, f: 0.96, c: white }, { g: 1, f: 1, c: white },
  ];
  const R = rows.length;
  // grid[side(0=-x,1=+x)][i][j]
  const P: THREE.Vector3[][][] = [[], []];
  for (let s = 0; s < 2; s++) for (let i = 0; i <= N; i++) {
    const t = i / N, z = -hl + t * len;
    const wprof = t < 0.45 ? 1 - 0.04 * (0.45 - t) : Math.max(0.03, Math.pow(Math.cos(((t - 0.45) / 0.55) * Math.PI / 2), 0.62));
    const keel = KEEL + (t > 0.55 ? Math.pow((t - 0.55) / 0.45, 1.5) * 0.75 : 0);
    const gun = WL + free + sheer * t * t;
    const row: THREE.Vector3[] = [];
    for (let j = 0; j < R; j++) {
      const r = rows[j];
      row.push(new THREE.Vector3((s ? 1 : -1) * hw * wprof * r.f * (1 + 0.06 * r.g * t), keel + (gun - keel) * r.g, z));
    }
    P[s].push(row);
  }
  const out: THREE.BufferGeometry[] = [];
  // sides
  for (let s = 0; s < 2; s++) {
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    for (let i = 0; i <= N; i++) for (let j = 0; j < R; j++) { const p = P[s][i][j], c = rows[j].c; pos.push(p.x, p.y, p.z); col.push(c.r, c.g, c.b); }
    for (let i = 0; i < N; i++) for (let j = 0; j < R - 1; j++) {
      const a = i * R + j, b = (i + 1) * R + j, c = (i + 1) * R + j + 1, d = i * R + j + 1;
      if (rows[j].g === rows[j + 1].g && rows[j].f === rows[j + 1].f) continue; // colour-break duplicate row
      if (s === 1) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx); g.computeVertexNormals();
    const ni = g.toNonIndexed(); out.push(ni);
  }
  // keel centre seam is shared (f=0 -> x=0 both sides). transom
  {
    const pos: number[] = [], col: number[] = [];
    for (let j = 0; j < R - 1; j++) {
      if (rows[j].g === rows[j + 1].g && rows[j].f === rows[j + 1].f) continue;
      const l0 = P[0][0][j], r0 = P[1][0][j], l1 = P[0][0][j + 1], r1 = P[1][0][j + 1], c = rows[j].c;
      for (const p of [l0, r1, r0, l0, l1, r1]) { pos.push(p.x, p.y, p.z); col.push(c.r, c.g, c.b); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals(); out.push(g);
  }
  // deck cap (3 cross samples, slight crown)
  {
    const pos: number[] = [], col: number[] = [];
    for (let i = 0; i < N; i++) {
      const L0 = P[0][i][R - 1], R0 = P[1][i][R - 1], L1 = P[0][i + 1][R - 1], R1 = P[1][i + 1][R - 1];
      const dy = -0.1, cy = 0.04;
      const m0 = new THREE.Vector3(0, (L0.y + R0.y) / 2 + dy + cy, L0.z), m1 = new THREE.Vector3(0, (L1.y + R1.y) / 2 + dy + cy, L1.z);
      const l0 = L0.clone().setY(L0.y + dy), r0 = R0.clone().setY(R0.y + dy), l1 = L1.clone().setY(L1.y + dy), r1 = R1.clone().setY(R1.y + dy);
      for (const p of [l0, m0, m1, l0, m1, l1, m0, r0, r1, m0, r1, m1]) { pos.push(p.x, p.y, p.z); col.push(dk.r, dk.g, dk.b); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    // computeVertexNormals on non-indexed = flat; force upward-facing normals
    const nn = g.attributes.normal as THREE.BufferAttribute;
    for (let i = 0; i < nn.count; i++) if (nn.getY(i) < 0) nn.setXYZ(i, -nn.getX(i), -nn.getY(i), -nn.getZ(i));
    out.push(g);
  }
  return out;
}

export interface BoatModel { group: THREE.Group; hull: THREE.Mesh; props: THREE.Mesh; glass: THREE.Mesh; }

/** Procedural boat: lofted V hull + fittings merged into one hull mesh, one fittings mesh, one glass mesh (3 draw calls). Origin = body origin, +Z bow. */
export function buildBoatModel(style: BoatStyle, len: number, wid: number): BoatModel {
  if (style.kind === 'ferry') return buildFerryModel(style, len, wid);
  if (heroBoat(style.kind)) try { return buildHeroBoat(style, len, wid); } catch (e) { console.error('[heroboats]', e); }
  const hl = len / 2, hw = wid / 2;
  const free = style.kind === 'tug' ? 0.95 : style.kind === 'dinghy' ? 0.5 : style.kind === 'jetski' ? 0.36 : style.kind === 'yacht' ? 1.0 : 0.72;
  const parts = hullGeometry(len, wid, free, style.hull, style.stripe, style.deck);
  const hullG = mergeGeometries(parts.map((p) => { const n = p.index ? p.toNonIndexed() : p; if (!n.attributes.normal) n.computeVertexNormals(); n.deleteAttribute('uv'); return n; }))!;
  const fit: THREE.BufferGeometry[] = [], gl: THREE.BufferGeometry[] = [];
  const DECK = WL + free - 0.1 + 0.04;
  const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, color: number, rx = 0, ry = 0, rz = 0, to: THREE.BufferGeometry[] = fit) => {
    _q.setFromEuler(_e.set(rx, ry, rz)); _m.compose(new THREE.Vector3(x, y, z), _q, new THREE.Vector3(1, 1, 1));
    to.push(prep(g.clone().applyMatrix4(_m), C(color)));
  };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  const cyl = (r0: number, r1: number, h: number, s = 10) => new THREE.CylinderGeometry(r0, r1, h, s);
  const chrome = 0xd8dde2, black = 0x15181c, seat = 0x20252c;
  // rails along the gunwale
  const rails = (z0: number, z1: number) => {
    for (const s of [-1, 1]) {
      const x = s * hw * 0.9;
      add(cyl(0.025, 0.025, z1 - z0, 6), x, DECK + 0.42, (z0 + z1) / 2, chrome, Math.PI / 2);
      for (let z = z0; z <= z1 + 0.01; z += (z1 - z0) / 3) add(cyl(0.022, 0.022, 0.42, 6), x, DECK + 0.21, z, chrome);
    }
  };
  const outboard = (x: number, size: number) => {
    add(box(0.42 * size, 0.55 * size, 0.7 * size), x, DECK + 0.1, -hl - 0.12, 0x2c333b);
    add(box(0.38 * size, 0.1, 0.62 * size), x, DECK + 0.4 * size + 0.1, -hl - 0.12, style.stripe);
    add(cyl(0.07 * size, 0.09 * size, 0.9 * size, 8), x, WL - 0.35, -hl - 0.35, 0x39424b);
    add(box(0.05, 0.3 * size, 0.34 * size), x, WL - 0.75, -hl - 0.36, 0x39424b);
    add(cyl(0.16 * size, 0.16 * size, 0.05, 10), x, WL - 0.72, -hl - 0.45, 0x8a949c, Math.PI / 2);
    add(box(0.12, 0.3, 0.3), x, DECK - 0.05, -hl + 0.06, 0x2c333b);
  };
  const seatAt = (x: number, z: number, w = 0.5) => { add(box(w, 0.2, 0.5), x, DECK + 0.25, z, seat); add(box(w, 0.5, 0.1), x, DECK + 0.5, z - 0.28, seat, -0.15); };
  const windscreen = (z: number, wd: number) => {
    add(box(wd, 0.04, 0.06), 0, DECK + 0.95, z - 0.2, chrome);
    for (const s of [-1, 1]) add(box(0.04, 0.75, 0.04), s * wd / 2, DECK + 0.58, z, chrome, -0.5);
    add(box(wd, 0.6, 0.02), 0, DECK + 0.6, z - 0.1, 0x7fb4d2, -0.5, 0, 0, gl);
  };
  switch (style.kind) {
    case 'runabout': {
      add(box(hw * 1.1, 0.5, 0.7), 0, DECK + 0.25, len * 0.08, 0xe8ecef); // console
      add(cyl(0.2, 0.2, 0.06, 12), 0, DECK + 0.62, len * 0.08 - 0.2, black, -0.6);
      windscreen(len * 0.1 + 0.4, hw * 1.55);
      seatAt(-hw * 0.38, -len * 0.08); seatAt(hw * 0.38, -len * 0.08);
      add(box(hw * 1.5, 0.28, 0.6), 0, DECK + 0.14, -len * 0.33, seat); // aft bench
      add(box(hw * 1.5, 0.45, 0.1), 0, DECK + 0.4, -len * 0.33 - 0.3, seat, -0.1);
      add(box(hw * 0.9, 0.22, len * 0.12), 0, DECK + 0.1, len * 0.3, style.deck); // bow pad
      rails(len * 0.22, len * 0.42);
      if (style.engines >= 2) { outboard(-hw * 0.45, 1); outboard(hw * 0.45, 1); } else outboard(0, 1.1);
      break;
    }
    case 'jetski': {
      add(box(0.34, 0.2, len * 0.34), 0, DECK + 0.2, -len * 0.14, seat); // long saddle
      add(box(0.3, 0.18, 0.3), 0, DECK + 0.3, -len * 0.33, seat);
      add(box(hw * 1.5, 0.3, len * 0.26), 0, DECK + 0.12, len * 0.2, style.hull); // front cowl
      add(box(hw * 1.2, 0.08, len * 0.2), 0, DECK + 0.3, len * 0.22, style.stripe);
      add(box(0.06, 0.4, 0.06), 0, DECK + 0.45, len * 0.06, chrome, -0.5);
      add(box(0.62, 0.04, 0.04), 0, DECK + 0.62, len * 0.02, black);
      add(box(0.3, 0.14, 0.12), 0, DECK + 0.62, len * 0.07, 0x2c333b);
      for (const s of [-1, 1]) add(box(0.14, 0.04, len * 0.3), s * hw * 0.95, DECK - 0.02, -len * 0.18, black); // foot boards
      add(cyl(0.12, 0.14, 0.25, 10), 0, WL - 0.1, -hl - 0.02, 0x39424b, Math.PI / 2); // jet nozzle
      add(box(0.3, 0.08, 0.5), 0, DECK + 0.08, -hl * 0.9, style.stripe);
      windscreen(len * 0.12, hw * 0.9);
      break;
    }
    case 'skimmer': {
      add(box(0.36, 0.25, 1.1), 0, DECK + 0.22, -hl * 0.2, seat);
      add(box(hw * 0.9, 0.12, 0.5), 0, DECK + 0.1, len * 0.15, style.stripe);
      add(box(0.08, 0.5, 0.08), 0, DECK + 0.4, len * 0.12, chrome, -0.4);
      add(box(0.7, 0.05, 0.05), 0, DECK + 0.63, len * 0.1, black);
      add(box(0.5, 0.2, 0.3), 0, DECK + 0.3, len * 0.2, style.hull);
      add(cyl(0.18, 0.2, 0.2, 12), 0, DECK + 0.1, -hl + 0.2, 0x2c333b, Math.PI / 2);
      windscreen(len * 0.2, hw * 0.9);
      break;
    }
    case 'tug': {
      add(box(wid * 0.74, 1.5, len * 0.34), 0, DECK + 0.75, len * 0.02, style.hull);
      add(box(wid * 0.78, 0.1, len * 0.38), 0, DECK + 1.55, len * 0.02, style.stripe);
      for (const s of [-1, 1]) { add(box(0.02, 0.5, len * 0.24), s * wid * 0.375, DECK + 1.0, len * 0.02, 0x7fb4d2, 0, 0, 0, gl); }
      add(box(wid * 0.6, 0.5, 0.02), 0, DECK + 1.0, len * 0.19 + 0.02, 0x7fb4d2, 0, 0, 0, gl);
      add(cyl(0.35, 0.4, 1.3, 12), 0, DECK + 2.3, -len * 0.05, 0x23272c);
      add(cyl(0.36, 0.36, 0.2, 12), 0, DECK + 2.9, -len * 0.05, style.stripe);
      add(box(wid * 0.5, 0.5, 0.5), 0, DECK + 1.9, len * 0.1, style.hull);
      for (let i = -2; i <= 2; i++) add(cyl(0.26, 0.26, 0.4, 10), (i * 0.3 * wid) / 2, WL + 0.1, hl + 0.05, 0x14161a, 0, 0, Math.PI / 2);
      rails(-len * 0.4, -len * 0.18); rails(len * 0.24, len * 0.44);
      break;
    }
    case 'fish': {
      add(box(wid * 0.62, 1.15, len * 0.26), 0, DECK + 0.58, len * 0.12, style.hull);
      add(box(wid * 0.7, 0.08, len * 0.3), 0, DECK + 1.2, len * 0.12, style.stripe);
      add(box(wid * 0.5, 0.45, 0.02), 0, DECK + 0.8, len * 0.25 + 0.02, 0x7fb4d2, 0, 0, 0, gl);
      for (const s of [-1, 1]) add(box(0.02, 0.45, len * 0.16), s * wid * 0.31, DECK + 0.8, len * 0.12, 0x7fb4d2, 0, 0, 0, gl);
      for (const s of [-1, 1]) add(cyl(0.03, 0.03, 1.3, 6), s * hw * 0.88, DECK + 0.9, -len * 0.3, chrome, -0.9);
      add(box(wid * 0.5, 0.28, 0.5), 0, DECK + 0.14, -len * 0.3, seat);
      rails(-len * 0.4, -len * 0.05); rails(len * 0.3, len * 0.44);
      outboard(0, 1);
      break;
    }
    case 'yacht': {
      add(box(wid * 0.78, 1.25, len * 0.4), 0, DECK + 0.62, -len * 0.04, style.hull);
      add(box(wid * 0.82, 0.08, len * 0.43), 0, DECK + 1.28, -len * 0.04, style.stripe);
      for (const s of [-1, 1]) add(box(0.02, 0.5, len * 0.32), s * wid * 0.39, DECK + 0.8, -len * 0.04, 0x7fb4d2, 0, 0, 0, gl);
      add(box(wid * 0.7, 0.5, 0.02), 0, DECK + 0.8, len * 0.17, 0x7fb4d2, -0.3, 0, 0, gl);
      add(box(wid * 0.6, 0.85, len * 0.2), 0, DECK + 1.75, -len * 0.08, style.hull);
      add(box(wid * 0.66, 0.07, len * 0.23), 0, DECK + 2.2, -len * 0.08, style.stripe);
      for (const s of [-1, 1]) add(box(0.02, 0.4, len * 0.16), s * wid * 0.3, DECK + 1.8, -len * 0.08, 0x7fb4d2, 0, 0, 0, gl);
      add(cyl(0.05, 0.05, 2.0, 6), 0, DECK + 3.2, -len * 0.08, chrome);
      add(box(0.7, 0.08, 0.3), 0, DECK + 2.7, -len * 0.08, 0x2c333b);
      add(box(wid * 0.6, 0.12, len * 0.12), 0, DECK + 0.08, len * 0.3, style.deck); // bow sun pad
      add(box(wid * 0.8, 0.1, 1.2), 0, DECK + 0.02, -hl - 0.4, style.deck); // swim platform
      rails(len * 0.18, len * 0.44); rails(-len * 0.44, -len * 0.26);
      break;
    }
    case 'dinghy': {
      for (const z of [-0.5, 0.3]) add(box(wid * 0.8, 0.07, 0.35), 0, DECK + 0.05, z, 0x8a5a34);
      add(box(wid * 0.5, 0.12, 0.4), 0, DECK + 0.04, hl * 0.6, 0x8a5a34);
      outboard(0, 0.6);
      break;
    }
  }
  // hull + fittings in ONE mesh (+ glass): 2 draw calls per boat
  const fitG = mergeGeometries(fit)!;
  const hullAll = mergeGeometries([hullG, fitG].map((g) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'color') n.deleteAttribute(k); return n; }));
  const hullMesh = new THREE.Mesh(hullAll ?? hullG, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0.15, side: THREE.DoubleSide }));
  const props = hullMesh;
  const glass = new THREE.Mesh(gl.length ? mergeGeometries(gl)! : new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.42, side: THREE.DoubleSide }));
  for (const m of [hullMesh, glass]) { m.castShadow = true; m.receiveShadow = true; }
  glass.castShadow = false;
  const group = new THREE.Group();
  group.add(hullMesh);
  if (gl.length) group.add(glass);
  return { group, hull: hullMesh, props, glass };
}
