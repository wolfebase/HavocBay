import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -205, CZ = -82;                 // road along x at z=-82
const STALL_X = -205, STALL_Z = -93;        // 11 m off the road centre, north sidewalk
const PARK_Z = -91.75;                       // kerb-side parking: ROAD/2 - 1.25
const CAR_X = [-218, -205, -192];
const KINDS = ['sedan', 'muscle', 'hatchback'];
const COLORS = [0x2a6fd8, 0xc2262c, 0x3fae5a];
const PLATE_COL = [0x35e0ff, 0xffd23f, 0x3cdc5a];
const OPEN_H = 13, CLOSE_H = 21;
const RETURN_S = 60, RUN_S = 240, SHED = 40, NEAR = 300;
const _m = new THREE.Matrix4();

interface Slot {
  car: Vehicle | null; owner: CharacterModel | null; plate: THREE.Mesh | null;
  x: number; z: number; yaw: number; tx: number; tz: number; pause: number;
  swapped: boolean; returnT: number; state: 'patrol' | 'toCar' | 'hold';
}

export class PlateSwapGetaway implements System {
  static anchor = { x: -205, z: -82, r: 140 };
  private group = new THREE.Group();
  private slots: Slot[] = [];
  private ring: InstHandle;
  private lamps: InstBatch;
  private plateMats: THREE.MeshStandardMaterial[] = [];
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private run = false; private forced = false; private fleet = false; private banked = false;
  private swaps = 0; private currentPlate = -1; private runLeft = RUN_S;
  private acc = 0;

