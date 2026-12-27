import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S1608 - Sky Diet Consolidation: one rule for everything overhead.
 *
 * Replaces AirShowFarDiet, CloudCityFarDiet and DroneShowLightSleep, which
 * each scanned the sky on their own clock with different radii. One cached
 * entry list keyed by kind now drives a single 1 Hz decision pass:
 *   - airshow planes: InstancedMesh snapshots held still, blended back
 *   - cloud-city blades: same snapshot / blend treatment, per island
 *   - drone-show lights: DroneShow.setLightSleep only; flight untouched
 * Freeze past 350 m, restore inside 300 m (50 m hysteresis - the tightest
 * cap of the three old systems), and never freeze anything within 60 m
 * of the camera or the player's ride (vehicle ?? flying). Cloud City also
 * never freezes while a ride / zipline runs or the player stands on an
 * island. The pass only reads positions; per-frame work is limited to
 * writing frozen / blended matrices back over the owners' fresh ones,
 * and only while something is frozen or blending.
 */

const FREEZE_R2 = 350 * 350;
const RESTORE_R2 = 300 * 300; // 50 m hysteresis
const PROTECT_R2 = 60 * 60;
const BLEND_TIME = 1.2;
const PASS_DT = 1;
const MAX_PLANES = 16; // AirShow flies 3; headroom for extra passes
const MAX_ISLANDS = 8; // CloudCity builds 5; headroom for extra islands

/** Mirror of CloudCity's island centres, for distance / carrying tests only. */
const ISLANDS: { x: number; y: number; z: number }[] = [
  { x: 180, y: 185, z: 560 },
  { x: 300, y: 205, z: 640 },
  { x: 240, y: 220, z: 720 },
  { x: 120, y: 190, z: 660 },
  { x: 360, y: 215, z: 580 },
];

type Kind = 'airshow' | 'cloudcity' | 'drone';

interface Entry {
  kind: Kind;
  index: number; // instanced slot, -1 for the drone show
  mesh: THREE.InstancedMesh | undefined;
  show: DroneShowLike | undefined;
  x: number; y: number; z: number; // cloud island centre (others read live positions)
  frozen: boolean;
  blending: boolean;
  blendT: number;
  frozenMat: THREE.Matrix4;
}

interface ShowLike {
  debug?: () => { active?: boolean; visible?: boolean; planes?: number; islands?: number; mode?: string };
}

interface DroneShowLike {
  centre?: { x: number; z: number };
  setLightSleep?: (on: boolean) => void;
  debug?: () => { active?: boolean; visible?: boolean };
}

function safeDebug(s: ShowLike | DroneShowLike | undefined): Record<string, unknown> | undefined {
  if (!s || typeof s.debug !== 'function') return undefined;
  try { return s.debug() as Record<string, unknown>; } catch { return undefined; }
}

export class SkyConsolidated implements System {
  private acc = 0;
  private passes = 0;
  private freezes = 0;
  private restores = 0;
  private blends = 0;
  private disposed = false;
  private entries: Entry[] = [];
  private airShow: ShowLike | undefined;
  private cloudCity: ShowLike | undefined;
  private droneShow: DroneShowLike | undefined;
  private live = false;
  private liveMat = new THREE.Matrix4();
  private frozenPos = new THREE.Vector3();
  private livePos = new THREE.Vector3();
  private frozenQuat = new THREE.Quaternion();
  private liveQuat = new THREE.Quaternion();
  private blendPos = new THREE.Vector3();
  private blendQuat = new THREE.Quaternion();
  private one = new THREE.Vector3(1, 1, 1);
  private scratch = new THREE.Object3D();

  constructor(private game: Game) {
    (game as any).skyConsolidated = this;
  }

