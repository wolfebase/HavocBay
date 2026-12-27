import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Ped } from '../ai/PedTypes';
import { SceneSlice, SLICE } from '../render/SceneSlice';
import { farHide } from '../render/FarHide';

/**
 * S742 [P] Frame Budget Governor - applies extra city trims at the level
 * FrameGovernor (src/render/FrameGovernor.ts) already chose. Local
 * single-player only (no net, no server).
 *
 * This governor measures no frame times: FrameGovernor alone compares
 * fps with a limit and owns the level. This class mirrors
 * `game.frameGovernor.level` and applies its own 3-step ladder at that
 * level (1 Hz scan starts, a SceneSlice per frame for the mesh walk).
 *
 *   step 1 - far systems sleep sooner: SnoozeTable.radiusScale 1 -> 2/3
 *            (its 300 m-class radii become ~200 m). SystemSnooze is only
 *            touched if it ever exposes a radius setter; it does not today,
 *            so step 1 is toast-only for that feature. PedAnimationDiet,
 *            if present, is probed for a far-radius setter the same way.
 *   step 2 - non-hero meshes beyond 250 m are left out of the picture (1 Hz
 *            scene scan, 235 m restore hysteresis) unless they are large in it
 *            (BIG), and only while the camera is high up (HIGH). Hero / landmark / vehicle / player / character / instanced /
 *            merged meshes never. `visible` belongs to the mesh's owner and is
 *            not touched: the list goes to FarHide.ts, which acts while drawing.
 *   step 3 - decorative peds beyond 120 m have their animation mixer
 *            frozen (timeScale 0) while they keep walking; restored
 *            within 105 m or when stepping down. Cops, anyone mid-action,
 *            fleeing / down / dead peds, followers and near-player peds
 *            are never frozen.
 *
 * Never touches the player, vehicles, wanted or mission systems, and
 * never changes a shared material. One cached step state; scans start on
 * the 1 Hz tick and run one SceneSlice per frame, with no per-frame allocation.
 */

const SNOOZE_SCALE = 200 / 300; // step 1: 300 m-class radii -> 200 m
const HIDE_DIST = 250;
const HIDE_RESTORE = 235;
/** radius / distance from which a far mesh stays (elevated track, bridges, cranes, billboards, terrain): 0.03 = about 60 px across at 1080p */
const BIG = 0.03;
/** only from high up (metres, on / off): in the street the houses are in front, hiding 8,000 far meshes saved 9-14 draws there and no time; from 120 m up 110 draws */
const HIGH = 40, LOW = 30;
const PED_DIST = 120;
const PED_RESTORE = 105;
const PED_NEAR_PLAYER = 40;
const _s = new THREE.Sphere();

/** Metres from the camera to the mesh's bounds, not to its origin: the sky, sea and ground sheets have their origin far away. */
function gapTo(mesh: THREE.Mesh, cam: THREE.Vector3): number {
  const g = mesh.geometry;
  if (!g.boundingSphere) g.computeBoundingSphere();
  _s.copy(g.boundingSphere!).applyMatrix4(mesh.matrixWorld);
  return _s.center.distanceTo(cam) - _s.radius;
}

/** how large the mesh of the last gapTo() is in the picture: radius / distance */
const sizeIn = (cam: THREE.Vector3): number => _s.radius / Math.max(1, _s.center.distanceTo(cam));

