import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game, System } from '../core/Game';
import type { CharacterModel } from './CharacterModel';

/** Spring-driven bones (UE skeleton names): [bone, gain]. Applied on top of the die clip after the mixer ran. */
const BONES: [string, number][] = [
  ['spine_01', 0.5], ['spine_02', 0.7], ['spine_03', 0.8], ['neck_01', 1.1], ['Head', 1.2],
  ['upperarm_l', 1.5], ['upperarm_r', 1.5], ['lowerarm_l', 1.1], ['lowerarm_r', 1.1],
  ['thigh_l', 0.9], ['thigh_r', 0.9], ['calf_l', 0.8], ['calf_r', 0.8],
];
const CENTER = 0.8; // capsule centre height above the feet while upright (half 0.5 + radius 0.3)
const MAX = 10;

export interface RagdollOpts {
  /** model yaw when settled (die clip falls backwards = towards -Z of the model); default: opposite of the launch direction */
  yaw?: number;
  /** seconds the corpse stays after settling before it is removed / onDone fires (Infinity = until release()) */
  hold?: number;
  /** remove the model from the scene when finished (default true) */
  remove?: boolean;
  onDone?: (model: CharacterModel) => void;
  /** put the model back under this parent (identity transform, idle clip) on release() instead of removing it */
  restoreTo?: THREE.Object3D | null;
}

export interface RagdollHandle { readonly done: boolean; release(): void }

interface Spring { bone: THREE.Object3D; g: number; x: number; z: number; vx: number; vz: number }
interface Rag extends RagdollHandle {
  model: CharacterModel; body: RAPIER.RigidBody | null; t: number; k: number; yaw: number; hold: number; remove: boolean;
  onDone?: (m: CharacterModel) => void; restoreTo: THREE.Object3D | null; prevV: THREE.Vector3; springs: Spring[];
  fin: THREE.Vector3; finQ: THREE.Quaternion; settled: number; done: boolean; released: boolean;
}

const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _e = new THREE.Euler(), _v = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

/**
 * Cheap fake ragdoll. The character keeps its `die` clip (so the end pose is the real corpse pose) while a dynamic Rapier capsule
 * tumbles the whole body; 13 bones get damped-spring offsets driven by the capsule's acceleration. After it slows down the capsule is
 * removed and the orientation eases to an upright-yaw corpse. API: `Ragdoll.launch(model, position, velocity, opts?)`.
 */
export class Ragdoll implements System {
  static instance: Ragdoll | null = null;
  private rags: Rag[] = [];

  constructor(private game: Game) {
    Ragdoll.instance = this;
    (game as any).ragdoll = this;
  }

  /** Detach `model` from its animation driver and fling it. `position` = feet. Returns null if the system is not up. */
  static launch(model: CharacterModel, position: THREE.Vector3, velocity: THREE.Vector3, opts: RagdollOpts = {}): RagdollHandle | null {
    return Ragdoll.instance ? Ragdoll.instance.start(model, position, velocity, opts) : null;
  }

