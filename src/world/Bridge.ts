/**
 * Fortuna Bridge: suspension bridge from the south end of grid road x=-410 to Isla Fortuna's north bluff.
 * The road surface, W-beam rails and cat-eyes come from the rural road dressing (it is a GRADED highway); this file
 * builds the structure: approach viaduct + retaining-wall ramp, deck girder, parapets, anchorages, two 112 m towers,
 * main cables + hangers (instanced), deck lamps, cable "necklace" lights, teal tower uplights and aviation beacons,
 * plus Rapier colliders for the deck, parapets, towers, anchorages and piers.
 * Single deck front: this file owns only the deck, towers and cables. Direction gantries come solely from
 * BridgeGantry (one per tower), the only FORTUNA BRIDGE name sign from BridgePbr (south anchor), and no toll kit,
 * booths, banners or staff are built here - the south toll plaza and its staff live in BridgeTollBandit and
 * appear only while a toll run is live.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { SEA, terrainHeight } from './Layout';
import { GRADED } from './Heightfield';
import { BRIDGE as B } from './IslandLayout';
import { instanced, mat4, hook, baseHook, weatherHook } from './Materials';
import { glowMat } from './Coast';
import { addBeacons } from './Rooftops';
import { furniture } from './PropKit';
import { globalUniforms } from '../render/Gfx';
import { buildGantries } from './BridgeGantry';
import { mats } from '../render/Mats';
import type { RuralCtx } from './RuralWorld';

const CONC = 0xd8d2c6, CONC_D = 0xa9a398, ANCH = 0xa59e92, ANCH_D = 0x8a8479, STEEL = 0x4a5258, CABLE = 0x2f8f8a;

export function buildBridge(c: RuralCtx) {
  const road = GRADED.find((g) => g.def.name === 'Fortuna Bridge');
  if (!road) return;
  const zs = road.pts.map((p) => p[1]), ys = road.y;
  const deckY = (z: number) => {
    if (z <= zs[0]) return ys[0];
    const i = Math.min(zs.length - 2, Math.max(0, Math.floor((z - zs[0]) / 4)));
    const t = Math.min(1, Math.max(0, (z - zs[i]) / (zs[i + 1] - zs[i])));
    return ys[i] + (ys[i + 1] - ys[i]) * t;
  };
  const X = B.x;
  const boxes: THREE.Matrix4[] = [], boxC: THREE.Color[] = [];
  const col = (h: number) => new THREE.Color(h);
  const q = new THREE.Quaternion(), dir = new THREE.Vector3(), up = new THREE.Vector3(), Zv = new THREE.Vector3(0, 0, 1), Yv = new THREE.Vector3(0, 1, 0);
  /** centred box along the deck slope between z0..z1 at lateral offset lat; top at deck + top. */
  const deckBox = (z0: number, z1: number, lat: number, w: number, top: number, h: number, color: number, solid = false, visual = true) => {
    const y0 = deckY(z0) + top, y1 = deckY(z1) + top;
    dir.set(0, y1 - y0, z1 - z0); const len = dir.length(); dir.normalize();
    q.setFromUnitVectors(Zv, dir);
    up.set(0, 1, 0).applyQuaternion(q);
    const cx = X + lat, cy = (y0 + y1) / 2 - up.y * h / 2, cz = (z0 + z1) / 2 - up.z * h / 2;
    if (visual) { boxes.push(new THREE.Matrix4().compose(new THREE.Vector3(cx, cy, cz), q.clone(), new THREE.Vector3(w, h, len + 0.04))); boxC.push(col(color)); }
    if (solid) c.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, len / 2).setTranslation(cx, cy, cz).setRotation(q.clone()).setFriction(1.0));
  };
  const block = (x: number, y0: number, z: number, w: number, h: number, d: number, color: number, solid = true) => {
    boxes.push(mat4(x, y0 + h / 2, z, 0, w, h, d)); boxC.push(col(color));
    if (solid) c.world.createCollider(RAPIER.ColliderDesc.cuboid(w / 2, h / 2, d / 2).setTranslation(x, y0 + h / 2, z).setFriction(1.0));
  };

  // ---------------- deck: girder / retaining-wall ramp, walkway parapets, colliders ----------------
  const G = B.girder, SEG = 8;
  const zLand = B.anchorS + 2; // beyond this the deck sits on the island embankment
  for (let z = B.z0; z < B.zEnd - 0.1; z += SEG) {
    const z1 = Math.min(B.zEnd, z + SEG), ym = deckY((z + z1) / 2);
    const ground = Math.max(SEA - 0.3, terrainHeight(X, (z + z1) / 2));
    // deck slab visual (the asphalt ribbon sits 3.5 cm above it; none where coplanar with the ground). Physics: deckCollider()
    if (z1 <= zLand + 4 && ym > 0.25) deckBox(z, z1, 0, G * 2, 0, 0.6, CONC_D, false);
    if (z1 <= zLand) {
      if (ym - ground < 4.2) deckBox(z, z1, 0, G * 2 - 0.3, -0.02, Math.max(0.5, ym - ground + 0.6), CONC, false); // solid ramp (retaining walls)
      else {
        deckBox(z, z1, 0, G * 2 - 1.2, -0.02, 2.2, CONC, false);                  // box girder
        for (const s of [-1, 1]) deckBox(z, z1, s * (G - 0.35), 0.6, 0.1, 3.0, STEEL, false); // fascia stiffeners
      }
    }
    // walkway parapets: low concrete wall + steel handrail
    if (z >= 506 && z1 <= B.junction - 14) for (const s of [-1, 1]) { // (clear of the city's outer sidewalk and the island junction)
      deckBox(z, z1, s * (G - 0.25), 0.5, 0.9, 0.9, CONC, true);
      deckBox(z, z1, s * (G - 0.25), 0.12, 1.25, 0.1, STEEL, false);
    }
  }
  deckCollider(c, zs, ys, X, G, zLand + 4);
  // approach piers (two columns + cap) where the viaduct is high enough
  for (let z = 556; z < B.anchorN - 10; z += 28) {
    const y = deckY(z) - 2.2, g = Math.max(SEA - 6, terrainHeight(X, z) - 1);
    if (y - g < 4.4) continue;
    for (const s of [-1, 1]) block(X + s * 7.5, g, z, 2.4, y - g, 2.4, CONC);
    block(X, y - 1.4, z, G * 2 - 2, 1.4, 3, CONC, false);
  }

  // ---------------- anchorages + south abutment ----------------
  const yN = deckY(B.anchorN), yS = deckY(B.anchorS);
  const gN = Math.min(-2, terrainHeight(X, B.anchorN) - 1);
  block(X, gN, B.anchorN, G * 2 + 3, yN - 2.3 - gN, 40, ANCH);                  // under the deck
  for (const s of [-1, 1]) {
    const hx = X + s * (G + 4.6), out = hx + s * 4.2;
    block(hx, gN, B.anchorN, 8.4, yN + 6.5 - gN, 42, ANCH);                      // cable housings
    block(hx, yN + 6.5, B.anchorN - 6, 8.8, 1.2, 30, ANCH_D);          // cap (solid: you can stand on it)
    const gS = Math.min(terrainHeight(hx, B.anchorS) - 2, yS - 4);
    block(hx, gS, B.anchorS, 8.4, yS + 6.5 - gS, 34, ANCH);
    block(hx, yS + 6.5, B.anchorS + 5, 8.8, 1.2, 24, ANCH_D);
    // cable splay saddles where the main cables enter the housings (sloped steel hoods)
    for (const [z, y, dz] of [[B.anchorN + 15, yN + 6.5, 1], [B.anchorS - 12, yS + 6.5, -1]] as const) {
      block(X + s * B.cable + s * 0.6, y, z, 3.4, 1.6, 7, STEEL);
      block(X + s * B.cable + s * 0.6, y + 1.6, z - dz * 0.8, 2.6, 0.9, 5, 0x3a4147);
    }
    // maintenance doors + catwalk landings on the outer faces, string-course bands
    for (const [z, y] of [[B.anchorN + 8, yN - 3.2], [B.anchorS - 6, yS - 3.2]]) {
      block(out + s * 0.06, y, z, 0.14, 2.4, 1.5, 0x2b3035, false);
      block(out + s * 0.7, y - 0.25, z, 1.4, 0.25, 3.2, STEEL, false);
      block(out + s * 0.08, y + 2.4, z, 0.2, 0.18, 1.9, ANCH_D, false);
    }
    for (const [z, d, y0, y1] of [[B.anchorN, 42, gN, yN + 6.5], [B.anchorS, 34, gS, yS + 6.5]]) {
      for (let y = y0 + 4; y < y1 - 1; y += 5.5) block(out + s * 0.05, y, z, 0.12, 0.35, d + 0.1, ANCH_D, false);
    }
  }
  const zAb = B.anchorS - 22;
  block(X, SEA - 8, zAb, G * 2 + 4, deckY(zAb) - 0.4 - (SEA - 8), 16, CONC);     // abutment against the bluff

  // ---------------- towers ----------------
  const beacons: THREE.Matrix4[] = [], ph: number[] = [];
  const teal: THREE.Matrix4[] = [], warm: THREE.Matrix4[] = [];
  const navR: THREE.Matrix4[] = [], navG: THREE.Matrix4[] = [];
  const TOP = B.towerTop, L = B.leg;
  for (const tz of [B.towerN, B.towerS]) {
    const base = SEA - 11;
    block(X, base, tz, L * 2 + 12, 2.6 - base, 18, CONC_D);                     // caisson / fender
    // rubbing strake (black rubber band, solid) + timber fender piles + navigation lights at the caisson corners
    block(X, SEA + 0.15, tz, L * 2 + 12.6, 1.1, 18.6, 0x1c1d1e);
    for (let fx = -(L + 5.6); fx <= L + 5.6 + 0.1; fx += (L + 5.6) / 3) for (const sz of [-1, 1]) block(X + fx, SEA - 0.8, tz + sz * 9.35, 0.5, 3.6, 0.3, 0x5a4632, false);
    for (const sx of [-1, 1]) for (let fz = -7.5; fz <= 7.6; fz += 3.75) block(X + sx * (L + 6.35), SEA - 0.8, tz + fz, 0.3, 3.6, 0.5, 0x5a4632, false);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const nx = X + sx * (L + 5.6), nz = tz + sz * 8.4;
      block(nx, 2.6, nz, 0.25, 2.2, 0.25, 0x2b3035, false);
      (sx < 0 ? navR : navG).push(mat4(nx, 4.9, nz, 0, 0.42, 0.42, 0.42));
    }
    const secs: [number, number, number, number][] = [[2.6, 40, 4.0, 6.6], [40, 72, 3.6, 5.8], [72, 100, 3.2, 5.0], [100, TOP, 2.8, 4.4]];
    for (const s of [-1, 1]) {
      for (const [y0, y1, w, d] of secs) {
        block(X + s * L, y0, tz, w, y1 - y0, d, CONC);
        // teal uplight strips on the inner + outer faces above the deck
        const a = Math.max(y0, deckY(tz) + 3), b = y1 - 0.6;
        if (b > a) for (const f of [-1, 1]) teal.push(mat4(X + s * L + f * (w / 2 + 0.04), (a + b) / 2, tz, 0, 0.1, b - a, 0.5));
      }
      block(X + s * L, TOP, tz, 3.4, 1.6, 5.2, CONC_D);                            // saddle housing
      block(X + s * L, TOP + 1.6, tz, 2.2, 1.4, 3.4, CONC);
      beacons.push(mat4(X + s * L, TOP + 3.4, tz)); ph.push(s > 0 ? 0 : 0.5);
      beacons.push(mat4(X + s * (L + 1.9), 60, tz)); ph.push(0.25);
    }
    // portal struts (deco-stepped), one under the deck
    for (const [y, h] of [[deckY(tz) - 5.4, 3.0], [58, 4.0], [88, 3.4], [TOP - 5, 4.6]] as const) {
      block(X, y, tz, L * 2, h, 3.4, CONC);
      if (y > 50) block(X, y + h, tz, L * 2 - 6, 0.8, 2.6, CONC_D, false);
    }
    c.landmarks.push({ name: tz === B.towerN ? 'Fortuna Bridge North Tower' : 'Fortuna Bridge South Tower', position: new THREE.Vector3(X, TOP, tz) });
  }

  // ---------------- cables + hangers ----------------
  const cab: THREE.Matrix4[] = [], cabC: THREE.Color[] = [];
  const yCable = (z: number): number => {
    const dN = deckY(B.anchorN) + 6.5, dS = deckY(B.anchorS) + 6.5;
    if (z <= B.towerN) { const t = (z - B.anchorN) / (B.towerN - B.anchorN); return dN + (TOP - dN) * t - 10 * t * (1 - t); }
    if (z >= B.towerS) { const t = (z - B.towerS) / (B.anchorS - B.towerS); return TOP + (dS - TOP) * t - 9 * t * (1 - t); }
    const m = (B.towerN + B.towerS) / 2, hw = (B.towerS - B.towerN) / 2, low = deckY(m) + 4.2;
    return low + (TOP - low) * ((z - m) / hw) ** 2;
  };
  const seg = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number, color: number) => {
    dir.set(bx - ax, by - ay, bz - az); const len = dir.length(); dir.normalize();
    q.setFromUnitVectors(Yv, dir);
    cab.push(new THREE.Matrix4().compose(new THREE.Vector3((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), q.clone(), new THREE.Vector3(r, len, r)));
    cabC.push(col(color));
  };
  for (const s of [-1, 1]) {
    const cx = X + s * B.cable, lx = X + s * L;
    // cable plane bends out to sit on the tower saddles
    const xo = (z: number) => cx + (lx - cx) * Math.max(0, 1 - Math.min(Math.abs(z - B.towerN), Math.abs(z - B.towerS)) / 60);
    let pz = B.anchorN, py = yCable(pz), k = 0;
    for (let z = B.anchorN + 8; z <= B.anchorS + 0.1; z += 8) {
      const zz = Math.min(z, B.anchorS), y = yCable(zz);
      seg(xo(pz), py, pz, xo(zz), y, zz, 0.5, CABLE);
      if (++k % 2 === 0) warm.push(mat4(xo(zz), y + 0.55, zz, 0, 0.5, 0.5, 0.5));
      pz = zz; py = y;
    }
    for (let z = B.anchorN + 18; z < B.anchorS - 12; z += 12) {
      if (Math.abs(z - B.towerN) < 8 || Math.abs(z - B.towerS) < 8) continue;
      const yc = yCable(z), yd = deckY(z) + 0.4;
      if (yc - yd < 2.2) continue;
      seg(cx, yd, z, xo(z), yc, z, 0.09, 0x7a8a8c);
    }
  }
  const cylinder = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  c.group.add(instanced(cylinder, hook(mats.unique({ color: 0xffffff, metalness: 0.55, roughness: 0.38 }), 'bridge-cable-minw-v1', minWidthHook), cab, cabC, 'cast', 'bridge-cables'));

  // ---------------- deck lamps ----------------
  // light pools: one merged strip mesh that follows the deck every 2 m (no planar quads that could cut into the vertical
  // curve), elliptical falloff (1 - d^2)^2 reaching exactly zero at the border, clipped to the parapets
  const pp: number[] = [], pu: number[] = [], pc: number[] = [];
  const pool = (zc: number, lc: number, rl: number, ra: number, color: number, k: number) => {
    const col = new THREE.Color(color).multiplyScalar(k), l0 = Math.max(lc - rl, -(G - 0.55)), l1 = Math.min(lc + rl, G - 0.55);
    const n = Math.ceil((ra * 2) / 2);
    for (let i = 0; i < n; i++) {
      const za = zc - ra + (i * 2 * ra) / n, zb = zc - ra + ((i + 1) * 2 * ra) / n;
      const q = [[l0, za], [l0, zb], [l1, zb], [l0, za], [l1, zb], [l1, za]]; // CCW seen from above (front face up)
      for (const [l, zz] of q) { pp.push(X + l, deckY(zz) + 0.12, zz); pu.push((l - lc) / rl, (zz - zc) / ra); pc.push(col.r, col.g, col.b); }
    }
  };
  const poles: THREE.Matrix4[] = [];
  for (let z = B.z0 + 30; z < B.zEnd - 6; z += 36) for (const s of [-1, 1]) {
    const y = deckY(z), px = X + s * (G - 0.9);
    poles.push(mat4(px, y + 0.03, z, s * Math.PI / 2));
    const hx = px - s * 2.4;
    warm.push(mat4(hx, y + 8.08, z, 0, 0.9, 0.08, 0.36));
    c.lamps.push(new THREE.Vector3(hx, y + 8.15, z));
    // soft elliptical warm pool draped on the deck profile (overlaps the next lamp's pool) + faint cool wash on the walkway
    pool(z, s * 6.2, 7.8, 19, 0xffd9a0, 0.2);
    pool(z, s * (G - 1.4), 2.6, 9, 0xcfe0ff, 0.06);
    c.world.createCollider(RAPIER.ColliderDesc.cylinder(4.1, 0.14).setTranslation(px, y + 4.1, z));
  }
  c.group.add(instanced(furniture.lampPost(), mats.std({ vertexColors: true, roughness: 0.42, metalness: 0.75 }), poles, undefined, 'cast', 'bridge-lamps'));
  {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(pu, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { uNight: globalUniforms.uNight }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
      vertexShader: 'attribute vec3 color; varying vec2 vUv; varying vec3 vC; void main(){ vUv = uv; vC = color; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform float uNight; varying vec2 vUv; varying vec3 vC; void main(){ float d2 = dot(vUv, vUv); float a = max(0.0, 1.0 - d2); a *= a * (0.6 + 0.4 * a); gl_FragColor = vec4(vC * a * uNight, 1.0); }',
    }));
    m.name = 'bridge-light-pools'; m.renderOrder = 2; m.matrixAutoUpdate = false;
    c.group.add(m);
  }

  const unit = new THREE.BoxGeometry(1, 1, 1);
  c.group.add(instanced(unit, hook(mats.unique({ color: 0xffffff, roughness: 0.82 }), 'bridge-concrete-v2', baseHook, weatherHook({ amt: 0.22, streak: 0, contact: 0.25, contactH: 1.6, contactY: 0.4 }), concreteHook), boxes, boxC, 'both', 'bridge-structure'));
  c.group.add(instanced(unit, glowMat(1.0, 0.86, 0.62, 5.0), warm, undefined, 'none', 'bridge-lights'));
  c.group.add(instanced(unit, glowMat(0.25, 0.85, 0.95, 3.2), teal, undefined, 'none', 'bridge-uplights'));
  c.group.add(instanced(unit, glowMat(1.0, 0.12, 0.08, 6.0), navR, undefined, 'none', 'bridge-nav-lights-red'));
  c.group.add(instanced(unit, glowMat(0.15, 1.0, 0.35, 6.0), navG, undefined, 'none', 'bridge-nav-lights-green'));
  addBeacons(c.group, 'bridge-aviation-lights', beacons, ph);
  buildGantries(c, deckY); // the one and only gantry build: two tower gantries, owned by BridgeGantry.ts
  c.landmarks.push({ name: 'Fortuna Bridge', position: new THREE.Vector3(X, deckY(1190), 1190) });
  c.pois.push({ name: 'Fortuna Bridge', x: X, z: 1190, kind: 'bridge' });
}