export class FrameBudgetGovernor implements System {
  /** Mirror of game.frameGovernor.level (0-3); never decided locally. */
  private step = 0;
  private tickAcc = 0;
  private hidden: Set<THREE.Object3D> = farHide.set;
  private heroCache = new WeakMap<THREE.Object3D, boolean>();
  private frozen = new Set<Ped>();
  private snoozeOrig: number | null = null;
  private snoozeApplied = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).frameBudgetGovernor = this;
    // FrameGovernor registers first and may already be at a persisted
    // level: mirror it now and apply only the step-1 lever (steps 2/3
    // start on the first 1 Hz tick, which also restores nothing yet).
    this.step = this.governorLevel();
    if (this.step >= 1) this.applySnooze(true);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 13px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;opacity:0.85';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD not ready: scans still run */ }
  }

  // --- ladder: mirrored from FrameGovernor, never decided here --------

  private governorLevel(): number {
    const v = (this.game as any).frameGovernor?.level;
    return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(3, Math.trunc(v))) : 0;
  }

  private syncStep() {
    const next = this.governorLevel();
    if (next === this.step) return;
    const from = this.step;
    this.step = next;
    if (next >= 1 && from < 1) this.applySnooze(true);
    if (next < 1 && from >= 1) this.applySnooze(false);
    if (next < 2 && from >= 2) this.restoreHidden();
    if (next < 3 && from >= 3) this.restorePeds();
    const names = ['FULL CITY', 'SNOOZE TIGHTER', 'FAR MESHES OFF', 'FAR PEDS PAUSED'];
    try {
      this.game.hud.toast(`FRAME BUDGET STEP ${next}`, `${names[next]} - was step ${from}`);
    } catch { /* toast is feedback, never fatal */ }
  }

  /** Step 1 lever: shrink SnoozeTable radii; setter-probe the others. */
  private applySnooze(on: boolean) {
    const table = this.game.feature<Record<string, any>>('SnoozeTable');
    if (table) {
      if (on) {
        if (typeof table.setRadius === 'function') { try { table.setRadius(200); } catch { /* probe only */ } }
        else if (typeof table.setRadiusScale === 'function') { try { table.setRadiusScale(SNOOZE_SCALE); } catch { /* probe only */ } }
        else if (typeof table.radiusScale === 'number') {
          if (this.snoozeOrig === null) this.snoozeOrig = table.radiusScale;
          table.radiusScale = this.snoozeOrig * SNOOZE_SCALE;
        }
        this.snoozeApplied = true;
      } else if (this.snoozeApplied) {
        if (typeof table.setRadius === 'function') { try { table.setRadius(300); } catch { /* probe only */ } }
        else if (typeof table.setRadiusScale === 'function') { try { table.setRadiusScale(1); } catch { /* probe only */ } }
        else if (this.snoozeOrig !== null && typeof table.radiusScale === 'number') table.radiusScale = this.snoozeOrig;
        this.snoozeOrig = null;
        this.snoozeApplied = false;
      }
    }
    // SystemSnooze has fixed anchors today: only touch it via a real setter.
    const snooze = this.game.feature<Record<string, any>>('SystemSnooze');
    if (snooze && typeof snooze.setRadius === 'function') {
      try { snooze.setRadius(on ? 200 : 300); } catch { /* probe only */ }
    }
    // PedAnimationDiet (S743, not built yet): probe, never assume.
    const diet = this.game.feature<Record<string, any>>('PedAnimationDiet');
    if (diet && on) {
      for (const m of ['setPauseBeyond', 'setFarRadius', 'setRadius']) {
        if (typeof diet[m] === 'function') { try { diet[m](PED_DIST); } catch { /* probe only */ } break; }
      }
    }
  }

  // --- step 2: far mesh hiding ------------------------------------------

  private isHero(o: THREE.Object3D): boolean {
    const cached = this.heroCache.get(o);
    if (cached !== undefined) return cached;
    let n: THREE.Object3D | null = o;
    let hero = false;
    while (n) {
      const ud = n.userData as Record<string, unknown>;
      if (ud.hero || ud.landmark || ud.vehicle || ud.noSizeCull || ud.noCull) { hero = true; break; }
      const name = n.name.toLowerCase();
      if (name.includes('hero') || name.includes('landmark') || name.includes('skyline') || name.includes('player') || name.includes('vehicle') || name.startsWith('character')) { hero = true; break; }
      n = n.parent;
    }
    this.heroCache.set(o, hero);
    return hero;
  }

  private restoreHidden() { this.hidden.clear(); farHide.changed = true; }

  private high = false;
  private meshScan() {
    const cam = this.game.gfx.camera.position;
    this.high = cam.y > (this.high ? LOW : HIGH);
    if (!this.high) { this.walk.stop(); if (this.hidden.size) this.restoreHidden(); return; }
    // Restore hidden meshes that drifted back into range (hysteresis).
    for (const o of this.hidden) if (!o.parent || gapTo(o as THREE.Mesh, cam) < HIDE_RESTORE || sizeIn(cam) > BIG * 1.1) this.hidden.delete(o);
    farHide.changed = true;
    if (this.step >= 2) this.walk.begin(this.game.gfx.scene);
  }

  /** the running scan, a slice per frame: the whole scene in one frame cost 6-11 ms */
  private walk = new SceneSlice();
  private meshSlice() {
    if (!this.walk.running) return;
    if (this.step < 2) { this.walk.stop(); return; }
    const cam = this.game.gfx.camera.position, sky = this.game.gfx.sky;
    this.walk.step(SLICE, (o) => {
      if (!(o as THREE.Mesh).isMesh || o.visible === false) return;
      const mesh = o as THREE.Mesh;
      if ((mesh as unknown as THREE.InstancedMesh).isInstancedMesh || (mesh as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
      const ud = mesh.userData as Record<string, unknown>;
      if (o === sky || ud.hbMerged || ud.dynamic || ud.hero || ud.landmark) return;
      if (this.isHero(mesh)) return;
      if (this.hidden.has(mesh)) return;
      if (gapTo(mesh, cam) > HIDE_DIST && sizeIn(cam) < BIG) { this.hidden.add(mesh); farHide.changed = true; }
    });
  }

  // --- step 3: decorative ped animation pause ---------------------------

  private pedProtected(p: Ped): boolean {
    if (p.kind === 'police' || p.act !== 'none' || p.hold || p.mode === 'follow') return true;
    if ((p as unknown as Record<string, unknown>).hero) return true;
    const s = p.state;
    return s === 'flee' || s === 'tumble' || s === 'down' || s === 'getup' || s === 'dead';
  }

  private restorePeds() {
    for (const p of this.frozen) if (p.model.mixer) p.model.mixer.timeScale = 1;
    this.frozen.clear();
  }

  private pedScan() {
    const peds = ((this.game as any).pedestrians as { peds?: Ped[] } | undefined)?.peds;
    if (!peds || !peds.length) { if (this.frozen.size) this.restorePeds(); return; }
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    for (const p of this.frozen) {
      if (!peds.includes(p) || !p.alive) { if (p.model.mixer) p.model.mixer.timeScale = 1; this.frozen.delete(p); }
    }
    if (this.step < 3) return;
    for (const p of peds) {
      if (!p.alive || !p.model.mixer || this.frozen.has(p)) continue;
      if (this.pedProtected(p)) continue;
      const dxp = p.position.x - pp.x, dzp = p.position.z - pp.z;
      if (dxp * dxp + dzp * dzp < PED_NEAR_PLAYER * PED_NEAR_PLAYER) continue;
      const dx = p.position.x - cam.x, dz = p.position.z - cam.z;
      if (dx * dx + dz * dz > PED_DIST * PED_DIST) { p.model.mixer.timeScale = 0; this.frozen.add(p); }
    }
    for (const p of this.frozen) {
      const dx = p.position.x - cam.x, dz = p.position.z - cam.z;
      if (dx * dx + dz * dz < PED_RESTORE * PED_RESTORE) {
        if (p.model.mixer) p.model.mixer.timeScale = 1;
        this.frozen.delete(p);
      }
    }
  }

  // --- 1 Hz tick ----------------------------------------------------------

  private tick() {
    // Step already mirrors FrameGovernor (syncStep in update); this tick
    // only starts the sliced scans and refreshes the HUD.
    if (this.step >= 2) this.meshScan();
    if (this.step >= 3) this.pedScan();
    this.setHud(`FRAME BUDGET step ${this.step}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
  }

  update(dt: number) {
    if (this.disposed || !(dt > 0) || dt > 0.25) return;
    this.syncStep();
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
    this.meshSlice();
  }

  debug() {
    // fps is reported by FrameGovernor (the sole measurer); step follows
    // its level. Reading debug() here is on demand only, never per frame.
    const fg = (this.game as any).frameGovernor;
    const fps = typeof fg?.debug === 'function' ? (fg.debug() as { fps?: number }).fps ?? 0 : 0;
    return {
      active: true,
      visible: !!this.hud,
      step: this.step,
      level: this.step,
      fps,
      hidden: this.hidden.size,
      frozenPeds: this.frozen.size,
      snoozeApplied: this.snoozeApplied,
    };
  }

  dispose() {
    this.disposed = true;
    this.walk.stop();
    if (this.step >= 1) this.applySnooze(false);
    this.restoreHidden();
    this.restorePeds();
    this.hidden.clear();
    this.frozen.clear();
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).frameBudgetGovernor;
  }
}
