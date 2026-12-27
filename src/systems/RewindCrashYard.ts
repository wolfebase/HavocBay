import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 1426, CZ = -794;
const NEAR = 300;
const RUN_S = 240, REWIND_S = 5, WINDOW_S = 6, MAX_REWINDS = 3;
const SNAP_EVERY = 0.25, SNAP_N = 28; // 7 s of history, 5 s back is index head-20
const START_X = CX - 20, START_Z = CZ + 12;
const BARRELS: ReadonlyArray<readonly [number, number]> = [
  [CX - 12, CZ - 8], [CX, CZ - 20], [CX + 14, CZ - 2], [CX + 22, CZ - 14], [CX + 10, CZ + 16], [CX - 6, CZ + 20],
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Snap { x: number; y: number; z: number; qx: number; qy: number; qz: number; qw: number; vx: number; vy: number; vz: number; wx: number; wy: number; wz: number; mask: number; hits: number }

export class RewindCrashYard implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f2a', size: 9 };
  private barrels!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private marshals: CharacterModel[] = [];
  private car: Vehicle | null = null;
  private active = false;
  private timeLeft = 0;
  private hits = 0;
  private mask = 0;
  private rewinds = 0;
  private paid = false;
  private windowLeft = 0;
  private crashCool = 0;
  private snapAcc = 0;
  private snaps: Snap[] = [];
  private head = 0;
  private snapCount = 0;
  private flash = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).rewindCrashYard = this;
    this.group.name = 'rewind-crash-yard';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-rewind-yard') ?? '{}').best) || 0; } catch { /* first run */ }
    this.build();
    this.game.bus.on('impact', (e) => this.onImpact(e.vehicle, e.force));
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'rewind-yard', name: 'CRASH YARD', glyph: 'R', bg: '#c75b12',
      rows: () => [{ t: 'Rewind Crash Yard', s: this.active ? `Barrels ${this.hits}/5 - ${Math.ceil(this.timeLeft)}s left` : this.isOpen() ? `Open - entry ${PAY.petty} dollars` : 'Closed 10:00-22:00', c: '#ffb35c' },
        { t: 'Start a run', s: `${PAY.petty} dollars`, act: () => this.start() }],
    });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb35c;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 22; }

  private ground(x: number, z: number): number { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ } return 31.4; }

  private build() {
    // dirt slab + ramp steps, merged into two meshes
    const slab = new THREE.BoxGeometry(72, 0.3, 56).toNonIndexed(); slab.translate(CX, this.ground(CX, CZ) - 0.12, CZ);
    const dirt = new THREE.Mesh(slab, mats.std({ color: 0x8a6a42, roughness: 1 }));
    dirt.receiveShadow = true; dirt.matrixAutoUpdate = false; dirt.updateMatrix();
    this.group.add(dirt);
    const steps: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) { const sx = CX + 14 + i * 2.1; const g = new THREE.BoxGeometry(4, 0.55 * (i + 1), 7).toNonIndexed(); g.translate(sx, this.ground(sx, CZ - 26) + 0.28 * (i + 1), CZ - 26); steps.push(g); }
    const top = new THREE.BoxGeometry(4.4, 0.5, 7).toNonIndexed();
    top.rotateZ(-0.42); top.translate(CX + 23.5, this.ground(CX + 23.5, CZ - 26) + 1.55, CZ - 26); steps.push(top);
    const geo = mergeGeometries(steps, false); steps.forEach((g) => g.dispose());
    if (geo) { const ramp = new THREE.Mesh(geo, mats.std({ color: 0x6f5230, roughness: 0.95 })); ramp.castShadow = false; ramp.receiveShadow = true; ramp.matrixAutoUpdate = false; ramp.updateMatrix(); this.group.add(ramp); }
    props.add(this.group, 'gantry', { x: START_X, y: this.ground(START_X, START_Z), z: START_Z, rotY: Math.PI / 2, text: 'REWIND\nCRASH YARD', color: 0xff9f2a });
    props.add(this.group, 'cones', { x: CX - 16, y: this.ground(CX - 16, CZ - 20), z: CZ - 20, rotY: 0.3 });
    props.add(this.group, 'cones', { x: CX + 26, y: this.ground(CX + 26, CZ + 8), z: CZ + 8, rotY: -0.4 });
    props.add(this.group, 'crates', { x: CX - 28, y: this.ground(CX - 28, CZ - 14), z: CZ - 14, rotY: 0.5 });
    props.add(this.group, 'crates', { x: CX + 28, y: this.ground(CX + 28, CZ + 20), z: CZ + 20, rotY: -0.3 });
    props.add(this.group, 'lamp', { x: CX - 24, y: this.ground(CX - 24, CZ + 24), z: CZ + 24 });
    props.add(this.group, 'floodlight', { x: CX + 30, y: this.ground(CX + 30, CZ - 22), z: CZ - 22, rotY: -0.6 });
    props.add(this.group, 'barrels', { x: CX - 28, y: this.ground(CX - 28, CZ + 24), z: CZ + 24, rotY: 0.2 });
    this.barrels = inst.batch('pole', BARRELS.length, { owner: this.group, color: 0xff5a1a });
    for (let i = 0; i < BARRELS.length; i++) { _m.makeScale(0.5, 1.15, 0.5); _m.setPosition(BARRELS[i][0], this.ground(BARRELS[i][0], BARRELS[i][1]), BARRELS[i][1]); this.barrels.setMatrixAt(i, _m); }
    this.ring = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.06, z: CZ, scale: 6, color: 0xff9f2a, owner: this.group });
    const spots: ReadonlyArray<readonly [number, number, number]> = [[CX - 26, CZ - 20, 0.4], [CX + 30, CZ - 24, -0.5], [CX + 30, CZ + 24, 2.6], [CX - 26, CZ + 26, 1.8]];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('worker', i % 2 === 1, () => 0.15 + i * 0.11));
      m.object.position.set(spots[i][0], this.ground(spots[i][0], spots[i][1]), spots[i][1]); m.object.rotation.y = spots[i][2];
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object); this.marshals.push(m);
    }
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.isOpen()) { this.game.hud.toast('CRASH YARD CLOSED', 'Open 10:00 to 22:00'); return; }
    if (!charge(this.game, PAY.petty, 'rewind crash yard entry')) this.game.hud.toast('ENTRY WAIVED', 'No cash - the yard lets you in');
    const kind = 'sports';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(START_X, this.ground(START_X, START_Z) + 1.1, START_Z), Math.PI / 2, 0xff9f2a);
    try { this.game.player.enter(this.car); } catch { /* player gets in by hand */ }
    this.active = true; this.timeLeft = RUN_S; this.hits = 0; this.mask = 0; this.rewinds = 0; this.paid = false;
    this.windowLeft = 0; this.crashCool = 0; this.snapAcc = 0; this.head = 0; this.snapCount = 0; this.snaps.length = 0;
    this.resetBarrels();
    this.game.bus.emit('mission', { kind: 'start', id: 'rewind-crash-yard', text: 'Hit 5 barrels - crash to rewind' });
    this.game.hud.toast('REWIND CRASH YARD', 'Hit 5 barrels. Crash, then hold the rewind prompt');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) });
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.windowLeft = 0; this.setHud('');
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    else if (this.car && this.game.player.vehicle === this.car) { try { this.game.player.exit(); } catch { /* already out */ } if (!this.car.destroyed) this.game.removeVehicle(this.car); }
    this.car = null;
  }

  private resetBarrels() {
    for (let i = 0; i < BARRELS.length; i++) { _m.makeScale(0.5, 1.15, 0.5); _m.setPosition(BARRELS[i][0], this.ground(BARRELS[i][0], BARRELS[i][1]), BARRELS[i][1]); this.barrels.setMatrixAt(i, _m); this.barrels.handles[i].setVisible(true); }
    this.barrels.instanceMatrix.needsUpdate = true;
  }

  private onImpact(vehicle: Vehicle, force: number) {
    if (this.disposed || !this.active || vehicle !== this.car || vehicle !== this.game.player.vehicle) return;
    if (this.crashCool > 0 || force < 8000) return;
    this.crashCool = 2;
    if (this.windowLeft > 0) return;
    if (this.rewinds >= MAX_REWINDS) { this.game.hud.toast('NO REWINDS LEFT', '3 rewinds used this run'); return; }
    this.windowLeft = WINDOW_S;
    this.game.hud.toast('CRASH!', `${Math.ceil(WINDOW_S)} seconds to hold REWIND`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) });
  }

  private recordSnap() {
    const v = this.car; if (!v || v.destroyed || !v.body.isValid()) return;
    const t = v.body.translation(), r = v.body.rotation(), lv = v.body.linvel(), av = v.body.angvel();
    if (this.head >= this.snaps.length) this.snaps.push({ x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1, vx: 0, vy: 0, vz: 0, wx: 0, wy: 0, wz: 0, mask: 0, hits: 0 });
    const s = this.snaps[this.head % SNAP_N];
    s.x = t.x; s.y = t.y; s.z = t.z; s.qx = r.x; s.qy = r.y; s.qz = r.z; s.qw = r.w;
    s.vx = lv.x; s.vy = lv.y; s.vz = lv.z; s.wx = av.x; s.wy = av.y; s.wz = av.z;
    s.mask = this.mask; s.hits = this.hits;
    this.head++; if (this.snapCount < SNAP_N) this.snapCount++;
  }

  private doRewind() {
    const v = this.car; if (!v || v.destroyed || !v.body.isValid() || this.snapCount === 0) return;
    const back = Math.min(20, this.snapCount - 1);
    const s = this.snaps[(this.head - 1 - back + SNAP_N * 2) % SNAP_N];
    v.body.setTranslation({ x: s.x, y: s.y, z: s.z }, true);
    v.body.setRotation({ x: s.qx, y: s.qy, z: s.qz, w: s.qw }, true);
    v.body.setLinvel({ x: s.vx, y: s.vy, z: s.vz }, true);
    v.body.setAngvel({ x: s.wx, y: s.wy, z: s.wz }, true);
    this.mask = s.mask; this.hits = s.hits;
    // discard snapshots after the restored one
    this.head -= back; this.snapCount -= back;
    for (let i = 0; i < BARRELS.length; i++) this.barrels.handles[i].setVisible((s.mask & (1 << i)) === 0);
    this.rewinds++; this.windowLeft = 0; this.crashCool = 1; this.flash = 1.2;
    this.game.hud.toast('REWOUND 5 SECONDS', `Rewind ${this.rewinds} of ${MAX_REWINDS} - try it again`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(CX, this.ground(CX, CZ) + 1, CZ) });
  }

  private checkBarrels() {
    const v = this.car; if (!v) return;
    const p = v.position;
    for (let i = 0; i < BARRELS.length; i++) {
      if (this.mask & (1 << i)) continue;
      const dx = p.x - BARRELS[i][0], dz = p.z - BARRELS[i][1];
      if (dx * dx + dz * dz < 5.8) {
        this.mask |= 1 << i; this.hits++; this.barrels.handles[i].setVisible(false);
        this.game.hud.toast('BARREL DOWN', `${this.hits} of 5`);
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(BARRELS[i][0], this.ground(BARRELS[i][0], BARRELS[i][1]) + 1, BARRELS[i][1]) });
        if (this.hits >= 5 && !this.paid) { this.paid = true; const big = this.rewinds >= 2; const amt = big ? PAY.score : PAY.job; this.game.bus.emit('cash', { amount: amt, reason: 'rewind crash yard' }); this.game.bus.emit('mission', { kind: 'pass', id: 'rewind-crash-yard' }); this.game.hud.toast(big ? 'REWIND LEGEND' : 'YARD CLEAR', `+${amt} dollars`); }
      }
    }
    if (this.hits > this.best) { this.best = this.hits; try { localStorage.setItem('havocbay-rewind-yard', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    if (this.flash > 0) { this.flash -= dt; if (this.ring) { this.ring.set(CX, this.ground(CX, CZ) + 0.06, CZ, 6 + Math.max(0, this.flash) * 10); this.ring.setColor(this.flash > 0 ? 0x66ffe0 : 0xff9f2a); } }
    for (const m of this.marshals) if (Math.abs(cam.x - m.object.position.x) < 130 && Math.abs(cam.z - m.object.position.z) < 130) m.update(dt);
    const p = this.game.player.position;
    const atGate = (p.x - START_X) ** 2 + (p.z - START_Z) ** 2 < 49;
    if (!this.active) {
      if (atGate && !this.game.dead) {
        (this.game as any).interact?.offer({ id: 'rewind-crash-yard-start', x: START_X, y: this.ground(START_X, START_Z) + 1, z: START_Z, r: 7, priority: 4, vehicleOk: true, label: this.isOpen() ? `Crash Yard - entry ${PAY.petty} dollars` : 'Crash Yard - closed 10:00-22:00', act: () => this.start() });
        this.setHud(this.isOpen() ? 'Crash Yard - hit 5 barrels, crash to rewind' : '');
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt; if (this.crashCool > 0) this.crashCool -= dt;
    if (this.windowLeft > 0) {
      this.windowLeft -= dt;
      if (this.windowLeft <= 0) { this.windowLeft = 0; this.game.hud.toast('REWIND WINDOW MISSED', 'Crash again to open it'); }
      else (this.game as any).interact?.offer({ id: 'rewind-crash-yard-rewind', x: this.car?.position.x ?? CX, y: this.car ? this.ground(this.car.position.x, this.car.position.z) + 1 : this.ground(CX, CZ) + 1, z: this.car?.position.z ?? CZ, r: 8, priority: 9, vehicleOk: true, hold: 0.5, label: `REWIND 5 SECONDS - ${Math.ceil(this.windowLeft)}s left`, act: () => this.doRewind() });
    }
    if (this.car && !this.car.destroyed && this.game.player.vehicle === this.car) {
      this.snapAcc += dt; if (this.snapAcc >= SNAP_EVERY) { this.snapAcc = 0; this.recordSnap(); }
      this.checkBarrels();
    }
    if (this.timeLeft <= 0) { this.game.bus.emit('mission', { kind: this.paid ? 'pass' : 'fail', id: 'rewind-crash-yard' }); this.game.hud.toast('RUN OVER', this.paid ? 'Yard clear' : `Barrels ${this.hits} of 5`); this.stop(); return; }
    this.setHud(`CRASH YARD ${this.hits}/5 - ${Math.ceil(this.timeLeft)}s - rewinds ${MAX_REWINDS - this.rewinds}${this.windowLeft > 0 ? ' - HOLD REWIND' : ''}`);
  }

  private setHud(s: string) { if (s === this.lastHud || !this.hud) return; this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none'; }

  debug() { return { active: this.active, visible: this.group.visible, hits: this.hits, rewinds: this.rewinds, windowLeft: Math.ceil(this.windowLeft), timeLeft: Math.ceil(this.timeLeft), open: this.isOpen() }; }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    if (this.ring) { this.ring.remove(); this.ring = null; }
    if (this.barrels) this.barrels.dispose();
    this.hud?.remove();
    delete (this.game as any).rewindCrashYard;
  }
}