/**
 * One continuous drivable trimesh for the deck (FIX_INTERNAL_EDGES: no ghost bumps at segment joints). It starts 12 m inside
 * the city ring road 5 cm under the city ground, so the surface emerges from the street at the mouth with no lip or face.
 */
function deckCollider(c: RuralCtx, zs: ArrayLike<number>, ys: ArrayLike<number>, X: number, G: number, zEnd: number) {
  const samp: [number, number][] = [[zs[0] - 12, -0.05], [zs[0] - 6, -0.05], [zs[0], -0.03]];
  for (let i = 1; i < zs.length && zs[i - 1] < zEnd; i++) samp.push([zs[i], ys[i]]);
  const v: number[] = [], idx: number[] = [];
  for (const [z, y] of samp) v.push(X - G, y, z, X + G, y, z, X - G, y - 0.6, z, X + G, y - 0.6, z);
  for (let k = 0; k + 1 < samp.length; k++) {
    const a = k * 4, b = a + 4;
    idx.push(a, b, a + 1, a + 1, b, b + 1);             // top (normal +y)
    idx.push(a, a + 2, b, b, a + 2, b + 2);             // west side
    idx.push(a + 1, b + 1, a + 3, a + 3, b + 1, b + 3); // east side
    idx.push(a + 2, a + 3, b + 2, b + 2, a + 3, b + 3); // underside
  }
  c.world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(v), new Uint32Array(idx), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(1.0));
}

