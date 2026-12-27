import { LEAD } from '../physics/FrameLead';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import { buildBoatModel, type BoatStyle, type BoatModel } from './BoatModel';
import { terrainHeight, isSea } from '../world/Layout';
import * as OceanMod from '../render/Ocean';

const G = 22; // world gravity (Game.ts)
export const SEA_Y = -0.6; // src/world/Layout.ts SEA

let _city: { waterLevel?(x: number, z: number): number | null } | null = null;
/** Boats / Swimming / planes sample water through the city so inland water (canal, lakes, reservoir) uses its own level. Idempotent. */
export function bindWaterCity(c: { waterLevel?(x: number, z: number): number | null }) { _city = c; }
/** still-water level at x,z (sea level when not over any known water) */
export function waterLevelAt(x: number, z: number): number { return _city?.waterLevel?.(x, z) ?? SEA_Y; }

/**
 * Water surface height at x,z: still level (city.waterLevel) + swell. In the sea the swell is the renderer's Gerstner sum
 * (Ocean.waterHeightAt, same clock as the shader, `t` ignored), faded out in shallows (depth/7). Inland water gets a tiny ripple.
 */
export function waterHeight(x: number, z: number, t: number): number {
  const lvl = waterLevelAt(x, z);
  if (Math.abs(lvl - SEA_Y) > 0.3) return lvl + 0.025 * Math.sin((x + z) * 0.6 - t * 1.4);
  const f = Math.min(1, Math.max(0, (SEA_Y - terrainHeight(x, z)) / 7));
  const sh = (OceanMod as any).seaHeightAt as ((x: number, z: number) => number) | undefined;
  return lvl + (typeof sh === 'function' ? sh(x, z) : OceanMod.waterHeightAt(x, z) * f);
}

export interface BoatDef {
  id: string; name: string; model: string; scale: number;
  /** hull footprint in metres (after scale) */ w: number; l: number;
  mass: number; thrust: number; top: number; seatY: number; style: BoatStyle;
  /** jet-ski: leans INTO turns */ jet?: boolean;
}
const WK = 'assets/vehicles/kenney-watercraft-kit/';
export const BOAT_DEFS: BoatDef[] = [
  { id: 'speed-a', name: 'Marlin 22', model: '', scale: 1, w: 3.2, l: 7.4, mass: 900, thrust: 9500, top: 30, seatY: 0.88, style: { kind: 'runabout', hull: 0xf2f4f6, stripe: 0xd8262c, deck: 0xc9ced3, engines: 1 } },
  { id: 'speed-h', name: 'Barracuda', model: '', scale: 1, w: 3.4, l: 8.8, mass: 1100, thrust: 14000, top: 36, seatY: 0.88, style: { kind: 'runabout', hull: 0x1d2b3d, stripe: 0x2fb8e6, deck: 0xb9c0c7, engines: 2 } },
  { id: 'speed-f', name: 'Skimmer', model: '', scale: 1, w: 2.2, l: 4.6, mass: 420, thrust: 7000, top: 33, seatY: 0.88, style: { kind: 'skimmer', hull: 0xf4c20d, stripe: 0x15181c, deck: 0xcfd3d6, engines: 0 } },
  { id: 'tug-a', name: 'Bulldog Tug', model: '', scale: 1, w: 3.8, l: 6.9, mass: 2600, thrust: 9000, top: 15, seatY: 0.98, style: { kind: 'tug', hull: 0xc8372b, stripe: 0x15181c, deck: 0x6a6f74, engines: 0 } },
  { id: 'fish', name: 'Sea Mule', model: '', scale: 1, w: 3.0, l: 7.0, mass: 1300, thrust: 6500, top: 17, seatY: 0.88, style: { kind: 'fish', hull: 0x2a6fa8, stripe: 0xf2f4f6, deck: 0xb4bcc2, engines: 1 } },
  { id: 'row', name: 'Dinghy', model: '', scale: 1, w: 2.0, l: 4.0, mass: 220, thrust: 1800, top: 9, seatY: 0.7, style: { kind: 'dinghy', hull: 0xe9e4d6, stripe: 0x2a6f5a, deck: 0x9a7a52, engines: 1 } },
  { id: 'wavejet', name: 'Wavejet', model: '', scale: 1, w: 1.15, l: 3.1, mass: 280, thrust: 6800, top: 36, seatY: 0.66, jet: true, style: { kind: 'jetski', hull: 0xf2f4f6, stripe: 0xff5a1f, deck: 0x20252c, engines: 0 } },
  { id: 'yacht', name: 'Fortuna 40', model: '', scale: 1, w: 4.8, l: 12.5, mass: 7000, thrust: 26000, top: 19, seatY: 1.0, style: { kind: 'yacht', hull: 0xf2f4f6, stripe: 0x1d4f8a, deck: 0xc9b48a, engines: 2 } },
  { id: 'ferry', name: 'Fortuna Ferry', model: '', scale: 1, w: 6.4, l: 19, mass: 16000, thrust: 40000, top: 12, seatY: 1.3, style: { kind: 'ferry', hull: 0xf2f4f6, stripe: 0x1a7a8a, deck: 0x8a8f94, engines: 0 } },
];

