import * as THREE from 'three';
import type { Plane } from '../../entities/Plane';
import type { Boat } from '../../entities/Boat';
import { O } from '../Objectives';
import type { Gate } from '../ObjectivesAir';
import { boatOk, chute, dismount, heliSys, playerHeliCraft, seatBoat } from '../Craft';
import type { MissionDef, Objective, Run } from '../types';
import { courseLength, ringEight, ringLoop, runwaySlot, besideRunway, sea } from './airPlaces';
import { takeOff } from './ace';
import { unstick } from './courseKit';

/**
 * Repeatable ACE challenges (MissionDef kind 'trial'): always offered at their world marker once unlocked, scored for
 * bronze / silver / gold (Progress.medals). Medal thresholds for timed courses derive from course length.
 */
const timed = (L: number, gold: number, silver: number, bronze: number) =>
  ({ gold: Math.round(L / gold), silver: Math.round(L / silver), bronze: Math.round(L / bronze), unit: 's' as const, lower: true });

// ------------------------------------------------------------------ skydive
function skydive(id: string, title: string, giver: { x: number; z: number }, drop: { x: number; z: number }, path: [number, number, number, number]): MissionDef {
  return {
    id, title, tag: 'SKYDIVE', kind: 'trial', contact: 'ace', giver, requires: ['test-drive'],
    blurb: 'Jump from 600 m and land on the moving, shrinking target.', reward: { cash: 1800, respect: 80 },
    medals: { gold: 3, silver: 8, bronze: 20, unit: 'm', lower: true },
    intro: ['Six hundred metres, one chute, one target that will not sit still. Closest landing wins.'],
    build(r) {
      let mk = -1, u = 0, was = false, dist = 0, rad = 22;
      const tgt = new THREE.Vector3(path[0], 0, path[1]);
      const len = Math.hypot(path[2] - path[0], path[3] - path[1]);
      const land: Objective = {
        text: () => (was ? `Land on the target  ·  ${Math.round(dist)} m` : 'Freefall — SPACE opens the chute, WASD steers'),
        start(r) { mk = r.markers.add(tgt.x, tgt.z, { color: '#ffe066', height: 140, radius: rad }); },
        update(r, dt) {
          const g = r.game, p = g.player.position, st = chute(g)?.state ?? 'none';
          u += (dt * 4) / Math.max(1, len);
          const k = 0.5 - 0.5 * Math.cos(u * Math.PI * 2);
          tgt.set(path[0] + (path[2] - path[0]) * k, 0, path[1] + (path[3] - path[1]) * k);
          tgt.y = g.city.heightAt(tgt.x, tgt.z) + 0.1;
          rad = Math.max(5, 22 - r.t * 0.3);
          r.markers.move(mk, tgt.x, tgt.z, tgt.y);
          r.markers.setRadius(mk, rad);
          dist = Math.hypot(p.x - tgt.x, p.z - tgt.z);
          if (st === 'free' || st === 'chute') { was = true; return false; }
          if (was && st === 'none' && g.player.grounded) { r.vars.score = Math.max(0, dist - 1); return true; }
          return false;
        },
        end(r) { r.markers.remove(mk); mk = -1; },
        target: () => tgt,
        meter: () => ({ v: Math.max(0, 1 - dist / 300), label: `${Math.round(dist)} M · TARGET ${Math.round(rad * 2)} M WIDE`, danger: dist > rad }),
      };
      return [
        O.call((r) => { dismount(r.game); r.game.player.teleport(new THREE.Vector3(drop.x, 600, drop.z)); r.game.wanted.clear(); }),
        land,
      ];
    },
  };
}

// ------------------------------------------------------------------ stunt plane
function stunt(id: string, title: string, giverZ: number, course: Gate[], radius: number, requires: string[]): MissionDef {
  const L = courseLength(course);
  const medals = timed(L, 60, 50, 38);
  return {
    travel: besideRunway,
    id, title, tag: 'STUNT PLANE', kind: 'trial', contact: 'ace', giver: { x: 806, z: giverZ }, requires,
    blurb: `Ring course, ${(L / 1000).toFixed(1)} km. Gold ${medals.gold}s.`, reward: { cash: 2500, respect: 110 },
    medals,
    course: () => ({ kind: 'air', pts: course }),
    build(r) {
      const p = () => r.vars.craft as Plane | undefined;
      return [
        O.call((r) => { r.vars.craft = r.actors.craft.plane('kestrel', runwaySlot(r.game), 'yellow', false); }),
        O.enterPlane(p, 'Get in the Kestrel'),
        O.all([takeOff(20), O.keepCraftAlive(p)]),
        O.checkpoint('Airborne'),
        O.all([O.flyThroughRings(course.slice(0, 1), radius, { text: 'Fly to the start gate', craft: 'plane' }), O.keepCraftAlive(p)]),
        O.call((r) => { r.vars.t0 = r.t; r.toast('GO', title.toUpperCase()); }),
        O.all([
          O.flyThroughRings(course.slice(1), radius, { text: title, craft: 'plane' }),
          O.keepCraftAlive(p),
          O.timer(Math.round(medals.bronze * 1.5), true),
        ]),
        O.call((r) => { r.vars.score = r.t - r.vars.t0; }),
      ];
    },
  };
}

