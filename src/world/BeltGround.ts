import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { IS_MOBILE } from '../core/Tier';
import { mats } from '../render/Mats';
import { crowd, type Crowd } from '../render/PeopleKit';
import type { InstHandle } from '../render/SharedInst';
import { inst } from '../render/SharedInst';
import { terrainHeight } from './Layout';
import { tree, type TreeKind } from './TreeInst';

/**
 * BeltGround - a small ground of its own for a place outside the city grid: apron, edge, entrance with a name, path to the pavement, lamps, benches, trees, visitors.
 *   this.belt = new BeltGround(game.gfx.scene, { name: 'CIRCUS', x0: .., x1: .., z0: .., z1: .., gate: ['n', -66], path: [[-66, 505.6]], floor: 'boards', edge: 'rope' });
 *   update(), FIRST line: this.belt?.tick(this.game);   dispose(): this.belt?.dispose();
 * It has its own group in the scene, so it stays when the activity is closed and hides itself 450 m away.
 * At most 3 draws (floor, standing parts, night glow); trees and people are shared instances. Phones: floor and sign only. No colliders: a car can always drive out.
 */
export type Side = 'n' | 's' | 'e' | 'w'; // n = the side z0, s = z1, w = x0, e = x1
export interface GroundSpec {
  name: string; x0: number; x1: number; z0: number; z1: number;
  /** the activity's own floor: the apron leaves it out, so that nothing flickers */
  hole?: [number, number, number, number];
  /** side and place (x or z) of the entrance; 5 m wide, or the third number */
  gate: [Side, number, number?];
  /** corner points of the path, from the entrance to the pavement (the entrance itself is added) */
  path: [number, number][];
  floor: 'gravel' | 'paving' | 'boards'; edge: 'hedge' | 'fence' | 'rope';
  trees?: [number, number][]; tree?: TreeKind;
  /** x, z, yaw */
  people?: [number, number, number][];
}

const FLOOR = { gravel: [0xb9ab8e, 0xa89a7e], paving: [0xa8a49a, 0x98948b], boards: [0xa58762, 0x927552] } as const;
const WOOD = 0x6b4a33, GREEN = 0x3f5a47, CREAM = 0xefe4cc, IRON = 0x2c3134, LEAF = 0x46663a, ROPE = 0xc8b48a, WARM = 0xffc27a;
const FONT: Record<string, string> = {
  A: 'ehhvhhh', B: 'uhhuhhu', C: 'ehggghe', D: 'sihhhis', E: 'vgguggv', F: 'vgguggg', G: 'ehgnhhf', H: 'hhhvhhh', I: 'e44444e', J: '72222ic', K: 'hikokih', L: 'ggggggv', M: 'hrllhhh',
  N: 'hhpljhh', O: 'ehhhhhe', P: 'uhhuggg', Q: 'ehhhlid', R: 'uhhukih', S: 'fgge11u', T: 'v444444', U: 'hhhhhhe', V: 'hhhhha4', W: 'hhhllla', X: 'hha4ahh', Y: 'hhha444', Z: 'v1248gv',
};
const _c = new THREE.Color();
let floorMat: THREE.Material | null = null;

function paint(g: THREE.BufferGeometry, color: number, k = 1): THREE.BufferGeometry {
  const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose();
  o.deleteAttribute('uv'); _c.setHex(color).multiplyScalar(k);
  const n = o.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) _c.toArray(a, i * 3);
  o.setAttribute('color', new THREE.BufferAttribute(a, 3)); return o;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, c: number, k = 1, ry = 0) => paint(new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y, z), c, k);
const post = (r: number, h: number, x: number, y: number, z: number, c: number) => paint(new THREE.CylinderGeometry(r * 0.85, r, h, 7).translate(x, y + h / 2, z), c);

export class BeltGround {
  readonly root = new THREE.Group();
  readonly meshes: THREE.Mesh[] = [];
  private glow: THREE.Mesh | null = null; private folk: Crowd | null = null; private trees: InstHandle[] = [];
  private flat: THREE.BufferGeometry[] = []; private solid: THREE.BufferGeometry[] = []; private lit: THREE.BufferGeometry[] = [];

