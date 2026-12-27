import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -314, CZ = -784;
const NEAR = 300;
const OPEN_H = 16, CLOSE_H = 22;
const RUN_TIME = 300;
const STACKS = 8;

// Barrier segments in local (dx, dz) metres from the course centre.
const SEGMENTS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-24, -14, -24, 8], [-12, -22, 8, -22], [18, -18, 18, 4], [6, 20, -18, 20],
  [-10, 6, 6, -6], [22, 12, 6, 18],
];
// Cone stacks in local metres, placed just behind barriers so a bounce finds them.
const STACK_POS: ReadonlyArray<readonly [number, number]> = [
  [-21.5, -6], [-2, -19.5], [15.5, -7], [12, 17], [-4, 2], [19.5, 16], [-14, 17.5], [2, -18],
];
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

interface Stack { x: number; z: number; hit: boolean; cones: InstHandle[] }
interface Seg { ax: number; az: number; bx: number; bz: number; nx: number; nz: number; cd: number }

export class RicochetPursuit implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private segs: Seg[] = [];
  private stacks: Stack[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5544', size: 9 };
  private disposed = false;
  private displayCop: Vehicle | null = null;
  private displayPlayer: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private playerCar: Vehicle | null = null;
  private spawnedPlayerCar = false;
  private running = false;
  private timeLeft = 0;
  private hitCount = 0;
  private catchCd = 0;
  private bounceFlash = 0;
  private flashMat: THREE.MeshBasicMaterial | null = null;

  constructor(private game: Game) {
    (game as any).ricochetPursuit = this;
    this.group.name = 'ricochet-pursuit';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private y(x: number, z: number): number { return this.game.city.heightAt(x, z); }

  private build() {
    for (const [ax, az, bx, bz] of SEGMENTS) {
      const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz) || 1;
      this.segs.push({ ax: CX + ax, az: CZ + az, bx: CX + bx, bz: CZ + bz, nx: -dz / len, nz: dx / len, cd: 0 });
      const ang = Math.atan2(-dz, dx); // barrier spans local +x
      for (let d = 1.5; d < len; d += 3) {
        const x = CX + ax + (dx * d) / len, z = CZ + az + (dz * d) / len;
        props.add(this.group, 'barrier', { x, y: this.y(x, z), z, rotY: ang, color: 0xff8830 });
      }
    }
    props.add(this.group, 'gantry', { x: CX, y: this.y(CX, CZ - 27), z: CZ - 27, text: 'RICOCHET\nPURSUIT', color: 0xff5544 });
    props.add(this.group, 'lamp', { x: CX - 14, y: this.y(CX - 14, CZ - 25), z: CZ - 25, color: 0xffd27a });
    props.add(this.group, 'lamp', { x: CX + 14, y: this.y(CX + 14, CZ - 25), z: CZ - 25, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX - 30, y: this.y(CX - 30, CZ + 26), z: CZ + 26, rotY: 0.7, color: 0xffffff });
    props.add(this.group, 'floodlight', { x: CX + 30, y: this.y(CX + 30, CZ + 26), z: CZ + 26, rotY: -0.7, color: 0xffffff });
    props.add(this.group, 'cones', { x: CX - 20, y: this.y(CX - 20, CZ - 24), z: CZ - 24, rotY: 0.3, color: 0xff6622 });
    props.add(this.group, 'cones', { x: CX + 20, y: this.y(CX + 20, CZ - 24), z: CZ - 24, rotY: -0.3, color: 0xff6622 });
    props.add(this.group, 'crates', { x: CX - 32, y: this.y(CX - 32, CZ - 22), z: CZ - 22, rotY: 0.4 });
    props.add(this.group, 'crates', { x: CX + 32, y: this.y(CX + 32, CZ - 22), z: CZ - 22, rotY: -0.3 });

    for (const [lx, lz] of STACK_POS) {
      const x = CX + lx, z = CZ + lz, gy = this.y(x, z);
      const cones: InstHandle[] = [];
      for (let i = 0; i < 3; i++) {
        cones.push(inst.add(prop('cone'), { x, y: gy + i * 0.52, z, owner: this.group }));
      }
      this.stacks.push({ x, z, hit: false, cones });
    }
    // Bounce flash ring at the gantry course mouth.
    this.flashMat = new THREE.MeshBasicMaterial({ color: 0xffee66, transparent: true, opacity: 0, depthWrite: false });
    const flash = new THREE.Mesh(new THREE.RingGeometry(2.2, 2.7, 28).rotateX(-Math.PI / 2), this.flashMat);
    flash.position.set(CX, this.y(CX, CZ - 24) + 0.15, CZ - 24);
    flash.userData.noBatch = true;
    this.group.add(flash);
    this.flashMat.userData = {};
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private spawnDisplayCars() {
    if (this.displayCop || this.displayPlayer) return;
    this.displayCop = this.game.spawnVehicle('police', new THREE.Vector3(CX + 8, this.y(CX + 8, CZ - 20) + 1, CZ - 20), 0);
    this.displayCop.siren = true;
    this.displayPlayer = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 8, this.y(CX - 8, CZ - 20) + 1, CZ - 20), 0, 0xd8121f);
    for (const c of [this.displayCop, this.displayPlayer]) { c.input.handbrake = true; c.driver = null; }
  }

  private removeDisplayCars() {
    for (const c of [this.displayCop, this.displayPlayer]) if (c && !c.destroyed) this.game.removeVehicle(c);
    this.displayCop = null; this.displayPlayer = null;
  }

  private start() {
    if (this.running || !this.open()) return;
    if (!charge(this.game, PAY.petty, 'ricochet pursuit entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`);
      return;
    }
    this.removeDisplayCars();
    for (const s of this.stacks) { s.hit = false; for (const c of s.cones) c.setVisible(true); }
    this.cop = this.game.spawnVehicle('police', new THREE.Vector3(CX + 18, this.y(CX + 18, CZ + 16) + 1, CZ + 16), Math.PI);
    this.cop.driver = 'ai'; this.cop.siren = true; (this.cop as any)._noSleep = true;
    if (this.game.player.vehicle && !this.game.player.vehicle.destroyed) {
      this.playerCar = this.game.player.vehicle; this.spawnedPlayerCar = false;
    } else {
      this.playerCar = this.game.spawnVehicle('sedan', new THREE.Vector3(CX - 18, this.y(CX - 18, CZ - 16) + 1, CZ - 16), 0, 0xd8121f);
      this.spawnedPlayerCar = true;
      this.game.hud.toast('GET IN YOUR CAR', 'The cop is loose - line up a barrier');
    }
    this.running = true; this.timeLeft = RUN_TIME; this.hitCount = 0; this.catchCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'ricochet-pursuit', text: 'Ricochet the cop into all 8 cone stacks' });
  }

  stop(finished = true) {
    if (!this.running) return;
    this.running = false;
    if (this.cop && !this.cop.destroyed) this.game.removeVehicle(this.cop);
    this.cop = null;
    if (this.spawnedPlayerCar && this.playerCar && !this.playerCar.destroyed) this.game.removeVehicle(this.playerCar);
    this.playerCar = null; this.spawnedPlayerCar = false;
    for (const s of this.stacks) { s.hit = false; for (const c of s.cones) c.setVisible(true); }
    this.setHud('');
    if (finished) this.game.bus.emit('mission', { kind: 'pass', id: 'ricochet-pursuit' });
  }

  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private copTarget(): { x: number; z: number } {
    const pv = this.game.player.vehicle;
    const p = pv && !pv.destroyed ? pv.position : this.game.player.position;
    const c = this.cop!.position;
    // Keep the chase inside the course: if the cop drifts out, turn it back to the middle.
    if ((c.x - CX) ** 2 + (c.z - CZ) ** 2 > 38 * 38) return { x: CX, z: CZ };
    return { x: p.x, z: p.z };
  }

  private steerCop(d: number) {
    const cop = this.cop!;
    const c = cop.position;
    const t = this.copTarget();
    const dx = t.x - c.x, dz = t.z - c.z;
    const f = cop.forward(_v);
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const steer = THREE.MathUtils.clamp(-ang * 2.2, -1, 1);
    const dist = Math.hypot(dx, dz);
    cop.input.steer = steer;
    cop.input.throttle = Math.abs(ang) > 1.6 && dist > 8 ? -0.6 : dist < 4 ? 0.35 : 0.95;
    cop.input.handbrake = false;
    void d;
  }

  private bounceCop() {
    const cop = this.cop!;
    if (cop.body.isSleeping()) return;
    const lv = cop.body.linvel();
    const c = cop.position;
    const speed = Math.hypot(lv.x, lv.z);
    if (speed < 5) return;
    for (const s of this.segs) {
      s.cd -= 0.016;
      if (s.cd > 0) continue;
      const ex = s.bx - s.ax, ez = s.bz - s.az, len2 = ex * ex + ez * ez || 1;
      let t = ((c.x - s.ax) * ex + (c.z - s.az) * ez) / len2;
      t = Math.max(0, Math.min(1, t));
      const px = s.ax + ex * t - c.x, pz = s.az + ez * t - c.z;
      const dist = Math.hypot(px, pz);
      const vn = lv.x * s.nx + lv.z * s.nz;
      if (dist < 2.4 && vn < 0) {
        const e = 0.88;
        const rx = lv.x - (1 + e) * vn * s.nx, rz = lv.z - (1 + e) * vn * s.nz;
        const rl = Math.hypot(rx, rz) || 1;
        const push = Math.max(0, 2.4 - dist) + 0.6;
        cop.body.setLinvel({ x: rx, y: lv.y, z: rz }, true);
        cop.body.setTranslation({ x: c.x + s.nx * push, y: c.y, z: c.z + s.nz * push }, true);
        cop.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        _q.setFromAxisAngle(_up, Math.atan2(rx / rl, rz / rl));
        cop.body.setRotation(_q, true);
        s.cd = 0.6;
        this.bounceFlash = 1;
        this.flashMat!.opacity = 0.9;
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: c });
        break;
      }
    }
  }

  private checkStacks() {
    const cop = this.cop!;
    const c = cop.position;
    const lv = cop.body.linvel();
    const speed = Math.hypot(lv.x, lv.z);
    for (const st of this.stacks) {
      if (st.hit) continue;
      if ((c.x - st.x) ** 2 + (c.z - st.z) ** 2 < 2.8 * 2.8 && speed > 3.5) {
        st.hit = true;
        for (const h of st.cones) h.setVisible(false);
        this.hitCount++;
        cop.body.setLinvel({ x: lv.x * 0.45, y: lv.y, z: lv.z * 0.45 }, true);
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ricochet cone stack' });
        this.game.hud.toast(`STACK DOWN ${this.hitCount}/8`, `+${PAY.petty} dollars - cop slowed`);
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactWood_medium_001.ogg', { volume: 0.5, position: c });
        if (this.hitCount === 5) {
          this.game.bus.emit('cash', { amount: PAY.job, reason: 'ricochet five stacks' });
          this.game.hud.toast('FIVE STACKS', `+${PAY.job} dollars bonus`);
        }
        if (this.hitCount >= STACKS) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'ricochet all stacks' });
          this.game.hud.toast('ALL 8 STACKS', `+${PAY.score} dollars - clean sheet`);
          this.stop(true);
          return;
        }
      }
    }
  }

  private checkCatch() {
    this.catchCd -= 0.016;
    if (this.catchCd > 0) return;
    const cop = this.cop!;
    const pv = this.game.player.vehicle;
    const p = pv && !pv.destroyed ? pv.position : this.game.player.position;
    const c = cop.position;
    if ((c.x - p.x) ** 2 + (c.z - p.z) ** 2 < 4.5 * 4.5) {
      this.catchCd = 3;
      const lost = takeUpTo(this.game, PAY.petty, 'cop caught you');
      this.game.wanted.addHeat(30);
      this.game.hud.toast('CAUGHT', lost > 0 ? `-${lost} dollars and +30 heat` : '+30 heat');
      cop.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      cop.body.setTranslation({ x: CX + 18, y: this.y(CX + 18, CZ + 16) + 1, z: CZ + 16 }, true);
      cop.body.setRotation(_q.setFromAxisAngle(_up, Math.PI), true);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.bounceFlash > 0) {
      this.bounceFlash = Math.max(0, this.bounceFlash - dt * 2.5);
      if (this.flashMat) this.flashMat.opacity = this.bounceFlash * 0.9;
    }
    if (this.running) this.game.frameBlips.push(this.blip);
    if (!this.running) {
      if (this.open() && !this.disposed) {
        this.spawnDisplayCars();
        const p = this.game.player.position;
        if (!this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - 27)) ** 2 < 49) {
          (this.game as any).interact?.offer({
            id: 'ricochet-pursuit', x: CX, y: this.y(CX, CZ - 27) + 1, z: CZ - 27, r: 6, priority: 3, vehicleOk: true,
            label: `Ricochet Pursuit - ${PAY.petty} dollars entry`,
            act: () => this.start(),
          });
        }
        this.setHud('');
      } else {
        this.removeDisplayCars();
        this.setHud('');
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.hitCount}/8 stacks`);
      this.stop(false);
      return;
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    this.setHud(`RICOCHET ${this.hitCount}/8 - ${mins}:${secs < 10 ? '0' : ''}${secs} left - bounce it, dont chase it`);
  }

  fixedUpdate(dt: number) {
    if (!this.running || !this.cop || this.cop.destroyed) return;
    this.steerCop(dt);
    this.bounceCop();
    this.checkStacks();
    if (this.running) this.checkCatch();
  }

  debug() {
    return { active: this.running, visible: this.group.visible, stacks: this.hitCount, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.removeDisplayCars();
    if (this.cop && !this.cop.destroyed) this.game.removeVehicle(this.cop);
    this.cop = null;
    for (const st of this.stacks) for (const c of st.cones) c.remove();
    this.stacks.length = 0;
    this.flashMat?.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).ricochetPursuit;
  }
}
