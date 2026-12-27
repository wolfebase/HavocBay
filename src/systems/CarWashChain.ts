import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -96, CZ = 64;
const BAY_Z = [58, 64, 70];
const CHAIN_TIME = 120;
const DWELL = 3.5;
const FOAM_WASHES_TO_BANK = 6;
const NEAR = 300;
const KIND = ['sedan', 'hatchback-sports', 'suv'];
const CAR_COLOR = [0x2a6fd8, 0x3fbf5a, 0xd8b42a];

const _v = new THREE.Vector3();

export class CarWashChain implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private cars: Vehicle[] = [];
  private ped: CharacterModel | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private foamDiscs: THREE.Mesh[] = [];
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffc83a, emissiveIntensity: 1.2 });
  private foamMat = mats.uniqueBasic({ color: 0xeafff0, transparent: true, opacity: 0.55, depthWrite: false });
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private active = false;
  private timeLeft = 0;
  private foamT = 0;
  private foamIdx = 0;
  private washedThisPass = [false, false, false];
  private foamingWashes = 0;
  private dryWashes = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).carWashChain = this;
    this.group.name = 'car-wash-chain';
    this.game.gfx.scene.add(this.group);
    this.buildArch();
    this.spawnCars();
    this.makePed();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'carwash', name: 'CAR WASH', glyph: 'C', bg: '#1b7fa6',
        rows: () => [
          { t: 'Foam Chain', s: this.active ? `${this.foamingWashes}/${FOAM_WASHES_TO_BANK} foam washes - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : 'Hold at the arch to start', c: '#ffd23f' },
          { t: 'Start foam chain', s: `${CHAIN_TIME}s - ${PAY.petty} dollars per foam wash`, act: () => this.start() },
        ],
      });
    }
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): void {
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildArch() {
    const stone: THREE.BufferGeometry[] = [];
    const gold: THREE.BufferGeometry[] = [];
    const pier = (x: number, z: number) => {
      const g = new THREE.BoxGeometry(0.7, 3.6, 0.7).toNonIndexed(); g.translate(x, 1.8, z); stone.push(g);
      const cap = new THREE.BoxGeometry(1.0, 0.3, 1.0).toNonIndexed(); cap.translate(x, 3.75, z); gold.push(cap);
      const foot = new THREE.BoxGeometry(1.1, 0.25, 1.1).toNonIndexed(); foot.translate(x, 0.13, z); gold.push(foot);
    };
    pier(-99.5, 55); pier(-92.5, 55); pier(-99.5, 73); pier(-92.5, 73);
    for (const z of [55, 73]) {
      const beam = new THREE.BoxGeometry(7.6, 0.5, 0.6).toNonIndexed(); beam.translate(CX, 4.05, z); stone.push(beam);
      const trim = new THREE.BoxGeometry(7.6, 0.16, 0.72).toNonIndexed(); trim.translate(CX, 3.74, z); gold.push(trim);
    }
    for (const x of [-99.5, -92.5]) {
      const side = new THREE.BoxGeometry(0.5, 0.4, 19.4).toNonIndexed(); side.translate(x, 4.05, CZ); stone.push(side);
      const trim = new THREE.BoxGeometry(0.6, 0.14, 19.4).toNonIndexed(); trim.translate(x, 3.78, CZ); gold.push(trim);
    }
    const roof = new THREE.BoxGeometry(8.2, 0.22, 20).toNonIndexed(); roof.translate(CX, 4.42, CZ); stone.push(roof);
    const tank = new THREE.CylinderGeometry(1.0, 1.0, 2.4, 14).toNonIndexed(); tank.translate(-99.5, 1.2, 50.5); gold.push(tank);
    const tankCap = new THREE.CylinderGeometry(1.1, 1.1, 0.25, 14).toNonIndexed(); tankCap.translate(-99.5, 2.52, 50.5); stone.push(tankCap);
    const hose = new THREE.BoxGeometry(0.18, 1.8, 0.18).toNonIndexed(); hose.translate(-92.7, 0.9, 64); gold.push(hose);
    this.merged(stone, mats.std({ color: 0x9a958c, roughness: 0.85 }));
    this.merged(gold, mats.std({ color: 0xc9a227, roughness: 0.35, metalness: 0.8 }));
    const lampGeo = new THREE.BoxGeometry(1.6, 0.18, 0.5);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, 3.72, CZ); lamp.castShadow = false;
    this.group.add(lamp);
    for (let i = 0; i < BAY_Z.length; i++) {
      const discGeo = new THREE.CircleGeometry(1.7, 18).rotateX(-Math.PI / 2);
      this.myGeos.push(discGeo);
      const disc = new THREE.Mesh(discGeo, this.foamMat);
      disc.position.set(CX, 1.35, BAY_Z[i]);
      disc.visible = false;
      this.group.add(disc);
      this.foamDiscs.push(disc);
    }
    props.add(this.group, 'neon', { x: -92.2, y: 4.3, z: CZ, rotY: -Math.PI / 2, text: 'WASH', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -92.2, z: 57 });
    props.add(this.group, 'floodlight', { x: -92.2, z: 71, rotY: -Math.PI / 2 });
    props.add(this.group, 'stall', { x: -99.5, z: 50.5, rotY: Math.PI / 2, text: 'SOAP', color: 0x2fbf5b });
    props.add(this.group, 'sign', { x: -92.2, z: 64, rotY: -Math.PI / 2, text: 'FOAM\nWASH', color: 0x2fbf5b });
    props.add(this.group, 'cones', { x: -93.2, z: 54.5, rotY: 0.4, color: 0xff7722 });
  }

  private spawnCars() {
    for (let i = 0; i < BAY_Z.length; i++) {
      try {
        const v = this.game.spawnVehicle(KIND[i], new THREE.Vector3(CX, 0.9, BAY_Z[i]), Math.PI / 2, CAR_COLOR[i]);
        v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
        this.cars.push(v);
      } catch { /* bay stays empty if spawning fails */ }
    }
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.woman ?? MODELS.man);
      m.applyLook(randomLook('worker', true, () => 0.42));
      m.object.position.set(-92.9, 0, CZ);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = CHAIN_TIME;
    this.foamT = 0; this.foamIdx = 0;
    this.washedThisPass = [false, false, false];
    this.foamingWashes = 0; this.dryWashes = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'car-wash-chain', text: 'Wash on the foam - 6 foam washes bank the chain' });
    this.game.hud.toast('FOAM CHAIN', `Hold at a foaming bay - ${PAY.petty} dollars a wash`);
    this.playCue();
  }

  stop() { if (this.active) this.end(false, true); }

  busy(): boolean { return this.active; }

  private end(banked: boolean, silent: boolean) {
    if (!this.active) return;
    this.active = false;
    for (const d of this.foamDiscs) d.visible = false;
    this.setHud('');
    if (!banked && !silent) this.game.bus.emit('mission', { kind: 'fail', id: 'car-wash-chain' });
  }

  private washBay(idx: number) {
    if (!this.active || this.disposed || this.washedThisPass[idx]) return;
    this.washedThisPass[idx] = true;
    if (idx === this.foamIdx) {
      this.foamingWashes++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'foaming bay wash' });
      this.game.hud.toast('FOAM WASH', `+${PAY.petty} dollars - ${this.foamingWashes}/${FOAM_WASHES_TO_BANK}`);
      this.playCue();
      if (this.foamingWashes >= FOAM_WASHES_TO_BANK) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'car wash chain banked' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'car-wash-chain' });
        this.game.hud.toast('CHAIN BANKED', `+${PAY.job} dollars bonus`);
        this.end(true, false);
      }
    } else {
      this.dryWashes++;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('DRY BAY', 'Costs 10 seconds - wait for the foam');
    }
  }

  private playCue() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _v.set(CX, 1, CZ) }); } catch { /* audio optional */ }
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
    this.lampMat.emissiveIntensity = 1.0 + Math.sin(this.game.time * 2.2) * 0.45;
    if (this.active) {
      this.foamT += dt;
      if (this.foamT >= DWELL) {
        this.foamT = 0;
        this.washedThisPass[this.foamIdx] = false;
        this.foamIdx = (this.foamIdx + 1) % BAY_Z.length;
      }
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.game.hud.toast(this.foamingWashes >= 2 ? 'CHAIN ENDED' : 'CHAIN OVER', `${this.foamingWashes} foam washes`);
        this.end(false, false);
        return;
      }
      const pulse = 1 + Math.sin(this.game.time * 5) * 0.06;
      for (let i = 0; i < this.foamDiscs.length; i++) {
        const d = this.foamDiscs[i];
        d.visible = i === this.foamIdx;
        if (d.visible) d.scale.set(pulse, 1, pulse);
      }
      this.setHud(`FOAM BAY ${this.foamIdx + 1} - ${this.foamingWashes}/${FOAM_WASHES_TO_BANK} - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
      this.game.frameBlips.push(this.blip);
    }
    if (this.ped && dx * dx + dz * dz < 14400) this.ped.update(dt);
    if (!this.active) {
      for (const d of this.foamDiscs) d.visible = false;
      this.setHud('');
    }
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function' || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 25) {
        interact.offer({ id: 'carwash-start', x: CX, y: 1, z: CZ, r: 5, priority: 3, hold: 1, label: `Start foam chain - ${CHAIN_TIME}s` });
      }
      return;
    }
    for (let i = 0; i < BAY_Z.length; i++) {
      if (this.washedThisPass[i]) continue;
      if ((p.x - CX) ** 2 + (p.z - BAY_Z[i]) ** 2 > 20.25) continue;
      const idx = i;
      interact.offer({
        id: `carwash-bay-${idx}`, x: CX, y: 1, z: BAY_Z[idx], r: 4.5, priority: 4, hold: 1,
        label: idx === this.foamIdx ? `Wash bay ${idx + 1} - foam! ${PAY.petty} dollars` : `Scrub bay ${idx + 1} - dry, costs 10s`,
        act: () => this.washBay(idx),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, foamBay: this.foamIdx + 1, foamingWashes: this.foamingWashes, dryWashes: this.dryWashes, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), cars: this.cars.length };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    this.cars.length = 0;
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.foamMat.dispose();
    delete (this.game as any).carWashChain;
  }
}
