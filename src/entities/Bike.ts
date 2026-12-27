import { LEAD } from '../physics/FrameLead';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { BIKE_DETAIL, buildBikeModelNew } from './BikeModelNew';

const G = 22;
export interface BikeSpec {
  id: 'sport' | 'chopper'; name: string; mass: number; power: number; top: number;
  zf: number; zr: number; r: number; lean: number; maxSteer: number; seatY: number; seatZ: number; tilt: number; fat: number;
}
export const BIKE_SPECS: Record<string, BikeSpec> = {
  sport: { id: 'sport', name: 'Viper 900', mass: 210, power: 4600, top: 62, zf: 0.69, zr: 0.69, r: 0.31, lean: 0.95, maxSteer: 0.5, seatY: 0.36, seatZ: -0.17, tilt: 0.28, fat: 0.12 },
  chopper: { id: 'chopper', name: 'Hellroller', mass: 290, power: 3300, top: 42, zf: 1.02, zr: 0.88, r: 0.33, lean: 0.62, maxSteer: 0.38, seatY: 0.31, seatZ: -0.3, tilt: -0.12, fat: 0.2 },
};
/** body origin sits this high above the ground at rest (wheel connection point height + spring sag) */
export const BIKE_RIDE_H = 0.42;

const _q = new THREE.Quaternion(), _f = new THREE.Vector3(), _u = new THREE.Vector3(), _x = new THREE.Vector3(), _v = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

const M = {
  chrome: new THREE.MeshStandardMaterial({ color: 0xdfe4e8, metalness: 1, roughness: 0.18 }),
  black: new THREE.MeshStandardMaterial({ color: 0x15171a, metalness: 0.4, roughness: 0.55 }),
  tyre: new THREE.MeshStandardMaterial({ color: 0x0c0c0d, roughness: 0.95 }),
  seat: new THREE.MeshStandardMaterial({ color: 0x1c1512, roughness: 0.8 }),
  engine: new THREE.MeshStandardMaterial({ color: 0x4a4e54, metalness: 0.8, roughness: 0.4 }),
  glass: new THREE.MeshStandardMaterial({ color: 0x6aa0c8, transparent: true, opacity: 0.45, roughness: 0.1 }),
};
const box = (w: number, h: number, d: number, m: THREE.Material, x = 0, y = 0, z = 0, rx = 0) => {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); o.rotation.x = rx; o.castShadow = true; return o;
};
const cyl = (r0: number, r1: number, h: number, m: THREE.Material, seg = 12) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, h, seg), m); o.castShadow = true; return o; };
/** cylinder between two points */
function strut(a: THREE.Vector3, b: THREE.Vector3, r: number, m: THREE.Material) {
  const o = cyl(r, r, a.distanceTo(b), m, 8);
  o.position.copy(a).add(b).multiplyScalar(0.5);
  o.quaternion.setFromUnitVectors(_y, _v.copy(b).sub(a).normalize());
  return o;
}

export interface BikeModel {
  group: THREE.Group; fork: THREE.Group; wheelF: THREE.Group; wheelR: THREE.Group; tail: THREE.MeshStandardMaterial; head: THREE.MeshStandardMaterial; paint: THREE.MeshStandardMaterial;
}

function wheel(s: BikeSpec): THREE.Group {
  const g = new THREE.Group();
  const w = s.fat;
  const tyre = new THREE.Mesh(new THREE.CylinderGeometry(s.r, s.r, w, 22).rotateZ(Math.PI / 2), M.tyre); tyre.castShadow = true;
  const rim = new THREE.Mesh(new THREE.CylinderGeometry(s.r * 0.68, s.r * 0.68, w + 0.01, 16).rotateZ(Math.PI / 2), M.chrome);
  g.add(tyre, rim);
  for (let i = 0; i < 3; i++) { const sp = box(w + 0.02, s.r * 1.3, 0.03, M.black); sp.rotation.x = (i * Math.PI) / 3; g.add(sp); }
  return g;
}

