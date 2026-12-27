import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// The fun is: the pressure is the win - hold the burst gauge in the green band while it climbs and falls,
// so steady hands beat fast hands. Stucco pipe front on the pavement east of street x = 492, ground y 0.
const CX = 504.5, CZ = -12;
const NEAR = 300;
const FRONT_X = 509; // west face at 508.7, facing the show spot
const DURATION = 150, NEED = 6;
const GREEN_LO = 0.42, GREEN_HI = 0.66, RED_LO = 0.18, RED_HI = 0.84;
const SAND = 0xd9b98a, CORAL = 0xff6a5a, TURQ = 0x35c8ff, GREEN = 0x3cdc5a, STEEL = 0x7a8a94, DARK = 0x54626c;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class PalmEastMainBurst implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private ring!: ReturnType<typeof inst.add>;
  private flood!: ReturnType<typeof inst.add>;
  private frontGeo: THREE.BufferGeometry | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x223038, emissive: TURQ, emissiveIntensity: 0.8, roughness: 0.4 });
  private needle: THREE.Mesh | null = null;
  private needleMat = mats.uniqueBasic({ color: CORAL });
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff6a5a', size: 9, job: true };
  private disposed = false;
  private active = false;
  private remain = 0;
  private holds = 0;
  private paid = false;
  private pressure = 0.5;
  private holdCd = 0;
  private floodT = 0;

  constructor(private game: Game) {
    (game as any).palmEastMainBurst = this;
    this.group.name = 'palm-east-main-burst';
    this.live.name = 'palm-east-main-burst-live';
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    // At rest: only the BURST sign and one ring of 2.5 m (plus the front and parked car).
    props.add(this.group, 'neon', { x: FRONT_X - 0.6, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BURST', color: CORAL });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: CORAL, owner: this.group });
    this.buildFront();
    this.buildNeedle();
    this.spawnCar();
    // Live-only dressing: six PropKit props in all, all on the pavement east of the kerb.
    props.add(this.live, 'lamp', { x: 511, z: -17, color: SAND });
    props.add(this.live, 'floodlight', { x: 511.5, z: -7.5, rotY: -Math.PI / 2, color: TURQ });
    props.add(this.live, 'crates', { x: 508.5, z: -17.5, rotY: 0.3, color: SAND });
    props.add(this.live, 'barrier', { x: 503.2, z: -15.6, rotY: Math.PI / 2, color: CORAL });
    props.add(this.live, 'cones', { x: 503.2, z: -9.2, rotY: Math.PI / 2, color: CORAL });
    this.flood = inst.add('disc', { x: 503.5, y: 0.06, z: CZ, scale: 2.4, color: TURQ, owner: this.group });
    this.flood.setVisible(false);
    this.live.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    // Stucco pipe front: wall, coral trim, dark foot, coral panel behind the BURST neon.
    push(new THREE.BoxGeometry(0.6, 3.2, 10).translate(FRONT_X, 1.6, CZ), 0xe8dcc0);
    push(new THREE.BoxGeometry(0.7, 0.3, 10.2).translate(FRONT_X, 3.28, CZ), CORAL);
    push(new THREE.BoxGeometry(0.8, 0.4, 10.2).translate(FRONT_X, 0.2, CZ), DARK);
    push(new THREE.BoxGeometry(0.14, 1.1, 3.4).translate(FRONT_X - 0.32, 2.7, CZ), CORAL);
    // Broken main pipe along x, with flange rings, mouth pointing west.
    push(new THREE.CylinderGeometry(0.34, 0.34, 5.4, 10).rotateZ(Math.PI / 2).translate(FRONT_X + 1.4, 0.6, CZ - 3.4), STEEL);
    push(new THREE.CylinderGeometry(0.46, 0.46, 0.22, 10).rotateZ(Math.PI / 2).translate(FRONT_X - 1.2, 0.6, CZ - 3.4), DARK);
    push(new THREE.CylinderGeometry(0.46, 0.46, 0.22, 10).rotateZ(Math.PI / 2).translate(FRONT_X + 4, 0.6, CZ - 3.4), DARK);
    push(new THREE.CylinderGeometry(0.28, 0.32, 1.1, 10).rotateX(0.9).translate(FRONT_X - 1.4, 1.05, CZ - 3.4), CORAL);
    // Gauge: rim and cream face on the west face, green band and red extremes as tick boxes.
    const gx = FRONT_X - 0.36, gy = 1.85;
    push(new THREE.CylinderGeometry(0.58, 0.58, 0.2, 18).rotateZ(Math.PI / 2).translate(gx, gy, CZ), DARK);
    push(new THREE.CylinderGeometry(0.5, 0.5, 0.12, 18).rotateZ(Math.PI / 2).translate(gx - 0.05, gy, CZ), 0xf3e8cc);
    for (let i = 0; i < 7; i++) {
      const p = i / 6, a = -2.09 + p * 4.18;
      const r = 0.42, hex = p >= GREEN_LO && p <= GREEN_HI ? GREEN : (p < RED_LO || p > RED_HI) ? 0xff3020 : 0x8a8a8a;
      push(new THREE.BoxGeometry(0.06, 0.14, 0.05).translate(gx - 0.12, gy + Math.sin(a) * r, CZ + Math.cos(a) * r), hex);
    }
    // Valve rail: horizontal pipe along z with five wheel valves.
    push(new THREE.CylinderGeometry(0.12, 0.12, 8.4, 8).rotateX(Math.PI / 2).translate(FRONT_X - 0.3, 0.78, CZ), STEEL);
    for (let i = 0; i < 5; i++) {
      const z = CZ - 3.2 + i * 1.6;
      push(new THREE.CylinderGeometry(0.06, 0.06, 0.5, 6).rotateZ(Math.PI / 2).translate(FRONT_X - 0.45, 1.05, z), DARK);
      push(new THREE.TorusGeometry(0.22, 0.05, 6, 12).rotateY(Math.PI / 2).translate(FRONT_X - 0.72, 1.05, z), i % 2 ? TURQ : CORAL);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.frontGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.35, 0.35), this.lampMat);
    this.lampMesh.position.set(FRONT_X - 0.4, 2.9, CZ + 3.4);
    this.lampMesh.castShadow = false;
    this.group.add(this.lampMesh);
  }

  private buildNeedle() {
    const geo = new THREE.BoxGeometry(0.06, 0.85, 0.06).translate(0, 0.32, 0);
    this.needle = new THREE.Mesh(geo, this.needleMat);
    this.needle.position.set(FRONT_X - 0.44, 1.85, CZ);
    this.needle.castShadow = false;
    this.group.add(this.needle);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'palm east main burst')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the burst`); return; }
    this.active = true;
    this.remain = DURATION; this.holds = 0; this.paid = false; this.holdCd = 0; this.floodT = 0;
    this.live.visible = true;
    this.game.hud.toast('PRESSURE HOLD!', 'Tap only while the needle is in the green');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.end(); }
  cancel() { this.end(); }
  abort() { this.end(); }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(502.8, 0.9, -24), 0, TURQ);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (!this.car || this.car.destroyed) { this.car = null; return; }
    if (this.game.player.vehicle === this.car) return;
    try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    this.car = null;
  }

  private end() {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false;
    this.flood.setVisible(false);
    this.setHud('');
  }

  private hold() {
    if (!this.active || this.holdCd > 0) return;
    this.holdCd = 1.1;
    if (this.pressure >= GREEN_LO && this.pressure <= GREEN_HI) {
      this.holds++;
      this.game.hud.toast(`CLEAN HOLD ${this.holds}/${NEED}`, 'Steady hands - keep it in the green');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.holds >= NEED && !this.paid) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm east pressure hold' });
        this.game.hud.toast('PRESSURE HELD!', `+${PAY.job} dollars`);
        this.end();
      }
    } else if (this.pressure < RED_LO || this.pressure > RED_HI) {
      this.remain = Math.max(0, this.remain - 10);
      this.floodT = 3;
      this.flood.setVisible(true);
      this.game.hud.toast('RED BAND!', 'Flooded the kerb - 10 seconds gone');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.remain <= 0) this.end();
    } else {
      this.game.hud.toast('NOT GREEN YET', 'Wait for the needle in the green band');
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
    // The needle climbs and falls on its own; the front lamp pulses faster while a hold runs.
    const t = this.game.time;
    this.pressure = Math.max(0, Math.min(1, 0.5 + 0.38 * Math.sin(t * 1.15) + 0.12 * Math.sin(t * 2.9 + 1.3)));
    if (this.needle) this.needle.rotation.x = -2.09 + this.pressure * 4.18;
    this.lampMat.emissiveIntensity = this.active ? 1.4 + Math.sin(t * 10) * 0.9 : 0.7 + Math.sin(t * 2) * 0.3;
    if (this.holdCd > 0) this.holdCd -= d;
    if (this.floodT > 0) { this.floodT -= d; if (this.floodT <= 0) this.flood.setVisible(false); }
    const p = this.game.player.position;
    const pNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
    if (!this.active) {
      this.setHud('');
      if (!this.game.dead && !this.game.player.vehicle && pNear && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'palm-east-main-start', x: CX, y: 1, z: CZ, r: 8, priority: 4,
          label: `Hold the pressure - ${PAY.petty} dollars - 150 seconds`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.remain -= d;
    if (this.remain <= 0) { this.end(); return; }
    if (pNear) this.game.frameBlips.push(this.blip);
    const band = this.pressure >= GREEN_LO && this.pressure <= GREEN_HI ? 'GREEN' : (this.pressure < RED_LO || this.pressure > RED_HI) ? 'RED' : 'WAIT';
    this.setHud(pNear ? `PRESSURE ${this.holds}/${NEED} - ${Math.ceil(this.remain)}s - ${band}` : '');
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'palm-east-main-hold', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: `Hold pressure ${this.holds + 1}/${NEED} - ${band === 'GREEN' ? 'in the green' : band === 'RED' ? 'RED - wait!' : 'wait for green'}`,
        act: () => this.hold(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, holds: this.holds, remain: Math.max(0, Math.ceil(this.remain)), pressure: Math.round(this.pressure * 100) / 100 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.frontGeo?.dispose();
    this.lampMesh?.geometry.dispose();
    this.needle?.geometry.dispose();
    this.lampMat.dispose();
    this.needleMat.dispose();
    this.ring?.remove();
    this.flood?.remove();
    this.hud?.remove();
    delete (this.game as any).palmEastMainBurst;
  }
}
