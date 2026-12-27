import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

// Crown Lantern Lift at (176, 132), pavement east of the x=164 street, ground y 0.
// The level is the lift: the arm swings, settles level for a beat, then tilts
// again. Land only while it sits level. A tilted land drops the lantern and
// locks you out for 10 s. 6 clean lands in 150 s pay PAY.job for PAY.petty.
const CX = 176, CZ = 132;
const NEAR = 300;
const SESSION = 150;
const GOAL = 6;
const LEVEL_TOL = 0.09;
const PHASES: [number, number][] = [[0, 1.5], [-0.38, 1.0], [0, 1.5], [0.38, 1.0]];

function part(hex: number, geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.applyMatrix4(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz)));
  g.translate(x, y, z);
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  return geo;
}

const _e = new THREE.Euler();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _s = new THREE.Vector3(1, 1, 1);

export class CrownLanternLift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: InstHandle;
  private stoneMat = mats.std({ vertexColors: true, roughness: 0.85 });
  private lampMat = mats.unique({ color: 0xffc93c, emissive: 0xffa02e, emissiveIntensity: 1.1 });
  private arm = new THREE.Group();
  private lantern: THREE.Mesh | null = null;
  private frontLamp: THREE.Mesh | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private active = false;
  private sessionT = 0;
  private lands = 0;
  private drops = 0;
  private penaltyT = 0;
  private dropT = 0;
  private phase = 0;
  private phaseT = 0;
  private angle = 0;
  private ringState = '';
  private groupVis = true;
  private runVis = false;

  constructor(private game: Game) {
    (game as any).crownLanternLift = this;
    this.group.name = 'crown-lantern-lift';
    this.runGroup.name = 'crown-lantern-lift-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.buildFront();
    this.buildArm();
    this.ring = inst.add('ring', { x: CX - 1, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    // Always on: the LANTERN sign over the front. Run-only dressing below.
    props.add(this.group, 'neon', { x: CX - 1.2, y: 4.6, z: CZ, rotY: -Math.PI / 2, text: 'LANTERN', color: 0xffd23f });
    // Run-only dressing: 5 more PropKit props, all on the pavement / kerb, clear of lanes.
    props.add(this.runGroup, 'lamp', { x: CX - 2.1, z: CZ - 5.4 });
    props.add(this.runGroup, 'floodlight', { x: CX - 2.1, z: CZ + 5.4, rotY: -Math.PI / 2 });
    props.add(this.runGroup, 'cones', { x: CX - 2.4, z: CZ - 3.2, rotY: Math.PI / 2, color: 0xff9a3c });
    props.add(this.runGroup, 'crates', { x: CX - 1.8, z: CZ + 4.2, rotY: 0.3, color: 0xd8a23a });
    props.add(this.runGroup, 'barrier', { x: CX - 2.2, z: CZ + 1.2, rotY: Math.PI / 2, color: 0xd8a23a });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    // One merged mesh: stone lantern front facing the street (west), gold trim,
    // landing rail and a stone lantern housing over the arm pivot.
    const p: THREE.BufferGeometry[] = [];
    const STONE = 0x9aa39b, STONE2 = 0x77807a, DARK = 0x5c665e, GOLD = 0xd8a23a, GREEN = 0x2f7a4a;
    p.push(part(0x6f7a72, new THREE.BoxGeometry(1.3, 0.6, 5.4), CX - 0.6, 0.3, CZ));
    p.push(part(GOLD, new THREE.BoxGeometry(1.36, 0.1, 5.46), CX - 0.6, 0.62, CZ));
    p.push(part(STONE, new THREE.BoxGeometry(0.7, 3.6, 0.7), CX - 0.9, 2.1, CZ - 2.3));
    p.push(part(STONE, new THREE.BoxGeometry(0.7, 3.6, 0.7), CX - 0.9, 2.1, CZ + 2.3));
    p.push(part(STONE2, new THREE.BoxGeometry(0.3, 3.2, 4.0), CX - 0.25, 2.0, CZ));
    p.push(part(GREEN, new THREE.BoxGeometry(0.34, 0.5, 4.0), CX - 0.28, 3.5, CZ));
    p.push(part(STONE, new THREE.BoxGeometry(0.9, 0.4, 5.4), CX - 0.9, 4.1, CZ));
    p.push(part(GOLD, new THREE.BoxGeometry(0.94, 0.12, 5.44), CX - 0.9, 4.32, CZ));
    p.push(part(STONE2, new THREE.BoxGeometry(1.5, 0.22, 6.0), CX - 0.9, 4.45, CZ));
    // Landing rail across the front at lantern height, on two stone posts.
    p.push(part(DARK, new THREE.BoxGeometry(0.16, 0.16, 4.8), CX - 1.5, 2.2, CZ));
    p.push(part(GOLD, new THREE.BoxGeometry(0.2, 0.07, 4.8), CX - 1.5, 2.3, CZ));
    p.push(part(STONE, new THREE.BoxGeometry(0.35, 2.2, 0.35), CX - 1.5, 1.1, CZ - 2.2));
    p.push(part(STONE, new THREE.BoxGeometry(0.35, 2.2, 0.35), CX - 1.5, 1.1, CZ + 2.2));
    // Lantern housing above the pivot.
    p.push(part(STONE, new THREE.BoxGeometry(0.8, 0.8, 0.8), CX - 1.3, 3.35, CZ));
    p.push(part(GOLD, new THREE.BoxGeometry(0.86, 0.1, 0.86), CX - 1.3, 3.78, CZ));
    p.push(part(DARK, new THREE.CylinderGeometry(0.55, 0.65, 0.3, 8), CX - 1.3, 3.95, CZ));
    const geo = merge(p);
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.stoneMat);
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const lampGeo = new THREE.SphereGeometry(0.28, 12, 9);
    this.geos.push(lampGeo);
    this.frontLamp = new THREE.Mesh(lampGeo, this.lampMat);
    this.frontLamp.position.set(CX - 1.72, 3.35, CZ);
    this.frontLamp.castShadow = false;
    this.group.add(this.frontLamp);
  }

  private buildArm() {
    // Arm in a pivot group at the housing: bar west toward the street, brace,
    // counterweight east, hanger and hanging lantern at the tip.
    this.arm.position.set(CX - 1.3, 3.35, CZ);
    const p: THREE.BufferGeometry[] = [];
    const STEEL = 0x3a4149, GOLD = 0xd8a23a, WOOD = 0x8a5a2a;
    p.push(part(STEEL, new THREE.BoxGeometry(4.6, 0.22, 0.22), -1.0, 0, 0));
    p.push(part(GOLD, new THREE.BoxGeometry(4.6, 0.08, 0.08), -1.0, 0.13, 0));
    p.push(part(STEEL, new THREE.BoxGeometry(0.22, 0.22, 0.22), -3.3, -0.05, 0));
    p.push(part(STEEL, new THREE.CylinderGeometry(0.09, 0.09, 0.55, 8), -3.3, -0.32, 0));
    p.push(part(WOOD, new THREE.BoxGeometry(0.7, 0.7, 0.7), 1.2, -0.3, 0));
    p.push(part(GOLD, new THREE.BoxGeometry(0.74, 0.12, 0.74), 1.2, 0.08, 0));
    const geo = merge(p);
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.stoneMat);
      mesh.castShadow = false;
      this.arm.add(mesh);
    }
    const lp: THREE.BufferGeometry[] = [];
    const body = new THREE.SphereGeometry(0.55, 14, 10); body.scale(1, 1.25, 1);
    lp.push(body);
    const cap = new THREE.CylinderGeometry(0.2, 0.28, 0.18, 10); cap.translate(0, 0.72, 0);
    lp.push(cap);
    const base = new THREE.CylinderGeometry(0.28, 0.2, 0.18, 10); base.translate(0, -0.72, 0);
    lp.push(base);
    const lgeo = merge(lp);
    if (lgeo) {
      this.geos.push(lgeo);
      this.lantern = new THREE.Mesh(lgeo, this.lampMat);
      this.lantern.position.set(-3.3, -0.95, 0);
      this.lantern.castShadow = false;
      this.arm.add(this.lantern);
    }
    this.runGroup.add(this.arm);
  }

  private setGroupVisible(v: boolean) { if (this.groupVis !== v) { this.groupVis = v; this.group.visible = v; } }
  private setRunVisible(v: boolean) { if (this.runVis !== v) { this.runVis = v; this.runGroup.visible = v; } }

  start() {
    if (this.disposed || this.active) return;
    if (!charge(this.game, PAY.petty, 'crown lantern lift')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to lift`);
      return;
    }
    this.active = true;
    this.setRunVisible(true);
    this.sessionT = SESSION; this.lands = 0; this.drops = 0;
    this.penaltyT = 0; this.dropT = 0;
    this.phase = 0; this.phaseT = 0; this.angle = 0;
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'crown-lantern-lift', text: 'Land the lantern only while the arm is level' });
    this.game.hud.toast('LEVEL LAND', `Land ${GOAL} times on the level - ${SESSION}s, pays ${PAY.job} dollars`);
  }

  private spawnCar() {
    this.removeCar();
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'hatchback';
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 1.5, 0.9, CZ + 7.5), 0, 0x2f7a4a);
      v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.penaltyT = 0; this.dropT = 0;
    this.removeCar();
    this.setRunVisible(false);
    this.setHud('');
    this.setRing('idle');
  }

  busy() { return this.active; }

  private setRing(state: string) {
    if (this.ringState === state) return;
    this.ringState = state;
    this.ring.setColor(state === 'level' ? 0x3cdc5a : state === 'tilted' ? 0xff5040 : 0xffd23f);
  }

  private land() {
    if (!this.active || this.penaltyT > 0) return;
    if (Math.abs(this.angle) <= LEVEL_TOL && this.phase % 2 === 0) {
      this.lands++;
      this.setRing('level');
      this.game.hud.toast('CLEAN LAND', `${this.lands}/${GOAL} on the level`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
      if (this.lands >= GOAL) this.endRun(true);
      return;
    }
    this.drops++;
    this.penaltyT = 10;
    this.dropT = 1.0;
    this.setRing('tilted');
    this.game.hud.toast('TILTED LAND', 'Lantern dropped - 10 s lockout');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) }); } catch { /* optional */ }
  }

  private endRun(won: boolean) {
    this.game.bus.emit('mission', { kind: won ? 'pass' : 'fail', id: 'crown-lantern-lift' });
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crown lantern lift - level lands' });
      this.game.hud.toast('LIFT BANKED', `${GOAL} clean lands - +${PAY.job} dollars`);
    } else {
      this.game.hud.toast('LIFT OVER', `${this.lands}/${GOAL} clean lands`);
    }
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const camD2 = dx * dx + dz * dz;
    if (camD2 > NEAR * NEAR) {
      const ride = this.game.player.vehicle?.position ?? (this.game as any).flying?.position ?? this.game.player.position;
      if ((ride.x - CX) ** 2 + (ride.z - CZ) ** 2 > 60 * 60) this.setGroupVisible(false);
      return;
    }
    this.setGroupVisible(true);
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
    const onFoot = !this.game.dead && !this.game.player.vehicle;

    if (!this.active && onFoot && nearPlayer) {
      (this.game as any).interact?.offer({
        id: 'crown-lantern-lift', x: CX - 1, y: 1, z: CZ, r: 7, priority: 3,
        label: `Start the lantern lift - ${GOAL} level lands, ${PAY.petty} dollars`,
        act: () => this.start(),
      });
    }
    if (!this.active) {
      this.setRunVisible(false);
      this.setHud('');
      this.setRing('idle');
      this.lampMat.emissiveIntensity = 0.9 + Math.sin(this.game.time * 2) * 0.25;
      this.game.frameBlips.push(this.blip);
      return;
    }
    this.setRunVisible(true);

    // Arm cycle: level (1.5 s) -> tilt down -> level -> tilt up.
    this.phaseT += d;
    const [target, dur] = PHASES[this.phase];
    const from = this.phase === 0 ? 0 : PHASES[(this.phase + 3) % 4][0];
    const k = Math.min(1, this.phaseT / dur);
    const ease = k * k * (3 - 2 * k);
    this.angle = from + (target - from) * ease;
    if (k >= 1) { this.phase = (this.phase + 1) % 4; this.phaseT = 0; }
    this.arm.rotation.z = this.angle;
    const level = this.phase % 2 === 0;
    this.setRing(level ? 'level' : 'tilted');
    this.lampMat.emissiveIntensity = level ? 1.8 : 0.45;

    if (this.dropT > 0) {
      this.dropT -= d;
      if (this.lantern) this.lantern.position.y = -0.95 - Math.min(1.6, (1.0 - Math.max(0, this.dropT)) * 2.4);
      if (this.dropT <= 0 && this.lantern) this.lantern.position.y = -0.95;
    }
    if (this.penaltyT > 0) this.penaltyT -= d;

    if (onFoot && nearPlayer && this.penaltyT <= 0) {
      (this.game as any).interact?.offer({
        id: 'crown-lantern-land', x: CX - 1, y: 1, z: CZ, r: 9, priority: 5,
        label: level ? `Land the lantern - LEVEL, ${this.lands}/${GOAL}` : 'Land the lantern - tilted!',
        act: () => this.land(),
      });
    }
    this.sessionT -= d;
    if (this.sessionT <= 0) { this.endRun(false); return; }
    this.setHud(this.penaltyT > 0
      ? `DROPPED - ${Math.ceil(this.penaltyT)}s, ${this.lands}/${GOAL} lands`
      : `${level ? 'LEVEL' : 'TILTED'} - ${this.lands}/${GOAL} lands - ${Math.ceil(this.sessionT)}s`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lands: this.lands, drops: this.drops, level: this.phase % 2 === 0, angle: Math.round(this.angle * 100) / 100, penaltyT: Math.round(this.penaltyT), sessionLeft: Math.max(0, Math.round(this.sessionT)) };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.removeCar();
    this.ring.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).crownLanternLift;
  }
}
