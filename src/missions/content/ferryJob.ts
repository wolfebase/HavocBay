import * as THREE from 'three';
import type { Boat } from '../../entities/Boat';
import type { Vehicle } from '../../entities/Vehicle';
import { FERRY_DECK } from '../../entities/FerryModel';
import { present } from '../Actors';
import { O } from '../Objectives';
import { dismount } from '../Craft';
import type { MissionDef, Objective, Run } from '../types';
import type { Game } from '../../core/Game';
import { roadPts, nearestIdx, type P3 } from './countryKit';
import { coursePts } from './courseKit';

/**
 * MARISOL — Last Sailing (trial, medal times): a refrigerated van with the wedding cake drives up the bow ramp of the
 * Fortuna Star (IslandMarine ferry, game.marine) on the mainland, crosses to Puerto Fortuna (crossing skipped with a
 * fade once she casts off) and delivers under the Hotel Fortuna porte-cochère before the ceremony.
 * Ferry state is driven through the exposed `fs` (dock / back / turn / cruise) + its docks/route (read-only use).
 * Hotel: slab centre (-200, 1764), road face z 1771.5, porte-cochère roof x -214..-198, z 1771.5..1781.5.
 */
const DROP = { x: -206, z: 1778 };
const VAN_C = 0xf4f1ea;
type Dock = { p: THREE.Vector3; yaw: number };
type Marine = { ferry: Boat | null; fs: { st: string; at: number; dir: number; wp: number; depart: number; v: number; yaw: number; back: number; pos: THREE.Vector2 }; docks?: Dock[]; route?: THREE.Vector2[]; rampSet?: boolean; carry?: (...a: any[]) => void };
const marine = (g: Game) => (g as any).marine as Marine | undefined;
const _q = { x: 0, y: 0, z: 0, w: 1 };
const yawQ = (yaw: number) => { _q.y = Math.sin(yaw / 2); _q.w = Math.cos(yaw / 2); return _q; };

/** is p standing on the ferry's deck footprint (same local frame as IslandMarine.carry) */
function onDeck(f: Boat, p: THREE.Vector3): boolean {
  const dx = p.x - f.position.x, dz = p.z - f.position.z, c = Math.cos(f.yaw), s = Math.sin(f.yaw);
  const lx = dx * c - dz * s, lz = dx * s + dz * c, ly = p.y - f.position.y;
  return Math.abs(lx) < f.hw * 0.95 && Math.abs(lz) < f.hl * 0.95 && ly > FERRY_DECK - 1.5 && ly < FERRY_DECK + 4;
}
/** the middle of the car deck (well clear of the bow ramp and the stern) */
function midDeck(f: Boat, p: THREE.Vector3): boolean {
  const dx = p.x - f.position.x, dz = p.z - f.position.z, c = Math.cos(f.yaw), s = Math.sin(f.yaw);
  return Math.abs(dx * c - dz * s) < f.hw * 0.9 && Math.abs(dx * s + dz * c) < f.hl * 0.55;
}
/** mainland berth + a land spot 26 m beyond the bow ramp, facing the ferry */
function vanSpot(g: Game): { x: number; z: number; yaw: number } {
  const d = marine(g)?.docks?.[0], f = marine(g)?.ferry;
  if (!d || !f) return { x: -520, z: 478, yaw: 0 };
  const fx = Math.sin(d.yaw), fz = Math.cos(d.yaw), off = f.hl + 4.4 + 26;
  return { x: d.p.x + fx * off, z: d.p.z + fz * off, yaw: d.yaw + Math.PI };
}
/** dock the ferry at the mainland berth (teleport if she is elsewhere), sailing in `secs` */
function holdFerry(g: Game, secs: number): boolean {
  const m = marine(g), f = m?.ferry, d = m?.docks?.[0];
  if (!m || !f || !d) return false;
  const s = m.fs;
  if (!(s.st === 'dock' && s.at === 0)) {
    s.pos.set(d.p.x, d.p.z); s.yaw = d.yaw; s.st = 'dock'; s.at = 0; s.dir = 1; s.wp = 0; s.v = 0; s.back = 0;
    m.rampSet = false;
    f.body.setTranslation({ x: d.p.x, y: f.position.y, z: d.p.z }, true); f.body.setRotation(yawQ(d.yaw), true);
    f.position.set(d.p.x, f.position.y, d.p.z); f.yaw = d.yaw;
  }
  s.depart = g.time + secs;
  return true;
}
/** skip the crossing: ferry (and the van on her deck) to the start of the island approach, no physics sweep */
function skipCrossing(g: Game, van: Vehicle | null): boolean {
  const m = marine(g), f = m?.ferry, rt = m?.route;
  if (!m || !f || !rt || rt.length < 3 || !m.carry) return false;
  const s = m.fs, n = rt.length, sp = rt[n - 2], dock = rt[n - 1];
  const o = f.body.translation(), oyaw = s.yaw;
  s.pos.set(sp.x, sp.y); s.yaw = Math.atan2(dock.x - sp.x, dock.y - sp.y); s.wp = n - 1; s.st = 'cruise'; s.v = 5;
  m.carry.call(m, f, o.x, o.y, o.z, oyaw, sp.x, o.y, sp.y, s.yaw, 1 / 60);
  f.body.setTranslation({ x: sp.x, y: o.y, z: sp.y }, true); f.body.setRotation(yawQ(s.yaw), true);
  f.position.set(sp.x, o.y, sp.y); f.yaw = s.yaw;
  if (present(van)) { van.body.setLinvel({ x: 0, y: 0, z: 0 }, true); van.body.setAngvel({ x: 0, y: 0, z: 0 }, true); }
  return true;
}
/** quay → coast road → Fortuna Loop → porte-cochère (road polylines with graded heights) */
function islandLeg(g: Game): P3[] {
  const coast = roadPts(g, 'Fortuna Coast Road'), loop = roadPts(g, 'Fortuna Loop');
  const d = marine(g)?.docks?.[1], f = marine(g)?.ferry;
  const bow = d && f ? { x: d.p.x + Math.sin(d.yaw) * (f.hl + 4), z: d.p.z + Math.cos(d.yaw) * (f.hl + 4) } : { x: -606, z: 1752 };
  const out: P3[] = [[bow.x, 2, bow.z], [bow.x, 2, bow.z + 18]];
  if (coast) out.push(...coast.slice(0, nearestIdx(coast, bow.x, bow.z + 40) + 1).reverse());
  if (loop) out.push(...loop.slice(0, nearestIdx(loop, -260, 1776) + 1));
  out.push([DROP.x, out[out.length - 1][1], DROP.z]);
  return out;
}

