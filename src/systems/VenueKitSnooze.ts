/**
 * [P8] Venue kit snooze - far rooms stop thinking.
 *
 * InteriorLife portal-culls a room's interior group, but it still visits
 * every room every frame (door distances, collider toggles, leaf easing)
 * and every room's exterior kit (door leaves, glass, signs, impostors,
 * shell) stays in the renderer's project pass until the 380 m distance
 * cull fires. With ~200 walk-in rooms that is real CPU on the stream.
 *
 * This system caches the INTERIORS registry once (3 s after boot, and
 * re-collects when the registry size changes on a world rebuild) and
 * every frame, for each room beyond 600 m from the camera, snoozes it:
 * the interior group and the exterior kit are hidden and every door
 * collider is disabled (door leaves are only hidden when all doors are
 * shut, so nothing is caught mid-swing). It runs AFTER InteriorLife in
 * registration order, so its state is authoritative for the physics
 * step that follows. Rooms wake as soon as the camera comes within
 * 400 m (hysteresis), handing visibility and colliders back to
 * InteriorLife.
 *
 * Never snoozed: a room the camera is inside, a room the player is
 * standing in, a room with a door open, or a room whose subtree
 * contains a moving child (name containing moving/anim, a child whose
 * matrixAutoUpdate is already false, skinned / LOD / light / camera
 * nodes). Zero new draw calls, no allocations per frame: one cached
 * entry list, one squared-distance check per room.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import { INTERIORS, interiorOcclusion, type Interior } from '../world/Interiors';

const SNOOZE_R2 = 600 * 600;
const WAKE_R2 = 400 * 400;
const FIRST_COLLECT = 3;
const RECHECK_INTERVAL = 2;
const DOOR_MARGIN = 1; // player-inside test grows the room bounds by this many metres

const MOVING_NAME = /moving|anim/i;

interface Entry {
  room: Interior;
  cx: number;
  cz: number;
  ext: THREE.Group | null;
  hasMovers: boolean;
  snoozed: boolean;
  doorOff: number; // how many of this room's door colliders we disabled
}

export class VenueKitSnooze {
  private entries: Entry[] = [];
  private collectTimer = FIRST_COLLECT;
  private recheckTimer = RECHECK_INTERVAL;
  private collectedCount = -1;
  private restores = 0;

  constructor(private game: Game) {
    (game as any).venueKitSnooze = this;
  }

  /** A subtree moves if any child is named for motion, is already frozen
   *  (matrixAutoUpdate off at collect time = system-owned), or is a skinned
   *  mesh / LOD / light / camera. Iterative walk, no allocation. */
  private subtreeHasMovers(root: THREE.Object3D): boolean {
    const stack: THREE.Object3D[] = [root];
    while (stack.length) {
      const n = stack.pop()!;
      if (n !== root && MOVING_NAME.test(n.name)) return true;
      const a = n as any;
      if (n !== root && !n.matrixAutoUpdate) return true;
      if (a.isSkinnedMesh || a.isLOD || a.isLight || a.isCamera || a.isBone) return true;
      for (let i = 0; i < n.children.length; i++) stack.push(n.children[i]);
    }
    return false;
  }

  /** The exterior kit is the sibling group named `interior-ext:<name>`
   *  next to the room group; find it via the room group's parent. */
  private findExt(room: Interior): THREE.Group | null {
    const parent = room.group.parent;
    if (!parent) return null;
    const want = `interior-ext:${room.name}`;
    for (let i = 0; i < parent.children.length; i++) {
      if (parent.children[i].name === want) return parent.children[i] as THREE.Group;
    }
    return null;
  }

  /** Rebuild the cache from INTERIORS. Restores any room snoozed under a
   *  previous cache first, so a world rebuild never leaks hidden rooms. */
  private collect(): void {
    for (const e of this.entries) this.restoreEntry(e);
    this.entries.length = 0;
    this.collectedCount = INTERIORS.length;
    for (const r of INTERIORS) {
      const hasMovers = this.subtreeHasMovers(r.group);
      this.entries.push({
        room: r,
        cx: (r.min.x + r.max.x) * 0.5,
        cz: (r.min.z + r.max.z) * 0.5,
        ext: this.findExt(r),
        hasMovers,
        snoozed: false,
        doorOff: 0,
      });
    }
  }

  private doorsAllShut(e: Entry): boolean {
    for (const d of e.room.doors) if (d.open > 0.02 || d.target !== 0) return false;
    return true;
  }

  private playerInside(e: Entry): boolean {
    const p = this.game.player.position;
    const r = e.room;
    return p.x > r.min.x - DOOR_MARGIN && p.x < r.max.x + DOOR_MARGIN
      && p.z > r.min.z - DOOR_MARGIN && p.z < r.max.z + DOOR_MARGIN
      && p.y > r.min.y - DOOR_MARGIN && p.y < r.max.y + DOOR_MARGIN;
  }

  private snooze(e: Entry): void {
    e.room.group.visible = false;
    if (e.ext) e.ext.visible = false;
    e.doorOff = 0;
    for (const d of e.room.doors) {
      try {
        if (d.collider.isEnabled()) { d.collider.setEnabled(false); e.doorOff++; }
      } catch { /* collider already removed: leave it alone */ }
    }
    e.snoozed = true;
  }

  private restoreEntry(e: Entry, nearD2 = 0): void {
    if (!e.snoozed) return;
    e.snoozed = false;
    this.restores++;
    if (e.doorOff > 0) {
      for (const d of e.room.doors) {
        try { d.collider.setEnabled(true); } catch { /* already removed */ }
      }
      e.doorOff = 0;
    }
    // Visibility is handed back to InteriorLife: it re-shows the group
    // (and impostors) on the next frame if the camera is inside, a door
    // is open, or the glass front is in range. Do not force visible=true
    // here, or rooms would draw through the building shell. The exterior
    // kit is only re-shown within its 380 m cull range; further out the
    // distance cull owns it.
    if (e.ext && nearD2 < 380 * 380) e.ext.visible = true;
  }

  update(dt: number): void {
    if (this.collectTimer > 0) {
      this.collectTimer -= dt;
      if (this.collectTimer <= 0) this.collect();
      return;
    }
    if (!this.entries.length) {
      // First collection may have run before rooms were built (hot reload,
      // late City build): collect as soon as the registry is populated.
      if (INTERIORS.length) this.collect();
      return;
    }
    this.recheckTimer -= dt;
    if (this.recheckTimer <= 0) {
      this.recheckTimer = RECHECK_INTERVAL;
      if (INTERIORS.length !== this.collectedCount) this.collect();
    }
    const cam = this.game.gfx.camera.position;
    const occ = interiorOcclusion();
    const insideId = occ.inside ? occ.id : '';
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      const dx = cam.x - e.cx, dz = cam.z - e.cz;
      const d2 = dx * dx + dz * dz;
      if (e.snoozed) {
        if (d2 < WAKE_R2) this.restoreEntry(e, d2);
        continue;
      }
      if (d2 <= SNOOZE_R2) continue;
      if (e.hasMovers || e.room.id === insideId) continue;
      if (this.playerInside(e) || !this.doorsAllShut(e)) continue;
      this.snooze(e);
    }
  }

  debug(): { active: boolean; visible: boolean; rooms: number; snoozed: number; restores: number; doorCollidersOff: number } {
    let snoozed = 0;
    let doorCollidersOff = 0;
    for (const e of this.entries) {
      if (e.snoozed) { snoozed++; doorCollidersOff += e.doorOff; }
    }
    return {
      active: this.entries.length > 0,
      visible: this.entries.length > 0 && snoozed < this.entries.length,
      rooms: this.entries.length,
      snoozed,
      restores: this.restores,
      doorCollidersOff,
    };
  }
}
