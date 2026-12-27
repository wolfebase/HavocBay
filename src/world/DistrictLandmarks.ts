import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { PITCH, SLAB, CENTRAL_PARK, DISTRICTS, rng } from './Layout';
import type { Plan } from './BlockPlan';
import type { Landmark } from './Parks';
import type { RuralApi } from './RuralWorld';
import { DressKit, sharedDressMaterial } from './DressKit';
import { addKeepOut } from './KeepOut';
import { LKit } from './LandmarkKit';
import * as LP from './LandmarkPieces';

/**
 * Two ORIGINAL landmark set-pieces per district (Midtown = the Midline district; Sandpiper = the outskirts village):
 * built into park / plaza / yard lots (Parks.ts skips its own fountain / trees / paths there, see landmarkLot) and one
 * cleared Neon Strip lot. Footprints go into KeepOut before the street furniture is placed; geometry merges into the
 * StreetDress chunk kits (+ one far kit for tall silhouettes) with the shared dress material; colliders for every
 * solid. districtLandmarks(): {id, name, district, pos, radius}[] for the map / missions lanes.
 */
export interface DistrictLandmark { id: string; name: string; district: string; pos: [number, number, number]; radius: number; }

interface Site {
  id: string; name: string; dk: keyof typeof DISTRICTS | 'sandpiper'; lot?: [number, number];
  /** offset from the lot centre, yaw, radius, keep-out half size */
  dx: number; dz: number; yaw: number; radius: number; keep: [number, number];
  /** Parks.ts: paved (plaza pavers instead of grass), clear (no trees / paths / benches), fountain kept */
  paved?: boolean; clear?: boolean; fountain?: boolean;
  build: (L: LKit, R: () => number) => void;
}

const NEON_LOT: [number, number] = [2, 1];
const SITES: Site[] = [
  { id: 'crown-plaza', name: 'Crown Plaza', dk: 'downtown', lot: [-1, -1], dx: 0, dz: 0, yaw: 0, radius: 22, keep: [7, 3], fountain: true, build: (L) => LP.crownPlaza(L) },
  { id: 'crown-transit', name: 'Crown Heights Transit Hub', dk: 'downtown', lot: [0, -2], dx: 0, dz: 0, yaw: 0, radius: 28, keep: [27.5, 7], clear: true, build: (L) => LP.transitHub(L) },
  { id: 'midline-market', name: 'Midline Market', dk: 'midtown', lot: [-2, 1], dx: 0, dz: 0, yaw: 0, radius: 26, keep: [25, 8], paved: true, clear: true, build: (L, R) => LP.market(L, R) },
  { id: 'midline-bandstand', name: 'Midline Bandstand', dk: 'midtown', lot: [CENTRAL_PARK[2][0], CENTRAL_PARK[2][1]], dx: 0, dz: 0, yaw: 0, radius: 9, keep: [6, 7], build: (L) => LP.bandstand(L) },
  { id: 'neon-pixel-row', name: 'Pixel Row Arcades', dk: 'neon', lot: NEON_LOT, dx: -14, dz: 0, yaw: 0, radius: 18, keep: [12, 26], build: (L, R) => LP.arcadeStrip(L, R) },
  { id: 'neon-starfall', name: 'Starfall Court', dk: 'neon', lot: NEON_LOT, dx: 13, dz: 2, yaw: 0, radius: 13, keep: [12, 12], build: (L) => LP.starfall(L) },
  { id: 'docks-crane-yard', name: 'Rust Docks Crane Yard', dk: 'docks', lot: [-5, -2], dx: 0, dz: 0, yaw: 0, radius: 28, keep: [0, 0], build: (L) => LP.craneYard(L) },
  { id: 'docks-ironworks', name: 'Old Ironworks Stack', dk: 'docks', lot: [-4, 0], dx: 0, dz: 0, yaw: 0, radius: 14, keep: [0, 0], build: (L) => LP.ironworks(L) },
  { id: 'palm-ballpark', name: 'Palm Flats Ballpark', dk: 'suburbs', lot: [4, -1], dx: 0, dz: 0, yaw: 0, radius: 27, keep: [27, 27], clear: true, build: (L) => { LP.ballpark(L); L.at(L.ox + 19, L.oy, L.oz - 19, -Math.PI / 4); LP.scoreboard(L); } },
  { id: 'palm-water-tower', name: 'Palm Flats Water Tower', dk: 'suburbs', lot: [0, -6], dx: 0, dz: 0, yaw: 0, radius: 9, keep: [8.5, 5.5], build: (L) => LP.waterTower(L) },
  { id: 'shore-overlook', name: 'Sunset Overlook', dk: 'beach', lot: [3, 5], dx: 0, dz: 16, yaw: 0, radius: 11, keep: [9, 8], clear: true, build: (L) => LP.overlook(L) },
  { id: 'shore-bandshell', name: 'Seashell Bandshell', dk: 'beach', lot: [-2, 4], dx: 0, dz: -12, yaw: 0, radius: 20, keep: [12, 16], clear: true, build: (L) => LP.bandshell(L) },
];
const CENTRE = (b: number) => (b + 0.5) * PITCH;
let OUT: DistrictLandmark[] = [];

