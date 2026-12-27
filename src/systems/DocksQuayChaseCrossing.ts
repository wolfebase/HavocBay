import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = -424, CZ = -480; // pavement north of street z = -492
const STREET_Z = -492;
const APRON = 14; // |cop.z - STREET_Z| < APRON: the cop crosses the quay apron
const QUARRY_Z = STREET_Z + 2.2; // north lane of the street
const COP_X = CX; // north-south crossing lane
const COP_NORTH = -438, COP_SOUTH = -546;
const QUARRY_WEST = -470, QUARRY_EAST = -378;
const CALL_GOAL = 6, CALL_CD = 10, AUTO_EVERY = 360; // 6 real minutes
const NEAR = 300;
const _fwd = new THREE.Vector3();

export class DocksQuayChaseCrossing implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group(); // lamps + lookout: only while a chase is live
  private ring: InstHandle | null = null;
  private lookout: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 8 };
  private disposed = false;
  private live = false;
  private cop: Vehicle | null = null;
  private quarry: Vehicle | null = null;
  private copDir = 1; // +1 heading north (+z), -1 heading south (-z)
  private quarryDir = 1; // +1 heading east (+x), -1 heading west (-x)
  private timeLeft = 0;
  private calls = 0;
  private cooldown = 0;
  private crossing = false;
  private wasCrossing = false;
  private checkAcc = 0;
  private autoAcc = 0;
  private lastAuto = -AUTO_EVERY;

  constructor(private game: Game) {
    (game as any).docksQuayChaseCrossing = this;
    this.group.name = 'docks-quay-chase-crossing';
    this.liveGroup.name = 'docks-quay-chase-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    game.gfx.scene.add(this.group);
    // At rest: only the CHASE sign and the ring. Lamps + lookout are live-only.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 1, text: 'CHASE', color: 0x2fd8c8 });
    props.add(this.liveGroup, 'lamp', { x: CX + 2.5, z: CZ - 1.5, color: 0xffc46b });
    props.add(this.liveGroup, 'floodlight', { x: CX - 2.5, z: CZ - 1.5, rotY: Math.PI / 2, color: 0x2fd8c8 });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x2fd8c8, owner: this.group });
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('gang', false, () => 0.31));
      m.object.position.set(CX, 0, CZ - 3);
      m.object.rotation.y = Math.PI; // lookout watches south, toward the street
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.liveGroup.add(m.object);
      this.lookout = m;
    } catch { this.lookout = null; }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.live; }

  start() {
    if (this.live || this.disposed) return;
    this.cop = this.spawn('police', COP_X, COP_SOUTH, 0, 0xffffff);
    this.quarry = this.spawn('sports', QUARRY_WEST, QUARRY_Z, Math.PI / 2, 0xb5651d);
    if (!this.cop || !this.quarry) { this.cleanupCars(); return; }
    this.copDir = 1; this.quarryDir = 1;
    this.live = true; this.liveGroup.visible = true; this.calls = 0; this.cooldown = 0;
    this.timeLeft = 60 + Math.random() * 30; // 60-90 s
    this.crossing = false; this.wasCrossing = false; this.checkAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-quay-chase-crossing', text: 'Quay Chase: call only while the cop crosses the apron' });
    this.game.hud.toast('QUAY CHASE', 'The quarry only breaks while the cop crosses - call then');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    (this.game as any).music?.setMood?.('chase');
  }

  stop() { this.endChase(false); }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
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
    if (!this.live) { this.cleanupCars(); this.setHud(''); return; }
    this.live = false;
    this.liveGroup.visible = false;
    this.cleanupCars();
    this.crossing = false; this.setHud('');
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quay chase crossing' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-quay-chase-crossing' });
      this.game.hud.toast('CHASE BANKED', `${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
    } else if (this.calls > 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-quay-chase-crossing' });
      this.game.hud.toast('CHASE LOST', `${this.calls} of ${CALL_GOAL} clean calls`);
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

  private tick(dt: number) {
    this.timeLeft -= dt;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.timeLeft <= 0) { this.endChase(false); return; }
    const cop = this.cop, quarry = this.quarry;
    if (!cop || cop.destroyed || !quarry || quarry.destroyed) { this.endChase(false); return; }
    // The apron is the break: only while the cop is on the quay apron
    // does the quarry ease off and only then may the player call.
    this.wasCrossing = this.crossing;
    this.crossing = Math.abs(cop.position.z - STREET_Z) < APRON;
    if (this.crossing && !this.wasCrossing && this.ring) this.ring.setColor(0xffc46b);
    else if (!this.crossing && this.ring && this.cooldown <= 0) this.ring.setColor(0x2fd8c8);
    if (Math.abs(cop.position.z - (this.copDir > 0 ? COP_NORTH : COP_SOUTH)) < 5) this.copDir = -this.copDir;
    this.drive(cop, COP_X, this.copDir > 0 ? COP_NORTH : COP_SOUTH, 18);
    if (Math.abs(quarry.position.x - (this.quarryDir > 0 ? QUARRY_EAST : QUARRY_WEST)) < 5) this.quarryDir = -this.quarryDir;
    this.drive(quarry, this.quarryDir > 0 ? QUARRY_EAST : QUARRY_WEST, QUARRY_Z, this.crossing ? 5 : 15);
    this.setHud(this.cooldown > 0
      ? `CHASE ${this.calls}/${CALL_GOAL} - next call in ${Math.ceil(this.cooldown)}s`
      : this.crossing ? `CHASE ${this.calls}/${CALL_GOAL} - APRON - CALL NOW` : `CHASE ${this.calls}/${CALL_GOAL} - wait for the apron`);
  }

  private call() {
    if (!this.live || this.cooldown > 0) return;
    this.cooldown = CALL_CD; // a wide call costs 10 s too
    if (!this.crossing) {
      this.game.hud.toast('WIDE CALL', 'Wait until the cop crosses the apron');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
      return;
    }
    this.calls++;
    try { this.game.wanted?.addHeat(10); } catch { /* heat is a bonus */ }
    this.game.hud.toast('CLEAN CALL', `${this.calls} of ${CALL_GOAL} calls`);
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
    if (this.live && this.lookout && dx * dx + dz * dz < 14400) this.lookout.update(dt);
    if (this.live) {
      this.checkAcc += dt;
      if (this.checkAcc >= 0.1) { // crossing check 10 Hz only while live
        const step = this.checkAcc; this.checkAcc = 0;
        this.tick(step);
      }
      if (this.live) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'docks-quay-chase-call', x: CX, y: 1, z: CZ, r: 12, priority: 4,
          label: this.crossing && this.cooldown <= 0 ? `Call apron - ${this.calls}/${CALL_GOAL}` : 'Quay chase - wait for the apron',
          act: () => this.call(),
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
    if (this.lookout) { this.group.remove(this.lookout.object); this.lookout = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).docksQuayChaseCrossing;
  }
}
