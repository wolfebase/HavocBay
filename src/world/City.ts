import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import * as LY from './Layout';
import { buildRoads } from './Roads';
import { planCity, type Plan } from './BlockPlan';
import { buildBuildings, type Building } from './Buildings';
import { setOccluders } from '../render/BuildingOcclusion';
import { ShaderWatch } from './Diagnostics';
import { buildTerrain, buildGroundColliders } from './Terrain';
import { buildWater } from './Water';
import { PropsBuilder, signalAt, type PropRef, type SignalLight, type TreeSpot } from './Props';
import { buildParks, LAKE, type Landmark, type ParkInfo } from './Parks';
import { buildVegetation } from './Vegetation';
import { buildRooftops } from './Rooftops';
import { buildSigns } from './Signs';
import { buildDistrictRoofline } from './DistrictRoofline';
import { cityArt } from './CityArt';
import { buildDocks } from './Docks';
import { buildCanal, canalHeight, CANAL_HOLE } from './Canal';
import { buildCarpark } from './Carpark';
import { buildLandmarks } from './Landmarks';
import { buildBackdrop } from './Backdrop';
import { PropBatch } from './PropKit';
import { Coast, type Ramp } from './Coast';
import { globalUniforms } from '../render/Gfx';
import { updateDistanceCull } from './Materials';
import { LAKE as RES, lakeE, inRural, ruralDistrict, SPUR_X } from './RuralLayout';
import { buildStreetDress } from './StreetDress';
import { buildRoofDetail } from './RoofDetail';
import { clearSidewalkObstacles } from './SidewalkObstacles';
import { clearInteriors } from './Interiors';
import { carveShops, buildShops } from './RoomShops';
import { openCourts, inCourt, buildUndercrofts } from './RoomCourts';
import { clip } from './BuildClip';
import { onDrainDeck } from './CanalShape';
import { buildRoofRoutes } from './RoofRoutes';
import { clearKeepOut } from './KeepOut';
import { planAlleys, dressAlleys } from './Alleys';
import { DecalKit } from './AlleyDecals';
import { planLandmarks, buildDistrictLandmarks, buildSandpiperLandmarks } from './DistrictLandmarks';
import { islandDistrict, poolAt } from './IslandLayout';
import { buildRural, type RuralApi } from './RuralWorld';
import { buildFarCity, updateFarCity } from './FarCity';
import { applyHeroLots, buildSkyline, type HeroRoof } from './Skyline';

export { rng, DISTRICTS } from './Layout';
export type { District } from './Layout';
export type { Building } from './Buildings';

/**
 * Procedural coastal grid city (façade). Roads run along x = k*PITCH and z = k*PITCH for k in [-HALF, HALF].
 * Sub-modules in src/world/ build roads, buildings, props, coast, landmarks; this class keeps the public API.
 */
export class City {
  static readonly BLOCK = LY.BLOCK;
  static readonly ROAD = LY.ROAD;
  static readonly PITCH = LY.PITCH;
  static readonly HALF = LY.HALF;
  static readonly SIDEWALK = LY.SIDEWALK;
  static readonly EXTENT = LY.EXTENT;

  buildings: Building[] = [];
  group = new THREE.Group();
  /** Street light head positions (for pooled dynamic lights). */
  lamps: THREE.Vector3[] = [];
  plan: Plan;
  /** Small knock-over-able props: {type, position, index into propBatches.get(type).mesh}. No colliders. */
  props: PropRef[] = [];
  /** Instanced prop batches by type (mesh may swap geometry when its GLB arrives). */
  propBatches = new Map<string, PropBatch>();
  /** Named places for missions / the map. */
  landmarks: Landmark[] = [];
  /** Park / plaza footprints. */
  parks: ParkInfo[] = [];
  /** Stunt ramps (launch point at ground, yaw = travel direction). */
  ramps: Ramp[] = [];
  /** Outskirts: rural road polylines (with heights), points of interest, terrain height sampler. */
  rural: RuralApi;
  /** Flat hero-tower roofs for BASE jumps: {name, x, z, roofY} (same fields as the parachute spots). */
  baseJumpRoofs: HeroRoof[] = [];
  private coast: Coast;

