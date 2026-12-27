/**
 * Sunset Shore Circus (CX -66, CZ 535, beach, ground y 0).
 * One strong shape: coral and cream striped big top with a striped front
 * and flap, a turquoise ring, and a lettered neon CIRCUS sign over the flap.
 * The Tip Pot: one offer (PAY.petty) starts a 120-second show. The ring
 * calls an act; work only the called act and the pot grows, bigger each
 * clean act. One wrong act loses the whole pot and costs 10 s. Six clean
 * acts bank PAY.gig plus the pot; walking away banks the pot as built.
 * At rest only the CIRCUS sign and one small ring show.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { charge } from '../core/Wallet';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { BeltGround } from './BeltGround';

const CX = -66, CZ = 535, MAX_DIST = 300;
const SHOW_LEN = 120, BANK_AT = 6, WALK_DIST = 30;
const FLAP = { x: -66, z: 524 };
const BOOTH = { x: -66, z: 527 };
const RING = { x: -66, z: 531 };
const ACTS = [
  { id: 'trapeze', name: 'TRAPEZE', x: -73, z: 530 },
  { id: 'strongman', name: 'STRONGMAN', x: -59, z: 530 },
  { id: 'juggle', name: 'JUGGLE', x: -66, z: 527 },
  { id: 'hoop', name: 'HOOP', x: -66, z: 543 },
] as const;
const PERSON_HEX = [0xd8402f, 0x2456d6, 0xf2b705, 0x2fa84f, 0x9b30ff, 0x26c6d9, 0xe23b2e, 0xf0ead8, 0x5a2d82, 0x1f8a70];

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
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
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

export class Circus implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  static spot = [-66, 2, 522, 14, -66, 2, 535];
  private belt: BeltGround | null = null;
  private folk: Crowd | null = null;
  private disposed = false;
  private group = new THREE.Group();
  private frontGroup = new THREE.Group();
  private liveGroup = new THREE.Group();
  private frontRing!: InstHandle;
  private people!: THREE.InstancedMesh;
  private glowMat!: THREE.MeshStandardMaterial;
  private ring!: InstHandle;
  private actRing!: InstHandle;
  private hud: HTMLDivElement; private lastHud = '';
  private entered = false;
  private px = new Float32Array(44); private pz = new Float32Array(44);
  private pyaw = new Float32Array(44); private pphase = new Float32Array(44);
  private ptx = new Float32Array(44); private ptz = new Float32Array(44);
  private running = false; private timeLeft = 0; private clean = 0; private pot = 0;
  private called = -1; private callWindow = 0; private ringAngle = 0;
  private car: Vehicle | null = null;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).circus = this;
    this.group.name = 'circus';
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 19px Rajdhani,sans-serif;color:#ffe9c8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.frontGroup.name = 'circus-front'; this.liveGroup.name = 'circus-live'; this.liveGroup.visible = false;
    this.group.add(this.frontGroup, this.liveGroup);
    // At rest: only this sign and one small ring (both in frontGroup).
    props.add(this.frontGroup, 'neon', { x: CX, y: 4.9, z: 522.4, rotY: Math.PI, text: 'CIRCUS', color: 0x26c6d9 });
    this.frontRing = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0x26c6d9, owner: this.frontGroup });
    // One real car parked on the dry sand east of the flap.
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van';
    this.car = game.spawnVehicle(kind, new THREE.Vector3(-54, 0.9, 519), Math.PI / 2, 0x26c6d9);
    this.car.input.handbrake = true;
    this.buildKit();
    const rng = mulberry32(136136);
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.8 }), 44);
    this.people.name = 'circus-people'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 40; i++) {
      this.px[i] = CX + (rng() - 0.5) * 30; this.pz[i] = CZ + (rng() - 0.5) * 24;
      this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i];
      this.pyaw[i] = rng() * Math.PI * 2; this.pphase[i] = rng() * Math.PI * 2;
      this.tmp.setHex(PERSON_HEX[i % PERSON_HEX.length]); this.people.setColorAt(i, this.tmp);
    }
    // 40 trapeze, 41 juggler, 42 strongman, 43 ringmaster (pacing the ring)
    this.px[40] = -73; this.pz[40] = 530; this.pyaw[40] = Math.PI;
    this.px[41] = -66; this.pz[41] = 527; this.pyaw[41] = Math.PI;
    this.px[42] = -59; this.pz[42] = 530; this.pyaw[42] = Math.PI;
    this.px[43] = RING.x + 7.5; this.pz[43] = RING.z; this.pyaw[43] = Math.PI / 2;
    for (let i = 40; i < 44; i++) { this.ptx[i] = this.px[i]; this.ptz[i] = this.pz[i]; this.pphase[i] = rng() * 6.28; this.tmp.setHex([0x26c6d9, 0xf2b705, 0xd8402f, 0xffffff][i - 40]); this.people.setColorAt(i, this.tmp); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    this.liveGroup.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { trial: true, owner: this.people, still: (i) => i >= 40, act: (i) => (i < 40 ? (i % 3 ? 'stand' : 'talk') : i < 43 ? 'cheer' : 'talk'), look: (i) => (i < 40 ? {} : i < 42 ? { top: [0x26c6d9, 0xf2b705][i - 40], kit: true, legs: 'long', sleeves: 'none', jacket: null, hat: null, dress: false, skirt: undefined } : i === 42 ? { top: 0xd8402f, sleeves: 'none', legs: 'shorts', jacket: null, hat: null, dress: false, skirt: undefined } : { jacket: 0xb01e28, top: 0xffffff, tie: 'bow', accColor: 0x141416, bottom: 0x141416, hat: null, dress: false, skirt: undefined }) });
    this.ring = inst.add('ring', { x: RING.x, y: 0.07, z: RING.z, scale: 6.5, color: 0x26c6d9, owner: this.liveGroup });
    this.actRing = inst.add('ring', { x: FLAP.x, y: 0.08, z: FLAP.z, scale: 2.2, color: 0xffd23f, owner: this.liveGroup });
    this.actRing.setVisible(false);
    // Five more PropKit props, one line each (six with the rest sign).
    props.add(this.liveGroup, 'lamp', { x: -59, z: 524 });
    props.add(this.liveGroup, 'stall', { x: BOOTH.x, z: BOOTH.z, rotY: Math.PI, text: 'TICKETS' });
    props.add(this.liveGroup, 'tent', { x: -70, z: 543, rotY: 0.6, color: 0x9b30ff });
    props.add(this.liveGroup, 'floodlight', { x: -73, z: 524 });
    props.add(this.liveGroup, 'cones', { x: -59.5, z: 520, rotY: Math.PI / 2, color: 0xffb03a });
    game.gfx.scene.add(this.group);
    this.belt = new BeltGround(game.gfx.scene, { name: 'CIRCUS', x0: -90, x1: -42, z0: 513, z1: 561, hole: [-85, -47, 518, 552], gate: ['n', -66], path: [[-66, 505.6]], floor: 'boards', edge: 'rope', trees: [[-94, 515], [-94, 559], [-75, 565], [-87, 565]], tree: 'bush', people: [[-68, 514, 0.1], [-67, 515, -2.4], [-61, 514, -0.2], [-71, 515, 1.7]] });
  }

  dispose() {
    if (this.disposed) return; this.disposed = true;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
    this.belt?.dispose(); this.belt = null;
    this.folk?.dispose(); this.folk = null;
    this.frontRing?.remove(); this.ring.remove(); this.actRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.glowMat?.dispose();
    this.hud.remove();
    delete (this.game as any).circus;
  }

  busy() { return this.running; }
  debug() { return { active: this.running, visible: this.group.visible, clean: this.clean, pot: this.pot, timeLeft: Math.ceil(this.timeLeft), called: this.called >= 0 ? ACTS[this.called].name : '', entered: this.entered }; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    // Sand apron and turquoise ring.
    parts.push(part(new THREE.BoxGeometry(38, 0.3, 34), CX, -0.15, CZ, 0, 0, 0, 0xa8885a));
    parts.push(part(new THREE.CylinderGeometry(6.5, 6.5, 0.14, 28), RING.x, 0.07, RING.z, 0, 0, 0, 0x26c6d9));
    parts.push(part(new THREE.CylinderGeometry(5.4, 5.4, 0.12, 28), RING.x, 0.1, RING.z, 0, 0, 0x3fb8c9));
    // Striped big top.
    const seg = 14, step = (Math.PI * 2) / seg;
    for (let i = 0; i < seg; i++) {
      const wedge = new THREE.ConeGeometry(13.5, 8, 2, 1, true);
      wedge.translate(6.75, 0, 0); wedge.rotateY(-i * step); wedge.translate(CX, 4.1, CZ);
      parts.push(tint(flat(wedge), i % 2 ? 0xf2ead6 : 0xd8402f));
    }
    parts.push(part(new THREE.CylinderGeometry(0.22, 0.22, 9.8, 8), CX, 4.9, CZ, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.ConeGeometry(0.7, 1.2, 8), CX, 9.5, CZ, 0, 0, 0, 0xf2b705));
    // Striped front wall across the north side, scalloped valance, and flap.
    for (let i = 0; i < 12; i++) {
      const x = CX - 13.5 + (i + 0.5) * (27 / 12);
      parts.push(part(new THREE.BoxGeometry(2.3, 3.4, 0.14), x, 1.7, 522.4, 0, 0, 0, i % 2 ? 0xf2ead6 : 0xd8402f));
      parts.push(part(new THREE.BoxGeometry(2.3, 0.7, 0.1), x, 3.75, 522.3, 0, 0, 0, i % 2 ? 0xd8402f : 0xf2ead6));
    }
    parts.push(part(new THREE.BoxGeometry(6.5, 3.1, 0.12), FLAP.x, 1.55, 522.1, -0.28, 0, 0, 0xb8322a));
    parts.push(part(new THREE.BoxGeometry(6.9, 0.3, 0.2), FLAP.x, 3.25, 522.2, 0, 0, 0, 0xf2b705));
    for (const dx of [-13.4, 13.4]) parts.push(part(new THREE.CylinderGeometry(0.14, 0.14, 4.4, 7), CX + dx, 2.2, 522.4, 0, 0, 0, 0x8a6a3a));
    // Act stations: trapeze rig, strongman weights, hoop frame.
    for (const dx of [-2.2, 2.2]) parts.push(part(new THREE.CylinderGeometry(0.05, 0.05, 3, 6), -73 + dx, 10, 530, 0, 0, 0, 0x333333));
    parts.push(part(new THREE.BoxGeometry(5.4, 0.3, 0.3), -73, 11.4, 530, 0, 0, 0, 0x777d88));
    for (const w of [[-61, 529], [-57, 529], [-61, 533], [-57, 533]] as const) parts.push(part(new THREE.SphereGeometry(0.5, 10, 8), w[0], 0.5, w[1], 0, 0, 0, 0x3a3f4a));
    parts.push(part(new THREE.CylinderGeometry(1.1, 1.1, 0.12, 14), -66, 0.06, 543, 0, 0, 0, 0xf2b705));
    for (const dx of [-1.1, 1.1]) parts.push(part(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6), -66 + dx, 1.3, 543, 0, 0, 0, 0x555b66));
    const kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide }));
    kit.name = 'circus-kit'; kit.frustumCulled = false; this.liveGroup.add(kit);
    // One moving light: lamp bulbs + ring lamps on ONE unique emissive material.
    const glow: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 12; i++) glow.push(part(new THREE.SphereGeometry(0.16, 8, 6), CX - 12 + i * 2.2, 3.9, 522.2, 0, 0, 0, 0xffffff));
    for (let i = 0; i < 10; i++) { const a = (i / 10) * Math.PI * 2; glow.push(part(new THREE.SphereGeometry(0.18, 8, 6), RING.x + Math.sin(a) * 6.5, 0.5, RING.z + Math.cos(a) * 6.5, 0, 0, 0, 0xffffff)); }
    glow.push(part(new THREE.SphereGeometry(0.3, 10, 8), CX, 9.9, CZ, 0, 0, 0, 0xffffff));
    // Pot lamp: one bulb over the flap on the same unique emissive material.
    glow.push(part(new THREE.SphereGeometry(0.28, 10, 8), CX, 4.1, 522.6, 0, 0, 0, 0xffffff));
    const gGeo = mergeGeometries(glow, false); glow.forEach((g) => g.dispose());
    if (gGeo) {
      this.glowMat = mats.unique({ color: 0x201408, emissive: 0xffc46a, emissiveIntensity: 1 });
      const m = new THREE.Mesh(gGeo, this.glowMat); m.name = 'circus-glow'; m.castShadow = false; this.liveGroup.add(m);
    }
  }

  private place(i: number, pitch = 0, roll = 0, yOff = 0) {
    this.euler.set(pitch, this.pyaw[i], roll, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(this.px[i], yOff, this.pz[i]);
    this.scl.set(1, 1, 1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.people.setMatrixAt(i, this.mat);
  }
  private setHud(s: string) {
    if (s === this.lastHud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private callNext() {
    let n = Math.floor(Math.random() * ACTS.length);
    if (n === this.called) n = (n + 1) % ACTS.length;
    this.called = n;
    this.callWindow = Math.max(14, 22 - this.clean * 1.5);
    this.game.hud.toast('RING CALLS', ACTS[n].name);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.4, position: new THREE.Vector3(FLAP.x, 2, FLAP.z) });
  }
  private startRun() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'Tip Pot Show')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to enter the show`); return; }
    this.running = true; this.timeLeft = SHOW_LEN; this.clean = 0; this.pot = 0; this.called = -1;
    this.game.bus.emit('mission', { kind: 'start', id: 'circus-tip-pot', text: 'Work the called act - grow the tip pot' });
    this.game.hud.toast('TIP POT SHOW', 'Clean acts grow the pot - a wrong act loses it all');
    this.callNext();
  }
  private finish() {
    this.running = false; this.called = -1; this.actRing.setVisible(false); this.setHud('');
  }
  private bankSix() {
    if (!this.running) return;
    const payout = PAY.gig + this.pot;
    this.game.bus.emit('cash', { amount: payout, reason: 'Circus Tip Pot - six clean acts' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'circus-tip-pot' });
    this.game.hud.toast('SHOW STEALER!', `+${payout} dollars - six clean acts`);
    this.pot = 0; this.clean = 0; this.finish();
  }
  private walkAway() {
    // Walking away keeps what you built; only a wrong act or death loses it.
    if (!this.running) return;
    if (this.pot > 0) {
      const kept = this.pot;
      this.game.bus.emit('cash', { amount: kept, reason: 'Circus Tip Pot - walked away' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'circus-tip-pot' });
      this.game.hud.toast('POT BANKED', `+${kept} dollars kept - ${this.clean} clean acts`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'circus-tip-pot' });
      this.game.hud.toast('SHOW OVER', 'No pot to bank');
    }
    this.pot = 0; this.clean = 0; this.finish();
  }
  private loseShow() {
    if (!this.running) return;
    this.game.bus.emit('mission', { kind: 'fail', id: 'circus-tip-pot' });
    this.game.hud.toast('SHOW OVER', 'The pot is gone');
    this.pot = 0; this.clean = 0; this.finish();
  }
  private workAct(idx: number) {
    if (!this.running || this.disposed) return;
    if (idx === this.called) {
      this.clean++;
      const gain = 40 + this.clean * 20;
      this.pot += gain;
      this.game.hud.toast('CLEAN ACT!', `${ACTS[idx].name} +${gain} - pot ${this.pot} dollars (${this.clean}/6)`);
      (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactBell_heavy_002.ogg', { volume: 0.4, position: new THREE.Vector3(ACTS[idx].x, 2, ACTS[idx].z) });
      if (this.clean >= BANK_AT) this.bankSix(); else this.callNext();
    } else {
      this.pot = 0;
      this.timeLeft -= 10;
      this.game.shake += 0.05;
      this.game.hud.toast('WRONG ACT - POT LOST!', `The ring wanted ${this.called >= 0 ? ACTS[this.called].name : ''} - 10 s`);
    }
  }
  private updateCrowd(dt: number, t: number) {
    for (let i = 0; i < 40; i++) {
      const dx = this.ptx[i] - this.px[i], dz = this.ptz[i] - this.pz[i], d = Math.hypot(dx, dz);
      if (d < 0.6 || Math.random() < 0.002) {
        if (i % 4 === 3) { const a = Math.random() * Math.PI * 2; this.ptx[i] = RING.x + Math.sin(a) * 11; this.ptz[i] = RING.z + Math.cos(a) * 11; }
        else { this.ptx[i] = CX + (Math.random() - 0.5) * 30; this.ptz[i] = CZ + (Math.random() - 0.5) * 24; }
        continue;
      }
      const step = Math.min(d, 1.2 * dt);
      this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
      const want = Math.atan2(dx, dz);
      let dy = want - this.pyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.pyaw[i] += dy * Math.min(1, 4 * dt);
      this.place(i, 0, 0, Math.abs(Math.sin(t * 5 + this.pphase[i])) * 0.04);
    }
    const swing = Math.sin(t * 3.2) * 0.3;
    this.place(40, swing, 0, 2.2);
    this.place(41, 0, Math.sin(t * 2) * 0.12, 0);
    this.place(42, Math.sin(t * 2.2) > 0.7 ? -0.25 : 0, Math.sin(t * 1.1) * 0.08, 0);
    // Ringmaster paces the ring, faster as the show goes on.
    this.ringAngle += dt * (this.running ? 0.45 + this.clean * 0.18 : 0.3);
    this.px[43] = RING.x + Math.sin(this.ringAngle) * 7.5; this.pz[43] = RING.z + Math.cos(this.ringAngle) * 7.5;
    const p = this.game.player.position;
    this.pyaw[43] = Math.atan2(p.x - this.px[43], p.z - this.pz[43]);
    this.place(43, 0, Math.sin(t * 1.7) * 0.1, Math.abs(Math.sin(t * 2.4)) * 0.06);
  }
  update(dt: number) {
    this.belt?.tick(this.game);
    if (!this.running && this.belt) this.belt.root.visible = false; // ground only while a show is live
    if (dt <= 0) return;
    const g = this.game, pp = g.player.position;
    const d2 = (pp.x - CX) * (pp.x - CX) + (pp.z - CZ) * (pp.z - CZ);
    if (d2 > MAX_DIST * MAX_DIST) {
      if (this.running) this.walkAway();
      this.group.visible = false; this.setHud('');
      return;
    }
    this.group.visible = true;
    this.liveGroup.visible = this.running; // big top, ring, stations, crowd and booth appear only while a run is live
    if (!this.running) {
      this.setHud('');
      if (g.dead || g.player.vehicle) return;
      const interact = (g as any).interact;
      if (!interact?.offer) return;
      if ((pp.x - CX) * (pp.x - CX) + (pp.z - CZ) * (pp.z - CZ) < 16) {
        interact.offer({ id: 'circus-tip-pot', x: CX, y: 1, z: CZ, r: 4, priority: 6, label: `Tip Pot Show - ${PAY.petty} dollars, 6 clean acts pay ${PAY.gig}`, act: () => this.startRun() });
      }
      if ((pp.x - CX - 2.8) * (pp.x - CX - 2.8) + (pp.z - CZ) * (pp.z - CZ) < 12.25) {
        interact.offer({ id: 'circus-ticket', x: CX - 2.8, y: 1, z: CZ, r: 3.5, priority: 4, label: this.entered ? 'Circus ticket - already in' : 'Ticket - 10 dollars', act: () => { if (this.entered) return; if (charge(g, 10, 'Circus ticket')) { this.entered = true; g.hud.toast('WELCOME TO THE CIRCUS', 'Tip Pot Show at the sign'); } else g.hud.toast('NOT ENOUGH CASH', 'Ticket costs 10 dollars'); } });
      }
      return;
    }
    const cam = g.gfx.camera.position;
    const camNear = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < 180 * 180;
    this.timeLeft -= dt; this.callWindow -= dt;
    if (this.timeLeft <= 0) { this.walkAway(); return; }
    if (d2 > WALK_DIST * WALK_DIST) { this.walkAway(); return; }
    if (this.callWindow <= 0) { this.game.hud.toast('MISSED ACT!', 'The ring calls again'); this.callNext(); }
    if (this.called >= 0) {
      const a = ACTS[this.called];
      this.actRing.set(a.x, 0.08, a.z, 2.2 + Math.sin(g.time * 5) * 0.25);
      this.actRing.setColor(this.callWindow < 3 ? 0xff5040 : 0xffd23f);
      this.actRing.setVisible(true);
    }
    this.setHud(`TIP POT ${this.pot} dollars ${this.clean}/6 - ${this.called >= 0 ? ACTS[this.called].name : ''} ${Math.ceil(this.callWindow)}s - ${Math.ceil(this.timeLeft)}s`);
    if (this.glowMat) {
      const night = g.gfx.night ?? 0;
      this.glowMat.emissiveIntensity = 0.7 + night * 1.1 + 1.1 + Math.sin(g.time * 6) * 0.5 + (this.callWindow < 3 ? 0.8 : 0) + Math.min(1, this.pot / 300) * 1.2;
    }
    if (this.glowMat && camNear) this.ring.set(RING.x, 0.07, RING.z, 6.5 + Math.sin(g.time * 4) * 0.3);
    if (camNear) this.updateCrowd(dt, g.time);
    else for (let i = 0; i < 44; i++) this.place(i);
    this.people.instanceMatrix.needsUpdate = true;
    if (g.dead) { this.loseShow(); return; }
    if (g.player.vehicle) return;
    const interact = (g as any).interact;
    if (!interact?.offer) return;
    if (this.pot > 0 && (pp.x - CX) * (pp.x - CX) + (pp.z - 522.5) * (pp.z - 522.5) < 16) {
      interact.offer({ id: 'circus-bank-pot', x: CX, y: 1, z: 522.5, r: 4, priority: 7, label: `Bank the pot - keep ${this.pot} dollars`, act: () => this.walkAway() });
    }
    for (let i = 0; i < ACTS.length; i++) {
      const a = ACTS[i];
      if ((pp.x - a.x) * (pp.x - a.x) + (pp.z - a.z) * (pp.z - a.z) < 12.25) {
        interact.offer({ id: `circus-act-${a.id}`, x: a.x, y: 1, z: a.z, r: 3.5, priority: i === this.called ? 8 : 5, hold: 0.8, label: i === this.called ? `Work ${a.name} - called!` : `Work ${a.name}`, act: () => this.workAct(i) });
      }
    }
  }
}
