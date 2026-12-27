/**
 * S126 - The Cloud Glider Port. East-outskirts glider port at (1150, -260),
 * ground sampled from city.heightAt: a 120 x 20 m grass strip, hangar,
 * windsock, tow-rope drum and picnic lawn. Press E at the hangar (20 dollars,
 * 08:00-19:00) for a 3-minute tow flight: steer behind the tow plane, release
 * at 80 m, circle 3 thermal markers in order, and land in the target ring for
 * 150-350 dollars. Press E at the briefing board for a 5 dollar briefing
 * (+10 HP, 10 minute thermal bonus). Gliders one InstancedMesh, people one
 * InstancedMesh, kit one merged mesh.
 */
import { mats } from '../render/Mats';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 1150, CZ = -260;
const STRIP_X0 = 1090, STRIP_X1 = 1210, STRIP_Z = CZ;
const HANGAR = { x: 1150, z: -236 };
const DOOR = { x: 1150, z: -230 };
const BRIEF = { x: 1142, z: -230 };
const DRUM = { x: 1096, z: -255 };
const TARGET = { x: 1220, z: -260 };
const RING_R = 12;
const OPEN_FROM = 8, OPEN_TO = 19;
const FLIGHT_TIME = 180, RELEASE_ALT = 80;
const THERMALS = [
  { x: 1080, z: -330 }, { x: 1225, z: -195 }, { x: 1150, z: -380 },
];
const SHIRTS = [0xff7a1a, 0x2456d6, 0x2fa84f, 0xf2b705, 0xff3b6a, 0x26c6d9];
const GLIDER_COLS = [0xff5a2a, 0x2456d6, 0xf2d23f, 0x2fa84f, 0xff3b6a, 0x26c6d9];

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
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10, rx = 0, ry = 0, rz = 0) {
  return part(new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz, hex);
}
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z1 - z1 + (z2 - z1), len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

