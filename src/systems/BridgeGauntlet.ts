/**
 * S1166 - Bridge Gauntlet: one road out, five ways to get caught.
 * Fortuna Bridge (src/world/Bridge.ts + BridgeGantry.ts) is a static world build with no
 * queryable deck API, so - per the item - this falls back to a merged deck kit at (0, 0):
 * a 130 m deck, start ring at z=48, finish at z=-48, and five barrier gates in between.
 * In your own car (07:00-23:00), a 4-minute run: each gate drops as you approach and must
 * be held open for 1 s (vehicleOk hold offer). Crossing a dropped gate costs 10 s and
 * +50 heat; a wind gust every 25 s shoves the car sideways on the deck (a gust that
 * pushes you past the parapet costs 10 s). Finish pays PAY.big, a clean run pays double.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const START_Z = 48, FINISH_Z = -48;
const GATE_Z = [32, 16, 0, -16, -32];
const RUN_S = 240, HOLD_S = 1, OPEN_S = 6, DROP_R = 24, HOLD_R = 9;
const PENALTY_S = 10, GUST_EVERY = 25, NEAR = 320;
const DECK_HALF = 7.5;

type GateState = 'up' | 'dropped' | 'open' | 'done';

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
};
const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
};

export class BridgeGauntlet implements System {
  static anchor = { x: 0, z: 0, r: 140 };
  private group = new THREE.Group();
  private readonly set = new THREE.Group();
  private gates!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private gustBeam!: InstHandle;
  private blip: Blip = { x: 0, z: START_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private clean = true;
  private prevZ = 0;
  private gateState: GateState[] = ['up', 'up', 'up', 'up', 'up'];
  private gateArmY: number[] = [3.4, 3.4, 3.4, 3.4, 3.4];
  private gateArmDirty = [true, true, true, true, true];
  private openUntil = 0;
  private gustAcc = 0;
  private gustPending = 0;
  private gustDir = 1;
  private gustFlash = 0;
  private elapsed = 0;
  private cleanRuns = 0;
  private cooldown = 0;

  constructor(private game: Game) {
    (game as any).bridgeGauntlet = this;
    this.load();
    this.group.name = 'bridge-gauntlet';
    this.set.name = 'bridge-gauntlet-set';
    this.group.add(this.set);
    this.game.gfx.scene.add(this.group);
    this.buildDeck();
    this.gates = inst.batch('box', 15, { owner: this.set });
    for (let i = 0; i < 5; i++) this.placeGate(i, true);
    this.ring = inst.add('ring', { x: 0, y: 0.1, z: START_Z, scale: 3, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: 0, y: 0, z: GATE_Z[0], sx: 2, sy: 16, sz: 2, color: 0xffd23f, owner: this.set });
    this.gustBeam = inst.add('beam', { x: 0, y: 0, z: 0, sx: 3, sy: 14, sz: 3, color: 0x7dd3ff, owner: this.set });
    this.gustBeam.setVisible(false);
    this.beam.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'Down on the deck - gauntlet over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bridge-gauntlet', name: 'BRIDGE GAUNTLET', glyph: 'B', bg: '#1d5c6b',
        rows: () => [
          { t: 'Bridge Gauntlet', s: this.active ? `Gate ${this.idx + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : `07:00-23:00 - 5 gates, finish ${PAY.big} dollars, clean double`, c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : `Hold each gate open 1 s - finish ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.set.visible = false;
  }

  private load() { try { this.cleanRuns = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-bridge-gauntlet') ?? '{}').cleanRuns) || 0); } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-bridge-gauntlet', JSON.stringify({ cleanRuns: this.cleanRuns })); } catch { /* private mode */ } }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 23; }

  private buildDeck() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(0, 0.06, 0, DECK_HALF * 2, 0.12, 130, 0x3a4148)); // deck slab
    for (let z = -62; z <= 62; z += 10) {
      parts.push(box(0, 0.35, z, DECK_HALF * 2 + 1.2, 0.7, 1.1, 0x6a727a)); // cross beams
      parts.push(box(-DECK_HALF - 0.4, 0.55, z, 0.8, 1.1, 1.4, 0x565e66));
      parts.push(box(DECK_HALF + 0.4, 0.55, z, 0.8, 1.1, 1.4, 0x565e66));
    }
    for (const s of [-1, 1]) { // parapets + handrails
      parts.push(box(s * (DECK_HALF + 0.15), 0.45, 0, 0.35, 0.9, 124, 0x9aa2a8));
      parts.push(box(s * (DECK_HALF + 0.15), 1.25, 0, 0.12, 0.12, 124, 0x55606c));
    }
    for (let z = -56; z <= 56; z += 28) for (const s of [-1, 1]) { // lamp posts
      parts.push(box(s * (DECK_HALF - 0.6), 4, z, 0.28, 8, 0.28, 0x3a4048));
      parts.push(box(s * (DECK_HALF - 1.6), 8.1, z, 2.2, 0.18, 0.18, 0x3a4048));
      parts.push(box(s * (DECK_HALF - 2.4), 8.0, z, 0.7, 0.15, 0.5, 0xffd98a));
    }
    for (let i = 0; i < 4; i++) { // start / finish chevrons
      parts.push(box(0, 0.14, START_Z - 3 + i * 2, 10, 0.06, 0.9, 0xffd23f));
      parts.push(box(0, 0.14, FINISH_Z + 3 - i * 2, 10, 0.06, 0.9, 0x3cdc5a));
    }
    for (const [z, hex] of [[START_Z + 4, 0xffd23f], [FINISH_Z - 4, 0x3cdc5a]] as const) {
      parts.push(box(-5, 2.6, z, 0.5, 5.2, 0.5, hex));
      parts.push(box(5, 2.6, z, 0.5, 5.2, 0.5, hex));
      parts.push(box(0, 5.4, z, 11, 0.6, 0.6, hex));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.set.add(mesh);
  }

  private placeGate(i: number, force = false) {
    const z = GATE_Z[i], y = this.gateArmY[i];
    const m = new THREE.Matrix4();
    m.makeScale(0.5, 3.6, 0.5); m.setPosition(-6.2, 1.8, z); this.gates.setMatrixAt(i * 3, m);
    m.makeScale(0.5, 3.6, 0.5); m.setPosition(6.2, 1.8, z); this.gates.setMatrixAt(i * 3 + 1, m);
    m.makeScale(13, 0.35, 0.35); m.setPosition(0, y, z); this.gates.setMatrixAt(i * 3 + 2, m);
    if (force || this.gateArmDirty[i]) {
      const hex = this.gateState[i] === 'open' ? 0x3cdc5a : this.gateState[i] === 'dropped' ? 0xff5533 : 0xffd23f;
      this.gates.setColorAt(i * 3, new THREE.Color(0x55606c));
      this.gates.setColorAt(i * 3 + 1, new THREE.Color(0x55606c));
      this.gates.setColorAt(i * 3 + 2, new THREE.Color(hex));
    }
    if (this.gateArmDirty[i]) { this.gateArmDirty[i] = false; this.gates.instanceMatrix.needsUpdate = true; }
  }

  private setGate(i: number, s: GateState) {
    if (this.gateState[i] === s) return;
    this.gateState[i] = s;
    this.gateArmDirty[i] = true;
    if (s === 'dropped') this.placeGate(i);
    if (s === 'open') this.placeGate(i);
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('BRIDGE GAUNTLET CLOSED', 'Open 07:00-23:00'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Drive to the start ring to run the gauntlet'); return; }
    this.set.visible = true;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S; this.clean = true;
    this.gustAcc = 0; this.gustPending = 0; this.gustDir = 1;
    for (let i = 0; i < 5; i++) { this.gateState[i] = 'up'; this.gateArmY[i] = 3.4; this.gateArmDirty[i] = true; this.placeGate(i, true); }
    this.prevZ = this.game.player.vehicle.position.z;
    this.game.bus.emit('mission', { kind: 'start', id: 'bridge-gauntlet', text: 'Bridge Gauntlet - hold each of 5 gates open' });
    this.game.hud.toast('BRIDGE GAUNTLET', `5 gates - ${RUN_S / 60} minutes - finish ${PAY.big} dollars, clean pays double`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio optional */ }
  }

  private penalty(what: string) {
    this.timeLeft -= PENALTY_S;
    this.clean = false;
    this.game.hud.toast(what, `-${PENALTY_S}s - ${Math.max(0, Math.ceil(this.timeLeft))}s left`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.45 }); } catch { /* audio optional */ }
  }

  private end(ok: boolean, why: string) {
    this.set.visible = false;
    this.active = false;
    this.beam.setVisible(false); this.ring.setVisible(false); this.gustBeam.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'bridge-gauntlet' });
    if (ok) {
      const pay = this.clean ? PAY.big * 2 : PAY.big;
      this.game.bus.emit('cash', { amount: pay, reason: 'bridge gauntlet complete' });
      if (this.clean) { this.cleanRuns++; this.save(); }
      this.game.hud.toast('GAUNTLET CLEARED', this.clean ? `Clean run - double banked ${pay} dollars` : `Banked ${pay} dollars`);
    } else this.game.hud.toast('GAUNTLET FAILED', why);
  }

  private gust(v: Vehicle) {
    this.gustDir = -this.gustDir;
    const mass = v.spec?.mass ?? 1400;
    try { v.body.applyImpulse({ x: this.gustDir * mass * 3.4, y: 0, z: 0 }, true); } catch { /* physics optional */ }
    this.gustPending = 1.6; this.gustFlash = 1;
    this.gustBeam.set(0, 0, v.position.z, 3);
    this.gustBeam.setVisible(true);
    this.game.hud.toast('WIND GUST', 'Shoved sideways - stay inside the parapets');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/whoosh_short_001.ogg', { volume: 0.5, position: v.position }); } catch { /* audio optional */ }
  }

  busy() { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x, cam.z) < NEAR;
    this.group.visible = near || this.active;
    if (!near && !this.active) { this.setHud(''); return; }
    this.elapsed += dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player.position;
    const v = this.game.player.vehicle as Vehicle | null | undefined;
    const open = this.hoursOpen();

    if (!this.active) {
      this.ring.setVisible(near && open && !!v);
      if (open && v && Math.hypot(p.x, p.z - START_Z) < 60) { this.blip.x = 0; this.blip.z = START_Z; this.game.frameBlips.push(this.blip); }
      if (open && v && Math.hypot(p.x, p.z - START_Z) < 10 && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'bridge-gauntlet-start', x: 0, y: 1, z: START_Z, r: 10, priority: 6, vehicleOk: true,
          label: `Start Bridge Gauntlet - 5 gates, finish ${PAY.big} dollars (clean double)`,
          act: () => this.start(),
        });
      }
      this.setHud(open ? `BRIDGE GAUNTLET - 5 gates - finish ${PAY.big} dollars - clean runs: ${this.cleanRuns}` : `BRIDGE GAUNTLET - closed, open 07:00-23:00 - clean runs: ${this.cleanRuns}`);
      return;
    }

    // Live run: on foot or dead ends it.
    if (!v || this.game.dead) { this.end(false, 'Out of the car - gauntlet over'); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the deck goes quiet'); return; }
    const vp = v.position;

    // Gate drop / open expiry, animated arms.
    if (this.idx < 5) {
      const gz = GATE_Z[this.idx];
      if (this.gateState[this.idx] === 'up' && Math.abs(vp.z - gz) < DROP_R && Math.abs(vp.x) < DECK_HALF + 4) {
        this.setGate(this.idx, 'dropped');
        this.game.hud.toast(`GATE ${this.idx + 1} DOWN`, 'Hold the gate open, then drive through');
      }
      if (this.gateState[this.idx] === 'open' && this.game.time > this.openUntil) this.setGate(this.idx, 'dropped');
      // Hold offer while the barrier is down.
      if (this.gateState[this.idx] === 'dropped' && Math.abs(vp.z - gz) < HOLD_R && Math.abs(vp.x) < DECK_HALF + 4) {
        (this.game as any).interact?.offer({
          id: `bridge-gauntlet-gate-${this.idx}`, x: 0, y: 1, z: gz, r: HOLD_R, priority: 8, vehicleOk: true, hold: HOLD_S,
          label: `Hold gate ${this.idx + 1} open - drive through fast`,
          act: () => {
            if (!this.active || this.gateState[this.idx] !== 'dropped') return;
            this.setGate(this.idx, 'open');
            this.openUntil = this.game.time + OPEN_S;
            this.game.hud.toast(`GATE ${this.idx + 1} OPEN`, `Through in ${OPEN_S} seconds`);
          },
        });
      }
      this.beam.set(0, 0, gz, 2); this.beam.setColor(this.gateState[this.idx] === 'open' ? 0x3cdc5a : 0xff5533); this.beam.setVisible(true);
      this.blip.x = 0; this.blip.z = gz; this.blip.color = this.gateState[this.idx] === 'open' ? '#3cdc5a' : '#ffd23f';
      this.game.frameBlips.push(this.blip);
      // Crossing the gate plane, northbound only.
      if (this.prevZ > gz && vp.z <= gz) {
        if (this.gateState[this.idx] === 'open') {
          this.setGate(this.idx, 'done');
          this.idx++;
          this.game.hud.toast(`GATE ${this.idx} CLEARED`, this.idx < 5 ? `Gate ${this.idx + 1} next` : 'Last gate - hit the finish line');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 }); } catch { /* audio optional */ }
        } else {
          this.setGate(this.idx, 'done');
          this.game.wanted?.addHeat?.(50);
          this.penalty(`GATE ${this.idx + 1} CLIPPED`);
          this.idx++;
        }
      }
    } else {
      // All gates done: finish line.
      this.beam.setVisible(false);
      this.blip.x = 0; this.blip.z = FINISH_Z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      if (vp.z <= FINISH_Z) { this.end(true, ''); return; }
    }

    // Animate barrier arms toward raised/lowered heights.
    for (let i = 0; i < 5; i++) {
      const target = this.gateState[i] === 'open' || this.gateState[i] === 'up' ? 3.4 : 0.9;
      if (Math.abs(this.gateArmY[i] - target) > 0.02) {
        this.gateArmY[i] += (target - this.gateArmY[i]) * Math.min(1, dt * 7);
        this.gateArmDirty[i] = true;
      }
      if (this.gateArmDirty[i]) this.placeGate(i);
    }

    // 1 Hz gust logic.
    this.gustAcc += dt;
    if (this.gustAcc >= 1) {
      this.gustAcc = 0;
      this.gustTimer -= 1;
      if (this.gustTimer <= 0 && Math.abs(vp.x) < DECK_HALF + 6 && Math.abs(vp.z) < 70) { this.gust(v); this.gustTimer = GUST_EVERY; }
      if (this.gustPending > 0) this.gustPending -= 1;
    }
    if (this.gustPending > 0 && Math.abs(vp.x) > DECK_HALF + 2) {
      this.gustPending = 0;
      this.penalty('GUST HIT - past the parapet');
    }
    if (this.gustFlash > 0) {
      this.gustFlash -= dt;
      if (this.gustFlash <= 0) this.gustBeam.setVisible(false);
    }
    this.setHud(`BRIDGE GAUNTLET ${Math.min(5, this.idx + 1)}/5 - ${Math.ceil(this.timeLeft)}s - ${this.clean ? 'clean' : 'dirty'} - ${this.idx < 5 ? (this.gateState[this.idx] === 'open' ? 'GATE OPEN - GO' : this.gateState[this.idx] === 'dropped' ? 'HOLD GATE OPEN' : 'NEXT GATE') : 'FINISH LINE'}`);
    this.prevZ = vp.z;
  }

  private gustTimer = GUST_EVERY;

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.round(this.timeLeft), clean: this.clean, cleanRuns: this.cleanRuns };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.set.visible = false;
    this.gates?.dispose();
    this.ring?.remove();
    this.beam?.remove();
    this.gustBeam?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).bridgeGauntlet;
  }
}
