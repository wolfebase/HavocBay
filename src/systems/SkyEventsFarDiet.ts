/**
 * S1212 - SkyEvents Far Diet: far sky events rest, near sky events breathe.
 *
 * Reality check (verified against the owners, not assumed): SkyEvents.ts
 * itself only owns aurora / shooting stars / rainbow - it has NO eclipse,
 * meteor or sky-burst APIs. Those live in src/world/Eclipse.ts (dimming
 * via cover + moon disc), src/world/Meteors.ts (instanced streaks +
 * particle pool) and src/world/Fireworks.ts (sky-burst shells/particles).
 * None of the four exposes a freeze/pause flag; each funnels all of its
 * animation through its single private update(dt) choke point, so this
 * diet guards update() per instance (the FireworksFarDiet pattern):
 * while frozen, update() is a no-op and every clock, particle age,
 * streak position and dimming value holds exactly still. Resuming
 * calls the original update again from the frozen state - no pop-in,
 * no catch-up burst.
 *
 * 1 Hz pass only (camera distance, 50 m hysteresis):
 *   - beyond 350 m from an event's ground anchor: freeze it.
 *   - within 300 m: resume it. Between 300 and 350 m the state holds.
 *   - never freeze an event the player is within 40 m of.
 * Anchors are ground positions, not sky positions (aurora/stars are
 * camera-anchored 2600 m out, so SkyEvents only freezes on its rainbow
 * anchor; camera-anchored aurora/stars always count as near):
 *   SkyEvents -> rainbow (rainbowX/rainbowZ while rainbowLeft > 0)
 *   Meteors   -> active meteor targets (tx, tz) + active craters
 *   Eclipse   -> viewing decks (private decks[], hardcoded fallback)
 *   Fireworks -> the barge at (320, 700)
 *
 * Perf: one cached entry list (identity-refreshed on the 1 Hz pass when
 * a streamed-out owner comes back), squared distances, no per-frame
 * allocation, early return when no event is live and none is frozen.
 * One SharedInst ring marks the nearest live/frozen event on the
 * ground. No static anchor: sky events are world-wide.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';

const FREEZE_R = 350;
const RESUME_R = 300; // 50 m hysteresis
const FREEZE_R2 = FREEZE_R * FREEZE_R;
const RESUME_R2 = RESUME_R * RESUME_R;
const PLAYER_GUARD_R2 = 40 * 40;
const PASS_DT = 1;

type Kind = 'sky' | 'meteors' | 'eclipse' | 'fireworks';

interface Entry {
  key: string;
  feature: string;
  prop: string;
  kind: Kind;
  target: any;
  frozen: boolean;
  live: boolean;
  wrapped: boolean;
  origUpdate: ((...args: any[]) => void) | null;
  wrapper: ((...args: any[]) => void) | null;
  lastCamDist: number;
  lastPlayerDist: number;
  anchorX: number;
  anchorZ: number;
}

interface Anchor { x: number; z: number }

export class SkyEventsFarDiet implements System {
  private entries: Entry[] = [];
  private frozenSet = new Set<string>();
  private group = new THREE.Group();
  private ring: InstHandle;
  private acc = 0;
  private passes = 0;
  private freezes = 0;
  private restores = 0;
  private disposed = false;
  private liveCount = 0;
  private resolvedCount = 0;
  private lastRingColor = -1;
  private lastRingPos = { x: 0, z: 0, shown: false };
  private anchors: Anchor[] = [];

  constructor(private game: Game) {
    (game as any).skyEventsFarDiet = this;
    this.group.name = 'sky-events-far-diet';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.05, z: 0, scale: 6, color: 0x36d8ff, owner: this.group, visible: false });
    this.entries.push(
      { key: 'skyEvents', feature: 'SkyEvents', prop: 'skyEvents', kind: 'sky', target: null, frozen: false, live: false, wrapped: false, origUpdate: null, wrapper: null, lastCamDist: -1, lastPlayerDist: -1, anchorX: 0, anchorZ: 0 },
      { key: 'meteors', feature: 'Meteors', prop: 'meteors', kind: 'meteors', target: null, frozen: false, live: false, wrapped: false, origUpdate: null, wrapper: null, lastCamDist: -1, lastPlayerDist: -1, anchorX: 0, anchorZ: 0 },
      { key: 'eclipse', feature: 'Eclipse', prop: 'eclipse', kind: 'eclipse', target: null, frozen: false, live: false, wrapped: false, origUpdate: null, wrapper: null, lastCamDist: -1, lastPlayerDist: -1, anchorX: 0, anchorZ: 0 },
      { key: 'fireworks', feature: 'Fireworks', prop: 'fireworks', kind: 'fireworks', target: null, frozen: false, live: false, wrapped: false, origUpdate: null, wrapper: null, lastCamDist: -1, lastPlayerDist: -1, anchorX: 320, anchorZ: 700 },
    );
  }

  private resolve(e: Entry): any {
    try {
      const byName = this.game.feature?.(e.feature);
      if (byName && typeof byName === 'object') return byName;
    } catch { /* fall through to the legacy property */ }
    return (this.game as any)[e.prop] ?? null;
  }

  /** Install the update guard once per instance; it reads entry.frozen. */
  private wrapUpdate(e: Entry): void {
    if (e.wrapped || !e.target || typeof e.target.update !== 'function') return;
    if (e.target.__skyEventsFarDietWrapped) { e.wrapped = true; return; }
    const orig = e.target.update;
    e.origUpdate = orig;
    const wrapper = function (this: any, ...args: any[]) {
      if (e.frozen) return;
      return orig.apply(this, args);
    };
    e.wrapper = wrapper;
    e.target.update = wrapper;
    e.target.__skyEventsFarDietWrapped = true;
    e.wrapped = true;
  }

  private unwrapUpdate(e: Entry): void {
    if (!e.wrapped || !e.target) { e.wrapped = false; e.origUpdate = null; e.wrapper = null; return; }
    if (e.origUpdate && e.target.update !== e.origUpdate) e.target.update = e.origUpdate;
    if (e.target.__skyEventsFarDietWrapped) e.target.__skyEventsFarDietWrapped = false;
    e.wrapped = false;
    e.origUpdate = null;
    e.wrapper = null;
  }

  private freeze(e: Entry): void {
    if (e.frozen) return;
    this.wrapUpdate(e);
    e.frozen = true;
    e.target && (e.target.farDietPaused = true); // cooperative flag for a future owner-side check
    this.frozenSet.add(e.key);
    this.freezes++;
  }

  private unfreeze(e: Entry): void {
    if (!e.frozen) return;
    e.frozen = false;
    if (e.target) e.target.farDietPaused = false;
    this.frozenSet.delete(e.key);
    this.restores++;
  }

  private readLive(e: Entry): boolean {
    const t = e.target;
    if (!t) return false;
    try {
      const d = typeof t.debug === 'function' ? t.debug() : null;
      if (d && typeof d === 'object') {
        if (e.kind === 'sky') return (d.auroraIntensity ?? 0) > 0.01 || (d.starsActive ?? 0) > 0 || (d.rainbowLeft ?? 0) > 0;
        if (e.kind === 'meteors') return d.active === true || (d.meteors ?? 0) > 0 || (d.particles ?? 0) > 0 || (d.craters ?? 0) > 0;
        if (e.kind === 'eclipse') return d.active === true;
        if (e.kind === 'fireworks') return d.active === true || (d.shells ?? 0) > 0 || (d.particles ?? 0) > 0;
      }
    } catch { /* fall back to private state below */ }
    // Fallbacks if debug() is missing or threw.
    if (e.kind === 'meteors') return t.active === true;
    if (e.kind === 'eclipse') return t.active === true;
    if (e.kind === 'sky') return (t.rainbowLeft ?? 0) > 0 || (t.auroraIntensity ?? 0) > 0.01;
    return false;
  }

  private fillAnchors(e: Entry): void {
    this.anchors.length = 0;
    const t = e.target;
    if (!t) return;
    if (e.kind === 'sky') {
      // Aurora / shooting stars are camera-anchored (2600 m) - always near.
      // Only the rainbow has a ground anchor worth dieting.
      if ((t.rainbowLeft ?? 0) > 0 && Number.isFinite(t.rainbowX) && Number.isFinite(t.rainbowZ)) {
        this.anchors.push({ x: t.rainbowX, z: t.rainbowZ });
      }
      return;
    }
    if (e.kind === 'meteors') {
      const ms: any[] = Array.isArray(t.meteors) ? t.meteors : [];
      for (let i = 0; i < ms.length; i++) {
        const m = ms[i];
        if (m && m.active && Number.isFinite(m.tx) && Number.isFinite(m.tz)) this.anchors.push({ x: m.tx, z: m.tz });
      }
      const cs: any[] = Array.isArray(t.craters) ? t.craters : [];
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (c && c.active && Number.isFinite(c.x) && Number.isFinite(c.z)) this.anchors.push({ x: c.x, z: c.z });
      }
      return;
    }
    if (e.kind === 'eclipse') {
      const ds: any[] = Array.isArray(t.decks) ? t.decks : [];
      for (let i = 0; i < ds.length; i++) {
        const d = ds[i];
        if (d && Number.isFinite(d.x) && Number.isFinite(d.z)) this.anchors.push({ x: d.x, z: d.z });
      }
      if (!this.anchors.length) { // verified: buildDeck(262, 600) and buildDeck(-41, -41)
        this.anchors.push({ x: 262, z: 600 }, { x: -41, z: -41 });
      }
      return;
    }
    // fireworks: verified BARGE_X / BARGE_Z in src/world/Fireworks.ts
    this.anchors.push({ x: 320, z: 700 });
  }

  private pass(): void {
    if (!this.game.gfx?.camera) return;
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    this.liveCount = 0;
    this.resolvedCount = 0;
    let focus: Entry | null = null;
    let focusD2 = Infinity;

    for (const e of this.entries) {
      const current = this.resolve(e);
      if (current !== e.target) { // streamed out / rebuilt: drop the stale guard, re-cache
        if (e.target) this.unwrapUpdate(e);
        e.target = current;
        e.frozen = false;
        this.frozenSet.delete(e.key);
        e.wrapped = false; e.origUpdate = null; e.wrapper = null;
      }
      if (!e.target) { e.live = false; e.lastCamDist = -1; e.lastPlayerDist = -1; continue; }
      this.resolvedCount++;
      e.live = this.readLive(e);
      if (e.live) this.liveCount++;

      // Nearest anchor drives both the camera and the player guard.
      this.fillAnchors(e);
      let camD2 = Infinity, playerD2 = Infinity;
      for (let i = 0; i < this.anchors.length; i++) {
        const a = this.anchors[i];
        const dc = (cam.x - a.x) * (cam.x - a.x) + (cam.z - a.z) * (cam.z - a.z);
        if (dc < camD2) { camD2 = dc; e.anchorX = a.x; e.anchorZ = a.z; }
        if (pp) {
          const dp = (pp.x - a.x) * (pp.x - a.x) + (pp.z - a.z) * (pp.z - a.z);
          if (dp < playerD2) playerD2 = dp;
        }
      }
      e.lastCamDist = camD2 === Infinity ? -1 : Math.sqrt(camD2);
      e.lastPlayerDist = playerD2 === Infinity ? -1 : Math.sqrt(playerD2);

      if (e.frozen) {
        if (!e.live || camD2 <= RESUME_R2 || playerD2 <= PLAYER_GUARD_R2) this.unfreeze(e);
        // still frozen and far: keep the update guard, skip everything else
      } else if (e.live && this.anchors.length > 0 && camD2 > FREEZE_R2 && playerD2 > PLAYER_GUARD_R2) {
        this.freeze(e);
      }
      // Beacon: nearest live/frozen event with a ground anchor.
      if ((e.live || e.frozen) && this.anchors.length > 0 && camD2 < focusD2) {
        focus = e; focusD2 = camD2;
      }
    }

    if (this.liveCount === 0 && this.frozenSet.size === 0) this.setRing(null);
    else this.setRing(focus);
  }

  private setRing(focus: Entry | null): void {
    if (!focus) {
      if (this.lastRingPos.shown) { this.ring.setVisible(false); this.lastRingPos.shown = false; }
      return;
    }
    if (!this.lastRingPos.shown || this.lastRingPos.x !== focus.anchorX || this.lastRingPos.z !== focus.anchorZ) {
      this.ring.set(focus.anchorX, 0.05, focus.anchorZ, 6);
      this.lastRingPos = { x: focus.anchorX, z: focus.anchorZ, shown: true };
    }
    const color = focus.frozen ? 0xffb13d : 0x36d8ff;
    if (this.lastRingColor !== color) { this.ring.setColor(color); this.lastRingColor = color; }
    if (!this.lastRingPos.shown) this.ring.setVisible(true);
    this.ring.setVisible(true);
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep phones loaded while something is frozen, so it can be handed back. */
  busy(): boolean { return this.frozenSet.size > 0; }

  debug() {
    return {
      active: this.liveCount > 0 || this.frozenSet.size > 0,
      visible: this.resolvedCount > 0,
      live: this.liveCount,
      frozen: this.frozenSet.size,
      passes: this.passes,
      freezes: this.freezes,
      restores: this.restores,
      freezeR: FREEZE_R,
      resumeR: RESUME_R,
      playerGuardR: 40,
      entries: this.entries.map((e) => ({
        key: e.key, resolved: !!e.target, live: e.live, frozen: e.frozen,
        camDist: e.lastCamDist < 0 ? -1 : +e.lastCamDist.toFixed(1),
        playerDist: e.lastPlayerDist < 0 ? -1 : +e.lastPlayerDist.toFixed(1),
        anchorX: e.anchorX, anchorZ: e.anchorZ, wrapped: e.wrapped,
      })),
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) {
      if (e.target) e.target.farDietPaused = false;
      this.unwrapUpdate(e);
      e.frozen = false;
      e.target = null;
    }
    this.frozenSet.clear();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).skyEventsFarDiet;
  }
}
