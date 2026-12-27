import * as THREE from 'three';
import type { Boat } from '../../entities/Boat';
import type { Craft as HeliCraft } from '../../entities/PlayerHeli';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { boatOk, dismount, playerBoat, playerHeliCraft, seatHeli } from '../Craft';
import type { MissionDef, Objective, Run } from '../types';
import { POOLS, RESORT } from '../../world/IslandLayout';
import { SEA } from '../../world/Layout';
import { ACE, heatTo, sea } from './airPlaces';

/**
 * MARISOL, part 2: Tide Runner (boat smuggling run, mainland marina → Puerto Fortuna mooring) and Checkout Time
 * (hotel pool → helipad escape at 3 stars). Both unlock after guest-arrival.
 */
const POOL_FALLBACK = { x: -212, z: 1736, level: 26.9 };
const PAD_FALLBACK = { x: RESORT.x + 38, z: RESORT.z - 18 };
/** marina mouth: south of the pontoon spine's end (x -575, z ≤ 680) — the straight quay→sea line crosses the spine */
const MARINA_EXIT = { x: -540, z: 715 };
/** harbour approach from the north-west, in open water (≈5 m deep): a wide gate before the slow final approach */
const COVE_GATE = { x: -645, z: 1690 };
/** berth: open water off the head of the west jetty (x -622, z 1716..1760), ≈2.5 m deep, ≥ 9 m clear of its piles.
 *  Sampled offline: the shelf west of x -640 shoals to <1 m at z 1730, so the berth sits by the jetty head. */
const BERTH = { x: -633, z: 1717 };
const SLOW = 12 / 3.6; // m/s — tie-up speed
/** Checkout Time landing zone: open apron east of Ace's parked planes (x 788) and south-west of the terminal (x ≥ 818, z ≥ 125) */
const LZ = { x: 812, z: 52 };
/** a big beam + ground ring (radius r) shown while `o` is the current objective */
function withRing(o: Objective, x: number, z: number, r: number, color: string): Objective {
  let id = -1;
  return { ...o, start(run) { id = run.markers.add(x, z, { color, radius: r, height: 90 }); o.start?.(run); }, end(run) { if (id >= 0) run.markers.remove(id); id = -1; o.end?.(run); } };
}
const BALES = [{ x: -700, z: 640 }, { x: -790, z: 830 }, { x: -690, z: 1020 }];

/** Two coast-guard boats that shadow the player and shoot when close (bay-runner pattern). */
function coastGuard(r: Run) {
  const cops: Boat[] = [], mks: number[] = [];
  let fireT = 0;
  const spawn = (r: Run) => {
    cops.length = 0;
    const pp = r.game.player.position;
    for (const dx of [-30, 30]) {
      const s = sea(r.game, [{ x: pp.x + dx, z: pp.z - 70 }])[0];
      const c = r.actors.craft.boat('speed-h', s.x, s.z, 0);
      if (!c) continue;
      cops.push(c);
      mks.push(r.markers.add(0, 0, { kind: 'chevron', color: '#3d6bff', radius: 3, follow: () => (boatOk(c) ? { x: c.position.x, y: c.position.y + 4, z: c.position.z } : { x: 0, y: -500, z: 0 }) }));
    }
  };
  const chase: Objective = {
    bg: true, text: '',
    end(r) { for (const m of mks) r.markers.remove(m); mks.length = 0; },
    update(r, dt) {
      const g = r.game, pb = playerBoat(g);
      fireT -= dt;
      let close = false;
      for (const c of cops) {
        if (!boatOk(c)) continue;
        const t = pb ?? g.player;
        r.actors.craft.chase(c, t.position.x + Math.sin(pb?.yaw ?? 0) * 18, t.position.z + Math.cos(pb?.yaw ?? 0) * 18);
        g.frameBlips.push({ x: c.position.x, z: c.position.z, color: '#4a7dff' });
        if (pb && c.position.distanceTo(pb.position) < 24) close = true;
      }
      if (close && pb) { pb.damage(4 * dt); if (fireT <= 0) { fireT = 2.5; r.toast('', 'COAST GUARD FIRING — outrun them'); } }
      return false;
    },
  };
  const peel = () => { for (const c of cops) if (boatOk(c)) { c.driver = 'ai'; c.ai = { pts: [new THREE.Vector2(c.position.x - 300, c.position.z - 300)], i: 0 }; } };
  return { spawn, chase, peel };
}