/** water depth (m) at x,z; negative when not open sea */
export function seaDepth(x: number, z: number): number { return isSea(x, z) ? SEA_Y - terrainHeight(x, z) : -1; }
/** min depth along a straight run (m) from x,z heading yaw (forward = sin,cos) */
export function runDepth(x: number, z: number, yaw: number, dist: number, step = 6): number {
  let mn = 99;
  for (let d = 0; d <= dist; d += step) mn = Math.min(mn, seaDepth(x + Math.sin(yaw) * d, z + Math.cos(yaw) * d));
  return mn;
}
/** heading with the most open, deepest water ahead (so moored boats face out to sea) */
export function bestYaw(x: number, z: number): number {
  let best = 0, bs = -1e9;
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const mn = Math.min(3, runDepth(x, z, a, 140, 7));
    let sum = 0; for (let d = 10; d <= 140; d += 10) sum += Math.min(6, seaDepth(x + Math.sin(a) * d, z + Math.cos(a) * d));
    const sc = mn * 1000 + sum + Math.cos(a) * 40; // tie-break: south = the open bay
    if (sc > bs) { bs = sc; best = a; }
  }
  return best;
}

const _t = new THREE.Vector3(), _q = new THREE.Quaternion(), _f = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3(), _p = new THREE.Vector3(), _v = new THREE.Vector3();
const _F = { x: 0, y: 0, z: 0 }, _P = { x: 0, y: 0, z: 0 }, _T = { x: 0, y: 0, z: 0 };
const PTS: [number, number][] = [[1, 1], [-1, 1], [1, -1], [-1, -1]];

/** A drivable boat: dynamic Rapier hull with 4-point spring buoyancy, strong lateral water drag, stern thrust and rudder. Local +Z = bow. */
export class Boat {
  body: RAPIER.RigidBody;
  collider: RAPIER.Collider;
  root = new THREE.Group();
  input = { throttle: 0, steer: 0, brake: false, boost: false };
  driver: 'player' | 'ai' | null = null;
  health = 100;
  maxHealth = 100;
  speed = 0;
  /** fraction of hull points under water 0..1 */
  sub = 0;
  grounded = 0;
  position = new THREE.Vector3();
  yaw = 0;
  wreck = false;
  wreckT = 0;
  /** seconds the hull has sat on dry land / the seabed */
  strandedT = 0;
  aground = false;
  /** held by mooring lines while nobody has taken it (storm-proof) */
  moored = true;
  /** scripted driver (ferry): sets this.input each physics step */
  script: (() => void) | null = null;
  ferry = false;
  private hitCd = 0;
  /** bow slamming speed into a rising crest (m/s), 0 when not */
  slam = 0;
  visLean = 0;
  /** seconds pinned (throttle held, going nowhere) */
  wedgedT = 0;
  private nudgeAt = 0;
  private nudge = new THREE.Vector3();
  planing = 0;
  ai: { pts: THREE.Vector2[]; i: number } | null = null;
  private prevV = new THREE.Vector3();
  private prevSub = 0;
  model: BoatModel;
  /** visual-only wobble group */
  vis = new THREE.Group();
  private phase = 0;
  fxT = 0; sprayT = 0; smokeT = 0;
  /** world-space offsets */
  readonly hw: number; readonly hl: number;

