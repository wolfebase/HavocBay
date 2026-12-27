/**
 * S3378 - Quay Container Surf, wave rebuild (-520, 233).
 * The wave is the clock: a tide wave runs the stack lane on its own, ping-pong
 * east to west, so only the box under the wave is wet. One offer at the lane
 * mouth (PAY.petty) starts a 120 s run: surf the 6 boxes while the wave is on
 * them. A dry-box surf costs 10 s. Six clean surfs pay PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import type { Vehicle } from '../entities/Vehicle';

const CX = -520, CZ = 233;
const NEAR = 300;
const RUN_TIME = 120;
const NEED = 6;
const BOX_X = [-514, -522, -530, -538, -546, -554];
const WAVE_MIN = -556, WAVE_MAX = -510, WAVE_HALF = 4.0;
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _col = new THREE.Color();

const WALL_COLS = [0xc24a28, 0x2f6f9f, 0x3d8a5a, 0xb89a2e, 0x7a4a9f, 0x9a3a3a, 0x2e7f7a, 0x5a6a78];

export class QuayContainerSurf implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private front = new THREE.Group(); // standing gate, lane, props, sign: always built
  private run = new THREE.Group(); // moving wave + lamps only: live runs only
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private shown = true;
  private running = false;
  private timeLeft = 0;
  private clean = 0;
  private surfered: boolean[] = [false, false, false, false, false, false];
  private waveX = WAVE_MAX;
  private lastWaveX = NaN;
  private waveDir = -1;
  private shownWet = -2;
  private batch: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private car: Vehicle | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2fd8c8', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private glowMat: THREE.MeshStandardMaterial;
  private signMat: THREE.MeshBasicMaterial;

  constructor(private game: Game) {
    (game as any).quayContainerSurf = this;
    this.group.name = 'quay-container-surf';
    this.group.add(this.front);
    this.group.add(this.run);
    this.run.visible = false;
    this.game.gfx.scene.add(this.group);
    this.glowMat = mats.unique({ color: 0xffffff, vertexColors: true, emissive: 0x2fd8c8, emissiveIntensity: 1.4, roughness: 0.4 });
    this.signMat = mats.uniqueBasic({ vertexColors: true });
    this.buildStatic();
    this.buildBatch();
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 1.5, color: 0x2fd8c8, owner: this.front });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#7ff5e6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private part(list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): void {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    const n = g.attributes.position.count;
    const cols = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { cols[i * 3] = r; cols[i * 3 + 1] = gg; cols[i * 3 + 2] = b; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    list.push(g);
  }

  private cyl(list: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0): void {
    const g = new THREE.CylinderGeometry(r, r, h, 10).toNonIndexed();
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    this.tint(g, hex);
    list.push(g);
  }

  private cone(list: THREE.BufferGeometry[], r: number, h: number, x: number, y: number, z: number, hex: number): void {
    const g = new THREE.ConeGeometry(r, h, 10).toNonIndexed();
    g.translate(x, y, z);
    this.tint(g, hex);
    list.push(g);
  }

  private tint(g: THREE.BufferGeometry, hex: number): void {
    const r = ((hex >> 16) & 255) / 255, gg = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
    const cols = new Float32Array(g.attributes.position.count * 3);
    for (let i = 0; i < g.attributes.position.count; i++) { cols[i * 3] = r; cols[i * 3 + 1] = gg; cols[i * 3 + 2] = b; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }

  private merged(list: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group): void {
    const geo = mergeGeometries(list, false);
    list.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.userData.hero = true;
    parent.add(mesh);
  }

  private buildStatic() {
    const main: THREE.BufferGeometry[] = [];
    const glow: THREE.BufferGeometry[] = [];
    const sign: THREE.BufferGeometry[] = [];
    // Stack walls: two rows of real-coloured containers, two high, either side of the lane.
    let ci = 0;
    for (let x = -556; x <= -508; x += 6) {
      for (const side of [-1, 1]) {
        const z = CZ + side * 7.4;
        for (let h = 0; h < 2; h++) {
          this.part(main, 6, 2.6, 2.6, x, 1.3 + h * 2.6, z, WALL_COLS[ci++ % WALL_COLS.length]);
          this.part(main, 6.1, 0.18, 2.7, x, 2.6 + h * 2.6, z, 0x22262a);
        }
      }
    }
    // West end cap, closing the lane.
    this.part(main, 2.6, 5.2, 15.4, -559.5, 2.6, CZ, 0x9a3a3a);
    // Six surf boxes in the lane: the boards. Ribs + a darker foot read as containers.
    for (let i = 0; i < BOX_X.length; i++) {
      const x = BOX_X[i];
      this.part(main, 4.6, 0.9, 3.6, x, 0.65, CZ, 0x2e7f7a);
      this.part(main, 4.75, 0.22, 3.75, x, 0.28, CZ, 0x1d3d3a);
      this.part(main, 4.75, 0.14, 3.75, x, 1.14, CZ, 0x9fd8cf);
      for (let r = 0; r < 4; r++) this.part(main, 0.16, 0.9, 3.7, x - 1.65 + r * 1.1, 0.65, CZ, 0x25695f);
      this.part(glow, 4.7, 0.08, 3.8, x, 1.25, CZ, 0x2fd8c8);
    }
    // Lane deck, gate poles, lamp poles: one vertex-colour mesh with the rest.
    this.part(main, 56, 0.2, 15.2, -532, 0.1, CZ, 0x8b939b);
    this.part(main, 0.25, 3.4, 0.25, -532, 1.9, CZ - 6.8, 0x5a6a78);
    this.part(main, 0.25, 3.4, 0.25, -532, 1.9, CZ + 6.8, 0x5a6a78);
    this.part(main, 0.25, 3.4, 0.25, -548, 1.9, CZ - 8.8, 0x5a6a78);
    this.part(main, 0.25, 3.4, 0.25, -510, 1.9, CZ + 8.8, 0x5a6a78);
    this.part(glow, 0.8, 0.35, 0.55, -532, 3.75, CZ - 6.8, 0x2fd8c8);
    this.part(glow, 0.8, 0.35, 0.55, -532, 3.75, CZ + 6.8, 0x2fd8c8);
    this.part(glow, 1.2, 0.7, 0.4, -510, 3.6, CZ + 8.8, 0x2fd8c8, 0, 0.4, 0);
    this.part(glow, 0.9, 0.6, 0.35, -548, 3.6, CZ - 8.8, 0x2fd8c8, 0, -0.3, 0);
    // East surf gate: posts, crossbeams, braces, feet, glow strip - reads on approach.
    for (const side of [-1, 1]) {
      this.part(main, 0.55, 5.6, 0.55, -505, 2.8, CZ + side * 6.5, 0x2e3136);
      this.part(main, 1.0, 0.18, 1.0, -505, 0.09, CZ + side * 6.5, 0x22262a);
      this.part(main, 0.25, 0.25, 2.6, -505, 4.9, CZ + side * 5.6, 0x2e3136, side * -0.5, 0, 0);
    }
    this.part(main, 0.6, 0.6, 13.6, -505, 5.3, CZ, 0x2e3136);
    this.part(main, 0.4, 0.4, 13.6, -505, 4.4, CZ, 0x5a6a78);
    this.part(glow, 0.2, 0.16, 13.4, -504.7, 5.3, CZ, 0x2fd8c8);
    // Strip props, merged in: crates, barrels, cones.
    this.part(main, 1.1, 1.1, 1.1, -556, 0.55, CZ + 8.6, 0x9a6b3d);
    this.part(main, 1.16, 0.14, 1.16, -556, 1.14, CZ + 8.6, 0x6b4a2e);
    this.part(main, 1.1, 1.1, 1.1, -554.7, 0.55, CZ + 8.9, 0x8a5f38);
    this.part(main, 1.0, 1.0, 1.0, -555.4, 1.65, CZ + 8.7, 0x9a6b3d);
    this.cyl(main, 0.45, 1.1, -508, 0.55, CZ + 8.6, 0x2a6b5a);
    this.cyl(main, 0.45, 1.1, -507.1, 0.55, CZ + 8.4, 0x3d8a5a);
    this.cyl(main, 0.45, 1.1, -507.6, 0.55, CZ + 9.4, 0x2f6f9f);
    for (let i = 0; i < 3; i++) {
      this.part(main, 0.5, 0.08, 0.5, -503 - i * 1.2, 0.04, CZ + 4.8, 0x22262a);
      this.cone(main, 0.32, 0.85, -503 - i * 1.2, 0.5, CZ + 4.8, 0xd8322a);
    }
    this.merged(main, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 }), this.front);
    this.merged(glow, this.glowMat, this.front);
    // SURF sign: dark panel + bright block letters, one vertex-colour mesh.
    const LX = -504.86, SY = 6.35;
    this.part(sign, 0.18, 1.25, 5.4, -505, SY, CZ, 0x0a2a28);
    const horiz = (zc: number, y: number) => this.part(sign, 0.14, 0.22, 0.95, LX, y, zc, 0x7ff5e6);
    const vert = (zc: number, y: number) => this.part(sign, 0.14, 0.88, 0.22, LX, y, zc, 0x7ff5e6);
    const L = [-1.65, -0.55, 0.55, 1.65].map((o) => CZ + o);
    horiz(L[0], SY + 0.44); horiz(L[0], SY); horiz(L[0], SY - 0.44); vert(L[0] - 0.36, SY + 0.22); vert(L[0] + 0.36, SY - 0.22);
    vert(L[1] - 0.36, SY); vert(L[1] + 0.36, SY); horiz(L[1], SY - 0.44);
    vert(L[2] - 0.36, SY); horiz(L[2], SY + 0.44); horiz(L[2], SY); vert(L[2] + 0.36, SY + 0.22); vert(L[2] + 0.36, SY - 0.22);
    vert(L[3] - 0.36, SY); horiz(L[3], SY + 0.44); horiz(L[3], SY);
    this.merged(sign, this.signMat, this.front);
  }

  // One SharedInst batch for everything that moves or toggles: wave (0), six box lamps (1..6), two pole heads (7..8).
  private buildBatch() {
    this.batch = inst.batch('box', 9, { owner: this.run });
    _col.set(0x2fd8c8);
    for (let i = 0; i < 9; i++) this.batch.setColorAt(i, _col);
    this.placeWave();
    for (let i = 0; i < BOX_X.length; i++) this.placeLamp(i, false);
    _m.makeScale(0.8, 0.35, 0.55); _m.setPosition(-532, 3.75, CZ - 6.8); this.batch.setMatrixAt(7, _m);
    _m.makeScale(0.8, 0.35, 0.55); _m.setPosition(-532, 3.75, CZ + 6.8); this.batch.setMatrixAt(8, _m);
  }

  private placeWave() {
    _m.makeScale(4, 0.7, 4.6); _m.setPosition(this.waveX, 0.55, CZ);
    this.batch?.setMatrixAt(0, _m);
    this.lastWaveX = this.waveX;
  }

  private placeLamp(i: number, on: boolean) {
    const s = on ? 1 : 0;
    _m.makeScale(0.5 * s, 0.4 * s, 0.5 * s); _m.setPosition(BOX_X[i], 1.45, CZ);
    this.batch?.setMatrixAt(i + 1, _m);
  }

  private spawnCar() {
    if (this.car) return;
    try {
      this.car = this.game.spawnVehicle('sedan', new THREE.Vector3(-507, 0.9, CZ + 11), Math.PI / 2, 0x2a6b5a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private wetIndex(): number {
    for (let i = 0; i < BOX_X.length; i++) if (Math.abs(this.waveX - BOX_X[i]) <= WAVE_HALF) return i;
    return -1;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume = 0.5) {
    (this.game as any).audio?.play(path, { volume, position: _v.set(CX, 1, CZ) });
  }

  start() {
    if (this.running || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'wave surf')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to surf`);
      return;
    }
    this.running = true;
    this.run.visible = true;
    this.shownWet = -2;
    this.spawnCar();
    this.timeLeft = RUN_TIME;
    this.clean = 0;
    this.surfered = [false, false, false, false, false, false];
    this.game.bus.emit('mission', { kind: 'start', id: 'quay-container-surf', text: 'Surf 6 boxes while the wave is on them' });
    this.game.hud.toast('WAVE SURF', `Ride the wave - 6 wet boxes in ${RUN_TIME}s`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.run.visible = false;
    this.removeCar();
    this.setHud('');
  }

  private endRun(ok: boolean) {
    this.running = false;
    this.run.visible = false;
    this.removeCar();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'quay-container-surf' });
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'wave surf' });
      this.game.hud.toast('WAVE SURF DONE', `+${PAY.job} dollars - 6 clean surfs`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.hud.toast('WAVE SURF OVER', `${this.clean} of 6 boxes surfed`);
    }
  }

  private surf(i: number) {
    if (!this.running || this.surfered[i]) return;
    if (this.wetIndex() === i) {
      this.surfered[i] = true;
      this.clean++;
      this.game.bus.emit('splash', { position: _v.set(BOX_X[i], 1.2, CZ), speed: 2, kind: 'surf' });
      this.sound('/assets/audio/kenney-interface-sounds/whoosh_001.ogg', 0.4);
      if (this.clean >= NEED) { this.endRun(true); return; }
      this.game.hud.toast(`WET SURF ${this.clean}/${NEED}`, 'Ride the wave to the next box');
    } else {
      this.timeLeft -= 10;
      this.game.hud.toast('DRY BOX', '-10 seconds - wait for the wave');
      this.sound('/assets/audio/kenney-interface-sounds/error_004.ogg', 0.4);
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      // Far: return before any other work. Never hide within 60 m of the player ride.
      if (this.shown) {
        const ride = this.game.player.vehicle;
        let rideNear = false;
        if (ride) { const rx = ride.position.x - CX, rz = ride.position.z - CZ; rideNear = rx * rx + rz * rz < 60 * 60; }
        if (!rideNear) { this.shown = false; this.group.visible = false; }
      }
      return;
    }
    if (!this.shown) { this.shown = true; this.group.visible = true; }
    const d = Math.min(dt, 0.05);
    this.glowMat.emissiveIntensity = 1.2 + Math.sin(this.game.time * 4) * 0.4;
    let wet = -1;
    if (this.running) {
      // The wave is the clock, and it only runs while a run is live. Rain quickens it.
      const raining = (this.game as any).weather?.raining === true;
      this.waveX += this.waveDir * (raining ? 3.7 : 3.2) * d;
      if (this.waveX < WAVE_MIN) { this.waveX = WAVE_MIN; this.waveDir = 1; }
      if (this.waveX > WAVE_MAX) { this.waveX = WAVE_MAX; this.waveDir = -1; }
      if (this.waveX !== this.lastWaveX) this.placeWave();
      wet = this.wetIndex();
      if (wet !== this.shownWet) {
        this.shownWet = wet;
        for (let i = 0; i < BOX_X.length; i++) this.placeLamp(i, i === wet);
      }
    }
    const p = this.game.player.position;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); }
      else {
        this.setHud(`WAVE SURF ${this.clean}/${NEED} - ${Math.ceil(this.timeLeft)}s`);
        this.game.frameBlips.push(this.blip);
        if (!this.game.player.vehicle && !this.game.dead) {
          for (let i = 0; i < BOX_X.length; i++) {
            if (this.surfered[i]) continue;
            const ddx = p.x - BOX_X[i], ddz = p.z - CZ;
            if (ddx * ddx + ddz * ddz < 11.6) {
              const isWet = i === wet;
              (this.game as any).interact?.offer({
                id: `quay-surf-box-${i}`, x: BOX_X[i], y: 1.2, z: CZ, r: 3.5, priority: 3,
                label: isWet ? `Surf the wet box - ${this.clean}/${NEED}` : `Surf box ${i + 1} - dry`,
                act: () => this.surf(i),
              });
            }
          }
        }
      }
      return;
    }
    this.setHud('');
    if (!this.game.player.vehicle && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'quay-surf-start', x: CX, y: 1, z: CZ, r: 6, priority: 3,
        label: `Wave Surf - ${PAY.petty} dollars for 6 wet boxes`,
        act: () => this.start(),
      });
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, running: this.running, clean: this.clean, wet: this.wetIndex(), waveX: Math.round(this.waveX), timeLeft: Math.round(this.timeLeft) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.ring?.remove(); this.ring = null;
    this.batch?.dispose(); this.batch = null;
    this.removeCar();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.glowMat.dispose();
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).quayContainerSurf;
  }
}
