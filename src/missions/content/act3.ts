import type { Boat } from '../../entities/Boat';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { talk } from '../Dialogue';
import { boatOk } from '../Craft';
import type { Vec } from '../Geo';
import type { MissionDef, Objective, Run } from '../types';
import { PAY } from '../../systems/Bank';
import { sea } from './airPlaces';
import { RIDE_FORTUNA, ride } from './rides';
import { TimingBar, ashore, below } from './belowDeck';
import { BOARD_IN, DANCE, DOORS, FY, GUARD_POST, GUARD_WAVE, LEDGER, MANIFESTS, SAFE_ROOM, STACKS, casinoBelow } from '../../world/casinoBelow';

/** SALT & SMOKE — Act 3: "The Tide Turns". Five missions on the Winter Festival
 *  casino boat, branching on the Act 1 / Act 2 trust ledger. story.trust =
 *  { corva, wren } moves -2..+2 per choice, clamped, exactly as in Act 2.
 *  The final choice writes story.act3Choice ('run' | 'own') for S479 to read. */

const prof = (r: Run) => (r.game as any).profile as { get?: <T>(ns: string, key: string, def: T) => T; set?: (ns: string, key: string, value: unknown) => boolean } | undefined;
const storyGet = (r: Run, key: string, def: unknown) => { try { return prof(r)?.get?.('story', key, def) ?? def; } catch { return def; } };
const storySet = (r: Run, key: string, value: unknown) => { try { prof(r)?.set?.('story', key, value); } catch { /* profile optional */ } };
const side = (r: Run): 'corva' | 'wren' => storyGet(r, 'act3Side', storyGet(r, 'act2Choice', 'corva')) === 'wren' ? 'wren' : 'corva';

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

/** Crew skill from the heist board (Act 2's gala def): hacker >= 3 = one fewer guard wave. */
function crewMods(r: Run) {
  try {
    const m = (r.game as any).heists?.modifiers?.('salt-smoke-gala') as { guardWaves: number; getawayTimerScale: number; quiet: boolean } | undefined;
    return m ?? { guardWaves: 0, getawayTimerScale: 1, quiet: false };
  } catch { return { guardWaves: 0, getawayTimerScale: 1, quiet: false }; }
}

const BOAT: Vec = { x: 288.5, z: 638 }; // carnival deck, 8 m from the Casino Boat's gangway: clear of its own boarding prompt
const AFT: Vec = { x: DOORS.aft.x - 2.5, z: DOORS.aft.z }; // on the pier in front of the crew stairs
const BERTH: Vec = { x: -633, z: 1717 }; // Puerto Fortuna west-jetty berth
const DOCK: Vec = { x: -622, z: 1723 }; // on the deck of the west jetty, beside the berth (the berth itself is water: nobody can stand there)
const CORVA: Vec = { x: -234.5, z: 41 }; // where she waits
const PIER: Vec = { x: 262, z: 620 }; // pier, for the 'run' ending

/** A 90 s timing-bar breach: E in the green zone three times, three misses and the vault alarm wins. */
function vaultBreach(r: Run): Objective {
  let hits = 0, misses = 0, elapsed = 0, bar: TimingBar | null = null;
  const centre = (t: number) => 0.5 + 0.28 * Math.sin(t * 0.55);
  const pos = (t: number) => 0.5 + 0.5 * Math.sin(t * 2.1);
  return O.custom(() => `Breach the dance-floor vault — ${hits}/3 · E in the green`, (r, dt) => {
    elapsed += dt;
    bar ??= new TimingBar(0.13);
    bar.set(pos(elapsed), centre(elapsed));
    r.vars.green = Math.abs(pos(elapsed + dt) - centre(elapsed + dt)) < 0.09; // for the test bot, whose key lands one frame later
    (r.game as any).interact?.line?.('Crack the panel in the green');
    if (r.game.input.pressed('KeyE')) {
      const p = pos(elapsed);
      if (Math.abs(p - centre(elapsed)) < 0.13) { hits++; r.toast('VAULT PANEL', `${hits}/3 panels cracked`); }
      else { misses++; r.toast('WRONG PANEL', `Alarm risk ${misses}/3 — steady hands`); }
      if (hits >= 3) return true;
      if (misses >= 3) return 'The vault alarm beat you to it';
    }
    if (elapsed > 90) return 'Ninety seconds, and the vault is still shut';
    return false;
  }, {
    target: () => DANCE,
    end: (r) => { bar?.remove(); bar = null; r.vars.green = false; },
    meter: () => ({ v: Math.min(1, elapsed / 90), label: 'VAULT', danger: misses >= 2 }),
    timeLeft: () => Math.max(0, 90 - elapsed),
  });
}

