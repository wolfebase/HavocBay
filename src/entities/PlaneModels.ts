import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { HERO_PLANES, buildHeroPlane } from './HeroPlanes';

/**
 * Procedural fixed-wing models (no assets). Local +Z is forward, +Y up, the right wing is at -X (same as vehicles / helis).
 * Draw calls per plane <= 4: ONE vertex-coloured body mesh, ONE glass mesh, 1-2 propeller meshes (or an afterburner cone).
 */
export type PlaneId = 'kestrel' | 'pelican' | 'arrow';
export type Livery = 'red' | 'yellow' | 'white';

export interface PlaneModel {
  group: THREE.Group;
  bodyMat: THREE.MeshStandardMaterial;
  /** spinning propellers (rotate about local Z) */
  props: THREE.Mesh[];
  propMat: THREE.MeshBasicMaterial | null;
  /** jet afterburner cone (scale.z / opacity driven by throttle) */
  burner: THREE.Mesh | null;
  /** landing gear that folds away: call per frame with up = in the air; snap = at once */
  gear?: (up: boolean, dt: number) => void;
  /** local-space points */
  enginePos: THREE.Vector3;
  muzzles: THREE.Vector3[];
  dispose(): void;
}

// ---------------------------------------------------------------- geometry helpers
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
function xf(g: THREE.BufferGeometry, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _m.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
  g.applyMatrix4(_m);
  return g;
}
function tint(g: THREE.BufferGeometry, hex: number) {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
/** tapered wing (span along X, chord along Z). sweep shifts the tip back (negative z) */
function wing(span: number, root: number, tip: number, thick: number, sweep = 0, dih = 0) {
  const g = new THREE.BoxGeometry(span, thick, root, 1, 1, 1), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = Math.abs(p.getX(i)) / (span / 2);
    p.setZ(i, p.getZ(i) * (1 + (tip / root - 1) * k) + sweep * k);
    p.setY(i, p.getY(i) + dih * Math.abs(p.getX(i)));
  }
  g.computeVertexNormals();
  return g;
}
/** vertical fin: root at y=0, height h */
function fin(h: number, root: number, tip: number, thick: number, sweep = 0) {
  const g = new THREE.BoxGeometry(thick, h, root, 1, 1, 1).translate(0, h / 2, 0), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const k = p.getY(i) / h;
    p.setZ(i, p.getZ(i) * (1 + (tip / root - 1) * k) + sweep * k);
  }
  g.computeVertexNormals();
  return g;
}
/** body of revolution along Z from a [z, radius] profile (tail -> nose) */
function lathe(profile: [number, number][], seg = 16, sy = 1) {
  const g = new THREE.LatheGeometry(profile.map(([z, r]) => new THREE.Vector2(r, z)), seg).rotateX(Math.PI / 2);
  if (sy !== 1) g.scale(1, sy, 1);
  return g;
}
const box = (x: number, y: number, z: number) => new THREE.BoxGeometry(x, y, z);
const cylZ = (r0: number, r1: number, len: number, seg = 10) => new THREE.CylinderGeometry(r0, r1, len, seg).rotateX(Math.PI / 2); // r0 = +Z end
const wheelG = (r: number, w: number) => new THREE.CylinderGeometry(r, r, w, 12).rotateZ(Math.PI / 2);
const dome = (sx: number, sy: number, sz: number, x: number, y: number, z: number) => xf(new THREE.SphereGeometry(1, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), x, y, z, 0, 0, 0, sx, sy, sz);

function propGeo(r: number, blades: number) {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < blades; i++) parts.push(xf(new THREE.BoxGeometry(0.17, r, 0.03).translate(0, r / 2, 0), 0, 0, 0, 0, 0, (i / blades) * Math.PI * 2));
  parts.push(new THREE.CylinderGeometry(0.1, 0.1, 0.1, 8).rotateX(Math.PI / 2));
  return mergeGeometries(parts, false)!;
}

