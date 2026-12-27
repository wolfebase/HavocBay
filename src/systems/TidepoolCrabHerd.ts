import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { charge } from '../core/Wallet';
import { PAY } from './Bank';

const CX = -630, CZ = 1982, GY = 4;
const NEAR = 300;
const N_POOL = 6, N_CRAB = 18, RUN_S = 120, PENALTY = 10;
const POOL_Z = CZ + 10;
const POOL_X = [-25, -15, -5, 5, 15, 25];
const BREATH_RATE = 0.9; // rad/s: one breath about 7 s

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);

interface Crab { pool: number; x: number; z: number; dir: number; phase: number; herded: boolean }

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = paint(geo, hex);
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

export class TidepoolCrabHerd implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group(); // rest front only: turquoise CRAB neon + one 2.5 m ring
  private live = new THREE.Group(); // pools, crabs, coral front, lamp, props, car - a herd run only
  private crabs: Crab[] = [];
  private crabMesh: THREE.InstancedMesh | null = null;
  private pools!: InstBatch;
  private restRing!: InstHandle;
  private lampMat = mats.unique({ color: 0x0a2a2e, emissive: 0x35e0ff, emissiveIntensity: 1.2, roughness: 0.4 });
  private lampOrb: THREE.Mesh | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private herds = 0;
  private poolIdx = 0;
  private timeLeft = RUN_S;
  private breathT = 0;
  private lastPoolScale: number[] = [];
  private lastPoolCol: number[] = [];
  private car: { destroyed?: boolean } | null = null;
  private gy = GY;

  constructor(private game: Game) {
    (game as any).tidepoolCrabHerd = this;
    this.group.name = 'tidepool-crab-herd';
    this.live.name = 'tidepool-crab-herd-live';
    this.live.visible = false;
    this.group.add(this.live);
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat island fallback */ }
    this.buildFront();
    this.buildCrabs();
    // Rest front: turquoise CRAB neon (the one rest sign) and one ring, scale 2.5 (< 3 m), on dry ground.
    props.add(this.group, 'neon', { x: CX + 5, y: this.gy + 4.2, z: CZ + 3, rotY: Math.PI, text: 'CRAB', color: 0x35e0ff });
    this.restRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.5, color: 0x35e0ff, owner: this.group });
    // 6 pools in one SharedInst batch (discs breathe via scale/colour).
    this.pools = inst.batch('disc', N_POOL, { owner: this.live });
    this.pools.visible = false;
    for (let i = 0; i < N_POOL; i++) {
      _m.makeTranslation(CX + POOL_X[i], this.gy + 0.07, POOL_Z);
      this.pools.setMatrixAt(i, _m);
      this.pools.setColorAt(i, _c.setHex(0x35e0ff));
      this.lastPoolScale.push(-1); this.lastPoolCol.push(-1);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'crabherd', name: 'CRAB HERD', glyph: 'C', bg: '#35e0ff',
      rows: () => [
        { t: 'Tidepool Crab Herd', s: this.active ? `${this.herds}/${N_POOL} pools - ${Math.ceil(this.timeLeft)}s left` : `Herd pays ${PAY.job} dollars`, c: '#35e0ff' },
        { t: 'Herd crabs', s: this.active ? 'Herd live - tap on the breath' : `Start - ${PAY.petty} dollars`, act: () => this.start() },
      ],
    });
  }

  private buildFront() {
    // Coral tidepool front: one merged, vertex-coloured mesh (sand ledge, coral rim, rock). 1 material.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < N_POOL; i++) {
      const cx = CX + POOL_X[i];
      parts.push(part(new THREE.CylinderGeometry(5.2, 5.8, 0.3, 18), 0xe8d8a8, cx, this.gy + 0.08, POOL_Z));
      for (let j = 0; j < 6; j++) {
        const a = (j / 6) * Math.PI * 2 + i * 0.4;
        const coral = j % 3 === 0 ? 0xff6a8a : j % 3 === 1 ? 0xff9f43 : 0x35c8b0;
        parts.push(part(new THREE.DodecahedronGeometry(0.55 + (j % 3) * 0.22, 0), coral, cx + Math.cos(a) * 4.9, this.gy + 0.35, POOL_Z + Math.sin(a) * 4.9, 0.3, a, 0.2));
      }
      parts.push(part(new THREE.DodecahedronGeometry(0.9, 0), 0x8a8f96, cx - 4.2, this.gy + 0.4, POOL_Z - 4.6, 0.2, 0.5, 0.1));
      parts.push(part(new THREE.DodecahedronGeometry(0.8, 0), 0x6f7a84, cx + 4.2, this.gy + 0.4, POOL_Z + 4.6, 0.4, 1.1, 0.3));
    }
    // Dry-edge bank the car and props stand on.
    parts.push(part(new THREE.BoxGeometry(56, 0.3, 4), 0xe8d8a8, CX, this.gy + 0.06, CZ - 8));
    parts.push(part(new THREE.BoxGeometry(56, 0.3, 4), 0xdcc78e, CX, this.gy + 0.06, CZ - 4));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.live.add(mesh);
    }
    // Herd lamp: one pole + orb on the single unique emissive material.
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 3.4, 8), mats.std({ color: 0x3a3d42, roughness: 0.5, metalness: 0.5 }));
    pole.position.set(CX + 7, this.gy + 1.7, CZ - 6); pole.castShadow = false;
    this.lampOrb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 12, 10), this.lampMat);
    this.lampOrb.position.set(CX + 7, this.gy + 3.6, CZ - 6); this.lampOrb.castShadow = false;
    this.live.add(pole, this.lampOrb);
    // Live props: lamp, floodlight, stall, desk, cones (5 live + rest neon = 6 total).
    props.add(this.live, 'lamp', { x: CX - 7, z: CZ - 6 });
    props.add(this.live, 'floodlight', { x: CX - 10, z: CZ - 8, rotY: 0.4 });
    props.add(this.live, 'stall', { x: CX - 4, z: CZ - 7, rotY: 0.1, text: 'CRAB HERD', color: 0x35e0ff });
    props.add(this.live, 'desk', { x: CX + 3, z: CZ - 7, rotY: -0.2, text: 'HERD' });
    props.add(this.live, 'cones', { x: CX + 10, z: CZ - 6, rotY: 0.5 });
  }

  private buildCrabs() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.SphereGeometry(0.42, 10, 8), 0xd83a2a, 0, 0.22, 0));
    parts.push(part(new THREE.SphereGeometry(0.3, 8, 6), 0xe8552f, -0.55, 0.2, 0.28));
    parts.push(part(new THREE.SphereGeometry(0.3, 8, 6), 0xe8552f, 0.55, 0.2, 0.28));
    parts.push(part(new THREE.SphereGeometry(0.09, 6, 5), 0x141414, -0.14, 0.42, 0.28));
    parts.push(part(new THREE.SphereGeometry(0.09, 6, 5), 0x141414, 0.14, 0.42, 0.28));
    for (let i = 0; i < 4; i++) {
      const sx = i < 2 ? -1 : 1, sz = i % 2 === 0 ? -1 : 1;
      parts.push(part(new THREE.BoxGeometry(0.36, 0.07, 0.09), 0xb82e1e, sx * 0.5, 0.1, sz * 0.35, 0.4 * sz, 0, 0.3 * sx));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.crabMesh = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }), N_CRAB);
    this.crabMesh.castShadow = false; this.crabMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.crabMesh.visible = false;
    this.live.add(this.crabMesh);
    for (let i = 0; i < N_CRAB; i++) {
      const pool = i % N_POOL;
      const a = (i / 3) * 2.1 + pool;
      this.crabs.push({ pool, x: CX + POOL_X[pool] + Math.cos(a) * 2.2, z: POOL_Z + Math.sin(a) * 2.2, dir: a, phase: i * 0.7, herded: false });
    }
  }

  private poolPhase(i: number): number { return this.breathT * BREATH_RATE + i * 1.0472; }
  private inhaling(i: number): boolean { return Math.cos(this.poolPhase(i)) > 0; }
  private breathOf(i: number): number { return 0.5 + 0.5 * Math.sin(this.poolPhase(i)); } // 0 exhale .. 1 inhale

  private resetPool(i: number) {
    for (const cr of this.crabs) {
      if (cr.pool !== i) continue;
      cr.herded = false;
      const a = cr.phase;
      cr.x = CX + POOL_X[i] + Math.cos(a) * 2.6;
      cr.z = POOL_Z + Math.sin(a) * 2.6;
      cr.dir = a;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private cue(path: string, volume = 0.5) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.gy + 2, POOL_Z) });
  }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'crab herd')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to start`); return; }
    this.active = true; this.herds = 0; this.poolIdx = 0; this.timeLeft = RUN_S;
    this.live.visible = true; this.pools.visible = true; this.crabMesh && (this.crabMesh.visible = true);
    this.resetPool(0);
    this.spawnCar();
    this.game.bus.emit('mission', { kind: 'start', id: 'tidepool-crab-herd', text: `Herd ${N_POOL} pools on the breath - pays ${PAY.job} dollars` });
    this.game.hud.toast('CRAB HERD', `Herd on the breath - ${N_POOL} pools in ${RUN_S / 60} minutes`);
    this.cue('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
  }

  private spawnCar() {
    if (this.car) return;
    const kind = 'sedan';
    try {
      const v: any = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 16, this.gy + 0.9, CZ - 10), Math.PI / 2, 0x35e0ff);
      v.input && (v.input.handbrake = true);
      this.car = v;
    } catch { /* no car this run */ }
  }
  private removeCar() {
    const c: any = this.car; this.car = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* already gone */ } }
  }

  stop(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.live.visible = false; this.pools.visible = false; this.crabMesh && (this.crabMesh.visible = false);
    this.removeCar();
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'crab herd' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tidepool-crab-herd', text: `${N_POOL} pools herded - +${PAY.job} dollars` });
      this.game.hud.toast('HERD BANKED!', `+${PAY.job} dollars - all ${N_POOL} pools on the breath`);
      this.cue('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidepool-crab-herd', text: why || 'Herd over' });
      this.game.hud.toast('HERD OVER', why || `${this.herds}/${N_POOL} pools herded`);
    }
    this.setHud('');
  }
  cancel() { this.stop(false, 'Herd called off'); }
  abort() { this.stop(false, 'Herd called off'); }

  /** Herd tap. Succeeds only while the current pool breathes in; a held-breath tap costs 10 s. */
  herd() {
    if (!this.active) return;
    const i = this.poolIdx;
    if (this.inhaling(i)) {
      this.herds++;
      for (const cr of this.crabs) if (cr.pool === i) cr.herded = true;
      this.cue('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.45);
      if (this.herds >= N_POOL) { this.stop(true); return; }
      this.poolIdx++;
      this.resetPool(this.poolIdx);
      this.game.hud.toast(`POOL HERDED ${this.herds}/${N_POOL}`, 'Next pool - tap while it breathes in');
    } else {
      this.timeLeft -= PENALTY;
      this.game.hud.toast('HELD BREATH!', 'Tap only while the pool breathes in -10 seconds');
      this.cue('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.45);
    }
  }

  private stepCrabs(d: number) {
    const p = this.game.player.position;
    const rain = (this.game as any).weather?.raining === true;
    for (const cr of this.crabs) {
      const i = cr.pool;
      if (cr.herded) continue;
      if (!this.inhaling(i)) continue; // a crab only moves while its pool breathes in
      const cx = CX + POOL_X[i];
      const dx = p.x - cr.x, dz = p.z - cr.z;
      const pd = Math.hypot(dx, dz);
      const flee = pd < 6 && !this.game.player.vehicle;
      if (flee && pd > 0.01) cr.dir = Math.atan2(-dx, -dz);
      else if (i === this.poolIdx && this.active) cr.dir += Math.sin(this.breathT * 1.3 + cr.phase) * d * 1.2;
      const speed = (flee ? 2.6 : 0.6) * (rain ? 0.85 : 1);
      cr.x += Math.sin(cr.dir) * speed * d;
      cr.z += Math.cos(cr.dir) * speed * d;
      const ox = cr.x - cx, oz = cr.z - POOL_Z;
      if (ox * ox + oz * oz > 16.5 * 16.5) { cr.x = cx + ox * 0.85; cr.z = POOL_Z + oz * 0.85; }
    }
    // Write instanced matrices only when the pool was inhaling (or first frame).
    if (this.crabMesh) {
      for (let i = 0; i < this.crabs.length; i++) {
        const cr = this.crabs[i];
        const bob = this.inhaling(cr.pool) ? Math.abs(Math.sin(this.breathT * 8 + cr.phase)) * 0.05 : 0;
        _e.set(0, cr.dir, 0); _q.setFromEuler(_e);
        _p.set(cr.x, this.gy + 0.02 + bob, cr.z);
        _m.compose(_p, _q, _s);
        this.crabMesh.setMatrixAt(i, _m);
      }
      this.crabMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private stepPools() {
    for (let i = 0; i < N_POOL; i++) {
      const scale = 3.4 + this.breathOf(i) * 1.2;
      const colStep = this.inhaling(i) ? 3 : 1;
      if (Math.abs(scale - this.lastPoolScale[i]) > 0.05) {
        this.lastPoolScale[i] = scale;
        _m.makeTranslation(CX + POOL_X[i], this.gy + 0.07, POOL_Z);
        _m.scale(_s.set(scale, 1, scale));
        this.pools.setMatrixAt(i, _m);
      }
      if (colStep !== this.lastPoolCol[i]) {
        this.lastPoolCol[i] = colStep;
        this.pools.setColorAt(i, _c.setHex(i === this.poolIdx && this.active ? (this.inhaling(i) ? 0x7dff6a : 0xffd23f) : (this.inhaling(i) ? 0x35e0ff : 0x1a7f9e)));
      }
    }
    if (this.lampMat) this.lampMat.emissiveIntensity = 0.8 + (this.active ? this.breathOf(this.poolIdx) : 0.4) * 1.4;
    if (this.lampOrb) this.lampOrb.position.y = this.gy + 3.6 + Math.sin(this.breathT * 1.4) * 0.06;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.breathT += Math.min(dt, 0.05);
    if (this.live.visible) { this.stepPools(); this.stepCrabs(Math.min(dt, 0.05)); }
    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.stop(false, `Time up - ${this.herds}/${N_POOL} pools herded`); return; }
      const inhale = this.inhaling(this.poolIdx);
      this.setHud(`CRAB HERD ${this.herds}/${N_POOL} - ${Math.ceil(this.timeLeft)}s - ${inhale ? 'BREATHING IN - TAP NOW!' : 'hold ... wait for the breath'}`);
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) this.setHud(`CRAB HERD - ${N_POOL} pools pay ${PAY.job} dollars`);
    }
    this.offers();
  }

  private offers() {
    const g = this.game;
    if (g.player.vehicle || g.dead) return;
    const interact = (g as any).interact;
    if (!interact?.offer) return;
    const p = g.player.position;
    if (!this.active) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({
          id: 'tidepool-crab-herd-start', x: CX, y: this.gy + 1, z: CZ, r: 4, priority: 3,
          label: `Start Breath Herd - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    const cx = CX + POOL_X[this.poolIdx];
    if ((p.x - cx) ** 2 + (p.z - POOL_Z) ** 2 < 25) {
      interact.offer({
        id: 'tidepool-crab-herd-herd', x: cx, y: this.gy + 1, z: POOL_Z, r: 5, priority: 4,
        label: this.inhaling(this.poolIdx) ? `Herd pool ${this.poolIdx + 1}/${N_POOL} - breathing in!` : `Herd pool ${this.poolIdx + 1}/${N_POOL} - held breath, wait`,
        act: () => this.herd(),
      });
    }
  }

  busy(): boolean { return this.active; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry) m.geometry.dispose(); });
    this.restRing?.remove();
    this.pools.dispose();
    this.lampMat.dispose();
    this.hud?.remove();
    delete (this.game as any).tidepoolCrabHerd;
  }
}
