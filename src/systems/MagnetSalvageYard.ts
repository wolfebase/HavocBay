// clearing: 60
// Moved off Larkin Farm pasture (old 1085,-405) to the empty level plot at 2100,450:
// node tools/near.mjs 2100 450 60 -> ground y 49.7, flat, LEVEL PLOT radius 60 m, free: nothing within 60 m.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 2100, CZ = 450, HALF = 38;
const GY_FALLBACK = 49.7; // only if game.city.heightAt throws; build uses the live heightAt value
const NEAR = 300, RANGE = 12, RUN_TIME = 300;
const KINDS = ['sedan', 'hatchback', 'pickup', 'van', 'sports', 'taxi', 'jeep', 'truck'];
const PADS: { x: number; z: number; yaw: number }[] = [
  { x: CX - 24, z: CZ - 14, yaw: 0.3 }, { x: CX - 8, z: CZ - 14, yaw: -0.2 }, { x: CX + 8, z: CZ - 14, yaw: 0.5 }, { x: CX + 24, z: CZ - 14, yaw: -0.4 },
  { x: CX - 24, z: CZ + 14, yaw: -0.3 }, { x: CX - 8, z: CZ + 14, yaw: 0.2 }, { x: CX + 8, z: CZ + 14, yaw: -0.5 }, { x: CX + 24, z: CZ + 14, yaw: 0.1 },
];
const COLORS = [0x8a2a2a, 0x2a5a8a, 0x6a6a6a, 0xb08030, 0x3a7a4a, 0xd8c83a, 0x4a3a7a, 0x909090];

type WreckState = 'idle' | 'pulling' | 'docked';
interface Wreck { v: Vehicle; state: WreckState; }

const _m = new THREE.Matrix4();
const _fwd = new THREE.Vector3();
const _imp = { x: 0, y: 0, z: 0 };
const _torque = { x: 0, y: 0, z: 0 };

