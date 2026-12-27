import * as THREE from 'three';
import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { present } from '../Actors';
import { O } from '../Objectives';
import { dismount } from '../Craft';
import type { MissionDef, Objective, Run } from '../types';
import type { Game } from '../../core/Game';
import { nearestIdx, roadPts, routeFollower, type P3 } from './countryKit';
import { coursePts } from './courseKit';

/**
 * HOLLIS — Live Wire (trial, medal times): Larkin Farm's dairy is dark. Take the farm's line truck out onto the
 * Bayline Ring (it runs north–south past the farm at x≈972; the truck waits in the farm yard), fix three sparking poles, catch the copper thieves
 * stripping the next span and winch the wire back, then home to the yard before the milk spoils.
 * Poles: RuralCountry.powerLines puts one every 11 road samples (i = 3 + 11k) at 16.5 m on the road's right-hand
 * side (west, for the Ring's southbound index direction). Sampled offline — i 476 (956,-469), 443 (947,-598),
 * 410 (881,-688) all carry poles; the thieves work i 399 (843,-702).
 */
/** Larkin Farm yard: the Ring's east guard rail has a 9 m gap at the farm drive (world lane), so the truck starts in
 *  the yard facing west down the drive and the job ends back there */
const YARD = { x: 1006, z: -389 };
const FIXES = [{ x: 972, z: -469 }, { x: 964, z: -601 }, { x: 888, z: -703 }];
const THIEF_AT = { x: 847, z: -718 };
const LAT = 9.5 + 7, SHOULDER = 9.5 + 2;
const ORANGE = 0xff8a1a;

/** the pole nearest road sample i (snapped to the pole spacing): base, top, truck parking spot */
function pole(ring: P3[], i: number) {
  const k = Math.max(3, Math.min(ring.length - 4, 3 + 11 * Math.round((i - 3) / 11)));
  const a = ring[k - 1], b = ring[k + 1], p = ring[k], dx = b[0] - a[0], dz = b[2] - a[2], l = Math.hypot(dx, dz) || 1;
  const nx = -dz / l, nz = dx / l;
  return { i: k, x: p[0] + nx * LAT, z: p[2] + nz * LAT, spot: { x: p[0] + nx * SHOULDER, z: p[2] + nz * SHOULDER }, y: p[1] };
}

