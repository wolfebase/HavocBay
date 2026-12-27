// clearing: 24
/**
 * Rope Bridge Balance - weight is the steering.
 * A rope bridge sways toward the player's weight: A/D shifts weight (left/right),
 * W/S walks the cart. Cross a balance ring while the bridge stays within its
 * lean limit to bank PAY.petty; all 4 rings pays PAY.job, all 4 with no fall
 * pays PAY.score. Lean past the limit and you fall: lose PAY.petty, cart resets.
 * Open 10:00-18:00, entry PAY.petty, 4 minutes per run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1333, CZ = 530, NEAR = 300;
const HALF = 14;                       // bridge half-length (m)
const RINGS = [-9.5, -3.2, 3.2, 9.5];  // cart positions along the bridge
const LEAN_LIMIT = 0.55;               // past this a ring does not bank
const FALL_AT = 1.05;                  // past this the cart falls off
const RUN_TIME = 240;
const STALL_X = 1321, STALL_Z = 538.5;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}
function merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((p) => p.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class RopeBridgeBalance implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private bridge = new THREE.Group();   // pivots with the lean (roll around X)
  private cart = new THREE.Group();
  private rings!: InstBatch;
  private attendant: CharacterModel | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 54.4;
  private active = false;
  private timeLeft = RUN_TIME;
  private s = -HALF + 0.5;              // cart position along the bridge
  private lean = 0; private leanV = 0; private weight = 0;
  private hits = 0; private fallen = false;
  private ringDone = [false, false, false, false];
  private ringMissed = [false, false, false, false];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).ropeBridgeBalance = this;
    this.group.name = 'rope-bridge-balance';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.35, 1.35, 1.35) });
    this.placeRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'ropebridge', name: 'ROPE BRIDGE', glyph: 'R', bg: '#7a4a1f',
      rows: () => [
        { t: 'Rope Bridge Balance', s: this.active ? `${this.hits}/4 rings - ${Math.ceil(this.timeLeft)}s` : this.open() ? `Open 10:00-18:00 - entry ${PAY.petty} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
        { t: 'Start a run', s: `${PAY.petty} dollars entry`, act: () => this.tryStart(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active; }

  private build() {
    this.group.position.set(CX, this.gy, CZ);
    this.bridge.position.set(0, 1.35, 0);
    this.group.add(this.bridge);
    // Deck: planks + cross battens, one merged mesh.
    const wood: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 15; i++) wood.push(part(new THREE.BoxGeometry(1.75, 0.12, 3.1), -HALF + 1 + i * 2, 0, 0));
    for (let i = 0; i < 5; i++) wood.push(part(new THREE.BoxGeometry(0.3, 0.18, 3.3), -12 + i * 6, -0.12, 0));
    const deck = merged(wood, mats.look('wood')); if (deck) this.bridge.add(deck);
    // Hand ropes: low side rails + posts + diagonal stays, merged dark.
    const rope: THREE.BufferGeometry[] = [];
    for (const side of [-1.55, 1.55]) {
      rope.push(part(new THREE.CylinderGeometry(0.05, 0.05, HALF * 2, 6), 0, 0.85, side, 0, 0, Math.PI / 2));
      for (let i = 0; i < 7; i++) rope.push(part(new THREE.CylinderGeometry(0.045, 0.045, 0.9, 5), -HALF + 1.5 + i * 4.3, 0.42, side));
      rope.push(part(new THREE.CylinderGeometry(0.045, 0.045, HALF * 2 + 2, 6), 0, 1.5, side, 0, 0, Math.PI / 2));
    }
    const ropes = merged(rope, mats.std({ color: 0xc9a86a, roughness: 0.9 })); if (ropes) this.bridge.add(ropes);
    // End towers: two posts + crossbeam each, so the bridge reads at distance.
    const steel: THREE.BufferGeometry[] = [];
    for (const end of [-HALF - 0.4, HALF + 0.4]) for (const side of [-1.9, 1.9]) {
      steel.push(part(new THREE.CylinderGeometry(0.14, 0.18, 3.4, 7), end, 1.7, side));
    }
    steel.push(part(new THREE.BoxGeometry(0.25, 0.3, 4.6), -HALF - 0.4, 3.3, 0));
    steel.push(part(new THREE.BoxGeometry(0.25, 0.3, 4.6), HALF + 0.4, 3.3, 0));
    const towers = merged(steel, mats.std({ color: 0x4a5560, roughness: 0.45, metalness: 0.7 })); if (towers) this.bridge.add(towers);
    // Ground anchors + crates at both ends (outside the lanes, on the clearing).
    const dark: THREE.BufferGeometry[] = [];
    for (const end of [-HALF - 2.2, HALF + 2.2]) for (const side of [-2.4, 2.4]) dark.push(part(new THREE.BoxGeometry(0.8, 0.7, 0.8), end, 0.35, side));
    const anchors = merged(dark, mats.std({ color: 0x6b5433, roughness: 0.9 })); if (anchors) this.group.add(anchors);
    // Cart: bed, rail, four wheels, cargo crate - its own group so it rolls along the deck.
    const bed: THREE.BufferGeometry[] = [];
    bed.push(part(new THREE.BoxGeometry(2.1, 0.14, 1.3), 0, 0.28, 0));
    bed.push(part(new THREE.BoxGeometry(2.1, 0.3, 0.08), 0, 0.5, 0.64));
    bed.push(part(new THREE.BoxGeometry(2.1, 0.3, 0.08), 0, 0.5, -0.64));
    bed.push(part(new THREE.BoxGeometry(0.08, 0.3, 1.3), 1.04, 0.5, 0));
    bed.push(part(new THREE.BoxGeometry(0.08, 0.3, 1.3), -1.04, 0.5, 0));
    const bedMesh = merged(bed, mats.std({ color: 0x9c5a24, roughness: 0.8 })); if (bedMesh) this.cart.add(bedMesh);
    const wheels: THREE.BufferGeometry[] = [];
    for (const wx of [-0.75, 0.75]) for (const wz of [-0.68, 0.68]) wheels.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.14, 10), wx, 0.3, wz, Math.PI / 2));
    const wheelMesh = merged(wheels, mats.std({ color: 0x222222, roughness: 0.9 })); if (wheelMesh) this.cart.add(wheelMesh);
    const crate = merged([part(new THREE.BoxGeometry(1.1, 0.8, 0.9), 0, 0.75, 0)], mats.look('wood')); if (crate) this.cart.add(crate);
    this.cart.position.set(this.s, 0.06, 0);
    this.bridge.add(this.cart);
    // Dressing (PropKit): stall, lamp, floodlight, gantry.
    props.add(this.group, 'stall', { x: STALL_X - CX, z: STALL_Z - CZ, rotY: Math.PI, text: 'ROPE BRIDGE', color: 0xe08a2a });
    props.add(this.group, 'lamp', { x: 17, z: -14 });
    props.add(this.group, 'floodlight', { x: -12, z: 14, rotY: 0.6 });
    props.add(this.group, 'gantry', { x: 16, z: 0, rotY: -Math.PI / 2, text: 'BALANCE', color: 0xe08a2a });
    // Attendant by the stall.
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.37));
      m.object.position.set(STALL_X - CX + 1.5, 0, STALL_Z - CZ - 1);
      m.object.rotation.y = -Math.PI * 0.75;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.attendant = m;
    } catch { /* procedural place still stands */ }
  }

  private placeRings() {
    for (let i = 0; i < 4; i++) {
      const z = this.lean * 1.8;
      _q.setFromAxisAngle(_up, Math.PI / 2);
      _m.compose(_p.set(CX + RINGS[i], this.gy + 2.55, CZ + z), _q, _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(this.ringDone[i] ? 0x3cdc5a : this.ringMissed[i] ? 0xff5544 : 0xffd23f));
    }
  }

  start() { this.tryStart(false); }          // on-air test calls this with no arguments
  private tryStart(chargeIt: boolean) {
    if (this.active || this.disposed) return;
    if (chargeIt) {
      if (!this.open()) { this.game.hud.toast('ROPE BRIDGE CLOSED', 'Opens 10:00 - come back in the day'); return; }
      if (!charge(this.game, PAY.petty, 'rope bridge entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    }
    this.active = true; this.timeLeft = RUN_TIME;
    this.s = -HALF + 0.5; this.lean = 0; this.leanV = 0; this.weight = 0;
    this.hits = 0; this.fallen = false;
    this.ringDone = [false, false, false, false]; this.ringMissed = [false, false, false, false];
    this.placeRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'rope-bridge-balance', text: 'Balance the cart across 4 rings' });
    this.game.hud.toast('ROPE BRIDGE', `A/D shift weight, W/S walk - keep lean low, ${RUN_TIME / 60} minutes`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.s = -HALF + 0.5; this.lean = 0; this.leanV = 0; this.weight = 0;
    this.ringDone = [false, false, false, false]; this.ringMissed = [false, false, false, false];
    this.placeRings();
    this.setHud('');
  }

  private finish() {
    const ok = this.hits === 4;
    this.active = false;
    if (ok) {
      const pay = !this.fallen ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: 'rope bridge crossed' });
      this.game.hud.toast(this.fallen ? 'CROSSED!' : 'PERFECT CROSSING!', `All 4 rings - +${pay} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'rope-bridge-balance' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'rope-bridge-balance' });
      this.game.hud.toast('CROSSING DONE', `${this.hits}/4 rings - lean within the limit to bank rings`);
    }
    this.s = -HALF + 0.5; this.lean = 0; this.leanV = 0;
    this.ringDone = [false, false, false, false]; this.ringMissed = [false, false, false, false];
    this.placeRings();
    this.setHud('');
  }

  private fall() {
    const lost = takeUpTo(this.game, PAY.petty, 'rope bridge fall');
    this.fallen = true;
    this.game.hud.toast('FELL OFF!', lost > 0 ? `-${lost} dollars - cart resets to the start` : 'Cart resets to the start');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_002.ogg', { volume: 0.4, position: _p.set(CX, this.gy + 2, CZ) });
    this.s = -HALF + 0.5; this.lean = 0; this.leanV = 0; this.weight = 0;
    // Rings already passed stay banked; unpassed ones are cleared for the retry.
    for (let i = 0; i < 4; i++) if (!this.ringDone[i]) this.ringMissed[i] = false;
    this.placeRings();
  }

  private stepRun(d: number) {
    // Weight: A/D (stick via axis) steers the lean; the bridge swings back with spring + damping.
    const want = this.game.input.axis('KeyA', 'KeyD');
    this.weight += (want - this.weight) * Math.min(1, d * 6);
    this.leanV += (this.weight * 2.4 - this.lean * 6.5 - this.leanV * 1.5 + Math.sin(this.game.time * 0.9) * 0.4) * d;
    this.lean += this.leanV * d;
    // Walk the cart: W forward, S back; a heavy lean slows it down.
    const walk = this.game.input.axis('KeyS', 'KeyW');
    const prev = this.s;
    this.s = Math.max(-HALF + 0.5, Math.min(HALF - 0.5, this.s + walk * 3.4 * (1 - Math.min(0.5, Math.abs(this.lean) * 0.4)) * d));
    for (let i = 0; i < 4; i++) {
      if (this.ringDone[i] || this.ringMissed[i]) continue;
      if ((prev < RINGS[i] && this.s >= RINGS[i]) || (prev > RINGS[i] && this.s <= RINGS[i])) {
        if (Math.abs(this.lean) <= LEAN_LIMIT) {
          this.ringDone[i] = true; this.hits++;
          this.game.bus.emit('cash', { amount: PAY.petty, reason: 'rope bridge ring' });
          this.game.hud.toast(`RING ${this.hits}/4`, `+${PAY.petty} dollars - lean kept low`);
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: _p.set(CX, this.gy + 2, CZ) });
        } else {
          this.ringMissed[i] = true;
          this.game.hud.toast(`RING ${i + 1} MISSED`, 'Too much lean - shift weight back');
        }
        this.placeRings();
      }
    }
    if (Math.abs(this.lean) > FALL_AT) { this.fall(); return; }
    if (this.s >= HALF - 0.5) { this.finish(); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('TIME UP', `${this.hits}/4 rings`); this.stop(); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.active) this.stepRun(d);
    else { this.lean = Math.sin(this.game.time * 0.7) * 0.1; this.leanV = 0; this.weight = 0; }
    // Pose the bridge + cart from the lean (no allocations).
    this.bridge.rotation.x = -this.lean * 0.32;
    this.bridge.rotation.z = Math.sin(this.game.time * 0.5) * 0.008;
    this.cart.position.set(this.s, 0.06 + Math.abs(this.lean) * 0.06, this.lean * 1.8);
    this.cart.rotation.z = this.lean * 0.12;
    this.placeRings();
    if (this.attendant && dx * dx + dz * dz < 14400) this.attendant.update(d);
    if (!this.active && !this.game.dead && !this.game.player.vehicle && this.open()) {
      const p = this.game.player.position;
      if ((p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'rope-bridge-entry', x: STALL_X, y: this.gy + 1, z: STALL_Z, r: 6, priority: 3,
          label: `Cross the rope bridge - ${PAY.petty} dollars entry`,
          act: () => this.tryStart(true),
        });
      }
    }
    if (near) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`RINGS ${this.hits}/4 - LEAN ${Math.round(Math.abs(this.lean) * 100)}% - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - A/D weight, W/S walk`);
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, lean: Math.round(this.lean * 100) / 100, cart: Math.round(this.s * 10) / 10, hits: this.hits, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.rings?.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !m.geometry.userData.shared) m.geometry.dispose(); });
    delete (this.game as any).ropeBridgeBalance;
  }
}
