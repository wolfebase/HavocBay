// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { steerTo } from '../ai/steerTo';

const CX = 464, CZ = -1182;
const NEAR = 300;
const N_S = CZ + 10, N_N = CZ + 58; // narrow section: -1172 .. -1124, one car wide
const FIN_Z = CZ + 72;
const RUN_S = 150, CYCLE = 6, NEED = 6, COOLDOWN = 2.2;
const GATE_X = CX - 3.3, GATE_Z = N_S - 2;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0, rz = 0, rx = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); parts.push(tint(flat(g), hex));
}

/** One-Lane Country Race: the rival is the gate. In the narrow stretch he
 *  drifts wide east and the inside (west) line opens - tap to take it while
 *  he slides. 6 clean takes bank PAY.job in 150 s; a straight-line take
 *  costs 10 s. Cars exist only while a run is live. */
export class OneLaneCountryRace implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private rival: Vehicle | null = null;
  private pacer: Vehicle | null = null;
  private bulb: THREE.Mesh | null = null;
  private gateMat = mats.unique({ color: 0xd8a020, emissive: 0xd8a020, emissiveIntensity: 1.2, roughness: 0.3 });
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private running = false;
  private left = RUN_S;
  private takes = 0;
  private cooldown = 0;
  private heatT = 0;
  private lastOpen = false;
  private ringSig = '';

  constructor(private game: Game) {
    (game as any).oneLaneCountryRace = this;
    this.group.name = 'one-lane-country-race';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: this.yAt(CX, CZ - 4) + 0.25, z: CZ - 4, scale: 1.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private yAt(x: number, z: number): number { return this.game.city?.heightAt(x, z) ?? 64.3; }
  private cycleT(): number { return ((this.game.time % CYCLE) + CYCLE) % CYCLE; }
  // 0 = straight down the middle, 1 = full east drift; gate opens past 0.6
  private driftVal(): number { return 0.5 - 0.5 * Math.cos((this.cycleT() / CYCLE) * Math.PI * 2); }
  private gateOpen(): boolean { return this.driftVal() > 0.6; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // country track: stone slabs, rust-red in the narrow stretch
    for (let z = CZ - 30; z < FIN_Z + 6; z += 12) {
      const zm = z + 6, y = this.yAt(CX, zm);
      const narrow = zm > N_S - 6 && zm < N_N + 6;
      part(parts, new THREE.BoxGeometry(narrow ? 4.6 : 9, 0.24, 12.4), narrow ? 0xb05a34 : 0xa68a64, CX, y + 0.1, zm);
      if (!narrow) {
        part(parts, new THREE.BoxGeometry(0.28, 0.3, 12.4), 0xd8c9a0, CX - 4.4, y + 0.14, zm);
        part(parts, new THREE.BoxGeometry(0.28, 0.3, 12.4), 0xd8c9a0, CX + 4.4, y + 0.14, zm);
      }
    }
    // timber race front / start gantry: stone footings, wood posts, gold trim
    const fy = this.yAt(CX, CZ);
    for (const sx of [-5.4, 5.4]) {
      part(parts, new THREE.BoxGeometry(1.1, 0.7, 1.1), 0x8d8578, CX + sx, fy + 0.35, CZ - 1.2);
      part(parts, new THREE.BoxGeometry(0.6, 4.8, 0.6), 0x8a5a34, CX + sx, fy + 2.9, CZ - 1.2);
      part(parts, new THREE.BoxGeometry(0.8, 0.4, 0.8), 0xd8a020, CX + sx, fy + 5.3, CZ - 1.2);
    }
    part(parts, new THREE.BoxGeometry(11.6, 1.9, 0.45), 0x4a3420, CX, fy + 4.1, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(11.6, 0.3, 0.5), 0xd8a020, CX, fy + 3.05, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(11.6, 0.3, 0.5), 0xd8a020, CX, fy + 5.15, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(11.9, 0.35, 1.0), 0x8a5a34, CX, fy + 5.6, CZ - 1.2);
    for (let i = -2; i <= 2; i++) part(parts, new THREE.BoxGeometry(0.5, 0.4, 0.9), 0x6b4426, CX + i * 2.2, fy + 5.95, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(9, 0.26, 1.4), 0xd8c9a0, CX, this.yAt(CX, CZ - 6) + 0.13, CZ - 6);
    part(parts, new THREE.BoxGeometry(9, 0.26, 1.4), 0xd8c9a0, CX, this.yAt(CX, FIN_Z) + 0.13, FIN_Z);
    // lane rail down the west edge of the narrow stretch (posts + timber rail)
    for (let z = N_S - 2; z <= N_N + 2; z += 6) {
      const y = this.yAt(CX - 4.9, z);
      part(parts, new THREE.BoxGeometry(0.35, 1.0, 0.35), 0x6b4426, CX - 4.9, y + 0.5, z);
      part(parts, new THREE.BoxGeometry(0.3, 0.18, 6.2), 0x8a5a34, CX - 4.9, y + 1.05, z + 3);
    }
    // gate lamp pole at the narrow mouth
    const ly = this.yAt(GATE_X - 1.3, GATE_Z);
    part(parts, new THREE.CylinderGeometry(0.12, 0.16, 3.4, 8), 0x39424a, GATE_X - 1.3, ly + 1.7, GATE_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    this.bulb = new THREE.Mesh(new THREE.SphereGeometry(0.45, 14, 10), this.gateMat);
    this.bulb.position.set(GATE_X - 1.3, ly + 3.6, GATE_Z);
    this.group.add(this.bulb);
    // six PropKit props: sign, stall, lamp, floodlight, desk, cones
    props.add(this.group, 'sign', { x: CX - 8.5, y: this.yAt(CX - 8.5, CZ - 2), z: CZ - 2, rotY: Math.PI / 2, text: 'ONELANE', color: 0xd8a020 });
    props.add(this.group, 'stall', { x: CX - 9.5, y: this.yAt(CX - 9.5, CZ - 6), z: CZ - 6, rotY: Math.PI / 2, text: 'DRIFT GATE', color: 0xb05a34 });
    props.add(this.group, 'lamp', { x: CX + 9.5, y: this.yAt(CX + 9.5, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'floodlight', { x: CX - 9.5, y: this.yAt(CX - 9.5, CZ - 12), z: CZ - 12, rotY: Math.PI / 2, color: 0xd8a020 });
    props.add(this.group, 'desk', { x: CX + 8.5, y: this.yAt(CX + 8.5, N_S - 2), z: N_S - 2, rotY: -Math.PI / 2, text: 'GATE' });
    props.add(this.group, 'cones', { x: CX - 5.2, y: this.yAt(CX - 5.2, N_S + 2), z: N_S + 2, rotY: Math.PI / 2, color: 0xd8a020 });
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      const v = this.game.spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sedan', new THREE.Vector3(x, this.yAt(x, z) + 0.9, z), yaw, color);
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v;
    } catch { return null; }
  }

  private dropCar(v: Vehicle | null): void {
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private spawnRival() {
    this.dropCar(this.rival);
    this.rival = this.spawnCar('race', CX + 2.8, CZ - 2, 0, 0x8a4de8);
    if (this.rival) { this.rival.driver = 'ai'; this.rival.input.handbrake = false; }
  }

  private spawnPacer() {
    this.dropCar(this.pacer);
    this.pacer = this.spawnCar('sports', CX + 3.6, CZ - 14, 0, 0xd8a020);
    if (this.pacer) { this.pacer.driver = 'ai'; this.pacer.input.handbrake = false; }
  }

  // rival lane: east outside, swinging west-to-east wide inside the narrow stretch
  private rivalLaneX(z: number): number {
    const dv = this.driftVal();
    if (z < N_S - 8 || z > N_N + 8) return CX + 2.8;
    const t = THREE.MathUtils.clamp((z - (N_S - 8)) / ((N_N + 8) - (N_S - 8)), 0, 1);
    return CX + 2.8 + (CX - 1.0 + dv * 4.2 - (CX + 2.8)) * t;
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'one-lane entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter`); return; }
    this.running = true; this.left = RUN_S; this.takes = 0; this.cooldown = 0; this.heatT = 0; this.ringSig = '';
    this.spawnRival(); this.spawnPacer();
    this.game.bus.emit('mission', { kind: 'start', id: 'one-lane-country-race', text: 'Take the inside line while the rival drifts - 6 clean takes' });
    this.game.hud.toast('ONE LANE RACE', 'Take the inside line while the rival drifts wide');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) });
  }

  stop() { this.endRun(false, 'Race over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    this.dropCar(this.rival); this.rival = null;
    this.dropCar(this.pacer); this.pacer = null;
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'one-lane-country-race' });
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean drift-gate takes' });
      this.game.hud.toast('DRIFT GATE BANKED', `6 clean takes - ${PAY.job} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'one-lane-country-race' });
      this.game.hud.toast('ONE LANE RACE', why);
    }
  }

  private take() {
    if (!this.running || this.cooldown > 0) return;
    if (this.gateOpen()) {
      this.takes++; this.cooldown = COOLDOWN;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, GATE_Z) });
      if (this.takes >= NEED) { this.endRun(true, ''); return; }
      this.game.hud.toast(`INSIDE LINE ${this.takes}/${NEED}`, 'Clean take - wait for the next drift');
    } else {
      this.left -= 10; this.cooldown = 1;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, GATE_Z) });
      this.game.hud.toast('STRAIGHT LINE', '-10 seconds - take it only while the rival drifts');
      if (this.left <= 0) this.endRun(false, 'Out of time');
    }
  }

  private driveCar(v: Vehicle | null, laneX: number, top: number, respawn: () => void) {
    if (!v || v.destroyed) { if (this.running) respawn(); return; }
    v.input.steer = steerTo(v, laneX, v.position.z + 14, 2.2);
    v.input.throttle = v.speed < top ? 0.85 : v.speed > top + 2 ? -0.4 : 0.25;
    v.input.handbrake = false;
    if (v.position.z > FIN_Z + 4) respawn();
  }

  private syncRing() {
    if (!this.ring) return;
    const open = this.gateOpen();
    const sig = `${this.running}|${open}`;
    if (sig === this.ringSig) return;
    this.ringSig = sig;
    if (this.running) this.ring.set(GATE_X, this.yAt(GATE_X, GATE_Z) + 0.25, GATE_Z, 1.5);
    else this.ring.set(CX, this.yAt(CX, CZ - 4) + 0.25, CZ - 4, 1.5);
    this.ring.setColor(open || !this.running ? 0xffd23f : 0xff5a4a);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const open = this.gateOpen();
    if (this.bulb) {
      this.bulb.scale.setScalar(1 + this.driftVal() * 0.18);
      if (open !== this.lastOpen) {
        this.lastOpen = open;
        this.gateMat.emissive.setHex(open ? 0xffd23f : 0xff5a4a);
        this.gateMat.color.setHex(open ? 0xffd23f : 0xff5a4a);
      }
      this.gateMat.emissiveIntensity = 1.1 + this.driftVal() * 0.9;
    }
    this.syncRing();
    if (!this.running) {
      this.setHud('');
      if (!this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
          (this.game as any).interact?.offer({
            id: 'one-lane-country-race', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ, r: 10, priority: 3,
            label: `One-Lane Race - ${PAY.petty} dollars entry, 6 drift-gate takes`,
            act: () => this.start(), vehicleOk: true,
          });
          this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip);
        }
      }
      return;
    }
    this.left -= d; this.cooldown = Math.max(0, this.cooldown - d); this.heatT = Math.max(0, this.heatT - d);
    if (this.game.dead || this.left <= 0) { this.endRun(false, 'Out of time'); return; }
    this.driveCar(this.rival, this.rivalLaneX(this.rival?.position.z ?? CZ), 10, () => this.spawnRival());
    this.driveCar(this.pacer, CX + 3.6, 7, () => this.spawnPacer());
    // player car pushed off the track raises heat
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && this.heatT <= 0 && pv.position.z > N_S - 8 && pv.position.z < N_N + 8 && Math.abs(pv.position.x - CX) > 5.5 && Math.abs(pv.speed) > 3) {
      this.heatT = 5; this.game.wanted.addHeat(35);
      this.game.hud.toast('OFF THE TRACK', 'Heat rising - get back on the line');
    }
    this.setHud(`DRIFT GATE ${this.takes}/${NEED} - ${Math.ceil(Math.max(0, this.left))}s - ${open ? 'GATE OPEN - TAKE IT' : 'RIVAL STRAIGHT'}`);
    this.blip.x = GATE_X; this.blip.z = GATE_Z; this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    if (!this.game.dead && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'one-lane-drift-gate', x: GATE_X, y: this.yAt(GATE_X, GATE_Z) + 1, z: GATE_Z, r: 12, priority: 5, vehicleOk: true,
        label: open ? `Take the inside line ${this.takes}/${NEED}` : `Wait for the drift ${this.takes}/${NEED}`,
        act: () => this.take(),
      });
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, takes: this.takes, left: Math.ceil(this.left), open: this.gateOpen() };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, 'Race over');
    this.dropCar(this.rival); this.rival = null;
    this.dropCar(this.pacer); this.pacer = null;
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.gateMat.dispose();
    delete (this.game as any).oneLaneCountryRace;
  }
}
