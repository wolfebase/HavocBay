import * as THREE from 'three';
import type { Vehicle } from '../../entities/Vehicle';
import { City } from '../../world/City';
import { WEAPONS } from '../../systems/Weapons';
import { O } from '../Objectives';
import type { MissionDef, Run } from '../types';
import { PLACES, PARK, DELIVERY_ROUTE } from './places';

const weapons = (r: Run) => (r.game as any).weapons;
/** A point ~300 m away from the player, inside the grid (for fleeing drivers). */
function awayFrom(r: Run, from: THREE.Vector3): THREE.Vector3 {
  const pp = r.game.player.position, E = City.EXTENT - 30;
  const dx = from.x - pp.x, dz = from.z - pp.z, l = Math.hypot(dx, dz) || 1;
  return new THREE.Vector3(THREE.MathUtils.clamp(from.x + (dx / l) * 300, -E, E), 0, THREE.MathUtils.clamp(from.z + (dz / l) * 300, -E, E));
}

/** UNCLE BRISK — dockside smuggler. Destruction & hauling missions. */
export const BRISK_MISSIONS: MissionDef[] = [
  {
    id: 'scrap-metal', title: 'Scrap Metal', contact: 'brisk', giver: PLACES.briskYard, requires: ['test-drive'],
    blurb: 'Torch three rival delivery trucks.', reward: { cash: 3000, respect: 170 },
    intro: ["Kid. The Kessler outfit's running parcels through MY docks.", "Three of their trucks parked round the yards. Scrap 'em. I left you a rifle."],
    outro: "Ha! That'll make the evening news. Good lad.",
    build(r) {
      const trucks: Vehicle[] = [];
      let panicked = false;
      return [
        O.call((r) => {
          for (const s of PARK.trucks) trucks.push(r.actors.spawnCar('delivery', s, { parked: true, color: 0xd8d2c0 }));
          weapons(r)?.give('rifle', 150);
          r.toast('+150 RIFLE ROUNDS', 'AR-Rattler — press 5');
        }),
        O.all([
          O.destroyVehicles([0, 1, 2].map((i) => () => trucks[i]), 'Destroy the marked delivery trucks'),
          O.custom('', (r) => {
            if (!panicked && trucks.some((t) => t.destroyed)) {
              panicked = true;
              for (const t of trucks) if (!t.destroyed && t.driver !== 'player') r.actors.drive(t, { cruise: 14, aggression: 0.4, goal: awayFrom(r, t.position.clone()) });
              r.say("They're bolting! Don't let 'em off the docks!");
            }
            return false;
          }, { bg: true }),
          O.timer(300, true),
        ]),
      ];
    },
  },
  {
    id: 'special-delivery', title: 'Special Delivery', contact: 'brisk', giver: PLACES.briskVan, requires: ['scrap-metal'],
    blurb: 'Fragile cargo, tight clock, six checkpoints.', reward: { cash: 4000, respect: 200 },
    intro: ["Crate in the back of that Hauler is... let's say temperamental.", "Six drops, one clock. Every bump costs me money. Don't make me cry."],
    outro: "Not a crack on it. You've got a gentle foot for a hooligan.",
    build(r) {
      let van: Vehicle | null = null, cargo = 100, cd = 0, live = true;
      r.onEnd(() => { live = false; });
      r.game.bus.on('impact', (e) => {
        if (!live || !van || e.vehicle !== van || cd > 0) return;
        const k = e.force / van.spec.mass;
        if (k < 30) return;
        const loss = Math.min(30, 3 + (k - 30) * 0.2);
        cargo = Math.max(0, cargo - loss);
        cd = 0.35;
        r.game.shake += 0.02;
        r.toast('CARGO DAMAGED', `${Math.round(cargo)}% intact`);
      });
      const stops = DELIVERY_ROUTE.map((p, i) => O.goTo(p, 10, { text: `Checkpoint ${i + 1} of ${DELIVERY_ROUTE.length}`, inVehicle: () => van, color: '#ffae2e' }));
      const withPing = stops.flatMap((s, i) => [s, O.call((r) => { r.toast('CHECKPOINT', `${i + 1} / ${DELIVERY_ROUTE.length}`); r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id }); })]);
      return [
        O.call((r) => { van = r.actors.spawnCar('van', PARK.van, { parked: true, color: 0x6a5a3a }); }),
        O.enterVehicle(() => van, 'Get in the Hauler van'),
        O.say('Clock starts now. Gently!'),
        O.all([
          O.seq([...withPing, O.deliver(() => van, PLACES.briskWarehouse, 'Deliver the crate to the warehouse', 9)]),
          O.timer(170, true),
          O.custom('', (_r, dt) => { cd -= dt; return cargo <= 0 ? 'The cargo is ruined' : false; }, {
            bg: true, meter: () => ({ v: cargo / 100, label: `CARGO ${Math.round(cargo)}%`, danger: cargo < 35 }),
          }),
          O.keepVehicleHealthAbove(() => van, 5, 'VAN'),
        ]),
      ];
    },
  },
  {
    id: 'loose-lips', title: 'Loose Lips', contact: 'brisk', giver: PLACES.briskLips, requires: ['special-delivery'],
    blurb: 'A snitch is about to run. Ram him off the road.', reward: { cash: 5000, respect: 230 },
    intro: ["Someone's been singing to the harbour cops. Little weasel lives in Midline.", 'Take the Brawler. When he runs — and he will — put him in a ditch.'],
    outro: "Nobody's singing tonight. Here's your cut.",
    build(r) {
      let mine: Vehicle | null = null, snitch: Vehicle | null = null, retarget = 0, far = 0;
      return [
        O.call((r) => {
          mine = r.actors.spawnCar('muscle', PARK.lipsCar, { parked: true, color: 0x7a1010 });
          snitch = r.actors.spawnCar('sedan', PARK.snitch, { parked: true, color: 0xbfc5cc });
        }),
        O.enterVehicle(() => mine, 'Take the Brawler 440 — it hits hard'),
        O.goTo(PARK.snitchDoor, 45, { text: "Drive to the snitch's place in Midline", inVehicle: true }),
        O.call((r) => {
          snitch!.health = 70;
          r.actors.drive(snitch!, { cruise: 22, aggression: 0.9, goal: awayFrom(r, snitch!.position.clone()), launch: 6 });
          r.say("That's him! The silver Vesper — he's running! Ram him!");
        }),
        O.all([
          O.destroyVehicle(() => snitch, 'Ram the snitch until his car is wrecked'),
          O.custom('', (r, dt) => {
            if (!snitch || snitch.destroyed) return false;
            retarget -= dt;
            if (retarget <= 0 && snitch.driver === 'ai') { retarget = 3; r.actors.drive(snitch, { cruise: 22, aggression: 0.9, goal: awayFrom(r, snitch.position.clone()) }); }
            const d = snitch.position.distanceTo(r.game.player.position);
            far = d > 220 ? far + dt : 0;
            return far > 8 ? 'The snitch got away' : false;
          }, {
            bg: true,
            meter: () => (snitch ? { v: Math.max(0, snitch.health / 70), label: far > 0 ? 'HE IS GETTING AWAY' : 'SNITCH CAR', danger: far > 0 } : null),
          }),
          O.timer(200, true),
        ]),
      ];
    },
  },
  {
    id: 'party-favors', title: 'Party Favors', contact: 'brisk', giver: PLACES.briskParty, requires: ['loose-lips'],
    blurb: 'Rocket launcher. Two minutes. Go wild.', reward: { cash: 6000, respect: 260 }, unlockCar: 'truck',
    intro: ["Got a crate of Party Starters that fell off a boat. Insurance job.", 'Blow up twelve vehicles in two minutes. On foot — rockets and steering wheels don\'t mix.'],
    outro: "Ahh, the smell of insurance fraud. Lovely.",
    build(r) {
      let kills = 0, live = false;
      r.onEnd(() => { live = false; });
      r.game.bus.on('vehicleDestroyed', (e) => { if (live && e.byPlayer !== false) { kills++; r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id }); } });
      return [
        O.call((r) => {
          const w = weapons(r);
          w?.give('rpg', 25);
          const ri = WEAPONS.findIndex((x) => x.key === 'rpg');
          if (w && ri >= 0) w.current = ri;
          r.toast('+25 ROCKETS', 'Party Starter — press 6');
        }),
        O.custom('Get out of the car — rockets need both hands', (r) => !r.game.player.vehicle),
        O.call(() => { live = true; }),
        O.all([
          O.custom(() => `Blow up vehicles  (${kills}/12)`, () => kills >= 12, { meter: () => ({ v: kills / 12, label: 'WRECKED' }) }),
          O.timer(120, true),
        ]),
      ];
    },
  },
];
