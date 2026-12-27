import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -780, CZ = 1980;
const NEAR = 300;
const RUN_S = 150;
const GOAL = 8;
const WATER_Z = CZ + 2; // water line; sign sits 15 m on the dry (-z) side
const SIGN_X = CX, SIGN_Z = WATER_Z - 15;
const PER_POOL = 3;

interface Pool { x: number; z: number; y: number; left: number; seed: number }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class TidepoolTreasure implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = 2.2;
  private pools: Pool[] = [];
  private poolDiscs!: InstBatch;
  private shells!: InstBatch;
  private restRing!: InstHandle;
  private flood!: THREE.Mesh;
  private floodMat!: THREE.MeshStandardMaterial;
  private lampHead!: THREE.Mesh;
  private car: Vehicle | null = null;
  private running = false;
  private runLeft = 0;
  private pouch = 0; // bagged at pools, not yet banked at the sign
  private floodLevel = 0.25; // 0 low .. 1 flood; each bag raises it
  private lastFloodPulse = -1;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#7fe8ff', size: 8 };
  private shellSig = '';

  constructor(private game: Game) {
    (game as any).tidepoolTreasure = this;
    this.group.name = 'tidepool-treasure';
    this.game.gfx.scene.add(this.group);
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* 2.2 fallback */ }
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aeefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private gyAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private build() {
    const turq = 0x2fd8e8;
    // Dry side: exactly 6 PropKit props.
    props.add(this.group, 'neon', { x: SIGN_X, y: this.gyAt(SIGN_X, SIGN_Z) + 4.2, z: SIGN_Z, rotY: Math.PI, text: 'TREASURE', color: turq });
    props.add(this.group, 'stall', { x: CX - 18, z: CZ - 15, y: this.gyAt(CX - 18, CZ - 15), rotY: 0.6, text: 'TIDE\nTREASURE', color: turq });
    props.add(this.group, 'lamp', { x: CX - 13, z: CZ - 17, y: this.gyAt(CX - 13, CZ - 17), rotY: 0.5 });
    props.add(this.group, 'floodlight', { x: CX + 14, z: CZ - 14, y: this.gyAt(CX + 14, CZ - 14), rotY: -0.8 });
    props.add(this.group, 'cones', { x: CX + 8, z: CZ - 12, y: this.gyAt(CX + 8, CZ - 12), rotY: 0.2 });
    props.add(this.group, 'barrier', { x: CX + 4, z: CZ - 10.5, y: this.gyAt(CX + 4, CZ - 10.5), rotY: 0.3 });
    // Rest marker: one ring, <= 3 m, on dry ground under the sign.
    this.restRing = inst.add('ring', { x: SIGN_X, y: this.gyAt(SIGN_X, SIGN_Z) + 0.12, z: SIGN_Z, scale: 3, color: turq, owner: this.group });
    // Coral pool front: one merged mesh (coral mat shared), along the water line.
    const coralParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 14; i++) {
      const x = CX - 15 + i * 2.3, z = WATER_Z + 1.2 + (i % 3) * 0.7;
      const g = new THREE.BoxGeometry(1.7, 0.8 + (i % 4) * 0.22, 1.1).toNonIndexed();
      g.translate(x, this.gyAt(x, z) + 0.35, z); coralParts.push(g);
      const h = new THREE.SphereGeometry(0.55, 8, 6).toNonIndexed();
      h.scale(1.3, 0.7, 1); h.translate(x + 0.8, this.gyAt(x, z) + 0.55, z + 0.3); coralParts.push(h);
    }
    const coralGeo = mergeGeometries(coralParts, false);
    coralParts.forEach((g) => g.dispose());
    if (coralGeo) {
      const coral = new THREE.Mesh(coralGeo, mats.std({ color: 0xff7a5c, roughness: 0.9 }));
      coral.receiveShadow = true; coral.matrixAutoUpdate = false; coral.updateMatrix();
      this.group.add(coral);
    }
    // 6 pools in one SharedInst batch (discs), sand under each in one merged mesh.
    const defs: [number, number][] = [[-13, 3], [-5, 5], [3, 3], [-9, 10], [6, 11], [13, 8]];
    const sandParts: THREE.BufferGeometry[] = [];
    for (const [dx, dz] of defs) {
      const x = CX + dx, z = CZ + dz, y = this.gyAt(x, z);
      const g = new THREE.CircleGeometry(2.5, 18).rotateX(-Math.PI / 2);
      g.translate(x, y + 0.06, z); sandParts.push(g);
      this.pools.push({ x, z, y, left: PER_POOL, seed: x * 0.13 + z * 0.07 });
    }
    const sandGeo = mergeGeometries(sandParts, false);
    sandParts.forEach((g) => g.dispose());
    if (sandGeo) {
      const sand = new THREE.Mesh(sandGeo, mats.std({ color: 0xd9b97e, roughness: 1 }));
      sand.receiveShadow = true; sand.matrixAutoUpdate = false; sand.updateMatrix();
      this.group.add(sand);
    }
    this.poolDiscs = inst.batch('disc', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(2.3, 1, 2.3), color: 0x2fa8c8 });
    for (let i = 0; i < this.pools.length; i++) {
      const p = this.pools[i];
      _m.makeTranslation(p.x, p.y + 0.1, p.z);
      this.poolDiscs.setMatrixAt(i, _m);
      this.poolDiscs.handles[i].setVisible(false);
    }
    // Shells: one batch for every pool.
    this.shells = inst.batch('sphere', this.pools.length * PER_POOL, {
      owner: this.group, base: new THREE.Matrix4().makeScale(0.22, 0.15, 0.22), color: 0xfdf6e3,
    });
    // Flood line + front lamp head share ONE unique emissive material.
    this.floodMat = mats.unique({ color: 0x1f9ab8, emissive: 0x2fd8ff, emissiveIntensity: 0.7, transparent: true, opacity: 0.62, roughness: 0.4 });
    const floodGeo = new THREE.CircleGeometry(24, 32).rotateX(-Math.PI / 2);
    this.flood = new THREE.Mesh(floodGeo, this.floodMat);
    this.flood.position.set(CX + 1, this.gy + 0.14, CZ + 7);
    this.flood.renderOrder = 2; this.flood.visible = false;
    this.group.add(this.flood);
    const poleGeo = new THREE.CylinderGeometry(0.07, 0.09, 3.4, 6);
    const pole = new THREE.Mesh(poleGeo, mats.std({ color: 0x4a5560, roughness: 0.6, metalness: 0.5 }));
    pole.position.set(CX - 17, this.gyAt(CX - 17, WATER_Z) + 1.7, WATER_Z);
    pole.castShadow = false;
    this.group.add(pole);
    const headGeo = new THREE.BoxGeometry(0.55, 0.35, 0.35);
    this.lampHead = new THREE.Mesh(headGeo, this.floodMat);
    this.lampHead.position.set(CX - 17, this.gyAt(CX - 17, WATER_Z) + 3.5, WATER_Z);
    this.group.add(this.lampHead);
    // One parked real car on the dry side.
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 9, this.gyAt(CX - 9, CZ - 21) + 0.9, CZ - 21), 0.35, 0x2fd8e8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
    this.refreshShells(true);
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'tidepool entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.running = true; this.runLeft = RUN_S; this.pouch = 0; this.floodLevel = 0.25;
    for (const p of this.pools) p.left = PER_POOL;
    this.refreshShells(true); this.syncPools();
    (this.game as any).weather?.setWeather?.('clear');
    this.game.bus.emit('mission', { kind: 'start', id: 'tidepool-treasure', text: 'Bag shells, then bank at the sign before the flood' });
    this.game.hud.toast('FLOOD BAG', `Bag ${GOAL} shells, then bank at the sign`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.pouch = 0; this.setHud(''); this.syncPools(); this.refreshShells(true);
  }

  private bag(p: Pool) {
    if (!this.running || p.left <= 0) return;
    p.left--; this.pouch++;
    this.floodLevel = Math.min(1, this.floodLevel + 0.13); // every bag raises the next flood
    this.refreshShells();
    this.game.hud.toast('SHELL BAGGED', `${this.pouch} in pouch - flood ${Math.round(this.floodLevel * 100)}%`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private bank() {
    if (!this.running) return;
    const n = this.pouch;
    this.running = false; this.pouch = 0; this.setHud(''); this.syncPools(); this.refreshShells(true);
    if (n >= GOAL) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'tidepool treasure flood bag' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tidepool-treasure' });
      this.game.hud.toast('BANKED BEFORE THE FLOOD', `+${PAY.job} dollars - ${n} shells`);
    } else if (n > 0) {
      const pay = n * 10;
      this.game.bus.emit('cash', { amount: pay, reason: 'tidepool treasure early bank' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-treasure' });
      this.game.hud.toast('EARLY BANK', `+${pay} dollars - ${n} shells, need ${GOAL} for ${PAY.job}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-treasure' });
      this.game.hud.toast('EMPTY POUCH', `Bag ${GOAL} shells first`);
    }
  }

  private doFlood() {
    const lost = this.pouch;
    this.pouch = 0;
    this.runLeft = Math.max(0, this.runLeft - 10); // a flood over unbagged shells costs 10 s
    this.floodLevel = 0.15;
    for (const p of this.pools) p.left = PER_POOL;
    this.refreshShells(true);
    this.game.hud.toast('THE FLOOD', lost > 0 ? `Took ${lost} unbagged shell${lost > 1 ? 's' : ''} - 10 s lost` : 'The flood resets the pools');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 });
  }

  private syncPools() {
    for (let i = 0; i < this.poolDiscs.handles.length; i++) this.poolDiscs.handles[i].setVisible(this.running);
    this.flood.visible = this.running;
    if (this.running) {
      this.flood.position.y = this.gy + 0.14 + this.floodLevel * 0.45;
      const s = 0.75 + this.floodLevel * 0.5;
      this.flood.scale.set(s, 1, s);
    }
  }

  private refreshShells(force = false) {
    let sig = this.running ? 'r' : 'i';
    for (const p of this.pools) sig += p.left;
    if (!force && sig === this.shellSig) return;
    this.shellSig = sig;
    let i = 0;
    for (const p of this.pools) {
      for (let k = 0; k < PER_POOL; k++, i++) {
        const show = this.running && k < p.left;
        if (show) {
          const a = (k * 2.1) + p.seed;
          _q.setFromAxisAngle(_up, a);
          _m.compose(_p.set(p.x + Math.cos(a) * 1.1, p.y + 0.22, p.z + Math.sin(a) * 1.1), _q, _s.set(1, 1, 1));
          this.shells.setMatrixAt(i, _m);
          _c.setHex(k === 1 ? 0xffd9e8 : k === 2 ? 0xbfeaff : 0xfdf6e3);
          this.shells.setColorAt(i, _c);
        }
        this.shells.handles[i]?.setVisible(show);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.running; }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (!this.running) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.running && onFoot && (p.x - SIGN_X) ** 2 + (p.z - SIGN_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'tidepool-start', x: SIGN_X, y: this.gy + 1, z: SIGN_Z, r: 5, priority: 3,
        label: `Flood Bag - ${PAY.petty} dollars`, act: () => this.start(),
      });
    }
    if (this.running) {
      this.runLeft -= d;
      this.floodLevel = Math.min(1, this.floodLevel + d / 60); // base tide; bags add on top
      if (this.runLeft <= 0) { this.bank(); return; }
      if (this.floodLevel >= 1) { this.doFlood(); }
      else this.syncPools();
      // Lamp + flood share the unique material: pulse harder as the flood nears.
      const pulse = this.floodLevel > 0.75 ? 1.1 + Math.sin(this.game.time * 8) * 0.7 : 0.7 + this.floodLevel * 0.5;
      if (Math.abs(pulse - this.lastFloodPulse) > 0.05) { this.floodMat.emissiveIntensity = pulse; this.lastFloodPulse = pulse; }
      if (onFoot) {
        let nearPool: Pool | null = null, nearD = 16;
        for (const pool of this.pools) {
          const dd = (p.x - pool.x) ** 2 + (p.z - pool.z) ** 2;
          if (dd < nearD) { nearD = dd; nearPool = pool; }
        }
        if (nearPool && nearPool.left > 0) {
          (this.game as any).interact?.offer({
            id: 'tidepool-bag', x: nearPool.x, y: nearPool.y + 1, z: nearPool.z, r: 4, priority: 5,
            label: `Bag a shell - flood ${Math.round(this.floodLevel * 100)}%`, act: () => this.bag(nearPool!),
          });
        }
        if ((p.x - SIGN_X) ** 2 + (p.z - SIGN_Z) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'tidepool-bank', x: SIGN_X, y: this.gy + 1, z: SIGN_Z, r: 5, priority: 6,
            label: `Bank ${this.pouch} shell${this.pouch === 1 ? '' : 's'} - end hunt`, act: () => this.bank(),
          });
        }
      }
      this.setHud(`Pouch ${this.pouch}/${GOAL} - flood ${Math.round(this.floodLevel * 100)}% - ${Math.ceil(this.runLeft)}s`);
    } else {
      this.setHud('');
      if (Math.abs(this.floodMat.emissiveIntensity - 0.7) > 0.05) this.floodMat.emissiveIntensity = 0.7;
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, pouch: this.pouch, flood: Math.round(this.floodLevel * 100) / 100, runLeft: Math.round(this.runLeft) };
  }

  dispose() {
    this.disposed = true; this.running = false;
    this.setHud(''); this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.poolDiscs?.dispose();
    this.shells?.dispose();
    this.restRing?.remove();
    this.flood.geometry.dispose(); this.floodMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).tidepoolTreasure;
  }
}
