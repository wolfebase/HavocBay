import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

/**
 * Barge Ballet - nudge it, never shove it.
 * The fun is a towline with a mind: tap the barge's bow gently and it drifts the
 * way you want; shove it (tap while moving fast) and it rebounds past the dock
 * gap. Wait for the drift, let the current finish the turn, dock 4 barges.
 * The current follows a 150 s tide (game.time, so clock jumps do not reset it):
 * flood pushes east, ebb pushes west against the dock run, slack barely moves.
 * The shore arrow and the blip colour show the tide; docking on an ebb pays double.
 * One tug, one instanced barge batch, one arrow handle, tide checks at 1 Hz.
 */
const CX = -700, CZ = 1540; // open roads west of the ferry and casino boat lanes
const NEAR = 300;
const DOCK_X = CX + 24, DOCK_Z = CZ; // dock gap, east of the staging water
const DOCK_YAW = Math.PI / 2; // bow pointing east, into the gap
const RUN_TIME = 300; // 5 minutes
const STAGE_SPACING = 14;
const TIDE_PERIOD = 150; // seconds per full flood -> slack -> ebb -> slack cycle
const TIDE_MAX = 0.65; // peak current (m/s) along x, east on flood, west on ebb
const TIDE_VEER = 0.28; // peak cross-current (m/s) along z
const AGAINST_X = -0.18; // currentX below this pushes against the eastbound dock run
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

interface Barge {
  x: number; z: number; yaw: number;
  vx: number; vz: number; vyaw: number;
  state: 'staged' | 'active' | 'drifting' | 'docked';
  docked: boolean;
}