function finish(name: string, parts: THREE.BufferGeometry[], glass: THREE.BufferGeometry[], props: { r: number; n: number; at: [number, number, number] }[], opts: { burner?: [number, number, number, number]; enginePos: [number, number, number]; muzzles?: [number, number, number][]; glassTint?: number }): PlaneModel {
  const group = new THREE.Group();
  group.name = name; group.userData.noLod = true;
  const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.35, side: THREE.DoubleSide });
  // glass is baked into the opaque body as dark vertex-coloured panes (one fewer transparent draw per plane)
  for (const gg of glass) parts.push(tint(gg, opts.glassTint ?? 0x16222f));
  bodyMat.name = name + '-mat';
  const body = new THREE.Mesh(mergeGeometries(parts, false)!, bodyMat);
  body.name = name + '-body'; body.castShadow = true; body.receiveShadow = true; body.frustumCulled = false;
  group.add(body);
  const pm: THREE.Mesh[] = [];
  let propMat: THREE.MeshBasicMaterial | null = null;
  const geos: THREE.BufferGeometry[] = [];
  if (props.length) {
    propMat = new THREE.MeshBasicMaterial({ color: 0x15171b, transparent: true }); propMat.name = name + '-prop-mat';
    for (const p of props) {
      const g = propGeo(p.r, p.n); geos.push(g);
      const m = new THREE.Mesh(g, propMat); m.name = name + '-prop' + pm.length; m.position.set(...p.at); m.frustumCulled = false; group.add(m); pm.push(m);
    }
  }
  let burner: THREE.Mesh | null = null;
  if (opts.burner) {
    const [x, y, z, r] = opts.burner;
    const bg = new THREE.ConeGeometry(r, 1, 12, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.5); // apex at -Z, unit length, base at origin
    const bm = new THREE.MeshBasicMaterial({ color: 0xff9a40, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    burner = new THREE.Mesh(bg, bm); burner.name = name + '-burner'; bm.name = name + '-burner-mat'; burner.position.set(x, y, z); burner.frustumCulled = false; burner.scale.z = 0.01; group.add(burner);
  }
  return {
    group, bodyMat, props: pm, propMat, burner,
    enginePos: new THREE.Vector3(...opts.enginePos),
    muzzles: (opts.muzzles ?? []).map((a) => new THREE.Vector3(...a)),
    dispose() { body.geometry.dispose(); bodyMat.dispose(); propMat?.dispose(); for (const g of geos) g.dispose(); if (burner) { burner.geometry.dispose(); (burner.material as THREE.Material).dispose(); } },
  };
}

// ---------------------------------------------------------------- Kestrel: stunt biplane-ish monoplane
function kestrel(l: Livery): PlaneModel {
  const paint = l === 'yellow' ? 0xf2c230 : 0xc8202a, trim = l === 'yellow' ? 0x1b2a4a : 0xf2f2ee, metal = 0x3a3f48, rub = 0x15171b;
  const P: THREE.BufferGeometry[] = [
    tint(lathe([[-3.5, 0.06], [-3.0, 0.14], [-2.0, 0.27], [-0.8, 0.46], [0.3, 0.56], [1.1, 0.6]]), paint),
    tint(lathe([[1.1, 0.6], [1.8, 0.6], [2.0, 0.5], [2.08, 0.3], [2.1, 0.0]]), metal),
    tint(xf(new THREE.ConeGeometry(0.2, 0.4, 10).rotateX(Math.PI / 2), 0, 0, 2.3), trim),
    tint(xf(wing(8.6, 1.7, 1.0, 0.16, -0.2, 0.03), 0, -0.2, -0.6), trim),
    ...[-1, 1].map((s) => tint(xf(box(0.5, 0.19, 0.95), s * 4.28, -0.17, -0.95), paint)),
    tint(xf(wing(3.0, 1.0, 0.6, 0.1, -0.2), 0, 0.12, -3.05), trim),
    tint(xf(fin(1.5, 1.2, 0.6, 0.12, -0.55), 0, 0.1, -2.85), paint),
    tint(xf(box(0.7, 0.04, 1.8), 0, 0.5, -0.3), trim), // dorsal stripe
    // gear
    ...[-1, 1].flatMap((s) => [tint(xf(box(0.07, 0.55, 0.09), s * 1.0, -0.42, -1.0, 0, 0, -s * 0.12), metal), tint(xf(wheelG(0.3, 0.16), s * 1.05, -0.68, -1.0), rub)]),
    tint(xf(box(0.07, 0.4, 0.07), 0, -0.4, 1.6), metal), tint(xf(wheelG(0.22, 0.12), 0, -0.76, 1.6), rub),
    tint(xf(cylZ(0.05, 0.05, 0.7), 0.25, -0.35, 2.0), metal), // exhaust pipe
  ];
  const G = [dome(0.46, 0.4, 1.05, 0, 0.42, -0.2)];
  return finish('plane-kestrel', P, G, [{ r: 1.1, n: 2, at: [0, 0, 2.5] }], { enginePos: [0, 0.1, 1.6] });
}

// ---------------------------------------------------------------- Pelican: twin-prop flying boat
function pelican(): PlaneModel {
  const white = 0xf0f0ea, blue = 0x1a4a9a, metal = 0x3a3f48, steel = 0x8a8e96;
  const P: THREE.BufferGeometry[] = [
    tint(lathe([[-5.6, 0.1], [-4.5, 0.35], [-3, 0.7], [-1, 0.95], [1.5, 1.0], [3.0, 0.9], [4.0, 0.65], [4.7, 0.3], [4.9, 0]], 18, 0.92), white),
    tint(xf(box(1.9, 0.05, 6.0), 0, -0.82, 0.5), blue),
    tint(xf(wing(15.2, 2.7, 1.8, 0.3, -0.2), 0, 1.3, 0.4), white),
    ...[-1, 1].map((s) => tint(xf(box(0.7, 0.32, 1.7), s * 7.5, 1.3, -0.1), blue)),
    tint(xf(box(0.3, 0.5, 1.1), 0, 1.05, 0.4), white),
    tint(xf(wing(5.2, 1.6, 1.0, 0.16, -0.3), 0, 1.95, -5.0), white),
    tint(xf(fin(2.5, 2.1, 1.1, 0.18, -1.0), 0, 0.55, -4.7), blue),
    ...[-1, 1].flatMap((s) => [
      tint(xf(cylZ(0.5, 0.46, 2.2, 12), s * 3.3, 1.2, 1.9), metal),
      tint(xf(new THREE.ConeGeometry(0.2, 0.4, 8).rotateX(Math.PI / 2), s * 3.3, 1.2, 3.2), blue),
      // floats + V struts
      tint(lathe([[-2.9, 0], [-2.7, 0.22], [-1.8, 0.4], [1.8, 0.4], [2.6, 0.26], [3.2, 0]], 10), blue),
    ].map((g, i) => (i === 2 ? xf(g, s * 2.6, -1.15, 0) : g))),
    ...[-1, 1].flatMap((s) => [-1.5, 1.5].map((z) => tint(xf(box(0.09, 1.3, 0.09), s * 2.0, -0.35, z, 0, 0, s * 0.42), steel))),
  ];
  const G = [dome(0.8, 0.5, 1.2, 0, 0.55, 3.0), xf(box(0.03, 0.4, 2.2), 0.93, 0.35, 1.9), xf(box(0.03, 0.4, 2.2), -0.93, 0.35, 1.9)];
  return finish('plane-pelican', P, G, [{ r: 1.35, n: 3, at: [-3.3, 1.2, 3.45] }, { r: 1.35, n: 3, at: [3.3, 1.2, 3.45] }], { enginePos: [3.3, 1.4, 2.2] });
}

// ---------------------------------------------------------------- Arrow: small jet
function arrow(): PlaneModel {
  const gray = 0x7e8794, dark = 0x2a2e36, orange = 0xe8742a, rub = 0x15171b;
  const P: THREE.BufferGeometry[] = [
    tint(lathe([[-4.8, 0.25], [-4.2, 0.5], [-2.5, 0.7], [0, 0.78], [2, 0.65], [3.6, 0.38], [4.6, 0.12], [5.0, 0]], 16), gray),
    tint(xf(cylZ(0.46, 0.38, 0.9, 12), 0, 0, -4.9), dark),
    ...[-1, 1].map((s) => tint(xf(box(0.55, 0.75, 2.4), s * 0.85, -0.12, 1.5), dark)),
    tint(xf(wing(8.2, 3.8, 0.9, 0.13, -1.9), 0, -0.2, -1.3), gray),
    ...[-1, 1].map((s) => tint(xf(box(0.5, 0.15, 0.8), s * 4.0, -0.2, -2.9), orange)),
    tint(xf(wing(4.4, 1.8, 0.8, 0.1, -0.8), 0, 0, -3.9), gray),
    ...[-1, 1].map((s) => tint(xf(fin(1.8, 1.9, 0.8, 0.1, -1.0), s * 0.95, 0.3, -3.5, 0, 0, -s * 0.22), orange)),
    tint(xf(box(0.9, 0.04, 3.0), 0, 0.77, -1.0), orange),
    ...[-1, 1].flatMap((s) => [tint(xf(box(0.08, 0.6, 0.1), s * 1.2, -0.85, -1.6), dark), tint(xf(wheelG(0.25, 0.14), s * 1.2, -1.01, -1.6), rub)]),
    tint(xf(box(0.08, 0.55, 0.08), 0, -0.85, 2.3), dark), tint(xf(wheelG(0.2, 0.12), 0, -1.06, 2.3), rub),
    ...[-1, 1].map((s) => tint(xf(cylZ(0.05, 0.05, 1.4), s * 0.55, -0.45, 3.1), dark)), // cannon barrels
  ];
  const G = [dome(0.42, 0.5, 1.7, 0, 0.55, 1.7)];
  return finish('plane-arrow', P, G, [], { burner: [0, 0, -5.35, 0.42], enginePos: [0, 0.1, -4.4], muzzles: [[0.55, -0.45, 3.8], [-0.55, -0.45, 3.8]], glassTint: 0x2a3d52 });
}

export function buildPlane(id: PlaneId, livery: Livery = 'red'): PlaneModel {
  if (HERO_PLANES) try { return buildHeroPlane(id, livery); } catch (e) { console.error('[heroplanes]', e); }
  return id === 'pelican' ? pelican() : id === 'arrow' ? arrow() : kestrel(livery);
}

/** darken a model to a charred wreck */
export function charPlane(m: PlaneModel) {
  m.bodyMat.emissiveIntensity = 0; if ((m.bodyMat as THREE.MeshPhysicalMaterial).clearcoat) (m.bodyMat as THREE.MeshPhysicalMaterial).clearcoat = 0;
  m.bodyMat.color.setScalar(0.12); m.bodyMat.roughness = 1; m.bodyMat.metalness = 0.1;
  m.propMat?.color.setScalar(0.02);
  if (m.burner) (m.burner.material as THREE.Material).opacity = 0;
}

// ---------------------------------------------------------------- airliner (AI) : 2 draw calls (body + lights)
export interface AirlinerModel { group: THREE.Group; lights: THREE.MeshBasicMaterial; dispose(): void }
export function buildAirliner(): AirlinerModel {
  const white = 0xf2f2ee, blue = 0x1a4a9a, gray = 0x9aa0a6, dark = 0x1a1a1a;
  const parts: THREE.BufferGeometry[] = [
    tint(lathe([[-17, 0.3], [-14, 1.1], [-8, 2.1], [0, 2.45], [10, 2.45], [14, 2.1], [17, 1.2], [18.2, 0.4], [18.6, 0]], 16), white),
    tint(xf(box(5.0, 0.35, 30), 0, -0.6, 1), blue),
    tint(xf(wing(34, 6.2, 2.0, 0.5, -7.5, 0.06), 0, -1.0, 1.5), white),
    tint(xf(wing(12, 3.4, 1.4, 0.3, -2.4), 0, 1.2, -15.0), white),
    tint(xf(fin(7.4, 5.2, 2.2, 0.4, -3.6), 0, 1.4, -13.8), blue),
    ...[-7.5, 7.5].map((x) => tint(xf(cylZ(1.25, 1.1, 4.2, 14), x, -2.1, 0.2), gray)),
    ...[[-2.5, 3.5], [2.5, 3.5], [0, 14]].flatMap(([x, z]) => [tint(xf(wheelG(0.55, 0.45), x, -3.5, z), dark), tint(xf(box(0.2, 1.5, 0.2), x, -2.7, z), gray)]),
  ];
  const group = new THREE.Group(); group.userData.noLod = true;
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.35, metalness: 0.25, side: THREE.DoubleSide });
  const body = new THREE.Mesh(mergeGeometries(parts, false)!, mat); body.name = 'airliner-body'; mat.name = 'airliner-mat'; body.castShadow = true; body.frustumCulled = false; group.add(body);
  // nav / strobe lights: wingtips red (left) green (right), tail white, beacon
  const lg = mergeGeometries([
    tint(xf(new THREE.SphereGeometry(0.3, 6, 4), 17.0, -0.3, -9.2), 0x00ff40), tint(xf(new THREE.SphereGeometry(0.3, 6, 4), -17.0, -0.3, -9.2), 0xff2020),
    tint(xf(new THREE.SphereGeometry(0.3, 6, 4), 0, 8.6, -15.2), 0xffffff), tint(xf(new THREE.SphereGeometry(0.35, 6, 4), 0, 2.6, 2), 0xff3030),
  ], false)!;
  const lm = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, fog: false });
  const lights = new THREE.Mesh(lg, lm); lights.name = 'airliner-lights'; lm.name = 'airliner-lights-mat'; lights.frustumCulled = false; group.add(lights);
  return { group, lights: lm, dispose() { body.geometry.dispose(); lg.dispose(); mat.dispose(); lm.dispose(); } };
}
