/**
 * S1483 Shadow Driver - steal the car while its driver is watching the game.
 * At (-72, 41), 17:00-23:00, an on-foot offer starts a 4-minute run over 5
 * parked cars. Each driver watches a shop window on the east sidewalk; his
 * sight cone (G4) sweeps north and south. Slip in from behind the driver and
 * hotwire only while he looks away - caught in his cone for 2 s costs 25 heat
 * and 10 s. Each clean slip-in pays PAY.job; all five pays PAY.job.
 * At most 5 cars, 3 driver peds (pooled for the current + next two cars),
 * one blip, cone heat checked 1 Hz. Falls back to a mats shell if
 * game.spawnVehicle is unavailable, and to a local driver if needed.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = -72, CZ = 41;
const NEAR = 340;
const DURATION = 240;
const OPEN_H = 17, CLOSE_H = 23;
const COOLDOWN = 20;
const CAR_X = -75.5;
const DRIVER_X = -73;
const VIEW = 13, HALF = 0.55;
const HOTWIRE_R = 4.5;
const BUMP_R = 2.2;
const SPOT_COST = 10, SPOT_HEAT = 25;
const PAINTS = [0x2a6fd8, 0xd8121f, 0xe8e8e8, 0x2e8b57, 0x6b4fa0];
const KINDS = ['sedan', 'sports', 'muscle', 'suv', 'sedan-sports'];
const TARGET_Z = [22, 32, 42, 52, 62];

const _eye = new THREE.Vector3();
const _you = new THREE.Vector3();

interface Target { x: number; z: number; vehicle: Vehicle | null; shell: THREE.Mesh | null; stolen: boolean; }
interface DriverSlot {
  model: CharacterModel | null; cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial;
  target: number; phase: number; speed: number; yaw: number;
}

export class ShadowDriverTheft implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private targets: Target[] = [];
  private slots: DriverSlot[] = [];
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private spotCd = 0;
  private seenT = 0;
  private coneAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).shadowDriverTheft = this;
    this.group.name = 'shadow-driver-theft';
    this.dynGroup.name = 'shadow-driver-theft-dyn';
    this.dynGroup.visible = false;
    this.buildStreet();
    this.buildSlots();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.finish(false, 'Run over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shadowdriver', name: 'SHADOW DRIVER', glyph: 'S', bg: '#1a2a5a',
        rows: () => [
          { t: 'Shop row', s: this.state === 'active' ? `Theft live - ${this.idx}/5 stolen` : (this.hoursOpen() ? `Open 17:00-23:00 - all five pays ${PAY.job} dollars` : 'Closed 17:00-23:00'), c: '#ffd23f' },
          { t: 'Start a theft run', s: `${PAY.job} dollars per car`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state, stolen: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), cars: this.targets.length, drivers: this.slots.filter((s) => s.model).length,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildStreet() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    for (let i = 0; i < 6; i++) { // lamp posts on both pavements
      const z = 16 + i * 10;
      box(0.35, 4.2, 0.35, -92.5, 2.1, z); box(1.4, 0.15, 1.4, -92.5, 4.3, z);
      box(0.35, 4.2, 0.35, -71.5, 2.1, z); box(1.4, 0.15, 1.4, -71.5, 4.3, z);
    }
    const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ color: 0x4a4f57, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildSlots() {
    for (let i = 0; i < 3; i++) {
      const coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
      const geo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
      this.geos.push(geo);
      const cone = new THREE.Mesh(geo, coneMat);
      cone.castShadow = false; cone.renderOrder = 2; cone.visible = false;
      this.dynGroup.add(cone);
      let model: CharacterModel | null = null;
      try {
        model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('casual', i % 2 === 1, () => 0.31 + i * 0.13));
        model.object.visible = false;
        model.whenReady.then(() => model?.play('idle', 0)).catch(() => {});
        this.dynGroup.add(model.object);
      } catch { model = null; }
      this.slots.push({ model, cone, coneMat, target: -1, phase: i * 2.1, speed: 0.42 + i * 0.07, yaw: Math.PI / 2 });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private driverPos(t: number): { x: number; z: number } { return { x: DRIVER_X, z: TARGET_Z[t] + 1 }; }

  private driverYaw(slot: DriverSlot): number {
    return Math.PI / 2 + Math.sin(this.game.time * slot.speed + slot.phase) * 1.35;
  }

  private inCone(dx: number, dz: number, yaw: number): boolean {
    const dist = Math.hypot(dx, dz);
    if (dist > VIEW || dist < 0.001) return false;
    const off = Math.atan2(dx, dz) - yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private slotFor(t: number): DriverSlot | undefined { return this.slots.find((s) => s.target === t); }

  private assignDrivers() {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      const t = this.idx + i;
      s.target = t < this.targets.length ? t : -1;
      const show = s.target >= 0 && !this.targets[s.target].stolen;
      s.cone.visible = show && this.state === 'active';
      if (s.model) s.model.object.visible = show && this.state === 'active';
      if (s.target >= 0 && s.model) {
        const d = this.driverPos(s.target);
        s.model.object.position.set(d.x, 0, d.z);
      }
    }
  }

  private buildShell(x: number, z: number, color: number): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(4.4, 0.7, 1.8).toNonIndexed(); body.translate(0, 0.65, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(2.2, 0.6, 1.6).toNonIndexed(); cab.translate(-0.2, 1.25, 0); parts.push(cab);
    for (const [wx, wz] of [[-1.5, 0.85], [1.5, 0.85], [-1.5, -0.85], [1.5, -0.85]] as const) {
      const w = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 10).toNonIndexed();
      w.rotateX(Math.PI / 2); w.translate(wx, 0.34, wz); parts.push(w);
    }
    const merged = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(4.4, 1.2, 1.8), mats.std({ color, roughness: 0.35, metalness: 0.5 }));
    if (merged) this.geos.push(merged);
    mesh.position.set(x, 0, z); mesh.castShadow = false; mesh.userData.noBatch = true;
    this.dynGroup.add(mesh);
    return mesh;
  }

  private spawnCars() {
    this.targets = [];
    for (let i = 0; i < TARGET_Z.length; i++) {
      let vehicle: Vehicle | null = null; let shell: THREE.Mesh | null = null;
      const kind = KINDS[i % KINDS.length];
      if (typeof this.game.spawnVehicle === 'function' && kind in VEHICLE_SPECS) {
        try {
          vehicle = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, TARGET_Z[i]), 0, PAINTS[i % PAINTS.length]);
          vehicle.input.handbrake = true; vehicle.input.throttle = 0; vehicle.input.steer = 0;
        } catch { vehicle = null; }
      }
      if (!vehicle) shell = this.buildShell(CAR_X, TARGET_Z[i], PAINTS[i % PAINTS.length]);
      this.targets.push({ x: CAR_X, z: TARGET_Z[i], vehicle, shell, stolen: false });
    }
  }

  start() { this.startRun(); }

  private startRun() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SHOP ROW CLOSED', 'Shadow driving runs 17:00-23:00'); return; }
    if (this.game.player?.vehicle) return;
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION;
    this.spotCd = 0; this.seenT = 0; this.coneAcc = 0;
    this.spawnCars();
    this.dynGroup.visible = true;
    this.assignDrivers();
    this.markTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-driver-theft', text: 'Steal 5 cars while their drivers look away' });
    this.game.hud.toast('SHADOW DRIVER', 'Slip in behind the driver - only when his cone turns away');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markTarget() {
    const t = this.targets[this.idx];
    if (!t) return;
    this.ring.set(t.x, 0.06, t.z, 4); this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.blip.x = t.x; this.blip.z = t.z;
  }

  private stealCurrent() {
    if (this.state !== 'active') return;
    const t = this.targets[this.idx];
    const slot = this.slotFor(this.idx);
    if (!t || t.stolen || !slot) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - t.x, p.z - t.z) > HOTWIRE_R) return;
    const d = this.driverPos(this.idx);
    if (Math.hypot(p.x - d.x, p.z - d.z) < BUMP_R) { this.spot('He felt you bump into him'); return; }
    if (this.inCone(p.x - d.x, p.z - d.z, slot.yaw)) { this.spot('He saw you - too slow'); return; }
    t.stolen = true;
    if (t.vehicle && !t.vehicle.destroyed && this.game.player.vehicle !== t.vehicle) {
      try { t.vehicle.input.handbrake = true; this.game.removeVehicle(t.vehicle); } catch { /* gone */ }
    }
    if (t.shell) { this.dynGroup.remove(t.shell); t.shell = null; }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow driver slip-in' });
    this.game.hud.toast(`SLIP-IN ${this.idx + 1}/5`, `+${PAY.job} dollars - vanish before he turns back`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= this.targets.length) { this.finish(true); return; }
    this.assignDrivers();
    this.markTarget();
  }

  private spot(why: string) {
    if (this.state !== 'active' || this.spotCd > 0) return;
    this.spotCd = 4; this.seenT = 0;
    this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
    try { this.game.wanted?.addHeat(SPOT_HEAT); } catch { /* optional */ }
    this.game.hud.toast('SPOTTED', `${why} - -${SPOT_COST}s and +${SPOT_HEAT} heat`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false, 'Spotted too often');
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'shadow driver - all five' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-driver-theft' });
      this.game.hud.toast('ALL FIVE STOLEN', `Gig bonus +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-driver-theft' });
      this.game.hud.toast('THEFT FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    for (const t of this.targets) {
      if (t.vehicle && !t.vehicle.destroyed && this.game.player?.vehicle !== t.vehicle) {
        try { t.vehicle.input.handbrake = true; this.game.removeVehicle(t.vehicle); } catch { /* gone */ }
      }
      if (t.shell) { this.dynGroup.remove(t.shell); t.shell = null; }
    }
    this.targets = [];
    for (const s of this.slots) {
      s.target = -1; s.cone.visible = false;
      if (s.model) s.model.object.visible = false;
    }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.seenT = 0;
  }

  private coneTick() {
    if (this.state !== 'active' || this.spotCd > 0) { this.seenT = 0; return; }
    const p = this.game.player.position;
    for (const s of this.slots) {
      if (s.target < 0 || !s.model) continue;
      const d = this.driverPos(s.target);
      const dx = p.x - d.x, dz = p.z - d.z;
      if (!this.inCone(dx, dz, s.yaw)) continue;
      let seen = true;
      try { seen = los(this.game, _eye.set(d.x, 1.6, d.z), _you.set(p.x, p.y + 0.6, p.z)); } catch { /* no walls here */ }
      if (seen) {
        this.seenT++;
        if (this.seenT >= 2) this.spot('Caught in his sight cone');
        return;
      }
    }
    this.seenT = Math.max(0, this.seenT - 1);
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud(''); return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      this.coneAcc += dt;
      if (this.coneAcc >= 1) { this.coneAcc = 0; this.coneTick(); }
      const t = this.targets[this.idx];
      this.setHud(t ? `SHADOW ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s - slip in while the cone turns away` : '');
      if (!camFar) {
        this.dynGroup.visible = true;
        for (const s of this.slots) {
          if (s.target < 0) continue;
          s.yaw = this.driverYaw(s);
          const d = this.driverPos(s.target);
          s.cone.position.set(d.x, 0.08, d.z);
          s.cone.rotation.y = s.yaw;
          if (s.model) { s.model.object.position.set(d.x, 0, d.z); s.model.object.rotation.y = s.yaw; }
          const dx = p.x - d.x, dz = p.z - d.z;
          s.coneMat.color.setHex(this.inCone(dx, dz, s.yaw) ? 0xff4433 : (Math.hypot(dx, dz) < VIEW ? 0xffc833 : 0x66ff99));
          if (Math.hypot(dx, dz) < BUMP_R && this.spotCd <= 0) this.spot('Too close to the driver');
        }
        if (t && !this.game.player.vehicle) {
          this.blip.x = t.x; this.blip.z = t.z;
          this.game.frameBlips.push(this.blip);
          const slot = this.slotFor(this.idx);
          const nearCar = Math.hypot(p.x - t.x, p.z - t.z) < HOTWIRE_R;
          const d = slot ? this.driverPos(this.idx) : null;
          const safe = slot && d && Math.hypot(p.x - d.x, p.z - d.z) > BUMP_R && !this.inCone(p.x - d.x, p.z - d.z, slot.yaw);
          if (nearCar && safe) {
            (this.game as any).interact?.offer({
              id: 'shadow-driver-slip', x: t.x, y: 1, z: t.z, r: HOTWIRE_R, priority: 8, hold: 1.2,
              label: `Slip in and hotwire ${this.idx + 1}/5 - +${PAY.job} dollars`,
              act: () => this.stealCurrent(),
            });
          } else if (nearCar) {
            (this.game as any).interact?.offer({
              id: 'shadow-driver-wait', x: t.x, y: 1, z: t.z, r: HOTWIRE_R, priority: 8,
              label: 'Wait - he is watching you',
              act: () => this.game.hud.toast('HE IS WATCHING', 'Move off his sight cone, then slip in'),
            });
          }
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.dynGroup.visible = false;
    this.ring.set(CX, 0.06, CZ, 4);
    if (!this.hoursOpen()) {
      this.ring.setColor(0x888888); this.ring.setVisible(true);
      this.setHud(`SHADOW DRIVER 17:00-23:00 - all five pays ${PAY.job} dollars`);
      if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
        (this.game as any).interact?.offer({
          id: 'shadow-driver-closed', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: 'Shadow driving 17:00-23:00',
          act: () => this.game.hud.toast('SHOP ROW CLOSED', 'Shadow driving runs 17:00-23:00'),
        });
      }
      return;
    }
    if (this.cooldown > 0) {
      this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      this.setHud(`SHADOW DRIVER - restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.ring.setColor(0xffd23f); this.ring.setVisible(true);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    this.setHud(`SHADOW DRIVER - 5 cars, each ${PAY.job} dollars, all five ${PAY.job} dollars`);
    if (!this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
      (this.game as any).interact?.offer({
        id: 'shadow-driver-start', x: CX, y: 1, z: CZ, r: 5, priority: 6,
        label: `Start shadow theft - 5 cars, all five ${PAY.job} dollars`,
        act: () => this.startRun(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    for (const s of this.slots) s.coneMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).shadowDriverTheft;
  }
}
