/**
 * S134 - The Sunset Regatta. Rental hut at (82, 369), south door (82, 377).
 * Press E for a 15 dollar shell (08:00-19:00) and row the bay course from the
 * start pontoon (30, 650): W/S stroke speed, A/D steer, hold E for a power
 * stroke. Open water west of Sunset Pier: (60,740) -> (-60,720) -> (-50,645) -> finish (60,740).
 * Three rival shells race the same course. Finish under 5 minutes for pay;
 * 1st pays double, last pays 75. Steep heel held 3 s capsizes.
 * One merged kit, one instanced shell fleet, one instanced buoy set.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';

const HX = 82, HZ = 369;
const DOOR = { x: 82, z: 377 };
const SHELF = { x: 86.5, z: 370 };
const START = { x: 30, z: 650 }; // checked by tools/qa/boat-routes.mjs, shells lie either side of the pontoon
const CHECKS = [
  { x: 60, z: 740 },
  { x: -60, z: 720 },
  { x: -50, z: 645 },
  { x: 60, z: 740 }, // finish line
];
const COURSE = { x: 5, z: 695 };
const SHELL_COLS = [0xe8452c, 0x2f7de1, 0xf2b705, 0x2fa84f, 0xff5ad9, 0x8a4fd6, 0x26c6d9, 0xff8a3d, 0xd8d8e0, 0x3a3f4a];
const RIVAL_SPEED = [6.4, 5.6, 7.1];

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
function beam(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, r: number, hex: number) {
  const dx = x2 - x1, dy = y2 - y1, dz = z2 - z1, len = Math.hypot(dx, dy, dz);
  const g = new THREE.CylinderGeometry(r, r, len, 6);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / len, dy / len, dz / len));
  g.applyQuaternion(q); g.translate((x1 + x2) / 2, (y1 + y2) / 2, (z1 + z2) / 2);
  return tint(flat(g), hex);
}

interface Rival { x: number; z: number; yaw: number; speed: number; next: number; finished: boolean; finishT: number; }

export class Regatta implements System {
  private group = new THREE.Group();
  private shells!: THREE.InstancedMesh;
  private buoys!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private hutY = 0; private waterY = -0.6;
  private racing = false; private raceT = 0; private rentLeft = 0;
  private px = START.x; private pz = START.z; private yaw = 0; private speed = 0; private heel = 0; private heelT = 0;
  private nextCheck = 0; private finished = 0;
  private rivals: Rival[] = [];
  private wasVisible = false; private lastHint = ''; private lastHud = ''; private hudT = 0; private idleT = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).regatta = this;
    try { this.hutY = game.city.heightAt(HX, HZ); if (!Number.isFinite(this.hutY)) this.hutY = 0; } catch { this.hutY = 0; }
    try { const w = game.city.waterLevel(COURSE.x, COURSE.z); if (w !== null && Number.isFinite(w)) this.waterY = w; } catch { /* sea fallback */ }
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #2f9df2;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    for (let i = 0; i < 3; i++) this.rivals.push({ x: START.x + 6 + i * 3.2, z: START.z + 2, yaw: 0, speed: RIVAL_SPEED[i], next: 0, finished: false, finishT: 0 });
    this.buildKit();
    this.buildShells();
    this.buildBuoys();
    this.buildPeople();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.racing, visible: this.group.visible, racing: this.racing,
      shells: 10, buoys: CHECKS.length, nextCheck: this.nextCheck,
      elapsed: +this.raceT.toFixed(1), rentLeft: Math.max(0, Math.round(this.rentLeft)),
      rivalsFinished: this.finished, x: +this.px.toFixed(1), z: +this.pz.toFixed(1),
    };
  }

  private open() { const t = this.game.gfx.timeOfDay; return t >= 8 && t < 19; }
  private waterAt(x: number, z: number): number {
    try { const w = this.game.city.waterLevel(x, z); if (w !== null && Number.isFinite(w)) return w; } catch { /* fallback */ }
    return this.waterY;
  }
  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.hutY;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const wood = 0x9a7442, dark = 0x4a3826, teal = 0x1f7a8c, cream = 0xf2e6c8, red = 0xe8452c, gold = 0xf2b705;
    // Rental hut: 12 x 8 m, south door facing +z, roof, counter, trophy shelf.
    const y = this.hutY;
    parts.push(part(new THREE.BoxGeometry(12, 0.3, 8), HX, y + 0.15, HZ, 0, 0, 0, 0xb8a888));
    parts.push(part(new THREE.BoxGeometry(12, 2.6, 0.2), HX, y + 1.3, HZ - 4, 0, 0, 0, teal));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 8), HX - 6, y + 1.3, HZ, 0, 0, 0, teal));
    parts.push(part(new THREE.BoxGeometry(0.2, 2.6, 8), HX + 6, y + 1.3, HZ, 0, 0, 0, teal));
    parts.push(part(new THREE.BoxGeometry(12, 2.6, 0.2), HX, y + 1.3, HZ + 4, 0, 0, 0, teal));
    parts.push(part(new THREE.BoxGeometry(12.6, 0.25, 8.6), HX, y + 2.75, HZ, 0, 0, 0, red));
    parts.push(part(new THREE.BoxGeometry(11.4, 0.12, 7.4), HX, y + 2.95, HZ, 0, 0, 0, gold));
    parts.push(part(new THREE.BoxGeometry(2.4, 2.1, 0.15), DOOR.x, y + 1.05, HZ + 4.1, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(4.6, 0.9, 0.5), HX - 3, y + 1.05, HZ + 2.4, 0, 0, 0, wood));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.55, 0.2), HX - 3, y + 2.2, HZ + 3.9, 0, 0, 0, 0x1a2a3a));
    // Trophy shelf on the east wall + cups.
    parts.push(part(new THREE.BoxGeometry(0.3, 1.2, 3.2), SHELF.x + 1.4, y + 1.1, SHELF.z, 0, 0, 0, dark));
    parts.push(part(new THREE.BoxGeometry(0.25, 0.08, 2.8), SHELF.x + 1.35, y + 1.5, SHELF.z, 0, 0, 0, wood));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.CylinderGeometry(0.14, 0.1, 0.5, 8), SHELF.x + 1.35, y + 1.8, SHELF.z - 1 + i * 0.66, 0, 0, 0, gold));
    // Launch ramp down the south face + jetty posts.
    parts.push(part(new THREE.BoxGeometry(3, 0.25, 5), HX, y + 0.12, HZ + 6.5, -0.12, 0, 0, wood));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 1.2, 6), HX - 1.2 + i * 0.8, y + 0.4, HZ + 5.2 + i * 1.1, 0, 0, 0, dark));
    // Start pontoon at START on the water.
    const wy = this.waterY;
    for (let i = 0; i <= 4; i++) {
      parts.push(part(new THREE.BoxGeometry(8, 0.2, 2.2), START.x, wy + 0.55, START.z - 4 + i * 2.2, 0, 0, 0, wood));
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 1.6, 6), START.x - 3.6, wy + 0.3, START.z - 4 + i * 2.2, 0, 0, 0, dark));
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 1.6, 6), START.x + 3.6, wy + 0.3, START.z - 4 + i * 2.2, 0, 0, 0, dark));
    }
    parts.push(part(new THREE.BoxGeometry(8.6, 0.5, 0.25), START.x, wy + 1.35, START.z - 4.4, 0, 0, 0, teal));
    parts.push(part(new THREE.BoxGeometry(5, 0.7, 0.2), START.x, wy + 1.0, START.z - 4.55, 0, 0, 0, gold));
    // Finish gantry over the finish line.
    const F = CHECKS[3];
    parts.push(beam(F.x - 6, wy, F.z, F.x - 6, wy + 6, F.z, 0.16, teal));
    parts.push(beam(F.x + 6, wy, F.z, F.x + 6, wy + 6, F.z, 0.16, teal));
    parts.push(part(new THREE.BoxGeometry(13, 0.5, 0.3), F.x, wy + 6.1, F.z, 0, 0, 0, red));
    parts.push(part(new THREE.BoxGeometry(9, 0.8, 0.15), F.x, wy + 5.4, F.z, 0, 0, 0, gold));
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.2, side: THREE.DoubleSide }));
    kit.name = 'regatta-kit';
    this.group.add(kit);
  }

  private shellGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(1.0, 0.45, 6.4), 0, 0, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.12, 5.6), 0, 0.28, 0, 0, 0, 0, 0xdddddd));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.3, 0.5), 0, 0.35, -0.6, 0, 0, 0, 0x333333));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), -1.1, 0.15, 0.8, 0, 0, 1.15, 0x8a6a42));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), 1.1, 0.15, 0.8, 0, 0, -1.15, 0x8a6a42));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), -1.1, 0.15, -0.8, 0, 0, -1.15, 0x8a6a42));
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), 1.1, 0.15, -0.8, 0, 0, 1.15, 0x8a6a42));
    return mergeGeometries(parts, false)!;
  }

  private buildShells() {
    this.shells = new THREE.InstancedMesh(this.shellGeometry(), mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.15 }), 10);
    this.shells.name = 'regatta-shells';
    this.shells.frustumCulled = false;
    this.shells.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 10; i++) { this.tmp.setHex(SHELL_COLS[i]); this.shells.setColorAt(i, this.tmp); }
    if (this.shells.instanceColor) this.shells.instanceColor.needsUpdate = true;
    this.group.add(this.shells);
  }

  private buildBuoys() {
    this.buoys = new THREE.InstancedMesh(new THREE.ConeGeometry(1.3, 2.0, 10), mats.std({ color: 0xff6a00, emissive: 0xff4400, emissiveIntensity: 1.2, roughness: 0.5 }), CHECKS.length);
    this.buoys.name = 'regatta-buoys';
    this.buoys.frustumCulled = false;
    this.buoys.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.group.add(this.buoys);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.44, 0.62, 0.27), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.1, 0.5, 0.1), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 3);
    this.people.name = 'regatta-people';
    this.people.frustumCulled = false;
    const cols = [0x2f7de1, 0xe8452c, 0x2fa84f];
    for (let i = 0; i < 3; i++) { this.tmp.setHex(cols[i]); this.people.setColorAt(i, this.tmp); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
  }

  private placeShell(idx: number, x: number, y: number, z: number, yaw: number, roll: number) {
    this.euler.set(0, yaw, roll); this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z); this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.shells.setMatrixAt(idx, this.mat);
  }

  private updateShells(t: number, near: boolean) {
    // 6 parked shells on hut racks (north wall, upright, noses to the door).
    for (let i = 0; i < 6; i++) this.placeShell(i, HX - 4.5 + i * 1.8, this.hutY + 0.9, HZ - 2.6, Math.PI, 0);
    // Player shell (index 6) only when racing; rivals (7..9) always row the course when near.
    if (this.racing) this.placeShell(6, this.px, this.waterAt(this.px, this.pz) + 0.25 + Math.sin(t * 2.2) * 0.06, this.pz, this.yaw, this.heel);
    else this.placeShell(6, START.x - 6, this.waterY + 0.25, START.z + 2, 0, 0);
    if (near || this.racing) for (let i = 0; i < 3; i++) this.placeShell(7 + i, this.rivals[i].x, this.waterAt(this.rivals[i].x, this.rivals[i].z) + 0.25 + Math.sin(t * 2 + i * 2) * 0.06, this.rivals[i].z, this.rivals[i].yaw, Math.sin(t * 0.9 + i) * 0.06);
    this.shells.instanceMatrix.needsUpdate = true;
    this.buoys.visible = this.racing; // course marks: during a race only
    if (this.racing) for (let i = 0; i < CHECKS.length; i++) {
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(CHECKS[i].x, this.waterY + 0.7 + Math.sin(t * 1.4 + i * 1.7) * 0.12, CHECKS[i].z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.buoys.setMatrixAt(i, this.mat);
    }
    this.buoys.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < 3; i++) {
      const x = DOOR.x - 2.4 + i * 2.4, z = DOOR.z + 1.4 + Math.sin(t * 0.6 + i * 2) * 0.15;
      this.euler.set(0, Math.PI, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(x, this.hutY + Math.abs(Math.sin(t * 1.7 + i * 1.3)) * 0.04, z); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private moveRival(r: Rival, dt: number, t: number) {
    const target = CHECKS[r.next % CHECKS.length];
    const dx = target.x - r.x, dz = target.z - r.z, d = Math.hypot(dx, dz);
    if (d < 7) {
      if (r.next < CHECKS.length - 1) { r.next++; return; }
      if (!r.finished && this.racing) { r.finished = true; r.finishT = this.raceT; this.finished++; }
      r.next = 0; r.finished = false; // loop the course again
      return;
    }
    const want = Math.atan2(dx, dz);
    let diff = want - r.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    r.yaw += diff * Math.min(1, 0.7 * dt);
    const sp = r.speed * (0.85 + Math.sin(t * 0.5 + r.x) * 0.15);
    r.x += Math.sin(r.yaw) * sp * dt;
    r.z += Math.cos(r.yaw) * sp * dt;
  }

  private rentShell() {
    const g = this.game, p = g.player;
    if (!this.open()) { g.bus.emit('toast', { big: 'REGATTA CLOSED', small: 'The hut opens 08:00-19:00' }); return; }
    if (p.cash < 15) { g.bus.emit('toast', { big: 'NEED 15 DOLLARS', small: 'A shell rental costs 15 dollars' }); return; }
    g.bus.emit('cash', { amount: -15, reason: 'Shell rental' });
    this.racing = true; this.raceT = 0; this.rentLeft = 600; this.nextCheck = 0; this.finished = 0;
    this.px = START.x - 6; this.pz = START.z + 2; this.yaw = 0; this.speed = 0; this.heel = 0; this.heelT = 0;
    for (let i = 0; i < 3; i++) this.rivals[i] = { x: START.x + 6 + i * 3.2, z: START.z + 2, yaw: 0, speed: RIVAL_SPEED[i], next: 0, finished: false, finishT: 0 };
    p.frozen = true; p.velocity.set(0, 0, 0);
    g.bus.emit('toast', { big: 'SHELL AWAY!', small: 'W/S stroke, A/D steer, hold E for a power stroke. 3 buoys, then home.' });
  }

  private endRace(pay: number, big: string, small: string, hurt = 0, toHut = true) {
    const g = this.game, p = g.player;
    this.racing = false;
    this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (toHut) p.teleport(new THREE.Vector3(DOOR.x, this.ground(DOOR.x, DOOR.z) + 0.1, DOOR.z + 1));
    else p.teleport(new THREE.Vector3(this.px, this.ground(this.px, this.pz) + 0.1, this.pz));
    if (hurt > 0) p.health = Math.max(1, p.health - hurt);
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Regatta' });
    g.bus.emit('toast', { big, small: small + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateRace(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || g.dead || p.health <= 0) { this.endRace(0, 'RACE ABORTED', 'Back on solid ground', 0, true); return; }
    this.raceT += dt; this.rentLeft -= dt;
    if (this.rentLeft <= 0) { this.endRace(0, 'RENTAL OVER', 'The shell was reclaimed at the pontoon', 0, true); return; }
    const want = (inp.down('KeyW') ? 9 : 3) + (inp.down('KeyE') ? 3.5 : 0);
    this.speed += (want - this.speed) * Math.min(1, 0.8 * dt);
    this.yaw += inp.axis('KeyA', 'KeyD') * 0.55 * dt * (0.6 + this.speed / 12);
    const targetHeel = -inp.axis('KeyA', 'KeyD') * 0.3 - (inp.down('KeyE') ? 0.2 : 0);
    this.heel += (targetHeel - this.heel) * Math.min(1, 3 * dt);
    this.px += Math.sin(this.yaw) * this.speed * dt;
    this.pz += Math.cos(this.yaw) * this.speed * dt;
    // Keep rowers on open water, not back through the pier.
    if (this.pz < 590) this.pz = 590;
    if (Math.abs(this.heel) > 0.38) { this.heelT += dt; if (this.heelT > 3) { g.shake += 0.08; this.endRace(0, 'CAPSIZED!', 'Too much heel - the shell is swamped', 10, false); return; } }
    else this.heelT = Math.max(0, this.heelT - dt * 2);
    const cp = CHECKS[this.nextCheck];
    if (Math.hypot(this.px - cp.x, this.pz - cp.z) < 9) {
      if (this.nextCheck < CHECKS.length - 1) {
        this.nextCheck++;
        g.bus.emit('toast', { big: `BUOY ${this.nextCheck} OF 3!`, small: this.nextCheck < 3 ? 'Next buoy ahead' : 'Finish line - head home!' });
      } else {
        if (this.raceT < 300) {
          let pay = Math.round(200 + Math.max(0, 300 - this.raceT) * 0.66);
          if (this.finished === 0) pay *= 2; // 1st pays double
          else if (this.finished >= 3) pay = 75; // last pays 75
          this.endRace(pay, 'REGATTA FINISHED!', `${this.raceT.toFixed(0)} s - ${this.finished === 0 ? '1st place!' : `${this.finished + 1} of 4`}`);
        } else this.endRace(0, 'TOO SLOW', 'Over 5 minutes - no prize money');
        return;
      }
    }
    for (const r of this.rivals) this.moveRival(r, dt, g.time);
    p.teleport(new THREE.Vector3(this.px, this.waterAt(this.px, this.pz) + 0.5, this.pz));
    p.facing = this.yaw;
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const label = this.nextCheck < 3 ? `BUOY ${this.nextCheck + 1}/3` : 'FINISH!';
      this.lastHud = `REGATTA  ${this.raceT.toFixed(0)} s  ·  ${label}  ·  ${Math.max(0, Math.ceil(this.rentLeft))} s left\nW/S stroke · A/D steer · hold E power stroke`;
      this.hud.textContent = this.lastHud; this.hud.style.opacity = '1';
    }
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.min(Math.hypot(p.x - HX, p.z - HZ), Math.hypot(p.x - COURSE.x, p.z - COURSE.z)) <= 700;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (!near && !this.racing) return;
    if (this.racing) { this.updateRace(dt); this.updateShells(g.time, true); return; }
    this.hud.style.opacity = '0';
    if (!near || g.player.vehicle || g.dead) { this.setHint(''); return; }
    this.idleT -= dt;
    if (this.idleT <= 0) {
      this.idleT = 0.25;
      for (const r of this.rivals) this.moveRival(r, 0.25, g.time);
    }
    this.updateShells(g.time, near);
    if (g.frameBlips.length < 200) g.frameBlips.push({ x: DOOR.x, z: DOOR.z, color: '#2f9df2', size: 1.4 });
    const dDoor = Math.hypot(p.x - DOOR.x, p.z - DOOR.z);
    const dShelf = Math.hypot(p.x - SHELF.x, p.z - SHELF.z);
    if (dDoor < 3.5) {
      this.setHint(this.open() ? 'E - Rent a shell (15 dollars, 10 minutes)' : 'REGATTA CLOSED (08:00-19:00)');
      if (dDoor < 3.5 && g.input.pressed('KeyE') && this.open()) this.rentShell();
    } else if (dShelf < 3.5) {
      this.setHint('E - Trophy-shelf drink (5 dollars, +10 HP)');
      if (g.input.pressed('KeyE')) {
        if (g.player.cash >= 5) {
          g.bus.emit('cash', { amount: -5, reason: 'Trophy-shelf drink' });
          g.player.health = Math.min(100, g.player.health + 10);
          g.bus.emit('toast', { big: 'SWEET AND SALTY', small: 'A trophy-shelf drink, +10 HP' });
        } else g.bus.emit('toast', { big: 'NEED 5 DOLLARS', small: 'The drink costs 5 dollars' });
      }
    } else this.setHint('');
  }
}
