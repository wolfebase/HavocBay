/**
 * S1982 - Curfew Crate Run: the crates only move after dark.
 * Sidewalk at (175, 390), 11 m off the x=164 road centre and 20 m off z=410, 23:00-03:00, on foot.
 * The fun is push-your-luck after dark: every crate you move wakes one more
 * guard, so each lift buys money with risk. Move 4 crates before dawn pays
 * PAY.heist. A woken guard who spots you costs 10 s and 15 heat; a crate
 * left at dawn costs 10 s of penalty each. Streetlights are out - the neon
 * and the stall are the only light. Crate moves are tap offers, guards wake
 * hands-free, so it works with thumbs.
 * Perf: at most 6 peds, 1 crate batch (R3), 1 blip, wake check 1 Hz only
 * near a crate, camera > 300 m returns early. Show spot: 164,2,390,21,175,2,390.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const PX = 175, CZ = 390;
const NEAR = 300, OPEN_H = 23, CLOSE_H = 3, DURATION = 240, PENALTY = 10, HEAT = 15;
const TARGET = 4, N_GUARDS = 6, SPOT_DIST = 5;
const SOURCES: ReadonlyArray<readonly [number, number]> = [[175, 382], [176, 387], [175, 392], [176, 397]];
const STACK: ReadonlyArray<readonly [number, number]> = [[179.5, 385], [181.5, 385], [179.5, 388.5], [181.5, 388.5]];
const POSTS: ReadonlyArray<readonly [number, number]> = [[175, 384], [178, 386], [175, 390], [179, 392], [175, 396], [178, 398]];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(0.95, 0.95, 0.95);
const _c = new THREE.Color();

interface Crate { x: number; y: number; z: number; tx: number; ty: number; tz: number; moved: boolean; dirty: boolean }
interface Guard { model: CharacterModel; x: number; z: number; px: number; pz: number; awake: boolean; cool: number }

export class CurfewCrateRun implements System {
  static anchor = { x: PX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private crates!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: PX, z: CZ, color: '#ff3355', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRing = -1;
  private disposed = false;
  private active = false;
  private cratesState: Crate[] = [];
  private guards: Guard[] = [];
  private wakeIdx = 0;
  private moved = 0;
  private timeLeft = 0;
  private spots = 0;
  private acc = 0;
  private prevH = -1;
  private runs = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).curfewCrateRun = this;
    this.group.name = 'curfew-crate-run';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: PX, y: 0.06, z: CZ, scale: 3.4, color: 0xff3355, owner: this.group });
    this.crates = inst.batch(prop('crateUnit'), TARGET, { owner: this.group, base: new THREE.Matrix4().makeScale(0.95, 0.95, 0.95) });
    this.crates.count = TARGET;
    for (const [x, z] of SOURCES) this.cratesState.push({ x, y: 0.55, z, tx: x, ty: 0.55, tz: z, moved: false, dirty: true });
    this.layoutCrates();
    this.spawnGuards();
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9db0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'curfew', name: 'CURFEW', glyph: 'C', bg: '#8e1430',
        rows: () => [
          { t: 'Curfew Crate Run', s: this.active ? `${this.moved}/${TARGET} crates - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `23:00-03:00 - 4 crates pay ${PAY.heist} dollars`, c: '#ff3355' },
          { t: 'Start a run', s: this.active ? 'Run live' : `After dark only - +${PAY.heist} dollars`, act: () => { if (!this.active && this.open()) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H || h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    props.add(this.group, 'stall', { x: PX, z: CZ, rotY: -Math.PI / 2, text: 'CURFEW', color: 0xff3355 });
    props.add(this.group, 'neon', { x: PX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'CURFEW', color: 0xff3355 });
    props.add(this.group, 'crates', { x: 180, z: 382, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: 177, z: 386 });
    props.add(this.group, 'bench', { x: 179, z: 399, rotY: -Math.PI / 2 });
    props.add(this.group, 'barrels', { x: 178, z: 398, rotY: 0.2, color: 0xff3355 });
    props.add(this.group, 'pallets', { x: 181, z: 394, rotY: -0.2 });
    props.add(this.group, 'cart', { x: 176, z: 398, rotY: 0.4 });
  }

  private spawnGuards() {
    for (let i = 0; i < N_GUARDS; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', female, () => 0.11 + i * 0.12));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      const [x, z] = POSTS[i];
      m.object.position.set(x, 0, z);
      m.object.visible = false;
      this.group.add(m.object);
      this.guards.push({ model: m, x, z, px: x, pz: z, awake: false, cool: 0 });
    }
  }

  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player;
    if (!p) return;
    if (p.vehicle || this.game.dead) { this.game.hud?.toast('ON FOOT ONLY', 'Park the car - the crates move by hand'); return; }
    if (!this.open()) { this.game.hud?.toast('CRATES LOCKED', 'The curfew crates only move 23:00-03:00'); return; }
    this.active = true;
    this.moved = 0;
    this.timeLeft = DURATION;
    this.spots = 0;
    this.wakeIdx = 0;
    this.acc = 0;
    this.prevH = -1;
    for (const [i, c] of this.cratesState.entries()) { const [x, z] = SOURCES[i]; c.x = x; c.y = 0.55; c.z = z; c.tx = x; c.ty = 0.55; c.tz = z; c.moved = false; c.dirty = true; }
    for (const [i, g] of this.guards.entries()) { const [x, z] = POSTS[i]; g.x = x; g.z = z; g.px = x; g.pz = z; g.awake = false; g.cool = 0; g.model.object.visible = true; g.model.object.position.set(x, 0, z); }
    this.layoutCrates();
    this.game.bus.emit('mission', { kind: 'start', id: 'curfew-crate-run', text: 'Move 4 crates before dawn - each move wakes a guard' });
    this.game.hud?.toast('CURFEW RUN LIVE', 'Move 4 crates - every lift wakes a guard');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    for (const g of this.guards) { g.awake = false; g.model.object.visible = false; }
    for (const [i, c] of this.cratesState.entries()) { const [x, z] = SOURCES[i]; c.x = x; c.y = 0.55; c.z = z; c.tx = x; c.ty = 0.55; c.tz = z; c.moved = false; c.dirty = true; }
    this.layoutCrates();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'curfew-crate-run', text: 'Curfew crate run failed' });
    this.game.hud?.toast('RUN FAILED', 'The crates stay where they are');
  }

  private finish() {
    this.runs++;
    this.best = Math.max(this.best, TARGET);
    for (const c of this.cratesState) { c.x = c.tx; c.y = c.ty; c.z = c.tz; c.dirty = true; }
    this.layoutCrates();
    for (const g of this.guards) { g.awake = false; g.model.object.visible = false; }
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'curfew crate run' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'curfew-crate-run', text: `4 crates moved - +${PAY.heist} dollars` });
    this.game.hud?.toast('HEIST BANKED', `4 crates - +${PAY.heist} dollars`);
    const peds = (this.game as any).pedestrians;
    try { peds?.scare?.(new THREE.Vector3(PX, 1, CZ), 22); } catch { /* peds optional */ }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(PX, 1, CZ) });
    this.setHud('');
  }

  private dawn() {
    const left = TARGET - this.moved;
    this.active = false;
    for (const g of this.guards) { g.awake = false; g.model.object.visible = false; }
    this.game.bus.emit('mission', { kind: 'fail', id: 'curfew-crate-run', text: `Dawn - ${left} crates left` });
    this.game.hud?.toast('DAWN', `${left} crates left - ${left * PENALTY} seconds of penalties`);
    this.setHud('');
  }

  private moveCrate(c: Crate) {
    if (!this.active || c.moved) return;
    const p = this.game.player;
    if (!p || p.vehicle || this.game.dead) return;
    c.moved = true;
    const [x, z] = STACK[this.moved];
    c.tx = x; c.ty = 0.55; c.tz = z; c.dirty = true;
    this.moved++;
    if (this.wakeIdx < this.guards.length) {
      const g = this.guards[this.wakeIdx++];
      g.awake = true; g.cool = 0;
      this.game.hud?.toast('GUARD WOKE UP', `${this.wakeIdx} of ${N_GUARDS} guards awake`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.4, position: new THREE.Vector3(c.x, 1, c.z) });
    if (this.moved >= TARGET) { this.finish(); return; }
    this.setHud(`CURFEW ${this.moved}/${TARGET} - ${Math.ceil(Math.max(0, this.timeLeft))}s - ${this.wakeIdx} guard(s) awake`);
  }

  private layoutCrates() {
    this.crates.count = TARGET;
    for (let i = 0; i < this.cratesState.length; i++) {
      const c = this.cratesState[i];
      if (!c.dirty) continue;
      _p.set(c.x, c.y, c.z);
      _q.setFromAxisAngle(_up, 0.2 * i);
      _m.compose(_p, _q, _s);
      this.crates.setMatrixAt(i, _m);
      this.crates.setColorAt(i, _c.set(c.moved ? 0xff3355 : 0xd8a24a));
      c.dirty = false;
    }
  }

  private stepCrates(d: number) {
    let any = false;
    for (const c of this.cratesState) {
      if (c.moved && (Math.abs(c.tx - c.x) > 0.05 || Math.abs(c.tz - c.z) > 0.05)) {
        c.x += (c.tx - c.x) * Math.min(1, d * 4);
        c.z += (c.tz - c.z) * Math.min(1, d * 4);
        if (Math.abs(c.tx - c.x) < 0.05 && Math.abs(c.tz - c.z) < 0.05) { c.x = c.tx; c.z = c.tz; }
        c.dirty = true; any = true;
      }
    }
    if (any) this.layoutCrates();
  }

  private stepGuards(d: number) {
    const p = this.game.player;
    for (const g of this.guards) {
      g.cool = Math.max(0, g.cool - d);
      let tx = g.px, tz = g.pz, speed = 0;
      if (g.awake && p) {
        const dx = p.position.x - g.x, dz = p.position.z - g.z;
        if (Math.hypot(dx, dz) > 2.2) { tx = p.position.x; tz = p.position.z; speed = 3.2; }
        else tx = g.x;
      }
      const dx = tx - g.x, dz = tz - g.z, dist = Math.hypot(dx, dz);
      if (dist > 0.3 && speed > 0) {
        g.x += dx / dist * speed * d; g.z += dz / dist * speed * d;
        g.model.object.rotation.y = Math.atan2(dx, dz);
        g.model.locomote(speed, 0.2);
      } else {
        if (p && g.awake) g.model.object.rotation.y = Math.atan2(p.position.x - g.x, p.position.z - g.z);
        g.model.play('idle', 0.2);
      }
      g.model.object.position.set(g.x, 0, g.z);
      g.model.update(d);
    }
  }

  private wakeCheck() {
    if (!this.active) return;
    const p = this.game.player;
    if (!p) return;
    const nearCrate = this.cratesState.some((c) => !c.moved && Math.hypot(p.position.x - c.x, p.position.z - c.z) < 40);
    if (!nearCrate) return;
    for (const g of this.guards) {
      if (!g.awake || g.cool > 0) continue;
      if (Math.hypot(p.position.x - g.x, p.position.z - g.z) < SPOT_DIST) {
        this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
        this.spots++;
        g.cool = 12;
        (this.game as any).wanted?.addHeat?.(HEAT);
        this.game.hud?.toast('GUARD SPOTTED YOU', `-${PENALTY} seconds, +${HEAT} heat`);
        if (this.timeLeft <= 0) { this.stop(); return; }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - PX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    if (!p) return;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H || h < CLOSE_H;
    this.blip.color = this.active ? '#ff3355' : open ? '#ff3355' : '#666666';
    this.game.frameBlips.push(this.blip);
    const ringCol = open || this.active ? 0xff3355 : 0x555555;
    if (ringCol !== this.lastRing) { this.lastRing = ringCol; this.ring.setColor(ringCol); }
    const distProp = Math.hypot(p.position.x - PX, p.position.z - CZ);

    if (!this.active) {
      if (open && !p.vehicle && !this.game.dead && distProp < 6) {
        (this.game as any).interact?.offer({
          id: 'curfew-crate-run-start', x: PX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Curfew Crate Run - move ${TARGET} crates, finish +${PAY.heist} dollars`,
          act: () => this.start(),
        });
        this.setHud(`CURFEW - move ${TARGET} crates - +${PAY.heist} dollars - every lift wakes a guard`);
      } else if (distProp < 10) this.setHud(`CURFEW RUN 23:00-03:00 - crates locked by day`);
      else this.setHud('');
      return;
    }

    // dawn crossing: forward through 03:00 (a backwards jump is not a new day)
    if (this.prevH >= 0 && this.prevH < CLOSE_H && h >= CLOSE_H) { this.dawn(); return; }
    this.prevH = h;
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(); return; }

    if (!p.vehicle && !this.game.dead) {
      let nearest: Crate | null = null, nd = 3.5;
      for (const c of this.cratesState) if (!c.moved) {
        const dd = Math.hypot(p.position.x - c.x, p.position.z - c.z);
        if (dd < nd) { nd = dd; nearest = c; }
      }
      if (nearest) {
        (this.game as any).interact?.offer({
          id: 'curfew-crate-run-move', x: nearest.x, y: 1, z: nearest.z, r: 3.5, priority: 4,
          label: `Move crate ${this.moved + 1}/${TARGET} - wakes a guard`,
          act: () => this.moveCrate(nearest!),
        });
      }
    }
    this.stepCrates(d);
    if (Math.hypot(cam.x - PX, cam.z - CZ) < 120) this.stepGuards(d);
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.wakeCheck(); }
    this.setHud(`CURFEW ${this.moved}/${TARGET} - ${Math.ceil(Math.max(0, this.timeLeft))}s - ${this.wakeIdx} guard(s) awake`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, moved: this.moved, awake: this.wakeIdx, timeLeft: Math.round(Math.max(0, this.timeLeft)), spots: this.spots, open: this.open(), peds: this.guards.length, runs: this.runs, best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    for (const g of this.guards) g.model.object.visible = false;
    this.guards.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.crates.dispose();
    this.ring.remove();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).curfewCrateRun;
  }
}
