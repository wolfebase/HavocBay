import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Part } from './BlockPlan';
import { facadeMaterial, shellGeometry, BOX_OUTLINE, roundOutline, FLOOR_H } from './Facade';
import { hook, baseHook, addChunked, cullByDistance, mat4 } from './Materials';
import { trimGeometry } from './FacadeTrim';
import { cityArt } from './CityArt';

export interface Building { x: number; z: number; w: number; d: number; h: number; y0?: number; round?: boolean; }

/** Gable roof prism: footprint unit square, ridge along local X, height 1. */
export function gableGeo(): THREE.BufferGeometry {
  const v = [
    // two slopes
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0.5, 1, 0, -0.5, 0, -0.5, 0.5, 1, 0, -0.5, 1, 0,
    -0.5, 0, 0.5, -0.5, 1, 0, 0.5, 1, 0, -0.5, 0, 0.5, 0.5, 1, 0, 0.5, 0, 0.5,
    // gable ends
    -0.5, 0, -0.5, -0.5, 1, 0, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 1, 0,
  ];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  fixWinding(g, [0, 0.4, 0]);
  g.computeVertexNormals();
  return g;
}
/** Hip roof: rectangular pyramid with a short ridge. */
export function hipGeo(): THREE.BufferGeometry {
  const r = 0.22; // half ridge length
  const A = [-0.5, 0, -0.5], B = [0.5, 0, -0.5], C = [0.5, 0, 0.5], D = [-0.5, 0, 0.5], E = [-r, 1, 0], F = [r, 1, 0];
  const tris = [A, B, F, A, F, E, C, D, E, C, E, F, B, C, F, D, A, E];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(tris.flat(), 3));
  fixWinding(g, [0, 0.3, 0]);
  g.computeVertexNormals();
  return g;
}
/** Make every triangle face away from `c`. */
function fixWinding(g: THREE.BufferGeometry, c: number[]) {
  const p = g.attributes.position.array as Float32Array;
  for (let t = 0; t < p.length; t += 9) {
    const ax = p[t + 3] - p[t], ay = p[t + 4] - p[t + 1], az = p[t + 5] - p[t + 2];
    const bx = p[t + 6] - p[t], by = p[t + 7] - p[t + 1], bz = p[t + 8] - p[t + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const mx = (p[t] + p[t + 3] + p[t + 6]) / 3 - c[0], my = (p[t + 1] + p[t + 4] + p[t + 7]) / 3 - c[1], mz = (p[t + 2] + p[t + 5] + p[t + 8]) / 3 - c[2];
    if (nx * mx + ny * my + nz * mz < 0) for (let k = 0; k < 3; k++) { const tmp = p[t + 3 + k]; p[t + 3 + k] = p[t + 6 + k]; p[t + 6 + k] = tmp; }
  }
}

function roofMaterial(): THREE.MeshStandardMaterial {
  return hook(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75 }), 'rooftiles-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
      {
        float slope = 1.0 - abs(vHbN.y);
        float rows = fract(vHbW.y * 4.2);
        float tiles = fract((vHbW.x + vHbW.z) * 2.6 + floor(vHbW.y * 4.2) * 0.5);
        float shade = 0.82 + 0.18 * smoothstep(0.0, 0.25, rows) - 0.1 * step(0.92, tiles);
        diffuseColor.rgb *= mix(1.0, shade * (0.85 + 0.3 * hbN2(vHbW.xz * 0.8)), step(0.05, slope));
      }`);
  });
}

/** Builds instanced building meshes + axis-aligned colliders from planned parts. */
/**
 * Coplanar-face fix: when two box parts overlap vertically and share a face plane (e.g. a tower flush with its
 * podium), both walls render in the same plane and z-fight (per-row stripes/dither, worst on the ground floor).
 * The taller part's face is pulled back 12 cm so the shorter part owns that plane. Returns adjusted copies
 * (visuals and colliders both use them).
 */
function separateCoplanar(parts: Part[]): Part[] {
  const q = parts.map((p) => ({ ...p }));
  const ins = q.map(() => [0, 0, 0, 0]); // +x, -x, +z, -z
  const EPS = 0.06, IN = 0.12;
  const face = (p: Part, f: number) => (f === 0 ? p.x + p.w / 2 : f === 1 ? p.x - p.w / 2 : f === 2 ? p.z + p.d / 2 : p.z - p.d / 2);
  for (let i = 0; i < q.length; i++) {
    const a = q[i];
    if (a.round) continue;
    for (let j = i + 1; j < q.length; j++) {
      const b = q[j];
      if (b.round) continue;
      if (Math.abs(a.x - b.x) > (a.w + b.w) / 2 + 0.5 || Math.abs(a.z - b.z) > (a.d + b.d) / 2 + 0.5) continue;
      if (!(a.y0 < b.y0 + b.h - 0.01 && b.y0 < a.y0 + a.h - 0.01)) continue;
      const loser = a.y0 + a.h > b.y0 + b.h ? i : j;
      for (let f = 0; f < 4; f++) {
        if (Math.abs(face(a, f) - face(b, f)) > EPS) continue;
        const lat = f < 2
          ? Math.min(a.z + a.d / 2, b.z + b.d / 2) - Math.max(a.z - a.d / 2, b.z - b.d / 2)
          : Math.min(a.x + a.w / 2, b.x + b.w / 2) - Math.max(a.x - a.w / 2, b.x - b.w / 2);
        if (lat > 0.01) ins[loser][f] = IN;
      }
    }
  }
  q.forEach((p, k) => {
    const [px, nx, pz, nz] = ins[k];
    if (px || nx) { p.w -= px + nx; p.x += (nx - px) / 2; }
    if (pz || nz) { p.d -= pz + nz; p.z += (nz - pz) / 2; }
  });
  return q;
}

export function buildBuildings(group: THREE.Group, world: RAPIER.World, partsIn: Part[], out: Building[]) {
  const parts = separateCoplanar(partsIn);
  const boxM: THREE.Matrix4[] = [], boxC: THREE.Color[] = [], boxB: number[] = [];
  const rndM: THREE.Matrix4[] = [], rndC: THREE.Color[] = [], rndB: number[] = [];
  const gabM: THREE.Matrix4[] = [], gabC: THREE.Color[] = [];
  const hipM: THREE.Matrix4[] = [], hipC: THREE.Color[] = [];
  const c = new THREE.Color();
  for (const p of parts) {
    c.setHex(p.color);
    const bAttr = [p.style, p.seed, p.shop ? 1 : 0, FLOOR_H[p.style]];
    if (p.round) {
      rndM.push(mat4(p.x, p.y0, p.z, 0, p.w, p.h, p.d)); rndC.push(c.clone()); rndB.push(...bAttr);
      world.createCollider(RAPIER.ColliderDesc.cylinder(p.h / 2, p.w / 2).setTranslation(p.x, p.y0 + p.h / 2, p.z).setFriction(0.6));
    } else {
      boxM.push(mat4(p.x, p.y0, p.z, 0, p.w, p.h, p.d)); boxC.push(c.clone()); boxB.push(...bAttr);
      const ch = p.h + p.roofH * 0.5;
      world.createCollider(RAPIER.ColliderDesc.cuboid(p.w / 2, ch / 2, p.d / 2).setTranslation(p.x, p.y0 + ch / 2, p.z).setFriction(0.6));
    }
    if (p.roof) {
      const ov = 0.6; // eaves overhang
      const alongX = p.w >= p.d;
      const m = mat4(p.x, p.y0 + p.h, p.z, alongX ? 0 : Math.PI / 2, (alongX ? p.w : p.d) + ov * 2, p.roofH, (alongX ? p.d : p.w) + ov * 2);
      const rc = new THREE.Color(p.roofColor);
      if (p.roof === 1) { gabM.push(m); gabC.push(rc); } else { hipM.push(m); hipC.push(rc); }
    }
    out.push({ x: p.x, z: p.z, w: p.w, d: p.d, h: p.y0 + p.h - 0.18, ...(p.y0 > 1 ? { y0: p.y0 } : {}), ...(p.round ? { round: true } : {}) });
  }
  const mk = (outline: [number, number][], smooth: boolean, M: THREE.Matrix4[], C: THREE.Color[], B: number[], round: boolean) => {
    if (!M.length) return;
    const geo = shellGeometry(outline, smooth);
    geo.setAttribute('aB', new THREE.InstancedBufferAttribute(new Float32Array(B), 4));
    addChunked(group, round ? 'buildings-round' : 'buildings', geo, facadeMaterial(round), M, C);
  };
  mk(BOX_OUTLINE, false, boxM, boxC, boxB, false);
  mk(roundOutline(24), true, rndM, rndC, rndB, true);
  if (cityArt.trim) { // cornices, ledges, piers: one shared geometry, one instance per building (FacadeTrim.ts); no shadow draws
    const M: THREE.Matrix4[] = [], C: THREE.Color[] = [], B: number[] = [];
    boxM.forEach((m, i) => { M.push(m); C.push(boxC[i]); B.push(...boxB.slice(i * 4, i * 4 + 4)); });
    const geo = trimGeometry();
    geo.setAttribute('aB', new THREE.InstancedBufferAttribute(new Float32Array(B), 4));
    for (const o of addChunked(group, 'building-trim', geo, facadeMaterial(false, true), M, C, 'receive', 128).children as THREE.InstancedMesh[]) {
      if (o.boundingSphere) { o.boundingSphere.radius += 1; cullByDistance(o, o.boundingSphere, 260); }
    }
  }
  const rm = roofMaterial();
  if (gabM.length) addChunked(group, 'roofs-gable', gableGeo(), rm, gabM, gabC);
  if (hipM.length) addChunked(group, 'roofs-hip', hipGeo(), rm, hipM, hipC);
}
