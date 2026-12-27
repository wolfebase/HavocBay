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

const CX = 152, CZ = 94;
const NEAR = 300;
const SHOW_S = 180;
const CYCLE = 10, RISE_S = 6; // whole shower rises for 6 s, then falls for 4 s
const ORBS = 12;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownBrassMeteorShower implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private shower: InstBatch;
  private rigMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x2a1c08, emissive: 0xffb133, emissiveIntensity: 0.6, roughness: 0.4, metalness: 0.7 });
  private ped: CharacterModel;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb133', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private elapsed = 0;
  private remaining = 0;
  private catches = 0;
  private cleanShow = true;
  private rising = true;
  private checkAcc = 0;
  private catchCd = 0;
  private orbX: number[] = [];
  private orbZ: number[] = [];

  constructor(private game: Game) {
    (game as any).downtownBrassMeteorShower = this;
    this.group.name = 'downtown-brass-meteor-shower';
    game.gfx.scene.add(this.group);
    this.buildSet();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3.2, color: 0xffb133, owner: this.group });
    this.shower = inst.batch('orb', ORBS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35), color: 0xffc266 });
    this.shower.visible = false;
    for (let i = 0; i < ORBS; i++) {
      this.orbX.push(CX - 0.6 + (i % 3) * 0.55);
      this.orbZ.push(CZ - 5 + i * (10 / (ORBS - 1)));
    }
    this.ped = new CharacterModel(MODELS['man'] ?? MODELS['woman']);
    this.ped.applyLook(randomLook('worker', false, () => 0.47));
    this.ped.object.position.set(CX - 2, 0, CZ + 3.5);
    this.ped.object.rotation.y = Math.PI / 2;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildSet() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 6.5, rotY: Math.PI / 2, text: 'METEOR', color: 0xffb133 });
    props.add(this.group, 'lamp', { x: CX + 1.5, z: CZ - 6, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX - 2, z: CZ - 6.5, rotY: Math.PI / 2, color: 0xffb133 });
    props.add(this.group, 'cones', { x: CX + 2.2, z: CZ + 6.5, rotY: Math.PI / 2, color: 0xff8c2a });
    props.add(this.group, 'barrier', { x: CX - 2.5, z: CZ + 6, rotY: 0.15, color: 0xffb133 });

    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, color: number) => parts.push(tint(g.toNonIndexed(), color));
    // cannon base, carriage and brass barrel (barrel tips up toward +x)
    add(new THREE.BoxGeometry(2.2, 0.35, 1.6).translate(CX, 0.18, CZ), 0x2e3136);
    add(new THREE.BoxGeometry(1.3, 0.7, 1.2).translate(CX, 0.68, CZ), 0x4a4230);
    const barrel = new THREE.CylinderGeometry(0.26, 0.34, 2.1, 14);
    barrel.rotateZ(-0.65);
    barrel.translate(CX + 0.55, 1.35, CZ);
    add(barrel, 0xb98a2e);
    const muzzle = new THREE.CylinderGeometry(0.36, 0.3, 0.35, 14);
    muzzle.rotateZ(-0.65);
    muzzle.translate(CX + 1.35, 2.05, CZ);
    add(muzzle, 0x8a641f);
    const trim = new THREE.BoxGeometry(1.5, 0.09, 1.34).translate(CX, 1.06, CZ);
    add(trim, 0xffc266);
    for (const s of [-1, 1]) {
      const wheel = new THREE.CylinderGeometry(0.55, 0.55, 0.14, 16);
      wheel.rotateX(Math.PI / 2);
      wheel.translate(CX - 0.2, 0.55, CZ + s * 0.85);
      add(wheel, 0x1c1e22);
      const hub = new THREE.CylinderGeometry(0.22, 0.22, 0.18, 12);
      hub.rotateX(Math.PI / 2);
      hub.translate(CX - 0.2, 0.55, CZ + s * 0.85);
      add(hub, 0xb98a2e);
    }
    // shower rail: posts and a top beam the orbs rise along, over the pavement only
    for (const s of [-1, 1]) {
      add(new THREE.BoxGeometry(0.28, 4.4, 0.28).translate(CX - 0.6, 2.2, CZ + s * 5.2), 0x5a5e64);
      add(new THREE.BoxGeometry(0.5, 0.5, 0.5).translate(CX - 0.6, 4.55, CZ + s * 5.2), 0xb98a2e);
      add(new THREE.BoxGeometry(0.34, 0.12, 0.34).translate(CX - 0.6, 0.06, CZ + s * 5.2), 0x2e3136);
    }
    add(new THREE.BoxGeometry(0.3, 0.3, 11).translate(CX - 0.6, 4.4, CZ), 0x8c9096);
    add(new THREE.BoxGeometry(0.34, 0.08, 11).translate(CX - 0.6, 4.62, CZ), 0xffc266);
    add(new THREE.BoxGeometry(0.16, 4.2, 0.16).translate(CX - 0.6, 2.2, CZ), 0x5a5e64);
    // downtown glass panel behind the cannon
    add(new THREE.BoxGeometry(0.12, 3.2, 8).translate(CX - 2.6, 1.6, CZ), 0x3f6f8f);
    add(new THREE.BoxGeometry(0.16, 3.3, 0.16).translate(CX - 2.6, 1.65, CZ - 4), 0x5a5e64);
    add(new THREE.BoxGeometry(0.16, 3.3, 0.16).translate(CX - 2.6, 1.65, CZ + 4), 0x5a5e64);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.rigMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.65 }));
      this.rigMesh.castShadow = false;
      this.rigMesh.receiveShadow = true;
      this.group.add(this.rigMesh);
    }
    // shower lamp: own mesh, one unique emissive material
    const pole = new THREE.BoxGeometry(0.12, 2.6, 0.12).translate(CX + 2.2, 1.3, CZ - 3);
    const head = new THREE.SphereGeometry(0.32, 12, 8).translate(CX + 2.2, 2.75, CZ - 3);
    const lampGeo = mergeGeometries([pole.toNonIndexed(), head.toNonIndexed()], false);
    if (lampGeo) {
      this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
      this.lampMesh.castShadow = false;
      this.group.add(this.lampMesh);
    }
  }

  private spawnCar() {
    if (this.car) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 2, 0.9, CZ + 8.5), 0, 0xb98a2e);
    this.car.input.handbrake = true;
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.elapsed = 0;
    this.remaining = SHOW_S;
    this.catches = 0;
    this.cleanShow = true;
    this.rising = true;
    this.catchCd = 0;
    this.shower.visible = true;
    this.ring.setColor(0xffc266);
    this.game.hud.toast('BRASS METEOR SHOWER', 'Catch on the rise - bail before the fall');
    this.game.bus.emit('mission', { kind: 'start', id: 'brass-meteor-shower', text: 'Catch 6 rising meteors' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.shower.visible = false;
    this.ring.setColor(0xffb133);
    this.setHud('');
  }

  private tryStart() {
    if (!charge(this.game, PAY.petty, 'brass meteor shower')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.start();
  }

  private catchMeteor() {
    if (!this.live || this.catchCd > 0) return;
    this.catchCd = 1.2;
    if (this.rising) {
      this.catches++;
      this.game.hud.toast(`RISING CATCH ${this.catches}/6`, this.catches >= 6 ? 'Show banked!' : 'Whole shower still rising');
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.catches >= 6) this.bank();
    } else {
      this.cleanShow = false;
      this.remaining = Math.max(0, this.remaining - 10);
      this.game.hud.toast('FALLING SHOWER', 'Too late - 10 seconds lost');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private bank() {
    const w = this.game.wanted;
    let cleared = 0;
    if (w && this.cleanShow && w.heat > 0) {
      cleared = Math.min(25, w.heat);
      w.heat -= cleared;
      w.addHeat(0); // refresh the star level
    }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'brass meteor shower' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'brass-meteor-shower' });
    this.game.hud.toast('SHOW BANKED', `+${PAY.gig} dollars${cleared ? ` - ${cleared} heat cleared` : ''}`);
    this.stop();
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
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz <= NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    if (dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;

    if (!this.live) {
      this.lampMat.emissiveIntensity = 0.6 + Math.sin(this.game.time * 2.2) * 0.25;
      if (near && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'brass-meteor-shower-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Fire the brass shower - ${PAY.petty} dollars`,
          act: () => this.tryStart(),
        });
      }
      this.setHud(near ? 'Brass meteor shower - catch the rise' : '');
      return;
    }

    this.elapsed += d;
    this.remaining -= d;
    if (this.catchCd > 0) this.catchCd -= d;
    this.game.frameBlips.push(this.blip);

    // 10 Hz catch state: the whole shower rises together, then falls together
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const phase = this.elapsed % CYCLE;
      this.rising = phase < RISE_S;
      this.ring.setColor(this.rising ? 0xffc266 : 0xff5a2a);
    }
    // orbs: same height for the whole shower - one rise, one fall
    const phase = this.elapsed % CYCLE;
    const y = phase < RISE_S ? 1.2 + 6 * (phase / RISE_S) : 7.2 - 6 * ((phase - RISE_S) / (CYCLE - RISE_S));
    for (let i = 0; i < ORBS; i++) {
      _m.makeTranslation(this.orbX[i], y + (i % 3) * 0.12, this.orbZ[i]);
      this.shower.setMatrixAt(i, _m);
    }
    this.lampMat.emissiveIntensity = this.rising ? 2.2 + Math.sin(this.elapsed * 8) * 0.5 : 0.9;

    if (this.remaining <= 0) {
      this.game.hud.toast('SHOW OVER', `${this.catches}/6 rising catches`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'brass-meteor-shower' });
      this.stop();
      return;
    }
    if (near && !this.game.player.vehicle && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'brass-meteor-shower-catch', x: CX, y: 1, z: CZ, r: 7, priority: 6,
        label: this.rising ? `Catch meteor - RISING, ${this.catches}/6` : 'Catch meteor - FALLING, -10s',
        act: () => this.catchMeteor(),
      });
    }
    this.setHud(near ? `METEORS ${this.catches}/6 - ${this.rising ? 'RISING' : 'FALLING'} - ${Math.ceil(this.remaining)}s` : '');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, catches: this.catches, rising: this.rising, remaining: Math.ceil(this.remaining), cleanShow: this.cleanShow };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.removeCar();
    this.shower.dispose();
    this.ring.remove();
    if (this.rigMesh) this.rigMesh.geometry.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    this.lampMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).downtownBrassMeteorShower;
  }
}