export const ACT3_MISSIONS: MissionDef[] = [
  {
    id: 'act3-invitation', title: 'The Invitation', contact: 'wren', giver: BOAT, requires: ['act2-invitation'],
    bot: { goals: [{ when: 'Board the Casino Boat', x: BOARD_IN.x, z: BOARD_IN.z }] },
    blurb: 'Board the Casino Boat as a guest. Wren wants the safe-room. Corva wants the table. Pick a chair.',
    reward: { cash: PAY.big, respect: 300 }, par: 300,
    intro: ['The Winter Festival gala sails tonight. You are on the guest list, twice over.', 'Find Wren\'s safe-room before the band starts. Whose side of the boat do you stand on?'],
    outro: 'Safe-room found. The gala knows your name now — and so does the other side.',
    build(r) {
      return [
        below(O.goTo(BOARD_IN, 5, { text: 'Board the Casino Boat for the gala', onFoot: true, hold: 2 })),
        talk([
          { who: 'wren', text: 'Safe-room on the quarterdeck. Bring me what Corva left on the dance floor, and the debt dies tonight.' },
          { who: 'corva', text: 'Ledger is mine, Wren. My crew, my money, my boat. You came aboard as my guest, kid.' },
          { who: 'player', text: 'Two invitations, one room. I pick a chair.', choice: [
            { label: 'Walk with Corva', value: 'corva' },
            { label: 'Walk with Wren', value: 'wren' },
          ] },
          { who: 'wren', text: 'Then the safe-room, and we settle it in private.' },
          { who: 'corva', text: 'Salt keeps fish. Smoke keeps secrets. Choose, and choose fast.' },
        ]),
        O.call((r) => {
          const s = r.vars.choice === 'wren' ? 'wren' : 'corva';
          storySet(r, 'act3Side', s);
          trustShift(r, s, 1);
          trustShift(r, s === 'corva' ? 'wren' : 'corva', -1);
          r.toast('SIDE CHOSEN', `${s.toUpperCase()} trust moved · the safe-room is yours to find`);
        }),
        below(O.goTo(SAFE_ROOM, 3, { text: 'Find Wren\'s safe-room — hold position', onFoot: true, hold: 3, color: '#4dd8ff' })),
        O.call((r) => {
          const s = side(r);
          r.toast('SAFE-ROOM', s === 'wren' ? 'Wren\'s plans, in a locked drawer. Corva\'s list, right beside them.' : 'Corva\'s list, in plain sight. Wren\'s plans, in a locked drawer.');
        }),
        ashore(O.goTo(BOAT, 5, { text: 'Return to the gangway — hold position', onFoot: true, hold: 2 })),
        O.say('Safe-room found. Now the two doors: ledger or crew. Both sides are watching which one you open.'),
      ];
    },
  },
  {
    id: 'act3-two-doors', title: 'Two Doors', contact: 'corva', giver: BOAT, requires: ['act3-invitation'],
    blurb: 'Corva wants the ledger taken. Wren wants the crew taken. The other door costs trust.',
    reward: { cash: PAY.big + PAY.gig, respect: 340 }, par: 420,
    intro: ['Two doors off the dance floor. One is a ledger. One is a crew manifest.', 'Open the wrong one and the other master hears about it.'],
    outro: 'One door opened. The other side just lost a friend.',
    build(r) {
      if (side(r) === 'corva') {
        // Corva branch: take the ledger, out of the dance-floor guard's reach.
        const guards: Gunman[] = [];
        return [
          below(O.goTo(BOARD_IN, 5, { text: 'Board the Casino Boat', onFoot: true, hold: 2 })),
          talk([
            { who: 'corva', text: 'The ledger, kid. Dance-floor cabinet, under the brass. His guard watches the door, not the cabinet.' },
            { who: 'player', text: 'And if he sees me?' },
            { who: 'corva', text: 'Then Wren gets his crew and I get a funeral. Keep twelve metres. Take it clean.' },
          ]),
          O.call((r) => { guards.push(r.actors.spawnGunman(GUARD_POST.x, GUARD_POST.z, { hostile: false, strafe: 0, tint: 0x3a5a8a }, FY)); }),
          below(O.all([
            O.goTo(LEDGER, 2.4, { text: 'Take Corva\'s ledger from the dance-floor cabinet — hold position', onFoot: true, hold: 3, color: '#ffd84a' }),
            O.stayAwayFrom(() => guards[0] ? { x: guards[0].position.x, z: guards[0].position.z } : GUARD_POST, 12, { grace: 2, reason: 'The guard spotted you', warn: 'TOO CLOSE TO THE GUARD' }),
          ])),
          O.call((r) => {
            trustShift(r, 'corva', 1); trustShift(r, 'wren', -2);
            r.toast('LEDGER TAKEN', 'Corva counts her names twice. Wren lost two. The crew door stays shut.');
          }),
          ashore(O.goTo(BOAT, 5, { text: 'Return to the gangway', onFoot: true, hold: 2 })),
          O.say('Ledger in hand. The vault under the dance floor is next — bring steady hands.'),
        ];
      }
      // Wren branch: take the crew manifest, three holds at the promenade board.
      return [
        below(O.goTo(BOARD_IN, 5, { text: 'Board the Casino Boat', onFoot: true, hold: 2 })),
        talk([
          { who: 'wren', text: 'The crew manifest, on the promenade board. Three pages. Corva pays her people in cash and threats — I want the names.' },
          { who: 'player', text: 'And the ledger?' },
          { who: 'wren', text: 'Leave it. A ledger is a debt. Names are leverage. Take the crew.' },
        ]),
        below(O.collect(MANIFESTS, 'Take the crew manifest pages', { radius: 1.8, color: '#4dd8ff' })),
        O.call((r) => {
          trustShift(r, 'wren', 1); trustShift(r, 'corva', -2);
          r.toast('CREW TAKEN', 'Three pages, three crews. Corva lost two. The ledger door stays shut.');
        }),
        ashore(O.goTo(BOAT, 5, { text: 'Return to the gangway', onFoot: true, hold: 2 })),
        O.say('Crew in hand. The vault under the dance floor is next — bring steady hands.'),
      ];
    },
  },
  {
    id: 'act3-vault', title: 'The Vault Under the Dance Floor', contact: 'wren', giver: BOAT, requires: ['act3-two-doors'],
    blurb: 'Ninety seconds on the timing bar. Crack the vault, lift the stacks, lose the guards.',
    reward: { cash: PAY.heist, respect: 400 }, par: 480,
    intro: ['The vault is under the dance floor. Three panels, ninety seconds, no second chances.', 'Hacker skill on the board trims a guard wave. Steady hands trim the rest.'],
    outro: 'Vault open, stacks in hand. The tide is coming in — time to leave the boat.',
    build(r) {
      const mods = crewMods(r);
      const wave = Math.max(0, 2 + mods.guardWaves); // hacker >= 3 removes one wave
      const guards: Gunman[] = [];
      return [
        below(O.goTo(DANCE, 4, { text: 'Reach the vault hatch under the dance floor', onFoot: true })),
        talk([
          { who: 'corva', text: 'Dance floor lifts. Vault under it. Three panels, one alarm, ninety seconds.' },
          { who: 'wren', text: 'Hit E in the green. Miss three times and the whole boat knows your name.' },
          { who: 'player', text: 'Panels. Green. Ninety seconds. Go.' },
        ]),
        O.call((r) => {
          casinoBelow(r.game)?.setVault(false);
          for (let i = 0; i < wave; i++) guards.push(r.actors.spawnGunman(GUARD_WAVE[i].x, GUARD_WAVE[i].z, { hostile: true, tint: 0xff9a3a }, FY));
          heatTo(r, 2);
          r.toast('VAULT WATCHERS', `${wave} guard wave${wave === 1 ? '' : 's'} on the dance floor${mods.guardWaves < 0 ? ' — hacker trimmed one' : ''}`);
        }),
        below(vaultBreach(r)),
        O.call((r) => casinoBelow(r.game)?.setVault(true)),
        below(O.all([
          O.collect(STACKS, 'Lift the vault stacks', { radius: 1.8, color: '#ffd84a', onCollect: (r, i) => casinoBelow(r.game)?.takeStack(i) }),
          O.timer(120 * mods.getawayTimerScale, true),
        ])),
        below(O.eliminate(() => guards, 'Clear the dance-floor guards')),
        ashore(O.goTo(AFT, 5, { text: 'Get off the Casino Boat — hold position', onFoot: true, hold: 2 }), 'aft'),
        O.call((r) => { r.toast('VAULT LIFTED', 'Stacks in hand. The boat is a trap now, and the bay is the only way home.'); }),
      ];
    },
  },
  {
    id: 'act3-tide-turns', title: 'The Tide Turns', contact: 'wren', giver: AFT, requires: ['act3-vault'],
    bot: { goals: [{ when: 'Tie up at the west jetty', x: BERTH.x, z: BERTH.z, y: -0.6 }] },
    blurb: 'Escape the boat across the bay in a boat, wanted at four stars. Fortuna marina is the only door.',
    reward: { cash: PAY.heist, respect: 450 }, par: 600,
    intro: ['Four stars. A bay full of water. One boat that still runs.', 'Gates through the bay, then tie up slow at Fortuna. The tide turns for nobody.'],
    outro: 'Fortuna, four stars behind you, dry hull. The tide turned, and you were on the other side of it.',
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
        ashore(O.goTo(AFT, 5, { text: 'Reach the casino boat berth', onFoot: true }), 'aft'),
        talk([
          { who: 'wren', text: 'Speedboat by the casino boat. Rival boat behind you the whole way. Fortuna marina, slow at the end.' },
          { who: 'player', text: 'Four stars and a rival. Classic.' },
          { who: 'wren', text: 'Then drive like the tide is paid to stop you. It is not.' },
        ]),
        O.call((r) => {
          r.vars.craft = r.actors.craft.boat('speed-a', 298, 692, 0, undefined, true);
          rival = r.actors.craft.boat('speed-h', 311, 688, 0, undefined, false);
          heatTo(r, 4);
        }),
        O.enterBoat(b, 'Board the speedboat at the pier', (a) => { r.vars.craft = a; }),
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
          r.toast('TIDE TURNED', 'Fortuna marina. Four stars behind you, dry hull.');
        }),
      ];
    },
  },
  {
    id: 'act3-run-or-own', title: 'Run or Own It', contact: 'corva', giver: DOCK, requires: ['act3-tide-turns'],
    bot: { goals: [{ when: 'Walk the Fortuna dock', x: DOCK.x, z: DOCK.z }] },
    blurb: 'At the dock: take the money and run, or bring Wren down. The city remembers either way.',
    reward: { cash: PAY.heist, respect: 500 }, par: 240,
    intro: ['Fortuna dock. The money is yours to carry, or yours to spend on the ending.', 'Run with it, and Corva keeps a price on you. Bring Wren down, and the bay keeps score.'],
    outro: 'The choice is written. Act 3 is over. The city is not.',
    build(r) {
      let held = 0;
      return [
        ride(RIDE_FORTUNA), // both endings are a kilometre and more across the bay
        O.goTo(DOCK, 5, { text: 'Walk the Fortuna dock', onFoot: true, hold: 2 }),
        talk([
          { who: 'corva', text: 'Money or Wren. Carry it out and run, or put him down and own the bay.' },
          { who: 'wren', text: 'Run, and I keep the city. Bring me down, and I keep the debt. Either way, you are the story.' },
          { who: 'player', text: 'Then I choose.', choice: [
            { label: 'Take the money and run', value: 'run' },
            { label: 'Bring Wren down', value: 'own' },
          ] },
        ]),
        O.call((r) => {
          const choice = r.vars.choice === 'own' ? 'own' : 'run';
          storySet(r, 'act3Choice', choice);
          storySet(r, 'act3Done', true);
          if (choice === 'run') {
            trustShift(r, 'corva', -2);
            r.bonus('RAN WITH THE MONEY', 35000); // 40,000-90,000 gross with the mission reward
            r.toast('YOU RAN', 'Money in hand. Corva trusts you two less. The city remembers.');
          } else {
            trustShift(r, 'corva', 2);
            r.bonus('WREN BROUGHT DOWN', 10000); // 8,000-15,000 with the mission reward
            r.toast('YOU OWN IT', 'Wren down. Corva trusts you two more. Rust Docks pays attention.');
          }
        }),
        O.custom(() => (r.vars.choice === 'own' ? 'Go back over the bridge to Mama Corva — hold position' : 'Go back over the bridge to the festival pier — hold position'), (r, dt) => {
          const dest = r.vars.choice === 'own' ? CORVA : PIER;
          const d = Math.hypot(r.game.player.position.x - dest.x, r.game.player.position.z - dest.z);
          if (d > 5 || r.game.player.vehicle) return false;
          held += dt;
          return held >= 2;
        }, { target: () => (r.vars.choice === 'own' ? CORVA : PIER) }),
        O.say('Act 3 is settled. The tide turned, the choice is written, and the bay keeps score.'),
      ];
    },
  },
];
