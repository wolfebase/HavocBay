import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * NO FLOORS OVER THE STREET. Many activities bring one big ground slab, and where it reaches over a city street the asphalt, the lane lines and
 * the crossings vanished under a grey, green or purple sheet (measured with tools/qa/examples/lane-sheets.mjs: 35 features, 60 to 4,000 m2 each).
 * This cuts exactly that part away: triangles lower than 0.35 m, between the kerbs. Once per mesh, right after its feature is built and before
 * it is drawn; nothing per frame. Walls, props, rings, pavement and block floors stay. A feature that was moved off the street needs no entry any
 * more (an entry then does nothing). `?sweep=0` = off.
 */
const SHEETS = new Set(`forklift-duel-yard shadow-driver-theft escape-room-heist strip-it-in-order handbrake-derby circus-kit driving-skill-tutor reverse-checkpoint-race
tow-hook-heist shipyard-fittings-heist wheel-theft-run tennis-club-kit air-hockey bumper-bowling domino-sign crab-races-track bounce-yard-kit pothole-plunge supply-drop-race
lift-mechanic-ladder mirror-park gate-memory-run modshop-tyres-armour sweeper-depot@0,0 drift-kings-canyon-run seagull-pie-fight airwork-pad taxi-meter-turf skid-paint-salt
school-run-kit@-1,0 portal-swap-kit tow-night-yard@-1,-1`.split(/\s+/));
const ON = new URLSearchParams(globalThis.location?.search ?? '').get('sweep') !== '0';
const PITCH = 82, KERB = 9, EDGE = 501, TOP = 0.35;

/** corner of a polygon: weights of the three corners of its triangle, and its place in the world */
type P = [number, number, number, number, number];
/** the part of a convex polygon where axis (3 = x, 4 = z) is below (side -1) or above (side 1) `at` */
function half(poly: P[], axis: 3 | 4, at: number, side: 1 | -1): P[] {
  const out: P[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], da = (a[axis] - at) * side, db = (b[axis] - at) * side;
    if (da >= 0) out.push(a);
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) { const t = da / (da - db); out.push(a.map((v, k) => v + (b[k] - v) * t) as P); }
  }
  return out.length > 2 ? out : [];
}
/** what is left of the polygons outside the streets of one direction */
function offStreets(polys: P[][], axis: 3 | 4): P[][] {
  const other = axis === 3 ? 4 : 3, out: P[][] = [];
  for (let poly of polys) {
    const lo = Math.min(...poly.map((p) => p[axis])), hi = Math.max(...poly.map((p) => p[axis]));
    if (poly.every((p) => Math.abs(p[other]) > EDGE)) { out.push(poly); continue; }
    for (let k = Math.max(-6, Math.ceil((lo - KERB) / PITCH)); k <= 6 && k * PITCH - KERB < hi && poly.length; k++) {
      const below = half(poly, axis, k * PITCH - KERB, -1); if (below.length) out.push(below);
      poly = half(poly, axis, k * PITCH + KERB, 1);
    }
    if (poly.length) out.push(poly);
  }
  return out;
}

/** cuts the low parts of `geo` that lie between the kerbs; returns the square metres taken out (0 = geometry untouched) */
export function sweepGeometry(geo: THREE.BufferGeometry, world: THREE.Matrix4): number {
  const pos = geo.getAttribute('position'); if (!pos) return 0;
  const ix = geo.index, n = ix ? ix.count : pos.count, e = world.elements, names = Object.keys(geo.attributes), src = names.map((k) => geo.getAttribute(k));
  if (Object.keys(geo.morphAttributes).length) return 0;
  const W = [0, 0, 0].map(() => [0, 0, 0]), id = [0, 0, 0], out: number[][] = names.map(() => []); let gone = 0;
  const put = (w: ArrayLike<number>) => { for (let a = 0; a < src.length; a++) for (let c = 0; c < src[a].itemSize; c++) out[a].push(src[a].getComponent(id[0], c) * w[0] + src[a].getComponent(id[1], c) * w[1] + src[a].getComponent(id[2], c) * w[2]); };
  const area = (p: P[]) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[3] * b[4] - b[3] * a[4]; } return Math.abs(s) / 2; };
  const full = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let i = 0; i + 2 < n; i += 3) {
    let low = true;
    for (let k = 0; k < 3; k++) {
      const j = id[k] = ix ? ix.getX(i + k) : i + k, x = pos.getX(j), y = pos.getY(j), z = pos.getZ(j), w = W[k];
      w[0] = e[0] * x + e[4] * y + e[8] * z + e[12]; w[1] = e[1] * x + e[5] * y + e[9] * z + e[13]; w[2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      if (w[1] > TOP || w[1] < -0.6) low = false;
    }
    if (!low) { for (const w of full) put(w); continue; }
    const tri = W.map((w, k) => [k === 0 ? 1 : 0, k === 1 ? 1 : 0, k === 2 ? 1 : 0, w[0], w[2]] as P), left = offStreets(offStreets([tri], 3), 4);
    if (left.length === 1 && left[0].length === 3 && left[0].every((p, k) => p === tri[k])) { for (const w of full) put(w); continue; }
    gone += area(tri) - left.reduce((s, p) => s + area(p), 0);
    for (const p of left) for (let k = 1; k + 1 < p.length; k++) { put(p[0]); put(p[k]); put(p[k + 1]); }
  }
  if (gone < 1) return 0;
  geo.setIndex(null); geo.clearGroups();
  names.forEach((k, a) => geo.setAttribute(k, new THREE.BufferAttribute(new Float32Array(out[a]), src[a].itemSize))); // getComponent has undone any normalisation
  geo.setDrawRange(0, Infinity);
  geo.computeBoundingBox(); geo.computeBoundingSphere();
  return gone;
}

export class StreetSweep implements System {
  private known = new WeakSet<THREE.Object3D>(); private n = -1; private m2: Record<string, number> = {};
  constructor(private game: Game) { (game as any).streetSweep = this; }
  update() {
    if (!ON) return;
    const ch = this.game.gfx.scene.children; if (ch.length === this.n) return; this.n = ch.length;
    for (let i = 0; i < ch.length; i++) if (!this.known.has(ch[i])) { this.known.add(ch[i]); this.look(ch[i], SHEETS.has(ch[i].name)); }
  }
  private look(o: THREE.Object3D, mine: boolean) {
    if (/^(prop-|shared-inst)/.test(o.name)) return; // PropKit: one geometry for the whole city, never cut it
    mine ||= SHEETS.has(o.name);
    const m = o as THREE.Mesh;
    if (mine && m.isMesh && !Array.isArray(m.material) && !(m as any).isInstancedMesh && !(m as any).isSkinnedMesh && m.geometry && !m.geometry.userData.swept && m.geometry.getAttribute('position')?.count < 200000) {
      m.updateWorldMatrix(true, false); m.geometry.userData.swept = true;
      const a = sweepGeometry(m.geometry, m.matrixWorld); if (a) this.m2[o.name || o.parent?.name || '?'] = Math.round((this.m2[o.name || o.parent?.name || '?'] ?? 0) + a);
    }
    for (const c of o.children) this.look(c, mine);
  }
  debug() { return { active: ON, visible: false, sheets: Object.keys(this.m2).length, m2: this.m2 }; }
}
