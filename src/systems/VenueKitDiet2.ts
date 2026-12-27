/**
 * Venue Kit Diet 2 - far rooms stop re-dressing.
 *
 * What VenueKitSnooze (game.venueKitSnooze) already does, and what this
 * pass does NOT duplicate: beyond 600 m from the camera it hides a room's
 * whole interior group and exterior kit group, disables its door colliders,
 * and hands visibility back inside 400 m (per frame, skipping rooms with
 * moving subtrees, open doors, or the player/camera inside).
 *
 * The gap this fills is the 200-600 m band: the room group is already
 * portal-culled by InteriorLife, but the room's dressing meshes still
 * draw, and its per-frame `tick` (club lights, neon, displays) still runs
 * whenever InteriorLife happens to show the room. Once per second this
 * pass, for venues beyond 200 m, hides ONLY the verified dressing parts
 * of a room - the `interior-<name>` / `interior-atlas-<name>` /
 * `interior-glass-<name>` flushes in the room group and name-verified
 * dressing/shell/trim/awning children of the exterior kit - and gates
 * the room's `tick` with a no-op sentinel. Inside 150 m (50 m hysteresis)
 * everything is handed back untouched. Whole groups, door leaves,
 * impostors, hero/landmark and `userData.noBatch` subtrees, and anything
 * containing a skinned/LOD/light/camera node are never touched, and a
 * room with the player or camera inside, or a door open, is never frozen.
 *
 * Perf: one cached venue list rebuilt only when INTERIORS / the
 * game.venues registry size changes; a 1 Hz pass only, squared-distance
 * checks, no allocations in the pass itself.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { INTERIORS, type Interior } from '../world/Interiors';

const FREEZE_R2 = 200 * 200;
const RESTORE_R2 = 150 * 150;
const SNOOZE_R2 = 600 * 600; // beyond this VenueKitSnooze owns the whole room
const PASS_DT = 1;
const MOVING_NAME = /moving|anim|dynamic/i;
const EXT_DRESSING = /(?:^|[-_])(?:dress|dressing|shell|trim|awning|roof|kit|decor|detail)(?:[-_]|$)|dressing/i;

interface Hidden {
  obj: THREE.Object3D;
  wasVisible: boolean;
  hid: boolean;
}

interface Entry {
  room: Interior;
  cx: number;
  cz: number;
  dressing: Hidden[];
  frozen: boolean;
  tickFrozen: boolean;
  savedTick: Interior['tick'];
}

const NOOP_TICK: NonNullable<Interior['tick']> = () => {};

function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  return !!u && (u.noBatch === true || u.hero === true || u.landmark === true);
}

/** True if any node in the subtree (root included) is a mover / dynamic node. */
function subtreeHasMovers(root: THREE.Object3D): boolean {
  const stack: THREE.Object3D[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (n !== root && MOVING_NAME.test(n.name)) return true;
    const a = n as any;
    if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) return true;
    for (let i = 0; i < n.children.length; i++) stack.push(n.children[i]);
  }
  return false;
}

