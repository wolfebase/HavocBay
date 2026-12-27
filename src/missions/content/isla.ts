import * as THREE from 'three';
import type { Plane } from '../../entities/Plane';
import type { Boat } from '../../entities/Boat';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { present } from '../Actors';
import { O } from '../Objectives';
import type { Gate } from '../ObjectivesAir';
import { playerPlane, seatBoat } from '../Craft';
import { hLane } from '../Geo';
import type { MissionDef, Objective, Run } from '../types';
import { FORT, PEAK, RESORT, STRIP, BRIDGE } from '../../world/IslandLayout';
import { SEA } from '../../world/Layout';
import { besideRunway, courseLength, heatTo, runwaySlot, sea } from './airPlaces';
import { takeOff } from './ace';
import { gatesAlong, nearestIdx, pathLength, roadPts, seatCar, type P3 } from './countryKit';
import { jumpSession, type JumpRig } from './jumpKit';
import { coursePts, unstick } from './courseKit';
import type { Game } from '../../core/Game';

/**
 * MARISOL — resort fixer, Hotel Fortuna (Isla Fortuna). Bridge, sea and island content.
 * Bridge x=-410 from z 500.5 (city) to the island junction z≈1752; towers z 880 / 1500. The bridge mouth (z≈500) and
 * the Fortuna Loop stretch by Club Marea (-158,1877) have collision blockers being fixed: deck spawns use
 * BRIDGE_START_Z and no route touches the Loop east of the resort.
 */
export const BRIDGE_START_Z = 560;
const C = '#ff7a9c';
const timed = (L: number, gold: number, silver: number, bronze: number) =>
  ({ gold: Math.round(L / gold), silver: Math.round(L / silver), bronze: Math.round(L / bronze), unit: 's' as const, lower: true });
const closed = (why: string): Objective[] => [O.custom(why, () => `${why} (island not loaded)`)];
const ordinal = (n: number) => `${n}${n === 1 ? 'ST' : n === 2 ? 'ND' : n === 3 ? 'RD' : 'TH'}`;

