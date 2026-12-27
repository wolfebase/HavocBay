import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Pedestrians } from './Pedestrians';
import type { SpawnReq } from './PedCommon';
import { rnd } from './PedCommon';
import { shoreZ, BEACH_Z } from '../world/Layout';
import { beachSpots } from '../world/BeachLife';

/** Beach population: sunbathers on the real towels, 2v2 volleyball at the three courts, catch players, shoreline walkers and waders.
 *  Quotas are topped up once a second while the player is near the beach by day (every frame of the teleport "relax" window),
 *  by pushing spawn requests into the shared queue (tags >= 9000 so PedRural ignores them). */
const T_TOWEL = 9001, T_VOLLEY = 9002, T_CATCH = 9003, T_SHORE = 9004, T_WADE = 9005;
const RANGE = 170;

export class PedBeach {
  towels: { x: number; y: number; z: number; yaw: number }[] | null = null;
  private slow = 0;
  private scanAt = 0;
  active = false;

  constructor(private game: Game, private ps: Pedestrians) {}

  /** read the towel instances Coast.ts built (scene object 'beach-towels': chunked InstancedMeshes) */
  private scanTowels() {
    const sp = beachSpots(), out: { x: number; y: number; z: number; yaw: number }[] = [];
    for (let i = 0; i < sp.towels.length; i += 3) out.push({ x: sp.towels[i], y: 0, z: sp.towels[i + 1], yaw: sp.towels[i + 2] });
    if (out.length) this.towels = out;
    const c: [number, number][] = [];
    for (let i = 0; i < sp.courts.length; i += 3) c.push([sp.courts[i], sp.courts[i + 1]]);
    this.courts = c;
  }
  courts: [number, number][] = [];

  private count(tag: number, kind: string, x: number, z: number, r: number) {
    let n = 0;
    for (const p of this.ps.peds) if (p.standKind === kind && Math.abs(p.position.x - x) < r && Math.abs(p.position.z - z) < r) n++;
    for (const q of this.ps.beh.queue) if (q.tag === tag && Math.abs(q.x - x) < r && Math.abs(q.z - z) < r) n++;
    return n;
  }

