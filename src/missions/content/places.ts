import { fromStart } from '../../core/Start';
import { P, vLane, hLane, type Spot, type Vec } from '../Geo';

/**
 * Named mission locations, all on the road grid (roads at multiples of P=82; sidewalks 9..13.5 m off a road
 * centre-line). Kept clear of the canal row (z -330..-246) and the grid edge so they survive world rewrites.
 */
export const PLACES = {
  // --- VEX / Neon Strip (x>0, z>0)
  vexGarage: { x: 2 * P - 2.2, z: 1.5 * P } as Vec,           // lane on road x=164
  vexHQ: { x: 2 * P + 11.5, z: 1.5 * P } as Vec,
  vexStunt: { x: 3 * P + 11.5, z: 0.5 * P } as Vec,
  vexHotList: { x: 2 * P + 11.5, z: 2.5 * P } as Vec,
  testDrive: fromStart(34) as Vec,                            // down the street from the start; at 30 m a palm trunk stood before the camera
  // --- BRISK / Rust Docks (x < -246)
  briskYard: { x: -4 * P + 11.5, z: 2.5 * P } as Vec,
  briskVan: { x: -4 * P - 11.5, z: 1.5 * P } as Vec,
  briskLips: { x: -5 * P + 11.5, z: 0.5 * P } as Vec,
  briskParty: { x: -5 * P - 11.5, z: -0.5 * P } as Vec,
  briskWarehouse: { x: -5 * P, z: -1.5 * P } as Vec,          // road x=-410
  // --- DOC / Palm Flats (x>221, z<0)
  docClinic: { x: 4 * P - 11.5, z: -1.5 * P } as Vec,
  docClinicBay: { x: 4 * P - 2.2, z: -1.5 * P } as Vec,
  docRoof: { x: 4 * P + 11.5, z: -2.5 * P } as Vec,
  docShootout: { x: 5 * P, z: -2 * P } as Vec,                // junction (410,-164)
  // --- LUX / Crown Heights (r < 148)
  luxGetaway: { x: -11.5, z: -50 } as Vec,
  luxBank: { x: P - 2.2, z: -0.5 * P } as Vec,                // "Crown Mutual Trust", road x=82
  luxLockup: { x: 5 * P - 2.2, z: 1.5 * P } as Vec,
  luxScore: { x: 11.5, z: -1.4 * P } as Vec,
  vaultDoor: { x: -P + 11.5, z: -1.5 * P } as Vec,            // Halcyon Vault service door
  boat: { x: -6 * P + 4, z: 6 * P - 4 } as Vec,               // Pier Nine speedboat, SW grid corner
};

/** Parking spots (kerb lane, facing traffic direction). */
export const PARK = {
  banshee: hLane(-4, -0.5 * P, -1, 7.75),                     // two blocks west of the first job
  tailCar: vLane(2, 2.3 * P, 1, 7.75),
  tailTarget: vLane(3, 3.3 * P, 1, 2.2),                      // just round the first corner, seen from behind
  stuntCar: vLane(3, 0.4 * P, 1, 7.75),
  hotKinds: [vLane(-2, 2.5 * P, 1, 7.75), hLane(-1, -2.5 * P, 1, 7.75), vLane(4, 2.4 * P, -1, 7.75), hLane(2, 3.5 * P, -1, 7.75), vLane(-3, -0.5 * P, -1, 7.75)] as Spot[],
  trucks: [vLane(-5, 1.5 * P, 1, 7.75), hLane(3, -4.5 * P, -1, 7.75), vLane(-6, -0.4 * P, -1, 7.75)] as Spot[],
  van: vLane(-4, 1.7 * P, 1, 7.75),
  lipsCar: vLane(-5, 0.7 * P, 1, 7.75),
  snitch: vLane(-2, -0.5 * P, 1, 7.75),
  snitchDoor: { x: -2 * P + 11.5, z: -0.5 * P } as Vec,
  ambulance: vLane(4, -1.7 * P, 1, 7.75),
  getaway: vLane(0, -0.4 * P, 1, 7.75),
  scoreCar: vLane(-1, -1.15 * P, 1, 7.75),
};

/** Fragile-cargo checkpoint route (Special Delivery): junctions and mid-blocks across the west half. */
export const DELIVERY_ROUTE: Vec[] = [
  { x: -4 * P, z: P }, { x: -2 * P, z: P }, { x: -2 * P, z: -P }, { x: 0, z: -P }, { x: -P, z: -2 * P }, { x: -3 * P, z: -2 * P },
];

/** Tail-job route for the target car (it drives junction to junction). */
export const TAIL_ROUTE: Vec[] = [{ x: 3 * P, z: 4 * P }, { x: 0, z: 4 * P }, { x: -2 * P, z: 2 * P }, { x: -3 * P, z: 0 }];

/** Golden Hour patient pick-ups (sidewalks). */
export const PATIENTS: Vec[] = [
  { x: 5 * P - 11.5, z: -2.5 * P }, { x: 2 * P + 11.5, z: -2.5 * P }, { x: 3 * P + 11.5, z: 0.5 * P }, { x: 5 * P + 11.5, z: -0.5 * P }, { x: 3 * P - 11.5, z: -1.5 * P },
];