// ------------------------------------------------------------------ bridge sprint (car race vs 3 rivals)
function bridgeSprint(): MissionDef {
  const def: MissionDef = {
    id: 'bridge-sprint', title: 'Bridge Sprint', tag: 'RACE', kind: 'trial', contact: 'marisol', giver: { x: -398.5, z: 470 }, requires: ['test-drive'],
    blurb: 'City to Puerto Fortuna across the bridge, three rivals, no brakes.', reward: { cash: 3000, respect: 120 },
    medals: { gold: 34, silver: 41, bronze: 61, unit: 's', lower: true }, // a careful driver needs 50 s, a good one 29 (tools/drive-bench laps)
    intro: ['Three of our guests believe they are faster than you. Please correct them. Finish line at the harbour.'],
    course: (g) => {
      const bridge = roadPts(g, 'Fortuna Bridge'), coast = roadPts(g, 'Fortuna Coast Road');
      if (!bridge || !coast) return null;
      const i0 = nearestIdx(bridge, BRIDGE.x, BRIDGE_START_Z), iJ = nearestIdx(bridge, BRIDGE.x, BRIDGE.junction);
      return { kind: 'car', pts: coursePts([...bridge.slice(i0, iJ + 1), ...coast.slice(1, nearestIdx(coast, -560, 1790) + 1)]) };
    },
    build(r) {
      const bridge = roadPts(r.game, 'Fortuna Bridge'), coast = roadPts(r.game, 'Fortuna Coast Road');
      if (!bridge || !coast) return closed('Fortuna Bridge is closed');
      const i0 = nearestIdx(bridge, BRIDGE.x, BRIDGE_START_Z), iJ = nearestIdx(bridge, BRIDGE.x, BRIDGE.junction);
      const cEnd = nearestIdx(coast, -560, 1790);
      const path: P3[] = [...bridge.slice(i0, iJ + 1), ...coast.slice(1, cEnd + 1)];
      // gates: every ~240 m on the deck, then two chevron gates through the right-hander at the island junction
      const deck = bridge.slice(i0 + 4, nearestIdx(bridge, BRIDGE.x, BRIDGE.junction - 70) + 1);
      const jA = bridge[nearestIdx(bridge, BRIDGE.x, BRIDGE.junction - 30)], jB = coast[Math.min(cEnd, nearestIdx(coast, -446, 1751))];
      const gates: Gate[] = [...gatesAlong(deck, 240, 10), { x: jA[0], y: jA[1] + 5.5, z: jA[2], r: 10 }, { x: jB[0], y: jB[1] + 5.5, z: jB[2], r: 10 }, ...gatesAlong(coast.slice(nearestIdx(coast, -446, 1751), cEnd + 1), 400, 10)];
      const J = { x: BRIDGE.x, z: BRIDGE.junction };
      const fin = path[path.length - 1];
      def.medals = timed(pathLength(path), 40, 33, 22);
      const rivals: Vehicle[] = [], done: number[] = [];
      let cd = 3;
      const grid = (r: Run) => {
        r.vars.car = seatCar(r, 'sports', path, 3, 0xff7a9c, { exact: true });
        r.vars.goal = new THREE.Vector3(fin[0], fin[1], fin[2]);
        // grid on the deck: beside the player, then two staggered behind (heights from the same deck sample)
        ([[3, -4, 'muscle'], [1, 4, 'race'], [0, -4, 'sedan-sports']] as [number, number, string][]).forEach(([k, dx, kind]) => {
          const a = path[k];
          const v = r.actors.spawnCar(kind, { x: a[0] + dx, z: a[2], y: a[1] + 0.25, yaw: 0 }, { parked: true });
          r.hold(v); rivals.push(v);
        });
      };
      let warned = false;
      const track: Objective = {
        bg: true, text: '',
        start(r) {
          for (const p of [jA, jB]) {
            const mk = r.markers.add(p[0], p[2], { kind: 'chevron', color: '#ffb020', radius: 3, y: p[1] + 14 });
            r.onEnd(() => r.markers.remove(mk));
          }
        },
        update(r, dt) {
          const pp = r.game.player.position;
          if (!warned && pp.z > J.z - 260 && pp.z < J.z) { warned = true; r.toast('SHARP RIGHT AHEAD', 'brake for the island junction'); }
          rivals.forEach((v, k) => {
            if (!present(v) || v.destroyed) return;
            // governor: ≤180 km/h on the deck, ≤65 km/h into the junction (the AI driver doesn't brake for it)
            const dj = Math.hypot(v.position.x - J.x, v.position.z - J.z);
            const lim = v.position.z < J.z + 4 && dj < 150 ? 18 : 50;
            const lv = v.body.linvel(), hs = Math.hypot(lv.x, lv.z);
            if (hs > lim) { const f = Math.max(lim / hs, Math.exp(-1.2 * dt)); v.body.setLinvel({ x: lv.x * f, y: lv.y, z: lv.z * f }, true); }
            r.game.frameBlips.push({ x: v.position.x, z: v.position.z, color: '#ff8a2e' });
            if (!done.includes(k) && Math.hypot(v.position.x - fin[0], v.position.z - fin[2]) < 30) done.push(k);
          });
          return false;
        },
      };
      return [
        O.call(grid),
        O.custom(() => `Get ready…  ${Math.ceil(cd)}`, (r, dt) => { cd -= dt; return cd <= 0; }),
        O.call((r) => {
          r.vars.t0 = r.t; r.toast('GO!', 'BRIDGE SPRINT');
          for (const v of rivals) if (present(v)) r.actors.drive(v, { goal: r.vars.goal, cruise: 34, aggression: 0.8, launch: 6 });
        }),
        O.all([
          O.flyThroughRings(gates, 10, { text: 'Bridge Sprint', craft: 'car', color: C }),
          track,
          O.keepVehicleHealthAbove(() => r.vars.car, 5, 'CAR'),
          O.timer(Math.round(def.medals!.bronze * 1.6), true),
        ]),
        O.call((r) => {
          r.vars.score = r.t - r.vars.t0;
          const pos = 1 + done.length;
          r.toast(`${ordinal(pos)} PLACE`, 'BRIDGE SPRINT');
          if (pos === 1) r.bonus('Race win', 1000); else if (pos === 2) r.bonus('Second place', 400);
        }),
      ];
    },
  };
  return def;
}

