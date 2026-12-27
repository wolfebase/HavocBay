import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

// The fun is: a guard with a sight cone. The payroll guard sweeps the ground
// ahead of the van, so you shadow from the side and behind the cone - a
// shadow inside the cone makes the guard jump out and add heat. Shadow 4
// vans to the depot in 5 minutes pays PAY.heist; a cone sighting adds
// 10 heat, a lost van costs 10 seconds. On a flat east field, 11:00-19:00.
const CX = 1350, CZ = 416; // start field, 12 m off the country road
const SPAWN_X = 1270, DEPOT_X = 1470, ROAD_Z = 416;
const NEAR = 300;
const RUN_S = 300;
const NEED = 4;
const OPEN_H = 11, CLOSE_H = 19;
const CONE_RANGE = 16, CONE_HALF = 0.55;
const SHADOW_R = 30, LOST_R = 45;
const CHECK_S = 0.1; // cone check 10 Hz, only during a shadow

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export class PayrollVanShadow implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 12.6;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private rings!: InstBatch;
  private cone!: THREE.Mesh;
  private coneMat!: THREE.MeshBasicMaterial;
  private guard: CharacterModel | null = null;

  private running = false;
  private left = RUN_S;
  private done = 0;
  private van: Vehicle | null = null;
  private vanClean = true; // no cone sighting and not lost for this van
  private vanId = 0;
  private respawnT = 0;
  private checkAcc = 0;
  private sightStreak = 0;
  private spotCd = 0;
  private jumpT = 0; // guard jumping out to the front of the van
  private lostT = 0;
  private lastSeenHud = '';

  constructor(private game: Game) {
    (game as any).payrollVanShadow = this;
    this.group.name = 'payroll-van-shadow';
    this.game.gfx.scene.add(this.group);
    this.gy = this.heightAt(CX, CZ);
    this.build();
    this.coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.28, depthWrite: false });
    this.cone = new THREE.Mesh(
      new THREE.CircleGeometry(CONE_RANGE, 16, -Math.PI / 2 - CONE_HALF, CONE_HALF * 2).rotateX(-Math.PI / 2),
      this.coneMat,
    );
    this.cone.castShadow = false;
    this.cone.visible = false;
    this.group.add(this.cone);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 12.6;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'gantry', { x: CX - 2, z: CZ - 4, rotY: Math.PI / 2, text: 'PAYROLL', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 5, z: CZ + 3, rotY: 0.3, color: 0xb08a3a });
    props.add(this.group, 'neon', { x: CX + 0.5, y: gy + 4.2, z: CZ + 4, text: 'PAYROLL', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 3.5, color: 0xffd98a });
    props.add(this.group, 'barrels', { x: CX - 6.5, z: CZ - 3, color: 0xb0502e });
    props.add(this.group, 'crates', { x: DEPOT_X - 3, z: ROAD_Z + 4, rotY: -0.4, color: 0x8a8f96 });
    props.add(this.group, 'neon', { x: DEPOT_X - 1, y: this.heightAt(DEPOT_X, ROAD_Z) + 4.2, z: ROAD_Z + 4, text: 'DEPOT', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: DEPOT_X + 3, z: ROAD_Z - 4, color: 0xffd98a });
    // one ring batch: start ring, depot ring, shadow ring under the van
    this.rings = inst.batch('ring', 3, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    _m.makeScale(1.6, 1.6, 1.6); _m.setPosition(CX, gy + 0.06, CZ);
    this.rings.setMatrixAt(0, _m);
    _m.makeScale(2.6, 2.6, 2.6); _m.setPosition(DEPOT_X, this.heightAt(DEPOT_X, ROAD_Z) + 0.06, ROAD_Z);
    this.rings.setMatrixAt(1, _m);
    _m.makeScale(0, 0, 0);
    this.rings.setMatrixAt(2, _m);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private spawnVan() {
    const kind = 'van' in VEHICLE_SPECS ? 'van' : 'delivery' in VEHICLE_SPECS ? 'delivery' : 'sedan';
    const y = this.heightAt(SPAWN_X, ROAD_Z) + 0.9;
    try {
      this.van = this.game.spawnVehicle(kind, new THREE.Vector3(SPAWN_X, y, ROAD_Z), Math.PI / 2, 0xd8b13a);
    } catch { this.van = null; }
    this.vanId++;
    this.vanClean = true;
    this.sightStreak = 0;
    this.lostT = 0;
    if (this.van) {
      this.van.input.handbrake = false;
      if (!this.guard) {
        const g = new CharacterModel(MODELS.man);
        g.applyLook(randomLook('police', false, () => 0.4));
        g.whenReady.then(() => g.play('idle', 0)).catch(() => {});
        this.guard = g;
        this.group.add(g.object);
      }
      this.guard.object.visible = true;
      this.cone.visible = true;
    }
  }

  private clearVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    if (this.guard) this.guard.object.visible = false;
    this.cone.visible = false;
    _m.makeScale(0, 0, 0);
    this.rings.setMatrixAt(2, _m);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.left = RUN_S;
    this.done = 0;
    this.respawnT = 0;
    this.vanId = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'payroll-van-shadow', text: 'Shadow 4 payroll vans to the depot' });
    this.game.hud.toast('PAYROLL', 'Stay behind the guard cone - shadow 4 vans');
    this.spawnVan();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.clearVan();
    this.setHud('');
  }

  busy(): boolean { return this.running; }

  private finish(ok: boolean) {
    this.running = false;
    this.clearVan();
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'payroll-van-shadow' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'payroll shadow' });
      this.game.hud.toast('CLEAN SHADOW', `+${PAY.heist} dollars - not one guard spotted you`);
    } else {
      this.game.hud.toast('SHIFT OVER', 'The vans got away clean');
    }
  }

  private onSpotted() {
    this.vanClean = false;
    this.spotCd = 1.5;
    this.jumpT = 1.4;
    this.sightStreak = 0;
    try { this.game.wanted.addHeat(10); } catch { /* wanted optional */ }
    this.game.hud.toast('SPOTTED!', 'The guard jumped out - plus 10 heat');
    if (this.guard) this.guard.play('run', 0.1);
  }

  private stepVan(d: number) {
    const v = this.van;
    if (!v || v.destroyed) return;
    const vp = v.position;
    const dx = DEPOT_X - vp.x, dz = ROAD_Z - vp.z;
    const dist = Math.hypot(dx, dz);
    const want = Math.atan2(dx, dz);
    const off = wrapAngle(want - v.yaw);
    v.input.steer = THREE.MathUtils.clamp(-off * 1.8, -1, 1);
    const target = this.jumpT > 0 ? 13 : 9;
    if (dist < 7) { v.input.throttle = 0; v.input.handbrake = true; }
    else { v.input.handbrake = false; v.input.throttle = Math.abs(v.speed) < target ? 0.85 : 0.25; }
    // shadow ring under the van
    _m.makeScale(3, 3, 3); _m.setPosition(vp.x, vp.y - 1.0, vp.z);
    this.rings.setMatrixAt(2, _m);
    if (dist < 7) {
      const p = this.game.player.position;
      const nearVan = Math.hypot(p.x - vp.x, p.z - vp.z) < SHADOW_R;
      if (this.vanClean && nearVan) {
        this.done++;
        this.game.hud.toast(`VAN SHADOWED ${this.done}/${NEED}`, this.done >= NEED ? 'All four delivered unseen' : 'Stay out of the cone');
        if (this.done >= NEED) { this.finish(true); return; }
      } else {
        this.game.hud.toast('VAN LOST', 'It reached the depot without a shadow');
      }
      this.clearVan();
      this.respawnT = 4;
    }
    // guard walks alongside, sweeping the cone ahead of the van
    this.jumpT = Math.max(0, this.jumpT - d);
    if (this.guard) {
      const fwdX = Math.sin(v.yaw), fwdZ = Math.cos(v.yaw); // forward
      const sideX = Math.cos(v.yaw), sideZ = -Math.sin(v.yaw); // right of the van
      const jumpK = this.jumpT > 0 ? Math.min(1, (1.4 - this.jumpT) / 0.4) : 0;
      const gx = vp.x + sideX * -2.4 + fwdX * jumpK * 7; // left side, then jumps to the front
      const gz = vp.z + sideZ * -2.4 + fwdZ * jumpK * 7;
      const gy = this.heightAt(gx, gz);
      const g = this.guard;
      g.object.position.set(gx, gy, gz);
      this._guardYaw = v.yaw + Math.sin(this.game.time * 0.9) * CONE_HALF;
      g.object.rotation.y = this._guardYaw;
      g.locomote(Math.abs(v.speed));
      this.cone.position.set(gx, gy + 0.08, gz);
      this.cone.rotation.y = this._guardYaw;
      this.coneMat.color.setHex(this.jumpT > 0 || this.sightStreak > 0 ? 0xff4433 : this.sightStreak > 0 ? 0xffc833 : 0x66ff99);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!this.running) {
      if (this.open() && p && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'payroll-van-shadow', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Shadow the payroll vans - ${PAY.heist} dollars`,
          act: () => this.start(),
        });
        this.setHud(`PAYROLL ${OPEN_H}:00-${CLOSE_H}:00 - shadow 4 vans, stay out of the cone`);
      } else {
        this.setHud('');
        if (this.open() && p) this.game.frameBlips.push(this.blip);
      }
      return;
    }
    this.left -= d;
    if (this.left <= 0) { this.finish(false); return; }
    if (!this.van && this.respawnT > 0) {
      this.respawnT -= d;
      if (this.respawnT <= 0) this.spawnVan();
    }
    if (this.van) {
      this.stepVan(d);
      this.blip.x = this.van.position.x; this.blip.z = this.van.position.z;
      this.game.frameBlips.push(this.blip);
    }
    // cone check: 10 Hz, only while a shadow is live and the player is close
    this.spotCd = Math.max(0, this.spotCd - d);
    if (this.van && !this.van.destroyed && this.guard && p) {
      const vp = this.van.position;
      const pd = Math.hypot(p.x - vp.x, p.z - vp.z);
      if (pd < LOST_R) {
        this.lostT = 0;
        this.checkAcc += d;
        if (this.checkAcc >= CHECK_S) {
          this.checkAcc = 0;
          const gp = this.guard.object.position;
          const gdx = p.x - gp.x, gdz = p.z - gp.z;
          const gd = Math.hypot(gdx, gdz);
          const off = wrapAngle(Math.atan2(gdx, gdz) - this.guardYaw());
          const inCone = gd < CONE_RANGE && Math.abs(off) < CONE_HALF;
          if (inCone && this.spotCd <= 0) {
            this.sightStreak++;
            if (this.sightStreak >= 3) this.onSpotted();
          } else this.sightStreak = 0;
        }
      } else {
        this.lostT += d;
        if (this.lostT >= 3 && this.vanClean) {
          this.vanClean = false;
          this.lostT = 0;
          this.left = Math.max(0, this.left - 10);
          this.game.hud.toast('VAN LOST', 'Minus 10 seconds - get back alongside');
        }
      }
    }
    const mins = Math.floor(this.left / 60), secs = Math.floor(this.left % 60);
    const warn = this.sightStreak > 0 ? ' - IN THE CONE!' : '';
    const line = `PAYROLL ${this.done}/${NEED} - ${mins}:${secs < 10 ? '0' : ''}${secs}${warn}`;
    if (line !== this.lastSeenHud) { this.lastSeenHud = line; this.setHud(line); }
  }

  private guardYaw(): number {
    // recomputed in stepGuard below; stored on the instance for the cone check
    return this._guardYaw;
  }
  private _guardYaw = 0;

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      done: this.done, left: Math.round(this.left), open: this.open(),
      hasVan: !!this.van, vanId: this.vanId,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearVan();
    if (this.guard) { this.group.remove(this.guard.object); this.guard = null; }
    this.game.gfx.scene.remove(this.group);
    this.cone.geometry.dispose();
    this.coneMat.dispose();
    this.rings?.dispose();
    this.hud?.remove();
    delete (this.game as any).payrollVanShadow;
  }
}
