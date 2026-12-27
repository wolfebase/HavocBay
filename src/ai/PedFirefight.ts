import type { Game } from '../core/Game';
import type { Pedestrians } from './Pedestrians';

/** Sustained-firefight reactions, distinct from Crowd's single-shot scare: while shots / blasts
 *  keep landing nearby, close peds flee and mid-range peds freeze with their hands up (dance k=3)
 *  until the shooting settles. Throttled scan, fixed hotspot ring, no per-frame allocations. */
const HOT_MAX = 8, HOT_TTL = 4, PANIC_R = 10, HANDS_R = 22;

interface Hot { x: number; z: number; r: number; until: number }

export class PedFirefight {
  private hot: Hot[] = [];
  private slow = 0;
  private slow2 = 0;
  private sx = new Float32Array(48); private sz = new Float32Array(48); private sn = 0;
  /** civilians currently reacting to a gang firefight (flee / cover) - debug */
  reacting = 0; covering = 0;

  constructor(private game: Game, private ps: Pedestrians) {
    game.bus.on('shot', (e) => this.add(e.from.x, e.from.z, HANDS_R, HOT_TTL));
    game.bus.on('explosion', (e) => this.add(e.position.x, e.position.z, 30, HOT_TTL + 1));
  }

  private add(x: number, z: number, r: number, ttl: number) {
    const h = this.hot.find((q) => Math.abs(q.x - x) < 6 && Math.abs(q.z - z) < 6);
    if (h) { h.until = this.game.time + ttl; h.r = Math.max(h.r, r); return; }
    if (this.hot.length >= HOT_MAX) this.hot.shift();
    this.hot.push({ x, z, r, until: this.game.time + ttl });
  }

  private nearHot(p: { position: { x: number; z: number } }): Hot | null {
    let best: Hot | null = null, bd = 1e18;
    for (const h of this.hot) {
      const d2 = (p.position.x - h.x) ** 2 + (p.position.z - h.z) ** 2;
      if (d2 < h.r * h.r && d2 < bd) { bd = d2; best = h; }
    }
    return best;
  }

  update(dt: number) {
    this.squadReact(dt);
    const now = this.game.time;
    while (this.hot.length && this.hot[0].until <= now) this.hot.shift();
    // hotspots are only pushed, never sorted by expiry: drop stale ones in place
    for (let i = this.hot.length - 1; i >= 0; i--) if (this.hot[i].until <= now) this.hot.splice(i, 1);
    if (!this.hot.length) {
      // release hands-up peds once the shooting has settled
      for (const p of this.ps.peds) { p.fcd -= dt; if (p.hands && p.fcd <= 0) this.lowerHands(p); }
      return;
    }
    this.slow -= dt;
    if (this.slow > 0) return;
    this.slow = 0.15;
    for (const p of this.ps.peds) {
      if (!p.alive || p.room >= 0 || p.state === 'tumble' || p.state === 'down' || p.state === 'dead' || p.state === 'getup') continue;
      p.fcd -= this.slow;
      if (p.hands) { if (p.fcd <= 0 && !this.nearHot(p)) this.lowerHands(p); continue; }
      if (p.fcd > 0 || p.state === 'flee') continue;
      const h = this.nearHot(p);
      if (!h) continue;
      const dx = p.position.x - h.x, dz = p.position.z - h.z, d = Math.hypot(dx, dz);
      if (d < PANIC_R) { p.fcd = 3; this.ps.panic(p, dx, dz, 6); continue; }
      // mid-range: freeze with hands up (idle peds only; walkers keep walking and will flee if it gets closer)
      if (p.state === 'idle' && (p.act === 'stand' || p.act === 'wait' || p.act === 'watch' || p.act === 'none')) {
        p.hands = true; p.dnK = 3; p.fcd = 5; p.yaw = Math.atan2(dx, dz);
        p.model.dance(3, 24);
      }
    }
  }

  private lowerHands(p: { hands: boolean; dnK: number; model: { dancing: boolean; dance(k: number, bpm?: number): void } }) {
    p.hands = false; p.dnK = 0;
    if (p.model.dancing) p.model.dance(0);
  }

