import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -560, CZ = 483; // south field x -645..-505, z 456..510, ground y 0
const NEAR = 300;
const DURATION = 180;
const GOAL = 6;
const CABLE_L = 9;
const TOWER_H = 13;
const TX = -588, TZ = 478; // tower: 14 m west of the x -574 road line
const TIP_Z = TZ - 8.5; // jib tip north of the tower: the surf gate sits under it
const GATE_X = TX, GATE_Z = TIP_Z;
const POST_X = TX + 4, POST_Z = GATE_Z; // rigger post, east of the gate
const PED_X = TX + 3, PED_Z = GATE_Z + 3;
const CAR_X = -582, CAR_Z = 462;
const REACH = 2.2; // container centre must land inside this box over the gate
const MOVE_MIN = 0.35; // pendulum speed (rad/s) that counts as swinging

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class DocksContainerSurfTower implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private slew = new THREE.Group();
  private pivot = new THREE.Group();
  private lampHead: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial;
  private geos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: POST_X, z: POST_Z, color: '#2fe8d0', size: 10 };
  private car: Vehicle | null = null;
  private ped: CharacterModel | null = null;
  private state: 'idle' | 'active' = 'idle';
  private rides = 0;
  private timeLeft = 0;
  private phi = 0; private phiV = 0; // swing east-west (+x)
  private psi = 0; private psiV = 0; // swing north-south (+z)
  private slewA = 0;
  private checkAcc = 0;
  private overGate = false;
  private moving = false;
  private rideCd = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).docksContainerSurfTower = this;
    this.group.name = 'docks-container-surf-tower';
    this.runGroup.name = 'docks-container-surf-tower-run';
    this.runGroup.visible = false;
    this.lampMat = mats.unique({ color: 0x554411, emissive: 0xffb03a, emissiveIntensity: 1.4, roughness: 0.5 });
    this.build();
    this.game.gfx.scene.add(this.group);
    this.spawnCar();
    this.spawnPed();
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, rides: this.rides, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0, overGate: this.overGate, moving: this.moving, hasCar: !!this.car };
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = false; m.receiveShadow = true;
    return m;
  }

  private build() {
    const mat = mats.std({ vertexColors: true, roughness: 0.72, metalness: 0.3 });
    const p: THREE.BufferGeometry[] = [];
    // Pad, tower legs and cross braces.
    p.push(part(new THREE.BoxGeometry(6, 0.35, 6), TX, 0.18, TZ, 0x4a4e55));
    p.push(part(new THREE.BoxGeometry(6.3, 0.14, 0.5), TX, 0.36, TZ - 3, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(6.3, 0.14, 0.5), TX, 0.36, TZ + 3, 0x2fe8d0));
    for (const [lx, lz] of [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]] as const) {
      p.push(part(new THREE.BoxGeometry(0.6, TOWER_H, 0.6), TX + lx, 0.35 + TOWER_H / 2, TZ + lz, 0xc98a12));
    }
    for (let i = 0; i < 4; i++) {
      const y = 3.2 + i * 3.1;
      p.push(part(new THREE.BoxGeometry(4.5, 0.35, 4.5), TX, y, TZ, 0x8f5a0e));
      p.push(part(new THREE.BoxGeometry(0.35, 0.35, 4.5), TX, y, TZ - 2.1, 0x2fe8d0, 0, 0, 0.5));
      p.push(part(new THREE.BoxGeometry(0.35, 0.35, 4.5), TX, y, TZ + 2.1, 0x8f5a0e, 0, 0, -0.5));
    }
    p.push(part(new THREE.BoxGeometry(5.2, 0.6, 5.2), TX, TOWER_H + 0.6, TZ, 0x39434e));
    p.push(part(new THREE.BoxGeometry(1.6, 1.2, 1.6), TX, TOWER_H + 1.2, TZ, 0x2f7fd8));
    // Surf gate under the jib tip: two posts, crossbeam, teal trim, sodium pole.
    for (const gx of [GATE_X - 2.6, GATE_X + 2.6]) {
      p.push(part(new THREE.BoxGeometry(0.55, 4.6, 0.55), gx, 2.3, GATE_Z, 0x8a3b22));
      p.push(part(new THREE.BoxGeometry(0.65, 0.4, 0.65), gx, 4.8, GATE_Z, 0x39434e));
    }
    p.push(part(new THREE.BoxGeometry(6.1, 0.6, 0.6), GATE_X, 4.9, GATE_Z, 0x8a3b22));
    p.push(part(new THREE.BoxGeometry(6.1, 0.18, 0.68), GATE_X, 5.25, GATE_Z, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(0.35, 0.35, 0.35), GATE_X, 4.9, GATE_Z - 0.45, 0xffd23f));
    p.push(part(new THREE.BoxGeometry(0.35, 0.35, 0.35), GATE_X, 4.9, GATE_Z + 0.45, 0xffd23f));
    p.push(part(new THREE.CylinderGeometry(0.09, 0.12, 4.4, 6), GATE_X + 3.4, 2.2, GATE_Z + 3.4, 0x39434e));
    // Rigger control post.
    p.push(part(new THREE.BoxGeometry(1.1, 1.2, 1.1), POST_X, 0.6, POST_Z, 0x2f7fd8));
    p.push(part(new THREE.BoxGeometry(1.4, 0.25, 1.4), POST_X, 1.32, POST_Z, 0xffd23f));
    const staticMesh = this.merge(p, mat);
    if (staticMesh) { staticMesh.matrixAutoUpdate = false; staticMesh.updateMatrix(); this.group.add(staticMesh); }
    const headGeo = new THREE.SphereGeometry(0.34, 10, 8);
    this.geos.push(headGeo);
    this.lampHead = new THREE.Mesh(headGeo, this.lampMat);
    this.lampHead.position.set(GATE_X + 3.4, 4.55, GATE_Z + 3.4);
    this.group.add(this.lampHead);
    try {
      props.add(this.group, 'neon', { x: TX + 2.6, y: 8.2, z: TZ + 1.4, rotY: Math.PI / 2, text: 'SURF', color: 0x2fe8d0 });
      props.add(this.group, 'lamp', { x: TX - 4, z: TZ + 4 });
      props.add(this.group, 'floodlight', { x: TX + 5, z: GATE_Z - 4, rotY: Math.PI });
      props.add(this.group, 'cones', { x: TX - 5, z: GATE_Z + 1, rotY: -Math.PI / 2 });
    } catch { /* dressing is optional */ }
    this.buildSlew(mat);
    this.buildContainer(mat);
    this.group.add(this.runGroup);
    this.ring = inst.add('ring', { x: GATE_X, y: 0.06, z: GATE_Z, scale: 2.2, color: 0x2fe8d0, owner: this.group });
  }

  private buildSlew(mat: THREE.Material) {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(4.6, 2.2, 3.4), 0, 1.1, 0, 0xc98a12));
    p.push(part(new THREE.BoxGeometry(4.2, 0.5, 3.0), 0, 2.5, 0, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(3.4, 1.1, 3.0), 0, 1.0, 8.5, 0x6a6f76)); // counterweight south
    for (const dx of [-0.8, 0.8]) {
      p.push(part(new THREE.BoxGeometry(0.5, 0.5, 9.5), dx, 4.2, -4, 0xc98a12));
      p.push(part(new THREE.BoxGeometry(0.5, 0.5, 9.5), dx, 2.6, -4, 0x8f5a0e));
    }
    for (let i = 0; i < 4; i++) {
      const z = -1.2 - i * 2.2;
      p.push(part(new THREE.BoxGeometry(1.7, 0.35, 0.35), 0, 3.4, z, 0x6a6f76));
      p.push(part(new THREE.BoxGeometry(0.35, 1.9, 0.35), -0.8, 3.4, z, 0x8a8f96));
      p.push(part(new THREE.BoxGeometry(0.35, 1.9, 0.35), 0.8, 3.4, z, 0x8a8f96));
    }
    p.push(part(new THREE.BoxGeometry(1.4, 1.6, 1.4), 0, 4.2, -8.5, 0xffd23f));
    const mesh = this.merge(p, mat);
    if (mesh) this.slew.add(mesh);
    this.slew.position.set(TX, TOWER_H + 0.9, TZ);
    this.runGroup.add(this.slew); // jib built toward -z, straight at the gate
    this.pivot.position.set(0, 4.2, -8.5);
    this.slew.add(this.pivot);
  }

  private buildContainer(mat: THREE.Material) {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CylinderGeometry(0.09, 0.09, CABLE_L, 6), 0, -CABLE_L / 2, 0, 0x222222));
    p.push(part(new THREE.BoxGeometry(0.7, 0.4, 0.7), 0, -CABLE_L - 0.2, 0, 0x39434e));
    p.push(part(new THREE.BoxGeometry(2.4, 2.2, 3.2), 0, -CABLE_L - 1.5, 0, 0xc25e12));
    p.push(part(new THREE.BoxGeometry(2.6, 0.3, 3.4), 0, -CABLE_L - 0.5, 0, 0x2fe8d0));
    p.push(part(new THREE.BoxGeometry(2.6, 0.3, 3.4), 0, -CABLE_L - 2.5, 0, 0x8f5a0e));
    for (let i = 0; i < 4; i++) p.push(part(new THREE.BoxGeometry(0.25, 2.2, 0.3), -1.15, -CABLE_L - 1.5, -1.4 + i * 0.95, 0x8f5a0e));
    p.push(part(new THREE.BoxGeometry(0.3, 2.2, 0.3), 1.3, -CABLE_L - 1.5, 1.6, 0xffd23f));
    const mesh = this.merge(p, mat);
    if (mesh) this.pivot.add(mesh);
  }

  private spawnCar() {
    try {
      if (!this.game.spawnVehicle) return;
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CAR_X, 0.9, CAR_Z), Math.PI, 0x2a6fd8);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private spawnPed() {
    try {
      const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(PED_X, 0, PED_Z);
      m.object.rotation.y = Math.PI * 0.75;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.ped = m;
    } catch { this.ped = null; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active') return;
    if (this.game.player?.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Ride the swing on foot'); return; }
    if (!charge(this.game, PAY.petty, 'container surf session')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a surf session`);
      return;
    }
    this.state = 'active';
    this.runGroup.visible = true;
    this.rides = 0; this.timeLeft = DURATION; this.checkAcc = 0; this.rideCd = 0;
    this.phi = 0.32; this.phiV = 0.55; this.psi = -0.18; this.psiV = 0.4;
    this.overGate = false; this.moving = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'docks-container-surf-tower', text: `Ride the swing ${GOAL} times over the gate` });
    this.game.hud.toast('SURF THE SWING', `${GOAL} clean rides over the gate - tap only while it swings`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private stop(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.runGroup.visible = false;
    this.phi = 0; this.phiV = 0; this.psi = 0; this.psiV = 0;
    this.pivot.rotation.set(0, 0, 0);
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'container surf banked' });
      if (this.game.wanted) this.game.wanted.heat = Math.max(0, this.game.wanted.heat - 25);
      this.game.bus.emit('mission', { kind: 'pass', id: 'docks-container-surf-tower' });
      this.game.hud.toast('SURF BANKED', `${GOAL} clean rides - +${PAY.gig} dollars, 25 heat cleared`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'docks-container-surf-tower' });
      this.game.hud.toast('SURF OVER', why || 'Out of time');
    }
  }

  private offsets() { return { x: Math.sin(this.phi) * CABLE_L, z: Math.sin(this.psi) * CABLE_L }; }

  private tryRide() {
    if (this.state !== 'active' || this.rideCd > 0) return;
    this.rideCd = 0.8;
    if (this.overGate && this.moving) {
      this.rides++;
      this.game.hud.toast(`SWING RIDE ${this.rides}/${GOAL}`, 'Clean - rode the swing over the gate');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      this.phiV += this.phiV >= 0 ? 0.45 : -0.45; // the ride pumps the swing
      this.psiV += this.psiV >= 0 ? 0.3 : -0.3;
      if (this.rides >= GOAL) this.stop(true);
      return;
    }
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast(!this.overGate ? 'OFF THE GATE' : 'STILL CONTAINER', '-10 seconds - tap only while it swings over the gate');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.stop(false, 'Out of time');
  }

  private stepSwing(d: number) {
    const w = (this.game as any).weather?.wind;
    const wx = w && typeof w.x === 'number' ? w.x : Math.sin(this.game.time * 0.23) * 6;
    const wz = w && typeof w.z === 'number' ? w.z : Math.cos(this.game.time * 0.31) * 4;
    this.phiV += (-(9.8 / CABLE_L) * Math.sin(this.phi) - 0.04 * this.phiV + wx * 0.01) * d;
    this.psiV += (-(9.8 / CABLE_L) * Math.sin(this.psi) - 0.04 * this.psiV + wz * 0.01) * d;
    this.phi += this.phiV * d;
    this.psi += this.psiV * d;
    // Keep the swing alive: a dying pendulum is unrideable, so the crane pumps it.
    if (Math.abs(this.phiV) < 0.3 && Math.abs(this.psiV) < 0.3) {
      this.phiV += 0.55; this.psiV += -0.35;
    }
    this.pivot.rotation.z = -this.phi;
    this.pivot.rotation.x = this.psi;
    this.slewA = Math.sin(this.game.time * 0.35) * 0.06;
    this.slew.rotation.y = this.slewA;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx?.camera?.position;
    if (!cam || Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.lampMat.emissiveIntensity = 1.3 + Math.sin(this.game.time * 2.2) * 0.55;
    if (this.ped && Math.hypot(cam.x - PED_X, cam.z - PED_Z) < 120) this.ped.update(d);
    if (this.state === 'active') {
      this.timeLeft -= d;
      this.rideCd = Math.max(0, this.rideCd - d);
      if (this.timeLeft <= 0) { this.stop(false, 'Out of time'); return; }
      this.stepSwing(d);
      // Swing check at 10 Hz only: is the container over the gate and actually moving?
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const o = this.offsets();
        this.overGate = Math.abs(o.x) < REACH && Math.abs(o.z) < REACH;
        this.moving = Math.hypot(this.phiV, this.psiV) > MOVE_MIN;
      }
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`SURF ${this.rides}/${GOAL} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} - ${this.overGate && this.moving ? 'SWINGING OVER THE GATE - ride now' : this.overGate ? 'OVER THE GATE - wait for the swing' : 'WAIT FOR THE SWING'}`);
      this.blip.x = GATE_X; this.blip.z = GATE_Z;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player?.position;
      if (!p || this.game.dead) { this.stop(false, 'Run over'); return; }
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - POST_X, p.z - POST_Z) < 7) {
        inter.offer({ id: 'docks-surf-ride', x: POST_X, y: 1.3, z: POST_Z, r: 6, priority: 9, label: this.overGate && this.moving ? `Ride the swing ${this.rides + 1}/${GOAL} - over the gate now` : `Ride the swing ${this.rides + 1}/${GOAL} - wait for the swing`, act: () => this.tryRide() });
      }
      return;
    }
    const p = this.game.player?.position;
    if (p && !this.game.dead && Math.hypot(p.x - POST_X, p.z - POST_Z) < 12) {
      this.setHud(`CONTAINER SURF - ${GOAL} rides pay ${PAY.gig} dollars`);
      const inter = (this.game as any).interact;
      if (inter && !this.game.player.vehicle) {
        inter.offer({ id: 'docks-surf-start', x: POST_X, y: 1.3, z: POST_Z, r: 5, priority: 8, label: `Start container surf - ${GOAL} rides, ${PAY.petty} dollars`, act: () => this.start() });
      }
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.runGroup.visible = false;
    if (this.car && this.game.player?.vehicle !== this.car && !this.car.destroyed) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.lampMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).docksContainerSurfTower;
  }
}
