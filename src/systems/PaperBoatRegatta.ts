/**
 * S1309 Paper Boat Regatta - fold a fleet, beat the tide.
 * At the pier (262, 640), 09:00-17:00, on foot: hold 1.5 s at the folding
 * table to crease and launch 4 paper boats in order, each into a blipped
 * lane (PAY.petty each, double when launched within 40 s of the previous).
 * A tide rises every 25 s - launching mid-rise costs 10 s - and a rival
 * folder ped launches boats down the same lanes; a rival boat catching
 * yours within 3 m costs 10 s. Finish all 4 in 4 minutes to pay PAY.big.
 * Boats (game.feature('Boats')) has no spawn API, so paper boats are local
 * inst.batch('sphere') instances sailing the lanes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = 640;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const OFFER_R = 6;
const FAST_S = 40;
const TIDE_PERIOD = 25;
const PENALTY = 10;
const CATCH_R = 3;
const RIVAL_EVERY = 50;
const BOAT_SPEED = 2.4;
const OPEN_H = 9, CLOSE_H = 17;
const COOLDOWN = 20;
const LANES: readonly (readonly [number, number])[] = [
  [252, 636], [258, 636], [266, 636], [272, 636],
];
const LANE_END_Z = 598;
const COLORS = [0xffd23f, 0x3cdc5a, 0x3aa0ff, 0xff5a8a];
const RIVAL_COLOR = 0xc8372a;
const RIVAL_WP: readonly (readonly [number, number])[] = [
  [256, 642], [268, 642], [268, 634], [256, 634],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

interface SailBoat { lane: number; x: number; z: number; active: boolean; penalized: boolean }

export class PaperBoatRegatta implements System {
  static anchor = { x: CX, z: CZ, r: 130 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private boatBatch: InstBatch | null = null;
  private ring: InstHandle;
  private laneRings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private runT = 0;
  private lastLaunchT = 0;
  private tideRising = false;
  private pollT = 0;
  private rivalT = 0;
  private rivalCount = 0;
  private rivalWp = 0;
  private cooldown = 0;
  private rival: CharacterModel | null = null;
  private mine: SailBoat[] = [];
  private theirs: SailBoat[] = [];
  private disposed = false;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _up = new THREE.Vector3(0, 1, 0);

  constructor(private game: Game) {
    (game as any).paperBoatRegatta = this;
    this.group.name = 'paper-boat-regatta';
    this.dyn.name = 'paper-boat-regatta-dyn';
    this.dyn.visible = false;
    this.buildStatic();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.boatBatch = inst.batch('sphere', 8, { owner: this.dyn, base: new THREE.Matrix4().makeScale(0.75, 0.28, 1.5) });
    this.boatBatch.visible = false;
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false });
    for (let i = 0; i < LANES.length; i++) {
      const [lx, lz] = LANES[i];
      this.laneRings.push(inst.add('disc', { x: lx, y: 0.06, z: lz, scale: 1.4, color: COLORS[i], owner: this.dyn, visible: false }));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      launched: this.idx,
      rivalLaunched: this.rivalCount,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      tideRising: this.tideRising,
      hoursOpen: this.hoursOpen(),
      boatsFeature: !!this.game.feature('Boats'),
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dyn.add(mesh); // pier deck, folding table, flag and lane buoys: run only
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(24, 0.3, 10), CX, 0.15, CZ + 2, 0x8a5a3a)); // pier deck
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.CylinderGeometry(0.22, 0.22, 2.2, 7), CX - 11 + i * 4.4, -0.9, CZ + 6.4, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.9, 1.8), CX, 0.75, CZ - 1, 0x6e4525)); // folding table
    parts.push(part(new THREE.BoxGeometry(3.6, 0.12, 2), CX, 1.25, CZ - 1, 0x8a5a3a));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.7, 0.08, 0.5), CX - 1.2 + i * 0.8, 1.36, CZ - 1, 0xffffff)); // paper stacks
    parts.push(part(new THREE.CylinderGeometry(0.1, 0.12, 2.6, 7), CX - 3, 1.3, CZ - 3, 0x39434e)); // flagpole
    parts.push(part(new THREE.BoxGeometry(1.4, 0.8, 0.08), CX - 2.3, 2.4, CZ - 3, 0xffd23f));
    for (const [lx, lz] of LANES) { // lane buoys
      parts.push(part(new THREE.ConeGeometry(0.35, 0.7, 8), lx, 0.35, lz, 0xffd23f));
      parts.push(part(new THREE.ConeGeometry(0.35, 0.7, 8), lx, 0.35, LANE_END_Z, 0x3aa0ff));
    }
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('PIER CLOSED', `Paper boats run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) return;
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.runT = 0; this.lastLaunchT = 0;
    this.tideRising = false; this.pollT = 0; this.rivalT = 0; this.rivalCount = 0; this.rivalWp = 0;
    this.mine = LANES.map(() => ({ lane: 0, x: 0, z: 0, active: false, penalized: false }));
    this.theirs = LANES.map(() => ({ lane: 0, x: 0, z: 0, active: false, penalized: false }));
    this.dyn.visible = true;
    if (this.boatBatch) this.boatBatch.visible = true;
    this.markLane();
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-boat-regatta', text: 'Fold and launch 4 paper boats - beat the rival folder' });
    this.game.hud.toast('PAPER BOAT REGATTA', 'Hold at the table to fold and launch each boat');
  }

  private markLane() {
    if (this.idx >= LANES.length) { this.ring.setVisible(false); return; }
    const [x, z] = LANES[this.idx];
    this.ring.set(x, 0.06, z, 2.2); this.ring.setVisible(true);
    this.blip.x = x; this.blip.z = z;
    this.laneRings.forEach((r, i) => r.setVisible(i === this.idx));
  }

  private spawnRival() {
    if (this.rival) return;
    try {
      const m = new CharacterModel(MODELS.woman);
      m.applyLook(randomLook('beach', true, () => 0.31));
      m.object.position.set(RIVAL_WP[0][0], 0, RIVAL_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.rival = m;
    } catch { this.rival = null; }
  }

  private setBoat(slot: number, b: SailBoat) {
    if (!this.boatBatch) return;
    const bob = Math.sin(this.runT * 2 + slot * 1.3) * 0.08;
    this._q.setFromAxisAngle(this._up, 0);
    this._p.set(b.x, 0.28 + bob, b.z);
    this._s.set(1, 1, 1);
    this._m.compose(this._p, this._q, this._s);
    this.boatBatch.setMatrixAt(slot, this._m);
  }

  private launchMine() {
    if (this.state !== 'active' || this.idx >= LANES.length) return;
    const lane = this.idx;
    const [lx, lz] = LANES[lane];
    const fast = this.idx === 0 || this.runT - this.lastLaunchT < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.mine[lane] = { lane, x: lx, z: lz, active: true, penalized: false };
    const mid = this.tideRising;
    if (mid) this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.bus.emit('cash', { amount: pay, reason: 'paper boat launched' });
    this.game.hud.toast(`BOAT ${lane + 1}/4 LAUNCHED`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''}${mid ? ` - TIDE RISING: -${PENALTY} seconds` : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.lastLaunchT = this.runT;
    this.idx++;
    if (this.idx >= LANES.length) this.finish(true);
    else this.markLane();
  }

  private launchRival() {
    if (this.rivalCount >= LANES.length) return;
    const lane = this.rivalCount;
    const [lx, lz] = LANES[lane];
    this.theirs[lane] = { lane, x: lx, z: lz, active: true, penalized: false };
    this.rivalCount++;
    this.game.hud.toast('RIVAL LAUNCHED', `Rival folder is up to ${this.rivalCount}/4 boats`);
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'paper boat regatta complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-boat-regatta' });
      this.game.hud.toast('REGATTA WON', `All 4 boats - bonus +${PAY.big} dollars, you beat the rival folder`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-boat-regatta' });
      this.game.hud.toast('REGATTA OVER', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.rival) { this.dyn.remove(this.rival.object); this.rival = null; }
    if (this.boatBatch) this.boatBatch.visible = false;
    this.ring.setVisible(false);
    this.laneRings.forEach((r) => r.setVisible(false));
    this.dyn.visible = false;
  }

  private updateRival(dt: number) {
    const g = this.rival;
    if (!g) return;
    const o = g.object;
    const [tx, tz] = RIVAL_WP[this.rivalWp];
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.rivalWp = (this.rivalWp + 1) % RIVAL_WP.length; return; }
    o.position.x += (dx / dist) * 1.6 * dt;
    o.position.z += (dz / dist) * 1.6 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Regatta over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      if (this.game.player.vehicle) { this.finish(false, 'Stay on foot at the pier'); return; }
      this.timeLeft -= dt; this.runT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      for (const b of this.mine) if (b.active && b.z > LANE_END_Z) { b.z -= BOAT_SPEED * dt; if (b.z <= LANE_END_Z) b.active = false; }
      for (const b of this.theirs) if (b.active && b.z > LANE_END_Z) { b.z -= BOAT_SPEED * dt * 1.05; if (b.z <= LANE_END_Z) b.active = false; }
      for (let i = 0; i < LANES.length; i++) {
        if (this.mine[i].active) this.setBoat(i, this.mine[i]);
        if (this.theirs[i].active) this.setBoat(4 + i, this.theirs[i]);
      }
      if (this.rival) this.rival.update(dt);
      this.updateRival(dt);
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        this.tideRising = (this.runT % TIDE_PERIOD) >= TIDE_PERIOD / 2;
        this.rivalT += 1;
        if (this.rivalT >= RIVAL_EVERY && this.rivalCount < LANES.length) { this.rivalT = 0; this.launchRival(); }
        for (const mb of this.mine) {
          if (!mb.active) continue;
          for (const tb of this.theirs) {
            if (!tb.active || tb.penalized || tb.lane !== mb.lane) continue;
            if (Math.hypot(mb.x - tb.x, mb.z - tb.z) < CATCH_R) {
              tb.penalized = true;
              this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
              this.game.hud.toast('RIVAL CAUGHT YOUR BOAT', `-${PENALTY} seconds`);
              try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
              if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
            }
          }
        }
        if (this.rivalCount >= LANES.length) { this.finish(false, 'Rival folder finished first'); return; }
      }
      const [nx, nz] = LANES[this.idx];
      this.blip.x = nx; this.blip.z = nz;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`REGATTA ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - rival ${this.rivalCount}/4 - ${this.tideRising ? 'TIDE RISING (launch costs 10 s)' : 'tide calm'}`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - CX, p.z - CZ) < OFFER_R) {
        const nextFast = this.idx === 0 || this.runT - this.lastLaunchT < FAST_S;
        inter.offer({
          id: 'paper-boat-regatta-fold', x: CX, y: 1, z: CZ, r: OFFER_R, priority: 9, hold: HOLD_S,
          label: `Hold to fold and launch boat ${this.idx + 1}/4 - ${nextFast ? PAY.petty * 2 : PAY.petty} dollars${this.tideRising ? ' (tide rising: -10 s)' : ''}`,
          act: () => this.launchMine(),
        });
      }
      return;
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.hoursOpen()) {
      this.setHud(`PAPER BOAT REGATTA ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
        inter.offer({
          id: 'paper-boat-regatta-closed', x: CX, y: 1, z: CZ, r: 5, priority: 3,
          label: `Paper boats ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('PIER CLOSED', `Regattas run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `PAPER BOAT REGATTA - next fleet in ${Math.ceil(this.cooldown)}s` : `PAPER BOAT REGATTA - fold 4 boats, finish pays ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 5) {
      inter.offer({
        id: 'paper-boat-regatta-start', x: CX, y: 1, z: CZ, r: 5, priority: 8,
        label: `Start the paper boat regatta - 4 boats, ${PAY.big} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    if (this.boatBatch) this.boatBatch.dispose();
    this.ring.remove();
    this.laneRings.forEach((r) => r.remove());
    this.hud?.remove();
    delete (this.game as any).paperBoatRegatta;
  }
}