  private start(model: CharacterModel, pos: THREE.Vector3, vel: THREE.Vector3, o: RagdollOpts): RagdollHandle {
    const g = this.game;
    if (this.rags.length >= MAX) this.finish(this.rags[0], true);
    const obj = model.object;
    const restoreTo = o.restoreTo ?? null;
    obj.parent?.remove(obj);
    g.gfx.scene.add(obj);
    const sp = Math.hypot(vel.x, vel.z);
    const yaw = o.yaw ?? (sp > 0.8 ? Math.atan2(vel.x, vel.z) + Math.PI : obj.rotation.y);
    obj.rotation.set(0, yaw, 0);
    obj.position.copy(pos);
    const body = g.world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y + CENTER + 0.05, pos.z).setLinvel(vel.x, vel.y, vel.z)
        .setLinearDamping(0.15).setAngularDamping(1.6).setCcdEnabled(true)
        .setRotation(new THREE.Quaternion().setFromAxisAngle(_up, yaw)),
    );
    // random tumble about the horizontal axis perpendicular to travel (so a hard launch somersaults)
    const s = Math.min(1, sp / 8);
    const ax = sp > 0.1 ? vel.z / sp : 1, az = sp > 0.1 ? -vel.x / sp : 0;
    body.setAngvel({ x: ax * (4 + 9 * s) * -1 + (Math.random() - 0.5) * 2, y: (Math.random() - 0.5) * 4, z: az * (4 + 9 * s) * -1 + (Math.random() - 0.5) * 2 }, true);
    // collide with the world and cars but not with the (kinematic) player capsule, which has membership 0x0001
    g.world.createCollider(RAPIER.ColliderDesc.capsule(0.5, 0.3).setDensity(0.12).setFriction(1.2).setRestitution(0.12).setCollisionGroups(0x0002fffe), body);
    const springs: Spring[] = [];
    for (const [n, gain] of BONES) {
      const b = obj.getObjectByName(n);
      if (b) springs.push({ bone: b, g: gain, x: (Math.random() - 0.5) * 0.4 * (0.4 + s), z: (Math.random() - 0.5) * 0.4 * (0.4 + s), vx: (Math.random() - 0.5) * 8 * (0.3 + s), vz: (Math.random() - 0.5) * 8 * (0.3 + s) });
    }
    model.play('die', 0.05, true);
    const rag: Rag = {
      model, body, t: 0, k: 0, yaw, hold: o.hold ?? 12, remove: o.remove ?? true, onDone: o.onDone, restoreTo, prevV: new THREE.Vector3(vel.x, vel.y, vel.z),
      springs, fin: new THREE.Vector3(), finQ: new THREE.Quaternion(), settled: 0, done: false, released: false,
      release: () => this.finish(rag, true),
    };
    this.rags.push(rag);
    return rag;
  }

  private finish(r: Rag, restore: boolean) {
    if (r.released) return;
    r.released = true;
    r.done = true;
    if (r.body) { this.game.world.removeRigidBody(r.body); r.body = null; }
    const i = this.rags.indexOf(r);
    if (i >= 0) this.rags.splice(i, 1);
    const obj = r.model.object;
    if (restore && r.restoreTo) {
      obj.parent?.remove(obj);
      r.restoreTo.add(obj);
      obj.position.set(0, 0, 0);
      obj.rotation.set(0, 0, 0);
      obj.quaternion.identity();
      r.model.play('idle', 0);
    } else if (r.remove) obj.parent?.remove(obj);
    r.onDone?.(r.model);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    for (let i = this.rags.length - 1; i >= 0; i--) {
      const r = this.rags[i], obj = r.model.object;
      r.t += dt;
      let vx = 0, vy = 0, vz = 0, speed = 0;
      if (r.body) {
        const lv = r.body.linvel();
        vx = lv.x; vy = lv.y; vz = lv.z;
        speed = Math.hypot(vx, vy, vz);
        const tr = r.body.translation(), rot = r.body.rotation();
        // settle once slow (or after a few seconds regardless)
        if (r.settled === 0 && ((r.t > 0.5 && speed < 1.6) || r.t > 2.6)) r.settled = r.t;
        if (r.settled > 0) r.k = Math.min(1, (r.t - r.settled) / 0.55);
        _q.set(rot.x, rot.y, rot.z, rot.w);
        _q2.setFromAxisAngle(_up, r.yaw);
        const qOut = _q.clone().slerp(_q2, r.k * r.k * (3 - 2 * r.k));
        // feet origin: from the upright capsule centre, or lying on the ground (centre 0.3 above it)
        const fly = _v.set(0, CENTER, 0).applyQuaternion(_q);
        const fx = tr.x - fly.x, fy = tr.y - fly.y, fz = tr.z - fly.z;
        const lyY = tr.y - 0.3;
        const k = r.k;
        obj.position.set(fx + (tr.x - fx) * k, fy + (lyY - fy) * k, fz + (tr.z - fz) * k);
        obj.quaternion.copy(qOut);
        r.fin.copy(obj.position); r.finQ.copy(qOut);
        if (r.k >= 1) { g.world.removeRigidBody(r.body); r.body = null; }
      } else {
        obj.position.copy(r.fin); obj.quaternion.copy(r.finQ);
      }
      // animation + procedural limp limbs
      r.model.update(dt);
      const ax = (vx - r.prevV.x) / dt, ay = (vy - r.prevV.y) / dt, az = (vz - r.prevV.z) / dt;
      r.prevV.set(vx, vy, vz);
      const damp = 1 - Math.min(1, r.k * 0.9 + Math.max(0, r.t - 4) * 0.2);
      if (damp > 0.02) {
        for (const s of r.springs) {
          const drive = s.g * 0.05;
          s.vx += (-60 * s.x - 5.5 * s.vx + az * drive - ay * drive * 0.4) * dt;
          s.vz += (-60 * s.z - 5.5 * s.vz - ax * drive + ay * drive * 0.4) * dt;
          s.x = THREE.MathUtils.clamp(s.x + s.vx * dt, -1.1, 1.1);
          s.z = THREE.MathUtils.clamp(s.z + s.vz * dt, -1.1, 1.1);
          _q.setFromEuler(_e.set(s.x * damp, 0, s.z * damp));
          s.bone.quaternion.multiply(_q);
        }
      }
      // lifetime
      if (r.body === null) {
        r.hold -= dt;
        if (r.hold <= 0 && Number.isFinite(r.hold)) this.finish(r, false);
      }
    }
  }
}
