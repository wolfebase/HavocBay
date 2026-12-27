import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { talk, type DialogueLine } from '../Dialogue';
import { groundY, type Vec } from '../Geo';
import { CharacterModel, MODELS, randomLook } from '../../entities/CharacterModel';
import type { MissionDef, Objective, Run } from '../types';
import type { HeistDef } from '../HeistPlanner';
import { bridgeDeckAt } from '../../world/IslandLayout';

/** [H2] The Tollhouse Job — Corva's first planned heist, on the Fortuna Bridge south toll plaza.
 *  Three setups (Counting Heads, Wheels Up, Inside Voice) feed the finale on the Heist Board.
 *  Registration is idempotent and attempted from every build(): HeistPlanner is constructed
 *  after Missions, so no module-load hook can reach it. By the time a finale is launchable
 *  the setups have been played, so the board always has the def. */

const CORVA: Vec = { x: -234.5, z: 41 };
const PLAZA: Vec = { x: -410, z: 500 }; // south toll plaza, bridge junction
const GATE: Vec = { x: -410, z: 468 }; // gate the loud approach rams
const ISLAND: Vec = { x: -410, z: 900 }; // on the bridge deck, southbound getaway point

const yAt = (r: Run, x: number, z: number) => bridgeDeckAt(x, z) ?? (Math.max(Math.abs(x), Math.abs(z)) < 505 ? groundY(x, z) : r.game.city.heightAt(x, z));
/** A visible tail target that waits at its start, then walks the route facing its way. */
const makeWalker = (r: Run, x: number, z: number, female: boolean, seed: number): CharacterModel => {
  const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
  m.applyLook(randomLook('worker', female, () => 0.2 + seed * 0.07));
  m.object.position.set(x, yAt(r, x, z), z);
  m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
  r.game.gfx.scene.add(m.object);
  return m;
};

/** at least `stars`; `exact`: what the fight before added is forgotten, so the escape starts at this level and only new crimes add to it */
const heatTo = (r: Run, stars: number, exact = false) => {
  const w = r.game.wanted, need = stars * 100 - 70;
  if (exact ? w.heat !== need : w.heat < need) w.addHeat(need - w.heat);
};

