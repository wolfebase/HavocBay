/**
 * Outskirts road dressing: asphalt ribbons draped on the graded heightfield (banked, painted), guard rails with
 * colliders, overhead gantry signs, cat-eyes, junction lamps. Dirt tracks are terrain splat only.
 */
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { GRADED, LAYBYS, LAYBY, sideNormal, type GradedRoad } from './Heightfield';
import { terrainHeight as sampleH, OUTER } from './Layout';
import { asphalt } from './Landmarks';
import { addChunked, mat4, mergeGeos, xf, canvasTex, hook, baseHook, instanced } from './Materials';
import { furniture } from './PropKit';
import { glowMat } from './Coast';
import { mats } from '../render/Mats';
import type { RuralCtx } from './RuralWorld';
import { airstripClear } from './IslandLayout';
import { FARMSTEADS, PADS } from './RuralLayout';
import { LIFT, surfAt, roadY, acrossOf, laybyLats } from './RoadBed';

export interface Junction { name: string; x: number; z: number; y: number; major: string; minor: string; city?: boolean }

/** Distance from (x,z) to a graded road's centreline polyline. */
const BOX = new Map<GradedRoad, [number, number, number, number]>();
export function distTo(g: GradedRoad, x: number, z: number): number {
  let bb = BOX.get(g);
  if (!bb) {
    bb = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [px, pz] of g.pts) { bb[0] = Math.min(bb[0], px); bb[1] = Math.max(bb[1], px); bb[2] = Math.min(bb[2], pz); bb[3] = Math.max(bb[3], pz); }
    BOX.set(g, bb);
  }
  if (x < bb[0] - 60 || x > bb[1] + 60 || z < bb[2] - 60 || z > bb[3] + 60) return Infinity; // callers only test < ~20 m
  let best = Infinity;
  const p = g.pts;
  for (let i = 0; i < p.length - 1; i++) {
    const ax = p[i][0], az = p[i][1], dx = p[i + 1][0] - ax, dz = p[i + 1][1] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    const d = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (d < best) best = d;
  }
  return best;
}

/** Surface point of a road at sample i, lateral offset lat (m, + = right of travel). */
const surf = surfAt;

/**
 * Asphalt strip geometry: rows of [road sample, lateral offsets, u per vertex, v]. Shaded with the smooth banked profile, drawn on the
 * ground that cars drive on, with a skirt into the ground along both long edges (skirtL / skirtR) so no gap shows beside it.
 */
