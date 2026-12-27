import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { DemoDrive } from './DemoDrive';
import type { Scene } from './Rundown';
import type { Shot } from './FilmCam';

const ESCAPE: Shot[] = ['front', 'low', 'side']; // near and low: from high above the car looks like a toy
/**
 * A small story with one title: a man walks up to a car at the kerb and gets in (1), the police are behind the same car (2: the chase of
 * StreamShow, with its crash and its boxing-in), and it gets away alone (3). About 60-70 s.
 */
export class ShowStory {
  part: 0 | 1 | 2 | 3 = 0;
  private lane = { x: 0, y: 0, z: 0, yaw: 0, clear: 0 }; private o = new THREE.Vector3();
  constructor(private game: Game, private show: any) {}
  private get g(): any { return this.game as any; }

  begin(sc: Scene, demo: DemoDrive) {
    const g = this.g, D = demo as any; this.part = 0;
    demo.stage('chase', sc.district);
    const v = g.player.vehicle as Vehicle | null, dr = demo.driver as any;
    if (!v || v !== demo.car || !dr || dr.rural || dr.offroad) throw new Error('no street for the story');
    this.police(demo);
    const yaw = v.yaw, fx = Math.sin(yaw), fz = Math.cos(yaw), b = v.body.translation(), L = this.lane; L.x = b.x; L.y = b.y; L.z = b.z; L.yaw = yaw;
    // from the lane to the kerb, if it is free there
    const off = D.clearAhead(b.x - fx * 5, 0.6, b.z - fz * 5, fx, 0, fz, 4.2, 11) > 10.5 ? 4.2 : 0, x = b.x - fz * off, z = b.z + fx * off;
    D.put(v, x, b.y, z, yaw, 0); v.position.set(x, b.y, z);
    this.show.reel.leaveCar(); g.autopilot.paused = true; v.input = { throttle: 0, steer: 0, handbrake: true };
    const side = 8.6 - off, door = v.spec.hx + 0.8; // the pavement is on the right; its middle 10.8 m from the middle of the street
    this.show.film.begin(this.show.extra.startWalk({ ...sc, eye: [x - fx * 12 - fz * side, 0, z - fz * 12 + fx * side], to: [x + fx * 0.3 - fz * door, 0, z + fz * 0.3 + fx * door] }, true), ['walk', 'walkfront', 'walk']);
    this.show.extra.people.fill({ x: x - fx * 12 - fz * side, z: z - fz * 12 + fx * side, dx: fx, dz: fz }); // passers-by on this pavement
    this.part = 1;
  }
  /** one frame; true = it did everything itself, false = the chase goes on as usual. `r` real seconds */
  step(dt: number, r: number, keys: string[], demo: DemoDrive): boolean {
    const s = this.show, v = demo.car, g = this.g;
    if (this.part === 1) {
      if (!v || v.destroyed) { s.over('the car is gone'); return true; }
      v.input.throttle = 0; v.input.handbrake = true;
      const why = s.extra.walk(r, keys), near = Math.hypot(g.player.position.x - v.position.x, g.player.position.z - v.position.z) < 3.2;
      if (near || why === 'there') this.drive(v, demo); else if (why || s.at > 15) s.over(why || 'never reached the car');
      return true;
    }
    if (this.part === 3) {
      if (!v || v.destroyed || g.player.vehicle !== v) { s.over('lost the car'); return true; }
      demo.update(dt); if (s.at > 9 || s.trouble) s.over('');
      return true;
    }
    return false;
  }
  /** he is in: cut to the same car at speed, the police behind it */
  private drive(v: Vehicle, demo: DemoDrive) {
    const g = this.g, D = demo as any, L = this.lane, s = this.show; s.extra.clear();
    g.player.enter(v); g.bus.emit('playerEnterVehicle', { vehicle: v });
    for (const o of [...g.vehicles] as Vehicle[]) { const dx = o.position.x - L.x, dz = o.position.z - L.z, al = dx * Math.sin(L.yaw) + dz * Math.cos(L.yaw); if (o !== v && al > -30 && al < 40 && Math.abs(dx * Math.cos(L.yaw) - dz * Math.sin(L.yaw)) < 6.5) D.drop(o); }
    D.put(v, L.x, L.y, L.z, L.yaw, 14); v.position.set(L.x, L.y, L.z); v.input = { throttle: 1, steer: 0, handbrake: false };
    D.company(L, demo.driver, 'chase');
    D.stillT = D.flipT = D.wallT = D.slowT = D.crawlT = D.darkT = 0; D.ax = D.lx = L.x; D.az = D.lz = L.z; D.limit = Infinity; D.trail.length = 0;
    demo.onTrouble = (w) => { if (!/wall|dark/.test(w)) s.trouble = w; };
    g.autopilot.paused = false; this.part = 2; s.at = 0; s.sound(0.14); s.note('story: the chase');
    s.film.onCut = () => demo.regroup(); s.film.begin(v, s.scene.shots, demo.cast);
  }
  /** the police have lost it */
  escape(demo: DemoDrive) {
    const s = this.show; this.part = 3; s.at = 0; s.note('story: the escape'); this.g.boxIn?.stop?.(); this.g.roadblocks?.clearStaged?.();
    this.police(demo); s.film.onCut = null; s.film.begin(demo.car, ESCAPE); s.sound(0.1);
  }
  private police(demo: DemoDrive) { const D = demo as any; for (const c of [...demo.cast]) { D.drop(c); const i = D.extras.indexOf(c); if (i >= 0) D.extras.splice(i, 1); } demo.cast = []; }
}
