/**
 * S1153 Wheel Theft Run - jack the cars, strip the wheels.
 * At (-41, 94), 21:00-04:00, an on-foot offer starts a 4-minute run:
 * 4 blipped parked cars in order, hold 1.5 s at each to strip a wheel
 * (PAY.petty each, +25% while wanted), finishing pays PAY.big. An alarm
 * chirps every 25 s (a strip mid-chirp costs 10 s and +25 heat) and a lot
 * attendant ped patrols the row (caught within 3 m costs 10 s).
 * Parked cars come from game.spawnVehicle; if that fails a merged shell
 * from mats stands in. At most 4 cars, one ped, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = -41, CZ = 94;
const NEAR = 350;
const DURATION = 240;
const HOLD_S = 1.5;
const WORK_R = 5;
const START_R = 5;
const SPOT_R = 3;
const SPOT_COST = 10;
const ALARM_PERIOD = 25;
const ALARM_LEN = 4;
const OPEN_H = 21, CLOSE_H = 4;
const COOLDOWN = 20;
const PAINTS = [0x2a6fd8, 0xd8121f, 0xe8e8e8, 0x2e8b57];

const TARGETS: readonly (readonly [number, number])[] = [
  [-64, 70], [-52, 94], [-40, 70], [-28, 94],
];
const KINDS = ['sedan', 'sports', 'muscle', 'suv', 'sedan-sports', 'hatchback-sports', 'suv-luxury', 'van'];
const GUARD_WAYPOINTS: readonly (readonly [number, number])[] = [
  [-68, 70], [-14, 70], [-14, 94], [-68, 94],
];

interface Target {
  x: number; z: number;
  vehicle: Vehicle | null;
  shell: THREE.Mesh | null;
  wheel: THREE.Mesh;
  stripped: boolean;
}

export class WheelTheftRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffcc33', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private targets: Target[] = [];
  private attendant: CharacterModel | null = null;
  private guardWp = 0;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private spotCd = 0;
  private alarmTimer = ALARM_PERIOD;
  private chirpT = 0;
  private disposed = false;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[28, 175, 'the coal hatch'], [136, 153, 'the laundry door'], [192, 93, 'the ice cellar']], 120, 'wheels');
    (game as any).wheelTheftRun = this;
    this.group.name = 'wheel-theft-run';
    this.dynGroup.name = 'wheel-theft-run-dyn';
    this.dynGroup.visible = false;
    this.buildLot();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffcc33, owner: this.group, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'wheeltheft', name: 'WHEEL THEFT', glyph: 'W', bg: '#7a2a1a',
        rows: () => [
          { t: 'Night lot', s: this.state === 'active' ? `Run live - ${this.idx}/4 wheels` : (this.hoursOpen() ? `Open 21:00-04:00 - finish pays ${PAY.big} dollars` : 'Closed 21:00-04:00'), c: '#ffd23f' },
          { t: 'Start a run', s: `${PAY.petty} dollars per wheel`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active' || this.getaway.on; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      stripped: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      alarm: this.chirpT > 0,
      cars: this.targets.length,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private buildLot() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    const cyl = (r: number, h: number, x: number, y: number, z: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
      g.translate(x, y, z);
      parts.push(g);
    };
    // Idle: only a lamp row and sign on the pavement; cars/kerbs/slab are run-only.
    for (let i = 0; i < 5; i++) {
      const x = CX - 24 + i * 12;
      box(0.35, 3.4, 0.35, x, 1.7, 93);
      box(1.6, 0.15, 1.6, x, 3.45, 93);
    }
    for (let i = 0; i < 9; i++) cyl(0.14, 0.8, CX - 25 + i * 6.25, 0.4, 93);
    box(5, 1.1, 0.2, CX, 2.6, 92.8); // sign board
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x3c4148, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private carKind(i: number): string {
    for (const k of KINDS) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private buildShell(x: number, z: number, color: number): THREE.Mesh {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(4.4, 0.7, 1.8).toNonIndexed(); body.translate(0, 0.65, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(2.2, 0.6, 1.6).toNonIndexed(); cab.translate(-0.2, 1.25, 0); parts.push(cab);
    for (const [wx, wz] of [[-1.5, 0.85], [1.5, 0.85], [-1.5, -0.85], [1.5, -0.85]] as const) {
      const w = new THREE.CylinderGeometry(0.34, 0.34, 0.24, 10).toNonIndexed();
      w.rotateX(Math.PI / 2); w.translate(wx, 0.34, wz); parts.push(w);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(4.4, 1.2, 1.8), mats.std({ color, roughness: 0.35, metalness: 0.5 }));
    if (merged) this.geos.push(merged);
    mesh.position.set(x, 0, z);
    mesh.castShadow = false;
    mesh.userData.noBatch = true;
    this.dynGroup.add(mesh);
    return mesh;
  }

  private spawnCars() {
    this.targets = [];
    for (let i = 0; i < TARGETS.length; i++) {
      const [x, z] = TARGETS[i];
      let vehicle: Vehicle | null = null;
      let shell: THREE.Mesh | null = null;
      try {
        vehicle = this.game.spawnVehicle(this.carKind(i), new THREE.Vector3(x, 0.9, z), 0, PAINTS[i % PAINTS.length]);
        vehicle.input.handbrake = true; vehicle.input.throttle = 0; vehicle.input.steer = 0;
      } catch { vehicle = null; }
      if (!vehicle) shell = this.buildShell(x, z, PAINTS[i % PAINTS.length]);
      const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 12);
      wheelGeo.rotateZ(Math.PI / 2);
      this.geos.push(wheelGeo);
      const wheel = new THREE.Mesh(wheelGeo, mats.std({ color: 0x1c1c20, roughness: 0.7, metalness: 0.3 }));
      wheel.position.set(x + 2.6, 0.36, z + 1.4);
      wheel.castShadow = false; wheel.visible = false;
      this.dynGroup.add(wheel);
      this.targets.push({ x, z, vehicle, shell, wheel, stripped: false });
    }
  }

  private spawnAttendant() {
    if (this.attendant) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(GUARD_WAYPOINTS[0][0], 0, GUARD_WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.attendant = m;
    } catch { this.attendant = null; }
  }

  private startRun() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('LOT CLOSED', 'Wheel thefts run 21:00-04:00'); return; }
    if (this.game.player?.vehicle) return;
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.spotCd = 0;
    this.alarmTimer = ALARM_PERIOD;
    this.chirpT = 0;
    this.guardWp = 0;
    this.spawnCars();
    this.spawnAttendant();
    this.dynGroup.visible = true;
    this.markTarget();
    try {
      this.game.bus.emit('crime', { kind: 'wheel-theft', heat: 30, position: this.game.player.position.clone() });
      this.game.wanted.addHeat(20);
    } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'wheel-theft-run', text: 'Strip 4 wheels in 4 minutes, then get away' });
    this.game.hud.toast('WHEEL THEFT RUN', 'Strip 4 wheels - duck the alarm, dodge the attendant, then get away');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markTarget() {
    const t = this.targets[this.idx];
    if (!t) return;
    this.ring.set(t.x, 0.06, t.z, 4);
    this.ring.setColor(this.chirpT > 0 ? 0xff4444 : 0xffcc33);
    this.ring.setVisible(true);
    this.blip.x = t.x; this.blip.z = t.z;
  }

  private stripCurrent() {
    if (this.state !== 'active') return;
    const t = this.targets[this.idx];
    if (!t || t.stripped) return;
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    t.stripped = true;
    t.wheel.visible = true;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'wheel stripped' });
    if (this.chirpT > 0) {
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      try { this.game.wanted.addHeat(25); } catch { /* optional */ }
      this.game.hud.toast('STRIPPED MID-ALARM', `-${SPOT_COST} seconds and +25 heat`);
    } else {
      this.game.hud.toast(`WHEEL ${this.idx}/4 STRIPPED`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''}`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= this.targets.length) {
      if (!this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.finish(true), () => this.finish(false, 'The getaway failed')); }
    }
    else this.markTarget();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.getaway.stop();
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'wheel theft run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wheel-theft-run' });
      this.game.hud.toast('RUN COMPLETE', `All 4 wheels - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wheel-theft-run' });
      this.game.hud.toast('WHEEL THEFT FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    for (const t of this.targets) {
      if (t.vehicle && !t.vehicle.destroyed && this.game.player?.vehicle !== t.vehicle) {
        try { t.vehicle.input.throttle = 0; t.vehicle.input.steer = 0; t.vehicle.input.handbrake = true; this.game.removeVehicle(t.vehicle); } catch { /* gone */ }
      }
      if (t.shell) { this.dynGroup.remove(t.shell); t.shell = null; }
      if (t.wheel) { t.wheel.visible = false; }
    }
    this.targets = [];
    if (this.attendant) { this.dynGroup.remove(this.attendant.object); this.attendant = null; }
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.chirpT = 0;
  }

  private updateAttendant(dt: number) {
    const g = this.attendant;
    if (!g) return;
    const [tx, tz] = GUARD_WAYPOINTS[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp = (this.guardWp + 1) % GUARD_WAYPOINTS.length; }
    else {
      const speed = 1.7;
      o.position.x += (dx / dist) * speed * dt;
      o.position.z += (dz / dist) * speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      try { g.play('walk', 0); } catch { /* clip loading */ }
    }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      try { this.game.wanted.addHeat(25); } catch { /* optional */ }
      this.game.hud.toast('CAUGHT BY ATTENDANT', `-${SPOT_COST} seconds - keep distance`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the lot alarm paid off'); return; }
      if (this.chirpT > 0) {
        this.chirpT -= dt;
        if (this.chirpT <= 0) { this.chirpT = 0; this.markTarget(); }
      } else {
        this.alarmTimer -= dt;
        if (this.alarmTimer <= 0) {
          this.alarmTimer = ALARM_PERIOD;
          this.chirpT = ALARM_LEN;
          this.markTarget();
          this.game.hud.toast('ALARM CHIRP', 'Do not strip a wheel while it chirps');
          try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
        }
      }
      const t = this.targets[this.idx];
      const wanted = (this.game.wanted?.level ?? 0) > 0;
      this.setHud(t ? `WHEEL ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s${this.chirpT > 0 ? ' - ALARM CHIRPING!' : ''}${wanted ? ' - wanted +25%' : ''}` : '');
      if (t && !camFar) {
        this.blip.x = t.x; this.blip.z = t.z;
        this.game.frameBlips.push(this.blip);
        this.ring.setColor(this.chirpT > 0 ? 0xff4444 : 0xffcc33);
        this.updateAttendant(dt);
        const inter = (this.game as any).interact;
        if (inter && !this.game.player.vehicle && Math.hypot(p.x - t.x, p.z - t.z) < WORK_R) {
          inter.offer({
            id: 'wheel-theft-strip', x: t.x, y: 1, z: t.z, r: WORK_R, priority: 8, hold: HOLD_S,
            label: `Strip wheel ${this.idx + 1}/4 - hold, +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`,
            act: () => this.stripCurrent(),
          });
        }
      }
      return;
    }

    if (camFar) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.hoursOpen()) {
      this.ring.set(CX, 0.06, CZ, 4); this.ring.setColor(0x888888); this.ring.setVisible(true);
      this.setHud(`WHEEL THEFTS 21:00-04:00 - finish pays ${PAY.big} dollars`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'wheel-theft-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: 'Wheel thefts 21:00-04:00',
          act: () => this.game.hud.toast('LOT CLOSED', 'Wheel thefts run 21:00-04:00'),
        });
      }
      return;
    }
    if (this.cooldown > 0) {
      this.ring.set(CX, 0.06, CZ, 4); this.ring.setColor(0xffcc33); this.ring.setVisible(true);
      this.setHud(`WHEEL THEFT - restocking (${Math.ceil(this.cooldown)}s)`);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 4); this.ring.setColor(0xffcc33); this.ring.setVisible(true);
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);
    this.setHud(`WHEEL THEFT - 4 cars, each ${PAY.petty} dollars, finish ${PAY.big} dollars`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'wheel-theft-start', x: CX, y: 1, z: CZ, r: START_R, priority: 6,
          label: `Start wheel theft - 4 wheels, finish ${PAY.big} dollars, then get away`,
        act: () => this.startRun(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.getaway.dispose();
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).wheelTheftRun;
  }
}
