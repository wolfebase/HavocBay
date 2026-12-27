import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 504.5, CZ = 100; // pavement east of street x = 492, Palm Flats
const ROAD_X = 492;
const NEAR = 300;
const RING_R = 2.5; // at rest: one ring of at most 3 m
const DURATION = 150;
const NEED_CLEAN = 6;
const BRAKE_START = 38; // m from the kerb gap: the quarry begins to brake
const CLEAN_DIST = 14; // player this close to the braking quarry: a clean cut
const CORAL = 0xff5a4a, TURQ = 0x2fe0d0, SAND = 0xe8d6a8, DARK = 0x2b2f36;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0) {
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  parts.push(tint(n, hex));
}

export class PalmStuccoChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group(); // rest: CHASE neon + ring only
  private chaseGroup = new THREE.Group(); // front, gantry, rail, props, lamp: shown only while a run is live
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fe0d0', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private quarry: Vehicle | null = null;
  private driver: Driver | null = null;
  private goal: THREE.Vector3 = new THREE.Vector3(ROAD_X, 0, 170);
  private duration = 0;
  private clean = 0;
  private braking = false;
  private brakedPass = false; // already braked for this pass past the kerb gap
  private cutUsed = false; // one cut attempt per brake window
  private brakeHold = 0;
  private prevZ = 0;
  private flashT = 0;
  private lampMat: THREE.MeshStandardMaterial;
  private lampMesh: THREE.Mesh;
  private lastPulse = -1;

  constructor(private game: Game) {
    (game as any).palmStuccoChase = this;
    this.group.name = 'palm-stucco-chase';
    this.game.gfx.scene.add(this.group);
    this.chaseGroup.name = 'palm-stucco-chase-front';
    this.chaseGroup.visible = false;
    this.group.add(this.chaseGroup);
    this.lampMat = mats.unique({ color: 0x0b2b28, emissive: TURQ, emissiveIntensity: 0.4, roughness: 0.4 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'CHASE', color: TURQ });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: RING_R, color: 0x2fe0d0, owner: this.group });
    this.buildFront();
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.5, 0.3), this.lampMat);
    this.lampMesh.position.set(501.2, 2.7, CZ);
    this.lampMesh.matrixAutoUpdate = false; this.lampMesh.updateMatrix();
    this.chaseGroup.add(this.lampMesh);
    // Six PropKit props, all on the pavement east of the kerb (x >= 503, lanes stay free).
    props.add(this.chaseGroup, 'lamp', { x: 512, z: 91, rotY: 0.3 });
    props.add(this.chaseGroup, 'floodlight', { x: 512, z: 109, rotY: -0.4 });
    props.add(this.chaseGroup, 'barrier', { x: 503.5, z: 90.5, rotY: 0.15 });
    props.add(this.chaseGroup, 'stall', { x: 508, z: 108, rotY: -0.5, text: 'BRAKE CUT', color: CORAL });
    props.add(this.chaseGroup, 'cones', { x: 504, z: 95, rotY: 0.2 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8af5e8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    // Coral chase front on the pavement: plinth, counter wall, turquoise trim, roof slab.
    part(parts, new THREE.BoxGeometry(3, 0.4, 18), SAND, 504.5, 0.2, CZ); // plinth
    part(parts, new THREE.BoxGeometry(1.2, 2.3, 14), CORAL, 501.6, 1.35, CZ); // front wall
    part(parts, new THREE.BoxGeometry(0.35, 0.35, 14), TURQ, 500.9, 2.65, CZ); // trim strip
    part(parts, new THREE.BoxGeometry(2.4, 0.3, 15), DARK, 503.2, 2.85, CZ); // roof slab
    part(parts, new THREE.BoxGeometry(0.5, 1.1, 3), DARK, 501.6, 0.95, CZ - 3.5); // window bay
    // Kerb gantry: posts on the pavement, beam along z over the front, no part over the lanes.
    part(parts, new THREE.BoxGeometry(0.5, 4.6, 0.5), DARK, 502.5, 2.3, 90);
    part(parts, new THREE.BoxGeometry(0.5, 4.6, 0.5), DARK, 502.5, 2.3, 110);
    part(parts, new THREE.BoxGeometry(0.7, 0.7, 21), CORAL, 502.5, 4.75, CZ);
    part(parts, new THREE.BoxGeometry(0.4, 0.4, 21), TURQ, 502.5, 4.2, CZ);
    // Chase rail along the kerb edge (x 501.6, on the pavement side of the kerb line).
    for (let i = 0; i < 6; i++) part(parts, new THREE.BoxGeometry(0.35, 1, 0.35), DARK, 501.6, 0.5, 88 + i * 4);
    part(parts, new THREE.BoxGeometry(0.25, 0.25, 24), TURQ, 501.6, 1.05, CZ);
    part(parts, new THREE.BoxGeometry(0.25, 0.25, 24), CORAL, 501.6, 0.72, CZ);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.chaseGroup.add(mesh);
  }

  busy() { return this.active; }

  start() {
    if (this.disposed || this.active) return;
    let quarry: Vehicle | null = null;
    try { quarry = this.game.spawnVehicle('sports', new THREE.Vector3(ROAD_X + 2.2, 0.9, 30), 0, 0xd8322a); } catch { quarry = null; }
    if (!quarry) return;
    this.quarry = quarry;
    quarry.driver = 'ai';
    this.driver = new Driver(quarry);
    this.driver.setLane(2.2);
    this.driver.cruise = 26; this.driver.aggression = 0.7; this.driver.express = true;
    this.goal.set(ROAD_X, 0, 170);
    this.driver.goal = this.goal;
    this.active = true;
    this.duration = DURATION; this.clean = 0;
    this.braking = false; this.brakedPass = false; this.cutUsed = false; this.brakeHold = 0;
    this.prevZ = quarry.position.z;
    this.chaseGroup.visible = true;
    this.ring.setColor(0x2fe0d0);
    this.game.hud.toast('BRAKE CUT CHASE', 'Cut him off only while he brakes for the kerb');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    (this.game as any).music?.setMood?.('chase');
  }

  stop() {
    this.active = false;
    if (this.quarry && !this.quarry.destroyed && this.game.player.vehicle !== this.quarry) this.game.removeVehicle(this.quarry);
    this.quarry = null; this.driver = null;
    this.braking = false;
    this.flashT = 0;
    this.chaseGroup.visible = false;
    this.ring.setColor(0x2fe0d0);
    this.setHud('');
  }

  private end() {
    const cleanChase = this.clean >= NEED_CLEAN;
    this.stop();
    if (cleanChase) {
      try { const w = this.game.wanted; if (w) w.heat = Math.max(0, w.heat - 25); } catch { /* wanted not ready */ }
      this.game.hud.toast('CLEAN CHASE', `${this.clean} clean cuts - 25 heat cleared`);
    } else {
      this.game.hud.toast(this.clean > 0 ? 'CHASE OVER' : 'THE QUARRY GOT AWAY', `${this.clean} clean cut${this.clean === 1 ? '' : 's'} of ${NEED_CLEAN}`);
    }
  }

  private cut() {
    if (!this.active || !this.braking || this.cutUsed || !this.quarry) return;
    this.cutUsed = true;
    this.flashT = 0.6;
    const p = this.game.player.position, q = this.quarry.position;
    if ((p.x - q.x) ** 2 + (p.z - q.z) ** 2 < CLEAN_DIST * CLEAN_DIST) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'palm stucco brake cut' });
      this.game.hud.toast('CLEAN CUT', `+${PAY.petty} dollars - ${this.clean}/${NEED_CLEAN} cuts`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED_CLEAN) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'palm stucco brake cut - six clean cuts' });
        this.game.hud.toast('SIX CLEAN CUTS', `Bonus +${PAY.job} dollars`);
      }
      this.braking = false; this.brakedPass = true; // he pulls away - the next brake is a new opening
      this.nextGoal();
    } else {
      this.duration = Math.max(0, this.duration - 10);
      this.game.hud.toast('WIDE CUT', '-10 seconds - get to the kerb while he brakes');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    }
  }

  private nextGoal() {
    if (!this.quarry || !this.driver) return;
    this.goal.set(ROAD_X, 0, this.quarry.position.z > CZ ? 30 : 170);
    this.driver.goal = this.goal;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    const near = camD2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) { this.duration -= d; if (this.duration <= 0) this.end(); } this.setHud(''); return; }
    if (this.flashT > 0) {
      this.flashT -= d;
      this.ring.setColor(this.flashT > 0 ? 0xff4444 : 0x2fe0d0);
    }
    const p = this.game.player.position;
    if (!this.active) {
      this.setHud('');
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3.5 * 3.5) {
        (this.game as any).interact?.offer({
          id: 'palm-stucco-brake-cut-start', x: CX, y: 1, z: CZ, r: 3.5, priority: 4,
          label: `Start the Brake Cut chase - ${NEED_CLEAN} clean cuts`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.duration -= d;
    if (this.duration <= 0) { this.end(); return; }
    // Lamp: pulses only while the quarry brakes for the kerb.
    const pulse = this.braking ? 2.6 + Math.sin(this.game.time * 14) * 1.4 : 0.4;
    if (Math.abs(pulse - this.lastPulse) > 0.05) { this.lastPulse = pulse; this.lampMat.emissiveIntensity = pulse; }
    this.blip.x = this.quarry?.position.x ?? CX;
    this.blip.z = this.quarry?.position.z ?? CZ;
    this.game.frameBlips.push(this.blip);
    if (this.braking && !this.cutUsed && !this.game.dead && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'palm-stucco-brake-cut', x: CX, y: 1, z: CZ, r: 20, priority: 6,
        label: `CUT HIM OFF - braking! ${this.clean}/${NEED_CLEAN} clean`,
        act: () => this.cut(),
      });
    }
    this.setHud(`BRAKE CUT ${Math.max(0, Math.ceil(this.duration))}s - clean ${this.clean}/${NEED_CLEAN}${this.braking ? ' - HE IS BRAKING!' : ''}`);
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || !this.driver || !this.quarry || this.quarry.destroyed) return;
    const d = Math.min(dt, 0.05);
    const q = this.quarry, dz = q.position.z - this.prevZ;
    if (!this.braking && Math.abs(q.position.x - this.goal.x) < 6 && Math.abs(q.position.z - this.goal.z) < 12) this.nextGoal();
    this.prevZ = q.position.z;
    this.driver.update(d, this.game.vehicles);
    if (!this.braking) {
      const onRoad = Math.abs(q.position.x - ROAD_X) < 5;
      const dist = Math.abs(q.position.z - CZ);
      const toward = dz !== 0 && Math.sign(dz) === Math.sign(CZ - q.position.z);
      if (onRoad && !this.brakedPass && toward && dist < BRAKE_START && Math.abs(q.speed) > 3) {
        this.braking = true; this.cutUsed = false; this.brakeHold = 0;
      } else if (this.brakedPass && dist > 25) {
        this.brakedPass = false;
      }
    } else {
      // The brake is the opening: hold him at the kerb gap until the cut lands or he crawls through.
      q.input.throttle = Math.abs(q.speed) > 1 ? -1 : 0;
      q.input.steer = 0;
      q.input.handbrake = Math.abs(q.speed) < 1;
      if (Math.abs(q.speed) < 1.2) this.brakeHold += d; else this.brakeHold = 0;
      if (this.brakeHold > 1.2 || Math.abs(q.position.z - CZ) < 2) {
        this.braking = false; this.brakedPass = true; this.nextGoal();
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, duration: Math.max(0, Math.ceil(this.duration)), clean: this.clean, braking: this.braking, quarry: !!this.quarry };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    // Only our own merged geometry is disposed; prop geometries are shared.
    this.chaseGroup.children.forEach((c) => {
      if (c === this.lampMesh) return;
      const m = c as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    this.lampMesh.geometry.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).palmStuccoChase;
  }
}
