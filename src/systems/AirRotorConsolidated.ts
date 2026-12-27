import * as THREE from 'three';
import type { Game, System } from '../core/Game';

/**
 * S1891 - one rotor pass for planes, drones and helis.
 *
 * PlanesFarDiet (350/300), DroneFarDiet (300/250) and HelicopterFarDiet
 * (300/250) baked prop / rotor / beam matrices on separate clocks, so a
 * far airliner, drone and heli could be frozen by different rules at once.
 * This is the only rotor diet for those three sources now: one cached
 * registry, one 1 Hz scan, one shared band - freeze beyond 350 m from the
 * camera, restore within 300 m (50 m hysteresis), and never touch anything
 * within 60 m of the camera, the player or the player's ride. The three
 * old files are debug() facades over this pass.
 *
 * Levers, verified in the old files / owners:
 *  - planes: Plane.animate() writes model.props[i].rotation.z and
 *    model.burner.scale.z - bake those nodes (matrixAutoUpdate = false).
 *  - liners (AirportLife dep/arr): ground 'hold' / 'park' only; freeze the
 *    whole model group and render the beacon from a material clone so
 *    AirportLife's per-frame blink hits the orphaned original.
 *  - helis: animateHeli() writes model.rotor / model.tail and
 *    PoliceHeli.updateBeam() writes beam.cone / beam.disc - bake all four.
 *  - drone: DroneCargoHeist writes rival rotor/cargo child transforms;
 *    delivery / show fleets are single InstancedMesh draws with no
 *    freezable node, so they are tracked (frozen flag + hysteresis only).
 * Flight, gunner and searchlight logic is never touched: owners keep
 * advancing their internal state, only updateMatrixWorld() skips the
 * baked nodes. Shadow casting is switched off on frozen body meshes.
 *
 * SkyFarCull registers earlier and may claim a node first; claimable()
 * yields to any diet flag (including sfcFrozen), so a node is baked by
 * exactly one pass and never double-frozen. A node claimed by a peer is
 * left to that peer's restore; this pass only ever unfreezes nodes it
 * froze itself (arcFrozen).
 *
 * Perf: 1 Hz scan only, no per-frame allocation, early return when no
 * air source is live.
 */

const FREEZE_R2 = 350 * 350;
const RESTORE_R2 = 300 * 300; // 50 m hysteresis
const GUARD_R2 = 60 * 60; // camera / player / ride guard
const PASS_DT = 1;
const FLAG = 'arcFrozen';

type Kind = 'plane' | 'liner' | 'heli' | 'drone';

interface Entry {
  key: object;
  kind: Kind;
  pos: THREE.Vector3; // owner's live position vector (mutated in place)
  nodes: THREE.Object3D[]; // freezable nodes (empty for instanced fleets)
  shadows: THREE.Mesh[];
  frozen: boolean;
  seen: boolean;
  ride: boolean;
  src: any; // liner object / drone group, for state checks
  lightsMesh: THREE.Mesh | null;
  frozenMat: THREE.Material | null;
}

