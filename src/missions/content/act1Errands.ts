import type { Vehicle } from '../../entities/Vehicle';
import { O } from '../Objectives';
import { talk, type DialogueLine } from '../Dialogue';
import type { Vec } from '../Geo';
import type { MissionDef, Objective, Run } from '../types';
import { PAY } from '../../systems/Bank';
import { SUBS } from '../../world/Blackout';
import { RIDE_CORVA, ride } from './rides';

/**
 * SALT & SMOKE — [D8] The Debtor's Errands: three side arcs for Mama Corva after Act 1
 * (debt-wrens-offer). Each one moves story.trust.corva by +1 (clamped -2..+2, the Act 1/Act 2
 * ledger) and the third unlocks the repeatable 'corva-cover-run' gig, capped at one run per
 * 24 in-game hours (1 in-game hour = 60 real seconds at the default clock rate, so the cap is
 * game.time + 1440 s). No new venues, no new draws: every stop is an existing laundromat, pier,
 * substation or sidewalk, and all state rides the story profile namespace.
 */

const CORVA: Vec = { x: -234.5, z: 41 }; // east sidewalk of road x=-246, back of the laundromat
const LAUNDROMAT_BACK: Vec = { x: -234.5, z: 49 }; // the laundromat's back door, on the pavement
const TIDE_SPIN: Vec = { x: -142, z: 93 }; // Tide & Spin door, Rust Docks (RoomLaundromat)
const PIER: Vec = { x: 262, z: 600 }; // pier forecourt, south of the beach road
const FERRY_DOCK: Vec = { x: 235.5, z: 640 }; // the west rail of the carnival deck, beside the ferry's berth (FerryStops)

// Derived from Blackout's SUBS (Northwest park, Southeast beach park, Harbour)
// so the errand can never drift from the pads the blackout repairs. Same
// order, names and repair rules as before; only the two park pads moved.
const SUBSTATIONS: { at: Vec; name: string }[] = SUBS.map((s) => ({ at: { x: s.x, z: s.z }, name: s.name }));

const DEBTORS: { at: Vec; name: string; owing: number; bark: string }[] = [
  { at: { x: -70.5, z: 41 }, name: 'Corner deli keeper', owing: 300, bark: 'Deli keeper. Salt on the counter, silence in the till.' },
  { at: { x: 257.5, z: -41 }, name: 'News-stand owner', owing: 320, bark: 'News-stand owner. Headlines about everyone but himself.' },
  { at: { x: 11.5, z: 287 }, name: 'Hardware clerk', owing: 280, bark: 'Hardware clerk. Wrench in hand, wallet in the other room.' },
];

/** 24 in-game hours in game.time seconds (1 in-game hour = 60 real seconds at timeScale 1/60). */
const GIG_COOLDOWN_S = 24 * 60;

const prof = (r: Run) => (r.game as any).profile as { get?: <T>(ns: string, key: string, def: T) => T; set?: (ns: string, key: string, value: unknown) => boolean } | undefined;
const storyGet = (r: Run, key: string, def: unknown) => { try { return prof(r)?.get?.('story', key, def) ?? def; } catch { return def; } };
const storySet = (r: Run, key: string, value: unknown) => { try { prof(r)?.set?.('story', key, value); } catch { /* profile optional */ } };

/** Move one side's trust by delta, clamped to -2..+2 (same ledger as Act 1 / Act 2). */
function trustShift(r: Run, who: 'corva' | 'wren', delta: number): number {
  const t = { ...((storyGet(r, 'trust', null) as { corva?: number; wren?: number } | null) ?? {}) };
  const next = Math.max(-2, Math.min(2, ((t[who] as number) ?? 0) + delta));
  t[who] = next;
  storySet(r, 'trust', t);
  return next;
}

/** End-of-errand walk back to Corva, trust +1, then the spoken debrief. */
function debrief(lines: DialogueLine[], note: string): Objective[] {
  return [
    O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
    O.call((r) => {
      const trust = trustShift(r, 'corva', 1);
      r.toast('CORVA TRUST', `Trust ${trust > 0 ? '+' : ''}${trust} · ${note}`);
    }),
    talk(lines),
  ];
}

