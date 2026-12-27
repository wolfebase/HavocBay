import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Sunset Shore east: a street photographer works the pavement east of street x = 328.
// The fun is: the flash is the pose - a pose only counts while the camera flash is
// charging, so you pose on the charge, not on the shutter. A dark pose costs 10 s.
const CX = 340, CZ = 340;
const PHOTO_X = 337.5, PHOTO_Z = 340;
const POSERS: readonly [number, number][] = [[343.5, 337.5], [344, 340], [343.5, 342.5]];
const CHARGE = 3.2, FLASH = 0.3, DARK = 2.2, CYCLE = CHARGE + FLASH + DARK;
const NEED = 6, AUTO_S = 300, NEAR = 300;

export class SunsetEastFlashPosers implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private photo: CharacterModel;
  private posers: CharacterModel[] = [];
  private camera!: THREE.Group;
  private bulbMat: THREE.MeshStandardMaterial;
  private bulb!: THREE.Mesh;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private joined = false;
  private charged = 0;
  private timeLeft = 0;
  private cycleT = 0;
  private charging = false;
  private flash = false;
  private checkAcc = 0;
  private autoT = AUTO_S;
  private poseClip: string | null = null;
  private photoClip: string | null = null;

  constructor(private game: Game) {
    (game as any).sunsetEastFlashPosers = this;
    this.group.name = 'sunset-east-flash-posers';
    game.gfx.scene.add(this.group);
    // At rest: only the FLASH sign and the ring (scale 2.5 m). Photographer,
    // posers and camera are run parts: hidden until a shoot is live.
    props.add(this.group, 'neon', { x: 342, y: 3.4, z: 338, rotY: -Math.PI / 2, text: 'FLASH', color: 0x2fd8ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x2fd8ff, owner: this.group });
    this.buildCamera();
    this.photo = this.makePed(MODELS.man, PHOTO_X, PHOTO_Z, Math.PI / 2, 'beach', false, 0.11);
    POSERS.forEach(([x, z], i) => this.posers.push(this.makePed(i % 2 ? MODELS.woman : MODELS.man, x, z, -Math.PI / 2, i % 2 ? 'casual' : 'beach', i % 2 === 1, 0.23 + i * 0.17)));
    this.bulbMat = mats.unique({ color: 0x111111, emissive: 0xffffff, emissiveIntensity: 0.1, roughness: 0.4 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private makePed(def: (typeof MODELS)[string], x: number, z: number, yaw: number, kind: string, female: boolean, seed: number): CharacterModel {
    const m = new CharacterModel(def);
    try { m.applyLook(randomLook(kind as never, female, () => seed)); } catch { /* default look */ }
    m.object.position.set(x, 0, z);
    m.object.rotation.y = yaw;
    m.object.visible = false; // run part only
    m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    return m;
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

  private buildCamera() {
    const body = this.paint(new THREE.BoxGeometry(0.42, 0.28, 0.18), 0x22262e); body.translate(0, 0, 0);
    const top = this.paint(new THREE.BoxGeometry(0.24, 0.08, 0.14), 0xff6b5e); top.translate(-0.04, 0.18, 0);
    const lens = this.paint(new THREE.CylinderGeometry(0.075, 0.09, 0.16, 12), 0x111418); lens.rotateX(Math.PI / 2); lens.translate(0, -0.01, 0.15);
    const ringG = this.paint(new THREE.CylinderGeometry(0.082, 0.082, 0.03, 12), 0x2fd8ff); ringG.rotateX(Math.PI / 2); ringG.translate(0, -0.01, 0.22);
    const grip = this.paint(new THREE.BoxGeometry(0.1, 0.2, 0.12), 0xe8c48a); grip.translate(0.19, -0.06, 0);
    const view = this.paint(new THREE.BoxGeometry(0.1, 0.07, 0.06), 0x111418); view.translate(-0.08, 0.12, 0);
    const parts = [body, top, lens, ringG, grip, view];
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.5 }));
    mesh.castShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.camera = new THREE.Group();
    this.camera.name = 'sunset-east-camera';
    this.camera.position.set(PHOTO_X + 0.45, 1.35, PHOTO_Z);
    this.camera.rotation.y = Math.PI / 2;
    this.camera.add(mesh);
    this.bulb = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), this.bulbMat);
    this.bulb.position.set(0, 0.24, 0.06);
    this.bulb.matrixAutoUpdate = false;
    this.bulb.updateMatrix();
    this.camera.add(this.bulb);
    this.camera.visible = false; // run part only
    this.group.add(this.camera);
  }

  start() {
    if (this.disposed || this.live) return;
    this.live = true;
    this.joined = false;
    this.charged = 0;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.cycleT = 0;
    this.checkAcc = 0;
    this.charging = true;
    this.flash = false;
    this.camera.visible = true;
    this.photo.object.visible = true;
    for (const p of this.posers) p.object.visible = true;
    this.setPhotoClip('aim');
    this.game.hud.toast('FLASH SHOOT!', `Pose on the charge - ${NEED} shots pays ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'sunset-east-flash', text: 'Pose on the flash charge' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.joined = false;
    this.charging = false;
    this.flash = false;
    this.autoT = AUTO_S;
    this.setPhotoClip('idle');
    this.setPoseClip('idle');
    this.bulbMat.emissiveIntensity = 0.1;
    this.camera.visible = false;
    this.photo.object.visible = false;
    for (const p of this.posers) p.object.visible = false;
    this.ring.setColor(0x2fd8ff);
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  private setPhotoClip(k: string) {
    if (this.photoClip === k) return;
    this.photoClip = k;
    try { this.photo.play(k as never, 0.15); } catch { /* clip optional */ }
  }

  private setPoseClip(k: string) {
    if (this.poseClip === k) return;
    this.poseClip = k;
    for (const p of this.posers) { try { p.play(k as never, 0.15); } catch { /* clip optional */ } }
  }

  private tryPose() {
    if (this.disposed || !this.live) return;
    this.joined = true;
    if (this.charging) {
      this.charged++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'flash pose' });
      this.game.hud.toast('CHARGED POSE!', `+${PAY.petty} dollars - ${this.charged}/${NEED}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.charged >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'flash shoot banked' });
        this.game.hud.toast('SHOOT BANKED!', `${NEED} charged poses - +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'sunset-east-flash' });
        this.stop();
      }
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('DARK POSE', 'Too slow - the flash is dark, -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-east-flash' }); this.stop(); }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    if (!this.live) {
      this.autoT -= d;
      if (this.autoT <= 0) this.start();
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.live) this.game.frameBlips.push(this.blip);
    // 10 Hz flash check only while live: phase is sampled here, offers read `charging`.
    if (this.live) {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        this.cycleT = (this.cycleT + 0.1) % CYCLE;
        this.charging = this.cycleT < CHARGE;
        this.flash = this.cycleT >= CHARGE && this.cycleT < CHARGE + FLASH;
        if (this.charging) this.bulbMat.emissiveIntensity = 0.4 + 2.4 * (this.cycleT / CHARGE);
        else if (this.flash) this.bulbMat.emissiveIntensity = 14;
        else this.bulbMat.emissiveIntensity = 0.1;
        this.ring.setColor(this.flash ? 0xffffff : this.charging ? 0xff6b5e : 0x2fd8ff);
        this.setPoseClip(this.charging || this.flash ? 'dance' : 'idle');
      }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'sunset-east-flash' }); this.stop(); return; }
      this.setHud(`FLASH SHOOT ${this.charged}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${this.charging ? 'POSE NOW' : this.flash ? 'FLASH!' : 'wait for charge'}`);
    } else {
      this.setHud('');
    }
    if (this.live) {
      this.photo.update(d);
      for (const p of this.posers) p.update(d);
    }
    const p = this.game.player.position;
    if (this.live && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'sunset-east-flash-pose', x: CX, y: 1, z: CZ, r: 6, priority: 6, hold: 1,
        label: this.charging ? `Pose on the charge - hold, +${PAY.petty} dollars (${this.charged}/${NEED})` : `Pose - dark, costs 10 seconds (${this.charged}/${NEED})`,
        act: () => this.tryPose(),
      });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.live, visible: this.group.visible, charged: this.charged, need: NEED, charging: this.charging, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), joined: this.joined };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.stop();
    this.ring.remove();
    this.bulbMat.dispose();
    this.camera?.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).sunsetEastFlashPosers;
  }
}
