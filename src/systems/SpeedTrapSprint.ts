import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 187, CZ = 70, NEAR = 300;
const DURATION = 150, NEED = 6, WINDOW = 18, ROLL_MIN = 4;
const LANES = [77.5, 86.5];
const KINDS = ['sports', 'muscle', 'sedan', 'hatchback-sports', 'suv', 'taxi', 'sedan-sports', 'van'];
const PAINT = [0xff3fa8, 0x35c46a, 0xffc21a, 0x2f7de0, 0x8a5a3a, 0xd8d8e0, 0x35e0ff, 0x3cdc5a];

interface TrapCar {
  v: Vehicle | null;
  dir: number;
  isCop: boolean;
}

export class SpeedTrapSprint implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing: InstHandle;
  private runRing: InstHandle;
  private flashMat = mats.unique({ color: 0xfff6dd, emissive: 0xfff2cc, emissiveIntensity: 0.35, roughness: 0.3 });
  private flashMesh!: THREE.Mesh;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff3fa8', size: 9 };
  private active = false;
  private timeLeft = 0;
  private clean = 0;
  private spawned = 0;
  private car: TrapCar | null = null;
  private spawnDelay = 0;
  private flashCd = 0;
  private flashT = 0;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).speedTrapSprint = this;
    this.group.name = 'speed-trap-sprint';
    this.runGroup.name = 'speed-trap-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.build();
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.runRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'WIPED OUT'); });
  }

  private build() {
    const grey: THREE.BufferGeometry[] = [];
    const dark: THREE.BufferGeometry[] = [];
    for (const sx of [-3.2, 3.2]) {
      const post = new THREE.CylinderGeometry(0.09, 0.11, 4.6, 6).toNonIndexed();
      post.translate(CX + sx, 2.3, CZ); grey.push(post);
      const foot = new THREE.BoxGeometry(0.7, 0.25, 0.7).toNonIndexed();
      foot.translate(CX + sx, 0.12, CZ); dark.push(foot);
      const brace = new THREE.BoxGeometry(0.12, 3.4, 0.12).toNonIndexed();
      brace.rotateZ(sx < 0 ? 0.32 : -0.32); brace.translate(CX + sx * 0.55, 2.2, CZ - 0.18); grey.push(brace);
    }
    const rail = new THREE.BoxGeometry(7.6, 0.35, 0.35).toNonIndexed(); rail.translate(CX, 4.55, CZ); grey.push(rail);
    const housing = new THREE.BoxGeometry(1.5, 0.75, 0.55).toNonIndexed(); housing.translate(CX, 4.55, CZ + 0.2); grey.push(housing);
    const cross = new THREE.BoxGeometry(0.3, 1.1, 0.3).toNonIndexed(); cross.translate(CX, 4.55, CZ - 0.45); grey.push(cross);
    const base = new THREE.BoxGeometry(1.4, 0.3, 1.1).toNonIndexed(); base.translate(CX, 0.15, CZ); dark.push(base);
    const gg = mergeGeometries(grey, false); grey.forEach((g) => g.dispose());
    if (gg) {
      const m = new THREE.Mesh(gg, mats.std({ color: 0x9aa0a8, roughness: 0.45, metalness: 0.7 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    const dg = mergeGeometries(dark, false); dark.forEach((g) => g.dispose());
    if (dg) {
      const m = new THREE.Mesh(dg, mats.std({ color: 0x2b2f36, roughness: 0.6, metalness: 0.6 }));
      m.castShadow = false; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m);
    }
    this.flashMesh = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.6, 0.12), this.flashMat);
    this.flashMesh.position.set(CX, 4.55, CZ + 0.52);
    this.flashMesh.castShadow = false;
    this.group.add(this.flashMesh);
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.3, 0.3), this.flashMat);
    lamp.position.set(CX + 3.2, 4.9, CZ); lamp.castShadow = false; lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
    props.add(this.group, 'sign', { x: CX - 5.5, z: CZ, rotY: Math.PI, text: 'TRAP', color: 0xfff2cc });
    props.add(this.runGroup, 'neon', { x: CX, y: 5.5, z: CZ, rotY: Math.PI, text: 'TRAP', color: 0xff3fa8 });
    props.add(this.runGroup, 'lamp', { x: CX - 7, z: CZ + 1, rotY: 0, color: 0x24332f });
    props.add(this.runGroup, 'floodlight', { x: CX + 7, z: CZ + 1, rotY: Math.PI, color: 0x35e0ff });
    props.add(this.runGroup, 'cones', { x: CX, z: 72.4, rotY: Math.PI / 2, color: 0xff6a1a });
    props.add(this.runGroup, 'crates', { x: CX - 9, z: CZ - 2, rotY: 0.3 });
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = DURATION; this.clean = 0; this.spawned = 0;
    this.runGroup.visible = true;
    this.restRing.setVisible(false); this.runRing.setVisible(true);
    this.spawnDelay = 1.0; this.flashCd = 0; this.clearCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'speed-trap-sprint', text: 'Rolling Flash shift: 6 clean flashes' });
    this.game.hud.toast('ROLLING FLASH', `150 s shift - flash only while a car rolls, ${NEED} clean to bank ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.runGroup.visible = false; this.clearCar(); this.setHud('');
    this.restRing.setVisible(true); this.runRing.setVisible(false);
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'speed-trap-sprint' });
    if (why) this.game.hud.toast(ok ? 'SHIFT BANKED' : 'SHIFT OVER', why);
  }

  private clearCar() {
    const c = this.car; this.car = null;
    if (c?.v && !c.v.destroyed && this.game.player.vehicle !== c.v) {
      try { this.game.removeVehicle(c.v); } catch { /* gone */ }
    }
  }

  private spawnCar() {
    const idx = this.spawned++;
    const dir = idx % 2 === 0 ? 1 : -1;
    const laneZ = dir > 0 ? LANES[0] : LANES[1];
    const isCop = idx % 3 === 2 && 'police' in VEHICLE_SPECS;
    const kind = isCop ? 'police' : (KINDS[idx % KINDS.length] in VEHICLE_SPECS ? KINDS[idx % KINDS.length] : 'sedan');
    let v: Vehicle | null = null;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - dir * 55, 0.9, laneZ), dir > 0 ? Math.PI / 2 : -Math.PI / 2, isCop ? 0xffffff : PAINT[idx % PAINT.length]);
        v.driver = 'ai'; v.input.throttle = 1; v.input.steer = 0; v.input.handbrake = false;
      }
    } catch { v = null; }
    this.car = { v, dir, isCop };
  }

  private rolling(): boolean {
    const c = this.car; if (!c || !c.v || c.v.destroyed) return false;
    return Math.abs(c.v.speed) > ROLL_MIN && Math.abs(c.v.position.x - CX) <= WINDOW;
  }

  private flash() {
    if (!this.active || this.flashCd > 0) return;
    this.flashCd = 0.8; this.flashT = 0.18;
    if (this.rolling()) {
      const cop = this.car?.isCop ?? false;
      this.clearCar(); this.spawnDelay = 1.2;
      if (cop) {
        this.game.wanted?.addHeat(35);
        this.game.hud.toast('COP FLASHED', 'Heat rising - cops do not pay');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6 });
      } else {
        this.clean++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rolling flash' });
        this.game.hud.toast('CLEAN FLASH', `+${PAY.petty} dollars - ${this.clean}/${NEED} clean`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6 });
        if (this.clean >= NEED) {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'rolling flash shift banked' });
          this.stop(true, `${NEED} clean flashes - shift banked, +${PAY.job} dollars`);
        }
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('STOPPED FLASH', '-10 seconds - only flash while it rolls');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6 });
      if (this.timeLeft <= 0) this.stop(false, 'Time up - the cars went cold');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.pulse += d;
    if (this.flashT > 0) {
      this.flashT -= d;
      this.flashMat.emissiveIntensity = 6;
      this.flashMesh.scale.setScalar(1.7);
    } else {
      this.flashMat.emissiveIntensity = 0.35 + Math.sin(this.pulse * 3) * 0.12;
      this.flashMesh.scale.setScalar(1);
    }
    const p = this.game.player.position;
    if (!this.active) {
      if (!this.game.player.vehicle && !this.game.dead && Math.abs(p.x - CX) < 7 && Math.abs(p.z - CZ) < 10) {
        (this.game as any).interact?.offer({ id: 'speed-trap-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
          label: `Start Rolling Flash shift - ${NEED} clean flashes, ${PAY.job} dollars`,
          act: () => this.start() });
        this.setHud('ROLLING FLASH - cars only count while they roll');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Time up - the cars went cold'); return; }
    if (this.flashCd > 0) this.flashCd -= d;
    if (this.spawnDelay > 0) {
      this.spawnDelay -= d;
    } else if (!this.car || !this.car.v || this.car.v.destroyed) {
      this.spawnCar();
    }
    const c = this.car;
    if (c?.v && !c.v.destroyed) {
      if ((c.v.position.x - CX) * c.dir > 32) { this.clearCar(); this.spawnDelay = 0.8; }
    }
    const roll = this.rolling();
    this.runRing.setColor(roll ? 0x3cdc5a : 0xffd23f);
    this.runRing.set(CX, 0.06, CZ, 3 + Math.sin(this.pulse * 3) * 0.2);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    if (!this.game.player.vehicle && !this.game.dead && Math.abs(p.x - CX) < 8 && Math.abs(p.z - CZ) < 11) {
      (this.game as any).interact?.offer({ id: 'speed-trap-flash', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: roll ? `FLASH NOW - rolling car, ${this.clean}/${NEED} clean` : 'Flash the camera - only counts while it rolls',
        act: () => this.flash() });
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60).toString().padStart(2, '0');
    this.setHud(`ROLLING FLASH ${this.clean}/${NEED} - ${mm}:${ss} - ${roll ? 'FLASH NOW' : c?.v ? 'WAIT FOR THE CAR' : 'NEXT CAR INCOMING'}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, timeLeft: Math.round(this.timeLeft), car: !!this.car, rolling: this.rolling(), spawned: this.spawned };
  }

  dispose() {
    this.disposed = true;
    this.clearCar();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.restRing.remove();
    this.runRing.remove();
    this.flashMat.dispose();
    this.hud?.remove();
    delete (this.game as any).speedTrapSprint;
  }
}
