import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import { Assets } from '../render/Assets';
import { IS_MOBILE } from '../core/Tier';

/**
 * New characters without a stop of the picture (CharacterModel.load; `?charfast=0` = off, phones keep the old way).
 * Before: every character cloned the ~130 body parts of its GLB only to throw them away (the merged mesh is shared), and walked every
 * vertex of all detail levels twice for its bounds. Several at once ran in one piece behind the frame: 100-700 ms on the stream page.
 * Now: 1. a slim copy of the GLB (bones + the one part the merged mesh is bound to) is what gets cloned, 2. the bounds are measured once per
 * kind (they are in the mesh's own space, so size and place of the character do not matter), 3. characters take turns, BUDGET ms a frame.
 */
export const birth = { on: !IS_MOBILE && !/[?&]charfast=0/.test(typeof location === 'undefined' ? '' : location.search), n: 0, ms: 0, max: 0, slim: 0, waiting: 0, longestQueue: 0 };
const BUDGET = 5;
const slims = new Map<string, THREE.Object3D>(), bounds = new Map<string, { s: THREE.Sphere; b: THREE.Box3 }>();

const queue: (() => void)[] = []; let armed = false, running = false, spent = 0, t0 = 0;
function arm() {
  if (armed) return; armed = true; let ran = false;
  const go = () => { if (ran) return; ran = true; armed = false; spent = 0; next(); };
  requestAnimationFrame(go); setTimeout(go, 120); // a page that does not draw still gets its people
}
function next() { const f = queue.shift(); birth.waiting = queue.length; if (f) { running = true; f(); } }
/** wait for this character's turn; every turn ends with done() */
export function turn(): Promise<void> {
  if (!birth.on) return Promise.resolve();
  return new Promise((ok) => {
    queue.push(() => { t0 = performance.now(); ok(); });
    birth.waiting = queue.length;
    birth.longestQueue = Math.max(birth.longestQueue, queue.length);
    // One wake-up for the whole burst. During a long boot t0 is still zero, not a hung turn.
    if (!running) arm();
  });
}
export function done() {
  if (!birth.on) return;
  running = false;
  const ms = performance.now() - t0; birth.n++; birth.ms += ms; birth.max = Math.max(birth.max, ms); spent += ms;
  if (!queue.length) return;
  if (spent < BUDGET) next(); else arm();
}

let lead: Promise<void> | null = null;
/** the player's own body: everybody else is built after it (8 s at most) */
export function leadBy(p: Promise<unknown>) {
  const mine: Promise<void> = Promise.race([p.then(() => {}, () => {}), new Promise<void>((r) => setTimeout(r, 8000))]).then(() => { if (lead === mine) lead = null; });
  lead = mine;
}
/** the GLB's scene for one more character */
export async function body(id: string, url: string, first = false): Promise<{ scene: THREE.Object3D; animations: THREE.AnimationClip[] }> {
  const g = await Assets.load(url);
  if (!first && lead) await lead;
  await turn();
  try {
    const slim = birth.on ? slims.get(id) : undefined; if (slim) birth.slim++;
    return { scene: SkeletonUtils.clone(slim ?? g.scene), animations: g.animations };
  } catch (e) { done(); throw e; }
}
/** the merged mesh of this kind exists: from now on clone only the bones and the part it is bound to */
export async function keepSlim(id: string, url: string, ref: string) {
  if (!birth.on || slims.has(id)) return;
  const s = SkeletonUtils.clone((await Assets.load(url)).scene), parts: THREE.Object3D[] = []; let kept = false;
  s.traverse((o) => { if (!(o as THREE.SkinnedMesh).isSkinnedMesh) return; if (!kept && o.name === ref) kept = true; else parts.push(o); });
  if (!kept) return;
  for (const p of parts) p.parent?.remove(p);
  slims.set(id, s);
}
/** bounds in the bind pose, measured once per kind and mesh */
export function bindBounds(id: string, m: THREE.SkinnedMesh) {
  const k = id + '|' + m.name + '|' + m.geometry.uuid, c = birth.on ? bounds.get(k) : undefined;
  if (c) { m.boundingSphere = c.s.clone(); m.boundingBox = c.b.clone(); return; }
  m.computeBoundingSphere(); m.computeBoundingBox();
  if (birth.on && m.boundingSphere && m.boundingBox) bounds.set(k, { s: m.boundingSphere.clone(), b: m.boundingBox.clone() });
}
