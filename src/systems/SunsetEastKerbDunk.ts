import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 480, CZ = 480;
const NEAR = 300;
const NEED = 3;
const SAND = 0xe8c99a, CORAL = 0xff6b5e, TURQ = 0x2fd8c8;
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}
function cyl(parts: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number, seg = 12) {
  const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed();
  g.translate(x, y, z);
  const n = g.attributes.position.count, arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  parts.push(g);
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return geo;
}
function angDiff(a: number, b: number): number { return Math.atan2(Math.sin(a - b), Math.cos(a - b)); }

export class SunsetEastKerbDunk implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lampMat = mats.unique({ color: 0x332200, emissive: CORAL, emissiveIntensity: 1.4, roughness: 0.5 });
  private armMat = mats.unique({ color: 0xff6b5e, roughness: 0.45, metalness: 0.4, emissive: 0xff6b5e, emissiveIntensity: 0.25 });
  private ball: THREE.Mesh | null = null;
  private arm: THREE.Group | null = null;
  private barker: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff6b5e', size: 8 };
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private disposed = false;
  private live = false;
  private left = 0;
  private dunks = 0;
  private nextAuto = 0;
  private checkAcc = 0;
  private leverAngle = Math.PI;
  private targetAngle = Math.PI;
  private lastStandX = CX - 6;
  private lastStandZ = CZ;
  private prevPX = 0;
  private prevPZ = 0;
  private havePrev = false;
  private throwT = -1;
  private throwFrom = new THREE.Vector3();
  private throwHit = false;
  private lampPulse = 0;

  constructor(private game: Game) {
    (game as any).sunsetEastKerbDunk = this;
    this.group.name = 'sunset-east-kerb-dunk';
    game.gfx.scene.add(this.group);
    this.liveGroup.name = 'sunset-east-kerb-dunk-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.myMats.push(this.lampMat, this.armMat);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: TURQ, owner: this.group });
    this.buildTank();
    this.buildLever();
    this.buildBarker();
    this.buildCar();
    props.add(this.group, 'neon', { x: CX - 2.5, y: 4.4, z: CZ + 3.4, rotY: Math.PI, text: 'DUNK', color: CORAL });
    props.add(this.liveGroup, 'stall', { x: CX - 6, z: CZ - 4, rotY: Math.PI / 2, text: 'DUNK 3 WIN', color: TURQ });
    props.add(this.liveGroup, 'lamp', { x: CX + 3, z: CZ - 4, color: 0xffe0b0 });
    props.add(this.liveGroup, 'floodlight', { x: CX - 4, z: CZ + 4, color: 0xfff2cc });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + 120;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, true); });
  }

  private buildTank() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 4.4, 0.22, 3.4, CX, 0.11, CZ, 0x9a8f7a);
    box(parts, 3.4, 1.5, 2.6, CX, 0.97, CZ, TURQ);
    box(parts, 3.4, 0.16, 2.6, CX, 1.8, CZ, 0x1d7a70);
    box(parts, 3.8, 0.14, 3.0, CX, 1.95, CZ, CORAL);
    box(parts, 3.0, 0.85, 1.9, CX, 1.28, CZ, 0x27b8e8);
    box(parts, 0.9, 0.5, 0.7, CX, 2.35, CZ - 0.5, 0x6b4a2a);
    box(parts, 0.12, 0.12, 1.7, CX, 2.7, CZ - 0.5, 0xffd23f);
    box(parts, 0.12, 0.5, 0.12, CX - 0.65, 2.42, CZ - 0.5, 0xffd23f);
    box(parts, 0.12, 0.5, 0.12, CX + 0.65, 2.42, CZ - 0.5, 0xffd23f);
    box(parts, 0.22, 2.4, 0.22, CX - 2.4, 1.2, CZ - 1.2, 0x4a463e);
    box(parts, 0.22, 2.4, 0.22, CX + 2.4, 1.2, CZ - 1.2, 0x4a463e);
    cyl(parts, 0.14, 2.2, CX - 2.4, 1.2, CZ - 1.2, SAND);
    box(parts, 0.3, 0.3, 0.3, CX - 2.4, 2.6, CZ - 1.2, CORAL);
    box(parts, 0.3, 0.3, 0.3, CX + 2.4, 2.6, CZ - 1.2, CORAL);
    // lever rail: base + track the arm rides on, merged with the tank
    cyl(parts, 0.5, 0.35, CX, 2.15, CZ - 1.2, 0x8a6d1a);
    box(parts, 3.2, 0.18, 0.5, CX, 2.05, CZ - 1.2, 0x4a463e);
    for (let i = 0; i < 6; i++) box(parts, 0.18, 0.22, 0.18, CX - 1.4 + i * 0.56, 2.2, CZ - 1.2, TURQ);
    const geo = merge(parts);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const lampGeo = new THREE.SphereGeometry(0.22, 10, 8);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX - 2.4, 2.95, CZ - 1.2);
    this.group.add(lamp);
    const ballGeo = new THREE.SphereGeometry(0.17, 10, 8);
    this.myGeos.push(ballGeo);
    this.ball = new THREE.Mesh(ballGeo, mats.uniqueBasic({ color: CORAL }));
    this.myMats.push(this.ball.material as THREE.Material);
    this.ball.visible = false;
    this.group.add(this.ball);
  }

  private buildLever() {
    this.arm = new THREE.Group();
    this.arm.position.set(CX, 2.32, CZ - 1.2);
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 0.22, 0.22, 2.6, 0, 0, -1.3, 0xff6b5e);
    box(parts, 0.5, 0.5, 0.5, 0, 0.1, -2.6, 0xffd23f);
    cyl(parts, 0.2, 0.4, 0, 0, -2.6, 0xffffff, 10);
    const geo = merge(parts);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.armMat);
      mesh.castShadow = false;
      this.arm.add(mesh);
    }
    this.arm.rotation.y = this.leverAngle;
    this.group.add(this.arm);
  }

  private buildBarker() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(CX + 3.2, 0, CZ - 3.6);
    m.object.rotation.y = Math.PI * 0.8;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.barker = m;
  }

  private buildCar() {
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 5.5, 0.9, CZ), Math.PI / 2, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() {
    if (this.live || this.disposed || this.game.dead) return;
    const p = this.game.player.position;
    this.lastStandX = p.x; this.lastStandZ = p.z;
    this.prevPX = p.x; this.prevPZ = p.z; this.havePrev = true;
    this.targetAngle = Math.atan2(p.x - CX, p.z - (CZ - 1.2));
    this.leverAngle = this.targetAngle;
    if (this.arm) this.arm.rotation.y = this.leverAngle;
    this.live = true;
    this.left = 60 + Math.random() * 30;
    this.dunks = 0; this.throwT = -1; this.checkAcc = 0;
    this.liveGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-east-kerb-dunk', text: `Dunk lever tracks your last stand - ${NEED} dunks - ${Math.ceil(this.left)}s` });
    this.game.hud.toast('DUNK LEVER LIVE!', 'Stand still, then throw as it swings toward you');
  }
  busy(): boolean { return this.live; }

  private stop(ok: boolean, silent = false) {
    if (!this.live) return;
    this.live = false; this.throwT = -1; this.checkAcc = 0;
    this.liveGroup.visible = false;
    if (this.ball) this.ball.visible = false;
    this.setHud('');
    if (silent) return;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sunset-east-kerb-dunk' });
  }

  private inSwing(): boolean {
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return false;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 144) return false;
    const bearing = Math.atan2(p.x - CX, p.z - (CZ - 1.2));
    return Math.abs(angDiff(this.leverAngle, bearing)) < 0.42;
  }

  private throwBall() {
    if (!this.live || this.throwT >= 0 || this.disposed) return;
    this.throwHit = this.inSwing();
    this.throwFrom.copy(this.game.player.position).setY(1.6);
    this.throwT = 0;
    if (this.ball) { this.ball.visible = true; this.ball.position.copy(this.throwFrom); }
  }

  private resolveThrow() {
    if (this.throwHit) {
      this.dunks++;
      this.lampPulse = 1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset kerb dunk' });
      this.game.bus.emit('mission', { kind: 'objective', id: 'sunset-east-kerb-dunk', text: `${this.dunks}/${NEED} dunks` });
      this.game.hud.toast('DUNK!', `+${PAY.petty} dollars - ${this.dunks}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(CX, 1.5, CZ) });
      if (this.dunks >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset kerb dunk banked' });
        this.game.hud.toast('TANK BANKED!', `+${PAY.job} dollars`);
        this.stop(true);
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('MISSED THE SWING!', 'Costs 10 seconds - wait for the lever');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_003.ogg', { volume: 0.45, position: _v.set(CX, 1.5, CZ) });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 3) * 0.5 + this.lampPulse * 2.5;
    this.lampPulse = Math.max(0, this.lampPulse - d * 2);
    if (this.arm) this.armMat.emissiveIntensity = this.live && this.inSwing() ? 1.2 : 0.25;

    if (!this.live) {
      this.setHud('');
      // auto-start every 6 real minutes, 15:00-22:00
      const h = this.game.gfx.timeOfDay;
      if (h >= 15 && h < 22 && this.game.time >= this.nextAuto && !this.game.dead) {
        this.nextAuto = this.game.time + 360;
        this.start();
      } else if (h < 15 || h >= 22) {
        this.nextAuto = Math.max(this.nextAuto, this.game.time + 60);
      }
    } else {
      this.left -= d;
      if (this.left <= 0) { this.game.hud.toast('TIME UP!', `${this.dunks}/${NEED} dunks`); this.stop(false); }
      else {
        // swing check 10 Hz only while live: a stand is a sample barely moved since the last one
        this.checkAcc += d;
        if (this.checkAcc >= 0.1) {
          this.checkAcc = 0;
          const p = this.game.player.position;
          if (!this.game.player.vehicle && !this.game.dead) {
            if (this.havePrev && Math.hypot(p.x - this.prevPX, p.z - this.prevPZ) < 0.8) {
              this.lastStandX = p.x; this.lastStandZ = p.z;
              this.targetAngle = Math.atan2(p.x - CX, p.z - (CZ - 1.2));
            }
            this.prevPX = p.x; this.prevPZ = p.z; this.havePrev = true;
          }
        }
        const diff = angDiff(this.targetAngle, this.leverAngle);
        const step = 1.35 * d;
        this.leverAngle += Math.abs(diff) <= step ? diff : Math.sign(diff) * step;
        if (this.arm) this.arm.rotation.y = this.leverAngle;
        this.setHud(`DUNK ${this.dunks}/${NEED} - ${Math.ceil(this.left)}s - ${this.inSwing() ? 'THROW NOW!' : 'wait for swing'}`);
      }
    }

    if (this.throwT >= 0) {
      this.throwT += d;
      const k = Math.min(1, this.throwT / 0.6);
      if (this.ball) {
        this.ball.position.lerpVectors(this.throwFrom, _v.set(CX, 2.1, CZ - 0.5), k);
        this.ball.position.y += Math.sin(k * Math.PI) * 1.5;
      }
      if (k >= 1) { this.throwT = -1; if (this.ball) this.ball.visible = false; this.resolveThrow(); }
    }
    if (this.barker && (cam.x - (CX + 3.2)) ** 2 + (cam.z - (CZ - 3.6)) ** 2 < 14400) this.barker.update(d);
    this.game.frameBlips.push(this.blip);
    if (this.game.dead) return;
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function') return;
    const p = this.game.player.position;
    if (this.game.player.vehicle) return;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 > 49) return;
    if (!this.live) {
      interact.offer({ id: 'sunset-east-dunk-join', x: CX, y: 1, z: CZ, r: 7, priority: 3, label: 'Join the dunk lever', act: () => this.start() });
    } else if (this.throwT < 0) {
      interact.offer({ id: 'sunset-east-dunk-throw', x: CX, y: 1, z: CZ, r: 7, priority: 4,
        label: this.inSwing() ? `THROW NOW - ${PAY.petty} dollars` : 'Throw - lever not toward you', act: () => this.throwBall() });
    }
  }

  debug() { return { active: this.live, visible: this.group.visible, dunks: this.dunks, left: Math.ceil(Math.max(0, this.left)), inSwing: this.live ? this.inSwing() : false, lever: Math.round(this.leverAngle * 100) / 100, lastStand: { x: Math.round(this.lastStandX), z: Math.round(this.lastStandZ) } }; }

  dispose() {
    this.disposed = true;
    this.stop(false, true);
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    delete (this.game as any).sunsetEastKerbDunk;
  }
}
