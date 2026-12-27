import * as THREE from 'three';
import type { Vehicle } from '../../entities/Vehicle';
import { VEHICLE_SPECS } from '../../entities/Vehicle';
import { O } from '../Objectives';
import { present } from '../Actors';
import { dist2, vLane, hLane, P, type Vec } from '../Geo';
import type { MissionDef, Run } from '../types';
import { PLACES, PARK, TAIL_ROUTE } from './places';
import { ARRIVED_S, brakesEarly, help, leash, standing, toCrossing } from '../Mercy';
import { IS_TOUCH } from '../../core/Tier';

const v3 = (p: Vec) => new THREE.Vector3(p.x, 0, p.z);
const eject = (r: Run, v: Vehicle) => { r.game.player.exit(); r.game.bus.emit('playerExitVehicle', { vehicle: v }); v.input = { throttle: 0, steer: 0, handbrake: true }; };

/** VEX — street-race fixer. Driving-skill missions. */
export const VEX_MISSIONS: MissionDef[] = [
  {
    id: 'test-drive', title: 'Test Drive', contact: 'vex', giver: PLACES.testDrive,
    blurb: 'Boost a Banshee GT and open it up.', reward: { cash: 1500, respect: 120 }, unlockCar: 'sports',
    intro: ["There's a red Banshee GT parked two blocks west. Owner's at brunch.", 'Take it, hit 160, and bring it to my garage on the Strip. Not a scratch.'],
    outro: "Ooh, she purrs. You've got hands, rookie. Stay close.",
    build(r) {
      let car: Vehicle | null = null;
      const alive = O.keepVehicleHealthAbove(() => car, 15, 'BANSHEE');
      return [
        O.call((r) => { car = r.actors.spawnCar('sports', PARK.banshee, { color: 0xd8121f, parked: true }); }),
        O.enterVehicle(() => car, 'Steal the red Banshee GT', (v) => { car = v; }),
        O.say('Feel that? Now find a straight and bury the pedal.'),
        O.all([O.reachSpeed(160, `Hit 160 km/h: hold ${IS_TOUCH ? 'GAS and BOOST' : 'W and SHIFT'}`), alive]),
        O.call((r) => r.toast('160 KM/H', 'the Banshee approves')),
        O.say('Okay, show-off. Bring her home to the Strip.'),
        O.all([O.deliver(() => car, PLACES.vexGarage, "Park the Banshee in Vex's garage", 8), O.keepVehicleHealthAbove(() => car, 15, 'BANSHEE')]),
      ];
    },
  },
  {
    id: 'tail-light', title: 'Tail Light', contact: 'vex', mercy: true, giver: PLACES.vexHQ, requires: ['test-drive'],
    blurb: 'Shadow a courier without getting made.', reward: { cash: 2500, respect: 160 },
    intro: ['A courier owes me a ledger. Black Aurelian, idling on the next road over.', 'Follow it to the drop. Closer than 15 metres he bolts, farther than 80 you lose him.'],
    outro: 'He led you right to the stash. Beautiful work.',
    build(r) {
      let mine: Vehicle | null = null, target: Vehicle | null = null, wp = 0, d = 0, pace = 11, t = 0, clear = false, drv: any = null, still = 0;
      const stands = standing();
      const h = help((r.game as any).missions?.mercy?.fails('tail-light') ?? 0), far = leash(h);
      return [
        O.call((r) => {
          mine = r.actors.spawnCar('sedan-sports', PARK.tailCar, { parked: true, color: 0x3a3f47 });
          target = r.actors.spawnCar('suv-luxury', PARK.tailTarget, { parked: true, color: 0x111111 });
        }),
        O.enterVehicle(() => mine, 'Take the grey Corvid — it blends in', (v) => { mine = v; }),
        O.custom(() => `Get within sight of the black Aurelian${r.game.player.vehicle ? '' : ' · get a car'}`, (r) => {
          if (!target || target.destroyed) return 'You wrecked the target!';
          // he leaves when somebody really drives up to him, not while they still sort out the pedals
          return target.position.distanceTo(r.game.player.position) < 40 && Math.abs(r.game.player.vehicle?.speed ?? 0) > 2;
        }, { target: () => target?.position }),
        O.call((r) => { drv = r.actors.drive(target!, { goal: v3(TAIL_ROUTE[0]), cruise: 11 }); r.say("He's moving. Easy does it."); }),
        O.all([
          O.custom('Tail the black Aurelian', (r, dt) => {
            if (!target || target.destroyed) return 'You wrecked the target!';
            d = target.position.distanceTo(r.game.player.position);
            // a second job, often a first time on a phone: he dawdles while the player falls behind, and goes on once they are back
            t += dt; if (t > 4 && d > 20) clear = true; // he may still stand right beside the player when he starts
            still = stands(target.position.x, target.position.z, dt);
            if (still > ARRIVED_S && wp > 0 && d < far) return true;
            const l = target.body.linvel(), corner = drv?.nextTurn !== 'straight' && brakesEarly(h, toCrossing(target.position.x, target.position.z, l.x, l.z, P));
            const want = d > 55 || corner ? 6 : d < 42 ? 11 : pace; // never slower than 6 m/s: whoever waits for the player must not come to a stop
            if (want !== pace) { pace = want; r.actors.drive(target, { goal: v3(TAIL_ROUTE[wp]), cruise: pace }); }
            if (dist2(target.position, TAIL_ROUTE[wp]) < 24) {
              wp++;
              if (wp >= TAIL_ROUTE.length) return true;
              r.actors.drive(target, { goal: v3(TAIL_ROUTE[wp]), cruise: pace });
              r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id });
            }
            return false;
          }, {
            target: () => (present(target) ? target.position : null),
            meter: () => ({ v: Math.max(0, Math.min(1, 1 - (d - 15) / (far - 15))), label: `DISTANCE ${Math.round(d)} M`, danger: (clear && d < 20) || d > far - 10 }),
          }),
          O.stayNear(() => target?.position, far, { grace: 5, reason: 'You lost the courier', warn: 'TOO FAR — catch up' }),
          O.stayAwayFrom(() => (clear && (still < 4 || d < 8) ? target?.position : null), 15, { grace: 2, reason: 'The courier made you', warn: 'TOO CLOSE — back off' }),
        ]),
        O.call((r) => { if (target) r.actors.stopDriving(target); }),
        // he is parked: that was the job. ("Leave the area" had no arrow, led past the courier, and an arrest there cost the whole job)
      ];
    },
  },
  {
    id: 'air-mail', title: 'Air Mail', contact: 'vex', giver: PLACES.vexStunt, requires: ['tail-light'],
    blurb: 'Land three big jumps for a sponsor reel.', reward: { cash: 3500, respect: 200 }, unlockCar: 'race',
    intro: ['Sponsor wants a highlight reel. I set up ramps around the Strip.', 'Take the Meteor and land three jumps — at least 0.8 seconds of air each.'],
    outro: "That's going on every screen in the Strip. You're famous-ish.",
    build(r) {
      let car: Vehicle | null = null, jumps = 0, air = 0, best = 0;
      const ramps: Vec[] = [];
      return [
        O.call((r) => {
          car = r.actors.spawnCar('race', PARK.stuntCar, { parked: true, color: 0xff3df0 });
          const city = r.game.city as any;
          const cityRamps: any[] = Array.isArray(city.ramps) ? city.ramps : [];
          for (const rp of cityRamps) { const x = rp.x ?? rp.position?.x, z = rp.z ?? rp.position?.z; if (typeof x === 'number' && typeof z === 'number') ramps.push({ x, z }); }
          ramps.sort((a, b) => dist2(a, PLACES.vexStunt) - dist2(b, PLACES.vexStunt));
          ramps.length = Math.min(ramps.length, 3);
          // our own wedges on long straights (always: guarantees the mission works whatever the world has)
          const own = [vLane(3, 1.1 * P, 1, 4.3), hLane(1, 1.3 * P, 1, 4.3), vLane(4, 0.75 * P, -1, 4.3)];
          for (const s of own) { r.actors.spawnRamp(s); ramps.push({ x: s.x, z: s.z }); }
        }),
        O.enterVehicle(() => car, 'Get in the Meteor R1', (v) => { car = v; }),
        O.all([
          O.custom(() => `Land big jumps  (${jumps}/3)`, (r, dt) => {
            const v = r.game.player.vehicle;
            if (!v) { air = 0; return false; }
            if (v.grounded === 0) air += dt;
            else if (v.grounded >= 2 && air > 0) {
              if (air >= 0.8) {
                jumps++; best = Math.max(best, air);
                r.toast(`JUMP ${jumps}/3`, `${air.toFixed(2)} s airtime`);
                r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id });
              } else if (air > 0.35) r.toast('', `${air.toFixed(2)} s — need 0.80 s`);
              air = 0;
            }
            return jumps >= 3;
          }, {
            target: () => { if (!r.game) return null; const pp = r.game.player.position; let b: Vec | null = null, bd = 1e9; for (const p of ramps) { const d = dist2(pp, p); if (d < bd && d > 25) { bd = d; b = p; } } return b; },
            meter: () => ({ v: jumps / 3, label: `JUMPS · BEST ${best.toFixed(2)} S` }),
          }),
          O.timer(240, true),
          O.keepVehicleHealthAbove(() => car, 5, 'METEOR'),
        ]),
      ];
    },
  },
  {
    id: 'hot-list', title: 'Hot List', contact: 'vex', giver: PLACES.vexHotList, requires: ['air-mail'],
    blurb: 'Five buyers, five specific rides.', reward: { cash: 7000, respect: 300 }, unlockCar: 'suv-luxury',
    intro: ["I've got buyers lined up. Five cars, any colour, delivered to the garage.", "I marked where I've seen each one. Any of the right model works."],
    outro: 'Five for five. The buyers are weeping with joy. Or fear. Hard to tell.',
    build(r) {
      const kinds = ['muscle', 'suv-luxury', 'hatchback-sports', 'sedan-sports', 'taxi'].filter((k) => k in VEHICLE_SPECS);
      const need = new Set(kinds);
      const spawned = new Map<string, Vehicle>();
      const chev = new Map<string, number>();
      let garageMk = -1, respawnT = 2;
      const name = (k: string) => VEHICLE_SPECS[k].name;
      const wanted = (v: Vehicle | null) => !!v && !v.destroyed && need.has(v.kind);
      return [
        O.call((r) => kinds.forEach((k, i) => {
          spawned.set(k, r.actors.spawnCar(k, PARK.hotKinds[i % PARK.hotKinds.length], { parked: true }));
          chev.set(k, r.markers.add(0, 0, { kind: 'chevron', color: '#ff3df0', follow: () => { const car = spawned.get(k); return present(car) && !car.destroyed ? { x: car.position.x, y: car.position.y + 2.6, z: car.position.z } : { x: 0, y: -50, z: 0 }; } }));
        })),
        O.custom(() => {
          const v = r.game.player.vehicle;
          return wanted(v) ? `Deliver the ${v!.spec.name} to Vex's garage` : `Steal: ${[...need].map(name).join(' · ')}`;
        }, (r, dt) => {
          const v = r.game.player.vehicle;
          // a marked car got wrecked: plant a fresh one somewhere else
          respawnT -= dt;
          if (respawnT <= 0) {
            respawnT = 2;
            for (const k of need) {
              const c = spawned.get(k);
              if ((present(c) && !c.destroyed) || v?.kind === k) continue;
              const pp = r.game.player.position;
              const free = PARK.hotKinds.filter((sp) => dist2(sp, pp) > 60 && !r.game.vehicles.some((o) => dist2(o.position, sp) < 8));
              const spot = free[Math.floor(Math.random() * free.length)];
              if (!spot) continue;
              spawned.set(k, r.actors.spawnCar(k, spot, { parked: true }));
              r.say(`Lost the ${name(k)}? I found you another one.`);
            }
          }
          if (v && wanted(v) && dist2(v.position, PLACES.vexGarage) < 8 && Math.abs(v.speed) < 3) {
            need.delete(v.kind);
            eject(r, v);
            if (!r.actors.cars.includes(v)) r.actors.cars.push(v);
            r.actors.releaseCar(v);
            const m = chev.get(v.kind); if (m !== undefined) { r.markers.remove(m); chev.delete(v.kind); }
            r.toast('DELIVERED', `${kinds.length - need.size} / ${kinds.length} — ${v.spec.name}`);
            r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id });
            if (need.size) r.say(`Nice. ${need.size} to go.`);
          }
          return need.size === 0;
        }, {
          start(r) { garageMk = r.markers.add(PLACES.vexGarage.x, PLACES.vexGarage.z, { color: '#ffd84a', height: 30, radius: 5 }); },
          end(r) { r.markers.remove(garageMk); for (const m of chev.values()) r.markers.remove(m); chev.clear(); },
          target: () => {
            const v = r.game.player.vehicle;
            if (wanted(v)) return PLACES.vexGarage;
            const pp = r.game.player.position;
            let b: Vec | null = null, bd = 1e9;
            for (const k of need) { const c = spawned.get(k); if (present(c) && !c.destroyed) { const d = c.position.distanceTo(pp); if (d < bd) { bd = d; b = c.position; } } }
            return b;
          },
          meter: () => ({ v: (kinds.length - need.size) / kinds.length, label: 'DELIVERED' }),
        }),
      ];
    },
  },
];