function lastSailing(): MissionDef {
  const def: MissionDef = {
    id: 'last-sailing', title: 'Last Sailing', tag: 'FERRY JOB', kind: 'trial', contact: 'marisol', giver: { x: -512, z: 484 }, requires: ['guest-arrival'],
    blurb: 'The wedding cake is in a van on the mainland. The Fortuna Star sails in 50 seconds. The ceremony will not wait.', reward: { cash: 4000, respect: 160 },
    medals: { gold: 95, silver: 115, bronze: 150, unit: 's', lower: true },
    bot: { slow: [{ when: 'bow ramp', cruise: 5 }, { when: 'off the ramp', cruise: 6 }] },
    intro: ['Darling, the cake is on the quay and the bride is on the edge. Drive the van up the ferry ramp — gently.', 'Then straight to the hotel. Under the porte-cochère. Before the vows, please.'],
    travel: (g) => { const s = vanSpot(g); return { x: s.x + Math.cos(s.yaw) * 4, z: s.z - Math.sin(s.yaw) * 4 }; },
    // van spot → foot of the mainland bow ramp, (crossing skipped), island bow → hotel
    course: (g) => {
      const s = vanSpot(g), ramp = { x: s.x + Math.sin(s.yaw) * 22, z: s.z + Math.cos(s.yaw) * 22 };
      return { kind: 'car', pts: [{ x: s.x, y: 0.4, z: s.z }, { x: ramp.x, y: 0.4, z: ramp.z }, ...coursePts(islandLeg(g))], skip: [2] };
    },
    build(r) {
      const g = r.game;
      const van = () => r.vars.van as Vehicle | undefined;
      let left = 0, sailT = 0, aboard = false, hint = '';
      const ferry = () => marine(g)?.ferry ?? null;
      const vanOnDeck = () => { const f = ferry(), v = van(); return !!f && present(v) && onDeck(f, v.position); };
      const inVan = () => present(van()) && g.player.vehicle === van();
      // bg: the cake van must survive (meter) and stay aboard while she is at sea
      const cake = O.keepVehicleHealthAbove(() => van() ?? null, 45, 'CAKE');
      const overboard: Objective = { bg: true, text: '', update: () => { const v = van(); return present(v) && v.position.y < -1.2 && !vanOnDeck() ? 'The cake went overboard' : false; } };
      return [
        O.call((r) => {
          if (!holdFerry(g, 50)) { r.vars.noFerry = true; return; }
          const s = vanSpot(g);
          dismount(g);
          const v = r.actors.spawnCar('van', { x: s.x, z: s.z, y: Math.max(0, g.city.heightAt(s.x, s.z)) + 0.2, yaw: s.yaw }, { parked: true, color: VAN_C });
          v.input.handbrake = false;
          g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
          r.hold(v);
          r.vars.van = v;
        }),
        O.custom('', (r) => (r.vars.noFerry ? 'The Fortuna Star is laid up today' : true)),
        // 1 — board before she sails
        O.all([
          // park mid-deck: stopping on the bow lip leaves the van on the ramp when she backs out
          O.custom(() => `Drive up the bow ramp and park mid-deck — sails in ${Math.ceil(left)} s${hint}`, () => {
            const m = marine(g), f = ferry(), v = van();
            left = Math.max(0, (m?.fs.depart ?? 0) - g.time);
            hint = '';
            if (m && m.fs.st !== 'dock') return 'Missed the boat — the Fortuna Star sailed without you';
            if (!inVan() || !f || !present(v) || !vanOnDeck()) return false;
            if (!midDeck(f, v.position)) { hint = '  ·  further in'; return false; }
            if (Math.abs(v.speed) > 2) { hint = '  ·  stop'; return false; }
            return true;
          }, { target: () => { const f = ferry(); return f ? { x: f.position.x, z: f.position.z } : null; } }),
          cake,
        ]),
        O.call((r) => {
          aboard = true;
          const m = marine(g);
          if (m && m.fs.depart - g.time > 3) m.fs.depart = g.time + 3;
          r.toast('ALL ABOARD', 'Handbrake on (SPACE) — casting off');
        }),
        // 2 — cast off, then skip the crossing under a fade
        O.all([
          O.custom('Hold still — the Fortuna Star is casting off', (r, dt) => {
            const m = marine(g);
            if (!vanOnDeck()) return m && m.fs.st !== 'dock' ? 'The Fortuna Star sailed without the van' : false; // still docked: drive back on
            if (m && m.fs.st !== 'dock') sailT += dt;
            if (sailT > 2.5 && sailT - dt <= 2.5) r.fade(true);
            if (sailT > 3.0) { skipCrossing(g, van() ?? null); r.fade(false); r.card('PUERTO FORTUNA', 'The crossing passes. The cake survives. So far.', '#ff7a9c', undefined, 2.2); return true; }
            return false;
          }),
          cake,
        ]),
        O.all([
          O.custom('Docking at Puerto Fortuna — wait for the ramp', () => { const m = marine(g); if (m && m.fs.st === 'dock' && m.fs.at === 1) { m.fs.depart = g.time + 90; return true; } return false; }),
          cake, overboard,
        ]),
        O.all([
          O.custom('Drive off the ramp onto the quay', () => {
            const f = ferry(), v = van();
            if (!present(v)) return false;
            if (f && marine(g)!.fs.st !== 'dock' && vanOnDeck()) return 'The ferry sailed back with the cake';
            return inVan() && !!f && !vanOnDeck() && v.position.distanceTo(f.position) > f.hl + 10 && v.position.y > -0.5;
          }, { target: () => { const d = marine(g)?.docks?.[1], f = ferry(); return d && f ? { x: d.p.x + Math.sin(d.yaw) * (f.hl + 24), z: d.p.z + Math.cos(d.yaw) * (f.hl + 24) } : null; } }),
          cake, overboard,
        ]),
        O.checkpoint('Puerto Fortuna', (r) => { r.vars.van = r.game.player.vehicle; }),
        O.call((r) => r.say('Coast road east, then the loop to the hotel. The porte-cochère, darling — under the sign.')),
        // 3 — the hotel before the ceremony
        O.all([
          O.goTo(DROP, 6, { text: 'Deliver the cake to the Hotel Fortuna porte-cochère', inVehicle: () => van() ?? null, stop: true, color: '#ff7a9c' }),
          cake, O.timer(100, true),
        ]),
        O.call((r) => {
          const v = van();
          if (present(v)) { v.input = { throttle: 0, steer: 0, handbrake: true }; if (v.health > 85) r.bonus('Flawless frosting', 600); }
          r.vars.score = r.t;
          r.say(aboard ? 'The cake is here, intact. The bride is weeping. Happily, I think.' : 'Delivered.');
        }),
      ];
    },
  };
  return def;
}

export const FERRY_TRIALS: MissionDef[] = [lastSailing()];