function liveWire(): MissionDef {
  return {
    id: 'live-wire', title: 'Live Wire', tag: 'LINE CREW', kind: 'trial', contact: 'hollis', giver: { x: 1012, z: -393 } /* farm yard */, requires: ['test-drive'],
    blurb: 'Larkin Farm is dark and the milk is warming. Three sparking poles on the Ring, a crew of copper thieves, one line truck.', reward: { cash: 3000, respect: 130 },
    medals: { gold: 150, silver: 190, bronze: 250, unit: 's', lower: true },
    intro: ["Larkin's dairy lost power and the linemen won't come out till Tuesday. Here's her truck.", 'Three poles sparking on the Ring. Park under each, hold still while the hot stick does its thing. Watch for wire thieves.'],
    course: (g) => {
      const ring = roadPts(g, 'Bayline Ring');
      if (!ring) return null;
      const iIn = nearestIdx(ring, 972, YARD.z), iT = pole(ring, nearestIdx(ring, THIEF_AT.x, THIEF_AT.z)).i, iFar = Math.max(1, iT - 110);
      const out = ring.slice(iFar, iIn + 1).reverse();
      const gy = g.city.heightAt(YARD.x, YARD.z);
      return { kind: 'car', pts: [{ x: YARD.x, y: gy, z: YARD.z }, ...coursePts(out), ...coursePts([...out].reverse()), { x: YARD.x, y: gy, z: YARD.z }] };
    },
    build(r) {
      const g = r.game;
      const ring = roadPts(g, 'Bayline Ring');
      if (!ring) return [O.custom('', () => 'The Ring is closed')];
      const poles = FIXES.map((f) => pole(ring, nearestIdx(ring, f.x, f.z)));
      const tp = pole(ring, nearestIdx(ring, THIEF_AT.x, THIEF_AT.z));
      const truck = () => (r.vars.truck as Vehicle | undefined) ?? null;
      const fixed = () => Number(r.vars.fixedN ?? 0);
      const thieves: Gunman[] = [];
      let thief: Vehicle | null = null, follower: ReturnType<typeof routeFollower> | null = null, caught = { x: 0, z: 0 };
      const sp = new THREE.Vector3(), dir = new THREE.Vector3(0, -0.4, 0);
      // bg: sparks crackle off every unfixed pole top within 320 m (no allocation: one scratch vector)
      let sparkT = 0;
      const sparks: Objective = {
        bg: true, text: '',
        update(_r, dt) {
          sparkT -= dt;
          if (sparkT > 0) return false;
          sparkT = 0.12 + Math.random() * 0.25;
          const pp = g.player.position, fx = (g as any).fx;
          poles.forEach((p, k) => {
            if (k < fixed() || Math.hypot(p.x - pp.x, p.z - pp.z) > 320) return;
            const top = g.city.heightAt(p.x, p.z) + 9.7;
            sp.set(p.x + (Math.random() - 0.5) * 2.2, top, p.z + (Math.random() - 0.5) * 2.2);
            fx?.emit?.('sparks', sp, { dir, count: 10 + Math.floor(Math.random() * 14), color: 0xbfe4ff });
          });
          return false;
        },
      };
      const seat = (r: Run) => {
        dismount(g);
        const y = g.city.heightAt(YARD.x, YARD.z);
        const v = r.actors.spawnCar('truck-flat', { x: YARD.x, z: YARD.z, y: y + 0.2, yaw: -Math.PI / 2 }, { parked: true, color: ORANGE }); // in the yard, facing west down the drive
        v.input.handbrake = false;
        g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
        r.hold(v); r.vars.truck = v;
      };
      const fix = (k: number): Objective[] => [
        O.all([
          O.goTo(poles[k].spot, 7, { text: `Pole ${k + 1}/3 — park on the shoulder under the sparks and hold still`, inVehicle: truck, stop: true, hold: 3, color: '#9fd8ff' }),
          sparks, O.keepVehicleHealthAbove(truck, 10, 'LINE TRUCK'),
        ]),
        O.call((r) => { r.vars.fixedN = k + 1; r.toast(`LINE ${k + 1}/3 LIVE`, k < 2 ? 'Next pole north on the Ring' : ''); }),
      ];
      const thiefPos = () => (present(thief) ? thief.position : null);
      const spawnThieves = (r: Run) => {
        const a = ring[Math.max(0, tp.i - 4)], p = ring[tp.i], yaw = Math.atan2(a[0] - p[0], a[2] - p[2]);
        thief = r.actors.spawnCar('delivery-flat', { x: tp.spot.x, z: tp.spot.z, y: tp.y + 0.2, yaw }, { parked: true, color: 0x3a3d42, health: 45 });
        thieves.length = 0;
        for (const s of [-1, 1]) thieves.push(r.actors.spawnGunman(tp.x + s * 1.6, tp.z + 1.2, { hostile: false, tint: 0x3a3226 }));
      };
      return [
        O.call(seat),
        O.call((r) => { r.vars.fixedN = 0; r.say('Truck\'s on the shoulder by the gate, pointing north. First pole is just up the Ring, far side.'); }),
        ...fix(0), ...fix(1),
        O.checkpoint('Two lines live', (r) => { r.vars.truck = r.game.player.vehicle; }),
        ...fix(2),
        O.call((r) => { spawnThieves(r); r.say('Hold up — somebody\'s on the next pole with bolt cutters. Copper thieves!'); }),
        O.checkpoint('Copper thieves', (r) => { r.vars.truck = r.game.player.vehicle; spawnThieves(r); }),
        O.all([
          O.custom('Copper thieves on the next pole west — get after them', () => { const t = thiefPos(); return !!t && t.distanceTo(g.player.position) < 75; }, { target: () => thiefPos() }),
          sparks,
        ]),
        O.call((r) => {
          for (const gm of thieves) r.actors.despawnGunman(gm); // they jump in
          thieves.length = 0;
          // a flatbed loaded with copper: slower than the empty line truck (Driver speed = cruise × (1 + 1.6 × aggression)
          // = 16.4 m/s ≈ 59 km/h), so a chase can be won
          const far = ring[Math.max(1, tp.i - 200)];
          follower = routeFollower(r, () => thief, { x: far[0], z: far[2] }, { cruise: 10, aggression: 0.4 });
          r.toast('THIEVES RUNNING', 'Ram the flatbed until it stops');
        }),
        O.all([
          O.custom('Ram the thieves\' flatbed until it stops', (_r, dt) => {
            if (!present(thief) || thief.destroyed || thief.health < 15) { if (present(thief)) { r.actors.stopDriving(thief); caught = { x: thief.position.x, z: thief.position.z }; } return true; }
            return follower!.tick(dt) ? 'The copper thieves got away' : false;
          }, { target: () => thiefPos(), meter: () => (present(thief) ? { v: Math.max(0, (thief.health - 15) / 30), label: 'FLATBED', danger: thief.health < 25 } : null) }),
          O.stayNear(() => thiefPos(), 260, { grace: 8, reason: 'The copper thieves got away', warn: 'CLOSE THE GAP' }),
          O.keepVehicleHealthAbove(truck, 10, 'LINE TRUCK'),
        ]),
        O.call((r) => r.toast('THEY BAILED', 'Winch the stolen wire off their flatbed')),
        O.goTo(() => caught, 9, { text: 'Pull up beside their flatbed and hold — winching the wire', inVehicle: truck, stop: true, hold: 2, color: '#ffb020' }),
        O.checkpoint('Wire recovered', (r) => { r.vars.truck = r.game.player.vehicle; }),
        O.all([
          O.goTo(YARD, 10, { text: 'Back to the Larkin Farm yard before the milk spoils', inVehicle: truck, stop: true, color: '#d9a25a' }),
          O.keepVehicleHealthAbove(truck, 10, 'LINE TRUCK'),
        ]),
        O.call((r) => {
          r.vars.score = r.t;
          if ((truck()?.health ?? 0) > 70) r.bonus('Company truck, barely scratched', 500);
          r.say('Lights are on, milk\'s cold, and I\'ve got a spool of copper nobody\'s claiming. Good night\'s work.');
        }),
      ];
    },
  };
}

export const LINE_TRIALS: MissionDef[] = [liveWire()];