  /** Resolve owners once per pass; rebuild the cached entry list only when a mesh / count changed. */
  private refreshSources(): void {
    const air = this.game.feature<ShowLike>('AirShow') ?? (this.game as any).airShow as ShowLike | undefined;
    const city = this.game.feature<ShowLike>('CloudCity') ?? (this.game as any).cloudCity as ShowLike | undefined;
    const drone = ((this.game as any).droneShow ?? this.game.feature<DroneShowLike>('DroneShow')) as DroneShowLike | undefined;
    const airMesh = air ? (air as unknown as { planes?: THREE.InstancedMesh }).planes : undefined;
    const bladeMesh = city ? (city as unknown as { blades?: THREE.InstancedMesh }).blades : undefined;
    const airCount = airMesh ? Math.min(airMesh.count, MAX_PLANES) : 0;
    const bladeCount = bladeMesh ? Math.min(bladeMesh.count, MAX_ISLANDS) : 0;
    if (air === this.airShow && airMesh === this.airMesh && airCount === this.airCount
      && city === this.cloudCity && bladeMesh === this.bladeMesh && bladeCount === this.bladeCount
      && drone === this.droneShow) return;
    // A source went away: wake any drone lights frozen under its stored reference first.
    for (const e of this.entries) if (e.kind === 'drone' && e.frozen && e.show) this.wakeDrone(e);
    this.airMesh = airMesh; this.airCount = airCount;
    this.bladeMesh = bladeMesh; this.bladeCount = bladeCount;
    this.airShow = air; this.cloudCity = city; this.droneShow = drone;
    this.entries = [];
    if (airMesh && airCount > 0) {
      for (let i = 0; i < airCount; i++) this.entries.push(this.makeEntry('airshow', i, airMesh, undefined, 0, 0, 0));
    }
    if (bladeMesh && bladeCount > 0) {
      for (let i = 0; i < bladeCount; i++) {
        const c = ISLANDS[i % ISLANDS.length];
        this.entries.push(this.makeEntry('cloudcity', i, bladeMesh, undefined, c.x, c.y, c.z));
      }
    }
    if (drone) this.entries.push(this.makeEntry('drone', -1, undefined, drone, 0, 0, 0));
  }

  private airMesh: THREE.InstancedMesh | undefined;
  private bladeMesh: THREE.InstancedMesh | undefined;
  private airCount = 0;
  private bladeCount = 0;

  private makeEntry(kind: Kind, index: number, mesh: THREE.InstancedMesh | undefined, show: DroneShowLike | undefined, x: number, y: number, z: number): Entry {
    return { kind, index, mesh, show, x, y, z, frozen: false, blending: false, blendT: 0, frozenMat: new THREE.Matrix4() };
  }

  private kindLive(kind: Kind): boolean {
    if (kind === 'airshow') {
      const d = safeDebug(this.airShow);
      return !!d && d.active === true && d.visible === true && !!this.entries.some((e) => e.kind === 'airshow' && e.mesh && e.mesh.count > 0);
    }
    if (kind === 'cloudcity') {
      const d = safeDebug(this.cloudCity);
      return !!d && d.visible === true && !!this.entries.some((e) => e.kind === 'cloudcity' && e.mesh && e.mesh.count > 0);
    }
    const d = safeDebug(this.droneShow);
    return !!d && d.active === true && d.visible === true;
  }

  private wakeDrone(e: Entry): void {
    if (typeof e.show?.setLightSleep === 'function') { try { e.show.setLightSleep(false); } catch { /* gone */ } }
    e.frozen = false; e.blending = false;
  }

  private freeze(e: Entry): void {
    if (e.kind === 'drone') {
      if (typeof e.show?.setLightSleep !== 'function') return;
      try { e.show.setLightSleep(true); } catch { return; }
      e.frozen = true; this.freezes++; return;
    }
    if (!e.mesh) return;
    e.mesh.getMatrixAt(e.index, e.frozenMat);
    e.blending = false;
    e.frozen = true;
    this.freezes++;
  }

  private unfreeze(e: Entry, blend: boolean): void {
    if (!e.frozen) return;
    e.frozen = false;
    this.restores++;
    if (e.kind === 'drone') { this.wakeDrone(e); return; }
    if (blend && e.mesh) { e.blending = true; e.blendT = 0; this.blends++; }
  }

  /** Island index under the player (horizontal + level with the slab), -1 otherwise. */
  private carryingIsland(pp: THREE.Vector3): number {
    for (const e of this.entries) {
      if (e.kind !== 'cloudcity') continue;
      const dx = pp.x - e.x, dz = pp.z - e.z;
      if (dx * dx + dz * dz < 400 && pp.y > e.y - 8 && pp.y < e.y + 4) return e.index;
    }
    return -1;
  }