export class BargeBallet implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private disposed = false;
  private wy = -0.6; // water level, sampled once
  private gy = 0; // shore ground for props

  private liveGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private tug = new THREE.Group();
  private tugYaw = -Math.PI / 2;
  private barges: Barge[] = [];
  private batch!: InstBatch;
  private rope!: InstHandle;
  private dockRing!: InstHandle;
  private buoyL!: InstHandle;
  private buoyR!: InstHandle;
  private dockedRing!: InstHandle;
  private currentArrow!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };

  private running = false;
  private timeLeft = RUN_TIME;
  private dockedCount = 0;
  private lockout = 0; // shove / current penalty seconds
  private acc = 0; // 1 Hz accumulator
  private tideAcc = 0; // 1 Hz tide accumulator
  private driftCheckT = 0;
  private currentX = 0.35; // tide current (m/s), set by updateTide()
  private currentZ = 0.12;
  private tideSin = 0; // -1 ebb .. +1 flood
  private againstCurrent = false; // current pushes against the dock run: double pay
  private tideName = 'slack';
  private doubleCount = 0;
  private windPush = 0; // smoothed weather wind effect
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private best = 0;

  constructor(private game: Game) {
    (game as any).bargeBallet = this;
    this.group.name = 'barge-ballet';
    this.game.gfx.scene.add(this.group);
    this.liveGroup.name = 'barge-ballet-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.sampleWater();
    this.buildShore();
    this.buildTug();
    this.resetBarges();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-barge-ballet') ?? '{}');
      this.best = Number(s.best) || 0;
    } catch { /* first run */ }
  }

  private sampleWater() {
    try {
      const y = this.game.city.waterLevel(CX, CZ);
      if (typeof y === 'number' && Number.isFinite(y)) this.wy = y;
    } catch { /* sea fallback */ }
    try {
      const g = this.game.city.heightAt(CX - 12, CZ);
      if (Number.isFinite(g)) this.gy = Math.max(this.wy + 0.4, g);
    } catch { this.gy = this.wy + 1.2; }
  }

  private buildShore() {
    // At rest: only the BARGE sign and a 2.5 m ring on the pontoon stand (x = CX - 12).
    const sx = CX - 12, sz = CZ;
    props.add(this.group, 'sign', { x: sx, y: this.gy, z: sz, text: 'BARGE', color: 0xffc837 });
    this.frontRing = inst.add('ring', { x: sx, y: this.gy + 0.15, z: sz, scale: 2.5, color: 0xffd23f, owner: this.group });
    // Everything else (pontoon, stand dressing, dock gap, buoys, arrow, towline, tug) is live-run only.
    const raft = new THREE.Mesh(new THREE.BoxGeometry(15, 0.7, 11), mats.std({ color: 0x7a5a3a, roughness: 0.9 }));
    raft.position.set(sx, this.gy - 0.36, sz); raft.receiveShadow = true; this.liveGroup.add(raft);
    props.add(this.liveGroup, 'stall', { x: sx, y: this.gy, z: sz, text: 'BARGE BALLET', color: 0xffc837 });
    props.add(this.liveGroup, 'lamp', { x: sx + 3.2, y: this.gy, z: sz + 2.5 });
    props.add(this.liveGroup, 'neon', { x: sx + 1, y: this.gy + 4.2, z: sz - 3.4, text: 'NUDGE', color: 0x35e0ff });
    props.add(this.liveGroup, 'crates', { x: sx - 4.5, y: this.gy, z: sz + 2.2, rotY: 0.3 });
    props.add(this.liveGroup, 'barrels', { x: sx + 5.4, y: this.gy, z: sz - 1.6, rotY: -0.2 });
    this.dockRing = inst.add('ring', { x: DOCK_X, y: this.wy + 0.15, z: DOCK_Z, scale: 4.5, color: 0x3cdc5a, owner: this.liveGroup });
    this.buoyL = inst.add('pole', { x: DOCK_X, y: this.wy, z: DOCK_Z - 3.4, sy: 2.2, sx: 0.35, sz: 0.35, color: 0xff5533, owner: this.liveGroup });
    this.buoyR = inst.add('pole', { x: DOCK_X, y: this.wy, z: DOCK_Z + 3.4, sy: 2.2, sx: 0.35, sz: 0.35, color: 0xff5533, owner: this.liveGroup });
    this.dockedRing = inst.add('ring', { x: DOCK_X, y: this.wy + 0.15, z: DOCK_Z, scale: 5.2, color: 0xffd23f, owner: this.liveGroup, visible: false });
    this.currentArrow = inst.add('box', { x: CX - 8, y: this.wy + 0.3, z: CZ + 10, sx: 3.4, sy: 0.18, sz: 0.75, color: 0xffd23f, owner: this.liveGroup });
    this.rope = inst.add('box', { x: CX, y: this.wy + 0.4, z: CZ, sx: 1, sy: 0.08, sz: 0.08, color: 0x2b2b2b, owner: this.liveGroup });
    this.liveGroup.add(this.tug);
  }

  private buildTug() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (ry) { const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), ry); g.applyQuaternion(q); }
      g.translate(x, y, z);
      parts.push(g);
    };
    add(2.6, 1.1, 6.5, 0, 0.55, 0); // hull
    add(2.2, 0.8, 2.2, 0, 1.45, -1.2); // cabin
    add(0.9, 1.3, 0.9, 0, 1.9, -1.2); // funnel
    add(2.7, 0.25, 6.6, 0, 1.2, 0); // deck trim
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x245a8a, roughness: 0.55, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      this.tug.add(mesh);
    }
    const stack = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 1.2, 8).toNonIndexed(), mats.std({ color: 0xd8322a, roughness: 0.6 }));
    stack.position.set(0, 2.3, -1.2); stack.castShadow = false;
    this.tug.add(stack);
    this.tug.position.set(CX - 6, this.wy, CZ - 6);
    this.tug.rotation.y = this.tugYaw;
  }

  private resetBarges() {
    this.barges.length = 0;
    for (let i = 0; i < 4; i++) {
      this.barges.push({
        x: CX - 4 - i * STAGE_SPACING, z: CZ - 18 - (i % 2) * 6,
        yaw: DOCK_YAW, vx: 0, vz: 0, vyaw: 0,
        state: i === 0 ? 'active' : 'staged', docked: false,
      });
    }
    if (!this.batch) {
      this.batch = inst.batch('box', 4, { owner: this.liveGroup, color: 0xffffff });
    }
    this.layoutBarges();
  }

  private layoutBarges() {
    for (let i = 0; i < this.barges.length; i++) {
      const b = this.barges[i];
      _e.set(0, b.yaw, 0); _q.setFromEuler(_e);
      _p.set(b.x, this.wy + 0.45, b.z); _s.set(2.6, 1.1, 7.5);
      _m.compose(_p, _q, _s);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, b.docked ? _c.setHex(0x3cdc5a) : b.state === 'active' ? _c.setHex(0xffc837) : _c.setHex(0x8a6a40));
    }
  }

  private activeBarge(): Barge | null {
    for (const b of this.barges) if (b.state === 'active' || b.state === 'drifting') return b;
    return null;
  }

  private open() {
    try {
      const h = this.game.gfx.timeOfDay;
      return h >= 10 && h < 18;
    } catch { return true; }
  }

  start() {
    if (this.running || !this.open()) {
      if (!this.open()) this.game.hud.toast('BARGE BALLET CLOSED', 'Open 10:00 to 18:00');
      return;
    }
    this.running = true;
    this.liveGroup.visible = true;
    this.timeLeft = RUN_TIME;
    this.dockedCount = 0;
    this.doubleCount = 0;
    this.lockout = 0;
    this.updateTide();
    this.resetBarges();
    this.game.bus.emit('mission', { kind: 'start', id: 'barge-ballet', text: 'Dock 4 barges - nudge, never shove' });
    this.game.hud.toast('BARGE BALLET', 'Tap the bow gently, wait for the drift');
  }

  stop(award = false) {
    if (!this.running) return;
    this.running = false;
    this.liveGroup.visible = false;
    this.lockout = 0;
    this.dockedRing?.setVisible(false);
    this.setHud('');
    if (award) this.game.bus.emit('mission', { kind: 'pass', id: 'barge-ballet' });
    else this.game.bus.emit('mission', { kind: 'abandon', id: 'barge-ballet' });
    this.resetBarges();
  }

  private shove(b: Barge) {
    // Rebound past the gap: away from the dock, yaw spins, 10 s penalty.
    const dx = b.x - DOCK_X, dz = b.z - DOCK_Z;
    const len = Math.hypot(dx, dz) || 1;
    b.vx = (dx / len) * 3.2 + 0.6; b.vz = (dz / len) * 3.2 - 0.5;
    b.vyaw = (Math.random() < 0.5 ? -1 : 1) * 0.5;
    b.state = 'drifting';
    this.lockout = 10;
    this.game.hud.toast('SHOVED!', 'It rebounds past the gap - 10 seconds lost');
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(b.x, 1, b.z) }); } catch { /* no audio */ }
  }

  private nudge(b: Barge) {
    if (this.lockout > 0) return;
    // Shove if the player is moving fast (car, boat or a sprinting approach at speed).
    const veh = this.game.player.vehicle;
    const boat = (this.game as any).boats?.active;
    const speed = veh?.speedKmh ?? (boat ? boat.speedKmh ?? 0 : 0);
    if (speed > 28) { this.shove(b); return; }
    // Gentle nudge: push the bow toward the dock slot and let the current
    // finish the turn. Aim a little ahead so the drift curves into the gap.
    const dx = DOCK_X - b.x, dz = DOCK_Z - b.z;
    const len = Math.hypot(dx, dz) || 1;
    const lead = 0.35; // aim slightly past the gap along the current
    b.vx = (dx / len + lead * this.currentX) * 1.15;
    b.vz = (dz / len + lead * this.currentZ) * 1.15;
    b.vyaw = ((DOCK_YAW - b.yaw + Math.PI * 3) % (Math.PI * 2) - Math.PI) * 0.45;
    b.state = 'drifting';
    this.game.hud.toast('NUDGED', 'Wait for the drift');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(b.x, 1, b.z) }); } catch { /* no audio */ }
  }

  // 1 Hz only: the tide cycle (game.time, immune to showreel clock jumps)
  // sets strength + direction; weather wind and rain nudge it a little.
  private updateTide() {
    const phase = (this.game.time * Math.PI * 2) / TIDE_PERIOD;
    this.tideSin = Math.sin(phase);
    let cx = this.tideSin * TIDE_MAX;
    let cz = Math.cos(phase) * TIDE_VEER;
    try {
      const w = (this.game as any).weather;
      if (w) {
        const wind = w.wind as THREE.Vector3 | undefined;
        if (wind) {
          const target = Math.max(-0.15, Math.min(0.15, wind.x * 0.015 + wind.z * 0.008));
          this.windPush += (target - this.windPush) * 0.2;
          cx += this.windPush; cz += this.windPush * 0.5;
        }
        const rain = typeof w.cur?.rain === 'number' ? w.cur.rain : w.raining === true ? 0.75 : 0;
        cx += rain * 0.08; // rain swells the current eastward, never flips an ebb
      }
    } catch { /* tide-only fallback */ }
    this.currentX = Math.max(-0.85, Math.min(0.85, cx));
    this.currentZ = Math.max(-0.5, Math.min(0.5, cz));
    this.againstCurrent = this.currentX < AGAINST_X;
    this.tideName = this.tideSin > 0.25 ? 'flood' : this.tideSin < -0.25 ? 'ebb' : 'slack';
    // Arrow: slide along the current and turn to point with it; colour = tide.
    const len = Math.hypot(this.currentX, this.currentZ);
    const color = this.tideName === 'ebb' ? 0xff8a2a : this.tideName === 'flood' ? 0x35e0ff : 0xffd23f;
    if (len < 0.08) {
      this.currentArrow.setTRS(CX - 8, this.wy + 0.3, CZ + 10, 1.4, 0.18, 0.75, 0);
    } else {
      const off = len * 3;
      this.currentArrow.setTRS(CX - 8 + (this.currentX / len) * off, this.wy + 0.3, CZ + 10 + (this.currentZ / len) * off, 3.4, 0.18, 0.75, Math.atan2(-this.currentZ, this.currentX));
    }
    this.currentArrow.setColor(color);
    this.blip.color = this.tideName === 'ebb' ? '#ff8a2a' : this.tideName === 'flood' ? '#35e0ff' : '#ffd23f';
  }

  private stepBarge(d: number) {
    const b = this.activeBarge();
    if (!b) return;
    // Current + wind push, damped drift. The tug trails behind the barge.
    b.vx += (this.currentX - b.vx) * 0.25 * d;
    b.vz += (this.currentZ - b.vz) * 0.25 * d;
    b.vyaw *= Math.max(0, 1 - 1.4 * d);
    b.x += b.vx * d; b.z += b.vz * d; b.yaw += b.vyaw * d;
    // Keep the ballet in the staging water, never on the shore props.
    b.x = Math.max(CX - 30, Math.min(DOCK_X + 8, b.x));
    b.z = Math.max(CZ - 34, Math.min(CZ + 34, b.z));
    // Tug follows 12 m astern on the towline.
    const tx = b.x - Math.sin(b.yaw) * 12, tz = b.z - Math.cos(b.yaw) * 12;
    this.tug.position.set(tx, this.wy + Math.sin(this.game.time * 1.3) * 0.08, tz);
    this.tug.rotation.y = b.yaw;
    const mx = (tx + b.x) / 2, mz = (tz + b.z) / 2;
    const len = Math.hypot(b.x - tx, b.z - tz) || 1;
    this.rope.setTRS(mx, this.wy + 0.45, mz, 0.08, 0.08, Math.max(0.6, len), Math.atan2(b.x - tx, b.z - tz));
    if (b.state === 'drifting' && Math.hypot(b.vx, b.vz) < 0.25 && Math.abs(b.vyaw) < 0.03) b.state = 'active';
  }

  private dockCheck() {
    const b = this.activeBarge();
    if (!b || this.lockout > 0) return;
    const d = Math.hypot(b.x - DOCK_X, b.z - DOCK_Z);
    const yawOff = Math.abs(((DOCK_YAW - b.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    const speed = Math.hypot(b.vx, b.vz);
    if (d < 3.2 && yawOff < 0.55 && speed < 1.4) {
      b.state = 'docked'; b.docked = true; b.vx = 0; b.vz = 0; b.vyaw = 0;
      b.x = DOCK_X; b.z = DOCK_Z; b.yaw = DOCK_YAW;
      this.dockedCount++;
      this.dockedRing.setVisible(true);
      // Docking against an ebb (current pushing west, against the run) pays double.
      const against = this.againstCurrent;
      if (against) this.doubleCount++;
      const pay = against ? PAY.job * 2 : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: against ? 'barge ballet - against the current' : 'barge ballet dock' });
      // Next staged barge becomes active.
      for (const o of this.barges) if (o.state === 'staged') { o.state = 'active'; break; }
      if (this.dockedCount >= 4) {
        this.timeLeft = Math.max(0, this.timeLeft);
        this.game.bus.emit('cash', { amount: PAY.big, reason: 'barge ballet' });
        this.game.hud.toast('BARGE BALLET COMPLETE', `${PAY.big} dollars - ${this.doubleCount} against the current`);
        if (this.dockedCount > this.best) {
          this.best = this.dockedCount;
          try { localStorage.setItem('havocbay-barge-ballet', JSON.stringify({ best: this.best })); } catch { /* private */ }
        }
        this.stop(true);
        return;
      }
      this.game.hud.toast(against ? `DOUBLE DOCK ${this.dockedCount}/4` : `DOCKED ${this.dockedCount}/4`, against ? `+${pay} dollars - against the current` : `+${pay} dollars - next barge is up`);
    } else if (d > 26 && Math.abs(b.vx) > 1.8) {
      // Current carried it too far past the gap: 10 s penalty.
      this.lockout = 10;
      this.game.hud.toast('CURRENT PUSH', 'The tide shoved it away - 10 seconds lost');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.tideAcc += dt;
    if (this.tideAcc >= 1) { this.tideAcc = 0; this.updateTide(); }
    if (this.running) {
      this.timeLeft -= d;
      this.lockout = Math.max(0, this.lockout - d);
      if (this.timeLeft <= 0) {
        this.game.hud.toast('TIME UP', `Docked ${this.dockedCount} of 4`);
        this.stop(false);
      } else {
        this.stepBarge(d);
        this.layoutBarges();
        this.acc += dt;
        if (this.acc >= 1) { this.acc = 0; this.driftCheckT += 1; this.dockCheck(); }
        this.setHud(`Barge Ballet ${this.dockedCount}/4 - ${Math.ceil(this.timeLeft)}s - ${this.tideName}${this.againstCurrent ? ' DOUBLE' : ''}${this.lockout > 0 ? ` - wait ${Math.ceil(this.lockout)}s` : ''}`);
        this.blip.x = this.activeBarge()?.x ?? CX; this.blip.z = this.activeBarge()?.z ?? CZ;
        this.game.frameBlips.push(this.blip);
      }
    } else {
      // At rest the live group (tug, barges, towline) is hidden: only the BARGE sign and ring show.
      this.setHud('');
      // Shore blip: colour carries the tide (ebb orange, flood cyan, slack gold).
      this.blip.x = CX - 12; this.blip.z = CZ;
      this.game.frameBlips.push(this.blip);
    }

    // One offer: start at the stall, nudge at the active barge's bow.
    const p = this.game.player.position;
    if (!this.game.dead) {
      if (!this.running && this.open() && Math.hypot(p.x - (CX - 12), p.z - CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'barge-ballet', x: CX - 12, y: this.gy + 1, z: CZ, r: 7, priority: 3,
          label: 'Start the Barge Ballet', vehicleOk: true, act: () => this.start(),
        });
      } else if (this.running && this.lockout <= 0) {
        const b = this.activeBarge();
        if (b && Math.hypot(p.x - b.x, p.z - b.z) < 9) {
          (this.game as any).interact?.offer({
            id: 'barge-ballet', x: b.x, y: this.wy + 1, z: b.z, r: 9, priority: 4,
            label: this.againstCurrent ? 'Nudge - against the current, double pay' : 'Nudge the barge', vehicleOk: true, act: () => this.nudge(b),
          });
        }
      }
    }
    this.dockRing.setColor(this.running ? 0x3cdc5a : 0xffd23f);
  }

  busy() { return this.running; }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      docked: this.dockedCount,
      lockout: this.lockout,
      timeLeft: Math.round(this.timeLeft),
      barges: this.barges.length,
      tide: this.tideName,
      currentX: +this.currentX.toFixed(2),
      currentZ: +this.currentZ.toFixed(2),
      againstCurrent: this.againstCurrent,
      doubles: this.doubleCount,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.batch?.handles.forEach((h) => h.remove());
    this.frontRing?.remove();
    this.rope?.remove(); this.dockRing?.remove(); this.buoyL?.remove(); this.buoyR?.remove(); this.dockedRing?.remove(); this.currentArrow?.remove();
    delete (this.game as any).bargeBallet;
  }
}