/** {id, name, district, pos [x, ground y, z], radius} for every set-piece built so far. */
export function districtLandmarks(): readonly DistrictLandmark[] { return OUT; }

/** Parks.ts hook: how a park / plaza lot hosting a set-piece is dressed (null = not a landmark lot). */
export function landmarkLot(bi: number, bj: number): { paved: boolean; clear: boolean; fountain: boolean } | null {
  for (const s of SITES) if (s.lot && s.lot[0] === bi && s.lot[1] === bj && s.dk !== 'neon' && s.dk !== 'docks') return { paved: !!s.paved, clear: !!s.clear, fountain: !!s.fountain };
  return null;
}

/**
 * Before carveShops / buildings: empty the Neon Strip landmark lot (parts + frontages, indices remapped) and register
 * every city footprint in KeepOut (yard pieces register after their free strip is known, at build time).
 */
export function planLandmarks(plan: Plan) {
  OUT = [];
  const cx = CENTRE(NEON_LOT[0]), cz = CENTRE(NEON_LOT[1]);
  const inLot = (x: number, z: number) => Math.abs(x - cx) < 32 && Math.abs(z - cz) < 32;
  const map = new Map<number, number>(), parts = [];
  for (let i = 0; i < plan.parts.length; i++) { const p = plan.parts[i]; if (inLot(p.x, p.z)) continue; map.set(i, parts.length); parts.push(p); }
  plan.parts = parts;
  plan.frontages = plan.frontages.filter((f) => map.has(f.part)).map((f) => ({ ...f, part: map.get(f.part)! }));
  for (const s of SITES) {
    if (!s.lot || !s.keep[0]) continue;
    const x = CENTRE(s.lot[0]) + s.dx, z = CENTRE(s.lot[1]) + s.dz;
    addKeepOut(x - s.keep[0], z - s.keep[1], x + s.keep[0], z + s.keep[1]);
  }
}

/** yard lots: which strip (beside the container stacks) is free - returns [origin x, z, yaw] for a piece 9 m deep */
function yardStrip(world: RAPIER.World, cx: number, cz: number): [number, number, number] {
  const hits = (x: number, z: number, hx: number, hz: number) => {
    let n = 0;
    world.intersectionsWithShape({ x, y: SLAB + 1.5, z }, { x: 0, y: 0, z: 0, w: 1 }, new RAPIER.Cuboid(hx, 1, hz), () => { n++; return true; });
    return n;
  };
  // strip A: z in [cz+15, cz+26] (stacks laid along z); strip B: x in [cx+15, cx+26]
  if (hits(cx, cz + 20.5, 24, 5) === 0) return [cx, cz + 16, 0];
  return [cx + 16, cz, Math.PI / 2];
}

/** Build the city set-pieces into the StreetDress kits (k: detail, e: casters) + a far kit for tall silhouettes. */
export function buildDistrictLandmarks(k: DressKit, e: DressKit, group: THREE.Group, world: RAPIER.World, landmarks: Landmark[], seed: number) {
  const far = new DressKit(256);
  const L = new LKit(k, e, far, world);
  for (const s of SITES) {
    if (!s.lot) continue;
    const R = rng(seed ^ (s.id.length * 7919 + s.id.charCodeAt(0) * 131));
    let x = CENTRE(s.lot[0]) + s.dx, z = CENTRE(s.lot[1]) + s.dz, yaw = s.yaw;
    if (s.dk === 'docks') {
      // the free strip beside the yard's container stacks: crane legs straddle it; the ironworks sits in it, 6 m along
      const [sx, sz, sy] = yardStrip(world, x, z), cs = Math.cos(sy), sn = Math.sin(sy);
      const crane = s.id === 'docks-crane-yard';
      x = crane ? sx : sx + sn * 4.5 + cs * 6; z = crane ? sz : sz + cs * 4.5 - sn * 6; yaw = sy;
      const h = crane ? 27 : 10, cxk = crane ? x + sn * 4.5 : x, czk = crane ? z + cs * 4.5 : z;
      addKeepOut(cxk - h, czk - h, cxk + h, czk + h);
    }
    L.at(x, SLAB, z, yaw);
    s.build(L, R);
    const [px, pz] = s.id === 'docks-crane-yard' ? L.at(x, SLAB, z, yaw).P(0, 4.5) : [x, z];
    OUT.push({ id: s.id, name: s.name, district: DISTRICTS[s.dk as keyof typeof DISTRICTS].name, pos: [px, SLAB, pz], radius: s.radius });
    landmarks.push({ name: s.name, position: new THREE.Vector3(px, SLAB, pz) });
  }
  far.flush(group, 'landmarks-far', sharedDressMaterial(), 900, true);
  return { sites: OUT.length, colliders: L.colliders };
}