  update(dt: number) {
    const g = this.game, pp = g.player.position, h = g.gfx.timeOfDay;
    this.slow -= dt;
    if (this.ps.relaxT > 0) this.slow = Math.min(this.slow, 0.1);
    if (this.slow > 0) return;
    this.slow = 1;
    this.active = pp.z > 330 && Math.abs(pp.x) < 760 && h >= 8.5 && h < 19.5 && g.gfx.wx.rain < 0.35;
    if (!this.active) return;
    const q = this.ps.beh.queue, relax = this.ps.relaxT > 0;
    if (q.length > (relax ? 40 : 14)) return;
    if ((!this.towels || !this.courts.length) && g.time > this.scanAt) { this.scanAt = g.time + 15; this.scanTowels(); }
    const room = (relax ? 24 : 4);
    let pushed = 0;
    const push = (r: SpawnReq) => { q.push(r); pushed++; };
    const mk = (tag: number, x: number, z: number, yaw: number, setup: SpawnReq['setup']): SpawnReq => ({ tag, x, z, yaw, kind: 'beach', setup, expire: g.time + 4 });
    const beh = this.ps.beh;

    // 1. sunbathers on towels near the player (8 within 90 m)
    if (this.towels) {
      let have = 0;
      for (const p of this.ps.peds) if (p.standKind === 'towel' && Math.abs(p.position.x - pp.x) < 90 && Math.abs(p.position.z - pp.z) < 90) have++;
      for (const r of q) if (r.tag === T_TOWEL) have++;
      if (have < 8) {
        const cand = this.towels.filter((t) => Math.abs(t.x - pp.x) < 90 && Math.abs(t.z - pp.z) < 90 && t.z > BEACH_Z && this.count(T_TOWEL, 'towel', t.x, t.z, 1.6) === 0)
          .sort((a, b) => (a.x - pp.x) ** 2 + (a.z - pp.z) ** 2 - ((b.x - pp.x) ** 2 + (b.z - pp.z) ** 2));
        const wantNow = Math.min(8 - have, room - pushed);
        for (let i = 0, n = 0; i < cand.length && n < wantNow; i++) {
          const t = cand[(relax ? i : (Math.random() * Math.min(cand.length, 10)) | 0)];
          if (this.count(T_TOWEL, 'towel', t.x, t.z, 1.6) > 0 || !this.ps.canSpawnAt(t.x, t.z)) continue;
          push(mk(T_TOWEL, t.x, t.z, t.yaw, (p) => { this.ps.lieDown(p, rnd(120, 300), t.yaw + (Math.random() < 0.5 ? 0 : Math.PI), Math.random() < 0.45); p.standKind = 'towel'; }));
          n++;
        }
      }
    }
    // 2. volleyball
    for (const [cx, cz] of this.courts) {
      if (Math.abs(cx - pp.x) > RANGE || Math.abs(cz - pp.z) > RANGE || pushed >= room) continue;
      const dc = Math.hypot(cx - pp.x, cz - pp.z);
      // players may appear near the player (they were just 'there' all along): only keep them from popping in right on top of the camera
      if (dc < 9) continue;
      // 2 per side of the net (net along x at cz, court along z), spread 2.5 m laterally, facing the net; fill each empty slot individually
      for (const [ox, oz, yaw] of [[-2.5, -4.5, 0], [2.5, -4.5, 0], [-2.5, 4.5, Math.PI], [2.5, 4.5, Math.PI]]) {
        if (this.count(T_VOLLEY, 'volley', cx + ox, cz + oz, 1.6) > 0) continue;
        push(mk(T_VOLLEY, cx + ox, cz + oz, yaw, (p) => { beh.setAct(p, 'play', rnd(150, 320), yaw); p.standKind = 'volley'; }));
      }
    }
    // 3. catch pair, shoreline walkers, waders (near the player, on the sand)
    const sx = Math.max(-420, Math.min(420, pp.x + rnd(-80, 80)));
    const sz = shoreZ(sx);
    if (pushed < room && this.count(T_CATCH, 'catch', pp.x, pp.z, 100) < 2) {
      const z = rnd(BEACH_Z + 14, Math.max(BEACH_Z + 16, sz - 14));
      if (this.ps.canSpawnAt(sx, z)) for (const k of [-3, 3]) {
        const yaw = k < 0 ? Math.PI / 2 : -Math.PI / 2;
        push(mk(T_CATCH, sx + k, z, yaw, (p) => { beh.setAct(p, 'play', rnd(60, 140), yaw); p.standKind = 'catch'; }));
      }
    }
    if (pushed < room && this.count(T_SHORE, 'shore', pp.x, pp.z, 100) < 3) {
      const x = sx, z = shoreZ(x) - 2.2;
      if (this.ps.canSpawnAt(x, z)) {
        const dir = Math.random() < 0.5 ? -1 : 1, len = rnd(25, 45), x2 = x + dir * len, jog = Math.random() < 0.3;
        push(mk(T_SHORE, x, z, dir > 0 ? Math.PI / 2 : -Math.PI / 2, (p) => {
          p.mode = 'line'; p.goal = null; p.standKind = 'shore'; p.jog = jog; p.speed = jog ? rnd(2.7, 3.1) : rnd(0.9, 1.2);
          p.tx = x2; p.tz = shoreZ(x2) - 2.2; p.lx = x; p.lz = z;
        }));
      }
    }
    if (pushed < room && this.count(T_WADE, 'wader', pp.x, pp.z, 100) < 2) {
      const x = sx, z = shoreZ(x) + rnd(0.8, 2.4);
      if (this.ps.canSpawnAt(x, z)) push(mk(T_WADE, x, z, 0, (p) => { beh.setAct(p, 'stand', rnd(30, 90), 0); p.standKind = 'wader'; }));
    }
  }
}