function strip(g: GradedRoad, rows: { i: number; lats: number[]; v: number; us: number[] }[], drop: number, skirtL: boolean, skirtR: boolean): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], idx: number[] = [], ys: number[] = [];
  const m = rows[0].lats.length, w = m + 2;
  rows.forEach((row, r) => {
    const { i, lats, v, us } = row, dir = Math.sign(lats[m - 1] - lats[0]);
    const add = (lat: number, u: number, edge: number, down: number) => {
      const [x, y, z] = surf(g, i, lat), e = surf(g, i, edge);
      pos.push(x, y, z); uv.push(v, u); ys.push(roadY(g, e[0], e[2], e[1]) - drop - down);
    };
    add(lats[0] - dir * (skirtL ? 0.35 : 0), us[0], lats[0], skirtL ? 0.6 : 0);
    lats.forEach((l, k) => add(l, us[k], l, 0));
    add(lats[m - 1] + dir * (skirtR ? 0.35 : 0), us[m - 1], lats[m - 1], skirtR ? 0.6 : 0);
    if (!r) return;
    const b = r * w, a = b - w;
    for (let k = skirtL ? 0 : 1; k < (skirtR ? w - 1 : w - 2); k++) idx.push(a + k, a + k + 1, b + k, a + k + 1, b + k + 1, b + k);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const at = Math.floor(rows.length / 2) * w + 1 + Math.floor(m / 2);
  if (geo.getAttribute('normal').getY(at) < 0) { // fix winding if the side normal convention flipped it
    for (let t = 0; t < idx.length; t += 3) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
    geo.setIndex(idx); geo.computeVertexNormals();
  }
  const p = geo.getAttribute('position');
  for (let k = 0; k < ys.length; k++) p.setY(k, ys[k]);
  return geo;
}

const MARKINGS: Record<string, string> = {
  highway: `float ac = q.y * 9.5;
    paint += step(abs(abs(ac) - 0.3), 0.09); pc = abs(ac) < 0.7 ? vec3(0.9, 0.7, 0.12) : pc;
    paint += step(abs(abs(ac) - 4.1), 0.08) * step(0.55, fract(q.x / 12.0));
    paint += step(abs(abs(ac) - 7.95), 0.1);`,
  road: `float ac = q.y * 5.5;
    paint += step(abs(abs(ac) - 0.18), 0.07); pc = abs(ac) < 0.5 ? vec3(0.9, 0.7, 0.12) : pc;
    paint += step(abs(abs(ac) - 5.05), 0.09);`,
  mountain: `float ac = q.y * 4.5;
    paint += step(abs(ac), 0.08) * step(0.5, fract(q.x / 9.0)); pc = abs(ac) < 0.4 ? vec3(0.9, 0.7, 0.12) : pc;
    paint += step(abs(abs(ac) - 4.1), 0.08);`,
  street: `float ac = q.y * 5.0;
    paint += step(abs(ac), 0.07) * step(0.5, fract(q.x / 6.0));`,
};

function ribbons(c: RuralCtx, junctions: Junction[]) {
  const byKind = new Map<string, THREE.BufferGeometry[]>();
  GRADED.forEach((g, gi) => {
    const def = g.def;
    if (def.kind === 'dirt') return;
    // trim the ends that tuck under a higher-priority road (T junctions)
    let i0 = 0, i1 = g.pts.length - 1;
    const majors = GRADED.slice(0, gi);
    const trim = (i: number, step: number, pinned: boolean | undefined): number => {
      if (!pinned) return i;
      let best: GradedRoad | null = null, bd = Infinity;
      for (const m of majors) { const d = distTo(m, g.pts[i][0], g.pts[i][1]); if (d < bd) { bd = d; best = m; } }
      if (!best || bd > best.def.half + 2) return i;
      const [x, z] = g.pts[i];
      junctions.push({ name: `${def.name} / ${best.def.name}`, x, z, y: sampleH(x, z), major: best.def.name, minor: def.name });
      while (i > 0 && i < g.pts.length - 1 && distTo(best, g.pts[i][0], g.pts[i][1]) < best.def.half - 1.2) i += step;
      return i;
    };
    i0 = trim(i0, 1, def.pinStart);
    i1 = trim(i1, -1, def.pinEnd);
    if (i1 - i0 < 2) return;
    const lats = acrossOf(def.half), us = lats.map((l) => l / def.half), rows: Parameters<typeof strip>[1] = [];
    let dist = 0;
    for (let i = i0; i <= i1; i += 0.5) {
      if (i > i0) { const a = Math.ceil(i) - 1; dist += 0.5 * Math.hypot(g.pts[a + 1][0] - g.pts[a][0], g.pts[a + 1][1] - g.pts[a][1]); }
      rows.push({ i, lats, v: dist, us });
    }
    const geo = strip(g, rows, 0, true, true);
    const list = byKind.get(def.kind) ?? [];
    list.push(geo); byKind.set(def.kind, list);
  });
  for (const [kind, geos] of byKind) {
    const m = asphalt(`rural-${kind}-v1`, MARKINGS[kind]);
    m.polygonOffsetFactor = kind === 'highway' ? -1.5 : -1; m.polygonOffsetUnits = kind === 'highway' ? -1.5 : -1;
    const merged = mergeGeos(geos);
    const mesh = new THREE.Mesh(merged, m);
    mesh.name = `rural-road-${kind}`; mesh.userData.landmark = true; // ground: FrameBudgetGovernor must not hide it from far away
    mesh.receiveShadow = true;
    c.group.add(mesh);
  }
}

/** Driveways (mouth on the road -> site centre) that rails must leave open: farm drives + pads with a road anchor. */
const DRIVES: [number, number, number, number][] = [
  ...FARMSTEADS.map((f) => [f.road[0], f.road[1], f.x, f.z] as [number, number, number, number]),
  ...PADS.filter((p) => p.ax !== undefined && p.az !== undefined).map((p) => [p.ax!, p.az!, p.x, p.z] as [number, number, number, number]),
];
/** Skyway mouths: other roads' rails must not cross the slip lanes here. */
const MOUTHS: [number, number][] = [[-620, -588], [650, -588]];
function segDist(x: number, z: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  // extend the drive 14 m back across the road from the mouth so the near + far rails are both cut
  const t = Math.max(-14 / Math.sqrt(l2), Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}
/** Rail gaps cut for driveways / skyway mouths (diagnostics). */
export let railGapsCut = 0;
/** Guard rails: highway both sides, mountain road on the drop side; skipped at junction mouths, driveways, skyway mouths. */
function rails(c: RuralCtx) {
  const M: THREE.Matrix4[] = [];
  railGapsCut = 0;
  const q = new THREE.Quaternion(), X = new THREE.Vector3(1, 0, 0), d = new THREE.Vector3();
  GRADED.forEach((g) => {
    const def = g.def;
    if (def.kind !== 'highway' && def.kind !== 'mountain') return;
    const others = GRADED.filter((o) => o !== g);
    for (const side of [-1, 1]) {
      const off = side * (def.half + 0.7);
      // drop side (mountain): terrain beyond the embankment lies > 2 m below the road; dilated so runs don't flicker
      const dropOK: boolean[] = [];
      if (def.kind === 'mountain') {
        const q = g.pts.map((_, i) => {
          let drop = 0;
          for (const o of [def.half + 6, def.half + 11, def.half + 17]) { const [ox, , oz] = surf(g, i, side * o); drop = Math.max(drop, g.y[i] - sampleH(ox, oz)); }
          return drop > 2.0;
        });
        for (let i = 0; i < q.length; i++) { let k = false; for (let j = Math.max(0, i - 3); j <= Math.min(q.length - 1, i + 3); j++) k = k || q[j]; dropOK.push(k); }
      }
      let run: [number, number, number][] = [];
      const term = (a: [number, number, number], b: [number, number, number]) => { // flared terminal dipping into the ground
        d.set(a[0] - b[0], 0, a[2] - b[2]).normalize(); d.y = -0.45; d.normalize();
        q.setFromUnitVectors(X, d);
        M.push(new THREE.Matrix4().compose(new THREE.Vector3(a[0], a[1], a[2]), q, new THREE.Vector3(2.0, 1, 1)));
      };
      const flush = () => {
        if (run.length >= 2) { term(run[0], run[1]); term(run[run.length - 1], run[run.length - 2]); }
        for (let k = 0; k + 1 < run.length; k += 3) {
          const a = run[k], b = run[Math.min(run.length - 1, k + 3)];
          d.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          const len = d.length(); if (len < 0.5) continue;
          q.setFromUnitVectors(X, d.normalize());
          c.world.createCollider(RAPIER.ColliderDesc.cuboid(len / 2, 0.45, 0.12).setTranslation((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.45, (a[2] + b[2]) / 2).setRotation(q));
        }
        run = [];
      };
      const keepAt = (i: number) => {
        const [x, , z] = surf(g, i, off);
        let keep = true;
        for (const o of others) if (distTo(o, x, z) < o.def.half + 5) { keep = false; break; }
        if (keep && def.kind === 'mountain') keep = dropOK[i];
        if (Math.max(Math.abs(x), Math.abs(z)) < OUTER + 9) keep = false; // no rail ends poking into the city ring road / mouth
        if (!keep) return 0;
        if (def.name !== 'Bayline Skyway' && MOUTHS.some(([mx, mz]) => Math.abs(z - mz) < 13 && Math.abs(x - mx) < 22)) return -1;
        for (const [ax, az, bx, bz] of DRIVES) if (segDist(x, z, ax, az, bx, bz) < 4.5) return -1;
        return 1;
      };
      const ks = g.pts.map((_, i) => keepAt(i));
      for (let i = 0; i < g.pts.length - 1; i++) {
        if (ks[i] !== 1) { if (ks[i] === -1 && run.length) railGapsCut++; flush(); continue; }
        const [x, y, z] = surf(g, i, off);
        run.push([x, y, z]);
        if (ks[i + 1] !== 1) continue; // no beam module reaching into a gap
        const [nx2, ny2, nz2] = surf(g, i + 1, off);
        d.set(nx2 - x, ny2 - y, nz2 - z);
        const len = d.length();
        q.setFromUnitVectors(X, d.normalize());
        M.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(len, 1, 1)));
      }
      flush();
    }
  });
  // module: post at x=0 (0.12 m wide after the ~4 m x-scale) + W-beam from x=0..1
  const geo = mergeGeos([
    xf(new THREE.BoxGeometry(0.03, 0.85, 0.12), 0, 0.42, 0),
    xf(new THREE.BoxGeometry(1.0, 0.3, 0.06), 0.5, 0.62, 0.05),
    xf(new THREE.BoxGeometry(1.0, 0.06, 0.1), 0.5, 0.78, 0.05),
  ]);
  const mat = mats.std({ color: 0xb4b8bc, metalness: 0.6, roughness: 0.38 });
  // far tier beyond 130 m: the W-beam as one box (posts dropped; 12 tris vs 36), 128 m chunks
  addChunked(c.group, 'rural-rail', geo, mat, M, undefined, 'cast', 128, { at: [130], tiers: [{ geo: new THREE.BoxGeometry(1.0, 0.36, 0.08).translate(0.5, 0.64, 0.05) }] });
  return M.length;
}

/** Cat-eyes along the highway lane dividers + edge lines (retro-reflective glow at night). */
function catEyes(c: RuralCtx) {
  const M: THREE.Matrix4[] = [];
  for (const g of GRADED) {
    if (g.def.kind !== 'highway') continue;
    for (let i = 0; i < g.pts.length; i += 3) for (const lat of [-7.95, -4.1, -0.6, 0.6, 4.1, 7.95]) {
      const [x, y, z] = surf(g, i, lat);
      if (GRADED.some((o) => o !== g && o.def.kind !== 'dirt' && distTo(o, x, z) < o.def.half)) continue;
      M.push(mat4(x, y + LIFT + 0.02, z, 0, 0.12, 0.05, 0.12));
    }
  }
  // far tier beyond 70 m: the top face only (2 tris vs 12; a 12 cm stud is sub-pixel there), 128 m chunks
  addChunked(c.group, 'rural-cateye', new THREE.BoxGeometry(1, 1, 1), glowMat(1.0, 0.82, 0.45, 0.9), M, undefined, 'none', 128, { at: [70], tiers: [{ geo: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0.5, 0) }] });
}

