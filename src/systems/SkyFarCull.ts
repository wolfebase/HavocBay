import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Balloons } from '../world/Balloons';

/**
 * S1503 - one sky pass for everything that flies. Replaces the seven FarDiet
 * systems (balloon, blimp, cable car, cloud whale, drone, helicopter, planes),
 * each scanning its own source on its own clock. One cached registry, one 1 Hz
 * pass, one hysteresis band: full detail inside 300 m of the camera, simplified
 * beyond 350 m. Nothing is ever hidden (visible is never written): nodes are
 * parked with matrixAutoUpdate=false, instanced/attribute buffers are held at
 * their frozen snapshot, or Balloons.setFrozen is called - so a restore is
 * always the owner's live pose again.
 * Guards every pass: within 60 m of the camera, the player, or the player's
 * ride (game.player.vehicle ?? game.flying) is never touched; a ridden /
 * carrying source releases at once. The widest old hysteresis (350/300) is the
 * one kept; 320/270 and 300/250 fold into it.
 * Perf: cached entries refreshed only at 1 Hz, no per-frame allocation, early
 * return when no sky object is live, per-frame holding only while frozen.
 * Drone delivery/show fleets are single InstancedMesh draws with no freezable
 * nodes, so only the heist rival drone (real child meshes) is tracked.
 */

const FREEZE_R2 = 350 * 350, RESTORE_R2 = 300 * 300, GUARD_R2 = 60 * 60, PASS_DT = 1, FLAG = 'sfcFrozen';
type Kind = 'nodes' | 'balloon' | 'cable' | 'liner' | 'whale';
interface Snap { live: Float32Array; copy: Float32Array; off: number; tgt: { needsUpdate: boolean } }
interface Entry {
  key: object; kind: Kind; pos: THREE.Vector3; nodes: THREE.Object3D[]; shadows: THREE.Mesh[];
  snaps: Snap[]; frozen: boolean; seen: boolean; ride: boolean; index: number;
  balloons: Balloons | null; car: Record<string, unknown> | null;
  su: number; sdir: number; sdwell: number; sx: number; sy: number; sz: number; syaw: number; sriders: number;
  liner: Record<string, unknown> | null; lightsMesh: THREE.Mesh | null; frozenMat: THREE.Material | null;
  bannerMat: THREE.MeshBasicMaterial | null; navMat: THREE.PointsMaterial | null;
  navOpacity: number; bannerR: number; bannerG: number; bannerB: number;
  ringMat: THREE.MeshBasicMaterial | null; whaleMat: THREE.MeshStandardMaterial | null;
  ringOpacity: number; emissive: number;
}
const mk = (key: object, kind: Kind, pos: THREE.Vector3): Entry => ({
  key, kind, pos, nodes: [], shadows: [], snaps: [], frozen: false, seen: false, ride: false, index: 0,
  balloons: null, car: null, su: 0, sdir: 1, sdwell: 0, sx: 0, sy: 0, sz: 0, syaw: 0, sriders: 0,
  liner: null, lightsMesh: null, frozenMat: null, bannerMat: null, navMat: null,
  navOpacity: 0, bannerR: 1, bannerG: 1, bannerB: 1, ringMat: null, whaleMat: null, ringOpacity: 0.9, emissive: 0,
});

export class SkyFarCull implements System {
  private entries = new Map<object, Entry>();
  private balloonKeys: object[] = [];
  private gondMesh: THREE.InstancedMesh | null = null;
  private paxMesh: THREE.InstancedMesh | null = null;
  private cachedBlimpRoot: THREE.Object3D | null = null;
  private acc = 0; private passes = 0; private missAt = -1; private freezes = 0; private restores = 0;
  private disposed = false; private balloonCarrying = false;

  constructor(private game: Game) { (game as any).skyFarCull = this; }

