import * as THREE from 'three';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { present } from '../Actors';
import { O } from '../Objectives';
import type { Gate } from '../ObjectivesAir';
import type { MissionDef, Objective, Run } from '../types';
import { LAKE, MOUNT, lakeE } from '../../world/RuralLayout';
import { heatTo } from './airPlaces';
import { gatesAlong, nearMisses, nearestIdx, offMedian, pathLength, roadPts, routeFollower, seatCar, skywayPts, stuntRig, type P3 } from './countryKit';
import { jumpSession } from './jumpKit';
import { coursePts } from './courseKit';
import type { Game } from '../../core/Game';

/**
 * HOLLIS — countryside contact (Harrow Fields). Road trials on the outskirts polylines + two story jobs.
 * Coordinates: Mount Havoc Road climbs from the Ring at (-560,-724) to the summit lookout (-820,-1060, ~y 257);
 * Starlite Diner / Gullwing Fuel lot x 998..1082 z 112..168; Harrow Fields ≈ (1280, 0); reservoir ellipse
 * centre (250,-1080) r 190×120 at y 28, dam crest z=-960.
 */
const C = '#d9a25a';
const timed = (L: number, gold: number, silver: number, bronze: number) =>
  ({ gold: Math.round(L / gold), silver: Math.round(L / silver), bronze: Math.round(L / bronze), unit: 's' as const, lower: true });
const closed = (why: string): Objective[] => [O.custom(why, () => `${why} (outskirts not loaded)`)];
const beside = (pts: P3[] | null, i: number, off = 11) => {
  if (!pts) return { x: 0, z: 0 };
  const a = pts[Math.max(0, Math.min(pts.length - 1, i))], b = pts[Math.max(0, Math.min(pts.length - 1, i + 2))];
  const l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
  return { x: a[0] + ((b[2] - a[2]) / l) * off, z: a[2] - ((b[0] - a[0]) / l) * off };
};

