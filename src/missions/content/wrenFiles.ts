import { O } from '../Objectives';
import { talk } from '../Dialogue';
import type { Gunman } from '../Actors';
import type { MissionDef, Objective, Run } from '../types';
import type { Vec } from '../Geo';
import { RIDE_GALLERY, RIDE_LIBRARY, RIDE_PIER, ride } from './rides';
import { PAY } from '../../systems/Bank';

/** SALT & SMOKE — [D6] The Wren Files: five follow-ups after Act 3, branching on
 *  story.act3Choice ('run' | 'own'). Trust moves -2..+2, clamped, exactly as in Act 3.
 *  No new venues: every stop reuses an existing door, dock or street. */

const prof = (r: Run) => (r.game as any).profile as { get?: <T>(ns: string, key: string, def: T) => T; set?: (ns: string, key: string, value: unknown) => boolean } | undefined;
const storyGet = (r: Run, key: string, def: unknown) => { try { return prof(r)?.get?.('story', key, def) ?? def; } catch { return def; } };
const storySet = (r: Run, key: string, value: unknown) => { try { prof(r)?.set?.('story', key, value); } catch { /* profile optional */ } };
const branch = (r: Run): 'run' | 'own' => storyGet(r, 'act3Choice', 'run') === 'own' ? 'own' : 'run';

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

/** Background fail: any wanted star for more than grace seconds ruins a clean trade. */
function noStars(text = 'Stars rose — the trade is blown'): Objective {
  let hot = 0;
  return {
    bg: true, text: () => (hot > 0 ? 'KEEP IT CLEAN' : ''),
    update(r, dt) {
      hot = r.game.wanted.level > 0 ? hot + dt : 0;
      return hot > 3 ? text : false;
    },
    meter: () => (hot > 0 ? { v: 1 - hot / 3, label: 'KEEP IT CLEAN', danger: true } : null),
  };
}

const MAIL_LAUNDROMAT: Vec = { x: -142, z: 93 }; // Tide & Spin door, Rust Docks
const MAIL_LIBRARY: Vec = { x: 30, z: 175.5 }; // pavement in front of Tidewater Library (a house stands before its door)
const MAIL_POST: Vec = { x: 41, z: -131.5 }; // in front of the Bayline Post Depot door (shut at night)
const PIER_DOCK: Vec = { x: 253, z: 652 }; // on the carnival deck, clear of the stalls and south of the bumper-car floor (x 240 to 263, z 622 to 642)
const DOCKS_DOCK: Vec = { x: -287, z: 70.5 }; // Rust Docks, pavement south of the fish market
const AVE_START: Vec = { x: -152.5, z: 11.5 }; // the avenue z = 0, south pavement, west end (z = 41 is no street: he walked through the houses)
const AVE_END: Vec = { x: 152.5, z: 11.5 }; // its east end
const ESCAPE: Vec = { x: 205, z: -82 }; // Act 3 getaway point
const CORVA_SPOT: Vec = { x: -234.5, z: 41 }; // where she waits (the old spot was inside the fish market)
const WREN_SPOT: Vec = { x: -30, z: -93.5 }; // Crown Heights, pavement in front of the gallery

/** Tail the associate along the avenue: he walks west to east, the player shadows at 15-60 m for 90 s in-window. */
function tailAssociate(gmOf: () => Gunman | null): Objective {
  const waypoints: Vec[] = [AVE_END];
  let wi = 0, held = 0, close = 0;
  return O.custom(() => `Tail the associate — ${Math.floor(held)} / 90 s in range`, (r, dt) => {
    const gm = gmOf();
    if (!gm) return false;
    const target = waypoints[wi];
    const dx = target.x - gm.position.x, dz = target.z - gm.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 1.2) { if (wi < waypoints.length - 1) wi++; }
    else { const step = Math.min(d, 3.2 * dt); gm.position.x += (dx / d) * step; gm.position.z += (dz / d) * step; gm.yaw = Math.atan2(dx, dz); }
    const pd = Math.hypot(r.game.player.position.x - gm.position.x, r.game.player.position.z - gm.position.z);
    if (pd >= 15 && pd <= 60) held += dt;
    if (pd < 15) { close += dt; if (close > 2) return 'You spooked him — too close'; }
    else close = 0;
    return held >= 90;
  }, {
    target: () => gmOf()?.position,
    meter: () => ({ v: Math.min(1, held / 90), label: 'TAIL' }),
  });
}

