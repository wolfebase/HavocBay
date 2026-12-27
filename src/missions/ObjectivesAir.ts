import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Plane } from '../entities/Plane';
import type { Boat } from '../entities/Boat';
import { SEA_Y } from '../entities/Boat';
import { agl, boatOk, chute, planeOk, planesSys, playerBoat, playerHeliCraft, playerPlane, playerPos, seatBoat } from './Craft';
import type { Objective, Run } from './types';

/** Air / sea objectives (merged into O by Objectives.ts). Points carry y (metres above sea level). */
export type V3 = { x: number; y: number; z: number };
/** a gate: optional per-gate radius */
export type Gate = V3 & { r?: number };
export type PlaneRef = () => Plane | null | undefined;
export type BoatRef = () => Boat | null | undefined;
type CraftKind = 'plane' | 'heli' | 'boat' | 'air' | 'car' | 'any';

const GOLD = '#ffd84a', DIM = '#7fd8ff';
const _a = new THREE.Vector3(), _b = new THREE.Vector3();

function inCraft(r: Run, k: CraftKind): boolean {
  const g = r.game;
  if (k === 'plane') return !!playerPlane(g);
  if (k === 'heli') return !!playerHeliCraft(g);
  if (k === 'boat') return !!playerBoat(g);
  if (k === 'air') return !!playerPlane(g) || !!playerHeliCraft(g);
  if (k === 'car') return !!g.player.vehicle;
  return true;
}
const craftHint: Record<CraftKind, string> = { plane: 'get back in the plane', heli: 'get back in the helicopter', boat: 'get back in the boat', air: 'get airborne', car: 'get back in the car', any: '' };
/** distance from point c to segment a-b */
function segDist(a: THREE.Vector3, b: THREE.Vector3, c: V3): number {
  _a.copy(b).sub(a);
  const l2 = _a.lengthSq();
  const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((c.x - a.x) * _a.x + (c.y - a.y) * _a.y + (c.z - a.z) * _a.z) / l2)) : 0;
  return Math.hypot(a.x + _a.x * t - c.x, a.y + _a.y * t - c.y, a.z + _a.z * t - c.z);
}

