/**
 * S3592 - Palm Flats Driving School. The flag is the gate: a cone bay only
 * counts while the brass-pole flag streams, so you slalom on the flag, not
 * the horn. One stucco front on the north side of the block east of street
 * x = 492, a lettered neon DRIVING sign, one parked school car, one
 * instructor. Pay PAY.petty at the desk for a 120 s Flag Slalom: hold 1 s
 * at each of 6 cone bays while the flag streams (+PAY.petty each); a hold
 * completed while the flag luffs costs 10 s. Six streaming bays pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 538, CZ = 86;          // item centre (street edge); the built front sits north of road z = 82
const FRONT_Z = 110;              // centre line of the stucco front / desk
const DESK = { x: 518, z: FRONT_Z };
const POLE = { x: 516, z: 96 };
const CAR_POS = { x: 505, z: FRONT_Z };
const NEAR = 300;
const LESSON_S = 120;
const STREAM_S = 3.2;             // flag streams for 3.2 s, then luffs, every 5 s
const CYCLE_S = 5;
const BAYS: { x: number; z: number }[] = [
  { x: 530, z: 98 }, { x: 542, z: 104 }, { x: 530, z: 110 },
  { x: 542, z: 116 }, { x: 530, z: 122 }, { x: 542, z: 128 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class DrivingSchool implements System {
  static anchor = { x: CX, z: FRONT_Z, r: 55 };
  static spot = [491, 2, 86, 538, 2, 86];
  private group = new THREE.Group();
  private frontGeo: THREE.BufferGeometry | null = null;
  private flagMat = mats.unique({ color: 0xff6a59, emissive: 0xff5533, emissiveIntensity: 1.2, side: THREE.DoubleSide, roughness: 0.8 });
  private flagGeo = new THREE.PlaneGeometry(3.2, 1.6, 8, 4);
  private flagBase: Float32Array;
  private flagMesh: THREE.Mesh;
  private restRing: InstHandle;
  private bayRings: InstHandle[] = [];
  private bayCones: InstHandle[] = [];
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private hud: HTMLDivElement;
  private lastHud = '';
  private active = false;
  private timeLeft = 0;
  private bayIdx = 0;
  private streaming = true;
  private lastStream = true;
  private disposed = false;

  constructor(private game: Game) {
    this.group.name = 'driving-school';
    this.game.gfx.scene.add(this.group);
    this.flagGeo.translate(1.6, 0, 0); // hoist edge at the pole
    this.flagBase = new Float32Array(this.flagGeo.getAttribute('position').array);
    this.flagMesh = new THREE.Mesh(this.flagGeo, this.flagMat);
    this.flagMesh.position.set(POLE.x, 7.2, POLE.z);
    this.flagMesh.castShadow = false;
    this.group.add(this.flagMesh);
    this.buildFront();
    props.add(this.group, 'neon', { x: 511.4, y: 3.9, z: FRONT_Z, rotY: -Math.PI / 2, text: 'DRIVING', color: 0x2ec4b6 });
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: -Math.PI / 2, text: 'LESSON', color: 0xff6a59 });
    props.add(this.group, 'stall', { x: 518, z: 96, rotY: -Math.PI / 2, text: 'CONES', color: 0xff6a59 });
    props.add(this.group, 'lamp', { x: 520, z: 124 });
    props.add(this.group, 'floodlight', { x: 548, z: 124, rotY: Math.PI });
    props.add(this.group, 'cones', { x: 522, z: 102, rotY: -Math.PI / 2 });
    this.restRing = inst.add('ring', { x: DESK.x, y: 0.05, z: DESK.z, scale: 2.5, color: 0x2ec4b6, owner: this.group });
    for (const b of BAYS) {
      this.bayRings.push(inst.add('ring', { x: b.x, y: 0.05, z: b.z, scale: 2.2, color: 0xffd23f, owner: this.group }));
      this.bayCones.push(inst.add('cone', { x: b.x, y: 0, z: b.z, sx: 0.34, sy: 0.75, sz: 0.34, color: 0xff6a00, owner: this.group }));
      this.bayRings[this.bayRings.length - 1].setVisible(false);
      this.bayCones[this.bayCones.length - 1].setVisible(false);
    }
    this.spawnCar();
    this.buildInstructor();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');
  }

  private spawnCar() {
    if (!('sedan' in VEHICLE_SPECS)) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CAR_POS.x, 0.9, CAR_POS.z), Math.PI / 2, 0xff6a59);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private buildInstructor() {
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(519, 0, FRONT_Z - 2);
      m.object.rotation.y = -Math.PI / 2; // face the street
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    const SAND = 0xdcc39a, STUCCO = 0xf2e6cf, CORAL = 0xff6a59, TEAL = 0x2ec4b6, ROOF = 0xb85c3a, BRASS = 0xd8a840;
    p.push(part(new THREE.BoxGeometry(46, 0.08, 40), CX, 0.02, FRONT_Z, 0, 0, 0, SAND)); // Palm Flats sand pad
    p.push(part(new THREE.BoxGeometry(0.5, 4.2, 32), 513, 2.1, FRONT_Z, 0, 0, 0, STUCCO)); // stucco front
    p.push(part(new THREE.BoxGeometry(3.6, 0.3, 34), 512, 4.35, FRONT_Z, 0, 0, 0, ROOF)); // roof slab
    p.push(part(new THREE.BoxGeometry(3.7, 0.22, 34.2), 512, 4.12, FRONT_Z, 0, 0, 0, TEAL)); // fascia trim
    p.push(part(new THREE.BoxGeometry(0.12, 0.25, 32), 512.78, 3.7, FRONT_Z, 0, 0, 0, TEAL)); // teal string course
    for (const z of [FRONT_Z - 14, FRONT_Z + 14]) { // coral cone-bay awnings
      p.push(part(new THREE.BoxGeometry(2.8, 0.12, 5), 511.6, 3.15, z, 0, 0, 0.35, CORAL));
      p.push(part(new THREE.BoxGeometry(0.12, 1.3, 3.4), 512.78, 2.3, z, 0, 0, 0, TEAL));
    }
    p.push(part(new THREE.BoxGeometry(2.8, 0.12, 5), 511.6, 3.15, FRONT_Z, 0, 0, 0.35, CORAL));
    p.push(part(new THREE.BoxGeometry(0.15, 2.3, 1.2), 512.78, 1.15, FRONT_Z, 0, 0, 0, 0x7a4a2a)); // door
    // brass flag pole + finial + foot
    p.push(part(new THREE.CylinderGeometry(0.09, 0.13, 8, 8), POLE.x, 4, POLE.z, 0, 0, 0, BRASS));
    p.push(part(new THREE.SphereGeometry(0.17, 10, 8), POLE.x, 8.15, POLE.z, 0, 0, 0, BRASS));
    p.push(part(new THREE.CylinderGeometry(0.35, 0.45, 0.3, 10), POLE.x, 0.15, POLE.z, 0, 0, 0, 0x6b5a3a));
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  busy() { return this.active; }

  private startLesson() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'flag slalom lesson')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for the lesson`);
      return;
    }
    this.active = true; this.timeLeft = LESSON_S; this.bayIdx = 0;
    for (let i = 0; i < BAYS.length; i++) {
      this.bayRings[i].setVisible(true); this.bayCones[i].setVisible(true);
      this.bayRings[i].setColor(0xffd23f); this.bayCones[i].setColor(0xff6a00);
    }
    this.refreshBays();
    this.game.bus.emit('mission', { kind: 'start', id: 'flag-slalom', text: 'Clear 6 cone bays while the flag streams' });
    this.game.hud.toast('FLAG SLALOM', `Hold at each bay while the flag streams - 6 bays pay ${PAY.job} dollars`);
    this.setHud(`FLAG SLALOM 0/6 - ${LESSON_S}s - ${this.streaming ? 'STREAMING' : 'LUFFED'}`);
  }

  private refreshBays() {
    for (let i = 0; i < BAYS.length; i++) {
      if (i < this.bayIdx) { this.bayRings[i].setColor(0x3cdc5a); this.bayCones[i].setColor(0x3cdc5a); }
      else if (i === this.bayIdx) { this.bayRings[i].setColor(this.streaming ? 0x2ec4b6 : 0xff6a59); this.bayCones[i].setColor(0xff6a00); }
      else { this.bayRings[i].setColor(0xffd23f); this.bayCones[i].setColor(0xff6a00); }
    }
  }

  private workBay() {
    if (!this.active) return;
    if (this.streaming) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'flag slalom bay' });
      this.game.hud.toast(`BAY ${this.bayIdx + 1}/6 CLEAR`, `+${PAY.petty} dollars - on the stream`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(BAYS[this.bayIdx].x, 1, BAYS[this.bayIdx].z) });
      this.bayIdx++;
      if (this.bayIdx >= BAYS.length) { this.finishLesson(); return; }
      this.refreshBays();
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('LUFFED!', '-10 s - wait for the stream');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(BAYS[this.bayIdx].x, 1, BAYS[this.bayIdx].z) });
      if (this.timeLeft <= 0) this.failLesson('The flag luffed you out of time');
    }
  }

  private finishLesson() {
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'flag slalom complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'flag-slalom' });
    this.game.hud.toast('LESSON BANKED', `All 6 bays on the stream - +${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DESK.x, 1, DESK.z) });
    this.endLesson();
  }

  private failLesson(reason: string) {
    this.game.bus.emit('mission', { kind: 'fail', id: 'flag-slalom' });
    this.game.hud.toast('LESSON FAILED', reason);
    this.endLesson();
  }

  private endLesson() {
    this.active = false; this.bayIdx = 0;
    for (let i = 0; i < BAYS.length; i++) { this.bayRings[i].setVisible(false); this.bayCones[i].setVisible(false); }
    this.setHud('');
  }

  private animateFlag(dt: number) {
    const phase = this.game.time % CYCLE_S;
    const streaming = phase < STREAM_S;
    if (streaming !== this.lastStream) {
      this.lastStream = streaming; this.streaming = streaming;
      this.flagMat.emissiveIntensity = streaming ? 1.2 : 0.35;
      if (this.active) this.refreshBays();
    }
    const luff = streaming ? Math.max(0, Math.min(1, (0.25 - phase) / 0.25)) : Math.max(0, Math.min(1, (phase - STREAM_S) / 0.3));
    const wind = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    const windK = wind ? Math.max(0.6, Math.min(1.4, Math.hypot(wind.x, wind.z) / 4)) : 1;
    const amp = (1 - luff) * 0.14 * windK;
    const t = this.game.time;
    const pos = this.flagGeo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const bx = this.flagBase[i * 3], by = this.flagBase[i * 3 + 1];
      const u = bx / 3.2;
      pos.setXYZ(i, bx * (1 - luff * 0.55), by - luff * 0.55 * u, Math.sin(bx * 2.2 + t * 8) * amp * u);
    }
    pos.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - FRONT_Z;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    if (dt > 0) this.animateFlag(dt);
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(dt);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    this.game.frameBlips.push({ x: DESK.x, z: DESK.z, color: '#2ec4b6', size: 1.3 });
    if (this.active) {
      this.timeLeft -= Math.min(dt, 0.1);
      if (this.timeLeft <= 0) { this.failLesson('Time ran out'); return; }
      const b = BAYS[this.bayIdx];
      if (onFoot) {
        (this.game as any).interact?.offer({
          id: 'driving-school-bay', x: b.x, y: 1, z: b.z, r: 3.2, priority: 5, hold: 1,
          label: this.streaming ? `Hold - clear bay ${this.bayIdx + 1}/6 on the stream, +${PAY.petty} dollars` : `Hold - bay ${this.bayIdx + 1}/6, flag luffed (-10 s)`,
          act: () => this.workBay(),
        });
      }
      this.setHud(`FLAG SLALOM ${this.bayIdx}/6 - ${Math.ceil(this.timeLeft)}s - ${this.streaming ? 'STREAMING' : 'LUFFED'}`);
      return;
    }
    if (onFoot && Math.hypot(p.x - DESK.x, p.z - DESK.z) < 4) {
      (this.game as any).interact?.offer({
        id: 'driving-school-lesson', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 4,
        label: `Flag Slalom - ${PAY.petty} dollars, 6 bays pay ${PAY.job} dollars`,
        act: () => this.startLesson(),
      });
      this.setHud(`FLAG SLALOM - ${PAY.petty} dollars entry, 6 bays pay ${PAY.job} dollars`);
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.endLesson();
    if (this.car && !this.car.destroyed) {
      if (this.game.player.vehicle === this.car) { try { this.game.player.exit(); } catch { /* already out */ } }
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
      this.car = null;
    }
    this.restRing.remove();
    for (const h of this.bayRings) h.remove();
    for (const h of this.bayCones) h.remove();
    this.bayRings.length = 0; this.bayCones.length = 0;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose(); this.frontGeo = null;
    this.flagGeo.dispose();
    this.flagMat.dispose();
  }
}
