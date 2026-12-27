import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { Game } from '../core/Game';
import type { Building } from '../world/City';
import { globalUniforms } from '../render/Gfx';
import { POLICE_V2 } from './FireDirector';
import { GETAWAY_V2, roofed, stowed } from './PoliceTactics';
import { buildHeli, animateHeli, charHeli, type HeliModel, type Livery } from '../entities/Aircraft';

/** the light on a car: how hard it can be swung (m/s2), m from its middle at which the car is lost / found */
const K_ACC = 8, K_LIT = 10, K_FIND = 9;
export const HELI_SOUND = '/assets/audio/oga/vehicle/helicopter.mp3';
const _a = new THREE.Vector3(), _b = new THREE.Vector3();

/** Anything shootable that is not a physics body: player weapons look at `game.airTargets`. */
export interface ShootTarget {
  hitscan(origin: THREE.Vector3, dir: THREE.Vector3, max: number): { point: THREE.Vector3; dist: number; target: ShootTarget } | null;
  damage(amount: number, dir?: THREE.Vector3): void;
}

/** Top of the tallest building overlapping a circle of radius r around (x,z); 0 when clear. */
export function clearance(bs: Building[], x: number, z: number, r: number): number {
  let top = 0;
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i];
    if (Math.abs(b.x - x) < b.w / 2 + r && Math.abs(b.z - z) < b.d / 2 + r && b.h + 0.18 > top) top = b.h + 0.18;
  }
  return top;
}

/** Line of sight blocked only by fixed colliders (same approach as Wanted.canSee). */
export function losClear(game: Game, from: THREE.Vector3, to: THREE.Vector3): boolean {
  _b.subVectors(to, from);
  const len = _b.length();
  if (len < 1) return true;
  _b.multiplyScalar(1 / len);
  const hit = game.world.castRay(new RAPIER.Ray(from, _b), len - 0.5, true, undefined, undefined, undefined, undefined, (c) => { const p = c.parent(); return !p || p.isFixed(); });
  return !hit;
}

const _down = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
const standing = (c: RAPIER.Collider) => { const p = c.parent(); return !p || p.isFixed(); };
/** height of the road, roof or bridge under a point; null when there is nothing within 12 m */
function floorUnder(game: Game, p: THREE.Vector3): number | null {
  _down.origin.x = p.x; _down.origin.y = p.y + 0.6; _down.origin.z = p.z;
  const hit = game.world.castRay(_down, 12, true, undefined, undefined, undefined, undefined, standing);
  return hit ? _down.origin.y - hit.timeOfImpact : null;
}
const LOW_DISC = typeof location === 'undefined' || !/[?&]helidisc=0\b/.test(location.search); // ?helidisc=0: the old height

export function rayHitSphere(o: THREE.Vector3, d: THREE.Vector3, c: THREE.Vector3, r: number): number {
  const mx = o.x - c.x, my = o.y - c.y, mz = o.z - c.z;
  const b = mx * d.x + my * d.y + mz * d.z, cc = mx * mx + my * my + mz * mz - r * r;
  if (cc > 0 && b > 0) return -1;
  const disc = b * b - cc;
  if (disc < 0) return -1;
  return Math.max(0, -b - Math.sqrt(disc));
}

/** Kicks up dust on the ground below a low-flying heli. */
export function rotorWash(game: Game, pos: THREE.Vector3, ground: number, dt: number, acc: { t: number }) {
  const h = pos.y - ground;
  if (h > 30) return;
  acc.t -= dt;
  if (acc.t > 0) return;
  acc.t = 0.07;
  const fx = (game as any).fx;
  if (!fx?.emit) return;
  const k = 1 - h / 30;
  for (let i = 0; i < 2; i++) {
    const a = Math.random() * 6.283, r = 2 + Math.random() * (5 + h * 0.3);
    fx.emit('dust', _a.set(pos.x + Math.cos(a) * r, ground, pos.z + Math.sin(a) * r), { count: 1 + Math.round(2 * k), vel: _b.set(Math.cos(a) * 8, 0, Math.sin(a) * 8) });
  }
}

