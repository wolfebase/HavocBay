import { pierOnLine } from './MedianPiers';
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { POLICE_V2 } from './FireDirector';
import { inView, roadWarning } from './PoliceTactics';
import { BoxIn } from './BoxIn';

interface Block {
  cars: Vehicle[]; objs: THREE.Object3D[];
  axis: 'x' | 'z'; dir: 1 | -1; cx: number; cz: number; along: number;
  strip: { along: number; cross: number } | null;
  age: number; passed: boolean; manned?: boolean; staged?: boolean;
}

const coneGeo = new THREE.ConeGeometry(0.28, 0.75, 8).translate(0, 0.375, 0);
const coneMat = mats.std({ color: 0xff6a1a, roughness: 0.7 });
const flareGeo = new THREE.SphereGeometry(0.12, 6, 4);
const flareMat = mats.basic({ color: 0xff2a2a });
const stripGeo = new THREE.BoxGeometry(9, 0.06, 0.55);
const stripMat = mats.std({ color: 0x2a2d31, roughness: 0.5, metalness: 0.6 });
const toothGeo = new THREE.BoxGeometry(9, 0.05, 0.08);
const toothMat = mats.std({ color: 0xc9ced4, roughness: 0.3, metalness: 0.9 });

/**
 * Police roadblocks ahead of a fleeing player (wanted >= 3): two angled police cars across the player's side of the
 * road (a gap is left at one side), cones + flares. Wanted >= 4 also lays a spike strip ~14 m before the cars: cars
 * that cross it get `tiresPopped = true` for the rest of their life (low grip, drag, weaker engine, rim sparks).
 * Blocks are cleaned up once passed / far / wanted cleared. Minimap blips are pushed to game.frameBlips.
 */
export class Roadblocks implements System {
  blocks: Block[] = [];
  popped = new Set<Vehicle>();
  private cd = 6;
  private sparkT = new Map<Vehicle, number>();

  private box: BoxIn;

  constructor(private game: Game) {
    (game as any).roadblocks = this;
    this.box = new BoxIn(game);
  }

  private level() { return ((this.game as any).wanted?.level ?? 0) as number; }

  /**
   * A roadblock for a filmed chase: `dist` metres ahead of `lead` on the city grid, no wanted level needed. The lane the lead car drives in
   * (2.2 m right of the centre) stays open, so it threads the gap between the two cars. Cleans itself up once passed or after 45 s;
   * clearStaged() takes it away at once. False = no room here (off the grid, water, a crossing, cars in the way): try again a moment later.
   */
  stage(lead: Vehicle, dist = 95): boolean {
    const n = this.blocks.length;
    if (!this.blocks.some((b) => b.staged)) this.spawn(lead, dist);
    return this.blocks.length > n;
  }

  clearStaged() { for (let i = this.blocks.length - 1; i >= 0; i--) if (this.blocks[i].staged) { this.remove(this.blocks[i]); this.blocks.splice(i, 1); } }

