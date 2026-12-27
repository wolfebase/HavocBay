/**
 * [P13] Hour-window gating - shows sleep when closed.
 *
 * A data-driven safety net over the hour-windowed showcase systems. Every
 * one of them already hides itself outside its window, but a few leave a
 * stray root visible (parade confetti, night-market meshes) or keep a root
 * drawn while the camera is far from the show entirely. This system owns
 * nothing of its own: it only ever turns an exposed root OFF when all three
 * hold - the in-game clock is outside the system's window, the camera is
 * more than 300 m from the feature's centre, and the system's own debug()
 * reports it inactive. An active system (a live blackout event, a forced
 * parade, a jellyfish catch session, a UFO abduction) is never gated, so
 * the gate can never hide something the player is using.
 *
 * Restore is a hand-back, never a forced show: when the window opens or
 * the camera comes within 300 m the gated flag is cleared and the owner
 * re-shows its roots on its own next update (the same contract
 * VenueKitSnooze uses with InteriorLife). Forcing visible = true here
 * would resurrect idle groups whose owners only show them on start.
 *
 * Windows and centres below were verified from each feature's source, not
 * guessed: DroneShow START/END + CX/CZ, Parade START_H/END_H (12:00-12:40),
 * Blackout (starts 20:00-02:00, event-driven - the active guard protects
 * a running event), NightMarket.isOpen (18:00-02:00, z = 0 avenue),
 * Ufo START/END + CX/CZ, JellyfishBloom START/END + CX/CZ. Systems with
 * no exposed root object, or whose debug() does not answer, are skipped
 * and never forced.
 *
 * Perf: zero new draw calls, no scene objects. Time and squared-distance
 * checks run every frame; debug() (some allocate) is polled at 4 Hz and
 * root resolution at 1 Hz, both into cached state. No per-frame allocation.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';

const GATE_R2 = 300 * 300; // hide only beyond this camera distance
const ACTIVE_POLL = 0.25; // s between debug() active checks
const RESOLVE_POLL = 1; // s between system / root resolution passes

interface GateDef {
  /** addSystem name, used with game.feature(). */
  name: string;
  /** Fallback property the system's constructor sets on the game object. */
  prop: string;
  /** Window start hour (0-24). */
  from: number;
  /** Window end hour (0-24); from > to means the window wraps midnight. */
  to: number;
  /** Feature centre in metres (XZ) - the show spot for distance checks. */
  x: number;
  z: number;
  /** Public field names holding exposed root objects, in priority order. */
  roots: string[];
}

const TABLE: readonly GateDef[] = [
  { name: 'DroneShow', prop: 'droneShow', from: 21, to: 23.5, x: 260, z: 760, roots: ['mesh'] },
  { name: 'Parade', prop: 'parade', from: 12, to: 12.667, x: 0, z: 0, roots: ['group', 'points'] },
  { name: 'Blackout', prop: 'blackout', from: 20, to: 2, x: 0, z: 0, roots: ['group'] },
  { name: 'NightMarket', prop: 'nightMarket', from: 18, to: 2, x: 0, z: 0, roots: ['stallsMesh', 'lanterns', 'shoppers'] },
  { name: 'Ufo', prop: 'ufo', from: 1, to: 3.5, x: 1006, z: -420, roots: ['saucer', 'beam', 'dust'] },
  { name: 'JellyfishBloom', prop: 'jellyfishBloom', from: 1, to: 4, x: 262, z: 700, roots: ['group'] },
];

interface GateEntry extends GateDef {
  sys: any;
  rootObjs: (THREE.Object3D | null)[];
  gated: boolean;
  activeCached: boolean;
  activeKnown: boolean;
}

export class ShowcaseGating {
  private entries: GateEntry[] = [];
  private activeTimer = 0;
  private resolveTimer = 0;
  private restores = 0;
  private skipped = 0;

  constructor(private game: Game) {
    (game as any).showcaseGating = this;
    for (const d of TABLE) {
      this.entries.push({
        ...d,
        sys: null,
        rootObjs: new Array(d.roots.length).fill(null),
        gated: false,
        activeCached: false,
        activeKnown: false,
      });
    }
    this.resolveAll();
    this.refreshActive();
  }

