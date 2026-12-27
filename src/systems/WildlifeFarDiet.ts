import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S585 [P16] Wildlife Far Diet - the animals rest when you are far.
 *
 * A render-only pass over the existing wildlife systems. Every 0.5 s it
 * measures the camera distance to each subsystem's verified anchors and
 * steps it through three tiers, with 50 m of hysteresis on every edge:
 *
 *   tier 0  full     - the owner's update runs every frame as normal.
 *   tier 1  dieted   - camera past 200 m (restore below 150 m): the
 *                      owner's update is skipped, so its state arrays,
 *                      timers and instance matrices freeze exactly where
 *                      they were. The last rendered pose stays on screen
 *                      until the hide tier kicks in.
 *   tier 2  hidden   - camera past 350 m (restore below 300 m): the
 *                      update is skipped and every exposed mesh is hidden.
 *                      The owner's last visible flags are snapshotted so
 *                      a restore hands the meshes back unchanged.
 *
 * Pause is a one-time wrap of each subsystem's own `update` (the same
 * guarded pattern SystemSnooze uses for Birds), chaining over whatever
 * wrapper is already installed. No mesh is created, moved or rebuilt:
 * zero new draws, one distance pass per 0.5 s, no per-frame allocation.
 *
 * Verified by opening each file first - every candidate exposes scene
 * objects as (private, i.e. runtime-visible) fields, read here via any:
 *   game.cats    src/world/Cats.ts    mesh, collars, props; 8 colonies
 *   game.birds   src/world/Birds.ts    gulls, pigeons; gull anchor + 6 groups
 *   game.seals   src/world/Seals.ts    mesh, kit, rings; (450, 725)
 *   game.beavers src/world/Beavers.ts  mesh, people, kit; 4 marsh anchors
 * A subsystem whose instance is absent (streamed out, not yet booted)
 * is simply skipped and re-bound on the next pass. A befriended /
 * fed animal (debug().following / debug().fed) is never dieted: it
 * travels with the player, so its anchor distance is meaningless.
 */

const PASS_S = 0.5;
const DIET_ON = 200; // camera past this: pause animation updates
const DIET_OFF = 150; // restore full below this (50 m hysteresis)
const HIDE_ON = 350; // camera past this: hide every mesh
const HIDE_OFF = 300; // restore below this (50 m hysteresis)

type Tier = 0 | 1 | 2; // 0 full, 1 dieted, 2 hidden

interface Anchor { x: number; z: number; }

interface DietDef {
  /** addSystem name, resolved via game.feature() with the prop fallback. */
  name: string;
  /** property the subsystem's constructor sets on the game object. */
  prop: string;
  /** verified static anchors (XZ); distance is the minimum over them. */
  anchors: Anchor[];
  /** field names on the instance holding the exposed scene objects. */
  fields: string[];
  /** debug() flags that mean "an animal is with the player: never diet". */
  busyFlags: string[];
}

const DEFS: DietDef[] = [
  {
    name: 'Cats', prop: 'cats',
    // src/world/Cats.ts COLONIES
    anchors: [
      { x: -41, z: -41 }, { x: 262, z: 410 }, { x: -369, z: 41 },
      { x: 123, z: 123 }, { x: 41, z: 41 }, { x: 205, z: 369 },
      { x: -432, z: 1862 }, { x: 1006, z: -420 },
    ],
    fields: ['mesh', 'collars', 'props'],
    busyFlags: ['following', 'befriended'],
  },
  {
    name: 'Birds', prop: 'birds',
    // src/world/Birds.ts: gull anchor (262, 620) + the six pigeon GROUPS
    anchors: [
      { x: 262, z: 620 }, { x: 12, z: 12 }, { x: 70, z: -70 },
      { x: -70, z: 70 }, { x: -94, z: -94 }, { x: 176, z: 152 },
      { x: -176, z: 176 },
    ],
    fields: ['gulls', 'pigeons'],
    busyFlags: [],
  },
  {
    name: 'Seals', prop: 'seals',
    anchors: [{ x: 450, z: 725 }], // src/world/Seals.ts CX, CZ
    fields: ['mesh', 'kit', 'rings'],
    busyFlags: ['fed'],
  },
  {
    name: 'Beavers', prop: 'beavers',
    // src/world/Beavers.ts: LODGE_A, LODGE_B, FEED_GROUND, DAM
    anchors: [
      { x: 905, z: -672 }, { x: 970, z: -648 },
      { x: 935, z: -650 }, { x: 940, z: -690 },
    ],
    fields: ['mesh', 'people', 'kit'],
    busyFlags: ['fed'],
  },
];

interface Entry {
  def: DietDef;
  sys: Record<string, any>;
  meshes: THREE.Object3D[];
  /** owner-visible snapshot taken when entering the hide tier. */
  wasVisible: boolean[];
  tier: Tier;
  /** distance at the last pass (Infinity before the first). */
  dist: number;
  /** true while this diet owns the instance's update wrapper. */
  wrapped: boolean;
  origUpdate: ((dt: number) => void) | undefined;
  /** the closure we installed, so unwrap() only restores our own. */
  wrapper: ((dt: number) => void) | undefined;
}

