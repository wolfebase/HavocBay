/**
 * S392 - Rollerblades: the beachfront slalom. Eight signed rental racks along
 * the Sunset Shore sidewalk (z = 380.5, 11.5 m off the z=369 street) and a 12-gate slalom course on the
 * promenade from x = -82 to x = 246. Press E at a rack for a 5 dollar,
 * 10 real-minute rental: W glides, A/D leans and turns, hold E to push.
 * Thread all 12 gates in order within 4 minutes for 100-250 dollars; leaning
 * too hard at speed, leaving the course or running out the clock loses the
 * rental. Six instanced skaters loop the promenade and an attendant stands
 * at every rack. One merged kit mesh + one gate InstancedMesh + one skater
 * InstancedMesh + one pair of player skates.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { inst, type InstHandle } from '../render/SharedInst';

const FEATURED_RACK = 11.5; // the one rack + 2.5 m ring a visitor sees at rest
import { bladeGeometry, gear, NOWHERE } from '../render/FolkGear';

// Racks on the pavement: 11.5 m east of each avenue (old values were the
// road centre lines themselves) and z 380.5, 11.5 m off the z=369 street.
const RACK_X = [-152.5, -70.5, 11.5, 93.5, 175.5, 257.5, 339.5, 369];
const RACK_Z = 380.5;
const COURSE_Z = 388;
const RENT = 5;
const RENTAL = 600;
const COURSE_LIMIT = 240;
const OPEN_H = 8, CLOSE_H = 20;
const SHIRTS = [0xe23b2e, 0x2456d6, 0x2fa84f, 0xf2b705, 0x9b30ff, 0xff7a1a];

interface GateDef { x: number; z: number; name: string }
const GATES: GateDef[] = [];
for (let i = 0; i < 12; i++) {
  let gx = -72 + i * 29.45; // was (164,384) etc.: nudge any gate <11.5 m from an avenue onto its pavement
  const lane = Math.round(gx / 82) * 82;
  if (Math.abs(gx - lane) < 11.5) gx = lane + 11.5;
  GATES.push({ x: gx, z: i % 2 ? 392 : 384, name: `GATE ${i + 1}` });
}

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

export class Rollerblades implements System {
  private group = new THREE.Group();
  private featured!: THREE.Mesh;
  private liveKit!: THREE.Mesh;
  private restRing!: InstHandle;
  private gates!: THREE.InstancedMesh;
  private skaters!: THREE.InstancedMesh;
  private folk!: Crowd; private blades!: THREE.InstancedMesh; private skYaw = new Float32Array(6).fill(9); // real people, see docs/COOKBOOK.md R25
  private skates!: THREE.Mesh;
  private gateMat!: THREE.MeshStandardMaterial;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private skating = false;
  private rx = 0; private rz = 0; private yaw = Math.PI / 2; private speed = 0;
  private sessionT = 0; private nextGate = 0; private leanT = 0;
  private skD = new Float32Array(6); private skSpd = new Float32Array(6);
  private skDir = new Int8Array(6); private skPhase = new Float32Array(6);
  private loops: { x0: number; x1: number; z0: number; z1: number }[] = [];
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rollerblades = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid:#ffb400;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildGates();
    this.buildSkaters();
    this.buildSkates();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.skating, visible: this.group.visible, gates: this.nextGate,
      skating: this.skating, racks: RACK_X.length, skaters: 6,
      speed: +this.speed.toFixed(2), x: +this.rx.toFixed(1), z: +this.rz.toFixed(1),
      open: this.isOpen(), session: +this.sessionT.toFixed(1),
    };
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private gh(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private rackParts(parts: THREE.BufferGeometry[], rx: number, attendant: boolean) {
    const y = this.gh(rx, RACK_Z);
    parts.push(part(new THREE.BoxGeometry(0.12, 1.3, 0.12), rx - 1.1, y + 0.65, RACK_Z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.12, 1.3, 0.12), rx + 1.1, y + 0.65, RACK_Z, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.1, 0.12), rx, y + 1.3, RACK_Z, 0, 0, 0, 0x333845));
    for (let i = -1; i <= 1; i++) {
      const sx = rx + i * 0.75;
      parts.push(part(new THREE.BoxGeometry(0.16, 0.22, 0.38), sx, y + 0.22, RACK_Z - 0.2, 0, 0, 0, i === 0 ? 0xe23b2e : 0x2456d6));
      for (const w of [-0.12, 0.12]) parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 8), sx + w, y + 0.07, RACK_Z - 0.2, 0, 0, 0, 0x222222));
    }
    parts.push(part(new THREE.BoxGeometry(3.4, 0.9, 0.14), rx, y + 2.1, RACK_Z - 0.1, 0, 0, 0, 0xff7a1a));
    parts.push(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), rx - 1.5, y + 1.1, RACK_Z - 0.1, 0, 0, 0, 0x333845));
    parts.push(part(new THREE.BoxGeometry(0.12, 2.2, 0.12), rx + 1.5, y + 1.1, RACK_Z - 0.1, 0, 0, 0, 0x333845));
    if (!attendant) return; // the featured rest rack is sign + skates only
    const ax = rx + 2.1, ay = this.gh(ax, RACK_Z + 1);
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), ax, ay + 1.05, RACK_Z + 1, 0, 0, 0, 0xffe9b0));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), ax, ay + 1.55, RACK_Z + 1, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), ax - 0.13, ay + 0.42, RACK_Z + 1, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), ax + 0.13, ay + 0.42, RACK_Z + 1, 0, 0, 0, 0x2b3a55));
  }

  private buildKit() {
    // At rest only the featured rack (ROLLERBLADES sign board) shows; the other
    // seven racks, attendants, course dashes and banners appear when the player
    // is near a rack or on a run.
    const feat: THREE.BufferGeometry[] = [], live: THREE.BufferGeometry[] = [];
    for (const rx of RACK_X) this.rackParts(rx === FEATURED_RACK ? feat : live, rx, rx !== FEATURED_RACK);
    for (let x = -80; x <= 248; x += 8) live.push(part(new THREE.BoxGeometry(4, 0.04, 0.3), x, this.gh(x, COURSE_Z) + 0.03, COURSE_Z, 0, 0, 0, 0xffe9b0));
    for (const [bx, hex] of [[-70.5, 0x2fa84f], [257.5, 0xe23b2e]] as const) {
      const y = this.gh(bx, COURSE_Z);
      live.push(part(new THREE.BoxGeometry(0.14, 4.2, 0.14), bx, y + 2.1, COURSE_Z - 4, 0, 0, 0, 0x333845));
      live.push(part(new THREE.BoxGeometry(0.14, 4.2, 0.14), bx, y + 2.1, COURSE_Z + 4, 0, 0, 0, 0x333845));
      live.push(part(new THREE.BoxGeometry(0.16, 0.5, 8.2), bx, y + 4.05, COURSE_Z, 0, 0, 0, hex));
    }
    const mk = (parts: THREE.BufferGeometry[], name: string) => {
      const geo = mergeGeometries(parts, false)!; parts.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.03, side: THREE.DoubleSide }));
      mesh.name = name; mesh.castShadow = false; this.group.add(mesh); return mesh;
    };
    this.featured = mk(feat, 'rollerblades-featured-rack');
    this.liveKit = mk(live, 'rollerblades-live-kit');
    this.liveKit.visible = false;
    this.restRing = inst.add('ring', { x: FEATURED_RACK, y: this.gh(FEATURED_RACK, RACK_Z) + 0.05, z: RACK_Z, scale: 2.5, color: 0xff7a1a, owner: this.group });
  }

  private gateGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.TorusGeometry(1.25, 0.08, 8, 18), 0, 1.35, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), -1.2, 0.67, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.BoxGeometry(0.14, 1.35, 0.14), 1.2, 0.67, 0, 0, 0, 0, 0xffffff));
    return mergeGeometries(parts, false)!;
  }

  private buildGates() {
    this.gateMat = mats.unique({ vertexColors: true, emissive: 0xff9500, emissiveIntensity: 0.7, roughness: 0.4 });
    this.gates = new THREE.InstancedMesh(this.gateGeometry(), this.gateMat, GATES.length);
    this.gates.name = 'rollerblades-gates';
    this.gates.frustumCulled = false;
    this.gates.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.refreshGates(0);
    this.gates.visible = false; // gates only while a run is on
    this.group.add(this.gates);
  }

  private refreshGates(t: number) {
    for (let i = 0; i < GATES.length; i++) {
      const s = i < this.nextGate ? 0.92 : i === this.nextGate ? 1 + Math.sin(t * 5) * 0.08 : 1;
      this.euler.set(0, Math.PI / 2, 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(GATES[i].x, this.gh(GATES[i].x, GATES[i].z), GATES[i].z);
      this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.gates.setMatrixAt(i, this.mat);
      this.tmp.setHex(i < this.nextGate ? 0x2fa84f : i === this.nextGate ? 0xffb400 : 0x9a9aa0);
      this.gates.setColorAt(i, this.tmp);
    }
    this.gates.instanceMatrix.needsUpdate = true;
    if (this.gates.instanceColor) this.gates.instanceColor.needsUpdate = true;
  }

  private skaterGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false)!;
  }

  private buildSkaters() {
    this.loops = [
      { x0: -70, x1: 60, z0: 382, z1: 394 },
      { x0: -40, x1: 120, z0: 382, z1: 394 },
      { x0: 20, x1: 200, z0: 382, z1: 394 },
      { x0: 80, x1: 240, z0: 382, z1: 394 },
      { x0: -70, x1: 20, z0: 382, z1: 394 },
      { x0: 100, x1: 240, z0: 382, z1: 394 },
    ];
    this.skaters = new THREE.InstancedMesh(this.skaterGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 6);
    this.skaters.name = 'rollerblades-skaters';
    this.skaters.frustumCulled = false;
    this.skaters.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 6; i++) {
      const L = this.loops[i];
      const per = 2 * ((L.x1 - L.x0) + (L.z1 - L.z0));
      this.skD[i] = (i * 53.1) % per;
      this.skSpd[i] = 3.2 + (i % 3) * 0.8;
      this.skDir[i] = i % 2 ? 1 : -1;
      this.skPhase[i] = i * 1.37;
      this.tmp.setHex(SHIRTS[i % SHIRTS.length]);
      this.skaters.setColorAt(i, this.tmp);
    }
    if (this.skaters.instanceColor) this.skaters.instanceColor.needsUpdate = true;
    this.group.add(this.skaters);
    this.folk = dressPeople(this.skaters, 'casual', { trial: true, owner: this.skaters, act: 'blade', still: () => true, sport: true, fixed: true, look: (i) => ({ top: SHIRTS[i % SHIRTS.length], legs: i % 2 ? 'long' : 'shorts', dress: false }) });
    this.blades = gear(bladeGeometry(), 12, this.group, 'rollerblades-blades', (i) => SHIRTS[((i >> 1) + 2) % SHIRTS.length]);
    this.folk.after = () => {
      for (let i = 0; i < 12; i++) this.blades.setMatrixAt(i, this.folk.hand(i >> 1, this.mat, i & 1 ? 2 : 1) ? this.mat : NOWHERE);
      this.blades.instanceMatrix.needsUpdate = true;
    };
  }

  private loopPoint(i: number, d: number, out: { x: number; z: number; yaw: number }) {
    const L = this.loops[i];
    const w = L.x1 - L.x0, h = L.z1 - L.z0, per = 2 * (w + h);
    d = ((d % per) + per) % per;
    if (d < w) { out.x = L.x0 + d; out.z = L.z0; out.yaw = Math.PI / 2; }
    else if (d < w + h) { out.x = L.x1; out.z = L.z0 + (d - w); out.yaw = 0; }
    else if (d < 2 * w + h) { out.x = L.x1 - (d - w - h); out.z = L.z1; out.yaw = -Math.PI / 2; }
    else { out.x = L.x0; out.z = L.z1 - (d - 2 * w - h); out.yaw = Math.PI; }
    if (this.skDir[i] < 0) out.yaw += Math.PI;
  }

  private buildSkates() {
    const parts: THREE.BufferGeometry[] = [];
    for (const s of [-0.18, 0.18]) {
      parts.push(part(new THREE.BoxGeometry(0.16, 0.22, 0.4), s, 0.18, 0, 0, 0, 0, 0x2456d6));
      for (const w of [-0.12, 0.12]) parts.push(part(new THREE.CylinderGeometry(0.07, 0.07, 0.06, 8), s, 0.07, w, 0, 0, 0, 0x222222));
    }
    this.skates = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.5 }));
    this.skates.visible = false;
    this.game.gfx.scene.add(this.skates);
  }

  private setHint(text: string) {
    if (text === this.lastHint) return;
    this.lastHint = text;
    this.hint.textContent = text;
    this.hint.style.opacity = text ? '1' : '0';
  }

  private mount(rx: number) {
    const g = this.game, p = g.player;
    if (p.cash < RENT) { g.bus.emit('toast', { big: 'ROLLERBLADES', small: 'You need 5 dollars to rent' }); return; }
    g.bus.emit('cash', { amount: -RENT, reason: 'Rollerblade rental' });
    this.skating = true;
    this.rx = rx; this.rz = RACK_Z + 2; this.yaw = Math.PI / 2; this.speed = 0;
    this.sessionT = 0; this.nextGate = 0; this.leanT = 0;
    this.refreshGates(g.time);
    p.frozen = true;
    p.teleport(new THREE.Vector3(this.rx, this.gh(this.rx, this.rz), this.rz));
    p.facing = this.yaw;
    this.skates.visible = true;
    g.bus.emit('toast', { big: 'ROLLERBLADES', small: 'W glide · A/D lean · hold E to push · thread 12 gates in order' });
  }

  private dismount(reason: string, pay: number, respawnAtRack = false) {
    const g = this.game, p = g.player;
    this.skating = false;
    this.skates.visible = false;
    this.hud.style.opacity = '0';
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (respawnAtRack) p.teleport(new THREE.Vector3(this.rx, this.gh(this.rx, RACK_Z), RACK_Z));
    else p.teleport(new THREE.Vector3(this.rx, this.gh(this.rx, this.rz), this.rz));
    p.facing = this.yaw;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Rollerblade slalom' });
    g.bus.emit('toast', { big: 'OFF THE BLADES', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private updateSkaters(dt: number, t: number) {
    const pt = { x: 0, z: 0, yaw: 0 }, real = this.folk.ready;
    for (let i = 0; i < 6; i++) {
      this.skD[i] += this.skSpd[i] * this.skDir[i] * dt;
      this.loopPoint(i, this.skD[i], pt);
      const bob = real ? 0 : Math.abs(Math.sin(t * 7 + this.skPhase[i])) * 0.06;
      if (this.skYaw[i] > 8) this.skYaw[i] = pt.yaw; else { const d = pt.yaw - this.skYaw[i]; this.skYaw[i] += Math.atan2(Math.sin(d), Math.cos(d)) * Math.min(1, dt * 5); } // round the corners
      if (real) this.euler.set(0, this.skYaw[i], 0, 'YXZ'); else this.euler.set(Math.sin(t * 3 + this.skPhase[i]) * 0.1, pt.yaw, Math.sin(t * 5 + this.skPhase[i]) * 0.12, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(pt.x, this.gh(pt.x, pt.z) + bob, pt.z);
      this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.skaters.setMatrixAt(i, this.mat);
    }
    this.skaters.instanceMatrix.needsUpdate = true;
  }

  private updateSkating(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.dismount('Session over', 0); return; }
    this.sessionT += dt;
    if (this.sessionT >= RENTAL) { this.dismount('Rental time is up', 0); return; }
    if (this.nextGate < GATES.length && this.sessionT >= COURSE_LIMIT) { this.dismount('Course time ran out', 0); return; }
    const turn = inp.axis('KeyA', 'KeyD');
    const pushing = inp.down('KeyE');
    const speedGate = Math.min(1, Math.abs(this.speed) / 5);
    this.yaw += turn * 2.6 * dt * (0.35 + 0.65 * speedGate) * (this.speed < -0.5 ? -1 : 1);
    if (pushing && Math.abs(this.speed) > 9 && turn !== 0) {
      this.leanT += dt;
      if (this.leanT > 0.6) { this.dismount('You leaned too hard and wiped out', 0, true); return; }
    } else this.leanT = Math.max(0, this.leanT - dt * 2);
    const want = inp.down('KeyW') ? (pushing ? 12 : 9) : inp.down('KeyS') ? -2 : 0;
    this.speed += (want - this.speed) * Math.min(1, (want !== 0 ? 2.4 : 3) * dt);
    this.rx += Math.sin(this.yaw) * this.speed * dt;
    this.rz += Math.cos(this.yaw) * this.speed * dt;
    if (this.rz < 379.5 || this.rz > 400 || this.rx < -92 || this.rx > 256) { this.dismount('You left the promenade', 0, true); return; }
    if (this.nextGate < GATES.length && Math.abs(this.speed) > 2) {
      const gt = GATES[this.nextGate];
      if (Math.hypot(this.rx - gt.x, this.rz - gt.z) < 3.2) {
        if (Math.abs(this.speed) >= 7) g.bus.emit('cash', { amount: 10, reason: 'Fast gate bonus' });
        g.bus.emit('toast', { big: `${this.nextGate + 1}/12 ${gt.name}`, small: this.nextGate === 11 ? 'Last gate!' : 'Next gate is gold' });
        this.nextGate++;
        this.refreshGates(g.time);
        if (this.nextGate >= GATES.length) {
          const pay = this.sessionT < 120 ? 250 : this.sessionT < 180 ? 200 : 150;
          this.dismount('All 12 gates threaded', pay);
          return;
        }
      }
    }
    const gy = this.gh(this.rx, this.rz);
    p.teleport(new THREE.Vector3(this.rx, gy, this.rz));
    p.facing = this.yaw;
    this.skates.position.set(this.rx, gy + 0.02, this.rz);
    this.skates.rotation.set(0, this.yaw, pushing ? turn * 0.25 : 0);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(COURSE_LIMIT - this.sessionT));
      const line = `GATES ${this.nextGate}/12  ·  ${Math.floor(Math.abs(this.speed))} m/s  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left\nW glide · A/D lean · hold E push`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - 82, p.z - COURSE_Z) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) {
      this.announced = true;
      g.bus.emit('toast', { big: 'ROLLERBLADES', small: 'Rent a pair at any rack and thread the 12 gold gates' });
    }
    if (!near && !this.skating) return;
    this.gates.visible = this.skating; // gates only while a run is on
    this.restRing.setVisible(!this.skating);
    let nearestRack = Infinity;
    for (const rx of RACK_X) nearestRack = Math.min(nearestRack, Math.hypot(p.x - rx, p.z - RACK_Z));
    this.liveKit.visible = this.skating || (this.isOpen() && nearestRack < 30);
    if (this.skating) { this.updateSkating(dt); if (this.skating) { this.updateSkaters(dt, g.time); return; } }
    this.gateMat.emissiveIntensity = 0.7 + g.gfx.night * 1.2;
    const open = this.isOpen();
    const nearCourse = p.x > -100 && p.x < 270 && p.z > 368 && p.z < 412;
    this.skaters.visible = open && nearCourse; this.blades.visible = open && nearCourse && this.folk.ready;
    if (near && open && nearCourse) this.updateSkaters(dt, g.time);
    if (!open) { this.setHint(near ? 'RACKS CLOSED - 08:00 to 20:00' : ''); return; }
    if (g.player.vehicle || g.dead) { this.setHint(''); return; }
    const interact = (g as any).interact;
    let offered = false;
    if (interact && typeof interact.offer === 'function') {
      for (let i = 0; i < RACK_X.length; i++) {
        const dx = p.x - RACK_X[i], dz = p.z - RACK_Z;
        if (dx * dx + dz * dz <= 9) {
          offered = true;
          interact.offer({ id: 'rollerblade' + i, x: RACK_X[i], y: this.gh(RACK_X[i], RACK_Z), z: RACK_Z, r: 3, label: 'Rent rollerblades (5 dollars)', act: () => this.mount(RACK_X[i]) });
        }
      }
    }
    if (!offered) {
      let nearest = Infinity;
      for (const rx of RACK_X) nearest = Math.min(nearest, Math.hypot(p.x - rx, p.z - RACK_Z));
      this.setHint(nearest < 3 ? 'E - Rent rollerblades (5 dollars, 10 min)' : '');
      if (nearest < 3 && g.input.pressed('KeyE')) this.mount(RACK_X.reduce((a, b) => Math.hypot(p.x - b, p.z - RACK_Z) < Math.hypot(p.x - a, p.z - RACK_Z) ? b : a));
    } else this.setHint('');
  }
}