  constructor(scene: THREE.Object3D, readonly s: GroundSpec) {
    const owner = this.root; owner.name = 'belt-' + s.name.toLowerCase().replace(/ /g, '-'); scene.add(owner);
    const [side, at, wide = 5] = s.gate, ns = side === 'n' || side === 's', gx = ns ? at : side === 'w' ? s.x0 : s.x1, gz = ns ? (side === 'n' ? s.z0 : s.z1) : at;
    const out: [number, number] = side === 'n' ? [0, -1] : side === 's' ? [0, 1] : side === 'w' ? [-1, 0] : [1, 0];
    this.apron();
    let px = gx, pz = gz; for (const [x, z] of s.path) { this.strip(px, pz, x, z, 3.2); px = x; pz = z; }
    this.sign(gx, gz, out, wide);
    if (!IS_MOBILE) {
      this.edges(side, at, wide);
      for (const k of [-1, 1]) { this.lamp(gx - out[0] * 1.2 + (ns ? k * (wide / 2 + 0.9) : 0), gz - out[1] * 1.2 + (ns ? 0 : k * (wide / 2 + 0.9))); this.bench(gx - out[0] * 1.5 + (ns ? k * (wide / 2 + 3.4) : 0), gz - out[1] * 1.5 + (ns ? 0 : k * (wide / 2 + 3.4)), out); }
      this.pathLamps(gx, gz);
      for (const [i, [x, z]] of (s.trees ?? []).entries()) this.trees.push(inst.add(tree(s.tree ?? 'round'), { x, y: terrainHeight(x, z), z, rotY: i * 2.4, scale: 0.9 + (i % 3) * 0.12, owner }));
      if (s.people?.length) { this.folk = crowd('casual', s.people.length, { owner, act: (i: number) => (i % 3 === 1 ? 'talk' : 'stand') }); s.people.forEach(([x, z, yaw], i) => this.folk!.setAt(i, x, terrainHeight(x, z) + 0.03, z, yaw)); }
    }
    if (!floorMat) { const m = mats.unique({ vertexColors: true, roughness: 0.95, transparent: true, depthWrite: false }); m.polygonOffset = true; m.polygonOffsetFactor = m.polygonOffsetUnits = -4; floorMat = m; }
    this.put(this.flat, floorMat!, 'belt-floor', 3);
    this.put(this.solid, mats.std({ vertexColors: true, roughness: 0.85 }), 'belt-solid', 0);
    this.glow = this.put(this.lit, mats.basic({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), 'belt-glow', 4);
    if (this.glow) { this.glow.receiveShadow = false; this.glow.visible = false; }
  }

  /** every frame, cheap: hides far away; lamps and letters glow from 18:30 to 6:30 */
  tick(game: { gfx: { timeOfDay: number; camera: { position: THREE.Vector3 } } }) {
    const c = game.gfx.camera.position, s = this.s, near = Math.hypot(c.x - (s.x0 + s.x1) / 2, c.z - (s.z0 + s.z1) / 2) < 450, h = game.gfx.timeOfDay, on = h >= 18.5 || h < 6.5;
    if (this.root.visible !== near) this.root.visible = near;
    if (this.glow && this.glow.visible !== on) this.glow.visible = on;
  }

  dispose() {
    for (const m of this.meshes) { m.removeFromParent(); m.geometry.dispose(); }
    for (const t of this.trees) t.remove();
    this.root.removeFromParent(); this.folk?.dispose(); this.folk = null; this.glow = null; this.meshes.length = 0; this.trees.length = 0;
  }

  private put(parts: THREE.BufferGeometry[], mat: THREE.Material, name: string, order: number): THREE.Mesh | null {
    if (!parts.length) return null;
    const geo = mergeGeometries(parts, false); for (const p of parts) p.dispose(); parts.length = 0; if (!geo) return null;
    const m = new THREE.Mesh(geo, mat); m.name = name; m.renderOrder = order; m.receiveShadow = true; m.castShadow = false; m.matrixAutoUpdate = false;
    this.root.add(m); this.meshes.push(m); return m;
  }

  /** one floor tile, laid on the ground */
  private tile(x0: number, x1: number, z0: number, z1: number, seed: number) {
    if (x1 - x0 < 0.05 || z1 - z0 < 0.05) return;
    const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0).rotateX(-Math.PI / 2).translate((x0 + x1) / 2, 0, (z0 + z1) / 2), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, terrainHeight(p.getX(i), p.getZ(i)) + 0.03);
    const f = FLOOR[this.s.floor], h = Math.abs(Math.sin(seed * 12.9898) * 43758.5453) % 1; this.flat.push(paint(g, f[h > 0.5 ? 1 : 0], 0.94 + h * 0.12));
  }
  private rect(x0: number, x1: number, z0: number, z1: number) {
    const sx = this.s.floor === 'boards' ? 1 : 2.5, nx = Math.max(1, Math.round((x1 - x0) / sx)), nz = Math.max(1, Math.round((z1 - z0) / (this.s.floor === 'boards' ? 4 : 2.5)));
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) this.tile(x0 + (x1 - x0) * i / nx, x0 + (x1 - x0) * (i + 1) / nx, z0 + (z1 - z0) * k / nz, z0 + (z1 - z0) * (k + 1) / nz, i * 7 + k * 131 + x0);
  }
  private apron() {
    const { x0, x1, z0, z1, hole: h } = this.s; if (!h) { this.rect(x0, x1, z0, z1); return; }
    if (h[2] > z0) this.rect(x0, x1, z0, h[2]); if (z1 > h[3]) this.rect(x0, x1, h[3], z1);
    if (h[0] > x0) this.rect(x0, h[0], h[2], h[3]); if (x1 > h[1]) this.rect(h[1], x1, h[2], h[3]);
  }
  /** a piece of path; pieces run along x or along z */
  private strip(ax: number, az: number, bx: number, bz: number, w: number) {
    const along = Math.abs(bx - ax) >= Math.abs(bz - az), r = w / 2;
    if (along) this.rect(Math.min(ax, bx) - (bx < ax ? r : -r), Math.max(ax, bx) + (bx > ax ? r : -r), az - r, az + r);
    else this.rect(ax - r, ax + r, Math.min(az, bz), Math.max(az, bz));
  }

  private edges(side: Side, at: number, wide: number) {
    const { x0, x1, z0, z1 } = this.s;
    const run = (sd: Side, a: number, b: number, fixed: number) => { if (sd !== side) { this.edge(sd, a, b, fixed); return; } this.edge(sd, a, at - wide / 2, fixed); this.edge(sd, at + wide / 2, b, fixed); };
    run('n', x0, x1, z0); run('s', x0, x1, z1); run('w', z0, z1, x0); run('e', z0, z1, x1);
  }
  private edge(sd: Side, a: number, b: number, f: number) {
    if (b - a < 0.8) return; const ns = sd === 'n' || sd === 's', n = Math.max(1, Math.round((b - a) / (this.s.edge === 'hedge' ? 2 : 2.6))), step = (b - a) / n;
    for (let i = 0; i <= n; i++) {
      const u = a + step * i, m = u + step / 2, x = ns ? u : f, z = ns ? f : u, mx = ns ? m : f, mz = ns ? f : m, y = terrainHeight(x, z), my = terrainHeight(mx, mz), k = 0.86 + ((i * 37 + Math.round(f)) & 7) * 0.035;
      if (this.s.edge === 'hedge') { if (i < n) { this.solid.push(box(ns ? step + 0.06 : 0.75, 0.62, ns ? 0.75 : step + 0.06, mx, my + 0.31, mz, LEAF, k * 0.8), box(ns ? step - 0.1 : 0.55, 0.2, ns ? 0.55 : step - 0.1, mx, my + 0.71, mz, LEAF, k * 1.15)); } continue; }
      const rope = this.s.edge === 'rope'; this.solid.push(post(rope ? 0.09 : 0.07, rope ? 0.85 : 1.05, x, y, z, WOOD)); if (i === n) continue;
      if (rope) for (const q of [-1, 1]) { const g = new THREE.BoxGeometry(step / 2 + 0.04, 0.05, 0.05).rotateZ(q * 0.13); if (!ns) g.rotateY(-Math.PI / 2); this.solid.push(paint(g.translate(ns ? m + q * step / 4 : f, my + 0.66, ns ? f : m + q * step / 4), ROPE)); }
      else for (const h of [0.5, 0.92]) this.solid.push(box(ns ? step : 0.05, 0.1, ns ? 0.05 : step, mx, my + h, mz, CREAM, 0.9));
    }
  }

  private lamp(x: number, z: number) {
    const y = terrainHeight(x, z), pool = new THREE.CircleGeometry(4, 18).rotateX(-Math.PI / 2).translate(x, y + 0.06, z), g = paint(pool, 0x000000), c = g.attributes.color, p = g.attributes.position;
    for (let i = 0; i < p.count; i++) if (Math.hypot(p.getX(i) - x, p.getZ(i) - z) < 0.5) c.setXYZ(i, 0.34, 0.22, 0.1);
    this.solid.push(post(0.06, 3.1, x, y, z, IRON), post(0.13, 0.25, x, y, z, IRON), paint(new THREE.SphereGeometry(0.2, 8, 6).translate(x, y + 3.25, z), CREAM), paint(new THREE.ConeGeometry(0.28, 0.16, 8).translate(x, y + 3.5, z), IRON));
    this.lit.push(g, paint(new THREE.SphereGeometry(0.23, 8, 6).translate(x, y + 3.25, z), WARM));
  }
  /** one lamp every 16 m of path, 2.2 m beside its middle */
  private pathLamps(gx: number, gz: number) {
    let x = gx, z = gz, left = 14; for (const [bx, bz] of this.s.path) {
      const L = Math.hypot(bx - x, bz - z), ux = (bx - x) / (L || 1), uz = (bz - z) / (L || 1); let d = left;
      for (; d < L - 2; d += 16) this.lamp(x + ux * d - uz * 2.2, z + uz * d + ux * 2.2);
      left = Math.max(3, d - L); x = bx; z = bz;
    }
  }
  private bench(x: number, z: number, out: [number, number]) {
    const y = terrainHeight(x, z), ns = out[0] === 0, a = (l: number, h: number, d: number, dy: number, off: number, c: number) => this.solid.push(box(ns ? l : d, h, ns ? d : l, x + out[0] * off, y + dy, z + out[1] * off, c));
    a(1.7, 0.06, 0.42, 0.45, 0, WOOD); a(1.7, 0.34, 0.05, 0.75, 0.22, WOOD); for (const k of [-0.7, 0.7]) this.solid.push(box(ns ? 0.07 : 0.4, 0.45, ns ? 0.4 : 0.07, x + (ns ? k : 0), y + 0.22, z + (ns ? 0 : k), IRON));
  }

  /** two posts and a board over the entrance (clear height 3.1 m), cream letters on both sides */
  private sign(gx: number, gz: number, out: [number, number], wide: number) {
    const ns = out[0] === 0, y = terrainHeight(gx, gz), t = this.s.name.toUpperCase(), px = Math.min(0.1, (wide - 0.5) / (t.length * 6 - 1)), W = (t.length * 6 - 1) * px;
    for (const k of [-1, 1]) this.solid.push(box(0.22, 4.3, 0.22, gx + (ns ? k * wide / 2 : 0), y + 2.15, gz + (ns ? 0 : k * wide / 2), WOOD));
    this.solid.push(box(ns ? wide + 0.5 : 0.14, 0.95, ns ? 0.14 : wide + 0.5, gx, y + 3.6, gz, GREEN), box(ns ? wide + 0.7 : 0.3, 0.09, ns ? 0.3 : wide + 0.7, gx, y + 4.12, gz, WOOD));
    for (const f of [1, -1]) for (let i = 0; i < t.length; i++) {
      const rows = FONT[t[i]]; if (!rows) continue;
      for (let r = 0; r < 7; r++) for (let c = 0, v = parseInt(rows[r], 32); c < 5; c++) {
        if (!(v >> (4 - c) & 1)) continue; let e = c; while (e < 4 && v >> (3 - e) & 1) e++; // one plate per run of dots
        const u = (i * 6 + (c + e + 1) / 2) * px - W / 2, g = new THREE.PlaneGeometry((e - c + 1) * px, px).translate(u, (3 - r) * px, 0.085).rotateY(Math.atan2(out[0] * f, out[1] * f)).translate(gx, y + 3.6, gz);
        this.lit.push(paint(g.clone(), WARM, 0.8)); this.solid.push(paint(g, CREAM)); c = e;
      }
    }
  }
}