// ------------------------------------------------------------------ wavejet slalom between the bridge towers
/**
 * Weaves across the bridge line in the open span. The tower caissons (x -431..-389, z tower±9, top 2.6 m above the sea)
 * and the anchorages are solid: gates 3 / 8 pass ≥ 26 m beside them and no leg crosses x=-410 within 40 m of one
 * (offline sweep: 4 m half-width, terrain depth + bridge footprints, all clear).
 */
const SLALOM: { x: number; z: number; r?: number }[] = [
  { x: -445, z: 700 }, { x: -375, z: 790 }, { x: -458, z: 880 }, { x: -362, z: 990 }, { x: -458, z: 1100 },
  { x: -362, z: 1210 }, { x: -458, z: 1330 }, { x: -362, z: 1500 }, { x: -470, z: 1600 }, { x: -590, z: 1660 },
];
const slalomStart = (g: Game) => sea(g, [{ x: SLALOM[0].x - 6, z: SLALOM[0].z - 45 }])[0];
function pierSlalom(): MissionDef {
  const L = courseLength(SLALOM);
  return {
    id: 'pier-slalom', title: 'Pier Slalom', tag: 'WAVEJET', kind: 'trial', contact: 'marisol', giver: { x: -428, z: 528 }, requires: ['test-drive'],
    blurb: `Wavejet slalom under Fortuna Bridge, around both towers, to the harbour. Gold ${Math.round(L / 27)}s.`, reward: { cash: 2200, respect: 100 },
    medals: timed(L, 27, 22, 14), // calm sea: beginner 79 s, normal 54, good 44 (tools/drive-bench slalom); bronze 93
    bot: { cruise: 24 },
    intro: ['A little water sport before dinner. Round the towers, darling, not into them.'],
    course: (g) => ({ kind: 'boat', pts: [slalomStart(g), ...sea(g, SLALOM)] }),
    build(r) {
      const b = () => r.vars.craft as Boat | undefined;
      let gates: { x: number; z: number; r?: number }[] = [], next = 0;
      return [
        O.call((r) => {
          gates = SLALOM.map((p) => ({ ...sea(r.game, [p])[0], r: p.r }));
          const s = gates[0];
          const sp = slalomStart(r.game);
          const jet = r.actors.craft.boat('wavejet', sp.x, sp.z, 0, undefined, true);
          r.vars.craft = jet;
          if (jet) seatBoat(r.game, jet);
        }),
        O.call((r) => { r.vars.t0 = r.t; r.toast('GO!', 'PIER SLALOM'); }),
        O.all([
          O.flyThroughRings(SLALOM.map((p, i) => ({ x: gates[i]?.x ?? p.x, y: SEA + 1.6, z: gates[i]?.z ?? p.z, r: p.r ?? 11 })), 11, { text: 'Pier Slalom', craft: 'boat', color: C, onRing: (_r, i) => { next = i; } }),
          unstick(() => gates, () => next, () => slalomStart(r.game)),
          O.keepCraftAlive(b, 'WAVEJET'),
          O.timer(Math.round((L / 14) * 1.6), true),
        ]),
        O.call((r) => { r.vars.score = r.t - r.vars.t0; }),
      ];
    },
  };
}

// ------------------------------------------------------------------ fort cannon shot (the fort's own timber ramp)
/**
 * Rig on Fort Esperanza's west cannon ramp (world: city.ramps 'Fort Esperanza cannon 2', 13 m from the fort centre,
 * 10 m long, 2.6 m high, plateau y≈17). Its axis runs back through the fort centre and clears the keep ruin, so the
 * run-up is 31 m of courtyard straight along the axis. Sea starts ≈35 m beyond the lip.
 */