/** Overhead sign gantries on the ring (one atlas texture, two panels each, one per carriageway). */
const GANTRIES: { at: [number, number]; fwd: string[]; back: string[] }[] = [
  { at: [-430, -734], fwd: ['NORTHGATE', 'CITY CENTRE  ▸'], back: ['MOUNT HAVOC', 'DOCKS · SKYWAY  ▸'] },
  { at: [244, -736], fwd: ['RESERVOIR', 'TURBINE RIDGE  ▸'], back: ['CITY CENTRE', 'MOUNT HAVOC  ▸'] },
  { at: [969, -470], fwd: ['SANDPIPER', 'AIRPORT  ▸'], back: ['QUARRY', 'SKYWAY · RESERVOIR  ▸'] },
  { at: [968, 340], fwd: ['AIRPORT', 'SUNSET SHORE  ▸'], back: ['SANDPIPER', 'QUARRY  ▸'] },
];
function gantries(c: RuralCtx) {
  const ring = GRADED[0];
  const atlas = canvasTex(1024, 1024, (x) => {
    GANTRIES.forEach((gt, gi) => [gt.fwd, gt.back].forEach((lines, k) => {
      const ox = k * 512, oy = gi * 256;
      x.fillStyle = '#1f6b3a'; x.fillRect(ox, oy, 512, 256);
      x.strokeStyle = '#f2f2ea'; x.lineWidth = 8; x.strokeRect(ox + 10, oy + 10, 492, 236);
      x.fillStyle = '#f4f4ee'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.font = 'bold 62px Arial, sans-serif'; x.fillText(lines[0], ox + 256, oy + 92);
      x.font = 'bold 46px Arial, sans-serif'; x.fillText(lines[1], ox + 256, oy + 172);
    }));
  });
  const panels: THREE.BufferGeometry[] = [];
  const steel: THREE.Matrix4[] = [];
  const unit = new THREE.BoxGeometry(1, 1, 1); unit.translate(0, 0.5, 0);
  GANTRIES.forEach((gt, gi) => {
    let i = 1, bd = Infinity;
    ring.pts.forEach(([x, z], j) => { const d = Math.hypot(x - gt.at[0], z - gt.at[1]); if (d < bd && j > 0 && j < ring.pts.length - 1) { bd = d; i = j; } });
    const a = ring.pts[i - 1], b = ring.pts[i + 1];
    const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]); // travel direction as yaw (+z forward)
    const span = ring.def.half + 1.9; // legs outside the rails and the half+1.5 m clearance band
    const [lx, ly, lz] = surf(ring, i, -span), [rx, ry, rz] = surf(ring, i, span);
    const top = Math.max(ly, ry) + 7.2;
    for (const [px, py, pz] of [[lx, ly, lz], [rx, ry, rz]]) {
      steel.push(mat4(px, py, pz, yaw, 0.5, top - py + 0.6, 0.5));
      c.world.createCollider(RAPIER.ColliderDesc.cuboid(0.25, (top - py) / 2, 0.25).setTranslation(px, py + (top - py) / 2, pz));
    }
    const [mx, , mz] = surf(ring, i, 0);
    steel.push(mat4(mx, top, mz, yaw + Math.PI / 2, span * 2 + 0.6, 0.7, 0.5));
    steel.push(mat4(mx, top + 0.9, mz, yaw + Math.PI / 2, span * 2 + 0.6, 0.18, 0.3));
    // panels: forward carriageway is on the right of travel (lat > 0) and faces oncoming (-travel)
    [1, -1].forEach((side, k) => {
      const [px, , pz] = surf(ring, i, side * 5.2);
      const p = new THREE.PlaneGeometry(6.4, 3.2);
      const uvs = p.getAttribute('uv') as THREE.BufferAttribute;
      for (let v = 0; v < uvs.count; v++) uvs.setXY(v, (k * 512 + uvs.getX(v) * 512) / 1024, 1 - (gi * 256 + (1 - uvs.getY(v)) * 256) / 1024);
      panels.push(xf(p, px, top - 1.2, pz, side > 0 ? yaw + Math.PI : yaw));
    });
  });
  c.group.add(instanced(unit, mats.std({ color: 0x8c9196, metalness: 0.65, roughness: 0.4 }), steel, undefined, 'cast', 'rural-gantry-steel'));
  const pm = hook(new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.55, side: THREE.DoubleSide }), 'gantry-panel-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.45 * uNight;');
  });
  const pmesh = new THREE.Mesh(mergeGeos(panels), pm);
  pmesh.name = 'rural-gantry-panels';
  c.group.add(pmesh);
}

