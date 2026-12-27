/**
 * S2047 - Apron Jet Blast Cart: ride the blast, brake the cart.
 * Hours 09:00-19:00 on the airport apron at (760, -200), 12 m off the taxi lane.
 * The fun is a cart shoved by an engine: jet exhaust blows east across the apron,
 * so you aim into the blast (west) and brake against it instead of driving straight,
 * and shove 4 cargo carts east across the line. A spin costs 10 s, a blast gust
 * costs 10 s. Push 4 carts to the line in 4 minutes pays PAY.big.
 * Perf: 1 cart, 1 jet mesh, 1 line batch (R3), 1 blip, blast check 10 Hz only in
 * the cart, camera > 300 m returns early.
 * Show spot: 760,2,-200,14,772,2,-200.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 760, CZ = -200;
const NEAR = 300, OPEN_H = 9, CLOSE_H = 19, DURATION = 240, PENALTY = 10;
const JET_X = 688, LINE_X = 802, START_X = 700;
const CART_START = { x: 748, z: -188 };
const CRATE_STARTS = [
  { x: START_X, z: -232 }, { x: START_X, z: -214 }, { x: START_X, z: -186 }, { x: START_X, z: -168 },
];
const _c = new THREE.Color();
const _m = new THREE.Matrix4();
const _imp = { x: 0, y: 0, z: 0 };
const _torque = { x: 0, y: 0, z: 0 };

interface Crate { x: number; z: number; vx: number; vz: number; done: boolean; }

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const geo = g.toNonIndexed();
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  _c.set(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}
function merged(parts: THREE.BufferGeometry[]): THREE.Mesh | null {
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.45 }));
  mesh.castShadow = false; mesh.receiveShadow = true;
  return mesh;
}
function cyl(parts: THREE.BufferGeometry[], r: number, len: number, x: number, y: number, z: number, axis: 'x' | 'y' | 'z', hex: number) {
  const g = new THREE.CylinderGeometry(r, r, len, 12);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  else if (axis === 'z') g.rotateX(Math.PI / 2);
  g.translate(x, y, z);
  parts.push(paint(g, hex));
}

export class ApronJetBlastCart implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private jetGroup = new THREE.Group();
  private blastMat = mats.uniqueBasic({ color: 0xbfe8ff, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
  private blastCone!: THREE.Mesh;
  private jetMesh: THREE.Mesh | null = null;
  private crates: Crate[] = CRATE_STARTS.map((s) => ({ x: s.x, z: s.z, vx: 0, vz: 0, done: false }));
  private crateBatch!: InstBatch;
  private lineBatch!: InstBatch;
  private startRings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private cart: Vehicle | null = null;
  private driving: Vehicle | null = null;
  private pushed = 0;
  private timeLeft = 0;
  private checkAcc = 0;
  private gustId = -1;
  private lastGustId = -1;
  private spinCool = 0;
  private wins = 0;
  private blastStrength = 0;

  constructor(private game: Game) {
    (game as any).apronJetBlastCart = this;
    this.group.name = 'apron-jet-blast-cart';
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.jetGroup);
    this.jetGroup.position.set(JET_X, 0, CZ);
    for (const s of CRATE_STARTS) this.startRings.push(inst.add('ring', { x: s.x, y: 0.06, z: s.z, scale: 2.2, color: 0xffd23f, owner: this.group }));
    this.crateBatch = inst.batch(prop('crateUnit'), CRATE_STARTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 1.3, 1.3), color: 0xb07a3a });
    this.lineBatch = inst.batch('disc', 9, { owner: this.group, base: new THREE.Matrix4().makeScale(1.4, 1, 1.4), color: 0x3a4048 });
    this.placeCrates();
    this.placeLine();
    this.spawnCart();
    if (this.game.hud) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'WIPED OUT'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'jetblast', name: 'JET BLAST', glyph: 'J', bg: '#2f7fd8',
        rows: () => [
          { t: 'Jet Blast Cart', s: this.active ? `${this.pushed}/4 carts - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - 4 carts, +${PAY.big} dollars`, c: '#ffd23f' },
          { t: 'Start a blast run', s: this.active ? 'Blast live' : `Ride into the blast, brake, push 4 - +${PAY.big} dollars`, act: () => { if (!this.active && this.open()) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }
  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      pushed: this.pushed, timeLeft: Math.ceil(Math.max(0, this.timeLeft)),
      blast: Math.round(this.blastStrength * 100) / 100, gust: this.gustId,
      cart: !!this.cart && !this.cart.destroyed, wins: this.wins,
    };
  }

  private build() {
    props.add(this.group, 'gantry', { x: CX, z: -212, text: 'JET BLAST', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: 772, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'BLAST', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: 744, z: -214, rotY: 0.3 });
    props.add(this.group, 'pallets', { x: 784, z: -188, rotY: -0.2 });
    props.add(this.group, 'barrels', { x: 784, z: -214, rotY: 0.2, color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: 748, z: -206 });
    props.add(this.group, 'lamp', { x: 744, z: -186 });
    props.add(this.group, 'cones', { x: 736, z: -200, rotY: Math.PI / 2 });
    props.add(this.group, 'cart', { x: 776, z: -220, rotY: 0.4 });
    props.add(this.group, 'trolley', { x: 736, z: -222, rotY: -0.3 });
    // Jet: nose west (-x), twin engines and exhaust east (+x). One merged mesh.
    const jp: THREE.BufferGeometry[] = [];
    cyl(jp, 1.7, 13, -1, 2.6, 0, 'x', 0xdfe4ea);
    cyl(jp, 1.15, 3.2, -8.4, 2.6, 0, 'x', 0x9aa3ad);
    box(jp, 3.2, 0.22, 11.5, -1.5, 2.3, 0, 0x35e0ff);
    box(jp, 0.9, 2.6, 0.3, 4.8, 4.2, 0, 0xdfe4ea);
    box(jp, 0.9, 2.0, 0.3, 4.8, 3.4, 1.6, 0x35e0ff);
    box(jp, 0.9, 2.0, 0.3, 4.8, 3.4, -1.6, 0x35e0ff);
    cyl(jp, 0.85, 2.4, 4.6, 1.7, 1.15, 'x', 0x3a4048);
    cyl(jp, 0.85, 2.4, 4.6, 1.7, -1.15, 'x', 0x3a4048);
    cyl(jp, 0.7, 0.6, 5.9, 1.7, 1.15, 'x', 0xff8844);
    cyl(jp, 0.7, 0.6, 5.9, 1.7, -1.15, 'x', 0xff8844);
    box(jp, 4.4, 0.5, 3.4, -1.5, 4.15, 0, 0x35e0ff);
    box(jp, 3.4, 0.4, 1.1, 0.5, 0.35, 0, 0x3a4048);
    this.jetMesh = merged(jp);
    if (this.jetMesh) this.jetGroup.add(this.jetMesh);
    // Blast cone: base at the exhaust, tip downwind (+x). Animated only.
    const coneGeo = new THREE.ConeGeometry(5.5, 55, 18, 1, true);
    coneGeo.rotateZ(-Math.PI / 2);
    this.blastCone = new THREE.Mesh(coneGeo, this.blastMat);
    this.blastCone.position.set(JET_X + 32, 2.2, CZ);
    this.blastCone.castShadow = false;
    this.blastCone.renderOrder = 2;
    this.group.add(this.blastCone);
  }

  private spawnCart() {
    if (this.cart && !this.cart.destroyed) return;
    if (typeof this.game.spawnVehicle !== 'function') return;
    const kinds = ['truck-flat', 'van', 'sedan'];
    for (const k of kinds) {
      try {
        this.cart = this.game.spawnVehicle(k, new THREE.Vector3(CART_START.x, 0.9, CART_START.z), Math.PI / 2, 0xffd23f);
        this.cart.input.handbrake = true;
        return;
      } catch { /* try next kind */ }
    }
    this.cart = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private gustAt(): { id: number; on: boolean; strength: number } {
    const t = this.game.time;
    const cycle = Math.floor(t / 14);
    const phase = t - cycle * 14;
    return { id: cycle, on: phase < 2.5, strength: phase < 2.5 ? 1.8 : 1 };
  }

  /** Blast push (+x) at a point: falls off with distance east of the jet and sideways. */
  private blastAt(x: number, z: number): number {
    const dx = x - (JET_X + 6);
    if (dx < 0 || dx > 115) return 0;
    const dz = Math.abs(z - CZ);
    if (dz > 40) return 0;
    return Math.max(0, 1 - dx / 115) * Math.max(0, 1 - dz / 40) * this.gustAt().strength;
  }

  private placeCrates() {
    for (let i = 0; i < this.crates.length; i++) {
      _m.makeTranslation(this.crates[i].x, 0.65, this.crates[i].z);
      this.crateBatch.setMatrixAt(i, _m);
      this.crateBatch.setColorAt(i, _c.setHex(this.crates[i].done ? 0x3cdc5a : 0xb07a3a));
    }
  }
  private placeLine() {
    for (let i = 0; i < 9; i++) {
      _m.makeTranslation(LINE_X, 0.05, CZ - 40 + i * 10);
      this.lineBatch.setMatrixAt(i, _m);
    }
    for (let i = 0; i < 9; i++) this.lineBatch.setColorAt(i, _c.setHex(this.active ? 0xffd23f : 0x3a4048));
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('APRON CLOSED', `Jet blast runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.spawnCart();
    if (!this.cart || this.cart.destroyed) { this.game.hud.toast('NO CART', 'The blast cart is not here'); return; }
    this.driving = this.game.player.vehicle ?? this.cart;
    this.active = true;
    this.pushed = 0; this.timeLeft = DURATION;
    this.checkAcc = 0; this.spinCool = 0; this.lastGustId = this.gustAt().id;
    for (let i = 0; i < this.crates.length; i++) {
      this.crates[i] = { x: CRATE_STARTS[i].x, z: CRATE_STARTS[i].z, vx: 0, vz: 0, done: false };
    }
    this.placeCrates();
    this.placeLine();
    this.game.bus.emit('mission', { kind: 'start', id: 'apron-jet-blast-cart', text: 'Push 4 carts to the line, ride the blast' });
    this.game.hud.toast('JET BLAST', `Aim into the blast, brake against it - 4 carts in ${DURATION / 60} min`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private stop(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    this.placeLine();
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'apron jet blast cart' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'apron-jet-blast-cart', text: 'All 4 carts to the line' });
      this.game.hud.toast('BLAST RUN COMPLETE', `All 4 carts to the line - +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'apron-jet-blast-cart', text: why });
      this.game.hud.toast('BLAST RUN FAILED', why);
    }
  }

  private penalize(seconds: number, why: string) {
    this.timeLeft -= seconds;
    this.game.hud.toast('BLAST PENALTY', `${why} - ${seconds}s off the clock`);
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  /** 10 Hz only, only while the player is in the cart: blast push, spin and gust checks. */
  private blastCheck(d: number) {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v !== this.cart) { this.blastStrength = 0; return; }
    const p = v.position;
    const s = this.blastAt(p.x, p.z);
    this.blastStrength = s;
    const g = this.gustAt();
    if (s > 0.15) {
      const mass = v.spec?.mass ?? 5000;
      _imp.x = mass * s * 0.55; _imp.y = 0; _imp.z = 0;
      try { v.body.applyImpulse(_imp, true); } catch { /* body gone */ }
      if (g.on && g.id !== this.lastGustId) {
        this.lastGustId = g.id;
        this.penalize(PENALTY, 'Blast gust caught you');
      }
    }
    this.spinCool -= d;
    const av = v.body.angvel();
    if (Math.abs(av.y) > 1.05 && this.spinCool <= 0) {
      this.spinCool = 3;
      this.penalize(PENALTY, 'Cart spun in the blast');
      _torque.x = 0; _torque.y = -av.y * 0.4; _torque.z = 0;
      try { v.body.applyTorqueImpulse(_torque, true); } catch { /* body gone */ }
    }
  }

  private stepCrates(d: number) {
    const v = this.game.player.vehicle;
    const cartPos = v && !v.destroyed ? v.position : null;
    for (const c of this.crates) {
      if (c.done) continue;
      // Blast only bites a crate while the player cart is working it: you must
      // drive into the blast next to the crate to shove it east.
      const nearCart = cartPos ? (c.x - cartPos.x) ** 2 + (c.z - cartPos.z) ** 2 < 625 : false;
      const s = nearCart ? this.blastAt(c.x, c.z) : 0;
      c.vx += s * 7 * d;
      c.vz += (Math.sin(c.x * 0.11 + this.game.time * 0.7) * s * 1.2) * d; // gusty sideways swirl
      if (cartPos) {
        const dx = c.x - cartPos.x, dz = c.z - cartPos.z;
        const dist2 = dx * dx + dz * dz;
        if (dist2 < 11.56 && dist2 > 0.01) {
          const dist = Math.sqrt(dist2);
          const push = Math.max(0, 1 - dist / 3.4) * (3 + Math.abs(v?.speed ?? 0) * 0.9);
          c.vx += (dx / dist) * push * d * 6;
          c.vz += (dz / dist) * push * d * 6;
        }
      }
      const drag = Math.exp(-0.85 * d);
      c.vx *= drag; c.vz *= drag;
      c.x = Math.max(690, Math.min(815, c.x + c.vx * d));
      c.z = Math.max(CZ - 42, Math.min(CZ + 42, c.z + c.vz * d));
      if (c.x >= LINE_X) {
        c.done = true; c.vx = 0; c.vz = 0; c.x = LINE_X + 1.2;
        this.pushed++;
        this.game.hud.toast(`CART ${this.pushed}/4 TO THE LINE`, this.pushed < 4 ? 'Next cart - ride the blast again' : 'All 4 through!');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(c.x, 1, c.z) });
        if (this.pushed >= 4) { this.placeCrates(); this.stop(true, ''); return; }
      }
    }
    this.placeCrates();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.jetGroup.visible = false; return; }
    this.group.visible = true; this.jetGroup.visible = true;
    if (!this.active) {
      if (!this.cart || this.cart.destroyed) this.spawnCart();
      if (this.open() && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'apron-jet-blast-cart-start', x: CX, y: 1, z: CZ, r: 8, priority: 5, vehicleOk: true,
            label: `Jet blast cart - 4 carts to the line, finish +${PAY.big} dollars`,
            act: () => this.start(),
          });
          this.setHud(`JET BLAST - ${OPEN_H}:00-${CLOSE_H}:00 - 4 carts, +${PAY.big} dollars`);
        } else this.setHud('');
      } else this.setHud('');
      // idle jet: gentle blast shimmer so the place reads at the Show hour
      this.blastStrength = 0.25 + Math.sin(this.game.time * 1.7) * 0.1;
      this.blastMat.opacity = 0.1 + this.blastStrength * 0.12;
      this.blastCone.scale.set(1, 1, 0.85 + Math.sin(this.game.time * 2.3) * 0.08);
      if (this.open()) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Clock ran out'); return; }
    const g = this.gustAt();
    this.blastMat.opacity = 0.08 + this.blastStrength * 0.14 + (g.on ? 0.08 : 0);
    this.blastCone.scale.set(1, 1, 0.9 + Math.sin(this.game.time * 3.1) * 0.07 + (g.on ? 0.25 : 0));
    this.stepCrates(d);
    if (!this.active) return; // stepCrates may have finished the round
    this.checkAcc += d;
    if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.blastCheck(0.1); }
    const inCart = this.game.player.vehicle === this.cart && !!this.cart && !this.cart.destroyed;
    this.setHud(`JET BLAST ${this.pushed}/4 - ${Math.ceil(Math.max(0, this.timeLeft))}s${g.on ? ' - GUST!' : ''}${inCart ? (this.blastStrength > 0.15 ? ' - IN THE BLAST, BRAKE!' : '') : ' - GET IN THE CART'}`);
    const next = this.crates.find((c) => !c.done);
    this.blip.x = next ? next.x : LINE_X; this.blip.z = next ? next.z : CZ;
    this.game.frameBlips.push(this.blip);
  }

  dispose() {
    this.disposed = true;
    if (this.cart && !this.cart.destroyed && this.game.player.vehicle !== this.cart) {
      try { this.game.removeVehicle(this.cart); } catch { /* already gone */ }
    }
    this.cart = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.jetGroup);
    this.jetMesh?.geometry.dispose();
    this.blastCone.geometry.dispose();
    this.blastMat.dispose();
    for (const r of this.startRings) r.remove();
    this.crateBatch.dispose();
    this.lineBatch.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).apronJetBlastCart;
  }
}
