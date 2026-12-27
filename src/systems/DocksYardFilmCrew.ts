// Rust Docks Yard Film Crew: the track is the take. A dolly camera runs the
// rail across the yard and the frame moves with it - a take only holds while
// you stay in the frame. Step out and a hold costs 10 seconds.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -308, CZ = -388;
const NEAR = 300;
const FRONT_Z = -395;              // rust film front, faces south (+z) to the Show spot
const RAIL_Z = CZ + 2.5;           // dolly rail, east-west
const TRACK_A = -315, TRACK_B = -301;
const FRAME_HALF = 4.5;            // player must stay within camX +- FRAME_HALF
const FRAME_Z = 4;                 // and within CZ +- FRAME_Z
const CAM_SPEED = 1.4;             // dolly m/s: a jog keeps up easily
const NEED = 6;
const SHOOT_LEN = 150;

export class DocksYardFilmCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();   // at rest: FILM neon + one ring only
  private live = new THREE.Group();   // front, rail, dolly, crew, props, hero car dressing
  private disposed = false;
  private active = false;
  private left = 0;
  private takes = 0;
  private cooldown = 0;
  private camX = TRACK_A;
  private camDir = 1;
  private inFrame = false;
  private tickAcc = 0;
  private car: Vehicle | null = null;
  private director: CharacterModel | null = null;
  private dolly = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private lampMat = mats.unique({ color: 0x2a1a10, emissive: 0xffb830, emissiveIntensity: 1.2, roughness: 0.4 });
  private ring!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93d', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).docksYardFilmCrew = this;
    this.group.name = 'docks-yard-film-crew';
    this.live.name = 'docks-yard-film-crew-live';
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.live);
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 2.5, color: 0xffc93d, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: FRONT_Z + 0.5, text: 'FILM', color: 0xffc93d });
    this.buildLive();
    this.live.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private part(list: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    geo = geo.toNonIndexed();
    geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz);
    geo.translate(x, y, z);
    const n = geo.attributes.position.count;
    const cols = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    list.push(geo);
  }

  private merged(list: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildLive() {
    // Rust film front: one strong backdrop, teal trim, sodium lamp on the front.
    const front: THREE.BufferGeometry[] = [];
    this.part(front, new THREE.BoxGeometry(16, 5, 0.6), 0x8a4630, CX, 2.5, FRONT_Z);
    this.part(front, new THREE.BoxGeometry(16.6, 0.5, 0.9), 0x2fd8c8, CX, 4.9, FRONT_Z);
    this.part(front, new THREE.BoxGeometry(16.6, 0.4, 0.9), 0x2a2a30, CX, 0.2, FRONT_Z);
    this.part(front, new THREE.BoxGeometry(16, 0.35, 1.1), 0x5a3a28, CX, 5.2, FRONT_Z);
    for (let i = 0; i < 5; i++) {
      const x = CX - 6 + i * 3;
      this.part(front, new THREE.BoxGeometry(2.2, 2.6, 0.12), i % 2 ? 0xa05034 : 0x7a3c26, x, 2.9, FRONT_Z + 0.36);
      this.part(front, new THREE.BoxGeometry(0.12, 2.6, 0.12), 0x3a2a22, x + 1.1, 2.9, FRONT_Z + 0.36);
    }
    this.part(front, new THREE.BoxGeometry(2.4, 3.4, 0.16), 0x1c2a30, CX, 1.7, FRONT_Z + 0.36);
    this.part(front, new THREE.BoxGeometry(2.8, 0.3, 0.2), 0x2fd8c8, CX, 3.6, FRONT_Z + 0.4);
    for (const sx of [-1, 1]) {
      this.part(front, new THREE.BoxGeometry(0.9, 5.4, 0.9), 0x6e6e72, CX + sx * 8.2, 2.7, FRONT_Z);
      this.part(front, new THREE.BoxGeometry(1.1, 0.5, 1.1), 0xd86a28, CX + sx * 8.2, 5.5, FRONT_Z);
    }
    this.merged(front, this.live);

    const lampGeo = new THREE.SphereGeometry(0.24, 12, 9);
    this.myGeos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX + 6.2, 4.6, FRONT_Z + 0.7);
    lamp.castShadow = false;
    this.live.add(lamp);

    // Track rail: two steel rails on sleepers, one merged mesh.
    const rail: THREE.BufferGeometry[] = [];
    for (const dz of [-0.45, 0.45]) this.part(rail, new THREE.BoxGeometry(TRACK_B - TRACK_A, 0.14, 0.12), 0x9aa0a8, (TRACK_A + TRACK_B) / 2, 0.12, RAIL_Z + dz);
    for (let x = TRACK_A; x <= TRACK_B + 0.01; x += 1.2) this.part(rail, new THREE.BoxGeometry(0.5, 0.09, 1.5), 0x4a3a2c, x, 0.05, RAIL_Z);
    this.part(rail, new THREE.BoxGeometry(0.5, 0.5, 1.6), 0xd86a28, TRACK_A - 0.4, 0.25, RAIL_Z);
    this.part(rail, new THREE.BoxGeometry(0.5, 0.5, 1.6), 0xd86a28, TRACK_B + 0.4, 0.25, RAIL_Z);
    this.part(rail, new THREE.BoxGeometry(TRACK_B - TRACK_A, 0.05, 0.1), 0x2fd8c8, (TRACK_A + TRACK_B) / 2, 0.2, RAIL_Z - 0.7);
    this.merged(rail, this.live);

    // Dolly cart on the rail: small merged rig, moved by position only.
    const dollyParts: THREE.BufferGeometry[] = [];
    this.part(dollyParts, new THREE.BoxGeometry(1.1, 0.35, 0.9), 0x222226, 0, 0.35, 0);
    this.part(dollyParts, new THREE.BoxGeometry(0.5, 0.5, 0.7), 0xc8a030, 0, 0.85, 0);
    this.part(dollyParts, new THREE.CylinderGeometry(0.12, 0.12, 0.5, 8), 0x111111, 0, 0.85, -0.55, Math.PI / 2);
    this.part(dollyParts, new THREE.BoxGeometry(0.9, 0.1, 0.7), 0x2fd8c8, 0, 0.55, 0);
    for (const sx of [-1, 1]) for (const dz of [-1, 1]) this.part(dollyParts, new THREE.CylinderGeometry(0.18, 0.18, 0.12, 10), 0x111111, sx * 0.45, 0.18, dz * 0.35, 0, 0, Math.PI / 2);
    this.merged(dollyParts, this.dolly);
    this.dolly.position.set(this.camX, 0, RAIL_Z);
    this.live.add(this.dolly);

    props.add(this.live, 'lamp', { x: -314, z: -392, rotY: 0.4, color: 0xffd98a });
    props.add(this.live, 'floodlight', { x: -302, z: -392, rotY: -Math.PI / 2, color: 0xffc93d });
    props.add(this.live, 'gantry', { x: -316, z: -393, rotY: 0, text: 'RUST DOCKS', color: 0x2fd8c8 });
    props.add(this.live, 'crates', { x: -314.5, z: -391, rotY: 0.3, color: 0x8a5a30 });
    props.add(this.live, 'cones', { x: -301, z: -385, rotY: Math.PI / 2, color: 0xd8622a });

    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.61));
    m.object.position.set(-314, 0, -393.5);
    m.object.rotation.y = 0;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.director = m;
    this.live.add(m.object);
  }

  private spawnCar() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      // Hero car on the street (z = -410), in a kerb bay only while a run is live.
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, -403.5), Math.PI / 2, 0x2fd8c8);
      if (this.car) this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
  }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'track take entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.active = true;
    this.left = SHOOT_LEN;
    this.takes = 0;
    this.cooldown = 0;
    this.camX = TRACK_A;
    this.camDir = 1;
    this.inFrame = false;
    this.live.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-yard-film-crew', text: 'Stay in the dolly frame and hold 6 takes' });
    this.game.hud.toast('TRACK TAKE', `Stay in frame - 6 takes - ${PAY.petty} dollars entry`);
    this.setHud(`TRACK ${this.takes}/${NEED} - ${Math.ceil(this.left)}s`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.setHud('');
    this.removeCar();
  }

  private completeTake() {
    if (!this.active || this.cooldown > 0) return;
    this.cooldown = 2.5;
    if (this.inFrame) {
      this.takes++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.game.hud.toast('TAKE HELD', `${this.takes}/${NEED} in frame`);
      if (this.takes >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'track take' });
        this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-yard-film-crew' });
        this.stop();
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('OUT OF FRAME', 'Hold cost 10 seconds');
      if (this.left <= 0) this.endShoot(false);
    }
  }

  private endShoot(_banked: boolean) {
    if (this.takes >= 2) { // entry refunded for a partial shoot
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'track take refund' });
      this.game.hud.toast('PARTIAL SHOOT', `${PAY.petty} dollars entry back`);
    } else {
      this.game.hud.toast('SHOOT LOST', 'The dolly went home');
    }
    this.game.bus.emit('mission', { kind: 'fail', id: 'docks-yard-film-crew' });
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.live.visible = near && this.active;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;

    this.lampMat.emissiveIntensity = this.active ? 1.6 + Math.sin(this.game.time * 6) * 1.1 : 1.0 + Math.sin(this.game.time * 2) * 0.3;

    if (!this.active) {
      if (!this.game.dead && !this.game.player.vehicle && distSq < 49) {
        this.setHud('Track Take - stay in the dolly frame');
        (this.game as any).interact?.offer({
          id: 'docks-yard-film-crew-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, hold: 1,
          label: `Start the Track Take - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
      } else this.setHud('');
      return;
    }

    this.camX += this.camDir * CAM_SPEED * d;
    if (this.camX >= TRACK_B) { this.camX = TRACK_B; this.camDir = -1; }
    else if (this.camX <= TRACK_A) { this.camX = TRACK_A; this.camDir = 1; }
    this.dolly.position.x = this.camX;
    this.cooldown = Math.max(0, this.cooldown - d);
    if (this.director && cam.distanceToSquared(this.director.object.position) < 120 * 120) this.director.update(dt);

    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.left -= 0.1;
      if (this.left <= 0) { this.endShoot(false); return; }
      const dxF = p.x - this.camX, dzF = p.z - CZ;
      this.inFrame = !this.game.player.vehicle && Math.abs(dxF) <= FRAME_HALF && Math.abs(dzF) <= FRAME_Z;
      this.ring.set(this.camX, 0.1, CZ, 3);
      this.ring.setColor(this.inFrame ? 0x7dff5a : 0xffc93d);
      this.setHud(this.inFrame ? `IN FRAME - hold ${this.takes}/${NEED} - ${Math.ceil(this.left)}s` : `OUT OF FRAME - follow the dolly ${this.takes}/${NEED} - ${Math.ceil(this.left)}s`);
    }

    if (!this.game.dead && !this.game.player.vehicle && distSq < 324) {
      (this.game as any).interact?.offer({
        id: 'docks-yard-film-crew-take', x: CX, y: 1, z: CZ, r: 18, priority: 3, hold: 1.2,
        label: this.inFrame ? `Hold the take - ${this.takes}/${NEED}` : 'Hold (out of frame: costs 10s)',
        act: () => this.completeTake(),
      });
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, takes: this.takes, inFrame: this.inFrame, left: Math.max(0, Math.round(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.live.visible = false;
    this.removeCar();
    this.ring.remove();
    this.lampMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.hud?.remove();
    delete (this.game as any).docksYardFilmCrew;
  }
}
