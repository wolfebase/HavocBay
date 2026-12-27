import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BikeSpec, BikeModel } from './Bike';
import { HERO_BIKES, calmUv, dressBaked, heroBike } from './HeroBikes';

/**
 * Detailed procedural motorbike meshes (sport bike "Viper 900" + cruiser "Hellroller") - drop-in for Bike.buildBikeModel (same BikeModel contract:
 * origin = body origin, +Z forward, +X left, front fork pivot at head0 = (0, 0.46 | 0.52, 0.46 | 0.42), front wheel y is animated by Bike.sync, wheels spin about X).
 * Everything static is merged per material (hi / lo / impostor THREE.LOD), the fork group and both wheels are merged too; seat top sits at s.seatY + 0.015
 * so the rider pose is unchanged. Lamps: `head` / `tail` materials are driven by Bike.sync exactly like before.
 */
export const BIKE_DETAIL = { enabled: true };

const M = {
  chrome: new THREE.MeshStandardMaterial({ color: 0xdfe4e8, metalness: 1, roughness: 0.18 }),
  black: new THREE.MeshStandardMaterial({ color: 0x1a1c20, metalness: 0.4, roughness: 0.55 }),
  tyre: new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.95 }),
  seat: new THREE.MeshStandardMaterial({ color: 0x2a211c, roughness: 0.8 }),
  engine: new THREE.MeshStandardMaterial({ color: 0x5a5e64, metalness: 0.8, roughness: 0.4 }),
  alloy: new THREE.MeshStandardMaterial({ color: 0x8b8f96, metalness: 0.9, roughness: 0.3 }),
  disc: new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.9, roughness: 0.35, side: THREE.DoubleSide }),
  glass: new THREE.MeshStandardMaterial({ color: 0x6aa0c8, transparent: true, opacity: 0.4, roughness: 0.1, side: THREE.DoubleSide, depthWrite: false }),
  amber: new THREE.MeshStandardMaterial({ color: 0x663300, emissive: 0xff8800, emissiveIntensity: 0.3 }),
};

const _m = new THREE.Matrix4(), _qq = new THREE.Quaternion(), _e = new THREE.Euler(), _yv = new THREE.Vector3(0, 1, 0);
type V3 = [number, number, number];
/** apply translate / euler rotation / scale to a geometry */
function T(g: THREE.BufferGeometry, p: V3 = [0, 0, 0], r: V3 = [0, 0, 0], s: V3 = [1, 1, 1]) {
  _qq.setFromEuler(_e.set(r[0], r[1], r[2])); g.applyMatrix4(_m.compose(new THREE.Vector3(...p), _qq, new THREE.Vector3(...s))); return g;
}
const box = (w: number, h: number, d: number, p: V3, r: V3 = [0, 0, 0]) => T(new THREE.BoxGeometry(w, h, d), p, r);
const cyl = (r0: number, r1: number, h: number, p: V3, r: V3 = [0, 0, 0], seg = 10) => T(new THREE.CylinderGeometry(r0, r1, h, seg), p, r);
/** cylinder between two points */
function strut(a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 7) {
  const d = b.clone().sub(a), g = new THREE.CylinderGeometry(r, r, d.length(), seg);
  return g.applyMatrix4(_m.compose(a.clone().add(b).multiplyScalar(0.5), _qq.setFromUnitVectors(_yv, d.normalize()), new THREE.Vector3(1, 1, 1)));
}
const tube = (pts: V3[], r: number) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)), false, 'catmullrom', 0.3), pts.length * 5, r, 7, false);
/** side profile (z, y) extruded across X (width w) with a small bevel -> smooth tank / tail / fairing shells */
function shell(pts: [number, number][], w: number, bevel = 0.025, segs = 2) {
  const sh = new THREE.Shape(); pts.forEach(([z, y], i) => (i ? sh.lineTo(z, y) : sh.moveTo(z, y))); sh.closePath();
  const d = Math.max(0.01, w - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: segs, curveSegments: 4 });
  return g.translate(0, 0, -d / 2).rotateY(-Math.PI / 2);
}
/** open torus arc over a wheel (fender / hugger): ring in the YZ plane about X, `widthK` flattens the tube across X */
const arc = (R: number, tube: number, len: number, start: number, widthK: number, p: V3) =>
  T(new THREE.TorusGeometry(R, tube, 6, 22, len).rotateZ(start), p, [0, Math.PI / 2, 0], [1, 1, widthK]);
