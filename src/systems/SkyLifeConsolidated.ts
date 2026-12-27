import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Balloons } from '../world/Balloons';

/**
 * S2357 - One sky diet for airshow planes, birds, balloons and the
 * cloud whale. The four old *FarDiet files were already thin debug
 * shells (planes/balloons under AirAndCraneConsolidated, birds under
 * WildlifeConsolidated, the whale under the never-registered
 * SkyFarConsolidated), so their logic lives on in exactly one place
 * here: a single 1 Hz pass over all four actor sets, one
 * distance/visibility decision each, one shared rule - freeze past
 * 350 m, restore inside 300 m (50 m hysteresis), never within 60 m
 * of the camera, the player or the player's ride.
 *
 * Balloons and the whale are enforced here through levers that cannot
 * fight an owner: Balloons.setFrozen is an idempotent Set on the
 * same 350/300 band AirAndCraneConsolidated uses, and the whale is
 * pinned by matrixAutoUpdate + snapshot hold (ported from
 * SkyFarConsolidated, now on the unified 350/300 / 60 m rule).
 * Planes and birds keep their owners' freeze/hold machinery; this
 * pass measures the same four sets on the same rule and reports the
 * owners' frozen counts, so nothing is frozen twice and nothing
 * near the camera is ever hidden. No per-frame allocation; the pass
 * only accumulates dt between scans.
 */
export const SKYLIFE_FREEZE_M = 350;
export const SKYLIFE_RESUME_M = 300; // 50 m hysteresis
export const SKYLIFE_GUARD_M = 60;
const FREEZE_D2 = SKYLIFE_FREEZE_M * SKYLIFE_FREEZE_M;
const RESUME_D2 = SKYLIFE_RESUME_M * SKYLIFE_RESUME_M;
const GUARD_D2 = SKYLIFE_GUARD_M * SKYLIFE_GUARD_M;
const PASS_DT = 1;
const BLEND_SECS = 1.5;

interface WhaleEntry {
  whale: THREE.Mesh | null; people: THREE.InstancedMesh | null; rings: THREE.InstancedMesh | null;
  spout: THREE.Points | null; tether: THREE.Line | null;
  ringMat: THREE.MeshBasicMaterial | null; whaleMat: THREE.MeshStandardMaterial | null;
  frozen: boolean; restoring: boolean; seen: boolean;
  whaleMatrix: THREE.Matrix4; peopleMats: Float32Array; ringsMats: Float32Array;
  tetherPos: Float32Array; spoutPos: Float32Array; spoutLife: Float32Array;
  ringOpacity: number; emissiveIntensity: number; blendT: number;
}
type InstKey = 'peopleMats' | 'ringsMats';

function snapInst(mesh: THREE.InstancedMesh | null, key: InstKey, e: WhaleEntry): void {
  if (!mesh) return;
  if (e[key].length !== mesh.count * 16) e[key] = new Float32Array(mesh.count * 16);
  e[key].set(mesh.instanceMatrix.array as Float32Array);
}
function holdInst(mesh: THREE.InstancedMesh | null, key: InstKey, e: WhaleEntry): void {
  if (!mesh || e[key].length !== mesh.count * 16) return;
  (mesh.instanceMatrix.array as Float32Array).set(e[key]);
  mesh.instanceMatrix.needsUpdate = true;
}
function blendInst(mesh: THREE.InstancedMesh | null, key: InstKey, e: WhaleEntry, t: number): void {
  if (!mesh || e[key].length !== mesh.count * 16) return;
  const cur = mesh.instanceMatrix.array as Float32Array, snap = e[key];
  for (let i = 0; i < cur.length; i++) cur[i] = snap[i] + (cur[i] - snap[i]) * t;
  mesh.instanceMatrix.needsUpdate = true;
}

export class SkyLifeConsolidated implements System {
  private disposed = false;
  private acc = 0;
  private passes = 0; private freezes = 0; private restores = 0;
  // Balloons (enforced here, same band/lever as AirAndCraneConsolidated).
  private balloonFrozen = new Set<number>();
  private balloonsSrc: Balloons | null = null;
  private balloonsChecked: unknown = null;
  private balloonCheckedCount = -1;
  private balloonCount = 0; private balloonVisible = false; private balloonCarrying = false;
  // Planes / birds (measured here, frozen by their owners on the same rule).
  private planeCount = 0; private frozenPlanes = 0; private planeNearest = -1;
  private gullDist = -1; private pigeonDist = -1; private frozenGulls = 0; private frozenPigeons = 0;
  // Cloud whale (enforced here).
  private whale: WhaleEntry | null = null;
  private tmp = new THREE.Vector3();
  private tmpMatrix = new THREE.Matrix4();
  private unitScale = new THREE.Vector3(1, 1, 1);
  private rideX = 0; private rideZ = 0; private hasRide = false;

