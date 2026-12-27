import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import { IS_MOBILE } from '../core/Tier';
import { DressKit, sharedDressMaterial } from './DressKit';

/**
 * THE FIRST VIEW. A new player stands at core/Start.ts and looks west down a street of houses and palms. Across the street lies the bare strip
 * between pavement and storm drain; this makes it a small canal promenade: a tall roadside sign with the city's name opposite the first job (the
 * one eye-catcher), flower beds, benches and a string of warm bulbs that lights up at night. Places checked against the trees, lamps and signals
 * the city generator puts there (a broadleaf tree hides the garden corner x 99, z -345 on the other side).
 * One merged mesh on the shared street material: 1 draw (2 with its shadow), nothing per frame, phone and desktop. `?startview=0` = off.
 */
const ON = new URLSearchParams(globalThis.location?.search ?? '').get('startview') !== '0';
/** the sign's foot, its turn, its size and the height of its lower edge */
const WIDE = { x: 106, z: -311.6, face: Math.atan2(38, -26), s: 1, y: 4.9 }; // across the street, turned towards the start corner
// An upright phone sees only 15 degrees to each side, WIDE stands at 29..41. So phones get it smaller and higher in the garden corner straight
// ahead, over the crown of the tree (104.7, -344.5) and right of the palms.
const TALL = { x: 97, z: -344.7, face: Math.PI / 2, s: 0.6, y: 8.4 };
const BEDS = [113, 126, 139], BED_Z = -312.6;                    // 1.9 m behind the pavement
const NAVY = 0x14273a, CORAL = 0xe0563f, CREAM = 0xfff0d2, GOLD = 0xffb03c, STEEL = 0xcfc8ba, STONE = 0xb9ad9b, WOOD = 0x8a5c38, LEAF = [0x3f6b34, 0x4f7d3c, 0x35592e];
const BLOOM = [0xd8447c, 0xf0705a, 0xf4a63a, 0xe85a9a];

/** strokes [x0, y0, x1, y1] in a letter box 1 wide and 1 high */
const GLYPH: Record<string, number[][]> = {
  H: [[0, 0, 0, 1], [1, 0, 1, 1], [0, 0.5, 1, 0.5]],
  A: [[0, 0, 0.5, 1], [0.5, 1, 1, 0], [0.22, 0.36, 0.78, 0.36]],
  V: [[0, 1, 0.5, 0], [0.5, 0, 1, 1]],
  O: [[0.3, 0, 0.7, 0], [0.7, 0, 1, 0.28], [1, 0.28, 1, 0.72], [1, 0.72, 0.7, 1], [0.7, 1, 0.3, 1], [0.3, 1, 0, 0.72], [0, 0.72, 0, 0.28], [0, 0.28, 0.3, 0]],
  C: [[1, 0.2, 0.7, 0], [0.7, 0, 0.3, 0], [0.3, 0, 0, 0.28], [0, 0.28, 0, 0.72], [0, 0.72, 0.3, 1], [0.3, 1, 0.7, 1], [0.7, 1, 1, 0.8]],
  B: [[0, 0, 0, 1], [0, 1, 0.7, 1], [0.7, 1, 0.92, 0.76], [0.92, 0.76, 0.7, 0.53], [0, 0.53, 0.7, 0.53], [0.7, 0.53, 1, 0.27], [1, 0.27, 0.7, 0], [0.7, 0, 0, 0]],
  Y: [[0, 1, 0.5, 0.48], [1, 1, 0.5, 0.48], [0.5, 0.48, 0.5, 0]],
};

const legs = (S: typeof WIDE) => [-3.6, 3.6].map((u) => [S.x + (Math.cos(S.face) * u - Math.sin(S.face) * 0.35) * S.s, S.z - (Math.sin(S.face) * u + Math.cos(S.face) * 0.35) * S.s]);

