/**
 * S2500 - Sky weather effects, one pass for three diets.
 *
 * Replaces FireworksFarDiet, LightningFarDiet and SkyEventsFarDiet (none
 * registered in Game.ts any more; the first two were stubs delegating to
 * ParticleConsolidated, the third gated SkyEvents / Meteors / Eclipse /
 * Fireworks on its own 1 Hz clock). One 1 Hz pass now buckets every sky
 * effect by the nearer of camera / player:
 *   near (<= 300 m): full - owner update runs untouched.
 *   mid  (300-800 m): reduced rate - wrapped owners run every other
 *     frame with dt*2 (same speed, half the calls); ParticleConsolidated
 *     pools (fireworks launch, lightning strikes) keep their own 1 Hz
 *     rate/freeze decisions and are only bucketed here, never re-wrapped.
 *   far  (> 800 m): hidden - wrapped owners' update() is held exactly,
 *     so strobes, bursts, curtains and craters resume with no pop-in.
 * Guards, always: never gate within 60 m of the camera or the player;
 * never touch an entry whose renderable root carries userData.hero or
 * userData.landmark; never gate an idle owner (its start logic runs);
 * eclipse is monitored only - it dims the whole map, gating it froze
 * totality. Fireworks / lightning are never wrapped here when
 * ParticleConsolidated already owns their update()/launch() (the two
 * wrappers would fight); they fall back to wrapping only if that pass
 * is absent.
 * Perf: one cached entry list, one 1 Hz pass, preallocated anchor pool,
 * squared distances, no per-frame allocation, no scene.traverse. The
 * per-frame gate is a single cached-tier check inside the owner's own
 * update() call.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';

const NEAR_R = 300, NEAR_EXIT_R = 250;   // full / mid hysteresis
const FAR_R = 800, FAR_EXIT_R = 750;     // mid / far hysteresis
const PROTECT_R = 60;
const NEAR_R2 = NEAR_R * NEAR_R, NEAR_EXIT_R2 = NEAR_EXIT_R * NEAR_EXIT_R;
const FAR_R2 = FAR_R * FAR_R, FAR_EXIT_R2 = FAR_EXIT_R * FAR_EXIT_R;
const PROTECT_R2 = PROTECT_R * PROTECT_R;
const PASS_DT = 1;

type Kind = 'fireworks' | 'lightning' | 'sky' | 'meteors' | 'eclipse';
type Band = 0 | 1 | 2; // 0 near/full, 1 mid/reduced, 2 far/hidden

interface Entry {
  key: string;
  kind: Kind;
  feature: string;
  prop: string;
  target: any;
  band: Band;
  live: boolean;
  wrapped: boolean;
  origUpdate: ((...args: any[]) => void) | null;
  protectedHero: boolean; // a renderable root is hero / landmark: never gate
  delegated: boolean;     // ParticleConsolidated owns this target's update
  lastCamDist: number;
  lastPlayerDist: number;
  anchorX: number;
  anchorZ: number;
}

// Reused anchor pool, refilled on every 1 Hz pass (never allocated there).
const ANCHORS: { x: number; z: number }[] = Array.from({ length: 16 }, () => ({ x: 0, z: 0 }));

export class SkyWeatherFxConsolidated implements System {
  private entries: Entry[] = [];
  private acc = PASS_DT; // first pass on the first frame
  private passes = 0;
  private gated = 0; // entries currently held (band 2, or band 1 mid-rate)
  private disposed = false;
  private group = new THREE.Group();
  private ring: InstHandle;
  private lastRingPos = { x: 0, z: 0, shown: false };
  private lastRingColor = -1;

  constructor(private game: Game) {
    (game as any).skyWeatherFxConsolidated = this;
    this.group.name = 'sky-weather-fx-consolidated';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: 0, y: 0.05, z: 0, scale: 6, color: 0x36d8ff, owner: this.group, visible: false });
    const mk = (key: string, kind: Kind, feature: string, prop: string): Entry => ({
      key, kind, feature, prop, target: null, band: 0, live: false,
      wrapped: false, origUpdate: null, protectedHero: false, delegated: false,
      lastCamDist: -1, lastPlayerDist: -1, anchorX: 0, anchorZ: 0,
    });
    this.entries.push(
      mk('fireworks', 'fireworks', 'Fireworks', 'fireworks'),
      mk('lightning', 'lightning', 'Lightning', 'lightning'),
      mk('sky', 'sky', 'SkyEvents', 'skyEvents'),
      mk('meteors', 'meteors', 'Meteors', 'meteors'),
      mk('eclipse', 'eclipse', 'Eclipse', 'eclipse'),
    );
  }

  private resolve(e: Entry): any {
    try {
      const byName = this.game.feature?.(e.feature);
      if (byName && typeof byName === 'object') return byName;
    } catch { /* fall through to the legacy property */ }
    return (this.game as any)[e.prop] ?? null;
  }

  /** True when any renderable root the target owns is hero / landmark. */
  private scanHero(t: any): boolean {
    for (const k of Object.keys(t)) {
      if (k === 'game') continue;
      const v = t[k];
      if (v && v.isObject3D && (v.userData?.hero === true || v.userData?.landmark === true)) return true;
    }
    return false;
  }

  /** Install the band gate once per instance; it reads entry.band. */
  private wrapUpdate(e: Entry): void {
    if (e.wrapped || !e.target || typeof e.target.update !== 'function') return;
    if (e.target.__skyWeatherWrapped) { e.wrapped = true; return; }
    if (e.target.__particleConsolidatedWrapped) { e.delegated = true; return; }
    const orig: (...args: any[]) => any = e.target.update;
    e.origUpdate = orig;
    const entry = e;
    const self = this;
    e.target.update = function (this: any, dt: number) {
      if (entry.band === 2) return; // far: hold exactly
      if (entry.band === 1 && ((self.game.frame + 1) & 1) === 1) return; // mid: every other frame
      return dt !== undefined && entry.band === 1 ? orig.apply(this, [dt * 2]) : orig.apply(this, arguments as any);
    };
    e.target.__skyWeatherWrapped = true;
    e.wrapped = true;
  }

  private unwrapUpdate(e: Entry): void {
    if (!e.wrapped || !e.target) { e.wrapped = false; e.origUpdate = null; return; }
    if (e.origUpdate && e.target.update !== e.origUpdate) e.target.update = e.origUpdate;
    if (e.target.__skyWeatherWrapped) e.target.__skyWeatherWrapped = false;
    e.wrapped = false;
    e.origUpdate = null;
  }

  private readLive(e: Entry): boolean {
    const t = e.target;
    if (!t) return false;
    try {
      const d = typeof t.debug === 'function' ? t.debug() : null;
      if (d && typeof d === 'object') {
        if (e.kind === 'sky') return (d.rainbowLeft ?? 0) > 0 || (d.auroraIntensity ?? 0) > 0.01 || (d.starsActive ?? 0) > 0;
        if (e.kind === 'meteors') return d.active === true || (d.meteors ?? 0) > 0 || (d.particles ?? 0) > 0 || (d.craters ?? 0) > 0;
        if (e.kind === 'eclipse') return d.active === true;
        if (e.kind === 'fireworks') return d.active === true || (d.shells ?? 0) > 0 || (d.particles ?? 0) > 0;
        if (e.kind === 'lightning') return d.active === true;
      }
    } catch { /* fall back below */ }
    if (e.kind === 'sky') return (t.rainbowLeft ?? 0) > 0 || (t.auroraIntensity ?? 0) > 0.01;
    if (e.kind === 'meteors' || e.kind === 'eclipse') return t.active === true;
    return false;
  }

  /** Fill ANCHORS for e; returns the count. Camera-anchored kinds give 0. */
  private fillAnchors(e: Entry): number {
    const t = e.target;
    let n = 0;
    const push = (x: number, z: number) => { if (n < ANCHORS.length && Number.isFinite(x) && Number.isFinite(z)) { ANCHORS[n].x = x; ANCHORS[n].z = z; n++; } };
    if (e.kind === 'fireworks') push(320, 700); // BARGE_X / BARGE_Z, src/world/Fireworks.ts
    else if (e.kind === 'sky') { if ((t.rainbowLeft ?? 0) > 0) push(t.rainbowX, t.rainbowZ); } // aurora/stars follow the camera
    else if (e.kind === 'meteors') {
      const ms: any[] = Array.isArray(t.meteors) ? t.meteors : [];
      for (let i = 0; i < ms.length; i++) if (ms[i]?.active) push(ms[i].tx, ms[i].tz);
      const cs: any[] = Array.isArray(t.craters) ? t.craters : [];
      for (let i = 0; i < cs.length; i++) if (cs[i]?.active) push(cs[i].x, cs[i].z);
    } else if (e.kind === 'eclipse') {
      // No anchor = monitored only: the sun is over the whole map.
    } else if (e.kind === 'lightning') {
      if (t.target) push(t.target.x, t.target.z);
    }
    return n;
  }

  private nextBand(e: Entry, camD2: number, playerD2: number): Band {
    if (camD2 <= PROTECT_R2 || playerD2 <= PROTECT_R2) return 0;
    if (e.band === 2) return camD2 <= FAR_EXIT_R2 ? (camD2 > NEAR_R2 ? 1 : 0) : 2;
    if (e.band === 1) return camD2 > FAR_R2 ? 2 : camD2 <= NEAR_EXIT_R2 ? 0 : 1;
    return camD2 > FAR_R2 ? 2 : camD2 > NEAR_R2 ? 1 : 0;
  }

  private pass(): void {
    if (!this.game.gfx?.camera || !this.game.player) return;
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    this.gated = 0;
    let focus: Entry | null = null;
    let focusD2 = Infinity;

    for (const e of this.entries) {
      const current = this.resolve(e);
      if (current !== e.target) {
        if (e.target) { e.target.farDietPaused = false; e.target.skyWeatherTier = 0; this.unwrapUpdate(e); }
        e.target = current; e.band = 0; e.live = false; e.delegated = false;
        e.protectedHero = current ? this.scanHero(current) : false;
        e.lastCamDist = -1; e.lastPlayerDist = -1;
      }
      if (!e.target) { e.live = false; continue; }
      e.live = this.readLive(e);
      if (e.kind === 'eclipse') { e.band = 0; continue; } // monitored only, never gated
      const n = this.fillAnchors(e);
      if (!n) { e.band = 0; e.lastCamDist = -1; e.lastPlayerDist = -1; continue; } // camera-anchored: always full
      let camD2 = Infinity, playerD2 = Infinity;
      for (let i = 0; i < n; i++) {
        const dc = (cam.x - ANCHORS[i].x) * (cam.x - ANCHORS[i].x) + (cam.z - ANCHORS[i].z) * (cam.z - ANCHORS[i].z);
        if (dc < camD2) { camD2 = dc; e.anchorX = ANCHORS[i].x; e.anchorZ = ANCHORS[i].z; }
        const dp = (pp.x - ANCHORS[i].x) * (pp.x - ANCHORS[i].x) + (pp.z - ANCHORS[i].z) * (pp.z - ANCHORS[i].z);
        if (dp < playerD2) playerD2 = dp;
      }
      e.lastCamDist = camD2 === Infinity ? -1 : Math.sqrt(camD2);
      e.lastPlayerDist = playerD2 === Infinity ? -1 : Math.sqrt(playerD2);
      // Gate only live (or already gated) effects, never hero/landmark roots,
      // never within 60 m of camera or player (nextBand enforces the guard).
      if (e.protectedHero || (!e.live && e.band === 0)) { e.band = 0; }
      else {
        const next = this.nextBand(e, camD2, playerD2);
        if (next !== e.band) e.band = next;
      }
      if (e.band > 0) {
        this.gated++;
        this.wrapUpdate(e); // no-op for delegated (ParticleConsolidated) targets
        e.target.farDietPaused = true;
        e.target.skyWeatherTier = e.band;
      } else {
        e.target.farDietPaused = false;
        e.target.skyWeatherTier = 0;
      }
      if ((e.live || e.band > 0) && camD2 < focusD2) { focus = e; focusD2 = camD2; }
    }
    if (!focus) {
      if (this.lastRingPos.shown) { this.ring.setVisible(false); this.lastRingPos.shown = false; }
    } else {
      if (!this.lastRingPos.shown || this.lastRingPos.x !== focus.anchorX || this.lastRingPos.z !== focus.anchorZ) {
        this.ring.set(focus.anchorX, 0.05, focus.anchorZ, 6);
        this.lastRingPos = { x: focus.anchorX, z: focus.anchorZ, shown: true };
      }
      const color = focus.band === 2 ? 0xff5555 : focus.band === 1 ? 0xffb13d : 0x36d8ff;
      if (this.lastRingColor !== color) { this.ring.setColor(color); this.lastRingColor = color; }
      this.ring.setVisible(true);
    }
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep phones loaded while anything is reduced or hidden, so it wakes on approach. */
  busy(): boolean { return this.gated > 0; }

  debug() {
    return {
      active: this.passes > 0 && this.entries.some((e) => e.live || e.band > 0),
      visible: this.entries.some((e) => !!e.target),
      passes: this.passes,
      gated: this.gated,
      nearR: NEAR_R, farR: FAR_R, protectR: PROTECT_R,
      entries: this.entries.map((e) => ({
        key: e.key, kind: e.kind, resolved: !!e.target, live: e.live,
        band: e.band, bandName: e.band === 2 ? 'far-hidden' : e.band === 1 ? 'mid-reduced' : 'near-full',
        wrapped: e.wrapped, delegated: e.delegated, heroProtected: e.protectedHero,
        camDist: e.lastCamDist < 0 ? -1 : +e.lastCamDist.toFixed(1),
        playerDist: e.lastPlayerDist < 0 ? -1 : +e.lastPlayerDist.toFixed(1),
        anchorX: e.anchorX, anchorZ: e.anchorZ,
      })),
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) {
      if (e.target) { e.target.farDietPaused = false; e.target.skyWeatherTier = 0; }
      this.unwrapUpdate(e);
      e.target = null; e.band = 0; e.live = false;
    }
    this.gated = 0;
    try { this.ring.remove(); } catch { /* handle already gone */ }
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).skyWeatherFxConsolidated;
  }
}
