import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// Sunset Shore west: a busker on the pavement west of street x = -328.
// The fun is greed: the hat only fills while the song peaks, so you take
// the peak and leave - stay past it and the crowd drifts, a late take
// costs 10 seconds. Six peak takes bank the song.
const CX = -340, CZ = 300;
const NEAR = 300, SONG_S = 120, NEED = 6;
const BUILD = 5, PEAK = 4, CYCLE = BUILD + PEAK; // first peak 2 s after the song starts
const HAT_X = -339.8, HAT_Z = 300;
const POLEx = -339, POLE_Z = 303.5;

export class SunsetWestHatBusker implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private setGroup = new THREE.Group(); // song-only dressing: hidden at rest
  private ring: InstHandle;
  private busker: CharacterModel;
  private hatGroup = new THREE.Group();
  private peakMat = mats.unique({ color: 0xd94f35, roughness: 0.55, emissive: 0x2fd8e8, emissiveIntensity: 0.25 });
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8e8', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private takes = 0;
  private timeLeft = 0;
  private cycleT = 0;
  private peak = false;
  private lastPeakShown = false;
  private hatAngle = 0;
  private clip: string | null = null;
  private cars: Vehicle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).sunsetWestHatBusker = this;
    this.group.name = 'sunset-west-hat-busker';
    this.setGroup.name = 'sunset-west-hat-song-set';
    this.group.add(this.setGroup);
    game.gfx.scene.add(this.group);
    // Rest dressing: one turquoise BUSKER neon on the pavement edge + one ring.
    props.add(this.group, 'neon', { x: -338.6, y: 3.2, z: CZ, rotY: Math.PI / 2, text: 'BUSKER', color: 0x2fd8e8 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.8, color: 0x2fd8e8, owner: this.group });
    this.buildFront();
    this.buildHat();
    this.buildPeakLamp();
    props.add(this.setGroup, 'lamp', { x: -341, z: 303, color: 0xffb347 });
    props.add(this.setGroup, 'floodlight', { x: -341, z: 296.5, color: 0xffb347 });
    props.add(this.setGroup, 'stall', { x: -341.5, z: 296, rotY: Math.PI / 2, text: 'HAT TIPS', color: 0xffb347 });
    props.add(this.setGroup, 'cones', { x: -338.8, z: 305, rotY: Math.PI / 2, color: 0xffb347 });
    props.add(this.setGroup, 'barrier', { x: -338.8, z: 295, rotY: Math.PI / 2, color: 0x2fd8e8 });
    this.setGroup.visible = false;
    this.busker = this.makePed();
    this.spawnKerbCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private makePed(): CharacterModel {
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('beach', false, () => 0.37)); } catch { /* default look */ }
    m.object.position.set(-341.6, 0, CZ);
    m.object.rotation.y = Math.PI / 2; // face the street, east
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private spawnKerbCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-334.5, 0.9, 296), 0, 0x2fd8e8);
      v.input.handbrake = true;
      this.cars.push(v);
    } catch { /* kerb car is dressing only */ }
  }

  private paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    const col = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { c[i * 3] = col.r; c[i * 3 + 1] = col.g; c[i * 3 + 2] = col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    return g;
  }

  // Coral busker front: low platform, coral face and turquoise trim facing the street.
  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const platform = this.paint(new THREE.BoxGeometry(1.3, 0.35, 7), 0xb03a2e); platform.translate(-341.2, 0.18, CZ); parts.push(platform);
    const face = this.paint(new THREE.BoxGeometry(0.3, 1.15, 6.1), 0xff6a5a); face.translate(-340.45, 0.58, CZ); parts.push(face);
    const trim = this.paint(new THREE.BoxGeometry(0.4, 0.18, 6.3), 0x2fd8e8); trim.translate(-340.45, 1.24, CZ); parts.push(trim);
    const postA = this.paint(new THREE.BoxGeometry(0.35, 1.7, 0.35), 0x8a2f24); postA.translate(-341.1, 0.85, CZ - 3.1); parts.push(postA);
    const postB = postA.clone(); postB.translate(0, 0, 6.2); parts.push(postB);
    const step = this.paint(new THREE.BoxGeometry(1, 0.12, 2.2), 0xd94f35); step.translate(-339.9, 0.06, CZ); parts.push(step);
    const pole = this.paint(new THREE.CylinderGeometry(0.06, 0.06, 2.3, 8), 0x555a60); pole.translate(POLEx, 1.15, POLE_Z); parts.push(pole);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildHat() {
    const brim = new THREE.CylinderGeometry(0.44, 0.44, 0.05, 20); brim.translate(0, 0.03, 0);
    const crown = new THREE.CylinderGeometry(0.2, 0.24, 0.2, 16); crown.translate(0, 0.15, 0);
    const band = new THREE.CylinderGeometry(0.25, 0.25, 0.07, 16); band.translate(0, 0.08, 0);
    const parts = [brim, crown, band];
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.peakMat); // same material as the peak lamp head
    mesh.castShadow = false;
    this.hatGroup.name = 'sunset-west-hat';
    this.hatGroup.position.set(HAT_X, 0.04, HAT_Z);
    this.hatGroup.add(mesh);
    this.group.add(this.hatGroup);
  }

  private buildPeakLamp() {
    const geo = new THREE.SphereGeometry(0.22, 12, 10);
    this.myGeos.push(geo);
    const head = new THREE.Mesh(geo, this.peakMat);
    head.castShadow = false;
    head.position.set(POLEx, 2.42, POLE_Z);
    this.group.add(head);
  }

  start() {
    if (this.disposed || this.live) return;
    if (!charge(this.game, PAY.petty, 'busker song')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the song`);
      return;
    }
    this.live = true;
    this.takes = 0;
    this.timeLeft = SONG_S;
    this.cycleT = CYCLE - 2; // peak burns 2 s in, then every 9 s
    this.setGroup.visible = true;
    this.setClip('dance');
    this.game.hud.toast('SONG STARTED!', `Take the hat on the peak - ${NEED} peaks pays ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-west-hat', text: 'Take the hat on the peak' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.peak = false;
    this.lastPeakShown = false;
    this.setGroup.visible = false;
    this.peakMat.emissive.setHex(0x2fd8e8);
    this.peakMat.emissiveIntensity = 0.25;
    this.ring.setColor(0x2fd8e8);
    this.setClip('idle');
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private setClip(k: string) {
    if (this.clip === k) return;
    this.clip = k;
    try { this.busker.play(k as never, 0.15); } catch { /* clip optional */ }
  }

  private crowdNear(): number {
    const peds: { position?: THREE.Vector3 }[] = (this.game as any).pedestrians?.peds ?? [];
    let n = 0;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i].position;
      if (p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) n++;
    }
    return n;
  }

  private takeHat() {
    if (this.disposed || !this.live) return;
    if (this.peak) {
      this.takes++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'peak hat take' });
      this.game.hud.toast('PEAK TAKE!', `+${PAY.petty} dollars - ${this.takes}/${NEED} - crowd ${this.crowdNear()}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.takes >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'hat busker song banked' });
        this.game.hud.toast('SONG BANKED!', `${NEED} peak takes - +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-west-hat' });
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('PAST THE PEAK', 'The crowd drifts -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-west-hat' }); this.stop(); }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const atSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (this.live) {
      this.game.frameBlips.push(this.blip);
      this.timeLeft -= d;
      this.cycleT += d;
      if (this.cycleT >= CYCLE) this.cycleT -= CYCLE;
      this.peak = this.cycleT < PEAK;
      if (this.peak !== this.lastPeakShown) {
        this.lastPeakShown = this.peak;
        this.ring.setColor(this.peak ? 0xffd23f : 0x2fd8e8);
        if (this.peak) this.game.hud.toast('PEAK!', 'Take the hat now');
      }
      if (this.peak) {
        this.peakMat.emissive.setHex(0xffd23f);
        this.peakMat.emissiveIntensity = 1.6 + Math.sin(this.game.time * 9) * 0.5;
        this.hatAngle += d * 14;
        this.setClip('dance');
      } else {
        this.peakMat.emissive.setHex(0x2fd8e8);
        this.peakMat.emissiveIntensity = 0.25 + (BUILD - this.cycleT > 0 ? 0.35 * (1 - (this.cycleT - PEAK) / BUILD) : 0.25);
        this.hatAngle += d * 2;
        this.setClip('idle');
      }
      this.hatGroup.rotation.y = this.hatAngle;
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-west-hat' }); this.stop(); return; }
      this.setHud(`BUSKER ${this.takes}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.peak ? 'PEAK: TAKE NOW' : 'wait for the peak'}`);
      if (!this.game.player.vehicle && !this.game.dead && atSpot) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-hat-peak', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: 1,
          label: this.peak ? `Take the hat on the peak - hold, +${PAY.petty} dollars (${this.takes}/${NEED})` : `Take past the peak - costs 10 seconds (${this.takes}/${NEED})`,
          act: () => this.takeHat(),
        });
      }
    } else {
      this.setHud(atSpot ? `BUSKER - start a song, ${PAY.petty} dollars, take the hat on the peak` : '');
      if (!this.game.player.vehicle && !this.game.dead && atSpot) {
        (this.game as any).interact?.offer({
          id: 'sunset-west-hat-song', x: CX, y: 1, z: CZ, r: 6, priority: 6,
          label: `Start the song - ${PAY.petty} dollars, ${NEED} peaks pays ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
    }
    this.busker.update(d);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live, visible: this.group.visible, peak: this.peak, takes: this.takes, need: NEED, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.peakMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sunsetWestHatBusker;
  }
}
