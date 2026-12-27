/**
 * S971 - Checkpoint Bribe Run: pay the cop, or drive through him.
 * Night hours 18:00-02:00, home pad on the pavement at (48, -176); the 4 gates
 * stand on the z=-164 road only while a run is live. Driving up, hold to work 1.5 s to pay
 * a PAY.petty bribe at each of 4 checkpoints, or rush through in a car for
 * double (2 x PAY.petty). A rush over 18 m/s, or one made while a shadow cop
 * car is within 20 m, is spotted: +50 heat (0.5 star). Finish all 4 inside
 * 4 minutes for PAY.gig and -100 heat (one star cleared). After the second
 * checkpoint up to 2 police cars shadow the player. RoadblockRunner is probed
 * with ?. (its debug() only) - a live RoadblockRunner run blocks a start, and
 * its own barriers are left alone. One blip, merged barriers, one cop ped.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const HOME_X = 48, HOME_Z = -176; // pavement, 12 m south of the road
const ROAD_Z = -164; // gates stand on this road only during a run
const RUN_SECONDS = 240;
const COUNT = 4;
const SPACING = 45;
const BRIBE_HOLD = 1.5;
const RUSH_MIN_SPEED = 8; // m/s: fast enough to count as a rush through
const SPOT_SPEED = 18; // m/s: over this the checkpoint cop sees you
const SPOT_RANGE = 20; // m: shadow cop car this close also spots a rush
const NEAR = 320;

interface Gate { x: number; z: number; done: boolean; mesh: THREE.Mesh }

export class CheckpointBribeRun implements System {
  static anchor = { x: HOME_X, z: HOME_Z, r: 90 };
  private group = new THREE.Group();
  private homeRing!: InstHandle;
  private gateRing!: InstHandle;
  private gateBeam!: InstHandle;
  private blip: Blip = { x: HOME_X, z: HOME_Z, color: '#ff3344', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private index = 0;
  private timeLeft = 0;
  private bribes = 0;
  private rushes = 0;
  private spotted = 0;
  private runs = 0;
  private gates: Gate[] = [];
  private cops: Vehicle[] = [];
  private shadowSpawned = 0;
  private barrierGeo: THREE.BufferGeometry | null = null;
  private copPed: CharacterModel | null = null;
  private poll = 0;
  private roadblockBusy = false;

  constructor(private game: Game) {
    (game as any).checkpointBribeRun = this;
    this.group.name = 'checkpoint-bribe-run';
    game.gfx.scene.add(this.group);
    this.buildHome();
    this.homeRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3.2, color: 0xff3344, owner: this.group });
    this.gateRing = inst.add('ring', { x: HOME_X, y: 0.06, z: HOME_Z, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.gateBeam = inst.add('beam', { x: HOME_X, y: 0, z: HOME_Z, sx: 0.5, sy: 9, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'Busted - run over'); });
    this.spawnCopPed();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'checkpoint-bribe', name: 'CHECKPOINT BRIBE RUN', glyph: 'C', bg: '#5a1016',
        rows: () => [
          { t: 'Checkpoint Bribe Run', s: this.running ? `Checkpoint ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? 'Open 18:00-02:00 - drive to the ring' : 'Closed - opens 18:00', c: '#ff3344' },
          { t: 'Start a run', s: this.running ? 'Run live' : `4 checkpoints - finish pays ${PAY.gig} dollars`, act: () => { if (!this.running && this.isOpen()) this.startRun(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 || h < 2;
  }

  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }

  private buildHome() {
    // News stand (always): dark green enamel kiosk 2.6 x 1.6 m, curved cream roof,
    // thin paper/magazine strips, lamp under the roof. Gates, rings and beam are run only.
    const parts: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const col = (g: THREE.BufferGeometry, c: number) => {
      const cc = new THREE.Color(c); const n = g.attributes.position.count; const a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = cc.r; a[i * 3 + 1] = cc.g; a[i * 3 + 2] = cc.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
    };
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, c: number, ry = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(col(g, c));
    };
    box(HOME_X, 0.55, HOME_Z, 2.6, 1.1, 1.6, 0x3f5a47); // kiosk body
    box(HOME_X, 1.15, HOME_Z + 0.85, 2.7, 0.08, 0.12, 0x6b4a33); // counter lip
    box(HOME_X, 1.25, HOME_Z + 0.4, 2.7, 0.07, 1.7, 0x6b4a33); // counter top
    box(HOME_X, 2.35, HOME_Z, 0.08, 0.7, 0.08, 0x4a525c); box(HOME_X + 1.25, 2.35, HOME_Z, 0.08, 0.7, 0.08, 0x4a525c);
    const roof = new THREE.CylinderGeometry(1.45, 1.45, 2.9, 16, 1, true, 0, Math.PI).toNonIndexed();
    roof.rotateZ(Math.PI / 2); roof.scale(1, 0.35, 0.75); roof.translate(HOME_X, 2.7, HOME_Z); parts.push(col(roof, 0xefe4cc));
    // Rows of papers and magazines as thin coloured strips on the front rack and counter.
    const stripCols = [0xefe4cc, 0x8d4f3f, 0x3f7d8a, 0xb8924e, 0xefe4cc, 0x5a7a4a];
    for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) box(HOME_X - 1.15 + i * 0.46, 1.55 + r * 0.22, HOME_Z + 0.82, 0.38, 0.16, 0.02, stripCols[(r + i) % stripCols.length]);
    for (let i = 0; i < 5; i++) box(HOME_X - 1.0 + i * 0.5, 1.32, HOME_Z + 0.55, 0.4, 0.03, 0.3, stripCols[(i + 2) % stripCols.length]);
    const bulb = new THREE.SphereGeometry(0.09, 10, 8).toNonIndexed(); bulb.translate(HOME_X, 2.45, HOME_Z + 0.5); glow.push(bulb);
    box(HOME_X, 2.5, HOME_Z + 0.5, 0.04, 0.08, 0.2, 0x4a525c);
    for (const [list, mat] of [[parts, mats.std({ vertexColors: true, roughness: 0.6 })], [glow, mats.std({ color: 0xffe9a0, emissive: 0xffc46a, emissiveIntensity: 1.4 })]] as const) {
      const geo = mergeGeometries(list, false); list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat); mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix(); this.group.add(mesh);
    }
  }

  private ensureGeo() {
    if (this.barrierGeo) return;
    const parts: THREE.BufferGeometry[] = [];
    const add = (x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); parts.push(g);
    };
    add(0, 0.75, 0, 6, 0.45, 0.3);
    add(-2.8, 0.35, 0, 0.25, 0.7, 0.25); add(2.8, 0.35, 0, 0.25, 0.7, 0.25); add(0, 0.35, 0, 0.25, 0.7, 0.25);
    add(-1.4, 1.25, 0, 0.3, 0.5, 0.3); add(1.4, 1.25, 0, 0.3, 0.5, 0.3);
    this.barrierGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
  }

  private spawnCopPed() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('casual', false, () => 0.5));
      m.object.position.set(HOME_X, 0, HOME_Z - 0.35);
      m.object.rotation.y = Math.PI;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.copPed = m;
      this.group.add(m.object);
    } catch { /* ped is dressing only */ }
  }

  private probeRoadblock() {
    try {
      const rb = this.game.feature?.('RoadblockRunner') as { debug?: () => { active?: boolean } } | undefined;
      this.roadblockBusy = !!rb && typeof rb.debug === 'function' && rb.debug()?.active === true;
    } catch { this.roadblockBusy = false; }
  }

  private startRun() {
    if (this.disposed || this.running || this.game.dead || !this.game.player.vehicle || !this.isOpen()) return;
    this.probeRoadblock();
    if (this.roadblockBusy) { this.game.hud.toast('ROADBLOCK RUNNER', 'Finish that run first'); return; }
    this.ensureGeo();
    if (!this.barrierGeo) return;
    this.clearGates();
    this.gates = [];
    for (let i = 0; i < COUNT; i++) {
      const mesh = new THREE.Mesh(this.barrierGeo, mats.std({ color: 0xff6a1a, roughness: 0.7 }));
      mesh.position.set(HOME_X + i * SPACING, 0, ROAD_Z); mesh.castShadow = false;
      this.group.add(mesh);
      this.gates.push({ x: HOME_X + i * SPACING, z: ROAD_Z, done: false, mesh });
    }
    this.running = true; this.index = 0; this.timeLeft = RUN_SECONDS;
    this.bribes = 0; this.rushes = 0; this.spotted = 0; this.shadowSpawned = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'checkpoint-bribe-run', text: 'Bribe or rush 4 checkpoints - finish pays a gig' });
    this.game.hud.toast('CHECKPOINT BRIBE RUN', `4 checkpoints in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private clearGates() {
    for (const g of this.gates) this.group.remove(g.mesh);
    this.gates = [];
  }

  private clearCops() {
    for (const c of this.cops) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { c.input.throttle = 0; c.input.steer = 0; c.input.handbrake = true; this.game.removeVehicle(c); } catch { /* gone */ }
      }
    }
    this.cops.length = 0;
    this.shadowSpawned = 0;
  }

  private spawnShadowCop() {
    if (this.shadowSpawned >= 2 || this.cops.length >= 2) return;
    const p = this.game.player.position;
    const behind = this.cops.length > 0 ? 26 : 18;
    const yaw = Math.atan2(-(p.x - HOME_X), 0) + Math.PI / 2;
    const v = this.game.spawnVehicle('police', new THREE.Vector3(p.x - behind, 0.9, p.z + 6), yaw);
    v.driver = 'ai'; v.input.handbrake = false;
    this.cops.push(v); this.shadowSpawned++;
    this.game.hud.toast('COP SHADOWING', 'A patrol car is on your tail');
  }

  /** Drive one shadow car toward the player, easing off when close. */
  private steerCop(c: Vehicle) {
    if (c.destroyed) return;
    const p = this.game.player.position;
    const dx = p.x - c.position.x, dz = p.z - c.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 3) { c.input.throttle = 0.15; c.input.steer = 0; return; }
    const f = c.forward();
    const crossY = f.z * dx - f.x * dz;
    c.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    c.input.throttle = dist < 8 ? 0.35 : Math.abs(crossY) > dist * 0.85 ? 0.25 : 0.85;
    c.input.handbrake = false;
  }

  private nextGate() {
    this.index++;
    if (this.index >= COUNT) { this.finishRun(); return; }
    if (this.index === 2) this.spawnShadowCop();
    if (this.index === 3) this.spawnShadowCop();
  }

  private payBribe() {
    const g = this.gates[this.index]; if (!g || g.done) return;
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `Need ${PAY.petty} dollars to bribe - rush instead`); return; }
    g.done = true; g.mesh.visible = false; this.bribes++;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'checkpoint bribe' });
    this.game.hud.toast(`CHECKPOINT ${this.index + 1}/${COUNT} - BRIBED`, `-${PAY.petty} dollars, no heat`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.nextGate();
  }

  private rushGate(speed: number) {
    const g = this.gates[this.index]; if (!g || g.done) return;
    g.done = true; g.mesh.visible = false; this.rushes++;
    const reward = PAY.petty * 2;
    this.game.bus.emit('cash', { amount: reward, reason: 'checkpoint rush' });
    let copClose = false;
    for (const c of this.cops) if (!c.destroyed && Math.hypot(c.position.x - g.x, c.position.z - g.z) < SPOT_RANGE) copClose = true;
    if (speed >= SPOT_SPEED || copClose) {
      this.spotted++;
      this.addHeat(50);
      this.game.hud.toast(`CHECKPOINT ${this.index + 1}/${COUNT} - RUSHED, SPOTTED`, `+${reward} dollars, +0.5 star`);
    } else {
      this.game.hud.toast(`CHECKPOINT ${this.index + 1}/${COUNT} - RUSHED`, `+${reward} dollars, clean`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    this.nextGate();
  }

  private finishRun() {
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'checkpoint bribe run complete' });
    this.addHeat(-100);
    this.game.bus.emit('mission', { kind: 'pass', id: 'checkpoint-bribe-run', text: `All 4 checkpoints cleared - +${PAY.gig} dollars, heat -1 star` });
    this.game.hud.toast('RUN COMPLETE!', `All 4 checkpoints - +${PAY.gig} dollars, heat -1 star`);
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.running) return;
    this.running = false;
    this.clearGates();
    this.clearCops();
    this.gateRing.setVisible(false); this.gateBeam.setVisible(false);
    this.setHud('');
    if (!ok && why) this.game.hud.toast('RUN OVER', why);
  }

  private onTimeout() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'checkpoint-bribe-run', text: `Time up on checkpoint ${this.index + 1}/${COUNT}` });
    this.game.hud.toast('TIME UP', `Out of time on checkpoint ${this.index + 1} of ${COUNT}`);
    this.endRun(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - HOME_X, cam.z - HOME_Z) < NEAR || this.running;
    this.group.visible = camNear;
    this.homeRing.setVisible(camNear && !this.running);
    if (this.copPed && camNear) this.copPed.update(dt);
    if (!camNear && !this.running) return;
    this.poll -= dt;
    if (this.poll <= 0) { this.poll = 1; if (!this.running) this.probeRoadblock(); }
    const open = this.isOpen();
    if (!this.running) {
      if (open && !this.game.dead) {
        this.blip.x = HOME_X; this.blip.z = HOME_Z; this.blip.color = '#ff3344'; this.blip.size = 9;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (this.game.player.vehicle && (p.x - HOME_X) ** 2 + (p.z - HOME_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'checkpoint-bribe-start', x: HOME_X, y: 1, z: HOME_Z, r: 6, priority: 4, vehicleOk: true,
            label: `Checkpoint Bribe Run - 4 checkpoints, finish pays ${PAY.gig} dollars`,
            act: () => this.startRun(),
          });
        }
        this.setHud(this.roadblockBusy ? 'CHECKPOINT BRIBE RUN - Roadblock Runner is live, wait for it' : '');
      } else {
        this.setHud(open ? '' : 'CHECKPOINT BRIBE RUN - opens 18:00-02:00 (drive up in a car)');
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.onTimeout(); return; }
    if (!this.game.player.vehicle) { this.endRun(false, 'Left the car - run over'); return; }
    const g = this.gates[this.index];
    if (!g) { this.endRun(false, 'Run over'); return; }
    this.blip.x = g.x; this.blip.z = g.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);
    this.gateRing.set(g.x, 0.06, g.z, 3 + Math.sin(this.game.time * 5) * 0.3);
    this.gateBeam.set(g.x, 0, g.z, 1);
    this.gateRing.setVisible(true); this.gateBeam.setVisible(true);
    for (const c of this.cops) if (!c.destroyed) this.steerCop(c);
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - g.x, p.z - g.z);
    const v = this.game.player.vehicle;
    const speed = v && !v.destroyed ? Math.abs(v.speed) : 0;
    // Rush: drive through the barrier zone at speed.
    if (!g.done && dist < 3.5 && speed >= RUSH_MIN_SPEED) { this.rushGate(speed); return; }
    if (!this.game.dead && dist < 5) {
      (this.game as any).interact?.offer({
        id: 'checkpoint-bribe-pay', x: g.x, y: 1, z: g.z, r: 5, priority: 5, hold: BRIBE_HOLD, vehicleOk: true,
        label: `Pay the cop - hold to work, ${PAY.petty} dollars, checkpoint ${this.index + 1}/${COUNT} (or rush for double)`,
        act: () => this.payBribe(),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`CHECKPOINT ${this.index + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(dist)}m - ${Math.round(speed)} m/s - bribes ${this.bribes} rushes ${this.rushes}`);
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible, running: this.running,
      index: this.index, gates: this.gates.length, cops: this.cops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10),
      bribes: this.bribes, rushes: this.rushes, spotted: this.spotted, runs: this.runs,
      open: this.isOpen(), roadblockBusy: this.roadblockBusy,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearGates();
    this.clearCops();
    try { this.homeRing.remove(); this.gateRing.remove(); this.gateBeam.remove(); } catch { /* already gone */ }
    this.barrierGeo?.dispose(); this.barrierGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).checkpointBribeRun;
  }
}
