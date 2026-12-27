import { addSidewalkBox, addSidewalkObstacle } from './SidewalkObstacles';
import * as THREE from 'three';
import { lodBuild } from './Materials';
import RAPIER from '@dimforge/rapier3d-compat';
import { BLOCK, type Rng } from './Layout';
import type { Plan, Part } from './BlockPlan';
import { STYLE, FLOOR_H } from './Facade';
import type { PropsBuilder } from './Props';
import { DressKit, sharedDressMaterial } from './DressKit';
import { inst } from '../render/SharedInst';
import { tree } from './TreeInst';
import { keepOut } from './KeepOut';
import { buildShopfronts, shade } from './Shopfronts';

/**
 * Street-level dressing for the city grid (the part players see most): modelled shopfronts, extra street furniture
 * (bike racks, utility cabinets, parking signs, concrete planters, map kiosks, cafe tables + destructible planters /
 * news boxes via PropsBuilder) and alley dressing (fire escapes, wall + window AC units, condensers, downspouts,
 * trash bags, crates, pallets). Static detail is merged per chunk into four size layers (see buildStreetDress).
 */
const KERB_OFF = BLOCK / 2 - 0.85, BLD_OFF = BLOCK / 2 - 4.0;
const IRON = 0x24262a;

export function buildStreetDress(group: THREE.Group, world: RAPIER.World, R: Rng, plan: Plan, props: PropsBuilder, extra?: (k: DressKit, esc: DressKit) => void) {
  // two layers per 128 m chunk: all small detail (shopfronts, furniture, wall units, clutter: no shadows, 160 m) and
  // fire escapes (the only casters, 200 m). Merged = one draw per chunk per layer.
  const shopK = new DressKit(128), k = shopK, acK = shopK, escK = new DressKit(128);
  // distance tiers (64 m chunks): parts under 0.6 m (plates, buttons, handles, rails) end at 75 m, parts
  // under 1.5 m (tables, chairs, AC units, bins, crates) at 125 m; the rest keeps 160 m
  if (lodBuild()) { shopK.fine = 0.6; shopK.mid = 1.5; } // (escapes stay whole: they cast, more chunks = more shadow draws)
  // drivable alley lanes / mouths + landmark footprints stay clear of furniture and wall clutter (KeepOut.ts)
  const shops = buildShopfronts(shopK, world, R, plan);
  shopK.keep = (x, z) => keepOut(x, z, 0.8);
  const solid = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => { if (keepOut(x, z, Math.max(hx, hz))) return; addSidewalkBox(x, z, hx, hz); world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z)); };
  let furn = 0;
  for (const lot of plan.lots) {
    const dk = lot.dist.key;
    if (lot.kind === 'central' || dk === 'suburbs' || dk === 'docks') continue;
    const S = 0.18;
    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as [number, number][]) {
      if (lot.kind === 'canal' && nx !== 0) continue;
      const P = (o: number, t: number): [number, number] => [lot.cx + nx * o + (nz !== 0 ? t : 0), lot.cz + nz * o + (nx !== 0 ? t : 0)];
      const faceRoad = Math.atan2(-nx, -nz), along = nx !== 0 ? 0 : Math.PI / 2;
      const hx = (w: number, d: number) => (nx !== 0 ? d : w) / 2, hz = (w: number, d: number) => (nx !== 0 ? w : d) / 2;
      // bike rack: 3 inverted-U hoops perpendicular to the kerb
      if (R() < 0.35) {
        const col = R() < 0.5 ? 0x9aa0a6 : 0x1e2022;
        for (let i = 0; i < 3; i++) {
          const [x, z] = P(KERB_OFF - 0.7, -21 + i * 0.9);
          for (const s of [-1, 1]) { const [a, b] = [x + nx * s * 0.3, z + nz * s * 0.3]; k.box(a, S, b, 0.05, 0.82, 0.05, col, along); }
          k.box(x, S + 0.8, z, 0.05, 0.05, 0.65, col, along + Math.PI / 2);
        }
        furn++;
      }
      // utility cabinet (solid)
      if (R() < 0.3) {
        const [x, z] = P(KERB_OFF - 0.55, 20);
        const c = [0x55665a, 0x8a8f8a, 0x4a5560][Math.floor(R() * 3)];
        k.box(x, S, z, 0.95, 0.12, 0.55, 0x6a6a66, faceRoad);
        k.box(x, S + 0.12, z, 0.9, 1.2, 0.5, c, faceRoad);
        k.box(x, S + 1.32, z, 0.98, 0.05, 0.58, shade(c, 0.8), faceRoad);
        const [dx, dz] = P(KERB_OFF - 0.55 + 0.26, 20); k.box(dx, S + 0.25, dz, 0.02, 0.95, 0.4, shade(c, 0.7), faceRoad + Math.PI / 2);
        solid(x, S, z, hx(0.95, 0.55), 0.68, hz(0.95, 0.55));
        furn++;
      }
      // parking / no-stopping sign
      if (R() < 0.45) {
        const [x, z] = P(KERB_OFF + 0.25, -6);
        k.prism(x, S, z, 0.035, 2.7, 0x8a8f94, 5);
        const plate = R() < 0.5 ? 0x2050a0 : 0xc02a22;
        k.box(x, S + 2.05, z, 0.45, 0.6, 0.03, plate, faceRoad);
        k.box(x, S + 2.25, z, 0.3, 0.12, 0.035, 0xf0f0ea, faceRoad);
      }
      if (dk === 'downtown' || dk === 'beach' || dk === 'midtown') {
        // concrete planters with shrubs (solid)
        if (R() < 0.4) for (const t of [-11, 11]) {
          const [x, z] = P(KERB_OFF - 0.95, t);
          k.box(x, S, z, 1.6, 0.6, 1.0, 0xb4aea4, along + Math.PI / 2);
          k.box(x, S + 0.6, z, 1.66, 0.06, 1.06, 0xc4beb4, along + Math.PI / 2);
          inst.add(tree('bush'), { x, y: S + 0.52, z, rotY: along + Math.PI / 2, sx: 0.78, sy: 0.7 + R() * 0.25, sz: 0.52 }); // real leaves on desktop, a round clipped bush on phones
          solid(x, S, z, hx(1.6, 1.0), 0.33, hz(1.6, 1.0));
          furn++;
        }
        // destructible news boxes (colour mix) + planters by the building line
        if (R() < 0.35) for (const t of [-5.5, -4.9]) { const [x, z] = P(BLD_OFF + 0.85, t); props.put('newsbox', x, S, z, faceRoad, true, new THREE.Color([0x2a5ab0, 0xc03028, 0xe0b020, 0x30a050, 0xf0f0ea, 0x6a2a8a][Math.floor(R() * 6)])); }
        if (R() < 0.25) for (const t of [-23.5, 23.5]) { const [x, z] = P(BLD_OFF + 0.9, t); props.put('planter', x, S, z, 0); }
      }
      // lit map / ad kiosk downtown (solid)
      if (dk === 'downtown' && R() < 0.25) {
        const [x, z] = P(BLD_OFF + 1.4, -26);
        k.box(x, S, z, 1.3, 0.1, 0.4, 0x2a2c2e, along + Math.PI / 2);
        k.box(x, S + 0.1, z, 1.2, 2.1, 0.3, 0x2e3236, along + Math.PI / 2);
        for (const s of [-1, 1]) { const [a, b] = [x + nx * s * 0.16, z + nz * s * 0.16]; k.box(a, S + 0.5, b, 1.0, 1.4, 0.02, [0xe8dcc0, 0xc0d8f0, 0xf0c8d8][Math.floor(R() * 3)], along + Math.PI / 2, 0.6); }
        solid(x, S, z, hx(1.2, 0.3) + 0.05, 1.1, hz(1.2, 0.3) + 0.05);
        furn++;
      }
    }
  }
  const cafe = cafes(k, R, plan);
  const alley = alleys(k, R, plan, solid, acK, escK);
  shopK.keep = null;
  extra?.(shopK, escK); // alley dressing + landmark set-pieces share these chunk meshes (no extra draws)
  const mat = sharedDressMaterial();
  const verts = shopK.flush(group, 'street-detail', mat, 160, false, 75, 125) + escK.flush(group, 'street-dress-escapes', mat, 200, true);
  return { ...shops, furn, cafe, ...alley, verts };
}

