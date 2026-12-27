import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { PAY } from './Bank';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';

const CX = -41, CZ = 229;
const ZONE_R = 150;
const NEAR = 300;
const RUN_S = 240;
const GATE_R = 9;
const OPEN_H = 11, CLOSE_H = 19;
const SPIN_RATE = 2.4, SPIN_KMH = 18, SPIN_CD = 2.5;

interface Gate { x: number; z: number; rotY: number; hoop: InstHandle }

const GATE_DEFS: { x: number; z: number; rotY: number }[] = [
  { x: -41, z: 188, rotY: Math.PI / 2 },
  { x: 0, z: 229, rotY: 0 },
  { x: -82, z: 229, rotY: 0 },
  { x: -41, z: 270, rotY: Math.PI / 2 },
];

export class InvertedMile implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private ring: InstHandle;
  private gates: Gate[] = [];
  private gateProps: THREE.Object3D[] = [];
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: 188, color: '#ff2fb3', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private gateIdx = 0;
  private timeLeft = 0;
  private inside = false;
  private prevInside = false;
  private spinCd = 0;
  private prevYaw = 0;
  private havePrevYaw = false;
  private acc = 0;
  private zoneToastCd = 0;
  private nearPad = false;

  constructor(private game: Game) {
    (game as any).invertedMile = this;
    this.group.name = 'inverted-mile';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: ZONE_R, color: 0xff2fb3, owner: this.group });
    for (const d of GATE_DEFS) {
      const hoop = inst.add('hoopThick', { x: d.x, y: 2.4, z: d.z, scale: 5, rotY: d.rotY, color: 0x777777, owner: this.group });
      hoop.setVisible(false); // road: only during a run
      this.gates.push({ x: d.x, z: d.z, rotY: d.rotY, hoop });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3e2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.ensureCar();
  }

  private build() {
    const g = this.group;
    this.arch = props.add(g, 'gantrywide', { x: -53, z: 188, rotY: Math.PI / 2, text: 'INVERTED\nMILE', color: 0xff2fb3 });
    this.arch.userData.noBatch = true;
    this.arch.visible = false;
    props.add(g, 'sign', { x: -41, z: 200, rotY: Math.PI, text: 'INVERTED\nMILE', color: 0xff2fb3 });
    props.add(g, 'neon', { x: -41, y: 4.2, z: 177, text: 'WHEEL LIES', color: 0xff2fb3 });
    props.add(g, 'cones', { x: -47, z: 183, rotY: Math.PI / 2, color: 0xff2fb3 });
    props.add(g, 'cones', { x: -35, z: 193, rotY: -Math.PI / 2, color: 0xff2fb3 });
    props.add(g, 'lamp', { x: -47, z: 193 });
    props.add(g, 'lamp', { x: -35, z: 183 });
    props.add(g, 'stall', { x: -47, z: 199, rotY: Math.PI, text: 'WHEEL\nSHOP', color: 0xff2fb3 });
    props.add(g, 'barrier', { x: -47, z: 200, rotY: Math.PI / 2 });
    props.add(g, 'barrier', { x: -35, z: 200, rotY: Math.PI / 2 });
    for (const d of GATE_DEFS) {
      // road: only during a run - gate gantries stand on the driving lanes
      this.gateProps.push(props.add(g, 'gantry', { x: d.x, z: d.z, rotY: d.rotY, text: 'INVERTED', color: 0xff2fb3 }));
      const off = d.rotY === 0 ? { x: 7.5, z: 0 } : { x: 0, z: 7.5 };
      this.gateProps.push(props.add(g, 'cones', { x: d.x + off.x, z: d.z + off.z, rotY: d.rotY, color: 0xff2fb3 }));
    }
    for (const p of this.gateProps) p.visible = false;
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed && this.game.vehicles.includes(this.car)) return;
    if (!this.game.vehicles || typeof this.game.spawnVehicle !== 'function') return;
    for (const v of this.game.vehicles) {
      if (v.destroyed) continue;
      const dx = v.position.x + 53, dz = v.position.z - 188;
      if (dx * dx + dz * dz < 225) { this.car = v; return; }
    }
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-53, 0.9, 188), Math.PI / 2, 0xff2fb3);
    this.car.input.handbrake = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private syncHoops() {
    for (let i = 0; i < this.gates.length; i++) {
      const h = this.gates[i].hoop;
      if (!this.running) { h.setColor(0xff2fb3); continue; }
      if (i < this.gateIdx) h.setColor(0x3cdc5a);
      else if (i === this.gateIdx) h.setColor(0xff2fb3);
      else h.setColor(0x666666);
    }
  }

  private startRun() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.gateIdx = 0;
    this.timeLeft = RUN_S;
    this.spinCd = 0;
    if (this.arch) this.arch.visible = true;
    for (const p of this.gateProps) p.visible = true;
    for (const g of this.gates) g.hoop.setVisible(true);
    this.syncHoops();
    this.game.bus.emit('mission', { kind: 'start', id: 'inverted-mile', text: 'Drive four gates - the wheel lies in the ring' });
    this.game.hud.toast('INVERTED MILE', 'The wheel lies inside the ring - unlearn it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(-41, 1, 188) });
  }

  private endRun(win: boolean) {
    if (!this.running) return;
    this.running = false;
    if (this.arch) this.arch.visible = false;
    for (const p of this.gateProps) p.visible = false;
    for (const g of this.gates) g.hoop.setVisible(false);
    this.syncHoops();
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'inverted-mile' });
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'inverted mile gig' });
      try { this.game.wanted?.addHeat(-50); } catch { /* heat optional */ }
      this.game.hud.toast('GIG BANKED', `All four gates - +${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('TIME UP', `Gates cleared ${this.gateIdx} of 4`);
    }
  }

  busy(): boolean { return this.running; }

  fixedUpdate(_dt: number) {
    const pv = this.game.player.vehicle;
    if (!pv || pv.destroyed) { this.inside = false; return; }
    const dx = pv.position.x - CX, dz = pv.position.z - CZ;
    this.inside = dx * dx + dz * dz < ZONE_R * ZONE_R;
    if (this.running && this.inside && pv.input.steer !== 0) pv.input.steer = -pv.input.steer; // only during a run: it used to flip the wheel for everybody within 150 m, all day
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const cdx = cam.x - CX, cdz = cam.z - CZ;
    const near = cdx * cdx + cdz * cdz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    this.spinCd = Math.max(0, this.spinCd - dt);
    this.zoneToastCd = Math.max(0, this.zoneToastCd - dt);
    const p = this.game.player.position;
    const padDx = p.x + 41, padDz = p.z - 188;
    this.nearPad = padDx * padDx + padDz * padDz < 36;

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      this.ensureCar();
      if (this.inside !== this.prevInside) {
        const wasInside = this.prevInside;
        this.prevInside = this.inside;
        if (this.inside && this.zoneToastCd <= 0) {
          this.zoneToastCd = 6;
          this.game.hud.toast('WHEEL LIES', 'Steering is inverted inside the ring');
        } else if (!this.inside && wasInside) {
          this.game.hud.toast('NORMAL WHEEL', 'You are out of the ring');
        }
        this.ring.setColor(this.inside ? 0xff2fb3 : 0xcc5aa8);
      }
    }

    if (!this.running && this.hoursOpen() && !this.game.dead && this.nearPad) {
      (this.game as any).interact?.offer({
        id: 'inverted-mile-start', x: -41, y: 1, z: 188, r: 6, priority: 3,
        label: `Run the Inverted Mile - 4 gates, ${RUN_S / 60} minutes`,
        vehicleOk: true,
        act: () => this.startRun(),
      });
      this.setHud('INVERTED MILE - tap / E to run: the wheel lies in the ring');
    } else if (!this.running && this.nearPad && !this.hoursOpen()) {
      this.setHud(`INVERTED MILE opens ${String(OPEN_H).padStart(2, '0')}:00 - the ring always lies`);
    } else if (!this.running) {
      this.setHud('');
    }

    if (!this.running) {
      if (this.hoursOpen()) this.game.frameBlips.push(this.blip);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false); return; }

    const v = this.game.player.vehicle;
    if (v && !v.destroyed) {
      const yaw = v.yaw;
      if (this.havePrevYaw && dt > 0 && this.inside && v.speedKmh > SPIN_KMH && this.spinCd <= 0) {
        let dy = yaw - this.prevYaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        if (Math.abs(dy / dt) > SPIN_RATE) {
          this.spinCd = SPIN_CD;
          this.timeLeft = Math.max(1, this.timeLeft - 10);
          this.game.hud.toast('SPINNED OUT', '-10 seconds');
          try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
        }
      }
      this.prevYaw = yaw;
      this.havePrevYaw = true;
    } else this.havePrevYaw = false;

    const gate = this.gates[this.gateIdx];
    if (gate && v && !v.destroyed) {
      const dx = v.position.x - gate.x, dz = v.position.z - gate.z;
      if (dx * dx + dz * dz < GATE_R * GATE_R) {
        if (this.inside) {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'inverted mile gate' });
          this.game.hud.toast(`GATE ${this.gateIdx + 1} CLEAR`, `+${PAY.job} dollars - still inverted`);
        } else {
          this.game.hud.toast(`GATE ${this.gateIdx + 1} CLEAR`, 'Outside the ring - no pay');
        }
        this.gateIdx++;
        this.syncHoops();
        if (this.gateIdx >= this.gates.length) { this.endRun(true); return; }
      }
    }

    const g = this.gates[this.gateIdx];
    if (g) { this.blip.x = g.x; this.blip.z = g.z; this.game.frameBlips.push(this.blip); }
    this.setHud(`INVERTED MILE gate ${Math.min(this.gateIdx + 1, 4)} / 4 - ${Math.ceil(this.timeLeft)}s - ${this.inside ? 'WHEEL LIES' : 'NORMAL WHEEL'}`);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      inside: this.inside,
      gate: this.gateIdx,
      timeLeft: Math.round(this.timeLeft),
      open: this.hoursOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring.remove();
    for (const g of this.gates) g.hoop.remove();
    this.gates.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).invertedMile;
  }
}