  constructor(private game: Game, public def: BoatDef, public home: THREE.Vector3, public homeYaw: number) {
    bindWaterCity(game.city);
    const w = game.world;
    this.hw = def.w / 2; this.hl = def.l / 2;
    this.body = w.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(home.x, waterLevelAt(home.x, home.z) + 0.1, home.z)
      .setRotation({ x: 0, y: Math.sin(homeYaw / 2), z: 0, w: Math.cos(homeYaw / 2) }).setCanSleep(false).setLinearDamping(0.02).setAngularDamping(1.6).setCcdEnabled(true));
    const m = def.mass, hx = this.hw * 0.9, hy = 0.25, hz = this.hl * 0.95;
    this.collider = w.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(0, 0.15, 0)
      .setMassProperties(m, { x: 0, y: -0.25, z: 0 }, { x: (m / 3) * (hy * hy + hz * hz) * 1.6, y: (m / 3) * (hx * hx + hz * hz), z: (m / 3) * (hx * hx + hy * hy) * 3.2 }, { x: 0, y: 0, z: 0, w: 1 })
      .setFriction(0.25).setRestitution(0.1), this.body);
    this.model = buildBoatModel(def.style, def.l, def.w);
    this.vis.add(this.model.group);
    this.root.add(this.vis);
    game.gfx.scene.add(this.root);
    this.phase = Math.random() * 6.28;
    this.syncMesh(0);
  }

  get quaternion() { const r = this.body.rotation(); return _q.set(r.x, r.y, r.z, r.w); }
  forward(out = new THREE.Vector3()) { return out.set(0, 0, 1).applyQuaternion(this.quaternion); }
  get speedKmh() { return Math.abs(this.speed) * 3.6; }
  /** uniform "craft" interface used by other systems (see PlayerHeli.Craft) */
  damage(n: number) { if (!this.wreck) this.health -= n; }

  /** world position of local point (x,y,z) */
  local(x: number, y: number, z: number, out = new THREE.Vector3()) {
    const t = this.body.translation(), l = this.body.linvel(), L = LEAD.t;
    return out.set(x, y, z).applyQuaternion(this.quaternion).add(_t.set(t.x + l.x * L, t.y + l.y * L, t.z + l.z * L));
  }

  fixedUpdate(dt: number, t: number) {
    const b = this.body, d = this.def, m = d.mass;
    const tr = b.translation(), lv = b.linvel(), av = b.angvel();
    this.position.set(tr.x, tr.y, tr.z);
    const q = this.quaternion;
    const fwd = _f.set(0, 0, 1).applyQuaternion(q), right = _r.set(1, 0, 0).applyQuaternion(q), up = _u.set(0, 1, 0).applyQuaternion(q);
    this.yaw = Math.atan2(fwd.x, fwd.z);
    const vf = lv.x * fwd.x + lv.y * fwd.y + lv.z * fwd.z, vr = lv.x * right.x + lv.y * right.y + lv.z * right.z;
    this.speed = vf;
    const asp = Math.abs(vf);
    b.resetForces(false); b.resetTorques(false);

    // ---- impacts ----
    const dv = _v.set(lv.x - this.prevV.x, lv.y - this.prevV.y, lv.z - this.prevV.z).length();
    this.prevV.set(lv.x, lv.y, lv.z);
    this.hitCd -= dt;
    if (dv > 8 && !this.wreck && this.hitCd <= 0) {
      this.hitCd = 0.6;
      this.health -= Math.min(30, (dv - 8) * 2); // hurts, never one-shots
      if (this.driver === 'player') this.game.shake += Math.min(0.15, dv * 0.01);
      (this.game as any).fx?.emit?.('sparks', this.position, { count: 6 });
    }

    // Far moored boats nobody can see: hold the mooring pose with one aggregate lift instead of 4-point wave sampling.
    const pp = this.game.player?.position;
    const farMoored = !this.driver && this.moored && !this.wreck && !this.script && !!pp && (pp.x - tr.x) * (pp.x - tr.x) + (pp.z - tr.z) * (pp.z - tr.z) > 150 * 150;
    if (farMoored) {
      this.planing = 0; this.slam = 0; this.sub = 1; this.grounded = 4; this.aground = false;
      this.strandedT = Math.max(0, this.strandedT - dt * 2); this.wedgedT = Math.max(0, this.wedgedT - dt * 2);
      _F.x = 0; _F.y = Math.min(m * G * 1.4, Math.max(0, m * G * (1 + (waterHeight(tr.x, tr.z, t) - 0.25 - tr.y) / 0.25) - lv.y * m * 12)); _F.z = 0;
      const dx = this.home.x - tr.x, dz = this.home.z - tr.z, dist = Math.hypot(dx, dz);
      const f = Math.min(m * 9, m * 1.4 * dist);
      _F.x = (dx / Math.max(dist, 0.01)) * f - lv.x * m * 0.9; _F.z = (dz / Math.max(dist, 0.01)) * f - lv.z * m * 0.9;
      b.addForce(_F, true);
      let e = this.homeYaw - this.yaw; e = Math.atan2(Math.sin(e), Math.cos(e));
      _T.x = -av.x * m * 1.5; _T.y = m * (3.5 * e) * (this.hl * 0.3) - av.y * m * 2; _T.z = -av.z * m * 1.5;
      b.addTorque(_T, true);
      this.prevSub = 1;
      return;
    }

    // ---- buoyancy: spring + damper at four hull points against the wave surface ----
    const planeLift = Math.min(1, Math.max(0, (asp - 7) / 12)) * 0.32;
    this.planing = planeLift / 0.32;
    const kPt = (m * G) / (4 * 0.25) * (this.wreck ? 0.2 : 1), cPt = m * 4.2;
    let subN = 0, slam = 0;
    const sea = Math.abs(waterLevelAt(tr.x, tr.z) - SEA_Y) < 0.3;
    for (const [sx, sz] of PTS) {
      const lx = sx * this.hw * 0.8, lz = sz * this.hl * 0.8;
      _p.set(lx, 0, lz).applyQuaternion(q);
      const px = tr.x + _p.x, py = tr.y + _p.y, pz = tr.z + _p.z;
      const surf = waterHeight(px, pz, t);
      const depth = surf - py - planeLift;
      if (depth <= 0) continue;
      subN++;
      // damp against the *relative* vertical speed so the hull follows the swell instead of fighting it
      const hv = sea ? (waterHeight(px, pz, t + 0.04) - surf) / 0.04 : 0;
      const pvy = lv.y + av.z * _p.x - av.x * _p.z; // vertical speed of the point (omega x r).y
      if (sz > 0) slam = Math.max(slam, hv - pvy);
      const F = Math.min(m * G * 0.9, Math.max(0, kPt * Math.min(depth, 0.7) - cPt * (pvy - hv)));
      _F.x = 0; _F.y = F; _F.z = 0; _P.x = px; _P.y = py; _P.z = pz;
      b.addForceAtPoint(_F, _P, true);
    }
    this.slam = slam;
    this.sub = subN / 4;
    const sub = this.sub;

    // ---- water drag: strong lateral, light forward, mild vertical/roll damping handled by angular damping ----
    const latK = 3.2 + (this.input.brake ? 3 : 0);
    const vmax = d.top * 1.05, lin0 = m * 0.03;
    const quad = Math.max(0, (d.thrust * (1 - (d.top / vmax) ** 2) - lin0 * d.top) / (d.top * d.top)), lin = lin0 * (this.input.brake ? 6 : 1);
    const fdrag = -(lin + quad * asp) * vf * sub, ldrag = -m * latK * vr * sub;
    let hx = fwd.x * fdrag + right.x * ldrag, hz = fwd.z * fdrag + right.z * ldrag;
    // beached / grounded: heavy friction
    const seabed = this.game.city.heightAt(tr.x, tr.z);
    this.grounded = sub > 0.2 ? 4 : 0;
    const aground = seabed > tr.y - 0.14; // hull collider bottom is ~0.10 below the body origin
    this.aground = aground;
    if (aground) {
      hx -= lv.x * m * 0.9; hz -= lv.z * m * 0.9;
      if (asp < 1.5) this.strandedT += dt;
      // auto-refloat: after 3 s stuck, nudge toward the deepest direction
      if (this.strandedT > 3) {
        if (t > this.nudgeAt) {
          this.nudgeAt = t + 0.6;
          let best = -9, bx = 0, bz = 1;
          for (let k = 0; k < 8; k++) {
            const a = (k / 8) * Math.PI * 2, sx = tr.x + Math.sin(a) * 12, sz = tr.z + Math.cos(a) * 12;
            const dp = waterLevelAt(sx, sz) - this.game.city.heightAt(sx, sz);
            if (dp > best) { best = dp; bx = Math.sin(a); bz = Math.cos(a); }
          }
          this.nudge.set(bx, 0, bz);
        }
        hx += this.nudge.x * m * 6; hz += this.nudge.z * m * 6;
      }
    } else this.strandedT = Math.max(0, this.strandedT - dt * 2);
    // wedged against a wall / pier base: S must always back away, whatever the buoyancy state is doing
    if (this.driver && !this.wreck && Math.abs(this.input.throttle) > 0.3 && asp < 0.6) this.wedgedT += dt; else this.wedgedT = Math.max(0, this.wedgedT - dt * 2);
    if (this.wedgedT > 0.8 && this.input.throttle < 0) {
      const fl0 = Math.hypot(fwd.x, fwd.z) || 1;
      hx -= (fwd.x / fl0) * m * 9; hz -= (fwd.z / fl0) * m * 9;
      if (up.y < 0.5) { _T.x = -up.z * m * 10; _T.y = 0; _T.z = up.x * m * 10; b.addTorque(_T, true); }
    }
    _F.x = hx; _F.y = 0; _F.z = hz;
    b.addForce(_F, true);

    // ---- thrust at the stern ----
    if (this.driver && !this.wreck && sub > 0.3) {
      const thr = this.input.throttle, boost = this.input.boost ? 1.5 : 1;
      let T = 0;
      if (thr > 0) { const vm = d.top * 1.05 * (boost > 1 ? 1.2 : 1); T = thr * d.thrust * boost * Math.max(0, 1 - (vf / vm) ** 2); }
      else if (thr < 0) T = thr * d.thrust * 0.4 * Math.max(0, 1 + vf / (d.top * 0.3));
      if (aground) T *= thr < 0 ? 2.5 : 0.6;
      if (this.input.brake && thr === 0) T = -Math.sign(vf) * Math.min(asp * m * 1.5, d.thrust * 0.5);
      const fl = Math.hypot(fwd.x, fwd.z) || 1;
      this.local(0, -0.2, -this.hl, _p);
      _F.x = (fwd.x / fl) * T * sub; _F.y = 0; _F.z = (fwd.z / fl) * T * sub; _P.x = _p.x; _P.y = _p.y; _P.z = _p.z;
      b.addForceAtPoint(_F, _P, true);
      // rudder: yaw rate follows speed (reverses when going astern)
      const maxTurn = d.jet ? 2.3 / (1 + asp * 0.028) : 1.25 / (1 + asp * 0.05);
      let eff = Math.min(1, asp / 4) * (vf >= 0 ? 1 : -1);
      if (aground && Math.abs(eff) < 0.8) eff = thr < 0 ? -0.8 : 0.8; // can always pivot when stuck
      const target = -this.input.steer * maxTurn * eff;
      const wy = av.y + (target - av.y) * Math.min(1, (d.jet ? 6 : 3.2) * dt) * sub;
      _T.x = av.x; _T.y = wy; _T.z = av.z; b.setAngvel(_T, true); av.y = wy;
      // planing trim: bow rides up at speed
      const trim = -m * asp * 0.045 * this.hl * this.hl * this.planing;
      _T.x = right.x * trim; _T.y = 0; _T.z = right.z * trim; b.addTorque(_T, true);
      // lean into the turn
      const lk = (d.jet ? 0.1 : -0.5) * this.input.steer * asp * m;
      _T.x = fwd.x * lk; _T.y = 0; _T.z = fwd.z * lk; b.addTorque(_T, true);
    }
    // self-righting when capsized
    if (up.y < 0.85 && !this.wreck) {
      const k = m * 28 * (1 - up.y);
      _T.x = -up.z * k; _T.y = 0; _T.z = up.x * k; b.addTorque(_T, true);
    }

    // airborne off a crest: level out so landings are flat (no bounce-flip)
    if (sub < 0.5 && !this.wreck && up.y > 0.1) {
      const k = m * 9 * (1 - sub);
      _T.x = -up.z * k; _T.y = 0; _T.z = up.x * k; b.addTorque(_T, true);
      _T.x = av.x * 0.97; _T.y = av.y; _T.z = av.z * 0.97; b.setAngvel(_T, true);
    }
    // mooring lines: undisturbed boats hold station and heading, so a storm swell rocks them but doesn't carry them off
    if (!this.driver && this.moored && !this.wreck) {
      const dx = this.home.x - tr.x, dz = this.home.z - tr.z, dist = Math.hypot(dx, dz);
      if (dist < 70) {
        const f = Math.min(m * 9, m * 1.4 * dist);
        _F.x = (dx / Math.max(dist, 0.01)) * f - lv.x * m * 0.9; _F.y = 0; _F.z = (dz / Math.max(dist, 0.01)) * f - lv.z * m * 0.9;
        b.addForce(_F, true);
        let e = this.homeYaw - this.yaw; e = Math.atan2(Math.sin(e), Math.cos(e));
        _T.x = 0; _T.y = m * (3.5 * e) * (this.hl * 0.3) - av.y * m * 2; _T.z = 0; b.addTorque(_T, true);
      }
    }

    // ---- water entry splash ----
    if (this.prevSub < 0.2 && sub >= 0.3 && lv.y < -4) this.game.bus.emit('splash', { position: this.position.clone().setY(waterLevelAt(this.position.x, this.position.z)), speed: -lv.y });
    this.prevSub = sub;
  }

  /** visual sync (per frame). */
  syncMesh(_dt: number) {
    const t = this.body.translation(), r = this.body.rotation(); const l = this.body.linvel(), L = LEAD.t; // where it is now, like the cars (FrameLead.ts)
    t.x += l.x * L; t.y += l.y * L; t.z += l.z * L;
    this.root.position.set(t.x, t.y, t.z);
    this.root.quaternion.set(r.x, r.y, r.z, r.w);
    this.position.set(t.x, t.y, t.z);
    // idle bob / roll (visual only), fades out with speed
    const tm = this.game.time, k = 1 - Math.min(1, Math.abs(this.speed) / 6);
    const lt = this.driver ? this.input.steer * Math.min(1, Math.abs(this.speed) / 10) * (this.def.jet ? 0.55 : -0.07) : 0;
    this.visLean += (lt - this.visLean) * 0.12;
    this.vis.rotation.z = Math.sin(tm * 0.9 + this.phase) * 0.03 * k + this.visLean;
    this.vis.rotation.x = Math.sin(tm * 0.7 + this.phase * 1.7) * 0.015 * k;
    this.vis.position.y = Math.sin(tm * 1.3 + this.phase) * 0.02 * k;
  }

  /** put back at the mooring */
  reset() {
    const b = this.body;
    b.setTranslation({ x: this.home.x, y: waterLevelAt(this.home.x, this.home.z) + 0.1, z: this.home.z }, true);
    b.setRotation({ x: 0, y: Math.sin(this.homeYaw / 2), z: 0, w: Math.cos(this.homeYaw / 2) }, true);
    b.setLinvel({ x: 0, y: 0, z: 0 }, true); b.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.health = this.maxHealth; this.wreck = false; this.wreckT = 0; this.strandedT = 0;
    this.root.visible = true;
  }

  dispose() {
    this.game.gfx.scene.remove(this.root);
    this.game.world.removeRigidBody(this.body);
  }
}

