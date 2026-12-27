import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { SEA } from '../world/Layout';

/**
 * S1516 Water Fx Consolidation - one water pass, no double ripples.
 *
 * Replaces WaterFxDiet2 (bay pool 205,-164: 300/220 m), RainPuddleFarDiet
 * (downtown puddles: 300/250 m) and the unregistered BayWaterRippleSleepDiet
 * (harbour bay 262,600: 400/320 m). Those scanned water effects on their own
 * clocks and fought over visibility. Verified first:
 *  - RainMirror renders all 240 puddles as one merged shader mesh driven by
 *    the shared globalUniforms.uTime / uWet. There is no per-puddle hook and
 *    freezing uTime would freeze the whole city, so this pass never writes
 *    them. It caches px/pz/pr once from rainMirror (deterministic seed-3461
 *    regeneration only if RainMirror is not built yet) and forwards
 *    setPuddleFrozen / setPuddlePhase through `?.` - live the moment
 *    RainMirror grows a per-puddle hook, a no-op today.
 *  - The sea is one camera-following shader (Ocean.ts) on the same shared
 *    uniforms, so hero water is never paused. The cached scan below only
 *    counts ocean meshes and classifies hero / landmark / mission water as
 *    protected; a future Water feature gets the same rule through
 *    setShimmerPaused / setRipplePaused / setFoamPaused via `?.`.
 *  - What this pass owns and diets is the ripple / sparkle / foam field
 *    over the two calm pools (the two old fields, rebuilt here once).
 *    The surface discs never hide and never stop being drawn.
 *
 * The one rule (one 1 Hz pass, one cached list):
 *  - full detail inside 300 m, simplified beyond 350 m (50 m hysteresis:
 *    a pool switches once, not per pass, and never flickers against rain);
 *  - never touch an effect within 60 m of the camera or of the player's
 *    ride (`game.player.vehicle ?? game.flying`);
 *  - phases FREEZE while simplified, so walking back resumes mid-cycle
 *    with no pop-in.
 *
 * Perf: update() is a timer gate; per frame only the live entries animate.
 * No scene traversal, no allocation in the hot path (reused arrays).
 */

const PASS_S = 1;
const OFF_DIST = 350; // beyond this, a pool simplifies
const ON_DIST = 300; // within this, it restores (50 m hysteresis)
const NEAR_DIST = 60; // never touch an effect closer than this to camera / ride
const WET_ON = 0.4; // RainMirror's WET_ON (src/world/RainMirror.ts:17)
const MAX_PUDDLES = 240; // RainMirror COUNT
const OFF2 = OFF_DIST * OFF_DIST;
const ON2 = ON_DIST * ON_DIST;
const NEAR2 = NEAR_DIST * NEAR_DIST;
const RESCAN_S = 15;

const FIELDS = [
  { cx: 205, cz: -164, y: 0.14, r: 12, rings: 14, sparks: 12, foams: 0 },
  { cx: 262, cz: 600, y: SEA + 0.12, r: 14, rings: 16, sparks: 0, foams: 10 },
] as const;

interface Entry {
  x: number; y: number; z: number;
  handle: InstHandle;
  /** 0 ripple ring (phase 0..1), 1 sparkle, 2 foam disc (phase radians). */
  mode: 0 | 1 | 2;
  phase: number;
  simplified: boolean;
  field: number;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t ^ 14)) >>> 0) / 4294967296;
  };
}

export class WaterFxConsolidated implements System {
  private group = new THREE.Group();
  private surfaceMats: THREE.MeshBasicMaterial[] = [];
  private entries: Entry[] = [];
  private rims: (InstHandle | null)[] = [];
  private fieldSimplified: boolean[] = FIELDS.map(() => false);
  private acc = 0; // first pass on the first frame
  private passes = 0;
  private simplifiedCount = 0;
  private disposed = false;
  // Cached puddles (RainMirror px/pz/pr, copied once).
  private px = new Float32Array(MAX_PUDDLES);
  private pz = new Float32Array(MAX_PUDDLES);
  private pr = new Float32Array(MAX_PUDDLES);
  private puddleFrozen = new Uint8Array(MAX_PUDDLES);
  private puddlePhase = new Float32Array(MAX_PUDDLES);
  private puddleCount = 0;
  private puddlesCached = false;
  private frozenPuddles = 0;
  private wet = false;
  // Cached water-mesh scan: counted, never touched.
  private waterMeshes = 0;
  private heroProtected = 0;
  private waterScanned = false;
  private rescanAt = 0;
  private anySimplified = false;

  constructor(private game: Game) {
    (game as any).waterFxConsolidated = this;
    this.group.name = 'water-fx-consolidated';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    try {
      FIELDS.forEach((f, fi) => this.buildField(fi, f.cx, f.cz, f.y, f.r, f.rings, f.sparks, f.foams));
    } catch { /* SharedInst unavailable: surface discs still read */ }
  }