/** roads with street lighting all along, staggered left / right: the night drives of the stream demo use them */
const LIT_ROADS = new Set(['Bayline Ring', 'Skyway Link', 'Fortuna Loop']);
const LAMP_GAP = 42;

/** Lamps at junctions (both sides of the major road) and along LIT_ROADS, registered in the pooled-light list. */
function junctionLamps(c: RuralCtx, junctions: Junction[]) {
  const poles: THREE.Matrix4[] = [], bars: THREE.Matrix4[] = [];
  for (const j of junctions) {
    const major = GRADED.find((g) => g.def.name === j.major);
    if (!major || major.def.kind === 'dirt') continue;
    let bi = 0, bd = Infinity;
    major.pts.forEach(([x, z], i) => { const d = Math.hypot(x - j.x, z - j.z); if (d < bd) { bd = d; bi = i; } });
    for (const [di, side] of [[-4, 1], [4, -1]] as const) {
      const i = Math.max(1, Math.min(major.pts.length - 2, bi + di));
      const lat = side * (major.def.half + 2.2);
      const [x, , z] = surf(major, i, lat);
      if (GRADED.some((o) => o !== major && distTo(o, x, z) < o.def.half + 2.5)) continue; // never in another road's clearance band
      const y = sampleH(x, z);
      const [cx, , cz] = surf(major, i, 0);
      const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1;
      if (airstripClear(x, z) || airstripClear(x + (dx / l) * 2.6, z + (dz / l) * 2.6)) continue; // Fortuna runway keep-clear (pole + head)
      const yaw = Math.atan2(-dx / l, -dz / l);
      poles.push(mat4(x, y, z, yaw));
      bars.push(mat4(x + (dx / l) * 2.4, y + 7.98, z + (dz / l) * 2.4, yaw));
      c.lamps.push(new THREE.Vector3(x + (dx / l) * 2.4, y + 8.15, z + (dz / l) * 2.4));
      c.world.createCollider(RAPIER.ColliderDesc.cylinder(4.1, 0.14).setTranslation(x, y + 4.1, z));
    }
  }
  for (const g of GRADED) {
    if (!LIT_ROADS.has(g.def.name)) continue;
    let run = LAMP_GAP, side = 1;
    for (let i = 2; i < g.pts.length - 2; i++) {
      run += Math.hypot(g.pts[i][0] - g.pts[i - 1][0], g.pts[i][1] - g.pts[i - 1][1]);
      if (run < LAMP_GAP) continue;
      for (const s of [side, -side]) { // the other side when this one is a slope, another road or the runway
        const [x, ry, z] = surf(g, i, s * (g.def.half + 2.2)), [cx, , cz] = surf(g, i, 0), y = sampleH(x, z);
        const dx = cx - x, dz = cz - z, l = Math.hypot(dx, dz) || 1, hx = x + (dx / l) * 2.4, hz = z + (dz / l) * 2.4;
        if (Math.abs(y - ry) > 1.5 || airstripClear(x, z) || airstripClear(hx, hz)) continue;
        if (GRADED.some((o) => o !== g && distTo(o, x, z) < o.def.half + 2.5)) continue;
        if (c.lamps.some((q) => Math.hypot(q.x - hx, q.z - hz) < 22)) { run = 0; break; } // a junction lamp stands here
        const yaw = Math.atan2(-dx / l, -dz / l);
        poles.push(mat4(x, y, z, yaw));
        bars.push(mat4(hx, y + 7.98, hz, yaw));
        c.lamps.push(new THREE.Vector3(hx, y + 8.15, hz));
        c.world.createCollider(RAPIER.ColliderDesc.cylinder(4.1, 0.14).setTranslation(x, y + 4.1, z));
        run = 0; side = -s; break;
      }
    }
  }
  const metal = mats.std({ vertexColors: true, roughness: 0.42, metalness: 0.75 });
  addChunked(c.group, 'rural-lamp', furniture.lampPost(), metal, poles, undefined, 'cast', 512);
  const barMat = hook(new THREE.MeshStandardMaterial({ color: 0x2c2f33, roughness: 0.4 }), 'lampbar-v2', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += vec3(1.0, 0.72, 0.38) * 9.0 * uNight * step(vHbN.y, -0.5);');
  });
  addChunked(c.group, 'rural-lamp-glow', new THREE.BoxGeometry(0.42, 0.1, 1.0), barMat, bars, undefined, 'none', 512);
  return poles.length;
}

