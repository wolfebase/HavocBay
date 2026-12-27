import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 234, CZ = -148; // pavement west of street x = 246
const STREET = 246;
const LANE_WEST = 242.8, LANE_EAST = 249.2; // opposite-direction lanes on the 246 street
const Z_SOUTH = -96, Z_NORTH = -200; // turnaround ends of the chase segment
const CROSS_R = 9; // metres of street around CZ that counts as "on the crossing"
const NEAR = 300;
const CALL_GOAL = 6, CALL_CD = 10, AUTO_EVERY = 360; // 6 real minutes
const _fwd = new THREE.Vector3();

export class NeonKerbChaseCross implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private marshal: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private cop: Vehicle | null = null;
  private quarry: Vehicle | null = null;
  private copDir = -1; // -1 heading north (-z), +1 heading south (+z)
  private quarryDir = 1;
  private timeLeft = 0;
  private calls = 0;
  private cooldown = 0;
  private crossing = false;
  private wasCrossing = false;
  private doubleBackT = 0;
  private wasDoubleBack = false;
  private doubleCd = 0;
  private tickAcc = 0;
  private autoAcc = 0;
  private lastAuto = -AUTO_EVERY;
  private pulse = 0;

  constructor(private game: Game) {
    (game as any).neonKerbChaseCross = this;
    this.group.name = 'neon-kerb-chase-cross';
    game.gfx.scene.add(this.group);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 5, rotY: Math.PI / 2, text: 'CHASE', color: 0xff2f8f });
    props.add(this.group, 'lamp', { x: CX + 1.5, z: CZ - 5, color: 0xffd9a0 });
    props.add(this.group, 'floodlight', { x: CX - 2, z: CZ + 7, rotY: Math.PI / 2, color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2f8f, owner: this.group });
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.37));
      m.object.position.set(CX, 0, CZ - 4);
      m.object.rotation.y = Math.PI / 2; // marshal watches the street
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.marshal = m;
    } catch { this.marshal = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.cop = this.spawn('police', LANE_WEST, Z_SOUTH + 4, Math.PI, 0xffffff, -1);
    this.quarry = this.spawn('sports', LANE_EAST, Z_NORTH + 4, 0, 0xff2f8f, 1);
    if (!this.cop || !this.quarry) { this.cleanupCars(); return; }
    this.copDir = -1; this.quarryDir = 1;
    this.live = true; this.calls = 0; this.cooldown = 0;
    this.timeLeft = 75 + Math.random() * 15; // 75-90 s
    this.crossing = false; this.wasCrossing = false; this.doubleBackT = 0; this.doubleCd = 0;
    if (this.ring) this.ring.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'neon-kerb-chase', text: 'Neon Kerb Chase: call on the crossing' });
    this.game.hud.toast('CHASE CROSS', 'Sirens cross - call from the kerb, 6 calls banks it');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    (this.game as any).music?.setMood?.('chase');
  }

  stop() { this.endChase(false); }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number, dir: number): Vehicle | null {
    const key = kind in VEHICLE_SPECS ? kind : 'sedan';
    try {
      const v = this.game.spawnVehicle(key, new THREE.Vector3(x, 0.9, z), yaw, color);
      if (!v) return null;
      v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  private cleanupCars() {
    for (const v of [this.cop, this.quarry]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.cop = null; this.quarry = null;
  }

  private endChase(banked: boolean) {
    if (!this.live && !banked) { this.cleanupCars(); this.setHud(''); return; }
    this.live = false;
    this.cleanupCars();
    this.crossing = false;
    this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'neon kerb chase' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'neon-kerb-chase' });
      this.game.hud.toast('CHASE BANKED', `${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else if (this.calls > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'neon-kerb-chase' });
      this.game.hud.toast('CHASE LOST', `${this.calls} of ${CALL_GOAL} calls banked`);
    }
  }

  private drive(v: Vehicle, tx: number, tz: number, targetSpeed: number) {
    v.forward(_fwd);
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const cross = _fwd.z * dx - _fwd.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
    v.input.throttle = Math.abs(cross) > Math.hypot(dx, dz) * 0.85 ? 0.25 : v.speed < targetSpeed ? 1 : v.speed > targetSpeed + 2 ? -0.3 : 0.3;
    v.input.handbrake = false;
  }

  private laneX(dir: number) { return dir > 0 ? LANE_EAST : LANE_WEST; }
  private endZ(dir: number) { return dir > 0 ? Z_SOUTH : Z_NORTH; }

  private tick(dt: number) {
    this.timeLeft -= dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.doubleCd > 0) this.doubleCd -= dt;
    if (this.doubleBackT > 0) this.doubleBackT -= dt;
    if (this.timeLeft <= 0) { this.endChase(false); return; }
    const cop = this.cop, quarry = this.quarry;
    if (!cop || cop.destroyed || !quarry || quarry.destroyed) { this.endChase(false); return; }
    // Crossing = a car is on the 246 street at the kerb line.
    this.crossing = Math.abs(cop.position.z - CZ) < CROSS_R || Math.abs(quarry.position.z - CZ) < CROSS_R;
    if (this.crossing && !this.wasCrossing && this.doubleCd <= 0) { this.doubleBackT = 3.5; this.doubleCd = 12; this.wasDoubleBack = true; }
    this.wasCrossing = this.crossing;
    // Cop: ping-pong the street, swapping lanes at each end.
    if (Math.abs(cop.position.z - this.endZ(this.copDir)) < 5) this.copDir = -this.copDir;
    this.drive(cop, this.laneX(this.copDir), this.endZ(this.copDir), 17);
    // Quarry: follows the cop, but doubles back while the sirens cross.
    if (this.doubleBackT > 0) {
      this.drive(quarry, this.laneX(this.quarryDir), quarry.position.z - this.quarryDir * 70, 16);
    } else {
      if (this.wasDoubleBack) { quarry.forward(_fwd); this.quarryDir = _fwd.z >= 0 ? 1 : -1; }
      this.wasDoubleBack = false;
      if (Math.abs(quarry.position.z - this.endZ(this.quarryDir)) < 5) this.quarryDir = -this.quarryDir;
      this.drive(quarry, this.laneX(this.quarryDir), this.endZ(this.quarryDir), 16);
    }
    this.pulse -= dt;
    if (this.pulse <= 0) {
      this.pulse = 0.25;
      if (this.ring) this.ring.setColor(this.crossing ? (this.calls % 2 ? 0x35e0ff : 0xff2f8f) : 0xff2f8f);
    }
    this.setHud(this.cooldown > 0
      ? `CHASE ${this.calls}/${CALL_GOAL} - next call in ${Math.ceil(this.cooldown)}s`
      : this.crossing ? `CHASE ${this.calls}/${CALL_GOAL} - CALL NOW` : `CHASE ${this.calls}/${CALL_GOAL} - wait for the crossing`);
  }

  private callCrossing() {
    if (!this.live || !this.crossing || this.cooldown > 0) return;
    this.calls++; this.cooldown = CALL_CD; this.pulse = 0;
    if (this.ring) this.ring.setColor(0xffd9a0);
    try { this.game.wanted?.addHeat(10); } catch { /* heat is a bonus */ }
    this.game.hud.toast('CALL BANKED', `${this.calls} of ${CALL_GOAL} crossings`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    if (this.calls >= CALL_GOAL) {
      try { this.game.wanted?.addHeat(50); } catch { /* heat is a bonus */ }
      this.endChase(true);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (this.marshal && dx * dx + dz * dz < 14400) this.marshal.update(dt);
    if (this.live) {
      this.tickAcc += dt;
      if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tick(0.1); }
      if (this.live) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff2f8f', size: 8 });
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'neon-kerb-call', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: this.crossing && this.cooldown <= 0 ? `Call the crossing - ${this.calls}/${CALL_GOAL}` : 'Crossing - wait for the sirens',
          act: () => this.callCrossing(),
        });
      }
    } else {
      this.autoAcc += dt;
      if (this.autoAcc >= 1) {
        this.autoAcc = 0;
        const h = this.game.gfx.timeOfDay;
        if (h >= 17 && h < 23 && this.game.time - this.lastAuto >= AUTO_EVERY) { this.lastAuto = this.game.time; this.start(); }
      }
    }
  }

  debug() {
    return { active: this.live, visible: this.group.visible, calls: this.calls, crossing: this.crossing, timeLeft: Math.max(0, Math.round(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.endChase(false);
    if (this.marshal) { this.group.remove(this.marshal.object); this.marshal = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).neonKerbChaseCross;
  }
}
