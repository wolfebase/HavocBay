/**
 * S1150 - BMX Parkour. A borrowed-bike run at the (274, -594) park, 11:00-19:00.
 * Case 4 ramp lines in order (hold 1 s at each), then ride hands-free to the
 * landing. Between ramps, pump 2 dips: sprint through a dip to bank +2 m/s
 * for the next ramp (capped at +4), crawl through it and the bank resets.
 * Fast rides (> 10 m/s) pay double, rides while wanted pay +25%,
 * and the park guard costs 10 s if he catches you within 3 m. Finish pays
 * PAY.gig. No bike kind exists in VEHICLE_SPECS, so the borrowed bike is
 * the lightest car kind and the ride is scripted along the ramp line.
 * One merged ramp kit, one guard ped, one blip, one ring handle.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { BeltGround } from '../world/BeltGround';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 274, CZ = -594;
const RUN_S = 240, GUARD_R = 3, CATCH_PENALTY = 10;
const NEAR = 350;
const RACK = { x: CX, z: CZ };

interface RampLine {
  name: string;
  /** approach / case point, lip and landing, all on the ground (y = 0) */
  caseP: { x: number; z: number };
  lip: { x: number; z: number };
  land: { x: number; z: number };
  dx: number; dz: number; /** travel direction */
  speed: number; /** ride speed m/s */
  h: number; /** ramp height */
}

const LINES: RampLine[] = [
  { name: 'WEST KICKER', caseP: { x: 268, z: CZ }, lip: { x: 260, z: CZ }, land: { x: 250, z: CZ }, dx: -1, dz: 0, speed: 9, h: 1.2 },
  { name: 'EAST KICKER', caseP: { x: 280, z: CZ }, lip: { x: 288, z: CZ }, land: { x: 298, z: CZ }, dx: 1, dz: 0, speed: 12, h: 1.3 },
  { name: 'NORTH KICKER', caseP: { x: CX, z: -588 }, lip: { x: CX, z: -596 }, land: { x: CX, z: -606 }, dx: 0, dz: -1, speed: 11, h: 1.1 },
  { name: 'SOUTH KICKER', caseP: { x: CX, z: -600 }, lip: { x: CX, z: -592 }, land: { x: CX, z: -582 }, dx: 0, dz: 1, speed: 13.5, h: 1.4 },
];

/** Dip pumps sit in the park corners, before ramp 2 and ramp 4. */
const DIPS = [
  { name: 'NORTH-WEST DIP', x: 262, z: -608, before: 1 },
  { name: 'SOUTH-EAST DIP', x: 286, z: -580, before: 3 },
];
const PUMP_SPEED = 5.5, DIP_R = 4.2, PUMP_BONUS = 2, BANK_MAX = 4;

