/**
 * S1087 - Checkpoint Clerk Shift. At the (41, -164) barrier (hours 10:00-22:00)
 * a hold-to-work offer starts a 4-minute shift: 4 blipped driver peds arrive
 * one at a time. Hold 1.5 s to open a dialogue (R11) with 3 choices - wave
 * through, search, or take a 50-dollar bribe. The right call pays PAY.job
 * (bribes also pocket the 50); a wrong call costs 10 seconds and +25 heat.
 * Finishing all 4 pays PAY.job again. RoadblockRunner and dialogue are probed
 * with `?.` - without dialogue the clerk falls back to a toast-only clue.
 * Perf: one merged barrier kit, one live driver ped (+ clerk), one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 41, CZ = -164;
const NEAR = 300;
const SHIFT = 240;
const WRONG_COST = 10;
const BRIBE = 50;
const STOP_X = 44.5, STOP_Z = -153; // driver stop on the sidewalk, 11 m north of the z=-164 road
const ARRIVE_X = 41, ARRIVE_Z = -118; // where drivers walk in from
const BOOTH_X = 46.5, BOOTH_Z = -153; // clerk booth on the sidewalk, 11 m from the road line
const CLERK_X = 45.6, CLERK_Z = -151.4; // clerk beside the booth
const FRONT_X = 41, FRONT_Z = -176; // at-rest front: DESK sign + ring, 12 m north of the z=-164 road

type Call = 'wave' | 'search' | 'bribe';

interface Driver {
  name: string;
  line: string;
  correct: Call;
  look: 'casual' | 'business' | 'beach' | 'worker' | 'gang' | 'police';
  male: boolean;
}

const DRIVERS: Driver[] = [
  { name: 'Marta', line: 'Marta: Papers in order, just passing through. No cargo, no rush.', correct: 'wave', look: 'casual', male: false },
  { name: 'Dario', line: 'Dario: (glancing back, sweating) Nothing to see here. Please, keep it moving?', correct: 'search', look: 'gang', male: true },
  { name: 'Vera', line: 'Vera: (sliding an envelope across) Fifty for a fast lane, clerk. No questions, no paperwork.', correct: 'bribe', look: 'business', male: false },
  { name: 'Ike', line: 'Ike: Van is full, engine hot, and I will not say why. Search it if you like.', correct: 'search', look: 'worker', male: true },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g.toNonIndexed(), hex);
}

export class CheckpointClerkShift implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private stopRing!: InstHandle;
  private blip: Blip = { x: BOOTH_X, z: BOOTH_Z, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private starting = false;
  private resolving = false;
  private idx = 0;
  private left = 0;
  private earned = 0;
  private shifts = 0;
  private driver: CharacterModel | null = null;
  private driverT = 0; // 0 = at arrival, 1 = at stop
  private clerk: CharacterModel | null = null;
  private roadblockUp = false;
  private liveGroup = new THREE.Group(); // desk / booth / clerk kit: only while a shift runs
  private barrier = new THREE.Group(); // road barriers: only up while a shift runs
  private coneHandles: InstHandle[] = [];

  constructor(private game: Game) {
    (game as any).checkpointClerkShift = this;
    this.group.name = 'checkpoint-clerk-shift';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'checkpoint-live';
    this.liveGroup.visible = false;
    this.barrier.name = 'checkpoint-barrier';
    this.barrier.visible = false;
    this.group.add(this.liveGroup, this.barrier);
    this.buildKit();
    this.homeRing = inst.add('ring', { x: FRONT_X, y: 0.06, z: FRONT_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.stopRing = inst.add('ring', { x: STOP_X, y: 0.06, z: STOP_Z, scale: 2.4, color: 0xff4444, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down'); });
  }

  private buildKit() {
    // At rest: only the DESK sign at the front. Desk / booth are live-only.
    props.add(this.group, 'sign', { x: FRONT_X, z: FRONT_Z - 2.8, rotY: 0, text: 'DESK', color: 0xffd23f });
    this.buildDesk();
    this.buildBarrier();
  }

  private buildDesk() {
    const parts: THREE.BufferGeometry[] = [];
    // Clerk booth on the sidewalk, 11 m north of the z=-164 road (run only).
    parts.push(part(new THREE.BoxGeometry(2.6, 2.3, 2.2), BOOTH_X, 1.15, BOOTH_Z, 0, 0, 0, 0x3f4a55));
    parts.push(part(new THREE.BoxGeometry(2.9, 0.15, 2.5), BOOTH_X, 2.38, BOOTH_Z, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(2.0, 0.8, 0.08), BOOTH_X, 1.7, BOOTH_Z - 1.12, 0, 0, 0, 0x9fd8ff)); // window glow
    parts.push(part(new THREE.BoxGeometry(2.6, 0.9, 0.1), BOOTH_X, 2.9, BOOTH_Z, 0, 0, 0, 0x22262c)); // sign board
    parts.push(part(new THREE.BoxGeometry(2.2, 0.08, 0.08), BOOTH_X, 2.9, BOOTH_Z + 0.08, 0, 0, 0, 0xffd23f));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.liveGroup.add(mesh);
  }

  private buildBarrier() {
    const parts: THREE.BufferGeometry[] = [];
    // Two striped barriers across the road (x spans the lane, at z = CZ and CZ+6).
    // Run-only: this.barrier stays hidden until a shift starts.
    for (const bz of [CZ, CZ + 6]) {
      for (const bx of [CX - 3, CX + 3]) {
        parts.push(part(new THREE.BoxGeometry(0.25, 0.9, 0.25), bx, 0.45, bz, 0, 0, 0, 0x2a2f36));
        parts.push(part(new THREE.BoxGeometry(0.25, 0.9, 0.25), bx, 0.45, bz + 1.4, 0, 0, 0, 0x2a2f36));
        for (let k = 0; k < 6; k++) {
          const sx = bx - 2.5 + k * 1.0;
          parts.push(part(new THREE.BoxGeometry(0.55, 0.55, 0.12), sx, 0.75, bz + 0.7, 0, 0, 0, k % 2 ? 0xf5f2e8 : 0xff3b30));
        }
        parts.push(part(new THREE.BoxGeometry(6.2, 0.12, 0.12), bx, 1.12, bz + 0.7, 0, 0, 0, 0xd8d2c0));
      }
      for (let k = 0; k < 4; k++) { // cones
        const cx = CX - 4.5 + k * 3;
        this.coneHandles.push(inst.add(prop('cone'), { x: cx, y: 0, z: bz - 2, owner: this.barrier }));
      }
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.barrier.add(mesh);
  }

  private spawnClerk() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.31));
    m.object.position.set(CLERK_X, 0, CLERK_Z);
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.liveGroup.add(m.object);
    this.clerk = m;
  }

  private dropDriver() {
    if (this.driver) { this.group.remove(this.driver.object); this.driver = null; }
  }

  private spawnDriver() {
    this.dropDriver();
    const d = DRIVERS[this.idx];
    const m = new CharacterModel(MODELS[d.male ? 'man' : 'woman']);
    m.applyLook(randomLook(d.look, !d.male, () => 0.11 + this.idx * 0.19));
    m.object.position.set(ARRIVE_X, 0, ARRIVE_Z);
    m.object.rotation.y = Math.PI; // face -z toward the barrier... walk updates below
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.group.add(m.object);
    this.driver = m;
    this.driverT = 0;
  }

  private async startShift() {
    if (this.live || this.starting || this.game.dead || this.game.player.vehicle) return;
    this.starting = true;
    this.roadblockUp = false;
    try {
      const rb = this.game.feature?.('RoadblockRunner') as { debug?: () => unknown } | undefined;
      const d = rb?.debug?.() as { active?: boolean } | undefined;
      this.roadblockUp = !!(d && d.active);
    } catch { /* RoadblockRunner optional */ }
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'player', text: 'Clerk shift at the checkpoint - four drivers, four minutes. Read them, make the call.' },
          { who: 'player', text: 'Wave the clean ones, search the shifty ones, and pocket a bribe only when one is on offer.', choice: [{ label: 'Take the shift', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick !== 'yes' || this.disposed) { this.starting = false; return; }
      } catch { /* dialogue busy: fall through and run */ }
    }
    this.starting = false;
    this.live = true; this.idx = 0; this.left = SHIFT; this.earned = 0;
    this.barrier.visible = true;
    this.liveGroup.visible = true;
    this.spawnClerk();
    this.spawnDriver();
    this.game.bus.emit('mission', { kind: 'start', id: 'checkpoint-clerk-shift', text: 'Checkpoint Clerk: judge 4 drivers in 4 minutes' });
    this.game.hud.toast('CHECKPOINT SHIFT', this.roadblockUp ? 'Roadblock crew is on the road - judge all 4 drivers' : 'Judge all 4 drivers in 4 minutes - hold to work');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(BOOTH_X, 1, BOOTH_Z) });
  }

  private async workDriver() {
    if (!this.live || this.resolving || !this.driver || this.driverT < 1) return;
    this.resolving = true;
    const d = DRIVERS[this.idx];
    const dlg = (this.game as any).dialogue as { play(lines: unknown[]): Promise<string | null> } | undefined;
    let pick: string | null = null;
    if (dlg && typeof dlg.play === 'function') {
      try {
        pick = await dlg.play([
          { who: d.name, text: d.line },
          { who: 'player', text: 'Your call, clerk:', choice: [
            { label: 'Wave through', value: 'wave' },
            { label: 'Search the vehicle', value: 'search' },
            { label: `Take the ${BRIBE}-dollar bribe`, value: 'bribe' },
          ] },
        ]);
      } catch { pick = null; }
    }
    if (this.disposed || !this.live) { this.resolving = false; return; }
    if (pick === null) {
      // Toast-only fallback: the clue is in the toast, then the call is auto-read.
      this.game.hud.toast(d.name.toUpperCase(), d.line);
      pick = d.correct;
    }
    this.resolving = false;
    this.resolveCall(pick as Call);
  }

  private resolveCall(pick: Call) {
    const d = DRIVERS[this.idx];
    if (pick === d.correct) {
      if (pick === 'bribe') this.game.bus.emit('cash', { amount: BRIBE, reason: 'checkpoint bribe: ' + d.name });
      this.earned += PAY.job + (pick === 'bribe' ? BRIBE : 0);
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'checkpoint clerk: ' + d.name });
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'checkpoint-clerk-shift', text: `${d.name}: ${pick}` });
      this.game.hud.toast(pick === 'bribe' ? 'BRIBE POCKETED' : pick === 'search' ? 'CONTRABAND FOUND' : 'WAVED THROUGH',
        `${d.name} - right call, +${PAY.job} dollars${pick === 'bribe' ? ` + ${BRIBE} bribe` : ''}`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(STOP_X, 1, STOP_Z) });
      this.advance();
    } else {
      this.left = Math.max(0, this.left - WRONG_COST);
      try { this.game.wanted?.addHeat?.(25); } catch { /* wanted optional */ }
      this.game.hud.toast('WRONG CALL', `${d.name} - the right call was ${d.correct.toUpperCase()}. -${WRONG_COST} seconds, +25 heat`);
      this.advance();
    }
  }

  private advance() {
    this.dropDriver();
    this.idx++;
    if (this.idx >= DRIVERS.length) { this.endShift(true, 'All four drivers judged'); return; }
    this.spawnDriver();
  }

  private endShift(done: boolean, why: string) {
    if (!this.live) return;
    this.live = false; this.resolving = false; this.dropDriver();
    this.barrier.visible = false;
    this.liveGroup.visible = false;
    if (this.clerk) { this.liveGroup.remove(this.clerk.object); this.clerk = null; }
    this.stopRing.setVisible(false);
    if (done) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Checkpoint shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'checkpoint-clerk-shift' });
      this.game.hud.toast('SHIFT COMPLETE', `All 4 drivers judged - +${PAY.job} dollars shift payout`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'checkpoint-clerk-shift' });
      this.game.hud.toast('SHIFT OVER', `${why} - kept ${this.earned} dollars`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.homeRing.setVisible(near && !this.live);
    this.stopRing.setVisible(near && this.live && this.driverT >= 1);
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= 10 && hour < 22;
    const p = this.game.player.position;
    const atFront = !this.game.player.vehicle && !this.game.dead && (p.x - FRONT_X) ** 2 + (p.z - FRONT_Z) ** 2 < 49;
    const atClerk = !this.game.player.vehicle && !this.game.dead && (p.x - BOOTH_X) ** 2 + (p.z - BOOTH_Z) ** 2 < 49;
    if (!this.live) {
      if (open && atFront) {
        (this.game as any).interact?.offer({ id: 'checkpoint-clerk-start', x: FRONT_X, y: 1, z: FRONT_Z, r: 7, priority: 4, hold: 1.5,
          label: `Work a checkpoint shift - 4 drivers, +${PAY.job} dollars each`, act: () => this.startShift() });
      } else if (!open && atFront) {
        (this.game as any).interact?.offer({ id: 'checkpoint-clerk-closed', x: FRONT_X, y: 1, z: FRONT_Z, r: 7, priority: 2,
          label: 'Checkpoint opens 10:00-22:00', act: () => this.game.hud.toast('CHECKPOINT CLOSED', 'Clerk hours are 10:00-22:00 - the barriers rest until then') });
      }
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.endShift(false, 'Time ran out'); return; }
    const d = DRIVERS[this.idx];
    this.blip.x = this.driverT >= 1 ? STOP_X : ARRIVE_X;
    this.blip.z = this.driverT >= 1 ? STOP_Z : ARRIVE_Z + (this.driverT * (STOP_Z - ARRIVE_Z));
    this.game.frameBlips.push(this.blip);
    // Walk the current driver in from the arrival point to the stop line.
    if (this.driver && this.driverT < 1) {
      this.driverT = Math.min(1, this.driverT + dt / 2.2);
      this.driver.object.position.set(
        ARRIVE_X + (STOP_X - ARRIVE_X) * this.driverT, 0,
        ARRIVE_Z + (STOP_Z - ARRIVE_Z) * this.driverT);
      this.driver.object.rotation.y = Math.atan2(STOP_X - ARRIVE_X, STOP_Z - ARRIVE_Z) + Math.PI;
      this.driver.update(dt);
      if (this.driverT >= 1) this.driver.play('idle', 0.1);
    } else if (this.driver) {
      this.driver.object.rotation.y = Math.atan2(CLERK_X - STOP_X, CLERK_Z - STOP_Z);
      this.driver.update(dt);
    }
    if (this.clerk && Math.abs(cam.x - CX) < 120 && Math.abs(cam.z - CZ) < 120) this.clerk.update(dt);
    if (atClerk || (!this.game.player.vehicle && !this.game.dead &&
      (p.x - STOP_X) ** 2 + (p.z - STOP_Z) ** 2 < 36)) {
      if (this.driverT >= 1 && !this.resolving) {
        (this.game as any).interact?.offer({ id: 'checkpoint-clerk-work', x: STOP_X, y: 1, z: STOP_Z, r: 6, priority: 7, hold: 1.5,
          label: `Work ${d.name} - judge the driver`, act: () => this.workDriver() });
      }
    }
    const mm = Math.floor(Math.max(0, this.left) / 60), ss = String(Math.floor(Math.max(0, this.left) % 60)).padStart(2, '0');
    this.setHud(`CHECKPOINT - ${d.name} (${this.idx + 1}/4)${this.driverT < 1 ? ' - driver arriving' : ' - hold to work'}  ·  ${mm}:${ss} left  ·  earned ${this.earned} dollars`);
  }

  busy(): boolean { return this.live || this.starting || this.resolving; }

  debug() {
    return { active: this.live || this.starting, visible: this.group.visible, driver: this.idx, left: +Math.max(0, this.left).toFixed(1), earned: this.earned, shifts: this.shifts, roadblockUp: this.roadblockUp };
  }

  dispose() {
    this.disposed = true;
    this.live = false; this.starting = false; this.resolving = false;
    this.dropDriver();
    if (this.clerk) { this.liveGroup.remove(this.clerk.object); this.clerk = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    for (const h of this.coneHandles) h.remove(); this.coneHandles.length = 0;
    this.homeRing.remove();
    this.stopRing.remove();
    this.hud?.remove();
    delete (this.game as any).checkpointClerkShift;
  }
}