// ------------------------------------------------------------------ boat race
/** boat start: 40 m behind gate 0, back along the closing leg (same maths as the grid) */
function raceStart(pts: { x: number; z: number }[]) {
  const a = pts[0], z = pts[pts.length - 1], dl = Math.hypot(a.x - z.x, a.z - z.z) || 1;
  return { x: a.x - ((a.x - z.x) / dl) * 40, z: a.z - ((a.z - z.z) / dl) * 40 };
}
/** build the objective when it starts (its inputs only exist after an earlier step ran) */
function lazy(make: () => Objective): Objective {
  let o: Objective | null = null;
  return {
    text: () => (o ? (typeof o.text === 'function' ? o.text() : o.text) : ''),
    start(r) { o = make(); o.start?.(r); },
    update(r, dt) { return o ? o.update(r, dt) : false; },
    end(r) { o?.end?.(r); },
    target: () => o?.target?.() ?? null,
    meter: () => o?.meter?.() ?? null,
  };
}
function boatRace(id: string, title: string, giver: { x: number; z: number }, gates: { x: number; z: number }[]): MissionDef {
  const L = courseLength([...gates, gates[0]]);
  const medals = timed(L, 23, 18, 12);
  return {
    id, title, tag: 'BOAT RACE', kind: 'trial', contact: 'ace', giver, requires: ['test-drive'],
    blurb: `Buoy circuit vs 3 rivals. Gold ${medals.gold}s.`, reward: { cash: 2000, respect: 90 },
    medals,
    course: (g) => { const pts = sea(g, gates); return { kind: 'boat', pts: [raceStart(pts), ...pts.slice(1), pts[0]] }; },
    build(r) {
      const rivals: Boat[] = [], passed: number[] = [], lastI: number[] = [], finished: number[] = [];
      const course: { x: number; z: number }[] = []; // filled in place by grid(): O.boatGates keeps this array
      let next = 0, start = { x: 0, z: 0 };
      const b = () => r.vars.craft as Boat | undefined;
      const grid = (r: Run) => {
        const g = r.game, pts = sea(g, gates);
        course.length = 0; course.push(...pts.slice(1), pts[0]);
        const a = pts[0], z = pts[pts.length - 1], dl = Math.hypot(a.x - z.x, a.z - z.z) || 1;
        const dx = (a.x - z.x) / dl, dz = (a.z - z.z) / dl, yaw = Math.atan2(dx, dz);
        const at = (back: number, side: number) => ({ x: a.x - dx * back + dz * side, z: a.z - dz * back - dx * side });
        const me = at(40, 0);
        start = me;
        r.vars.craft = r.actors.craft.boat('speed-a', me.x, me.z, yaw);
        rivals.length = 0;
        ([[52, -14, 'speed-h'], [52, 14, 'speed-f'], [64, 0, 'speed-h']] as [number, number, string][]).forEach(([bk, sd, def]) => {
          const s = at(bk, sd), rv = r.actors.craft.boat(def, s.x, s.z, yaw);
          if (rv) { rv.driver = null; rivals.push(rv); }
        });
        if (b()) seatBoat(g, b()!);
      };
      let cd = 3;
      const track: Objective = {
        bg: true, text: '',
        update(r) {
          rivals.forEach((rv, k) => {
            if (!boatOk(rv) || !rv.ai) return;
            if (rv.ai.i !== lastI[k]) { lastI[k] = rv.ai.i; passed[k] = (passed[k] ?? 0) + 1; }
            if (passed[k] >= course.length && !finished.includes(k)) finished.push(k);
            r.game.frameBlips.push({ x: rv.position.x, z: rv.position.z, color: '#ff8a2e' });
          });
          return false;
        },
      };
      return [
        O.call(grid),
        O.custom(() => `Get ready…  ${Math.ceil(cd)}`, (r, dt) => { cd -= dt; return cd <= 0; }),
        O.call((r) => {
          r.vars.t0 = r.t;
          rivals.forEach((rv, k) => { rv.driver = 'ai'; rv.ai = { pts: course.map((q) => new THREE.Vector2(q.x, q.z)), i: 0 }; lastI[k] = 0; passed[k] = 0; });
          r.toast('GO!', title.toUpperCase());
        }),
        O.all([
          lazy(() => O.boatGates(course, 14, title, (_r, i) => { next = i; })), // course is laid out by grid() at run time
          unstick(() => course, () => next, () => start),
          track,
          O.keepCraftAlive(b, 'HULL'),
          O.timer(Math.round(medals.bronze * 1.6), true),
        ]),
        O.call((r) => {
          r.vars.score = r.t - r.vars.t0;
          const pos = 1 + finished.length;
          r.toast(pos === 1 ? '1ST PLACE' : `${pos}${pos === 2 ? 'ND' : pos === 3 ? 'RD' : 'TH'} PLACE`, title.toUpperCase());
          if (pos === 1) r.bonus('Race win', 800); else if (pos === 2) r.bonus('Second place', 300);
        }),
      ];
    },
  };
}

