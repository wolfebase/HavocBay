import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game } from '../core/Game';
import type { Act, Ped } from './PedTypes';
import type { Pedestrians } from './Pedestrians';
import type { ClipKey, LookKind } from '../entities/CharacterModel';
import * as LY from '../world/Layout';
import { LAKE } from '../world/Parks';
import { signalAt } from '../world/Props';
import { globalUniforms } from '../render/Gfx';
import { OBST_CELL, sidewalkObstacles } from '../world/SidewalkObstacles';

import { P, HALF, EXT, RH, INNER, WALL, CS, SLAB, INWARD, rnd, angDiff, clampB, ringSnap, edgePoint, blockOf, key, CHAT, CHEER, type Bench, type Goal, type Group, type Show, type SpawnReq } from './PedCommon';
import { siteMethods, type SiteMethods } from './PedSites';
import { fillMethods, type FillMethods } from './PedFill';
import { propMethods, type PropMethods } from './PedProps';
export * from './PedCommon';

const BARK_SOUND_DIST = 110; // bus 'bark' (audio) only within this of camera/player

/** Goals, idle activities, groups, weather props and ambient site spawning for the pedestrian system. */
export class PedBehaviors {
  benches: Bench[] = [];
  stops: { x: number; z: number; bi: number; bj: number; e: number }[] = [];
  cones: THREE.Vector3[] = [];
  kiosks: { x: number; z: number; bi: number; bj: number }[] = [];
  cafeSeen = new Set<number>();
  cafeScan = 0;
  parkBlocks = new Set<number>();
  shows: Show[] = [];
  queue: SpawnReq[] = [];
  deficit = false;
  qCool = { shop: 0, queue: 0, cafe: 0 };
  /** quota diagnostics (see quotaDebug) */
  qd = { replaced: 0, shop: { cand: 0, walkers: 0, assigned: 0, spawned: 0, spawnQueued: 0, inView: 0, noSpot: 0, capFull: 0, queueFull: 0 }, queue: { cand: 0, walkers: 0, assigned: 0, spawned: 0, spawnQueued: 0, inView: 0, noSpot: 0, capFull: 0, queueFull: 0 }, cafe: { cand: 0, walkers: 0, assigned: 0, spawned: 0, spawnQueued: 0, inView: 0, noSpot: 0, capFull: 0, queueFull: 0 } };
  built = false;
  rainEpisode = 0;
  raining = false;
  slow = 0;
  chatCd = 4;
  umbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
  umbMesh: THREE.InstancedMesh | null = null;
  umbPeds: (Ped | null)[] = [];
  umbTok = new THREE.Object3D();
  umbM = new THREE.Matrix4(); umbQ = new THREE.Quaternion(); umbP = new THREE.Vector3(); umbS = new THREE.Vector3(1, 1, 1);
  umbUp = new THREE.Vector3(0, 1, 0); umbC = new THREE.Color();
  phoneGeo = new THREE.BoxGeometry(0.07, 0.012, 0.14);
  phoneMat = new THREE.MeshStandardMaterial({ color: 0x15181d, roughness: 0.3, emissive: 0x5a86c8, emissiveIntensity: 0.6 });
  phonePool: THREE.Mesh[] = [];

  constructor(public game: Game, public ps: Pedestrians) {}

  get tod() { return this.game.gfx.timeOfDay; }
  get rain() { return this.game.gfx.wx.rain; }