  private inWindow(from: number, to: number, tod: number): boolean {
    if (from < to) return tod >= from && tod < to;
    return tod >= from || tod < to; // wraps midnight, e.g. 20 -> 2
  }

  /** Re-resolve systems and their exposed roots. A streamed-out or
   *  not-yet-built system leaves null roots and is skipped until it
   *  comes back; a changed instance drops any stale gated flag. */
  private resolveAll(): void {
    for (const e of this.entries) {
      const found = this.game.feature<any>(e.name) ?? (this.game as any)[e.prop] ?? null;
      if (found !== e.sys) {
        e.sys = found;
        e.gated = false;
        e.activeKnown = false;
        e.rootObjs.fill(null);
      }
      if (!e.sys) continue;
      for (let i = 0; i < e.roots.length; i++) {
        const v = e.sys[e.roots[i]];
        e.rootObjs[i] = v && v.isObject3D ? (v as THREE.Object3D) : null;
      }
    }
  }

  /** Poll debug().active at 4 Hz. If debug() is missing or throws, the
   *  entry stays unknown and is never gated - safety beats savings. */
  private refreshActive(): void {
    for (const e of this.entries) {
      if (!e.sys || typeof e.sys.debug !== 'function') { e.activeKnown = false; continue; }
      try {
        const d = e.sys.debug();
        if (d && typeof d.active === 'boolean') { e.activeCached = d.active; e.activeKnown = true; }
        else e.activeKnown = false;
      } catch {
        e.activeKnown = false;
      }
    }
  }

  private ungate(e: GateEntry): void {
    if (!e.gated) return;
    e.gated = false;
    this.restores++;
    // Hand visibility back to the owner: it re-shows its roots itself
    // when the window opens or the player comes near. Never force
    // visible = true here (see header).
  }

  update(dt: number): void {
    if (dt <= 0) return;
    this.activeTimer -= dt;
    if (this.activeTimer <= 0) { this.activeTimer = ACTIVE_POLL; this.refreshActive(); }
    this.resolveTimer -= dt;
    if (this.resolveTimer <= 0) { this.resolveTimer = RESOLVE_POLL; this.resolveAll(); }

    const cam = this.game.gfx.camera?.position;
    if (!cam) return;
    const tod = this.game.gfx.timeOfDay;
    this.skipped = 0;
    for (const e of this.entries) {
      let anyRoot = false;
      for (let i = 0; i < e.rootObjs.length; i++) if (e.rootObjs[i]) { anyRoot = true; break; }
      if (!e.sys || !anyRoot || !e.activeKnown) { this.skipped++; continue; }
      const dx = cam.x - e.x;
      const dz = cam.z - e.z;
      const d2 = dx * dx + dz * dz;
      const shouldGate = !this.inWindow(e.from, e.to, tod) && d2 > GATE_R2 && !e.activeCached;
      if (shouldGate) {
        let hidAny = false;
        for (const r of e.rootObjs) {
          if (r && r.visible) { r.visible = false; hidAny = true; }
        }
        if (hidAny) e.gated = true;
      } else if (e.gated) {
        // Window opened, camera within 300 m, or the system woke up:
        // clear the flag and let the owner re-show on its own update.
        this.ungate(e);
      }
    }
  }

  debug(): { active: boolean; visible: boolean; gated: number; awake: number; entries: number; roots: number; restores: number; skipped: number } {
    let gated = 0;
    let roots = 0;
    for (const e of this.entries) {
      if (e.gated) gated++;
      for (const r of e.rootObjs) if (r) roots++;
    }
    const awake = this.entries.length - gated;
    return {
      active: roots > 0,
      visible: gated < this.entries.length,
      gated,
      awake,
      entries: this.entries.length,
      roots,
      restores: this.restores,
      skipped: this.skipped,
    };
  }

  /** Streaming teardown: this system owns no scene objects, only flags
   *  on other systems' roots. Clear the flags and unregister. */
  dispose(): void {
    for (const e of this.entries) e.gated = false;
    delete (this.game as any).showcaseGating;
  }
}
