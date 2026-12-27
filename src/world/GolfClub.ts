/**
 * S274 — The North Ridge Golf Club. A 9-hole course on the north ridge
 * centred at (1200, -320), every green and fairway sampled from
 * city.heightAt. A clubhouse hut holds the tee desk, locker row and
 * drinks counter; nine flagged greens are linked by fairway ribbons with
 * sand traps beside each. Press E at the tee desk for a 15 dollar round
 * (10 real minutes): A/D aims, hold E to charge, release to hit. Thread
 * a green within 3 shots for a par bonus; finish all 9 holes for
 * 150-350 dollars. One merged course kit + flag/trap/people InstancedMeshes.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = 1200, CZ = -320;
const HUT = { x: 1200, z: -245 };
const DESK = { x: 1200, z: -252 };
const COUNTER = { x: 1191, z: -252 };
const FLAG_COLOURS = [0xffd23f, 0xff7a1a, 0x2fa84f, 0xe23b2e, 0x9b30ff, 0x26c6d9, 0xf2e8d5, 0xff4fd8, 0x7ac74f];
const SHIRTS = [0x2456d6, 0xe23b2e, 0x2fa84f, 0xf2b705, 0x9b30ff];
const ROUND_TIME = 600;

interface Hole { gx: number; gz: number; tx: number; tz: number; gy: number; ty: number; }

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

export class GolfClub implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private flags!: THREE.InstancedMesh;
  private traps!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private ball!: THREE.Mesh;
  private club!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private holes: Hole[] = [];
  private playing = false; private holeIdx = 0; private shots = 0; private holeShots = 0;
  private parBonuses = 0; private sessionT = 0;
  private aim = 0; private charging = false; private charge = 0;
  private flying = false; private fx = 0; private fy = 0; private fz = 0;
  private vx = 0; private vy = 0; private vz = 0;
  private bx = 0; private bz = 0; private drinkCd = 0;
  private px = new Float32Array(5); private pz = new Float32Array(5); private pPhase = new Float32Array(5);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).golf = this;
    this.buildHoles();
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #ffd23f;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit(); this.buildFlags(); this.buildTraps(); this.buildPeople(); this.updatePeople(0, 0);
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), mats.std({ color: 0xffffff, roughness: 0.35, emissive: 0xffffff, emissiveIntensity: 0.15 }));
    this.ball.visible = false; this.group.add(this.ball);
    this.club = new THREE.Mesh(mergeGeometries([
      part(new THREE.CylinderGeometry(0.025, 0.025, 1.05, 6), 0, 0.55, 0, 0.15, 0, 0, 0x8a6a3a),
      part(new THREE.BoxGeometry(0.05, 0.28, 0.1), 0, 1.08, 0.08, 0.15, 0, 0, 0xd8d8dc),
    ], false) ?? tint(flat(new THREE.BoxGeometry(0.1, 1, 0.1)), 0x8a6a3a), mats.std({ vertexColors: true, roughness: 0.5 }));
    this.club.visible = false; this.group.add(this.club);
    this.flood = new THREE.PointLight(0xffd9a0, 0, 90, 1.6);
    this.flood.position.set(HUT.x, this.ground(HUT.x, HUT.z) + 7, HUT.z);
    this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    for (let i = 0; i < 5; i++) { this.pPhase[i] = i * 1.37; }
  }

  debug() {
    return { active: this.playing, visible: this.group.visible, holes: this.playing ? this.holeIdx + 1 : 9, playing: this.playing, shots: this.shots, parBonuses: this.parBonuses, hole: this.playing ? this.holeIdx + 1 : 0 };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; }

  private buildHoles() {
    const greens: { x: number; z: number }[] = [];
    for (const z of [-405, -340, -275]) {
      const row = z === -340 ? [1290, 1200, 1110] : [1110, 1200, 1290];
      for (const x of row) greens.push({ x, z });
    }
    let prev = { x: HUT.x, z: HUT.z };
    for (const g of greens) {
      const dx = prev.x - g.x, dz = prev.z - g.z, len = Math.max(1, Math.hypot(dx, dz));
      const tx = g.x + (dx / len) * 70, tz = g.z + (dz / len) * 70;
      this.holes.push({ gx: g.x, gz: g.z, tx, tz, gy: this.ground(g.x, g.z), ty: this.ground(tx, tz) });
      prev = g;
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const hy = this.ground(HUT.x, HUT.z);
    // Clubhouse hut: walls, roof, south door gap, desk, lockers, drinks counter.
    parts.push(part(new THREE.BoxGeometry(18, 0.3, 10), HUT.x, hy - 0.15, HUT.z, 0, 0, 0, 0xb8a888));
    parts.push(part(new THREE.BoxGeometry(18, 3.2, 0.25), HUT.x, hy + 1.6, HUT.z - 5, 0, 0, 0, 0xd8cbb0));
    parts.push(part(new THREE.BoxGeometry(18, 3.2, 0.25), HUT.x, hy + 1.6, HUT.z + 5, 0, 0, 0, 0xd8cbb0));
    parts.push(part(new THREE.BoxGeometry(0.25, 3.2, 10), HUT.x - 9, hy + 1.6, HUT.z, 0, 0, 0, 0xd8cbb0));
    parts.push(part(new THREE.BoxGeometry(0.25, 3.2, 10), HUT.x + 9, hy + 1.6, HUT.z, 0, 0, 0, 0xd8cbb0));
    parts.push(part(new THREE.BoxGeometry(18.6, 0.25, 11.4), HUT.x, hy + 3.5, HUT.z, 0, 0, 0, 0x6b4a24));
    parts.push(part(new THREE.BoxGeometry(2.4, 0.9, 1.0), DESK.x, hy + 0.45, DESK.z, 0, 0, 0, 0x2456d6));
    parts.push(part(new THREE.BoxGeometry(2.8, 0.15, 1.4), DESK.x, hy + 0.98, DESK.z, 0, 0, 0, 0xffb400));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.9, 0.9), COUNTER.x, hy + 0.45, COUNTER.z, 0, 0, 0, 0x2fa84f));
    for (let i = 0; i < 6; i++) parts.push(part(new THREE.BoxGeometry(1.1, 1.9, 0.5), HUT.x - 6 + i * 1.3, hy + 0.95, HUT.z - 4.4, 0, 0, 0, i % 2 ? 0x8a5a30 : 0xa87a44));
    // Putting bench beside the hut.
    parts.push(part(new THREE.BoxGeometry(6, 0.15, 3), HUT.x + 13, this.ground(HUT.x + 13, HUT.z + 3) + 0.08, HUT.z + 3, 0, 0, 0, 0x3f8a3a));
    parts.push(part(new THREE.CylinderGeometry(0.3, 0.3, 0.2, 10), HUT.x + 13, this.ground(HUT.x + 13, HUT.z + 3) + 0.2, HUT.z + 3, 0, 0, 0, 0x222222));
    // Cart barn east of the hut.
    parts.push(part(new THREE.BoxGeometry(8, 2.6, 6), HUT.x + 24, hy + 1.3, HUT.z - 4, 0, 0, 0, 0xc96a2e));
    parts.push(part(new THREE.BoxGeometry(8.4, 0.25, 6.4), HUT.x + 24, hy + 2.75, HUT.z - 4, 0, 0, 0, 0x8a4a1a));
    parts.push(part(new THREE.BoxGeometry(2.2, 1.1, 1.4), HUT.x + 24, hy + 0.55, HUT.z - 4, 0, 0.4, 0, 0x2456d6));
    // Fairway ribbons + green plates + floodlight poles at holes 1 and 9.
    for (const h of this.holes) {
      const dx = h.gx - h.tx, dz = h.gz - h.tz, len = Math.hypot(dx, dz), yaw = Math.atan2(dx, dz);
      const segs = Math.max(2, Math.ceil(len / 8));
      for (let s = 0; s < segs; s++) {
        const mx = h.tx + (dx * (s + 0.5)) / segs, mz = h.tz + (dz * (s + 0.5)) / segs;
        parts.push(part(new THREE.BoxGeometry(6.5, 0.14, len / segs + 0.6), mx, this.ground(mx, mz) + 0.07, mz, 0, yaw, 0, 0x4f9a42));
      }
      parts.push(part(new THREE.CylinderGeometry(5.5, 5.5, 0.18, 20), h.gx, h.gy + 0.09, h.gz, 0, 0, 0, 0x7ac74f));
      parts.push(part(new THREE.CylinderGeometry(0.32, 0.32, 0.24, 10), h.gx, h.gy + 0.2, h.gz, 0, 0, 0, 0x1c2b1c));
    }
    for (const h of [this.holes[0], this.holes[8]]) {
      for (const ox of [-7, 7]) {
        parts.push(part(new THREE.CylinderGeometry(0.12, 0.14, 6, 7), h.gx + ox, h.gy + 3, h.gz - 6, 0, 0, 0, 0x3a3f4a));
        parts.push(part(new THREE.BoxGeometry(1.3, 0.4, 0.3), h.gx + ox, h.gy + 6.1, h.gz - 6, 0, 0, 0, 0xffe9b0));
      }
    }
    // Perimeter fence posts.
    for (let x = 1080; x <= 1320; x += 20) {
      parts.push(part(new THREE.BoxGeometry(0.18, 1.1, 0.18), x, this.ground(x, -438) + 0.55, -438, 0, 0, 0, 0x6b4a24));
      parts.push(part(new THREE.BoxGeometry(0.18, 1.1, 0.18), x, this.ground(x, -228) + 0.55, -228, 0, 0, 0, 0x6b4a24));
    }
    for (let z = -428; z <= -238; z += 20) {
      parts.push(part(new THREE.BoxGeometry(0.18, 1.1, 0.18), 1080, this.ground(1080, z) + 0.55, z, 0, 0, 0, 0x6b4a24));
      parts.push(part(new THREE.BoxGeometry(0.18, 1.1, 0.18), 1320, this.ground(1320, z) + 0.55, z, 0, 0, 0, 0x6b4a24));
    }
    this.group.add(new THREE.Mesh(mergeGeometries(parts, false) ?? tint(flat(new THREE.BoxGeometry(1, 1, 1)), 0xffffff), mats.std({ vertexColors: true, roughness: 0.95, metalness: 0.03 })));
  }

  private flagGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 8), 0, 1.3, 0, 0, 0, 0, 0xf2f2f2));
    parts.push(part(new THREE.BoxGeometry(1.4, 0.85, 0.05), 0.72, 2.2, 0, 0, 0, 0, 0xffd23f));
    return mergeGeometries(parts, false) ?? tint(flat(new THREE.BoxGeometry(0.2, 2.6, 0.2)), 0xffffff);
  }
  private buildFlags() {
    this.flags = new THREE.InstancedMesh(this.flagGeometry(), mats.std({ vertexColors: true, roughness: 0.5 }), this.holes.length);
    this.flags.name = 'golf-flags'; this.flags.frustumCulled = false;
    for (let i = 0; i < this.holes.length; i++) {
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.holes[i].gx, this.holes[i].gy + 0.18, this.holes[i].gz); this.scl.set(1, 1, 1);
      this.mat.compose(this.pos, this.quat, this.scl); this.flags.setMatrixAt(i, this.mat);
      this.flags.setColorAt(i, this.tmp.setHex(FLAG_COLOURS[i % FLAG_COLOURS.length]));
    }
    this.flags.instanceMatrix.needsUpdate = true;
    if (this.flags.instanceColor) this.flags.instanceColor.needsUpdate = true;
    this.group.add(this.flags);
  }

  private buildTraps() {
    const geo = tint(flat(new THREE.BoxGeometry(3.4, 0.18, 3.4)), 0xe8d9a0);
    this.traps = new THREE.InstancedMesh(geo, mats.std({ vertexColors: true, roughness: 1 }), this.holes.length * 2);
    this.traps.name = 'golf-traps'; this.traps.frustumCulled = false;
    let k = 0;
    for (const h of this.holes) {
      const mx = (h.tx + h.gx) / 2, mz = (h.tz + h.gz) / 2;
      const dx = h.gx - h.tx, dz = h.gz - h.tz, len = Math.max(1, Math.hypot(dx, dz));
      const px = (-dz / len) * 9.5, pz = (dx / len) * 9.5;
      for (const s of [-1, 1]) {
        this.euler.set(0, Math.atan2(dx, dz), 0); this.quat.setFromEuler(this.euler);
        this.pos.set(mx + px * s, this.ground(mx + px * s, mz + pz * s) + 0.1, mz + pz * s); this.scl.set(1, 1, 1);
        this.mat.compose(this.pos, this.quat, this.scl); this.traps.setMatrixAt(k++, this.mat);
      }
    }
    this.traps.instanceMatrix.needsUpdate = true;
    this.group.add(this.traps);
  }

  private personGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.42, 0.62, 0.26), 0, 1.05, 0, 0, 0, 0, 0xffffff));
    parts.push(part(new THREE.SphereGeometry(0.15, 10, 8), 0, 1.55, 0, 0, 0, 0, 0xc98f6b));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.42, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), -0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    parts.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), 0.28, 1.05, 0, 0, 0, 0, 0x2b3a55));
    return mergeGeometries(parts, false) ?? tint(flat(new THREE.BoxGeometry(0.4, 1.7, 0.3)), 0xffffff);
  }
  private buildPeople() {
    this.people = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 5);
    this.people.name = 'golf-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 5; i++) this.people.setColorAt(i, this.tmp.setHex(SHIRTS[i]));
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people });
  }

  private setHint(t: string) { if (t === this.lastHint) return; this.lastHint = t; this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0'; }

  private gotoTee() {
    const h = this.holes[this.holeIdx];
    this.bx = h.tx; this.bz = h.tz; this.aim = 0; this.charging = false; this.charge = 0; this.flying = false;
    this.ball.visible = false;
    this.game.player.teleport(new THREE.Vector3(h.tx, h.ty + 0.2, h.tz));
    this.game.player.facing = Math.atan2(h.gx - h.tx, h.gz - h.tz);
    this.game.player.velocity.set(0, 0, 0);
  }

  private startRound() {
    const g = this.game, p = g.player;
    if (p.cash < 15) { g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A round costs 15 dollars' }); return; }
    g.bus.emit('cash', { amount: -15, reason: 'Golf round' });
    this.playing = true; this.holeIdx = 0; this.shots = 0; this.holeShots = 0; this.parBonuses = 0; this.sessionT = 0;
    p.frozen = true;
    this.gotoTee();
    this.club.visible = true;
    g.bus.emit('toast', { big: 'NORTH RIDGE GOLF CLUB', small: 'A/D aim · hold E, release to hit · 3 shots or fewer earns a par bonus' });
  }

  private endRound(pay: number, reason: string) {
    const g = this.game, p = g.player;
    this.playing = false; this.flying = false; this.charging = false; this.ball.visible = false; this.club.visible = false;
    this.hud.style.opacity = '0'; p.frozen = false; p.velocity.set(0, 0, 0);
    p.teleport(new THREE.Vector3(HUT.x, this.ground(HUT.x, HUT.z) + 0.2, HUT.z + 6)); p.facing = Math.PI;
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Golf round' });
    g.bus.emit('toast', { big: 'ROUND OVER', small: reason + (pay > 0 ? ` +${pay} dollars` : '') });
  }

  private shoot() {
    const h = this.holes[this.holeIdx];
    const bearing = Math.atan2(h.gx - this.bx, h.gz - this.bz) + this.aim;
    const dist = Math.hypot(h.gx - this.bx, h.gz - this.bz);
    const range = 25 + this.charge * dist * 1.25;
    const launch = 0.62 + this.charge * 0.18;
    this.fx = this.bx; this.fy = this.ground(this.bx, this.bz) + 1.2; this.fz = this.bz;
    const sp = Math.sqrt((2 * 9.81 * range) / Math.sin(2 * launch));
    this.vx = Math.sin(bearing) * Math.cos(launch) * sp;
    this.vy = Math.sin(launch) * sp;
    this.vz = Math.cos(bearing) * Math.cos(launch) * sp;
    this.charging = false; this.charge = 0; this.flying = true; this.ball.visible = true;
    this.shots++; this.holeShots++;
    this.game.shake += 0.004;
  }

  private landBall() {
    const h = this.holes[this.holeIdx];
    this.flying = false; this.ball.visible = false;
    const d = Math.hypot(this.fx - h.gx, this.fz - h.gz);
    if (d <= 3.2) {
      const par = this.holeShots <= 3;
      if (par) this.parBonuses++;
      this.game.bus.emit('toast', { big: `HOLE ${this.holeIdx + 1} IN ${this.holeShots}!`, small: par ? 'Par bonus banked' : 'A little extra work on that one' });
      this.holeIdx++;
      if (this.holeIdx >= this.holes.length) {
        const pay = Math.min(350, 150 + this.parBonuses * 20);
        this.endRound(pay, `9 holes · ${this.shots} shots · ${this.parBonuses} par bonuses`);
      } else this.gotoTee();
      return;
    }
    this.bx = THREE.MathUtils.clamp(this.fx, 1085, 1315);
    this.bz = THREE.MathUtils.clamp(this.fz, -432, -235);
    this.aim = 0; this.charging = false; this.charge = 0;
    this.game.player.teleport(new THREE.Vector3(this.bx, this.ground(this.bx, this.bz) + 0.2, this.bz));
    this.game.player.facing = Math.atan2(h.gx - this.bx, h.gz - this.bz);
    this.game.player.velocity.set(0, 0, 0);
  }

  private updateRound(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endRound(0, 'Round cut short'); return; }
    this.sessionT += dt;
    if (this.sessionT >= ROUND_TIME) { this.endRound(0, 'Time is up — the starter calls the round'); return; }
    if (this.flying) {
      this.vy -= 9.81 * dt; this.fx += this.vx * dt; this.fy += this.vy * dt; this.fz += this.vz * dt;
      const gy = this.ground(this.fx, this.fz);
      this.ball.position.set(this.fx, Math.max(gy + 0.12, this.fy), this.fz);
      if (this.fy <= gy + 0.12) this.landBall();
      return;
    }
    const h = this.holes[this.holeIdx];
    this.aim = THREE.MathUtils.clamp(this.aim + inp.axis('KeyA', 'KeyD') * 0.9 * dt, -0.45, 0.45);
    if (inp.pressed('KeyE') && !this.charging) this.charging = true;
    if (this.charging) {
      if (inp.down('KeyE')) this.charge = Math.min(1, this.charge + dt / 0.85);
      else if (this.charge > 0.05) this.shoot(); else { this.charging = false; this.charge = 0; }
    }
    p.teleport(new THREE.Vector3(this.bx, this.ground(this.bx, this.bz) + 0.2, this.bz));
    p.facing = Math.atan2(h.gx - this.bx, h.gz - this.bz) + this.aim;
    this.club.position.set(this.bx + Math.sin(p.facing) * 0.4, this.ground(this.bx, this.bz) + 0.05, this.bz + Math.cos(p.facing) * 0.4);
    this.club.rotation.set(-0.3 - this.charge * 1.1, p.facing, 0);
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(ROUND_TIME - this.sessionT));
      const line = `HOLE ${this.holeIdx + 1}/9 · ${left}s · par bonuses ${this.parBonuses}${this.charging ? `\nPOWER ${Math.round(this.charge * 100)}%` : '\nA/D aim · hold E, release to hit'}`;
      if (line !== this.lastHud) { this.lastHud = line; this.hud.textContent = line; }
    }
    this.hud.style.opacity = '1';
  }

  private updatePeople(dt: number, t: number) {
    for (let i = 0; i < 5; i++) {
      if (i === 0) { this.px[i] = DESK.x + Math.sin(t * 0.4) * 1.2; this.pz[i] = DESK.z + 1.2; }
      else {
        const hx = HUT.x + (i - 2.5) * 4, hz = HUT.z + 10 + (i % 2) * 8;
        this.px[i] = hx + Math.sin(t * 0.18 + this.pPhase[i]) * 14;
        this.pz[i] = hz + Math.cos(t * 0.13 + this.pPhase[i]) * 10;
      }
      const sway = Math.abs(Math.sin(t * 2.4 + this.pPhase[i])) * 0.05;
      this.euler.set(0, Math.sin(t * 0.3 + this.pPhase[i]) * 0.6, sway * 0.4, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.px[i], this.ground(this.px[i], this.pz[i]) + sway, this.pz[i]);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) <= 600;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (near && !this.announced) { this.announced = true; g.bus.emit('toast', { big: 'NORTH RIDGE GOLF CLUB', small: '15 dollars at the tee desk for a 9-hole round' }); }
    if (this.drinkCd > 0) this.drinkCd -= dt;
    this.flood.intensity = g.gfx.night * 70;
    if (this.playing) { this.updateRound(dt); if (this.playing) return; }
    if (!near) return;
    g.frameBlips.push({ x: DESK.x, z: DESK.z, color: '#ffd23f', size: 1.4 });
    if (this.open() && !g.player.vehicle && !g.dead) this.updatePeople(dt, g.time);
    if (!this.open()) { this.setHint(Math.hypot(p.x - DESK.x, p.z - DESK.z) < 3.2 ? 'GOLF CLUB CLOSED 08:00-19:00' : ''); return; }
    if (Math.hypot(p.x - DESK.x, p.z - DESK.z) < 3.2) {
      this.setHint('E — 9-hole round (15 dollars)');
      if (g.input.pressed('KeyE')) this.startRound();
    } else if (Math.hypot(p.x - COUNTER.x, p.z - COUNTER.z) < 3.2) {
      this.setHint(this.drinkCd > 0 ? 'COUNTER: drink on its way' : 'E — Drink (8 dollars, +20 HP)');
      if (g.input.pressed('KeyE') && this.drinkCd <= 0) {
        if (g.player.cash < 8) g.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: 'A drink costs 8 dollars' });
        else {
          g.bus.emit('cash', { amount: -8, reason: 'Golf club drink' });
          const pl = g.player; pl.health = Math.min((pl as any).maxHealth ?? 100, pl.health + 20);
          this.drinkCd = 30;
          g.bus.emit('toast', { big: 'DRINK', small: '+20 HP — hole in one, please' });
        }
      }
    } else this.setHint('');
  }
}
