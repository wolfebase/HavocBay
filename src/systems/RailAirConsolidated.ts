/**
 * S1911 - one rail-and-air freeze decision for trams, cable cars and balloons.
 *
 * Reality check (verified before writing this):
 *  - Trams (src/systems/TramLine.ts): private state records { x, dir, speed,
 *    dwell, station, next } written to one InstancedMesh (onboard peds are
 *    instances 20..31 of a second one). No freeze API, no door/bell meshes:
 *    dwell IS the doors. Freezing = snapshot state + instance matrices at
 *    freeze time and snap them back every frame after TramLine.update()
 *    (this system registers after TramLine), so arrivals/dwells never
 *    expire while held and the tram resumes from the snapshot - no pop.
 *  - Cable cars (src/world/CableCars.ts) and balloons (src/world/Balloons.ts)
 *    are already proven duplicates: AirAndCraneConsolidated freezes gondolas
 *    at 350/300 with a 60 m guard (and never the ridden car), and
 *    SkyFarConsolidated holds balloons via Balloons.setFrozen. Re-freezing
 *    them here would fight those owners scan-by-scan, so RailAir does NOT
 *    touch their levers; it reports their status in debug() only.
 *  - FootCops cars are ordinary game vehicles, never rail/air kinds, and the
 *    player's ride (game.player.vehicle ?? game.flying) is guarded by
 *    position in every decision below.
 *
 * One rule for the freeze this file owns (trams): freeze beyond 350 m from
 * the camera, resume within 300 m (50 m hysteresis), never within 60 m of
 * the camera, the player or the player's ride, never while any tram ride
 * is active. One 1 Hz scan; hold() only while something is frozen.
 * No per-frame allocation.
 */
import type { Game, System } from '../core/Game';

export const RAIL_FREEZE_M = 350;
export const RAIL_RESUME_M = 300; // 50 m hysteresis
export const RAIL_GUARD_M = 60;
const FREEZE_D2 = RAIL_FREEZE_M * RAIL_FREEZE_M;
const RESUME_D2 = RAIL_RESUME_M * RAIL_RESUME_M;
const GUARD_D2 = RAIL_GUARD_M * RAIL_GUARD_M;
const Z = -82; // TramLine's track line
const VISIBLE_M = 700; // TramLine draws its group within ~700 m of the line

/** Runtime view of TramLine's TS-private tram records. */
interface TramState {
  x: number; dir: 1 | -1; speed: number; dwell: number; station: number; next: number;
}
interface FrozenTram {
  tram: TramState; index: number;
  x: number; dir: 1 | -1; speed: number; dwell: number; station: number; next: number;
  dist: number;
  tramMat: Float32Array; // 16 floats of tramMesh instanceMatrix
  peopleMats: Float32Array[]; // 6 x 16 floats of people instances 20 + index * 6
}
interface InstMesh { instanceMatrix: { array: Float32Array; needsUpdate: boolean } }

function dist2(x: number, y: number, z: number, p: { x: number; y: number; z: number }): number {
  const dx = x - p.x, dy = y - p.y, dz = z - p.z;
  return dx * dx + dy * dy + dz * dz;
}

export type RailAirKind = 'tram' | 'cable' | 'balloon';

export class RailAirConsolidated implements System {
  /** One shared instance per game: every shell forwards to the same one. */
  static shared(game: Game): RailAirConsolidated {
    let s = (game as any).railAirConsolidated as RailAirConsolidated | undefined;
    if (!s) { s = new RailAirConsolidated(game); (game as any).railAirConsolidated = s; }
    return s;
  }

  private disposed = false;
  private acc = 0;
  private source: any = null;
  private trams: TramState[] | null = null;
  private tramMesh: InstMesh | null = null;
  private peopleMesh: InstMesh | null = null;
  private frozen = new Map<TramState, FrozenTram>();
  private scans = 0;
  private froze = 0;
  private resumed = 0;
  private nearestDist = Infinity;
  private visible = false;
  private riding = false;

  constructor(private game: Game) {
    if ((game as any).railAirConsolidated !== this) (game as any).railAirConsolidated = this;
  }

