import { ashore, below } from './belowDeck';
import { BOARD_IN } from '../../world/casinoBelow';
import type { Boat } from '../../entities/Boat';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { talk, type DialogueLine } from '../Dialogue';
import { boatOk } from '../Craft';
import type { Vec } from '../Geo';
import type { MissionDef, Objective, Run } from '../types';
import type { HeistDef } from '../HeistPlanner';
import { PAY } from '../../systems/Bank';
import { sea } from './airPlaces';
import { RIDE_CORVA, RIDE_PIER, RIDE_WREN, ride } from './rides';
import { Runner } from '../Runner';

/** SALT & SMOKE — Act 2: "Leverage". Branches on story.act1Choice ('corva' | 'wren'),
 *  set by debt-wrens-offer; both branches converge in The Invitation. Trust in
 *  story.trust = { corva, wren } moves -2..+2 per choice, as in Act 1. */

const prof = (r: Run) => (r.game as any).profile as { get?: <T>(ns: string, key: string, def: T) => T; set?: (ns: string, key: string, value: unknown) => boolean } | undefined;
const storyGet = (r: Run, key: string, def: unknown) => { try { return prof(r)?.get?.('story', key, def) ?? def; } catch { return def; } };
const storySet = (r: Run, key: string, value: unknown) => { try { prof(r)?.set?.('story', key, value); } catch { /* profile optional */ } };
const choice = (r: Run): 'corva' | 'wren' => storyGet(r, 'act1Choice', 'corva') === 'wren' ? 'wren' : 'corva';

/** Move one side's trust by delta, clamped to -2..+2; returns the new value. */
function trustShift(r: Run, who: 'corva' | 'wren', delta: number): number {
  const t = { ...((storyGet(r, 'trust', null) as { corva?: number; wren?: number } | null) ?? {}) };
  const next = Math.max(-2, Math.min(2, ((t[who] as number) ?? 0) + delta));
  t[who] = next;
  storySet(r, 'trust', t);
  return next;
}

function heatTo(r: Run, stars: number) {
  const w = r.game.wanted, need = stars * 100 - 70;
  if (w.heat < need) w.addHeat(need - w.heat);
}

const CORVA: Vec = { x: -234.5, z: 41 };
const WREN: Vec = { x: 11.5, z: -41 };
const CARWASH: Vec = { x: -398.5, z: 123 };
const CRANE: Vec = { x: 435, z: 123 }; // Meridian II tower crane (ConstructionSite)
const HUT: Vec = { x: 451, z: 115 }; // site hut, north face of the yard
const TOWN_CAR: Vec = { x: -92.2, z: -102 }; // armoured town car, parked at the west kerb of road x=-82
const GUARD_POST: Vec = { x: -70.3, z: -102 }; // sidewalk guard watching the car
const FIXER_START: Vec = { x: 175.5, z: 205 }; // Wren's fixer, first seen here
const BERTH: Vec = { x: -633, z: 1717 }; // Puerto Fortuna west-jetty berth (isla2)
const GALA: Vec = { x: 288.5, z: 638 }; // carnival deck, 8 m from the Casino Boat's gangway: clear of its own boarding prompt

function crewOpts(...names: [string, number, 1 | 2 | 3 | 4 | 5][]): HeistDef['crew'] {
  const mk = (list: [string, number, 1 | 2 | 3 | 4 | 5][]) => list.map(([name, cut, skill]) => ({ name, cut, skill }));
  return [
    { role: 'driver', options: mk(names.slice(0, 3)) },
    { role: 'hacker', options: mk(names.slice(3, 6)) },
    { role: 'gunman', options: mk(names.slice(6, 9)) },
  ];
}

/** Act 3's board entry: the four leverage jobs are its setups, the Invitation is its finale. */
const GALA_DEF: HeistDef = {
  id: 'salt-smoke-gala',
  title: 'The Invitation',
  blurb: 'Both Corva and Wren want you at the Winter Festival gala on the Casino Boat. Whichever side you walk with, the bay watches. Set up Act 3, then take the finale.',
  setups: ['act2-two-masters', 'act2-foundations', 'act2-dry-cleaning', 'act2-tide-tables'],
  finale: 'act2-invitation',
  take: [PAY.big, PAY.heist * 2],
  approaches: ['quiet', 'loud'],
  crew: crewOpts(
    ['Dusty Malone', 8, 2], ['Petra Voss', 14, 4], ['Rook Delgado', 20, 5],
    ['Bit by Bit', 8, 2], ['Sable Quinn', 14, 4], ['Ghost in the Wire', 20, 5],
    ['Tidewater Tom', 8, 2], ['Briar Kade', 14, 4], ['Mara Ironhand', 20, 5],
  ),
};

