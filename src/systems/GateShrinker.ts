/**
 * S1796 - Gate Shrinker: the gate gets smaller every time you pass.
 * The fun is a shrinking target: each gate threaded cleanly narrows the next
 * by 0.4 m and raises its pay, while a scrape costs 10 s and resets the
 * sequence to 6 m. Go for the narrowest gates or bank early.
 * Course: the x=0 road northbound, 6 gates from z=196 to z=316. Start
 * sidewalk at (11, 184), 20 m off the z=164 road. Gates stand only during a run.
 * 12:00-20:00. One spawned car, one pole batch,
 * one beam batch, one blip, width checks at 10 Hz near the next gate.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { props } from '../render/PropKit';

const SX = 11, SZ = 184;          // start sidewalk, 11 m off the x=0 road, 20 m off the z=164 road
const GATE_Z = [196, 220, 244, 268, 292, 316];
const START_W = 6, SHRINK = 0.4, MIN_W = 2.4, RUN_S = 240, SCRAPE_S = 10;
const NEAR = 300, CAR_HALF = 0.9;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();

export class GateShrinker implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private gate = 0;               // next gate index 0..5
  private streak = 0;             // clean passes this run (width = 6 - 0.4*streak)
  private gigPaid = false;
  private prevZ = SZ;
  private checkAcc = 0;
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private poles!: InstBatch;
  private beams!: InstBatch;
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private blip: Blip = { x: 0, z: GATE_Z[0], color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private best = 0;
  private earned = 0;

  constructor(private game: Game) {
    (game as any).gateShrinker = this;
    this.group.name = 'gate-shrinker';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-gate-shrinker') ?? '{}').best) || 0; } catch { /* first run */ }
    this.arch = props.add(this.group, 'gantry', { x: 0, z: 188, text: 'SHRINK', color: 0x35e0ff });
    this.arch.userData.noBatch = true; this.arch.visible = false;
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'SHRINK', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: 12, z: 192, rotY: -Math.PI / 2, text: 'GATE\nCREW', color: 0x35e0ff });
    props.add(this.group, 'cones', { x: 12, z: 200, rotY: -Math.PI / 2, color: 0xff5722 });
    props.add(this.group, 'barrels', { x: 13, z: 178, color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 12, z: 178, color: 0xffd23f });
    this.poles = inst.batch('pole', GATE_Z.length * 2, { owner: this.group }); // road: only during a run
    this.beams = inst.batch('box', GATE_Z.length, { owner: this.group }); // road: only during a run
    for (const gz of GATE_Z) this.rings.push(inst.add('ring', { x: 0, y: 0.06, z: gz, scale: 3, color: 0x35e0ff, owner: this.group })); // road: only during a run
    this.startRing = inst.add('ring', { x: 7.75, y: 0.06, z: 188, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.refreshGates();
    this.ensureCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'gate-shrinker', name: 'SHRINK', glyph: 'S', bg: '#0e7a9e',
        rows: () => [
          { t: 'Gate Shrinker', s: this.active ? `Gate ${this.gate + 1}/6 - ${this.width().toFixed(1)} m - ${Math.ceil(this.timeLeft)}s` : `12:00-20:00 - best streak ${this.best}`, c: '#35e0ff' },
          { t: this.active ? 'Bank early' : 'Start a run', s: this.active ? `${this.earned} dollars banked so far` : `Narrowest under 3 m pays ${PAY.job} dollars`, act: () => (this.active ? this.end(true, 'Banked early') : this.start()) },
        ],
      });
    } catch { /* phone optional */ }
  }

  private width() { return Math.max(MIN_W, START_W - SHRINK * this.streak); }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    if (this.fallbackCar) return;
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y?: number, c?: number) => Vehicle) | undefined;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    if (typeof spawn === 'function' && Array.isArray((this.game as any).vehicles)) {
      try {
        this.car = spawn.call(this.game, kind, new THREE.Vector3(7.75, 0.9, 188), 0, 0x35e0ff);
        this.car.input.handbrake = true;
        return;
      } catch { this.car = null; }
    }
    // Fallback: a static procedural car from shared mats (never driveable, only dressing).
    const g = new THREE.Group(); g.name = 'gate-shrinker-fallback-car';
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color: 0x35e0ff, roughness: 0.35, metalness: 0.5 }));
    body.position.y = 0.55; body.castShadow = false;
    const top = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.5, 2.1), mats.std({ color: 0x12233a, roughness: 0.2, metalness: 0.6 }));
    top.position.set(0, 1.05, -0.3); top.castShadow = false;
    g.add(body, top);
    for (const [wx, wz] of [[-0.85, 1.4], [0.85, 1.4], [-0.85, -1.4], [0.85, -1.4]] as const) {
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 0.25, 12).rotateZ(Math.PI / 2), mats.std({ color: 0x111111, roughness: 0.9 }));
      w.position.set(wx, 0.35, wz); w.castShadow = false; g.add(w);
    }
    g.position.set(7.75, 0, 188);
    this.group.add(g);
    this.fallbackCar = g;
  }

  private refreshGates() {
    for (let i = 0; i < GATE_Z.length; i++) {
      const w = i === this.gate && this.active ? this.width() : (i < this.gate && this.active ? START_W - SHRINK * (i + 1) : START_W - SHRINK * Math.max(0, this.streak - 1));
      const half = Math.max(1.1, w / 2);
      const col = this.active ? (i === this.gate ? 0x35e0ff : i < this.gate ? 0x3cdc5a : 0x8fa8b8) : 0x35e0ff;
      _q.identity();
      _m.compose(_v.set(-half, 0, GATE_Z[i]), _q, _s.set(0.18, 3.4, 0.18));
      this.poles.setMatrixAt(i * 2, _m);
      _m.compose(_v.set(half, 0, GATE_Z[i]), _q, _s.set(0.18, 3.4, 0.18));
      this.poles.setMatrixAt(i * 2 + 1, _m);
      _m.compose(_v.set(0, 3.45, GATE_Z[i]), _q, _s.set(Math.max(2.2, w), 0.35, 0.35));
      this.beams.setMatrixAt(i, _m);
      this.rings[i]?.set(0, 0.06, GATE_Z[i], Math.max(1.6, half));
      this.rings[i]?.setColor(col);
      this.beams.setColorAt(i, new THREE.Color(col));
      this.poles.setColorAt(i * 2, new THREE.Color(col));
      this.poles.setColorAt(i * 2 + 1, new THREE.Color(col));
      this.rings[i]?.setVisible(this.active); // gates stand only during a run
    }
    this.poles.visible = this.active; // road: only during a run
    this.beams.visible = this.active; // road: only during a run
    if (this.arch) this.arch.visible = this.active;
    this.startRing.setColor(this.active ? 0x35e0ff : 0xffd23f);
  }

  start() {
    if (this.disposed || this.active) return;
    this.active = true; this.timeLeft = RUN_S; this.gate = 0; this.streak = 0; this.gigPaid = false; this.earned = 0; this.checkAcc = 0;
    this.prevZ = this.game.player.position.z;
    this.refreshGates();
    this.game.bus.emit('mission', { kind: 'start', id: 'gate-shrinker', text: 'Thread the shrinking gates' });
    this.game.hud.toast('SHRINK', 'Thread 6 gates - clean passes shrink the next one');
    this.blip.x = 0; this.blip.z = GATE_Z[0];
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(0, 1, 188) });
  }

  stop() { if (this.active) this.end(false, 'Run stopped'); }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.streak > this.best) { this.best = this.streak; try { localStorage.setItem('havocbay-gate-shrinker', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'gate-shrinker' });
    this.game.hud.toast(ok ? 'BANKED' : 'SHRINK OVER', `${why} - ${this.earned} dollars - best streak ${this.best}`);
    this.setHud('');
    this.refreshGates();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } this.car = null; }
  }

  private cleanPass() {
    const w = this.width();
    this.streak++;
    let pay = w < 3 ? PAY.job : 20 + this.streak * 5;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: 'gate shrinker' });
    this.game.hud.toast(`GATE ${this.gate + 1} CLEAN`, `+${pay} dollars - next gate ${Math.max(MIN_W, w - SHRINK).toFixed(1)} m`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(0, 1, GATE_Z[this.gate]) });
    this.gate++;
    if (this.gate >= GATE_Z.length) {
      if (!this.gigPaid) {
        this.gigPaid = true;
        this.earned += PAY.gig;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gate shrinker - all six' });
        this.game.hud.toast('ALL SIX!', `+${PAY.gig} dollars - bonus laps keep shrinking`);
      }
      this.gate = 0; // bonus laps: streak (and width) carry on until time runs out
    }
    this.blip.z = GATE_Z[this.gate];
    this.refreshGates();
  }

  private scrape() {
    this.timeLeft = Math.max(0, this.timeLeft - SCRAPE_S);
    this.streak = 0;
    this.game.hud.toast('SCRAPED!', `-${SCRAPE_S} s - sequence reset to ${START_W} m`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/impactMetal_light_000.ogg', { volume: 0.5, position: new THREE.Vector3(0, 1, GATE_Z[this.gate]) });
    this.refreshGates();
    if (this.timeLeft <= 0) this.end(false, 'Time up after a scrape');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - SX) ** 2 + (cam.z - SZ) ** 2 > NEAR * NEAR) { this.setHud(''); return; }
    const p = this.game.player.position;
    const hour = this.game.gfx.timeOfDay;
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false, 'Time up'); return; }
      this.game.frameBlips.push(this.blip);
      // 10 Hz width check, only near the next gate.
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) {
        const gz = GATE_Z[this.gate];
        if (Math.abs(p.z - gz) < 7 && this.prevZ < gz && p.z >= gz) {
          if (Math.abs(p.x) > this.width() / 2 - CAR_HALF) this.scrape(); else this.cleanPass();
        }
        this.checkAcc = 0;
      }
      this.prevZ = p.z;
      this.setHud(`SHRINK ${this.gate + 1}/6 - ${this.width().toFixed(1)}m - ${Math.ceil(this.timeLeft)}s - ${this.earned} earned`);
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'gate-shrinker-bank', x: SX, y: 1, z: SZ, r: 7, priority: 3, vehicleOk: true,
          label: `Bank early - keep ${this.earned} dollars`,
          act: () => this.end(true, 'Banked early'),
        });
      }
      if (!this.car && Math.hypot(p.x - SX, p.z - SZ) < 40) this.ensureCar();
      return;
    }
    // Idle: start offer (vehicleOk), bank offer only while a run is live (handled above).
    if (!this.game.dead && hour >= 12 && hour < 20 && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 49) {
      (this.game as any).interact?.offer({
        id: 'gate-shrinker-start', x: SX, y: 1, z: SZ, r: 7, priority: 3, vehicleOk: true,
        label: `Start SHRINK - 6 gates, narrowest pays big`,
        act: () => this.start(),
      });
      this.setHud('SHRINK - 6 gates get narrower. Clean passes pay more.');
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      if (Math.hypot(p.x - SX, p.z - SZ) < 40 && !this.car) this.ensureCar();
    }
  }

  debug() { return { active: this.active, visible: this.group.visible, gate: this.gate, width: this.width(), streak: this.streak, timeLeft: Math.ceil(this.timeLeft), earned: this.earned, best: this.best }; }

  busy() { return this.active; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.fallbackCar = null;
    this.poles.dispose(); this.beams.dispose();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.startRing.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).gateShrinker;
  }
}