// ------------------------------------------------------------------ heli tour
const HELI_TOUR: Gate[] = [
  { x: 0, y: 60, z: 40 }, { x: -120, y: 95, z: -150 }, { x: 0, y: 40, z: -560 }, { x: -400, y: 60, z: -420 },
  { x: -590, y: 95, z: 0 }, { x: -620, y: 60, z: 790 }, { x: 110, y: 55, z: 690 }, { x: -11, y: 35, z: 150 },
];
function heliTour(): MissionDef {
  const L = courseLength(HELI_TOUR), medals = timed(L, 44, 34, 24);
  return {
    id: 'heli-tour', title: 'Heli Tour', tag: 'HELI TOUR', kind: 'trial', contact: 'ace', giver: { x: -11.5, z: 96 }, requires: ['test-drive'],
    blurb: `Landmark tour by helicopter. Gold ${medals.gold}s.`, reward: { cash: 2200, respect: 100 },
    medals,
    course: () => ({ kind: 'air', pts: HELI_TOUR }),
    build(r) {
      const heli = () => ((heliSys(r.game)?.crafts ?? []) as any[]).filter((c) => c.state === 'parked').sort((a, b) => a.position.distanceTo(r.game.player.position) - b.position.distanceTo(r.game.player.position))[0];
      return [
        O.custom('Get in the helicopter', (r) => !!playerHeliCraft(r.game) || (!heliSys(r.game) && 'No helicopter available'), { target: () => heli()?.position ?? null }),
        O.call((r) => { r.vars.t0 = r.t; r.toast('TOUR STARTED', 'Founders Needle · Skyway · Container Terminal · Lighthouse · Bay Wheel'); }),
        O.all([
          O.flyThroughRings(HELI_TOUR, 16, { text: 'Landmark tour', craft: 'heli' }),
          O.timer(Math.round(medals.bronze * 1.5), true),
        ]),
        O.call((r) => { r.vars.score = r.t - r.vars.t0; }),
      ];
    },
  };
}

export const TRIALS: MissionDef[] = [
  skydive('skydive-crown', 'Crown Heights Drop', { x: -93.5, z: 41 }, { x: 0, z: 0 }, [-120, 2.2, 120, 2.2]),
  skydive('skydive-docks', 'Rust Docks Drop', { x: -421.5, z: 205 }, { x: -560, z: -100 }, [-600, -200, -600, 100]),
  skydive('skydive-shore', 'Sunset Shore Drop', { x: -60, z: 510 }, { x: -150, z: 560 }, [-300, 552, 0, 552]),
  stunt('stunt-speedway', 'Speedway Loop', 160, ringLoop(668, -400, 170, 260, 35, 80, 12, Math.PI), 12, ['flight-school']),
  stunt('stunt-harbour', 'Harbour Circuit', 190, ringLoop(-150, 780, 230, 150, 25, 55, 14, Math.PI), 12, ['flight-school']), // west end ≥ 29 m east of the bridge deck, ~70 m off the north tower
  stunt('stunt-skyline', 'Skyline Eight', 220, ringEight(0, 0, 300, 235, 15, 16), 14, ['low-and-fast']),
  boatRace('race-pier', 'Pier Sprint', { x: 40, z: 565 }, [{ x: 60, z: 690 }, { x: -80, z: 680 }, { x: -200, z: 720 }, { x: -160, z: 820 }, { x: 0, z: 840 }, { x: 90, z: 780 }]),
  boatRace('race-marina', 'Marina Run', { x: -470, z: 540 }, [{ x: -560, z: 760 }, { x: -420, z: 820 }, { x: -280, z: 760 }, { x: -330, z: 690 }, { x: -470, z: 720 }]),
  boatRace('race-bay', 'Bay Crossing', { x: 330, z: 565 }, [{ x: 300, z: 720 }, { x: 480, z: 700 }, { x: 650, z: 760 }, { x: 560, z: 860 }, { x: 380, z: 850 }, { x: 260, z: 800 }]),
  heliTour(),
];