  /** Cache the tram list and instance meshes; re-resolve only while missing. */
  private resolve(): boolean {
    if (this.trams) return true;
    const src: any = (this.game as any).trams ?? this.game.feature('TramLine');
    if (!src) return false;
    this.source = src;
    if (Array.isArray(src.trams) && src.trams.length) this.trams = src.trams as TramState[];
    if (src.tramMesh?.instanceMatrix?.array instanceof Float32Array) this.tramMesh = src.tramMesh;
    if (src.people?.instanceMatrix?.array instanceof Float32Array) this.peopleMesh = src.people;
    return !!this.trams?.length;
  }

  private isRiding(tram: TramState): boolean {
    const ride = this.source?.ride;
    return !!ride && (ride.tram === tram || ride.pending);
  }

  /** Position of the player's ride (vehicle or flying), if any. */
  private ridePos(): { x: number; y: number; z: number } | null {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const p = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    return p && Number.isFinite(p.x) && Number.isFinite(p.z) ? p : null;
  }

  /** 60 m of camera, player or ride: never freeze, release immediately. */
  private guarded(x: number, z: number): boolean {
    const cam = this.game.gfx.camera.position;
    if (dist2(x, 0, z, cam) <= GUARD_D2) return true;
    const pp = this.game.player?.position;
    if (pp && dist2(x, 0, z, pp) <= GUARD_D2) return true;
    const rp = this.ridePos();
    return !!rp && dist2(x, 0, z, rp) <= GUARD_D2;
  }

  private freeze(tram: TramState, index: number, dist: number): void {
    const entry: FrozenTram = {
      tram, index,
      x: tram.x, dir: tram.dir, speed: tram.speed,
      dwell: tram.dwell, station: tram.station, next: tram.next,
      dist, tramMat: new Float32Array(16), peopleMats: [],
    };
    if (this.tramMesh) {
      const a = this.tramMesh.instanceMatrix.array, off = index * 16;
      for (let i = 0; i < 16; i++) entry.tramMat[i] = a[off + i];
    }
    if (this.peopleMesh) {
      const a = this.peopleMesh.instanceMatrix.array;
      for (let j = 0; j < 6; j++) {
        const m = new Float32Array(16), off = (20 + index * 6 + j) * 16;
        for (let i = 0; i < 16; i++) m[i] = a[off + i];
        entry.peopleMats.push(m);
      }
    }
    this.frozen.set(tram, entry);
    this.froze++;
  }

  private unfreeze(tram: TramState): void {
    if (this.frozen.delete(tram)) this.resumed++;
  }

