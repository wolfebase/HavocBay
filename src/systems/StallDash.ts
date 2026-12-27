/**
 * S1383 - Stall Dash: knock the row, scatter the crowd.
 * The fun is a chain reaction on foot - sprint through a market row and
 * stalls fall into each other, each stall knocked by another stall
 * multiplies the combo, and the crowd scatters ahead of you. One inst
 * stall batch (16 stalls, R3) on the (432, -176) pavement row, 10:00-19:00,
 * on foot. An interact.offer (R4) starts a 3-minute dash: knock 12
 * stalls, a stall felled by another stall pays PAY.petty times the
 * combo, a chain of 8 pays PAY.gig, and a stall hit while wanted pays
 * +25%. A vendor ped (R9) rebuilds one stall every 30 s. Perf: one
 * stall batch, at most 6 crowd peds + 1 vendor, one blip, 1 Hz rebuild
 * check, skip in a vehicle. game.pedestrians is reached with ?. and
 * scared on every fall; local crowd peds are the fallback.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 432, CZ = -176;
const NEAR = 320;
const TOTAL = 16, GOAL = 12, ROUND_SECONDS = 180;
const KNOCK_RADIUS = 2.6, KNOCK_SPEED = 2.5, CHAIN_RADIUS = 3.8;
const STALL_SCALE = 0.72; // 3.5 m stall -> 2.52 m wide, fits the 2.7 m row spacing
const FRUIT = [0xe2571e, 0x7fae2e, 0xd2242c, 0xf0b429];
const COL_STAND = new THREE.Color(0xffffff);
const COL_DOWN = new THREE.Color(0x9a8a76);
const _dummy = new THREE.Object3D();
const _q = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _scl = new THREE.Vector3(1, 1, 1);

interface Stall { x: number; z: number; gy: number; state: number; delay: number; t: number; dirX: number; dirZ: number; depth: number; downAt: number; }
interface Ped { model: CharacterModel; hx: number; hz: number; tx: number; tz: number; fleeT: number; wanderT: number; }

export class StallDash implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private stalls!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private list: Stall[] = [];
  private knocked = 0;
  private timeLeft = 0;
  private chainCount = 0;
  private bestChain = 0;
  private lastFallAt = -1e9;
  private gigPaid = false;
  private acc = 0;
  private wins = 0;
  private crowd: Ped[] = [];
  private vendor: CharacterModel | null = null;
  private vendorTarget = -1;
  private rebuildCd = 0;
  private vendorHomeX = CX - 4;
  private vendorHomeZ = CZ - 2;
  private spills: (InstHandle[] | null)[] = new Array(TOTAL).fill(null);

  constructor(private game: Game) {
    (game as any).stallDash = this;
    this.group.name = 'stall-dash';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    for (let i = 0; i < TOTAL; i++) {
      const x = CX + i * 2.7, z = CZ;
      this.list.push({ x, z, gy: this.ground(x, z), state: 0, delay: 0, t: 0, dirX: 1, dirZ: 0, depth: 0, downAt: 0 });
    }
    this.buildDressing();
    if (!inst.hasKind('stall-dash-stall')) {
      inst.defineKind('stall-dash-stall', props.geometry('stall').lit!, props.material);
    }
    this.stalls = inst.batch('stall-dash-stall', TOTAL, { owner: this.group, color: 0xffffff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.refreshAll();
    this.spawnCrowd();
    this.spawnVendor();
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down mid-dash'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'stall-dash', name: 'STALLS', glyph: 'S', bg: '#a62c1c',
        rows: () => [
          { t: 'Stall Dash', s: this.active ? `${this.knocked}/${GOAL} stalls - chain x${Math.max(1, this.chainCount)} - ${Math.ceil(this.timeLeft)}s left` : '10:00-19:00, knock 12 stalls, finish pays gig', c: '#ffd23f' },
          { t: 'Start a dash', s: this.active ? 'Dash live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0.18;
  }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 19; }
  private wanted(): boolean { return this.game.wanted.level > 0; }

  private buildDressing() {
    props.add(this.group, 'sign', { x: CX - 2, y: this.ground(CX - 2, CZ - 4), z: CZ - 4, rotY: 0, scale: 1.6, text: 'KNOCK 12\nWIN', color: 0xc8322f });
    props.add(this.group, 'crates', { x: CX - 7, y: this.ground(CX - 7, CZ - 7), z: CZ - 7, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 6, y: this.ground(CX - 6, CZ - 9), z: CZ - 9, rotY: -0.2, color: 0xb98a58 });
    props.add(this.group, 'crates', { x: CX + 8, y: this.ground(CX + 8, CZ - 10), z: CZ - 10, rotY: 0.5 });
    props.add(this.group, 'barrels', { x: CX + 7, y: this.ground(CX + 7, CZ - 3), z: CZ - 3, rotY: 0.15, color: 0xc8432a });
    props.add(this.group, 'barrels', { x: CX + 7, y: this.ground(CX + 7, CZ - 7), z: CZ - 7, rotY: -0.4, color: 0x2f6f9f });
    props.add(this.group, 'lamp', { x: CX - 5, y: this.ground(CX - 5, CZ - 2), z: CZ - 2 });
    props.add(this.group, 'cart', { x: CX - 6, y: this.ground(CX - 6, CZ - 12), z: CZ - 12, rotY: 0.35, color: 0x2f9a5a });
    props.add(this.group, 'cones', { x: CX - 4, y: this.ground(CX - 4, CZ - 10), z: CZ - 10, rotY: Math.PI / 2 });
  }

  private refreshStall(i: number) {
    const s = this.list[i];
    _dummy.position.set(s.x, s.gy, s.z);
    _dummy.rotation.set(0, i % 2 ? 0.08 : -0.08, 0); // front (+z) faces south, width runs along the row
    _dummy.scale.set(STALL_SCALE, STALL_SCALE, STALL_SCALE);
    if (s.state === 2) {
      _dummy.position.set(s.x + s.dirX * 0.5, s.gy + 0.25, s.z + s.dirZ * 0.5);
      _axis.set(-s.dirZ, 0, s.dirX).normalize();
      _q.setFromAxisAngle(_axis, Math.PI / 2 * 0.92);
      _dummy.quaternion.copy(_q);
    }
    _dummy.updateMatrix();
    this.stalls.setMatrixAt(i, _dummy.matrix);
    this.stalls.setColorAt(i, s.state === 0 ? COL_STAND : COL_DOWN);
  }
  private clearSpill(i: number) { const h = this.spills[i]; if (h) { for (const x of h) x.remove(); this.spills[i] = null; } }
  private clearAllSpills() { for (let i = 0; i < TOTAL; i++) this.clearSpill(i); }
  private spillFruit(i: number, dirX: number, dirZ: number) {
    this.clearSpill(i);
    const s = this.list[i], out: InstHandle[] = [];
    for (let k = 0; k < 5; k++) {
      const fwd = 0.7 + Math.random() * 0.9, side = (Math.random() - 0.5) * 1.1;
      out.push(inst.add('sphere', { x: s.x + dirX * fwd - dirZ * side, y: s.gy + 0.1, z: s.z + dirZ * fwd + dirX * side, scale: 0.09 + Math.random() * 0.05, color: FRUIT[k % FRUIT.length], owner: this.group }));
    }
    this.spills[i] = out;
  }
  private refreshAll() { for (let i = 0; i < TOTAL; i++) this.refreshStall(i); }

  private spawnCrowd() {
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13)); } catch { /* default */ }
      const hx = CX + i * 4.5, hz = CZ - 4 - (i % 2) * 2;
      m.object.position.set(hx, this.ground(hx, hz), hz);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.crowd.push({ model: m, hx, hz, tx: hx, tz: hz, fleeT: 0, wanderT: 1 + i });
    }
  }
  private spawnVendor() {
    if (this.vendor) { try { this.group.remove(this.vendor.object); } catch { /* gone */ } this.vendor = null; }
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('worker', false, () => 0.47)); } catch { /* default */ }
    m.object.position.set(this.vendorHomeX, this.ground(this.vendorHomeX, this.vendorHomeZ), this.vendorHomeZ);
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.vendor = m;
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (this.game.player.vehicle) { this.game.hud.toast('STALL DASH', 'On foot only - leave the car and sprint the row'); return; }
    if (!this.openHours()) { this.game.hud.toast('STALL DASH CLOSED', 'The market row runs 10:00-19:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 10) { this.game.hud.toast('STALL DASH', 'Go to the start ring by the sign first'); return; }
    this.active = true;
    this.knocked = 0; this.timeLeft = ROUND_SECONDS;
    this.chainCount = 0; this.bestChain = 0; this.gigPaid = false;
    this.lastFallAt = -1e9; this.acc = 0; this.rebuildCd = 0; this.vendorTarget = -1;
    for (const s of this.list) { s.state = 0; s.delay = 0; s.t = 0; s.depth = 0; }
    this.clearAllSpills();
    this.refreshAll();
    try { this.game.wanted?.addHeat?.(10); } catch { /* optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'stall-dash', text: `Knock ${GOAL} stalls in 3 minutes - chain falls for combo` });
    this.game.hud.toast('STALL DASH!', `Sprint the row - ${GOAL} stalls in 3 minutes, chain of 8 pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private fallStall(i: number, byChain: boolean, depth: number, dirX: number, dirZ: number) {
    const s = this.list[i];
    if (s.state !== 0) return;
    const now = this.game.time;
    if (now - this.lastFallAt > 1.8) { this.chainCount = 0; this.gigPaid = false; }
    this.lastFallAt = now;
    s.state = 1; s.delay = byChain ? 0.22 + depth * 0.05 : 0; s.t = 0;
    s.dirX = dirX; s.dirZ = dirZ; s.depth = depth;
    this.spillFruit(i, dirX, dirZ);
    this.knocked++;
    if (byChain) {
      this.chainCount++;
      this.bestChain = Math.max(this.bestChain, this.chainCount);
      const combo = Math.min(4, depth);
      let pay = PAY.petty * combo;
      if (this.wanted()) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: `stall dash chain x${combo}` });
      this.game.hud.toast(`CHAIN x${this.chainCount}!`, `Stall felled by a stall - +${pay} dollars${this.wanted() ? ' (wanted +25%)' : ''}`);
      if (this.chainCount >= 8 && !this.gigPaid) {
        this.gigPaid = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stall dash chain of 8' });
        this.game.hud.toast('CHAIN OF 8!', `+${PAY.gig} dollars - the whole row went down`);
      }
    } else {
      let pay = Math.floor(PAY.petty / 2);
      if (this.wanted()) pay = Math.round(pay * 1.25);
      this.game.bus.emit('cash', { amount: pay, reason: 'stall dash knock' });
      this.game.hud.toast(`STALL ${this.knocked}/${GOAL}!`, `+${pay} dollars${this.wanted() ? ' (wanted +25%)' : ''}`);
    }
    this.game.shake = Math.max(this.game.shake, 0.03);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactWood_medium_000.ogg', { volume: 0.55, position: new THREE.Vector3(s.x, 1, s.z) }); } catch { /* optional */ }
    try { (this.game as any).pedestrians?.scare?.(new THREE.Vector3(s.x, 1, s.z), 14); } catch { /* optional */ }
    // Chain: standing neighbours topple into each other.
    for (let j = 0; j < TOTAL; j++) {
      if (j === i) continue;
      const o = this.list[j];
      if (o.state !== 0) continue;
      const dx = o.x - s.x, dz = o.z - s.z;
      if (dx * dx + dz * dz < CHAIN_RADIUS * CHAIN_RADIUS) {
        const d = Math.hypot(dx, dz) || 1;
        this.fallStall(j, true, depth + 1, dx / d, dz / d);
      }
    }
    if (this.knocked >= GOAL) this.end(true);
  }

  private end(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false;
    this.vendorTarget = -1;
    this.setHud('');
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'stall dash complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'stall-dash', text: `${GOAL} stalls knocked - best chain x${this.bestChain} - +${PAY.gig} dollars` });
      this.game.hud.toast('STALL DASH BANKED!', `${GOAL} stalls - best chain x${this.bestChain} - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'stall-dash', text: why || 'Dash over' });
      this.game.hud.toast('DASH OVER', why || `${this.knocked}/${GOAL} stalls - no payout`);
    }
  }

  private rebuildCheck() {
    if (this.rebuildCd > 0) return;
    let best = -1, oldest = Infinity;
    for (let i = 0; i < TOTAL; i++) {
      if (this.list[i].state === 2 && this.list[i].downAt < oldest) { oldest = this.list[i].downAt; best = i; }
    }
    if (best >= 0) this.vendorTarget = best;
  }

  private updateVendor(dt: number) {
    const v = this.vendor; if (!v) return;
    try { v.update(dt); } catch { /* not ready */ }
    const o = v.object;
    if (this.rebuildCd > 0) this.rebuildCd -= dt;
    let tx = this.vendorHomeX, tz = this.vendorHomeZ;
    if (this.active && this.vendorTarget >= 0 && this.list[this.vendorTarget].state === 2) {
      tx = this.list[this.vendorTarget].x; tz = this.list[this.vendorTarget].z;
    } else this.vendorTarget = -1;
    const dx = tx - o.position.x, dz = tz - o.position.z, d = Math.hypot(dx, dz);
    if (d > 0.8) {
      const step = Math.min(d, 3.2 * dt);
      o.position.x += dx / d * step; o.position.z += dz / d * step;
      o.position.y = this.ground(o.position.x, o.position.z);
      o.rotation.y = Math.atan2(dx, dz);
      try { v.play('walk', 0.1); } catch { /* not ready */ }
    } else {
      try { v.play('idle', 0.1); } catch { /* not ready */ }
      if (this.active && this.vendorTarget >= 0) {
        const s = this.list[this.vendorTarget];
        this.clearSpill(this.vendorTarget);
        s.state = 0; s.delay = 0; s.t = 0;
        this.vendorTarget = -1; this.rebuildCd = 30;
        this.refreshStall(this.list.indexOf(s));
        this.game.hud.toast('VENDOR RE-BUILT A STALL', 'One stall back up - knock it again for the combo');
      }
    }
  }

  private updateCrowd(dt: number) {
    const p = this.game.player.position;
    for (const c of this.crowd) {
      try { c.model.update(dt); } catch { /* not ready */ }
      const o = c.model.object;
      const dx = o.position.x - p.x, dz = o.position.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (this.active && !this.game.player.vehicle && this.game.player.moveSpeed > 3 && dist < 9 && dist > 0.01) c.fleeT = Math.max(c.fleeT, 1.4);
      if (c.fleeT > 0) {
        c.fleeT -= dt;
        const step = Math.min(dist, 5.5 * dt);
        o.position.x += dx / dist * step; o.position.z += dz / dist * step;
        o.position.y = this.ground(o.position.x, o.position.z);
        o.rotation.y = Math.atan2(dx, dz);
        try { c.model.locomote(5.5, 0.1); } catch { /* not ready */ }
        continue;
      }
      c.wanderT -= dt;
      if (c.wanderT <= 0) {
        c.wanderT = 2 + Math.random() * 3;
        c.tx = c.hx + (Math.random() - 0.5) * 8;
        c.tz = c.hz + (Math.random() - 0.5) * 8;
      }
      const wx = c.tx - o.position.x, wz = c.tz - o.position.z, wd = Math.hypot(wx, wz);
      if (wd > 0.6) {
        const step = Math.min(wd, 1.3 * dt);
        o.position.x += wx / wd * step; o.position.z += wz / wd * step;
        o.position.y = this.ground(o.position.x, o.position.z);
        o.rotation.y = Math.atan2(wx, wz);
        try { c.model.locomote(1.3, 0.1); } catch { /* not ready */ }
      } else try { c.model.play('idle', 0.1); } catch { /* not ready */ }
    }
  }

  private nearestStanding(x: number, z: number): number {
    let best = -1, bd = Infinity;
    for (let i = 0; i < TOTAL; i++) {
      if (this.list[i].state !== 0) continue;
      const d = (this.list[i].x - x) ** 2 + (this.list[i].z - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.stalls.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }
    const p = this.game.player.position;

    if (!this.active) {
      this.ring.set(CX, this.ground(CX, CZ) + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setVisible(camNear);
      if (camNear) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 9; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'stall-dash-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: this.openHours() ? `Stall Dash - knock ${GOAL} stalls, finish pays ${PAY.gig} dollars` : 'Stall Dash closed - open 10:00-19:00',
          act: () => this.start(),
        });
      }
      this.setHud(camNear && !this.game.player.vehicle ? `STALL DASH - knock ${GOAL} stalls (chain of 8 pays ${PAY.gig} dollars), finish ${PAY.gig} dollars - dashes won ${this.wins}` : '');
      if (camNear) { this.updateCrowd(dt); this.updateVendor(dt); }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - ${this.knocked}/${GOAL} stalls`); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-dash'); return; }

    // Falling stalls animate and land.
    for (let i = 0; i < TOTAL; i++) {
      const s = this.list[i];
      if (s.state !== 1) continue;
      if (s.delay > 0) { s.delay -= dt; continue; }
      s.t += dt * 2.4;
      const k = Math.min(1, s.t);
      _dummy.position.set(s.x + s.dirX * 0.5 * k, s.gy + 0.25 * k, s.z + s.dirZ * 0.5 * k);
      _dummy.rotation.set(0, i % 2 ? 0.08 : -0.08, 0);
      _axis.set(-s.dirZ, 0, s.dirX).normalize();
      _q.setFromAxisAngle(_axis, (Math.PI / 2 * 0.92) * k);
      _dummy.quaternion.copy(_q);
      _dummy.scale.set(STALL_SCALE, STALL_SCALE, STALL_SCALE);
      _dummy.updateMatrix();
      this.stalls.setMatrixAt(i, _dummy.matrix);
      this.stalls.setColorAt(i, COL_DOWN);
      if (k >= 1) { s.state = 2; s.downAt = this.game.time; this.refreshStall(i); }
    }
    if (!this.active) return;

    // On foot and sprinting: knock standing stalls.
    if (!this.game.player.vehicle && this.game.player.moveSpeed > KNOCK_SPEED) {
      for (let i = 0; i < TOTAL; i++) {
        const s = this.list[i];
        if (s.state !== 0) continue;
        if (Math.hypot(p.x - s.x, p.z - s.z) < KNOCK_RADIUS) {
          const d = Math.hypot(p.x - s.x, p.z - s.z) || 1;
          this.fallStall(i, false, 0, (s.x - p.x) / d, (s.z - p.z) / d);
          break;
        }
      }
      if (!this.active) return;
    }

    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.rebuildCheck(); }
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 180) { this.updateCrowd(dt); this.updateVendor(dt); }

    const near = this.nearestStanding(p.x, p.z);
    const bx = near >= 0 ? this.list[near].x : CX;
    const bz = near >= 0 ? this.list[near].z : CZ;
    this.blip.x = bx; this.blip.z = bz; this.blip.color = '#ffd23f'; this.blip.size = 11;
    this.game.frameBlips.push(this.blip);
    this.ring.set(bx, this.ground(bx, bz) + 0.06, bz, 2.2 + Math.sin(this.game.time * 5) * 0.35);
    this.ring.setVisible(true);
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`STALL DASH - ${this.knocked}/${GOAL} - chain x${Math.max(1, this.chainCount)} - ${mins}:${String(secs).padStart(2, '0')} left${this.game.player.vehicle ? ' - ON FOOT TO KNOCK' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, knocked: this.knocked, goal: GOAL,
      chain: this.chainCount, bestChain: this.bestChain,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins,
      open: this.openHours(), crowd: this.crowd.length, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-stall-dash') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-stall-dash', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearAllSpills();
    try { this.stalls.dispose(); this.ring.remove(); } catch { /* already gone */ }
    for (const c of this.crowd) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    this.crowd.length = 0;
    if (this.vendor) { try { this.group.remove(this.vendor.object); } catch { /* gone */ } this.vendor = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).stallDash;
  }
}
