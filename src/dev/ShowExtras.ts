import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Subject } from './FilmCam';
import type { Scene } from './Rundown';
import { ShowPeople } from './ShowPeople';
import { ShowRail } from './ShowRail';

/** More kinds of scenes for the stream show: a walk through a busy street, the start of a boat race (the monorail: ShowRail.ts). */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const fixed = (c: RAPIER.Collider) => { const b = c.parent(); return !b || b.isFixed(); };
interface Rival { b: any; side: number; along: number; man: CharacterModel | null; spray: number }

export class ShowExtras {
  private o = new THREE.Vector3(); private d = new THREE.Vector3(); private ray = new RAPIER.Ray(this.o, this.d);
  readonly people: ShowPeople; readonly rail: ShowRail;
  constructor(private game: Game) { this.people = new ShowPeople(game); this.rail = new ShowRail(game); }
  private get g(): any { return this.game as any; }

  // ------------------------------------------------------------------ on foot
  private to = new THREE.Vector3(); private yaw = 0; private stillT = 0; private was = new THREE.Vector3(); private look = 0; private side = 0;
  /** the player's own figure walks from `eye` to `to` (x, z on a pavement) */
  startWalk(sc: Scene, here = false): Subject { // `here`: this way and no other (a story)
    const g = this.g, p = this.game.player, me = this, key = (q: { 0: number; 2: number }) => this.game.city.districtAt(q[0], q[2]).key as string, k = key(sc.eye!);
    const way = here ? null : this.people.pick(k === 'neon' ? ['neon'] : ['downtown', 'midtown']);
    const [x, , z] = way ? [way.x, 0, way.z] : sc.eye!, [tx, , tz] = way ? [way.x + way.dx * 22, 0, way.z + way.dz * 22] : sc.to!, l = Math.hypot(tx - x, tz - z) || 1;
    this.to.set(tx, 0, tz); this.yaw = Math.atan2(this.to.x - x, this.to.z - z); this.stillT = this.look = this.side = 0;
    p.teleport(new THREE.Vector3(x, this.game.city.heightAt(x, z) + 0.3, z)); p.mesh.visible = true; p.stroll = 1.2 /* walking: from 1.5 on the figure jogs */; g.camYaw = this.yaw + Math.PI; g.autopilot.paused = true;
    p.position.set(x, this.game.city.heightAt(x, z), z); this.was.copy(p.position); // teleport moves the body only, the position follows a frame later
    if (!here) this.people.fill({ x, z, dx: (tx - x) / l, dz: (tz - z) / l }); // after the teleport: spawnAt takes the person farthest from the player
    return { position: p.position, get yaw() { return me.yaw; }, speed: 1.3, spec: { hx: 0.3, hy: 0.1, hz: 0.3 } };
  }
  private open(a: number): number {
    const p = this.game.player.position; this.o.set(p.x, p.y + 0.6, p.z); this.d.set(Math.sin(a), 0, Math.cos(a));
    return this.game.world.castRay(this.ray, 4, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, fixed)?.timeOfImpact ?? 4;
  }
  /** `r` real seconds; '' = goes on, else why it ends */
  walk(r: number, keys: string[]): string {
    const g = this.g, p = this.game.player.position;
    if (this.game.player.vehicle || g.dead) return 'no longer on foot';
    const dx = this.to.x - p.x, dz = this.to.z - p.z; if (dx * dx + dz * dz < 4) return 'there';
    if ((this.look -= r) <= 0) { // round stalls, lamps and benches
      this.look = 0.15; const a = Math.atan2(dx, dz); this.side = 0;
      if (this.open(a) < 2.6) { let best = 0; for (const s of [0.5, -0.5, 0.95, -0.95, 1.4, -1.4]) { const f = this.open(a + s) - Math.abs(s) * 0.6; if (f > best) { best = f; this.side = s; } } }
    }
    this.yaw += wrap(Math.atan2(dx, dz) + this.side - this.yaw) * Math.min(1, 5 * r);
    g.camYaw = this.yaw + Math.PI; keys.push('KeyW');
    if ((this.stillT += r) > 1.6) { if (this.was.distanceToSquared(p) < 1) return `stuck at ${p.x.toFixed(0)},${p.z.toFixed(0)}`; this.was.copy(p); this.stillT = 0; }
    return '';
  }