/** Lot-side coordinate check: keep cafe sets off the building-line furniture slots of Props.ts / this file. */
function cafeFree(x: number, z: number, nx: number) {
  const P = BLOCK + 18, t = nx !== 0 ? z - (Math.floor(z / P) + 0.5) * P : x - (Math.floor(x / P) + 0.5) * P;
  return !(Math.abs(t) < 2.8 || (t > 4.6 && t < 11.4) || Math.abs(Math.abs(t + 0.3) - 5.2) < 1.4 || Math.abs(Math.abs(t) - 23.5) < 1.4 || Math.abs(t) > 27);
}

/** Cafe tables + chairs (+ parasols) on the sidewalk in front of some shopfronts. */
function cafes(k: DressKit, R: Rng, plan: Plan) {
  let n = 0;
  for (const f of plan.frontages) {
    const p = plan.parts[f.part];
    if (!p.shop || p.y0 > 1 || !(f.dk === 'downtown' || f.dk === 'midtown' || f.dk === 'beach' || f.dk === 'neon') || R() > 0.16) continue;
    const tx = f.nz, tz = -f.nx, yaw = Math.atan2(f.nx, f.nz);
    const parasol = R() < 0.5, pc = [0xe8e0d0, 0xb02828, 0x1f6a5a, 0x2a4a8a][Math.floor(R() * 4)], chair = R() < 0.5 ? 0x1c1d20 : 0x9a6a3a;
    const nt = Math.min(3, Math.floor(f.len / 4));
    for (let i = 0; i < nt; i++) {
      const t = -f.len / 2 + (i + 0.5) * (f.len / nt), x = f.x + tx * t + f.nx * 1.4, z = f.z + tz * t + f.nz * 1.4, y = p.y0;
      if (!cafeFree(x, z, f.nx)) continue;
      addSidewalkObstacle(x, z, 1.05); // table + both chairs (no collider: peds steer around via sidewalkObstacles)
      k.prism(x, y, z, 0.25, 0.03, 0x2a2b2e, 6);
      k.prism(x, y, z, 0.035, 0.72, 0x2a2b2e, 5);
      k.prism(x, y + 0.72, z, 0.36, 0.035, 0xe8e4dc, 8);
      for (const s of [-1, 1]) {
        const cx = x + tx * s * 0.62, cz = z + tz * s * 0.62, cy = yaw + (s > 0 ? -Math.PI / 2 : Math.PI / 2);
        k.box(cx, y + 0.44, cz, 0.42, 0.04, 0.42, chair, cy);
        k.boxC(cx - Math.sin(cy) * 0.2, y + 0.66, cz - Math.cos(cy) * 0.2, 0.42, 0.44, 0.03, chair, cy, -0.12);
        for (const q of [-1, 1]) k.box(cx + Math.cos(cy) * q * 0.19, y, cz - Math.sin(cy) * q * 0.19, 0.03, 0.44, 0.38, chair, cy);
      }
      if (parasol) { k.prism(x, y + 0.75, z, 0.025, 1.6, 0xd8d8d0, 4); k.lump(x, y + 2.1, z, 1.15, 0.28, 1.15, pc, 0.4); }
      n++;
    }
  }
  return n;
}