export class VenueKitDiet2 implements System {
  private entries: Entry[] = [];
  private acc = 0;
  private collectedCount = -1;
  private collectedVenueCount = -1;
  private passes = 0;
  private restores = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).venueKitDiet2 = this;
  }

  /** Exterior kit = sibling group named `interior-ext:<name>` (same lookup as VenueKitSnooze). */
  private findExt(room: Interior): THREE.Group | null {
    const parent = room.group.parent;
    if (!parent) return null;
    const want = `interior-ext:${room.name}`;
    for (let i = 0; i < parent.children.length; i++) {
      if (parent.children[i].name === want) return parent.children[i] as THREE.Group;
    }
    return null;
  }

  private isDressing(child: THREE.Object3D, room: Interior, fromExt: boolean): boolean {
    const n = child.name;
    if (fromExt) {
      if (n.startsWith('interior-door:') || n.includes('impostor') || n.includes('sign')) return false;
      if (n.includes('dress')) return true;
      return EXT_DRESSING.test(n);
    }
    return n === `interior-${room.name}` || n === `interior-atlas-${room.name}`
      || n === `interior-glass-${room.name}` || (n.includes('dress') && (child as THREE.Group).isGroup);
  }

  private collectDressing(room: Interior, ext: THREE.Group | null): Hidden[] {
    const out: Hidden[] = [];
    const roots: Array<{ root: THREE.Object3D; fromExt: boolean }> = [
      { root: room.group, fromExt: false },
      ...(ext ? [{ root: ext, fromExt: true }] : []),
    ];
    for (const { root, fromExt } of roots) {
      if (blocked(root)) continue;
      for (let i = 0; i < root.children.length; i++) {
        const child = root.children[i];
        if (blocked(child) || !this.isDressing(child, room, fromExt)) continue;
        // A protected ancestor between the candidate and its dressing root: skip.
        let p = child.parent;
        let bad = false;
        while (p && p !== root) { if (blocked(p)) { bad = true; break; } p = p.parent; }
        if (bad || subtreeHasMovers(child)) continue;
        out.push({ obj: child, wasVisible: child.visible, hid: false });
      }
    }
    return out;
  }

  private venueCentres(): Map<string, { cx: number; cz: number }> | null {
    const list = (this.game as any).venues?.list?.() as Array<{ name: string; cx: number; cz: number }> | undefined;
    if (!list || !list.length) return null;
    const map = new Map<string, { cx: number; cz: number }>();
    for (const v of list) if (v && typeof v.name === 'string') map.set(v.name, { cx: v.cx, cz: v.cz });
    return map;
  }

  private collect(): void {
    for (const e of this.entries) this.restoreEntry(e, true);
    this.entries.length = 0;
    const centres = this.venueCentres();
    this.collectedCount = INTERIORS.length;
    this.collectedVenueCount = centres ? centres.size : -1;
    for (const r of INTERIORS) {
      const c = centres?.get(r.name);
      this.entries.push({
        room: r,
        cx: c ? c.cx : (r.min.x + r.max.x) * 0.5,
        cz: c ? c.cz : (r.min.z + r.max.z) * 0.5,
        dressing: this.collectDressing(r, this.findExt(r)),
        frozen: false,
        tickFrozen: false,
        savedTick: undefined,
      });
    }
  }

  private freezeEntry(e: Entry): void {
    for (const h of e.dressing) {
      h.wasVisible = h.obj.visible;
      if (h.wasVisible) { h.obj.visible = false; h.hid = true; }
    }
    if (e.room.tick && e.room.tick !== NOOP_TICK) {
      e.savedTick = e.room.tick;
      e.room.tick = NOOP_TICK;
      e.tickFrozen = true;
    }
    e.frozen = true;
  }

  private restoreEntry(e: Entry, force = false): void {
    if (!e.frozen && !e.tickFrozen) return;
    if (e.tickFrozen) {
      // Only hand back the tick if it is still our sentinel; a builder may
      // have reassigned it after we froze - never clobber that.
      if (e.room.tick === NOOP_TICK && e.savedTick) e.room.tick = e.savedTick;
      e.tickFrozen = false;
      e.savedTick = undefined;
    }
    for (const h of e.dressing) {
      if (h.hid && h.obj.parent) { h.obj.visible = h.wasVisible; h.hid = false; }
    }
    e.frozen = false;
    if (force) this.restores++;
  }

  private insideBounds(e: Entry, p: { x: number; y: number; z: number }): boolean {
    const r = e.room;
    return p.x > r.min.x - 1 && p.x < r.max.x + 1 && p.z > r.min.z - 1 && p.z < r.max.z + 1
      && p.y > r.min.y - 1 && p.y < r.max.y + 1;
  }

  private doorsQuiet(e: Entry): boolean {
    for (const d of e.room.doors) if (d.open > 0.02 || d.target !== 0) return false;
    return true;
  }

  private pass(): void {
    this.passes++;
    if (!this.entries.length) {
      if (INTERIORS.length) this.collect();
      return;
    }
    if (INTERIORS.length !== this.collectedCount) { this.collect(); return; }
    const venueCount = (this.game as any).venues?.list?.()?.length ?? -1;
    if (venueCount !== this.collectedVenueCount && venueCount >= 0) { this.collect(); return; }
    const cam = this.game.gfx.camera.position;
    const player = this.game.player.position;
    const currentId = (this.game as any).venues?.current?.id as string | undefined;
    for (const e of this.entries) {
      const dx = cam.x - e.cx, dz = cam.z - e.cz;
      const d2 = dx * dx + dz * dz;
      if (e.frozen) {
        if (d2 < RESTORE_R2) { this.restoreEntry(e); this.restores++; }
        continue;
      }
      if (d2 <= FREEZE_R2 || d2 > SNOOZE_R2) continue; // near, or Snooze's territory
      if (currentId && e.room.id === currentId) continue;
      if (this.insideBounds(e, cam) || this.insideBounds(e, player) || !this.doorsQuiet(e)) continue;
      if (!e.dressing.length && !e.room.tick) continue; // nothing to freeze
      this.freezeEntry(e);
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  debug(): { active: boolean; visible: boolean; venues: number; frozen: number; dressingHidden: number; ticksFrozen: number; passes: number; restores: number } {
    let frozen = 0, dressingHidden = 0, ticksFrozen = 0;
    for (const e of this.entries) {
      if (e.frozen) frozen++;
      if (e.tickFrozen) ticksFrozen++;
      for (const h of e.dressing) if (h.hid) dressingHidden++;
    }
    return {
      active: this.entries.length > 0,
      visible: this.entries.length > 0 && frozen < this.entries.length,
      venues: this.entries.length,
      frozen,
      dressingHidden,
      ticksFrozen,
      passes: this.passes,
      restores: this.restores,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries) this.restoreEntry(e, true);
    this.entries.length = 0;
    delete (this.game as any).venueKitDiet2;
  }
}
