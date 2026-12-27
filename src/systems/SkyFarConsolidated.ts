import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Balloons } from '../world/Balloons';

/**
 * S1863 - one sky-far diet for balloons, blimps and cloud whales. The
 * five old *FarDiet files each picked their own far distance (320/270
 * or 350/300). AirShow and CloudCity are already covered by the
 * registered SkyConsolidated (after both owners), so their shells
 * only delegate debug() to it. The three kinds with no other owner
 * are decided here from ONE shared pair - freeze beyond 320 m from
 * the camera, restore within 270 m (50 m hysteresis) - by ONE 1 Hz
 * pass per kind. Never hidden within 40 m of camera, player or ride
 * (game.player.vehicle ?? game.flying), never while carrying the
 * player. Each kind keeps only its freeze mechanism; the decision
 * lives only here. Shells forward update()/busy()/dispose(), keep
 * debug(). Must run after the owners so holds overwrite fresh poses.
 */
export const SKY_FREEZE_R = 320;
export const SKY_RESTORE_R = 270; // 50 m hysteresis
export const SKY_GUARD_R = 40;
const FREEZE_R2 = SKY_FREEZE_R * SKY_FREEZE_R;
const RESTORE_R2 = SKY_RESTORE_R * SKY_RESTORE_R;
const GUARD_R2 = SKY_GUARD_R * SKY_GUARD_R;
const ABOARD_R2 = 30 * 30;
const PASS_DT = 1;
const BLEND_SECS = 1.5;

export type SkyKind = 'balloon' | 'blimp' | 'whale';

interface BlimpEntry { root: THREE.Object3D; nodes: THREE.Object3D[]; bannerMat: THREE.MeshBasicMaterial | null; navMat: THREE.PointsMaterial | null; bannerTex: THREE.Texture | null; frozen: boolean; seen: boolean; navOpacity: number; bannerR: number; bannerG: number; bannerB: number; }
interface WhaleEntry { whale: THREE.Mesh | null; people: THREE.InstancedMesh | null; rings: THREE.InstancedMesh | null; spout: THREE.Points | null; tether: THREE.Line | null; ringMat: THREE.MeshBasicMaterial | null; whaleMat: THREE.MeshStandardMaterial | null; frozen: boolean; restoring: boolean; seen: boolean; whaleMatrix: THREE.Matrix4; peopleMats: Float32Array; ringsMats: Float32Array; tetherPos: Float32Array; spoutPos: Float32Array; spoutLife: Float32Array; ringOpacity: number; emissiveIntensity: number; blendT: number; }
type InstKey = 'peopleMats' | 'ringsMats';

function dist2(x: number, y: number, z: number, p: THREE.Vector3): number { const dx = x - p.x, dy = y - p.y, dz = z - p.z; return dx * dx + dy * dy + dz * dz; }
function snapInst(mesh: THREE.InstancedMesh | null, key: InstKey, e: WhaleEntry): void { if (!mesh) return; if (e[key].length !== mesh.count * 16) e[key] = new Float32Array(mesh.count * 16); e[key].set(mesh.instanceMatrix.array as Float32Array); }
function holdInst(mesh: THREE.InstancedMesh | null, key: InstKey, e: WhaleEntry): void { if (!mesh || e[key].length !== mesh.count * 16) return; (mesh.instanceMatrix.array as Float32Array).set(e[key]); mesh.instanceMatrix.needsUpdate = true; }
function blendInst(mesh: THREE.InstancedMesh | null, key: InstKey, e: WhaleEntry, t: number): void { if (!mesh || e[key].length !== mesh.count * 16) return; const cur = mesh.instanceMatrix.array as Float32Array, snap = e[key]; for (let i = 0; i < cur.length; i++) cur[i] = snap[i] + (cur[i] - snap[i]) * t; mesh.instanceMatrix.needsUpdate = true; }

export class SkyFarConsolidated implements System {
  /** One shared instance per game: every shell forwards to the same one. */
  static shared(game: Game): SkyFarConsolidated {
    let s = (game as any).skyFarConsolidated as SkyFarConsolidated | undefined;
    if (!s) { s = new SkyFarConsolidated(game); (game as any).skyFarConsolidated = s; }
    return s;
  }
  /** Nearest live balloon (showreel follow subject). */
  readonly nearestBalloon = new THREE.Vector3();
  private disposed = false;
  private acc: Record<SkyKind, number> = { balloon: 0, blimp: 0, whale: 0 };
  private passes = 0; private freezes = 0; private restores = 0;
  private balloonFrozen = new Set<number>();
  private balloonCount = 0; private balloonVisible = false; private balloonCarrying = false;
  private nearestD2 = Infinity; private lastBalloons: Balloons | undefined; private tmp = new THREE.Vector3();
  private blimp: BlimpEntry | null = null; private cachedRoot: THREE.Object3D | null = null;
  private whale: WhaleEntry | null = null;
  private tmpMatrix = new THREE.Matrix4(); private unitScale = new THREE.Vector3(1, 1, 1);
  constructor(private game: Game) { /* singleton via shared() */ }

