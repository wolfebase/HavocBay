import RAPIER from '@dimforge/rapier3d-compat';
import type { Rng } from './Layout';
import type { Plan, Frontage, Part } from './BlockPlan';
import type { DressKit } from './DressKit';
import { SHOP_ART, shopfrontArt } from './ShopArt';

const MUTE = { box() {}, lump() {} } as unknown as DressKit;

/**
 * Modelled ground-floor shopfronts over the facade shader's storefront band (Facade.ts: glass 0.45-3.3 m, transom
 * 2.75, sign band 3.62-4.42, bays of ~5 m): stone/painted piers between the bays (glass reads 0.3 m recessed),
 * plinths, stall risers + sills, a fascia ledge with soffit downlights, a top cornice, real door frames with metal
 * door leaves, transom bars, wall lanterns and door planters. One collider per frontage (0.3 m pier depth).
 */
const PIER: Record<string, number[]> = {
  downtown: [0x2e2f33, 0x1c1d20, 0xcfc6b2, 0x6a6e74, 0x3a3226],
  midtown: [0x7a3a2a, 0x234a3a, 0x1c1d20, 0xcfc6b2, 0x3a2a22, 0x1f2d4a],
  neon: [0x15161a, 0x1f2d4a, 0x3a1a3a, 0x2e2f33],
  beach: [0xf0ece2, 0xe8d8c0, 0x9ad0c8, 0xf0c8b8, 0xffffff],
  docks: [0x4a4f55, 0x3a3226, 0x5a3a2a],
  suburbs: [0xe8e4dc, 0x6a5a48],
};
const RISER = [0x2a2b2e, 0x1d3a34, 0x4a2a24, 0x8a8478, 0x30343c];
const METAL = [0x1a1b1d, 0x8a8f94, 0xa88a4a, 0x2a2c2e];

export function buildShopfronts(k: DressKit, world: RAPIER.World, R: Rng, plan: Plan) {
  let bays = 0, doors = 0;
  for (const f of plan.frontages) {
    const p = plan.parts[f.part];
    if (!p.shop || p.round || p.y0 > 1) continue;
    let r = shopfront(SHOP_ART ? MUTE : k, R, f, p); // muted: the seeded order R() stays as it was
    if (SHOP_ART) r = shopfrontArt(k, f, p);         // deeper frames, one owner per 1-3 bays (?shopfronts=0 = the old parts)
    bays += r.bays; doors += r.doors;
    // pier depth collider along the whole frontage (axis-aligned: frontages are always on a grid axis)
    const hx = f.nx !== 0 ? 0.16 : f.len / 2, hz = f.nx !== 0 ? f.len / 2 : 0.16;
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 1.8, hz).setTranslation(f.x + f.nx * 0.15, p.y0 + 1.8, f.z + f.nz * 0.15));
  }
  return { bays, doors };
}

