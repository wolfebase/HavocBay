/**
 * S4263 - The Crown Park Stone Bell: a bell only tolls while the fountain rises.
 * The rise is the toll - toll on the rise behind the stone bell and never on
 * the calm. A calm-water toll costs 10 s; a toll on the very peak floods the
 * path and adds 10 heat. Six clean tolls bank PAY.gig. Park at (-140, -392),
 * ground y 0, lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -140, CZ = -392;
const FX = -132, FZ = -392; // fountain, behind the bell from the show spot
const NEAR = 300;
const NEED = 6;
const TOLL_T = 180;
const TOLL_R = 6;
const RISE_S = 6; // seconds of rising per 12 s fountain cycle
const CYCLE_S = 12;
const _p = new THREE.Vector3();

export class CrownParkStoneBell implements System {
  static anchor = { x: CX, z: CZ, r: 55 };

  private group = new THREE.Group();
  private car: Vehicle | null = null;
  private keeper: CharacterModel | null = null;
  private ring: ReturnType<typeof inst.add>;
  private lampMat = mats.unique({ color: 0x2a2a22, emissive: 0xffd23f, emissiveIntensity: 0.4 });
  private waterMat = mats.unique({ color: 0x1f7a8a, roughness: 0.15, metalness: 0.1, emissive: 0x0a3a44, emissiveIntensity: 0.6 });
  private frontGeo: THREE.BufferGeometry | null = null;
  private water: THREE.Mesh | null = null;
  private bell: THREE.Mesh | null = null;
  private bellGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private tLeft = 0;
  private tickAcc = 0;
  private tollCd = 0;
  private tolls = 0;
  private rising = false;
  private level = 0;
  private swing = 0;

  constructor(private game: Game) {
    (game as any).crownParkStoneBell = this;
    this.group.name = 'crown-park-stone-bell';
    game.gfx.scene.add(this.group);

    props.add(this.group, 'neon', { x: CX - 1.6, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BELL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 5, z: CZ + 5, rotY: -Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: CX - 5, z: CZ + 5, rotY: Math.PI / 2 });
    props.add(this.group, 'cones', { x: CX - 4, z: CZ + 3.5, rotY: Math.PI / 2, color: 0xffd23f });

    this.buildBellAndFountain();
    this.buildWaterAndBell();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.spawnKeeper();
    this.spawnParkedCar();

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }
  start() { if (!this.live && !this.disposed) this.startToll(); }
  stop() { if (this.live) this.endToll(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  }

  // One merged mesh: stone bell front (facing -x) + fountain basin behind it.
  private buildBellAndFountain() {
    const parts: THREE.BufferGeometry[] = [];
    const stone = 0x9a8f7a, stoneDark = 0x6e6252, stoneLight = 0xa89c86, green = 0x1f8a4a, gold = 0xffd23f;
    // Bell front: plinth, two posts, lintel and gold trim.
    parts.push(this.part(new THREE.BoxGeometry(2.4, 0.35, 4.4), stone, CX, 0.18, CZ));
    parts.push(this.part(new THREE.BoxGeometry(1.6, 0.35, 3.4), stoneLight, CX, 0.52, CZ));
    for (const dz of [-1.5, 1.5]) {
      parts.push(this.part(new THREE.BoxGeometry(0.5, 3.6, 0.5), stoneDark, CX, 2.1, CZ + dz));
      parts.push(this.part(new THREE.BoxGeometry(0.7, 0.3, 0.7), stone, CX, 3.95, CZ + dz));
    }
    parts.push(this.part(new THREE.BoxGeometry(0.55, 0.5, 4.1), stoneDark, CX, 4.15, CZ));
    parts.push(this.part(new THREE.BoxGeometry(0.2, 0.14, 4.2), gold, CX - 0.35, 4.15, CZ));
    parts.push(this.part(new THREE.BoxGeometry(0.2, 0.14, 4.2), green, CX - 0.35, 3.85, CZ));
    // Lamp pole beside the bell (head uses the unique emissive material).
    parts.push(this.part(new THREE.CylinderGeometry(0.09, 0.12, 2.8, 8), 0x3a3a3a, CX + 2.2, 1.4, CZ - 2.2));
    // Fountain: low stone basin ring, centre spire and rim trim.
    parts.push(this.part(new THREE.CylinderGeometry(3.1, 3.3, 0.7, 20), stone, FX, 0.35, FZ));
    parts.push(this.part(new THREE.CylinderGeometry(2.7, 2.7, 0.15, 20), 0x4a7a86, FX, 0.72, FZ));
    parts.push(this.part(new THREE.CylinderGeometry(0.35, 0.55, 1.5, 10), stoneDark, FX, 1.4, FZ));
    parts.push(this.part(new THREE.CylinderGeometry(0.15, 0.2, 0.8, 8), gold, FX, 2.5, FZ));
    parts.push(this.part(new THREE.TorusGeometry(3.15, 0.09, 6, 24).rotateX(Math.PI / 2), gold, FX, 0.72, FZ));
    parts.push(this.part(new THREE.TorusGeometry(3.15, 0.07, 6, 24).rotateX(Math.PI / 2), green, FX, 0.62, FZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.28, 0.7), this.lampMat);
    head.position.set(CX + 2.2, 2.92, CZ - 2.2);
    this.group.add(head);
  }

  private buildWaterAndBell() {
    const waterGeo = new THREE.CylinderGeometry(2.55, 2.55, 1, 20);
    this.water = new THREE.Mesh(waterGeo, this.waterMat);
    this.water.position.set(FX, 0.6, FZ);
    this.water.scale.set(1, 0.2, 1);
    this.water.castShadow = false;
    this.group.add(this.water);
    const bellGeo = new THREE.CylinderGeometry(0.55, 0.85, 1.15, 12);
    this.bellGeo = bellGeo;
    this.bell = new THREE.Mesh(bellGeo, mats.std({ color: 0xd8a832, roughness: 0.35, metalness: 0.85 }));
    this.bell.position.set(CX, 3.0, CZ);
    this.bell.castShadow = false;
    this.group.add(this.bell);
  }

  private spawnKeeper() {
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('worker', true, () => 0.47));
      m.object.position.set(CX + 1.5, 0, CZ + 2.6);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.keeper = m;
    } catch { /* keeper stays home */ }
  }

  private spawnParkedCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-153, 0.9, CZ), 0, 0x1f8a4a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  private startToll() {
    if (!charge(this.game, PAY.petty, 'stone bell toll')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to ring the stone bell`);
      return;
    }
    this.live = true;
    this.tLeft = TOLL_T;
    this.tolls = 0; this.tollCd = 0; this.tickAcc = 0;
    this.game.hud.toast('STONE BELL!', 'Toll only while the fountain is rising');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private endToll(banked: boolean) {
    const was = this.live;
    this.live = false;
    if (was && !this.disposed) {
      this.game.hud.toast(banked ? 'BELL BANKED!' : 'BELL OVER', banked ? `${NEED} clean tolls` : `${this.tolls}/${NEED} clean tolls`);
    }
    this.setHud('');
  }

  // 10 Hz while live only: is the fountain still rising, and how high is it?
  private tickRise() {
    const phase = this.game.time % CYCLE_S;
    this.level = phase < RISE_S ? phase / RISE_S : 1 - (phase - RISE_S) / RISE_S;
    this.rising = phase < RISE_S;
    this.ring.setColor(this.rising ? 0x3cdc5a : 0xffd23f);
  }

  private toll() {
    if (!this.live || this.tollCd > 0) return;
    this.tollCd = 1.2;
    this.swing = 1;
    if (this.rising && this.level > 0.85) {
      this.game.wanted.addHeat(10);
      this.game.hud.toast('PATH FLOODED!', 'The peak overflowed - 10 heat');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
      return;
    }
    if (this.rising) {
      this.tolls++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'stone bell toll on the rise' });
      this.game.hud.toast('CLEAN TOLL!', `+${PAY.petty} dollars - ${this.tolls}/${NEED}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.6, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
      if (this.tolls >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stone bell banked' });
        this.game.hud.toast('BELL BANKED!', `+${PAY.gig} dollars`);
        this.endToll(true);
      }
      return;
    }
    this.tLeft = Math.max(0, this.tLeft - 10);
    this.game.hud.toast('CALM WATER!', 'The bell only tolls on the rise - 10 s off');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: _p.set(CX, 1, CZ) }); } catch { /* no audio */ }
    if (this.tLeft <= 0) this.endToll(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;
    if (camD2 < 120 * 120 && this.keeper) this.keeper.update(d);

    // Fountain water follows the cycle even when idle, so the show spot lives.
    const phase = this.game.time % CYCLE_S;
    const lvl = phase < RISE_S ? phase / RISE_S : 1 - (phase - RISE_S) / RISE_S;
    if (this.water) {
      this.water.scale.y = 0.2 + lvl * 0.5;
      this.water.position.y = 0.6 + lvl * 0.28;
    }
    this.lampMat.emissiveIntensity = this.rising ? 1.4 : this.live ? 0.9 : 0.35;
    this.lampMat.emissive.setHex(this.rising ? 0x22ff66 : 0xffd23f);
    if (this.bell) {
      this.swing = Math.max(0, this.swing - d * 1.6);
      this.bell.rotation.x = Math.sin(this.swing * 9) * 0.22 * this.swing;
      this.bell.rotation.z = Math.cos(this.swing * 7) * 0.1 * this.swing;
    }

    const you = this.game.player.position;
    const nearBell = (you.x - CX) ** 2 + (you.z - CZ) ** 2 < TOLL_R * TOLL_R;
    if (!this.live) {
      if (!this.game.player.vehicle && !this.game.dead && nearBell) {
        (this.game as any).interact?.offer({
          id: 'crown-park-stone-bell', x: CX, y: 1, z: CZ, r: TOLL_R, priority: 3,
          label: `Ring the stone bell - ${PAY.petty} dollars`,
          act: () => this.startToll(),
        });
      }
      this.setHud(nearBell ? 'Ring the bell - toll only on the rise' : '');
      return;
    }

    this.game.frameBlips.push(this.blip);
    this.tLeft -= d;
    this.tollCd = Math.max(0, this.tollCd - d);
    if (this.tLeft <= 0) { this.endToll(false); return; }
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tickRise(); }
    if (!this.game.player.vehicle && !this.game.dead && this.tollCd <= 0 && nearBell) {
      (this.game as any).interact?.offer({
        id: 'crown-park-stone-bell-toll', x: CX, y: 1, z: CZ, r: TOLL_R, priority: 8,
        label: this.rising ? (this.level > 0.85 ? 'Toll - peak! Path floods (-10 heat)' : `Toll on the rise! +${PAY.petty} dollars`) : 'Toll - calm water (-10 s)',
        act: () => this.toll(),
      });
    }
    this.setHud(this.rising
      ? `RISING - toll now! ${this.tolls}/${NEED} - ${Math.ceil(this.tLeft)} s`
      : `FOUNTAIN CALM ${this.tolls}/${NEED} - ${Math.ceil(this.tLeft)} s - wait for the rise`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      rising: this.rising, level: Math.round(this.level * 100) / 100,
      tolls: this.tolls, timeLeft: Math.max(0, Math.ceil(this.tLeft)),
      hasCar: !!this.car, hasKeeper: !!this.keeper,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.clearCar();
    if (this.keeper) this.group.remove(this.keeper.object);
    this.keeper = null;
    this.ring.remove();
    this.frontGeo?.dispose();
    this.bellGeo?.dispose();
    this.water?.geometry.dispose();
    this.lampMat.dispose();
    this.waterMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).crownParkStoneBell;
  }
}