/** Cables/hangers keep a minimum on-screen width (~1.5 px): radius grows with camera distance, so they never dash out. */
const minWidthHook = (s: THREE.WebGLProgramParametersWithUniforms) => {
  s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
    #ifdef USE_INSTANCING
    { vec3 hbC = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      float hbR = length(instanceMatrix[0].xyz);
      transformed.xz *= max(1.0, distance(hbC, cameraPosition) * 0.0008 / hbR); }
    #endif`);
};

/** Cast-concrete look: formwork panel joints (4 x 3 m), darker splash zone near the sea and soft rain streaks. */
const concreteHook = (s: THREE.WebGLProgramParametersWithUniforms) => {
  s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
    { vec3 an = abs(vHbN);
      vec2 f = an.y > 0.5 ? vHbW.xz : vec2(an.x > 0.5 ? vHbW.z : vHbW.x, vHbW.y);
      vec2 dm = (0.5 - abs(fract(f / vec2(4.0, 3.0)) - 0.5)) * vec2(4.0, 3.0);
      vec2 aa = fwidth(f) * 1.2 + 0.001;
      float joint = max(1.0 - smoothstep(0.03, 0.03 + aa.x, dm.x), 1.0 - smoothstep(0.03, 0.03 + aa.y, dm.y)) * step(an.y, 0.5);
      float splash = 1.0 - smoothstep(-1.0, 5.0, vHbW.y);
      float streak = an.y < 0.5 ? smoothstep(0.45, 0.8, hbFbm(vec2(f.x * 0.6, vHbW.y * 0.025))) * 0.16 : 0.0;
      diffuseColor.rgb *= (1.0 - 0.38 * joint) * (1.0 - 0.32 * splash) * (1.0 - streak); }`);
};