  /** Within 40 m of camera, player or ride: never freeze, release now. */
  private guarded(x: number, y: number, z: number): boolean {
    const ride = (this.game.player.vehicle ?? (this.game as any).flying) as { position?: THREE.Vector3 } | undefined;
    return dist2(x, y, z, this.game.gfx.camera.position) <= GUARD_R2 || dist2(x, y, z, this.game.player.position) <= GUARD_R2 || (!!ride?.position && dist2(x, y, z, ride.position) <= GUARD_R2);
  }
  private carryingBalloon(): boolean {
    const r = this.game.feature<{ isCarryingPlayer?: () => boolean; carryingPlayer?: boolean; debug?: () => { active?: boolean } }>('BalloonRides') ?? (this.game as any).balloonRides as { isCarryingPlayer?: () => boolean; carryingPlayer?: boolean; debug?: () => { active?: boolean } } | undefined;
    if (!r) return false;
    if (typeof r.isCarryingPlayer === 'function') return r.isCarryingPlayer();
    if (typeof r.carryingPlayer === 'boolean') return r.carryingPlayer;
    try { return r.debug?.().active === true; } catch { return false; }
  }
  private carryingBlimp(root: THREE.Object3D, src: unknown): boolean {
    const b = src as Record<string, unknown> | undefined;
    if (b?.carryingPlayer === true || b?.playerOnBoard === true || b?.aboard === true || b?.ridingPlayer === true) return true;
    try { const d = (src as { debug?: () => { carryingPlayer?: boolean; playerOnBoard?: boolean } }).debug?.(); if (d?.carryingPlayer === true || d?.playerOnBoard === true) return true; } catch { /* ignore */ }
    const p = this.game.player?.position;
    return !!p && dist2(root.position.x, root.position.y, root.position.z, p) <= ABOARD_R2;
  }

  private balloonSource(): Balloons | undefined {
    const b = this.game.feature<Balloons>('Balloons') ?? (this.game as any).balloons as Balloons | undefined;
    if (b && typeof b.count === 'number' && typeof b.setFrozen === 'function' && typeof b.positionAt === 'function') { this.lastBalloons = b; return b; }
    return undefined;
  }
  private unfreezeBalloons(b: Balloons | undefined): void { if (b) for (const i of this.balloonFrozen) b.setFrozen(i, false); this.balloonFrozen.clear(); }
  private balloonPass(): void {
    const balloons = this.balloonSource();
    if (!balloons || balloons.count <= 0) { this.balloonVisible = false; return; }
    this.balloonCount = balloons.count;
    this.balloonCarrying = this.carryingBalloon();
    if (this.balloonCarrying) { this.unfreezeBalloons(balloons); this.balloonVisible = balloons.live; return; }
    if (!balloons.live) { this.balloonVisible = false; return; } // owner-hidden: keep frozen set, skip scan
    const cam = this.game.gfx.camera.position;
    this.nearestD2 = Infinity;
    for (let i = 0; i < balloons.count; i++) {
      balloons.positionAt(i, this.tmp);
      const d2 = dist2(this.tmp.x, this.tmp.y, this.tmp.z, cam);
      if (d2 < this.nearestD2) { this.nearestD2 = d2; this.nearestBalloon.copy(this.tmp); }
      const guarded = this.guarded(this.tmp.x, this.tmp.y, this.tmp.z);
      if (this.balloonFrozen.has(i)) {
        if (guarded || d2 <= RESTORE_R2) { balloons.setFrozen(i, false); this.balloonFrozen.delete(i); this.restores++; }
      } else if (!guarded && d2 > FREEZE_R2) { balloons.setFrozen(i, true); this.balloonFrozen.add(i); this.freezes++; }
    }
    this.balloonVisible = true;
  }

