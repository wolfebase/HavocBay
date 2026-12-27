/**
 * S4074 — Block Party: the crowd pushes the stage door open.
 * One green stage front (PARTY neon, stage door, crowd rail in one merged mesh)
 * on the west pavement of street x = 164, by the z = 82 crossing. The crowd is
 * the gate: it surges toward the door on a 3.6 s wave and the door only opens
 * cleanly at peak pressure. Pay PAY.petty, 120 s, 6 clean opens pay PAY.job;
 * opening on a low-pressure crowd costs 10 s of the party.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = 152, CZ = 70; // party front, on the pavement west of x = 164
const RING_X = 154.3, RING_Z = 70; // door ring, in front of the stage
const DOOR_X = 149.2, DOOR_Z = CZ;
const NEAR = 300;
const PARTY_S = 120, NEED = 6, FLAT_COST = 10;
const CYCLE = 3.6, SURGE_S = 2.4, PEAK = 0.65; // peak window: first ~1.3 s of the surge
const N_FOLK = 8;
const GREEN = 0x1e7a4a, GREEN_LT = 0x2ea85e, GOLD = 0xffd23f, STONE = 0x9a8f7a, DARK = 0x23262e;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(g, hex));
}

export class BlockParty implements System {
  static anchor = { x: CX, z: CZ, r: 30 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private folk: Crowd;
  private lampMat = mats.unique({ color: 0x2b1a22, emissive: 0xffd23f, emissiveIntensity: 0.35, roughness: 0.5 });
  private doorPivot = new THREE.Group();
  private myGeos: THREE.BufferGeometry[] = [];
  private car: import('../entities/Vehicle').Vehicle | null = null;
  private hud: HTMLDivElement;
  private lastHud = '';
  private running = false;
  private timeLeft = 0;
  private opens = 0;
  private pressure = 0; // 0 flat .. 1 full surge
  private wasPeak = false;
  private flash = 0;
  private doorOpen = 0; // 0 shut .. 1 swung open
  private doorHold = 0;
  private doorCd = 0;
  private lastRingCol = -1;
  private shown = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).blockParty = this;
    this.group.name = 'block-party';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { (document.getElementById('ui') ?? document.body).appendChild(this.hud); }
    this.group.visible = false;
    this.build();
    this.ring = inst.add('ring', { x: RING_X, y: 0.06, z: RING_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.folk = crowd('casual', N_FOLK, { owner: this.group, act: 'stand' });
    for (let i = 0; i < N_FOLK; i++) this.folk.setVisible(i, false);
    this.game.gfx.scene.add(this.group);
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // Green stage front facing east (+x) toward the street, gold trim, stone foot.
    part(parts, new THREE.BoxGeometry(0.6, 3.6, 9), GREEN, DOOR_X, 1.8, CZ);
    part(parts, new THREE.BoxGeometry(0.72, 0.28, 9.2), GOLD, DOOR_X, 3.55, CZ);
    part(parts, new THREE.BoxGeometry(0.72, 0.28, 9.2), GOLD, DOOR_X, 0.35, CZ);
    part(parts, new THREE.BoxGeometry(0.5, 3.6, 0.5), STONE, DOOR_X, 1.8, CZ - 4.6);
    part(parts, new THREE.BoxGeometry(0.5, 3.6, 0.5), STONE, DOOR_X, 1.8, CZ + 4.6);
    part(parts, new THREE.BoxGeometry(0.68, 0.22, 9.2), GREEN_LT, DOOR_X, 2.9, CZ);
    // Stage door: dark recess + gold frame in the merged mesh; the swinging panel is separate.
    part(parts, new THREE.BoxGeometry(0.2, 2.2, 1.5), DARK, DOOR_X + 0.18, 1.1, DOOR_Z);
    part(parts, new THREE.BoxGeometry(0.16, 2.3, 0.16), GOLD, DOOR_X + 0.24, 1.15, DOOR_Z - 0.78);
    part(parts, new THREE.BoxGeometry(0.16, 2.3, 0.16), GOLD, DOOR_X + 0.24, 1.15, DOOR_Z + 0.78);
    part(parts, new THREE.BoxGeometry(0.16, 0.16, 1.7), GOLD, DOOR_X + 0.24, 2.28, DOOR_Z);
    // Speaker stacks flanking the front, one merged mesh with the front.
    for (const sz of [CZ - 6.2, CZ + 6.2]) {
      for (let k = 0; k < 3; k++) {
        part(parts, new THREE.BoxGeometry(1.1, 1.25, 1.3), DARK, 154.0, 0.65 + k * 1.3, sz);
        part(parts, new THREE.CylinderGeometry(0.38, 0.38, 0.12, 12), GREEN_LT, 154.6, 0.65 + k * 1.3, sz, 0, 0, Math.PI / 2);
        part(parts, new THREE.CylinderGeometry(0.18, 0.18, 0.12, 10), GOLD, 154.6, 0.65 + k * 1.3 + 0.35, sz, 0, 0, Math.PI / 2);
      }
      part(parts, new THREE.BoxGeometry(1.3, 0.18, 1.5), STONE, 154.0, 0.09, sz);
    }
    // Crowd rail: posts and a top bar the surge pushes against, x = 155.2.
    for (let i = 0; i < 6; i++) part(parts, new THREE.BoxGeometry(0.14, 1.1, 0.14), GOLD, 155.2, 0.55, CZ - 5 + i * 2);
    part(parts, new THREE.BoxGeometry(0.14, 0.12, 10.2), GOLD, 155.2, 1.1, CZ);
    part(parts, new THREE.BoxGeometry(0.14, 0.08, 10.2), GREEN_LT, 155.2, 0.62, CZ);
    // Front-lamp pole folds into the standing mesh; only the glowing orb stays separate.
    part(parts, new THREE.CylinderGeometry(0.07, 0.07, 2.6, 8), DARK, 153.0, 1.3, RING_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.1 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Swinging door panel on a hinge at the north edge of the doorway.
    const panelGeo = new THREE.BoxGeometry(0.12, 2.2, 1.5);
    this.myGeos.push(panelGeo);
    const panel = new THREE.Mesh(panelGeo, mats.std({ color: GOLD, roughness: 0.45, metalness: 0.55 }));
    panel.position.set(0, 1.1, -0.75);
    panel.castShadow = false;
    this.doorPivot.position.set(DOOR_X + 0.3, 0, DOOR_Z + 0.75);
    this.doorPivot.add(panel);
    this.group.add(this.doorPivot);
    // Front lamp orb on the unique emissive material.
    const orb = new THREE.SphereGeometry(0.32, 12, 10);
    this.myGeos.push(orb);
    const orbMesh = new THREE.Mesh(orb, this.lampMat);
    orbMesh.position.set(153.0, 2.75, RING_Z); orbMesh.matrixAutoUpdate = false; orbMesh.updateMatrix();
    this.group.add(orbMesh);
    // PropKit dressing, 6 props: stage, gold PARTY neon, floodlight, lamp, snack stall, cones.
    props.add(this.group, 'stage', { x: 151, z: CZ, rotY: Math.PI / 2, text: 'PARTY', color: 0x2ea85e });
    props.add(this.group, 'neon', { x: 149.6, y: 2.6, z: CZ, rotY: Math.PI / 2, text: 'PARTY', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: 148.5, z: CZ + 2, rotY: Math.PI / 2, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 148.5, z: CZ - 6.8, color: 0xffd23f });
    props.add(this.group, 'stall', { x: 149, z: CZ + 2.5, rotY: Math.PI / 2, text: 'PARTY SNACKS', color: 0x2ea85e });
    props.add(this.group, 'cones', { x: 154.6, z: CZ - 6.2, rotY: Math.PI / 2, color: 0xff8c1a });
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, opens: this.opens, peak: this.pressure >= PEAK, pressure: +this.pressure.toFixed(2), timeLeft: Math.ceil(this.timeLeft), doorOpen: +this.doorOpen.toFixed(2), folk: N_FOLK, car: !!this.car };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      // Parked in the west kerb bay of street x = 164, clear of the z = 82 crossing.
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(157.5, 0.9, 100), 0, 0x2ea85e);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'block party')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the party`);
      return;
    }
    this.running = true;
    this.timeLeft = PARTY_S;
    this.opens = 0;
    this.flash = 0; this.doorHold = 0; this.doorCd = 0;
    for (let i = 0; i < N_FOLK; i++) {
      this.folk.setAt(i, 155.0, 0, CZ - 4.4 + i * (8.8 / (N_FOLK - 1)), -Math.PI / 2);
      this.folk.setVisible(i, true);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'block-party-door', text: 'Open the door at peak crowd pressure - 6 opens' });
    this.game.hud.toast('BLOCK PARTY', `${PARTY_S} seconds - open the door when the crowd peaks`);
  }

  private stop(pay: boolean) {
    if (!this.running) return;
    this.running = false;
    this.doorHold = 0;
    for (let i = 0; i < N_FOLK; i++) this.folk.setVisible(i, false);
    this.setHud('');
    if (pay) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'block party' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'block-party-door' });
      this.game.hud.toast('PARTY BANKED', `${PAY.job} dollars for ${NEED} clean door opens`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'block-party-door' });
      this.game.hud.toast('PARTY OVER', `${this.opens} of ${NEED} clean opens - no pay`);
    }
    this.opens = 0;
  }

  private pushDoor() {
    if (!this.running || this.game.dead || this.doorCd > 0) return;
    this.doorCd = 0.8;
    if (this.pressure >= PEAK) {
      this.opens++;
      this.flash = 1;
      this.doorHold = 1.4; // crowd gets in, then the door swings shut again
      this.game.shake += 0.05;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(RING_X, 1, RING_Z) });
      if (this.opens >= NEED) { this.stop(true); return; }
      this.game.hud.toast('DOOR OPEN!', `${this.opens} of ${NEED} - ride the next peak`);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - FLAT_COST);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: new THREE.Vector3(RING_X, 1, RING_Z) });
      this.game.hud.toast('LOW PRESSURE', `Crowd not peaked - costs ${FLAT_COST} seconds`);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) > NEAR * NEAR) { if (this.shown) { this.shown = false; this.group.visible = false; this.setHud(''); } return; }
    if (dt <= 0 || this.disposed) return;
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    this.ensureCar();
    // Crowd pressure: the front row surges toward the door, then falls back.
    const ph = this.game.time % CYCLE;
    this.pressure = this.running && ph < SURGE_S ? Math.sin((Math.PI * ph) / SURGE_S) : 0;
    const peak = this.pressure >= PEAK;
    if (peak !== this.wasPeak) {
      this.wasPeak = peak;
      if (this.running) for (let i = 0; i < N_FOLK; i++) this.folk.act(i, peak ? 'cheer' : 'clap');
    }
    if (this.running) {
      // Surge: everyone walks west toward the door as pressure builds.
      const surgeX = 155.0 - this.pressure * 2.4;
      for (let i = 0; i < N_FOLK; i++) this.folk.setAt(i, surgeX + (i % 3) * 0.12, 0, CZ - 4.4 + i * (8.8 / (N_FOLK - 1)), -Math.PI / 2);
      this.doorCd = Math.max(0, this.doorCd - dt);
      this.doorHold = Math.max(0, this.doorHold - dt);
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false); return; }
      this.setHud(`DOOR ${this.opens}/${NEED} - ${Math.ceil(this.timeLeft)}s - ${peak ? 'PEAK PRESSURE - OPEN!' : this.pressure > 0.2 ? 'building...' : 'crowd flat'}`);
    }
    // Door swings open on a clean push and shuts again; lamp and ring track pressure.
    const doorTarget = this.doorHold > 0 ? 1 : 0;
    if (this.doorOpen !== doorTarget) {
      this.doorOpen += (doorTarget - this.doorOpen) * Math.min(1, dt * 8);
      if (Math.abs(this.doorOpen - doorTarget) < 0.01) this.doorOpen = doorTarget;
      this.doorPivot.rotation.y = -this.doorOpen * 1.9;
    }
    this.flash = Math.max(0, this.flash - dt * 2.4);
    const targetI = 0.35 + this.pressure * 1.9 + this.flash * 2.2;
    const nextI = this.lampMat.emissiveIntensity + (targetI - this.lampMat.emissiveIntensity) * Math.min(1, dt * 10);
    if (Math.abs(nextI - this.lampMat.emissiveIntensity) > 0.0015) this.lampMat.emissiveIntensity = nextI;
    const col = peak ? 0x2ee06a : 0xffd23f;
    if (col !== this.lastRingCol) {
      this.lastRingCol = col;
      this.ring.setColor(col);
      this.ring.set(RING_X, 0.06, RING_Z, 2.5);
    }
    // One offer at a time: start the party at rest, push the door while it runs. On foot only.
    const p = this.game.player.position;
    if (this.game.player.vehicle || this.game.dead) return;
    if ((p.x - RING_X) ** 2 + (p.z - RING_Z) ** 2 >= 16) return;
    const offer = (this.game as any).interact?.offer as ((o: unknown) => void) | undefined;
    if (!offer) return;
    if (!this.running) {
      offer({ id: 'block-party-door', x: RING_X, y: 1, z: RING_Z, r: 4, priority: 4, label: `Start the party - ${PAY.petty} dollars`, act: () => this.start() });
    } else {
      offer({ id: 'block-party-door', x: RING_X, y: 1, z: RING_Z, r: 4, priority: 5, label: peak ? `Push the door open - PEAK! ${this.opens}/${NEED}` : `Push the door - ${this.opens}/${NEED} (low pressure costs ${FLAT_COST}s)`, act: () => this.pushDoor() });
    }
  }

  dispose() {
    this.disposed = true;
    this.setHud('');
    this.hud?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.folk?.dispose();
    this.ring?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.lampMat.dispose();
    delete (this.game as any).blockParty;
  }
}