export const ACT1_ERRANDS: MissionDef[] = [
  {
    id: 'corva-change-for-the-docks', title: 'Change for the Docks', contact: 'corva', giver: CORVA,
    requires: ['debt-wrens-offer'],
    blurb: 'Three parcels, two laundromats, one pier. Corva pays in kind and counts in ink.',
    reward: { cash: PAY.job, respect: 20 }, par: 480,
    intro: [
      'Act 1 is settled. The errands are not. That is how the docks stay honest.',
      'Three parcels. Laundromat to laundromat to pier. Keep them dry, keep them quiet, keep them moving.',
      'A parcel is a promise with a tag on it. Do not let one sit in the rain.',
    ],
    outro: 'Parcels home, hands clean. The pier owes you a nod now, kid.',
    build() {
      const legs: { from: Vec; fromText: string; to: Vec; toText: string }[] = [
        { from: LAUNDROMAT_BACK, fromText: 'Take parcel one from the laundromat back room', to: TIDE_SPIN, toText: 'Hand parcel one to Tide & Spin' },
        { from: TIDE_SPIN, fromText: 'Take parcel two from Tide & Spin', to: PIER, toText: 'Deliver parcel two to the pier forecourt' },
        { from: PIER, fromText: 'Take parcel three off the pier', to: FERRY_DOCK, toText: 'Set parcel three at the ferry dock' },
      ];
      const seq: Objective[] = [
        ride(RIDE_CORVA),
        O.goTo(CORVA, 4, { text: 'Take the parcel tags from Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Three parcels, three tags. Back room to Tide & Spin, Tide & Spin to the pier, pier to the ferry dock.' },
          { who: 'player', text: 'And if one of them asks where it is going?' },
          { who: 'corva', text: 'Then it is going nowhere. Parcels do not talk. Neither do you. Carry on.' },
        ]),
      ];
      for (const [i, leg] of legs.entries()) {
        seq.push(O.goTo(leg.from, 3, { text: `${leg.fromText} (${i + 1}/3)`, onFoot: true, hold: 2 }));
        seq.push(O.goTo(leg.to, 4, { text: `${leg.toText} (${i + 1}/3)`, onFoot: true, hold: 2 }));
        seq.push(O.say(i === 0 ? 'Parcel one tagged and moving. The docks watch the tags, not the hands.' : i === 1 ? 'Parcel two on the pier. Third one is already calling the tide.' : 'All three delivered. Go and collect.'));
      }
      seq.push(...debrief([
        { who: 'corva', text: 'Dry, quiet, on time. You carry like a promise, kid.' },
        { who: 'player', text: 'What is next? Meters, or money?' },
        { who: 'corva', text: 'Meters. Wren likes his substations photographed by people who never raise a star.' },
      ], 'Change for the Docks done'));
      return seq;
    },
  },
  {
    id: 'corva-read-the-meter', title: 'Read the Meter', contact: 'corva', giver: CORVA,
    requires: ['corva-change-for-the-docks'],
    blurb: 'Photograph the three substations. Quietly. If a star goes up, the job is dead.',
    reward: { cash: PAY.gig, respect: 40 }, par: 600,
    intro: [
      'Wren keeps his substations shiny. I keep my receipts shinier.',
      'Three meters, three photographs, zero stars. Stand still, hold the shot, walk away like you were never there.',
      'If a cop looks at you funny, you have already failed. Slow is clean. Clean is paid.',
    ],
    outro: 'Three meters, three photographs, not a star in sight. The docks can read between the lines now.',
    build() {
      const seq: Objective[] = [
        ride(RIDE_CORVA),
        O.goTo(CORVA, 4, { text: 'Take the meter list from Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Northwest, Southeast, Harbour. Same list, same rule: no stars, no story.' },
          { who: 'player', text: 'What does a photograph prove, anyway?' },
          { who: 'corva', text: 'That the lights were on when nobody was watching. That is proof enough for a loan shark.' },
        ]),
        O.call((r) => {
          const start = r.game.wanted.level;
          r.failIf(() => r.game.wanted.level > start, 'A star went up — Corva sees you');
        }),
      ];
      SUBSTATIONS.forEach((s, i) => {
        seq.push(O.goTo(s.at, 5, { text: `Photograph the ${s.name} meter (${i + 1}/3)`, onFoot: true, hold: 2 }));
        seq.push(O.say(`Meter ${i + 1} read: ${s.name}. Quiet, clean, filed.`));
      });
      seq.push(...debrief([
        { who: 'corva', text: 'Three meters, no stars. You walk quieter than a dryer on low.' },
        { who: 'player', text: 'Next one pays better, I hope.' },
        { who: 'corva', text: 'Next one is debtors. On foot only. Cars make people brave.' },
      ], 'Read the Meter done'));
      return seq;
    },
  },
  {
    id: 'corva-quiet-collection', title: 'The Quiet Collection', contact: 'corva', giver: CORVA,
    requires: ['corva-read-the-meter'],
    blurb: 'Three debtors pay Corva only if you arrive on foot. No car, no bravado, no witnesses.',
    reward: { cash: PAY.score, respect: 60 }, par: 600,
    intro: [
      'Three names, three tins, one rule: you walk up to them, not drive at them.',
      'Cars make people brave. Boots make people honest. Collect like you own the pavement.',
      'The total is mine. The walking is yours. Pay me in patience, I will pay you in cash.',
    ],
    outro: 'Three tins, one quiet pocket. That is how the docks keep their ledger honest.',
    build() {
      const seq: Objective[] = [
        ride(RIDE_CORVA), // 400 m between the doors: park round the corner, walk up to them
        O.goTo(CORVA, 4, { text: 'Take the debtor list from Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Deli, news-stand, hardware. Each owes me a tin. Each pays only a pair of boots.' },
          { who: 'player', text: 'And if one of them runs?' },
          { who: 'corva', text: 'Then you run after him, on foot, and you do not raise a star doing it. Simple.' },
        ]),
      ];
      DEBTORS.forEach((d, i) => {
        seq.push(O.goTo(d.at, 4, { text: `Collect from the ${d.name} (${i + 1}/3)`, onFoot: true, hold: 2 }));
        seq.push(O.say(d.bark));
        seq.push(talk([
          { who: d.name, text: `Corva again? She sends boots now, not vans. Fine — the tin is yours, but walk away clean.` },
          { who: 'player', text: `${d.owing} dollars. No questions, no receipts, no car doors slamming behind me.` },
          { who: d.name, text: 'Take it. And kid — tell her we still love her. In a way.' },
        ]));
        seq.push(O.call((r) => r.toast('COLLECTED', `${d.name} · ${d.owing} dollars · on foot, as ordered`)));
        void i;
      });
      seq.push(...debrief([
        { who: 'corva', text: 'Three tins, boots only. You collect like the pavement is yours.' },
        { who: 'player', text: 'It feels like it is. Most days.' },
        { who: 'corva', text: 'Then keep it that way. From now on, the cover run is yours whenever you need it. Twenty-four hours between runs. I count in ink.' },
      ], 'The Quiet Collection done — cover run unlocked'));
      return seq;
    },
  },
  {
    // Repeatable gig unlocked by all three errands. Trials are always offered once
    // unlocked (Missions.available), so the 24 in-game-hour cap is enforced here
    // as a fail-fast gate instead of hiding the offer.
    id: 'corva-cover-run', title: "Corva's Cover Run", tag: 'CORVA GIG', kind: 'trial', contact: 'corva', giver: CORVA,
    requires: ['corva-change-for-the-docks', 'corva-read-the-meter', 'corva-quiet-collection'],
    blurb: 'A laundry van, three drops, one quiet hour. Repeatable — one run per 24 in-game hours.',
    reward: { cash: PAY.gig, respect: 30 },
    medals: { gold: 150, silver: 240, bronze: 360, unit: 's', lower: true },
    intro: ['Van is loaded, tags are cut, the docks are watching the road. Three drops, then Corva.'],
    outro: 'Van clean, tags cut, Corva paid. The cover holds another day.',
    build(r) {
      let van: Vehicle | null = null;
      const drops: Vec[] = [{ x: -164, z: 41 }, { x: -82, z: 123 }, { x: 41, z: 2.2 }]; // all three on the street, for the van
      const seq: Objective[] = [
        O.custom('', (run) => {
          const last = storyGet(run, 'corvaCoverRunAt', -1e9) as number;
          if (run.game.time >= last && run.game.time - last < GIG_COOLDOWN_S) { // the clock restarts with the page
            const waitH = Math.ceil((GIG_COOLDOWN_S - (run.game.time - last)) / 60);
            return `Corva counts in ink — ${waitH} in-game hour${waitH === 1 ? '' : 's'} until the next cover run`;
          }
          return true;
        }),
        O.call((run) => {
          van = run.actors.spawnCar('van', { x: -256.2, z: 57, yaw: 0 }, { parked: true, color: 0x8a5aff });
        }),
        O.goTo(CORVA, 4, { text: 'Take the cover-run tags from Corva', onFoot: true }),
        O.enterVehicle(() => van, 'Get in the laundry van'),
        O.checkpoint('Laundry van', (run) => { van = run.game.player.vehicle; }),
      ];
      drops.forEach((d, i) => {
        seq.push(O.goTo(d, 8, { text: `Drop parcel ${i + 1} of 3`, inVehicle: () => van, stop: true }));
      });
      seq.push(...debrief([
        { who: 'corva', text: 'Van clean, tags cut. The docks saw a laundry truck. That is the whole story.' },
        { who: 'player', text: 'Same time tomorrow, then.' },
        { who: 'corva', text: 'Same time, same ink. Twenty-four hours, kid. Not a minute less.' },
      ], 'cover run delivered'));
      seq.push(O.call((run) => storySet(run, 'corvaCoverRunAt', run.game.time))); // only a delivered run counts
      return seq;
    },
  },
];
