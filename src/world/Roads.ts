import { drawCracks, drawTarSeal } from './RoadCracks';
import * as THREE from 'three';
import { BLOCK, ROAD, PITCH, HALF, SLAB, OUTER, KERB, CANAL, rng, type Rng } from './Layout';
import { SPUR_X } from './RuralLayout';
import { GLSL_PAVE } from './DistrictStyle';
import { cityArt } from './CityArt';
import { GLSL_LAWN, GLSL_LAWN_GRAIN, GLSL_HOUSE_LAWN, houseBits } from './Lawn';
import { pbrMaterial, hook, baseHook, worldUVHook, wetHook, macroVariationHook, texDiff, instanced, addChunked, mat4, canvasTex } from './Materials';

/** GLSL: distance (m) from a point to the nearest road kerb, positive on slabs; rounded 3 m block corners. */
const GLSL_KERB = /* glsl */ `
float hbKerbDist(vec2 p){
  vec2 k = clamp(floor(p / ${PITCH.toFixed(1)} + 0.5), -${HALF.toFixed(1)}, ${HALF.toFixed(1)}) * ${PITCH.toFixed(1)};
  vec2 a = abs(p - k) - ${(ROAD / 2).toFixed(2)};
  if (a.x < 3.0 && a.y < 3.0 && a.x > -1.0 && a.y > -1.0) return 3.0 - length(vec2(3.0) - a);
  return min(a.x, a.y);
}
/** signed distance from the nearest road centre line on each axis (only meaningful inside the grid) */
vec2 hbRoadLocal(vec2 p){
  vec2 k = clamp(floor(p / ${PITCH.toFixed(1)} + 0.5), -${HALF.toFixed(1)}, ${HALF.toFixed(1)}) * ${PITCH.toFixed(1)};
  return p - k;
}`;

/** Neon Strip at night: the coloured light of the fronts lies on pavement and road, stronger when wet (?district=0). k = strength at this point. */
const spillGlsl = (k: string) => (cityArt.district ? `#include <emissivemap_fragment>
        if (uNight > 0.01 && vHbW.x > -4.0 && vHbW.z > -4.0 && vHbW.z < 275.0 && dot(vHbW.xz, vHbW.xz) > 21000.0 && dot(vHbW.xz, vHbW.xz) < 137000.0 && vHbN.y > 0.5) {
          float sn = hbN2(vHbW.xz * 0.055 + 3.7), sm2 = hbN2(vHbW.xz * 0.16 + 9.1);
          vec3 spc = mix(vec3(1.0, 0.13, 0.5), vec3(0.08, 0.75, 1.0), smoothstep(0.42, 0.58, sn));
          totalEmissiveRadiance += spc * uNight * (${k}) * smoothstep(0.3, 0.8, sm2) * (0.7 + 1.1 * uWet) * (diffuseColor.rgb + 0.03);
        }` : '#include <emissivemap_fragment>');

