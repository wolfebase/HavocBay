/**
 * S2362 - Surf School Shift, now riding real waves (was S678 wax drills).
 * At the surf shack (262, -41; game.surfschool's room at 41, 369 is consulted
 * with ?. for flavour) an interact.offer starts a 3-minute shift: catch 3
 * waves on a training break south of the shack. A student ped rides the one
 * board; the player steers the board line with A/D (stick on phones) to stay
 * in the moving swell, then holds E (or the prompt) to stand up. Staying in
 * the swell for 3 s + standing banks PAY.job per wave; a wipeout costs the
 * wave and the ped paddles back. A wipeout-free shift pays PAY.score and the
 * student's skill rises, so the next shift starts on a bigger, faster wave.
 * Boats are a separate system (game.boats, Boat.ts: no land 'boat' kind in
 * VEHICLE_SPECS), so this shift uses no boat and no diet of its own.
 * Perf: one board, at most 4 peds, no new lights, one merged lane kit.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const SX = 262, SZ = -41;            // surf shack (show spot)
const LAUNCH_Z = -46, END_Z = -70;   // ride lane: south from the shack
const BLOCK_SECONDS = 180;
const RIDE_SECONDS = 3;              // time in the swell before standing
const CATCH_SPEED = 6;               // m/s the wave face travels
const PADDLE_SECONDS = 3;
const WAVES_TO_WIN = 3;
const NEAR = 300;
const STUDENTS = 4;
const BOARD_COLOURS = [0xff5a3a, 0x35c1c9, 0xffd23f, 0xf15bb5];
const RACK_X = (i: number) => SX - 3.6 + i * 2.4;
const QUEUE_X = (i: number) => SX - 3.6 + i * 2.4;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}

type Phase = 'idle' | 'catch' | 'ride' | 'stand' | 'paddle';

export class SurfSchoolShift implements System {
  static anchor = { x: SX, z: SZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // sand/water sheets, buoys and wave: run-only
  private ring!: InstHandle;
  private swellMark!: InstHandle;
  private boardMark!: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#14a8a0', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: Phase = 'idle';
  private idx = 0;            // current student / rider ped
  private rides = 0;          // waves banked this shift
  private wipeouts = 0;
  private timeLeft = 0;
  private waveZ = -38;        // wave face position (catch phase)
  private rideT = 0;          // time in the swell this wave
  private offset = 0;         // rider x offset from lane centre
  private offsetVel = 0;
  private badT = 0;           // time spent out of the swell
  private standHold = 0;      // time E has been held while standing
  private paddleT = 0;
  private shifts = 0;
  private skill = 0;          // 0..5, persisted: bigger / faster next wave
  private peds: CharacterModel[] = [];
  private board!: THREE.Mesh;
  private boardMat = mats.unique({ color: 0xff5a3a, roughness: 0.4, emissive: 0xff5a3a, emissiveIntensity: 0.25 });
  private wave!: THREE.Mesh;
  private waveMat = mats.unique({ color: 0x35c1c9, roughness: 0.35, emissive: 0x1f7f9e, emissiveIntensity: 0.35, transparent: true, opacity: 0.85 });

  constructor(private game: Game) {
    (game as any).surfSchoolShift = this;
    this.group.name = 'surf-school-shift';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'surf-shift-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.loadSkill();
    this.buildShack();
    this.buildLane();
    this.board = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.1, 2.3), this.boardMat);
    this.board.name = 'shift-board'; this.board.castShadow = false; this.board.visible = false;
    this.group.add(this.board);
    // curved wave face, bent once at build time, then only moved
    const wg = new THREE.PlaneGeometry(11, 9, 12, 6);
    const pos = wg.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / 9 + 0.5; // 0..1 along the face
      pos.setZ(i, Math.sin(t * Math.PI) * 1.1 - 0.4);
      pos.setY(i, t * 9 - 4.5 + Math.sin(t * Math.PI) * 0.6);
    }
    wg.computeVertexNormals();
    this.wave = new THREE.Mesh(wg, this.waveMat);
    this.wave.name = 'shift-wave'; this.wave.castShadow = false; this.wave.rotation.y = Math.PI;
    this.wave.position.set(SX, 0.2, -38);
    this.wave.visible = false;
    this.runGroup.add(this.wave);
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2, color: 0x14a8a0, owner: this.group });
    this.swellMark = inst.add('ring', { x: SX, y: 0.08, z: LAUNCH_Z, scale: 1.6, color: 0x35c1c9, owner: this.group, visible: false });
    this.boardMark = inst.add('orb', { x: SX, y: 1.2, z: LAUNCH_Z, scale: 0.35, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8f0ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'surf-shift', name: 'SURF SHIFT', glyph: 'S', bg: '#0e6a7a',
        rows: () => [
          { t: 'Surf School Shift', s: this.active ? `Wave ${this.rides + 1}/${WAVES_TO_WIN} - ${Math.ceil(this.timeLeft)}s left` : `3 waves, skill ${this.skill}/5 - bigger waves as skill rises`, c: '#7fd8e8' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Each clean wave pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPeds();
  }

  private loadSkill() { try { this.skill = Math.max(0, Math.min(5, Number(JSON.parse(localStorage.getItem('havocbay-surf-skill') ?? '{}').skill) || 0)); } catch { /* first run */ } }
  private saveSkill() { try { localStorage.setItem('havocbay-surf-skill', JSON.stringify({ skill: this.skill })); } catch { /* private mode */ } }
  private sound(path: string) { try { (this.game as any).audio?.play(path, { volume: 0.5 }); } catch { /* optional */ } }
  /** swell centre: drifts sideways, faster and wider as the student's skill rises */
  private swellX(): number { return SX + Math.sin(this.game.time * (0.9 + this.skill * 0.14) + this.idx * 1.3) * (1.6 + this.skill * 0.45); }
  private tolerance(): number { return Math.max(1.2, 2.4 - this.skill * 0.2); }
  private riderY(z: number): number { return 0.18 + 0.12 * Math.sin(this.game.time * 2.2 + z * 0.4); }
  private placeRider(x: number, z: number, tumble = 0) {
    const ped = this.peds[this.idx];
    if (ped) { ped.object.position.set(x, this.riderY(z), z); ped.object.rotation.set(0, 0, tumble); }
    this.board.position.set(x, this.riderY(z) + 0.08, z); this.board.rotation.set(0, 0, tumble * 0.7);
  }

  private schoolInfo() {
    try { return (this.game as any).surfschool?.debug?.() ?? null; } catch { return null; }
  }

  private buildShack() {
    const parts: THREE.BufferGeometry[] = [];
    // open-sided shack: back wall, roof, posts, bench + 4 board racks
    part(parts, new THREE.BoxGeometry(12, 3, 0.15), 0x2e8a9a, SX, 1.5, SZ - 2.2);
    part(parts, new THREE.BoxGeometry(12.6, 0.12, 4.6), 0x8a5a34, SX, 3.15, SZ - 0.2);
    for (const dx of [-5.7, 5.7]) part(parts, new THREE.BoxGeometry(0.16, 3.1, 0.16), 0x5a3a20, SX + dx, 1.55, SZ + 0.4);
    part(parts, new THREE.BoxGeometry(11, 0.5, 1.1), 0x7a4e28, SX, 0.25, SZ + 0.9);
    for (let i = 0; i < STUDENTS; i++) {
      const x = RACK_X(i);
      part(parts, new THREE.BoxGeometry(0.3, 1.5, 1.6), 0x6a4522, x, 0.75, SZ - 1.8);
      part(parts, new THREE.BoxGeometry(0.5, 2.3, 0.12), BOARD_COLOURS[i], x + 0.35, 1.25, SZ - 1.8, 0.15);
      part(parts, new THREE.BoxGeometry(0.5, 2.3, 0.12), 0xf2f0e8, x - 0.35, 1.25, SZ - 1.8, -0.15);
    }
    part(parts, new THREE.BoxGeometry(2.2, 1.1, 0.1), 0x06222a, SX, 2.2, SZ - 2.05);
    part(parts, new THREE.CylinderGeometry(0.35, 0.35, 0.9, 10), 0xff5a3a, SX + 6.2, 0.45, SZ - 1.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.name = 'surf-shift-shack'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLane() {
    const parts: THREE.BufferGeometry[] = [];
    // Training break, run-only: sheets end at z -73, 9 m before the street z = -82.
    // Sand spans -44..-73, water -45..-72, launch strip at LAUNCH_Z.
    part(parts, new THREE.BoxGeometry(14, 0.12, 29), 0xdcc79a, SX, 0.06, -58.5);
    part(parts, new THREE.BoxGeometry(11, 0.14, 27), 0x2a6a78, SX, 0.09, -58.5);
    part(parts, new THREE.BoxGeometry(11, 0.12, 2.2), 0x2a6a78, SX, 0.11, LAUNCH_Z);
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.5, 0.7, 0.5), 0xff6a1a, SX - 6.5, 0.35, -48 - i * 5.5);
    for (let i = 0; i < 5; i++) part(parts, new THREE.BoxGeometry(0.5, 0.7, 0.5), 0xff6a1a, SX + 6.5, 0.35, -48 - i * 5.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.name = 'surf-shift-lane'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.runGroup.add(mesh);
    // Stays: canvas-and-wood stall, lamp, bench, crates.
    props.add(this.group, 'stall', { x: SX - 5, z: SZ + 2, rotY: 0.3, text: 'SURF SCHOOL', color: 0x14a8a0 });
    props.add(this.group, 'lamp', { x: SX + 7.5, z: SZ - 1 });
    props.add(this.group, 'bench', { x: SX - 8, z: SZ - 3, rotY: 0.2 });
    props.add(this.group, 'crates', { x: SX + 7.5, z: SZ - 5 });
  }

  private spawnPeds() {
    for (let i = 0; i < STUDENTS; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('beach', i % 2 === 1, () => 0.2 + i * 0.11)); } catch { /* default look */ }
      m.object.position.set(QUEUE_X(i), 0, SZ + 2.2);
      m.object.rotation.y = Math.PI;
      m.object.visible = false;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
    }
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - SX, p.z - SZ) > 7) { this.game.hud.toast('SURF SHIFT', 'Go to the surf shack first'); return; }
    this.active = true; this.idx = 0; this.rides = 0; this.wipeouts = 0;
    this.runGroup.visible = true; this.wave.visible = true;
    this.timeLeft = BLOCK_SECONDS;
    this.peds.forEach((m, i) => { m.object.position.set(QUEUE_X(i), 0, SZ + 2.2); m.object.rotation.y = Math.PI; m.object.visible = true; });
    this.board.visible = true;
    this.wave.scale.set(1, 1 + this.skill * 0.25, 1);
    this.nextWave();
    const info = this.schoolInfo();
    this.game.bus.emit('mission', { kind: 'start', id: 'surf-school-shift', text: `${WAVES_TO_WIN} waves, skill ${this.skill}/5 - ${info ? 'Tide & Tail is open' : 'shift live'}` });
    this.game.hud.toast('SURF SHIFT', `Catch ${WAVES_TO_WIN} waves - each clean ride pays ${PAY.job} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg');
  }

  private nextWave() {
    this.phase = 'catch'; this.waveZ = -38; this.offset = 0; this.offsetVel = 0; this.badT = 0; this.standHold = 0;
    this.blip.x = SX; this.blip.z = LAUNCH_Z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.ring.set(SX, 0.06, LAUNCH_Z, 2); this.ring.setVisible(true); this.ring.setColor(0xffd23f);
    this.boardMat.color.setHex(BOARD_COLOURS[this.idx % BOARD_COLOURS.length]);
    this.placeRider(SX, LAUNCH_Z);
    this.boardMark.set(SX, 1.2, LAUNCH_Z, 0.4); this.boardMark.setVisible(true);
    this.swellMark.setVisible(false);
  }

  private catchWave() {
    if (!this.active || this.phase !== 'catch') return;
    this.phase = 'ride'; this.rideT = 0;
    this.wave.position.z = LAUNCH_Z;
    this.game.hud.toast('WAVE CAUGHT!', `${keyHint('A', true)}/${keyHint('D', true)} to stay in the swell`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
  }

  private wipeout() {
    this.wipeouts++;
    this.phase = 'paddle'; this.paddleT = PADDLE_SECONDS;
    const ped = this.peds[this.idx];
    if (ped) ped.object.rotation.z = 0.5;
    this.board.rotation.set(0, 0.7, 0.4);
    this.ring.setColor(0xff5a3a);
    this.game.hud.toast('WIPEOUT!', `Wave ${this.rides + 1} lost - student paddles back`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private bankRide() {
    if (!this.active || this.phase !== 'stand') return;
    this.rides++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'surf wave ridden' });
    this.game.hud.toast(`WAVE ${this.rides}/${WAVES_TO_WIN} BANKED!`, `+${PAY.job} dollars - stood up clean`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg');
    if (this.rides >= WAVES_TO_WIN) this.finishShift();
    else { this.idx = (this.idx + 1) % STUDENTS; this.nextWave(); }
  }

  private finishShift() {
    this.shifts++;
    this.skill = Math.min(5, this.skill + 1); this.saveSkill();
    if (this.wipeouts === 0) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'wipeout-free surf shift' });
      this.game.hud.toast('SHIFT PERFECT!', `Wipeout-free - +${PAY.score} dollars - skill now ${this.skill}/5`);
    } else {
      this.game.hud.toast('SHIFT DONE!', `${this.rides} waves ridden, ${this.wipeouts} wipeouts - skill now ${this.skill}/5`);
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'surf-school-shift', text: `${this.rides} waves, ${this.wipeouts} wipeouts - skill ${this.skill}/5, bigger next wave` });
    this.endShift(true);
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.phase = 'idle';
    this.runGroup.visible = false; this.wave.visible = false;
    this.swellMark.setVisible(false); this.boardMark.setVisible(false); this.board.visible = false;
    for (const m of this.peds) { m.object.visible = false; m.object.rotation.set(0, Math.PI, 0); }
    this.setHud('');
    if (!ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'surf-school-shift', text: why }); this.game.hud.toast('SHIFT OVER', why); }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - SX, cam.z - SZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    if (!this.active) {
      this.ring.set(SX, 0.06, SZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#14a8a0'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'surf-school-shift-start', x: SX, y: 1, z: SZ, r: 4.5, priority: 4,
          label: `Start surf shift - catch ${WAVES_TO_WIN} waves, each pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on wave ${this.rides + 1} of ${WAVES_TO_WIN}`); return; }
    if (this.phase === 'catch') {
      this.waveZ -= CATCH_SPEED * d;
      this.wave.position.z = this.waveZ;
      this.wave.position.y = 0.2 + Math.sin(this.game.time * 2.4) * 0.1;
      this.wave.rotation.x = Math.sin(this.game.time * 2.4) * 0.08;
      this.ring.set(SX, 0.06, LAUNCH_Z, 2 + Math.sin(this.game.time * 6) * 0.3);
      if (this.waveZ < -52) { this.game.hud.toast('WAVE PASSED', 'The next one is coming - stay at the shack'); this.nextWave(); }
    } else if (this.phase === 'ride' || this.phase === 'stand') {
      // steer the board line: A/D (stick) against the drifting swell centre
      this.offsetVel += this.game.input.axis('KeyA', 'KeyD') * 12 * d;
      this.offsetVel *= Math.exp(-3 * d);
      this.offset = Math.max(-4.5, Math.min(4.5, this.offset + this.offsetVel * d));
      const z = this.phase === 'ride' ? LAUNCH_Z + (END_Z - LAUNCH_Z) * Math.min(1, this.rideT / RIDE_SECONDS) : END_Z;
      this.placeRider(SX + this.offset, z);
      this.wave.position.set(SX + this.offset, this.riderY(z) - 0.1, z + 1.2);
      this.wave.rotation.x = Math.sin(this.game.time * 2.4) * 0.1;
      this.swellMark.set(this.swellX(), 0.08, z, 1.5 + Math.sin(this.game.time * 5) * 0.2);
      this.swellMark.setVisible(true);
      this.boardMark.set(SX + this.offset, this.riderY(z) + 1.1, z, 0.35);
      const err = Math.abs((SX + this.offset) - this.swellX());
      if (err > this.tolerance()) this.badT += d; else this.badT = Math.max(0, this.badT - 2 * d);
      if (this.badT > 0.6) { this.wipeout(); }
      else if (this.phase === 'ride') {
        this.rideT += d;
        if (this.rideT >= RIDE_SECONDS) { this.phase = 'stand'; this.standHold = 0; this.game.hud.toast('IN THE SWELL!', `${keyHint('E', true)} to stand up`); }
      } else if (this.game.input.down('KeyE')) {
        this.standHold += d;
        if (this.standHold >= 1) this.bankRide();
      } else this.standHold = Math.max(0, this.standHold - d * 2);
    } else if (this.phase === 'paddle') {
      this.paddleT -= d;
      const t = 1 - Math.max(0, this.paddleT) / PADDLE_SECONDS;
      this.placeRider(SX + this.offset * (1 - t), LAUNCH_Z + (END_Z - LAUNCH_Z) * (1 - t), 0.5 * (1 - t));
      this.board.rotation.set(0, 0.7 * (1 - t), 0.4 * (1 - t));
      if (this.paddleT <= 0) { this.idx = (this.idx + 1) % STUDENTS; this.nextWave(); }
    }
    if (!this.active) return;
    this.game.frameBlips.push(this.blip);
    const nearShack = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;
    if (!this.game.dead && !this.game.player.vehicle && nearShack) {
      if (this.phase === 'catch' && this.waveZ <= -44 && this.waveZ >= -50) {
        (this.game as any).interact?.offer({
          id: 'surf-school-shift-catch', x: SX, y: 1, z: SZ, r: 4.5, priority: 6, hold: 1,
          label: `Catch wave ${this.rides + 1}/${WAVES_TO_WIN} - hold to work`,
          act: () => this.catchWave(),
        });
      } else if (this.phase === 'stand') {
        (this.game as any).interact?.offer({
          id: 'surf-school-shift-stand', x: SX, y: 1, z: SZ, r: 4.5, priority: 6, hold: 1,
          label: `Stand up - ${keyHint('E', true)} - +${PAY.job} dollars`,
          act: () => this.bankRide(),
        });
      }
    }
    if (Math.hypot(cam.x - SX, cam.z - SZ) < 120) {
      for (const m of this.peds) if (m.object.visible) { try { m.update(d); } catch { /* not ready */ } }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const inSwell = Math.abs((SX + this.offset) - this.swellX()) <= this.tolerance();
    this.setHud(this.phase === 'catch'
      ? `WAVE ${this.rides + 1}/${WAVES_TO_WIN} - catch it at the launch - ${mins}:${String(secs).padStart(2, '0')} left`
      : this.phase === 'ride'
        ? `WAVE ${this.rides + 1}/${WAVES_TO_WIN} - ${inSwell ? 'IN THE SWELL' : 'OFF THE LINE - steer back'} - ${Math.max(0, RIDE_SECONDS - this.rideT).toFixed(1)}s`
        : this.phase === 'stand'
          ? `WAVE ${this.rides + 1}/${WAVES_TO_WIN} - ${keyHint('E', true)} to stand up`
          : `WAVE ${this.rides + 1}/${WAVES_TO_WIN} - paddling back - ${Math.max(0, Math.ceil(this.paddleT))}s`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, phase: this.phase,
      student: this.idx + 1, rides: this.rides, wipeouts: this.wipeouts,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      shifts: this.shifts, skill: this.skill, peds: this.peds.length,
      surfschool: !!this.schoolInfo(), x: SX, z: SZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.swellMark.remove(); this.boardMark.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.boardMat.dispose(); this.waveMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).surfSchoolShift;
  }
}
