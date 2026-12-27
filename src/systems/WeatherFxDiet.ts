import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S654 [P] Weather FX Diet - rain thins when you are far.
 *
 * Verified against the real weather API first (src/render/Weather.ts,
 * src/render/Rain.ts, src/render/Gfx.ts):
 *   - `game.weather` (set in Weather's constructor) exposes `name`,
 *     `cur.rain` / `cur.storm` and a `rain: Rain` whose `drops` /
 *     `ripples` meshes are camera-following. Weather.update() rewrites
 *     `rain.amount` from `cur.rain` every frame, so `amount` and `cur`
 *     are gameplay state: this diet NEVER writes them, never calls
 *     setWeather(), and never touches `game.music`.
 *   - The one exposed *visual-only* density hook is `gfx.rainQuality`
 *     (0..1, Gfx.setQuality / MobileGfx). Weather passes it into
 *     `rain.update(..., gfx.rainQuality)` and Rain multiplies both the
 *     streak `uAmount` and the ripple `uAmount` by it, so scaling it
 *     thins drops and ripples together without touching weather state.
 *
 * The downpour is anchored at the cell (-300, 12): a static mist wall /
 * ground disc / streak curtain built once. One 1 Hz pass decides a single
 * rain density tier from the effective distance to that cell - the nearer
 * of the camera and the player's ride (player.vehicle, else game.flying):
 *   < 60 m   : tier 0, full density - never thinned near camera or ride
 *   > 110 m  : tier 1, 60% density (hysteresis band 60..110 m)
 *   > 260 m  : tier 2, 25% density (hysteresis: back to tier 1 below 230 m)
 * The tier is applied exactly once per pass, via gfx.rainQuality, so
 * Rain's drop streaks and ground ripples thin together (Rain.update
 * multiplies both uAmount values by the same quality) and never twice.
 * The cell's own wall / disc / streaks / ring follow the same factor.
 * Raining is read from game.weather.cur.rain / cur.storm only; when
 * neither is up the diet releases and the cell fades out and hides
 * completely - no idle mist in good weather. The wall / disc / streaks
 * fade smoothly in and out (see fade in update()) instead of stepping.
 *
 * Perf: one pass every 1 s, no per-frame work, no allocations in the
 * pass (reused vectors, cached HUD string). The cell is one merged
 * streak mesh + two flat meshes + one SharedInst ring: 4 draws.
 */

const PASS_S = 1.0;
const PROTECT_R = 60; // never thin within this of camera or ride
const TIER1_ON = 110; // past this, tier 1 (from tier 0)
const TIER2_ON = 260; // past this, tier 2
const TIER2_OFF = 230; // tier 2 drops back to tier 1 below this
const TIER_FACTOR = [1, 0.6, 0.25] as const;
const CX = -300; // downpour cell centre (show-spot look target)
const CZ = 12;
const CELL_R = 18;

export class WeatherFxDiet implements System {
  static anchor = { x: CX, z: CZ, r: 320 };

  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private wallMat: THREE.MeshBasicMaterial;
  private discMat: THREE.MeshBasicMaterial;
  private streakMat: THREE.MeshBasicMaterial;
  private streaks: THREE.Mesh | null = null;
  private ownedMats: THREE.MeshBasicMaterial[] = [];
  private acc = PASS_S; // first pass on the first frame
  private fade = 0; // 0 hidden .. 1 full weather column, animated per frame
  private tierFactor = 1; // TIER_FACTOR[tier] from the last pass
  private tier = 0; // 0 full, 1 half-ish, 2 far mist
  private raining = false;
  private dist = Infinity; // effective (nearest of camera / ride) distance
  private camDist = Infinity;
  private rideDist = Infinity;
  private passes = 0;
  private disposed = false;
  private cam = new THREE.Vector3();
  private ridePos = new THREE.Vector3();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  /** gfx.rainQuality before this diet touched it. */
  private baseQuality = 1;
  /** true while gfx.rainQuality currently holds our dieted value. */
  private owningQuality = false;
  /** factor currently installed in gfx.rainQuality while owningQuality. */
  private appliedFactor = 1;