const ni = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') n.deleteAttribute(k); if (!n.attributes.uv) n.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(n.attributes.position.count * 2), 2)); return n; };

interface Ctx { baked: THREE.MeshStandardMaterial; paint: THREE.Material; tail: THREE.Material; head: THREE.Material }
/**
 * Recorder: add(material, geometry...) now, build() later (any number of times). Every opaque non-paint material (chrome, black, tyre, seat, engine, alloy, discs, lamps...)
 * is BAKED into one vertex-coloured material (lamps carry aLamp 1 = tail / 2 = head for the emissive uniforms), so a level costs: baked + paint + glass = 3 draws.
 * 'flat' mode (mid LOD): no glass, paint baked too -> 1 draw.
 */
class Parts {
  private ops: [THREE.Material, THREE.BufferGeometry][] = [];
  private c: Ctx;
  constructor(c: Ctx) { this.c = c; }
  add(mat: THREE.Material, ...gs: THREE.BufferGeometry[]) { for (const g of gs) this.ops.push([mat, ni(g)]); return this; }
  build(mode: 'full' | 'flat' = 'full'): THREE.Group {
    const c = this.c, grp = new THREE.Group(), baked: THREE.BufferGeometry[] = [], paint: THREE.BufferGeometry[] = [], glass: THREE.BufferGeometry[] = [];
    for (const [mat, g0] of this.ops) {
      const g = g0.clone();
      if (mat === M.glass) { if (mode === 'full') glass.push(g); continue; }
      if (mat === c.paint && mode === 'full') { paint.push(g); continue; }
      const col = (mat as THREE.MeshStandardMaterial).color, n = g.attributes.position.count, ca = new Float32Array(n * 3), la = new Float32Array(n);
      for (let i = 0; i < n; i++) { ca[i * 3] = col.r; ca[i * 3 + 1] = col.g; ca[i * 3 + 2] = col.b; }
      la.fill(mat === c.tail ? 1 : mat === c.head ? 2 : 0);
      g.setAttribute('color', new THREE.BufferAttribute(ca, 3)); g.setAttribute('aLamp', new THREE.BufferAttribute(la, 1));
      baked.push(g);
    }
    const put = (gs: THREE.BufferGeometry[], mat: THREE.Material, shadow: boolean) => { const g = gs.length ? mergeGeometries(gs, false) : null; if (g) { const o = new THREE.Mesh(g, mat); o.castShadow = shadow; grp.add(o); } };
    put(baked, c.baked, true); put(paint, c.paint, true); put(glass, M.glass, false);
    return grp;
  }
}
/** one vertex-coloured material per bike; head / tail emissive via aLamp + uniforms (Bike.sync keeps writing tail.emissiveIntensity / head.emissiveIntensity, redirected below) */
function makeBaked() {
  const uTail = { value: 0.5 }, uHead = { value: 0.3 };
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.55, roughness: 0.4, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTail = uTail; sh.uniforms.uHead = uHead;
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute float aLamp;\nvarying float vLamp;\nvoid main() {\nvLamp = aLamp;');
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float uTail;\nuniform float uHead;\nvarying float vLamp;\nvoid main() {')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3( 1.0, 0.07, 0.03 ) * uTail * step( 0.5, vLamp ) * step( vLamp, 1.5 ) + vec3( 1.0, 0.95, 0.8 ) * uHead * step( 1.5, vLamp );');
  };
  m.customProgramCacheKey = () => 'havoc-bike-baked';
  return { m, uTail, uHead };
}

