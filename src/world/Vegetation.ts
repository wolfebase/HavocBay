import { addSidewalkObstacle } from './SidewalkObstacles';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { rng, type Rng } from './Layout';
import type { TreeSpot } from './Props';
import { hook, baseHook, windHook, addChunked, mat4, mergeGeos, tint, xf, canvasTex, type Lod } from './Materials';
import { blobLod, prismLod, boxLod } from './LodGeo';
import { mats } from '../render/Mats';
import { cityArt } from './CityArt';
import { palmCrownGeo, palmFrondTexture, palmTrunkGeo, palmTrunkTexture } from './PalmArt';
import { leafTexture, leafCardHook } from './TreeArt';
import { crowns, trunk as barkTree, cypress as leafCypress, hedge as leafyHedge } from './TreeKinds';
import { propSurface } from '../render/PropSurface';

/**
 * Foliage crown: clustered, jittered icosahedra inside an ellipsoid (stretchY < 1 = spreading, > 1 = columnar),
 * normals bent out from the crown centre (soft leafy shading), per-lump hue jitter + vertex AO (darker underneath).
 */
function crownGeo(R: Rng, n: number, spread: number, centerY: number, stretchY = 1, lowPoly = false): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [], tints: [number, number, number][] = [];
  for (let i = 0; i < n; i++) {
    const r = i === 0 ? spread * 0.8 : (0.5 + R() * 0.4) * (0.75 + spread * 0.18); // big core lump fills the gaps
    const g = new THREE.IcosahedronGeometry(r, lowPoly ? 0 : 1);
    const p = g.attributes.position as THREE.BufferAttribute;
    // jitter by position (the icosahedron is non-indexed: shared corners are duplicated, so a per-vertex random
    // tears the surface into shards; keying on position keeps it watertight)
    const jit = new Map<string, number>();
    for (let k = 0; k < p.count; k++) {
      const key = `${p.getX(k).toFixed(3)},${p.getY(k).toFixed(3)},${p.getZ(k).toFixed(3)}`;
      let s = jit.get(key);
      if (s === undefined) { s = 0.86 + R() * 0.26; jit.set(key, s); }
      p.setXYZ(k, p.getX(k) * s, p.getY(k) * s * (0.8 + 0.2 * stretchY), p.getZ(k) * s);
    }
    // point in the ellipsoid, biased outward so the silhouette is lumpy rather than a ball
    const a = R() * Math.PI * 2, el = (R() * 2 - 1) * 0.9, rr = i === 0 ? 0 : spread * (0.45 + 0.55 * Math.sqrt(R()));
    const ce = Math.sqrt(1 - el * el);
    parts.push(xf(g, Math.cos(a) * ce * rr, centerY + el * rr * stretchY * 0.8, Math.sin(a) * ce * rr));
    const j = R() - 0.5;
    tints.push([1 + j * 0.16, 1 + j * 0.06, 1 - j * 0.2]);
  }
  const counts = parts.map((g) => g.attributes.position.count);
  const geo = mergeGeos(parts);
  const p = geo.attributes.position as THREE.BufferAttribute, nrm = geo.attributes.normal as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3), v = new THREE.Vector3(), fn = new THREE.Vector3();
  const h = spread * stretchY;
  let lump = 0, left = counts[0];
  for (let k = 0; k < p.count; k++) {
    if (left-- <= 0) { lump++; left = counts[lump] - 1; }
    v.set(p.getX(k), (p.getY(k) - centerY) / Math.max(0.5, stretchY), p.getZ(k)).normalize();
    fn.set(nrm.getX(k), nrm.getY(k), nrm.getZ(k));
    v.lerp(fn, 0.18).normalize(); // mostly crown-radial normals: soft, full shading
    nrm.setXYZ(k, v.x, v.y, v.z);
    const ao = 0.62 + 0.45 * THREE.MathUtils.clamp((p.getY(k) - centerY) / h + 0.55, 0, 1);
    const t = tints[lump] ?? [1, 1, 1];
    col[k * 3] = ao * t[0]; col[k * 3 + 1] = ao * t[1]; col[k * 3 + 2] = ao * t[2];
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return geo;
}