const BIKE_KIND = 'bmx' in VEHICLE_SPECS ? 'bmx' : 'bike' in VEHICLE_SPECS ? 'bike' : 'hatchback-sports';
const _q = new THREE.Quaternion();
const _UP = new THREE.Vector3(0, 1, 0);
const _t = { x: 0, y: 0, z: 0 }, _l = { x: 0, y: 0, z: 0 }, _a = { x: 0, y: 0, z: 0 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class BmxParkour implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  static spot = [263, 2, -559, 274, 2, -597];
  private belt: BeltGround | null = null;
  private ideaPost: THREE.Mesh | null = null;
  private ideaSpinner: THREE.Group | null = null;
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: RACK.x, z: RACK.z, color: '#ffd23f', size: 10 };
  private disposed = false;
  private state: 'idle' | 'casing' | 'riding' | 'pumping' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private rideT = 0;
  private rideDur = 1;
  private rideSpeed = 0;
  private bank = 0; private pumps = 0;
  private dipInside = false;
  private playerSpeed = 0;
  private prevPos = new THREE.Vector3();
  private dipHandles: InstHandle[] = [];
  private guard: CharacterModel | null = null;
  private guardPos = new THREE.Vector3(CX - 24, 0, CZ - 24);
  private guardDir = 1;
  private catchCd = 0;
  private bike: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geo: THREE.BufferGeometry | null = null;
  private patches: THREE.Mesh[] = [];

  constructor(private game: Game) {
    (game as any).bmxParkour = this;
    this.group.name = 'bmx-parkour';
    this.buildKit();
    for (const d of DIPS) {
      const h = inst.add('ring', { x: d.x, y: this.groundY(d.x, d.z) + 0.06, z: d.z, scale: 4.2, color: 0xffd23f, owner: this.group });
      h.setVisible(false); this.dipHandles.push(h);
    }
    this.prevPos.copy(game.player.position);
    this.ring = inst.add('ring', { x: RACK.x, y: this.groundY(RACK.x, RACK.z) + 0.06, z: RACK.z, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnGuard();
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.endRun(false, 'You went down mid-run'); });
    this.buildWheelTree();
    this.belt = new BeltGround(game.gfx.scene, { name: 'BMX PARK', x0: 242, x1: 306, z0: -625, z1: -570, hole: [247.9, 296.1, -620, -571.4], gate: ['s', 260], path: [[260, -532], [228, -532], [228, -505.6]], floor: 'gravel', edge: 'fence', trees: [[238, -623], [310, -623], [238, -572], [310, -572]], tree: 'wide', people: [[245, -571, 2.3], [245, -573, 0], [245, -579, 2.1], [243, -575, 2.7]] });
  }

  /** Tree of old bicycle wheels at (300, -573): 2.6 m post, seven wheels turning in the wind on one matrix. */
  private buildWheelTree() {
    const x = 300, z = -573, gy = this.groundY(x, z);
    const postParts: THREE.BufferGeometry[] = [];
    postParts.push(part(new THREE.CylinderGeometry(0.09, 0.13, 2.6, 8), x, gy + 1.3, z, 0, 0, 0, 0x6b4a33));
    postParts.push(part(new THREE.CylinderGeometry(0.35, 0.42, 0.14, 12), x, gy + 0.07, z, 0, 0, 0, 0x8a6a42));
    const postGeo = mergeGeometries(postParts, false); postParts.forEach((g) => g.dispose());
    if (postGeo) {
      this.ideaPost = new THREE.Mesh(postGeo, mats.std({ vertexColors: true, roughness: 0.8 }));
      this.ideaPost.name = 'bmx-wheel-tree-post'; this.ideaPost.castShadow = false;
      this.game.gfx.scene.add(this.ideaPost);
    }
    const wheels: THREE.BufferGeometry[] = [];
    const heights = [0.55, 0.95, 1.35, 1.75, 2.15, 2.45, 0.75];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.4, r = 0.32 + (i % 3) * 0.07;
      const wx = Math.cos(a) * r, wz = Math.sin(a) * r, wy = heights[i];
      wheels.push(part(new THREE.TorusGeometry(0.34, 0.045, 8, 20), wx, wy, wz, 0, a, 0, i % 2 ? 0x2c3134 : 0x8a8a92));
      for (let s = 0; s < 3; s++) {
        wheels.push(part(new THREE.BoxGeometry(0.68, 0.04, 0.04), wx, wy, wz, 0, a, s * Math.PI / 3, 0x9a9a92));
      }
      wheels.push(part(new THREE.CylinderGeometry(0.07, 0.07, 0.1, 8), wx, wy, wz, 0, 0, 0, 0xc9a227));
    }
    const geo = mergeGeometries(wheels, false); wheels.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
    mesh.name = 'bmx-wheel-tree'; mesh.castShadow = false;
    const spinner = new THREE.Group(); spinner.position.set(x, gy, z); spinner.add(mesh);
    this.ideaSpinner = spinner; this.game.gfx.scene.add(spinner);
  }

  busy(): boolean { return this.state !== 'idle'; }
  debug() { return { active: this.state !== 'idle', visible: this.group.visible, state: this.state, line: this.idx + 1, timeLeft: +this.timeLeft.toFixed(1), guard: !!this.guard, pumps: this.pumps, bank: this.bank, rideSpeed: +this.rideSpeed.toFixed(1) }; }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); return Number.isFinite(y) ? y : 0; } catch { return 0; }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const GY = this.groundY(CX, CZ);
    // Trodden earth, not a concrete sheet: two wobbly-edged patches in earth tones.
    for (const [w, d, dx, dz, hex] of [[48, 48, 0, 0, 0x7a6248], [34, 34, 3, -2, 0x6e563e]] as const) {
      const shape = new THREE.Shape();
      const pts = 16;
      for (let i = 0; i <= pts; i++) {
        const a = (i / pts) * Math.PI * 2;
        const j = 1 + 0.07 * Math.sin(a * 3 + w) + 0.05 * Math.cos(a * 5 + d);
        const x = Math.cos(a) * (w / 2) * j, y = Math.sin(a) * (d / 2) * j;
        if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
      }
      const geo = new THREE.ShapeGeometry(shape);
      geo.rotateX(-Math.PI / 2); geo.translate(CX + dx, GY + 0.05, CZ + dz);
      const patch = new THREE.Mesh(geo, mats.std({ color: hex, roughness: 0.98 }));
      patch.receiveShadow = true; patch.castShadow = false;
      this.group.add(patch); this.patches.push(patch);
    }
    for (const L of LINES) {
      const alongX = L.dx !== 0;
      const hyp = Math.hypot(6, L.h) + 0.4, tilt = Math.atan2(L.h, 6);
      const mx = (L.caseP.x + L.lip.x) / 2, mz = (L.caseP.z + L.lip.z) / 2;
      const gy = this.groundY(mx, mz);
      parts.push(part(new THREE.BoxGeometry(alongX ? hyp : 7, 0.22, alongX ? 7 : hyp), mx, gy + L.h / 2, mz, alongX ? 0 : -tilt * L.dz, 0, alongX ? tilt * L.dx : 0, 0x8a6a42));
      parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 7, 8), L.lip.x, gy + L.h + 0.05, L.lip.z, 0, 0, Math.PI / 2, 0x9a9a92));
      // side rails + landing pad
      parts.push(part(new THREE.BoxGeometry(alongX ? 0.14 : 6.4, 0.7, alongX ? 6.4 : 0.14), mx - L.dz * 3.6, gy + 0.35, mz + L.dx * 3.6, 0, 0, 0, 0x6a5138));
      parts.push(part(new THREE.BoxGeometry(alongX ? 0.14 : 6.4, 0.7, alongX ? 6.4 : 0.14), mx + L.dz * 3.6, gy + 0.35, mz - L.dx * 3.6, 0, 0, 0, 0x6a5138));
      parts.push(part(new THREE.BoxGeometry(alongX ? 5 : 7, 0.1, alongX ? 7 : 5), L.land.x, this.groundY(L.land.x, L.land.z) + 0.06, L.land.z, 0, 0, 0, 0x9a7d55));
    }
    // Dip pumps: shallow bowls with a cyan floor, orange rim and corner posts.
    for (const d of DIPS) {
      const gy = this.groundY(d.x, d.z);
      parts.push(part(new THREE.CylinderGeometry(4, 4.6, 0.18, 20), d.x, gy + 0.09, d.z, 0, 0, 0, 0x6e563e));
      parts.push(part(new THREE.CylinderGeometry(2.8, 3.2, 0.1, 20), d.x, gy + 0.17, d.z, 0, 0, 0, 0x5d4630));
      parts.push(part(new THREE.TorusGeometry(4, 0.12, 8, 24), d.x, gy + 0.2, d.z, Math.PI / 2, 0, 0, 0x8a6a42));
      for (let k = 0; k < 4; k++) {
        const a = k * Math.PI / 2 + Math.PI / 4;
        parts.push(part(new THREE.BoxGeometry(0.24, 0.9, 0.24), d.x + Math.cos(a) * 4, gy + 0.45, d.z + Math.sin(a) * 4, 0, 0, 0, 0x6a5138));
      }
    }
    // bike rack + sign at the centre
    for (const s of [-1, 1]) parts.push(part(new THREE.BoxGeometry(0.12, 1.3, 0.12), RACK.x + s * 0.9, GY + 0.65, RACK.z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(2, 0.1, 0.1), RACK.x, GY + 1.28, RACK.z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(4.4, 1, 0.15), RACK.x, GY + 2.2, RACK.z - 2.4, 0, 0, 0, 0xd8cfb8));
    parts.push(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), RACK.x - 2, GY + 1.1, RACK.z - 2.4, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), RACK.x + 2, GY + 1.1, RACK.z - 2.4, 0, 0, 0, 0x333845));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.92, metalness: 0.02, side: THREE.DoubleSide }));
    mesh.name = 'bmx-ramp-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnGuard() {
    if (this.guard || this.disposed) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    this.guardPos.y = this.groundY(this.guardPos.x, this.guardPos.z);
    m.object.position.copy(this.guardPos);
    m.whenReady.then(() => { if (!this.disposed && this.guard === m) m.play('walk', 0); }).catch(() => {});
    this.guard = m;
    this.group.add(m.object);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }
  private fmt(t: number) { const s = Math.max(0, Math.ceil(t)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

  private startRun() {
    if (this.state !== 'idle' || !this.open()) return;
    this.state = 'casing'; this.idx = 0; this.timeLeft = RUN_S; this.catchCd = 0; this.bank = 0; this.pumps = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'bmx-parkour', text: 'Case 4 ramp lines, pump the dips between them' });
    this.game.hud.toast('BMX PARKOUR', 'Case ramp 1 - hold the prompt, then ride it');
    this.sound(0.5);
  }

  private startRide() {
    const L = LINES[this.idx];
    if (this.disposed) return;
    const dist = Math.hypot(L.land.x - L.caseP.x, L.land.z - L.caseP.z);
    this.rideSpeed = L.speed + this.bank;
    this.rideDur = dist / this.rideSpeed;
    this.rideT = 0;
    this.state = 'riding';
    // Borrowed bike: spawn it, seat the player, then drive the body along the line.
    this.bike = this.game.spawnVehicle(BIKE_KIND, new THREE.Vector3(L.caseP.x, this.groundY(L.caseP.x, L.caseP.z) + 0.9, L.caseP.z), Math.atan2(L.dx, L.dz), 0xff7a1a);
    if (this.bike) {
      this.bike.input.handbrake = false;
      this.game.player.enter(this.bike);
    }
    this.game.hud.toast(`${this.idx + 1}/4 ${L.name}`, `Hands-free - riding at ${Math.round(this.rideSpeed)} m/s${this.bank ? ` (pumped +${this.bank})` : ''}`);
  }

  private finishRide() {
    const L = LINES[this.idx];
    const wanted = this.game.wanted.level > 0;
    let pay: number = PAY.petty;
    if (this.rideSpeed > 10) pay *= 2;
    if (wanted) pay = Math.round(pay * 1.25);
    this.game.bus.emit('cash', { amount: pay, reason: 'BMX ramp line' });
    this.game.hud.toast(`LANDED ${L.name}`, `+${pay} dollars${this.rideSpeed > 10 ? ' (fast ride, double)' : ''}${wanted ? ' (wanted bonus)' : ''}`);
    this.sound(0.6);
    this.bank = 0; // banked speed is spent on the ramp it was pumped for
    this.idx++;
    if (this.idx >= LINES.length) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'BMX Parkour line complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bmx-parkour' });
      this.game.hud.toast('LINE COMPLETE', `All 4 ramps, ${this.pumps} dip pumps - bonus ${PAY.gig} dollars`);
      this.endRun(true, '');
    } else {
      const dip = DIPS.find((d) => d.before === this.idx);
      if (dip) {
        this.state = 'pumping'; this.dipInside = false;
        this.game.hud.toast('PUMP THE DIP', `Sprint through ${dip.name} to bank speed for ${LINES[this.idx].name}`);
      } else {
        this.state = 'casing';
        this.game.hud.toast('NEXT RAMP', `Case ${LINES[this.idx].name} - ${this.fmt(this.timeLeft)} left`);
      }
    }
  }

  private endRun(finished: boolean, reason: string) {
    if (this.state === 'idle') return;
    this.state = 'idle';
    if (this.disposed) {
      if (this.bike && !this.bike.destroyed) {
        if (this.game.player.vehicle === this.bike) this.game.player.exit();
        this.game.removeVehicle(this.bike);
        this.bike = null;
      }
      this.idx = 0; this.timeLeft = 0;
      return;
    }
    if (this.bike) {
      if (!this.bike.destroyed && this.game.player.vehicle === this.bike) this.game.player.exit();
      if (!this.bike.destroyed) this.game.removeVehicle(this.bike);
      this.bike = null;
    }
    if (!finished) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bmx-parkour' });
      this.game.hud.toast('RUN OVER', reason || 'Time is up');
    }
    this.idx = 0; this.timeLeft = 0; this.bank = 0; this.pumps = 0;
  }

  private sound(vol: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol, position: new THREE.Vector3(CX, this.groundY(CX, CZ) + 1, CZ) });
  }

  /** Guard patrols the park perimeter rectangle; a catch costs 10 s. */
  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const hx = 24, hz = 24, per = 2 * (hx + hz) * 2;
    let d = (this.guardPath + dt * 2.2 * this.guardDir) % per; if (d < 0) d += per;
    this.guardPath = d;
    const w = hx * 2, h = hz * 2;
    let x = 0, z = 0, yaw = 0;
    if (d < w) { x = CX - hx + d; z = CZ - hz; yaw = Math.PI / 2; }
    else if (d < w + h) { x = CX + hx; z = CZ - hz + (d - w); yaw = 0; }
    else if (d < 2 * w + h) { x = CX + hx - (d - w - h); z = CZ + hz; yaw = -Math.PI / 2; }
    else { x = CX - hx; z = CZ + hz - (d - 2 * w - h); yaw = Math.PI; }
    if (this.guardDir < 0) yaw += Math.PI;
    this.guardPos.set(x, this.groundY(x, z), z);
    g.object.position.copy(this.guardPos);
    g.object.rotation.y = yaw;
    g.update(dt);
    // Catch check (only during a live run, with a cooldown so it cannot drain the clock)
    if (this.state !== 'idle') {
      this.catchCd -= dt;
      const p = this.game.player.position;
      if (this.catchCd <= 0 && Math.hypot(p.x - x, p.z - z) < GUARD_R) {
        this.catchCd = 3;
        this.timeLeft -= CATCH_PENALTY;
        this.game.hud.toast('CAUGHT BY THE GUARD', `-${CATCH_PENALTY} seconds - keep moving`);
        this.sound(0.4);
        if (this.timeLeft <= 0) this.endRun(false, 'The guard ran you out');
      }
    }
  }
  private guardPath = 0;

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if (this.ideaSpinner && (cam.x - 300) ** 2 + (cam.z + 573) ** 2 < 450 * 450) this.ideaSpinner.rotation.y += dt * 0.7;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.guard) this.updateGuard(dt);
    const p = this.game.player.position;
    // Smoothed player speed (sprint 8.2 vs walk 3.6) - dip pumps read this.
    this.playerSpeed = this.playerSpeed * 0.7 + (Math.hypot(p.x - this.prevPos.x, p.z - this.prevPos.z) / Math.max(dt, 0.001)) * 0.3;
    this.prevPos.copy(p);
    const pp = this.game.player;
    if (!this.open()) {
      if (this.state !== 'idle') this.endRun(false, 'The park closes at 19:00');
      this.setHud(Math.hypot(p.x - RACK.x, p.z - RACK.z) < 8 && !pp.vehicle ? 'BMX PARKOUR - open 11:00-19:00' : '');
      return;
    }
    if (this.state === 'idle') {
      this.blip.x = RACK.x; this.blip.z = RACK.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.ring.set(RACK.x, this.groundY(RACK.x, RACK.z) + 0.06, RACK.z, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      if (!pp.vehicle && !this.game.dead && Math.hypot(p.x - RACK.x, p.z - RACK.z) < 5) {
        (this.game as any).interact?.offer({
          id: 'bmx-parkour-start', x: RACK.x, y: this.groundY(RACK.x, RACK.z) + 1, z: RACK.z, r: 5, priority: 5,
          label: `Start a BMX run - 4 ramps, finish pays ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
        this.setHud('');
      } else this.setHud('BMX Parkour - borrow a bike at the rack');
      return;
    }
    // Live run
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, 'Out of time'); return; }
    const L = LINES[this.idx];
    const curDip = this.state === 'pumping' ? DIPS.find((d) => d.before === this.idx) : undefined;
    for (let i = 0; i < DIPS.length; i++) this.dipHandles[i]?.setVisible(!!curDip && DIPS[i] === curDip);
    if (this.state === 'pumping' && curDip) {
      const dDist = Math.hypot(p.x - curDip.x, p.z - curDip.z);
      if (dDist >= DIP_R + 1) this.dipInside = false;
      this.blip.x = curDip.x; this.blip.z = curDip.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.ring.set(curDip.x, this.groundY(curDip.x, curDip.z) + 0.06, curDip.z, 4.2 + Math.sin(this.game.time * 5) * 0.3);
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      if (!this.dipInside && dDist < DIP_R) {
        this.dipInside = true;
        if (this.playerSpeed >= PUMP_SPEED) {
          this.pumps++; this.bank = Math.min(BANK_MAX, this.bank + PUMP_BONUS);
          this.game.hud.toast('DIP PUMPED', `Banked +${PUMP_BONUS} m/s for ${L.name} (${this.pumps}/2 dips)`);
          this.sound(0.7);
          this.state = 'casing';
        } else {
          this.bank = 0;
          this.game.hud.toast('TOO SLOW IN THE DIP', 'Bank reset - step out and sprint through it');
          this.sound(0.4);
        }
      }
      this.setHud(`BMX PARKOUR ${this.idx + 1}/4  ·  ${this.fmt(this.timeLeft)} left  ·  Pump ${curDip.name} - sprint through it!`);
      return;
    }
    if (this.state === 'casing') {
      this.blip.x = L.caseP.x; this.blip.z = L.caseP.z; this.blip.color = '#ff9500'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.ring.set(L.caseP.x, this.groundY(L.caseP.x, L.caseP.z) + 0.06, L.caseP.z, 2.4 + Math.sin(this.game.time * 5) * 0.3);
      this.ring.setColor(0xff9500); this.ring.setVisible(true);
      if (!pp.vehicle && !this.game.dead && Math.hypot(p.x - L.caseP.x, p.z - L.caseP.z) < 4) {
        (this.game as any).interact?.offer({
          id: `bmx-parkour-case-${this.idx}`, x: L.caseP.x, y: this.groundY(L.caseP.x, L.caseP.z) + 1, z: L.caseP.z, r: 4, priority: 6, hold: 1,
          label: `Case ${this.idx + 1}/4 ${L.name} - hold to work`,
          act: () => this.startRide(),
        });
      }
      this.setHud(`BMX PARKOUR ${this.idx + 1}/4  ·  ${this.fmt(this.timeLeft)} left  ·  Case ${L.name}`);
    } else {
      // Riding: drive the borrowed bike along the line, up the ramp, over the lip, to the landing.
      this.rideT += dt;
      const t = Math.min(1, this.rideT / this.rideDur);
      const x = L.caseP.x + (L.land.x - L.caseP.x) * t;
      const z = L.caseP.z + (L.land.z - L.caseP.z) * t;
      const lipT = Math.hypot(L.lip.x - L.caseP.x, L.lip.z - L.caseP.z) / Math.hypot(L.land.x - L.caseP.x, L.land.z - L.caseP.z);
      const baseY = this.groundY(x, z) + 0.9;
      let y = baseY;
      if (t < lipT) y = baseY + L.h * (t / lipT);
      else {
        const a = (t - lipT) / (1 - lipT);
        y = baseY + L.h + Math.sin(a * Math.PI) * 1.6;
      }
      if (this.bike && !this.bike.destroyed) {
        _q.setFromAxisAngle(_UP, Math.atan2(L.dx, L.dz));
        _t.x = x; _t.y = y; _t.z = z;
        this.bike.body.setTranslation(_t, true);
        this.bike.body.setRotation(_q, true);
        _l.x = L.dx * this.rideSpeed; _l.y = 0; _l.z = this.rideSpeed * L.dz;
        this.bike.body.setLinvel(_l, true);
        _a.x = 0; _a.y = 0; _a.z = 0;
        this.bike.body.setAngvel(_a, true);
      }
      this.blip.x = L.land.x; this.blip.z = L.land.z; this.blip.color = '#ff5a3a'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      this.ring.set(L.land.x, this.groundY(L.land.x, L.land.z) + 0.06, L.land.z, 2.4);
      this.ring.setColor(0xff5a3a); this.ring.setVisible(true);
      this.setHud(`BMX PARKOUR ${this.idx + 1}/4  ·  ${this.fmt(this.timeLeft)} left  ·  Riding ${L.name} at ${Math.round(this.rideSpeed)} m/s`);
      if (t >= 1) {
        if (this.bike && !this.bike.destroyed && this.game.player.vehicle === this.bike) this.game.player.exit();
        this.bike = null;
        this.finishRide();
      }
    }
  }

  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.ideaPost?.removeFromParent(); this.ideaPost?.geometry.dispose(); this.ideaPost = null;
    if (this.ideaSpinner) { this.ideaSpinner.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); }); this.ideaSpinner.removeFromParent(); this.ideaSpinner = null; }
    this.disposed = true;
    if (this.state !== 'idle') this.endRun(false, '');
    this.game.gfx.scene.remove(this.group);
    this.geo?.dispose();
    for (const p of this.patches) p.geometry.dispose();
    this.patches.length = 0;
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    for (const h of this.dipHandles) h.remove();
    this.dipHandles.length = 0;
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).bmxParkour;
  }
}
