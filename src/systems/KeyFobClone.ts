import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -235, CZ = 195;             // sidewalk block: 11 m off the x=-246 and z=164 road lines
const STALL_X = -235, STALL_Z = 195;
const PARK_Z = 191.75;                 // parking row on the block, 20 m south of the z=164 road
const CAR_X = [-280, -232, -200];
const KINDS = ['sedan', 'muscle', 'hatchback'];
const COLORS = [0x2a6fd8, 0xc2262c, 0x3fae5a];
const OPEN_H = 12, CLOSE_H = 20;
const CLONE_TIME = 3, VIEW = 13, HALF = 0.55, NEAR = 300;

const _eye = new THREE.Vector3(), _you = new THREE.Vector3(), _m = new THREE.Matrix4();

interface Slot {
  car: Vehicle | null; owner: CharacterModel | null;
  x: number; z: number; yaw: number; tx: number; tz: number; pause: number;
  cloned: boolean; alert: number; lockout: number; state: 'patrol' | 'toCar' | 'hold';
}

export class KeyFobClone implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private slots: Slot[] = [];
  private ring: InstHandle;
  private crates: InstBatch;
  private fobMat = mats.unique({ color: 0x111418, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.4 });
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private run = false;
  private cloning = -1; private cloneT = 0; private cloneX = 0; private cloneZ = 0;
  private seeAcc = 0; private banked = false;
  private fleet = false; private forced = false;

  constructor(private game: Game) {
    (game as any).keyFobClone = this;
    this.group.name = 'key-fob-clone';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI, text: 'FOB CLONE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: STALL_Z - 1.2, rotY: Math.PI, text: 'FOB', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 5, z: STALL_Z + 1, color: 0xffd98a });
    props.add(this.group, 'crates', { x: STALL_X + 2, z: STALL_Z + 3, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: STALL_X + 4.5, z: STALL_Z - 0.5, rotY: -0.2 });
    this.crates = inst.batch('box', 4, { owner: this.group, color: 0x8a6a40 });
    const offs: [number, number, number, number, number][] = [
      [0.0, 0.35, 1.8, 0.7, 0.7], [1.2, 0.35, 1.8, 0.7, 0.7], [0.6, 1.05, 1.8, 0.65, 0.65], [3.3, 0.3, 1.9, 0.6, 0.6],
    ];
    for (let i = 0; i < 4; i++) { _m.makeTranslation(STALL_X + offs[i][0], offs[i][1], STALL_Z + offs[i][2]); this.crates.setMatrixAt(i, _m); }
    const fob = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.08, 0.55), this.fobMat);
    fob.position.set(STALL_X, 1.15, STALL_Z + 0.4); fob.rotation.y = 0.4; fob.castShadow = false;
    this.group.add(fob);
    this.ring = inst.add('ring', { x: CAR_X[0], y: 0.06, z: PARK_Z, scale: 3, color: 0x35e0ff, owner: this.group, visible: false });
    for (let i = 0; i < 3; i++) this.slots.push({ car: null, owner: null, x: CAR_X[i] - 6, z: 196.5, yaw: Math.PI / 2, tx: CAR_X[i] + 6, tz: 196.5, pause: 0, cloned: false, alert: 0, lockout: 0, state: 'patrol' });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.run; }

  private isOpen() { const h = this.game.gfx.timeOfDay; return this.forced || (h >= OPEN_H && h < CLOSE_H); }

  private spawnFleet() {
    if (this.fleet) return;
    this.fleet = true; this.banked = false;
    for (let i = 0; i < 3; i++) {
      const s = this.slots[i];
      try {
        const v = this.game.spawnVehicle(KINDS[i], new THREE.Vector3(CAR_X[i], 0.9, PARK_Z), Math.PI / 2, COLORS[i]);
        if (v) { v.input.handbrake = true; s.car = v; }
      } catch { /* spawnVehicle unavailable: owner patrols stay, no car to clone */ }
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13)); } catch { /* default look */ }
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      m.object.position.set(s.x, 0, s.z); m.object.rotation.y = s.yaw;
      this.group.add(m.object); s.owner = m;
    }
  }

  private dropFleet() {
    if (!this.fleet) return;
    this.fleet = false; this.run = false; this.cloning = -1;
    for (const s of this.slots) {
      if (s.car && !s.car.destroyed && this.game.player.vehicle !== s.car) { try { this.game.removeVehicle(s.car); } catch { /* already gone */ } }
      if (s.owner) { s.owner.object.parent?.remove(s.owner.object); }
      s.car = null; s.owner = null; s.cloned = false; s.lockout = 0; s.state = 'patrol';
      s.x = s.tx = CAR_X[this.slots.indexOf(s)] - 6; s.z = s.tz = 196.5;
    }
    this.setHud('');
  }

  start() { this.forced = true; this.spawnFleet(); this.startRun(); }

  stop() {
    this.run = false; this.cloning = -1; this.setHud('');
    if (!this.isOpen()) { this.forced = false; this.dropFleet(); }
  }

  private startRun() {
    if (!this.fleet) return;
    this.run = true;
    this.game.hud.toast('FOB CLONE', 'Clone 3 fobs unseen - stay in the blind spot');
    this.game.bus.emit('mission', { kind: 'start', id: 'key-fob-clone', text: 'Clone 3 fobs unseen' });
    this.setHud('FOB 0/3 - stay in the blind spot');
  }

  private beginClone(i: number) {
    const s = this.slots[i];
    if (!this.run || !s.car || s.cloned || s.lockout > 0 || this.cloning >= 0 || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - s.car.position.x) ** 2 + (p.z - s.car.position.z) ** 2 > 20) return;
    this.cloning = i; this.cloneT = 0; this.cloneX = p.x; this.cloneZ = p.z;
    this.ring.set(s.car.position.x, 0.06, s.car.position.z, 3, 0); this.ring.setColor(0x35e0ff); this.ring.setVisible(true);
  }

  private spotted(i: number) {
    const s = this.slots[i];
    this.cloning = -1; this.ring.setVisible(false);
    s.state = 'toCar'; s.lockout = 10; s.alert = 1;
    try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
    this.game.hud.toast('SPOTTED!', 'He is walking to his car - 10 s lockout, +15 heat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 });
    this.setHud(`SPOTTED - ${this.countCloned()}/3 cloned`);
  }

  private countCloned() { let n = 0; for (const s of this.slots) if (s.cloned) n++; return n; }

  private finishClone(i: number) {
    const s = this.slots[i]; s.cloned = true; this.cloning = -1;
    this.ring.setColor(0x3cdc5a); this.ring.setVisible(false);
    this.game.hud.toast('FOB CLONED', `${this.countCloned()}/3 - he never saw you`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 });
    this.setHud(this.countCloned() >= 3 ? '3/3 CLONED - drive off in a cloned car' : `FOB ${this.countCloned()}/3 - stay in the blind spot`);
  }

  private bank() {
    this.banked = true; this.run = false; this.cloning = -1; this.ring.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'fob clone gig' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'key-fob-clone' });
    this.game.hud.toast('GIG BANKED', `+${PAY.gig} dollars - three fobs, zero seen`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.7 });
    this.setHud('');
    if (!this.isOpen()) this.dropFleet();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private seesPlayer(s: Slot): boolean {
    if (!s.owner || this.game.dead || this.game.player.vehicle) return false;
    const p = this.game.player.position;
    const dx = p.x - s.x, dz = p.z - s.z, dist = Math.hypot(dx, dz);
    if (dist > VIEW) return false;
    const off = Math.atan2(dx, dz) - s.yaw;
    if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= HALF) return false;
    try { return los(this.game, _eye.set(s.x, 1.6, s.z), _you.set(p.x, p.y + 0.6, p.z)); } catch { return true; }
  }

  private stepOwner(s: Slot, d: number) {
    if (!s.owner) return;
    if (s.lockout > 0) s.lockout -= d;
    let speed = 0;
    if (s.state === 'toCar') {
      const dx = s.car ? s.car.position.x : s.x, dz = PARK_Z - 2;
      if (Math.hypot(dx - s.x, dz - s.z) < 0.6) { s.state = 'hold'; s.pause = Math.max(s.pause, 1.5); }
      else { speed = 3.4; s.yaw = Math.atan2(dx - s.x, dz - s.z); s.x += Math.sin(s.yaw) * speed * d; s.z += Math.cos(s.yaw) * speed * d; }
    } else if (s.state === 'hold') {
      s.pause -= d;
      s.yaw += Math.sin(this.game.time * 1.2 + s.x) * 0.6 * d; // look around, then give up
      if (s.pause <= 0 && s.lockout <= 0) { s.state = 'patrol'; s.tx = CAR_X[this.slots.indexOf(s)] + 6; s.tz = 196.5; }
    } else {
      s.pause -= d;
      if (s.pause > 0) s.yaw += Math.sin(this.game.time * 0.9 + s.z) * 0.5 * d;
      else if (Math.hypot(s.tx - s.x, s.tz - s.z) < 0.5) {
        s.pause = 2 + (s.x % 3);
        s.tx = s.tx > s.x ? CAR_X[this.slots.indexOf(s)] - 6 : CAR_X[this.slots.indexOf(s)] + 6;
        s.tz = 196.5;
      } else { speed = 1.6; s.yaw = Math.atan2(s.tx - s.x, s.tz - s.z); s.x += Math.sin(s.yaw) * speed * d; s.z += Math.cos(s.yaw) * speed * d; }
    }
    s.owner.object.position.set(s.x, 0, s.z); s.owner.object.rotation.y = s.yaw;
    try { if (speed > 0.1) s.owner.locomote(speed); else if (s.owner.current !== 'idle') s.owner.play('idle', 0.15); } catch { /* clip optional */ }
    s.owner.update(d);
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
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (onFoot && interact?.offer) {
      if (this.fleet && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 20) {
        interact.offer({ id: 'fob-clone-start', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
          label: this.run ? `Fob run live - ${this.countCloned()}/3 cloned` : `Start fob cloning - ${PAY.gig} dollars`,
          act: () => this.startRun() });
      }
      if (this.run) for (let i = 0; i < 3; i++) {
        const s = this.slots[i]; if (!s.car) continue;
        if ((p.x - s.car.position.x) ** 2 + (p.z - s.car.position.z) ** 2 > 20) continue;
        if (s.cloned) interact.offer({ id: 'fob-clone-drive' + i, x: s.car.position.x, y: 1, z: s.car.position.z, r: 3.5, priority: 4,
          label: 'Drive off - cloned fob', act: () => { try { this.game.player.enter(s.car!); } catch { /* already seated */ } } });
        else if (s.lockout > 0) interact.offer({ id: 'fob-clone-locked' + i, x: s.car.position.x, y: 1, z: s.car.position.z, r: 3.5, priority: 2,
          label: `Owner alerted - ${Math.ceil(s.lockout)} s`, act: () => {} });
        else interact.offer({ id: 'fob-clone-hold' + i, x: s.car.position.x, y: 1, z: s.car.position.z, r: 3.5, priority: 4,
          label: 'Hold fob - clone 3 s', act: () => this.beginClone(i) });
      }
    }

    // cloning progress
    if (this.cloning >= 0) {
      const s = this.slots[this.cloning];
      if (!s.car || this.game.player.vehicle || (p.x - this.cloneX) ** 2 + (p.z - this.cloneZ) ** 2 > 25 || (p.x - s.car.position.x) ** 2 + (p.z - s.car.position.z) ** 2 > 20) {
        this.cloning = -1; this.ring.setVisible(false);
      } else {
        this.cloneT += d;
        this.ring.set(s.car.position.x, 0.06, s.car.position.z, 3 + Math.sin(this.game.time * 6) * 0.3, 0);
        this.setHud(`CLONING ${Math.max(0, CLONE_TIME - this.cloneT).toFixed(1)}s - blind spot only`);
        if (this.cloneT >= CLONE_TIME) this.finishClone(this.cloning);
      }
    }

    // sight checks: 10 Hz, only when the player is near a car
    this.seeAcc -= d;
    if (this.seeAcc <= 0) {
      this.seeAcc = 0.1;
      if (this.run) for (let i = 0; i < 3; i++) {
        const s = this.slots[i];
        if (!s.owner || s.cloned || s.state !== 'patrol') continue;
        if (s.car && Math.hypot(p.x - s.car.position.x, p.z - s.car.position.z) < 16 && this.seesPlayer(s)) { this.spotted(i); break; }
      }
    }

    // bank: all three cloned, then drive one off
    if (this.run && !this.banked && this.countCloned() >= 3) {
      const v = this.game.player.vehicle;
      if (v && v.speedKmh > 5) { for (const s of this.slots) if (s.car === v && s.cloned) { this.bank(); break; } }
    }

    if (this.fleet && !far) for (const s of this.slots) this.stepOwner(s, d);
    if (this.run && this.cloning < 0) this.setHud(`FOB ${this.countCloned()}/3 - stay in the blind spot`);
  }

  debug() {
    return { active: this.run || this.fleet, visible: this.group.visible, cloned: this.countCloned(), cloning: this.cloning, open: this.isOpen(), fleet: this.fleet };
  }

  dispose() {
    this.disposed = true;
    this.dropFleet();
    this.ring.remove(); this.crates.dispose();
    this.fobMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).keyFobClone;
  }
}