export class MagnetSalvageYard implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private gy = GY_FALLBACK;
  private ring: InstHandle;
  private padRings: InstHandle[] = [];
  private rig = new THREE.Group();
  private rigMat = mats.unique({ color: 0x222831, emissive: 0xff8a2a, emissiveIntensity: 0.6, metalness: 0.7, roughness: 0.35 });
  private wrecks: Wreck[] = [];
  private running = false;
  private disposed = false;
  private timeLeft = 0;
  private docked = 0;
  private chargeAmt = 0;
  private holding = false;
  private rigAttached: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a2a', size: 8 };
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).magnetSalvageYard = this;
    this.group.name = 'magnet-salvage-yard';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback ground */ }
    this.buildLot();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.1, z: CZ, scale: 2, color: 0xff8a2a, owner: this.group, visible: false });
    for (const p of PADS) this.padRings.push(inst.add('ring', { x: p.x, y: this.gy + 0.08, z: p.z, scale: 3.2, color: 0xffd23f, owner: this.group }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.buildRig();
  }

  private geo(g: THREE.BufferGeometry): THREE.BufferGeometry { this.geos.push(g); return g; }

  private buildLot() {
    const slab = this.geo(new THREE.BoxGeometry(HALF * 2 + 4, 0.4, HALF * 2 + 4));
    const slabMesh = new THREE.Mesh(slab, mats.std({ color: 0x6f6f68, roughness: 0.95 }));
    slabMesh.position.set(CX, this.gy - 0.2, CZ); slabMesh.receiveShadow = true; slabMesh.matrixAutoUpdate = false; slabMesh.updateMatrix();
    this.group.add(slabMesh);
    const apron = this.geo(new THREE.BoxGeometry(20, 0.12, 20));
    const apronMesh = new THREE.Mesh(apron, mats.std({ color: 0x565650, roughness: 1 }));
    apronMesh.position.set(CX, this.gy + 0.02, CZ); apronMesh.receiveShadow = true; apronMesh.matrixAutoUpdate = false; apronMesh.updateMatrix();
    this.group.add(apronMesh);
    const posts: THREE.BufferGeometry[] = [], rails: THREE.BufferGeometry[] = [];
    const side = HALF;
    for (let i = -side; i <= side; i += 8) {
      for (const [x, z] of [[CX + i, CZ - side], [CX + i, CZ + side], [CX - side, CZ + i], [CX + side, CZ + i]] as const) {
        const p = new THREE.BoxGeometry(0.35, 3.2, 0.35).toNonIndexed(); p.translate(x, this.gy + 1.6, z); posts.push(p);
      }
    }
    for (const h of [1.1, 2.2, 3.1]) {
      const n = new THREE.BoxGeometry(side * 2 + 0.4, 0.12, 0.12).toNonIndexed(); n.translate(CX, this.gy + h, CZ - side); rails.push(n);
      const s = n.clone(); s.translate(0, 0, side * 2); rails.push(s);
      const e = new THREE.BoxGeometry(0.12, 0.12, side * 2 + 0.4).toNonIndexed(); e.translate(CX - side, this.gy + h, CZ); rails.push(e);
      const w = e.clone(); w.translate(side * 2, 0, 0); rails.push(w);
    }
    const postGeo = mergeGeometries(posts, false); posts.forEach((g) => g.dispose());
    if (postGeo) { const m = new THREE.Mesh(this.geo(postGeo), mats.std({ color: 0x3c434c, roughness: 0.5, metalness: 0.7 })); m.castShadow = false; m.receiveShadow = true; this.group.add(m); }
    const railGeo = mergeGeometries(rails, false); rails.forEach((g) => g.dispose());
    if (railGeo) { const m = new THREE.Mesh(this.geo(railGeo), mats.std({ color: 0x8a929c, roughness: 0.4, metalness: 0.8 })); this.group.add(m); }
    props.add(this.group, 'gantry', { x: CX, y: this.gy, z: CZ - HALF, text: 'MAGNET SALVAGE', color: 0xff8a2a });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.4, z: CZ + HALF - 0.4, text: 'MAGNET YARD', color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX - HALF + 4, y: this.gy, z: CZ - HALF + 5, rotY: 0.4, color: 0xb08030 });
    props.add(this.group, 'crates', { x: CX + HALF - 5, y: this.gy, z: CZ + HALF - 4, rotY: -0.3, color: 0x7a8a3a });
    props.add(this.group, 'barrels', { x: CX - HALF + 4, y: this.gy, z: CZ + HALF - 5, color: 0xd8262c });
    props.add(this.group, 'barrels', { x: CX + HALF - 4, y: this.gy, z: CZ - HALF + 5, rotY: 0.8, color: 0x2a6fd8 });
    props.add(this.group, 'lamp', { x: CX - HALF + 3, y: this.gy, z: CZ - 6, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + HALF - 3, y: this.gy, z: CZ + 6, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 18, y: this.gy, z: CZ - HALF + 3, rotY: 0.3, color: 0xfff2cc });
    props.add(this.group, 'floodlight', { x: CX + 18, y: this.gy, z: CZ + HALF - 3, rotY: Math.PI + 0.2, color: 0xfff2cc });
    this.buildTrack();
  }

  // Dirt track + gate posts from the north fence toward the nearest road (Eastwatch Road,
  // nearest point about 2065,321, NW of the yard). Cut into 2 m pieces, each at its own
  // game.city.heightAt so it follows the ground instead of hanging in the air.
  private buildTrack() {
    const gx = CX, gz = CZ - HALF;
    const dx = 2065 - gx, dz = 321 - gz;
    const len = Math.hypot(dx, dz), fx = dx / len, fz = dz / len;
    const yaw = Math.atan2(fx, fz), px = fz, pz = -fx;
    const parts: THREE.BufferGeometry[] = [];
    const step = 2;
    for (let d = 0; d < 64; d += step) {
      const mx = gx + fx * (d + step / 2), mz = gz + fz * (d + step / 2);
      let y = this.gy;
      try { const h = this.game.city.heightAt(mx, mz); if (Number.isFinite(h)) y = h; } catch { /* keep last height */ }
      const g = new THREE.BoxGeometry(7, 0.15, step + 0.3).toNonIndexed();
      g.rotateY(yaw); g.translate(mx, y + 0.07, mz);
      parts.push(g);
    }
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) {
      const m = new THREE.Mesh(this.geo(geo), mats.std({ color: 0x8a6f4a, roughness: 1 }));
      m.receiveShadow = true; this.group.add(m);
    }
    const posts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1]) {
      const g = new THREE.BoxGeometry(0.4, 3.2, 0.4).toNonIndexed();
      g.translate(gx + px * 3.5 * side, this.gy + 1.6, gz + pz * 3.5 * side);
      posts.push(g);
    }
    const postGeo = mergeGeometries(posts, false); posts.forEach((g) => g.dispose());
    if (postGeo) {
      const m = new THREE.Mesh(this.geo(postGeo), mats.std({ color: 0xff8a2a, roughness: 0.6, metalness: 0.4 }));
      m.castShadow = false; this.group.add(m);
    }
    props.add(this.group, 'cones', { x: gx + px * 5, y: this.gy, z: gz + pz * 5, rotY: yaw, color: 0xff8a2a });
    props.add(this.group, 'cones', { x: gx - px * 5, y: this.gy, z: gz - pz * 5, rotY: yaw, color: 0xff8a2a });
  }

  private buildRig() {
    const postGeo = this.geo(new THREE.CylinderGeometry(0.09, 0.11, 1.1, 8));
    for (const x of [-0.9, 0.9]) {
      const p = new THREE.Mesh(postGeo, this.rigMat); p.position.set(x, 0.55, 0); p.castShadow = false; this.rig.add(p);
    }
    const coil = new THREE.Mesh(this.geo(new THREE.TorusGeometry(0.85, 0.22, 10, 20)), this.rigMat);
    coil.rotation.x = Math.PI / 2; coil.position.y = 1.15; coil.castShadow = false; this.rig.add(coil);
    const beam = new THREE.Mesh(this.geo(new THREE.BoxGeometry(2.2, 0.14, 0.14)), this.rigMat);
    beam.position.y = 1.15; this.rig.add(beam);
    this.rig.position.set(0, 0, -2.7);
    this.rig.visible = false;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 20; }
  busy(): boolean { return this.running; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private attachRig() {
    const v = this.game.player.vehicle;
    if (v && this.rigAttached !== v) {
      if (this.rigAttached) this.rigAttached.mesh.remove(this.rig);
      this.rigAttached = v; v.mesh.add(this.rig); this.rig.visible = true;
    }
  }

  private detachRig() {
    if (this.rigAttached) { this.rigAttached.mesh.remove(this.rig); this.rigAttached = null; }
    this.rig.visible = false;
  }

  private spawnWrecks() {
    for (const w of this.wrecks) if (!w.v.destroyed && this.game.player.vehicle !== w.v) { try { this.game.removeVehicle(w.v); } catch { /* gone */ } }
    this.wrecks.length = 0;
    for (let i = 0; i < 8; i++) {
      const kind = KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(PADS[i].x, this.gy + 0.9, PADS[i].z), PADS[i].yaw, COLORS[i]);
      v.input.handbrake = true;
      this.wrecks.push({ v, state: 'idle' });
    }
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.timeLeft = RUN_TIME; this.docked = 0; this.chargeAmt = 0; this.holding = false;
    this.spawnWrecks(); this.attachRig();
    this.game.bus.emit('mission', { kind: 'start', id: 'magnet-salvage-yard', text: 'Dock all 8 wrecks' });
    this.game.hud.toast('MAGNET SHIFT', 'Hold to charge, let go to pull');
  }

  private startShift() {
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Magnet yard opens 09:00-20:00'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('NEED A CAR', 'Bring a car to the gantry'); return; }
    if (!charge(this.game, PAY.petty, 'magnet salvage entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.start();
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.chargeAmt = 0; this.holding = false;
    this.detachRig(); this.ring.setVisible(false);
    for (const w of this.wrecks) if (!w.v.destroyed && this.game.player.vehicle !== w.v) { try { this.game.removeVehicle(w.v); } catch { /* gone */ } }
    this.wrecks.length = 0;
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'magnet-salvage-yard' });
  }

  private releasePull() {
    const v = this.game.player.vehicle; if (!v) { this.chargeAmt = 0; return; }
    if (this.chargeAmt < 0.15) { this.chargeAmt = 0; return; }
    const radius = 2 + RANGE * this.chargeAmt;
    let pulled = 0;
    for (const w of this.wrecks) {
      if (w.state !== 'idle' || w.v.destroyed) continue;
      const wp = w.v.position;
      const dx = wp.x - v.position.x, dz = wp.z - v.position.z;
      if (dx * dx + dz * dz <= radius * radius) { w.state = 'pulling'; pulled++; }
    }
    if (pulled > 0) this.game.hud.toast('PULLING', `${pulled} wreck${pulled > 1 ? 's' : ''} in the field`);
    this.chargeAmt = 0;
  }

  private dock(w: Wreck) {
    w.state = 'docked'; this.docked++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'wreck docked' });
    this.game.hud.toast('DOCKED', `+${PAY.petty} dollars - ${this.docked}/8`);
    if (this.docked === 6) { this.game.bus.emit('cash', { amount: PAY.job, reason: 'six wrecks docked' }); this.game.hud.toast('SIX DOCKED', `Bonus +${PAY.job} dollars`); }
    if (this.docked >= 8) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'all wrecks docked' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'magnet-salvage-yard' });
      this.game.hud.toast('LOT CLEARED', `Jackpot +${PAY.score} dollars`);
      this.stop(); return;
    }
  }

  private breakFree(w: Wreck) {
    w.state = 'idle';
    try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
    this.game.hud.toast('BROKE FREE', 'Too fast - heat up 30');
  }

  private fenceHit(w: Wreck) {
    w.state = 'idle';
    const took = takeUpTo(this.game, PAY.petty, 'fence damage');
    this.game.hud.toast('FENCE HIT', took > 0 ? `-${took} dollars` : 'Wreck slammed the fence');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.running) {
      if (!this.game.player.vehicle || this.game.dead) { this.stop(); return; }
      this.attachRig();
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.game.hud.toast('SHIFT OVER', `${this.docked}/8 docked`); this.stop(); return; }
      const down = this.game.input.down('KeyE');
      if (down) {
        this.holding = true;
        this.chargeAmt = Math.min(1, this.chargeAmt + dt / 1.2);
        this.rigMat.emissiveIntensity = 0.6 + this.chargeAmt * 2;
      } else if (this.holding) {
        this.holding = false; this.releasePull();
      }
      const v = this.game.player.vehicle;
      if (this.holding || this.chargeAmt > 0) {
        const r = 2 + RANGE * this.chargeAmt;
        this.ring.set(v.position.x, this.gy + 0.12, v.position.z, r);
        this.ring.setVisible(true);
      } else this.ring.setVisible(false);
      const anyPulling = this.wrecks.some((w) => w.state === 'pulling');
      this.setHud(this.holding ? `CHARGING ${Math.round(this.chargeAmt * 100)}% - ${this.docked}/8 - ${Math.ceil(this.timeLeft)}s`
        : anyPulling ? `PULLING - drag! - ${this.docked}/8 - ${Math.ceil(this.timeLeft)}s`
        : `MAGNET READY - ${this.docked}/8 - ${Math.ceil(this.timeLeft)}s`);
      if (v) {
        const p = v.position;
        (this.game as any).interact?.offer({
          id: 'magnet-charge', x: p.x, y: this.gy + 1, z: p.z, r: 4, priority: 5, hold: 999, vehicleOk: true,
          label: 'Hold to charge the magnet', act: () => undefined,
        });
      }
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - HALF)) ** 2 < 400) {
        (this.game as any).interact?.offer({
          id: 'magnet-salvage-start', x: CX, y: this.gy + 1, z: CZ - HALF, r: 6, priority: 3, vehicleOk: true,
          label: this.open() ? `Magnet shift - ${PAY.petty} dollars entry` : 'Magnet yard opens 09:00-20:00',
          act: () => this.startShift(),
        });
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  fixedUpdate(dt: number) {
    if (!this.running) return;
    const player = this.game.player.vehicle; if (!player || player.destroyed) return;
    const pp = player.position;
    player.forward(_fwd);
    const anchorX = pp.x - _fwd.x * 3.2, anchorZ = pp.z - _fwd.z * 3.2;
    const playerSpeed = Math.abs(player.speed);
    let dragX = 0, dragZ = 0;
    for (const w of this.wrecks) {
      if (w.v.destroyed) continue;
      const wp = w.v.position;
      if (w.state === 'idle') continue;
      const dx = anchorX - wp.x, dz = anchorZ - wp.z;
      const dist = Math.hypot(dx, dz);
      if (w.state === 'docked') {
        if (dist > 4.5 || playerSpeed > 22) { w.state = 'idle'; continue; }
        const pv = player.body.linvel(), wv = w.v.body.linvel();
        _imp.x = (dx * 3.2 + (pv.x - wv.x)) * 900 * dt;
        _imp.y = 0; _imp.z = (dz * 3.2 + (pv.z - wv.z)) * 900 * dt;
        w.v.body.applyImpulse(_imp, true);
        w.v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        continue;
      }
      if (playerSpeed > 14) { this.breakFree(w); continue; }
      if (Math.abs(wp.x - CX) > HALF - 1 || Math.abs(wp.z - CZ) > HALF - 1) { this.fenceHit(w); continue; }
      if (dist < 3.2) { this.dock(w); if (!this.running) return; continue; }
      if (dist > RANGE + 2.5) { w.state = 'idle'; continue; }
      const fall = Math.max(0.15, 1 - dist / RANGE);
      const ux = dx / dist, uz = dz / dist;
      const j = fall * 17000 * dt;
      _imp.x = ux * j; _imp.y = 0; _imp.z = uz * j;
      w.v.body.applyImpulse(_imp, true);
      dragX -= ux * fall * 8000 * dt; dragZ -= uz * fall * 8000 * dt;
      const lat = (wp.x - pp.x) * _fwd.z - (wp.z - pp.z) * _fwd.x;
      _torque.x = 0; _torque.y = -lat * fall * 220 * dt; _torque.z = 0;
      player.body.applyTorqueImpulse(_torque, true);
    }
    if (dragX !== 0 || dragZ !== 0) {
      _imp.x = dragX; _imp.y = 0; _imp.z = dragZ;
      player.body.applyImpulse(_imp, true);
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible, docked: this.docked,
      wrecks: this.wrecks.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      charge: Number(this.chargeAmt.toFixed(2)), open: this.open(), x: CX, z: CZ, groundY: this.gy,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    for (const h of this.padRings) h.remove();
    this.rigMat.dispose();
    this.hud?.remove();
    delete (this.game as any).magnetSalvageYard;
  }
}