export class GliderPort implements System {
  private group = new THREE.Group();
  private gliders!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private playerGlider = new THREE.Group();
  private towPlane = new THREE.Group();
  private thermals: THREE.Group[] = [];
  private thermalMats: THREE.MeshBasicMaterial[] = [];
  private ring = new THREE.Mesh(new THREE.TorusGeometry(RING_R, 0.3, 8, 40), mats.std({ color: 0xffe14a, emissive: 0xffaa00, emissiveIntensity: 1, roughness: 0.5 }));
  private sock!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private hint = document.createElement('div');
  private hud = document.createElement('div');
  private base = 0;
  private mode: 'idle' | 'tow' | 'free' = 'idle';
  private modeT = 0; private flightLeft = FLIGHT_TIME;
  private px = 0; private py = 0; private pz = 0;
  private yaw = Math.PI / 2; private speed = 22; private bank = 0;
  private thermalsHit = 0; private thermalBonusUntil = 0; private briefCd = 0;
  private windYaw = -0.6; private windSpeed = 7; private gustT = 15; private gustTarget = 7; private gustLeft = 0;
  private lastHint = ''; private lastHud = ''; private hudT = 0; private wasVisible = false; private announced = false;
  private pPhase = new Float32Array(6);
  private dummy = new THREE.Object3D();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).gliderPort = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    for (let i = 0; i < 6; i++) this.pPhase[i] = i * 1.31;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#fff3c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffe14a;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildGliders(); this.buildPeople(); this.buildPlayerGlider(); this.buildTowPlane(); this.buildThermals();
    this.ring.rotation.x = -Math.PI / 2;
    const ry = this.ground(TARGET.x, TARGET.z);
    this.ring.position.set(TARGET.x, ry + 0.18, TARGET.z);
    this.ring.name = 'glider-target-ring'; this.group.add(this.ring);
    this.flood = new THREE.PointLight(0xffd9a0, 0, 70, 1.6);
    this.flood.position.set(HANGAR.x, this.base + 8, HANGAR.z);
    this.group.add(this.flood);
    this.group.visible = false; this.playerGlider.visible = false; this.towPlane.visible = false;
    for (const t of this.thermals) t.visible = false;
    game.gfx.scene.add(this.group); game.gfx.scene.add(this.playerGlider); game.gfx.scene.add(this.towPlane);
    for (const t of this.thermals) game.gfx.scene.add(t);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, gliders: 6, flying: this.mode !== 'idle',
      mode: this.mode, thermals: this.thermalsHit, altitude: +Math.max(0, this.py - this.base).toFixed(1),
      timeLeft: Math.max(0, Math.round(this.flightLeft)), x: +this.px.toFixed(1), z: +this.pz.toFixed(1),
      bonus: this.game.time < this.thermalBonusUntil };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fall through */ }
    return this.base;
  }
  private open() { const t = this.game.gfx.timeOfDay; return t >= OPEN_FROM && t < OPEN_TO; }
  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setHud(text: string, show: boolean) { if (show && text !== this.lastHud) { this.lastHud = text; this.hud.textContent = text; } this.hud.style.opacity = show ? '1' : '0'; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const cream = 0xf0e6c8, steel = 0x8a8f99, dark = 0x3a3f4a, wood = 0x8a6a42, red = 0xd8442e, green = 0x5a8a3a;
    // grass strip, segmented so it hugs the terrain slope
    for (let x = STRIP_X0; x < STRIP_X1; x += 10) {
      const y0 = this.ground(x + 5, STRIP_Z), y1 = this.ground(x + 15, STRIP_Z);
      parts.push(box(10.2, 0.3, 20, x + 10, (y0 + y1) / 2 + 0.05, STRIP_Z, 0x7aa84a, 0));
      // rotate the segment after merging would move it; instead use a tilted thin slab via rz in a fresh box
      parts.pop();
      const g = new THREE.BoxGeometry(10.2, 0.3, 20);
      g.translate(0, 0, 0);
      const seg = part(g, x + 10, (y0 + y1) / 2 + 0.05, STRIP_Z, 0, 0, Math.atan2(y1 - y0, 10), 0x7aa84a);
      parts.push(seg);
      // centre line dashes
      parts.push(box(3, 0.06, 0.5, x + 10, Math.max(y0, y1) + 0.22, STRIP_Z, 0xffffff));
    }
    // fence posts along both edges
    for (let x = STRIP_X0; x <= STRIP_X1; x += 10) {
      for (const z of [STRIP_Z - 10, STRIP_Z + 10]) {
        const gy = this.ground(x, z);
        parts.push(cyl(0.09, 0.11, 1.1, x, gy + 0.55, z, wood, 6));
      }
    }
    parts.push(beam(STRIP_X0, this.ground(STRIP_X0, STRIP_Z - 10) + 1, STRIP_Z - 10, STRIP_X1, this.ground(STRIP_X1, STRIP_Z - 10) + 1, STRIP_Z - 10, 0.05, wood));
    parts.push(beam(STRIP_X0, this.ground(STRIP_X0, STRIP_Z + 10) + 1, STRIP_Z + 10, STRIP_X1, this.ground(STRIP_X1, STRIP_Z + 10) + 1, STRIP_Z + 10, 0.05, wood));
    // hangar: arched-ish shed with open south face, roof, sign board, door
    const hy = this.ground(HANGAR.x, HANGAR.z);
    parts.push(box(20, 0.3, 12, HANGAR.x, hy + 0.15, HANGAR.z, 0xb8a888));
    parts.push(box(20, 4.5, 0.2, HANGAR.x, hy + 2.25, HANGAR.z - 6, 0xb8b0a0));
    parts.push(box(0.2, 4.5, 12, HANGAR.x - 10, hy + 2.25, HANGAR.z, 0xb8b0a0));
    parts.push(box(0.2, 4.5, 12, HANGAR.x + 10, hy + 2.25, HANGAR.z, 0xb8b0a0));
    parts.push(box(21, 0.3, 13, HANGAR.x, hy + 4.7, HANGAR.z, red, Math.PI));
    parts.push(box(21.4, 0.22, 1.2, HANGAR.x, hy + 4.4, HANGAR.z - 6.2, dark));
    for (const sx of [-8, 0, 8]) parts.push(box(0.25, 4.5, 0.25, HANGAR.x + sx, hy + 2.25, HANGAR.z + 5.8, steel));
    parts.push(box(8, 1.1, 0.15, HANGAR.x, hy + 3.4, HANGAR.z + 6.1, 0xffe9b0));
    parts.push(box(1.6, 2.2, 0.15, DOOR.x, hy + 1.1, DOOR.z, dark));
    parts.push(box(2.4, 1.6, 0.15, BRIEF.x, hy + 0.8, BRIEF.z - 0.4, 0x2e7d9e));
    parts.push(box(2.6, 0.3, 0.3, BRIEF.x, hy + 1.7, BRIEF.z - 0.4, dark));
    parts.push(box(2.2, 1.6, 0.15, BRIEF.x, hy + 0.8, BRIEF.z + 0.6, 0x2e7d9e));
    // windsock pole
    const wy = this.ground(1120, STRIP_Z - 12);
    parts.push(cyl(0.1, 0.13, 7, 1120, wy + 3.5, STRIP_Z - 12, steel, 6));
    parts.push(cyl(0.28, 0.34, 0.3, 1120, wy + 7.1, STRIP_Z - 12, red, 8));
    // tow-rope drum: frame + wound drum + rope to the strip
    const dy = this.ground(DRUM.x, DRUM.z);
    parts.push(box(2.4, 0.4, 2.4, DRUM.x, dy + 0.2, DRUM.z, dark));
    parts.push(cyl(0.9, 0.9, 1.6, DRUM.x, dy + 1.2, DRUM.z, steel, 12, Math.PI / 2));
    parts.push(cyl(0.5, 0.5, 1.8, DRUM.x, dy + 1.2, DRUM.z, red, 10, Math.PI / 2));
    for (const sx of [-1.3, 1.3]) parts.push(box(0.15, 2.6, 0.15, DRUM.x + sx, dy + 1.3, DRUM.z - 0.9, wood));
    // picnic lawn: 4 tables with umbrellas
    for (let i = 0; i < 4; i++) {
      const lx = CX - 27 + i * 18, lz = CZ + 32, ly = this.ground(lx, lz);
      parts.push(box(2.2, 0.12, 1.2, lx, ly + 0.75, lz, wood));
      for (const [ox, oz] of [[-1, -0.5], [1, -0.5], [-1, 0.5], [1, 0.5]] as const) parts.push(box(0.12, 0.75, 0.12, lx + ox, ly + 0.38, lz + oz, dark));
      parts.push(cyl(0.07, 0.09, 2.4, lx, ly + 1.2, lz, steel, 6));
      parts.push(cyl(1.6, 1.9, 0.3, lx, ly + 2.4, lz, [red, 0xf2b705, 0x2fa84f, 0x2456d6][i], 10));
      parts.push(box(1.4, 0.12, 0.9, lx + 2.4, ly + 0.06, lz, green));
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.15 }));
    mesh.name = 'gliderport-kit'; mesh.receiveShadow = true;
    this.group.add(mesh);
    // windsock cloth (separate, rotates with wind)
    const sockGeo = new THREE.ConeGeometry(0.34, 2.4, 8);
    this.sock = new THREE.Mesh(sockGeo, mats.std({ color: 0xff4444, emissive: 0xcc2200, emissiveIntensity: 0.35, roughness: 0.7 }));
    this.sock.position.set(1120, wy + 7.1, STRIP_Z - 12);
    this.sock.name = 'gliderport-windsock';
    this.group.add(this.sock);
    // hangar lamps (instanced, night only)
    const lampGeo = new THREE.SphereGeometry(0.22, 8, 6);
    const lamps = new THREE.InstancedMesh(lampGeo, mats.basic({ color: 0xffd9a0 }), 4);
    lamps.name = 'gliderport-lamps';
    const positions = [[HANGAR.x - 7, hy + 4.2, HANGAR.z + 5], [HANGAR.x + 7, hy + 4.2, HANGAR.z + 5], [1120, wy + 6.4, STRIP_Z - 12], [CX, this.base + 4, CZ + 32]] as const;
    positions.forEach((p, i) => { this.dummy.position.set(p[0], p[1], p[2]); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix(); lamps.setMatrixAt(i, this.dummy.matrix); });
    lamps.visible = false; this.group.add(lamps);
    (this as any)._lamps = lamps;
  }

  private gliderGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    // fuselage along +Z, nose at +Z; white body, coloured wings via instance colour on the whole
    parts.push(part(new THREE.CylinderGeometry(0.32, 0.18, 5.2, 8), 0, 0, 0, Math.PI / 2, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.34, 8, 6), 0, 0.05, 2.7, 0, 0, 0, 0x9fd8ff));
    parts.push(part(new THREE.BoxGeometry(11, 0.12, 1.5), 0, 0.35, 0.6, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(2.6, 0.1, 1.1), 0, 0.25, -2.4, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.1, 1.1, 1.0), 0, 0.6, -2.4, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.6, 0.12), -0.5, -0.5, -1.6, 0, 0, 0, 0x333333));
    parts.push(part(new THREE.BoxGeometry(0.12, 0.6, 0.12), 0.5, -0.5, -1.6, 0, 0, 0, 0x333333));
    return mergeGeometries(parts, false)!;
  }

  private buildGliders() {
    this.gliders = new THREE.InstancedMesh(this.gliderGeometry(), mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }), 6);
    this.gliders.name = 'gliderport-gliders'; this.gliders.frustumCulled = false;
    this.gliders.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    GLIDER_COLS.forEach((c, i) => { this.tmp.setHex(c); this.gliders.setColorAt(i, this.tmp); });
    if (this.gliders.instanceColor) this.gliders.instanceColor.needsUpdate = true;
    this.group.add(this.gliders);
  }

  private buildPeople() {
    const parts: THREE.BufferGeometry[] = [
      box(0.34, 0.75, 0.34, -0.12, 0.38, 0, 0x2b3a55), box(0.34, 0.75, 0.34, 0.12, 0.38, 0, 0x2b3a55),
      box(0.62, 0.7, 0.36, 0, 1.1, 0, 0xffffff), box(0.18, 0.6, 0.18, -0.42, 1.1, 0, 0xcccccc),
      box(0.18, 0.6, 0.18, 0.42, 1.1, 0, 0xcccccc),
      part(new THREE.SphereGeometry(0.19, 8, 6), 0, 1.62, 0, 0, 0, 0, 0xd8b08a),
    ];
    this.people = new THREE.InstancedMesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.8 }), 6);
    this.people.name = 'gliderport-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    SHIRTS.forEach((c, i) => { this.tmp.setHex(c); this.people.setColorAt(i, this.tmp); });
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
  }

  private buildPlayerGlider() {
    const mesh = new THREE.Mesh(this.gliderGeometry(), mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.3 }));
    mesh.name = 'gliderport-player-glider'; mesh.castShadow = true;
    this.playerGlider.add(mesh);
  }

  private buildTowPlane() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.45, 0.3, 6, 8), 0, 0, 0, Math.PI / 2, 0, 0, 0xd8442e));
    parts.push(part(new THREE.BoxGeometry(9, 0.18, 1.4), 0, 0.2, 0.5, 0, 0, 0, 0xd8442e));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.15, 1.1), 0, 0.15, -2.6, 0, 0, 0, 0xd8442e));
    parts.push(part(new THREE.BoxGeometry(0.15, 1.2, 1.1), 0, 0.6, -2.6, 0, 0, 0, 0xd8442e));
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    mesh.name = 'gliderport-tow-plane';
    this.towPlane.add(mesh);
  }

  private buildThermals() {
    for (let i = 0; i < THERMALS.length; i++) {
      const g = new THREE.Group();
      const gy = this.ground(THERMALS[i].x, THERMALS[i].z);
      const mat = mats.basic({ color: 0xffd23f, transparent: true, opacity: 0.9 });
      const ring = new THREE.Mesh(new THREE.TorusGeometry(18, 0.35, 8, 40), mat);
      ring.rotation.x = -Math.PI / 2; ring.position.y = 45;
      const beamMat = mats.basic({ color: 0xffe9a0, transparent: true, opacity: 0.22, depthWrite: false });
      const beamMesh = new THREE.Mesh(new THREE.CylinderGeometry(18, 18, 80, 20, 1, true), beamMat);
      beamMesh.position.y = 45;
      g.add(ring, beamMesh);
      g.position.set(THERMALS[i].x, gy, THERMALS[i].z);
      g.name = `gliderport-thermal-${i}`;
      this.thermals.push(g); this.thermalMats.push(mat);
      this.game.gfx.scene.add(g);
    }
  }

  private startFlight() {
    const g = this.game, p = g.player;
    if (p.cash < 20) { g.bus.emit('toast', { big: 'NEED 20 DOLLARS', small: 'The tow flight costs 20 dollars' }); return; }
    g.bus.emit('cash', { amount: -20, reason: 'Glider tow flight' });
    this.mode = 'tow'; this.modeT = 0; this.flightLeft = FLIGHT_TIME;
    this.thermalsHit = 0; this.px = DRUM.x + 8; this.pz = STRIP_Z; this.py = this.ground(this.px, this.pz) + 1.2;
    this.yaw = Math.PI / 2; this.speed = 22; this.bank = 0;
    p.frozen = true; p.velocity.set(0, 0, 0);
    this.playerGlider.visible = true; this.towPlane.visible = true;
    for (const t of this.thermals) t.visible = true;
    g.bus.emit('toast', { big: 'TOW FLIGHT!', small: 'W/S speed, A/D steer - press E at 80 m to release' });
  }

  private endFlight(pay: number, big: string, small: string, hurt = 0) {
    const g = this.game, p = g.player;
    this.mode = 'idle'; this.modeT = 0; this.flightLeft = FLIGHT_TIME;
    this.playerGlider.visible = false; this.towPlane.visible = false;
    for (const t of this.thermals) t.visible = false;
    p.frozen = false; p.velocity.set(0, 0, 0);
    const gy = this.ground(this.px, this.pz);
    p.teleport(new THREE.Vector3(this.px, gy + 0.1, this.pz)); p.facing = this.yaw;
    if (hurt > 0) p.health = Math.max(1, p.health - hurt);
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Glider flight' });
    this.setHud('', false);
    g.bus.emit('toast', { big, small: small + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateFlight(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endFlight(0, 'FLIGHT ABORTED', 'Back on solid ground'); return; }
    this.modeT += dt; this.flightLeft -= dt;
    if (this.flightLeft <= 0) { this.endFlight(0, 'OUT OF TIME', 'The 3-minute flight window ended'); return; }
    const turn = inp.axis('KeyA', 'KeyD');
    this.yaw += turn * (this.mode === 'tow' ? 0.55 : 0.85) * dt;
    const wantSpeed = inp.down('KeyW') ? 28 : inp.down('KeyS') ? 15 : this.speed;
    this.speed += (wantSpeed - this.speed) * Math.min(1, 1.4 * dt);
    this.bank += ((turn * -0.5) - this.bank) * Math.min(1, 6 * dt);
    // keep the flight inside a generous box around the port
    const dx = this.px - CX, dz = this.pz - CZ;
    if (Math.hypot(dx, dz) > 420) this.yaw += Math.atan2(-dx, -dz) * 0.02;
    this.px += Math.sin(this.yaw) * this.speed * dt;
    this.pz += Math.cos(this.yaw) * this.speed * dt;
    const gy = this.ground(this.px, this.pz);
    if (this.mode === 'tow') {
      this.py += Math.min(4.2, Math.max(-1.5, (this.base + RELEASE_ALT - this.py) * 0.12)) * dt;
      if (this.py >= this.base + RELEASE_ALT - 1) {
        this.py = this.base + RELEASE_ALT;
        this.mode = 'free';
        g.bus.emit('toast', { big: 'RELEASED!', small: 'Circle the glowing thermals in order, then land in the ring' });
      } else if (inp.pressed('KeyE') && this.py >= this.base + RELEASE_ALT * 0.6) {
        this.mode = 'free';
        g.bus.emit('toast', { big: 'RELEASED!', small: 'Circle the glowing thermals in order' });
      } else if (inp.pressed('KeyE')) {
        g.bus.emit('toast', { big: 'TOO LOW TO RELEASE', small: 'Climb to at least 48 m first' });
      }
      // tow plane ahead, rope line implied by the gap
      const ax = this.px + Math.sin(this.yaw) * 26, az = this.pz + Math.cos(this.yaw) * 26;
      this.towPlane.position.set(ax, this.py + 2, az);
      this.towPlane.rotation.set(0, this.yaw, 0);
    } else {
      this.towPlane.visible = false;
      const target = THERMALS[this.thermalsHit];
      let lift = -2.4;
      if (target) {
        const d = Math.hypot(this.px - target.x, this.pz - target.z);
        if (d < 30 && this.py > gy + 15 && this.py < gy + 95) lift = 3.6;
        if (d < 18 && this.py > gy + 15) {
          this.thermalsHit++;
          g.bus.emit('toast', { big: `THERMAL ${this.thermalsHit}/3!`, small: this.thermalsHit < 3 ? 'Next thermal marked bright' : 'All thermals - land in the ring!' });
          g.shake = Math.max(g.shake, 0.01);
        }
      }
      this.py += lift * dt;
      if (this.py <= gy + 0.6) {
        const d = Math.hypot(this.px - TARGET.x, this.pz - TARGET.z);
        if (d <= RING_R) {
          if (this.thermalsHit >= 3) {
            let pay = 150 + Math.round(this.flightLeft / FLIGHT_TIME * 80) + 120;
            if (g.time < this.thermalBonusUntil) pay = Math.round(pay * 1.1);
            this.endFlight(Math.min(350, pay), 'GLIDER LANDING!', `Ring landing, ${this.thermalsHit}/3 thermals`);
          } else if (d <= RING_R) this.endFlight(60, 'RING LANDING', `Only ${this.thermalsHit}/3 thermals - short pay`);
          else this.endFlight(0, 'OUTSIDE THE RING', 'Landing outside the ring costs the rental');
        } else this.endFlight(0, 'OUTSIDE THE RING', `${Math.round(d)} m from the ring centre`);
        return;
      }
    }
    p.teleport(new THREE.Vector3(this.px, this.py, this.pz)); p.facing = this.yaw;
    this.playerGlider.position.set(this.px, this.py, this.pz);
    this.playerGlider.rotation.set(0, this.yaw, this.bank);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const alt = Math.round(this.py - this.base);
      this.setHud(this.mode === 'tow'
        ? `TOW  ALT ${alt} m / ${RELEASE_ALT} m  ·  ${Math.ceil(this.flightLeft)} s\nA/D steer · W/S speed · E release at 80 m`
        : `GLIDER  ALT ${alt} m  ·  THERMALS ${this.thermalsHit}/3  ·  ${Math.ceil(this.flightLeft)} s\nA/D steer · W/S speed · land in the ring`, true);
    }
  }

  private updateAmbient(t: number, near: boolean) {
    const hour = this.game.gfx.timeOfDay;
    const parked: [number, number, number][] = [
      [1112, STRIP_Z - 3, Math.PI / 2], [1132, STRIP_Z + 3, Math.PI / 2], [1160, STRIP_Z - 3, Math.PI / 2], [1182, STRIP_Z + 3, Math.PI / 2],
    ];
    for (let i = 0; i < 4; i++) {
      this.dummy.position.set(parked[i][0], this.ground(parked[i][0], parked[i][1]) + 0.4, parked[i][1]);
      this.dummy.rotation.set(0, parked[i][2], 0); this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.gliders.setMatrixAt(i, this.dummy.matrix);
    }
    for (let k = 0; k < 2; k++) {
      const th = THERMALS[k];
      const a = t * 0.22 + k * 2.4;
      const x = th.x + Math.sin(a) * 28, z = th.z + Math.cos(a) * 28;
      this.dummy.position.set(x, this.ground(th.x, th.z) + 42 + k * 8 + Math.sin(t * 0.5 + k) * 2, z);
      this.dummy.rotation.set(0, Math.atan2(Math.cos(a), -Math.sin(a)), 0.18); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.gliders.setMatrixAt(4 + k, this.dummy.matrix);
    }
    this.gliders.instanceMatrix.needsUpdate = true;
    // people: briefing (08:00) -> strip / picnic midday -> hangar at dusk
    for (let i = 0; i < 6; i++) {
      let x: number, z: number;
      if (hour < 9) { x = HANGAR.x - 5 + i * 2; z = HANGAR.z + 8; }
      else if (hour < 17) { x = (i < 4 ? CX - 20 + i * 12 : CX - 24 + (i - 4) * 26); z = i < 4 ? STRIP_Z - 6 : CZ + 32; }
      else { x = HANGAR.x - 6 + i * 2.4; z = HANGAR.z + 9; }
      x += Math.sin(t * 0.35 + this.pPhase[i]) * 0.4;
      this.dummy.position.set(x, this.ground(x, z) + Math.abs(Math.sin(t * 5 + this.pPhase[i])) * 0.04, z);
      this.dummy.rotation.set(0, Math.sin(t * 0.4 + this.pPhase[i]) * 0.5, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
    void near;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const cam = g.gfx.camera.position;
    const playerDist = Math.hypot(p.x - CX, p.z - CZ);
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    const visible = Math.min(playerDist, camDist) < 900;
    if (visible !== this.wasVisible) { this.wasVisible = visible; this.group.visible = visible; if (!visible) this.setHint(''); }
    if (visible && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE CLOUD GLIDER PORT', small: 'Tow flights 20 dollars, 08:00-19:00 - hangar on the north side of the strip' }); }
    // gusts
    if (this.gustLeft > 0) { this.gustLeft -= dt; this.windSpeed += (this.gustTarget - this.windSpeed) * Math.min(1, dt * 1.2); }
    else {
      this.gustT -= dt;
      if (this.gustT <= 0) { this.gustT = 20 + Math.random() * 20; this.gustTarget = 10 + Math.random() * 10; this.gustLeft = 5 + Math.random() * 4; }
      this.windSpeed += (7 - this.windSpeed) * Math.min(1, dt * 0.4);
    }
    this.windYaw = -0.6 + Math.sin(g.time * 0.05) * 0.25;
    if (visible && camDist < 1000) {
      this.sock.rotation.set(Math.sin(this.windYaw) * 0.2, -this.windYaw, 0);
      const lamps = (this as any)._lamps as THREE.InstancedMesh | undefined;
      if (lamps) lamps.visible = g.gfx.night > 0.3;
    }
    this.flood.intensity = g.gfx.night * 110;
    if (this.mode !== 'idle') { this.updateFlight(dt); return; }
    if (playerDist > 600) { this.setHint(''); if (visible) this.updateAmbient(g.time, false); return; }
    this.updateAmbient(g.time, playerDist < 600);
    if (playerDist < 250) g.frameBlips.push({ x: DOOR.x, z: DOOR.z, color: '#ffe14a', size: 1.4 });
    if (this.briefCd > 0) this.briefCd -= dt;
    const onFoot = !g.player.vehicle && !g.dead;
    const dDoor = Math.hypot(p.x - DOOR.x, p.z - DOOR.z);
    const dBrief = Math.hypot(p.x - BRIEF.x, p.z - BRIEF.z);
    const open = this.open();
    if (onFoot && dDoor < 3.6) {
      this.setHint(open ? 'E - Tow flight (20 dollars, 3 minutes)' : 'GLIDER PORT CLOSED (08:00-19:00)');
      if (g.input.pressed('KeyE') && open) this.startFlight();
    } else if (onFoot && dBrief < 3.2) {
      this.setHint(this.briefCd <= 0 ? 'E - Briefing (5 dollars, +10 HP, thermal bonus)' : 'BRIEFING - on cooldown');
      if (g.input.pressed('KeyE') && this.briefCd <= 0) {
        if (g.player.cash >= 5) {
          g.bus.emit('cash', { amount: -5, reason: 'Glider briefing' });
          g.player.health = Math.min(100, g.player.health + 10);
          this.thermalBonusUntil = g.time + 600; this.briefCd = 30;
          g.bus.emit('toast', { big: 'BRIEFED!', small: `Thermals lift +10 percent pay for 10 minutes, +10 HP` });
        } else g.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'The briefing costs 5 dollars' });
      }
    } else this.setHint('');
    // thermal pulse while flying is handled by visibility; idle: rings hidden
    if (this.thermalsHit > 0) this.thermalsHit = 0;
  }
}