function fortRig(r: Run): JumpRig | null {
  const rp = (r.game.city.ramps ?? []).find((x) => /fort esperanza cannon 2/i.test(x.name)) ?? (r.game.city.ramps ?? []).find((x) => /fort esperanza cannon/i.test(x.name));
  if (!rp) return null;
  const dx = Math.sin(rp.yaw), dz = Math.cos(rp.yaw);
  const lip = { x: rp.position.x + dx * rp.length, y: rp.position.y + rp.height, z: rp.position.z + dz * rp.length };
  const start: P3[] = [];
  for (let s = -31; s <= -15; s += 4) {
    const x = rp.position.x + dx * s, z = rp.position.z + dz * s;
    start.push([x, r.game.city.heightAt(x, z), z]);
  }
  return {
    start, lipPt: lip, yaw: rp.yaw,
    along: (x, z) => (x - lip.x) * dx + (z - lip.z) * dz,
    side: (x, z) => (x - lip.x) * dz - (z - lip.z) * dx,
  };
}
function fortLeap(): MissionDef {
  return {
    id: 'fort-cannon', title: 'Cannon Shot', tag: 'STUNT JUMP', kind: 'trial', contact: 'marisol', giver: { x: FORT.x + 30, z: FORT.z + 22 }, requires: ['test-drive'],
    blurb: 'Fort Esperanza fires one last cannonball: you. Courtyard run-up, timber ramp, open sea.', reward: { cash: 2600, respect: 110 },
    medals: { gold: 95, silver: 80, bronze: 60, unit: 'm', lower: false },
    intro: ['The fort has not fired a shot in two hundred years. Tonight it fires a car. Three attempts.'],
    build(r) {
      let inner: Objective | null = null;
      const lazy: Objective = {
        text: () => (inner ? (typeof inner.text === 'function' ? inner.text() : inner.text) : 'Hit the ramp flat out'),
        start(r) {
          const rig = fortRig(r);
          if (!rig) { inner = O.custom('Fort Esperanza is closed', () => 'No cannon ramp at the fort'); return; }
          inner = jumpSession(r, rig, {
            car: 'sports', color: 0x8a1c1c, tries: 3, cap: 37, boostCap: 44, zone: [-35, -16],
            land: (d) => d,
            water: (v, d) => (v.position.y < SEA + 0.4 && r.game.city.heightAt(v.position.x, v.position.z) < SEA ? Math.max(0.1, d) : null),
            soft: (along) => along > 1,
          });
          inner.start?.(r);
        },
        update(r, dt) { return inner ? inner.update(r, dt) : false; },
        target: () => inner?.target?.() ?? null,
        meter: () => inner?.meter?.() ?? null,
      };
      return [lazy];
    },
  };
}

