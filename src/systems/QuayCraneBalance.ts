/**
 * S3375 - Quay Crane Balance: the load is the pendulum.
 * At (-517, 60), east strip of the container stacks, ground y 0.
 * The fun is: the crane load sways on its own cable, so you steady it only
 * at the bottom of the swing - a fixed pad would miss the point. One offer
 * at the crane foot pays PAY.petty for a 120-second lift: steady 6 loads at
 * the bottom, a top-of-swing steady costs 10 s, 6 clean steadies pay PAY.job.
 * At rest: only a BALANCE sign + one ring (1.5 m radius, 3 m across) at
 * (-517, 60). The crane, swaying load, dressing and parked car appear only
 * while a lift runs, and are hidden again when it ends.
 * 2 materials of its own, camera > 300 m
 * returns early. Show spot: -502,2,60,21,-517,2,60.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -517, CZ = 60;
const NEAR = 300;
const PIVOT_X = CX + 12, PIVOT_Y = 14, PIVOT_Z = CZ;
const CABLE = 11;
const LIFT_TIME = 120, NEED = 6, TOP_PENALTY = 10;
const BOTTOM = 0.2, TOP = 0.42;
const _c = new THREE.Color();

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}

export class QuayCraneBalance implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private front = new THREE.Group(); // at rest: only the BALANCE sign + ring
  private craneGroup = new THREE.Group(); // crane + apron lamp: lifts only
  private dressing = new THREE.Group();
  private swing = new THREE.Group();
  private loadMesh: THREE.Mesh | null = null;
  private rigMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffb02e, emissiveIntensity: 0.4 });
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb02e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private clean = 0;
  private timeLeft = 0;
  private th = 0; private thV = 0;
  private lastTh = NaN; private lastTilt = NaN; private lastGlow = NaN;
  private gustAcc = 0;
  private car: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).quayCraneBalance = this;
    this.group.name = 'quay-crane-balance';
    this.front.name = 'quay-crane-front';
    this.craneGroup.name = 'quay-crane-body';
    this.dressing.name = 'quay-crane-dressing';
    this.swing.name = 'quay-crane-swing';
    this.buildCrane();
    this.buildSwing();
    this.buildDressing();
    this.setVis(this.craneGroup, false);
    this.setVis(this.dressing, false);
    this.setVis(this.swing, false);
    this.group.add(this.front, this.craneGroup, this.dressing, this.swing);
    this.game.gfx.scene.add(this.group);
    props.add(this.front, 'neon', { x: CX, y: 4.2, z: CZ + 2, text: 'BALANCE', color: 0xffb02e });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 1.5, color: 0xffb02e, owner: this.front });
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'Pulled off the quay'); });
  }

  busy(): boolean { return this.running; }
  debug() {
    return { active: this.running, visible: this.group.visible, clean: this.clean, need: NEED, timeLeft: Math.ceil(Math.max(0, this.timeLeft)), swingDeg: Math.round(Math.abs(this.th) * 180 / Math.PI), atBottom: Math.abs(this.th) < BOTTOM };
  }

  private buildCrane() {
    const p: THREE.BufferGeometry[] = [];
    // Foot, mast, cab, counterweight, counter-jib and the east boom.
    box(p, 5, 1.2, 5, 0, 0.6, 0, 0x4a4f55);
    box(p, 1.6, 1.6, 1.6, 0, 1.8, 0, 0x2f7fd8);
    box(p, 1.2, PIVOT_Y, 1.2, 0, 1.2 + PIVOT_Y / 2, 0, 0xb03a26);
    box(p, 0.35, PIVOT_Y - 2, 0.35, -0.8, 1.2 + (PIVOT_Y - 2) / 2, 0.8, 0x8a3a26);
    box(p, 0.35, PIVOT_Y - 2, 0.35, 0.8, 1.2 + (PIVOT_Y - 2) / 2, -0.8, 0x8a3a26);
    box(p, 0.35, PIVOT_Y - 2, 0.35, -0.8, 1.2 + (PIVOT_Y - 2) / 2, -0.8, 0x8a3a26);
    box(p, 0.35, PIVOT_Y - 2, 0.35, 0.8, 1.2 + (PIVOT_Y - 2) / 2, 0.8, 0x8a3a26);
    box(p, 1.8, 1.8, 1.8, 0, PIVOT_Y + 1.1, 0, 0xb03a26);
    box(p, 2.2, 1.2, 1.4, 0, PIVOT_Y + 0.4, 0, 0x1f7a6d);
    box(p, 3, 1.6, 2.6, -5.5, PIVOT_Y - 1.4, 0, 0x7a5a2e);
    box(p, 0.9, 0.9, 0.9, -7, PIVOT_Y, 0, 0x7a5a2e);
    box(p, 0.7, 0.7, 14, 6.5, PIVOT_Y, 0, 0xc23b2a);
    box(p, 0.5, 0.5, 14, 6.5, PIVOT_Y + 1.1, 0, 0x8a2f1e);
    box(p, 0.5, 0.5, 14, 6.5, PIVOT_Y - 1.1, 0, 0x8a2f1e);
    box(p, 1.2, 1.2, 2.2, 12, PIVOT_Y - 0.8, 0, 0x2f7fd8);
    box(p, 1, 0.6, 1, 12, PIVOT_Y + 0.4, 0, 0x3a4048);
    box(p, 0.14, 1.2, 0.14, 1.6, 0.6, 1.6, 0x3a4048);
    const mesh = merged(p, this.rigMat);
    if (mesh) { mesh.position.set(CX, 0, CZ); this.craneGroup.add(mesh); }
    const apron = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.45, 0.45), this.lampMat);
    apron.position.set(CX + 1.6, 1.25, CZ + 1.6);
    apron.castShadow = false;
    this.craneGroup.add(apron);
  }

  private buildSwing() {
    // Cable + crate + straps, one merged mesh pivoting at the trolley.
    const p: THREE.BufferGeometry[] = [];
    box(p, 0.09, CABLE - 0.6, 0.09, 0, -(CABLE - 0.6) / 2 - 0.3, 0, 0x22262b);
    box(p, 1.5, 1.5, 1.5, 0, -CABLE, 0, 0xb07a3a);
    box(p, 1.54, 1.54, 0.2, 0, -CABLE, 0, 0x6b4a22);
    box(p, 0.2, 1.54, 1.54, 0, -CABLE, 0, 0x6b4a22);
    box(p, 1.6, 0.22, 1.6, 0, -CABLE + 0.86, 0, 0x1f7a6d);
    box(p, 0.34, 0.4, 0.34, 0, -CABLE + 0.95, 0, 0x2f7fd8);
    const mesh = merged(p, this.rigMat);
    if (mesh) { this.loadMesh = mesh; this.swing.add(mesh); }
    const hook = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 0.22), this.lampMat);
    hook.position.set(0, -(CABLE - 0.6), 0);
    hook.castShadow = false;
    this.swing.add(hook);
    this.swing.position.set(PIVOT_X, PIVOT_Y, PIVOT_Z);
  }

  private buildDressing() {
    props.add(this.dressing, 'neon', { x: CX - 4, y: 4.2, z: CZ + 7, rotY: Math.PI, text: 'QUAY', color: 0xffb02e });
    props.add(this.dressing, 'lamp', { x: CX + 8, z: CZ + 7 });
    props.add(this.dressing, 'floodlight', { x: CX + 10, z: CZ - 6 });
    props.add(this.dressing, 'crates', { x: CX - 9, z: CZ - 5, rotY: 0.35 });
    props.add(this.dressing, 'barrels', { x: CX - 10, z: CZ + 5, rotY: 0.3, color: 0xffb02e });
    props.add(this.dressing, 'cones', { x: CX + 6, z: CZ - 6, rotY: Math.PI / 2 });
  }

  private spawnCar() {
    if (this.car) return;
    try {
      const v = this.game.spawnVehicle('sedan', new THREE.Vector3(-499, 0.9, CZ), 0, 0x1f7a6d);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    const v = this.car; this.car = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* already gone */ } }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setVis(obj: THREE.Object3D, v: boolean) {
    if (obj.visible !== v) obj.visible = v;
  }

  private setGlow(v: number) {
    if (Math.abs(v - this.lastGlow) < 0.005) return;
    this.lastGlow = v; this.lampMat.emissiveIntensity = v;
  }

  private start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'quay crane lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to work the lift`);
      return;
    }
    this.running = true; this.clean = 0; this.timeLeft = LIFT_TIME;
    this.th = 0.6; this.thV = 0; this.gustAcc = 0;
    this.setVis(this.craneGroup, true); this.setVis(this.dressing, true); this.setVis(this.swing, true);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-crane-balance', text: 'Steady 6 loads at the bottom of the swing' });
    this.game.hud.toast('QUAY CRANE', `Steady 6 at the bottom - ${LIFT_TIME}s, +${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private stop(won: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.setVis(this.craneGroup, false); this.setVis(this.dressing, false); this.setVis(this.swing, false);
    this.removeCar();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'quay crane lift' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'quay-crane-balance', text: '6 clean steadies' });
      this.game.hud.toast('LIFT BANKED', `6 clean steadies - +${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'quay-crane-balance', text: why });
      this.game.hud.toast('LIFT OVER', why);
    }
  }

  private steady() {
    if (!this.running || this.disposed) return;
    const a = Math.abs(this.th);
    if (a < BOTTOM) {
      this.clean++;
      this.th *= 0.45; this.thV *= 0.35;
      this.game.hud.toast(`STEADY ${this.clean}/${NEED}`, this.clean >= NEED ? 'Last load aboard' : 'Bottom of the swing - clean');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.clean >= NEED) this.stop(true, '');
    } else if (a >= TOP) {
      this.timeLeft -= TOP_PENALTY;
      this.thV += (this.th > 0 ? -1 : 1) * 0.5;
      this.game.hud.toast('TOP OF THE SWING', `Too early - -${TOP_PENALTY}s`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(CX, 1, CZ) });
      if (this.timeLeft <= 0) this.stop(false, 'Clock ran out');
    } else {
      this.game.hud.toast('NOT AT THE BOTTOM', 'Wait for the load to swing low');
    }
  }

  private stepSwing(d: number) {
    this.gustAcc += d;
    if (this.gustAcc > 3.5) {
      this.gustAcc = 0;
      this.thV += (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.3);
    }
    this.thV += (-(9.81 / CABLE) * Math.sin(this.th) - 0.12 * this.thV) * d;
    this.th = THREE.MathUtils.clamp(this.th + this.thV * d, -1, 1);
    if (Math.abs(this.th - this.lastTh) > 1e-5) { this.lastTh = this.th; this.swing.rotation.z = this.th; }
    const tilt = -this.th * 0.6;
    if (this.loadMesh && Math.abs(tilt - this.lastTilt) > 1e-5) { this.lastTilt = tilt; this.loadMesh.rotation.z = tilt; }
    this.setGlow(0.5 + (1 - Math.min(1, Math.abs(this.th) / 0.6)) * 2.2);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camD2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
    if (camD2 > NEAR * NEAR) {
      const ride = this.game.player.vehicle?.position ?? this.game.player.position;
      const rideNear = (ride.x - CX) * (ride.x - CX) + (ride.z - CZ) * (ride.z - CZ) <= 60 * 60;
      this.setVis(this.group, rideNear); // front stays visible to a player standing here
      return;
    }
    const d = Math.min(dt, 0.05);
    this.setVis(this.group, true);
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearFoot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && !this.game.dead && !this.game.player.vehicle;
    if (!this.running) {
      this.setGlow(0.4);
      if (nearFoot) {
        (this.game as any).interact?.offer({
          id: 'quay-crane-lift', x: CX, y: 1, z: CZ, r: 6, priority: 5,
          label: `Work the crane - ${PAY.petty} dollars, +${PAY.job} if clean`,
          act: () => this.start(),
        });
        this.setHud(`QUAY CRANE - ${PAY.petty} dollars for a ${LIFT_TIME}s lift`);
      } else this.setHud('');
      return;
    }
    if (nearFoot) {
      (this.game as any).interact?.offer({
        id: 'quay-crane-steady', x: CX, y: 1, z: CZ, r: 6, priority: 6,
        label: Math.abs(this.th) < BOTTOM ? 'STEADY THE LOAD' : 'Steady the load',
        act: () => this.steady(),
      });
    }
    this.stepSwing(d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Clock ran out'); return; }
    this.setHud(`SWAY STEADY ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s${Math.abs(this.th) < BOTTOM ? ' - BOTTOM!' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.lampMat.dispose();
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).quayCraneBalance;
  }
}
