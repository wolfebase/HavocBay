import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Act, Ped } from '../ai/PedTypes';
import { INTERIORS } from '../world/Interiors';

/**
 * S1890 - one far-freeze pass for sirens, cranes and rooms.
 * Replaces the three 1 Hz passes in EmergencyFarDiet / ConstructionCraneFarDiet
 * / InteriorLifeFarDiet (now debug-only facades). One shared decision:
 * freeze beyond 350 m from camera AND player, resume within 300 m (50 m
 * hysteresis), never freeze/restore anything within the 60 m camera/player
 * guard. Freeze levers unchanged: `v.siren`, crane `matrixAutoUpdate`
 * (baked pose), and room occupants' hold / mixer / timer plant.
 * Never touched: the player's ride (`game.player.vehicle ?? game.flying`),
 * FootCops / wanted chasing cars, emergency jobs leaving, hero/mission/
 * police peds, the room the player or camera is in, or a busy crane shift.
 * One 1 Hz scan, squared distances, no per-frame allocation.
 */
const OUT2 = 350 * 350, BACK2 = 300 * 300, GUARD2 = 60 * 60, HOLD_T = 3600;
const RULES: Record<string, (n: THREE.Object3D) => THREE.Object3D[]> = {
  'meridian-ii-jib': (n) => (n.parent ? [n.parent] : []),
  'meridian-ii-cable': (n) => (n.parent ? [n, n.parent] : [n]),
  'meridian-ii-load': (n) => [n],
};
interface SirenEntry { muted: boolean; kind: string; mutedAt: number; lastD2: number }
interface CraneEntry { movers: THREE.Object3D[]; cx: number; cz: number; frozen: boolean }
interface PedEntry { frozen: boolean; act: Act; actT: number; cd: number; dnT: number; timer: number; room: number; mixerOwned: boolean; prevScale: number; holdOwned: boolean }
interface RoomEntry { cx: number; cz: number; minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }

export class FarFreezeConsolidated implements System {
  private acc = 0; private passes = 0; private disposed = false;
  private sirens = new Map<Vehicle, SirenEntry>(); private mutes = 0; private restores = 0;
  private cranes: CraneEntry[] = []; private built = false; private buildT = 2; private signature = -1;
  private freezes = 0; private craneRestores = 0; private stack: THREE.Object3D[] = []; private tmpWorld = new THREE.Vector3();
  private states = new Map<Ped, PedEntry>(); private frozenByRoom = new Map<number, Set<Ped>>();
  private rooms: RoomEntry[] = []; private roomCount = -1; private roomFrozen = new Uint8Array(0);
  private peds: Ped[] | null = null;
  private occupants = 0; private frozenPeds = 0; private frozenRooms = 0; private nearRooms = 0; private protectedCount = 0;

  constructor(private game: Game) { (game as any).farFreezeConsolidated = this; }

  /** Shared far decision: guard wins, then hysteresis on camera + player. */
  private wantFar(x: number, z: number, frozen: boolean): boolean {
    const cam = this.game.gfx?.camera?.position; if (!cam) return frozen;
    const dCam2 = (cam.x - x) ** 2 + (cam.z - z) ** 2;
    const pp = this.game.player?.position; const dPl2 = pp ? (pp.x - x) ** 2 + (pp.z - z) ** 2 : dCam2;
    if (dCam2 <= GUARD2 || dPl2 <= GUARD2) return false;
    return frozen ? dCam2 > BACK2 && dPl2 > BACK2 : dCam2 > OUT2 && dPl2 > OUT2;
  }