  private spawn(lead?: Vehicle, dist = 0) {
    const g = this.game, pv = lead ?? g.player.vehicle;
    if (!pv) return;
    const f = pv.forward(), P = City.PITCH, E = City.EXTENT;
    const axis: 'x' | 'z' = Math.abs(f.z) >= Math.abs(f.x) ? 'z' : 'x';
    const dir: 1 | -1 = (axis === 'z' ? f.z : f.x) >= 0 ? 1 : -1;
    const pp = pv.position;
    const cross = axis === 'z' ? pp.x : pp.z, al = axis === 'z' ? pp.z : pp.x;
    const line = City.snapRoad(cross);
    if (Math.abs(cross - line) > 10) return; // not on a road
    let t = al + dir * (POLICE_V2 ? 165 + Math.random() * 130 : 150 + Math.random() * 70);
    if (lead) { t = al + dir * dist; const fr = ((t / P) % 1 + 1) % 1; if (fr < 0.25 || fr > 0.75) return; } // anywhere between two crossings
    else t = (Math.floor(t / P) + 0.5) * P; // mid-block
    if (pierOnLine(axis, line, t, 1, 4, 4)) { // a monorail pier stands mid-block: set up between two of them
      const o = [12, -12, 8, -8].find((d) => !pierOnLine(axis, line, t + dir * d, 1, 4, 4));
      if (o === undefined) return; t += dir * o;
    }
    if (Math.abs(t) > E - 25 || (!lead && (t - al) * dir < 120)) return;
    const cx = axis === 'z' ? line : t, cz = axis === 'z' ? t : line;
    if (g.city.isWater(cx, cz)) return;
    if (POLICE_V2 && !lead && inView(g, cx, 0.3, cz, 210)) return; // set up out of sight or far down the road (tried again in a moment)
    if (g.vehicles.some((v) => Math.hypot(v.position.x - cx, v.position.z - cz) < 9)) return;
    const Fx = axis === 'z' ? 0 : dir, Fz = axis === 'z' ? dir : 0, Rx = -Fz, Rz = Fx;
    const yaw0 = Math.atan2(Fx, Fz);
    const kerbGap = Math.random() < 0.5, s = kerbGap ? -2.2 : 0;
    const lats = lead ? [-3.8, 7.6] : [s + 2.3, s + 6.6];
    const blk: Block = { cars: [], objs: [], axis, dir, cx, cz, along: t, strip: null, age: 0, passed: false, staged: !!lead };
    lats.forEach((lat, i) => {
      const pos = new THREE.Vector3(cx + Rx * lat, 0.9, cz + Rz * lat);
      const car = g.spawnVehicle('police', pos, yaw0 + (i === 0 ? 1.05 : -1.05));
      car.driver = 'ai'; car.siren = true; car.input.handbrake = true;
      blk.cars.push(car);
    });
    // cones + flares around the cars
    const add = (o: THREE.Object3D) => { g.gfx.scene.add(o); blk.objs.push(o); };
    for (let i = 0; i < 7; i++) {
      const lat = lead ? (i < 4 ? -6.4 + i * 1.6 : 5.6 + (i - 4) * 1.5) : s + 0.6 + i * 1.5, back = 5.5 + (i % 2) * 1.2;
      const c = new THREE.Mesh(coneGeo, coneMat);
      c.position.set(cx + Rx * lat - Fx * back, 0.02, cz + Rz * lat - Fz * back);
      add(c);
    }
    for (let i = 0; i < 4; i++) {
      const fl = new THREE.Mesh(flareGeo, flareMat), lat = lead ? [-5, -2, 5.4, 7.6][i] : s + 1.5 + i * 1.8;
      fl.position.set(cx + Rx * lat - Fx * 8, 0.1, cz + Rz * lat - Fz * 8);
      add(fl);
    }
    // spike strip at 4+ stars: 14 m before the cars, across the player's side of the road
    if (!lead && this.level() >= 4) {
      const sa = t - dir * 14, lat = 4.5;
      const sx = axis === 'z' ? line - dir * lat : sa, sz = axis === 'z' ? sa : line + dir * lat;
      const strip = new THREE.Mesh(stripGeo, stripMat);
      strip.position.set(sx, 0.2, sz);
      if (axis === 'z') strip.rotation.y = Math.PI / 2;
      const teeth = new THREE.Mesh(toothGeo, toothMat); teeth.position.y = 0.06; strip.add(teeth);
      add(strip);
      blk.strip = { along: sa, cross: axis === 'z' ? sx : sz };
    }
    this.blocks.push(blk);
    if (lead) return;
    roadWarning(g, 'ROADBLOCK AHEAD', blk.strip ? 'spike strip on the road' : 'find a gap');
  }

  private remove(b: Block) {
    const g = this.game;
    for (const c of b.cars) if (g.vehicles.includes(c) && !c.destroyed) g.removeVehicle(c);
    for (const o of b.objs) o.removeFromParent();
  }

  /** Burst the tyres of `v`: low grip, drag, weaker engine, for the rest of its life. */
  pop(v: Vehicle) {
    if ((v as any).tiresPopped) return;
    (v as any).tiresPopped = true;
    this.popped.add(v);
    const ctrl: any = v.ctrl, orig = ctrl.setWheelFrictionSlip.bind(ctrl);
    ctrl.setWheelFrictionSlip = (i: number, f: number) => orig(i, f * 0.34); // Vehicle re-sets friction every step; scale it each time
    const fu = v.fixedUpdate.bind(v);
    v.fixedUpdate = (dt: number) => {
      fu(dt);
      if (v.destroyed) return;
      const lv = v.body.linvel(), sp = Math.hypot(lv.x, lv.z), k = Math.min(1, sp / 14) * v.spec.mass * 2.4;
      if (sp > 0.5) v.body.addForce({ x: -(lv.x / sp) * k, y: 0, z: -(lv.z / sp) * k }, true);
    };
    (v as any).powerScale = 0.6;
    this.game.bus.emit('tiresPopped', { vehicle: v });
    if (v.driver === 'player') this.game.bus.emit('toast', { big: 'TYRES SHREDDED', small: 'you are riding on rims' });
  }

