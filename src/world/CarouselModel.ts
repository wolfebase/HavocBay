import * as THREE from 'three';

/**
 * Parts of an old fairground carousel, built from curves (no box animals): a jumping wooden horse, its tack, the turning deck with
 * mirror drum and brass poles, the striped tent roof with scallops. Metres; every part has position, normal, uv (zero) and color, not
 * indexed, so it merges with other vertex-coloured parts. A horse looks to +z, its origin is the middle of the trunk (hooves 0.6 m below).
 */
type Ring = [y: number, z: number, rx: number, r: number];
const GOLD = 0xe0aa3c, CREAM = 0xf5ead0, RED = 0xb8332c, TEAL = 0x2f7f7c;

function finish(pos: number[], idx: number[], hex: number | ((x: number, y: number, z: number) => number)): THREE.BufferGeometry {
  let vol = 0; const P = (i: number, c: number) => pos[i * 3 + c];
  for (let k = 0; k < idx.length; k += 3) { const [a, b, c] = [idx[k], idx[k + 1], idx[k + 2]]; vol += P(a, 0) * (P(b, 1) * P(c, 2) - P(b, 2) * P(c, 1)) - P(a, 1) * (P(b, 0) * P(c, 2) - P(b, 2) * P(c, 0)) + P(a, 2) * (P(b, 0) * P(c, 1) - P(b, 1) * P(c, 0)); }
  if (vol < 0) for (let k = 0; k < idx.length; k += 3) { const t = idx[k]; idx[k] = idx[k + 1]; idx[k + 1] = t; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return paint(g, hex);
}
export function paint(src: THREE.BufferGeometry, hex: number | ((x: number, y: number, z: number) => number)): THREE.BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src, p = g.attributes.position, a = new Float32Array(p.count * 3), c = new THREE.Color();
  for (let i = 0; i < p.count; i += 3) { // one colour per triangle: stripes keep sharp edges
    c.setHex(typeof hex === 'number' ? hex : hex((p.getX(i) + p.getX(i + 1) + p.getX(i + 2)) / 3, (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3, (p.getZ(i) + p.getZ(i + 1) + p.getZ(i + 2)) / 3));
    for (let k = 0; k < 3; k++) { a[(i + k) * 3] = c.r; a[(i + k) * 3 + 1] = c.g; a[(i + k) * 3 + 2] = c.b; }
  }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.count * 2), 2)); if (src !== g) src.dispose();
  return g;
}
/** closed tube through rings that lie in the plane x = x0; each ring stands across the line, rx wide and r high */
function loft(rings: Ring[], n: number, hex: number, x0 = 0): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = [], m = rings.length;
  rings.forEach(([y, z, rx, r], i) => {
    const a = rings[Math.max(0, i - 1)], b = rings[Math.min(m - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, uy = (b[1] - a[1]) / l, uz = -(b[0] - a[0]) / l;
    for (let k = 0; k < n; k++) { const t = k / n * Math.PI * 2, s = Math.sin(t) * r; pos.push(x0 + Math.cos(t) * rx, y + uy * s, z + uz * s); }
  });
  for (let i = 0; i < m - 1; i++) for (let k = 0; k < n; k++) { const a = i * n + k, b = i * n + (k + 1) % n; idx.push(a, b, a + n, b, b + n, a + n); }
  for (const [i, d] of [[0, 1], [m - 1, 0]]) { const c = pos.length / 3; pos.push(x0, rings[i][0], rings[i][1]); for (let k = 0; k < n; k++) { const a = i * n + k, b = i * n + (k + 1) % n; idx.push(c, d ? b : a, d ? a : b); } }
  return finish(pos, idx, hex);
}

/** the wooden body, pale: tint it with an instance colour */
export function horseBody(): THREE.BufferGeometry[] {
  const o: THREE.BufferGeometry[] = [], W = 0xfffdf6, HAIR = 0x9a7446, HOOF = 0x6a5236;
  o.push(loft([[.06, -.66, .04, .05], [.06, -.62, .12, .15], [.05, -.5, .185, .22], [.03, -.32, .195, .225], [-.01, -.1, .18, .205], [-.01, .1, .18, .21], [.02, .28, .19, .24], [.07, .42, .16, .225], [.12, .52, .09, .14], [.14, .56, .03, .05]], 14, W));
  o.push(loft([[.02, .3, .12, .17], [.2, .44, .115, .2], [.38, .55, .095, .165], [.55, .62, .08, .135], [.7, .67, .072, .115], [.78, .72, .05, .08]], 12, W)); // neck
  o.push(loft([[.8, .6, .04, .06], [.78, .66, .078, .115], [.71, .76, .08, .115], [.62, .86, .062, .085], [.54, .95, .05, .066], [.49, 1.0, .05, .06], [.465, 1.025, .03, .035]], 12, W)); // head
  for (const s of [-1, 1]) {
    const e = new THREE.ConeGeometry(.032, .13, 6); e.rotateX(-.25); e.translate(s * .05, .93, .63); o.push(paint(e, W));
    const eye = new THREE.SphereGeometry(.02, 8, 6); eye.translate(s * .074, .73, .775); o.push(paint(eye, 0x15110d));
  }
  // legs in the jump: front ones folded, hind ones stretched back; the two sides differ a little
  const leg = (x: number, a: [number, number], k: [number, number], f: [number, number], w: number) => {
    const mix = (p: [number, number], q: [number, number], t: number): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t], [ky, kz] = k, m = mix(a, k, .5), n = mix(k, f, .5);
    o.push(loft([[a[0], a[1], w * .8, w * 1.05], [m[0], m[1], w * .7, w * .85], [ky, kz, .05, .058], [n[0], n[1], .036, .04], [f[0], f[1], .042, .046]], 9, W, x));
    const g = mix(k, f, 1.2); o.push(loft([[f[0], f[1], .046, .05], [g[0], g[1], .06, .068]], 9, HOOF, x));
  };
  leg(.115, [-.08, .4], [-.25, .74], [-.5, .66], .1); leg(-.115, [-.08, .38], [-.33, .66], [-.54, .47], .1);
  leg(.12, [-.05, -.46], [-.35, -.6], [-.5, -.88], .13); leg(-.12, [-.05, -.44], [-.38, -.5], [-.57, -.74], .13);
  // mane: locks laid along the crest, falling to one side; tail: one full curl
  for (let i = 0; i < 9; i++) { const t = i / 8, y = .84 - t * .52, z = .57 - t * .25 - Math.sin(t * Math.PI) * .015; o.push(loft([[y, z + .03, .03, .035], [y - .05, z - .05, .05, .05], [y - .15, z - .09, .042, .045], [y - .23, z - .06, .012, .015]], 7, HAIR, .035 + (i % 2) * .02)); }
  o.push(loft([[.9, .68, .03, .03], [.86, .75, .034, .035], [.77, .8, .012, .014]], 7, HAIR));
  o.push(loft([[.14, -.6, .035, .035], [.2, -.7, .055, .06], [.12, -.82, .075, .08], [-.06, -.88, .08, .085], [-.24, -.87, .065, .07], [-.38, -.94, .035, .04], [-.42, -1.02, .01, .012]], 9, HAIR));
  return o;
}
/** blanket, saddle, straps and bridle: pale and gold, tint them with a strong instance colour */
export function horseTack(): THREE.BufferGeometry[] {
  const o: THREE.BufferGeometry[] = [], P = 0xffffff, T = 0xffe9a8, D = 0xb9a48c;
  const band = (z0: number, z1: number, up: number, hex: number) => o.push(loft([[-.005, z0, .186 + up, .21 + up], [-.005, (z0 + z1) / 2, .184 + up, .212 + up], [.0, z1, .188 + up, .22 + up]], 18, hex));
  band(-.2, .17, .016, P); band(-.23, -.19, .026, T); band(.16, .2, .022, T); band(-.08, -.03, .026, T);
  o.push(loft([[.33, -.22, .07, .02], [.27, -.17, .13, .05], [.235, -.05, .135, .04], [.24, .06, .11, .045], [.31, .12, .05, .03]], 12, D)); // seat with raised ends
  for (const [y, z, rx, r] of [[.2, .44, .12, .205], [.63, .82, .073, .098], [.76, .69, .085, .122]] as Ring[]) { const t = new THREE.TorusGeometry(1, .13, 6, 18); t.scale(rx, r, .1); t.rotateX(z === .44 ? -.85 : .85); t.translate(0, y, z); o.push(paint(t, T)); }
  const plume = loft([[.92, .65, .02, .02], [1.02, .63, .05, .05], [1.12, .57, .04, .045], [1.16, .5, .01, .012]], 8, P); o.push(plume);
  return o;
}