/** wheel group: hi = torus tyre + rim + spokes + disc, lo (> 40 m) = two cylinders. Spins about X. */
function makeWheel(s: BikeSpec, chop: boolean, c: Ctx, hero?: ReturnType<typeof heroBike> | null): THREE.Group {
  const g = new THREE.Group(), r = s.r, w = s.fat, t = Math.min(w * 0.5, r * 0.36), R = r - t;
  const hi = new Parts(c);
  hi.add(M.tyre, T(new THREE.TorusGeometry(R, t, 9, 26), [0, 0, 0], [0, Math.PI / 2, 0]));
  const rr = R - t * 0.55;
  hi.add(chop ? M.chrome : M.alloy, cyl(rr, rr, w * 0.55, [0, 0, 0], [0, 0, Math.PI / 2], 18), cyl(0.045, 0.045, w * 1.05, [0, 0, 0], [0, 0, Math.PI / 2], 8));
  const n = chop ? 16 : 5;
  for (let i = 0; i < n; i++) { // radial spokes: a box along local Y rotated about X, centred half-way out
    const a = (i / n) * Math.PI * 2;
    hi.add(chop ? M.chrome : M.alloy, T(new THREE.BoxGeometry(chop ? 0.012 : 0.03, rr * 0.5, chop ? 0.012 : 0.045), [0, Math.cos(a) * rr * 0.25, Math.sin(a) * rr * 0.25], [a, 0, 0]));
  }
  // brake disc (+ second one on the chopper's rear? only front + rear single discs on the left = +X side)
  hi.add(M.disc, T(new THREE.RingGeometry(rr * 0.45, rr * 0.8, 20), [w * 0.3, 0, 0], [0, Math.PI / 2, 0]));
  const lo = new Parts(c);
  lo.add(M.tyre, cyl(r, r, w, [0, 0, 0], [0, 0, Math.PI / 2], 10)).add(chop ? M.chrome : M.alloy, cyl(r * 0.62, r * 0.62, w * 1.02, [0, 0, 0], [0, 0, Math.PI / 2], 8));
  const lod = new THREE.LOD(); lod.addLevel(hero ? hero.wheel() : hi.build(), 0); lod.addLevel(hero ? calmUv(lo.build('flat')) : lo.build('flat'), 40); lod.addLevel(new THREE.Object3D(), 85); g.add(lod);
  return g;
}

