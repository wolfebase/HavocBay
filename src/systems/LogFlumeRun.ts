// clearing: 24
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { keyHint } from '../ui/KeyHint';

const CX = 1402, CZ = -1242, GY = 37.4;
const NEAR = 300, RUN_TIME = 240, DROP_COUNT = 4;
const PATH: [number, number][] = [[-16, 16], [-2, 13], [12, 9], [24, 2], [28, -12], [20, -26], [6, -30], [-8, -26], [-16, -12], [-10, 2]];
const _m = new THREE.Matrix4();

export class LogFlumeRun implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private log = new THREE.Group();
  private rings!: InstBatch;
  private splash!: InstBatch;
  private disposed = false;
  private cum: number[] = [];
  private total = 0;
  private dropS: number[] = [];
  private dropX: number[] = [];
  private dropZ: number[] = [];
  private dropY: number[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9 };
  private riding = false;
  private s = 0;
  private lat = 0;
  private speed = 6;
  private timeLeft = RUN_TIME;
  private hits = 0;
  private splashed = false;
  private nextDrop = 0;
  private splashT = 0;
  private ringState: number[] = [0, 0, 0, 0]; // 0 upcoming, 1 next, 2 hit, 3 missed
  private geos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).logFlumeRun = this;
    this.group.name = 'log-flume-run';
    this.game.gfx.scene.add(this.group);
    this.buildPath();
    this.buildChannel();
    this.buildProps();
    this.buildLog();
    this.rings = inst.batch('ring', DROP_COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 1, 2.4), color: 0x35c8ff });
    for (let i = 0; i < DROP_COUNT; i++) this.placeRing(i);
    this.splash = inst.batch('orb', 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35), color: 0xbfefff });
    this.splash.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfefff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'logflume', name: 'LOG FLUME', glyph: 'L', bg: '#147a9e',
      rows: () => [{ t: 'Log Flume Run', s: this.riding ? `Drops ${this.hits}/${DROP_COUNT} - ${Math.ceil(this.timeLeft)}s left` : (this.open() ? `Ride - ${PAY.petty} dollars entry` : 'Open 10:00-18:00'), c: '#bfefff' },
        { t: 'Ride the flume', s: this.riding ? 'Hold E to brake at drops' : `${PAY.petty} dollars entry`, act: () => { if (!this.riding) this.start(); } }],
    });
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private buildPath() {
    this.cum = [0];
    for (let i = 1; i < PATH.length; i++) {
      const dx = PATH[i][0] - PATH[i - 1][0], dz = PATH[i][1] - PATH[i - 1][1];
      this.cum.push(this.cum[i - 1] + Math.hypot(dx, dz));
    }
    this.total = this.cum[this.cum.length - 1];
    for (let i = 0; i < DROP_COUNT; i++) {
      const s = this.total * (0.24 + i * 0.24);
      this.dropS.push(s);
      const p = this.pointAt(s);
      this.dropX.push(p.x); this.dropZ.push(p.z); this.dropY.push(this.heightAt(s));
    }
  }

  private pointAt(s: number): { x: number; z: number; heading: number } {
    const t = Math.max(0, Math.min(this.total - 0.001, s));
    let i = 1; while (i < this.cum.length - 1 && this.cum[i] < t) i++;
    const f = (t - this.cum[i - 1]) / Math.max(0.001, this.cum[i] - this.cum[i - 1]);
    const x = PATH[i - 1][0] + (PATH[i][0] - PATH[i - 1][0]) * f;
    const z = PATH[i - 1][1] + (PATH[i][1] - PATH[i - 1][1]) * f;
    return { x: CX + x, z: CZ + z, heading: Math.atan2(PATH[i][0] - PATH[i - 1][0], PATH[i][1] - PATH[i - 1][1]) };
  }

  private heightAt(s: number): number {
    let h = 0.4;
    for (let i = 0; i < this.dropS.length; i++) {
      const d = this.dropS[i];
      if (s < d - 14) continue;
      if (s <= d - 2) h = Math.max(h, 1.9);
      else if (s < d) h = Math.max(h, 1.9 * (1 - (s - (d - 2)) / 2));
      else break;
    }
    return GY + h;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, ry: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (ry) g.rotateY(ry);
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildChannel() {
    const water: THREE.BufferGeometry[] = [], bank: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
    const step = 2.5;
    for (let s = 0; s < this.total; s += step) {
      const a = this.pointAt(s), b = this.pointAt(s + step);
      const y = this.heightAt(s), y2 = this.heightAt(s + step);
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, ry = a.heading;
      const sx = Math.sin(ry), sz = Math.cos(ry);
      const px = sz, pz = -sx; // perpendicular
      const my = (y + y2) / 2;
      this.box(water, 1, 0.25, 5.2, mx, my - 0.05, mz, ry);
      this.box(bank, 1, 1.1, 1.3, mx + px * 3.1, my + 0.35, mz + pz * 3.1, ry);
      this.box(bank, 1, 1.1, 1.3, mx - px * 3.1, my + 0.35, mz - pz * 3.1, ry);
      this.box(trim, 1, 0.18, 5.4, mx + px * 2.55, my + 0.92, mz + pz * 2.55, ry);
      this.box(trim, 1, 0.18, 5.4, mx - px * 2.55, my + 0.92, mz - pz * 2.55, ry);
    }
    // drop pools: a wider water disc under each ring
    for (let i = 0; i < DROP_COUNT; i++) {
      const g = new THREE.CylinderGeometry(3.4, 3.4, 0.3, 20).toNonIndexed();
      g.translate(this.dropX[i], GY + 0.2, this.dropZ[i]);
      water.push(g);
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(water, mats.std({ color: 0x1f8fc4, roughness: 0.15, metalness: 0.1 }));
    mk(bank, mats.look('wood'));
    mk(trim, mats.std({ color: 0xd8dde2, roughness: 0.5, metalness: 0.4 }));
  }

  private buildProps() {
    const stallX = CX - 12, stallZ = CZ + 20;
    props.add(this.group, 'stall', { x: stallX, z: stallZ, rotY: 0.5, text: 'LOG FLUME', color: 0x1f8fc4 });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 17, color: 0xffd27a });
    props.add(this.group, 'floodlight', { x: CX + 8, z: CZ + 16, rotY: -0.6, color: 0xbfefff });
    props.add(this.group, 'gantry', { x: CX - 4, z: CZ + 11, rotY: 0.15, text: 'LOG FLUME RUN', color: 0x35c8ff });
    props.add(this.group, 'crates', { x: CX - 16, z: CZ + 18, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'barrier', { x: CX - 5, z: CZ + 21, rotY: 0.2, color: 0xd8322a });
  }

  private buildLog() {
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 2.3, 12), mats.look('wood'));
    body.geometry.rotateX(Math.PI / 2);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.25, 0.9), mats.std({ color: 0x8a4a22, roughness: 0.8 }));
    seat.position.set(0, 0.45, 0);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.6, 0.15), mats.std({ color: 0x6e3c1c, roughness: 0.8 }));
    back.position.set(0, 0.6, -0.45);
    this.geos.push(body.geometry, seat.geometry, back.geometry);
    body.castShadow = true;
    this.log.add(body, seat, back);
    this.log.position.set(CX - 16, GY + 0.85, CZ + 16);
    this.log.rotation.y = Math.atan2(14, -3);
    this.group.add(this.log);
  }

  private placeRing(i: number) {
    _m.makeTranslation(this.dropX[i], this.dropY[i] + 0.15, this.dropZ[i]);
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, i === 0 ? new THREE.Color(0xffd23f) : new THREE.Color(0x35c8ff));
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  start() { this.startRun(false); }
  private startRun(paid: boolean) {
    if (this.riding || this.disposed) return;
    if (paid) {
      if (!this.open()) { this.game.hud.toast('CLOSED', 'Log Flume opens 10:00-18:00'); return; }
      if (!charge(this.game, PAY.petty, 'log flume entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`); return; }
    }
    this.riding = true; this.s = 0; this.lat = 0; this.speed = 6; this.timeLeft = RUN_TIME;
    this.hits = 0; this.splashed = false; this.nextDrop = 0; this.splashT = 0;
    this.ringState = [1, 0, 0, 0];
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'log-flume-run', text: 'Ride the flume, brake at the drops' });
    this.game.hud.toast('LOG FLUME', `Ride W/S - ${keyHint('E', true)} before each drop`);
  }

  stop() { this.endRun(false, 'Run ended'); }

  private refreshRings() {
    for (let i = 0; i < DROP_COUNT; i++) {
      this.placeRing(i);
      const col = this.ringState[i] === 2 ? 0x3cdc5a : this.ringState[i] === 3 ? 0xff5544 : this.ringState[i] === 1 ? 0xffd23f : 0x35c8ff;
      this.rings.setColorAt(i, new THREE.Color(col));
    }
  }

  private endRun(ok: boolean, why: string) {
    if (!this.riding) return;
    this.riding = false;
    if (ok) {
      if (this.hits >= DROP_COUNT) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'log flume - four drops' });
        this.game.hud.toast('FOUR DROPS', `+${PAY.job} dollars`);
        if (!this.splashed) {
          this.game.bus.emit('cash', { amount: PAY.score, reason: 'log flume - no splash-out' });
          this.game.hud.toast('NO SPLASH-OUT', `+${PAY.score} dollars bonus`);
        }
      } else this.game.hud.toast('RUN OVER', `${this.hits}/${DROP_COUNT} drops banked`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'log-flume-run' });
    } else {
      this.game.hud.toast('RUN OVER', why);
      this.game.bus.emit('mission', { kind: 'fail', id: 'log-flume-run' });
    }
    this.s = 0; this.lat = 0; this.nextDrop = 0;
    this.ringState = [1, 0, 0, 0];
    this.refreshRings();
    this.placeLog(0, 0);
    this.setHud('');
  }

  private placeLog(s: number, lat: number) {
    const p = this.pointAt(s);
    // perpendicular offset: heading direction is (sin, cos), so sideways is (cos, -sin)
    this.log.position.set(p.x + Math.cos(p.heading) * lat, this.heightAt(s) + 0.45, p.z - Math.sin(p.heading) * lat);
    this.log.rotation.y = p.heading;
    if (!this.riding) this.log.position.y += Math.sin(this.game.time * 1.4) * 0.05;
  }

  private splashBurst() {
    this.splashT = 0.7;
    this.splash.visible = true;
    const p = this.pointAt(this.s);
    for (let i = 0; i < 10; i++) {
      _m.makeTranslation(p.x + Math.cos(i * 2.4) * 1.2, this.heightAt(this.s) + 0.8 + (i % 3) * 0.4, p.z + Math.sin(i * 2.4) * 1.2);
      this.splash.setMatrixAt(i, _m);
      this.splash.setColorAt(i, new THREE.Color(0xbfefff));
    }
  }

  private scoreDrop(braked: boolean) {
    const i = this.nextDrop;
    const inRing = Math.abs(this.lat) < 2.2;
    if (braked && inRing) {
      this.hits++;
      this.ringState[i] = 2;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'log flume drop' });
      this.game.hud.toast(`DROP ${this.hits}/4`, `+${PAY.petty} dollars - ringed`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    } else {
      this.splashed = true;
      this.ringState[i] = 3;
      if (!braked) {
        const lost = takeUpTo(this.game, PAY.petty, 'missed brake');
        this.game.hud.toast('MISSED BRAKE', lost > 0 ? `-${lost} dollars - splash-out` : 'Splash-out - no brake');
      } else this.game.hud.toast('SPLASH-OUT', 'Too far from the ring');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5 });
    }
    this.nextDrop++;
    if (this.nextDrop < DROP_COUNT) this.ringState[this.nextDrop] = 1;
    this.refreshRings();
    this.splashBurst();
    if (this.nextDrop >= DROP_COUNT) this.endRun(this.hits > 0, `Finished ${this.hits}/4`);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    this.game.frameBlips.push(this.blip);
    if (!this.riding) {
      this.placeLog(0, 0);
      if (!this.game.player.vehicle && !this.game.dead && this.open()) {
        const p = this.game.player.position;
        if ((p.x - (CX - 12)) ** 2 + (p.z - (CZ + 20)) ** 2 < 36)
          (this.game as any).interact?.offer({ id: 'log-flume-start', x: CX - 12, y: GY + 1, z: CZ + 20, r: 6, priority: 4, label: `Ride the flume - ${PAY.petty} dollars`, act: () => this.startRun(true) });
      } else if (!this.open() && !this.game.player.vehicle && !this.game.dead) {
        const p = this.game.player.position;
        if ((p.x - (CX - 12)) ** 2 + (p.z - (CZ + 20)) ** 2 < 36)
          (this.game as any).interact?.offer({ id: 'log-flume-closed', x: CX - 12, y: GY + 1, z: CZ + 20, r: 6, priority: 2, label: 'Log Flume - opens 10:00', act: () => this.game.hud.toast('CLOSED', 'Log Flume opens 10:00-18:00') });
      }
      this.setHud('');
      return;
    }
    // riding
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false, 'Time up'); return; }
    const braking = this.game.input.down('KeyE');
    const drive = this.game.input.axis('KeyS', 'KeyW');
    const steer = this.game.input.axis('KeyA', 'KeyD');
    const target = braking ? 2.4 : Math.max(3.2, Math.min(9.5, 6 + drive * 2.6));
    this.speed += (target - this.speed) * Math.min(1, d * (braking ? 6 : 2.2));
    // the current pushes the log sideways: ride it, brake at drops instead of steering every metre
    const current = Math.sin(this.s * 0.32 + this.game.time * 0.6) * 1.7 + Math.sin(this.s * 0.11) * 1.1;
    this.lat += (current + steer * 1.1) * d;
    if (this.lat > 3.4) this.lat = 3.4; else if (this.lat < -3.4) this.lat = -3.4;
    const prevS = this.s;
    this.s += this.speed * d;
    const p = this.game.player;
    this.placeLog(this.s, this.lat);
    p.position.set(this.log.position.x, this.log.position.y + 0.9, this.log.position.z);
    p.facing = this.log.rotation.y;
    try { p.velocity?.set(0, 0, 0); } catch { /* player body gone */ }
    if (this.splashT > 0) { this.splashT -= d; if (this.splashT <= 0) this.splash.visible = false; }
    const ni = this.nextDrop;
    if (ni < DROP_COUNT && prevS < this.dropS[ni] && this.s >= this.dropS[ni]) { this.scoreDrop(braking && this.speed < 4.6); if (!this.riding) return; }
    this.setHud(`FLUME ${this.hits}/${DROP_COUNT} drops - ${Math.ceil(this.timeLeft)}s - ${keyHint('E', true)} at the drop`);
    (this.game as any).interact?.offer({ id: 'log-flume-brake', x: this.log.position.x, y: GY + 1, z: this.log.position.z, r: 6, priority: 9, hold: 10, label: `Hold to brake${ni < DROP_COUNT ? ` - drop ${ni + 1} in ${Math.max(0, Math.ceil(this.dropS[ni] - this.s))}m` : ''}`, act: () => {} });
    if (this.s >= this.total - 0.5 && this.nextDrop >= DROP_COUNT) this.endRun(this.hits > 0, `Finished ${this.hits}/4`);
  }

  busy() { return this.riding; }

  debug() {
    return { active: this.riding, visible: this.group.visible, hits: this.hits, nextDrop: this.nextDrop, s: Math.round(this.s), lat: +this.lat.toFixed(2), speed: +this.speed.toFixed(1), timeLeft: Math.round(this.timeLeft), open: this.open(), drops: this.dropS.map((v) => Math.round(v)) };
  }

  dispose() {
    this.disposed = true;
    this.riding = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.rings?.dispose();
    this.splash?.dispose();
    this.hud?.remove();
    delete (this.game as any).logFlumeRun;
  }
}