export const WREN_FILES_MISSIONS: MissionDef[] = [
  {
    id: 'wren-old-paper', title: 'Old Paper', contact: 'wren', giver: MAIL_LIBRARY, requires: ['act3-run-or-own'],
    bot: { goals: [{ when: 'ledger page', x: MAIL_LAUNDROMAT.x, z: MAIL_LAUNDROMAT.z }] },
    blurb: 'Wren\'s ledger pages are still in three mail spots. Fetch them before the city forgets who wrote them.',
    reward: { cash: PAY.gig, respect: 120 }, par: 420,
    intro: ['The ending is over. The paper is not.', 'Three ledger pages, three mail spots. Bring them home, one by one.'],
    outro: 'Three pages, one ledger. The city can read it now — if it wants to.',
    build(r) {
      const pages = branch(r) === 'own' ? [MAIL_LAUNDROMAT, MAIL_LIBRARY, MAIL_POST] : [MAIL_POST, MAIL_LIBRARY, MAIL_LAUNDROMAT];
      return [
        ride(RIDE_LIBRARY),
        O.goTo(pages[0], 4, { text: 'Reach the first mail spot', hold: 2 }),
        talk(branch(r) === 'own'
          ? [
            { who: 'wren', text: 'You brought Wren down and kept the receipt. Three pages of his ledger, still in the mail.' },
            { who: 'player', text: 'And Corva\'s copy?' },
            { who: 'wren', text: 'Burned. Yours are the only ones left. Collect, and I stop asking.' },
          ]
          : [
            { who: 'corva', text: 'You ran, kid. Fine. But Wren\'s pages are still loose in the city.' },
            { who: 'player', text: 'Why do I care?' },
            { who: 'corva', text: 'Because a ledger with your name in it is a debt with teeth. Fetch it.' },
          ]),
        O.collect(pages, 'Recover the ledger pages', { radius: 2.6, color: '#ffd84a' }),
        O.goTo(pages[2], 4, { text: 'Return to the last mail spot — hold position', hold: 2 }),
        O.call((r) => { r.toast('PAGES RECOVERED', `${branch(r) === 'own' ? 'Wren' : 'Corva'} gets the whole ledger back — sealed.`); }),
      ];
    },
  },
  {
    id: 'wren-dead-drop', title: 'Dead Drop', contact: 'corva', giver: PIER_DOCK, requires: ['wren-old-paper'],
    blurb: 'Two package trades, two docks, zero stars. A clean hand leaves no heat.',
    reward: { cash: PAY.score, respect: 180 }, par: 480,
    intro: ['Two docks, two packages, one rule: no stars.', 'Trade clean and the money is yours. Get seen and the drop is dead.'],
    outro: 'Both trades made, hands clean. The docks keep their own counsel.',
    build(r) {
      const order = branch(r) === 'own' ? [DOCKS_DOCK, PIER_DOCK] : [PIER_DOCK, DOCKS_DOCK];
      return [
        ride(RIDE_PIER),
        O.goTo(order[0], 4, { text: 'Reach the first dock', hold: 2 }),
        talk([
          { who: 'corva', text: 'Package in the crate. Package out the other side. Nobody watches, nobody asks.' },
          { who: 'player', text: 'And if the cops roll up?' },
          { who: 'corva', text: 'Then you did not trade. You were just standing near a dock. Standing is free.' },
        ]),
        O.all([O.goTo(order[0], 3.5, { text: 'Trade at the first dock — hold position', hold: 3, color: '#4dd8ff' }), noStars(), O.timer(180, true)]),
        O.all([O.goTo(order[1], 3.5, { text: 'Trade at the second dock — hold position', hold: 3, color: '#4dd8ff' }), noStars(), O.timer(180, true)]),
        O.say('Both drops made. No stars, no fuss — the way Corva likes it.'),
      ];
    },
  },
  {
    id: 'wren-associate', title: 'The Associate', contact: 'wren', giver: AVE_START, requires: ['wren-dead-drop'],
    blurb: 'Tail Wren\'s associate down the avenue, 15 to 60 metres, for 90 seconds. Too close and he vanishes.',
    reward: { cash: PAY.big, respect: 260 }, par: 300,
    intro: ['Wren keeps one man close. You are about to learn why.', 'Stay 15 to 60 metres. Closer, and he is gone.'],
    outro: 'Ninety seconds, never closer than fifteen metres. You know his face now.',
    build(r) {
      let gm: Gunman | null = null;
      return [
        O.goTo(AVE_START, 4, { text: 'Reach the west end of the avenue', hold: 2 }),
        talk([
          { who: 'wren', text: 'My associate walks the avenue at noon. Follow him. Do not touch him.' },
          { who: 'player', text: 'How far?' },
          { who: 'wren', text: 'Fifteen to sixty. A shadow, not a shadow-boxer. Ninety seconds.' },
        ]),
        O.call((r) => { gm = r.actors.spawnGunman(AVE_START.x + 24, AVE_START.z, { hostile: false, strafe: 0, range: 0, tint: 0x9fd3c7 }); }),
        O.all([
          tailAssociate(() => gm),
          O.stayNear(() => gm ? { x: gm.position.x, z: gm.position.z } : AVE_START, 60, { grace: 4, reason: 'You lost him — too far', warn: 'TOO FAR' }),
        ]),
        O.call((r) => { if (gm) r.actors.despawnGunman(gm); r.toast('TAIL COMPLETE', 'Face learned. Name to follow.'); }),
      ];
    },
  },
  {
    id: 'wren-leverage', title: 'Leverage', contact: 'wren', giver: WREN_SPOT, requires: ['wren-associate'],
    blurb: 'Tell one master what the other did. Trust moves by two — pick the one who pays.',
    reward: { cash: PAY.big + PAY.gig, respect: 320 }, par: 300,
    intro: ['You know things now. Both sides know you know.', 'Tell one of them. The other will feel it for two.'],
    outro: 'One master informed, one master short. Leverage is a currency too.',
    build(r) {
      return [
        ride(RIDE_GALLERY),
        O.goTo(WREN_SPOT, 4, { text: 'Reach the Crown Heights meeting point', hold: 2 }),
        talk(branch(r) === 'own'
          ? [
            { who: 'wren', text: 'You put me down and kept walking. Now you know who still owes whom.' },
            { who: 'player', text: 'One of them gets the truth. Who?' },
            { who: 'wren', text: 'Tell Corva what I hid, or tell me what she hid. Either way, somebody pays.' },
            { who: 'player', text: 'Then I choose.', choice: [
              { label: 'Inform Corva', value: 'corva' },
              { label: 'Inform Wren', value: 'wren' },
            ] },
          ]
          : [
            { who: 'corva', text: 'You ran with my money and my ledger. Now you know whose name is on the other ledger.' },
            { who: 'player', text: 'One of them gets the truth. Who?' },
            { who: 'corva', text: 'Tell Wren what I hid, or tell me what he hid. Either way, somebody pays.' },
            { who: 'player', text: 'Then I choose.', choice: [
              { label: 'Inform Corva', value: 'corva' },
              { label: 'Inform Wren', value: 'wren' },
            ] },
          ]),
        O.call((r) => {
          const told = r.vars.choice === 'wren' ? 'wren' : 'corva';
          storySet(r, 'wrenFilesLeverage', told);
          trustShift(r, told, 2);
          trustShift(r, told === 'corva' ? 'wren' : 'corva', -2);
          const t = storyGet(r, 'trust', {}) as { corva?: number; wren?: number };
          r.toast('LEVERAGE SPENT', `${told.toUpperCase()} trust ${t[told] ?? 0} · the other side lost two`);
        }),
        O.goTo(() => (r.vars.choice === 'wren' ? WREN_SPOT : CORVA_SPOT), 4, { text: 'Deliver the news in person — hold position', hold: 3, color: '#ffd84a' }),
        O.say('News delivered. Trust is a ledger too, and you just wrote in it.'),
      ];
    },
  },
  {
    id: 'wren-paper-trail', title: 'Paper Trail', contact: 'corva', giver: PIER_DOCK, requires: ['wren-leverage'],
    bot: { goals: [{ when: 'evidence bag', x: 262, z: 640 }] },
    blurb: 'Four evidence bags, then run to the getaway point on your map and lose the cops. The paper trail ends at the pier.',
    reward: { cash: PAY.heist, respect: 500 }, par: 360,
    intro: ['The last paper is at the pier. Four bags, then the long way home.', 'Two stars, a head start, and a clean escape. The place is marked on your map.'],
    outro: 'Bags in hand, cops in the rear-view. The Wren Files close on a clean page.',
    build(r) {
      const bags: Vec[] = [{ x: 262, z: 620 }, { x: 289.5, z: 646 }, { x: 235.5, z: 676 }, { x: 235.5, z: 640 }]; // all on the carnival deck (x 232 to 292): three lay in the water
      const guards: Gunman[] = [];
      return [
        ride(RIDE_PIER), // the escape is 700 m away
        O.goTo(PIER_DOCK, 4, { text: 'Reach the pier', hold: 2 }),
        talk([
          { who: 'corva', text: 'Four bags on the pier. Evidence, not souvenirs. Take them and run.' },
          { who: 'player', text: 'Who is watching?' },
          { who: 'corva', text: 'Everyone who read the ledger. Two stars and a head start — the way out is marked on your map.' },
        ]),
        O.call((r) => {
          guards.push(r.actors.spawnGunman(285, 676, { hostile: true, tint: 0xff9a3a }));
          guards.push(r.actors.spawnGunman(241, 675, { hostile: true, tint: 0xff9a3a }));
          heatTo(r, 2);
        }),
        O.all([O.collect(bags, 'Collect the evidence bags', { radius: 2.6, color: '#7dff8a' }), O.timer(180, true)]),
        O.goTo(ESCAPE, 6, { text: 'Reach the getaway point — the paper trail ends here' }),
        O.escapeWanted('Lose the cops'),
        O.call((r) => {
          for (const g of guards) if (g.alive) r.actors.despawnGunman(g);
          r.toast('PAPER TRAIL CLOSED', `${branch(r) === 'own' ? 'Wren' : 'Corva'} never sees the last page.`);
        }),
      ];
    },
  },
];
