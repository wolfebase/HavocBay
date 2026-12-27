/**
 * Venue Kit Consolidated - one rule for every room.
 *
 * Replaces VenueKitSnooze (per-frame whole-room hide past 600 m) and
 * VenueKitDiet2 (1 Hz dressing/tick freeze past 200 m): two scans on two
 * clocks fought over the same rooms. This is a single cached room list
 * keyed by room id, one 1 Hz pass, squared distances from the nearer of
 * camera / player, no allocations in the pass:
 *
 *   inside 250 m  full work (dressing drawn, room tick runs)
 *   past 300 m    dressing hidden, tick gated with a no-op sentinel
 *   past 600 m    whole interior + exterior kit hidden, door colliders off
 *   wake bands    250 m (dressing) and 450 m (whole room) - hysteresis,
 *                 so doors and signs never pop against each other
 *
 * A room is never snoozed or frozen within 60 m of the camera or the
 * player, while the camera/player is inside it, while a door is open, or
 * when its subtree moves. Snooze keeps the tightest of the old freeze
 * rules: a moving/anim/dynamic name, matrixAutoUpdate already off, or a
 * skinned / LOD / light / camera / bone node anywhere in the subtree.
 * Whole groups, door leaves, impostors, hero/landmark and noBatch
 * subtrees are never dressing-touched. Visibility of the interior group
 * is handed back to InteriorLife (never forced visible); the exterior
 * kit is re-shown only inside its 380 m cull range.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { INTERIORS, interiorOcclusion, type Interior } from '../world/Interiors';

const GUARD_R2 = 60 * 60; // never touch a room this close to camera or player
const RESTORE_R2 = 250 * 250;
const FREEZE_R2 = 300 * 300;
const WAKE_R2 = 450 * 450;
const SNOOZE_R2 = 600 * 600;
const EXT_SHOW_R2 = 380 * 380;
const DOOR_MARGIN = 1;
const FIRST_COLLECT = 3;
const PASS_DT = 1;

const MOVING_NAME = /moving|anim|dynamic/i;
const EXT_DRESSING = /(?:^|[-_])(?:dress|dressing|shell|trim|awning|roof|kit|decor|detail)(?:[-_]|$)|dressing/i;
const NOOP_TICK: NonNullable<Interior['tick']> = () => {};

interface Hidden {
  obj: THREE.Object3D;
  wasVisible: boolean;
  hid: boolean;
}

interface Entry {
  room: Interior;
  cx: number;
  cz: number;
  ext: THREE.Group | null;
  hasMovers: boolean;
  dressing: Hidden[];
  state: 0 | 1 | 2; // 0 awake, 1 frozen (dressing + tick), 2 snoozed (whole room)
  doorOff: number;
  tickFrozen: boolean;
  savedTick: Interior['tick'];
}

function blocked(o: THREE.Object3D): boolean {
  const u = o.userData as Record<string, unknown> | undefined;
  return !!u && (u.noBatch === true || u.hero === true || u.landmark === true);
}

function subtreeHasMovers(root: THREE.Object3D): boolean {
  const stack: THREE.Object3D[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (n !== root && (MOVING_NAME.test(n.name) || !n.matrixAutoUpdate)) return true;
    const a = n as any;
    if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) return true;
    for (let i = 0; i < n.children.length; i++) stack.push(n.children[i]);
  }
  return false;
}

export class VenueKitConsolidated implements System {
  private entries = new Map<string, Entry>();
  private collectTimer = FIRST_COLLECT;
  private acc = 0;
  private collectedCount = -1;
  private passes = 0;
  private restores = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).venueKitConsolidated = this;
  }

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
        let p = child.parent;
        let bad = false;
        while (p && p !== root) { if (blocked(p)) { bad = true; break; } p = p.parent; }
        if (bad || subtreeHasMovers(child)) continue;
        out.push({ obj: child, wasVisible: child.visible, hid: false });
      }
    }
    return out;
  }

  private collect(): void {
    for (const e of this.entries.values()) this.restoreFull(e);
    this.entries.clear();
    this.collectedCount = INTERIORS.length;
    for (const r of INTERIORS) {
      if (this.entries.has(r.id)) continue; // keyed by room id: one entry per room
      const ext = this.findExt(r);
      this.entries.set(r.id, {
        room: r,
        cx: (r.min.x + r.max.x) * 0.5,
        cz: (r.min.z + r.max.z) * 0.5,
        ext,
        hasMovers: subtreeHasMovers(r.group),
        dressing: this.collectDressing(r, ext),
        state: 0,
        doorOff: 0,
        tickFrozen: false,
        savedTick: undefined,
      });
    }
  }

  private freezeDressing(e: Entry): void {
    for (const h of e.dressing) {
      h.wasVisible = h.obj.visible;
      if (h.wasVisible) { h.obj.visible = false; h.hid = true; }
    }
    if (e.room.tick && e.room.tick !== NOOP_TICK) {
      e.savedTick = e.room.tick;
      e.room.tick = NOOP_TICK;
      e.tickFrozen = true;
    }
    e.state = 1;
  }

  private unfreezeDressing(e: Entry): void {
    if (e.tickFrozen) {
      if (e.room.tick === NOOP_TICK && e.savedTick) e.room.tick = e.savedTick;
      e.tickFrozen = false;
      e.savedTick = undefined;
    }
    for (const h of e.dressing) {
      if (h.hid && h.obj.parent) { h.obj.visible = h.wasVisible; h.hid = false; }
    }
    e.state = 0;
  }

  private snooze(e: Entry): void {
    if (e.state !== 1) this.freezeDressing(e); // dressing + tick off first
    e.room.group.visible = false;
    if (e.ext) e.ext.visible = false;
    e.doorOff = 0;
    for (const d of e.room.doors) {
      try {
        if (d.collider.isEnabled()) { d.collider.setEnabled(false); e.doorOff++; }
      } catch { /* collider already removed */ }
    }
    e.state = 2;
  }

  /** Wake a snoozed room at squared distance d2 (0 = fully near). */
  private unsnooze(e: Entry, d2: number): void {
    if (e.doorOff > 0) {
      for (const d of e.room.doors) {
        try { d.collider.setEnabled(true); } catch { /* already removed */ }
      }
      e.doorOff = 0;
    }
    if (e.ext && d2 < EXT_SHOW_R2) e.ext.visible = true;
    // Group visibility is handed back to InteriorLife, not forced here.
    this.restores++;
    if (d2 < RESTORE_R2) this.unfreezeDressing(e);
    else if (e.state !== 1) e.state = 1; // still in the frozen band: dressing stays off
  }

  private restoreFull(e: Entry): void {
    if (e.state === 2) {
      if (e.doorOff > 0) {
        for (const d of e.room.doors) {
          try { d.collider.setEnabled(true); } catch { /* already removed */ }
        }
        e.doorOff = 0;
      }
      if (e.ext) e.ext.visible = true;
      e.state = 1;
    }
    if (e.state === 1 || e.tickFrozen) this.unfreezeDressing(e);
  }

  private doorsAllShut(e: Entry): boolean {
    for (const d of e.room.doors) if (d.open > 0.02 || d.target !== 0) return false;
    return true;
  }

  private insideBounds(e: Entry, p: { x: number; y: number; z: number }): boolean {
    const r = e.room;
    return p.x > r.min.x - DOOR_MARGIN && p.x < r.max.x + DOOR_MARGIN
      && p.z > r.min.z - DOOR_MARGIN && p.z < r.max.z + DOOR_MARGIN
      && p.y > r.min.y - DOOR_MARGIN && p.y < r.max.y + DOOR_MARGIN;
  }

  private pass(): void {
    this.passes++;
    if (!this.entries.size) {
      if (INTERIORS.length) this.collect();
      return;
    }
    if (INTERIORS.length !== this.collectedCount) { this.collect(); return; }
    const cam = this.game.gfx.camera.position;
    const player = this.game.player.position;
    const insideId = interiorOcclusion().inside ? interiorOcclusion().id : '';
    const currentId = (this.game as any).venues?.current?.id as string | undefined;
    for (const e of this.entries.values()) {
      const dcx = cam.x - e.cx, dcz = cam.z - e.cz;
      const dCam2 = dcx * dcx + dcz * dcz;
      const dpx = player.x - e.cx, dpz = player.z - e.cz;
      const dPlayer2 = dpx * dpx + dpz * dpz;
      const d2 = dCam2 < dPlayer2 ? dCam2 : dPlayer2; // nearer of camera / player rules
      if (d2 < GUARD_R2) {
        if (e.state === 2) this.unsnooze(e, 0);
        else if (e.state === 1) { this.unfreezeDressing(e); this.restores++; }
        continue;
      }
      if (e.state === 2) {
        if (d2 < WAKE_R2) this.unsnooze(e, d2);
        continue;
      }
      if (e.hasMovers || e.room.id === insideId || e.room.id === currentId
        || this.insideBounds(e, cam) || this.insideBounds(e, player) || !this.doorsAllShut(e)) {
        if (e.state === 1 && d2 < RESTORE_R2) { this.unfreezeDressing(e); this.restores++; }
        continue;
      }
      if (e.state === 1) {
        if (d2 < RESTORE_R2) { this.unfreezeDressing(e); this.restores++; }
        else if (d2 > SNOOZE_R2) this.snooze(e);
        continue;
      }
      if (d2 > SNOOZE_R2) this.snooze(e);
      else if (d2 > FREEZE_R2 && (e.dressing.length || e.room.tick)) this.freezeDressing(e);
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (this.collectTimer > 0) {
      this.collectTimer -= dt;
      if (this.collectTimer <= 0) this.collect();
      return;
    }
    this.acc += dt;
    if (this.acc < PASS_DT) return;
    this.acc = 0;
    this.pass();
  }

  debug(): { active: boolean; visible: boolean; rooms: number; frozen: number; snoozed: number; dressingHidden: number; ticksFrozen: number; doorCollidersOff: number; passes: number; restores: number } {
    let frozen = 0, snoozed = 0, dressingHidden = 0, ticksFrozen = 0, doorCollidersOff = 0;
    for (const e of this.entries.values()) {
      if (e.state === 1) frozen++;
      if (e.state === 2) { snoozed++; doorCollidersOff += e.doorOff; }
      if (e.tickFrozen) ticksFrozen++;
      for (const h of e.dressing) if (h.hid) dressingHidden++;
    }
    return {
      active: this.entries.size > 0,
      visible: this.entries.size > 0 && snoozed < this.entries.size,
      rooms: this.entries.size, frozen, snoozed, dressingHidden, ticksFrozen,
      doorCollidersOff, passes: this.passes, restores: this.restores,
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const e of this.entries.values()) this.restoreFull(e);
    this.entries.clear();
    delete (this.game as any).venueKitConsolidated;
  }
}
