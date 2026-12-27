/**
 * S3746 Crown Heights wedding flash - a photographer tracks your face.
 * On the pavement north of street z = -82 at (-220.5, -94.5), a photographer
 * with a tripod shoots a bride and groom. His camera only frames you while
 * you stand inside his sight cone: he pans toward you slowly and sweeps
 * back to the couple, so you step into the frame and freeze. A hold of 1 s
 * inside the cone pays PAY.petty; a shot from outside costs 10 s. Six
 * framed shots bank PAY.job. Auto-starts every 6 real minutes, 12:00-18:00,
 * lasting 60-90 s. The shoot stays on the pavement; lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -220.5, CZ = -94.5; // photographer, pavement north of street z = -82
const BRIDE_X = -223.4, BRIDE_Z = -91.2, GROOM_X = -217.6, GROOM_Z = -91.2;
const TRIP_X = CX + 1.7, TRIP_Z = CZ - 0.4; // tripod beside the photographer
const NEAR = 300;
const VIEW = 14, HALF = 0.5; // sight cone: length and half-angle, radians
const NEED = 6, MISS_COST = 10, AUTO_EVERY = 360;

export class CrownWeddingFlash implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  static spot = [-220.5, 2, -79, -220.5, 2, -94.5];

  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // peds + tripod: only while a shoot is live
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffe27a', size: 9 };
  private active = false;
  private disposed = false;
  private elapsed = 0;
  private duration = 75;
  private shots = 0;
  private penaltyT = 0;
  private autoAcc = 0;
  private coneAcc = 0;
  private inCone = false;
  private flashT = 0;
  private yaw = 0; // photographer facing: 0 = +z (toward the street / couple)
  private photographer: CharacterModel | null = null;
  private bride: CharacterModel | null = null;
  private groom: CharacterModel | null = null;
  private tripod: THREE.Group | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  // Only four material call sites in this file: one shared vertex-colour std for every
  // standing part (backdrop, boards, stands, tripod), one vertex-colour basic for glow,
  // plus the cone and the flash cell. The WEDDING sign comes from PropKit.
  private standingMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 });
  private glowMat = mats.basic({ vertexColors: true });
  private coneMat = mats.uniqueBasic({ color: 0xffd23f, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
  private cone: THREE.Mesh;
  private flashMat = mats.uniqueBasic({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide });
  private flash: THREE.Mesh;
  private lastConeYaw = Number.NaN;
  private lastConeState = -1;
  private lastFlashVisible = false;
  private onDeath = () => { if (!this.disposed && this.active) this.endShoot(false); };

  constructor(private game: Game) {
    (game as any).crownWeddingFlash = this;
    this.group.name = 'crown-wedding-flash';
    this.runGroup.name = 'crown-wedding-flash-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);

    // At rest: only the WEDDING sign and one ring at (-220.5, -94.5), on the
    // pavement north of street z = -82 (lanes stay free, 2 m free to walk).
    // Peds and tripod appear only while a shoot is live (see start()).
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: 0, text: 'WEDDING', color: 0xffe27a });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xffe27a, owner: this.group });
    this.buildBackdrop();

    this.cone = new THREE.Mesh(
      new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2), this.coneMat);
    this.cone.position.set(CX, 0.09, CZ);
    this.cone.visible = false;
    this.cone.renderOrder = 2;
    this.group.add(this.cone);

    const flashGeo = new THREE.PlaneGeometry(2.4, 2.4);
    this.myGeos.push(flashGeo);
    this.flash = new THREE.Mesh(flashGeo, this.flashMat);
    this.flash.position.set(TRIP_X, 1.4, TRIP_Z + 0.4);
    this.flash.visible = false;
    this.group.add(this.flash);

    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe27a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', this.onDeath);
  }

  /** Append one vertex-coloured, transformed part to a merge list (build time only). */
  private colored(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const t = g.toNonIndexed();
    const n = t.attributes.position.count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    t.setAttribute('color', new THREE.BufferAttribute(a, 3));
    t.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
    parts.push(t);
  }

  private mergeParts(parts: THREE.BufferGeometry[], mat: THREE.Material): void {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  /** Standing dressing, all on the pavement (z <= -91.5, lanes free): backdrop wall,
   *  photo boards, flower stands, light poles, easel, gift table - merged into one
   *  vertex-colour mesh, with the bulbs merged into one glow mesh. Built once. */
  private buildBackdrop() {
    const s: THREE.BufferGeometry[] = [], g: THREE.BufferGeometry[] = [];
    const CREAM = 0xf3e6cf, TEAL = 0x1f7a6d, GOLD = 0xd8a63a, WOOD = 0x6b4a2e, DARK = 0x3a4149;
    // Backdrop wall behind the photographer, facing the street.
    this.colored(s, new THREE.BoxGeometry(12, 3.1, 0.25), CREAM, CX, 1.55, -98.6);
    this.colored(s, new THREE.BoxGeometry(12.4, 0.22, 0.35), GOLD, CX, 3.2, -98.6);
    this.colored(s, new THREE.BoxGeometry(12, 0.3, 0.4), TEAL, CX, 0.15, -98.6);
    this.colored(s, new THREE.BoxGeometry(0.3, 3.3, 0.35), TEAL, CX - 6.1, 1.65, -98.6);
    this.colored(s, new THREE.BoxGeometry(0.3, 3.3, 0.35), TEAL, CX + 6.1, 1.65, -98.6);
    for (let i = 0; i < 9; i++) this.colored(s, new THREE.SphereGeometry(0.18, 8, 6), [0xff8fb3, 0xffffff, 0xff5566][i % 3], CX - 4.8 + i * 1.2, 3.02, -98.4);
    // Photo boards flanking the couple.
    for (const bx of [CX - 5.8, CX + 5.8]) {
      this.colored(s, new THREE.BoxGeometry(1.7, 2.3, 0.12), CREAM, bx, 1.3, -93.4);
      this.colored(s, new THREE.BoxGeometry(1.78, 0.14, 0.16), GOLD, bx, 2.5, -93.4);
      this.colored(s, new THREE.BoxGeometry(1.78, 0.14, 0.16), TEAL, bx, 0.18, -93.4);
      this.colored(s, new THREE.BoxGeometry(0.12, 1.1, 0.12), WOOD, bx - 0.65, 0.55, -93.5);
      this.colored(s, new THREE.BoxGeometry(0.12, 1.1, 0.12), WOOD, bx + 0.65, 0.55, -93.5);
      this.colored(g, new THREE.SphereGeometry(0.09, 8, 6), 0xffd23f, bx - 0.7, 2.6, -93.3);
      this.colored(g, new THREE.SphereGeometry(0.09, 8, 6), 0xffd23f, bx + 0.7, 2.6, -93.3);
    }
    // Flower stands.
    for (const fx of [CX - 5.3, CX + 5.3]) {
      this.colored(s, new THREE.CylinderGeometry(0.32, 0.26, 0.5, 10), TEAL, fx, 0.25, -95.4);
      this.colored(s, new THREE.CylinderGeometry(0.05, 0.05, 1.5, 8), DARK, fx, 1.25, -95.4);
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        this.colored(s, new THREE.SphereGeometry(0.16, 8, 6), [0xff8fb3, 0xffffff, 0xff5566, 0xff8fb3, 0xffffff][i], fx + Math.sin(a) * 0.28, 1.68 + (i % 2) * 0.08, -95.4 + Math.cos(a) * 0.28);
      }
      this.colored(g, new THREE.SphereGeometry(0.13, 8, 6), 0xffd23f, fx, 1.72, -95.4);
    }
    // Light poles and top bar, bulbs in the glow mesh.
    this.colored(s, new THREE.CylinderGeometry(0.07, 0.09, 3.3, 8), DARK, CX - 5.3, 1.65, -97.9);
    this.colored(s, new THREE.CylinderGeometry(0.07, 0.09, 3.3, 8), DARK, CX + 5.3, 1.65, -97.9);
    this.colored(s, new THREE.BoxGeometry(10.6, 0.12, 0.12), WOOD, CX, 3.35, -97.9);
    for (let i = 0; i < 10; i++) this.colored(g, new THREE.SphereGeometry(0.075, 8, 6), i % 2 ? 0xffffff : 0xffe9a0, CX - 4.7 + i * 1.04, 3.22, -97.9);
    for (let i = 0; i < 9; i++) this.colored(g, new THREE.SphereGeometry(0.07, 8, 6), 0xffe9a0, CX - 4.8 + i * 1.2, 2.88, -98.38);
    // Easel with a board, gift table, crates and ground runners.
    this.colored(s, new THREE.BoxGeometry(1.3, 1.7, 0.08), CREAM, CX - 3.7, 1.05, -96.6, 0, 0.5);
    this.colored(s, new THREE.BoxGeometry(0.1, 1.8, 0.1), WOOD, CX - 4.35, 0.9, -96.5, 0, 0.5);
    this.colored(s, new THREE.BoxGeometry(0.1, 1.8, 0.1), WOOD, CX - 3.05, 0.9, -96.7, 0, 0.5);
    this.colored(s, new THREE.BoxGeometry(2.2, 0.1, 0.9), CREAM, CX - 1.8, 0.95, -96.9);
    for (const dx of [-0.95, 0.95]) for (const dz of [-0.35, 0.35]) this.colored(s, new THREE.BoxGeometry(0.09, 0.95, 0.09), WOOD, CX - 1.8 + dx, 0.48, -96.9 + dz);
    this.colored(s, new THREE.BoxGeometry(0.45, 0.45, 0.45), 0xc8322f, CX - 2.6, 1.22, -96.9);
    this.colored(s, new THREE.BoxGeometry(0.4, 0.4, 0.4), TEAL, CX - 2.0, 1.2, -96.9);
    this.colored(s, new THREE.BoxGeometry(0.38, 0.38, 0.38), GOLD, CX - 1.3, 1.19, -96.9);
    this.colored(s, new THREE.BoxGeometry(0.7, 0.7, 0.7), WOOD, CX - 5.5, 0.35, -97.8, 0, 0.3);
    this.colored(s, new THREE.BoxGeometry(0.55, 0.55, 0.55), 0x8a6a42, CX - 5.5, 0.98, -97.8, 0, 0.15);
    this.colored(s, new THREE.BoxGeometry(4.2, 0.06, 1.6), 0xe8dcc0, CX, 0.03, CZ);
    this.colored(s, new THREE.BoxGeometry(6.4, 0.06, 1.8), 0xe8dcc0, CX, 0.03, -91.8);
    this.mergeParts(s, this.standingMat);
    this.mergeParts(g, this.glowMat);
  }

  private makePed(_name: string, model: typeof MODELS.man, kind: 'business', female: boolean, x: number, z: number) {
    try {
      const m = new CharacterModel(model);
      m.applyLook(randomLook(kind, female, () => (female ? 0.41 : 0.17)));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => { if (!this.disposed && this.active) m.play('idle', 0); }).catch(() => {});
      this.runGroup.add(m.object);
      if (female) this.bride = m; else if (x === CX) this.photographer = m; else this.groom = m;
    } catch { /* peds are dressing: the shoot still runs */ }
  }

  busy(): boolean { return this.active; }

  debug() { return { active: this.active, visible: this.group.visible, shots: this.shots, need: NEED, inCone: this.inCone, penalty: Math.round(this.penaltyT), left: this.active ? Math.ceil(this.duration - this.elapsed) : 0 }; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  /** Camera on a tripod: one vertex-coloured merged mesh, built on start. */
  private buildTripod() {
    this.disposeTripod();
    const parts: THREE.BufferGeometry[] = [];
    this.colored(parts, new THREE.BoxGeometry(1.05, 0.6, 1.35), 0x23272d, 0, 1.32, 0);
    this.colored(parts, new THREE.CylinderGeometry(0.22, 0.26, 0.5, 14), 0x111418, 0, 1.32, -0.85, Math.PI / 2);
    this.colored(parts, new THREE.BoxGeometry(0.66, 0.28, 0.66), 0x3a4149, 0, 1.8, 0);
    this.colored(parts, new THREE.BoxGeometry(0.3, 0.12, 0.3), 0xffe27a, 0, 2.02, 0);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      this.colored(parts, new THREE.CylinderGeometry(0.045, 0.045, 1.5, 8), 0x9aa3ad, Math.sin(a) * 0.42, 0.72, Math.cos(a) * 0.42, Math.cos(a) * 0.45, 0, -Math.sin(a) * 0.45);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, this.standingMat);
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    const rig = new THREE.Group();
    rig.name = 'wedding-tripod';
    rig.position.set(TRIP_X, 0, TRIP_Z);
    rig.add(mesh);
    this.runGroup.add(rig);
    this.tripod = rig;
  }

  private disposeTripod() {
    if (!this.tripod) return;
    this.runGroup.remove(this.tripod);
    this.tripod.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { const i = this.myGeos.indexOf(m.geometry); if (i >= 0) { m.geometry.dispose(); this.myGeos.splice(i, 1); } } });
    this.tripod = null;
  }

  private clearPeds() {
    for (const m of [this.photographer, this.bride, this.groom]) {
      if (m) { this.runGroup.remove(m.object); }
    }
    this.photographer = null; this.bride = null; this.groom = null;
  }

  private spawnPeds() {
    this.clearPeds();
    this.makePed('photographer', MODELS.man, 'business', false, CX, CZ);
    this.makePed('bride', MODELS.woman, 'business', true, BRIDE_X, BRIDE_Z);
    this.makePed('groom', MODELS.man, 'business', false, GROOM_X, GROOM_Z);
  }

  start() {
    if (this.active || this.disposed || this.game.dead || this.game.player.vehicle) return;
    this.active = true;
    this.elapsed = 0; this.shots = 0; this.penaltyT = 0; this.autoAcc = 0; this.coneAcc = 0;
    this.duration = 60 + Math.random() * 30; // 60-90 s
    this.runGroup.visible = true;
    this.spawnPeds();
    this.buildTripod();
    this.cone.visible = true;
    this.ring.setColor(0xff3344);
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-wedding-flash', text: 'Wedding shoot - step into the flash cone' });
    this.game.hud.toast('WEDDING SHOOT', `Step into the flash cone - ${NEED} framed shots pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  stop() { this.endShoot(false); }
  cancel() { this.endShoot(false); }

  private shoot() {
    if (!this.active || this.penaltyT > 0) return;
    if (!this.inCone) {
      this.penaltyT = MISS_COST;
      this.flashT = 0.35;
      this.game.hud.toast('OUT OF FRAME!', `${MISS_COST} s lockout - step into the flash cone`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    this.shots++;
    this.flashT = 1;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wedding flash shot' });
    this.game.hud.toast(`FRAMED ${this.shots}/${NEED}`, `+${PAY.petty} dollars - freeze in the cone`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
    if (this.shots >= NEED) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wedding shoot banked' });
      this.game.hud.toast('SHOOT BANKED!', `+${PAY.job} dollars - ${NEED} framed shots`);
      this.endShoot(true);
    }
  }

  private endShoot(done: boolean) {
    if (!this.active) return;
    this.active = false; this.shots = 0; this.penaltyT = 0; this.inCone = false; this.flashT = 0;
    this.lastFlashVisible = false; this.lastConeState = -1;
    this.cone.visible = false; this.flash.visible = false;
    this.runGroup.visible = false;
    this.clearPeds();
    this.disposeTripod();
    this.ring.setColor(0xffe27a);
    this.setHud('');
    this.game.bus.emit('mission', { kind: done ? 'pass' : 'fail', id: 'crown-wedding-flash', text: done ? 'Shoot banked' : 'Shoot wrapped' });
  }

  /** Cone test: within VIEW and inside HALF of the photographer's yaw. */
  private checkCone(): boolean {
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - CZ, dist = Math.hypot(dx, dz);
    if (dist > VIEW || dist < 1.2) return false;
    const off = Math.atan2(dx, dz) - this.yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      // Far: first line out. Only hide (once) when the player and their ride are
      // also well clear, never within 60 m of either.
      const p = this.game.player?.position, v = this.game.player?.vehicle?.position;
      const near = (p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 60 * 60) || (v && (v.x - CX) ** 2 + (v.z - CZ) ** 2 < 60 * 60);
      if (!near && this.group.visible) this.group.visible = false;
      return;
    }
    if (this.disposed) return;
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);

    const p = this.game.player?.position;
    const hour = this.game.gfx.timeOfDay;

    if (!this.active) {
      // Auto-start every 6 real minutes, 12:00-18:00 only.
      if (hour >= 12 && hour < 18) { this.autoAcc += d; if (this.autoAcc >= AUTO_EVERY) this.start(); }
      else this.autoAcc = 0;
      if (!this.active && p && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'crown-wedding-start', x: CX, y: 1, z: CZ, r: 7, priority: 8,
          label: `Join the wedding shoot - ${NEED} shots pay ${PAY.job}`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }

    this.elapsed += d;
    if (this.elapsed >= this.duration) { this.endShoot(false); return; }
    if (!p || this.game.dead || this.game.player.vehicle) { this.endShoot(false); return; }
    this.game.frameBlips.push(this.blip);
    if (this.penaltyT > 0) this.penaltyT -= d;

    // The photographer turns: tracks you slowly when near, else sweeps the couple.
    let want: number;
    const pd = Math.hypot(p.x - CX, p.z - CZ);
    if (pd < 20 && this.penaltyT <= 0) want = Math.atan2(p.x - CX, p.z - CZ);
    else want = Math.sin(this.game.time * 0.5) * 0.75;
    let off = want - this.yaw;
    off = Math.atan2(Math.sin(off), Math.cos(off));
    this.yaw += off * Math.min(1, d * 1.4); // capped turn: the cone lags your steps

    // Cone test at 10 Hz only while live.
    this.coneAcc += d;
    if (this.coneAcc >= 0.1) {
      this.coneAcc = 0;
      this.inCone = this.checkCone();
      const state = this.penaltyT > 0 ? 0 : this.inCone ? 1 : 2;
      if (state !== this.lastConeState) { this.lastConeState = state; this.coneMat.color.setHex(state === 0 ? 0xff4433 : state === 1 ? 0x66ff99 : 0xffd23f); }
    }
    if (Math.abs(this.yaw - this.lastConeYaw) > 1e-4) { this.cone.rotation.y = this.yaw; this.lastConeYaw = this.yaw; }

    // Flash decay: visibility, opacity and scale only when they change.
    if (this.flashT > 0) {
      this.flashT = Math.max(0, this.flashT - d * 4);
      const vis = this.flashT > 0;
      if (vis !== this.lastFlashVisible) { this.flash.visible = vis; this.lastFlashVisible = vis; }
      if (Math.abs(this.flashMat.opacity - this.flashT) > 0.001) this.flashMat.opacity = this.flashT;
      const s = 0.6 + (1 - this.flashT) * 0.7;
      if (Math.abs(this.flash.scale.x - s) > 0.001) this.flash.scale.set(s, s, 1);
    }

    (this.game as any).interact?.offer({
      id: 'crown-wedding-shot', x: CX, y: 1, z: CZ, r: 16, priority: 9, hold: 1,
      label: this.inCone ? `Flash! Hold to pose ${this.shots}/${NEED} - +${PAY.petty}` : `Step into the flash cone ${this.shots}/${NEED} - out of frame costs ${MISS_COST}s`,
      act: () => this.shoot(),
    });

    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 900) {
      this.setHud(this.penaltyT > 0
        ? `OUT OF FRAME - ${Math.ceil(this.penaltyT)}s - ${this.shots}/${NEED} shots`
        : this.inCone
          ? `IN FRAME ${this.shots}/${NEED} - hold to pose!`
          : `STEP INTO THE FLASH ${this.shots}/${NEED} - ${Math.ceil(this.duration - this.elapsed)}s left`);
    } else this.setHud('');

    this.stepPeds(d, cam, true);
  }

  private stepPeds(d: number, cam: THREE.Vector3, live: boolean) {
    if (!this.active || (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= 120 * 120) return;
    try {
      if (this.photographer && Math.abs(this.photographer.object.rotation.y - this.yaw) > 1e-4) this.photographer.object.rotation.y = this.yaw;
      if (this.photographer) this.photographer.update(d);
      if (this.bride) { this.bride.object.rotation.y = Math.atan2(CX - BRIDE_X, CZ - BRIDE_Z); this.bride.update(d); }
      if (this.groom) { this.groom.object.rotation.y = Math.atan2(CX - GROOM_X, CZ - GROOM_Z); this.groom.update(d); }
      void live;
    } catch { /* clip loading */ }
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.runGroup.visible = false;
    this.clearPeds();
    this.disposeTripod();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.cone.geometry.dispose();
    this.coneMat.dispose();
    this.flashMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownWeddingFlash;
  }
}
