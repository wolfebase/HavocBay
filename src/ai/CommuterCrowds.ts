/**
 * S534 — Commuter crowds: the rush-hour timetable.
 *
 * Uses the existing pedestrian system only (no new characters, no new draw
 * calls for people): at 07:30-09:00 and 17:00-18:30, groups of four
 * 'business' peds spawn at Bayline transit hubs — the tram stations of
 * TramLine (z = -82) and the bus stops recomputed from the route table in
 * BusNetwork — and walk fixed two-leg grid routes to another hub. The
 * leader waits 3-6 s at the crossing corner before turning, followers
 * track in side-by-side slots through the existing group-follow code, and
 * leaders carry a briefcase (some followers a shopping bag). Density
 * falls to zero outside the windows: tracked leaders finish their route
 * and become ordinary ring walkers.
 */
import { PLAT_Z, STATION_X } from '../systems/TramLine';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Pedestrians } from './Pedestrians';
import type { PedBehaviors } from './PedBehaviors';
import type { Ped } from './PedTypes';
import type { Group, SpawnReq } from './PedCommon';
import { mats } from '../render/Mats';

interface Hub { x: number; z: number; axis: 'x' | 'z'; line: number; name: string; }
interface Pt { x: number; z: number; cross: boolean; }
interface RouteState {
  pts: Pt[]; i: number; waitT: number; waiting: boolean; done: boolean;
}

// BusNetwork routes: { axis, a, b, line }, stops at fractions .2/.5/.8, side +-11 m.
const BUS_ROUTES = [
  { axis: 'x' as const, a: -246, b: 246, line: 0 },
  { axis: 'z' as const, a: -164, b: 246, line: 164 },
  { axis: 'x' as const, a: -492, b: -164, line: 82 },
  { axis: 'x' as const, a: -164, b: 328, line: 410 },
];
const MAX_GROUPS = 6;
const GROUP_SIZE = 4;
const OFF = 11; // sidewalk offset from a road centre

function buildHubs(): Hub[] {
  const hubs: Hub[] = [];
  for (const x of STATION_X) hubs.push({ x, z: PLAT_Z, axis: 'x', line: -82, name: 'tram ' + x });
  for (const r of BUS_ROUTES) {
    for (const frac of [0.2, 0.5, 0.8]) {
      const along = (Math.floor((r.a + (r.b - r.a) * frac) / 82) + 0.5) * 82; // as in BusNetwork
      hubs.push({
        x: r.axis === 'x' ? along : r.line - OFF,
        z: r.axis === 'x' ? r.line - OFF : along,
        axis: r.axis, line: r.line, name: 'bus ' + r.axis + r.line + ' @' + Math.round(along),
      });
    }
  }
  return hubs;
}

/** Two-leg Manhattan route between hubs, staying on the +-11 m sidewalk offset. */
function buildRoute(a: Hub, b: Hub): Pt[] {
  const pts: Pt[] = [];
  if (a.axis === 'x' && b.axis === 'x') {
    // same road family: walk along a's offset, then step across to b's offset
    pts.push({ x: b.x, z: a.z, cross: Math.abs(a.line - b.line) > 40 });
    pts.push({ x: b.x, z: b.z, cross: false });
  } else if (a.axis === 'z' && b.axis === 'z') {
    pts.push({ x: a.x, z: b.z, cross: Math.abs(a.line - b.line) > 40 });
    pts.push({ x: b.x, z: b.z, cross: false });
  } else if (a.axis === 'x') {
    // walk along x to the crossing of b's road, turn, then walk along z to b
    pts.push({ x: b.line - OFF, z: a.z, cross: true });
    pts.push({ x: b.x, z: b.z, cross: false });
  } else {
    pts.push({ x: a.x, z: b.line - OFF, cross: true });
    pts.push({ x: b.x, z: b.z, cross: false });
  }
  return pts;
}