/** The one road surface (no see-through sheets on top: they hide paint and crossings). Asphalt with real PBR maps, tyre wear in wheel paths, gutters, repair patches and wetness. */
function asphaltMaterial(): THREE.MeshStandardMaterial {
  const mat = pbrMaterial('asphalt_02', { color: 0xc0c0c0, normalScale: 0.9 });
  const patch = texDiff('road_damaged_clean');
  return hook(mat, 'asphalt-v6' + (cityArt.district ? 'n' : ''), baseHook, worldUVHook(1 / 5.5), macroVariationHook(0.22, 0.01), (s) => {
    s.uniforms.tPatch = { value: patch };
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D tPatch;\n${GLSL_KERB}\nfloat hbWear; float hbGutter;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          // canal cut-out (storm drain) except where roads bridge it
          vec2 rl = hbRoadLocal(vHbW.xz);
          bool onRoadX = abs(rl.x) < ${(ROAD / 2 + 0.01).toFixed(2)};
          if (vHbW.z > ${(CANAL.z - CANAL.half).toFixed(1)} && vHbW.z < ${(CANAL.z + CANAL.half).toFixed(1)} && vHbW.x > ${(CANAL.x0 - 30).toFixed(1)} && vHbW.x < ${(CANAL.x1 + 30).toFixed(1)} && !onRoadX) discard;
          // repair patches: blend the damaged-road texture in rectangular-ish blobs
          float pn = hbN2(floor(vHbW.xz / 3.0) * 0.37 + 7.0) * hbN2(vHbW.xz * 0.045);
          vec3 pc = dot(texture2D(tPatch, vHbW.xz / 4.0).rgb, vec3(0.2126, 0.7152, 0.0722)) * vec3(1.02, 1.0, 0.97); // the photo is earth-brown: keep its grain only
          diffuseColor.rgb = mix(diffuseColor.rgb, pc * 0.95, smoothstep(0.34, 0.36, pn) * 0.85);
          // wheel-path wear: lanes centred 2.2/6.4 m from the road centre, wheels at +-0.8 m
          float wx = 0.0, wz = 0.0;
          vec2 a = abs(rl);
          for (int i = 0; i < 2; i++) {
            float lc = i == 0 ? 2.2 : 6.4;
            wx += smoothstep(0.55, 0.0, abs(abs(a.x - lc) - 0.8));
            wz += smoothstep(0.55, 0.0, abs(abs(a.y - lc) - 0.8));
          }
          bool inX = a.x < 9.0, inZ = a.y < 9.0;
          hbWear = (inX && !inZ ? wx : 0.0) + (inZ && !inX ? wz : 0.0);
          hbWear *= 0.6 + 0.4 * hbN2(vHbW.xz * 0.3);
          diffuseColor.rgb *= 1.0 - hbWear * 0.16;
          // gutters: darker, dirtier strip along the kerb
          float kd = -hbKerbDist(vHbW.xz);
          hbGutter = smoothstep(0.9, 0.1, kd) * step(0.0, kd);
          diffuseColor.rgb *= 1.0 - hbGutter * 0.3;
          // intersections: slightly darker, oily centre box
          float ix = step(a.x, 9.0) * step(a.y, 9.0);
          diffuseColor.rgb *= 1.0 - ix * 0.08 * hbN2(vHbW.xz * 0.2);
          diffuseColor.rgb *= 1.0 - 0.3 * smoothstep(180.0, 650.0, distance(vHbW, cameraPosition)); // from far away: no shadows, joints or dirt are left in the picture, so the ground itself is darker
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor * (1.0 - hbWear * 0.18) * (1.0 - hbGutter * 0.15), 0.05, 1.0);`)
      .replace('#include <emissivemap_fragment>', spillGlsl('0.22 + 0.5 * smoothstep(5.0, 0.0, -hbKerbDist(vHbW.xz))'));
  }, wetHook(1.25));
}

/** Sidewalk slab: concrete pavers on the 4.5 m sidewalk, granite kerb stones on the edge, plaza paving inside. */
function slabMaterial(houses: { x: number; z: number }[]): THREE.MeshStandardMaterial {
  const mat = pbrMaterial('concrete_pavement', { color: 0xc4c0b8, normalScale: 0.8 });
  const lot = texDiff('pavement_03');
  return hook(mat, 'slab-v10' + (cityArt.district ? 'n' : ''), baseHook, worldUVHook(1 / 3.0), macroVariationHook(0.12, 0.02), (s) => {
    s.uniforms.tLot = { value: lot };
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D tLot;\n${GLSL_KERB}\nfloat hbKerb; float hbPaveR = -1.0; float hbLawn = 0.0;`)
      .replace('void main() {', `${GLSL_PAVE}\n${houseBits(houses)}\n${GLSL_LAWN}\n${GLSL_LAWN_GRAIN}\n${GLSL_HOUSE_LAWN}\nvoid main() {`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        {
          float d = hbKerbDist(vHbW.xz);
          float side = 1.0 - step(0.5, vHbN.y);
          hbKerb = max(side, step(d, 0.32));
          // district paving on the sidewalk itself (DistrictStyle.ts); lot interiors keep the plaza pavers
          if (d < 4.6 && side < 0.5) diffuseColor.rgb = hbPave(vHbW.xz, d, diffuseColor.rgb, hbPaveR);
          vec3 lotc = texture2D(tLot, vHbW.xz / 4.0).rgb * vec3(1.02, 0.98, 0.92);
          diffuseColor.rgb = mix(diffuseColor.rgb, lotc, smoothstep(${'4.45'}, ${'4.6'}, d));
          if (d > 4.45 && side < 0.5) {
            hbLawn = hbLawnAt(vHbW.xz);
            if (hbLawn > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, hbLawnCol(vHbW.xz, hbLawnGrain(vHbW, cameraPosition)), hbLawn);
          }
          vec3 kerbc = vec3(0.44, 0.44, 0.425) * (0.85 + 0.3 * hbN2(vHbW.xz * vec2(1.3, 1.3) + vHbW.y * 4.0));
          // joints between kerb stones every 1.2 m
          float j = smoothstep(0.0, 0.03, abs(fract((vHbW.x + vHbW.z) / 1.2) - 0.5) - 0.47);
          kerbc *= 1.0 - j * 0.35;
          diffuseColor.rgb = mix(diffuseColor.rgb, kerbc, hbKerb);
          diffuseColor.rgb *= 1.0 - 0.3 * smoothstep(180.0, 650.0, distance(vHbW, cameraPosition)); // from far away: no shadows, joints or dirt are left in the picture, so the ground itself is darker
          diffuseColor.rgb *= 1.0 - smoothstep(0.06, 0.0, abs(d - 0.32)) * 0.4 * (1.0 - side);
          ${cityArt.calmNight ? `// pale pavement stays below the lit windows at night; dirt gathers along the house line and the kerb
          diffuseColor.rgb *= 1.0 - 0.42 * uNight * smoothstep(0.12, 0.5, dot(diffuseColor.rgb, vec3(0.333)));
          diffuseColor.rgb *= 1.0 - (1.0 - side) * (0.2 * smoothstep(3.7, 4.5, d) * (1.0 - smoothstep(4.6, 5.4, d)) + 0.12 * smoothstep(0.9, 0.35, d)) * (0.6 + 0.8 * hbN2(vHbW.xz * 0.7));` : ''}
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        if (hbPaveR > 0.0) roughnessFactor = hbPaveR;
        roughnessFactor = mix(mix(roughnessFactor, 0.7, hbKerb), 0.95, hbLawn);`)
      .replace('#include <emissivemap_fragment>', spillGlsl('0.12 + 0.6 * smoothstep(0.3, 4.6, hbKerbDist(vHbW.xz)) * (1.0 - smoothstep(4.6, 9.0, hbKerbDist(vHbW.xz)))'));
  }, wetHook(0.8));
}

/** Rounded-corner slab geometry (64 x 64, 3 m kerb radius) with a small kerb bevel. Origin at slab centre, y 0..SLAB. */
function roundedSlabGeo(size: number, r: number): THREE.BufferGeometry {
  const b = 0.035, h = size / 2 - b;
  const sh = new THREE.Shape();
  sh.moveTo(-h + r, -h);
  sh.lineTo(h - r, -h); sh.quadraticCurveTo(h, -h, h, -h + r);
  sh.lineTo(h, h - r); sh.quadraticCurveTo(h, h, h - r, h);
  sh.lineTo(-h + r, h); sh.quadraticCurveTo(-h, h, -h, h - r);
  sh.lineTo(-h, -h + r); sh.quadraticCurveTo(-h, -h, -h + r, -h);
  const g = new THREE.ExtrudeGeometry(sh, { depth: SLAB - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 5 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, b, 0);
  g.computeVertexNormals();
  return g;
}

// ---------- decal atlas (8 x 4 cells of 256 px) ----------
export const DECAL = {
  arrowStraight: 0, arrowLeft: 1, arrowRight: 2, arrowStraightRight: 3, arrowStraightLeft: 4,
  textBus: 5, textTaxi: 6, textStop: 7, textSlow: 8, textOnly: 9, textXing: 10,
  manhole: 16, manhole2: 17, patch: 18, oil: 19, oil2: 20, crack: 21, drain: 22, skid: 23, tar: 24,
  tactile: 25, vault: 26, stain: 27, puddle: 28,
};
const PAINT_CELLS = 16;

function decalAtlas(): THREE.CanvasTexture {
  const C = 256;
  return canvasTex(C * 8, C * 4, (g) => {
    g.clearRect(0, 0, C * 8, C * 4);
    const cell = (i: number, f: () => void) => { g.save(); g.translate((i % 8) * C, Math.floor(i / 8) * C); f(); g.restore(); };
    const paint = 'rgba(236,236,228,1)';
    // arrows (pointing up = forward). Drawn thin; quads are ~1.6 x 5 m
    const stem = (x: number, y0: number, y1: number) => g.fillRect(x - 14, y0, 28, y1 - y0);
    const head = (x: number, y: number, dir: number) => { g.beginPath(); if (dir === 0) { g.moveTo(x, y - 60); g.lineTo(x + 46, y); g.lineTo(x - 46, y); } else { g.moveTo(x + dir * 62, y); g.lineTo(x, y - 40); g.lineTo(x, y + 40); } g.closePath(); g.fill(); };
    const arrows: [number, () => void][] = [
      [0, () => { stem(128, 80, 250); head(128, 82, 0); }],
      [1, () => { stem(150, 110, 250); g.fillRect(70, 96, 94, 28); head(70, 110, -1); }],
      [2, () => { stem(106, 110, 250); g.fillRect(92, 96, 94, 28); head(186, 110, 1); }],
      [3, () => { stem(110, 70, 250); head(110, 72, 0); g.fillRect(110, 150, 70, 26); head(180, 163, 1); }],
      [4, () => { stem(146, 70, 250); head(146, 72, 0); g.fillRect(76, 150, 70, 26); head(76, 163, -1); }],
    ];
    for (const [i, f] of arrows) cell(i, () => { g.fillStyle = paint; f(); });
    const text = (i: number, t: string, color = paint) => cell(i, () => {
      g.fillStyle = color; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = 'bold 96px Arial, Helvetica, sans-serif';
      g.save(); g.translate(128, 128); g.scale(Math.min(1, 236 / g.measureText(t).width), 2.2); g.fillText(t, 0, 4); g.restore();
    });
    text(5, 'BUS'); text(6, 'TAXI'); text(7, 'STOP'); text(8, 'SLOW'); text(9, 'ONLY'); text(10, 'X-ING');
    // grime / utility decals (row 2+)
    cell(16, () => { // manhole
      g.fillStyle = 'rgba(40,40,42,1)'; g.beginPath(); g.arc(128, 128, 118, 0, 7); g.fill();
      g.strokeStyle = 'rgba(85,85,88,1)'; g.lineWidth = 10; g.beginPath(); g.arc(128, 128, 104, 0, 7); g.stroke();
      g.lineWidth = 5; for (let k = -4; k <= 4; k++) { g.beginPath(); g.moveTo(40, 128 + k * 18); g.lineTo(216, 128 + k * 18); g.stroke(); }
    });
    cell(17, () => { // manhole 2 (hex pattern)
      g.fillStyle = 'rgba(52,50,48,1)'; g.beginPath(); g.arc(128, 128, 118, 0, 7); g.fill();
      g.fillStyle = 'rgba(78,76,72,1)';
      for (let y = 30; y < 230; y += 22) for (let x = 30; x < 230; x += 22) if ((x - 128) ** 2 + (y - 128) ** 2 < 95 ** 2) g.fillRect(x + ((y / 22) % 2) * 11, y, 12, 12);
    });
    cell(18, () => { g.fillStyle = 'rgba(28,28,30,0.85)'; g.fillRect(14, 30, 228, 196); g.strokeStyle = 'rgba(15,15,15,0.9)'; g.lineWidth = 6; g.strokeRect(14, 30, 228, 196); });
    const blot = (i: number, a: number, n: number) => cell(i, () => {
      for (let k = 0; k < n; k++) {
        const x = 128 + (Math.sin(k * 7.3 + i) * 60), y = 128 + Math.cos(k * 3.1 + i) * 60, r = 30 + ((k * 37) % 50);
        const gr = g.createRadialGradient(x, y, 0, x, y, r);
        gr.addColorStop(0, `rgba(8,8,10,${a})`); gr.addColorStop(1, 'rgba(8,8,10,0)');
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
    });
    blot(19, 0.55, 7); blot(20, 0.4, 12);
    cell(21, () => drawCracks(g)); // RoadCracks.ts
    cell(22, () => { // drain grate
      g.fillStyle = 'rgba(30,30,30,1)'; g.fillRect(20, 70, 216, 116);
      g.fillStyle = 'rgba(5,5,5,1)'; for (let x = 32; x < 230; x += 18) g.fillRect(x, 82, 9, 92);
    });
    cell(23, () => { // skid marks
      g.strokeStyle = 'rgba(10,10,10,0.6)'; g.lineWidth = 22;
      for (const o of [-40, 40]) { g.beginPath(); g.moveTo(128 + o, 250); g.bezierCurveTo(128 + o, 150, 128 + o + 30, 80, 128 + o + 60, 6); g.stroke(); }
    });
    cell(24, () => drawTarSeal(g));
    cell(25, () => { // tactile kerb-ramp pad: yellow with truncated domes
      g.fillStyle = 'rgba(214,170,40,1)'; g.fillRect(6, 6, 244, 244);
      for (let y = 20; y < 246; y += 22) for (let x = 20; x < 246; x += 22) {
        g.fillStyle = 'rgba(150,112,20,1)'; g.beginPath(); g.arc(x + 1.5, y + 1.5, 7, 0, 7); g.fill();
        g.fillStyle = 'rgba(236,196,70,1)'; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill();
      }
    });
    cell(26, () => { // steel utility vault cover (diamond plate + frame)
      g.fillStyle = 'rgba(70,72,74,1)'; g.fillRect(8, 8, 240, 240);
      g.fillStyle = 'rgba(104,106,108,1)'; g.fillRect(20, 20, 216, 216);
      g.fillStyle = 'rgba(62,64,66,1)';
      for (let y = 26; y < 232; y += 16) for (let x = 26 + ((y / 16) % 2) * 8; x < 232; x += 16) { g.save(); g.translate(x, y); g.rotate(((x + y) / 16) % 2 ? 0.8 : -0.8); g.fillRect(-5, -1.5, 10, 3); g.restore(); }
      g.fillStyle = 'rgba(40,40,42,1)'; g.fillRect(118, 6, 20, 244);
    });
    blot(27, 0.28, 9); // sidewalk stains / gum
    cell(28, () => { // puddle-ready low spot: soft dark dip (the decal wet hook turns it into standing water in rain)
      for (let k = 0; k < 5; k++) {
        const x = 128 + Math.sin(k * 2.1) * 46, y = 128 + Math.cos(k * 1.3) * 30, r = 60 + k * 9;
        const gr = g.createRadialGradient(x, y, 0, x, y, r); gr.addColorStop(0, 'rgba(14,16,18,0.5)'); gr.addColorStop(0.7, 'rgba(14,16,18,0.32)'); gr.addColorStop(1, 'rgba(14,16,18,0)');
        g.fillStyle = gr; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
      }
    });
  });
}

export interface RoadsOut { group: THREE.Group; }

/**
 * Builds asphalt, kerbed sidewalk slabs, paint markings and road decals.
 * slabBlocks: block (bi,bj) list that get a full rounded slab. extraSlabs: axis-aligned slab boxes [cx, cz, w, d].
 */
export function buildRoads(group: THREE.Group, R: Rng, slabBlocks: [number, number][], extraSlabs: [number, number, number, number][], houses: { x: number; z: number }[] = []) {
  // ---------- asphalt ----------
  const size = OUTER * 2;
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), asphaltMaterial());
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  ground.name = 'asphalt'; ground.userData.landmark = true; // ground: FrameBudgetGovernor must not hide it from far away (from Mount Havoc the streets were white: no road at all)
  group.add(ground);

  // ---------- slabs ----------
  const sMat = slabMaterial(houses);
  const slabM = slabBlocks.map(([bi, bj]) => mat4((bi + 0.5) * PITCH, 0, (bj + 0.5) * PITCH));
  addChunked(group, 'slabs', roundedSlabGeo(BLOCK, 3), sMat, slabM, undefined, 'receive');
  // outer ring sidewalk + odd strips
  // north strip is cut where the outskirts spurs leave the grid, east strip where the Bayline Ring joins z=+492
  const cuts = (c0: number, c1: number, gaps: [number, number][]): [number, number][] => {
    const out: [number, number][] = []; let a = c0;
    for (const [g0, g1] of gaps.sort((p, q) => p[0] - q[0])) { if (g0 > a) out.push([a, g0]); a = Math.max(a, g1); }
    if (c1 > a) out.push([a, c1]);
    return out;
  };
  const nz = -(KERB + OUTER) / 2, ex = (KERB + OUTER) / 2;
  const strips: [number, number, number, number][] = [
    ...cuts(-OUTER, OUTER, SPUR_X.map((x): [number, number] => [x - 5.6, x + 5.6])).map(([a, b]): [number, number, number, number] => [(a + b) / 2, nz, b - a, OUTER - KERB]),
    ...cuts(-OUTER, OUTER, [[-PITCH * 5 - 9.6, -PITCH * 5 + 9.6]]).map(([a, b]): [number, number, number, number] => [(a + b) / 2, (KERB + OUTER) / 2, b - a, OUTER - KERB]), // Fortuna Bridge mouth
    [-(KERB + OUTER) / 2, 0, OUTER - KERB, KERB * 2],
    ...cuts(-KERB, KERB, [[PITCH * HALF - 9.6, PITCH * HALF + 9.6]]).map(([a, b]): [number, number, number, number] => [ex, (a + b) / 2, OUTER - KERB, b - a]),
    ...extraSlabs,
  ];
  const box = new THREE.BoxGeometry(1, 1, 1); box.translate(0, 0.5, 0);
  group.add(instanced(box, sMat, strips.map(([x, z, w, d]) => mat4(x, 0, z, 0, w, SLAB, d)), undefined, 'receive', 'slab-strips'));

  buildMarkings(group, R, new Set(slabBlocks.map(([bi, bj]) => `${bi},${bj}`)));
}

function buildMarkings(group: THREE.Group, R: Rng, slabs: Set<string>) {
  const white: THREE.Matrix4[] = [], yellow: THREE.Matrix4[] = [];
  const decals: THREE.Matrix4[] = [], cells: number[] = [];
  const Y = 0.012;
  const addD = (x: number, z: number, yaw: number, w: number, l: number, cell: number) => { decals.push(mat4(x, Y + 0.002, z, yaw, w, 1, l)); cells.push(cell); };
  // sidewalk decals (only on full block slabs): sits on the slab top
  const R2 = rng(0x51de);
  const addS = (x: number, z: number, yaw: number, w: number, l: number, cell: number) => {
    if (!slabs.has(`${Math.floor(x / PITCH)},${Math.floor(z / PITCH)}`)) return;
    decals.push(mat4(x, SLAB + 0.004, z, yaw, w, 1, l)); cells.push(cell);
  };
  for (let k = -HALF; k <= HALF; k++) {
    for (let s = -HALF; s < HALF; s++) {
      const mid = (s + 0.5) * PITCH, len = BLOCK - 10;
      for (const horiz of [false, true]) {
        // P(a, b): a = cross-road coordinate, b = along-road coordinate
        const P = (a: number, b: number): [number, number] => (horiz ? [b, a] : [a, b]);
        const yawLine = horiz ? Math.PI / 2 : 0;
        const line = (a: number, b: number, w: number, l: number, arr: THREE.Matrix4[]) => { const [x, z] = P(a, b); arr.push(mat4(x, Y, z, yawLine, w, 1, l)); };
        // anything crossing the storm drain keeps its markings (bridges) - nothing to skip
        const c = k * PITCH;
        for (const o of [-0.17, 0.17]) line(c + o, mid, 0.13, len, yellow);
        for (const side of [-1, 1]) for (let dz = -len / 2 + 2; dz < len / 2; dz += 9) line(c + side * 4.25, mid + dz, 0.13, 3.2, white);
        // edge lines near the kerb (thin, solid)
        for (const side of [-1, 1]) line(c + side * 8.35, mid, 0.12, len, white);
        for (const end of [-1, 1]) {
          const zc = mid + end * (BLOCK / 2 - 2.2);
          for (let i = -6; i <= 6; i++) line(c + i * 1.25, zc, 0.6, 2.6, white);
          // stop line across the approaching lanes (traffic moving towards `end` is on the -end*axis side)
          const dir = end; // travel direction along the road for vehicles approaching this end
          const sideSign = horiz ? dir : -dir; // lane side on the cross axis (see Driver.laneCoord)
          line(c + sideSign * 4.4, mid + end * (BLOCK / 2 - 4.4), 8.4, 0.45, white);
          // turn arrows ~13 m before the stop line
          const yaw = horiz ? (dir > 0 ? -Math.PI / 2 : Math.PI / 2) : (dir > 0 ? Math.PI : 0);
          const along = mid + end * (BLOCK / 2 - 14);
          const ri = R();
          const outer = ri < 0.5 ? DECAL.arrowStraightRight : ri < 0.8 ? DECAL.arrowRight : DECAL.arrowStraight;
          const inner = R() < 0.55 ? DECAL.arrowStraightLeft : R() < 0.5 ? DECAL.arrowLeft : DECAL.arrowStraight;
          let [x, z] = P(c + sideSign * 6.4, along); addD(x, z, yaw, 1.7, 5.2, outer);
          [x, z] = P(c + sideSign * 2.2, along); addD(x, z, yaw, 1.7, 5.2, inner);
          // occasional lane text further back
          const tr = R();
          if (tr < 0.28) {
            const t = tr < 0.08 ? DECAL.textBus : tr < 0.14 ? DECAL.textTaxi : tr < 0.21 ? DECAL.textSlow : DECAL.textStop;
            [x, z] = P(c + sideSign * (t === DECAL.textBus || t === DECAL.textTaxi ? 6.4 : 2.2), mid + end * (BLOCK / 2 - 22));
            addD(x, z, yaw, 2.6, 5.5, t);
            if (t === DECAL.textBus) { [x, z] = P(c + sideSign * 6.4, mid + end * (BLOCK / 2 - 28)); addD(x, z, yaw, 2.6, 5.5, DECAL.textOnly); }
          }
          // tactile kerb-ramp pads either side of the crossing
          for (const sd of [-1, 1]) { const [px, pz] = P(c + sd * 9.5, mid + end * 28.9); addS(px, pz, yawLine, 0.95, 2.2, DECAL.tactile); }
          // drain grates in the gutter by the crossing
          [x, z] = P(c + sideSign * 8.55, mid + end * (BLOCK / 2 - 6)); addD(x, z, yawLine, 0.55, 1.1, DECAL.drain);
          // oil where cars wait at the light
          if (R() < 0.7) { [x, z] = P(c + sideSign * (R() < 0.5 ? 2.2 : 6.4), mid + end * (BLOCK / 2 - 7 - R() * 6)); addD(x, z, R() * 6, 1.6, 2.2, R() < 0.5 ? DECAL.oil : DECAL.oil2); }
        }
        // puddle-ready low spots in the gutters and wheel ruts
        for (let i = 0, n = 1 + Math.floor(R2() * 3); i < n; i++) {
          const [px, pz] = P(c + (R2() < 0.5 ? -1 : 1) * (R2() < 0.6 ? 7.9 : 5.3), mid + (R2() - 0.5) * (len - 8));
          const w = 1.4 + R2() * 2.2; addD(px, pz, yawLine + (R2() - 0.5) * 0.5, w * 0.6, w, DECAL.puddle);
        }
        // steel vault covers + stains on both sidewalks
        for (const sd of [-1, 1]) {
          const nv = Math.floor(R2() * 2.4);
          for (let i = 0; i < nv; i++) { const [vx, vz] = P(c + sd * (10.6 + R2() * 2.2), mid + (R2() - 0.5) * 44); addS(vx, vz, yawLine, 0.9, 1.3, DECAL.vault); }
          for (let i = 0; i < 3; i++) { const [gx, gz] = P(c + sd * (9.8 + R2() * 3.4), mid + (R2() - 0.5) * 52); const sz = 0.8 + R2() * 1.4; addS(gx, gz, R2() * 6, sz, sz, DECAL.stain); }
        }
        // grime along the segment
        const n = 2 + Math.floor(R() * 4);
        for (let i = 0; i < n; i++) {
          const r = R();
          const cell = r < 0.22 ? DECAL.manhole : r < 0.34 ? DECAL.manhole2 : r < 0.52 ? DECAL.patch : r < 0.66 ? DECAL.crack : r < 0.8 ? DECAL.tar : r < 0.9 ? DECAL.skid : DECAL.oil2;
          const a = c + (R() - 0.5) * 14, b = mid + (R() - 0.5) * (len - 14);
          const [x, z] = P(a, b);
          const round = cell === DECAL.manhole || cell === DECAL.manhole2;
          const sz = round ? 0.9 : cell === DECAL.patch ? 1.5 + R() * 3 : 2 + R() * 3;
          addD(x, z, round ? R() * 6 : yawLine + (cell === DECAL.skid ? (R() - 0.5) * 0.6 : Math.round(R()) * Math.PI / 2), sz, round ? sz : sz * (0.6 + R() * 0.9), cell);
        }
      }
    }
  }
  const plane = new THREE.PlaneGeometry(1, 1); plane.rotateX(-Math.PI / 2);
  const paint = (color: number, key: string) => hook(new THREE.MeshStandardMaterial({ color, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), key, baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { float w = hbFbm(vHbW.xz * 0.9) * hbN2(vHbW.xz * 6.0); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16), smoothstep(0.28, 0.55, w) * 0.85);${cityArt.calmNight ? ' diffuseColor.rgb *= 1.0 - 0.4 * uNight;' : ''} }`);
  }, wetHook(1));
  // white + yellow markings share one batch (instance colour): one draw per chunk instead of two
  const pw = new THREE.Color(0xd8d8d0), py = new THREE.Color(0xd9a520);
  addChunked(group, 'paint-lines', plane, paint(0xffffff, 'paint-wy'), white.concat(yellow), white.map(() => pw).concat(yellow.map(() => py)), 'receive');

  // decal quads with atlas cell per instance
  const geo = plane.clone();
  const cellAttr = new THREE.InstancedBufferAttribute(new Float32Array(cells), 1);
  geo.setAttribute('aCell', cellAttr);
  const dmat = new THREE.MeshStandardMaterial({ map: decalAtlas(), transparent: true, depthWrite: false, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  hook(dmat, 'decals-v3', baseHook, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aCell; varying float vPaint;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vMapUv = (uv + vec2(mod(aCell, 8.0), 3.0 - floor(aCell / 8.0))) / vec2(8.0, 4.0);
        vPaint = aCell < ${PAINT_CELLS.toFixed(1)} ? 1.0 : abs(aCell - ${DECAL.puddle.toFixed(1)}) < 0.5 ? 2.0 : 0.0;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vPaint;')
      .replace('#include <map_fragment>', `#include <map_fragment>
        if (vPaint > 0.5 && vPaint < 1.5) { float w = hbFbm(vHbW.xz * 0.9) * hbN2(vHbW.xz * 6.0); diffuseColor.a *= 1.0 - smoothstep(0.3, 0.55, w) * 0.8; }
        float hbPud = vPaint > 1.5 ? smoothstep(0.08, 0.3, diffuseColor.a) * uWet : 0.0;   // low spot fills in rain
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.025, 0.03), hbPud); diffuseColor.a = max(diffuseColor.a, hbPud * 0.92);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.015, hbPud);`);
  }, wetHook(1));
  const dm = addChunked(group, 'road-decals', geo, dmat, decals, undefined, 'receive');
  dm.traverse((o) => { o.renderOrder = 1; });
}