/** all of it into one kit (no game needed: tools can draw it too) */
export function startView(k: DressKit, phone = false) {
  const S = phone ? TALL : WIDE, s0 = S.s, cs = Math.cos(S.face), sn = Math.sin(S.face), up = (y: number) => S.y + (y - 4.9) * s0;
  /** box on the sign: u to the right for the reader, y up, n towards the reader */
  const on = (u: number, y: number, n: number, w: number, h: number, d: number, c: number, roll = 0, glow = 0) =>
    k.boxC(S.x + (cs * u + sn * n) * s0, up(y), S.z + (cs * n - sn * u) * s0, w * s0, h * s0, d * s0, c, S.face, 0, roll, glow);
  const line = (x0: number, y0: number, x1: number, y1: number, n: number, t: number, d: number, c: number, glow: number) =>
    on((x0 + x1) / 2, (y0 + y1) / 2, n, Math.hypot(x1 - x0, y1 - y0) + t * 0.8, t, d, c, Math.atan2(y1 - y0, x1 - x0), glow);
  const word = (text: string, y: number, w: number, h: number, gap: number, c: number) => {
    let u = -(text.length * w + (text.length - 1) * gap) / 2;
    for (const ch of text) {
      for (const [a, b, e, f] of GLYPH[ch]) {
        line(u + a * w, y + b * h, u + e * w, y + f * h, 0.3, 0.44, 0.16, CORAL, 0);        // the painted tray behind
        line(u + a * w, y + b * h, u + e * w, y + f * h, 0.42, 0.25, 0.14, c, 1.25);         // the lit tube box
      }
      u += w + gap;
    }
  };
  const W = 10.2, Y0 = 4.9, Y1 = 10.6;
  // legs, board, frame
  for (const [x, z] of legs(S)) { const top = up(10.2); k.boxC(x, top / 2, z, 0.34, top, 0.34, STEEL, S.face); k.boxC(x, 0.3, z, 0.9, 0.6, 0.9, STONE, S.face); }
  on(0, 4.45, -0.35, 7.2, 0.18, 0.18, STEEL);
  on(0, (Y0 + Y1) / 2, 0, W, Y1 - Y0, 0.36, NAVY);
  for (const y of [Y0, Y1]) on(0, y, 0.08, W + 0.5, 0.3, 0.62, CORAL);
  for (const s of [-1, 1]) on(s * W / 2, (Y0 + Y1) / 2, 0.08, 0.3, Y1 - Y0, 0.62, CORAL);
  // bulbs along the frame
  for (let i = 0; i <= 14; i++) for (const y of [Y0, Y1]) on(-W / 2 + (i * W) / 14, y, 0.45, 0.17, 0.17, 0.12, CREAM, 0, 2);
  for (let i = 1; i < 8; i++) for (const s of [-1, 1]) on(s * W / 2, Y0 + (i * (Y1 - Y0)) / 8, 0.45, 0.17, 0.17, 0.12, CREAM, 0, 2);
  // half a sun on top
  for (let i = 0; i <= 8; i++) { const a = (i * Math.PI) / 8, r = i % 2 ? 2.05 : 2.5; line(Math.cos(a) * 1.35, Y1 + 0.2 + Math.sin(a) * 1.35, Math.cos(a) * r, Y1 + 0.2 + Math.sin(a) * r, 0.02, 0.24, 0.2, i % 2 ? CORAL : GOLD, 0.9); }
  for (let i = 0; i < 5; i++) { const y = 0.12 + i * 0.21; on(0, Y1 + 0.15 + y, 0, 2 * Math.sqrt(Math.max(0.05, 1.18 * 1.18 - y * y)), 0.22, 0.26, GOLD, 0, 0.8); }
  word('HAVOC', 8.0, 1.42, 1.95, 0.42, CREAM);
  word('BAY', 5.62, 1.32, 1.6, 0.42, GOLD);
  // two short waves beside BAY
  for (const s of [-1, 1]) for (let j = 0; j < 2; j++) for (let i = 0; i < 4; i++) {
    const a = s * (3.05 + i * 0.42), b = s * (3.05 + (i + 1) * 0.42), y = 6.05 + j * 0.62;
    line(a, y + (i % 2) * 0.22, b, y + ((i + 1) % 2) * 0.22, 0.24, 0.13, 0.1, 0x4fb3b8, 0.6);
  }
  // flowers round the foot, and three beds with benches between them
  const flowers = (x: number, z: number, w: number, d: number, y: number, n: number, seed: number) => {
    for (let i = 0; i < n; i++) {
      const q = (i + 0.5) / n, r = Math.sin((i + seed) * 12.9898) * 43758.5453, f = r - Math.floor(r), g = (f * 7.31) % 1;
      const px = x + (q - 0.5) * w, pz = z + (g - 0.5) * d, s = 0.36 + f * 0.24;
      k.lump(px, y - 0.12, pz, s, s * 0.85, s, LEAF[i % 3], f * 3);
      for (let j = 0; j < 3; j++) k.lump(px + Math.cos(f * 6 + j * 2.1) * s * 0.55, y + s * 0.95 - j * 0.1, pz + Math.sin(f * 6 + j * 2.1) * s * 0.55, 0.13, 0.12, 0.13, BLOOM[(i + (seed | 0)) % 4], j);
    }
  };
  if (phone) flowers(S.x, S.z, 2.2, 3.6, 0.12, 12, 5); else flowers(S.x, S.z, 3.6, 3.4, 0.12, 14, 5);
  BEDS.forEach((x, i) => {
    k.box(x, 0, BED_Z, 5, 0.5, 1.5, STONE); k.box(x, 0.5, BED_Z, 5.2, 0.08, 1.7, 0xd6cbb8);
    flowers(x, BED_Z, 4.4, 0.8, 0.56, 13, i * 17 + 2);
  });
  for (const x of [119.5, 132.5]) { // benches look at the street and the houses (north)
    for (let j = 0; j < 3; j++) k.box(x, 0.44, BED_Z - 0.3 + j * 0.2, 2.1, 0.06, 0.16, WOOD);
    for (let j = 0; j < 2; j++) k.boxC(x, 0.72 + j * 0.2, BED_Z + 0.38 + j * 0.05, 2.1, 0.14, 0.05, WOOD, 0, 0.2);
    for (const s of [-0.85, 0.85]) { k.box(x + s, 0, BED_Z, 0.09, 0.44, 0.6, 0x2c3238); k.box(x + s, 0.44, BED_Z + 0.4, 0.07, 0.6, 0.07, 0x2c3238); }
  }
  // bulbs on a wire from the sign to the end of the promenade
  const P = [110, 119.5, 132.5, 145], PZ = BED_Z + 1.25, PY = 4.6;
  P.forEach((x) => { k.prism(x, 0, PZ, 0.07, PY + 0.15, 0x2c3238, 6); k.prism(x, 0, PZ, 0.16, 0.5, 0x2c3238, 6); });
  for (let i = 0; i < 3; i++) {
    const n = 12, at = (q: number) => PY - 0.95 * 4 * q * (1 - q);
    for (let j = 0; j < n; j++) {
      const a = P[i] + ((P[i + 1] - P[i]) * j) / n, b = P[i] + ((P[i + 1] - P[i]) * (j + 1)) / n, ya = at(j / n), yb = at((j + 1) / n);
      k.boxC((a + b) / 2, (ya + yb) / 2, PZ, Math.hypot(b - a, yb - ya), 0.025, 0.025, 0x22262a, 0, 0, Math.atan2(yb - ya, b - a));
      if (j) k.lump(a, ya - 0.24, PZ, 0.09, 0.11, 0.09, 0xffd9a0, 0, 2.4);
    }
  }
}

export class StartView implements System {
  private group = new THREE.Group();
  private bodies: RAPIER.Collider[] = [];
  constructor(private game: Game) {
    (game as any).startView = this;
    this.group.name = 'start-view';
    if (!ON) return;
    const k = new DressKit(1000), phone = IS_MOBILE;
    startView(k, phone);
    k.flush(this.group, 'start-view', sharedDressMaterial(), 420);
    const solid = (x: number, z: number, hx: number, hy: number, hz: number) => this.bodies.push(game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, hy, z)));
    for (const [x, z] of legs(phone ? TALL : WIDE)) solid(x, z, 0.45, 2.2, 0.45);
    for (const x of BEDS) solid(x, BED_Z, 2.5, 0.29, 0.75);
    game.gfx.scene.add(this.group);
  }
  debug() { return { active: ON, visible: this.group.visible, meshes: this.group.children.length }; }
  update() { /* nothing moves here */ }
  dispose() {
    for (const c of this.bodies) try { this.game.world.removeCollider(c, true); } catch { /* world is gone */ }
    this.bodies.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    delete (this.game as any).startView;
  }
}
