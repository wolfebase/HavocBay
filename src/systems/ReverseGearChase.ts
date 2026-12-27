import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const CX = 11;
const CZ = -60; // 22 m south of the old z = -82 road centre: x 11 m off the x = 0 road, z 22 m off the z = -82 road
const NEAR = 120;
const GOAL = 30;
const OPEN_H = 14;
const CLOSE_H = 20;

const _m = new THREE.Matrix4();

/** Reverse Gear Chase: the pot only grows backwards. Roll forward and it drains;
 *  a cop chasing forward can never quite catch a car that keeps backing away. */
export class ReverseGearChase implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle;
  private cones: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3bd8', size: 9 };
  private disposed = false;
  private active = false;
  private chain = 0;
  private pot = 0;
  private tickAcc = 0;
  private prevSpeed = 0;
  private bumpCool = 0;
  private best = 0;
  private starter: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private staticGeo: THREE.BufferGeometry | null = null;
  private textMat: THREE.MeshStandardMaterial | null = null;
  private textTex: THREE.CanvasTexture | null = null;
  private runShown = false;

  constructor(private game: Game) {
    (game as any).reverseGearChase = this;
    this.group.name = 'reverse-gear-chase';
    this.runGroup.name = 'reverse-gear-chase-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    // At rest: only the REVERSE sign and one 3 m gold ring at (11, -60); gantry, cones and cars are run-only.
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.62, 0.32), color: 0xff7a1a });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(CX + 0.4, 0, CZ - 8 + i * 2.3);
      this.cones.setMatrixAt(i, _m);
    }
    this.cones.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb0f2;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(localStorage.getItem('havocbay-reverse-gear-chase-best') || 0) || 0; } catch { /* first run */ }
  }

  private tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.index ? geo.toNonIndexed() : geo;
    const c = new THREE.Color(hex);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    return g;
  }

  private place(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
    const g = this.tint(geo, hex);
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
    return g;
  }

  private build() {
    const dark = 0x2e3136, steel = 0x5a5e64, pink = 0xff3bd8;
    const s: THREE.BufferGeometry[] = [];
    const rs: THREE.BufferGeometry[] = [], rglow: THREE.BufferGeometry[] = [];
    const gx = CX + 19;
    // Run only: gantry bars and pink light lines, plus the neon board.
    for (const dz of [-4.5, 4.5]) {
      rs.push(this.place(new THREE.BoxGeometry(0.5, 5.6, 0.5), dark, gx, 2.8, CZ + dz));
      rs.push(this.place(new THREE.BoxGeometry(1.3, 0.15, 1.3), 0x3a3d42, gx, 0.08, CZ + dz));
      rs.push(this.place(new THREE.BoxGeometry(0.12, 4.4, 0.12), steel, gx - 0.32, 2.2, CZ + dz));
    }
    rs.push(this.place(new THREE.BoxGeometry(0.6, 0.7, 10.4), dark, gx, 5.4, CZ));
    rglow.push(this.place(new THREE.BoxGeometry(0.06, 0.1, 10.4), pink, gx - 0.34, 5.85, CZ));
    rglow.push(this.place(new THREE.BoxGeometry(0.06, 0.1, 10.4), pink, gx - 0.34, 4.95, CZ));
    rs.push(this.place(new THREE.BoxGeometry(0.18, 1.1, 3.2), 0x14151c, CX, 3.2, CZ - 6));
    for (const dz of [-1.55, 1.55]) rglow.push(this.place(new THREE.BoxGeometry(0.06, 1.1, 0.06), pink, CX - 0.12, 3.2, CZ - 6 + dz));
    for (const dy of [-0.52, 0.52]) rglow.push(this.place(new THREE.BoxGeometry(0.06, 0.06, 3.2), pink, CX - 0.12, 3.2 + dy, CZ - 6));
    // At rest only the REVERSE sign post (its face is added in buildSigns); everything else is run-only.
    s.push(this.place(new THREE.BoxGeometry(0.15, 2.2, 0.15), 0x14151c, CX + 2.2, 1.1, CZ));
    s.push(this.place(new THREE.BoxGeometry(0.5, 0.12, 0.5), dark, CX + 2.2, 0.06, CZ));
    rs.push(this.place(new THREE.BoxGeometry(3, 0.7, 0.3), 0xd8d8d8, CX, 0.5, CZ + 15));
    for (const dx of [-1.3, 0, 1.3]) rs.push(this.place(new THREE.BoxGeometry(0.35, 0.18, 0.35), pink, CX + dx, 0.5, CZ + 15));
    for (const dx of [-1.3, 1.3]) rs.push(this.place(new THREE.BoxGeometry(0.15, 0.45, 0.15), dark, CX + dx, 0.22, CZ + 15));
    rglow.push(this.place(new THREE.BoxGeometry(3, 0.08, 0.08), pink, CX, 0.92, CZ + 15));
    this.staticGeo = mergeGeometries(s, false);
    s.forEach((g) => g.dispose());
    const runGeo = mergeGeometries(rs, false);
    const runGlowGeo = mergeGeometries(rglow, false);
    rs.forEach((g) => g.dispose()); rglow.forEach((g) => g.dispose());
    if (runGeo) {
      const mesh = new THREE.Mesh(runGeo, mats.std({ color: 0xffffff, vertexColors: true }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    if (runGlowGeo) {
      const mesh = new THREE.Mesh(runGlowGeo, mats.basic({ color: 0xffffff, vertexColors: true }));
      mesh.castShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.runGroup.add(mesh);
    }
    if (this.staticGeo) {
      const mesh = new THREE.Mesh(this.staticGeo, mats.std({ color: 0xffffff, vertexColors: true }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.buildSigns();
  }

  private buildSigns() {
    const cv = document.createElement('canvas'); cv.width = 1024; cv.height = 512;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#0a0b10'; c.fillRect(0, 0, 1024, 256);
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.font = '700 170px "Bebas Neue", Rajdhani, sans-serif';
    c.shadowColor = '#ff3bd8'; c.shadowBlur = 28; c.strokeStyle = '#ff3bd8'; c.lineWidth = 9; c.strokeText('REVERSE', 512, 128);
    c.shadowBlur = 0; c.strokeStyle = '#ffeef6'; c.lineWidth = 2.5; c.strokeText('REVERSE', 512, 128);
    const g = c.createLinearGradient(0, 256, 0, 512); g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8');
    c.fillStyle = g; c.fillRect(0, 256, 1024, 256);
    c.strokeStyle = '#d44bb0'; c.lineWidth = 6; c.strokeRect(10, 266, 1004, 236);
    c.fillStyle = '#a02a7e'; c.font = '700 110px "Bebas Neue", Rajdhani, sans-serif';
    c.fillText('BACK UP', 512, 350); c.fillText('ONLY', 512, 445);
    this.textTex = new THREE.CanvasTexture(cv); this.textTex.colorSpace = THREE.SRGBColorSpace; this.textTex.anisotropy = 4;
    this.textMat = new THREE.MeshStandardMaterial({ map: this.textTex, emissiveMap: this.textTex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6 });
    const plane = (w: number, h: number, x: number, y: number, z: number, top: boolean, runOnly: boolean) => {
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setY(i, top ? 0.5 + uv.getY(i) * 0.5 : uv.getY(i) * 0.5);
      const m = new THREE.Mesh(geo, this.textMat!);
      m.position.set(x, y, z); m.rotation.y = -Math.PI / 2; m.updateMatrix();
      (runOnly ? this.runGroup : this.group).add(m);
    };
    plane(5.5, 0.6, CX + 18.65, 5.4, CZ, true, true);
    plane(3.0, 0.9, CX - 0.11, 3.2, CZ - 6, true, true);
    plane(2.2, 2.0, CX + 2.12, 1.1, CZ, false, false); // the one sign that stays idle, on the post at (13, -60)
  }

  private syncRunVis() {
    if (this.runShown === this.active) return;
    this.runShown = this.active;
    this.runGroup.visible = this.active;
    this.cones.visible = this.active;
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume = 0.5) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* audio optional */ }
  }

  private left = 0;
  start() {
    if (this.active || this.disposed) return;
    const p = this.game.player;
    if (!p.vehicle) {
      try {
        const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
        this.starter = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ + 12), 0, 0xff3bd8);
        this.game.hud.toast('REVERSE GEAR CHASE', 'Get in the pink car - then only drive backwards');
      } catch { this.starter = null; }
    }
    const anchorPos = p.vehicle ? p.vehicle.position : p.position;
    try {
      this.cop = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(anchorPos.x, 0.9, anchorPos.z + 16), Math.PI);
      this.cop.driver = 'ai';
    } catch { this.cop = null; }
    this.active = true;
    this.left = 180;
    this.chain = 0;
    this.pot = 0;
    this.tickAcc = 0;
    this.prevSpeed = 0;
    this.bumpCool = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-gear-chase', text: 'Hold a 30s reverse chain - never roll forward' });
    this.game.hud.toast('REVERSE GEAR CHASE', 'Reverse only: pot grows backwards, drains 25/s going forward');
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
    this.setHud('REVERSE 0.0s / 30s - pot 0');
  }

  private dropCar(v: Vehicle | null): Vehicle | null {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { if (this.game.vehicles.includes(v)) this.game.removeVehicle(v); } catch { /* already gone */ }
    }
    return null;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.cop = this.dropCar(this.cop);
    this.starter = this.dropCar(this.starter);
    this.chain = 0;
    this.pot = 0;
    this.setHud('');
    this.ring.setColor(0xffd23f);
  }

  cancel() { this.stop(); }

  private bank() {
    if (!this.active) return;
    const double = this.pot > 1000;
    const pay = double ? PAY.gig * 2 : PAY.gig;
    this.best = Math.max(this.best, Math.round(this.pot));
    try { localStorage.setItem('havocbay-reverse-gear-chase-best', String(this.best)); } catch { /* private mode */ }
    this.game.bus.emit('cash', { amount: pay, reason: 'reverse gear chase' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-gear-chase', text: `Reverse chain banked - +${pay} dollars` });
    this.game.hud.toast(double ? 'DOUBLE BANK!' : 'CHAIN BANKED!', `30s backwards - +${pay} dollars${double ? ' (pot over 1000)' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    this.stop();
  }

  private bust(reason: string) {
    if (!this.active) return;
    this.chain = 0;
    this.pot = Math.max(0, this.pot - 100);
    this.game.hud.toast('CHAIN BUSTED', reason);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    this.ring.setColor(0xff4444);
  }

  /** 10 Hz scoring tick, only while the player is in a car. */
  private tick(dt: number) {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const sp = v.speed;
    if (sp <= -2) {
      this.chain += dt;
      this.pot += dt * (18 + (-sp) * 6);
      this.ring.setColor(0x3cdc5a);
    } else if (sp > 0.5) {
      this.pot = Math.max(0, this.pot - 25 * dt);
      if (this.prevSpeed <= 5 && sp > 5) {
        this.chain = Math.max(0, this.chain - 10);
        try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
        this.game.hud.toast('FORWARD ROLL!', 'Over 5 m/s: -10s chain, +heat');
        this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.4);
      }
      this.ring.setColor(0xffc833);
    }
    this.prevSpeed = sp;
    this.bumpCool -= dt;
    const cop = this.cop;
    if (cop && !cop.destroyed && this.bumpCool <= 0) {
      const dx = cop.position.x - v.position.x, dz = cop.position.z - v.position.z;
      if (dx * dx + dz * dz < 4.2 * 4.2 && Math.abs(cop.speed) > 8) {
        this.bumpCool = 2;
        this.bust('Cop bump over 8 m/s - chain reset');
      }
    }
  }

  private steerCop(dt: number) {
    const cop = this.cop;
    if (!cop || cop.destroyed) return;
    const target = this.game.player.vehicle ? this.game.player.vehicle.position : this.game.player.position;
    const px = cop.position.x, pz = cop.position.z;
    const tx = target.x - px, tz = target.z - pz;
    const dist = Math.hypot(tx, tz);
    if (dist < 0.01) return;
    const fx = Math.sin(cop.yaw), fz = Math.cos(cop.yaw);
    const ang = Math.atan2(fz * tx - fx * tz, fx * tx + fz * tz);
    let steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    let throttle = 1;
    // The cop chases FORWARD only: when the target is behind it, it brakes and turns
    // (slowly) instead of reversing, so backing away always gains ground.
    if (Math.abs(ang) > 2.2 && dist < 30) throttle = 0; // forward-only cop: turn in place, never back up
    const vmax = 26 * (1 - Math.min(0.55, Math.abs(ang) * 0.45));
    if (cop.speed > vmax && throttle > 0) throttle = -0.3;
    if (dist < 6) throttle = Math.abs(cop.speed) > 3 ? -0.5 : 0;
    if (Math.abs(cop.speed) < 0.8 && throttle > 0 && dist > 8) throttle = 0;
    cop.input.throttle = throttle;
    cop.input.steer = steer;
    cop.input.handbrake = false;
    void dt;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.syncRunVis();
    if (!near) { if (this.active) this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.isOpen();
    const p = this.game.player;
    if (!this.active && open && !this.game.dead) {
      this.game.frameBlips.push(this.blip);
      const ddx = p.position.x - CX, ddz = p.position.z - CZ;
      if (ddx * ddx + ddz * ddz < 144) {
        (this.game as any).interact?.offer({
          id: 'reverse-gear-chase-start', x: CX, y: 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
          label: `Reverse Gear Chase - 30s backwards, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
    }
    if (!this.active) return;
    this.game.frameBlips.push(this.blip);
    const v = p.vehicle;
    if (v) {
      this.tickAcc += d;
      if (this.tickAcc >= 0.1) {
        const steps = Math.min(3, Math.floor(this.tickAcc / 0.1));
        this.tickAcc -= steps * 0.1;
        for (let i = 0; i < steps; i++) this.tick(0.1);
      }
    } else {
      this.setHud(`REVERSE - get in a car - chain ${this.chain.toFixed(1)}s pot ${Math.round(this.pot)}`);
    }
    this.steerCop(d);
    this.left -= d;
    if (this.left <= 0) { this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-gear-chase' }); this.game.hud.toast('TOO LATE', 'No chain in three minutes'); this.stop(); return; }
    if (this.chain >= GOAL) {
      this.setHud(`CHAIN READY - pot ${Math.round(this.pot)} - bank now!`);
      (this.game as any).interact?.offer({
        id: 'reverse-gear-chase-bank', x: p.position.x, y: 1, z: p.position.z, r: 8, priority: 5, vehicleOk: true,
        label: this.pot > 1000 ? `Bank double - ${PAY.gig * 2} dollars` : `Bank the chain - ${PAY.gig} dollars`,
        act: () => this.bank(),
      });
    } else if (v) {
      this.setHud(`REVERSE ${this.chain.toFixed(1)}s / 30s - pot ${Math.round(this.pot)}`);
    }
    if (this.chain >= GOAL && !v) this.bank();
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      chain: Math.round(this.chain * 10) / 10,
      pot: Math.round(this.pot),
      goal: GOAL,
      open: this.isOpen(),
      hasCop: !!this.cop && !this.cop.destroyed,
      best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.cop = this.dropCar(this.cop);
    this.starter = this.dropCar(this.starter);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { if (o instanceof THREE.Mesh && o.geometry !== this.staticGeo) o.geometry.dispose(); });
    this.staticGeo?.dispose();
    this.staticGeo = null;
    this.textMat?.dispose(); this.textMat = null;
    this.textTex?.dispose(); this.textTex = null;
    this.ring.remove();
    this.cones.dispose();
    this.hud?.remove();
    delete (this.game as any).reverseGearChase;
  }
}
