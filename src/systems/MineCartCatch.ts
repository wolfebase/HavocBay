// clearing: 24
/**
 * S4147 Mine Cart Catch - the drum-tow rebuild.
 * Forest plot at (-740, -2010), ground ~68.7 m. A stone mine front faces
 * south over a north-south rail. The drum is the tow: a cart only tips
 * while the drum turns toward the shaft. Tip on the drum, never freehand:
 * a wrong-way tip costs 10 s, a cart left waiting on the rail raises heat.
 * One PAY.petty offer starts a 150 s shift; 6 drum tips pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -740, CZ = -2010, GY = 68.7;
const NEAR = 300;
const SHIFT_S = 150;
const NEED = 6;
const TOWARD_S = 2.5, AWAY_S = 2.5;
const PATIENCE_S = 12;
const RAIL_S = CZ + 9, SHAFT_Z = CZ - 12;
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _one = new THREE.Vector3(1, 1, 1);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.deleteAttribute('uv');
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  return tint(new THREE.BoxGeometry(w, h, d).toNonIndexed(), hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) {
  return tint(new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed(), hex);
}
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 8) {
  return tint(new THREE.ConeGeometry(r, h, seg).toNonIndexed(), hex);
}
function sph(r: number, x: number, y: number, z: number, hex: number) {
  return tint(new THREE.SphereGeometry(r, 10, 8).toNonIndexed(), hex);
}

export class MineCartCatch implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private staticMat = mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.15 });
  private glowMat = mats.unique({ color: 0x332211, emissive: 0xffb347, emissiveIntensity: 0.4 });
  private cartBatch: InstBatch | null = null;
  private drumBatch: InstBatch | null = null;
  private gy = GY;
  private lastGlow = -1;
  private lastDrumAngle = NaN;
  private lastCartX = NaN;
  private lastCartZ = NaN;
  private lastCartTilt = NaN;
  private ring = inst.add('ring', { x: CX, y: GY + 0.06, z: RAIL_S, scale: 2.6, color: 0xffd23f });
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private tips = 0;
  private drumAngle = 0;
  private drumCycle = 0;          // seconds into the toward/away cycle
  private drumDir = 1;            // +1 toward the shaft, -1 away
  private cartZ = RAIL_S;
  private cartState: 'waiting' | 'tipping' | 'gone' = 'waiting';
  private cartT = 0;              // patience countdown or tip animation
  private wobble = 0;
  private car: Vehicle | null = null;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).mineCartCatch = this;
    this.group.name = 'mine-cart-catch';
    this.build();
    game.gfx.scene.add(this.group);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false); });
    try {
      this.car = this.game.spawnVehicle('truck', new THREE.Vector3(CX + 18, GY + 0.9, CZ + 5), -Math.PI / 2, 0x8a6a3a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return { active: this.state === 'active', visible: this.group.visible, tips: this.tips,
      timeLeft: Math.ceil(this.timeLeft), drumDir: this.drumDir, cartZ: Math.round(this.cartZ * 10) / 10, cartState: this.cartState };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return GY;
  }

  private mergeInto(parts: THREE.BufferGeometry[], parent: THREE.Object3D) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, this.staticMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private build() {
    const gy = this.ground(CX, CZ);
    this.gy = gy;
    const p: THREE.BufferGeometry[] = [];
    p.push(box(46, 0.08, 34, CX, gy + 0.03, CZ, 0x6f8a45)); // cleared pad
    // Stone mine front (north wall, opening faces south toward the show spot).
    p.push(box(22, 7, 1.6, CX, gy + 3.5, CZ - 14, 0x8d8578));
    p.push(box(24, 0.7, 2.6, CX, gy + 7.3, CZ - 14, 0x7a7263));
    p.push(box(7, 4.6, 0.5, CX, gy + 2.3, CZ - 12.9, 0x241a12)); // shaft mouth
    p.push(box(8, 0.4, 0.7, CX, gy + 4.75, CZ - 12.8, 0xd9a441)); // gold lintel
    for (const dx of [-9, 9]) p.push(box(0.7, 7, 0.9, CX + dx, gy + 3.5, CZ - 12.9, 0x6b4a2c)); // timbers
    p.push(box(22, 0.3, 3.2, CX, gy + 0.15, CZ - 12.2, 0x7a7263)); // stone sill
    // Drum hut (south end) with frame for the drum.
    p.push(box(7, 3.2, 4.5, CX, gy + 1.6, CZ + 14.5, 0x8a6a4a));
    p.push(box(8, 0.4, 5.4, CX, gy + 3.4, CZ + 14.5, 0x5a3d24));
    p.push(box(2.4, 2.2, 0.3, CX, gy + 1.1, CZ + 12.3, 0x241a12)); // hut door
    for (const dx of [-2.1, 2.1]) {
      p.push(box(0.45, 2.4, 0.45, CX + dx, gy + 1.2, CZ + 12.6, 0x4a3320));
      p.push(box(0.45, 2.4, 0.45, CX + dx, gy + 1.2, CZ + 16.4, 0x4a3320));
    }
    p.push(cyl(1.35, 1.35, 1.1, CX, gy + 2.3, CZ + 12.6, 0xb03a2e, 14)); // drum axle cap (merged, static backdrop)
    // North-south rail: two rails, sleepers, cable to the shaft.
    for (const dx of [-0.7, 0.7]) p.push(box(0.18, 0.16, 27, CX + dx, gy + 0.55, CZ + 0.5, 0x5a5f66));
    for (let i = 0; i < 14; i++) p.push(box(2.2, 0.14, 0.5, CX, gy + 0.38, CZ + 12 - i * 1.9, 0x7a5230));
    p.push(cyl(0.05, 0.05, 1, CX, gy + 1.1, CZ + 12.6, 0x2b2f34, 6)); // cable drop
    // Pine ring outside the clearing.
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 + 0.3, x = CX + Math.cos(a) * 29, z = CZ + Math.sin(a) * 26, y = this.ground(x, z);
      p.push(cyl(0.24, 0.36, 3.6, x, y + 1.8, z, 0x6b4a2c));
      p.push(cone(2.3, 4.6, x, y + 5.0, z, 0x2f6b2e));
      p.push(cone(1.5, 3.4, x, y + 6.9, z, 0x3a7d36));
    }
    // Lamp pole, floodlight mast, drum-crew stall and cones, all into the one standing merge.
    p.push(cyl(0.09, 0.12, 3.2, CX + 3, gy + 1.6, CZ + 10, 0x3a3f45, 8));
    p.push(cyl(0.1, 0.14, 4.4, CX - 8, gy + 2.2, CZ - 10, 0x3a3f45, 8));
    p.push(box(0.7, 0.4, 1.1, CX - 8, gy + 4.5, CZ - 10, 0xffd23f));
    p.push(box(3.4, 1.0, 1.2, CX - 9, gy + 0.5, CZ + 9, 0x8a6a4a));
    p.push(box(3.8, 0.15, 1.6, CX - 9, gy + 1.15, CZ + 9, 0x5a3d24));
    for (const dx of [-1.5, 1.5]) p.push(box(0.15, 2.3, 0.15, CX - 9 + dx, gy + 1.15, CZ + 8.4, 0x4a3320));
    for (const dx of [-1.5, 1.5]) p.push(box(0.15, 2.3, 0.15, CX - 9 + dx, gy + 1.15, CZ + 9.6, 0x4a3320));
    p.push(box(4.0, 0.12, 1.8, CX - 9, gy + 2.35, CZ + 9, 0x7a5230));
    for (let i = 0; i < 3; i++) p.push(cone(0.32, 0.7, CX + 6 + i * 1.1, gy + 0.35, CZ + 13 + (i % 2) * 0.5, 0xff8a1e, 10));
    this.mergeInto(p, this.group);

    const drumParts: THREE.BufferGeometry[] = [cyl(1.3, 1.3, 0.9, 0, 0, 0, 0xd9542e, 16), cyl(0.36, 0.36, 1.15, 0, 0, 0, 0x6e2a20, 10)];
    for (let i = 0; i < 3; i++) {
      const spoke = box(0.16, 2.3, 0.14, 0.36, 0, 0, 0xd9a441);
      spoke.rotateY((i / 3) * Math.PI * 2); drumParts.push(spoke);
    }
    const drumGeo = mergeGeometries(drumParts, false);
    drumParts.forEach((g) => g.dispose());
    if (drumGeo) {
      drumGeo.rotateZ(Math.PI / 2);
      if (inst.hasKind('mine-cart-drum')) drumGeo.dispose(); else inst.defineKind('mine-cart-drum', drumGeo, this.staticMat);
      this.drumBatch = inst.batch('mine-cart-drum', 1, { owner: this.group });
      this.placeDrum(this.drumAngle);
    }

    const lampHead = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.5, 0.7), this.glowMat);
    this.geos.push(lampHead.geometry);
    lampHead.castShadow = false;
    lampHead.position.set(CX + 3, gy + 3.1, CZ + 10);
    this.group.add(lampHead);

    const cart: THREE.BufferGeometry[] = [];
    cart.push(box(1.6, 0.9, 2.6, 0, 0.85, 0, 0xb03a2e));
    cart.push(box(1.7, 0.14, 2.7, 0, 0.42, 0, 0x6e2a20));
    cart.push(box(1.3, 0.35, 2.2, 0, 1.4, 0, 0xd9a441));
    cart.push(sph(0.28, 0.3, 1.62, 0.7, 0xf2c14e));
    cart.push(sph(0.28, -0.3, 1.62, -0.7, 0xf2c14e));
    for (const dz of [-0.85, 0.85]) for (const dx of [-0.75, 0.75]) {
      const w = cyl(0.32, 0.32, 0.18, dx, 0.32, dz, 0x2b2f34, 12);
      w.rotateZ(Math.PI / 2); cart.push(w);
    }
    cart.push(box(0.2, 0.2, 0.2, 0, 1.5, 1.35, 0xffd23f));
    const cartGeo = mergeGeometries(cart, false);
    cart.forEach((g) => g.dispose());
    if (cartGeo) {
      if (inst.hasKind('mine-cart-catch-cart')) cartGeo.dispose(); else inst.defineKind('mine-cart-catch-cart', cartGeo, this.staticMat);
      this.cartBatch = inst.batch('mine-cart-catch-cart', 1, { owner: this.group });
      this.placeCart(CX, this.cartZ, 0);
    }

    props.add(this.group, 'sign', { x: CX - 7, y: gy, z: CZ - 12.4, rotY: 0, text: 'MINECART', color: 0xffd23f });
  }

  private placeDrum(angle: number) {
    if (!this.drumBatch || angle === this.lastDrumAngle) return;
    this.lastDrumAngle = angle;
    _q.setFromEuler(_e.set(angle, 0, 0));
    _m.compose(_p.set(CX, this.gy + 2.3, CZ + 12.6), _q, _one);
    this.drumBatch.setMatrixAt(0, _m);
  }

  private placeCart(x: number, z: number, tilt: number) {
    if (!this.cartBatch || (x === this.lastCartX && z === this.lastCartZ && tilt === this.lastCartTilt)) return;
    this.lastCartX = x; this.lastCartZ = z; this.lastCartTilt = tilt;
    _q.setFromEuler(_e.set(tilt, 0, 0));
    _m.compose(_p.set(x, this.gy + 0.55, z), _q, _one);
    this.cartBatch.setMatrixAt(0, _m);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startShift() {
    if (this.state === 'active') return;
    if (!charge(this.game, PAY.petty, 'mine cart drum tow')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return;
    }
    this.beginShift();
  }

  /** On-air test entry: start without charging. */
  start() { if (this.state !== 'active') this.beginShift(); }
  stop() { this.finish(false); }

  private beginShift() {
    if (this.state === 'active') return;
    this.state = 'active';
    this.timeLeft = SHIFT_S;
    this.tips = 0;
    this.cartState = 'waiting';
    this.cartT = PATIENCE_S;
    this.cartZ = RAIL_S;
    this.wobble = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'mine-cart-catch', text: 'Drum Tow: tip carts only while the drum turns toward the shaft' });
    this.game.hud.toast('DRUM TOW', `Tip on the drum - 6 tips pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private tipCart() {
    if (this.state !== 'active' || this.cartState !== 'waiting') return;
    if (this.drumDir > 0) {
      this.cartState = 'tipping'; this.cartT = 0;
      this.tips++;
      this.game.hud.toast(`TIPPED ${this.tips}/${NEED}`, this.tips >= NEED ? 'Banking the shift' : 'Drum toward the shaft - cart away');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.tips >= NEED) { this.finish(true); return; }
    } else {
      this.timeLeft -= 10;
      this.wobble = 0.5;
      this.game.hud.toast('WRONG WAY!', 'Drum is away from the shaft - 10 s lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hit_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private finish(ok: boolean) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.cartState = 'waiting'; this.cartT = PATIENCE_S; this.cartZ = RAIL_S; this.wobble = 0;
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mine cart drum tow - 6 tips' });
      this.game.hud.toast('SHIFT BANKED', `+${PAY.job} dollars`);
    } else if (this.timeLeft <= 0) {
      this.game.hud.toast('TIME UP', `${this.tips}/${NEED} tips - 6 pays ${PAY.job}`);
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'mine-cart-catch' });
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { if (this.group.visible) { this.group.visible = false; this.setHud(''); } return; }
    if (!this.group.visible) this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;

    // The drum is always the moving thing: cycle toward, then away.
    this.drumCycle += d;
    this.drumDir = this.drumCycle % (TOWARD_S + AWAY_S) < TOWARD_S ? 1 : -1;
    this.drumAngle += this.drumDir * (this.state === 'active' ? 3.4 : 0.7) * d;
    this.placeDrum(this.drumAngle);
    const glow = this.drumDir > 0 ? 1.6 + Math.sin(this.game.time * 6) * 0.5 : 0.25;
    if (Math.abs(glow - this.lastGlow) > 0.02) { this.lastGlow = glow; this.glowMat.emissiveIntensity = glow; }

    if (this.state === 'idle') {
      if (onFoot && (p.x - CX) ** 2 + (p.z - RAIL_S) ** 2 < 81) {
        interact?.offer({
          id: 'mine-cart-catch-start', x: CX, y: GY + 1, z: RAIL_S, r: 5, priority: 4,
          label: `Drum Tow shift - ${PAY.petty} dollars`,
          act: () => this.startShift(),
        });
        this.setHud('Drum Tow: tap at the ring - tip only while the drum turns toward the shaft');
      } else this.setHud('');
    } else {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.game.frameBlips.push(this.blip);
      if (onFoot && this.cartState === 'waiting') {
        interact?.offer({
          id: 'mine-cart-catch-tip', x: CX, y: GY + 1, z: this.cartZ, r: 6, priority: 7,
          label: this.drumDir > 0 ? 'Tip the cart - drum toward the shaft!' : 'Wait - drum away from shaft',
          act: () => this.tipCart(),
        });
      }
      this.setHud(`Tips ${this.tips}/${NEED} - ${Math.ceil(this.timeLeft)} s - drum ${this.drumDir > 0 ? 'TOWARD shaft' : 'away'}`);
    }

    // Cart: waiting (patience), tipping (slide north to the shaft), then a fresh cart.
    if (this.state === 'active') {
      if (this.cartState === 'waiting') {
        this.cartT -= d;
        if (this.cartT <= 0) {
          this.game.wanted?.addHeat(30);
          this.game.hud.toast('LEFT ON THE RAIL', 'Cart waited too long - heat up');
          try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/hit_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
          this.cartState = 'gone'; this.cartT = 0;
        }
      } else if (this.cartState === 'tipping') {
        this.cartT += d;
        const k = Math.min(1, this.cartT / 0.7);
        this.cartZ = RAIL_S + (SHAFT_Z - RAIL_S) * k;
        if (k >= 1) { this.cartState = 'gone'; this.cartT = 0; }
      } else {
        this.cartT += d;
        if (this.cartT > 0.8) {
          this.cartState = 'waiting'; this.cartT = PATIENCE_S; this.cartZ = RAIL_S;
        }
      }
    }
    this.wobble = Math.max(0, this.wobble - d);
    this.placeCart(CX + (this.wobble > 0 ? Math.sin(this.wobble * 40) * 0.08 : 0), this.cartZ, this.state === 'active' && this.cartState === 'tipping' ? -0.35 * Math.min(1, this.cartT / 0.7) : 0);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.ring.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    this.cartBatch?.dispose(); this.cartBatch = null;
    this.drumBatch?.dispose(); this.drumBatch = null;
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose();
    this.hud?.remove();
    delete (this.game as any).mineCartCatch;
  }
}