function shopfront(k: DressKit, R: Rng, f: Frontage, p: Part) {
  const pal = PIER[f.dk] ?? PIER.midtown;
  const pier = pal[Math.floor(R() * pal.length)], riser = RISER[Math.floor(R() * RISER.length)], metal = METAL[Math.floor(R() * METAL.length)];
  const fascia = R() < 0.5 ? pier : shade(pier, 0.7);
  const yaw = Math.atan2(f.nx, f.nz);           // local +Z = outward
  const tx = f.nz, tz = -f.nx;                   // facade right axis (matches the shader's u)
  const y0 = p.y0, L = f.len;
  // world point at (t along, o out)
  const W = (t: number, o: number): [number, number] => [f.x + tx * t + f.nx * o, f.z + tz * t + f.nz * o];
  // wall-mounted pieces drop their hidden back face
  const B = (t: number, y: number, o: number, w: number, h: number, d: number, c: number, glow = 0) => { const [x, z] = W(t, o); k.box(x, y0 + y, z, w, h, d, c, yaw, glow, o - d / 2 < 0.02 ? 63 & ~32 : 63); };
  const nb = Math.max(1, Math.floor(L / 5 + 0.02)), bw = L / nb;
  // piers (+ plinths) at every bay boundary; slimmer at the corners
  for (let i = 0; i <= nb; i++) {
    const end = i === 0 || i === nb, w = end ? 0.6 : 0.9;
    const t = end ? (i === 0 ? -L / 2 + 0.3 : L / 2 - 0.3) : -L / 2 + i * bw;
    B(t, 0, 0.15, w, 3.32, 0.3, pier);
    B(t, 0, 0.18, w + 0.06, 0.42, 0.36, shade(pier, 0.75));
    B(t, 3.0, 0.17, w + 0.04, 0.08, 0.34, shade(pier, 1.15));          // capital band
  }
  // fascia ledge + soffit downlights + top cornice
  B(0, 3.3, 0.22, L + 0.1, 0.32, 0.44, fascia);
  B(0, 4.42, 0.12, L + 0.2, 0.16, 0.24, shade(pier, 1.1));
  const lantern = R() < 0.35, planters = R() < 0.4 && f.dk !== 'docks';
  let doors = 0;
  const doorBay = Math.floor(R() * nb);
  for (let b = 0; b < nb; b++) {
    const tc = -L / 2 + (b + 0.5) * bw, inner = bw - 0.9;
    B(tc, 3.26, 0.32, 0.16, 0.04, 0.16, 0xfff0d8, 1);                    // downlight
    const hasDoor = b === doorBay || (nb > 2 && R() < 0.25);
    const dw = hasDoor ? (inner > 3.6 && R() < 0.45 ? 1.8 : 1.05) : 0;
    const dOff = hasDoor && inner > 2.6 ? (R() < 0.5 ? 0 : (R() < 0.5 ? -1 : 1) * (inner / 2 - dw / 2 - 0.25)) : 0;
    // stall riser + sill either side of the door opening
    const segs: [number, number][] = hasDoor ? [[-inner / 2, dOff - dw / 2 - 0.1], [dOff + dw / 2 + 0.1, inner / 2]] : [[-inner / 2, inner / 2]];
    for (const [a, c] of segs) {
      if (c - a < 0.1) continue;
      B(tc + (a + c) / 2, 0, 0.05, c - a, 0.45, 0.1, riser);
      B(tc + (a + c) / 2, 0.45, 0.07, c - a, 0.05, 0.14, shade(riser, 1.4));
    }
    B(tc, 2.72, 0.03, inner, 0.06, 0.06, metal);                         // transom bar
    if (hasDoor) {
      doors++;
      const dt = tc + dOff;
      // frame: jambs + head + threshold
      for (const s of [-1, 1]) B(dt + s * (dw / 2 + 0.05), 0, 0.06, 0.1, 2.72, 0.12, metal);
      B(dt, 2.62, 0.06, dw + 0.2, 0.12, 0.12, metal);
      B(dt, 0, 0.12, dw + 0.3, 0.03, 0.3, 0x8a8478);
      // leaf / leaves: stiles, kick plate, top rail, push bar
      const leaves = dw > 1.5 ? 2 : 1, lw = dw / leaves;
      for (let l = 0; l < leaves; l++) {
        const lc = dt - dw / 2 + lw * (l + 0.5);
        for (const s of [-1, 1]) B(lc + s * (lw / 2 - 0.04), 0, 0.03, 0.08, 2.6, 0.05, metal);
        B(lc, 0, 0.03, lw, 0.28, 0.05, metal);
        B(lc, 2.52, 0.03, lw, 0.08, 0.05, metal);
        B(lc, 1.0, 0.07, lw - 0.24, 0.05, 0.05, 0xc8ccd0);
      }
      if (lantern) for (const s of [-1, 1]) {
        B(dt + s * (dw / 2 + 0.35), 2.1, 0.12, 0.06, 0.3, 0.24, 0x1a1b1d);  // bracket
        B(dt + s * (dw / 2 + 0.35), 1.92, 0.24, 0.16, 0.26, 0.16, 0xffd8a0, 1);
      }
      if (planters) for (const s of [-1, 1]) {
        const pt = dt + s * (dw / 2 + 0.55);
        if (Math.abs(pt - tc) > inner / 2 - 0.2) continue;
        B(pt, 0, 0.42, 0.5, 0.55, 0.5, R() < 0.5 ? 0x2a2b2e : 0xb8ac98);
        const [x, z] = W(pt, 0.42); k.lump(x, y0 + 0.5, z, 0.34, 0.42, 0.34, R() < 0.5 ? 0x2f5a2a : 0x3e6a30, R() * 3);
      }
    }
  }
  return { bays: nb, doors };
}

export function shade(c: number, k: number): number {
  const r = Math.min(255, ((c >> 16) & 255) * k), g = Math.min(255, ((c >> 8) & 255) * k), b = Math.min(255, (c & 255) * k);
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}
