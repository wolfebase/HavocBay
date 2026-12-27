import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 926, CZ = 260;            // start gantry, flat field (ground ~1.7 m)
const NEAR = 300;
const LOCKS = [938, 950, 962, 974];  // gate x positions, east along the canal
const X_MIN = 924, X_MAX = 982, Z_MIN = 254.8, Z_MAX = 265.2;
const RUN_S = 360;                   // 6 minutes
const GATE_W = 12;                   // channel width
const FILL_S = 11, FULL_S = 9, DRAIN_S = 11, EMPTY_S = 6;

type LockState = 'fill' | 'full' | 'drain' | 'empty';
interface Lock {
  x: number; state: LockState; t: number; level: number;
  water: THREE.Mesh; waterMat: THREE.MeshStandardMaterial;
  left: THREE.Group; right: THREE.Group; passed: boolean; stranded: boolean; penalized: boolean;
}
interface Rival { group: THREE.Group; x: number; z: number; dir: number; speed: number; phase: number }

const _col = new THREE.Color();
const _tmp = new THREE.Vector3();
const _ringM = new THREE.Matrix4();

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
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
  m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
  return m;
}

/** Canal Gate Race: the water is the timer. Each lock fills, holds full for a few seconds,
 *  then drains. Sail through the gate only while it is full - enter early and the
 *  draining lock strands you behind the gate; linger inside when the window shuts and
 *  you miss the opening. Pass 4 locks in 6 minutes pays PAY.big. */
