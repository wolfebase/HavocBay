import { PLAT_Z, STATION_X } from '../../systems/TramLine';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { talk, type DialogueLine } from '../Dialogue';
import type { Vec } from '../Geo';
import type { MissionDef, Run } from '../types';
import type { HeistDef } from '../HeistPlanner';
import { interiorSpots } from '../../world/Interiors';
import { keyHint } from '../../ui/KeyHint';

/** [H3] The Vault Under the Dance Floor — Wren's second planned heist, on the Havoc Bay Trust
 *  vault at (-41, 41) (src/world/RoomBank.ts; west door (-49, 41) facing the alley, keypad (-37.65, 38.5), vault room in the north-east corner).
 *  Three setups (Uniforms, Night Shift, Dead Drop) feed the finale on the Heist Board.
 *  Registration is idempotent and attempted from every build(): HeistPlanner is constructed
 *  after Missions, so no module-load hook can reach it. By the time a finale is launchable
 *  the setups have been played, so the board always has the def. */

const WREN: Vec = { x: -164, z: -82 }; // Silas Wren's fence point on the z=-82 tram line
const BANK: Vec = { x: -51, z: 41 }; // west door approach (alley x -55..-49)
const KEYPAD: Vec = { x: -37.65, z: 38.7 }; // RoomBank keypad, beside the vault door
const CASES: Vec = { x: -39.2, z: 44.7 }; // display cases inside the lobby (loud approach)
// escape car: at the kerb of the side street x = 0, round the corner from the bank (about 95 m on foot, out of sight of its door)
const CAR_SPOT: Vec = { x: -10.2, z: 112 };
// Crown Heights tram platform (from TramLine's list): about 230 m from WREN, so the 90 s
// on-foot delivery is a real run, not an instant hand-off at Wren's own fence point.
const COURIER: Vec = { x: STATION_X[2], z: PLAT_Z };

/** at least `stars`; `exact`: what the fight before added is forgotten, so the escape starts at this level and only new crimes add to it */
const heatTo = (r: Run, stars: number, exact = false) => {
  const w = r.game.wanted, need = stars * 100 - 70;
  if (exact ? w.heat !== need : w.heat < need) w.addHeat(need - w.heat);
};

