import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { buildAirliner, type AirlinerModel } from '../entities/PlaneModels';
import { LoopSound } from '../entities/Plane';
import { RUNWAY } from '../world/Layout';

const GEAR_H = 4.1;          // wheel bottom below the airliner origin
const SLOPE = 0.061;         // 3.5 degree glide path
const clamp = THREE.MathUtils.clamp;

interface Liner { m: AirlinerModel; snd: LoopSound; pos: THREE.Vector3; yaw: number; pitch: number; bank: number; v: number; t: number; state: string; cd: number; air: boolean }

/**
 * Cheap airport life: one scripted airliner that takes off from the runway (rolls south, rotates, climbs out over the bay) and
 * one that lands (3.5 deg approach from the bay, flare, roll-out, stops). Kinematic, 2 draw calls each, `userData.noLod`.
 */
export class AirportLife implements System {
  private dep: Liner;
  private arr: Liner;
  private cx = RUNWAY.x;

  constructor(private game: Game) {
    (game as any).airportLife = this;
    const mk = (cd: number): Liner => {
      const m = buildAirliner(); m.group.visible = false; game.gfx.scene.add(m.group);
      return { m, snd: new LoopSound('jet', true, 2500), pos: new THREE.Vector3(), yaw: 0, pitch: 0, bank: 0, v: 0, t: 0, state: 'wait', cd, air: false };
    };
    this.dep = mk(25); this.arr = mk(75);
  }

  private apply(l: Liner, dt: number, thrust: number) {
    const g = l.m.group, game = this.game;
    g.position.copy(l.pos);
    g.rotation.order = 'YXZ';
    g.rotation.set(-l.pitch, l.yaw, l.bank);
    l.m.lights.color.setScalar(0.4 + 0.6 * (Math.sin(game.time * 7.5) > 0.4 ? 1 : 0));
    const d = l.pos.distanceTo(game.gfx.camera.position), near = Math.max(0, 1 - d / 1100);
    l.snd.update(game, l.pos, 0.55 * thrust * near * near, 0.6 + 0.5 * thrust, dt, 600 + 2600 * thrust);
  }

  private takeoff(dt: number) {
    const l = this.dep;
    if (l.state === 'wait') {
      if ((l.cd -= dt) > 0) return;
      l.state = 'hold'; l.t = 0; l.v = 0; l.yaw = 0; l.pitch = 0; l.bank = 0; l.air = false;
      l.pos.set(this.cx, GEAR_H + 0.04, RUNWAY.z0 + 22);
      l.m.group.visible = true;
    }
    l.t += dt;
    let thrust = 0.2;
    if (l.state === 'hold') { if (l.t > 6) { l.state = 'roll'; l.t = 0; } }
    else {
      thrust = 1;
      l.v = Math.min(95, l.v + (l.air ? 3.2 : 4.0) * dt);
      const alt = l.pos.y - GEAR_H;
      if (!l.air && l.v > 66 && l.pos.z > RUNWAY.z1 - 230) l.air = true;
      if (l.air) {
        l.pitch += (0.2 - l.pitch) * Math.min(1, 0.5 * dt);
        if (alt > 45) { l.yaw += 0.035 * dt; l.bank += (-0.3 - l.bank) * Math.min(1, dt); }
      }
      l.pos.x += Math.sin(l.yaw) * Math.cos(l.pitch) * l.v * dt;
      l.pos.z += Math.cos(l.yaw) * Math.cos(l.pitch) * l.v * dt;
      if (l.air) l.pos.y += Math.sin(l.pitch) * l.v * dt;
      if (l.pos.y < GEAR_H + 0.04) l.pos.y = GEAR_H + 0.04;
      if (l.pos.distanceToSquared(this.game.gfx.camera.position) > 2600 * 2600 && l.t > 30 || l.t > 110) { l.state = 'wait'; l.cd = 110 + Math.random() * 60; l.m.group.visible = false; l.snd.stop(); return; }
    }
    this.apply(l, dt, thrust);
  }

  private landing(dt: number) {
    const l = this.arr, zT = RUNWAY.z1 - 110;
    if (l.state === 'wait') {
      if ((l.cd -= dt) > 0) return;
      l.state = 'final'; l.t = 0; l.v = 72; l.yaw = Math.PI; l.pitch = 0; l.bank = 0;
      l.pos.set(this.cx, GEAR_H + (RUNWAY.z1 + 2300 - zT) * SLOPE, RUNWAY.z1 + 2300);
      l.m.group.visible = true;
    }
    l.t += dt;
    let thrust = 0.35;
    if (l.state === 'final') {
      l.v = Math.max(60, l.v - 1.0 * dt);
      const alt = (l.pos.z - zT) * SLOPE;
      l.pos.z -= l.v * dt;
      l.pos.y = GEAR_H + 0.04 + Math.max(0, alt - (alt < 14 ? (14 - alt) * 0.0 : 0));
      l.pitch += ((alt < 16 ? 0.07 : -0.02) - l.pitch) * Math.min(1, 1.5 * dt);
      if (l.pos.z <= zT) { l.state = 'roll'; l.t = 0; l.pos.y = GEAR_H + 0.04; }
    } else if (l.state === 'roll') {
      l.pitch += (0 - l.pitch) * Math.min(1, 0.9 * dt);
      l.v = Math.max(0, l.v - (l.t < 3 ? 2.0 : 4.6) * dt);
      l.pos.z -= l.v * dt; thrust = 0.15 + 0.5 * (l.t < 4 ? 1 : 0);
      if (l.v < 0.5) { l.state = 'park'; l.t = 0; }
    } else if (l.state === 'park') {
      thrust = 0.1;
      if (l.t > 12) { l.state = 'wait'; l.cd = 100 + Math.random() * 60; l.m.group.visible = false; l.snd.stop(); return; }
    }
    this.apply(l, dt, thrust);
  }

  update(dt: number) {
    try { this.takeoff(dt); this.landing(dt); } catch (e) { (this.game as any).errors?.push?.(String(e)); }
  }
}