/** Reflective chevron boards on the outside of tight curves (radius < ~110 m) on paved roads. */
function chevrons(c: RuralCtx) {
  const M: THREE.Matrix4[] = [];
  for (const g of GRADED) {
    if (g.def.kind === 'dirt' || g.def.kind === 'street') continue;
    const p = g.pts, n = p.length;
    for (let i = 6; i < n - 6; i += 3) {
      const h1 = Math.atan2(p[i][1] - p[i - 6][1], p[i][0] - p[i - 6][0]), h2 = Math.atan2(p[i + 6][1] - p[i][1], p[i + 6][0] - p[i][0]);
      let dh = h2 - h1; dh = Math.atan2(Math.sin(dh), Math.cos(dh));
      if (Math.abs(dh) < 0.45) continue;
      const out = dh > 0 ? -1 : 1; // right turn (dh > 0) -> outside is the left edge
      const [x, , z] = surf(g, i, out * (g.def.half + 1.8));
      if (GRADED.some((o) => o !== g && distTo(o, x, z) < o.def.half + 3) || airstripClear(x, z)) continue;
      const [cx, , cz] = surf(g, i, 0);
      const yaw = Math.atan2(cx - x, cz - z); // board faces the road
      // board local +x = (cos yaw, -sin yaw); point the arrows along the travel direction (increasing i)
      const tx = p[i + 1][0] - p[i - 1][0], tz = p[i + 1][1] - p[i - 1][1];
      const sx = Math.cos(yaw) * tx - Math.sin(yaw) * tz >= 0 ? 1 : -1;
      M.push(mat4(x, sampleH(x, z), z, yaw, sx, 1, 1));
    }
  }
  if (!M.length) return 0;
  const tex = canvasTex(128, 128, (g) => {
    g.fillStyle = '#111'; g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#ffcc1a';
    for (const ox of [10, 58]) { g.beginPath(); g.moveTo(ox, 14); g.lineTo(ox + 26, 14); g.lineTo(ox + 60, 64); g.lineTo(ox + 26, 114); g.lineTo(ox, 114); g.lineTo(ox + 34, 64); g.closePath(); g.fill(); }
  });
  const board = new THREE.PlaneGeometry(1.2, 1.2); board.translate(0, 1.6, 0.06);
  const post = new THREE.BoxGeometry(0.08, 1.6, 0.08); post.translate(0, 0.8, 0);
  const uvp = post.getAttribute('uv') as THREE.BufferAttribute; for (let v = 0; v < uvp.count; v++) uvp.setXY(v, 0.02, 0.02); // black
  const mat = hook(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, side: THREE.DoubleSide }), 'rural-chevron-v1', baseHook, (s) => {
    s.fragmentShader = s.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.35 * uNight;');
  });
  addChunked(c.group, 'rural-delin', mergeGeos([board, post]), mat, M, undefined, 'none', 512);
  return M.length;
}

