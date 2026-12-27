import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { Runner } from '../Runner';
import { talk, type DialogueLine } from '../Dialogue';
import type { Vec } from '../Geo';
import type { MissionDef, Objective, Run } from '../types';
import { RIDE_CORVA, RIDE_DOCKS, RIDE_WREN, ride } from './rides';

/** SALT & SMOKE — Act 1: "Debts". The player arrives owing Mama Corva $25,000. */

/** Push heat to at least `stars` (Wanted: level = floor(heat/100 + 0.8)). */
function heatTo(r: Run, stars: number) {
  const w = r.game.wanted, need = stars * 100 - 70;
  if (w.heat < need) w.addHeat(need - w.heat);
}

/** Profile helpers: game.profile is the S414 facade; fall back silently if it is absent. */
const prof = (r: Run) => (r.game as any).profile as { get?: <T>(ns: string, key: string, def: T) => T; set?: (ns: string, key: string, value: unknown) => boolean } | undefined;
const storyGet = (r: Run, key: string, def: unknown) => { try { return prof(r)?.get?.('story', key, def) ?? def; } catch { return def; } };
const storySet = (r: Run, key: string, value: unknown) => { try { prof(r)?.set?.('story', key, value); } catch { /* profile optional */ } };

const weapons = (r: Run) => (r.game as any).weapons as { give?: (key: string, n: number) => void } | undefined;

const CORVA: Vec = { x: -234.5, z: 41 }; // east sidewalk of road x=-246, back of the laundromat
const CARWASH: Vec = { x: -398.5, z: 123 }; // east sidewalk of road x=-410
const DOCKS_OFFICE: Vec = { x: -398.5, z: -41 };
const WREN: Vec = { x: 11.5, z: -41 }; // Crown Heights sidewalk

const SHOPS: { at: Vec; name: string; owes: number; bark: string }[] = [
  { at: { x: 175.5, z: 123 }, name: 'Tide & Thread boutique', owes: 1400, bark: 'Boutique keeper. Silk voice, hard ledger.' },
  { at: { x: 257.5, z: 41 }, name: 'Volt Rush stall', owes: 1100, bark: 'Stall keeper. Loud sign, nervous hands.' },
  { at: { x: 339.5, z: -123 }, name: 'Ochre Hill Hardware', owes: 1700, bark: 'Hardware owner. He runs when the till rings.' },
];

/** End-of-mission walk back to Corva for a spoken debrief. */
function debrief(lines: DialogueLine[]): Objective[] {
  return [
    O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
    talk(lines),
  ];
}

