import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S1035 [P] Rain Puddle Far Diet - far puddles go still, near puddles ripple.
 *
 * Verified against the real APIs first (src/world/RainMirror.ts):
 *   - RainMirror renders ALL 240 downtown puddles as ONE merged
 *     ShaderMaterial mesh (`rain-mirror-puddles`) driven by the shared
 *     `globalUniforms.uTime` / `uWet` objects (by reference) and a static
 *     128 px reflection canvas. The shader already fades alpha to zero
 *     between 150-165 m, and PuddleRipple spawns rain rings only within
 *     130 m of the camera, so far puddles are already invisible / un-fed.
 *   - There is NO per-puddle hook: no setRipplePaused / setPuddleFrozen /
 *     phase setter, and `px` / `pz` / `pr` are private fields. Freezing
 *     `globalUniforms.uTime` would freeze the whole city (ocean, vehicles,
 *     weather, every shader), and swapping RainMirror's uniform for a
 *     private copy would mutate another feature's material - both are
 *     forbidden here. This diet therefore never writes uTime, uWet,
 *     RainMirror's material, or any shared state.
 *   - What it does: one cached puddle list (read once from RainMirror's
 *     runtime `px`/`pz`/`pr` via `?.`, deterministic seed-3461 regeneration
 *     only as a fallback if RainMirror is not built yet), then a 1 Hz pass
 *     that classifies every puddle against the camera with 300 m freeze /
 *     250 m resume (50 m hysteresis), storing the frozen set and the
 *     ripple phase (uTime) at the freeze instant per puddle. On every
 *     transition it forwards `setPuddleFrozen(i, frozen)` /
 *     `setPuddlePhase(i, phase)` to RainMirror through `?.` - a no-op
 *     today, live the moment RainMirror grows a per-puddle hook. Phases
 *     are kept, never reset, so a resume continues mid-cycle: no pop-in.
   *   - Dry frames do no work at all: update() reads `globalUniforms.uWet`
 *     (never uTime) first and returns before the 1 Hz scan, the ring
 *     pulse, the blip or the offer. The scan's cache is keyed on the
 *     RainMirror instance that fed it, so a rebuilt RainMirror (a new
 *     instance, since it fills px/pz/pr only in its constructor) re-caches
 *     instead of reusing a stale list.
   *   - `game.feature('WaterFxDiet2')` is read-only corroboration
 *     (debug()?.dieted), never written - same pattern as
 *     BayWaterRippleSleepDiet. Wet gate uses RainMirror's own WET_ON
 *     (uWet > 0.4); dry means no live puddles and the pass skips the scan.
 *   - Visible proof at the show cell (-216,-220): one steady wet-sheen disc
 *     (uniqueBasic, never animated) + one SharedInst ring that dims while
 *     the cell is in the far set and brightens when it resumes. The
 *     marker is not a puddle: no ripple shader, no reflection, no second
 *     puddle mesh - RainMirror remains the only puddle renderer.
 *
 * Perf: dry frames return on one uWet read; wet frames run the 1 Hz pass
 * only, one cached list, no per-frame allocation, early return when no
 * puddles are cached. Per frame when wet: one acc check plus a single
 * ring pulse when the camera is near the show cell.
 */
const PASS_S = 1;
const FREEZE_ON = 300; // camera past this: puddle goes still
const RESUME_OFF = 250; // resume within this (50 m hysteresis)
const WET_ON = 0.4; // RainMirror's WET_ON (src/world/RainMirror.ts:17)
const CX = -216, CZ = -220; // show-spot cell
const CELL_R = 6;
const MAX_PUDDLES = 240; // RainMirror COUNT
const SURVEY_CD = 20;
const SURVEY_PAY = 5;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t ^ 14)) >>> 0) / 4294967296;
  };
}

export class RainPuddleFarDiet implements System {
  static anchor = { x: CX, z: CZ, r: 450 };

