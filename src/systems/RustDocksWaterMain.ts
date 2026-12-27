import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

// The fun is: the turn is the jet - a jet only pays while the valve crew is still turning
// the wheel, so you fire on the turn and never on the stopped wheel. One valve + jet rail
// on a merged mesh, one teal water front, one crew member at the wheel. Pavement east of
// street x = -492, ground y 0.
const CX = -480, CZ = 300;
const NEAR = 300;
const BURST_LEN = 150;
const NEED = 6;
const TURN_LEN = 3.2; // seconds the wheel turns
const STOP_LEN = 1.4; // seconds the wheel rests
const TURN_RATE = 2.4; // rad/s of wheel while turning
const JET_LEN = 8.5;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);
const _dir = new THREE.Vector3();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class RustDocksWaterMain implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private splash: InstHandle | null = null;
  private jet!: THREE.Mesh;
  private jetMat = mats.uniqueBasic({ color: 0x6ec8ff, transparent: true, opacity: 0.75, depthWrite: false });
  private wheel: THREE.Mesh | null = null;
  private wheelGeo: THREE.BufferGeometry | null = null;
  private lampMat = mats.unique({ color: 0x12333a, emissive: 0x35e0ff, emissiveIntensity: 0.3, roughness: 0.4 });
  private lampMesh: THREE.Mesh | null = null;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.6 });
  private ped: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private dress: THREE.Object3D[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private elapsed = 0; // time inside the current burst
  private wheelTurn = 0; // accumulated wheel angle, only advances while turning
  private turning = false;
  private clean = 0;
  private shots = 0;

  constructor(private game: Game) {
    (game as any).rustDocksWaterMain = this;
    this.group.name = 'rust-docks-water-main';
    this.game.gfx.scene.add(this.group);

    // At rest: only the WATER sign and one ring of at most 3 m.
    props.add(this.group, 'neon', { x: -476, y: 4.2, z: 291, rotY: Math.PI / 2, text: 'WATER', color: 0x35c8ff });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x35c8ff, owner: this.group });
    // Burst dressing: shown only while a burst runs.
    this.dress.push(props.add(this.group, 'lamp', { x: -475.5, z: 288 }));
    this.dress.push(props.add(this.group, 'floodlight', { x: -482.5, z: 306, rotY: -Math.PI / 2, color: 0xffd98a }));
    this.dress.push(props.add(this.group, 'cones', { x: -477, z: 291, rotY: -Math.PI / 2, color: 0xff7a1a }));
    this.dress.push(props.add(this.group, 'crates', { x: -476, z: 306, rotY: 0.3, color: 0xb06a2a }));
    this.dress.push(props.add(this.group, 'barrier', { x: -478, z: 296, rotY: 0.2, color: 0xff5a2a }));
    for (const d of this.dress) d.visible = false;

    this.buildMain();
    this.buildWheel();
    this.buildLamp();

    this.jet = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.5, 1, 10, 1, true), this.jetMat);
    this.jet.visible = false;
    this.jet.castShadow = false;
    this.group.add(this.jet);
    this.splash = inst.add('disc', { x: CX + 4, y: 0.04, z: CZ, scale: 1.4, color: 0x35e0ff, owner: this.group });
    this.splash.setVisible(false);

    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('worker', false, () => 0.41));
    this.ped.object.position.set(CX + 2.2, 0, CZ + 1.6);
    this.ped.object.rotation.y = Math.PI * 0.8;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);

    this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-485.5, 0.9, CZ + 8), 0, 0x2a7a94);
    if (this.car) this.car.input.handbrake = true;

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fdcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildMain() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(2.6, 0.35, 2.6).translate(CX, 0.18, CZ), 0x6d7278);
    const along = new THREE.CylinderGeometry(0.32, 0.32, 3.4, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ); push(along, 0x7a8a94);
    const up = new THREE.CylinderGeometry(0.28, 0.28, 1.1, 10).translate(CX, 1.05, CZ); push(up, 0x8fa4ae);
    push(new THREE.CylinderGeometry(0.45, 0.45, 0.22, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ - 1.7), 0x54626c);
    push(new THREE.CylinderGeometry(0.42, 0.42, 0.22, 10).rotateX(Math.PI / 2).translate(CX, 0.55, CZ + 1.7), 0x54626c);
    const broken = new THREE.CylinderGeometry(0.26, 0.3, 1.3, 10).rotateZ(0.9).translate(CX - 0.7, 1.15, CZ + 0.3); push(broken, 0xa83a2e);
    // Jet rail: a beam running east from the riser to the nozzle, with a support leg.
    push(new THREE.BoxGeometry(2.6, 0.28, 0.28).translate(CX + 1.6, 1.45, CZ), 0x3f6a72);
    push(new THREE.BoxGeometry(0.22, 1.45, 0.22).translate(CX + 2.7, 0.72, CZ), 0x54626c);
    push(new THREE.CylinderGeometry(0.16, 0.2, 0.5, 10).rotateZ(-Math.PI / 2).translate(CX + 2.9, 1.45, CZ), 0x35e0ff);
    push(new THREE.BoxGeometry(0.5, 0.5, 0.5).translate(CX + 0.55, 1.0, CZ), 0x54626c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, this.mergedMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildWheel() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.TorusGeometry(0.42, 0.06, 8, 18), 0xc23a2a);
    push(new THREE.CylinderGeometry(0.06, 0.06, 0.84, 8).rotateZ(Math.PI / 2), 0xb03a28);
    push(new THREE.CylinderGeometry(0.06, 0.06, 0.84, 8).rotateX(Math.PI / 2), 0xb03a28);
    push(new THREE.CylinderGeometry(0.12, 0.12, 0.18, 10).rotateX(Math.PI / 2), 0x54626c);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.wheelGeo = geo;
    const holder = new THREE.Group();
    holder.position.set(CX + 0.55, 1.35, CZ);
    holder.rotation.y = Math.PI / 2;
    this.wheel = new THREE.Mesh(geo, this.mergedMat);
    this.wheel.castShadow = false;
    holder.add(this.wheel);
    this.group.add(holder);
  }

  private buildLamp() {
    const geo = new THREE.BoxGeometry(0.34, 0.34, 0.34);
    this.lampMesh = new THREE.Mesh(geo, this.lampMat);
    this.lampMesh.position.set(CX + 1.6, 1.78, CZ);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.remain = BURST_LEN;
    this.elapsed = 0;
    this.wheelTurn = 0;
    this.clean = 0;
    this.shots = 0;
    this.jet.visible = true;
    this.splash?.setVisible(true);
    for (const d of this.dress) d.visible = true;
    this.game.hud.toast('WATER MAIN BURST!', 'Fire only while the wheel turns');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.turning = false;
    this.jet.visible = false;
    this.splash?.setVisible(false);
    for (const d of this.dress) d.visible = false;
    this.lampMat.emissiveIntensity = 0.3;
    this.setHud('');
  }

  // One tap-fire. Pays only while the wheel is turning; a stopped-wheel shot costs 10 s.
  private fire() {
    if (!this.active) return;
    this.shots++;
    if (this.turning) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rust docks water main turn fire' });
      this.game.hud.toast(`CLEAN FIRE ${this.clean}/${NEED}`, `+${PAY.petty} dollars - wheel turning`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean rust docks turn fires' });
        this.game.hud.toast('BURST BANKED!', `All ${NEED} clean fires - +${PAY.job} dollars bonus`);
        this.end();
      }
    } else {
      this.remain = Math.max(0, this.remain - 10);
      this.game.hud.toast('STOPPED WHEEL!', 'No pay - 10 seconds gone');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end();
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.ped && dx * dx + dz * dz < 120 * 120) this.ped.update(d);
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-water-main-start', x: CX, y: 1, z: CZ, r: 4, priority: 5,
          label: `Start water main burst - ${NEED} clean fires`,
          act: () => this.start(),
        });
      }
      return;
    }

    this.elapsed += d;
    this.remain -= d;
    if (this.remain <= 0) { this.end(); return; }
    // Wheel cycle: turning, then stopped, forever until the burst ends.
    const phase = this.elapsed % (TURN_LEN + STOP_LEN);
    this.turning = phase < TURN_LEN;
    if (this.turning) this.wheelTurn += TURN_RATE * d;
    if (this.wheel) this.wheel.rotation.z = this.wheelTurn;
    // The jet follows the wheel: it arcs while turning and freezes on a stopped wheel.
    const jetAngle = Math.sin(this.wheelTurn * 0.6) * 0.85;
    const elev = 0.3;
    _dir.set(Math.cos(jetAngle) * Math.cos(elev), Math.sin(elev), Math.sin(jetAngle) * Math.cos(elev)).normalize();
    const len = JET_LEN + Math.sin(this.wheelTurn * 2.2) * 0.4;
    _q.setFromUnitVectors(_up, _dir);
    this.jet.position.set(CX + 2.9 + _dir.x * len * 0.5, 1.45 + _dir.y * len * 0.5, CZ + _dir.z * len * 0.5);
    this.jet.quaternion.copy(_q);
    this.jet.scale.set(1, len, 1);
    this.jetMat.opacity = this.turning ? 0.75 : 0.3;
    this.splash?.set(CX + 2.9 + _dir.x * len, 0.04, CZ + _dir.z * len, this.turning ? 1.5 : 0.8);
    this.lampMat.emissiveIntensity = this.turning ? 2.2 + Math.sin(this.elapsed * 10) * 0.7 : 0.3;

    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    this.setHud(pNear ? `${this.clean}/${NEED} clean - ${Math.ceil(this.remain)}s - wheel ${this.turning ? 'TURNING' : 'STOPPED'}` : '');
    if (!this.game.dead && !this.game.player.vehicle && pNear) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-water-main-fire', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.turning ? `Fire on the turn - +${PAY.petty} dollars` : 'Fire - wheel stopped: costs 10 s',
        act: () => this.fire(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, clean: this.clean, shots: this.shots, turning: this.turning, remain: Math.max(0, Math.ceil(this.remain)) };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.mergedGeo?.dispose();
    this.wheelGeo?.dispose();
    if (this.lampMesh) this.lampMesh.geometry.dispose();
    if (this.jet) this.jet.geometry.dispose();
    this.jetMat.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.splash?.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksWaterMain;
  }
}