// ------------------------------------------------------------------ spire drop (base jump onto a moving flatbed)
function spireDrop(): MissionDef {
  return {
    id: 'spire-drop', title: 'Spire Drop', tag: 'BASE JUMP', kind: 'trial', contact: 'marisol', giver: { x: -11.5, z: -140 }, requires: ['test-drive'],
    blurb: 'Leap off the Meridian Spire and land on a moving flatbed.', reward: { cash: 2400, respect: 100 },
    medals: { gold: 3, silver: 9, bronze: 22, unit: 'm', lower: true },
    intro: ['A delivery for the hotel. The courier is you, the van is moving, and the lift is out of order.'],
    build(r) {
      let truck: Vehicle | null = null, was = false, opened = false, dist = 0, hint = '', longT = 0;
      const mks: number[] = [], edge: number[] = [];
      const lead = { x: 0, y: 0, z: 0 };
      const drop: Objective = {
        text: () => (was ? `Land on the flatbed  ·  ${Math.round(dist)} m${hint ? `  ·  ${hint}` : ''}` : 'Run off the roof edge toward the pink flatbed — SPACE opens the chute'),
        start(r) {
          const s = hLane(-1, -60, 1, 2.2);
          truck = r.actors.spawnCar('truck-flat', s, { color: 0xff7a9c, parked: true }); // rolls once you jump
          const tp = () => (present(truck) ? { x: truck!.position.x, y: truck!.position.y + 1.2, z: truck!.position.z } : null);
          mks.push(r.markers.add(s.x, s.z, { color: C, height: 70, radius: 4.5, follow: tp }));          // truck: ground ring + beam
          mks.push(r.markers.add(s.x, s.z, { color: '#ffffff', height: 18, radius: 2.2, follow: () => lead })); // lead: where it will be
          // small chevron strip from the roof centre toward the truck (no beam on the roof)
          const roof = ((r.game.city as any).baseJumpRoofs ?? []).find((x: any) => /meridian/i.test(x.name));
          if (roof) {
            const dx = s.x - roof.x, dz = s.z - roof.z, l = Math.hypot(dx, dz) || 1;
            for (const k of [3, 6, 9]) edge.push(r.markers.add(roof.x + (dx / l) * k, roof.z + (dz / l) * k, { kind: 'chevron', color: C, radius: 1.1, y: roof.roofY + 1.3 }));
          }
        },
        update(r, dt) {
          const g = r.game, p = g.player.position, st = (g as any).parachute?.state ?? 'none';
          if (!present(truck) || truck!.destroyed) return 'The flatbed was wrecked';
          const t = truck!.position, tv = truck!.body.linvel();
          dist = Math.hypot(p.x - t.x, p.z - t.z);
          // lead point: where the truck will be when you touch down (2–8 s ahead)
          const pv = g.player.velocity, ground = Math.max(0, g.city.heightAt(p.x, p.z));
          const T = was ? Math.min(60, (p.y - ground) / Math.max(1, -pv.y)) : 5; // true time to touchdown (for the hint)
          const tLand = Math.max(2, Math.min(12, T));                                 // marker lead, capped so it stays readable
          lead.x = t.x + tv.x * tLand; lead.y = t.y + 0.1; lead.z = t.z + tv.z * tLand;
          if (st === 'free' || st === 'chute') {
            if (!was) {
              truck!.input.handbrake = false; r.actors.drive(truck!, { goal: new THREE.Vector3(470, 0, -84), cruise: 5 });
              for (const m of edge) r.markers.remove(m);
              edge.length = 0;
            }
            was = true;
            if (st === 'chute' && !opened) { opened = true; r.toast('CANOPY OPEN', 'A / D turn · S brake (shorter) · W glide faster (longer) · S flares low'); }
            // drift hint: compare your projected landing spot with the truck's
            const vh = Math.hypot(pv.x, pv.z);
            if (vh > 0.5) {
              const fx = pv.x / vh, fz = pv.z / vh, ex = t.x + tv.x * T - (p.x + pv.x * T), ez = t.z + tv.z * T - (p.z + pv.z * T);
              const along = ex * fx + ez * fz, lat = ex * -fz + ez * fx;
              // S brakes the canopy at any height (glide ×0.35, flare below 40 m); if braking alone isn't enough, spiral
              longT = along < -14 ? longT + dt : 0;
              hint = along < -14
                ? (longT > 6 && along < -40 ? 'LONG — S to brake, A/D spiral to lose more' : 'LONG — S to brake')
                : Math.abs(lat) > 10 ? `turn ${lat > 0 ? 'RIGHT' : 'LEFT'} (${lat > 0 ? 'D' : 'A'})` : along > 14 ? 'SHORT — W to glide faster' : 'ON LINE ✓';
            }
            return false;
          }
          if (was && st === 'none' && g.player.grounded) {
            r.vars.score = Math.abs(p.y - t.y) < 3.5 && dist < 3.5 ? 0.1 : Math.max(0.2, dist - 1.5);
            return true;
          }
          return false;
        },
        end(r) { for (const m of [...mks, ...edge]) r.markers.remove(m); mks.length = 0; edge.length = 0; },
        target: () => (was ? lead : present(truck) ? truck!.position : null),
        meter: () => (was ? { v: Math.max(0, 1 - dist / 250), label: `${Math.round(dist)} M TO THE FLATBED`, danger: dist > 6 } : null),
      };
      return [
        O.call((r) => {
          const roof = ((r.game.city as any).baseJumpRoofs ?? []).find((x: any) => /meridian/i.test(x.name));
          const g = r.game, p = g.player;
          if (p.vehicle) { const v = p.vehicle; p.exit(); g.bus.emit('playerExitVehicle', { vehicle: v }); }
          if (roof) p.teleport(new THREE.Vector3(roof.x, roof.roofY + 0.6, roof.z));
          g.wanted.clear();
        }),
        drop,
      ];
    },
  };
}