  // ------------------------------------------------------------------ static data
  ensure() {
    if (this.built) return;
    this.built = true;
    const city = this.game.city;
    for (const pk of city.parks) this.parkBlocks.add(key(blockOf(pk.x), blockOf(pk.z)));
    // bus stops are registered as non-small props (not in city.props): read the batch matrices instead
    const bs = city.propBatches.get('busStop');
    if (bs) for (const m of bs.mats) {
      const x = m.elements[12], z = m.elements[14], bi = Math.floor(x / P), bj = Math.floor(z / P);
      if (bi < -HALF || bi >= HALF || bj < -HALF || bj >= HALF) continue;
      this.stops.push({ x, z, bi, bj, e: ringSnap(bi, bj, x, z, 0).e });
    }
    for (const pr of city.props) {
      const bi = Math.floor(pr.position.x / P), bj = Math.floor(pr.position.z / P);
      if (bi < -HALF || bi >= HALF || bj < -HALF || bj >= HALF) continue;
      const { x, z } = pr.position, cx = (bi + 0.5) * P, cz = (bj + 0.5) * P;
      if (pr.type === 'bench') {
        const park = this.parkBlocks.has(key(bi, bj));
        let yaw: number;
        if (park) {
          const lake = LAKE.r > 0 && Math.hypot(x - LAKE.x, z - LAKE.z) < 30;
          yaw = Math.atan2((lake ? LAKE.x : cx) - x, (lake ? LAKE.z : cz) - z);
        } else yaw = INWARD[ringSnap(bi, bj, x, z, 0).e] + Math.PI;
        this.benches.push({ x, y: Math.max(pr.position.y, SLAB), z, yaw, bi, bj, taken: false });
      }
      else if (pr.type === 'newsbox') this.kiosks.push({ x, z, bi, bj });
      else if ((pr.type === 'cone' || pr.type === 'barrier' || pr.type === 'workFence') && this.cones.length < 400) this.cones.push(pr.position);
    }
  }

  isPark(bi: number, bj: number) { return this.parkBlocks.has(key(bi, bj)); }
  nearConstruction(x: number, z: number, r = 28) {
    for (const c of this.cones) if (Math.abs(c.x - x) < r && Math.abs(c.z - z) < r) return true;
    return false;
  }
  normalBlock(bi: number, bj: number) {
    if (bi < -HALF || bi >= HALF || bj < -HALF || bj >= HALF) return false;
    return LY.fixedBlockKind(bi, bj) === null && !this.parkBlocks.has(key(bi, bj));
  }

  // ------------------------------------------------------------------ population shaping
  /** Fraction of the 40-ped budget wanted at this hour / weather. */
  densityK(): number {
    const h = this.tod;
    let k = h >= 8 && h < 19 ? 1 : h >= 19 && h < 20 ? 0.85 : h >= 20 || h < 3 ? 0.7 : h < 5 ? 0.22 : 0.55;
    const r = this.rain;
    if (r > 0.8) k *= 0.3;
    else if (r > 0.3) k *= 0.55;
    else if (this.game.gfx.wx.fog > 0.7) k *= 0.8;
    return k;
  }
  /** Probabilistic district filter for spawn spots (nightlife concentrates in Neon Strip, 3-5 am is empty). */
  spawnAccept(x: number, z: number): boolean {
    const h = this.tod, dk = this.game.city.districtAt(x, z).key;
    let w = 1;
    if (h >= 20 || h < 3) w = dk === 'neon' ? 1 : dk === 'beach' ? 0.55 : 0.28;
    else if (h >= 3 && h < 5) w = dk === 'neon' ? 0.35 : 0.1;
    else if (h < 8) w = 0.6;
    return Math.random() < w;
  }
  lookFor(x: number, z: number): LookKind {
    const h = this.tod, dk = this.game.city.districtAt(x, z).key, r = Math.random();
    const night = h >= 20 || h < 4, rush = (h >= 7 && h < 10) || (h >= 16 && h < 19);
    if (this.nearConstruction(x, z) && h >= 6 && h < 19 && r < 0.6) return 'worker';
    switch (dk) {
      case 'docks': return r < (night ? 0.4 : 0.15) ? 'gang' : r < 0.6 ? 'worker' : 'casual';
      case 'downtown': return r < (rush || (h >= 11.5 && h < 14.5) ? 0.6 : 0.3) ? 'business' : 'casual';
      case 'neon': return night && r < 0.14 ? 'gang' : r < 0.1 ? 'business' : 'casual';
      case 'beach': return r < 0.7 ? 'beach' : 'casual';
      case 'midtown': return r < (rush ? 0.3 : 0.14) ? 'business' : r < 0.2 ? 'worker' : 'casual';
      default: return r < 0.07 ? 'beach' : r < 0.12 ? 'worker' : 'casual';
    }
  }

