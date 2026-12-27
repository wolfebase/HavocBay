/**
 * S1382 - Wheelie Ramp Train. A stunt deck on rails at (-444, 224): 4 ramp
 * cars roll under the rider and every seam jolts the wheelie. The fun is not
 * reaching a finish line - it is throttling to stay on two wheels while the
 * train speeds up. A 3-minute run: each clean ramp pays PAY.petty, holding a
 * wheelie for 20 s banks PAY.gig, and a drop costs 10 s. Lean / wheelie /
 * settle are tap offers (phones) and A/D + W/S on a keyboard. The rider is
 * scripted on the deck (like WakeBalanceRide): starting exits any car or
 * bike, the deck moves hands-free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -444, CZ = 224, NEAR = 300;
const START_Z = 269, TRACK_LEN = 90, DECK_Y = 1.35;
const RUN_S = 180, RAMP_EVERY = 14, RAMPS = 6, GIG_S = 20;
const START_SPEED = 6, MAX_SPEED = 14;
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class WheelieRampTrain implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private cars: THREE.Group[] = [];
  private carZ: number[] = [];
  private carPrev: number[] = [];
  private rider = new THREE.Group();
  private riderBody!: THREE.Group;
  private signMat = mats.unique({ color: 0x1a1a22, emissive: 0xff7a1a, emissiveIntensity: 1.1, roughness: 0.6 });
  private geos: THREE.BufferGeometry[] = [];
  private rings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: START_Z, color: '#ff9a3c', size: 10 };
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private ringHandle: InstHandle | null = null;

  private active = false;
  private progress = 0;
  private trainSpeed = START_SPEED;
  private lean = 0; private leanV = 0;
  private pitch = 0; private pitchV = 0;
  private timeLeft = RUN_S;
  private wheelieT = 0;
  private clean = 0; private missed = 0; private drops = 0; private gigs = 0;
  private nextRamp = 0;
  private secAcc = 0;
  private grace = 0;
  private depotCar: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).wheelieRampTrain = this;
    this.group.name = 'wheelie-ramp-train';
    this.game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildCars();
    this.buildRider();
    this.ringHandle = inst.add('ring', { x: CX, y: 0.06, z: START_Z, scale: 3.2, color: 0xff9a3c, owner: this.group });
    for (let i = 0; i < RAMPS; i++) {
      this.rings.push(inst.add('ring', { x: CX, y: DECK_Y + 0.06, z: START_Z - RAMP_EVERY * (i + 1), scale: 2.6, color: 0xffd23f, owner: this.group }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'WIPED OUT'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'wheelieramp', name: 'WHEELIE TRAIN', glyph: 'W', bg: '#b35a12', rows: () => [
        { t: 'Wheelie Ramp Train', s: this.active ? `${Math.ceil(this.timeLeft)}s left - ${this.clean} clean ramps` : '11:00-20:00 at -444, 224 - bring a vehicle or bike', c: '#ff9a3c' },
        { t: 'Start a run', s: `20s wheelie pays ${PAY.gig} dollars, clean ramp ${PAY.petty} dollars`, act: () => this.start() },
      ] });
    }
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
    const g = tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex);
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Rails in pieces: within 9.5 m of street z 246 a rail lies flat (level crossing), raised elsewhere.
    const railMin = START_Z - TRACK_LEN / 2 - (TRACK_LEN + 12) / 2;
    const railMax = START_Z - TRACK_LEN / 2 + (TRACK_LEN + 12) / 2;
    const edges = [railMin, 246 - 9.5, 246 + 9.5, railMax];
    for (const rx of [CX - 2.1, CX + 2.1]) {
      for (let e = 0; e < edges.length - 1; e++) {
        const z0 = edges[e], z1 = edges[e + 1];
        if (z1 <= z0) continue;
        const flat = Math.abs((z0 + z1) / 2 - 246) <= 9.5;
        this.box(parts, 0.3, flat ? 0.07 : 0.25, z1 - z0, rx, flat ? 0.04 : 0.55, (z0 + z1) / 2, 0x8a8f96);
      }
    }
    this.box(parts, 5.2, 0.35, 2.2, CX, DECK_Y - 0.2, START_Z + 4, 0x5a4632);
    for (let i = 0; i < 7; i++) {
      const z = START_Z - 6 - i * 15;
      if (Math.abs(z - 246) <= 9.5) continue; // no posts / cross beams in the street crossing
      // deck beams + trestles, one merged vertex-coloured mesh
      this.box(parts, 0.5, DECK_Y - 0.2, 0.5, CX - 2.1, (DECK_Y - 0.2) / 2, z, 0x4a3a28);
      this.box(parts, 0.5, DECK_Y - 0.2, 0.5, CX + 2.1, (DECK_Y - 0.2) / 2, z, 0x4a3a28);
      this.box(parts, 5.4, 0.3, 0.4, CX, 0.55, z, 0x6b5a3e);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // sign board at the start (visible with no run started)
    const signGeo = new THREE.BoxGeometry(5.4, 1.7, 0.25); this.geos.push(signGeo);
    const sign = new THREE.Mesh(signGeo, this.signMat);
    sign.position.set(CX, 2.6, START_Z + 7);
    sign.castShadow = false;
    this.group.add(sign);
    const postGeo = new THREE.BoxGeometry(0.3, 2.2, 0.3); this.geos.push(postGeo);
    const post = new THREE.Mesh(postGeo, mats.std({ color: 0x333844, roughness: 0.7 }));
    post.position.set(CX, 1.1, START_Z + 7); post.castShadow = false;
    this.group.add(post);
    this.rider.visible = false;
  }

  private buildCars() {
    const colours = [0xd84a2a, 0x2a6fd8, 0xd8b32a, 0x2ad86a];
    for (let i = 0; i < 4; i++) {
      const parts: THREE.BufferGeometry[] = [];
      this.box(parts, 3.4, 0.35, 9, 0, 0.75, 0, colours[i]);            // flatbed
      this.box(parts, 3.2, 0.9, 1.1, 0, 1.25, -4.2, 0x22262e);          // cab block
      this.box(parts, 3.2, 0.5, 1.4, 0, 1.1, 3.6, 0xffd23f);           // ramp wedge base
      const wedge = tint(new THREE.CylinderGeometry(0.02, 1.6, 3.2, 4).toNonIndexed(), 0xff7a1a);
      wedge.rotateX(Math.PI / 4); wedge.rotateZ(Math.PI / 2); wedge.scale(1, 1, 0.55);
      wedge.translate(0, 1.15, 3.9);
      parts.push(wedge);
      for (const wz of [-3.4, 3.4]) for (const wx of [-1.6, 1.6]) {
        const w = tint(new THREE.CylinderGeometry(0.55, 0.55, 0.4, 10).toNonIndexed(), 0x15181c);
        w.rotateZ(Math.PI / 2); w.translate(wx, 0.55, wz);
        parts.push(w);
      }
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      mesh.castShadow = false;
      const car = new THREE.Group();
      car.add(mesh);
      car.position.set(CX, DECK_Y, START_Z + 6 - i * 24);
      this.group.add(car);
      this.cars.push(car);
      this.carZ.push(car.position.z);
      this.carPrev.push(car.position.z);
    }
  }

  private buildRider() {
    this.riderBody = new THREE.Group();
    const frameGeo = new THREE.BoxGeometry(0.35, 0.35, 2.2); this.geos.push(frameGeo);
    const frame = new THREE.Mesh(frameGeo, mats.std({ color: 0xd84a2a, roughness: 0.4, metalness: 0.4 }));
    frame.position.y = 0.55; frame.castShadow = false;
    this.riderBody.add(frame);
    const wheelGeo = new THREE.CylinderGeometry(0.42, 0.42, 0.18, 12); this.geos.push(wheelGeo);
    const wm = mats.std({ color: 0x14161a, roughness: 0.9 });
    for (const z of [1.05, -1.05]) {
      const w = new THREE.Mesh(wheelGeo, wm);
      w.rotation.z = Math.PI / 2; w.position.set(0, 0.42, z); w.castShadow = false;
      this.riderBody.add(w);
    }
    const riderGeo = new THREE.CapsuleGeometry(0.28, 0.7, 3, 8); this.geos.push(riderGeo);
    const rider = new THREE.Mesh(riderGeo, mats.std({ color: 0x2a6fd8, roughness: 0.7 }));
    rider.position.set(0, 1.15, -0.35); rider.castShadow = false;
    this.riderBody.add(rider);
    const headGeo = new THREE.SphereGeometry(0.22, 10, 8); this.geos.push(headGeo);
    const head = new THREE.Mesh(headGeo, mats.std({ color: 0xf2f0e6, roughness: 0.35 }));
    head.position.set(0, 1.75, -0.35); head.castShadow = false;
    this.riderBody.add(head);
    this.rider.add(this.riderBody);
    this.rider.rotation.y = Math.PI; // forward is -z
    this.group.add(this.rider);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 20; }

  private hasRide(): boolean {
    return !!(this.game.player.vehicle || (this.game as any).bikes?.active || (this.game as any).flying);
  }

  private spawnDepotCar() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      const v = (this.game as any).spawnVehicle?.(kind, _v.set(CX + 6, 0.9, START_Z + 6), Math.PI / 2, 0xff7a1a);
      if (v) { v.input.handbrake = true; this.depotCar = v; }
    } catch { /* scripted cars above are the fallback */ }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.inHours()) { this.game.hud.toast('WHEELIE TRAIN CLOSED', 'Open 11:00-20:00'); return; }
    if (!this.hasRide()) { this.game.hud.toast('NEED A RIDE', 'Get in a vehicle or on a bike first'); return; }
    // Exit the real ride: the deck takes over hands-free.
    try {
      const bikes: any = (this.game as any).bikes;
      if (bikes?.active && typeof bikes.dismount === 'function') bikes.dismount(false, 0);
    } catch { /* fall through */ }
    if (this.game.player.vehicle) { try { this.game.player.exit(); } catch { /* fall through */ } }
    this.spawnDepotCar();
    this.active = true;
    this.progress = 0; this.trainSpeed = START_SPEED;
    this.lean = 0; this.leanV = 0; this.pitch = 0.35; this.pitchV = 0;
    this.timeLeft = RUN_S; this.wheelieT = 0; this.clean = 0; this.missed = 0; this.drops = 0; this.gigs = 0;
    this.nextRamp = 0; this.secAcc = 0; this.grace = 2.5;
    this.rider.visible = true;
    const p = this.game.player;
    p.frozen = true; p.mesh.visible = false; p.velocity.set(0, 0, 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'wheelie-ramp-train', text: 'Stay on two wheels over 6 moving ramps' });
    this.game.hud.toast('WHEELIE TRAIN', `20 seconds on two wheels pays ${PAY.gig} dollars - W wheelie, S settle`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private end(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.rider.visible = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'wheelie-ramp-train' });
    this.game.hud.toast(win ? 'TRAIN CONQUERED' : 'TRAIN OVER', `${why} - ${this.clean} clean ramps, ${this.gigs} gigs`);
    const p = this.game.player;
    p.frozen = false; p.mesh.visible = true;
    p.teleport(_v.set(CX, 0.2, START_Z + 3));
    p.facing = Math.PI;
    this.setHud('');
    if (this.depotCar && !this.depotCar.destroyed && this.game.player.vehicle !== this.depotCar) {
      try { this.game.removeVehicle(this.depotCar); } catch { /* already gone */ }
    }
    this.depotCar = null;
  }

  private drop() {
    this.drops++;
    this.timeLeft = Math.max(5, this.timeLeft - 10);
    this.lean = 0; this.leanV = 0; this.pitch = 0.3; this.pitchV = 0;
    this.wheelieT = 0; this.grace = 2.5;
    this.game.hud.toast('DROPPED IT', '-10 seconds - back on two wheels');
    this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.5);
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play?.(path, { volume, position: _v.set(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private leanToward(dir: number) {
    if (!this.active || this.grace > 0) return;
    this.leanV += dir * 3.2;
    this.lean += dir * 0.14;
  }

  private nudgePitch(dir: number) {
    if (!this.active || this.grace > 0) return;
    this.pitchV += dir * 1.4;
  }

  private moveCars(d: number) {
    for (let i = 0; i < this.cars.length; i++) {
      this.carPrev[i] = this.carZ[i];
      const speed = this.trainSpeed * (0.78 + i * 0.07);
      let z = this.carZ[i] - speed * d;
      const lo = START_Z - TRACK_LEN - 4;
      if (z < lo) z += TRACK_LEN + 10;
      this.carZ[i] = z;
      this.cars[i].position.z = z;
      // Seam jolt: a car boundary sweeping past the rider kicks the balance.
      if (this.active && this.grace <= 0) {
        const rz = START_Z - this.progress;
        if ((this.carPrev[i] - rz) * (z - rz) < 0 || (this.carPrev[i] - 4.5 - rz) * (z - 4.5 - rz) < 0) {
          this.leanV += (Math.random() - 0.5) * 1.6;
          this.pitchV += (Math.random() - 0.5) * 0.9;
        }
      }
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud(''); return; }
    this.signMat.emissiveIntensity = 1 + Math.sin(this.game.time * 3) * 0.35;
    this.moveCars(d);

    const player = this.game.player;
    if (!this.active) {
      this.setHud('');
      const dStart = (player.position.x - CX) ** 2 + (player.position.z - START_Z) ** 2;
      if (dStart < 100 && !this.game.dead) {
        if (this.inHours()) {
          if (this.hasRide()) {
            (this.game as any).interact?.offer({ id: 'wheelie-train-start', x: CX, y: 1, z: START_Z, r: 8, priority: 6, vehicleOk: true, label: `Board the wheelie train - 20s pays ${PAY.gig} dollars`, act: () => this.start() });
          } else this.setHud('WHEELIE TRAIN - get in a vehicle or on a bike to board');
        } else this.setHud('Wheelie Ramp Train - open 11:00-20:00');
      }
      this.blip.x = CX; this.blip.z = START_Z;
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(this.clean >= RAMPS && this.gigs >= 1, 'Time up'); return; }
    this.trainSpeed = Math.min(MAX_SPEED, this.trainSpeed + d * 0.035);
    this.grace = Math.max(0, this.grace - d);
    this.progress += this.trainSpeed * d;
    if (this.progress >= TRACK_LEN) this.progress -= TRACK_LEN;

    // Throttle = pitch, A/D = lean. Touch GAS/BRAKE map to KeyW/KeyS.
    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis : null;
    const steer = axis ? axis('KeyA', 'KeyD') : 0;
    const throttle = axis ? axis('KeyS', 'KeyW') : 0;
    this.leanV += (steer * 3.6 + Math.sin(this.game.time * 1.6) * 0.55 * (this.trainSpeed / MAX_SPEED) - this.lean * 5 - this.leanV * 1.8) * d;
    this.lean += this.leanV * d;
    this.pitchV += (throttle * 2.4 - this.pitchV * 2.6) * d;
    this.pitch += this.pitchV * d;

    // Rider on the deck.
    const rz = START_Z - this.progress;
    const rx = CX + this.lean * 2.4;
    this.rider.position.set(rx, DECK_Y + 0.15, rz);
    this.riderBody.rotation.x = this.pitch * 0.85;
    this.riderBody.rotation.z = -this.lean * 0.45;
    player.teleport(_v.set(rx, DECK_Y + 0.3, rz));
    player.facing = Math.PI;

    // Ramps: crossing a ramp threshold in the wheelie zone banks petty.
    if (this.progress >= RAMP_EVERY * (this.nextRamp + 1)) {
      this.nextRamp++;
      if (this.nextRamp >= RAMPS) this.nextRamp = 0;
      if (this.pitch > 0.5 && this.pitch < 0.95 && Math.abs(this.lean) < 0.75) {
        this.clean++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean ramp' });
        this.game.hud.toast('CLEAN RAMP', `+${PAY.petty} dollars - ${this.clean} clean`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
      } else {
        this.missed++;
        this.leanV += (Math.random() - 0.5) * 1.1;
        this.game.hud.toast('RAMP MISSED', 'Wheelie over 0.5 and lean back under 0.75');
      }
      for (let i = 0; i < this.rings.length; i++) this.rings[i].setColor(i === this.nextRamp ? 0xffd23f : 0x777777);
    }
    if (this.pitch > 0.5 && this.pitch < 0.95 && Math.abs(this.lean) < 0.8) this.wheelieT += d;

    // Offers: hop-off window, else the correcting lean, else a pitch nudge.
    if (Math.floor(this.game.time % 3) < 1) {
      (this.game as any).interact?.offer({ id: 'wheelie-train-hop', x: rx, y: 1, z: rz, r: 6, priority: 9, vehicleOk: true, label: 'Hop off the train', act: () => this.end(false, 'Hopped off') });
    } else if (this.lean >= 0.15) {
      (this.game as any).interact?.offer({ id: 'wheelie-train-lean-left', x: rx, y: 1, z: rz, r: 6, priority: 8, vehicleOk: true, label: 'Lean left - hold two wheels', act: () => this.leanToward(-1) });
    } else if (this.lean <= -0.15) {
      (this.game as any).interact?.offer({ id: 'wheelie-train-lean-right', x: rx, y: 1, z: rz, r: 6, priority: 8, vehicleOk: true, label: 'Lean right - hold two wheels', act: () => this.leanToward(1) });
    } else if (this.pitch < 0.55) {
      (this.game as any).interact?.offer({ id: 'wheelie-train-up', x: rx, y: 1, z: rz, r: 6, priority: 8, vehicleOk: true, label: 'Wheelie up', act: () => this.nudgePitch(1) });
    } else if (this.pitch > 0.85) {
      (this.game as any).interact?.offer({ id: 'wheelie-train-settle', x: rx, y: 1, z: rz, r: 6, priority: 8, vehicleOk: true, label: 'Settle down', act: () => this.nudgePitch(-1) });
    }
    this.blip.x = rx; this.blip.z = rz;
    this.game.frameBlips.push(this.blip);

    // 1 Hz: balance verdict + gig bank.
    this.secAcc += d;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      if (this.grace <= 0 && (Math.abs(this.lean) >= 1 || this.pitch > 1.1)) { this.drop(); return; }
      if (Math.abs(this.lean) > 0.85) { this.lean *= 0.55; this.leanV *= 0.5; this.game.hud.toast('OFF THE LINE', 'Lean back'); }
      if (this.wheelieT >= GIG_S) {
        this.wheelieT = 0; this.gigs++;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wheelie train gig' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'wheelie-ramp-train' });
        this.game.hud.toast('WHEELIE GIG BANKED', `+${PAY.gig} dollars - hold it again for another`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      }
    }
    this.setHud(`WHEELIE TRAIN ${Math.ceil(this.timeLeft)}s  SPEED ${Math.round(this.trainSpeed * 3.6)} km/h  PITCH ${this.pitch.toFixed(2)}  LEAN ${this.lean >= 0 ? '>' : '<'} ${Math.abs(this.lean).toFixed(2)}  WHEELIE ${Math.floor(this.wheelieT)}s/${GIG_S}s  CLEAN ${this.clean}  GIGS ${this.gigs}`);
  }

  busy(): boolean { return this.active; }
  stop() { if (this.active) this.end(false, 'Train stopped'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  debug() {
    return { active: this.active, visible: this.group.visible, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), clean: this.clean, missed: this.missed, drops: this.drops, gigs: this.gigs, wheelieT: Number(this.wheelieT.toFixed(2)), lean: Number(this.lean.toFixed(3)), pitch: Number(this.pitch.toFixed(3)), speed: Number(this.trainSpeed.toFixed(2)), open: this.inHours(), cars: this.cars.length };
  }

  dispose() {
    this.disposed = true;
    if (this.active) {
      this.active = false;
      const p = this.game.player;
      p.frozen = false; p.mesh.visible = true;
      this.rider.visible = false;
    }
    if (this.depotCar && !this.depotCar.destroyed && this.game.player.vehicle !== this.depotCar) {
      try { this.game.removeVehicle(this.depotCar); } catch { /* already gone */ }
    }
    this.depotCar = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.signMat.dispose();
    for (const h of this.rings) h.remove();
    this.ringHandle?.remove();
    this.hud?.remove();
    delete (this.game as any).wheelieRampTrain;
  }
}