/** the same line in the right-hand lane: the way down meets the uphill cars head on */
const keepRight = (p: P3[]): P3[] => p.map((q, i) => {
  const a = p[Math.max(0, i - 1)], b = p[Math.min(p.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
  return [q[0] - ((b[2] - a[2]) / l) * 2.2, q[1], q[2] + ((b[0] - a[0]) / l) * 2.2];
});

/** Timed checkpoint run along a polyline in a supplied car. Island-pack ready: pass any polyline. */
function roadRun(r: Run, def: MissionDef, path: P3[], o: { car: string; color: number; every: number; r: number; pace: [number, number, number]; text: string; nearMiss?: boolean; traffic?: (r: Run) => void }): Objective[] {
  const L = pathLength(path);
  def.medals = timed(L, ...o.pace);
  const gates: Gate[] = gatesAlong(path.slice(6), o.every, o.r);
  const car = () => r.vars.car as Vehicle | undefined;
  let cd = 3;
  const list: Objective[] = [
    O.call((r) => { r.vars.car = seatCar(r, o.car, path, 2, o.color); o.traffic?.(r); }),
    O.custom(() => `Get ready…  ${Math.ceil(cd)}`, (r, dt) => { cd -= dt; const v = car(); if (v && cd > 0.2) v.input.handbrake = true; return cd <= 0; }),
    O.call((r) => { r.vars.t0 = r.t; r.toast('GO!', def.title.toUpperCase()); }),
    O.all([
      O.flyThroughRings(gates, o.r, { text: o.text, craft: 'car', color: C }),
      O.keepVehicleHealthAbove(car, 5, 'CAR'),
      O.timer(Math.round(def.medals.bronze * 1.6), true),
      ...(o.nearMiss ? [nearMisses(150)] : []),
    ]),
    O.call((r) => {
      r.vars.score = r.t - r.vars.t0;
      if (r.vars.nmCash) r.bonus(`Near misses ×${r.vars.nm}`, r.vars.nmCash);
    }),
  ];
  return list;
}

function hillClimb(down: boolean): MissionDef {
  const def: MissionDef = {
    id: down ? 'downhill' : 'hill-climb', title: down ? 'Downhill' : 'Hill Climb', tag: down ? 'DOWNHILL' : 'HILL CLIMB', kind: 'trial', contact: 'hollis',
    giver: down ? { x: -798, z: -1038 } : { x: -560, z: -706 }, requires: ['test-drive'],
    blurb: down ? 'Mount Havoc Road, summit to the Ring. Dodge the uphill traffic for combo cash.' : 'Mount Havoc Road, Ring to the summit lookout, against the clock.',
    reward: { cash: 2400, respect: 100 }, medals: down ? { gold: 113, silver: 139, bronze: 191, unit: 's', lower: true } : { gold: 128, silver: 161, bronze: 218, unit: 's', lower: true }, // about 3 km (roadRun sets the exact times)
    bot: { cruise: down ? 22 : 25 }, // eighty bends: the test bot takes them at a club racer's pace (and must be up within its 150 s)
    intro: [down ? 'Gravity does the work. You just have to not die.' : "Eighty bends to the top. Don't count them, just take them."],
    travel: (g) => { const p = roadPts(g, 'Mount Havoc Road'); return beside(p, down ? (p?.length ?? 1) - 4 : 2); },
    course: (g) => { const p = roadPts(g, 'Mount Havoc Road'); return p ? { kind: 'car', pts: coursePts(down ? keepRight(p.slice().reverse()) : p) } : null; },
    build(r) {
      const pts = roadPts(r.game, 'Mount Havoc Road');
      if (!pts) return closed('Mount Havoc Road is closed');
      const path = down ? pts.slice().reverse() : pts;
      const traffic = (r: Run) => {
        // a handful of cars crawling uphill in their own lane: obstacles + near-miss fodder
        const top = new THREE.Vector3(MOUNT.x, 0, MOUNT.z);
        for (const k of [0.18, 0.32, 0.46, 0.6, 0.74, 0.88]) {
          const i = Math.floor(pts.length * k), a = pts[i], b = pts[Math.min(pts.length - 1, i + 2)];
          const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]), off = 2.4;
          r.actors.spawnCar(k < 0.5 ? 'sedan' : 'van', { x: a[0] + Math.cos(yaw) * -off, z: a[2] + Math.sin(yaw) * off, y: a[1] + 0.2, yaw }, { drive: { goal: top, cruise: 9 } });
        }
      };
      return roadRun(r, def, path, { car: 'sports', color: down ? 0x1b6fd1 : 0xd9a25a, every: 180, r: 6.5, pace: down ? [27, 22, 16] : [24, 19, 14], text: down ? 'Downhill — through the gates' : 'Hill climb — through the gates', nearMiss: down, traffic: down ? traffic : undefined });
    },
  };
  return def;
}

/** Full lap: Ring north arc west → Skyway east → Skyway Link → Ring north arc back west to the start. */
function ringLap(g: Game): P3[] | null {
  const ring = roadPts(g, 'Bayline Ring'), link = roadPts(g, 'Skyway Link');
  if (!ring || !link) return null;
  const s = nearestIdx(ring, 100, -730), e = nearestIdx(ring, 955, -630);
  const a = ring.slice(0, s + 1).reverse();
  const d = ring.slice(s, e + 1).reverse();
  // west join (rig-measured): the Ring's last sample (-606,-588) runs into the Skyway's median barrier (½ 5 × 0.45 × 0.35
  // slabs along z -588 from the nose at x -620 east; edge barriers at z -599.7 / -576.3 from x -620 too). So leave the
  // Ring 6 samples early (-625.8,-600.6), cross z -588 west of the nose and enter the eastbound half at z -582.
  // East end: Skyway Link lanes blended off the median.
  const MOUTH: P3[] = [[-627, 0, -594], [-626.5, 0, -588], [-622.5, 0.05, -583.5], [-612, 0.1, -582]];
  return [...a.slice(0, Math.max(1, a.length - 6)), ...MOUTH, ...skywayPts(-600, 630, 6), ...offMedian(link), ...d];
}
function ringRush(): MissionDef {
  const def: MissionDef = {
    id: 'ring-rush', title: 'Ring Rush', tag: 'RING RUSH', kind: 'trial', contact: 'hollis', giver: { x: 100, z: -712 }, requires: ['test-drive'],
    blurb: 'A flat-out lap: Bayline Ring, the Skyway and back. Near misses stack a combo.', reward: { cash: 3000, respect: 120 },
    medals: { gold: 80, silver: 95, bronze: 135, unit: 's', lower: true },
    bot: { cruise: 37 }, // 13 gates on open highway
    intro: ['One lap. Ring, Skyway, Ring. Thread the traffic close and I pay extra.'],
    travel: (g) => { const p = roadPts(g, 'Bayline Ring'); if (!p) return { x: 100, z: -712 }; return beside(p, nearestIdx(p, 100, -730), 14); },
    course: (g) => { const p = ringLap(g); return p ? { kind: 'car', pts: coursePts(p) } : null; },
    build(r) {
      const lap = ringLap(r.game);
      if (!lap) return closed('The Ring is closed');
      return roadRun(r, def, lap, { car: 'sports', color: 0xc21f1f, every: 260, r: 10, pace: [46, 38, 26], text: 'Ring Rush — full lap', nearMiss: true });
    },
  };
  return def;
}

