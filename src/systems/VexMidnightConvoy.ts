/**
 * S3350 - The Vex Garage Midnight Convoy.
 * The convoy is the chase: four real cars roll out on street x = 164 on their
 * own at midnight (or for PAY.petty from the pavement front at 176, 123, east of
 * street x = 164), and the
 * player slots into the moving gaps between them. Six gap rings sit on the
 * street; a ring is open while no convoy car is near it, forceable while a car
 * is close, and a gap the player was near but missed costs 10 s. Six clean
 * slots (4+ banks it) pay PAY.job; forcing a gap raises heat.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 176, CZ = 123; // rest front: CONVOY sign + one 2.5 m ring, 9 m from the LIFT front at (176, 132), 9 m from the CHIPS front at (176, 114)
const LANE_X = 166.2; // 164 road centre + 2.2 m right-hand lane, heading +z
const NEAR = 300;
const RUN_LEN = 180;
const RING_Z = [104, 126, 148, 170, 192, 214];
const CAR_START_Z = [28, 52, 76, 100];
const CAR_KINDS = ['sports', 'muscle', 'suv', 'sedan'];
const CAR_PAINTS = [0xd8322a, 0x2a6fd8, 0x35c46a, 0xd8b32a];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const COL_OPEN = 0x35e0ff, COL_WAIT = 0xffd23f, COL_FORCED = 0xff8a2a;
const COL_CLEAN = 0x3cdc5a, COL_DIRTY = 0xff5544, COL_GONE = 0x445566;

interface RingState { z: number; done: boolean; clean: boolean; forced: boolean; mode: 'wait' | 'open' | 'forced' | 'shut'; }
interface ConvoyCar { v: Vehicle; d: Driver; }

export class VexMidnightConvoy implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // garage, dressing and marshal: run only, hidden at rest
  private rings!: InstBatch;
  private restRing!: InstHandle;
  private garageMesh: THREE.Mesh | null = null;
  private marshal: CharacterModel | null = null;
  private cars: ConvoyCar[] = [];
  private ringStates: RingState[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private active = false;
  private left = RUN_LEN;
  private clean = 0;
  private forced = 0;
  private missed = 0;
  private checkAcc = 0;
  private prevH = -1;
  private autoFired = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).vexMidnightConvoy = this;
    this.group.name = 'vex-midnight-convoy';
    this.runGroup.name = 'vex-midnight-convoy-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    // At rest a visitor sees only this: one CONVOY sign and one 2.5 m ring.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'CONVOY', color: 0x35e0ff });
    this.restRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    this.buildGarage();
    this.buildMarshal();
    this.rings = inst.batch('ring', RING_Z.length, { owner: this.group, base: _m.makeScale(2, 2, 2) });
    this.rings.visible = false;
    for (let i = 0; i < RING_Z.length; i++) this.ringStates.push({ z: RING_Z[i], done: false, clean: false, forced: false, mode: 'wait' });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ee8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down - the convoy pulled away'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'vexconvoy', name: 'VEX CONVOY', glyph: 'V', bg: '#12283a', rows: () => [{
          t: 'Midnight Convoy', s: this.active ? `${this.clean + this.forced}/6 slots - ${Math.ceil(this.left)}s left` : `Roll out for ${PAY.petty} dollars at the Vex garage`,
          act: () => { if (!this.active) this.startConvoy(false); },
        }] });
      } catch { /* phone app optional */ }
    }
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      cars: this.cars.length, clean: this.clean, forced: this.forced, missed: this.missed,
      left: this.active ? Math.ceil(this.left) : 0, hour: this.game.gfx.timeOfDay,
    };
  }

  private buildGarage() {
    // One merged forecourt hero: raised pad, garage face and a glowing trim strip.
    const parts: THREE.BufferGeometry[] = [];
    const tint = (geo: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo.toNonIndexed();
    };
    parts.push(tint(new THREE.BoxGeometry(4.6, 0.14, 26).translate(175, 0.07, 115), 0x3d4550)); // run-only pad, as built; rest front is at CZ
    parts.push(tint(new THREE.BoxGeometry(1.6, 4.4, 9).translate(176.6, 2.2, 109), 0x232a33));
    parts.push(tint(new THREE.BoxGeometry(1.7, 0.5, 9.2).translate(176.6, 4.55, 109), 0x35e0ff));
    parts.push(tint(new THREE.BoxGeometry(0.9, 2.6, 5).translate(176.4, 1.3, 109), 0x11161c));
    parts.push(tint(new THREE.BoxGeometry(4.6, 0.3, 0.4).translate(175, 0.15, 101.5), 0xd8b32a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.garageMesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35, emissive: 0x35e0ff, emissiveIntensity: 0.08 }));
    this.garageMesh.name = 'vex-garage';
    this.garageMesh.castShadow = false;
    this.garageMesh.receiveShadow = true;
    this.garageMesh.matrixAutoUpdate = false;
    this.garageMesh.updateMatrix();
    this.runGroup.add(this.garageMesh);
    props.add(this.runGroup, 'neon', { x: 176.4, y: 3.4, z: 109, rotY: -Math.PI / 2, text: 'CONVOY', color: 0x35e0ff });
    props.add(this.runGroup, 'lamp', { x: 174.2, z: 110, color: 0xffd23f });
    props.add(this.runGroup, 'floodlight', { x: 176.4, z: 122, rotY: -Math.PI / 2, color: 0x35e0ff });
    props.add(this.runGroup, 'cones', { x: 174, z: 119, rotY: Math.PI / 2, color: 0xff6a22 });
    props.add(this.runGroup, 'cones', { x: 174, z: 127, rotY: Math.PI / 2, color: 0xff6a22 });
  }

  private buildMarshal() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('gang', false, () => 0.37));
    m.object.position.set(174.4, 0, 120); // run-only marshal, near the (176, 123) front
    m.object.rotation.y = -Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.runGroup.add(m.object);
    this.marshal = m;
  }

  private startConvoy(free: boolean) {
    if (this.active || this.disposed) return;
    if (!free && !charge(this.game, PAY.petty, 'vex convoy')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to roll out`);
      return;
    }
    this.active = true; this.runGroup.visible = true;
    this.left = RUN_LEN;
    this.clean = 0; this.forced = 0; this.missed = 0; this.checkAcc = 0;
    for (const r of this.ringStates) { r.done = false; r.clean = false; r.forced = false; r.mode = 'wait'; }
    this.cars.length = 0;
    for (let i = 0; i < CAR_KINDS.length; i++) {
      const v = this.game.spawnVehicle(CAR_KINDS[i], new THREE.Vector3(LANE_X, 0.9, CAR_START_Z[i]), 0, CAR_PAINTS[i]);
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = false; d.cruise = 7.5; d.obeySignals = false; d.hold = false;
      d.setLane(2.2);
      d.goal = new THREE.Vector3(LANE_X, 0, 520);
      this.cars.push({ v, d });
    }
    this.rings.visible = true;
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'vex-midnight-convoy', text: 'Slot into the convoy gaps' });
    this.game.hud.toast('CONVOY ROLLING', 'Drive into a glowing ring between cars - hold to slot in');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private slotRing(i: number, force: boolean) {
    const r = this.ringStates[i];
    if (!this.active || !r || r.done) return;
    r.done = true; r.forced = force; r.clean = !force;
    if (force) {
      this.forced++;
      this.game.wanted.addHeat(30);
      this.game.hud.toast('FORCED THE GAP', '+30 heat - the marshal saw that');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(LANE_X, 1, r.z) });
    } else {
      this.clean++;
      this.game.hud.toast('CLEAN SLOT', `${this.clean} of 6 - stay with the convoy`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(LANE_X, 1, r.z) });
    }
    this.refreshRings();
    if (this.ringStates.every((s) => s.done)) this.endRun(true, '');
  }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    const banked = won && this.clean >= 4;
    if (banked) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'vex midnight convoy' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'vex-midnight-convoy' });
      this.game.hud.toast('CONVOY BANKED', `+${PAY.job} dollars - ${this.clean} clean slots`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'vex-midnight-convoy' });
      this.game.hud.toast(won ? 'CONVOY SLIPPED AWAY' : 'CONVOY LOST', why || `${this.clean} clean slots - 4 clean bank the convoy`);
    }
    for (const c of this.cars) {
      try { this.game.traffic.release(c.v); } catch { /* gone */ }
      if (this.game.player.vehicle !== c.v && this.game.vehicles.includes(c.v)) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    }
    this.cars.length = 0;
    this.rings.visible = false; this.runGroup.visible = false;
    this.setHud('');
  }

  private refreshRings() {
    for (let i = 0; i < this.ringStates.length; i++) {
      const r = this.ringStates[i];
      _m.makeTranslation(LANE_X, 0.06, r.z);
      this.rings.setMatrixAt(i, _m);
      const col = r.done ? (r.clean ? COL_CLEAN : r.forced ? COL_DIRTY : COL_GONE)
        : r.mode === 'open' ? COL_OPEN : r.mode === 'forced' ? COL_FORCED : COL_WAIT;
      this.rings.setColorAt(i, _c.setHex(col));
    }
  }

  private checkGaps() {
    const p = this.game.player.position;
    let changed = false;
    for (let i = 0; i < this.ringStates.length; i++) {
      const r = this.ringStates[i];
      if (r.done) continue;
      let nearCar = 1e9, passed = 0;
      for (const c of this.cars) {
        if (c.v.destroyed) continue;
        const d = Math.hypot(c.v.position.x - LANE_X, c.v.position.z - r.z);
        if (d < nearCar) nearCar = d;
        if (c.v.position.z > r.z + 2) passed++;
      }
      if (passed >= 2) {
        r.done = true; r.mode = 'wait'; changed = true;
        if (Math.hypot(p.x - LANE_X, p.z - r.z) < 25) {
          this.missed++;
          this.left = Math.max(1, this.left - 10);
          this.game.hud.toast('GAP MISSED', '-10 s - the convoy moved on');
        }
        continue;
      }
      const mode = nearCar > 7.5 ? 'open' : nearCar > 2.5 ? 'forced' : 'shut';
      if (mode !== r.mode) { r.mode = mode; changed = true; }
    }
    if (changed) this.refreshRings();
    if (this.ringStates.every((s) => s.done)) this.endRun(true, '');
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
    if (!this.group.visible) return;
    const h = this.game.gfx.timeOfDay;
    if (this.prevH >= 23.9 && h < 1 && !this.autoFired && this.prevH >= 0) { this.autoFired = true; this.startConvoy(true); }
    if (h > 6) this.autoFired = false;
    this.prevH = h;

    if (this.marshal && dx * dx + dz * dz < 120 * 120) this.marshal.update(dt);
    const p = this.game.player.position;
    const nearForecourt = Math.hypot(p.x - CX, p.z - CZ) < 36;
    if (nearForecourt) this.game.frameBlips.push(this.blip);

    if (!this.active) {
      this.runGroup.visible = false;
      if (!this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 6) {
        (this.game as any).interact?.offer({
          id: 'vex-convoy-start', x: CX, y: 1, z: CZ, r: 5, priority: 4, hold: 1.5,
          label: `Roll out the convoy - ${PAY.petty} dollars`,
          act: () => this.startConvoy(false),
        });
        this.setHud(`Vex garage - convoy rolls for ${PAY.petty} dollars`);
      } else this.setHud('');
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.endRun(false, 'Time ran out - the convoy rolled on'); return; }
    this.setHud(`CONVOY ${this.clean + this.forced}/6 - clean ${this.clean} - ${Math.ceil(this.left)}s`);

    this.checkAcc += dt;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.checkGaps(); if (!this.active) return; }

    const pv = this.game.player.vehicle;
    if (pv && !this.game.dead) {
      for (let i = 0; i < this.ringStates.length; i++) {
        const r = this.ringStates[i];
        if (r.done || (r.mode !== 'open' && r.mode !== 'forced')) continue;
        if (Math.hypot(p.x - LANE_X, p.z - r.z) > 10) continue;
        (this.game as any).interact?.offer({
          id: `vex-gap-${i}`, x: LANE_X, y: 1, z: r.z, r: 4.5, priority: 5,
          hold: r.mode === 'open' ? 1 : 0.7, vehicleOk: true,
          label: r.mode === 'open' ? 'Slot into the gap' : 'Force the gap (+heat)',
          act: () => this.slotRing(i, r.mode === 'forced'),
        });
      }
    }
  }

  stop() { this.endRun(false, 'Convoy pulled in'); }

  dispose() {
    this.disposed = true;
    if (this.active) { this.active = false; this.rings.visible = false; this.runGroup.visible = false; }
    this.restRing?.remove();
    for (const c of this.cars) {
      try { this.game.traffic.release(c.v); } catch { /* gone */ }
      if (this.game.player?.vehicle !== c.v && this.game.vehicles.includes(c.v)) { try { this.game.removeVehicle(c.v); } catch { /* gone */ } }
    }
    this.cars.length = 0;
    this.rings.dispose();
    this.marshal = null;
    this.game.gfx.scene.remove(this.group);
    this.garageMesh?.geometry.dispose();
    this.garageMesh = null;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).vexMidnightConvoy;
  }
}
