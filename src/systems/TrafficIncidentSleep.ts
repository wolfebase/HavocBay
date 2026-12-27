import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { HALF, PITCH } from '../world/Layout';
import { signalAt, SIGNAL_CYCLE, type SignalLight } from '../world/Props';
import { globalUniforms } from '../render/Gfx';

/**
 * S1214/S1787 - Traffic Incident Sleep: the ONE traffic diet. Far pile-ups
 * stop simulating and far traffic lights hold their phase in the same 1 Hz
 * pass, at the same TRAFFIC_FAR_FREEZE_R / TRAFFIC_FAR_WAKE_R distances
 * (TrafficLightFarDiet is now a debug()-only delegate to this class).
 *
 * TrafficIncidents owns the live pile-ups (game.trafficIncidents) and the
 * chaser owns triage; neither one slept, so a crash 400 m away kept
 * ticking its life clock, re-holding drivers and re-offering work every
 * frame. Once per second this pass walks the one cached incident list
 * and puts an incident to sleep beyond 300 m from the camera, waking it
 * again within 250 m (50 m hysteresis). An incident the player is
 * within 40 m of is never frozen, and waking restores the life, stage
 * and fine timers captured at freeze time - never a restart.
 *
 * The freeze itself is a flag on the incident (TrafficIncidents.setFrozen
 * skips its life clock, driver holds and clearing offer; the chaser skips
 * frozen incidents). If that hook is absent, the pass falls back to
 * re-asserting the snapshot and releasing held drivers every second.
 *
 * Perf: 1 Hz scan only, cached list reference, pre-allocated scratch,
 * no per-frame allocation, early return when no incident is live.
 * Worldwide feature: no static anchor.
 */

/** One shared far distance for BOTH lights and incidents (S1787): TrafficLightFarDiet delegates here. */
export const TRAFFIC_FAR_FREEZE_R = 300;
export const TRAFFIC_FAR_WAKE_R = 250; // 50 m hysteresis
export const TRAFFIC_NEAR_GUARD_R = 40; // never diet within this of camera, player or ride
const FREEZE_R2 = TRAFFIC_FAR_FREEZE_R * TRAFFIC_FAR_FREEZE_R;
const RESTORE_R2 = TRAFFIC_FAR_WAKE_R * TRAFFIC_FAR_WAKE_R;
const PLAYER_GUARD_R2 = TRAFFIC_NEAR_GUARD_R * TRAFFIC_NEAR_GUARD_R;
const VISIBLE_R2 = 400 * 400;
const PASS_DT = 1;

interface DriverLike { hold?: boolean }
interface IncidentLike {
  x: number; z: number; kind?: string;
  life?: number; stages?: number; lastFine?: number;
  frozen?: boolean;
  held?: Set<DriverLike>;
}
interface Snapshot { life: number; stages: number; lastFine: number }

export class TrafficIncidentSleep implements System {
  /** Nearest live incident (showreel follow subject). */
  readonly position = new THREE.Vector3();
  private acc = 0;
  private passes = 0;
  private freezes = 0;
  private wakes = 0;
  private disposed = false;
  private frozen = new Map<IncidentLike, Snapshot>();
  private cachedList: IncidentLike[] | null = null;
  private lastOwner: unknown;
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private liveCount = 0;
  private visible = false;
  private nearestD2 = Infinity;
  private ringX = NaN; private ringZ = NaN; private ringShown = false;
  // Traffic-light half of the one diet (was TrafficLightFarDiet): same
  // 1 Hz pass, same FREEZE/WAKE distances, frozen-phase store only.
  // Lamps are shader-driven from globalUniforms.uTime, so this never writes it.
  private lightXs = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private lightZs = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private lightFrozen = new Uint8Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private lightPhase = new Float32Array((HALF * 2 + 1) * (HALF * 2 + 1));
  private lightFrozenCount = 0;
  private lightFreezes = 0;
  private lightResumes = 0;
  private nearestLightIx = 0;
  private nearestLightIz = 0;
  private nearestLightDist = Infinity;

  constructor(private game: Game) {
    (game as any).trafficIncidentSleep = this;
    let n = 0;
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
      this.lightXs[n] = ix * PITCH; this.lightZs[n] = iz * PITCH; n++;
    }
    this.group.name = 'traffic-incident-sleep';
    this.game.gfx.scene.add(this.group);
    try {
      this.ring = inst.add('ring', { x: 0, y: 0.06, z: 0, scale: 9, color: 0xff8a1a, owner: this.group });
      this.ring.setVisible(false);
    } catch { this.ring = null; }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb37a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  /** The owner, only when it really exposes an incident list. */
  private owner(): { incidents?: IncidentLike[]; setFrozen?: (inc: IncidentLike, on: boolean) => void } | null {
    const o = (this.game as any).trafficIncidents as
      { incidents?: IncidentLike[]; setFrozen?: (inc: IncidentLike, on: boolean) => void } | undefined;
    if (!o || !Array.isArray(o.incidents)) return null;
    this.lastOwner = o;
    if (o.incidents !== this.cachedList) this.cachedList = o.incidents;
    return o;
  }

