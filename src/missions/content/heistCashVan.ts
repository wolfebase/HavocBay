import { help } from '../Mercy';
import * as THREE from 'three';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { talk, type DialogueLine } from '../Dialogue';
import { groundY, type Vec } from '../Geo';
import { CharacterModel, MODELS, randomLook } from '../../entities/CharacterModel';
import type { MissionDef, Run } from '../types';
import type { HeistDef } from '../HeistPlanner';

/** [H4] The Armoured Cash Run — Corva's third planned heist, on the armoured cash van's
 *  07:30 Crown Heights loop (z = 0, x -246..246). The van is a plain 'van' spawn (there is
 *  no armoured kind in VEHICLE_SPECS — see ConvoyEscort), driven by the existing lane AI.
 *  Three setups (Route Scout, Jack the Van, The Inside Man) feed the finale on the Heist
 *  Board. Registration is idempotent and attempted from every build(): HeistPlanner is
 *  constructed after Missions, so no module-load hook can reach it. */

const CORVA: Vec = { x: -234.5, z: 41 };
const LOOP_WEST: Vec = { x: -246, z: 0 };
const LOOP_EAST: Vec = { x: 246, z: 0 };
const DEPOT: Vec = { x: -164, z: -82 };
const GETAWAY: Vec = { x: 82, z: -82 };
const VAN_START: Vec = { x: -164, z: 2.2 }; // eastbound lane, z = 0 road
const COOLDOWN_KEY = 'havocbay-cashvan-last';
const COOLDOWN_MS = 15 * 60 * 1000;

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
  try { return (r.game as any).heists?.modifiers?.('cashvan') ?? { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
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

export const CASHVAN_DEF: HeistDef = {
  id: 'cashvan',
  title: 'The Armoured Cash Run',
  blurb: 'The cash van runs the Crown Heights loop every morning at 07:30 with a week of deposits aboard. Corva wants eyes on every checkpoint, a driver who knows the van, and a man inside the depot before the doors open.',
  setups: ['cash-scout', 'cash-jack', 'cash-inside'],
  finale: 'cash-finale',
  take: [35000, 70000],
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

export function registerCashVan(game: unknown): boolean {
  try { return (game as any).heists?.register?.(CASHVAN_DEF) === true; } catch { return false; }
}

const SCOUT_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'Crown Heights loop. Van leaves at 07:30, eastbound on the avenue, all the way across town and back. Three checkpoints matter.' },
  { who: 'player', text: 'And the photos?' },
  { who: 'corva', text: 'Two seconds on the phone at each one. Cameras, guards, where the van slows. Then we talk about riding behind it.' },
];

const JACK_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'Follow the van for sixty seconds. On foot or in a car, whatever you like — but your hands stay off the wheel of that one.' },
  { who: 'player', text: 'If I get in it?' },
  { who: 'corva', text: 'Then it is not a tail any more, it is a theft, and the whole plan is a lie. Stay close. Stay outside.' },
];

const INSIDE_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'Last piece: the driver. He walks from the depot every morning, same pace, same route.' },
  { who: 'player', text: 'You want me to tail him to the depot?' },
  { who: 'corva', text: 'Fifteen to sixty metres. Closer and he looks. Farther and he is gone. Lift his depot key at the gate and be gone.' },
];

const FINALE_BRIEF: DialogueLine[] = [
  { who: 'corva', text: 'The van is on the loop. Quiet: kill the two alarm boxes, then board her and take the bags. Loud: ram the door, take the bags, run.' },
  { who: 'player', text: 'Getaway?' },
  { who: 'corva', text: 'Ninety seconds to the getaway point on your map, then lose the cops. The crew takes their cut. You take the rest.' },
];