export class AirRotorConsolidated implements System {
  private entries = new Map<object, Entry>();
  private deliveryKeys: object[] = [];
  private deliveryPos: THREE.Vector3[] = [];
  private static readonly SHOW_POS = new THREE.Vector3(260, 90, 760);
  private acc = 0;
  private passes = 0;
  private freezes = 0;
  private restores = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).airRotorConsolidated = this;
  }

  // ---- freeze / restore --------------------------------------------------------------------------

  private static claimable(o: THREE.Object3D): boolean {
    if (!o.parent || !o.matrixAutoUpdate) return false;
    const u = o.userData as Record<string, unknown>;
    return u[FLAG] !== true && u.sfcFrozen !== true && u.frozen !== true
      && u.pfdFrozen !== true && u.dfdFrozen !== true && u.hfdFrozen !== true
      && u.fss2Frozen !== true && u.sffFrozen !== true && u.skf2Frozen !== true;
  }

  private freezeNode(o: THREE.Object3D): boolean {
    if (!AirRotorConsolidated.claimable(o)) return false;
    o.updateMatrix(); // bake the current pose before stopping updates
    o.matrixAutoUpdate = false;
    o.userData[FLAG] = true;
    return true;
  }

  private unfreezeNode(o: THREE.Object3D): void {
    if (o.userData[FLAG] !== true) return;
    if (o.parent) { o.matrixAutoUpdate = true; o.updateMatrix(); }
    o.userData[FLAG] = false;
  }

  private freeze(e: Entry): void {
    if (e.frozen) return;
    if (e.kind === 'liner' && e.lightsMesh && e.src?.m?.lights) {
      const clone = e.src.m.lights.clone() as THREE.Material;
      clone.name = 'airliner-lights-frozen';
      e.frozenMat = clone;
      e.lightsMesh.material = clone;
    }
    for (const n of e.nodes) this.freezeNode(n);
    for (const m of e.shadows) if (m.castShadow) m.castShadow = false;
    e.frozen = true;
    this.freezes++;
  }

  private restore(e: Entry): void {
    if (!e.frozen) return;
    for (const n of e.nodes) this.unfreezeNode(n);
    for (const m of e.shadows) if (m.parent) m.castShadow = true;
    if (e.lightsMesh && e.frozenMat) {
      e.lightsMesh.material = e.src?.m?.lights ?? e.lightsMesh.material;
      e.frozenMat.dispose();
      e.frozenMat = null;
    }
    e.frozen = false;
    this.restores++;
  }

  // ---- source discovery (1 Hz only) ---------------------------------------------------------------

  private reg(key: object, kind: Kind, pos: THREE.Vector3, build?: (e: Entry) => void): Entry {
    let e = this.entries.get(key);
    if (!e) {
      e = { key, kind, pos, nodes: [], shadows: [], frozen: false, seen: false, ride: false, src: null, lightsMesh: null, frozenMat: null };
      this.entries.set(key, e);
      build?.(e);
    }
    e.seen = true;
    return e;
  }

  private shadowsOf(group: THREE.Object3D): THREE.Mesh[] {
    const out: THREE.Mesh[] = [];
    for (const c of group.children) {
      const m = c as THREE.Mesh;
      if (m.isMesh && m.castShadow) out.push(m);
    }
    return out;
  }

  private collect(): void {
    const g = this.game as any;

    // Planes: props + burner; never the plane carrying the player.
    const planeList = g.planes?.planes as { model?: any; position?: THREE.Vector3 }[] | undefined;
    if (planeList) for (const p of planeList) {
      if (!p?.model?.group || !p.position) continue;
      const e = this.reg(p as object, 'plane', p.position, (en) => {
        for (const prop of p.model.props ?? []) en.nodes.push(prop);
        if (p.model.burner) en.nodes.push(p.model.burner);
        en.shadows = this.shadowsOf(p.model.group);
      });
      e.ride = g.planes?.flying === p || g.flying === p;
    }

    // Airport liners: ground 'hold' / 'park' only.
    const al = g.airportLife;
    for (const l of [al?.dep, al?.arr]) {
      if (!l?.m?.group || !l.pos) continue;
      const e = this.reg(l as object, 'liner', l.pos, (en) => {
        en.src = l;
        en.nodes.push(l.m.group);
        en.lightsMesh = (l.m.group.children.find((c: THREE.Object3D) => c.name === 'airliner-lights') as THREE.Mesh | undefined) ?? null;
      });
      e.src = l;
    }

    // Helis: police, news and player crafts; never the ridden one.
    const helis: any[] = [...(g.policeHeli?.helis ?? []), ...(g.airTraffic?.news ? [g.airTraffic.news] : []), ...(g.playerHeli?.crafts ?? [])];
    for (const h of helis) {
      const model = h.model ?? h.m;
      if (!model?.group || !model.rotor || !model.tail) continue;
      const pos = h.pos ?? h.position ?? model.group.position;
      if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z)) continue;
      const e = this.reg(model as object, 'heli', pos, (en) => {
        en.nodes.push(model.rotor, model.tail);
        en.shadows = this.shadowsOf(model.group);
      });
      e.pos = pos;
      e.ride = g.flying?.model === model || g.playerHeli?.flying?.model === model;
      // Beam arrives with the police heli; add its cone/disc if new.
      if (h.beam?.cone && !e.nodes.includes(h.beam.cone)) e.nodes.push(h.beam.cone);
      if (h.beam?.disc && !e.nodes.includes(h.beam.disc)) e.nodes.push(h.beam.disc);
    }

    // Drone heist rival only - the player drone carries the player.
    const heist = g.droneCargoHeist;
    if (heist?.active && heist.rivalDrone && heist.rd) {
      this.reg(heist.rivalDrone as object, 'drone', heist.rd as THREE.Vector3, (en) => {
        for (const c of heist.rivalDrone.children as THREE.Object3D[]) {
          if (c === heist.rivalCargo || (heist.rotorGeo && (c as THREE.Mesh).geometry === heist.rotorGeo)) en.nodes.push(c);
        }
      });
    }

    // Drone delivery fleet: instanced draw, tracked for hysteresis only.
    const dd = g.droneDelivery;
    const fleet = dd?.fleet as { from: number; to: number; t: number }[] | undefined;
    const towers = dd?.towers as { x: number; z: number; y: number }[] | undefined;
    if (fleet && towers?.length && dd?.group?.visible) {
      for (let i = 0; i < fleet.length; i++) {
        const d = fleet[i], a = towers[d.from], b = towers[d.to];
        if (!a || !b) continue;
        if (!this.deliveryKeys[i]) this.deliveryKeys[i] = { fleet: dd, i };
        if (!this.deliveryPos[i]) this.deliveryPos[i] = new THREE.Vector3();
        this.deliveryPos[i].set(a.x + (b.x - a.x) * d.t, a.y + (b.y - a.y) * d.t + 12, a.z + (b.z - a.z) * d.t);
        this.reg(this.deliveryKeys[i], 'drone', this.deliveryPos[i]);
      }
    }

    // Drone show: one entry at the formation centre, only while up.
    const show = g.droneShow;
    if (show?.debug) {
      try {
        if (show.debug().active && show.debug().visible) this.reg(show, 'drone', AirRotorConsolidated.SHOW_POS);
      } catch { /* debug() is best-effort */ }
    }
  }

  // ---- 1 Hz pass ------------------------------------------------------------------------------------

  private pass(): void {
    if (!this.game.gfx?.scene || !this.game.gfx.camera) return;
    this.passes++;
    for (const e of this.entries.values()) e.seen = false;
    this.collect();
    if (!this.entries.size) return; // no air source live: nothing else to do
    const cam = this.game.gfx.camera.position;
    const pp = this.game.player?.position;
    const ridePos = (this.game.player?.vehicle ?? (this.game as any).flying as { position?: THREE.Vector3 } | undefined)?.position;
    for (const [key, e] of this.entries) {
      const root = e.nodes[0];
      if (!e.seen || (root && !root.parent)) { this.restore(e); this.entries.delete(key); continue; }
      if (e.kind === 'liner') {
        const state = e.src?.state;
        if ((state !== 'hold' && state !== 'park') || !root.visible) { if (e.frozen) this.restore(e); continue; }
      }
      const nearGuard = (v: { x: number; y: number; z: number } | undefined) =>
        !!v && (e.pos.x - v.x) ** 2 + (e.pos.y - v.y) ** 2 + (e.pos.z - v.z) ** 2 <= GUARD_R2;
      if (e.ride || nearGuard(cam) || nearGuard(pp) || nearGuard(ridePos)) {
        if (e.frozen) this.restore(e);
        continue;
      }
      const dx = e.pos.x - cam.x, dy = e.pos.y - cam.y, dz = e.pos.z - cam.z, d2 = dx * dx + dy * dy + dz * dz;
      if (e.frozen) { if (d2 <= RESTORE_R2) this.restore(e); }
      else if (d2 > FREEZE_R2) this.freeze(e);
    }
  }

  update(dt: number): void {
    if (this.disposed || !this.game.gfx?.scene || dt <= 0) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  /** Keep loaded while any rotor still needs restoring. */
  busy(): boolean {
    for (const e of this.entries.values()) if (e.frozen) return true;
    return false;
  }

  debug(): { active: boolean; visible: boolean; planes: number; liners: number; helis: number; drones: number; frozen: number; frozenByKind: { plane: number; liner: number; heli: number; drone: number }; passes: number; freezes: number; restores: number; freezeR: number; restoreR: number; guardR: number } {
    let planes = 0, liners = 0, helis = 0, drones = 0, frozen = 0;
    const frozenByKind = { plane: 0, liner: 0, heli: 0, drone: 0 };
    for (const e of this.entries.values()) {
      if (e.kind === 'plane') planes++;
      else if (e.kind === 'liner') liners++;
      else if (e.kind === 'heli') helis++;
      else drones++;
      if (e.frozen) { frozen++; frozenByKind[e.kind]++; }
    }
    return {
      active: this.passes > 0 && this.entries.size > 0,
      visible: this.entries.size > 0,
      planes, liners, helis, drones, frozen, frozenByKind,
      passes: this.passes, freezes: this.freezes, restores: this.restores,
      freezeR: 350, restoreR: 300, guardR: 60,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries.values()) this.restore(e);
    this.entries.clear();
    delete (this.game as any).airRotorConsolidated;
  }
}