  // ------------------------------------------------------------------ goals
  assign(p: Ped) {
    p.goal = null; p.hops = 0;
    if (p.jog) return;
    this.ensure();
    const raining = this.rain > 0.3, night = this.tod >= 21 || this.tod < 4, r = Math.random();
    const bi = clampB(p.bi + Math.round(rnd(-2.4, 2.4))), bj = clampB(p.bj + Math.round(rnd(-2.4, 2.4)));
    if (r < 0.22 && !raining) { p.goal = this.benchGoal(p); }
    else if (r < 0.34) p.goal = this.stopGoal(p);
    else if (r < 0.62) p.goal = this.shopGoal(bi, bj, 'shop', rnd(6, 14));
    else if (r < (night ? 0.72 : 0.68)) p.goal = this.shopGoal(bi, bj, 'smoke', rnd(18, 36));
    else if (r < 0.8 && !raining) p.goal = this.parkGoal(p);
  }
  benchGoal(p: Ped): Goal | null {
    let best: Bench | null = null, bd = 1e9;
    for (let k = 0; k < 10 && this.benches.length; k++) {
      const b = this.benches[(Math.random() * this.benches.length) | 0];
      if (b.taken) continue;
      const d = Math.max(Math.abs(b.bi - p.bi), Math.abs(b.bj - p.bj));
      if (d <= 3 && d < bd) { bd = d; best = b; }
    }
    return best ? this.benchGoalFor(best) : null;
  }
  benchGoalFor(best: Bench): Goal {
    best.taken = true;
    const sn = ringSnap(best.bi, best.bj, best.x, best.z, 0);
    return { kind: 'bench', bi: best.bi, bj: best.bj, edge: sn.e, s: sn.s, dx: best.x, dz: best.z, yaw: best.yaw, dur: rnd(25, 80), phase: 0, seat: best };
  }
  stopGoal(p: Ped): Goal | null {
    let best: (typeof this.stops)[number] | null = null, bd = 1e9;
    for (const s of this.stops) {
      const d = Math.max(Math.abs(s.bi - p.bi), Math.abs(s.bj - p.bj));
      if (d <= 3 && d + Math.random() < bd) { bd = d + Math.random(); best = s; }
    }
    return best ? this.stopGoalFor(best) : null;
  }
  stopGoalFor(best: (typeof this.stops)[number]): Goal {
    const along = best.e === 0 || best.e === 2 ? [1, 0] : [0, 1], o = (Math.random() < 0.5 ? -1 : 1) * rnd(1.4, 2.2);
    const sn = ringSnap(best.bi, best.bj, best.x, best.z, 0);
    return { kind: 'busstop', bi: best.bi, bj: best.bj, edge: best.e, s: sn.s + o, dx: best.x + along[0] * o, dz: best.z + along[1] * o, yaw: INWARD[best.e] + Math.PI, dur: rnd(15, 45), phase: 0 };
  }
  shopGoal(bi: number, bj: number, kind: 'shop' | 'smoke', dur: number, e = (Math.random() * 4) | 0, s = rnd(-22, 22)): Goal | null {
    if (!this.normalBlock(bi, bj)) return null;
    const d = edgePoint(bi, bj, e, s, WALL);
    return { kind, bi, bj, edge: e, s, dx: d.x, dz: d.z, yaw: INWARD[e], dur, phase: 0 };
  }
  parkGoal(p: Ped): Goal | null {
    const list = this.game.city.parks.filter((k) => Math.abs(blockOf(k.x) - p.bi) <= 3 && Math.abs(blockOf(k.z) - p.bj) <= 3);
    if (!list.length) return null;
    const k = list[(Math.random() * list.length) | 0];
    for (let t = 0; t < 6; t++) {
      const x = k.x + rnd(-17, 17), z = k.z + rnd(-17, 17);
      if (this.game.city.isWater(x, z) || Math.hypot(x - LAKE.x, z - LAKE.z) < LAKE.r + 2) continue;
      const bi = blockOf(k.x), bj = blockOf(k.z), sn = ringSnap(bi, bj, x, z, 0);
      return { kind: 'park', bi, bj, edge: sn.e, s: sn.s, dx: x, dz: z, yaw: rnd(-Math.PI, Math.PI), dur: rnd(10, 30), phase: 0 };
    }
    return null;
  }

