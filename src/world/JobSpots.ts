import { PITCH as P } from './Layout';
import { fromStart } from '../core/Start';
/**
 * Pavement points in the middle of a block where a job begins or leads to: no bus shelter there (Props.ts). Copied from missions/content/places.ts,
 * because src/world must not import from src/missions (City -> Props -> places -> Geo -> City: the game did not boot).
 * node tools/world-imports.test.mjs fails when a place is missing here.
 */
export const JOB_SPOTS: readonly { x: number; z: number }[] = [
  { x: 2 * P + 11.5, z: 1.5 * P }, { x: 3 * P + 11.5, z: 0.5 * P }, { x: 2 * P + 11.5, z: 2.5 * P },      // vexHQ, vexStunt, vexHotList
  { x: -4 * P + 11.5, z: 2.5 * P }, { x: -4 * P - 11.5, z: 1.5 * P }, { x: -5 * P + 11.5, z: 0.5 * P }, { x: -5 * P - 11.5, z: -0.5 * P }, // briskYard, briskVan, briskLips, briskParty
  { x: 4 * P - 11.5, z: -1.5 * P }, { x: 4 * P + 11.5, z: -2.5 * P },                                     // docClinic, docRoof
  fromStart(34),                                                                                          // testDrive
  { x: -234.5, z: 41 }, { x: 11.5, z: -41 },                                                              // Mama Corva and Wren (content/act1.ts)
  { x: 257.5, z: 41 }, { x: 339.5, z: -123 }, { x: -398.5, z: 123 }, { x: -398.5, z: -41 },               // her debtors, the car wash, the docks office
  { x: 11.5, z: -1.4 * P }, { x: -P + 11.5, z: -1.5 * P }, { x: -11.5, z: -50 },                          // luxScore, vaultDoor, luxGetaway
];