const ringAt = (r: number, tube: number, y: number, hex: number, n = 48) => { const t = new THREE.TorusGeometry(r, tube, 8, n); t.rotateX(Math.PI / 2); t.translate(0, y, 0); return paint(t, hex); };
const disc = (r0: number, r1: number, h: number, y: number, hex: number | ((x: number, y: number, z: number) => number), n = 48) => { const c = new THREE.CylinderGeometry(r0, r1, h, n); c.translate(0, y + h / 2, 0); return paint(c, hex); };

/** what turns with the horses: deck to radius `r`, drum with mirrors, one brass pole per horse at `ring`; y 0 = top of the platform */
export function carouselTurning(r: number, ring: number, horses: number, height: number): THREE.BufferGeometry[] {
  const o: THREE.BufferGeometry[] = [disc(r, r, .16, 0, (x, _y, z) => (Math.floor(Math.hypot(x, z) / .55) % 2 ? 0xb98a55 : 0xa87a48)), ringAt(r, .05, .13, GOLD)], N = 12, R = 1.15;
  o.push(disc(R + .22, R + .3, .3, .16, RED, N * 2), ringAt(R + .22, .045, .47, GOLD, 36));
  const body = new THREE.CylinderGeometry(R, R, height - .5, N); body.translate(0, .4 + (height - .5) / 2, 0); o.push(paint(body, CREAM));
  for (let i = 0; i < N; i++) {
    const a = (i + .5) / N * Math.PI * 2, d = R * Math.cos(Math.PI / N), put = (g: THREE.BufferGeometry, y: number, out: number, hex: number) => { g.translate(0, y, d + out); g.rotateY(a); o.push(paint(g, hex)); };
    put(new THREE.PlaneGeometry(.44, .9), 1.05, .012, i % 2 ? TEAL : RED);
    const arch = new THREE.Shape(); arch.moveTo(-.2, 0); arch.lineTo(.2, 0); arch.lineTo(.2, 1); arch.absarc(0, 1, .2, 0, Math.PI, false); arch.lineTo(-.2, 0);
    const frame = new THREE.ShapeGeometry(arch, 10); frame.scale(1.18, 1.08, 1); put(frame, 1.66, .01, GOLD);
    put(new THREE.ShapeGeometry(arch, 10), 1.7, .02, 0xcfe4ea);
    const post = new THREE.CylinderGeometry(.045, .045, height - .6, 8), b = i / N * Math.PI * 2; post.translate(Math.sin(b) * R, .45 + (height - .6) / 2, Math.cos(b) * R); o.push(paint(post, GOLD));
  }
  o.push(disc(R + .5, R + .05, .45, height - .45, RED, N * 2), ringAt(R + .5, .06, height, GOLD, 36));
  for (let i = 0; i < horses; i++) {
    const a = i / horses * Math.PI * 2, x = Math.sin(a) * ring, z = Math.cos(a) * ring, p = new THREE.CylinderGeometry(.026, .026, height - .1, 8); p.translate(x, .1 + (height - .1) / 2, z); o.push(paint(p, GOLD));
    const cup = new THREE.CylinderGeometry(.06, .09, .1, 10); cup.translate(x, .2, z); o.push(paint(cup, GOLD));
  }
  return o;
}

