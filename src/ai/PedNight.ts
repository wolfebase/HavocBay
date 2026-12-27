import type { Game } from '../core/Game';
import type { Pedestrians } from './Pedestrians';
import type { SpawnReq } from './PedCommon';
import { rnd } from './PedCommon';
import { addFloor } from './PedTypes';
import { beachSpots } from '../world/BeachLife';

/** Evening / night life: pier fair-goers (19-01), the crowd on Club Marea's deck (19-04) and drinkers at the two beach bars (11-24).
 *  Quotas are topped up once a second (every frame of a teleport relax window) through the shared spawn queue, tags 9301-9303. */
const T_FAIR = 9301, T_CLUB = 9302, T_BAR = 9303;
const FAIR_HOME = { x: 152, z: 723, hx: 6, hz: 21, face: null, id: -1 };

export class PedNight {
  private slow = 0;
  private floors = false;
  private bars: { x: number; z: number; yaw: number }[] = [];
  club: { x: number; z: number } | null = null;
  fair = 0; clubbers = 0; drinkers = 0;

  constructor(private game: Game, private ps: Pedestrians) {}

  private setup() {
    if (this.floors) return;
    const sp = beachSpots();
    const c = this.game.city;
    if (sp.bars.length) {
      this.floors = true;
      // bar stand spots come 6 per bar (x,z,yaw); the deck is 9 x 6.5 centred on the spots' mean x, 2.3 m behind them
      for (let i = 0; i + 17 < sp.bars.length; i += 18) {
        let mx = 0; for (let k = 0; k < 6; k++) mx += sp.bars[i + k * 3];
        mx /= 6; const bz = sp.bars[i + 1] - 2.3;
        const y = Math.max(c.heightAt(mx - 4, bz), c.heightAt(mx + 4, bz), c.heightAt(mx, bz + 3)) + 0.25;
        addFloor('bar' + i, mx - 4.5, mx + 4.5, bz - 3.2, bz + 3.2, y);
      }
      for (let i = 0; i < sp.bars.length; i += 3) this.bars.push({ x: sp.bars[i], z: sp.bars[i + 1], yaw: sp.bars[i + 2] });
    }
    const poi = c.rural?.pois?.find((p: { name: string }) => p.name === 'Club Marea');
    if (poi) { this.club = { x: poi.x, z: poi.z }; addFloor('club', poi.x - 13, poi.x + 13, poi.z - 10, poi.z + 10, 2.5); }
  }

  private cnt(kind: string, x: number, z: number, r: number) {
    let n = 0;
    for (const p of this.ps.peds) if (p.standKind === kind && Math.abs(p.position.x - x) < r && Math.abs(p.position.z - z) < r) n++;
    return n;
  }
  private pending(tag: number) { let n = 0; for (const q of this.ps.beh.queue) if (q.tag === tag) n++; return n; }

  update(dt: number) {
    const g = this.game, pp = g.player.position, h = g.gfx.timeOfDay;
    this.slow -= dt;
    if (this.ps.relaxT > 0) this.slow = Math.min(this.slow, 0.1);
    if (this.slow > 0) return;
    this.slow = 1;
    this.setup();
    const beh = this.ps.beh, q = beh.queue, relax = this.ps.relaxT > 0;
    if (q.length > (relax ? 40 : 16)) return;
    let room = relax ? 20 : 3;
    const mk = (tag: number, x: number, z: number, yaw: number, kind: SpawnReq['kind'], setup: SpawnReq['setup']): SpawnReq => ({ tag, x, z, yaw, kind, setup, expire: g.time + 4 });
    const ok = (x: number, z: number) => beh.hidden(x, z) || Math.hypot(x - pp.x, z - pp.z) > 45;
    const night = h >= 19 || h < 1;

    let fair = 0;
    for (const p of this.ps.peds) if (p.home?.id === -1) fair++;
    this.fair = fair;
    // pier fair-goers: 6 by night while the player is anywhere near the pier / beach
    if (night && Math.abs(pp.x - 150) < 240 && pp.z > 440 && pp.z < 900 && fair + this.pending(T_FAIR) < 6) {
      for (let n = 0; n < 3 && room > 0; n++) {
        const x = rnd(145, 158), z = rnd(702, 744);
        if (!ok(x, z)) continue;
        q.push(mk(T_FAIR, x, z, rnd(-3, 3), 'casual', (p) => { p.home = FAIR_HOME; p.speed = rnd(0.8, 1.1); this.ps.rural.next(p); }));
        room--;
      }
    }
    // Club Marea: groups on the deck
    const cb = this.club;
    this.clubbers = cb ? this.ps.peds.filter((p) => p.standKind === 'clubber').length : 0;
    if (cb && !this.ps.interior.hasRoom('club') && (h >= 19 || h < 4) && Math.hypot(cb.x - pp.x, cb.z - pp.z) < 170 && this.clubbers + this.pending(T_CLUB) < 9) {
      for (let n = 0; n < 3 && room > 0; n++) {
        const x = cb.x + rnd(-10, 9), z = cb.z + rnd(-7.5, 7.5);
        if (!ok(x, z) || this.cnt('clubber', x, z, 1.2) > 0) continue;
        const yaw = Math.atan2(cb.x + 9 - x, cb.z - z); // everybody faces the DJ booth
        q.push(mk(T_CLUB, x, z, yaw, 'casual', (p) => { p.position.y = 2.5; beh.setAct(p, 'stand', 1e9, yaw + rnd(-0.9, 0.9)); p.standKind = 'clubber'; }));
        room--;
      }
    }
    // beach bars: drinkers at the counter (every second stool)
    let dr = 0;
    for (const p of this.ps.peds) if (p.standKind === 'drinker') dr++;
    this.drinkers = dr;
    // drinkers lean on the bar and now and then dance a few bars
    for (const p of this.ps.peds) {
      if (p.standKind !== 'drinker' || p.state !== 'idle') continue;
      p.dnT -= 1;
      if (p.model.dancing) { if (p.dnT <= 0) p.model.dance(0); }
      else if (p.dnT <= 0 && Math.random() < 0.25 && (h >= 17 || h < 3)) { p.model.dance(2, 110); p.dnT = rnd(6, 14); }
      else if (p.dnT <= 0) p.dnT = rnd(5, 12);
    }
    if (h >= 11 && h < 24 && beh.rain < 0.3 && this.bars.length) {
      for (let i = 0; i < this.bars.length && room > 0; i += 2) {
        const b = this.bars[i];
        if (Math.abs(b.x - pp.x) > 170 || Math.abs(b.z - pp.z) > 170 || this.cnt('drinker', b.x, b.z, 0.9) > 0) continue;
        if (q.some((r) => r.tag === T_BAR && Math.abs(r.x - b.x) < 0.9 && Math.abs(r.z - b.z) < 0.9) || !ok(b.x, b.z)) continue;
        q.push(mk(T_BAR, b.x, b.z, b.yaw, 'beach', (p) => { beh.setAct(p, 'stand', 1e9, b.yaw); p.standKind = 'drinker'; }));
        room--;
      }
    }
  }
}
