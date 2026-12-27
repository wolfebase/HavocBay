/**
 * S1550 - Domino Demolition: a line you lay, then watch (G6 chain reaction).
 * You place up to 12 dominoes anywhere on the pad with an offer, then one
 * push lights a 1 s fuse and the fall branches to every domino within 3 m.
 * A second push mid-fall re-ignites every fallen domino within 3 m and
 * branches again; re-falls count, so a timed second push doubles the chain.
 * A straight run pays flat; a chain of 8+ banks PAY.gig scaled by turns
 * (+25% per corner). A gap over 3 m strands the fall and costs 10 s.
 * One instanced 'box' batch of 12 thin dominoes (R3), one blip (R8),
 * 1 Hz fuse check (R14), one wandering worker ped (R9). Perf: one batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 369, CZ = -70; // sign on the pavement, 12 m south of the street z = -82
const NEAR = 320, PED_NEAR = 140;
const MAX = 12, PAD = 10, REACH = 3.0, RUN_S = 120, GIG_NEED = 8;
const STAND = 0, FALLING = 1, DOWN = 2;
const COL_WOOD = new THREE.Color(0xb07a3e);
const COL_FALL = new THREE.Color(0xe8822e);
const COL_DOWN = new THREE.Color(0x6e4a24);

interface Dom { x: number; z: number; yaw: number; placed: boolean; state: number; fallT: number; fallDx: number; fallDz: number; counted: boolean }
interface Pending { idx: number; delay: number; dx: number; dz: number; from: number }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class DominoDemolition implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private doms!: InstBatch;
  private ring!: ReturnType<typeof inst.add>;
  private blip: Blip = { x: CX, z: CZ, color: '#ffc832', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private dummy = new THREE.Object3D();
  private disposed = false;
  private phase: 'idle' | 'lay' | 'fuse' | 'falling' | 'done' = 'idle';
  private domsArr: Dom[] = Array.from({ length: MAX }, () => ({ x: 0, z: 0, yaw: 0, placed: false, state: STAND, fallT: 0, fallDx: 0, fallDz: 0, counted: false }));
  private pending: Pending[] = [];
  private timeLeft = 0;
  private fallen = 0;
  private turns = 0;
  private fuseLeft = 0;
  private pushIdx = -1;
  private misfireDone = false;
  private secondPushUsed = false;
  private secondPushCount = 0;
  private distinctFallen = 0;
  private lastResult = '';
  private acc = 0;
  private wins = 0;
  private worker: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).dominoDemolition = this;
    this.group.name = 'domino-demolition';
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.doms = inst.batch('box', MAX, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffc832, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnWorker();
    this.refreshAll();
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-run'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'domino', name: 'DOMINO', glyph: 'D', bg: '#8a5a2b',
        rows: () => [
          { t: 'Domino Demolition', s: this.phase === 'idle' ? `Lay up to ${MAX} dominoes - 8+ banks ${PAY.gig} dollars` : this.phase === 'done' ? this.lastResult : `${this.placedCount()}/${MAX} laid - ${Math.ceil(this.timeLeft)}s left`, c: '#ffc832' },
          { t: 'Lay a line', s: this.phase === 'idle' || this.phase === 'done' ? `8+ banks ${PAY.gig} dollars, turns pay more` : 'Line live', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = (this.game as any).city?.heightAt?.(x, z); if (Number.isFinite(v)) return v; } catch { /* flat fallback */ }
    return 0;
  }
  private gy(): number { return this.ground(CX, CZ); }
  private placedCount(): number { let n = 0; for (const d of this.domsArr) if (d.placed) n++; return n; }
  private standingCount(): number { let n = 0; for (const d of this.domsArr) if (d.placed && d.state === STAND) n++; return n; }

  private buildDressing() {
    // One sign on the pavement only: blocks and rings are run-only, no slab.
    const gy = this.gy();
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => parts.push(tint(g.translate(x, y, z).toNonIndexed(), hex));
    add(new THREE.BoxGeometry(0.25, 4.2, 0.25), 0x2a2c30, CX - 3.5, gy + 2.1, CZ);
    add(new THREE.BoxGeometry(0.25, 4.2, 0.25), 0x2a2c30, CX + 3.5, gy + 2.1, CZ);
    add(new THREE.BoxGeometry(8.4, 2.2, 0.2), 0xd8542a, CX, gy + 3.6, CZ);
    add(new THREE.BoxGeometry(8.4, 0.35, 0.24), 0xffc832, CX, gy + 4.6, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'domino-sign'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private spawnWorker() {
    if (this.worker) { try { this.group.remove(this.worker.object); } catch { /* gone */ } this.worker = null; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.31)); } catch { /* default look */ }
    m.object.position.set(CX + 4, this.gy(), CZ + 2);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.worker = m;
  }

  private writeDom(i: number) {
    const d = this.domsArr[i];
    if (!d.placed) { this.dummy.position.set(0, -10, 0); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(0, 0, 0); }
    else {
      const gy = this.ground(d.x, d.z);
      this.dummy.rotation.set(0, d.yaw, 0);
      this.dummy.scale.set(0.95, 1.15, 0.24);
      if (d.state === FALLING) {
        const a = Math.min(1, d.fallT) * (Math.PI / 2);
        this.dummy.position.set(d.x + d.fallDx * 0.5 * Math.sin(a), gy + 0.57, d.z + d.fallDz * 0.5 * Math.sin(a));
        this.dummy.rotation.set(d.fallDz * a, d.yaw, -d.fallDx * a);
      } else if (d.state === DOWN) {
        this.dummy.position.set(d.x + d.fallDx * 0.62, gy + 0.12, d.z + d.fallDz * 0.62);
        this.dummy.rotation.set(d.fallDz * Math.PI / 2, d.yaw, -d.fallDx * Math.PI / 2);
      } else this.dummy.position.set(d.x, gy + 0.57, d.z);
    }
    this.dummy.updateMatrix();
    this.doms.setMatrixAt(i, this.dummy.matrix);
    this.doms.setColorAt(i, !d.placed ? COL_DOWN : d.state === STAND ? COL_WOOD : d.state === FALLING ? COL_FALL : COL_DOWN);
  }
  private refreshAll() { for (let i = 0; i < MAX; i++) this.writeDom(i); }
  private clearLayout() {
    this.pending.length = 0;
    for (const d of this.domsArr) { d.placed = false; d.state = STAND; d.fallT = 0; d.counted = false; }
    this.fallen = 0; this.turns = 0; this.pushIdx = -1; this.misfireDone = false;
    this.secondPushUsed = false; this.secondPushCount = 0; this.distinctFallen = 0;
    this.refreshAll();
  }

  start() {
    if (this.disposed || this.game.dead || this.phase === 'lay' || this.phase === 'fuse' || this.phase === 'falling') return;
    if (this.game.player.vehicle) { this.game.hud.toast('DOMINO DEMOLITION', 'Get out of the car - laying dominoes is on foot'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 12) { this.game.hud.toast('DOMINO DEMOLITION', 'Go to the start ring first'); return; }
    this.clearLayout();
    this.phase = 'lay'; this.timeLeft = RUN_S; this.acc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'domino-demolition', text: `Lay up to ${MAX} dominoes - 8+ banks ${PAY.gig} dollars, turns pay more` });
    this.game.hud.toast('LAY A LINE!', `Place up to ${MAX} dominoes - keep gaps under 3 m - push, then push again mid-fall to double it`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private placeDomino() {
    if (this.phase !== 'lay') return;
    if (this.placedCount() >= MAX) { this.game.hud.toast('LINE FULL', `${MAX} dominoes laid - push one`); return; }
    const p = this.game.player.position;
    const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
    const x = p.x + fx * 1.7, z = p.z + fz * 1.7;
    if (Math.hypot(x - CX, z - CZ) > PAD || z < -73) { this.game.hud.toast('OFF THE PAD', 'Lay dominoes on the pavement, not on the street'); return; }
    for (const d of this.domsArr) if (d.placed && (d.x - x) ** 2 + (d.z - z) ** 2 < 0.81) { this.game.hud.toast('TOO CLOSE', 'Dominoes need about 1 m between them'); return; }
    const slot = this.domsArr.findIndex((d) => !d.placed);
    if (slot < 0) return;
    const d = this.domsArr[slot];
    d.x = x; d.z = z; d.yaw = this.game.player.facing; d.placed = true; d.state = STAND; d.fallT = 0;
    this.writeDom(slot);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactWood_small_000.ogg', { volume: 0.4, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }

  private nearestStanding(x: number, z: number, maxD2: number): number {
    let best = -1, bd = maxD2;
    for (let i = 0; i < MAX; i++) { const d = this.domsArr[i]; if (!d.placed || d.state !== STAND) continue; const dd = (d.x - x) ** 2 + (d.z - z) ** 2; if (dd < bd) { bd = dd; best = i; } }
    return best;
  }
  private hasPending(i: number): boolean { for (const q of this.pending) if (q.idx === i) return true; return false; }

  private pushDomino(i: number) {
    if (this.phase !== 'lay' || i < 0) return;
    this.phase = 'fuse'; this.fuseLeft = 1; this.pushIdx = i; this.acc = 0;
    this.game.hud.toast('PUSH!', 'Fuse lit - 1 second - then push AGAIN mid-fall to re-ignite fallen dominoes');
  }

  // One second push, only mid-fall: every domino already DOWN within 3 m of
  // the player is raised and toppled again in the push direction, branching
  // again from there. Re-falls count towards the bank, so timing it doubles
  // a chain instead of trusting the first fall alone.
  private secondPush() {
    if (this.phase !== 'falling' || this.secondPushUsed || this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    const targets: number[] = [];
    for (let i = 0; i < MAX; i++) {
      const d = this.domsArr[i];
      if (d.placed && d.state === DOWN && (d.x - p.x) ** 2 + (d.z - p.z) ** 2 <= REACH * REACH) targets.push(i);
    }
    if (!targets.length) { this.game.hud.toast('NO FALLEN DOMINOES NEARBY', 'Stand within 3 m of a fallen domino to re-ignite it'); return; }
    this.secondPushUsed = true; this.secondPushCount = targets.length;
    const fx = Math.sin(this.game.player.facing), fz = Math.cos(this.game.player.facing);
    for (const i of targets) { this.domsArr[i].state = STAND; this.domsArr[i].fallT = 0; this.writeDom(i); }
    for (const i of targets) this.topple(i, fx, fz, -1);
    this.game.hud.toast('SECOND PUSH!', `${targets.length} fallen domino${targets.length === 1 ? '' : 'es'} re-ignited - branching again, count them twice`);
    try { (this.game as any).pedestrians?.scare?.(p, 25); } catch { /* crowd optional */ }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(p.x, 1, p.z) }); } catch { /* optional */ }
  }

  private topple(i: number, dx: number, dz: number, from: number) {
    const d = this.domsArr[i];
    if (!d.placed || d.state !== STAND) return;
    const len = Math.hypot(dx, dz) || 1;
    const nx = dx / len, nz = dz / len;
    if (from >= 0) {
      const f = this.domsArr[from];
      if (Math.abs(Math.atan2(Math.sin(Math.atan2(nx, nz) - Math.atan2(f.fallDx, f.fallDz)), Math.cos(Math.atan2(nx, nz) - Math.atan2(f.fallDx, f.fallDz)))) > 0.7) this.turns++;
    }
    d.state = FALLING; d.fallT = 0; d.fallDx = nx; d.fallDz = nz;
    this.writeDom(i);
    // Branching: every standing domino within reach falls, in the direction away from this one.
    let reachable = false, anyStanding = false;
    for (let j = 0; j < MAX; j++) {
      const o = this.domsArr[j];
      if (j === i || !o.placed || o.state !== STAND || this.hasPending(j)) continue;
      anyStanding = true;
      const ox = o.x - d.x, oz = o.z - d.z, dist = Math.hypot(ox, oz);
      if (dist <= REACH) { reachable = true; this.pending.push({ idx: j, delay: 0.16 + dist * 0.12, dx: ox, dz: oz, from: i }); }
    }
    // Misfire: standing dominoes exist but none within 3 m of this fall - charge once per chain.
    if (anyStanding && !reachable && !this.misfireDone && !this.secondPushUsed) {
      this.misfireDone = true;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('MISFIRE!', 'Gap over 3 m - the chain strands - 10 s lost');
      try { this.game.wanted?.addHeat?.(10); } catch { /* wanted optional */ }
    }
  }

  private land(i: number) {
    const d = this.domsArr[i];
    d.state = DOWN; d.fallT = 1; this.fallen++;
    if (!d.counted) { d.counted = true; this.distinctFallen++; }
    this.writeDom(i);
    this.game.shake = Math.max(this.game.shake, 0.015);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactWood_medium_000.ogg', { volume: 0.5, position: new THREE.Vector3(d.x, 1, d.z) }); } catch { /* optional */ }
    let anyFalling = false;
    for (const o of this.domsArr) if (o.state === FALLING) { anyFalling = true; break; }
    if (!anyFalling && this.pending.length === 0 && this.phase === 'falling') this.evaluate();
  }

  private evaluate() {
    const big = this.fallen >= GIG_NEED;
    const pay = big ? Math.round(PAY.gig * (1 + 0.25 * this.turns)) : this.fallen * PAY.petty;
    this.phase = 'done';
    const dbl = this.secondPushUsed && this.secondPushCount ? ` - second push re-ignited ${this.secondPushCount}` : '';
    this.lastResult = big ? `${this.fallen} falls (${this.distinctFallen}/${this.placedCount()} dominoes), ${this.turns} turn${this.turns === 1 ? '' : 's'}${dbl} - banked ${pay} dollars` : `${this.fallen} falls (${this.distinctFallen} dominoes), ${this.turns} turns${dbl} - ${pay} dollars`;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: `domino chain x${this.fallen}${this.turns ? `, ${this.turns} turns` : ''}` });
    if (big) {
      this.wins++; this.save();
      try { this.game.wanted?.addHeat?.(40 + this.turns * 15); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'domino-demolition', text: `${this.fallen} down, ${this.turns} turns - +${pay} dollars` });
      this.game.hud.toast('CHAIN BANKED!', `+${pay} dollars - ${this.fallen} down, ${this.turns} turns - the street noticed`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      if (this.fallen >= 4) { try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ } }
      this.game.bus.emit('mission', { kind: 'fail', id: 'domino-demolition', text: `${this.fallen} down - 8+ banks the gig` });
      this.game.hud.toast(this.fallen ? 'CHAIN STOPPED' : 'NOTHING FELL', `${this.fallen} down, ${this.turns} turns - 8+ banks ${PAY.gig} dollars`);
    }
  }

  private end(ok: boolean, why = '') {
    if (this.phase !== 'lay' && this.phase !== 'fuse' && this.phase !== 'falling') return;
    this.phase = 'idle';
    if (ok) { this.wins++; this.save(); }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'domino-demolition', text: why || `${this.fallen} down` });
    this.game.hud.toast('RUN OVER', `${why || 'No chain'} - ${this.fallen} down`);
    this.clearLayout();
  }

  private updateWorker(dt: number) {
    const w = this.worker; if (!w) return;
    try { w.update(dt); } catch { /* not ready */ }
    const o = w.object;
    const tx = CX + 4 + Math.sin(this.game.time * 0.25) * 3, tz = CZ + 2 + Math.cos(this.game.time * 0.19) * 2;
    const dx = tx - o.position.x, dz = tz - o.position.z, d = Math.hypot(dx, dz);
    if (d > 0.7) {
      const step = Math.min(d, 3.2 * dt);
      o.position.x += dx / d * step; o.position.z += dz / d * step;
      o.position.y = this.ground(o.position.x, o.position.z);
      o.rotation.y = Math.atan2(dx, dz);
      try { w.play('walk', 0.1); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    this.doms.visible = camNear;
    if (!camNear) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (camNear) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.phase === 'falling' || this.phase === 'fuse' ? '#ff6a3d' : '#ffc832'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
    }
    if (this.phase === 'idle' || this.phase === 'done') {
      // Rings and blocks are run-only: a visitor sees just the sign.
      this.ring.setVisible(false);
      this.doms.visible = false;
      if (Math.hypot(cam.x - CX, cam.z - CZ) < PED_NEAR) this.updateWorker(dt);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'domino-start', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: this.phase === 'done' ? `Lay a new line - 8+ banks ${PAY.gig} dollars, turns pay more` : `Domino Demolition - lay ${MAX} dominoes, 8+ banks ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.phase === 'done' ? `DOMINO - last chain: ${this.lastResult} - wins ${this.wins}` : `DOMINO DEMOLITION - lay up to ${MAX} dominoes, push once, 8+ banks ${PAY.gig} dollars - wins ${this.wins}`);
      return;
    }

    this.doms.visible = true;
    // Laying / fuse / falling: the clock runs, the fuse check is 1 Hz.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-run'); return; }
    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      if (this.phase === 'fuse') {
        this.fuseLeft -= 1;
        if (this.fuseLeft <= 0 && this.pushIdx >= 0) {
          const d = this.domsArr[this.pushIdx];
          if (d.placed && d.state === STAND) { this.phase = 'falling'; this.topple(this.pushIdx, d.x - p.x, d.z - p.z, -1); }
          else this.phase = 'falling'; // pushed domino was hit meanwhile: chain dies, evaluate at once
          if (this.phase === 'falling' && this.pending.length === 0 && this.fallen === 0 && !this.domsArr.some((o) => o.state === FALLING)) this.evaluate();
        }
      }
    }
    if (this.phase === 'falling') {
      for (let i = 0; i < MAX; i++) {
        const d = this.domsArr[i];
        if (d.state !== FALLING) continue;
        d.fallT += dt * 2.4;
        if (d.fallT >= 1) { d.fallT = 1; this.writeDom(i); this.land(i); if (this.phase !== 'falling') return; }
        else this.writeDom(i);
      }
      for (let k = this.pending.length - 1; k >= 0; k--) {
        const q = this.pending[k]; q.delay -= dt;
        if (q.delay <= 0) { this.pending.splice(k, 1); this.topple(q.idx, q.dx, q.dz, q.from); }
      }
    }
    if (this.phase === 'fuse' && this.pushIdx >= 0) {
      const d = this.domsArr[this.pushIdx];
      this.ring.set(d.x, this.ground(d.x, d.z) + 0.06, d.z, 1.6 + Math.sin(this.game.time * 12) * 0.25);
      this.ring.setColor(this.fuseLeft > 0 ? 0xff6a3d : 0x3cdc5a);
      this.ring.setVisible(true);
    } else if (this.phase === 'lay') {
      this.ring.set(CX, this.gy() + 0.06, CZ, 3); this.ring.setVisible(true);
    } else this.ring.setVisible(false);
    if (Math.hypot(cam.x - CX, cam.z - CZ) < PED_NEAR) this.updateWorker(dt);

    if (this.phase === 'lay' && !this.game.player.vehicle && !this.game.dead) {
      if (this.placedCount() < MAX) {
        (this.game as any).interact?.offer({
          id: 'domino-place', x: p.x, y: 1, z: p.z, r: 2, priority: 5,
          label: `Place domino ${this.placedCount() + 1}/${MAX} ahead of you - keep gaps under 3 m`,
          act: () => this.placeDomino(),
        });
      }
      const near = this.nearestStanding(p.x, p.z, 12.25); // 3.5 m
      if (near >= 0) {
        (this.game as any).interact?.offer({
          id: `domino-push-${near}`, x: this.domsArr[near].x, y: 1, z: this.domsArr[near].z, r: 3.5, priority: 6, hold: 0.5,
          label: `Hold to push - 1 s fuse - ${this.placedCount()} laid, 8+ banks ${PAY.gig} dollars, turns pay more`,
          act: () => this.pushDomino(near),
        });
      }
      if (this.placedCount() > 0) {
        (this.game as any).interact?.offer({
          id: 'domino-clear', x: CX, y: 1, z: CZ, r: 10, priority: 3,
          label: 'Clear this line and start over', act: () => this.clearLayout(),
        });
      }
    }
    if (this.phase === 'falling' && !this.secondPushUsed && !this.game.player.vehicle && !this.game.dead) {
      let nearDown = 0;
      for (const d of this.domsArr) if (d.placed && d.state === DOWN && (d.x - p.x) ** 2 + (d.z - p.z) ** 2 <= REACH * REACH) nearDown++;
      if (nearDown) {
        (this.game as any).interact?.offer({
          id: 'domino-second-push', x: p.x, y: 1, z: p.z, r: 3.5, priority: 7, hold: 0.5,
          label: `HOLD second push - re-ignite ${nearDown} fallen domino${nearDown === 1 ? '' : 'es'} and double the chain`,
          act: () => this.secondPush(),
        });
      }
    }
    const secs = Math.max(0, Math.ceil(this.timeLeft));
    this.setHud(this.phase === 'fuse' ? `DOMINO - FUSE LIT - ${secs}s left` : this.phase === 'falling' ? (this.secondPushUsed ? `DOMINO - CHAIN RUNNING - ${this.fallen} falls (${this.distinctFallen} dominoes), ${this.turns} turns - ${secs}s left` : `DOMINO - CHAIN RUNNING - ${this.fallen} down - second push ready near a fallen domino - ${secs}s left`) : `DOMINO - laid ${this.placedCount()}/${MAX} - push, then push again mid-fall - 8+ banks ${PAY.gig} dollars (turns +25%) - ${secs}s left${this.game.player.vehicle ? ' - GET ON FOOT' : ''}`);
  }

  stop() { this.end(false, 'Run stopped'); }
  cancel() { this.stop(); }
  busy(): boolean { return this.phase === 'lay' || this.phase === 'fuse' || this.phase === 'falling'; }
  debug() {
    return { active: this.busy(), visible: this.group.visible, phase: this.phase, placed: this.placedCount(), standing: this.standingCount(), fallen: this.fallen, distinctFallen: this.distinctFallen, turns: this.turns, fuseLeft: this.fuseLeft, secondPushUsed: this.secondPushUsed, secondPushCount: this.secondPushCount, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-domino') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-domino', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.phase = 'idle';
    try { this.doms.dispose(); this.ring.remove(); } catch { /* already gone */ }
    if (this.worker) { try { this.group.remove(this.worker.object); } catch { /* gone */ } this.worker = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).dominoDemolition;
  }
}
