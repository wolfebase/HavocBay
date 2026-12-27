import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 504.5, CZ = 68;
const NEAR = 300;
const NEED = 6;
const AUTO_S = 300;

const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class PalmEastPlaneShadow implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private plane: THREE.Mesh | null = null;
  private planeGeo: THREE.BufferGeometry | null = null;
  private shadowRing: InstBatch;
  private restRing!: ReturnType<typeof inst.add>;
  private ped: CharacterModel | null = null;
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private left = 75;
  private drops = 0;
  private flight = 0;
  private px = CX; private py = 36; private pz = CZ + 20;
  private shx = CX; private shz = CZ;
  private bank = 0;
  private banking = false;
  private needLeave = false;
  private dropCool = 0;
  private checkAcc = 0;
  private autoAcc = 0;
  private ringColor = -1;
  private blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).palmEastPlaneShadow = this;
    this.group.name = 'palm-east-plane-shadow';
    this.live.name = 'palm-east-plane-shadow-live';
    this.group.add(this.live);
    game.gfx.scene.add(this.group);
    this.buildPlane();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'PLANE', color: 0x14b8c4 });
    this.restRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x14b8c4, owner: this.group });
    this.shadowRing = inst.batch('ring', 1, { owner: this.live, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0x2fd8ff });
    this.shadowRing.visible = false;
    props.add(this.live, 'lamp', { x: 509, z: 62, color: 0xffd23f });
    props.add(this.live, 'floodlight', { x: 503.5, z: 74.5, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.live, 'cones', { x: 503.5, z: 71, rotY: Math.PI / 2, color: 0xff6a2a });
    this.live.visible = false;
    this.buildPed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private buildPlane() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) => {
      const g = tinted(geo, hex);
      g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(g);
    };
    const coral = 0xff6b4a, teal = 0x14b8c4, sand = 0xd8c49a, cream = 0xf2ead8, dark = 0x22303a;
    add(new THREE.CylinderGeometry(0.55, 0.4, 7.5, 10), 0, 0.7, 0, Math.PI / 2, 0, 0, coral);
    add(new THREE.BoxGeometry(9.5, 0.18, 1.9), 0, 1.15, 0.6, 0, 0, 0, teal);
    add(new THREE.BoxGeometry(1.7, 0.15, 3.4), 0, 1.15, -3.4, 0, 0, 0, teal);
    add(new THREE.BoxGeometry(0.18, 1.3, 1.5), 0, 1.7, -4.1, 0, 0, 0, coral);
    add(new THREE.BoxGeometry(1.5, 0.45, 3.6), -1.4, -0.35, 0.2, 0, 0, 0, sand);
    add(new THREE.BoxGeometry(1.5, 0.45, 3.6), 1.4, -0.35, 0.2, 0, 0, 0, sand);
    add(new THREE.BoxGeometry(0.35, 0.35, 3.4), -1.4, -0.55, 0.2, 0, 0, 0, dark);
    add(new THREE.BoxGeometry(0.35, 0.35, 3.4), 1.4, -0.55, 0.2, 0, 0, 0, dark);
    add(new THREE.CylinderGeometry(0.28, 0.28, 0.5, 8), 0, 0.85, 3.9, Math.PI / 2, 0, 0, dark);
    add(new THREE.BoxGeometry(0.12, 2.4, 0.5), 0, 0.85, 4.2, 0, 0, 0, dark);
    add(new THREE.BoxGeometry(2.4, 0.12, 0.5), 0, 0.85, 4.2, 0, 0, 0, sand);
    add(new THREE.BoxGeometry(1.1, 0.4, 2.2), 0, 1.15, 1.2, 0, 0, 0, cream);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.planeGeo = geo;
    this.plane = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
    this.plane.visible = false;
    this.plane.castShadow = false;
    this.plane.frustumCulled = false;
    this.live.add(this.plane); // under the run group: hidden at rest
  }

  private buildPed() {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.31)); } catch { /* default look */ }
    m.object.position.set(507.5, 0, 71);
    m.object.rotation.y = -Math.PI / 2;
    m.object.visible = false;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.live.add(m.object); // under the run group: hidden at rest
    this.ped = m;
  }

  private spawnCar() {
    if (this.car || this.disposed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(505, 0.9, 62), Math.PI / 2, 0xffd23f);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.left = 60 + Math.random() * 30;
    this.drops = 0;
    this.dropCool = 0;
    this.needLeave = false;
    this.flight = Math.random() * Math.PI * 2;
    if (this.plane) this.plane.visible = true;
    this.shadowRing.visible = true;
    this.live.visible = true;
    if (this.ped) this.ped.object.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-east-plane-shadow', text: 'Call drops on the bank' });
    this.game.hud.toast('SEAPLANE BANK', `Call ${NEED} drops on the bank - ${Math.ceil(this.left)} seconds`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.running) return;
    const won = this.drops >= NEED;
    this.running = false;
    if (this.plane) this.plane.visible = false;
    this.shadowRing.visible = false;
    this.live.visible = false;
    if (this.ped) this.ped.object.visible = false;
    this.removeCar();
    this.setHud('');
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'palm-east-plane-shadow' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'seaplane bank drops' });
      this.game.hud.toast('BANKED THE PASS', `+${PAY.job} dollars`);
    } else if (this.left <= 0) this.game.hud.toast('TIME UP', `${this.drops} of ${NEED} drops`);
    else this.game.hud.toast('PASS ENDED', `${this.drops} of ${NEED} drops`);
  }

  busy(): boolean { return this.running; }

  private callDrop() {
    if (!this.running || this.dropCool > 0) return;
    if (this.banking && !this.needLeave) {
      this.drops++;
      this.needLeave = true;
      this.ringColor = -1;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bank drop on the pad' });
      this.game.hud.toast(`DROP ${this.drops}/${NEED}`, `Shadow nailed +${PAY.petty} dollars`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.drops >= NEED) this.stop();
    } else {
      this.dropCool = 1.5;
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('STRAIGHT PASS', 'No bank, no drop - 10 seconds lost');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.left <= 0) this.stop();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { this.setHud(''); return; }
    const tod = this.game.gfx.timeOfDay;
    if (!this.running) {
      this.autoAcc += d;
      if (this.autoAcc >= AUTO_S) {
        this.autoAcc = 0;
        if (tod >= 10 && tod < 19) this.start();
      }
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'palm-east-plane-shadow-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start the bank drops - ${NEED} drops, +${PAY.job} dollars`,
            act: () => this.start(),
          });
        }
      }
      this.setHud('');
      return;
    }
    this.flight += d * 0.18;
    const a = this.flight;
    this.px = CX + Math.cos(a) * 3.2;
    this.pz = CZ + Math.sin(a) * 6.5;
    this.py = 36 + Math.sin(a * 2) * 2.5;
    const heading = Math.atan2(-Math.sin(a) * 3.2, Math.cos(a) * 6.5);
    this.bank = Math.sin(a * 2) * 0.7;
    if (this.plane) {
      _e.set(Math.sin(a * 2) * 0.03, heading, this.bank, 'YXZ');
      _q.setFromEuler(_e);
      this.plane.position.set(this.px, this.py, this.pz);
      this.plane.quaternion.copy(_q);
    }
    const ox = -1.5 + Math.max(-1.5, Math.min(1.5, (tod - 12) * 0.2));
    const oz = 0.8 + Math.sin(this.game.time * 0.4) * 0.6;
    this.shx = Math.max(504, Math.min(507.5, this.px + ox)); // keep the shadow on the pavement
    this.shz = this.pz + oz;
    _m.makeTranslation(this.shx, 0.08, this.shz);
    this.shadowRing.setMatrixAt(0, _m);
    this.left -= d;
    if (this.dropCool > 0) this.dropCool -= d;
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const shadowDist = Math.hypot(this.shx - CX, this.shz - CZ);
      this.banking = Math.abs(this.bank) > 0.42 && shadowDist < 9.8;
      if (shadowDist > 9) this.needLeave = false;
      const col = this.dropCool > 0 ? 0xff5533 : this.banking ? 0x3cdc5a : 0x2fd8ff;
      if (col !== this.ringColor) { this.ringColor = col; this.shadowRing.setColorAt(0, _c.set(col)); this.shadowRing.instanceColor!.needsUpdate = true; }
    }
    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.ped.update(d);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'palm-east-plane-shadow-drop', x: CX, y: 1, z: CZ, r: 6, priority: 7,
        label: this.banking && !this.needLeave ? `Call the drop - shadow on the pad, ${this.drops}/${NEED}` : `Call the drop - wait for the bank, ${this.drops}/${NEED}`,
        act: () => this.callDrop(),
      });
    }
    this.setHud(`BANK DROPS ${this.drops}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s${this.banking && !this.needLeave ? ' - SHADOW ON THE PAD' : ''}`);
    if (this.left <= 0) this.stop();
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      drops: this.drops, banking: this.banking, timeLeft: Math.ceil(Math.max(0, this.left)),
      shadowX: Math.round(this.shx), shadowZ: Math.round(this.shz),
      planeX: Math.round(this.px), planeY: Math.round(this.py), planeZ: Math.round(this.pz),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.planeGeo?.dispose();
    this.restRing?.remove();
    this.shadowRing.dispose();
    this.hud?.remove();
    delete (this.game as any).palmEastPlaneShadow;
  }
}
