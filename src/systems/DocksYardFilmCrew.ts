// Rust Docks Yard Film Crew: the shadow is the frame. A crane shadow sweeps
// the yard; a take only counts while it crosses the actor. Roll on the shadow,
// never on the clap - a sunlit roll costs 10 seconds.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = -308, CZ = -388;
const NEAR = 300;
const AX0 = -313, AX1 = -303;          // actor walkway along x at z = CZ
const SH_A = -314.5, SH_B = -301.5;    // crane-shadow sweep along x
const SH_HALF = 1.6;                   // shadow half-width on the actor
const TRIPOD_X = -312, TRIPOD_Z = -392;
const RIG_X = -302, RIG_Z = -392;
const NEED = 6;

export class DocksYardFilmCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();   // at rest: FILM sign + one ring only
  private live = new THREE.Group();   // set, actor, shadow band, car dressing
  private disposed = false;
  private active = false;
  private left = 0;
  private takes = 0;
  private inShadow = false;
  private nextAuto = 0;
  private hzAcc = 0;
  private tickAcc = 0;
  private actor: CharacterModel | null = null;
  private ax = AX0;
  private adir = 1;
  private shX = SH_A;
  private shDir = 1;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private tallyMat = mats.unique({ color: 0x2a1a10, emissive: 0xff2222, emissiveIntensity: 0.25 });
  private shadowMat = mats.uniqueBasic({ color: 0x0a0f1a, transparent: true, opacity: 0.42, depthWrite: false });
  private shadow!: THREE.Mesh;
  private ring!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93d', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).docksYardFilmCrew = this;
    this.nextAuto = this.game.time + 360;
    this.group.name = 'docks-yard-film-crew';
    this.live.name = 'docks-yard-film-crew-live';
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.live);
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0xffc93d, owner: this.group });
    this.ring.setVisible(false);
    this.buildStatic();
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

  private buildStatic() {
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 4, rotY: Math.PI, text: 'FILM', color: 0xffc93d });
  }

  private buildLive() {
    props.add(this.live, 'lamp', { x: -310, z: CZ - 6, rotY: 0.4, color: 0xffd98a });
    props.add(this.live, 'floodlight', { x: -304, z: CZ - 6, rotY: -Math.PI / 2, color: 0xffc93d });

    // Camera tripod + crane-shadow rig in ONE merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      this.part(parts, new THREE.CylinderGeometry(0.06, 0.09, 1.7, 6), 0x1c1c22, TRIPOD_X + Math.sin(a) * 0.45, 0.8, TRIPOD_Z + Math.cos(a) * 0.45, 0.28 * Math.sin(a), 0, -0.28 * Math.cos(a));
    }
    this.part(parts, new THREE.BoxGeometry(0.34, 0.3, 0.34), 0x222226, TRIPOD_X, 1.85, TRIPOD_Z);
    this.part(parts, new THREE.BoxGeometry(0.34, 0.34, 0.5), 0xc8a030, TRIPOD_X, 1.85, TRIPOD_Z + 0.35);
    this.part(parts, new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0x8a5a30, TRIPOD_X, 1.55, TRIPOD_Z);
    this.part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.9), 0x7a7a74, TRIPOD_X, 0.2, TRIPOD_Z, 0, 0.7, 0);
    // Crane mast, jib and hook that throws the sweeping shadow.
    this.part(parts, new THREE.BoxGeometry(0.7, 7.2, 0.7), 0x6e6e72, RIG_X, 3.6, RIG_Z);
    this.part(parts, new THREE.BoxGeometry(0.7, 0.7, 0.7), 0xd86a28, RIG_X, 7.1, RIG_Z);
    this.part(parts, new THREE.BoxGeometry(9.5, 0.22, 0.22), 0x8a4a22, RIG_X - 3.4, 6.8, RIG_Z, 0, 0, 0.12);
    this.part(parts, new THREE.BoxGeometry(0.18, 0.18, 6.5), 0x8a4a22, RIG_X - 7.4, 6.5, RIG_Z - 1.6, 0.1, 0, 0.12);
    this.part(parts, new THREE.CylinderGeometry(0.06, 0.06, 2.2, 6), 0x333333, RIG_X - 7.4, 5.4, RIG_Z - 1.6);
    this.part(parts, new THREE.BoxGeometry(0.5, 0.5, 0.5), 0xb03030, RIG_X - 7.4, 4.2, RIG_Z - 1.6);
    this.part(parts, new THREE.BoxGeometry(1.1, 0.5, 1.1), 0x8a8a84, RIG_X, 0.25, RIG_Z, 0, 0.3, 0);
    this.part(parts, new THREE.BoxGeometry(1.4, 0.35, 1.4), 0x5a5e64, RIG_X, 0.18, RIG_Z + 2.6, 0, -0.2, 0);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    parts.forEach((g) => g.dispose());

    const shGeo = new THREE.BoxGeometry(3.2, 3.2, 6);
    this.myGeos.push(shGeo);
    this.shadow = new THREE.Mesh(shGeo, this.shadowMat);
    this.shadow.position.set(this.shX, 1.6, CZ);
    this.shadow.castShadow = false;
    this.shadow.renderOrder = 1;
    this.live.add(this.shadow);

    const tallyGeo = new THREE.SphereGeometry(0.22, 12, 9);
    this.myGeos.push(tallyGeo);
    const tally = new THREE.Mesh(tallyGeo, this.tallyMat);
    tally.position.set(TRIPOD_X, 2.15, TRIPOD_Z);
    tally.castShadow = false;
    this.live.add(tally);

    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.61));
    m.object.position.set(this.ax, 0, CZ);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.actor = m;
    this.live.add(m.object);
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(-300, 1.0, -382), Math.PI / 2, 0xffc93d);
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
    this.active = true;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.takes = 0;
    this.inShadow = false;
    this.nextAuto = this.game.time + 360;
    this.live.visible = true;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-yard-film-crew', text: 'Roll only while the crane shadow crosses the actor' });
    this.game.hud.toast('FILM CREW', 'Roll only while the shadow crosses the actor');
    this.setHud(`FILM CREW ${this.takes}/${NEED} - ${Math.ceil(this.left)}s`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.inShadow = false;
    this.live.visible = false;
    this.ring.setVisible(false);
    this.tallyMat.emissiveIntensity = 0.25;
    this.shadowMat.opacity = 0.42;
    this.setHud('');
    this.removeCar();
  }

  private roll() {
    if (!this.active) return;
    if (this.inShadow) {
      this.takes++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.game.hud.toast('CLEAN TAKE', `${this.takes}/${NEED} in shadow`);
      this.tallyMat.emissiveIntensity = 2.4;
      if (this.takes >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'docks yard film crew' });
        this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'docks-yard-film-crew' });
        this.stop();
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('SUNLIT ROLL', 'No shadow on the actor - 10 seconds gone');
      if (this.left <= 0) this.endShoot(false);
    }
  }

  private endShoot(banked: boolean) {
    if (!banked && this.takes >= 2) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial docks yard film crew' });
      this.game.hud.toast('PARTIAL BANK', `+${PAY.petty} dollars`);
    } else if (!banked) {
      this.game.hud.toast('SHOOT LOST', 'The shadow went home');
    }
    this.game.bus.emit('mission', { kind: banked ? 'pass' : 'fail', id: 'docks-yard-film-crew' });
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

    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (!this.active && this.game.time >= this.nextAuto) {
        const h = this.game.gfx.timeOfDay;
        if (h >= 16 && h < 22) this.start();
        else this.nextAuto = this.game.time + 60;
      }
    }
    if (!this.active) {
      this.tallyMat.emissiveIntensity = 0.25 + Math.sin(this.game.time * 2) * 0.1;
      return;
    }

    this.ax += this.adir * 1.3 * d;
    if (this.ax >= AX1) { this.ax = AX1; this.adir = -1; }
    else if (this.ax <= AX0) { this.ax = AX0; this.adir = 1; }
    this.shX += this.shDir * 2.1 * d;
    if (this.shX >= SH_B) { this.shX = SH_B; this.shDir = -1; }
    else if (this.shX <= SH_A) { this.shX = SH_A; this.shDir = 1; }
    this.shadow.position.set(this.shX, 1.6, CZ);
    if (this.actor) {
      this.actor.object.position.set(this.ax, 0, CZ);
      this.actor.object.rotation.y = this.adir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if (cam.distanceToSquared(this.actor.object.position) < 120 * 120) {
        this.actor.locomote(1.3);
        this.actor.update(dt);
      }
    }

    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.left -= 0.1;
      if (this.left <= 0) { this.endShoot(false); return; }
      const dxS = this.ax - this.shX;
      this.inShadow = dxS * dxS < SH_HALF * SH_HALF;
      this.ring.set(this.ax, 0.1, CZ, this.inShadow ? 2.5 : 1.6);
      this.ring.setColor(this.inShadow ? 0x7dff5a : 0xffc93d);
      this.ring.setVisible(true);
      this.tallyMat.emissiveIntensity = this.inShadow ? 2.2 : 0.7;
      this.shadowMat.opacity = this.inShadow ? 0.55 : 0.38;
      this.setHud(this.inShadow ? `SHADOW ON HIM - ROLL NOW ${this.takes}/${NEED} - ${Math.ceil(this.left)}s` : `FILM CREW ${this.takes}/${NEED} - ${Math.ceil(this.left)}s`);
    }

    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'docks-yard-film-crew-roll', x: CX, y: 1, z: CZ, r: 12, priority: 3,
        label: this.inShadow ? `Roll the take - ${this.takes}/${NEED}` : 'Roll (sunlit: costs 10s)',
        act: () => this.roll(),
      });
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, takes: this.takes, inShadow: this.inShadow, left: Math.max(0, Math.round(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.live.visible = false;
    this.removeCar();
    this.ring.remove();
    this.tallyMat.dispose();
    this.shadowMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.live);
    this.hud?.remove();
    delete (this.game as any).docksYardFilmCrew;
  }
}
