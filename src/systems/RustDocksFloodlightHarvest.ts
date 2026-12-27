import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -517, CZ = -380;
const NEAR = 300;
const LAMPS = 6, NEED = 6, DURATION = 180, MISS_COST = 10;
const LAMP_X = (i: number) => CX - 10 + i * 4;

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class RustDocksFloodlightHarvest implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private rowMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x14181a, emissive: 0x2fe8d8, emissiveIntensity: 0.35, roughness: 0.4, metalness: 0.6 });
  private washMat = mats.uniqueBasic({ color: 0xffb03a, transparent: true, opacity: 0, depthWrite: false });
  private wash: THREE.Mesh | null = null;
  private ring: InstHandle;
  private bulbs!: InstBatch;
  private ped: CharacterModel;
  private blip: Blip = { x: CX, z: CZ, color: '#2fe8d8', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private timeLeft = 0;
  private clean = 0;
  private dirty = 0;
  private checkAcc = 0;
  private lit: boolean[] = [];
  private timer: number[] = [];
  private car: Vehicle | null = null;
  private carRespawnT = 0;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rustDocksFloodlightHarvest = this;
    this.group.name = 'rust-docks-floodlight-harvest';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < LAMPS; i++) { this.lit.push(true); this.timer.push(12 + i * 1.7); }
    this.buildRow();
    this.buildBulbs();
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ - 6.5, text: 'HARVEST', color: 0x2fe8d8 });
    props.add(this.group, 'lamp', { x: CX - 12, z: CZ - 6, color: 0xffb03a });
    props.add(this.group, 'floodlight', { x: CX + 12, z: CZ - 6, rotY: Math.PI, color: 0xffb03a });
    props.add(this.group, 'crates', { x: CX - 7, z: CZ + 6.5, rotY: 0.2 });
    props.add(this.group, 'barrier', { x: CX + 7, z: CZ + 6.5, rotY: Math.PI / 2, color: 0x9c3226 });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0x2fe8d8, owner: this.group });
    this.ped = new CharacterModel(MODELS['man'] ?? MODELS['woman']);
    this.ped.applyLook(randomLook('worker', false, () => 0.47));
    this.ped.object.position.set(CX, 0, CZ + 3);
    this.ped.object.rotation.y = Math.PI;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ff5e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildRow() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    // upper floodlight rail + poles + heads
    push(new THREE.BoxGeometry(21.5, 0.18, 0.18).translate(CX, 3.4, CZ), 0x6b4a38);
    push(new THREE.BoxGeometry(21.5, 0.1, 0.1).translate(CX, 3.62, CZ), 0x2fd8c8);
    for (let i = 0; i < LAMPS; i++) {
      const x = LAMP_X(i);
      push(new THREE.CylinderGeometry(0.07, 0.09, 3.4, 6).translate(x, 1.7, CZ), 0x7a4030);
      push(new THREE.BoxGeometry(0.7, 0.12, 0.12).translate(x, 3.25, CZ), 0x4a3a30);
      const head = new THREE.BoxGeometry(0.85, 0.45, 0.35);
      head.rotateX(0.5); head.translate(x, 3.1, CZ);
      push(head, i % 2 ? 0x8a5a2a : 0x1f6f6a);
      push(new THREE.BoxGeometry(0.6, 0.28, 0.06).translate(x, 3.02, CZ + 0.22), i % 2 ? 0xffb03a : 0x2fe8d8);
      push(new THREE.BoxGeometry(0.5, 0.08, 0.08).translate(x, 2.85, CZ + 0.12), 0x222222);
    }
    // lower harvest rail along the ground, cable posts between lamps
    push(new THREE.BoxGeometry(21.5, 0.14, 0.3).translate(CX, 0.18, CZ + 0.9), 0x4a3a30);
    push(new THREE.BoxGeometry(21.5, 0.05, 0.06).translate(CX, 0.3, CZ + 1.02), 0x2fd8c8);
    for (let i = 0; i < LAMPS - 1; i++) {
      const x = LAMP_X(i) + 2;
      push(new THREE.CylinderGeometry(0.05, 0.05, 0.6, 6).translate(x, 0.3, CZ + 0.9), 0x6b4a38);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.rowMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.55 }));
      this.rowMesh.castShadow = false; this.rowMesh.receiveShadow = true;
      this.rowMesh.matrixAutoUpdate = false; this.rowMesh.updateMatrix();
      this.group.add(this.rowMesh);
    }
    // the one harvest lamp: a big central lamp on its own pole, emissive material we own
    const pole = new THREE.CylinderGeometry(0.09, 0.11, 4.2, 6).translate(CX, 2.1, CZ - 1.4);
    const headGeo = new THREE.BoxGeometry(1.3, 0.55, 0.45).rotateX(0.35).translate(CX, 4.35, CZ - 1.4);
    const merged = mergeGeometries([pole.toNonIndexed(), headGeo.toNonIndexed()], false);
    if (merged) {
      this.lampMesh = new THREE.Mesh(merged, this.lampMat);
      this.lampMesh.castShadow = false;
      this.group.add(this.lampMesh);
    }
    // light wash over the strip only: shown while a harvest is live
    this.wash = new THREE.Mesh(new THREE.PlaneGeometry(23, 6.8).rotateX(-Math.PI / 2), this.washMat);
    this.wash.position.set(CX, 0.06, CZ);
    this.wash.renderOrder = 1;
    this.wash.visible = false;
    this.group.add(this.wash);
  }

  private buildBulbs() {
    this.bulbs = inst.batch('orb', LAMPS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.28, 0.28, 0.28) });
    for (let i = 0; i < LAMPS; i++) {
      this._m.makeTranslation(LAMP_X(i), 3.0, CZ + 0.28);
      this.bulbs.setMatrixAt(i, this._m);
      this.refreshBulb(i);
    }
  }

  private refreshBulb(i: number) {
    const lit = this.lit[i];
    const flicker = lit && this.timer[i] < 1.5;
    const hex = !lit ? 0x232323 : flicker ? 0x555555 : (i % 2 ? 0xffb03a : 0x2fe8d8);
    this.bulbs.setColorAt(i, this._c.setHex(hex));
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 14.5, 0.9, CZ), Math.PI / 2, 0x2f8f7a);
    this.car.input.handbrake = true;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    charge(this.game, PAY.petty, 'rust docks floodlight harvest entry');
    this.live = true;
    this.timeLeft = DURATION;
    this.clean = 0; this.dirty = 0; this.checkAcc = 0;
    for (let i = 0; i < LAMPS; i++) {
      this.lit[i] = i !== 1 && i !== 4;
      this.timer[i] = 8 + i * 1.6 + Math.random() * 4;
      this.refreshBulb(i);
    }
    this.ring.setVisible(false);
    this.wash!.visible = true;
    this.washMat.opacity = 0.16;
    this.lampMat.emissiveIntensity = 1.6;
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-floodlight-harvest', text: 'Keep the Rust Docks yard lit - 6 clean lights' });
    this.game.hud.toast('FLOODLIGHT HARVEST LIVE', 'Light dark lamps while a neighbour still shines');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.ring.setVisible(true);
    if (this.wash) this.wash.visible = false;
    this.washMat.opacity = 0;
    this.lampMat.emissiveIntensity = 0.35;
    this.setHud('');
  }

  private neighbourLit(i: number): boolean {
    return (i > 0 && this.lit[i - 1]) || (i < LAMPS - 1 && this.lit[i + 1]);
  }

  private lightLamp(i: number) {
    if (!this.live || this.lit[i]) return;
    this.lit[i] = true;
    this.timer[i] = 12 + Math.random() * 8;
    const clean = this.neighbourLit(i);
    this.refreshBulb(i);
    if (clean) {
      this.clean++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(LAMP_X(i), 1, CZ) });
      if (this.clean >= NEED) { this.bank(); return; }
      this.game.hud.toast(`LAMP ${this.clean}/${NEED} IN STEP`, 'Neighbour still shining - clean light');
    } else {
      this.dirty++;
      this.timeLeft = Math.max(0, this.timeLeft - MISS_COST);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(LAMP_X(i), 1, CZ) });
      this.game.hud.toast('DARK NEIGHBOUR', `Both neighbours out - ${MISS_COST}s lost`);
    }
  }

  private bank() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'rust docks floodlight harvest - 6 clean lights' });
    try { this.game.wanted?.addHeat?.(-25); } catch { /* heat optional */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-floodlight-harvest', text: `6 clean lights - +${PAY.gig} dollars, 25 heat cleared` });
    this.game.hud.toast('HARVEST BANKED', `+${PAY.gig} dollars - yard stayed lit, 25 heat cleared`);
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private step(d: number) {
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-floodlight-harvest', text: `Time up - ${this.clean}/${NEED} clean lights` });
      this.game.hud.toast('HARVEST FADED', `${this.clean}/${NEED} clean lights - the yard went dark`);
      this.stop();
      return;
    }
    for (let i = 0; i < LAMPS; i++) {
      if (!this.lit[i]) continue;
      this.timer[i] -= d;
      if (this.timer[i] <= 0) {
        this.lit[i] = false;
        this.timer[i] = 0;
        this.refreshBulb(i);
      } else if (this.timer[i] < 1.5) this.refreshBulb(i);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz <= NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (this.carRespawnT > 0) {
      this.carRespawnT -= d;
      if (this.carRespawnT <= 0 && (!this.car || this.car.destroyed)) this.spawnCar();
    } else if (!this.car || this.car.destroyed) this.carRespawnT = 2;
    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      if (onFoot && pDist2 < 36) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-floodlight-harvest-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start the floodlight harvest - ${PAY.petty} dollars, 6 clean lights pay ${PAY.gig}`,
          act: () => this.start(),
        });
      }
      this.setHud(pDist2 < 64 ? 'Floodlight harvest: light dark lamps in step with a neighbour' : '');
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      const n = Math.floor(this.checkAcc / 0.1);
      this.checkAcc -= n * 0.1;
      for (let k = 0; k < n; k++) { this.step(0.1); if (!this.live) return; }
    }
    if (this.wash && this.live) this.washMat.opacity = 0.13 + Math.sin(this.game.time * 3) * 0.03;
    if (onFoot) {
      for (let i = 0; i < LAMPS; i++) {
        if (this.lit[i]) continue;
        const lx = LAMP_X(i);
        if ((p.x - lx) ** 2 + (p.z - CZ) ** 2 > 14) continue;
        (this.game as any).interact?.offer({
          id: `rust-docks-floodlight-lamp-${i}`, x: lx, y: 1, z: CZ, r: 3.8, priority: 6,
          label: this.neighbourLit(i) ? `Light lamp ${i + 1} - in step, ${this.clean}/${NEED} clean` : `Light lamp ${i + 1} - neighbour dark, -${MISS_COST}s`,
          act: () => this.lightLamp(i),
        });
      }
    }
    this.setHud(pDist2 < 1600 ? `HARVEST ${this.clean}/${NEED} clean - ${Math.ceil(this.timeLeft)}s left` : '');
  }

  debug() {
    let litCount = 0;
    for (let i = 0; i < LAMPS; i++) if (this.lit[i]) litCount++;
    return { active: this.live, visible: this.group.visible, clean: this.clean, dirty: this.dirty, lit: litCount, timeLeft: Math.ceil(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    if (this.rowMesh) this.rowMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    if (this.wash) this.wash.geometry.dispose();
    this.lampMat.dispose();
    this.washMat.dispose();
    this.bulbs.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).rustDocksFloodlightHarvest;
  }
}