/**
 * Sandpiper (outskirts village) set-pieces on free, flat ground near the village: the village green (gazebo + well)
 * close to the lane, the bluff lookout on the highest free spot within 260 m. Own kit (one draw when within 450 m).
 */
export function buildSandpiperLandmarks(group: THREE.Group, world: RAPIER.World, rural: RuralApi, landmarks: Landmark[]) {
  const VX = 1110, VZ = 260;
  const kit = new DressKit(512), L = new LKit(kit, kit, kit, world);
  const roadClear = (x: number, z: number, m: number) => {
    for (const r of rural.roads) {
      const P = r.pts, half = r.width / 2;
      if (!P.length) continue;
      for (let i = 1; i < P.length; i++) {
        const [ax, , az] = P[i - 1], [bx, , bz] = P[i];
        if (Math.abs(x - ax) > 60 && Math.abs(x - bx) > 60) continue;
        const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2));
        if (Math.hypot(x - ax - dx * t, z - az - dz * t) < half + m) return false;
      }
    }
    return true;
  };
  const flat = (x: number, z: number, r: number) => {
    let lo = 1e9, hi = -1e9;
    for (let i = 0; i < 9; i++) { const a = (i / 8) * Math.PI * 2, h = rural.heightAt(x + (i ? Math.cos(a) * r : 0), z + (i ? Math.sin(a) * r : 0)); lo = Math.min(lo, h); hi = Math.max(hi, h); }
    return hi - lo;
  };
  const free = (x: number, z: number, r: number) => {
    let n = 0; const y = rural.heightAt(x, z);
    world.intersectionsWithShape({ x, y: y + 2.5, z }, { x: 0, y: 0, z: 0, w: 1 }, new RAPIER.Cuboid(r, 2, r), (c) => { if (c.shape.type !== RAPIER.ShapeType.HeightField) n++; return n === 0; });
    return n === 0;
  };
  const search = (rad: number, need: number, score: (x: number, z: number) => number) => {
    let best: [number, number] | null = null, bs = -1e9;
    for (let x = VX - rad; x <= VX + rad; x += 6) for (let z = VZ - rad; z <= VZ + rad; z += 6) {
      if (Math.hypot(x - VX, z - VZ) > rad || !roadClear(x, z, need + 4) || flat(x, z, need) > 1.0 || !free(x, z, need)) continue;
      const s = score(x, z); if (s > bs) { bs = s; best = [x, z]; }
    }
    return best;
  };
  const put = (id: string, name: string, p: [number, number] | null, radius: number, fn: (L: LKit) => void, faceTo?: [number, number]) => {
    if (!p) return;
    const y = rural.heightAt(p[0], p[1]), yaw = faceTo ? Math.atan2(faceTo[0] - p[0], faceTo[1] - p[1]) : 0;
    L.at(p[0], y, p[1], yaw); fn(L);
    OUT.push({ id, name, district: 'Sandpiper', pos: [p[0], y, p[1]], radius });
    landmarks.push({ name, position: new THREE.Vector3(p[0], y, p[1]) });
  };
  const green = search(110, 9, (x, z) => -Math.hypot(x - VX, z - VZ));
  put('sandpiper-green', 'Sandpiper Village Green', green, 10, (L) => LP.villageGreen(L));
  const look = search(260, 5.5, (x, z) => rural.heightAt(x, z) - (green ? (Math.hypot(x - green[0], z - green[1]) < 40 ? 100 : 0) : 0));
  put('sandpiper-lookout', 'Sandpiper Bluff Lookout', look, 7, (L) => LP.bluffLookout(L), [VX, VZ + 400]);
  kit.flush(group, 'sandpiper-landmarks', sharedDressMaterial(), 450, true);
}
