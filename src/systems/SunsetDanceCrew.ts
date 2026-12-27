/**
 * S3783 - Sunset Dance Crew, the lean rebuild. The crowd is the metronome:
 * the front row leans toward the DJ on a slow swell, and a drop only lands
 * while they lean. Call one on a flat row and you lose 10 s. A set costs
 * PAY.petty, runs 120 s, pays PAY.petty per clean drop, and 6 clean drops
 * bank PAY.job and end the set. At rest: only the turquoise DANCE neon and
 * one 3 m ring (plus the parked car at the kerb). The dance front, speaker
 * cart, beat lamp and crowd appear only while a set is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = 340, CZ = 388;
const NEAR = 300;
const SET_S = 120;
const LEAN_PERIOD = 3.6;
const LEAN_ON = 0.25, LEAN_OFF = 0.62;
const GOAL = 6;
const CORAL = 0xff6a4a, TURQ = 0x2fd8ff;

const _q = new THREE.Quaternion();
const _z = new THREE.Vector3(0, 0, 1);
const _c1 = new THREE.Color(CORAL), _c2 = new THREE.Color(TURQ), _c3 = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class SunsetDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 3, color: TURQ, owner: this.group });
  private folk: Crowd;
  private lampMat = mats.unique({ color: 0x11131a, emissive: TURQ, emissiveIntensity: 0.4, roughness: 0.4 });
  private lampGeo: THREE.BufferGeometry | null = null;
  private frontGeo: THREE.BufferGeometry | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#2fd8ff', size: 9 };
  private live = false;
  private setStart = 0;
  private drops = 0;
  private lean = 0;
  private readyAt = 0;
  private hzAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunsetDanceCrew = this;
    this.group.name = 'sunset-dance-crew';
    this.group.add(this.liveGroup);
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ - 3.5, rotY: -Math.PI / 2, text: 'DANCE', color: TURQ });
    this.buildFront();
    this.buildLamp();
    props.add(this.liveGroup, 'stall', { x: CX + 4, z: CZ + 3.5, rotY: -Math.PI / 2, text: 'DANCE CREW', color: CORAL });
    props.add(this.liveGroup, 'floodlight', { x: CX + 3.5, z: CZ - 3, color: TURQ });
    props.add(this.liveGroup, 'lamp', { x: CX + 2, z: CZ - 3.5, color: 0xffd27a });
    props.add(this.liveGroup, 'cones', { x: CX - 3.2, z: CZ, rotY: Math.PI / 2, color: CORAL });
    this.folk = crowd('beach', 8, { owner: this.liveGroup, act: 'cheer', still: () => true });
    for (let i = 0; i < 8; i++) this.folk.setVisible(i, false);
    this.liveGroup.visible = false;
    game.gfx.scene.add(this.group);
    this.spawnCar();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffc98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
  }

  private spawnCar() {
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      if (!kind) return;
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 5.5, 0.9, CZ), 0, CORAL);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number) => {
      const t = g.toNonIndexed(); t.translate(x, y, z); parts.push(tint(t, hex));
    };
    add(new THREE.BoxGeometry(5.4, 0.18, 6.2), CX + 1, 0.09, CZ, 0x8a4a3d);
    add(new THREE.BoxGeometry(5.2, 0.1, 6.0), CX + 1, 0.22, CZ, CORAL);
    add(new THREE.BoxGeometry(5.4, 0.12, 0.28), CX + 1, 0.22, CZ - 3.1, TURQ);
    add(new THREE.BoxGeometry(5.4, 0.12, 0.28), CX + 1, 0.22, CZ + 3.1, TURQ);
    add(new THREE.BoxGeometry(0.28, 0.12, 6.2), CX - 1.6, 0.22, CZ, TURQ);
    add(new THREE.BoxGeometry(1.1, 1.4, 0.8), CX - 2.4, 0.9, CZ - 1.3, 0x23262e);
    add(new THREE.BoxGeometry(1.1, 1.4, 0.8), CX - 2.4, 0.9, CZ + 1.3, 0x23262e);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.06), CX - 1.82, 0.9, CZ - 1.3, 0x3a4150);
    add(new THREE.BoxGeometry(0.9, 1.1, 0.06), CX - 1.82, 0.9, CZ + 1.3, 0x3a4150);
    add(new THREE.BoxGeometry(1.5, 0.16, 3.4), CX - 2.4, 0.12, CZ, 0x17191f);
    const wheel = (z: number) => {
      const c = new THREE.CylinderGeometry(0.24, 0.24, 0.14, 12);
      c.rotateZ(Math.PI / 2);
      const t = c.toNonIndexed(); t.translate(CX - 2.4, 0.24, z); parts.push(tint(t, 0x0d0f14));
    };
    wheel(-1.5); wheel(1.5);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    this.liveGroup.add(mesh);
  }

  private buildLamp() {
    this.lampGeo = new THREE.BoxGeometry(0.34, 0.34, 0.34);
    const lamp = new THREE.Mesh(this.lampGeo, this.lampMat);
    lamp.position.set(CX + 4.5, 3.1, CZ - 3);
    lamp.castShadow = false;
    this.liveGroup.add(lamp);
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  busy() { return this.live; }

  private tryStart() {
    if (this.live || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'sunset dance set')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    this.beginSet();
  }

  private beginSet() {
    this.live = true;
    this.setStart = this.game.time;
    this.drops = 0;
    this.lean = 0;
    this.readyAt = 0;
    this.liveGroup.visible = true;
    const zs = [-2.2, -1.1, 1.1, 2.2];
    for (let i = 0; i < 4; i++) {
      this.folk.setAt(i, CX + 0.8, 0, CZ + zs[i], -Math.PI / 2);
      this.folk.act(i, 'cheer'); this.folk.setVisible(i, true);
    }
    for (let i = 0; i < 4; i++) {
      this.folk.setAt(4 + i, CX + 3.2, 0, CZ + zs[i], -Math.PI / 2);
      this.folk.act(4 + i, 'dance'); this.folk.setVisible(4 + i, true);
    }
    this.ring.setColor(TURQ);
    this.game.hud.toast('SUNSET DANCE SET', 'Call a drop while the front row leans');
  }

  private endSet() {
    this.live = false;
    this.liveGroup.visible = false;
    for (let i = 0; i < 8; i++) { this.folk.tilt(i, null); this.folk.setVisible(i, false); }
    this.ring.setColor(TURQ);
    this.setHud('');
  }

  private callDrop() {
    if (!this.live || this.disposed || this.game.time < this.readyAt) return;
    if (this.lean > 0.6) {
      this.drops++;
      this.readyAt = this.game.time + 2;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunset dance crew clean drop' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.drops >= GOAL) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'sunset dance crew six clean drops' });
        this.game.hud.toast('SET BANKED', `6 clean drops - +${PAY.job} dollars`);
        this.endSet();
      } else {
        this.game.hud.toast('CLEAN DROP', `${this.drops}/${GOAL} drops - +${PAY.petty} dollars`);
      }
    } else {
      this.readyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('FLAT ROW', 'No lean - 10 seconds off the floor');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64 && !this.game.player.vehicle && !this.game.dead;
    if (!this.live) {
      this.setHud(nearPlayer ? `Start the set - ${PAY.petty} dollars` : '');
      if (nearPlayer) this.offerStart();
      return;
    }
    const elapsed = this.game.time - this.setStart;
    if (elapsed >= SET_S) { this.endSet(); return; }
    const phase = (elapsed % LEAN_PERIOD) / LEAN_PERIOD;
    const target = phase > LEAN_ON && phase < LEAN_OFF ? 1 : 0;
    this.lean += (target - this.lean) * Math.min(1, dt * 3.2);
    if (this.lean < 0.01 && target === 0) this.lean = 0;
    const leaning = this.lean > 0.6;
    _q.setFromAxisAngle(_z, this.lean * 0.5);
    for (let i = 0; i < 4; i++) this.folk.tilt(i, this.lean > 0.02 ? _q : null);
    if (this.lean > 0.02) { _q.setFromAxisAngle(_z, this.lean * 0.18); for (let i = 4; i < 8; i++) this.folk.tilt(i, _q); }
    else for (let i = 4; i < 8; i++) this.folk.tilt(i, null);
    for (let i = 4; i < 8; i++) this.folk.beat(i, (elapsed % 1.2) / 1.2);
    this.lampMat.emissiveIntensity = 0.4 + this.lean * 2.4;
    this.lampMat.emissive.copy(_c1).lerp(_c2, this.lean);
    this.ring.set(CX, 0.05, CZ, 3 + this.lean * 0.2);
    this.ring.setColor(leaning ? TURQ : CORAL);
    this.game.frameBlips.push(this.blip);
    this.hzAcc += dt;
    if (this.hzAcc >= 0.15) {
      this.hzAcc = 0;
      if (!nearPlayer) this.setHud('');
      else if (this.game.time < this.readyAt) this.setHud(`OFF THE FLOOR - ${Math.ceil(this.readyAt - this.game.time)}s left`);
      else this.setHud(leaning ? `LEANING - hold to drop! ${this.drops}/${GOAL}` : `Wait for the lean - ${this.drops}/${GOAL} drops`);
    }
    if (!nearPlayer || this.game.time < this.readyAt) return;
    (this.game as any).interact?.offer({
      id: 'sunset-dance-crew', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: 1,
      label: leaning ? `Call the drop - ${this.drops}/${GOAL}` : `Call a drop - ${this.drops}/${GOAL}`,
      act: () => this.callDrop(),
    });
  }

  private offerStart() {
    (this.game as any).interact?.offer({
      id: 'sunset-dance-crew', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: 1,
      label: `Start the set - ${PAY.petty} dollars`,
      act: () => this.tryStart(),
    });
  }

  debug() {
    return {
      active: this.live,
      visible: this.group.visible,
      drops: this.drops,
      lean: Math.round(this.lean * 100) / 100,
      setLeft: this.live ? Math.max(0, Math.round(SET_S - (this.game.time - this.setStart))) : 0,
      hasCar: !!this.car,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.folk.dispose();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).sunsetDanceCrew;
  }
}