/** Asphalt pads for the lay-bys graded into the heightfield. */
function laybyPads(c: RuralCtx) {
  const geos: THREE.BufferGeometry[] = [];
  const n4 = Math.ceil(LAYBY.len / 4);
  for (const { road: g, i, side } of LAYBYS) {
    const rows: Parameters<typeof strip>[1] = [];
    for (let j = -n4; j <= n4; j += 0.5) { const lats = laybyLats(g, i + j, j, n4); rows.push({ i: i + j, lats: lats.map((l) => l * side), v: j * 4, us: lats }); }
    geos.push(strip(g, rows, 0.008, false, true));
  }
  if (!geos.length) return;
  const m = asphalt('rural-layby-v1', '');
  m.polygonOffsetFactor = -0.5; m.polygonOffsetUnits = -0.5;
  const mesh = new THREE.Mesh(mergeGeos(geos), m);
  mesh.name = 'rural-laybys'; mesh.receiveShadow = true;
  c.group.add(mesh);
  for (const { road: g, i } of LAYBYS) c.pois.push({ name: 'Mount Havoc lay-by', x: Math.round(g.pts[i][0]), z: Math.round(g.pts[i][1]), kind: 'lookout' });
}

/** Builds all paved-road dressing. Returns junctions (rural T-junctions + city connections). */
export function buildRuralRoads(c: RuralCtx): Junction[] {
  const junctions: Junction[] = [];
  ribbons(c, junctions);
  const nRail = rails(c);
  catEyes(c);
  gantries(c);
  const nChev = chevrons(c);
  laybyPads(c);
  const nLamps = junctionLamps(c, junctions);
  // city connections (start/end points that sit on the grid edge or the Skyway)
  const city: Junction[] = [
    { name: 'Skyway West / Bayline Ring', x: -620, z: -588, y: 0, major: 'Bayline Skyway', minor: 'Bayline Ring', city: true },
    { name: 'Skyway East / Skyway Link', x: 650, z: -588, y: 0, major: 'Bayline Skyway', minor: 'Skyway Link', city: true },
    ...GRADED.filter((g) => g.def.name.startsWith('North Spur')).map((g) => ({ name: `${g.def.name} / city x=${g.pts[0][0]}`, x: g.pts[0][0], z: -501, y: 0, major: 'city grid', minor: g.def.name, city: true })),
    { name: 'Bayline Ring / city z=492 (south ring road)', x: 501, z: 492, y: 0, major: 'city grid', minor: 'Bayline Ring', city: true },
    { name: 'Fortuna Bridge / city x=-410 (south)', x: -410, z: 501, y: 0, major: 'city grid', minor: 'Fortuna Bridge', city: true },
  ];
  junctions.push(...city);
  for (const j of junctions) c.pois.push({ name: j.name, x: Math.round(j.x), z: Math.round(j.z), kind: 'junction' });
  console.info(`[Rural] roads: ${GRADED.length} graded, ${junctions.length} junctions, ${nRail} rail modules, ${nLamps} junction lamps, ${nChev} chevrons`);
  return junctions;
}
