// clearing: 24
// Windchime Codebreaker - memory by ear. Five chime bells hang from one frame in a
// forest clearing; a demo rings a rising-pitch sequence and the player plays it
// back by tapping the bells. Each round adds one bell. Open 09:00-18:00.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -780, CZ = -2330;
const NEAR = 300;
const SESSION = 300;
const BELL_X = [-4.4, -2.2, 0, 2.2, 4.4];
const BELL_R = [0.58, 0.5, 0.42, 0.34, 0.27];
const BELL_COL = [0xff5544, 0xff9933, 0xffd23f, 0x4fd66a, 0x3fa9ff];
const RATES = [0.5, 0.64, 0.8, 1.0, 1.27]; // low (big) to high (small): pitch IS the identity
const SONG = '/assets/audio/kenney-interface-sounds/bong_001.ogg';
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _c = new THREE.Color();

export class WindchimeCodebreaker implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gy = 77.5;
  private bells!: InstBatch;
  private glows!: InstBatch;
  private ringH!: InstHandle;
  private swing = [0, 0, 0, 0, 0];
  private flash = [0, 0, 0, 0, 0];
  private listeners: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private running = false;
  private phase: 'listen' | 'input' | 'pause' = 'listen';
  private seq: number[] = [];
  private playIdx = 0;
  private playT = 0;
  private inputIdx = 0;
  private sel = 0;
  private selT = 0;
  private ringT = 0;
  private pauseT = 0;
  private timeLeft = 0;
  private roundsDone = 0;
  private mistakes = 0;
  private replay = false;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).windchimeCodebreaker = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 77.5 */ }
    this.group.name = 'windchime-codebreaker';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private box(w: number, h: number, d: number, x: number, y: number, z: number): THREE.BufferGeometry {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    return g;
  }

  private build() {
    const gy = this.gy;
    // One merged timber frame: 4 posts, two top beams, braces, plus a low dirt pad.
    const parts: THREE.BufferGeometry[] = [];
    for (const sx of [-5.4, 5.4]) for (const sz of [-0.9, 0.9]) parts.push(this.box(0.32, 4.6, 0.32, sx, gy + 2.3, CZ + sz));
    parts.push(this.box(11.6, 0.35, 0.35, CX, gy + 4.55, CZ - 0.9));
    parts.push(this.box(11.6, 0.35, 0.35, CX, gy + 4.55, CZ + 0.9));
    parts.push(this.box(0.3, 0.3, 2.1, CX - 5.4, gy + 3.2, CZ));
    parts.push(this.box(0.3, 0.3, 2.1, CX + 5.4, gy + 3.2, CZ));
    parts.push(this.box(11.6, 0.22, 0.22, CX, gy + 3.9, CZ));
    parts.push(this.box(13.5, 0.18, 6.5, CX, gy + 0.09, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const frame = new THREE.Mesh(geo, mats.look('wood'));
      frame.castShadow = false; frame.receiveShadow = true;
      frame.matrixAutoUpdate = false; frame.updateMatrix();
      this.group.add(frame);
    }
    // Five chime bells, one inst batch: tapered body + crown, hung from the beam.
    if (!inst.hasKind('windchime-bell')) {
      const body = new THREE.CylinderGeometry(0.3, 1, 1.6, 12).toNonIndexed();
      body.translate(0, -0.95, 0);
      const crown = new THREE.CylinderGeometry(0.55, 0.85, 0.4, 12).toNonIndexed();
      crown.translate(0, -0.2, 0);
      const clap = new THREE.SphereGeometry(0.14, 8, 6).toNonIndexed();
      clap.translate(0, -1.8, 0);
      const bellGeo = mergeGeometries([body, crown, clap], false);
      body.dispose(); crown.dispose(); clap.dispose();
      if (bellGeo) {
        this.myGeos.push(bellGeo);
        inst.defineKind('windchime-bell', bellGeo, mats.std({ color: 0xffffff, roughness: 0.35, metalness: 0.85 }));
      }
    }
    this.bells = inst.batch('windchime-bell', 5, { owner: this.group });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(CX + BELL_X[i], gy + 4.35, CZ);
      this.bells.setMatrixAt(i, _m);
      this.bells.setColorAt(i, _c.setHex(BELL_COL[i]));
    }
    this.glows = inst.batch('orb', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.22, 0.22) });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(CX + BELL_X[i], gy + 4.95, CZ);
      this.glows.setMatrixAt(i, _m);
      this.glows.setColorAt(i, _c.setHex(0x333333));
    }
    // Dressing: stall, neon, lamp, floodlight, bench, crates.
    props.add(this.group, 'stall', { x: CX - 8.5, y: gy, z: CZ + 4.5, rotY: 0.35, text: 'CHIMES\nCODE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: CX, y: gy + 2.2, z: CZ + 3.6, text: 'CHIMES', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX + 8, y: gy, z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX + 9, y: gy, z: CZ + 5, rotY: -0.5, color: 0x35e0ff });
    props.add(this.group, 'bench', { x: CX - 4, y: gy, z: CZ + 7.5, rotY: 0.1 });
    props.add(this.group, 'crates', { x: CX + 7.5, y: gy, z: CZ + 7, rotY: -0.25 });
    this.ringH = inst.add('ring', { x: CX, y: gy + 0.06, z: CZ, scale: 7, color: 0x35e0ff, owner: this.group });
    // Two listeners watching the frame.
    const spots: Array<[number, number]> = [[-6.6, 2.2], [6.6, -2.2]];
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(MODELS[i ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i === 1, () => 0.15 + i * 0.13));
      m.object.position.set(CX + spots[i][0], gy, CZ + spots[i][1]);
      m.object.rotation.y = Math.atan2(-spots[i][0], -spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.listeners.push(m);
    }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 9 && h < 18;
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'windchime codebreaker')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to play`);
      return;
    }
    this.running = true;
    this.mistakes = 0;
    this.roundsDone = 0;
    this.timeLeft = SESSION;
    this.newRound();
    this.game.bus.emit('mission', { kind: 'start', id: 'windchime-codebreaker', text: 'Windchime Codebreaker' });
    this.game.hud.toast('WINDCHIMES', 'Listen, then tap the bells back');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
  }

  private newRound() {
    const len = Math.min(8, 3 + this.roundsDone);
    this.seq.length = 0;
    for (let i = 0; i < len; i++) this.seq.push((Math.random() * 5) | 0);
    this.phase = 'listen';
    this.playIdx = 0;
    this.playT = 0.9;
    this.inputIdx = 0;
  }

  private ringBell(i: number) {
    this.flash[i] = 1;
    this.swing[i] = 1;
    (this.game as any).audio?.play(SONG, {
      volume: 0.55, rate: RATES[i], position: new THREE.Vector3(CX + BELL_X[i], this.gy + 4, CZ),
    });
    this.glows.setColorAt(i, _c.setHex(BELL_COL[i]));
  }

  private onPlayerRing(i: number) {
    if (!this.running || this.phase !== 'input' || i < 0 || i > 4) return;
    this.ringBell(i);
    if (i === this.seq[this.inputIdx]) {
      this.inputIdx++;
      if (this.inputIdx >= this.seq.length) {
        this.roundsDone++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'windchime round' });
        if (this.roundsDone >= 5) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'windchime codebreaker - five rounds' });
          this.game.hud.toast('CODE CRACKED', `+${PAY.score} dollars - five rounds`);
          this.game.bus.emit('mission', { kind: 'pass', id: 'windchime-codebreaker' });
          this.stop();
          return;
        }
        if (this.roundsDone === 3) {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'windchime codebreaker - three rounds' });
          this.game.hud.toast('THREE ROUNDS', `+${PAY.job} dollars - keep listening`);
        } else {
          this.game.hud.toast('ROUND DONE', `+${PAY.petty} dollars - one more bell next time`);
        }
        this.replay = false;
        this.phase = 'pause';
        this.pauseT = 1.1;
      }
    } else {
      this.mistakes++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.inputIdx = 0;
      this.replay = true;
      this.phase = 'pause';
      this.pauseT = 1.2;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5, position: this.game.player.position });
      this.game.hud.toast('WRONG BELL', '-10 seconds - listen again');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private placeBell(i: number) {
    _q.setFromAxisAngle(_up, 0);
    const swing = this.swing[i];
    if (swing > 0.01) _q.setFromAxisAngle(_p.set(0, 0, 1), Math.sin(swing * 12) * 0.16 * swing);
    _m.compose(_p.set(CX + BELL_X[i], this.gy + 4.35, CZ), _q, _s.set(BELL_R[i] / 0.58, 1, BELL_R[i] / 0.58));
    this.bells.setMatrixAt(i, _m);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Bell swing + flash decay (only touch the batch while a bell is ringing).
    for (let i = 0; i < 5; i++) {
      if (this.swing[i] > 0.01 || this.flash[i] > 0) {
        this.swing[i] = Math.max(0, this.swing[i] - d * 2.2);
        this.placeBell(i);
        if (this.flash[i] > 0) {
          this.flash[i] = Math.max(0, this.flash[i] - d * 2.4);
          if (this.flash[i] === 0) this.glows.setColorAt(i, _c.setHex(0x333333));
        }
      }
    }
    if (dx * dx + dz * dz < 14400) for (const l of this.listeners) l.update(d);
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'windchime-start', x: CX, y: this.gy + 1, z: CZ, r: 7, priority: 3,
            label: `Play the chimes - ${PAY.petty} dollars`,
            act: () => this.start(),
          });
          this.setHud('CHIMES - open 09:00-18:00');
        } else this.setHud('');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', 'The chimes fall silent');
      this.game.bus.emit('mission', { kind: 'fail', id: 'windchime-codebreaker' });
      this.stop();
      return;
    }
    if (this.phase === 'listen') {
      this.playT -= d;
      if (this.playT <= 0) {
        if (this.playIdx < this.seq.length) {
          this.ringBell(this.seq[this.playIdx]);
          this.playIdx++;
          this.playT = 0.78;
        } else {
          this.phase = 'input';
          this.inputIdx = 0;
          this.sel = this.seq[0];
        }
      }
    } else if (this.phase === 'pause') {
      this.pauseT -= d;
      if (this.pauseT <= 0) {
        if (this.replay) { this.phase = 'listen'; this.playIdx = 0; this.playT = 0.8; }
        else this.newRound();
      }
    } else {
      // Input: A/D (or stick) picks a bell, hold E rings it. Phones tap a bell offer.
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax !== 0) {
        this.selT -= d;
        if (this.selT <= 0) {
          this.sel = (this.sel + (ax > 0 ? 1 : -1) + 5) % 5;
          this.selT = 0.2;
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.25 });
        }
      }
      if (this.game.input.down('KeyE')) {
        this.ringT -= d;
        if (this.ringT <= 0) { this.onPlayerRing(this.sel); this.ringT = 0.45; }
      }
      if (!this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        for (let i = 0; i < 5; i++) {
          if ((p.x - (CX + BELL_X[i])) ** 2 + (p.z - CZ) ** 2 < 1.32) {
            (this.game as any).interact?.offer({
              id: `windchime-bell-${i}`, x: CX + BELL_X[i], y: this.gy + 1, z: CZ, r: 1.15, priority: 5,
              label: `Bell ${i + 1} - ${this.inputIdx + 1}/${this.seq.length}`,
              act: () => this.onPlayerRing(i),
            });
          }
        }
      }
    }
    const phase = this.phase === 'listen' ? 'Listen...' : this.phase === 'pause' ? 'Again...' : `Bell ${this.sel + 1} - ${this.inputIdx}/${this.seq.length}`;
    this.setHud(`CHIMES Round ${this.roundsDone + 1} - ${phase} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, phase: this.phase, round: this.roundsDone + 1, seqLen: this.seq.length, inputIdx: this.inputIdx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), mistakes: this.mistakes, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.bells?.dispose();
    this.glows?.dispose();
    this.ringH?.remove();
    this.hud?.remove();
    delete (this.game as any).windchimeCodebreaker;
  }
}