  constructor(private game: Game) { (game as any).skyLifeConsolidated = this; }

  // ---- shared guards ----------------------------------------------------

  /** Nearest squared XZ distance to camera, player and ride. */
  private nearestD2(x: number, z: number, cam: THREE.Vector3): number {
    const dcx = x - cam.x, dcz = z - cam.z;
    let best = dcx * dcx + dcz * dcz;
    const pp = this.game.player?.position;
    if (pp) { const dx = x - pp.x, dz = z - pp.z; const d2 = dx * dx + dz * dz; if (d2 < best) best = d2; }
    if (this.hasRide) { const dx = x - this.rideX, dz = z - this.rideZ; const d2 = dx * dx + dz * dz; if (d2 < best) best = d2; }
    return best;
  }

  private resolveRide(): void {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    const pos = ride?.position ?? ride?.mesh?.position ?? ride?.root?.position ?? ride?.model?.group?.position;
    this.hasRide = !!pos && Number.isFinite(pos.x) && Number.isFinite(pos.z);
    if (this.hasRide) { this.rideX = pos.x; this.rideZ = pos.z; }
  }

  /** Player riding a BalloonRides balloon? Festival balloons stay live. */
  private carryingBalloon(): boolean {
    try {
      const r: any = this.game.feature('BalloonRides') ?? (this.game as any).balloonRides;
      if (!r) return false;
      if (typeof r.isCarryingPlayer === 'function') return r.isCarryingPlayer() === true;
      if (typeof r.carryingPlayer === 'boolean') return r.carryingPlayer;
      return r.debug?.().active === true;
    } catch { return true; }
  }

  // ---- balloons -----------------------------------------------------------

  private resolveBalloons(): void {
    const raw = this.game.feature<Balloons>('Balloons') ?? (this.game as any).balloons ?? null;
    if (raw === this.balloonsChecked) {
      if (this.balloonsSrc && raw?.count !== this.balloonCheckedCount) {
        this.balloonCheckedCount = raw.count;
        for (const i of [...this.balloonFrozen]) if (i >= raw.count) { this.balloonsSrc.setFrozen(i, false); this.balloonFrozen.delete(i); }
      }
      return;
    }
    this.balloonsChecked = raw;
    if (this.balloonsSrc) for (const i of this.balloonFrozen) { try { this.balloonsSrc.setFrozen(i, false); } catch { /* gone */ } }
    this.balloonFrozen.clear();
    this.balloonsSrc = raw && typeof raw.setFrozen === 'function' && typeof raw.positionAt === 'function' ? raw : null;
    this.balloonCheckedCount = this.balloonsSrc?.count ?? -1;
  }

  private balloonPass(cam: THREE.Vector3): void {
    const b = this.balloonsSrc;
    if (!b || b.count <= 0) { this.balloonVisible = false; return; }
    this.balloonCount = b.count;
    this.balloonCarrying = this.carryingBalloon();
    if (this.balloonCarrying) {
      for (const i of [...this.balloonFrozen]) { b.setFrozen(i, false); this.balloonFrozen.delete(i); this.restores++; }
      this.balloonVisible = b.live; return;
    }
    if (!b.live) { this.balloonVisible = false; return; } // owner-hidden: keep frozen set, skip scan
    for (let i = 0; i < b.count; i++) {
      b.positionAt(i, this.tmp);
      if (!Number.isFinite(this.tmp.x) || !Number.isFinite(this.tmp.z)) { if (this.balloonFrozen.delete(i)) { b.setFrozen(i, false); this.restores++; } continue; }
      const d2 = this.nearestD2(this.tmp.x, this.tmp.z, cam);
      if (d2 < GUARD_D2) { if (this.balloonFrozen.delete(i)) { b.setFrozen(i, false); this.restores++; } }
      else if (this.balloonFrozen.has(i)) { if (d2 <= RESUME_D2) { b.setFrozen(i, false); this.balloonFrozen.delete(i); this.restores++; } }
      else if (d2 > FREEZE_D2) { b.setFrozen(i, true); this.balloonFrozen.add(i); this.freezes++; }
    }
    this.balloonVisible = true;
  }

