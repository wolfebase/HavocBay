/**
 * S4105 Palm Flats kerb film flash - the flood is the pose.
 * Pavement west of street x = 492 at (480, 48), ground y 0. At rest only a
 * FLASH neon and one ring of at most 3 m. While a shoot is live a flood
 * front, pose rail, flood lamp, star, crew member and a parked kerb car
 * appear on the pavement; the lanes stay free. The star only poses while
 * the flood peaks, so the player taps the one offer on the peak. A dark
 * pose costs 10 s; 6 clean poses pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 480, CZ = 48;
const NEAR = 300;
const CYCLE = 4, PEAK_START = 1.6, PEAK_END = 2.5; // flood cycle (s): peak window
const NEED = 6, PENALTY_S = 10, JOIN_R = 7;
const AUTO_FIRST = 45, AUTO_EVERY = 360; // 6 real minutes

export class PalmFilmFlashKerb implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private active = false;
  private disposed = false;
  private star: CharacterModel | null = null;
  private crew: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private lampMat = mats.unique({ color: 0x1a2a30, emissive: 0x2fd8ff, emissiveIntensity: 0.3, roughness: 0.4 });
  private lampMesh: THREE.Mesh | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private farHidden = false;
  private ringShown = true;
  private ringScale = 2.8;
  private tickAcc = 0;
  private elapsed = 0;
  private peak = false;
  private left = 0;
  private poses = 0;
  private joined = false;
  private penaltyT = 0;
  private nextAuto = 0;
  private lastLamp = -1;
  private onDeath = () => { if (!this.disposed) this.stop(); };

  constructor(private game: Game) {
    (game as any).palmFilmFlashKerb = this;
    this.nextAuto = game.time + AUTO_FIRST;
    this.group.name = 'palm-film-flash-kerb';
    this.runGroup.name = 'palm-film-flash-kerb-live';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildCrew();
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 5.6, rotY: 0, text: 'FLASH', color: 0xff6b5e });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.8, color: 0xff6b5e, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', this.onDeath);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, peak: this.peak, poses: this.poses, need: NEED, left: Math.ceil(this.left), hoursOpen: this.hoursOpen() };
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 16 && h < 22; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setRing(shown: boolean) {
    if (shown === this.ringShown) return;
    this.ringShown = shown; this.ring.setVisible(shown);
  }

  private setRingScale(s: number) {
    if (Math.abs(s - this.ringScale) < 0.01) return;
    this.ringScale = s; this.ring.set(CX, 0.05, CZ, s);
  }

  /** One flood front + one pose rail, merged into a single vertex-coloured mesh. */
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const P = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rz = 0) => {
      if (rz) g.rotateZ(rz);
      g.translate(x, y, z);
      const t = g.toNonIndexed();
      const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      t.setAttribute('color', new THREE.BufferAttribute(a, 3));
      parts.push(t);
    };
    // Flood front: light-board frame on the west edge, facing the kerb (+x).
    const fx = CX - 4.6;
    P(new THREE.BoxGeometry(0.5, 3.4, 6.4), 0x2a2a30, fx, 1.7, CZ);
    P(new THREE.BoxGeometry(0.18, 2.6, 5.4), 0x3d3d46, fx + 0.32, 1.7, CZ);
    P(new THREE.BoxGeometry(0.12, 0.12, 5.4), 0xff6b5e, fx + 0.42, 3.05, CZ);
    P(new THREE.BoxGeometry(0.12, 0.12, 5.4), 0x2fd8ff, fx + 0.42, 0.35, CZ);
    for (let i = 0; i < 3; i++) {
      P(new THREE.CylinderGeometry(0.3, 0.3, 0.1, 14), 0x15151a, fx + 0.44, 2.2, CZ - 1.8 + i * 1.8, Math.PI / 2);
      P(new THREE.CylinderGeometry(0.34, 0.34, 0.06, 14), 0x2fd8ff, fx + 0.5, 2.2, CZ - 1.8 + i * 1.8, Math.PI / 2);
    }
    // Sand foot pads under the front.
    P(new THREE.BoxGeometry(1.1, 0.12, 1.6), 0xd9b48a, fx - 0.2, 0.06, CZ - 2.2);
    P(new THREE.BoxGeometry(1.1, 0.12, 1.6), 0xd9b48a, fx - 0.2, 0.06, CZ + 2.2);
    // Pose rail: low coral bar along z in front of the star.
    P(new THREE.BoxGeometry(0.18, 0.9, 9.4), 0xff6b5e, CX + 0.8, 0.45, CZ);
    P(new THREE.BoxGeometry(0.5, 0.12, 9.4), 0xd9b48a, CX + 0.8, 0.06, CZ);
    P(new THREE.BoxGeometry(0.18, 0.9, 0.18), 0x2fd8ff, CX + 0.8, 0.45, CZ - 4.5);
    P(new THREE.BoxGeometry(0.18, 0.9, 0.18), 0x2fd8ff, CX + 0.8, 0.45, CZ + 4.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    // Flood lamp: one plane, one unique emissive material (animated at peak).
    const lampGeo = new THREE.PlaneGeometry(4.6, 2.2);
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX - 4.2, 2.2, CZ);
    this.lampMesh.rotation.y = Math.PI / 2;
    this.lampMesh.castShadow = false;
    this.runGroup.add(this.lampMesh);
    props.add(this.runGroup, 'stage', { x: CX - 2.2, z: CZ + 6.8, rotY: 0, text: 'FLASH', color: 0xff6b5e });
    props.add(this.runGroup, 'lamp', { x: CX + 1.5, z: CZ - 6.2, color: 0xffd23f });
    props.add(this.runGroup, 'floodlight', { x: CX - 4.6, z: CZ - 6.4, rotY: Math.PI / 2, color: 0x2fd8ff });
  }

  private makePed(model: string, kind: LookKind, female: boolean, seed: number, x: number, z: number, yaw: number): CharacterModel | null {
    try {
      const m = new CharacterModel(MODELS[model]);
      m.applyLook(randomLook(kind, female, () => seed));
      m.object.position.set(x, 0, z);
      m.object.rotation.y = yaw;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip loading */ } }).catch(() => {});
      this.runGroup.add(m.object);
      return m;
    } catch { return null; }
  }

  private buildCrew() {
    this.star = this.makePed('woman', 'beach', true, 0.41, CX, CZ, -Math.PI / 2);
    this.crew = this.makePed('man', 'worker', false, 0.67, CX - 1.6, CZ - 3.4, Math.PI / 2);
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.left = 60 + Math.random() * 30;
    this.poses = 0; this.joined = false; this.penaltyT = 0;
    this.elapsed = 0; this.tickAcc = 0; this.peak = false;
    this.runGroup.visible = true;
    this.setRing(true); this.setRingScale(2.8);
    this.setLamp(0.3);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-film-flash-kerb', text: 'Kerb film flash - pose on the flood peak' });
    this.game.hud.toast('FILM FLASH!', `Pose only while the flood peaks - ${NEED} pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endShoot(false); }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      // Kerb bay 6.5 m west of the street centre, parked along z; other lane stays free.
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(CX + 5.5, 0.9, CZ + 8), Math.PI / 2, 0xff6b5e);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { this.car = null; }
  }

  private dropCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
  }

  private endShoot(paid: boolean) {
    if (!this.active) return;
    this.active = false; this.peak = false; this.penaltyT = 0; this.joined = false; this.poses = 0;
    this.runGroup.visible = false;
    this.setRing(true); this.setRingScale(2.8);
    this.setLamp(0.3);
    this.dropCar();
    for (const m of [this.star, this.crew]) if (m) { try { m.dance(0); } catch { /* gone */ } }
    this.setHud('');
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.bus.emit('mission', { kind: paid ? 'pass' : 'fail', id: 'palm-film-flash-kerb', text: paid ? '6 clean poses banked' : 'Shoot over' });
  }

  private setLamp(v: number) {
    if (Math.abs(v - this.lastLamp) < 0.02) return;
    this.lastLamp = v;
    this.lampMat.emissiveIntensity = v;
  }

  /** The one offer: join, then every tap is a pose attempt. */
  private pose() {
    if (!this.active || this.game.dead || this.game.player.vehicle || this.penaltyT > 0) return;
    if (!this.joined) {
      this.joined = true;
      this.game.hud.toast('ON THE KERB', `Pose only while the flood peaks - ${NEED} pay ${PAY.job} dollars`);
    }
    if (this.peak) {
      this.poses++;
      this.game.hud.toast('FLOOD PEAK!', `${this.poses}/${NEED} clean poses`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
      if (this.poses >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm film flash six peak poses' });
        this.game.hud.toast('PRINTS READY', `+${PAY.job} dollars - ${NEED} peak poses banked`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        this.endShoot(true);
      }
    } else {
      this.penaltyT = PENALTY_S;
      this.game.hud.toast('DARK POSE', `The flood was not peaking - ${PENALTY_S} s off the kerb`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* optional */ }
    }
  }

  private setPeak(on: boolean) {
    if (on === this.peak) return;
    this.peak = on;
    this.setRingScale(on ? 3.0 : 2.8);
    this.ring.setColor(on ? 0x2fd8ff : 0xff6b5e);
    if (this.star) { try { on ? this.star.dance(2, 120) : this.star.dance(0); } catch { /* loading */ } }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (!this.active && this.hoursOpen() && this.game.time >= this.nextAuto) this.start();
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (camD2 > NEAR * NEAR) {
      if (!this.farHidden) { this.farHidden = true; this.group.visible = false; }
      return;
    }
    if (this.farHidden) { this.farHidden = false; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if (!this.active) { this.setHud(''); return; }

    this.left -= d;
    if (this.left <= 0) { this.endShoot(false); return; }
    if (this.penaltyT > 0) this.penaltyT -= d;
    this.game.frameBlips.push(this.blip);

    // Flood phase at 10 Hz only while live; peak window drives star + lamp.
    this.tickAcc += d;
    while (this.tickAcc >= 0.1) {
      this.tickAcc -= 0.1;
      this.elapsed += 0.1;
      const phase = this.elapsed % CYCLE;
      this.setPeak(phase >= PEAK_START && phase < PEAK_END);
      const ramp = phase < PEAK_START ? phase / PEAK_START : phase >= PEAK_END ? Math.max(0, 1 - (phase - PEAK_END) / (CYCLE - PEAK_END)) : 1;
      this.setLamp(0.3 + ramp * 3.2);
    }
    if (camD2 < 120 * 120) {
      if (this.star) { try { this.star.update(d); } catch { /* loading */ } }
      if (this.crew) { try { this.crew.update(d); } catch { /* loading */ } }
    }
    const near = Math.hypot(p.x - CX, p.z - CZ) < JOIN_R;
    if (this.penaltyT > 0) this.setHud(`DARK POSE - ${Math.ceil(this.penaltyT)} s off the kerb`);
    else if (near) this.setHud(this.peak ? `POSE NOW! ${this.poses}/${NEED} - the flood is peaking` : `KERB FLASH ${this.poses}/${NEED} - wait for the peak`);
    else this.setHud('');
    if (near && !this.game.player.vehicle && this.penaltyT <= 0) {
      (this.game as any).interact?.offer({
        id: 'palm-film-flash-pose', x: CX, y: 1, z: CZ, r: JOIN_R, priority: 8,
        label: this.peak ? `POSE! ${this.poses}/${NEED}` : `Pose on the peak - ${this.poses}/${NEED}`,
        act: () => this.pose(),
      });
    }
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.dropCar();
    for (const m of [this.star, this.crew]) if (m) this.runGroup.remove(m.object);
    this.star = null; this.crew = null;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).palmFilmFlashKerb;
  }
}