  constructor(scene: THREE.Scene, world: RAPIER.World, seed = 1337) {
    const R = LY.rng(seed);
    const { BLOCK, HALF } = City;
    scene.add(this.group);

    // ---------- Ground, terrain, sea ----------
    buildTerrain(this.group, world);
    buildGroundColliders(world, [CANAL_HOLE]);
    buildWater(this.group);
    buildBackdrop(this.group, LY.rng(seed ^ 0x5eed));

    // ---------- Layout ----------
    this.plan = planCity(R, HALF);
    const heroes = applyHeroLots(this.plan);
    clearKeepOut(); // ground keep-outs: alley lanes + landmark footprints (KeepOut.ts)
    planLandmarks(this.plan); // district set-pieces: clears the Neon Strip landmark lot, registers footprints
    clearInteriors(); // walk-in rooms register while the world builds (InteriorLife reads them)
    const shops = carveShops(this.plan); // street-level walk-in shops (RoomShops.ts) lift their part by the ground floor
    const built = openCourts(this.plan); // the houses as they are built: they give way to the walk-in buildings (RoomCourts.ts)
    const slabBlocks: [number, number][] = [];
    const trees: TreeSpot[] = [];
    const canal = buildCanal(this.group, world, R, this.plan.lots, trees, this.landmarks, this.ramps);
    for (const lot of this.plan.lots) {
      if (lot.kind === 'canal') continue;
      slabBlocks.push([lot.bi, lot.bj]);
      world.createCollider(RAPIER.ColliderDesc.cuboid(BLOCK / 2, 0.09, BLOCK / 2).setTranslation(lot.cx, 0.09, lot.cz).setFriction(1.0));
    }
    buildRoads(this.group, R, slabBlocks, canal.extraSlabs, this.plan.houses);
    buildBuildings(this.group, world, built, this.buildings);
    setOccluders(this.buildings); // before the skyline: its towers taper, a box would hide too much
    buildShops(this.group, world, shops);
    this.baseJumpRoofs = buildSkyline(this.group, world, heroes, this.buildings, this.landmarks);
    const nothing = world.createCollider(RAPIER.ColliderDesc.ball(0.01).setTranslation(0, -90, 0)); nothing.setEnabled(false); // stands for every wall that is left out
    const make = world.createCollider, courts = (hide: boolean) => { // the dressing keeps out of the open ground floors: pieces by BuildClip.ts, their colliders here
      clip.hidden = hide ? inCourt : null; if (!hide) { world.createCollider = make; return; }
      world.createCollider = (d, b) => { const t = d.translation; return !b && inCourt(t.x, t.y, t.z) ? nothing : make.call(world, d, b); };
    };
    courts(true);
    buildRooftops(this.group, world, R, this.plan.parts);
    courts(false);
    buildRoofRoutes(this.group, world, this.plan); // fire escapes + planks over 12 mid-rise roofs (RoofRoutes.ts)
    courts(true);
    planAlleys(world, this.plan); // through-lot alleys / back lots (Alleys.ts): drivable lanes join KeepOut
    buildRoofDetail(this.group, this.plan.parts);
    buildSigns(this.group, R, this.plan);
    if (cityArt.roofline) buildDistrictRoofline(this.group, this.plan); // crowns, fins, gables per district (own seeds, not R)
    buildDocks(this.group, world, R, this.plan.lots, this.landmarks);
    buildCarpark(this.group, world, R, this.landmarks, this.ramps);

    clearSidewalkObstacles(); // ped steering index (SidewalkObstacles.ts), refilled by props / street dress / trees
    const props = new PropsBuilder(this.group, world, R, this.plan);
    buildParks(this.group, world, R, this.plan.lots, props, trees, this.landmarks, this.parks);
    const WK = 'assets/vehicles/kenney-watercraft-kit/';
    const boats = ['boat-speed-a', 'boat-speed-c', 'boat-speed-f', 'boat-sail-a', 'boat-sail-b', 'boat-fishing-small', 'boat-house-a', 'boat-tug-a']
      .map((n) => new PropBatch('boat:' + n, null, new THREE.MeshStandardMaterial(), WK + n + '.glb', n.startsWith('boat-house') ? 2.0 : 2.4, 'cast'));
    this.coast = new Coast(this.group, world, R, trees, props.lamps, this.landmarks, boats, this.ramps);
    for (const b of boats) b.build(this.group);
    buildStreetDress(this.group, world, LY.rng(seed ^ 0x57d5), this.plan, props, (k, esc) => {
      const decals = new DecalKit();
      dressAlleys(k, esc, decals, world, this.plan, seed);
      decals.flush(this.group, 'alley-decals');
      buildDistrictLandmarks(k, esc, this.group, world, this.landmarks, seed);
    });
    // two solid dumpsters against the walls on the way from the bank to the side street x = 0: cover in the vault finale (heistVault.ts)
    for (const [x, z] of [[-44, 68.1], [-30, 94.9]]) if (props.put('dumpster', x, 0.18, z, Math.PI / 2, false) >= 0) world.createCollider(RAPIER.ColliderDesc.cuboid(1.2, 0.7, 0.9).setTranslation(x, 0.88, z));
    props.build();
    courts(false);
    buildUndercrofts(this.group, world, built);
    buildLandmarks(this.group, world, R, props.lamps, this.landmarks, this.ramps);
    const isleTrees: TreeSpot[] = [];
    this.rural = buildRural(this.group, world, LY.rng(seed ^ 0x52a1), this.landmarks, this.ramps, isleTrees);
    buildSandpiperLandmarks(this.group, world, this.rural, this.landmarks);
    buildVegetation(this.group, world, LY.rng(seed ^ 0x15e7), isleTrees, 512, 'isle-');
    buildVegetation(this.group, world, R, [...props.trees, ...trees]);
    this.props = props.props;
    this.lamps = props.lamps;
    buildFarCity(this.group, this.group, built);
    this.propBatches = props.batches;
    this.plan.frontages = this.plan.frontages.filter((f) => built[f.part].y0 === this.plan.parts[f.part].y0 && built[f.part].d === this.plan.parts[f.part].d && built[f.part].w === this.plan.parts[f.part].w);
    this.plan.parts = built; // from here on everybody sees the houses as they stand
  }

