import type { Blip, Game } from '../core/Game';
import { inst } from '../render/SharedInst';
import { START_MARKS } from './startMarks.data';

/**
 * A ring on the ground and a point on the map for every start nobody can find: ~110 activities have their prompt 10 to 50 m away from
 * the middle of their set and draw nothing there. The places come from a tool that looks for the prompt the way a player does
 * (node tools/play/run.mjs --starts --write). Shown near by only, in opening hours, while the activity is loaded and nobody plays it.
 * Run by Interact, so that it needs no entry of its own in Game.ts.
 */
const MAP_M = 90, RING_M = 60, SHOWN = 3;

export class StartMarks {
  private rings = Array.from({ length: SHOWN }, () => inst.add('ring', { x: 0, y: -50, z: 0, scale: 1.6, color: 0xffd23f }));
  private blips: Blip[] = Array.from({ length: SHOWN }, () => ({ x: 0, z: 0, color: '#ffd23f', size: 7 }));
  private n = 0; private acc = 0;

  constructor(private game: Game) { for (const r of this.rings) r.setVisible(false); }

  update(dt: number) {
    this.acc -= dt;
    if (this.acc <= 0) { this.acc = 0.5; this.look(); }
    for (let i = 0; i < this.n; i++) this.game.frameBlips.push(this.blips[i]);
  }

  private look() {
    const g = this.game, p = g.player.position, bit = 1 << Math.floor(g.gfx.timeOfDay % 24);
    this.n = 0;
    if (!g.dead) for (const [name, x, z, open] of START_MARKS) {
      if (this.n >= SHOWN) break;
      const dx = x - p.x, dz = z - p.z, d2 = dx * dx + dz * dz;
      if (d2 > MAP_M * MAP_M || !(open & bit)) continue;
      const s = g.feature<any>(name);
      if (!s || s.active === true || s.running === true) continue;
      try { if (s.busy?.()) continue; } catch { continue; }
      const i = this.n++, b = this.blips[i], near = d2 < RING_M * RING_M;
      b.x = x; b.z = z;
      if (near) this.rings[i].set(x, Math.max(0, g.city.heightAt(x, z)) + 0.07, z, 1.6);
      this.rings[i].setVisible(near);
    }
    for (let i = this.n; i < SHOWN; i++) this.rings[i].setVisible(false);
  }
}