type Solid = (x: number, y: number, z: number, hx: number, hy: number, hz: number) => void;

/** Fire escapes, AC units, condensers, downspouts and trash on side / back walls (and some brick street faces). */
function alleys(k0: DressKit, R0: Rng, plan: Plan, solid0: Solid, ac0: DressKit, esc0: DressKit) {
  const front = new Set(plan.frontages.map((f) => `${f.part}:${f.nx},${f.nz}`));
  const ground = plan.parts.filter((p) => p.y0 < 1);
  const blocked = (x: number, z: number, self: Part) => ground.some((o) => o !== self && Math.abs(x - o.x) < o.w / 2 + 0.2 && Math.abs(z - o.z) < o.d / 2 + 0.2);
  let escapes = 0, acs = 0;
  for (const p of ground) {
    if (p.round || p.h < 9 || p.dk === 'suburbs' || p.dk === 'beach') continue;
    dress(p, p, R0, k0, solid0, ac0, esc0);
  }
  return { escapes, acs };
  function dress(self: Part, p: Part, R: Rng, k: DressKit, solid: Solid, acK: DressKit, escK: DressKit) {
    const brickish = p.style === STYLE.BRICK || p.style === STYLE.DECO, fh = FLOOR_H[p.style], gH = p.shop ? 4.6 : 0;
    const faces: [number, number, number][] = [[1, 0, p.d], [-1, 0, p.d], [0, 1, p.w], [0, -1, p.w]];
    for (const [nx, nz, len] of faces) {
      const fx = p.x + nx * p.w / 2, fz = p.z + nz * p.d / 2, yaw = Math.atan2(nx, nz), tx = nz, tz = -nx;
      const W = (t: number, o: number): [number, number] => [fx + tx * t + nx * o, fz + tz * t + nz * o];
      const street = front.has(`${plan.parts.indexOf(self)}:${nx},${nz}`);
      if (!street && (blocked(...W(0, 1.6), self) || blocked(...W(len / 3, 1.6), self) || blocked(...W(-len / 3, 1.6), self))) continue;
      const top = p.y0 + p.h - 1.5;
      // window AC units on brick / office walls (aligned to the facade shader's window grid)
      if (brickish || p.style === STYLE.OFFICE) {
        const cw0 = p.style === STYLE.BRICK ? 2.1 : p.style === STYLE.DECO ? 2.6 : 1.8, ncol = Math.max(1, Math.floor(len / cw0 + 0.02)), cw = len / ncol;
        const lo = p.style === STYLE.BRICK ? 0.24 : p.style === STYLE.DECO ? 0.1 : 0.28;
        for (let j = 0; p.y0 + gH + (j + 1) * fh < top; j++) for (let i = 0; i < ncol; i++) {
          if (R() > (street ? 0.06 : 0.12)) continue;
          const [x, z] = W(-len / 2 + (i + 0.5) * cw, 0.18);
          acK.box(x, p.y0 + gH + (j + lo) * fh - 0.02, z, 0.66, 0.44, 0.42, R() < 0.7 ? 0xd8d4c8 : 0xb8b8b0, yaw);
          acs++;
        }
      }
      // fire escape: per-floor iron platforms, rails, zig-zag stairs, drop ladder
      if (len > 9 && p.h > 12 && (brickish ? R() < (street ? 0.3 : 0.6) : !street && R() < 0.2)) {
        const ew = 4.6, ed = 1.15, tc = (R() - 0.5) * (len - ew - 2);
        const ys: number[] = [];
        for (let j = 0; p.y0 + gH + j * fh + 0.1 < top - 1; j++) { const y = p.y0 + gH + j * fh + 0.1; if (y > (street ? 6.0 : 3.0)) ys.push(y); }
        ys.forEach((y, j) => {
          const P = (t: number, o: number, yy: number, w: number, h: number, d: number) => { const [x, z] = W(tc + t, o); escK.box(x, yy, z, w, h, d, IRON, yaw); };
          P(0, ed / 2, y, ew, 0.05, ed);
          P(0, ed - 0.02, y + 0.98, ew, 0.04, 0.04);
          for (const s of [-1, 1]) { P(s * (ew / 2 - 0.02), ed / 2, y + 0.98, 0.04, 0.04, ed); P(s * (ew / 2 - 0.02), ed - 0.02, y, 0.04, 1.0, 0.04); }
          for (let q = -1; q <= 1; q++) P(q * 1.1, ed - 0.02, y, 0.035, 1.0, 0.035);
          if (j + 1 < ys.length) {
            const rise = ys[j + 1] - y, run = ew - 1.2, s = j % 2 ? -1 : 1, ang = Math.atan2(rise, run) * s, hyp = Math.hypot(rise, run);
            const [x, z] = W(tc, ed * 0.68);
            escK.boxC(x, y + rise / 2 + 0.03, z, hyp, 0.07, 0.62, IRON, yaw, 0, ang);
            const [hx2, hz2] = W(tc, ed - 0.04);
            escK.boxC(hx2, y + rise / 2 + 0.9, hz2, hyp, 0.04, 0.04, IRON, yaw, 0, ang);
          }
        });
        if (ys.length) { // drop ladder from the lowest platform
          const y = ys[0], L = Math.min(2.8, y - p.y0 - 2.2);
          for (const s of [-0.22, 0.22]) { const [x, z] = W(tc + ew / 2 - 0.5 + s, ed - 0.05); escK.box(x, y - L, z, 0.04, L, 0.04, IRON, yaw); }
          for (let r = 0.3; r < L; r += 0.35) { const [x, z] = W(tc + ew / 2 - 0.5, ed - 0.05); escK.box(x, y - r, z, 0.44, 0.03, 0.03, IRON, yaw); }
          escapes++;
        }
      }
      if (street) continue;
      // downspouts, wall split units, ground condensers, trash, crates, pallets
      for (const s of [-1, 1]) if (R() < 0.6) { const [x, z] = W(s * (len / 2 - 0.35), 0.08); acK.box(x, p.y0, z, 0.13, p.h - 0.3, 0.13, 0x3a3d40, yaw); }
      for (let i = 0, n = Math.floor(R() * 4); i < n; i++) {
        const [x, z] = W((R() - 0.5) * (len - 2), 0.15); acK.box(x, p.y0 + 2.5 + R() * Math.max(0.5, p.h - 5), z, 0.85, 0.55, 0.28, 0xe4e2dc, yaw);
      }
      if (R() < 0.55) for (let i = 0, n = 1 + Math.floor(R() * 2); i < n; i++) {
        const t = (R() - 0.5) * (len - 3), [x, z] = W(t, 0.42);
        acK.box(x, p.y0, z, 0.95, 0.78, 0.6, 0x8a8f94, yaw); acK.box(x, p.y0 + 0.78, z, 0.85, 0.03, 0.5, 0x2a2c2e, yaw);
        solid(x, p.y0, z, nx !== 0 ? 0.3 : 0.48, 0.39, nx !== 0 ? 0.48 : 0.3);
      }
      if (R() < 0.5) {
        const t0 = (R() - 0.5) * (len - 4);
        for (let i = 0, n = 3 + Math.floor(R() * 4); i < n; i++) {
          const [x, z] = W(t0 + (R() - 0.5) * 1.6, 0.45 + R() * 0.5);
          k.lump(x, p.y0, z, 0.32 + R() * 0.1, 0.26 + R() * 0.1, 0.3, [0x1a1b1d, 0x2a2c2e, 0x2a3a2a, 0x3a3a3e][Math.floor(R() * 4)], R() * 3);
        }
        if (R() < 0.6) { const [x, z] = W(t0 + 1.6, 0.42); k.box(x, p.y0, z, 0.62, 0.62, 0.62, 0x8a6a42, yaw + R() * 0.4); solid(x, p.y0, z, 0.31, 0.31, 0.31); }
        if (R() < 0.5) { const [x, z] = W(t0 - 1.7, 0.2); k.boxC(x, p.y0 + 0.55, z, 1.2, 1.0, 0.14, 0x9a7a50, yaw, -0.18); }
      }
    }
  }
}
