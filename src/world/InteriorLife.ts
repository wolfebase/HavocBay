/**
 * Interiors at run time: doors open as the player walks up (collider off while open, eased leaf motion) and close once
 * they're 3.5 m away; each room's group is portal-culled - drawn only when the camera is inside it, a door is open
 * and the camera is within 40 m, or (glass fronts) the camera is within range of the glass. While a room is hidden its
 * impostors (lit window panels) draw instead; visible rooms run their tick (club lights). No allocation.
 */
import type { Game, System } from '../core/Game';
import * as THREE from 'three';
import { INTERIORS, setOcclusion, type Interior } from './Interiors';

export class InteriorLife implements System {
  private fwd = new THREE.Vector3();
  constructor(private game: Game) {}

  update(dt: number) {
    if (!INTERIORS.length) return;
    const p = this.game.player.position, cam = this.game.gfx.camera.position;
    let inRoom: Interior | null = null;
    for (const r of INTERIORS) {
      let anyOpen = false;
      for (const d of r.doors) {
        const dist = Math.hypot(p.x - d.x, p.z - d.z), dy = Math.abs(p.y - d.y);
        if (dist < 2.2 && dy < 2.5) d.target = 1; else if (dist > 3.5 || dy > 3) d.target = 0;
        if (d.target === 1 && d.collider.isEnabled()) d.collider.setEnabled(false);
        const was = d.open;
        d.open = Math.max(0, Math.min(1, d.open + (d.target ? 1 : -1) * dt / 0.45));
        if (d.open === 0 && d.target === 0 && !d.collider.isEnabled()) d.collider.setEnabled(true);
        if (d.open !== was) {
          const e = d.open * d.open * (3 - 2 * d.open);
          for (const l of d.leaves) {
            if (d.kind === 'swing') l.obj.rotation.y = l.yaw0 - e * Math.PI * 0.48;
            else l.obj.position.set(l.base.x + l.dir.x * l.sign * e * d.width * 0.48, l.base.y, l.base.z + l.dir.z * l.sign * e * d.width * 0.48);
          }
        }
        if (d.open > 0.02) anyOpen = true;
      }
      const inside = cam.x > r.min.x - 0.3 && cam.x < r.max.x + 0.3 && cam.y > r.min.y - 0.3 && cam.y < r.max.y + 0.6 && cam.z > r.min.z - 0.3 && cam.z < r.max.z + 0.3;
      const cx = (r.min.x + r.max.x) / 2, cz = (r.min.z + r.max.z) / 2, near = Math.hypot(cam.x - cx, cam.z - cz);
      let glass = false;
      if (r.glass) {
        const gx = cam.x - r.glass.x, gz = cam.z - r.glass.z;
        glass = (r.glass.nx === 0 && r.glass.nz === 0 || gx * r.glass.nx + gz * r.glass.nz > 0) && Math.hypot(gx, gz) < r.glass.dist;
      }
      if (inside) inRoom = r;
      const vis = inside || (anyOpen && near < 40) || glass;
      if (vis !== r.group.visible) { r.group.visible = vis; for (const m of r.impostors) m.visible = !vis; }
      if (vis && r.tick) r.tick(this.game.time, dt);
    }
    let viewOut = false;
    if (inRoom) {
      this.game.gfx.camera.getWorldDirection(this.fwd);
      const w = inRoom.windows, nd = inRoom.doors.length, nw = w.length / 6;
      for (let i = 0; i < nw && !viewOut; i++) {
        const di = i - (nw - nd); // door openings are appended last
        if (di >= 0 && inRoom.doors[di].open < 0.05) continue;
        viewOut = this.fwd.x * w[i * 6 + 3] + this.fwd.z * w[i * 6 + 4] > -0.2;
      }
    }
    setOcclusion(inRoom, viewOut);
  }
}
