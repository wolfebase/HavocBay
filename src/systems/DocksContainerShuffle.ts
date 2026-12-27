import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -424, CZ = -344;
const NEAR = 300;
const OPEN = 8, CLOSE = 18;
const CYCLE = 4.5;          // seconds: level window, then tilt
const LEVEL_LEN = 1.9;      // first part of the cycle the rails sit level
const NEED = 6;
const STEP_X = 3.2;         // metres the live container advances per clean slot
const _c = new THREE.Color();

function addBox(parts: THREE.BufferGeometry[], hex: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  _c.set(hex);
  const n = g.attributes.position.count;
  const cols = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  parts.push(g);
}

export class DocksContainerShuffle implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();   // at rest: SLOT sign + one ring only
  private live = new THREE.Group();    // crane, rails, containers, ped, props, car
  private rig = new THREE.Group();     // tilts with the rails
  private ring: InstHandle;
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc060, emissiveIntensity: 1 });
  private mover!: THREE.Mesh;
  private moverGeo = new THREE.BoxGeometry(3.4, 2.4, 2.2);
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private level = false;
  private slots = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private checkAcc = 0;
  private tilt = 0;
  private targetX = -8.6;
  private nextAuto: number;
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb020', size: 9 };

  constructor(private game: Game) {
    (game as any).docksContainerShuffle = this;
    this.group.name = 'docks-container-shuffle';
    this.live.name = 'docks-container-shuffle-live';
    this.rig.name = 'docks-container-shuffle-rig';
    this.group.userData.noBatch = true;
    this.live.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.live);
    this.buildStatic();
    this.buildLive();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: 0xffb020, owner: this.group });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.nextAuto = this.game.time + 90;
    this.live.visible = false;
  }

  private buildStatic() {
    props.add(this.group, 'neon', { x: CX - 12, y: 3.6, z: CZ - 8, rotY: Math.PI / 4, text: 'SLOT', color: 0xffb020 });
  }

  private buildLive() {
    // Crane, guide rails and 3 slotted containers in ONE merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    addBox(parts, 0x5a4632, -8.5, 0.5, -3.2, 1.2, 1, 1.2);      // crane legs
    addBox(parts, 0x5a4632, 8.5, 0.5, -3.2, 1.2, 1, 1.2);
    addBox(parts, 0x5a4632, -8.5, 0.5, 3.2, 1.2, 1, 1.2);
    addBox(parts, 0x5a4632, 8.5, 0.5, 3.2, 1.2, 1, 1.2);
    addBox(parts, 0x8a6a3a, 0, 5.6, 0, 19, 0.8, 0.9);           // crane arm
    addBox(parts, 0x6e5a40, 0, 6.3, 0, 1.4, 0.8, 1.4);          // trolley
    addBox(parts, 0x3a3d42, 0, 3.4, 0, 0.35, 3.4, 0.35);         // hoist cable
    addBox(parts, 0x7a7d82, 0, 0.28, -1.5, 20, 0.35, 0.45);     // guide rail
    addBox(parts, 0x7a7d82, 0, 0.28, 1.5, 20, 0.35, 0.45);      // guide rail
    addBox(parts, 0x4a4d52, -6, 1.65, 0, 4.6, 2.4, 2.2);        // slotted container: rust
    addBox(parts, 0x2a6f6a, 0.2, 1.65, 0, 4.6, 2.4, 2.2);       // slotted container: teal
    addBox(parts, 0xd8a02a, 6.4, 1.65, 0, 4.6, 2.4, 2.2);       // slotted container: sodium
    addBox(parts, 0x8a3a28, -6, 2.9, 0, 4.7, 0.18, 2.3);        // roof trim
    addBox(parts, 0x1c6f66, 0.2, 2.9, 0, 4.7, 0.18, 2.3);
    addBox(parts, 0xb8861a, 6.4, 2.9, 0, 4.7, 0.18, 2.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.rig.add(mesh);
    }
    // The live container: rides the rails, tilts with them, advances on clean slots.
    this.mover = new THREE.Mesh(this.moverGeo, mats.std({ color: 0xd85a2a, roughness: 0.6, metalness: 0.35 }));
    this.mover.position.set(this.targetX, 1.65, 0);
    this.mover.castShadow = false; this.mover.receiveShadow = true;
    this.myGeos.push(this.moverGeo);
    this.rig.add(this.mover);
    // One slot lamp on the crane trolley, one unique emissive material.
    const lampGeo = new THREE.BoxGeometry(0.7, 0.45, 0.7);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(0, 6.05, 0);
    lamp.castShadow = false;
    this.rig.add(lamp);
    this.rig.position.set(CX, 0, CZ);
    this.live.add(this.rig);
    // One rigger ped beside the rails.
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.31));
    this.ped.object.position.set(CX + 4, 0, CZ + 4.5);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.live.add(this.ped.object);
    // Dressing, only while a shuffle runs.
    props.add(this.live, 'lamp', { x: CX - 12, z: CZ - 6 });
    props.add(this.live, 'floodlight', { x: CX + 2, z: CZ - 6, rotY: Math.PI });
    props.add(this.live, 'crates', { x: CX - 13, z: CZ + 5, rotY: 0.3 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.slots = 0;
    this.elapsed = 0;
    this.checkAcc = 0;
    this.level = false;
    this.tilt = 0;
    this.targetX = -8.6;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.live.visible = true;
    this.rig.rotation.z = 0;
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 12, 0.9, CZ + 6), 0.9, 0x2a6fd8);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-container-shuffle', text: 'Slot containers only while the rails are level' });
    this.game.hud.toast('CONTAINER SHUFFLE', 'Slot only while the rails are level');
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.level = false;
    this.live.visible = false;
    this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.nextAuto = this.game.time + 360;
  }

  private slot() {
    if (!this.active) return;
    if (this.level) {
      this.slots++;
      this.targetX = -8.6 + this.slots * STEP_X;
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.5, position: this.game.player.position });
      if (this.slots >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'container shuffle' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-container-shuffle' });
        this.game.hud.toast('SHUFFLE COMPLETE', `+${PAY.job} dollars`);
        this.stop();
      } else {
        this.game.hud.toast(`CLEAN SLOT ${this.slots}/${NEED}`, 'Level rails. Keep it clean');
      }
    } else {
      this.timeLeft -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('TILTED SLOT', '10 seconds lost - wait for level rails');
      if (this.timeLeft <= 0) this.drop();
    }
  }

  private drop() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'docks-container-shuffle' });
    try { this.game.wanted.addHeat(10); } catch { /* wanted offline */ }
    this.game.hud.toast('CONTAINER DROPPED', `+10 heat - ${this.slots} of ${NEED} clean slots`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    if (!this.active && this.game.time >= this.nextAuto) {
      const h = this.game.gfx.timeOfDay;
      if (h >= OPEN && h < CLOSE) this.start();
      else this.nextAuto = this.game.time + 60;
    }
    const p = this.game.player?.position;
    if (!this.active) {
      if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'docks-shuffle-join', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: `Join the container shuffle - ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.elapsed += d;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.drop(); return; }
    this.game.frameBlips.push(this.blip);
    if (p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'docks-shuffle-slot', x: CX, y: 1, z: CZ, r: 12, priority: 5,
        label: this.level ? `Slot the container - ${this.slots}/${NEED} (LEVEL)` : `Slot the container - ${this.slots}/${NEED} (tilted - wait)`,
        act: () => this.slot(),
      });
    }
    // Rail level check: 10 Hz only while live. The rails are the slot.
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const ph = this.elapsed % CYCLE;
      this.level = ph < LEVEL_LEN;
      const k = this.level ? ph / LEVEL_LEN : (ph - LEVEL_LEN) / (CYCLE - LEVEL_LEN);
      this.tilt = this.level ? 0 : 0.11 * Math.sin(k * Math.PI);
      this.lampMat.emissive.setHex(this.level ? 0x35e0ff : 0xff4433);
      this.lampMat.emissiveIntensity = this.level ? 2.4 : 0.8;
      this.ring.setColor(this.level ? 0x35e0ff : 0xff4433);
    }
    this.rig.rotation.z = this.tilt;
    if (Math.abs(this.mover.position.x - this.targetX) > 0.02) {
      this.mover.position.x += (this.targetX - this.mover.position.x) * Math.min(1, d * 4);
    }
    if (this.ped) this.ped.update(d);
    this.setHud(`SHUFFLE ${this.slots}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - ${this.level ? 'LEVEL - slot!' : 'TILTED - wait'}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      level: this.level, slots: this.slots, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      hasCar: !!this.car, ped: !!this.ped,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.ring?.remove();
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    delete (this.game as any).docksContainerShuffle;
  }
}
