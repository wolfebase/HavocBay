import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -410, CZ = -62;            // gantry over the x = -5 * 82 road
const WX = -383, WZ = -62;            // well / pier, on the sidewalk east of the road
const PIER_R = 7, PULL_R = 25, COP_CREEP_R = 35;
const PULL_SPEED = 4, NEAR = 300;
const KINDS = ['sedan', 'sports', 'muscle', 'suv', 'hatchback-sports', 'van', 'taxi', 'sedan-sports'].filter((k) => k in VEHICLE_SPECS);

const tint = (g: THREE.BufferGeometry, hex: number) => {
  const c = new THREE.Color(hex); const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g;
};
const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); return tint(g, hex);
};
const isCop = (v: Vehicle) => v.kind === 'police' || v.kind === 'tractor-police';
const dist2 = (x: number, z: number, vx: number, vz: number) => (vx - x) * (vx - x) + (vz - z) * (vz - z);

export class GravityWellPier implements System {
  static anchor = { x: -383, z: -62, r: 140 };
  private group = new THREE.Group();
  private pierRing!: InstHandle;
  private pullRing!: InstHandle;
  private beam!: InstHandle;
  private crate!: InstBatch;
  private coilMat = mats.unique({ color: 0x113344, emissive: 0x22ddff, emissiveIntensity: 0.6, roughness: 0.35, metalness: 0.7 });
  private blip: Blip = { x: WX, z: WZ, color: '#22ddff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private armed = false;
  private flungT = -1;              // >=0: seconds left before the flung fleet is removed
  private lockout = 0;              // cop-fling penalty lockout
  private pullAcc = 0;              // 10 Hz pull accumulator
  private fleet: Vehicle[] = [];
  private counted = new Set<Vehicle>();
  private paid = false;
  private copNear = false;
  private localPeds: CharacterModel[] = [];
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).gravityWellPier = this;
    this.group.name = 'gravity-well-pier';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.pierRing = inst.add('ring', { x: WX, y: 0.06, z: WZ, scale: PIER_R, color: 0x22ddff, owner: this.group });
    this.pullRing = inst.add('ringThin', { x: WX, y: 0.06, z: WZ, scale: PULL_R, color: 0x22ddff, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: WX, y: 0, z: WZ, sx: 1.4, sy: 26, sz: 1.4, color: 0x22ddff, owner: this.group, visible: false });
    this.crate = inst.batch(prop('crateUnit'), 1, { owner: this.group, base: new THREE.Matrix4().makeScale(1.15, 1.15, 1.15), color: 0x22ddff });
    this.crate.count = 1; this.crate.visible = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9beaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.armed) this.stop(); });
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 13 && h < 19; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // pier deck on the sidewalk, east of the road - nothing in the driving lanes
    parts.push(box(16, 0.35, 16, WX, 0.18, WZ, 0x5a6a78));
    parts.push(box(14, 0.12, 14, WX, 0.39, WZ, 0x8a94a0));
    for (let i = 0; i < 8; i++) parts.push(box(13.6, 0.08, 1.4, WX, 0.47, WZ - 6 + i * 1.7, i % 2 ? 0x9aa4ae : 0x7c8794));
    parts.push(box(0.4, 1.1, 0.4, WX - 7, 0.95, WZ - 7, 0x2f6f8f));
    parts.push(box(0.4, 1.1, 0.4, WX + 7, 0.95, WZ - 7, 0x2f6f8f));
    parts.push(box(0.4, 1.1, 0.4, WX - 7, 0.95, WZ + 7, 0x2f6f8f));
    parts.push(box(0.4, 1.1, 0.4, WX + 7, 0.95, WZ + 7, 0x2f6f8f));
    parts.push(box(15, 0.5, 0.5, WX, 1.3, WZ - 7, 0x22ddff));
    parts.push(box(15, 0.5, 0.5, WX, 1.3, WZ + 7, 0x22ddff));
    parts.push(box(0.5, 0.5, 15, WX - 7, 1.3, WZ, 0x22ddff));
    parts.push(box(0.5, 0.5, 15, WX + 7, 1.3, WZ, 0x22ddff));
    parts.push(box(3.2, 1.6, 3.2, WX, 0.8, WZ, 0x22384a)); // magnet plinth
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // glowing coil rings around the plinth (animated via unique material)
    const coil = new THREE.Group();
    for (let i = 0; i < 3; i++) {
      const t = new THREE.Mesh(new THREE.TorusGeometry(2.1 + i * 0.45, 0.14, 8, 28), this.coilMat);
      t.rotation.x = Math.PI / 2; t.position.y = 1.1 + i * 0.55;
      coil.add(t);
    }
    coil.position.set(WX, 0, WZ);
    this.group.add(coil);
    // dressing: gantry over the road, neon on the sidewalk, crates and lamp
    props.add(this.group, 'gantry', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'GRAVITY PIER', color: 0x22ddff });
    props.add(this.group, 'neon', { x: WX + 1, y: 4.2, z: WZ - 7.4, rotY: Math.PI, text: 'PULL', color: 0x22ddff });
    props.add(this.group, 'crates', { x: WX - 9, z: WZ - 9, rotY: 0.3, color: 0x22ddff });
    props.add(this.group, 'barrels', { x: WX + 9.5, z: WZ + 8.5, rotY: -0.2, color: 0x22ddff });
    props.add(this.group, 'lamp', { x: WX + 8, z: WZ - 9, color: 0xffd27a });
  }

  // --------------------------------------------------------------- run control
  start() {
    if (this.armed || this.lockout > 0 || this.flungT >= 0) return;
    if (!this.open()) { this.game.hud.toast('GRAVITY PIER', 'Opens 13:00 - the well is dark'); return; }
    this.armed = true; this.paid = false; this.copNear = false; this.counted.clear(); this.pullAcc = 0;
    this.spawnFleet();
    this.spawnLocalPeds();
    this.pullRing.setVisible(true); this.beam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'gravity-well-pier', text: 'Arm the well - pull 5 cars into the pier' });
    this.game.hud.toast('WELL ARMED', 'Cars slide to the pier at 4 m/s - release before the cop arrives');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(WX, 1, WZ) });
  }

  stop() {
    if (!this.armed && this.flungT < 0) return;
    this.armed = false; this.flungT = -1;
    this.pullRing.setVisible(false); this.beam.setVisible(false);
    this.clearFleet(); this.clearLocalPeds();
    this.setHud('');
  }

  busy() { return this.armed || this.flungT >= 0; }

  private toggle() { if (this.armed) this.release(); else this.start(); }

  private spawnFleet() {
    this.clearFleet();
    if (typeof this.game.spawnVehicle !== 'function') return;
    const spots: [number, number][] = [[-11, -18], [-11, 14], [-20, -6], [-20, 8], [-6, -22], [-6, 20]];
    for (let i = 0; i < Math.min(6, KINDS.length); i++) {
      const [dx, dz] = spots[i];
      const v = this.game.spawnVehicle(KINDS[i % KINDS.length], new THREE.Vector3(WX + dx, 0.9, WZ + dz), Math.atan2(-dx, -dz), [0xc23b2e, 0x2a6fd8, 0xe8c33a, 0x3a9e4f, 0xd8d8d8, 0x7a3fc0][i]);
      if (v) { v.input.handbrake = true; this.fleet.push(v); }
    }
    // the cop starts just outside creep range - it will slide in, so fling fast
    const cop = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(WX - 33, 0.9, WZ - 12), Math.atan2(33, 12), 0x2244cc);
    if (cop) { cop.input.handbrake = true; this.fleet.push(cop); }
  }

  private spawnLocalPeds() {
    const cityPeds: any[] = (this.game as any).pedestrians?.peds ?? [];
    let near = 0;
    for (const p of cityPeds) if (p?.alive && dist2(WX, WZ, p.position.x, p.position.z) < PULL_R * PULL_R) near++;
    this.clearLocalPeds();
    if (near >= 2) return;
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.13));
      const a = i * Math.PI / 2 + 0.6;
      m.object.position.set(WX + Math.cos(a) * 16, 0, WZ + Math.sin(a) * 16);
      m.object.rotation.y = Math.atan2(-Math.cos(a), -Math.sin(a));
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.group.add(m.object);
      this.localPeds.push(m);
    }
  }

  private clearFleet() {
    for (const c of this.fleet) {
      if (!c.destroyed && this.game.player.vehicle !== c && typeof this.game.removeVehicle === 'function') {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.fleet.length = 0;
  }

  private clearLocalPeds() {
    for (const m of this.localPeds) this.group.remove(m.object);
    this.localPeds.length = 0;
  }

  private release() {
    if (!this.armed) return;
    let copInPull = false;
    for (const c of this.fleet) {
      if (!isCop(c) || c.destroyed) continue;
      const p = c.position; if (dist2(WX, WZ, p.x, p.z) <= PULL_R * PULL_R) copInPull = true;
    }
    this.armed = false;
    this.pullRing.setVisible(false); this.beam.setVisible(false);
    // fling everything outward - ride the pull, then let go
    for (const c of this.fleet) {
      if (c.destroyed || this.game.player.vehicle === c) continue;
      try {
        const p = c.position; const dx = p.x - WX, dz = p.z - WZ, len = Math.hypot(dx, dz) || 1;
        const mass = c.spec?.mass ?? 1400;
        c.body.applyImpulse({ x: (dx / len) * mass * 9, y: mass * 2.5, z: (dz / len) * mass * 9 }, true);
        c.body.wakeUp();
      } catch { /* physics busy */ }
    }
    if (copInPull) {
      this.lockout = 10;
      try { this.game.wanted.addHeat(15); } catch { /* wanted unavailable */ }
      this.game.hud.toast('COP PULLED!', 'Released too late - 15 heat added');
    } else if (this.counted.size >= 5) {
      this.game.hud.toast('FLUNG CLEAR', 'The pier is yours');
    } else {
      this.game.hud.toast('RELEASED', `Only ${this.counted.size}/5 cars made the pier`);
    }
    this.game.bus.emit('mission', { kind: this.counted.size >= 5 ? 'pass' : 'fail', id: 'gravity-well-pier' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(WX, 1, WZ) });
    this.flungT = 2.5;
    this.setHud('');
  }

  // --------------------------------------------------------------- pull (10 Hz)
  private pullStep(dt: number) {
    this.copNear = false;
    for (const v of this.game.vehicles) {
      if (v.destroyed || this.game.player.vehicle === v) continue;
      let p: THREE.Vector3; try { p = v.position; } catch { continue; }
      const d2 = dist2(WX, WZ, p.x, p.z);
      const cop = isCop(v);
      const reach = cop ? COP_CREEP_R : PULL_R;
      if (d2 > reach * reach) continue;
      if (cop && d2 <= PULL_R * PULL_R) this.copNear = true;
      const d = Math.sqrt(d2) || 1;
      const speed = cop && d > PULL_R ? 2.2 : (d <= PIER_R + 2 ? 1.2 : PULL_SPEED);
      try {
        v.body.setLinvel({ x: ((WX - p.x) / d) * speed, y: 0, z: ((WZ - p.z) / d) * speed }, true);
        v.body.wakeUp();
      } catch { /* physics busy */ }
      if (!cop && d <= PIER_R && this.fleet.includes(v) && !this.counted.has(v)) {
        this.counted.add(v);
        if (this.counted.size >= 5 && !this.paid) {
          this.paid = true;
          this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gravity well pier' });
          this.game.hud.toast('PIER FULL', `5 cars pulled - +${PAY.gig} dollars`);
        }
      }
    }
    // city peds slide too (up to 8 nearest)
    const peds: any[] = (this.game as any).pedestrians?.peds ?? [];
    let pulled = 0;
    for (const p of peds) {
      if (pulled >= 8 || !p?.alive || !p.position) continue;
      const d2 = dist2(WX, WZ, p.position.x, p.position.z);
      if (d2 > PULL_R * PULL_R) continue;
      const d = Math.sqrt(d2) || 1;
      p.position.x += ((WX - p.position.x) / d) * PULL_SPEED * dt;
      p.position.z += ((WZ - p.position.z) / d) * PULL_SPEED * dt;
      p.yaw = Math.atan2(WX - p.position.x, WZ - p.position.z);
      pulled++;
    }
  }

  // --------------------------------------------------------------- per-frame
  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    if (this.lockout > 0) this.lockout -= d;
    if (this.flungT >= 0) {
      this.flungT -= d;
      if (this.flungT < 0) this.clearFleet();
    }
    // coil glow + crate bob
    this.coilMat.emissiveIntensity = this.armed ? 1.6 + Math.sin(this.game.time * 8) * 0.6 : 0.5;
    const bob = this.armed ? Math.sin(this.game.time * 6) * 0.35 : 0;
    this._m.makeTranslation(WX, 1.0 + bob, WZ);
    this.crate.setMatrixAt(0, this._m);
    this.crate.setColorAt(0, this._c.setHex(this.armed ? 0xffcc33 : 0x22ddff));
    this.crate.instanceMatrix.needsUpdate = true;
    // local fallback peds drift toward the well while armed
    if (this.armed) {
      for (const m of this.localPeds) {
        const o = m.object; const dx = WX - o.position.x, dz = WZ - o.position.z, len = Math.hypot(dx, dz) || 1;
        o.position.x += (dx / len) * PULL_SPEED * d; o.position.z += (dz / len) * PULL_SPEED * d;
        o.rotation.y = Math.atan2(dx, dz);
        try { m.locomote(PULL_SPEED); m.update(d); } catch { /* model loading */ }
      }
    }
    if (this.armed) {
      if (!this.open()) { this.stop(); this.game.hud.toast('PIER CLOSED', 'The well shuts at 19:00'); }
      else {
        this.pullAcc += d;
        if (this.pullAcc >= 0.1) { this.pullAcc = 0; this.pullStep(0.1); }
        this.setHud(`WELL ${this.counted.size}/5 - ${this.copNear ? 'COP IN PULL - RELEASE NOW' : 'release to fling'}`);
      }
    } else {
      this.setHud('');
      if (this.open()) this.game.frameBlips.push(this.blip);
    }
    // one offer, vehicleOk so it works from a car too
    const p = this.game.player.position;
    if (!this.game.dead && dist2(WX, WZ, p.x, p.z) < 49) {
      if (this.armed) {
        (this.game as any).interact?.offer({ id: 'gravity-well-release', x: WX, y: 1, z: WZ, r: 6, priority: 4, vehicleOk: true, label: 'Release the crate - FLING everything', act: () => this.release() });
      } else if (this.lockout > 0) {
        (this.game as any).interact?.offer({ id: 'gravity-well-locked', x: WX, y: 1, z: WZ, r: 6, priority: 4, vehicleOk: true, label: `Well locked - ${Math.ceil(this.lockout)}s`, act: () => {} });
      } else if (this.open()) {
        (this.game as any).interact?.offer({ id: 'gravity-well-arm', x: WX, y: 1, z: WZ, r: 6, priority: 4, vehicleOk: true, label: `Arm the gravity well - pull 5 cars for ${PAY.gig} dollars`, act: () => this.start() });
      } else {
        (this.game as any).interact?.offer({ id: 'gravity-well-closed', x: WX, y: 1, z: WZ, r: 6, priority: 4, vehicleOk: true, label: 'Gravity Well Pier - opens 13:00', act: () => this.game.hud.toast('GRAVITY PIER', 'Opens 13:00 - 19:00') });
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.armed, visible: this.group.visible, carsInPier: this.counted.size, fleet: this.fleet.length, copNear: this.copNear, open: this.open(), lockout: this.lockout };
  }

  dispose() {
    this.disposed = true;
    this.armed = false; this.flungT = -1;
    this.clearFleet(); this.clearLocalPeds();
    this.coilMat.dispose(); // merged deck geometry and prop materials are shared - scene removal only
    this.game.gfx.scene.remove(this.group);
    this.pierRing.remove(); this.pullRing.remove(); this.beam.remove(); this.crate.dispose();
    this.hud?.remove();
    delete (this.game as any).gravityWellPier;
  }
}
