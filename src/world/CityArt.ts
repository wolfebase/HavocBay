import { IS_MOBILE } from '../core/Tier';

/**
 * Switches of the city look (buildings and streets), for comparisons. All on by default on desktop.
 *   ?cityart=0   everything as it was before 2026-12-23      ?deepwin=0  flat painted windows (no recess, no rooms behind upper windows)
 *   ?trim=0      no modelled cornices / ledges / piers        ?sheets=1   the old see-through plaster / brick / glass sheets over the facades
 * Phones keep the flat windows (cheaper shader) and get no trim meshes; the sheets are off everywhere.
 */
const Q = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();
const all = Q.get('cityart') !== '0';
export const cityArt = {
  deep: all && Q.get('deepwin') !== '0' && !IS_MOBILE,
  trim: all && Q.get('trim') !== '0' && !IS_MOBILE,
  /** each district its own colours and night light: neon drawings, up-lighters, warm offices (?district=0) */
  district: all && Q.get('district') !== '0' && !IS_MOBILE,
  /** sunburst crowns, light fins, steel lanterns, stepped gables on the parapets (?roofline=0) */
  roofline: all && Q.get('roofline') !== '0' && !IS_MOBILE,
  /** pavements and road paint darker at night, dirt along walls and kerbs (?calmnight=0) */
  calmNight: all && Q.get('calmnight') !== '0',
  /** foliage shading + ragged outline of tree crowns (?leaves=0) */
  leaves: all && Q.get('leaves') !== '0' && !IS_MOBILE,
  /** green parks and front lawns (?lawns=0) */
  lawns: all && Q.get('lawns') !== '0',
  /** flat PBR sheets hung 9-20 cm in front of the facades (FacadePbr, PbrCity, HeroGlassPbr, HeroSkylinePbr): they hid windows and shopfronts */
  sheets: Q.has('sheets') ? Q.get('sheets') === '1' : !all,
};
(globalThis as any).__cityArt = cityArt;