export const ISLA_MISSIONS_2: MissionDef[] = [
  {
    course: (g) => ({ kind: 'boat', pts: [{ x: ACE.boatQuay.x, z: ACE.boatQuay.z }, MARINA_EXIT, ...sea(g, BALES), COVE_GATE, BERTH] }),
    id: 'tide-runner', title: 'Tide Runner', contact: 'marisol', giver: { x: -478, z: 524 }, requires: ['guest-arrival'], par: 260,
    blurb: 'Scoop three floating packages off the west coast, outrun the coast guard, tie up at Puerto Fortuna.', reward: { cash: 9000, respect: 420 },
    intro: ['Our minibar suppliers prefer the sea route. Three packages are bobbing off the west coast, darling.', 'Collect them in the Marlin and tie up at Puerto Fortuna. Ignore the coast guard. Politely.'],
    outro: 'The minibar is restocked. The coast guard has filed a complaint, which we have lost.',
    build(r) {
      const b = () => r.vars.craft as Boat | undefined;
      const cg = coastGuard(r);
      let bales: { x: number; z: number }[] = [], ease = '';
      const setup = (r: Run) => { bales = sea(r.game, BALES); };
      setup(r);
      return [
        O.call((r) => { r.vars.craft = r.actors.craft.boat('speed-a', ACE.boatQuay.x, ACE.boatQuay.z, ACE.boatQuay.yaw, undefined, true); }),
        O.enterBoat(b, 'Board the Marlin at the marina quay', (a) => { r.vars.craft = a; }),
        O.checkpoint('Underway', setup),
        O.all([O.boatGates([MARINA_EXIT], 12, 'Out of the marina — south, past the end of the pontoons'), O.keepCraftAlive(b, 'HULL')]),
        O.all([O.collect(bales, 'Scoop up the floating packages', { radius: 9, color: '#ffb020' }), O.keepCraftAlive(b, 'HULL')]),
        O.call((r) => { cg.spawn(r); r.say('Coast guard, two boats. Head for the harbour on the island — south, west of the bridge.'); }),
        O.checkpoint('Coast guard', (r) => { setup(r); cg.spawn(r); }),
        O.all([O.boatGates([COVE_GATE], 20, 'Head for Puerto Fortuna — gate off the west jetty'), cg.chase, O.keepCraftAlive(b, 'HULL'), O.timer(200, true)]),
        O.all([
          withRing(O.custom(() => `Tie up at the berth off the west jetty${ease}`, (r) => {
            const pb = playerBoat(r.game);
            if (!pb) { ease = ''; return false; }
            const d = Math.hypot(pb.position.x - BERTH.x, pb.position.z - BERTH.z), v = Math.abs(pb.speed);
            ease = d < 60 && v > SLOW ? `  ·  EASE OFF — ${Math.round(v * 3.6)} km/h, under 12 to tie up` : d < 60 ? '  ·  nice and slow' : '';
            return d < 14 && v < SLOW;
          }, { target: () => BERTH }), BERTH.x, BERTH.z, 14, '#ffb020'),
          cg.chase, O.keepCraftAlive(b, 'HULL'), O.timer(75, true),
        ]),
        O.call((r) => {
          cg.peel();
          r.say('Lovely. The harbour master is one of ours.');
          if ((b()?.health ?? 0) > 0.7 * (b()?.maxHealth ?? 1)) r.bonus('Dry cargo', 900);
        }),
      ];
    },
  },
  {
    // bot: 'Lose the police' has no target of its own — open water of the bay north of the island hides a helicopter
    bot: { goals: [{ when: '^Lose the police', x: -250, z: 1350 }] },
    id: 'checkout-time', title: 'Checkout Time', contact: 'marisol', giver: { x: -186, z: 1750 }, requires: ['guest-arrival'], par: 240,
    blurb: 'Pool party, recognised by the wrong guest. Three stars, hotel security, a helicopter on the pad.', reward: { cash: 11000, respect: 480 },
    intro: ['Darling, relax by the pool. Our treat.', '...A guest has recognised you. Police are on the way and security is not on our payroll today. My helicopter is on the pad. Checkout is now.'],
    outro: 'We have charged the damages to the guest who recognised you. Do come again.',
    build(r) {
      const g = r.game;
      const pool = POOLS.find((p) => /fortuna/i.test(p.name));
      const P = pool ? { x: (pool.x0 + pool.x1) / 2, z: (pool.z0 + pool.z1) / 2, level: pool.level, x0: pool.x0, x1: pool.x1, z0: pool.z0, z1: pool.z1 }
        : { ...POOL_FALLBACK, x0: POOL_FALLBACK.x - 13, x1: POOL_FALLBACK.x + 13, z0: POOL_FALLBACK.z - 4, z1: POOL_FALLBACK.z + 4 };
      const lm = g.city.landmarks.find((l) => /hotel fortuna helipad/i.test(l.name));
      const pad = lm ? { x: lm.position.x, y: lm.position.y, z: lm.position.z } : { ...PAD_FALLBACK, y: g.city.heightAt(PAD_FALLBACK.x, PAD_FALLBACK.z) + 1.2 };
      const guards: Gunman[] = [];
      let heli: HeliCraft | null = null, grace = 0, hint = '', clear = 0, settle = 0, lzHint = '';
      const inPool = () => { const p = g.player.position; return p.x > P.x0 && p.x < P.x1 && p.z > P.z0 && p.z < P.z1 && p.y < P.level + 0.8; };
      const heliOk: Objective = { bg: true, text: '', update: () => (heli && heli.state === 'wreck' ? 'The helicopter went down' : false) };
      // opening beat: guards hold fire for 4 s after the stars, then shoot poorly at a swimmer
      const security: Objective = {
        bg: true, text: '',
        update(_r, dt) {
          grace -= dt;
          const acc = inPool() ? 0.04 : 0.14;
          for (const gm of guards) { if (!gm.alive) continue; gm.hostile = grace <= 0; gm.accuracy = acc; }
          return false;
        },
      };
      const seat = (r: Run) => { heatTo(r, 3); heli = r.actors.craft.heli(pad); if (heli) seatHeli(g, heli); };
      // open water hides a helicopter: heat bleeds off while no police heli is within 150 m (Wanted only counts cop cars)
      const evade: Objective = {
        text: () => `Lose the police${hint ? `  ·  ${hint}` : ' — open water hides you'}`,
        update(r, dt) {
          const w = g.wanted, p = g.player.position;
          hint = '';
          if (w.level > 0 && playerHeliCraft(g)) {
            let near = 1e9;
            for (const h of (g as any).policeHeli?.helis ?? []) if (h.state === 'fly') near = Math.min(near, Math.hypot(h.pos.x - p.x, h.pos.z - p.z));
            const water = g.city.heightAt(p.x, p.z) < SEA - 2;
            if (near < 150) hint = 'police helicopter on you — break away';
            else if (water) { w.heat = Math.max(0, w.heat - dt * (6 + w.level * 2)); hint = 'over open water — heat dropping'; }
          }
          if (w.level === 0) clear += dt; else clear = 0;
          return clear > 0.4;
        },
      };
      return [
        O.call((r) => {
          dismount(g);
          g.player.teleport(new THREE.Vector3(P.x, P.level + 0.3, P.z));
          heli = r.actors.craft.heli(pad); // adopts the pad's own helicopter when there is one
        }),
        O.custom('Relax…', (() => { let t = 0; return (_r: Run, dt: number) => (t += dt) > 2.5; })()),
        O.call((r) => {
          heatTo(r, 3);
          guards.length = 0; grace = 4;
          for (const [dx, dz] of [[-18, 0], [16, -6], [4, 8], [-8, -8]]) guards.push(r.actors.spawnGunman(P.x + dx, P.z + dz, { hostile: false, accuracy: 0.14, range: 45, health: 70, tint: 0x8fe3d6, damageMul: 0.7 }, P.level + 0.5));
          r.toast('CHECKOUT TIME', '3 STARS — get to the helipad');
        }),
        O.all([
          O.custom('Get to the helicopter on the hotel helipad', () => { const hc = playerHeliCraft(g); if (hc) heli = hc; return !!hc; }, { target: () => pad }),
          security, heliOk,
        ]),
        O.all([O.custom('Lift off', () => !!heli && heli.position.y > pad.y + 12, { target: () => ({ x: pad.x, y: pad.y + 20, z: pad.z }) }), security, heliOk]),
        O.checkpoint('Airborne', seat),
        O.call((r) => { r.say('Up, up, up. Lose them over the water, then set her down in the ring at Ace\'s hangar — the airport, east side.'); }),
        O.all([evade, heliOk]),
        O.all([
          withRing(O.custom(() => `Set down inside the ring at Ace's hangar${lzHint}`, (_r, dt) => {
            const hc = playerHeliCraft(g) ?? heli;
            if (!hc) { lzHint = ''; return false; }
            const p = hc.position, d = Math.hypot(p.x - LZ.x, p.z - LZ.z), lv = hc.body.linvel(), v = Math.hypot(lv.x, lv.y, lv.z);
            const agl = p.y - 1.6 - g.city.heightAt(p.x, p.z); // skids sit ≈1.6 m below the body origin
            const down = d < 12 && agl < 0.8 && v < 3;
            settle = down ? settle + dt : 0;
            lzHint = d > 60 ? '' : d >= 12 ? '  ·  line up over the ring' : agl >= 0.8 ? `  ·  ${agl.toFixed(0)} m — ease down` : v >= 3 ? '  ·  too fast — settle' : '  ·  hold it…';
            return settle > 0.6;
          }, { target: () => LZ }), LZ.x, LZ.z, 12, '#ffd23a'),
          heliOk,
        ]),
        O.call((r) => { if (heli && heli.health > 0.8 * heli.maxHealth) r.bonus('Spotless chopper', 800); }),
      ];
    },
  },
];
