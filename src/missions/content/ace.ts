import * as THREE from 'three';
import type { Plane } from '../../entities/Plane';
import type { Boat } from '../../entities/Boat';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { agl, boatOk, chute, planeOk, playerBoat, playerPlane } from '../Craft';
import { vLane } from '../Geo';
import type { MissionDef, Objective, Run } from '../types';
import { ACE, BAY_GATES, FLIGHT_SCHOOL, LOW_FAST, RUNWAY_ZONE, coveSpot, heatTo, helipad, roofNear, runwaySlot, besideRunway, sea, type Roof } from './airPlaces';
import { IS_TOUCH } from '../../core/Tier';

const plane = (r: Run) => () => r.vars.craft as Plane | undefined;
const boat = (r: Run) => () => r.vars.craft as Boat | undefined;

/** Take off: airborne and `minAgl` metres up. */
export function takeOff(minAgl = 25, text?: string): Objective {
  return O.custom(text ?? (IS_TOUCH ? 'Take off — GAS throttle up, pull back past 110 km/h' : 'Take off — W throttle up, pull back (↓ / mouse) past 110 km/h'), (r) => {
    const f = playerPlane(r.game);
    return !!f && !f.grounded && agl(r.game, f.position.x, f.position.y, f.position.z) > minAgl;
  });
}

/** Spawn a fresh mission plane at an apron spot (never steals a world plane the player parked). */
const spawnPlane = (id: 'kestrel' | 'arrow', at: { x: number; z: number; yaw: number }, livery: 'red' | 'white' | 'yellow' = 'yellow') =>
  O.call((r) => { r.vars.craft = r.actors.craft.plane(id, id === 'kestrel' ? runwaySlot(r.game) : at, livery, id === 'arrow'); });

