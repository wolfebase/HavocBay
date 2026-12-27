import * as THREE from 'three';
import type { Game } from '../../core/Game';
import { inst, type InstHandle } from '../../render/SharedInst';

/** Phones draw no sun shadows (src/render/MobileGfx.ts), so people floated over the pavement: one soft dark patch under the player
 *  and the nearest people. Shared 'shadow' instances: one draw call for all of them, nothing allocated per frame. */
const N = 10, R2 = 26 * 26, NONE = -1000;

export class FootShadow {
  private h: InstHandle[] = [];
  private near: any[] = []; private nd = new Float32Array(N);
  private owner = new THREE.Group();
  private tick = 0; private y = NONE;

  constructor(private game: Game) {
    this.owner.name = 'foot-shadow'; game.gfx.scene.add(this.owner);
    for (let i = 0; i < N; i++) this.h.push(inst.add('shadow', { color: 0x000000, owner: this.owner, visible: false }));
  }

  private put(i: number, x: number, y: number, z: number, s: number) { this.h[i].setTRS(x, y, z, s, 1, s, 0); this.h[i].setVisible(true); }

  update() {
    const g = this.game as any, p = this.game.player, a = p.position;
    // in the air the patch stays on the ground the player left, and shrinks
    if (p.vehicle || g.flying || g.dead) { this.h[0].setVisible(false); this.y = NONE; }
    else {
      if (this.y === NONE || p.grounded !== false || a.y < this.y) this.y = a.y;
      const up = a.y - this.y;
      if (up > 3) this.h[0].setVisible(false); else this.put(0, a.x, this.y + 0.03, a.z, 0.5 - up * 0.1);
    }
    const peds = g.pedestrians?.peds as any[] | undefined;
    if (!peds) return;
    if (this.tick++ % 12 === 0) {
      let n = 0; const L = this.near, D = this.nd;
      for (const q of peds) {
        const o = q.position; if (!o || q.state === 'dead' || q.vehicle) continue;
        const d = (o.x - a.x) ** 2 + (o.z - a.z) ** 2;
        if (d > R2 || (n === N - 1 && d >= D[n - 1])) continue;
        let i = n < N - 1 ? n++ : n - 1;
        while (i > 0 && D[i - 1] > d) { D[i] = D[i - 1]; L[i] = L[i - 1]; i--; }
        D[i] = d; L[i] = q;
      }
      L.length = n;
    }
    for (let i = 1; i < N; i++) { const q = this.near[i - 1]; if (q && q.state !== 'dead') this.put(i, q.position.x, q.position.y + 0.03, q.position.z, 0.45); else this.h[i].setVisible(false); }
  }
}
