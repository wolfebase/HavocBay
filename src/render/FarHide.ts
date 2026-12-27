import type * as THREE from 'three';

/**
 * Meshes that are left out of the picture without touching their owner's `visible`: SceneDiet switches them off just before a frame is drawn and back right after it.
 * (FrameBudgetGovernor used to set visible = true on everything it had hidden, also on what the owner had switched off meanwhile: far-city tiles stood in the near walls.)
 * `?farhide=0` = nothing is left out.
 */
const OFF = typeof location !== 'undefined' && new URLSearchParams(location.search).get('farhide') === '0';
let list: THREE.Object3D[] = [];
export const farHide = {
  set: new Set<THREE.Object3D>(), changed: false,
  items(): THREE.Object3D[] { if (OFF) return list; if (this.changed) { this.changed = false; list = [...this.set]; } return list; },
};
