/**
 * S1332 - Puddle Jump Run: splash the puddles, keep the shoes dry.
 * At (-30, -18), hours 12:00-20:00, on foot. An interact offer starts a
 * 4-minute run: splash 4 blipped puddle discs in order, holding 1.5 s at each
 * for PAY.petty (double when splashed under 40 s). The rain thins every
 * 25 s - a splash caught mid-thin costs 10 s - and a splash ped crosses the
 * rings (caught within 3 m costs 10 s). Finishing all 4 pays PAY.gig.
 * game.weather (cur.rain / name) and game.feature('RainMirror') are probed
 * with ?. only; when neither is up, local inst disc puddles are the course.
 * One disc batch (8 slots, 4 in play), one ring, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -30, CZ = -18;
const ROUND_T = 240, HOLD_T = 1.5, FAST_S = 40, THIN_EVERY = 25, PENALTY_S = 10;
const OPEN_H = 12, CLOSE_H = 20, NEAR = 320, PED_SPEED = 2.6, CATCH_R2 = 9;
const OFF: [number, number][] = [[-18, -12], [16, -16], [22, 14], [-14, 20]];
const DEPTHS = [0.24, 0.32, 0.38, 0.62];
const DEEP = 0.4, RIPPLE_MAX = 6.5, RIPPLE_SHALLOW = 2.2, RIPPLE_SPEED = 4.5, PUSH_M = 2, SLOW_T = 3;
const COLOUR = 0x7fd8ff;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class PuddleJumpRun implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private discs!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private ped: CharacterModel | null = null;
  private ped2: CharacterModel | null = null;
  private wp2 = 2;
  private ripples: InstBatch;
  private rippleState: { x: number; y: number; z: number; r: number; maxR: number; deep: boolean; pushed: Set<object> }[] = [];
  private pushedPeds = 0;
  private slowT = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#7fd8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private idx = 0;
  private splashed = 0;
  private left = 0;
  private puddleAge = 0;
  private thinAcc = 0;
  private thinIn = THIN_EVERY;
  private catchCd = 0;
  private dryStreak = 0;
  private wins = 0;
  private raining = false;
  private puddles: { x: number; y: number; z: number; depth: number; done: boolean }[] = [];
  private wp = 0;
  private _m = new THREE.Matrix4();
  private _s = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).puddleJumpRun = this;
    this.group.name = 'puddle-jump-run';
    game.gfx.scene.add(this.group);
    OFF.forEach(([ox, oz], i) => this.puddles.push({ x: CX + ox, y: this.heightAt(CX + ox, CZ + oz), z: CZ + oz, depth: DEPTHS[i] ?? 0.3, done: false }));
    this.buildKit();
    this.discs = inst.batch('disc', 8, { owner: this.group });
    this.discs.visible = false;
    this.ripples = inst.batch('ringThin', 4, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: COLOUR, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0x7fd8ff, owner: this.group });
    this.beam.setVisible(false);
    this.ensurePed();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#cdeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down - shoes soaked'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'puddle-jump', name: 'PUDDLE JUMP', glyph: 'P', bg: '#1d6f9e',
        rows: () => [
          { t: 'Puddle Jump Run', s: this.active ? `Puddle ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left` : this.open() ? `4 puddles, each ${PAY.petty} dollars, finish ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#7fd8ff' },
          { t: 'Start a splash run', s: this.active ? 'Run live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private rainingNow(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    if (w?.name === 'rain' || w?.name === 'storm') return true;
    try {
      const rm: any = this.game.feature?.('RainMirror')?.debug?.();
      if (rm && typeof rm.wet === 'number') return rm.wet > 0.4;
      if (rm?.active === true) return true;
    } catch { /* RainMirror optional */ }
    return false;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number, ry = 0) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      if (ry) g.rotateY(ry);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const baseY = this.heightAt(CX, CZ);
    // Small wooden stand 2 x 1.5 m, dark green roof - the fountain stays bare.
    for (const sx of [-0.85, 0.85]) for (const sz of [-0.6, 0.6]) box(CX + sx, baseY + 0.5, CZ + sz, 0.12, 1.0, 0.12, 0x6a4a2a);
    box(CX, baseY + 1.05, CZ, 2.0, 0.08, 1.5, 0x8a5a2a); // counter
    box(CX, baseY + 1.32, CZ, 2.3, 0.1, 1.8, 0x1f4d2e); // dark green roof
    box(CX, baseY + 1.32, CZ + 0.95, 1.2, 0.28, 0.06, 0xd8cdb0); // sign face
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
    mesh.name = 'puddle-jump-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private ensurePed() {
    if (this.ped) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      m.object.position.set(CX - 10, this.heightAt(CX - 10, CZ - 10), CZ - 10);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
    try {
      const m2 = new CharacterModel(MODELS.woman);
      m2.applyLook(randomLook('casual', true, () => 0.47));
      m2.object.position.set(CX + 12, this.heightAt(CX + 12, CZ + 8), CZ + 8);
      m2.whenReady.then(() => m2.play('idle', 0)).catch(() => {});
      this.group.add(m2.object);
      this.ped2 = m2;
    } catch { this.ped2 = null; }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('PUDDLE JUMP RUN', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('PUDDLE JUMP RUN', 'Go to the splash stand first'); return; }
    this.active = true; this.idx = 0; this.splashed = 0; this.left = ROUND_T; this.puddleAge = 0;
    this.thinAcc = 0; this.thinIn = THIN_EVERY; this.catchCd = 0; this.dryStreak = 0; this.pushedPeds = 0; this.slowT = 0;
    for (const pd of this.puddles) pd.done = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'puddle-jump-run', text: 'Splash 4 puddles in 4 minutes' });
    this.game.hud.toast('SPLASH RUN!', `4 puddles in 4 minutes - finish pays ${PAY.gig} dollars${this.raining ? ' - rain is up' : ' - dry run, rain preferred'}`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private splash() {
    if (!this.active) return;
    const pd = this.puddles[this.idx];
    if (!pd || pd.done) return;
    const fast = this.puddleAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    pd.done = true; this.splashed++; this.idx++; this.dryStreak++;
    this.game.bus.emit('cash', { amount: pay, reason: 'puddle splashed clean' });
    this.game.bus.emit('splash', { position: new THREE.Vector3(pd.x, pd.y + 0.3, pd.z), speed: 3, kind: 'puddle' });
    const deep = pd.depth > DEEP;
    this.rippleState.push({ x: pd.x, y: pd.y, z: pd.z, r: 1, maxR: deep ? RIPPLE_MAX : RIPPLE_SHALLOW, deep, pushed: new Set() });
    if (deep) this.slowT = SLOW_T;
    this.game.hud.toast(`SPLASHED ${this.splashed}/4`, `+${pay} dollars${fast ? ' (fast double)' : ''}${deep ? ` - deep ${pd.depth.toFixed(2)}m: big ripple, slowed ${SLOW_T}s` : ` - shallow ${pd.depth.toFixed(2)}m: small ripple`}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.idx >= this.puddles.length) { this.finish(); return; }
    this.puddleAge = 0;
  }

  private finish() {
    if (!this.active) return;
    this.active = false; this.wins++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'puddle jump run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'puddle-jump-run', text: `All 4 puddles splashed - +${PAY.gig} dollars` });
    this.game.hud.toast('SHOES STILL DRY!', `All 4 puddles splashed - +${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
    this.setHud('');
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'puddle-jump-run', text: why });
      this.game.hud.toast('RUN SOAKED', why);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
    this.setHud('');
  }

  private thinRain() {
    this.thinIn = THIN_EVERY;
    const p = this.game.player.position;
    const pd = this.puddles[this.idx];
    const midSplash = !!pd && !pd.done && (p.x - pd.x) ** 2 + (p.z - pd.z) ** 2 < 20.25;
    if (this.raining && midSplash) {
      this.left = Math.max(0, this.left - PENALTY_S);
      this.game.hud.toast('RAIN THINNED MID-SPLASH!', `Puddle ${this.idx + 1} - -${PENALTY_S}s`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
    } else if (this.raining) {
      this.game.hud.toast('RAIN THINNING', 'The sky is letting up - keep splashing');
    }
  }

  fixedUpdate(dt: number) {
    if (this.slowT <= 0 || this.game.player.vehicle) return;
    this.slowT -= dt;
    this.game.player.velocity.x *= 0.25;
    this.game.player.velocity.z *= 0.25;
  }

  private pushPed(px: number, pz: number, key: object, r: { x: number; z: number; pushed: Set<object> }) {
    if (r.pushed.has(key)) return;
    const dx = px - r.x, dz = pz - r.z, d = Math.hypot(dx, dz);
    if (d < 0.01) return;
    r.pushed.add(key);
    this.pushedPeds++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ripple pushed a ped' });
    this.game.hud.toast('RIPPLE PUSH!', `Ped shoved ${PUSH_M} m - +${PAY.petty} dollars (${this.pushedPeds} pushed)`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
  }

  private updateRipples(dt: number) {
    for (let i = 0; i < this.rippleState.length; i++) {
      const r = this.rippleState[i];
      const prev = r.r;
      r.r = Math.min(r.maxR, r.r + RIPPLE_SPEED * dt);
      this._m.makeTranslation(r.x, r.y + 0.09, r.z);
      this._m.scale(this._s.set(r.r, 1, r.r));
      this.ripples.setMatrixAt(i, this._m);
      this.ripples.setColorAt(i, this._c.setHex(r.deep ? 0x7fd8ff : 0x9ac8e8));
      if (!r.deep) continue;
      if (this.ped && !r.pushed.has(this.ped)) {
        const o = this.ped.object.position, d = Math.hypot(o.x - r.x, o.z - r.z);
        if (d > prev - 0.3 && d <= r.r + 0.3) { o.x += ((o.x - r.x) / d) * PUSH_M; o.z += ((o.z - r.z) / d) * PUSH_M; o.y = this.heightAt(o.x, o.z); this.pushPed(o.x, o.z, this.ped, r); }
      }
      if (this.ped2 && !r.pushed.has(this.ped2)) {
        const o = this.ped2.object.position, d = Math.hypot(o.x - r.x, o.z - r.z);
        if (d > prev - 0.3 && d <= r.r + 0.3) { o.x += ((o.x - r.x) / d) * PUSH_M; o.z += ((o.z - r.z) / d) * PUSH_M; o.y = this.heightAt(o.x, o.z); this.pushPed(o.x, o.z, this.ped2, r); }
      }
      const peds: any[] = (this.game as any).pedestrians?.peds ?? [];
      for (const ped of peds) {
        if (!ped?.position || !ped.alive || ped.state === 'tumble' || ped.state === 'down' || ped.state === 'dead') continue;
        if (r.pushed.has(ped)) continue;
        const d = Math.hypot(ped.position.x - r.x, ped.position.z - r.z);
        if (d < 0.01 || d <= prev - 0.3 || d > r.r + 0.3) continue;
        ped.position.x += ((ped.position.x - r.x) / d) * PUSH_M;
        ped.position.z += ((ped.position.z - r.z) / d) * PUSH_M;
        try { (this.game as any).pedestrians?.panic?.(ped, ped.position.x - r.x, ped.position.z - r.z, 4); } catch { /* panic optional */ }
        this.pushPed(ped.position.x, ped.position.z, ped, r);
      }
    }
    for (let i = this.rippleState.length - 1; i >= 0; i--) {
      if (this.rippleState[i].r >= this.rippleState[i].maxR) {
        this._m.makeScale(0.001, 0.001, 0.001); this._m.setPosition(0, -10, 0);
        this.ripples.setMatrixAt(i, this._m);
        this.rippleState.splice(i, 1);
      }
    }
    for (let i = this.rippleState.length; i < 4; i++) { this._m.makeScale(0.001, 0.001, 0.001); this._m.setPosition(0, -10, 0); this.ripples.setMatrixAt(i, this._m); }
  }

  private updatePed(dt: number, model: CharacterModel | null, wpRef: 'wp' | 'wp2') {
    if (!model) return;
    const wps: [number, number][] = [[-24, -18], [24, -16], [24, 18], [-24, 20], [0, 0]];
    const wp = wpRef === 'wp' ? this.wp : this.wp2;
    const target = wps[wp % wps.length];
    const o = model.object;
    const tx = CX + target[0], tz = CZ + target[1];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { if (wpRef === 'wp') this.wp++; else this.wp2++; return; }
    o.position.x += (dx / dist) * PED_SPEED * dt;
    o.position.z += (dz / dist) * PED_SPEED * dt;
    o.position.y = this.heightAt(o.position.x, o.position.z);
    o.rotation.y = Math.atan2(dx, dz);
    try { if (!model.ready) return; model.play('walk', 0.15); } catch { /* anim optional */ }
    model.update(dt);
  }

  private syncDiscs() {
    for (let i = 0; i < 8; i++) {
      const pd = this.puddles[i];
      if (!pd) { this._m.makeScale(0.001, 0.001, 0.001); this._m.setPosition(0, -10, 0); this.discs.setMatrixAt(i, this._m); continue; }
      const current = this.active && i === this.idx;
      const pulse = current ? 1.9 + Math.sin(this.game.time * 4) * 0.25 : 1.7;
      this._m.makeTranslation(pd.x, pd.y + 0.06, pd.z);
      this._m.scale(this._s.set(pulse, 1, pulse));
      this.discs.setMatrixAt(i, this._m);
      // Dark water while a run is live; discs are hidden when idle.
      this._c.setHex(pd.done ? 0x2e7d4f : current ? 0x3a5a6b : 0x1c2a30);
      this.discs.setColorAt(i, this._c);
    }
    this.discs.visible = this.active;
    this.discs.instanceMatrix.needsUpdate = true;
    if (this.discs.instanceColor) this.discs.instanceColor.needsUpdate = true;
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.visible = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    if (this.catchCd > 0) this.catchCd -= dt;
    this.updateRipples(dt);
    if (!this.active) {
      this.syncDiscs();
      this.ring.setVisible(false);
      this.beam.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#7fd8ff'; this.blip.size = 8;
      if (Math.hypot(p.x - CX, p.z - CZ) < 40) this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'puddle-jump-start', x: CX, y: 1, z: CZ, r: 5, priority: 4,
          label: this.open() ? `Start splash run - 4 puddles, finish pays ${PAY.gig} dollars` : `Puddle Jump Run (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `PUDDLE JUMP RUN - 4 puddles in 4 minutes, each ${PAY.petty} dollars (fast under ${FAST_S}s: double), finish ${PAY.gig} dollars${this.raining ? ' - RAINING' : ''}${this.wins ? ` - runs won ${this.wins}` : ''}`
        : `PUDDLE JUMP RUN - closed (open ${OPEN_H}:00-${CLOSE_H}:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      if (Math.hypot(cam.x - CX, cam.z - CZ) < 150) { this.updatePed(dt, this.ped, 'wp'); this.updatePed(dt, this.ped2, 'wp2'); }
      return;
    }

    this.left -= dt; this.puddleAge += dt;
    if (this.left <= 0) { this.end(false, `Out of time on puddle ${this.idx + 1} of 4`); return; }
    const pd = this.puddles[this.idx];
    if (!pd) { this.end(false, 'No puddles left'); return; }

    // 1 Hz rain + thin check
    this.thinAcc += dt;
    if (this.thinAcc >= 1) {
      this.thinAcc = 0;
      this.raining = this.rainingNow();
      this.thinIn -= 1;
      if (this.thinIn <= 0) this.thinRain();
    }

    this.syncDiscs();
    this.ring.set(pd.x, pd.y + 0.1, pd.z, 2.6 + Math.sin(this.game.time * 4) * 0.35);
    this.ring.setColor(0x7fd8ff);
    this.ring.setVisible(true);
    this.beam.setTRS(pd.x, pd.y, pd.z, 1.2, 12, 1.2, 0);
    this.beam.setColor(0x7fd8ff);
    this.beam.setVisible(true);
    this.blip.x = pd.x; this.blip.z = pd.z; this.blip.color = '#7fd8ff'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (!this.game.player.vehicle && (p.x - pd.x) ** 2 + (p.z - pd.z) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'puddle-jump-splash', x: pd.x, y: 1.2, z: pd.z, r: 4.5, priority: 5, hold: HOLD_T,
        label: `Splash puddle ${this.idx + 1}/4 (${pd.depth.toFixed(2)}m ${pd.depth > DEEP ? 'deep - big ripple pushes peds, slows you 3s' : 'shallow - small ripple, no push'}) - hold to splash, +${this.puddleAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.puddleAge < FAST_S ? ' (fast double)' : ''}`,
        act: () => this.splash(),
      });
    }

    this.updatePed(dt, this.ped, 'wp'); this.updatePed(dt, this.ped2, 'wp2');
    if (this.ped && this.catchCd <= 0) {
      const o = this.ped.object.position;
      if ((p.x - o.x) ** 2 + (p.z - o.z) ** 2 < CATCH_R2) {
        this.catchCd = 2.5;
        this.left = Math.max(0, this.left - PENALTY_S);
        this.game.hud.toast('SPLASH PED GOT YOU!', `Caught within 3 m - -${PENALTY_S}s`);
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`PUDDLE ${this.idx + 1}/4 (${pd.depth.toFixed(2)}m ${pd.depth > DEEP ? 'DEEP' : 'shallow'}) - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - pd.x, p.z - pd.z))}m - pushed ${this.pushedPeds} - ${this.slowT > 0 ? `SLOWED ${this.slowT.toFixed(1)}s - ` : ''}rain thin in ${this.thinIn}s - finish pays ${PAY.gig} dollars`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, idx: this.idx, splashed: this.splashed,
      timeLeft: Math.max(0, Math.round(this.left * 10) / 10), puddleAge: +this.puddleAge.toFixed(1),
      thinIn: this.thinIn, raining: this.raining, open: this.open(), wins: this.wins,
      dryStreak: this.dryStreak, ped: !!this.ped, ped2: !!this.ped2, pushedPeds: this.pushedPeds, slowT: +this.slowT.toFixed(2), ripples: this.rippleState.length, depths: this.puddles.map((d) => d.depth), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.discs.dispose(); this.ripples.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.rippleState.length = 0; this.slowT = 0;
    this.ped = null; this.ped2 = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).puddleJumpRun;
  }
}