  /** Goal point reached (phase 1): start the matching activity. */
  begin(p: Ped) {
    const g = p.goal;
    p.arrive = null; p.speedOv = 0;
    if (!g) { this.ps.reanchor(p); return; }
    if (g.kind === 'bench') {
      p.seat = g.seat ?? null;
      p.position.x = g.dx; p.position.z = g.dz;
      this.setAct(p, 'sit', g.dur, g.yaw, 'sit');
      p.yaw = g.yaw;
    } else if (g.kind === 'busstop') this.setAct(p, 'wait', g.dur, g.yaw);
    else this.setAct(p, 'stand', g.dur, g.yaw);
    p.standKind = g.kind;
    p.goal = null;
  }

  setAct(p: Ped, act: Act, dur: number, yaw: number | null, clip: ClipKey | null = null) {
    p.state = 'idle'; p.act = act; p.actT = dur; p.lookYaw = yaw; p.clip = clip; p.cur = 0; p.cd = rnd(2, 5);
    p.mode = 'ring'; p.arrive = null; p.speedOv = 0; p.cross = null;
  }

  freeProps(p: Ped) {
    p.inc = null; if (!p.group) p.model.partner = null;
    if (p.seat) { p.seat.taken = false; p.seat = null; }
    if (p.goal?.seat) { p.goal.seat.taken = false; }
    if (p.phone) this.removePhone(p);
    if (p.show) { p.show.aud = Math.max(0, p.show.aud - 1); if (p.show.performer === p) p.show.performer = null; p.show = null; }
  }

  /** Drop whatever the ped was doing (scared / hit / despawned). Does not choose a new task. */
  interrupt(p: Ped) {
    this.freeProps(p);
    if (p.model.dancing && !p.hands) p.model.dance(0);
    p.act = 'none'; p.clip = null; p.hold = false; p.lookYaw = null; p.goal = null; p.arrive = null; p.speedOv = 0; p.cross = null; p.final = false;
    if (p.group) this.leaveGroup(p);
  }
  /** Activity finished normally: pick another goal and walk back onto the sidewalk ring. */
  end(p: Ped) {
    this.freeProps(p);
    p.act = 'none'; p.clip = null; p.hold = false; p.lookYaw = null;
    this.ps.resume(p);
  }
  leaveGroup(p: Ped) {
    const g = p.group;
    p.group = null; p.model.partner = null;
    if (!g) return;
    const i = g.members.indexOf(p);
    if (i >= 0) g.members.splice(i, 1);
    if (g.leader === p) for (const m of g.members) if (m.mode === 'follow') { m.group = null; this.ps.reanchor(m); }
    if (p.mode === 'follow') { p.mode = 'ring'; }
  }

  /** 20 % of ring walkers travel as a pair / trio: followers keep a side-by-side slot next to the leader. */
  maybeGroup(leader: Ped) {
    if (leader.jog || Math.random() > 0.3) return;
    const n = Math.random() < 0.7 ? 1 : 2;
    const grp: Group = { leader, members: [leader] };
    leader.group = grp;
    const f = { x: Math.sin(leader.yaw), z: Math.cos(leader.yaw) }, rt = { x: f.z, z: -f.x };
    for (let i = 1; i <= n; i++) {
      const side = i === 1 ? 1 : -1;
      const sx = leader.position.x + rt.x * 0.95 * side, sz = leader.position.z + rt.z * 0.95 * side;
      this.queue.push({
        x: sx, z: sz, yaw: leader.yaw, kind: leader.kind, expire: this.game.time + 4,
        setup: (m) => { m.group = grp; grp.members.push(m); m.gi = i; m.mode = 'follow'; m.kind = leader.kind; m.model.partner = leader.model.object; leader.model.partner = m.model.object; },
      });
    }
  }

