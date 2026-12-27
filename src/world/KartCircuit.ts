/**
 * S75 - The North End Kart Circuit. A 54 x 54 m outdoor circuit at block centre
 * (451, -41): a banked-kerb ribbon track with 3 corners and a chicane, start
 * gantry with countdown lights, pit lane, 8 instanced karts, cones, tyre walls,
 * floodlights, a pit cabin and 4 mechanics. Press E at the cabin for a 15 dollar
 * rental: 3 laps against 3 AI karts, checkpoint timing, 1st pays 250-500 dollars
 * scaled by best lap, 2nd pays 120, a tyre-wall hit costs 10 dollars and resets
 * to the last checkpoint. E at the drink bar restores 20 HP for 10 dollars.
 * No kart spec fits VEHICLE_SPECS (the race car tops out at 98 m/s), so the kart
 * uses a dedicated low-speed controller, like the skateboard in SkatePark.
 * Open 09:00-23:00. One merged kit + instanced karts / cones / mechanics / lights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { props } from '../render/PropKit';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import type { Vehicle } from '../entities/Vehicle';

const CX = 451, CZ = -41;
const RENTAL = { x: 432, z: -31 };
const DRINK = { x: 438, z: -31 };
const SESSION = 600, RENT = 15, DRINK_PRICE = 10;
const LIGHT_TIME = 120, LIGHT_NEED = 6, LIGHT_RED_COST = 10;
const GRIP_LAPS = 5, GRIP_TIME = 120, WET_SHIFT = 20, WET_OFF = 1.8;
const KART_TOP = 14.5;
const KART_COLS = [0xe23b2e, 0x2456d6, 0xf2b705, 0x2fa84f, 0x9b30ff, 0xff7a1a, 0x26c6d9, 0xf2f0e8];

interface Pt { x: number; z: number; cum: number; lim: number; yaw: number; }
const RAW: [number, number][] = [
  [451, -60], [470, -60], [470, -52], [462, -41], [470, -30], [470, -22],
  [432, -22], [432, -30], [440, -41], [432, -52],
];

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

export class KartCircuit implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private grip = false;
  private wetSide = 0; private wetTimer = 0;
  private wetMeshes: THREE.Mesh[] = [];
  private wetDiscs: InstBatch | null = null;
  private kitMat: THREE.Material | null = null;
  private wetT = 0; private dryT = 0; private wetLaps = 0;
  private karts!: THREE.InstancedMesh;
  private cones!: THREE.InstancedMesh;
  private mechanics!: THREE.InstancedMesh;
  private flood!: THREE.PointLight;
  private gantryMat: THREE.MeshStandardMaterial | null = null;
  private ring: InstHandle | null = null;
  private parkedCar: Vehicle | null = null;
  private lightRace = false; private lightT = 0; private lightClean = 0; private lightFaults = 0;
  private lightPhase: 'red' | 'amber' | 'green' = 'red'; private lightPhaseT = 0;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private samples: Pt[] = []; private trackLen = 1;
  private gates: { x: number; z: number; yaw: number }[] = [];
  private wasVisible = false; private announced = false;
  private racing = false; private countdown = 0; private sessionT = 0;
  private lap = 1; private nextGate = 1; private lastGate = 0;
  private lapStart = 0; private bestLap = 0; private lastLap = 0;
  private rx = 447; private rz = -60; private yaw = Math.PI / 2; private speed = 0;
  private nearestCum = 0; private wallCool = 0; private finished = 0;
  private aiTotal = [0, 0, 0]; private aiSpeed = [0, 0, 0];
  private aiPace = [0.98, 1.0, 0.94];
  private mechPhase = [0, 1.3, 2.6, 3.9];
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).kartCircuit = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.buildSamples(); this.buildGates();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;text-align:center;white-space:pre';
    try { this.game.hud.region('bc').appendChild(this.hint); this.game.hud.region('bc').appendChild(this.hud); }
    catch { (document.getElementById('ui') ?? document.body).appendChild(this.hint); (document.getElementById('ui') ?? document.body).appendChild(this.hud); }
    this.wetSide = this.game.gfx.timeOfDay >= 12 ? 1 : 0;
    this.buildKit(); this.buildWet(); this.buildProps();
    this.buildKarts(); this.buildCones(); this.buildMechanics(); this.buildGantryLights();
    this.ring = inst.add('ring', { x: 435, y: this.base + 0.05, z: -29.2, scale: 1.5, color: 0xffd23f, owner: this.group });
    try {
      const car = this.game.spawnVehicle('race', new THREE.Vector3(462, this.base + 0.9, -65), Math.PI / 2, 0xff6b4a);
      car.input.handbrake = true; this.parkedCar = car;
    } catch { /* parked car is dressing only */ }
    this.flood = new THREE.PointLight(0xffd9a0, 0, 70, 1.6);
    this.flood.position.set(CX, 7, CZ); this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return { active: this.racing || this.lightRace, visible: this.group.visible, karts: 8, racing: this.racing, lightRace: this.lightRace, lightClean: this.lightClean, lightPhase: this.lightPhase, grip: this.grip, lap: this.lap,
      wetSide: this.wetSide, wetLaps: this.wetLaps, wetTimer: +this.wetTimer.toFixed(1),
      place: this.racing ? this.place() : 0, bestLap: +this.bestLap.toFixed(1), session: +this.sessionT.toFixed(1),
      speed: +this.speed.toFixed(2), open: this.open() };
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private buildSamples() {
    const pts: { x: number; z: number }[] = [];
    for (let i = 0; i < RAW.length; i++) {
      const a = RAW[i], b = RAW[(i + 1) % RAW.length];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const steps = Math.max(1, Math.ceil(len / 2));
      for (let s = 0; s < steps; s++) pts.push({ x: a[0] + (b[0] - a[0]) * (s / steps), z: a[1] + (b[1] - a[1]) * (s / steps) });
    }
    let cum = 0;
    for (let i = 0; i < pts.length; i++) {
      const prev = pts[(i - 1 + pts.length) % pts.length], next = pts[(i + 1) % pts.length];
      const yaw = Math.atan2(next.x - prev.x, next.z - prev.z);
      if (i > 0) cum += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      this.samples.push({ x: pts[i].x, z: pts[i].z, cum, lim: 13, yaw });
    }
    this.trackLen = cum + Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].z - pts[pts.length - 1].z);
    for (let i = 0; i < this.samples.length; i++) {
      const prev = this.samples[(i - 1 + this.samples.length) % this.samples.length];
      const next = this.samples[(i + 1) % this.samples.length];
      let d = next.yaw - prev.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      this.samples[i].lim = Math.abs(d) > 0.35 ? 8.5 : Math.abs(d) > 0.15 ? 10.5 : 13;
    }
  }

  private buildGates() {
    const fracs = [0, 0.18, 0.38, 0.55, 0.73, 0.88];
    for (const f of fracs) {
      const target = f * this.trackLen;
      let best = this.samples[0];
      for (const s of this.samples) if (Math.abs(s.cum - target) < Math.abs(best.cum - target)) best = s;
      this.gates.push({ x: best.x, z: best.z, yaw: best.yaw });
    }
  }

  private sampleAt(cum: number): Pt {
    const m = ((cum % this.trackLen) + this.trackLen) % this.trackLen;
    for (let i = 0; i < this.samples.length; i++) {
      const a = this.samples[i], b = this.samples[(i + 1) % this.samples.length];
      const span = i === this.samples.length - 1 ? this.trackLen - a.cum : b.cum - a.cum;
      if (m >= a.cum && m <= a.cum + Math.max(span, 0.001)) {
        const t = span > 0 ? (m - a.cum) / span : 0;
        return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, cum: m, lim: a.lim, yaw: a.yaw };
      }
    }
    return this.samples[0];
  }

  private ribbon(width: number, y: number, colorFor: (cum: number) => number): THREE.BufferGeometry {
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i], dx = Math.sin(s.yaw), dz = Math.cos(s.yaw);
      const px = -dz * width / 2, pz = dx * width / 2;
      const c = new THREE.Color(colorFor(s.cum));
      pos.push(s.x - px, y, s.z - pz, s.x + px, y, s.z + pz);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      const a = i * 2, b = ((i + 1) % this.samples.length) * 2;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length / 3 * 3).fill(1).map((v, k) => (k % 3 === 1 ? 1 : 0)), 3));
    g.setIndex(idx);
    return g.toNonIndexed();
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    parts.push(part(new THREE.BoxGeometry(54, 0.4, 54), CX, b - 0.2, CZ, 0, 0, 0, 0x7c7c82));
    parts.push(part(new THREE.BoxGeometry(54, 0.08, 54), CX, b + 0.03, CZ, 0, 0, 0, 0x9a9a9e));
    parts.push(this.ribbon(8.8, b + 0.06, (c) => (Math.floor(c / 4) % 2 ? 0xff6b4a : 0xf2f0e8)));
    parts.push(this.ribbon(7, b + 0.09, () => 0x2e3238));
    parts.push(this.ribbon(0.3, b + 0.11, (c) => (Math.floor(c / 6) % 2 ? 0xf2b705 : 0x2e3238)));
    // tyre walls around the outer rectangle
    for (let x = CX - 24; x <= CX + 24; x += 4) {
      const c = Math.round((x - CX + 24) / 4) % 2 ? 0xc22a22 : 0xf2f0e8;
      parts.push(part(new THREE.BoxGeometry(4, 0.55, 0.8), x, b + 0.27, CZ - 24.5, 0, 0, 0, c));
      parts.push(part(new THREE.BoxGeometry(4, 0.55, 0.8), x, b + 0.27, CZ + 24.5, 0, 0, 0, c));
    }
    for (let z = CZ - 20; z <= CZ + 20; z += 4) {
      const c = Math.round((z - CZ + 20) / 4) % 2 ? 0xf2f0e8 : 0xc22a22;
      parts.push(part(new THREE.BoxGeometry(0.8, 0.55, 4), CX - 24.5, b + 0.27, z, 0, 0, 0, c));
      parts.push(part(new THREE.BoxGeometry(0.8, 0.55, 4), CX + 24.5, b + 0.27, z, 0, 0, 0, c));
    }
    // start line across the north straight
    parts.push(part(new THREE.BoxGeometry(0.6, 0.02, 7), 451, b + 0.12, -60, 0, 0, 0, 0xffffff));
    // start gantry
    parts.push(part(new THREE.BoxGeometry(0.3, 4.4, 0.3), 451, b + 2.2, -64, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.3, 4.4, 0.3), 451, b + 2.2, -56, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.9, 9.2), 451, b + 4.5, -60, 0, 0, 0, 0xff7a1a));
    parts.push(part(new THREE.BoxGeometry(0.55, 0.4, 9.2), 451, b + 3.95, -60, 0, 0, 0, 0x22262c));
    // pit cabin at the north gate
    parts.push(part(new THREE.BoxGeometry(9, 0.2, 5), 435, b + 0.1, -33, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(9, 3.2, 0.15), 435, b + 1.6, -35.4, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(9, 3.2, 0.15), 435, b + 1.6, -30.6, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(0.15, 3.2, 5), 430.6, b + 1.6, -33, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(0.15, 3.2, 5), 439.4, b + 1.6, -33, 0, 0, 0, 0xe8ddc8));
    parts.push(part(new THREE.BoxGeometry(9.4, 0.2, 5.4), 435, b + 3.3, -33, 0, 0, 0, 0xff6b4a));
    parts.push(part(new THREE.BoxGeometry(9.4, 0.35, 0.2), 435, b + 2.95, -35.5, 0, 0, 0, 0xff6b4a));
    parts.push(part(new THREE.BoxGeometry(1.6, 2.2, 0.2), RENTAL.x, b + 1.1, -35.3, 0, 0, 0, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.9, 0.7), DRINK.x, b + 0.45, -30.8, 0, 0, 0, 0x2fa84f));
    // floodlight poles at the corners
    for (const [px, pz] of [[CX - 22, CZ - 22], [CX + 22, CZ - 22], [CX - 22, CZ + 22], [CX + 22, CZ + 22]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.12, 0.14, 7, 7), px, b + 3.5, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.4, 0.4, 0.4), px, b + 7, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xffe9b0));
    }
    // gate posts at the north gate
    parts.push(part(new THREE.BoxGeometry(0.25, 3, 0.25), 449, b + 1.5, -33, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(0.25, 3, 0.25), 453, b + 1.5, -33, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(4.5, 0.35, 0.25), 451, b + 3.05, -33, 0, 0, 0, 0xffd23f));
    this.kitMat = mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide });
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, this.kitMat);
    kit.name = 'kart-circuit-kit';
    this.group.add(kit);
  }

  private wetRibbon(sign: number): THREE.BufferGeometry {
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const c = new THREE.Color(0x1d6f8f);
    for (let i = 0; i < this.samples.length; i++) {
      const s = this.samples[i];
      const px = -Math.cos(s.yaw) * sign * WET_OFF, pz = Math.sin(s.yaw) * sign * WET_OFF;
      const dx = Math.sin(s.yaw), dz = Math.cos(s.yaw);
      pos.push(s.x + px - dz * 1.1, this.base + 0.13, s.z + pz + dx * 1.1, s.x + px + dz * 1.1, this.base + 0.13, s.z + pz - dx * 1.1);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      const a = i * 2, b = ((i + 1) % this.samples.length) * 2;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    const nrm = new Float32Array(pos.length / 3 * 3); for (let k = 1; k < nrm.length; k += 3) nrm[k] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setIndex(idx);
    return g.toNonIndexed();
  }

  private buildWet() {
    if (!this.kitMat) return;
    for (const sign of [1, -1]) {
      const m = new THREE.Mesh(this.wetRibbon(sign), this.kitMat);
      m.name = 'kart-wet-line'; m.castShadow = false; m.receiveShadow = true;
      this.group.add(m); this.wetMeshes.push(m);
    }
    this.wetMeshes[0].visible = this.wetSide === 0;
    this.wetMeshes[1].visible = this.wetSide === 1;
    this.wetDiscs = inst.batch('disc', 36, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1, 1.7), color: 0x35e0ff });
    this.placeWetDiscs();
  }

  private placeWetDiscs() {
    if (!this.wetDiscs) return;
    const sign = this.wetSide === 0 ? 1 : -1;
    const step = Math.max(1, Math.floor(this.samples.length / 36));
    for (let i = 0; i < 36; i++) {
      const s = this.samples[Math.min(this.samples.length - 1, i * step)];
      this.mat.makeTranslation(s.x - Math.cos(s.yaw) * sign * WET_OFF, this.base + 0.16, s.z + Math.sin(s.yaw) * sign * WET_OFF);
      this.wetDiscs.setMatrixAt(i, this.mat);
    }
  }

  private shiftWet(announce: boolean) {
    this.wetSide = this.wetSide === 0 ? 1 : 0;
    this.wetTimer = 0;
    this.wetMeshes[0].visible = this.wetSide === 0;
    this.wetMeshes[1].visible = this.wetSide === 1;
    this.placeWetDiscs();
    if (announce) this.game.bus.emit('toast', { big: 'WET LINE MOVED', small: this.wetSide === 0 ? 'Damp patch on the inside' : 'Damp patch on the outside' });
  }

  private buildProps() {
    const b = this.base;
    props.add(this.group, 'neon', { x: 451, y: b + 4.6, z: -60, rotY: Math.PI / 2, text: 'KART', color: 0xff6b4a });
    props.add(this.group, 'lamp', { x: 428, y: b, z: -28, color: 0xffd23f });
    props.add(this.group, 'desk', { x: 435, y: b, z: -29.4, rotY: Math.PI, text: 'PIT' });
    props.add(this.group, 'stall', { x: 445, y: b, z: -28, rotY: Math.PI, text: 'FUEL', color: 0xff6b4a });
    props.add(this.group, 'cones', { x: 470, y: b, z: -64, rotY: Math.PI / 2 });
    props.add(this.group, 'floodlight', { x: 428, y: b, z: -58, rotY: Math.PI / 4 });
  }

  private kartGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.1, 0.28, 1.9), 0, 0.28, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.32, 0.7), 0, 0.48, -0.55, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.34, 0.5, 0.18), 0, 0.62, 0.55, 0, 0, 0, 0x22262c));
    parts.push(part(new THREE.BoxGeometry(0.9, 0.22, 0.22), 0, 0.55, 0.62, 0, 0, 0, 0x22262c));
    parts.push(part(new THREE.TorusGeometry(0.22, 0.05, 6, 12), 0, 0.62, 0.42, 1.2, 0, 0, 0x333333));
    parts.push(part(new THREE.SphereGeometry(0.2, 10, 8), 0, 1.15, -0.35, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.6, 0.3), 0, 0.85, -0.35, 0, 0, 0, 0xffffff));
    for (const sx of [-0.55, 0.55]) for (const sz of [-0.65, 0.65])
      parts.push(part(new THREE.CylinderGeometry(0.26, 0.26, 0.18, 12), sx, 0.26, sz, 0, 0, Math.PI / 2, 0x16181b));
    return mergeGeometries(parts, false)!;
  }

  private buildKarts() {
    this.karts = new THREE.InstancedMesh(this.kartGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }), 8);
    this.karts.name = 'kart-circuit-karts'; this.karts.frustumCulled = false;
    this.karts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 8; i++) this.karts.setColorAt(i, this.tmp.setHex(KART_COLS[i]));
    if (this.karts.instanceColor) this.karts.instanceColor.needsUpdate = true;
    this.group.add(this.karts);
    this.refreshParked(0);
  }

  private refreshParked(t: number) {
    for (let i = 0; i < 8; i++) {
      this.euler.set(0, Math.PI / 2, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(428 + i * 1.5, this.base, -37.5); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.karts.setMatrixAt(i, this.mat);
    }
    void t;
    this.karts.instanceMatrix.needsUpdate = true;
  }

  private buildCones() {
    const geo = new THREE.CylinderGeometry(0.04, 0.26, 0.65, 10);
    this.cones = new THREE.InstancedMesh(geo, mats.std({ color: 0xff5a1a, roughness: 0.6 }), 17);
    this.cones.name = 'kart-circuit-cones'; this.cones.frustumCulled = false;
    for (let i = 0; i < 17; i++) {
      const s = this.sampleAt(i * this.trackLen / 17);
      const side = i % 2 ? 1 : -1;
      this.euler.set(0, 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
      this.pos.set(s.x + (-Math.cos(s.yaw)) * 4.9 * side, this.base + 0.33, s.z + (Math.sin(s.yaw)) * 4.9 * side);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.cones.setMatrixAt(i, this.mat);
    }
    this.cones.instanceMatrix.needsUpdate = true;
    this.group.add(this.cones);
  }

  private buildMechanics() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.3, 1.1, 0, 0, 0, 0, 0xff7a1a));
    this.mechanics = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85 }), 4);
    this.mechanics.name = 'kart-circuit-mechanics'; this.mechanics.frustumCulled = false;
    this.mechanics.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 4; i++) this.mechanics.setColorAt(i, this.tmp.setHex(KART_COLS[i * 2]));
    if (this.mechanics.instanceColor) this.mechanics.instanceColor.needsUpdate = true;
    this.group.add(this.mechanics);
  }

  private buildGantryLights() {
    // One light bar on the start gantry, one unique emissive material: red / amber / green.
    this.gantryMat = mats.unique({ color: 0x111111, roughness: 0.4, emissive: 0x551111, emissiveIntensity: 0.7 });
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.55, 8.6), this.gantryMat);
    bar.name = 'kart-gantry-light'; bar.position.set(451, this.base + 4.9, -60);
    bar.castShadow = false; this.group.add(bar);
  }

  private setLights(_red: number, go: boolean) {
    if (!this.gantryMat) return;
    this.gantryMat.emissive.setHex(go ? 0x35e07a : 0xff2a22);
    this.gantryMat.emissiveIntensity = 1.5;
  }

  private setLightPhase(phase: 'red' | 'amber' | 'green', dur: number) {
    this.lightPhase = phase; this.lightPhaseT = dur;
    if (this.gantryMat) {
      this.gantryMat.emissive.setHex(phase === 'green' ? 0x35e07a : phase === 'amber' ? 0xffb020 : 0xff2a22);
      this.gantryMat.emissiveIntensity = 1.6;
    }
    this.ring?.setColor(phase === 'green' ? 0x35e07a : phase === 'amber' ? 0xffb020 : 0xff2a22);
  }

  private startLight() {
    if (this.lightRace || this.racing) return;
    if (!charge(this.game, PAY.petty, 'light start entry')) {
      this.game.bus.emit('toast', { big: 'LIGHT START', small: `${PAY.petty} dollars needed` }); return;
    }
    this.lightRace = true; this.lightT = LIGHT_TIME; this.lightClean = 0; this.lightFaults = 0;
    this.setLightPhase('red', 1.4);
    this.game.bus.emit('toast', { big: 'LIGHT START', small: `Hold the launch on GREEN - ${LIGHT_NEED} clean launches win ${PAY.job} dollars` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(435, 1, -29) });
  }

  private stepLight(dt: number) {
    this.lightT -= dt;
    this.lightPhaseT -= dt;
    if (this.lightPhaseT <= 0) {
      if (this.lightPhase === 'red') this.setLightPhase('amber', 0.7);
      else if (this.lightPhase === 'amber') this.setLightPhase('green', 1.6 + Math.random() * 0.8);
      else this.setLightPhase('red', 1.2 + Math.random() * 0.4);
    }
    if (this.lightT <= 0) { this.endLight(false, `Time up - ${this.lightClean}/${LIGHT_NEED} clean launches`); return; }
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const line = `LIGHT START ${this.lightClean}/${LIGHT_NEED} · ${Math.ceil(this.lightT)}s left · ${this.lightPhase.toUpperCase()}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  private launchLight() {
    if (!this.lightRace) return;
    if (this.lightPhase === 'green') {
      this.lightClean++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.6, position: new THREE.Vector3(435, 1, -29) });
      if (this.lightClean >= LIGHT_NEED) { this.endLight(true, `All ${LIGHT_NEED} launches clean`); return; }
      this.game.bus.emit('toast', { big: 'CLEAN LAUNCH', small: `${this.lightClean}/${LIGHT_NEED} - watch for green` });
    } else {
      this.lightFaults++; this.lightT -= LIGHT_RED_COST;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.6, position: new THREE.Vector3(435, 1, -29) });
      this.game.bus.emit('toast', { big: this.lightPhase === 'red' ? 'RED LIGHT!' : 'TOO EARLY!', small: `-${LIGHT_RED_COST}s - ${this.lightClean}/${LIGHT_NEED} clean launches` });
      if (this.lightT <= 0) this.endLight(false, `Time up - ${this.lightClean}/${LIGHT_NEED} clean launches`);
    }
  }

  private endLight(win: boolean, reason: string) {
    this.lightRace = false;
    if (this.gantryMat) { this.gantryMat.emissive.setHex(0x551111); this.gantryMat.emissiveIntensity = 0.7; }
    this.ring?.setColor(0xffd23f);
    this.hud.style.opacity = '0'; this.lastHud = '';
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'light start' });
      this.game.bus.emit('toast', { big: 'LIGHT START BANKED', small: `${reason} +${PAY.job} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'LIGHT START OVER', small: reason });
    }
  }

  private placeKart(index: number, x: number, z: number, yaw: number, roll = 0) {
    this.euler.set(0, yaw, roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(x, this.base, z); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.karts.setMatrixAt(index, this.mat);
  }

  private place() {
    const playerTotal = (this.lap - 1) * this.trackLen + this.nearestCum;
    let rank = 1;
    for (let i = 0; i < 3; i++) if (this.aiTotal[i] > playerTotal) rank++;
    return rank;
  }

  private startRace(grip = false) {
    const p = this.game.player;
    if (grip) {
      if (!charge(this.game, PAY.petty, 'grip lap entry')) { this.game.bus.emit('toast', { big: 'KART CIRCUIT', small: `${PAY.petty} dollars needed for the Grip Lap` }); return; }
    } else if (!charge(this.game, RENT, 'kart rental')) {
      this.game.bus.emit('toast', { big: 'KART CIRCUIT', small: `Rental is ${RENT} dollars` }); return;
    }
    this.grip = grip; this.racing = true; this.countdown = 3.2; this.sessionT = 0;
    this.lap = 1; this.nextGate = 1; this.lastGate = 0; this.lapStart = 0;
    this.bestLap = 0; this.lastLap = 0; this.speed = 0; this.wallCool = 0;
    this.wetT = 0; this.dryT = 0; this.wetLaps = 0;
    this.rx = 447; this.rz = -60; this.yaw = Math.PI / 2;
    this.aiTotal = [-4, -9, -14]; this.aiSpeed = [0, 0, 0];
    p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, this.base, this.rz)); p.facing = this.yaw;
    this.setLights(0, false);
    this.game.bus.emit('toast', { big: grip ? 'GRIP LAP' : 'KART CIRCUIT', small: grip ? `Stay on the glowing wet line - ${GRIP_LAPS} wet laps in ${GRIP_TIME}s pays ${PAY.job} dollars` : 'Countdown - 3 laps, gates in order, tyre walls cost 10 dollars' });
  }

  private startGrip() { this.startRace(true); }

  private endRace(pay: number, reason: string) {
    const p = this.game.player;
    this.racing = false; this.grip = false; this.speed = 0;
    this.setLights(0, false);
    this.hud.style.opacity = '0'; this.lastHud = '';
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(RENTAL.x, this.base, RENTAL.z - 1.5)); p.facing = -Math.PI / 2;
    this.refreshParked(0);
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'kart circuit' });
    this.game.bus.emit('toast', { big: pay > 0 ? 'KART FINISH!' : 'RACE OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateAi(dt: number) {
    for (let i = 0; i < 3; i++) {
      const s = this.sampleAt(this.aiTotal[i]);
      const want = s.lim * this.aiPace[i] * (1 + Math.sin(this.game.time * 0.7 + i * 2.1) * 0.04);
      this.aiSpeed[i] += (want - this.aiSpeed[i]) * Math.min(1, 1.4 * dt);
      this.aiTotal[i] += this.aiSpeed[i] * dt;
      const p = this.sampleAt(this.aiTotal[i]);
      this.placeKart(1 + i, p.x, p.z, p.yaw, (p.lim < 11 ? 0.1 : 0));
    }
    this.karts.instanceMatrix.needsUpdate = true;
  }

  private updateRide(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRace(0, 'Session over'); return; }
    this.sessionT += dt;
    if (this.sessionT >= (this.grip ? GRIP_TIME : SESSION)) { this.endRace(0, this.grip ? 'Grip Lap time is up' : 'Rental time is up'); return; }
    if (this.countdown > 0) {
      this.countdown -= dt;
      this.setLights(this.countdown > 0 ? Math.min(3, Math.ceil(this.countdown)) : 0, this.countdown <= 0);
      if (this.countdown <= 0) { this.lapStart = this.sessionT; g.bus.emit('toast', { big: 'GO!', small: 'Lap 1 of 3' }); }
      this.placeKart(0, this.rx, this.rz, this.yaw);
      this.karts.instanceMatrix.needsUpdate = true;
      return;
    }
    const turn = inp.axis('KeyA', 'KeyD');
    this.yaw -= turn * 2.6 * dt * (this.speed < 0.5 ? 0.45 : Math.min(1, Math.abs(this.speed) / 5)) * (this.speed < 0 ? -1 : 1);
    const want = inp.down('KeyW') ? KART_TOP : inp.down('KeyS') ? -4 : 0;
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? 2.8 : 3.4) * dt);
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    this.wallCool = Math.max(0, this.wallCool - dt);
    let nearest = Infinity; let nearestS = this.samples[0];
    for (const s of this.samples) {
      const d = Math.hypot(this.rx - s.x, this.rz - s.z);
      if (d < nearest) { nearest = d; this.nearestCum = s.cum; nearestS = s; }
    }
    if (this.grip && this.countdown <= 0) {
      const lat = (this.rx - nearestS.x) * -Math.cos(nearestS.yaw) + (this.rz - nearestS.z) * Math.sin(nearestS.yaw);
      if (Math.abs(lat - (this.wetSide === 0 ? WET_OFF : -WET_OFF)) < 1.4) this.wetT += dt; else this.dryT += dt;
    }
    if (nearest > 7.6 && this.wallCool <= 0 && Math.abs(this.speed) > 2) {
      this.wallCool = 1.2; this.speed = 0;
      g.shake += 0.05;
      g.bus.emit('cash', { amount: -10, reason: 'tyre wall' });
      const gt = this.gates[this.lastGate];
      this.rx = gt.x; this.rz = gt.z; this.yaw = gt.yaw;
      g.bus.emit('toast', { big: 'TYRE WALL!', small: 'Reset to the last checkpoint - 10 dollars' });
    }
    if (this.nextGate < this.gates.length && Math.abs(this.speed) > 2) {
      const gt = this.gates[this.nextGate];
      if (Math.hypot(this.rx - gt.x, this.rz - gt.z) < 4.5) {
        this.lastGate = this.nextGate;
        if (this.nextGate === 0) {
          const lapTime = this.sessionT - this.lapStart;
          this.lastLap = lapTime;
          if (!this.bestLap || lapTime < this.bestLap) this.bestLap = lapTime;
          if (this.grip) {
            const onWet = this.dryT <= 3;
            if (onWet) { this.wetLaps++; g.bus.emit('toast', { big: `WET LAP ${this.wetLaps}/${GRIP_LAPS}`, small: `${lapTime.toFixed(1)} s on the wet line` }); }
            else { this.sessionT += 10; g.bus.emit('toast', { big: 'DRY-LINE LAP', small: `10 s penalty - ${this.dryT.toFixed(0)} s off the wet line` }); }
            this.wetT = 0; this.dryT = 0;
            if (this.lap >= GRIP_LAPS) {
              this.finished++;
              this.endRace(this.wetLaps >= GRIP_LAPS ? PAY.job : 0, this.wetLaps >= GRIP_LAPS ? `${this.wetLaps} wet laps - Grip Lap banked` : `${this.wetLaps}/${GRIP_LAPS} wet laps - needed all 5`);
              return;
            }
            this.lap++;
            this.lapStart = this.sessionT; this.nextGate = 1;
          } else if (this.lap >= 3) {
            let rank = 1;
            for (let i = 0; i < 3; i++) if (this.aiTotal[i] > this.lap * this.trackLen - 2) rank++;
            let pay = 0;
            if (rank === 1) pay = this.bestLap < 20 ? 500 : this.bestLap < 25 ? 400 : this.bestLap < 30 ? 320 : 250;
            else if (rank === 2) pay = 120;
            this.finished++;
            this.endRace(pay, `Finished ${rank}${rank === 1 ? 'st' : rank === 2 ? 'nd' : 'rd'} - best lap ${this.bestLap.toFixed(1)} s`);
            return;
          } else {
            this.lap++;
            g.bus.emit('toast', { big: `LAP ${this.lap - 1} DONE`, small: `${lapTime.toFixed(1)} s - lap ${this.lap} of 3` });
            this.lapStart = this.sessionT;
            this.nextGate = 1;
          }
        } else {
          g.bus.emit('toast', { big: `CHECKPOINT ${this.nextGate}/${this.gates.length - 1}`, small: this.nextGate === 5 ? 'Back to the start line!' : 'Next gate is gold' });
          this.nextGate = this.nextGate === 5 ? 0 : this.nextGate + 1;
        }
      }
    }
    p.teleport(new THREE.Vector3(this.rx, this.base, this.rz)); p.facing = this.yaw;
    this.placeKart(0, this.rx, this.rz, this.yaw, turn * -0.06 * Math.min(1, Math.abs(this.speed) / 10));
    this.karts.instanceMatrix.needsUpdate = true;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const total = this.grip ? GRIP_LAPS : 3;
      const left = Math.max(0, Math.ceil((this.grip ? GRIP_TIME : SESSION) - this.sessionT));
      const line = this.grip
        ? `GRIP LAP ${Math.min(this.lap, total)}/${total} · WET ${this.wetLaps}/${total} · ${this.dryT > this.wetT ? 'DRY LINE' : 'ON THE WET LINE'}\n${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left · wet line shifts in ${Math.ceil(WET_SHIFT - this.wetTimer)} s`
        : `LAP ${Math.min(this.lap, 3)}/3  ·  PLACE ${this.place()}/4  ·  GATE ${Math.min(this.nextGate + 1, 6)}/6  ·  ${Math.floor(Math.abs(this.speed) * 3.6)} km/h\nBEST ${this.bestLap ? this.bestLap.toFixed(1) + ' s' : '--'}  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left  ·  W/A/D drive`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  private updateMechanics(t: number) {
    const spots: [number, number, number][] = [[431.5, -31.5, 0.4], [434.5, -31.5, -0.3], [437.5, -31.5, 0.2], [430.5, -34, 1.2]];
    for (let i = 0; i < 4; i++) {
      this.euler.set(0, spots[i][2] + Math.sin(t * 1.6 + this.mechPhase[i]) * 0.25, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(spots[i][0], this.base + Math.abs(Math.sin(t * 3 + this.mechPhase[i])) * 0.04, spots[i][1]);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.mechanics.setMatrixAt(i, this.mat);
    }
    this.mechanics.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 300;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'NORTH END KART CIRCUIT', small: 'Rent a kart at the pit cabin and beat the clock' }); }
    if (!near && !this.racing && !this.lightRace) return;
    if (near) g.frameBlips.push({ x: CX, z: CZ, color: '#ff7a1a', size: 1.4 });
    this.flood.intensity = g.gfx.night * 110;
    this.wetTimer += dt;
    if (this.wetTimer >= WET_SHIFT) this.shiftWet(near || this.racing);
    if (this.racing) {
      if (this.countdown <= 0 && !this.grip) this.updateAi(dt);
      this.updateRide(dt);
      return;
    }
    if (this.lightRace) {
      if (g.player.vehicle || g.dead) { this.endLight(false, 'Light Start cancelled'); return; }
      this.stepLight(dt);
      if (this.lightRace && !g.player.vehicle && !g.dead && this.open()) {
        (this.game as any).interact?.offer({ id: 'kart-light-start', x: 435, y: 1, z: -29.4, r: 4, priority: 6, hold: 1, label: `LAUNCH on GREEN - hold 1s · ${this.lightClean}/${LIGHT_NEED} · ${this.lightPhase.toUpperCase()}`, act: () => this.launchLight() });
      }
      return;
    }
    if (!near || g.player.vehicle || g.dead) { this.setHint(''); return; }
    this.updateMechanics(g.time);
    if (!this.open()) {
      this.setHint(this.dist(CX, CZ) < 60 ? 'KART CIRCUIT - CLOSED (09:00-23:00)' : '');
      return;
    }
    this.setHint('');
    const interact = (this.game as any).interact;
    if (interact?.offer) {
      interact.offer({ id: 'kart-light-start', x: 435, y: 1, z: -29.4, r: 4, priority: 5, label: `Light Start - ${PAY.petty} dollars, ${LIGHT_NEED} green launches win ${PAY.job} dollars`, act: () => this.startLight() });
      interact.offer({ id: 'kart-rental', x: RENTAL.x, y: 1, z: RENTAL.z, r: 4, priority: 3, label: `Rent a kart - ${RENT} dollars, 3 laps`, act: () => this.startRace() });
      interact.offer({ id: 'kart-grip-lap', x: 435, y: 1, z: -29.4, r: 4, priority: 4, label: `Grip Lap - ${PAY.petty} dollars, ${GRIP_LAPS} wet laps, win ${PAY.job} dollars`, act: () => this.startGrip() });
      interact.offer({ id: 'kart-fuel', x: DRINK.x, y: 1, z: DRINK.z, r: 4, priority: 3, label: `Fuel & refresh - ${DRINK_PRICE} dollars, +20 HP`, act: () => {
        if (!charge(this.game, DRINK_PRICE, 'kart fuel')) { this.game.bus.emit('toast', { big: 'KART CIRCUIT', small: `Fuel is ${DRINK_PRICE} dollars` }); return; }
        this.game.player.health = Math.min(100, this.game.player.health + DRINK_PRICE * 2);
        this.game.bus.emit('toast', { big: 'PIT REFRESH!', small: '+20 HP - back to the track' });
      } });
    }
  }

  busy() { return this.racing || this.lightRace; }

  dispose() {
    this.disposed = true;
    this.lightRace = false;
    if (this.parkedCar && !this.parkedCar.destroyed && this.game.player.vehicle !== this.parkedCar) {
      try { this.game.removeVehicle(this.parkedCar); } catch { /* already gone */ }
    }
    this.parkedCar = null;
    this.ring?.remove(); this.ring = null;
    this.gantryMat?.dispose(); this.gantryMat = null;
    this.wetDiscs?.dispose(); this.wetDiscs = null;
    this.hint.remove(); this.hud.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      if ((o as any).userData?.prop) return;
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry.dispose();
    });
    delete (this.game as any).kartCircuit;
  }
}