/** Limb directions shared by the trunk geometry and the crown lobes (so branches run into the lobes). */
const LIMB_A = [0.5, 0.5 + 2.094, 0.5 + 4.189];

/**
 * Broadleaf canopy of 2-3 clustered lobes (each a lumpy crownGeo) around the limb directions + a crown cap, with a
 * whole-canopy vertical gradient: dark, slightly blue undersides, sunlit tops.
 */
function lobedCrown(R: Rng, lobes: number, n: number, spread: number, centerY: number, stretchY = 1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let l = 0; l < lobes; l++) {
    const a = LIMB_A[l % 3] + (R() - 0.5) * 0.35, rr = spread * (0.5 + R() * 0.12);
    parts.push(crownGeo(R, Math.ceil(n / lobes), spread * 0.6, 0, stretchY, true).translate(Math.cos(a) * rr, centerY + (R() - 0.4) * spread * 0.3 * stretchY, Math.sin(a) * rr));
  }
  parts.push(crownGeo(R, Math.ceil(n / lobes) - 1, spread * 0.55, 0, stretchY, true).translate((R() - 0.5) * 0.3, centerY + spread * 0.55 * stretchY, (R() - 0.5) * 0.3));
  const geo = mergeGeos(parts, true);
  const p = geo.attributes.position as THREE.BufferAttribute, col = geo.attributes.color as THREE.BufferAttribute;
  const y0 = centerY - spread * 0.75 * stretchY, y1 = centerY + spread * 1.2 * stretchY;
  for (let k = 0; k < p.count; k++) {
    const t = THREE.MathUtils.clamp((p.getY(k) - y0) / (y1 - y0), 0, 1), g = 0.5 + 0.62 * t;
    col.setXYZ(k, col.getX(k) * g * (0.92 + 0.08 * t), col.getY(k) * g, col.getZ(k) * g * (1.06 - 0.1 * t));
  }
  return geo;
}

/** Trunk + three limbs reaching into the lobes (unit tree, origin at the ground). */
function trunkWithLimbs(): THREE.BufferGeometry {
  const parts = [xf(new THREE.CylinderGeometry(0.15, 0.26, 3.0, 6, 1, true), 0, 1.5, 0)];
  const up = new THREE.Vector3(0, 1, 0), q = new THREE.Quaternion();
  for (const a of LIMB_A) {
    const s = new THREE.Vector3(0, 2.6, 0), e = new THREE.Vector3(Math.cos(a) * 0.85, 4.0, Math.sin(a) * 0.85), d = e.clone().sub(s);
    const g = new THREE.CylinderGeometry(0.06, 0.11, d.length(), 4, 1, true);
    g.applyQuaternion(q.setFromUnitVectors(up, d.clone().normalize()));
    const m = s.clone().add(e).multiplyScalar(0.5);
    parts.push(g.translate(m.x, m.y, m.z));
  }
  return tint(mergeGeos(parts), 0xffffff);
}

/** Curved, tapered palm trunk with ring bands (unit height 1 = 8 m scaled per instance). */
function palmTrunk(tub = 8, rad = 5): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 8; i++) { const t = i / 8; pts.push(new THREE.Vector3(Math.pow(t, 2) * 0.9, t * 8, 0)); }
  const curve = new THREE.CatmullRomCurve3(pts);
  const g = new THREE.TubeGeometry(curve, tub, 0.2, rad, false);
  const p = g.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  for (let k = 0; k < p.count; k++) {
    const y = p.getY(k), t = y / 8;
    // taper
    const c = curve.getPoint(Math.min(1, Math.max(0, t)));
    const s = 1.25 - t * 0.45;
    p.setX(k, c.x + (p.getX(k) - c.x) * s); p.setZ(k, c.z + (p.getZ(k) - c.z) * s);
    const ring = 0.75 + 0.25 * Math.abs(Math.sin(y * 7));
    col[k * 3] = 0.55 * ring; col[k * 3 + 1] = 0.45 * ring; col[k * 3 + 2] = 0.33 * ring;
  }
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}
export const PALM_TOP = new THREE.Vector3(0.9, 8, 0);

