/**
 * WindowLife — living windows over downtown (|x|,|z| <= 246): ~850 window quads
 * sampled at runtime from city.buildings[] on the four street faces.
 * One merged InstancedMesh (2 draw calls total with the knock markers) and only
 * two materials: one shared vertex-colour material for all standing window
 * parts, one glow material for the knock markers.
 * One 4 Hz flicker pass writes instance colours only for windows within 300 m
 * of the camera, only when the quantised brightness changed, and freezes
 * (steady colours) beyond 300 m, resuming inside 250 m. update() returns on
 * its first lines when the camera is over 300 m from downtown, and never
 * hides anything that could be within 60 m of the camera.
 * 12 ground-floor knock windows: hold E for 2 s at night for a tip (20-60
 * dollars, cash bus event); the window goes dark for the rest of the night.
 */
import * as THREE from 'three';
import { cityArt } from './CityArt';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';

const DOWNTOWN = 246;
const FREEZE_DIST = 300;
const RESUME_DIST = 250;
const GUARD_DIST = 60;
const MAX_WINDOWS = 850;
const KNOCK_COUNT = 12;
const KNOCK_HOLD = 2;
const FLOOR_H = 3.4;
const COL_H = 3.0;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Knock { idx: number; x: number; y: number; z: number; hold: number; prompted: boolean; }