export class CommuterCrowds implements System {
  static anchor = { x: 0, z: 0, r: 600 };
  private ps: Pedestrians | null = null;
  private beh: PedBehaviors | null = null;
  private hubs = buildHubs();
  private tracked = new Map<Ped, RouteState>();
  private props = new Map<Ped, THREE.Mesh>();
  private propPool: THREE.Mesh[] = [];
  private propGeo = new THREE.BoxGeometry(0.34, 0.26, 0.09);
  private tickT = 0;
  private spawnT = 0;
  private inWindow = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).commuters = this;
  }

  dispose() {
    this.disposed = true;
    for (const p of Array.from(this.props.keys())) this.detachProp(p);
    this.tracked.clear();
    delete (this.game as any).commuters;
  }

  debug() {
    let commuters = 0;
    if (this.ps) for (const p of this.ps.peds) if ((p as any)._commuter) commuters++;
    return {
      active: this.inWindow || this.tracked.size > 0,
      visible: commuters > 0,
      commuters,
      groups: this.tracked.size,
      window: this.inWindow ? 'rush' : 'off',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ready(): boolean {
    if (this.disposed) return false;
    if (!this.ps) {
      const ps = (this.game as any).pedestrians as Pedestrians | undefined;
      if (!ps?.beh) return false;
      this.ps = ps; this.beh = ps.beh;
    }
    return true;
  }

  update(dt: number) {
    if (!this.ready()) return;
    const h = this.game.gfx.timeOfDay;
    this.inWindow = (h >= 7.5 && h < 9) || (h >= 17 && h < 18.5);
    this.tickT -= dt;
    if (this.tickT > 0) return;
    this.tickT = 0.25;
    this.advanceLeaders();
    this.sweepProps();
    if (!this.inWindow || this.tracked.size >= MAX_GROUPS) return;
    this.spawnT -= 0.25;
    if (this.spawnT > 0) return;
    this.spawnT = 3 + Math.random() * 3;
    this.trySpawnGroup();
  }

  /** Advance tracked leaders: crossing waits, next leg, arrival at the far hub. */
  private advanceLeaders() {
    const ps = this.ps!, beh = this.beh!;
    for (const [leader, st] of Array.from(this.tracked)) {
      if (!ps.peds.includes(leader) || !leader.alive) { this.tracked.delete(leader); continue; }
      if (st.waiting) {
        st.waitT -= 0.25;
        if (st.waitT <= 0) { st.waiting = false; this.nextLeg(leader, st); }
        continue;
      }
      // still walking a leg: goTo's arrive callback advances us, so nothing to do here
      if (st.done) { this.tracked.delete(leader); this.detachProp(leader); }
    }
  }

  private nextLeg(leader: Ped, st: RouteState) {
    const ps = this.ps!, beh = this.beh!;
    if (st.i >= st.pts.length) {
      // arrived: queue at the destination hub for a few seconds, then rejoin the ring
      st.done = true;
      const yaw = Math.atan2(leader.position.x - st.pts[st.pts.length - 1].x, leader.position.z - st.pts[st.pts.length - 1].z);
      beh.setAct(leader, 'wait', 6 + Math.random() * 4, yaw);
      this.tracked.delete(leader);
      this.detachProp(leader);
      return;
    }
    const pt = st.pts[st.i++];
    const arrive = (p: Ped) => {
      if (!this.tracked.has(p)) return; // group was cleared
      if (pt.cross && st.i < st.pts.length) {
        // crossing corner: hold 3-6 s before turning onto the other road
        st.waiting = true;
        st.waitT = 3 + Math.random() * 3;
        this.beh!.setAct(p, 'wait', st.waitT, Math.atan2(st.pts[st.i].x - p.position.x, st.pts[st.i].z - p.position.z));
      } else {
        this.nextLeg(p, st);
      }
    };
    ps.goTo(leader, pt.x, pt.z, arrive, 1.45);
  }

  private trySpawnGroup() {
    const ps = this.ps!, beh = this.beh!;
    const pp = this.game.player.position;
    // origin hub nearest-ish to the player but still inside spawn range
    let origin: Hub | null = null, od = 1e9;
    for (const hub of this.hubs) {
      const d = (hub.x - pp.x) ** 2 + (hub.z - pp.z) ** 2;
      if (d < od && d < 600 * 600) { od = d; origin = hub; }
    }
    if (!origin) return;
    let dest: Hub = origin;
    for (let k = 0; k < 8 && dest === origin; k++) dest = this.hubs[(Math.random() * this.hubs.length) | 0];
    if (dest === origin) return;
    const pts = buildRoute(origin, dest);
    // destination must stay inside the city grid
    if (Math.abs(pts[pts.length - 1].x) > 487 || Math.abs(pts[pts.length - 1].z) > 487) return;
    if (ps.peds.length >= ps.cap - 4 || beh.queue.length > 6) return;
    if (!ps.canSpawnAt(origin.x, origin.z)) return;
    const yaw = Math.atan2(pts[0].x - origin.x, pts[0].z - origin.z);
    const st: RouteState = { pts, i: 0, waitT: 0, waiting: false, done: false };
    let leaderRef: Ped | null = null;
    const grp: Group = { leader: null as unknown as Ped, members: [] };
    const req: SpawnReq = {
      x: origin.x, z: origin.z, yaw, kind: 'business', expire: this.game.time + 6,
      setup: (p) => {
        (p as any)._commuter = 1;
        p.kind = 'business';
        p.speed = 1.35 + Math.random() * 0.15;
        grp.leader = p; grp.members.push(p); p.group = grp; p.gi = 0;
        leaderRef = p;
        this.tracked.set(p, st);
        this.attachProp(p, true);
        this.nextLeg(p, st);
      },
    };
    beh.queue.push(req);
    // followers in side-by-side slots, spawned alongside the leader
    for (let i = 1; i < GROUP_SIZE; i++) {
      const side = i % 2 === 1 ? 1 : -1;
      // side-by-side slot: perpendicular to the leader's heading, slightly behind
      const rx = Math.cos(yaw) * 0.95 * side, rz = -Math.sin(yaw) * 0.95 * side;
      beh.queue.push({
        x: origin.x + rx - Math.sin(yaw) * 0.15 * i,
        z: origin.z + rz - Math.cos(yaw) * 0.15 * i,
        yaw, kind: 'business', expire: this.game.time + 6,
        setup: (m) => {
          (m as any)._commuter = 1;
          m.kind = 'business';
          if (grp.leader && grp.leader !== m) {
            m.group = grp; grp.members.push(m); m.gi = i; m.mode = 'follow';
          }
          if (Math.random() < 0.45) this.attachProp(m, false);
        },
      });
    }
    void leaderRef;
  }

  private attachProp(p: Ped, caseProp: boolean) {
    const hand = p.model.object.getObjectByName('hand_l') ?? p.model.object.getObjectByName('hand_r');
    if (!hand) return;
    const m = this.propPool.pop() ?? new THREE.Mesh(this.propGeo, mats.std({ color: caseProp ? 0x5a3a22 : 0xd23a3a, roughness: 0.7 }));
    m.material = mats.std({ color: caseProp ? 0x5a3a22 : 0xd23a3a, roughness: 0.7 });
    m.position.set(0, -0.14, 0.03);
    m.castShadow = false;
    m.matrixAutoUpdate = true;
    hand.add(m);
    this.props.set(p, m);
  }

  private detachProp(p: Ped) {
    const m = this.props.get(p);
    if (!m) return;
    this.props.delete(p);
    m.parent?.remove(m);
    this.propPool.push(m);
  }

  private sweepProps() {
    const ps = this.ps!;
    for (const p of Array.from(this.props.keys())) {
      if (!ps.peds.includes(p)) this.detachProp(p);
    }
  }
}
