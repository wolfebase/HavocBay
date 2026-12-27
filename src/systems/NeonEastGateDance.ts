/**
 * S4350 Neon east dance - a dance crew by the east gate at 392, 12 (pavement
 * south of street z = 0, ground y 0). The beat is the gate: dancers only hit
 * a move on the downbeat, so you join on the beat, not between bars.
 * Auto-starts every 5 real minutes, lasts 60-90 s. Hold the join offer on a
 * downbeat every 2 s for PAY.petty; a missed beat costs 10 s; 6 beats bank
 * PAY.job. Crowd and kit appear only while a set is live; lanes stay free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 392, CZ = 12;
const NEAR = 300, PED_NEAR = 120;
const NEED = 6, PENALTY_S = 10, REPEAT_S = 300, BEAT_S = 2;
const PINK = 0xff2d9a, CYAN = 0x22d8ff, WARM = 0xffe6b8, DARK = 0x1b1e26;
const _c = new THREE.Color();

function tinted(g: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  _c.setHex(color);
  for (let i = 0; i < n; i++) { arr[i * 3] = _c.r; arr[i * 3 + 1] = _c.g; arr[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
function part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}
function horn(parts: THREE.BufferGeometry[], rTop: number, rBot: number, h: number, x: number, y: number, z: number, color: number) {
  const g = new THREE.CylinderGeometry(rTop, rBot, h, 10);
  g.rotateZ(Math.PI / 2);
  g.translate(x, y, z);
  parts.push(tinted(g, color));
}

export class NeonEastGateDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring!: InstHandle;
  private dancers: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d9a', size: 9 };
  private boardMat = mats.unique({ color: 0x111111, emissive: PINK, emissiveIntensity: 1.6 });
  private myGeos: THREE.BufferGeometry[] = [];
  private speaker: THREE.Mesh | null = null;
  private active = false;
  private timeLeft = 0;
  private beats = 0;
  private onBeat = false;
  private wasBeat = false;
  private hzAcc = 0;
  private nextAuto = 0;
  private nextWork = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).neonEastGateDance = this;
    this.group.name = 'neon-east-gate-dance';
    this.liveGroup.name = 'neon-east-gate-dance-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    this.nextAuto = game.time + 15;
    this.buildSpeaker();
    // Rest kit: the DANCE neon and chalk ring stay up so the gate reads at any hour.
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: CYAN, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 4.5, text: 'DANCE', color: PINK, rotY: Math.PI });
    // Live kit only: lamp, stall and speaker on the pavement, east of the ring.
    props.add(this.liveGroup, 'lamp', { x: CX + 7, z: CZ - 1 });
    props.add(this.liveGroup, 'stall', { x: CX - 7, z: CZ + 4, text: 'BEATS', color: CYAN, rotY: 0.5 });
    for (let i = 0; i < 4; i++) {
      try {
        const a = (i / 4) * Math.PI * 2 + 0.4;
        const x = CX + Math.cos(a) * 2.4, z = CZ + Math.sin(a) * 2.4;
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.18 + i * 0.17));
        m.object.position.set(x, 0, z);
        m.object.rotation.y = Math.atan2(CX - x, CZ - z);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.liveGroup.add(m.object);
        this.dancers.push(m);
      } catch { /* crew member missing: the circle still turns */ }
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8e0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  private buildSpeaker() {
    // One speaker stack, one merged mesh: plinth, twin cabs, horns, trim.
    const parts: THREE.BufferGeometry[] = [];
    const sx = CX + 6, sz = CZ + 1;
    part(parts, 1.7, 0.25, 1.5, sx, 0.12, sz, 0x14161c);
    part(parts, 1.15, 1.5, 1.05, sx, 1.0, sz, DARK);
    part(parts, 1.15, 1.5, 1.05, sx, 2.72, sz, 0x262a34);
    part(parts, 1.21, 0.1, 1.11, sx, 1.78, sz, PINK);
    part(parts, 1.21, 0.1, 1.11, sx, 3.5, sz, CYAN);
    horn(parts, 0.34, 0.38, 0.18, sx + 0.55, 0.85, sz, 0x0b0c0f);
    horn(parts, 0.26, 0.3, 0.18, sx + 0.55, 1.3, sz, 0x0b0c0f);
    horn(parts, 0.34, 0.38, 0.18, sx + 0.55, 2.55, sz, 0x0b0c0f);
    horn(parts, 0.22, 0.26, 0.18, sx + 0.55, 3.05, sz, 0x0b0c0f);
    part(parts, 0.08, 0.3, 0.5, sx + 0.55, 1.0, sz, WARM);
    part(parts, 0.08, 0.3, 0.5, sx + 0.55, 2.72, sz, WARM);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.speaker = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.speaker.castShadow = false;
    this.speaker.receiveShadow = true;
    this.speaker.userData.hero = true;
    this.liveGroup.add(this.speaker);
    const boardGeo = new THREE.BoxGeometry(0.06, 0.7, 1.1);
    this.myGeos.push(boardGeo);
    const board = new THREE.Mesh(boardGeo, this.boardMat);
    board.position.set(sx + 0.6, 1.9, sz);
    board.castShadow = false;
    this.liveGroup.add(board);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, beats: this.beats, onBeat: this.onBeat, timeLeft: Math.ceil(this.timeLeft), busy: this.busy() };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed || this.game.dead) return;
    this.active = true;
    this.nextAuto = this.game.time + REPEAT_S;
    this.timeLeft = 60 + Math.floor(Math.random() * 31);
    this.beats = 0;
    this.onBeat = false;
    this.wasBeat = false;
    this.hzAcc = 0;
    this.nextWork = 0;
    this.liveGroup.visible = true;
    for (const m of this.dancers) try { m.play('dance', 0); } catch { /* clip not ready */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-east-gate-dance', text: 'Neon east gate dance - join on the downbeat' });
    this.game.hud.toast('DANCE CREW', `${NEED} beats on the downbeat, ${Math.ceil(this.timeLeft)}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'The set wound down'); }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.onBeat = false;
    this.wasBeat = false;
    this.liveGroup.visible = false;
    this.setHud('');
    for (const m of this.dancers) try { m.play('idle', 0); } catch { /* clip not ready */ }
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Neon east gate dance set' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-east-gate-dance', text: 'Dance set banked' });
      this.game.hud.toast('SET BANKED', `${NEED} downbeats - +${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-east-gate-dance', text: why });
      this.game.hud.toast('SET OVER', why);
    }
  }

  private join() {
    if (!this.active || this.game.time < this.nextWork) return;
    this.nextWork = this.game.time + BEAT_S;
    if (this.onBeat) {
      this.beats++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'downbeat dance' });
      this.game.hud.toast('ON THE BEAT', `${this.beats} of ${NEED} - +${PAY.petty} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.beats >= NEED) this.endRun(true, '');
    } else {
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast('OFF THE BEAT', `Hold on the downbeat, not between bars - -${PENALTY_S}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.endRun(false, `Off-beat joins used up the set at ${this.beats} of ${NEED}`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }

    if (!this.active && this.game.time >= this.nextAuto && !this.game.dead) this.start();

    // Beat check at 1 Hz only while live: downbeat is the first half of each 2 s bar.
    if (this.active) {
      this.hzAcc += d;
      if (this.hzAcc >= 1) {
        this.hzAcc = 0;
        const phase = (this.game.time % BEAT_S) / BEAT_S;
        this.onBeat = phase < 0.5;
        if (this.onBeat && !this.wasBeat) {
          this.ring.setColor(PINK);
          this.boardMat.emissiveIntensity = 3.2;
          if (this.speaker) this.speaker.scale.set(1.06, 1.03, 1.06);
          for (const m of this.dancers) { m.object.position.y = 0.12; m.object.rotation.y += 0.35; }
          if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR) {
            (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
          }
        } else if (!this.onBeat) {
          this.ring.setColor(CYAN);
          this.boardMat.emissiveIntensity = 1.1;
          if (this.speaker) this.speaker.scale.set(1, 1, 1);
          for (const m of this.dancers) m.object.position.y = 0;
        }
        this.wasBeat = this.onBeat;
      }
      this.timeLeft -= d;
      this.game.frameBlips.push(this.blip);
      if (this.timeLeft <= 0) { this.endRun(false, `Time ran out at ${this.beats} of ${NEED}`); return; }
      if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < PED_NEAR * PED_NEAR) {
        for (const m of this.dancers) m.update(d);
      }
    } else {
      this.onBeat = false;
      this.wasBeat = false;
      this.boardMat.emissiveIntensity = 1.4 + Math.sin(this.game.time * 3) * 0.5;
    }

    const p = this.game.player?.position;
    if (!p || this.game.dead) { this.setHud(''); return; }
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 49 || this.game.player.vehicle) { this.setHud(''); return; }

    if (!this.active) {
      (this.game as any).interact?.offer({
        id: 'neon-east-gate-dance', x: CX, y: 1, z: CZ, r: 7, priority: 8,
        label: `Start the dance crew - ${NEED} downbeats, +${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud('DANCE CREW - HOLD ON THE DOWNBEAT');
      return;
    }
    (this.game as any).interact?.offer({
      id: 'neon-east-gate-dance-join', x: CX, y: 1, z: CZ, r: 7, priority: 8, hold: BEAT_S,
      label: this.onBeat ? `Dance - ON THE BEAT ${this.beats + 1}/${NEED} - +${PAY.petty}` : `Dance - OFF BEAT ${this.beats + 1}/${NEED} - -${PENALTY_S}s`,
      act: () => this.join(),
    });
    this.setHud(`${this.beats}/${NEED} ON THE BEAT - ${Math.ceil(this.timeLeft)}s - ${this.onBeat ? 'DOWNBEAT' : 'BETWEEN BARS'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.dancers.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.boardMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).neonEastGateDance;
  }
}
