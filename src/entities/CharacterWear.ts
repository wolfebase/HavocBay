import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { IS_MOBILE } from '../core/Tier';
import type { Look, LookKind } from './CharacterModel';

/**
 * CharacterWear - the wardrobe: skirts and long coats, shoulder bags, backpacks, a phone, sun hats. Each piece is a layer inside the ONE merged character
 * mesh (hidden by the same bit mask as hair and jackets), so nobody costs an extra draw call. Also the outfits: what people wear by kind of person.
 * Off switch for wardrobe, stances and walks: ?streetpeople=0. Phones keep the plain version.
 */
export const STREET = (() => { try { return !IS_MOBILE && new URLSearchParams(location.search).get('streetpeople') !== '0'; } catch { return false; } })();
export const WEAR_LAYER = { Skirt: 27, Bag: 28, Pack: 29, Phone: 30, SunHat: 31 } as const;
export const WEAR_SLOT = { skirt: 18, bag: 19, screen: 20 } as const;
const HAT = 11, GLOSS = 12;

export interface Piece { g: THREE.BufferGeometry; slot: number; layer: number }
interface BodyPart { g: THREE.BufferGeometry; slot: number; layer: number }
const S = THREE.MathUtils.smoothstep;

/** Build the extra layers for one level of detail, fitted to the given body parts (bind pose, arms along x). */
export function makeWear(body: BodyPart[], bones: THREE.Bone[], female: boolean, lod: number): Piece[] {
  const out: Piece[] = [], idx = (n: string) => Math.max(0, bones.findIndex((b) => b.name === n)), rest = (n: string) => bones[idx(n)].getWorldPosition(new THREE.Vector3());
  type W = [number, number][];
  /** complete a plain geometry to the attribute set of the merged character mesh */
  const finish = (g0: THREE.BufferGeometry, slot: number, layer: number, w: (p: THREE.Vector3) => W) => {
    const g = new THREE.BufferGeometry(), n = g0.attributes.position.count, si = new Uint16Array(n * 4), sw = new Float32Array(n * 4), p = new THREE.Vector3();
    if (!g0.index) g0.setIndex([...Array(n).keys()]);
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(g0.attributes.position.array), 3)); g.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from(g0.attributes.normal.array), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n * 2), 2));
    for (let i = 0; i < n; i++) { const l = w(p.fromBufferAttribute(g0.attributes.position as THREE.BufferAttribute, i)); let s = 0; for (const x of l) s += x[1]; l.forEach((x, k) => { si[i * 4 + k] = x[0]; sw[i * 4 + k] = x[1] / s; }); }
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4)); g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('aAO', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1)); g.setAttribute('aSlot', new THREE.BufferAttribute(new Float32Array(n).fill(slot), 1)); g.setAttribute('aLayer', new THREE.BufferAttribute(new Float32Array(n).fill(layer), 1));
    g.setIndex(new THREE.BufferAttribute(Uint32Array.from(g0.index!.array), 1)); out.push({ g, slot, layer });
  };
  const only = (b: string) => { const i = idx(b); return (): W => [[i, 1]]; };
  // ---- skirt (also the lower half of a long coat): hugs the hips, then hangs from both thighs
  {
    const pel = idx('pelvis'), tl = idx('thigh_l'), tr = idx('thigh_r'), seg = [36, 18, 9][lod], rows = [9, 5, 3][lod], CZ = -0.03, hip = new Float32Array(seg), waist = new Float32Array(seg);
    const v = new THREE.Vector3();
    for (const b of body) { if (b.slot !== 2 && b.slot !== 5) continue; const p = b.g.attributes.position; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p as THREE.BufferAttribute, i); if (v.y < 0.8 || v.y > 1.02) continue; const into = v.y > 0.945 ? waist : hip; const a = Math.atan2(v.x, v.z - CZ), k = Math.floor(((a / (Math.PI * 2)) + 1) * seg) % seg, r = Math.hypot(v.x, v.z - CZ); for (const o of [0, 1]) into[(k + o) % seg] = Math.max(into[(k + o) % seg], r); } }
    for (const ring of [hip, waist]) for (let r = 0; r < 3; r++) { const h = ring.slice(); for (let i = 0; i < seg; i++) ring[i] = Math.max(h[i] * 0.98, (h[i] * 2 + h[(i + 1) % seg] + h[(i + seg - 1) % seg]) / 4); }
    const pos: number[] = [], ix: number[] = [];
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= seg; i++) {
      const t = j / rows, a = (i / seg) * Math.PI * 2, fold = Math.sin(a * 9) * 0.009 * t * (lod === 2 ? 0 : 1), r = THREE.MathUtils.lerp(Math.min(waist[i % seg] || 0.15, hip[i % seg] || 0.17), hip[i % seg] || 0.17, S(t, 0, 0.26)) + 0.015 + t * 0.03 + fold;
      pos.push(Math.sin(a) * r, 1.0 - t * 0.5, CZ + Math.cos(a) * r * (1 + t * 0.06));
      if (j < rows && i < seg) { const q = j * (seg + 1) + i; ix.push(q, q + seg + 1, q + 1, q + 1, q + seg + 1, q + seg + 2); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(ix); g.computeVertexNormals();
    const nn = g.attributes.normal; for (let j = 0; j <= rows; j++) { const a = j * (seg + 1), b = a + seg; for (const q of [a, b]) nn.setXYZ(q, 0, 0.1, 1); }
    finish(g, WEAR_SLOT.skirt, WEAR_LAYER.Skirt, (p) => { const t = (1 - p.y) / 0.5, k = S(t, 0.02, 0.5) * 0.96, l = S(p.x, -0.13, 0.13); return [[pel, 1 - k], [tl, k * l], [tr, k * (1 - l)]]; });
  }
  // ---- straps: a flat band around the upper body in a tilted plane, laid on whatever is thickest there (shirt or jacket)
  const strap = (n: THREE.Vector3, c: THREE.Vector3, from: number, to: number, width: number, layer: number) => {
    const seg = [40, 18, 8][lod], u = new THREE.Vector3(0, 0, 1).addScaledVector(n, -n.z).normalize(), w = new THREE.Vector3().crossVectors(n, u), rad = new Float32Array(seg + 1), near: ([THREE.BufferGeometry, number] | null)[] = Array(seg + 1).fill(null), p = new THREE.Vector3();
    for (const b of body) { if (b.slot !== 1 && b.slot !== 10 && b.slot !== 17 && b.slot !== 2) continue; const a = b.g.attributes.position; for (let i = 0; i < a.count; i++) { p.fromBufferAttribute(a as THREE.BufferAttribute, i).sub(c); if (Math.abs(p.dot(n)) > (lod ? 0.07 : 0.035)) continue; const x = p.dot(u), y = p.dot(w), r = Math.hypot(x, y); let an = Math.atan2(y, x); if (an < from) an += Math.PI * 2; const k = Math.round(((an - from) / (to - from)) * seg); if (k < 0 || k > seg) continue; if (r > rad[k]) { rad[k] = r; near[k] = [b.g, i]; } } }
    for (let i = 0; i <= seg; i++) if (!near[i]) for (let o = 1; o <= seg && !near[i]; o++) for (const k of [i - o, i + o]) if (near[k]) { near[i] = near[k]; rad[i] = rad[k]; break; }
    if (!near[0]) return;
    for (let r = 0; r < (lod ? 2 : 9); r++) { const h = rad.slice(); for (let i = 1; i < seg; i++) rad[i] = Math.max(h[i] * 0.997, (h[i - 1] + h[i] * 2 + h[i + 1]) / 4); }
    const pos: number[] = [], nor: number[] = [], ix: number[] = [];
    for (let i = 0; i <= seg; i++) { const an = from + ((to - from) * i) / seg, dir = u.clone().multiplyScalar(Math.cos(an)).addScaledVector(w, Math.sin(an)); for (const [o, l] of [[-1, 0.004], [-0.8, 0.011], [0.8, 0.011], [1, 0.004]]) { p.copy(c).addScaledVector(dir, rad[i] + l).addScaledVector(n, (o * width) / 2); pos.push(p.x, p.y - 0.026 * S(p.y, 1.38, 1.5), p.z); nor.push(dir.x + n.x * o * 0.3, dir.y + n.y * o * 0.3, dir.z + n.z * o * 0.3); } if (i < seg) for (let k = 0; k < 3; k++) { const q = i * 4 + k; ix.push(q, q + 4, q + 1, q + 1, q + 4, q + 5); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(ix);
    const B = [idx('pelvis'), idx('spine_01'), idx('spine_02'), idx('spine_03')]; finish(g, WEAR_SLOT.bag, layer, (q) => { const t = THREE.MathUtils.clamp((q.y - 0.95) / 0.11, 0, 3), i = Math.min(2, Math.floor(t)); return [[B[i], 1 - (t - i) + 1e-6], [B[i + 1], t - i]]; }); // follows the spine only: a strap does not stretch with the arm
  };
  const box = (w: number, h: number, d: number, r: number) => { const g = lod === 0 ? new RoundedBoxGeometry(w, h, d, 2, r) : new THREE.BoxGeometry(w, h, d); g.deleteAttribute('uv'); if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]); return g; };
  // ---- shoulder bag: hangs at the left hip, the strap runs over the right shoulder
  {
    const hx = female ? 0.215 : 0.23, bag = box(0.085, 0.2, 0.27, 0.03), flap = box(0.092, 0.095, 0.275, 0.025); flap.translate(0.004, 0.058, 0);
    const p = bag.attributes.position; for (let i = 0; i < p.count; i++) p.setX(i, p.getX(i) * (1 + 0.25 * S(-p.getY(i), -0.05, 0.1)));
    const g = mergeGeometries([bag, flap])!; g.rotateZ(0.05); g.translate(hx + 0.02, 0.9, 0.0); finish(g, WEAR_SLOT.bag, WEAR_LAYER.Bag, only('pelvis'));
    const A = new THREE.Vector3(-0.105, 1.5, 0), B = new THREE.Vector3(hx, 0.99, 0), mid = A.clone().lerp(B, 0.5).setZ(-0.03), dir = B.sub(A).normalize(), n = new THREE.Vector3(-dir.y, dir.x, 0).normalize(); strap(n, mid, -Math.PI, Math.PI, 0.032, WEAR_LAYER.Bag);
  }
  // ---- backpack
  {
    const z = female ? -0.215 : -0.225, main = box(0.29, 0.4, 0.13, 0.05), pocket = box(0.21, 0.17, 0.06, 0.025), top = box(0.07, 0.03, 0.03, 0.01); pocket.translate(0, -0.08, -0.08); top.translate(0, 0.21, 0.03);
    const g = mergeGeometries(lod === 2 ? [main] : [main, pocket, top])!; g.rotateX(0.06); g.translate(0, 1.27, z); const a = idx('spine_03'), b = idx('spine_02'); finish(g, WEAR_SLOT.bag, WEAR_LAYER.Pack, (p) => { const k = S(p.y, 1.1, 1.3); return [[a, 0.15 + 0.85 * k], [b, 0.85 * (1 - k)]]; });
    for (const x of [-0.105, 0.105]) strap(new THREE.Vector3(1, 0, 0), new THREE.Vector3(x, 1.25, -0.03), -2.7, 0.65, 0.045, WEAR_LAYER.Pack);
  }
  // ---- phone in the right hand (bind pose: the hand points along -x, palm down)
  {
    const h = rest('hand_r'), f = rest('middle_01_r'), t = f.clone().lerp(h, -0.35), i = idx('hand_r'), g = box(0.148, 0.009, 0.072, 0.004); g.translate(t.x - 0.02, h.y - 0.036, t.z + 0.004); finish(g, GLOSS, WEAR_LAYER.Phone, () => [[i, 1]]);
    const s = new THREE.PlaneGeometry(0.138, 0.064); s.rotateX(Math.PI / 2); s.translate(t.x - 0.02, h.y - 0.0412, t.z + 0.004); finish(s, WEAR_SLOT.screen, WEAR_LAYER.Phone, () => [[i, 1]]);
  }
  // ---- sun hat, sized by the cap
  {
    const cap = body.find((b) => b.layer === 8); const bb = new THREE.Box3(); if (cap) bb.setFromBufferAttribute(cap.g.attributes.position as THREE.BufferAttribute); else bb.set(new THREE.Vector3(-0.14, 1.7, -0.12), new THREE.Vector3(0.14, 1.82, 0.17));
    const y = bb.min.y + 0.012, top = bb.max.y + 0.02 - y, R = 0.108, pts = [[0.215, -0.022], [0.17, -0.004], [R + 0.012, 0], [R, 0.012], [R * 0.97, top * 0.6], [R * 0.78, top * 0.93], [R * 0.4, top], [0, top * 0.97]].map(([a, b]) => new THREE.Vector2(a, b));
    const g = new THREE.LatheGeometry(pts, [32, 16, 8][lod]); g.deleteAttribute('uv'); g.scale(0.96, 1, 1.14); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const r = Math.hypot(p.getX(i), p.getZ(i)), a = Math.atan2(p.getX(i), p.getZ(i)); if (r > 0.14) p.setY(i, p.getY(i) + Math.cos(a * 2 + 0.4) * 0.014 * (r - 0.13) / 0.08); }
    g.translate(0, y, -0.012); g.computeVertexNormals(); finish(g, HAT, WEAR_LAYER.SunHat, only('Head'));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------------------------------------ outfits
type R = () => number;
const pick = <T,>(a: readonly T[], r: R): T => a[Math.floor(r() * a.length) % a.length];
const SKIN: [number, number][] = [[0xf0dccb, 2], [0xe6c9b0, 3], [0xd6b394, 3], [0xbd9473, 3], [0xa27656, 2.5], [0x805a44, 2], [0x6a4a37, 1.5]];
const TOP = [0xe8e6df, 0xf3f1ea, 0x23262c, 0x15161a, 0x5b6470, 0x8d9299, 0x2c3e57, 0x6e8296, 0x7d8a63, 0x3f5241, 0xb7a58a, 0x8c4a3c, 0xa8563f, 0xc99a4e, 0x6d3140, 0x4d3f5e, 0x2f6f78, 0xb9606c, 0xd9a48f, 0x3a66a0];
const POP = [0xd1443a, 0xe08a2e, 0xf0c94a, 0x2f9c8c, 0x3c7fd0, 0xd4608f, 0x7a5cc0];
const TROUSER = [0x24324a, 0x2f4364, 0x3d5678, 0x1a1c21, 0x1a1c21, 0x3a3c40, 0x8a7a5c, 0xb3a384, 0x4c5240, 0x54443a, 0xcfc8b8, 0x6b6e72];
const COAT = [0xb89a6e, 0x2a2c31, 0x55585e, 0x1f2a3d, 0x6b4a35, 0x8a8578, 0x5c2f36];
const JACKET = [0x3a5478, 0x5c7ca3, 0x1c1d21, 0x4a5240, 0x8a7350, 0x6a3038, 0x55585e, 0x232c3e, 0xc8c2b4];
const LEATHER = [0x5a3a24, 0x1b1a1a, 0x8c6038, 0x3b2a22, 0xa88a62, 0x6e2f2c];
const PACK = [0x23262c, 0x2f4a6d, 0x7a2f2f, 0x4a5a3e, 0xc9862e, 0x5a5f68];
const SHOE = [0xeeeeee, 0xe4e0d6, 0x17171b, 0x17171b, 0x4a3426, 0x6b4a30, 0x8a8a8a, 0x2a3a5a, 0xc9c2b4, 0x7a2f2f];
const SWIM = [0xff7a59, 0x35c1c9, 0xffd23f, 0xf15bb5, 0x7ad37a, 0xf7f3e8, 0x2e6fd0, 0xf2e4c2];

const weighted = (l: [number, number][], r: R) => { let s = 0; for (const x of l) s += x[1]; s *= r(); for (const x of l) if ((s -= x[1]) <= 0) return x[0]; return l[0][0]; };

/** What a passer-by wears. Same kinds as before; the choice of garments, hair and extras is what is new. */
export function streetLook(kind: LookKind, female: boolean, r: R): Look {
  const skin = weighted(SKIN, r), dark = skin <= 0xa27656, old = r() < 0.14;
  const hairColor = old ? pick([0xb9b7b2, 0x8d8d8d, 0xdad8d2], r) : dark ? pick([0x100d0c, 0x15110f, 0x1f1511, 0x2a1b12, r() < 0.12 ? 0xb8863f : 0x15110f], r) : pick([0x15110f, 0x2a1b12, 0x3a2516, 0x4a2f1c, 0x6a4326, 0x8c5a2b, 0xb8863f, 0xd0ad68, 0x8a3a1c], r);
  const styles = female ? ['Hair_Long', 'Hair_Buns', 'Hair_Long', 'Hair_Buns', 'Hair_SimpleParted', 'Hair_BuzzedFemale'] : ['Hair_SimpleParted', 'Hair_Buzzed', 'Hair_SimpleParted', 'Hair_Buzzed', 'Hair_SimpleParted', 'Hair_Long', 'Hair_Buns', null];
  const top = r() < 0.2 ? pick(POP, r) : pick(TOP, r);
  const look: Look = { street: true, skin, hair: pick(styles, r) as string | null, hairColor, top, bottom: pick(TROUSER, r), shoes: pick(SHOE, r), sleeves: r() < 0.6 ? 'short' : 'long', legs: 'long', jacket: null, hat: null, shades: false, volume: r() };
  if (!female && r() < (old ? 0.4 : 0.24)) look.beard = true;
  const cap = (p: number, c: readonly number[] = TOP) => { if (r() < p) { look.hat = 'cap'; look.hatColor = pick(c, r); } };
  const bag = (p: number, pack = 0.4) => { if (r() < p) { look.bag = r() < pack ? 'pack' : 'bag'; look.bagColor = pick(look.bag === 'pack' ? PACK : LEATHER, r); } };
  switch (kind) {
    case 'casual': {
      const q = r();
      if (female && q < 0.24) { look.dress = true; look.skirt = 0.36 + r() * 0.2; look.sleeves = 'short'; look.shoes = pick([0xeeeeee, 0x17171b, 0x8c6038, 0xa83232], r); if (r() < 0.35) look.jacket = pick(JACKET, r); }
      else if (female && q < 0.42) { look.skirt = 0.32 + r() * 0.2; look.bottom = pick([0x24324a, 0x17171b, 0x6a3038, 0xb3a384, 0x4c5240, 0xc99a4e], r); if (r() < 0.4) look.jacket = pick(JACKET, r); }
      else if (q < 0.56) { look.legs = 'shorts'; look.sleeves = 'short'; cap(0.25); look.shades = r() < 0.2; }
      else if (q < 0.68) { look.jacket = pick([0x6b6e74, 0x2c3e57, 0x23262c, 0x6a3038, 0x4a5240, 0xb7a58a], r); look.hood = true; if (r() < 0.4) look.shirt = true; cap(0.15); }          // hoodie
      else if (q < 0.82) { look.jacket = pick(JACKET, r); look.shirt = r() < 0.65; if (r() < 0.18) look.sleeveColor = pick([0xe8e6df, 0x15161a, 0xb7a58a], r); if (r() < 0.15) { look.hat = 'beanie'; look.hatColor = pick(TOP, r); } } // open jacket over a shirt
      else if (q < 0.9) { look.coat = true; look.jacket = pick(COAT, r); look.shirt = true; look.shoes = pick([0x17171b, 0x4a3426], r); if (r() < 0.2) { look.hat = 'beanie'; look.hatColor = pick(TOP, r); } }
      else cap(0.3);
      if (r() < 0.12) look.shades = true;
      bag(0.34); break;
    }
    case 'business': {
      const suit = pick([0x1a1c22, 0x2a2f3a, 0x3b3f48, 0x20283a, 0x5a5148, 0x6b6e74], r);
      look.top = pick([0xf2f2f2, 0xcfe0f3, 0xe8d9d0, 0xdfe5ea], r); look.bottom = suit; look.shoes = pick([0x120f0e, 0x3b2418], r); look.sleeves = 'long';
      const q = r();
      if (q < 0.72) { look.jacket = suit; look.shirt = true; if (!female && r() < 0.6) { look.tie = 'tie'; look.accColor = pick([0x8a2430, 0x26406e, 0x2f5a48, 0x5a3a6a, 0x9a7a3a], r); } }
      else if (q < 0.86) { look.coat = true; look.jacket = pick(COAT, r); look.shirt = true; }
      if (female && r() < 0.5) { look.skirt = 0.42 + r() * 0.08; look.tight = true; if (r() < 0.35) { look.dress = true; look.top = pick([0x1a1c22, 0x6d2430, 0x20283a, 0xc9c0ae], r); } if (look.coat) look.coat = false; }
      look.shades = r() < 0.12; bag(0.5, 0.12); break;
    }
    case 'beach':
      look.top = pick(SWIM, r); look.bottom = pick([0x35c1c9, 0xff7a59, 0x2b3a55, 0xf2e8cf, 0xf15bb5, 0x2f9c8c], r); look.legs = 'shorts'; look.sleeves = 'short'; look.shoes = r() < 0.6 ? null : pick([0xeeeeee, 0x8c6038], r);
      if (female && r() < 0.55) { if (r() < 0.6) look.dress = true; look.skirt = 0.3 + r() * 0.26; }
      look.shades = r() < 0.45;
      if (r() < (female ? 0.34 : 0.14)) { look.hat = 'sun'; look.hatColor = pick([0xe2c88f, 0xd2b272, 0xf2ead6, 0xb98c55], r); } else cap(0.18, SWIM);
      if (r() < 0.3) { look.bag = 'bag'; look.bagColor = pick([0xe2c88f, 0xf2ead6, 0x35c1c9, 0xff7a59], r); } break;
    case 'worker':
      look.top = pick([0xd9742c, 0xcfc63a, 0x3a5a8a, 0x5b6470, 0x8c4a3c], r); look.bottom = pick([0x232d42, 0x5a4632, 0x3a3a3a, 0x4c5240], r); look.shoes = pick([0x3a2a1c, 0x6b4a30], r); look.sleeves = r() < 0.7 ? 'short' : 'long';
      if (r() < 0.6) { look.hat = 'cap'; look.hatColor = 0xe8c32a; } else if (r() < 0.4) { look.hat = 'beanie'; look.hatColor = pick([0x23262c, 0x5b6470, 0xa8563f], r); }
      if (r() < 0.25) look.jacket = pick([0x4a5240, 0x3a5478, 0x8a7350], r); if (r() < 0.15) { look.bag = 'pack'; look.bagColor = pick(PACK, r); } break;
    case 'gang':
      look.grim = true;
      look.top = pick([0x15151a, 0x5a1a1a, 0x1a3a5a, 0x3a3a3a, 0x4a1a5a], r); look.bottom = pick([0x16161a, 0x232d42, 0x3a3a3a, 0x4c5240], r); look.shoes = pick([0xeeeeee, 0x15151a, 0xa83232], r); look.sleeves = 'long';
      if (r() < 0.7) { look.jacket = r() < 0.6 ? look.top : pick([0x1c1d21, 0x3a3a40, 0x6b4a2b], r); if (look.jacket !== look.top || r() < 0.4) look.hood = r() < 0.6; if (r() < 0.4) { look.top = pick([0xe8e6df, 0x8d9299], r); look.shirt = true; } }
      if (r() < 0.5) { look.hat = r() < 0.7 ? 'beanie' : 'cap'; look.hatColor = pick([0x15151a, 0x5a1a1a, 0x3a3a3a], r); } look.shades = r() < 0.3; if (!female && r() < 0.4) look.beard = true; break;
    case 'police': break;
  }
  if (look.hat && look.hat !== 'cap' && look.hat !== 'sun' && !/Buzzed/.test(look.hair ?? '')) look.hair = look.hat === 'beanie' && female ? 'Hair_Long' : null;
  else if (look.hat === 'cap' && !/Buzzed/.test(look.hair ?? '')) look.hair = female && r() < 0.6 ? 'Hair_Buns' : null;
  return look;
}
