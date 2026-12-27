/**
 * S358 - Rowing Club (it was on the storm canal until the canal got its walk-in buildings; now on the open sea off Sunset Shore,
 * between the Fortuna Bridge, x -410, and the Regatta, x > -60). A clubhouse on the beach, a start gantry at x = -381, a finish
 * banner at x = -71, lane buoys. Eight shells with crews of four train there. E at the clubhouse rents a shell for 15 dollars:
 * W strokes, A/D steers, hold E for a sprint (stamina drains; empty = half speed). Three crews race you over the 300 m:
 * 150-350 dollars by place, 75 s at most. E at the coach: a 5-minute coaching shift, signal 6 marked shells in order from the
 * beach (hold E 2 s level with each). Open 08:00-19:00, floodlight at dusk.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { crowd, dressPeople, type Crowd } from '../render/PeopleKit';
import { DRIVE } from '../render/PeoplePoses';
import { gear, NOWHERE, oarGeometry } from '../render/FolkGear';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';

const CZ = 638;
const START_X = -375, FINISH_X = -75, GATE_X = [-381, -71]; // checked: open water at least 0.8 m deep from x -385 to -65, z 628 to 648
const CLUB = { x: -310, z: 571 };
const COACH = { x: -300.5, z: 577 };
const SHELL_COUNT = 8;
const OPEN_FROM = 8, OPEN_TO = 19;
const RACE_LIMIT = 75;
const SHIRT = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2e8d5];
const SEAT_Y = 0.2, LOCK = 0.85, seatZ = (j: number) => -3.2 + j * 2.1; // seats and rowlocks in the boat, bow = +z
const LANE_Z = [CZ - 5.5, CZ - 2.5, CZ + 0.5, CZ + 3.5], RIVAL_LANE = [0, 1, 3]; // yours is the third

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class GrandCanalRowers implements System {
  static anchor = { x: CLUB.x, z: CLUB.z + 4.5, r: 260 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private restRing: InstHandle | null = null;
  private shells!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  // real crews (4 a boat, the last boat is the player's) with moving oars, see docs/COOKBOOK.md R25
  private folk!: Crowd; private crew!: Crowd; private boxCrew!: THREE.InstancedMesh; private oars!: THREE.InstancedMesh; private playerCrew!: THREE.Mesh; private playerStroke = 0;
  private hulls = Array.from({ length: SHELL_COUNT + 1 }, () => new THREE.Matrix4()); private strokes = new Float32Array(SHELL_COUNT + 1); private lock = new THREE.Vector3(); private yAxis = new THREE.Vector3();
  private playerShell!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = '';
  private lastHud = '';
  private hudT = 0;
  private announced = false;
  private wasVisible = false;
  private waterY = 0;
  private bankY = 0.18;
  private shellX = new Float32Array(SHELL_COUNT);
  private shellZ = new Float32Array(SHELL_COUNT);
  private shellDir = new Int8Array(SHELL_COUNT);
  private shellSpd = new Float32Array(SHELL_COUNT);
  private shellPhase = new Float32Array(SHELL_COUNT);
  private shellGroup = new Int8Array(SHELL_COUNT);
  private peopleX = new Float32Array(5);
  private peopleZ = new Float32Array(5);
  private peopleY = new Float32Array(5);
  private racing = false;
  private rx = START_X; private rz = CZ; private ryaw = Math.PI / 2; private speed = 0;
  private stamina = 1; private raceT = 0;
  private rivalX = new Float32Array(3); private rivalSpd = [6.3, 7, 7.6]; // steady W makes 6.8, with a well used sprint about 8
  private coaching = false; private coachT = 0; private coachIdx = 0; private holdT = 0; private order: number[] = [];
  private roller!: THREE.Mesh;
  private lampMat!: THREE.MeshStandardMaterial;
  private slipShell!: THREE.Mesh;
  private car: Vehicle | null = null;
  private rollerY = 1.4; private rollerDown = false; private cleanLaunches = 0;
  private launchWait = 0; private pendingLaunch = false; private slipT = -1;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color(); private feather = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);

  constructor(private game: Game) {
    (game as any).rowers = this;
    try { const w = game.city.waterLevel(START_X, CZ); if (typeof w === 'number' && Number.isFinite(w)) this.waterY = w; } catch { /* fallback y=0 */ }
    try { const b = game.city.heightAt(CLUB.x, CLUB.z); if (Number.isFinite(b)) this.bankY = b; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    for (let i = 0; i < SHELL_COUNT; i++) {
      this.shellGroup[i] = i % 4;
      this.shellX[i] = START_X + ((i * 53) % 300);
      this.shellZ[i] = LANE_Z[i % 4];
      this.shellDir[i] = i % 2 ? 1 : -1;
      this.shellSpd[i] = 3.4 + (i % 4) * 0.55;
      this.shellPhase[i] = i * 1.71;
    }
    this.runGroup.name = 'grand-canal-rowers-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.buildKit();
    this.buildShells();
    this.buildSlipway();
    props.add(this.group, 'sign', { x: CLUB.x, y: this.bankY, z: 559, rotY: Math.PI, text: 'ROWING', color: 0x26c6d9 });
    this.restRing = inst.add('ring', { x: CLUB.x, y: this.bankY + 0.08, z: 559, scale: 2.6, color: 0x26c6d9, owner: this.group });
    this.buildPeople();
    this.playerShell = new THREE.Mesh(this.shellGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.15 }));
    this.playerShell.name = 'rowers-player-shell';
    this.playerShell.visible = false;
    this.playerShell.frustumCulled = false;
    this.runGroup.add(this.playerShell);
    this.playerCrew = new THREE.Mesh(this.crewGeometry(), this.playerShell.material); this.playerCrew.name = 'rowers-player-crew'; this.playerCrew.frustumCulled = false; this.playerShell.add(this.playerCrew);
    this.flood = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.flood.position.set(CLUB.x, this.bankY + 7, CLUB.z + 8);
    this.runGroup.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.racing || this.coaching, visible: this.group.visible, shells: SHELL_COUNT,
      racing: this.racing, coaching: this.coaching, coachIdx: this.coachIdx,
      raceTime: +this.raceT.toFixed(1), stamina: +this.stamina.toFixed(2),
      x: +this.rx.toFixed(1), z: +this.rz.toFixed(1), waterY: +this.waterY.toFixed(2),
      open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2),
      rollerDown: this.rollerDown, cleanLaunches: this.cleanLaunches, launchWait: +this.launchWait.toFixed(1),
    };
  }

  busy() { return this.racing || this.coaching || this.launchWait > 0; }
  stop() { if (this.racing) this.endRace(0, 'Race called off'); if (this.coaching) this.endCoaching(0, 'Shift called off'); }
  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(CLUB.x - 10, 0.9, CLUB.z - 8.5), Math.PI / 2, 0x26c6d9);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
  }
  private runLive(): boolean { return this.racing || this.coaching || this.launchWait > 0 || this.slipT >= 0 || this.pendingLaunch; }
  dispose() {
    this.stop(); this.launchWait = 0; this.pendingLaunch = false; this.slipT = -1;
    this.runGroup.visible = false;
    this.removeCar(); this.restRing?.remove(); this.restRing = null;
    this.crew.dispose(); this.folk.dispose(); this.hint.remove(); this.hud.remove();
    this.lampMat?.dispose(); this.group.removeFromParent();
    this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    delete (this.game as any).rowers;
  }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }

  private shellGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.28, 0.28, 9.4, 10), 0, 0, 0, Math.PI / 2, 0, 0, 0xdfe6ee));
    parts.push(part(new THREE.SphereGeometry(0.3, 10, 8), 0, 0, 4.7, 0, 0, 0, 0xb03030));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.08, 0.5), 0, 0.34, 1.5, 0, 0, 0, 0x8a5a2b));
    for (let i = 0; i < 4; i++) { // outriggers with their rowlocks, foot boards
      const z = seatZ(i) - 0.5; parts.push(part(new THREE.BoxGeometry(LOCK * 2, 0.03, 0.05), 0, 0.3, z, 0, 0, 0, 0x8a919c), part(new THREE.BoxGeometry(0.34, 0.24, 0.03), 0, 0.3, z - 0.36, 0.7, 0, 0, 0x333a44));
      for (const s of [-1, 1]) parts.push(part(new THREE.BoxGeometry(0.05, 0.1, 0.05), s * LOCK, 0.33, z, 0, 0, 0, 0x333a44));
    }
    return mergeGeometries(parts, false)!;
  }

  /** the old box crew with its fixed oars: only until the real one is there */
  private crewGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const z = -3.2 + i * 2.1;
      parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 0.7, 8), 0, 0.5, z, 0, 0, 0, 0xf2c894));
      parts.push(part(new THREE.BoxGeometry(0.7, 0.35, 0.42), 0, 0.72, z, 0, 0, 0, 0xffffff));
      parts.push(part(new THREE.CylinderGeometry(0.04, 0.04, 3.2, 6), -1.7, 0.9, z, 0, 0, Math.PI / 2.4, 0x333a44));
      parts.push(part(new THREE.CylinderGeometry(0.04, 0.04, 3.2, 6), 1.7, 0.9, z, 0, 0, -Math.PI / 2.4, 0x333a44));
    }
    return mergeGeometries(parts, false)!;
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.bankY, wy = this.waterY;
    const shedX = CLUB.x, shedZ = CLUB.z;
    // weathered boathouse front facing south (toward the Show spot): whitewashed walls, coral trim, turquoise doors
    parts.push(part(new THREE.BoxGeometry(12, 4.2, 5.5), shedX, b + 2.1, shedZ, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(12.3, 0.35, 5.8), shedX, b + 0.18, shedZ, 0, 0, 0, 0x8a5a2b));
    parts.push(part(new THREE.BoxGeometry(12.3, 0.35, 5.8), shedX, b + 4.3, shedZ, 0, 0, 0, 0xff7a5c));
    parts.push(part(new THREE.BoxGeometry(12.8, 0.22, 6.4), shedX, b + 4.55, shedZ, 0, 0, 0, 0x5a3d26));
    parts.push(part(new THREE.BoxGeometry(12.8, 0.12, 6.4), shedX, b + 4.72, shedZ, 0, 0, 0, 0x26c6d9));
    for (const dx of [-4.5, -1.5, 1.5, 4.5]) parts.push(part(new THREE.BoxGeometry(2.4, 3.1, 0.22), shedX + dx, b + 1.65, shedZ - 2.78, 0, 0, 0, 0x26c6d9));
    for (const dx of [-4.5, -1.5, 1.5, 4.5]) parts.push(part(new THREE.BoxGeometry(2.4, 0.3, 0.26), shedX + dx, b + 3.3, shedZ - 2.78, 0, 0, 0, 0xff7a5c));
    for (const dx of [-5.4, 5.4]) parts.push(part(new THREE.BoxGeometry(0.5, 4.2, 0.3), shedX + dx, b + 2.1, shedZ - 2.8, 0, 0, 0, 0xff7a5c));
    parts.push(part(new THREE.BoxGeometry(4.6, 0.9, 0.18), shedX, b + 4.0, shedZ - 2.82, 0, 0, 0, 0x123a4a));
    parts.push(part(new THREE.BoxGeometry(12.2, 0.18, 0.2), shedX, b + 1.0, shedZ + 2.78, 0, 0, 0, 0x26c6d9));
    for (const dx of [-5.5, 5.5]) for (const dz of [-2.6, 2.6]) parts.push(part(new THREE.BoxGeometry(0.35, 4.6, 0.35), shedX + dx, b + 2.3, shedZ + dz, 0, 0, 0, 0x5a3d26));
    // shell rack on the east side: three uprights and rails holding turquoise shells
    for (const dz of [-1.2, 1.2]) parts.push(part(new THREE.BoxGeometry(0.3, 2.6, 0.3), shedX + 7.2, b + 1.3, shedZ + dz, 0, 0, 0, 0x5a3d26));
    for (const y of [0.9, 1.9, 2.5]) parts.push(part(new THREE.BoxGeometry(0.25, 0.22, 3.4), shedX + 7.2, b + y, shedZ, 0, 0, 0, 0xff7a5c));
    for (let i = 0; i < 3; i++) parts.push(part(new THREE.BoxGeometry(0.9, 0.14, 3.2), shedX + 7.2, b + 1.15 + i * 0.8, shedZ, 0, 0, 0, 0x26c6d9));
    // coral slipway on the west side, running north to the water, with side rails and roller posts
    parts.push(part(new THREE.BoxGeometry(3.4, 0.3, 22), shedX - 7.2, b + 0.22, shedZ + 9.5, -0.05, 0, 0, 0xff7a5c));
    for (const dx of [-1.75, 1.75]) parts.push(part(new THREE.BoxGeometry(0.3, 0.5, 22), shedX - 7.2 + dx, b + 0.55, shedZ + 9.5, -0.05, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(0.35, 1.6, 0.35), shedX - 8.9, b + 0.8, shedZ + 19.5, 0, 0, 0, 0x5a3d26));
    parts.push(part(new THREE.BoxGeometry(0.35, 1.6, 0.35), shedX - 5.5, b + 0.8, shedZ + 19.5, 0, 0, 0, 0x5a3d26));
    for (let i = 0; i < 4; i++) {
      const x = START_X + 5 + i * 97;
      parts.push(part(new THREE.BoxGeometry(0.25, 2.6, 0.25), x, wy + 1.3, CZ + 9.5, 0, 0, 0, 0xffd23e));
      parts.push(part(new THREE.BoxGeometry(0.25, 2.6, 0.25), x, wy + 1.3, CZ - 9.5, 0, 0, 0, 0xffd23e));
      parts.push(part(new THREE.BoxGeometry(0.25, 0.25, 19), x, wy + 2.6, CZ, 0, 0, 0, 0xffd23e));
      parts.push(part(new THREE.SphereGeometry(0.45, 10, 8), x, wy + 0.2, CZ - 7.5, 0, 0, 0, 0xff7a1a));
      parts.push(part(new THREE.SphereGeometry(0.45, 10, 8), x, wy + 0.2, CZ + 7.5, 0, 0, 0, 0x26c6d9));
    }
    for (const gx of GATE_X) {
      parts.push(part(new THREE.BoxGeometry(0.4, 9, 0.4), gx, wy + 2.5, CZ + 10, 0, 0, 0, 0x333a44));
      parts.push(part(new THREE.BoxGeometry(0.4, 9, 0.4), gx, wy + 2.5, CZ - 10, 0, 0, 0, 0x333a44));
      parts.push(part(new THREE.BoxGeometry(0.4, 0.4, 20.4), gx, wy + 7, CZ, 0, 0, 0, 0xffb400));
      parts.push(part(new THREE.BoxGeometry(0.35, 0.5, 2.2), gx, wy + 6.3, CZ + 9.4, 0, 0, 0, 0xffe9b0));
      parts.push(part(new THREE.BoxGeometry(0.35, 0.5, 2.2), gx, wy + 6.3, CZ - 9.4, 0, 0, 0, 0xffe9b0));
      if (gx === GATE_X[1]) parts.push(part(new THREE.BoxGeometry(0.2, 1.6, 20), gx, wy + 5.9, CZ, 0, 0, 0, 0xff4757));
    }
    for (const x of [CLUB.x - 7.5, CLUB.x + 7.5]) {
      parts.push(part(new THREE.BoxGeometry(1.4, 0.9, 0.7), x, b + 0.45, CLUB.z + 1.8, 0, 0, 0, 0x9aa2ab));
      parts.push(part(new THREE.BoxGeometry(0.4, 1.4, 0.4), x, b + 0.7, CLUB.z + 1.2, 0, 0, 0, 0x333a44));
    }
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
    kit.name = 'rowers-kit';
    this.runGroup.add(kit);
  }

  private buildSlipway() {
    // one unique emissive material shared by the slipway roller and the shell lamps
    this.lampMat = mats.unique({ color: 0x0b2b30, emissive: 0xff7a5c, emissiveIntensity: 0.4, roughness: 0.4, metalness: 0.4 });
    const geo = new THREE.CylinderGeometry(0.45, 0.45, 3.4, 14); geo.rotateZ(Math.PI / 2);
    this.roller = new THREE.Mesh(geo, this.lampMat);
    this.roller.name = 'rowers-slipway-roller';
    this.roller.position.set(CLUB.x - 7.2, this.bankY + 1.4, CLUB.z + 19.5);
    this.roller.castShadow = false;
    this.runGroup.add(this.roller);
    const lampGeo = new THREE.SphereGeometry(0.18, 10, 8);
    for (const [x, z, y] of [[CLUB.x - 5.4, CLUB.z - 2.9, this.bankY + 3.9], [CLUB.x + 5.4, CLUB.z - 2.9, this.bankY + 3.9], [CLUB.x + 7.2, CLUB.z - 1.2, this.bankY + 2.9], [CLUB.x - 7.2, CLUB.z + 19.5, this.bankY + 1.9]] as const) {
      const lamp = new THREE.Mesh(lampGeo, this.lampMat); lamp.position.set(x, y, z); lamp.castShadow = false; this.runGroup.add(lamp);
    }
    this.slipShell = new THREE.Mesh(this.shellGeometry(), this.shells.material);
    this.slipShell.name = 'rowers-slip-shell'; this.slipShell.visible = false; this.slipShell.frustumCulled = false;
    this.runGroup.add(this.slipShell);
    // at most 6 PropKit props, all on the south (beach) side of the clubhouse
        props.add(this.runGroup, 'lamp', { x: CLUB.x + 5, y: this.bankY, z: CLUB.z - 5, color: 0xffd98a });
    props.add(this.runGroup, 'stall', { x: CLUB.x - 9, y: this.bankY, z: CLUB.z - 5, rotY: Math.PI, text: 'SHELL RENT', color: 0xff7a5c });
    props.add(this.runGroup, 'desk', { x: CLUB.x + 2, y: this.bankY, z: CLUB.z - 5, rotY: Math.PI, text: 'RENT', color: 0x26c6d9 });
    props.add(this.runGroup, 'barrels', { x: CLUB.x - 8, y: this.bankY, z: CLUB.z - 7.5, color: 0xff7a5c });
    props.add(this.runGroup, 'cones', { x: CLUB.x - 3, y: this.bankY, z: CLUB.z - 7.5, color: 0xff7a1a });
  }

  private buildShells() {
    this.shells = new THREE.InstancedMesh(this.shellGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.15 }), SHELL_COUNT);
    this.shells.name = 'rowers-shells';
    this.shells.frustumCulled = false;
    this.shells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SHELL_COUNT; i++) {
      this.tmp.setHex(SHIRT[i % SHIRT.length]);
      this.shells.setColorAt(i, this.tmp);
    }
    if (this.shells.instanceColor) this.shells.instanceColor.needsUpdate = true;
    this.runGroup.add(this.shells);
    this.boxCrew = new THREE.InstancedMesh(this.crewGeometry(), this.shells.material, SHELL_COUNT); this.boxCrew.name = 'rowers-crew'; this.boxCrew.frustumCulled = false; this.boxCrew.instanceMatrix = this.shells.instanceMatrix; this.boxCrew.instanceColor = this.shells.instanceColor; this.runGroup.add(this.boxCrew);
    const boats = SHELL_COUNT + 1;
    this.crew = crowd('casual', boats * 4, { owner: this.runGroup, act: 'row', still: () => true, sport: true, look: (i) => ({ bag: null, top: SHIRT[(i >> 2) % SHIRT.length], sleeves: 'none', legs: 'shorts', bottom: 0x1c2440, dress: false, jacket: null, hat: null, kit: true }) });
    this.oars = gear(oarGeometry(), boats * 8, this.runGroup, 'rowers-oars', (i) => SHIRT[(i >> 3) % SHIRT.length]);
    this.crew.after = () => this.placeOars();
  }

  /** boat b with its hull matrix: four rowers, looking at the stern, k = where in the stroke */
  private placeCrew(b: number, hull: THREE.Matrix4, yaw: number, k: number) {
    this.hulls[b].copy(hull); this.strokes[b] = k;
    for (let j = 0; j < 4; j++) { const p = this.lock.set(0, SEAT_Y, seatZ(j)).applyMatrix4(hull), i = b * 4 + j; this.crew.setAt(i, p.x, p.y, p.z, yaw + Math.PI); this.crew.beat(i, k); }
  }
  /** each oar from a fist through its rowlock; turned flat on the way back */
  private placeOars() {
    for (let i = 0; i < this.crew.count; i++) for (let s = 0; s < 2; s++) {
      const n = i * 2 + s, b = i >> 2; if (!this.crew.hand(i, this.mat, s ? 2 : 1)) { this.oars.setMatrixAt(n, NOWHERE); continue; }
      this.pos.setFromMatrixPosition(this.mat); this.lock.set(s ? LOCK : -LOCK, 0.33, seatZ(i & 3) - 0.5).applyMatrix4(this.hulls[b]); // looking back, their left is the boat's right
      this.mat.lookAt(this.lock, this.pos, this.yAxis.set(0, 1, 0)); // z from the fist to the lock
      this.quat.setFromRotationMatrix(this.mat); const k = this.strokes[b]; if (k > DRIVE + 0.03 && k < 0.95) this.quat.multiply(this.feather);
      this.oars.setMatrixAt(n, this.mat.compose(this.pos, this.quat, this.scl.set(1, 1, 1)));
    }
    this.oars.instanceMatrix.needsUpdate = true;
  }

  private buildPeople() {
    const spots = [COACH.x, COACH.z, CLUB.x - 5, CLUB.z + 6, CLUB.x + 3.5, CLUB.z + 7.5, CLUB.x - 3.2, CLUB.z + 7.5, CLUB.x + 5, CLUB.z + 9, CLUB.x - 6.5, CLUB.z + 8];
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 5);
    this.people.name = 'rowers-people';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 5; i++) {
      this.peopleX[i] = spots[i * 2]; this.peopleZ[i] = spots[i * 2 + 1]; const y = this.game.city.heightAt(this.peopleX[i], this.peopleZ[i]); this.peopleY[i] = Number.isFinite(y) ? y : this.bankY;
      this.tmp.setHex(SHIRT[(i + 2) % SHIRT.length]);
      this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.runGroup.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.runGroup, act: (i) => i === 0 ? 'talk' : i % 2 ? 'cheer' : 'clap', look: (i) => i === 0 ? { top: 0xf2f2ee, jacket: 0x2456d6, hat: 'cap', hatColor: 0x2456d6, dress: false } : {} });
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private startRace() {
    const g = this.game, p = g.player;
    if (p.cash < 15) { g.bus.emit('toast', { big: 'SHELL RENTAL', small: 'A 15 dollar rental is needed' }); return; }
    g.bus.emit('cash', { amount: -15, reason: 'Shell rental' }); g.bus.emit('mission', { kind: 'start', id: 'rowing-club', text: 'Row 300 m: beat the three crews' });
    this.ensureCar();
    const penalty = !this.rollerDown;
    if (!penalty) this.bankClean();
    this.racing = true; this.rx = START_X; this.rz = LANE_Z[2]; this.ryaw = Math.PI / 2;
    this.speed = 0; this.stamina = 1; this.raceT = penalty ? 10 : 0;
    for (let i = 0; i < 3; i++) { this.rivalX[i] = START_X + (penalty ? this.rivalSpd[i] * 10 : 0); this.shellZ[i] = LANE_Z[RIVAL_LANE[i]]; this.shellDir[i] = 1; }
    p.frozen = true; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.rx, this.waterY + 0.5, this.rz));
    p.facing = this.ryaw;
    this.playerShell.visible = true;
    g.bus.emit('toast', { big: 'THE 300 M RACE', small: penalty ? 'Roller was up: 10 s slip penalty · W stroke · A/D steer' : 'Clean launch · W stroke · A/D steer · hold E sprint' });
  }

  private endRace(pay: number, reason: string) {
    const g = this.game, p = g.player;
    this.racing = false; this.playerShell.visible = false; this.hud.style.opacity = '0'; this.removeCar();
    for (let i = 0; i < 3; i++) this.shellZ[i] = LANE_Z[i];
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(CLUB.x, this.bankY + 0.2, CLUB.z + 5));
    p.facing = Math.PI;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Regatta finish' });
    g.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'rowing-club', text: reason });
    g.bus.emit('toast', { big: 'OFF THE WATER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private startCoaching() {
    const g = this.game;
    if (this.coaching) return;
    g.bus.emit('mission', { kind: 'start', id: 'rowing-club', text: 'Coaching shift: signal 6 shells' });
    this.ensureCar();
    this.coaching = true; this.coachT = 0; this.coachIdx = 0; this.holdT = 0;
    this.order = [0, 1, 2, 3, 4, 5].sort((a, b) => this.shellX[a] - this.shellX[b]); // along the beach, from the nearer end
    const px = g.player.position.x; if (Math.abs(px - this.shellX[this.order[5]]) < Math.abs(px - this.shellX[this.order[0]])) this.order.reverse();
    g.bus.emit('toast', { big: 'COACHING SHIFT', small: 'Walk along the beach until you are level with the marked shell, then hold E for 2 s' });
  }

  private endCoaching(pay: number, reason: string) {
    const g = this.game;
    this.coaching = false; this.hud.style.opacity = '0'; this.removeCar();
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Coaching shift' });
    g.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'rowing-club', text: reason });
    g.bus.emit('toast', { big: 'COACHING DONE', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateShells(dt: number, t: number) {
    for (let i = 0; i < SHELL_COUNT; i++) {
      if (this.racing && i >= 3) { this.shells.setMatrixAt(i, NOWHERE); continue; } // the lanes are clear for the race
      if (this.racing) this.shellX[i] = this.rivalX[i];
      else {
        this.shellX[i] += this.shellDir[i] * (3.4 + this.shellGroup[i] * 0.55) * dt;
        if (this.shellX[i] > FINISH_X + 10) { this.shellX[i] = FINISH_X + 10; this.shellDir[i] = -1; }
        if (this.shellX[i] < START_X - 10) { this.shellX[i] = START_X - 10; this.shellDir[i] = 1; }
      }
      const bob = Math.sin(t * 1.6 + this.shellPhase[i]) * 0.12;
      const rock = Math.sin(t * 2.3 + this.shellPhase[i] * 1.7) * 0.06;
      this.euler.set(rock, this.shellDir[i] > 0 ? Math.PI / 2 : -Math.PI / 2, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.shellX[i], this.waterY + 0.15 + bob, this.shellZ[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.shells.setMatrixAt(i, this.mat); this.placeCrew(i, this.mat, this.shellDir[i] > 0 ? Math.PI / 2 : -Math.PI / 2, dt > 0 ? t / 2.3 + this.shellPhase[i] * 0.21 : 0.7); // waiting for the coach: oars out of the water
    }
    this.shells.instanceMatrix.needsUpdate = true;
  }

  private updatePeople(t: number, active: boolean) {
    for (let i = 0; i < 5; i++) {
      const sway = active ? Math.sin(t * 2 + i * 1.3) * 0.5 : 0;
      const yaw = i === 0 ? -1.2 : (i % 2 ? 0.4 : -0.4) + sway * 0.2; // the coach to who comes from the club, the others look out to sea
      this.euler.set(0, yaw, 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.peopleX[i], this.peopleY[i] + (active ? Math.abs(Math.sin(t * 3 + i)) * 0.04 : 0), this.peopleZ[i]);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private updateRoller(dt: number) {
    this.rollerDown = (this.game.time % 12) < 7; // 7 s down, 5 s up
    const target = this.rollerDown ? this.bankY + 0.45 : this.bankY + 1.45;
    this.rollerY += (target - this.rollerY) * Math.min(1, dt * 3.5);
    this.roller.position.y = this.rollerY;
    if (this.rollerDown) this.roller.rotation.x += dt * 2.2;
    this.lampMat.emissive.setHex(this.rollerDown ? 0x26c6d9 : 0xff7a5c);
    this.lampMat.emissiveIntensity = this.rollerDown ? 1.5 + Math.sin(this.game.time * 6) * 0.35 : 0.4;
  }

  private bankClean() {
    this.cleanLaunches++;
    this.game.bus.emit('toast', { big: `CLEAN LAUNCH ${this.cleanLaunches}/3`, small: this.cleanLaunches >= 3 ? 'Club banked!' : 'Launch on the roller drop' });
    if (this.cleanLaunches >= 3) {
      this.cleanLaunches = 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'Sunset Shore slip launches' });
      this.game.bus.emit('toast', { big: 'SLIP LAUNCHES BANKED', small: `+${PAY.job} dollars` });
    }
  }

  private trySlipLaunch() {
    const g = this.game;
    if (this.racing || this.coaching || this.launchWait > 0 || this.slipT >= 0) return;
    if (g.player.cash < 15) { g.bus.emit('toast', { big: 'SHELL RENTAL', small: 'A 15 dollar rental is needed' }); return; }
    g.bus.emit('cash', { amount: -15, reason: 'Shell rental' });
    this.ensureCar();
    if (this.rollerDown) { this.bankClean(); this.slipT = 0; }
    else { this.launchWait = 10; this.pendingLaunch = true; g.bus.emit('toast', { big: 'ROLLER UP', small: 'Launch held 10 s - wait for the drop' }); }
  }

  private updateSlip(dt: number) {
    if (this.launchWait > 0) {
      this.launchWait -= dt;
      if (this.launchWait <= 0 && this.pendingLaunch) { this.pendingLaunch = false; this.slipT = 0; this.game.bus.emit('toast', { big: 'HELD LAUNCH', small: 'The shell slides down - not clean' }); }
    }
    if (this.slipT < 0) return;
    this.slipT += dt / 2.5;
    if (this.slipT >= 1) { this.slipT = -1; this.slipShell.visible = false; this.removeCar(); return; }
    this.slipShell.visible = true;
    this.slipShell.position.set(CLUB.x - 7.2, this.bankY + 0.35 - this.slipT * 0.25 + Math.sin(this.game.time * 5) * 0.02, CLUB.z - 4 + this.slipT * 22);
    this.slipShell.rotation.set(0, 0, 0);
  }

  private updateRace(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRace(0, 'Session over'); return; }
    this.raceT += dt;
    if (this.raceT >= RACE_LIMIT) { this.endRace(0, 'Out of time — row with W, the crews do not wait'); return; }
    for (let i = 0; i < 3; i++) this.rivalX[i] += this.rivalSpd[i] * (1 + 0.08 * Math.sin(this.raceT * 0.7 + i * 2)) * dt;
    const sprint = inp.down('KeyE');
    if (sprint) this.stamina = Math.max(0, this.stamina - dt / 22);
    else this.stamina = Math.min(1, this.stamina + dt / 30);
    let target = inp.down('KeyW') ? (this.stamina > 0 ? 6.8 : 3.4) : inp.down('KeyS') ? 1.5 : 3.2;
    if (sprint && this.stamina > 0 && inp.down('KeyW')) target = 9.2;
    this.speed += (target - this.speed) * Math.min(1, 1.6 * dt);
    const turn = inp.axis('KeyA', 'KeyD');
    this.rx += Math.sin(this.ryaw) * this.speed * dt;
    this.rz += Math.cos(this.ryaw) * this.speed * dt;
    this.rz += turn * 3.2 * dt;
    this.rz = THREE.MathUtils.clamp(this.rz, CZ - 7, CZ + 7); this.rx = THREE.MathUtils.clamp(this.rx, START_X - 10, FINISH_X + 10);
    this.ryaw = Math.PI / 2 + THREE.MathUtils.clamp((this.rz - CZ) * 0.02, -0.3, 0.3);
    const bob = Math.sin(g.time * 2.2) * 0.1;
    p.teleport(new THREE.Vector3(this.rx, this.waterY + 0.5 + bob, this.rz));
    p.facing = this.ryaw;
    this.playerShell.position.set(this.rx, this.waterY + 0.15 + bob, this.rz);
    this.playerShell.rotation.set(Math.sin(g.time * 2.3) * 0.05, this.ryaw, 0);
    this.playerStroke = (this.playerStroke + dt * (0.18 + this.speed * 0.055)) % 1; this.playerShell.updateMatrix(); this.placeCrew(SHELL_COUNT, this.playerShell.matrix, this.ryaw, this.playerStroke);
    let place = 1;
    for (let i = 0; i < 3; i++) if (this.rivalX[i] > this.rx) place++;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(RACE_LIMIT - this.raceT));
      const line = `PLACE ${place}/4  ·  ${Math.floor(this.speed * 10) / 10} m/s  ·  ${Math.max(0, Math.ceil(FINISH_X - this.rx))} m to go\nSTAMINA ${Math.round(this.stamina * 100)}%  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${sprint ? '\nSPRINTING' : '\nW stroke · A/D steer · hold E sprint'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
    if (this.rx >= FINISH_X) {
      const pay = place === 1 ? 350 : place === 2 ? 280 : place === 3 ? 210 : 150;
      this.endRace(pay, `Finished ${place}${place === 1 ? 'st' : place === 2 ? 'nd' : place === 3 ? 'rd' : 'th'} of 4`);
    }
  }

  /** where the marked shell is, for who walks along the beach looking at the sea */
  private coachWay(): string {
    const d = this.shellX[this.order[this.coachIdx] ?? 0] - this.game.player.position.x;
    return Math.abs(d) < 7 ? 'you are there' : `${Math.round(Math.abs(d))} m to the ${d > 0 ? 'east' : 'west'}`;
  }

  private updateCoaching(dt: number) {
    const g = this.game, p = g.player.position;
    this.coachT += dt;
    if (this.coachT >= 300) { this.endCoaching(0, 'Shift over'); return; }
    let signaled = false;
    if (this.coachIdx < 6) {
      const n = this.order[this.coachIdx], shell = this.shellX[n];
      g.frameBlips.push({ x: shell, z: this.shellZ[n], color: '#ffd23e', size: 2.4 });
      if (Math.abs(p.x - shell) < 7 && Math.abs(p.z - this.shellZ[n]) < 70 && g.input.down('KeyE')) {
        this.holdT += dt;
        if (this.holdT >= 2) {
          this.coachIdx++; this.holdT = 0; signaled = true;
          g.bus.emit('toast', { big: `SHELL ${this.coachIdx}/6 SIGNALLED`, small: this.coachIdx < 6 ? 'Next shell is marked — head to it' : 'All shells signalled!' });
        }
      } else this.holdT = 0;
      if (this.coachIdx >= 6) {
        const pay = this.coachT < 150 ? 250 : 200;
        this.endCoaching(pay, `All 6 shells signalled in ${Math.floor(this.coachT)} s`);
        return;
      }
    }
    const left = Math.max(0, Math.ceil(300 - this.coachT));
    const line = `COACHING ${this.coachIdx}/6  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left\n${this.holdT > 0 ? `SIGNAL HOLD ${Math.round(this.holdT * 50)}%` : `Hold E for 2 s level with the marked shell - ${this.coachWay()}`}`;
    if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    this.hud.style.opacity = '1';
    void signaled;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CLUB.x, p.z - CLUB.z) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'ROWING CLUB', small: 'Rent a shell at the clubhouse on the beach, race the 300 m course' });
    }
    this.runGroup.visible = this.runLive();
    if (!near && !this.racing && !this.coaching) return;
    if (near) this.updateRoller(dt);
    if (this.runLive()) this.updateSlip(dt);
    if (near) {
      g.frameBlips.push({ x: CLUB.x, z: CLUB.z + 4.5, color: '#ffb400', size: 1.4 });
      g.frameBlips.push({ x: COACH.x, z: COACH.z, color: '#26c6d9', size: 1.1 });
      g.frameBlips.push({ x: FINISH_X, z: CZ, color: '#ff4757', size: 1.2 });
    }
    this.flood.intensity = g.gfx.night * 70 + (this.isOpen() && g.gfx.timeOfDay >= 17 ? 25 : 0);
    const open = this.isOpen(), real = this.crew.ready;
    this.oars.visible = real; this.boxCrew.visible = !real && open; this.playerCrew.visible = !real;
    for (let i = 0; i < this.crew.count; i++) this.crew.setVisible(i, i < SHELL_COUNT * 4 ? open && (!this.racing || i < 12) : this.racing); // at night the boats lie empty
    if (this.racing) { this.updateRace(dt); if (this.racing) { this.updateShells(dt, g.time); return; } }
    if (this.coaching) { this.updateCoaching(dt); this.updateShells(0, g.time); this.updatePeople(g.time, true); return; }
    // At rest only the ROWING sign and ring show: shells, crews and the clubhouse stay hidden until a run is live.
    if (!open) {
      if (near && !g.player.vehicle && !g.dead) this.setHint(Math.hypot(p.x - CLUB.x, p.z - CLUB.z) > 14 ? '' : 'ROWING CLUB CLOSED — 08:00 to 19:00');
      return;
    }
    if (!g.player.vehicle && !g.dead && Math.hypot(p.x - CLUB.x, p.z - CLUB.z) < 22) {
      this.setHint(this.rollerDown ? 'SLIPWAY ROLLER DOWN - launch on the drop' : 'SLIPWAY ROLLER UP - wait for the drop');
    } else this.setHint('');
    if (!g.player.vehicle && !g.dead) {
      if (Math.hypot(p.x - (CLUB.x - 7.2), p.z - (CLUB.z + 9.5)) < 4.5) (g as any).interact?.offer?.({ id: 'rowers-slip', x: CLUB.x - 7.2, y: this.bankY + 1.2, z: CLUB.z + 9.5, r: 4.5, priority: 5, label: this.rollerDown ? 'Slip launch - roller down - 15 dollars' : 'Slip launch - roller up, 10 s wait - 15 dollars', act: () => this.trySlipLaunch() });
      else if (Math.hypot(p.x - CLUB.x, p.z - (CLUB.z + 4.5)) < 4) (g as any).interact?.offer?.({ id: 'rowers-rent', x: CLUB.x, y: this.bankY + 1.2, z: CLUB.z + 4.5, r: 4, priority: 4, label: this.rollerDown ? 'Rent a rowing shell and race 300 m - 15 dollars' : 'Rent a rowing shell - roller up, 10 s penalty - 15 dollars', act: () => this.startRace() });
      else if (Math.hypot(p.x - COACH.x, p.z - COACH.z) < 3.5) (g as any).interact?.offer?.({ id: 'rowers-coach', x: COACH.x, y: this.bankY + 1.2, z: COACH.z, r: 3.5, priority: 4, label: 'Start a coaching shift - 5 min', act: () => this.startCoaching() });
    }
  }
}
