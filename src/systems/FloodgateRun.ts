/**
 * S1030 Floodgate Run - race the rising water street by street.
 * At (-96, 368) in the beach park, checkpoints down the x = -82 road,
 * 15:00-22:00. In your own car, an interact.offer (vehicleOk)
 * starts a 90-second run: 4 flood checkpoints in order, each crossed before
 * the water reaches it pays PAY.petty (+25% while wanted), finishing pays
 * PAY.score. The water rises 0.4 m per checkpoint; a checkpoint flooded first
 * costs 10 s off the clock and pays nothing. FlashFlood (game.feature) and
 * game.weather are polled with ?. - a live FlashFlood starts the water
 * higher and floods checkpoints sooner; otherwise the fallback is this
 * feature's own rising water plane. Perf: one water plane, four SharedInst
 * rings, one beam, one blip, skip outside hours / on foot / when far.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -96, CZ = 368;
const NEAR = 320, OPEN_H = 15, CLOSE_H = 22;
const RUN_T = 90, CAPTURE_R = 9, RISE_PER = 0.4, FLOOD_COST = 10, COOLDOWN = 15;
// Rings sit flat on the x = -82 road (drivable, no posts in the lanes);
// gate posts stand on the pavements at x = -93.5 / -70.5, clear of cross streets.
const CHECKPOINTS: readonly (readonly [number, number])[] = [
  [-82, 311], [-82, 270], [-82, 229], [-82, 188],
];
// seconds from run start by which each checkpoint must be taken, else flooded
const FLOOD_AT: readonly number[] = [22, 44, 66, 88];
const WATER_X0 = -110, WATER_X1 = -54, WATER_Z0 = 170, WATER_Z1 = 385;
const BASE_Y = -0.25;

export class FloodgateRun implements System {
  static anchor = { x: CX, z: CZ, r: 200 };

  private group = new THREE.Group();
  private waterMat: THREE.MeshBasicMaterial;
  private waterMesh: THREE.Mesh;
  private waterGeo: THREE.BufferGeometry;
  private rings: InstHandle[] = [];
  private beam!: InstHandle;
  private startRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#3fd4ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private elapsed = 0;
  private waterLevel = 0;
  private flooded: boolean[] = [false, false, false, false];
  private taken: boolean[] = [false, false, false, false];
  private cooldown = 0;
  private flashFloodActive = false;
  private raining = false;
  private runs = 0;
  private best = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).floodgateRun = this;
    this.group.name = 'floodgate-run';
    this.group.userData.hero = true;
    this.waterMat = mats.uniqueBasic({ color: 0x2e9fd8, transparent: true, opacity: 0.62, depthWrite: false, side: THREE.DoubleSide });
    this.waterGeo = new THREE.PlaneGeometry(WATER_X1 - WATER_X0, WATER_Z1 - WATER_Z0).rotateX(-Math.PI / 2);
    this.waterMesh = new THREE.Mesh(this.waterGeo, this.waterMat);
    this.waterMesh.position.set((WATER_X0 + WATER_X1) / 2, BASE_Y, (WATER_Z0 + WATER_Z1) / 2);
    this.waterMesh.name = 'floodgate-water';
    this.waterMesh.visible = false;
    this.waterMesh.frustumCulled = false;
    this.group.add(this.waterMesh);
    this.buildGates();
    for (const [x, z] of CHECKPOINTS) {
      const h = inst.add('ring', { x, y: 0.08, z, scale: 5, color: 0x3fd4ff, owner: this.group });
      h.setVisible(false);
      this.rings.push(h);
    }
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 2.2, sy: 26, sz: 2.2, color: 0x3fd4ff, owner: this.group });
    this.beam.setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 6, color: 0xffd23f, owner: this.group });
    game.gfx.scene.add(this.group);
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#a8e6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'You went down in the flood'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'floodgate-run', name: 'FLOODGATE', glyph: 'W', bg: '#14608a',
        rows: () => [
          { t: 'Floodgate Run', s: this.state === 'active' ? `Checkpoint ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left, water ${this.waterLevel.toFixed(1)}m` : this.hoursOpen() ? `4 checkpoints in 90s, each ${PAY.petty} dollars, finish ${PAY.score} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#3fd4ff' },
          { t: 'Start a run', s: this.state === 'active' ? 'Run live' : `Drive to the gate at -96, 368 - finish pays ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible,
      idx: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      waterLevel: +this.waterLevel.toFixed(2), flooded: this.flooded.filter(Boolean).length,
      open: this.hoursOpen(), runs: this.runs, best: this.best,
      flashFloodActive: this.flashFloodActive, raining: this.raining, x: CX, z: CZ,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private buildGates() {
    const parts: THREE.BufferGeometry[] = [];
    const paint = (g: THREE.BufferGeometry, hex: number) => {
      const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      return g;
    };
    // two gate posts + crossbar at the start, and a post at each checkpoint
    const post = (x: number, z: number, hex: number) => {
      parts.push(paint(new THREE.BoxGeometry(0.7, 5.2, 0.7).toNonIndexed().translate(x, 2.6, z), hex));
    };
    post(CX - 4.5, CZ, 0xffd23f); post(CX + 4.5, CZ, 0xffd23f);
    parts.push(paint(new THREE.BoxGeometry(9.8, 0.6, 0.6).toNonIndexed().translate(CX, 5.0, CZ), 0xffd23f));
    for (const [x, z] of CHECKPOINTS) { post(x - 11.5, z, 0x2e9fd8); post(x + 11.5, z, 0x2e9fd8); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.name = 'floodgate-gates';
    this.group.add(mesh);
  }

  private pollWorld() {
    this.flashFloodActive = false;
    try {
      const ff = this.game.feature<{ debug?: () => { active?: boolean } }>('FlashFlood');
      if (ff?.debug) this.flashFloodActive = ff.debug().active === true;
    } catch { /* FlashFlood may be streamed out */ }
    const w = (this.game as any).weather;
    this.raining = w?.raining === true || w?.name === 'rain' || w?.name === 'storm' || (w?.cur?.rain ?? 0) > 0.3;
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || !this.hoursOpen()) return;
    if (!this.game.player.vehicle || this.game.dead) return;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 10) return;
    this.pollWorld();
    this.state = 'active';
    this.idx = 0;
    this.elapsed = 0;
    this.timeLeft = RUN_T;
    this.waterLevel = this.flashFloodActive ? RISE_PER : 0;
    this.flooded = [false, false, false, false];
    this.taken = [false, false, false, false];
    this.waterMesh.visible = true;
    this.waterMesh.position.y = BASE_Y + this.waterLevel;
    this.syncMarkers();
    this.game.bus.emit('mission', { kind: 'start', id: 'floodgate-run', text: 'Race the rising water - 4 checkpoints' });
    this.game.hud.toast('FLOODGATE RUN', `Beat the water through 4 checkpoints - finish pays ${PAY.score} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
  }

  private syncMarkers() {
    for (let i = 0; i < CHECKPOINTS.length; i++) {
      const [x, z] = CHECKPOINTS[i];
      this.rings[i].set(x, 0.08 + this.waterLevel, z, this.taken[i] ? 3 : 5);
      this.rings[i].setColor(this.taken[i] ? 0x3cdc5a : this.flooded[i] ? 0xff4444 : 0x3fd4ff);
      this.rings[i].setVisible(this.state === 'active');
    }
    if (this.state === 'active' && this.idx < CHECKPOINTS.length) {
      const [x, z] = CHECKPOINTS[this.idx];
      this.beam.setTRS(x, this.waterLevel, z, 2.2, 26, 2.2);
      this.beam.setVisible(true);
    } else {
      this.beam.setVisible(false);
    }
    this.startRing.setVisible(this.state === 'idle' && this.hoursOpen());
  }

  private riseWater() {
    this.waterLevel = Math.min(2.4, this.waterLevel + RISE_PER);
    this.waterMesh.position.y = BASE_Y + this.waterLevel;
    this.waterMat.opacity = Math.min(0.85, 0.55 + this.waterLevel * 0.08);
  }

  private takeCheckpoint() {
    const [x, z] = CHECKPOINTS[this.idx];
    this.taken[this.idx] = true;
    let pay: number = PAY.petty;
    let note = '';
    if (this.game.wanted.level > 0) { pay = Math.round(pay * 1.25); note += ' +25% wanted'; }
    if (this.flashFloodActive) { pay = Math.round(pay * 1.5); note += ' +50% flood surge'; }
    if (!this.flooded[this.idx]) {
      this.game.bus.emit('cash', { amount: pay, reason: 'Floodgate checkpoint' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'floodgate-run', text: `Checkpoint ${this.idx + 1}/4` });
      this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/4`, `+${pay} dollars${note} - water +${RISE_PER} m`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
      this.riseWater();
    } else {
      this.game.hud.toast(`CHECKPOINT ${this.idx + 1}/4 FLOODED`, 'Too late - no pay, water +0.4 m');
      this.sound('/assets/audio/kenney-interface-sounds/back_001.ogg', 0.5);
      this.riseWater();
    }
    this.idx++;
    if (this.idx >= CHECKPOINTS.length) {
      const used = RUN_T - this.timeLeft;
      if (this.best <= 0 || used < this.best) { this.best = Math.round(used); this.save(); }
      this.finish(true, '');
    } else {
      this.syncMarkers();
    }
  }

  private floodCheckpoint() {
    this.flooded[this.idx] = true;
    this.timeLeft = Math.max(0, this.timeLeft - FLOOD_COST);
    this.riseWater();
    this.game.hud.toast(`CHECKPOINT ${this.idx + 1} FLOODED!`, `Water reached it first - -${FLOOD_COST} s`);
    this.sound('/assets/audio/kenney-interface-sounds/drop_001.ogg', 0.5);
    this.syncMarkers();
    if (this.timeLeft <= 0) this.finish(false, 'The water swallowed the clock');
  }

  private finish(ok: boolean, why: string) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.cooldown = COOLDOWN;
    this.waterMesh.visible = false;
    this.runs++;
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'Floodgate Run finish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'floodgate-run' });
      this.game.hud.toast('FLOODGATE CLEARED!', `All 4 checkpoints - +${PAY.score} dollars in ${Math.round(RUN_T - this.timeLeft)} s`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.7);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'floodgate-run' });
      this.game.hud.toast('FLOODGATE LOST', why || 'Out of time - the streets went under');
    }
    this.syncMarkers();
    this.setHud('');
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* audio optional */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-floodgate') ?? '{}').best) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-floodgate', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    if (this.cooldown > 0) this.cooldown = Math.max(0, this.cooldown - dt);
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.hoursOpen();
    this.startRing.setVisible(this.state === 'idle' && open && this.cooldown <= 0);
    this.pollWorld();
    const p = this.game.player.position;
    const distStart = Math.hypot(p.x - CX, p.z - CZ);

    if (this.state === 'idle') {
      if (open && this.cooldown <= 0 && this.game.player.vehicle && !this.game.dead && distStart < 8) {
        (this.game as any).interact?.offer({
          id: 'floodgate-run', x: CX, y: 1, z: CZ, r: 8, priority: 3, vehicleOk: true,
          label: `Floodgate Run - 4 checkpoints, finish ${PAY.score} dollars`,
          act: () => this.start(),
        });
        this.setHud(`FLOODGATE RUN - 15:00-22:00 - 4 checkpoints in 90 s, finish ${PAY.score} dollars${this.best ? ` - best ${this.best} s` : ''}${this.flashFloodActive ? ' - FLOOD SURGE live' : ''}${this.raining ? ' - raining' : ''}`);
      } else if (open && distStart < 40 && !this.game.player.vehicle) {
        this.setHud('FLOODGATE RUN - get in a car to start - 15:00-22:00');
      } else {
        this.setHud(open ? '' : `FLOODGATE RUN - closed, opens 15:00`);
      }
      return;
    }

    // active run
    if (!this.game.player.vehicle || this.game.dead) { this.finish(false, this.game.dead ? 'You went down in the flood' : 'You left the car - run abandoned'); return; }
    this.elapsed += dt;
    this.timeLeft -= dt;
    // water reaches the next checkpoint on its flood deadline (sooner in a live flood)
    const deadline = FLOOD_AT[this.idx] - (this.flashFloodActive ? 3 : 0);
    if (!this.flooded[this.idx] && this.elapsed >= deadline) this.floodCheckpoint();
    if (this.state !== 'active') return; // floodCheckpoint may have ended the run
    const [tx, tz] = CHECKPOINTS[this.idx];
    if (Math.hypot(p.x - tx, p.z - tz) < CAPTURE_R) this.takeCheckpoint();
    if (this.state !== 'active') return;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the streets went under'); return; }
    // gentle water shimmer + pulsing beam, no allocations
    const pulse = 1 + Math.sin(this.game.time * 4) * 0.12;
    this.rings[this.idx].set(tx, 0.08 + this.waterLevel, tz, 5 * pulse);
    this.beam.setTRS(tx, this.waterLevel, tz, 2.2 * pulse, 26 * pulse, 2.2 * pulse);
    this.blip.x = tx; this.blip.z = tz;
    this.blip.color = this.flooded[this.idx] ? '#ff4444' : '#3fd4ff';
    this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.setHud(`FLOODGATE ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)} s - water ${this.waterLevel.toFixed(1)} m${this.game.wanted.level > 0 ? ' - wanted +25%' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.waterGeo.dispose();
    this.waterMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.waterGeo) m.geometry.dispose(); });
    for (const h of this.rings) h.remove();
    this.beam.remove();
    this.startRing.remove();
    this.hud?.remove();
    delete (this.game as any).floodgateRun;
  }
}
