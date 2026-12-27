import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -1227, CZ = -1350;
const NEAR = 300;
const CRY_X = [-5, 0, 5];
const CRY_COL = [0xff5a6a, 0xffd23f, 0x35e0ff];
const RATES = [0.55, 0.85, 1.3];
const SESSION = 240;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class CrystalPitchDoor implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gy = 86.9;
  private crystals!: InstBatch;
  private selRing!: InstHandle;
  private prizeRing!: InstHandle;
  private doorMesh: THREE.Mesh | null = null;
  private doorMat = mats.unique({ color: 0x3a7a8a, roughness: 0.25, metalness: 0.4, emissive: 0x35e0ff, emissiveIntensity: 0.35, transparent: true, opacity: 0.92 });
  private flash = [0, 0, 0];
  private shatterT = [0, 0, 0];
  private people: CharacterModel[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private running = false;
  private phase: 'listen' | 'input' | 'pause' = 'input';
  private order: number[] = [];
  private playIdx = 0;
  private playT = 0;
  private inputIdx = 0;
  private sel = 1;
  private lastSel = -1;
  private selT = 0;
  private strikeT = 0;
  private pauseT = 0;
  private timeLeft = 0;
  private doors = 0;
  private shattered = false;
  private doorT = 0;
  private doorOpen = 0;

  constructor(private game: Game) {
    (game as any).crystalPitchDoor = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 86.9 */ }
    this.group.name = 'crystal-pitch-door';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    return g;
  }

  private build() {
    const gy = this.gy;
    // Stone arch + plinths, one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-3.4, 3.4]) {
      parts.push(this.box(0.6, 4.8, 0.6, CX + sx, gy + 2.4, CZ - 4.5));
      parts.push(this.box(1.0, 0.5, 1.0, CX + sx, gy + 0.25, CZ - 4.5));
    }
    parts.push(this.box(8.4, 0.7, 0.7, CX, gy + 4.95, CZ - 4.5));
    parts.push(this.box(8.0, 0.3, 1.2, CX, gy + 0.15, CZ - 4.5));
    for (const dx of CRY_X) parts.push(this.box(1.3, 0.6, 1.3, CX + dx, gy + 0.3, CZ - 1.5));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const arch = new THREE.Mesh(geo, mats.look('stone'));
      arch.castShadow = false; arch.receiveShadow = true;
      arch.matrixAutoUpdate = false; arch.updateMatrix();
      this.group.add(arch);
    }
    // The door slab itself: slides and fades when the pitch is right.
    const dg = new THREE.BoxGeometry(5.9, 3.7, 0.3);
    this.myGeos.push(dg);
    this.doorMesh = new THREE.Mesh(dg, this.doorMat);
    this.doorMesh.position.set(CX, gy + 1.95, CZ - 4.5);
    this.doorMesh.castShadow = false;
    this.group.add(this.doorMesh);
    // Three crystals, one inst batch.
    if (!inst.hasKind('crystal-pitch-door')) {
      const cg = new THREE.OctahedronGeometry(0.55, 0);
      cg.scale(1, 1.9, 1);
      inst.defineKind('crystal-pitch-door', cg, mats.std({ color: 0xffffff, roughness: 0.15, metalness: 0.2, emissive: 0xffffff, emissiveIntensity: 0.22, flatShading: true }));
    }
    this.crystals = inst.batch('crystal-pitch-door', 3, { owner: this.group });
    for (let i = 0; i < 3; i++) {
      _m.makeTranslation(CX + CRY_X[i], gy + 2.0, CZ - 1.5);
      this.crystals.setMatrixAt(i, _m);
      this.crystals.setColorAt(i, _c.setHex(CRY_COL[i]));
    }
    this.selRing = inst.add('ring', { x: CX + CRY_X[this.sel], y: gy + 0.06, z: CZ - 1.5, scale: 1.7, color: 0xffffff, owner: this.group });
    this.prizeRing = inst.add('ring', { x: CX, y: gy + 0.07, z: CZ - 3.2, scale: 3.4, color: 0xffd23f, owner: this.group, visible: false });
    props.add(this.group, 'stall', { x: CX - 7, y: gy, z: CZ + 5, rotY: Math.PI, text: 'CRYSTAL\nDOOR', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 7.5, y: gy, z: CZ - 2 });
    props.add(this.group, 'floodlight', { x: CX + 8.5, y: gy, z: CZ + 4.5, rotY: -0.5, color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: gy + 3.6, z: CZ - 3.1, rotY: Math.PI, text: 'SING THE KEY', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: CX - 9, y: gy, z: CZ - 1, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: CX + 6, y: gy, z: CZ + 6.5, rotY: -0.2, color: 0x35e0ff });
    // Two wardens listening at the arch.
    const spots: Array<[number, number]> = [[-6.2, 2.2], [6.2, 2.2]];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i === 1, () => 0.3 + i * 0.2));
      m.object.position.set(CX + spots[i][0], gy, CZ + spots[i][1]);
      m.object.rotation.y = Math.atan2(-spots[i][0], -spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.people.push(m);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 17 && h < 22;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crystal pitch door')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to enter`);
      return;
    }
    this.running = true;
    this.doors = 0;
    this.shattered = false;
    this.timeLeft = SESSION;
    this.newOrder();
    this.game.bus.emit('mission', { kind: 'start', id: 'crystal-pitch-door', text: 'Crystal Pitch Door' });
    this.game.hud.toast('CRYSTAL DOOR', 'Listen to the hum, then strike it back');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.doorT = 0;
    this.doorOpen = 0;
    if (this.doorMesh) this.doorMesh.position.y = this.gy + 1.95;
    this.doorMat.opacity = 0.92;
    this.prizeRing.setVisible(false);
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private newOrder() {
    this.order = [0, 1, 2];
    for (let i = 2; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.phase = 'listen';
    this.playIdx = 0;
    this.playT = 0.9;
    this.inputIdx = 0;
    this.sel = this.order[0];
  }

  private playCrystal(i: number) {
    this.flash[i] = 1;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', {
      volume: 0.6, rate: RATES[i], position: new THREE.Vector3(CX + CRY_X[i], this.gy + 2, CZ - 1.5),
    });
  }

  private strike(i: number) {
    if (!this.running || this.phase !== 'input') return;
    this.playCrystal(i);
    if (i === this.order[this.inputIdx]) {
      this.inputIdx++;
      if (this.inputIdx >= this.order.length) {
        this.doors++;
        this.doorT = 2.0;
        this.prizeRing.setVisible(true);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
        if (this.doors >= 4) {
          const perfect = !this.shattered;
          const amount = perfect ? PAY.score : PAY.job;
          this.game.bus.emit('cash', { amount, reason: perfect ? 'flawless crystal pitch' : 'crystal pitch doors' });
          this.game.hud.toast(perfect ? 'FLAWLESS PITCH' : 'FOUR DOORS OPEN', `+${amount} dollars`);
          this.game.bus.emit('mission', { kind: 'pass', id: 'crystal-pitch-door' });
          this.stop();
          return;
        }
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crystal door' });
        this.game.hud.toast('DOOR OPEN', `+${PAY.petty} dollars - ${this.doors} of 4 doors`);
        this.phase = 'pause';
        this.pauseT = 1.4;
      }
    } else {
      this.shattered = true;
      this.shatterT[i] = 1.2;
      takeUpTo(this.game, PAY.petty, 'wrong crystal note');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/glass_001.ogg', { volume: 0.4, position: this.game.player.position });
      this.game.hud.toast('WRONG NOTE', `-${PAY.petty} dollars - a crystal shatters`);
      this.inputIdx = 0;
      this.phase = 'pause';
      this.pauseT = 1.3;
    }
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
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    // Crystals: flash, shatter, gentle idle shimmer.
    for (let i = 0; i < 3; i++) {
      if (this.flash[i] > 0) this.flash[i] = Math.max(0, this.flash[i] - d * 2.2);
      if (this.shatterT[i] > 0) this.shatterT[i] = Math.max(0, this.shatterT[i] - d);
      const broken = this.shatterT[i] > 0;
      const s = broken ? 0.25 : 1 + this.flash[i] * 0.3 + Math.sin(this.game.time * 2 + i * 2.1) * 0.05;
      _m.makeScale(s, s, s);
      _m.setPosition(CX + CRY_X[i], this.gy + 2.0, CZ - 1.5);
      this.crystals.setMatrixAt(i, _m);
      this.crystals.setColorAt(i, _c.setHex(broken ? 0xff2222 : this.flash[i] > 0.05 ? 0xffffff : CRY_COL[i]));
    }
    if (this.sel !== this.lastSel) {
      this.lastSel = this.sel;
      this.selRing.set(CX + CRY_X[this.sel], this.gy + 0.06, CZ - 1.5, 1.7);
      this.selRing.setColor(this.running ? 0xffffff : 0x35e0ff);
    }
    if (this.doorT > 0) {
      this.doorT = Math.max(0, this.doorT - d);
      this.doorOpen = this.doorT > 1.6 ? (2 - this.doorT) / 0.4 : this.doorT > 0.4 ? 1 : this.doorT / 0.4;
      if (this.doorMesh) {
        this.doorMesh.position.y = this.gy + 1.95 + this.doorOpen * 3.2;
        this.doorMat.opacity = 0.92 - this.doorOpen * 0.75;
        this.doorMat.emissiveIntensity = 0.35 + this.doorOpen * 1.2;
      }
      if (this.doorT === 0) { this.prizeRing.setVisible(false); if (this.doorMesh) this.doorMesh.position.y = this.gy + 1.95; this.doorMat.opacity = 0.92; this.doorMat.emissiveIntensity = 0.35; }
    }
    if (dx * dx + dz * dz < 14400) {
      for (const p of this.people) p.update(d);
    }
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - (CX - 7)) ** 2 + (p.z - (CZ + 5)) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'crystal-pitch-door', x: CX - 7, y: this.gy + 1, z: CZ + 5, r: 6, priority: 3,
            label: `Sing the key - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
          this.setHud('CRYSTAL DOOR - open 17:00-22:00');
        } else this.setHud('');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The crystals fall silent');
      this.game.bus.emit('mission', { kind: 'fail', id: 'crystal-pitch-door' });
      this.stop();
      return;
    }
    if (this.phase === 'listen') {
      this.playT -= d;
      if (this.playT <= 0) {
        if (this.playIdx < this.order.length) {
          this.playCrystal(this.order[this.playIdx]);
          this.playIdx++;
          this.playT = 0.8;
        } else {
          this.phase = 'input';
          this.inputIdx = 0;
        }
      }
    } else if (this.phase === 'pause') {
      this.pauseT -= d;
      if (this.pauseT <= 0) this.newOrder();
    } else {
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax !== 0) {
        this.selT -= d;
        if (this.selT <= 0) {
          this.sel = (this.sel + ax + 3) % 3;
          this.selT = 0.2;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.25 });
        }
      }
      if (this.game.input.down('KeyE')) {
        this.strikeT -= d;
        if (this.strikeT <= 0) { this.strike(this.sel); this.strikeT = 0.4; }
      }
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'crystal-strike', x: CX + CRY_X[this.sel], y: this.gy + 1, z: CZ - 1.5, r: 8, priority: 4,
            label: `Strike crystal ${this.sel + 1} of 3`,
            act: () => this.strike(this.sel),
          });
        }
      }
    }
    const phase = this.phase === 'listen' ? 'Listen...' : this.phase === 'pause' ? 'Again...' : `Crystal ${this.sel + 1} - ${this.inputIdx}/${this.order.length}`;
    this.setHud(`CRYSTALS ${this.doors}/4 doors - ${phase} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, doors: this.doors, orderLen: this.order.length, inputIdx: this.inputIdx, sel: this.sel, shattered: this.shattered, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.doorMat.dispose();
    this.crystals.dispose();
    this.selRing.remove();
    this.prizeRing.remove();
    this.hud?.remove();
    delete (this.game as any).crystalPitchDoor;
  }
}