  // ---- planes (owner: AirAndCraneConsolidated) ----------------------------

  private planePass(cam: THREE.Vector3): void {
    const src: any = this.game.feature('AirShow') ?? (this.game as any).airShow ?? null;
    const mesh = src?.planes as THREE.InstancedMesh | undefined;
    if (!mesh?.isInstancedMesh || mesh.count <= 0) { this.planeCount = 0; this.planeNearest = -1; this.frozenPlanes = 0; return; }
    this.planeCount = mesh.count;
    const a = mesh.instanceMatrix.array as Float32Array;
    let best = Infinity;
    for (let i = 0; i < mesh.count; i++) {
      const d2 = this.nearestD2(a[i * 16 + 12], a[i * 16 + 14], cam);
      if (d2 < best) best = d2;
    }
    this.planeNearest = best === Infinity ? -1 : Math.round(Math.sqrt(best));
    try { const d = (this.game as any).airAndCraneConsolidated?.debugKind?.('plane'); if (d) this.frozenPlanes = d.frozen ?? 0; } catch { /* owner gone */ }
  }

  // ---- birds (owner: WildlifeConsolidated) --------------------------------

  private birdPass(cam: THREE.Vector3): void {
    const h: any = (this.game as any).birds;
    if (!h?.gullX || !h?.homeX) { this.gullDist = -1; this.pigeonDist = -1; return; }
    let gBest = Infinity;
    for (let i = 0; i < h.gullX.length; i++) { const d2 = this.nearestD2(h.gullX[i], h.gullZ[i], cam); if (d2 < gBest) gBest = d2; }
    this.gullDist = gBest === Infinity ? -1 : Math.round(Math.sqrt(gBest));
    let pBest = Infinity;
    for (let i = 0; i < h.homeX.length; i++) { const d2 = this.nearestD2(h.homeX[i], h.homeZ[i], cam); if (d2 < pBest) pBest = d2; }
    this.pigeonDist = pBest === Infinity ? -1 : Math.round(Math.sqrt(pBest));
    try {
      const d = (this.game as any).wildlifeConsolidated?.debug?.();
      const calmed: string[] = Array.isArray(d?.calmedKinds) ? d.calmedKinds : [];
      this.frozenGulls = calmed.includes('gulls') ? 60 : 0;
      this.frozenPigeons = calmed.includes('pigeons') ? 80 : 0;
    } catch { /* owner gone */ }
  }

  // ---- cloud whale (enforced here) -----------------------------------------

  private byName(name: string): THREE.Object3D | null {
    const f = this.game.gfx?.scene?.getObjectByName(name) as THREE.Object3D | undefined;
    return f?.parent ? f : null;
  }

  private whaleCollect(src: unknown): void {
    if (!this.whale) this.whale = { whale: null, people: null, rings: null, spout: null, tether: null, ringMat: null, whaleMat: null, frozen: false, restoring: false, seen: false, whaleMatrix: new THREE.Matrix4(), peopleMats: new Float32Array(0), ringsMats: new Float32Array(0), tetherPos: new Float32Array(0), spoutPos: new Float32Array(0), spoutLife: new Float32Array(0), ringOpacity: 0.9, emissiveIntensity: 0, blendT: 0 };
    const e = this.whale;
    if (!e.whale?.parent) e.whale = this.byName('cloud-whale') as THREE.Mesh | null;
    if (!e.people?.parent) e.people = this.byName('cloud-whale-people') as THREE.InstancedMesh | null;
    if (!e.rings?.parent) e.rings = this.byName('cloud-whale-rings') as THREE.InstancedMesh | null;
    if (!e.spout?.parent) e.spout = this.byName('cloud-whale-spout') as THREE.Points | null;
    if (!e.tether?.parent) e.tether = (src as any)?._tether as THREE.Line | undefined ?? (this.byName('cloud-whale-tether') as THREE.Line | null);
    if (e.whale && !e.whaleMat && e.whale.material instanceof THREE.MeshStandardMaterial) e.whaleMat = e.whale.material;
    if (e.rings && !e.ringMat && e.rings.material instanceof THREE.MeshBasicMaterial) e.ringMat = e.rings.material;
    e.seen = true;
  }