  districtAt(x: number, z: number): LY.District {
    if (inRural(x, z)) return ruralDistrict(x, z);
    const isle = islandDistrict(x, z);
    if (isle) return isle;
    return LY.districtAt(x, z);
  }

  /** Ground height (m) at x,z: sidewalk slabs, terrain, beach, seabed (ignores buildings/props). */
  heightAt(x: number, z: number): number {
    const { PITCH, BLOCK, HALF } = City;
    if (Math.abs(x) <= LY.OUTER && Math.abs(z) <= LY.OUTER) {
      if (onDrainDeck(x, z)) return LY.SLAB;
      const ch = canalHeight(x, z);
      if (ch !== null) return ch;
      const i = Math.floor(x / PITCH), j = Math.floor(z / PITCH);
      if (Math.abs(z) > LY.KERB && Math.abs(x) <= LY.KERB) {
        // road mouths cut through the outer sidewalk (north spurs, Fortuna Bridge)
        const mouths = z < 0 ? SPUR_X : [-5 * PITCH];
        if (mouths.some((m) => Math.abs(x - m) < 5.6)) return 0;
      }
      if (Math.abs(x) > LY.KERB || Math.abs(z) > LY.KERB) return LY.SLAB;
      if (i < -HALF || i >= HALF || j < -HALF || j >= HALF) return 0;
      const dx = x - (i + 0.5) * PITCH, dz = z - (j + 0.5) * PITCH;
      return Math.abs(dx) <= BLOCK / 2 && Math.abs(dz) <= BLOCK / 2 ? LY.SLAB : 0;
    }
    return LY.terrainHeight(x, z);
  }

  /** Traffic signal state at intersection (ix, iz) (grid indices -HALF..HALF) for traffic moving along x and along z. */
  signalState(ix: number, iz: number): { x: SignalLight; z: SignalLight } {
    return { x: signalAt('x', ix, iz), z: signalAt('z', ix, iz) };
  }

  /** True over open water (bay, marina, park lake, Havoc Reservoir). */
  isWater(x: number, z: number): boolean {
    if (poolAt(x, z)) return true;
    if (LAKE.r > 0 && Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r * 0.95) return true;
    if (lakeE(x, z) < 1.1 && LY.terrainHeight(x, z) < RES.level - 0.05) return true;
    return LY.isSea(x, z);
  }

  /** Water surface height at x,z, or null on dry land (sea = SEA level, reservoir = its level, park lake ~0). */
  waterLevel(x: number, z: number): number | null {
    const pool = poolAt(x, z); if (pool) return pool.level;
    if (lakeE(x, z) < 1.1 && LY.terrainHeight(x, z) < RES.level - 0.05) return RES.level;
    if (LAKE.r > 0 && Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r * 0.95) return LY.SLAB + 0.06;
    return LY.isSea(x, z) ? LY.SEA : null;
  }

  /** Per-frame animation hook (registered as a System by Game). */
  update(dt: number) {
    // rural junction lamps join the pooled night lights after the first frame, i.e. after Weather has painted the
    // city glow map from city.lamps (keeps that map's resolution on the city; rural spill uses its own pools)
    if (!this.ruralLampsAdded) { this.ruralLampsAdded = true; this.lamps.push(...this.rural.lamps); }
    this.shaderWatch.update(dt, this.group);
    const cam = (globalThis as any).game?.gfx?.camera as THREE.Camera | undefined;
    if (cam) { updateDistanceCull(cam.position); updateFarCity(cam.position); }
    this.coast.update(globalUniforms.uTime.value, globalUniforms.uNight.value);
  }
  private shaderWatch = new ShaderWatch();
  private ruralLampsAdded = false;

  /** Nearest road centre-line coordinate to v. */
  static snapRoad(v: number): number {
    return Math.max(-City.HALF, Math.min(City.HALF, Math.round(v / City.PITCH))) * City.PITCH;
  }
}
