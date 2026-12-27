/**
 * S4271 - Palm Coral Carousel: the spin is the score.
 * The deck spins up to full, holds, then eases off and coasts; only a tap
 * while the deck is at FULL spin scores. One offer starts a 150-second ride
 * for PAY.petty; a slow-deck tap costs 10 s and counts for nothing.
 * Six clean full-spin scores bank PAY.job. At rest only the turquoise SPIN
 * neon and one ring (<= 3 m) show; the front, deck and kerb kit appear on start.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 422, CZ = 360;
const RUN_S = 150, NEED = 6, SLOW_COST_S = 10, COOLDOWN = 2;
const NEAR = 300;
const UP = 6, FULL = 7, DOWN = 6, COAST = 3, CYCLE = UP + FULL + DOWN + COAST;
const _v = new THREE.Vector3();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const n = g.attributes.position.count;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}
function part(hex: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (rx) g.rotateX(rx);
  if (ry) g.rotateY(ry);
  if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return tint(g, hex);
}
function ball(hex: number, r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(r, 10, 8);
  g.scale(sx, sy, sz);
  g.translate(x, y, z);
  return tint(g, hex);
}
function cyl(hex: number, rt: number, rb: number, h: number, x: number, y: number, z: number, seg = 14): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg).toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
}
const smooth = (t: number) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };

export class PalmCoralCarousel implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private live = new THREE.Group();
  private spin = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#2ec4b6', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lampMat = mats.unique({ color: 0x332211, emissive: 0xffd23f, emissiveIntensity: 1 });
  private lampShown = -1;
  private disposed = false;
  private active = false;
  private startTime = 0;
  private cycleT = 0;
  private angle = 0;
  private spinLevel = 0;
  private scores = 0;
  private cooldown = 0;
  private car: Vehicle | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private geoMat = mats.std({ vertexColors: true, roughness: 0.65 });
  private lastLiveVisible = false;

  constructor(private game: Game) {
    (game as any).palmCoralCarousel = this;
    this.group.name = 'palm-coral-carousel';
    this.buildStatic();
    this.buildDeck();
    this.live.add(this.spin);
    this.group.add(this.live);
    this.setLive(false);
    // At rest: only the SPIN sign and one 3 m ring.
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 1.5, color: 0x2ec4b6, owner: this.group });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'SPIN', color: 0x2ec4b6 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.spawnCar();
  }

  private buildStatic() {
    // Coral front (facing the street, west), posts and scalloped roof: one merged mesh.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(0x8a4b2a, 7.2, 0.18, 7.2, CX, 0.09, CZ));
    parts.push(part(0xffe9f2, 6.4, 0.14, 6.4, CX, 0.22, CZ));
    parts.push(part(0xff5fa2, 0.14, 1.1, 6.2, CX - 3.45, 0.78, CZ));   // front panel
    parts.push(part(0x2ec4b6, 0.16, 0.12, 6.2, CX - 3.45, 1.38, CZ));   // turquoise trim
    parts.push(part(0x2ec4b6, 0.16, 0.1, 6.2, CX - 3.45, 0.2, CZ));
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      parts.push(part(0xff5fa2, 0.18, 3.1, 0.18, CX + Math.sin(a) * 3.1, 1.75, CZ + Math.cos(a) * 3.1));
    }
    parts.push(cyl(0x2ec4b6, 3.75, 3.75, 0.14, CX, 3.18, CZ));
    parts.push(cyl(0xff2e88, 3.5, 2.7, 1.1, CX, 3.75, CZ));
    parts.push(cyl(0xffd23f, 0.55, 0.7, 0.35, CX, 4.45, CZ));
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2;
      parts.push(ball(0x2ec4b6, 0.22, CX + Math.sin(a) * 3.65, 3.18, CZ + Math.cos(a) * 3.65, 1, 0.7, 1));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.geoMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.live.add(mesh);
    // Roof lamp: pulses on the one unique emissive material.
    const lampGeo = new THREE.SphereGeometry(0.24, 10, 8);
    this.geos.push(lampGeo);
    const lamp = new THREE.Mesh(lampGeo, this.lampMat);
    lamp.position.set(CX, 4.0, CZ);
    lamp.castShadow = false;
    this.live.add(lamp);
    // Kerb kit: at most 6 PropKit props, all east of the deck, off the lanes.
    props.add(this.live, 'lamp', { x: 426.5, z: 355.5 });
    props.add(this.live, 'floodlight', { x: 426.5, z: 364.5 });
    props.add(this.live, 'stall', { x: 425.5, z: 352.5, rotY: Math.PI / 2, text: 'SPIN', color: 0x2ec4b6 });
    props.add(this.live, 'barrier', { x: 427, z: 360, rotY: Math.PI / 2 });
    props.add(this.live, 'cones', { x: 420.5, z: 355.5, rotY: 0.4 });
  }

  private buildDeck() {
    // Deck, seats, spokes and the spin rail: one merged mesh in local coords.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(cyl(0xff5fa2, 3.3, 3.4, 0.22, 0, 0.35, 0, 18));
    parts.push(cyl(0x2ec4b6, 2.6, 2.6, 0.1, 0, 0.48, 0, 18));
    parts.push(cyl(0xffd23f, 0.42, 0.52, 0.8, 0, 0.85, 0, 10));
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2;
      parts.push(part(0xffe9f2, 0.16, 0.12, 2.6, Math.sin(a) * 1.3, 0.6, Math.cos(a) * 1.3, 0, a));
    }
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const x = Math.sin(a) * 3.15, z = Math.cos(a) * 3.15;
      parts.push(part(0xff2e88, 0.14, 1.05, 0.14, x, 1.05, z));
      parts.push(ball(0xffd23f, 0.14, x, 1.62, z));
      parts.push(part(0x2ec4b6, 1.65, 0.12, 0.12, x, 1.58, z, 0, a));
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x = Math.sin(a) * 2.05, z = Math.cos(a) * 2.05;
      parts.push(part(0xff5fa2, 0.95, 0.12, 0.55, x, 0.78, z, 0, a));
      parts.push(part(0xffe9f2, 0.95, 0.45, 0.1, Math.sin(a) * 2.33, 1.02, Math.cos(a) * 2.33, 0, a));
      parts.push(part(0x2ec4b6, 0.95, 0.08, 0.6, x, 0.72, z, 0, a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, this.geoMat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.spin.position.set(CX, 0, CZ);
    this.spin.add(mesh);
  }

  private setLive(v: boolean) {
    if (v === this.lastLiveVisible) return;
    this.lastLiveVisible = v;
    this.live.visible = v;
  }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      this.car = this.game.spawnVehicle('sedan' in VEHICLE_SPECS ? 'sedan' : 'suv', new THREE.Vector3(420.5, 0.9, CZ + 14), 0, 0xff7ab8);
      this.car.input.handbrake = true;
    } catch { /* no car: the carousel still runs */ }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'carousel ride')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a ride`);
      return;
    }
    this.active = true;
    this.startTime = this.game.time;
    this.cycleT = 0; this.angle = 0; this.spinLevel = 0;
    this.scores = 0; this.cooldown = 0;
    this.setLive(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'palm-coral-carousel', text: `Score only at full spin - ${NEED} clean scores bank ${PAY.job} dollars` });
    this.game.hud.toast('CAROUSEL STARTED', `Wait for full spin, then score - ${NEED} clean scores bank ${PAY.job} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
  }

  private score() {
    if (!this.active || this.disposed) return;
    if (this.cooldown > 0) return;
    this.cooldown = COOLDOWN;
    if (this.spinLevel >= 0.95) {
      this.scores++;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: _v.set(CX, 1, CZ) });
      if (this.scores >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'carousel full-spin scores banked' });
        this.game.hud.toast('SPIN BANKED!', `${NEED} full-spin scores - +${PAY.job} dollars`);
        this.stop(true);
        return;
      }
      this.game.hud.toast(`FULL SPIN SCORE ${this.scores}/${NEED}`, 'Ride the spin, not the slowdown');
    } else {
      this.startTime -= SLOW_COST_S;
      this.game.hud.toast('TOO SLOW', `-${SLOW_COST_S} seconds - score only at full spin`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4, position: _v.set(CX, 1, CZ) });
    }
  }

  private stop(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.spinLevel = 0;
    this.spin.rotation.y = 0;
    this.setLive(false);
    this.setHud('');
    if (won) this.game.bus.emit('mission', { kind: 'pass', id: 'palm-coral-carousel', text: `Banked the spin - +${PAY.job} dollars` });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'palm-coral-carousel', text: 'Ride over - the deck stops' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private setLamp(v: number) {
    if (Math.abs(v - this.lampShown) < 0.01) return;
    this.lampShown = v;
    this.lampMat.emissiveIntensity = v;
  }

  private envelope(t: number): number {
    if (t < UP) return smooth(t / UP);
    if (t < UP + FULL) return 1;
    if (t < UP + FULL + DOWN) return 1 - smooth((t - UP - FULL) / DOWN) * 0.85;
    return 0.15;
  }

  private phase(t: number): string {
    if (t < UP) return 'SPINNING UP';
    if (t < UP + FULL) return 'FULL SPIN';
    if (t < UP + FULL + DOWN) return 'EASING OFF';
    return 'COASTING';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) return;
    if (this.active && this.game.time - this.startTime >= RUN_S) this.stop(false);
    const p = this.game.player.position;
    const atRing = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30.25;
    if (!this.active) {
      if (atRing) {
        (this.game as any).interact?.offer({
          id: 'palm-coral-carousel-start', x: CX, y: 1, z: CZ, r: 5.5, priority: 4,
          label: `Ride the spin - ${PAY.petty} dollars, ${NEED} full-spin scores bank ${PAY.job}`,
          act: () => this.start(),
        });
      }
      this.setLamp(1.0);
      return;
    }
    const d = Math.min(dt, 0.05);
    this.cycleT = (this.cycleT + d) % CYCLE;
    this.spinLevel = this.envelope(this.cycleT);
    this.angle += (0.25 + 2.6 * this.spinLevel) * d;
    this.spin.rotation.y = this.angle;
    this.cooldown = Math.max(0, this.cooldown - d);
    const full = this.spinLevel >= 0.95;
    this.setLamp(full ? 1.6 + 1.4 * Math.sin(this.game.time * 10) * 0.5 + 0.7 : 0.6 + this.spinLevel * 0.8);
    this.game.frameBlips.push(this.blip);
    if (atRing) {
      (this.game as any).interact?.offer({
        id: 'palm-coral-carousel-score', x: CX, y: 1, z: CZ, r: 5.5, priority: 5,
        label: full ? `SCORE NOW - FULL SPIN! ${this.scores}/${NEED}` : `Deck too slow - ${this.phase(this.cycleT)}, wait for full spin`,
        act: () => this.score(),
      });
    }
    const left = Math.max(0, Math.ceil(RUN_S - (this.game.time - this.startTime)));
    this.setHud(`SPIN ${this.scores}/${NEED} - ${left}s - ${this.phase(this.cycleT)}${full ? ' - SCORE!' : ''}`);
  }

  debug() {
    return { active: this.active, visible: this.group.visible, scores: this.scores, spin: this.spinLevel, phase: this.active ? this.phase(this.cycleT) : 'rest', timeLeft: this.active ? Math.max(0, Math.ceil(RUN_S - (this.game.time - this.startTime))) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeCar();
    this.ring?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.lampMat.dispose();
    delete (this.game as any).palmCoralCarousel;
  }
}
