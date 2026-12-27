import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -431, CZ = -1640;
const NEAR = 300;
const SESSION = 240;
const HOLD_NEED = 2;
const TOL = 0.10;
const FRONT = -2.356; // venue faces north-west, towards the Show camera
const _c = new THREE.Color();

export class SlideHornShow implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 63.6;
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private slide = 0.5;
  private target = 0.5;
  private notes = 0;
  private misses = 0;
  private holdT = 0;
  private missT = 0;
  private wasSounding = false;
  private disperse = 0;
  private excite = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private ringH!: InstHandle;
  private slideMesh!: THREE.Group;
  private marker!: THREE.Mesh;
  private bandMat = mats.uniqueBasic({ color: 0x4fd66a, transparent: true, opacity: 0.85 });
  private markerMat = mats.uniqueBasic({ color: 0xffd23f });
  private hornMat = mats.unique({ color: 0xc78a2e, roughness: 0.3, metalness: 0.85, emissive: 0x000000 });
  private glow = 0;
  private crowd: CharacterModel[] = [];
  private crowdBase: Array<{ x: number; z: number; y: number }> = [];
  private crowdMode = '';
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).slideHornShow = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 63.6 */ }
    this.group.name = 'slide-horn-show';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number, ry = 0): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.applyMatrix4(new THREE.Matrix4().makeRotationY(ry));
    g.translate(x, y, z);
    return g;
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'stage', { x: CX + 2, y: gy, z: CZ - 2, rotY: FRONT, text: 'SLIDE\nHORN', color: 0xff9933 });
    props.add(this.group, 'stall', { x: CX + 7.5, y: gy, z: CZ + 3, rotY: FRONT + 0.3, text: 'HORN\nTEA', color: 0xff9933 });
    props.add(this.group, 'neon', { x: CX - 1, y: gy + 4.4, z: CZ - 7.6, rotY: FRONT, text: 'SLIDE HORN', color: 0xff9933 });
    props.add(this.group, 'lamp', { x: CX + 9, y: gy, z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: CX - 9, y: gy, z: CZ + 4, rotY: FRONT + 0.4, color: 0xffd23f });

    // Horn stand: merged tripod + post + bell body (brass), slide in its own group.
    const hx = CX - 3.5, hz = CZ - 3.5;
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      parts.push(this.box(0.14, 0.14, 1.1, hx + Math.sin(a) * 0.45, gy + 0.12, hz + Math.cos(a) * 0.45, a));
    }
    parts.push(this.box(0.16, 1.5, 0.16, hx, gy + 0.75, hz));
    const tube = new THREE.CylinderGeometry(0.09, 0.11, 1.5, 10).toNonIndexed();
    tube.rotateX(Math.PI / 2 - 0.35); tube.translate(hx, gy + 1.55, hz - 0.15);
    parts.push(tube);
    const bell = new THREE.CylinderGeometry(0.42, 0.12, 0.7, 14).toNonIndexed();
    bell.rotateX(Math.PI / 2 - 0.35); bell.translate(hx - 0.55, gy + 1.85, hz - 0.55);
    parts.push(bell);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, this.hornMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Sliding rod + thumb, moved sideways with the slide value.
    this.slideMesh = new THREE.Group();
    const rodGeo = new THREE.CylinderGeometry(0.045, 0.045, 1.3, 8).toNonIndexed();
    rodGeo.rotateZ(Math.PI / 2);
    this.myGeos.push(rodGeo);
    const rod = new THREE.Mesh(rodGeo, this.hornMat);
    const thumbGeo = new THREE.BoxGeometry(0.18, 0.34, 0.18).toNonIndexed();
    this.myGeos.push(thumbGeo);
    const thumb = new THREE.Mesh(thumbGeo, mats.std({ color: 0x22262c, roughness: 0.5, metalness: 0.5 }));
    thumb.position.set(0.55, 0.12, 0);
    this.slideMesh.add(rod, thumb);
    this.slideMesh.position.set(hx, gy + 1.45, hz + 0.05);
    this.group.add(this.slideMesh);

    // Note board: plank on posts facing the venue front, with target band + player marker.
    const board = new THREE.Group();
    board.position.set(CX - 6.5, gy, CZ + 0.5);
    board.rotation.y = FRONT;
    const bParts = [this.box(4.4, 1.4, 0.12, 0, 1.7, 0), this.box(0.16, 1.9, 0.16, -1.9, 0.95, 0), this.box(0.16, 1.9, 0.16, 1.9, 0.95, 0)];
    const bg = mergeGeometries(bParts, false);
    bParts.forEach((g) => g.dispose());
    if (bg) {
      this.myGeos.push(bg);
      const bm = new THREE.Mesh(bg, mats.look('wood'));
      bm.castShadow = false; bm.receiveShadow = true;
      bm.matrixAutoUpdate = false; bm.updateMatrix();
      board.add(bm);
    }
    const bandGeo = new THREE.BoxGeometry(0.7, 0.24, 0.06).toNonIndexed();
    this.myGeos.push(bandGeo);
    const band = new THREE.Mesh(bandGeo, this.bandMat);
    band.position.set(0, 2.05, 0.1);
    board.add(band);
    const markerGeo = new THREE.SphereGeometry(0.14, 10, 8).toNonIndexed();
    this.myGeos.push(markerGeo);
    this.marker = new THREE.Mesh(markerGeo, this.markerMat);
    this.marker.position.set(0, 1.55, 0.14);
    board.add(this.marker);
    board.userData.band = band;
    this.group.add(board);
    this._band = band;

    this.ringH = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 6, color: 0xff9933, owner: this.group });

    // 5-person crowd in an arc in front of the stage, facing it.
    const spots: Array<[number, number]> = [[-9.5, -8.5], [-7.2, -10.2], [-4.6, -10.6], [-2.2, -9.8], [-10.4, -6.2]];
    for (let i = 0; i < 5; i++) {
      const x = CX + spots[i][0], z = CZ + spots[i][1];
      let y = gy;
      try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) y = h; } catch { /* keep gy */ }
      this.crowdBase.push({ x, z, y });
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(x, y, z);
      m.object.rotation.y = Math.atan2(CX + 2 - x, CZ - 2 - z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crowd.push(m);
    }
  }

  private _band: THREE.Mesh | null = null;

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 12 && h < 22;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'slide horn show')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to play`);
      return;
    }
    this.running = true;
    this.notes = 0; this.misses = 0; this.timeLeft = SESSION;
    this.slide = 0.5; this.holdT = 0; this.missT = 0; this.disperse = 0; this.excite = 0;
    this.newTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'slide-horn-show', text: 'Slide Horn Show' });
    this.game.hud.toast('SLIDE HORN', 'Slide into the green band, hold the note');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private newTarget() {
    this.target = 0.15 + Math.random() * 0.7;
    this.holdT = 0; this.missT = 0;
  }

  private finish(perfect: boolean) {
    const amount = perfect ? PAY.score : PAY.job;
    this.game.bus.emit('cash', { amount, reason: perfect ? 'flawless horn show' : 'horn show' });
    this.game.hud.toast(perfect ? 'FLAWLESS SHOW' : 'SHOW DONE', `+${amount} dollars`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'slide-horn-show' });
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private playHorn() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
      volume: 0.55, rate: 0.65 + this.slide * 0.8,
      position: this.game.player.position,
    });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Slide rod + board markers follow the pitch, even while idle.
    this.slideMesh.position.x = CX - 3.5 + (this.slide - 0.5) * 1.6;
    this.marker.position.x = (this.slide - 0.5) * 3.4;
    if (this._band) this._band.position.x = (this.target - 0.5) * 3.4;
    const inTune = Math.abs(this.slide - this.target) <= TOL;
    this.markerMat.color.setHex(inTune && this.running ? 0x4fd66a : 0xffd23f);
    this.hornMat.emissiveIntensity = this.running && this.wasSounding ? 0.5 : 0;
    this.hornMat.emissive.setHex(0xff9933);
    if (this.glow > 0) {
      this.glow = Math.max(0, this.glow - d * 2);
      this.bandMat.opacity = 0.55 + this.glow * 0.45;
    }
    if (dx * dx + dz * dz < 14400) {
      for (const m of this.crowd) m.update(d);
    }
    // Crowd lean-in: excitement grows while a note is held in tune.
    const targetExcite = this.disperse > 0 ? 0 : this.running && this.wasSounding && inTune ? 1 : this.running ? 0.35 : 0;
    this.excite += (targetExcite - this.excite) * Math.min(1, d * 2.5);
    const mode = this.excite > 0.6 ? 'dance' : 'idle';
    if (mode !== this.crowdMode) {
      this.crowdMode = mode;
      for (const m of this.crowd) m.whenReady.then(() => m.play(mode as 'dance' | 'idle', 0.25)).catch(() => {});
    }
    for (let i = 0; i < this.crowd.length; i++) {
      const b = this.crowdBase[i];
      const pull = this.excite * 1.4 - (this.disperse > 0 ? 1.6 : 0);
      const m = this.crowd[i];
      m.object.position.x = b.x + (CX + 2 - b.x) * 0.12 * pull;
      m.object.position.z = b.z + (CZ - 2 - b.z) * 0.12 * pull;
    }
    if (this.disperse > 0) this.disperse -= d;

    if (!this.running) {
      this.wasSounding = false;
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
          (this.game as any).interact?.offer({
            id: 'slide-horn-show', x: CX - 3.5, y: this.gy + 1, z: CZ - 3.5, r: 7, priority: 3,
            label: `Slide the horn - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
          this.setHud('SLIDE HORN - open 12:00-22:00');
        } else this.setHud('');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The crowd files out');
      this.game.bus.emit('mission', { kind: 'fail', id: 'slide-horn-show' });
      this.stop();
      return;
    }
    // Phone: holding the prompt puts KeyE in input.virtual, same path as desktop.
    this.slide = THREE.MathUtils.clamp(this.slide + this.game.input.axis('KeyA', 'KeyD') * 1.1 * d, 0, 1);
    const sounding = this.game.input.down('KeyE') && !this.game.player.vehicle && !this.game.dead;
    if (sounding && !this.wasSounding) this.playHorn();
    this.wasSounding = sounding;
    if (sounding) {
      if (inTune) {
        this.missT = 0;
        this.holdT += d;
        if (this.holdT >= HOLD_NEED) {
          this.notes++;
          this.glow = 1;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
          this.game.hud.toast('NOTE BANKED', `${this.notes} of 5 notes`);
          if (this.notes >= 5) { this.finish(this.misses === 0); return; }
          this.newTarget();
        }
      } else {
        this.holdT = 0;
        this.missT += d;
        if (this.missT >= 0.8) {
          this.misses++;
          this.missT = 0;
          this.disperse = 5;
          this.excite = 0;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position });
          this.game.hud.toast('WRONG NOTE', 'The crowd drifts away');
          this.newTarget();
        }
      }
    } else {
      this.holdT = 0; this.missT = 0;
    }
    // Sound offer for phones (hold drives KeyE via PlayHud; act is a no-op).
    if (!this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'slide-horn-sound', x: CX - 3.5, y: this.gy + 1, z: CZ - 3.5, r: 9, priority: 4, hold: 0.05,
          label: 'Hold the horn', act: () => undefined,
        });
      }
    }
    const state = sounding ? (inTune ? `HOLD ${Math.min(HOLD_NEED, this.holdT).toFixed(1)}s` : 'OUT OF TUNE') : 'Slide A/D';
    this.setHud(`SLIDE HORN ${this.notes}/5 - ${state} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, notes: this.notes, misses: this.misses,
      slide: Math.round(this.slide * 100) / 100, target: Math.round(this.target * 100) / 100,
      holdT: Math.round(this.holdT * 10) / 10, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.bandMat.dispose(); this.markerMat.dispose(); this.hornMat.dispose();
    this.ringH.remove();
    this.hud?.remove();
    delete (this.game as any).slideHornShow;
  }
}
