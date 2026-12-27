import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { talk, type DialogueLine } from '../Dialogue';
import { groundY, type Vec } from '../Geo';
import type { MissionDef, Run } from '../types';
import type { HeistDef } from '../HeistPlanner';
import { PAY } from '../../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../../entities/CharacterModel';

/** [H5] The Laundromat Front — Corva's third planned heist, inside the existing
 *  Tide & Spin Laundromat (S67, id 'laundromat', block centre (-142, 101),
 *  north door (-142, 93)). Three setups (Coin Count, Hot Water, The Night
 *  Porter) feed the finale on the Heist Board. Registration is idempotent and
 *  attempted from every build(): HeistPlanner is constructed after Missions,
 *  so no module-load hook can reach it. By the time a finale is launchable
 *  the setups have been played, so the board always has the def. */

const CORVA: Vec = { x: -234.5, z: 41 }; // east sidewalk of road x=-246, back of the laundromat
const DOOR: Vec = { x: -142, z: 93 }; // north door, facing -z
const GETAWAY: Vec = { x: 82, z: -82 };
const COOLDOWN_KEY = 'havocbay-laundromat-last';
const COOLDOWN_MS = 15 * 60 * 1000;

// The room's north washer bank sits at z = 101 - 4.9 = 96.1 (RoomLaundromat).
const WASHER_A: Vec = { x: -149.6, z: 96.1 };
const WASHER_B: Vec = { x: -144.2, z: 96.1 };
const WASHER_C: Vec = { x: -138.8, z: 96.1 };
const WASHER_D: Vec = { x: -134.4, z: 96.1 };
const SAFE: Vec = { x: -142, z: 105.5 }; // safe behind the folding tables, back wall
const CAGE: Vec = { x: -134.8, z: 96.6 }; // steel cage on the east wall (RoomLaundromat cagePos)
const DESK: Vec = { x: -134.8, z: 104.6 }; // shopkeeper desk (RoomLaundromat deskPos)
const CASES: Vec[] = [
  { x: -147.5, z: 104 }, { x: -142, z: 104.6 }, { x: -136.5, z: 104 },
];
const BUNDLES: Vec[] = [
  { x: -149.6, z: 100 }, { x: -134.4, z: 100 }, { x: -142, z: 98 }, { x: -142, z: 103 },
];
const ALARMS: Vec[] = [WASHER_A, WASHER_D]; // two washer alarms, quiet approach