/** ACE — pilot & smuggler. Flight / sea arc, unlocked by Air Mail. */
export const ACE_MISSIONS: MissionDef[] = [
  {
    travel: besideRunway,
    id: 'flight-school', title: 'Flight School', contact: 'ace', giver: ACE.giver, requires: ['air-mail'], par: 210,
    blurb: 'Ten sky rings and a clean landing.', reward: { cash: 3500, respect: 220 },
    intro: ["So you're Vex's courier. Air mail by car? Cute.", "Take my Kestrel up, thread ten rings, bring her back in one piece. Under 60 on the runway or you're paying for tyres."],
    outro: 'Not bad. You fly like a pelican with a grudge. I can work with that.',
    build(r) {
      const p = plane(r);
      return [
        spawnPlane('kestrel', ACE.kestrel, 'yellow'),
        O.enterPlane(p, 'Get in the yellow Kestrel'),
        O.all([takeOff(), O.keepCraftAlive(p)]),
        O.checkpoint('Airborne'),
        O.say(IS_TOUCH ? 'Rings are gold, the next one glows. Bank with the stick, pull with the look pad. Gentle.' : 'Rings are gold, the next one glows. Bank with A/D, pull with the mouse. Gentle.'),
        O.all([O.flyThroughRings(FLIGHT_SCHOOL, 14, { text: 'Fly through the sky rings', craft: 'plane' }), O.keepCraftAlive(p)]),
        O.checkpoint('Final approach'),
        O.say(IS_TOUCH ? 'Runway dead ahead. Throttle back with BRAKE, flare, brake with DRIFT. Under 60.' : 'Runway dead ahead. Throttle back (S), flare, brake with SPACE. Under 60.'),
        O.all([O.landPlane(RUNWAY_ZONE, 60, { text: 'Land on the runway', plane: p }), O.keepCraftAlive(p)]),
        O.call((r) => { if ((p()?.health ?? 0) > 90) r.bonus('Greaser landing', 500); }),
      ];
    },
  },
  {
    travel: besideRunway,
    id: 'low-and-fast', title: 'Low and Fast', contact: 'ace', giver: ACE.giver, requires: ['flight-school'], par: 150,
    blurb: 'Under the Skyway, between the towers, against the clock.', reward: { cash: 5000, respect: 300 },
    intro: ['A client wants proof my pilots have nerve. Video proof.', 'Under the Skyway deck, down through the suburbs, then straight down Crown Street between the towers. Stay under 110 metres, beat the clock.'],
    outro: "The client watched the tape twice and then hired a lawyer. That's a yes.",
    build(r) {
      const p = plane(r);
      return [
        spawnPlane('kestrel', ACE.kestrel, 'red'),
        O.enterPlane(p, 'Get in the red Kestrel'),
        O.all([takeOff(), O.keepCraftAlive(p)]),
        O.checkpoint('Airborne'),
        O.say('Clock starts at the first gate. The Skyway gate is tight — dead centre, wings level.'),
        O.all([O.flyThroughRings(LOW_FAST.slice(0, 1), 12, { text: 'Line up on the first gate', craft: 'plane' }), O.keepCraftAlive(p)]),
        O.call((r) => { r.vars.t0 = r.t; }),
        O.all([
          O.flyThroughRings(LOW_FAST.slice(1), 9, { text: 'Low gates — under the Skyway and between the towers', craft: 'plane' }),
          O.timer(80, true),
          O.keepAltitudeBelow(110, { grace: 4, reason: 'Too high — the client wanted LOW' }),
          O.keepCraftAlive(p),
        ]),
        O.call((r) => { const s = r.t - r.vars.t0; if (s < 55) r.bonus(`Run ${s.toFixed(1)} s`, Math.round((55 - s) * 80)); }),
      ];
    },
  },
  {
    travel: besideRunway,
    id: 'special-airdrop', title: 'Special Airdrop', contact: 'ace', giver: ACE.giver, requires: ['low-and-fast'], par: 260,
    blurb: 'Three crates, three drop zones, one parachute.', reward: { cash: 7000, respect: 380 },
    intro: [IS_TOUCH ? 'Three customers, no addresses, only coordinates. Crates go out the back — tap the prompt over the zone.' : 'Three customers, no addresses, only coordinates. Crates go out the back — press G over the zone.', 'Two rooftops and a fishing boat that will not stop for you. Then jump. The plane is insured. You are not.'],
    outro: 'Every crate landed. The Kestrel landed too, in several places. Worth it.',
    build(r) {
      const p = plane(r);
      // roofs are deterministic city data: pick them up-front; setup() (re)spawns the live bits
      const g0 = r.game;
      const ra = roofNear(g0, 240, 260, { minH: 14, maxH: 70, minSide: 18 });
      const rb = roofNear(g0, 300, -300, { minH: 10, maxH: 70, minSide: 18, not: ra ? [ra] : [] });
      const roofs = [ra, rb].filter(Boolean) as Roof[];
      const newsPad = (g0 as any).playerHeli?.pad?.position as THREE.Vector3 | undefined; // the news heli's roof: keep clear
      const pad = roofNear(g0, 120, 120, { rad: 140, minH: 20, maxH: 110, minSide: 18, not: newsPad ? [...roofs, { x: newsPad.x, z: newsPad.z, y: 0, w: 0, d: 0 }] : roofs });
      const padPt = pad ? { x: pad.x, y: pad.y, z: pad.z } : { x: 120, y: 0, z: 120 };
      const setup = (r: Run) => {
        const g = r.game;
        if (pad) helipad(r, pad, 'A');
        const loop = sea(g, [{ x: -150, z: 720 }, { x: 60, z: 700 }, { x: -20, z: 820 }, { x: -240, z: 800 }]);
        r.vars.fish = r.actors.craft.boat('fish', loop[0].x, loop[0].z, undefined, loop);
      };
      const zones = [
        { name: 'Neon rooftop', r: 11, at: () => (roofs[0] ? { x: roofs[0].x, y: roofs[0].y, z: roofs[0].z } : { x: 240, y: 0, z: 260 }) },
        { name: 'Fishing boat', r: 9, at: () => { const b = r.vars.fish as Boat | undefined; return boatOk(b) ? { x: b.position.x, y: b.position.y + 1, z: b.position.z } : null; } },
        { name: 'Suburb rooftop', r: 11, at: () => (roofs[1] ? { x: roofs[1].x, y: roofs[1].y, z: roofs[1].z } : { x: 300, y: 0, z: -300 }) },
      ];
      return [
        O.call(setup),
        spawnPlane('kestrel', ACE.kestrel, 'white'),
        O.enterPlane(p, 'Get in the white Kestrel'),
        O.all([takeOff(), O.keepCraftAlive(p)]),
        O.checkpoint('Airborne', setup),
        O.all([
          (() => {
            const inner = O.dropCargo(zones, IS_TOUCH ? 'Drop the crates on the targets' : 'Drop the crates (G) on the targets');
            if (!IS_TOUCH) return inner;
            // Phones have no G button: tap the prompt to drop, which taps KeyG for the objective.
            return {
              text: inner.text,
              start(r: Run) { inner.start?.(r); },
              update(r: Run, dt: number) {
                const f = playerPlane(r.game);
                if (f) (r.game as any).interact?.offer({ id: 'ace-drop-cargo', x: f.position.x, y: f.position.y, z: f.position.z, r: 30, priority: 6, vehicleOk: true, label: 'Drop crate', act: () => { (r.game as any).input?.tap('KeyG'); } });
                return inner.update(r, dt);
              },
              end(r: Run) { inner.end?.(r); },
            };
          })(),
          O.keepCraftAlive(p),
          O.custom('', () => (!boatOk(r.vars.fish) ? 'The fishing boat sank' : false), { bg: true }),
        ]),
        O.checkpoint('Cargo delivered', setup),
        O.say(IS_TOUCH ? 'Last delivery is you. Climb, fly over the yellow pad, tap EXIT to bail, tap JUMP for the chute.' : 'Last delivery is you. Climb, fly over the yellow pad, F to bail, SPACE for the chute.'),
        O.parachuteLand(padPt, 8, 'Bail out and parachute onto Ace\'s rooftop pad'),
        O.call((r) => {
          const pp = r.game.player.position, d = pad ? Math.hypot(pp.x - pad.x, pp.z - pad.z) : 99;
          if (d < 2.5) r.bonus('Bullseye landing', 1200); else if (d < 5) r.bonus('Tight landing', 500);
        }),
      ];
    },
  },
  {
    course: (g) => ({ kind: 'boat', pts: [{ x: ACE.boatQuay.x, z: ACE.boatQuay.z }, ...sea(g, BAY_GATES)] }),
    id: 'bay-runner', title: 'Bay Runner', contact: 'ace', giver: ACE.marina, requires: ['special-airdrop'], par: 210,
    blurb: 'Speedboat run through the buoy gates, police boats on your tail.', reward: { cash: 8500, respect: 420 },
    intro: ["Change of medium. The Marlin at the quay is full of things that don't officially exist.", 'Hit every buoy gate along the coast, shake the harbour patrol, and beach her at the east cove.'],
    outro: 'Cove crew says the hull is more bullet than boat. Cargo is dry. You are a legend.',
    build(r) {
      const b = boat(r);
      const cops: Boat[] = [];
      let fireT = 0, cove = { x: 620, z: 580 }, gates: { x: number; z: number }[] = [];
      const setup = (r: Run) => {
        gates = sea(r.game, BAY_GATES);
        cove = coveSpot(r.game, 620);
      };
      const spawnCops = (r: Run) => {
        cops.length = 0;
        const pp = r.game.player.position;
        for (const dx of [-28, 28]) { const c = r.actors.craft.boat('speed-h', pp.x + dx, pp.z - 60, 0); if (c) cops.push(c); }
      };
      setup(r);
      const chase: Objective = {
        bg: true, text: '',
        update(r, dt) {
          const pb = playerBoat(r.game), g = r.game;
          fireT -= dt;
          let close = false;
          for (const c of cops) {
            if (!boatOk(c)) continue;
            const tgt = pb ?? g.player;
            r.actors.craft.chase(c, tgt.position.x + Math.sin(pb?.yaw ?? 0) * 18, tgt.position.z + Math.cos(pb?.yaw ?? 0) * 18);
            g.frameBlips.push({ x: c.position.x, z: c.position.z, color: '#4a7dff' });
            if (pb && c.position.distanceTo(pb.position) < 24) {
              close = true;
              if (fireT <= 0) (g as any).fx?.emit?.('muzzle', c.position.clone().setY(c.position.y + 1.6), { dir: new THREE.Vector3().subVectors(pb.position, c.position).normalize() });
            }
          }
          if (close && pb) { pb.damage(5 * dt); if (fireT <= 0) { fireT = 0.35; r.toast('', 'TAKING FIRE — outrun them'); } }
          return false;
        },
      };
      const cmk: number[] = [];
      return [
        O.call((r) => { r.vars.craft = r.actors.craft.boat('speed-a', ACE.boatQuay.x, ACE.boatQuay.z, ACE.boatQuay.yaw); }),
        O.enterBoat(b, 'Board the Marlin at the marina quay'),
        O.checkpoint('Underway', setup),
        O.all([O.boatGates(gates.slice(0, 2), 12, 'Out of the marina — through the buoy gates'), O.keepCraftAlive(b, 'HULL')]),
        O.call((r) => {
          spawnCops(r);
          for (const c of cops) cmk.push(r.markers.add(0, 0, { kind: 'chevron', color: '#3d6bff', radius: 3, follow: () => (boatOk(c) ? { x: c.position.x, y: c.position.y + 4, z: c.position.z } : { x: 0, y: -500, z: 0 }) }));
          r.onEnd(() => { for (const m of cmk) r.markers.remove(m); });
          r.say('Harbour patrol! Two of them. Keep it flat out.');
        }),
        O.checkpoint('Patrol on your tail', (r) => { setup(r); spawnCops(r); }),
        O.all([O.boatGates(gates.slice(2), 12, 'Run the buoy gates along the coast'), chase, O.timer(150, true), O.keepCraftAlive(b, 'HULL')]),
        O.all([
          O.custom('Beach the Marlin at the east cove', (r) => { const pb = playerBoat(r.game); return !!pb && Math.hypot(pb.position.x - cove.x, pb.position.z - cove.z) < 22 && pb.speed < 4; }, { target: () => cove }),
          chase, O.keepCraftAlive(b, 'HULL'),
        ]),
        O.call((r) => {
          r.vars.mate = r.actors.spawnGunman(cove.x + 6, cove.z - 6, { hostile: false, tint: 0xffe066 });
          for (const c of cops) if (boatOk(c)) { c.driver = 'ai'; c.ai = { pts: [new THREE.Vector2(c.position.x, c.position.z + 400)], i: 0 }; }
          r.say('Patrol peeled off at the shallows. Step out, my cove crew takes it from here.');
          const hp = b()?.health ?? 0;
          if (hp > 75) r.bonus('Hull intact', 900);
        }),
        O.custom('Step out of the boat for the hand-off', (r) => !playerBoat(r.game), { target: () => cove }),
      ];
    },
  },
  {
    id: 'jet-heist', title: 'Jet Heist', contact: 'ace', giver: ACE.heistGiver, requires: ['bay-runner'], par: 330,
    blurb: 'Steal the Arrow, outrun the police helicopters, strafe an armoured convoy.', reward: { cash: 25000, respect: 1100 },
    intro: ["The Arrow. Fastest thing in Havoc Bay, nose cannon, and currently guarded by people who shoot.", 'Take it, lose the police helicopters, then a three-truck armoured convoy on the east ring road gets a very bad day.'],
    outro: 'An armoured convoy, two police helicopters and the airport. In one afternoon. Ace salutes you.',
    build(r) {
      const p = plane(r);
      const guards: Gunman[] = [];
      const trucks: (Vehicle | null)[] = [null, null, null];
      let farT = 0, t0 = 0;
      const DEPOT = { x: 494, z: -440 };
      const convoy = (r: Run) => {
        for (let i = 0; i < 3; i++) {
          const s = vLane(6, 220 + i * 22, -1, 2.2);
          trucks[i] = r.actors.spawnCar('truck', s, { color: 0x2c3a2c, health: 170, drive: { goal: new THREE.Vector3(DEPOT.x, 0, DEPOT.z), cruise: 12, launch: 6 } });
        }
      };
      const helis = (r: Run) => (((r.game as any).policeHeli?.helis ?? []) as any[]).filter((h) => h.state === 'fly' && !h.leaving);
      return [
        O.call((r) => {
          r.vars.craft = r.actors.craft.plane('arrow', ACE.arrow, 'white', true);
          const spots = [[770, 52], [806, 64], [770, 98], [808, 96], [788, 116], [752, 76], [806, 30]];
          for (const [x, z] of spots) guards.push(r.actors.spawnGunman(x, z, { hostile: true, accuracy: 0.3, range: 70, health: 90 }));
        }),
        O.all([
          O.enterPlane(p, 'Fight your way to the Arrow and steal it'),
          O.keepCraftAlive(p, 'ARROW'),
        ]),
        O.say('Guards are still shooting — wheels up, now!'),
        O.all([takeOff(40), O.keepCraftAlive(p, 'ARROW')]),
        O.checkpoint('Wheels up'),
        O.call((r) => { heatTo(r, 5); t0 = r.t; farT = 0; r.say(IS_TOUCH ? 'Two police helicopters scrambled. Outrun them — the Arrow does 450. Or use the SHOOT button.' : 'Two police helicopters scrambled. Outrun them — the Arrow does 450. Or use the cannon (LMB).'); }),
        O.all([
          O.custom('Outrun the police helicopters', (r, dt) => {
            const hs = helis(r), pp = r.game.player.position;
            if (r.t - t0 < 8) return false;
            const far = hs.every((h) => h.pos.distanceTo(pp) > 600);
            farT = far ? farT + dt : 0;
            return farT > 4 || (r.t - t0 > 20 && hs.length === 0);
          }, { meter: () => ({ v: Math.min(1, farT / 4), label: 'BREAKING AWAY' }) }),
          O.keepCraftAlive(p, 'ARROW'),
          O.timer(150, true),
        ]),
        O.call((r) => { r.game.wanted.clear(); convoy(r); r.say('Lost them. Convoy is rolling north on the east ring road — three armoured trucks. Strafe them.'); }),
        O.checkpoint('Convoy', convoy),
        O.all([
          O.destroyTargets(trucks.map((_, i) => () => trucks[i]), IS_TOUCH ? 'Strafe the armoured convoy with the nose cannon (SHOOT button)' : 'Strafe the armoured convoy with the nose cannon (LMB)', { escape: { ...DEPOT, r: 30, reason: 'The convoy reached the depot' } }),
          O.keepCraftAlive(p, 'ARROW'),
          O.timer(120, true),
        ]),
        O.checkpoint('Convoy down'),
        O.say('Beautiful. Now land her at the airport — or bail and let her go out in style.'),
        O.custom('Land the Arrow (runway bonus) or bail out and parachute down', (r) => {
          const g = r.game, f = playerPlane(g);
          if (f) {
            if (f.grounded && f.speed < 8) {
              const onRunway = Math.abs(f.position.x - RUNWAY_ZONE.x) < RUNWAY_ZONE.w && Math.abs(f.position.z - RUNWAY_ZONE.z) < RUNWAY_ZONE.r;
              if (onRunway) r.bonus('Returned the Arrow', 5000);
              return true;
            }
            return false;
          }
          const st = chute(g)?.state ?? 'none';
          return st === 'none' && g.player.grounded;
        }, { target: () => ({ x: RUNWAY_ZONE.x, z: RUNWAY_ZONE.z }) }),
        O.call((r) => { if (guards.every((gm) => !gm.alive)) r.bonus('Cleared the apron', 1500); if (planeOk(p())) r.bonus('Arrow intact', 1000); }),
      ];
    },
  },
];