  private buildField(fi: number, cx: number, cz: number, y: number, r: number, rings: number, sparks: number, foams: number) {
    const mat = mats.uniqueBasic({ color: 0x2e8fa3, transparent: true, opacity: 0.55, depthWrite: false }) as THREE.MeshBasicMaterial;
    this.surfaceMats.push(mat);
    const surface = new THREE.Mesh(new THREE.CircleGeometry(r, 36), mat);
    surface.rotation.x = -Math.PI / 2;
    surface.position.set(cx, y, cz);
    surface.matrixAutoUpdate = false; surface.updateMatrix();
    this.group.add(surface);
    let seed = (cx + 1000) * 1000 + (cz + 1000);
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const rim = inst.add('ring', { x: cx, y: y + 0.06, z: cz, scale: r + 0.6, color: 0x9fe8ff, owner: this.group });
    this.rims[fi] = rim;
    const add = (mode: Entry['mode'], kind: string, count: number, yy: number, color: number) => {
      for (let i = 0; i < count; i++) {
        const a = rnd() * Math.PI * 2, d = Math.sqrt(rnd()) * (r - (mode === 2 ? 2 : 1));
        const x = cx + Math.cos(a) * d, z = cz + Math.sin(a) * d;
        const h = inst.add(kind, { x, y: yy, z, scale: 0.6, color, owner: this.group });
        this.entries.push({ x, y: yy, z, handle: h, mode, phase: mode === 0 ? rnd() : rnd() * Math.PI * 2, simplified: false, field: fi });
      }
    };
    add(0, 'ringThin', rings, y + 0.04, 0xbfeeff);
    add(1, 'orb', sparks, y + 0.16, 0xd8fbff);
    add(2, 'disc', foams, y + 0.02, 0xd8fbff);
  }

  /** Resolve a vehicle / flying craft to its scene root, if any. */
  private rideRoot(ride: unknown): THREE.Object3D | null {
    if (!ride || typeof ride !== 'object') return null;
    const r = ride as Record<string, unknown>;
    const direct = r.mesh ?? r.root;
    if (direct && typeof (direct as THREE.Object3D).isObject3D === 'boolean') return direct as THREE.Object3D;
    const model = r.model as Record<string, unknown> | undefined;
    if (model) {
      const group = model.group;
      if (group && typeof (group as THREE.Object3D).isObject3D === 'boolean') return group as THREE.Object3D;
      if (typeof model.isObject3D === 'boolean') return model as unknown as THREE.Object3D;
    }
    return null;
  }

  /** Cache the puddle list once from RainMirror; regenerate deterministically only if it is not built yet. */
  private cachePuddles() {
    if (this.puddlesCached) return;
    const rm = (this.game as any).rainMirror;
    const px = rm?.px as Float32Array | undefined, pz = rm?.pz as Float32Array | undefined, pr = rm?.pr as Float32Array | undefined;
    if (px && pz && pr && px.length >= 1 && Number.isFinite(px[0])) {
      const n = Math.min(px.length, MAX_PUDDLES);
      for (let i = 0; i < n; i++) { this.px[i] = px[i]; this.pz[i] = pz[i]; this.pr[i] = pr[i]; }
      this.puddleCount = n; this.puddlesCached = true; return;
    }
    // Fallback: same seed and consumption order as RainMirror.ts.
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
    this.puddleCount = MAX_PUDDLES; this.puddlesCached = true;
  }

