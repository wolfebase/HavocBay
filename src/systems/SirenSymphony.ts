import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';

const CX = 41, CZ = -164;
const NEAR = 300;
const RUN_TIME = 240;
const OPEN_H = 18, CLOSE_H = 1;
const CRASH_DIST = 7.5;
const APEX_RANGE = 22;
const MAX_COPS = 3;

interface Corner { x: number; z: number }
const CORNERS: Corner[] = [
  { x: 0, z: -164 },
  { x: 82, z: -164 },
  { x: 82, z: -246 },
  { x: 0, z: -246 },
];

interface Cop {
  v: Vehicle | null;
  mesh: THREE.Group | null;
  role: 'pair' | 'chaser';
  x: number; z: number; yaw: number; speed: number;
  tx: number; tz: number;
}

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _col = new THREE.Color();

export class SirenSymphony implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private cops: Cop[] = [];
  private cones: InstBatch | null = null;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private beaconMat: THREE.MeshStandardMaterial | null = null;
  private localGeo: THREE.BufferGeometry | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ - 11, color: '#ff3355', size: 9 };
  private active = false;
  private timeLeft = 0;
  private cornerIdx = 0;
  private done = 0;
  private acc = 0;
  private respawnT = 0;
  private boxedT = 0;
  private disposed = false;
  private t = 0;

  constructor(private game: Game) {
    (game as any).sirenSymphony = this;
    this.group.name = 'siren-symphony';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7733 });
    this.cones && (this.cones.visible = false);
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(CX - 10.5 + i * 3, 0, CZ - 11.6);
      this.cones.setMatrixAt(i, _m);
      this.cones.setColorAt(i, _col.setHex(i % 2 ? 0xff7733 : 0x223366));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ - 11, scale: 6, color: 0xff3355, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3c2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'sirensymphony', name: 'SIREN SYMPHONY', glyph: 'S', bg: '#7a1020',
        rows: () => [
          { t: 'Siren Symphony', s: this.active ? `${this.done}/4 corners - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ff3355' },
          { t: 'Start a symphony', s: `${PAY.job} dollars per crash pair`, act: () => this.start() },
        ],
      });
    }
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const post = (x: number, z: number) => {
      const g = new THREE.BoxGeometry(0.4, 3.6, 0.4).toNonIndexed(); g.translate(x, 1.8, z); parts.push(g);
    };
    post(CX - 5, CZ - 11); post(CX + 5, CZ - 11);
    const beam = new THREE.BoxGeometry(11.4, 0.4, 0.4).toNonIndexed(); beam.translate(CX, 3.7, CZ - 11); parts.push(beam);
    const foot = new THREE.BoxGeometry(3.2, 0.5, 3.2).toNonIndexed(); foot.translate(CX, 0.25, CZ - 11); parts.push(foot);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x2c3440, roughness: 0.5, metalness: 0.6 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.beaconMat = mats.unique({ color: 0x330011, emissive: 0xff1133, emissiveIntensity: 1.4, roughness: 0.3 });
    const beacon = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.55, 1.1), this.beaconMat);
    beacon.position.set(CX, 4.05, CZ - 11);
    beacon.castShadow = false;
    beacon.userData.hero = true;
    this.group.add(beacon);
    const domeGeo = new THREE.BoxGeometry(1.4, 0.3, 1.4).toNonIndexed(); domeGeo.translate(CX, 0.65, CZ - 11);
    const dome = new THREE.Mesh(domeGeo, mats.std({ color: 0x111111, emissive: 0xff3344, emissiveIntensity: 0.8, roughness: 0.4 }));
    dome.castShadow = false;
    this.group.add(dome);
  }

  busy(): boolean { return this.active; }
  start() { this.startRun(true); }
  stop() { this.endRun(false, true); }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private startRun(force: boolean) {
    if (this.active || this.disposed) return;
    if (!force && !this.openHours()) {
      this.game.hud.toast('SIREN SYMPHONY CLOSED', `Opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`);
      return;
    }
    this.clearCops();
    this.active = true;
    this.timeLeft = RUN_TIME;
    this.cornerIdx = 0;
    this.done = 0;
    this.acc = 0;
    this.respawnT = 0;
    this.boxedT = 0;
    this.cones && (this.cones.visible = true);
    this.spawnChaser();
    this.spawnPair();
    try { this.game.wanted?.addHeat(30); } catch { /* wanted optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'siren-symphony', text: 'Crash 4 pairs of cops into each other at the blipped corners' });
    this.game.hud.toast('SIREN SYMPHONY', 'Conduct the cops - thread corners so pairs take the same line');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ - 11) }); } catch { /* optional */ }
  }

  private makeCop(x: number, z: number, yaw: number, role: 'pair' | 'chaser'): Cop | null {
    const cop: Cop = { v: null, mesh: null, role, x, z, yaw, speed: 0, tx: x, tz: z };
    if (typeof (this.game as any).spawnVehicle === 'function') {
      try {
        const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, 0x2244cc);
        v.driver = 'ai';
        v.siren = true;
        v.input.throttle = 1; v.input.steer = 0; v.input.handbrake = false;
        cop.v = v;
        return cop;
      } catch { cop.v = null; }
    }
    const mesh = this.makeLocalCar(x, z, yaw);
    if (!mesh) return null;
    cop.mesh = mesh;
    return cop;
  }

  private makeLocalCar(x: number, z: number, yaw: number): THREE.Group | null {
    if (!this.localGeo) {
      const body = new THREE.BoxGeometry(1.9, 0.55, 4.2).toNonIndexed(); body.translate(0, 0.55, 0);
      const cabin = new THREE.BoxGeometry(1.7, 0.55, 2.2).toNonIndexed(); cabin.translate(0, 1.05, -0.2);
      const bar = new THREE.BoxGeometry(1.6, 0.18, 0.5).toNonIndexed(); bar.translate(0, 1.38, -0.2);
      const g = mergeGeometries([body, cabin, bar], false);
      if (!g) return null;
      this.localGeo = g;
    }
    const mesh = new THREE.Mesh(this.localGeo, mats.std({ color: 0x2244cc, roughness: 0.35, metalness: 0.5 }));
    mesh.position.set(x, 0.35, z);
    mesh.rotation.y = yaw;
    mesh.castShadow = false;
    const g = new THREE.Group();
    g.add(mesh);
    this.group.add(g);
    return g;
  }

  private spawnPair() {
    if (this.cops.length >= MAX_COPS) return;
    const c = CORNERS[this.cornerIdx];
    const flip = this.cornerIdx % 2 === 1;
    const ax = flip ? c.x + 42 : c.x - 42;
    const ay = flip ? Math.PI / 2 : -Math.PI / 2;
    const bx = flip ? c.x - 2.2 : c.x + 2.2;
    const bz = flip ? c.z + 42 : c.z - 42;
    const by = flip ? Math.PI : 0;
    const a = this.makeCop(ax, c.z + 2.2, ay, 'pair');
    if (a) { a.tx = c.x; a.tz = c.z; this.cops.push(a); }
    const b = this.makeCop(bx, bz, by, 'pair');
    if (b) { b.tx = c.x; b.tz = c.z; this.cops.push(b); }
  }

  private spawnChaser() {
    const p = this.game.player.position;
    const c = this.makeCop(p.x + 34, p.z, Math.PI / 2, 'chaser');
    if (!c) return;
    c.tx = p.x; c.tz = p.z;
    this.cops.push(c);
  }

  private clearCops() {
    for (const c of this.cops) {
      if (c.v && !c.v.destroyed && this.game.player.vehicle !== c.v) {
        try { this.game.removeVehicle(c.v); } catch { /* already gone */ }
      }
      if (c.mesh) { this.group.remove(c.mesh); c.mesh = null; }
    }
    this.cops.length = 0;
  }

  private removePair() {
    for (let i = this.cops.length - 1; i >= 0; i--) {
      const c = this.cops[i];
      if (c.role !== 'pair') continue;
      if (c.v && !c.v.destroyed && this.game.player.vehicle !== c.v) {
        try { this.game.removeVehicle(c.v); } catch { /* gone */ }
      }
      if (c.mesh) this.group.remove(c.mesh);
      this.cops.splice(i, 1);
    }
  }

  private steerVehicle(v: Vehicle, tx: number, tz: number, dt: number) {
    const f = v.forward();
    const toX = tx - v.position.x, toZ = tz - v.position.z;
    const dist = Math.hypot(toX, toZ);
    const ang = Math.atan2(f.z * toX - f.x * toZ, f.x * toX + f.z * toZ);
    let steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    let throttle = 1;
    if (Math.abs(ang) > 1.9 && dist < 25) { throttle = -0.7; steer = -steer; }
    else if (Math.abs(ang) > 0.6 && Math.abs(v.speed) > 16) throttle = 0.15;
    if (dist < 5 && Math.abs(v.speed) > 6) throttle = 0.25;
    v.input.throttle = throttle;
    v.input.steer = steer;
    v.input.handbrake = Math.abs(ang) > 1.1 && Math.abs(v.speed) > 12 && throttle > 0;
    void dt;
  }

  fixedUpdate(dt: number) {
    if (!this.active || this.disposed) return;
    const p = this.game.player.position;
    for (const c of this.cops) {
      if (c.role === 'chaser') { c.tx = p.x; c.tz = p.z; }
      if (c.v) {
        if (c.v.destroyed) continue;
        this.steerVehicle(c.v, c.tx, c.tz, dt);
      } else if (c.mesh) {
        const dx = c.tx - c.x, dz = c.tz - c.z;
        const want = Math.atan2(dx, dz);
        let off = Math.atan2(Math.sin(want - c.yaw), Math.cos(want - c.yaw));
        c.yaw += THREE.MathUtils.clamp(off * 2.2 * dt, -2.4 * dt, 2.4 * dt);
        c.speed = Math.min(16, Math.max(6, c.speed + dt * 8));
        c.x += Math.sin(c.yaw) * c.speed * dt;
        c.z += Math.cos(c.yaw) * c.speed * dt;
        c.mesh.position.set(c.x, 0, c.z);
        c.mesh.rotation.y = c.yaw;
      }
    }
  }

  private copPos(c: Cop, out: { x: number; z: number }) {
    if (c.v) { out.x = c.v.position.x; out.z = c.v.position.z; }
    else { out.x = c.x; out.z = c.z; }
  }

  private tick() {
    this.timeLeft -= 1;
    if (this.timeLeft <= 0) { this.endRun(false, false); return; }
    if (this.respawnT > 0) {
      this.respawnT -= 1;
      if (this.respawnT <= 0) this.spawnPair();
      return;
    }
    const pair: Cop[] = [];
    for (const c of this.cops) if (c.role === 'pair' && !(c.v?.destroyed)) pair.push(c);
    if (pair.length < 2) {
      this.respawnT = 2;
      return;
    }
    const c0 = CORNERS[this.cornerIdx];
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 };
    this.copPos(pair[0], a); this.copPos(pair[1], b);
    const da = Math.hypot(a.x - c0.x, a.z - c0.z);
    const db = Math.hypot(b.x - c0.x, b.z - c0.z);
    const between = Math.hypot(a.x - b.x, a.z - b.z);
    const spA = pair[0].v ? Math.abs(pair[0].v.speed) : pair[0].speed;
    const spB = pair[1].v ? Math.abs(pair[1].v.speed) : pair[1].speed;
    if (between < CRASH_DIST && da < APEX_RANGE && db < APEX_RANGE && spA > 2 && spB > 2) {
      this.onCrash(c0.x, c0.z);
      return;
    }
    if (da > 32 && db > 32) {
      this.game.hud.toast('THEY MISSED', 'The pair took different lines - restaging at this corner');
      this.removePair();
      this.respawnT = 2;
    }
  }

  private onCrash(x: number, z: number) {
    this.done++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'siren symphony crash' });
    this.game.bus.emit('explosion', { position: new THREE.Vector3(x, 0.6, z), radius: 3.5 });
    this.game.hud.toast('CRASH PAIR!', `+${PAY.job} dollars - ${this.done}/4 corners conducted`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_heavy_000.ogg', { volume: 0.6, position: _v.set(x, 1, z) }); } catch { /* optional */ }
    this.removePair();
    if (this.done >= CORNERS.length) { this.endRun(true, false); return; }
    this.cornerIdx = Math.min(this.done, CORNERS.length - 1);
    this.respawnT = 1.5;
  }

  private endRun(success: boolean, silent: boolean) {
    if (!this.active) return;
    this.active = false;
    this.clearCops();
    this.cones && (this.cones.visible = false);
    this.setHud('');
    if (silent) return;
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'siren symphony gig - all 4 crashes' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'siren-symphony' });
      this.game.hud.toast('GIG BANKED', `All 4 pairs crashed - bonus ${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'siren-symphony' });
      this.game.hud.toast('SYMPHONY OVER', `Only ${this.done}/4 corners conducted`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    this.t += dt;
    if (this.beaconMat) this.beaconMat.emissiveIntensity = 1.1 + Math.sin(this.t * 7) * 0.9;
    const open = this.openHours();
    this.startRing?.setVisible(!this.active && open);
    if (this.active) {
      const c = CORNERS[this.cornerIdx];
      this.blip.x = c.x; this.blip.z = c.z; this.blip.color = '#ff3355';
      this.game.frameBlips.push(this.blip);
      this.setHud(`SIREN SYMPHONY ${this.done}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s - conduct the pair into the blip`);
      const p = this.game.player.position;
      const slow = this.game.player.vehicle ? Math.abs(this.game.player.vehicle.speed) < 1.5 : this.game.player.moveSpeed < 0.5;
      let near = 0;
      const q = { x: 0, z: 0 };
      for (const c of this.cops) {
        this.copPos(c, q);
        if ((q.x - p.x) ** 2 + (q.z - p.z) ** 2 < 81) near++;
      }
      if (slow && near >= 2 && !this.game.dead) {
        this.boxedT += dt;
        if (this.boxedT >= 5) {
          this.boxedT = 0;
          this.timeLeft = Math.max(1, this.timeLeft - 10);
          try { this.game.wanted?.addHeat(25); } catch { /* optional */ }
          this.game.hud.toast('BOXED IN', '+25 heat - cost 10 seconds');
        }
      } else this.boxedT = Math.max(0, this.boxedT - dt * 2);
      this.acc += dt;
      if (this.acc >= 1) { this.acc -= 1; this.tick(); }
    } else {
      this.setHud('');
      if (open) this.game.frameBlips.push(this.blip);
    }
    const interact = (this.game as any).interact;
    if (!interact || typeof interact.offer !== 'function' || this.game.dead || this.active) return;
    const p = this.game.player.position;
    if (!open) return;
    if ((p.x - CX) ** 2 + (p.z - (CZ - 11)) ** 2 < 36) {
      interact.offer({
        id: 'siren-symphony-start', x: CX, y: 1, z: CZ - 11, r: 6, priority: 3, vehicleOk: true,
        label: `Start Siren Symphony - ${PAY.job} dollars per crash pair`,
        act: () => this.startRun(false),
      });
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      done: this.done,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      cops: this.cops.length,
      corner: this.cornerIdx,
      open: this.openHours(),
    };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, true);
    this.clearCops();
    this.cones?.dispose();
    this.startRing?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.geometry !== this.localGeo) m.geometry.dispose();
    });
    if (this.localGeo) this.localGeo.dispose();
    this.beaconMat?.dispose();
    delete (this.game as any).sirenSymphony;
  }
}
