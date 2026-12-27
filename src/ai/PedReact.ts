import * as THREE from 'three';
import type { Vehicle } from '../entities/Vehicle';
import type { LookKind } from '../entities/CharacterModel';
import * as LY from '../world/Layout';
import type { Ped, PedState } from './PedTypes';
import { G, groundY } from './PedTypes';
import type { Pedestrians } from './Pedestrians';
import { P, HALF, EXT, RH, INNER, CS, SLAB, cornerIdx, clampB, rnd, angDiff, ringSnap, edgePoint } from './PedCommon';


/** Hit-scan, damage and panic / knock-down reactions (mixed into Pedestrians.prototype). */
export const reactMethods = {
  /** Ray vs ped capsules (alive-or-down). dir must be normalised. */
  hitscan(this: Pedestrians, origin: THREE.Vector3, dir: THREE.Vector3, maxDist: number): { ped: Ped; point: THREE.Vector3; dist: number } | null {
    let best: { ped: Ped; point: THREE.Vector3; dist: number } | null = null;
    for (const p of this.peds) {
      if (p.state === 'tumble') continue;
      const lying = p.state === 'down' || p.state === 'dead' || p.act === 'sunbathe';
      const r = lying ? 0.45 : 0.36;
      // capsule segment a..b
      const ax = p.position.x, az = p.position.z;
      const ay = p.position.y + (lying ? 0.25 : 0.36), by = p.position.y + (lying ? 0.3 : 1.4);
      // closest point between ray (o + t d) and segment (a + s (b-a)); segment is vertical => solve in closed form
      const wx = origin.x - ax, wy = origin.y - ay, wz = origin.z - az;
      const bx = 0, byv = by - ay, bz = 0;
      const A = dir.x * dir.x + dir.y * dir.y + dir.z * dir.z, B = dir.x * bx + dir.y * byv + dir.z * bz, C = byv * byv;
      const D = dir.x * wx + dir.y * wy + dir.z * wz, E = bx * wx + byv * wy + bz * wz;
      const den = A * C - B * B;
      let s = den > 1e-8 ? (A * E - B * D) / den : 0;
      s = Math.max(0, Math.min(1, s));
      let t = (B * s - D) / A;
      if (t < 0) t = 0;
      s = Math.max(0, Math.min(1, (E + B * t) / C));
      const cx = origin.x + dir.x * t - ax, cy = origin.y + dir.y * t - (ay + byv * s), cz = origin.z + dir.z * t - az;
      const d2 = cx * cx + cy * cy + cz * cz;
      if (d2 > r * r) continue;
      const dist = Math.max(0, t - Math.sqrt(r * r - d2));
      if (dist > maxDist || (best && dist >= best.dist)) continue;
      best = { ped: p, point: origin.clone().addScaledVector(dir, dist), dist };
    }
    return best;
  },

  /** Hurt a pedestrian. Lethal damage kills; otherwise knocks down (they get up and flee). */
  damage(this: Pedestrians, ped: Ped, amount: number, impulseDir: THREE.Vector3) {
    if (!ped.alive) return;
    ped.health -= amount;
    const killed = ped.health <= 0;
    const d = impulseDir.clone().setY(0);
    if (d.lengthSq() < 1e-6) d.set(Math.sin(ped.yaw), 0, Math.cos(ped.yaw)); else d.normalize();
    this.knock(ped, d.multiplyScalar(killed ? 4 : 2.5), killed, 2.5);
    const pos = ped.position.clone();
    this.game.bus.emit('pedHit', { position: pos, killed, byVehicle: false });
    if (!(this.game as any).damage?.innocent) this.game.bus.emit('crime', { kind: killed ? 'murder' : 'assault', heat: killed ? 40 : 15, position: pos.clone() });
  },

  // ------------------------------------------------------------------ reactions
  /** Panic every free ped within range of a bang. */
  scare(this: Pedestrians, at: THREE.Vector3, range: number, alt?: THREE.Vector3) {
    for (const p of this.peds) {
      if (p.state === 'tumble' || p.state === 'down' || p.state === 'dead' || p.state === 'getup') continue;
      let src = at;
      let d = p.position.distanceTo(at);
      if (alt) { const d2 = p.position.distanceTo(alt); if (d2 < d) { d = d2; src = alt; } }
      if (d > range) continue;
      this.panic(p, p.position.x - src.x, p.position.z - src.z, rnd(6, 10));
    }
  },

  panic(this: Pedestrians, p: Ped, dx: number, dz: number, time: number) {
    if (p.room >= 0) { this.interior.panicRoom(p); return; }
    p.hands = false; if (p.model.dancing) p.model.dance(0);
    if (p.act === 'sunbathe') { const lying = p.lay > 0.5; this.beh.interrupt(p); if (lying) { this.startGetUp(p); return; } }
    if (p.state === 'flee' && p.timer > 2) { p.timer = Math.max(p.timer, time * 0.7); return; }
    const wasFleeing = p.state === 'flee';
    this.beh.interrupt(p);
    this.beh.removePhone(p);
    const l = Math.hypot(dx, dz);
    if (l < 0.01) { dx = Math.random() - 0.5; dz = Math.random() - 0.5; }
    const a = Math.atan2(dx, dz) + rnd(-0.5, 0.5);
    p.fx = Math.sin(a); p.fz = Math.cos(a);
    p.timer = time;
    p.state = 'flee';
    p.mode = 'ring';
    if (!wasFleeing) this.crowd.scream(p);
  },

  startGetUp(this: Pedestrians, p: Ped) {
    p.state = 'getup'; p.alive = true;
    if (p.model.has('die')) { const sp = 2.2; p.timer = p.getupT = p.model.clipDuration('die') / sp; p.model.playReverse('die', 0.05, sp); }
    else { p.timer = p.getupT = 0.7; p.model.play('idle', 0.3); }
  },
  /** end of a sunbathing session: stand up calmly and wander off */
  wakeUp(this: Pedestrians, p: Ped) { if (p.lay < 0.5) { this.resume(p); return; } p.calm = true; p.lay = 1; this.startGetUp(p); },

  /** lie on the sand (die clip frozen at its last frame) */
  lieDown(this: Pedestrians, p: Ped, dur: number, yaw: number, sit = false) {
    this.beh.setAct(p, 'sunbathe', dur, null);
    p.yaw = yaw;
    // sitting variant: bench-sit clip with the model lowered onto the sand (see syncVisual)
    if (sit && p.model.has('sit')) { p.lay = 0; p.clip = 'sit'; p.hold = false; return; }
    p.lay = 1;
    const m = p.model;
    m.lodDist = 0;
    if (m.has('die')) { p.hold = true; m.play('die', 0, true); m.update(m.clipDuration('die') + 0.3); }
    else p.clip = 'sit';
  },

  knock(this: Pedestrians, p: Ped, vel: THREE.Vector3, killed: boolean, up: number) {
    this.beh.interrupt(p);
    this.beh.removeUmbrella(p);
    p.dodgeT = 0;
    p.state = 'tumble';
    p.vel.set(vel.x, up, vel.z);
    p.alive = !killed;
    p.health = killed ? 0 : p.health;
    p.timer = killed ? 20 : 4;
    const sp = Math.hypot(vel.x, vel.z);
    if (sp > 0.1) p.yaw = Math.atan2(vel.x, vel.z);
    p.flight = 0;
    const gy = groundY(p.position.x, p.position.z);
    p.flightT = Math.max(0.25, (p.vel.y + Math.sqrt(p.vel.y * p.vel.y + 2 * G * Math.max(0, p.position.y - gy))) / G);
    // flip count: none for a shove, one backflip when launched hard
    p.spinTotal = -Math.PI / 2 - (sp > 6 ? Math.PI * 2 : 0);
    p.lay = 0;
    p.model.play('fall', 0.08);
    p.model.object.rotation.order = 'YXZ';
  },

  carHit(this: Pedestrians, p: Ped, v: Vehicle) {
    const sp = Math.abs(v.speed), sgn = v.speed >= 0 ? 1 : -1;
    const f = v.forward();
    const vx = f.x * sgn, vz = f.z * sgn;
    const killed = sp > 9;
    const k = rnd(0.8, 1.05);
    const up = Math.min(8, 3 + sp * 0.13);
    this.knock(p, new THREE.Vector3(vx * sp * k + rnd(-1, 1), 0, vz * sp * k + rnd(-1, 1)), killed, up);
    const pos = p.position.clone();
    this.game.bus.emit('pedHit', { position: pos, killed, byVehicle: true });
    if (v.driver === 'player') {
      this.game.bus.emit('crime', { kind: 'hitPedestrian', heat: killed ? 60 : 25, position: pos.clone() });
      this.game.shake += 0.02;
    }
  },

  /** tiny separation steer so walkers don't overlap */
  separate(this: Pedestrians) {
    const a = this.peds;
    for (let i = 0; i < a.length; i++) {
      const pi = a[i];
      if (pi.state === 'tumble' || pi.state === 'down' || pi.state === 'dead' || pi.act === 'sit' || pi.act === 'sunbathe' || pi.room >= 0) continue;
      for (let j = i + 1; j < a.length; j++) {
        const pj = a[j];
        if (pj.state === 'tumble' || pj.state === 'down' || pj.state === 'dead' || pj.act === 'sit' || pj.act === 'sunbathe' || pj.room >= 0) continue;
        const dx = pj.position.x - pi.position.x, dz = pj.position.z - pi.position.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 0.64 || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), push = (0.8 - d) * 0.08;
        const nx = dx / d, nz = dz / d;
        pi.position.x -= nx * push; pi.position.z -= nz * push;
        pj.position.x += nx * push; pj.position.z += nz * push;
      }
    }
  },

};
export type ReactMethods = typeof reactMethods;
