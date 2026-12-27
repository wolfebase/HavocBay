/**
 * S4398 - Rust Docks stack-lane race start. The lights are the rival:
 * the start lights run red, amber and green on their own, so you launch
 * on green only, not when you feel like it. Lane between the container
 * stacks at -586, 300, ground y 0. Auto-starts every 5 real minutes,
 * lasts 60-90 s; hold 1 s on green for PAY.petty, amber/red costs 10 s,
 * 6 clean launches pay PAY.job. Rival car only while live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -586, CZ = 300;
const NEAR = 300;
const HOLD_S = 1;
// Light cycle (seconds): red, amber, green, amber tail.
const RED_END = 1.2, AMBER_END = 2.2, GREEN_END = 4.4, CYCLE = 5.0;
const RUST = 0xb4502a, TEAL = 0x2fd8c8, DARK = 0x23262b, STEEL = 0x5a6470, SODIUM = 0xffb347, CONTAINER = 0x7a4a3a;

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class RustDocksStackLaneRaceStart implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private mergedMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 });
  private redMat = mats.uniqueBasic({ color: 0x550000 });
  private amberMat = mats.uniqueBasic({ color: 0x553300 });
  private greenMat = mats.uniqueBasic({ color: 0x004411 });
  private ped: CharacterModel | null = null;
  private rival: Vehicle | null = null;
  private groupShown = true;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#3cdc5a', size: 9 };
  private live = false;
  private startT = 0;
  private dur = 75;
  private nextStartAt = 0;
  private clean = 0;
  private lockoutUntil = 0;
  private hzAcc = 0;
  private phase: 'red' | 'amber' | 'green' = 'red';
  private disposed = false;

  constructor(private game: Game) {
    (game as any).rustDocksStackLaneRaceStart = this;
    this.group.name = 'rust-docks-stack-lane-race-start';
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6, rotY: Math.PI / 2, text: 'RACE', color: 0x3cdc5a });
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 5 });
    props.add(this.group, 'floodlight', { x: CX - 4, z: CZ + 5, rotY: Math.PI });
    this.ring = inst.add('ring', { x: CX - 9, y: 0.05, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group });
    this.buildSet();
    this.ped = new CharacterModel(MODELS.man);
    try { this.ped.applyLook(randomLook('gang', true, () => 0.41)); } catch { /* queued */ }
    this.ped.object.position.set(CX - 8, 0.85, CZ + 3.4);
    this.ped.object.rotation.y = -Math.PI / 2;
    this.ped.whenReady.then(() => this.ped?.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less */ }
    this.beginRace(); // lights cycling at once, so the show spot is alive
  }

  private part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    const t = geo.toNonIndexed();
    if (rx) t.rotateX(rx); if (ry) t.rotateY(ry); if (rz) t.rotateZ(rz);
    t.translate(x, y, z); parts.push(tint(t, hex));
  }

  private buildSet() {
    const parts: THREE.BufferGeometry[] = [];
    // Light gantry at the lane mouth (x = CX-9), spanning z, facing +x.
    this.part(parts, new THREE.BoxGeometry(0.35, 4.6, 0.35), CX - 9, 2.3, CZ - 4.6, STEEL);
    this.part(parts, new THREE.BoxGeometry(0.35, 4.6, 0.35), CX - 9, 2.3, CZ + 4.6, STEEL);
    this.part(parts, new THREE.BoxGeometry(0.4, 0.4, 9.6), CX - 9, 4.6, CZ, RUST);
    this.part(parts, new THREE.BoxGeometry(0.35, 1.1, 3.4), CX - 9, 3.9, CZ, DARK); // lamp board
    this.part(parts, new THREE.BoxGeometry(0.45, 0.1, 3.6), CX - 9, 3.35, CZ, SODIUM); // trim
    this.part(parts, new THREE.BoxGeometry(0.5, 0.6, 0.5), CX - 9, 0.3, CZ - 4.6, DARK);
    this.part(parts, new THREE.BoxGeometry(0.5, 0.6, 0.5), CX - 9, 0.3, CZ + 4.6, DARK);
    // Container stacks flanking the lane, with ridge and door lines.
    for (const [ox, oz, rotY] of [[-4, -8.2, 0], [-4, 8.2, 0]] as const) {
      this.part(parts, new THREE.BoxGeometry(7, 2.6, 2.6), CX + ox, 1.3, CZ + oz, CONTAINER, 0, rotY);
      this.part(parts, new THREE.BoxGeometry(7, 2.6, 2.6), CX + ox, 3.9, CZ + oz, RUST, 0, rotY);
      this.part(parts, new THREE.BoxGeometry(7.1, 0.25, 2.7), CX + ox, 5.25, CZ + oz, TEAL);
      for (let i = 0; i < 4; i++) this.part(parts, new THREE.BoxGeometry(0.15, 2.5, 0.15), CX + ox - 2.4 + i * 1.6, 1.3, CZ + oz + 1.35, DARK);
    }
    // Start-line strip down the lane.
    this.part(parts, new THREE.BoxGeometry(16, 0.06, 1.1), CX + 3, 0.03, CZ, SODIUM);
    this.part(parts, new THREE.BoxGeometry(16, 0.06, 0.25), CX + 3, 0.04, CZ - 1.6, TEAL);
    this.part(parts, new THREE.BoxGeometry(16, 0.06, 0.25), CX + 3, 0.04, CZ + 1.6, TEAL);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.mergedMat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Three lamp discs on the board front (+x face), z = -1.1 / 0 / +1.1.
    const discGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.12, 20);
    this.geos.push(discGeo);
    const mk = (mat: THREE.Material, dz: number) => {
      const m = new THREE.Mesh(discGeo, mat);
      m.rotation.z = Math.PI / 2;
      m.position.set(CX - 8.75, 3.9, CZ + dz);
      this.group.add(m);
    };
    mk(this.redMat, -1.1); mk(this.amberMat, 0); mk(this.greenMat, 1.1);
  }

  start() { if (!this.live && !this.disposed) this.beginRace(); }
  stop() { if (this.live) this.endRace(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private beginRace() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.startT = this.game.time;
    this.dur = 60 + Math.random() * 30;
    this.clean = 0;
    this.lockoutUntil = 0;
    this.hzAcc = 0;
    this.phase = 'red';
    try {
      const kinds = ['sports', 'muscle', 'race', 'sedan-sports'].filter((k) => k in VEHICLE_SPECS);
      const v = this.game.spawnVehicle(kinds[0] ?? 'sedan', new THREE.Vector3(CX + 5, 0.9, CZ), -Math.PI / 2, 0xd8342a);
      v.input.handbrake = true;
      v.input.throttle = 0;
      this.rival = v;
    } catch { this.rival = null; }
    this.game.hud.toast('STACK LANE RACE', 'Launch on green only - hold 1 s');
  }

  private endRace() {
    this.live = false;
    this.setHud('');
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) this.game.removeVehicle(this.rival);
    this.rival = null;
    this.nextStartAt = this.game.time + 300; // every 5 real minutes
  }

  private launch() {
    if (!this.live || this.disposed || this.game.time < this.lockoutUntil) return;
    if (this.phase === 'green') {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'green launch' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 });
      this.game.hud.toast('GREEN LAUNCH', `+${PAY.petty} dollars - ${this.clean}/6 clean`);
      if (this.clean >= 6) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean launches' });
        this.game.hud.toast('SIX CLEAN LAUNCHES', `+${PAY.job} dollars`);
        this.endRace();
      }
    } else {
      this.lockoutUntil = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.55 });
      this.game.hud.toast(this.phase === 'red' ? 'RED LIGHT' : 'AMBER', 'Early launch - 10 seconds off');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setLamps() {
    const on = (m: THREE.MeshBasicMaterial, lit: boolean, hex: number) => { m.color.setHex(lit ? hex : 0x332211); };
    on(this.redMat, this.phase === 'red', 0xff3020);
    on(this.amberMat, this.phase === 'amber', 0xffaa18);
    on(this.greenMat, this.phase === 'green', 0x2cff5a);
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (camFar) {
      const p = this.game.player.position;
      this.groupShown = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600;
      this.group.visible = this.groupShown;
      if (this.live && this.game.time - this.startT >= this.dur) this.endRace();
      return;
    }
    this.group.visible = true;
    this.groupShown = true;
    if (!this.live && this.game.time >= this.nextStartAt) this.beginRace();
    if (this.live && this.game.time - this.startT >= this.dur) { this.endRace(); return; }
    if (this.ped && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 14400) this.ped.update(d);
    if (!this.live) { this.setHud(''); this.phase = 'red'; this.setLamps(); return; }

    // Lights run on their own: cycle phase from elapsed live time.
    const cyc = (this.game.time - this.startT) % CYCLE;
    const prev = this.phase;
    this.phase = cyc < RED_END ? 'red' : cyc < AMBER_END || cyc >= GREEN_END ? 'amber' : 'green';
    if (this.phase !== prev) {
      this.setLamps();
      if (this.phase === 'green') (this.game as any).audio?.play('/assets/audio/kenney-digital-audio/whoosh_001.ogg', { volume: 0.35 });
    }
    // Rival revs on the line: throttle pulses, handbrake holds it still.
    if (this.rival && !this.rival.destroyed) {
      this.rival.input.handbrake = true;
      this.rival.input.throttle = this.phase === 'green' ? 0.25 : 0.55 + 0.3 * Math.sin(this.game.time * 18);
    }
    this.game.frameBlips.push(this.blip);
    // 10 Hz check only while live: HUD line.
    this.hzAcc += d;
    if (this.hzAcc >= 0.1) {
      this.hzAcc = 0;
      const p = this.game.player.position;
      const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625 && !this.game.player.vehicle && !this.game.dead;
      const left = Math.max(0, Math.ceil(this.dur - (this.game.time - this.startT)));
      if (this.game.time < this.lockoutUntil) this.setHud(`EARLY - ${Math.ceil(this.lockoutUntil - this.game.time)}s off - ${this.clean}/6 - ${left}s`);
      else if (near && this.phase === 'green') this.setHud(`GREEN - HOLD TO LAUNCH! ${this.clean}/6 - ${left}s`);
      else if (near) this.setHud(`${this.phase.toUpperCase()} - wait for green - ${this.clean}/6 - ${left}s`);
      else this.setHud('');
    }
    if (this.game.player.vehicle || this.game.dead) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 >= 625) return;
    (this.game as any).interact?.offer({
      id: 'rust-docks-stack-lane-race', x: CX, y: 1, z: CZ, r: 8, priority: 4, hold: HOLD_S,
      label: this.phase === 'green' ? `Hold - LAUNCH ON GREEN! ${this.clean}/6` : `Hold - launch on green (${this.phase}) ${this.clean}/6`,
      act: () => this.launch(),
    });
  }

  debug() {
    return {
      active: this.live, visible: this.groupShown, phase: this.phase, clean: this.clean,
      rival: !!this.rival, left: this.live ? Math.max(0, Math.round(this.dur - (this.game.time - this.startT))) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) this.game.removeVehicle(this.rival);
    this.rival = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.redMat.dispose(); this.amberMat.dispose(); this.greenMat.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).rustDocksStackLaneRaceStart;
  }
}
