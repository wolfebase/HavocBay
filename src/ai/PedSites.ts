import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Act, Ped } from './PedTypes';
import type { ClipKey, LookKind } from '../entities/CharacterModel';
import type { PedBehaviors } from './PedBehaviors';
import * as LY from '../world/Layout';
import { LAKE } from '../world/Parks';
import { OBST_CELL, sidewalkObstacles } from '../world/SidewalkObstacles';
import { P, HALF, EXT, RH, INNER, WALL, CS, SLAB, INWARD, rnd, angDiff, clampB, ringSnap, edgePoint, blockOf, key, CHAT, CHEER, type Bench, type Goal, type Group, type Show, type SpawnReq } from './PedCommon';


/** Ambient site spawning: people already doing something when they appear (mixed into PedBehaviors.prototype; `this` is the PedBehaviors instance). */
export const siteMethods = {
  // ------------------------------------------------------------------ ambient site spawning (people already doing something)
  pickSite(this: PedBehaviors): SpawnReq | null {
    this.ensure();
    const h = this.tod, rain = this.rain, night = h >= 20 || h < 4;
    const tries: [() => SpawnReq | null, number][] = [
      [() => this.siteBench(), rain < 0.3 ? 3 : 0],
      [() => this.siteStop(), 2],
      [() => this.siteStand(false), 3],
      [() => this.siteStand(true), night ? 3 : 1.2],
      [() => this.siteVolley(), h >= 9 && h < 19 && rain < 0.2 ? 3 : 0],
      [() => this.siteFair(), h >= 19 || h < 1 ? 3 : 0],
      [() => this.sitePhoto(), h >= 8 && h < 20 && rain < 0.3 ? 1.4 : 0],
      [() => this.sitePerform(), h >= 10 && h < 22 && rain < 0.2 ? 1.2 : 0],
      [() => this.siteSunbathe(), h >= 9.5 && h < 18 && rain < 0.15 ? 5 : 0],
      [() => this.siteBeachLine(), rain < 0.5 ? 3 : 0],
      [() => this.siteWork(), h >= 7 && h < 18 ? 2.5 : 0],
    ];
    for (let n = 0; n < 3; n++) {
      let tot = 0;
      for (const t of tries) tot += t[1];
      let r = Math.random() * tot;
      for (const t of tries) { if ((r -= t[1]) < 0) { const q = t[0](); if (q) return q; break; } }
    }
    return null;
  },
  actCount(this: PedBehaviors, a: Act) { let n = 0; for (const p of this.ps.peds) if (p.act === a) n++; return n; },
  free(this: PedBehaviors, x: number, z: number) { return this.ps.canSpawnAt(x, z); },
  req(this: PedBehaviors, x: number, z: number, yaw: number, kind: LookKind, setup: (p: Ped) => void): SpawnReq {
    return { x, z, yaw, kind, setup, expire: this.game.time + 3 };
  },
  siteBench(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus;
    const cand = this.benches.filter((q) => !q.taken && Math.abs(q.x - pp.x) < 140 && Math.abs(q.z - pp.z) < 140);
    const b = cand[(Math.random() * cand.length) | 0];
    if (!b || !this.free(b.x, b.z) || !this.spawnAccept(b.x, b.z)) return null;
    b.taken = true;
    return this.req(b.x, b.z, b.yaw, this.lookFor(b.x, b.z), (p) => {
      p.seat = b; p.standKind = 'bench';
      this.setAct(p, 'sit', rnd(25, 90), b.yaw, 'sit');
    });
  },
  siteStop(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus;
    const cand = this.stops.filter((q) => Math.abs(q.x - pp.x) < 140 && Math.abs(q.z - pp.z) < 140 && this.occupancy(q.x, q.z) < 3);
    const s = cand[(Math.random() * cand.length) | 0];
    if (!s) return null;
    const along = s.e === 0 || s.e === 2 ? [1, 0] : [0, 1], o = (Math.random() < 0.5 ? -1 : 1) * rnd(1.4, 2.2);
    const x = s.x + along[0] * o, z = s.z + along[1] * o;
    if (!this.free(x, z) || !this.spawnAccept(x, z)) return null;
    const n = Math.random() < 0.4 ? 2 : 1, yaw = INWARD[s.e] + Math.PI;
    for (let i = 1; i < n; i++) this.queue.push(this.req(x + along[0] * -o * 0.5 * i, z + along[1] * -o * 0.5 * i, yaw, this.lookFor(x, z), (p) => this.setAct(p, 'wait', rnd(15, 50), yaw)));
    return this.req(x, z, yaw, this.lookFor(x, z), (p) => this.setAct(p, 'wait', rnd(15, 50), yaw));
  },
  /** shop-window gazers / smoking circles (2-3 people) on a random sidewalk */
  siteStand(this: PedBehaviors, group: boolean): SpawnReq | null {
    const pp = this.ps.focus;
    const bi = blockOf(pp.x + rnd(-110, 110)), bj = blockOf(pp.z + rnd(-110, 110));
    if (!this.normalBlock(bi, bj)) return null;
    const e = (Math.random() * 4) | 0, s = rnd(-20, 20), d = edgePoint(bi, bj, e, s, WALL), yaw = INWARD[e];
    if (!this.free(d.x, d.z) || !this.spawnAccept(d.x, d.z)) return null;
    const kind = this.lookFor(d.x, d.z), dur = rnd(18, 45);
    const along = e === 0 || e === 2 ? [1, 0] : [0, 1];
    if (!group) return this.req(d.x, d.z, yaw, kind, (p) => { p.standKind = 'shop'; this.setAct(p, 'stand', rnd(3, 9), yaw); });
    const night = this.tod >= 20 || this.tod < 4, dk = this.game.city.districtAt(d.x, d.z).key;
    const gang = night && (dk === 'docks' || dk === 'neon') && Math.random() < 0.6;
    const n = gang ? 3 : 2 + (Math.random() < 0.3 ? 1 : 0), look: LookKind = gang ? 'gang' : kind;
    // circle facing each other, centred a step out from the wall
    const cx = d.x - Math.sin(yaw) * 0.9, cz = d.z - Math.cos(yaw) * 0.9;
    let first: Ped | null = null; // they look at each other while they talk
    for (let i = 0; i < n; i++) {
      const o = (i - (n - 1) / 2) * 1.5, x = cx + along[0] * o, z = cz + along[1] * o;
      const face = i === 0 ? Math.atan2(cx + along[0] * 1.5 - x, cz + along[1] * 1.5 - z) : Math.atan2(cx - x, cz - z);
      const r = this.req(x, z, face, look, (p) => { p.standKind = 'smoke'; this.setAct(p, 'stand', dur * rnd(0.85, 1.15), face); if (first && first.alive) { p.model.partner = first.model.object; first.model.partner = p.model.object; } else first = p; });
      if (i === 0) var lead = r; else this.queue.push(r);
    }
    return lead!;
  },
  sitePerform(this: PedBehaviors): SpawnReq | null {
    if (this.shows.length || this.actCount('perform')) return null;
    const pp = this.ps.focus;
    const list = this.game.city.parks.filter((k) => k.kind !== 'central' && Math.hypot(k.x - pp.x, k.z - pp.z) < 150);
    const k = list[(Math.random() * list.length) | 0];
    if (!k) return null;
    let x = 0, z = 0, ok = false;
    for (let n = 0; n < 8 && !ok; n++) { x = k.x + rnd(-14, 14); z = k.z + rnd(-14, 14); ok = this.ps.canSpawnAt(x, z, 30) && !this.game.city.isWater(x, z); }
    if (!ok) return null;
    const yaw = rnd(-Math.PI, Math.PI), show: Show = { x, z, yaw, aud: 0, performer: null, t: this.game.time };
    this.shows.push(show);
    const nAud = 3 + ((Math.random() * 3) | 0);
    for (let i = 0; i < nAud; i++) {
      const a = yaw + (i / (nAud - 1) - 0.5) * 2.6, r = rnd(3.2, 4.4), ax = x + Math.sin(a) * r, az = z + Math.cos(a) * r;
      this.queue.push(this.req(ax, az, a + Math.PI, 'casual', (p) => { show.aud++; p.show = show; this.setAct(p, 'watch', rnd(40, 120), a + Math.PI); }));
    }
    return this.req(x, z, yaw + Math.PI, 'casual', (p) => {
      show.performer = p; p.show = show;
      this.setAct(p, 'perform', rnd(120, 300), yaw + Math.PI, 'aim');
    });
  },
  /** tourist photographing a landmark (or the skyline) with a raised phone */
  sitePhoto(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus, city = this.game.city;
    const ls = city.landmarks.filter((l) => Math.abs(l.position.x - pp.x) < 140 && Math.abs(l.position.z - pp.z) < 140);
    const l = ls[(Math.random() * ls.length) | 0];
    if (!l) return null;
    const a = rnd(0, Math.PI * 2), r = rnd(14, 30), x = l.position.x + Math.sin(a) * r, z = l.position.z + Math.cos(a) * r;
    const bi = blockOf(x), bj = blockOf(z);
    if (Math.abs(x) < LY.EXTENT && Math.abs(z) < LY.EXTENT && !this.isPark(bi, bj)) return null; // in the city grid only on park lots (avoid building lots)
    if (!this.free(x, z) || city.isWater(x, z)) return null;
    const yaw = Math.atan2(l.position.x - x, l.position.z - z);
    return this.req(x, z, yaw, 'casual', (p) => { this.setAct(p, 'film', rnd(25, 50), yaw, 'aim'); this.addPhone(p); });
  },
  /** 2v2 beach volleyball at the three courts */
  siteVolley(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus;
    if (pp.z < 380) return null;
    const cs: [number, number][] = [[-300, 546], [270, 546], [640, 546]];
    const c = cs.filter((q) => Math.abs(q[0] - pp.x) < 170)[0];
    if (!c || this.ps.peds.some((q) => q.act === 'play' && Math.abs(q.position.x - c[0]) < 10)) return null;
    const spots: [number, number, number][] = [[-1.6, -3.6, 0], [1.6, -3.6, 0], [-1.6, 3.6, Math.PI], [1.6, 3.6, Math.PI]];
    const mk = ([ox, oz, yaw]: [number, number, number]) => this.req(c[0] + ox, c[1] + oz, yaw, 'beach', (p) => { this.setAct(p, 'play', rnd(70, 160), yaw); p.standKind = 'volley'; });
    if (!this.free(c[0], c[1] - 3.6)) return null;
    for (let i = 1; i < 4; i++) this.queue.push(mk(spots[i]));
    return mk(spots[0]);
  },
  /** night-time fair-goers wandering the pier midway */
  siteFair(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus;
    if (Math.abs(pp.x - 150) > 200 || pp.z < 480) return null;
    const x = rnd(145, 158), z = rnd(702, 744);
    if (!this.free(x, z)) return null;
    if (this.ps.peds.filter((q) => q.home?.id === -1).length >= 6) return null;
    const home = { x: 152, z: 723, hx: 6, hz: 21, face: null, id: -1 };
    return this.req(x, z, rnd(-3, 3), 'casual', (p) => { p.home = home; p.speed = rnd(0.8, 1.1); this.ps.rural.next(p); });
  },
  siteSunbathe(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus;
    if (pp.z < 380 || this.actCount('sunbathe') >= 6) return null;
    const bars = [-205, 455].filter((b) => Math.abs(b - pp.x) < 170);
    const bar = bars.length && Math.random() < 0.55 ? bars[(Math.random() * bars.length) | 0] : null; // lounge by the beach bars
    const x = bar !== null ? bar + rnd(-16, 16) : Math.max(-380, Math.min(380, pp.x + rnd(-120, 120)));
    const z = bar !== null ? rnd(LY.BEACH_Z + 6, 546) : rnd(LY.BEACH_Z + 10, LY.shoreZ(x) - 12);
    if (!this.free(x, z)) return null;
    const yaw = rnd(-Math.PI, Math.PI);
    return this.req(x, z, yaw, 'beach', (p) => this.ps.lieDown(p, rnd(90, 240), yaw));
  },
  siteBeachLine(this: PedBehaviors): SpawnReq | null {
    const pp = this.ps.focus;
    if (pp.z < 380) return null;
    const x = Math.max(-420, Math.min(420, pp.x + rnd(-120, 120))), z = (LY.OUTER + LY.BEACH_Z) / 2;
    if (!this.free(x, z)) return null;
    const jog = (this.tod < 10 || (this.tod >= 17 && this.tod < 20) || Math.random() < 0.3) && this.ps.peds.filter((q) => q.jog).length < 4;
    return this.req(x, z, 0, jog ? 'beach' : this.lookFor(x, z), (p) => {
      p.mode = 'line'; p.jog = jog; p.speed = jog ? rnd(2.7, 3.2) : rnd(1.0, 1.3);
      p.tx = Math.max(-440, Math.min(440, x + (Math.random() < 0.5 ? -1 : 1) * rnd(60, 160))); p.tz = z;
      p.lx = Math.max(-440, Math.min(440, x - Math.sign(p.tx - x) * rnd(60, 160))); p.lz = z;
      p.goal = null;
    });
  },
  siteWork(this: PedBehaviors): SpawnReq | null {
    if (!this.cones.length) return null;
    const c = this.cones[(Math.random() * this.cones.length) | 0];
    const x = c.x + rnd(-1.6, 1.6), z = c.z + rnd(-1.6, 1.6);
    if (!this.free(x, z)) return null;
    const yaw = Math.atan2(c.x - x, c.z - z);
    return this.req(x, z, yaw, 'worker', (p) => { p.standKind = 'shop'; this.setAct(p, 'stand', rnd(12, 40), yaw); });
  },

};
export type SiteMethods = typeof siteMethods;
