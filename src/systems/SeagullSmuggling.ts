import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 763, CZ = -787; // dry headland (was -287, 749 - open sea)
const NEAR = 300;
const RUN_SECS = 240;
const DROP_X = [CX - 18, CX + 18, CX - 18, CX + 18];
const DROP_Z = [CZ - 16, CZ - 16, CZ + 16, CZ + 16];
const CRUISE_H = 9;
const FLY_SPEED = 15;
const BOOST_SPEED = 24;

interface Gull {
  ox: number; oz: number; phase: number; alt: number; // home orbit offset / flap phase / idle altitude
  x: number; y: number; z: number; yaw: number;
}

function tinted(g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.translate(x, y, z);
  const c = new THREE.Color(hex), count = n.getAttribute('position').count, a = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return n.setAttribute('color', new THREE.BufferAttribute(a, 3));
}

export class SeagullSmuggling implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private gulls: Gull[] = [];
  private carrier = -1;
  private parcel: THREE.Mesh;
  private parcelGeo: THREE.BoxGeometry;
  private startRing: InstHandle;
  private dropRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 0; // ground height at CX, CZ (headland, ~5.3 m - not sea level)
  private running = false;
  private fed = false;
  private dropIdx = 0;
  private timeLeft = 0;
  private delivered = 0;
  private calm = 100;
  private boostT = 0;
  private dwellT = 0;
  private dropped = false;
  private dropT = 0;
  private guideCd = 0;
  private acc = 0;
  private warnCd = 0;
  private lastCalmBand = -1;
  private geos: THREE.BufferGeometry[] = [];
  private bodies: InstBatch | null = null;
  private wings: InstBatch | null = null;
  private _m = new THREE.Matrix4();
  private _gull = new THREE.Matrix4();
  private _wingLocal = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _up = new THREE.Vector3(0, 1, 0);
  private _zAxis = new THREE.Vector3(0, 0, 1);

  constructor(private game: Game) {
    (game as any).seagullSmuggling = this;
    this.group.name = 'seagull-smuggling';
    game.gfx.scene.add(this.group);
    this.gy = Math.max(0, game.city.heightAt(CX, CZ));
    this.build();
    this.buildGulls();
    this.parcelGeo = new THREE.BoxGeometry(0.55, 0.35, 0.45);
    this.geos.push(this.parcelGeo);
    this.parcel = new THREE.Mesh(this.parcelGeo, mats.std({ color: 0xc9a227, roughness: 0.6 }));
    this.parcel.visible = false;
    this.parcel.castShadow = false;
    this.group.add(this.parcel);
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.4, color: 0xffe08a, owner: this.group });
    this.dropRing = inst.add('ring', { x: DROP_X[0], y: this.gy + 0.06, z: DROP_Z[0], scale: 2.6, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe8a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ + 2.4, rotY: Math.PI, text: 'GULL POST', color: 0x2f8f5b });
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.2, z: CZ - 1.6, rotY: Math.PI, text: 'GULL', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 4.5, z: CZ + 1, rotY: 0.3 });
    props.add(this.group, 'crates', { x: CX - 6.5, z: CZ + 3.2, rotY: 0.25 });
    props.add(this.group, 'bench', { x: CX + 3.2, z: CZ + 4.6, rotY: Math.PI });
    props.add(this.group, 'cart', { x: CX - 3.4, z: CZ + 4.8, rotY: 0.5 });
  }

  private buildGulls() {
    const bodyGeo = new THREE.SphereGeometry(0.32, 10, 8); bodyGeo.scale(1.15, 0.85, 1.35);
    const headGeo = new THREE.SphereGeometry(0.2, 10, 8);
    const beakGeo = new THREE.ConeGeometry(0.07, 0.32, 8); beakGeo.rotateX(Math.PI / 2);
    const tailGeo = new THREE.BoxGeometry(0.26, 0.04, 0.4);
    const parts = [
      tinted(bodyGeo, 0xf2f4f5, 0, 0, 0),
      tinted(headGeo, 0xf2f4f5, 0, 0.14, 0.42),
      tinted(beakGeo, 0xf2a93b, 0, 0.13, 0.68),
      tinted(tailGeo, 0x5a6470, 0, 0.06, -0.55),
    ];
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      if (!inst.hasKind('seagull-body')) inst.defineKind('seagull-body', merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    }
    if (!inst.hasKind('seagull-wing')) inst.defineKind('seagull-wing', new THREE.BoxGeometry(0.85, 0.04, 0.42), mats.std({ color: 0x5a6470, roughness: 0.9 }));
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const gx = CX + Math.sin(a) * 4.2, gz = CZ + 2 + Math.cos(a) * 3.4;
      this.gulls.push({ ox: gx, oz: gz, phase: i * 1.07, alt: this.gy + 2.2 + i * 0.25, x: gx, y: this.gy + 2.2 + i * 0.25, z: gz, yaw: 0 });
    }
    if (merged) {
      this.bodies = inst.batch('seagull-body', 6, { owner: this.group });
      this.wings = inst.batch('seagull-wing', 12, { owner: this.group });
      for (let i = 0; i < this.gulls.length; i++) this.placeGull(i, 0);
    }
  }

  private placeGull(i: number, flap: number) {
    const g = this.gulls[i];
    this._gull.compose(this._p.set(g.x, g.y, g.z), this._q.setFromAxisAngle(this._up, g.yaw), this._s.set(1, 1, 1));
    this.bodies?.setMatrixAt(i, this._gull);
    this._wingLocal.compose(this._p.set(-0.45, 0.14, 0.02), this._q.setFromAxisAngle(this._zAxis, flap), this._s.set(1, 1, 1));
    this._m.copy(this._gull).multiply(this._wingLocal);
    this.wings?.setMatrixAt(i * 2, this._m);
    this._wingLocal.compose(this._p.set(0.45, 0.14, 0.02), this._q.setFromAxisAngle(this._zAxis, -flap), this._s.set(1, 1, 1));
    this._m.copy(this._gull).multiply(this._wingLocal);
    this.wings?.setMatrixAt(i * 2 + 1, this._m);
  }

  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 17; }

  private feed() {
    if (this.running || this.fed) return;
    if (!this.open()) { this.game.hud.toast('GULLS RESTING', 'Back 09:00 to 17:00'); return; }
    this.fed = true; this.calm = 100;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
    this.game.hud.toast('FLOCK FED', 'The gulls trust you now - start a delivery');
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'seagull-smuggling', text: 'Flock fed' });
  }

  start() {
    if (!this.open()) { this.game.hud.toast('GULLS RESTING', 'Back 09:00 to 17:00'); return; }
    if (!this.fed) this.feed();
    if (this.fed) this.startRun();
  }

  private startRun() {
    if (this.running || !this.fed) return;
    this.running = true; this.dropIdx = 0; this.delivered = 0;
    this.timeLeft = RUN_SECS; this.calm = 100; this.boostT = 0; this.dwellT = 0;
    this.dropped = false; this.dropT = 0; this.guideCd = 0; this.lastCalmBand = -1;
    this.carrier = 0;
    const c = this.gulls[0];
    c.x = CX; c.y = CRUISE_H; c.z = CZ;
    this.parcel.visible = true;
    this.dropRing.set(DROP_X[0], this.gy + 0.06, DROP_Z[0], 2.6); this.dropRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'seagull-smuggling', text: 'Guide the parcel gull to 4 drops' });
    this.game.hud.toast('PARCEL AWAY', 'Guide the gull - do not startle it');
  }

  stop(ok: boolean) {
    if (!this.running) return;
    this.running = false; this.dropped = false; this.parcel.visible = false;
    this.dropRing.setVisible(false);
    if (this.carrier >= 0) { const c = this.gulls[this.carrier]; c.x = CX + 3; c.y = this.gy + 2.4; c.z = CZ + 2; }
    this.setHud('');
    if (ok) this.game.bus.emit('mission', { kind: 'pass', id: 'seagull-smuggling' });
    else this.game.bus.emit('mission', { kind: 'fail', id: 'seagull-smuggling' });
  }

  busy() { return this.running; }

  private guide() {
    if (!this.running || this.guideCd > 0 || this.carrier < 0) return;
    this.guideCd = 5; this.boostT = 8; this.calm = Math.min(100, this.calm + 40);
    const c = this.gulls[this.carrier];
    this.game.hud.toast('GUIDED', 'Steady - the gull banks your way');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.35, position: new THREE.Vector3(c.x, 1, c.z) });
  }

  private dropEarly() {
    if (!this.running || this.carrier < 0 || this.dropped) return;
    this.dropped = true; this.dropT = 0; this.timeLeft = Math.max(0, this.timeLeft - 10);
    const c = this.gulls[this.carrier];
    this.parcel.position.set(c.x, this.gy + 0.3, c.z);
    this.game.hud.toast('PARCEL DROPPED', 'Early drop -10 seconds. Retrieve it');
    (this.game as any).pedestrians?.scare?.(new THREE.Vector3(c.x, 0, c.z), 25);
    this.game.bus.emit('mission', { kind: 'objective', id: 'seagull-smuggling', text: 'Retrieve the parcel' });
  }

  private scareCheck() {
    if (!this.running || this.carrier < 0 || this.dropped) return;
    const c = this.gulls[this.carrier];
    const p = this.game.player.position;
    const d2 = (p.x - c.x) ** 2 + (p.z - c.z) ** 2;
    const v = this.game.player.vehicle;
    let hit = false;
    if (v && v.speedKmh > 40 && d2 < 900) { this.calm -= 35; hit = true; }
    else if (!v && d2 < 16) { this.calm -= 15; hit = true; }
    if (hit && this.warnCd <= 0) { this.warnCd = 3; this.game.hud.toast('STARTLING THE GULL', 'Slow down - it may drop the parcel'); }
    const band = this.calm > 66 ? 2 : this.calm > 33 ? 1 : 0;
    if (band !== this.lastCalmBand) { this.lastCalmBand = band; }
    if (this.calm <= 0) { this.calm = 40; this.dropEarly(); }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const atStall = !this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36 && this.open();
    const carrier = this.carrier >= 0 ? this.gulls[this.carrier] : null;

    if (this.running && carrier) {
      this.timeLeft -= d;
      this.guideCd = Math.max(0, this.guideCd - d);
      this.warnCd = Math.max(0, this.warnCd - d);
      this.boostT = Math.max(0, this.boostT - d);
      if (this.timeLeft <= 0) { this.stop(false); this.game.hud.toast('TOO SLOW', 'The parcels spoiled'); }
      else if (this.dropped) {
        this.dropT += d;
        if (this.dropT > 1.2 && (p.x - this.parcel.position.x) ** 2 + (p.z - this.parcel.position.z) ** 2 < 9 && !this.game.player.vehicle) {
          (this.game as any).interact?.offer({ id: 'gull-retrieve', x: this.parcel.position.x, y: 1, z: this.parcel.position.z, r: 3, priority: 5, label: 'Retrieve the parcel', act: () => { this.dropped = false; this.calm = Math.max(this.calm, 60); this.game.hud.toast('RECOVERED', 'The gull takes the parcel back'); } });
        }
        if (!this.dropped) this.parcel.visible = true;
        this.setHud(`GULL DROP ${this.delivered + 1}/4 - ${Math.ceil(this.timeLeft)}s - calm ${Math.round(this.calm)}%`);
      } else {
        const tx = DROP_X[this.dropIdx], tz = DROP_Z[this.dropIdx];
        const dx = tx - carrier.x, dz = tz - carrier.z;
        const dist = Math.hypot(dx, dz);
        const speed = this.boostT > 0 ? BOOST_SPEED : FLY_SPEED;
        if (dist > 3.5) {
          carrier.x += (dx / dist) * speed * d; carrier.z += (dz / dist) * speed * d;
          carrier.y += (CRUISE_H - carrier.y) * Math.min(1, d * 1.5);
          carrier.yaw = Math.atan2(dx, dz);
          this.dwellT = 0;
        } else if (this.dwellT < 1.2) {
          this.dwellT += d;
          carrier.y += (this.gy + 2.2 - carrier.y) * Math.min(1, d * 4);
          if (this.dwellT >= 1.2) {
            this.delivered++; this.dropIdx++;
            this.game.bus.emit('cash', { amount: PAY.job, reason: 'gull parcel delivery' });
            this.game.hud.toast('DELIVERED INTACT', `+${PAY.job} dollars`);
            if (this.delivered >= 4) {
              this.game.bus.emit('cash', { amount: PAY.gig, reason: 'gull smuggling - all four intact' });
              this.game.hud.toast('ALL FOUR INTACT', `Bonus +${PAY.gig} dollars`);
              this.fed = false;
              this.stop(true);
            } else {
              this.dropRing.set(DROP_X[this.dropIdx], this.gy + 0.06, DROP_Z[this.dropIdx], 2.6);
              this.dropRing.setColor(0x3cdc5a);
              this.game.bus.emit('mission', { kind: 'checkpoint', id: 'seagull-smuggling', text: `Drop ${this.delivered}/4` });
            }
          }
        }
        this.setHud(`GULL DROP ${Math.min(this.delivered + 1, 4)}/4 - ${Math.ceil(this.timeLeft)}s - calm ${Math.round(this.calm)}%${this.boostT > 0 ? ' - guided!' : ''}`);
      }
      this.blip.x = DROP_X[Math.min(this.dropIdx, 3)]; this.blip.z = DROP_Z[Math.min(this.dropIdx, 3)];
      this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      if (!this.dropped && carrier) {
        this.parcel.position.set(carrier.x, carrier.y - 0.85, carrier.z);
        this.parcel.rotation.y = carrier.yaw;
      }
      const pd = (p.x - carrier.x) ** 2 + (p.z - carrier.z) ** 2;
      if (pd < 196 && !this.game.player.vehicle && !this.dropped) {
        (this.game as any).interact?.offer({ id: 'gull-guide', x: carrier.x, y: 1, z: carrier.z, r: 14, priority: 4, label: this.guideCd > 0 ? `Guiding in ${Math.ceil(this.guideCd)}s` : 'Guide the gull', act: () => this.guide() });
      }
    } else {
      this.setHud('');
      this.dropRing.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffd23f' : '#888888';
      this.game.frameBlips.push(this.blip);
      if (atStall) {
        if (!this.fed) (this.game as any).interact?.offer({ id: 'gull-feed', x: CX, y: 1, z: CZ, r: 6, priority: 3, label: 'Feed the flock', act: () => this.feed() });
        else (this.game as any).interact?.offer({ id: 'gull-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, label: `Start gull delivery - 4 drops`, act: () => this.start() });
      }
    }

    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.scareCheck(); }

    const t = this.game.time;
    for (let i = 0; i < this.gulls.length; i++) {
      const g = this.gulls[i];
      if (this.running && i === this.carrier) {
        this.placeGull(i, Math.sin(t * 11 + g.phase) * 0.85);
        continue;
      }
      const home = this.running;
      const hx = home ? CX + Math.sin(t * 0.5 + g.phase) * 18 : g.ox + Math.sin(t * 0.7 + g.phase) * 1.4;
      const hz = home ? CZ + Math.cos(t * 0.45 + g.phase) * 14 : g.oz + Math.cos(t * 0.6 + g.phase) * 1.2;
      const hy = home ? 8 + Math.sin(t * 0.9 + g.phase) * 1.2 : g.alt + Math.sin(t * 1.3 + g.phase) * 0.3;
      const dx = hx - g.x, dz = hz - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.1) {
        const step = Math.min(dist, (home ? 12 : 2.2) * d);
        g.x += (dx / dist) * step; g.z += (dz / dist) * step;
        g.yaw = Math.atan2(dx, dz);
      }
      g.y += (hy - g.y) * Math.min(1, d * 2);
      this.placeGull(i, Math.sin(t * (home ? 11 : 7) + g.phase) * 0.8);
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, fed: this.fed, delivered: this.delivered, drops: 4, calm: Math.round(this.calm), timeLeft: Math.round(this.timeLeft), gulls: this.gulls.length, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.bodies?.dispose(); this.bodies = null;
    this.wings?.dispose(); this.wings = null;
    for (const g of this.geos) g.dispose();
    this.startRing.remove();
    this.dropRing.remove();
    this.hud?.remove();
    delete (this.game as any).seagullSmuggling;
  }
}