function registerGala(game: unknown): boolean {
  try { return (game as any).heists?.register?.(GALA_DEF) === true; } catch { return false; }
}

export const ACT2_MISSIONS: MissionDef[] = [
  {
    id: 'act2-two-masters', title: 'Two Masters', contact: 'corva', giver: CORVA, requires: ['debt-wrens-offer'],
    bot: { goals: [{ when: 'town car', x: TOWN_CAR.x, z: TOWN_CAR.z }] },
    blurb: 'Two masters, one errand. Corva wants a tracker on Wren\'s town car; Wren wants Corva\'s ledger copy delivered to his fixer.',
    reward: { cash: PAY.big, respect: 140 }, par: 360,
    intro: ['Two masters now. That is leverage, kid, if you hold it right.', 'One errand either way. Do it clean and both of them owe you.'],
    outro: 'Done. Now both masters know you are expensive.',
    build(r) {
      if (choice(r) === 'corva') {
        // Corva branch: plant a tracker on Wren's armoured town car, out of the guard's reach.
        const guards: Gunman[] = [];
        return [
          ride(RIDE_CORVA),
          O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
          talk([
            { who: 'corva', text: 'Wren keeps his armoured town car on the avenue west of Crown Heights. His guard watches the door, not the wheels.' },
            { who: 'player', text: 'Tracker, then. Quiet, and away from the guard.' },
            { who: 'corva', text: 'Keep twelve metres from the guard while you work. He naps on schedule, but he does not nap on the car.' },
          ]),
          O.call((r) => { r.actors.spawnCar('suv-luxury', { ...TOWN_CAR, yaw: 0 }, { parked: true, color: 0x101418 }); guards.push(r.actors.spawnGunman(GUARD_POST.x, GUARD_POST.z, { hostile: false, tint: 0x3a5a8a })); }),
          O.all([
            O.goTo(TOWN_CAR, 3, { text: 'Plant the tracker on the town car — hold position', onFoot: true, hold: 3, color: '#4dd8ff' }),
            O.stayAwayFrom(() => guards[0] ? { x: guards[0].position.x, z: guards[0].position.z } : GUARD_POST, 12, { grace: 2, reason: 'The guard spotted you', warn: 'TOO CLOSE TO THE GUARD' }),
          ]),
          O.call((r) => { trustShift(r, 'corva', 1); r.toast('TRACKER PLANTED', 'Corva will hear the town car from here on out.'); }),
          ...[
            O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
            talk([
              { who: 'corva', text: 'Good. A tracker is a leash, and Wren is wearing it.' },
              { who: 'player', text: 'Next?' },
              { who: 'corva', text: 'Meridian II. A crane, a night, and a tower that does not need to finish. Go.' },
            ]),
          ],
        ];
      }
      // Wren branch: deliver Corva's ledger copy to Wren's fixer, tailing him at a distance.
      const fixer = new Runner(FIXER_START, 120, FIXER_START.z); // somebody to see, not only an arrow
      let done = false, tooClose = 0;
      return [
        ride(RIDE_WREN),
        O.goTo(WREN, 4, { text: 'Meet Silas Wren in Crown Heights', onFoot: true }),
        talk([
          { who: 'wren', text: 'Corva keeps a copy of her ledger in a tin by the laundromat. My fixer wants to read it.' },
          { who: 'player', text: 'You want me to steal from her, for you. Again.' },
          { who: 'wren', text: 'I want you to deliver it, quietly. Follow my fixer from the Strip. Fifteen to sixty metres. No closer.' },
        ]),
        O.call((r) => { fixer.show(r); delete r.vars.keeper; }),
        O.goTo({ x: FIXER_START.x, z: FIXER_START.z + 24 }, 5, { text: 'Go to the Strip and find Wren\'s fixer', onFoot: true }), // the tail begins here: 290 m away it was lost at once
        O.all([
          O.custom(() => done ? '' : 'Follow the fixer down the Strip', (r, dt) => {
            if (done) return true;
            if (fixer.walk(-3.2, dt)) { done = true; return true; }
            return false;
          }, { target: () => ({ x: fixer.x, z: fixer.z }), meter: () => ({ v: Math.max(0, Math.min(1, (FIXER_START.z - fixer.z) / (FIXER_START.z - 120))), label: 'TAIL' }) }),
          O.stayNear(() => ({ x: fixer.x, z: fixer.z }), 60, { grace: 5, reason: 'You lost the fixer', warn: 'CLOSE THE GAP' }),
          O.custom('', (r, dt) => {
            const d = Math.hypot(r.game.player.position.x - fixer.x, r.game.player.position.z - fixer.z);
            tooClose = d < 12 ? tooClose + dt : 0;
            return tooClose > 3 ? 'Too close — the fixer looked round' : false;
          }, { bg: true }),
        ]),
        O.goTo({ x: fixer.x, z: 120 }, 3, { text: 'Deliver the ledger copy to the fixer — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.call((r) => { trustShift(r, 'wren', 1); r.toast('LEDGER DELIVERED', 'Wren\'s fixer is reading. Corva will not be pleased.'); }),
        O.goTo(WREN, 4, { text: 'Report back to Wren', onFoot: true }),
        talk([
          { who: 'wren', text: 'Delivered. You handle a debt like an asset.' },
          { who: 'player', text: 'Next?' },
          { who: 'wren', text: 'A crane at Meridian II. Sabotage it at night, and the tower learns humility.' },
        ]),
      ];
    },
  },
  {
    id: 'act2-foundations', title: 'Foundations', contact: 'corva', giver: HUT, requires: ['act2-two-masters'], hours: [21, 4],
    blurb: 'Sabotage the Meridian II crane at night. Three points, two guards, no daylight.',
    reward: { cash: PAY.big + PAY.job, respect: 160 }, par: 420,
    intro: ['Meridian II. Sixty metres of crane, six floors of ambition.', 'Cut the foundations at night. Three points, then be gone before the morning pour.'],
    outro: 'The crane slews nowhere useful now. Foundations, remember, are just floors that fell down first.',
    build(r) {
      const guards: Gunman[] = [];
      const points: Vec[] = [
        { x: CRANE.x - 4, z: CRANE.z - 6 }, { x: CRANE.x + 5, z: CRANE.z + 5 }, { x: HUT.x, z: HUT.z + 6 },
      ];
      return [
        O.goTo(HUT, 4, { text: 'Reach the Meridian II site hut', onFoot: true }),
        talk([
          { who: 'corva', text: 'Crane mast, jib hinge, hut fuse box. Three points. I do not care about the order, I care about the dark.' },
          { who: 'player', text: 'And the guards?' },
          { who: 'corva', text: 'Two of them, on the yard fence. Deal with them, then work. Night only — the showreel sleeps when you do not.' },
        ]),
        O.call((r) => {
          guards.push(r.actors.spawnGunman(443, 118, { hostile: true, tint: 0xff9a3a }));
          guards.push(r.actors.spawnGunman(459, 128, { hostile: true, tint: 0xff9a3a }));
        }),
        O.eliminate(() => guards, 'Deal with the yard guards'),
        O.collect(points, 'Sabotage the crane points', { radius: 2.4, color: '#ff8a2e' }),
        O.call((r) => heatTo(r, 1)), // for the sabotage, not for the talk before it
        O.all([
          O.goTo({ x: 451, z: 96 }, 6, { text: 'Leave through the north gate', onFoot: true }),
          O.timer(90, true),
        ]),
        O.call((r) => { trustShift(r, 'corva', 1); r.toast('FOUNDATIONS CUT', 'The crane will not finish that tower tonight.'); }),
      ];
    },
  },
  {
    id: 'act2-dry-cleaning', title: 'Dry Cleaning', contact: 'corva', giver: CORVA, requires: ['act2-foundations'],
    blurb: 'Escort Corva\'s van through three ambushes — or rob it for Wren. Two stars either way.',
    reward: { cash: PAY.big + PAY.gig, respect: 180 }, par: 480,
    intro: ['A van full of dirty cash. Two stars, three ambushes.', 'Your choice of master. The van does not care.'],
    outro: 'Cash moved. Masters informed. Nobody clean.',
    build(r) {
      if (choice(r) === 'corva') {
        // Escort: drive Corva's van through three ambush points to the car wash.
        let van: Vehicle | null = null;
        const ambushes: { at: Vec; name: string; from: Vec[]; guards: Gunman[] }[] = [
          { at: { x: -328, z: 82 }, name: 'the docks junction', from: [{ x: -315, z: 71 }, { x: -341, z: 93.5 }], guards: [] },
          { at: { x: -369, z: 82 }, name: 'the harbour wall', from: [{ x: -356, z: 93.5 }, { x: -380, z: 93.5 }], guards: [] },
          { at: CARWASH, name: 'the car wash', from: [{ x: -398.5, z: 108 }, { x: -398.5, z: 138 }], guards: [] },
        ];
        return [
          O.goTo(CORVA, 4, { text: 'Take the van from Corva', onFoot: true }),
          talk([
            { who: 'corva', text: 'Van, three ambushes, one car wash. Drive it clean, keep the cash dry.' },
            { who: 'player', text: 'And if they shoot the van?' },
            { who: 'corva', text: 'Then the cash gets wet and I get expensive. Two stars, kid. Run.' },
          ]),
          O.call((r) => { van = r.actors.spawnCar('van', { x: -256.2, z: 57, yaw: 0 }, { parked: true, color: 0x8a5aff }); }),
          O.enterVehicle(() => van, 'Get in Corva\'s van'),
          O.call((r) => heatTo(r, 2)),
          ...ambushes.flatMap((a) => [
            O.call((r) => {
              for (const p of a.from) a.guards.push(r.actors.spawnGunman(p.x, p.z, { hostile: true, tint: 0xff6a4a })); // on the pavement: one stood inside a dock hall
              r.toast('AMBUSH!', `Ambush at ${a.name} — drive through it`);
            }),
            O.all([
              O.goTo(a.at, 10, { text: `Push through the ambush at ${a.name}`, inVehicle: () => van, stop: false }),
              O.keepVehicleHealthAbove(() => van, 5, 'VAN'),
            ]),
            O.eliminate(() => a.guards, 'Clear the ambush'),
          ]),
          O.all([
            O.deliver(() => van, CARWASH, 'Deliver the van to the car wash', 9),
            O.timer(300, true),
          ]),
          O.call((r) => { trustShift(r, 'corva', 1); r.toast('VAN CLEANED', 'Corva counts the cash twice. It is all there.'); }),
        ];
      }
      // Wren branch: rob Corva's van and run it to Wren.
      let van: Vehicle | null = null;
      return [
        ride(RIDE_WREN),
        O.goTo(WREN, 4, { text: 'Meet Silas Wren', onFoot: true }),
        talk([
          { who: 'wren', text: 'Corva\'s van leaves the laundromat loaded. Take it, drive it to me, and her leverage becomes mine.' },
          { who: 'player', text: 'Robbing my own debt-holder. Elegant.' },
          { who: 'wren', text: 'Two stars will follow. Four minutes is enough to be gone. Go.' },
        ]),
        O.call((r) => { van = r.actors.spawnCar('van', { x: -256.2, z: 57, yaw: 0 }, { parked: true, color: 0x8a5aff }); }),
        O.enterVehicle(() => van, 'Take Corva\'s van'),
        O.call((r) => heatTo(r, 2)), // for the theft, not 250 m before it
        O.all([
          O.goTo(WREN, 10, { text: 'Drive the stolen van to Wren', inVehicle: () => van, stop: true }),
          O.timer(240, true),
          O.keepVehicleHealthAbove(() => van, 5, 'VAN'),
        ]),
        O.call((r) => { trustShift(r, 'wren', 1); r.toast('VAN TAKEN', 'Wren pockets the cash. Corva will hear about it.'); }),
        O.goTo(WREN, 4, { text: 'Report back to Wren', onFoot: true }),
        talk([
          { who: 'wren', text: 'Beautiful. Leverage, properly laundered.' },
          { who: 'player', text: 'Next?' },
          { who: 'wren', text: 'The bay, at speed. A rival boat is waiting off the pier. Outrun it to Fortuna.' },
        ]),
      ];
    },
  },
  {
    id: 'act2-tide-tables', title: 'Tide Tables', contact: 'wren', giver: GALA, requires: ['act2-dry-cleaning'],
    bot: { goals: [{ when: 'Tie up at the west jetty', x: BERTH.x, z: BERTH.z, y: -0.6 }] },
    blurb: 'A boat chase across the bay to the Isla Fortuna marina. Outrun the rival, tie up slow.',
    reward: { cash: PAY.heist - PAY.big, respect: 220 }, par: 600,
    intro: ['A rival boat is waiting off the pier. Fortuna marina is the only door that matters.', 'Gates through the bay. Tie up under twelve kilometres an hour, or the harbour eats your hull.'],
    outro: 'Fortuna, on time, dry hull. The tide tables never lie twice.',
    build(r) {
      const b = () => r.vars.craft as Boat | undefined;
      let rival: Boat | null = null;
      const gates = sea(r.game, [
        { x: 304, z: 716 }, { x: 120, z: 790 }, { x: -100, z: 720 }, { x: -300, z: 700 },
        { x: -500, z: 800 }, { x: -600, z: 1200 }, { x: -633, z: 1600 },
      ]);
      const chaseRival: Objective = {
        bg: true, text: '',
        update(r) {
          if (!rival || !boatOk(rival)) return false;
          const pb = b();
          if (pb && boatOk(pb)) r.actors.craft.chase(rival, pb.position.x, pb.position.z);
          return false;
        },
      };
      return [
        O.goTo(GALA, 5, { text: 'Reach the casino boat berth', onFoot: true }),
        talk([
          { who: 'wren', text: 'Marlin by the casino boat. Rival boat behind you the whole way. Fortuna marina, slow at the end.' },
          { who: 'player', text: 'And if the rival wins?' },
          { who: 'wren', text: 'Then the tide tables get a footnote. Do not let them.' },
        ]),
        O.call((r) => {
          r.vars.craft = r.actors.craft.boat('speed-a', 298, 692, 0, undefined, true);
          rival = r.actors.craft.boat('speed-h', 311, 688, 0, undefined, false);
          heatTo(r, 2);
        }),
        O.enterBoat(b, 'Board the Marlin at the pier', (a) => { r.vars.craft = a; }),
        O.all([
          O.boatGates(gates, 20, 'Run the bay gates — Fortuna marina'),
          chaseRival,
          O.keepCraftAlive(b, 'HULL'),
          O.timer(360, true),
        ]),
        O.all([
          O.custom(() => 'Tie up at the west jetty berth — ease under 12 km/h', (r) => {
            const pb = b();
            if (!pb) return false;
            const d = Math.hypot(pb.position.x - BERTH.x, pb.position.z - BERTH.z);
            return d < 14 && Math.abs(pb.speed) < 12 / 3.6;
          }, { target: () => BERTH }),
          chaseRival,
          O.keepCraftAlive(b, 'HULL'),
          O.timer(90, true),
        ]),
        O.call((r) => {
          if (rival && boatOk(rival)) rival.driver = 'ai';
          trustShift(r, choice(r), 1);
          r.toast('TIDE TABLED', 'Fortuna marina. The rival never caught up.');
        }),
      ];
    },
  },
  {
    id: 'act2-invitation', title: 'The Invitation', contact: 'wren', giver: GALA, requires: ['act2-tide-tables'],
    blurb: 'Both masters invite you to the Winter Festival gala on the Casino Boat. Choose who walks beside you.',
    reward: { cash: PAY.heist, respect: 300 }, par: 300,
    intro: ['Two invitations. One boat. The Winter Festival gala.', 'Corva is aboard. Wren is aboard. So is every other debt you have ever owed.'],
    outro: 'The gala is over. Act 2 is leverage, spent. Act 3 is what you do with it.',
    build(r) {
      const seq: Objective[] = [
        O.call((r) => { registerGala(r.game); storySet(r, 'act2Done', true); }),
        below(O.goTo(BOARD_IN, 5, { text: 'Board the Casino Boat for the gala', onFoot: true, hold: 2 })),
        talk([
          { who: 'corva', text: 'You ran my errands, kid. Some of them were even for me.' },
          { who: 'wren', text: 'And you ran mine, more cleanly than you let on.' },
          { who: 'player', text: 'One table, two masters. Pick a chair.', choice: [
            { label: 'Sit with Corva', value: 'corva' },
            { label: 'Sit with Wren', value: 'wren' },
          ] },
          { who: 'corva', text: 'Salt keeps fish. Smoke keeps secrets. You keep choosing.' },
          { who: 'wren', text: 'The bay keeps score either way. Come and see what I have built next.' },
        ]),
        O.call((r) => {
          const side = r.vars.choice === 'corva' ? 'corva' : 'wren';
          trustShift(r, side, 2);
          trustShift(r, side === 'corva' ? 'wren' : 'corva', -1);
          storySet(r, 'act2Choice', side);
          const t = storyGet(r, 'trust', {}) as { corva?: number; wren?: number };
          r.toast('INVITATION ACCEPTED', `${side.toUpperCase()} trust ${t[side] ?? 0} · heist board unlocked`);
        }),
        ride(RIDE_PIER),
        ashore(O.goTo({ x: -24, z: 11.5 }, 6, { text: 'Walk the Winter Festival market in the city', onFoot: true })), // between its stalls, not on the crossing
        O.say('Act 2 is settled. The gala was the setup. The board is open — Act 3, whenever you are ready.'),
      ];
      return seq;
    },
  },
];