  private static claimable(o: THREE.Object3D): boolean {
    if (!o.parent || !o.matrixAutoUpdate) return false;
    const u = o.userData as Record<string, unknown>;
    return u[FLAG] !== true && u.frozen !== true && u.hfdFrozen !== true && u.pfdFrozen !== true
      && u.bfdFrozen !== true && u.dfdFrozen !== true && u.cwfdFrozen !== true;
  }
  private freezeNode(o: THREE.Object3D): void {
    if (!SkyFarCull.claimable(o)) return;
    o.updateMatrix(); o.matrixAutoUpdate = false; o.userData[FLAG] = true;
  }
  private unfreezeNode(o: THREE.Object3D): void {
    if (o.userData[FLAG] !== true) return;
    if (o.parent) { o.matrixAutoUpdate = true; o.updateMatrix(); }
    o.userData[FLAG] = false;
  }
  private addSnap(e: Entry, live: { array: unknown; needsUpdate: boolean }, off: number, len: number): void {
    const arr = live.array as Float32Array;
    if (off + len <= arr.length) e.snaps.push({ live: arr, copy: arr.slice(off, off + len), off, tgt: live });
  }
  private freeze(e: Entry): void {
    if (e.frozen) return;
    if (e.kind === 'balloon') { e.balloons?.setFrozen(e.index, true); }
    else {
      if (e.kind === 'cable' && e.car) {
        const c = e.car;
        e.su = c.u as number; e.sdir = c.dir as number; e.sdwell = c.dwell as number;
        e.sx = c.x as number; e.sy = c.y as number; e.sz = c.z as number;
        e.syaw = c.yaw as number; e.sriders = c.riders as number;
        if (this.gondMesh) this.addSnap(e, this.gondMesh.instanceMatrix, e.index * 16, 16);
        if (this.paxMesh) this.addSnap(e, this.paxMesh.instanceMatrix, e.index * 96, 96);
      }
      if (e.kind === 'whale') this.snapshotWhale(e);
      if (e.kind === 'liner' && e.lightsMesh && (e.liner as any)?.m?.lights) {
        const clone = (e.liner as any).m.lights.clone() as THREE.Material;
        clone.name = 'airliner-lights-frozen'; e.frozenMat = clone; e.lightsMesh.material = clone;
      }
      if (e.bannerMat) { const c = e.bannerMat.color; e.bannerR = c.r; e.bannerG = c.g; e.bannerB = c.b; }
      if (e.navMat) e.navOpacity = e.navMat.opacity;
      if (e.ringMat) e.ringOpacity = e.ringMat.opacity;
      if (e.whaleMat) e.emissive = e.whaleMat.emissiveIntensity;
      for (const n of e.nodes) this.freezeNode(n);
      for (const m of e.shadows) if (m.castShadow) m.castShadow = false;
    }
    e.frozen = true; this.freezes++;
  }
  private restore(e: Entry): void {
    if (!e.frozen) return;
    if (e.kind === 'balloon') e.balloons?.setFrozen(e.index, false);
    else {
      for (const n of e.nodes) this.unfreezeNode(n);
      for (const m of e.shadows) if (m.parent) m.castShadow = true;
      if (e.lightsMesh && e.frozenMat) {
        e.lightsMesh.material = (e.liner as any)?.m?.lights ?? e.lightsMesh.material;
        e.frozenMat.dispose(); e.frozenMat = null;
      }
    }
    e.snaps.length = 0; e.frozen = false; this.restores++;
  }
  /** by name, remembered: the search walks the whole scene (100k+ nodes, a long frame), so one that is not there is looked for only every 15th pass */
  private known = new Map<string, { o: THREE.Object3D | null; at: number }>();
  private find(n: string): THREE.Object3D | undefined {
    const k = this.known.get(n), scene = this.game.gfx.scene;
    if (k) {
      let p = k.o; while (p && p !== scene) p = p.parent;
      if (p) return k.o!;
      if (!k.o && (this.passes - k.at < 15 || this.missAt === this.passes)) return undefined; // one search of the whole scene per pass, never several in one frame
    }
    if (k) this.missAt = this.passes;
    const o = scene.getObjectByName(n) ?? null;
    this.known.set(n, { o, at: this.passes }); return o ?? undefined;
  }
  private snapshotWhale(e: Entry): void {
    const byName = (n: string) => this.game.gfx.scene.getObjectByName(n) as any;
    const people = byName('cloud-whale-people'), rings = byName('cloud-whale-rings');
    const spout = byName('cloud-whale-spout'), tether = byName('cloud-whale-tether');
    if (people?.parent) this.addSnap(e, people.instanceMatrix, 0, people.count * 16);
    if (rings?.parent) this.addSnap(e, rings.instanceMatrix, 0, rings.count * 16);
    const tg = tether?.geometry.getAttribute('position');
    if (tether?.parent && tg) this.addSnap(e, tg, 0, tg.count * 3);
    const sg = spout?.geometry.getAttribute('position'), la = spout?.geometry.getAttribute('aLife');
    if (spout?.parent && sg) this.addSnap(e, sg, 0, sg.count * 3);
    if (spout?.parent && la) this.addSnap(e, la, 0, la.count);
  }
  /** Per-frame hold: write frozen snapshots back over the owner's writes. */
  private hold(e: Entry): void {
    if (e.kind === 'cable' && e.car) {
      const c = e.car;
      c.u = e.su; c.dir = e.sdir; c.dwell = e.sdwell;
      c.x = e.sx; c.y = e.sy; c.z = e.sz; c.yaw = e.syaw; c.riders = e.sriders;
    }
    for (const s of e.snaps) { s.live.set(s.copy, s.off); s.tgt.needsUpdate = true; }
    if (e.navMat) e.navMat.opacity = e.navOpacity;
    if (e.bannerMat) e.bannerMat.color.setRGB(e.bannerR, e.bannerG, e.bannerB);
    if (e.ringMat) e.ringMat.opacity = e.ringOpacity;
    if (e.whaleMat) e.whaleMat.emissiveIntensity = e.emissive;
  }
  private shadowsOf(group: THREE.Object3D): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const c of group.children) { const m = c as THREE.Mesh; if (m.isMesh && m.castShadow) out.push(m); }
    return out;
  }
  /** Get (or create) the entry for a key; `build` runs only on creation. */
  private reg(key: object, kind: Kind, pos: THREE.Vector3, build?: (e: Entry) => void): Entry {
    let e = this.entries.get(key);
    if (!e) { e = mk(key, kind, pos); this.entries.set(key, e); build?.(e); }
    e.seen = true;
    return e;
  }

  private collect(): void {
    const g = this.game as any;
    const balloons = this.game.feature<Balloons>('Balloons') ?? g.balloons as Balloons | undefined;
    if (balloons?.live && balloons.count > 0 && typeof balloons.setFrozen === 'function' && typeof balloons.positionAt === 'function') {
      for (let i = 0; i < balloons.count; i++) {
        if (!this.balloonKeys[i]) this.balloonKeys[i] = { balloon: i };
        const e = this.reg(this.balloonKeys[i], 'balloon', new THREE.Vector3());
        e.index = i; e.balloons = balloons;
      }
    }
    const planeList = g.planes?.planes as { model?: any; position?: THREE.Vector3 }[] | undefined;
    if (planeList) for (const p of planeList) {
      if (!p?.model?.group || !p.position) continue;
      const e = this.reg(p as object, 'nodes', p.position, (en) => {
        for (const prop of p.model.props ?? []) en.nodes.push(prop);
        if (p.model.burner) en.nodes.push(p.model.burner);
        en.shadows = this.shadowsOf(p.model.group);
      });
      e.ride = g.planes?.flying === p || g.flying === p;
    }
    const al = g.airportLife;
    for (const l of [al?.dep, al?.arr]) {
      if (!l?.m?.group || !l.pos) continue;
      this.reg(l as object, 'liner', l.pos, (en) => {
        en.liner = l as Record<string, unknown>; en.nodes.push(l.m.group);
        en.lightsMesh = (l.m.group.children.find((c: THREE.Object3D) => c.name === 'airliner-lights') as THREE.Mesh | undefined) ?? null;
      });
    }
    const helis: any[] = [...(g.policeHeli?.helis ?? []), ...(g.airTraffic?.news ? [g.airTraffic.news] : []), ...(g.playerHeli?.crafts ?? [])];
    for (const h of helis) {
      const model = h.model ?? h.m;
      if (!model?.group || !model.rotor || !model.tail) continue;
      const pos = h.pos ?? h.position ?? model.group.position;
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) continue;
      const e = this.reg(model as object, 'nodes', pos, (en) => {
        en.nodes.push(model.rotor, model.tail);
        if (h.beam?.cone) en.nodes.push(h.beam.cone);
        if (h.beam?.disc) en.nodes.push(h.beam.disc);
        en.shadows = this.shadowsOf(model.group);
      });
      e.ride = g.flying?.model === model || g.playerHeli?.flying?.model === model;
    }
    const heist = g.droneCargoHeist;
    if (heist?.active && heist.rivalDrone && heist.rd) {
      this.reg(heist.rivalDrone as object, 'nodes', heist.rd as THREE.Vector3, (en) => {
        for (const c of heist.rivalDrone.children as THREE.Object3D[])
          if (c === heist.rivalCargo || (heist.rotorGeo && (c as THREE.Mesh).geometry === heist.rotorGeo)) en.nodes.push(c);
      });
    }
    const blimp = this.game.feature('Blimp') ?? g.blimp;
    if (blimp) {
      let root = this.cachedBlimpRoot;
      if (!root?.parent) {
        for (const prop of ['group', 'root', 'object', 'mesh'] as const) {
          const v = (blimp as Record<string, unknown>)[prop] as THREE.Object3D | undefined;
          if (v?.isObject3D && v.parent) { root = v; break; }
        }
        if (!root) { const f = this.find('feed-blimp'); root = f?.parent ? f : null; }
        this.cachedBlimpRoot = root;
      }
      if (root?.parent) {
        const e = this.reg(blimp as object, 'nodes', root.position, (en) => {
          en.nodes.push(root, ...root.children);
          for (const c of root.children) {
            const m = (c as THREE.Mesh).material as THREE.Material | undefined;
            if (c.name === 'blimp-banner' && (m as THREE.MeshBasicMaterial)?.isMeshBasicMaterial) en.bannerMat = m as THREE.MeshBasicMaterial;
            else if (c.name === 'blimp-nav' && (m as THREE.PointsMaterial)?.isPointsMaterial) en.navMat = m as THREE.PointsMaterial;
          }
        });
        e.pos = root.position;
      }
    }
    const src = g.cableCars ?? this.game.feature('CableCars');
    if (src && Array.isArray(src.loops) && src.loops.length) {
      if (src.gondolas?.instanceMatrix?.array instanceof Float32Array) this.gondMesh = src.gondolas;
      if (src.passengers?.instanceMatrix?.array instanceof Float32Array) this.paxMesh = src.passengers;
      let idx = 0;
      for (const loop of src.loops) for (const car of loop.gondolas ?? []) {
        if (!car || !Number.isFinite(car.x) || !Number.isFinite(car.z)) continue;
        const e = this.reg(car as object, 'cable', new THREE.Vector3(), (en) => { en.car = car as Record<string, unknown>; });
        e.index = idx++; e.pos.set(car.x, car.y, car.z); e.ride = src.riding === car;
      }
    }
    const whale = this.game.feature('CloudWhale') ?? g.cloudWhale;
    if (whale) {
      const mesh = this.find('cloud-whale') as THREE.Mesh | undefined;
      const pos = (whale as { position?: THREE.Vector3 }).position ?? mesh?.position;
      if (mesh?.parent && pos) {
        const e = this.reg(whale as object, 'whale', pos, (en) => {
          en.nodes.push(mesh);
          if (mesh.material instanceof THREE.MeshStandardMaterial) en.whaleMat = mesh.material;
          const rings = this.game.gfx.scene.getObjectByName('cloud-whale-rings') as THREE.InstancedMesh | undefined;
          if (rings?.material instanceof THREE.MeshBasicMaterial) en.ringMat = rings.material;
        });
        e.pos = pos;
        e.ride = (whale as { debug?: () => { riding?: boolean } }).debug?.()?.riding === true || !!this.game.player?.frozen;
      }
    }
  }

  private pass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    this.passes++;
    for (const e of this.entries.values()) e.seen = false;
    const rides = this.game.feature<{ isCarryingPlayer?: () => boolean; carryingPlayer?: boolean; debug?: () => { active?: boolean } }>('BalloonRides')
      ?? (this.game as any).balloonRides as { isCarryingPlayer?: () => boolean; carryingPlayer?: boolean; debug?: () => { active?: boolean } } | undefined;
    this.balloonCarrying = !!rides && (typeof rides.isCarryingPlayer === 'function'
      ? rides.isCarryingPlayer() : rides.carryingPlayer === true || rides.debug?.()?.active === true);
    this.collect();
    if (!this.entries.size) return; // no sky objects live: nothing else to do
    const cam = this.game.gfx.camera.position;
    const rp = (this.game.player?.vehicle ?? (this.game as any).flying as { position?: THREE.Vector3 } | undefined)?.position;
    const pp = this.game.player?.position;
    for (const [key, e] of this.entries) {
      const root = e.nodes[0];
      if (!e.seen || (root && !root.parent) || (e.kind === 'balloon' && !e.balloons)) { this.restore(e); this.entries.delete(key); continue; }
      if (e.kind === 'balloon') e.balloons?.positionAt(e.index, e.pos);
      if (e.ride || (e.kind === 'balloon' && this.balloonCarrying)) { if (e.frozen) this.restore(e); continue; }
      if (e.kind === 'liner') {
        const state = (e.liner as any)?.state;
        if ((state !== 'hold' && state !== 'park') || !root.visible) { if (e.frozen) this.restore(e); continue; }
      }
      const dx = e.pos.x - cam.x, dy = e.pos.y - cam.y, dz = e.pos.z - cam.z, d2 = dx * dx + dy * dy + dz * dz;
      const near = (v: { x: number; y: number; z: number } | undefined) =>
        !!v && (e.pos.x - v.x) ** 2 + (e.pos.y - v.y) ** 2 + (e.pos.z - v.z) ** 2 <= GUARD_R2;
      if (d2 <= GUARD_R2 || near(pp) || near(rp)) { if (e.frozen) this.restore(e); continue; }
      if (e.frozen) { if (d2 <= RESTORE_R2) this.restore(e); }
      else if (d2 > FREEZE_R2) this.freeze(e);
    }
  }

  update(dt: number): void {
    if (this.disposed || dt <= 0 || !this.game.gfx?.scene) return;
    // Registered last, so this runs after every owner's update: hold frozen poses.
    for (const e of this.entries.values()) if (e.frozen) this.hold(e);
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0; this.pass();
  }
  busy(): boolean { for (const e of this.entries.values()) if (e.frozen) return true; return false; }
  debug(): { active: boolean; visible: boolean; entries: number; frozen: number; passes: number; freezes: number; restores: number; freezeR: number; restoreR: number } {
    let frozen = 0; for (const e of this.entries.values()) if (e.frozen) frozen++;
    return { active: this.passes > 0 && this.entries.size > 0, visible: this.entries.size > 0, entries: this.entries.size, frozen, passes: this.passes, freezes: this.freezes, restores: this.restores, freezeR: 350, restoreR: 300 };
  }
  dispose(): void {
    this.disposed = true;
    for (const e of this.entries.values()) this.restore(e);
    this.known.clear(); this.entries.clear(); this.gondMesh = null; this.paxMesh = null; this.cachedBlimpRoot = null;
    delete (this.game as any).skyFarCull;
  }
}
