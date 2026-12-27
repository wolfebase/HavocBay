/**
 * S1424 - Canal Kayak Rescue: the current rescues or drowns.
 * At the launch dock (-116, -352), 10:00-18:00, on foot: launch a 3-minute
 * rescue over 5 stranded peds in the storm canal (z = -287). The player rides
 * the kayak (position pinned to it, like WakeBalanceRide); the current is
 * sampled at 1 Hz and pushes east plus sideways on every bend, so paddle
 * offers (and A/D + W/S) steer against the flow. Lean builds with the cross
 * current - past 1 the kayak capsizes (-10 s, back upstream). A rescue pays
 * PAY.petty; all 5 pays PAY.gig. Boats (game.feature('Boats')) is probed for
 * its water APIs, but the canal trough is dry (city.waterLevel returns null),
 * so a local water strip at y -4.7 is the fallback surface.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -116, CZ = -352;          // launch dock (show spot; was -123, -328, on street z = -328)
const CANAL_Z = -287;
const WATER_Y = -4.7;                // local strip over the dry trough floor (-5)
const NEAR = 280;
const DURATION = 180;
const OPEN_H = 10, CLOSE_H = 18;
const PENALTY = 10;
const RESCUE_R = 4.5;
const COOLDOWN = 20;
const X_MIN = -190, X_MAX = -50, Z_MIN = -300, Z_MAX = -274;
const START_X = -178, START_Z = -287;
const TARGETS: readonly (readonly [number, number])[] = [
  [-172, -292], [-158, -281], [-138, -295], [-118, -280], [-98, -293],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return tint(n, hex);
}
function angDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

interface Stranded { x: number; z: number; done: boolean; model: CharacterModel }

export class CanalKayakRescue implements System {
  static anchor = { x: CX, z: CZ, r: 130 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private rings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff8a5a', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private runT = 0;
  private pollT = 0;
  private cooldown = 0;
  private capsizes = 0;
  private wins = 0;
  private rescued = 0;
  private kx = START_X; private kz = START_Z; private heading = Math.PI / 2;
  private surge = 2; private lean = 0; private leanV = 0; private grace = 0;
  private paddleAnim = 0;
  private curX = 1.8; private curZ = 0;
  private kayak: THREE.Group | null = null;
  private paddle: THREE.Mesh | null = null;
  private peds: Stranded[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).canalKayakRescue = this;
    this.group.name = 'canal-kayak-rescue';
    this.dyn.name = 'canal-kayak-rescue-dyn';
    this.buildStatic();
    this.buildKayak();
    this.buildPeds();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    for (let i = 0; i < TARGETS.length; i++) {
      const h = inst.add('ring', { x: TARGETS[i][0], y: WATER_Y + 0.06, z: TARGETS[i][1], scale: 3, color: 0xff8a5a, owner: this.dyn });
      h.setVisible(false);
      this.rings.push(h);
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'canal-kayak', name: 'KAYAK RESCUE', glyph: 'K', bg: '#1a7a8a',
        rows: () => [
          { t: 'Canal Kayak Rescue', s: this.state === 'active' ? `Rescued ${this.rescued}/5 - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, 5 stranded, finish pays ${PAY.gig}`, c: '#ff8a5a' },
          { t: 'Launch a rescue', s: this.state === 'active' ? 'Rescue live' : `Finish pays ${PAY.gig} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      rescued: this.rescued, capsizes: this.capsizes, wins: this.wins,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      boatsFeature: !!this.game.feature('Boats'),
      kayakX: Math.round(this.kx), kayakZ: Math.round(this.kz),
      currentX: Math.round(this.curX * 10) / 10, currentZ: Math.round(this.curZ * 10) / 10,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // local water strip over the dry trough (Boats waterLevelAt falls back to SEA_Y here)
    parts.push(part(new THREE.BoxGeometry(140, 0.1, 26), -120, WATER_Y - 0.05, CANAL_Z, 0x1f7fb8));
    for (let i = 0; i < 12; i++) parts.push(part(new THREE.BoxGeometry(4, 0.04, 1), -188 + i * 12, WATER_Y + 0.02, CANAL_Z - 6 + (i % 2) * 12, 0x3aa0d8));
    // launch dock on the south bank block at the show spot
    parts.push(part(new THREE.BoxGeometry(12, 0.35, 5), CX, 0.18, CZ, 0x8a5a3a));
    for (const s of [-4.6, 4.6]) for (const t of [-1.8, 1.8]) parts.push(part(new THREE.CylinderGeometry(0.16, 0.16, 1.6, 7), CX + s, -0.6, CZ + t, 0x4a3a28));
    parts.push(part(new THREE.BoxGeometry(5, 0.12, 1.1), CX, 0.45, CZ, 0x6e4525));
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.09, 3.2, 7), CX - 4, 1.6, CZ + 2, 0x39434e));
    parts.push(part(new THREE.BoxGeometry(3.4, 1.1, 0.08), CX - 2.3, 2.7, CZ + 2, 0x1a7a8a));
    parts.push(part(new THREE.BoxGeometry(3.4, 0.25, 0.1), CX - 2.3, 3.35, CZ + 2, 0xffd23f));
    // mooring posts + rope line along the canal edge near the dock
    for (let i = 0; i < 5; i++) parts.push(part(new THREE.CylinderGeometry(0.18, 0.18, 1, 7), CX - 20 + i * 10, WATER_Y + 0.5, CANAL_Z + 12, 0x3a3c40));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(10, 0.08, 0.08), CX - 15 + i * 10, WATER_Y + 1.0, CANAL_Z + 12, 0xffd23f));
    // life-ring buoy at the water edge
    parts.push(part(new THREE.CylinderGeometry(0.5, 0.5, 0.3, 10), CX + 6, WATER_Y + 0.25, CANAL_Z + 11, 0xffd23f));
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
  }

  private buildKayak() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.65, 0.35, 2.6), 0, 0, 0, 0xff5a3a)); // hull
    parts.push(part(new THREE.BoxGeometry(0.45, 0.2, 1.0), 0, 0.22, 0.2, 0xf2f4f6)); // cockpit
    parts.push(part(new THREE.BoxGeometry(0.5, 0.12, 0.5), 0, 0.32, 0.2, 0x1d4f6a)); // seat
    parts.push(part(new THREE.BoxGeometry(0.7, 0.12, 0.3), 0, 0.2, -1.15, 0xffd23f)); // bow tip
    parts.push(part(new THREE.BoxGeometry(0.7, 0.12, 0.3), 0, 0.2, 1.15, 0xffd23f)); // stern tip
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const hull = merged ? new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6 })) : new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.35, 2.6), mats.std({ color: 0xff5a3a }));
    if (merged) this.geos.push(merged);
    hull.castShadow = false;
    const paddleGeo = new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6);
    paddleGeo.rotateZ(Math.PI / 2);
    this.geos.push(paddleGeo);
    this.paddle = new THREE.Mesh(paddleGeo, mats.std({ color: 0x8a5a3a, roughness: 0.7 }));
    this.paddle.position.set(0, 0.35, -0.3);
    const g = new THREE.Group();
    g.add(hull, this.paddle);
    g.position.set(START_X, WATER_Y + 0.18, START_Z);
    this.kayak = g;
    this.dyn.add(g);
  }

  private buildPeds() {
    for (let i = 0; i < TARGETS.length; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('beach', female, () => 0.15 + i * 0.13));
      m.object.position.set(TARGETS[i][0], WATER_Y + 0.1, TARGETS[i][1]);
      m.object.rotation.y = Math.PI / 2;
      m.object.visible = false;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.dyn.add(m.object);
      this.peds.push({ x: TARGETS[i][0], z: TARGETS[i][1], done: false, model: m });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(this.kx, 1, this.kz) }); } catch { /* optional */ }
  }

  start() {
    if (this.state === 'active' || this.cooldown > 0 || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CANAL CLOSED', `Kayak rescues run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.game.feature('Boats'); // probe: real water APIs first; local strip is the fallback
    this.state = 'active';
    this.timeLeft = DURATION; this.runT = 0; this.pollT = 0; this.capsizes = 0;
    this.rescued = 0; this.lean = 0; this.leanV = 0; this.grace = 2; this.surge = 2;
    this.kx = START_X; this.kz = START_Z; this.heading = Math.PI / 2; this.paddleAnim = 0;
    this.peds.forEach((p, i) => {
      p.x = TARGETS[i][0]; p.z = TARGETS[i][1]; p.done = false;
      p.model.object.position.set(p.x, WATER_Y + 0.1, p.z);
      p.model.object.visible = true;
      this.rings[i]?.setVisible(true);
    });
    this.game.bus.emit('mission', { kind: 'start', id: 'canal-kayak-rescue', text: 'Rescue 5 stranded peds - paddle against the current' });
    this.game.hud.toast('KAYAK RESCUE', `5 stranded peds - paddle against the current, finish pays ${PAY.gig} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
  }

  stop() { if (this.state === 'active') this.finish(false, 'Rescue ended'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.peds.forEach((p) => { p.model.object.visible = false; });
    this.rings.forEach((h) => h.setVisible(false));
    this.game.player.position.set(CX, 0.5, CZ + 4);
    this.game.player.facing = Math.PI;
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'canal kayak rescue complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'canal-kayak-rescue' });
      this.game.hud.toast('ALL 5 RESCUED!', `+${PAY.gig} dollars - you rode the current, not the other way round`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'canal-kayak-rescue' });
      this.game.hud.toast('RESCUE OVER', why || 'Out of time');
    }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private push() {
    if (this.state !== 'active') return;
    this.surge = Math.min(5.5, this.surge + 1.8);
    this.paddleAnim = 1;
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.35);
  }

  private capsize() {
    this.capsizes++;
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.heading = Math.PI / 2;
    this.lean = 0; this.leanV = 0; this.grace = 2.5;
    this.kx = Math.max(X_MIN, this.kx - 12);
    this.surge = 1.5;
    this.game.hud.toast('CAPSIZED!', `Lean past the limit - -${PENALTY} seconds, back upstream`);
    this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.55);
    if (this.timeLeft <= 0) this.finish(false, 'Capsized out of time');
  }

  private sampleCurrent() {
    // 1 Hz: downstream eastward flow, stronger on bends which push sideways
    let bend = 0;
    if (this.kx > -162 && this.kx < -146) bend = -1.3;       // north bend
    else if (this.kx > -128 && this.kx < -112) bend = 1.3;   // south bend
    else if (this.kx > -92 && this.kx < -78) bend = -1.3;    // north bend
    this.curX = 1.8 + Math.sin(this.runT * 0.35) * 0.7;
    this.curZ = Math.sin(this.runT * 0.5 + 1) * 0.5 + bend;
  }

  private nextTarget() {
    for (let i = 0; i < this.peds.length; i++) if (!this.peds[i].done) return this.peds[i];
    return null;
  }

  private rescue(p: Stranded) {
    p.done = true;
    p.model.object.visible = false;
    const idx = this.peds.indexOf(p);
    if (idx >= 0) this.rings[idx]?.setVisible(false);
    this.rescued++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'canal kayak rescue' });
    this.game.hud.toast(`RESCUED ${this.rescued}/5`, `+${PAY.petty} dollars - tow them to the bank`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    if (this.rescued >= this.peds.length) this.finish(true);
  }

  private syncKayak() {
    if (!this.kayak) return;
    this.kayak.position.set(this.kx, WATER_Y + 0.18 + Math.sin(this.runT * 2.1 + this.kx * 0.3) * 0.05, this.kz);
    this.kayak.rotation.set(0, this.heading, -this.lean * 0.5);
    if (this.paddle) this.paddle.rotation.y = Math.sin(this.paddleAnim * Math.PI) * 0.7;
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Rescue over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    const inter = (this.game as any).interact;

    if (this.state !== 'active') {
      // idle: moored kayak bobs at the dock so the show spot always has motion
      this.kx = START_X + Math.sin(this.game.time * 0.4) * 0.8;
      this.kz = START_Z;
      this.heading = Math.PI / 2 + Math.sin(this.game.time * 0.3) * 0.08;
      this.syncKayak();
      if (!nearCam) { this.setHud(''); return; }
      const atDock = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144;
      this.setHud(atDock ? (this.hoursOpen()
        ? (this.cooldown > 0 ? `KAYAK RESCUE - next launch in ${Math.ceil(this.cooldown)}s` : `KAYAK RESCUE - 5 stranded peds, finish pays ${PAY.gig} dollars`)
        : `KAYAK RESCUE ${OPEN_H}:00-${CLOSE_H}:00`) : '');
      if (inter && !this.game.player.vehicle && atDock) {
        inter.offer({
          id: 'canal-kayak-start', x: CX, y: 1, z: CZ, r: 6, priority: 8,
          label: this.hoursOpen() ? `Launch a kayak rescue - 5 peds, ${PAY.gig} dollars` : `Kayak rescue ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.player.vehicle) { this.finish(false, 'Stay on foot in the kayak'); return; }
    this.timeLeft -= d; this.runT += d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the current won'); return; }
    this.grace = Math.max(0, this.grace - d);
    this.paddleAnim = Math.max(0, this.paddleAnim - d * 1.6);
    this.pollT -= d;
    if (this.pollT <= 0) { this.pollT = 1; this.sampleCurrent(); }

    // steering: offers for thumbs, A/D + W/S for keyboards
    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const thrust = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyS', 'KeyW') : 0;
    if (axis !== 0) this.heading -= axis * 1.6 * d;
    if (thrust !== 0) this.surge = Math.min(5.5, Math.max(1.2, this.surge + thrust * 2.2 * d));

    // G2 balance: cross-current builds lean; paddling against it settles it
    this.leanV += (this.curZ * 0.45 + Math.sin(this.runT * 1.3) * 0.25 - this.lean * 2.6 - this.leanV * 1.1) * d;
    this.lean += this.leanV * d;
    this.surge += (0.9 - this.surge) * Math.min(1, d * 0.7);
    this.kx += (Math.sin(this.heading) * this.surge + this.curX) * d;
    this.kz += (Math.cos(this.heading) * this.surge + this.curZ) * d;
    if (this.kx < X_MIN) { this.kx = X_MIN; this.heading = Math.PI / 2; }
    if (this.kx > X_MAX) { this.kx = X_MAX; this.heading = -Math.PI / 2; }
    if (this.kz < Z_MIN) { this.kz = Z_MIN; this.heading = Math.PI / 2; }
    if (this.kz > Z_MAX) { this.kz = Z_MAX; this.heading = Math.PI / 2; }
    if (this.grace <= 0 && Math.abs(this.lean) > 1) { this.capsize(); if (this.state !== 'active') return; }

    // stranded peds drift slowly with the flow, bobbing in the strip
    for (const q of this.peds) {
      if (q.done) continue;
      q.x = Math.min(X_MAX, q.x + this.curX * 0.3 * d);
      q.model.object.position.set(q.x, WATER_Y + 0.1 + Math.sin(this.runT * 2 + q.x) * 0.06, q.z);
      q.model.object.rotation.y = this.heading + Math.sin(this.runT * 0.8 + q.x) * 0.2;
      if (nearCam) q.model.update(d);
    }

    this.syncKayak();
    this.game.player.position.set(this.kx, WATER_Y + 0.6, this.kz);
    this.game.player.facing = this.heading;

    const tgt = this.nextTarget();
    if (tgt) {
      this.blip.x = tgt.x; this.blip.z = tgt.z;
      this.game.frameBlips.push(this.blip);
      const dx = tgt.x - this.kx, dz = tgt.z - this.kz;
      if (dx * dx + dz * dz < RESCUE_R * RESCUE_R) { this.rescue(tgt); if (this.state !== 'active') return; }
    }
    const secs = Math.ceil(this.timeLeft);
    const flow = this.curX > 1.6 ? 'EAST fast' : this.curX > 1.1 ? 'east' : 'east slow';
    const side = this.curZ > 0.6 ? ' + pushed SOUTH' : this.curZ < -0.6 ? ' + pushed NORTH' : '';
    this.setHud(`KAYAK RESCUE ${this.rescued}/5 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - steer A/D, paddle W - current ${flow}${side} - lean ${Math.round(Math.abs(this.lean) * 100)}%`);
    if (inter) {
      inter.offer({ id: 'canal-kayak-push', x: this.kx, y: 1, z: this.kz, r: 6, priority: 9, label: 'Paddle hard', act: () => this.push() });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    for (const h of this.rings) h.remove();
    this.rings.length = 0;
    this.hud?.remove();
    delete (this.game as any).canalKayakRescue;
  }
}
