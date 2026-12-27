import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -480, CZ = 100; // pavement of street x = -492, ground y 0, flat
const NEAR = 300;
const FIRST = 25; // first set soon after load, then every 5 real minutes
const EVERY = 300;
const BEAT = 2; // one downbeat every 2 s
const WINDOW = 0.65; // act lands within this many seconds of a downbeat
const GOAL = 6; // beats pay the job bonus
const ACCENT = 0xff5aa0;

const SPOTS: Array<[number, number]> = [
  [-478.37, 101.63], [-481.63, 101.63], [-481.63, 98.37], [-478.37, 98.37],
];

export class RustDocksGateDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private dancers: CharacterModel[] = [];
  private ring: InstHandle | null = null;
  private speakerGeo: THREE.BufferGeometry | null = null;
  private trimGeo: THREE.BufferGeometry | null = null;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff5aa0', size: 8 };
  private live = false;
  private timeLeft = 0;
  private beats = 0;
  private joined = false;
  private beatStart = 0;
  private nextAuto = 0;
  private checkT = 0;

  constructor(private game: Game) {
    (game as any).rustDocksGateDance = this;
    this.group.name = 'rust-docks-gate-dance';
    this.runGroup.name = 'rust-docks-gate-dance-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildKit();
    this.buildCrew();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3.2, color: ACCENT, owner: this.runGroup, visible: false });
    this.nextAuto = this.game.time + FIRST;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  busy(): boolean { return this.live; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildStatic() {
    props.add(this.group, 'neon', { x: -474.6, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DANCE', color: ACCENT });
    props.add(this.group, 'lamp', { x: -482.4, z: CZ - 6, color: 0xffd98a });
    props.add(this.group, 'stall', { x: -477.5, z: CZ + 7, rotY: -Math.PI / 2, text: 'GATE\nDANCE', color: ACCENT });
  }

  private buildKit() {
    // Speaker stack: two merged meshes (cabinet bodies + glowing trim), on the pavement east of the road.
    const sx = -482.4, sz = CZ - 2.5;
    const bodies: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); bodies.push(g);
    };
    add(1.15, 0.22, 0.95, sx, 0.11, sz); // foot
    add(1.05, 1.35, 0.85, sx, 0.9, sz); // lower cabinet
    add(0.95, 1.15, 0.8, sx, 2.28, sz); // upper cabinet
    add(0.8, 0.35, 0.7, sx, 3.02, sz); // horn box
    this.speakerGeo = mergeGeometries(bodies, false);
    bodies.forEach((g) => g.dispose());
    if (this.speakerGeo) {
      const stack = new THREE.Mesh(this.speakerGeo, mats.std({ color: 0x1c2026, roughness: 0.55, metalness: 0.45 }));
      stack.castShadow = false; stack.receiveShadow = true;
      this.runGroup.add(stack);
    }
    const trims: THREE.BufferGeometry[] = [];
    const trim = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); trims.push(g);
    };
    trim(1.08, 0.07, 0.88, sx, 1.62, sz); // stripe between cabinets
    trim(0.98, 0.07, 0.83, sx, 2.9, sz);
    trim(0.62, 0.5, 0.06, sx + 0.44, 2.28, sz + 0.42); // facing grille
    this.trimGeo = mergeGeometries(trims, false);
    trims.forEach((g) => g.dispose());
    if (this.trimGeo) {
      const glow = new THREE.Mesh(this.trimGeo, mats.basic({ color: ACCENT }));
      glow.castShadow = false;
      this.runGroup.add(glow);
    }
  }

  private buildCrew() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.13 + i * 0.11));
      const [x, z] = SPOTS[i];
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.runGroup.add(m.object);
      this.dancers.push(m);
    }
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.timeLeft = 60 + Math.floor(Math.random() * 31); // 60-90 s
    this.beats = 0;
    this.joined = false;
    this.beatStart = this.game.time;
    this.checkT = 0;
    this.runGroup.visible = true;
    this.ring?.setVisible(true);
    for (const d of this.dancers) { try { d.play('dance', 0.1); } catch { /* clip optional */ } }
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-gate-dance', text: 'Dance the downbeat' });
    this.game.hud.toast('GATE DANCE', 'Crew is live - hold on the beat');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() {
    if (!this.live) return;
    this.live = false;
    this.cleanup();
    this.game.bus.emit('mission', { kind: 'abandon', id: 'rust-docks-gate-dance' });
    this.nextAuto = this.game.time + EVERY;
  }

  private cleanup() {
    this.runGroup.visible = false;
    this.ring?.setVisible(false);
    for (const d of this.dancers) { try { d.play('idle', 0.15); } catch { /* clip optional */ } }
    this.setHud('');
  }

  private attemptBeat() {
    if (!this.live || this.disposed) return;
    const phase = (this.game.time - this.beatStart) % BEAT;
    const dist = Math.min(phase, BEAT - phase);
    if (dist <= WINDOW) {
      this.joined = true;
      this.beats++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'danced the downbeat' });
      this.game.hud.toast('ON THE BEAT', `+${PAY.petty} dollars - ${this.beats}/${GOAL}`);
      this.ring?.setColor(0x3cdc5a);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.beats >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'gate dance six beats' });
        this.game.hud.toast('CREW SET', `Six beats +${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-gate-dance' });
        this.live = false;
        this.cleanup();
        this.nextAuto = this.game.time + EVERY;
      }
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('MISSED BEAT', 'Between bars - minus 10s');
      this.ring?.setColor(0xff4433);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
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
    if (!this.live) {
      if (this.game.time >= this.nextAuto) this.start();
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }
    // 1 Hz beat check only while live: ring flashes as a downbeat comes due.
    this.checkT += d;
    if (this.checkT >= 1) {
      this.checkT = 0;
      const phase = (this.game.time - this.beatStart) % BEAT;
      if (phase < 1) { this.ring?.setColor(ACCENT); this.ring?.set(CX, 0.06, CZ, 3.4); }
      else { this.ring?.setColor(0x7a3a55); this.ring?.set(CX, 0.06, CZ, 3.0); }
    }
    const pp = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle &&
        (pp.x - CX) ** 2 + (pp.z - CZ) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-gate-dance', x: CX, y: 1, z: CZ, r: 4.5, priority: 5, hold: BEAT,
        label: this.joined ? `Dance the beat - +${PAY.petty} dollars` : `Join the crew - hold on the beat`,
        act: () => this.attemptBeat(),
      });
    }
    if (dx * dx + dz * dz < 14400) for (const dancer of this.dancers) dancer.update(d);
    this.setHud(`GATE DANCE ${this.beats}/${GOAL} - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return { active: this.live, visible: this.group.visible, beats: this.beats, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; this.cleanup(); }
    for (const dancer of this.dancers) this.runGroup.remove(dancer.object);
    this.dancers.length = 0;
    this.speakerGeo?.dispose(); this.speakerGeo = null;
    this.trimGeo?.dispose(); this.trimGeo = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).rustDocksGateDance;
  }
}