/** striped tent roof: eave of radius `r` at y 0, a hollow curve up to `h`, cream lining, scallops and a gold rail with a flag ball */
export function carouselRoof(r: number, h: number, stripes = 24): THREE.BufferGeometry[] {
  const o: THREE.BufferGeometry[] = [], S = stripes * 2, L = 7, prof = (u: number): [number, number] => [r + (.3 - r) * u, h * Math.pow(u, 1.45)];
  const tri = (inside: boolean) => {
    const pos: number[] = [], nor: number[] = [], drop = inside ? .05 : 0;
    const at = (i: number, k: number) => { const [q, y] = prof(i / L), a = k / S * Math.PI * 2; return [Math.sin(a) * (q - drop), y - drop, Math.cos(a) * (q - drop)]; };
    const n = (i: number, k: number) => { const u = Math.max(.02, i / L), dy = h * 1.45 * Math.pow(u, .45), dr = r - .3, l = Math.hypot(dy, dr) * (inside ? -1 : 1), a = k / S * Math.PI * 2; return [Math.sin(a) * dy / l, dr / l, Math.cos(a) * dy / l]; };
    for (let i = 0; i < L; i++) for (let k = 0; k < S; k++) for (const [a, b] of inside ? [[0, 0], [1, 0], [0, 1], [0, 1], [1, 0], [1, 1]] : [[0, 0], [0, 1], [1, 0], [0, 1], [1, 1], [1, 0]]) { pos.push(...at(i + a, k + b)); nor.push(...n(i + a, k + b)); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return paint(g, inside ? 0xe9dcc0 : (x, _y, z) => (Math.floor(((Math.atan2(x, z) / (Math.PI * 2) + 1) % 1) * stripes) % 2 ? CREAM : RED));
  };
  o.push(tri(false), tri(true));
  for (let i = 0; i < stripes * 2; i++) { // scallops, seen from both sides
    const w = Math.PI * r / (stripes * 2), a = (i + .5) / (stripes * 2) * Math.PI * 2, sh = new THREE.Shape(); sh.moveTo(-w, 0); sh.lineTo(-w, -.22); sh.absellipse(0, -.22, w, .3, Math.PI, Math.PI * 2, false); sh.lineTo(w, 0);
    for (const back of [0, Math.PI]) { const g = new THREE.ShapeGeometry(sh, 6); if (back) g.rotateY(back); g.translate(0, .02, r * Math.cos(w / r) + (back ? -.006 : .006)); g.rotateY(a); o.push(paint(g, i % 2 ? CREAM : i % 4 ? TEAL : RED)); }
  }
  o.push(ringAt(r, .09, .02, GOLD, 64), disc(.28, .42, .3, h - .08, GOLD, 16));
  const ball = new THREE.SphereGeometry(.24, 14, 10); ball.translate(0, h + .4, 0); o.push(paint(ball, GOLD));
  const tip = new THREE.ConeGeometry(.07, .6, 8); tip.translate(0, h + .85, 0); o.push(paint(tip, GOLD));
  return o;
}
/** round platform, y 0 = ground, top at `h` */
export function carouselBase(r: number, h: number): THREE.BufferGeometry[] {
  return [disc(r + .5, r + .6, h * .5, 0, CREAM), disc(r, r + .04, h * .5, h * .5, (x, y, z) => (y > h - .02 ? CREAM : Math.floor(((Math.atan2(x, z) / (Math.PI * 2) + 1) % 1) * 24) % 2 ? RED : TEAL)), ringAt(r + .02, .05, h - .01, GOLD, 56)];
}
