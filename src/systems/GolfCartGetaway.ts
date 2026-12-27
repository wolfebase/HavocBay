/**
 * S1326 - Golf Cart Getaway: steal the cart, lose the club.
 * Fallback in the suburbs park at (41, -451), hours 09:00-19:00 (the blocks beside
 * the old street-x=82 spot were solid buildings, so the course sits in free park
 * ground, off every street). VEHICLE_SPECS has no 'golf-cart'
 * (verified in src/entities/Vehicle.ts), so the drivable carts are the
 * smallest, slowest real vehicle - 'tractor' - painted as club carts, plus
 * one local cart mesh (mats) parked at the clubhouse that vanishes when
 * stolen. An interact.offer starts a 4-minute getaway: steal the cart and
 * drive to 4 blipped fairway gates in order, hold 1.5 s at each to clear the
 * green (PAY.petty each, double under 40 s). A club marshal ped patrols the
 * fairways (within 3 m: -10 s and +25 heat) and a rival cart races the same
 * gates (being overtaken: -10 s). Finish pays PAY.big. Perf: at most 2
 * carts, one ped, one blip, 1 Hz marshal catch check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { Getaway } from './Getaway';

const CX = 41, CZ = -451; // suburbs park lot (55 x 55 m), flat, off the street grid
const PARK_X = CX + 9.5, PARK_Z = CZ + 2; // by the clubhouse, in the park
const RIVAL_X = CX - 9.5, RIVAL_Z = CZ - 4; // west side of the park
const NEAR = 320;
const SLOTS = 4, RACE_S = 240, HOLD_S = 1.5, FAST_S = 40, PENALTY_S = 10;
const GATES: ReadonlyArray<readonly [number, number]> = [
  [CX - 18, CZ - 18], [CX + 18, CZ - 18], [CX + 18, CZ + 18], [CX - 18, CZ + 18],
];
const CART_KIND = 'golf-cart' in VEHICLE_SPECS ? 'golf-cart' : 'tractor';

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}
function mergedMesh(parts: THREE.BufferGeometry[], name: string): THREE.Mesh | null {
  const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
  parts.forEach((g) => g.dispose());
  if (!merged) return null;
  const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.75, metalness: 0.15 }));
  mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false; mesh.updateMatrix();
  return mesh;
}

export class GolfCartGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private startRing!: InstHandle;
  private parkedCart!: THREE.Group;
  private marshal: CharacterModel | null = null;
  private blip: Blip = { x: PARK_X, z: PARK_Z, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private left = 0;
  private slotAge = 0;
  private wins = 0;
  private acc = 0;
  private catchCd = 0;
  private cart: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private rivalIdx = 0;
  private rivalDwell = 0;
  private lastRivalPenalty = -1;
  private mX = CX + 6; private mZ = CZ - 10; private mTarget = 0; private mDwell = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[28, -339, 'the ice cellar'], [-54, -421, 'the garden gate']], 100, 'golf club');
    (game as any).golfCartGetaway = this;
    this.group.name = 'golf-cart-getaway';
    this.buildCourse();
    this.buildParkedCart();
    for (let i = 0; i < SLOTS; i++) {
      this.rings.push(inst.add('ring', { x: GATES[i][0], y: 0.06, z: GATES[i][1], scale: 5, color: 0x3cdc5a, owner: this.group, visible: false }));
    }
    this.startRing = inst.add('ring', { x: PARK_X, y: 0.06, z: PARK_Z, scale: 4, color: 0xffd23f, owner: this.group });
    try {
      this.marshal = new CharacterModel(MODELS.man);
      this.marshal.applyLook(randomLook('worker', false));
      this.marshal.object.position.set(this.mX, 0, this.mZ);
      this.marshal.whenReady.then(() => this.marshal?.play('idle', 0)).catch(() => {});
      this.group.add(this.marshal.object);
    } catch { this.marshal = null; }
    this.game.gfx.scene.add(this.group);
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down on the fairway'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'golf-getaway', name: 'GOLF GETAWAY', glyph: 'G', bg: '#2e8b57',
        rows: () => [
          { t: 'Golf Cart Getaway', s: this.active ? `Gate ${this.idx + 1}/${SLOTS} - ${Math.ceil(this.left)}s left` : `09:00-19:00 at ${CX}, ${CZ} - steal the cart, finish pays ${PAY.big} dollars`, c: '#ffd23f' },
          { t: 'Start the getaway', s: this.active ? 'Getaway live' : `4 gates, each ${PAY.petty} dollars, finish ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, gate: this.idx, gates: SLOTS,
      timeLeft: Math.max(0, Math.ceil(this.left)), rivalGate: this.rivalIdx, wins: this.wins,
      cartKind: CART_KIND, hasGolfCartSpec: 'golf-cart' in VEHICLE_SPECS,
      hasCart: !!this.cart && !this.cart.destroyed, hasRival: !!this.rival && !this.rival.destroyed,
      marshalX: Math.round(this.mX), marshalZ: Math.round(this.mZ), x: CX, z: CZ,
    };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 19; }

  private buildCourse() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    // fairway ribbons linking the gates, greens and sand traps - kept inside the park lot
    add(coloured(new THREE.BoxGeometry(10, 0.1, 46), 0x3d8a4a), CX, 0.05, CZ);
    add(coloured(new THREE.BoxGeometry(44, 0.1, 10), 0x46a357), CX, 0.05, CZ);
    for (const [gx, gz] of GATES) {
      add(coloured(new THREE.CylinderGeometry(6, 6, 0.12, 12), 0x59d67a), gx, 0.07, gz);
      add(coloured(new THREE.CylinderGeometry(2, 2, 0.14, 8), 0xe8dcc0), gx + 5, 0.07, gz - 3);
      add(coloured(new THREE.CylinderGeometry(0.07, 0.07, 3.4, 6), 0xd8dee6), gx, 1.7, gz);
      add(coloured(new THREE.BoxGeometry(0.7, 1.1, 0.1), 0xff5a3a), gx + 0.4, 3.0, gz);
      add(coloured(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0xffd23f), gx - 3, 0.25, gz - 3);
      add(coloured(new THREE.BoxGeometry(0.5, 0.5, 0.5), 0xffd23f), gx + 3, 0.25, gz + 3);
    }
    // clubhouse hut, roof and sign at the start
    add(coloured(new THREE.BoxGeometry(9, 3, 5), 0xe8e0cc), CX, 1.5, CZ + 8);
    add(coloured(new THREE.BoxGeometry(10.4, 0.3, 6.4), 0x8a3a2a), CX, 3.1, CZ + 8);
    add(coloured(new THREE.BoxGeometry(2.4, 1.6, 0.15), 0x2e8b57), CX, 2.2, CZ + 5.4);
    add(coloured(new THREE.BoxGeometry(0.15, 4.4, 0.15), 0x39434e), CX + 7, 2.2, CZ + 5);
    add(coloured(new THREE.BoxGeometry(3.4, 0.7, 0.15), 0xffd23f), CX + 7, 4.5, CZ + 5);
    const mesh = mergedMesh(parts, 'fairway-course');
    if (mesh) this.group.add(mesh);
  }

  private buildParkedCart() {
    this.parkedCart = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number) => { geo.translate(x, y, z); parts.push(geo); };
    add(coloured(new THREE.BoxGeometry(1.1, 0.35, 2.1), 0x2e8b57), 0, 0.5, 0);
    add(coloured(new THREE.BoxGeometry(0.95, 0.55, 1.0), 0xd8dee6), 0, 0.95, -0.4);
    add(coloured(new THREE.BoxGeometry(1.05, 0.1, 0.9), 0x2e8b57), 0, 1.3, -0.4);
    add(coloured(new THREE.BoxGeometry(0.08, 0.8, 0.08), 0x39434e), -0.45, 1.6, -0.75);
    add(coloured(new THREE.BoxGeometry(0.08, 0.8, 0.08), 0x39434e), 0.45, 1.6, -0.75);
    add(coloured(new THREE.BoxGeometry(1.0, 0.06, 0.7), 0x2e8b57), 0, 2.0, -0.75);
    for (const [wx, wz] of [[-0.55, 0.65], [0.55, 0.65], [-0.55, -0.65], [0.55, -0.65]] as const) {
      const w = new THREE.CylinderGeometry(0.3, 0.3, 0.2, 10).rotateZ(Math.PI / 2);
      add(coloured(w, 0x15181c), wx, 0.3, wz);
    }
    const mesh = mergedMesh(parts, 'parked-cart');
    if (mesh) this.parkedCart.add(mesh);
    this.parkedCart.position.set(PARK_X, 0, PARK_Z);
    this.parkedCart.rotation.y = 0;
    this.group.add(this.parkedCart);
  }

  private start() {
    const g = this.game, p = g.player;
    if (this.active || this.disposed || g.dead || p.vehicle) return;
    if (!this.open()) { g.hud.toast('CLUB CLOSED', 'The course opens 09:00-19:00'); return; }
    if (Math.hypot(p.position.x - PARK_X, p.position.z - PARK_Z) > 10) { g.hud.toast('GOLF GETAWAY', 'Go to the clubhouse cart first'); return; }
    try {
      this.cart = g.spawnVehicle(CART_KIND, new THREE.Vector3(PARK_X, 0.9, PARK_Z), 0, 0x2e8b57);
      this.cart.input.handbrake = true;
      this.rival = g.spawnVehicle(CART_KIND, new THREE.Vector3(RIVAL_X, 0.9, RIVAL_Z), Math.PI, 0xc2262c);
      this.rival.driver = 'ai'; this.rival.input.handbrake = true;
    } catch { g.hud.toast('CART UNAVAILABLE', 'No carts on the fairway right now'); return; }
    this.parkedCart.visible = false;
    this.active = true; this.idx = 0; this.left = RACE_S; this.slotAge = 0;
    this.rivalIdx = 0; this.rivalDwell = 0; this.lastRivalPenalty = -1;
    this.mX = CX + 6; this.mZ = CZ - 10; this.mTarget = 0; this.mDwell = 0; this.catchCd = 0;
    g.bus.emit('mission', { kind: 'start', id: 'golf-cart-getaway', text: 'Steal the cart - clear 4 fairway gates, then get away' });
    g.bus.emit('crime', { kind: 'golf-cart-theft', heat: 15, position: new THREE.Vector3(CX, 1, CZ) });
    g.hud.toast('CART STOLEN!', `Get in the green cart - 4 gates, each ${PAY.petty} dollars, finish pays ${PAY.big} dollars`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private completeGate() {
    const g = this.game;
    if (!this.active) return;
    const fast = this.slotAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    g.bus.emit('cash', { amount: pay, reason: 'fairway gate cleared' });
    g.hud.toast(`GATE ${this.idx + 1}/${SLOTS} CLEARED`, `+${pay} dollars${fast ? ' - under 40 s, double!' : ''} - lose the club!`);
    try { (g as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= SLOTS - 1) {
      for (const h of this.rings) h.setVisible(false);
      this.setHud('');
      if (!this.getaway.on) this.getaway.start(() => this.end(true, `All ${SLOTS} greens cleared`), () => this.end(false, 'The getaway failed'));
      return;
    }
    this.idx++; this.slotAge = 0;
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    for (const h of this.rings) h.setVisible(false);
    if (this.rival) {
      if (!this.rival.destroyed && this.game.player.vehicle !== this.rival) {
        try { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
      }
      this.rival = null;
    }
    if (this.cart) {
      if (!this.cart.destroyed && this.game.player.vehicle !== this.cart) {
        try { this.cart.input.throttle = 0; this.cart.input.steer = 0; this.cart.input.handbrake = true; this.game.removeVehicle(this.cart); } catch { /* gone */ }
      } else if (this.cart && !this.cart.destroyed) {
        this.cart.input.handbrake = true;
      }
      this.cart = null;
    }
    this.parkedCart.visible = true;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'golf cart getaway complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'golf-cart-getaway', text: `${why} - you lost the club` });
      this.game.hud.toast('GETAWAY BANKED!', `${why} +${PAY.big} dollars - club lost!`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'golf-cart-getaway', text: `${why} - gate ${Math.min(this.idx + 1, SLOTS)}/${SLOTS}` });
      this.game.hud.toast('GETAWAY OVER', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private tickSecond() {
    if (!this.active || this.catchCd > 0) { if (this.catchCd > 0) this.catchCd--; return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.mX, p.z - this.mZ) < 3) {
      this.catchCd = 5;
      this.left -= PENALTY_S;
      try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
      this.game.hud.toast('MARSHAL CAUGHT YOU!', `${PENALTY_S} s off the clock and 25 heat - lose the club!`);
    }
  }

  private updateMarshal(dt: number) {
    if (!this.marshal) return;
    const pts: ReadonlyArray<readonly [number, number]> = [[CX + 6, CZ - 10], GATES[0], GATES[1], GATES[2], GATES[3], [CX, CZ]];
    const [tx, tz] = pts[this.mTarget % pts.length];
    const dx = tx - this.mX, dz = tz - this.mZ;
    const d = Math.hypot(dx, dz);
    const m = this.marshal.object;
    if (d < 1.5) {
      this.mDwell += dt;
      if (this.mDwell > 1.2) { this.mDwell = 0; this.mTarget = (this.mTarget + 1) % pts.length; }
      try { this.marshal.play('idle', 0.1); } catch { /* optional */ }
    } else {
      const step = Math.min(d, 4.5 * dt);
      this.mX += (dx / d) * step; this.mZ += (dz / d) * step;
      m.rotation.y = Math.atan2(dx, dz);
      try { this.marshal.play('walk', 0.1); } catch { /* optional */ }
    }
    m.position.set(this.mX, 0, this.mZ);
    if (this.marshal.ready) { try { this.marshal.update(dt); } catch { /* optional */ } }
  }

  private updateRival(dt: number) {
    const r = this.rival;
    if (!this.active || !r || r.destroyed) return;
    if (this.rivalIdx >= SLOTS) { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; return; }
    const [tx, tz] = GATES[this.rivalIdx];
    const dx = tx - r.position.x, dz = tz - r.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 2.5) {
      this.rivalDwell += dt;
      r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true;
      if (this.rivalDwell > 2.5) {
        this.rivalDwell = 0; this.rivalIdx++;
        if (this.rivalIdx > this.idx && this.rivalIdx !== this.lastRivalPenalty) {
          this.lastRivalPenalty = this.rivalIdx;
          this.left -= PENALTY_S;
          this.game.hud.toast('OVERTAKEN!', `Rival cart is on gate ${this.rivalIdx}/${SLOTS} - ${PENALTY_S} s off the clock`);
        }
      }
      return;
    }
    r.input.handbrake = false;
    const want = Math.atan2(dx, dz);
    let diff = want - r.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    r.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    r.input.throttle = d < 10 ? 0.45 : Math.abs(diff) > 1.2 ? 0.3 : 0.75;
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const g = this.game, p = g.player, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.startRing.setVisible(!this.active && camNear);
    this.parkedCart.visible = !this.active;
    if (!this.active) {
      if (!camNear) { this.setHud(''); return; }
      if (this.marshal?.ready) { try { this.marshal.update(dt); } catch { /* optional */ } }
      this.blip.x = PARK_X; this.blip.z = PARK_Z; this.blip.color = this.open() ? '#ffd23f' : '#ff8a5a'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      if (!g.dead && !p.vehicle && !(g as any).flying && this.open() && Math.hypot(p.position.x - PARK_X, p.position.z - PARK_Z) < 7) {
        (g as any).interact?.offer({
          id: 'golf-getaway-start', x: PARK_X, y: 1.2, z: PARK_Z, r: 7, priority: 4,
          label: `Steal the cart - 4 gates, then get away, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open()
        ? `GOLF CART GETAWAY - steal the cart, clear 4 gates, finish ${PAY.big} dollars`
        : 'GOLF CART GETAWAY - closed, the club opens 09:00-19:00');
      return;
    }
    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time on gate ${this.idx + 1} of ${SLOTS}`); return; }
    this.slotAge += dt;
    this.acc += dt;
    if (this.acc >= 1) { this.acc -= 1; this.tickSecond(); }
    this.updateMarshal(dt);
    this.updateRival(dt);
    for (let i = 0; i < SLOTS; i++) {
      this.rings[i].set(GATES[i][0], 0.06, GATES[i][1], i === this.idx ? 5.4 + Math.sin(g.time * 4) * 0.5 : 5);
      this.rings[i].setColor(i < this.idx ? 0x3cdc5a : i === this.idx ? 0xffd23f : 0x8a939e);
      this.rings[i].setVisible(true);
    }
    const [sx, sz] = GATES[this.idx];
    this.blip.x = sx; this.blip.z = sz; this.blip.color = '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    if (!g.dead && !(g as any).flying) {
      (g as any).interact?.offer({
        id: 'golf-getaway-gate', x: sx, y: 1.2, z: sz, r: 6, priority: 6, hold: HOLD_S, vehicleOk: true,
        label: `Clear gate ${this.idx + 1}/${SLOTS} - hold to work - +${this.slotAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars`,
        act: () => this.completeGate(),
      });
    }
    const inCart = p.vehicle ? 'IN THE CART' : 'GET IN THE CART';
    this.setHud(`GATE ${this.idx + 1}/${SLOTS} - ${Math.round(Math.hypot(p.position.x - sx, p.position.z - sz))}m - RIVAL GATE ${Math.min(this.rivalIdx + 1, SLOTS)}/${SLOTS} - ${inCart} - ${Math.ceil(this.left)}s LEFT`);
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    if (this.active) {
      // tear down without the end() toasts / payouts
      this.active = false;
      for (const h of this.rings) { try { h.setVisible(false); } catch { /* gone */ } }
      if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
        try { this.game.removeVehicle(this.rival); } catch { /* gone */ }
      }
      if (this.cart && !this.cart.destroyed && this.game.player.vehicle !== this.cart) {
        try { this.game.removeVehicle(this.cart); } catch { /* gone */ }
      }
      this.rival = null; this.cart = null;
    }
    for (const h of this.rings) { try { h.remove(); } catch { /* already gone */ } }
    try { this.startRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).golfCartGetaway;
  }
}