const yAt = (r: Run, x: number, z: number) => Math.max(Math.abs(x), Math.abs(z)) < 505 ? groundY(x, z) : r.game.city.heightAt(x, z);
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
  try { return (r.game as any).heists?.modifiers?.('laundromat') ?? { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
  catch { return { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
};

const cooldownLeft = (): number => {
  try {
    const last = Number(localStorage.getItem(COOLDOWN_KEY) ?? '0');
    return last > 0 ? Math.max(0, COOLDOWN_MS - (Date.now() - last)) : 0;
  } catch { return 0; }
};

const stampCooldown = (): void => {
  try { localStorage.setItem(COOLDOWN_KEY, String(Date.now())); } catch { /* storage optional */ }
};

/** Live state for the on-air debug() probe; updated from the finale build. */
const STATE = { active: false, visible: false, heist: 'laundromat', phase: 'idle', take: 0 };
export function laundromatDebug() {
  return { ...STATE };
}
function attachDebug(game: unknown): void {
  try { (game as any).laundromatHeist = { debug: laundromatDebug }; } catch { /* optional */ }
}

export const LAUNDROMAT_DEF: HeistDef = {
  id: 'laundromat',
  title: 'The Laundromat Front',
  blurb: 'Tide & Spin washes more than laundry. Corva keeps a week of street cash in the safe behind the folding tables, and the washers hide it better than any vault. Count the machines, learn the cycle, watch the porter — then wash the money.',
  setups: ['laundromat-count', 'laundromat-hotwater', 'laundromat-porter'],
  finale: 'laundromat-finale',
  take: [PAY.heist, PAY.heist * 2],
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

/** Crew-skill summary for the finale toast: driver >= 4 stretches the getaway
 *  timer via HeistPlanner.modifiers(), hacker >= 3 trims one guard wave.
 *  Mirrors the modifiers() contract used by the tollhouse and cash-van heists
 *  so the board, the finale and the payout all agree on the same plan. */
function summarizePlan(r: Run): string {
  const m = mods(r);
  const parts: string[] = [];
  parts.push(m.quiet ? 'quiet approach' : 'loud approach');
  parts.push(m.getawayTimerScale >= 1.2 ? 'driver stretches the getaway timer' : 'standard getaway timer');
  parts.push(m.guardWaves < 0 ? 'hacker trims a guard wave' : 'full guard waves');
  return parts.join(' · ');
}

/** Static phase map for QA / the stream probe: setup ids in board order,
 *  then the finale. Kept in sync with LAUNDROMAT_DEF.setups / finale. */
export const LAUNDROMAT_PHASES = [
  'laundromat-count',
  'laundromat-hotwater',
  'laundromat-porter',
  'laundromat-finale',
] as const;

export function registerLaundromat(game: unknown): boolean {
  attachDebug(game);
  try { return (game as any).heists?.register?.(LAUNDROMAT_DEF) === true; } catch { return false; }
}

const COUNT_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'Tide and Spin. Twelve washers, six dryers, and exactly four machines that take coins in batches.' },
  { who: 'player', text: 'And the batches?' },
  { who: 'corva', text: 'North bank, ends and middles. Sort them by hand, one at a time. No phone, no camera, no fuss. Then come and tell me which four.' },
  { who: 'player', text: 'Why me? The shopkeeper knows them all.' },
  { who: 'corva', text: 'Because a customer sorting coins looks normal, and a stranger asking questions looks like a heist. Walk in, look like laundry.' },
];

const HOTWATER_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'The cycle alarm only watches one machine: the middle washer, hot, sixty seconds.' },
  { who: 'player', text: 'So I stand there and watch it spin?' },
  { who: 'corva', text: 'You stand there and it spins. Drift more than a few steps and the sensor thinks a thief is curious. Sixty seconds, hands on the lid, eyes on the drum.' },
  { who: 'player', text: 'What does the alarm actually do?' },
  { who: 'corva', text: 'It calls the porter. And the porter, my friend, does not like surprises. Stay put.' },
];

const PORTER_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'The night porter walks the same loop every night: door, south road, the turn at the crossing, back to the shop.' },
  { who: 'player', text: 'Sixty seconds, like the last one?' },
  { who: 'corva', text: 'Sixty seconds, fifteen to sixty metres. Closer and he looks. Farther and he is gone. He carries the safe code on his wrist.' },
  { who: 'player', text: 'And if he looks at me?' },
  { who: 'corva', text: 'Then you are a regular who lost a sock. Keep walking. Do not run, do not point, do not wave. Regulars never wave.' },
];

const FINALE_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'Quiet: kill both washer alarms, then the safe behind the folding tables. Loud: smash the three glass cases and take what falls out.' },
  { who: 'player', text: 'And the bundles?' },
  { who: 'corva', text: 'Four of them, scattered through the floor. Then wheels, ninety seconds, to the getaway point on your map. Lose the cops after. The crew takes their cut — you take the rest.' },
  { who: 'player', text: 'Guards inside?' },
  { who: 'corva', text: 'Two, maybe three, depending on who I hire. The hacker trims one wave if you pay for skill. Now go wash some money.' },
];

