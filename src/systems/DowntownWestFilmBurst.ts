// Downtown west film burst: the wash is the frame. A gold light wash
// sweeps the pavement south of street z = 0; only while it crosses the
// actor does the take burst. Cut on the wash, never on the clap - a dark
// cut costs 10 seconds. 6 clean cuts bank PAY.job, 2 bank PAY.petty.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 276, CZ = 12;
const NEAR = 300;
const AX0 = 270, AX1 = 282;           // actor walkway along x at z = CZ + 0.5
const WALK_Z = CZ + 0.5;
const WASH_A = 269.5, WASH_B = 282.5; // wash sweep along x, pavement only
const WASH_HALF = 1.8;                // metres from the wash centre that counts as framed
const TRIPOD_X = 270, TRIPOD_Z = 11;  // camera tripod, west end of the set
const RIG_X = 282, RIG_Z = 11;        // wash rig, east end (z >= 9: lanes stay free)

export class DowntownWestFilmBurst implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private left = 0;
  private takes = 0;
  private framed = false;
  private nextAuto = 0;
  private hzAcc = 0;
  private tickAcc = 0;
  private cooldown = 0;
  private actor: CharacterModel | null = null;
  private ax = AX0;
  private adir = 1;
  private washX = WASH_A;
  private washDir = 1;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private tallyMat = mats.unique({ color: 0x2a1a10, emissive: 0xff2222, emissiveIntensity: 0.25 });
  private washMat = mats.uniqueBasic({ color: 0xffc93d, transparent: true, opacity: 0.28, depthWrite: false });
  private wash!: THREE.Mesh;
  private ring!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93d', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).downtownWestFilmBurst = this;
    this.nextAuto = this.game.time + 360;
    this.group.name = 'downtown-west-film-burst';
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: 0.1, z: CZ, scale: 3, color: 0xffc93d, owner: this.group });
    this.ring.setVisible(false);
    this.build();
    this.spawnCar();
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

  private build() {
    // Dressing on the pavement only (z >= 9.5); the driving lanes stay free.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 9.5, rotY: Math.PI, text: 'FILM', color: 0xffc93d });
    props.add(this.group, 'lamp', { x: 270, z: 17, rotY: 0.4, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: 282, z: 17, rotY: -Math.PI / 2, color: 0xffc93d });

    // One merged mesh: camera tripod (west) + wash rig (east).
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      this.part(parts, new THREE.CylinderGeometry(0.06, 0.09, 1.7, 6), 0x1c1c22, TRIPOD_X + Math.sin(a) * 0.45, 0.8, TRIPOD_Z + Math.cos(a) * 0.45, 0.28 * Math.sin(a), 0, -0.28 * Math.cos(a));
    }
    this.part(parts, new THREE.BoxGeometry(0.34, 0.3, 0.34), 0x222226, TRIPOD_X, 1.85, TRIPOD_Z);
    this.part(parts, new THREE.BoxGeometry(0.34, 0.34, 0.5), 0xc8a030, TRIPOD_X, 1.85, TRIPOD_Z + 0.35);
    this.part(parts, new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0x8a5a30, TRIPOD_X, 1.55, TRIPOD_Z);
    // Wash rig: mast, crossarm and a gold reflector head aimed at the walkway.
    this.part(parts, new THREE.CylinderGeometry(0.12, 0.16, 5.2, 8), 0x5a5a60, RIG_X, 2.6, RIG_Z);
    this.part(parts, new THREE.BoxGeometry(2.4, 0.18, 0.18), 0x7a4a28, RIG_X, 5.1, RIG_Z);
    this.part(parts, new THREE.BoxGeometry(1.4, 0.7, 0.5), 0xffc93d, RIG_X - 0.6, 4.9, RIG_Z, 0, 0, 0.5);
    this.part(parts, new THREE.BoxGeometry(1.1, 0.5, 1.1), 0x8a8a84, RIG_X, 0.25, RIG_Z, 0, 0.3, 0);
    this.part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.9), 0x7a7a74, TRIPOD_X, 0.2, TRIPOD_Z, 0, 0.7, 0);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    parts.forEach((g) => g.dispose());

    // The gold wash: one translucent column sweeping the walkway.
    const washGeo = new THREE.BoxGeometry(2.4, 3.2, 2.0);
    this.myGeos.push(washGeo);
    this.wash = new THREE.Mesh(washGeo, this.washMat);
    this.wash.position.set(this.washX, 1.6, WALK_Z);
    this.wash.castShadow = false;
    this.group.add(this.wash);

    // Tally lamp: one unique emissive material, on the tripod head.
    const tallyGeo = new THREE.SphereGeometry(0.22, 12, 9);
    this.myGeos.push(tallyGeo);
    const tally = new THREE.Mesh(tallyGeo, this.tallyMat);
    tally.position.set(TRIPOD_X, 2.15, TRIPOD_Z);
    tally.castShadow = false;
    this.group.add(tally);

    // The actor: one ped, walking the pavement.
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.61));
    m.object.position.set(this.ax, 0, WALK_Z);
    m.object.rotation.y = this.adir > 0 ? Math.PI / 2 : -Math.PI / 2;
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.actor = m;
    this.group.add(m.object);
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      // Kerb bay 6.5 m south of street centre z = 0, parked along x.
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 1.0, 6.5), Math.PI / 2, 0xffc93d);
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
    this.framed = false;
    this.cooldown = 0;
    this.nextAuto = this.game.time + 360;
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-west-film-burst', text: 'Cut on the gold wash' });
    this.game.hud.toast('FILM BURST', 'Cut only while the wash crosses the actor');
    this.setHud(`FILM BURST ${this.takes}/6 - ${Math.ceil(this.left)}s`);
  }

  stop() {
    if (!this.active) { this.ring.setVisible(false); return; }
    this.active = false;
    this.framed = false;
    this.cooldown = 0;
    this.ring.setVisible(false);
    this.tallyMat.emissiveIntensity = 0.25;
    this.washMat.opacity = 0.28;
    this.setHud('');
  }

  private cut() {
    if (!this.active || this.cooldown > 0) return;
    this.cooldown = 2; // one cut per wash crossing, not a burst of taps
    if (this.framed) {
      this.takes++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.game.hud.toast('CLEAN TAKE', `${this.takes}/6`);
      this.tallyMat.emissiveIntensity = 2.4;
      if (this.takes >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'downtown west film burst' });
        this.game.hud.toast('BURST BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-west-film-burst' });
        this.stop();
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('DARK CUT', 'No wash on the actor - 10 seconds gone');
      if (this.left <= 0) this.endBurst();
    }
  }

  private endBurst() {
    if (this.takes >= 2) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial downtown west film burst' });
      this.game.hud.toast('PARTIAL BANK', `+${PAY.petty} dollars`);
    } else {
      this.game.hud.toast('BURST LOST', 'The wash went dark');
    }
    this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-west-film-burst' });
    this.stop();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);

    // Actor and wash move whether or not a burst is live, so the Show
    // spot always has life in it. Wash 1.8 m/s, actor 1.4 m/s.
    this.ax += this.adir * 1.4 * d;
    if (this.ax >= AX1) { this.ax = AX1; this.adir = -1; }
    else if (this.ax <= AX0) { this.ax = AX0; this.adir = 1; }
    this.washX += this.washDir * 1.8 * d;
    if (this.washX >= WASH_B) { this.washX = WASH_B; this.washDir = -1; }
    else if (this.washX <= WASH_A) { this.washX = WASH_A; this.washDir = 1; }
    this.wash.position.set(this.washX, 1.6, WALK_Z);
    if (this.actor) {
      this.actor.object.position.set(this.ax, 0, WALK_Z);
      this.actor.object.rotation.y = this.adir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if (cam.distanceToSquared(this.actor.object.position) < 120 * 120) {
        this.actor.locomote(1.4);
        this.actor.update(dt);
      }
    }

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

    // 10 Hz only while live: timer, wash check, ring and tally.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.left -= 0.1;
      if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - 0.1);
      if (this.left <= 0) { this.endBurst(); return; }
      const dxW = this.ax - this.washX;
      this.framed = dxW * dxW < WASH_HALF * WASH_HALF;
      this.ring.set(this.ax, 0.1, WALK_Z, this.framed ? 2.5 : 1.6);
      this.ring.setColor(this.framed ? 0x7dff5a : 0xffc93d);
      this.ring.setVisible(true);
      this.tallyMat.emissiveIntensity = this.framed ? 2.2 : 0.7;
      this.washMat.opacity = this.framed ? 0.5 : 0.3;
      this.setHud(this.framed ? `WASH ON HIM - CUT NOW ${this.takes}/6 - ${Math.ceil(this.left)}s` : `FILM BURST ${this.takes}/6 - ${Math.ceil(this.left)}s`);
    }

    const p = this.game.player.position;
    if (!this.game.dead && this.cooldown <= 0 && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 40 * 40) {
      (this.game as any).interact?.offer({
        id: 'downtown-west-film-burst-cut', x: CX, y: 1, z: CZ, r: 40, priority: 3,
        label: this.framed ? `Cut the take - ${this.takes}/6` : 'Cut (dark: costs 10s)',
        act: () => this.cut(),
      });
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, takes: this.takes, framed: this.framed, left: Math.max(0, Math.round(this.left)) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.removeCar();
    this.ring.remove();
    this.tallyMat.dispose();
    this.washMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).downtownWestFilmBurst;
  }
}
