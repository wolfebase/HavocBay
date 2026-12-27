/**
 * S3884 - Rust Docks Slow Tow. A tug at the quay (x -645..-620, z -420) tows
 * 4 barges west to marked moorings. The tow is the leash: a barge only
 * follows while it stays within 6 m behind the tug and under 4 m/s - drive
 * the gap, not a route. One offer starts the 240 s escort; each barge pays
 * PAY.petty, 4 clean tows pay PAY.gig, a pile strike raises heat.
 * Boarding is a tap (offer); steering is the stick / W A S D via Boats.
 * One merged barge mesh, one merged tug, one merged post row, 6 PropKit
 * props, 4 materials. Show spot: -615,2,-420,19,-630,2,-420.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { SEA_Y } from '../entities/Boat';

const CX = -630, CZ = -420;
const TUG_X = -650, TUG_Z = -420;
const STARTS: [number, number][] = [[-660, -414], [-660, -426], [-666, -420], [-660, -432]];
const TARGETS: [number, number][] = [[-714, -420], [-708, -436], [-708, -404], [-726, -420]];
const COLOURS = [0xd84a3a, 0x3a7ad8, 0xd8a83a, 0x3ad88a];
const PILES: [number, number][] = [[-646, -408], [-646, -414], [-646, -420], [-646, -426], [-646, -432]];
const ESCORT_TIME = 240, GAP = 6, MAX_SPEED = 4, NEAR = 300;

interface Barge { sx: number; sz: number; tx: number; tz: number; x: number; z: number; yaw: number; pileCd: number; done: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(p: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  p.push(tint(g.toNonIndexed().deleteAttribute('uv'), hex));
}
function merge(p: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const m = mergeGeometries(p, false);
  p.forEach((g) => g.dispose());
  return m;
}

export class TugEscort implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private barges: Barge[] = [];
  private bargesMesh: THREE.InstancedMesh | null = null;
  private tugMesh: THREE.Mesh | null = null;
  private lamp: THREE.Mesh | null = null;
  private towline: THREE.Mesh | null = null;
  private glow = mats.unique({ color: 0x1a2a26, emissive: 0x2fd8c8, emissiveIntensity: 1.2, roughness: 0.5 });
  private ring: InstHandle;
  private targetRings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private hudText = '';
  private disposed = false;
  private fx = TUG_X; private fz = TUG_Z; private fyaw = -Math.PI / 2; private fspeed = 0;
  private boarding = false; private prevCamDist = 6.5;
  private running = false; private left = 0; private active = -1;
  private clean = 0; private penalties = 0; private penAtStart = 0; private penCd = 0; private pileCd = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private m = new THREE.Matrix4(); private q = new THREE.Quaternion(); private e = new THREE.Euler(); private s = new THREE.Vector3(1, 1, 1); private v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).tugEscort = this;
    this.group.name = 'tug-escort';
    for (let i = 0; i < STARTS.length; i++)
      this.barges.push({ sx: STARTS[i][0], sz: STARTS[i][1], tx: TARGETS[i][0], tz: TARGETS[i][1], x: STARTS[i][0], z: STARTS[i][1], yaw: -Math.PI / 2, pileCd: 0, done: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef0e4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x2fd8c8, owner: this.group });
    for (const [x, z] of TARGETS) {
      const h = inst.add('ring', { x, y: SEA_Y + 0.3, z, scale: 5, color: 0x2fd8c8, owner: this.group });
      h.setVisible(false); this.targetRings.push(h);
    }
    game.gfx.scene.add(this.group);
    game.bus.on('playerDied', () => { if (this.disposed) return; if (this.boarding) this.leaveScripted(); if (this.running) this.fail('CREW DOWN'); });
  }

  debug() { return { active: this.running, visible: this.group.visible, barges: this.barges.length, done: this.barges.filter((b) => b.done).length, clean: this.clean }; }

  busy() { return this.running; }

  private build() {
    // 4 barges: one merged geometry, one InstancedMesh, cargo tinted per instance
    const bp: THREE.BufferGeometry[] = [];
    part(bp, new THREE.BoxGeometry(8, 1.4, 14), 0x4a5058, 0, 0.2, 0);
    part(bp, new THREE.BoxGeometry(7.2, 0.5, 12.6), 0x9aa2ad, 0, 1.15, 0);
    part(bp, new THREE.BoxGeometry(6.4, 1.6, 7), 0xffffff, 0, 2.1, -1.2);
    part(bp, new THREE.BoxGeometry(6.4, 1.1, 3.4), 0xffffff, 0, 1.85, 4.6);
    for (const [ox, oz] of [[-2.6, -5.6], [2.6, -5.6], [-2.6, 5.6], [2.6, 5.6]] as const)
      part(bp, new THREE.CylinderGeometry(0.22, 0.22, 1.5, 6), 0x2a2e34, ox, 1.1, oz);
    const bgeo = merge(bp);
    if (bgeo) { this.myGeos.push(bgeo);
      this.bargesMesh = new THREE.InstancedMesh(bgeo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }), 4);
      this.bargesMesh.castShadow = false; this.bargesMesh.frustumCulled = false;
      this.barges.forEach((_, i) => this.bargesMesh!.setColorAt(i, new THREE.Color(COLOURS[i])));
      if (this.bargesMesh.instanceColor) this.bargesMesh.instanceColor.needsUpdate = true;
      this.group.add(this.bargesMesh);
      this.barges.forEach((b, i) => this.placeBarge(i, b));
    }
    // tug: one merged mesh, rust hull / white wheelhouse
    const tp: THREE.BufferGeometry[] = [];
    part(tp, new THREE.BoxGeometry(3.8, 1.2, 6.9), 0xc8372b, 0, 0.3, 0);
    part(tp, new THREE.BoxGeometry(3.2, 0.5, 6), 0x6a6f74, 0, 1.1, 0);
    part(tp, new THREE.BoxGeometry(2.6, 1.5, 2.6), 0xf2f4f6, 0, 2.1, -0.6);
    part(tp, new THREE.BoxGeometry(2.9, 0.4, 3), 0x15181c, 0, 2.95, -0.6);
    part(tp, new THREE.CylinderGeometry(0.32, 0.38, 1.5, 8), 0x15181c, 0, 2.3, 1.6);
    part(tp, new THREE.CylinderGeometry(0.22, 0.22, 1.2, 8), 0xffd45a, 0, 1.9, -3.2);
    const tgeo = merge(tp);
    if (tgeo) { this.myGeos.push(tgeo); this.tugMesh = new THREE.Mesh(tgeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.25 })); this.tugMesh.castShadow = false; this.group.add(this.tugMesh); }
    // rust mooring post row along the quay edge, merged
    const pp: THREE.BufferGeometry[] = [];
    for (const [x, z] of PILES) {
      part(pp, new THREE.CylinderGeometry(0.35, 0.45, 2.2, 7), 0x8a4a2a, x, 1.1, z);
      part(pp, new THREE.CylinderGeometry(0.42, 0.42, 0.25, 7), 0x6a3520, x, 2.3, z);
    }
    const pgeo = merge(pp);
    if (pgeo) { this.myGeos.push(pgeo); const mesh = new THREE.Mesh(pgeo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.35 })); mesh.castShadow = false; this.group.add(mesh); }
    // one moving thing, one unique emissive material: towline + mooring lamp
    this.lamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), this.glow); this.myGeos.push(this.lamp.geometry);
    this.lamp.position.set(-646, 2.6, -420); this.lamp.visible = false; this.group.add(this.lamp);
    this.towline = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 1), this.glow); this.myGeos.push(this.towline.geometry);
    this.towline.visible = false; this.towline.frustumCulled = false; this.group.add(this.towline);
    // 6 PropKit props: teal TUG neon, sodium lamp, floodlight, sign, barrel, cones
    props.add(this.group, 'neon', { x: -628, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'TUG', color: 0x2fd8c8 });
    props.add(this.group, 'lamp', { x: -626, z: -412, color: 0xffb45a });
    props.add(this.group, 'floodlight', { x: -626, z: -428, rotY: Math.PI / 2, color: 0xffe0a0 });
    props.add(this.group, 'sign', { x: -632, z: -436, rotY: -Math.PI / 2, text: 'RUST\nDOCKS', color: 0x2fd8c8 });
    props.add(this.group, 'barrels', { x: -622, z: -428, color: 0xc8372b });
    props.add(this.group, 'cones', { x: -624, z: -414, rotY: Math.PI / 2, color: 0xff7a1a });
  }

  private placeBarge(i: number, b: Barge) {
    if (!this.bargesMesh) return;
    const bob = Math.sin(this.game.time * 1.1 + i * 1.3) * 0.1;
    this.e.set(0, b.yaw, Math.sin(this.game.time * 0.9 + i) * 0.015);
    this.q.setFromEuler(this.e);
    this.m.compose(this.v.set(b.x, SEA_Y + bob, b.z), this.q, this.s.set(1, 1, 1));
    this.bargesMesh.setMatrixAt(i, this.m);
    this.bargesMesh.instanceMatrix.needsUpdate = true;
  }

  private realTug(): { x: number; z: number; yaw: number; speed: number } | null {
    const boats = (this.game as any).boats;
    const b = boats?.active;
    if (b && b.def?.id === 'tug-a' && b.position) return { x: b.position.x, z: b.position.z, yaw: b.yaw, speed: b.speed };
    return null;
  }
  private tugState(): { x: number; z: number; yaw: number; speed: number } {
    const r = this.realTug();
    if (r) return r;
    return { x: this.fx, z: this.fz, yaw: this.fyaw, speed: this.fspeed };
  }
  private atTug(): boolean { return this.realTug() !== null || this.boarding; }

  fixedUpdate(dt: number) {
    if (!this.boarding || this.game.dead) { if (this.game.dead && this.boarding) this.leaveScripted(); return; }
    const inp = this.game.input;
    this.fspeed = THREE.MathUtils.clamp(this.fspeed + inp.axis('KeyS', 'KeyW') * 5 * dt, -3, 7);
    this.fspeed -= this.fspeed * 0.25 * dt;
    this.fyaw += inp.axis('KeyA', 'KeyD') * 0.8 * dt * (Math.abs(this.fspeed) > 0.3 ? 1 : 0.2) * Math.sign(this.fspeed || 1);
    this.fx += Math.sin(this.fyaw) * this.fspeed * dt;
    this.fz += Math.cos(this.fyaw) * this.fspeed * dt;
    if (!this.game.city.isWater(this.fx, this.fz)) { this.fx -= Math.sin(this.fyaw) * this.fspeed * dt; this.fz -= Math.cos(this.fyaw) * this.fspeed * dt; this.fspeed *= 0.5; }
    if (this.tugMesh) { this.tugMesh.position.set(this.fx, SEA_Y + 0.15 + Math.sin(this.game.time * 1.1) * 0.08, this.fz); this.tugMesh.rotation.y = this.fyaw; }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.setHud(''); return; }
    if (this.running) this.game.frameBlips.push(this.blip);
    // idle bob, un-towed barges drift back to their start
    this.barges.forEach((b, i) => {
      if (i === this.active || b.done) { this.placeBarge(i, b); return; }
      b.x += (b.sx - b.x) * Math.min(1, dt * 0.25);
      b.z += (b.sz - b.z) * Math.min(1, dt * 0.25);
      this.placeBarge(i, b);
    });
    if (this.boarding && !this.realTug()) this.followHelm();
    if (this.running) this.escort(dt);
    this.offers();
  }

  private escort(dt: number) {
    this.left -= dt;
    if (this.left <= 0) { this.fail('TOW TIMED OUT'); return; }
    this.penCd -= dt; this.pileCd -= dt;
    const t = this.tugState();
    if (this.tugMesh && !this.realTug()) this.tugMesh.position.set(t.x, SEA_Y + 0.15 + Math.sin(this.game.time * 1.1) * 0.08, t.z);
    if (this.active < 0) {
      this.lamp!.visible = false; this.towline!.visible = false;
      this.setHud(`SLOW TOW - ${this.barges.filter((b) => b.done).length}/4 done - ${Math.ceil(this.left)} s left`);
      return;
    }
    const b = this.barges[this.active];
    const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
    const ax = t.x - fx * GAP, az = t.z - fz * GAP; // the leash point, 6 m astern
    const gap = Math.hypot(b.x - ax, b.z - az);
    const tooFast = Math.abs(t.speed) > MAX_SPEED;
    // tow follows only while slow and within the gap; rushing stretches the line
    const rate = tooFast ? 0.18 : 0.65;
    b.x += (ax - b.x) * Math.min(1, rate * dt);
    b.z += (az - b.z) * Math.min(1, rate * dt);
    let dy = t.yaw - b.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    b.yaw += dy * Math.min(1, dt * 0.8);
    this.placeBarge(this.active, b);
    if ((gap > GAP || tooFast) && this.penCd <= 0) {
      this.penCd = 2; this.penalties++; this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('TOW STRAINED', '-10 s - slow down and hold the gap', 2);
    }
    // towline: sagging line from stern to the barge
    const lx = (t.x + b.x) / 2, lz = (t.z + b.z) / 2;
    this.towline!.visible = true;
    this.towline!.position.set(lx, SEA_Y + 0.5 - Math.min(0.35, gap * 0.03), lz);
    this.towline!.rotation.set(0, Math.atan2(b.x - t.x, b.z - t.z), 0);
    this.towline!.scale.set(1, 1, Math.max(0.5, gap));
    this.lamp!.visible = true;
    this.glow.emissiveIntensity = 1 + Math.sin(this.game.time * 5) * 0.5;
    // piles at the quay edge
    if (this.pileCd <= 0) for (const [px, pz] of PILES) {
      if (Math.hypot(b.x - px, b.z - pz) < 3.5) {
        this.pileCd = 3;
        this.game.wanted?.addHeat?.(30);
        this.game.hud.toast('PILE STRIKE', 'Heat up - steer clear of the quay piles', 3);
        break;
      }
    }
    const remain = Math.hypot(b.tx - b.x, b.tz - b.z);
    if (remain < 5 && Math.abs(t.speed) < 2.2) { this.complete(b); return; }
    this.blip.x = b.tx; this.blip.z = b.tz;
    const warn = tooFast ? ' TOO FAST' : gap > GAP ? ' GAP TOO WIDE' : '';
    this.setHud(`TOW ${this.active + 1}/4 - ${Math.round(remain)} m to mooring - ${Math.ceil(this.left)} s${warn}`);
  }

  private setHud(s: string) {
    if (s === this.hudText || !this.hud) return;
    this.hudText = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private offers() {
    const interact = (this.game as any).interact as { offer?: (o: any) => void } | undefined;
    if (!interact?.offer || this.game.dead) return;
    const p = this.game.player;
    if (!this.running && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
      interact.offer({ id: 'tug-slowtow', x: CX, y: 1, z: CZ, r: 6, priority: 5, label: `Slow Tow - 4 barges, ${PAY.petty} dollars each`, act: () => this.start() });
      return;
    }
    if (!this.boarding && !this.realTug() && Math.hypot(p.position.x - this.fx, p.position.z - this.fz) < 6) {
      interact.offer({ id: 'tug-board', x: this.fx, y: SEA_Y + 1, z: this.fz, r: 7, priority: 5, label: 'Board the tug', act: () => this.boardScripted() });
    }
    if (this.boarding) interact.offer({ id: 'tug-leave', x: this.fx, y: SEA_Y + 1, z: this.fz, r: 7, priority: 5, vehicleOk: true, label: 'Leave the tug', act: () => this.leaveScripted() });
    if (!this.running || !this.atTug() || this.active >= 0) return;
    for (let i = 0; i < this.barges.length; i++) {
      if (this.barges[i].done) continue;
      if (Math.hypot(p.position.x - this.barges[i].x, p.position.z - this.barges[i].z) < 14) {
        interact.offer({ id: 'tug-tow-' + i, x: this.barges[i].x, y: SEA_Y + 1, z: this.barges[i].z, r: 14, priority: 5, vehicleOk: true, label: `Tow barge ${i + 1} - slow, keep 6 m astern`, act: () => this.take(i) });
        break;
      }
    }
  }

  private start() {
    if (this.running) return;
    this.running = true; this.left = ESCORT_TIME; this.active = -1; this.clean = 0; this.penalties = 0; this.penCd = 0;
    this.barges.forEach((b) => { b.done = false; b.x = b.sx; b.z = b.sz; b.yaw = -Math.PI / 2; });
    this.targetRings.forEach((h) => h.setVisible(true));
    this.game.bus.emit('mission', { kind: 'start', id: 'rust-docks-tow', text: 'Slow Tow - 4 barges to their moorings' });
    this.game.hud.toast('SLOW TOW', 'Board the tug, tow each barge slow - under 4 m/s, 6 m astern', 4);
  }

  private take(i: number) {
    if (!this.running || this.active >= 0 || this.barges[i].done) return;
    this.active = i; this.penAtStart = this.penalties;
    this.game.bus.emit('toast', { big: `TOWING BARGE ${i + 1}`, small: 'Mooring ahead - keep it slow and astern' });
  }

  private complete(b: Barge) {
    const clean = this.penalties === this.penAtStart;
    b.done = true; b.x = b.tx; b.z = b.tz;
    this.active = -1; this.towline!.visible = false;
    if (clean) this.clean++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'slow tow barge' });
    this.game.hud.toast('BARGE MOORDED', `+${PAY.petty} dollars`, 3);
    if (this.barges.every((x) => x.done)) {
      const bonus = this.clean === 4;
      if (bonus) this.game.bus.emit('cash', { amount: PAY.gig, reason: 'clean slow tow' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'rust-docks-tow' });
      this.game.hud.toast(bonus ? 'CLEAN TOW BONUS' : 'ESCORT COMPLETE', bonus ? `+${PAY.gig} dollars` : 'All 4 barges moored', 4);
      this.running = false; this.targetRings.forEach((h) => h.setVisible(false)); this.setHud('');
    }
  }

  private fail(why: string) {
    if (!this.running) return;
    this.barges.forEach((b) => { if (!b.done) { b.x = b.sx; b.z = b.sz; } });
    this.running = false; this.active = -1;
    this.targetRings.forEach((h) => h.setVisible(false));
    this.lamp!.visible = false; this.towline!.visible = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'rust-docks-tow' });
    this.game.hud.toast('TOW FAILED', why, 3);
  }

  private followHelm() {
    const p = this.game.player;
    const hx = this.fx + Math.sin(this.fyaw) * 0.5, hz = this.fz + Math.cos(this.fyaw) * 0.5;
    try { p.body.setEnabled(false); } catch { /* already off */ }
    p.body.setTranslation({ x: hx, y: SEA_Y + 1.6, z: hz }, false);
    p.position.set(hx, SEA_Y + 1.6, hz);
    p.velocity.set(0, 0, 0); p.moveSpeed = 0; p.grounded = true; p.facing = this.fyaw;
    p.mesh.visible = true; p.mesh.position.set(hx, SEA_Y + 1.6, hz); p.mesh.rotation.y = this.fyaw;
  }

  private boardScripted() {
    if (this.boarding) return;
    this.boarding = true; this.prevCamDist = this.game.camDist; this.game.camDist = 5.5; this.game.camYaw = this.fyaw + Math.PI;
    this.game.hud.toast('BULLDOG TUG', 'W/S throttle - A/D rudder - tap prompt to leave', 4);
  }
  private leaveScripted() {
    if (!this.boarding) return;
    this.boarding = false;
    try { this.game.player.body.setEnabled(true); } catch { /* already on */ }
    this.game.camDist = this.prevCamDist;
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.glow.dispose();
    this.ring.remove(); this.targetRings.forEach((h) => h.remove());
    this.hud?.remove();
    delete (this.game as any).tugEscort;
  }
}
