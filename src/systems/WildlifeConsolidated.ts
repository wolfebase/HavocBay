import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
// S1706 + S2393: one wildlife diet. Generic entries (cats, birds, pigeons,
// seals, beavers) calmed past 350 m / resumed within 300 m, never within
// 60 m of camera/player/ride or while debug() flags a befriended/fed animal.
// Merged specials (VolcanoFarDiet, SeaMonsterFarDiet, PenguinWaddleSleep,
// now deleted) share the same 350/300 + 60 m rule: volcano snapshot hold
// (never while climbing/collecting), sea monster nextAt delay + phaseT/
// inkAcc pin, penguins per-index setFrozen (befriended/lost chick exempt).
const FREEZE_M = 350, RESTORE_M = 300, GUARD_M = 60, PASS_S = 1;
const FREEZE_D2 = FREEZE_M * FREEZE_M, RESUME_D2 = RESTORE_M * RESTORE_M;
const VOLC_X = 2100, VOLC_Z = 450, SQ_X = 320, SQ_Z = 780, RING_DIST = 450;
const MAX_PENGUINS = 30, PENGUIN_CX = 287, PENGUIN_CZ = 540, SIGN_X = 279, SIGN_Z = 533;
interface Anchor { x: number; z: number; }
interface KindDef {
  kind: string;
  name: string;
  prop: string;
  anchors: Anchor[];
  fields: string[];
  busyFlags: string[];
  liveAnchor?: boolean;
}
const A = (x: number, z: number): Anchor => ({ x, z });
const DEFS: KindDef[] = [
  { kind: 'cats', name: 'Cats', prop: 'cats', anchors: [A(-41, -41), A(262, 410), A(-369, 41), A(123, 123), A(41, 41), A(205, 369), A(-432, 1862), A(1006, -420)], fields: ['mesh', 'collars', 'props'], busyFlags: ['following', 'befriended'] },
  { kind: 'gulls', name: 'Birds', prop: 'birds', anchors: [A(262, 620)], fields: ['gulls'], busyFlags: ['feeding', 'fed', 'busy', 'attended'], liveAnchor: true },
  { kind: 'pigeons', name: 'Birds', prop: 'birds', anchors: [A(12, 12), A(70, -70), A(-70, 70), A(-94, -94), A(176, 152), A(-176, 176)], fields: ['pigeons'], busyFlags: ['feeding', 'fed', 'busy', 'attended'] },
  { kind: 'seals', name: 'Seals', prop: 'seals', anchors: [A(450, 725)], fields: ['mesh', 'kit', 'rings'], busyFlags: ['fed'] },
  { kind: 'beavers', name: 'Beavers', prop: 'beavers', anchors: [A(905, -672), A(970, -648), A(935, -650), A(940, -690)], fields: ['mesh', 'people', 'kit'], busyFlags: ['fed'] },
];
interface Entry { def: KindDef; sys: Record<string, any>; meshes: THREE.Object3D[]; wasVisible: boolean[]; calmed: boolean; dist: number; }
interface Owner { sys: Record<string, any>; wrapped: boolean; origUpdate: ((dt: number) => void) | undefined; wrapper: ((dt: number) => void) | undefined; frozenAll: boolean; }
interface VolcanoState { group?: THREE.Object3D; motes?: THREE.Points; motePos?: Float32Array; moteAge?: Float32Array; lavaMat?: { color?: THREE.Color }; eruptLeft?: number; eruptIn?: number; mode?: string; }
interface PenguinHost { setFrozen?: (i: number, frozen: boolean) => void; clearFrozen?: () => void; readPositions?: (xs: Float32Array, zs: Float32Array) => void; penguinCount?: () => number; debug?: () => { active: boolean; visible: boolean; befriended: number; lostChick: boolean }; }
const _cam = new THREE.Vector3();
const _ride = new THREE.Vector3();
const _player = new THREE.Vector3();
let _rideOk = false;
let _playerOk = false;
export class WildlifeConsolidated implements System {
  private acc = PASS_S;
  private entries: Entry[] = []; private owners: Owner[] = [];
  private calmed = 0; private passes = 0; private freezes = 0; private restores = 0;
  private disposed = false; private group = new THREE.Group();
  private seaRingVisible = false; // the sea monster's place is within RING_DIST of the camera
  private volcano: VolcanoState | null = null; private volcFrozen = false;
  private volcFreezes = 0; private volcRestores = 0;
  private volcFrozenPos: Float32Array | null = null; private volcFrozenAge: Float32Array | null = null;
  private volcFrozenLavaHex = 0xff5500; private volcFrozenEruptLeft = 0; private volcFrozenEruptIn = 360;
  private volcCamDist = -1; private volcPlayerDist = -1; private volcMode = 'none';
  private monster: any = null; private seaFrozen = false;
  private seaFrozenKind: 'live' | 'hidden' | null = null; private seaFrozenPhase = '';
  private seaFrozenPhaseT = 0; private seaFrozenInkAcc = 0; private seaFrozenAt = 0;
  private seaHidMantle = false; private seaHidTents = false;
  private seaMantleWasVisible = false; private seaTentsWasVisible = false;
  private seaCamDist = 0; private seaPlayerDist = 0; private seaPhase = 'hidden';
  private penguinXs = new Float32Array(MAX_PENGUINS); private penguinZs = new Float32Array(MAX_PENGUINS);
  private penguinFrozen = new Uint8Array(MAX_PENGUINS); private penguinFrozenCount = 0;
  private penguinTotal = 0; private penguinFreezes = 0; private penguinResumes = 0;
  private penguinNearestCam = Infinity; private penguinNearestPlayer = Infinity;
  private penguinVisible = false; private penguinActive = false; private wakeToastCd = 0;
  private blip: Blip = { x: PENGUIN_CX, z: PENGUIN_CZ, color: '#9fd8ff', size: 8 };
  constructor(private game: Game) {
    (game as any).wildlifeConsolidated = this;
    this.group.name = 'wildlife-consolidated';
    this.game.gfx.scene.add(this.group);
    // no marker rings: a violet ring 60 m across lay on the bay and a blue one on the beach, for nothing a player can do
  }
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.restoreVolcano();
    this.resumeSea();
    this.unfreezePenguins();
    for (const e of this.entries) this.unhide(e);
    for (const o of this.owners) this.unwrap(o);
    this.entries.length = 0;
    this.owners.length = 0;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).wildlifeConsolidated;
  }
  // ---- binding (generic entries) -----------------------------------------
  private resolve(def: KindDef): Record<string, any> | undefined {
    const byName = this.game.feature<Record<string, any>>(def.name);
    if (byName && typeof byName.update === 'function') return byName;
    const byProp = (this.game as any)[def.prop];
    return byProp && typeof byProp.update === 'function' ? byProp : undefined;
  }
  private collectMeshes(sys: Record<string, any>, fields: string[]): THREE.Object3D[] {
    const out: THREE.Object3D[] = [];
    for (const f of fields) {
      const o = sys[f];
      if (o && typeof o === 'object' && 'visible' in o && 'isMesh' in o) out.push(o as THREE.Object3D);
    }
    return out;
  }
  private wrap(o: Owner) {
    const sys = o.sys;
    if (o.wrapped || typeof sys.update !== 'function') return;
    const orig = sys.update.bind(sys);
    o.origUpdate = orig;
    o.wrapped = true;
    o.wrapper = (dt: number) => { if (!this.disposed && !o.frozenAll) orig(dt); };
    sys.update = o.wrapper;
  }
  private unwrap(o: Owner) {
    if (!o.wrapped) return;
    o.wrapped = false;
    if (o.wrapper && o.sys.update === o.wrapper && o.origUpdate) o.sys.update = o.origUpdate;
    o.origUpdate = undefined;
    o.wrapper = undefined;
  }
  private unhide(e: Entry) {
    if (!e.calmed) return;
    e.calmed = false;
    for (let i = 0; i < e.meshes.length; i++) e.meshes[i].visible = e.wasVisible[i] ?? false;
    e.wasVisible = [];
  }
  private bind() {
    const kept: Entry[] = [];
    const live: Record<string, any>[] = [];
    for (const def of DEFS) {
      const sys = this.resolve(def);
      if (!sys) continue;
      live.push(sys);
      const prev = this.entries.find((e) => e.def === def && e.sys === sys);
      if (prev) { kept.push(prev); continue; }
      const stale = this.entries.find((e) => e.def === def);
      if (stale) this.unhide(stale);
      kept.push({ def, sys, meshes: this.collectMeshes(sys, def.fields), wasVisible: [], calmed: false, dist: Infinity });
    }
    for (const e of this.entries) if (!kept.includes(e)) this.unhide(e);
    this.entries = kept;
    for (const sys of live) {
      let o = this.owners.find((x) => x.sys === sys);
      if (!o) {
        o = { sys, wrapped: false, origUpdate: undefined, wrapper: undefined, frozenAll: false };
        this.owners.push(o);
      }
      this.wrap(o);
    }
    for (let i = this.owners.length - 1; i >= 0; i--) {
      if (!live.includes(this.owners[i].sys)) {
        this.unwrap(this.owners[i]);
        this.owners.splice(i, 1);
      }
    }
  }
  // ---- guards -------------------------------------------------------------
  private isBusy(e: Entry): boolean {
    if (!e.def.busyFlags.length || typeof e.sys.debug !== 'function') return false;
    try {
      const d = e.sys.debug();
      if (!d) return false;
      for (const f of e.def.busyFlags) if (d[f] === true) return true;
    } catch { /* a debug() hiccup must never calm anything */ }
    return false;
  }
  private ridePos(): boolean {
    const ride: any = this.game.player?.vehicle ?? (this.game as any).flying ?? null;
    if (!ride) return false;
    const p = ride.position ?? ride.mesh?.position ?? ride.root?.position
      ?? ride.model?.group?.position ?? ride.group?.position ?? null;
    if (!p || typeof p.x !== 'number' || typeof p.z !== 'number') return false;
    _ride.set(p.x, p.y ?? 0, p.z);
    return true;
  }
  /** Squared distance from one XZ point to the nearest of camera/ride/player. */
  private nearestD2To(x: number, z: number): number {
    let d2 = (_cam.x - x) * (_cam.x - x) + (_cam.z - z) * (_cam.z - z);
    if (_rideOk) { const r2 = (_ride.x - x) * (_ride.x - x) + (_ride.z - z) * (_ride.z - z); if (r2 < d2) d2 = r2; }
    if (_playerOk) { const p2 = (_player.x - x) * (_player.x - x) + (_player.z - z) * (_player.z - z); if (p2 < d2) d2 = p2; }
    return d2;
  }
  private nearestD2(e: Entry): number {
    let best = Infinity;
    const pos = e.def.liveAnchor ? e.sys.position : undefined;
    if (pos && typeof pos.x === 'number' && typeof pos.z === 'number') best = this.nearestD2To(pos.x, pos.z);
    else for (const a of e.def.anchors) { const d2 = this.nearestD2To(a.x, a.z); if (d2 < best) best = d2; }
    return best;
  }
  // ---- volcano -------------------------------------------------------------
  private findVolcano(): VolcanoState | null {
    const v = (this.game.feature('Volcano') ?? (this.game as any).volcano) as VolcanoState | undefined;
    return v ?? null;
  }
  private restoreVolcano(): void {
    if (!this.volcFrozen) return;
    this.volcFrozen = false;
    this.volcFrozenPos = null;
    this.volcFrozenAge = null;
    this.volcRestores++;
  }
  private freezeVolcano(v: VolcanoState): void {
    if (!v.motePos || !v.moteAge || !v.lavaMat?.color) return;
    this.volcFrozenPos = new Float32Array(v.motePos);
    this.volcFrozenAge = new Float32Array(v.moteAge);
    this.volcFrozenLavaHex = v.lavaMat.color.getHex();
    this.volcFrozenEruptLeft = typeof v.eruptLeft === 'number' ? v.eruptLeft : 0;
    this.volcFrozenEruptIn = typeof v.eruptIn === 'number' ? v.eruptIn : 360;
    this.volcFrozen = true;
    this.volcFreezes++;
  }
  /** Write the snapshot back over whatever Volcano's update just did. */
  private holdVolcano(): void {
    const v = this.volcano;
    if (!v || !this.volcFrozen) return;
    if (v.motePos && this.volcFrozenPos && v.motePos.length === this.volcFrozenPos.length) v.motePos.set(this.volcFrozenPos);
    if (v.moteAge && this.volcFrozenAge && v.moteAge.length === this.volcFrozenAge.length) v.moteAge.set(this.volcFrozenAge);
    const attr = v.motes?.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (attr) attr.needsUpdate = true;
    v.lavaMat?.color?.setHex(this.volcFrozenLavaHex);
    v.eruptLeft = this.volcFrozenEruptLeft;
    v.eruptIn = this.volcFrozenEruptIn;
  }
  private passVolcano(): void {
    const v = this.findVolcano();
    if (!v) { if (this.volcFrozen) this.restoreVolcano(); this.volcano = null; return; }
    this.volcano = v;
    this.volcMode = typeof v.mode === 'string' ? v.mode : 'none';
    const group = v.group;
    if (!group || !group.parent) { if (this.volcFrozen) this.restoreVolcano(); this.volcano = null; return; }
    const cam = this.game.gfx?.camera?.position;
    if (!cam) return;
    const dxc = cam.x - VOLC_X, dzc = cam.z - VOLC_Z;
    this.volcCamDist = Math.sqrt(dxc * dxc + dzc * dzc);
    const pp = this.game.player?.position;
    this.volcPlayerDist = pp ? Math.hypot(pp.x - VOLC_X, pp.z - VOLC_Z) : -1;
    const d2 = this.nearestD2To(VOLC_X, VOLC_Z);
    // A climb / collect is player gameplay at the crater: never diet it.
    if (this.volcMode !== 'none' || d2 < GUARD_M * GUARD_M) { if (this.volcFrozen) this.restoreVolcano(); return; }
    if (!this.volcFrozen && !group.visible && (v.eruptLeft ?? 0) <= 0) return;
    if (this.volcFrozen) { if (d2 <= RESUME_D2) this.restoreVolcano(); }
    else if (d2 > FREEZE_D2 && group.visible) this.freezeVolcano(v);
  }
  // ---- sea monster ---------------------------------------------------------
  private delayNext(m: any): void {
    // Only nudge a nextAt already due: pushing a long timer to +2 s would
    // summon the beast early. Repeated 1 Hz nudges hold a due emergence.
    if (typeof m.nextAt === 'number' && m.nextAt < this.game.time + 2) m.nextAt = this.game.time + 2;
  }
  private clearSeaFreeze(): void {
    this.seaFrozen = false;
    this.seaFrozenKind = null;
    this.seaFrozenPhase = '';
  }
  private resumeSea(): void {
    const m = this.monster;
    if (this.seaFrozenKind === 'live' && m) {
      if (typeof m.phase === 'string' && m.phase === this.seaFrozenPhase) {
        if (typeof m.phaseT === 'number') m.phaseT = this.seaFrozenPhaseT;
        if (typeof m.inkAcc === 'number') m.inkAcc = this.seaFrozenInkAcc;
      }
      if (this.seaHidMantle && m.mantle) m.mantle.visible = this.seaMantleWasVisible;
      if (this.seaHidTents && m.tents) m.tents.visible = this.seaTentsWasVisible;
    }
    if (this.seaFrozen && this.game.time - this.seaFrozenAt > 5) {
      this.game.bus.emit('toast', { big: 'IT BREAKS THE SURFACE', small: 'The squid surfaces again as you close in' });
    }
    this.clearSeaFreeze();
    this.seaHidMantle = false;
    this.seaHidTents = false;
  }
  private refreshSeaRing(camD2: number): void { this.seaRingVisible = camD2 < RING_DIST * RING_DIST; }
  private passSeaMonster(): void {
    const live = this.game.feature<any>('SeaMonster') ?? (this.game as any).seaMonster ?? null;
    if (live && live !== this.monster) this.monster = live;
    const m = this.monster;
    if (!m) { if (this.seaFrozen) this.clearSeaFreeze(); this.refreshSeaRing(Infinity); return; }
    const px = m.position?.x ?? SQ_X;
    const pz = m.position?.z ?? SQ_Z;
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player.position;
    const camD2 = (cam.x - px) * (cam.x - px) + (cam.z - pz) * (cam.z - pz);
    this.seaCamDist = Math.sqrt(camD2);
    this.seaPlayerDist = Math.hypot(pp.x - px, pp.z - pz);
    const d2 = this.nearestD2To(px, pz);
    const phase = typeof m.phase === 'string' ? m.phase : 'hidden';
    this.seaPhase = phase;
    const isLive = phase !== 'hidden';
    if (this.seaFrozen) {
      if (d2 <= RESUME_D2 || d2 < GUARD_M * GUARD_M) this.resumeSea();
      else if (this.seaFrozenKind === 'hidden') this.delayNext(m);
      this.refreshSeaRing(camD2);
      return;
    }
    if (d2 > FREEZE_D2) {
      if (isLive) {
        this.seaFrozen = true;
        this.seaFrozenKind = 'live';
        this.seaFrozenPhase = phase;
        this.seaFrozenPhaseT = typeof m.phaseT === 'number' ? m.phaseT : 0;
        this.seaFrozenInkAcc = typeof m.inkAcc === 'number' ? m.inkAcc : 0;
        this.seaFrozenAt = this.game.time;
        if (m.mantle) { this.seaMantleWasVisible = !!m.mantle.visible; m.mantle.visible = false; this.seaHidMantle = true; }
        if (m.tents) { this.seaTentsWasVisible = !!m.tents.visible; m.tents.visible = false; this.seaHidTents = true; }
      } else {
        this.seaFrozen = true;
        this.seaFrozenKind = 'hidden';
        this.seaFrozenAt = this.game.time;
        this.delayNext(m);
      }
    }
    this.refreshSeaRing(camD2);
  }
  // ---- penguins --------------------------------------------------------------
  private penguinHost(): PenguinHost | undefined {
    return (this.game.feature<PenguinHost>('Penguins') ?? (this.game as any).penguins) as PenguinHost | undefined;
  }
  private unfreezePenguins(): void {
    const host = this.penguinHost();
    for (let i = 0; i < this.penguinTotal; i++) {
      if (this.penguinFrozen[i]) { this.penguinFrozen[i] = 0; host?.setFrozen?.(i, false); }
    }
    if (host?.clearFrozen) host.clearFrozen();
    this.penguinFrozenCount = 0;
  }
  private passPenguins(): void {
    const host = this.penguinHost();
    if (!host?.readPositions || !host.setFrozen) { this.penguinTotal = 0; return; }
    const info = host.debug?.();
    this.penguinActive = info?.active === true;
    this.penguinVisible = info?.visible === true;
    const n = Math.min(host.penguinCount?.() ?? MAX_PENGUINS, MAX_PENGUINS);
    if (n <= 0 || !this.penguinActive) {
      if (this.penguinTotal > 0 || this.penguinFrozenCount > 0) this.unfreezePenguins();
      this.penguinTotal = n;
      return;
    }
    this.penguinTotal = n;
    host.readPositions(this.penguinXs, this.penguinZs);
    const cam = this.game.gfx?.camera?.position;
    const p = this.game.player?.position;
    if (!cam || !p) return;
    const befriended = info?.befriended ?? -1;
    const lostChick = info?.lostChick === true;
    let nearestCam = Infinity, nearestPlayer = Infinity;
    for (let i = 0; i < n; i++) {
      const dc2 = (this.penguinXs[i] - cam.x) ** 2 + (this.penguinZs[i] - cam.z) ** 2;
      const dp2 = (this.penguinXs[i] - p.x) ** 2 + (this.penguinZs[i] - p.z) ** 2;
      if (dc2 < nearestCam) nearestCam = dc2;
      if (dp2 < nearestPlayer) nearestPlayer = dp2;
      let d2 = Math.min(dc2, dp2);
      if (_rideOk) { const dr2 = (this.penguinXs[i] - _ride.x) ** 2 + (this.penguinZs[i] - _ride.z) ** 2; if (dr2 < d2) d2 = dr2; }
      const guarded = d2 < GUARD_M * GUARD_M || i === befriended || (lostChick && i === 29);
      if (this.penguinFrozen[i]) {
        if (guarded || d2 <= RESUME_D2) {
          this.penguinFrozen[i] = 0; this.penguinFrozenCount--; this.penguinResumes++;
          host.setFrozen(i, false);
        }
        continue;
      }
      if (!guarded && d2 > FREEZE_D2) {
        this.penguinFrozen[i] = 1; this.penguinFrozenCount++; this.penguinFreezes++;
        host.setFrozen(i, true);
      }
    }
    this.penguinNearestCam = Math.sqrt(nearestCam);
    this.penguinNearestPlayer = Math.sqrt(nearestPlayer);
  }
  private wakeAllPenguins(): void {
    if (this.disposed || this.game.time < this.wakeToastCd) return;
    this.wakeToastCd = this.game.time + 3;
    const before = this.penguinFrozenCount;
    this.unfreezePenguins();
    this.game.hud.toast('FLOCK AWAKENED', before > 0
      ? `${before} penguins waddle and flap again`
      : 'The penguins were already awake');
  }
  // ---- 1 Hz pass --------------------------------------------------------------
  private pass() {
    this.passes++;
    try { this.game.gfx.camera.getWorldPosition(_cam); }
    catch { _cam.copy(this.game.gfx.camera.position); }
    _rideOk = this.ridePos();
    const pp = this.game.player?.position;
    _playerOk = !!pp && typeof pp.x === 'number' && typeof pp.z === 'number';
    if (_playerOk) _player.set(pp.x, pp.y ?? 0, pp.z);
    this.bind();
    this.calmed = 0;
    for (const e of this.entries) {
      if (!e.meshes.length) { e.calmed = false; continue; }
      const d2 = this.nearestD2(e);
      e.dist = Math.sqrt(d2);
      if (d2 < GUARD_M * GUARD_M || this.isBusy(e)) {
        if (e.calmed) { this.unhide(e); this.restores++; }
        continue;
      }
      if (!e.calmed && d2 > FREEZE_D2) {
        e.wasVisible = e.meshes.map((m) => m.visible);
        for (const m of e.meshes) m.visible = false;
        e.calmed = true;
        this.freezes++;
      } else if (e.calmed && d2 <= RESUME_D2) {
        this.unhide(e);
        this.restores++;
      }
      if (e.calmed) this.calmed++;
    }
    for (const o of this.owners) {
      o.frozenAll = this.entries.some((e) => e.sys === o.sys)
        && this.entries.every((e) => e.sys !== o.sys || e.calmed);
    }
    this.passVolcano();
    this.passSeaMonster();
    this.passPenguins();
  }
  private enforce() {
    if (this.calmed === 0) return;
    for (const e of this.entries) {
      if (!e.calmed) continue;
      for (const m of e.meshes) if (m.visible) m.visible = false;
    }
  }
  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    // Snapshot holds run after the owners' updates (this system is
    // registered after Volcano / SeaMonster).
    this.holdVolcano();
    if (this.seaFrozen && this.seaFrozenKind === 'live' && this.monster) {
      const m = this.monster;
      if (typeof m.phaseT === 'number') m.phaseT = this.seaFrozenPhaseT;
      if (typeof m.inkAcc === 'number') m.inkAcc = this.seaFrozenInkAcc;
      if (typeof m.phase === 'string' && m.phase !== this.seaFrozenPhase) this.clearSeaFreeze();
    }
    // Colony-sign offer, every frame while near (the arbiter shows one prompt).
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.game.dead
      && (p.x - SIGN_X) ** 2 + (p.z - SIGN_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'wildlife-penguin-wake', x: SIGN_X, y: 1, z: SIGN_Z, r: 6, priority: 3,
        label: 'Wake the penguin flock',
        act: () => this.wakeAllPenguins(),
      });
    }
    if (this.penguinFrozenCount > 0) this.game.frameBlips.push(this.blip);
    this.acc += dt;
    if (this.acc >= PASS_S) {
      this.acc = 0;
      try { this.pass(); } catch { /* a diet must never break the wildlife */ }
    }
    this.enforce();
  }
  busy(): boolean {
    return this.calmed > 0 || this.volcFrozen || this.seaFrozen || this.penguinFrozenCount > 0;
  }
  debug() {
    let visible = false;
    const distByKind: Record<string, number> = {};
    const calmedKinds: string[] = [];
    for (const e of this.entries) {
      distByKind[e.def.kind] = Math.round(e.dist);
      if (e.calmed) calmedKinds.push(e.def.kind);
      for (const m of e.meshes) if (m.visible) { visible = true; break; }
      if (visible) break;
    }
    return {
      active: this.entries.length > 0 || this.volcFrozen || this.seaFrozen || this.penguinFrozenCount > 0,
      visible: visible || !!this.volcano?.group?.visible || this.seaRingVisible || this.penguinVisible || this.penguinFrozenCount > 0,
      calmed: this.calmed,
      entries: this.entries.length,
      passes: this.passes,
      freezes: this.freezes,
      restores: this.restores,
      freezeM: FREEZE_M,
      restoreM: RESTORE_M,
      guardM: GUARD_M,
      distByKind,
      calmedKinds,
      volcano: { active: !!this.volcano || this.volcFrozen, visible: !!this.volcano?.group?.visible, frozen: this.volcFrozen, passes: this.passes, freezes: this.volcFreezes, restores: this.volcRestores, freezeR: FREEZE_M, restoreR: RESTORE_M, proxR: GUARD_M, camDist: this.volcCamDist < 0 ? -1 : +this.volcCamDist.toFixed(1), playerDist: this.volcPlayerDist < 0 ? -1 : +this.volcPlayerDist.toFixed(1), erupting: (this.volcano?.eruptLeft ?? 0) > 0, mode: this.volcMode },
      seaMonster: { active: !!this.monster || this.seaFrozen, visible: this.seaRingVisible, frozen: this.seaFrozen, kind: this.seaFrozenKind, phase: this.seaPhase, camDist: +this.seaCamDist.toFixed(1), playerDist: +this.seaPlayerDist.toFixed(1), x: SQ_X, z: SQ_Z },
      penguins: { active: !this.disposed && this.passes > 0 && this.penguinActive, visible: !this.disposed && (this.penguinVisible || this.penguinFrozenCount > 0), total: this.penguinTotal, frozen: this.penguinFrozenCount, awake: Math.max(0, this.penguinTotal - this.penguinFrozenCount), passes: this.passes, freezes: this.penguinFreezes, resumes: this.penguinResumes, nearestCamDist: Math.round(this.penguinNearestCam === Infinity ? -1 : this.penguinNearestCam), nearestPlayerDist: Math.round(this.penguinNearestPlayer === Infinity ? -1 : this.penguinNearestPlayer), freezeOn: FREEZE_M, wakeOff: RESTORE_M, playerGuard: GUARD_M },
    };
  }
}