const mods = (r: Run) => {
  try { return (r.game as any).heists?.modifiers?.('vault') ?? { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
  catch { return { getawayTimerScale: 1, guardWaves: 0, quiet: false }; }
};

export const VAULT_DEF: HeistDef = {
  id: 'vault',
  title: 'The Vault Under the Dance Floor',
  blurb: 'Wren has the Trust vault on rotation: one week of cash, one keypad, two guards who never watch the same door. Uniforms, a photograph, and a dead drop stand between you and sixty thousand.',
  setups: ['vault-uniforms', 'vault-nightshift', 'vault-deaddrop'],
  finale: 'vault-finale',
  take: [30000, 60000],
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

export function registerVault(game: unknown): boolean {
  try { return (game as any).heists?.register?.(VAULT_DEF) === true; } catch { return false; }
}

const WREN_UNIFORMS: DialogueLine[] = [
  { who: 'wren', text: 'Trust Bank. Two guards, one lobby, a vault door nobody photographs. Wear the uniform, walk past them like you belong. I have done the maths on the doors.' },
  { who: 'player', text: 'And if a guard looks twice?' },
  { who: 'wren', text: 'Then you are late, not caught. Stay out of their ten metres for twenty seconds and the camera thinks you are staff. Staff do not get photographed.' },
];

const WREN_NIGHT: DialogueLine[] = [
  { who: 'wren', text: 'Night shift. The keypad is on the north wall, beside the vault. Photograph it from two metres and I will know its refresh cycle before the alarm company does.' },
  { who: 'player', text: 'Two seconds is a long time to hold a phone.' },
  { who: 'wren', text: 'Hold it. I will hold the door. Do not move like a tourist.' },
];

const WREN_DROP: DialogueLine[] = [
  { who: 'wren', text: 'The package goes to my courier at the Crown Heights tram stop. Ninety seconds, no sirens, no witnesses. He does not ask. I do not tell.' },
  { who: 'player', text: 'What is in it?' },
  { who: 'wren', text: 'A key blank and a grudge. Hand it over and walk away. The vault opens itself after that.' },
];

export const VAULT_MISSIONS: MissionDef[] = [
  {
    id: 'vault-uniforms', title: 'Uniforms', contact: 'wren', giver: WREN,
    blurb: 'Wear the wardrobe disguise and walk past the two Trust guards without getting within 10 m of either for 20 s.', reward: { cash: 3500, respect: 60 }, par: 420,
    intro: ['Trust Bank, Crown Heights. Uniforms on. Doors, not dramas.'],
    outro: 'Staff do not get photographed. The lobby never knew.',
    bot: { goals: [{ when: 'stay clear', x: -52, z: 60 }] }, // back up the alley, out of the guards' ten metres
    build(r) {
      registerVault(r.game);
      const guards: Vec[] = [{ x: -39, z: 44 }, { x: -46, z: 38 }];
      return [
        O.goTo(WREN, 4, { text: 'Go to Wren', onFoot: true }),
        talk(WREN_UNIFORMS),
        // Waiting step, BEFORE the walk: only disguise > 0 (a ski mask or bandana in the
        // wardrobe state, see Outfits.disguise) advances it. Returning false waits - never
        // a string, which would fail the mission at the door. The wardrobe opens only at
        // the Thread & Tide changing room (Wardrobe's E / tap-prompt offer), so the marker
        // stands just outside the shop door until the player is inside, then moves to the
        // changing room; once a disguise is on, the next step takes the marker to the bank.
        O.custom(
          () => `Wear a disguise outfit - open the wardrobe (${keyHint()} at Thread & Tide, ski mask or bandana)`,
          (r) => {
            const d = (r.game as any).wardrobe?.disguise;
            return typeof d === 'number' && d > 0;
          },
          {
            start(r) { r.toast('WARDROBE', 'Wear a ski mask or bandana at Thread & Tide'); },
            target() {
              try {
                const s = interiorSpots().find((sp) => sp.name === 'Thread & Tide');
                if (!s) return null;
                const p = r.game.player.position;
                if (s.changing && (Math.hypot(p.x - s.changing[0], p.z - s.changing[2]) <= 20 || Math.hypot(p.x - s.door[0], p.z - s.door[2]) < 6)) { // at the door: lead inside
                  return { x: s.changing[0], z: s.changing[2] };
                }
                const [dx, dz] = s.doorOut ?? [0, 0];
                return { x: s.door[0] + dx * 3, z: s.door[2] + dz * 3 };
              } catch { return null; }
            },
          },
        ),
        O.goTo(BANK, 5, { text: 'Reach the bank front door in disguise', onFoot: true }),
        O.all([
          O.custom('Walk past the guards — stay clear for 20 s', (r, dt) => {
            r.vars.uniformT = (r.vars.uniformT ?? 0) + dt;
            return r.vars.uniformT >= 20;
          }),
          O.stayAwayFrom(guards[0], 10, { grace: 20, reason: 'Guard one saw you', warn: 'TOO CLOSE TO GUARD ONE' }),
          O.stayAwayFrom(guards[1], 10, { grace: 20, reason: 'Guard two saw you', warn: 'TOO CLOSE TO GUARD TWO' }),
        ]),
        O.goTo(WREN, 4, { text: 'Report back to Wren', onFoot: true }),
        talk([
          { who: 'wren', text: 'Clean. The cameras filed you under staff and went back to sleep.' },
          { who: 'player', text: 'Next piece?' },
          { who: 'wren', text: 'The keypad. Night shift. Photograph it, and the vault stops being a rumour.' },
        ]),
      ];
    },
  },
  {
    id: 'vault-nightshift', title: 'Night Shift', contact: 'wren', giver: WREN,
    blurb: 'Photograph the vault keypad at the Trust Bank for Wren — hold position for 2 s at the keypad.', reward: { cash: 4000, respect: 70 }, par: 360,
    intro: ['Night shift. Keypad, north wall, two seconds.'],
    outro: 'Refresh cycle captured. Wren can work with that.',
    build(r) {
      registerVault(r.game);
      return [
        O.goTo(WREN, 4, { text: 'Go to Wren', onFoot: true }),
        talk(WREN_NIGHT),
        O.goTo(KEYPAD, 2.5, { text: 'Photograph the vault keypad — hold position', onFoot: true, hold: 2, color: '#4dd8ff' }),
        O.call((r) => { r.toast('EVIDENCE PACKET', 'keypad photographed'); r.say('Packet sent. Come back when the light is right.'); }),
        O.goTo(WREN, 4, { text: 'Report back to Wren', onFoot: true }),
        talk([
          { who: 'wren', text: 'Two seconds, perfectly still. The alarm company will never know you were there.' },
          { who: 'player', text: 'Last piece?' },
          { who: 'wren', text: 'A dead drop. Ninety seconds, one courier, no questions.' },
        ]),
      ];
    },
  },
  {
    id: 'vault-deaddrop', title: 'Dead Drop', contact: 'wren', giver: WREN,
    blurb: 'Deliver Wren\u2019s package to the courier at the Crown Heights tram stop within 90 s.', reward: { cash: 4500, respect: 80 }, par: 300,
    intro: ['Dead drop. Ninety seconds. No sirens, no witnesses.'],
    outro: 'Package delivered. The vault opens itself after that.',
    build(r) {
      registerVault(r.game);
      let t = 0;
      return [
        O.goTo(WREN, 4, { text: 'Go to Wren', onFoot: true }),
        talk(WREN_DROP),
        O.all([
          O.goTo(COURIER, 3, { text: 'Hand the package to the courier', onFoot: true, hold: 3, color: '#4dd8ff' }),
          O.custom('Clock is running', (r, dt) => { t += dt; return t > 90 ? 'Out of time — the courier walked' : false; }, { bg: true }),
        ]),
        O.call((r) => { r.toast('DEAD DROP', 'courier paid in silence'); }),
      ];
    },
  },
  {
    id: 'vault-finale', title: 'The Vault Under the Dance Floor', contact: 'wren', giver: BANK,
    blurb: 'The finale: quiet, crack the keypad unseen; loud, smash the glass cases first. Take 4 vault stacks, then run to the escape car.',
    requires: ['vault-uniforms', 'vault-nightshift', 'vault-deaddrop'],
    reward: { cash: 30000, respect: 400 }, par: 600,
    intro: ['The vault is on rotation. One week of cash. One keypad.'],
    outro: 'Vault emptied, crew paid. Wren counts it twice.',
    build(r) {
      registerVault(r.game);
      const m = mods(r);
      const guards: Gunman[] = [];
      let car: Vehicle | null = null;
      const stacks: Vec[] = [
        // in front of the cash table in the vault room
        { x: -36.6, z: 36.7 }, { x: -36, z: 36.7 }, { x: -35.4, z: 36.7 }, { x: -34.8, z: 36.7 },
      ];
      return [
        O.call((r) => {
          (r.game as any).weapons?.give('rifle', 200);
          r.game.player.armor = 100;
          const n = 3 - (m.guardWaves < 0 ? 1 : 0); // hacker skill >= 3 trims one wave
          for (let i = 0; i < n; i++) {
            const [gx, gz] = [[-44, 42], [-43.8, 45.3], [-52.5, 45.5]][i]; // two in the lobby, one in the west alley; never behind a wall
            guards.push(r.actors.spawnGunman(gx, gz, { hostile: false, accuracy: 0.34, range: 70, health: 120, tint: 0x3a3a44 }));
          }
          r.toast(m.quiet ? 'QUIET APPROACH' : 'LOUD APPROACH', m.quiet ? 'keypad hold, no witnesses' : 'smash the cases first');
          r.say(m.quiet ? 'Keypad. Five seconds. No witnesses, no sirens.' : 'Cases first. Then the vault. Then run.');
        }),
        ...(m.quiet ? [
          O.goTo(KEYPAD, 2.5, { text: 'Crack the vault keypad — hold position', onFoot: true, hold: 5, color: '#4dd8ff' }),
        ] : [
          O.goTo(CASES, 3, { text: 'Smash the display cases — hold position', onFoot: true, hold: 2, color: '#ff9a3b' }),
          O.call((r) => { heatTo(r, 1); for (const g of guards) g.hostile = true; r.game.bus.emit('crime', { kind: 'caseSmash', heat: 0, position: r.game.player.position.clone() }); r.toast('GLASS DOWN', 'one star — the vault, now'); }),
          O.eliminate(() => guards, 'Neutralise bank security', (at) => `One guard left, ${at.x < -49 ? 'west alley' : 'in the lobby'}`),
        ]),
        O.call((r) => { (r.game as any).bankRoom?.openVault?.(); }),
        O.collect(stacks, 'Take the vault stacks', { color: '#7dff8a' }),
        O.call((r) => {
          heatTo(r, 3, true);
          car = r.actors.spawnCar('sports', { x: CAR_SPOT.x, z: CAR_SPOT.z, yaw: 0 }, { parked: true, color: 0x101014 });
          r.actors.spawnCar('van', { x: -28, z: 71.8, yaw: -Math.PI / 2 }, { parked: true, color: 0x8a9098 }); // cover on the way, at the kerb
          r.say('Stacks loaded. The car is round the corner, south-east. Do not stop.');
        }),
        O.enterVehicle(() => car, 'Get in the escape car'),
        O.call((r) => heatTo(r, 3)), // hiding on the way does not call off the chase
        O.all([
          O.goTo(CAR_SPOT, 10, { text: 'Reach the escape car point', inVehicle: () => car, stop: true }),
          O.timer(Math.round(240 * m.getawayTimerScale), true),
        ]),
        O.escapeWanted('Lose the cops'), // no clock: 3 stars by car take a decent driver 1 to 2 minutes, some of them longer
      ];
    },
  },
];
