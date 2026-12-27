import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -71, CZ = 130;
const NEAR = 300;
const START_Z = 133.2;
const MOVE_TIME = 120;
const ROLLS_TO_WIN = 6;
const ROLL_STEP = 1.2;
const LEVEL = 0.22;
const DROP = 0.75;

export class PianoMoverHeist implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private rig = new THREE.Group();
  private piano = new THREE.Group();
  private bubble: THREE.Mesh;
  private bubbleMat = mats.uniqueBasic({ color: 0x7dff9a });
  private lampMat = mats.unique({ color: 0x3a2c10, emissive: 0xffc861, emissiveIntensity: 1.2, roughness: 0.4 });
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.45 });
  private ring: InstHandle;
  private lampPole: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private mover: CharacterModel | null = null;
  private van: Vehicle | null = null;
  private disposed = false;

  private active = false;
  private tilt = 0;
  private tiltV = 0;
  private rolls = 0;
  private timeLeft = 0;
  private drops = 0;
  private dropCool = 0;
  private nudgeCool = 0;
  private rigZ = START_Z;
  private targetZ = START_Z;
  private lastRingZ = START_Z;
  private lastLevel = true;

  constructor(private game: Game) {
    (game as any).pianoMoverHeist = this;
    this.group.name = 'piano-mover-heist';
    game.gfx.scene.add(this.group);
    this.buildScene();
    this.bubble = new THREE.Mesh(this.geo(new THREE.SphereGeometry(0.07, 12, 10)), this.bubbleMat);
    this.bubble.position.set(0, 1.04, 0.6);
    this.bubble.castShadow = false;
    this.rig.add(this.bubble);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.lampPole = inst.add('pole', { x: -72.6, y: 0, z: 126.5, sy: 1.5, color: 0x22262c, owner: this.group });
    const head = new THREE.Mesh(this.geo(new THREE.BoxGeometry(0.3, 0.16, 0.3)), this.lampMat);
    head.position.set(-72.6, 1.55, 126.5);
    head.castShadow = false;
    this.group.add(head);
    this.spawnVan();
    this.spawnMover();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'You went down - the piano stays put'); });
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.myGeos.push(g); return g; }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    if (rx) geo.rotateX(rx);
    if (ry) geo.rotateY(ry);
    if (rz) geo.rotateZ(rz);
    geo.translate(x, y, z);
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }

  private merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, this.mergedMat);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildScene() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 138, rotY: -Math.PI / 2, text: 'PIANO', color: 0xffd23f });
    props.add(this.group, 'stall', { x: -70, z: 138.5, rotY: -Math.PI / 2, text: 'PIANO MOVERS', color: 0x1f7a4d });
    props.add(this.group, 'sign', { x: -72.6, z: 138, rotY: -Math.PI / 2, text: 'LEVEL\nROLL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: -69.5, z: 124 });
    props.add(this.group, 'floodlight', { x: -72.6, z: 135.5, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: -69, z: 140.5, rotY: Math.PI / 2 });

    // Two-wheel dolly: green deck, dark steel rails, one brass level housing, two wheels.
    const d: THREE.BufferGeometry[] = [];
    this.part(d, new THREE.BoxGeometry(1.9, 0.14, 2.2), 0x1f7a4d, 0, 0.5, 0);
    this.part(d, new THREE.BoxGeometry(0.12, 0.12, 2.2), 0x22262c, -0.82, 0.42, 0);
    this.part(d, new THREE.BoxGeometry(0.12, 0.12, 2.2), 0x22262c, 0.82, 0.42, 0);
    this.part(d, new THREE.BoxGeometry(1.7, 0.1, 0.12), 0x22262c, 0, 0.34, 0.85);
    this.part(d, new THREE.BoxGeometry(1.7, 0.1, 0.12), 0x22262c, 0, 0.34, -0.85);
    this.part(d, new THREE.CylinderGeometry(0.32, 0.32, 0.2, 14), 0x111318, 0, 0.32, 0.85, 0, 0, Math.PI / 2);
    this.part(d, new THREE.CylinderGeometry(0.32, 0.32, 0.2, 14), 0x111318, 0, 0.32, -0.85, 0, 0, Math.PI / 2);
    this.part(d, new THREE.BoxGeometry(1.6, 0.08, 0.08), 0xc9a227, 0, 0.88, -1.15);
    this.part(d, new THREE.BoxGeometry(0.08, 0.36, 0.08), 0x22262c, -0.7, 0.7, -1.15);
    this.part(d, new THREE.BoxGeometry(0.08, 0.36, 0.08), 0x22262c, 0.7, 0.7, -1.15);
    this.part(d, new THREE.BoxGeometry(0.42, 0.12, 0.42), 0xc9a227, 0, 0.97, 0.6);
    const dolly = this.merged(d);
    if (dolly) this.rig.add(dolly);

    // Upright piano, black cabinet with gold trim, white keys, warm fallboard.
    const p: THREE.BufferGeometry[] = [];
    this.part(p, new THREE.BoxGeometry(1.45, 1.35, 0.62), 0x101016, 0, 0.68, 0);
    this.part(p, new THREE.BoxGeometry(1.52, 0.08, 0.68), 0xc9a227, 0, 1.4, 0);
    this.part(p, new THREE.BoxGeometry(0.05, 1.0, 0.5), 0xc9a227, 0.74, 0.68, 0);
    this.part(p, new THREE.BoxGeometry(1.3, 0.06, 0.18), 0xf5eeda, 0, 0.42, 0.38);
    this.part(p, new THREE.BoxGeometry(1.3, 0.3, 0.05), 0x8a5a2e, 0, 0.62, 0.34, -0.35, 0, 0);
    this.part(p, new THREE.BoxGeometry(0.1, 0.1, 0.1), 0x101016, -0.62, 0.05, -0.22);
    this.part(p, new THREE.BoxGeometry(0.1, 0.1, 0.1), 0x101016, 0.62, 0.05, -0.22);
    this.part(p, new THREE.BoxGeometry(0.1, 0.1, 0.1), 0x101016, -0.62, 0.05, 0.22);
    this.part(p, new THREE.BoxGeometry(0.1, 0.1, 0.1), 0x101016, 0.62, 0.05, 0.22);
    const body = this.merged(p);
    if (body) this.piano.add(body);
    this.piano.position.y = 0.57;
    this.rig.add(this.piano);
    this.rig.position.set(CX, 0, START_Z);
    this.group.add(this.rig);
  }

  private spawnVan() {
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(-70, 0.9, 117), 0, 0x1f7a4d);
      if ((v as any).input) (v as any).input.handbrake = true;
      this.van = v;
    } catch { this.van = null; }
  }

  private spawnMover() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(-69.2, 0, 127.6);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.mover = m;
    } catch { this.mover = null; }
  }

  private addHeat(h: number) {
    try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat is a bonus, not a gate */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.rolls = 0;
    this.drops = 0;
    this.timeLeft = MOVE_TIME;
    this.dropCool = 0;
    this.nudgeCool = 0;
    this.tilt = 0;
    this.tiltV = 0;
    this.rigZ = START_Z;
    this.targetZ = START_Z;
    this.game.bus.emit('mission', { kind: 'start', id: 'piano-mover-heist', text: 'Level roll: 6 rolls, bubble level only' });
    this.game.hud.toast('PIANO MOVE', 'Nudge the bubble level, then hold to roll');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop(ok: boolean, reason = '') {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (!ok) { this.rigZ = START_Z; this.targetZ = START_Z; }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'piano-mover-heist' });
    if (reason) this.game.hud.toast(ok ? 'PIANO BANKED' : 'PIANO MOVE FAILED', reason);
  }

  cancel() { this.stop(false, 'Move cancelled'); }
  abort() { this.stop(false, 'Move aborted'); }

  private level(): boolean { return Math.abs(this.tilt) <= LEVEL; }

  private nudge() {
    if (!this.active || this.nudgeCool > 0 || !this.tilt) return;
    this.nudgeCool = 0.6;
    this.tilt *= 0.5;
    this.tiltV -= Math.sign(this.tilt) * 0.45;
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.4 });
  }

  private roll() {
    if (!this.active) return;
    if (this.level()) {
      this.rolls++;
      this.targetZ = Math.max(124.6, this.targetZ - ROLL_STEP);
      this.tiltV += 0.12;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'level piano roll' });
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.5 });
      if (this.rolls >= ROLLS_TO_WIN) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'piano move banked' });
        this.game.hud.toast('PIANO BANKED', `+${PAY.job} dollars - six level rolls`);
        this.stop(true);
      } else {
        this.game.hud.toast('LEVEL ROLL', `${this.rolls}/${ROLLS_TO_WIN} - +${PAY.petty} dollars`);
      }
    } else {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.tiltV += Math.sign(this.tilt || 1) * 0.35;
      this.game.hud.toast('TILTED ROLL', '10 seconds lost - nudge it level first');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
    }
  }

  private drop() {
    this.dropCool = 5;
    this.drops++;
    this.timeLeft = Math.max(1, this.timeLeft - 10);
    this.addHeat(60);
    this.tilt *= 0.4;
    this.tiltV *= -0.2;
    this.game.hud.toast('PIANO DROPPED', '60 heat - 10 seconds lost');
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/impactWood_medium_001.ogg', { volume: 0.6 });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;

    // The bubble drifts on its own; nudge it level, then roll.
    this.tiltV += (-1.4 * this.tilt - 0.35 * this.tiltV + 0.85 * Math.sin(t * 0.6) + 0.45 * Math.sin(t * 1.7 + 1.3)) * d;
    this.tilt += this.tiltV * d;
    if (this.tilt > 1) { this.tilt = 1; this.tiltV = Math.min(0, this.tiltV); }
    if (this.tilt < -1) { this.tilt = -1; this.tiltV = Math.max(0, this.tiltV); }
    if (this.dropCool > 0) this.dropCool -= d;
    if (this.nudgeCool > 0) this.nudgeCool -= d;
    this.bubble.position.x = this.tilt * 0.07;
    this.bubble.position.z = 0.6 + this.tilt * 0.07;
    this.piano.rotation.z = -this.tilt * 0.3;
    const lvl = this.level();
    if (lvl !== this.lastLevel) {
      this.lastLevel = lvl;
      this.bubbleMat.color.setHex(lvl ? 0x7dff9a : 0xffc83d);
    }
    this.lampMat.emissiveIntensity = 1.2 + Math.sin(t * 2.2) * 0.6;
    if (this.rigZ !== this.targetZ) {
      const step = Math.sign(this.targetZ - this.rigZ) * 3 * d;
      this.rigZ += Math.abs(step) > Math.abs(this.targetZ - this.rigZ) ? this.targetZ - this.rigZ : step;
    }
    this.rig.position.set(CX, 0, this.rigZ);
    if (this.rigZ !== this.lastRingZ) { this.lastRingZ = this.rigZ; this.ring.set(CX, 0.06, this.rigZ, 3); }
    if (this.mover && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.mover.update(d);

    const p = this.game.player.position;
    const nearPiano = (p.x - CX) ** 2 + (p.z - this.rigZ) ** 2 < 20.25;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.stop(false, 'Out of time - the van drives off'); return; }
      if (Math.abs(this.tilt) > DROP && this.dropCool <= 0) this.drop();
      this.setHud(`PIANO ${this.rolls}/${ROLLS_TO_WIN} - ${Math.ceil(this.timeLeft)}s - ${lvl ? 'LEVEL - hold to roll' : 'TILTED - nudge it'}`);
      if (!this.game.dead && !this.game.player.vehicle && nearPiano) {
        (this.game as any).interact?.offer({
          id: 'piano-move-roll', x: CX, y: 1, z: this.rigZ, r: 4.5, priority: 5, hold: 1,
          label: `Roll piano ${this.rolls + 1}/${ROLLS_TO_WIN} - hold - +${PAY.petty} dollars`,
          act: () => this.roll(),
        });
        if (!lvl) {
          (this.game as any).interact?.offer({
            id: 'piano-move-nudge', x: CX, y: 1, z: this.rigZ, r: 4.5, priority: 6,
            label: 'Nudge the dolly level',
            act: () => this.nudge(),
          });
        }
      }
    } else {
      this.setHud('');
      if (!this.game.dead && !this.game.player.vehicle && nearPiano) {
        (this.game as any).interact?.offer({
          id: 'piano-move-start', x: CX, y: 1, z: START_Z, r: 4.5, priority: 4,
          label: `Start piano move - ${MOVE_TIME}s, 6 level rolls`,
          act: () => this.start(),
        });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      tilt: Number(this.tilt.toFixed(3)),
      level: this.level(),
      rolls: this.rolls,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      drops: this.drops,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    this.ring.remove();
    this.lampPole.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.bubbleMat.dispose();
    this.lampMat.dispose();
    delete (this.game as any).pianoMoverHeist;
  }
}