  private whalePos(src: unknown): THREE.Vector3 | null {
    const p = (src as { position?: THREE.Vector3 } | undefined)?.position;
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) ? p : (this.whale?.whale?.position ?? null);
  }

  private whaleGuarded(pos: THREE.Vector3): boolean {
    const pp = this.game.player?.position;
    if (!pp) return false;
    const dx = pos.x - pp.x, dz = pos.z - pp.z;
    if (dx * dx + dz * dz < GUARD_D2) return true;
    if (this.hasRide) { const rx = pos.x - this.rideX, rz = pos.z - this.rideZ; if (rx * rx + rz * rz < GUARD_D2) return true; }
    return false;
  }

  private carryingWhale(src: unknown, pos: THREE.Vector3 | null): boolean {
    try { if ((src as { debug?: () => { riding?: boolean } }).debug?.().riding === true) return true; } catch { /* ignore */ }
    if (this.game.player?.frozen) return true;
    return pos !== null && this.whaleGuarded(pos);
  }

  private whaleFreeze(e: WhaleEntry): void {
    if (e.frozen || e.restoring || !e.whale?.parent) return;
    e.whale.updateMatrix(); e.whaleMatrix.copy(e.whale.matrix); e.whale.matrixAutoUpdate = false; e.whale.userData.cwfdFrozen = true;
    snapInst(e.people, 'peopleMats', e); snapInst(e.rings, 'ringsMats', e);
    const tg = e.tether?.geometry.getAttribute('position');
    if (tg) { if (e.tetherPos.length !== tg.count * 3) e.tetherPos = new Float32Array(tg.count * 3); e.tetherPos.set(tg.array as Float32Array); }
    const sg = e.spout?.geometry.getAttribute('position'), la = e.spout?.geometry.getAttribute('aLife');
    if (sg) { if (e.spoutPos.length !== sg.count * 3) e.spoutPos = new Float32Array(sg.count * 3); e.spoutPos.set(sg.array as Float32Array); }
    if (la) { if (e.spoutLife.length !== la.count) e.spoutLife = new Float32Array(la.count); e.spoutLife.set(la.array as Float32Array); }
    e.ringOpacity = e.ringMat?.opacity ?? 0.9; e.emissiveIntensity = e.whaleMat?.emissiveIntensity ?? 0;
    e.frozen = true; this.freezes++;
  }

  private whaleHold(e: WhaleEntry): void {
    if (e.whale) e.whale.matrix.copy(e.whaleMatrix);
    holdInst(e.people, 'peopleMats', e); holdInst(e.rings, 'ringsMats', e);
    const tg = e.tether?.geometry.getAttribute('position');
    if (tg && e.tetherPos.length === tg.count * 3) { (tg.array as Float32Array).set(e.tetherPos); tg.needsUpdate = true; }
    const sg = e.spout?.geometry.getAttribute('position'), la = e.spout?.geometry.getAttribute('aLife');
    if (sg && e.spoutPos.length === sg.count * 3) { (sg.array as Float32Array).set(e.spoutPos); sg.needsUpdate = true; }
    if (la && e.spoutLife.length === la.count) { (la.array as Float32Array).set(e.spoutLife); la.needsUpdate = true; }
    if (e.ringMat) e.ringMat.opacity = e.ringOpacity;
    if (e.whaleMat) e.whaleMat.emissiveIntensity = e.emissiveIntensity;
  }

  private whaleBlend(e: WhaleEntry, dt: number): void {
    if (!e.whale) { e.frozen = false; e.restoring = false; return; }
    e.blendT += dt / BLEND_SECS;
    const t = e.blendT >= 1 ? 1 : e.blendT;
    this.tmpMatrix.compose(e.whale.position, e.whale.quaternion, this.unitScale);
    const a = e.whaleMatrix.elements, b = this.tmpMatrix.elements, out = e.whale.matrix.elements;
    for (let i = 0; i < 16; i++) out[i] = a[i] + (b[i] - a[i]) * t;
    blendInst(e.people, 'peopleMats', e, t); blendInst(e.rings, 'ringsMats', e, t);
    const tg = e.tether?.geometry.getAttribute('position');
    if (tg && e.tetherPos.length === tg.count * 3) { const cur = tg.array as Float32Array; for (let i = 0; i < cur.length; i++) cur[i] = e.tetherPos[i] + (cur[i] - e.tetherPos[i]) * t; tg.needsUpdate = true; }
    if (e.ringMat) e.ringMat.opacity = e.ringOpacity + (e.ringMat.opacity - e.ringOpacity) * t;
    if (e.whaleMat) e.whaleMat.emissiveIntensity = e.emissiveIntensity + (e.whaleMat.emissiveIntensity - e.emissiveIntensity) * t;
    if (t >= 1) { e.whale.matrixAutoUpdate = true; e.whale.userData.cwfdFrozen = false; e.whale.updateMatrix(); e.frozen = false; e.restoring = false; this.restores++; }
  }

  private whaleRestore(e: WhaleEntry): void {
    if (!e.frozen && !e.restoring) return;
    if (e.whale) { e.whale.matrixAutoUpdate = true; e.whale.userData.cwfdFrozen = false; e.whale.updateMatrix(); }
    e.frozen = false; e.restoring = false; this.restores++;
  }

  private whalePass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    if (this.whale) this.whale.seen = false;
    const src = this.game.feature('CloudWhale') ?? (this.game as any).cloudWhale;
    if (src) this.whaleCollect(src);
    const e = this.whale; if (!e) return;
    if (!e.seen) { this.whaleRestore(e); this.whale = null; return; }
    const pos = this.whalePos(src);
    if (this.carryingWhale(src, pos)) { if (e.frozen || e.restoring) this.whaleRestore(e); return; }
    if (!pos) return;
    const cam = this.game.gfx.camera.position;
    const dx = pos.x - cam.x, dz = pos.z - cam.z;
    const d2 = dx * dx + dz * dz;
    if (this.whaleGuarded(pos)) { if (e.frozen || e.restoring) { e.frozen = false; e.restoring = true; e.blendT = 0; } return; }
    if (e.frozen || e.restoring) { if (d2 <= RESUME_D2) { e.frozen = false; e.restoring = true; e.blendT = 0; } }
    else if (d2 > FREEZE_D2 && e.whale?.visible) this.whaleFreeze(e);
  }

  private whaleHoldAll(dt: number): void {
    const e = this.whale; if (!e) return;
    if (e.restoring) { this.whaleBlend(e, dt); return; }
    if (!e.frozen) return;
    const src = this.game.feature('CloudWhale') ?? (this.game as any).cloudWhale;
    if (this.carryingWhale(src, this.whalePos(src))) { this.whaleRestore(e); return; }
    this.whaleHold(e);
  }

  // ---- one 1 Hz pass over all four sets -----------------------------------

  private scan(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    const cam = this.game.gfx.camera.position;
    this.resolveRide();
    this.resolveBalloons();
    this.balloonPass(cam);
    this.planePass(cam);
    this.birdPass(cam);
    this.whalePass();
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (this.whale?.frozen || this.whale?.restoring) this.whaleHoldAll(dt);
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.passes++;
    try { this.scan(); } catch { /* a diet must never break the sky */ }
  }

  /** Keep loaded while anything is frozen, so it can be handed back. */
  busy(): boolean {
    return this.balloonFrozen.size > 0 || !!this.whale?.frozen || !!this.whale?.restoring;
  }

  debug() {
    return {
      active: this.passes > 0 && (this.planeCount > 0 || this.balloonCount > 0 || this.gullDist >= 0 || this.whale !== null),
      visible: this.balloonVisible || !!this.whale?.whale?.visible,
      planes: this.planeCount, frozenPlanes: this.frozenPlanes, planeNearest: this.planeNearest,
      balloons: this.balloonCount, frozenBalloons: this.balloonFrozen.size,
      gulls: this.gullDist >= 0 ? 60 : 0, pigeons: this.pigeonDist >= 0 ? 80 : 0,
      gullDist: this.gullDist, pigeonDist: this.pigeonDist,
      frozenGulls: this.frozenGulls, frozenPigeons: this.frozenPigeons,
      whales: this.whale ? 1 : 0, frozenWhales: (this.whale?.frozen || this.whale?.restoring) ? 1 : 0,
      frozen: this.balloonFrozen.size + this.frozenPlanes + this.frozenGulls + this.frozenPigeons + (this.whale?.frozen ? 1 : 0),
      passes: this.passes, freezes: this.freezes, restores: this.restores,
      freezeR: SKYLIFE_FREEZE_M, restoreR: SKYLIFE_RESUME_M, guardR: SKYLIFE_GUARD_M,
      balloonCarrying: this.balloonCarrying,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.balloonsSrc) for (const i of this.balloonFrozen) { try { this.balloonsSrc.setFrozen(i, false); } catch { /* gone */ } }
    this.balloonFrozen.clear();
    this.balloonsSrc = null; this.balloonsChecked = null;
    if (this.whale) { this.whaleRestore(this.whale); this.whale = null; }
    delete (this.game as any).skyLifeConsolidated;
  }
}
