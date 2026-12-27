import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1620, CZ = 886;
const START_X = 1610;
const CRESTS = [1632, 1660, 1688, 1716];
const LANE_HALF = 12;
const NEAR = 300;
const RUN_TIME = 300;
const GOAL = 4;
const SLOW = 11;
const FAST = 20;
const OPEN_H = 9, CLOSE_H = 18;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _c = new THREE.Color();

export class WashboardFlight implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private game: Game;
  private disposed = false;
  private rings: InstHandle[] = [];
  private bumps: InstBatch | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: START_X, z: CZ, color: '#ff9a2a', size: 9 };
  private buggy: Vehicle | null = null;
  private fallback: THREE.Mesh | null = null;
  private running = false;
  private flights = 0;
  private left = RUN_TIME;
  private prevX = START_X;
  private judged: boolean[] = [false, false, false, false];
  private marks: number[] = [0, 0, 0, 0]; // 0 pending, 1 clean, 2 bad
  private checkAcc = 0;
  private airT = 0;
  private wasAir = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).washboardFlight = this;
    this.group.name = 'washboard-flight';
    game.gfx.scene.add(this.group);
    this.build();
    this.spawnBuggy();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 2;
  }

  private build() {
    const dirt: THREE.BufferGeometry[] = [];
    const accent: THREE.BufferGeometry[] = [];
    const addBox = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, rx = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      _m.compose(_p.set(x, y, z), _q.setFromEuler(new THREE.Euler(rx, 0, 0)), _s.set(1, 1, 1));
      g.applyMatrix4(_m);
      list.push(g);
    };
    for (const cx of CRESTS) {
      const gy = this.ground(cx, CZ);
      addBox(dirt, 4.5, 1.3, 24, cx - 3.4, gy + 0.55, CZ, 0.24);
      addBox(dirt, 3.4, 1.35, 24, cx, gy + 0.72, CZ);
      addBox(dirt, 4.5, 1.3, 24, cx + 3.4, gy + 0.55, CZ, -0.24);
      addBox(accent, 0.6, 0.22, 24, cx, gy + 1.42, CZ);
      addBox(accent, 0.35, 0.16, 24, cx - 3.4, gy + 1.22, CZ);
      addBox(accent, 0.35, 0.16, 24, cx + 3.4, gy + 1.22, CZ);
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(dirt, mats.std({ color: 0x9a6b3f, roughness: 0.95 }));
    mk(accent, mats.basic({ color: 0xff9a2a }));
    const pad = new THREE.BoxGeometry(10, 0.14, 26).toNonIndexed();
    pad.translate(START_X, this.ground(START_X, CZ) + 0.07, CZ);
    this.geos.push(pad);
    const padMesh = new THREE.Mesh(pad, mats.std({ color: 0x6e6258, roughness: 1 }));
    padMesh.castShadow = false; padMesh.receiveShadow = true;
    padMesh.matrixAutoUpdate = false; padMesh.updateMatrix();
    this.group.add(padMesh);
    this.bumps = inst.batch('box', 48, { owner: this.group, color: new THREE.Color(0x8a6a48) });
    let bi = 0;
    for (let row = 0; row < 4 && bi < 48; row++) {
      for (let i = 0; i < 12 && bi < 48; i++) {
        const x = START_X + 6 + row * 28 + i * 2.3;
        const z = CZ + (row % 2 === 0 ? -7 : 7) + (i % 3 - 1) * 1.6;
        _m.compose(_p.set(x, this.ground(x, z) + 0.13, z), _q.identity(), _s.set(1.8, 0.26, 1.5));
        this.bumps.setMatrixAt(bi, _m);
        bi++;
      }
    }
    for (const cx of CRESTS) {
      this.rings.push(inst.add('ring', { x: cx, y: this.ground(cx, CZ) + 0.25, z: CZ, scale: 4, color: 0xffd23f, owner: this.group }));
    }
    const gy0 = this.ground(CX, CZ);
    props.add(this.group, 'gantry', { x: START_X, y: this.ground(START_X, CZ), z: CZ, rotY: Math.PI / 2, text: 'WASHBOARD', color: 0xff9a2a });
    props.add(this.group, 'crates', { x: START_X - 6, y: this.ground(START_X - 6, CZ + 14), z: CZ + 14, rotY: 0.3, color: 0xb07a35 });
    props.add(this.group, 'crates', { x: START_X - 9, y: this.ground(START_X - 9, CZ - 14), z: CZ - 14, rotY: -0.2, color: 0xb07a35 });
    props.add(this.group, 'neon', { x: CX, y: gy0 + 4.2, z: CZ - 13, text: 'AIR', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: START_X + 4, y: this.ground(START_X + 4, CZ - 14), z: CZ - 14 });
    props.add(this.group, 'lamp', { x: 1700, y: this.ground(1700, CZ + 14), z: CZ + 14 });
    props.add(this.group, 'cones', { x: START_X + 2, y: this.ground(START_X + 2, CZ + 13), z: CZ + 13, rotY: Math.PI / 2, color: 0xff7a2a });
  }

  private spawnBuggy() {
    if (this.disposed || this.buggy) return;
    const kind = 'hatchback-sports' in VEHICLE_SPECS ? 'hatchback-sports' : 'sedan';
    try {
      const gy = this.ground(START_X, CZ);
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, gy + 1, CZ), Math.PI / 2, 0xff8a1e);
      v.input.handbrake = true;
      this.buggy = v;
      return;
    } catch { /* fallback below */ }
    this.makeFallback();
  }

  private makeFallback() {
    const gy = this.ground(START_X, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    box(1.7, 0.5, 3.6, 0, 0.55, 0);
    box(1.5, 0.5, 1.6, 0, 1.05, -0.4);
    box(0.22, 0.22, 0.22, -0.85, 0.4, 1.3); box(0.22, 0.22, 0.22, 0.85, 0.4, 1.3);
    box(0.22, 0.22, 0.22, -0.85, 0.4, -1.3); box(0.22, 0.22, 0.22, 0.85, 0.4, -1.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    this.fallback = new THREE.Mesh(geo, mats.std({ color: 0xff8a1e, roughness: 0.5, metalness: 0.3 }));
    this.fallback.position.set(START_X, gy, CZ);
    this.fallback.rotation.y = Math.PI / 2;
    this.fallback.castShadow = false;
    this.group.add(this.fallback);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  start() {
    if (this.running || this.disposed || !this.open()) return;
    this.running = true;
    this.flights = 0;
    this.left = RUN_TIME;
    this.judged = [false, false, false, false];
    this.marks = [0, 0, 0, 0];
    this.prevX = this.game.player.position.x;
    this.game.bus.emit('mission', { kind: 'start', id: 'washboard-flight', text: 'Washboard Flight - fly 4 crests' });
    this.game.hud.toast('WASHBOARD FLIGHT', `Fly ${GOAL} crests - hit each crest at 40 to 72 km/h`);
    this.paintRings();
  }

  stop() { this.endRun(false, 'Stopped'); }

  private endRun(win: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    this.paintRings();
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'washboard flight' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'washboard-flight' });
      this.game.hud.toast('CLEAN FLIGHTS', `+${PAY.big} dollars - all ${GOAL} crests flown`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'washboard-flight' });
      this.game.hud.toast('RUN OVER', why);
    }
  }

  busy(): boolean { return this.running; }

  private paintRings() {
    for (let i = 0; i < CRESTS.length; i++) {
      const r = this.rings[i]; if (!r) continue;
      r.setVisible(true);
      r.setColor(this.marks[i] === 1 ? 0x3cdc5a : this.marks[i] === 2 ? 0xff4444 : 0xffd23f);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private judge(i: number, speed: number, v: Vehicle | null) {
    this.judged[i] = true;
    this.marks[i] = speed >= SLOW && speed <= FAST ? 1 : 2;
    if (speed < SLOW) {
      this.left -= 10;
      this.game.hud.toast('TOO SLOW', 'Crawled the crest - 10 seconds off');
    } else if (speed > FAST) {
      this.left -= 10;
      this.game.hud.toast('TOO FAST', 'Landed on the far slope - 10 seconds off');
    } else {
      this.flights++;
      this.wasAir = false; this.airT = 0;
      if (v) {
        try {
          const mass = v.spec.mass;
          v.body.wakeUp();
          v.body.applyImpulse({ x: 0, y: mass * (4.2 + Math.min(2, speed * 0.08)), z: 0 }, true);
        } catch { /* physics optional */ }
      }
      this.game.hud.toast('AIRBORNE', `${Math.round(speed * 3.6)} km/h - clean flight ${this.flights}/${GOAL}`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CRESTS[i], 1, CZ) }); } catch { /* no audio */ }
      if (this.flights >= GOAL) { this.endRun(true, ''); return; }
    }
    this.paintRings();
  }

  private stepCrestCheck() {
    const p = this.game.player.position;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) { this.prevX = p.x; return; }
    const speed = Math.abs(v.speed);
    if (this.wasAir && v.grounded > 0 && this.airT > 0.3) {
      this.game.hud.toast('LANDED FLAT', `${this.airT.toFixed(1)} seconds of air`);
    }
    if (v.grounded === 0) { this.wasAir = true; this.airT += 0.1; } else this.wasAir = false;
    if (Math.abs(p.z - CZ) > LANE_HALF + 4) { this.prevX = p.x; return; }
    for (let i = 0; i < CRESTS.length; i++) {
      const cx = CRESTS[i];
      if (!this.judged[i] && this.prevX < cx && p.x >= cx && p.x - cx < 8) this.judge(i, speed, v);
      if (this.judged[i] && p.x < cx - 8) { this.judged[i] = false; this.marks[i] = 0; this.paintRings(); }
    }
    this.prevX = p.x;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.buggy && (this.buggy.destroyed || !this.game.vehicles.includes(this.buggy))) {
      if (this.game.player.vehicle !== this.buggy) { this.buggy = null; this.spawnBuggy(); }
    }
    if (this.running) {
      this.left -= dt;
      if (this.left <= 0) { this.endRun(false, `Out of time - ${this.flights}/${GOAL} flown`); }
      else {
        this.setHud(`WASHBOARD ${this.flights}/${GOAL} - ${Math.ceil(this.left)}s left`);
        this.checkAcc += dt;
        if (this.checkAcc >= 0.1) {
          this.checkAcc = 0;
          this.stepCrestCheck();
        }
      }
    } else {
      this.setHud('');
      const p = this.game.player.position;
      if (this.open() && (p.x - START_X) ** 2 + (p.z - CZ) ** 2 < 144 && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'washboard-flight', x: START_X, y: 1, z: CZ, r: 12, priority: 3, vehicleOk: true,
          label: `Fly 4 crests - ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`WASHBOARD - fly 4 crests, ${PAY.big} dollars`);
      } else if (!this.open()) {
        this.setHud(`WASHBOARD ${OPEN_H}:00-${CLOSE_H}:00`);
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.running, visible: this.group.visible, flights: this.flights, left: Math.ceil(this.left), open: this.open(), buggy: !!this.buggy || !!this.fallback };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.bumps?.dispose(); this.bumps = null;
    if (this.buggy && !this.buggy.destroyed && this.game.player.vehicle !== this.buggy) {
      try { this.game.removeVehicle(this.buggy); } catch { /* already gone */ }
    }
    this.buggy = null;
    this.fallback = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).washboardFlight;
  }
}
