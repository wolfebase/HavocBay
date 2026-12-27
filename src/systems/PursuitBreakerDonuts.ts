/**
 * S1287 Pursuit Breaker Donuts - spin the lock off the cop.
 * At (-112, -112), any hour, in a car with at least 1 star: arm a 3-minute break.
 * Drive clean 360-degree donuts inside a blipped 14 m ring to break points:
 * each clean turn pays PAY.petty and every turn adds 8 heat, but every 2
 * clean turns shed 15 heat. Local police pursuers circle the ring to ram you
 * (-10 s, +10 heat). Lose all heat to win PAY.big; run out of time with
 * heat left and you keep only the turn pay.
 * Perf: one ring handle, at most 2 pursuer cars, one blip, 1 Hz heat check,
 * early-out far / on foot / at zero wanted. Wanted has no lock API, so heat
 * is shed through game.wanted.heat (level refreshes itself each frame) and
 * heat is added through the public addHeat(); pursuers are local cars.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -112, CZ = -112;
const NEAR = 300;
const RING_R = 14;
const DURATION = 180;
const TURN_PAY = PAY.petty;
const TURN_HEAT = 8;
const SHED_HEAT = 15;
const SHED_EVERY = 2;
const RAM_TIME = 10;
const RAM_HEAT = 10;
const RAM_R = 4.6;
const COOLDOWN = 20;

const _q = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _to = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); return tint(g, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 12): THREE.BufferGeometry {
  const g = flat(new THREE.CylinderGeometry(rt, rb, h, seg)); g.translate(x, y, z); return tint(g, hex);
}

export class PursuitBreakerDonuts implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // pad + corner cones: run-only, hidden at rest
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private turns = 0;
  private cleanStreak = 0;
  private yawAcc = 0;
  private turnDirty = false;
  private hasPrev = false;
  private prevQuat = new THREE.Quaternion();
  private prevVehicle: Vehicle | null = null;
  private heatAcc = 0;
  private cooldown = 0;
  private pursuers: { car: Vehicle; phase: number; ramCd: number }[] = [];
  private secondSpawned = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).pursuitBreakerDonuts = this;
    this.group.name = 'pursuit-breaker-donuts';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildPad();
    this.game.gfx.scene.add(this.group);
    // At rest: one DONUT sign + a 2.5 m ring only; the pad appears in arm() and goes in end().
    props.add(this.group, 'sign', { x: CX + 3.4, z: CZ, rotY: -Math.PI / 2, text: 'DONUT', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.end(false, 'busted'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible, state: this.state,
      turns: this.turns, heat: this.game.wanted?.heat ?? 0, level: this.game.wanted?.level ?? 0,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      pursuers: this.pursuers.length, cooldown: Math.ceil(this.cooldown),
    };
  }

  private buildPad() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(36, 0.08, 36, CX, 0.04, CZ, 0x3d4148));
    parts.push(box(36.6, 0.05, 1.4, CX, 0.09, CZ - 17.8, 0xd8d8d8));
    parts.push(box(36.6, 0.05, 1.4, CX, 0.09, CZ + 17.8, 0xd8d8d8));
    parts.push(box(1.4, 0.05, 36.6, CX - 17.8, 0.09, CZ, 0xd8d8d8));
    parts.push(box(1.4, 0.05, 36.6, CX + 17.8, 0.09, CZ, 0xd8d8d8));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(box(3, 0.05, 0.7, CX + Math.cos(a) * RING_R, 0.09, CZ + Math.sin(a) * RING_R, 0xffd23f));
    }
    parts.push(cyl(2.2, 2.6, 0.35, CX, 0.18, CZ, 0x2e3438));
    parts.push(cyl(1.1, 1.1, 0.5, CX, 0.42, CZ, 0xffd23f));
    for (const [dx, dz] of [[-19, -19], [19, -19], [-19, 19], [19, 19]] as const) {
      parts.push(cyl(0.35, 0.45, 1.1, CX + dx, 0.55, CZ + dz, 0x22262b, 10));
      parts.push(cyl(0.3, 0.38, 0.35, CX + dx, 1.25, CZ + dz, 0xff6a1a, 10));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private wantedLevel(): number { return this.game.wanted?.level ?? 0; }
  private wantedHeat(): number { return this.game.wanted?.heat ?? 0; }

  private arm() {
    if (this.state === 'active' || this.cooldown > 0) return;
    const pv = this.game.player?.vehicle;
    if (!pv || pv.destroyed) { this.game.hud.toast('NEED A CAR', 'Jump in a car inside the ring to arm the break'); return; }
    if (this.wantedLevel() < 1) { this.game.hud.toast('NO HEAT', 'You need at least 1 star - make some noise first'); return; }
    this.state = 'active';
    this.timeLeft = DURATION; this.turns = 0; this.cleanStreak = 0;
    this.yawAcc = 0; this.turnDirty = false; this.hasPrev = false; this.prevVehicle = null;
    this.heatAcc = 0; this.secondSpawned = false;
    this.runGroup.visible = true;
    this.ring.set(CX, 0.06, CZ, RING_R);
    this.ring.setColor(0x3cdc5a);
    this.spawnPursuer(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'pursuit-breaker-donuts', text: 'Donuts in the ring - shed every star' });
    this.game.hud.toast('PURSUIT BREAKER LIVE', `${DURATION} seconds - spin clean 360s inside the ring`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnPursuer(phase: number) {
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const a = phase;
    const pos = new THREE.Vector3(CX + Math.cos(a) * (RING_R + 4), 0.9, CZ + Math.sin(a) * (RING_R + 4));
    const car = this.game.spawnVehicle(kind, pos, Math.atan2(-Math.sin(a), Math.cos(a)) + Math.PI / 2);
    car.driver = 'ai'; car.siren = true;
    this.pursuers.push({ car, phase, ramCd: 0 });
  }

  private clearPursuers() {
    for (const p of this.pursuers) {
      if (!p.car.destroyed && this.game.player.vehicle !== p.car) this.game.removeVehicle(p.car);
      p.car.input.throttle = 0; p.car.input.steer = 0; p.car.input.handbrake = true;
    }
    this.pursuers.length = 0;
  }

  private end(won: boolean, why: string) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.cooldown = COOLDOWN;
    this.clearPursuers();
    this.runGroup.visible = false;
    this.ring.set(CX, 0.06, CZ, 2.5);
    this.ring.setColor(0xffd23f);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'pursuit lock broken' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'pursuit-breaker-donuts' });
      this.game.hud.toast('PURSUIT LOCK BROKEN', `All heat shed - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'pursuit-breaker-donuts' });
      this.game.hud.toast('BREAK OVER', why === 'time' ? `${this.turns} turns banked - heat still on you` : why);
    }
  }

  private completeTurn() {
    this.turns++;
    this.game.wanted?.addHeat(TURN_HEAT);
    if (!this.turnDirty) {
      this.cleanStreak++;
      this.game.bus.emit('cash', { amount: TURN_PAY, reason: 'clean donut turn' });
      this.game.hud.toast(`DONUT ${this.turns}`, `+${TURN_PAY} dollars - +${TURN_HEAT} heat`);
      if (this.cleanStreak >= SHED_EVERY) {
        this.cleanStreak = 0;
        const w = this.game.wanted as any;
        if (w) w.heat = Math.max(0, (w.heat as number) - SHED_HEAT);
        this.game.hud.toast('HEAT SHED', `-${SHED_HEAT} heat - pursuit slipping`);
      }
    } else {
      this.game.hud.toast(`DONUT ${this.turns}`, `Dirty turn - +${TURN_HEAT} heat, no pay`);
    }
    this.yawAcc = 0; this.turnDirty = false;
  }

  private ram(p: { car: Vehicle; ramCd: number }) {
    p.ramCd = 2;
    this.turnDirty = true;
    this.timeLeft = Math.max(0, this.timeLeft - RAM_TIME);
    this.game.wanted?.addHeat(RAM_HEAT);
    this.game.shake += 0.12;
    this.game.hud.toast('RAMMED', `-${RAM_TIME} seconds, +${RAM_HEAT} heat - spin away`);
  }

  private drivePursuer(p: { car: Vehicle; phase: number; ramCd: number }, dt: number) {
    const car = p.car;
    if (car.destroyed) return;
    p.phase += dt * 0.45;
    const tx = CX + Math.cos(p.phase) * 11;
    const tz = CZ + Math.sin(p.phase) * 11;
    _to.set(tx - car.position.x, 0, tz - car.position.z);
    const dist = _to.length();
    car.forward(_fwd); _fwd.y = 0;
    if (_fwd.lengthSq() > 0.001) _fwd.normalize();
    const ang = Math.atan2(_fwd.z * _to.x - _fwd.x * _to.z, _fwd.x * _to.x + _fwd.z * _to.z);
    car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    car.input.throttle = Math.abs(ang) > 1.9 && dist < 20 ? -0.7 : 1;
    if (car.input.throttle < 0) car.input.steer = -car.input.steer;
    car.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(car.speed) > 12 && car.input.throttle > 0;
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && p.ramCd <= 0) {
      const dx = car.position.x - pv.position.x, dz = car.position.z - pv.position.z;
      if (dx * dx + dz * dz < RAM_R * RAM_R) this.ram(p);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    // At rest only the DONUT sign + 2.5 m ring show (group); the pad lives in runGroup.
    this.group.visible = near;
    this.runGroup.visible = this.state === 'active';
    if (this.cooldown > 0) this.cooldown -= dt;
    if (!near && this.state !== 'active') { this.setHud(''); return; }
    if (this.state !== 'active') {
      const p = this.game.player.position;
      const pd = Math.hypot(p.x - CX, p.z - CZ);
      if (pd < 22 && !this.game.dead) {
        const pv = this.game.player.vehicle;
        const want = this.wantedLevel();
        if (pv && !pv.destroyed && want >= 1 && this.cooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'pursuit-breaker-donuts', x: CX, y: 1, z: CZ, r: 16, priority: 3, vehicleOk: true,
            label: `Arm pursuit breaker - spin donuts, shed ${want} star${want > 1 ? 's' : ''}`,
            act: () => this.arm(),
          });
        }
        this.setHud(want >= 1 ? (pv ? 'PURSUIT BREAKER - use the prompt to arm a 3-minute break' : 'PURSUIT BREAKER - need a car, 1+ star') : 'PURSUIT BREAKER - need at least 1 star in a car');
      } else {
        this.setHud('');
      }
      this.ring.set(CX, 0.06, CZ, 2.5 + Math.sin(this.game.time * 2.4) * 0.2);
      this.ring.setVisible(true);
      return;
    }

    // Active break.
    this.timeLeft -= dt;
    this.game.frameBlips.push(this.blip);
    this.blip.color = this.timeLeft <= 30 ? '#ff4455' : this.wantedLevel() <= 0 ? '#3cdc5a' : '#3cdc5a';
    if (this.timeLeft <= 0) { this.end(false, 'time'); return; }

    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed || this.game.dead) { this.end(false, 'no car'); return; }

    const px = pv.position.x - CX, pz = pv.position.z - CZ;
    const inRing = px * px + pz * pz <= (RING_R + 0.5) * (RING_R + 0.5);
    if (!inRing) { this.yawAcc = 0; this.hasPrev = false; }
    else if (pv.grounded > 0 && Math.abs(pv.speed) > 4) {
      if (pv !== this.prevVehicle) { this.prevVehicle = pv; this.hasPrev = false; }
      if (!this.hasPrev) { this.prevQuat.copy(pv.quaternion); this.hasPrev = true; }
      else {
        _q.copy(this.prevQuat).invert().multiply(pv.quaternion);
        if (_q.w > 1) _q.w = 1;
        const ang = 2 * Math.acos(Math.max(-1, Math.min(1, _q.w)));
        if (ang > 0 && ang < Math.PI * 1.5) {
          const s = Math.sin(ang / 2);
          if (Math.abs(s) > 1e-6) {
            _axis.set(_q.x / s, _q.y / s, _q.z / s);
            if (Math.abs(_axis.y) > 0.5) this.yawAcc += ang * Math.sign(_axis.y);
          }
        }
        this.prevQuat.copy(pv.quaternion);
        if (Math.abs(this.yawAcc) >= Math.PI * 2) this.completeTurn();
      }
    } else { this.hasPrev = false; }

    if (!this.secondSpawned && (this.turns >= 4 || this.timeLeft < DURATION - 75)) {
      this.secondSpawned = true;
      this.spawnPursuer(this.pursuers[0] ? this.pursuers[0].phase + Math.PI : 0);
    }
    for (let i = this.pursuers.length - 1; i >= 0; i--) {
      const p = this.pursuers[i];
      if (p.car.destroyed) { this.pursuers.splice(i, 1); continue; }
      if (p.ramCd > 0) p.ramCd -= dt;
      this.drivePursuer(p, dt);
    }

    // 1 Hz heat check: win when the wanted system has fully lost the heat.
    this.heatAcc += dt;
    if (this.heatAcc >= 1) {
      this.heatAcc = 0;
      if (this.wantedLevel() <= 0 && this.wantedHeat() <= 0) this.end(true, 'win');
    }

    this.setHud(`DONUTS ${this.turns} - HEAT ${Math.ceil(this.wantedHeat())} (${this.wantedLevel()} star) - ${Math.ceil(this.timeLeft)}s - clean turns shed heat`);
  }

  dispose() {
    this.disposed = true;
    this.clearPursuers();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).pursuitBreakerDonuts;
  }
}
