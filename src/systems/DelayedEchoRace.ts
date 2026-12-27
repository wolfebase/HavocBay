/**
 * S1804 - Delayed Echo Race. Race your own five seconds ago: a translucent
 * twin replays your exact recorded positions from 5 s back (300-sample ring
 * buffer), so you drive against a perfect copy of yourself and must predict
 * where you will be, not where you are. One vehicleOk offer at the sidewalk
 * (31, 503, 11 m off the z=492 road, 20 m east along the sidewalk) starts a 4-minute run over 5 blipped
 * checkpoints along the road. Beating your twin to a checkpoint pays
 * PAY.job; all 5 bank PAY.gig. Your twin getting there first costs 10 s.
 * Hours 14:00-20:00. Perf: 2 cars, 1 cone batch, 1 blip, camera > 300 m
 * returns early.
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

const CX = 31, CZ = 492;
const START = { x: 31, z: 503 };
const ROAD_Z = 492;
const FAR_M = 300;
const RUN_S = 240, PENALTY_S = 10, ECHO_DELAY = 5;
const CPS: { x: number; z: number }[] = [
  { x: 73, z: ROAD_Z }, { x: 135, z: ROAD_Z }, { x: 197, z: ROAD_Z }, { x: 259, z: ROAD_Z }, { x: 321, z: ROAD_Z },
];
const CP_R = 9;
const BUF_N = 300;
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

interface Sample { t: number; x: number; y: number; z: number; yaw: number; }

export class DelayedEchoRace implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private startRing: InstHandle | null = null;
  private cpRings: InstHandle[] = [];
  private coneBatch: InstBatch | null = null;
  private echoRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START.x, z: START.z, color: '#35e0ff', size: 9 };
  private phase: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private cpIdx = 0;
  private echoPenalised: boolean[] = [false, false, false, false, false];
  private samples: Sample[] = [];
  private head = 0; // next write slot
  private filled = 0;
  private echoCar: Vehicle | null = null;
  private loanCar: Vehicle | null = null;
  private displayCar: Vehicle | null = null;
  private echoMesh: THREE.Group | null = null; // fallback translucent car (no spawnVehicle)
  private echoMat: THREE.Material | null = null;
  private echoGeos: THREE.BufferGeometry[] = [];
  private visible = false;
  private disposed = false;
  private onDied = () => { if (!this.disposed && this.phase === 'active') this.endRun(false, 'You went down on the street'); };

  constructor(private game: Game) {
    (game as any).delayedEchoRace = this;
    this.group.name = 'delayed-echo-race';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'gantrywide', { x: CX, z: ROAD_Z, rotY: Math.PI / 2, text: 'ECHO RACE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: START.x, y: 4.2, z: START.z, rotY: -Math.PI / 2, text: 'ECHO', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: CX - 8, z: START.z + 6, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: START.x, z: START.z + 14 });
    props.add(this.group, 'floodlight', { x: START.x - 10, z: START.z + 11, rotY: Math.PI / 4 });
    props.add(this.group, 'crates', { x: START.x + 9, z: START.z + 8, rotY: 0.4 });
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 2.6, color: 0x35e0ff, owner: this.group });
    for (let i = 0; i < CPS.length; i++) {
      const h = inst.add('ring', { x: CPS[i].x, y: 0.07, z: CPS[i].z, scale: CP_R, color: i === 0 ? 0x35e0ff : 0x8a93a0, owner: this.group });
      h.setVisible(false);
      this.cpRings.push(h);
    }
    this.echoRing = inst.add('ring', { x: CX, y: 0.07, z: ROAD_Z, scale: 3, color: 0xff55ff, owner: this.group });
    this.echoRing.setVisible(false);
    // One cone batch: 4 cones flanking each checkpoint, on the road edges.
    this.coneBatch = inst.batch(prop('coneUnit'), CPS.length * 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.9, 0.45), color: 0xff7722 });
    this.coneBatch.visible = false;
    const m = new THREE.Matrix4();
    let k = 0;
    for (const cp of CPS) for (const dz of [-7.5, 7.5]) for (const dx of [-3, 3]) {
      m.makeTranslation(cp.x + dx, 0, cp.z + dz);
      this.coneBatch.setMatrixAt(k++, m);
    }
    this.coneBatch.instanceMatrix.needsUpdate = true;
    // A real car parked by the start so the place reads even when idle.
    try {
      if (typeof (game as any).spawnVehicle === 'function') {
        const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
        this.displayCar = (game as any).spawnVehicle(kind, new THREE.Vector3(CX - 6, 0.9, ROAD_Z + 7.75), Math.PI / 2, 0x35e0ff); // kerb bay, clear of the lanes
        this.displayCar?.input && (this.displayCar.input.handbrake = true);
      }
    } catch { this.displayCar = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'echo', name: 'ECHO', glyph: 'E', bg: '#123a4a',
        rows: () => [
          { t: 'Delayed Echo Race', s: this.phase === 'active' ? `Checkpoint ${this.cpIdx + 1} of 5 - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : this.openHours() ? '14:00-20:00 - beat your echo' : 'Closed - 14:00-20:00', c: '#35e0ff' },
          { t: 'Start the race', s: `${PAY.job} per checkpoint, ${PAY.gig} for all 5`, act: () => this.startRun() },
        ],
      });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 14 && h < 20; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private buildFallbackEcho() {
    if (this.echoMesh) return;
    const mat = mats.uniqueBasic({ color: 0xff55ff, transparent: true, opacity: 0.55, depthWrite: false });
    this.echoMat = mat;
    const g = new THREE.Group(); g.name = 'echo-car';
    const body = new THREE.BoxGeometry(1.8, 0.55, 4.2);
    const cabin = new THREE.BoxGeometry(1.5, 0.5, 2.1);
    const wheel = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 10).rotateZ(Math.PI / 2);
    this.echoGeos.push(body, cabin, wheel);
    const b = new THREE.Mesh(body, mat); b.position.y = 0.55; g.add(b);
    const c = new THREE.Mesh(cabin, mat); c.position.set(0, 1.05, -0.2); g.add(c);
    for (const [wx, wz] of [[-0.95, 1.35], [0.95, 1.35], [-0.95, -1.35], [0.95, -1.35]] as const) {
      const w = new THREE.Mesh(wheel, mat); w.position.set(wx, 0.36, wz); g.add(w);
    }
    g.visible = false;
    this.echoMesh = g;
    this.group.add(g);
  }

  private spawnEchoCar() {
    if (this.echoCar || this.echoMesh) return;
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') { this.buildFallbackEcho(); return; }
      const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const v: Vehicle = (this.game as any).spawnVehicle(kind, new THREE.Vector3(CX, 0.9, ROAD_Z), Math.PI / 2, 0xff55ff);
      v.input.handbrake = true;
      this.echoCar = v;
    } catch { this.buildFallbackEcho(); }
  }

  private startRun() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead) return;
    if (!this.game.player.vehicle) {
      try {
        if (typeof (this.game as any).spawnVehicle === 'function') {
          const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
          this.loanCar = (this.game as any).spawnVehicle(kind, new THREE.Vector3(CX, 0.9, ROAD_Z), Math.PI / 2, 0x35e0ff);
          this.loanCar?.input && (this.loanCar.input.handbrake = true);
          this.game.hud.toast('LOAN CAR', 'Grab the cyan car on the start line, then drive');
        }
      } catch { this.loanCar = null; }
    }
    this.phase = 'active';
    this.timeLeft = RUN_S;
    this.cpIdx = 0;
    this.echoPenalised = [false, false, false, false, false];
    this.samples.length = 0; this.head = 0; this.filled = 0;
    this.spawnEchoCar();
    if (this.coneBatch) this.coneBatch.visible = true;
    this.refreshCps();
    this.game.bus.emit('mission', { kind: 'start', id: 'delayed-echo-race', text: 'Beat your echo to 5 checkpoints' });
    this.game.hud.toast('ECHO RACE', 'Your twin replays you 5 seconds late - drive ahead of it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) });
  }

  private refreshCps() {
    for (let i = 0; i < this.cpRings.length; i++) {
      const h = this.cpRings[i];
      if (this.phase !== 'active' || i < this.cpIdx) h.setVisible(false);
      else { h.set(CPS[i].x, 0.07, CPS[i].z, CP_R); h.setColor(i === this.cpIdx ? 0x35e0ff : 0x8a93a0); h.setVisible(true); }
    }
  }

  private recordSample() {
    const v = this.game.player.vehicle;
    let x: number, y: number, z: number, yaw: number;
    if (v && !v.destroyed) {
      const p = v.position; x = p.x; y = p.y; z = p.z;
      try { yaw = v.yaw; } catch { yaw = this.game.player.facing; }
    } else {
      const p = this.game.player.position; x = p.x; y = p.y; z = p.z; yaw = this.game.player.facing;
    }
    this.samples[this.head] = { t: this.game.time, x, y, z, yaw };
    this.head = (this.head + 1) % BUF_N;
    if (this.filled < BUF_N) this.filled++;
  }

  /** Oldest sample at least ECHO_DELAY seconds old, or null while warming up. */
  private echoSample(): Sample | null {
    if (this.filled < 30) return null;
    const want = this.game.time - ECHO_DELAY;
    for (let back = 1; back <= this.filled; back++) {
      const s = this.samples[(this.head - back + BUF_N * 2) % BUF_N];
      if (!s) return null;
      if (s.t <= want) return s;
    }
    return this.samples[(this.head - this.filled + BUF_N * 2) % BUF_N] ?? null;
  }

  private showEcho(s: Sample) {
    this.echoRing?.set(s.x, 0.07, s.z, 3);
    this.echoRing?.setVisible(true);
    _q.setFromAxisAngle(_up, s.yaw);
    if (this.echoCar && !this.echoCar.destroyed) {
      try {
        this.echoCar.body.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
        this.echoCar.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
        this.echoCar.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.echoCar.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.echoCar.input.throttle = 0; this.echoCar.input.steer = 0; this.echoCar.input.handbrake = true;
        this.echoCar.mesh.position.set(s.x, s.y, s.z);
        this.echoCar.mesh.quaternion.copy(_q);
      } catch { /* body gone: hide the twin rather than crash the frame */ this.echoCar = null; this.buildFallbackEcho(); }
      return;
    }
    if (this.echoMesh) {
      this.echoMesh.position.set(s.x, s.y, s.z);
      this.echoMesh.rotation.y = s.yaw;
      this.echoMesh.visible = true;
    }
  }

  private hideEcho() {
    this.echoRing?.setVisible(false);
    if (this.echoMesh) this.echoMesh.visible = false;
  }

  private reachCp(i: number, byEcho: boolean) {
    const cp = CPS[i];
    if (byEcho) {
      if (this.echoPenalised[i]) return;
      this.echoPenalised[i] = true;
      this.timeLeft -= PENALTY_S;
      this.game.hud.toast(`ECHO GOT CP ${i + 1} FIRST!`, '-10 seconds - drive ahead of your twin');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(cp.x, 1, cp.z) });
      if (this.timeLeft <= 0) this.endRun(false, 'Your echo beat you out of time');
      return;
    }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'echo checkpoint beaten' });
    this.game.hud.toast(`CP ${i + 1} BEATEN!`, `+${PAY.job} dollars - ahead of your echo`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(cp.x, 1, cp.z) });
    this.cpIdx++;
    if (this.cpIdx >= CPS.length) { this.endRun(true); return; }
    this.refreshCps();
  }

  private endRun(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle';
    if (this.coneBatch) this.coneBatch.visible = false;
    this.refreshCps();
    this.hideEcho();
    this.setHud('');
    if (this.echoCar && !this.echoCar.destroyed && this.game.player.vehicle !== this.echoCar) {
      try { this.game.removeVehicle(this.echoCar); } catch { /* already gone */ }
      this.echoCar = null;
    }
    if (this.loanCar && !this.loanCar.destroyed && this.game.player.vehicle !== this.loanCar) {
      try { this.game.removeVehicle(this.loanCar); } catch { /* already gone */ }
      this.loanCar = null;
    }
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'delayed echo race banked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'delayed-echo-race' });
      this.game.hud.toast('ECHO BANKED', `+${PAY.gig} dollars - you out-drove yourself`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'delayed-echo-race' });
      this.game.hud.toast('ECHO RACE OVER', why || 'Out of time - your echo was quicker');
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
          id: 'echo-race-start', x: START.x, y: 1, z: START.z, r: 6, priority: 5, vehicleOk: true,
          label: `Start Echo Race - 5 checkpoints, ${PAY.gig} dollars`,
          act: () => this.startRun(),
        });
      }
      this.setHud(camDist < 90 ? (open ? 'DELAYED ECHO RACE - 14:00-20:00, beat yourself by 5s' : 'DELAYED ECHO RACE - closed until 14:00') : '');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    this.recordSample();
    const cp = CPS[this.cpIdx];
    if (cp) {
      this.blip.x = cp.x; this.blip.z = cp.z;
      this.game.frameBlips.push(this.blip);
      const pv = this.game.player.vehicle;
      let px = p.x, pz = p.z;
      if (pv && !pv.destroyed) { px = pv.position.x; pz = pv.position.z; }
      if ((px - cp.x) ** 2 + (pz - cp.z) ** 2 < CP_R * CP_R) { this.reachCp(this.cpIdx, false); return; }
      const es = this.echoSample();
      if (es) {
        this.showEcho(es);
        if ((es.x - cp.x) ** 2 + (es.z - cp.z) ** 2 < CP_R * CP_R) this.reachCp(this.cpIdx, true);
        if (this.phase !== 'active') return;
      } else this.hideEcho();
      const es2 = this.echoSample();
      this.setHud(`ECHO ${this.cpIdx}/5  ${Math.ceil(this.timeLeft)}s  CP ${this.cpIdx + 1} AT ${cp.x},${cp.z} - ${es2 ? 'ECHO LIVE' : 'ECHO WARMING UP'}`);
    } else this.setHud('');
  }

  busy(): boolean { return this.phase === 'active'; }

  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, cp: this.cpIdx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), echo: !!this.echoSample(), samples: this.filled, echoCar: !!this.echoCar };
  }

  stop() { if (this.phase === 'active') this.endRun(false, 'Race stopped'); }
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
    this.echoRing?.remove(); this.echoRing = null;
    this.coneBatch?.dispose(); this.coneBatch = null;
    for (const c of [this.echoCar, this.loanCar, this.displayCar]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    }
    this.echoCar = null; this.loanCar = null; this.displayCar = null;
    if (this.echoMesh) this.group.remove(this.echoMesh);
    this.echoMesh = null;
    for (const g of this.echoGeos) g.dispose();
    this.echoGeos.length = 0;
    this.echoMat?.dispose(); this.echoMat = null;
    this.samples.length = 0;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).delayedEchoRace;
  }
}
