import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 930, CZ = -803;
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 20;
const RUN_TIME = 300;
const LEGS = 4;
// checkpoints run east down a gentle slope, 16 m apart
const TARGETS: { x: number; z: number }[] = [
  { x: 948, z: -803 }, { x: 964, z: -796 }, { x: 980, z: -810 }, { x: 996, z: -803 },
];
const EARLY_MAX = 20, EARLY_MIN = 11, MISS_D = 5;
const _m = new THREE.Matrix4();

interface Style { name: string; early: boolean; calm: boolean; color: number; look: string }
const STYLES: Style[] = [
  { name: 'Mara', early: true, calm: true, color: 0x2fd8ff, look: 'steady hands - stands calm by the door' },
  { name: 'Rook', early: false, calm: false, color: 0xff5340, look: 'fidgety - paces the bonnet' },
  { name: 'Ilya', early: true, calm: true, color: 0x9dff5a, look: 'steady hands - waits, then goes' },
  { name: 'Jet', early: false, calm: false, color: 0xffc23f, look: 'fidgety - paces, revving in his head' },
];

export class GetawayDriverRoulette implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private car: Vehicle | null = null;
  private drivers: CharacterModel[] = [];
  private batch!: InstBatch;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5340', size: 8 };
  private running = false;
  private timeLeft = 0;
  private leg = 0;
  private order: Style[] = [];
  private checkAcc = 0;
  private paceT = 0;
  private wobble = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).getawayDriverRoulette = this;
    this.group.name = 'getaway-driver-roulette';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.batch = inst.batch('ring', LEGS, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    for (let i = 0; i < LEGS; i++) {
      _m.makeTranslation(TARGETS[i].x, this.groundY(TARGETS[i].x, TARGETS[i].z) + 0.08, TARGETS[i].z);
      this.batch.setMatrixAt(i, _m);
      this.batch.setColorAt(i, new THREE.Color(i === 0 ? 0xffd23f : 0x8899aa));
    }
    this.startRing = inst.add('ring', { x: CX, y: this.groundY(CX, CZ) + 0.08, z: CZ, scale: 2.6, color: 0xff5340, owner: this.group });
    this.spawnCar();
    this.makeDrivers();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-getaway-roulette') ?? '{}').best) || 0; } catch { /* first run */ }
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 6.5;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.running; }

  private build() {
    const gy = (x: number, z: number) => this.groundY(x, z);
    props.add(this.group, 'gantry', { x: CX - 6, y: gy(CX - 6, CZ), z: CZ, text: 'DRIVER ROULETTE', color: 0xff5340 });
    props.add(this.group, 'neon', { x: CX + 2, y: gy(CX + 2, CZ + 7) + 4.2, z: CZ + 7, text: 'DRIVE', color: 0xff5340 });
    props.add(this.group, 'crates', { x: CX - 9, y: gy(CX - 9, CZ + 8), z: CZ + 8, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 9, y: gy(CX - 9, CZ - 9), z: CZ - 9, rotY: -0.2 });
    props.add(this.group, 'lamp', { x: CX + 6, y: gy(CX + 6, CZ - 9), z: CZ - 9 });
    props.add(this.group, 'cones', { x: CX + 12, y: gy(CX + 12, CZ + 9), z: CZ + 9, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX - 12, y: gy(CX - 12, CZ + 3), z: CZ + 3 });
    // low shoulder posts along the slope, one merged mesh
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 8; i++) {
      const x = CX + 10 + i * 13, z = CZ + (i % 2 ? 9 : -9);
      const g = new THREE.BoxGeometry(0.5, 0.9, 0.5).toNonIndexed();
      g.translate(x, gy(x, z) + 0.45, z);
      parts.push(g);
    }
    const geo = this.merge(parts);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x3a3f46, roughness: 0.7 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }
  private merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    return geo;
  }

  private spawnCar() {
    this.clearCar();
    try {
      if (typeof (this.game as any).spawnVehicle !== 'function') return;
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, this.groundY(CX, CZ) + 0.9, CZ), Math.PI / 2, 0xff5340);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }
  private clearCar() {
    const c = this.car;
    if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
    this.car = null;
  }

  private makeDrivers() {
    for (const d of this.drivers) this.group.remove(d.object);
    this.drivers.length = 0;
    for (let i = 0; i < STYLES.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(CX - 5 - i * 3, this.groundY(CX - 5 - i * 3, CZ + 5), CZ + 5);
      m.object.rotation.y = Math.PI / 2;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.drivers.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || !this.open()) return;
    this.order = [...STYLES].sort(() => Math.random() - 0.5);
    this.leg = 0; this.timeLeft = RUN_TIME; this.wobble = 0;
    this.running = true;
    this.spawnCar();
    this.makeDrivers();
    this.placeDriver(0);
    this.game.bus.emit('mission', { kind: 'start', id: 'getaway-driver-roulette', text: 'Driver roulette - 4 legs' });
    this.game.hud.toast('DRIVER ROULETTE', `Leg 1 of 4 - ${this.order[0].name} takes the wheel`);
  }

  private driverFor(st: Style): CharacterModel | undefined { return this.drivers[STYLES.indexOf(st)]; }
  private placeDriver(idx: number) {
    const d = this.drivers[STYLES.indexOf(this.order[idx])]; if (!d) return;
    d.object.position.set(CX + 2, this.groundY(CX + 2, CZ + 3), CZ + 3);
    d.object.rotation.y = Math.PI / 2;
    try { d.play('idle', 0); } catch { /* not ready yet */ }
  }

  private call(early: boolean) {
    if (!this.running) return;
    const st = this.order[this.leg];
    if (early === st.early) {
      this.game.hud.toast(`RIGHT CALL - ${st.name.toUpperCase()}`, `Leg ${this.leg + 1} clean`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      this.leg++;
      if (this.leg >= LEGS) { this.finish(); return; }
      // old driver steps aside, a new wheel takes over
      const old = this.driverFor(st);
      if (old) old.object.position.set(CX - 6 - this.leg * 2, this.groundY(CX - 6 - this.leg * 2, CZ + 6), CZ + 6);
      this.placeDriver(this.leg);
      this.blip.x = TARGETS[this.leg].x; this.blip.z = TARGETS[this.leg].z;
    } else {
      try { this.game.wanted.addHeat(10); } catch { /* wanted missing */ }
      this.timeLeft -= 10; this.wobble = 1.2;
      this.game.hud.toast('WRONG CALL', `${st.name} would not ${early ? 'brake early' : 'wait late'} - heat up, 10 seconds lost`);
      this.resetLeg();
    }
  }

  private resetLeg() {
    // put the car back ahead of the current target so the turn can be called again
    const t = TARGETS[this.leg];
    if (this.car && !this.car.destroyed) {
      try {
        this.car.body.setTranslation({ x: t.x - 14, y: this.groundY(t.x - 14, t.z) + 1.2, z: t.z }, true);
        this.car.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.car.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* body gone */ }
      this.car.input.handbrake = false; this.car.input.throttle = 0; this.car.input.steer = 0;
    }
  }

  private finish() {
    this.running = false;
    if (this.car) this.car.input.throttle = 0;
    this.game.bus.emit('mission', { kind: 'pass', id: 'getaway-driver-roulette' });
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'driver roulette' });
    this.game.hud.toast('GETAWAY SURVIVED', `+${PAY.big} dollars - 4 drivers, 4 clean turns`);
    if (this.leg >= this.best) { this.best = this.leg; try { localStorage.setItem('havocbay-getaway-roulette', JSON.stringify({ best: this.best })); } catch { /* private */ } }
    this.setHud('');
  }

  stop(win = false) {
    if (!this.running) return;
    this.running = false;
    if (this.car) { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; }
    if (!win) { this.game.bus.emit('mission', { kind: 'fail', id: 'getaway-driver-roulette' }); this.game.hud.toast('GETAWAY LOST', `Leg ${this.leg + 1} of 4 - the wheel is yours again`); }
    this.setHud('');
  }

  private driveCar(d: number) {
    const v = this.car;
    if (!v || v.destroyed) return;
    const t = TARGETS[this.leg];
    const px = v.position.x, pz = v.position.z;
    const fx = Math.sin(v.yaw), fz = Math.cos(v.yaw);
    const dx = t.x - px, dz = t.z - pz;
    const dist = Math.hypot(dx, dz);
    const ang = Math.atan2(fz * dx - fx * dz, fx * dx + fz * dz);
    let steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    if (this.wobble > 0) { this.wobble -= d; steer += Math.sin(this.wobble * 14) * 0.7; }
    v.input.steer = THREE.MathUtils.clamp(steer, -1, 1);
    v.input.throttle = dist > 7 ? 0.85 : 0.35;
    v.input.handbrake = false;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const p = this.game.player.position;
    const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (!this.running) {
      if (this.open() && !this.game.dead) {
        if (nearStart) (this.game as any).interact?.offer({
          id: 'getaway-roulette-start', x: CX, y: this.groundY(CX, CZ) + 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
          label: `Driver roulette - 4 legs, +${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(nearStart ? `DRIVE - 4 drivers, call each turn - ${OPEN_H}:00-${CLOSE_H}:00` : '');
      } else this.setHud('');
      if (this.open()) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      // idle drivers shift by the car so the spot stays alive
      for (let i = 0; i < this.drivers.length; i++) this.drivers[i].update?.(d);
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false); return; }
    this.blip.x = TARGETS[this.leg].x; this.blip.z = TARGETS[this.leg].z;
    this.game.frameBlips.push(this.blip);
    this.driveCar(d);
    // 10 Hz style / window check only in a run
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) {
      this.checkAcc = 0;
      const v = this.car;
      if (v && !v.destroyed) {
        const t = TARGETS[this.leg];
        const dist = Math.hypot(v.position.x - t.x, v.position.z - t.z);
        if (dist < MISS_D) { this.timeLeft -= 10; this.wobble = 1.2; this.game.hud.toast('TOO LATE', 'Turn missed - 10 seconds lost'); this.resetLeg(); }
      }
      // pacing for fidgety drivers, calm for steady ones
      const cur = this.driverFor(this.order[this.leg]);
      if (cur) {
        const st = this.order[this.leg];
        if (!st.calm) {
          this.paceT += 0.1;
          const ox = Math.sin(this.paceT * 2.2) * 1.6;
          cur.object.position.x = CX + 2 + ox;
          try { cur.locomote(2.2); } catch { /* not ready */ }
        } else {
          try { cur.locomote(0); } catch { /* not ready */ }
        }
      }
    }
    const st = this.order[this.leg];
    // call offers every frame (arbiter); window split at EARLY_MIN metres from the ring
    const v = this.car;
    if (v && !v.destroyed) {
      const t = TARGETS[this.leg];
      const dist = Math.hypot(v.position.x - t.x, v.position.z - t.z);
      if (dist <= EARLY_MAX && dist > EARLY_MIN) (this.game as any).interact?.offer({ id: 'getaway-early', x: t.x, y: this.groundY(t.x, t.z) + 1, z: t.z, r: 30, priority: 6, vehicleOk: true, label: 'Call the turn EARLY', act: () => this.call(true) });
      else if (dist <= EARLY_MIN && dist >= MISS_D) (this.game as any).interact?.offer({ id: 'getaway-late', x: t.x, y: this.groundY(t.x, t.z) + 1, z: t.z, r: 30, priority: 6, vehicleOk: true, label: 'Call the turn LATE', act: () => this.call(false) });
    }
    this.setHud(`${st.name} - ${st.look}  |  Leg ${this.leg + 1}/4 - ${Math.ceil(this.timeLeft)}s`);
    for (const m of this.drivers) m.update?.(d);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, leg: this.leg, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), driver: this.running ? this.order[this.leg]?.name : null, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.clearCar();
    for (const d of this.drivers) this.group.remove(d.object);
    this.drivers.length = 0;
    this.batch.dispose();
    this.startRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).getawayDriverRoulette;
  }
}
