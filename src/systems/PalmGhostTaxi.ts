import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 504.5, CZ = -220;
const NEAR = 300;
const DOOR = { x: 501.8, z: -220 };
const SHIFT_LEN = 150;
const FARES_GOAL = 6;
const WATCH = -Math.PI / 2;
const AWAY = Math.PI / 2;

function colored(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmGhostTaxi implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private driver: CharacterModel;
  private taxi: Vehicle | null = null;
  private lampMat = mats.unique({ color: 0x201408, emissive: 0xffc233, emissiveIntensity: 1 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 8, job: true };
  private disposed = false;
  private shift = false;
  private fares = 0;
  private left = 0;
  private yaw = WATCH;
  private phaseT = 2.2;
  private away = false;
  private boardCd = 0;
  private ringAway = false;
  private lamp = 0;

  constructor(private game: Game) {
    (game as any).palmGhostTaxi = this;
    this.group.name = 'palm-ghost-taxi';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 1, rotY: -Math.PI / 2, text: 'GHOST', color: 0x2fd8ff });
    props.add(this.group, 'lamp', { x: 505.6, z: -217.5, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 506, z: -224, rotY: -Math.PI / 2, color: 0x2fd8ff });
    props.add(this.group, 'cones', { x: 503.4, z: -225.6, rotY: Math.PI / 2, color: 0xff6a3a });
    props.add(this.group, 'crates', { x: 506, z: -216.6, rotY: 0.3, color: 0x2fd8ff });
    props.add(this.group, 'barrier', { x: 505.6, z: -213.4, rotY: Math.PI / 2, color: 0xff6a3a });
    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x2fd8ff, owner: this.group });
    this.driver = new CharacterModel(MODELS.man);
    this.driver.applyLook(randomLook('worker', false, () => 0.37));
    this.driver.object.position.set(503.4, 0, -222.2);
    this.driver.object.rotation.y = WATCH;
    this.driver.whenReady.then(() => { if (!this.disposed) this.driver.play('idle', 0); }).catch(() => {});
    this.group.add(this.driver.object);
    this.spawnTaxi();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f4ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.shift; }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (w: number, h: number, d: number, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(colored(g, hex));
    };
    push(0.7, 3.1, 7, 0xf3e6d0, CX + 0.8, 1.55, CZ);
    push(0.9, 0.35, 7.6, 0xe0574f, CX + 0.8, 3.25, CZ);
    push(0.5, 0.3, 7.2, 0x2fd8ff, CX + 0.7, 2.85, CZ);
    push(0.55, 1.1, 7.2, 0xd98f6a, CX + 0.55, 0.55, CZ);
    for (let i = 0; i < 3; i++) push(0.15, 0.9, 0.9, 0x2fd8ff, CX + 0.35, 2.1, CZ - 2.2 + i * 2.2);
    push(0.2, 0.08, 6.4, 0x2fd8ff, CX - 0.2, 1.05, CZ);
    for (let i = 0; i < 4; i++) push(0.12, 1.05, 0.12, 0x9fb3b8, CX - 0.2, 0.53, CZ - 2.8 + i * 1.9);
    push(0.5, 0.08, 7.4, 0xe0574f, CX + 0.4, 3.55, CZ, 0, 0, 0.08);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.35, 1.2), this.lampMat);
    lamp.position.set(CX + 0.2, 3.05, CZ);
    lamp.castShadow = false;
    this.group.add(lamp);
  }

  private spawnTaxi() {
    if (this.taxi && !this.taxi.destroyed) return;
    this.taxi = null;
    try {
      const v = this.game.spawnVehicle('taxi', new THREE.Vector3(500.8, 0.9, -214.5), 0, 0xf2b21a);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.taxi = v;
    } catch { this.taxi = null; }
  }

  private startShift() {
    if (this.shift || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'ghost taxi shift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.shift = true; this.fares = 0; this.left = SHIFT_LEN; this.boardCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-ghost-taxi', text: 'Blind fares - board only while the driver looks away' });
    this.game.hud.toast('BLIND SHIFT', `6 fares in ${SHIFT_LEN}s - watch his back`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private board() {
    if (!this.shift || this.boardCd > 0) return;
    this.boardCd = 1.2;
    if (this.away) {
      this.fares++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(DOOR.x, 1, DOOR.z) });
      if (this.fares >= FARES_GOAL) this.bank();
      else this.game.hud.toast('CLEAN FARE', `${this.fares}/${FARES_GOAL} - in his blind`);
    } else {
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(DOOR.x, 1, DOOR.z) });
      this.game.hud.toast('HE SAW YOU', '-10 seconds, +10 heat');
    }
  }

  private bank() {
    this.shift = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'blind fares' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'palm-ghost-taxi' });
    this.game.hud.toast('SHIFT BANKED', `${PAY.job} dollars - 6 clean fares`);
    this.setHud('');
  }

  stop() {
    if (!this.shift) return;
    this.shift = false; this.fares = 0; this.left = 0; this.setHud('');
  }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const ddx = cam.x - CX, ddz = cam.z - CZ;
    const near = ddx * ddx + ddz * ddz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.taxi && this.taxi.destroyed) this.taxi = null;
    if (!this.taxi) this.spawnTaxi();
    this.boardCd -= d;
    this.phaseT -= d;
    if (this.phaseT <= 0) {
      this.phaseT = this.away ? 2.2 : 2.6;
      this.away = !this.away;
    }
    const target = this.away ? AWAY : WATCH;
    let diff = target - this.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    this.yaw += diff * Math.min(1, d * 4.5);
    if (Math.abs(diff) < 0.15) this.yaw = target;
    this.driver.object.rotation.y = this.yaw;
    if (this.driver.ready) this.driver.update(d);
    if (this.away !== this.ringAway) {
      this.ringAway = this.away;
      this.ring.setColor(this.away ? 0x39ff88 : 0x2fd8ff);
    }
    this.lamp += d;
    this.lampMat.emissiveIntensity = (this.away ? 1.4 : 0.7) + Math.sin(this.lamp * 5) * 0.5;
    const p = this.game.player.position;
    if (this.shift) {
      this.left -= d;
      if (this.left <= 0) {
        this.shift = false; this.fares = 0; this.left = 0;
        this.game.bus.emit('mission', { kind: 'fail', id: 'palm-ghost-taxi' });
        this.game.hud.toast('SHIFT OVER', 'No fares banked');
        this.setHud('');
      } else {
        this.setHud(`BLIND FARE ${this.fares}/${FARES_GOAL} - ${Math.ceil(this.left)}s left${this.away ? ' - GO' : ''}`);
        this.game.frameBlips.push(this.blip);
      }
    }
    if (!this.game.dead && !this.game.player.vehicle) {
      const atRank = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
      const atDoor = (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 < 16;
      if (!this.shift && atRank) {
        (this.game as any).interact?.offer({ id: 'palm-ghost-taxi-shift', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: `Start blind shift - ${PAY.petty} dollars`, act: () => this.startShift() });
      } else if (this.shift && atDoor) {
        (this.game as any).interact?.offer({ id: 'palm-ghost-taxi-board', x: DOOR.x, y: 1, z: DOOR.z, r: 3.5, priority: 5,
          label: this.away ? `Board blind fare ${this.fares + 1}/${FARES_GOAL}` : 'Board fare (driver watching!)', act: () => this.board() });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.shift, visible: this.group.visible, away: this.away, fares: this.fares, left: Math.max(0, Math.ceil(this.left)), hasTaxi: !!this.taxi }; }

  dispose() {
    this.disposed = true;
    this.shift = false;
    if (this.taxi && !this.taxi.destroyed && this.game.player.vehicle !== this.taxi) {
      try { this.game.removeVehicle(this.taxi); } catch { /* gone */ }
    }
    this.taxi = null;
    this.ring.remove();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).palmGhostTaxi;
  }
}
