/**
 * Balloon Rides - Sunset Shore ballast trade. Stucco hut at (263, 369) on the
 * east sidewalk of street x=246, landing ring at (246, 560). The fun is: the
 * basket is a weight - drop sandbags only while the basket rises, so you trade
 * height for calm and never gain both. One offer at the hut for PAY.petty
 * starts a 120 s flight. The basket lifts and sinks on its own; a drop while
 * rising is a clean trade (sway calms, the rise is banked), a drop while
 * falling costs 10 s. Six clean trades settle the basket onto the ring for
 * PAY.job. Coral baskets are one InstancedMesh; at rest only the turquoise
 * BALLOON neon and one <=3 m ring show at the hut.
 * Draws: hut kit, 3 instanced baskets, player balloon, ring, 6 PropKit props.
 * Show spot [246, 2, 548, 246, 0, 560].
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const HX = 263, HZ = 369;
const DOOR_RING = { x: 256.5, z: 371 };
const LAUNCH = { x: 271, z: 369 };
const RING = { x: 246, z: 560 };
const FLIGHT_TIME = 120, NEED = 6, BAGS = 8, CEIL = 55;
const STRIPES = [0xff6a5a, 0x26c6d9, 0xffd23f];
const NEAR = 600;

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z); p.push(tint(flat(g), hex));
}
function beam(p: THREE.BufferGeometry[], x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len)));
  g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  p.push(tint(flat(g), hex));
}

interface Bag { x: number; y: number; z: number; vy: number; h: InstHandle }

export class BalloonRides implements System {
  static anchor = { x: HX, z: HZ, r: 200 };
  static spot = [246, 2, 548, 246, 0, 560];
  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private flying = false;
  private elapsed = 0; private flightLeft = FLIGHT_TIME;
  private px = LAUNCH.x; private py = 1.5; private pz = LAUNCH.z;
  private vy = 0; private trades = 0; private bagsLeft = BAGS;
  private settle = false; private timeUp = false; private calm = 1; private flash = 0;
  private windAngle = 0.3; private windSpeed = 3.5; private windT = 0;
  private wasVisible = false;
  private vertMat = mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 });
  private ringMat = mats.unique({ color: 0xffd23f, emissive: 0xffaa00, emissiveIntensity: 1.1, roughness: 0.5 });
  private lampMat = mats.unique({ color: 0x114455, emissive: 0x26c6d9, emissiveIntensity: 1.2, roughness: 0.4 });
  private parked!: THREE.InstancedMesh;
  private flyGroup = new THREE.Group();
  private lamp!: THREE.Mesh;
  private ringMesh!: THREE.Mesh;
  private doorRing!: InstHandle;
  private landRing!: InstHandle;
  private falling: Bag[] = [];
  private car: Vehicle | null = null;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private disposed = false;

  constructor(private game: Game) {
    (game as any).balloonRides = this;
    this.group.name = 'balloon-rides';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.buildHut();
    this.buildParked();
    this.buildPlayerBalloon();
    this.doorRing = inst.add('ring', { x: DOOR_RING.x, y: 0.06, z: DOOR_RING.z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.landRing = inst.add('ring', { x: RING.x, y: 0.06, z: RING.z, scale: 8, color: 0xffd23f, owner: this.group, visible: false });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(8, 0.3, 8, 36), this.ringMat);
    ring.rotation.x = -Math.PI / 2; ring.position.set(RING.x, 0.22, RING.z);
    ring.name = 'balloon-ring'; ring.visible = false;
    this.ringMesh = ring; this.group.add(ring);
    this.flyGroup.name = 'balloon-player-group'; this.flyGroup.visible = false;
    this.group.add(this.flyGroup);
    game.gfx.scene.add(this.group);
    this.spawnCar();
  }

  private spawnCar() {
    try {
      const kind = VEHICLE_SPECS.sedan ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(252, 0.9, 358), 0, 0xff6a5a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  dispose() {
    this.disposed = true;
    if (this.flying) { this.flying = false; this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0); }
    for (const b of this.falling) b.h.remove();
    this.falling.length = 0;
    this.doorRing?.remove(); this.landRing?.remove();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* already gone */ } }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    const seen = new Set<THREE.BufferGeometry>();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !seen.has(m.geometry)) { seen.add(m.geometry); m.geometry.dispose(); } });
    this.ringMat.dispose(); this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).balloonRides;
  }

  busy() { return this.flying; }
  debug() {
    return { active: this.flying, visible: this.group.visible, flying: this.flying, trades: this.trades,
      bags: this.bagsLeft, rising: this.vy > 0.3, altitude: +Math.max(0, this.py).toFixed(1),
      timeLeft: Math.max(0, Math.round(this.flightLeft)), wind: +this.windAngle.toFixed(2),
      x: +this.px.toFixed(1), z: +this.pz.toFixed(1) };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buildHut() {
    const p: THREE.BufferGeometry[] = [];
    const stucco = 0xf2e6c8, coral = 0xff6a5a, roof = 0xc95f43, wood = 0x8a6a42, steel = 0x8a8f99;
    part(p, new THREE.BoxGeometry(7, 0.3, 11), 0xb8a888, HX, 0.15, HZ);
    part(p, new THREE.BoxGeometry(0.3, 3.2, 11), stucco, 258.5, 1.6, HZ);
    part(p, new THREE.BoxGeometry(7, 3.2, 0.25), stucco, HX, 1.6, HZ - 5.5);
    part(p, new THREE.BoxGeometry(7, 3.2, 0.25), stucco, HX, 1.6, HZ + 5.5);
    part(p, new THREE.BoxGeometry(0.25, 3.2, 11), stucco, 266.5, 1.6, HZ);
    part(p, new THREE.BoxGeometry(0.4, 0.35, 11.6), coral, 258.3, 3.35, HZ);
    part(p, new THREE.BoxGeometry(7.6, 0.3, 11.8), roof, HX, 3.55, HZ);
    part(p, new THREE.BoxGeometry(7.6, 0.3, 11.8), coral, HX, 3.8, HZ);
    part(p, new THREE.BoxGeometry(0.15, 2.2, 1.4), wood, 258.3, 1.1, 371);
    part(p, new THREE.BoxGeometry(0.15, 1.2, 2.4), 0x9fd8ff, 258.3, 1.9, HZ - 3.2);
    part(p, new THREE.BoxGeometry(0.15, 1.2, 2.4), 0x9fd8ff, 258.3, 1.9, HZ + 3.2);
    part(p, new THREE.BoxGeometry(0.35, 0.9, 3.6), wood, 258.6, 0.45, HZ);
    part(p, new THREE.CylinderGeometry(0.09, 0.12, 5, 6), steel, 260, 2.5, 362);
    part(p, new THREE.BoxGeometry(0.5, 0.5, 0.5), coral, 260, 5.05, 362);
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const kit = new THREE.Mesh(geo, this.vertMat);
    kit.name = 'balloon-hut'; kit.castShadow = false; kit.receiveShadow = true;
    this.group.add(kit);
    // Exactly six PropKit props; the turquoise neon is the only sign at rest.
    props.add(this.group, 'neon', { x: 258.2, y: 4.6, z: HZ, rotY: -Math.PI / 2, text: 'BALLOON', color: 0x26c6d9 });
    props.add(this.group, 'lamp', { x: 260, z: 378 });
    props.add(this.group, 'floodlight', { x: 261, z: 363, rotY: -Math.PI / 2, color: 0x26c6d9 });
    props.add(this.group, 'desk', { x: 259.5, z: 374.5, rotY: -Math.PI / 2, text: 'TICKETS' });
    props.add(this.group, 'stall', { x: 264, z: 360, rotY: -Math.PI / 2, text: 'BALLAST', color: 0xff6a5a });
    props.add(this.group, 'cones', { x: 259, z: 376, rotY: Math.PI / 2, color: 0xff6a5a });
  }

  private balloonGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const env = new THREE.SphereGeometry(3.4, 20, 14).toNonIndexed();
    const ep = env.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) {
      let px = ep.getX(i), py = ep.getY(i), pz = ep.getZ(i);
      if (py > 1.2) { const f = 1 - 0.35 * Math.pow((py - 1.2) / 2.2, 2); px *= f; pz *= f; }
      else if (py < -2) { const f = 1 - 0.18 * ((-py - 2) / 1.4); px *= f; pz *= f; }
      ep.setXYZ(i, px * 0.92, py + 5.4, pz * 0.92);
      const sector = Math.floor((((Math.atan2(px, pz) + Math.PI) / (Math.PI * 2)) * 8) % 8);
      const v = sector % 2 === 0 ? 1 : 0.42;
      col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v;
    }
    env.setAttribute('color', new THREE.BufferAttribute(col, 3));
    env.computeVertexNormals();
    parts.push(env);
    part(parts, new THREE.BoxGeometry(1.3, 0.7, 1.3), 0x8a5a2e, 0, 0.35, 0);
    part(parts, new THREE.BoxGeometry(1.5, 0.12, 1.5), 0x5a3a1e, 0, 0.72, 0);
    part(parts, new THREE.CylinderGeometry(0.24, 0.3, 0.3, 8), 0x2b2f36, 0, 0.9, 0);
    for (const sx of [-0.6, 0.6]) for (const sz of [-0.6, 0.6]) beam(parts, sx, 0.7, sz, sx * 0.8, 2.4, sz * 0.8, 0.04, 0x3a322a);
    const geo = mergeGeometries(parts, false);
    if (!geo) return new THREE.BoxGeometry(1.3, 0.7, 1.3);
    return geo;
  }

  private buildParked() {
    const mesh = new THREE.InstancedMesh(this.balloonGeometry(), this.vertMat, 3);
    mesh.name = 'balloon-parked'; mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.parked = mesh;
    for (let i = 0; i < 3; i++) { this.tmp.setHex(STRIPES[i]); mesh.setColorAt(i, this.tmp); this.placeParked(i, 0); }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.visible = false;
    this.group.add(mesh);
  }
  private placeParked(i: number, t: number) {
    const spots: [number, number, number][] = [[261, 0, 364], [265, 0, 374], [272, 0, 362]];
    const sway = Math.sin(t * 1.3 + i * 2.1) * 0.04 * (0.5 + this.windSpeed * 0.25);
    this.euler.set(sway * 0.5, i * 1.1 + sway, sway * 0.4); this.quat.setFromEuler(this.euler);
    this.pos.set(spots[i][0], spots[i][1] + Math.sin(t * 1.6 + i) * 0.05 * this.windSpeed, spots[i][2]);
    this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
    this.parked.setMatrixAt(i, this.mat);
  }

  private buildPlayerBalloon() {
    const m = new THREE.Mesh(this.balloonGeometry(), this.vertMat);
    m.name = 'balloon-player';
    this.flyGroup.add(m);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8), this.lampMat);
    lamp.name = 'ballast-lamp'; lamp.position.set(0, 1.25, 0);
    this.lamp = lamp;
    this.flyGroup.add(lamp);
  }

  private sampleWind() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    let base = Math.PI;
    if (w && Math.hypot(w.x, w.z) > 0.3) base = Math.atan2(w.x, w.z);
    this.windAngle = base + (Math.random() * 1.4 - 0.7);
    this.windSpeed = 2.5 + Math.random() * 3.5;
  }

  private startFlight() {
    if (!charge(this.game, PAY.petty, 'Balloon flight')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars for a flight`); return; }
    this.flying = true; this.elapsed = 0; this.flightLeft = FLIGHT_TIME;
    this.px = LAUNCH.x; this.pz = LAUNCH.z; this.py = this.ground(LAUNCH.x, LAUNCH.z) + 1.5;
    this.vy = 0; this.trades = 0; this.bagsLeft = BAGS;
    this.settle = false; this.timeUp = false; this.calm = 1; this.flash = 0; this.windT = 0;
    this.sampleWind();
    this.game.player.frozen = true; this.game.player.velocity.set(0, 0, 0);
    this.flyGroup.visible = true; this.parked.visible = true;
    this.game.hud.toast('AIRBORNE!', 'Drop a bag only while the basket rises - 6 clean trades to bank');
    this.game.bus.emit('mission', { kind: 'start', id: 'balloon-ballast', text: 'Drop bags on the rise, settle on the ring' });
  }

  private dropBag() {
    if (!this.flying || this.bagsLeft <= 0) { if (this.flying) this.game.hud.toast('NO BAGS LEFT', 'No ballast to trade with'); return; }
    this.bagsLeft--; this.flash = 1;
    this.falling.push({ x: this.px, y: this.py + 0.4, z: this.pz, vy: 0,
      h: inst.add('box', { x: this.px, y: this.py + 0.4, z: this.pz, sx: 0.55, sy: 0.4, sz: 0.55, color: 0xc9b48a, owner: this.group }) });
    if (this.vy > 0.3) {
      this.trades++; this.calm *= 0.55; this.vy *= 0.5;
      this.game.hud.toast(`CLEAN TRADE ${this.trades}/${NEED}`, 'Calm for height - the rise is banked');
      if (this.trades >= NEED && !this.settle) { this.settle = true; this.game.hud.toast('SIX TRADES!', 'Settling gently onto the ring'); }
    } else {
      this.flightLeft -= 10; this.calm = Math.min(1.4, this.calm + 0.2);
      this.game.hud.toast('FALLING DROP!', '-10 s: drop only while the basket rises');
    }
  }

  private endFlight(pay: number, big: string, small: string) {
    const g = this.game, p = g.player;
    const ok = pay > 0;
    this.flying = false; this.flyGroup.visible = false; this.parked.visible = false;
    this.ringMesh.visible = false; this.landRing?.setVisible(false);
    this.setHud('');
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(this.px, this.ground(this.px, this.pz) + 0.1, this.pz));
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Balloon ballast trade' });
    g.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'balloon-ballast' });
    g.hud.toast(big, small + (pay > 0 ? ` +${pay} dollars` : ''));
  }

  private updateFly(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || g.dead || p.health <= 0) { this.endFlight(0, 'FLIGHT ABORTED', 'Back on solid ground'); return; }
    this.elapsed += dt; this.flightLeft -= dt;
    this.windT += dt;
    if (this.windT >= 20) { this.windT = 0; this.sampleWind(); }
    if (!this.settle && !this.timeUp) {
      const want = Math.sin(this.elapsed * 0.85) * 2.6 + (this.py < 10 ? 2.5 : 0);
      this.vy += (want - this.vy) * Math.min(1, 1.6 * dt);
    } else {
      const want = this.timeUp || this.pz >= RING.z - 12 ? -2.0 : 0.3;
      this.vy += ((want - this.vy) * Math.min(1, 1.4 * dt));
    }
    if (this.flightLeft <= 0 && !this.timeUp) { this.timeUp = true; this.settle = true; g.hud.toast('TIME UP!', 'Ballast dropping - settle on the ring'); }
    this.py += this.vy * dt;
    if (this.py > CEIL) { this.py = CEIL; this.vy = Math.min(this.vy, 0); }
    if (!this.settle && this.py < 6) { this.py = 6; this.vy = Math.max(this.vy, 0); }
    if (this.pz < RING.z) this.pz += 3.1 * dt; else this.pz = RING.z;
    this.px += ((RING.x - this.px) * 0.18 + Math.sin(this.windAngle) * this.windSpeed * 0.35) * dt;
    const gy = this.ground(this.px, this.pz);
    if ((this.settle || this.timeUp) && this.py <= gy + 1.2) {
      const dRing = Math.hypot(this.px - RING.x, this.pz - RING.z);
      if (dRing <= 12) {
        const pay = this.trades >= NEED ? PAY.job : this.trades * PAY.petty;
        this.endFlight(pay, 'CLEAN SETTLE!', `${dRing.toFixed(1)} m from ring centre, ${this.trades}/${NEED} trades`);
      } else this.endFlight(0, 'MISSED THE RING', `${dRing.toFixed(1)} m from the ring centre`);
      return;
    }
    const sway = 0.05 * this.calm * (0.5 + this.windSpeed * 0.25);
    this.flyGroup.position.set(this.px, this.py, this.pz);
    this.flyGroup.rotation.set(Math.sin(g.time * 1.1) * sway, Math.sin(g.time * 0.4) * 0.06, -this.vy * 0.02 * this.calm);
    this.flash = Math.max(0, this.flash - dt * 3);
    this.lampMat.emissiveIntensity = this.vy > 0.3 ? 1.4 + Math.sin(g.time * 8) * 0.5 + this.flash * 2 : 0.35 + this.flash * 2;
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz));
    const it = (g as any).interact;
    if (it?.offer) it.offer({ id: 'balloon-drop-bag', x: this.px, y: 1, z: this.pz, r: 10, priority: 4,
      label: this.vy > 0.3 ? `Drop bag - rising! ${this.trades}/${NEED}` : `Drop bag - falling, -10 s (${this.trades}/${NEED})`, act: () => this.dropBag() });
    this.setHud(`BALLOON ${Math.max(0, Math.round(this.py - gy))} m ${this.vy > 0.3 ? 'RISING' : 'FALLING'} - ${Math.max(0, Math.ceil(this.flightLeft))} s - TRADES ${this.trades}/${NEED} - BAGS ${this.bagsLeft}`);
  }

  private updateFalling(dt: number) {
    for (let i = this.falling.length - 1; i >= 0; i--) {
      const b = this.falling[i];
      b.vy -= 22 * dt; b.y += b.vy * dt;
      if (b.y <= this.ground(b.x, b.z) + 0.2) { b.h.remove(); this.falling.splice(i, 1); continue; }
      b.h.setTRS(b.x, b.y, b.z, 0.55, 0.4, 0.55);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const near = Math.hypot(pp.x - HX, pp.z - HZ) < NEAR || this.flying;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; }
    this.ringMesh.visible = this.flying;
    this.landRing?.setVisible(this.flying);
    this.parked.visible = this.flying;
    this.ringMat.emissiveIntensity = 0.9 + Math.sin(g.time * 3) * 0.35;
    const cam = g.gfx.camera.position;
    if (Math.hypot(cam.x - HX, cam.z - HZ) < 300) {
      for (let i = 0; i < 3; i++) this.placeParked(i, g.time);
      this.parked.instanceMatrix.needsUpdate = true;
    }
    if (this.flying) { this.updateFly(dt); this.updateFalling(dt); return; }
    this.updateFalling(dt);
    this.setHud('');
    if (!near || g.player.vehicle || g.dead) return;
    if (g.frameBlips.length < 200) g.frameBlips.push({ x: DOOR_RING.x, z: DOOR_RING.z, color: '#26c6d9', size: 1.4 });
    const it = (g as any).interact;
    if (it?.offer && Math.hypot(pp.x - DOOR_RING.x, pp.z - DOOR_RING.z) < 3.2)
      it.offer({ id: 'balloon-flight', x: DOOR_RING.x, y: 1, z: DOOR_RING.z, r: 3, priority: 3,
        label: `Balloon flight - ${PAY.petty} dollars, drop bags on the rise for ${PAY.job}`, act: () => this.startFlight() });
  }
}
