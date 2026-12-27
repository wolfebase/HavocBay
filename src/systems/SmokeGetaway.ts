import * as THREE from 'three';
import { Driver } from '../ai/Driver';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -267, CZ = 41;
const NEAR = 300;
const RUN_TIME = 240;
const SMOKE_TIME = 6;
const DROPS: { x: number; z: number }[] = [
  { x: -223.8, z: 11 },
  { x: -223.8, z: 71 },
  { x: -310.2, z: 71 },
  { x: -310.2, z: 11 },
];
const _v = new THREE.Vector3();

export class SmokeGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private index = 0;
  private starsShed = 0;
  private heatAcc = 0;
  private catchCd = 0;
  private smokeT = 0;
  private smokeMesh: THREE.Mesh;
  private smokeMat: THREE.MeshBasicMaterial;
  private blip: Blip = { x: DROPS[0].x, z: DROPS[0].z, color: '#b8c8ff', size: 10 };
  private canister: InstHandle;
  private ring: InstHandle;
  private cars: Vehicle[] = [];
  private drivers: Driver[] = [];
  private fallbackCars: { mesh: THREE.Mesh; x: number; z: number; yaw: number }[] = [];
  private getawayCar: Vehicle | null = null;
  private patrolTimer = -1;

  constructor(private game: Game) {
    (game as any).smokeGetaway = this;
    this.group.name = 'smoke-getaway';
    this.game.gfx.scene.add(this.group);
    this.smokeMat = mats.uniqueBasic({ color: 0xb8c8ff, transparent: true, opacity: 0, depthWrite: false });
    this.smokeMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), this.smokeMat);
    this.smokeMesh.visible = false;
    this.smokeMesh.castShadow = false;
    this.group.add(this.smokeMesh);
    this.buildDressing();
    this.ring = inst.add('ring', { x: -226, y: 0.06, z: CZ, scale: 4, color: 0xb8c8ff, owner: this.group });
    this.canister = inst.add('box', { x: DROPS[0].x, y: 0.5, z: DROPS[0].z, sx: 0.6, sy: 1, sz: 0.6, color: 0x9fb6ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfe0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Busted'); });
  }

  private buildDressing() {
    props.add(this.group, 'neon', { x: -235, y: 4.2, z: CZ, rotY: Math.PI / 2, text: 'SMOKE', color: 0x9fb6ff });
    props.add(this.group, 'floodlight', { x: -234, z: CZ - 9, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: -234, z: CZ + 9, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: -233, z: CZ - 6, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: -233, z: CZ + 6, rotY: Math.PI / 2 });
    props.add(this.group, 'barrier', { x: -219, z: CZ - 6, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrier', { x: -219, z: CZ + 6, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: -226, z: CZ - 12, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: -226, z: CZ + 12, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: -233, z: CZ + 13, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: -219, z: CZ - 13, rotY: 0.2 });
    props.add(this.group, 'lamp', { x: -235, z: CZ });
    props.add(this.group, 'lamp', { x: -217, z: CZ });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    const w = (this.game as any).wanted;
    if (w && typeof w.addHeat === 'function') w.addHeat(280);
    else this.game.bus.emit('crime', { kind: 'smoke-getaway', heat: 280, position: this.game.player.position.clone() });
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.index = 0;
    this.starsShed = 0;
    this.heatAcc = 0;
    this.catchCd = 0;
    this.smokeT = 0;
    this.patrolTimer = -1;
    this.clearPatrols();
    if (!this.game.player.vehicle && typeof this.game.spawnVehicle === 'function') {
      const car = this.game.spawnVehicle('muscle', new THREE.Vector3(-226, 0.9, CZ + 4), Math.PI / 2, 0xb8c8ff);
      if (car) { this.getawayCar = car; this.game.player.enter?.(car); }
    }
    this.canister.set(DROPS[0].x, 0.5, DROPS[0].z);
    this.canister.setVisible(true);
    this.ring.set(-226, 0.06, CZ, 4);
    this.game.bus.emit('mission', { kind: 'start', id: 'smoke-getaway', text: 'Burn 4 smoke drops and shed every star' });
    this.game.hud.toast('SMOKE GETAWAY', 'Burn the cans - then drive clean');
  }

  private burn() {
    if (!this.active || this.index >= DROPS.length) return;
    const w = (this.game as any).wanted;
    const before = w?.level ?? 0;
    if (w) {
      if (typeof w.addHeat === 'function') { w.heat = Math.max(0, (w.heat ?? 0) - 100); }
      // Wanted recomputes level from heat on next refresh; force a re-read via a tiny heat nudge path
      if (typeof (w as any).refreshLevel === 'function') (w as any).refreshLevel();
    }
    const after = w?.level ?? 0;
    if (after < before) {
      this.starsShed++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'smoke star shed' });
      this.game.hud.toast('STAR SHED', `+${PAY.job} dollars - smoke lit the street`);
    } else {
      this.game.hud.toast('SMOKE BURNED', 'No star to shed - heat still climbing');
    }
    const d = DROPS[this.index];
    this.smokeT = SMOKE_TIME;
    this.smokeMesh.position.set(d.x, 2, d.z);
    this.smokeMesh.visible = true;
    this.patrolTimer = 3;
    this.canister.setVisible(false);
    this.index++;
    if (this.index >= DROPS.length) {
      this.end(true, 'CLEAN');
    } else {
      this.canister.set(DROPS[this.index].x, 0.5, DROPS[this.index].z);
      this.canister.setVisible(true);
      this.blip.x = DROPS[this.index].x;
      this.blip.z = DROPS[this.index].z;
    }
  }

  private spawnPatrol() {
    if (this.cars.length + this.fallbackCars.length >= 3) return;
    const p = this.game.player.position;
    const ang = Math.random() * Math.PI * 2;
    const x = THREE.MathUtils.clamp(p.x + Math.cos(ang) * 55, -400, 400);
    const z = THREE.MathUtils.clamp(p.z + Math.sin(ang) * 55, -400, 400);
    if (typeof this.game.spawnVehicle === 'function') {
      const car = this.game.spawnVehicle('police', new THREE.Vector3(x, 0.9, z), -ang + Math.PI / 2, 0x2255cc);
      if (car) {
        car.driver = 'ai';
        car.siren = true;
        const d = new Driver(car);
        d.lane = 2.2;
        d.cruise = 26;
        d.aggression = 0.6;
        d.goal = p;
        this.cars.push(car);
        this.drivers.push(d);
        return;
      }
    }
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.8, 4.2), mats.std({ color: 0x2255cc, roughness: 0.4, metalness: 0.4 }));
    mesh.position.set(x, 0.6, z);
    mesh.castShadow = false;
    this.group.add(mesh);
    this.fallbackCars.push({ mesh, x, z, yaw: -ang });
  }

  private clearPatrols() {
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.drivers.length = 0;
    for (const f of this.fallbackCars) { this.group.remove(f.mesh); f.mesh.geometry.dispose(); }
    this.fallbackCars.length = 0;
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.smokeT = 0;
    this.smokeMesh.visible = false;
    this.canister.setVisible(false);
    this.patrolTimer = -1;
    this.clearPatrols();
    if (this.getawayCar && !this.getawayCar.destroyed) {
      if (this.game.player.vehicle === this.getawayCar) this.game.player.exit();
      this.game.removeVehicle(this.getawayCar);
    }
    this.getawayCar = null;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'smoke getaway gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'smoke-getaway' });
      this.game.hud.toast('CLEAN GETAWAY', `Gig paid +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'smoke-getaway' });
      this.game.hud.toast('GETAWAY FAILED', why);
    }
    this.setHud('');
  }

  stop() { this.end(false, 'Called off'); }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 18 && hour < 23;
    const p = this.game.player.position;
    const distStart = (p.x + 226) ** 2 + (p.z - CZ) ** 2;

    if (!this.active) {
      if (open && !this.game.dead && distStart < 36) {
        (this.game as any).interact?.offer({
          id: 'smoke-getaway-start', x: -226, y: 1, z: CZ, r: 6, priority: 4, vehicleOk: true,
          label: `Start smoke getaway - ${PAY.gig} dollars gig`,
          act: () => this.start(),
        });
      }
      this.setHud(distStart < 36 && open ? 'SMOKE GETAWAY - burn cans, shed stars' : '');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    this.catchCd -= d;

    const drop = DROPS[this.index];
    if (drop && !this.game.dead) {
      const distDrop = (p.x - drop.x) ** 2 + (p.z - drop.z) ** 2;
      if (distDrop < 16) {
        (this.game as any).interact?.offer({
          id: 'smoke-getaway-burn', x: drop.x, y: 1, z: drop.z, r: 4, priority: 5, vehicleOk: true,
          label: `Burn smoke can ${this.index + 1} of 4 - shed a star`,
          act: () => this.burn(),
        });
      }
      this.blip.x = drop.x; this.blip.z = drop.z;
      this.game.frameBlips.push(this.blip);
    }

    if (this.smokeT > 0) {
      this.smokeT -= d;
      const k = 1 - Math.max(0, this.smokeT) / SMOKE_TIME;
      const s = 1 + k * 7;
      this.smokeMesh.scale.set(s, s * 0.7, s);
      (this.smokeMat as THREE.MeshBasicMaterial).opacity = 0.55 * (1 - k);
      if (this.smokeT <= 0) this.smokeMesh.visible = false;
    }

    if (this.patrolTimer > 0) {
      this.patrolTimer -= d;
      if (this.patrolTimer <= 0) {
        this.spawnPatrol();
        const w = (this.game as any).wanted;
        if (w?.addHeat) w.addHeat(50);
        this.game.hud.toast('PATROL INBOUND', 'Drive clean before it arrives');
      }
    }

    for (let i = 0; i < this.cars.length; i++) {
      const c = this.cars[i];
      if (c.destroyed) continue;
      this.drivers[i].goal = p;
      this.drivers[i].update(d, this.game.vehicles);
    }
    for (const f of this.fallbackCars) {
      const dxp = p.x - f.x, dzp = p.z - f.z;
      const len = Math.hypot(dxp, dzp) || 1;
      f.yaw = Math.atan2(dxp, dzp);
      f.x += (dxp / len) * 9 * d;
      f.z += (dzp / len) * 9 * d;
      f.mesh.position.set(f.x, 0.6, f.z);
      f.mesh.rotation.y = f.yaw;
    }

    this.heatAcc += d;
    if (this.heatAcc >= 1) {
      this.heatAcc = 0;
      const speed = this.game.player.vehicle ? Math.abs(this.game.player.vehicle.speed) : 0;
      const slow = !this.game.player.vehicle || speed < 2;
      for (const c of this.cars) {
        if (c.destroyed) continue;
        if (c.position.distanceToSquared(p) < 36 && slow && this.catchCd <= 0) {
          this.catchCd = 8;
          this.timeLeft -= 10;
          this.game.hud.toast('PINNED BY PATROL', '-10 seconds');
          break;
        }
      }
      if (this.cars.length === 0 && this.fallbackCars.length === 0 && this.index < DROPS.length) {
        const w = (this.game as any).wanted;
        if (w?.level > 0 && w.level <= 2 && this.smokeT <= 0) this.spawnPatrol();
      }
    }

    const w = (this.game as any).wanted;
    this.setHud(`SMOKE ${this.index}/4 - ${Math.ceil(this.timeLeft)}s - ${w ? w.level : 0} stars - ${Math.round(p.distanceTo(_v.set(drop?.x ?? p.x, 0, drop?.z ?? p.z)))}m`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, drops: this.index, starsShed: this.starsShed, timeLeft: Math.max(0, Math.round(this.timeLeft)), patrols: this.cars.length + this.fallbackCars.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPatrols();
    if (this.getawayCar && !this.getawayCar.destroyed) {
      if (this.game.player.vehicle === this.getawayCar) this.game.player.exit();
      this.game.removeVehicle(this.getawayCar);
    }
    this.getawayCar = null;
    this.ring?.remove();
    this.canister?.remove();
    this.smokeMat.dispose();
    this.smokeMesh.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).smokeGetaway;
  }
}
