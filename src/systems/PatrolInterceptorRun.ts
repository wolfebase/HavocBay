/**
 * S1218 - Patrol Interceptor Run. A witness call (Witnesses, via game.witnesses?)
 * or the on-demand blip at (287, 287) starts a 4-minute intercept: four
 * dispatched police units (local Driver-driven 'police' cars, game.spawnVehicle)
 * race to the crime scene at the (328, 328) intersection in order. Hold 1.5 s
 * next to the current unit to block and disable it - PAY.petty each, double
 * when the intercept lands under 40 s after the previous one. A unit that
 * reaches the scene first costs 10 s and 50 heat; cutting off all four
 * refunds the arrival heat and pays PAY.big. Hours 10:00-22:00, drive to
 * start, hold works on foot or in a car.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { City } from '../world/City';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = 287, CZ = 287; // start blip / anchor
const SX = 328, SZ = 328; // crime scene: the intersection nearest the anchor
const NEAR = 360;
const DURATION = 240, HOLD = 1.5, DOUBLE_UNDER = 40;
const ARRIVE_R = 16, INTERCEPT_R = 9;

interface Unit {
  car: Vehicle;
  driver: Driver;
  goal: THREE.Vector3;
  done: boolean;
  intercepted: boolean;
  arrived: boolean;
  parked: boolean;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n;
}
function box(list: THREE.BufferGeometry[], x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) {
  const g = new THREE.BoxGeometry(sx, sy, sz); g.translate(x, y, z); list.push(tint(flat(g), hex));
}
function cone(list: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number, hex: number) {
  const g = new THREE.ConeGeometry(r, h, 10); g.translate(x, y + h / 2, z); list.push(tint(flat(g), hex));
}

export class PatrolInterceptorRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private sceneRing!: InstHandle;
  private targetRing!: InstHandle;
  private sceneBeam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff4455', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private units: Unit[] = [];
  private active = false;
  private idx = 0;
  private intercepted = 0;
  private heatTaken = 0;
  private endsAt = 0;
  private lastHitAt = 0;
  private nextAt = 0;
  private acc = 0;
  private witnessReady = false;
  private lastCalled = -1;
  private disposed = false;
  private ringX = 1e9;
  private sceneMesh: THREE.Mesh | null = null;
  private ringZ = 1e9;

  constructor(private game: Game) {
    (game as any).patrolInterceptorRun = this;
    this.group.name = 'patrol-interceptor-run';
    this.buildScene();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.sceneRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 5, color: 0xff4455, owner: this.group, visible: false });
    this.targetRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3.5, color: 0xffd23f, owner: this.group, visible: false });
    this.sceneBeam = inst.add('beam', { x: SX, y: 0, z: SZ, sx: 2, sy: 26, sz: 2, color: 0xff4455, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb0b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'patrolintercept', name: 'INTERCEPT', glyph: 'P', bg: '#7a1622',
        rows: () => [
          { t: 'Patrol Interceptor', s: this.active ? `${this.intercepted}/4 cut off - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Crime scene 10:00-22:00 at 287, 287`, c: '#ff8080' },
          { t: this.active ? 'Run live' : 'Start intercept', s: this.active ? `Finish pays ${PAY.big} dollars` : `4 units, ${PAY.petty} dollars each (double under 40 s)`, act: () => this.start() },
        ],
      });
    }
    game.gfx.scene.add(this.group);
  }

  busy() { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }

  private buildScene() {
    const parts: THREE.BufferGeometry[] = [];
    // Cone cordon + striped barriers ringing the intersection.
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3;
      cone(parts, SX + Math.cos(a) * 13, 0, SZ + Math.sin(a) * 13, 0.42, 1.05, i % 2 ? 0xff7a1a : 0xffd23f);
    }
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI / 2 + Math.PI / 4;
      box(parts, SX + Math.cos(a) * 13, 0.55, SZ + Math.sin(a) * 13, 3.4, 1.1, 0.35, 0x2a2e36);
      box(parts, SX + Math.cos(a) * 13, 1.18, SZ + Math.sin(a) * 13, 3.4, 0.18, 0.4, 0xffd23f);
    }
    // A striped crime-scene board facing the anchor.
    box(parts, SX - 11, 1.2, SZ - 11, 0.3, 2.4, 3.6, 0xf2f0e8);
    box(parts, SX - 11.1, 1.6, SZ - 11, 0.06, 0.5, 3.2, 0xff4455);
    box(parts, SX - 11, 0.15, SZ - 11, 1.6, 0.3, 4.4, 0x6a4a2a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.visible = false; // cordon belongs on the road only while a run is live
    this.sceneMesh = mesh;
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.name = 'crime-scene-kit';
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnUnit(i: number): Unit | null {
    const g = this.game;
    const dist = 115 + i * 48;
    for (let tries = 0; tries < 6; tries++) {
      const horiz = Math.random() < 0.5;
      const dir = Math.random() < 0.5 ? -1 : 1;
      const d = dist + tries * 18;
      // Right-hand lane for travel toward the scene (travel direction is -dir).
      const x = horiz ? SX + dir * d : SX + dir * 2.2;
      const z = horiz ? SZ - dir * 2.2 : SZ + dir * d;
      if (Math.abs(x) > City.EXTENT - 10 || Math.abs(z) > City.EXTENT - 10) continue;
      if (g.vehicles.some((v) => !v.destroyed && (v.position.x - x) ** 2 + (v.position.z - z) ** 2 < 144)) continue;
      const yaw = horiz ? (dir > 0 ? -Math.PI / 2 : Math.PI / 2) : dir > 0 ? Math.PI : 0;
      const car = g.spawnVehicle('police', new THREE.Vector3(x, 0.9, z), yaw);
      car.driver = 'ai'; car.siren = true;
      const driver = new Driver(car);
      driver.lane = 2.2;
      driver.cruise = 21 + i * 1.5;
      driver.aggression = 0.45;
      const goal = new THREE.Vector3(SX, 0, SZ);
      driver.goal = goal;
      return { car, driver, goal, done: false, intercepted: false, arrived: false, parked: false };
    }
    return null;
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'SCENE CLOSED', small: 'Patrol intercepts run 10:00-22:00' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'SCENE', small: 'The next dispatch is on its way' }); return; }
    if (!this.game.player.vehicle) { this.game.bus.emit('toast', { big: 'DRIVE TO INTERCEPT', small: 'Get in a car - the units are already rolling' }); return; }
    this.active = true;
    this.idx = 0; this.intercepted = 0; this.heatTaken = 0;
    this.endsAt = this.game.time + DURATION;
    this.lastHitAt = this.game.time;
    this.acc = 0;
    this.units = [];
    let spawned = 0;
    for (let i = 0; i < 4; i++) { const u = this.spawnUnit(i); if (u) { this.units.push(u); spawned++; } }
    if (spawned < 4) { // fall back: a single local unit at the anchor still makes a run
      this.finish(false, 'NO DISPATCH', `${spawned} of 4 units rolled - scene is clear`);
      return;
    }
    const fromWitness = this.witnessReady; this.witnessReady = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'patrol-interceptor-run', text: 'Cut off 4 dispatched units before they reach the crime scene' });
    this.game.bus.emit('toast', { big: 'INTERCEPT LIVE', small: fromWitness ? 'Witness called it in - 4 units rolling, hold 1.5 s on each' : `4 units rolling - hold ${HOLD} s on each, finish pays ${PAY.big} dollars` });
    this.playSound();
  }

  private intercept(u: Unit) {
    if (!this.active || u.done || !this.units[this.idx] || this.units[this.idx] !== u) return;
    if (u.car.destroyed) return;
    const fast = this.game.time - this.lastHitAt < DOUBLE_UNDER;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.lastHitAt = this.game.time;
    u.done = true; u.intercepted = true; this.intercepted++;
    // Block and disable: stop the driver, kill the siren, park it with hazards on.
    u.driver.hold = true; u.driver.goal = null;
    u.car.siren = false; u.car.hazards = true;
    u.car.input.throttle = 0; u.car.input.steer = 0; u.car.input.handbrake = true;
    this.game.bus.emit('cash', { amount: pay, reason: 'patrol unit intercepted' });
    this.game.bus.emit('toast', { big: `UNIT ${this.idx + 1}/4 CUT OFF`, small: `+${pay} dollars${fast ? ' (under 40 s - double!)' : ''} - disabled at the kerb` });
    this.playSound();
    this.advance();
    if (this.intercepted >= 4) this.finish(true, 'ALL UNITS CUT OFF', `Heat refunded - bonus +${PAY.big} dollars`);
  }

  private advance() {
    while (this.idx < this.units.length && this.units[this.idx].done) this.idx++;
    if (this.idx >= this.units.length && this.active && this.intercepted < 4)
      this.finish(false, 'RUN OVER', `${this.intercepted} of 4 units cut off - the rest reached the scene`);
  }

  private miss(u: Unit, why: string) {
    if (!this.active || u.done) return;
    u.done = true; u.arrived = true;
    this.endsAt -= 10;
    this.heatTaken += 50;
    this.game.wanted?.addHeat(50);
    this.game.bus.emit('toast', { big: 'UNIT REACHED THE SCENE', small: `${why} - 10 s off the clock, +50 heat` });
    this.playSound();
    if (u.car && !u.car.destroyed) {
      u.driver.hold = true; u.driver.goal = null; u.car.siren = false;
      u.car.input.throttle = 0; u.car.input.steer = 0; u.car.input.handbrake = true;
    }
    this.advance();
  }

  private finish(won: boolean, big: string, small: string) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 20;
    this.setHud('');
    this.targetRing.setVisible(false);
    this.sceneBeam.setVisible(false);
    this.sceneRing.setVisible(false);
    if (this.sceneMesh) this.sceneMesh.visible = false;
    for (const u of this.units) {
      if (!u.parked && u.car && !u.car.destroyed && this.game.player.vehicle !== u.car) {
        try { this.game.removeVehicle(u.car); } catch { /* already gone */ }
      }
      u.parked = true;
    }
    this.units = [];
    if (won) {
      // Refund the arrival heat, clamped to what is actually on the books.
      let refunded = 0;
      const w: any = (this.game as any).wanted;
      if (w && this.heatTaken > 0) {
        refunded = Math.min(this.heatTaken, Math.max(0, w.heat));
        if (refunded > 0) w.addHeat(-refunded);
      }
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'patrol interceptor run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'patrol-interceptor-run' });
      this.game.bus.emit('toast', { big, small: `All 4 cut off - heat refunded ${refunded} - bonus +${PAY.big} dollars` });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'patrol-interceptor-run' });
      this.game.bus.emit('toast', { big, small });
    }
    this.playSound();
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number) {
    if (!this.active) return;
    for (const u of this.units) {
      if (u.done || u.car.destroyed) continue;
      try { u.driver.update(dt, this.game.vehicles); } catch { /* driver fault: keep the unit parked */ }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR || this.active;
    if (this.group.visible !== near) this.group.visible = near;
    if (!near) return;
    if (this.sceneMesh) this.sceneMesh.visible = this.active;
    this.sceneRing.setVisible(this.active);
    // A witness call anywhere in the city lights up the start blip.
    const w: any = (this.game as any).witnesses;
    const called = typeof w?.called === 'number' ? w.called : -1;
    if (called > this.lastCalled) {
      this.lastCalled = called;
      if (!this.active) { this.witnessReady = true; this.game.bus.emit('toast', { big: 'WITNESS CALLED IT IN', small: 'A patrol intercept is live - drive to the gold ring at 287, 287' }); }
    } else if (called >= 0) this.lastCalled = called;
    if (!this.active) {
      this.sceneBeam.setVisible(false);
      this.targetRing.setVisible(false);
      if (this.open() && this.game.time >= this.nextAt) {
        this.blip.color = this.witnessReady ? '#ff4455' : '#ffd23f';
        this.blip.x = CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
      }
      this.setHud(this.open() ? (this.witnessReady ? 'WITNESS CALL - intercept live at the ring' : '') : 'PATROL INTERCEPT - 10:00-22:00');
      const p = this.game.player.position;
      if (this.open() && this.game.time >= this.nextAt && this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'patrol-intercept-start', x: CX, y: 1, z: CZ, r: 7, priority: 4, vehicleOk: true,
          label: this.witnessReady ? 'Start the intercept - witness called it in' : `Start the intercept - 4 units, finish ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    if (this.game.dead || this.game.time >= this.endsAt) { this.finish(false, 'TIME UP', `${this.intercepted} of 4 units cut off`); return; }
    // 1 Hz arrival check: a unit inside the cordon has reached the scene.
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      for (const u of this.units) {
        if (u.done) continue;
        if (u.car.destroyed) { u.done = true; this.advance(); continue; }
        if ((u.car.position.x - SX) ** 2 + (u.car.position.z - SZ) ** 2 < ARRIVE_R * ARRIVE_R) { this.miss(u, `Unit ${this.units.indexOf(u) + 1} made it in`); if (!this.active) break; }
      }
    }
    const cur = this.units[this.idx];
    this.sceneBeam.setVisible(true);
    this.sceneRing.setColor(0xff4455);
    if (cur && !cur.done) {
      const c = cur.car.position;
      this.blip.x = c.x; this.blip.z = c.z; this.blip.color = '#ff4455';
      this.game.frameBlips.push(this.blip);
      if (Math.abs(c.x - this.ringX) > 1 || Math.abs(c.z - this.ringZ) > 1) {
        this.ringX = c.x; this.ringZ = c.z;
        this.targetRing.setVisible(true);
        this.targetRing.set(c.x, 0.06, c.z, 3.5 + Math.sin(this.game.time * 3) * 0.3);
      }
      const p = this.game.player.position;
      const d2 = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
      if (d2 < INTERCEPT_R * INTERCEPT_R + 16 && !this.game.dead) {
        const fast = this.game.time - this.lastHitAt < DOUBLE_UNDER;
        (this.game as any).interact?.offer({
          id: `patrol-intercept-${this.idx}`, x: c.x, y: 1, z: c.z, r: INTERCEPT_R, priority: 6, hold: HOLD, vehicleOk: true,
          label: `Block unit ${this.idx + 1}/4 - ${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double!)' : ''}`,
          act: () => this.intercept(cur),
        });
      }
      const left = Math.ceil(this.endsAt - this.game.time);
      const fastLeft = Math.max(0, Math.ceil(DOUBLE_UNDER - (this.game.time - this.lastHitAt)));
      this.setHud(`INTERCEPT - ${left}s - unit ${this.idx + 1}/4 - ${this.intercepted} cut off${fastLeft > 0 ? ` - double in ${fastLeft}s` : ''}`);
    } else {
      this.targetRing.setVisible(false);
      this.setHud(`INTERCEPT - ${Math.ceil(this.endsAt - this.game.time)}s - ${this.intercepted} cut off`);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      witnessReady: this.witnessReady, idx: this.idx, intercepted: this.intercepted,
      units: this.units.length, heatTaken: this.heatTaken,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    for (const u of this.units) {
      if (u.car && !u.car.destroyed && this.game.player.vehicle !== u.car) {
        try { this.game.removeVehicle(u.car); } catch { /* already gone */ }
      }
    }
    this.units = [];
    try { this.startRing.remove(); } catch { /* already gone */ }
    try { this.sceneRing.remove(); } catch { /* already gone */ }
    try { this.targetRing.remove(); } catch { /* already gone */ }
    try { this.sceneBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry?.dispose(); });
    delete (this.game as any).patrolInterceptorRun;
  }
}
