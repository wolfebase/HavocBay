import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { charge, pay } from '../core/Wallet';

const CX = 1940, CZ = 304, SX = 1922;
const TRACK = 40, SQ = 4, GOAL = 10, OPEN = 10, CLOSE = 20, SESSION = 300;
const PLANE_Z = CZ - 3, RLANE_Z = CZ + 3;
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv');
  return tint(n, hex);
}

type Phase = 'idle' | 'ready' | 'driving';

export class DiceDuelCars implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private kit: THREE.Mesh | null = null;
  private squares!: InstBatch;
  private diceA!: InstHandle;
  private diceB!: InstHandle;
  private startRing!: InstHandle;
  private finishRing!: InstHandle;
  private cars: Vehicle[] = [];
  private punters: CharacterModel[] = [];
  private hud: HTMLDivElement | null = null;
  private blip = { x: SX, z: CZ, color: '#ffd23f', size: 10 };
  private disposed = false;
  private base = 77.6;
  private phase: Phase = 'idle';
  private timeLeft = 0;
  private pScore = 0; private rScore = 0;
  private pDist = 0; private rDist = 0;
  private d1 = 0; private d2 = 0;
  private targetDist = 0; private targetIdx = 0;
  private rollT = 0; private stoppedT = 0;
  private rivalDrive = false; private rivalTimer = 5; private rivalStoppedT = 0;
  private rivalTargetDist = 0; private rivalTargetIdx = 0;
  private squaresDirty = true;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).diceDuelCars = this;
    this.group.name = 'dice-duel-cars';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* 77.6 fallback */ }
    this.build();
    this.spawnCars();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.gfx.scene.add(this.group);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return this.base;
  }

  private build() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(50, 0.18, 13), SX + 22, b - 0.08, CZ, 0, 0, 0, 0x8a6a45));
    parts.push(part(new THREE.BoxGeometry(50, 0.05, 0.5), SX + 22, b + 0.04, CZ - 4.8, 0, 0, 0, 0xe8e4d8));
    parts.push(part(new THREE.BoxGeometry(50, 0.05, 0.5), SX + 22, b + 0.04, CZ + 4.8, 0, 0, 0, 0xe8e4d8));
    parts.push(part(new THREE.BoxGeometry(0.6, 0.06, 13), SX, b + 0.05, CZ, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.6, 0.06, 13), SX + TRACK, b + 0.05, CZ, 0, 0, 0, 0xffd23f));
    for (let i = 0; i < 10; i++) parts.push(part(new THREE.BoxGeometry(0.18, 0.05, 13), SX + (i + 1) * SQ, b + 0.04, CZ, 0, 0, 0, 0xcfc8b8));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.kit = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      this.kit.castShadow = false; this.kit.receiveShadow = true; this.kit.matrixAutoUpdate = false; this.kit.updateMatrix();
      this.group.add(this.kit);
    }
    props.add(this.group, 'gantry', { x: SX, y: this.gy(SX, CZ), z: CZ, rotY: Math.PI / 2, text: 'DICE DUEL', color: 0xffd23f });
    props.add(this.group, 'cones', { x: SX + 2, y: this.gy(SX + 2, CZ - 7), z: CZ - 7, color: 0xff6a2a });
    props.add(this.group, 'cones', { x: SX + 20, y: this.gy(SX + 20, CZ - 7), z: CZ - 7, color: 0xff6a2a });
    props.add(this.group, 'cones', { x: SX + 38, y: this.gy(SX + 38, CZ + 7), z: CZ + 7, color: 0xff6a2a });
    props.add(this.group, 'lamp', { x: SX + 6, y: this.gy(SX + 6, CZ - 8.5), z: CZ - 8.5, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: SX + 44, y: this.gy(SX + 44, CZ - 8), z: CZ - 8, rotY: -Math.PI / 2, color: 0xffffff });
    props.add(this.group, 'desk', { x: SX - 4.5, y: this.gy(SX - 4.5, CZ - 8), z: CZ - 8, rotY: 0.4, text: 'TICKETS', color: 0xffd23f });
    props.add(this.group, 'crates', { x: SX - 6, y: this.gy(SX - 6, CZ + 6), z: CZ + 6, rotY: -0.3, color: 0x9a6a35 });
    this.squares = inst.batch('box', 10, { owner: this.group });
    this.startRing = inst.add('ring', { x: SX, y: this.gy(SX, CZ) + 0.08, z: CZ, scale: 3, color: 0xffffff, owner: this.group });
    this.finishRing = inst.add('ring', { x: SX + TRACK, y: this.gy(SX + TRACK, CZ) + 0.08, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.diceA = inst.add('box', { x: SX + 1, y: this.gy(SX + 1, CZ - 6.5) + 1.1, z: CZ - 6.5, scale: 0.6, color: 0xffffff, owner: this.group, visible: false });
    this.diceB = inst.add('box', { x: SX + 2, y: this.gy(SX + 2, CZ - 6.5) + 1.1, z: CZ - 6.5, scale: 0.6, color: 0xffffff, owner: this.group, visible: false });
    const spots: [number, number, number][] = [[SX + 2, CZ - 9.5, Math.PI / 2], [SX + 9, CZ - 9.5, Math.PI / 2], [SX + 38, CZ + 9.5, -Math.PI / 2], [SX + 44, CZ - 9.5, Math.PI / 2]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(spots[i][0], this.gy(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.punters.push(m);
      this.group.add(m.object);
    }
    this.refreshSquares();
  }

  private spawnCars() {
    const mk = (kind: string, z: number, color: number) => {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(SX, this.gy(SX, z) + 0.9, z), Math.PI / 2, color);
      v.input = { throttle: 0, steer: 0, handbrake: true };
      v.driver = null;
      this.cars.push(v);
      return v;
    };
    mk('sedan', PLANE_Z, 0xf2b705);
    mk('muscle', RLANE_Z, 0xd8322a);
  }

  private teleportCar(v: Vehicle, x: number, z: number, brake: boolean) {
    v.body.setTranslation({ x, y: this.gy(x, z) + 0.9, z }, true);
    v.body.setRotation({ x: 0, y: Math.sin(Math.PI / 4), z: 0, w: Math.cos(Math.PI / 4) }, true);
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    v.input = { throttle: 0, steer: 0, handbrake: brake };
  }

  private start() {
    if (this.phase !== 'idle') return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN || h >= CLOSE) { this.game.hud.toast('DICE DUEL CLOSED', `Open ${OPEN}:00-${CLOSE}:00`); return; }
    if (this.cars.length < 2) this.spawnCars();
    if (!charge(this.game, PAY.petty, 'dice duel entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.pScore = 0; this.rScore = 0; this.pDist = 0; this.rDist = 0;
    this.timeLeft = SESSION; this.phase = 'ready'; this.rollT = 0; this.stoppedT = 0;
    this.rivalDrive = false; this.rivalTimer = 4; this.rivalStoppedT = 0;
    this.teleportCar(this.cars[0], SX, PLANE_Z, true);
    this.teleportCar(this.cars[1], SX, RLANE_Z, true);
    if (this.game.player.vehicle && this.game.player.vehicle !== this.cars[0]) this.game.player.exit();
    this.game.player.enter(this.cars[0]);
    this.cars[0].driver = 'player';
    this.game.bus.emit('mission', { kind: 'start', id: 'dice-duel-cars', text: 'Dice Duel Cars' });
    this.game.hud.toast('DICE DUEL!', `First to ${GOAL} squares wins - roll, then stop in the square`);
    this.squaresDirty = true;
  }

  private endGame(reason: string, won: boolean, amount = 0) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    for (const v of this.cars) if (!v.destroyed) this.teleportCar(v, SX, v === this.cars[0] ? PLANE_Z : RLANE_Z, true);
    if (this.game.player.vehicle === this.cars[0]) this.game.player.exit();
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'dice-duel-cars' });
    if (amount > 0) pay(this.game, amount, 'dice duel cars');
    this.game.hud.toast(won ? 'DICE DUEL WON' : 'DICE DUEL OVER', reason + (amount > 0 ? ` +${amount} dollars` : ''));
    this.setHud('');
    this.squaresDirty = true;
  }

  private roll() {
    if (this.phase !== 'ready' || !this.cars[0] || this.game.player.vehicle !== this.cars[0]) return;
    this.d1 = 1 + Math.floor(Math.random() * 6);
    this.d2 = 1 + Math.floor(Math.random() * 6);
    this.targetDist = Math.min(TRACK, this.pDist + this.d1 + this.d2);
    this.targetIdx = Math.min(9, Math.max(0, Math.floor(this.targetDist / SQ)));
    this.phase = 'driving'; this.stoppedT = 0; this.rollT = 0.8;
    this.cars[0].input.handbrake = false;
    this.diceA.setColor(this.d1 === 6 ? 0xff4444 : 0xffffff);
    this.diceB.setColor(this.d2 === 6 ? 0xff4444 : 0xffffff);
    this.game.hud.toast('DICE', `${this.d1} + ${this.d2} = ${this.d1 + this.d2} m - stop in square ${this.targetIdx + 1}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(SX, 2, CZ) });
    this.squaresDirty = true;
  }

  private evaluatePlayer() {
    const v = this.cars[0];
    const dist = v.position.x - SX;
    const end = (this.targetIdx + 1) * SQ;
    const inside = dist >= this.targetIdx * SQ && dist <= end && Math.abs(v.position.z - PLANE_Z) < 2.4;
    if (inside) {
      this.pScore++;
      this.pDist = Math.min(TRACK, end);
      this.game.hud.toast('SQUARE BANKED', `${this.pScore}/${GOAL} - rival ${this.rScore}`);
      if (this.pScore >= GOAL) {
        const bonus = this.d1 === 6 && this.d2 === 6;
        this.endGame(bonus ? 'Double six on the final square!' : 'First to ten squares', true, bonus ? PAY.score : PAY.job);
        return;
      }
    } else if (dist > end + 2) {
      this.game.hud.toast('OVERSHOOT', `Over ${Math.round(dist - end)} m past the square - turn lost`);
    } else {
      this.game.hud.toast('MISS', 'Short or off the lane - turn lost');
    }
    this.teleportCar(v, SX + this.pDist, PLANE_Z, true);
    this.phase = 'ready';
    this.squaresDirty = true;
  }

  private rivalRoll() {
    const d = 2 + Math.floor(Math.random() * 11);
    this.rivalTargetDist = Math.min(TRACK, this.rDist + d);
    this.rivalTargetIdx = Math.min(9, Math.max(0, Math.floor(this.rivalTargetDist / SQ)));
    this.rivalDrive = true; this.rivalStoppedT = 0;
    if (this.cars[1] && !this.cars[1].destroyed) this.cars[1].input.handbrake = false;
  }

  private rivalEvaluate() {
    const v = this.cars[1];
    const dist = v.position.x - SX;
    const end = (this.rivalTargetIdx + 1) * SQ;
    if (dist >= this.rivalTargetIdx * SQ && dist <= end && Math.abs(v.position.z - RLANE_Z) < 2.4) {
      this.rScore++;
      this.rDist = Math.min(TRACK, end);
      if (this.rScore >= GOAL) { this.endGame('The rival reached ten squares first', false); return; }
    }
    this.teleportCar(v, SX + this.rDist, RLANE_Z, true);
    this.rivalDrive = false; this.rivalTimer = 4 + Math.random() * 4;
  }

  private stepRival(dt: number) {
    if (!this.rivalDrive || !this.cars[1] || this.cars[1].destroyed) return;
    const v = this.cars[1], p = v.position;
    const tx = SX + this.rivalTargetDist, tz = RLANE_Z;
    const dx = tx - p.x, dz = tz - p.z, dist = Math.hypot(dx, dz);
    const err = wrap(Math.atan2(dx, dz) - v.yaw);
    v.input.steer = Math.max(-1, Math.min(1, -err * 1.6));
    v.input.throttle = dist > 1.2 ? 0.9 : 0;
    if (Math.abs(dx) < 1.3 && Math.abs(dz) < 1.3 && Math.abs(v.speed) < 0.8) {
      this.rivalStoppedT += dt;
      if (this.rivalStoppedT > 0.5) this.rivalEvaluate();
    } else this.rivalStoppedT = 0;
  }

  private refreshSquares() {
    if (!this.squaresDirty) return;
    this.squaresDirty = false;
    for (let i = 0; i < 10; i++) {
      _q.identity(); _p.set(SX + i * SQ + SQ / 2, this.gy(SX + i * SQ + SQ / 2, CZ) + 0.06, CZ); _s.set(3.4, 0.08, 7.2);
      _m.compose(_p, _q, _s);
      this.squares.setMatrixAt(i, _m);
      const col = i === this.targetIdx && this.phase === 'driving' ? 0xffd23f : i * SQ < this.pDist ? 0x2fa84f : 0x777d88;
      this.squares.setColorAt(i, _c.setHex(col));
    }
    this.squares.instanceMatrix.needsUpdate = true;
    if (this.squares.instanceColor) this.squares.instanceColor.needsUpdate = true;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz <= 300 * 300;
    if (!near) { if (this.group.visible) this.group.visible = false; return; }
    if (!this.group.visible) this.group.visible = true;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN && hour < CLOSE;
    this.refreshSquares();
    if (this.phase === 'idle') {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'dice-duel-start', x: SX, y: this.gy(SX, CZ) + 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: open ? `Dice Duel Cars - ${PAY.petty} dollars entry` : `Dice Duel Cars - open ${OPEN}:00-${CLOSE}:00`,
          act: () => this.start(),
        });
      }
      this.game.frameBlips.push(this.blip);
      if (dx * dx + dz * dz <= 120 * 120) for (const m of this.punters) m.update(d);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endGame('Time is up', false); return; }
    if (this.rollT > 0) {
      this.rollT -= d;
      const bob = 1.1 + Math.abs(Math.sin((0.8 - this.rollT) * 14)) * 0.35;
      this.diceA.setVisible(true); this.diceB.setVisible(true);
      this.diceA.set(SX + 1, this.gy(SX + 1, CZ - 6.5) + bob, CZ - 6.5, 0.6);
      this.diceB.set(SX + 2, this.gy(SX + 2, CZ - 6.5) + bob, CZ - 6.5, 0.6);
      if (this.rollT <= 0) { this.diceA.set(SX + 1, this.gy(SX + 1, CZ - 6.5) + 1.1, CZ - 6.5, 0.6); this.diceB.set(SX + 2, this.gy(SX + 2, CZ - 6.5) + 1.1, CZ - 6.5, 0.6); }
    } else {
      this.diceA.setVisible(this.phase === 'driving');
      this.diceB.setVisible(this.phase === 'driving');
    }
    if (this.phase === 'ready' && this.cars[0] && !this.cars[0].destroyed && this.game.player.vehicle === this.cars[0]) {
      const p = this.cars[0].position;
      (this.game as any).interact?.offer({
        id: 'dice-duel-roll', x: p.x, y: p.y + 1, z: p.z, r: 4, priority: 5, vehicleOk: true, hold: 0.6,
        label: 'Hold to roll the dice', act: () => this.roll(),
      });
    }
    if (this.phase === 'driving' && this.cars[0] && !this.cars[0].destroyed) {
      const v = this.cars[0];
      if (Math.abs(v.speed) < 0.6) {
        this.stoppedT += d;
        if (this.stoppedT > 0.7) { this.stoppedT = 0; this.evaluatePlayer(); }
      } else this.stoppedT = 0;
      if (v.position.x - SX > TRACK + 2 && Math.abs(v.speed) < 2) { this.stoppedT += d; if (this.stoppedT > 0.4) { this.stoppedT = 0; this.evaluatePlayer(); } }
    }
    this.rivalTimer -= d;
    if (!this.rivalDrive && this.rivalTimer <= 0) this.rivalRoll();
    this.stepRival(d);
    if (dx * dx + dz * dz <= 120 * 120) for (const m of this.punters) m.update(d);
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(`DICE ${this.pScore}/${GOAL} vs ${this.rScore}  ${this.phase === 'ready' ? 'Roll the dice' : `Drive ${this.d1 + this.d2} m - square ${this.targetIdx + 1}`}  ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
  }

  busy() { return this.phase !== 'idle'; }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, pScore: this.pScore, rScore: this.rScore, target: this.targetDist, dice: [this.d1, this.d2], timeLeft: Math.round(this.timeLeft) };
  }

  stop() { this.endGame('Stopped', false); }

  dispose() {
    this.disposed = true;
    if (this.game.player.vehicle && this.cars.includes(this.game.player.vehicle)) this.game.player.exit();
    for (const v of this.cars) if (!v.destroyed) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
    this.cars.length = 0;
    this.squares?.dispose();
    this.diceA?.remove(); this.diceB?.remove(); this.startRing?.remove(); this.finishRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    if (this.kit) { this.kit.geometry.dispose(); this.kit = null; }
    delete (this.game as any).diceDuelCars;
  }
}