  private freeze(inc: IncidentLike, o: ReturnType<TrafficIncidentSleep['owner']>): void {
    if (this.frozen.has(inc)) return;
    this.frozen.set(inc, {
      life: inc.life ?? 180, stages: inc.stages ?? 0, lastFine: inc.lastFine ?? -99,
    });
    if (o && typeof o.setFrozen === 'function') o.setFrozen(inc, true);
    else if (inc.held) for (const d of inc.held) d.hold = false; // fallback: free drivers now
    this.freezes++;
  }

  private wake(inc: IncidentLike, o: ReturnType<TrafficIncidentSleep['owner']>): void {
    const snap = this.frozen.get(inc);
    if (!snap) return;
    if (o && typeof o.setFrozen === 'function') o.setFrozen(inc, false);
    // Resume from the stored timers - never restart the incident.
    inc.life = snap.life; inc.stages = snap.stages; inc.lastFine = snap.lastFine;
    this.frozen.delete(inc);
    this.wakes++;
  }

  private wakeAll(o: ReturnType<TrafficIncidentSleep['owner']>): void {
    for (const inc of [...this.frozen.keys()]) this.wake(inc, o);
  }

  /** Fallback only (no setFrozen hook): re-assert snapshots so the life clock cannot run. */
  private reassert(inc: IncidentLike): void {
    const snap = this.frozen.get(inc);
    if (!snap) return;
    // Hold the clock at a floor above the expiry check, restore the exact
    // stored value on wake, so a short-lived incident cannot die mid-sleep.
    inc.life = Math.max(snap.life, 2);
    inc.stages = snap.stages; inc.lastFine = snap.lastFine;
    if (inc.held) {
      for (const d of inc.held) d.hold = false;
      inc.held.clear();
    }
  }

  private lightIdx(ix: number, iz: number) { return (ix + HALF) * (HALF * 2 + 1) + (iz + HALF); }

  /** True while this intersection holds its frozen phase (far from camera/player/ride). */
  isLightFrozen(ix: number, iz: number): boolean {
    if (ix < -HALF || ix > HALF || iz < -HALF || iz > HALF) return false;
    return this.lightFrozen[this.lightIdx(ix, iz)] === 1;
  }

  /** Frozen snapshot while holding, live cycle otherwise - same truth as the old TrafficLightFarDiet. */
  frozenSignalAt(axis: 'x' | 'z', ix: number, iz: number, t?: number): SignalLight {
    if (this.isLightFrozen(ix, iz)) return signalAt(axis, ix, iz, this.lightPhase[this.lightIdx(ix, iz)]);
    return t === undefined ? signalAt(axis, ix, iz) : signalAt(axis, ix, iz, t);
  }

  frozenState(ix: number, iz: number): { x: SignalLight; z: SignalLight } {
    return { x: this.frozenSignalAt('x', ix, iz), z: this.frozenSignalAt('z', ix, iz) };
  }