/**
 * Reservoir Leap: a raised straight deck (stuntRig, ≈62 m) along z=-1080 from x≈622 west to a ramp on the lake's
 * east rim (lip x=452, terrain 56 there, then a cliff to the water at x≈435). Launch ≈66 m over water at 28: the lake
 * itself is the catch zone (flat, no damage). Score = horizontal distance from the lip at splashdown; short = the bank.
 * Terrain sampled offline (rural heightfield): run-up max 61 at x 540 → stilts 6–12 m.
 */
function damJump(): MissionDef {
  const LIP = { x: 452, z: -1080 }, LEN = 170, BANK = 18; // water starts ≈17 m past the lip
  const giver = { x: LIP.x + LEN + 10, z: LIP.z - 8 };
  return {
    id: 'dam-jump', title: 'Reservoir Leap', tag: 'STUNT JUMP', kind: 'trial', contact: 'hollis', giver, requires: ['test-drive'],
    blurb: 'A home-made stunt deck, one ramp, and the whole reservoir to land in. Three attempts, longest flight counts.', reward: { cash: 2500, respect: 110 },
    medals: { gold: 100, silver: 85, bronze: 65, unit: 'm', lower: false },
    intro: ["Built that rig myself. Mostly. Floor it, keep it straight, and don't lift."],
    travel: () => giver,
    build(r) {
      let inner: Objective | null = null;
      const lazy: Objective = {
        text: () => (inner ? (typeof inner.text === 'function' ? inner.text() : inner.text) : 'Hit the ramp flat out'),
        start(r) {
          const rig = stuntRig(r, LIP, { x: -1, z: 0 }, LEN, { clear: 1.5 });
          inner = jumpSession(r, rig, {
            car: 'sports', color: 0xffb020, tries: 3, cap: 40, boostCap: 47, zone: [-82, -52],
            land: (d, v) => (rig.along(v.position.x, v.position.z) > BANK + 6 ? d : `SHORT · ${d.toFixed(1)} m`),
            water: (v, d) => (lakeE(v.position.x, v.position.z) < 0.97 && v.position.y < LAKE.level + 0.6 ? Math.max(0.1, d) : null),
            soft: (along, side) => along > 1 && Math.abs(side) < 60,
          });
          inner.start?.(r);
        },
        update(r, dt) { return inner ? inner.update(r, dt) : false; },
        target: () => inner?.target?.() ?? null,
        meter: () => inner?.meter?.() ?? null,
      };
      return [lazy];
    },
  };
}

// ------------------------------------------------------------------ story
const DINER = { x: 1015, z: 135 };
const FARM = { x: 1280, z: 10 };
const LANTERN = { x: 339.5, z: 205 }; // Neon Strip sidewalk: Hollis's buyer
const CHECKPOINT = { x: 970, z: 200 };