  fixedUpdate(dt: number) {
    const g = this.game;
    this.box.fixedUpdate(dt);
    for (const b of this.blocks) for (const c of b.cars) if (!c.destroyed) { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; }
    for (const b of this.blocks) {
      if (!b.strip) continue;
      const z = b.axis === 'z';
      for (const v of g.vehicles) {
        if (v.destroyed || (v as any).tiresPopped) continue;
        const p = v.position, a = z ? p.z : p.x, c = z ? p.x : p.z;
        if (Math.abs(a - b.strip.along) < 1.3 && Math.abs(c - b.strip.cross) < 4.7 && p.y < 2) this.pop(v);
      }
    }
  }

  update(dt: number) {
    const g = this.game, lvl = this.level(), pv = g.player.vehicle, pp = g.player.position;
    this.cd -= dt;
    if (lvl >= 3 && pv && Math.abs(pv.speed) > 8 && this.cd <= 0 && this.blocks.length < (lvl >= 4 ? 2 : 1)) { const n = this.blocks.length; this.spawn(); this.cd = POLICE_V2 && this.blocks.length === n ? 1.2 : 12 + Math.random() * 10; }
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const b = this.blocks[i];
      b.age += dt;
      const dist = Math.hypot(b.cx - pp.x, b.cz - pp.z);
      if (b.staged) { if (((b.axis === 'z' ? pp.z : pp.x) - b.along) * b.dir > 22) b.passed = true; if (b.age > 45 || dist > 330 || (b.passed && dist > 90)) { this.remove(b); this.blocks.splice(i, 1); } continue; }
      const rel = ((b.axis === 'z' ? pp.z : pp.x) - b.along) * b.dir;
      if (rel > 22) b.passed = true;
      // officers wait behind the cars and open up as the player comes in
      if (POLICE_V2 && !b.manned && !b.passed && dist < 75) { b.manned = true; for (const c of b.cars) if (!c.destroyed) (g as any).footCops?.deploy?.(c); }
      if ((b.passed && dist > 110) || dist > 330 || b.age > 160 || (lvl < 3 && dist > 110) || (lvl === 0 && b.age > 20 && dist > 60)) { this.remove(b); this.blocks.splice(i, 1); continue; }
      g.frameBlips.push({ x: b.cx, z: b.cz, color: Math.floor(g.time * 3) % 2 ? '#ff3344' : '#ff9a1f' });
      if (b.strip) g.frameBlips.push({ x: b.axis === 'z' ? b.strip.cross : b.strip.along, z: b.axis === 'z' ? b.strip.along : b.strip.cross, color: '#ffd23a' });
    }
    // rim sparks from burst tyres
    const fx = (g as any).fx;
    for (const v of this.popped) {
      if (!g.vehicles.includes(v)) { this.popped.delete(v); this.sparkT.delete(v); continue; }
      if (v.destroyed || Math.abs(v.speed) < 4) continue;
      const t = (this.sparkT.get(v) ?? 0) - dt;
      if (t > 0) { this.sparkT.set(v, t); continue; }
      this.sparkT.set(v, 0.07);
      if (!fx || v.position.distanceTo(pp) > 90) continue;
      const f = v.forward(), s = v.spec, p = v.position;
      const rx = -f.z, rz = f.x;
      for (const side of [-1, 1]) {
        const w = new THREE.Vector3(p.x + rx * s.wheelXR * side - f.x * s.wheelZr, p.y - 0.25, p.z + rz * s.wheelXR * side - f.z * s.wheelZr);
        fx.emit('sparks', w, { intensity: Math.min(1.2, Math.abs(v.speed) / 25), dir: f.clone().multiplyScalar(-1), vel: new THREE.Vector3(f.x, 0, f.z).multiplyScalar(v.speed) });
      }
    }
  }
}
