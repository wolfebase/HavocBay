/**
 * S2479 Trailer Pendulum Drop - pump the swing, drop the crate.
 * Flat open lot at (1293, -110), ground y 12.5, open 10:00-19:00.
 * A van hauls a trailer whose crate hangs on a cable like a pendulum.
 * Braking throws the crate forward, steering throws it sideways: pump
 * the swing until the hanging crate is over a target ring, then hold
 * the prompt to drop. Ring drop pays PAY.petty, 4 rings pay PAY.job
 * (+PAY.score for a flawless run with no swing dying), a ground drop
 * costs PAY.petty. 5-minute runs, PAY.petty entry.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = 1293, CZ = -110;
const GY = 12.5;
const NEAR = 300;
const OPEN_H = 10, CLOSE_H = 19;
const DURATION = 300;
const L = 3.0; // cable length, metres
const PIVOT_Y = 3.4, PIVOT_Z = -4.6; // pivot in rig (car) local space, rear of trailer
const BODY_OFF = 0.74; // van body-origin height above ground at rest (rideH)
const START = { x: 1283, z: -110 };
const RINGS: readonly (readonly [number, number])[] = [
  [1268, -100], [1298, -100], [1268, -128], [1298, -128],
];
const RING_R = 2.2;
const ACCENT = 0xffb400;

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
const _fwd = new THREE.Vector3(), _right = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4();

interface Falling { mesh: THREE.Mesh; x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number; scored: boolean }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  const f = g.index ? g.toNonIndexed() : g;
  f.deleteAttribute('uv');
  return f;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(g, hex);
}

export class TrailerPendulumDrop implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings!: InstBatch;
  private blip: Blip = { x: RINGS[0][0], z: RINGS[0][1], color: '#ffb400', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private van: Vehicle | null = null;
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private hits = 0;
  private scored: boolean[] = [false, false, false, false];
  private loaded = true;
  private theta = 0; private omega = 0; // forward swing
  private phi = 0; private phiV = 0; // sideways swing
  private prevSpeed = 0; private prevLat = 0;
  private pumped = false;
  private flawless = true;
  private travelled = 0;
  private reloadT = 0;
  private cable: THREE.Mesh;
  private crateMesh: THREE.Mesh;
  private crateGeo: THREE.BufferGeometry;
  private falling: Falling[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).trailerPendulumDrop = this;
    this.group.name = 'trailer-pendulum-drop';
    this.dyn.name = 'trailer-pendulum-drop-dyn';
    this.buildStatic();
    this.rings = inst.batch('ring', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R) });
    for (let i = 0; i < RINGS.length; i++) this.rings.setMatrixAt(i, _m.makeTranslation(RINGS[i][0], GY + 0.06, RINGS[i][1]));
    this.crateGeo = this.makeCrateGeo();
    this.crateMesh = new THREE.Mesh(this.crateGeo, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.crateMesh.castShadow = false;
    this.cable = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1, 6), mats.std({ color: 0x222222, roughness: 0.6, metalness: 0.6 }));
    this.cable.geometry.translate(0, 0.5, 0); // base at origin, extends +y
    this.geos.push(this.cable.geometry);
    this.dyn.add(this.buildTrailer());
    this.dyn.add(this.cable);
    this.dyn.add(this.crateMesh);
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    try { this.van = this.game.spawnVehicle('van', new THREE.Vector3(START.x, GY + 0.9, START.z), 0, 0x2a6fd8); } catch { this.van = null; }
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      hits: this.hits,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      loaded: this.loaded,
      swingDeg: Math.round(Math.hypot(this.theta, this.phi) * 57.3),
      pumped: this.pumped,
      flawless: this.flawless,
      hoursOpen: this.hoursOpen(),
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(62, 0.16, 46), CX, GY + 0.08, CZ, 0x4a4f55)); // lot pad
    parts.push(part(new THREE.BoxGeometry(62, 0.06, 1.2), CX, GY + 0.18, CZ - 23, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(62, 0.06, 1.2), CX, GY + 0.18, CZ + 23, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.06, 46), CX - 31, GY + 0.18, CZ, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.06, 46), CX + 31, GY + 0.18, CZ, 0xffb400));
    // launch pad stripes behind the van
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(1.1, 0.06, 8), START.x - 4 + i * 2.4, GY + 0.18, START.z + 9, 0x3cdc5a));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.receiveShadow = true; mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'gantry', { x: START.x, y: GY, z: START.z - 6, rotY: Math.PI / 2, text: 'PENDULUM DROP', color: ACCENT });
    props.add(this.group, 'cones', { x: CX + 22, y: GY, z: CZ - 18, rotY: Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'cones', { x: CX - 22, y: GY, z: CZ + 18, rotY: -Math.PI / 2, color: 0xd8322a });
    props.add(this.group, 'lamp', { x: CX + 26, y: GY, z: CZ - 20 });
    props.add(this.group, 'floodlight', { x: CX - 26, y: GY, z: CZ + 20, rotY: Math.PI });
    props.add(this.group, 'crates', { x: CX + 24, y: GY, z: CZ + 14, rotY: 0.4 });
    props.add(this.group, 'pallets', { x: CX - 24, y: GY, z: CZ - 14, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: START.x + 9, y: GY, z: START.z - 9, rotY: 0.2, color: 0x2f8f5b });
  }

  private makeCrateGeo(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.15, 1.15, 1.15), 0, 0, 0, 0x9a6a35));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.14, 1.2), 0, 0.55, 0, 0x6e4525));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.14, 1.2), 0, -0.55, 0, 0x6e4525));
    parts.push(part(new THREE.BoxGeometry(0.16, 1.15, 1.16), 0, 0, 0, 0x6e4525));
    const geo = mergeGeometries(parts, false) ?? new THREE.BoxGeometry(1.15, 1.15, 1.15);
    parts.forEach((g) => g.dispose());
    this.geos.push(geo);
    return geo;
  }

  private buildTrailer(): THREE.Group {
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.9, 0.22, 4.2), 0, 0.85, -3.2, 0x39434e)); // bed
    parts.push(part(new THREE.BoxGeometry(0.14, 0.14, 2.6), 0, 0.75, -1.9, 0x6a727c)); // tow bar
    parts.push(part(new THREE.BoxGeometry(1.7, 0.5, 0.18), 0, 1.25, -5.2, 0x2a6fd8)); // tail board
    parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 3.3, 7), 0, 1.7, PIVOT_Z, 0x222831)); // pivot mast
    parts.push(part(new THREE.BoxGeometry(0.5, 0.14, 0.5), 0, PIVOT_Y + 0.05, PIVOT_Z, ACCENT)); // pivot cap
    for (const sx of [-0.95, 0.95]) {
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.42, 0.28, 12), sx, 0.42, -4.3, 0x16181b, 0, 0, Math.PI / 2));
      parts.push(part(new THREE.CylinderGeometry(0.42, 0.42, 0.28, 12), sx, 0.42, -2.1, 0x16181b, 0, 0, Math.PI / 2));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      g.add(mesh);
    }
    return g;
  }

  private resetVan() {
    if (!this.van || this.van.destroyed) {
      try { this.van = this.game.spawnVehicle('van', new THREE.Vector3(START.x, GY + 0.9, START.z), 0, 0x2a6fd8); } catch { this.van = null; }
      return;
    }
    try {
      this.van.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.van.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.van.body.setTranslation({ x: START.x, y: GY + 0.9, z: START.z }, true);
      this.van.body.setRotation(_q.setFromAxisAngle(_up, 0), true);
      this.van.input = { throttle: 0, steer: 0, handbrake: true };
    } catch { /* gone */ }
  }

  private start() {
    if (this.state === 'active' || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('LOT CLOSED', `Pendulum drop runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'pendulum drop entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.resetVan();
    if (!this.van) { this.game.hud.toast('NO VAN', 'Try again in a moment'); return; }
    if (this.game.player.vehicle && this.game.player.vehicle !== this.van) { try { this.game.player.exit(); } catch { /* gone */ } }
    try { this.game.player.enter(this.van); } catch { /* gone */ }
    this.state = 'active'; this.timeLeft = DURATION;
    this.hits = 0; this.scored = [false, false, false, false];
    this.loaded = true; this.theta = 0.2; this.omega = 0; this.phi = 0; this.phiV = 0;
    this.prevSpeed = 0; this.prevLat = 0; this.pumped = false; this.flawless = true; this.travelled = 0; this.reloadT = 0;
    for (let i = 0; i < RINGS.length; i++) this.rings.handles[i].setColor(ACCENT);
    this.game.bus.emit('mission', { kind: 'start', id: 'trailer-pendulum-drop', text: 'Brake to pump the swing, drop 4 crates in rings' });
    this.game.hud.toast('PENDULUM DROP', 'Drive slow - brake to build the swing, hold the prompt to drop');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { this.finish(false, 'Run ended'); }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (this.game.player.vehicle === this.van) { try { this.game.player.exit(); } catch { /* gone */ } }
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'pendulum drop - 4 rings' });
      let extra = '';
      if (this.flawless) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'pendulum drop - flawless swing' }); extra = ` + flawless ${PAY.score} dollars`; }
      this.game.bus.emit('mission', { kind: 'pass', id: 'trailer-pendulum-drop' });
      this.game.hud.toast('ALL 4 RINGS', `+${PAY.job} dollars${extra}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'trailer-pendulum-drop' });
      this.game.hud.toast('DROP OVER', why || `Only ${this.hits}/4 rings`);
    }
    this.loaded = true; this.theta = 0.15; this.omega = 0; this.phi = 0; this.phiV = 0;
    this.setHud('');
  }

  private release() {
    if (this.state !== 'active' || !this.loaded || !this.van || this.van.destroyed) return;
    const v = this.van;
    const mesh = new THREE.Mesh(this.crateGeo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.castShadow = false;
    const c = this.crateWorld(_v);
    let lv = { x: 0, y: 0, z: 0 };
    try { lv = v.body.linvel(); } catch { /* gone */ }
    _fwd.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
    _right.set(Math.cos(v.yaw), 0, -Math.sin(v.yaw));
    mesh.position.set(c.x, c.y, c.z);
    this.dyn.add(mesh);
    this.falling.push({
      mesh, x: c.x, y: c.y, z: c.z,
      vx: lv.x + _fwd.x * L * this.omega * Math.cos(this.theta) + _right.x * L * this.phiV * Math.cos(this.phi),
      vy: 0,
      vz: lv.z + _fwd.z * L * this.omega * Math.cos(this.theta) + _right.z * L * this.phiV * Math.cos(this.phi),
      age: 0, scored: false,
    });
    this.loaded = false; this.reloadT = 0.9;
    this.crateMesh.visible = false; this.cable.visible = false;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  /** Crate world position from the hanging pendulum (scratch out). */
  private crateWorld(out: THREE.Vector3): THREE.Vector3 {
    const v = this.van;
    if (!v || v.destroyed) return out.set(START.x, GY + 2, START.z);
    _fwd.set(Math.sin(v.yaw), 0, Math.cos(v.yaw));
    _right.set(Math.cos(v.yaw), 0, -Math.sin(v.yaw));
    const px = v.position.x + _fwd.x * PIVOT_Z;
    const pz = v.position.z + _fwd.z * PIVOT_Z;
    const py = v.position.y - BODY_OFF + PIVOT_Y;
    out.set(
      px + _fwd.x * L * Math.sin(this.theta) + _right.x * L * Math.sin(this.phi),
      py - L * Math.cos(this.theta) * Math.cos(this.phi),
      pz + _fwd.z * L * Math.sin(this.theta) + _right.z * L * Math.sin(this.phi),
    );
    return out;
  }

  private syncRig(dt: number) {
    const v = this.van;
    if (!v || v.destroyed) { this.dyn.visible = false; return; }
    this.dyn.visible = true;
    this.dyn.position.set(v.position.x, v.position.y - BODY_OFF, v.position.z);
    this.dyn.rotation.y = v.yaw;
    if (this.state === 'active' && this.loaded) {
      // pendulum driven by car acceleration: braking throws the crate forward
      const sp = v.speed;
      const a = THREE.MathUtils.clamp((sp - this.prevSpeed) / Math.max(dt, 1e-4), -14, 14);
      this.omega += (-(9.81 / L) * Math.sin(this.theta) - (a / L) * Math.cos(this.theta) - 0.14 * this.omega) * dt;
      this.theta += this.omega * dt;
      let lat = 0;
      try { const lv = v.body.linvel(); lat = lv.x * Math.cos(v.yaw) - lv.z * Math.sin(v.yaw); } catch { /* gone */ }
      const aLat = THREE.MathUtils.clamp((lat - this.prevLat) / Math.max(dt, 1e-4), -12, 12);
      this.phiV += (-(9.81 / L) * Math.sin(this.phi) - (aLat / L) * Math.cos(this.phi) - 0.2 * this.phiV) * dt;
      this.phi += this.phiV * dt;
      this.prevSpeed = sp; this.prevLat = lat;
      const amp = Math.hypot(this.theta, this.phi);
      if (amp > 0.45) this.pumped = true;
      this.travelled += Math.abs(sp) * dt;
      if (this.travelled > 4 && amp < 0.05 && this.pumped) this.flawless = false;
      if (Math.abs(v.speedKmh) > 55) this.flawless = false;
    } else {
      this.theta = Math.sin(this.game.time * 0.7) * 0.16;
      this.phi = Math.sin(this.game.time * 0.55 + 1.3) * 0.1;
      this.omega = 0; this.phiV = 0; this.prevSpeed = 0; this.prevLat = 0;
    }
    const c = this.crateWorld(_v);
    this.crateMesh.visible = this.loaded;
    this.cable.visible = this.loaded;
    if (this.loaded) {
      this.crateMesh.position.set(c.x, c.y, c.z);
      this.crateMesh.rotation.set(this.theta * 0.4, 0, -this.phi * 0.4);
      // crate in rig-local space (inverse yaw about the rig origin)
      const dx = c.x - this.dyn.position.x, dz = c.z - this.dyn.position.z;
      _v2.set(dx * Math.cos(v.yaw) - dz * Math.sin(v.yaw), c.y - this.dyn.position.y, dx * Math.sin(v.yaw) + dz * Math.cos(v.yaw));
      const px = 0, py = PIVOT_Y, pz = PIVOT_Z;
      _fwd.set(_v2.x - px, _v2.y - py, _v2.z - pz);
      const len = Math.max(_fwd.length(), 1e-4); _fwd.divideScalar(len);
      this.cable.position.set(px, py, pz);
      this.cable.scale.set(1, len, 1);
      this.cable.quaternion.setFromUnitVectors(_up, _fwd);
    }
  }

  private stepFalling(dt: number) {
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const f = this.falling[i];
      f.age += dt;
      f.vy -= 9.81 * dt;
      f.x += f.vx * dt; f.y += f.vy * dt; f.z += f.vz * dt;
      if (f.y <= GY + 0.6) {
        f.y = GY + 0.6;
        if (!f.scored) {
          f.scored = true;
          let best = -1, bestD = 1e9;
          for (let r = 0; r < RINGS.length; r++) {
            const d = (f.x - RINGS[r][0]) ** 2 + (f.z - RINGS[r][1]) ** 2;
            if (d < bestD) { bestD = d; best = r; }
          }
          if (best >= 0 && bestD <= RING_R * RING_R && !this.scored[best]) {
            this.scored[best] = true; this.hits++;
            this.rings.handles[best].setColor(0x3cdc5a);
            this.game.bus.emit('cash', { amount: PAY.petty, reason: 'crate in ring' });
            this.game.hud.toast(`RING ${this.hits}/4`, `+${PAY.petty} dollars`);
            try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
            if (this.hits >= 4 && this.state === 'active') { this.finish(true); return; }
          } else {
            const took = takeUpTo(this.game, PAY.petty, 'crate missed ring');
            this.game.hud.toast('CRATE DOWN', took > 0 ? `Missed - ${took} dollars` : 'Missed the ring');
            try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
          }
        }
      }
      f.mesh.position.set(f.x, f.y, f.z);
      f.mesh.rotation.x += dt * 1.2;
      if (f.age > 3) {
        this.dyn.remove(f.mesh);
        this.falling.splice(i, 1);
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (this.state !== 'active' && camFar) { this.group.visible = false; this.dyn.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const p = this.game.player?.position;
    if (this.state === 'active') {
      if (this.game.dead) { this.finish(false, 'Run over'); return; }
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      if (!this.loaded) { this.reloadT -= d; if (this.reloadT <= 0) { this.loaded = true; this.crateMesh.visible = true; this.cable.visible = true; } }
      this.syncRig(d);
      this.stepFalling(d);
      const v = this.van;
      const swing = Math.round(Math.hypot(this.theta, this.phi) * 57.3);
      this.setHud(`${this.hits}/4 rings - ${Math.ceil(this.timeLeft)}s - swing ${swing} deg${this.pumped ? ' READY' : ' - brake to pump'}`);
      // first unscored ring gets the blip
      for (let i = 0; i < RINGS.length; i++) if (!this.scored[i]) { this.blip.x = RINGS[i][0]; this.blip.z = RINGS[i][1]; break; }
      this.game.frameBlips.push(this.blip);
      const inter = (this.game as any).interact;
      if (inter && v && !v.destroyed && this.loaded && this.game.player.vehicle === v) {
        inter.offer({
          id: 'trailer-pendulum-drop-release', x: v.position.x, y: GY + 1, z: v.position.z, r: 9, priority: 9, hold: 0.5, vehicleOk: true,
          label: `Hold to drop crate - swing ${swing} degrees`,
          act: () => this.release(),
        });
      }
      return;
    }
    this.syncRig(d);
    this.stepFalling(d);
    if (!p) return;
    const nearStart = (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 49;
    const inter = (this.game as any).interact;
    if (!this.hoursOpen()) {
      this.setHud('');
      if (inter && nearStart) inter.offer({
        id: 'trailer-pendulum-drop-closed', x: START.x, y: GY + 1, z: START.z, r: 7, priority: 3, vehicleOk: true,
        label: `Pendulum drop ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.game.hud.toast('LOT CLOSED', `Runs ${OPEN_H}:00-${CLOSE_H}:00`),
      });
      return;
    }
    this.setHud(nearStart ? `Pendulum drop - entry ${PAY.petty} dollars` : '');
    if (inter && nearStart) inter.offer({
      id: 'trailer-pendulum-drop-start', x: START.x, y: GY + 1, z: START.z, r: 7, priority: 8, vehicleOk: true,
      label: `Trailer pendulum drop - entry ${PAY.petty} dollars, 4 rings pay ${PAY.job} dollars`,
      act: () => this.start(),
    });
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') { this.state = 'idle'; try { if (this.game.player.vehicle === this.van) this.game.player.exit(); } catch { /* gone */ } }
    if (this.van && this.game.player.vehicle !== this.van && !this.van.destroyed) { try { this.game.removeVehicle(this.van); } catch { /* gone */ } }
    this.van = null;
    for (const f of this.falling) this.dyn.remove(f.mesh);
    this.falling.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.rings.dispose();
    for (const g of this.geos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).trailerPendulumDrop;
  }
}
