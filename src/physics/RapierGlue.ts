// Rapier JS-glue fast path (perf). Imported for its side effect at the top of Game.ts, before the physics world exists.
//
// This build of @dimforge/rapier3d-compat (0.21, with soft bodies) calls World.mapNewSoftBodies() at the end of EVERY
// world.step(): it re-walks every collider handle in the engine (a wasm -> JS callback per collider), allocates an
// array of every collider wrapper and asks wasm `contains(handle)` for each one, plus the same for bodies and joints -
// so a step cost ~60 ns per collider whether anything moves or not. With HAVOC BAY's ~16.6k static colliders that was
// ~1.2 ms per step natively and ~2.4 ms in the stream's CEF, x3 steps per frame at 20 fps. The walk only matters when
// the engine itself creates / removes things during a step (soft-body tears and cluster proxies). The game has no soft
// bodies, so it is skipped while the world has none (the stock path runs again as soon as one exists).
// RigidBodySet.remove() likewise ends with a full collider re-walk "for cluster proxies" (~0.9 ms per removed car);
// the body's own colliders are already unmapped explicitly before that, so the walk is skipped the same way.
//
// Flags: ?rglue=0 disables everything; ?rglue=1 forces it on. Default: on for desktop, MOBILE_ON for the phone tier.
import RAPIER from '@dimforge/rapier3d-compat';
import { IS_MOBILE } from '../core/Tier';

/** phone tier switch (see docs/PHONE_PUSH_STATUS.md) */
const MOBILE_ON = true; // verified 2026-12-20 on the --phone rig (iphone UA, mobile tier): step 1.56 -> 0.29 ms, no stale handles

export const rapierGlue = { enabled: false, skippedSteps: 0, fullSteps: 0, skippedRemovals: 0 };

function wanted(): boolean {
  try {
    const q = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    if (q.get('rglue') === '0') return false;
    if (q.get('rglue') === '1') return true;
    return !IS_MOBILE || MOBILE_ON;
  } catch { return true; }
}

function noSoftBodies(sb: unknown): boolean {
  try {
    const s = sb as { len?: () => number } | undefined;
    return !!s && typeof s.len === 'function' && s.len() === 0;
  } catch { return false; }
}

(function install() {
  try {
    if (!wanted()) return;
    const W = (RAPIER as any).World?.prototype;
    const RBS = (RAPIER as any).RigidBodySet?.prototype;
    if (!W || typeof W.mapNewSoftBodies !== 'function') return; // a rapier without the soft-body walk: nothing to do
    const origMap = W.mapNewSoftBodies;
    W.mapNewSoftBodies = function (this: any, ...a: unknown[]) {
      if (rapierGlue.enabled && noSoftBodies(this.softBodies)) { rapierGlue.skippedSteps++; return; }
      rapierGlue.fullSteps++;
      return origMap.apply(this, a);
    };
    if (RBS && typeof RBS.remove === 'function') {
      const origRemove = RBS.remove;
      RBS.remove = function (this: any, handle: unknown, islands: unknown, colliders: any, softBodies: unknown, ...rest: unknown[]) {
        if (rapierGlue.enabled && colliders && noSoftBodies(softBodies)) {
          const had = Object.prototype.hasOwnProperty.call(colliders, 'unmapRemovedColliders');
          const prev = colliders.unmapRemovedColliders;
          colliders.unmapRemovedColliders = () => { rapierGlue.skippedRemovals++; };
          try { return origRemove.call(this, handle, islands, colliders, softBodies, ...rest); }
          finally { if (had) colliders.unmapRemovedColliders = prev; else delete colliders.unmapRemovedColliders; }
        }
        return origRemove.call(this, handle, islands, colliders, softBodies, ...rest);
      };
    }
    rapierGlue.enabled = true;
  } catch (e) { console.warn('[RapierGlue] not installed', e); }
})();

(globalThis as any).__rapierGlue = rapierGlue;
