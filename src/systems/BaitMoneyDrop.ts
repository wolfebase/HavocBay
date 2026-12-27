import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const SX = -51, SZ = 13; // 20 m east along the sidewalk: z 13 m off the 0 road, x 31 m off -82
const NEAR = 300;
const MAX_BUNDLES = 3;
const BUNDLE_COST = 100;
const HEAT_DECAY = 5;
const COP_HEAT = 15;
const COP_PENALTY_S = 10;
const OPEN_H = 11, CLOSE_H = 19;

const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(0.7, 0.35, 0.5);
const _fwd = new THREE.Vector3();

interface Pursuer { model: CharacterModel; x: number; z: number; yaw: number; }
interface Bundle { active: boolean; x: number; z: number; car: Vehicle | null; peds: Pursuer[]; }

export class BaitMoneyDrop implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private bundles: Bundle[] = [{ active: false, x: 0, z: 0, car: null, peds: [] }, { active: false, x: 0, z: 0, car: null, peds: [] }, { active: false, x: 0, z: 0, car: null, peds: [] }];
  private batch: InstBatch;
  private rings: InstHandle[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private disposed = false;
  private thrown = 0;
  private collected = 0;
  private copLost = 0;
  private pedTaken = 0;
  private penaltyT = 0;
  private checkAcc = 0;
  private heatAcc = 0;
  private t = 0;

  constructor(private game: Game) {
    (game as any).baitMoneyDrop = this;
    this.group.name = 'bait-money-drop';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: SX, z: SZ, rotY: Math.PI, text: 'BAIT MONEY', color: 0xffc62e });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ - 2.4, rotY: Math.PI, text: 'BAIT', color: 0xffc62e });
    props.add(this.group, 'lamp', { x: SX + 4.2, z: SZ + 1.2 });
    props.add(this.group, 'crates', { x: SX - 4.4, z: SZ + 0.6, rotY: 0.3 });
    props.add(this.group, 'bench', { x: SX + 2.4, z: SZ + 2.4, rotY: -0.2 });
    props.add(this.group, 'cart', { x: SX - 2.6, z: SZ - 3.4, rotY: 0.5 });
    this.batch = inst.batch('box', MAX_BUNDLES, { owner: this.group, color: 0x2fbf4f });
    for (let i = 0; i < MAX_BUNDLES; i++) {
      this.rings.push(inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 1.6, color: 0xffd23f, owner: this.group, visible: false }));
      _m.compose(_p.set(0, -10, 0), _q.identity(), _s); this.batch.setMatrixAt(i, _m);
    }
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* heat is a bonus */ }
  }

  private sound(vol: number) {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol });
  }

  private liveBundles(): Bundle[] {
    return this.bundles.filter((b) => b.active);
  }

  private startRun() {
    this.active = true; this.thrown = 0; this.collected = 0; this.copLost = 0; this.pedTaken = 0; this.penaltyT = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'bait-money', text: 'Bait money - throw 3 bundles, grab them back first' });
  }

  private throwBundle() {
    if (this.game.dead || !this.open() || this.penaltyT > 0 || this.thrown >= MAX_BUNDLES) return;
    const slot = this.bundles.find((b) => !b.active);
    if (!slot) return;
    if (this.game.player.cash < BUNDLE_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${BUNDLE_COST} dollars needed for a bundle`); return; }
    if (!this.active) this.startRun();
    const p = this.game.player.position;
    const yaw = this.game.player.vehicle ? this.game.player.vehicle.yaw : this.game.player.facing;
    const lx = THREE.MathUtils.clamp(p.x + Math.sin(yaw) * 13, -140, -20);
    const lz = THREE.MathUtils.clamp(p.z + Math.cos(yaw) * 13, -14, 20);
    slot.active = true; slot.x = lx; slot.z = lz; slot.car = null; slot.peds = [];
    this.thrown++;
    this.game.bus.emit('cash', { amount: -BUNDLE_COST, reason: 'bait bundle' });
    this.addHeat(25);
    this.spawnChasers(slot);
    this.syncBundles();
    this.game.hud.toast('BUNDLE THROWN', 'Cops and peds are heading for the cash - grab it back first');
    this.sound(0.5);
  }

  private spawnChasers(slot: Bundle) {
    const cars = this.bundles.reduce((n, b) => n + (b.car && !b.car.destroyed ? 1 : 0), 0);
    if (typeof this.game.spawnVehicle === 'function' && cars < 4) {
      const side = this.thrown % 2 === 0 ? -1 : 1;
      try {
        const car = this.game.spawnVehicle('police', new THREE.Vector3(slot.x + side * 30, 0.9, 0), Math.atan2(slot.x - (slot.x + side * 30), slot.z), 0x1a2a4a);
        car.driver = 'ai'; car.siren = true; car.input.handbrake = false;
        slot.car = car;
      } catch { slot.car = null; }
    }
    const pedCount = this.bundles.reduce((n, b) => n + b.peds.length, 0);
    for (let i = 0; i < 2 && pedCount + slot.peds.length < 6; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + slot.x * 0.01 + i * 0.13));
      const px = slot.x + (i === 0 ? -16 : 16), pz = SZ + (i === 0 ? -1 : 1.5);
      m.object.position.set(px, 0, pz);
      m.object.rotation.y = Math.atan2(slot.x - px, slot.z - pz);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      slot.peds.push({ model: m, x: px, z: pz, yaw: Math.atan2(slot.x - px, slot.z - pz) });
    }
  }

  private clearChasers(slot: Bundle) {
    if (slot.car && !slot.car.destroyed && this.game.player.vehicle !== slot.car) {
      try { this.game.removeVehicle(slot.car); } catch { /* already gone */ }
    }
    slot.car = null;
    for (const pr of slot.peds) this.group.remove(pr.model.object);
    slot.peds.length = 0;
  }

  private syncBundles() {
    for (let i = 0; i < MAX_BUNDLES; i++) {
      const b = this.bundles[i];
      if (b.active) { _m.compose(_p.set(b.x, 0.35, b.z), _q.identity(), _s); this.batch.setMatrixAt(i, _m); this.rings[i].set(b.x, 0.06, b.z, 1.7); this.rings[i].setVisible(true); }
      else { _m.compose(_p.set(0, -10, 0), _q.identity(), _s); this.batch.setMatrixAt(i, _m); this.rings[i].setVisible(false); }
    }
  }

  private resolveCop(slot: Bundle) {
    slot.active = false;
    this.clearChasers(slot);
    this.copLost++;
    this.penaltyT = COP_PENALTY_S;
    this.addHeat(COP_HEAT);
    this.game.hud.toast('COP GOT THE CASH', `+${COP_HEAT} heat - throws locked ${COP_PENALTY_S} seconds`);
    this.syncBundles();
    this.maybeEnd();
  }

  private resolvePed(slot: Bundle) {
    slot.active = false;
    this.clearChasers(slot);
    this.pedTaken++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bait bundle taken by ped' });
    this.game.hud.toast('PED GRABBED IT', `Only +${PAY.job} dollars recovered`);
    this.syncBundles();
    this.maybeEnd();
  }

  private collect(slot: Bundle) {
    slot.active = false;
    this.clearChasers(slot);
    this.collected++;
    this.game.bus.emit('cash', { amount: BUNDLE_COST, reason: 'bait bundle re-collected' });
    this.game.hud.toast(`BUNDLE BACK ${this.collected}/3`, `+${BUNDLE_COST} dollars - cops were chasing the cash`);
    this.sound(0.6);
    this.syncBundles();
    this.maybeEnd();
  }

  private maybeEnd() {
    if (!this.active) return;
    if (this.collected >= MAX_BUNDLES) {
      this.active = false;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'all bait bundles re-collected' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bait-money' });
      this.game.hud.toast('ALL THREE BACK', `Bonus +${PAY.gig} dollars - heat followed the cash`);
      this.setHud(''); this.sound(0.7);
      return;
    }
    if (this.thrown >= MAX_BUNDLES && this.liveBundles().length === 0) {
      this.active = false;
      if (this.copLost > 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'bait-money' }); this.game.hud.toast('BAIT RUN OVER', `${this.collected}/3 back - cops took ${this.copLost}`); }
      else { this.game.bus.emit('mission', { kind: 'pass', id: 'bait-money' }); this.game.hud.toast('BAIT RUN OVER', `${this.collected}/3 back - peds took the rest`); }
      this.setHud('');
    }
  }

  private stop() {
    if (!this.active && this.liveBundles().length === 0) return;
    this.active = false;
    for (const b of this.bundles) { b.active = false; this.clearChasers(b); }
    this.syncBundles();
    this.setHud('');
  }

  private steerCar(slot: Bundle, dt: number) {
    const v = slot.car;
    if (!v || v.destroyed) return;
    const tx = slot.x - v.position.x, tz = slot.z - v.position.z;
    const dist = Math.hypot(tx, tz);
    if (dist < 3) return;
    const fwd = v.forward(_fwd);
    const ang = Math.atan2(fwd.x * tz - fwd.z * tx, fwd.x * tx + fwd.z * tz);
    let throttle = Math.abs(ang) > 2.2 && dist < 30 ? -0.7 : 1;
    v.input.steer = THREE.MathUtils.clamp((throttle < 0 ? -1 : 1) * ang * 2.2, -1, 1);
    if (v.speed > (dist > 40 ? 26 : dist > 16 ? 20 : 12) && throttle > 0) throttle = -0.3;
    if (dist < 8) throttle = v.speed > 3 ? -0.5 : 0;
    v.input.throttle = throttle;
    v.input.handbrake = false;
    void dt;
  }

  private movePed(slot: Bundle, pr: Pursuer, dt: number) {
    const dx = slot.x - pr.x, dz = slot.z - pr.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.1) return;
    const speed = 4.3;
    const step = Math.min(dist, speed * dt);
    pr.x += (dx / dist) * step; pr.z += (dz / dist) * step;
    const want = Math.atan2(dx, dz);
    pr.yaw += Math.atan2(Math.sin(want - pr.yaw), Math.cos(want - pr.yaw)) * Math.min(1, dt * 6);
    pr.model.object.position.set(pr.x, 0, pr.z);
    pr.model.object.rotation.y = pr.yaw;
    pr.model.locomote(speed);
    pr.model.update(dt);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    this.t += dt;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.penaltyT > 0) this.penaltyT = Math.max(0, this.penaltyT - dt);

    const p = this.game.player.position;
    const nearStall = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;

    // heat decays 5/s while a cop car chases a live bundle (tick in 0.2 s steps)
    if (this.active) {
      const chasing = this.bundles.some((b) => b.active && b.car && !b.car.destroyed);
      if (chasing) { this.heatAcc += HEAT_DECAY * dt; if (this.heatAcc >= 1) { this.heatAcc -= 1; this.addHeat(-1); } }
      else this.heatAcc = 0;
    }

    // chasers move every frame; arrivals resolve at 5 Hz (only when near a bundle)
    for (const b of this.bundles) {
      if (!b.active) continue;
      if (b.car && !b.car.destroyed) this.steerCar(b, dt);
      const camNear = (cam.x - b.x) ** 2 + (cam.z - b.z) ** 2 < 120 * 120;
      if (camNear) for (const pr of b.peds) this.movePed(b, pr, dt);
    }
    this.checkAcc += dt;
    if (this.checkAcc >= 0.2) {
      this.checkAcc = 0;
      const nearBundle = this.bundles.some((b) => b.active && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 35 * 35);
      if (nearBundle) {
        for (const b of [...this.bundles]) {
          if (!b.active) continue;
          if (b.car && !b.car.destroyed && (b.car.position.x - b.x) ** 2 + (b.car.position.z - b.z) ** 2 < 10.2) { this.resolveCop(b); continue; }
          if (b.peds.some((pr) => (pr.x - b.x) ** 2 + (pr.z - b.z) ** 2 < 2.6)) this.resolvePed(b);
        }
      }
    }
    for (let i = 0; i < MAX_BUNDLES; i++) {
      const b = this.bundles[i];
      if (b.active) this.rings[i].set(b.x, 0.06, b.z, 1.6 + Math.sin(this.t * 4 + i) * 0.25);
    }

    // offers: collect a live bundle first, else throw from the stall
    if (!this.game.dead) {
      let offered = false;
      if (this.active) {
        for (const b of this.bundles) {
          if (b.active && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < 12.25) {
            (this.game as any).interact?.offer({ id: 'bait-collect', x: b.x, y: 1, z: b.z, r: 3.5, priority: 5, label: `Re-collect bundle - +${BUNDLE_COST} dollars`, act: () => this.collect(b), vehicleOk: true });
            offered = true;
          }
        }
      }
      if (!offered && nearStall) {
        if (!this.open()) {
          (this.game as any).interact?.offer({ id: 'bait-closed', x: SX, y: 1, z: SZ, r: 6, priority: 3, label: 'BAIT MONEY - opens 11:00', act: () => this.game.hud.toast('BAIT MONEY', 'Opens 11:00, closes 19:00'), vehicleOk: true });
        } else if (this.penaltyT <= 0 && this.thrown < MAX_BUNDLES && !this.bundles.every((b) => b.active)) {
          (this.game as any).interact?.offer({ id: 'bait-throw', x: SX, y: 1, z: SZ, r: 6, priority: 3, label: `Throw bait bundle - ${BUNDLE_COST} dollars`, act: () => this.throwBundle(), vehicleOk: true });
        } else if (this.penaltyT > 0) {
          (this.game as any).interact?.offer({ id: 'bait-penalty', x: SX, y: 1, z: SZ, r: 6, priority: 3, label: `Throws locked - ${Math.ceil(this.penaltyT)}s`, act: () => {}, vehicleOk: true });
        }
      }
    }

    if (this.active) {
      const live = this.liveBundles().length;
      this.setHud(`BAIT ${this.collected}/3 back - ${live} live${this.penaltyT > 0 ? ` - locked ${Math.ceil(this.penaltyT)}s` : ''}`);
      const first = this.liveBundles()[0];
      if (first) { this.blip.x = first.x; this.blip.z = first.z; this.game.frameBlips.push(this.blip); }
    } else {
      if (nearStall) this.setHud(this.open() ? 'BAIT MONEY - throw a bundle, beat the cops to it' : 'BAIT MONEY - opens 11:00');
      else this.setHud('');
      this.blip.x = SX; this.blip.z = SZ;
      if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 < 900) this.game.frameBlips.push(this.blip);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, thrown: this.thrown, collected: this.collected, live: this.liveBundles().length, copLost: this.copLost, pedTaken: this.pedTaken, penaltyT: Math.round(this.penaltyT), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const b of this.bundles) { b.active = false; this.clearChasers(b); }
    this.batch.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).baitMoneyDrop;
  }
}
