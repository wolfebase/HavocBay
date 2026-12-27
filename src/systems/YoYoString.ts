import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 93, CZ = -2468;
const NEAR = 300;
const SESSION = 240;
const GOAL = 8;
const BEAT = 0.625; // 96 bpm
const BEAT_WIN = 0.15;
const MAX_HOLD = 4.0;
const PAD_R = 3.2;
const SPIN = 14;
const _hand = new THREE.Vector3();

export class YoYoString implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private gy = 106.3;
  private disposed = false;
  private running = false;
  private mode: 'ready' | 'dropping' | 'held' | 'rising' | 'fallen' = 'ready';
  private timeLeft = 0;
  private beatClock = 0;
  private tricks = 0;
  private slackCount = 0;
  private phoneHeld = false;
  private prevHeld = false;
  private dropT = 0;
  private riseT = 0;
  private fallT = 0;
  private holdT = 0;
  private theta = 0;
  private lap = 0;
  private fromX = 0; private fromY = 0; private fromZ = 0;
  private yoyo!: THREE.Mesh;
  private yoyoGeo!: THREE.BufferGeometry;
  private drumMat!: THREE.MeshStandardMaterial;
  private drumGeo!: THREE.BufferGeometry;
  private stringLine!: THREE.Line;
  private stringGeo!: THREE.BufferGeometry;
  private stringMat!: THREE.LineBasicMaterial;
  private ringH!: InstHandle;
  private crowd: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private lastBeat = false;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).yoYoString = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep default */ }
    this.group.name = 'yo-yo-string';
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    const gy = this.gy;
    // Wooden pad: low cylinder + rim, merged, plus a centre marker post.
    const padParts: THREE.BufferGeometry[] = [];
    const pad = new THREE.CylinderGeometry(PAD_R + 0.9, PAD_R + 1.05, 0.18, 24).toNonIndexed();
    pad.translate(CX, gy + 0.09, CZ); padParts.push(pad);
    const rim = new THREE.TorusGeometry(PAD_R + 0.85, 0.09, 8, 28).toNonIndexed();
    rim.rotateX(Math.PI / 2); rim.translate(CX, gy + 0.2, CZ); padParts.push(rim);
    const geo = mergeGeometries(padParts, false);
    padParts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.look('wood'));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Beat drum: body + head, pulsing emissive head material.
    this.drumGeo = new THREE.CylinderGeometry(0.85, 0.95, 1.1, 18).toNonIndexed();
    this.drumMat = mats.unique({ color: 0x8a3a1a, roughness: 0.7, emissive: 0xff7722, emissiveIntensity: 0.15 });
    const drum = new THREE.Mesh(this.drumGeo, this.drumMat);
    drum.position.set(CX, gy + 0.55, CZ - 5.2);
    drum.castShadow = false; drum.receiveShadow = true;
    this.group.add(drum);
    this.myGeos.push(this.drumGeo);
    // Drum head disc.
    const headGeo = new THREE.CircleGeometry(0.78, 18).rotateX(-Math.PI / 2);
    this.myGeos.push(headGeo);
    const head = new THREE.Mesh(headGeo, mats.basic({ color: 0xe8d8b0 }));
    head.position.set(CX, gy + 1.11, CZ - 5.2);
    this.group.add(head);
    // Yo-yo: two discs + hub merged into ONE mesh.
    const d1 = new THREE.CylinderGeometry(0.17, 0.17, 0.05, 20).toNonIndexed(); d1.translate(0, 0.055, 0);
    const d2 = new THREE.CylinderGeometry(0.17, 0.17, 0.05, 20).toNonIndexed(); d2.translate(0, -0.055, 0);
    const hub = new THREE.CylinderGeometry(0.06, 0.06, 0.16, 10).toNonIndexed();
    const yoGeo = mergeGeometries([d1, d2, hub], false);
    d1.dispose(); d2.dispose(); hub.dispose();
    if (yoGeo) {
      this.myGeos.push(yoGeo);
      this.yoyoGeo = yoGeo;
      this.yoyo = new THREE.Mesh(yoGeo, mats.std({ color: 0xffd23f, roughness: 0.35, metalness: 0.5 }));
      this.yoyo.castShadow = false;
      this.group.add(this.yoyo);
    }
    // String: 2-point line, updated only while dropping / held / rising.
    this.stringGeo = new THREE.BufferGeometry();
    this.stringGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.stringMat = new THREE.LineBasicMaterial({ color: 0xffffff });
    this.stringLine = new THREE.Line(this.stringGeo, this.stringMat);
    this.stringLine.frustumCulled = false;
    this.group.add(this.stringLine);
    this.ringH = inst.add('ring', { x: CX, y: gy + 0.24, z: CZ, scale: PAD_R + 0.9, color: 0xffd23f, owner: this.group });
    props.add(this.group, 'stage', { x: CX + 7.5, y: gy, z: CZ - 4, rotY: -0.35, text: 'YO-YO', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX - 8, y: gy, z: CZ + 4.5, rotY: 0.4, text: 'YO-YO\nSTRING', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 6.5, y: gy, z: CZ + 5.5 });
    props.add(this.group, 'floodlight', { x: CX - 6.5, y: gy, z: CZ - 5.5, rotY: 0.6, color: 0xffd23f });
    props.add(this.group, 'sign', { x: CX, y: gy + 1.6, z: CZ + 5.6, text: 'YO-YO\nSTRING', color: 0xffd23f });
    // 4 crowd members watching the pad.
    const spots: Array<[number, number]> = [[-4.6, 4.2], [4.6, 4.2], [-4.6, -4.2], [4.6, -4.2]];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(CX + spots[i][0], gy, CZ + spots[i][1]);
      m.object.rotation.y = Math.atan2(-spots[i][0], -spots[i][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crowd.push(m);
    }
    this.resetYoYo();
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 19;
  }

  private handPos(out: THREE.Vector3) {
    const p = this.game.player.position;
    const f = this.game.player.facing || 0;
    return out.set(p.x + Math.sin(f) * 0.45, p.y + 1.4, p.z + Math.cos(f) * 0.45);
  }

  private resetYoYo() {
    this.mode = 'ready';
    this.dropT = 0; this.riseT = 0; this.holdT = 0; this.lap = 0;
    this.phoneHeld = false; this.prevHeld = false;
    if (this.yoyo) this.yoyo.position.set(CX, this.gy + 0.35, CZ);
    if (this.stringLine) this.stringLine.visible = false;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'yo-yo string')) {
      this.game.hud.toast('SHORT ON CASH', `${PAY.petty} dollars to play`);
      return;
    }
    this.running = true;
    this.tricks = 0; this.slackCount = 0;
    this.timeLeft = SESSION; this.beatClock = 0;
    this.resetYoYo();
    this.game.bus.emit('mission', { kind: 'start', id: 'yo-yo-string', text: 'Yo-Yo String' });
    this.game.hud.toast('YO-YO STRING', `Hold ${keyHint('E', true)} to drop it`);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.resetYoYo();
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private onBeat(): boolean {
    const phase = this.beatClock % BEAT;
    return phase < BEAT_WIN || phase > BEAT - BEAT_WIN;
  }

  private playSfx(file: string, vol = 0.5) {
    (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: vol, position: this.game.player.position });
  }

  private beginDrop() {
    const p = this.handPos(_hand);
    this.fromX = p.x; this.fromY = p.y; this.fromZ = p.z;
    this.theta = Math.atan2(p.x - CX, p.z - CZ);
    this.mode = 'dropping'; this.dropT = 0; this.holdT = 0; this.lap = 0;
    this.stringLine.visible = true;
    this.playSfx('drop_001.ogg', 0.45);
  }

  private beginRise() {
    const y = this.yoyo.position;
    this.fromX = y.x; this.fromY = y.y; this.fromZ = y.z;
    this.mode = 'rising'; this.riseT = 0;
  }

  private finishRise() {
    const beat = this.onBeat();
    if (beat) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'yo-yo on the beat' });
      if (this.lap >= 1) {
        this.tricks++;
        this.playSfx('confirmation_001.ogg', 0.55);
        this.game.hud.toast('TRICK BANKED', `${this.tricks}/${GOAL} - +${PAY.petty} dollars`);
        if (this.tricks >= GOAL) {
          const perfect = this.slackCount === 0;
          const amount = perfect ? PAY.score : PAY.job;
          this.game.bus.emit('cash', { amount, reason: perfect ? 'perfect yo-yo run' : 'yo-yo run' });
          this.game.hud.toast(perfect ? 'FLAWLESS RUN' : 'RUN COMPLETE', `+${amount} dollars`);
          this.game.bus.emit('mission', { kind: 'pass', id: 'yo-yo-string' });
          this.stop();
          return;
        }
      } else {
        this.playSfx('confirmation_001.ogg', 0.4);
        this.game.hud.toast('ON THE BEAT', `+${PAY.petty} dollars - walk it around for a trick`);
      }
    } else {
      this.playSfx('error_001.ogg', 0.4);
      this.game.hud.toast('OFF THE BEAT', 'Retrieve exactly on the drum');
    }
    this.mode = 'ready';
    this.stringLine.visible = false;
  }

  private goSlack() {
    this.slackCount++;
    const lost = takeUpTo(this.game, PAY.petty, 'slack yo-yo string');
    this.mode = 'fallen'; this.fallT = 0; this.phoneHeld = false;
    this.stringLine.visible = false;
    this.playSfx('error_001.ogg', 0.55);
    this.game.hud.toast('STRING WENT SLACK', lost > 0 ? `-${lost} dollars - dropped it` : 'The yo-yo dropped');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setString(from: THREE.Vector3, to: THREE.Vector3) {
    const attr = this.stringGeo.getAttribute('position') as THREE.BufferAttribute;
    const a = attr.array as Float32Array;
    a[0] = from.x; a[1] = from.y; a[2] = from.z;
    a[3] = to.x; a[4] = to.y; a[5] = to.z;
    attr.needsUpdate = true;
  }

  private updateYoYo(d: number, hand: THREE.Vector3) {
    if (!this.yoyo) return;
    if (this.mode === 'ready') {
      this.yoyo.position.set(hand.x, hand.y, hand.z);
      this.yoyo.rotation.x += d * 3;
    } else if (this.mode === 'dropping') {
      this.dropT += d / 0.9;
      const t = Math.min(1, this.dropT);
      const tx = CX + Math.sin(this.theta) * PAD_R, tz = CZ + Math.cos(this.theta) * PAD_R;
      this.yoyo.position.set(this.fromX + (tx - this.fromX) * t, this.fromY + (this.gy + 0.14 - this.fromY) * t, this.fromZ + (tz - this.fromZ) * t);
      this.yoyo.rotation.y += d * SPIN;
      this.setString(hand, this.yoyo.position);
      if (t >= 1) { this.mode = 'held'; this.holdT = 0; }
    } else if (this.mode === 'held') {
      this.holdT += d;
      const ax = this.game.input.axis('KeyA', 'KeyD');
      if (ax !== 0) {
        const step = ax * 1.9 * d;
        this.theta += step;
        this.lap += Math.abs(step) / (Math.PI * 2);
      }
      this.yoyo.position.set(CX + Math.sin(this.theta) * PAD_R, this.gy + 0.14, CZ + Math.cos(this.theta) * PAD_R);
      this.yoyo.rotation.y += d * SPIN;
      this.setString(hand, this.yoyo.position);
      if (this.holdT >= MAX_HOLD) this.goSlack();
    } else if (this.mode === 'rising') {
      this.riseT += d / 0.45;
      const t = Math.min(1, this.riseT);
      this.yoyo.position.set(this.fromX + (hand.x - this.fromX) * t, this.fromY + (hand.y - this.fromY) * t, this.fromZ + (hand.z - this.fromZ) * t);
      this.yoyo.rotation.x += d * SPIN * 2;
      this.setString(hand, this.yoyo.position);
      if (t >= 1) this.finishRise();
    } else if (this.mode === 'fallen') {
      this.fallT += d;
      this.yoyo.rotation.z = 1.2;
      if (this.fallT >= 2.2) { this.mode = 'ready'; this.yoyo.rotation.z = 0; }
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    // Beat pulse: drum + ring flash on every beat, even when idle.
    const prevPhase = this.beatClock % BEAT;
    this.beatClock += d;
    const phase = this.beatClock % BEAT;
    const justBeat = phase < prevPhase || phase < 0.05;
    const p0 = this.game.player.position;
    const playerClose = (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 400;
    if (justBeat && playerClose) this.playSfx('click_002.ogg', 0.18);
    const pulse = 1 - phase / BEAT;
    this.drumMat.emissiveIntensity = 0.15 + pulse * 1.1;
    const beatNow = this.onBeat();
    if (beatNow !== this.lastBeat) { this.lastBeat = beatNow; this.ringH.setColor(beatNow ? 0xffffff : 0xffd23f); }
    if (dx * dx + dz * dz < 14400) {
      for (const c of this.crowd) c.update(d);
    }
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81;
    if (!this.running) {
      if (this.open() && !this.game.player.vehicle && !this.game.dead && playerNear) {
        (this.game as any).interact?.offer({
          id: 'yo-yo-string', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3,
          label: `Yo-Yo String - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
        this.setHud('YO-YO STRING - open 10:00-19:00');
      } else this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
      if (this.yoyo) { this.yoyo.position.set(CX, this.gy + 0.35, CZ); this.yoyo.rotation.x += d * 3; }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.tricks}/${GOAL} tricks`);
      this.game.bus.emit('mission', { kind: this.tricks >= GOAL ? 'pass' : 'fail', id: 'yo-yo-string' });
      this.stop();
      return;
    }
    this.handPos(_hand);
    const hand = _hand;
    const holding = this.game.input.down('KeyE') || this.phoneHeld;
    if (this.mode === 'ready' && holding && !this.prevHeld && !this.game.player.vehicle && !this.game.dead) this.beginDrop();
    if ((this.mode === 'held' || this.mode === 'dropping') && !holding && this.prevHeld) this.beginRise();
    if (this.mode === 'dropping' && !holding && this.dropT < 0.3 && this.prevHeld) { this.mode = 'ready'; this.stringLine.visible = false; }
    this.prevHeld = holding;
    this.updateYoYo(d, hand);
    // Phone: tap to drop, tap again to retrieve (A/D stick walks it).
    if (!this.game.player.vehicle && !this.game.dead && playerNear) {
      if (this.mode === 'ready') {
        (this.game as any).interact?.offer({
          id: 'yo-yo-drop', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
          label: 'Drop the yo-yo', act: () => { if (!this.game.input.down('KeyE')) this.phoneHeld = true; },
        });
      } else if (this.mode === 'held') {
        (this.game as any).interact?.offer({
          id: 'yo-yo-retrieve', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
          label: this.onBeat() ? 'Retrieve - ON THE BEAT!' : 'Retrieve', act: () => { if (!this.game.input.down('KeyE')) this.phoneHeld = false; },
        });
      }
    }
    const beatMark = this.onBeat() ? 'BEAT!' : 'beat...';
    if (this.mode === 'held') {
      this.setHud(`${this.mode === 'held' ? beatMark : beatMark} TRICKS ${this.tricks}/${GOAL} LAP ${this.lap.toFixed(1)} ${Math.ceil(this.timeLeft)}s${this.holdT > MAX_HOLD - 1 ? ' - SLACK!' : ''}`);
    } else {
      this.setHud(`${beatMark} TRICKS ${this.tricks}/${GOAL} ${Math.ceil(this.timeLeft)}s - ${this.mode === 'ready' ? `hold ${keyHint('E', true)}` : this.mode}`);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, mode: this.mode, tricks: this.tricks, slack: this.slackCount, lap: this.lap, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.stringGeo) this.stringGeo.dispose();
    if (this.stringMat) this.stringMat.dispose();
    if (this.drumMat) this.drumMat.dispose();
    this.ringH.remove();
    this.hud?.remove();
    delete (this.game as any).yoYoString;
  }
}
