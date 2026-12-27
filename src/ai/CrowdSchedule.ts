/**
 * S19 — City crowds by time of day. A density director over the existing
 * Pedestrians system (no new characters, no new draw calls for people):
 *
 *  - Wraps PedBehaviors.densityK() / spawnAccept() (instance methods only,
 *    originals kept as fallback) with a district x hour profile: commuter
 *    rush 08:00 + 17:30 in Crown Heights, lunch crowd at Midline, nightlife
 *    on the Neon Strip 21:00-02:00, dawn joggers on Sunset Shore, and a
 *    near-empty city at 04:00.
 *  - Injects extra people through beh.queue (the sanctioned SpawnReq
 *    channel Pedestrians.trySpawn drains first) when the player's district
 *    is in a busy window but few peds are actually nearby: friend groups
 *    of 2-4 (followers in side-by-side slots), bus-stop / crossing waiters,
 *    phone users, shopping-bag carriers, beach joggers at dawn.
 *  - Shopping bags are pooled meshes hung on the left hand, cleaned up
 *    when their ped leaves the pool; phone retries ride the existing
 *    beh.addPhone. Far peds keep the CharacterModel LOD system.
 *  - A small HUD chip reports the live schedule; a toast fires when the
 *    hour band changes. Tick is throttled to 2 Hz, budget +0.3 ms.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Pedestrians } from './Pedestrians';
import type { PedBehaviors } from './PedBehaviors';
import type { Ped } from './PedTypes';
import type { LookKind } from '../entities/CharacterModel';
import { P, HALF, clampB, ringSnap, type Group, type SpawnReq } from './PedCommon';

interface Profile { density: number; accept: number; group: number; phone: number; bag: number; jog: number; wait: number; label: string; }
type DistrictKey = string;

const BAG_COLORS = [0xd23a3a, 0x2f5fd0, 0xe0b020, 0x2f9a5a, 0x8a3fc0, 0xe8e2d0];

function inBand(h: number, a: number, b: number): boolean {
  return a <= b ? h >= a && h < b : h >= a || h < b; // wrap bands like 21:00-02:00
}

export class CrowdSchedule implements System {
  private ps: Pedestrians;
  private beh: PedBehaviors;
  private origDensityK: () => number;
  private origSpawnAccept: (x: number, z: number) => boolean;
  private tickT = 0;
  private injectT = 0;
  private lastLabel = '';
  private lastDistrict = '';
  private active = false;
  private nearCount = 0;
  private groups = 0;
  private phones = 0;
  private bags = 0;
  private injected = 0;
  private waiters = 0;
  private joggers = 0;
  private curDensity = 1;
  private curAccept = 1;
  private chip: HTMLDivElement;
  private bagGeo: THREE.BoxGeometry;
  private bagMats: THREE.MeshStandardMaterial[];
  private bagPool: THREE.Mesh[] = [];
  private bagHolders = new Set<Ped>();
  private profCacheKey = '';
  private profCache: Profile | null = null;

  constructor(private game: Game) {
    (game as any).crowdSchedule = this;
    this.ps = (game as any).pedestrians as Pedestrians;
    this.beh = this.ps.beh;
    this.origDensityK = this.beh.densityK.bind(this.beh);
    this.origSpawnAccept = this.beh.spawnAccept.bind(this.beh);
    const sched = this;
    // Instance-only wraps: the core ped system keeps working if we are removed.
    this.beh.densityK = () => sched.origDensityK() * sched.profileFor(game.city.districtAt(game.player.position.x, game.player.position.z).key, game.gfx.timeOfDay).density;
    this.beh.spawnAccept = (x: number, z: number) => {
      let a = sched.profileFor(game.city.districtAt(x, z).key, game.gfx.timeOfDay).accept;
      const rain = game.gfx.wx.rain;
      if (rain > 0.6) a *= 0.55; else if (rain > 0.3) a *= 0.8;
      return Math.random() < a;
    };
    this.bagGeo = new THREE.BoxGeometry(0.24, 0.32, 0.09);
    this.bagMats = BAG_COLORS.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }));
    this.chip = document.createElement('div');
    this.chip.id = 'crowd-schedule';
    this.chip.style.cssText = 'position:fixed;left:14px;bottom:118px;font-family:Rajdhani,sans-serif;font-size:13px;font-weight:700;letter-spacing:1.5px;color:#ffe9c4;text-shadow:0 0 8px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:29;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.chip);
  }

  /** District x hour profile. density multiplies the core densityK(). Cached per district + 15-min band. */
  profileFor(key: DistrictKey, h: number): Profile {
    const ck = key + '|' + Math.floor(h / 0.25);
    if (ck === this.profCacheKey && this.profCache) return this.profCache;
    const prof = this.computeProfile(key, h);
    this.profCacheKey = ck; this.profCache = prof;
    return prof;
  }

  private computeProfile(key: DistrictKey, h: number): Profile {
    const base = (density: number, accept: number, group = 0.22, phone = 0.14, bag = 0.08, jog = 0, wait = 0.3, label = 'DAY'): Profile =>
      ({ density, accept, group, phone, bag, jog, wait, label });
    // Dead of night: almost nobody anywhere, a few Neon stragglers.
    if (inBand(h, 3.4, 5.2)) {
      return key === 'neon' ? base(0.3, 0.25, 0.1, 0.15, 0, 0, 0.1, 'LATE NIGHT') : base(0.16, 0.08, 0.05, 0.08, 0, 0, 0.05, 'DEAD OF NIGHT');
    }
    if (key === 'downtown') {
      if (inBand(h, 7.4, 9.6) || inBand(h, 17, 19)) return base(1.35, 1, 0.38, 0.46, 0.1, 0, 0.55, 'COMMUTER RUSH');
      if (inBand(h, 11.4, 14.4)) return base(1.2, 0.95, 0.42, 0.3, 0.2, 0, 0.35, 'LUNCH');
      if (inBand(h, 19, 21)) return base(0.95, 0.85, 0.3, 0.25, 0.1, 0, 0.3, 'EVENING');
      if (inBand(h, 21, 3.4)) return base(0.8, 0.6, 0.28, 0.25, 0.02, 0, 0.2, 'NIGHT');
      return base(1, 0.9, 0.24, 0.16, 0.08, 0, 0.3, 'DAY');
    }
    if (key === 'midtown') {
      if (inBand(h, 11.4, 14.4)) return base(1.3, 1, 0.5, 0.32, 0.45, 0, 0.35, 'MIDLINE MARKET LUNCH');
      if (inBand(h, 7.4, 9.6) || inBand(h, 17, 19)) return base(1.15, 0.95, 0.35, 0.4, 0.12, 0, 0.45, 'COMMUTER RUSH');
      if (inBand(h, 21, 3.4)) return base(0.55, 0.35, 0.15, 0.18, 0.02, 0, 0.1, 'NIGHT');
      if (inBand(h, 5.2, 7.4)) return base(0.7, 0.55, 0.2, 0.2, 0.06, 0, 0.2, 'EARLY');
      return base(1, 0.9, 0.24, 0.15, 0.1, 0, 0.3, 'DAY');
    }
    if (key === 'neon') {
      if (inBand(h, 21, 2.4)) return base(1.3, 1, 0.42, 0.35, 0.02, 0, 0.15, 'NIGHTLIFE');
      if (inBand(h, 2.4, 3.4)) return base(0.5, 0.4, 0.15, 0.2, 0.02, 0, 0.1, 'NIGHT');
      if (inBand(h, 19, 21)) return base(1.1, 0.9, 0.35, 0.3, 0.04, 0, 0.2, 'EVENING');
      if (inBand(h, 11.4, 14.4)) return base(1.05, 0.9, 0.3, 0.25, 0.1, 0, 0.25, 'LUNCH');
      return base(0.9, 0.8, 0.22, 0.15, 0.06, 0, 0.25, 'DAY');
    }
    if (key === 'beach') {
      if (inBand(h, 5.2, 7.6)) return base(1.15, 0.95, 0.2, 0.1, 0.05, 0.7, 0.1, 'DAWN JOG');
      if (inBand(h, 9.5, 18.5)) return base(1.1, 0.95, 0.35, 0.2, 0.18, 0.15, 0.15, 'BEACH DAY');
      if (inBand(h, 18.5, 21)) return base(1, 0.85, 0.3, 0.2, 0.1, 0.1, 0.15, 'GOLDEN HOUR');
      return base(0.7, 0.5, 0.2, 0.15, 0.02, 0, 0.1, 'NIGHT');
    }
    if (key === 'docks') {
      if (inBand(h, 6.5, 18.5)) return base(1.05, 0.9, 0.18, 0.12, 0.03, 0, 0.3, 'SHIFT WORK');
      return base(0.6, 0.45, 0.15, 0.12, 0.02, 0, 0.2, 'NIGHT');
    }
    // suburbs / anything else
    if (inBand(h, 21, 3.4)) return base(0.55, 0.35, 0.15, 0.15, 0.02, 0, 0.1, 'NIGHT');
    if (inBand(h, 5.2, 7.4)) return base(0.7, 0.55, 0.2, 0.2, 0.06, 0, 0.2, 'EARLY');
    if (inBand(h, 7.4, 9.6) || inBand(h, 17, 19)) return base(1.1, 0.9, 0.35, 0.35, 0.2, 0.05, 0.4, 'SCHOOL RUN');
    if (inBand(h, 11.4, 14.4)) return base(1.1, 0.9, 0.38, 0.2, 0.35, 0, 0.25, 'LUNCH');
    return base(0.95, 0.85, 0.24, 0.15, 0.12, 0, 0.3, 'DAY');
  }

  debug() {
    const d = this.game.city.districtAt(this.game.player.position.x, this.game.player.position.z);
    return {
      active: this.active, visible: this.active && this.nearCount > 0,
      hour: +this.game.gfx.timeOfDay.toFixed(2), district: d.key, districtName: d.name,
      label: this.lastLabel, densityMult: +this.curDensity.toFixed(2), accept: +this.curAccept.toFixed(2),
      pedsTotal: this.ps.peds.length, near: this.nearCount, groups: this.groups, phones: this.phones,
      bags: this.bags, waiters: this.waiters, joggers: this.joggers, injected: this.injected,
      cap: this.ps.cap, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  update(dt: number) {
    this.tickT -= dt;
    if (this.tickT > 0) return;
    this.tickT = 0.5;
    this.active = true;
    const pp = this.game.player.position;
    if (Math.abs(pp.x) > 600 || Math.abs(pp.z) > 600) {
      this.active = false; this.nearCount = 0; this.groups = 0; this.phones = 0; this.bags = 0; this.waiters = 0; this.joggers = 0;
      this.chip.style.opacity = '0'; return;
    }
    let d: ReturnType<typeof this.game.city.districtAt>;
    try { d = this.game.city.districtAt(pp.x, pp.z); } catch { this.chip.style.opacity = '0'; return; }
    const h = this.game.gfx.timeOfDay;
    const prof = this.profileFor(d.key, h);
    this.curDensity = prof.density;
    this.curAccept = prof.accept;
    // One pass: counts near the player.
    this.nearCount = 0; this.groups = 0; this.phones = 0; this.bags = 0; this.waiters = 0; this.joggers = 0;
    const seenGroups = new Set<Group>();
    for (const p of this.ps.peds) {
      const dx = p.position.x - pp.x, dz = p.position.z - pp.z;
      if (dx * dx + dz * dz > 90 * 90) continue;
      this.nearCount++;
      if (p.group && !seenGroups.has(p.group)) { seenGroups.add(p.group); this.groups++; }
      if (p.phone) this.phones++;
      if (this.bagHolders.has(p)) this.bags++;
      if (p.act === 'wait' || p.act === 'waitcross') this.waiters++;
      if (p.jog) this.joggers++;
    }
    this.chip.textContent = `${prof.label} · ${d.name.toUpperCase()} · ${this.nearCount} NEARBY · ${this.groups} GROUPS`;
    this.chip.style.opacity = '1';
    const key = prof.label + '|' + d.key;
    if (key !== this.lastLabel) {
      if (this.lastLabel && /RUSH|LUNCH|NIGHTLIFE|DAWN/.test(prof.label)) {
        this.game.bus.emit('toast', { big: prof.label, small: `${d.name} is filling up` });
      }
      this.lastLabel = key;
      this.lastDistrict = d.key;
    }
    this.sweepBags();
    this.injectT -= 0.5;
    const busy = prof.density >= 1.1 || prof.jog >= 0.5;
    if (!busy) return;
    // Only top up when the street actually looks thin for the window.
    const want = prof.jog >= 0.5 ? 10 : prof.density >= 1.3 ? 22 : 16;
    if (this.nearCount >= want || this.injectT > 0 || this.beh.queue.length > 8 || this.ps.peds.length >= this.ps.cap) return;
    this.injectT = 1.2;
    if (prof.jog >= 0.5 && d.key === 'beach' && this.joggers < 3) this.injectJogger(pp, prof);
    else if (prof.wait >= 0.5 && Math.random() < 0.45) this.injectWaiter(pp, prof);
    else this.injectWalker(pp, prof);
  }

  /** A ring-side walker: friend group, phone, bag, or business speed by profile. */
  private injectWalker(pp: THREE.Vector3, prof: Profile) {
    for (let k = 0; k < 8; k++) {
      const ang = Math.random() * Math.PI * 2, r = 55 + Math.random() * 75;
      const x = pp.x + Math.cos(ang) * r, z = pp.z + Math.sin(ang) * r;
      if (Math.abs(x) > 487 || Math.abs(z) > 487) continue;
      const bi = clampB(Math.floor(x / P)), bj = clampB(Math.floor(z / P));
      const ring = ringSnap(bi, bj, x, z, -1.4 + Math.random() * 2.8);
      if (!this.ps.canSpawnAt(ring.x, ring.z) || !this.beh.spawnAccept(ring.x, ring.z)) continue;
      const kind: LookKind = prof.label.includes('RUSH') && Math.random() < 0.6 ? 'business' : this.beh.lookFor(ring.x, ring.z);
      const makeGroup = Math.random() < prof.group;
      const wantPhone = Math.random() < prof.phone;
      const wantBag = Math.random() < prof.bag;
      this.beh.queue.push({
        x: ring.x, z: ring.z, yaw: 0, kind, expire: this.game.time + 4,
        setup: (p) => {
          this.beh.assign(p);
          if (wantPhone) { this.beh.addPhone(p); if (!p.phone) (p as any)._crowdPhone = 1; p.speed = 0.75 + Math.random() * 0.2; }
          if (wantBag) (p as any)._crowdBag = 1;
          if (kind === 'business' && !wantPhone) p.speed = 1.25 + Math.random() * 0.2;
          if (makeGroup) this.makeGroup(p, 1 + ((Math.random() * 2) | 0)); // 1-2 followers: 2-3 people total
          else if (Math.random() < 0.2) this.beh.maybeGroup(p);
        },
      });
      this.injected++;
      return;
    }
  }

  /** Friend group of 2-4 total: leader + followers queued in side-by-side slots. */
  private makeGroup(leader: Ped, followers: number) {
    if (leader.jog) return;
    const grp: Group = { leader, members: [leader] };
    leader.group = grp;
    const fx = Math.sin(leader.yaw), fz = Math.cos(leader.yaw);
    const rt = { x: fz, z: -fx }; // right-hand axis
    for (let i = 1; i <= followers; i++) {
      const side = i % 2 === 1 ? 1 : -1;
      const sx = leader.position.x + rt.x * 0.95 * side, sz = leader.position.z + rt.z * 0.95 * side;
      this.beh.queue.push({
        x: sx, z: sz, yaw: leader.yaw, kind: leader.kind, expire: this.game.time + 4,
        setup: (m) => { m.group = grp; grp.members.push(m); m.gi = i; m.mode = 'follow'; m.kind = leader.kind; },
      });
    }
  }

  /** Bus-stop waiter, or a kerb-side crossing waiter when no stop is handy. */
  private injectWaiter(pp: THREE.Vector3, prof: Profile) {
    this.beh.ensure();
    let best: (typeof this.beh.stops)[number] | null = null, bd = 90 * 90;
    for (const s of this.beh.stops) {
      const d = (s.x - pp.x) ** 2 + (s.z - pp.z) ** 2;
      if (d > 16 && d < bd) { bd = d; best = s; }
    }
    if (best) {
      const g = this.beh.stopGoalFor(best);
      if (this.ps.canSpawnAt(g.dx, g.dz)) {
        this.beh.queue.push({
          x: g.dx, z: g.dz, yaw: g.yaw, kind: this.beh.lookFor(g.dx, g.dz), expire: this.game.time + 4,
          setup: (p) => { this.beh.setAct(p, 'wait', g.dur, g.yaw); if (Math.random() < prof.phone) this.beh.addPhone(p); },
        });
        this.injected++;
        return;
      }
    }
    // Crossing waiter: stand on a sidewalk corner, waitcross until the signal clears.
    const bi = clampB(Math.floor(pp.x / P)), bj = clampB(Math.floor(pp.z / P));
    const sx = Math.random() < 0.5 ? 1 : -1, sz = Math.random() < 0.5 ? 1 : -1;
    const useX = Math.random() < 0.5;
    const h = 29.75 + (Math.random() * 2.8 - 1.4);
    const cx = (bi + 0.5) * P + sx * h, cz = (bj + 0.5) * P + sz * h;
    const nbi = bi + (useX ? sx : 0), nbj = bj + (useX ? 0 : sz);
    if (nbi < -HALF || nbi >= HALF || nbj < -HALF || nbj >= HALF || !this.ps.canSpawnAt(cx, cz)) return;
    const tx = (nbi + 0.5) * P + (useX ? -sx : sx) * h, tz = (nbj + 0.5) * P + (useX ? sz : -sz) * h;
    const ix = bi + (sx > 0 ? 1 : 0), iz = bj + (sz > 0 ? 1 : 0);
    this.beh.queue.push({
      x: cx, z: cz, yaw: Math.atan2(tx - cx, tz - cz), kind: this.beh.lookFor(cx, cz), expire: this.game.time + 4,
      setup: (p) => {
        p.cross = { axis: (useX ? 'z' : 'x') as 'x' | 'z', ix, iz, tx, tz };
        this.beh.setAct(p, 'waitcross', 0, Math.atan2(tx - p.position.x, tz - p.position.z));
        if (Math.random() < prof.phone) this.beh.addPhone(p);
      },
    });
    this.injected++;
  }

  /** Dawn jogger on the Sunset Shore boardwalk / beach line. */
  private injectJogger(pp: THREE.Vector3, prof: Profile) {
    void prof;
    let x = 0, z = 0;
    for (let k = 0; k < 6; k++) {
      x = Math.max(-420, Math.min(420, pp.x + (Math.random() * 2 - 1) * 130));
      z = 508 + Math.random() * 8; // boardwalk band between OUTER and BEACH_Z
      if (this.ps.canSpawnAt(x, z)) break;
      if (k === 5) return;
    }
    this.beh.queue.push({
      x, z, yaw: Math.random() < 0.5 ? Math.PI / 2 : -Math.PI / 2, kind: 'beach', expire: this.game.time + 4,
      setup: (p) => {
        p.mode = 'line'; p.jog = true; p.speed = 2.7 + Math.random() * 0.5;
        p.tx = Math.max(-440, Math.min(440, x + (Math.random() < 0.5 ? -1 : 1) * (60 + Math.random() * 100))); p.tz = z;
        p.lx = Math.max(-440, Math.min(440, x - Math.sign(p.tx - x) * (60 + Math.random() * 100))); p.lz = z;
        p.goal = null;
      },
    });
    this.injected++;
  }

  /** Attach deferred phones / bags once models are ready; drop bags of released peds. */
  private sweepBags() {
    for (const p of this.ps.peds) {
      const anyP = p as any;
      if (anyP._crowdPhone && !p.phone) { this.beh.addPhone(p); if (p.phone) anyP._crowdPhone = 0; }
      if (anyP._crowdBag && !this.bagHolders.has(p) && this.attachBag(p)) anyP._crowdBag = 0;
    }
    for (const p of Array.from(this.bagHolders)) {
      if (!this.ps.peds.includes(p)) { this.detachBag(p); this.bagHolders.delete(p); }
    }
  }

  private attachBag(p: Ped): boolean {
    const hand = p.model.object.getObjectByName('hand_l') ?? p.model.object.getObjectByName('hand_r');
    if (!hand) return false;
    const m = this.bagPool.pop() ?? new THREE.Mesh(this.bagGeo, this.bagMats[(Math.random() * this.bagMats.length) | 0]);
    m.material = this.bagMats[(Math.random() * this.bagMats.length) | 0];
    m.position.set(0, -0.12, 0.02);
    m.castShadow = false;
    hand.add(m);
    (p as any)._bagMesh = m;
    this.bagHolders.add(p);
    return true;
  }

  private detachBag(p: Ped) {
    const m = (p as any)._bagMesh as THREE.Mesh | undefined;
    (p as any)._bagMesh = undefined;
    if (!m) return;
    m.parent?.remove(m);
    this.bagPool.push(m);
  }
}