  /** Same 1 Hz decision as incidents: freeze past TRAFFIC_FAR_FREEZE_R, wake within
   *  TRAFFIC_FAR_WAKE_R. Nothing within TRAFFIC_NEAR_GUARD_R of the camera, the
   *  player or the player's ride (player.vehicle ?? flying) is ever frozen. */
  private passLights(cam: THREE.Vector3, p: THREE.Vector3): void {
    const ride: { position?: { x: number; z: number } } | null =
      this.game.player?.vehicle ?? ((this.game as any).flying as { position?: { x: number; z: number } } | null | undefined) ?? null;
    const rx = ride?.position?.x, rz = ride?.position?.z;
    const hasRide = rx !== undefined && rz !== undefined && Number.isFinite(rx) && Number.isFinite(rz);
    const clock = globalUniforms.uTime.value;
    let nearestD2 = Infinity;
    for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
      const i = this.lightIdx(ix, iz);
      const dx = this.lightXs[i] - cam.x, dz = this.lightZs[i] - cam.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < nearestD2) { nearestD2 = d2; this.nearestLightIx = ix; this.nearestLightIz = iz; }
      const dpdx = this.lightXs[i] - p.x, dpdz = this.lightZs[i] - p.z;
      const nearPlayer = dpdx * dpdx + dpdz * dpdz <= PLAYER_GUARD_R2;
      const nearRide = hasRide && (this.lightXs[i] - rx!) ** 2 + (this.lightZs[i] - rz!) ** 2 <= PLAYER_GUARD_R2;
      if (this.lightFrozen[i]) {
        if (d2 <= RESTORE_R2 || nearPlayer || nearRide) { this.lightFrozen[i] = 0; this.lightFrozenCount--; this.lightResumes++; }
      } else if (d2 > FREEZE_R2 && !nearPlayer && !nearRide) {
        this.lightFrozen[i] = 1;
        this.lightPhase[i] = ((clock % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
        this.lightFrozenCount++; this.lightFreezes++;
      }
    }
    this.nearestLightDist = Math.sqrt(nearestD2);
    // Forward-compatible: a dedicated TrafficLights owner, if one ever lands,
    // gets the same thresholds through its own API. `?.` only.
    const owner = this.game.feature<{ setFrozen?: (ix: number, iz: number, frozen: boolean) => void }>('TrafficLights');
    if (owner?.setFrozen) {
      for (let ix = -HALF; ix <= HALF; ix++) for (let iz = -HALF; iz <= HALF; iz++) {
        owner.setFrozen(ix, iz, this.isLightFrozen(ix, iz));
      }
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private pass(): void {
    this.passes++;
    const cam = this.game.gfx.camera.position;
    const p = this.game.player.position;
    this.passLights(cam, p); // one decision, one pass: lights settle with incidents
    const o = this.owner();
    const list = this.cachedList;
    if (!o || !list || list.length === 0) {
      // No incident live: hand every frozen one back (or drop dead snapshots).
      if (this.frozen.size) this.wakeAll(o);
      this.liveCount = 0; this.visible = false; this.nearestD2 = Infinity;
      this.setHud('');
      if (this.ringShown) { this.ring?.setVisible(false); this.ringShown = false; }
      return;
    }
    let nearest: IncidentLike | null = null;
    this.nearestD2 = Infinity;
    for (let i = 0; i < list.length; i++) {
      const inc = list[i];
      const dcx = inc.x - cam.x, dcz = inc.z - cam.z;
      const camD2 = dcx * dcx + dcz * dcz;
      const dpx = inc.x - p.x, dpz = inc.z - p.z;
      const playerD2 = dpx * dpx + dpz * dpz;
      if (camD2 < this.nearestD2) { this.nearestD2 = camD2; nearest = inc; }
      if (this.frozen.has(inc)) {
        if (camD2 <= RESTORE_R2 || playerD2 <= PLAYER_GUARD_R2) this.wake(inc, o);
        else if (typeof o.setFrozen !== 'function') this.reassert(inc);
      } else if (camD2 > FREEZE_R2 && playerD2 > PLAYER_GUARD_R2) {
        this.freeze(inc, o);
      }
    }
    // Prune snapshots for incidents that already vanished (expired / cleared).
    for (const inc of [...this.frozen.keys()]) if (!list.includes(inc)) this.frozen.delete(inc);
    this.liveCount = list.length;
    this.visible = this.nearestD2 <= VISIBLE_R2;
    if (nearest) {
      this.position.set(nearest.x, 0, nearest.z);
      if (this.ring && (nearest.x !== this.ringX || nearest.z !== this.ringZ)) {
        this.ringX = nearest.x; this.ringZ = nearest.z;
        this.ring.set(nearest.x, 0.06, nearest.z, 9);
      }
      if (this.visible !== this.ringShown) { this.ring?.setVisible(this.visible); this.ringShown = this.visible; }
    }
    this.setHud(this.frozen.size ? `PILE-UP SLEEPING  ${this.frozen.size} of ${list.length} frozen - walk up to wake it` : '');
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep loaded while any incident or light is sleeping, so it can be handed back. */
  busy(): boolean { return this.frozen.size > 0 || this.lightFrozenCount > 0; }

  debug(): {
    active: boolean; visible: boolean; incidents: number; frozen: number; near: number;
    passes: number; freezes: number; wakes: number; freezeR: number; restoreR: number;
    nearestDist: number; lightsFrozen: number; lightFreezes: number; lightResumes: number;
    nearestLightIx: number; nearestLightIz: number; nearestLightDist: number; nearestLightFrozen: boolean;
  } {
    return {
      active: this.passes > 0 && (this.liveCount > 0 || this.lightFrozenCount > 0),
      visible: this.visible,
      incidents: this.liveCount,
      frozen: this.frozen.size,
      near: Math.max(0, this.liveCount - this.frozen.size),
      passes: this.passes,
      freezes: this.freezes,
      wakes: this.wakes,
      freezeR: TRAFFIC_FAR_FREEZE_R,
      restoreR: TRAFFIC_FAR_WAKE_R,
      nearestDist: this.nearestD2 === Infinity ? -1 : +Math.sqrt(this.nearestD2).toFixed(1),
      lightsFrozen: this.lightFrozenCount,
      lightFreezes: this.lightFreezes,
      lightResumes: this.lightResumes,
      nearestLightIx: this.nearestLightIx,
      nearestLightIz: this.nearestLightIz,
      nearestLightDist: this.nearestLightDist === Infinity ? -1 : Math.round(this.nearestLightDist),
      nearestLightFrozen: this.isLightFrozen(this.nearestLightIx, this.nearestLightIz),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.lightFrozen.fill(0); this.lightFrozenCount = 0; // hand every held light back to the live clock
    const o = this.owner();
    if (this.frozen.size) this.wakeAll(o ?? null);
    this.frozen.clear();
    this.cachedList = null;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).trafficIncidentSleep;
  }
}