  constructor(private game: Game) {
    (game as any).plateSwapGetaway = this;
    this.group.name = 'plate-swap-getaway';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: 0, text: 'PLATE SWAP', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: STALL_Z + 1.4, text: 'PLATE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 5, z: STALL_Z + 1, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: STALL_X - 5, z: STALL_Z + 1, color: 0xffd98a });
    props.add(this.group, 'crates', { x: STALL_X - 4.5, z: STALL_Z + 0.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: STALL_X + 4.5, z: STALL_Z - 0.5, rotY: -0.2 });
    props.add(this.group, 'bench', { x: STALL_X + 2.5, z: STALL_Z - 2.2, rotY: 0 });
    this.lamps = inst.batch('orb', 3, { owner: this.group, color: 0xffd23f });
    for (let i = 0; i < 3; i++) { _m.makeTranslation(CAR_X[i], 2.3, PARK_Z + 1.2); this.lamps.setMatrixAt(i, _m); }
    this.ring = inst.add('ring', { x: CAR_X[0], y: 0.06, z: PARK_Z, scale: 3, color: 0x35e0ff, owner: this.group, visible: false });
    for (let i = 0; i < 3; i++) {
      const pm = mats.unique({ color: PLATE_COL[i], emissive: PLATE_COL[i], emissiveIntensity: 0.9, roughness: 0.4 });
      this.plateMats.push(pm);
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.22, 0.04), pm);
      plate.position.set(CAR_X[i], 2.35, PARK_Z + 1.2); plate.castShadow = false;
      this.group.add(plate);
      this.slots.push({ car: null, owner: null, plate, x: CAR_X[i] - 6, z: -96.5, yaw: 0, tx: CAR_X[i] + 6, tz: -96.5, pause: 0, swapped: false, returnT: 0, state: 'patrol' });
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.run; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return this.forced || (h >= OPEN_H && h < CLOSE_H); }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  private spawnFleet() {
    if (this.fleet) return;
    this.fleet = true; this.banked = false; this.swaps = 0; this.currentPlate = -1; this.runLeft = RUN_S;
    for (let i = 0; i < 3; i++) {
      const s = this.slots[i];
      try {
        const v = this.game.spawnVehicle(KINDS[i], new THREE.Vector3(CAR_X[i], 0.9, PARK_Z), -Math.PI / 2, COLORS[i]);
        if (v) { v.input.handbrake = true; s.car = v; }
      } catch { /* spawnVehicle unavailable: owners still patrol */ }
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13)); } catch { /* default look */ }
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      m.object.position.set(s.x, 0, s.z); m.object.rotation.y = s.yaw;
      this.group.add(m.object); s.owner = m;
      if (s.plate) s.plate.material = this.plateMats[i];
    }
  }

  private dropFleet() {
    if (!this.fleet) return;
    this.fleet = false; this.run = false;
    for (let i = 0; i < 3; i++) {
      const s = this.slots[i];
      if (s.car && !s.car.destroyed && this.game.player.vehicle !== s.car) { try { this.game.removeVehicle(s.car); } catch { /* already gone */ } }
      if (s.owner) { s.owner.object.parent?.remove(s.owner.object); }
      s.car = null; s.owner = null; s.swapped = false; s.returnT = 0; s.state = 'patrol';
      s.x = CAR_X[i] - 6; s.z = -96.5; s.tx = CAR_X[i] + 6; s.tz = -96.5; s.pause = 0;
    }
    this.ring.setVisible(false);
    this.setHud('');
  }

  start() { this.forced = true; this.spawnFleet(); this.startRun(); }

  stop() {
    this.run = false; this.ring.setVisible(false); this.setHud('');
    if (!this.isOpen()) { this.forced = false; this.dropFleet(); }
  }

  private startRun() {
    if (!this.fleet || this.run) return;
    this.run = true; this.runLeft = RUN_S;
    this.addHeat(60); // the crew flagged you - now there is heat worth shedding
    this.game.hud.toast('PLATE SWAP', 'Swap all 3 plates - owners return in 60 s');
    this.game.bus.emit('mission', { kind: 'start', id: 'plate-swap-getaway', text: 'Swap 3 plates and shed the heat' });
    this.setHud('PLATE 0/3 - swap a parked plate');
  }

  private doSwap(i: number) {
    const s = this.slots[i];
    if (!this.run || !s.car || s.swapped || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - s.car.position.x) ** 2 + (p.z - s.car.position.z) ** 2 > 20) return;
    s.swapped = true; s.returnT = RETURN_S; s.state = 'patrol';
    this.currentPlate = i; this.swaps++;
    this.addHeat(-SHED);
    this.plateMats[i].color.setHex(0xffd23f); this.plateMats[i].emissive.setHex(0xffd23f);
    this.game.hud.toast('PLATE SWAPPED', `${this.swaps}/3 - heat down ${SHED}, owner back in ${RETURN_S} s`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'plate-swap-getaway', text: `Plate ${this.swaps}/3` });
    if (this.swaps >= 3) this.bank(); else this.setHud(`PLATE ${this.swaps}/3 - swap again before he returns`);
  }

  private bank() {
    this.banked = true; this.run = false; this.ring.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'plate swap gig' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'plate-swap-getaway' });
    this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - three plates, heat shed`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.7 });
    this.setHud('');
  }

  private caught(i: number) {
    const s = this.slots[i];
    s.swapped = false; s.returnT = 0; s.state = 'patrol'; s.tx = CAR_X[i] - 6; s.tz = -96.5;
    if (this.currentPlate === i) this.currentPlate = -1;
    this.plateMats[i].color.setHex(PLATE_COL[i]); this.plateMats[i].emissive.setHex(PLATE_COL[i]);
    this.runLeft = Math.max(0, this.runLeft - 10);
    this.addHeat(15);
    this.game.hud.toast('OWNER CAUGHT YOU!', '-10 s and +15 heat - swap again before he returns');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 });
    this.setHud(`PLATE ${this.swaps}/3 - caught, -10 s`);
    if (this.runLeft <= 0) this.fail();
  }

  private fail() {
    this.run = false; this.ring.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'plate-swap-getaway' });
    this.game.hud.toast('OUT OF TIME', 'The plates stay where they are - come back 13:00-21:00');
    this.setHud('');
    if (!this.isOpen()) this.dropFleet();
  }

  private stepOwner(s: Slot, d: number) {
    if (!s.owner) return;
    let speed = 0;
    if (s.state === 'toCar') {
      const dx = s.car ? s.car.position.x : s.x, dz = PARK_Z + 1.5;
      if (Math.hypot(dx - s.x, dz - s.z) < 0.6) { s.state = 'hold'; s.pause = 2; }
      else { speed = 3.4; s.yaw = Math.atan2(dx - s.x, dz - s.z); s.x += Math.sin(s.yaw) * speed * d; s.z += Math.cos(s.yaw) * speed * d; }
    } else if (s.state === 'hold') {
      s.pause -= d; s.yaw += Math.sin(this.game.time * 1.2 + s.x) * 0.6 * d;
      if (s.pause <= 0) { s.state = 'patrol'; s.tx = CAR_X[this.slots.indexOf(s)] + 6; s.tz = -96.5; }
    } else {
      s.pause -= d;
      if (s.pause > 0) s.yaw += Math.sin(this.game.time * 0.9 + s.z) * 0.5 * d;
      else if (Math.hypot(s.tx - s.x, s.tz - s.z) < 0.5) { s.pause = 2 + (s.x % 3); s.tx = s.tx > s.x ? CAR_X[this.slots.indexOf(s)] - 6 : CAR_X[this.slots.indexOf(s)] + 6; s.tz = -96.5; }
      else { speed = 1.6; s.yaw = Math.atan2(s.tx - s.x, s.tz - s.z); s.x += Math.sin(s.yaw) * speed * d; s.z += Math.cos(s.yaw) * speed * d; }
    }
    s.owner.object.position.set(s.x, 0, s.z); s.owner.object.rotation.y = s.yaw;
    try { if (speed > 0.1) s.owner.locomote(speed); else if (s.owner.current !== 'idle') s.owner.play('idle', 0.15); } catch { /* clip optional */ }
    s.owner.update(d);
  }

  private ownerTick1Hz() {
    // 1 Hz: owner returns, arrival catch check, run clock.
    if (this.run) {
      this.runLeft -= 1;
      if (this.runLeft <= 0) { this.fail(); return; }
    }
    for (let i = 0; i < 3; i++) {
      const s = this.slots[i];
      if (!s.swapped) continue;
      if (s.returnT > 0) { s.returnT -= 1; if (s.returnT <= 0 && s.state === 'patrol') { s.state = 'toCar'; this.game.hud.toast('OWNER RETURNING', `He is walking back to car ${i + 1} - swap again`); } continue; }
      if (s.state === 'hold') {
        const p = this.game.player.position;
        const nearCar = s.car ? Math.hypot(p.x - s.car.position.x, p.z - s.car.position.z) < 12 : false;
        if (this.run && this.currentPlate === i && nearCar) this.caught(i);
        else if (this.currentPlate !== i) { s.swapped = false; s.state = 'patrol'; s.tx = CAR_X[i] - 6; s.tz = -96.5; }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !far;
    if (far) { if (this.fleet && !this.run) this.dropFleet(); return; }
    if (this.isOpen() && !this.fleet) this.spawnFleet();
    if (!this.isOpen() && this.fleet) this.dropFleet();
    this.game.frameBlips.push(this.blip);

    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const nearStall = (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 25;
    if (interact?.offer) {
      if (this.fleet && nearStall) {
        interact.offer({ id: 'plate-swap-start', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3, vehicleOk: true,
          label: this.run ? `Plate run live - ${this.swaps}/3, ${Math.max(0, Math.ceil(this.runLeft))} s` : `Start plate swap - ${PAY.gig} dollars`,
          act: () => this.startRun() });
      }
      if (this.run) for (let i = 0; i < 3; i++) {
        const s = this.slots[i]; if (!s.car || s.swapped) continue;
        if ((p.x - s.car.position.x) ** 2 + (p.z - s.car.position.z) ** 2 > 20) continue;
        interact.offer({ id: 'plate-swap-' + i, x: s.car.position.x, y: 1, z: s.car.position.z, r: 3.5, priority: 4, vehicleOk: true,
          label: 'Swap plate - shed heat', act: () => this.doSwap(i) });
      }
    }
    // highlight nearest unswapped car while running
    if (this.run) {
      let best = -1, bd = 25;
      for (let i = 0; i < 3; i++) { const s = this.slots[i]; if (!s.car || s.swapped) continue; const dd = (p.x - s.car.position.x) ** 2 + (p.z - s.car.position.z) ** 2; if (dd < bd) { bd = dd; best = i; } }
      if (best >= 0) { const c = this.slots[best].car!; this.ring.set(c.position.x, 0.06, c.position.z, 3, 0); this.ring.setVisible(true); }
      else this.ring.setVisible(false);
    } else this.ring.setVisible(false);

    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.ownerTick1Hz(); }
    if (this.fleet) for (const s of this.slots) this.stepOwner(s, d);
    if (this.run) this.setHud(`PLATE ${this.swaps}/3 - ${Math.max(0, Math.ceil(this.runLeft))} s left`);
    else if (nearStall && this.fleet) this.setHud('PLATE SWAP - 13:00-21:00, 3 swaps shed heat');
    else if (!this.run) this.setHud('');
  }

  debug() {
    return { active: this.run || this.fleet, visible: this.group.visible, run: this.run, fleet: this.fleet, swaps: this.swaps, currentPlate: this.currentPlate, runLeft: Math.ceil(this.runLeft), open: this.isOpen(), cars: this.slots.filter((s) => !!s.car).length, owners: this.slots.filter((s) => !!s.owner).length };
  }

  dispose() {
    this.disposed = true;
    this.dropFleet();
    this.ring.remove(); this.lamps.dispose();
    for (const m of this.plateMats) m.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).plateSwapGetaway;
  }
}
