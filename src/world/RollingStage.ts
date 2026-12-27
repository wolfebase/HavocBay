/**
 * S370 - The Rolling Stage. A mobile open-air theatre based at (123, -205) by
 * day; every evening 18:00-22:00 it sets itself down on one of four plazas,
 * rotates by in-game day. 16 x 10 m stage with canvas roof, 80 instanced
 * seats, 2 speaker towers, 6 performers and a 60-person instanced crowd.
 * One merged kit mesh + one seats InstancedMesh + one people InstancedMesh
 * (crowd + performers) + one pooled lamp: 4 draws, no per-frame allocation.
 * Perform: 10 dollars, 3-minute timing-bar show, 8 green hits pays 150-300
 * plus a 10-dollar tip per good hit. Tip jar: 5-dollar programme heals 10.
 * Usher shift: seat 6 latecomers in order, 5 minutes, pays 80-150.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const BASE = { x: -356, z: -560 }; // packed away by day; before, it stood inside the department store
const PLAZAS = [
  { x: 522, z: 330, name: 'East Lawn' }, // near.mjs fit 28 x 28; the old three stood on streets and between the containers
  { x: -518, z: 468, name: 'South Quay' },
  { x: -236, z: -562, name: 'North Meadow' },
  { x: 324, z: -627, name: 'North Field' },
];
const MAX_DIST = 600;
const CROWD = 60, PERFORMERS = 6, PEOPLE = CROWD + PERFORMERS;
const SEATS = 80;
const SHIRTS = [0xd8402f, 0x2456d6, 0xf2b705, 0x2fa84f, 0x9b30ff, 0x26c6d9, 0xe8e2d0, 0x5a2d82];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  geo.rotateX(rx); geo.rotateY(ry); geo.rotateZ(rz); geo.translate(x, y, z);
  parts.push(tint(flat(geo), hex));
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CapsuleGeometry(0.24, 0.55, 4, 8); torso.translate(0, 1.05, 0);
  parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 1.62, 0);
  parts.push(tint(flat(head), 0xf0c8a0));
  const cap = new THREE.ConeGeometry(0.2, 0.22, 9); cap.translate(0, 1.78, 0);
  parts.push(tint(flat(cap), 0xd8402f));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.09, 0.09, 0.55, 6); leg.translate(s * 0.11, 0.28, 0);
    parts.push(tint(flat(leg), 0x2456d6));
  }
  return mergeGeometries(parts, false)!;
}
function seatGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const seat = new THREE.BoxGeometry(0.85, 0.12, 0.8); seat.translate(0, 0.5, 0);
  parts.push(tint(flat(seat), 0xc23a3a));
  const back = new THREE.BoxGeometry(0.85, 0.9, 0.12); back.translate(0, 0.95, -0.38); back.rotateX(-0.12);
  parts.push(tint(flat(back), 0x8f2a2a));
  for (const s of [-1, 1]) {
    const leg = new THREE.BoxGeometry(0.09, 0.5, 0.09); leg.translate(s * 0.34, 0.25, 0.3);
    parts.push(tint(flat(leg), 0x3a3f4a));
    const leg2 = new THREE.BoxGeometry(0.09, 0.5, 0.09); leg2.translate(s * 0.34, 0.25, -0.3);
    parts.push(tint(flat(leg2), 0x3a3f4a));
  }
  return mergeGeometries(parts, false)!;
}
const USHER_SPOTS: { x: number; z: number }[] = [
  { x: -6, z: 6 }, { x: 6, z: 6 }, { x: -3, z: 9 }, { x: 3, z: 9 }, { x: 0, z: 12 }, { x: -5, z: 12 },
];

export class RollingStage implements System {
  static anchor = { x: PLAZAS[0].x, z: PLAZAS[0].z, r: 40 };
  busy() { return this.mode !== 'none'; }
  stop() { if (this.mode !== 'none') this.endMode('Show called off', 0); }
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private group = new THREE.Group();
  private kit!: THREE.Mesh;
  private seats!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private lamp!: THREE.PointLight;
  private base = 0.18;
  private hint: HTMLDivElement; private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private px = new Float32Array(PEOPLE); private pz = new Float32Array(PEOPLE);
  private pyaw = new Float32Array(PEOPLE); private pphase = new Float32Array(PEOPLE);
  private ptx = new Float32Array(PEOPLE); private ptz = new Float32Array(PEOPLE);
  private applause = 0;
  private site = { ...PLAZAS[0] };
  private dayCount = 0; private lastTod = 0;
  private wasVisible = false; private announced = false;
  private mode: 'none' | 'perform' | 'usher' = 'none';
  private modeT = 0; private hold = 0; private nextIdx = 0; private hits = 0; private misses = 0;
  private barPhase = 0; private barDir = 1; private perfPaid = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rollingStage = this;
    try { const y = game.city.heightAt(BASE.x, BASE.z); if (Number.isFinite(y)) this.base = y; } catch { /* flat */ }
    this.lastTod = game.gfx.timeOfDay;
    const rng = mulberry32(370370);
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(10,12,20,.72);border:2px solid #f2b705;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    this.buildKit();
    this.buildSeats();
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), PEOPLE);
    this.people.name = 'rollingstage-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < CROWD; i++) {
      this.px[i] = (rng() - 0.5) * 26; this.pz[i] = 4 + rng() * 12;
      this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i];
      this.pyaw[i] = Math.PI; this.pphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(SHIRTS[i % SHIRTS.length]); this.people.setColorAt(i, this.tmp);
    }
    // Performers on stage (local z -6, facing the audience at +z).
    for (let i = 0; i < PERFORMERS; i++) {
      const idx = CROWD + i;
      this.px[idx] = -5 + i * 2; this.pz[idx] = -6 + (i % 2) * 1.2;
      this.ptx[idx] = this.px[idx]; this.ptz[idx] = this.pz[idx];
      this.pyaw[idx] = 0; this.pphase[idx] = rng() * Math.PI * 2;
      this.tmp.setHex([0xf2b705, 0x26c6d9, 0xd8402f, 0x9b30ff, 0x2fa84f, 0xff8c1a][i]); this.people.setColorAt(idx, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.people, still: () => true, act: (i) => (i >= CROWD ? 'dance' : i % 5 === 2 ? 'sitTalk' : 'sit') });
    this.lamp = new THREE.PointLight(0xffd9a0, 0, 80, 1.6);
    this.lamp.position.set(0, 6, -4); this.group.add(this.lamp);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  debug() {
    return {
      active: this.isEvening(), visible: this.group.visible, plaza: this.site.name, plazaIndex: PLAZAS.indexOf(this.site),
      crowd: CROWD, performers: PERFORMERS, seats: SEATS, mode: this.mode, hits: this.hits,
      misses: this.misses, tod: +this.game.gfx.timeOfDay.toFixed(3),
    };
  }
  private isEvening(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 22; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Ground mat + stage deck (16 x 6) at the north end.
    part(parts, new THREE.BoxGeometry(26, 0.14, 20), 0x6b5a44, 0, 0.07, 4);
    part(parts, new THREE.BoxGeometry(16, 0.7, 6), 0x8a6a3a, 0, 0.35, -6);
    part(parts, new THREE.BoxGeometry(16, 0.12, 6), 0x9c7a44, 0, 0.75, -6);
    part(parts, new THREE.BoxGeometry(17.2, 0.5, 0.4), 0x5a2d82, 0, 0.6, -3.1);
    // Backdrop + side curtains.
    part(parts, new THREE.BoxGeometry(13, 5.4, 0.15), 0x1e2a4a, 0, 3.4, -8.8);
    part(parts, new THREE.BoxGeometry(13, 1.1, 0.06), 0xf2b705, 0, 5.6, -8.72);
    for (const s of [-1, 1]) part(parts, new THREE.BoxGeometry(2.2, 5.6, 0.15), 0xd8402f, s * 7.6, 3.5, -8.7);
    // Roof poles + striped canvas roof (gable: two sloped panels).
    for (const x of [-8, -4, 4, 8]) for (const z of [-8.6, -3.4])
      part(parts, new THREE.CylinderGeometry(0.12, 0.12, 5.8, 7), 0x777d88, x, 2.9, z);
    for (let i = 0; i < 8; i++) {
      const x = -8.5 + i * 2.43;
      part(parts, new THREE.BoxGeometry(2.3, 0.1, 3.4), i % 2 ? 0xf2ead6 : 0xd8402f, x, 6.15, -6.2, -0.28, 0, 0);
      part(parts, new THREE.BoxGeometry(2.3, 0.1, 3.4), i % 2 ? 0xf2ead6 : 0xd8402f, x, 6.15, -5.8, 0.28, 0, 0);
    }
    part(parts, new THREE.CylinderGeometry(0.09, 0.09, 17.4, 6), 0x555b66, 0, 6.45, -6, 0, 0, Math.PI / 2);
    // Speaker towers.
    for (const s of [-1, 1]) {
      part(parts, new THREE.BoxGeometry(0.9, 5.6, 0.7), 0x23262e, s * 9.4, 2.8, -3);
      for (let j = 0; j < 3; j++) part(parts, new THREE.CylinderGeometry(0.32, 0.32, 0.12, 12), 0x111111, s * 9.4, 1.4 + j * 1.5, -2.62, Math.PI / 2);
      part(parts, new THREE.CylinderGeometry(0.08, 0.08, 1.2, 6), 0x777d88, s * 9.4, 6.2, -3);
    }
    // Tip jar + programme stand, front row banner, string bulbs.
    part(parts, new THREE.CylinderGeometry(0.35, 0.4, 0.9, 10), 0x2ec4ff, 6, 0.45, -2);
    part(parts, new THREE.BoxGeometry(1.2, 0.7, 0.8), 0x9c7a44, 6, 0.35, -1.2);
    part(parts, new THREE.BoxGeometry(4, 0.6, 0.12), 0xf2b705, 0, 1.1, 1.6);
    for (let i = 0; i < 12; i++) {
      const t = i / 11;
      part(parts, new THREE.SphereGeometry(0.13, 7, 6), SHIRTS[i % SHIRTS.length], -8 + t * 16, 5.6 - Math.sin(t * Math.PI) * 0.7, -3.2);
    }
    // Parked trailer at the base (visible when folded by day).
    part(parts, new THREE.BoxGeometry(8, 0.5, 3.4), 0x8a2f22, 0, 0.6, 11.5);
    for (const wx of [-2.6, 2.6]) part(parts, new THREE.CylinderGeometry(0.55, 0.55, 0.4, 12), 0x15181d, wx, 0.55, 13.2, Math.PI / 2);
    part(parts, new THREE.BoxGeometry(7.6, 0.5, 3.1), 0xf2ead6, 0, 1.1, 11.5);
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
    this.kit.name = 'rollingstage-kit'; this.kit.frustumCulled = false;
    this.group.add(this.kit);
  }

  private buildSeats() {
    this.seats = new THREE.InstancedMesh(seatGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), SEATS);
    this.seats.name = 'rollingstage-seats'; this.seats.frustumCulled = false;
    let idx = 0;
    for (let row = 0; row < 8 && idx < SEATS; row++) {
      for (let col = 0; col < 10 && idx < SEATS; col++) {
        const x = -7.5 + col * 1.67, z = 1.5 + row * 1.35;
        this.euler.set(0, Math.PI, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
        this.pos.set(x, 0.15, z); this.scl.set(1, 1, 1);
        this.mat.compose(this.pos, this.quat, this.scl);
        this.seats.setMatrixAt(idx++, this.mat);
      }
    }
    this.seats.instanceMatrix.needsUpdate = true;
    this.group.add(this.seats);
  }

  private place(i: number, pitch = 0, roll = 0, yOff = 0) {
    this.euler.set(pitch, this.pyaw[i], roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.px[i], this.base + (i < CROWD ? 0.15 : 0.81) + yOff, this.pz[i]); // the band on the deck, not in it
    this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.people.setMatrixAt(i, this.mat);
  }
  private setHint(text: string) { if (text === this.lastHint) return; this.lastHint = text; this.hint.textContent = text; this.hint.style.opacity = text ? '1' : '0'; }
  private setHud(text: string) {
    this.hudT -= 1 / 60;
    if (text !== this.lastHud || this.hudT <= 0) { this.lastHud = text; this.hudT = 0.12; this.hud.textContent = text; this.hud.style.opacity = text ? '1' : '0'; }
  }
  private charge(cost: number, what: string): boolean {
    if (this.game.player.cash < cost) { this.game.bus.emit('toast', { big: 'NOT ENOUGH CASH', small: `${what} costs ${cost} dollars` }); return false; }
    this.game.bus.emit('cash', { amount: -cost, reason: what });
    return true;
  }
  private endMode(reason: string, pay: number) {
    this.mode = 'none'; this.hold = 0; this.nextIdx = 0; this.hits = 0; this.misses = 0;
    if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'Rolling Stage' });
    this.game.bus.emit('toast', { big: reason, small: pay > 0 ? `+${pay} dollars` : 'No pay' });
    this.game.bus.emit('mission', { kind: pay > 0 ? 'pass' : 'fail', id: 'rolling-stage', text: reason });
    this.setHud('');
  }
  dispose() { this.stop(); this.folk?.dispose(); this.hint.remove(); this.hud.remove(); this.group.removeFromParent(); this.group.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); }
  private local() {
    const p = this.game.player.position;
    return { dx: p.x - this.group.position.x, dz: p.z - this.group.position.z };
  }

  private updatePerform(dt: number) {
    this.modeT += dt;
    if (this.modeT >= 180) { this.endMode('The crowd drifts home', 0); return; }
    if ((this.applause -= dt) > 0) { this.setHud(`PERFORMANCE ${this.hits}/8 - tips ${this.perfPaid} dollars\nApplause - get ready for the next number`); return; }
    this.barPhase += this.barDir * dt * 0.8; // the green lasts 0.3 s; it was 0.11 s
    if (this.barPhase > 1) { this.barPhase = 1; this.barDir = -1; }
    if (this.barPhase < 0) { this.barPhase = 0; this.barDir = 1; }
    const inGreen = this.barPhase >= 0.38 && this.barPhase <= 0.62;
    if (this.game.input.pressed('KeyE')) {
      if (inGreen) {
        this.hits++; this.perfPaid += 10; this.applause = 4.5; this.barPhase = 0; this.barDir = 1;
        this.game.bus.emit('cash', { amount: 10, reason: 'Rolling Stage tip' });
        this.game.shake += 0.02;
        this.game.bus.emit('toast', { big: `TIP! ${this.hits}/8`, small: '+10 dollars from the crowd' });
        if (this.hits >= 8) { this.endMode('STANDING OVATION!', 150 + Math.floor(Math.random() * 151)); return; }
      } else {
        this.misses++;
        this.game.bus.emit('toast', { big: 'OFF BEAT!', small: `${this.misses}/3 misses - hit E in the green zone` });
        if (this.misses >= 3) { this.endMode('The crowd loses interest', 0); return; }
      }
    }
    const bar = '#'.repeat(Math.round(this.barPhase * 20)).padEnd(20, '-');
    this.setHud(`PERFORMANCE ${this.hits}/8 - tips ${this.perfPaid} dollars\n[${bar}] green 38-62% - press E in the zone\n${Math.ceil(180 - this.modeT)}s left`);
  }

  private updateUsher(dt: number) {
    this.modeT += dt;
    if (this.modeT >= 300 || this.game.player.vehicle || this.game.dead) { this.endMode('Shift over', 0); return; }
    const spot = USHER_SPOTS[this.nextIdx];
    const l = this.local();
    const near = Math.hypot(l.dx - spot.x, l.dz - spot.z) < 3.2;
    if (near && this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= 2) {
        this.hold = 0; this.nextIdx++;
        this.game.bus.emit('toast', { big: `SEATED ${this.nextIdx}/6`, small: spot.x < 0 ? 'Left block' : spot.x > 0 ? 'Right block' : 'Centre row' });
        if (this.nextIdx >= USHER_SPOTS.length) { this.endMode('USHER SHIFT DONE!', 80 + Math.floor(Math.random() * 71)); return; }
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.setHud(`USHER ${this.nextIdx}/6 - seat the latecomer at (${spot.x}, ${spot.z})\nHold E ${this.hold.toFixed(1)}/2.0s`);
    this.game.frameBlips.push({ x: this.group.position.x + spot.x, z: this.group.position.z + spot.z, color: '#f2b705', size: 1.8 });
  }

  private updatePeople(dt: number, t: number, active: boolean) {
    if (!active) { for (let i = 0; i < PEOPLE; i++) this.place(i); return; }
    const real = !!this.folk?.ready;
    for (let i = 0; i < CROWD; i++) {
      if (real) { // real people have a chair each; the spot is where their feet are, 0.42 m in front of it
        const k = Math.floor(i * SEATS / CROWD); this.px[i] = -7.5 + (k % 10) * 1.67; this.pz[i] = 1.5 + Math.floor(k / 10) * 1.35 - 0.42; this.pyaw[i] = Math.PI; this.place(i, 0, 0, 0.04); continue;
      }
      const dx = this.ptx[i] - this.px[i], dz = this.ptz[i] - this.pz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || Math.random() < 0.0015) {
        const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 11;
        this.ptx[i] = Math.cos(a) * Math.min(11, r); this.ptz[i] = 2 + Math.random() * 12;
        continue;
      }
      const step = Math.min(d, 1.3 * dt);
      this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz);
      let dy = want - this.pyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.pyaw[i] += dy * Math.min(1, 4 * dt);
      this.place(i, 0, 0, Math.abs(Math.sin(t * 3 + this.pphase[i])) * 0.03);
    }
    // Performers dance on stage.
    for (let i = 0; i < PERFORMERS; i++) {
      const idx = CROWD + i;
      this.px[idx] = -5 + i * 2 + Math.sin(t * 1.6 + this.pphase[idx]) * 0.5;
      this.pz[idx] = -6 + (i % 2) * 1.2 + Math.cos(t * 1.3 + this.pphase[idx]) * 0.3;
      this.pyaw[idx] = Math.sin(t * 0.8 + this.pphase[idx]) * 0.4;
      this.place(idx, 0, Math.sin(t * 2.4 + this.pphase[idx]) * 0.12, Math.abs(Math.sin(t * 2.6 + this.pphase[idx])) * 0.14);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    if (this.lastTod > tod + 12) this.dayCount++;
    this.lastTod = tod;
    const evening = this.isEvening();
    if (evening) this.site = PLAZAS[this.dayCount % PLAZAS.length];
    const target = evening ? this.site : BASE;
    const near = Math.hypot(p.x - target.x, p.z - target.z) <= MAX_DIST;
    if (this.wasVisible !== near) { this.wasVisible = near; this.group.visible = near; if (!near) this.setHint(''); }
    if (!this.wasVisible) { if (this.mode !== 'none') this.endMode('Left the stage', 0); this.setHud(''); return; }
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE ROLLING STAGE', small: evening ? `${this.site.name} - 18:00-22:00, all welcome` : 'Packed away at the depot until dusk' }); }
    this.group.position.set(target.x, 0, target.z);
    // Unfold 18:00-19:00, full 19:00-21:00, pack 21:00-22:00 (one game hour = 60 s real).
    let rise = 0;
    if (tod >= 18 && tod < 19) rise = tod - 18;
    else if (tod >= 19 && tod < 21) rise = 1;
    else if (tod >= 21 && tod < 22) rise = 22 - tod;
    else rise = 0.12;
    this.kit.position.y = -1.6 * (1 - rise);
    this.seats.visible = evening && rise > 0.5;
    this.people.visible = evening && rise > 0.5;
    this.lamp.intensity = evening ? g.gfx.night * 60 * rise : 0;
    if (evening && rise > 0.5) this.game.frameBlips.push({ x: target.x, z: target.z, color: '#f2b705', size: 2.4 });
    if (this.mode === 'perform') this.updatePerform(dt);
    else if (this.mode === 'usher') this.updateUsher(dt);
    this.updatePeople(dt, g.time, evening && rise > 0.5);
    if (g.player.vehicle || g.dead || this.mode !== 'none' || !evening || rise <= 0.5) { if (this.mode === 'none') this.setHint(''); return; }
    const l = this.local();
    const dStage = Math.hypot(l.dx, l.dz + 2), dJar = Math.hypot(l.dx - 6, l.dz + 2), dFront = Math.hypot(l.dx, l.dz - 2);
    this.setHint('');
    const o = this.group.position, offer = (id: string, dx: number, dz: number, r: number, label: string, act: () => void) => (g as any).interact?.offer?.({ id: 'rolling-' + id, x: o.x + dx, y: this.base + 1.2, z: o.z + dz, r, priority: 4, label, act });
    if (dStage < 4.5) offer('perform', 0, -2, 4.5, 'Perform on the stage for 10 dollars - 3 min, 8 green hits', () => {
      if (!this.charge(10, 'Rolling Stage performance')) return;
      g.bus.emit('mission', { kind: 'start', id: 'rolling-stage', text: 'Perform: 8 green hits' });
      this.mode = 'perform'; this.modeT = 0; this.hits = 0; this.misses = 0; this.perfPaid = 0; this.barPhase = 0; this.barDir = 1; this.applause = 0;
      g.bus.emit('toast', { big: 'YOU ARE ON!', small: 'Press E when the bar is in the green' });
    });
    else if (dJar < 3.2) offer('jar', 6, -2, 3.2, 'Buy a programme - 5 dollars, +10 HP', () => {
      if (!this.charge(5, 'Stage programme')) return;
      g.player.health = Math.min(g.player.health + 10, 100);
      g.bus.emit('toast', { big: 'PROGRAMME!', small: 'Nice souvenir - +10 HP' });
    });
    else if (dFront < 3.5) offer('usher', 0, 2, 3.5, 'Start an usher shift - 5 min, seat 6 latecomers', () => {
      g.bus.emit('mission', { kind: 'start', id: 'rolling-stage', text: 'Usher shift: seat 6 latecomers' });
      this.mode = 'usher'; this.modeT = 0; this.hold = 0; this.nextIdx = 0;
      g.bus.emit('toast', { big: 'USHER SHIFT', small: 'Follow the gold blip, hold E at each spot' });
    });
  }
}