  /** Follower slot tracking. Returns the ground speed to walk at. */
  follow(p: Ped, dt: number): number {
    const g = p.group, L = g?.leader;
    const bad = !g || !L || !L.alive || L === p || L.state === 'tumble' || L.state === 'down' || L.state === 'dead' || L.state === 'getup' || L.state === 'flee' || !this.ps.peds.includes(L);
    if (bad) { if (g) this.leaveGroup(p); p.mode = 'ring'; this.ps.reanchor(p); return 0; }
    const side = p.gi === 1 ? 1 : -1, lf = Math.sin(L.yaw), lz = Math.cos(L.yaw);
    const stand = L.act === 'stand' && L.standKind === 'smoke';
    const off = stand ? 1.5 : 0.95;
    const tx = L.position.x + lz * off * side - lf * 0.15, tz = L.position.z - lf * off * side - lz * 0.15;
    const dx = tx - p.position.x, dz = tz - p.position.z, d = Math.hypot(dx, dz);
    p.clip = L.act === 'sit' && d < 0.5 ? 'sit' : null;
    if (d < 0.3 || (d < 0.8 && L.cur < 0.2)) {
      const want = stand ? Math.atan2(L.position.x - p.position.x, L.position.z - p.position.z) : L.yaw;
      p.yaw += angDiff(p.yaw, want) * Math.min(1, 6 * dt);
      p.cur *= 0.5;
      return 0;
    }
    p.yaw += angDiff(p.yaw, Math.atan2(dx, dz)) * Math.min(1, 9 * dt);
    return Math.min(4.2, Math.max(0.3, L.cur * 0.9 + d * 1.6));
  }

  // ------------------------------------------------------------------ activity state machine (state 'idle', act != none)
  tick(p: Ped, dt: number) {
    p.actT -= dt;
    if (p.lookYaw !== null && !p.hold) p.yaw += angDiff(p.yaw, p.lookYaw) * Math.min(1, 5 * dt);
    p.cd -= dt;
    switch (p.act) {
      case 'waitcross': {
        if (p.cd <= 0) {
          p.cd = 0.3;
          const c = p.cross;
          if (!c || this.canCross(c.axis, c.ix, c.iz) || p.actT < -40) this.ps.startCross(p);
        }
        return;
      }
      case 'sit':
        if (p.actT <= 0) this.end(p);
        return;
      case 'stand': case 'wait':
        if (p.cd <= 0 && p.lookYaw !== null) { p.cd = rnd(3, 7); if (Math.random() < 0.4) p.lookYaw += rnd(-0.7, 0.7); }
        if (p.actT <= 0) this.end(p);
        return;
      case 'sunbathe':
        if (p.actT <= 0) { this.interrupt(p); this.ps.wakeUp(p); }
        return;
      case 'perform':
        if (p.cd <= 0) { p.cd = rnd(5, 10); p.clip = p.clip === 'aim' ? 'idle' : 'aim'; }
        if (p.actT <= 0) this.end(p);
        return;
      case 'watch':
        if (p.cd <= 0) {
          p.cd = rnd(8, 16);
          const pp = this.game.player.position;
          if (Math.random() < 0.5 && p.position.distanceToSquared(pp) < 900) this.say(p, CHEER[(Math.random() * CHEER.length) | 0]);
        }
        if (p.actT <= 0) this.end(p);
        return;
      case 'shelter':
        if (p.actT <= 0 && this.rain < 0.2) this.end(p);
        return;
      case 'cower': case 'film': case 'gather': case 'look': case 'angry':
        if (p.actT <= 0) { if (p.act === 'cower') this.ps.panic(p, p.position.x - this.game.player.position.x, p.position.z - this.game.player.position.z, rnd(5, 8)); else this.end(p); }
        return;
      case 'play':
        if (p.cd <= 0) { p.cd = rnd(1.4, 3.5); 
          // volleyball rally: jump / arm-swing (punch) bursts, alternating with idle; catch: aim (throwing arm) bursts
          if (p.clip) { p.clip = null; p.cd = rnd(0.7, 1.6); } else { p.clip = p.standKind === 'catch' ? 'aim' : Math.random() < 0.55 ? 'jump' : 'punch'; p.cd = rnd(0.7, 1.1); }
        }
        if (p.actT <= 0) this.end(p);
        return;
      case 'fight': return; // driven by Crowd
      default: p.act = 'none';
    }
  }

  say(p: Ped, text: string) {
    const cam = this.game.gfx?.camera?.position;
    const pl = this.game.player?.position;
    const near = (q: { x: number; y: number; z: number } | undefined) =>
      q ? Math.hypot(p.position.x - q.x, p.position.y - q.y, p.position.z - q.z) <= BARK_SOUND_DIST : false;
    if (!near(cam) && !near(pl)) return;
    this.game.bus.emit('bark', { text, position: new THREE.Vector3(p.position.x, p.position.y + 2.05, p.position.z) });
  }

