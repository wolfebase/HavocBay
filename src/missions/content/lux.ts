import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { dist2, P, type Vec } from '../Geo';
import type { MissionDef, Run } from '../types';
import { PLACES, PARK } from './places';

/** Push heat up to at least `stars` (Wanted: level = floor(heat/100 + 0.8)). */
function heatTo(r: Run, stars: number) {
  const w = r.game.wanted, need = stars * 100 - 70;
  if (w.heat < need) w.addHeat(need - w.heat);
}

/** MADAME LUX — high-society fence. Heists. */
export const LUX_MISSIONS: MissionDef[] = [
  {
    id: 'quick-exit', title: 'Quick Exit', contact: 'lux', giver: PLACES.luxGetaway, requires: ['tail-light', 'golden-hour'],
    blurb: 'Drive the getaway for a bank job.', reward: { cash: 8000, respect: 320 },
    intro: ["Darling. My associates are making a withdrawal from Crown Mutual Trust.", 'They need a driver with nerve. Engine running, eyes forward, then lose the police.'],
    outro: 'Flawless. They tell me you drive like poetry. Bad poetry, but poetry.',
    build(r) {
      let car: Vehicle | null = null;
      return [
        O.call((r) => { car = r.actors.spawnCar('sedan-sports', PARK.getaway, { parked: true, color: 0x101014 }); }),
        O.enterVehicle(() => car, 'Get in the black getaway Corvid'),
        O.goTo(PLACES.luxBank, 9, { text: 'Pull up outside Crown Mutual Trust', inVehicle: () => car, stop: true }),
        O.say("Good. They'll be out in a moment. Don't you dare move."),
        O.all([
          O.surviveFor(12, 'Wait for the crew — keep the engine running'),
          O.stayNear(PLACES.luxBank, 16, { grace: 3, reason: 'You abandoned the crew', warn: 'GET BACK TO THE BANK' }),
          O.custom('', (r) => (car && r.game.player.vehicle !== car ? 'You left the getaway car' : false), { bg: true }),
        ]),
        O.call((r) => {
          heatTo(r, 3);
          r.game.bus.emit('crime', { kind: 'bankRobbery', heat: 0, position: r.game.player.position.clone() });
          r.toast('CREW ABOARD', 'GO GO GO');
          r.say("Alarm's tripped! Lose the police, then the lockup in Palm Flats.");
        }),
        O.all([O.escapeWanted('Lose the cops'), O.keepVehicleHealthAbove(() => car, 5, 'GETAWAY CAR')]),
        O.all([
          O.goTo(PLACES.luxLockup, 10, { text: 'Drop the crew at the Palm Flats lockup', inVehicle: () => car, stop: true }),
          O.keepVehicleHealthAbove(() => car, 5, 'GETAWAY CAR'),
        ]),
      ];
    },
  },
  {
    id: 'big-score', title: 'The Big Score', contact: 'lux', giver: PLACES.luxScore, requires: ['hot-list', 'party-favors', 'bad-medicine', 'quick-exit'],
    blurb: 'The Halcyon Vault. Everything you have learned.', reward: { cash: 50000, respect: 1500 }, unlockCar: 'race-future',
    intro: ["The Halcyon Vault. Forty floors of other people's secrets and one very fat safe.", 'Sneak to the service door, deal with security, crack it, and meet the boat at Pier Nine.', 'Everyone in this city owes you after tonight. Or wants you dead. Same thing.'],
    outro: 'We did it, darling. Havoc Bay is ours. Champagne is on the boat.',
    build(r) {
      const guards: Gunman[] = [];
      const door = PLACES.vaultDoor;
      let alarm = false, crack = 0, waveT = 6, car: Vehicle | null = null, shotNear = false, live = true;
      r.onEnd(() => { live = false; });
      r.game.bus.on('shot', (e) => { if (live && e.byPlayer && dist2(e.from, door) < 45) shotNear = true; });
      // reinforcements arrive along the street (sidewalks either side + the road), never inside building lots
      const lanesX = [door.x, -P + 4, -P - 4, -P - 11.5];
      const ring = (n: number, rad: number, hostile: boolean) => {
        for (let i = 0; i < n; i++) {
          const x = lanesX[Math.floor(Math.random() * lanesX.length)];
          const z = door.z + (Math.random() < 0.5 ? -1 : 1) * rad * (0.6 + Math.random() * 0.4);
          guards.push(r.actors.spawnGunman(x, z, { hostile, accuracy: 0.34, range: 70, health: 120, tint: 0x1c2a48 }));
        }
      };
      const raise = (r: Run, why: string) => {
        if (alarm) return;
        alarm = true;
        for (const gm of guards) gm.hostile = true;
        ring(3, 22, true);
        r.toast('ALARM', why);
        r.say('So much for subtle. Shoot your way in, darling.');
      };
      return [
        O.call((r) => {
          (r.game as any).weapons?.give('rifle', 240);
          (r.game as any).weapons?.give('shotgun', 24);
          r.game.player.armor = 100;
          r.toast('LUX SENDS HER REGARDS', '+240 rifle · +24 shotgun · full armour');
          const posts: Vec[] = [{ x: door.x, z: door.z + 16 }, { x: door.x, z: door.z - 18 }, { x: -P - 11.5, z: door.z + 4 }, { x: door.x, z: door.z + 30 }];
          for (const p of posts) guards.push(r.actors.spawnGunman(p.x, p.z, { hostile: false, accuracy: 0.34, range: 70, health: 120, tint: 0x1c2a48 }));
        }),
        // --- stage 1: stealth approach
        O.all([
          O.goTo(door, 3, { text: 'Sneak to the Halcyon Vault service door — on foot, avoid the guards', onFoot: true, color: '#4dd8ff' }),
          O.custom(() => (alarm ? 'ALARM RAISED' : ''), (r) => {
            if (alarm) return false;
            const pp = r.game.player.position;
            if (guards.some((g) => g.alive && g.position.distanceTo(pp) < 9)) raise(r, 'a guard spotted you');
            else if (guards.some((g) => g.hostile || !g.alive) || shotNear) raise(r, 'gunfire at the vault');
            return false;
          }, { bg: true }),
        ]),
        // --- stage 2: shootout
        O.call((r) => {
          if (!alarm) { r.vars.stealth = true; r.toast('UNSEEN', 'stealth bonus +$5,000'); r.game.bus.emit('cash', { amount: 5000, reason: 'stealth bonus' }); }
          alarm = true;
          for (const gm of guards) gm.hostile = true;
          ring(4, 26, true);
          r.say('Security response team incoming. Hold the door!');
        }),
        O.eliminate(() => guards, 'Neutralise Halcyon security'),
        // --- stage 3: vault timer
        O.say("Door's yours. Stay on the panel while the drill works. More will come."),
        O.all([
          O.custom(() => (crack < 1 && dist2(r.game.player.position, door) > 6 ? 'Get back to the vault panel!' : 'Crack the vault — stay by the panel'), (r, dt) => {
            if (dist2(r.game.player.position, door) < 6) crack += dt / 30;
            waveT -= dt;
            if (waveT <= 0 && crack < 0.95) { waveT = 11; ring(2, 34, true); r.toast('', 'more security incoming'); }
            return crack >= 1;
          }, { target: () => door, meter: () => ({ v: crack, label: `DRILL ${Math.floor(crack * 100)}%` }) }),
          O.timer(110, true),
        ]),
        // --- stage 4: 5-star escape to the boat
        O.call((r) => {
          for (const gm of guards) if (gm.alive) gm.accuracy *= 0.7;
          heatTo(r, 5);
          car = r.actors.spawnCar('suv-luxury', PARK.scoreCar, { parked: true, color: 0x0c0c10, health: 260 });
          r.toast('VAULT OPEN', 'now get to the boat');
          r.say("Armoured Aurelian out front. Pier Nine, south-west corner. The boat won't wait!");
        }),
        O.all([
          O.goTo(PLACES.boat, 12, { text: 'Reach the speedboat at Pier Nine', color: '#4dd8ff' }),
          O.timer(260, true),
        ]),
        O.call((r) => { r.game.wanted.clear(); r.toast('CLEAN GETAWAY', 'the boat slips into the dark'); }),
      ];
    },
  },
];