  constructor(private game: Game) {
    (game as any).weatherFxDiet = this;
    this.group.name = 'weather-fx-diet';
    this.group.userData.noBatch = true;
    this.wallMat = mats.uniqueBasic({ color: 0x9fb8cc, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, fog: true }) as THREE.MeshBasicMaterial;
    this.discMat = mats.uniqueBasic({ color: 0x8fb0c8, transparent: true, opacity: 0.07, depthWrite: false, fog: true }) as THREE.MeshBasicMaterial;
    this.streakMat = mats.uniqueBasic({ color: 0xcfe4ff, transparent: true, opacity: 0.18, depthWrite: false, fog: true }) as THREE.MeshBasicMaterial;
    this.ownedMats = [this.wallMat, this.discMat, this.streakMat];
    this.wallMat.opacity = 0; this.discMat.opacity = 0; this.streakMat.opacity = 0;
    this.group.visible = false;
    this.build();
    this.game.gfx.scene.add(this.group);
    try {
      this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: CELL_R, color: 0x9fc8ff, owner: this.group });
    } catch { this.ring = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#bcd8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(CELL_R, CELL_R, 22, 24, 1, true), this.wallMat);
    wall.position.set(CX, 11, CZ);
    wall.matrixAutoUpdate = false; wall.updateMatrix();
    this.group.add(wall);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(CELL_R, 24), this.discMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(CX, 0.08, CZ);
    disc.matrixAutoUpdate = false; disc.updateMatrix();
    this.group.add(disc);
    // Slanted streak curtain: one merged, static mesh. Deterministic
    // layout (no per-frame rebuild); density is opacity/visibility only.
    const parts: THREE.BufferGeometry[] = [];
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 120; i++) {
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(rnd()) * (CELL_R - 1.5);
      const g = new THREE.BoxGeometry(0.06, 2.4, 0.06).toNonIndexed();
      g.rotateZ(0.22);
      g.translate(CX + Math.cos(a) * r, 6 + rnd() * 7, CZ + Math.sin(a) * r);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(geo, this.streakMat);
      m.matrixAutoUpdate = false; m.updateMatrix();
      m.visible = false; // only in a near downpour
      this.streaks = m;
      this.group.add(m);
    }
  }

  /** Install one tier factor on gfx.rainQuality (drops + ripples together). */
  private applyTierFactor(factor: number) {
    const gfx = this.game.gfx;
    if (factor >= 1) { this.restoreQuality(); return; }
    if (!this.owningQuality) {
      this.baseQuality = gfx.rainQuality > 0 ? gfx.rainQuality : 1;
    } else if (Math.abs(gfx.rainQuality - this.baseQuality * this.appliedFactor) > 1e-4) {
      // Quality preset / MobileGfx changed the base while dieted:
      // re-sample the new base, then apply the tier on top of it.
      this.baseQuality = gfx.rainQuality > 0 ? gfx.rainQuality : 1;
    } else if (this.appliedFactor === factor) {
      return; // already installed: never thin twice
    }
    gfx.rainQuality = this.baseQuality * factor;
    this.owningQuality = true;
    this.appliedFactor = factor;
  }

  private restoreQuality() {
    if (!this.owningQuality) return;
    this.owningQuality = false;
    // Only hand the base back if our tiered value is still installed;
    // an external change while dieted must not be clobbered.
    if (Math.abs(this.game.gfx.rainQuality - this.baseQuality * this.appliedFactor) <= 1e-4) {
      this.game.gfx.rainQuality = this.baseQuality;
    }
    this.appliedFactor = 1;
  }

  /** Distance from a ride (vehicle or flying craft) to the cell; Infinity if none. */
  private rideDistance(): number {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    if (!ride) return Infinity;
    try {
      const p = ride.position as THREE.Vector3 | undefined;
      if (p && typeof p.x === 'number' && typeof p.z === 'number') {
        const dx = p.x - CX, dz = p.z - CZ;
        return Math.sqrt(dx * dx + dz * dz);
      }
      const root = (ride.mesh ?? ride.root ?? ride.model?.group ?? null) as THREE.Object3D | null;
      if (root) { root.getWorldPosition(this.ridePos); const dx = this.ridePos.x - CX, dz = this.ridePos.z - CZ; return Math.sqrt(dx * dx + dz * dz); }
    } catch { /* ride gone mid-pass: fall back to camera distance */ }
    return Infinity;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private pass() {
    this.passes++;
    try { this.game.gfx.camera.getWorldPosition(this.cam); } catch { this.cam.copy(this.game.gfx.camera.position); }
    const dx = this.cam.x - CX, dz = this.cam.z - CZ;
    this.camDist = Math.sqrt(dx * dx + dz * dz);
    this.rideDist = this.rideDistance();
    this.dist = Math.min(this.camDist, this.rideDist);
    const w = (this.game as any).weather;
    const cur = w?.cur;
    this.raining = !!cur && ((typeof cur.rain === 'number' && cur.rain > 0.08) || (typeof cur.storm === 'number' && cur.storm > 0.08));

    // One tier decision for the whole sky, from the effective distance.
    const wasTier = this.tier;
    if (!this.raining || this.dist < PROTECT_R) this.tier = 0;
    else if (this.tier === 2 && this.dist < TIER2_OFF) this.tier = 1;
    else if (this.dist > TIER2_ON) this.tier = 2;
    else if (this.tier === 0 && this.dist > TIER1_ON) this.tier = 1;
    const f = TIER_FACTOR[this.tier];
    this.tierFactor = f;
    this.applyTierFactor(f); // single write: drops and ripples thin together, once
    this.applyFade(); // opacities follow fade, which update() animates

    if (this.tier !== wasTier && !this.disposed && this.raining) {
      if (this.tier === 2) this.game.hud.toast('RAIN DIET', 'Far downpour thinned to a lazy mist - visual only');
      else if (this.tier === 1) this.game.hud.toast('RAIN DIET', 'Downpour easing to 60% density');
      else this.game.hud.toast('RAIN RESTORED', 'Full downpour density');
    }
    this.setHud(this.tier === 2 ? 'DOWNPOUR DIET - far mist at 25%' : this.tier === 1 ? 'DOWNPOUR DIET - 60% density' : '');
  }

  /** Opacities are fade * tier factor: 0 (hidden) in good weather, full only while raining. */
  private applyFade() {
    const f = this.tierFactor * this.fade;
    this.wallMat.opacity = 0.34 * f;
    this.discMat.opacity = 0.22 * f;
    this.streakMat.opacity = 0.55 * f;
    const on = this.fade > 0.02;
    this.group.visible = on;
    if (this.streaks) this.streaks.visible = on && this.raining && this.tier === 0;
    this.ring?.setVisible(on && this.raining && this.tier === 0 && this.fade > 0.5);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const target = this.raining ? 1 : 0;
    if (this.fade !== target) {
      this.fade += Math.sign(target - this.fade) * dt * 1.5; // ~0.7 s fade in / out
      this.fade = Math.max(0, Math.min(1, this.fade));
      this.applyFade();
    }
    this.acc -= dt;
    if (this.acc > 0) return;
    this.acc = PASS_S;
    try { this.pass(); } catch { /* a diet must never break the weather */ }
  }

  debug() {
    return {
      active: this.passes > 0,
      visible: this.group.visible && this.wallMat.opacity > 0.02,
      fade: Math.round(this.fade * 100) / 100,
      dieted: this.tier > 0,
      tier: this.tier,
      raining: this.raining,
      density: TIER_FACTOR[this.tier],
      distance: Math.round(this.dist),
      camDistance: Math.round(this.camDist),
      rideDistance: this.rideDist === Infinity ? -1 : Math.round(this.rideDist),
      rainQuality: Math.round(this.game.gfx.rainQuality * 100) / 100,
      passes: this.passes,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.restoreQuality();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    for (const m of this.ownedMats) m.dispose();
    delete (this.game as any).weatherFxDiet;
  }
}