/** Drooping fronds radiating from the palm top; uses an alpha-tested leaf texture. */
function palmFronds(R: Rng, n = 8, segs = 3, flat = false, wk = 1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const L = 3.8, W = 1.7 * wk; // LOD fronds: fewer but wider (same crown coverage)
  for (let f = 0; f < n; f++) {
    const yaw = (f / n) * Math.PI * 2 + R() * 0.3;
    const lift = f % 3 === 0 ? -0.5 : 0.35 + R() * 0.45; // a few hang down
    const pos: number[] = [], uv: number[] = [], idx: number[] = [];
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const along = t * L;
      const y = Math.sin(lift) * along - 0.55 * along * along / L; // arch then droop
      const x = Math.cos(lift * 0.6) * along;
      const w = W * Math.sin(Math.PI * Math.min(1, t * 1.15 + 0.08)) * 0.5;
      const fold = w * 0.35;
      if (flat) {
        // LOD fronds: one flat quad per segment (no centre fold)
        pos.push(x, y + fold * 0.5, -w, x, y + fold * 0.5, w);
        uv.push(0, t, 1, t);
        if (s < segs) { const b = s * 2; idx.push(b, b + 2, b + 1, b + 1, b + 2, b + 3); }
      } else {
        pos.push(x, y + fold, -w, x, y, 0, x, y + fold, w);
        uv.push(0, t, 0.5, t, 1, t);
        if (s < segs) { const b = s * 3; idx.push(b, b + 3, b + 1, b + 1, b + 3, b + 4, b + 1, b + 4, b + 2, b + 2, b + 4, b + 5); }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    parts.push(xf(g, PALM_TOP.x, PALM_TOP.y, PALM_TOP.z, yaw));
  }
  return mergeGeos(parts);
}

function frondTexture(): THREE.CanvasTexture {
  const t = canvasTex(128, 256, (g) => {
    g.clearRect(0, 0, 128, 256);
    g.strokeStyle = '#6f8a2c'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(64, 256); g.lineTo(64, 0); g.stroke();
    for (let y = 250; y > 6; y -= 7) {
      const len = 60 * Math.sin(Math.PI * (1 - y / 256) * 0.95 + 0.1);
      for (const s of [-1, 1]) {
        const shade = 70 + Math.floor(Math.random() * 40);
        g.strokeStyle = `rgb(${shade - 20},${shade + 50},${30})`; g.lineWidth = 4;
        g.beginPath(); g.moveTo(64, y); g.quadraticCurveTo(64 + s * len * 0.5, y - 6, 64 + s * len, y - 16); g.stroke();
      }
    }
  });
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

function cypressGeo(R: Rng): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [tint(xf(new THREE.CylinderGeometry(0.12, 0.18, 1.2, 6), 0, 0.6, 0), 0x4a3828)];
  for (let i = 0; i < 4; i++) {
    const g = new THREE.SphereGeometry(1, 8, 8);
    parts.push(tint(xf(g, (R() - 0.5) * 0.2, 2.2 + i * 1.5, (R() - 0.5) * 0.2, 0, 0.95 - i * 0.18, 1.6, 0.95 - i * 0.18), [0x2c4a26, 0x30502a, 0x2a4624, 0x345a2c][i]));
  }
  return mergeGeos(parts, true);
}

function hedgeGeo(): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(2.2, 1.1, 0.9, 4, 3, 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let k = 0; k < p.count; k++) {
    const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
    const n = 1 + 0.06 * Math.sin(x * 9 + y * 7) * Math.cos(z * 11);
    p.setXYZ(k, x * n, (y + 0.55) * n, z * n);
  }
  g.computeVertexNormals();
  return g;
}

