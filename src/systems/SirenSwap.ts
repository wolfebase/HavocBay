import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -176, CZ = 123;
const NEAR = 300;
const RUN_TIME = 240;
const RADIO_EVERY = 25;
const CATCH_DIST = 3;
const PARK_X = -176;
const SPOTS: readonly (readonly [number, number])[] = [[PARK_X, 92], [PARK_X, 112], [PARK_X, 132], [PARK_X, 152]];
const WAYPOINTS: readonly (readonly [number, number])[] = [[-176, 97], [-176, 117], [-176, 137], [-176, 157]];

interface Target { car: Vehicle; x: number; z: number; done: boolean; ring: InstHandle; unit: InstHandle; }

export class SirenSwap implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private targets: Target[] = [];
  private officer: CharacterModel | null = null;
  private wp = 0;
  private idx = 0;
  private done = 0;
  private timeLeft = RUN_TIME;
  private radioT = RADIO_EVERY;
  private catchCd = 0;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private best = 0;

  constructor(private game: Game) {
    (game as any).sirenSwap = this;
    this.group.name = 'siren-swap';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-siren-swap') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildDressing();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3344, owner: this.group, visible: false });
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.41));
    m.object.position.set(WAYPOINTS[0][0], 0, WAYPOINTS[0][1]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.officer = m;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Busted - the swap is blown'); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 20;
  }

  private buildDressing() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(g.toNonIndexed());
    };
    box(0.5, 0.5, 0.5, CX, 0.25, CZ - 5);
    box(0.5, 0.5, 0.5, CX, 0.25, CZ + 5);
    box(0.4, 0.9, 0.4, CX, 0.45, CZ - 3);
    box(0.4, 0.9, 0.4, CX, 0.45, CZ + 3);
    box(0.4, 0.12, 4, CX, 0.06, CZ - 7.5);
    box(0.4, 0.12, 4, CX, 0.06, CZ + 7.5);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x33404a, roughness: 0.7, metalness: 0.3 }));
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private clearCars() {
    for (const t of this.targets) {
      t.ring.remove();
      t.unit.remove();
      if (!t.car.destroyed && this.game.player.vehicle !== t.car) {
        try { this.game.removeVehicle(t.car); } catch { /* already gone */ }
      }
    }
    this.targets.length = 0;
  }

  private start() {
    if (this.active || !this.open() || this.game.dead) return;
    this.clearCars();
    if (!('police' in VEHICLE_SPECS)) return;
    const seen = new Set<Vehicle>();
    for (const u of this.game.wanted?.units ?? []) {
      if (u.car.kind === 'police' && !u.car.destroyed) seen.add(u.car);
    }
    for (const [x, z] of SPOTS) {
      if (this.targets.length >= 4) break;
      let car: Vehicle | undefined;
      for (const v of this.game.vehicles) {
        if (seen.has(v) || v.destroyed || v.kind !== 'police' || v.driver !== null) continue;
        if ((v.position.x - x) ** 2 + (v.position.z - z) ** 2 < 16) { car = v; break; }
      }
      if (!car) {
        try { car = this.game.spawnVehicle('police', new THREE.Vector3(x, 0.9, z), 0); }
        catch { continue; }
      }
      car.input.handbrake = true;
      car.input.throttle = 0;
      car.input.steer = 0;
      car.driver = null;
      car.siren = true;
      car.hazards = false;
      car.headlightsOn = true;
      const i = this.targets.length;
      const ring = inst.add('ring', { x, y: 0.06, z, scale: 2.4, color: 0xff3344, owner: this.group, visible: false });
      const unit = inst.add('box', { x, y: 1.55, z, owner: this.group, visible: false });
      unit.setTRS(x, 1.55, z, 0.9, 0.22, 0.5, 0);
      unit.setColor(i % 2 ? 0x3377ff : 0xff3344);
      this.targets.push({ car, x, z, done: false, ring, unit });
    }
    if (this.targets.length < 4) {
      this.game.hud.toast('SIREN SWAP', 'Not enough patrol cars parked here - try again in a few minutes');
      this.clearCars();
      return;
    }
    this.active = true;
    this.idx = 0;
    this.done = 0;
    this.timeLeft = RUN_TIME;
    this.radioT = RADIO_EVERY;
    this.catchCd = 0;
    this.wp = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-swap', text: 'Swap 4 patrol sirens in 4 minutes - keep the lights on' });
    this.game.hud.toast('SIREN SWAP', 'Unbolt all 4 sirens - lights stay on, sirens go in your pocket');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private unbolt(t: Target) {
    if (!this.active || t.done) return;
    t.done = true;
    this.done++;
    t.car.siren = false;
    t.car.hazards = true;
    t.car.headlightsOn = true;
    t.unit.setVisible(false);
    t.ring.setVisible(false);
    const fast = RUN_TIME - this.timeLeft < 40;
    this.game.bus.emit('cash', { amount: fast ? PAY.petty * 2 : PAY.petty, reason: `siren ${this.done} of 4 unbolted` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.done >= 4) { this.finish(); return; }
    this.idx = this.targets.findIndex((x) => !x.done);
    this.game.hud.toast(`SIREN ${this.done}/4 SWAPPED`, fast ? `Double pay - +${PAY.petty * 2} dollars` : `+${PAY.petty} dollars - lights still flashing`);
  }

  private finish() {
    const elapsed = RUN_TIME - this.timeLeft;
    const fast = elapsed < 40;
    this.active = false;
    this.startRing.setVisible(false);
    for (const t of this.targets) { t.ring.setVisible(false); t.unit.setVisible(false); }
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'siren swap complete' });
    this.game.wanted.addHeat(60);
    this.game.bus.emit('mission', { kind: 'pass', id: 'siren-swap' });
    this.game.hud.toast('SIREN SWAP COMPLETE', `All 4 sirens gone - +${PAY.big} dollars${fast ? ' - under 40 seconds, double petty paid' : ''}`);
    if (fast && this.best < 1) { this.best = 1; try { localStorage.setItem('havocbay-siren-swap', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    const m = (this.game as any).music;
    if (m && typeof m.setMood === 'function') m.setMood('drive');
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    this.startRing.setVisible(false);
    for (const t of this.targets) {
      t.ring.setVisible(false);
      t.unit.setVisible(false);
      if (!t.car.destroyed) { t.car.siren = true; t.car.hazards = false; }
    }
    this.game.bus.emit('mission', { kind: 'fail', id: 'siren-swap' });
    this.game.hud.toast('SIREN SWAP FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateOfficer(dt: number) {
    const o = this.officer;
    if (!o) return;
    const wp = WAYPOINTS[this.wp];
    const dx = wp[0] - o.object.position.x;
    const dz = wp[1] - o.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.wp = (this.wp + 1) % WAYPOINTS.length;
      o.play('idle', 0.2);
    } else {
      const speed = this.active ? 3.2 : 1.6;
      o.object.position.x += (dx / dist) * speed * dt;
      o.object.position.z += (dz / dist) * speed * dt;
      o.object.rotation.y = Math.atan2(dx, dz);
      o.play('walk', 0.15);
    }
    o.update(dt);
    if (!this.active || this.catchCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.object.position.x, p.z - o.object.position.z) < CATCH_DIST) {
      this.catchCd = 4;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('OFFICER SPOTTED YOU', '-10 seconds - keep clear of the patrol');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
    }
  }

  private radioCheck() {
    if (!this.active) return;
    this.radioT = RADIO_EVERY;
    const busy = (this.game as any).interact?.current?.()?.id?.startsWith('siren-swap-work') ?? false;
    const nearCar = this.targets.some((t) => !t.done && Math.hypot(this.game.player.position.x - t.car.position.x, this.game.player.position.z - t.car.position.z) < 6);
    if (busy || nearCar) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('RADIO CHECK', 'Caught mid-swap -10 seconds, wanted +50');
    } else {
      this.game.hud.toast('RADIO CHECK', 'You slipped away - the officer did not see you');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    if (this.catchCd > 0) this.catchCd -= dt;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) this.updateOfficer(dt);
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!open) {
      if (this.active) this.fail('The patrols shifted - 12:00 to 20:00 only');
      this.startRing.setVisible(false);
      this.setHud('SIREN SWAP - 12:00 to 20:00');
      return;
    }
    if (!this.active) {
      this.startRing.set(CX, 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(true);
      this.setHud(this.best > 0 ? 'SIREN SWAP - 12:00 to 20:00 - best: under 40 seconds' : 'SIREN SWAP - 12:00 to 20:00 - steal 4 sirens, keep the lights on');
      if (interact && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        interact.offer({
          id: 'siren-swap-start', x: CX, y: 1, z: CZ, r: 7, priority: 4, hold: 1, vehicleOk: true,
          label: `Start siren swap - 4 sirens, ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    this.radioT -= dt;
    if (this.radioT <= 0) this.radioCheck();
    if (this.timeLeft <= 0) { this.fail('Out of time - the patrol cars drove off'); return; }
    const next = this.targets[this.idx] ?? this.targets.find((t) => !t.done);
    if (!next) { this.finish(); return; }
    this.idx = this.targets.indexOf(next);
    this.blip.x = next.car.position.x;
    this.blip.z = next.car.position.z;
    this.game.frameBlips.push(this.blip);
    for (let i = 0; i < this.targets.length; i++) {
      const t = this.targets[i];
      if (t.done || t.car.destroyed) { t.ring.setVisible(false); t.unit.setVisible(false); continue; }
      const cp = t.car.position;
      t.unit.setVisible(true);
      t.unit.setTRS(cp.x, 1.55, cp.z, 0.9, 0.22, 0.5, t.car.yaw);
      if (t === next) {
        t.ring.set(cp.x, 0.06, cp.z, 2.4 + Math.sin(this.game.time * 4) * 0.3);
        t.ring.setColor(0xff3344);
        t.ring.setVisible(true);
      } else {
        t.ring.set(cp.x, 0.06, cp.z, 2.4);
        t.ring.setColor(0xffd23f);
        t.ring.setVisible(true);
      }
    }
    if (interact && !this.game.dead && this.game.player.vehicle !== next.car) {
      interact.offer({
        id: `siren-swap-work-${this.idx}`, x: next.car.position.x, y: 1, z: next.car.position.z, r: 5, priority: 6, hold: 1.5, vehicleOk: true,
        label: `Unbolt siren ${this.done + 1}/4 - ${PAY.petty} dollars`,
        act: () => this.unbolt(next),
      });
    }
    this.setHud(`SIREN SWAP ${this.done}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left - radio check in ${Math.max(0, Math.ceil(this.radioT))}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      done: this.done,
      targets: this.targets.length,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      hasOfficer: !!this.officer,
    };
  }

  dispose() {
    this.disposed = true;
    this.clearCars();
    this.myGeos.forEach((g) => g.dispose());
    this.startRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).sirenSwap;
  }
}
