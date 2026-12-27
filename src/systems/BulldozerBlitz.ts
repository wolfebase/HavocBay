/**
 * S1148 - Bulldozer Blitz. Yard hours 09:00-19:00, start sign at (-428, 205)
 * in the east free strip of the (-451, 205) dock yard (shared with the
 * yard's other activities, which keep the yard's own floor). This builds
 * its own merged dozer mesh and barrier lines in the free strips only. A vehicleOk offer starts a 4-minute blitz in your
 * own vehicle: shove 4 blipped barrier lines in order until their
 * barriers have actually been displaced 4 m (PAY.petty each, +25% while
 * wanted), finish for PAY.gig. Speed only sets how far a push slides -
 * there is no speed gate and no reset cycle. A yard watcher ped chases
 * the loosest barrier of the active line: caught within 3 m costs
 * 10 s. Perf: one inst barrier batch, one ped, one blip, 10 Hz count.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { sampleH } from '../world/Heightfield';

const CX = -451, CZ = 205;
const SX = -428, SZ = 205; // sign / start, east free strip (>18 m east of yard centre)
const NEAR = 320;
const RUN = 240;
const PUSH_R = 2.8;      // metres: a barrier only slides while the car is this close
const PUSH_KEEP = 2.0;   // metres: a barrier is shoved out to this separation from the car
const PUSH_MAX = 12;     // metres: a barrier never slides further than this from home
const OVER_M = 4;        // metres a barrier must be displaced to count as shoved
const PENALTY = 10;
const PER_LINE = 4;
// Every line sits in a free strip: east (x >= -432) or south (z >= 223) of
// the container stacks that fill x -475..-435, z 182..222 around (-451, 205).
const LINES = [
  { x: -427, z: 178, alongX: true, name: 'East Gate Line' },
  { x: -427, z: 205, alongX: false, name: 'East Yard Line' },
  { x: -451, z: 232, alongX: true, name: 'South Yard Line' },
  { x: -427, z: 232, alongX: false, name: 'South East Line' },
];
const BARRIER_COLS = [0xf2b705, 0x3a3f47, 0xf2b705, 0x3a3f47];

export class BulldozerBlitz implements System {
  static anchor = { x: SX, z: SZ, r: 90 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private targetRing!: InstHandle;
  private barriers: InstBatch | null = null;
  // hx/hy/hz/ry: home pose; x/z/ry: current pose (slides with the car).
  private barrierBase: { hx: number; hy: number; hz: number; ry: number; x: number; z: number }[] = [];
  private barriersDirty = true;
  private dispAcc = 0;      // 10 Hz displacement check while a blitz is live
  private loosest = 0;      // farthest displacement on the active line
  private overCount = 0;    // barriers on the active line displaced >= OVER_M
  private blip: Blip = { x: SX, z: SZ, color: '#ffb400', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private idx = 0;
  private left = 0;
  private earned = 0;
  private blitzes = 0;
  private catchCd = 0;
  private watcher: CharacterModel | null = null;
  private watcherWp = 0;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);
  private _e = new THREE.Euler();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).bulldozerBlitz = this;
    this.group.name = 'bulldozer-blitz';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.buildSign();
    this.buildBarriers();
    this.homeRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.5, color: 0xffb400, owner: this.group });
    this.targetRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 3, color: 0xffb400, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endBlitz(false, 'You went down'); });
  }

  private buildSign() {
    // One sign in the free east strip is all that shows without a run:
    // no slab, stripes or masts - the yard has its own floor.
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: -Math.PI / 2, text: 'DOZER', color: 0x8a5a34 });
  }

  private buildBarriers() {
    this.barriers = inst.batch(prop('barrier'), LINES.length * PER_LINE, { owner: this.group });
    this.barriers.visible = false; // run only
    this.layoutBarriers();
  }

  private layoutBarriers() {
    this.barrierBase.length = 0;
    for (const line of LINES) {
      const y = sampleH(line.x, line.z);
      for (let k = 0; k < PER_LINE; k++) {
        const off = (k - 1.5) * 3.6;
        const hx = line.alongX ? line.x + off : line.x;
        const hz = line.alongX ? line.z : line.z + off;
        this.barrierBase.push({ hx, hy: y, hz, ry: line.alongX ? 0 : Math.PI / 2, x: hx, z: hz });
      }
    }
    this.barriersDirty = true;
    this.refreshBarriers();
  }

  private displacement(b: { hx: number; hz: number; x: number; z: number }): number {
    return Math.hypot(b.x - b.hx, b.z - b.hz);
  }

  private refreshBarriers() {
    if (!this.barriers || !this.barriersDirty) return;
    this.barriersDirty = false;
    for (let i = 0; i < this.barrierBase.length; i++) {
      const b = this.barrierBase[i];
      const lineIdx = Math.floor(i / PER_LINE);
      const done = this.live && lineIdx < this.idx;
      const active = this.live && lineIdx === this.idx;
      const disp = active ? this.displacement(b) : 0;
      this._e.set(done ? 0.9 : 0, b.ry, done ? -0.15 : 0);
      this._q.setFromEuler(this._e);
      this._s.set(1, done ? 0.35 : 1, 1);
      this._m.compose(this._v.set(b.x, b.hy, b.z), this._q, this._s);
      this.barriers.setMatrixAt(i, this._m);
      this.barriers.setColorAt(i, this._c.setHex(done ? 0x3cdc5a : disp >= OVER_M ? 0xffe14d : BARRIER_COLS[i % BARRIER_COLS.length]));
    }
  }

  // Push the active line's barriers with the player's car. Speed only sets
  // how far a barrier slides: a slow nudge creeps it, a fast pass drags it.
  private pushBarriers(dt: number) {
    const v = this.game.player.vehicle;
    if (!v || this.game.dead) return;
    let vx: number, vz: number, spd: number;
    try {
      const lv = v.body.linvel();
      vx = lv.x; vz = lv.z; spd = Math.hypot(vx, vz);
    } catch { return; }
    if (spd < 0.5) return;
    const p = v.position;
    const base = this.idx * PER_LINE;
    const ux = vx / spd, uz = vz / spd;
    for (let k = 0; k < PER_LINE; k++) {
      const b = this.barrierBase[base + k];
      if (!b) continue;
      const dx = b.x - p.x, dz = b.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > PUSH_R) continue;
      const beforeX = b.x, beforeZ = b.z;
      const slide = spd * 0.9 * dt;      // slide along the car's travel
      b.x += ux * slide; b.z += uz * slide;
      // Keep the barrier out of the car's body: shove it radially out.
      const ndx = b.x - p.x, ndz = b.z - p.z;
      const nd = Math.hypot(ndx, ndz);
      if (nd < PUSH_KEEP && nd > 0.001) {
        const push = PUSH_KEEP - nd;
        b.x += (ndx / nd) * push; b.z += (ndz / nd) * push;
      }
      // Never slide a barrier clear off the pad.
      let ox = b.x - b.hx, oz = b.z - b.hz;
      const od = Math.hypot(ox, oz);
      if (od > PUSH_MAX) { b.x = b.hx + (ox / od) * PUSH_MAX; b.z = b.hz + (oz / od) * PUSH_MAX; }
      // A shoved barrier turns to face the push.
      const want = Math.atan2(ux, uz);
      const off = Math.atan2(Math.sin(want - b.ry), Math.cos(want - b.ry));
      b.ry += off * Math.min(1, dt * 3);
      if (Math.abs(b.x - beforeX) > 0.002 || Math.abs(b.z - beforeZ) > 0.002) this.barriersDirty = true;
    }
  }

  // 10 Hz: a line counts once its barriers have really been displaced.
  private checkDisplacement() {
    const base = this.idx * PER_LINE;
    let loosest = 0, over = 0;
    for (let k = 0; k < PER_LINE; k++) {
      const b = this.barrierBase[base + k];
      if (!b) continue;
      const d = this.displacement(b);
      if (d > loosest) loosest = d;
      if (d >= OVER_M) over++;
    }
    this.loosest = loosest; this.overCount = over;
    if (over >= 2 || loosest >= OVER_M + 3) this.pushLine();
  }

  private spawnWatcher() {
    if (this.watcher) return;
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.61));
    m.object.position.set(LINES[0].x + 5, sampleH(LINES[0].x, LINES[0].z), LINES[0].z + 5);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.watcher = m;
  }

  private startBlitz() {
    if (this.live || this.game.dead || !this.game.player.vehicle) return;
    this.spawnWatcher();
    this.live = true; this.idx = 0; this.left = RUN; this.earned = 0;
    if (this.barriers) this.barriers.visible = true;
    this.catchCd = 0; this.dispAcc = 0; this.loosest = 0; this.overCount = 0;
    this.layoutBarriers();
    this.game.bus.emit('mission', { kind: 'start', id: 'bulldozer-blitz', text: 'Bulldozer Blitz: shove 4 barrier lines 4 m sideways in 4 minutes' });
    this.game.hud.toast('BULLDOZER BLITZ', 'Shove each blipped barrier line 4 m sideways - finish pays 300 dollars');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private wantedLevel(): number {
    try { const w = (this.game as any).wanted; return typeof w?.level === 'number' ? w.level : 0; } catch { return 0; }
  }

  private pushLine() {
    if (!this.live || !this.game.player.vehicle) return;
    const line = LINES[this.idx];
    let pay: number = PAY.petty;
    const wanted = this.wantedLevel() > 0;
    if (wanted) pay = Math.round(pay * 1.25);
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'bulldozer blitz: ' + line.name });
    let note = `loosest barrier shoved ${this.loosest.toFixed(1)} m, ${this.overCount} over ${OVER_M} m`;
    if (wanted) note += ' - wanted bonus +25%';
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'bulldozer-blitz', text: `${line.name}: barrier line shoved ${OVER_M} m` });
    this.game.hud.toast('BARRIER LINE SHOVED', `${line.name} - +${pay} dollars (${note})`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/collision_001.ogg', { volume: 0.5, position: new THREE.Vector3(line.x, 1, line.z) });
    try { this.game.wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    this.idx++;
    this.loosest = 0; this.overCount = 0;
    if (this.idx >= LINES.length) this.endBlitz(true, 'All four barrier lines shoved');
    else { this.barriersDirty = true; this.refreshBarriers(); }
  }

  private endBlitz(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    if (this.watcher) { this.group.remove(this.watcher.object); this.watcher = null; }
    if (this.barriers) this.barriers.visible = false; // run only
    this.targetRing.setVisible(false);
    this.layoutBarriers();   // crew stands every barrier back home
    if (done) {
      this.blitzes++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'Bulldozer Blitz complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bulldozer-blitz' });
      this.game.hud.toast('BLITZ COMPLETE', `All 4 barrier lines shoved - +${PAY.gig} dollars gig payout (kept ${this.earned} on the way)`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bulldozer-blitz' });
      this.game.hud.toast('BLITZ OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  // Idle: patrol the lines. Live: chase the loosest barrier of the active
  // line - the one the car has shoved farthest - and stand over it.
  private driveWatcher(dt: number) {
    const m = this.watcher;
    if (!m) return;
    let tx: number, tz: number, speed = 3.2;
    if (this.live && this.idx < LINES.length) {
      const base = this.idx * PER_LINE;
      let best = 0, bestD = -1;
      for (let k = 0; k < PER_LINE; k++) {
        const b = this.barrierBase[base + k];
        if (!b) continue;
        const d = this.displacement(b);
        if (d > bestD) { bestD = d; best = k; }
      }
      const t = this.barrierBase[base + best];
      tx = t ? t.x : LINES[this.idx].x; tz = t ? t.z : LINES[this.idx].z;
      speed = 4.8;   // a run, not a stroll: the loose barrier is the story
    } else {
      const wp = LINES[this.watcherWp % LINES.length];
      tx = wp.x + ((this.watcherWp % 2) ? 5 : -5); tz = wp.z + 5;
    }
    const dx = tx - m.object.position.x, dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.2) {
      const step = Math.min(dist, speed * dt);
      m.object.position.x += (dx / dist) * step;
      m.object.position.z += (dz / dist) * step;
      m.object.position.y = sampleH(m.object.position.x, m.object.position.z);
      m.object.rotation.y = Math.atan2(dx, dz);
      m.locomote(speed);
    } else {
      if (!this.live) this.watcherWp++;
      m.object.rotation.y = Math.atan2(dx, dz);
      m.locomote(0);
    }
    m.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near); // rest front: sign + 2.5 m ring, always when near
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 9 && hour < 19;
    const p = this.game.player.position;
    const inVehicle = !!this.game.player.vehicle && !this.game.dead;
    const atHome = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 81;
    if (!this.live) {
      if (open && inVehicle && atHome) {
        (this.game as any).interact?.offer({ id: 'bulldozer-blitz-start', x: SX, y: 1, z: SZ, r: 9, priority: 4, vehicleOk: true,
          label: `Start a bulldozer blitz - shove 4 barrier lines ${OVER_M} m, finish pays ${PAY.gig} dollars`, act: () => this.startBlitz() });
      } else if (!open && atHome && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({ id: 'bulldozer-blitz-closed', x: SX, y: 1, z: SZ, r: 9, priority: 2,
          label: 'Bulldozer blitz runs 09:00-19:00', act: () => this.game.hud.toast('YARD CLOSED', 'The blitz runs 09:00-19:00 - come back in daylight') });
      }
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endBlitz(false, 'The 4 minutes ran out'); return; }
    if (this.catchCd > 0) this.catchCd -= dt;
    const line = LINES[this.idx];
    this.blip.x = line.x; this.blip.z = line.z;
    this.game.frameBlips.push(this.blip);
    this.targetRing.set(line.x, sampleH(line.x, line.z) + 0.06, line.z, 4 + Math.sin(this.game.time * 4) * 0.3);
    this.targetRing.setColor(0xffb400);
    this.targetRing.setVisible(true);
    this.refreshBarriers();
    if (inVehicle) this.pushBarriers(dt);
    this.dispAcc += dt;
    if (this.dispAcc >= 0.1) { this.dispAcc = 0; if (this.live) this.checkDisplacement(); }
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.driveWatcher(dt);
    if (this.watcher && this.catchCd <= 0) {
      const dx = p.x - this.watcher.object.position.x, dz = p.z - this.watcher.object.position.z;
      if (dx * dx + dz * dz < 9) {
        this.catchCd = 5;
        this.left = Math.max(0, this.left - PENALTY);
        try { this.game.wanted?.addHeat?.(20); } catch { /* wanted optional */ }
        this.game.hud.toast('CAUGHT BY THE YARD WATCHER', `He waved you off the loose barrier - -${PENALTY} seconds, +20 heat`);
      }
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`BLITZ - ${line.name} ${this.idx + 1}/4 · loosest ${this.loosest.toFixed(1)} m (need ${OVER_M}) · ${this.overCount}/${PER_LINE} over · ${mm}:${ss} · earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live; }

  debug() {
    return { active: this.live, visible: this.group.visible, line: this.idx, left: +Math.max(0, this.left).toFixed(1),
      earned: this.earned, blitzes: this.blitzes, loosest: +this.loosest.toFixed(2), overCount: this.overCount, watcher: !!this.watcher };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.watcher) { this.group.remove(this.watcher.object); this.watcher = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.barriers?.dispose();
    this.homeRing.remove();
    this.targetRing.remove();
    this.hud?.remove();
    delete (this.game as any).bulldozerBlitz;
  }
}
