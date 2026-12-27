/**
 * S4198 - Downtown Race Start: the count is the flag.
 * The starter counts backwards 3-2-1-0, then forwards 1-2-3; the flag lamp
 * only drops (bright, pulsing) while the count runs backwards, so a launch
 * pays only on the backward count and never on a light. A forward-count
 * launch is a jump start: -10 s and +15 heat. Six clean launches bank
 * PAY.job. One offer starts the 150 s run for PAY.petty; two race cars
 * rev in the street lanes only while a run is live. At rest: RACE neon
 * and one ring only, on the west pavement of street x = 0.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -12, CZ = -148;
const NEAR = 300;
const RUN_T = 150, JOIN_R = 4.5, JOIN_CD = 2.5, NEED_CLEAN = 6;
const BACK_T = 5, CYCLE_T = 8; // 3-2-1-0 (1.25 s each), then 1-2-3 (1 s each)
const CAR_X = [-3.2, -6.4]; // street lanes on x = 0, kerb side west

export class DowntownRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb01e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private cars: Vehicle[] = [];
  private starter: CharacterModel | null = null;
  private steelMat = mats.std({ color: 0x2a3038, roughness: 0.55, metalness: 0.75 });
  private glassMat = mats.basic({ color: 0x101820 });
  private trimMat = mats.basic({ color: 0xffb01e });
  private flagMat = mats.unique({ color: 0x201400, emissive: 0xffb01e, emissiveIntensity: 0.1 });
  private steelGeo: THREE.BufferGeometry | null = null;
  private glassGeo: THREE.BufferGeometry | null = null;
  private trimGeo: THREE.BufferGeometry | null = null;
  private flagGeo: THREE.BufferGeometry | null = null;

  private live = false;
  private runLeft = 0;
  private cycleT = 0;
  private lastCount = -1;
  private lastBack = false;
  private joinCd = 0;
  private tickAcc = 0;
  private revPulse = 0;
  private clean = 0;
  private banked = false;

  constructor(private game: Game) {
    (game as any).downtownRaceStart = this;
    this.group.name = 'downtown-race-start';
    this.runGroup.name = 'downtown-race-start-run';
    this.runGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 0.5, rotY: Math.PI / 2, text: 'RACE', color: 0xffb01e });
    this.buildFront();
    props.add(this.runGroup, 'lamp', { x: CX - 1, z: CZ + 6, color: 0xffd98a });
    props.add(this.runGroup, 'floodlight', { x: CX - 1, z: CZ - 6, rotY: Math.PI / 2, color: 0xffb01e });
    props.add(this.runGroup, 'cones', { x: CX + 1, z: CZ + 3.4, rotY: Math.PI / 2, color: 0xf0621c });
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.47));
    m.object.position.set(CX + 1.2, 0, CZ + 1.2);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.runGroup.add(m.object);
    this.starter = m;
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0xffb01e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  // One steel front + count rail merged into one mesh, plus one glass
  // panel and one amber tick rail, all on the west pavement, facing +x.
  private buildFront() {
    const steel: THREE.BufferGeometry[] = [];
    const add = (parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number) => {
      geo.translate(x, y, z); parts.push(geo);
    };
    add(steel, new THREE.BoxGeometry(0.35, 4.6, 0.35).toNonIndexed(), CX, 2.3, CZ - 2.4);
    add(steel, new THREE.BoxGeometry(0.35, 4.6, 0.35).toNonIndexed(), CX, 2.3, CZ + 2.4);
    add(steel, new THREE.BoxGeometry(0.35, 0.4, 5.2).toNonIndexed(), CX, 4.6, CZ);
    add(steel, new THREE.BoxGeometry(0.28, 0.28, 4.8).toNonIndexed(), CX, 3.55, CZ);
    add(steel, new THREE.BoxGeometry(0.28, 0.28, 4.8).toNonIndexed(), CX, 1.05, CZ);
    add(steel, new THREE.BoxGeometry(0.5, 0.9, 0.9).toNonIndexed(), CX + 0.15, 3.05, CZ);
    this.steelGeo = mergeGeometries(steel, false);
    steel.forEach((g) => g.dispose());
    if (this.steelGeo) {
      const mesh = new THREE.Mesh(this.steelGeo, this.steelMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const glass: THREE.BufferGeometry[] = [];
    add(glass, new THREE.BoxGeometry(0.14, 2.2, 4.6).toNonIndexed(), CX, 2.8, CZ);
    this.glassGeo = mergeGeometries(glass, false);
    glass.forEach((g) => g.dispose());
    if (this.glassGeo) {
      const mesh = new THREE.Mesh(this.glassGeo, this.glassMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    const trim: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) add(trim, new THREE.BoxGeometry(0.14, 0.34, 0.34).toNonIndexed(), CX + 0.22, 3.55, CZ - 1.65 + i * 1.1);
    this.trimGeo = mergeGeometries(trim, false);
    trim.forEach((g) => g.dispose());
    if (this.trimGeo) {
      const mesh = new THREE.Mesh(this.trimGeo, this.trimMat);
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    this.flagGeo = new THREE.BoxGeometry(0.14, 0.55, 0.55);
    const flag = new THREE.Mesh(this.flagGeo, this.flagMat);
    flag.position.set(CX + 0.32, 3.05, CZ);
    flag.castShadow = false;
    this.runGroup.add(flag);
  }

  start() { if (!this.disposed && !this.live) this.beginStart(false); }
  stop() { this.endStart(); }
  busy(): boolean { return this.live; }

  private beginStart(paid: boolean) {
    if (this.live || this.disposed) return;
    if (paid && !charge(this.game, PAY.petty, 'downtown race start')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start`);
      return;
    }
    this.clearCars();
    const kind = 'race' in VEHICLE_SPECS ? 'race' : 'sports';
    for (let i = 0; i < 2; i++) {
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X[i], 0.9, CZ + (i ? 5.5 : 0)), 0, i ? 0x2fd8ff : 0xd8121f);
        v.driver = 'ai';
        v.input.handbrake = true;
        v.input.throttle = 0;
        v.input.steer = 0;
        v.headlightsOn = true;
        this.cars.push(v);
      } catch { /* no car this run */ }
    }
    if (!this.cars.length) return;
    this.live = true;
    this.runLeft = RUN_T;
    this.cycleT = 0;
    this.lastCount = -1;
    this.lastBack = false;
    this.joinCd = 0;
    this.tickAcc = 0;
    this.revPulse = 0;
    this.clean = 0;
    this.banked = false;
    this.runGroup.visible = true;
    this.game.hud.toast('BACKWARD START!', 'Launch only while the count goes down');
  }

  private endStart() {
    this.clearCars();
    if (this.live) {
      this.live = false;
      this.runGroup.visible = false;
      this.flagMat.emissiveIntensity = 0.1;
      this.setHud('');
    }
  }

  private clearCars() {
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { c.input.throttle = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
      }
    }
    this.cars.length = 0;
  }

  private countAt(t: number): { back: boolean; n: number } {
    const p = t % CYCLE_T;
    if (p < BACK_T) return { back: true, n: Math.max(0, 3 - Math.floor(p / 1.25)) };
    return { back: false, n: 1 + Math.floor((p - BACK_T) / 1.0) };
  }

  private revTick() {
    this.revPulse = (this.revPulse + 1) % 5;
    for (const c of this.cars) {
      if (c.destroyed) continue;
      c.input.handbrake = true;
      c.input.steer = 0;
      c.input.throttle = this.lastBack ? (this.revPulse < 2 ? 0.9 : 0.4) : (this.revPulse % 2 === 0 ? 0.75 : 0.25);
    }
  }

  private launch() {
    if (!this.live || this.joinCd > 0) return;
    this.joinCd = JOIN_CD;
    if (this.lastBack) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'downtown race backward launch' });
      if (this.clean >= NEED_CLEAN && !this.banked) {
        this.banked = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'downtown race banked' });
        this.game.hud.toast('BANKED!', `6 backward launches - +${PAY.job} dollars`);
        this.endStart();
        return;
      }
      this.game.hud.toast('BACKWARD LAUNCH!', `+${PAY.petty} dollars - ${this.clean}/${NEED_CLEAN} clean`);
    } else {
      this.runLeft = Math.max(0, this.runLeft - 10);
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.hud.toast('JUMP START!', 'Forward count - 10 s off, +15 heat');
      if (this.runLeft <= 0) this.endStart();
    }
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
    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < JOIN_R * JOIN_R;

    if (!this.live) {
      if (nearSpot && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'downtown-race-start-begin', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6,
          label: `Backward start - ${PAY.petty} dollars, 150 s`,
          act: () => this.beginStart(true),
        });
        this.setHud(`START - tap for the backward count, ${PAY.petty} dollars`);
      } else this.setHud('');
      return;
    }

    this.runLeft -= d;
    this.cycleT += d;
    this.joinCd = Math.max(0, this.joinCd - d);
    if (this.runLeft <= 0) { this.endStart(); return; }
    const c = this.countAt(this.cycleT);
    if (c.n !== this.lastCount) {
      this.lastCount = c.n;
      if (this.starter && camD2 < 120 * 120) {
        if (c.back) { try { this.starter.playReverse('idle'); } catch { /* not ready yet */ } }
        else this.starter.play('idle', 0.1);
      }
    }
    this.lastBack = c.back;
    this.flagMat.emissiveIntensity = c.back ? 1.6 + Math.sin(this.cycleT * 18) * 1.1 : 0.12;
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.revTick(); }
    if (camD2 < 120 * 120 && this.starter) this.starter.update(d);
    this.game.frameBlips.push(this.blip);

    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.joinCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'downtown-race-start-launch', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 6,
        label: c.back
          ? `Launch on ${c.n} - going down, +${PAY.petty} (${this.clean}/${NEED_CLEAN})`
          : `Launch - going up ${c.n}, jump start -10 s`,
        act: () => this.launch(),
      });
    }
    this.setHud(c.back
      ? `BACKWARD ${c.n} - launch now, ${Math.ceil(this.runLeft)} s`
      : `FORWARD ${c.n} - wait for the down count, ${Math.ceil(this.runLeft)} s`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      runLeft: Math.max(0, Math.round(this.runLeft)), clean: this.clean,
      hasCars: this.cars.length > 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.endStart();
    this.hud?.remove();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.steelGeo?.dispose(); this.glassGeo?.dispose(); this.trimGeo?.dispose(); this.flagGeo?.dispose();
    this.flagMat.dispose();
    delete (this.game as any).downtownRaceStart;
  }
}
