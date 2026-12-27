import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = 585, CZ = 185;
const ROAD_Z = 178; // field strip west of the runway; lanes run along x
const LANE_X0 = 556, LANE_X1 = 614, LANE_HALF = 9;
const NEAR = 300;
const RUSH_TIME = 180, RUN_DIST = 24, NEED_RUNS = 5;
const OPEN_H = 19, CLOSE_H = 24;
const TRAIL_N = 72;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _f = new THREE.Vector3();
const _r = new THREE.Vector3();

export class ReverseGlowRush implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private trail: InstBatch | null = null;
  private trailHead = 0;
  private trailDropped = 0;
  private lastDropX = 0;
  private lastDropZ = 0;
  private startRing: ReturnType<typeof inst.add> | null = null;
  private gateRing: ReturnType<typeof inst.add> | null = null;
  private car: Vehicle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff2d78', size: 9 };
  private disposed = false;
  private active = false;
  private remaining = 0;
  private runs = 0;
  private revDist = 0;
  private fwdT = 0;
  private tickAcc = 0;
  private best = 0;
  private shownSec = -1;

  constructor(private game: Game) {
    (game as any).reverseGlowRush = this;
    this.group.name = 'reverse-glow-rush';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.trail = inst.batch('disc', TRAIL_N, { owner: this.group, base: new THREE.Matrix4().makeScale(2.1, 1, 2.1), color: 0xff2d78 });
    for (let i = 0; i < TRAIL_N; i++) { _m.makeTranslation(CX, 0.05, CZ); this.trail.setMatrixAt(i, _m); this.trail.handles[i].setVisible(false); }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff2d78, owner: this.group });
    this.gateRing = inst.add('ring', { x: CX, y: 0.06, z: ROAD_Z, scale: 4.5, color: 0x35e0ff, owner: this.group });
    this.spawnDisplayCar();
    this.load();
    this.registerPhone();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRush(false, 'WIPED OUT'); });
  }

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-reverse-glow') ?? '{}').best) || 0; } catch { this.best = 0; } }
  private save() { try { localStorage.setItem('havocbay-reverse-glow', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (geo: THREE.BufferGeometry, x: number, y: number, z: number, color: number) => {
      geo.translate(x, y, z);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3); const col = new THREE.Color(color);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      parts.push(geo);
    };
    // Kerb strips on both sides of the lit lane (off the driving lanes' centre, at the road edges).
    push(new THREE.BoxGeometry(LANE_X1 - LANE_X0, 0.22, 0.6).toNonIndexed(), (LANE_X0 + LANE_X1) / 2, 0.11, ROAD_Z + 8.7, 0x8d929a);
    push(new THREE.BoxGeometry(LANE_X1 - LANE_X0, 0.22, 0.6).toNonIndexed(), (LANE_X0 + LANE_X1) / 2, 0.11, ROAD_Z - 8.7, 0x8d929a);
    // Start pad on the south sidewalk, facing the lane.
    push(new THREE.BoxGeometry(8, 0.1, 4).toNonIndexed(), CX, 0.05, CZ + 1, 0x2b2733);
    // Chevron dashes along the lane centre: pink, so the reverse direction reads at a glance.
    for (let x = LANE_X0 + 3; x < LANE_X1; x += 6) push(new THREE.BoxGeometry(3.2, 0.06, 0.5).toNonIndexed(), x, 0.04, ROAD_Z, 0xff2d78);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ + 2.4, rotY: Math.PI, text: 'REVERSE', color: 0xff2d78 });
    props.add(this.group, 'floodlight', { x: LANE_X0 + 4, z: ROAD_Z + 10.5, color: 0xff2d78 });
    props.add(this.group, 'floodlight', { x: LANE_X1 - 4, z: ROAD_Z + 10.5, color: 0xff2d78 });
    props.add(this.group, 'floodlight', { x: LANE_X0 + 4, z: ROAD_Z - 10.5, color: 0x35e0ff });
    props.add(this.group, 'floodlight', { x: LANE_X1 - 4, z: ROAD_Z - 10.5, color: 0x35e0ff });
    props.add(this.group, 'cones', { x: LANE_X0, z: ROAD_Z + 8.2, rotY: Math.PI / 2, color: 0xff2d78 });
    props.add(this.group, 'cones', { x: LANE_X1, z: ROAD_Z + 8.2, rotY: Math.PI / 2, color: 0xff2d78 });
    props.add(this.group, 'cones', { x: LANE_X0, z: ROAD_Z - 8.2, rotY: Math.PI / 2, color: 0xff2d78 });
    props.add(this.group, 'cones', { x: LANE_X1, z: ROAD_Z - 8.2, rotY: Math.PI / 2, color: 0xff2d78 });
    props.add(this.group, 'barrier', { x: LANE_X0 - 1, z: CZ, rotY: 0.15, color: 0xffd23f });
    props.add(this.group, 'barrier', { x: LANE_X1 + 1, z: CZ, rotY: -0.15, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 9, z: CZ + 2, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 9, z: CZ + 2, color: 0xffd98a });
    props.add(this.group, 'crates', { x: CX - 13, z: CZ + 3, rotY: 0.3 });
    props.add(this.group, 'tyres', { x: CX + 13, z: CZ + 3, color: 0xff2d78 });
  }

  private spawnDisplayCar() {
    if (typeof (this.game as any).spawnVehicle !== 'function') return;
    try {
      const v = this.game.spawnVehicle('sports', new THREE.Vector3(CX, 0.9, ROAD_Z), Math.PI / 2, 0xff2d78);
      if (v) { v.input.handbrake = true; this.car = v; }
    } catch { this.car = null; }
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    phone.registerApp({
      key: 'reverseglow', name: 'GLOW', glyph: 'R', bg: '#c2185b',
      rows: () => this.active
        ? [
            { t: `Runs ${this.runs}/${NEED_RUNS}`, s: `${Math.ceil(this.remaining)}s left - reverse in the lane`, c: '#ff2d78' },
            { t: 'End rush', s: 'No refund', act: () => this.endRush(false, 'RUSH CANCELLED') },
          ]
        : [
            { t: this.isOpen() ? 'Open 19:00-24:00' : 'Closed - opens 19:00', s: `${RUSH_TIME}s, ${NEED_RUNS} reverse runs`, c: this.isOpen() ? '#3cdc5a' : '#ff8877' },
            { t: 'Start rush', s: `${PAY.job} dollars per run`, c: '#ffd23f', act: () => this.start() },
            { t: 'Best runs', s: `${this.best}/${NEED_RUNS}` },
          ],
    });
  }

  /** On-air / phone entry point: no arguments. Uses the player's car when they have one. */
  start() {
    if (this.disposed || this.active) return;
    if (!this.isOpen()) { this.game.hud.toast('REVERSE GLOW CLOSED', 'Opens 19:00'); return; }
    const v = this.game.player?.vehicle;
    if (!v && !this.car) this.spawnDisplayCar();
    this.active = true;
    this.remaining = RUSH_TIME;
    this.runs = 0; this.revDist = 0; this.fwdT = 0; this.tickAcc = 0; this.shownSec = -1;
    this.lastDropX = 0; this.lastDropZ = 0;
    this.clearTrail();
    if (this.startRing) this.startRing.setVisible(false);
    if (this.gateRing) this.gateRing.setColor(0xff2d78);
    this.game.bus.emit('mission', { kind: 'start', id: 'reverse-glow-rush', text: 'Reverse the lit lane - 5 clean runs' });
    this.game.hud.toast('REVERSE GLOW RUSH', `${RUSH_TIME}s - drive backwards in the lane, forwards only to reposition`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private clearTrail() {
    if (!this.trail) return;
    for (let i = 0; i < TRAIL_N; i++) this.trail.handles[i].setVisible(false);
    this.trailHead = 0; this.trailDropped = 0;
  }

  private completeRun() {
    this.runs++;
    this.revDist = 0;
    if (this.runs > this.best) { this.best = this.runs; this.save(); }
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'reverse glow run' });
    this.game.hud.toast(`CLEAN REVERSE RUN ${this.runs}/${NEED_RUNS}`, `+${PAY.job} dollars - trail banked`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_002.ogg', { volume: 0.45, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
    if (this.gateRing) this.gateRing.setColor(this.runs >= NEED_RUNS ? 0x3cdc5a : 0xffd23f);
  }

  private endRush(success: boolean, title: string) {
    if (!this.active) return;
    const wasRuns = this.runs;
    this.active = false;
    this.remaining = 0; this.revDist = 0; this.fwdT = 0; this.tickAcc = 0; this.shownSec = -1;
    this.clearTrail();
    this.setHud('');
    if (this.startRing) this.startRing.setVisible(true);
    if (this.gateRing) this.gateRing.setColor(0x35e0ff);
    if (success && wasRuns >= NEED_RUNS) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'reverse glow rush complete' });
      this.game.hud.toast('GLOW RUSH BANKED', `+${PAY.gig} dollars for the full rush`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'reverse-glow-rush' });
    } else {
      this.game.hud.toast(title, success ? `${wasRuns}/${NEED_RUNS} runs banked` : 'The trail fades');
      this.game.bus.emit('mission', { kind: 'fail', id: 'reverse-glow-rush' });
    }
  }

  private dropTrail(v: Vehicle) {
    if (!this.trail) return;
    v.forward(_f); // local +Z is forward; the trail sits behind the tail lights
    _r.set(v.position.x - _f.x * 2.4, 0.06, v.position.z - _f.z * 2.4);
    if (this.trailDropped > 0 && (_r.x - this.lastDropX) ** 2 + (_r.z - this.lastDropZ) ** 2 < 1.44) return;
    this.lastDropX = _r.x; this.lastDropZ = _r.z;
    const i = this.trailHead;
    _m.makeTranslation(_r.x, 0.06, _r.z);
    this.trail.setMatrixAt(i, _m);
    // Freshest discs burn hot pink; older slots cool toward purple as the ring wraps.
    const age = this.trailDropped % TRAIL_N;
    this.trail.setColorAt(i, _c.setHex(age < TRAIL_N / 2 ? 0xff2d78 : 0xb026ff));
    this.trail.handles[i].setVisible(true);
    this.trailHead = (i + 1) % TRAIL_N;
    this.trailDropped++;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    if (!near && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const v = this.game.player?.vehicle ?? null;
    if (this.active) {
      this.remaining -= d;
      if (this.remaining <= 0) { this.remaining = 0; this.endRush(this.runs >= NEED_RUNS, this.runs >= NEED_RUNS ? 'GLOW RUSH DONE' : 'TIME UP'); }
      else {
        if (v && !v.destroyed) {
          const inLane = Math.abs(v.position.z - ROAD_Z) < LANE_HALF && v.position.x > LANE_X0 - 2 && v.position.x < LANE_X1 + 2;
          if (v.speed < -0.83 && inLane) { // reversing (speed is signed along forward)
            this.revDist += Math.abs(v.speed) * d;
            this.dropTrail(v);
          } else if (v.speed > 0.83) this.fwdT += d;
          else this.fwdT = Math.max(0, this.fwdT - d);
        }
        this.game.frameBlips.push(this.blip);
        // 1 Hz check: forward penalty and run banking are decided once a second.
        this.tickAcc += dt;
        if (this.tickAcc >= 1) {
          this.tickAcc = 0;
          if (this.fwdT >= 5) {
            this.fwdT = 0; this.revDist = 0;
            this.remaining = Math.max(0, this.remaining - 10);
            this.game.hud.toast('FORWARDS TOO LONG', '-10 seconds - the trail cools');
            if (this.remaining <= 0) this.endRush(this.runs >= NEED_RUNS, 'TIME UP');
          } else if (this.revDist >= RUN_DIST) {
            this.completeRun();
          }
          if (!this.active) return;
          const sec = Math.ceil(this.remaining);
          if (sec !== this.shownSec) {
            this.shownSec = sec;
            this.setHud(`REVERSE GLOW ${this.runs}/${NEED_RUNS} - ${sec}s - reverse in the lane (${Math.round(this.revDist)}m of ${RUN_DIST}m)`);
          }
        }
      }
      return;
    }
    // Idle: invite only when open and standing at the start (or driving past it).
    const p = this.game.player?.position;
    const atStart = p && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64;
    if (near && atStart) {
      this.setHud(this.isOpen() ? 'REVERSE GLOW - tap the prompt in a car: drive backwards, bank the light' : 'REVERSE GLOW - opens 19:00');
      if (this.isOpen() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'reverse-glow-start', x: CX, y: 1, z: CZ, r: 8, priority: 3,
          label: `Start reverse rush - ${PAY.job} dollars a run`,
          vehicleOk: true,
          act: () => this.start(),
        });
      }
    } else this.setHud('');
    if (near && this.startRing) {
      const pulse = this.isOpen() ? 2.9 + Math.sin(this.game.time * 3) * 0.35 : 2.6;
      this.startRing.set(CX, 0.06, CZ, pulse);
    }
    if (near) this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.isOpen(),
      remaining: Math.ceil(this.remaining), runs: this.runs, need: NEED_RUNS,
      revDist: Math.round(this.revDist), trail: this.trailDropped, best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove(); this.hud = null;
    if (this.car && !this.car.destroyed && this.game.player?.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.trail?.dispose(); this.trail = null;
    this.startRing?.remove(); this.startRing = null;
    this.gateRing?.remove(); this.gateRing = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).reverseGlowRush;
  }
}