export const CASHVAN_MISSIONS: MissionDef[] = [
  {
    id: 'cash-scout', title: 'Route Scout', contact: 'corva', giver: CORVA,
    blurb: 'Photograph the three route checkpoints on the Crown Heights loop for Corva.', reward: { cash: 3000, respect: 50 }, par: 420,
    intro: ['Crown Heights loop. 07:30. Eastbound.'],
    outro: 'Three checkpoints, three photos. Corva knows the loop now.',
    build(r) {
      registerCashVan(r.game);
      const posts: { at: Vec; name: string }[] = [
        { at: { x: -164, z: -8 }, name: 'west loop checkpoint' },
        { at: { x: 0, z: 8 }, name: 'central loop checkpoint' },
        { at: { x: 164, z: -8 }, name: 'east loop checkpoint' },
      ];
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(SCOUT_BRIEF),
        ...posts.map((p) => O.goTo(p.at, 3, {
          text: `Photograph the ${p.name} — hold position`, onFoot: true, hold: 2, color: '#4dd8ff',
        })),
        O.call((r) => { r.toast('EVIDENCE PACKET', '3 route checkpoints photographed'); r.say('Packet sent. The loop is mapped.'); }),
        O.goTo(CORVA, 4, { text: 'Report back to Corva', onFoot: true }),
        talk([
          { who: 'corva', text: 'Good eyes. The van slows at the east checkpoint, every time. That is your window, if you want it.' },
          { who: 'player', text: 'Next piece?' },
          { who: 'corva', text: 'Ride behind the van. Sixty seconds. Hands off the wheel.' },
        ]),
      ];
    },
  },
  {
    id: 'cash-jack', title: 'Jack the Van', contact: 'corva', mercy: true, giver: CORVA,
    blurb: 'Follow the cash van for 60 s without entering it.', reward: { cash: 3500, respect: 60 }, par: 360,
    intro: ['Follow the van. Sixty seconds. Outside.'],
    outro: 'You rode the loop in its slipstream and never touched the wheel.',
    build(r) {
      registerCashVan(r.game);
      let van: Vehicle | null = null, drv: { cruise: number } | null = null;
      let followed = 0, gap = 0;
      const far = 60 + 10 * help((r.game as any).missions?.mercy?.fails('cash-jack') ?? 0); // 60 m on the first try, 10 more after each failure
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(JACK_BRIEF),
        O.goTo(VAN_START, 40, { text: 'Get to the cash van - keep your distance' }),
        O.call((r) => {
          van = r.actors.spawnCar('van', { x: VAN_START.x, z: VAN_START.z, yaw: Math.PI / 2 }, {
            drive: { goal: new THREE.Vector3(LOOP_EAST.x, 0, LOOP_EAST.z), cruise: 9 }, color: 0x9aa2ad,
          });
          drv = r.actors.drivers.get(van) ?? null;
          r.toast('VAN ON THE LOOP', 'follow it — do not get in');
        }),
        O.all([
          O.custom(() => `Follow the cash van  ·  ${Math.max(0, Math.ceil(60 - followed))}s${gap > 50 ? '  ·  the van waits, close up' : ''}`, (r, dt) => {
            if (!van || van.destroyed || !r.game.vehicles.includes(van)) return 'The van was wrecked';
            if (r.game.player.vehicle === van) return 'Hands off the wheel — stay outside';
            // Corva says on foot is fine: a runner does 8.2 m/s, so the van dawdles for one, and while the tail is far behind
            const p = r.game.player; gap = Math.hypot(p.position.x - van.position.x, p.position.z - van.position.z);
            if (drv) drv.cruise = gap > 50 ? 0 : gap > 45 ? 3 : gap > 40 ? 4.5 : p.vehicle ? 9 : 6;
            if (gap <= 50) followed += dt; // boxed in: the van waits, and so does the clock
            return followed >= 60;
          }, { target: () => (van ? { x: van.position.x, z: van.position.z } : null), meter: () => ({ v: Math.min(1, followed / 60), label: 'TAIL' }) }),
          O.stayNear(() => (van ? { x: van.position.x, z: van.position.z } : null), far, {
            grace: 5, reason: 'You lost the van', warn: 'CLOSE THE GAP',
          }),
        ]),
        O.call((r) => { r.say('Sixty seconds, hands clean. Now the driver.'); }),
      ];
    },
  },
  {
    id: 'cash-inside', title: 'The Inside Man', contact: 'corva', giver: CORVA,
    blurb: 'Tail the van driver to the depot and lift his depot key.', reward: { cash: 4000, respect: 60 }, par: 480,
    intro: ['The driver walks the depot route every morning. Same pace.'],
    outro: 'Depot key in hand. The van is ours to plan.',
    build(r) {
      registerCashVan(r.game);
      const driver = { x: -164, z: -20 };
      let tooClose = 0, done = false;
      let walker: CharacterModel | null = null;
      const drop = (rr: Run) => { if (walker) { rr.game.gfx.scene.remove(walker.object); walker = null; } };
      return [
        O.goTo(CORVA, 4, { text: 'Go to Mama Corva', onFoot: true }),
        talk(INSIDE_BRIEF),
        O.goTo({ x: driver.x, z: driver.z }, 40, { text: 'Get to the van driver - keep your distance' }),
        O.call((rr) => { walker = makeWalker(rr, driver.x, driver.z, false, 2); rr.onEnd(() => drop(rr)); }),
        O.all([
          O.custom(() => done ? '' : 'Tail the van driver to the depot', (r, dt) => {
            if (done) return true;
            driver.z = Math.max(DEPOT.z, driver.z - 3.2 * dt);
            if (walker) {
              walker.object.position.set(driver.x, yAt(r, driver.x, driver.z), driver.z);
              walker.object.rotation.y = Math.PI;
              if (driver.z <= DEPOT.z) walker.locomote(0); else walker.locomote(3.2);
              walker.update(dt);
            }
            if (driver.z <= DEPOT.z) { done = true; return true; }
            return false;
          }, { target: () => ({ x: driver.x, z: driver.z }), meter: () => ({ v: Math.max(0, Math.min(1, (-20 - driver.z) / (-20 - DEPOT.z))), label: 'TAIL' }) }),
          O.stayNear(() => ({ x: driver.x, z: driver.z }), 60, { grace: 5, reason: 'You lost the driver', warn: 'CLOSE THE GAP' }),
          O.custom('', (r, dt) => {
            const d = Math.hypot(r.game.player.position.x - driver.x, r.game.player.position.z - driver.z);
            tooClose = d < 12 ? tooClose + dt : 0;
            return tooClose > 3 ? 'Too close — the driver looked' : false;
          }, { bg: true }),
        ]),
        O.call((rr) => drop(rr)),
        O.goTo(DEPOT, 3, { text: 'Lift the depot key at the gate — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.call((r) => { r.toast('DEPOT KEY LIFTED', 'the van is ours to plan'); r.say('Key in hand. The loop is open.'); }),
      ];
    },
  },
  {
    id: 'cash-finale', title: 'The Armoured Cash Run', contact: 'corva', giver: VAN_START,
    blurb: 'The finale: quiet, disable the alarm boxes and board the van; loud, ram the door. Take 4 cash bags, then run to the getaway point.',
    requires: ['cash-scout', 'cash-jack', 'cash-inside'],
    reward: { cash: 35000, respect: 400 }, par: 600,
    intro: ['07:30. The van is on the loop.'],
    outro: 'Four bags, one van, ninety seconds. Corva counts it twice.',
    build(r) {
      registerCashVan(r.game);
      const wait = cooldownLeft();
      if (wait > 0) {
        return [O.custom('The last run is still hot — wait', () => `Cooldown: ${Math.ceil(wait / 60000)} min left`, { bg: false })];
      }
      const m = mods(r);
      let van: Vehicle | null = null;
      const guards: Gunman[] = [];
      const bags: Vec[] = [
        { x: -158, z: 4 }, { x: -154, z: -2 }, { x: -166, z: -4 }, { x: -170, z: 4 },
      ];
      /** the bags lie behind the van where it stopped: it drives on while the alarms are switched off, and they stayed at its start, up to 200 m back */
      const spill = () => {
        if (!van) return;
        const f = van.forward(), x = van.position.x, z = van.position.z;
        [[-5, 1.6], [-5, -1.6], [-8, 2.2], [-8, -2.2]].forEach(([a, s], i) => { bags[i].x = x + f.x * a - f.z * s; bags[i].z = z + f.z * a + f.x * s; });
      };
      const alarmA: Vec = { x: -150, z: 8 };
      const alarmB: Vec = { x: -178, z: -8 };
      const getawaySecs = Math.round(90 * m.getawayTimerScale);
      return [
        talk(FINALE_BRIEF),
        O.call((r) => {
          (r.game as any).weapons?.give('rifle', 200);
          r.game.player.armor = 100;
          van = r.actors.spawnCar('van', { x: VAN_START.x, z: VAN_START.z, yaw: Math.PI / 2 }, {
            drive: { goal: new THREE.Vector3(LOOP_EAST.x, 0, LOOP_EAST.z), cruise: 9 }, color: 0x9aa2ad,
          });
          const n = 3 - (m.guardWaves < 0 ? 1 : 0); // hacker skill >= 3 trims one wave
          for (let i = 0; i < n; i++) {
            guards.push(r.actors.spawnGunman(-150 + (i % 2 ? 12 : -12), 6 - i * 7, { hostile: false, accuracy: 0.34, range: 70, health: 120, tint: 0x334155 }));
          }
          r.toast(m.quiet ? 'QUIET APPROACH' : 'LOUD APPROACH', m.quiet ? 'alarm boxes first, then board' : 'ram the door');
          r.say(m.quiet ? 'No sirens. Alarms first, then the van.' : 'Door. Bags. Getaway. Go loud.');
        }),
        ...(m.quiet ? [
          O.goTo(alarmA, 3, { text: 'Disable the east alarm box — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.goTo(alarmB, 3, { text: 'Disable the west alarm box — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
          O.call((r) => { if (van) r.actors.stopDriving(van); r.toast('ALARMS DEAD', 'the van has stopped'); }),
        ] : [
          O.goTo(() => (van ? { x: van.position.x, z: van.position.z } : VAN_START), 8, { text: 'Ram the van door in any vehicle', inVehicle: true, stop: false }),
          O.call((r) => {
            heatTo(r, 2);
            if (van) r.actors.stopDriving(van);
            for (const g of guards) g.hostile = true;
            r.game.bus.emit('crime', { kind: 'vanRam', heat: 0, position: r.game.player.position.clone() });
            r.toast('DOOR DOWN', 'two stars — bags, then run');
          }),
          O.eliminate(() => guards, 'Neutralise van security'),
        ]),
        O.goTo(() => van?.position ?? null, 14, { text: 'Get to the cash van' }),
        O.call(spill),
        O.collect(bags, 'Take the cash bags', { color: '#7dff8a' }),
        O.enterVehicle(() => van, 'Get into the cash van'),
        O.call((r) => { heatTo(r, 3, true); r.say('Bags loaded. The getaway point is on your map, ninety seconds. Do not stop.'); }),
        O.all([
          O.goTo(GETAWAY, 10, { text: 'Drive to the getaway point', inVehicle: () => van, stop: true }),
          O.timer(getawaySecs, true),
        ]),
        O.escapeWanted('Lose the cops'), // no clock: 3 stars by car take a decent driver 1 to 2 minutes, some of them longer
        O.call(() => stampCooldown()), // only a finished run cools down; a failed one can be retried at once
      ];
    },
  },
];
