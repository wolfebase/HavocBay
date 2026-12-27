/**
 * Car Wash Front Shift - a steaming bay front on the x=0 kerb (12, -220).
 * Crown Heights stone, green and gold. Three open bays in a stone front
 * facing the road, a brass steam pipe above them, one real car parked at
 * the kerb and one front-shift ped. The steam is the bay: it rolls from
 * bay to bay, and a car only pays while its bay is steaming. Chase the
 * steam, not the nearest car. Dry finishes cost 10 s of the shift.
 * Start: 120 s shift. Steaming finish: hold 1 s, PAY.petty. 6 steaming
 * finishes bank PAY.job. At rest: only the FRONT neon and one ring.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 12, CZ = -220;
const NEAR = 300;
const SHIFT_SECONDS = 120;
const TOTAL = 6;
const STEAM_SECONDS = 5;
const DRY_COST = 10;
const BAY_Z = [-226, -220, -214];
const BAY_X = 12.2;
const KINDS = ['sedan', 'hatchback-sports', 'suv', 'van', 'sedan-sports', 'muscle'];
const CAR_COLORS = [0x2f8f5b, 0xd84a3a, 0xffd23f, 0x2a6fd8, 0xb45ae0, 0xe8e8e8];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class CarWashFrontShift implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private steam: InstHandle[] = [];
  private lampMat = mats.unique({ color: 0x2a1f08, roughness: 0.4, emissive: 0xffc845, emissiveIntensity: 1 });
  private ownGeos: THREE.BufferGeometry[] = [];
  private ped: CharacterModel | null = null;
  private parked: Vehicle | null = null;
  private bayCars: (Vehicle | null)[] = [null, null, null];
  private queue: Vehicle[] = [];
  private active = false;
  private disposed = false;
  private steaming = 0;
  private steamingBay = 0;
  private steamT = 0;
  private timeLeft = 0;
  private dryDone = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#39c8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).carWashFrontShift = this;
    this.group.name = 'car-wash-front-shift';
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < 3; i++) {
      this.steam.push(inst.add('orb', { x: BAY_X, y: 1.3, z: BAY_Z[i], scale: 1, color: 0xeaf6ff, owner: this.group, visible: false }));
    }
    this.makePed();
    this.makeParked();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
  }

  private part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
    g.translate(x, y, z);
    list.push(tint(g.toNonIndexed(), hex));
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    // Stone back wall: end caps, pillars between the bays, lintels above each bay.
    for (const [z, w] of [[-229.3, 1.4], [-228, 1.8], [-222, 1.8], [-216, 1.8], [-210.7, 1.4]] as const) {
      this.part(parts, new THREE.BoxGeometry(0.45, 3.8, w), 0x9a9186, 14.4, 1.9, z);
      this.part(parts, new THREE.BoxGeometry(0.55, 0.2, w + 0.15), 0x6f8f6a, 14.4, 3.7, z);
    }
    for (const bz of BAY_Z) {
      this.part(parts, new THREE.BoxGeometry(0.45, 1.0, 4.6), 0x9a9186, 14.4, 3.3, bz);
      this.part(parts, new THREE.BoxGeometry(0.55, 0.18, 4.8), 0xd8a83a, 14.4, 2.82, bz);
      this.part(parts, new THREE.BoxGeometry(3.2, 0.12, 4.4), 0x4a5650, BAY_X, 0.06, bz);
      this.part(parts, new THREE.BoxGeometry(3.2, 0.06, 0.12), 0xd8a83a, BAY_X, 0.12, bz - 2.2);
      this.part(parts, new THREE.BoxGeometry(3.2, 0.06, 0.12), 0xd8a83a, BAY_X, 0.12, bz + 2.2);
    }
    // Roof slab and gold coping, facing the kerb.
    this.part(parts, new THREE.BoxGeometry(4.6, 0.28, 20.4), 0x5d6e58, 13.1, 4.0, CZ);
    this.part(parts, new THREE.BoxGeometry(4.8, 0.14, 20.6), 0xd8a83a, 13.1, 4.2, CZ);
    // Brass steam pipe along the front, drops over each bay.
    const pipe = new THREE.CylinderGeometry(0.18, 0.18, 18.4, 10); pipe.rotateX(Math.PI / 2);
    this.part(parts, pipe, 0xb87333, 11.6, 3.15, CZ);
    for (const bz of BAY_Z) {
      this.part(parts, new THREE.CylinderGeometry(0.12, 0.12, 1.1, 8), 0xb87333, BAY_X, 2.6, bz);
      this.part(parts, new THREE.CylinderGeometry(0.22, 0.28, 0.3, 8), 0x8a5a22, BAY_X, 2.02, bz);
    }
    // Brass end caps on the pipe.
    this.part(parts, new THREE.CylinderGeometry(0.26, 0.26, 0.25, 10), 0xd8a83a, 11.6, 3.15, -229.3);
    this.part(parts, new THREE.CylinderGeometry(0.26, 0.26, 0.25, 10), 0xd8a83a, 11.6, 3.15, -210.7);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.name = 'car-wash-steaming-front'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.ownGeos.push(geo);
    }
    // The one breathing front lamp, on the west face of the middle pillar.
    const lampGeo = new THREE.BoxGeometry(0.22, 0.5, 0.7);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(14.15, 2.2, -222); lamp.castShadow = false;
    this.group.add(lamp); this.ownGeos.push(lampGeo);
    // At most 6 PropKit props: FRONT neon, lamp, floodlight, stall, sign, cones.
    props.add(this.group, 'neon', { x: 10.85, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'FRONT', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 11.5, z: -228.6 });
    props.add(this.group, 'floodlight', { x: 11.5, z: -211.4 });
    props.add(this.group, 'stall', { x: 11.5, z: -233, rotY: -Math.PI / 2, text: 'STEAM', color: 0x2f8f5b });
    props.add(this.group, 'sign', { x: 11.5, z: -207.4, rotY: -Math.PI / 2, text: 'STEAM\nBAYS', color: 0x2f8f5b });
    props.add(this.group, 'cones', { x: 10.8, z: -232.2, rotY: 0.2 });
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man);
      try { m.applyLook(randomLook('worker', false, () => 0.31)); } catch { /* default look */ }
      m.object.position.set(11.4, 0, -217);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private makeParked() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : KINDS[0];
      this.parked = this.game.spawnVehicle(kind, new THREE.Vector3(6.5, 0.9, CZ), 0, 0x2f8f5b);
      this.parked.input.handbrake = true;
    } catch { this.parked = null; }
  }

  private place(v: Vehicle, x: number, z: number, yaw: number) {
    if (v.destroyed || this.game.player.vehicle === v) return;
    try {
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
  }

  private dropCar(v: Vehicle | null) {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* already gone */ }
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('CAR WASH', 'Stand at the FRONT sign first'); return; }
    const kinds = KINDS.filter((k) => k in VEHICLE_SPECS);
    this.bayCars = [null, null, null];
    this.queue = [];
    for (let i = 0; i < TOTAL; i++) {
      const v = this.game.spawnVehicle(kinds.length ? kinds[i % kinds.length] : 'sedan', new THREE.Vector3(6.5, 0.9, -230 + i * 5), 0, CAR_COLORS[i % CAR_COLORS.length]);
      if (i < 3) { this.place(v, BAY_X, BAY_Z[i], Math.PI / 2); this.bayCars[i] = v; }
      else this.queue.push(v);
    }
    this.steaming = 0; this.dryDone = 0; this.steamingBay = 0; this.steamT = 0;
    this.timeLeft = SHIFT_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'car-wash-front-shift', text: 'Steaming bays roll every 5s - finish 6 on steam to bank' });
    this.game.hud.toast('FRONT SHIFT', `120 seconds - 6 steaming finishes pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finishBay(i: number) {
    if (!this.active || !this.bayCars[i]) return;
    const steamy = i === this.steamingBay;
    const v = this.bayCars[i];
    this.bayCars[i] = null;
    this.dropCar(v);
    if (steamy) {
      this.steaming++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'car wash: steaming bay finish' });
      this.game.hud.toast(`STEAM FINISH ${this.steaming}/${TOTAL}`, `+${PAY.petty} dollars - bay ${i + 1} was steaming`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.dryDone++;
      this.timeLeft = Math.max(0, this.timeLeft - DRY_COST);
      this.game.hud.toast('DRY BAY!', `No pay - ${DRY_COST} seconds off the shift`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
    }
    if (this.queue.length) {
      const next = this.queue.shift()!;
      this.place(next, BAY_X, BAY_Z[i], Math.PI / 2);
      this.bayCars[i] = next;
    }
    if (this.steaming >= TOTAL) this.finishShift(true);
  }

  private finishShift(allSteam: boolean) {
    if (allSteam) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'car wash front shift banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'car-wash-front-shift', text: `${TOTAL} steaming finishes - +${PAY.job} dollars` });
      this.game.hud.toast('SHIFT BANKED!', `${TOTAL} steaming finishes - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'car-wash-front-shift', text: `${this.steaming}/${TOTAL} steaming finishes` });
      this.game.hud.toast('SHIFT OVER', `${this.steaming}/${TOTAL} steaming finishes - no ${PAY.job} dollar bonus`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    for (const v of this.bayCars) this.dropCar(v);
    for (const v of this.queue) this.dropCar(v);
    this.bayCars = [null, null, null];
    this.queue = [];
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'car-wash-front-shift', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;

    // Front lamp breathes on its one unique emissive material.
    if (camNear) this.lampMat.emissiveIntensity = 0.7 + 0.5 * Math.sin(this.game.time * 2.2);

    // Ped faces the player when near, the kerb otherwise.
    if (this.ped && camNear) {
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 16) {
        this.ped.object.rotation.y = Math.atan2(p.x - this.ped.object.position.x, p.z - this.ped.object.position.z);
      } else this.ped.object.rotation.y = -Math.PI / 2;
      try { this.ped.update(d); } catch { /* not ready */ }
    }

    if (!this.active) {
      for (const h of this.steam) h.setVisible(false);
      this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.2);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#39c8ff'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'car-wash-front-shift-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Start front shift - 120s - 6 steaming finishes pay ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }

    // Steam rolls bay to bay.
    this.steamT += d;
    if (this.steamT >= STEAM_SECONDS) { this.steamT = 0; this.steamingBay = (this.steamingBay + 1) % 3; }
    const pulse = 1.1 + 0.35 * Math.sin(this.game.time * 4);
    for (let i = 0; i < 3; i++) {
      const on = i === this.steamingBay;
      this.steam[i].setVisible(on);
      if (on) this.steam[i].set(BAY_X, 1.3, BAY_Z[i], pulse);
    }
    this.ring.set(BAY_X, 0.06, BAY_Z[this.steamingBay], 2.6);
    this.ring.setVisible(true);

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.finishShift(this.steaming >= TOTAL); return; }

    for (let i = 0; i < 3; i++) {
      if (!this.bayCars[i] || this.bayCars[i]!.destroyed) continue;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - BAY_X) ** 2 + (p.z - BAY_Z[i]) ** 2 < 12.25) {
        const steamy = i === this.steamingBay;
        (this.game as any).interact?.offer({
          id: `car-wash-steaming-bay-${i}`, x: BAY_X, y: 1.2, z: BAY_Z[i], r: 3.5, priority: 6, hold: 1,
          label: steamy ? `Steam bay ${i + 1} - finish car - hold to work - +${PAY.petty} dollars` : `Dry bay ${i + 1} - finish car - hold to work - ${DRY_COST}s penalty`,
          act: () => this.finishBay(i),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`STEAM BAY ${this.steamingBay + 1} - ${this.steaming}/${TOTAL} - ${mins}:${String(secs).padStart(2, '0')} left`);
    this.blip.x = BAY_X; this.blip.z = BAY_Z[this.steamingBay]; this.blip.color = '#39c8ff'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const v of this.bayCars) this.dropCar(v);
    for (const v of this.queue) this.dropCar(v);
    this.dropCar(this.parked);
    this.parked = null;
    for (const h of this.steam) { try { h.remove(); } catch { /* already gone */ } }
    this.steam = [];
    try { this.ring.remove(); } catch { /* already gone */ }
    if (this.ped) { try { this.group.remove(this.ped.object); } catch { /* gone */ } this.ped = null; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).carWashFrontShift;
  }
}