export class WindowLife implements System {
  private mesh: THREE.InstancedMesh;
  private markers: THREE.InstancedMesh;
  private count = 0;
  private lit = 0;
  private knocks: Knock[] = [];
  private data = new Float32Array(MAX_WINDOWS * 4); // phase, kind, seed, knocked
  private wx = new Float32Array(MAX_WINDOWS);
  private wy = new Float32Array(MAX_WINDOWS);
  private wz = new Float32Array(MAX_WINDOWS);
  private base = new Float32Array(MAX_WINDOWS * 3); // base rgb per window
  private lastBright = new Float32Array(MAX_WINDOWS).fill(-1);
  private lastPulse = new Float32Array(KNOCK_COUNT).fill(-1);
  private stateTimer = 0;
  private frozen = false;
  private active = false;
  private wasNight = false;
  private holdIdx = -1;
  private holdTime = 0;
  private tipsEarned = 0;
  private shown = false;
  private markersShown = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _eu = new THREE.Euler();
  private _v = new THREE.Vector3();
  private _s = new THREE.Vector3();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).windowLife = this;
    const rng = mulberry32(2091043);
    const bs: any[] = Array.isArray((game.city as any).buildings) ? (game.city as any).buildings : [];
    const tall = bs
      .filter((b) => b && Math.abs(b.x) <= DOWNTOWN && Math.abs(b.z) <= DOWNTOWN && (b.h ?? 0) >= 8 && (b.w ?? 0) >= 8 && (b.d ?? 0) >= 8)
      .sort((a, b) => (b.h ?? 0) - (a.h ?? 0));

    // One merged window InstancedMesh. Vertex colours paint the frame and
    // mullion into the shared plane; instance colours carry the glow.
    const geo = new THREE.PlaneGeometry(1.4, 1.8, 3, 4);
    const posAttr = geo.attributes.position;
    const cols = new Float32Array(posAttr.count * 3);
    for (let i = 0; i < posAttr.count; i++) {
      const u = (posAttr.getX(i) / 1.4) + 0.5, v = (posAttr.getY(i) / 1.8) + 0.5;
      let s = 1;
      if (u < 0.09 || u > 0.91 || v < 0.07 || v > 0.93) s = 0.22; // frame
      else if (Math.abs(u - 0.5) < 0.035 || Math.abs(v - 0.5) < 0.035) s = 0.3; // mullion cross
      cols[i * 3] = s; cols[i * 3 + 1] = s; cols[i * 3 + 2] = s;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    const winMat = mats.basic({ vertexColors: true, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false });
    this.mesh = new THREE.InstancedMesh(geo, winMat, MAX_WINDOWS);
    this.mesh.name = 'window-life';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.mesh);

    const mkMat = mats.basic({ color: 0xffd23f, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    this.markers = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.32, 0), mkMat, KNOCK_COUNT);
    this.markers.name = 'window-life-markers';
    this.markers.frustumCulled = false;
    this.markers.visible = false;
    this.markers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.markers);

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const eu = new THREE.Euler();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3(1, 1, 1);
    const groundCandidates: { idx: number; x: number; y: number; z: number }[] = [];

    const push = (x: number, y: number, z: number, yaw: number, ground: boolean) => {
      if (this.count >= MAX_WINDOWS) return;
      const idx = this.count++;
      eu.set(0, yaw, 0); q.setFromEuler(eu);
      pos.set(x, y, z);
      m.compose(pos, q, scl);
      this.mesh.setMatrixAt(idx, m);
      this.wx[idx] = x; this.wy[idx] = y; this.wz[idx] = z;
      const r = rng();
      const kind = r < 0.42 ? 0 : r < 0.68 ? 1 : r < 0.82 ? 2 : 3; // warm, cool, tv, curtain
      const seed = rng();
      this.data[idx * 4] = rng() * Math.PI * 2;
      this.data[idx * 4 + 1] = kind;
      this.data[idx * 4 + 2] = seed;
      this.data[idx * 4 + 3] = 0;
      // Warm or cool base glow, tinted by seed.
      const warm = kind === 0 || kind === 3;
      const t = seed;
      this.base[idx * 3] = warm ? 1.0 : 0.55 + 0.2 * t;
      this.base[idx * 3 + 1] = warm ? 0.62 + 0.16 * t : 0.75 + 0.15 * t;
      this.base[idx * 3 + 2] = warm ? 0.28 + 0.17 * t : 1.0;
      this.lastBright[idx] = -1;
      this.mesh.setColorAt(idx, this._c.setRGB(this.base[idx * 3], this.base[idx * 3 + 1], this.base[idx * 3 + 2]));
      if (ground) groundCandidates.push({ idx, x, y, z });
    };

    for (const b of tall) {
      if (this.count >= MAX_WINDOWS) break;
      const y0 = typeof b.y0 === 'number' ? b.y0 : 0;
      for (let floor = 0, y = y0 + 3.1; y < b.h - 1.2; floor++, y += FLOOR_H) {
        const ground = floor === 0;
        for (let x = b.x - b.w / 2 + 1.8; x < b.x + b.w / 2 - 0.8; x += COL_H) push(x, y, b.z - b.d / 2 - 0.12, Math.PI, ground);
        for (let x = b.x - b.w / 2 + 1.8; x < b.x + b.w / 2 - 0.8; x += COL_H) push(x, y, b.z + b.d / 2 + 0.12, 0, ground);
        for (let z = b.z - b.d / 2 + 1.8; z < b.z + b.d / 2 - 0.8; z += COL_H) push(b.x - b.w / 2 - 0.12, y, z, -Math.PI / 2, ground);
        for (let z = b.z - b.d / 2 + 1.8; z < b.z + b.d / 2 - 0.8; z += COL_H) push(b.x + b.w / 2 + 0.12, y, z, Math.PI / 2, ground);
      }
    }
    this.mesh.count = this.count;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.lit = this.count;

    const picks: Knock[] = [];
    if (groundCandidates.length) {
      const step = Math.max(1, Math.floor(groundCandidates.length / KNOCK_COUNT));
      for (let i = 0; i < groundCandidates.length && picks.length < KNOCK_COUNT; i += step) {
        const c = groundCandidates[i];
        picks.push({ idx: c.idx, x: c.x, y: c.y, z: c.z, hold: 0, prompted: false });
      }
      for (let i = 0; picks.length < KNOCK_COUNT && i < groundCandidates.length; i++) {
        if (!picks.some((p) => p.idx === groundCandidates[i].idx)) picks.push({ idx: groundCandidates[i].idx, x: groundCandidates[i].x, y: groundCandidates[i].y, z: groundCandidates[i].z, hold: 0, prompted: false });
      }
    }
    this.knocks = picks;
    this.markers.count = this.knocks.length;
  }

  debug() {
    return {
      active: this.active, visible: this.mesh.visible || this.markers.visible, windows: this.count,
      lit: this.lit, knocks: this.knocks.length, frozen: this.frozen,
      knocked: this.knocks.filter((k) => this.data[k.idx * 4 + 3] > 0.5).length,
      tips: this.tipsEarned, tod: +this.game.gfx.timeOfDay.toFixed(2), night: +this.game.gfx.night.toFixed(2),
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.game.gfx.scene.remove(this.mesh);
    this.game.gfx.scene.remove(this.markers);
    this.mesh.geometry.dispose();
    this.markers.geometry.dispose();
    delete (this.game as any).windowLife;
  }

  private setShown(v: boolean, markers: boolean) {
    if (this.shown !== v) { this.shown = v; this.mesh.visible = v; }
    if (this.markersShown !== markers) { this.markersShown = markers; this.markers.visible = markers; }
  }

  private dawnCheck(isNight: boolean) {
    if (!isNight && this.wasNight) {
      // Dawn: reset all knock windows for the next night.
      for (const k of this.knocks) {
        this.data[k.idx * 4 + 3] = 0; k.hold = 0; k.prompted = false;
        const i3 = k.idx * 3;
        this.mesh.setColorAt(k.idx, this._c.setRGB(this.base[i3], this.base[i3 + 1], this.base[i3 + 2]));
        this.lastBright[k.idx] = 1;
      }
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
      this.holdIdx = -1; this.holdTime = 0;
      this.lit = this.count;
    }
    this.wasNight = isNight;
  }

  private flickerPass() {
    // 4 Hz: refresh instance colours, only when the quantised brightness
    // changed and only for windows within 300 m of the camera.
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    let dirty = false;
    for (let i = 0; i < this.count; i++) {
      if (this.data[i * 4 + 3] > 0.5) continue; // knocked: stays dark
      const dx = this.wx[i] - cam.x, dy = this.wy[i] - cam.y, dz = this.wz[i] - cam.z;
      if (dx * dx + dy * dy + dz * dz > FREEZE_DIST * FREEZE_DIST) continue;
      const phase = this.data[i * 4], kind = this.data[i * 4 + 1], seed = this.data[i * 4 + 2];
      let b = 0.9 + 0.1 * Math.sin(seed * 40.0);
      if (kind === 2) b = 0.7 + 0.45 * Math.sin(t * (7 + seed * 9) + phase * 3) + 0.25 * Math.sin(t * 31 + phase * 17);
      else if (kind === 3) b = 0.75 + 0.2 * Math.sin(t * 0.11 + phase * 2.1 + seed * 6.28);
      b = Math.max(0.15, Math.min(1.4, b));
      const q = Math.round(b * 20) / 20;
      if (q === this.lastBright[i]) continue;
      this.lastBright[i] = q;
      const i3 = i * 3;
      this.mesh.setColorAt(i, this._c.setRGB(this.base[i3] * q, this.base[i3 + 1] * q, this.base[i3 + 2] * q));
      dirty = true;
    }
    if (dirty && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  private updateMarkers() {
    if (!this.knocks.length) return;
    const t = this.game.time;
    let dirty = false;
    for (let i = 0; i < this.knocks.length; i++) {
      const k = this.knocks[i];
      const dark = this.data[k.idx * 4 + 3] > 0.5;
      const pulse = dark ? 0.25 : 1 + 0.35 * Math.sin(t * 4 + i * 1.3);
      const q = Math.round(pulse * 20) / 20;
      if (q === this.lastPulse[i]) continue;
      this.lastPulse[i] = q;
      this._eu.set(t * 1.2 + i, t * 1.7, 0); this._q.setFromEuler(this._eu);
      this._s.setScalar(dark ? 0.2 : q);
      this._v.set(k.x, k.y, k.z);
      this._m.compose(this._v, this._q, this._s);
      this.markers.setMatrixAt(i, this._m);
      dirty = true;
    }
    if (dirty) this.markers.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x, cam.z);
    if (camDist > FREEZE_DIST) {
      // First line: camera is beyond the flicker range, so freeze and do no
      // window loop. Never hide anything that could be within 60 m: windows
      // reach DOWNTOWN from the centre, so hiding needs camDist - DOWNTOWN > 60.
      const isNight = this.game.gfx.night > 0.05;
      this.dawnCheck(isNight);
      const hide = camDist - DOWNTOWN > GUARD_DIST;
      this.setShown(isNight && !hide && !cityArt.deep, isNight && !hide);
      this.active = isNight && !hide;
      this.frozen = true; // beyond 300 m: steady colours until back inside 250 m
      if (this.holdIdx >= 0) { this.holdIdx = -1; this.holdTime = 0; }
      return;
    }
    const g = this.game;
    const p = g.player.position;
    const isNight = g.gfx.night > 0.05;
    this.dawnCheck(isNight);
    this.active = isNight;
    this.setShown(isNight && !cityArt.deep, isNight);
    if (!isNight) {
      if (this.holdIdx >= 0) { this.holdIdx = -1; this.holdTime = 0; }
      return;
    }
    if (camDist < RESUME_DIST) this.frozen = false;

    this.stateTimer += dt;
    if (this.stateTimer >= 0.25) {
      this.stateTimer = 0;
      if (!this.frozen) this.flickerPass();
      this.updateMarkers();
    }

    // Knock interaction: nearest unknocked window within 3.5 m.
    let best = -1; let bestD = 4.2;
    for (let i = 0; i < this.knocks.length; i++) {
      const k = this.knocks[i];
      if (this.data[k.idx * 4 + 3] > 0.5) continue;
      const d = Math.hypot(p.x - k.x, p.z - k.z);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best >= 0) {
      const k = this.knocks[best];
      if (!k.prompted) { k.prompted = true; g.bus.emit('toast', { big: 'LIVING WINDOW', small: 'Hold E to knock - a resident may tip you' }); }
      if (!(g.player as any).vehicle) (g as any).interact?.line?.('Knock on the window', KNOCK_HOLD);
      if (g.input.down('KeyE') && !(g.player as any).vehicle) {
        this.holdTime += dt; k.hold = this.holdTime;
        if (this.holdTime >= KNOCK_HOLD) {
          this.data[k.idx * 4 + 3] = 1;
          this.lit--;
          this.lastBright[k.idx] = -1;
          this.mesh.setColorAt(k.idx, this._c.setRGB(0.05, 0.06, 0.09));
          if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
          const tip = 20 + Math.floor(Math.random() * 41);
          this.tipsEarned += tip;
          g.bus.emit('cash', { amount: tip, reason: 'window knock tip' });
          g.bus.emit('toast', { big: 'WINDOW KNOCK', small: `A resident tips you ${tip} dollars - and goes dark` });
          this.holdTime = 0; k.hold = 0;
        }
      } else { this.holdTime = 0; k.hold = 0; }
    } else {
      this.holdTime = 0;
      for (const k of this.knocks) k.hold = 0;
    }
    this.holdIdx = best;
  }
}