export class WildlifeFarDiet implements System {
  private acc = PASS_S; // first pass runs on the first frame
  private entries: Entry[] = [];
  private cam = new THREE.Vector3();
  private dieted = 0;
  private hidden = 0;
  private near = 0;
  private passes = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).wildlifeFarDiet = this;
  }

  dispose() {
    this.disposed = true;
    for (const e of this.entries) this.unwrap(e);
    this.entries.length = 0;
    delete (this.game as any).wildlifeFarDiet;
  }

  // ---- binding ---------------------------------------------------------

  private resolve(def: DietDef): Record<string, any> | undefined {
    const byName = this.game.feature<Record<string, any>>(def.name);
    if (byName && typeof byName.update === 'function') return byName;
    const byProp = (this.game as any)[def.prop];
    return byProp && typeof byProp.update === 'function' ? byProp : undefined;
  }

  private collectMeshes(sys: Record<string, any>, fields: string[]): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const f of fields) {
      const o = sys[f];
      if (o && typeof o === 'object' && 'visible' in o && 'isMesh' in o) out.push(o as THREE.Object3D);
    }
    return out;
  }

  private wrap(entry: Entry) {
    const sys = entry.sys;
    if (entry.wrapped || typeof sys.update !== 'function') return;
    const orig = sys.update.bind(sys);
    entry.origUpdate = orig;
    entry.wrapped = true;
    entry.wrapper = (dt: number) => {
      if (!this.disposed && entry.tier === 0) orig(dt);
      // tiers 1 and 2: skip entirely - state and matrices stay frozen
    };
    sys.update = entry.wrapper;
  }

  private unwrap(entry: Entry) {
    if (!entry.wrapped) return;
    entry.wrapped = false;
    // Only hand the original back if our wrapper is still installed;
    // a later wrapper chaining over us must not be clobbered.
    if (entry.wrapper && entry.sys.update === entry.wrapper && entry.origUpdate) {
      entry.sys.update = entry.origUpdate;
    }
    entry.origUpdate = undefined;
    entry.wrapper = undefined;
  }

  /** Re-bind every definition; fresh instances start unsnoozed. */
  private bind() {
    const seen = new Set<Record<string, any>>();
    const kept: Entry[] = [];
    for (const def of DEFS) {
      const sys = this.resolve(def);
      if (!sys || seen.has(sys)) continue;
      seen.add(sys);
      let entry = this.entries.find((e) => e.sys === sys);
      if (!entry) {
        entry = { def, sys, meshes: [], wasVisible: [], tier: 0, dist: Infinity, wrapped: false, origUpdate: undefined, wrapper: undefined };
        this.entries.push(entry);
        kept.push(entry);
      } else if (!kept.includes(entry)) {
        kept.push(entry);
      }
    }
    // Instances that vanished (streamed out): unbind and forget them.
    for (const e of this.entries) if (!seen.has(e.sys)) this.unwrap(e);
    this.entries = kept;
    for (const e of kept) {
      e.meshes = this.collectMeshes(e.sys, e.def.fields);
      this.wrap(e);
    }
  }

  // ---- tiers ------------------------------------------------------------

  private busy(e: Entry): boolean {
    if (!e.def.busyFlags.length || typeof e.sys.debug !== 'function') return false;
    try {
      const d = e.sys.debug();
      for (const f of e.def.busyFlags) if (d && d[f] === true) return true;
    } catch { /* a debug() hiccup must never diet anything */ }
    return false;
  }

  private nearestDist(e: Entry): number {
    let best = Infinity;
    for (const a of e.def.anchors) {
      const dx = this.cam.x - a.x, dz = this.cam.z - a.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < best) best = d2;
    }
    return Math.sqrt(best);
  }

  private nextTier(e: Entry, d: number): Tier {
    if (e.tier === 2) {
      if (d < HIDE_OFF) return d < DIET_OFF ? 0 : 1;
      return 2;
    }
    if (e.tier === 1) {
      if (d > HIDE_ON) return 2;
      if (d < DIET_OFF) return 0;
      return 1;
    }
    if (d > HIDE_ON) return 2;
    if (d > DIET_ON) return 1;
    return 0;
  }

  private hide(e: Entry) {
    e.wasVisible = e.meshes.map((m) => m.visible);
    for (const m of e.meshes) m.visible = false;
  }

  private unhide(e: Entry) {
    // Hand meshes back exactly as the owner left them. Birds also hide
    // themselves at night, so never resurrect a frozen flock then.
    const night = e.def.prop === 'birds' && this.game.gfx.timeOfDay < 5;
    for (let i = 0; i < e.meshes.length; i++) {
      e.meshes[i].visible = !night && (e.wasVisible[i] ?? false);
    }
    e.wasVisible = [];
  }

  private applyTier(e: Entry, tier: Tier) {
    if (tier === e.tier) return;
    const was = e.tier;
    e.tier = tier;
    if (tier === 2 && was !== 2) this.hide(e);
    else if (was === 2 && tier !== 2) this.unhide(e);
  }

  private pass() {
    this.passes++;
    try { this.game.gfx.camera.getWorldPosition(this.cam); }
    catch { this.cam.copy(this.game.gfx.camera.position); }
    this.bind();
    this.dieted = this.hidden = this.near = 0;
    for (const e of this.entries) {
      if (!e.meshes.length) continue;
      e.dist = this.nearestDist(e);
      if (e.dist < DIET_OFF) this.near++;
      // A player-companion animal overrides distance entirely.
      if (this.busy(e)) { this.applyTier(e, 0); continue; }
      const next = this.nextTier(e, e.dist);
      this.applyTier(e, next);
      if (next === 1) this.dieted++;
      else if (next === 2) this.hidden++;
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = PASS_S;
    try { this.pass(); } catch { /* a diet must never break the wildlife */ }
  }

  debug() {
    let visible = false;
    for (const e of this.entries) {
      for (const m of e.meshes) if (m.visible) { visible = true; break; }
      if (visible) break;
    }
    return {
      active: this.entries.length > 0,
      visible,
      dieted: this.dieted,
      hidden: this.hidden,
      near: this.near,
      systems: this.entries.length,
      passes: this.passes,
    };
  }
}