  /** Gang / merc / police squads (game.combat): civilians within 40 m run AWAY from every shooter and from the player, sidestep the
   *  shooter -> player line of fire, and duck behind a car and cower when one is within 6 m. */
  private squadReact(dt: number) {
    this.slow2 -= dt;
    if (this.slow2 > 0) return;
    this.slow2 = 0.3;
    const squads = (this.game as any).combat?.squads as { hostile: boolean; members: { alive: boolean; position: { x: number; z: number } }[] }[] | undefined;
    this.sn = 0; this.reacting = 0; this.covering = 0;
    if (!squads) return;
    for (const s of squads) if (s.hostile) for (const m of s.members) if (m.alive && this.sn < 48) { this.sx[this.sn] = m.position.x; this.sz[this.sn++] = m.position.z; }
    if (!this.sn) return;
    const pl = this.game.player.position, vs = this.game.vehicles, n = this.sn;
    for (const p of this.ps.peds) {
      if (!p.alive || p.room >= 0 || p.act === 'cower' || p.state === 'tumble' || p.state === 'down' || p.state === 'dead' || p.state === 'getup' || p.group && p.mode === 'follow') continue;
      let near = 1e9;
      for (let i = 0; i < n; i++) { const d = Math.hypot(p.position.x - this.sx[i], p.position.z - this.sz[i]); if (d < near) near = d; }
      if (near > 40) continue;
      this.reacting++;
      // away vector: from every shooter within 60 m (inverse-square) and from the player
      let vx = 0, vz = 0;
      for (let i = 0; i < n; i++) {
        const dx = p.position.x - this.sx[i], dz = p.position.z - this.sz[i], d2 = dx * dx + dz * dz;
        if (d2 > 3600) continue;
        const w = 1 / (d2 + 4); vx += dx * w; vz += dz * w;
      }
      const pdx = p.position.x - pl.x, pdz = p.position.z - pl.z, pd2 = pdx * pdx + pdz * pdz;
      if (pd2 < 3600) { const w = 1 / (pd2 + 4); vx += pdx * w; vz += pdz * w; }
      // keep out of the line of fire (each shooter within 50 m -> player): push sideways, away from the line
      for (let i = 0; i < n; i++) {
        const ax = this.sx[i], az = this.sz[i], bx = pl.x - ax, bz = pl.z - az, L2 = bx * bx + bz * bz;
        if (L2 < 9 || L2 > 2500) continue;
        const t = ((p.position.x - ax) * bx + (p.position.z - az) * bz) / L2;
        if (t < 0 || t > 1) continue;
        const cx = ax + bx * t, cz = az + bz * t, ex = p.position.x - cx, ez = p.position.z - cz, e = Math.hypot(ex, ez);
        if (e > 5) continue;
        const L = Math.sqrt(L2), nx = e > 0.05 ? ex / e : -bz / L, nz = e > 0.05 ? ez / e : bx / L, k = (5 - e) * 0.25;
        vx += nx * k * 0.1; vz += nz * k * 0.1;
      }
      const l = Math.hypot(vx, vz) || 1;
      if (p.state === 'flee') { p.fx += (vx / l - p.fx) * 0.6; p.fz += (vz / l - p.fz) * 0.6; const q = Math.hypot(p.fx, p.fz) || 1; p.fx /= q; p.fz /= q; p.timer = Math.max(p.timer, 3); continue; }
      p.fcd -= 0.3;
      if (p.fcd > 0) continue;
      // cover: nearest intact car within 6 m, hide on the side away from the nearest shooter
      let car: { x: number; z: number } | null = null, cd = 36;
      if (Math.random() < 0.55) for (const v of vs) {
        if (v.destroyed) continue;
        const q = v.position, d2 = (q.x - p.position.x) ** 2 + (q.z - p.position.z) ** 2;
        if (d2 < cd && Math.abs(q.y - p.position.y) < 3) { cd = d2; car = q; }
      }
      if (car) {
        let bi = 0, bd = 1e9;
        for (let i = 0; i < n; i++) { const d = (car.x - this.sx[i]) ** 2 + (car.z - this.sz[i]) ** 2; if (d < bd) { bd = d; bi = i; } }
        const dx = car.x - this.sx[bi], dz = car.z - this.sz[bi], dl = Math.hypot(dx, dz) || 1, tx = car.x + dx / dl * 2.3, tz = car.z + dz / dl * 2.3;
        const yaw = Math.atan2(-dx, -dz) + Math.PI; // crouched, back to the car, facing away from the shooter
        p.fcd = 8; this.covering++;
        this.ps.goTo(p, tx, tz, (q) => { this.ps.beh.setAct(q, 'cower', 6 + Math.random() * 6, yaw, 'hit'); q.timer = 0; }, 4.6);
      } else { p.fcd = 1.5; this.ps.panic(p, vx / l, vz / l, 7); p.fx = vx / l; p.fz = vz / l; }
    }
  }
}
