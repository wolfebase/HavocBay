/**
 * Slosh Run - the juice tanker. The fun is balance that argues back:
 * steering and braking make the tank slosh (G2), gusts push it sideways,
 * and past 1 the tank spills 25% of its juice. Drive a spawned tanker
 * through 5 rings in order on a free beach flat at (661, 560), 08:00-20:00.
 * Entry PAY.petty, 3 minutes. Finish pays PAY.job scaled by juice left,
 * +50% while wanted is 2 or more. Phone: the stick drives, slosh is automatic.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { crowd, type Crowd } from '../render/PeopleKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 661, CZ = 560, GY = 0, NEAR = 300;
const OPEN_H = 8, CLOSE_H = 20, RUN_TIME = 180;
const START = { x: 661, z: 588 };
const RINGS: { x: number; z: number }[] = [
  { x: 633, z: 532 }, { x: 689, z: 532 }, { x: 689, z: 588 }, { x: 633, z: 588 }, { x: 661, z: 560 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _v = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };

export class SloshRun implements System {
  static anchor = { x: CX, z: CZ, r: 60 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings: InstBatch | null = null;
  private padRing = inst.add('ring', { x: START.x, y: GY + 0.06, z: START.z, scale: 4, color: 0xff8c42, owner: null });
  private tankGroup = new THREE.Group();
  private juiceMesh: THREE.Mesh;
  private sock: THREE.Mesh;
  private folk: Crowd;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8c42', size: 10 };
  private shellMat = mats.unique({ color: 0xbfd4e0, roughness: 0.35, metalness: 0.6, transparent: true, opacity: 0.45 });
  private juiceMat = mats.unique({ color: 0xff7a1a, roughness: 0.25, emissive: 0xcc4a00, emissiveIntensity: 0.5 });

  private active = false;
  private truck: Vehicle | null = null;
  private juice = 100;
  private leanX = 0; private leanV = 0;
  private leanZ = 0; private leanVz = 0;
  private ringIdx = 0;
  private entered = false;
  private enterT = 0;
  private timeLeft = 0;
  private gustT = 6; private gust = 0; private gustDir = 1;
  private lastRingShown = -1;
  private runs = 0; private wins = 0; private spills = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sloshRun = this;
    this.group.name = 'slosh-run';
    this.dyn.name = 'slosh-run-dyn';
    this.padRing.remove();
    this.padRing = inst.add('ring', { x: START.x, y: GY + 0.06, z: START.z, scale: 4, color: 0xff8c42, owner: this.group });
    this.buildStatic();
    const shellGeo = new THREE.CylinderGeometry(1.15, 1.15, 2.8, 16);
    shellGeo.rotateZ(Math.PI / 2);
    this.geos.push(shellGeo);
    const shell = new THREE.Mesh(shellGeo, this.shellMat);
    shell.castShadow = false;
    this.juiceMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.95, 0.95, 2.55, 14), this.juiceMat);
    this.juiceMesh.geometry.rotateZ(Math.PI / 2);
    this.geos.push(this.juiceMesh.geometry);
    this.juiceMesh.castShadow = false;
    this.tankGroup.add(shell, this.juiceMesh);
    this.tankGroup.visible = false;
    this.dyn.add(this.tankGroup);
    const sockGeo = new THREE.ConeGeometry(0.55, 2.4, 8);
    sockGeo.rotateZ(Math.PI / 2);
    this.geos.push(sockGeo);
    this.sock = new THREE.Mesh(sockGeo, mats.std({ color: 0xff8c42, roughness: 0.7 }));
    this.sock.position.set(CX - 26, 5.2, CZ + 24);
    this.sock.castShadow = false;
    this.dyn.add(this.sock);
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.rings = inst.batch('ring', RINGS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 4.5, 4.5) });
    for (let i = 0; i < RINGS.length; i++) {
      _m.makeTranslation(RINGS[i].x, GY + 0.06, RINGS[i].z);
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _c.setHex(0x9aa3ab));
    }
    this.folk = crowd('casual', 4, { owner: this.group });
    for (let i = 0; i < 4; i++) this.folk.setAt(i, START.x - 7 + i * 4.6, GY, START.z + 5, Math.PI);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'slosh-run', name: 'SLOSH', glyph: 'S', bg: '#cc5a1a',
        rows: () => [
          { t: 'Slosh Run', s: this.active ? `Ring ${this.ringIdx}/5 - juice ${Math.round(this.juice)}% - ${Math.ceil(this.timeLeft)}s` : `${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty}, finish pays up to ${PAY.job}`, c: '#ff8c42' },
          { t: this.active ? 'Tanker running' : 'Drive the tanker', s: this.active ? 'Steady the slosh' : '5 rings, keep the juice in', act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('impact', (e) => {
      if (this.disposed || !this.active || !this.truck || e.vehicle !== this.truck) return;
      if (e.force < this.truck.spec.mass * 35) return;
      this.leanV += (Math.random() < 0.5 ? -1 : 1) * 0.9;
      this.leanVz += (Math.random() < 0.5 ? -1 : 1) * 0.9;
      this.game.hud.toast('CRASH!', 'The juice sloshes');
    });
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }
  start() { this.begin(); }
  stop(ok = false, why = '') { this.end(ok, why); }
  cancel() { this.end(false, 'Run called off'); }
  abort() { this.end(false, 'Run called off'); }

  debug() {
    return {
      active: this.active, visible: this.group.visible, rings: this.ringIdx,
      juice: Math.round(this.juice), timeLeft: this.active ? Math.ceil(this.timeLeft) : 0,
      lean: Math.round(Math.max(Math.abs(this.leanX), Math.abs(this.leanZ)) * 100) / 100,
      hoursOpen: this.hoursOpen(), runs: this.runs, wins: this.wins, spills: this.spills,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private canSpawn() { return typeof (this.game as any).spawnVehicle === 'function' && 'truck' in VEHICLE_SPECS; }

  private part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
    if (!g) return;
    g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz);
    g.translate(x, y, z);
    this.buildParts.push(tint(flat(g), hex));
  }
  private buildParts: THREE.BufferGeometry[] = [];
  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group) {
    const valid = parts.filter((g) => !!g && !!g.getAttribute?.('position'));
    if (!valid.length) return;
    const merged = mergeGeometries(valid, false);
    valid.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildStatic() {
    // Tank farm: three horizontal tanks on saddles, pipes, depot shed.
    for (let i = 0; i < 3; i++) {
      this.part(new THREE.CylinderGeometry(1.5, 1.5, 5.4, 14), CX - 24 + i * 4.4, GY + 1.7, CZ - 24, i === 1 ? 0xe8e8e8 : 0x9aa3ab, 0, 0, Math.PI / 2);
      this.part(new THREE.BoxGeometry(1.2, 1.6, 1.2), CX - 24 + i * 4.4 - 1.8, GY + 0.8, CZ - 24, 0x39434e);
      this.part(new THREE.BoxGeometry(1.2, 1.6, 1.2), CX - 24 + i * 4.4 + 1.8, GY + 0.8, CZ - 24, 0x39434e);
    }
    this.part(new THREE.BoxGeometry(16, 0.4, 0.5), CX - 19.6, GY + 3.6, CZ - 24, 0x39434e);
    this.part(new THREE.BoxGeometry(7, 3.4, 4.4), CX + 26, GY + 1.7, CZ + 22, 0xb05a1d);
    this.part(new THREE.BoxGeometry(7.6, 0.3, 5), CX + 26, GY + 3.55, CZ + 22, 0x39434e);
    this.part(new THREE.BoxGeometry(0.5, 3.4, 4.4), CX + 26, GY + 1.7, CZ + 22, 0x2e343b);
    // Start pad: painted apron, wind-sock pole, kerb posts.
    this.part(new THREE.BoxGeometry(14, 0.12, 14), START.x, GY + 0.06, START.z, 0x5a6670);
    this.part(new THREE.CylinderGeometry(0.14, 0.14, 5.4, 8), CX - 26, GY + 2.7, CZ + 24, 0x8a8f96);
    for (let i = 0; i < 4; i++) this.part(new THREE.BoxGeometry(0.5, 0.9, 0.5), CX - 26 + i * 0.01, GY + 0.45, CZ + 24, 0xff8c42);
    this.merge(this.buildParts, mats.std({ vertexColors: true, roughness: 0.85 }), this.group);
    props.add(this.group, 'gantry', { x: START.x, z: START.z + 7, rotY: 0, text: 'SLOSH RUN', color: 0xff8c42 });
    props.add(this.group, 'stall', { x: CX + 20, z: CZ + 26, rotY: -0.4, text: 'JUICE DEPOT', color: 0xcc5a1a });
    props.add(this.group, 'neon', { x: CX + 26, y: 4.2, z: CZ + 19.6, text: 'SLOSH\nRUN', color: 0xff8c42 });
    props.add(this.group, 'crates', { x: CX + 22, z: CZ + 18, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'barrels', { x: CX - 22, z: CZ + 20, rotY: 0.2, color: 0xcc5a1a });
    props.add(this.group, 'lamp', { x: CX - 26, z: CZ + 28 });
    props.add(this.group, 'floodlight', { x: CX + 26, z: CZ + 26, rotY: -Math.PI / 2, color: 0xfff2c0 });
    props.add(this.group, 'cones', { x: CX - 6, z: CZ + 24, color: 0xff8c42 });
  }

  private begin() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('SLOSH RUN CLOSED', `Tankers run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('GET OUT FIRST', 'Leave your vehicle at the pad'); return; }
    if (!this.canSpawn()) { this.game.hud.toast('NO TANKER', 'No tanker is available here'); return; }
    if (!charge(this.game, PAY.petty, 'slosh run entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    try { this.truck = this.game.spawnVehicle('truck', new THREE.Vector3(START.x, GY + 0.9, START.z), 0, 0xd8680f); } catch { this.truck = null; }
    if (!this.truck) return;
    this.truck.input.handbrake = true;
    this.active = true; this.runs++;
    this.entered = false; this.enterT = 15;
    this.juice = 100; this.leanX = 0; this.leanV = 0; this.leanZ = 0; this.leanVz = 0;
    this.ringIdx = 0; this.timeLeft = RUN_TIME; this.gustT = 5; this.gust = 0;
    this.lastRingShown = -1;
    this.tankGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'slosh-run', text: 'Drive the tanker, keep the juice in' });
    this.game.hud.toast('SLOSH RUN', `Get in the tanker - ring 1 of ${RINGS.length}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) });
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (ok) {
      this.wins++;
      const hot = this.game.wanted.level >= 2;
      const pay = Math.max(1, Math.round(PAY.job * (this.juice / 100) * (hot ? 1.5 : 1)));
      this.game.bus.emit('cash', { amount: pay, reason: 'slosh run' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'slosh-run' });
      this.game.hud.toast('SLOSH RUN COMPLETE', `+${pay} dollars${hot ? ' - the cops let it slide' : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'slosh-run' });
      if (why) this.game.hud.toast('SLOSH RUN OVER', why);
    }
    this.removeTruck();
  }

  private removeTruck() {
    this.tankGroup.visible = false;
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) this.game.removeVehicle(this.truck);
    this.truck = null;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private refreshRings() {
    if (!this.rings || this.lastRingShown === this.ringIdx) return;
    this.lastRingShown = this.ringIdx;
    for (let i = 0; i < RINGS.length; i++) this.rings.setColorAt(i, _c.setHex(i < this.ringIdx ? 0x3cdc5a : i === this.ringIdx ? 0xffd23f : 0x9aa3ab));
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.dyn.visible = this.group.visible;
    if (!this.active) {
      this.setHud('');
      const p = this.game.player.position;
      if (this.group.visible && !this.game.player.vehicle && !this.game.dead
        && (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'slosh-run-start', x: START.x, y: 1, z: START.z, r: 6, priority: 3,
          label: `Play SLOSH RUN - ${PAY.petty} dollars`, act: () => this.begin(),
        });
        this.game.frameBlips.push(this.blip);
      }
      return;
    }
    const v = this.game.player.vehicle;
    if (!this.truck || this.truck.destroyed) { this.end(false, 'The tanker vanished'); return; }
    if (v === this.truck) this.entered = true;
    else if (this.entered) { this.end(false, 'You left the tanker'); return; }
    else { this.enterT -= d; if (this.enterT <= 0) { this.end(false, 'Get in the tanker'); return; } }
    if (this.game.dead) { this.end(false, 'You went down'); return; }
    this.game.frameBlips.push(this.blip);
    // Slosh: steering drives the tank sideways; throttle surge pushes it forward.
    this.gustT -= d;
    if (this.gustT <= 0) { this.gust = 1.6; this.gustDir = Math.random() < 0.5 ? -1 : 1; this.gustT = 7 + Math.random() * 6; }
    else if (this.gust > 0) this.gust -= d * 0.8;
    const speed = Math.abs(this.truck.speed);
    this.leanV += (this.truck.input.steer * speed * 0.55 + this.gustDir * Math.max(0, this.gust) * 0.9 - this.leanX * 7 - this.leanV * 2.2) * d;
    this.leanZ += (0 - this.leanZ * 5 - this.leanVz * 2) * d;
    this.leanVz += (-this.truck.input.throttle * speed * 0.06 - this.leanVz * 2) * d;
    this.leanX += this.leanV * d;
    if (Math.abs(this.leanX) > 1 || Math.abs(this.leanZ) > 1) {
      this.juice = Math.max(0, this.juice - 25);
      this.spills++;
      this.leanX = 0; this.leanV = 0; this.leanZ = 0; this.leanVz = 0;
      this.game.hud.toast('SPILL!', `${Math.round(this.juice)}% juice left`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.55, position: _v.copy(this.truck.position) });
      if (this.juice <= 0) { this.end(false, 'The tank ran dry'); return; }
    }
    // Rings, in order.
    const p = this.truck.position;
    const r = RINGS[this.ringIdx];
    if ((p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 4.5 * 4.5) {
      this.ringIdx++;
      this.folk.act(-1, 'cheer');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/impactBell_heavy_002.ogg', { volume: 0.5, position: _v.copy(p) });
      if (this.ringIdx >= RINGS.length) { this.end(true, ''); return; }
      this.refreshRings();
    }
    if (this.entered) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.end(false, 'Out of time - the juice went warm'); return; }
    }
    this.setHud(this.entered
      ? `SLOSH RING ${this.ringIdx + 1}/${RINGS.length} - JUICE ${Math.round(this.juice)}% - ${Math.ceil(this.timeLeft)}s${this.gust > 0 ? ' - GUST!' : ''}`
      : `GET IN THE TANKER - ${Math.ceil(this.enterT)}s`);
    if (this.group.visible) {
      this.tankGroup.position.set(p.x, GY + 3.1, p.z);
      this.tankGroup.rotation.z = -this.leanX * 0.65;
      this.tankGroup.rotation.x = this.leanZ * 0.65;
      const frac = Math.max(0.05, this.juice / 100);
      this.juiceMesh.scale.x = frac;
      this.juiceMesh.position.x = -(1 - frac) * 1.28;
      this.sock.rotation.y = this.gust > 0 ? this.gustDir * 0.6 : Math.sin(this.game.time * 0.4) * 0.3;
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.removeTruck();
    this.folk.dispose();
    this.rings?.dispose();
    this.padRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.shellMat.dispose();
    this.juiceMat.dispose();
    this.hud?.remove();
    delete (this.game as any).sloshRun;
  }
}
