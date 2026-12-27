/**
 * S2438 - Kayak Ghost Lights: only the steady light is real.
 * Stall on the beach at (-570, 1770), Fortuna Coast Road 19 m to the south,
 * water to the north (-z), open 19:00-23:00.
 * Pay PAY.petty to launch a 5-minute night paddle: five glowing buoys drift
 * on the sea, three are real and two are decoys. Only a real buoy holds a
 * steady light - a decoy blinks, faster the closer you creep. Paddle slowly
 * (under 2 m/s) inside 7 m and watch for 3 s, then touch: a real buoy banks
 * PAY.petty, three real buoys pay PAY.job, three real with no decoy pays
 * PAY.score. Touching a decoy costs PAY.petty and it sinks for 20 s.
 * No boat API fits a ghost-light paddle, so the kayak is a local mesh
 * (like CanalKayakRescue); the buoys are one SharedInst batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -570, CZ = 1770;
const STALL_Z = 1767;
const NEAR = 300;
const OPEN_H = 19, CLOSE_H = 23;
const DURATION = 300;
const X_MIN = -705, X_MAX = -535, Z_MIN = 1688, Z_MAX = 1752;
const START_X = -574, START_Z = 1750;
const SLOW = 2, WATCH_R = 7, WATCH_T = 3, TOUCH_R = 2.2;
const BUOY_SEED: readonly (readonly [number, number])[] = [
  [-680, 1720], [-655, 1698], [-620, 1712], [-585, 1695], [-548, 1716],
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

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

interface Buoy { bx: number; bz: number; px: number; pz: number; real: boolean; done: boolean; sink: number; watch: number; phase: number }

export class KayakGhostLights implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private buoys: Buoy[] = [];
  private batch!: InstBatch;
  private stallRing: InstHandle | null = null;
  private kayak: THREE.Group | null = null;
  private paddle: THREE.Mesh | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#54f0ff', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private runT = 0;
  private kx = START_X; private kz = START_Z;
  private heading = Math.PI; private speed = 0;
  private found = 0; private decoysHit = 0; private inspected = 0;
  private wy = -0.6;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).kayakGhostLights = this;
    this.group.name = 'kayak-ghost-lights';
    this.dyn.name = 'kayak-ghost-lights-dyn';
    try { const w = this.game.city.waterLevel(-620, 1720); if (typeof w === 'number' && Number.isFinite(w)) this.wy = w; } catch { /* sea fallback */ }
    this.buildStatic();
    this.buildKayak();
    this.buildBuoys();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.dyn.visible = false; // kayak and buoys appear only while a paddle is live
    this.stallRing = inst.add('ring', { x: CX, y: this.ground(CX, STALL_Z) + 0.1, z: STALL_Z, scale: 1.5, color: 0x54f0ff, owner: this.group }); // 3 m ring
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9fefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'ghost-lights', name: 'GHOST LIGHTS', glyph: 'G', bg: '#0a3a4a',
        rows: () => [
          { t: 'Kayak Ghost Lights', s: this.state === 'active' ? `${this.found}/3 real - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, entry ${PAY.petty} dollars`, c: '#54f0ff' },
          { t: 'Launch a paddle', s: this.state === 'active' ? 'Paddle live' : `3 real buoys pay ${PAY.job} dollars`, act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dyn.visible,
      found: this.found, decoysHit: this.decoysHit, inspected: this.inspected,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(), speed: Math.round(this.speed * 10) / 10,
      kayakX: Math.round(this.kx), kayakZ: Math.round(this.kz), waterY: this.wy,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 1.7;
  }

  private buildStatic() {
    // Rest front only: one KAYAK sign at the launch post on the dry sand (ground from heightAt).
    // The kayak, buoys and launch crowd appear only while a paddle is live.
    props.add(this.group, 'sign', { x: CX, y: this.ground(CX, STALL_Z), z: STALL_Z, text: 'KAYAK', color: 0x54f0ff });
  }

  private buildKayak() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(0.65, 0.35, 2.8), 0, 0, 0, 0x22b8d8));
    parts.push(part(new THREE.BoxGeometry(0.45, 0.2, 1.0), 0, 0.22, 0.2, 0xf2f4f6));
    parts.push(part(new THREE.BoxGeometry(0.5, 0.12, 0.5), 0, 0.32, 0.2, 0x1d4f6a));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.12, 0.3), 0, 0.2, -1.3, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.7, 0.12, 0.3), 0, 0.2, 1.3, 0xffd23f));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const hull = merged ? new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6 })) : new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.35, 2.8), mats.std({ color: 0x22b8d8 }));
    if (merged) this.geos.push(merged);
    hull.castShadow = false;
    const pg = new THREE.CylinderGeometry(0.05, 0.05, 2.4, 6);
    pg.rotateZ(Math.PI / 2);
    this.geos.push(pg);
    this.paddle = new THREE.Mesh(pg, mats.std({ color: 0x8a5a3a, roughness: 0.7 }));
    this.paddle.position.set(0, 0.35, -0.3);
    const g = new THREE.Group();
    g.add(hull, this.paddle);
    g.position.set(START_X, this.wy + 0.18, START_Z);
    this.kayak = g;
    this.dyn.add(g);
  }

  private buildBuoys() {
    // one instanced batch: body + glow lamp merged, tinted per instance
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.CylinderGeometry(0.55, 0.65, 0.7, 10), 0, 0, 0, 0x2a6f8a));
    parts.push(part(new THREE.CylinderGeometry(0.12, 0.12, 0.8, 6), 0, 0.7, 0, 0x39434e));
    parts.push(part(new THREE.SphereGeometry(0.32, 10, 8), 0, 1.25, 0, 0xffffff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    const mat = mats.std({ vertexColors: true, roughness: 0.5, emissive: 0x226677, emissiveIntensity: 0.6 });
    if (geo) inst.defineKind('ghost-buoy', geo, mat);
    this.batch = inst.batch('ghost-buoy', BUOY_SEED.length, { owner: this.dyn, base: new THREE.Matrix4().makeScale(1, 1, 1) });
    for (let i = 0; i < BUOY_SEED.length; i++) {
      this.buoys.push({ bx: BUOY_SEED[i][0], bz: BUOY_SEED[i][1], px: BUOY_SEED[i][0], pz: BUOY_SEED[i][1], real: i < 3, done: false, sink: 0, watch: 0, phase: i * 1.37 });
      this.batch.setColorAt(i, _c.setHex(0x54f0ff));
    }
    this.shuffleReal();
  }

  private shuffleReal() {
    const order = [0, 1, 2, 3, 4];
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = order[i]; order[i] = order[j]; order[j] = t; }
    for (const b of this.buoys) b.real = false;
    for (let k = 0; k < 3; k++) this.buoys[order[k]].real = true;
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
    if (this.state === 'active' || this.disposed) return;
    if (!this.hoursOpen()) { this.game.hud.toast('GHOST LIGHTS CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'ghost lights entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    this.state = 'active';
    this.dyn.visible = true;
    this.timeLeft = DURATION; this.runT = 0;
    this.kx = START_X; this.kz = START_Z; this.heading = Math.PI; this.speed = 0;
    this.found = 0; this.decoysHit = 0; this.inspected = 0;
    this.shuffleReal();
    for (const b of this.buoys) { b.done = false; b.sink = 0; b.watch = 0; }
    this.game.bus.emit('mission', { kind: 'start', id: 'kayak-ghost-lights', text: 'Find 3 steady buoys - decoys blink' });
    this.game.hud.toast('GHOST LIGHTS', `5 buoys, 3 are real - creep under ${SLOW} m/s and watch for ${WATCH_T} s`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
  }

  stop() { if (this.state === 'active') this.finish(false, 'Paddle ended'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.dyn.visible = false; // kayak and buoys disappear when the paddle ends
    this.speed = 0;
    this.game.player.position.set(CX, this.ground(CX, STALL_Z) + 0.5, STALL_Z + 3);
    this.game.player.facing = Math.PI;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'ghost lights - 3 real buoys' });
      if (this.decoysHit === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'ghost lights - flawless, no decoys' });
        this.game.hud.toast('FLAWLESS!', `+${PAY.job + PAY.score} dollars - every light was honest`);
      } else {
        this.game.hud.toast('ALL 3 FOUND!', `+${PAY.job} dollars - 3 real buoys banked`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'kayak-ghost-lights' });
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'kayak-ghost-lights' });
      this.game.hud.toast('GHOST LIGHTS OVER', why || 'Out of time');
    }
    this.setHud('');
  }

  private syncKayak() {
    if (!this.kayak) return;
    this.kayak.position.set(this.kx, this.wy + 0.18 + Math.sin(this.runT * 2.1 + this.kx * 0.3) * 0.05, this.kz);
    this.kayak.rotation.set(0, this.heading, Math.sin(this.runT * 3) * 0.03);
    if (this.paddle) this.paddle.rotation.y = Math.sin(this.runT * 4.2) * (this.speed > 0.3 ? 0.6 : 0.15);
  }

  private updateBuoys(d: number, nearCam: boolean) {
    for (let i = 0; i < this.buoys.length; i++) {
      const b = this.buoys[i];
      if (b.sink > 0) {
        b.sink -= d;
        this.batch.handles[i]?.setVisible(false);
        if (b.sink <= 0) {
          b.px = b.bx + Math.sin(this.runT * 0.7 + b.phase) * 6;
          b.pz = b.bz + Math.cos(this.runT * 0.6 + b.phase) * 4;
          this.batch.handles[i]?.setVisible(true);
        }
        continue;
      }
      b.px = b.bx + Math.sin(this.runT * 0.35 + b.phase) * 7;
      b.pz = b.bz + Math.cos(this.runT * 0.28 + b.phase) * 4.5;
      const dist = Math.hypot(this.kx - b.px, this.kz - b.pz);
      let bright: number;
      if (this.state === 'active' && !b.done && !b.real) {
        const rate = dist < 12 ? 5.5 : dist < 25 ? 3.2 : 2; // decoys blink faster as you creep in
        bright = (Math.sin(this.runT * rate * Math.PI * 2 + b.phase) > 0) ? 1 : 0.12;
      } else {
        bright = 0.9 + Math.sin(this.runT * 1.2 + b.phase) * 0.1; // real: steady, never blinks
      }
      if (b.done) bright = 0.25;
      _m.makeTranslation(b.px, this.wy + 0.1 + Math.sin(this.runT * 1.8 + b.phase) * 0.08, b.pz);
      if (nearCam) this.batch.setMatrixAt(i, _m);
      _c.setHex(0x54f0ff).multiplyScalar(bright);
      if (nearCam) this.batch.setColorAt(i, _c);
    }
  }

  private stepPlay(d: number, inter: any) {
    this.timeLeft -= d; this.runT += d;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const thrust = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyS', 'KeyW') : 0;
    if (axis !== 0) this.heading -= axis * 1.5 * d;
    if (thrust > 0) this.speed = Math.min(4.2, this.speed + thrust * 2.4 * d);
    else if (thrust < 0) this.speed = Math.max(0, this.speed + thrust * 2.0 * d);
    else this.speed = Math.max(0, this.speed - 1.1 * d);
    this.kx += Math.sin(this.heading) * this.speed * d;
    this.kz += Math.cos(this.heading) * this.speed * d;
    if (this.kx < X_MIN) { this.kx = X_MIN; this.heading = Math.PI / 2; }
    if (this.kx > X_MAX) { this.kx = X_MAX; this.heading = -Math.PI / 2; }
    if (this.kz < Z_MIN) { this.kz = Z_MIN; this.heading = Math.PI; }
    if (this.kz > Z_MAX) { this.kz = Z_MAX; this.heading = Math.PI; } // steep shore pushes you back to sea
    this.syncKayak();
    this.game.player.position.set(this.kx, this.wy + 0.6, this.kz);
    this.game.player.facing = this.heading;

    let nearest: Buoy | null = null, nearestD = 1e9;
    for (const b of this.buoys) {
      if (b.done || b.sink > 0) continue;
      const dist = Math.hypot(this.kx - b.px, this.kz - b.pz);
      if (dist < nearestD) { nearestD = dist; nearest = b; }
      if (dist < WATCH_R && this.speed < SLOW) b.watch += d; else if (dist > WATCH_R + 2) b.watch = Math.max(0, b.watch - d);
      if (dist < TOUCH_R && this.speed < SLOW) {
        if (b.watch >= WATCH_T) this.resolve(b);
        else if (dist < TOUCH_R * 0.6) this.setHud(`WATCH ${Math.floor(b.watch)}s - hold slow and watch the light`);
      }
    }
    if (this.state !== 'active') return;
    if (inter) {
      inter.offer({ id: 'ghost-paddle', x: this.kx, y: 1, z: this.kz, r: 6, priority: 9, label: 'Paddle forward', act: () => { this.speed = Math.min(4.2, this.speed + 1.4); } });
      inter.offer({ id: 'ghost-left', x: this.kx, y: 1, z: this.kz, r: 6, priority: 9, label: 'Paddle left', act: () => { this.heading += 0.45; this.speed = Math.min(4.2, this.speed + 0.5); } });
      inter.offer({ id: 'ghost-right', x: this.kx, y: 1, z: this.kz, r: 6, priority: 9, label: 'Paddle right', act: () => { this.heading -= 0.45; this.speed = Math.min(4.2, this.speed + 0.5); } });
      inter.offer({ id: 'ghost-stop', x: this.kx, y: 1, z: this.kz, r: 6, priority: 4, label: 'End the paddle', act: () => this.stop() });
    }
    const secs = Math.ceil(this.timeLeft);
    const nearTxt = nearest && nearestD < WATCH_R ? (this.speed < SLOW ? ` - watching ${Math.floor(nearest.watch)}/${WATCH_T}s` : ' - slow under 2 m/s to watch') : '';
    this.setHud(`GHOST LIGHTS ${this.found}/3 real - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${nearTxt}`);
  }

  private resolve(b: Buoy) {
    b.done = true; b.watch = 0;
    if (b.real) {
      this.found++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ghost light - real buoy' });
      this.game.hud.toast(`REAL BUOY ${this.found}/3`, `+${PAY.petty} dollars - steady light, honest buoy`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
      if (this.found >= 3) { this.finish(true); return; }
    } else {
      this.decoysHit++;
      b.sink = 20;
      const lost = takeUpTo(this.game, PAY.petty, 'ghost decoy');
      this.game.hud.toast('DECOY!', `It blinked - -${lost} dollars, it sinks for 20 s`);
      this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.55);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player?.position;
    if (!p || this.game.dead) { if (this.state === 'active') this.finish(false, 'Paddle over'); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = this.state === 'active' && nearCam;
    if (this.state === 'active' && this.game.player.vehicle) { this.finish(false, 'Stay on foot in the kayak'); return; }
    if (this.state === 'active') {
      if (nearCam) this.stepPlay(d, (this.game as any).interact);
      else this.timeLeft -= d; // keep the clock honest even if the camera wanders
      if (this.state === 'active') this.updateBuoys(d, nearCam);
      return;
    }
    // idle: only the KAYAK sign and ring show - kayak and buoys are hidden until a paddle starts
    if (!nearCam) { this.setHud(''); return; }
    const atStall = (p.x - CX) ** 2 + (p.z - STALL_Z) ** 2 < 100;
    this.setHud(atStall ? (this.hoursOpen() ? `GHOST LIGHTS - 3 real buoys, entry ${PAY.petty} dollars` : `GHOST LIGHTS ${OPEN_H}:00-${CLOSE_H}:00`) : '');
    if (atStall && !this.game.player.vehicle) {
      (this.game as any).interact?.offer({
        id: 'ghost-lights-start', x: CX, y: 1, z: STALL_Z, r: 6, priority: 8,
        label: this.hoursOpen() ? `Launch a ghost paddle - entry ${PAY.petty} dollars` : `Ghost lights ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.start(),
      });
    }
    if (atStall) { this.blip.x = CX; this.blip.z = STALL_Z; this.game.frameBlips.push(this.blip); }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.batch?.dispose();
    this.stallRing?.remove();
    this.hud?.remove();
    delete (this.game as any).kayakGhostLights;
  }
}