  /** Snap frozen trams back to their captured state and matrices. Runs after TramLine.update(). */
  private hold(): void {
    for (const f of this.frozen.values()) {
      const t = f.tram;
      t.x = f.x; t.dir = f.dir; t.speed = f.speed;
      t.dwell = f.dwell; t.station = f.station; t.next = f.next;
      if (this.tramMesh) {
        const a = this.tramMesh.instanceMatrix.array, off = f.index * 16;
        for (let i = 0; i < 16; i++) a[off + i] = f.tramMat[i];
        this.tramMesh.instanceMatrix.needsUpdate = true;
      }
      if (this.peopleMesh && f.peopleMats.length === 6) {
        const a = this.peopleMesh.instanceMatrix.array;
        for (let j = 0; j < 6; j++) {
          const off = (20 + f.index * 6 + j) * 16, m = f.peopleMats[j];
          for (let i = 0; i < 16; i++) a[off + i] = m[i];
        }
        this.peopleMesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  /** 1 Hz decision pass. Early return when no trams are live. */
  private scan(): void {
    this.scans++;
    if (!this.resolve() || !this.trams) { this.visible = false; return; }
    const cam = this.game.gfx.camera.position;
    this.riding = !!this.source?.ride;
    this.nearestDist = Infinity;
    let live = 0;
    for (let i = 0; i < this.trams.length; i++) {
      const t = this.trams[i];
      if (!t || !Number.isFinite(t.x)) continue;
      live++;
      const d2 = dist2(t.x, 0, Z, cam);
      const dist = Math.sqrt(d2);
      if (dist < this.nearestDist) this.nearestDist = dist;
      const st = this.frozen.get(t);
      if (st) st.dist = dist;
      if (this.riding || this.isRiding(t) || this.guarded(t.x, Z)) {
        if (st) this.unfreeze(t);
        continue;
      }
      if (st) {
        if (d2 <= RESUME_D2) this.unfreeze(t);
      } else if (d2 > FREEZE_D2) {
        this.freeze(t, i, dist);
      }
    }
    if (this.riding && this.frozen.size) {
      for (const t of [...this.frozen.keys()]) this.unfreeze(t);
    }
    this.visible = live > 0 && this.nearestDist <= VISIBLE_M;
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (!this.trams && !this.resolve()) return;
    if (this.frozen.size) this.hold();
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.scan();
  }

  /** Keep loaded while anything is frozen, so it can be handed back. */
  busy(): boolean { return this.frozen.size > 0; }

  /** Status of the kinds frozen by other consolidated owners (read-only). */
  private cableStatus(): Record<string, unknown> {
    const src: any = this.game.feature('CableCars') ?? (this.game as any).cableCars;
    let cars = 0, riding = false;
    if (Array.isArray(src?.loops)) {
      for (const l of src.loops) if (Array.isArray(l.gondolas)) cars += l.gondolas.length;
      riding = !!src.riding;
    }
    return { owner: 'AirAndCraneConsolidated', cars, riding, delegated: true };
  }

  private balloonStatus(): Record<string, unknown> {
    const src: any = this.game.feature('Balloons') ?? (this.game as any).balloons;
    const sky: any = (this.game as any).skyFarConsolidated;
    let frozen = -1;
    try { frozen = typeof sky?.debug === 'function' ? sky.debug().frozenBalloons : -1; } catch { /* owner absent */ }
    return { owner: 'SkyFarConsolidated', balloons: typeof src?.count === 'number' ? src.count : 0, frozen, delegated: true };
  }

  debug() {
    return {
      active: !this.disposed && !!this.trams?.length,
      visible: this.visible,
      trams: this.trams?.length ?? 0,
      frozen: this.frozen.size,
      nearestDist: Number.isFinite(this.nearestDist) ? +this.nearestDist.toFixed(1) : -1,
      freezeM: RAIL_FREEZE_M, resumeM: RAIL_RESUME_M, guardM: RAIL_GUARD_M,
      riding: this.riding,
      froze: this.froze, resumed: this.resumed, scans: this.scans,
      cable: this.cableStatus(),
      balloon: this.balloonStatus(),
      positions: this.trams ? this.trams.map((t) => +t.x.toFixed(1)) : [],
      frozenIdx: [...this.frozen.values()].map((f) => ({ index: f.index, dist: +f.dist.toFixed(1), dwell: +f.dwell.toFixed(1) })),
    };
  }

  /** Per-kind debug for the thin shell files. */
  debugKind(kind: RailAirKind): Record<string, unknown> {
    const d = this.debug();
    if (kind === 'tram') return { active: d.active, visible: d.visible, trams: d.trams, frozen: d.frozen, nearestDist: d.nearestDist, freezeM: d.freezeM, resumeM: d.resumeM, playerGuardM: d.guardM, riding: d.riding, froze: d.froze, resumed: d.resumed, scans: d.scans, positions: d.positions, frozenIdx: d.frozenIdx };
    if (kind === 'cable') return { active: (d.cable as { cars: number }).cars > 0, visible: d.visible, ...(d.cable as Record<string, unknown>) };
    return { active: (d.balloon as { balloons: number }).balloons > 0, visible: d.visible, ...(d.balloon as Record<string, unknown>) };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    // hold() already restored every frozen tram's state on the last frame,
    // so dropping the set lets TramLine resume from the snapshot values.
    this.frozen.clear();
    this.source = null;
    this.trams = null;
    this.tramMesh = null;
    this.peopleMesh = null;
    this.visible = false;
    if ((this.game as any).railAirConsolidated === this) delete (this.game as any).railAirConsolidated;
  }
}
