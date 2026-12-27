/**
 * S1820 - Mirror Cop: he drives your last three seconds.
 * The cop replays your exact steering and throttle from 3 s ago into a real
 * police car (same physics), so a feint only pays off when the ghost arrives.
 * Pass 5 checkpoints with the mirror over 20 m behind to bank PAY.gig.
 * If the mirror touches you: -10 s and +15 heat. Hours 13:00-19:00.
 * Perf: 2 cars, 1 cone batch, 1 blip, 360-sample input ring buffer,
 * camera > 300 m returns early.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 164, CZ = -164;          // road crossing: x=164 and z=-164 roads
const START = { x: CX, z: CZ };     // drive east along z=-164
const ROAD_Z = -164;
const FAR_M = 300;
const RUN_S = 120, PENALTY_S = 10, DELAY = 3, GAP_M = 20, CATCH_M = 5.5;
const BUF_N = 360;                  // ~6 s at 60 fps; delay needs 3 s
const CPS: { x: number; z: number }[] = [
  { x: 204, z: ROAD_Z }, { x: 244, z: ROAD_Z }, { x: 284, z: ROAD_Z },
  { x: 324, z: ROAD_Z }, { x: 364, z: ROAD_Z },
];
const CP_R = 9;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

interface Sample { t: number; throttle: number; steer: number; handbrake: boolean; x: number; z: number; yaw: number; }

export class MirrorCopChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private startRing: InstHandle | null = null;
  private cpRings: InstHandle[] = [];
  private mirrorRing: InstHandle | null = null;
  private coneBatch: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#ff4455', size: 9 };
  private phase: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private cpIdx = 0;
  private gap = 999;
  private catchCd = 0;
  private mirrorWait = 0;           // handbrake countdown after (re)spawn
  private samples: Sample[] = [];
  private head = 0;
  private filled = 0;
  private mirror: Vehicle | null = null;
  private loanCar: Vehicle | null = null;
  private displayCar: Vehicle | null = null;
  private ghost: THREE.Group | null = null; // fallback when spawnVehicle is absent
  private ghostMat: THREE.Material | null = null;
  private ghostGeos: THREE.BufferGeometry[] = [];
  private visible = false;
  private disposed = false;
  private onDied = () => { if (!this.disposed && this.phase === 'active') this.endRun(false, 'You went down on the street'); };

  constructor(private game: Game) {
    (game as any).mirrorCopChase = this;
    this.group.name = 'mirror-cop-chase';
    this.game.gfx.scene.add(this.group);
    // Dressing on the sidewalk 11 m off the road centre (z = -164 +/- 11).
    props.add(this.group, 'gantrywide', { x: CX, z: ROAD_Z, rotY: Math.PI / 2, text: 'MIRROR COP', color: 0xff4455 });
    props.add(this.group, 'neon', { x: CX + 3, y: 4.2, z: ROAD_Z + 11, rotY: Math.PI, text: 'MIRROR', color: 0xff4455 });
    props.add(this.group, 'cones', { x: CX - 9, z: ROAD_Z + 11, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: CX + 8, z: ROAD_Z + 11 });
    props.add(this.group, 'crates', { x: CX + 12, z: ROAD_Z + 11.5, rotY: 0.4 });
    props.add(this.group, 'barrier', { x: CX - 12, z: ROAD_Z + 11, rotY: Math.PI / 2, color: 0xff4455 });
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 3, color: 0xff4455, owner: this.group });
    for (let i = 0; i < CPS.length; i++) {
      const h = inst.add('ring', { x: CPS[i].x, y: 0.07, z: CPS[i].z, scale: CP_R, color: 0x8a93a0, owner: this.group });
      h.setVisible(false);
      this.cpRings.push(h);
    }
    this.mirrorRing = inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 3.2, color: 0xff4455, owner: this.group });
    this.mirrorRing.setVisible(false);
    // One cone batch: a slalom line at each checkpoint, flanking the road.
    this.coneBatch = inst.batch(prop('coneUnit'), CPS.length * 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45), color: 0xff7722 });
    this.coneBatch.visible = false;
    let k = 0;
    for (const cp of CPS) for (const dz of [-7.5, 7.5]) for (const dx of [-4, 0, 4]) {
      _m.makeTranslation(cp.x + dx, 0, cp.z + dz);
      this.coneBatch.setMatrixAt(k++, _m);
    }
    this.coneBatch.instanceMatrix.needsUpdate = true;
    try {
      if (typeof (game as any).spawnVehicle === 'function') {
        const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
        this.displayCar = (game as any).spawnVehicle(kind, new THREE.Vector3(CX - 20, 0.9, ROAD_Z + 7.75), Math.PI / 2, 0x2233ff);
        if (this.displayCar) { this.displayCar.input.handbrake = true; this.displayCar.driver = 'ai'; }
      }
    } catch { this.displayCar = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffb3ba;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'mirror', name: 'MIRROR', glyph: 'M', bg: '#4a1220',
        rows: () => [
          { t: 'Mirror Cop', s: this.phase === 'active' ? `CP ${this.cpIdx}/5 - ${Math.max(0, Math.ceil(this.timeLeft))}s - gap ${Math.round(this.gap)}m` : this.openHours() ? '13:00-19:00 - he replays you, 3 s late' : 'Closed - 13:00-19:00', c: '#ff8899' },
          { t: 'Start the chase', s: `${PAY.gig} dollars for 5 clean checkpoints`, act: () => this.startRun() },
        ],
      });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 13 && h < 19; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private buildGhost() {
    if (this.ghost) return;
    const mat = mats.uniqueBasic({ color: 0xff4455, transparent: true, opacity: 0.55, depthWrite: false });
    this.ghostMat = mat;
    const g = new THREE.Group(); g.name = 'mirror-ghost';
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2);
    const cabin = new THREE.BoxGeometry(1.5, 0.5, 2.1);
    const wheel = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 10).rotateZ(Math.PI / 2);
    const bar = new THREE.BoxGeometry(1.1, 0.14, 0.4);
    this.ghostGeos.push(body, cabin, wheel, bar);
    const b = new THREE.Mesh(body, mat); b.position.y = 0.55; g.add(b);
    const c = new THREE.Mesh(cabin, mat); c.position.set(0, 1.05, -0.2); g.add(c);
    const lb = new THREE.Mesh(bar, mat); lb.position.set(0, 1.38, -0.2); g.add(lb);
    for (const [wx, wz] of [[-0.95, 1.35], [0.95, 1.35], [-0.95, -1.35], [0.95, -1.35]] as const) {
      const w = new THREE.Mesh(wheel, mat); w.position.set(wx, 0.36, wz); g.add(w);
    }
    g.visible = false;
    this.ghost = g;
    this.group.add(g);
  }

  /** Spawn (or reset) the mirror behind the player's car, facing the same way. */
  private placeMirror() {
    const pv = this.game.player.vehicle;
    let x = START.x, z = START.z, yaw = Math.PI / 2;
    if (pv && !pv.destroyed) {
      const p = pv.position;
      try { yaw = pv.yaw; } catch { /* keep east */ }
      x = p.x - Math.sin(yaw) * 13; z = p.z - Math.cos(yaw) * 13;
    }
    if (typeof (this.game as any).spawnVehicle === 'function') {
      try {
        const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
        const v: Vehicle = (this.game as any).spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, 0x2233ff);
        v.driver = 'ai';
        v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
        this.mirror = v;
        return;
      } catch { /* fall through to ghost */ }
    }
    this.buildGhost();
    if (this.ghost) { this.ghost.position.set(x, 0.9, z); this.ghost.rotation.y = yaw; this.ghost.visible = true; }
  }

  private dropMirror() {
    if (this.mirror && !this.mirror.destroyed && this.game.player.vehicle !== this.mirror) {
      try { this.game.removeVehicle(this.mirror); } catch { /* already gone */ }
    }
    this.mirror = null;
    if (this.ghost) this.ghost.visible = false;
    this.mirrorRing?.setVisible(false);
  }

  private startRun() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead) return;
    if (!this.game.player.vehicle) {
      try {
        if (typeof (this.game as any).spawnVehicle === 'function') {
          const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
          this.loanCar = (this.game as any).spawnVehicle(kind, new THREE.Vector3(START.x, 0.9, START.z), Math.PI / 2, 0xff4455);
          if (this.loanCar) { this.loanCar.input.handbrake = true; this.loanCar.driver = 'ai'; }
          this.game.hud.toast('LOAN CAR', 'Grab the red car on the start line, then drive');
        }
      } catch { this.loanCar = null; }
    }
    this.phase = 'active';
    this.timeLeft = RUN_S;
    this.cpIdx = 0;
    this.gap = 999;
    this.catchCd = 0;
    this.samples.length = 0; this.head = 0; this.filled = 0;
    this.dropMirror();
    this.placeMirror();
    this.mirrorWait = 0.5;
    if (this.coneBatch) this.coneBatch.visible = true;
    this.refreshCps();
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-cop-chase', text: 'Out-feint the mirror cop: 5 checkpoints, 20 m gap' });
    this.game.hud.toast('MIRROR COP', 'He replays your last 3 seconds - feint early');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) });
  }

  private refreshCps() {
    for (let i = 0; i < this.cpRings.length; i++) {
      const h = this.cpRings[i];
      if (this.phase !== 'active' || i < this.cpIdx) h.setVisible(false);
      else { h.set(CPS[i].x, 0.07, CPS[i].z, CP_R); h.setColor(i === this.cpIdx ? 0xff4455 : 0x8a93a0); h.setVisible(true); }
    }
  }

  private recordSample() {
    const v = this.game.player.vehicle;
    let throttle = 0, steer = 0, hb = true, x = 0, z = 0, yaw = this.game.player.facing;
    if (v && !v.destroyed) {
      throttle = v.input.throttle; steer = v.input.steer; hb = v.input.handbrake;
      const p = v.position; x = p.x; z = p.z;
      try { yaw = v.yaw; } catch { /* facing ok */ }
    } else {
      const p = this.game.player.position; x = p.x; z = p.z;
    }
    this.samples[this.head] = { t: this.game.time, throttle, steer, handbrake: hb, x, z, yaw };
    this.head = (this.head + 1) % BUF_N;
    if (this.filled < BUF_N) this.filled++;
  }

  /** Sample from DELAY seconds ago, or null while the buffer warms up. */
  private delayedSample(): Sample | null {
    if (this.filled < 20) return null;
    const want = this.game.time - DELAY;
    for (let back = 1; back <= this.filled; back++) {
      const s = this.samples[(this.head - back + BUF_N * 2) % BUF_N];
      if (!s) return null;
      if (s.t <= want) return s;
    }
    return this.samples[(this.head - this.filled + BUF_N * 2) % BUF_N] ?? null;
  }

  /** Feed the delayed input into the real police car; ghost follows positions when there is no car. */
  private driveMirror(d: number) {
    const s = this.delayedSample();
    if (this.mirror && !this.mirror.destroyed) {
      if (this.mirrorWait > 0) this.mirrorWait -= d;
      if (!s || this.mirrorWait > 0) {
        this.mirror.input.throttle = 0; this.mirror.input.steer = 0; this.mirror.input.handbrake = true;
      } else {
        this.mirror.input.throttle = s.throttle;
        this.mirror.input.steer = s.steer;
        this.mirror.input.handbrake = s.handbrake;
      }
      const p = this.mirror.position;
      this.mirrorRing?.set(p.x, 0.07, p.z, 3.2);
      this.mirrorRing?.setVisible(true);
      return;
    }
    if (this.ghost && s) {
      this.ghost.position.set(s.x, 0.9, s.z);
      this.ghost.rotation.y = s.yaw;
      this.ghost.visible = true;
      this.mirrorRing?.set(s.x, 0.07, s.z, 3.2);
      this.mirrorRing?.setVisible(true);
    }
  }

  private mirrorPos(): { x: number; z: number } | null {
    if (this.mirror && !this.mirror.destroyed) { const p = this.mirror.position; return { x: p.x, z: p.z }; }
    const s = this.delayedSample();
    return s ? { x: s.x, z: s.z } : null;
  }

  private caught() {
    this.timeLeft -= PENALTY_S;
    this.catchCd = 3;
    try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
    this.game.hud.toast('MIRROR CAUGHT YOU!', `-10 seconds, +15 heat - feint earlier next time`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position });
    this.dropMirror();
    this.placeMirror();
    this.mirrorWait = 0.5;
    this.samples.length = 0; this.head = 0; this.filled = 0;
    if (this.timeLeft <= 0) this.endRun(false, 'The mirror ran you out of time');
  }

  private endRun(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle';
    if (this.coneBatch) this.coneBatch.visible = false;
    this.refreshCps();
    this.setHud('');
    this.dropMirror();
    if (this.loanCar && !this.loanCar.destroyed && this.game.player.vehicle !== this.loanCar) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* gone */ }
    }
    this.loanCar = null;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror cop out-feinted' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-cop-chase' });
      this.game.hud.toast('MIRROR BEATEN', `+${PAY.gig} dollars - you drove the road he would be on`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-cop-chase' });
      this.game.hud.toast('MIRROR COP OVER', why || 'Out of time - the ghost was quicker');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= FAR_M;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.openHours();
    const p = this.game.player.position;
    this.startRing?.setVisible(this.phase === 'idle' && open && camDist < 90);
    if (this.phase === 'idle') {
      if (open && !this.game.dead && Math.hypot(p.x - START.x, p.z - START.z) < 6) {
        (this.game as any).interact?.offer({
          id: 'mirror-cop-start', x: START.x, y: 1, z: START.z, r: 6, priority: 5, vehicleOk: true,
          label: `Start Mirror Cop - 5 checkpoints, ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(camDist < 90 ? (open ? 'MIRROR COP - 13:00-19:00, he replays you 3s late' : 'MIRROR COP - closed until 13:00') : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.catchCd > 0) this.catchCd -= d;
    this.recordSample();
    this.driveMirror(d);
    const pv = this.game.player.vehicle;
    let px = p.x, pz = p.z;
    if (pv && !pv.destroyed) { const pp = pv.position; px = pp.x; pz = pp.z; }
    const mp = this.mirrorPos();
    this.gap = mp ? Math.hypot(px - mp.x, pz - mp.z) : 999;
    if (this.catchCd <= 0 && mp && this.gap < CATCH_M) { this.caught(); if (this.phase !== 'active') return; }
    const cp = CPS[this.cpIdx];
    if (cp) {
      this.blip.x = cp.x; this.blip.z = cp.z;
      this.game.frameBlips.push(this.blip);
      if ((px - cp.x) ** 2 + (pz - cp.z) ** 2 < CP_R * CP_R) {
        if (this.gap > GAP_M) {
          this.game.hud.toast(`CHECKPOINT ${this.cpIdx + 1}/5!`, `Gap ${Math.round(this.gap)} m - mirror left behind`);
          this.cpIdx++;
          if (this.cpIdx >= CPS.length) { this.endRun(true); return; }
          this.refreshCps();
        } else {
          this.game.hud.toast('TOO CLOSE!', `Gap ${Math.round(this.gap)} m - need 20 m: feint, then pass it`);
        }
      }
      const live = this.delayedSample() !== null;
      this.setHud(`MIRROR ${this.cpIdx}/5  ${Math.ceil(this.timeLeft)}s  GAP ${Math.round(this.gap)}m  ${live ? 'GHOST LIVE' : 'GHOST WARMING UP'}`);
    } else this.setHud('');
  }

  busy(): boolean { return this.phase === 'active'; }

  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, cp: this.cpIdx, gap: Math.round(this.gap), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), samples: this.filled, mirror: !!this.mirror, ghost: !!this.ghost };
  }

  stop() { if (this.phase === 'active') this.endRun(false, 'Chase stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  dispose() {
    this.disposed = true;
    if (this.phase === 'active') this.phase = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.startRing?.remove(); this.startRing = null;
    for (const h of this.cpRings) h.remove();
    this.cpRings.length = 0;
    this.mirrorRing?.remove(); this.mirrorRing = null;
    this.coneBatch?.dispose(); this.coneBatch = null;
    this.dropMirror();
    for (const c of [this.loanCar, this.displayCar]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.loanCar = null; this.displayCar = null;
    if (this.ghost) this.group.remove(this.ghost);
    this.ghost = null;
    for (const g of this.ghostGeos) g.dispose();
    this.ghostGeos.length = 0;
    this.ghostMat?.dispose(); this.ghostMat = null;
    this.samples.length = 0;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).mirrorCopChase;
  }
}