  private findBlimpRoot(src: unknown): THREE.Object3D | null {
    const b = src as Record<string, unknown> | undefined;
    for (const prop of ['group', 'root', 'object', 'mesh'] as const) { const v = b?.[prop] as THREE.Object3D | undefined; if (v?.isObject3D) return v; }
    if (this.cachedRoot?.parent) return this.cachedRoot;
    const found = this.game.gfx.scene.getObjectByName('feed-blimp') as THREE.Object3D | undefined;
    this.cachedRoot = found ?? null;
    return found ?? null;
  }
  private blimpCollect(src: unknown): void {
    const root = this.findBlimpRoot(src);
    if (!root?.parent) return;
    if (!this.blimp) {
      const nodes: THREE.Object3D[] = [root];
      let bannerMat: THREE.MeshBasicMaterial | null = null, navMat: THREE.PointsMaterial | null = null, bannerTex: THREE.Texture | null = null;
      for (const c of root.children) {
        nodes.push(c);
        const m = (c as THREE.Mesh).material as THREE.Material | undefined;
        if (c.name === 'blimp-banner' && (m as THREE.MeshBasicMaterial)?.isMeshBasicMaterial) { bannerMat = m as THREE.MeshBasicMaterial; bannerTex = bannerMat.map ?? null; }
        else if (c.name === 'blimp-nav' && (m as THREE.PointsMaterial)?.isPointsMaterial) navMat = m as THREE.PointsMaterial;
      }
      this.blimp = { root, nodes, bannerMat, navMat, bannerTex, frozen: false, seen: false, navOpacity: 0, bannerR: 1, bannerG: 1, bannerB: 1 };
    }
    this.blimp.root = root; this.blimp.seen = true;
  }
  private static claimable(o: THREE.Object3D): boolean {
    if (!o.parent || !o.matrixAutoUpdate) return false;
    const u = o.userData as Record<string, unknown>;
    return u.bfdFrozen !== true && u.fss2Frozen !== true && u.sffFrozen !== true && u.frozen !== true;
  }
  private blimpFreeze(e: BlimpEntry): void {
    if (e.frozen || !SkyFarConsolidated.claimable(e.root)) return;
    if (e.navMat) e.navOpacity = e.navMat.opacity;
    if (e.bannerMat) { const c = e.bannerMat.color; e.bannerR = c.r; e.bannerG = c.g; e.bannerB = c.b; }
    for (const n of e.nodes) if (SkyFarConsolidated.claimable(n)) { n.updateMatrix(); n.matrixAutoUpdate = false; n.userData.bfdFrozen = true; }
    e.frozen = true; this.freezes++;
  }
  private blimpRestore(e: BlimpEntry): void {
    if (!e.frozen) return;
    for (const n of e.nodes) if (n.userData.bfdFrozen === true && n.parent) { n.matrixAutoUpdate = true; n.updateMatrix(); n.userData.bfdFrozen = false; }
    e.frozen = false; this.restores++;
  }
  private blimpHold(): void {
    const e = this.blimp; if (!e?.frozen) return;
    if (e.navMat) e.navMat.opacity = e.navOpacity;
    if (e.bannerMat) e.bannerMat.color.setRGB(e.bannerR, e.bannerG, e.bannerB);
    if (e.bannerTex) e.bannerTex.needsUpdate = false;
  }
  private blimpPass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    if (this.blimp) this.blimp.seen = false;
    const src = this.game.feature('Blimp') ?? (this.game as any).blimp;
    if (src) this.blimpCollect(src);
    const e = this.blimp; if (!e) return;
    if (!e.seen || !e.root.parent) { this.blimpRestore(e); this.blimp = null; this.cachedRoot = null; return; }
    if (this.carryingBlimp(e.root, src)) { if (e.frozen) this.blimpRestore(e); return; }
    const cam = this.game.gfx.camera.position;
    const d2 = dist2(e.root.position.x, e.root.position.y, e.root.position.z, cam);
    const guarded = this.guarded(e.root.position.x, e.root.position.y, e.root.position.z);
    if (e.frozen) { if (guarded || d2 <= RESTORE_R2) this.blimpRestore(e); }
    else if (d2 > FREEZE_R2 && e.root.visible && !guarded) this.blimpFreeze(e);
  }

  private byName(name: string): THREE.Object3D | null { const f = this.game.gfx?.scene?.getObjectByName(name) as THREE.Object3D | undefined; return f?.parent ? f : null; }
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
  private whalePos(src: unknown): THREE.Vector3 | null { const p = (src as { position?: THREE.Vector3 } | undefined)?.position; return p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z) ? p : (this.whale?.whale?.position ?? null); }
  private carryingWhale(src: unknown, pos: THREE.Vector3 | null): boolean {
    try { if ((src as { debug?: () => { riding?: boolean } }).debug?.().riding === true) return true; } catch { /* ignore */ }
    if (this.game.player?.frozen) return true;
    const p = this.game.player?.position;
    return !!p && !!pos && dist2(p.x, p.y, p.z, pos) <= GUARD_R2;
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
    const d2 = dist2(pos.x, pos.y, pos.z, cam);
    const guarded = this.guarded(pos.x, pos.y, pos.z);
    if (e.frozen || e.restoring) { if (guarded || d2 <= RESTORE_R2) { e.frozen = false; e.restoring = true; e.blendT = 0; } }
    else if (d2 > FREEZE_R2 && e.whale?.visible && !guarded) this.whaleFreeze(e);
  }
  private whaleHoldAll(dt: number): void {
    const e = this.whale; if (!e) return;
    if (e.restoring) { this.whaleBlend(e, dt); return; }
    if (!e.frozen) return;
    const src = this.game.feature('CloudWhale') ?? (this.game as any).cloudWhale;
    if (this.carryingWhale(src, this.whalePos(src))) { this.whaleRestore(e); return; }
    this.whaleHold(e);
  }

  update(dt: number): void { if (this.disposed || dt <= 0) return; this.updateKind('balloon', dt); this.updateKind('blimp', dt); this.updateKind('whale', dt); }
  updateKind(kind: SkyKind, dt: number): void {
    if (this.disposed || dt <= 0) return;
    if (kind === 'blimp') this.blimpHold();
    else if (kind === 'whale') this.whaleHoldAll(dt);
    this.acc[kind] += dt;
    if (this.acc[kind] < PASS_DT) return;
    this.acc[kind] = 0;
    this.passes++;
    if (kind === 'balloon') this.balloonPass(); else if (kind === 'blimp') this.blimpPass(); else this.whalePass();
  }
  busy(kind?: SkyKind): boolean {
    if ((!kind || kind === 'balloon') && this.balloonFrozen.size > 0) return true;
    if ((!kind || kind === 'blimp') && this.blimp?.frozen) return true;
    if ((!kind || kind === 'whale') && (this.whale?.frozen || this.whale?.restoring)) return true;
    return false;
  }
  /** Unfreeze only this kind (shell dispose): the shared singleton lives on. */
  restoreKind(kind: SkyKind): void {
    if (kind === 'balloon') this.unfreezeBalloons(this.lastBalloons ?? this.balloonSource());
    else if (kind === 'blimp') { if (this.blimp) { this.blimpRestore(this.blimp); this.blimp = null; this.cachedRoot = null; } }
    else if (this.whale) { this.whaleRestore(this.whale); this.whale = null; }
  }
  debug() {
    return {
      active: this.passes > 0 && (this.balloonCount > 0 || this.blimp !== null || this.whale !== null),
      visible: this.balloonVisible || !!this.blimp?.root.visible || !!this.whale?.whale?.visible,
      balloons: this.balloonCount, frozenBalloons: this.balloonFrozen.size, nearBalloons: Math.max(0, this.balloonCount - this.balloonFrozen.size),
      blimps: this.blimp ? 1 : 0, frozenBlimps: this.blimp?.frozen ? 1 : 0,
      whales: this.whale ? 1 : 0, frozenWhales: (this.whale?.frozen || this.whale?.restoring) ? 1 : 0,
      frozen: this.balloonFrozen.size + (this.blimp?.frozen ? 1 : 0) + (this.whale?.frozen || this.whale?.restoring ? 1 : 0),
      passes: this.passes, freezes: this.freezes, restores: this.restores,
      freezeR: SKY_FREEZE_R, restoreR: SKY_RESTORE_R, guardR: SKY_GUARD_R, playerCarrying: this.balloonCarrying,
      nearestDist: this.nearestD2 === Infinity ? -1 : +Math.sqrt(this.nearestD2).toFixed(1),
    };
  }
  dispose(): void {
    this.disposed = true;
    this.unfreezeBalloons(this.lastBalloons);
    if (this.blimp) this.blimpRestore(this.blimp);
    if (this.whale) this.whaleRestore(this.whale);
    this.blimp = null; this.whale = null; this.lastBalloons = undefined;
    if ((this.game as any).skyFarConsolidated === this) delete (this.game as any).skyFarConsolidated;
  }
}
