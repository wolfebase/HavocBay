import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hullGeometry, prep, C, type BoatModel, type BoatStyle } from './BoatModel';

const WL = 0.3; // = BoatModel WL (not imported: module cycle)

/**
 * "FORTUNA STAR" — the Isla Fortuna car/passenger ferry. 4 draw calls:
 *   hull   opaque: navy hull + white band, flat car deck with lane markings / chocks, bulwarks, benches, fenders, ramp hinge arms
 *   sup    superstructure (saloon, wheelhouse, funnel, mast, rails, lifeboats, name boards) - textured, fades while you stand on deck
 *   glass  saloon + wheelhouse windows (emissive at night)
 *   lights nav lights (red port / green starboard / white mast + stern)
 * Origin = body origin, +Z bow, +X port. Car deck is flat at DECK (local y).
 */
export const FERRY_FREE = 1.3;
export const FERRY_DECK = WL + FERRY_FREE - 0.06;
/** aft saloon block (the only solid thing on the main deck, matches the collider) */
export const ferryLayout = (len: number, wid: number) => ({ z0: -len * 0.47, z1: -len * 0.1, hw: wid * 0.37, h: 2.45 });

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();

function nameTexture(): THREE.CanvasTexture {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 64;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, 512, 64);
  g.fillStyle = '#fff'; g.fillRect(500, 0, 12, 64); // solid white strip = "plain colour" uv target
  g.font = 'bold 44px sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'center';
  (g as any).letterSpacing = '5px';
  g.fillText('FORTUNA STAR', 248, 34);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export function buildFerryModel(style: BoatStyle, len: number, wid: number): BoatModel {
  const hl = len / 2, hw = wid / 2, DECK = FERRY_DECK, GUN = WL + FERRY_FREE;
  const A: THREE.BufferGeometry[] = [], B: THREE.BufferGeometry[] = [], G: THREE.BufferGeometry[] = [], L: THREE.BufferGeometry[] = [];
  A.push(...hullGeometry(len, wid, FERRY_FREE, style.hull, style.stripe, style.deck, 0).map((g) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; }));
  const prepB = (g: THREE.BufferGeometry, c: THREE.Color) => { const n = prep(g, c); const k = n.attributes.position.count, uv = new Float32Array(k * 2); for (let i = 0; i < k; i++) { uv[i * 2] = 0.99; uv[i * 2 + 1] = 0.5; } n.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); return n; };
  const put = (to: THREE.BufferGeometry[], g: THREE.BufferGeometry, x: number, y: number, z: number, col: number, rx = 0, ry = 0, rz = 0) => {
    _q.setFromEuler(_e.set(rx, ry, rz)); _m.compose(new THREE.Vector3(x, y, z), _q, new THREE.Vector3(1, 1, 1));
    const c = C(col), gg = g.clone().applyMatrix4(_m);
    to.push(to === B ? prepB(gg, c) : prep(gg, c));
  };
  const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);
  const cyl = (r0: number, r1: number, h: number, s = 10) => new THREE.CylinderGeometry(r0, r1, h, s);
  const a = (g: THREE.BufferGeometry, x: number, y: number, z: number, col: number, rx = 0, ry = 0, rz = 0) => put(A, g, x, y, z, col, rx, ry, rz);
  const b = (g: THREE.BufferGeometry, x: number, y: number, z: number, col: number, rx = 0, ry = 0, rz = 0) => put(B, g, x, y, z, col, rx, ry, rz);
  const gl = (g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => put(G, g, x, y, z, 0x1b2c3a, rx, ry, rz);
  const WHITE = 0xf2f4f6, GREY = 0x8a9096, CHROME = 0xd8dde2, ORANGE = 0xf26a1b, TEAL = style.stripe, NAVY = style.hull;

  // hull half-width at z for a given height fraction (matches hullGeometry's loft) + gunwale line
  const hwAt = (z: number, f = 1, g = 1) => { const t = Math.min(1, Math.max(0, (z + hl) / len)); const wp = t < 0.45 ? 1 - 0.04 * (0.45 - t) : Math.max(0.03, Math.pow(Math.max(0, Math.cos(((t - 0.45) / 0.55) * Math.PI / 2)), 0.62)); return hw * wp * f * (1 + 0.06 * g * t); };
  const sheerAt = (z: number) => { const t = (z + hl) / len; return 0.55 * t * t; };

  // ---- bulwarks (sheer line rises to the bow) + top rail
  const SEG = 14, zA = -hl + 0.3, zB = hl - 0.5;
  for (const s of [-1, 1]) for (let i = 0; i < SEG; i++) {
    const z0 = zA + ((zB - zA) * i) / SEG, z1 = zA + ((zB - zA) * (i + 1)) / SEG, zc = (z0 + z1) / 2;
    const x0 = hwAt(z0) - 0.08, x1 = hwAt(z1) - 0.08, xc = (x0 + x1) / 2, L2 = Math.hypot(z1 - z0, x1 - x0) + 0.02;
    const ry = Math.atan2(s * (x1 - x0), z1 - z0);
    const h = 0.85 + sheerAt(zc), y = DECK + h / 2 - 0.05;
    a(box(0.09, h, L2), s * xc, y, zc, WHITE, 0, ry, 0);
    a(box(0.13, 0.07, L2), s * xc, DECK + h - 0.03, zc, CHROME, 0, ry, 0);
  }
  // bow bulwark closing + stern rail
  a(box(hwAt(hl - 0.5) * 2, 0.85 + sheerAt(hl), 0.09), 0, DECK + 0.4 + sheerAt(hl) / 2, hl - 0.45, WHITE);
  a(box(wid * 0.98, 0.9, 0.09), 0, DECK + 0.4, -hl + 0.3, WHITE);
  // ---- fenders (black cylinders on the hull side) + hull belt
  for (const s of [-1, 1]) for (const z of [-0.58, -0.21, 0.16, 0.47].map((f) => f * hl)) a(cyl(0.16, 0.16, 0.8, 8), s * (hwAt(z, 0.93, 0.6) + 0.1), WL + 0.55, z, 0x15181c);
  // ---- car deck markings
  const stripe = (x: number, z0: number, z1: number, w: number, col: number) => a(box(w, 0.012, z1 - z0), x, DECK + 0.012, (z0 + z1) / 2, col);
  const lz0 = ferryLayout(len, wid).z1 + 0.6, lz1 = hl - 1.2;
  for (const s of [-1, 1]) stripe(s * 1.25, lz0, lz1, 0.1, 0xf2c230);
  for (let z = lz0 + 0.5; z < lz1 - 0.5; z += 1.6) stripe(0, z, z + 0.8, 0.08, 0xf2f4f6);
  stripe(0, lz1 - 0.15, lz1, 2.5, 0xf2f4f6);
  for (let z = lz0 + 1.2; z < lz1 - 1; z += 3.2) for (const s of [-1, 1]) {
    a(box(0.16, 0.13, 0.5), s * 0.95, DECK + 0.07, z, 0x1a1c1f); // wheel chocks
    a(cyl(0.06, 0.06, 0.04, 8), s * 1.95, DECK + 0.03, z + 0.4, 0xc0c6cc); // tie-down rings
  }
  // ---- benches along the car-deck sides (against the bulwark)
  for (const s of [-1, 1]) for (const z of [lz0 + 1.2, lz0 + 3.4]) {
    const x = s * (hwAt(z) - 0.5);
    a(box(0.45, 0.07, 1.4), x, DECK + 0.45, z, 0x8a5a34); a(box(0.07, 0.45, 0.07), x, DECK + 0.22, z - 0.6, 0x2a2d31); a(box(0.07, 0.45, 0.07), x, DECK + 0.22, z + 0.6, 0x2a2d31);
    a(box(0.06, 0.4, 1.4), x + s * 0.23 * -1, DECK + 0.72, z, 0x8a5a34, 0, 0, s * 0.1);
  }
  // ---- bow ramp hinge: posts + hydraulic arms (the ramp plank itself is separate, see IslandMarine)
  for (const s of [-1, 1]) {
    const x = s * (hwAt(hl - 0.6) - 0.35);
    a(box(0.2, 0.9, 0.25), x, DECK + 0.4, hl - 0.7, 0x4a4f55);
    a(cyl(0.07, 0.07, 1.5, 8), x, DECK + 0.95, hl - 1.2, 0x2a2d31, 0.9);
    a(cyl(0.04, 0.04, 1.1, 8), x, DECK + 1.45, hl - 0.7, CHROME, 0.9);
  }
  a(box(hwAt(hl - 0.6) * 1.9, 0.08, 0.35), 0, DECK + 0.02, hl - 0.6, 0x4a4f55); // hinge plate

  // ---- aft saloon (main level)
  const S = ferryLayout(len, wid), zc = (S.z0 + S.z1) / 2, sl = S.z1 - S.z0;
  b(box(S.hw * 2, S.h, sl), 0, DECK + S.h / 2, zc, WHITE);
  b(box(S.hw * 2 + 0.3, 0.12, sl + 0.3), 0, DECK + S.h + 0.06, zc, 0xdfe3e6);                 // roof slab
  b(box(S.hw * 2 + 0.02, 0.14, sl + 0.02), 0, DECK + 0.07, zc, TEAL);                       // teal base band
  const nWin = 6;
  for (const s of [-1, 1]) for (let i = 0; i < nWin; i++) {
    const z = S.z0 + 0.9 + ((sl - 1.8) * i) / (nWin - 1);
    gl(box(0.04, 0.8, 0.95), s * (S.hw + 0.01), DECK + 1.4, z);
  }
  for (const x of [-1.3, 1.3]) gl(box(1.5, 0.8, 0.04), x, DECK + 1.4, S.z1 + 0.01);
  for (const s of [-1, 1]) { b(box(0.05, 1.7, 0.85), s * (S.hw + 0.015), DECK + 0.95, S.z1 - 0.55, 0x2f6f86); b(box(0.06, 0.05, 0.22), s * (S.hw + 0.05), DECK + 1.0, S.z1 - 0.2, CHROME); } // doors
  // ---- roof deck: rails, benches, lifeboats, funnel; wheelhouse forward
  const RY = DECK + S.h + 0.12, rw = S.hw + 0.12;
  for (const s of [-1, 1]) {
    b(box(0.04, 0.04, sl + 0.2), s * rw, RY + 1.0, zc, CHROME);
    b(box(0.04, 0.04, sl + 0.2), s * rw, RY + 0.55, zc, CHROME);
    for (let z = S.z0; z <= S.z1 + 0.01; z += sl / 7) b(cyl(0.025, 0.025, 1.0, 6), s * rw, RY + 0.5, z, CHROME);
  }
  b(box(rw * 2, 0.04, 0.04), 0, RY + 1.0, S.z0 - 0.05, CHROME); b(box(rw * 2, 0.04, 0.04), 0, RY + 1.0, S.z1 + 0.05, CHROME);
  for (const z of [S.z0 + 1.0, S.z0 + 2.4]) for (const s of [-1, 1]) { b(box(0.45, 0.07, 1.2), s * (rw - 0.5), RY + 0.45, z, 0xdcd0b8); b(box(0.07, 0.45, 1.2), s * (rw - 0.5), RY + 0.2, z, 0x2a2d31); }
  for (const s of [-1, 1]) for (const z of [S.z0 + 1.2, S.z0 + 3.0]) { b(cyl(0.45, 0.45, 1.5, 10), s * (rw - 0.9), RY + 0.5, z, ORANGE, Math.PI / 2); b(box(1.5, 0.05, 0.9), s * (rw - 0.9), RY + 0.06, z, 0x3a3d41); } // life rafts
  // lifebuoys on the rails
  for (const s of [-1, 1]) for (const z of [S.z1 - 0.4, S.z0 + 0.5]) b(new THREE.TorusGeometry(0.28, 0.08, 6, 12), s * (rw + 0.05), RY + 0.7, z, 0xf2f4f6, 0, Math.PI / 2, 0);
  // funnel with company band
  const fz = S.z0 + 2.2;
  b(cyl(0.62, 0.78, 2.1, 12), 0, RY + 1.2, fz, NAVY); b(cyl(0.635, 0.795, 0.5, 12), 0, RY + 1.35, fz, WHITE); b(cyl(0.64, 0.8, 0.28, 12), 0, RY + 1.35, fz, TEAL); b(cyl(0.62, 0.62, 0.3, 12), 0, RY + 2.3, fz, 0x15181c);
  // wheelhouse: wraparound glass, roof, wings, mast, radar
  const WZ0 = S.z1 - 3.3, WZ1 = S.z1 - 0.3, wzc = (WZ0 + WZ1) / 2, wl = WZ1 - WZ0, whw = S.hw - 0.1, WH = 1.55;
  b(box(whw * 2, 0.45, wl), 0, RY + 0.225, wzc, WHITE);
  for (const s of [-1, 1]) b(box(0.08, WH, wl), s * whw, RY + 0.45 + WH / 2, wzc, WHITE, 0, 0, 0);
  b(box(whw * 2, WH, 0.08), 0, RY + 0.45 + WH / 2, WZ0, WHITE);
  for (const s of [-1, 1]) gl(box(0.03, 0.95, wl - 0.3), s * (whw + 0.02), RY + 1.35, wzc);
  gl(box(whw * 2 - 0.2, 0.95, 0.03), 0, RY + 1.35, WZ1 + 0.02, -0.18); // raked front glass
  gl(box(whw * 2 - 0.2, 0.7, 0.03), 0, RY + 1.35, WZ0 - 0.02);
  for (const s of [-1, 1]) b(box(0.05, 1.1, 0.08), s * (whw - 0.2), RY + 1.35, WZ1 + 0.02, WHITE);
  b(box(whw * 2 + 0.5, 0.12, wl + 0.5), 0, RY + 0.45 + WH + 0.06, wzc, 0xdfe3e6);
  for (const s of [-1, 1]) b(box(0.9, 0.08, 0.8), s * (whw + 0.5), RY + 0.9, wzc + 0.4, GREY); // bridge wings
  const MH = RY + 0.45 + WH + 0.12;
  b(cyl(0.05, 0.07, 3.0, 6), 0, MH + 1.5, wzc - 0.4, CHROME);
  b(box(0.9, 0.06, 0.2), 0, MH + 2.2, wzc - 0.4, 0x2a2d31); b(box(0.5, 0.12, 0.35), 0, MH + 0.2, wzc + 0.7, 0x2a2d31); // yard + radar
  b(box(0.04, 0.04, 1.1), 0, MH + 2.9, wzc - 0.4, CHROME);
  // ---- name boards: strips that follow the hull flare near the bow, plus the transom
  const TX = [0, 0.93];
  for (const s of [-1, 1]) {
    const pos: number[] = [], uv: number[] = [], idx: number[] = [], M = 8, z0 = 0.3, z1 = hl - 1.8;
    for (let i = 0; i <= M; i++) {
      const z = z0 + ((z1 - z0) * i) / M, t = (z + hl) / len, x = s * (hwAt(z, 0.9, 0.6) + 0.025), gun = WL + FERRY_FREE, keel = -0.2 + (t > 0.55 ? Math.pow((t - 0.55) / 0.45, 1.5) * 0.75 : 0);
      const yc = keel + (gun - keel) * 0.62;
      // port side reads bow-left: u grows toward -z; starboard: u grows toward +z
      const u = s > 0 ? TX[1] - (i / M) * TX[1] : (i / M) * TX[1];
      pos.push(x, yc - 0.26, z, x, yc + 0.26, z); uv.push(u, 0, u, 1);
      if (i < M) { const k = i * 2; if (s > 0) idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); else idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const n = g.toNonIndexed(); const k = n.attributes.position.count, col = new Float32Array(k * 3).fill(1); n.setAttribute('color', new THREE.BufferAttribute(col, 3)); B.push(n);
  }
  { // transom (faces -z): text reads left->right seen from astern
    const w = 3.6, y = WL + 0.55, z = -hl - 0.02, g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([w / 2, y - 0.27, z, -w / 2, y - 0.27, z, w / 2, y + 0.27, z, -w / 2, y + 0.27, z], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, TX[1], 0, 0, 1, TX[1], 1], 2)); g.setIndex([0, 2, 1, 1, 2, 3]); g.computeVertexNormals();
    const n = g.toNonIndexed(); n.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 3).fill(1), 3)); B.push(n);
  }
  // ---- nav lights: port red (+x), starboard green (-x), masthead + stern white
  const lamp = (x: number, y: number, z: number, col: number, r = 0.13) => put(L, new THREE.IcosahedronGeometry(r, 0), x, y, z, col);
  lamp(whw + 0.9, RY + 1.0, wzc + 0.7, 0xff2a1a); lamp(-whw - 0.9, RY + 1.0, wzc + 0.7, 0x20ff50);
  lamp(0, MH + 3.05, wzc - 0.4, 0xffffff, 0.15); lamp(0, MH + 2.1, wzc - 0.4, 0xffffff, 0.1); lamp(0, GUN + 0.7, -hl + 0.2, 0xffffff);
  for (const s of [-1, 1]) lamp(s * (hwAt(hl - 0.8) - 0.1), DECK + 0.95, hl - 0.9, s > 0 ? 0xff2a1a : 0x20ff50, 0.1); // bow lamps

  const mk = (list: THREE.BufferGeometry[]) => mergeGeometries(list, false)!;
  const hullMesh = new THREE.Mesh(mk(A), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.12, side: THREE.DoubleSide }));
  const sup = new THREE.Mesh(mk(B), new THREE.MeshStandardMaterial({ vertexColors: true, map: nameTexture(), roughness: 0.5, metalness: 0.1, transparent: true, alphaTest: 0.02 }));
  const glass = new THREE.Mesh(mk(G), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.08, metalness: 0.35, emissive: 0xffc878, emissiveIntensity: 0, transparent: true, opacity: 0.9, side: THREE.DoubleSide }));
  const lights = new THREE.Mesh(mk(L), new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false }));
  hullMesh.castShadow = true; sup.castShadow = true; glass.castShadow = false; lights.castShadow = false;
  hullMesh.receiveShadow = sup.receiveShadow = true;
  const group = new THREE.Group();
  group.add(hullMesh, sup, glass, lights);
  group.userData.ferry = { sup, glass, lights };
  return { group, hull: hullMesh, props: hullMesh, glass };
}