  // ------------------------------------------------------------------ boat race
  private rivals: Rival[] = []; private men: CharacterModel[] = []; private lead: any = null; private t = 0; private cam: [number, number] = [0, 1];
  /** three more boats behind `lead`, a little to the side of the camera; returns them for the film crew */
  startRace(lead: any, cam: [number, number]): any[] {
    this.lead = lead; this.t = 0; this.cam = cam; const g = this.g, Y = lead.yaw, q = lead.position;
    const free = (g.boats.boats as any[]).filter((b) => b !== lead && !b.driver && !b.wreck && !b.ferry && !b.ai && !b.def.jet && b.def.top > 16 && b.def.l < 9).slice(0, 3);
    this.rivals = free.map((b, i) => {
      const r: Rival = { b, side: [2.5, 8, 4][i], along: [-13, -10, -27][i] /* fits the shots 'wave' and 'wake' of FilmCam */, man: null, spray: i * 0.02 }, at = this.slot(r);
      b.body.setTranslation({ x: at.x, y: q.y, z: at.z }, true); b.body.setRotation({ x: 0, y: Math.sin(Y / 2), z: 0, w: Math.cos(Y / 2) }, true);
      b.body.setLinvel({ x: 0, y: 0, z: 0 }, true); b.body.setAngvel({ x: 0, y: 0, z: 0 }, true); b.position.set(at.x, q.y, at.z); b.yaw = Y; b.prevV?.set?.(0, 0, 0); b.moored = false;
      try { b.body.wakeUp(); g.gfx.diet?.release?.(b.root); b.root.visible = true; } catch { /* drawn anyway */ }
      try {
        const m = (this.men[i] ??= (() => { const f = i === 1, c = new CharacterModel(MODELS[f ? 'woman' : 'man']); c.applyLook(randomLook('casual', f)); return c; })());
        m.object.userData.noCull = true; b.vis.add(m.object); m.object.position.set(0, b.def.seatY, -b.hl * 0.1); m.object.rotation.set(0, 0, 0); m.object.visible = true; m.play('idle', 0); r.man = m;
      } catch (e) { console.warn('[show] helm', e); }
      return r;
    });
    return free;
  }
  private slot(r: Rival) {
    const Y = this.lead.yaw, fx = Math.sin(Y), fz = Math.cos(Y), s = fz * this.cam[0] - fx * this.cam[1] >= 0 ? 1 : -1, q = this.lead.position; // (fz, -fx) = to the left
    return this.o.set(q.x + fx * r.along + fz * s * r.side, 0, q.z + fz * r.along - fx * s * r.side);
  }
  get racing() { return this.rivals.length > 0; }
  /** right before the picture: everybody off the line together, then side by side with small gains and losses */
  race(dt: number) {
    const L = this.lead; if (!L || !this.rivals.length) return; this.t += dt;
    const pace = Math.min(16, 1.5 + Math.max(0, this.t - 0.8) * 5), fx = Math.sin(L.yaw), fz = Math.cos(L.yaw), l = L.body.linvel();
    if (!L.aground) L.body.setLinvel({ x: fx * pace, y: l.y, z: fz * pace }, true);
    this.rivals.forEach((r, i) => {
      const b = r.b; r.along += Math.sin(this.t * 0.7 + i * 2.1) * 1.3 * dt; r.man?.update(dt); if (b.fxT > 0.16) b.fxT = 0.16;
      if ((r.spray -= dt) <= 0 && pace > 5) { r.spray = 0.07; this.d.set(b.position.x - fx * (b.hl + 0.4), 0.1, b.position.z - fz * (b.hl + 0.4)); this.g.fx?.emit('waterSplash', this.d, { intensity: 1 }); } // nobody holds their throttle, so Boats gives them no plume
      const at = this.slot(r), p = b.position, v = b.body.linvel(), w = b.body.angvel(), c = THREE.MathUtils.clamp;
      b.body.setLinvel({ x: fx * pace + c((at.x - p.x) * 1.2, -4, 4), y: v.y, z: fz * pace + c((at.z - p.z) * 1.2, -4, 4) }, true);
      b.body.setAngvel({ x: w.x, y: c(wrap(L.yaw - b.yaw) * 3, -1.5, 1.5), z: w.z }, true);
    });
  }
  /** behind the still, whatever it was */
  clear() {
    for (const r of this.rivals) { r.man?.object.removeFromParent(); try { r.b.reset(); r.b.moored = true; } catch (e) { console.warn('[show] boat', e); } }
    this.game.player.stroll = 0; this.rivals.length = 0; this.lead = null; this.rail.clear();
  }
}
