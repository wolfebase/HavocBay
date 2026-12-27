import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -164, CZ = 328; // road intersection (82-grid)
const SX = -164, SZ = 339; // start: 11 m off the z=328 road centre, on the sidewalk
const COP_LANE = 321.6; // westbound lane, 6.4 m north of centre
const PLAYER_LANE = 334.4; // eastbound lane
const COP_X0 = -110, COP_X1 = -238;
const NEAR = 300, RUN_TIME = 180;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

export class CopJoust implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private cones: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private mirrors: InstHandle[] = [];
  private beam: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ff3344', size: 9 };
  private disposed = false;
  private active = false;
  private mirrorsBroken = 0;
  private learned = 0; // wide passes taught the cop to brake
  private timeLeft = 0;
  private checkAcc = 0;
  private armed = true; // mirror not yet taken on this pass
  private prevDx = 0;
  private minLat = 99;
  private prevDist = 99;
  private ramCd = 0;
  private brakeT = 0;
  private cop: Vehicle | null = null;
  private displayCar: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackGeos: THREE.BufferGeometry[] = [];
  private fbX = COP_X0;
  private fbSpeed = 0;

  constructor(private game: Game) {
    (game as any).copJoust = this;
    this.group.name = 'cop-joust';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnDisplayCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private hour(): number { const h = this.game.gfx.timeOfDay; return typeof h === 'number' && isFinite(h) ? h : 14; }
  private open(): boolean { return this.hour() >= 12 && this.hour() < 19; }
  busy(): boolean { return this.active; }

  private build() {
    const arch = props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'COP JOUST', color: 0xff3344 });
    arch.userData.noBatch = true; arch.visible = false; this.arch = arch;
    props.add(this.group, 'sign', { x: SX + 12, z: SZ + 0.5, rotY: Math.PI, text: 'COP JOUST', color: 0xff3344 });
    props.add(this.group, 'lamp', { x: -180, z: SZ + 0.4, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: -148, z: SZ + 0.4, color: 0xffd98a });
    props.add(this.group, 'crates', { x: -176, z: SZ + 1.4, rotY: 0.2, color: 0x8a6a40 });
    props.add(this.group, 'barrier', { x: -148, z: SZ - 1.2, rotY: Math.PI / 2, color: 0xff3344 });
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7722 });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(-182 + i * 5.4, 0, SZ + 0.6);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _c.setHex(0xff7722));
    }
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: PLAYER_LANE, scale: 3, color: 0xff3344, owner: this.group });
    this.beam = inst.add('beam', { x: COP_X0, y: 0, z: COP_LANE, sx: 1.4, sy: 20, sz: 1.4, color: 0xff3344, owner: this.group });
    this.beam.setVisible(false);
    for (let i = 0; i < 3; i++) {
      this.mirrors.push(inst.add('orb', { x: COP_X0, y: 1.1, z: COP_LANE + (i === 1 ? 0 : i === 0 ? -1.05 : 1.05), scale: 0.18, color: 0xffd23f, owner: this.group }));
    }
  }

  private trySpawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c?: number) => Vehicle) | undefined;
      if (typeof spawn !== 'function') return null;
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      const v = spawn.call(this.game, k, new THREE.Vector3(x, 0.9, z), yaw, color);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v ?? null;
    } catch { return null; }
  }

  private spawnDisplayCar() { this.displayCar = this.trySpawn('sedan', -150, SZ + 0.5, Math.PI / 2, 0x2a6fd8); }

  private buildFallbackCop() {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 0.55, 4.3).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cabin = new THREE.BoxGeometry(1.6, 0.5, 2.1).toNonIndexed(); cabin.translate(0, 1.05, -0.2); parts.push(cabin);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.fallbackGeos.push(geo);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1a4fd8, roughness: 0.35, metalness: 0.5 }));
    mesh.castShadow = false;
    g.add(mesh);
    for (const [wx, wz] of [[0.95, 1.4], [-0.95, 1.4], [0.95, -1.4], [-0.95, -1.4]] as const) {
      const wg = new THREE.CylinderGeometry(0.38, 0.38, 0.3, 12); wg.rotateZ(Math.PI / 2); wg.translate(wx, 0.38, wz);
      this.fallbackGeos.push(wg);
      const wheel = new THREE.Mesh(wg, mats.std({ color: 0x151515, roughness: 0.9 }));
      wheel.castShadow = false;
      g.add(wheel);
    }
    g.position.set(this.fbX, 0, COP_LANE); g.rotation.y = -Math.PI / 2;
    this.group.add(g);
    this.fallback = g;
  }

  private copPos(out: THREE.Vector3): THREE.Vector3 | null {
    if (this.cop && !this.cop.destroyed) return this.cop.position;
    if (this.fallback) return out.set(this.fbX, 0, COP_LANE);
    return null;
  }
  private copSpeed(): number {
    if (this.cop && !this.cop.destroyed) return Math.abs(this.cop.speed);
    return this.fbSpeed;
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Cop Joust runs 12:00-19:00'); return; }
    this.active = true; if (this.arch) this.arch.visible = true;
    this.mirrorsBroken = 0; this.learned = 0; this.timeLeft = RUN_TIME;
    this.armed = true; this.prevDx = 0; this.minLat = 99; this.prevDist = 99; this.ramCd = 0; this.brakeT = 0;
    this.checkAcc = 0;
    this.cop = this.trySpawn('police' in VEHICLE_SPECS ? 'police' : 'muscle', COP_X0, COP_LANE, -Math.PI / 2, 0x1a4fd8);
    if (this.cop) { this.cop.driver = 'ai'; this.cop.input.handbrake = false; }
    else { this.fbX = COP_X0; this.fbSpeed = 0; this.buildFallbackCop(); }
    for (const m of this.mirrors) m.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'cop-joust', text: 'Break 3 cop mirrors head-on' });
    this.game.hud.toast('COP JOUST', `Pass within 1 m head-on at 25+ km/h - ${PAY.gig} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(SX, 1, SZ) });
  }

  stop(paid: boolean) {
    if (!this.active) return;
    this.active = false; if (this.arch) this.arch.visible = false;
    this.setHud('');
    if (paid) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cop joust' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cop-joust' });
      this.game.hud.toast('JOUST WON', `All 3 mirrors broken - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cop-joust' });
      this.game.hud.toast('JOUST OVER', `${this.mirrorsBroken}/3 mirrors broken`);
    }
    this.releaseCop();
  }
  cancel() { this.stop(false); }
  abort() { this.stop(false); }

  private releaseCop() {
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      try { this.game.removeVehicle(this.cop); } catch { /* gone */ }
    }
    this.cop = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.beam?.setVisible(false);
    for (const m of this.mirrors) m.setVisible(false);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private targetCopSpeed(): number {
    let t = 13.5 * Math.pow(0.8, this.mirrorsBroken); // 20% slower per broken mirror
    if (this.learned > 0 && this.brakeT > 0) t *= 0.45;
    else if (this.learned > 0) t *= 0.85;
    return Math.max(5, t);
  }

  private driveCop(d: number) {
    const target = this.targetCopSpeed();
    if (this.cop && !this.cop.destroyed) {
      const v = this.cop;
      const want = -Math.PI / 2;
      const diff = Math.atan2(Math.sin(want - v.yaw), Math.cos(want - v.yaw));
      v.input.handbrake = false;
      v.input.steer = THREE.MathUtils.clamp(-diff * 1.8, -1, 1);
      v.input.throttle = v.speed < target - 0.5 ? 0.85 : v.speed > target + 0.5 ? -0.5 : 0.15;
      if (v.position.x < COP_X1) { // loop back to the start of the duel
        v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
        try {
          this.game.removeVehicle(v);
        } catch { /* gone */ }
        this.cop = this.trySpawn('police' in VEHICLE_SPECS ? 'police' : 'muscle', COP_X0, COP_LANE, -Math.PI / 2, 0x1a4fd8);
        if (this.cop) { this.cop.driver = 'ai'; this.cop.input.handbrake = false; }
        else { this.fbX = COP_X0; this.fbSpeed = 0; this.buildFallbackCop(); }
      }
      return;
    }
    if (!this.fallback) return;
    this.fbSpeed = THREE.MathUtils.clamp(this.fbSpeed + d * (this.fbSpeed < target ? 5 : -9), 0, Math.max(target, 0.1));
    this.fbX -= this.fbSpeed * d;
    if (this.fbX < COP_X1) { this.fbX = COP_X0; this.fbSpeed = 0; }
    this.fallback.position.x = this.fbX;
  }

  private checkPass(pv: Vehicle) {
    const cp = this.copPos(_v);
    if (!cp) return;
    const dx = pv.position.x - cp.x;
    const dz = pv.position.z - cp.z;
    const dist = Math.hypot(dx, dz);
    if (this.prevDx !== 0 && Math.abs(this.prevDx) >= 4 && Math.sign(dx) !== Math.sign(this.prevDx) && Math.abs(dx) >= 2) {
      // a pass completed: wide (never inside 1 m) teaches the cop to brake
      if (this.minLat > 1.0 && this.minLat < 7 && this.armed) {
        this.learned++;
        this.brakeT = 6;
        this.game.hud.toast('TOO WIDE', 'He saw you coming - he will brake next time');
      }
      this.armed = true; this.minLat = 99;
    }
    if (Math.abs(dx) < 6) this.minLat = Math.min(this.minLat, Math.abs(dz));
    if (Math.abs(dx) > 7) this.armed = true;
    this.ramCd = Math.max(0, this.ramCd - 0.1);
    // ram: closing fast into the cop's body
    if (dist < 3.1 && this.prevDist < 30 && this.prevDist - dist > 1.0 && this.ramCd <= 0) {
      this.ramCd = 3;
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      try { this.game.wanted?.addHeat?.(15); } catch { /* wanted missing */ }
      this.game.hud.toast('RAMMED!', '10 seconds gone and 15 heat - thread the gap instead');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: _v.set(cp.x, 1, cp.z) });
    }
    // mirror: head-on, within 1 m laterally, over 25 km/h
    const closing = (dx < 0 && pv.speed > 1 && this.copSpeed() > 1) || (dx > 0 && pv.speed < -1 && this.copSpeed() > 1);
    if (this.armed && closing && Math.abs(dx) < 2.4 && Math.abs(dz) < 1.0 && pv.speedKmh > 25) {
      this.armed = false;
      this.mirrorsBroken++;
      this.game.hud.toast('MIRROR OFF!', `${this.mirrorsBroken}/3 - he slows 20%`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: _v.set(cp.x, 1, cp.z) });
      if (this.mirrors.length > 0) this.mirrors[this.mirrorsBroken - 1]?.setVisible(false);
      if (this.mirrorsBroken >= 3) { this.stop(true); return; }
    }
    this.prevDx = dx;
    this.prevDist = dist;
  }

  private syncMirrors() {
    const cp = this.copPos(_v);
    if (!cp) return;
    for (let i = 0; i < this.mirrors.length; i++) {
      if (i < this.mirrorsBroken) continue;
      const off = i === 0 ? -1.05 : i === 1 ? 0 : 1.05;
      this.mirrors[i].set(cp.x + (i === 1 ? -1.6 : 1.6), 1.1, cp.z + off, 0.18);
    }
    this.beam?.set(cp.x, 0, cp.z, 1);
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    if (!this.active) {
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'cop-joust-start', x: SX, y: 1, z: SZ, r: 9, priority: 4, vehicleOk: true,
          label: this.open() ? `Cop Joust - break 3 mirrors head-on, ${PAY.gig} dollars` : 'Cop Joust - runs 12:00-19:00',
          act: () => this.start(),
        });
      }
      if (this.open()) this.game.frameBlips.push(this.blip);
      return;
    }
    this.timeLeft -= d;
    this.brakeT = Math.max(0, this.brakeT - d);
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.stop(false); return; }
    if (this.game.dead) { this.stop(false); return; }
    this.driveCop(d);
    const pv = this.game.player.vehicle;
    const cp = this.copPos(_v);
    if (pv && !pv.destroyed && cp) {
      this.checkAcc += d;
      const nearCop = Math.hypot(pv.position.x - cp.x, pv.position.z - cp.z) < 25;
      if (nearCop && this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkPass(pv); if (!this.active) return; }
    }
    this.syncMirrors();
    this.beam?.setVisible(!!cp);
    if (cp) { this.blip.x = cp.x; this.blip.z = cp.z; this.game.frameBlips.push(this.blip); }
    const pvOk = !!pv && !pv.destroyed;
    this.setHud(`JOUST ${this.mirrorsBroken}/3 MIRRORS  ${Math.ceil(this.timeLeft)}s  ${pvOk ? `${Math.round(pv.speedKmh)} km/h - head-on within 1 m` : 'GET IN A CAR'}${this.learned > 0 ? '  HE IS BRAKING' : ''}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, mirrorsBroken: this.mirrorsBroken, learned: this.learned, timeLeft: Math.ceil(this.timeLeft), open: this.open(), cop: !!this.copPos(_v), hour: this.hour() };
  }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.setHud(''); }
    if (this.arch) this.arch.visible = false;
    this.releaseCop();
    if (this.displayCar && !this.displayCar.destroyed && this.game.player.vehicle !== this.displayCar) {
      try { this.game.removeVehicle(this.displayCar); } catch { /* gone */ }
    }
    this.displayCar = null;
    this.cones?.dispose(); this.cones = null;
    this.ring?.remove(); this.ring = null;
    this.beam?.remove(); this.beam = null;
    for (const m of this.mirrors) m.remove();
    this.mirrors = [];
    for (const g of this.fallbackGeos) g.dispose();
    this.fallbackGeos = [];
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).copJoust;
  }
}
