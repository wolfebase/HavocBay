import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

// Crane Cable Cut - the load swings like a pendulum on the cable and you cut
// only when it is over a target container: timing beats strength.
// Shore at (-940,-700), ground y 7.9 steep. Stall 15 m north of the water
// line (water to the south, +z), crane between stall and water. Open 18:00-23:00.
const CX = -940, CZ = -700;
const GY = 7.9; // fallback ground height
const NEAR = 300;
const SESSION = 300;
const CABLE = 13;
const STALL_X = -944, STALL_Z = -705;
const CRANE_X = -940, CRANE_Z = -697.5;
const PIVOT_X = -940, PIVOT_Z = -694;
const CONTAINER_Z = -694;
const WATER_Z = -690; // water south of this line
const SPLASH_Z = -692.3; // a cut load south of this counts as over the water
const CONTAINER_X = [-947.5, -942.5, -937.5, -932.5];
const EMPTY_COL = 0xb0592a, FILLED_COL = 0x2fae5f;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  parts.push(tint(flat(g), hex));
}

export class CraneCableCut implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private gy = GY;
  private pivotY = GY + 16.5;
  private myGeos: THREE.BufferGeometry[] = [];
  private containers!: InstBatch;
  private rings: InstHandle[] = [];
  private cable: THREE.Mesh | null = null;
  private loadGroup = new THREE.Group();
  private people: CharacterModel[] = [];
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#ffb340', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private running = false;
  private left = 0;
  private banked = 0;
  private filled: boolean[] = [false, false, false, false];
  private misses = 0;
  private theta = 0.55; // swing angle, x axis
  private thetaDot = 0;
  private phase = 0; // z wobble clock
  private loadState: 'hang' | 'fall' | 'hook' = 'hang';
  private loadX = PIVOT_X; private loadY = 0; private loadZ = PIVOT_Z;
  private fallVy = 0; private fallVx = 0; private spin = 0; private hookT = 0;
  private cutHold = 0; private eWasDown = false;
  private best = 0;

  constructor(private game: Game) {
    (game as any).craneCableCut = this;
    this.group.name = 'crane-cable-cut';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.pivotY = this.ground(CRANE_X, CRANE_Z) + 16.5;
    try { this.best = Number(localStorage.getItem('havocbay-crane-cable-best')) || 0; } catch { /* first run */ }
    this.loadY = this.pivotY - CABLE;
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'crane-cable', name: 'CRANE CABLE', glyph: 'C', bg: '#e08a1e',
        rows: () => [
          { t: 'Crane Cable Cut', s: this.running ? `Loaded ${this.countFilled()}/4 - ${Math.ceil(this.left)}s` : this.open() ? `Open 18:00-23:00 - entry ${PAY.petty} dollars` : 'Closed - opens 18:00', c: '#ffb340' },
          { t: 'Cut the cable', s: `4 boxes ${PAY.heist} dollars, clean sweep ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 23;
  }

  private countFilled(): number {
    let n = 0; for (const f of this.filled) if (f) n++;
    return n;
  }

  private audio(url: string, volume: number) {
    (this.game as any).audio?.play(url, { volume, position: _v.set(CX, this.gy + 2, CZ) });
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, y: this.ground(STALL_X, STALL_Z), z: STALL_Z, rotY: 0.35, text: 'CABLE\nCUT', color: 0xe08a1e });
    props.add(this.group, 'neon', { x: STALL_X, y: this.ground(STALL_X, STALL_Z) + 4.2, z: STALL_Z - 2.2, text: 'CABLE CUT', color: 0xffb340 });
    props.add(this.group, 'gantry', { x: CX - 14, y: this.ground(CX - 14, CRANE_Z), z: CRANE_Z, text: 'CABLE CUT', color: 0xffb340 });
    props.add(this.group, 'lamp', { x: CX + 11, y: this.ground(CX + 11, CZ - 4), z: CZ - 4 });
    props.add(this.group, 'floodlight', { x: CX - 11, y: this.ground(CX - 11, CZ - 4), z: CZ - 4, rotY: 0.8 });
    props.add(this.group, 'crates', { x: CX + 12, y: this.ground(CX + 12, CZ + 2), z: CZ + 2, rotY: -0.3 });
    props.add(this.group, 'barrels', { x: CX + 8, y: this.ground(CX + 8, CZ - 8), z: CZ - 8, rotY: 0.4 });

    // Crane: lattice tower, boom along z to the pivot, counter-jib along x.
    const gy = this.ground(CRANE_X, CRANE_Z);
    const p: THREE.BufferGeometry[] = [];
    for (const sx of [-1.1, 1.1]) for (const sz of [-1.1, 1.1])
      part(p, new THREE.BoxGeometry(0.35, 15, 0.35), 0x4a5a66, CRANE_X + sx, gy + 7.5, CRANE_Z + sz);
    for (let i = 0; i < 4; i++) {
      const y = gy + 2.5 + i * 3.4;
      part(p, new THREE.BoxGeometry(2.6, 0.28, 0.28), 0x39454f, CRANE_X, y, CRANE_Z - 1.1);
      part(p, new THREE.BoxGeometry(2.6, 0.28, 0.28), 0x39454f, CRANE_X, y, CRANE_Z + 1.1);
      part(p, new THREE.BoxGeometry(0.28, 0.28, 2.6), 0x39454f, CRANE_X - 1.1, y, CRANE_Z);
      part(p, new THREE.BoxGeometry(0.28, 0.28, 2.6), 0x39454f, CRANE_X + 1.1, y, CRANE_Z);
    }
    part(p, new THREE.BoxGeometry(0.5, 3.2, 0.5), 0xe8a020, CRANE_X, gy + 16.6, CRANE_Z, 0, 0, 0.12); // mast top
    part(p, new THREE.BoxGeometry(0.45, 0.45, 5.2), 0xe8a020, PIVOT_X, this.pivotY, (CRANE_Z + PIVOT_Z) / 2); // boom
    part(p, new THREE.BoxGeometry(6.5, 0.4, 0.4), 0xe8a020, CRANE_X - 3.2, this.pivotY - 0.4, CRANE_Z); // counter-jib
    part(p, new THREE.BoxGeometry(1.4, 1.1, 1.2), 0x2f6fd8, CRANE_X - 1.6, this.pivotY - 1.3, CRANE_Z); // cabin
    part(p, new THREE.BoxGeometry(0.9, 0.5, 0.9), 0xff5533, CRANE_X + 1.2, this.pivotY + 1.4, CRANE_Z); // beacon
    part(p, new THREE.BoxGeometry(0.3, 2.4, 0.3), 0x39454f, PIVOT_X, this.pivotY - 1.2, PIVOT_Z); // pivot drop
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.45 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }

    // Cable: unit box with origin at the top, stretched between pivot and load.
    const cableGeo = new THREE.BoxGeometry(0.09, 1, 0.09);
    cableGeo.translate(0, -0.5, 0);
    this.myGeos.push(cableGeo);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x222222, roughness: 0.5, metalness: 0.6 }));
    this.cable.castShadow = false; this.cable.frustumCulled = false;
    this.group.add(this.cable);

    // Load: a shipping crate with trim and a glowing beacon.
    const lp: THREE.BufferGeometry[] = [];
    part(lp, new THREE.BoxGeometry(1.7, 1.7, 1.7), 0x7a4a22, 0, 0, 0);
    part(lp, new THREE.BoxGeometry(1.76, 0.24, 1.76), 0x39454f, 0, 0.72, 0);
    part(lp, new THREE.BoxGeometry(1.76, 0.24, 1.76), 0x39454f, 0, -0.72, 0);
    part(lp, new THREE.BoxGeometry(0.3, 0.3, 0.3), 0xffd23f, 0, 1.05, 0);
    const lgeo = mergeGeometries(lp, false);
    lp.forEach((g) => g.dispose());
    if (lgeo) {
      this.myGeos.push(lgeo);
      const lm = new THREE.Mesh(lgeo, mats.std({ vertexColors: true, roughness: 0.75 }));
      lm.castShadow = false;
      this.loadGroup.add(lm);
    }
    const beaconGeo = new THREE.SphereGeometry(0.18, 10, 8);
    this.myGeos.push(beaconGeo);
    const beacon = new THREE.Mesh(beaconGeo, mats.basic({ color: 0xffd23f }));
    beacon.position.set(0.6, 1.05, 0.6);
    this.loadGroup.add(beacon);
    this.loadGroup.position.set(this.loadX, this.loadY, this.loadZ);
    this.group.add(this.loadGroup);

    // 4 target containers in one instanced batch, with a target ring each.
    this.containers = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(3.6, 2.4, 2.4) });
    for (let i = 0; i < 4; i++) {
      const gyi = this.ground(CONTAINER_X[i], CONTAINER_Z);
      _m.makeTranslation(CONTAINER_X[i], gyi + 1.2, CONTAINER_Z);
      this.containers.setMatrixAt(i, _m);
      this.containers.setColorAt(i, _c.setHex(EMPTY_COL));
      this.rings.push(inst.add('ring', { x: CONTAINER_X[i], y: gyi + 0.07, z: CONTAINER_Z, scale: 2.6, color: 0xffb340, owner: this.group }));
    }

    const spots: [number, number, number][] = [[STALL_X + 2.5, STALL_Z + 1.5, 0.6], [STALL_X - 2.5, STALL_Z + 1, -0.7]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.1));
      m.object.position.set(spots[i][0], this.ground(spots[i][0], spots[i][1]), spots[i][1]);
      m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.people.push(m);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() {
    if (this.running || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('CRANE CABLE CUT', 'Open 18:00-23:00'); return; }
    if (!charge(this.game, PAY.petty, 'crane cable cut entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`);
      return;
    }
    this.running = true; this.left = SESSION; this.banked = 0; this.misses = 0;
    this.filled = [false, false, false, false];
    this.loadState = 'hang'; this.cutHold = 0;
    this.theta = 0.55; this.thetaDot = 0; this.phase = Math.random() * 6.28;
    for (let i = 0; i < 4; i++) {
      this.containers.setColorAt(i, _c.setHex(EMPTY_COL));
      this.rings[i].setColor(0xffb340);
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'crane-cable-cut', text: 'Crane Cable Cut - cut the cable over a container' });
    this.game.hud.toast('CRANE CABLE CUT', `Cut over a box, not the water - ${SESSION / 60} minutes`);
    this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.loadState = 'hang';
    this.setHud('');
  }

  private cut() {
    if (!this.running || this.loadState !== 'hang') return;
    this.loadState = 'fall';
    this.fallVy = 0;
    this.fallVx = CABLE * Math.cos(this.theta) * this.thetaDot;
    this.spin = (Math.random() - 0.5) * 1.6;
    this.cutHold = 0;
    this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.55);
  }

  private land() {
    const groundY = this.ground(this.loadX, this.loadZ);
    let hit = -1;
    for (let i = 0; i < 4; i++) {
      if (!this.filled[i] && Math.abs(this.loadX - CONTAINER_X[i]) < 2.0 && Math.abs(this.loadZ - CONTAINER_Z) < 1.8) { hit = i; break; }
    }
    if (hit >= 0) {
      this.filled[hit] = true;
      this.containers.setColorAt(hit, _c.setHex(FILLED_COL));
      this.rings[hit].setColor(0x3cdc5a);
      this.banked += PAY.petty;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cable cut in the container' });
      this.game.hud.toast('IN THE BOX!', `+${PAY.petty} dollars - ${this.countFilled()}/4 loaded`);
      this.audio('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      if (this.countFilled() >= 4) { this.finishRun(); return; }
      this.loadState = 'hook'; this.hookT = 1.4;
      return;
    }
    this.misses++;
    if (this.loadZ > SPLASH_Z) {
      const lost = takeUpTo(this.game, PAY.petty, 'load into the water');
      this.game.wanted.addHeat(20);
      this.game.bus.emit('crime', { kind: 'cable-cut-splash', heat: 20, position: this.game.player.position.clone() });
      this.game.hud.toast('SPLASH!', `Over the water - ${lost} dollars gone, heat up`);
      this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.4);
    } else {
      this.game.hud.toast('MISSED', 'Cut it when the load is over a box');
      this.audio('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.35);
    }
    void groundY;
    this.loadState = 'hook'; this.hookT = 1.4;
  }

  private finishRun() {
    this.banked += PAY.heist;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'all four containers loaded' });
    this.game.hud.toast('ALL FOUR BOXES!', `+${PAY.heist} dollars`);
    let clean = false;
    if (this.misses === 0) {
      clean = true;
      this.banked += PAY.score;
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'clean sweep, no misses' });
      this.game.hud.toast('CLEAN SWEEP!', `+${PAY.score} dollars - not one miss`);
    }
    if (this.banked > this.best) {
      this.best = this.banked;
      try { localStorage.setItem('havocbay-crane-cable-best', String(this.best)); } catch { /* private mode */ }
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'crane-cable-cut' });
    void clean;
    this.running = false;
    this.loadState = 'hang';
    this.setHud('');
  }

  private stepLoad(d: number) {
    if (this.loadState === 'hang') {
      // Driven pendulum: gravity pulls back, a slow push keeps it swinging.
      this.thetaDot += (-(9.8 / CABLE) * Math.sin(this.theta) - 0.05 * this.thetaDot + Math.sin(this.phase * 0.9) * 0.28) * d;
      this.theta += this.thetaDot * d;
      if (this.theta > 0.72) { this.theta = 0.72; this.thetaDot *= -0.4; }
      if (this.theta < -0.72) { this.theta = -0.72; this.thetaDot *= -0.4; }
      this.phase += d;
      this.loadX = PIVOT_X + CABLE * Math.sin(this.theta);
      this.loadZ = PIVOT_Z + CABLE * Math.sin(this.phase * 0.7 + 1.3) * 0.12;
      this.loadY = this.pivotY - CABLE * Math.cos(this.theta);
    } else if (this.loadState === 'fall') {
      this.fallVy -= 9.8 * d;
      this.loadX += this.fallVx * d;
      this.loadY += this.fallVy * d;
      this.loadGroup.rotation.y += this.spin * d;
      const restY = this.ground(this.loadX, this.loadZ) + 0.9;
      if (this.loadY <= restY) { this.loadY = restY; this.loadGroup.rotation.y = 0; this.land(); }
    } else {
      this.hookT -= d;
      if (this.hookT <= 0) {
        this.loadState = 'hang';
        this.theta = (Math.random() < 0.5 ? -1 : 1) * (0.4 + Math.random() * 0.25);
        this.thetaDot = 0;
        this.loadX = PIVOT_X + CABLE * Math.sin(this.theta);
        this.loadZ = PIVOT_Z;
        this.loadY = this.pivotY - CABLE * Math.cos(this.theta);
      }
    }
    this.loadGroup.position.set(this.loadX, this.loadY, this.loadZ);
    if (this.cable && this.loadState !== 'hook') {
      _dir.set(this.loadX - PIVOT_X, this.loadY - this.pivotY, this.loadZ - PIVOT_Z);
      const len = _dir.length();
      if (len > 0.01) {
        _dir.multiplyScalar(1 / len);
        _q.setFromUnitVectors(_down, _dir);
        this.cable.position.set(PIVOT_X, this.pivotY, PIVOT_Z);
        this.cable.quaternion.copy(_q);
        this.cable.scale.set(1, len, 1);
        this.cable.visible = true;
      }
    } else if (this.cable) this.cable.visible = false;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearStall = onFoot && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 36;
    const nearCrane = onFoot && (p.x - PIVOT_X) ** 2 + (p.z - PIVOT_Z) ** 2 < 49;
    if (this.open() && nearStall) this.game.frameBlips.push(this.blip);
    if (dx * dx + dz * dz < 14400) for (const m of this.people) m.update(d);

    this.stepLoad(d);

    if (!this.running) {
      if (this.open() && nearStall) {
        (this.game as any).interact?.offer({
          id: 'crane-cable-start', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 5, priority: 3,
          label: `Crane Cable Cut - ${PAY.petty} dollars entry`,
          act: () => this.start(),
        });
        this.setHud(`CABLE CUT - 4 boxes ${PAY.heist} dollars, clean sweep ${PAY.score} dollars`);
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) {
      this.game.bus.emit('mission', { kind: this.banked > 0 ? 'pass' : 'fail', id: 'crane-cable-cut' });
      this.game.hud.toast('TIME UP', `Banked ${this.banked} dollars - ${this.countFilled()}/4 boxes`);
      this.stop();
      return;
    }

    if (this.loadState === 'hang' && nearCrane) {
      (this.game as any).interact?.offer({
        id: 'crane-cable-cut', x: PIVOT_X, y: this.gy + 1, z: PIVOT_Z, r: 6, priority: 4, hold: 0.9,
        label: `Hold to cut the cable - ${this.countFilled()}/4`,
        act: () => this.cut(),
      });
      const eDown = this.game.input.down('KeyE');
      if (eDown) {
        this.cutHold += d;
        if (this.cutHold >= 0.9) this.cut();
      } else this.cutHold = 0;
      this.eWasDown = eDown;
      this.setHud(`Cut over a box, not the water - ${this.countFilled()}/4 - ${Math.ceil(this.left)}s - ${keyHint('E', true)}`);
    } else {
      this.cutHold = 0;
      this.eWasDown = this.game.input.down('KeyE');
      this.setHud(`Cable Cut ${this.countFilled()}/4 - ${Math.ceil(this.left)}s left`);
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      filled: this.countFilled(), misses: this.misses, banked: this.banked,
      left: Math.max(0, Math.ceil(this.left)), open: this.open(), loadState: this.loadState,
      loadX: Math.round(this.loadX * 10) / 10, loadZ: Math.round(this.loadZ * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.containers.dispose();
    for (const r of this.rings) r.remove();
    this.hud?.remove();
    delete (this.game as any).craneCableCut;
  }
}
