/**
 * S4243 - Crown North Street Dance: the chain is the dance.
 * A stone dance front, step rail and sound box sit on the pavement east of
 * street x=328 (x>=338), with a parked car at the kerb. One offer starts a
 * 150 s set. The player steps only at the glowing chain edge: that dancer
 * steps in and pulls every dancer behind them forward one notch. Stepping
 * mid-chain costs 10 s. Each clean step pays PAY.petty; 6 clean steps pay
 * PAY.job. At rest only the static front, DANCE neon and one 3 m ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 340, CZ = -176;
const RAIL_X = 342;
const N = 6;
const SET_S = 150;
const NEAR = 300;
const GOLD = 0xd4af37, GREEN = 0x1f7a4d, STONE = 0x8f9096, DARK = 0x23262e;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}
const homeZ = (i: number) => CZ - 4.5 + i * 1.8;

export class CrownNorthStreetDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring: InstHandle;
  private edge: InstHandle;
  private dancers: CharacterModel[] = [];
  private targetZ: number[] = [];
  private lampMat = mats.unique({ color: 0x3a2d08, emissive: GOLD, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampGeo: THREE.BufferGeometry | null = null;
  private staticGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#d4af37', size: 9 };
  private live = false;
  private setStart = 0;
  private setDur = SET_S;
  private chain = 0;
  private clean = 0;
  private chains = 0;
  private lastStepAt = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).crownNorthStreetDance = this;
    this.group.name = 'crown-north-street-dance';
    this.group.add(this.liveGroup);
    this.buildStatic();
    this.buildProps();
    this.buildDancers();
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: GOLD, owner: this.group });
    this.edge = inst.add('ring', { x: RAIL_X, y: 0.06, z: homeZ(0), scale: 2, color: GOLD, owner: this.liveGroup });
    this.edge.setVisible(false);
    this.liveGroup.visible = false;
    this.spawnCar();
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(8, 0.35, 10), 341, 0.18, CZ, STONE);            // dance platform
    add(new THREE.BoxGeometry(2.2, 0.35, 10), 338.6, 0.35, CZ, 0x9aa0a8);      // raised west step
    add(new THREE.BoxGeometry(8, 1.4, 0.6), 341, 0.7, CZ - 9.3, 0x7c7f87);     // stone front wall
    add(new THREE.BoxGeometry(8.2, 0.14, 0.8), 341, 1.47, CZ - 9.3, GOLD);     // gold trim
    add(new THREE.BoxGeometry(8.2, 0.14, 0.8), 341, 0.25, CZ - 9.3, GREEN);   // green foot
    add(new THREE.BoxGeometry(1.2, 2.6, 1.0), 338.5, 1.3, CZ - 8.2, DARK);     // sound box
    add(new THREE.CylinderGeometry(0.45, 0.45, 0.08, 16), 338.5, 2.68, CZ - 8.2, GOLD); // gold cap
    add(new THREE.BoxGeometry(0.14, 0.55, 10), 343.6, 0.28, CZ, GREEN);        // step rail
    for (let i = 0; i < 5; i++) add(new THREE.BoxGeometry(0.16, 0.55, 0.16), 343.6, 0.28, CZ - 4 + i * 2, GOLD);
    add(new THREE.BoxGeometry(0.3, 0.5, 0.3), 338.5, 0.25, CZ - 4.5, DARK);    // front lamp foot
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.staticGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.lampGeo = new THREE.BoxGeometry(0.34, 0.34, 0.34);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(338.5, 0.68, CZ - 4.5);
    lamp.matrixAutoUpdate = false; lamp.updateMatrix();
    this.group.add(lamp);
  }

  private buildProps() {
    props.add(this.group, 'neon', { x: CX, y: 3.6, z: CZ - 9, rotY: -Math.PI / 2, text: 'DANCE', color: GOLD });
    props.add(this.group, 'lamp', { x: 346, z: CZ - 8, color: GOLD });
    props.add(this.group, 'floodlight', { x: 346.5, z: CZ - 6, rotY: -Math.PI / 2, color: GREEN });
    props.add(this.group, 'stall', { x: 346.5, z: CZ, rotY: -Math.PI / 2, text: 'STEP CHAIN', color: GREEN });
    props.add(this.group, 'cones', { x: 338.5, z: CZ - 6, rotY: Math.PI / 2, color: GOLD });
    props.add(this.group, 'barrier', { x: 345.5, z: CZ - 8, rotY: Math.PI / 2, color: GOLD });
  }

  private buildDancers() {
    for (let i = 0; i < N; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.53 + i * 0.19)); } catch { /* queued until ready */ }
      m.object.position.set(RAIL_X, 0, homeZ(i));
      m.object.rotation.y = -Math.PI / 2;
      m.object.visible = false;
      this.liveGroup.add(m.object);
      this.dancers.push(m);
      this.targetZ.push(homeZ(i));
    }
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(334.5, 0.9, CZ + 4), Math.PI / 2, GREEN);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private beginSet() {
    this.live = true;
    this.setStart = this.game.time;
    this.setDur = SET_S;
    this.chain = 0; this.clean = 0; this.chains = 0; this.lastStepAt = 0;
    for (let i = 0; i < N; i++) this.targetZ[i] = homeZ(i);
    this.liveGroup.visible = true;
    for (const d of this.dancers) d.object.visible = true;
    this.edge.setVisible(true);
    this.edge.set(RAIL_X, 0.06, homeZ(0), 2);
    this.ring.setColor(GOLD);
    this.game.hud.toast('CHAIN SET', '150 seconds - step only at the glowing edge dancer');
  }

  private endSet() {
    this.live = false;
    this.liveGroup.visible = false;
    this.edge.setVisible(false);
    for (const d of this.dancers) { try { d.dance(0); } catch { /* recycled */ } d.object.visible = false; }
    this.ring.setColor(0xcfd4dc);
    this.setHud('');
  }

  private step() {
    if (!this.live || this.disposed || this.game.time < this.lastStepAt + 0.6) return;
    this.lastStepAt = this.game.time;
    const p = this.game.player.position;
    let mid = false;
    for (let i = 0; i < N; i++) {
      if (i === this.chain) continue;
      const dx = p.x - RAIL_X, dz = p.z - this.dancers[i].object.position.z;
      if (dx * dx + dz * dz < 12.25) { mid = true; break; }
    }
    const edgeD = this.dancers[this.chain];
    const edx = p.x - edgeD.object.position.x, edz = p.z - edgeD.object.position.z;
    if (edx * edx + edz * edz < 12.25) {
      try { edgeD.dance(2, 130); } catch { /* loading */ }
      for (let i = 0; i < N; i++) this.targetZ[i] = homeZ(i) - (i <= this.chain ? 2 : 0.9);
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crown north chain step' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.chain++;
      if (this.chain >= N) {
        this.chain = 0; this.chains++;
        for (let i = 0; i < N; i++) this.targetZ[i] = homeZ(i);
        this.game.hud.toast(`CHAIN x${this.chains}`, 'The whole line stepped - chain restarts at the edge');
      } else {
        this.game.hud.toast('CHAIN STEP', `${this.chain}/${N} in line - +${PAY.petty} dollars`);
      }
      if (this.clean >= 6) {
        this.clean = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown north six clean chain steps' });
        this.game.hud.toast('SIX CLEAN STEPS', `+${PAY.job} dollars bonus`);
      }
    } else if (mid) {
      this.setDur -= 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      this.game.hud.toast('MID-CHAIN!', 'Step at the glowing edge - 10 seconds off the set');
    } else {
      this.game.hud.toast('NOT AT THE EDGE', 'Move to the glowing edge dancer and step');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.lampMat.emissiveIntensity = 1 + Math.sin(this.game.time * 3) * 0.6;
    if (this.live && this.game.time - this.setStart >= this.setDur) this.endSet();
    if (!this.live) {
      this.setHud('');
      this.game.frameBlips.push(this.blip);
      const p0 = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 36) {
        const inter = (this.game as any).interact;
        if (inter && typeof inter.offer === 'function') {
          inter.offer({ id: 'crown-north-chain-start', x: CX, y: 1, z: CZ, r: 6, priority: 4, label: `Start the chain - 150s set, +${PAY.petty} dollars a step`, act: () => this.beginSet() });
        }
      }
      return;
    }
    const elapsed = this.game.time - this.setStart;
    this.setHud(`CHAIN ${this.chain}/${N} - ${this.clean}/6 clean - ${Math.max(0, Math.ceil(this.setDur - elapsed))}s left`);
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (let i = 0; i < this.dancers.length; i++) {
        const o = this.dancers[i].object;
        const tz = this.targetZ[i];
        if (Math.abs(o.position.z - tz) > 0.02) o.position.z += (tz - o.position.z) * Math.min(1, d * 5);
        this.dancers[i].update(d);
      }
      const ed = this.dancers[this.chain];
      if (ed) this.edge.set(RAIL_X, 0.06, ed.object.position.z, 2);
    }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    if ((p.x - RAIL_X) ** 2 + (p.z - CZ) ** 2 < 144) {
      inter.offer({
        id: 'crown-north-chain-step', x: RAIL_X, y: 1, z: CZ, r: 12, priority: 4,
        label: `Step the chain - edge ${this.chain + 1}/${N}, ${this.clean}/6 clean`,
        act: () => this.step(),
      });
    }
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      chain: this.chain, clean: this.clean, chains: this.chains,
      setLeft: this.live ? Math.max(0, Math.round(this.setDur - (this.game.time - this.setStart))) : 0,
      dancers: this.dancers.length,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; for (const d of this.dancers) { try { d.dance(0); } catch { /* gone */ } } }
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.ring.remove();
    this.edge.remove();
    this.game.gfx.scene.remove(this.group);
    this.staticGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).crownNorthStreetDance;
  }
}
