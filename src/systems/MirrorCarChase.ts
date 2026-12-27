import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 93, CZ = -1470, NEAR = 300, TIME_LIMIT = 300;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

interface Gate { x: number; mz: number; rz: number; my: number; ry: number; done: boolean }

export class MirrorCarChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // gantry, floodlights, mirror strip, rings: run only
  private ringHandles: InstHandle[] = [];
  private hoops!: InstBatch;
  private lineMesh: THREE.Mesh | null = null;
  private lineMat: THREE.Material | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fd8', size: 9 };
  private base = 40.3;
  private gates: Gate[] = [];
  private playerCar: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private carsSpawned = false;
  private state: 'idle' | 'mirror' | 'real' | 'done' = 'idle';
  private gateIdx = 0;
  private traps = 0;
  private timeLeft = 0;
  private hintCd = 0;
  private trappedThisGate = false;
  private refreshT = 0;
  private disposed = false;
  private prevHour = -1;

  constructor(private game: Game) {
    (game as any).mirrorCarChase = this;
    this.group.name = 'mirror-car-chase';
    this.runGroup.name = 'mirror-car-chase-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* 40.3 fallback */ }
    this.buildGates();
    this.build();
    this.hoops = inst.batch('hoopThick', 8, { owner: this.group });
    this.hoops.visible = false;
    this.refreshHoops(true);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildGates() {
    this.gates = [];
    for (let i = 0; i < 4; i++) {
      const x = CX - 36 + i * 24;
      const d = 16 + (i % 2) * 4;
      const y = this.groundAt(x, CZ);
      this.gates.push({ x, mz: CZ + d, rz: CZ - d, my: this.groundAt(x, CZ + d), ry: this.groundAt(x, CZ - d), done: false });
      void y;
    }
  }

  private groundAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.base;
  }

  private build() {
    // One wooden sign stays; the offer point stays where the gantry was.
    props.add(this.group, 'sign', { x: CX, z: CZ - 28, text: 'MIRROR CHASE', color: 0x6b4a2e });
    // Everything else below is run only (hidden until a chase starts).
    props.add(this.runGroup, 'gantry', { x: CX, z: CZ - 28, text: 'MIRROR CHASE', color: 0xff4fd8 });
    props.add(this.runGroup, 'floodlight', { x: CX - 14, z: CZ - 28, rotY: 0.6, color: 0xff4fd8 });
    props.add(this.runGroup, 'floodlight', { x: CX + 14, z: CZ - 28, rotY: -0.6, color: 0xffd23f });
    props.add(this.runGroup, 'lamp', { x: CX - 12, z: CZ + 6 });
    props.add(this.runGroup, 'lamp', { x: CX + 12, z: CZ + 6 });
    props.add(this.runGroup, 'cones', { x: CX - 8, z: CZ - 24, rotY: 0.2 });
    props.add(this.runGroup, 'cones', { x: CX + 8, z: CZ - 24, rotY: Math.PI + 0.2 });
    props.add(this.runGroup, 'crates', { x: CX - 18, z: CZ - 20, rotY: 0.4 });
    props.add(this.runGroup, 'barrels', { x: CX + 18, z: CZ + 14, rotY: -0.3 });
    // The mirror line: a tall silver sheet the whole clearing is split by.
    const geo = new THREE.BoxGeometry(96, 1.4, 0.18);
    this.myGeos.push(geo);
    this.lineMat = mats.unique({ color: 0xcfe6ff, roughness: 0.15, metalness: 0.95, emissive: 0x88aaff, emissiveIntensity: 0.25 });
    this.lineMesh = new THREE.Mesh(geo, this.lineMat);
    this.lineMesh.position.set(CX, this.base + 0.7, CZ);
    this.lineMesh.castShadow = false;
    this.runGroup.add(this.lineMesh);
    this.ringHandles.push(inst.add('ring', { x: CX - 48, y: this.base + 0.06, z: CZ, scale: 2, color: 0x88aaff, owner: this.group }));
    this.ringHandles.push(inst.add('ring', { x: CX + 48, y: this.base + 0.06, z: CZ, scale: 2, color: 0x88aaff, owner: this.group }));
    this.ringHandles.push(inst.add('ring', { x: CX, y: this.groundAt(CX, CZ - 28) + 0.06, z: CZ - 28, scale: 3, color: 0xff4fd8, owner: this.group }));
    for (const h of this.ringHandles) h.setVisible(false);
  }

  private refreshHoops(force = false) {
    if (!this.hoops) return;
    const pulse = 0.55 + 0.45 * Math.sin(this.game.time * 4);
    for (let i = 0; i < 4; i++) {
      const g = this.gates[i];
      const isActive = this.state !== 'idle' && this.state !== 'done' && i === this.gateIdx;
      // mirror hoop: index i, real hoop: index 4+i
      _m.makeRotationY(Math.PI / 2); _m.scale(new THREE.Vector3(2.2, 2.2, 2.2)); _m.setPosition(g.x, g.my + 1.7, g.mz);
      this.hoops.setMatrixAt(i, _m);
      this.hoops.setColorAt(i, _c.setHex(g.done ? 0x555555 : isActive && this.state === 'mirror' ? 0xff4fd8 : 0x99337a));
      _m.makeRotationY(Math.PI / 2); _m.scale(new THREE.Vector3(2.2, 2.2, 2.2)); _m.setPosition(g.x, g.ry + 1.7, g.rz);
      this.hoops.setMatrixAt(4 + i, _m);
      this.hoops.setColorAt(4 + i, _c.setHex(g.done ? 0x3a7a4a : isActive && this.state === 'real' ? 0xffd23f : 0x2f8f5b));
      void pulse; void force;
    }
  }

  private isOpen(): boolean { return this.game.gfx.timeOfDay >= 17 && this.game.gfx.timeOfDay < 21; }

  private spawnCars() {
    if (this.carsSpawned) return;
    this.carsSpawned = true;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    const rivalKind = 'suv' in VEHICLE_SPECS ? 'suv' : 'sedan';
    try {
      this.playerCar = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 4, this.groundAt(CX - 4, CZ - 24) + 0.9, CZ - 24), 0, 0x8a1620);
      this.playerCar.input.handbrake = true;
    } catch { this.playerCar = null; }
    try {
      this.rival = this.game.spawnVehicle(rivalKind, new THREE.Vector3(CX + 5, this.groundAt(CX + 5, CZ - 24) + 0.9, CZ - 24), Math.PI, 0x1a1d22);
      this.rival.driver = 'ai';
    } catch { this.rival = null; }
  }

  private despawnCars() {
    for (const v of [this.playerCar, this.rival]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
      else if (v && this.game.player.vehicle === v) { /* player still in it: leave it */ }
    }
    this.playerCar = null; this.rival = null; this.carsSpawned = false;
  }

  private start() {
    if (this.state !== 'idle' || !this.isOpen()) return;
    this.spawnCars();
    const p = this.game.player.position;
    if (!this.game.player.vehicle && this.playerCar && !this.playerCar.destroyed) {
      const dx = p.x - this.playerCar.position.x, dz = p.z - this.playerCar.position.z;
      if (dx * dx + dz * dz < 225) { this.game.player.enter(this.playerCar); this.game.bus.emit('playerEnterVehicle', { vehicle: this.playerCar }); }
      else { this.game.hud.toast('GET IN YOUR CAR', 'Your dark red car waits at the gantry'); return; }
    }
    if (!this.game.player.vehicle) { this.game.hud.toast('GET IN A CAR', 'Drive to the gantry first'); return; }
    if (!charge(this.game, PAY.petty, 'mirror chase entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry fee`);
      return;
    }
    for (const g of this.gates) g.done = false;
    this.gateIdx = 0; this.traps = 0; this.timeLeft = TIME_LIMIT; this.trappedThisGate = false;
    this.state = 'mirror';
    this.refreshHoops(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-car-chase', text: 'Chase the reflection - then take the real gate' });
    this.game.hud.toast('MIRROR CHASE', 'Chase the reflection - the real gate is on the other side');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private finish(ok: boolean, why: string) {
    const done = this.state !== 'idle';
    this.state = 'done';
    if (done) {
      this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'mirror-car-chase' });
      this.game.hud.toast(ok ? 'ALL GATES BANKED' : 'CHASE OVER', why);
    }
    this.setHud('');
    this.refreshHoops(true);
    if (this.rival && !this.rival.destroyed) { this.rival.input.throttle = 0; this.rival.input.steer = 0; }
    this.state = 'idle';
    this.refreshHoops(true);
  }

  private gateHit(g: Gate, mirror: boolean) {
    const p = this.game.player.vehicle?.position ?? this.game.player.position;
    const dx = p.x - g.x, dz = p.z - (mirror ? g.mz : g.rz);
    return dx * dx + dz * dz < 16;
  }

  private updateRun(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the mirrors went dark'); return; }
    this.hintCd -= dt;
    const g = this.gates[this.gateIdx];
    if (this.state === 'mirror') {
      this.blip.x = g.x; this.blip.z = g.mz; this.blip.color = '#ff4fd8';
      if (this.gateHit(g, true)) {
        this.state = 'real'; this.trappedThisGate = false; this.refreshHoops(true);
        this.game.hud.toast('REFLECTION CAUGHT', 'Now take the REAL gate - opposite side of the line!');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(g.x, 2, g.mz) });
      } else if (this.gateHit(g, false) && this.hintCd <= 0) {
        this.hintCd = 3; this.game.hud.toast('NOT YET', 'That is the real gate - chase the pink reflection first');
      }
    } else if (this.state === 'real') {
      this.blip.x = g.x; this.blip.z = g.rz; this.blip.color = '#ffd23f';
      if (!this.trappedThisGate && this.gateHit(g, true)) {
        this.trappedThisGate = true; this.traps++;
        takeUpTo(this.game, PAY.petty, 'mirror trap');
        this.game.wanted.addHeat(20);
        this.game.hud.toast('MIRROR TRAP!', `-${PAY.petty} dollars, +20 heat - that was only a reflection`);
      } else if (this.gateHit(g, false)) {
        g.done = true;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'mirror chase real gate' });
        this.game.hud.toast('REAL GATE BANKED', `+${PAY.petty} dollars`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(g.x, 2, g.rz) });
        this.gateIdx++;
        if (this.gateIdx >= this.gates.length) {
          if (this.traps === 0) this.game.bus.emit('cash', { amount: PAY.score, reason: 'mirror chase flawless' });
          else this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror chase complete' });
          this.finish(true, this.traps === 0 ? `Flawless - +${PAY.score} dollars bonus` : `Complete - +${PAY.job} dollars bonus`);
          return;
        }
        this.state = 'mirror'; this.refreshHoops(true);
      }
    }
    this.game.frameBlips.push(this.blip);
    this.setHud(this.state === 'mirror'
      ? `MIRROR ${this.gateIdx + 1}/4 - chase the reflection - ${Math.ceil(this.timeLeft)}s`
      : `REAL GATE ${this.gateIdx + 1}/4 - opposite side! - ${Math.ceil(this.timeLeft)}s`);
  }

  private updateRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed || this.state === 'idle') return;
    const p = this.game.player.vehicle ?? null;
    const tx = p ? p.position.x - p.forward(_v).x * 10 : this.gates[this.gateIdx].x;
    const tz = p ? p.position.z - p.forward(_v).z * 10 : this.gates[this.gateIdx].mz;
    const dx = tx - r.position.x, dz = tz - r.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.01) return;
    const diff = Math.atan2(dx, dz) - r.yaw;
    const norm = Math.atan2(Math.sin(diff), Math.cos(diff));
    r.input.steer = Math.max(-1, Math.min(1, -norm * 1.6));
    r.input.throttle = dist > 8 ? 0.75 : 0.35;
    r.input.handbrake = false;
    void dt;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.isOpen();
    const h = this.game.gfx.timeOfDay;
    if (this.prevHour !== -1 && this.prevHour >= 17 && h >= 21 && this.state === 'idle') this.despawnCars();
    this.prevHour = h;
    if (open && !this.carsSpawned) this.spawnCars();
    if (!open && this.state === 'idle' && this.carsSpawned) this.despawnCars();
    const running = this.state === 'mirror' || this.state === 'real';
    this.runGroup.visible = running;
    this.hoops.visible = running;
    for (const h of this.ringHandles) h.setVisible(running);
    if (this.lineMat) (this.lineMat as THREE.MeshStandardMaterial).emissiveIntensity = running ? 0.25 + 0.15 * Math.sin(this.game.time * 2) : 0.1;
    this.refreshT -= dt;
    if (this.refreshT <= 0) { this.refreshT = 0.25; if (this.state !== 'idle') this.refreshHoops(); }
    if (this.state !== 'idle') { this.updateRun(dt); this.updateRival(dt); return; }
    this.setHud('');
    if (open && !this.game.dead) {
      const p = this.game.player.position;
      const gx = CX, gz = CZ - 28;
      if ((p.x - gx) ** 2 + (p.z - gz) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'mirror-car-chase', x: gx, y: this.base + 1, z: gz, r: 12, priority: 3, vehicleOk: true,
          label: `Mirror Chase - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      }
    }
  }

  busy(): boolean { return this.state === 'mirror' || this.state === 'real'; }

  stop() { if (this.state !== 'idle') this.finish(false, 'Chase called off'); }

  debug() {
    return {
      active: this.state === 'mirror' || this.state === 'real',
      visible: this.group.visible,
      state: this.state, gate: this.gateIdx, traps: this.traps, timeLeft: Math.round(this.timeLeft), open: this.isOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.despawnCars();
    this.hoops?.dispose();
    for (const h of this.ringHandles) h.remove();
    for (const g of this.myGeos) g.dispose();
    this.lineMat?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.userData.prop) m.geometry?.dispose(); });
    this.hud?.remove();
    delete (this.game as any).mirrorCarChase;
  }
}
