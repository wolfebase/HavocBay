// Country film shoot: the light shaft is the frame. The actor walks the
// clearing; only while he crosses the shaft does the camera frame him.
// Cut on the shaft, not on the call - a dark cut costs 10 seconds.
// clearing: 60
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 736, CZ = -1103, GY = 54.5;
const NEAR = 300;
const AX0 = 728, AX1 = 744;          // actor walkway along x at z = CZ
const SHAFT_A = { x: 734, z: -1101 }; // ground end of the shaft (XZ)
const SHAFT_B = { x: 741, z: -1107 }; // top / rig end of the shaft (XZ)
const SHAFT_HALF = 1.7;               // metres from the shaft line that counts as framed

export class CountryFilmShoot implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private disposed = false;
  private active = false;
  private left = 0;                    // seconds left in the shoot
  private takes = 0;                   // clean (framed) cuts
  private framed = false;              // last 10 Hz shaft check
  private nextAuto = 0;
  private hzAcc = 0;
  private tickAcc = 0;
  private actor: CharacterModel | null = null;
  private ax = AX0;                    // actor x on the walkway
  private adir = 1;
  private car: Vehicle | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private tallyMat = mats.unique({ color: 0x2a1a10, emissive: 0xff2222, emissiveIntensity: 0.25 });
  private shaftMat = mats.uniqueBasic({ color: 0xffd98a, transparent: true, opacity: 0.22, depthWrite: false });
  private ring!: ReturnType<typeof inst.add>;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9, job: true };

  constructor(private game: Game) {
    (game as any).countryFilmShoot = this;
    this.nextAuto = this.game.time + 360;
    this.group.name = 'country-film-shoot';
    this.live.name = 'country-film-shoot-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.1, z: CZ, scale: 2, color: 0xffd23f, owner: this.group });
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number): number {
    const h = this.game.city.heightAt(x, z);
    return Number.isFinite(h) ? h : GY;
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
    // At rest: only the FILM sign (2 m clear of the ring) - everything else is live-only.
    props.add(this.group, 'sign', { x: CX + 5, z: CZ + 4, rotY: 0.5, text: 'FILM', color: 0xd8a020 });
    // Live-only dressing on the clearing edges, clear of the walkway and any lane.
    props.add(this.live, 'floodlight', { x: 749, z: -1095, rotY: -0.6, color: 0xffd98a });
    props.add(this.live, 'lamp', { x: 724, z: -1111, rotY: 0.4, color: 0xffd98a });

    // One merged mesh: camera tripod (west) + shaft rig (east) - stone, rust and gold.
    const parts: THREE.BufferGeometry[] = [];
    const gy0 = this.gy(CX, CZ);
    // Tripod at 731, -1098: three legs, head, camera body.
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      this.part(parts, new THREE.CylinderGeometry(0.06, 0.09, 1.7, 6), 0x7a4a28, 731 + Math.sin(a) * 0.45, gy0 + 0.8, -1098 + Math.cos(a) * 0.45, 0.28 * Math.sin(a), 0, -0.28 * Math.cos(a));
    }
    this.part(parts, new THREE.BoxGeometry(0.5, 0.34, 0.34), 0x222226, 731, gy0 + 1.85, -1098);
    this.part(parts, new THREE.BoxGeometry(0.34, 0.3, 0.3), 0xc8a030, 731.35, gy0 + 1.85, -1098);
    this.part(parts, new THREE.CylinderGeometry(0.09, 0.09, 0.5, 8), 0x8a5a30, 731, gy0 + 1.55, -1098);
    // Shaft rig at 741, -1107: mast, crossarm and gold reflector head.
    this.part(parts, new THREE.CylinderGeometry(0.12, 0.16, 8.6, 8), 0x5a5a60, SHAFT_B.x, gy0 + 4.3, SHAFT_B.z);
    this.part(parts, new THREE.BoxGeometry(2.2, 0.18, 0.18), 0x7a4a28, SHAFT_B.x, gy0 + 8.4, SHAFT_B.z, 0, 0.6);
    this.part(parts, new THREE.BoxGeometry(0.9, 0.7, 0.5), 0xc8a030, SHAFT_B.x + 0.8, gy0 + 8.1, SHAFT_B.z - 0.5, 0.5, 0.6);
    this.part(parts, new THREE.BoxGeometry(1.2, 0.5, 0.4), 0x8a3a20, SHAFT_B.x - 0.8, gy0 + 8.1, SHAFT_B.z + 0.4, -0.3, 0.6);
    // Stone ballast at both feet.
    this.part(parts, new THREE.BoxGeometry(1.1, 0.5, 1.1), 0x8a8a84, SHAFT_B.x, gy0 + 0.25, SHAFT_B.z, 0, 0.3);
    this.part(parts, new THREE.BoxGeometry(0.9, 0.4, 0.9), 0x7a7a74, SHAFT_A.x, gy0 + 0.2, SHAFT_A.z, 0, 0.7);
    const geo = mergeGeometries(parts, false);
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    parts.forEach((g) => g.dispose());

    // The light shaft itself: one translucent gold beam, rig top to ground.
    const shaftGeo = new THREE.BoxGeometry(1.5, 10.2, 1.5);
    this.myGeos.push(shaftGeo);
    const shaft = new THREE.Mesh(shaftGeo, this.shaftMat);
    const midX = (SHAFT_A.x + SHAFT_B.x) / 2, midZ = (SHAFT_A.z + SHAFT_B.z) / 2;
    shaft.position.set(midX, gy0 + 4.4, midZ);
    shaft.rotation.z = -Math.atan2(SHAFT_B.x - SHAFT_A.x, 8.8);
    shaft.rotation.x = Math.atan2(SHAFT_B.z - SHAFT_A.z, 8.8);
    shaft.castShadow = false;
    this.live.add(shaft);

    // Tally lamp: one unique emissive material, on the tripod head.
    const tallyGeo = new THREE.SphereGeometry(0.22, 12, 9);
    this.myGeos.push(tallyGeo);
    const tally = new THREE.Mesh(tallyGeo, this.tallyMat);
    tally.position.set(730.7, gy0 + 2.15, -1098);
    tally.castShadow = false;
    this.live.add(tally);

    // The actor: one ped, walking the clearing.
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.37));
    m.object.position.set(this.ax, this.gy(this.ax, CZ), CZ);
    m.object.rotation.y = this.adir > 0 ? Math.PI / 2 : -Math.PI / 2;
    m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
    this.actor = m;
    this.live.add(m.object);
  }

  private spawnCar() {
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : Object.keys(VEHICLE_SPECS)[0];
    if (!kind) return;
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(722, this.gy(722, -1110) + 1.0, -1110), Math.PI / 2, 0xb8860b);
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
    this.live.visible = true;
    this.spawnCar();
    this.ax = AX0; this.adir = 1;
    this.left = 60 + Math.floor(Math.random() * 31);
    this.takes = 0;
    this.framed = false;
    this.nextAuto = this.game.time + 360;
    this.game.bus.emit('mission', { kind: 'start', id: 'country-film-shoot', text: 'Cut on the shaft' });
    this.game.hud.toast('FILM SHOOT', 'Cut only while the actor crosses the shaft');
    this.setHud(`FILM SHOOT ${this.takes}/6 - ${Math.ceil(this.left)}s`);
  }

  stop() {
    const was = this.active;
    this.active = false;
    this.framed = false;
    this.live.visible = false;
    this.removeCar();
    this.ring.set(CX, this.gy(CX, CZ) + 0.1, CZ, 2);
    this.ring.setColor(0xffd23f);
    this.ring.setVisible(true);
    this.tallyMat.emissiveIntensity = 0.25;
    this.shaftMat.opacity = 0.22;
    this.setHud('');
    if (!was) return;
  }

  private cut() {
    if (!this.active) return;
    if (this.framed) {
      this.takes++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      this.game.hud.toast('CLEAN TAKE', `${this.takes}/6`);
      this.tallyMat.emissiveIntensity = 2.4;
      if (this.takes >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'country film shoot' });
        this.game.hud.toast('SHOOT BANKED', `+${PAY.job} dollars`);
        this.game.bus.emit('mission', { kind: 'pass', id: 'country-film-shoot' });
        this.stop();
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('DARK CUT', 'No shaft on the actor - 10 seconds gone');
      if (this.left <= 0) this.endShoot(false);
    }
  }

  private endShoot(banked: boolean) {
    if (!banked && this.takes >= 2) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'partial film shoot' });
      this.game.hud.toast('PARTIAL BANK', `+${PAY.petty} dollars`);
    } else if (!banked) {
      this.game.hud.toast('SHOOT LOST', 'The light went down');
    }
    this.game.bus.emit('mission', { kind: banked ? 'pass' : 'fail', id: 'country-film-shoot' });
    this.stop();
  }

  private shaftCrosses(): boolean {
    // Distance from the actor (x, CZ) to the shaft segment in XZ.
    const ax = SHAFT_B.x - SHAFT_A.x, az = SHAFT_B.z - SHAFT_A.z;
    const len2 = ax * ax + az * az || 1;
    let t = ((this.ax - SHAFT_A.x) * ax + (CZ - SHAFT_A.z) * az) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = SHAFT_A.x + ax * t - this.ax, pz = SHAFT_A.z + az * t - CZ;
    return px * px + pz * pz < SHAFT_HALF * SHAFT_HALF;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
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
      // At rest: only the FILM sign and the anchor ring (plus a start offer).
      const p0 = this.game.player.position;
      if (!this.game.dead && (p0.x - CX) ** 2 + (p0.z - CZ) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'country-film-start', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 12, priority: 3,
          label: `Start a film shoot - ${PAY.job} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    // Actor walks the clearing only while a shoot is live. 1.6 m/s: a shaft crossing every ~10 s.
    this.ax += this.adir * 1.6 * d;
    if (this.ax >= AX1) { this.ax = AX1; this.adir = -1; }
    else if (this.ax <= AX0) { this.ax = AX0; this.adir = 1; }
    if (this.actor) {
      this.actor.object.position.set(this.ax, this.gy(this.ax, CZ), CZ);
      this.actor.object.rotation.y = this.adir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if (cam.distanceToSquared(this.actor.object.position) < 120 * 120) {
        this.actor.locomote(1.6);
        this.actor.update(dt);
      }
    }

    // 10 Hz only while live: timer, shaft check, ring and tally.
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.left -= 0.1;
      if (this.left <= 0) { this.endShoot(false); return; }
      this.framed = this.shaftCrosses();
      this.ring.set(this.ax, this.gy(this.ax, CZ) + 0.1, CZ, this.framed ? 2.6 : 1.6);
      this.ring.setColor(this.framed ? 0x7dff5a : 0xffd23f);
      this.ring.setVisible(true);
      this.tallyMat.emissiveIntensity = this.framed ? 2.2 : 0.7;
      this.shaftMat.opacity = this.framed ? 0.45 : 0.28;
      this.setHud(this.framed ? `SHAFT ON HIM - CUT NOW ${this.takes}/6 - ${Math.ceil(this.left)}s` : `FILM SHOOT ${this.takes}/6 - ${Math.ceil(this.left)}s`);
    }

    const p = this.game.player.position;
    if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 40 * 40) {
      (this.game as any).interact?.offer({
        id: 'country-film-cut', x: CX, y: this.gy(CX, CZ) + 1, z: CZ, r: 40, priority: 3,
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
    this.shaftMat.dispose();
    for (const g of this.myGeos) g.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).countryFilmShoot;
  }
}