  // ---------------------------------------------------------- sirens
  private jobFor(v: Vehicle) {
    const em = (this.game as any).emergency; if (!em) return null;
    if (em.fire?.v === v) return em.fire; if (em.amb?.v === v) return em.amb; return null;
  }
  private isChasing(v: Vehicle): boolean {
    for (const u of this.game.wanted?.units ?? []) if (u?.car === v) return true;
    for (const c of (this.game as any).footCops?.cops ?? []) if (c?.alive && c.car === v) return true;
    return false;
  }
  private isCandidate(v: Vehicle): boolean {
    if (!v.siren || v.destroyed || v === this.game.player?.vehicle || v === (this.game as any).flying || v.driver !== 'ai') return false;
    return !!v.spec?.lightbar || v.kind === 'ambulance' || v.kind === 'firetruck' || v.kind === 'police';
  }
  private restoreSiren(v: Vehicle, e: SirenEntry, d2: number): boolean {
    const job = this.jobFor(v);
    if (job) { if (job.state !== 'enroute' && job.state !== 'working') { this.sirens.delete(v); (v as any).__ffcMuted = false; return false; } }
    else if (v.driver !== 'ai') { this.sirens.delete(v); (v as any).__ffcMuted = false; return false; }
    if (!v.siren) v.siren = true; (v as any).__ffcMuted = false;
    this.sirens.set(v, { muted: false, kind: e.kind, mutedAt: e.mutedAt, lastD2: d2 }); this.restores++; return true;
  }
  private passSirens(): void {
    const cam = this.game.gfx?.camera?.position; if (!cam) return;
    const vehicles = this.game.vehicles;
    if (!vehicles.length) { this.sirens.clear(); return; }
    const seen = new Set<Vehicle>();
    for (const v of vehicles) {
      if (v.destroyed) continue; seen.add(v);
      const d2 = (v.position.x - cam.x) ** 2 + (v.position.y - cam.y) ** 2 + (v.position.z - cam.z) ** 2;
      const e = this.sirens.get(v);
      if (e?.muted) {
        e.lastD2 = d2;
        if (this.isChasing(v) || !this.wantFar(v.position.x, v.position.z, true)) this.restoreSiren(v, e, d2);
        continue;
      }
      if (!this.isCandidate(v)) { if (e) this.sirens.delete(v); continue; }
      if (this.isChasing(v)) continue;
      const job = this.jobFor(v); if (job?.state === 'leaving') continue;
      if (this.wantFar(v.position.x, v.position.z, false)) {
        v.siren = false; (v as any).__ffcMuted = true;
        this.sirens.set(v, { muted: true, kind: v.kind, mutedAt: this.game.time, lastD2: d2 }); this.mutes++;
      } else if (e) { e.lastD2 = d2; e.kind = v.kind; }
      else this.sirens.set(v, { muted: false, kind: v.kind, mutedAt: -1, lastD2: d2 });
    }
    for (const v of this.sirens.keys()) if (!seen.has(v)) this.sirens.delete(v);
  }

