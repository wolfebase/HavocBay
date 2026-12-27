import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -200, CZ = -1220;
const OPEN_H = 9, CLOSE_H = 16;
const RUN_TIME = 300;
const TARGET = 4;
const BALLS = 6;
const SPACING = 8;
const BOTTOM_Z = -1262;
const START_Z = CZ + 22; // top of the slope, southmost ball
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Ball { x: number; z: number; r: number; state: 'wait' | 'lead' | 'gone'; dirty: boolean; spin: number }

export class SnowballChain implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private batch!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private finishRing: ReturnType<typeof inst.add> | null = null;
  private balls: Ball[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#aee6ff', size: 2 };
  private car: { destroyed?: boolean } | null = null;
  private runActive = false;
  private timeLeft = 0;
  private chains = 0;
  private best = 0;
  private penalty = 0;
  private pause = 0;
  private growAcc = 0;
  private leadSpeed = 0;
  private lead: Ball | null = null;
  private finishPulse = 0;

  constructor(private game: Game) {
    (game as any).snowballChain = this;
    this.group.name = 'snowball-chain';
    this.game.gfx.scene.add(this.group);
    this.resetBalls();
    this.batch = inst.batch('sphere', BALLS, { owner: this.group, color: 0xf4fbff });
    this.startRing = inst.add('ring', { x: CX, y: this.groundY(CX, START_Z) + 0.1, z: START_Z, scale: 1.6, color: 0xaee6ff, owner: this.group });
    this.finishRing = inst.add('ring', { x: CX, y: this.groundY(CX, BOTTOM_Z) + 0.1, z: BOTTOM_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.buildDressing();
    this.spawnCar();
    this.syncAll();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-snowball-chain') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 58;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private raining(): boolean {
    try {
      const w = (this.game as any).weather;
      return w?.raining === true || (typeof w?.cur?.rain === 'number' && w.cur.rain > 0.3);
    } catch { return false; }
  }

  private buildDressing() {
    const gy = this.groundY(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, y: this.groundY(CX, CZ + 26), z: CZ + 26, text: 'SNOWBALL CHAIN', color: 0x7fd4ff });
    props.add(this.group, 'neon', { x: CX + 6, y: this.groundY(CX + 6, CZ - 6) + 4.2, z: CZ - 6, text: 'CHAIN', color: 0x7fd4ff });
    props.add(this.group, 'cones', { x: CX - 7, y: this.groundY(CX - 7, CZ + 14), z: CZ + 14, rotY: Math.PI / 2, color: 0xff8c2a });
    props.add(this.group, 'cones', { x: CX + 7, y: this.groundY(CX + 7, CZ + 14), z: CZ + 14, rotY: -Math.PI / 2, color: 0xff8c2a });
    props.add(this.group, 'crates', { x: CX - 9, y: this.groundY(CX - 9, CZ - 2), z: CZ - 2, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: CX + 9, y: this.groundY(CX + 9, CZ - 2), z: CZ - 2 });
    props.add(this.group, 'bench', { x: CX - 9, y: this.groundY(CX - 9, CZ + 8), z: CZ + 8, rotY: 0.2 });
    props.add(this.group, 'floodlight', { x: CX + 10, y: this.groundY(CX + 10, CZ + 10), z: CZ + 10, rotY: -Math.PI * 0.75 });
    // Packed-snow sheet following the slope, one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const z = CZ + 28 - i * 8;
      const g = new THREE.BoxGeometry(14, 0.25, 8.4).toNonIndexed();
      g.translate(CX, this.groundY(CX, z) + 0.06, z);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xeaf6ff, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnCar() {
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') return;
      const x = CX - 13, z = CZ + 20;
      const v = this.game.spawnVehicle('van', new THREE.Vector3(x, this.groundY(x, z) + 0.9, z), Math.PI / 2, 0x3a7bd5);
      (v as any).input && ((v as any).input.handbrake = true);
      this.car = v as unknown as { destroyed?: boolean };
    } catch { this.car = null; props.add(this.group, 'crates', { x: CX - 13, y: this.groundY(CX - 13, CZ + 20), z: CZ + 20 }); }
  }

  private resetBalls() {
    this.balls.length = 0;
    for (let i = 0; i < BALLS; i++) {
      this.balls.push({ x: CX + Math.sin(i * 1.7) * 0.8, z: START_Z - i * SPACING, r: 0.45 + i * 0.14, state: 'wait', dirty: true, spin: 0 });
    }
    this.lead = null; this.leadSpeed = 0;
  }

  private syncBall(i: number) {
    const b = this.balls[i];
    if (b.state === 'gone') { _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(b.x, this.groundY(b.x, b.z) + 0.1, b.z); this.batch.setMatrixAt(i, _m); b.dirty = false; return; }
    _m.makeScale(b.r * 2, b.r * 2, b.r * 2);
    _m.setPosition(b.x, this.groundY(b.x, b.z) + b.r * 0.92, b.z);
    this.batch.setMatrixAt(i, _m);
    this.batch.setColorAt(i, _c.setHex(b.state === 'lead' ? 0xffffff : 0xe8f4ff));
    b.dirty = false;
  }

  private syncAll() {
    this.batch.count = BALLS;
    for (let i = 0; i < BALLS; i++) this.syncBall(i);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private pushSmallest() {
    if (this.penalty > 0 || this.pause > 0 || this.runActive && this.lead) return;
    if (!this.runActive) { this.runActive = true; this.timeLeft = RUN_TIME; this.chains = 0; }
    const b = this.balls[0];
    if (!b || b.state !== 'wait') return;
    b.state = 'lead'; b.dirty = true; this.lead = b; this.leadSpeed = 3.2; this.growAcc = 0;
    this.sound();
    this.game.hud.toast('PUSH!', this.raining() ? 'Rain slows the growth - gather fast' : 'Smallest first - let it gather the rest');
  }

  private earlyPush(idx: number) {
    if (this.penalty > 0) return;
    this.penalty = 10;
    const b = this.balls[idx];
    this.game.hud.toast('TOO BIG - SPLIT!', `Pushing ball ${idx + 1} first wastes the snow - 10 s`);
    if (b) { b.dirty = true; }
    this.sound();
  }

  private splitChain() {
    if (!this.lead) return;
    this.lead = null; this.penalty = 10;
    this.game.hud.toast('CHAIN SPLIT!', 'A big ball went early - 10 s');
    this.resetBalls(); this.syncAll();
  }

  private absorbCheck() {
    const lead = this.lead; if (!lead) return;
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (b.state !== 'wait') continue;
      const dx = b.x - lead.x, dz = b.z - lead.z;
      if (dx * dx + dz * dz < (lead.r + b.r + 0.35) * (lead.r + b.r + 0.35)) {
        lead.r = Math.min(2.6, lead.r + b.r * 0.85 + 0.08);
        b.state = 'gone'; b.dirty = true;
        lead.dirty = true;
        this.finishPulse = 1;
        this.game.hud.toast(`GATHERED ${i + 1} OF ${BALLS}`, `Boulder ${lead.r.toFixed(1)} m across`);
        this.sound();
      }
    }
    if (this.balls.every((b) => b.state !== 'wait')) this.completeChain();
  }

  private completeChain() {
    this.chains++;
    const boulder = this.lead; this.lead = null;
    if (boulder) { boulder.state = 'gone'; boulder.dirty = true; }
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'snowball boulder' });
    this.game.hud.toast(`BOULDER ${this.chains}/${TARGET}`, `+${PAY.petty} dollars - ${TARGET - this.chains} to go`);
    this.sound();
    if (this.chains >= TARGET) { this.endRun(true); return; }
    this.pause = 1.6;
    this.resetBalls(); this.syncAll();
  }

  private endRun(won: boolean) {
    if (!this.runActive) { this.runActive = false; return; }
    this.runActive = false; this.lead = null; this.pause = 0;
    this.best = Math.max(this.best, this.chains);
    try { localStorage.setItem('havocbay-snowball-chain', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'snowball chain' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'snowball-chain' });
      this.game.hud.toast('CHAIN COMPLETE', `${PAY.big} dollars - four boulders`);
    } else if (this.chains > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'snowball-chain' });
      this.game.hud.toast('TIME UP', `${this.chains}/${TARGET} boulders grown`);
    }
    this.resetBalls(); this.syncAll(); this.setHud('');
  }

  private stepLead(d: number) {
    const lead = this.lead; if (!lead) return;
    // Slope: ground falls northward, so a drop ahead accelerates the ball.
    const grad = (this.groundY(lead.x, lead.z + 3) - this.groundY(lead.x, lead.z - 3)) / 6;
    this.leadSpeed += (grad * 22 - this.leadSpeed * 0.35) * d;
    this.leadSpeed = Math.max(1.5, Math.min(15, this.leadSpeed));
    lead.z -= this.leadSpeed * d;
    lead.x = CX + Math.sin(this.game.time * 0.7) * 0.8;
    lead.spin += d * this.leadSpeed;
    const rainFactor = this.raining() ? 0.75 : 1;
    lead.r = Math.min(2.6, lead.r + d * 0.045 * rainFactor);
    lead.dirty = true;
    if (lead.z < BOTTOM_Z) {
      const gathered = this.balls.filter((b) => b.state === 'gone').length + 1;
      this.game.hud.toast('ROLLED PAST', `${gathered}/${BALLS} gathered - reset`);
      this.lead = null; this.resetBalls(); this.syncAll();
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > 300 * 300;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    this.penalty = Math.max(0, this.penalty - d);
    if (this.pause > 0) this.pause = Math.max(0, this.pause - d);
    if (this.runActive) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.endRun(false); }
    }
    if (this.lead) {
      this.stepLead(d);
      this.growAcc += d;
      if (this.growAcc >= 0.1) { this.growAcc = 0; this.absorbCheck(); }
    }
    for (let i = 0; i < this.balls.length; i++) if (this.balls[i].dirty) this.syncBall(i);
    if (this.startRing) {
      const pulse = this.runActive ? 1.4 + Math.sin(this.game.time * 5) * 0.15 : 1.4;
      this.startRing.set(CX, this.groundY(CX, START_Z) + 0.1, START_Z, pulse);
      this.startRing.setVisible(this.open() && !this.lead);
    }
    if (this.finishRing) {
      this.finishPulse = Math.max(0, this.finishPulse - d * 1.5);
      this.finishRing.set(CX, this.groundY(CX, BOTTOM_Z) + 0.1, BOTTOM_Z, 2.4 + this.finishPulse * 0.8);
    }
    this.game.frameBlips.push(this.blip);
    this.offerPushes();
    if (this.runActive) {
      const left = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`BOULDERS ${this.chains}/${TARGET} - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.penalty > 0 ? ` - penalty ${Math.ceil(this.penalty)} s` : ''}`);
    } else if (this.penalty > 0) {
      this.setHud(`WASTED SNOW - penalty ${Math.ceil(this.penalty)} s`);
    } else this.setHud('');
  }

  private offerPushes() {
    if (!this.open() || this.penalty > 0 || this.pause > 0) return;
    const p = this.game.player.position;
    if (this.game.player.vehicle || (this.game as any).dead) return;
    const interact = (this.game as any).interact;
    if (!interact) return;
    for (let i = 0; i < this.balls.length; i++) {
      const b = this.balls[i];
      if (b.state !== 'wait') continue;
      const dx = p.x - b.x, dz = p.z - b.z;
      if (dx * dx + dz * dz > 14) continue;
      const y = this.groundY(b.x, b.z);
      if (this.lead) {
        interact.offer({ id: `snowball-push-${i}`, x: b.x, y: y + 1, z: b.z, r: 3.6, priority: 2, label: `Push ball ${i + 1} - splits the chain!`, act: () => this.splitChain() });
      } else if (i === 0) {
        interact.offer({ id: 'snowball-push-smallest', x: b.x, y: y + 1, z: b.z, r: 3.6, priority: 4, label: this.runActive ? `Push smallest - boulder ${this.chains + 1}/${TARGET}` : `Start chain - push the smallest`, act: () => this.pushSmallest() });
      } else {
        interact.offer({ id: `snowball-push-${i}`, x: b.x, y: y + 1, z: b.z, r: 3.6, priority: 3, label: `Push ball ${i + 1} - too early!`, act: () => this.earlyPush(i) });
      }
    }
  }

  busy(): boolean { return this.runActive || this.lead !== null; }

  debug() {
    return {
      active: this.busy(), visible: this.group.visible, open: this.open(), raining: this.raining(),
      chains: this.chains, target: TARGET, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      balls: this.balls.filter((b) => b.state !== 'gone').length, leadRadius: this.lead ? +this.lead.r.toFixed(2) : 0,
      penalty: Math.ceil(this.penalty), best: this.best, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.runActive = false; this.lead = null;
    if (this.car && (this.game as any).removeVehicle && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car as any); } catch { /* already gone */ } }
    this.car = null;
    this.batch.dispose();
    this.startRing?.remove(); this.finishRing?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).snowballChain;
  }
}
