/**
 * S272 — The Airship Hangar and cloud market. A 40 x 20 m hangar on the
 * airport apron at (770, 170): a 28 m original airship on its cradle, workbenches,
 * a gas tank, a ticket kiosk and a cloud-market row of four lemonade stalls.
 * Press E at the kiosk for a 10 dollar ticket, then E at the gondola to ride a
 * 3-minute loop over the airport at y 60-90 m (A/D steer, hold E to dip for a
 * photo bonus). Press E at a stall for an 8 dollar lemonade (+20 HP).
 * One merged hangar kit + one airship mesh + one visitor InstancedMesh.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = 770, CZ = 170, HW = 20, HD = 10, ROOF_H = 11;
const KIOSK = { x: 760, z: 170 };
const GONDOLA = { x: 770, z: 176 };
const STALLS = [
  { x: 786, z: 163, name: 'LEMONADE' }, { x: 786, z: 171, name: 'SOUVENIRS' },
  { x: 786, z: 179, name: 'LEMONADE' }, { x: 794, z: 170, name: 'ICE TEA' },
];
const SHIRTS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a, 0x26c6d9];
const FLIGHT_TIME = 180;
const LOOP_RX = 58, LOOP_RZ = 38, LOOP_CX = 795, LOOP_CZ = 170;

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class AirshipHangar implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private ship!: THREE.Mesh;
  private visitors!: THREE.InstancedMesh;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private base = 0;
  private lastHint = '';
  private announced = false;
  private wasVisible = false;
  private flying = false;
  private flightT = 0;
  private loopAngle = 0;
  private steer = 0;
  private dipping = false;
  private dipT = 0;
  private photos = 0;
  private ticket = false;
  private lemonCd = 0;
  private visX = new Float32Array(7); private visZ = new Float32Array(7);
  private visD = new Float32Array(7); private visSpd = new Float32Array(7);
  private visPhase = new Float32Array(7);
  private loops: { x0: number; x1: number; z0: number; z1: number }[] = [];
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private hudT = 0; private lastHud = '';

  constructor(private game: Game) {
    (game as any).airshipHangar = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.loops = [
      { x0: 758, x1: 782, z0: 163, z1: 177 }, { x0: 784, x1: 798, z0: 164, z1: 176 },
      { x0: 762, x1: 792, z0: 162, z1: 178 }, { x0: 786, x1: 796, z0: 165, z1: 175 },
    ];
    for (let i = 0; i < 7; i++) {
      this.visSpd[i] = 0.7 + (i % 3) * 0.25;
      this.visPhase[i] = i * 1.41;
      this.visD[i] = (i * 29.3) % 120;
    }
    this.buildKit();
    this.ship = new THREE.Mesh(this.buildShip(), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.15 }));
    this.ship.name = 'airship-hangar-ship';
    this.ship.frustumCulled = false;
    this.parkShip();
    this.group.add(this.ship);
    this.buildVisitors();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 70, 1.6);
    this.flood.position.set(CX, ROOF_H - 1, CZ);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.flying, visible: this.group.visible, flying: this.flying,
      riders: this.flying ? 1 : 0, ticket: this.ticket, photos: this.photos,
      flight: +this.flightT.toFixed(1), x: +this.ship.position.x.toFixed(1),
      y: +this.ship.position.y.toFixed(1), z: +this.ship.position.z.toFixed(1),
      visitors: 7, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 8 && h < 20;
  }

  private parkShip() {
    this.ship.position.set(CX, this.base + 7.2, CZ);
    this.ship.rotation.set(0, 0, 0);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const b = this.base;
    // Apron + floor + roof (gable: two sloped slabs) + walls with a west door gap.
    parts.push(part(new THREE.BoxGeometry(46, 0.35, 26), CX, b - 0.18, CZ, 0, 0, 0, 0x9a9aa0));
    parts.push(part(new THREE.BoxGeometry(40, 0.12, 20), CX, b + 0.06, CZ, 0, 0, 0, 0xb8b0a0));
    const slope = Math.hypot(HD, ROOF_H) + 0.4, tilt = Math.atan2(ROOF_H, HD);
    parts.push(part(new THREE.BoxGeometry(40, 0.25, slope), CX, b + ROOF_H / 2, CZ - HD / 2, tilt, 0, 0, 0x5f6b78));
    parts.push(part(new THREE.BoxGeometry(40, 0.25, slope), CX, b + ROOF_H / 2, CZ + HD / 2, -tilt, 0, 0, 0x66727f));
    parts.push(part(new THREE.BoxGeometry(40, 0.4, 0.4), CX, b + ROOF_H + 0.1, CZ, 0, 0, 0, 0x39434e));
    // East, north, south walls; west wall split around the door.
    parts.push(part(new THREE.BoxGeometry(0.3, 7, 20), CX + HW, b + 3.5, CZ, 0, 0, 0, 0xc8bfae));
    parts.push(part(new THREE.BoxGeometry(40, 7, 0.3), CX, b + 3.5, CZ - HD, 0, 0, 0, 0xc8bfae));
    parts.push(part(new THREE.BoxGeometry(40, 7, 0.3), CX, b + 3.5, CZ + HD, 0, 0, 0, 0xc8bfae));
    parts.push(part(new THREE.BoxGeometry(0.3, 7, 6), CX - HW, b + 3.5, CZ - HD + 3, 0, 0, 0, 0xc8bfae));
    parts.push(part(new THREE.BoxGeometry(0.3, 7, 6), CX - HW, b + 3.5, CZ + HD - 3, 0, 0, 0, 0xc8bfae));
    parts.push(part(new THREE.BoxGeometry(0.3, 0.3, 6), CX - HW, b + 3.4, CZ, 0, 0, 0, 0x8a7f6a));
    parts.push(part(new THREE.BoxGeometry(1.4, 3.2, 0.2), CX - HW - 0.7, b + 1.6, CZ, 0, 0, 0, 0x2f6b3a));
    // Cradle trestles under the parked hull.
    for (const dz of [-9, -4.5, 0, 4.5, 9]) {
      parts.push(part(new THREE.BoxGeometry(3.4, 5.2, 0.5), CX, b + 2.6, CZ + dz, 0, 0, 0, 0x6b4f2e));
      parts.push(part(new THREE.BoxGeometry(3.4, 0.5, 1.2), CX, b + 5.4, CZ + dz, 0, 0, 0, 0x8a6a3a));
    }
    // Workbenches, gas tank, kiosk.
    for (const dz of [-7.5, -6.4]) {
      parts.push(part(new THREE.BoxGeometry(3, 0.9, 1.1), 760, b + 0.45, 168 + dz + 2, 0, 0, 0, 0x7a5a34));
      parts.push(part(new THREE.BoxGeometry(2.4, 0.08, 0.8), 760, b + 0.95, 168 + dz + 2, 0, 0, 0, 0xd8d8dc));
    }
    parts.push(part(new THREE.CylinderGeometry(1.6, 1.6, 4.6, 12), 796, b + 2.3, 165.5, 0, 0, 0, 0xb08d2e));
    parts.push(part(new THREE.BoxGeometry(2.2, 2.6, 1.2), KIOSK.x, b + 1.3, KIOSK.z, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.15, 1.6), KIOSK.x, b + 2.75, KIOSK.z, 0, 0, 0, 0xffb400));
    // Four cloud-market stalls: counter, striped awning, crates.
    for (const s of STALLS) {
      parts.push(part(new THREE.BoxGeometry(3.4, 0.9, 1.2), s.x, b + 0.45, s.z, 0, 0, 0, 0x8a5a30));
      parts.push(part(new THREE.BoxGeometry(3.8, 0.1, 1.8), s.x, b + 2.4, s.z, -0.25, 0, 0, s.name === 'SOUVENIRS' ? 0x9b30ff : 0xff7a1a));
      parts.push(part(new THREE.BoxGeometry(3.8, 0.1, 1.8), s.x, b + 2.4, s.z, -0.25, 0, 0, 0xffffff));
      for (const px of [-1.5, 1.5]) {
        parts.push(part(new THREE.BoxGeometry(0.12, 2.4, 0.12), s.x + px, b + 1.2, s.z - 0.8, 0, 0, 0, 0x4a3a28));
        parts.push(part(new THREE.BoxGeometry(0.12, 2.4, 0.12), s.x + px, b + 1.2, s.z + 0.8, 0, 0, 0, 0x4a3a28));
      }
      parts.push(part(new THREE.BoxGeometry(0.6, 0.5, 0.6), s.x - 1, b + 1.15, s.z, 0, 0, 0, 0xf2e84d));
      parts.push(part(new THREE.BoxGeometry(0.6, 0.5, 0.6), s.x + 1, b + 1.15, s.z, 0, 0, 0, 0xffffff));
    }
    // Floodlight poles inside.
    for (const [px, pz] of [[758, 163], [798, 177]] as const) {
      parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 6, 7), px, b + 3, pz, 0, 0, 0, 0x3a3f4a));
      parts.push(part(new THREE.BoxGeometry(1.1, 0.3, 0.5), px, b + 6.1, pz, 0, Math.atan2(CX - px, CZ - pz), 0, 0xffe9b0));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.05, side: THREE.DoubleSide }));
    this.kit.name = 'airship-hangar-kit';
    this.group.add(this.kit);
  }

  private buildShip(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const profile: [number, number][] = [
      [-14, 0.3], [-12, 1.8], [-9, 3.6], [-5, 4.8], [-1, 5.2], [3, 5.2], [7, 4.6], [11, 3.2], [13.5, 1.5], [14, 0.3],
    ];
    const lathe = new THREE.LatheGeometry(profile.map(([z, r]) => new THREE.Vector2(r, z)), 20).rotateX(Math.PI / 2);
    lathe.scale(1, 0.88, 1);
    parts.push(tint(flat(lathe), 0xe8e2d4));
    parts.push(tint(flat(new THREE.BoxGeometry(3.2, 2.0, 6.2).translate(0, -5.4, 3)), 0x2b3a4a));
    parts.push(tint(flat(new THREE.BoxGeometry(2.8, 1.0, 0.4).translate(0, -5.2, 6.3)), 0x9fd8ff));
    parts.push(tint(flat(new THREE.BoxGeometry(0.35, 5.0, 7.0).translate(0, 2.4, -11.5)), 0xc8372a));
    parts.push(tint(flat(new THREE.BoxGeometry(11.5, 0.35, 4.0).translate(0, 0.2, -12)), 0xc8372a));
    parts.push(tint(flat(new THREE.BoxGeometry(0.35, 4.0, 6.0).translate(0, -2.2, -11.5)), 0xc8372a));
    parts.push(tint(flat(new THREE.SphereGeometry(1.8, 12, 8).scale(1, 0.88, 1).translate(0, 0, 13.8)), 0xc8372a));
    for (const sx of [-2.4, 2.4]) {
      parts.push(tint(flat(new THREE.CylinderGeometry(0.16, 0.16, 2.2, 6).translate(sx, -4.5, 1.6)), 0x39434e));
      parts.push(tint(flat(new THREE.CylinderGeometry(0.16, 0.16, 2.2, 6).translate(sx, -4.5, 4.6)), 0x39434e));
    }
    // Gondola canopy + roof strip so the west show spot reads as a flying craft.
    parts.push(tint(flat(new THREE.BoxGeometry(3.4, 0.15, 6.4).translate(0, -4.35, 3)), 0xffb400));
    return mergeGeometries(parts, false) ?? tint(flat(new THREE.BoxGeometry(8, 5, 28)), 0xe8e2d4);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildVisitors() {
    this.visitors = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 7);
    this.visitors.name = 'airship-hangar-visitors';
    this.visitors.frustumCulled = false;
    this.visitors.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 7; i++) this.visitors.setColorAt(i, this.tmp.setHex(SHIRTS[i % SHIRTS.length]));
    if (this.visitors.instanceColor) this.visitors.instanceColor.needsUpdate = true;
    this.group.add(this.visitors);
    this.folk = dressPeople(this.visitors, 'casual', { trial: true, owner: this.visitors });
  }

  private loopPoint(i: number, d: number, out: { x: number; z: number; yaw: number }) {
    const L = this.loops[i % this.loops.length];
    const w = L.x1 - L.x0, h = L.z1 - L.z0, per = 2 * (w + h);
    d = ((d % per) + per) % per;
    if (d < w) { out.x = L.x0 + d; out.z = L.z0; out.yaw = Math.PI / 2; }
    else if (d < w + h) { out.x = L.x1; out.z = L.z0 + (d - w); out.yaw = 0; }
    else if (d < 2 * w + h) { out.x = L.x1 - (d - w - h); out.z = L.z1; out.yaw = -Math.PI / 2; }
    else { out.x = L.x0; out.z = L.z1 - (d - 2 * w - h); out.yaw = Math.PI; }
  }

  private updateVisitors(dt: number, t: number) {
    const pt = { x: 0, z: 0, yaw: 0 };
    for (let i = 0; i < 7; i++) {
      this.visD[i] += this.visSpd[i] * dt;
      this.loopPoint(i, this.visD[i], pt);
      this.visX[i] = pt.x; this.visZ[i] = pt.z;
      const bob = Math.abs(Math.sin(t * 5 + this.visPhase[i])) * 0.05;
      this.euler.set(0, pt.yaw, Math.sin(t * 2 + this.visPhase[i]) * 0.08, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(pt.x, this.base + bob, pt.z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.visitors.setMatrixAt(i, this.mat);
    }
    this.visitors.instanceMatrix.needsUpdate = true;
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private pay(n: number, reason: string) {
    if (n !== 0) this.game.bus.emit('cash', { amount: n, reason });
  }

  private heal(n: number) {
    const p = this.game.player;
    p.health = Math.min((p as any).maxHealth ?? 100, p.health + n);
  }

  private startFlight() {
    const g = this.game, p = g.player;
    this.flying = true; this.flightT = 0; this.loopAngle = 0; this.steer = 0;
    this.dipping = false; this.dipT = 0; this.photos = 0; this.ticket = false;
    p.frozen = true;
    g.bus.emit('toast', { big: 'AIRSHIP DECK', small: 'A/D steer the loop · hold E to dip for a photo bonus' });
  }

  private endFlight(pay: number, reason: string) {
    const g = this.game, p = g.player;
    this.flying = false; this.dipping = false; this.dipT = 0;
    this.parkShip();
    p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(GONDOLA.x, this.base + 0.2, GONDOLA.z));
    p.facing = 0;
    this.hud.style.opacity = '0';
    if (pay > 0) this.pay(pay, 'Airship flight');
    g.bus.emit('toast', { big: 'BACK ON THE GROUND', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateFlight(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endFlight(0, 'Flight cut short'); return; }
    this.flightT += dt;
    if (this.flightT >= FLIGHT_TIME) {
      const pay = Math.min(250, 100 + this.photos * 50);
      this.endFlight(pay, this.photos > 0 ? `${this.photos} photo bonus${this.photos > 1 ? 'es' : ''} banked` : 'Loop complete');
      return;
    }
    const steerIn = inp.axis('KeyA', 'KeyD');
    this.steer += (steerIn - this.steer) * Math.min(1, 3 * dt);
    this.loopAngle += (0.055 + this.steer * 0.02) * dt * 2.2;
    const dipTarget = inp.down('KeyE') ? 1 : 0;
    const wasDip = this.dipping;
    this.dipping = dipTarget === 1;
    if (this.dipping) this.dipT += dt;
    else if (wasDip && this.dipT >= 0.8 && this.photos < 3) {
      this.photos++;
      g.bus.emit('toast', { big: 'PHOTO BONUS', small: `${this.photos}/3 dip photos banked` });
    }
    if (!this.dipping) this.dipT = 0;
    const dip = this.dipping ? 12 : 0;
    const x = LOOP_CX + Math.cos(this.loopAngle) * (LOOP_RX + this.steer * 6);
    const z = LOOP_CZ + Math.sin(this.loopAngle) * (LOOP_RZ + this.steer * 4);
    const y = 74 + Math.sin(this.loopAngle * 2) * 8 - dip;
    this.ship.position.set(x, y, z);
    this.ship.rotation.set(Math.sin(this.loopAngle * 2) * 0.03 - (this.dipping ? 0.08 : 0), -this.loopAngle + Math.PI / 2, 0.06);
    p.teleport(new THREE.Vector3(x, y - 5.4, z));
    p.facing = -this.loopAngle + Math.PI / 2;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(FLIGHT_TIME - this.flightT));
      const line = `AIRSHIP · ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left · photos ${this.photos}/3 · ${Math.round(y)} m${this.dipping ? '\nDIPPING — release for the photo bonus' : '\nA/D steer · hold E to dip'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'AIRSHIP HANGAR', small: 'Kiosk ticket, then board the gondola — lemonades at the stalls' });
    }
    if (this.lemonCd > 0) this.lemonCd -= dt;
    this.flood.intensity = g.gfx.night * 80;
    if (this.flying) { this.updateFlight(dt); if (this.flying) return; }
    if (!near) return;
    g.frameBlips.push({ x: KIOSK.x, z: KIOSK.z, color: '#ffb400', size: 1.4 });
    g.frameBlips.push({ x: GONDOLA.x, z: GONDOLA.z, color: '#7ee7ff', size: 1.2 });
    this.updateVisitors(dt, g.time);
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const pp = g.player.position;
    const dKiosk = Math.hypot(pp.x - KIOSK.x, pp.z - KIOSK.z);
    const dGondola = Math.hypot(pp.x - GONDOLA.x, pp.z - GONDOLA.z);
    let nearestStall = -1, dStall = 99;
    for (let i = 0; i < STALLS.length; i++) {
      const d = Math.hypot(pp.x - STALLS[i].x, pp.z - STALLS[i].z);
      if (d < dStall) { dStall = d; nearestStall = i; }
    }
    if (!this.open()) {
      this.setHint(dKiosk < 3 || dGondola < 3 ? 'HANGAR CLOSED 08:00-20:00' : dStall < 3 ? 'STALLS CLOSED' : '');
      return;
    }
    if (dKiosk < 3) {
      this.setHint(this.ticket ? 'TICKET IN HAND — head to the gondola' : 'E — Airship ticket (10 dollars)');
      if (g.input.pressed('KeyE') && !this.ticket) {
        if (g.player.cash < 10) { g.bus.emit('toast', { big: 'NEED 10 DOLLARS', small: 'The kiosk takes cash, not wishes' }); }
        else { this.pay(-10, 'Airship ticket'); this.ticket = true; g.bus.emit('toast', { big: 'TICKET', small: 'Board at the gondola under the hull' }); }
      }
    } else if (dGondola < 3) {
      this.setHint(this.ticket ? 'E — Board the airship' : 'BUY A TICKET AT THE KIOSK FIRST');
      if (g.input.pressed('KeyE') && this.ticket) this.startFlight();
    } else if (dStall < 3 && this.lemonCd <= 0) {
      this.setHint(`E — ${STALLS[nearestStall].name} (8 dollars)`);
      if (g.input.pressed('KeyE')) {
        if (g.player.cash < 8) { g.bus.emit('toast', { big: 'NEED 8 DOLLARS', small: 'The stall does not take credit' }); return; }
        this.pay(-8, 'Hangar lemonade');
        this.heal(20);
        this.lemonCd = 30;
        g.bus.emit('toast', { big: 'LEMONADE', small: '+20 HP, clouds included' });
      }
    } else this.setHint('');
  }
}
