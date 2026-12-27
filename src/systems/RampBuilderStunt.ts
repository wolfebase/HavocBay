import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 700, CZ = -1400;
const BASE_Z = -1396, LIP_Z = -1412, RAMP_LEN = 16;
const NEAR = 300, NEED = 5, RUN_S = 360, OPEN_H = 9, CLOSE_H = 18;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Angle { name: string; deg: number; target: number; color: number }
const ANGLES: Angle[] = [
  { name: 'HOP', deg: 12, target: 9, color: 0x3cdc5a },
  { name: 'AIR', deg: 22, target: 17, color: 0xffd23f },
  { name: 'FLY', deg: 34, target: 28, color: 0xff5a2a },
];

function ground(game: Game, x: number, z: number, fb: number): number {
  try { const y = game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat fallback */ }
  return fb;
}

/** Ramp Builder Stunt - shape the ramp, then land where that angle puts you. A shallow HOP
 *  drops short, a steep FLY carries far; the landing pad moves with the angle you built.
 *  Land 5 matched jumps in 6 minutes (09:00-18:00) for PAY.big. Overshoot buries the car. */
export class RampBuilderStunt implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private rampGroup = new THREE.Group();
  private ring!: InstHandle;
  private pads!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a2a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private baseY = 88;
  private angleIdx = 1;
  private active = false;
  private landed = 0;
  private timeLeft = 0;
  private attempts = 0;
  private showCar: ReturnType<Game['spawnVehicle']> | null = null;
  private airborne = false;
  private takeZ = 0;
  private takeSpeed = 0;
  private apexY = 0;
  private landVy = 0;
  private checkAcc = 0;
  private rampBuilt = false;

  constructor(private game: Game) {
    (game as any).rampBuilderStunt = this;
    this.group.name = 'ramp-builder-stunt';
    game.gfx.scene.add(this.group);
    this.baseY = ground(game, CX, BASE_Z, 88);
    this.build();
    this.rampGroup.position.set(CX, this.baseY, BASE_Z);
    this.group.add(this.rampGroup);
    this.ring = inst.add('ring', { x: CX, y: this.baseY + 0.1, z: BASE_Z - 4, scale: 4, color: 0xffd23f, owner: this.group });
    this.pads = inst.batch('ring', 5, { owner: this.group, base: _m.clone().makeScale(2.2, 2.2, 2.2) });
    this.pads.count = 5;
    this.applyAngle(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'rampbuilder', name: 'RAMP', glyph: 'R', bg: '#b0302a',
      rows: () => [{ t: 'Ramp Builder Stunt', s: this.active ? `${this.landed}/${NEED} matched - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - build it, land 5 matched`, c: '#ffd98a' },
        { t: 'Start a run', s: `${NEED} jumps in ${RUN_S / 60} minutes`, act: () => this.start() },
        { t: `Set angle: ${ANGLES[this.angleIdx].name} ${ANGLES[this.angleIdx].deg} deg`, s: 'HOP 12 - AIR 22 - FLY 34', act: () => this.cycleAngle() }],
    });
  }

  private build() {
    const gy = this.baseY;
    const lipY = gy + Math.sin((ANGLES[this.angleIdx].deg * Math.PI) / 180) * RAMP_LEN;
    props.add(this.group, 'gantry', { x: CX - 6, y: gy, z: BASE_Z - 6, rotY: Math.PI / 2, text: 'RAMP', color: 0xff5a2a });
    props.add(this.group, 'neon', { x: CX + 8, y: gy + 4.2, z: CZ - 8, rotY: -Math.PI / 2, text: 'RAMP', color: 0xff5a2a });
    props.add(this.group, 'crates', { x: CX - 9, y: gy, z: CZ + 8, rotY: 0.2, color: 0xd8a050 });
    props.add(this.group, 'crates', { x: CX + 9, y: gy, z: CZ + 9, rotY: -0.15, color: 0x2a6fd8 });
    props.add(this.group, 'barrier', { x: CX - 7, y: gy, z: BASE_Z + 3, rotY: 0.1, color: 0xff5a2a });
    props.add(this.group, 'barrier', { x: CX + 7, y: gy, z: BASE_Z + 3, rotY: -0.1, color: 0xff5a2a });
    props.add(this.group, 'lamp', { x: CX - 9, y: gy, z: BASE_Z - 2, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 9, y: gy, z: BASE_Z - 2, color: 0xffd23f });
    // Ramp plate + side rails live in rampGroup, pivoting at the south (low) end.
    const plateGeo = new THREE.BoxGeometry(6.4, 0.45, RAMP_LEN);
    const plate = new THREE.Mesh(plateGeo, mats.std({ color: 0x3a4a5a, roughness: 0.6, metalness: 0.35 }));
    plate.position.set(0, 0.25, -RAMP_LEN / 2);
    plate.castShadow = false; plate.receiveShadow = true;
    this.rampGroup.add(plate);
    for (const side of [-1, 1]) {
      const railGeo = new THREE.BoxGeometry(0.35, 0.9, RAMP_LEN);
      const rail = new THREE.Mesh(railGeo, mats.std({ color: 0xff5a2a, roughness: 0.5, metalness: 0.3 }));
      rail.position.set(side * 3.05, 0.7, -RAMP_LEN / 2);
      rail.castShadow = false;
      this.rampGroup.add(rail);
    }
    const lipGeo = new THREE.BoxGeometry(6.4, 0.9, 0.4);
    const lip = new THREE.Mesh(lipGeo, mats.basic({ color: 0xffd23f }));
    lip.position.set(0, 0.6, -RAMP_LEN + 0.2);
    this.rampGroup.add(lip);
    // Two fixed posts under the high end; scaled to the lip height on every angle change.
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1, 0.5), mats.std({ color: 0x5a626c, roughness: 0.7, metalness: 0.5 }));
      post.position.set(CX + side * 2.6, gy + 0.5, LIP_Z + 1);
      post.castShadow = false;
      this.group.add(post);
      this.supports.push(post);
    }
    void lipY;
    this.rampBuilt = true;
  }

  private supports: THREE.Mesh[] = [];

  private applyAngle(announce: boolean) {
    const a = ANGLES[this.angleIdx];
    const rad = (a.deg * Math.PI) / 180;
    this.rampGroup.rotation.x = rad;
    const lipY = this.baseY + Math.sin(rad) * RAMP_LEN;
    for (const post of this.supports) {
      const h = Math.max(0.5, lipY - this.baseY);
      post.scale.y = h;
      post.position.y = this.baseY + h / 2;
    }
    const padZ = LIP_Z - a.target;
    const padY = ground(this.game, CX, padZ, this.baseY) + 0.1;
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(CX - 8 + i * 4, padY, padZ);
      this.pads.setMatrixAt(i, _m);
      this.pads.setColorAt(i, _c.set(a.color));
    }
    this.pads.instanceMatrix.needsUpdate = true;
    this.pads.instanceColor.needsUpdate = true;
    this.ring.setColor(a.color);
    if (announce) this.game.hud.toast(`${a.name} RAMP`, `${a.deg} degrees - pad ${a.target} m past the lip`);
    this.checkAcc = 0;
  }

  cycleAngle() {
    this.angleIdx = (this.angleIdx + 1) % ANGLES.length;
    this.applyAngle(true);
    this.game.bus.emit('mission', { kind: 'objective', id: 'ramp-builder-stunt', text: `Ramp set to ${ANGLES[this.angleIdx].name} ${ANGLES[this.angleIdx].deg} degrees` });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('RAMP CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.landed = 0; this.attempts = 0; this.timeLeft = RUN_S; this.airborne = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'ramp-builder-stunt', text: 'Land 5 matched jumps' });
    this.game.hud.toast('RAMP RUN', `Land ${NEED} matched jumps - ${RUN_S / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (!this.showCar || this.showCar.destroyed) {
      try {
        if (typeof this.game.spawnVehicle === 'function') {
          this.showCar = this.game.spawnVehicle('sports', new THREE.Vector3(CX - 7, this.baseY + 0.9, BASE_Z + 6), Math.PI, 0xff5a2a);
        }
      } catch { this.showCar = null; }
    }
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'ramp-builder-stunt' });
  }

  private finish(ok: boolean) {
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ramp-builder-stunt' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'ramp builder stunt' });
      this.game.hud.toast('RAMP MASTER', `+${PAY.big} dollars`);
      this.game.wanted?.addHeat?.(10);
    } else {
      this.game.hud.toast('RUN OVER', `${this.landed}/${NEED} matched`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private nearPlayer(r: number): boolean {
    const p = this.game.player?.position;
    if (!p) return false;
    return (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  private offers() {
    if (this.disposed || !this.open()) return;
    const p = this.game.player?.position;
    if (!p) return;
    const d2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (d2 > 36 * 36) return;
    const a = ANGLES[this.angleIdx];
    const next = ANGLES[(this.angleIdx + 1) % ANGLES.length];
    (this.game as any).interact?.offer({
      id: 'ramp-builder-angle', x: CX, y: this.baseY + 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
      label: `Set ramp: ${a.name} ${a.deg} deg -> ${next.name} ${next.deg} deg`,
      act: () => this.cycleAngle(),
    });
    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'ramp-builder-start', x: CX, y: this.baseY + 1, z: BASE_Z - 4, r: 8, priority: 4, vehicleOk: true,
        label: `Start ramp run - land ${NEED} in ${RUN_S / 60} min - ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  private trackJump(dt: number) {
    const v = this.game.player?.vehicle as { grounded?: number; position: { x: number; y: number; z: number }; speedKmh: number; speed: number } | null | undefined;
    if (!v || typeof v.grounded !== 'number') return;
    const grounded = v.grounded >= 2;
    if (!this.airborne && !grounded && v.speedKmh > 18) {
      const dist = Math.hypot(v.position.x - CX, v.position.z - LIP_Z);
      if (dist < 14 && v.position.z < BASE_Z && v.position.z > LIP_Z - 4) {
        this.airborne = true;
        this.takeZ = v.position.z;
        this.takeSpeed = Math.abs(v.speed);
        this.apexY = v.position.y;
      }
    }
    if (this.airborne) {
      if (v.position.y > this.apexY) this.apexY = v.position.y;
      if (grounded && v.speedKmh < 45) {
        const flight = this.takeZ - v.position.z; // northward distance past takeoff
        this.scoreLanding(flight);
        this.airborne = false;
      }
    }
  }

  private scoreLanding(flight: number) {
    const a = ANGLES[this.angleIdx];
    const dist = Math.max(0, flight);
    this.attempts++;
    if (dist > a.target + 7) {
      this.timeLeft -= 10;
      this.game.hud.toast('BURIED', `Too far for ${a.name} - 10 seconds lost`);
    } else if (dist < a.target - 7) {
      this.timeLeft -= 10;
      this.game.hud.toast('SHORT', `Pad is ${a.target} m out - 10 seconds lost`);
    } else if (Math.abs(dist - a.target) <= 4) {
      this.landed++;
      this.game.hud.toast('MATCHED', `${a.name} landed ${this.landed}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.landed >= NEED) { this.finish(true); return; }
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('MISMATCH', `${a.name} pad missed - 10 seconds lost`);
    }
    if (this.timeLeft <= 0) this.finish(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.active) {
      this.timeLeft -= Math.min(dt, 0.05);
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.setHud(`RAMP ${ANGLES[this.angleIdx].name} ${this.landed}/${NEED} - ${Math.ceil(this.timeLeft)}s left`);
      this.game.frameBlips.push(this.blip);
      // 10 Hz angle check: confirm the built ramp still matches the selected angle.
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const want = (ANGLES[this.angleIdx].deg * Math.PI) / 180;
        if (Math.abs(this.rampGroup.rotation.x - want) > 0.01) this.applyAngle(false);
      }
      this.trackJump(dt);
    } else {
      this.setHud('');
      if (this.open() && this.nearPlayer(40)) this.game.frameBlips.push(this.blip);
    }
    this.offers();
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      angle: ANGLES[this.angleIdx].name,
      landed: this.landed,
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
      rampBuilt: this.rampBuilt,
      showCar: !!this.showCar && !this.showCar.destroyed,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.showCar && !this.showCar.destroyed && this.game.player?.vehicle !== this.showCar) {
      try { this.game.removeVehicle(this.showCar); } catch { /* already gone */ }
    }
    this.showCar = null;
    this.ring?.remove();
    this.pads?.handles.forEach((h) => h.remove());
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).rampBuilderStunt;
  }
}