export const COUNTRY_MISSIONS: MissionDef[] = [
  {
    id: 'summit-meet', title: 'Summit Meet', contact: 'hollis', giver: DINER, requires: ['tail-light'], par: 420,
    blurb: 'Tail a courier up Mount Havoc unseen, crash the meet, run.', reward: { cash: 9000, respect: 420 },
    intro: ["See the black Banshee by the pumps? Courier for the Ridge boys. He's meeting someone at the summit lookout.", "Follow him. Not too close, he's twitchy. Not too far, it's a big mountain. Then crash the party."],
    outro: "Ridge boys are gonna be sore about that. Good. They owe me a tractor.",
    build(r) {
      const guards: Gunman[] = [];
      let courier: Vehicle | null = null, follower: ReturnType<typeof routeFollower> | null = null, arrived = false;
      const summit = { x: MOUNT.x, z: MOUNT.z };
      const cpos = () => (present(courier) ? courier!.position : null);
      const meet = (r: Run) => {
        const g = r.game;
        if (present(courier)) r.actors.stopDriving(courier!);
        const c = present(courier) ? courier!.position : new THREE.Vector3(summit.x + 10, 0, summit.z + 10);
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2 + 0.4, x = summit.x + Math.cos(a) * 14, z = summit.z + Math.sin(a) * 14;
          guards.push(r.actors.spawnGunman(i === 0 ? c.x + 3 : x, i === 0 ? c.z + 3 : z, { hostile: true, accuracy: 0.32, range: 55, health: 80 }));
        }
        if (!present(courier)) courier = r.actors.spawnCar('sports', { x: c.x, z: c.z, y: g.city.heightAt(c.x, c.z) + 0.2, yaw: 0 }, { parked: true, color: 0x111111 });
      };
      return [
        O.call((r) => {
          r.vars.car = r.actors.spawnCar('suv', { x: DINER.x - 6, z: DINER.z - 12, y: r.game.city.heightAt(DINER.x - 6, DINER.z - 12) + 0.2, yaw: -Math.PI / 2 }, { parked: true, color: 0x6a5a3a });
          const cy = r.game.city.heightAt(1045, 122);
          courier = r.actors.spawnCar('sports', { x: 1045, z: 122, y: cy + 0.2, yaw: -Math.PI / 2 }, { parked: true, color: 0x111111 });
        }),
        O.enterVehicle(() => r.vars.car, 'Get in the Granite'),
        O.call((r) => { follower = routeFollower(r, () => courier, summit, { cruise: 19, aggression: 0.25 }); r.say("He's moving. Give him room."); }),
        O.all([
          O.custom('Tail the courier up Mount Havoc', (r, dt) => { arrived = follower!.tick(dt); return arrived; }, { target: () => cpos() }),
          O.stayNear(() => cpos(), 170, { grace: 9, reason: 'You lost the courier', warn: 'CLOSE THE GAP' }),
          O.stayAwayFrom(() => cpos(), 22, { grace: 4, reason: 'The courier spotted you', warn: 'BACK OFF — TOO CLOSE' }),
          O.custom('', () => (!present(courier) || courier!.destroyed ? 'You wrecked the courier before the meet' : false), { bg: true }),
        ]),
        O.call(meet),
        O.checkpoint('The meet', (r) => { guards.length = 0; courier = null; meet(r); }),
        O.say('Meet is on. Take them all.'),
        O.eliminate(() => guards, 'Ambush the meet at the summit lookout'),
        O.collect([{ x: summit.x + 4, z: summit.z + 4 }], "Grab the courier's case", { radius: 3 }),
        O.call((r) => { heatTo(r, 3); r.say("Sheriff heard the shooting. Get off this mountain!"); }),
        O.goTo({ x: -560, z: -724 }, 30, { text: 'Escape down Mount Havoc Road' }),
        O.escapeWanted('Lose the cops'),
      ];
    },
  },
  {
    id: 'moonshine-run', title: 'Moonshine Run', contact: 'hollis', giver: FARM, requires: ['summit-meet'], par: 360,
    blurb: 'Night delivery from Harrow Fields to the city. Police checkpoint on the Ring — go cross-country.', reward: { cash: 11000, respect: 480 },
    intro: ['Three crates of Harrow Gold for the Lantern Club in the Neon Strip.', "Sheriff's parked a checkpoint on the Ring by the diner. Go round it, through the fields. Nobody checks a tractor, mind."],
    outro: 'Lantern Club says the crates arrived cold and full. Which is more than I can say for you.',
    build(r) {
      let spotted = false, cargo: Vehicle | null = null;
      const props: Vehicle[] = [];
      const crates = [{ x: FARM.x - 18, z: FARM.z + 14 }, { x: FARM.x + 22, z: FARM.z + 6 }, { x: FARM.x + 4, z: FARM.z - 24 }];
      const setup = (r: Run) => {
        const g = r.game, gy = (x: number, z: number) => g.city.heightAt(x, z) + 0.2;
        // police checkpoint across the Ring: two cruisers + two officers
        for (const dx of [-5, 5]) props.push(r.actors.spawnCar('police', { x: CHECKPOINT.x + dx, z: CHECKPOINT.z, y: gy(CHECKPOINT.x + dx, CHECKPOINT.z), yaw: Math.PI / 2 }, { parked: true }));
        for (const dz of [-6, 6]) r.actors.spawnGunman(CHECKPOINT.x, CHECKPOINT.z + dz, { hostile: false, tint: 0x2a4aa8 });
      };
      const watch: Objective = {
        bg: true, text: () => (spotted ? '' : ''),
        update(r) {
          const g = r.game, v = g.player.vehicle, p = g.player.position;
          if (!spotted && Math.hypot(p.x - CHECKPOINT.x, p.z - CHECKPOINT.z) < 70 && !(v && v.kind.startsWith('tractor'))) {
            spotted = true; heatTo(r, 3); r.say("Checkpoint made you! Lose them before you go anywhere near the club.");
          }
          r.game.frameBlips.push({ x: CHECKPOINT.x, z: CHECKPOINT.z, color: '#3d6bff' });
          return false;
        },
      };
      return [
        O.call((r) => {
          const g = r.game, tod = g.gfx.timeOfDay;
          if (tod > 5.5 && tod < 20.5) { g.gfx.timeOfDay = 21.5; r.toast('NIGHTFALL', 'Harrow Fields'); }
          const gy = (x: number, z: number) => g.city.heightAt(x, z) + 0.2;
          r.vars.suv = r.actors.spawnCar('suv', { x: FARM.x - 8, z: FARM.z - 4, y: gy(FARM.x - 8, FARM.z - 4), yaw: -Math.PI / 2 }, { parked: true, color: 0x4a3a2a });
          r.vars.tractor = r.actors.spawnCar('tractor', { x: FARM.x + 8, z: FARM.z - 4, y: gy(FARM.x + 8, FARM.z - 4), yaw: -Math.PI / 2 }, { parked: true });
          setup(r);
        }),
        O.enterVehicle(null, 'Take the Granite (fast) or the tractor (nobody stops a tractor)'),
        O.collect(crates, 'Load the moonshine crates', { radius: 4, onCollect: (r) => { cargo = r.game.player.vehicle; } }),
        O.call((r) => { cargo = r.game.player.vehicle ?? cargo; r.say('Loaded. Stay off the Ring by the diner — fields, then the airport side into town.'); }),
        O.checkpoint('Loaded up', (r) => { setup(r); cargo = r.game.player.vehicle; }),
        O.all([
          O.custom(() => (r.game.wanted.level > 0 ? 'Lose the cops before the drop' : 'Deliver to the Lantern Club, Neon Strip'), (r) => {
            const g = r.game, v = g.player.vehicle, p = g.player.position;
            if (cargo && (!present(cargo) || cargo.destroyed)) return 'The crates smashed';
            return !!v && v === cargo && g.wanted.level === 0 && Math.hypot(p.x - LANTERN.x, p.z - LANTERN.z) < 9 && Math.abs(v.speed) < 3;
          }, { target: () => LANTERN }),
          watch,
          O.keepVehicleHealthAbove(() => cargo, 8, 'CRATES'),
        ]),
        O.call((r) => { if (!spotted) r.bonus('Never spotted', 2500); if (cargo?.kind.startsWith('tractor')) r.bonus('Tractor delivery', 1000); }),
      ];
    },
  },
];

export const COUNTRY_TRIALS: MissionDef[] = [hillClimb(false), hillClimb(true), ringRush(), damJump()];