/** Pooled foam wake: additive white blobs on the water that expand and fade (dark = transparent under additive blending). */
export class Wake {
  mesh: THREE.InstancedMesh;
  private age: Float32Array; private life: Float32Array; private size: Float32Array; private str: Float32Array;
  private px: Float32Array; private pz: Float32Array; private py: Float32Array; private vx: Float32Array; private vz: Float32Array; private grow: Float32Array;
  private head = 0;
  private m = new THREE.Matrix4(); private c = new THREE.Color();
  private _s = new THREE.Vector3(); private _pos = new THREE.Vector3(); private _qq = new THREE.Quaternion();
  constructor(scene: THREE.Scene, public cap = 700) {
    // broken foam: many small flecks, thinning out towards the rim (one smooth disc looked like a white ball from close by)
    const cv = document.createElement('canvas'); cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let n = 0; n < 420; n++) {
      const a = rnd() * Math.PI * 2, q = Math.pow(rnd(), 0.62), r = q * 56, w = 1.2 + rnd() * 5.5 * (1 - q * 0.6);
      g.fillStyle = `rgba(255,255,255,${(0.1 + 0.42 * rnd() * (1 - q)).toFixed(3)})`;
      g.beginPath(); g.ellipse(64 + Math.cos(a) * r, 64 + Math.sin(a) * r, w * 1.7, w * 0.7, rnd() * Math.PI, 0, Math.PI * 2); g.fill();
    }
    const tex = new THREE.CanvasTexture(cv);
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 3;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < cap; i++) { this.mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0)); this.mesh.setColorAt(i, this.c.setScalar(0)); }
    this.age = new Float32Array(cap).fill(99); this.life = new Float32Array(cap).fill(1);
    this.size = new Float32Array(cap); this.str = new Float32Array(cap);
    this.px = new Float32Array(cap); this.pz = new Float32Array(cap); this.py = new Float32Array(cap);
    this.vx = new Float32Array(cap); this.vz = new Float32Array(cap); this.grow = new Float32Array(cap).fill(1);
    scene.add(this.mesh);
  }
  /** vx,vz = drift (m/s) so spawned pairs open into a V (Kelvin wedge); grow = size growth multiplier */
  spawn(x: number, y: number, z: number, size: number, life: number, strength: number, vx = 0, vz = 0, grow = 1) {
    if (!(isFinite(x) && isFinite(y) && isFinite(z) && isFinite(size) && isFinite(strength) && isFinite(vx) && isFinite(vz))) { (globalThis as any).__game?.errors?.push?.('Wake.spawn non-finite'); return; }
    const i = this.head; this.head = (this.head + 1) % this.cap;
    this.age[i] = 0; this.life[i] = life; this.size[i] = size; this.str[i] = strength; this.px[i] = x; this.py[i] = y; this.pz[i] = z; this.vx[i] = vx; this.vz[i] = vz; this.grow[i] = grow;
  }
  update(dt: number) {
    for (let i = 0; i < this.cap; i++) {
      if (this.age[i] >= this.life[i]) { if (this.age[i] < 98) { this.age[i] = 99; this.mesh.setMatrixAt(i, this.m.makeScale(0, 0, 0)); } continue; }
      this.age[i] += dt;
      const k = Math.min(1, this.age[i] / this.life[i]); // k>1 on the last step made pow(1-k,1.6) NaN -> NaN in the HDR buffer -> black frames
      const s = this.size[i] * (0.6 + 1.9 * this.grow[i] * Math.sqrt(k));
      this.px[i] += this.vx[i] * dt; this.pz[i] += this.vz[i] * dt;
      const sy = waterHeight(this.px[i], this.pz[i], 0) + 0.05;
      this.m.compose(this._pos.set(this.px[i], sy, this.pz[i]), this._qq.set(0, Math.sin(i * 1.3), 0, Math.cos(i * 1.3)), this._s.set(s, 1, s));
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.setColorAt(i, this.c.setScalar(this.str[i] * Math.pow(Math.max(0, 1 - k), 1.6) * 0.55));
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
