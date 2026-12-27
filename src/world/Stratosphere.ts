/**
 * S202 - The Stratosphere Station. A research-balloon station in the east
 * outskirts at (1150, -720): winch shed, 14 m launch gantry, windsock,
 * two parked balloons and a sample-return rack. Press E at the gantry for
 * a 25 dollar, 5-minute flight: the balloon climbs to 800 m on the same
 * veering-wind drift math as Balloons.ts, W/S trims altitude, A/D steers
 * through 3 marked air gates. Collecting all 3 canisters pays 200-450
 * dollars plus 25 per gate hit at full trim; dropping below 50 m before
 * you have climbed high ends the flight unpaid. Press E at the rack for
 * a 5 dollar sample (+10 HP). Daytime only, 08:00-19:00. Kit is one
 * merged mesh, balloons and gates are one InstancedMesh each.
 */
import * as THREE from 'three';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { mats } from '../render/Mats';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 1150, CZ = -720;
const OPEN_FROM = 8, OPEN_TO = 19;
const FLIGHT_TIME = 300, TICKET = 25, MAX_ALT = 820, LAND_ALT = 50;
const GANTRY = { x: CX, z: CZ - 8 };
const RACK = { x: CX + 11, z: CZ + 8 };
const SHED = { x: CX - 17, z: CZ + 6 };
const SOCK = { x: CX + 15, z: CZ - 6 };
const HERO_PARK = { x: CX + 6, z: CZ - 8 };
const PARK2 = { x: CX + 24, z: CZ - 2 };
const GATES: { x: number; alt: number; z: number }[] = [
  { x: CX + 70, alt: 260, z: CZ - 70 },
  { x: CX + 190, alt: 460, z: CZ + 30 },
  { x: CX + 80, alt: 660, z: CZ + 150 },
];
const SHIRTS = [0xf2b705, 0x38a8d8, 0xffffff, 0xff7a1a, 0x3cdc5a, 0xff4d6d];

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0) {
  return part(new THREE.BoxGeometry(w, h, d), x, y, z, 0, ry, 0, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, 0, hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

export class Stratosphere implements System {
  private root = new THREE.Group();
  private balloons!: THREE.InstancedMesh;
  private gates!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private sock!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private base = 0;
  private flying = false;
  private flightT = 0;
  private px = HERO_PARK.x; private py = 0; private pz = HERO_PARK.z;
  private yaw = 0.8; private vy = 0; private maxAlt = 0;
  private nextGate = 0; private bonus = 0;
  private windSpeed = 2.4; private windAngle = 0.55;
  private sampleCd = 0; private hudT = 0; private lastHud = '';
  private personX = new Float32Array(6); private personZ = new Float32Array(6);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color(); private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).stratosphere = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.py = this.base + 10.5;
    this.buildKit();
    this.buildBalloons();
    this.buildGates();
    this.buildPeople();
    this.buildSock();
    this.flood = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.flood.position.set(GANTRY.x, this.base + 15, GANTRY.z);
    this.root.add(this.flood);
    this.root.name = 'stratosphere-station';
    game.gfx.scene.add(this.root);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#d8f2ff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,14,24,.72);border:2px solid #38a8d8;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
  }

  debug() {
    return {
      active: this.flying, visible: this.root.visible, balloons: 3, flying: this.flying,
      collected: this.nextGate, bonus: this.bonus, alt: Math.round(Math.max(0, this.py - this.base)),
      timeLeft: this.flying ? Math.max(0, Math.round(FLIGHT_TIME - this.flightT)) : 0,
      open: this.isOpen(), tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return this.base;
  }
  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_FROM && h < OPEN_TO; }
  private setHint(text: string) { if (this.hint.textContent !== text) this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setPanel(text: string, show: boolean) { if (show && text !== this.lastHud) { this.lastHud = text; this.panel.textContent = text; } this.panel.style.opacity = show ? '1' : '0'; }
  private solid(x: number, y: number, z: number, hx: number, hy: number, hz: number) {
    try { this.game.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y + hy, z).setFriction(0.9)); } catch { /* no collider */ }
  }

  private buildKit() {
    const b = this.base, parts: THREE.BufferGeometry[] = [];
    const steel = 0x8a8f99, dark = 0x3a3f4a, orange = 0xff7a1a, yellow = 0xf2b705, conc = 0xa8a39a, gravel = 0x8d867c;
    parts.push(box(52, 0.35, 40, CX, b + 0.1, CZ, gravel));
    parts.push(box(52, 0.08, 40, CX, b + 0.3, CZ, 0x9a948a));
    // shed with door, window and roof
    parts.push(box(11, 3.6, 6, SHED.x, b + 1.8, SHED.z, 0xd9d2c2));
    parts.push(box(12.2, 0.25, 7.2, SHED.x, b + 3.7, SHED.z, orange));
    parts.push(box(1.6, 2.4, 0.16, SHED.x, b + 1.2, SHED.z - 3.05, dark));
    parts.push(box(2.4, 1.2, 0.1, SHED.x + 3.2, b + 2.1, SHED.z - 3.05, 0xa8d8e8));
    parts.push(box(2.4, 1.2, 0.1, SHED.x - 3.2, b + 2.1, SHED.z - 3.05, 0xa8d8e8));
    parts.push(box(5, 0.9, 0.12, SHED.x, b + 4.3, SHED.z - 3.6, dark));
    parts.push(box(1.1, 1.6, 1.1, SHED.x + 6.5, b + 0.8, SHED.z - 3, yellow));
    parts.push(cyl(0.3, 0.3, 1.0, SHED.x + 4.5, b + 4.2, SHED.z - 1.5, steel, 8));
    this.solid(SHED.x, b, SHED.z, 5.5, 1.8, 3);
    // 14 m launch gantry: four legs, cross-bracing, platform, winch drum and cable
    for (const sx of [-2.6, 2.6]) for (const sz of [-2.6, 2.6]) parts.push(box(0.3, 14, 0.3, GANTRY.x + sx, b + 7, GANTRY.z + sz, steel));
    for (const y of [3.5, 7, 10.5, 14]) {
      parts.push(box(5.6, 0.25, 0.25, GANTRY.x, b + y, GANTRY.z - 2.6, dark));
      parts.push(box(5.6, 0.25, 0.25, GANTRY.x, b + y, GANTRY.z + 2.6, dark));
      parts.push(box(0.25, 0.25, 5.6, GANTRY.x - 2.6, b + y, GANTRY.z, dark));
      parts.push(box(0.25, 0.25, 5.6, GANTRY.x + 2.6, b + y, GANTRY.z, dark));
    }
    parts.push(beam(GANTRY.x - 2.6, b + 3.5, GANTRY.z - 2.6, GANTRY.x + 2.6, b + 7, GANTRY.z + 2.6, 0.09, dark));
    parts.push(beam(GANTRY.x + 2.6, b + 3.5, GANTRY.z + 2.6, GANTRY.x - 2.6, b + 7, GANTRY.z - 2.6, 0.09, dark));
    parts.push(beam(GANTRY.x - 2.6, b + 7, GANTRY.z - 2.6, GANTRY.x + 2.6, b + 10.5, GANTRY.z + 2.6, 0.09, dark));
    parts.push(beam(GANTRY.x + 2.6, b + 7, GANTRY.z + 2.6, GANTRY.x - 2.6, b + 10.5, GANTRY.z - 2.6, 0.09, dark));
    parts.push(box(6.4, 0.3, 6.4, GANTRY.x, b + 14.1, GANTRY.z, yellow));
    parts.push(cyl(0.55, 0.55, 1.4, GANTRY.x, b + 13.6, GANTRY.z, orange, 10, 0, Math.PI / 2));
    parts.push(cyl(0.06, 0.06, 8.5, GANTRY.x, b + 9.5, GANTRY.z, dark, 6));
    for (const sx of [-2.2, 2.2]) parts.push(box(0.16, 1.1, 0.16, GANTRY.x + sx, b + 14.7, GANTRY.z - 2.9, dark));
    parts.push(box(4.8, 0.09, 0.09, GANTRY.x, b + 15.25, GANTRY.z - 2.9, dark));
    parts.push(box(4.8, 0.09, 0.09, GANTRY.x, b + 15.25, GANTRY.z + 2.9, dark));
    // floodlight masts around the gantry
    for (const [fx, fz] of [[-7, -7], [7, -7], [7, 7], [-7, 7]] as const) {
      parts.push(cyl(0.12, 0.16, 7, GANTRY.x + fx, b + 3.5, GANTRY.z + fz, dark, 6));
      parts.push(box(1.1, 0.35, 0.3, GANTRY.x + fx, b + 7.1, GANTRY.z + fz, 0xfff2c0, Math.atan2(-fx, -fz)));
    }
    // sample-return rack: table, three canisters, sign post
    parts.push(box(4.4, 0.18, 1.6, RACK.x, b + 0.9, RACK.z, dark));
    parts.push(box(0.16, 0.9, 0.16, RACK.x - 2, b + 0.45, RACK.z - 0.6, steel));
    parts.push(box(0.16, 0.9, 0.16, RACK.x + 2, b + 0.45, RACK.z - 0.6, steel));
    parts.push(box(0.16, 0.9, 0.16, RACK.x - 2, b + 0.45, RACK.z + 0.6, steel));
    parts.push(box(0.16, 0.9, 0.16, RACK.x + 2, b + 0.45, RACK.z + 0.6, steel));
    for (let i = 0; i < 3; i++) parts.push(cyl(0.32, 0.36, 1.0, RACK.x - 1.3 + i * 1.3, b + 1.5, RACK.z, i === 1 ? yellow : 0xc0c8d0, 10));
    parts.push(cyl(0.1, 0.12, 3.2, RACK.x, b + 1.6, RACK.z + 1.6, steel, 6));
    parts.push(box(2.2, 0.6, 0.1, RACK.x, b + 3.1, RACK.z + 1.6, yellow));
    // windsock pole and fence ring
    parts.push(cyl(0.11, 0.15, 7, SOCK.x, b + 3.5, SOCK.z, steel, 8));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      parts.push(box(0.14, 1.2, 0.14, CX + Math.cos(a) * 26, b + 0.6, CZ + Math.sin(a) * 20, dark));
    }
    parts.push(cyl(0.12, 0.12, 4.2, CX - 12, b + 2.1, CZ - 12, yellow, 8));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.3, side: THREE.DoubleSide }));
    mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'stratosphere-kit';
    this.root.add(mesh);
  }

  private balloonGeometry(): THREE.BufferGeometry {
    const env = new THREE.SphereGeometry(1, 20, 14).toNonIndexed();
    const ep = env.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) {
      let px = ep.getX(i), py = ep.getY(i), pz = ep.getZ(i);
      if (py > 0.35) { const f = 1 - 0.38 * Math.pow((py - 0.35) / 0.65, 2); px *= f; pz *= f; }
      else if (py < -0.5) { const f = 1 - 0.14 * ((-py - 0.5) / 0.5); px *= f; pz *= f; }
      ep.setXYZ(i, px, py, pz);
      const sector = Math.floor((((Math.atan2(px, pz) + Math.PI) / (Math.PI * 2)) * 8) % 8);
      const v = sector % 2 === 0 ? 1 : 0.35;
      col[i * 3] = v; col[i * 3 + 1] = v; col[i * 3 + 2] = v;
    }
    env.setAttribute('color', new THREE.BufferAttribute(col, 3));
    env.deleteAttribute('uv');
    env.computeVertexNormals();
    const parts: THREE.BufferGeometry[] = [env];
    parts.push(part(new THREE.BoxGeometry(1.05, 0.6, 1.05), 0, -1.6, 0, 0, 0, 0, 0x8a5a2e));
    parts.push(part(new THREE.BoxGeometry(1.2, 0.12, 1.2), 0, -1.31, 0, 0, 0, 0, 0x5a3a1e));
    parts.push(part(new THREE.CylinderGeometry(0.22, 0.28, 0.25, 8), 0, -1.42, 0, 0, 0, 0, 0x2b2f36));
    for (const sx of [-0.52, 0.52]) for (const sz of [-0.52, 0.52]) parts.push(part(new THREE.CylinderGeometry(0.035, 0.035, 0.52, 5), sx, -1.07, sz, 0, 0, 0, 0x3a322a));
    return mergeGeometries(parts, false)!;
  }

  private buildBalloons() {
    this.balloons = new THREE.InstancedMesh(this.balloonGeometry(), mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.05, flatShading: true }), 3);
    this.balloons.name = 'stratosphere-balloons';
    this.balloons.frustumCulled = false;
    this.balloons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.tmp.setHSL(0.02, 0.85, 0.58); this.balloons.setColorAt(0, this.tmp);
    this.tmp.setHSL(0.52, 0.75, 0.55); this.balloons.setColorAt(1, this.tmp);
    this.tmp.setHSL(0.08, 0.8, 0.55); this.balloons.setColorAt(2, this.tmp);
    if (this.balloons.instanceColor) this.balloons.instanceColor.needsUpdate = true;
    this.root.add(this.balloons);
  }

  private buildGates() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.TorusGeometry(13, 0.6, 8, 28), 0, 0, 0, 0, 0, 0, 0x38d8ff),
      part(new THREE.OctahedronGeometry(1.7), 0, 0, 0, 0, 0, 0, 0xf2b705),
    ];
    this.gates = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.2, emissive: 0x114455, emissiveIntensity: 0.8 }), GATES.length);
    this.gates.name = 'stratosphere-gates';
    this.gates.frustumCulled = false;
    this.gates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < GATES.length; i++) this.refreshGateColour(i);
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;
    this.root.add(this.gates);
  }

  private refreshGateColour(i: number) {
    if (i < this.nextGate) this.tmp.setHex(0xffe14a);
    else if (i === this.nextGate) this.tmp.setHex(0xffffff);
    else this.tmp.setHex(0x557788);
    this.gates.setColorAt(i, this.tmp);
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;
  }

  private buildPeople() {
    const parts: THREE.BufferGeometry[] = [
      part(new THREE.BoxGeometry(0.34, 0.75, 0.34), -0.12, 0.38, 0, 0, 0, 0, 0x2b3a55),
      part(new THREE.BoxGeometry(0.34, 0.75, 0.34), 0.12, 0.38, 0, 0, 0, 0, 0x2b3a55),
      part(new THREE.BoxGeometry(0.62, 0.7, 0.36), 0, 1.1, 0, 0, 0, 0, 0xffffff),
      part(new THREE.BoxGeometry(0.18, 0.6, 0.18), -0.42, 1.1, 0, 0, 0, 0, 0xcccccc),
      part(new THREE.BoxGeometry(0.18, 0.6, 0.18), 0.42, 1.1, 0, 0, 0, 0, 0xcccccc),
      part(new THREE.SphereGeometry(0.19, 8, 6), 0, 1.62, 0, 0, 0, 0, 0xd8b08a),
      part(new THREE.SphereGeometry(0.22, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2), 0, 1.68, 0, 0, 0, 0, 0xf2b705),
    ];
    this.people = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8 }), 6);
    this.people.name = 'stratosphere-people';
    this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) { this.personX[i] = SHED.x + 4 + i; this.personZ[i] = SHED.z + 4; this.people.setColorAt(i, this.tmp.setHex(SHIRTS[i])); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.root.add(this.people);
    this.folk = dressPeople(this.people, 'worker', { trial: true, owner: this.people, act: (i) => (i === 0 ? 'work' : i === 1 ? 'talk' : 'stand') });
  }

  private buildSock() {
    this.sock = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.55, 2.4, 10, 1, true), mats.std({ color: 0xff7a1a, emissive: 0xcc4400, emissiveIntensity: 0.35, roughness: 0.7, side: THREE.DoubleSide }));
    this.sock.geometry.rotateX(Math.PI / 2);
    this.sock.position.set(SOCK.x, this.base + 7.1, SOCK.z);
    this.sock.name = 'stratosphere-windsock';
    this.root.add(this.sock);
  }

  private placeBalloon(i: number, x: number, y: number, z: number, yaw: number, roll: number, scale = 5.5) {
    this.euler.set(Math.sin(this.game.time * 0.5 + i * 1.7) * 0.03, yaw, roll);
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(scale, scale, scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.balloons.setMatrixAt(i, this.mat);
  }

  private startFlight() {
    const g = this.game;
    if (g.player.cash < TICKET) { g.bus.emit('toast', { big: 'NEED 25 DOLLARS', small: 'A stratosphere flight costs 25 dollars' }); return; }
    g.bus.emit('cash', { amount: -TICKET, reason: 'Stratosphere flight' });
    this.flying = true; this.flightT = 0; this.nextGate = 0; this.bonus = 0; this.maxAlt = 0; this.vy = 0;
    this.px = HERO_PARK.x; this.pz = HERO_PARK.z; this.py = this.base + 10.5;
    const g0 = GATES[0];
    this.yaw = Math.atan2(g0.x - this.px, g0.z - this.pz);
    for (let i = 0; i < GATES.length; i++) this.refreshGateColour(i);
    g.player.frozen = true; g.player.velocity.set(0, 0, 0);
    g.bus.emit('toast', { big: 'STRATOSPHERE FLIGHT', small: 'W/S trim altitude, A/D steer. Hit all 3 air gates' });
  }

  private endFlight(pay: number, big: string, small: string) {
    const g = this.game;
    this.flying = false; this.vy = 0; this.hudT = 0;
    this.setPanel('', false);
    g.player.frozen = false; g.player.velocity.set(0, 0, 0);
    g.player.teleport(this.tmpV.set(GANTRY.x, this.ground(GANTRY.x, GANTRY.z) + 0.2, GANTRY.z + 5));
    if (pay > 0) {
      g.bus.emit('cash', { amount: pay, reason: 'Stratosphere air samples' });
      g.bus.emit('toast', { big, small: small + ` +${pay} dollars` });
    } else g.bus.emit('toast', { big, small });
  }

  private updateFlight(dt: number) {
    const g = this.game, p = g.player;
    if (p.vehicle || g.dead || p.health <= 0) { this.endFlight(0, 'FLIGHT ABORTED', 'Back on solid ground'); return; }
    this.flightT += dt;
    // Veering wind, same math as Balloons.ts, stronger with altitude.
    this.windAngle = 0.55 + Math.sin(g.time * 0.045) * 0.35;
    const gust = 1 + 0.25 * Math.sin(g.time * 0.13 + 1.7);
    this.windSpeed = 2.4 * gust;
    const altF = 1 + Math.max(0, this.py - this.base) / 400;
    const wx = Math.cos(this.windAngle) * this.windSpeed * altF;
    const wz = Math.sin(this.windAngle) * this.windSpeed * altF;
    this.yaw += g.input.axis('KeyA', 'KeyD') * 1.15 * dt;
    const fullTrim = g.input.down('KeyW') || g.input.down('KeyS');
    const targetVy = g.input.down('KeyW') ? 17 : g.input.down('KeyS') ? -17 : 0;
    this.vy += (targetVy - this.vy) * Math.min(1, 1.4 * dt);
    this.px += Math.sin(this.yaw) * 24 * dt + wx * dt;
    this.pz += Math.cos(this.yaw) * 24 * dt + wz * dt;
    this.py += this.vy * dt;
    const alt = this.py - this.base;
    this.maxAlt = Math.max(this.maxAlt, alt);
    if (alt > MAX_ALT) { this.py = this.base + MAX_ALT; this.vy = Math.min(0, this.vy); }
    if (alt < 15) { this.py = this.base + 15; this.vy = Math.max(0, this.vy); }
    const dx = this.px - CX, dz = this.pz - CZ;
    const r = Math.hypot(dx, dz);
    if (r > 480) { this.px = CX + dx / r * 480; this.pz = CZ + dz / r * 480; }
    // Gate capture, in order.
    if (this.nextGate < GATES.length) {
      const gt = GATES[this.nextGate];
      const d = Math.hypot(this.px - gt.x, this.py - (this.base + gt.alt), this.pz - gt.z);
      if (d < 15) {
        const wasFull = fullTrim;
        this.nextGate++;
        if (wasFull) { this.bonus += 25; g.bus.emit('toast', { big: 'FULL-TRIM GATE!', small: `Canister ${this.nextGate} of 3 - +25 dollars bonus` }); }
        else g.bus.emit('toast', { big: 'CANISTER CAUGHT!', small: `${this.nextGate} of 3` });
        this.refreshGateColour(this.nextGate - 1);
        if (this.nextGate < GATES.length) this.refreshGateColour(this.nextGate);
        g.shake = Math.max(g.shake, 0.008);
        if (this.nextGate >= GATES.length) g.bus.emit('toast', { big: 'ALL SAMPLES!', small: 'Descend below 25 m to land and bank the payout' });
      }
    }
    const curAlt = this.py - this.base;
    if (this.nextGate >= GATES.length && curAlt < 25) {
      const pay = 200 + Math.round(Math.max(0, FLIGHT_TIME - this.flightT) / FLIGHT_TIME * 250) + this.bonus;
      this.endFlight(pay, 'STRATOSPHERE DELIVERED!', `All 3 canisters, peak ${Math.round(this.maxAlt)} m`);
      return;
    }
    if (this.nextGate < GATES.length && curAlt < LAND_ALT && this.maxAlt > 120 && this.flightT > 15) {
      this.endFlight(0, 'DROPPED TOO LOW', `Below 50 m after climbing to ${Math.round(this.maxAlt)} m - no payout`);
      return;
    }
    if (this.flightT >= FLIGHT_TIME) {
      if (this.nextGate >= GATES.length) {
        const pay = 200 + this.bonus;
        this.endFlight(pay, 'TIME UP - SAMPLES BANKED', 'All 3 canisters delivered');
      } else this.endFlight(0, 'TIME UP', `${this.nextGate} of 3 canisters - no payout`);
      return;
    }
    p.teleport(this.tmpV.set(this.px, this.py - 8.8, this.pz));
    p.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const trim = g.input.down('KeyW') ? 'CLIMB' : g.input.down('KeyS') ? 'DESCEND' : 'LEVEL';
      this.setPanel(`STRATOSPHERE  ALT ${Math.round(curAlt)} m / 800  TRIM ${trim}\nGATE ${Math.min(this.nextGate + 1, 3)}/3${this.nextGate >= 3 ? ' - LAND BELOW 25 m' : ''}  BONUS ${this.bonus}  TIME ${Math.max(0, Math.ceil(FLIGHT_TIME - this.flightT))} s\nA/D steer Â· W/S trim`, true);
    }
  }

  private updatePeople(dt: number) {
    const open = this.isOpen(), t = this.game.time;
    for (let i = 0; i < 6; i++) {
      let tx: number, tz: number, yaw: number;
      if (i === 0) { tx = GANTRY.x + 2; tz = GANTRY.z + 3; yaw = Math.atan2(GANTRY.x - tx, GANTRY.z - tz) + Math.sin(t * 0.4) * 0.3; }
      else if (i === 1) { tx = SHED.x; tz = SHED.z - 3.6; yaw = Math.PI + Math.sin(t * 0.5 + 1) * 0.2; }
      else if (open) {
        const k = i - 2;
        tx = CX - 12 + k * 7 + Math.sin(t * 0.16 + i * 1.9) * 3.5;
        tz = CZ + 10 + Math.cos(t * 0.13 + i * 2.4) * 2.5;
        yaw = Math.atan2(Math.cos(t * 0.16 + i * 1.9), -Math.sin(t * 0.13 + i * 2.4));
      } else { tx = SHED.x - 3 + i; tz = SHED.z + 4; yaw = Math.PI; }
      const dx = tx - this.personX[i], dz = tz - this.personZ[i], d = Math.hypot(dx, dz);
      if (d > 0.15) { const s = Math.min(d, 1.4 * dt); this.personX[i] += dx / d * s; this.personZ[i] += dz / d * s; }
      this.euler.set(0, yaw, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.personX[i], this.ground(this.personX[i], this.personZ[i]) + Math.abs(Math.sin(t * 6 + i * 1.7)) * 0.04, this.personZ[i]);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private updateGates() {
    const pulse = this.flying && this.nextGate < GATES.length ? 1 + Math.sin(this.game.time * 4) * 0.08 : 1;
    for (let i = 0; i < GATES.length; i++) {
      const s = i === this.nextGate && this.flying ? pulse : i < this.nextGate ? 0.9 : 1;
      this.euler.set(0, Math.atan2(GATES[(i + 1) % GATES.length].x - GATES[i].x, GATES[(i + 1) % GATES.length].z - GATES[i].z), 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(GATES[i].x, this.base + GATES[i].alt, GATES[i].z);
      this.scl.set(s, s, s); this.mat.compose(this.pos, this.quat, this.scl);
      this.gates.setMatrixAt(i, this.mat);
    }
    this.gates.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const stationDist = Math.hypot(p.x - CX, p.z - CZ);
    const visible = stationDist < 600 || this.flying;
    if (this.root.visible !== visible) this.root.visible = visible;
    if (this.sampleCd > 0) this.sampleCd -= dt;
    this.flood.intensity = g.gfx.night * 110;
    if (!visible) { this.setHint(''); return; }
    // Wind always breathes while near, flight or not.
    this.windAngle = 0.55 + Math.sin(g.time * 0.045) * 0.35;
    this.windSpeed = 2.4 * (1 + 0.25 * Math.sin(g.time * 0.13 + 1.7));
    this.sock.rotation.set(Math.sin(this.windAngle) * 0.25, -this.windAngle, Math.cos(this.windAngle) * 0.25);
    this.updateGates();
    if (stationDist < 600 && !this.flying) {
      this.updatePeople(dt);
      // Parked balloons sway gently on their tethers.
      this.placeBalloon(0, HERO_PARK.x, this.base + 10.5, HERO_PARK.z, Math.sin(g.time * 0.1) * 0.2, Math.sin(g.time * 0.23) * 0.04);
      this.placeBalloon(1, PARK2.x, this.base + 10.5, PARK2.z, -0.4 + Math.sin(g.time * 0.07 + 2) * 0.2, Math.cos(g.time * 0.19) * 0.04);
      this.placeBalloon(2, CX - 9, this.base + 10.5, CZ - 12, 0.5 + Math.sin(g.time * 0.09 + 4) * 0.15, Math.sin(g.time * 0.21 + 1) * 0.04);
      this.balloons.instanceMatrix.needsUpdate = true;
      if (stationDist < 150) g.frameBlips.push({ x: GANTRY.x, z: GANTRY.z, color: '#38a8d8', size: 1.4 });
    }
    if (this.flying) {
      this.updateFlight(dt);
      if (this.flying) {
        this.placeBalloon(0, this.px, this.py, this.pz, this.yaw, THREE.MathUtils.clamp(-g.input.axis('KeyA', 'KeyD') * 0.12, -0.12, 0.12));
        this.placeBalloon(1, PARK2.x, this.base + 10.5, PARK2.z, -0.4, 0);
        this.placeBalloon(2, CX - 9, this.base + 10.5, CZ - 12, 0.5, 0);
        this.balloons.instanceMatrix.needsUpdate = true;
        const gt = GATES[Math.min(this.nextGate, GATES.length - 1)];
        g.frameBlips.push({ x: gt.x, z: gt.z, color: '#38a8d8', size: 1.6 });
      }
      return;
    }
    // Idle ground interactions.
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const dGantry = Math.hypot(p.x - GANTRY.x, p.z - GANTRY.z);
    const dRack = Math.hypot(p.x - RACK.x, p.z - RACK.z);
    if (dGantry < 3.5) {
      this.setHint(this.isOpen() ? 'E - Stratosphere flight (25 dollars, 5 minutes)' : 'STATION CLOSED (08:00-19:00)');
      if (this.isOpen() && g.input.pressed('KeyE')) this.startFlight();
    } else if (dRack < 3.2) {
      this.setHint(this.sampleCd <= 0 ? 'E - Air sample (5 dollars, +10 HP)' : 'SAMPLE RACK - on cooldown');
      if (g.input.pressed('KeyE') && this.sampleCd <= 0) {
        if (g.player.cash >= 5) {
          g.bus.emit('cash', { amount: -5, reason: 'Stratosphere air sample' });
          g.player.health = Math.min(100, g.player.health + 10);
          this.sampleCd = 30;
          g.bus.emit('toast', { big: 'AIR SAMPLE', small: 'Fresh stratosphere air, +10 HP' });
        } else g.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'Air sample costs 5 dollars' });
      }
    } else this.setHint('');
  }
}