export const ACT1_MISSIONS: MissionDef[] = [
  {
    id: 'debt-ferry', title: 'Fresh Off the Ferry', contact: 'corva', giver: CORVA, requires: ['test-drive'],
    blurb: 'You owe Mama Corva $25,000. She wants a word, and a down payment.', reward: { cash: 2500, respect: 40 }, par: 180,
    intro: ['Ferry drops you, and straight to me. That is the way it works now.', 'Twenty-five thousand, kid. I am patient, but I am not a charity.', 'Sign the ledger, take the errands, and the number shrinks. That is the whole religion.'],
    outro: 'Good. The docks keep their own ledger. I keep mine in ink.',
    build() {
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva at the laundromat', onFoot: true }),
        talk([
          { who: 'corva', text: 'Fresh off the ferry, pockets empty, debt full. Classic.' },
          { who: 'player', text: 'I have five hundred. Now. The rest is a schedule, not a mystery.' },
          { who: 'corva', text: 'Five hundred today, or interest on the rest. Interest is how small debts grow sea legs.', choice: [
            { label: 'Pay $500 now', value: 'pay' },
            { label: 'Owe the interest', value: 'owe' },
          ] },
          { who: 'corva', text: 'Done either way. Run my errands and the number shrinks. Run other people\'s, and it grows.' },
          { who: 'player', text: 'And if I run yours badly?' },
          { who: 'corva', text: 'Then we do not discuss it. We discuss the next errand, louder.' },
        ]),
        O.call((r) => {
          storySet(r, 'debt', 25000);
          if (r.vars.choice === 'pay') {
            r.game.bus.emit('cash', { amount: -500, reason: 'down payment to Mama Corva' });
            storySet(r, 'corvaPaid', true);
            storySet(r, 'debt', 24500);
            r.toast('DOWN PAYMENT', '-500 dollars to Mama Corva');
          } else {
            storySet(r, 'corvaPaid', false);
            r.toast('INTEREST NOTED', 'Corva will remember. So will the price list.');
          }
        }),
        O.goTo({ x: -234.5, z: 49 }, 3, { text: 'Sign the ledger at the laundromat\'s back door', onFoot: true, hold: 2 }),
        O.say('First errand is tomorrow. People on the Strip and in Palm Flats owe me. Bring it back in one piece.'),
      ];
    },
  },
  {
    id: 'debt-spin', title: 'Spin Cycle', contact: 'corva', giver: CORVA, requires: ['debt-ferry'],
    blurb: 'Three shopkeepers owe Corva. Collect, politely or otherwise.', reward: { cash: 4500, respect: 60 }, par: 420,
    intro: ['Laundromat money washes clean. Other people\'s money needs a hand.', 'Three names, two districts. One of them runs. Catch him on foot.'],
    outro: 'Cash in the tin, kid. You collect like you mean it.',
    build(r) {
      r.vars.stands = SHOPS.slice(0, 2); // the two who do not run stand at their shops (Contacts.ts)
      const seq: Objective[] = [
        ride(RIDE_CORVA), // the first shop is 410 m away
        O.goTo(CORVA, 4, { text: 'Take the debtor list from Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Three tins, three addresses. Tide & Thread on the Strip, a Volt Rush stall, and Ochre Hill Hardware out in Palm Flats.' },
          { who: 'player', text: 'And the one who runs?' },
          { who: 'corva', text: 'Hardware. He has a fast pair of boots and a slow pair of hands. Catch him on foot, or he will be catching a bus.' },
        ]),
      ];
      SHOPS.forEach((shop, idx) => {
        const runner = idx === 2;
        if (runner) {
          // The third debtor bolts on foot: chase the fleeing marker, then talk him down.
          const flee = new Runner(shop.at, -240, 0);
          let lastD = 60, mk = -1;
          const chase = O.custom('Catch the hardware owner on foot', (r, dt) => {
            if (r.game.player.vehicle) return false;
            const p = r.game.player.position;
            lastD = flee.update(p.x, p.z, dt);
            return lastD < 3;
          }, {
            start: (r) => { flee.show(r); mk = r.markers.add(0, 0, { kind: 'chevron', color: '#ffd84a', follow: () => ({ x: flee.x, y: 2.6, z: flee.z }) }); },
            end: (r) => { r.markers.remove(mk); },
            target: () => ({ x: flee.x, z: flee.z }),
            meter: () => ({ v: Math.max(0, 1 - lastD / 60), label: 'CATCH HIM' }),
          });
          seq.push(chase);
        } else {
          seq.push(O.goTo(shop.at, 4, { text: `Find the ${shop.name} keeper`, onFoot: true }));
        }
        seq.push(O.say(shop.bark));
        seq.push(talk([
          { who: shop.name, text: `Corva? She sends a collector now? I was going to mail it. Slow mail. Very slow mail.` },
          { who: 'player', text: `The tin, please. ${shop.owes} dollars. No spin cycle required.` },
          { who: shop.name, text: 'Fine, fine. But if I pay, you walk away and nobody sees a thing.', choice: [
            { label: 'Take it and go', value: 'paid' },
            { label: 'Stall for a discount', value: 'stall' },
          ] },
        ]));
        seq.push(O.call((r) => {
          const full = r.vars.choice === 'paid';
          r.bonus(`${shop.name}`, full ? shop.owes : Math.round(shop.owes * 0.6));
          r.toast(full ? 'COLLECTED' : 'COLLECTED (SHORT)', `${shop.name} · ${full ? shop.owes : Math.round(shop.owes * 0.6)} dollars`);
          r.say(full ? 'Smooth. Next.' : 'Stalled. Corva will hear about the haircut.');
        }));
      });
      seq.push(...debrief([
        { who: 'corva', text: 'Three tins, one tin, no tins. The docks keep score either way.' },
        { who: 'player', text: 'One of them tried to mail it. Slow mail.' },
        { who: 'corva', text: 'Then he will mail his next payment from a cell. Next errand: a van full of dirty cash.' },
      ]));
      return seq;
    },
  },
  {
    id: 'debt-clean-sheets', title: 'Clean Sheets', contact: 'corva', giver: CORVA, requires: ['debt-spin'],
    blurb: 'Drive a laundry van of dirty cash to the car wash. Four minutes. Rivals inbound.', reward: { cash: 6000, respect: 80 }, par: 240,
    intro: ['The van is loaded with cash that has seen worse places than a dryer.', 'A rival crew knows the route. Four minutes to the car wash. Drive like the sheets are hot.', 'If the van folds, the cash folds with it. I do not pay for origami.'],
    outro: 'Clean van, clean hands, slightly dirty conscience. That is the trade.',
    build(r) {
      let van: Vehicle | null = null;
      const rivals: Vehicle[] = [];
      let retarget = 0;
      return [
        O.call((r) => {
          van = r.actors.spawnCar('van', { x: -256.2, z: 57, yaw: 0 }, { parked: true, color: 0x8a5aff });
          rivals.push(r.actors.spawnCar('muscle', { x: -190, z: 86.5, yaw: Math.PI / 2 }, { color: 0xb02a2a }));
          rivals.push(r.actors.spawnCar('sedan-sports', { x: -190, z: -77.5, yaw: Math.PI / 2 }, { color: 0x2a6ab0 }));
        }),
        O.enterVehicle(() => van, 'Get in the laundry van'),
        O.checkpoint('Laundry van', (r) => { van = r.game.player.vehicle; }),
        O.say('Car wash at the far docks. The clock starts at the big junction.'),
        O.goTo({ x: -328, z: 82 }, 12, { text: 'Drive west to the docks junction', inVehicle: () => van }),
        O.all([
          O.deliver(() => van, CARWASH, 'Deliver the van to the car wash', 9),
          O.timer(240, true),
          O.keepVehicleHealthAbove(() => van, 5, 'LAUNDRY VAN'),
          O.custom('', (r, dt) => {
            retarget -= dt;
            if (retarget <= 0 && van) {
              retarget = 3;
              for (const rv of rivals) if (!rv.destroyed && rv.driver === 'ai') r.actors.drive(rv, { cruise: 24, aggression: 0.9, goal: van.position.clone() });
            }
            return false;
          }, { bg: true }),
        ]),
        O.call((r) => {
          if (storyGet(r, 'corvaPaid', false)) {
            r.bonus('No interest', 1000);
            r.toast('INTEREST SKIPPED', 'The down payment paid for itself.');
          } else {
            r.bonus('Interest owed', -750);
            r.toast('INTEREST ADDED', '-750 dollars. Pay Corva next time.');
          }
        }),
        ...debrief([
          { who: 'corva', text: 'Van is clean. Cash is quiet. You drive like you have something to lose.' },
          { who: 'player', text: 'I do. It is called a deposit.' },
          { who: 'corva', text: 'Then keep it. Next job is wet and dark: the harbour ledger, tonight.' },
        ]),
      ];
    },
  },
  {
    id: 'debt-low-water', title: 'Low Water', contact: 'corva', giver: CORVA, requires: ['debt-clean-sheets'], hours: [20, 4],
    blurb: 'Steal the harbour-master\'s ledger from the docks office, then lose two stars.', reward: { cash: 7500, respect: 100 }, par: 300,
    intro: ['Harbour-master keeps a ledger of every boat, bribe and body. Tonight it is mine.', 'Office at the west docks. Ledger in the back. Then run — the alarm is not polite.'],
    outro: 'Ledger in hand. The harbour will have to start lying from memory.',
    bot: { goals: [{ when: '^Lose the cops', x: 175.5, z: 205 }] }, // run across town instead of standing at the office door
    build(r) {
      const guards: Gunman[] = [];
      const guards2: Gunman[] = [];
      return [
        O.call((r) => { weapons(r)?.give?.('rifle', 150); r.toast('+150 RIFLE ROUNDS', 'AR-Rattler — press 5'); }),
        ride(RIDE_CORVA), ride(RIDE_DOCKS), // there, and away from two stars in three minutes
        O.goTo({ x: -398.5, z: -33 }, 4, { text: 'Scout the office window', onFoot: true, hold: 2 }),
        O.goTo(DOCKS_OFFICE, 5, { text: 'Slip into the docks office', onFoot: true, hold: 3 }),
        O.collect([{ x: -398.5, z: -47 }], 'Take the harbour-master\'s ledger', { radius: 2.4 }),
        O.call((r) => {
          heatTo(r, 2);
          // all guards on the street side: the yard's chain-link fence (x -396) stops bullets
          guards.push(r.actors.spawnGunman(-400.2, -52, { hostile: true, tint: 0xff6a4a }));
          guards.push(r.actors.spawnGunman(-400.2, -39, { hostile: true, tint: 0xff6a4a }));
          r.game.bus.emit('crime', { kind: 'theft', heat: 0, position: r.game.player.position.clone() });
          r.toast('ALARM!', 'Two stars. Ledger secured.');
          r.say('They are coming! Deal with the guards, then lose the cops!');
        }),
        O.eliminate(() => guards, 'Deal with the docks guards'),
        O.call((r) => {
          guards2.push(r.actors.spawnGunman(-403, -58, { hostile: true, tint: 0xff9a3a }));
          heatTo(r, 2);
          r.toast('REINFORCEMENTS', 'One more guard, from down the street.');
        }),
        O.eliminate(() => guards2, 'Deal with the second guard'),
        O.all([
          O.escapeWanted('Lose the cops'),
          O.timer(180, true),
        ]),
        ...debrief([
          { who: 'corva', text: 'Ledger. No stars on you, no blood on the floor. Mostly.' },
          { who: 'player', text: 'The harbour will have to start lying from memory.' },
          { who: 'corva', text: 'Good. Now a developer named Wren wants to buy my problem. Go and hear him out. Politely.' },
        ]),
      ];
    },
  },
  {
    id: 'debt-wrens-offer', title: "Wren's Offer", contact: 'wren', giver: WREN, requires: ['debt-low-water'],
    blurb: 'Silas Wren has a proposal: clear the debt, spy on Corva.', reward: { cash: 9000, respect: 120 }, par: 300,
    intro: ['Silas Wren. Developer. Polite. Expensive.', 'He has been watching the docks for months. Now he wants to watch them through your eyes.', 'Whatever he offers, weigh it against what Corva already owns of you.'],
    outro: 'One debt, one master. For now. The bay keeps its own counsel.',
    build(r) {
      const reportAt = () => (r.vars.choice === 'corva' ? CORVA : { x: 175.5, z: 205 });
      return [
        ride(RIDE_WREN), // the report is 250 to 300 m away
        O.goTo(WREN, 4, { text: 'Meet Silas Wren in Crown Heights', onFoot: true }),
        talk([
          { who: 'wren', text: 'Mama Corva pays well, I am told. She also buries people well.' },
          { who: 'player', text: 'I have heard the second part more than the first.' },
          { who: 'wren', text: 'Clear the twenty-five thousand. Tonight. Then tell me what she plans, and I will make you rich enough to retire from debt forever.', choice: [
            { label: 'Accept: spy on Corva', value: 'wren' },
            { label: 'Stay loyal to Corva', value: 'corva' },
            { label: 'Ask for proof first', value: 'wren' },
          ] },
          { who: 'wren', text: 'Wise either way. Choose once, and the bay will remember.' },
        ]),
        O.call((r) => {
          const choice = r.vars.choice === 'corva' ? 'corva' : 'wren';
          storySet(r, 'act1Choice', choice);
          storySet(r, 'trust', { corva: choice === 'corva' ? 2 : -1, wren: choice === 'wren' ? 2 : -1 });
          r.toast('CHOICE MADE', choice === 'wren' ? 'You walk with Wren.' : 'You stand with Corva.');
        }),
        O.goTo(reportAt, 4, {
          get text() { return r.vars.choice === 'corva' ? 'Report back to Corva' : 'Report to Wren\'s people on the Strip'; },
          onFoot: true,
          hold: 2,
        }),
        talk((r) => [ // only the side that was chosen
          { who: 'player', text: 'I have made my choice. The debt is settled one way or the other.' },
          r.vars.choice === 'corva' ? { who: 'corva', text: 'Loyalty is a currency too, kid. Spend it wisely.' }
            : { who: 'wren', text: 'Loyalty is a currency too. I intend to mint it. Come and see what I am building.' },
        ]),
        O.say('Act 1 is settled. The bay is not.'),
      ];
    },
  },
];