  // ---------------------------------------------------------- cranes
  private takeSignature(): number { const c = this.game.gfx.scene.children; let h = c.length; for (const k of c) h = h * 31 + k.children.length; return h; }
  private claimable(m: THREE.Object3D): boolean {
    if (!m.parent || !m.matrixAutoUpdate) return false;
    const u = m.userData as Record<string, unknown>;
    return u.ccfdFrozen !== true && u.hcsdFrozen !== true && u.fss2Frozen !== true && u.sffFrozen !== true
      && u.skf2Frozen !== true && u.frozen !== true && u.noBatch !== true && u.hero !== true && u.landmark !== true;
  }
  private collect(): void {
    for (const e of this.cranes) this.restoreCrane(e); this.cranes.length = 0;
    const seen = new Set<THREE.Object3D>(); const byAnchor = new Map<string, CraneEntry>();
    this.stack.length = 0; this.stack.push(this.game.gfx.scene);
    while (this.stack.length) {
      const n = this.stack.pop()!; const rule = RULES[n.name];
      if (rule) {
        const movers: THREE.Object3D[] = [];
        for (const m of rule(n)) if (m && this.claimable(m) && !seen.has(m)) { seen.add(m); movers.push(m); }
        if (movers.length) {
          movers[0].getWorldPosition(this.tmpWorld);
          const key = `${Math.round(this.tmpWorld.x)},${Math.round(this.tmpWorld.z)}`;
          let e = byAnchor.get(key);
          if (!e) { e = { movers: [], cx: this.tmpWorld.x, cz: this.tmpWorld.z, frozen: false }; byAnchor.set(key, e); this.cranes.push(e); }
          for (const m of movers) if (!e.movers.includes(m)) e.movers.push(m);
        }
      }
      for (let i = 0; i < n.children.length; i++) this.stack.push(n.children[i]);
    }
    this.signature = this.takeSignature();
  }
  private ownerBusy(): boolean {
    try {
      const site = this.game.feature<{ busy?: () => boolean; debug?: () => Record<string, unknown> }>('ConstructionSite');
      if (!site) return false;
      if (typeof site.busy === 'function') return site.busy() === true;
      const d = site.debug?.(); return d ? d.active === true || d.shifting === true : false;
    } catch { return true; }
  }
  private freezeCrane(e: CraneEntry): void {
    if (e.frozen) return;
    for (const m of e.movers) { if (!this.claimable(m)) continue; m.updateMatrix(); m.matrixAutoUpdate = false; m.userData.ccfdFrozen = true; }
    e.frozen = true; this.freezes++;
  }
  private restoreCrane(e: CraneEntry): void {
    if (!e.frozen) return;
    for (const m of e.movers) { if (m.parent) { m.matrixAutoUpdate = true; m.updateMatrix(); } m.userData.ccfdFrozen = false; }
    e.frozen = false; this.craneRestores++;
  }
  private passCranes(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera || !this.built) return;
    if (this.takeSignature() !== this.signature) { this.collect(); return; }
    if (!this.cranes.length) return;
    for (let i = this.cranes.length - 1; i >= 0; i--) {
      const e = this.cranes[i];
      if (!e.movers.length || e.movers.some((m) => !m.parent)) { this.restoreCrane(e); this.cranes.splice(i, 1); }
    }
    if (!this.cranes.length) return;
    const busy = this.ownerBusy();
    for (const e of this.cranes) {
      if (busy || !this.wantFar(e.cx, e.cz, e.frozen)) { if (e.frozen) this.restoreCrane(e); }
      else if (!e.frozen) this.freezeCrane(e);
    }
  }

  // ---------------------------------------------------------- rooms
  private isOccupant(p: Ped, ownHold: boolean): boolean {
    if (p.state !== 'idle' || p.room < 0 || (p.act !== 'sit' && p.act !== 'stand')) return false;
    const anyP = p as unknown as Record<string, unknown>;
    if (anyP.hero === true || anyP.mission === true || anyP.scripted === true || p.kind === 'police') return false;
    const ud = p.model.object.userData as Record<string, unknown> | undefined;
    if (ud && (ud.hero === true || ud.mission === true)) return false;
    return !((p.hold && !ownHold) || p.hands || p.dnK === 3 || p.goal !== null || p.arrive !== null || p.inc !== null || p.group !== null);
  }
  private owns(p: Ped, e: PedEntry): boolean { return p.state === 'idle' && p.room === e.room && p.act === e.act; }
  private plant(p: Ped): void { p.actT = HOLD_T; p.cd = HOLD_T; p.dnT = HOLD_T; p.timer = HOLD_T; }
  private freezePed(p: Ped, e: PedEntry): void {
    if (e.frozen) return; e.frozen = true;
    e.act = p.act; e.actT = p.actT; e.cd = p.cd; e.dnT = p.dnT; e.timer = p.timer; e.room = p.room;
    this.plant(p);
    const mixer = p.model.mixer;
    if (mixer && mixer.timeScale !== 0) { e.prevScale = mixer.timeScale; mixer.timeScale = 0; e.mixerOwned = true; }
    if (!p.hold) { p.hold = true; e.holdOwned = true; }
    let set = this.frozenByRoom.get(p.room); if (!set) { set = new Set<Ped>(); this.frozenByRoom.set(p.room, set); } set.add(p);
  }
  private restorePed(p: Ped, e: PedEntry): void {
    if (!e.frozen) return; e.frozen = false;
    const set = this.frozenByRoom.get(e.room); if (set) { set.delete(p); if (!set.size) this.frozenByRoom.delete(e.room); }
    if (this.owns(p, e)) { p.actT = e.actT; p.cd = e.cd; p.dnT = e.dnT; p.timer = e.timer; if (e.holdOwned && p.hold) p.hold = false; }
    if (e.mixerOwned) { e.mixerOwned = false; if (p.model.mixer && p.model.mixer.timeScale === 0) p.model.mixer.timeScale = e.prevScale; }
    e.holdOwned = false;
  }
  private applyPed(p: Ped, e: PedEntry, freeze: boolean): void {
    if (freeze) { if (!e.frozen) this.freezePed(p, e); else if (this.owns(p, e)) this.plant(p); else this.restorePed(p, e); }
    else this.restorePed(p, e);
  }
  private refreshRooms(): void {
    if (INTERIORS.length === this.roomCount) return; this.roomCount = INTERIORS.length;
    for (const [ri, set] of this.frozenByRoom) if (ri >= INTERIORS.length) for (const p of set) { const e = this.states.get(p); if (e) this.restorePed(p, e); }
    this.rooms = INTERIORS.map((r) => ({ cx: (r.min.x + r.max.x) / 2, cz: (r.min.z + r.max.z) / 2, minX: r.min.x, minY: r.min.y, minZ: r.min.z, maxX: r.max.x, maxY: r.max.y, maxZ: r.max.z }));
    if (this.roomFrozen.length !== this.rooms.length) this.roomFrozen = new Uint8Array(this.rooms.length);
    this.roomFrozen.fill(0); for (const ri of this.frozenByRoom.keys()) if (ri < this.rooms.length) this.roomFrozen[ri] = 1;
  }
  private insideRoom(x: number, y: number, z: number): boolean {
    return this.rooms.some((r) => x > r.minX - 0.3 && x < r.maxX + 0.3 && y > r.minY - 0.3 && y < r.maxY + 0.6 && z > r.minZ - 0.3 && z < r.maxZ + 0.3);
  }
  private roomOf(x: number, y: number, z: number): number {
    for (let i = 0; i < this.rooms.length; i++) { const r = this.rooms[i]; if (x > r.minX && x < r.maxX && y > r.minY - 0.5 && y < r.maxY && z > r.minZ && z < r.maxZ) return i; }
    return -1;
  }
  private passRooms(): void {
    this.refreshRooms();
    this.peds = (this.game as any).pedestrians?.peds ?? null;
    if (!this.peds?.length || !this.rooms.length) {
      for (const [p, e] of this.states) this.restorePed(p, e);
      this.states.clear(); this.occupants = this.frozenPeds = this.frozenRooms = this.nearRooms = this.protectedCount = 0; return;
    }
    const cam = this.game.gfx.camera.position; const pp = this.game.player.position;
    const playerRoom = this.roomOf(pp.x, pp.y, pp.z); const camInRoom = this.insideRoom(cam.x, cam.y, cam.z);
    this.frozenRooms = 0; this.nearRooms = 0;
    for (let i = 0; i < this.rooms.length; i++) {
      const exempt = i === playerRoom || (camInRoom && this.roomOf(cam.x, cam.y, cam.z) === i);
      this.roomFrozen[i] = !exempt && this.wantFar(this.rooms[i].cx, this.rooms[i].cz, this.roomFrozen[i] === 1) ? 1 : 0;
      if (this.roomFrozen[i]) this.frozenRooms++; else if (!this.wantFar(this.rooms[i].cx, this.rooms[i].cz, true)) this.nearRooms++;
    }
    this.occupants = this.frozenPeds = this.protectedCount = 0;
    for (const p of this.peds) {
      if (!p.alive || !p.model || p.room < 0 || p.room >= this.rooms.length) continue;
      if (this.roomOf(p.position.x, p.position.y, p.position.z) !== p.room && p.room !== playerRoom) {
        const r = this.rooms[p.room];
        if ((p.position.x - r.cx) ** 2 + (p.position.z - r.cz) ** 2 > 6400) continue;
      }
      this.occupants++;
      let e = this.states.get(p);
      if (!e) { e = { frozen: false, act: 'none', actT: 0, cd: 0, dnT: 0, timer: 0, room: -1, mixerOwned: false, prevScale: 1, holdOwned: false }; this.states.set(p, e); }
      if (!this.isOccupant(p, e.holdOwned) || p.room === playerRoom) { if (e.frozen) this.protectedCount++; this.applyPed(p, e, false); continue; }
      this.applyPed(p, e, this.roomFrozen[p.room] === 1);
      if (e.frozen) this.frozenPeds++;
    }
    for (const [p, e] of this.states) if (!p.alive || p.room < 0) { this.restorePed(p, e); this.states.delete(p); }
  }

  // ---------------------------------------------------------- driver
  private pass(): void {
    this.passes++;
    try { this.passSirens(); } catch { /* one diet must not break the others */ }
    try { this.passCranes(); } catch { /* ditto */ }
    try { this.passRooms(); } catch { /* ditto */ }
  }
  update(dt: number): void {
    if (this.disposed) return;
    if (!this.built && this.game.gfx?.scene) {
      this.buildT -= dt;
      if (this.buildT <= 0) { this.built = true; try { this.collect(); } catch { /* retry next signature change */ } }
    }
    this.acc += dt;
    if (this.acc < 1) return; this.acc = 0; this.pass();
  }
  busy(): boolean {
    for (const e of this.sirens.values()) if (e.muted) return true;
    for (const e of this.cranes) if (e.frozen) return true;
    for (const e of this.states.values()) if (e.frozen) return true;
    return false;
  }
  debug(): Record<string, unknown> {
    let muted = 0; for (const e of this.sirens.values()) if (e.muted) muted++;
    let frozenCranes = 0; for (const e of this.cranes) if (e.frozen) frozenCranes++;
    return {
      active: this.passes > 0 || muted > 0 || frozenCranes > 0 || this.frozenRooms > 0,
      visible: this.sirens.size > 0 || this.cranes.length > 0 || this.occupants > 0,
      freezeR: 350, restoreR: 300, guardR: 60, passes: this.passes,
      sirens: { units: this.sirens.size, muted, mutes: this.mutes, restores: this.restores },
      cranes: { cranes: this.cranes.length, frozen: frozenCranes, freezes: this.freezes, restores: this.craneRestores },
      rooms: { rooms: this.rooms.length, occupants: this.occupants, frozen: this.frozenPeds, frozenRooms: this.frozenRooms, nearRooms: this.nearRooms, protected: this.protectedCount },
    };
  }
  dispose(): void {
    this.disposed = true;
    for (const [v, e] of this.sirens) {
      if (e.muted && !v.destroyed && this.game.vehicles.includes(v)) {
        const job = this.jobFor(v);
        if (!job || job.state === 'enroute' || job.state === 'working' || v.driver === 'ai') v.siren = true;
      }
      (v as any).__ffcMuted = false;
    }
    this.sirens.clear();
    for (const e of this.cranes) this.restoreCrane(e); this.cranes.length = 0;
    for (const [p, e] of this.states) this.restorePed(p, e);
    this.states.clear(); this.frozenByRoom.clear(); this.rooms.length = 0; this.roomFrozen = new Uint8Array(0); this.peds = null;
    delete (this.game as any).farFreezeConsolidated;
  }
}
