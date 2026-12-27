import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Act, Ped } from './PedTypes';
import type { ClipKey, LookKind } from '../entities/CharacterModel';
import type { PedBehaviors } from './PedBehaviors';
import * as LY from '../world/Layout';
import { LAKE } from '../world/Parks';
import { OBST_CELL, sidewalkObstacles } from '../world/SidewalkObstacles';
import { P, HALF, EXT, RH, INNER, WALL, CS, SLAB, INWARD, rnd, angDiff, clampB, ringSnap, edgePoint, blockOf, key, CHAT, CHEER, type Bench, type Goal, type Group, type Show, type SpawnReq } from './PedCommon';


/** Activity quota near the player, cafe seats, debug counters (mixed into PedBehaviors.prototype; `this` is the PedBehaviors instance). */
export const fillMethods = {
  // ------------------------------------------------------------------ keep the neighbourhood busy
  isActive(this: PedBehaviors, p: Ped) { return p.act === 'sit' || p.act === 'wait' || p.act === 'stand' || p.act === 'perform' || p.act === 'watch' || p.act === 'sunbathe' || p.act === 'film' || p.act === 'gather' || p.act === 'play'; },
  occupancy(this: PedBehaviors, x: number, z: number) {
    let n = 0;
    for (const p of this.ps.peds) {
      if (p.act === 'wait' && Math.abs(p.position.x - x) < 4 && Math.abs(p.position.z - z) < 4) n++;
      else if (p.goal?.kind === 'busstop' && Math.abs(p.goal.dx - x) < 4 && Math.abs(p.goal.dz - z) < 4) n++;
    }
    return n;
  },
  /** Activity peds within 60 m (plus walkers already heading to a spot there) vs the ~35 % quota; sends idle walkers to nearby free sites. */
  fillNear(this: PedBehaviors) {
    this.ensure();
    const pp = this.ps.focus;
    let A = 0;
    for (const p of this.ps.peds) {
      const near = (x: number, z: number) => (x - pp.x) ** 2 + (z - pp.z) ** 2 < 3600;
      if (this.isActive(p) ? near(p.position.x, p.position.z) : p.goal && p.goal.kind !== 'shop' && p.goal.kind !== 'queue' && near(p.goal.dx, p.goal.dz)) A++;
    }
    const want = Math.round(14 * this.densityK());
    this.deficit = A < want;
    const h = this.tod;
    if (!this.shows.length && !this.queue.length && h >= 10 && h < 22 && this.rain < 0.2 && Math.random() < 0.3) {
      const r = this.sitePerform();
      if (r) this.queue.unshift(r);
    }
    if (this.rain < 0.4) this.quotas(pp);
    if (!this.deficit || this.rain > 0.4) return;
    for (let n = Math.min(3, want - A); n > 0; n--) this.sendWalker(pp);
  },
  /** independent of the general deficit: keep >=3 window browsers, >=1 kiosk queue and >=2 cafe sitters within ~60 m of the player.
   *  Goals are placed 8-38 m from the player and handed to a walker within 35 m, or - when nobody is close and the spot is out of view
   *  (or the player just teleported) - the person is spawned already standing / seated there. */
  quotas(this: PedBehaviors, pp: THREE.Vector3) {
    let br = 0, qu = 0, cf = 0;
    const d2 = (x: number, z: number) => (x - pp.x) ** 2 + (z - pp.z) ** 2;
    for (const p of this.ps.peds) {
      const g = p.goal;
      if (p.act === 'stand' && p.standKind === 'shop' && d2(p.position.x, p.position.z) < 3600) br++;
      else if (g?.kind === 'shop' && this.game.time - (g.t ?? 0) < 60) br++;
      if (p.standKind === 'queue' && p.act === 'stand' && d2(p.position.x, p.position.z) < 3600) qu++;
      else if (g?.kind === 'queue' && this.game.time - (g.t ?? 0) < 60) qu++;
      if (p.act === 'sit' && p.seat?.cafe && d2(p.position.x, p.position.z) < 3600) cf++;
      else if (g?.seat?.cafe && this.game.time - (g.t ?? 0) < 60) cf++;
    }
    // heal leaked seat flags (expired spawn requests etc.): a seat is taken only if someone sits there or is walking to it
    if (!this.queue.length) {
      const used = new Set<unknown>();
      for (const p of this.ps.peds) { if (p.seat) used.add(p.seat); if (p.goal?.seat) used.add(p.goal.seat); }
      for (const b of this.benches) if (b.taken && !used.has(b)) b.taken = false;
    }
    const t = this.game.time, cd = this.qCool;
    if (br < 3 && t > cd.shop) { cd.shop = t + 2; this.placeQuota(pp, 'shop'); }
    if (qu < 2 && t > cd.queue) { cd.queue = t + 4; this.placeQuota(pp, 'queue'); }
    if (cf < 2 && t > cd.cafe) { cd.cafe = t + 3; this.placeQuota(pp, 'cafe'); }
  },
  hidden(this: PedBehaviors, x: number, z: number) {
    if (this.ps.relaxT > 0) return true;
    const pp = this.ps.focus, dx = x - pp.x, dz = z - pp.z, d = Math.hypot(dx, dz);
    return d > 45 || (dx * this.ps.camFwd.x + dz * this.ps.camFwd.z) < 0.05 * d;
  },
  /** every shop-window spot (5 per block edge) in the 5x5 blocks around the player, with its distance */
  shopSpots(this: PedBehaviors, pp: THREE.Vector3) {
    const out: { g: Goal; d: number }[] = [];
    const b0 = clampB(blockOf(pp.x)), b1 = clampB(blockOf(pp.z));
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (let e = 0; e < 4; e++) for (let s = -20; s <= 20; s += 10) {
      const g = this.shopGoal(clampB(b0 + i), clampB(b1 + j), 'shop', rnd(6, 14), e, s + rnd(-3, 3));
      if (g) out.push({ g, d: Math.hypot(g.dx - pp.x, g.dz - pp.z) });
    }
    return out;
  },
  placeQuota(this: PedBehaviors, pp: THREE.Vector3, kind: 'shop' | 'queue' | 'cafe') {
    const goals: Goal[] = [];
    const nearD = (x: number, z: number) => Math.hypot(x - pp.x, z - pp.z);
    const qd = this.qd[kind];
    qd.cand = 0; qd.walkers = 0;
    if (kind === 'queue') {
      // nearest kiosk within 60 m (people are spawned in place or fetched from within 35 m of the queue spot)
      let k: (typeof this.kiosks)[number] | null = null, kd = 60;
      for (const q of this.kiosks) { const d = nearD(q.x, q.z); if (d > 4 && d < kd) { kd = d; k = q; } }
      qd.cand = this.kiosks.filter((q) => nearD(q.x, q.z) < 60).length;
      if (!k) { qd.noSpot++; return; }
      const sn = ringSnap(k.bi, k.bj, k.x, k.z, 0);
      const hK = sn.e === 0 || sn.e === 2 ? Math.abs(k.z - (k.bj + 0.5) * P) : Math.abs(k.x - (k.bi + 0.5) * P);
      const side = Math.random() < 0.5 ? 1 : -1, n = 2 + ((Math.random() * 2) | 0);
      for (let i = 0; i < n; i++) {
        const sOff = Math.max(-24, Math.min(24, sn.s + side * (1.1 + i * 0.85))), d = edgePoint(k.bi, k.bj, sn.e, sOff, hK);
        goals.push({ kind: 'queue', bi: k.bi, bj: k.bj, edge: sn.e, s: sOff, dx: d.x, dz: d.z, yaw: Math.atan2(k.x - d.x, k.z - d.z), dur: rnd(8, 14) + i * 4, phase: 0 });
      }
    } else if (kind === 'cafe') {
      const cands = this.benches.filter((b) => b.cafe && !b.taken && nearD(b.x, b.z) > 5 && nearD(b.x, b.z) < 60);
      qd.cand = cands.length;
      if (!cands.length || this.rain > 0.3) { qd.noSpot++; return; }
      const b = cands[(Math.random() * cands.length) | 0];
      goals.push(this.benchGoalFor(b));
    } else {
      const spots = this.shopSpots(pp);
      let c = spots.filter((o) => o.d > 8 && o.d < 38);
      if (!c.length) c = spots.filter((o) => o.d > 8 && o.d < 60);
      qd.cand = c.length;
      if (!c.length) { qd.noSpot++; return; }
      goals.push(c[(Math.random() * c.length) | 0].g);
    }
    for (const g of goals) {
      let best: Ped | null = null, bd = 35 * 35, far: Ped | null = null, fd = 80 * 80;
      for (const p of this.ps.peds) {
        if (p.state !== 'walk' || p.act !== 'none' || p.mode !== 'ring' || p.group || p.jog || p.inc || p.goal || p.room >= 0) continue;
        const d = (p.position.x - g.dx) ** 2 + (p.position.z - g.dz) ** 2;
        if (d < bd) { bd = d; best = p; }
        if (d < fd) { fd = d; far = p; }
      }
      if (!best && !this.hidden(g.dx, g.dz)) best = far; // cannot pop in view: somebody must really walk there (sticky until arrival)
      if (best) {
        qd.walkers++; qd.assigned++;
        g.t = this.game.time;
        best.goal = g; best.hops = 0;
        this.ps.reanchor(best);
      } else if (!this.hidden(g.dx, g.dz)) { qd.inView++; if (g.seat) g.seat.taken = false; }
      else if (this.queue.length >= 20) { qd.queueFull++; if (g.seat) g.seat.taken = false; }
      else {
        const seat = g.seat ?? null;
        if (seat) seat.taken = false;
        if (this.ps.peds.length >= this.ps.cap) qd.capFull++;
        qd.spawnQueued++;
        this.queue.unshift({ tag: 9100, x: g.dx, z: g.dz, yaw: g.yaw, kind: this.lookFor(g.dx, g.dz), expire: this.game.time + 4, setup: (p) => {
          qd.spawned++;
          if (seat && !seat.taken) { seat.taken = true; p.seat = seat; this.setAct(p, 'sit', g.dur, g.yaw, 'sit'); p.standKind = 'bench'; } else if (!seat) { this.setAct(p, 'stand', g.dur, g.yaw); p.standKind = g.kind; }
          p.yaw = g.yaw;
        } });
      }
    }
  },
  quotaDebug(this: PedBehaviors) {
    const pp = this.ps.focus, nd = (x: number, z: number) => Math.hypot(x - pp.x, z - pp.z);
    let nk = 1e9, nc = 1e9, ncAny = 1e9, ns = 1e9;
    for (const k of this.kiosks) nk = Math.min(nk, nd(k.x, k.z));
    for (const b of this.benches) if (b.cafe) { const d = nd(b.x, b.z); ncAny = Math.min(ncAny, d); if (!b.taken) nc = Math.min(nc, d); }
    for (const o of this.shopSpots(pp)) ns = Math.min(ns, o.d);
    const r = (v: number) => (v > 1e8 ? null : +v.toFixed(1));
    const sp = this.shopSpots(pp);
    const live = {
      shop: sp.filter((o) => o.d > 8 && o.d < 38).length, shopWide: sp.filter((o) => o.d > 8 && o.d < 60).length,
      queue: this.kiosks.filter((k) => nd(k.x, k.z) > 4 && nd(k.x, k.z) < 60).length,
      cafe: this.benches.filter((b) => b.cafe && !b.taken && nd(b.x, b.z) > 5 && nd(b.x, b.z) < 60).length,
    };
    return {
      shop: this.qd.shop, queue: this.qd.queue, cafe: this.qd.cafe, replaced: this.qd.replaced,
      candLive: live,
      pendingGoals: { shop: this.ps.peds.filter((p) => p.goal?.kind === 'shop').length, queue: this.ps.peds.filter((p) => p.goal?.kind === 'queue').length, cafe: this.ps.peds.filter((p) => p.goal?.seat?.cafe).length },
      nearest: { shopSpot: r(ns), kiosk: r(nk), freeCafeSeat: r(nc), anyCafeSeat: r(ncAny) },
      totals: { kiosks: this.kiosks.length, cafeSeats: this.benches.filter((b) => b.cafe).length, cafeTaken: this.benches.filter((b) => b.cafe && b.taken).length },
      peds: this.ps.peds.length, cap: this.ps.cap, spawnQueueLen: this.queue.length,
      note: 'spawned = quota spawn requests that materialised; spawn-in-place does not use canSpawnAt',
    };
  },
  sendWalker(this: PedBehaviors, pp: THREE.Vector3, force?: string) {
    const bs = this.benches.filter((b) => !b.taken && Math.abs(b.x - pp.x) < 60 && Math.abs(b.z - pp.z) < 60 && this.rain < 0.3);
    const ss = this.stops.filter((b) => Math.abs(b.x - pp.x) < 60 && Math.abs(b.z - pp.z) < 60 && this.occupancy(b.x, b.z) < 3);
    const ks = this.kiosks.filter((k) => Math.abs(k.x - pp.x) < 60 && Math.abs(k.z - pp.z) < 60);
    const kinds: [string, number][] = [['queue', ks.length ? 2 : 0], ['bench', bs.length ? 4 : 0], ['stop', ss.length ? 4 : 0], ['shop', 3], ['smoke', 2]];
    let tot = 0; for (const k of kinds) tot += k[1];
    let r = Math.random() * tot, kind = 'shop';
    for (const k of kinds) if ((r -= k[1]) < 0) { kind = k[0]; break; }
    if (force) kind = force;
    if (kind === 'queue' && !ks.length) return;
    const bi = clampB(blockOf(pp.x + rnd(-40, 40))), bj = clampB(blockOf(pp.z + rnd(-40, 40)));
    const goals: Goal[] = [];
    let at = { x: pp.x, z: pp.z };
    if (kind === 'bench') { const b = bs[(Math.random() * bs.length) | 0]; goals.push(this.benchGoalFor(b)); at = b; }
    else if (kind === 'queue') {
      const k = ks[(Math.random() * ks.length) | 0], sn = ringSnap(k.bi, k.bj, k.x, k.z, 0);
      const hK = sn.e === 0 || sn.e === 2 ? Math.abs(k.z - (k.bj + 0.5) * P) : Math.abs(k.x - (k.bi + 0.5) * P);
      const side = Math.random() < 0.5 ? 1 : -1, n = 2 + ((Math.random() * 2) | 0);
      for (let i = 0; i < n; i++) {
        const d = edgePoint(k.bi, k.bj, sn.e, Math.max(-24, Math.min(24, sn.s + side * (1.1 + i * 0.85))), hK);
        goals.push({ kind: 'queue', bi: k.bi, bj: k.bj, edge: sn.e, s: sn.s + side * (1.1 + i * 0.85), dx: d.x, dz: d.z, yaw: Math.atan2(k.x - d.x, k.z - d.z), dur: rnd(5, 9) + i * 5, phase: 0 });
      }
      at = k;
    }
    else if (kind === 'stop') { const s = ss[(Math.random() * ss.length) | 0]; goals.push(this.stopGoalFor(s)); at = s; }
    else {
      const e = (Math.random() * 4) | 0, s = rnd(-20, 18), dur = kind === 'smoke' ? rnd(18, 36) : rnd(6, 14);
      for (let i = 0; i < (kind === 'smoke' ? 2 : 1); i++) { const g = this.shopGoal(bi, bj, kind as 'shop' | 'smoke', dur, e, s + i * 1.6); if (g) goals.push(g); }
      if (goals.length) at = { x: goals[0].dx, z: goals[0].dz };
    }
    for (const g of goals) {
      let best: Ped | null = null, bd = 100 * 100;
      for (const p of this.ps.peds) {
        if (p.state !== 'walk' || p.act !== 'none' || p.mode !== 'ring' || p.group || p.jog || p.inc || (p.goal && p.goal.phase !== 0)) continue;
        const d = (p.position.x - at.x) ** 2 + (p.position.z - at.z) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      if (!best) { if (g.seat) g.seat.taken = false; continue; }
      if (best.goal?.seat) best.goal.seat.taken = false;
      best.goal = g; best.hops = 0;
      this.ps.reanchor(best);
    }
  },

  /** discover cafe table sets (obstacle circles with r = 1.05) near the player and turn them into two seats each */
  scanCafes(this: PedBehaviors) {
    const pp = this.ps.focus, c0 = Math.floor(pp.x / OBST_CELL), c1 = Math.floor(pp.z / OBST_CELL);
    for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) {
      const arr = sidewalkObstacles(c0 + a, c1 + b);
      for (let i = 0; i < arr.length; i += 3) {
        if (Math.abs(arr[i + 2] - 1.05) > 0.03) continue;
        const x = arr[i], z = arr[i + 1], k = Math.round(x * 2) * 100003 + Math.round(z * 2);
        if (this.cafeSeen.has(k)) continue;
        this.cafeSeen.add(k);
        const bi = Math.floor(x / P), bj = Math.floor(z / P);
        if (bi < -HALF || bi >= HALF || bj < -HALF || bj >= HALF || this.benches.length > 600) continue;
        const th = Math.random() * Math.PI * 2;
        for (const sg of [1, -1]) {
          const dx = Math.cos(th) * sg, dz = Math.sin(th) * sg;
          this.benches.push({ x: x + dx * 0.85, y: SLAB, z: z + dz * 0.85, yaw: Math.atan2(-dx, -dz), bi, bj, taken: false, cafe: true });
        }
      }
    }
  },
  obstacleCount(this: PedBehaviors) {
    const pp = this.ps.focus, c0 = Math.floor(pp.x / OBST_CELL), c1 = Math.floor(pp.z / OBST_CELL);
    let n = 0;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) n += sidewalkObstacles(c0 + a, c1 + b).length / 3;
    return n;
  },

  /** live inspection: activity / mode counts plus how many seed sites exist near the player */
  debugCounts(this: PedBehaviors) {
    this.ensure();
    const pp = this.ps.focus, acts: Record<string, number> = {}, modes: Record<string, number> = {};
    for (const p of this.ps.peds) { acts[p.act] = (acts[p.act] ?? 0) + 1; modes[p.mode] = (modes[p.mode] ?? 0) + 1; }
    const cnt = (arr: { x: number; z: number }[], lo: number, hi: number) => arr.filter((a) => { const d = Math.hypot(a.x - pp.x, a.z - pp.z); return d >= lo && d <= hi; }).length;
    const sites = (lo: number, hi: number) => ({
      benches: cnt(this.benches, lo, hi), benchesFree: cnt(this.benches.filter((b) => !b.taken), lo, hi), busStops: cnt(this.stops, lo, hi),
      parks: cnt(this.game.city.parks, lo, hi), cones: cnt(this.cones, lo, hi),
    });
    const near = this.ps.peds.filter((p) => p.position.distanceToSquared(pp) < 3600);
    const cn = (f: (p: Ped) => boolean) => this.ps.peds.filter(f).length;
    return {
      total: this.ps.peds.length, acts, modes, nearActive: near.filter((p) => this.isActive(p)).length, nearTotal: near.length,
      deficit: this.deficit, queue: this.queue.length, shows: this.shows.length, relax: this.ps.relaxT, benchTotal: this.benches.length, cafeSeats: this.benches.filter((b) => b.cafe).length, kiosks: this.kiosks.length, stopTotal: this.stops.length,
      sitesWithin60: sites(0, 60), sitesSpawnAnnulus: sites(55, 195), joggers: this.ps.peds.filter((p) => p.jog).length,
      avoiding: cn((p) => Math.abs(p.steerCur) > 0.06), sitting: cn((p) => p.act === 'sit'), cafeSeated: cn((p) => p.act === 'sit' && !!p.seat?.cafe),
      browsing: cn((p) => p.act === 'stand' && p.standKind === 'shop'), queueing: cn((p) => p.act === 'stand' && p.standKind === 'queue'),
      pendingShop: this.ps.peds.filter((p) => p.goal?.kind === 'shop').length, pendingQueue: this.ps.peds.filter((p) => p.goal?.kind === 'queue').length,
      volleyball: cn((p) => p.act === 'play' && p.standKind === 'volley'), catching: cn((p) => p.standKind === 'catch'), shore: cn((p) => p.standKind === 'shore'), waders: cn((p) => p.standKind === 'wader'),
      fairGoers: cn((p) => p.home?.id === -1), sunbathing: cn((p) => p.act === 'sunbathe'), beachVisible: this.ps.peds.filter((p) => p.position.z > 500 && p.position.distanceToSquared(pp) < 150 * 150).length,
      towels: this.ps.beach.towels?.length ?? 0, beachActive: this.ps.beach.active, cap: this.ps.cap, frameMs: +this.ps.ft.toFixed(1),
      dancing: this.ps.peds.filter((p) => p.model.dancing && p.dnK !== 3).length, handsUp: this.ps.peds.filter((p) => p.model.dancing && p.dnK === 3).length, uniformed: this.ps.peds.filter((p) => p.role !== '').length,
      firefightReacting: this.ps.fire.reacting, takingCover: this.ps.fire.covering, clerkIds: this.ps.interior.rooms.filter((r) => !!this.ps.interior.clerkOf(r.id)).map((r) => r.id),
      clerks: this.ps.interior.clerks, interiorPatrons: this.ps.interior.patrons, fairPier: this.ps.night.fair, clubbers: this.ps.night.clubbers, drinkers: this.ps.night.drinkers,
      obstacleCirclesNear: this.obstacleCount(), rural: this.ps.rural.count, umbrellas: cn((p) => !!p.umb),
    };
  },

};
export type FillMethods = typeof fillMethods;
