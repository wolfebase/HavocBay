/**
 * S4389 - Rust Docks Chase Past (level rebuild).
 * One offer at the pavement front (-480, -152) starts a 150 s run: a real
 * stolen car and a real cop car race north on the x = -492 street, only
 * while the run is live. Tap to step only while the cars are level - a
 * level step pays PAY.petty; stepping while one car leads costs 10 s and
 * raises heat. Six level steps bank PAY.job and end the run. At rest only
 * the CHASE neon sign and one small ring show; the rest of the front
 * (merged level rail, props, sliding marker, pulsing lamp) appears for
 * the run. Lanes stay free: all dressing sits east of the kerb.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -480, CZ = -152;
const NEAR = 300;
const STOLEN_X = -495.2, COP_X = -488.8;
const START_Z = -280, COP_START_Z = -305, END_Z = 900;
const LEVEL_TOL = 4.5;
const STEP_R = 5, STEP_CD = 1.2;
const NEED_STEPS = 6;
const RUN_T = 150;
const RAIL_X = CX - 2.5, RAIL_HALF = 7.5;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class RustDocksChasePast implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private railMesh: THREE.Mesh | null = null;
  private lampMesh: THREE.Mesh | null = null;
  private lampMat: THREE.MeshStandardMaterial | null = null;
  private marker: InstHandle;
  private markerLevel = false;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private stolen: Vehicle | null = null;
  private cop: Vehicle | null = null;

  private live = false;
  private runT = 0;
  private runLeft = 0;
  private tickAcc = 0;
  private stepCd = 0;
  private levelSteps = 0;

  constructor(private game: Game) {
    (game as any).rustDocksChasePast = this;
    this.group.name = 'rust-docks-chase-past';
    this.runGroup.name = 'rust-docks-chase-past-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.build();
    this.marker = inst.add('orb', { x: RAIL_X, y: 1.6, z: CZ, scale: 0.35, color: 0x2fd8c8, owner: this.runGroup, visible: false });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.4, color: 0xffb23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
  }

  private build() {
    props.add(this.group, 'neon', { x: CX, y: 3.4, z: CZ + 0.6, rotY: -Math.PI / 2, text: 'CHASE', color: 0x2fd8c8 });
    props.add(this.runGroup, 'lamp', { x: CX - 0.5, z: CZ, color: 0xffd98a });
    props.add(this.runGroup, 'floodlight', { x: CX - 0.5, z: CZ + 6.5, rotY: Math.PI / 2, color: 0x2fd8c8 });
    props.add(this.runGroup, 'cones', { x: CX + 2.5, z: CZ - 2, rotY: Math.PI / 2, color: 0xff7722 });
    props.add(this.runGroup, 'crates', { x: CX + 2.5, z: CZ + 5.5, rotY: 0.3, color: 0x8a6a4a });
    props.add(this.runGroup, 'barrier', { x: CX - 1, z: CZ + 2, rotY: Math.PI / 2, color: 0xffb23f });
    this.buildRailing();
    this.lampMat = mats.unique({ color: 0x1a2a2a, emissive: 0x2fd8c8, emissiveIntensity: 1, roughness: 0.4 });
    this.lampMesh = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.35, 0.25), this.lampMat);
    this.lampMesh.position.set(CX - 0.5, 2.2, CZ + 0.6);
    this.lampMesh.rotation.y = -Math.PI / 2;
    this.lampMesh.castShadow = false;
    this.runGroup.add(this.lampMesh);
  }

  private buildRailing() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      parts.push(tint(new THREE.BoxGeometry(0.18, 1.1, 0.18), 0x8a6a4a).translate(RAIL_X, 0.55, CZ - RAIL_HALF + i * (RAIL_HALF * 2 / 4)));
      parts.push(tint(new THREE.BoxGeometry(0.14, 0.5, 0.14), 0x2fd8c8).translate(RAIL_X, 1.35, CZ - RAIL_HALF + i * (RAIL_HALF * 2 / 4)));
    }
    parts.push(tint(new THREE.BoxGeometry(0.14, 0.14, RAIL_HALF * 2 + 0.2), 0x9aa6ae).translate(RAIL_X, 1.05, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.14, 0.14, RAIL_HALF * 2 + 0.2), 0x9aa6ae).translate(RAIL_X, 0.55, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.12, 1.5, 3.4), 0x7a4a30).translate(RAIL_X - 0.15, 0.75, CZ));
    parts.push(tint(new THREE.BoxGeometry(0.2, 0.12, 3.6), 0xffb23f).translate(RAIL_X - 0.15, 1.55, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.railMesh = mesh;
    this.runGroup.add(mesh);
  }

  start() {
    if (this.disposed || this.live) return;
    this.beginRun();
  }

  stop() { this.endRun(); }

  busy(): boolean { return this.live; }

  private beginRun() {
    if (this.stolen || this.cop) this.endRun();
    try {
      const stolenKind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
      const copKind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
      this.stolen = this.game.spawnVehicle(stolenKind, new THREE.Vector3(STOLEN_X, 0.9, START_Z), 0, 0xd8121f);
      this.cop = this.game.spawnVehicle(copKind, new THREE.Vector3(COP_X, 0.9, COP_START_Z), 0, 0x2244cc);
    } catch { this.stolen = null; this.cop = null; return; }
    if (!this.stolen || !this.cop) { this.endRun(); return; }
    for (const v of [this.stolen, this.cop]) {
      v.driver = 'ai';
      v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
      v.headlightsOn = true;
    }
    this.cop.siren = true;
    this.live = true;
    this.runT = 0;
    this.runLeft = RUN_T;
    this.levelSteps = 0;
    this.stepCd = 0;
    this.tickAcc = 0;
    this.runGroup.visible = true;
    this.marker.setVisible(true);
    this.game.hud.toast('SIREN CHASE!', 'Step in only while the cars are level - 6 level steps bank the run');
  }

  private endRun() {
    if (!this.live && !this.stolen && !this.cop) return;
    for (const v of [this.stolen, this.cop]) {
      if (!v || v.destroyed || this.game.player.vehicle === v) continue;
      try { v.siren = false; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
    this.stolen = null; this.cop = null;
    this.live = false;
    this.runGroup.visible = false;
    this.marker.setVisible(false);
    this.setHud('');
  }

  private steerLane(v: Vehicle, laneX: number) {
    const dx = laneX - v.position.x, dz = 18;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
  }

  private driveTick() {
    const s = this.stolen, c = this.cop;
    if (!s || !c || s.destroyed || c.destroyed) { this.endRun(); return; }
    const top = 10.5;
    this.steerLane(s, STOLEN_X);
    s.input.throttle = Math.abs(s.speed) < top ? 0.9 : Math.abs(s.speed) > top + 1 ? -0.3 : 0.35;
    const desiredGap = 9 * Math.sin(this.runT * (Math.PI * 2 / 10));
    this.steerLane(c, COP_X);
    const err = (s.position.z - desiredGap) - c.position.z;
    c.input.throttle = err > 4 ? 1 : err < -4 ? -0.7 : Math.abs(c.speed) < Math.abs(s.speed) ? 0.6 : 0.15;
  }

  private isLevel(): boolean {
    if (!this.stolen || !this.cop || this.stolen.destroyed || this.cop.destroyed) return false;
    return Math.abs(this.stolen.position.z - this.cop.position.z) <= LEVEL_TOL;
  }

  private step() {
    if (!this.live || this.stepCd > 0) return;
    this.stepCd = STEP_CD;
    if (this.isLevel()) {
      this.levelSteps++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rust docks chase level step' });
      if (this.levelSteps >= NEED_STEPS) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'rust docks chase banked' });
        try { this.game.wanted?.addHeat(40); } catch { /* heat optional */ }
        this.game.hud.toast('CHASE BANKED!', `+${PAY.job} dollars - six level steps`);
        this.endRun();
        return;
      }
      this.game.hud.toast('LEVEL STEP!', `+${PAY.petty} dollars - ${this.levelSteps}/${NEED_STEPS} steps`);
    } else {
      this.runLeft = Math.max(0, this.runLeft - 10);
      try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
      this.game.hud.toast('MISSED LEVEL', 'One car ahead - 10 s off the run and heat rises');
      if (this.runLeft <= 0) this.endRun();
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
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    this.group.visible = camD2 <= NEAR * NEAR;
    if (camD2 > NEAR * NEAR) return;

    const p = this.game.player.position;
    const nearSpot = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < STEP_R * STEP_R;

    if (!this.live) {
      this.runGroup.visible = false;
      if (nearSpot && !this.game.player.vehicle && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'rust-docks-chase-past-start', x: CX, y: 1, z: CZ, r: STEP_R, priority: 6,
          label: `Start the chase run - ${RUN_T} s, step while cars are level`,
          act: () => this.beginRun(),
        });
        this.setHud('CHASE RUN - start the 150 s chase');
      } else {
        this.setHud('');
      }
      return;
    }
    this.runT += d;
    this.runLeft -= d;
    this.stepCd = Math.max(0, this.stepCd - d);
    this.game.frameBlips.push(this.blip);
    if (this.runLeft <= 0 || (this.stolen && this.stolen.position.z > END_Z && this.cop && this.cop.position.z > END_Z)) {
      this.endRun();
      return;
    }
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.driveTick();
    }
    const gap = this.stolen && this.cop ? this.stolen.position.z - this.cop.position.z : 0;
    const level = Math.abs(gap) <= LEVEL_TOL;
    if (level !== this.markerLevel) {
      this.markerLevel = level;
      this.marker.setColor(level ? 0x3cdc5a : 0xffb23f);
    }
    this.marker.set(RAIL_X, 1.6, CZ + Math.max(-1, Math.min(1, gap / 12)) * RAIL_HALF, 0.35);
    if (this.lampMat) this.lampMat.emissiveIntensity = level ? 2.2 + Math.sin(this.runT * 6) * 1.2 : 0.7 + Math.sin(this.runT * 3) * 0.3;
    if (nearSpot && !this.game.player.vehicle && !this.game.dead && this.stepCd <= 0) {
      (this.game as any).interact?.offer({
        id: 'rust-docks-chase-past-step', x: CX, y: 1, z: CZ, r: STEP_R, priority: 6,
        label: level ? `Step - cars level, +${PAY.petty} dollars (${this.levelSteps}/${NEED_STEPS})`
          : `Step - one car ahead, -10 s`,
        act: () => this.step(),
      });
    }
    this.setHud(nearSpot
      ? (level ? `CARS LEVEL - step, +${PAY.petty} (${this.levelSteps}/${NEED_STEPS})` : `CHASE LIVE - wait for level, ${Math.ceil(this.runLeft)} s`)
      : `CHASE - ${Math.ceil(this.runLeft)} s, ${this.levelSteps}/${NEED_STEPS} level steps`);
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible,
      runLeft: Math.max(0, Math.round(this.runLeft)),
      level: this.isLevel(), levelSteps: this.levelSteps,
      gap: this.stolen && this.cop ? Math.round(this.stolen.position.z - this.cop.position.z) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.endRun();
    this.hud?.remove();
    this.ring.remove();
    this.marker.remove();
    this.game.gfx.scene.remove(this.group);
    this.railMesh?.geometry.dispose();
    this.lampMesh?.geometry.dispose();
    this.lampMat?.dispose();
    delete (this.game as any).rustDocksChasePast;
  }
}