/** Procedural bike. Origin = body origin; ground is BIKE_RIDE_H below. Local +Z forward, +X = left. */
export function buildBikeModel(s: BikeSpec, color: number): BikeModel {
  const group = new THREE.Group();
  const paint = new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.28 });
  const tail = new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1208, emissiveIntensity: 0.6 });
  const head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff2cc, emissiveIntensity: 0.3 });
  const axleY = -0.11;
  const chop = s.id === 'chopper';
  const wheelF = wheel(s), wheelR = wheel(s);
  wheelR.position.set(0, axleY, -s.zr);
  group.add(wheelR);
  // ---- frame, engine, swingarm
  group.add(box(0.1, 0.1, s.zf + s.zr - 0.2, M.black, 0, -0.05, (s.zf - s.zr) / 2 - 0.05));
  group.add(box(0.3, 0.3, 0.42, M.engine, 0, -0.04, 0.05));
  if (chop) for (const a of [-0.45, 0.45]) { const c = box(0.2, 0.3, 0.2, M.engine, 0, 0.17, 0.05); c.rotation.x = a; group.add(c); }
  group.add(box(0.12, 0.09, s.zr * 0.85, M.black, 0, axleY + 0.06, -s.zr * 0.5));
  // ---- tank, seat, tail
  if (chop) {
    const tank = new THREE.Mesh(new THREE.SphereGeometry(0.5, 18, 12), paint); tank.scale.set(0.3, 0.22, 0.52); tank.position.set(0, 0.36, 0.2); tank.castShadow = true; group.add(tank);
    group.add(box(0.28, 0.07, 0.42, M.seat, 0, s.seatY - 0.02, -0.32));
    group.add(box(0.27, 0.04, 0.7, paint, 0, axleY + s.r + 0.08, -s.zr));
    group.add(box(0.03, 0.5, 0.03, M.chrome, 0, 0.55, -0.72, -0.15));
  } else {
    group.add(box(0.3, 0.22, 0.5, paint, 0, 0.34, 0.13));
    group.add(box(0.26, 0.07, 0.52, M.seat, 0, s.seatY - 0.02, -0.2));
    group.add(box(0.24, 0.17, 0.6, paint, 0, 0.36, -0.58, 0.1));
    const nose = box(0.34, 0.3, 0.36, paint, 0, 0.3, 0.52, -0.22); group.add(nose);
    const ws = box(0.26, 0.22, 0.02, M.glass, 0, 0.55, 0.45, -0.7); group.add(ws);
  }
  const tl = box(0.2, 0.05, 0.04, tail, 0, chop ? 0.28 : 0.37, chop ? -s.zr - s.r - 0.02 : -0.9);
  group.add(tl);
  // ---- exhaust (right side = -X)
  const ex = cyl(0.055, 0.045, chop ? 1.0 : 0.75, M.chrome, 10);
  ex.rotation.x = Math.PI / 2; ex.position.set(-0.2, -0.13, chop ? -0.25 : -0.4); group.add(ex);
  if (chop) { const ex2 = ex.clone(); ex2.position.set(-0.2, -0.04, -0.2); group.add(ex2); }
  // ---- steering fork: pivot at the head tube, wheel at the front axle
  const fork = new THREE.Group();
  const head0 = new THREE.Vector3(0, chop ? 0.52 : 0.46, chop ? 0.42 : 0.46);
  fork.position.copy(head0);
  const axle = new THREE.Vector3(0, axleY, s.zf).sub(head0);
  for (const sx of [-1, 1]) fork.add(strut(new THREE.Vector3(sx * 0.09, 0, 0), axle.clone().add(new THREE.Vector3(sx * 0.09, 0, 0)), 0.026, M.chrome));
  wheelF.position.copy(axle);
  fork.add(wheelF);
  fork.add(box(0.15, 0.03, s.r * 1.8, paint, 0, axle.y + s.r + 0.06, axle.z - 0.02));
  // bars
  if (chop) {
    for (const sx of [-1, 1]) { fork.add(box(0.03, 0.34, 0.03, M.chrome, sx * 0.3, 0.2, -0.03)); fork.add(box(0.1, 0.03, 0.03, M.black, sx * 0.34, 0.37, -0.03)); }
    fork.add(box(0.6, 0.03, 0.03, M.chrome, 0, 0.1, -0.03));
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.1, 14, 10), head); hl.position.set(0, 0.0, 0.2); fork.add(hl);
  } else {
    fork.add(box(0.64, 0.03, 0.04, M.black, 0, 0.1, -0.02));
    for (const sx of [-1, 1]) { fork.add(box(0.1, 0.035, 0.035, M.black, sx * 0.3, 0.1, -0.02)); fork.add(box(0.05, 0.08, 0.02, M.chrome, sx * 0.3, 0.17, 0.12)); }
    const hl = box(0.22, 0.09, 0.06, head, 0, -0.14, 0.26); fork.add(hl);
  }
  group.add(fork);
  group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
  return { group, fork, wheelF, wheelR, tail, head, paint };
}

