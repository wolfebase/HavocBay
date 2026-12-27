import { markers } from './InstancedMarkers';
import { beamCalm, IDLE_H, IDLE_R } from '../render/BeamCalm';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { City } from '../world/City';
import { SEA_Y } from '../entities/Boat';
import { LoopSound } from '../entities/Plane';
import { craftUi } from './Boats';

// ---- tuning ----------------------------------------------------------------------------------------------------
const START_AGL = 25;      // start skydiving when falling from more than this above ground (m)
const DEPLOY_AGL = 45;     // auto-deploy below this (m)
const TERMINAL = 55;       // freefall terminal speed (m/s)
const DRIFT = 14;          // freefall horizontal speed (m/s)
const SINK = 5, FLARE_SINK = 2.2, GLIDE = 9, GLIDE_FAST = 11.5, GLIDE_FLARE = 3.2, TURN = 1.15;
const G = 24;              // Player.fixedUpdate subtracts 24 m/s^2 each second from velocity.y
const BASE_RADIUS = 15;    // base-jump ground target radius (m)

const clamp = THREE.MathUtils.clamp;
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
type State = 'none' | 'free' | 'chute' | 'collapse';

interface Spot { x: number; z: number; roofY: number; tx: number; tz: number; ring: THREE.Mesh; beam: THREE.Mesh; tgt: THREE.Mesh }

/**
 * Freefall + parachute for the on-foot player. Whenever the player falls from > 25 m above ground (bailing out of a heli / plane,
 * jumping off a roof) this takes over the kinematic body from the fixedUpdate hook (it runs BEFORE Player.fixedUpdate, so it
 * writes `player.velocity`, which Player then integrates through its character controller):
 *   freefall: WASD drift, wind rush, FOV widen, skydive pose; SPACE (or < 45 m AGL) opens the canopy.
 *   canopy:   ~5 m/s sink, 9 m/s glide, A/D steer, W speed up, S flare.
 * FALL DAMAGE: Player.ts / Lifecycle contain no fall damage today. To stay safe if one is added, every step while active we
 * snapshot `player.health`; for 0.6 s after touchdown any health lost since the snapshot is restored (see `guard`).
 * Also: BASE JUMP markers on the roofs of the 3 tallest buildings with a ground target ring (land within 15 m for a bonus).
 */
export class Parachute implements System {
  state: State = 'none';
  private t = 0;
  private hd = 0;                 // canopy heading (same convention as game.camYaw)
  private vy = 0;                 // smoothed vertical speed while under canopy
  private open = 0;               // canopy inflation 0..1
  private wantDeploy = false;
  private guard = 0;
  private hpSnap = 100;
  private agl = 0;
  private tilt = 0; private lean = 0; private bank = 0;
  private collT = 0;
  private fovAdd = 0;
  private spot: Spot | null = null;
  private spots: Spot[] = [];
  private canopy: THREE.Group | null = null;
  private dome!: THREE.Mesh; private lines!: THREE.LineSegments;
  private wind = new LoopSound('wind', false, 1500);
  private ui: ReturnType<typeof craftUi>;
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

  constructor(private game: Game) {
    (game as any).parachute = this;
    this.ui = craftUi(game);
    try { this.buildSpots(); } catch (e) { console.warn('base jump spots failed', e); }
  }