export function buildBikeModelNew(s: BikeSpec, color: number): BikeModel {
  const chop = s.id === 'chopper';
  const paint = new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.28 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1208, emissiveIntensity: 0.6 });
  const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2cc, emissiveIntensity: 0.3 });
  const axleY = -0.11, group = new THREE.Group();
  const bk = makeBaked(), ctx: Ctx = { baked: bk.m, paint, tail, head };
  // Bike.sync writes tail/head.emissiveIntensity every frame: forward those to the baked material's uniforms (the two materials themselves are never drawn)
  Object.defineProperty(tail, 'emissiveIntensity', { get: () => bk.uTail.value, set: (v: number) => { bk.uTail.value = v; } });
  Object.defineProperty(head, 'emissiveIntensity', { get: () => bk.uHead.value, set: (v: number) => { bk.uHead.value = v; } });
  const core = new Parts(ctx), detail = new Parts(ctx);
  let hero: ReturnType<typeof heroBike> | null = null;
  if (HERO_BIKES) try { hero = heroBike(s, bk.m, paint, M.glass); dressBaked(bk.m); } catch (e) { hero = null; console.error('[herobikes]', e); }
  const wheelF = makeWheel(s, chop, ctx, hero), wheelR = makeWheel(s, chop, ctx, hero);
  wheelR.position.set(0, axleY, -s.zr); group.add(wheelR);

  // ---------------- static frame side ----------------
  const pivot = new THREE.Vector3(0, -0.02, -0.3);
  for (const sx of [-1, 1]) {
    detail.add(M.black, strut(new THREE.Vector3(sx * 0.09, 0.0, -0.3), new THREE.Vector3(sx * 0.09, axleY, -s.zr), 0.025)); // swingarm
    detail.add(M.black, tube(chop ? [[sx * 0.07, 0.44, 0.38], [sx * 0.07, 0.2, 0.15], [sx * 0.07, 0.02, -0.12], [sx * 0.07, 0.0, -0.3]] : [[sx * 0.1, 0.42, 0.4], [sx * 0.12, 0.3, 0.1], [sx * 0.11, 0.1, -0.15], [sx * 0.1, -0.02, -0.3]], 0.024));
  }
  detail.add(M.black, strut(new THREE.Vector3(0, 0.3, -0.45), pivot.clone().add(new THREE.Vector3(0, 0.1, 0)), 0.02)); // shock
  core.add(M.engine, box(0.3, 0.3, 0.42, [0, -0.04, 0.05]));
  if (chop) {
    for (const a of [-0.45, 0.45]) {
      core.add(M.engine, cyl(0.075, 0.075, 0.3, [0, 0.17, 0.05 + Math.sin(a) * 0.08], [a, 0, 0], 10));
      detail.add(M.engine, ...[0.05, 0.12, 0.19, 0.26].map((h) => cyl(0.088, 0.088, 0.012, [0, 0.07 + h * Math.cos(a), 0.05 + Math.sin(a) * (0.08 + h)], [a, 0, 0], 10)));
    }
    detail.add(M.chrome, box(0.15, 0.1, 0.2, [0, -0.1, 0.1]));
  } else {
    core.add(M.engine, box(0.28, 0.16, 0.3, [0, 0.15, 0.14], [-0.35, 0, 0]));
    for (const sx of [-0.1, -0.035, 0.035, 0.1]) detail.add(M.chrome, cyl(0.016, 0.016, 0.34, [sx * 1.0, -0.17, 0.07], [Math.PI / 2, 0, 0], 6)); // header pipes
  }

  if (chop) {
    core.add(paint, T(new THREE.SphereGeometry(1, 20, 14), [0, 0.36, 0.2], [0, 0, 0], [0.15, 0.12, 0.3]));              // teardrop tank
    core.add(paint, arc(s.r + 0.05, 0.03, Math.PI * 0.8, Math.PI * 0.15, 5, [0, axleY, -s.zr])); // fat rear fender
    core.add(M.seat, box(0.28, 0.07, 0.42, [0, s.seatY - 0.02, -0.3]));
    detail.add(M.chrome, tube([[0.1, s.seatY, -0.5], [0.12, 0.52, -0.72], [0.0, 0.58, -0.76], [-0.12, 0.52, -0.72], [-0.1, s.seatY, -0.5]], 0.014)); // sissy bar
    for (const sx of [-1, 1]) detail.add(M.chrome, cyl(0.06, 0.06, 0.09, [sx * 0.25, 0.08, -0.55], [0, 0, Math.PI / 2], 10));      // saddlebag-style fender studs
    // two straight drag pipes on the right (-X)
    detail.add(M.chrome, tube([[-0.14, 0.12, 0.2], [-0.2, -0.04, 0.1], [-0.24, -0.06, -0.3], [-0.24, -0.05, -0.85]], 0.05), tube([[-0.12, 0.1, 0.12], [-0.17, -0.12, 0.02], [-0.2, -0.13, -0.3], [-0.2, -0.12, -0.8]], 0.045));
    core.add(tail, box(0.12, 0.05, 0.04, [0, 0.3, -s.zr - s.r * 0.9]));
    detail.add(M.black, box(0.2, 0.012, 0.11, [0, 0.13, -s.zr - s.r * 0.85 - 0.02])); // plate
  } else {
    // tank + seat hump + tail in one side-profile shell
    core.add(paint, shell([[0.42, 0.33], [0.4, 0.46], [0.3, 0.535], [0.06, 0.54], [-0.04, 0.46], [-0.1, 0.34], [-0.5, 0.345], [-0.82, 0.44], [-0.94, 0.45], [-0.93, 0.39], [-0.72, 0.27], [-0.1, 0.25]], 0.3, 0.035));
    core.add(M.seat, box(0.24, 0.04, 0.46, [0, s.seatY - 0.005, -0.28]));
    core.add(paint, shell([[0.66, 0.3], [0.62, 0.44], [0.5, 0.58], [0.33, 0.56], [0.28, 0.4], [0.3, 0.26], [0.5, 0.22]], 0.3, 0.03)); // fairing / nose
    core.add(M.glass, T(new THREE.PlaneGeometry(0.24, 0.2), [0, 0.64, 0.43], [-0.95, 0, 0]));
    core.add(head, box(0.2, 0.07, 0.05, [0, 0.4, 0.665]));
    core.add(tail, box(0.18, 0.05, 0.04, [0, 0.43, -0.945]));
    detail.add(M.black, box(0.2, 0.1, 0.012, [0, 0.33, -0.9], [0.5, 0, 0]));                                                        // plate hugger
    for (const sx of [-1, 1]) { detail.add(M.amber, box(0.05, 0.03, 0.03, [sx * 0.15, 0.42, -0.93])); detail.add(M.black, strut(new THREE.Vector3(sx * 0.15, 0.36, -0.5), new THREE.Vector3(sx * 0.13, 0.29, -0.15), 0.014)); }
    detail.add(M.chrome, cyl(0.055, 0.04, 0.55, [-0.2, 0.03, -0.45], [Math.PI / 2, 0, 0], 10), cyl(0.056, 0.056, 0.01, [-0.2, 0.03, -0.73], [Math.PI / 2, 0, 0], 10)); // underseat can
    detail.add(M.black, arc(s.r + 0.03, 0.02, Math.PI * 0.7, Math.PI * 0.15, 4, [0, axleY, -s.zr]));  // rear hugger
  }

  // ---------------- steering fork (rotates about the head tube; Bike.sync moves wheelF.y) ----------------
  const fork = new THREE.Group(), head0 = new THREE.Vector3(0, chop ? 0.52 : 0.46, chop ? 0.42 : 0.46);
  fork.position.copy(head0);
  const axle = new THREE.Vector3(0, axleY, s.zf).sub(head0), fp = new Parts(ctx);
  for (const sx of [-1, 1]) {
    fp.add(M.chrome, strut(new THREE.Vector3(sx * 0.09, 0, 0), axle.clone().add(new THREE.Vector3(sx * 0.09, 0.12, 0)), 0.026, 8));
    fp.add(M.black, strut(new THREE.Vector3(sx * 0.09, -0.02, 0.0), new THREE.Vector3(sx * 0.09, -0.02 + (axle.y + 0.14) * 0.45, axle.z * 0.45), 0.034, 8)); // upper tubes
  }
  fp.add(M.black, box(0.22, 0.04, 0.07, [0, 0.0, 0]));                                    // triple clamp
  fp.add(paint, box(0.15, 0.03, s.r * 1.8, [0, axle.y + s.r + 0.06, axle.z - 0.02]));     // front mudguard
  if (chop) {
    for (const sx of [-1, 1]) {
      fp.add(M.chrome, tube([[sx * 0.08, 0.04, -0.02], [sx * 0.2, 0.16, -0.04], [sx * 0.31, 0.34, -0.02], [sx * 0.34, 0.4, -0.04]], 0.014));
      fp.add(M.black, cyl(0.02, 0.02, 0.11, [sx * 0.34, 0.4, -0.06], [Math.PI / 2, 0, 0], 8));
      fp.add(M.chrome, T(new THREE.SphereGeometry(0.035, 8, 6), [sx * 0.3, 0.46, 0.0], [0, 0, 0], [1.4, 0.9, 0.9]), strut(new THREE.Vector3(sx * 0.33, 0.4, -0.04), new THREE.Vector3(sx * 0.3, 0.45, 0.0), 0.007, 5));
    }
    fp.add(M.chrome, T(new THREE.SphereGeometry(0.1, 14, 10), [0, 0.0, 0.2]));
    fp.add(head, T(new THREE.SphereGeometry(0.075, 12, 8), [0, 0.0, 0.272], [0, 0, 0], [1, 1, 0.5]));
  } else {
    for (const sx of [-1, 1]) {
      fp.add(M.black, tube([[sx * 0.08, 0.06, 0.0], [sx * 0.2, 0.1, -0.03], [sx * 0.3, 0.1, -0.05]], 0.014), cyl(0.018, 0.018, 0.09, [sx * 0.33, 0.1, -0.05], [0, 0, Math.PI / 2], 8));
      fp.add(M.black, strut(new THREE.Vector3(sx * 0.28, 0.12, 0.0), new THREE.Vector3(sx * 0.3, 0.2, 0.1), 0.007, 5), T(new THREE.SphereGeometry(0.04, 8, 6), [sx * 0.3, 0.21, 0.1], [0, 0, 0], [1.3, 0.8, 0.6])); // mirror
    }
    fp.add(M.black, box(0.12, 0.05, 0.07, [0, 0.12, 0.05], [-0.4, 0, 0]));              // clocks
  }
  const forkLod = new THREE.LOD(); forkLod.addLevel(hero ? hero.fork : fp.build(), 0); forkLod.addLevel(hero ? calmUv(fp.build('flat')) : fp.build('flat'), 25); forkLod.addLevel(new THREE.Object3D(), 85); fork.add(forkLod);
  wheelF.position.copy(axle); fork.add(wheelF);
  group.add(fork);

  // ---------------- static LOD group ----------------
  const hi = new THREE.Group(); if (hero) hi.add(hero.body); else hi.add(core.build(), detail.build());
  const lo = hero ? calmUv(core.build('flat')) : core.build('flat');
  const imp = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.5, 1.7), paint); imp.castShadow = false; imp.position.set(0, 0.25, 0.05);
  const lod = new THREE.LOD(); lod.addLevel(hi, 0); lod.addLevel(lo, 25); lod.addLevel(imp, 85); group.add(lod);
  group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = o.castShadow || !(o as THREE.Mesh).material || !((o as THREE.Mesh).material as THREE.Material).transparent; });
  group.userData.noLod = true;
  return { group, fork, wheelF, wheelR, tail, head, paint };
}