/**
 * Rideable motorbike: dynamic Rapier body + 2-wheel raycast vehicle controller (front steer, rear drive) + PD roll stabiliser that leans
 * into corners (target lean from lateral acceleration). Throttle slam at low speed = wheelie, hard braking = stoppie.
 */
export class Bike {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  ctrl: RAPIER.DynamicRayCastVehicleController;
  model: BikeModel;
  mesh: THREE.Group;
  input = { throttle: 0, steer: 0, brake: false };
  driver: 'player' | null = null;
  health = 100;
  destroyed = false;
  speed = 0;
  grounded = 0;
  position = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  lean = 0;
  /** > 0 while thrown down (stabiliser off) */
  crashT = 0;
  wheelie = 0;
  braking = false;
  private steerS = 0;
  private leanT = 0;
  private prevV = new THREE.Vector3();
  private throttleHold = 0;
  private homeY = 0;
  /** duck-typed like Vehicle.spec for the destructible sweep */
  spec: { hx: number; hy: number; hz: number; cy: number; cz: number; mass: number };

  constructor(private game: Game, public s: BikeSpec, pos: THREE.Vector3, yaw: number, color: number) {
    const w = game.world;
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(pos.x, pos.y + BIKE_RIDE_H + 0.1, pos.z)
      .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }).setCanSleep(false).setLinearDamping(0.02).setAngularDamping(0.3).setCcdEnabled(true));
    const m = s.mass, hx = 0.17, hy = 0.28, hz = (s.zf + s.zr) / 2 - 0.1, cz = (s.zf - s.zr) / 2;
    this.spec = { hx, hy, hz, cy: 0.12, cz, mass: m };
    this.collider = w.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(0, 0.12, cz)
      .setMassProperties(m, { x: 0, y: -0.12, z: cz * 0.2 }, { x: m * 0.42, y: m * 0.22, z: m * 0.1 }, { x: 0, y: 0, z: 0, w: 1 })
      .setFriction(0.35).setRestitution(0.1), this.body);
    this.ctrl = w.createVehicleController(this.body);
    this.ctrl.indexUpAxis = 1;
    this.ctrl.setIndexForwardAxis = 2;
    const rest = 0.34;
    [[s.zf, 2.6], [-s.zr, 3.1]].forEach(([z, slip], i) => {
      this.ctrl.addWheel({ x: 0, y: 0, z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, rest, s.r);
      this.ctrl.setWheelSuspensionStiffness(i, 46);
      this.ctrl.setWheelSuspensionCompression(i, 2.6);
      this.ctrl.setWheelSuspensionRelaxation(i, 3.6);
      this.ctrl.setWheelMaxSuspensionTravel(i, 0.3);
      this.ctrl.setWheelMaxSuspensionForce(i, m * 40);
      this.ctrl.setWheelFrictionSlip(i, slip);
      this.ctrl.setWheelSideFrictionStiffness(i, 1.2);
    });
    this.model = BIKE_DETAIL.enabled ? buildBikeModelNew(s, color) : buildBikeModel(s, color); // BIKE_DETAIL.enabled=false (console) -> old primitive mesh at next spawn
    this.mesh = this.model.group;
    game.gfx.scene.add(this.mesh);
    this.homeY = pos.y;
    this.sync();
  }

  get quaternion() { const r = this.body.rotation(); return _q.set(r.x, r.y, r.z, r.w); }
  forward(out = new THREE.Vector3()) { return out.set(0, 0, 1).applyQuaternion(this.quaternion); }
  get upright() { return _u.set(0, 1, 0).applyQuaternion(this.quaternion).y; }
  get speedKmh() { return Math.abs(this.speed) * 3.6; }
  damage(n: number) { this.health -= n; }

  /** pop upright (like Vehicle.unflip) */
  stand() {
    const t = this.body.translation();
    const q = new THREE.Quaternion().setFromAxisAngle(_y, this.yaw);
    this.body.setTranslation({ x: t.x, y: t.y + 0.5, z: t.z }, true);
    this.body.setRotation(q, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.crashT = 0;
  }

  fixedUpdate(dt: number) {
    const b = this.body, s = this.s, m = s.mass;
    const tr = b.translation(), lv = b.linvel(), av = b.angvel();
    this.position.set(tr.x, tr.y, tr.z);
    const q = this.quaternion;
    const fwd = _f.set(0, 0, 1).applyQuaternion(q), up = _u.set(0, 1, 0).applyQuaternion(q), xl = _x.set(1, 0, 0).applyQuaternion(q);
    this.yaw = Math.atan2(fwd.x, fwd.z);
    this.pitch = Math.asin(clamp(fwd.y, -1, 1));
    const vf = lv.x * fwd.x + lv.y * fwd.y + lv.z * fwd.z;
    this.speed = vf;
    const asp = Math.abs(vf);
    let { throttle, steer, brake } = this.input;
    const ridden = this.driver === 'player';
    if (!ridden) { throttle = 0; steer = 0; brake = true; }
    if (this.crashT > 0) { this.crashT -= dt; throttle = 0; }
    this.grounded = (this.ctrl.wheelIsInContact(0) ? 1 : 0) + (this.ctrl.wheelIsInContact(1) ? 1 : 0);

    // ---- crash detection: hard stop throws the rider ----
    const dvh = Math.hypot(lv.x - this.prevV.x, lv.z - this.prevV.z), dvv = Math.abs(lv.y - this.prevV.y);
    this.prevV.set(lv.x, lv.y, lv.z);
    (this as any).lastImpact = Math.max(dvh, dvv * 0.8);

    // ---- steering (slower at speed), engine, brakes ----
    const wb = s.zf + s.zr;
    const maxSteer = Math.min(s.maxSteer / (1 + asp * 0.08), (wb * G * Math.tan(s.lean * 0.9)) / Math.max(1, asp * asp));
    this.steerS += (steer * maxSteer - this.steerS) * Math.min(1, (steer === 0 ? 7 : 5) * dt);
    let engine = 0, front = 0, rear = 0;
    if (throttle !== 0) {
      const opposing = Math.sign(throttle) !== Math.sign(vf) && asp > 1.2;
      if (opposing) { front = m * 0.07; rear = m * 0.05; }
      else {
        const lim = throttle > 0 ? s.top : 5;
        const fade = Math.max(0, 1 - Math.pow(asp / lim, 2.2));
        engine = throttle * s.power * (0.3 + 0.7 * fade) * (asp < lim ? 1 : 0);
      }
    } else { front = rear = m * 0.004; }
    if (brake) { front += m * 0.075; rear += m * 0.045; }
    this.ctrl.setWheelEngineForce(1, engine);
    this.ctrl.setWheelEngineForce(0, 0);
    this.ctrl.setWheelSteering(0, -this.steerS);
    this.ctrl.setWheelBrake(0, front); this.ctrl.setWheelBrake(1, rear);
    this.ctrl.updateVehicle(dt);
    this.braking = front > m * 0.05 || rear > m * 0.04;

    b.resetForces(false); b.resetTorques(false);
    // drag + downforce
    b.addForce({ x: -lv.x * asp * 0.22, y: -asp * asp * 0.3, z: -lv.z * asp * 0.22 }, true);

    // ---- roll stabiliser: lean follows lateral acceleration (a = v * yawRate) ----
    const stab = this.crashT <= 0 && up.y > 0.25 && (this.grounded > 0 || ridden || asp > 3);
    if (stab) {
      const wy = av.y;
      const aLat = vf * wy;
      let target = clamp(-Math.atan2(aLat, G) * 0.95, -s.lean, s.lean);
      if (asp < 2.5) target *= asp / 2.5;
      this.leanT += (target - this.leanT) * Math.min(1, 12 * dt);
      const rollErr = _v.crossVectors(up, _y).dot(fwd);
      this.lean = -rollErr;
      const wf = av.x * fwd.x + av.y * fwd.y + av.z * fwd.z;
      const k = (this.grounded > 0 ? 1 : 0.35) * (ridden ? 1 : 1.2);
      let tq = (60 * (this.leanT + rollErr) - 9 * wf) * m * 0.12 * k * 5;
      tq = clamp(tq, -m * 90, m * 90);
      b.addTorque({ x: fwd.x * tq, y: fwd.y * tq, z: fwd.z * tq }, true);
    } else this.lean = 0;
    // ---- wheelie / stoppie (PD on pitch so tricks hold instead of flipping) ----
    this.throttleHold = throttle > 0.9 ? this.throttleHold + dt : 0;
    this.wheelie = 0;
    if (this.crashT <= 0 && this.grounded > 0 && up.y > 0.5) {
      const wup = -(av.x * xl.x + av.y * xl.y + av.z * xl.z); // nose-up pitch rate
      let tqUp = 0;
      if (ridden && throttle > 0.9 && vf < 15 && vf > -1 && this.throttleHold < 1.8) {
        tqUp = clamp(m * (46 * (0.5 - this.pitch) - 9 * wup), -m * 8, m * 34) * clamp(1 - vf / 15, 0.2, 1);
        this.wheelie = this.pitch;
      } else if (ridden && brake && vf > 9 && throttle <= 0) {
        tqUp = clamp(m * (30 * (-0.28 - this.pitch) - 8 * wup), -m * 24, m * 8);
      } else if (this.pitch > 0.12) {
        tqUp = clamp(m * (22 * (0 - this.pitch) - 9 * wup), -m * 30, 0); // come back down
      }
      if (tqUp !== 0) b.addTorque({ x: -xl.x * tqUp, y: -xl.y * tqUp, z: -xl.z * tqUp }, true);
    }
    // anti-spin in the air (keep trajectories sane)
    if (this.grounded === 0 && ridden) b.setAngvel({ x: av.x * 0.985, y: av.y * 0.97, z: av.z * 0.985 }, true);
    // slide down and stop when dumped
    if (this.crashT > 0 || (!ridden && up.y < 0.35)) b.addForce({ x: -lv.x * m * 0.6, y: 0, z: -lv.z * m * 0.6 }, true);
  }

  /** per-frame visual sync */
  sync() {
    const t = this.body.translation(), r = this.body.rotation(); const l = this.body.linvel(), L = LEAD.t; // where it is now, like the cars (FrameLead.ts)
    t.x += l.x * L; t.y += l.y * L; t.z += l.z * L;
    this.mesh.position.set(t.x, t.y, t.z);
    this.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    this.position.set(t.x, t.y, t.z);
    const md = this.model;
    for (let i = 0; i < 2; i++) {
      const w = i === 0 ? md.wheelF : md.wheelR;
      const len = this.ctrl.wheelSuspensionLength(i) ?? 0.2;
      const rot = this.ctrl.wheelRotation(i) ?? 0;
      if (i === 0) {
        w.position.y = -len - (this.s.id === 'chopper' ? 0.52 : 0.46);
        md.fork.rotation.y = -this.steerS * 1.2;
      } else w.position.y = -len;
      w.rotation.set(rot, 0, 0);
    }
    md.tail.emissiveIntensity = this.braking ? 6 : this.driver ? 1.6 : 0.4;
    md.head.emissiveIntensity = this.driver && this.game.gfx.night > 0.3 ? 8 : 0.4;
  }

  dispose() {
    this.game.gfx.scene.remove(this.mesh);
    this.game.world.removeVehicleController(this.ctrl);
    this.game.world.removeRigidBody(this.body);
  }
}
void THREE;