  // ------------------------------------------------------------------ base jump markers
  private buildSpots() {
    const g = this.game;
    const tops = [...g.city.buildings].filter((b) => Math.min(b.w, b.d) >= 10).sort((a, b) => b.h - a.h);
    const picked: typeof tops = [];
    for (const b of tops) { if (picked.length >= 3) break; if (picked.every((q) => Math.hypot(q.x - b.x, q.z - b.z) > 120)) picked.push(b); }
    const gold = new THREE.MeshBasicMaterial({ color: 0xffc83a, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const beamM = new THREE.MeshBasicMaterial({ color: 0xffc83a, transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const flat = (a: number, b: number) => new THREE.RingGeometry(a, b, 40).rotateX(-Math.PI / 2);
    const tgtGeo = mergeGeometries([flat(13.4, 15), flat(8.4, 9.2), flat(3.6, 4.2), new THREE.CircleGeometry(1.1, 16).rotateX(-Math.PI / 2)], false)!;
    for (const b of picked) {
      const r = Math.max(2.5, Math.min(5, Math.min(b.w, b.d) / 2 - 1));
      const ring = new THREE.Mesh(flat(r * 0.65, r), gold); ring.position.set(b.x, b.h + 0.3, b.z);
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(beamCalm ? IDLE_R : r * 0.8, beamCalm ? IDLE_R : r * 0.8, beamCalm ? IDLE_H : 70, 12, 1, true), beamM); beam.position.set(b.x, b.h + (beamCalm ? IDLE_H / 2 : 35), b.z);
      const tx = City.snapRoad(b.x), tz = City.snapRoad(b.z);
      const tgt = new THREE.Mesh(tgtGeo, gold); tgt.position.set(tx, 0.22, tz);
      for (const m of [ring, beam, tgt]) { m.frustumCulled = false; m.userData.noLod = true; g.gfx.scene.add(m); markers(g).adopt(m); }
      this.spots.push({ x: b.x, z: b.z, roofY: b.h, tx, tz, ring, beam, tgt });
    }
  }

  // ------------------------------------------------------------------ helpers
  private groundY(x: number, y: number, z: number): number {
    const g = this.game;
    this.ray.origin = { x, y: y + 1, z };
    const hit = g.world.castRay(this.ray, 900, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, g.player.collider);
    let gy = hit ? y + 1 - hit.timeOfImpact : g.city.heightAt(x, z);
    if (g.city.isWater(x, z)) gy = Math.max(gy, SEA_Y);
    return gy;
  }

  private begin() {
    const g = this.game, p = g.player;
    this.state = 'free'; this.t = 0; this.open = 0; this.wantDeploy = false; this.tilt = 0.2; this.lean = 0; this.bank = 0;
    this.hpSnap = p.health;
    this.hd = g.camYaw;
    // base jump: started from (just above) a marked roof
    this.spot = null;
    for (const s of this.spots) if (Math.hypot(p.position.x - s.x, p.position.z - s.z) < 40 && p.position.y > s.roofY - 3) { this.spot = s; break; }
    g.hud.toast(this.spot ? 'BASE JUMP' : 'FREEFALL', this.spot ? 'land inside the gold ring' : 'SPACE — parachute · WASD drift', 3);
  }

  private deploy() {
    if (this.state !== 'free') return;
    const g = this.game;
    this.state = 'chute'; this.t = 0; this.open = 0;
    this.vy = g.player.velocity.y;
    // heading = current drift direction if there is one, else the camera
    const v = g.player.velocity;
    this.hd = Math.hypot(v.x, v.z) > 3 ? Math.atan2(-v.x, -v.z) : g.camYaw;
    this.ensureCanopy();
    g.gfx.scene.add(this.canopy!);
    (this.dome.material as THREE.Material).opacity = 1;
    this.canopy!.scale.setScalar(0.1);
  }

  private ensureCanopy() {
    if (this.canopy) return;
    const geo = new THREE.SphereGeometry(2.9, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, 0.55, 1.2);
    const pos = geo.attributes.position, col = new Float32Array(pos.count * 3), a = new THREE.Color(0xff6a1a), b = new THREE.Color(0xf4f1e8), c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) { const seg = Math.floor(((Math.atan2(pos.getZ(i), pos.getX(i)) + Math.PI) / (Math.PI * 2)) * 12 + 0.0001); c.copy(seg % 2 ? a : b); col.set([c.r, c.g, c.b], i * 3); }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.dome = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0, side: THREE.DoubleSide, transparent: true }));
    this.dome.position.y = 4.4; this.dome.castShadow = true;
    const pts: number[] = [];
    for (let i = 0; i < 12; i++) { const an = (i / 12) * Math.PI * 2; pts.push(Math.cos(an) * 2.85, 4.4, Math.sin(an) * 3.4, Math.sign(Math.cos(an)) * 0.18, 1.5, 0); }
    const lg = new THREE.BufferGeometry(); lg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.lines = new THREE.LineSegments(lg, new THREE.LineBasicMaterial({ color: 0xdddddd, transparent: true, opacity: 0.8 }));
    this.canopy = new THREE.Group();
    this.canopy.userData.noLod = true;
    this.canopy.add(this.dome, this.lines);
    this.dome.frustumCulled = false; this.lines.frustumCulled = false;
  }

  private end(collapse: boolean) {
    const g = this.game, p = g.player;
    if (this.state === 'none') return;
    this.wind.stop();
    this.ui.setHud('skydive', ''); this.ui.setPrompt('skydive', '');
    p.mesh.rotation.order = 'XYZ'; p.mesh.rotation.set(0, p.facing, 0);
    this.state = collapse && this.canopy?.parent ? 'collapse' : 'none';
    this.collT = 0;
    if (this.state === 'none' && this.canopy?.parent) g.gfx.scene.remove(this.canopy);
    this.fovAdd = 0;
  }

  private land() {
    const g = this.game, p = g.player;
    this.guard = 0.6;
    p.velocity.x *= 0.25; p.velocity.z *= 0.25;
    const s = this.spot;
    if (s) {
      const d = Math.hypot(p.position.x - s.tx, p.position.z - s.tz);
      if (d <= BASE_RADIUS) {
        const amount = Math.round(300 + 1200 * (1 - d / BASE_RADIUS));
        g.bus.emit('cash', { amount, reason: 'base jump' });
        g.bus.emit('toast', { big: `BASE JUMP +$${amount}`, small: d < 4 ? 'bullseye!' : `${d.toFixed(0)} m from centre` });
      } else g.bus.emit('toast', { big: 'BASE JUMP', small: `missed the ring by ${(d - BASE_RADIUS).toFixed(0)} m` });
    }
    this.spot = null;
    this.end(this.canopy !== null && this.state === 'chute');
  }

  // ------------------------------------------------------------------ fixed step (runs before Player.fixedUpdate)
  fixedUpdate(dt: number) {
    const g = this.game, p = g.player, inp = g.input;
    if (this.guard > 0) {
      this.guard -= dt;
      if (!g.dead && p.health < this.hpSnap - 0.4 && p.health > 0) p.health = this.hpSnap;
    }
    const swimming = (g as any).swimming?.swimming;
    const ok = !p.vehicle && !(g as any).flying && !g.dead && !p.ragdolling && p.body.isEnabled();
    if (this.state === 'none' || this.state === 'collapse') {
      if (this.state === 'none' && ok && !swimming && !p.grounded && p.velocity.y < -8) {
        if (p.position.y - this.groundY(p.position.x, p.position.y, p.position.z) > START_AGL) this.begin();
      }
      return;
    }
    if (!ok || swimming) { this.spot = null; this.end(!!swimming && this.state === 'chute'); return; }
    this.t += dt;
    if (p.grounded && this.t > 0.3) { this.land(); return; }
    this.hpSnap = p.health;
    this.agl = p.position.y - this.groundY(p.position.x, p.position.y, p.position.z);
    if (this.state === 'free' && this.t > 0.35 && (this.wantDeploy || this.agl < DEPLOY_AGL)) this.deploy();
    if (this.t > 0.35) this.wantDeploy = false;

    // Player.fixedUpdate (runs right after us) blends velocity.xz toward its own wish*maxSp with k = min(1, 4 dt) and subtracts G dt
    // from velocity.y. Pre-compensate so the result of that step is exactly what we want.
    const ix = inp.axis('KeyA', 'KeyD'), iz = inp.axis('KeyS', 'KeyW');
    const kk = Math.min(1, 4 * dt);
    const cy = g.camYaw, wl = Math.hypot(ix, iz);
    const maxSp = inp.down('ShiftLeft') && !p.aimHold ? 8.2 : p.aimHold ? 3.0 : 3.6;
    let wx = 0, wz = 0;
    if (wl > 0) { const nx = ix / wl, nz = -iz / wl; wx = (nx * Math.cos(cy) + nz * Math.sin(cy)) * maxSp; wz = (-nx * Math.sin(cy) + nz * Math.cos(cy)) * maxSp; }
    let vxN: number, vzN: number, vyN: number;
    const v = p.velocity;
    if (this.state === 'free') {
      // camera-relative drift; belly-to-earth speed builds toward terminal
      const dx = (ix * Math.cos(cy) + -iz * Math.sin(cy)), dz = (-ix * Math.sin(cy) + -iz * Math.cos(cy));
      const dl = Math.hypot(dx, dz) || 1, tx = wl > 0 ? (dx / dl) * DRIFT : 0, tz = wl > 0 ? (dz / dl) * DRIFT : 0;
      const k = Math.min(1, 1.4 * dt);
      vxN = v.x + (tx - v.x) * k; vzN = v.z + (tz - v.z) * k;
      vyN = Math.max(v.y, -TERMINAL + G * dt);
    } else {
      this.hd -= ix * TURN * dt;
      const brake = inp.down('KeyS'), flare = brake && this.agl < 40;
      const glide = flare ? GLIDE_FLARE : brake ? GLIDE * 0.35 : inp.down('KeyW') ? GLIDE_FAST : GLIDE;
      const fx = -Math.sin(this.hd), fz = -Math.cos(this.hd);
      const k = Math.min(1, 2.5 * dt);
      vxN = v.x + (fx * glide - v.x) * k; vzN = v.z + (fz * glide - v.z) * k;
      this.vy += ((flare ? -FLARE_SINK : -SINK) - this.vy) * Math.min(1, 4 * dt);
      vyN = this.vy + G * dt;
      p.facing = Math.atan2(fx, fz);
    }
    v.x = (vxN - wx * kk) / (1 - kk); v.z = (vzN - wz * kk) / (1 - kk); v.y = vyN;
    g.camYaw += (this.state === 'chute' ? wrapPi(this.hd - g.camYaw) * Math.min(1, 2.2 * dt) : 0);
  }

  // ------------------------------------------------------------------ per frame (after Player.update)
  update(dt: number) {
    const g = this.game, p = g.player, inp = g.input, t = g.time;
    // markers
    const pulse = 0.55 + 0.35 * Math.sin(t * 3);
    for (const s of this.spots) {
      (s.ring.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.4 * Math.sin(t * 3);
      s.beam.rotation.y += dt * 0.4;
      // standing on the roof puts the camera inside the additive beam: whole screen goes white
      const cam = this.game.gfx.camera.position;
      const onTop = cam.y > s.roofY - 6 && Math.hypot(cam.x - s.x, cam.z - s.z) < 30;
      s.beam.visible = !onTop;
      s.tgt.scale.setScalar(1 + 0.03 * Math.sin(t * 4));
      g.frameBlips.push({ x: s.x, z: s.z, color: '#ffc83a' });
    }
    void pulse;
    if (this.state === 'none') { this.fovAdd *= Math.exp(-5 * dt); return; }
    if (this.state === 'collapse') {
      this.collT += dt;
      const c = this.canopy!, k = clamp(this.collT / 1.3, 0, 1);
      c.position.set(p.position.x, p.position.y - k * 3.2, p.position.z);
      c.scale.set(1 - 0.25 * k, 1 - 0.8 * k, 1 - 0.25 * k);
      (this.dome.material as THREE.Material).opacity = 1 - k; (this.lines.material as THREE.Material).opacity = 0.8 * (1 - k);
      if (k >= 1) { g.gfx.scene.remove(c); (this.lines.material as THREE.Material).opacity = 0.8; this.state = 'none'; }
      return;
    }
    if (inp.pressed('Space') && this.state === 'free') this.wantDeploy = true;
    const speed = Math.hypot(p.velocity.x, p.velocity.y, p.velocity.z);
    // pose: belly-to-earth while free, upright under canopy
    const tiltT = this.state === 'free' ? 1.25 : 0.05;
    this.tilt += (tiltT - this.tilt) * Math.min(1, 6 * dt);
    const ix = inp.axis('KeyA', 'KeyD');
    this.lean += (ix * 0.35 - this.lean) * Math.min(1, 5 * dt);
    const m = p.mesh;
    m.rotation.order = 'YXZ';
    let yaw = p.facing;
    if (this.state === 'free') { const h = Math.hypot(p.velocity.x, p.velocity.z); yaw = h > 3 ? Math.atan2(p.velocity.x, p.velocity.z) : g.camYaw + Math.PI; }
    m.rotation.set(this.tilt, yaw, -this.lean);
    m.position.y = p.position.y + 0.9 * (1 - Math.cos(this.tilt));
    // canopy
    if (this.state === 'chute' && this.canopy) {
      this.open = Math.min(1, this.open + dt / 0.7);
      const e = 1 - Math.pow(1 - this.open, 3);
      this.bank += (-ix * 0.28 - this.bank) * Math.min(1, 3 * dt);
      const c = this.canopy;
      c.position.copy(p.position);
      c.rotation.set(0, this.hd + Math.PI, this.bank);
      c.scale.set(0.15 + 0.85 * e, 0.15 + 0.85 * e, 0.15 + 0.85 * e);
      this.dome.scale.y = 1 + 0.05 * Math.sin(t * 5);
    }
    // FOV widen (Game lerps camera.fov back toward its own target every frame, so keep re-asserting ours)
    const fovT = this.state === 'free' ? clamp((speed - 12) * 0.5, 0, 26) : 0;
    this.fovAdd += (fovT - this.fovAdd) * Math.min(1, 3 * dt);
    if (this.fovAdd > 0.3) g.gfx.camera.fov = 62 + this.fovAdd;
    // audio + HUD
    const wv = this.state === 'free' ? clamp((speed - 10) / 45, 0, 1) * 0.85 : 0.12 + clamp((p.velocity.x * p.velocity.x + p.velocity.z * p.velocity.z) / 200, 0, 0.15);
    this.wind.update(g, null, wv, 0.8 + speed / 90, dt, 350 + speed * 45);
    const kmh = (speed * 3.6).toFixed(0), alt = Math.max(0, this.agl).toFixed(0);
    if (this.state === 'free') {
      this.ui.setHud('skydive', `FREEFALL <span style="color:#ffd45a">${kmh}</span> km/h<br>ALT <span style="color:#ffd45a">${alt}</span> m${this.spot ? `<br>TARGET <span style="color:#ffd45a">${Math.hypot(p.position.x - this.spot.tx, p.position.z - this.spot.tz).toFixed(0)}</span> m` : ''}`);
      this.ui.setPrompt('skydive', this.agl < DEPLOY_AGL + 20 ? 'SPACE — open parachute' : 'SPACE — parachute · WASD drift');
    } else {
      this.ui.setHud('skydive', `CANOPY <span style="color:#ffd45a">${alt}</span> m &nbsp; ${Math.abs(p.velocity.y).toFixed(1)} m/s${this.spot ? `<br>TARGET <span style="color:#ffd45a">${Math.hypot(p.position.x - this.spot.tx, p.position.z - this.spot.tz).toFixed(0)}</span> m` : ''}`);
      this.ui.setPrompt('skydive', this.agl > 8 ? 'A/D steer · W faster · S flare' : 'S — flare!');
    }
  }
}