  canCross(axis: 'x' | 'z', ix: number, iz: number): boolean {
    const t = globalUniforms.uTime.value;
    // need the cars on the crossed road to be red now and still red in ~6 s (crossing takes ~9 s at a brisk walk)
    return signalAt(axis, ix, iz, t) === 'red' && signalAt(axis, ix, iz, t + 6) === 'red';
  }

  // ------------------------------------------------------------------ weather props + periodic chores
  update(dt: number) {
    this.updateUmbrellas();
    this.chatCd -= dt;
    this.slow -= dt;
    if (this.slow > 0) return;
    this.slow = 1;
    this.shows = this.shows.filter((s) => s.performer || s.aud > 0 || this.game.time - s.t < 8);
    this.fillNear();
    if (this.cafeScan-- <= 0) { this.cafeScan = 3; this.ensure(); this.scanCafes(); }
    const raining = this.rain > 0.3;
    if (raining && !this.raining) this.rainEpisode++;
    this.raining = raining;
    const pp = this.game.player.position;
    for (const p of this.ps.peds) {
      if (p.state === 'tumble' || p.state === 'down' || p.state === 'dead' || p.state === 'getup') continue;
      if (raining) {
        if (p.rainSeen !== this.rainEpisode) {
          p.rainSeen = this.rainEpisode;
          const free = p.act === 'none' && p.mode === 'ring' && !p.group && p.state === 'walk';
          if (free && Math.random() < 0.32) { this.runForCover(p); continue; }
          if (p.act !== 'sunbathe' && p.act !== 'sit' && Math.random() < 0.65) this.addUmbrella(p);
        }
      } else if (p.umb && Math.random() < 0.3) this.removeUmbrella(p);
      if (p.act === 'sit' && raining && !p.umb && Math.random() < 0.15) this.addUmbrella(p);
    }
    // small talk near the player (walking groups + standing circles)
    if (this.chatCd <= 0) {
      for (const p of this.ps.peds) {
        const chatty = (p.group && p.group.leader === p && p.group.members.length > 1 && p.state === 'walk') || (p.act === 'stand' && p.standKind === 'smoke');
        if (!chatty || p.position.distanceToSquared(pp) > 26 * 26 || Math.random() > 0.3) continue;
        this.say(p, CHAT[(Math.random() * CHAT.length) | 0]);
        this.chatCd = rnd(7, 14);
        break;
      }
    }
    // passers-by stop to watch a street performer
    for (const s of this.shows) {
      if (!s.performer || s.aud >= 7) continue;
      for (const p of this.ps.peds) {
        if (p.act !== 'none' || p.mode !== 'ring' || p.group || p.state !== 'walk' || p.jog || Math.random() > 0.12) continue;
        if (Math.abs(p.position.x - s.x) > 16 || Math.abs(p.position.z - s.z) > 16) continue;
        const a = s.yaw + rnd(-1.3, 1.3) , r = rnd(3.2, 4.6), tx = s.x + Math.sin(a) * r, tz = s.z + Math.cos(a) * r;
        this.ps.goTo(p, tx, tz, (q) => this.setAct(q, 'watch', rnd(10, 30), Math.atan2(s.x - q.position.x, s.z - q.position.z)));
        s.aud++; p.show = s;
        break;
      }
    }
  }

  runForCover(p: Ped) {
    const sn = ringSnap(p.bi, p.bj, p.position.x, p.position.z, 0);
    const along = sn.e === 0 || sn.e === 2 ? [1, 0] : [0, 1], o = (Math.random() < 0.5 ? -1 : 1) * rnd(4, 14);
    const d = edgePoint(p.bi, p.bj, sn.e, Math.max(-24, Math.min(24, sn.s + o)), WALL);
    void along;
    this.ps.goTo(p, d.x, d.z, (q) => this.setAct(q, 'shelter', rnd(12, 30), INWARD[sn.e] + Math.PI), 3.2);
  }

  /** called when a ped is returned to the pool */
  cleanup(p: Ped) {
    this.interrupt(p);
    this.removeUmbrella(p);
    p.group = null;
  }
}

export interface PedBehaviors extends SiteMethods, FillMethods, PropMethods {}
Object.assign(PedBehaviors.prototype, siteMethods, fillMethods, propMethods);
