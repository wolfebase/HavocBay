/**
 * S2227/S2495/S2607 - Bait Car Reacts: it knows you are watching, and it feints.
 * Day (11:00-19:00) on the gentle east slope at (1400, -200). One bait car
 * parks at a blip ring until a pursuer gets within 30 m, then pulls away and
 * drives the open 80 m circuit, stopping only back at its home ring; a chaser
 * car trails it. Tail it inside 15 m and
 * it spots you: it reverses its route, bursts away, adds 10 heat and costs
 * 10 s. Cut across in FRONT of it instead - get within 9 m ahead - to cut it
 * off. Four cut-offs in 5 minutes pays PAY.big.
 * Feints: approaching a corner it slows for a 1 s windup - brake light on,
 * headlights flashing - then dips toward the mirrored (fake) turn, then breaks
 * fast to the real next corner. Commit to the first dip and you miss; wait
 * for the brake light, watch the break, cut off the real line.
 * 1 bait car, 1 chaser, 1 ring batch, 1 blip, reaction check 1 Hz in a run.
 * Show spot: 1400,79,-200,12,1412,79,-200.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1400, CZ = -200; // anchor / slope centre
const SX = 1412, SZ = -200; // start dressing, 12 m east of the anchor
const NEAR = 300;
const DURATION = 300; // 5 minutes
const COUNT = 4;
const CUTOFF_R = 9;
const TAIL_R = 15;
const SUSPECT_R = 30;
const COOLDOWN = 15;
const FEINT_R = 24; // start a feint this far before a corner
const FEINT_CD = 9;
const FEINT_LEAD = 14; // metres the fake dip aims past the corner
const WPS: readonly (readonly [number, number])[] = [
  [1360, -240], [1440, -240], [1440, -160], [1360, -160],
];
const _m = new THREE.Matrix4();
const _col = new THREE.Color();
const _bp = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

interface FB { mesh: THREE.Mesh; x: number; z: number; yaw: number }

export class BaitCarReacts implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private rings!: InstBatch; // 0 start, 1-4 spawn markers, 5 bait tracker
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private openFlag = false;
  private cutoffs = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private runs = 0;
  private bait: Vehicle | null = null;
  private chaser: Vehicle | null = null;
  private baitFB: FB | null = null;
  private chaserFB: FB | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private baitWp = 0;
  private dir = 1; // loop direction, flips when spotted
  private mode: 'cruise' | 'suspicious' | 'flee' = 'cruise';
  private parked = true; // lure state: bait (and chaser) wait at a blip ring
  private lureRunning = false; // pulled away; park again only at loopHome
  private loopHome = 0; // WPS index the bait parked at when pulled away
  private fleeT = 0;
  private fleeCd = 0;
  private escapeWp = 0;
  private reactAcc = 0;
  private feint: 'idle' | 'windup' | 'fake' | 'commit' = 'idle';
  private feintT = 0;
  private feintCd = 0;
  private feintRealWp = 0;
  private feintX = 0; // fake-dip aim point
  private feintZ = 0;
  private feintSide = 1; // -1 / +1, which way the fake dip turns
  private sigGeo: THREE.BoxGeometry | null = null;
  private sigHeadMat: THREE.MeshBasicMaterial | null = null;
  private sigBrakeMat: THREE.MeshBasicMaterial | null = null;
  private baitHead: THREE.Mesh | null = null;
  private baitBrake: THREE.Mesh | null = null;
  private lastRingX = 1e9;
  private lastRingZ = 1e9;
  private lastRingCol = -1;

  constructor(private game: Game) {
    (game as any).baitCarReacts = this;
    this.group.name = 'bait-car-reacts';
    this.dynGroup.name = 'bait-car-reacts-dyn';
    this.dynGroup.visible = false;
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.rings = inst.batch('ring', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(3, 3, 3) });
    this.placeRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9ad;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bait-car-reacts', name: 'BAIT REACTS', glyph: 'B', bg: '#8a3a1a',
        rows: () => [
          { t: 'Bait Car Reacts', s: this.active ? `Cut-offs ${this.cutoffs}/${COUNT} - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : '11:00-19:00 - cut across in front, never tail', c: '#ffd23f' },
          { t: 'Start the hunt', s: this.active ? 'Hunt live' : `4 cut-offs pay ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }
  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 77;
  }

  private build() {
    const y = this.gy(SX, SZ);
    props.add(this.group, 'gantry', { x: SX, y, z: SZ + 5, rotY: Math.PI / 2, text: 'BAIT CAR', color: 0xff5a3a });
    props.add(this.group, 'neon', { x: SX, y: y + 4.2, z: SZ, rotY: -Math.PI / 2, text: 'BAIT', color: 0xff5a3a });
    props.add(this.group, 'crates', { x: SX - 4, y, z: SZ + 7, rotY: 0.3 });
    props.add(this.group, 'crates', { x: SX + 5, y, z: SZ + 8, rotY: -0.2 });
    props.add(this.group, 'barrier', { x: SX - 6, y, z: SZ + 6, rotY: 0.15, color: 0xd8452f });
    props.add(this.group, 'barrier', { x: SX + 6, y, z: SZ + 6, rotY: -0.12, color: 0xf2f2f2 });
    props.add(this.group, 'lamp', { x: SX - 8, y, z: SZ + 5 });
    props.add(this.group, 'barrels', { x: SX + 9, y, z: SZ + 4, rotY: 0.2, color: 0x2f6fd8 });
    // Merged camera mast: two posts, a crossbar and a glowing eye.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.3, 4.4, 0.3), 0x3a3f46, SX - 2.5, y + 2.2, SZ - 6);
    push(new THREE.BoxGeometry(0.3, 4.4, 0.3), 0x3a3f46, SX + 2.5, y + 2.2, SZ - 6);
    push(new THREE.BoxGeometry(5.4, 0.3, 0.3), 0x22262e, SX, y + 4.35, SZ - 6);
    push(new THREE.BoxGeometry(0.9, 0.5, 0.3), 0x14151a, SX, y + 4.0, SZ - 6);
    push(new THREE.BoxGeometry(0.5, 0.12, 0.12), 0xffd23f, SX, y + 4.0, SZ - 6.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private placeRings() {
    _m.makeTranslation(SX, this.gy(SX, SZ) + 0.08, SZ);
    this.rings.setMatrixAt(0, _m);
    this.rings.setColorAt(0, _col.setHex(0xffd23f));
    for (let i = 0; i < COUNT; i++) {
      _m.makeTranslation(WPS[i][0], this.gy(WPS[i][0], WPS[i][1]) + 0.08, WPS[i][1]);
      this.rings.setMatrixAt(1 + i, _m);
      this.rings.setColorAt(1 + i, _col.setHex(0x8a8f96));
    }
    this.rings.setColorAt(5, _col.setHex(0xff5a3a));
  }

  private spawnReal(x: number, z: number, yaw: number, color: number): Vehicle | null {
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn !== 'function') return null;
    try {
      const v = spawn.call(this.game, 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sedan', new THREE.Vector3(x, this.gy(x, z) + 1, z), yaw, color);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      return v;
    } catch { return null; }
  }

  /** Emissive headlight / brake-light bars riding the bait car (no new lights). Daytime cars get no native lamps, so the feint telegraph needs these. */
  private attachSignal(parent: THREE.Object3D, hz: number, y: number) {
    if (!this.sigGeo) this.sigGeo = new THREE.BoxGeometry(1.5, 0.14, 0.07);
    if (!this.sigHeadMat) this.sigHeadMat = mats.uniqueBasic({ color: 0xfff2cc });
    if (!this.sigBrakeMat) this.sigBrakeMat = mats.uniqueBasic({ color: 0xff2211 });
    const head = new THREE.Mesh(this.sigGeo, this.sigHeadMat);
    head.position.set(0, y, hz + 0.04); head.castShadow = false; head.visible = false;
    const brake = new THREE.Mesh(this.sigGeo, this.sigBrakeMat);
    brake.position.set(0, y, -(hz + 0.04)); brake.castShadow = false; brake.visible = false;
    parent.add(head, brake);
    this.baitHead = head; this.baitBrake = brake;
  }

  private spawnFallback(x: number, z: number, yaw: number, color: number, signal = false): FB | null {
    if (!this.fallbackGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, px: number, py: number, pz: number) => { g.translate(px, py, pz); parts.push(tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.8, 0.55, 4.3), color, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.6, 0.5, 2.1), 0x181c22, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(1.9, 0.18, 4.5), 0x0d0f12, 0, 0.25, 0);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return null;
      this.fallbackGeo = geo;
    }
    const mesh = new THREE.Mesh(this.fallbackGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false;
    mesh.position.set(x, this.gy(x, z), z); mesh.rotation.y = yaw;
    if (signal) this.attachSignal(mesh, 2.15, 0.85);
    this.dynGroup.add(mesh);
    return { mesh, x, z, yaw };
  }

  private spawnPair() {
    this.clearCars();
    const [wx, wz] = WPS[this.cutoffs % COUNT];
    const [nx, nz] = WPS[(this.cutoffs % COUNT + 1) % COUNT];
    const yaw = Math.atan2(nx - wx, nz - wz);
    const bait = this.spawnReal(wx, wz, yaw, 0xd8b02a);
    if (bait) { this.bait = bait; this.attachSignal(bait.mesh, bait.spec.hz, 0.75); } else this.baitFB = this.spawnFallback(wx, wz, yaw, 0xd8b02a, true);
    this.baitWp = (this.cutoffs % COUNT + 1) % COUNT;
    const bx = wx - Math.sin(yaw) * 14, bz = wz - Math.cos(yaw) * 14;
    const chaser = this.spawnReal(bx, bz, yaw, 0x2f6fd8);
    if (chaser) this.chaser = chaser; else this.chaserFB = this.spawnFallback(bx, bz, yaw, 0x2f6fd8);
    this.mode = 'cruise'; this.fleeT = 0; this.fleeCd = 0; this.dir = 1;
    this.parked = true; this.lureRunning = false; this.loopHome = this.cutoffs % COUNT;
    this.feint = 'idle'; this.feintT = 0; this.feintCd = 2;
    this.lastRingX = 1e9;
  }

  private clearCars() {
    for (const v of [this.bait, this.chaser]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.bait = this.chaser = null;
    this.parked = true; this.lureRunning = false;
    this.baitHead = this.baitBrake = null; this.feint = 'idle';
    for (const f of [this.baitFB, this.chaserFB]) if (f) this.dynGroup.remove(f.mesh);
    this.baitFB = this.chaserFB = null;
  }

  private baitPos(out: THREE.Vector3): boolean {
    if (this.bait && !this.bait.destroyed) { out.copy(this.bait.position); return true; }
    if (this.baitFB) { out.set(this.baitFB.x, this.gy(this.baitFB.x, this.baitFB.z), this.baitFB.z); return true; }
    return false;
  }

  private baitForward(): number {
    if (this.bait && !this.bait.destroyed) return this.bait.yaw;
    if (this.baitFB) return this.baitFB.yaw;
    return 0;
  }

  /** Steer a real car toward (tx,tz) at a target speed (m/s); returns distance. */
  private steerTo(v: Vehicle, tx: number, tz: number, target: number): number {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.handbrake = false;
    v.input.throttle = Math.abs(off) > 1.9 ? -0.4 : v.speed < target ? 0.85 : v.speed > target + 2 ? -0.35 : 0.25;
    return dist;
  }

  private startFeint() {
    const cur = this.baitWp;
    const prev = (cur - this.dir + COUNT) % COUNT;
    const next = (cur + this.dir) % COUNT;
    const inYaw = Math.atan2(WPS[cur][0] - WPS[prev][0], WPS[cur][1] - WPS[prev][1]);
    const outYaw = Math.atan2(WPS[next][0] - WPS[cur][0], WPS[next][1] - WPS[cur][1]);
    const turn = Math.atan2(Math.sin(outYaw - inYaw), Math.cos(outYaw - inYaw));
    const fakeYaw = inYaw - turn; // mirrored turn: dip the opposite way from the real corner
    this.feintX = WPS[cur][0] + Math.sin(fakeYaw) * FEINT_LEAD;
    this.feintZ = WPS[cur][1] + Math.cos(fakeYaw) * FEINT_LEAD;
    this.feintRealWp = next;
    this.feintSide = Math.sin(fakeYaw - inYaw) >= 0 ? 1 : -1;
    this.feint = 'windup'; this.feintT = 1; // 1 s of brake light + flashing headlights, early
  }

  private updateFeintLights() {
    const head = this.baitHead, brake = this.baitBrake;
    if (!head || !brake) return;
    const on = this.feint !== 'idle';
    head.visible = on && (this.feint === 'commit' || this.feint === 'fake' || Math.floor(this.feintT * 8) % 2 === 0);
    brake.visible = this.feint === 'windup';
    if (this.bait && !this.bait.destroyed) this.bait.indicator = this.feint === 'fake' ? this.feintSide : this.feint === 'commit' ? -this.feintSide : 0;
  }

  private driveBait(dt: number) {
    if (this.parked) { // lure: wait at the blip ring until a pursuer closes in
      const v = this.bait;
      if (v && !v.destroyed) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; }
      this.feint = 'idle'; this.updateFeintLights();
      return;
    }
    if (this.feintCd > 0) this.feintCd -= dt;
    if (this.mode === 'flee' && this.feint !== 'idle') { this.feint = 'idle'; this.updateFeintLights(); }
    const v = this.bait;
    const f = this.baitFB;
    const px = v && !v.destroyed ? v.position.x : f ? f.x : 0;
    const pz = v && !v.destroyed ? v.position.z : f ? f.z : 0;
    if (this.feint === 'idle' && this.mode !== 'flee' && this.feintCd <= 0) {
      const d = Math.hypot(WPS[this.baitWp][0] - px, WPS[this.baitWp][1] - pz);
      if (d < FEINT_R) this.startFeint();
    }
    let tx: number, tz: number, target: number;
    if (this.mode === 'flee') { tx = WPS[this.escapeWp][0]; tz = WPS[this.escapeWp][1]; target = 17; }
    else if (this.feint === 'windup') { tx = WPS[this.baitWp][0]; tz = WPS[this.baitWp][1]; target = 5.5; }
    else if (this.feint === 'fake') { tx = this.feintX; tz = this.feintZ; target = 8.5; }
    else if (this.feint === 'commit') { tx = WPS[this.feintRealWp][0]; tz = WPS[this.feintRealWp][1]; target = 14; }
    else { tx = WPS[this.baitWp][0]; tz = WPS[this.baitWp][1]; target = this.mode === 'suspicious' ? 12.5 : 9; }
    if (this.feint !== 'idle') {
      this.feintT -= dt;
      if (this.feint === 'windup' && this.feintT <= 0) { this.feint = 'fake'; this.feintT = 0.75; }
      else if (this.feint === 'fake' && this.feintT <= 0) { this.feint = 'commit'; this.feintT = 1.5; this.feintCd = FEINT_CD; try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.35 }); } catch { /* optional */ } }
      else if (this.feint === 'commit' && this.feintT <= 0) this.feint = 'idle';
    }
    let dist = 1e9;
    if (v && !v.destroyed) dist = this.steerTo(v, tx, tz, target);
    else if (f) {
      const dx = tx - f.x, dz = tz - f.z; dist = Math.hypot(dx, dz);
      f.yaw = Math.atan2(dx, dz);
      f.x += Math.sin(f.yaw) * target * dt;
      f.z += Math.cos(f.yaw) * target * dt;
      f.mesh.position.set(f.x, this.gy(f.x, f.z), f.z);
      f.mesh.rotation.y = f.yaw;
    }
    this.updateFeintLights();
    if (dist >= 8) return;
    // Lure: only a real waypoint arrival (idle / commit, not flee, not a feint
    // windup or fake dip) can park the bait, and only back at its home ring.
    const arrived = this.mode !== 'flee' && (this.feint === 'idle' ? this.baitWp : this.feint === 'commit' ? this.feintRealWp : -1);
    if (this.mode === 'flee') this.mode = 'cruise';
    else if (this.feint === 'commit') { this.baitWp = (this.feintRealWp + this.dir) % COUNT; this.feint = 'idle'; this.updateFeintLights(); }
    else if (this.feint === 'idle') this.baitWp = (this.baitWp + this.dir) % COUNT;
    // windup / fake arrivals: keep the feint running, the break comes next
    if (this.lureRunning && arrived === this.loopHome) {
      this.parked = true; this.lureRunning = false; this.mode = 'cruise';
      this.game.hud.toast('BAIT PARKED', 'It stopped at the blip ring - close in and pull it away again');
    }
  }

  private pullAway() {
    this.parked = false; this.lureRunning = true; this.mode = 'suspicious'; this.feint = 'idle';
    this.game.hud.toast('THE BAIT PULLS AWAY!', 'It knows you are close - chase the loop, cut across in front');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.35 }); } catch { /* optional */ }
  }

  private driveChaser(dt: number) {
    if (this.parked) { // waits behind the bait until it pulls away
      const v = this.chaser;
      if (v && !v.destroyed) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; }
      return;
    }
    const bp = _bp;
    if (!this.baitPos(bp)) return;
    const back = this.baitForward();
    const tx = bp.x - Math.sin(back) * 14, tz = bp.z - Math.cos(back) * 14;
    const target = this.mode === 'flee' ? 16 : this.mode === 'suspicious' ? 12 : 9;
    const v = this.chaser;
    if (v && !v.destroyed) { this.steerTo(v, tx, tz, target); return; }
    const f = this.chaserFB;
    if (!f) return;
    const dx = tx - f.x, dz = tz - f.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 2) return;
    f.yaw = Math.atan2(dx, dz);
    const sp = Math.min(target, dist + 2);
    f.x += Math.sin(f.yaw) * sp * dt;
    f.z += Math.cos(f.yaw) * sp * dt;
    f.mesh.position.set(f.x, this.gy(f.x, f.z), f.z);
    f.mesh.rotation.y = f.yaw;
  }

  private react() {
    const bp = _bp;
    if (!this.baitPos(bp)) return;
    const p = this.game.player.position;
    const dx = p.x - bp.x, dz = p.z - bp.z;
    const dist = Math.hypot(dx, dz);
    const fwd = this.baitForward();
    const behind = -Math.sin(fwd) * dx - Math.cos(fwd) * dz; // >0 when player is behind the bait
    const ahead = Math.sin(fwd) * dx + Math.cos(fwd) * dz;   // >0 when player is in front
    if (this.parked && dist < SUSPECT_R) { this.pullAway(); return; } // close in -> it pulls away
    if (dist < CUTOFF_R && ahead > 3) { this.cutoff(); return; }
    if (dist < TAIL_R && behind > 2 && this.fleeCd <= 0) {
      // It knows you are watching: flee away from you, flip the loop, cost 10 s.
      this.feint = 'idle'; this.mode = 'flee'; this.fleeT = 6; this.fleeCd = 4;
      let best = 0, bd = -1;
      for (let i = 0; i < COUNT; i++) {
        const d = (WPS[i][0] - p.x) ** 2 + (WPS[i][1] - p.z) ** 2;
        if (d > bd) { bd = d; best = i; }
      }
      this.escapeWp = best;
      this.dir = -this.dir;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat(10); } catch { /* heat optional */ }
      this.game.bus.emit('crime', { kind: 'bait-car-spotted', heat: 10, position: bp.clone() });
      this.game.hud.toast('SPOTTED! IT KNOWS YOU ARE WATCHING', '-10 s and +10 heat - cut across in front instead');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else if (dist < SUSPECT_R && behind > 0 && this.mode === 'cruise') {
      this.mode = 'suspicious'; // it speeds up and stays alert, but has not fled yet
    } else if (dist >= SUSPECT_R && this.mode === 'suspicious') {
      this.mode = 'cruise';
    }
  }

  private cutoff() {
    this.cutoffs++;
    this.game.hud.toast('CUT OFF!', `Cut-off ${this.cutoffs}/${COUNT} - +${PAY.job} dollars`);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bait car cut off' });
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    for (let i = 0; i < COUNT; i++) {
      this.rings.setColorAt(1 + i, _col.setHex(i < this.cutoffs ? 0x3cdc5a : 0x8a8f96));
    }
    if (this.cutoffs >= COUNT) { this.finish(true); return; }
    this.spawnPair();
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.runs++;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'all four bait cars cut off' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'bait-car-reacts', text: `4 cut-offs - +${PAY.big} dollars` });
      this.game.hud.toast('ALL FOUR CUT OFF!', `+${PAY.big} dollars - you read it better than it read you`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bait-car-reacts', text: `Time up - ${this.cutoffs}/${COUNT} cut off` });
      this.game.hud.toast('OUT OF TIME', `${this.cutoffs}/${COUNT} cut off - tailing only makes it flee`);
    }
    this.stop();
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!force && !this.open()) { this.game.hud.toast('BAIT CAR CLOSED', 'Bait car hunts run 11:00-19:00'); return; }
    this.active = true;
    this.cutoffs = 0; this.timeLeft = DURATION; this.reactAcc = 0; this.fleeCd = 0;
    this.dynGroup.visible = true;
    for (let i = 0; i < COUNT; i++) this.rings.setColorAt(1 + i, _col.setHex(0x8a8f96));
    this.spawnPair();
    this.game.bus.emit('mission', { kind: 'start', id: 'bait-car-reacts', text: 'Cut off 4 bait cars in 5 minutes - cut across, do not tail' });
    this.game.hud.toast('BAIT CAR HUNT LIVE', `4 cut-offs in 5 minutes - get in front, +${PAY.big} dollars`);
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.clearCars();
    this.dynGroup.visible = false;
    this.mode = 'cruise'; this.feint = 'idle'; this.parked = true; this.lureRunning = false;
    this.setHud('');
    this.cooldown = COOLDOWN;
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      cutoffs: this.cutoffs, count: COUNT, mode: this.mode, feint: this.feint, open: this.open(),
      parked: this.parked, lureRunning: this.lureRunning, loopHome: this.loopHome,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      bait: !!this.bait || !!this.baitFB, chaser: !!this.chaser || !!this.chaserFB, runs: this.runs, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    this.dynGroup.visible = this.active && camNear;
    if (!camNear) { if (!this.active) this.setHud(''); return; }
    const nowOpen = this.open();
    if (nowOpen !== this.openFlag) { this.openFlag = nowOpen; this.rings.setColorAt(0, _col.setHex(nowOpen ? 0xffd23f : 0x666666)); }
    const p = this.game.player.position;
    if (!this.active) {
      this.rings.setMatrixAt(0, _m.makeTranslation(SX, this.gy(SX, SZ) + 0.08, SZ));
      this.blip.x = SX; this.blip.z = SZ; this.blip.color = this.open() ? '#ffd23f' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && Math.hypot(p.x - SX, p.z - SZ) < 8) {
        if (this.open() && this.cooldown <= 0) {
          (this.game as any).interact?.offer({
            id: 'bait-car-reacts-start', x: SX, y: 1, z: SZ, r: 8, priority: 4, vehicleOk: true,
            label: `Start the bait hunt - 4 cut-offs, pays ${PAY.big} dollars`,
            act: () => this.startRun(false),
          });
        } else this.setHud(this.cooldown > 0 ? `BAIT HUNT - restocking (${Math.ceil(this.cooldown)}s)` : 'BAIT HUNT - 11:00-19:00 - the bait cars are off duty now');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.fleeT > 0) { this.fleeT -= dt; if (this.fleeT <= 0 && this.mode === 'flee') this.mode = 'cruise'; }
    if (this.fleeCd > 0) this.fleeCd -= dt;
    this.driveBait(dt);
    this.driveChaser(dt);
    // Reaction check 1 Hz only, in a run.
    this.reactAcc += dt;
    if (this.reactAcc >= 1) { this.reactAcc = 0; this.react(); }
    if (!this.active) return; // cutoff / finish may have ended the run
    const bp = _bp;
    if (this.baitPos(bp)) {
      this.blip.x = bp.x; this.blip.z = bp.z; this.blip.color = this.mode === 'flee' ? '#ff5a3a' : '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (Math.abs(bp.x - this.lastRingX) > 1.5 || Math.abs(bp.z - this.lastRingZ) > 1.5) {
        this.lastRingX = bp.x; this.lastRingZ = bp.z;
        this.rings.setMatrixAt(5, _m.makeTranslation(bp.x, this.gy(bp.x, bp.z) + 0.08, bp.z));
      }
      const col = this.feint === 'windup' ? 0xffc833 : this.feint === 'fake' ? 0xff5a3a : this.feint === 'commit' ? 0x3cdc5a : this.mode === 'flee' ? 0xff5a3a : this.mode === 'suspicious' ? 0xffc833 : 0xffd23f;
      if (col !== this.lastRingCol) { this.lastRingCol = col; this.rings.setColorAt(5, _col.setHex(col)); }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.parked
      ? `BAIT PARKED - close in within 30 m and it pulls away (${this.cutoffs}/${COUNT})`
      : this.feint === 'windup'
      ? `BRAKE LIGHT - feint coming, wait for the break (${this.cutoffs}/${COUNT})`
      : this.feint === 'fake'
        ? `FAKE DIP - don't cut here! (${this.cutoffs}/${COUNT})`
        : this.feint === 'commit'
          ? `REAL LINE - cut across now! (${this.cutoffs}/${COUNT})`
          : this.mode === 'flee'
            ? `SPOTTED! ${this.cutoffs}/${COUNT} - it is fleeing, cut across its path`
            : `${this.cutoffs}/${COUNT} cut off - ${mins}:${String(secs).padStart(2, '0')} left - get in front, don't tail`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCars();
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    if (this.sigGeo) { this.sigGeo.dispose(); this.sigGeo = null; }
    this.sigHeadMat?.dispose(); this.sigHeadMat = null;
    this.sigBrakeMat?.dispose(); this.sigBrakeMat = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).baitCarReacts;
  }
}