/** Instanced vegetation: street/park broadleaf, cypress, palms, hedges. */
/** cell: chunk size for the instanced batches; prefix: batch-name prefix (unprefixed names are distance-culled). */
export function buildVegetation(group: THREE.Group, world: RAPIER.World, R: Rng, spots: TreeSpot[], cell?: number, prefix = '') {
  const cards = cityArt.leaves; // leaf cards (TreeArt.ts); off = the lumps of before
  const leafMat = hook(new THREE.MeshStandardMaterial(cards ? { color: 0xffffff, vertexColors: true, roughness: 0.95, map: leafTexture(), alphaTest: 0.4, side: THREE.DoubleSide } : { color: 0xffffff, vertexColors: true, roughness: 0.85 }), cards ? 'leaf-v7c' : 'leaf-v6', baseHook, windHook(0.006, 2.5), (s) => {
    if (cards) leafCardHook(s);
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      { float n1 = hbN2(vHbW.xz * 0.8 + vHbW.y * 0.9), n2 = hbN2(vHbW.xz * 3.1 + vHbW.y * 3.3);
        diffuseColor.rgb *= 0.9 + 0.14 * n1 + 0.06 * n2;
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.15, 1.1, 0.8), smoothstep(0.6, 0.9, n1) * 0.35);
        // leaf-clump breakup + shaded undersides (normals point down under each lobe)
        diffuseColor.rgb *= 0.78 + 0.3 * smoothstep(0.25, 0.75, hbN2(vHbW.xz * 5.3 + vHbW.y * 5.9));
        diffuseColor.rgb *= mix(vec3(0.55, 0.6, 0.66), vec3(1.0), smoothstep(-0.75, 0.45, vHbN.y));
        // night: darker, bluer foliage (crowns sit close to lamp heads and the radial normals catch all ambient light)
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.42, 0.5, 0.55), uNight); }`)
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
        // cap direct light at night so a crown 2-3 m from a lamp head doesn't flare lime-green
        reflectedLight.directDiffuse = min(reflectedLight.directDiffuse, vec3(mix(8.0, 0.22, uNight)));
        reflectedLight.indirectDiffuse *= mix(1.0, 0.55, uNight);`);
  });
  const barkMat = cards ? propSurface({ color: 0x75624f, vertexColors: true, roughness: 0.95 }, 'tree-bark', true) : mats.std({ color: 0x5a4432, roughness: 0.95 });
  const trunkGeo = cards ? barkTree() : trunkWithLimbs();
  const crownA = lobedCrown(R, 3, 12, 1.45, 4.1), crownB = lobedCrown(R, 3, 16, 2.4, 5.0, 0.62), crownC = lobedCrown(R, 2, 10, 0.95, 4.7, 1.9);
  const palmMat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, map: cards ? palmTrunkTexture() : null }), cards ? 'palmtrunk-v2' : 'palmtrunk-v1', baseHook, windHook(0.0016, 0));
  const frondMat = hook(new THREE.MeshStandardMaterial(cards ? { map: palmFrondTexture(), alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.85, vertexColors: true } : { map: frondTexture(), alphaTest: 0.45, side: THREE.DoubleSide, roughness: 0.75, color: 0xd8e8b0 }), cards ? 'frond-v2' : 'frond-v1', baseHook, windHook(0.0016, 0), (s) => {
    if (cards) leafCardHook(s);
    s.vertexShader = s.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      transformed.y += sin(uTime * 3.3 + position.x * 2.0 + position.z * 1.7) * 0.05 * max(0.0, length(position.xz - vec2(${PALM_TOP.x.toFixed(2)}, 0.0)) - 0.5);`);
  });
  const cyMat = hook(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }), 'cypress-v1', baseHook, windHook(0.002, 1.5));
  const hedgeMat = hook(new THREE.MeshStandardMaterial({ color: 0x3c6a2e, roughness: 0.95 }), 'hedge-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 0.7 + 0.5 * hbN2(vHbW.xz * 3.1 + vHbW.y * 4.0);');
  });

  const tr: THREE.Matrix4[] = [], ca: THREE.Matrix4[] = [], cb: THREE.Matrix4[] = [], cc: THREE.Matrix4[] = [], caC: THREE.Color[] = [], cbC: THREE.Color[] = [], ccC: THREE.Color[] = [];
  const pt: THREE.Matrix4[] = [], pf: THREE.Matrix4[] = [], cy: THREE.Matrix4[] = [], hd: THREE.Matrix4[] = [];
  const c = new THREE.Color();
  for (const s of spots) {
    const yaw = R() * Math.PI * 2;
    if (s.kind === 'hedge') { hd.push(mat4(s.x, s.y, s.z, (s.yaw ?? 0) + (R() - 0.5) * 0.04, 1, 0.9 + R() * 0.3, 1)); continue; }
    const sc = (s.scale ?? 1) * (0.8 + R() * 0.45);
    if (s.kind === 'palm') {
      const ps = sc * (0.85 + R() * 0.5);
      pt.push(mat4(s.x, s.y, s.z, yaw, ps)); pf.push(mat4(s.x, s.y, s.z, yaw, ps));
      world.createCollider(RAPIER.ColliderDesc.cylinder(3 * ps, 0.25 * ps).setTranslation(s.x, s.y + 3 * ps, s.z)); addSidewalkObstacle(s.x, s.z, 0.25 * ps + 0.1);
      continue;
    }
    if (s.kind === 'conifer') {
      cy.push(mat4(s.x, s.y, s.z, yaw, sc, sc * (0.9 + R() * 0.4), sc));
      world.createCollider(RAPIER.ColliderDesc.cylinder(2 * sc, 0.3).setTranslation(s.x, s.y + 2 * sc, s.z)); addSidewalkObstacle(s.x, s.z, 0.3 + 0.1);
      continue;
    }
    let big = s.kind === 'park' && R() < 0.6;
    tr.push(mat4(s.x, s.y, s.z, yaw, sc * (big ? 1.3 : 1), sc * (big ? 1.15 : 1), sc * (big ? 1.3 : 1)));
    const hr = R();
    if (hr < 0.05) c.setHSL(0.74 + R() * 0.04, 0.4, 0.5);            // jacaranda
    else if (hr < 0.15) c.setHSL(0.15 + R() * 0.03, 0.5, 0.4);       // yellow-green
    else if (hr < 0.3) c.setHSL(0.3 + R() * 0.04, 0.4, 0.2);         // deep green
    else c.setHSL(0.22 + R() * 0.09, 0.48 + R() * 0.2, 0.22 + R() * 0.09);
    let columnar = !big && R() < 0.3;
    // district street-tree species (DistrictStyle.ts via Props): fixed crown shape + leaf colour (+-6% value jitter)
    if (s.leaf !== undefined) {
      c.setHex(s.leaf).multiplyScalar(0.94 + R() * 0.12);
      if (cityArt.leaves) { // no two street trees alike (position hash: the seeded layout stays the same); under half of the jacarandas are in bloom
        const h1 = Math.abs(Math.sin(s.x * 12.9898 + s.z * 78.233) * 43758.5453) % 1, h2 = (h1 * 97.13) % 1;
        if (s.leaf === 0x8a62c8 && h1 > 0.42) c.setHex(h1 > 0.72 ? 0x4f7a32 : 0x3f6a34);
        c.offsetHSL((h2 - 0.5) * 0.05, (h1 - 0.5) * 0.1, (h2 - 0.5) * 0.07);
      }
    }
    if (s.crown !== undefined) { big = s.crown === 1; columnar = s.crown === 2; }
    if (big) { cb.push(mat4(s.x, s.y, s.z, yaw, sc)); cbC.push(c.clone()); }
    else if (columnar) { cc.push(mat4(s.x, s.y, s.z, yaw, sc)); ccC.push(c.clone()); }
    else { ca.push(mat4(s.x, s.y, s.z, yaw, sc)); caC.push(c.clone()); }
    world.createCollider(RAPIER.ColliderDesc.cylinder(1.6 * sc, 0.25 * sc).setTranslation(s.x, s.y + 1.6 * sc, s.z)); addSidewalkObstacle(s.x, s.z, 0.25 * sc + 0.1);
  }
  // distance LODs (Materials.chunked lod): smaller chunks so each chunk's tier tracks its trees; full mesh near, ~20-25 %
  // stand-in mid, 3-16 tri blob / cone far (no shadow). The stand-ins use the same materials (wind, leaf shading, tints).
  // switch distances grow with the cell (camera -> chunk centre): every tree stays full-detail to >= ~60 m
  const lodCell = cell ? Math.min(cell, 128) : 96, LR = rng(0x10d5), A0 = Math.round(62 + lodCell * 0.7), A1 = A0 + 190;
  // plants made of cards: the middle version already from the second row (chunk centre, half a chunk is about 50 m)
  const AT = cards ? [Math.round(28 + lodCell * 0.7), Math.round(28 + lodCell * 0.7) + 170] : [A0, A1];
  type Sh = 'both' | 'cast' | 'receive' | 'none';
  const farSh = (sh: Sh): Sh => (sh === 'both' ? 'receive' : 'none');
  const add = (name: string, g: THREE.BufferGeometry, m: THREE.Material, M: THREE.Matrix4[], C?: THREE.Color[], sh: Sh = 'both', tiers?: THREE.BufferGeometry[], at = [A0, A1]) => {
    if (!M.length) return;
    const lod: Lod | undefined = tiers && { at, tiers: tiers.map((tg, i) => ({ geo: tg, shadow: i === tiers.length - 1 && i > 0 ? farSh(sh) : sh })) };
    addChunked(group, prefix + name, g, m, M, C, sh as 'both', lod ? lodCell : cell, lod);
  };
  add('tree-trunks', trunkGeo, barkMat, tr, undefined, 'both', [cards ? barkTree(4) : prismLod(trunkGeo, 4, 0.24, 0.14, 0, 3.4)], [AT[0]]);
  for (const [nm, cg, M, C] of [['tree-crowns', crownA, ca, caC], ['tree-crowns-big', crownB, cb, cbC], ['tree-crowns-tall', crownC, cc, ccC]] as const)
    if (cards) { const k = nm === 'tree-crowns' ? 'round' : nm === 'tree-crowns-big' ? 'wide' : 'tall', g = crowns[k](); add(nm, g, leafMat, M as THREE.Matrix4[], C as THREE.Color[], 'both', [crowns[k](0.28), blobLod(g, 6, 4, 0.86)], AT); }
    else add(nm, cg, leafMat, M as THREE.Matrix4[], C as THREE.Color[], 'both', [blobLod(cg, 8, 5), blobLod(cg, 5, 3)]);
  const oldFronds = palmFronds(R); // always built: it draws from the seeded row
  add('palm-trunks', cards ? palmTrunkGeo(0) : palmTrunk(), palmMat, pt, undefined, 'both', cards ? [palmTrunkGeo(1), palmTrunkGeo(2)] : [palmTrunk(3, 4), palmTrunk(2, 3)], AT);
  add('palm-fronds', cards ? palmCrownGeo(0) : oldFronds, frondMat, pf, undefined, 'both', cards ? [palmCrownGeo(1), palmCrownGeo(2)] : [palmFronds(LR, 6, 2, true, 1.3), palmFronds(LR, 4, 2, true, 1.6)], AT);
  const cy0 = cypressGeo(R), cyG = cards ? leafCypress() : cy0; // the old one first: it draws from the seeded row
  add('cypress', cyG, cards ? leafMat : cyMat, cy, undefined, 'both', [cards ? leafCypress(0.45) : blobLod(cyG, 6, 6, 0.9), blobLod(cyG, 4, 3, 0.85)], AT);
  const hg = cards ? leafyHedge() : hedgeGeo();
  add('hedges', hg, cards ? leafMat : hedgeMat, hd, undefined, 'receive', [boxLod(hg)], [A0 - 30]);
}