  private group = new THREE.Group();
  private sheenMat: THREE.MeshBasicMaterial | null = null;
  private ring: InstHandle | null = null;
  private px = new Float32Array(MAX_PUDDLES);
  private pz = new Float32Array(MAX_PUDDLES);
  private pr = new Float32Array(MAX_PUDDLES);
  private frozen = new Uint8Array(MAX_PUDDLES);
  private frozenPhase = new Float32Array(MAX_PUDDLES);
  private count = 0;
  private cached = false;
  private cachedSource: unknown = undefined; // RainMirror instance the cache came from (null = fallback)
  private wasWet = false;
  private acc = PASS_S; // first pass on the first frame
  private passes = 0;
  private frozenCount = 0;
  private liveCount = 0;
  private wet = false;
  private dist = Infinity;
  private cellFrozen = false;
  private waterFxDieted = false;
  private surveyCd = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 8 };

  constructor(private game: Game) {
    (game as any).rainPuddleFarDiet = this;
    this.group.name = 'rain-puddle-far-diet';
    this.group.userData.noBatch = true;
    // Steady wet sheen at the show cell: static, unique material, never
    // animated - the far state made visible (wet but steady).
    this.sheenMat = mats.uniqueBasic({ color: 0x4a6f8f, transparent: true, opacity: 0.22, depthWrite: false }) as THREE.MeshBasicMaterial;
    const disc = new THREE.Mesh(new THREE.CircleGeometry(CELL_R, 28), this.sheenMat);
    disc.rotation.x = -Math.PI / 2;
    disc.position.set(CX, 0.04, CZ);
    disc.renderOrder = 1;
    disc.matrixAutoUpdate = false; disc.updateMatrix();
    this.group.add(disc);
    this.game.gfx.scene.add(this.group);
    try {
      this.ring = inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: CELL_R + 0.5, color: 0x7fd8ff, owner: this.group });
    } catch { this.ring = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#aee0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  /**
   * Cache the puddle list from RainMirror, reusing it until the source
   * instance changes (a rebuild replaces the instance; px/pz/pr are
   * filled only in its constructor). Regenerate deterministically only
   * if RainMirror is not built yet.
   */
  private cachePuddles() {
    const rm = (this.game as any).rainMirror ?? null;
    if (this.cached && this.cachedSource === rm) return;
    const px = rm?.px as Float32Array | undefined;
    const pz = rm?.pz as Float32Array | undefined;
    const pr = rm?.pr as Float32Array | undefined;
    if (px && pz && pr && px.length >= 1 && Number.isFinite(px[0])) {
      const n = Math.min(px.length, MAX_PUDDLES);
      for (let i = 0; i < n; i++) { this.px[i] = px[i]; this.pz[i] = pz[i]; this.pr[i] = pr[i]; }
      this.count = n;
      this.cached = true;
      this.cachedSource = rm;
      return;
    }
    if (rm) return; // RainMirror present but not readable yet: retry next pass, keep any previous cache
    // Fallback: same seed and consumption order as RainMirror.ts:67-89
    // (along, lane, sign, branch, rx, rz, rot, seed fill, kind fill).
    const rng = mulberry32(3461);
    for (let i = 0; i < MAX_PUDDLES; i++) {
      const cx = (i % 4 - 2) * 128 + 64, cz = (Math.floor(i / 4) % 4 - 2) * 128 + 64;
      const along = (rng() * 2 - 1) * 56;
      const lane = rng() < 0.5 ? 2.2 : 6.4;
      const sign = rng() < 0.5 ? -1 : 1;
      let x: number, z: number;
      if (rng() < 0.5) { x = Math.round(cx / 82) * 82 + sign * lane; z = cz + along; }
      else { z = Math.round(cz / 82) * 82 + sign * lane; x = cx + along; }
      const rx = 2 + rng() * 4, rz = 1.2 + rng() * 2.4;
      rng(); rng(); // rot, seed fill
      rng(); // kind fill
      this.px[i] = Math.max(-246, Math.min(246, x));
      this.pz[i] = Math.max(-246, Math.min(246, z));
      this.pr[i] = Math.max(rx, rz);
    }
    this.count = MAX_PUDDLES;
    this.cached = true;
    this.cachedSource = null;
  }

  /** Wet-only 1 Hz scan: near/far ripple rules (300 m freeze / 250 m resume) unchanged. */
  private pass() {
    this.passes++;
    this.wet = true;
    const cam = this.game.gfx.camera.position;
    this.dist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.cellFrozen = this.dist > FREEZE_ON;
    this.cachePuddles();
    if (this.count <= 0) return; // no puddles live: early out
    try {
      const d = this.game.feature<{ debug(): { dieted?: boolean } }>('WaterFxDiet2')?.debug();
      this.waterFxDieted = d?.dieted === true;
    } catch { this.waterFxDieted = false; }
    const rm = this.game.feature<any>('RainMirror') ?? (this.game as any).rainMirror;
    let frozen = 0;
    const now = globalUniforms.uTime.value;
    for (let i = 0; i < this.count; i++) {
      const dx = cam.x - this.px[i], dz = cam.z - this.pz[i];
      const d2 = dx * dx + dz * dz;
      const was = this.frozen[i] === 1;
      const is = was ? d2 > RESUME_OFF * RESUME_OFF : d2 > FREEZE_ON * FREEZE_ON;
      if (is !== was) {
        this.frozen[i] = is ? 1 : 0;
        if (is) this.frozenPhase[i] = now; // store the phase at the freeze instant
        // Forward-compatible: no-op until RainMirror grows a per-puddle hook.
        try { rm?.setPuddleFrozen?.(i, is); if (is) rm?.setPuddlePhase?.(i, this.frozenPhase[i]); } catch { /* diet must never break puddles */ }
      }
      if (is) frozen++;
    }
    this.frozenCount = frozen;
    this.liveCount = this.count - frozen;
    if (this.ring) this.ring.setColor(this.cellFrozen ? 0x3f6f80 : 0x7fd8ff);
    this.setHud(frozen > 0 ? `PUDDLE DIET - ${frozen} of ${this.count} still, ${this.liveCount} rippling` : '');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private survey() {
    if (this.surveyCd > 0 || !this.wet) return;
    this.surveyCd = SURVEY_CD;
    const p = this.game.player.position;
    let best = -1, bestD = Infinity;
    for (let i = 0; i < this.count; i++) {
      const d = (p.x - this.px[i]) ** 2 + (p.z - this.pz[i]) ** 2;
      if (d < bestD) { bestD = d; best = i; }
    }
    const near = best >= 0 ? Math.round(Math.sqrt(bestD)) : -1;
    const still = best >= 0 && this.frozen[best] === 1;
    this.game.bus.emit('toast', { big: still ? 'PUDDLE STILL' : 'PUDDLE RIPPLING',
      small: best >= 0 ? `Nearest puddle ${near} m - ${still ? 'far and frozen, wet but steady' : 'near and alive'} (+${SURVEY_PAY} dollars)` : 'No puddles cached yet' });
    if (best >= 0) {
      this.game.bus.emit('cash', { amount: SURVEY_PAY, reason: 'puddle stillness survey' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35 });
    }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    // Dry gate first (uWet hook only, never uTime): no scan, no ring,
    // no blip, no offer when rain has not fed the puddles. Frozen flags
    // are kept across dry spells, so the near/far hysteresis resumes
    // exactly where it left off.
    if (globalUniforms.uWet.value <= WET_ON) {
      if (this.wasWet) { this.wasWet = false; this.wet = false; this.frozenCount = 0; this.liveCount = 0; this.setHud(''); }
      return;
    }
    this.wasWet = true;
    this.acc -= dt;
    if (this.acc <= 0) { this.acc = PASS_S; try { this.pass(); } catch { /* a diet must never break the puddles */ } }
    if (this.count <= 0) return; // no puddles live: no per-frame work
    if (this.surveyCd > 0) this.surveyCd -= dt;
    if (this.dist > 360) return; // far from the show cell: the 1 Hz pass is the only work
    // Near the show cell: pulse the marker ring only (1 handle write).
    if (this.ring && !this.cellFrozen) {
      const s = (CELL_R + 0.5) * (1 + 0.05 * Math.sin(this.game.time * 3));
      this.ring.set(CX, 0.07, CZ, s);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'rain-puddle-far-diet-survey', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: 'Survey the puddles here', act: () => this.survey(),
      });
    }
  }

  debug() {
    return {
      active: this.passes > 0,
      visible: this.group.visible && !!this.ring,
      wet: this.wet,
      puddles: this.count,
      frozen: this.frozenCount,
      live: this.liveCount,
      distance: Math.round(this.dist),
      cellFrozen: this.cellFrozen,
      waterFxDieted: this.waterFxDieted,
      passes: this.passes,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.sheenMat?.dispose();
    this.sheenMat = null;
    delete (this.game as any).rainPuddleFarDiet;
  }
}