export const LAUNDROMAT_MISSIONS: MissionDef[] = [
  {
    id: 'laundromat-count', title: 'Coin Count', contact: 'corva', giver: CORVA,
    blurb: 'Sort the four marked coin machines in the Tide & Spin north washer bank for Corva.', reward: { cash: 3000, respect: 50 }, par: 420,
    intro: ['Tide and Spin. Four machines. No fuss.'],
    outro: 'Four machines sorted, coin by coin. Corva knows the bank now.',
    build(r) {
      registerLaundromat(r.game);
      STATE.phase = 'setup:coin-count';
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(COUNT_BRIEF),
        O.goTo(DOOR, 3, { text: 'Go through the north door into Tide & Spin', onFoot: true }),
        O.goTo(WASHER_A, 1.6, { text: 'Sort machine one — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.goTo(WASHER_B, 1.6, { text: 'Sort machine two — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.goTo(WASHER_C, 1.6, { text: 'Sort machine three — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.goTo(WASHER_D, 1.6, { text: 'Sort machine four — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.goTo({ x: -142, z: 103 }, 2, { text: 'Check the folding tables by the back wall — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.goTo(CAGE, 1.6, { text: 'Check the steel cage on the east wall — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.goTo(DESK, 1.6, { text: 'Check the shopkeeper desk — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.call((r) => { r.toast('COIN COUNT DONE', '4 machines sorted — north bank, ends and middles'); r.say('Sorted. The bank is mapped.'); }),
        O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Ends and middles, just like I said. You can see a machine, I suppose.' },
          { who: 'player', text: 'Next piece?' },
          { who: 'corva', text: 'The hot cycle. Sixty seconds, one washer, no drifting.' },
        ]),
      ];
    },
  },
  {
    id: 'laundromat-hotwater', title: 'Hot Water', contact: 'corva', giver: CORVA,
    blurb: 'Run the middle washer cycle for 60 s without tripping the sensor.', reward: { cash: 3500, respect: 60 }, par: 360,
    intro: ['Hot. Sixty seconds. Hands on the lid.'],
    outro: 'Sixty seconds, drum spinning, sensor silent. The cycle is yours.',
    build(r) {
      registerLaundromat(r.game);
      STATE.phase = 'setup:hot-water';
      let held = 0;
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(HOTWATER_BRIEF),
        O.goTo(DOOR, 3, { text: 'Go through the north door into Tide & Spin', onFoot: true }),
        O.goTo(WASHER_B, 2, { text: 'Go to the middle washer — start the hot cycle', onFoot: true }),
        O.all([
          O.custom(() => `Run the hot cycle  ·  ${Math.max(0, Math.ceil(60 - held))}s`, (r, dt) => {
            const d = Math.hypot(r.game.player.position.x - WASHER_B.x, r.game.player.position.z - WASHER_B.z);
            if (d > 8) return 'Sensor tripped — too far from the washer';
            if (d <= 3.5) held += dt;
            return held >= 60;
          }, { meter: () => ({ v: Math.min(1, held / 60), label: 'CYCLE' }) }),
          O.stayNear(() => WASHER_B, 8, { grace: 3, reason: 'Sensor tripped — you left the washer', warn: 'STAY AT THE WASHER' }),
        ]),
        O.call((r) => { r.toast('CYCLE COMPLETE', '60 seconds, sensor silent'); r.say('Drum stopped. Now the porter.'); }),
        O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Sixty seconds, no call, no porter. The cycle is boring, and boring is exactly what we need.' },
          { who: 'player', text: 'Last piece is the porter, then.' },
          { who: 'corva', text: 'Last piece is the porter. Watch him walk. Watch him walk a long way.' },
        ]),
      ];
    },
  },
  {
    id: 'laundromat-porter', title: 'The Night Porter', contact: 'corva', giver: CORVA,
    blurb: 'Tail the night porter for 60 s on his door-to-road loop.', reward: { cash: 4000, respect: 60 }, par: 480,
    intro: ['The porter walks the loop every night. Same pace.'],
    outro: 'Sixty seconds, never closer than a stranger. The wrist code is yours.',
    build(r) {
      registerLaundromat(r.game);
      STATE.phase = 'setup:night-porter';
      const porter = { x: DOOR.x, z: DOOR.z };
      const route: Vec[] = [DOOR, { x: -205, z: 82 }, { x: -164, z: 82 }, { x: -164, z: 123 }];
      let leg = 1, tooClose = 0, done = false, travelled = 0;
      let walker: CharacterModel | null = null;
      const drop = (rr: Run) => { if (walker) { rr.game.gfx.scene.remove(walker.object); walker = null; } };
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(PORTER_BRIEF),
        O.goTo(DOOR, 40, { text: 'Get to the night porter - keep your distance' }),
        O.call((rr) => { walker = makeWalker(rr, porter.x, porter.z, false, 3); rr.onEnd(() => drop(rr)); }),
        O.all([
          O.custom(() => done ? '' : 'Tail the night porter', (r, dt) => {
            if (done) return true;
            const target = route[leg];
            const dx = target.x - porter.x, dz = target.z - porter.z;
            const len = Math.hypot(dx, dz);
            const step = 2.2 * dt;
            let moved = false;
            if (len <= step) { travelled += len; porter.x = target.x; porter.z = target.z; leg++; if (leg >= route.length) done = true; moved = true; }
            else { travelled += step; porter.x += (dx / len) * step; porter.z += (dz / len) * step; moved = true; }
            if (walker) {
              walker.object.position.set(porter.x, yAt(r, porter.x, porter.z), porter.z);
              if (moved && len > 0) walker.object.rotation.y = Math.atan2(dx, dz);
              if (done) walker.locomote(0); else walker.locomote(2.2);
              walker.update(dt);
            }
            return done;
          }, { target: () => ({ x: porter.x, z: porter.z }), meter: () => ({ v: Math.min(1, travelled / 146), label: 'TAIL' }) }),
          O.stayNear(() => ({ x: porter.x, z: porter.z }), 60, { grace: 5, reason: 'You lost the porter', warn: 'CLOSE THE GAP' }),
          O.custom('', (r, dt) => {
            const d = Math.hypot(r.game.player.position.x - porter.x, r.game.player.position.z - porter.z);
            tooClose = d < 12 ? tooClose + dt : 0;
            return tooClose > 3 ? 'Too close — the porter looked' : false;
          }, { bg: true }),
        ]),
        O.call((rr) => { drop(rr); rr.toast('PORTER TAIL COMPLETE', 'wrist code noted'); rr.say('Sixty seconds. He never knew.'); }),
        O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'He never looked twice. Good. A man who never looks twice is a man whose wrist code is yours.' },
          { who: 'player', text: 'Then we are ready?' },
          { who: 'corva', text: 'Count, cycle, porter. All three. The Heist Board has the job, the crew and both ways in. Pick your people.' },
        ]),
      ];
    },
  },
  {
    id: 'laundromat-finale', title: 'The Laundromat Front', contact: 'corva', giver: DOOR,
    blurb: 'The finale: quiet, disable the washer alarms and open the safe; loud, smash the glass cases. Take 4 cash bundles, then run to the getaway point.',
    requires: ['laundromat-count', 'laundromat-hotwater', 'laundromat-porter'],
    reward: { cash: PAY.heist, respect: 400 }, par: 600,
    intro: ['Night. The washers are quiet. The safe is full.'],
    outro: 'Four bundles, one safe, ninety seconds. Corva counts it twice.',
    build(r) {
      registerLaundromat(r.game);
      const wait = cooldownLeft();
      if (wait > 0) {
        STATE.active = false; STATE.phase = 'cooldown';
        return [O.custom('The last wash is still hot — wait', () => `Cooldown: ${Math.ceil(wait / 60000)} min left`, { bg: false })];
      }
      STATE.active = true; STATE.visible = true; STATE.phase = 'finale'; STATE.take = LAUNDROMAT_DEF.take[1];
      const m = mods(r);
      const guards: Gunman[] = [];
      let car: Vehicle | null = null; // waits at the kerb for this job only
      const getawaySecs = Math.round(90 * m.getawayTimerScale);
      return [
        talk(FINALE_BRIEF),
        O.call((r) => {
          (r.game as any).weapons?.give('rifle', 200);
          r.game.player.armor = 100;
          car = r.actors.spawnCar('sedan', { x: -124, z: 92.2, yaw: Math.PI / 2 }, { parked: true, color: 0x22303c }); // 18 m from the door
          const n = 3 - (m.guardWaves < 0 ? 1 : 0); // hacker skill >= 3 trims one wave
          const spots: Vec[] = [{ x: -148, z: 102 }, { x: -136, z: 102 }, { x: -142, z: 98.5 }];
          for (let i = 0; i < n; i++) {
            guards.push(r.actors.spawnGunman(spots[i].x, spots[i].z, { hostile: false, accuracy: 0.34, range: 70, health: 120, tint: 0x2a3550 }));
          }
          r.toast(m.quiet ? 'QUIET APPROACH' : 'LOUD APPROACH', summarizePlan(r));
          r.say(m.quiet ? 'No sirens. Alarms first, then the safe.' : 'Cases. Bundles. Getaway. Go loud.');
        }),
        ...(m.quiet ? [
          O.goTo(DOOR, 3, { text: 'Go through the north door into Tide & Spin', onFoot: true }),
          O.goTo(ALARMS[0], 1.6, { text: 'Disable the west washer alarm — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.goTo(ALARMS[1], 1.6, { text: 'Disable the east washer alarm — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.call((r) => { STATE.phase = 'safe'; r.toast('ALARMS DEAD', 'the safe behind the folding tables'); }),
          O.goTo({ x: -149.9, z: 101 }, 2, { text: 'Clear the west dryer bank — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.goTo(DESK, 1.6, { text: 'Check the shopkeeper desk drawers — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.goTo(SAFE, 2, { text: 'Open the safe — hold position', onFoot: true, hold: 3, color: '#ffd84a' }),
        ] : [
          O.goTo(DOOR, 3, { text: 'Go through the north door into Tide & Spin', onFoot: true }),
          O.goTo(CASES[0], 1.6, { text: 'Smash the west glass case — hold position', onFoot: true, hold: 2, color: '#ff9a4a' }),
          O.goTo(CASES[1], 1.6, { text: 'Smash the middle glass case — hold position', onFoot: true, hold: 2, color: '#ff9a4a' }),
          O.goTo(CASES[2], 1.6, { text: 'Smash the east glass case — hold position', onFoot: true, hold: 2, color: '#ff9a4a' }),
          O.goTo(DESK, 1.6, { text: 'Raid the shopkeeper desk drawers — hold position', onFoot: true, hold: 2, color: '#ff9a4a' }),
          O.call((r) => {
            STATE.phase = 'loud';
            heatTo(r, 2);
            for (const g of guards) g.hostile = true;
            r.game.bus.emit('crime', { kind: 'laundromatSmash', heat: 0, position: r.game.player.position.clone() });
            r.toast('CASES DOWN', 'two stars — bundles, then run');
          }),
          O.eliminate(() => guards, 'Neutralise laundromat security'),
        ]),
        O.collect(BUNDLES, 'Take the cash bundles', { color: '#7dff8a' }),
        O.call((r) => { STATE.phase = 'getaway'; heatTo(r, 3, true); r.say('Bundles loaded. The getaway point is on your map, ninety seconds. Do not stop.'); }),
        O.anyVehicle(() => car, 'Get into any car'),
        O.all([
          O.goTo(GETAWAY, 10, { text: 'Drive to the getaway point', inVehicle: true, stop: true }),
          O.timer(getawaySecs, true),
        ]),
        O.escapeWanted('Lose the cops'), // no clock: 3 stars by car take a decent driver 1 to 2 minutes, some of them longer
        O.call(() => { stampCooldown(); STATE.active = false; STATE.visible = false; STATE.phase = 'done'; }),
      ];
    },
  },
];