/** Positional rotor loop that retries until the audio context is unlocked. */
export class RotorSound {
  private h: any = null;
  private retry = 0;
  update(game: Game, pos: THREE.Vector3, vol: number, rate: number, dt: number) {
    const eng = (game as any).audio?.eng;
    if (!eng?.loop) return;
    if (!this.h?.alive) {
      this.retry -= dt;
      if (this.retry > 0) return;
      this.retry = 1;
      this.h = eng.loop(HELI_SOUND, { volume: 0, rate, position: pos });
      if (!this.h?.alive) return;
    }
    const d = pos.distanceTo(game.gfx.camera.position);
    const f = Math.max(0, 1 - d / 300);
    this.h.setPosition(pos);
    this.h.setVolume(vol * f * f, 0.12);
    this.h.setRate(rate, 0.12);
  }
  stop() { this.h?.stop?.(); this.h = null; }
}

// ---------------------------------------------------------------------------------------------------------------------
const CONE_VS = /* glsl */ `
varying vec3 vN; varying vec3 vV; varying float vZ; varying float vDist;
void main(){
  vZ = position.z;
  vN = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDist = length(mv.xyz);
  vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;
const CONE_FS = /* glsl */ `
uniform float uNight; uniform float uK; uniform vec3 uColor;
varying vec3 vN; varying vec3 vV; varying float vZ; varying float vDist;
void main(){
  float f = abs(dot(normalize(vN), normalize(vV)));
  float a = pow(f, 1.7) * (1.0 - vZ * 0.5) * mix(0.05, 0.11, uNight) * uK;
  a *= smoothstep(3.0, 16.0, vDist);
  gl_FragColor = vec4(uColor * (1.0 + uNight), a);
}`;
const DISC_VS = /* glsl */ `varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`;
const DISC_FS = /* glsl */ `
uniform float uNight; uniform float uK; uniform vec3 uColor; varying vec2 vP;
void main(){
  float r = length(vP);
  float fill = smoothstep(1.0, 0.86, r) * (0.62 + 0.38 * smoothstep(0.9, 0.1, r)); // an even patch with an edge the eye finds, a little brighter in the middle
  float rim = smoothstep(0.80, 0.90, r) * smoothstep(1.0, 0.93, r);
  gl_FragColor = vec4(uColor, (fill * mix(0.10, 0.11, uNight) + rim * mix(0.05, 0.15, uNight)) * uK);
}`;

/** Volumetric cone + bright ground disc. */
export class SearchBeam {
  cone: THREE.Mesh; disc: THREE.Mesh;
  private cm: THREE.ShaderMaterial; private dm: THREE.ShaderMaterial;
  static readonly HALF = 0.115;
  /** height of the ground under whoever is followed. The disc lies there: `to` is the middle of a car, and at that height the disc cut through the car like a sheet of mist */
  floor: number | null = null;
  constructor(private scene: THREE.Scene) {
    const mk = (vs: string, fs: string) => new THREE.ShaderMaterial({
      vertexShader: vs, fragmentShader: fs, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      uniforms: { uNight: globalUniforms.uNight, uK: { value: 1 }, uColor: { value: new THREE.Color(0.8, 0.9, 1.0) } },
    });
    this.cm = mk(CONE_VS, CONE_FS); this.dm = mk(DISC_VS, DISC_FS);
    this.cone = new THREE.Mesh(new THREE.CylinderGeometry(0, 1, 1, 28, 1, true).translate(0, -0.5, 0).rotateX(-Math.PI / 2), this.cm);
    this.disc = new THREE.Mesh(new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2), this.dm);
    this.cone.frustumCulled = this.disc.frustumCulled = false;
    this.cone.renderOrder = this.disc.renderOrder = 8;
    scene.add(this.cone, this.disc);
  }
  set visible(v: boolean) { this.cone.visible = this.disc.visible = v; }
  /** `eye` = camera: from inside the beam the cone would veil the whole picture, so it thins out there */
  update(from: THREE.Vector3, to: THREE.Vector3, k: number, eye?: THREE.Vector3) {
    const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
    const len = Math.hypot(dx, dy, dz);
    this.cone.position.copy(from);
    this.cone.lookAt(to);
    const r = len * Math.tan(SearchBeam.HALF);
    this.cone.scale.set(r, r, len);
    this.disc.position.set(to.x, (this.floor ?? to.y) + 0.07, to.z);
    const hl = Math.hypot(dx, dz) || 1;
    const stretch = Math.min(3.2, len / Math.max(8, Math.abs(dy)));
    this.disc.rotation.y = Math.atan2(dx / hl, dz / hl);
    const pr = THREE.MathUtils.clamp(r, 7, 9); this.disc.scale.set(pr, 1, pr * Math.min(1.25, stretch)); // the patch is as big as what counts as lit (K_FIND, K_LIT), whatever the height
    let ck = k;
    if (eye) {
      const t = THREE.MathUtils.clamp(((eye.x - from.x) * dx + (eye.y - from.y) * dy + (eye.z - from.z) * dz) / (len * len || 1), 0, 1);
      const off = Math.hypot(eye.x - from.x - dx * t, eye.y - from.y - dy * t, eye.z - from.z - dz * t), rr = Math.max(1, r * t);
      ck = k * THREE.MathUtils.smoothstep(off / rr, 1.05, 2.0); // inside: nothing at all
    }
    this.cm.uniforms.uK.value = ck; this.dm.uniforms.uK.value = k;
  }
  dispose() {
    this.scene.remove(this.cone, this.disc);
    this.cone.geometry.dispose(); this.disc.geometry.dispose(); this.cm.dispose(); this.dm.dispose();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
export type HeliState = 'fly' | 'dying' | 'wreck' | 'done';

/** One police helicopter: kinematic orbit flight, searchlight beam, door gunner, destructible. */
export class PoliceHeli implements ShootTarget {
  model: HeliModel;
  beam: SearchBeam;
  pos = new THREE.Vector3();
  vel = new THREE.Vector3();
  yaw = 0; pitch = 0; roll = 0;
  state: HeliState = 'fly';
  health = 350;
  readonly maxHealth = 350;
  /** true while it has clear line of sight to the player (this is what suppresses heat decay) */
  sees = false;
  leaving = false;
  beamPt = new THREE.Vector3(); private beamV = new THREE.Vector3();
  lamp = new THREE.Vector3();
  private dir = Math.random() < 0.5 ? 1 : -1;
  private radius = 48 + Math.random() * 10;
  private baseAlt = 46 + Math.random() * 14;
  private alt = 70;
  private yawRate = 0;
  private losT = 0; private clearT = 0; private clearTop = 0;
  private lastKnown = new THREE.Vector3();
  private searchA = Math.random() * 6;
  private fireCd = 2; private burst = 0; private burstT = 0;
  private sound = new RotorSound();
  private wash = { t: 0 };
  private wreckT = 40; private dyingT = 0; private spinRate = 2;
  private fxT = 0;
  private t0 = Math.random() * 50;

  constructor(private game: Game, from: THREE.Vector3, public onDown: (h: PoliceHeli) => void) {
    this.model = buildHeli('police');
    this.beam = new SearchBeam(game.gfx.scene);
    game.gfx.scene.add(this.model.group);
    this.pos.copy(from);
    const pp = game.player.position;
    this.vel.set(pp.x - from.x, 0, pp.z - from.z).setLength(50);
    this.yaw = Math.atan2(this.vel.x, this.vel.z);
    this.lastKnown.copy(pp);
    this.beamPt.copy(pp);
    this.alt = from.y;
    this.sync();
  }

  get alive() { return this.state === 'fly'; }

  /** for a filmed chase: lower and closer, so it is in the picture (roofs are still cleared by 15 m) */
  low() { this.radius = 38; this.baseAlt = 30; }

  private sync() {
    const g = this.model.group;
    g.position.copy(this.pos);
    g.rotation.set(this.pitch, this.yaw, this.roll, 'YXZ');
    g.updateMatrixWorld(true);
    this.lamp.copy(this.model.lampPos).applyMatrix4(g.matrixWorld);
  }

  update(dt: number, level: number) {
    const game = this.game;
    if (this.state === 'fly') this.fly(dt, level);
    else if (this.state === 'dying') this.dying(dt);
    else if (this.state === 'wreck') this.burn(dt);
    this.sync();
    const spin = this.state === 'fly' ? 1 : this.state === 'dying' ? Math.max(0.35, 1 - this.dyingT * 0.2) : 0;
    animateHeli(this.model, spin, game.time + this.t0, dt);
    if (this.state === 'fly' || this.state === 'dying') {
      const sp = Math.hypot(this.vel.x, this.vel.z);
      this.sound.update(game, this.pos, 1.0, 0.88 + sp * 0.004 + (this.state === 'dying' ? -0.15 : 0), dt);
    } else this.sound.stop();
  }

  /** the player is under a roof */
  private roof = false;
  private fly(dt: number, level: number) {
    const game = this.game, pp = game.player.position, bs = game.city.buildings;
    const pv = game.player.vehicle;
    const pvx = pv ? pv.body.linvel().x : game.player.velocity.x, pvz = pv ? pv.body.linvel().z : game.player.velocity.z;
    const wn = (game as any).wanted, chase = GETAWAY_V2 && POLICE_V2 && !!pv && level > 0 && !this.leaving, c = chase && !this.sees && wn?.lastKnown ? wn.lastKnown as THREE.Vector3 : pp; // out of the light: it circles over the last sighting
    const rx = this.pos.x - c.x, rz = this.pos.z - c.z;
    const r = Math.hypot(rx, rz) || 1;
    const ang = Math.atan2(rz, rx);
    // --- desired horizontal velocity: tangent orbit + radius hold, blended into a direct run when far
    const vOrb = 22;
    const tx = -Math.sin(ang) * this.dir, tz = Math.cos(ang) * this.dir;
    const inward = THREE.MathUtils.clamp((r - this.radius) * 0.6, -vOrb, vOrb);
    let dx = tx * vOrb - (rx / r) * inward + pvx * (c === pp ? 0.95 : 0), dz = tz * vOrb - (rz / r) * inward + pvz * (c === pp ? 0.95 : 0);
    const w = THREE.MathUtils.smoothstep(r, this.radius * 1.6, this.radius * 3.5);
    dx += (-rx / r * 58 - dx) * w; dz += (-rz / r * 58 - dz) * w;
    if (this.leaving) { dx = (rx / r) * 62; dz = (rz / r) * 62; }
    const dl = Math.hypot(dx, dz);
    if (dl > 64) { dx *= 64 / dl; dz *= 64 / dl; }
    let ex = dx - this.vel.x, ez = dz - this.vel.z;
    const el = Math.hypot(ex, ez), maxA = 16 * dt;
    if (el > maxA) { ex *= maxA / el; ez *= maxA / el; }
    this.vel.x += ex; this.vel.z += ez;
    // --- altitude: stay above tall buildings along the path
    this.clearT -= dt;
    if (this.clearT <= 0) {
      this.clearT = 0.12;
      let top = clearance(bs, this.pos.x, this.pos.z, 24);
      for (const s of [1.6, 3.2]) top = Math.max(top, clearance(bs, this.pos.x + this.vel.x * s, this.pos.z + this.vel.z * s, 22));
      this.clearTop = top;
    }
    const wantAlt = Math.max(this.baseAlt + Math.max(0, pp.y - 5), this.clearTop + 15) + (this.leaving ? 40 : 0);
    const vy = THREE.MathUtils.clamp((wantAlt - this.pos.y) * 0.7, -7, 13);
    this.vel.y += (vy - this.vel.y) * Math.min(1, 3 * dt);
    this.pos.addScaledVector(this.vel, dt);
    const here = clearance(bs, this.pos.x, this.pos.z, 7);
    if (this.pos.y < here + 9) { this.pos.y = here + 9; if (this.vel.y < 0) this.vel.y = 0; }
    // --- attitude
    const sp = Math.hypot(this.vel.x, this.vel.z);
    if (sp > 4) {
      const want = Math.atan2(this.vel.x, this.vel.z);
      let d = want - this.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      const turn = d * Math.min(1, 2.2 * dt);
      this.yaw += turn;
      this.yawRate += (turn / Math.max(dt, 1e-3) - this.yawRate) * Math.min(1, 4 * dt);
    }
    const rollT = THREE.MathUtils.clamp(0.7 * Math.atan(-this.yawRate * sp / 9.8), -0.5, 0.5);
    this.roll += (rollT - this.roll) * Math.min(1, 3 * dt);
    this.pitch += (THREE.MathUtils.clamp(sp * 0.0075, 0, 0.4) - this.pitch) * Math.min(1, 2.5 * dt);
    rotorWash(game, this.pos, here, dt, this.wash);

    // --- vision: LOS to the player; suppresses heat decay
    this.losT -= dt;
    if (this.losT <= 0) {
      this.losT = 0.15;
      _a.set(this.pos.x, this.pos.y - 1.5, this.pos.z);
      _b.set(pp.x, pp.y + 0.9, pp.z);
      const dist = _a.distanceTo(_b);
      // once lost, it finds a hiding player again only with the searchlight on them (a car is easier to make out): stay out of the light
      const lit = Math.hypot(this.beamPt.x - pp.x, this.beamPt.z - pp.z);
      const found = chase ? (lit < (this.sees ? K_LIT : K_FIND) || (!!wn?.racing && dist < 170)) && !stowed(game) && !(wn?.disguised && !this.sees && Math.abs(pv!.speed) < 24) : !POLICE_V2 || (this.sees && !(game as any).wanted?.slipping) || Math.hypot(this.beamPt.x - pp.x, this.beamPt.z - pp.z) < 9 || (!!pv && dist < 130);
      this.roof = level > 0 && roofed(game);
      this.sees = dist < 230 && found && !this.roof && losClear(game, _a, _b);
    }
    const wanted = (game as any).wanted;
    if (this.sees) {
      this.lastKnown.copy(pp);
      // DOCUMENTED SIDE EFFECT: while any police heli has line of sight it counts as police visibility, so
      // Wanted.unseen is pinned to 0 (heat does not decay and the "evading" state never starts).
      if (wanted && wanted.level > 0) { if (wanted.sight) wanted.sight(); else wanted.unseen = 0; }
    }
    // --- searchlight tracking: lags behind the player; sweeps around the last known spot when lost
    if (chase) this.handLight(dt, pp, pvx, pvz, wn);
    else if (this.sees) _a.set(pp.x + pvx * 0.45, pp.y, pp.z + pvz * 0.45);
    else { this.searchA += dt * 1.1; _a.set(this.lastKnown.x + Math.cos(this.searchA) * 14, this.lastKnown.y, this.lastKnown.z + Math.sin(this.searchA * 0.8) * 14); }
    if (!chase) _b.subVectors(_a, this.beamPt); else _b.set(0, 0, 0);
    const bl = _b.length(), maxB = (this.sees ? 20 : 12) * dt;
    if (bl > 1e-4) this.beamPt.addScaledVector(_b, Math.min(bl, Math.max(maxB, bl * 2.5 * dt)) / bl);
    if (LOW_DISC && this.sees) this.beam.floor = floorUnder(this.game, pp) ?? this.beam.floor; // under the car, not under the light: there it would find benches and fences

    // --- door gunner (4+ stars)
    if ((this.game as any).policeFire === false) this.burst = 0;
    else if (level >= 4 && this.sees && !this.leaving) this.gunner(dt, level);
  }

  /**
   * A car chase: the light is turned by hand. It follows a car that holds its line at any speed, but it has weight: whoever brakes hard and turns off leaves it
   * for a moment, and it has to find them again round the last sighting (which the patrol cars pass on by radio).
   */
  private handLight(dt: number, pp: THREE.Vector3, vx: number, vz: number, wn: any) {
    const V = this.beamV, b = this.beamPt; let tx = pp.x, tz = pp.z, a = K_ACC;
    const told = this.sees || !!wn?.racing || (wn?.unseen ?? 9) < 0.5; // a patrol car has them in view and calls it in
    if (!told) { this.searchA += dt * 0.7; const k = wn?.lastKnown ?? this.lastKnown, u = Math.min(1, (wn?.unseen ?? 0) / 12), R = 12 + 45 * u; tx = k.x + Math.cos(this.searchA) * R; tz = k.z + Math.sin(this.searchA * 0.8) * R; vx = vz = 0; a = 9; }
    let ex = vx + (tx - b.x) * 1.6, ez = vz + (tz - b.z) * 1.6; const s = Math.hypot(ex, ez), top = told ? 48 : 20; if (s > top) { ex *= top / s; ez *= top / s; }
    ex -= V.x; ez -= V.z; const e = Math.hypot(ex, ez), m = a * dt; if (e > m) { ex *= m / e; ez *= m / e; }
    V.x += ex; V.z += ez; b.x += V.x * dt; b.z += V.z * dt; b.y = pp.y;
  }

  private gunner(dt: number, level: number) {
    const game = this.game, p = game.player, pp = p.position;
    const fx = (game as any).fx, flying = (game as any).flying;
    if (this.burst > 0) {
      this.burstT -= dt;
      if (this.burstT > 0) return;
      this.burstT = 0.075; this.burst--;
      const muzzle = _a.copy(this.model.muzzlePos).applyMatrix4(this.model.group.matrixWorld).clone();
      const d = muzzle.distanceTo(pp);
      const spd = p.vehicle ? Math.abs(p.vehicle.speed) : flying ? flying.speed ?? 0 : p.moveSpeed;
      const slow = 1 - Math.min(1, spd / 20);
      const hitP = THREE.MathUtils.clamp(0.08 + 0.3 * slow + (this.beamPt.distanceTo(pp) < 6 ? 0.06 : 0) + level * 0.01 - d * 0.0008, 0.03, 0.45);
      const hit = Math.random() < hitP;
      const to = new THREE.Vector3(pp.x, pp.y + 0.9, pp.z);
      if (hit) { to.x += (Math.random() - 0.5) * 0.6; to.z += (Math.random() - 0.5) * 0.6; }
      else { const a = Math.random() * 6.28, rr = 2.5 + Math.random() * 6; to.set(pp.x + Math.cos(a) * rr, 0.1, pp.z + Math.sin(a) * rr); }
      game.bus.emit('shot', { from: muzzle, to, weapon: 'smg', byPlayer: false, hit });
      fx?.emit?.('muzzle', muzzle, { dir: _b.subVectors(to, muzzle).normalize().clone() });
      if (hit) {
        if (p.vehicle) { p.vehicle.health -= 1.8; fx?.emit?.('sparks', to, { count: 5 }); }
        else if (flying) flying.damage?.(5);
        else game.hurtPlayer(3, 'shot from a helicopter');
      } else fx?.emit?.('bulletImpact', to, { dir: new THREE.Vector3(0, 1, 0) });
      return;
    }
    this.fireCd -= dt;
    if (this.fireCd <= 0) { this.burst = 5 + Math.floor(Math.random() * 4); this.fireCd = 1.8 + Math.random() * 1.6 - level * 0.12; this.burstT = 0; }
  }

  // ---- ShootTarget -------------------------------------------------------------------------------------------------
  private spheres(): [THREE.Vector3, number][] {
    const m = this.model.group.matrixWorld;
    return [[new THREE.Vector3(0, 0.1, 0.2).applyMatrix4(m), 2.2], [new THREE.Vector3(0, 0.5, -3.4).applyMatrix4(m), 1.1], [new THREE.Vector3(0, 2.0, -0.4).applyMatrix4(m), 1.0]];
  }
  hitscan(origin: THREE.Vector3, dir: THREE.Vector3, max: number) {
    if (this.state !== 'fly' && this.state !== 'dying') return null;
    let best = Infinity;
    for (const [c, r] of this.spheres()) { const d = rayHitSphere(origin, dir, c, r); if (d >= 0 && d < best) best = d; }
    if (best > max) return null;
    return { point: origin.clone().addScaledVector(dir, best), dist: best, target: this as ShootTarget };
  }
  damage(amount: number, dir?: THREE.Vector3) {
    if (this.state !== 'fly') return;
    this.health -= amount;
    (this.game as any).fx?.emit?.('sparks', this.pos, { dir });
    if (this.health <= 0) this.destroy();
  }
  /** rocket / explosion splash */
  blast(at: THREE.Vector3, radius: number) {
    if (this.state !== 'fly') return;
    const d = this.pos.distanceTo(at);
    if (d < radius) this.damage(120 + 330 * (1 - d / radius));
  }

  private destroy() {
    this.state = 'dying';
    this.dyingT = 0;
    this.spinRate = 3;
    this.beam.visible = false;
    this.sees = false;
  }

  private dying(dt: number) {
    const game = this.game, fx = (game as any).fx;
    this.dyingT += dt;
    this.spinRate = Math.min(9, this.spinRate + dt * 3);
    this.yaw += this.spinRate * dt;
    this.pitch += (0.45 - this.pitch) * Math.min(1, dt);
    this.roll += (Math.sin(this.dyingT * 3) * 0.5 - this.roll) * Math.min(1, 2 * dt);
    this.vel.y = Math.max(-38, this.vel.y - 15 * dt);
    this.vel.x *= Math.exp(-0.35 * dt); this.vel.z *= Math.exp(-0.35 * dt);
    this.pos.addScaledVector(this.vel, dt);
    this.fxT -= dt;
    if (this.fxT <= 0) {
      this.fxT = 0.035;
      const e = _a.copy(this.model.enginePos).applyMatrix4(this.model.group.matrixWorld);
      fx?.emit?.('fire', e); fx?.emit?.('engineSmoke', e, { damage: 1 });
    }
    const gy = clearance(game.city.buildings, this.pos.x, this.pos.z, 2.5);
    if (this.pos.y - 1.5 <= gy) this.crash(gy);
  }

  private crash(gy: number) {
    const game = this.game;
    this.pos.y = gy + 1.5;
    this.state = 'wreck';
    this.wreckT = 40;
    this.vel.set(0, 0, 0);
    this.pitch = 0.25; this.roll = 0.45;
    charHeli(this.model);
    const at = this.pos.clone();
    const dmg = (game as any).damage;
    if (dmg?.explode) dmg.explode(at, 15, 1.2);
    else game.bus.emit('explosion', { position: at, radius: 15 });
    (game as any).wanted?.addHeat?.(120);
    game.bus.emit('cash', { amount: 1500, reason: 'police helicopter down' });
    game.bus.emit('toast', { big: 'CHOPPER DOWN', small: '+$1500' });
    this.onDown(this);
  }

  private burn(dt: number) {
    this.wreckT -= dt;
    this.fxT -= dt;
    const fx = (this.game as any).fx;
    if (this.fxT <= 0 && this.wreckT > 4) {
      this.fxT = 0.09;
      const k = Math.min(1, this.wreckT / 15);
      _a.set(this.pos.x + (Math.random() - 0.5) * 2.5, this.pos.y + 0.4, this.pos.z + (Math.random() - 0.5) * 2.5);
      fx?.emit?.('fire', _a, { intensity: 0.4 + k * 0.7 }); if (Math.random() < 0.5) fx?.emit?.('engineSmoke', _a, { damage: 1 });
    }
    if (this.wreckT <= 0) this.state = 'done';
  }

  /** per-frame beam visuals; light is driven by the system for the one active heli */
  updateBeam(k: number) {
    const on = this.state === 'fly';
    this.beam.visible = on;
    if (on) { this.beam.update(this.lamp, this.beamPt, k, this.game.gfx.camera.position); if (this.roof && Math.hypot(this.beamPt.x - this.game.player.position.x, this.beamPt.z - this.game.player.position.z) < 9) this.beam.disc.visible = false; } // no patch of light under a roof
    this.model.glows.lamp.visible = on;
  }

  dispose() {
    this.sound.stop();
    this.beam.dispose();
    this.game.gfx.scene.remove(this.model.group);
    this.model.dispose();
  }
}

export type { Livery };
