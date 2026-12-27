import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Ped } from '../ai/PedTypes';
import { City } from '../world/City';

const ON = !/[?&]busystreets=0/.test(location.search), SIDE = 10.8, LEN = 22, WANT = 18;
export interface Stretch { x: number; z: number; dx: number; dz: number }
/**
 * Life for the scenes on foot: a walk goes where people and cars are at this moment (Pedestrians, Traffic), and what is missing to a full
 * pavement is brought there behind the still. Those are people of the ordinary budget, taken from where nobody looks: no more figures than before.
 */
export class ShowPeople {
  private o = new THREE.Vector3(); private d = new THREE.Vector3(); private ray = new RAPIER.Ray(this.o, this.d); private used: string[] = [];
  private f = new THREE.Frustum(); private m = new THREE.Matrix4();
  constructor(private game: Game) {}
  private get peds(): { peds: Ped[]; beh: any; spawnAt(x: number, z: number, yaw: number, kind: any, setup: (p: Ped) => void): Ped | null } | undefined { return (this.game as any).pedestrians; }

  /** a straight piece of pavement in one of these districts, the liveliest with a free way */
  pick(keys: string[]): Stretch | null {
    if (!ON) return null;
    const P = City.PITCH, city = this.game.city, all: { s: Stretch; id: string; score: number }[] = [], peds = this.peds?.peds ?? [];
    for (let i = -4; i <= 4; i++) for (let k = -4; k < 4; k++) for (const zAx of [true, false]) for (const side of [-1, 1]) {
      const line = i * P, id = `${zAx ? 'x' : 'z'}${i},${k},${side}`; if ((!zAx && i === 0) || this.used.includes(id)) continue; // z = 0: the night market's box people
      const mid = (k + 0.5) * P, mx = zAx ? line + side * SIDE : mid, mz = zAx ? mid : line + side * SIDE;
      if (!keys.includes(city.districtAt(mx, mz).key)) continue;
      const dir = Math.random() < 0.5 ? 1 : -1, s: Stretch = { x: zAx ? mx : mid - dir * 24, z: zAx ? mid - dir * 24 : mz, dx: zAx ? 0 : dir, dz: zAx ? dir : 0 };
      let score = Math.random();
      for (const p of peds) if (p.alive && Math.abs(zAx ? p.position.x - mx : p.position.z - mz) < 5 && Math.abs(zAx ? p.position.z - mid : p.position.x - mid) < 45) score += 1;
      for (const v of this.game.vehicles) if (!v.destroyed && Math.abs(zAx ? v.position.x - line : v.position.z - line) < 9 && Math.abs(zAx ? v.position.z - mid : v.position.x - mid) < 60) score += 0.5;
      all.push({ s, id, score });
    }
    all.sort((a, b) => b.score - a.score);
    for (const strict of [true, false]) for (const c of all.slice(0, 120)) if (this.free(c.s, strict)) { this.used.unshift(c.id); this.used.length = Math.min(6, this.used.length); return c.s; }
    return null;
  }
  /** nothing solid on the way, and room for a camera before and behind */
  private free(s: Stretch, strict: boolean): boolean {
    const y = this.game.city.heightAt(s.x, s.z);
    if (strict) for (const al of [-4, 3, 10]) { // under an arcade or awning its pillars stand in every picture
      this.o.set(s.x + s.dx * al, y + 1.2, s.z + s.dz * al); this.d.set(0, 1, 0);
      if (this.game.world.castRay(this.ray, 7, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC)) return false;
    }
    for (const side of strict ? [-1.3, -0.7, 0, 0.7, 1.3] : [-0.7, 0, 0.7]) {
      this.o.set(s.x - s.dx * 5 - s.dz * side, y + 0.8, s.z - s.dz * 5 + s.dx * side); this.d.set(s.dx, 0, s.dz);
      if (this.game.world.castRay(this.ray, LEN + 6, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC)) return false;
    }
    return true;
  }
  /** behind the still: at least WANT people on this piece of pavement, some ahead and some behind the walker */
  fill(s: Stretch) {
    const P = this.peds; if (!ON || !P?.spawnAt) return; let have = 0;
    for (const p of P.peds) { const x = p.position.x - s.x, z = p.position.z - s.z, al = x * s.dx + z * s.dz; if (al > -20 && al < 40 && Math.abs(x * s.dz - z * s.dx) < 5) have++; }
    for (let i = have; i < WANT; i++) {
      const al = i % 2 ? -4 - Math.random() * 16 : 5 + Math.random() * 30, side = (Math.random() < 0.5 ? -1 : 1) * (0.9 + Math.random() * 0.7), x = s.x + s.dx * al - s.dz * side, z = s.z + s.dz * al + s.dx * side;
      try { P.spawnAt(x, z, 0, P.beh.lookFor(x, z), (p) => { P.beh.assign(p); if (Math.random() < 0.2) P.beh.addPhone?.(p); }); } catch (e) { console.warn('[show] people', e); break; }
    }
  }
  /** how many people and cars the camera sees within 60 m (what stands in front is not looked at) */
  inView(): { people: number; cars: number } {
    const cam = this.game.gfx.camera; this.f.setFromProjectionMatrix(this.m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)); let people = 0, cars = 0;
    for (const p of this.peds?.peds ?? []) if (p.alive && p.model.object.visible && this.o.copy(p.position).distanceToSquared(cam.position) < 3600 && this.f.containsPoint(this.o.setY(this.o.y + 1))) people++;
    for (const v of this.game.vehicles) if (v.position.distanceToSquared(cam.position) < 3600 && this.f.containsPoint(v.position)) cars++;
    return { people, cars };
  }
}