export class CanalGateRace implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private locks: Lock[] = [];
  private rivals: Rival[] = [];
  private rings: ReturnType<typeof inst.batch> | null = null;
  private boat = new THREE.Group();
  private boatMat: THREE.MeshStandardMaterial;
  private myMats: THREE.Material[] = [];
  private car: Vehicle | null = null;
  private carSpawned = false;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#3fd8ff', size: 9 };
  private running = false;
  private left = RUN_S;
  private target = 0;
  private bx = CX; private bz = CZ; private heading = Math.PI / 2; private surge = 0;
  private checkAcc = 0; private prevHour = -1; private runT = 0; private ringSig = '';

  constructor(private game: Game) {
    (game as any).canalGateRace = this;
    this.group.name = 'canal-gate-race';
    this.game.gfx.scene.add(this.group);
    const y = this.yAt(CX, CZ);
    this.buildCanal(y);
    this.buildLocks(y);
    this.buildDressing(y);
    this.boatMat = mats.unique({ color: 0x222222 });
    this.buildBoat();
    this.buildRivals();
    this.rings = inst.batch('ring', LOCKS.length + 1, { owner: this.group, color: 0x3fd8ff });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bdf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private yAt(x: number, z: number): number { return this.game.city?.heightAt(x, z) ?? 1.7; }

  private buildCanal(y: number) {
    const parts: THREE.BufferGeometry[] = [];
    // banks: raised concrete edges, lock-house footings and stone posts
    for (const side of [-1, 1]) {
      part(parts, new THREE.BoxGeometry(62, 1.4, 1.2), 0x8b9299, 953, y + 0.55, CZ + side * (GATE_W / 2 + 0.6));
      part(parts, new THREE.BoxGeometry(62, 0.5, 0.5), 0x5c646b, 953, y + 1.35, CZ + side * (GATE_W / 2 + 0.6));
      for (let i = 0; i < 9; i++) part(parts, new THREE.BoxGeometry(0.7, 1.9, 0.7), 0xa8b0b8, 927 + i * 7, y + 0.8, CZ + side * (GATE_W / 2 + 0.4));
    }
    for (const gx of LOCKS) {
      part(parts, new THREE.BoxGeometry(3.2, 2.2, GATE_W + 3.4), 0x9aa2a9, gx, y + 0.75, CZ);
      part(parts, new THREE.BoxGeometry(3.6, 0.4, GATE_W + 3.8), 0x6d757d, gx, y + 2.0, CZ);
      part(parts, new THREE.BoxGeometry(2.2, 3.4, 2.2), 0x7a4a2e, gx - 2, y + 1.6, CZ - GATE_W / 2 - 2.2);
      part(parts, new THREE.BoxGeometry(2.2, 3.4, 2.2), 0x7a4a2e, gx + 2, y + 1.6, CZ + GATE_W / 2 + 2.2);
    }
    const m = merged(parts); if (m) this.group.add(m);
    // base canal water (lock chambers get their own animated sheets)
    const water = new THREE.Mesh(new THREE.BoxGeometry(62, 0.18, GATE_W), mats.std({ color: 0x1d7fa8, roughness: 0.25, metalness: 0.1 }));
    water.position.set(953, y + 0.62, CZ); water.castShadow = false; water.matrixAutoUpdate = false; water.updateMatrix();
    this.group.add(water);
  }

  private buildLocks(y: number) {
    for (let i = 0; i < LOCKS.length; i++) {
      const x = LOCKS[i];
      const waterMat = mats.unique({ color: 0x2fa8d8, roughness: 0.2, metalness: 0.1, emissive: 0x0a3a4a, emissiveIntensity: 0.4 }) as THREE.MeshStandardMaterial;
      this.myMats.push(waterMat);
      const water = new THREE.Mesh(new THREE.BoxGeometry(11, 0.18, GATE_W), waterMat);
      water.position.set(x, y + 0.7, CZ); water.castShadow = false;
      this.group.add(water);
      const makeLeaf = (side: number) => {
        const pivot = new THREE.Group(); pivot.position.set(x, y + 1.15, CZ + side * (GATE_W / 2));
        const geo = new THREE.BoxGeometry(0.35, 2.2, GATE_W / 2);
        geo.translate(0, 1.1, -side * GATE_W / 4);
        const leaf = new THREE.Mesh(flat(geo), mats.std({ color: 0x2e6b34, roughness: 0.7, metalness: 0.3 }));
        leaf.castShadow = false; pivot.add(leaf);
        const beam = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.35, GATE_W / 2), mats.basic({ color: 0xffd23f }));
        beam.position.set(0, 2.25, -side * GATE_W / 4); pivot.add(beam);
        this.group.add(pivot); return pivot;
      };
      const lk: Lock = { x, state: 'empty', t: i * 7, level: 0, water, waterMat, left: makeLeaf(-1), right: makeLeaf(1), passed: false, stranded: false, penalized: false };
      // fast-forward the cycle by the stagger so locks are never all in sync
      while (lk.t > 0) { lk.t -= 1; this.advanceLock(lk, 1); }
      this.locks.push(lk);
    }
  }

  private advanceLock(lk: Lock, dt: number) {
    lk.t += dt;
    if (lk.state === 'fill' && lk.t >= FILL_S) { lk.state = 'full'; lk.t = 0; }
    else if (lk.state === 'full' && lk.t >= FULL_S) { lk.state = 'drain'; lk.t = 0; this.onWindowShut(lk); }
    else if (lk.state === 'drain' && lk.t >= DRAIN_S) { lk.state = 'empty'; lk.t = 0; }
    else if (lk.state === 'empty' && lk.t >= EMPTY_S) { lk.state = 'fill'; lk.t = 0; }
    lk.level = lk.state === 'fill' ? Math.min(1, lk.t / FILL_S)
      : lk.state === 'full' ? 1
      : lk.state === 'drain' ? Math.max(0, 1 - lk.t / DRAIN_S) : 0;
  }

  private onWindowShut(lk: Lock) {
    if (!this.running || lk !== this.locks[this.target] || lk.passed || lk.stranded) return;
    if (this.bx > lk.x - 0.4 && this.bx < lk.x + 2.5) {
      this.left -= 10;
      this.bx = lk.x - 7; this.surge = 0;
      this.game.hud.toast('MISSED OPENING', 'The lock drained with you inside. -10 seconds');
      this.game.bus.emit('mission', { kind: 'objective', id: 'canal-gate-race', text: 'Wait for the next full lock' });
      if (this.left <= 0) this.endRun(false, 'Out of time');
    }
  }

  private buildDressing(y: number) {
    props.add(this.group, 'gantry', { x: CX, z: CZ - 9, rotY: 0, text: 'CANAL LOCK', color: 0x35c8ff });
    props.add(this.group, 'neon', { x: CX + 5, y: y + 4.2, z: CZ - 9, text: 'LOCK', color: 0x35c8ff });
    props.add(this.group, 'crates', { x: CX - 10, z: CZ - 10, color: 0x35c8ff });
    props.add(this.group, 'crates', { x: CX + 12, z: CZ - 10, color: 0xffd23f });
    props.add(this.group, 'barrels', { x: CX + 14, z: CZ + 10, color: 0x35c8ff });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 10 });
    props.add(this.group, 'floodlight', { x: CX + 10, z: CZ + 10, rotY: Math.PI });
  }

  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(4.6, 0.7, 1.9), 0xd8322a, 0, 0.45, 0);
    part(parts, new THREE.ConeGeometry(1.05, 1.6, 4), 0xd8322a, 2.9, 0.45, 0, 0, Math.PI / 4, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(1.9, 0.9, 1.6), 0xf2ede2, -0.6, 1.25, 0);
    part(parts, new THREE.BoxGeometry(1.4, 0.55, 1.3), 0x2a6fd8, -0.6, 1.95, 0);
    part(parts, new THREE.BoxGeometry(0.12, 2.2, 0.12), 0x8a8f96, 1.2, 1.9, 0);
    part(parts, new THREE.BoxGeometry(4.8, 0.18, 2.1), 0x8a3a2a, 0, 0.85, 0);
    const m = merged(parts); if (m) this.boat.add(m);
    this.boat.position.set(this.bx, this.yAt(CX, CZ) + 0.55, this.bz);
    this.boat.rotation.y = this.heading - Math.PI / 2;
    this.group.add(this.boat);
  }

  private makeRivalBoat(color: number): THREE.Group {
    const g = new THREE.Group(); const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(4.2, 0.6, 1.7), color, 0, 0.4, 0);
    part(parts, new THREE.ConeGeometry(0.95, 1.4, 4), color, 2.6, 0.4, 0, 0, Math.PI / 4, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(1.6, 0.8, 1.4), 0xf2ede2, -0.4, 1.15, 0);
    const m = merged(parts); if (m) g.add(m);
    return g;
  }

  private buildRivals() {
    const defs: [number, number, number][] = [[0x2a6fd8, 257.6, 2.8], [0x35a02f, 262.4, -3.1], [0xd8a12a, 260.4, 2.4]];
    for (let i = 0; i < defs.length; i++) {
      const g = this.makeRivalBoat(defs[i][0]);
      this.rivals.push({ group: g, x: 932 + i * 14, z: defs[i][1], dir: defs[i][2] > 0 ? 1 : -1, speed: Math.abs(defs[i][2]), phase: i * 2.1 });
      this.group.add(g);
    }
  }

  private refreshCar() {
    const h = this.game.gfx.timeOfDay, open = h >= 9 && h < 17;
    if (open && !this.carSpawned) {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      try {
        this.car = this.game.spawnVehicle(kind, _tmp.set(CX - 6, this.yAt(CX, CZ) + 1.1, CZ - 13), Math.PI / 2, 0x35c8ff);
        this.carSpawned = true; if (this.car) this.car.input.handbrake = true;
      } catch { this.car = null; this.carSpawned = false; }
    } else if (!open && this.carSpawned && this.car && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
      this.car = null; this.carSpawned = false;
    }
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.running || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (!(h >= 9 && h < 17)) { this.game.hud.toast('CANAL CLOSED', 'Open 09:00-17:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('CANAL LOCK', 'Get out of the car first'); return; }
    for (const lk of this.locks) { lk.passed = false; lk.stranded = false; lk.penalized = false; }
    this.running = true; this.left = RUN_S; this.target = 0; this.runT = 0; this.checkAcc = 0;
    this.bx = CX; this.bz = CZ; this.heading = Math.PI / 2; this.surge = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'canal-gate-race', text: 'Pass 4 locks before the water drains' });
    this.game.hud.toast('CANAL GATE RACE', 'Wait for FULL, then sprint the gate');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  stop() { this.endRun(false, 'Race over'); }

  private endRun(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false; this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'canal gate race' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'canal-gate-race' });
      this.game.hud.toast('CANAL GATE RACE', `${PAY.big} dollars - all four locks`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'canal-gate-race' });
      this.game.hud.toast('CANAL GATE RACE', why);
    }
  }

  private checkLocks() {
    if (!this.running || this.target >= this.locks.length) return;
    const lk = this.locks[this.target];
    if (this.bx > lk.x + 2.5) {           // cleared the gate
      lk.passed = true; this.target++;
      this.game.hud.toast(`LOCK ${this.target} PASSED`, this.target >= 4 ? 'All four!' : 'Next lock - watch the water');
      if (this.target >= this.locks.length) { this.endRun(true, ''); return; }
      return;
    }
    const full = lk.level >= 0.95;
    if (!full && lk.state === 'drain' && !lk.passed && this.bx > lk.x - 2.6 && this.bx < lk.x - 0.4) {
      if (!lk.stranded) {
        lk.stranded = true;
        if (!lk.penalized) { lk.penalized = true; this.left -= 10; }
        this.game.hud.toast('STRANDED', 'Draining lock - held behind the gate. -10 seconds');
      }
      this.bx = Math.min(this.bx, lk.x - 0.6); this.surge = 0;
    }
    if (lk.stranded && full) {
      lk.stranded = false; this.surge = 2;
      this.game.hud.toast('LOCK FULL', 'Gate open - sprint the gap!');
    }
  }

  private stepBoat(d: number) {
    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const thrust = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyS', 'KeyW') : 0;
    const lk = this.running ? this.locks[this.target] : undefined;
    const blocked = lk && lk.stranded;
    if (!blocked && axis !== 0) this.heading -= axis * 1.5 * d;
    if (!blocked) {
      if (thrust > 0) this.surge = Math.min(6, this.surge + thrust * 3.4 * d);
      else if (thrust < 0) this.surge = Math.max(0, this.surge + thrust * 4 * d);
      else this.surge = Math.max(0, this.surge - d * 1.1);
    } else this.surge = 0;
    const prevX = this.bx;
    this.bx += Math.sin(this.heading) * this.surge * d;
    this.bz += Math.cos(this.heading) * this.surge * d;
    if (lk && !lk.passed && lk.level < 0.95 && prevX < lk.x && this.bx >= lk.x) this.bx = lk.x - 0.8; // gate blocks
    this.bx = Math.max(X_MIN, Math.min(X_MAX, this.bx));
    this.bz = Math.max(Z_MIN, Math.min(Z_MAX, this.bz));
    this.boat.position.set(this.bx, this.yAt(this.bx, this.bz) + 0.55 + Math.sin(this.runT * 1.8) * 0.05, this.bz);
    this.boat.rotation.y = this.heading - Math.PI / 2;
    if (this.running) {
      this.game.player.position.set(this.bx, this.yAt(this.bx, this.bz) + 1.1, this.bz);
      this.game.player.facing = this.heading;
    }
  }

  private syncLocks(d: number) {
    for (let i = 0; i < this.locks.length; i++) {
      const lk = this.locks[i];
      const before = lk.state;
      this.advanceLock(lk, d);
      if (lk.state !== before && this.running && lk === this.locks[this.target] && lk.state === 'full' && !lk.stranded) {
        this.game.hud.toast(`LOCK ${i + 1} FULL`, 'Gate open - sprint the gap!');
      }
      lk.water.position.y = this.yAt(lk.x, CZ) + 0.7 + lk.level * 0.75;
      lk.waterMat.emissiveIntensity = 0.25 + lk.level * 0.6;
      const open = THREE.MathUtils.clamp((lk.level - 0.88) / 0.12, 0, 1);
      lk.left.rotation.y = -open * 1.35; lk.right.rotation.y = open * 1.35;
      lk.waterMat.color.setHex(lk.level >= 0.95 ? 0x3fd8ff : lk.state === 'drain' ? 0x7a5a2e : 0x2fa8d8);
    }
  }

  private syncRings() {
    if (!this.rings) return;
    let sig = `${this.running}|${this.target}`;
    for (const lk of this.locks) sig += `|${lk.passed ? 2 : lk.level >= 0.95 ? 1 : 0}`;
    if (sig === this.ringSig) return;
    this.ringSig = sig;
    for (let i = 0; i < LOCKS.length; i++) {
      const lk = this.locks[i];
      _ringM.makeTranslation(lk.x, this.yAt(lk.x, CZ) + 0.2, CZ);
      this.rings.setMatrixAt(i, _ringM);
      this.rings.setColorAt(i, _col.setHex(lk.passed ? 0x3cdc5a : i === this.target && this.running ? 0xffe14d : lk.level >= 0.95 ? 0x3fd8ff : 0x7a8a94));
    }
    _ringM.makeTranslation(CX, this.yAt(CX, CZ) + 0.2, CZ);
    this.rings.setMatrixAt(LOCKS.length, _ringM);
    this.rings.setColorAt(LOCKS.length, _col.setHex(this.running ? 0xffe14d : 0x3fd8ff));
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
    this.runT += d;
    const h = this.game.gfx.timeOfDay;
    if (Math.floor(h) !== this.prevHour) { this.prevHour = Math.floor(h); this.refreshCar(); }
    this.syncLocks(d);
    // rivals patrol the canal
    for (const r of this.rivals) {
      r.x += r.dir * r.speed * d;
      if (r.x > 980) { r.x = 980; r.dir = -1; } else if (r.x < 928) { r.x = 928; r.dir = 1; }
      r.group.position.set(r.x, this.yAt(r.x, r.z) + 0.5 + Math.sin(this.runT * 1.6 + r.phase) * 0.05, r.z);
      r.group.rotation.y = (r.dir > 0 ? Math.PI / 2 : -Math.PI / 2) - Math.PI / 2;
    }
    this.syncRings();
    if (this.running) {
      this.left -= d;
      if (this.game.player.vehicle || this.game.dead) { this.endRun(false, 'You left the boat'); return; }
      this.stepBoat(d);
      this.checkAcc += dt;
      if (this.checkAcc >= 1) { this.checkAcc = 0; this.checkLocks(); }
      const lk = this.locks[this.target];
      if (this.running && lk) {
        this.setHud(`CANAL ${this.target}/4 - ${Math.ceil(Math.max(0, this.left))}s - LOCK ${this.target + 1} ${lk.state.toUpperCase()} ${Math.round(lk.level * 100)}%${lk.stranded ? ' - STRANDED' : ''}`);
        this.blip.x = lk.x; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
      }
      if (this.running && this.left <= 0) this.endRun(false, 'Out of time');
      if (this.running) {
        const inter = (this.game as any).interact;
        if (inter) {
          inter.offer({ id: 'canal-left', x: this.bx, y: 1, z: this.bz, r: 6, priority: 9, label: 'Turn left', act: () => { this.heading += 0.35; } });
          inter.offer({ id: 'canal-right', x: this.bx, y: 1, z: this.bz, r: 6, priority: 9, label: 'Turn right', act: () => { this.heading -= 0.35; } });
          inter.offer({ id: 'canal-push', x: this.bx, y: 1, z: this.bz, r: 6, priority: 9, label: 'Push the boat', act: () => { this.surge = Math.min(6, this.surge + 2.2); } });
          inter.offer({ id: 'canal-end', x: this.bx, y: 1, z: this.bz, r: 6, priority: 4, label: 'End the race', act: () => this.stop() });
        }
      }
      return;
    }
    this.setHud('');
    this.boat.position.set(CX + Math.sin(this.runT * 0.4) * 0.8, this.yAt(CX, CZ) + 0.55 + Math.sin(this.runT * 1.6) * 0.05, CZ);
    this.boat.rotation.y = Math.PI / 2 - Math.PI / 2 + Math.sin(this.runT * 0.3) * 0.06;
    if (h >= 9 && h < 17 && !this.game.dead && !this.game.player.vehicle) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'canal-gate-race', x: CX, y: this.yAt(CX, CZ) + 1, z: CZ, r: 10, priority: 3,
          label: `Canal Gate Race - ${PAY.big} dollars, 4 locks`,
          act: () => this.start(), vehicleOk: true,
        });
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, passed: this.target, left: Math.ceil(this.left), lock: this.running ? this.locks[this.target]?.state ?? 'done' : 'idle' };
  }

  dispose() {
    this.disposed = true;
    this.endRun(false, 'Race over');
    if (this.carSpawned && this.car && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null; this.carSpawned = false;
    this.rings?.dispose(); this.rings = null;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    for (const lk of this.locks) { lk.water.geometry.dispose(); }
    for (const m of this.myMats) m.dispose();
    this.boatMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).canalGateRace;
  }
}