const mods = (r: Run) => {
  try { return (r.game as any).heists?.modifiers?.('tollhouse') ?? { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
  catch { return { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
};

export const TOLLHOUSE_DEF: HeistDef = {
  id: 'tollhouse',
  title: 'The Tollhouse',
  blurb: 'The Fortuna Bridge toll authority keeps a week of cash in an armoured counting room at the south toll plaza before the Monday armoured run. Corva has been watching it for months.',
  setups: ['toll-counting', 'toll-wheels', 'toll-inside'],
  finale: 'toll-finale',
  take: [40000, 90000],
  approaches: ['quiet', 'loud'],
  crew: [
    {
      role: 'driver', options: [
        { name: 'Dusty Malone', cut: 8, skill: 2 }, { name: 'Petra Voss', cut: 14, skill: 4 }, { name: 'Rook Delgado', cut: 20, skill: 5 },
      ],
    },
    {
      role: 'hacker', options: [
        { name: 'Bit by Bit', cut: 8, skill: 2 }, { name: 'Sable Quinn', cut: 14, skill: 4 }, { name: 'Ghost in the Wire', cut: 20, skill: 5 },
      ],
    },
    {
      role: 'gunman', options: [
        { name: 'Tidewater Tom', cut: 8, skill: 2 }, { name: 'Briar Kade', cut: 14, skill: 4 }, { name: 'Mara Ironhand', cut: 20, skill: 5 },
      ],
    },
  ],
};

export function registerTollhouse(game: unknown): boolean {
  try { return (game as any).heists?.register?.(TOLLHOUSE_DEF) === true; } catch { return false; }
}

const CORVA_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'South toll plaza, Fortuna Bridge. Counting room behind the gate, cash carts behind that. A week of tolls, every Monday.' },
  { who: 'player', text: 'And the guards?' },
  { who: 'corva', text: 'Three posts, all on camera. I need eyes before hands. Photograph every post, then report back. Quiet work.' },
];

const CORVA_WHEELS: DialogueLine[] = [
  { who: 'corva', text: 'Getaway first. Crown Heights car park, take the black sports car, no heat, no sirens. A getaway car with a star on its back is a decoration.' },
  { who: 'player', text: 'And if a cop looks twice?' },
  { who: 'corva', text: 'Then you leave it and walk. Wheels come again. Stars do not go away.' },
];

const CORVA_INSIDE: DialogueLine[] = [
  { who: 'corva', text: 'Last piece: the keycard. A toll clerk walks the bridge off shift, every evening, same road, same pace.' },
  { who: 'player', text: 'You want me to follow him.' },
  { who: 'corva', text: 'Stay fifteen to sixty metres. Closer and he looks. Farther and he is gone. Lift the card at the jetty keypad and be gone.' },
];

/** Clean wheels: two stars, or one that is not shaken off in 20 s, spoil the car. (One dent in traffic already gives a star for a few seconds.) */
const noHeat = (why: string): Objective => {
  let hot = 0;
  return O.custom(() => (hot > 0 ? `LOSE THE HEAT  ${Math.max(0, Math.ceil(20 - hot))}s` : ''), (r, dt) => {
    const lv = r.game.wanted.level; hot = lv > 0 ? hot + dt : 0;
    return lv > 1 || hot > 20 ? why : false;
  }, { bg: true });
};

export const TOLLHOUSE_MISSIONS: MissionDef[] = [
  {
    id: 'toll-counting', title: 'Counting Heads', contact: 'corva', giver: CORVA,
    blurb: 'Photograph the three guard posts at the south toll plaza for Corva.', reward: { cash: 3000, respect: 50 }, par: 420,
    intro: ['Toll plaza. Counting room. Monday money.', 'Photograph every guard post before you touch a thing.'],
    outro: 'Three posts, three faces, three cameras. Corva can work with that.',
    build(r) {
      registerTollhouse(r.game);
      const posts: { at: Vec; name: string }[] = [
        { at: { x: -398.5, z: 484 }, name: 'north gate post' },
        { at: { x: -421.5, z: 504 }, name: 'west booth post' },
        { at: { x: -398.5, z: 520 }, name: 'counting-room post' },
      ];
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(CORVA_BRIEF),
        ...posts.map((p) => O.goTo(p.at, 3, {
          text: `Photograph the ${p.name} — hold position`, onFoot: true, hold: 2, color: '#4dd8ff',
        })),
        O.call((r) => { r.toast('EVIDENCE PACKET', '3 guard posts photographed'); r.say('Packet sent. Come back when you are done looking.'); }),
        O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Good eyes. Post two naps after noon. Post three checks the same camera twice. Stupid is a kind of help.' },
          { who: 'player', text: 'Next piece?' },
          { who: 'corva', text: 'Wheels. A getaway car, clean. Then we talk about the clerk.' },
        ]),
      ];
    },
  },
  {
    id: 'toll-wheels', title: 'Wheels Up', contact: 'corva', giver: CORVA,
    blurb: 'Steal the getaway car from the Crown Heights car park and bring it in clean. Pick up a star? Shake it in 20 seconds.', reward: { cash: 3500, respect: 60 }, par: 360,
    intro: ['Crown Heights car park. Black sports car. No heat.', 'Take the grey sedan at the kerb to get there.', 'Bring the black one to the toll plaza and leave it there.'],
    outro: 'Clean wheels. Corva approves, which is almost a compliment.',
    build(r) {
      registerTollhouse(r.game);
      let car: Vehicle | null = null;
      return [
        O.call((r) => { r.actors.spawnCar('sedan', { x: -235.8, z: 24, yaw: Math.PI }, { parked: true, color: 0x6a7a88 }); }), // on the sidewalk edge, clear of the lane: 450 m to the car park is no walk
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(CORVA_WHEELS),
        O.call((r) => { car = r.actors.spawnCar('sports', { x: 205, z: -137, yaw: Math.PI / 2 }, { parked: true, color: 0x101014 }); }),
        O.all([
          O.enterVehicle(() => car, 'Take the black getaway car'),
          noHeat('Heat raised — leave the car and walk away'),
        ]),
        O.all([
          O.goTo(PLAZA, 10, { text: 'Drive the getaway car to the toll plaza', inVehicle: () => car, stop: true }),
          noHeat('Heat raised on the drive'),
        ]),
        O.call((r) => { r.say('Car staged. Now the keycard.'); }),
      ];
    },
  },
  {
    id: 'toll-inside', title: 'Inside Voice', contact: 'corva', giver: CORVA,
    blurb: 'Tail the off-duty toll clerk down the bridge and lift his keycard.', reward: { cash: 4000, respect: 60 }, par: 480,
    intro: ['The clerk walks the bridge off shift. Same road, same pace.', 'Fifteen to sixty metres. Lift the keycard at the jetty keypad.'],
    outro: 'Keycard in hand. The counting room just lost its lock.',
    build(r) {
      registerTollhouse(r.game);
      const clerk = { x: -398.5, z: 522 };
      let tooClose = 0, done = false;
      let walker: CharacterModel | null = null;
      const drop = (rr: Run) => { if (walker) { rr.game.gfx.scene.remove(walker.object); walker = null; } };
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(CORVA_INSIDE),
        O.goTo({ x: clerk.x, z: clerk.z }, 40, { text: 'Get to the toll clerk - keep your distance' }),
        O.call((rr) => { walker = makeWalker(rr, clerk.x, clerk.z, false, 1); rr.onEnd(() => drop(rr)); }),
        O.all([
          O.custom(() => done ? '' : 'Tail the toll clerk down the bridge on foot', (r, dt) => {
            if (done) return true;
            clerk.z = Math.min(700, clerk.z + 3.2 * dt);
            if (walker) {
              walker.object.position.set(clerk.x, yAt(r, clerk.x, clerk.z), clerk.z);
              walker.object.rotation.y = 0;
              if (clerk.z >= 700) { walker.locomote(0); } else walker.locomote(3.2);
              walker.update(dt);
            }
            if (clerk.z >= 700) { done = true; return true; }
            return false;
          }, { target: () => ({ x: clerk.x, z: clerk.z }), meter: () => ({ v: Math.max(0, Math.min(1, (clerk.z - 522) / 178)), label: 'TAIL' }) }),
          O.stayNear(() => ({ x: clerk.x, z: clerk.z }), 60, { grace: 5, reason: 'You lost the clerk', warn: 'CLOSE THE GAP' }),
          O.custom('', (r, dt) => {
            const d = Math.hypot(r.game.player.position.x - clerk.x, r.game.player.position.z - clerk.z);
            tooClose = d < 12 ? tooClose + dt : 0;
            return tooClose > 3 ? 'Too close — the clerk looked' : false;
          }, { bg: true }),
        ]),
        O.call((rr) => drop(rr)),
        O.goTo({ x: -398.5, z: 700 }, 3, { text: 'Lift the keycard at the jetty keypad — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.call((r) => { r.toast('KEYCARD LIFTED', 'counting room unlocked'); r.say('Card in hand. The plaza is ours to plan.'); }),
      ];
    },
  },
  {
    id: 'toll-finale', title: 'The Tollhouse', contact: 'corva', giver: PLAZA,
    blurb: 'The finale: quiet, disable the alarms and take the carts; loud, ram the gate. Then run the bridge at three stars.',
    requires: ['toll-counting', 'toll-wheels', 'toll-inside'],
    reward: { cash: 40000, respect: 400 }, par: 600,
    intro: ['Monday. The counting room is full. The bridge is empty.', 'Quiet: kill the alarms, walk in. Loud: the gate, the carts, the bridge.'],
    outro: 'A week of tolls, minus the crew. Corva counts it twice.',
    build(r) {
      registerTollhouse(r.game);
      const guards: Gunman[] = [];
      let car: Vehicle | null = null; // quiet approach only, for this job only
      const m = mods(r);
      const carts: Vec[] = [
        { x: -404, z: 494 }, { x: -416, z: 498 }, { x: -404, z: 508 }, { x: -416, z: 512 },
      ];
      return [
        O.call((r) => {
          (r.game as any).weapons?.give('rifle', 200);
          r.game.player.armor = 100;
          const n = 3 - (m.guardWaves < 0 ? 1 : 0); // hacker skill >= 3 trims one wave
          for (let i = 0; i < n; i++) {
            guards.push(r.actors.spawnGunman(-410 + (i % 2 ? 13 : -13), 492 + i * 9, { hostile: false, accuracy: 0.34, range: 70, health: 120, tint: 0x2a3550 }));
          }
          if (m.quiet) car = r.actors.spawnCar('sports', { x: -433, z: 481.8, yaw: Math.PI / 2 }, { parked: true, color: 0x101014 }); // the car from 'Wheels Up', round the corner at the kerb of z = 492
          r.toast(m.quiet ? 'QUIET APPROACH' : 'LOUD APPROACH', m.quiet ? 'alarm boxes first' : 'ram the gate');
          r.say(m.quiet ? 'No sirens. Alarms first, then the counting room.' : 'Gate. Carts. Bridge. Go loud.');
        }),
        ...(m.quiet ? [
          O.goTo({ x: -398.5, z: 492 }, 3, { text: 'Disable the north alarm box — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.goTo({ x: -421.5, z: 508 }, 3, { text: 'Disable the west alarm box — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.goTo(PLAZA, 4, { text: 'Enter the counting room — hold position', onFoot: true, hold: 3, color: '#4dd8ff' }),
        ] : [
          O.goTo(GATE, 8, { text: 'Ram the toll gate in any vehicle', inVehicle: true, stop: false }),
          O.call((r) => { heatTo(r, 3); for (const g of guards) g.hostile = true; r.game.bus.emit('crime', { kind: 'gateRam', heat: 0, position: r.game.player.position.clone() }); r.toast('GATE DOWN', 'three stars — run the bridge'); }),
          O.eliminate(() => guards, 'Neutralise plaza security'),
        ]),
        O.collect(carts, 'Load the cash carts', { color: '#7dff8a' }),
        O.call((r) => { heatTo(r, 3, true); r.say('Carts loaded. Bridge, southbound. Do not stop.'); }),
        ...(m.quiet ? [O.anyVehicle(() => car, 'Get into any car')] : []),
        O.all([
          O.goTo(ISLAND, 12, { text: 'Run the bridge southbound', inVehicle: true }),
          O.timer(Math.round(240 * m.getawayTimerScale), true),
        ]),
        O.escapeWanted('Lose the cops'), // no clock: 3 stars by car take a decent driver 1 to 2 minutes, some of them longer
      ];
    },
  },
];
