/**
 * S2126 - Trailer Sway Damping: brake the trailer, not the tractor.
 * The fun is a trailer that steers itself - a sharp turn throws the trailer
 * into a sway that grows, so you slow before the turn and let the sway die,
 * and a sway that reaches the fence spills the load. Verified:
 * game.spawnVehicle / game.removeVehicle / game.vehicles (core/Game.ts),
 * game.hud.region, Vehicle.position / .yaw / .speed / .input, city.heightAt.
 * If spawning fails a local merged tractor mesh stands in (R1). Hours
 * 09:00-18:00 on the east country field at (1170, 325), y from city.heightAt.
 * One interact.offer (vehicleOk) dressed with a gantry, crates and a HAUL
 * neon, 12 m off the country road. Haul 4 loads in 5 minutes pays PAY.job;
 * a sway spill costs 10 s, a fence hit costs 10 s. Perf: 1 tractor, 1 trailer,
 * 1 load batch (R3), 1 blip, sway check 10 Hz only in the tractor, camera
 * > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1170, CZ = 325;
const NEAR = 300, OPEN_H = 9, CLOSE_H = 18, TOTAL_S = 300;
const FENCE = { x0: 1138, x1: 1202, z0: 293, z1: 357 };
const STOPS: { x: number; z: number }[] = [
  { x: 1150, z: 305 }, { x: 1190, z: 305 }, { x: 1190, z: 345 }, { x: 1150, z: 345 },
];
const SPILL_SWAY = 0.95, STOP_R = 6.5, DWELL_S = 1.2;

const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class TrailerSwayDamping implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private trailer = new THREE.Group();
  private loadMesh: THREE.Mesh | null = null;
  private fallback: THREE.Mesh | null = null;
  private rings: InstBatch | null = null;
  private arrows: InstBatch | null = null;
  private spillBoxes: InstHandle[] = [];
  private tractor: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private leg = 0;
  private dwell = 0;
  private sway = 0; private swayV = 0;
  private swayAcc = 0;
  private spillCd = 0; private fenceCd = 0;
  private spills = 0; private fenceHits = 0;
  private fallbackX = CX; private fallbackZ = CZ; private fallbackYaw = 0;
  private glowMat: THREE.MeshStandardMaterial | null = null;

  constructor(private game: Game) {
    (game as any).trailerSwayDamping = this;
    this.group.name = 'trailer-sway-damping';
    this.group.userData.noBatch = true;
    this.trailer.name = 'trailer-sway-trailer';
    this.trailer.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.trailer);
    this.buildDressing();
    this.buildTrailer();
    this.buildLoad();
    this.rings = inst.batch('ring', STOPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.arrows = inst.batch('arrow', STOPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.6, 1.6, 1.6) });
    this.refreshMarkers();
    this.ensureTractor();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible && this.trailer.visible,
      leg: this.leg, left: Math.max(0, Math.ceil(this.left)), sway: +this.sway.toFixed(3),
      spills: this.spills, fenceHits: this.fenceHits, tractor: !!this.tractor, open: this.open(),
    };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  private tractorKind(): string {
    for (const k of ['truck', 'tractor', 'delivery', 'van', 'suv']) if (k in VEHICLE_SPECS) return k;
    return Object.keys(VEHICLE_SPECS)[0] ?? 'sedan';
  }

  private buildDressing() {
    const y = this.heightAt(CX, CZ);
    props.add(this.group, 'gantry', { x: CX + 12, z: CZ, rotY: Math.PI / 2, text: 'HAUL', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: y + 4.2, z: CZ - 14, text: 'HAUL', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 8, z: CZ - 10, rotY: 0.2 });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ + 10, rotY: -0.25 });
    props.add(this.group, 'barrels', { x: CX - 12, z: CZ + 8, rotY: 0.3, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 10, z: CZ - 10 });
    props.add(this.group, 'floodlight', { x: CX - 10, z: CZ + 10, rotY: Math.PI });
    // Fence: low posts + rails merged into one mesh per material colour.
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, gy: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, gy, z));
    };
    const step = 16;
    for (let x = FENCE.x0; x <= FENCE.x1; x += step) {
      put(new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x6b4a2e, x, this.heightAt(x, FENCE.z0) + 0.55, FENCE.z0);
      put(new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x6b4a2e, x, this.heightAt(x, FENCE.z1) + 0.55, FENCE.z1);
    }
    for (let z = FENCE.z0; z <= FENCE.z1; z += step) {
      put(new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x6b4a2e, FENCE.x0, this.heightAt(FENCE.x0, z) + 0.55, z);
      put(new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x6b4a2e, FENCE.x1, this.heightAt(FENCE.x1, z) + 0.55, z);
    }
    const rail = (x: number, z: number, len: number, alongX: boolean) => {
      const gy = (this.heightAt(x, z) + this.heightAt(x + (alongX ? len : 0), z + (alongX ? 0 : len))) / 2 + 0.9;
      put(alongX ? new THREE.BoxGeometry(len, 0.12, 0.08) : new THREE.BoxGeometry(0.08, 0.12, len), 0x8a8f96, x + (alongX ? len / 2 : 0), gy, z + (alongX ? 0 : len / 2));
    };
    rail(FENCE.x0, FENCE.z0, FENCE.x1 - FENCE.x0, true); rail(FENCE.x0, FENCE.z1, FENCE.x1 - FENCE.x0, true);
    rail(FENCE.x0, FENCE.z0, FENCE.z1 - FENCE.z0, false); rail(FENCE.x1, FENCE.z0, FENCE.z1 - FENCE.z0, false);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const fence = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    fence.name = 'trailer-sway-fence'; fence.castShadow = false; fence.receiveShadow = true;
    this.group.add(fence);
  }

  private buildTrailer() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(2.3, 0.35, 6.4), 0x3a5a8a, 0, 1.05, -3.4); // bed, rear at -6.6
    put(new THREE.BoxGeometry(2.3, 0.9, 0.12), 0x2c4468, 0, 1.65, -6.55); // tail gate
    put(new THREE.BoxGeometry(0.12, 0.9, 6.4), 0x2c4468, -1.1, 1.65, -3.4);
    put(new THREE.BoxGeometry(0.12, 0.9, 6.4), 0x2c4468, 1.1, 1.65, -3.4);
    put(new THREE.BoxGeometry(2.3, 0.5, 0.12), 0x2c4468, 0, 1.45, -0.2); // front board
    put(new THREE.BoxGeometry(0.3, 0.25, 1.2), 0x8a8f96, 0, 1.0, 0.5); // hitch tongue
    put(new THREE.BoxGeometry(2.3, 0.14, 6.4), 0xffd23f, 0, 1.28, -3.4); // trim strip
    for (const [wx, wz] of [[-1.05, -1.4], [1.05, -1.4], [-1.05, -5.4], [1.05, -5.4]] as const) {
      put(new THREE.CylinderGeometry(0.45, 0.45, 0.28, 12).rotateZ(Math.PI / 2), 0x14181c, wx, 0.45, wz);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.35 }));
    mesh.name = 'trailer-sway-bed'; mesh.castShadow = false; mesh.receiveShadow = true;
    this.trailer.add(mesh);
    // Unique emissive marker so the trailer reads at a glance / in the dark.
    this.glowMat = mats.unique({ color: 0x111111, emissive: 0xffd23f, emissiveIntensity: 1.2 });
    const glow = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.1, 0.1), this.glowMat);
    glow.position.set(0, 2.15, -6.55); glow.castShadow = false;
    this.trailer.add(glow);
    this.myGeos.push(glow.geometry);
  }

  private buildLoad() {
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    for (let i = 0; i < 4; i++) put(new THREE.BoxGeometry(1.8, 1.0, 1.3), i % 2 ? 0xc9a86a : 0x8a5a3a, -0.1 + (i % 2) * 0.2, 1.75, -1.6 - Math.floor(i / 2) * 1.45);
    put(new THREE.BoxGeometry(1.9, 0.12, 1.4), 0xffd23f, 0, 2.32, -2.3);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    this.loadMesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }));
    this.loadMesh.name = 'trailer-sway-load'; this.loadMesh.castShadow = false;
    this.trailer.add(this.loadMesh);
  }

  private makeFallback() {
    if (this.fallback) return;
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.BoxGeometry(2.2, 1.1, 4.6), 0x2a6fd8, 0, 0.75, 0);
    put(new THREE.BoxGeometry(2.0, 0.9, 1.8), 0x1c2229, 0, 1.55, -0.6);
    for (const [wx, wz] of [[-1.05, 1.6], [1.05, 1.6], [-1.05, -1.6], [1.05, -1.6]] as const)
      put(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 10).rotateX(Math.PI / 2), 0x14181c, wx, 0.42, wz);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mesh = new THREE.Mesh(merged ?? new THREE.BoxGeometry(2.2, 1.1, 4.6), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    if (merged) this.myGeos.push(merged);
    mesh.name = 'trailer-sway-fallback-tractor'; mesh.castShadow = false;
    this.fallback = mesh; this.group.add(mesh);
    this.placeFallback();
  }

  private placeFallback() {
    if (!this.fallback) return;
    this.fallback.position.set(this.fallbackX, this.heightAt(this.fallbackX, this.fallbackZ), this.fallbackZ);
    this.fallback.rotation.y = this.fallbackYaw;
  }

  private ensureTractor() {
    if (this.tractor && !this.tractor.destroyed) return;
    try {
      if (typeof this.game.spawnVehicle === 'function') {
        this.tractor = this.game.spawnVehicle(this.tractorKind(), new THREE.Vector3(CX, this.heightAt(CX, CZ) + 0.9, CZ), 0, 0xffd23f);
        this.tractor.input.handbrake = true;
        return;
      }
    } catch { /* fall through to prop */ }
    this.tractor = null;
    this.makeFallback();
  }

  private refreshMarkers() {
    if (!this.rings || !this.arrows) return;
    const _m = new THREE.Matrix4();
    for (let i = 0; i < STOPS.length; i++) {
      const s = STOPS[i], y = this.heightAt(s.x, s.z) + 0.12;
      _m.makeTranslation(s.x, y, s.z);
      this.rings.setMatrixAt(i, _m);
      _m.makeTranslation(s.x, y + 3, s.z);
      this.arrows.setMatrixAt(i, _m);
      const on = this.active && i === this.leg;
      this.rings.handles[i].setVisible(on);
      this.arrows.handles[i].setVisible(on);
      if (on) this.arrows.handles[i].setColor(0xffd23f);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    this.ensureTractor();
    this.active = true;
    this.left = TOTAL_S; this.leg = 0; this.dwell = 0;
    this.sway = 0; this.swayV = 0; this.spills = 0; this.fenceHits = 0;
    this.spillCd = 0; this.fenceCd = 0;
    if (this.loadMesh) this.loadMesh.visible = true;
    this.refreshMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'trailer-sway-damping', text: 'Haul 4 loads - slow before the turns' });
    this.game.hud?.toast('HAUL 4 LOADS', 'Slow before turns - let the sway die');
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.dwell = 0; this.sway = 0; this.swayV = 0;
    this.refreshMarkers(); this.setHud('');
    if (this.loadMesh) this.loadMesh.visible = true;
    if (this.tractor && !this.tractor.destroyed) this.tractor.input.handbrake = true;
  }

  private finish(ok: boolean) {
    this.active = false; this.refreshMarkers(); this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'trailer-sway-damping' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'trailer haul' });
      this.game.hud?.toast('HAUL DONE', `+${PAY.job} dollars`);
    } else {
      this.game.hud?.toast('OUT OF TIME', 'The loads waited too long');
    }
  }

  private spill() {
    this.spills++; this.spillCd = 3;
    this.left = Math.max(0, this.left - 10);
    this.sway = Math.sign(this.sway || 1) * 0.25; this.swayV = 0;
    if (this.loadMesh) this.loadMesh.visible = false;
    this.game.hud?.toast('LOAD SPILLED', '-10 seconds - straighten up');
    const p = this.trailer.position;
    for (let i = 0; i < 3; i++) {
      const h = inst.add('box', { x: p.x + (i - 1) * 1.4, y: this.heightAt(p.x, p.z) + 0.5, z: p.z, sx: 1, sy: 1, sz: 1, color: 0xc9a86a, owner: this.group });
      this.spillBoxes.push(h);
    }
    setTimeout(() => { if (this.disposed) return; for (const h of this.spillBoxes.splice(0)) h.remove(); if (this.loadMesh) this.loadMesh.visible = true; }, 4000);
  }

  private fenceHit() {
    this.fenceHits++; this.fenceCd = 4;
    this.left = Math.max(0, this.left - 10);
    this.sway *= 0.3; this.swayV = 0;
    this.game.hud?.toast('FENCE HIT', '-10 seconds - keep the trailer inside');
  }

  /** Tractor pose: real vehicle when the player drives it, else fallback / player proxy. */
  private tractorPose(): { x: number; y: number; z: number; yaw: number; speed: number; steer: number } {
    const t = this.tractor;
    if (t && !t.destroyed && this.game.player.vehicle === t) {
      const p = t.position;
      return { x: p.x, y: p.y, z: p.z, yaw: t.yaw, speed: Math.abs(t.speed), steer: t.input.steer };
    }
    if (this.active) { // not yet in the seat: follow the player on foot so the trailer still tracks
      const p = this.game.player.position;
      return { x: p.x, y: p.y, z: p.z, yaw: this.game.player.facing ?? 0, speed: 0, steer: 0 };
    }
    if (t && !t.destroyed) { const p = t.position; return { x: p.x, y: p.y, z: p.z, yaw: t.yaw, speed: 0, steer: 0 }; }
    return { x: this.fallbackX, y: this.heightAt(this.fallbackX, this.fallbackZ), z: this.fallbackZ, yaw: this.fallbackYaw, speed: 0, steer: 0 };
  }

  private stepSway(dt: number, pose: { speed: number; steer: number }) {
    // 10 Hz pendulum: steer input at speed excites it; gentle speed lets it die.
    const sf = Math.min(1.4, pose.speed / 10);
    const damp = 0.5 + (pose.speed < 6 ? 0.9 : 0) + (pose.speed > 18 ? -0.15 : 0);
    this.swayV += (-14 * this.sway - damp * this.swayV + pose.steer * sf * 2.6) * dt;
    this.sway += this.swayV * dt;
    if (this.spillCd > 0) { this.spillCd -= dt; if (this.spillCd <= 0 && this.loadMesh) this.loadMesh.visible = true; }
    if (this.fenceCd > 0) this.fenceCd -= dt;
    if (Math.abs(this.sway) > SPILL_SWAY && this.spillCd <= 0) this.spill();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.trailer.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const pose = this.tractorPose();
    // Parked tractor pose for the fallback mesh.
    if (!this.tractor && this.fallback) { this.fallbackX = pose.x; this.fallbackZ = pose.z; this.placeFallback(); }
    // Trailer: hinge at the hitch, 3.4 m behind the tractor centre.
    const hx = pose.x - Math.sin(pose.yaw) * 3.4, hz = pose.z - Math.cos(pose.yaw) * 3.4;
    this.trailer.position.set(hx, this.heightAt(hx, hz), hz);
    this.trailer.rotation.y = pose.yaw + this.sway;
    if (this.glowMat) this.glowMat.emissiveIntensity = 0.9 + Math.abs(this.sway) * 1.6;

    if (this.active) {
      this.left -= d;
      this.swayAcc += d;
      if (this.swayAcc >= 0.1) { // sway check 10 Hz, only while hauling
        const step = this.swayAcc; this.swayAcc = 0;
        const inSeat = !!this.tractor && !this.tractor.destroyed && this.game.player.vehicle === this.tractor;
        if (inSeat) this.stepSway(step, pose);
        else { this.sway *= 0.98; this.swayV = 0; }
        // Fence check on the trailer rear (6.6 m behind the hinge).
        const rx = hx - Math.sin(pose.yaw + this.sway) * 6.6, rz = hz - Math.cos(pose.yaw + this.sway) * 6.6;
        if ((rx < FENCE.x0 || rx > FENCE.x1 || rz < FENCE.z0 || rz > FENCE.z1) && this.fenceCd <= 0) this.fenceHit();
      }
      const stop = STOPS[this.leg];
      const d2 = (pose.x - stop.x) ** 2 + (pose.z - stop.z) ** 2;
      if (d2 < STOP_R * STOP_R) {
        this.dwell += d;
        if (this.dwell >= DWELL_S) {
          this.leg++; this.dwell = 0; this.refreshMarkers();
          if (this.leg >= STOPS.length) { this.finish(true); return; }
          this.game.hud?.toast(`LOAD ${this.leg}/4 DELIVERED`, 'Next stop blinking');
        }
      } else this.dwell = 0;
      if (this.left <= 0) { this.finish(false); return; }
      const swayTxt = Math.abs(this.sway) > 0.5 ? ' SWAY!' : '';
      this.setHud(`HAUL ${this.leg}/4 - ${Math.ceil(this.left)}s left${swayTxt}`);
      if (this.blip) this.game.frameBlips.push(this.blip);
      if (this.active && this.open() === false) this.setHud(`HAUL ${this.leg}/4 - ${Math.ceil(this.left)}s left`);
    } else {
      this.setHud('');
      if (this.open() && this.tractor && !this.tractor.destroyed && this.game.vehicles.includes(this.tractor)) this.game.frameBlips.push(this.blip);
    }

    const p = this.game.player.position;
    const nearDepot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 256;
    if (!this.active && !this.game.dead && this.open() && nearDepot) {
      (this.game as any).interact?.offer({
        id: 'trailer-sway-damping', x: CX, y: this.heightAt(CX, CZ) + 1, z: CZ, r: 16, priority: 4, vehicleOk: true,
        label: `Haul 4 loads - ${PAY.job} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.tractor && !this.tractor.destroyed && this.game.player.vehicle !== this.tractor) {
      try { this.game.removeVehicle(this.tractor); } catch { /* already gone */ }
    }
    this.tractor = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.trailer);
    this.glowMat?.dispose(); this.glowMat = null;
    for (const g of this.myGeos) g.dispose();
    this.rings?.dispose(); this.arrows?.dispose();
    for (const h of this.spillBoxes) h.remove();
    this.spillBoxes.length = 0;
    this.hud?.remove();
    delete (this.game as any).trailerSwayDamping;
  }
}