  private pass(): void {
    this.passes++;
    this.refreshSources();
    this.live = false;
    if (this.entries.length === 0) return;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    const ride = ((this.game.player.vehicle ?? (this.game as any).flying) as { position?: THREE.Vector3 } | undefined)?.position ?? pp;
    const cityMode = (safeDebug(this.cloudCity)?.mode as string | undefined) ?? '';
    const inTransit = cityMode === 'ride' || cityMode === 'zip';
    const carrying = this.carryingIsland(pp);
    const airLive = this.kindLive('airshow');
    const cityLive = this.kindLive('cloudcity');
    const droneLive = this.kindLive('drone');
    for (const e of this.entries) {
      const dCam = this.dist2(e, cam);
      const protectedNear = dCam <= PROTECT_R2 || this.dist2(e, pp) <= PROTECT_R2 || this.dist2(e, ride) <= PROTECT_R2;
      const held = e.kind === 'cloudcity' && (inTransit || e.index === carrying);
      if (!((e.kind === 'airshow' && airLive) || (e.kind === 'cloudcity' && cityLive) || (e.kind === 'drone' && droneLive))) {
        if (e.frozen) this.unfreeze(e, false);
        e.blending = false;
        continue;
      }
      this.live = true;
      if (e.frozen) {
        if (protectedNear || held || dCam <= RESTORE_R2) this.unfreeze(e, true);
      } else if (!e.blending && !protectedNear && !held && dCam > FREEZE_R2) {
        this.freeze(e);
      }
    }
  }

  private dist2(e: Entry, p: THREE.Vector3): number {
    if (e.kind === 'airshow' && e.mesh) {
      const a = e.mesh.instanceMatrix.array as Float32Array;
      const dx = a[e.index * 16 + 12] - p.x, dz = a[e.index * 16 + 14] - p.z;
      return dx * dx + dz * dz;
    }
    if (e.kind === 'drone') {
      const c = e.show?.centre ?? { x: 260, z: 760 };
      const dx = c.x - p.x, dz = c.z - p.z;
      return dx * dx + dz * dz;
    }
    const dx = e.x - p.x, dy = e.y - p.y, dz = e.z - p.z;
    return dx * dx + dy * dy + dz * dz;
  }

  /** Write frozen snapshots / blended poses back over the owners' fresh matrices. */
  private enforce(dt: number): void {
    let planesTouched = false;
    let bladesTouched = false;
    for (const e of this.entries) {
      if (!e.frozen && !e.blending) continue;
      const mesh = e.mesh; if (!mesh) continue;
      if (e.frozen) {
        mesh.setMatrixAt(e.index, e.frozenMat);
        if (e.kind === 'airshow') planesTouched = true; else bladesTouched = true;
      } else if (e.blending) {
        e.blendT += dt;
        const t = Math.min(1, e.blendT / BLEND_TIME);
        const s = t * t * (3 - 2 * t); // smoothstep: no velocity pop at either end
        mesh.getMatrixAt(e.index, this.liveMat);
        this.liveMat.decompose(this.livePos, this.liveQuat, this.one);
        e.frozenMat.decompose(this.frozenPos, this.frozenQuat, this.one);
        this.blendPos.lerpVectors(this.frozenPos, this.livePos, s);
        this.blendQuat.slerpQuaternions(this.frozenQuat, this.liveQuat, s);
        this.scratch.position.copy(this.blendPos);
        this.scratch.quaternion.copy(this.blendQuat);
        this.scratch.scale.set(1, 1, 1);
        this.scratch.updateMatrix();
        mesh.setMatrixAt(e.index, this.scratch.matrix);
        if (e.kind === 'airshow') planesTouched = true; else bladesTouched = true;
        if (t >= 1) e.blending = false;
      }
    }
    if (planesTouched) for (const e of this.entries) if (e.kind === 'airshow' && e.mesh) { e.mesh.instanceMatrix.needsUpdate = true; break; }
    if (bladesTouched) for (const e of this.entries) if (e.kind === 'cloudcity' && e.mesh) { e.mesh.instanceMatrix.needsUpdate = true; break; }
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    // Enforcement every frame while frozen/blending: owners rewrite matrices every frame.
    if (this.entries.some((e) => e.frozen || e.blending)) this.enforce(dt);
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  busy(): boolean { return this.entries.some((e) => e.frozen || e.blending); }

  debug(): { active: boolean; visible: boolean; entries: number; frozen: number; blending: number; passes: number; freezes: number; restores: number; blends: number; freezeR: number; restoreR: number; protectR: number } {
    return {
      active: this.passes > 0 && this.live,
      visible: this.live,
      entries: this.entries.length,
      frozen: this.entries.reduce((n, e) => n + (e.frozen ? 1 : 0), 0),
      blending: this.entries.reduce((n, e) => n + (e.blending ? 1 : 0), 0),
      passes: this.passes,
      freezes: this.freezes,
      restores: this.restores,
      blends: this.blends,
      freezeR: 350,
      restoreR: 300,
      protectR: 60,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) if (e.frozen && e.kind === 'drone') this.wakeDrone(e);
    this.entries = [];
    this.airShow = undefined; this.cloudCity = undefined; this.droneShow = undefined;
    this.live = false;
    delete (this.game as any).skyConsolidated;
  }
}
