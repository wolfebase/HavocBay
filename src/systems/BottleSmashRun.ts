/**
 * S1276/S2392 - Bottle Smash Run: shatter the stands, keep the shards.
 * 14:00-20:00 at (533, 205): 4-minute run, 4 stands in order (R8 blip, R4
 * offer). Ram each (hold 1.5 s, PAY.petty, double under 40 s) or throw a
 * bottle - stands hop sideways on a random 3-lane pattern each run, a throw
 * that lands after a hop misses and costs the streak, and a throw with the
 * next stand in line banks two. Reset every 25 s (mid-reset ram costs 10 s),
 * bouncer (R9) catch costs 10 s + heat. Finish pays PAY.big. One inst batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 533, CZ = 205;
const NEAR = 320;
const TOTAL = 4, ROUND_SECONDS = 240, HOLD_SECS = 1.5, RESET_SECONDS = 25, RESET_WINDOW = 2.5;
const DOUBLE_WINDOW = 40, CATCH_RADIUS = 3, RAM_RADIUS = 4.5, START_RADIUS = 14;
const THROW_RADIUS = 12, THROW_DUR = 0.4, THROW_CD = 1.2, HOP_DUR = 0.35;
const BANK_ANGLE = 0.7, BANK_RANGE = 22, BANK_GAP = 24;
const LANES = [-1.4, 0, 1.4];

const WOOD = 0x8a5a34, WOOD_DARK = 0x5d3c22, RED = 0xd8382a, YELLOW = 0xf2c230, GREEN = 0x2fae5a, GREY = 0x6b7076;
const STANDS: { x: number; z: number }[] = [
  { x: CX - 22, z: CZ - 11 },
  { x: CX + 22, z: CZ - 13 },
  { x: CX - 15, z: CZ + 17 },
  { x: CX + 16, z: CZ + 19 },
];
const COL_BOTTLE = [new THREE.Color(GREEN), new THREE.Color(RED), new THREE.Color(0x2a6fd8), new THREE.Color(YELLOW)];
const COL_SHARD = new THREE.Color(0x9aa0a6);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  list.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
}

export class BottleSmashRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private bottles!: InstBatch;
  private ring!: InstHandle;
  private beacon!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#f2c230', size: 11 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private dummy = new THREE.Object3D();
  private myGeos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private state: number[] = new Array(TOTAL).fill(0); // 0 standing, 1 smashed
  private smashed = 0; private timeLeft = 0; private runStart = 0;
  private resetAt = 0; private resettingUntil = 0; private acc = 0;
  private wins = 0; private bestTime = 0;
  private bouncer: CharacterModel | null = null; private caughtCd = 0; private flee = 0;
  private spawnedCar: Vehicle | null = null;
  private hopLane = new Array(TOTAL).fill(1);
  private hopFrom = new Array(TOTAL).fill(1);
  private hopTo = new Array(TOTAL).fill(1);
  private hopProg = new Array(TOTAL).fill(-1); // <0 settled, else 0..1 sliding to hopTo
  private hopTimer = new Array(TOTAL).fill(1.5);
  private streak = 0; private throwCd = 0; private thActive = false; private thT = 0;
  private thFromX = 0; private thFromY = 0; private thFromZ = 0;
  private thToX = 0; private thToZ = 0; private thStand = -1; private thLane = 1;

  constructor(private game: Game) {
    (game as any).bottleSmashRun = this;
    this.group.name = 'bottle-smash-run';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.buildStands();
    if (!inst.hasKind('bottle-smash-bottle')) {
      inst.defineKind('bottle-smash-bottle', new THREE.CylinderGeometry(0.8, 0.9, 1, 10), mats.std({ color: 0xffffff, roughness: 0.25, metalness: 0.1 }));
    }
    this.bottles = inst.batch('bottle-smash-bottle', TOTAL * 4 + 1, { owner: this.group, base: new THREE.Matrix4().makeScale(0.15, 0.36, 0.15), color: GREEN });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: YELLOW, owner: this.group, visible: false });
    this.beacon = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.4, sy: 18, sz: 1.4, color: YELLOW, owner: this.group, visible: false });
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: YELLOW, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshBottles();
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bottle-smash', name: 'SMASH', glyph: 'B', bg: '#b3541e',
        rows: () => [
          { t: 'Bottle Smash Run', s: this.active ? `${this.smashed}/${TOTAL} stands - ${Math.ceil(this.timeLeft)}s left` : '14:00-20:00, 4 stands, finish pays big', c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : `Finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 20; }
  private current(): number { for (let i = 0; i < TOTAL; i++) if (this.state[i] === 0) return i; return -1; }
  private laneVal(i: number): number {
    const p = this.hopProg[i];
    if (p >= 0) { const e = p * p * (3 - 2 * p); return LANES[this.hopFrom[i]] + (LANES[this.hopTo[i]] - LANES[this.hopFrom[i]]) * e; }
    return LANES[this.hopLane[i]];
  }

  private buildDressing() {
    const gy = this.ground(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(0.25, 4.4, 0.25), GREY, CX - 3.2, gy + 2.2, CZ - 4.5);
    part(parts, new THREE.BoxGeometry(0.25, 4.4, 0.25), GREY, CX + 3.2, gy + 2.2, CZ - 4.5);
    part(parts, new THREE.BoxGeometry(7.6, 2.0, 0.2), RED, CX, gy + 3.8, CZ - 4.5);
    part(parts, new THREE.BoxGeometry(7.6, 0.3, 0.24), YELLOW, CX, gy + 4.95, CZ - 4.5);
    for (let i = 0; i < 3; i++) part(parts, new THREE.BoxGeometry(1.1, 0.85, 1.1), WOOD_DARK, CX - 5 + i * 2.4, gy + 0.43, CZ - 7.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'bottle-smash-sign'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private buildStands() {
    for (let i = 0; i < TOTAL; i++) {
      const s = STANDS[i], gy = this.ground(s.x, s.z);
      const parts: THREE.BufferGeometry[] = [];
      part(parts, new THREE.BoxGeometry(2.6, 0.18, 1.2), WOOD, s.x, gy + 1.0, s.z);
      for (const lx of [-1.1, 1.1]) for (const lz of [-0.45, 0.45]) part(parts, new THREE.BoxGeometry(0.2, 1.0, 0.2), WOOD_DARK, s.x + lx, gy + 0.5, s.z + lz);
      part(parts, new THREE.BoxGeometry(2.8, 0.12, 1.4), i % 2 ? YELLOW : RED, s.x, gy + 1.16, s.z);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.name = `bottle-stand-${i}`; mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private refreshBottles() {
    const resetting = this.active && this.game.time < this.resettingUntil && this.state[this.current()] === 0;
    for (let i = 0; i < TOTAL; i++) {
      const s = STANDS[i], gy = this.ground(s.x, s.z);
      const off = this.state[i] === 0 ? this.laneVal(i) : 0;
      for (let k = 0; k < 4; k++) {
        const idx = i * 4 + k;
        const dx = (k % 2 === 0 ? -0.55 : 0.55), dz = (k < 2 ? -0.25 : 0.25);
        if (resetting && i === this.current()) {
          this.dummy.position.set(s.x + dx, gy - 1, s.z + dz); // hidden while resetting
          this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(0.01, 0.01, 0.01);
        } else if (this.state[i] === 1) { // shattered: tipped shards on the ground
          this.dummy.position.set(s.x + dx + 0.3, gy + 0.1, s.z + dz + 0.35);
          this.dummy.rotation.set(Math.PI / 2, k * 0.7, 0.2); this.dummy.scale.set(0.7, 0.7, 0.7);
        } else {
          this.dummy.position.set(s.x + off + dx, gy + 1.32 + (this.hopProg[i] >= 0 ? Math.sin(Math.min(1, this.hopProg[i]) * Math.PI) * 0.35 : 0), s.z + dz);
          this.dummy.rotation.set(0, k * 0.5, 0); this.dummy.scale.set(1, 1, 1);
        }
        this.dummy.updateMatrix();
        this.bottles.setMatrixAt(idx, this.dummy.matrix);
        this.bottles.setColorAt(idx, this.state[i] === 1 ? COL_SHARD : COL_BOTTLE[(i + k) % 4]);
      }
    }
    const ti = TOTAL * 4;
    if (this.thActive) {
      const t = Math.min(1, this.thT / THROW_DUR);
      this.dummy.position.set(this.thFromX + (this.thToX - this.thFromX) * t, this.thFromY + Math.sin(t * Math.PI) * 1.1, this.thFromZ + (this.thToZ - this.thFromZ) * t);
      this.dummy.rotation.set(t * 9, t * 4, 0); this.dummy.scale.set(1, 1, 1);
    } else {
      this.dummy.position.set(0, -10, 0); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(0.01, 0.01, 0.01);
    }
    this.dummy.updateMatrix();
    this.bottles.setMatrixAt(ti, this.dummy.matrix);
    this.bottles.setColorAt(ti, COL_BOTTLE[0]);
  }

  private stepHops(dt: number): boolean {
    let dirty = false;
    for (let i = 0; i < TOTAL; i++) {
      if (this.state[i] === 1) continue;
      if (this.hopProg[i] >= 0) {
        dirty = true;
        this.hopProg[i] += dt / HOP_DUR;
        if (this.hopProg[i] >= 1) { this.hopLane[i] = this.hopTo[i]; this.hopProg[i] = -1; this.hopTimer[i] = 1.1 + Math.random() * 1.1; }
      } else {
        this.hopTimer[i] -= dt;
        if (this.hopTimer[i] <= 0) {
          let to = this.hopLane[i];
          while (to === this.hopLane[i]) to = Math.floor(Math.random() * 3);
          this.hopFrom[i] = this.hopLane[i]; this.hopTo[i] = to; this.hopProg[i] = 0; dirty = true;
        }
      }
    }
    return dirty;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead) return;
    const p = this.game.player.position;
    if (!this.openHours()) { this.game.hud.toast('BOTTLE SMASH CLOSED', 'Runs go 14:00-20:00'); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > START_RADIUS) { this.game.hud.toast('BOTTLE SMASH RUN', 'Go to the start ring at the sign first'); return; }
    if (!this.game.player.vehicle) {
      const sv = (this.game as any).spawnVehicle;
      if (typeof sv === 'function' && 'sedan' in VEHICLE_SPECS) {
        try {
          this.spawnedCar = sv.call(this.game, 'sedan', new THREE.Vector3(CX + 5, this.ground(CX + 5, CZ + 3) + 0.9, CZ + 3), -Math.PI / 2, 0xd8382a);
          this.game.hud.toast('HOPPED IN', 'A car is yours for the run - smash the stands');
        } catch { this.game.hud.toast('BOTTLE SMASH RUN', 'Get in a car first - stands only fall under a bumper'); return; }
      } else { this.game.hud.toast('BOTTLE SMASH RUN', 'Get in a car first - stands only fall under a bumper'); return; }
    }
    this.active = true;
    this.state.fill(0);
    this.smashed = 0;
    this.streak = 0; this.throwCd = 0; this.thActive = false;
    for (let i = 0; i < TOTAL; i++) {
      this.hopLane[i] = Math.floor(Math.random() * 3);
      this.hopFrom[i] = this.hopLane[i]; this.hopTo[i] = this.hopLane[i]; this.hopProg[i] = -1;
      this.hopTimer[i] = 0.9 + Math.random() * 1.3;
    }
    this.timeLeft = ROUND_SECONDS; this.runStart = this.game.time;
    this.resetAt = this.game.time + RESET_SECONDS; this.resettingUntil = 0;
    this.acc = 0; this.caughtCd = 0; this.flee = 0;
    this.bottles.visible = true;
    this.refreshBottles();
    this.spawnBouncer();
    this.game.bus.emit('mission', { kind: 'start', id: 'bottle-smash-run', text: `Smash ${TOTAL} bottle stands in 4 minutes` });
    this.game.hud.toast('BOTTLE SMASH RUN!', `Bottles hop - throw between hops, bank two in a line - finish pays ${PAY.big} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnBouncer() {
    if (this.bouncer) { try { this.group.remove(this.bouncer.object); } catch { /* gone */ } this.bouncer = null; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', false, () => 0.61)); } catch { /* default look */ }
    const s = STANDS[0];
    m.object.position.set(s.x + 2.5, this.ground(s.x + 2.5, s.z), s.z + 1.5); m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.bouncer = m;
  }

  private smash() {
    if (!this.active) return;
    const i = this.current();
    if (i < 0 || this.state[i] === 1) return;
    const midReset = this.game.time < this.resettingUntil;
    this.smashStand(i, 'ram');
    if (midReset) {
      this.timeLeft -= 10;
      this.resettingUntil = 0;
      this.game.hud.toast(`STAND ${this.smashed}/${TOTAL} SMASHED!`, 'Mid-reset ram - 10 seconds off');
    }
  }

  private smashStand(i: number, how: 'ram' | 'throw' | 'bank') {
    if (!this.active || this.state[i] === 1) return;
    this.state[i] = 1;
    this.smashed++;
    this.streak++;
    const fast = this.game.time - this.runStart < DOUBLE_WINDOW;
    const pay = PAY.petty * (fast ? 2 : 1) + Math.min(50, (this.streak - 1) * 10);
    this.game.hud.toast(how === 'bank' ? `BANKED TWO! ${this.smashed}/${TOTAL} SMASHED!` : `STAND ${this.smashed}/${TOTAL} SMASHED!`,
      how === 'bank' ? `Next stand in line - +${pay} dollars, streak x${this.streak}` : `+${pay} dollars${fast ? ' - DOUBLE, under 40 s!' : ''}${this.streak > 1 ? ` - streak x${this.streak}` : ''}`);
    this.game.bus.emit('cash', { amount: pay, reason: `bottle stand ${this.smashed}${fast ? ' (double)' : ''}${how === 'bank' ? ' (banked)' : ''}` });
    this.game.shake = Math.max(this.game.shake, 0.03);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactGlass_medium_000.ogg', { volume: 0.6, position: new THREE.Vector3(STANDS[i].x, 1.2, STANDS[i].z) }); } catch { /* optional */ }
    this.resetAt = this.game.time + RESET_SECONDS;
    this.refreshBottles();
    if (this.smashed >= TOTAL) this.end(true);
  }

  private throwBottle() {
    if (!this.active || this.thActive || this.throwCd > 0 || this.game.dead) return;
    const i = this.current();
    if (i < 0) return;
    const p = this.game.player.position, s = STANDS[i];
    if (Math.hypot(p.x - s.x, p.z - s.z) > THROW_RADIUS) return;
    this.thActive = true; this.thT = 0; this.thStand = i;
    this.thFromX = p.x; this.thFromY = p.y + 1.4; this.thFromZ = p.z;
    this.thToX = s.x + this.laneVal(i); this.thToZ = s.z;
    this.thLane = this.hopLane[i];
    this.throwCd = THROW_CD;
    this.refreshBottles();
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  private resolveThrow() {
    this.thActive = false;
    const i = this.thStand;
    if (!this.active || i < 0 || this.state[i] === 1) { this.refreshBottles(); return; }
    if (this.hopLane[i] !== this.thLane || this.hopProg[i] >= 0) {
      this.streak = 0;
      this.game.hud.toast('MISSED THROW!', 'Bottles hopped - streak lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
      this.refreshBottles();
      return;
    }
    this.smashStand(i, 'throw');
    if (!this.active) return; // last stand ended the run
    const j = i + 1;
    if (j >= TOTAL || this.state[j] === 1) return;
    const p = this.game.player.position, a = STANDS[i], b = STANDS[j];
    const ax = a.x - p.x, az = a.z - p.z, bx = b.x - p.x, bz = b.z - p.z;
    const ang = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
    if (ang < BANK_ANGLE && Math.hypot(bx, bz) < BANK_RANGE && Math.hypot(b.x - a.x, b.z - a.z) < BANK_GAP) this.smashStand(j, 'bank');
  }

  private resetCheck() {
    if (!this.active || this.current() < 0) return;
    if (this.game.time >= this.resetAt && this.game.time >= this.resettingUntil) {
      this.resettingUntil = this.game.time + RESET_WINDOW;
      this.resetAt = this.game.time + RESET_SECONDS;
      this.refreshBottles();
      this.game.hud.toast('STAND RESETTING!', 'Bottles restock - ramming now costs 10 seconds');
    }
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.thActive = false; this.streak = 0;
    for (let i = 0; i < TOTAL; i++) this.hopProg[i] = -1;
    this.resettingUntil = 0;
    this.refreshBottles();
    this.ring.setVisible(false); this.beacon.setVisible(false);
    if (this.bouncer) { try { this.group.remove(this.bouncer.object); } catch { /* gone */ } this.bouncer = null; }
    this.setHud('');
    if (ok) {
      this.wins++;
      const used = ROUND_SECONDS - Math.max(0, this.timeLeft);
      if (!this.bestTime || used < this.bestTime) this.bestTime = Math.round(used * 10) / 10;
      this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'bottle smash run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bottle-smash-run', text: `${TOTAL} stands smashed - +${PAY.big} dollars` });
      this.game.hud.toast('SHARDS FOR DAYS!', `${TOTAL} stands - +${PAY.big} dollars${this.bestTime ? ` - best ${this.bestTime}s` : ''}`);
      try { this.game.wanted?.addHeat?.(-25); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bottle-smash-run', text: why || 'Run over' });
      this.game.hud.toast('RUN OVER', why || 'The stands still stand');
    }
    this.dropCar();
  }

  private dropCar() {
    if (this.spawnedCar && !this.spawnedCar.destroyed && this.game.player.vehicle !== this.spawnedCar) {
      try { this.game.removeVehicle(this.spawnedCar); } catch { /* gone */ }
      this.spawnedCar = null;
    }
  }

  private updateBouncer(dt: number) {
    const b = this.bouncer; if (!b) return;
    try { b.update(dt); } catch { /* not ready */ }
    const o = b.object;
    if (this.caughtCd > 0) this.caughtCd -= dt;
    const p = this.game.player.position;
    if (this.flee > 0) {
      this.flee -= dt;
      const dx = o.position.x - p.x, dz = o.position.z - p.z, d = Math.hypot(dx, dz) || 1;
      o.position.x += (dx / d) * 5 * dt; o.position.z += (dz / d) * 5 * dt; o.position.y = this.ground(o.position.x, o.position.z); o.rotation.y = Math.atan2(dx, dz);
      return;
    }
    const i = this.current();
    const tx = i >= 0 ? STANDS[i].x + 2.5 : CX, tz = i >= 0 ? STANDS[i].z + 1.5 : CZ;
    const dx = tx - o.position.x, dz = tz - o.position.z, d = Math.hypot(dx, dz);
    if (d > 0.8) {
      const step = Math.min(d, 3.2 * dt);
      o.position.x += dx / d * step; o.position.z += dz / d * step; o.position.y = this.ground(o.position.x, o.position.z); o.rotation.y = Math.atan2(dx, dz);
      try { b.play('walk', 0.1); } catch { /* not ready */ }
    } else try { b.play('idle', 0.1); } catch { /* not ready */ }
    if (this.caughtCd <= 0 && Math.hypot(p.x - o.position.x, p.z - o.position.z) < CATCH_RADIUS) {
      this.caughtCd = 12; this.flee = 1.6;
      this.timeLeft -= 10;
      try { this.game.wanted?.addHeat?.(25); } catch { /* optional */ }
      this.game.hud.toast('BOUNCER CAUGHT YOU!', '10 seconds off - +25 heat');
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.bottles.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;

    if (!this.active) {
      this.startRing.set(CX, this.ground(CX, CZ) + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(camNear);
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ;
        this.blip.color = this.openHours() ? '#f2c230' : '#888888'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
      }
      if (!this.game.dead && this.openHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < START_RADIUS * START_RADIUS) {
        (this.game as any).interact?.offer({
          id: 'bottle-smash-start', x: CX, y: 1, z: CZ, r: START_RADIUS, priority: 4, vehicleOk: true,
          label: `Bottle Smash Run - ${TOTAL} stands, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(camNear ? `BOTTLE SMASH - ${this.openHours() ? `${TOTAL} stands, ${PAY.petty} dollars each, finish ${PAY.big} dollars` : 'closed - runs 14:00-20:00'} - wins ${this.wins}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - ${this.smashed}/${TOTAL} stands`); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-run'); return; }
    if (this.throwCd > 0) this.throwCd -= dt;
    if (this.stepHops(dt)) this.refreshBottles();
    if (this.thActive) {
      this.thT += dt;
      if (this.thT >= THROW_DUR) this.resolveThrow();
      else this.refreshBottles();
    }

    const veh = this.game.player.vehicle;
    const i = this.current();
    if (i >= 0 && !this.thActive && this.throwCd <= 0 && !this.game.dead && Math.hypot(p.x - STANDS[i].x, p.z - STANDS[i].z) < THROW_RADIUS) {
      (this.game as any).interact?.offer({
        id: 'bottle-smash-throw', x: STANDS[i].x, y: 1.2, z: STANDS[i].z, r: THROW_RADIUS, priority: 4, vehicleOk: true,
        label: 'THROW BOTTLE - time it between hops, bank two in a line!',
        act: () => this.throwBottle(),
      });
    }
    if (i >= 0 && veh && !this.game.dead) {
      const s = STANDS[i];
      if (Math.hypot(veh.position.x - s.x, veh.position.z - s.z) < RAM_RADIUS) {
        (this.game as any).interact?.offer({
          id: 'bottle-smash-ram', x: s.x, y: 1.2, z: s.z, r: RAM_RADIUS, priority: 5, vehicleOk: true, hold: HOLD_SECS,
          label: this.game.time < this.resettingUntil ? `RAM STAND ${i + 1}/${TOTAL} - RESETTING, 10 s penalty!` : `RAM STAND ${i + 1}/${TOTAL} - hold to smash`,
          act: () => this.smash(),
        });
      }
    }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.resetCheck(); }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 160) this.updateBouncer(dt);

    if (i >= 0) {
      const s = STANDS[i], ex = s.x + this.laneVal(i);
      this.blip.x = ex; this.blip.z = s.z; this.blip.color = this.game.time < this.resettingUntil ? '#ff4444' : '#f2c230'; this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      this.ring.set(ex, this.ground(s.x, s.z) + 0.06, s.z, 2.4 + Math.sin(this.game.time * 5) * 0.35);
      this.ring.setVisible(true);
      this.beacon.setTRS(ex, this.ground(s.x, s.z), s.z, 1.4, 18, 1.4);
      this.beacon.setVisible(true);
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`BOTTLE SMASH - ${this.smashed}/${TOTAL} STANDS - ${mins}:${String(secs).padStart(2, '0')} LEFT${this.streak > 1 ? ` - STREAK x${this.streak}` : ''}${this.game.time < this.resettingUntil ? ' - STAND RESETTING!' : ''}${veh ? '' : ' - GET BACK IN YOUR CAR'}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, smashed: this.smashed, total: TOTAL,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins,
      open: this.openHours(), resetting: this.game.time < this.resettingUntil, x: CX, z: CZ,
      streak: this.streak, hopLane: this.current() >= 0 ? this.laneVal(this.current()) : 0, throwing: this.thActive,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-bottle-smash') ?? '{}'); this.wins = Number(s.wins) || 0; this.bestTime = Number(s.bestTime) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-bottle-smash', JSON.stringify({ wins: this.wins, bestTime: this.bestTime })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true; this.active = false; this.thActive = false;
    try { this.bottles.dispose(); this.ring.remove(); this.beacon.remove(); this.startRing.remove(); } catch { /* already gone */ }
    if (this.bouncer) { try { this.group.remove(this.bouncer.object); } catch { /* gone */ } this.bouncer = null; }
    this.dropCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).bottleSmashRun;
  }
}