  /** One cached scan of ocean water meshes. Hero water is counted, never touched. */
  private scanWaterOnce() {
    if (this.waterScanned && this.waterMeshes > 0) return;
    if (this.game.time < this.rescanAt) return;
    this.waterScanned = true; this.rescanAt = this.game.time + RESCAN_S;
    this.waterMeshes = 0; this.heroProtected = 0;
    this.game.gfx.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const m = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      if (!m || typeof (m as THREE.MeshStandardMaterial).customProgramCacheKey !== 'function') return;
      let k = ''; try { k = (m as THREE.MeshStandardMaterial).customProgramCacheKey.call(m); } catch { return; }
      if (!k.startsWith('hb-ocean-')) return;
      this.waterMeshes++;
      let p: THREE.Object3D | null = o;
      let hero = mesh.name === 'sea' || !!(o.userData.hero || o.userData.landmark);
      while (p && !hero) { hero = /hero|mission/i.test(p.name ?? ''); p = p.parent; }
      if (hero) this.heroProtected++;
    });
  }

  private pass() {
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const ride = this.game.player?.vehicle ?? (this.game as any).flying;
    const root = this.rideRoot(ride);
    let rx = 0, rz = 0, hasRide = false;
    if (root) { rx = root.matrixWorld.elements[12]; rz = root.matrixWorld.elements[14]; hasRide = true; }
    else if (ride && typeof (ride as any).position?.x === 'number') { rx = (ride as any).position.x; rz = (ride as any).position.z; hasRide = true; }
    const near = (x: number, z: number) => {
      const dc = (cam.x - x) * (cam.x - x) + (cam.z - z) * (cam.z - z);
      if (dc < NEAR2) return true;
      return hasRide && (rx - x) * (rx - x) + (rz - z) * (rz - z) < NEAR2;
    };

    // One hysteresis decision per pool, then per entry (near rule wins).
    let simplified = 0;
    for (let fi = 0; fi < FIELDS.length; fi++) {
      const f = FIELDS[fi];
      const d2 = (cam.x - f.cx) * (cam.x - f.cx) + (cam.z - f.cz) * (cam.z - f.cz);
      const was = this.fieldSimplified[fi];
      this.fieldSimplified[fi] = near(f.cx, f.cz) ? false : (was ? d2 > ON2 : d2 > OFF2);
      if (this.rims[fi]) this.rims[fi]!.setColor(this.fieldSimplified[fi] ? 0x3f6f80 : 0x9fe8ff);
    }
    for (const e of this.entries) {
      const want = this.fieldSimplified[e.field] && !near(e.x, e.z);
      if (want !== e.simplified) { e.simplified = want; e.handle.setVisible(!want); }
      if (e.simplified) simplified++;
    }
    this.simplifiedCount = simplified;

    this.scanWaterOnce();
    const anySimplified = this.fieldSimplified.some(Boolean);
    if (anySimplified !== this.anySimplified) {
      this.anySimplified = anySimplified;
      if (this.waterMeshes > 0) {
        const water = this.game.feature<any>('Water');
        water?.setShimmerPaused?.(anySimplified);
        water?.setRipplePaused?.(anySimplified);
        water?.setFoamPaused?.(anySimplified);
      }
    }

    // Puddles: same 350/300 hysteresis, same 60 m protection, same one pass.
    this.wet = globalUniforms.uWet.value > WET_ON;
    if (!this.wet) {
      const rm = this.game.feature<any>('RainMirror') ?? (this.game as any).rainMirror;
      for (let i = 0; i < this.puddleCount; i++) if (this.puddleFrozen[i]) { this.puddleFrozen[i] = 0; try { rm?.setPuddleFrozen?.(i, false); } catch { /* no-op */ } }
      this.frozenPuddles = 0;
      return;
    }
    this.cachePuddles();
    if (this.puddleCount <= 0) return;
    const rm = this.game.feature<any>('RainMirror') ?? (this.game as any).rainMirror;
    const now = globalUniforms.uTime.value;
    let frozen = 0;
    for (let i = 0; i < this.puddleCount; i++) {
      const was = this.puddleFrozen[i] === 1;
      const want = near(this.px[i], this.pz[i]) ? false : (was ? (cam.x - this.px[i]) ** 2 + (cam.z - this.pz[i]) ** 2 > ON2 : (cam.x - this.px[i]) ** 2 + (cam.z - this.pz[i]) ** 2 > OFF2);
      if (want !== was) {
        this.puddleFrozen[i] = want ? 1 : 0;
        if (want) this.puddlePhase[i] = now; // freeze at this instant; resume continues from it
        try { rm?.setPuddleFrozen?.(i, want); if (want) rm?.setPuddlePhase?.(i, this.puddlePhase[i]); } catch { /* diet must never break puddles */ }
      }
      if (want) frozen++;
    }
    this.frozenPuddles = frozen;
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.acc -= dt;
    if (this.acc <= 0) { this.acc = PASS_S; try { this.pass(); } catch { /* a diet must never break the water */ } }
    if (this.simplifiedCount >= this.entries.length) return; // all pools simplified: phases frozen, no work
    const t = this.game.time;
    for (const e of this.entries) {
      if (e.simplified) continue;
      if (e.mode === 0) {
        e.phase += dt * 0.55;
        if (e.phase >= 1) e.phase -= 1;
        e.handle.set(e.x, e.y, e.z, 0.5 + e.phase * 3.4);
      } else if (e.mode === 1) {
        e.handle.set(e.x, e.y, e.z, 0.16 + (0.5 + 0.5 * Math.sin(t * 2.4 + e.phase)) * 0.34);
      } else {
        e.handle.set(e.x, e.y, e.z, 0.35 + (0.5 + 0.5 * Math.sin(t * 1.8 + e.phase)) * 0.7);
      }
    }
  }

  debug() {
    return {
      active: this.passes > 0,
      visible: this.group.visible && this.surfaceMats.length > 0,
      simplified: this.simplifiedCount,
      live: this.entries.length - this.simplifiedCount,
      fields: this.fieldSimplified.slice(),
      wet: this.wet,
      puddles: this.puddleCount,
      frozenPuddles: this.frozenPuddles,
      waterMeshes: this.waterMeshes,
      heroProtected: this.heroProtected,
      passes: this.passes,
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const e of this.entries) e.handle.remove();
    this.entries.length = 0;
    for (const r of this.rims) r?.remove();
    this.rims = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const m of this.surfaceMats) m.dispose();
    this.surfaceMats.length = 0;
    delete (this.game as any).waterFxConsolidated;
  }
}