export const AIR = {
  /** Get in a specific plane (ref) or any plane of a type id / name. */
  /** adopt: accept the plane the player actually boarded (same type as ref) and hand it back, e.g. to r.vars.craft */
  enterPlane(ref: PlaneRef | string, text?: string, adopt?: (p: Plane) => void): Objective {
    let mk = -1, run: Run | null = null;
    const plane = (): Plane | null => {
      if (typeof ref === 'function') return ref() ?? null;
      const ps = run ? planesSys(run.game) : null;
      const pp = run?.game.player.position;
      let best: Plane | null = null, bd = 1e9;
      for (const p of (ps?.planes ?? []) as Plane[]) if ((p.def.id === ref || p.def.name === ref) && planeOk(p) && pp) { const d = p.position.distanceTo(pp); if (d < bd) { bd = d; best = p; } }
      return best;
    };
    return {
      text: () => text ?? `Get in the ${plane()?.def.name ?? ref}`,
      start(r) { run = r; mk = r.markers.add(0, 0, { kind: 'chevron', color: '#4ab0ff', radius: 3, follow: () => { const p = plane(); return p ? { x: p.position.x, y: p.position.y + 4, z: p.position.z } : null; } }); },
      update(r) {
        const p = plane(), f = playerPlane(r.game);
        if (adopt && f && typeof ref === 'function' && f !== p && (!p || f.def.id === p.def.id)) { adopt(f); return true; }
        if (typeof ref === 'function' && (!p || p.state !== 'parked')) return 'The aircraft was destroyed';
        return !!f && (typeof ref === 'function' ? f === p : f.def.id === ref || f.def.name === ref);
      },
      end(r) { r.markers.remove(mk); mk = -1; },
      target: () => plane()?.position ?? null,
    };
  },

  /** Board a boat (ref) or any boat (null). */
  /** adopt: accept whichever boat the player actually boarded and hand it back */
  enterBoat(ref: BoatRef | null, text?: string, adopt?: (b: Boat) => void): Objective {
    let mk = -1;
    return {
      text: () => text ?? `Board the ${ref?.()?.def.name ?? 'boat'}`,
      start(r) { mk = ref ? r.markers.add(0, 0, { kind: 'chevron', color: '#4ab0ff', follow: () => { const b = ref(); return b ? { x: b.position.x, y: b.position.y + 3, z: b.position.z } : null; } }) : -1; },
      update(r) {
        const b = ref?.(), a = playerBoat(r.game), g = r.game;
        if (adopt && a && a !== b && !(a as any).wreck) { adopt(a); return true; }
        if (ref && !boatOk(b)) return 'The boat was destroyed';
        // fallback for quay walls / pontoons where the craft prompt can't reach: F within 9 m boards
        if (b && !a && !(g as any).flying && b.position.distanceTo(g.player.position) < 9 && g.input.pressed('KeyF')) { g.input.consume('KeyF'); seatBoat(g, b); }
        return !!a && (!ref || a === b);
      },
      end(r) { r.markers.remove(mk); mk = -1; },
      target: () => ref?.()?.position ?? null,
    };
  },

  /** Pass through a chain of glowing gates in order (sky rings, or buoy gates on the water with craft 'boat'). */
  flyThroughRings(points: Gate[], radius: number, o: { text?: string; craft?: CraftKind; color?: string; bonusTime?: number; onRing?: (r: Run, i: number) => void } = {}): Objective {
    const mks: number[] = [];
    let i = 0, hint = '';
    const prev = new THREE.Vector3(), cur = new THREE.Vector3();
    let has = false;
    const craft = o.craft ?? 'air';
    return {
      text: () => `${o.text ?? 'Fly through the rings'}  (${i}/${points.length})${hint ? `  ·  ${hint}` : ''}`,
      start(r) {
        i = 0; has = false;
        points.forEach((p, k) => {
          const n = points[k + 1] ?? p, pr = points[k - 1] ?? p;
          const yaw = Math.atan2(n.x - pr.x, n.z - pr.z);
          mks.push(r.markers.add(p.x, p.z, { kind: 'ring', y: p.y, radius: p.r ?? radius, yaw, color: k === 0 ? o.color ?? GOLD : DIM }));
        });
      },
      update(r) {
        hint = inCraft(r, craft) ? '' : craftHint[craft];
        cur.copy(playerPos(r.game));
        if (!has) { prev.copy(cur); has = true; }
        if (!hint && i < points.length && segDist(prev, cur, points[i]) < (points[i].r ?? radius)) {
          r.markers.remove(mks[i]); mks[i] = -1;
          i++;
          if (i < points.length) r.markers.setColor(mks[i], o.color ?? GOLD);
          r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id });
          r.toast('', `GATE ${i} / ${points.length}`);
          o.onRing?.(r, i);
        }
        prev.copy(cur);
        return i >= points.length;
      },
      end(r) { for (const m of mks) r.markers.remove(m); mks.length = 0; },
      target: () => points[i] ?? null,
      meter: () => ({ v: i / points.length, label: 'GATES' }),
    };
  },

  boatGates(points: { x: number; z: number }[], radius = 10, text = 'Run the buoy gates', onRing?: (r: Run, i: number) => void): Objective {
    return AIR.flyThroughRings(points.map((p) => ({ x: p.x, y: SEA_Y + 0.6, z: p.z })), radius, { text, craft: 'boat', color: '#ff8a2e', onRing });
  },

  /** Touch down inside the zone below maxKmh and roll to a near stop. */
  /** zone: circle of radius r, or with w a runway strip (|dx| < w, |dz| < r) */
  landPlane(zone: { x: number; z: number; r: number; w?: number; axis?: 'x' | 'z' }, maxKmh: number, o: { text?: string; plane?: PlaneRef } = {}): Objective {
    let mk = -1, held = 0, hint = '', run: Run | null = null;
    return {
      text: () => `${o.text ?? 'Land the plane'}${hint ? `  ·  ${hint}` : ''}`,
      start(r) { run = r; mk = r.markers.add(zone.x, zone.z, { color: '#9dff8a', height: 40, radius: Math.min(zone.r, 14) }); },
      update(r, dt) {
        const want = o.plane?.(), f = playerPlane(r.game);
        if (want && !planeOk(want)) return 'The aircraft was destroyed';
        hint = '';
        if (!f || (want && f !== want)) { hint = 'get back in the plane'; held = 0; return false; }
        const ax = Math.abs(f.position.x - zone.x), az = Math.abs(f.position.z - zone.z);
        const dx = zone.axis === 'x' ? az : ax, dz = zone.axis === 'x' ? ax : az; // strip along x: swap
        if (zone.w ? dx > zone.w || dz > zone.r : Math.hypot(dx, dz) > zone.r) { hint = f.grounded ? 'that is not the runway' : ''; held = 0; return false; }
        if (!f.grounded) { hint = 'touch down'; held = 0; return false; }
        const kmh = f.speed * 3.6;
        if (kmh > maxKmh) { hint = `slow below ${maxKmh} km/h (${Math.round(kmh)})`; held = 0; return false; }
        held += dt;
        return held > 0.6;
      },
      end(r) { r.markers.remove(mk); mk = -1; },
      target: () => ({ x: zone.x, y: 0, z: zone.z }),
      meter: () => { const f = run ? playerPlane(run.game) : null; return f ? { v: Math.max(0, 1 - f.speed * 3.6 / 250), label: `SPEED ${Math.round(f.speed * 3.6)} KM/H`, danger: f.speed * 3.6 > maxKmh } : null; },
    };
  },

  /** Bail out / jump and parachute onto a target (rooftop pad etc). */
  parachuteLand(target: V3, radius: number, text = 'Parachute onto the landing zone'): Objective {
    let mk = -1, was = false, hint = '', dist = 0, air = false;
    return {
      text: () => `${text}${hint ? `  ·  ${hint}` : ''}`,
      start(r) { mk = r.markers.add(target.x, target.z, { color: '#ffd84a', height: 60, radius: Math.max(2.5, radius * 0.7), y: target.y + 0.1 }); },
      update(r) {
        const g = r.game, st = chute(g)?.state ?? 'none', p = g.player.position;
        dist = Math.hypot(p.x - target.x, p.z - target.z);
        if (st === 'free' || st === 'chute') { was = true; hint = st === 'free' ? 'SPACE — open the chute' : `${Math.round(dist)} m to target`; return false; }
        if (playerPlane(g) || playerHeliCraft(g)) { air = true; hint = 'fly over it and bail out (F)'; return false; }
        if (!was) { hint = 'get up high and jump'; return air && g.player.grounded ? 'You bailed out too low to open the chute' : false; }
        if (!g.player.grounded) return false;
        if (dist < radius && Math.abs(p.y - target.y) < 4) return true;
        return `Missed the landing zone by ${Math.max(1, Math.round(dist - radius))} m`;
      },
      end(r) { r.markers.remove(mk); mk = -1; },
      target: () => target,
      meter: () => (was ? { v: Math.max(0, 1 - dist / 200), label: `${Math.round(dist)} M FROM TARGET`, danger: dist > radius } : null),
    };
  },

  /** Background: stay below m metres above ground while flying. */
  keepAltitudeBelow(m: number, o: { grace?: number; reason?: string } = {}): Objective {
    let out = 0, h = 0;
    return {
      bg: true,
      text: () => (out > 0 ? `TOO HIGH — get under ${m} m` : ''),
      update(r, dt) {
        const pos = playerPos(r.game);
        h = agl(r.game, pos.x, pos.y, pos.z);
        out = inCraft(r, 'air') && h > m ? out + dt : 0;
        return out > (o.grace ?? 3) ? o.reason ?? 'You flew too high' : false;
      },
      meter: () => (out > 0 ? { v: 1 - out / (o.grace ?? 3), label: `ALT ${Math.round(h)} M — DESCEND`, danger: true } : null),
    };
  },

  /** Background: stay above m metres while airborne (ignored on the ground). */
  keepAltitudeAbove(m: number, o: { grace?: number; reason?: string } = {}): Objective {
    let out = 0, h = 0;
    return {
      bg: true,
      text: () => (out > 0 ? `TOO LOW — climb above ${m} m` : ''),
      update(r, dt) {
        const g = r.game, f = playerPlane(g), pos = playerPos(g);
        h = agl(g, pos.x, pos.y, pos.z);
        out = inCraft(r, 'air') && !(f && f.grounded) && h < m ? out + dt : 0;
        return out > (o.grace ?? 3) ? o.reason ?? 'You flew too low' : false;
      },
      meter: () => (out > 0 ? { v: 1 - out / (o.grace ?? 3), label: `ALT ${Math.round(h)} M — CLIMB`, danger: true } : null),
    };
  },

  /** Background: the plane / boat must survive. */
  keepCraftAlive(ref: () => Plane | Boat | null | undefined, label = 'AIRCRAFT'): Objective {
    return {
      bg: true,
      text: '',
      update() {
        const c = ref() as any;
        if (!c) return false;
        const dead = 'wreck' in c ? c.wreck : c.state !== 'parked';
        return dead || c.health <= 0 ? `The ${c.def?.name ?? 'craft'} was destroyed` : false;
      },
      meter: () => { const c = ref() as any; return c ? { v: Math.max(0, c.health / (c.maxHealth ?? 100)), label, danger: c.health < 35 } : null; },
    };
  },

  /** Destroy vehicles from the ground or the air: tall red beams follow each target so they read from 500 m up. */
  destroyTargets(refs: (() => any)[], text: string, o: { escape?: { x: number; z: number; r: number; reason: string } } = {}): Objective {
    const mks: number[] = [];
    let run: Run | null = null;
    const alive = (v: any) => !!v && !v.disposed && !v.destroyed && v.health > 0;
    const left = () => refs.filter((f) => alive(f()));
    const maxHp = new Map<any, number>();
    return {
      text: () => `${text}  (${refs.length - left().length}/${refs.length})`,
      start(r) {
        run = r;
        for (const f of refs) mks.push(r.markers.add(0, 0, { color: '#ff3030', height: 90, radius: 2.6, follow: () => { const v = f(); return alive(v) ? { x: v.position.x, y: v.position.y, z: v.position.z } : { x: 0, y: -500, z: 0 }; } }));
      },
      update(r) {
        let n = 0;
        for (const f of refs) {
          const v = f();
          if (!alive(v)) continue;
          n++;
          if (!r.game.vehicles.includes(v)) return 'The target got away';
          if (o.escape && Math.hypot(v.position.x - o.escape.x, v.position.z - o.escape.z) < o.escape.r) return o.escape.reason;
          r.game.frameBlips.push({ x: v.position.x, z: v.position.z, color: '#ff3030' });
        }
        return n === 0;
      },
      end(r) { for (const m of mks) r.markers.remove(m); mks.length = 0; },
      target() {
        if (!run) return null;
        const pp = playerPos(run.game);
        let best: any = null, bd = 1e9;
        for (const f of refs) { const v = f(); if (alive(v)) { const d = v.position.distanceToSquared(pp); if (d < bd) { bd = d; best = v; } } }
        return best ? { x: best.position.x, y: best.position.y, z: best.position.z } : null;
      },
      meter: () => {
        let hp = 0;
        for (const f of refs) { const v = f(); if (alive(v)) { if (!maxHp.has(v)) maxHp.set(v, Math.max(1, v.health)); hp += v.health / maxHp.get(v)!; } }
        return { v: hp / Math.max(1, refs.length), label: `TARGET ARMOUR ${Math.round(hp / Math.max(1, refs.length) * 100)}%` };
      },
    };
  },

  /** Drop crates (G) from the aircraft onto zones (points may move, e.g. boats). Each zone needs one crate inside r. */
  dropCargo(zones: { at: () => V3 | null; r: number; name: string }[], text = 'Drop the crates (G) on the targets', key = 'KeyG'): Objective {
    const done = zones.map(() => false);
    const mks: number[] = [];
    const crates: { mesh: THREE.Mesh; v: THREE.Vector3; life: number; landed: boolean }[] = [];
    let geo: THREE.BoxGeometry | null = null, mat: THREE.MeshStandardMaterial | null = null, cd = 0;
    const n = () => done.filter(Boolean).length;
    let run: Run | null = null;
    return {
      text: () => `${text}  (${n()}/${zones.length})`,
      start(r) {
        run = r;
        geo = new THREE.BoxGeometry(1.4, 1.1, 1.4); mat = new THREE.MeshStandardMaterial({ color: 0x8a5a2a, roughness: 0.8, emissive: 0x331800 });
        zones.forEach((z, i) => mks.push(r.markers.add(0, 0, { color: '#ff8a2e', height: 70, radius: Math.min(9, z.r * 0.6), follow: () => { const p = done[i] ? null : z.at(); return p ? { x: p.x, y: p.y + 0.1, z: p.z } : { x: 0, y: -500, z: 0 }; } })));
      },
      update(r, dt) {
        const g = r.game, f = playerPlane(g) ?? playerHeliCraft(g);
        cd -= dt;
        if (f && g.input.pressed(key) && cd <= 0) {
          cd = 0.6;
          const lv = f.body.linvel();
          const mesh = new THREE.Mesh(geo!, mat!);
          mesh.position.set(f.position.x, f.position.y - 2, f.position.z);
          mesh.userData.noLod = true; mesh.castShadow = true;
          g.gfx.scene.add(mesh);
          crates.push({ mesh, v: new THREE.Vector3(lv.x, lv.y, lv.z), life: 14, landed: false });
          r.toast('', 'CRATE AWAY');
        }
        for (let k = crates.length - 1; k >= 0; k--) {
          const c = crates[k];
          c.life -= dt;
          if (!c.landed) {
            c.v.y -= 22 * dt; c.v.multiplyScalar(1 - 0.12 * dt);
            const step = c.v.length() * dt;
            _b.copy(c.v).normalize();
            const hit = g.world.castRay(new RAPIER.Ray(c.mesh.position, _b), step + 0.6, true, undefined, undefined, undefined, (f as any)?.body);
            const water = c.mesh.position.y <= SEA_Y + 0.4 && g.city.isWater(c.mesh.position.x, c.mesh.position.z);
            if (hit || water) {
              if (hit) c.mesh.position.addScaledVector(_b, hit.timeOfImpact);
              c.landed = true; c.life = Math.min(c.life, 8);
              (g as any).fx?.emit?.(water ? 'waterSplash' : 'debris', c.mesh.position.clone(), {});
              let ok = false;
              zones.forEach((z, i) => {
                const p = z.at();
                if (done[i] || !p) return;
                if (Math.hypot(c.mesh.position.x - p.x, c.mesh.position.z - p.z) < z.r && Math.abs(c.mesh.position.y - p.y) < 8) { done[i] = true; ok = true; r.toast('DELIVERED', `${z.name}  ·  ${n()} / ${zones.length}`); g.bus.emit('mission', { kind: 'checkpoint', id: r.def.id }); }
              });
              if (!ok) r.toast('', 'missed — come around again');
            } else c.mesh.position.addScaledVector(c.v, dt);
            c.mesh.rotation.x += dt * 2; c.mesh.rotation.z += dt * 1.3;
          }
          if (c.life <= 0) { g.gfx.scene.remove(c.mesh); crates.splice(k, 1); }
        }
        return n() === zones.length;
      },
      end(r) {
        for (const m of mks) r.markers.remove(m);
        for (const c of crates) r.game.gfx.scene.remove(c.mesh);
        crates.length = 0; geo?.dispose(); mat?.dispose();
      },
      target: () => { const k = done.findIndex((d) => !d); const p = k >= 0 ? zones[k].at() : null; return p ?? null; },
      meter: () => {
        const k = done.findIndex((d) => !d), p = k >= 0 ? zones[k].at() : null, g = run?.game;
        if (!p || !g) return { v: n() / zones.length, label: 'DELIVERED' };
        const pos = playerPos(g);
        return { v: n() / zones.length, label: `${zones[k].name.toUpperCase()} · ${Math.round(Math.hypot(pos.x - p.x, pos.z - p.z))} M` };
      },
    };
  },
};