// ------------------------------------------------------------------ story
/** Planes emits planeStunt {kind:'bridge'} when a plane threads a bridge; hooked once per bus (no off()). */
let bridgeStuntAt = -1;
const hooked = new WeakSet<object>();
function hookStunts(r: Run) {
  const g = r.game;
  if (hooked.has(g.bus)) return;
  hooked.add(g.bus);
  g.bus.on('planeStunt', (e) => { if (e?.kind === 'bridge') bridgeStuntAt = g.time; });
}
const GUEST_GIVER = { x: 810, z: 102 };
const UNDER = { x: BRIDGE.x, z: 1190 };
export const ISLA_MISSIONS: MissionDef[] = [
  {
    id: 'guest-arrival', title: 'Guest Arrival', contact: 'marisol', giver: GUEST_GIVER, requires: ['flight-school'], par: 240,
    travel: besideRunway,
    blurb: 'Fly a VIP to Isla Fortuna — under the bridge, onto the island airstrip.', reward: { cash: 6500, respect: 320 },
    intro: ['Our VIP insists on a scenic arrival. Under Fortuna Bridge, then the island airstrip. Smoothly, please.', 'He tips in diamonds. He also sues.'],
    outro: 'The guest has arrived, mildly traumatised and deeply impressed. Exactly our brand.',
    build(r) {
      const p = () => r.vars.craft as Plane | undefined;
      let under = false, prevX = 0, has = false;
      const t0 = r.game.time;
      hookStunts(r);
      const stunt = () => bridgeStuntAt > t0;
      let mk = -1;
      const pass: Objective = {
        text: 'Fly UNDER Fortuna Bridge, between the towers',
        start(r) { mk = r.markers.add(UNDER.x, UNDER.z, { kind: 'ring', y: 7, radius: 5.5, yaw: Math.PI / 2, color: C }); has = false; },
        update(r) {
          const f = playerPlane(r.game);
          if (!f) return false;
          const x = f.position.x;
          if (has && (prevX - BRIDGE.x) * (x - BRIDGE.x) < 0 && f.position.z > BRIDGE.towerN + 20 && f.position.z < BRIDGE.towerS - 20 && f.position.y < 12) under = true;
          prevX = x; has = true;
          return under || stunt();
        },
        end(r) { r.markers.remove(mk); },
        target: () => ({ x: UNDER.x, y: 7, z: UNDER.z }),
      };
      const approach: Gate[] = [{ x: -150, y: 40, z: 1120 }];
      const finals: Gate[] = [{ x: -880, y: 28, z: STRIP.z }];
      return [
        O.call((r) => { r.vars.craft = r.actors.craft.plane('kestrel', runwaySlot(r.game), 'white', true); }), // adopts a parked Kestrel within 60 m
        O.enterPlane(p, 'Get in the Kestrel', (f) => { r.vars.craft = f; }),
        O.all([takeOff(), O.keepCraftAlive(p)]),
        O.checkpoint('Airborne'),
        O.all([O.flyThroughRings(approach, 16, { text: 'Head for Fortuna Bridge', craft: 'plane', color: C }), O.keepCraftAlive(p)]),
        O.all([pass, O.keepCraftAlive(p)]),
        O.call((r) => { r.say('Lovely. The airstrip is on the south coast — come in from the west, heading east.'); r.bonus('Under the bridge', 800); }),
        O.checkpoint('Bridge cleared'),
        O.all([O.flyThroughRings(finals, 18, { text: 'Line up on the Fortuna Airstrip', craft: 'plane', color: C }), O.keepCraftAlive(p)]),
        O.all([O.landPlane({ x: STRIP.x, z: STRIP.z, r: STRIP.len / 2 - 15, w: STRIP.w / 2 - 2, axis: 'x' }, 70, { text: 'Land on the Fortuna Airstrip', plane: p }), O.keepCraftAlive(p)]),
        O.call((r) => { if ((p()?.health ?? 0) > 90) r.bonus('Smooth arrival', 700); }),
      ];
    },
  },
  {
    id: 'radar-sabotage', title: 'Radar Sabotage', contact: 'marisol', giver: { x: -248, z: 1746 }, requires: ['guest-arrival'], par: 330,
    blurb: 'Night. Radar Hill. Guards, three dishes, three charges.', reward: { cash: 12000, respect: 520 },
    intro: ['The radar on the hill watches our arrivals a little too closely. Tonight it goes off the air.', 'Guards up top. Three dishes, three charges. Then leave like a guest who forgot to pay.'],
    outro: 'Radar Hill is enjoying an unscheduled outage. Breakfast is on the house.',
    build(r) {
      const guards: Gunman[] = [];
      const top = { x: PEAK.x, z: PEAK.z };
      let roadEnd = { x: PEAK.x, z: PEAK.z };
      const dishes = () => [0, 1, 2].map((k) => ({ x: top.x + Math.cos(k * 2.1 + 0.3) * 12, z: top.z + Math.sin(k * 2.1 + 0.3) * 12 }));
      const post = (r: Run) => {
        guards.length = 0;
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + 0.5, d = i % 2 ? 22 : 15; // offset keeps them out of the hut (east)
          guards.push(r.actors.spawnGunman(top.x + Math.cos(a) * d, top.z + Math.sin(a) * d, { hostile: true, accuracy: 0.3, range: 60, health: 85 }));
        }
      };
      return [
        O.call((r) => {
          const g = r.game, tod = g.gfx.timeOfDay;
          if (tod > 5.5 && tod < 20.5) { g.gfx.timeOfDay = 22.5; r.toast('NIGHTFALL', 'Isla Fortuna'); }
          const hill = roadPts(g, 'Radar Hill Road');
          if (hill) { const e = hill[hill.length - 1]; roadEnd = { x: e[0], z: e[2] }; }
          const s = hill ? hill[Math.min(hill.length - 1, 3)] : [RESORT.x - 30, 0, RESORT.z] as P3;
          const n = hill ? hill[Math.min(hill.length - 1, 6)] : s;
          const v = r.actors.spawnCar('suv', { x: s[0], z: s[2], y: s[1] + 0.2, yaw: Math.atan2(n[0] - s[0], n[2] - s[2]) }, { parked: true, color: 0x1a1a1f });
          r.vars.car = v; r.hold(v);
          post(r);
        }),
        O.enterVehicle(() => r.vars.car, 'Take the black Granite'),
        O.goTo(() => roadEnd, 40, { text: 'Drive up Radar Hill Road' }),
        O.checkpoint('Radar Hill', post),
        O.eliminate(() => guards, 'Take out the radar guards'),
        O.collect(dishes(), 'Plant a charge on each dish', { radius: 3.5, color: '#ff5050' }),
        O.custom('Get clear of the dishes', (r) => Math.hypot(r.game.player.position.x - top.x, r.game.player.position.z - top.z) > 70, { target: () => top }),
        O.call((r) => {
          const fx = (r.game as any).fx;
          dishes().forEach((d, i) => setTimeout(() => fx?.explosion?.(new THREE.Vector3(d.x, r.game.city.heightAt(d.x, d.z) + 2, d.z), 9, 'bomb'), i * 350));
          heatTo(r, 2);
          r.say('Beautiful fireworks. Now be somewhere else, please.');
        }),
        O.escapeWanted('Lose the island police'),
      ];
    },
  },
];

export const ISLA_TRIALS: MissionDef[] = [bridgeSprint(), pierSlalom(), fortLeap(), spireDrop()];
