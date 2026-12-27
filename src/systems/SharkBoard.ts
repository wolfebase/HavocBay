/**
 * S2441 - Shark Board: surf the fin, not through it.
 * Shore at (-780, -700), steep sand (y 9.2), water to the south (+z).
 * Dry-side props sit 15 m north of the water line; the action is on the
 * waves at z -688. Open 09:00-18:00.
 *
 * The fun: a fin shadow sweeps across the wave line every 12 s, but the
 * shark stays under the wave - so you surf OVER the shadow line, never
 * through it. A clean ride over the fin banks double. Ride through it
 * slowly and you wipe out for 10 s and lose the entry fee. 5 clean
 * crossings pay PAY.job; 5 with no fin touch at all pays PAY.score.
 * A/D rides the board along the wave line, W/S sets speed. Phones:
 * the stick steers, crossings are hands-free once you are on the wave.
 * Perf: one board, one shadow mesh, 4 CharacterModels, skip > 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -780, CZ = -700;
const STALL_Z = CZ - 15;          // dry-side stall, 15 m north of the water line
const WAVE_Z = CZ + 12;           // ride line on the water
const X_MIN = CX - 32, X_MAX = CX + 32;
const NEAR = 300;
const RUN_SECONDS = 300;
const NEED = 5;
const OPEN_H = 9, CLOSE_H = 18;
const SHADOW_PERIOD = 12;         // seconds for one sweep across the line
const SHADOW_HALF = 1.4;          // metres: inside this of the shadow = in the fin
const FAST_ENOUGH = 6;            // m/s needed to ride OVER the fin cleanly
const WIPE_SECONDS = 10;

const _c = new THREE.Color();

export class SharkBoard implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private open = false;
  private timeLeft = 0;
  private boardX = CX;
  private speed = 0;              // cruise speed set by W/S, 0..14
  private prevRel = 0;            // boardX - shadowX last frame
  private shadowX = X_MIN;
  private shadowDir = 1;
  private shadowT = 0;
  private crossings = 0;
  private touched = false;
  private wiped = 0;              // wipe-out countdown
  private grace = 0;              // seconds until the shadow can touch again
  private jobPaid = false;
  private scorePaid = false;
  private board!: THREE.Group;
  private rider!: CharacterModel;
  private surfers: CharacterModel[] = [];
  private shadowMat = mats.uniqueBasic({ color: 0x06121f, transparent: true, opacity: 0.55, depthWrite: false });
  private shadowCoreMat = mats.uniqueBasic({ color: 0x02090f, transparent: true, opacity: 0.7, depthWrite: false });
  private shadow!: THREE.Mesh;
  private shadowCore!: THREE.Mesh;
  private waveMat = mats.uniqueBasic({ color: 0xdff6ff, transparent: true, opacity: 0.35, depthWrite: false });
  private ringStart: InstHandle | null = null;
  private ringEnd: InstHandle | null = null;
  private blip: Blip = { x: CX, z: STALL_Z, color: '#ff5a2a', size: 10 };
  private waterY = -0.6;

  constructor(private game: Game) {
    (game as any).sharkBoard = this;
    this.group.name = 'shark-board';
    this.game.gfx.scene.add(this.group);
    try { const w = this.game.city?.waterLevel(CX, WAVE_Z); if (typeof w === 'number' && Number.isFinite(w)) this.waterY = w; } catch { /* sea fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* hud optional */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: STALL_Z, text: 'SHARK\nBOARD', color: 0xff5a2a });
    props.add(this.group, 'lamp', { x: CX - 10, z: STALL_Z - 1 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: STALL_Z - 1, rotY: -0.4 });
    props.add(this.group, 'bench', { x: CX - 6, z: STALL_Z - 2.5, rotY: 0.15 });
    props.add(this.group, 'crates', { x: CX + 6.5, z: STALL_Z - 2, rotY: -0.2, color: 0xff5a2a });
    props.add(this.group, 'cart', { x: CX - 6.5, z: STALL_Z - 2, rotY: 0.3 });
    // Wave ribbon along the ride line (flat paint on the water, not a street).
    const wave = new THREE.Mesh(new THREE.PlaneGeometry(X_MAX - X_MIN + 6, 3.2).rotateX(-Math.PI / 2), this.waveMat);
    wave.position.set(CX, this.waterY + 0.12, WAVE_Z);
    wave.userData.noBatch = true;
    this.group.add(wave);
    // Fin shadow: one dark line on the water + a darker core. The shark
    // itself stays under the wave - only the shadow is ever seen.
    this.shadow = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 46).rotateX(-Math.PI / 2), this.shadowMat);
    this.shadow.position.set(this.shadowX, this.waterY + 0.18, CZ + 12);
    this.shadow.userData.noBatch = true;
    this.group.add(this.shadow);
    this.shadowCore = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 46).rotateX(-Math.PI / 2), this.shadowCoreMat);
    this.shadowCore.position.set(this.shadowX, this.waterY + 0.2, CZ + 12);
    this.shadowCore.userData.noBatch = true;
    this.group.add(this.shadowCore);
    this.ringStart = inst.add('ring', { x: X_MIN, y: this.waterY + 0.22, z: WAVE_Z, scale: 2, color: 0xff5a2a, owner: this.group });
    this.ringEnd = inst.add('ring', { x: X_MAX, y: this.waterY + 0.22, z: WAVE_Z, scale: 2, color: 0x35e0ff, owner: this.group });
    this.buildBoard();
    this.buildPeople();
  }

  private buildBoard() {
    // Local surfboard from mats (R1): deck, nose, fin - one merged mesh per tone.
    const deckParts: THREE.BufferGeometry[] = [];
    const deck = new THREE.BoxGeometry(2.4, 0.1, 0.62).toNonIndexed();
    deck.translate(0, 0.15, 0);
    deckParts.push(deck);
    const nose = new THREE.ConeGeometry(0.31, 0.55, 8).toNonIndexed();
    nose.rotateX(Math.PI / 2); nose.translate(1.45, 0.15, 0);
    deckParts.push(nose);
    const tail = new THREE.ConeGeometry(0.31, 0.5, 8).toNonIndexed();
    tail.rotateX(-Math.PI / 2); tail.translate(-1.45, 0.15, 0);
    deckParts.push(tail);
    const deckGeo = mergeGeometries(deckParts, false);
    deckParts.forEach((g) => g.dispose());
    const finGeo = new THREE.ConeGeometry(0.16, 0.7, 6).toNonIndexed();
    finGeo.rotateX(Math.PI / 2); finGeo.translate(-0.4, -0.25, 0);
    this.board = new THREE.Group();
    this.board.name = 'shark-board-board';
    this.board.userData.noBatch = true;
    if (deckGeo) {
      const deckMesh = new THREE.Mesh(deckGeo, mats.std({ color: 0xff5a2a, roughness: 0.35 }));
      deckMesh.castShadow = false;
      this.board.add(deckMesh);
    }
    const fin = new THREE.Mesh(finGeo, mats.std({ color: 0x223344, roughness: 0.5 }));
    fin.castShadow = false;
    this.board.add(fin);
    this.board.position.set(CX - 4, 0.5, STALL_Z + 2);
    this.group.add(this.board);
  }

  private buildPeople() {
    const looks: [string, boolean][] = [['beach', false], ['beach', true], ['casual', false], ['beach', true]];
    const spots: [number, number, number][] = [
      [CX - 3.5, STALL_Z + 1.2, 0.2],
      [CX + 3.5, STALL_Z + 1.2, -0.2],
      [CX - 8, STALL_Z + 3.5, 0.6],
      [CX + 8, STALL_Z + 3.5, -0.6],
    ];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(looks[i][0] as never, looks[i][1], () => 0.25 + i * 0.11));
      m.object.position.set(spots[i][0], 0, spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.surfers.push(m);
    }
    // The rider stands on the board when a run is live.
    this.rider = new CharacterModel(MODELS.man);
    this.rider.applyLook(randomLook('beach', false, () => 0.55));
    this.rider.object.visible = false;
    this.rider.whenReady.then(() => this.rider.play('idle', 0)).catch(() => {});
    this.group.add(this.rider.object);
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.isOpen()) { this.game.hud.toast('SHARK BOARD CLOSED', `Opens ${OPEN_H}:00`); return; }
    if (this.game.player.vehicle) return;
    if (!charge(this.game, PAY.petty, 'shark board entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.active = true;
    this.timeLeft = RUN_SECONDS;
    this.boardX = CX - 20;
    this.speed = 8;
    this.crossings = 0;
    this.touched = false;
    this.wiped = 0;
    this.grace = 0;
    this.jobPaid = false;
    this.scorePaid = false;
    this.shadowX = X_MIN;
    this.shadowDir = 1;
    this.shadowT = 0;
    this.prevRel = this.boardX - this.shadowX;
    this.rider.object.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'shark-board', text: 'Surf the fin shadow - ride over it, never through it' });
    this.game.hud.toast('SHARK BOARD', `Ride A/D, speed W/S - cross the shadow FAST for double`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, WAVE_Z) });
  }

  private wipe() {
    this.wiped = WIPE_SECONDS;
    this.touched = true;
    this.grace = 2;
    this.speed = 0;
    const lost = takeUpTo(this.game, PAY.petty, 'fin wipeout');
    this.game.hud.toast('FIN TOUCH!', lost > 0 ? `-${lost} dollars - wiped out ${WIPE_SECONDS}s` : `Wiped out ${WIPE_SECONDS}s`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/bump_002.ogg', { volume: 0.5, position: new THREE.Vector3(this.boardX, 2, WAVE_Z) });
  }

  private cleanCross() {
    this.crossings++;
    const pay = PAY.petty * 2;
    this.game.bus.emit('cash', { amount: pay, reason: 'clean fin ride (double)' });
    this.game.hud.toast('OVER THE FIN!', `+${pay} dollars double - ${this.crossings}/${NEED}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.boardX, 2, WAVE_Z) });
    if (this.crossings >= NEED && !this.jobPaid) {
      this.jobPaid = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'five fin crossings' });
      this.game.hud.toast('FIVE CROSSINGS', `+${PAY.job} dollars`);
    }
    if (this.crossings >= NEED && !this.touched && !this.scorePaid) {
      this.scorePaid = true;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'five crossings, no fin touch' });
      this.game.hud.toast('PERFECT RIDE', `+${PAY.score} dollars - no fin touched`);
    }
  }

  private stop() {
    if (!this.active) { this.setHud(''); return; }
    this.active = false;
    this.wiped = 0;
    this.rider.object.visible = false;
    this.board.position.set(CX - 4, 0.5, STALL_Z + 2);
    this.board.rotation.set(0, 0.4, 0);
    this.setHud('');
    this.game.bus.emit('mission', { kind: this.crossings >= NEED ? 'pass' : 'abandon', id: 'shark-board' });
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.open = this.isOpen();
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const t = this.game.time;
    // Shadow sweeps the line: 12 s one way, 12 s back.
    this.shadowT += d;
    if (this.shadowT >= SHADOW_PERIOD) {
      this.shadowT = 0;
      this.shadowDir = -this.shadowDir;
    }
    this.shadowX += this.shadowDir * ((X_MAX - X_MIN) / SHADOW_PERIOD) * d;
    this.shadowX = Math.max(X_MIN, Math.min(X_MAX, this.shadowX));
    this.shadow.position.x = this.shadowX;
    this.shadowCore.position.x = this.shadowX;
    this.shadowMat.opacity = 0.45 + Math.sin(t * 2.2) * 0.12;
    // Surfers idle near the stall.
    for (const s of this.surfers) if (cam.distanceToSquared(s.object.position) < 120 * 120) s.update(d);
    // Offer at the stall (R4), every frame while near and on foot.
    const p = this.game.player.position;
    if (!this.active && !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - STALL_Z) ** 2 < 42) {
      if (this.open) {
        (this.game as any).interact?.offer({
          id: 'shark-board', x: CX, y: 1, z: STALL_Z, r: 5, priority: 3,
          label: `Ride the Shark Board - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      } else {
        this.setHud(`Shark Board opens ${OPEN_H}:00`);
      }
    } else if (!this.active) this.setHud('');
    if (!this.active) {
      if (this.ringStart) this.ringStart.setVisible(true);
      if (this.ringEnd) this.ringEnd.setVisible(true);
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.game.frameBlips.push(this.blip);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('SESSION OVER', `${this.crossings}/${NEED} fin crossings`);
      this.stop();
      return;
    }
    if (this.wiped > 0) {
      this.wiped -= d;
      this.speed = Math.max(0, this.speed - d * 8);
    } else {
      // W/S: cruise speed. A/D: ride along the wave line at that speed.
      const speedAxis = this.game.input.axis('KeyS', 'KeyW'); // W = +1 faster
      this.speed = Math.max(0, Math.min(14, this.speed + speedAxis * 9 * d));
      const steer = this.game.input.axis('KeyA', 'KeyD');     // D = +1 east
      this.boardX += steer * this.speed * d;
      if (this.boardX < X_MIN) { this.boardX = X_MIN; }
      if (this.boardX > X_MAX) { this.boardX = X_MAX; }
    }
    if (this.grace > 0) this.grace -= d;
    // Crossing the shadow line: fast = over the fin (double), slow = through it.
    const rel = this.boardX - this.shadowX;
    if (this.wiped <= 0 && this.grace <= 0 && ((this.prevRel < 0 && rel >= 0) || (this.prevRel > 0 && rel <= 0))) {
      if (this.speed >= FAST_ENOUGH) this.cleanCross();
      else this.wipe();
    } else if (this.wiped <= 0 && this.grace <= 0 && Math.abs(rel) < SHADOW_HALF && this.speed < FAST_ENOUGH) {
      this.wipe(); // shadow swept over a slow board: through the fin
    }
    this.prevRel = rel;
    // Board + rider ride the wave.
    const bob = Math.sin(t * 2.1) * 0.12;
    this.board.position.set(this.boardX, this.waterY + 0.45 + bob, WAVE_Z);
    this.board.rotation.set(Math.sin(t * 1.7) * 0.08, 0, Math.sin(t * 2.1) * 0.06);
    this.rider.object.position.set(this.boardX, this.waterY + 0.55 + bob, WAVE_Z);
    this.rider.object.rotation.y = 0;
    this.rider.update(d);
    const flag = this.wiped > 0 ? `WIPE ${Math.ceil(this.wiped)}s` : this.touched ? `${this.crossings}/${NEED} crossings` : `${this.crossings}/${NEED} clean`;
    this.setHud(`SHARK BOARD ${flag} - ${Math.ceil(this.timeLeft)}s - ${Math.round(this.speed)} m/s`);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      open: this.open,
      crossings: this.crossings,
      touched: this.touched,
      wiped: this.wiped,
      boardX: Math.round(this.boardX),
      shadowX: Math.round(this.shadowX),
      speed: Math.round(this.speed),
      timeLeft: Math.max(0, Math.round(this.timeLeft)),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !m.userData.propMesh) m.geometry.dispose(); });
    this.shadowMat.dispose();
    this.shadowCoreMat.dispose();
    this.waveMat.dispose();
    this.ringStart?.remove();
    this.ringEnd?.remove();
    this.hud?.remove();
    delete (this.game as any).sharkBoard;
  }
}
