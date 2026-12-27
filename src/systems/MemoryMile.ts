import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 82, CZ = 164;
const NEAR = 300;
const DEMO_TIME = 12;
const RUN_TIME = 240;
const TURN_R = 13;
const _m = new THREE.Matrix4();

// Grid route: every leg runs down a city road (x or z a multiple of 82).
// W[1..5] are the five turns; W[6] is the finish. Headings alternate
// +z, +x, -z, -x, +z, +x so the whole route must be remembered, not followed.
const W: readonly (readonly [number, number])[] = [
  [82, 164], [82, 246], [164, 246], [164, 82], [82, 82], [82, 164], [164, 164],
];
const _segLen: number[] = [];
const _cum: number[] = [0];
for (let i = 0; i < W.length - 1; i++) {
  const dx = W[i + 1][0] - W[i][0], dz = W[i + 1][1] - W[i][1];
  _segLen.push(Math.hypot(dx, dz));
  _cum.push(_cum[i]! + _segLen[i]!);
}
const ROUTE_LEN = _cum[_cum.length - 1]!;

export class MemoryMile implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arches: THREE.Object3D[] = [];
  private disposed = false;
  private phase: 'idle' | 'demo' | 'run' = 'idle';
  private phaseT = 0;
  private runAge = 0;
  private turn = 0;
  private hit = 0;
  private missed = 0;
  private wasNear = false;
  private acc = 0;
  private ghost: Vehicle | null = null;
  private car: Vehicle | null = null;
  private ghostS = 0;
  private ghostYaw = 0;
  private rings: InstHandle[] = [];
  private cones: InstBatch | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).memoryMile = this;
    this.group.name = 'memory-mile';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    for (const w of W.slice(1, -1)) {
      this.rings.push(inst.add('ring', { x: w[0], y: 0.06, z: w[1], scale: 6, color: 0xffd23f, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const startArch = props.add(this.group, 'gantry', { x: CX, z: CZ + 4, text: 'MEMORY MILE', color: 0xffd23f });
    startArch.userData.noBatch = true; startArch.visible = false; this.arches.push(startArch);
    const finishArch = props.add(this.group, 'gantry', { x: 164, z: CZ, rotY: Math.PI / 2, text: 'FINISH', color: 0x3cdc5a });
    finishArch.userData.noBatch = true; finishArch.visible = false; this.arches.push(finishArch);
    props.add(this.group, 'neon', { x: CX + 11, y: 4.2, z: CZ + 6, rotY: -Math.PI / 2, text: 'MEMORY MILE', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX - 11, y: 4.2, z: CZ - 6, rotY: Math.PI / 2, text: '5 TURNS', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: CX - 11, z: CZ + 12, rotY: Math.PI / 2, text: 'WATCH ONCE', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 11, z: CZ - 12, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 14 });
    props.add(this.group, 'floodlight', { x: CX + 11, z: CZ + 18, rotY: -Math.PI / 2 });
    // One cone batch (R3). Start corners sit 12.5 m off both road centres. Turn cones sit
    // only on the south pavement: z 93.5 for the z = 82 street and z 257.5 for z = 246
    // (11.5 m from the centre line, 12.5 m off the crossing road), so no cone is in a lane.
    const spots: [number, number][] = [[CX - 12.5, CZ - 12.5], [CX + 12.5, CZ - 12.5], [CX - 12.5, CZ + 12.5], [CX + 12.5, CZ + 12.5]];
    for (let i = 1; i < W.length - 1; i++) {
      const w = W[i]!;
      if (w[1] === 164) continue; // start/finish corner: already covered above
      const pz = w[1] === 82 ? 93.5 : 257.5;
      spots.push([w[0] - 12.5, pz], [w[0] + 12.5, pz]);
    }
    this.cones = inst.batch(prop('coneUnit'), spots.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 1, 0.35), color: 0xf0621c });
    for (let i = 0; i < spots.length; i++) {
      _m.makeTranslation(spots[i]![0], 0, spots[i]![1]);
      this.cones.setMatrixAt(i, _m);
    }
    this.cones.visible = true;
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 19; }

  private syncArches() { const on = this.phase !== 'idle'; for (const a of this.arches) a.visible = on; }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    if (typeof spawn !== 'function') return null;
    try { return spawn.call(this.game, kind, new THREE.Vector3(x, 0.9, z), yaw, color); } catch { return null; }
  }

  private clearCar(v: Vehicle | null): Vehicle | null {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.removeVehicle(v); } catch { /* gone */ }
    }
    return null;
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.phase !== 'idle' || this.disposed || this.game.dead) return;
    if (!force && !this.openHours()) {
      this.game.hud.toast('MEMORY MILE CLOSED', 'The ghost runs 12:00 to 19:00');
      return;
    }
    if (!this.game.player.vehicle) {
      this.car = this.spawnCar('sports', CX, CZ - 8, 0, 0x35e0ff);
      if (this.car) this.game.hud.toast('MEMORY MILE', 'Get in the cyan car - watch the ghost once');
    }
    this.ghost = this.spawnCar('sports', W[0]![0], W[0]![1], 0, 0xff2f9e);
    if (!this.ghost) { this.car = this.clearCar(this.car); return; }
    this.ghost.input.throttle = 0; this.ghost.input.steer = 0; this.ghost.input.handbrake = true;
    this.phase = 'demo'; this.phaseT = DEMO_TIME; this.runAge = 0;
    this.syncArches();
    this.turn = 0; this.hit = 0; this.missed = 0; this.wasNear = false; this.acc = 0;
    this.ghostS = 0; this.ghostYaw = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'memory-mile', text: 'Watch the ghost once, then drive all 5 turns from memory' });
    this.game.hud.toast('WATCH THE GHOST', 'One lap, 12 seconds - commit the 5 turns to mind');
  }

  stop() {
    if (this.phase !== 'idle') this.game.bus.emit('mission', { kind: 'abandon', id: 'memory-mile' });
    this.phase = 'idle';
    this.syncArches();
    this.ghost = this.clearCar(this.ghost);
    this.car = this.clearCar(this.car);
    this.setHud(''); this.hideRings();
  }

  busy(): boolean { return this.phase !== 'idle'; }

  private hideRings() { for (const r of this.rings) r.setVisible(false); }

  private finish(ok: boolean) {
    const hits = this.hit;
    this.phase = 'idle';
    this.syncArches();
    this.ghost = this.clearCar(this.ghost);
    this.car = this.clearCar(this.car);
    this.setHud(''); this.hideRings();
    if (ok) {
      if (hits >= 5) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'memory mile gig' });
        this.game.hud.toast('MEMORY MILE GIG BANKED', `All 5 turns from memory +${PAY.gig} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'memory-mile' });
      } else {
        this.game.hud.toast('MEMORY MILE DONE', `${hits} of 5 turns - the gig needs all 5`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'memory-mile' });
      }
    } else {
      this.game.hud.toast('OUT OF TIME', `${hits} of 5 turns remembered`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'memory-mile' });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private pointAt(s: number, out: { x: number; z: number; yaw: number }) {
    if (s <= 0) { out.x = W[0]![0]; out.z = W[0]![1]; out.yaw = 0; return; }
    if (s >= ROUTE_LEN) { const w = W[W.length - 1]!; out.x = w[0]; out.z = w[1]; out.yaw = 0; return; }
    let i = 0;
    while (i < _segLen.length - 1 && s > _cum[i + 1]!) i++;
    const f = (s - _cum[i]!) / _segLen[i]!;
    out.x = W[i]![0] + (W[i + 1]![0] - W[i]![0]) * f;
    out.z = W[i]![1] + (W[i + 1]![1] - W[i]![1]) * f;
    out.yaw = Math.atan2(W[i + 1]![0] - W[i]![0], W[i + 1]![1] - W[i]![1]);
  }

  fixedUpdate(dt: number) {
    if (this.disposed || this.phase !== 'demo' || !this.ghost || this.ghost.destroyed) return;
    this.ghostS += dt * (ROUTE_LEN / DEMO_TIME);
    const p = { x: 0, z: 0, yaw: 0 };
    this.pointAt(Math.min(this.ghostS, ROUTE_LEN), p);
    let d = p.yaw - this.ghostYaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    this.ghostYaw += d * Math.min(1, dt * 9);
    try {
      this.ghost.body.setTranslation({ x: p.x, y: 0.9, z: p.z }, true);
      this.ghost.body.setRotation({ x: 0, y: Math.sin(this.ghostYaw / 2), z: 0, w: Math.cos(this.ghostYaw / 2) }, true);
      this.ghost.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.ghost.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      this.group.visible = false;
      if (this.lastHud) this.setHud('');
      return;
    }
    this.group.visible = true;
    const p = this.game.player.position;

    if (this.phase === 'idle') {
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        const label = this.openHours() ? `Memory Mile - watch once, drive 5 turns - ${PAY.job} dollars a turn, ${PAY.gig} for all 5` : 'Memory Mile - ghost runs 12:00 to 19:00';
        (this.game as any).interact?.offer({
          id: 'memory-mile-start', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
          label, act: () => this.startRun(false),
        });
      }
      return;
    }

    if (this.phase === 'demo') {
      this.phaseT -= dt;
      for (let i = 0; i < this.rings.length; i++) {
        this.rings[i]!.setVisible(true);
        this.rings[i]!.setColor(0xffd23f);
        this.rings[i]!.set(W[i + 1]![0], 0.06, W[i + 1]![1], 5 + Math.sin(this.game.time * 4 + i) * 0.7);
      }
      const nxt = Math.min(this.rings.length - 1, Math.floor((this.ghostS / ROUTE_LEN) * this.rings.length));
      this.blip.x = W[nxt + 1]![0]; this.blip.z = W[nxt + 1]![1]; this.blip.size = 10; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      this.setHud(`WATCH THE GHOST - ${Math.ceil(Math.max(0, this.phaseT))}s - remember all 5 turns`);
      if (this.phaseT <= 0) {
        this.phase = 'run'; this.phaseT = RUN_TIME; this.runAge = 0;
        this.ghost = this.clearCar(this.ghost);
        this.wasNear = false;
        this.game.hud.toast('NOW FROM MEMORY', 'Drive the turns - markers fade, you remember');
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'memory-mile', text: 'Ghost gone - drive from memory' });
      }
      return;
    }

    // run: 4-minute memory drive, turn checks at 1 Hz
    this.phaseT -= dt; this.runAge += dt;
    if (this.phaseT <= 0) { this.finish(false); return; }
    const t = W[this.turn + 1]!;
    const out = { x: W[this.turn + 2]![0] - t[0], z: W[this.turn + 2]![1] - t[1] };
    const olen = Math.hypot(out.x, out.z) || 1;
    // One fading blip for the current turn only; it shrinks and dies as memory fades.
    if (this.runAge < 90) {
      this.blip.x = t[0]; this.blip.z = t[1];
      this.blip.size = Math.max(4, 10 - this.runAge * 0.07);
      this.blip.color = this.runAge < 30 ? '#ffd23f' : this.runAge < 60 ? '#c9a227' : '#888888';
      this.game.frameBlips.push(this.blip);
    }
    for (let i = 0; i < this.rings.length; i++) {
      if (i < this.turn) { this.rings[i]!.setColor(0x3cdc5a); this.rings[i]!.setVisible(true); this.rings[i]!.set(W[i + 1]![0], 0.06, W[i + 1]![1], 5); }
      else if (i === this.turn) { this.rings[i]!.setVisible(this.runAge < 35); if (this.runAge < 35) this.rings[i]!.setColor(0xffd23f); }
      else this.rings[i]!.setVisible(false);
    }

    this.acc += dt;
    if (this.acc >= 1) {
      this.acc = 0;
      const dx = p.x - t[0], dz = p.z - t[1];
      const dist = Math.hypot(dx, dz);
      const veh = this.game.player.vehicle;
      const yaw = veh ? veh.yaw : (this.game.player as any).facing ?? 0;
      const dot = (Math.sin(yaw) * out.x + Math.cos(yaw) * out.z) / olen;
      if (dist < TURN_R && dot > 0.65) {
        this.turn++; this.hit++;
        this.wasNear = false;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'memory mile turn from memory' });
        this.game.hud.toast(`TURN ${this.hit} FROM MEMORY`, `+${PAY.job} dollars - ${5 - this.hit} to go`);
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'memory-mile', text: `Turn ${this.hit} of 5` });
        if (this.turn >= 5) { this.finish(true); return; }
      } else if (dist < TURN_R + 6) {
        this.wasNear = true;
      } else if (this.wasNear && dist > TURN_R + 9) {
        this.missed++; this.wasNear = false;
        this.phaseT = Math.max(0, this.phaseT - 10);
        this.game.hud.toast(`TURN ${this.turn + 1} MISSED`, 'Wrong way at the corner - minus 10 seconds');
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'memory-mile', text: `Turn ${this.turn + 1} missed` });
        this.turn++;
        if (this.turn >= 5) { this.finish(false); return; }
      }
    }
    const fade = this.runAge < 35 ? 'marker fading' : 'NO MARKER - MEMORY ONLY';
    this.setHud(`MEMORY MILE TURN ${Math.min(this.turn + 1, 5)}/5 - ${Math.ceil(this.phaseT)}s - ${this.hit} banked - ${fade}`);
  }

  debug() {
    return { active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase, turn: this.turn, hit: this.hit, missed: this.missed, timeLeft: Math.ceil(Math.max(0, this.phaseT)) };
  }

  dispose() {
    this.disposed = true; this.phase = 'idle';
    this.ghost = this.clearCar(this.ghost);
    this.car = this.clearCar(this.car);
    for (const r of this.rings) r.remove();
    this.cones?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).memoryMile;
  }
}
