import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Clutter } from './Clutter';

const NEAR = 2, LONG = 0.7, _m = new THREE.Matrix4(), _s = new THREE.Vector3();
/**
 * Last look at every picture of the stream show, whichever camera makes it: when something right in front of the lens fills most of the
 * picture for longer than 0.7 s, the scene is over. Ten times a second: nine short rays through the picture (walls, cars, wrecks), and the
 * list of loose things that FilmCam has anyway (stalls and signs without a collider). Off: ?viewguard=0
 */
export class ViewGuard {
  private static readonly ON = !/[?&]viewguard=0/.test(location.search);
  private wait = 0; private bad = 0; private rest = 0;
  /** scenes it has ended, newest first, for the runtime log */
  readonly hits: string[] = [];
  private o = new THREE.Vector3(); private d = new THREE.Vector3(); private to = new THREE.Vector3(); private ray = new RAPIER.Ray(this.o, this.d);
  constructor(private game: Game, private clutter: Clutter) {}

  /** `r` real seconds; true = cut now */
  step(r: number, what: string, loose = true): boolean {
    if (!ViewGuard.ON || (this.rest -= r) > 0 || (this.wait -= r) > 0) return false;
    this.wait = 0.1; const full = this.full(loose); this.bad = full ? this.bad + 0.1 : 0;
    if (this.bad < LONG) return false;
    this.bad = 0; this.rest = 3; const p = this.game.gfx.camera.position;
    this.hits.unshift(`${what}: ${full} at ${p.x.toFixed(0)},${p.y.toFixed(1)},${p.z.toFixed(0)}`); if (this.hits.length > 12) this.hits.length = 12;
    return true;
  }
  clear() { this.bad = 0; }
  private full(loose: boolean): string {
    const cam = this.game.gfx.camera, e = cam.matrixWorld.elements, tv = Math.tan((cam.fov * Math.PI) / 360), th = tv * cam.aspect, me = this.game.player.body; let n = 0;
    cam.updateMatrixWorld(); this.o.copy(cam.position);
    for (const x of [-0.55, 0, 0.55]) for (const y of [-0.55, 0, 0.55]) {
      this.d.set(x * th, y * tv, -1).transformDirection(cam.matrixWorld);
      if (this.game.world.castRay(this.ray, NEAR, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, me)) n++; // `me`: the player stands where a spot is filmed from
    }
    if (n >= 7) return 'a wall or car at the lens';
    if (!loose) return ''; // a spot was proven by a picture: a lens at the edge of a tree crown sees through it, the list would call it covered
    this.to.set(this.o.x - e[8] * 10, this.o.y - e[9] * 10, this.o.z - e[10] * 10);
    return this.clutter.fills(this.o, this.to, cam.fov, cam.aspect, 0.65, NEAR + 0.5) ? this.clutter.hits[0] ?? 'a loose thing' : '';
  }
}

/** simple instanced figures (boxes and a ball) near a place: SpotFramer keeps its camera away from them. PeopleKit's and skinned people do not count */
export function boxPeople(game: Game, at: THREE.Vector3, far: number, own: readonly unknown[]): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  game.gfx.scene.traverseVisible((o) => {
    const m = o as THREE.InstancedMesh, g = m.geometry; if (!m.isInstancedMesh || out.length > 80 || own.includes(o)) return;
    const n = g.attributes.position?.count ?? 0; if (n < 60 || n > 700 || g.attributes.aAnim) return;
    if (!g.boundingBox) g.computeBoundingBox(); g.boundingBox!.getSize(_s);
    if (_s.y < 1.4 || _s.y > 2.3 || Math.max(_s.x, _s.z) > 1.1 || Math.max(_s.x, _s.z) < 0.35) return;
    for (let i = 0; i < m.count && out.length <= 80; i++) {
      m.getMatrixAt(i, _m); if (_m.elements[5] === 0) continue; const p = new THREE.Vector3().setFromMatrixPosition(_m.premultiply(m.matrixWorld));
      if (p.distanceToSquared(at) < far * far) out.push(p);
    }
  });
  return out;
}
