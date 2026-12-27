/**
 * S1958 Parking Palace - the smallest spot in the city.
 * The fun is geometry, not speed: the bay is 2.0 m wide for a 2.17 m SUV,
 * so you inch in at an angle, straighten without swinging a corner over a
 * line, and stop dead centred. Hours 12:00-20:00, start on the sidewalk at
 * (153, -41), 11 m off the x=164 road. Park centred within 0.3 m in 2 minutes
 * pays PAY.gig; a line touch costs 10 s, a collision over 4 m/s costs 10 s.
 * 1 challenge car + 2 flanking parked cars, 1 line batch (R3), 1 blip,
 * centre check 10 Hz only in a car, camera > 300 m returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';

const CX = 164, CZ = -41;          // road centre / anchor
const SX = 153, SZ = -41;          // sidewalk start, 11 m off the road centre
const BX = 153, BZ = -41;          // bay centre
const BAY_W = 2.0, BAY_L = 6.0;    // bay width (x) x length (z): 1.7 m narrower than a 3.7 m diagonal, 0.17 m under the SUV
const NEAR = 300;
const RUN_S = 120;                 // 2 minutes
const CENTRE_TOL = 0.3;            // metres from the bay centre
const Z_TOL = 1.0;                 // metres along the bay
const HEAD_TOL = 0.14;             // radians off straight (either way)
const STAGE_X = 164, STAGE_Z = -52;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _col = new THREE.Color();

export class ParkingPalace implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private disposed = false;
  private lines!: InstBatch;
  private ring!: InstHandle;
  private centreTick!: InstHandle;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastRingCol = -1;

  private running = false;
  private fallback = false;
  private timeLeft = 0;
  private penalties = 0;
  private stableT = 0;
  private tickAcc = 0;
  private lineOut = false;
  private lineCd = 0;
  private hitCd = 0;
  private lastOffset = 99;
  private cars: Vehicle[] = [];
  private challenge: Vehicle | null = null;
  private propCar: THREE.Group | null = null;
  private best = 99;

  constructor(private game: Game) {
    (game as any).parkingPalace = this;
    this.group.name = 'parking-palace';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    try { this.best = Number(localStorage.getItem('havocbay-parking-palace-best')) || 99; } catch { /* first run */ }
    this.build();
    this.makeFlankers();
    this.lines = inst.batch('box', 6, { owner: this.group });
    this.lines.setColorAt(0, _col.setHex(0xf5f2e8));
    this.lines.setColorAt(1, _col.setHex(0xf5f2e8));
    this.lines.setColorAt(2, _col.setHex(0xf5f2e8));
    this.lines.setColorAt(3, _col.setHex(0xf5f2e8));
    this.lines.setColorAt(4, _col.setHex(0xffd23f));
    this.lines.setColorAt(5, _col.setHex(0xffd23f));
    _q.identity();
    _m.compose(_p.set(BX - BAY_W / 2, 0.03, BZ), _q, _s.set(0.12, 0.04, BAY_L));
    this.lines.setMatrixAt(0, _m);
    _m.compose(_p.set(BX + BAY_W / 2, 0.03, BZ), _q, _s.set(0.12, 0.04, BAY_L));
    this.lines.setMatrixAt(1, _m);
    _m.compose(_p.set(BX, 0.03, BZ - BAY_L / 2), _q, _s.set(BAY_W, 0.04, 0.12));
    this.lines.setMatrixAt(2, _m);
    _m.compose(_p.set(BX, 0.03, BZ + BAY_L / 2), _q, _s.set(BAY_W, 0.04, 0.12));
    this.lines.setMatrixAt(3, _m);
    _m.compose(_p.set(BX, 0.03, BZ), _q, _s.set(0.08, 0.04, BAY_L - 0.3));
    this.lines.setMatrixAt(4, _m);
    _m.compose(_p.set(BX, 0.03, BZ), _q, _s.set(BAY_W - 0.3, 0.04, 0.08));
    this.lines.setMatrixAt(5, _m);
    this.ring = inst.add('ring', { x: BX, y: 0.06, z: BZ, scale: 1.35, color: 0xffd23f, owner: this.group });
    this.centreTick = inst.add('ringThin', { x: BX, y: 0.07, z: BZ, scale: 0.35, color: 0x3cdc5a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'parkingpalace', name: 'PARKING PALACE', glyph: 'P', bg: '#b8860b',
        rows: () => [
          { t: 'Smallest spot in the city', s: this.running ? `Centred ${this.lastOffset.toFixed(2)} m - ${Math.ceil(Math.max(0, this.timeLeft))}s` : `Open 12:00-20:00 - best ${this.best < 99 ? this.best.toFixed(2) + ' m' : 'none'}`, c: '#ffd23f' },
          { t: 'Inch the SUV into the bay', s: `Centre within 0.3 m - finish +${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 12 && h < 20; }
  busy(): boolean { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible, open: this.open(), offset: +this.lastOffset.toFixed(2), timeLeft: Math.max(0, Math.ceil(this.timeLeft)), penalties: this.penalties, best: this.best < 99 ? +this.best.toFixed(2) : null, fallback: this.fallback };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _p.set(SX, 2, SZ) }); } catch { /* audio optional */ }
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private build() {
    const addBox = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    // Bay pad: a tight asphalt slab, a touch wider than the lines so the bay reads as built.
    const pad: THREE.BufferGeometry[] = [];
    addBox(pad, BAY_W + 0.7, 0.08, BAY_L + 0.7, BX, 0.04, BZ);
    addBox(pad, BAY_W + 1.6, 0.12, 0.5, BX, 0.06, BZ - BAY_L / 2 - 0.55);
    addBox(pad, BAY_W + 1.6, 0.12, 0.5, BX, 0.06, BZ + BAY_L / 2 + 0.55);
    this.merged(pad, mats.std({ color: 0x2e3338, roughness: 0.95 }));
    // Entry palace: two posts + beam on the road side of the bay, gold trim.
    const steel: THREE.BufferGeometry[] = [];
    addBox(steel, 0.5, 4.6, 0.5, 154.9, 2.3, BZ - BAY_L / 2 - 0.4);
    addBox(steel, 0.5, 4.6, 0.5, 154.9, 2.3, BZ + BAY_L / 2 + 0.4);
    addBox(steel, 0.5, 0.7, BAY_L + 1.8, 154.9, 4.35, BZ);
    const trim: THREE.BufferGeometry[] = [];
    addBox(trim, 0.56, 0.18, BAY_L + 1.9, 154.9, 4.0, BZ);
    addBox(trim, 0.18, 4.6, 0.18, 155.2, 2.3, BZ - BAY_L / 2 - 0.4);
    addBox(trim, 0.18, 4.6, 0.18, 155.2, 2.3, BZ + BAY_L / 2 + 0.4);
    this.merged(steel, mats.std({ color: 0x46505a, roughness: 0.45, metalness: 0.7 }));
    this.merged(trim, mats.std({ color: 0xd8a832, roughness: 0.35, metalness: 0.85, emissive: 0x664d08, emissiveIntensity: 0.5 }));
    // A small raised podium for the judge's chair on the far side of the bay.
    const pod: THREE.BufferGeometry[] = [];
    addBox(pod, 2.6, 0.5, 1.6, BX - 2.6, 0.25, BZ);
    addBox(pod, 2.6, 0.15, 1.6, BX - 2.6, 0.57, BZ);
    this.merged(pod, mats.look('concrete'));
    // Dressing: gantry over the road, PARK neon, cones, sign and lamp on the sidewalk.
    props.add(this.group, 'gantry', { x: CX, z: CZ - 11, text: 'PARKING PALACE', color: 0xffd23f });
    props.add(this.group, 'neon', { x: SX, y: 4.2, z: SZ, rotY: -Math.PI / 2, text: 'PARK', color: 0xffd23f });
    props.add(this.group, 'cones', { x: 150.2, z: -35.5, rotY: 0.3, color: 0xff5a2a });
    props.add(this.group, 'sign', { x: 150.6, z: -46.5, rotY: Math.PI / 2, text: 'SPOT\n1.0 m', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 150.4, z: -38.5, color: 0xffe2a0 });
    props.add(this.group, 'crates', { x: 150.2, z: -44.5, rotY: 0.35, color: 0xb07a3a });
    props.add(this.group, 'barrier', { x: 150.6, z: -33.5, rotY: -0.2, color: 0xff5a2a });
  }

  private spawnCar(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try {
      if (!('suv' in VEHICLE_SPECS) && !('sedan' in VEHICLE_SPECS)) return null;
      if (typeof this.game.spawnVehicle !== 'function') return null;
      const v = this.game.spawnVehicle(kind in VEHICLE_SPECS ? kind : 'sedan', new THREE.Vector3(x, 0.9, z), yaw, color);
      v.input.handbrake = true;
      this.cars.push(v);
      return v;
    } catch { return null; }
  }

  private makeFlankers() {
    this.spawnCar('sedan', BX, BZ - 7.5, 0, 0x2a6fd8);
    this.spawnCar('suv', BX, BZ + 7.5, 0, 0xc8322a);
  }

  private makePropCar() {
    if (this.propCar) return;
    const g = new THREE.Group();
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number) => { const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed(); geo.translate(x, y, z); parts.push(geo); };
    add(2.0, 0.6, 3.9, 0, 0.55, 0); add(1.8, 0.5, 2.0, 0, 1.05, -0.3); add(2.06, 0.12, 4.0, 0, 0.28, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) { this.myGeos.push(geo); const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8a832, roughness: 0.4, metalness: 0.5 })); mesh.castShadow = false; g.add(mesh); }
    g.position.set(STAGE_X, 0, STAGE_Z);
    this.group.add(g);
    this.propCar = g;
  }

  start() {
    if (this.running || this.disposed || !this.open() || this.game.dead) return;
    this.challenge = null;
    this.fallback = false;
    if (this.game.player.vehicle) {
      this.challenge = this.game.player.vehicle;
    } else {
      this.challenge = this.spawnCar('suv' in VEHICLE_SPECS ? 'suv' : 'sedan', STAGE_X, STAGE_Z, Math.PI, 0xd8a832);
      if (!this.challenge) { this.fallback = true; this.makePropCar(); }
    }
    this.running = true;
    this.timeLeft = RUN_S;
    this.penalties = 0;
    this.stableT = 0;
    this.tickAcc = 0;
    this.lineOut = false;
    this.lineCd = 0;
    this.hitCd = 0;
    this.lastOffset = 99;
    this.game.bus.emit('mission', { kind: 'start', id: 'parking-palace', text: 'Park the SUV centred in the 2 m bay' });
    this.game.hud.toast('PARKING PALACE', this.fallback ? `Centre yourself in the bay - +${PAY.gig} dollars` : `Inch in, straighten, stop centred - +${PAY.gig} dollars`);
    this.sound();
  }

  stop() { if (this.running) this.finish(false); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean) {
    if (!this.running) return;
    this.running = false;
    this.stableT = 0;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'parking palace centre' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'parking-palace' });
      this.game.hud.toast('DEAD CENTRE', `${this.lastOffset.toFixed(2)} m off - +${PAY.gig} dollars`);
      if (this.lastOffset < this.best) {
        this.best = this.lastOffset;
        try { localStorage.setItem('havocbay-parking-palace-best', String(this.best)); } catch { /* private mode */ }
      }
      this.sound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'parking-palace' });
      this.game.hud.toast('NOT CENTRED', this.timeLeft <= 0 ? 'The palace closes its gates' : 'The bay keeps its secret');
    }
    this.setHud('');
  }

  private penalise(reason: string) {
    this.timeLeft -= 10;
    this.penalties++;
    this.game.hud.toast(reason, '-10 s');
    this.sound();
    if (this.timeLeft <= 0) this.finish(false);
  }

  /** Corners of the car in world XZ, using its live yaw. True if any corner is past a bay line while angled. */
  private cornerOut(v: Vehicle): boolean {
    const hx = v.spec.hx, hz = v.spec.hz;
    const cs = Math.cos(v.yaw), sn = Math.sin(v.yaw);
    for (let i = 0; i < 4; i++) {
      const lx = (i & 1) ? hx : -hx;
      const lz = (i & 2) ? hz : -hz;
      const wx = v.position.x + lx * cs + lz * sn;
      if (wx < BX - BAY_W / 2 || wx > BX + BAY_W / 2) return true;
    }
    return false;
  }

  private headingOff(v: Vehicle): number {
    const a = Math.atan2(Math.sin(v.yaw), Math.cos(v.yaw));
    return Math.min(Math.abs(a), Math.abs(Math.PI - Math.abs(a)));
  }

  private tick() {
    const v = this.game.player.vehicle;
    if (!this.running) return;
    if (this.fallback || !v) {
      // Degraded path: no spawnable car, judge the player on foot at the bay.
      if (this.fallback && !v) {
        const p = this.game.player.position;
        const off = Math.abs(p.x - BX);
        this.lastOffset = off;
        if (off < CENTRE_TOL && Math.abs(p.z - BZ) < Z_TOL) { this.stableT += 0.1; if (this.stableT >= 1) this.finish(true); }
        else this.stableT = 0;
      }
      return;
    }
    const off = Math.abs(v.position.x - BX);
    this.lastOffset = off;
    this.lineCd -= 0.1;
    this.hitCd -= 0.1;
    // Line touch: angled while a corner is past a line.
    if (Math.abs(v.position.z - BZ) < BAY_L / 2 + 0.6 && Math.abs(v.speed) > 0.2) {
      const out = this.cornerOut(v) && this.headingOff(v) > 0.21;
      if (out && !this.lineOut && this.lineCd <= 0) { this.lineCd = 2.5; this.penalise('LINE TOUCH'); }
      this.lineOut = out;
    } else this.lineOut = false;
    // Hard collision: speed lost over 4 m/s in one physics step.
    if (v.impact > 4 && this.hitCd <= 0) { this.hitCd = 2; this.penalise('HARD HIT'); }
    // Win: stopped, centred, straight, inside the bay.
    const aligned = this.headingOff(v) < HEAD_TOL;
    if (Math.abs(v.speed) < 0.4 && off < CENTRE_TOL && Math.abs(v.position.z - BZ) < Z_TOL && aligned) {
      this.stableT += 0.1;
      if (this.stableT >= 1) this.finish(true);
    } else this.stableT = 0;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    // Ring pulses while a park is live, steady gold otherwise.
    const col = this.running ? (Math.sin(this.game.time * 6) > 0 ? 0x3cdc5a : 0xffd23f) : 0xffd23f;
    if (col !== this.lastRingCol) { this.lastRingCol = col; this.ring.setColor(col); }
    this.ring.setVisible(true);
    this.centreTick.setVisible(this.running);
    if (this.open()) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atStart = (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36;
    const interact = (this.game as any).interact;
    if (this.open() && !this.game.dead && !this.running && atStart) {
      interact?.offer({
        id: 'parking-palace-start', x: SX, y: 1, z: SZ, r: 6, priority: 3, vehicleOk: true,
        label: this.game.player.vehicle ? `Park the palace spot - +${PAY.gig} dollars` : `Take the SUV - park the palace spot, +${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.finish(false); return; }
      this.tickAcc += d;
      if (this.tickAcc >= 0.1) { this.tickAcc = 0; this.tick(); }
      const v = this.game.player.vehicle;
      if (v) this.setHud(`PARKING PALACE ${Math.ceil(Math.max(0, this.timeLeft))}s - offset ${this.lastOffset < 99 ? this.lastOffset.toFixed(2) : '--'} m - heading ${Math.round(this.headingOff(v) * 57.3)} deg`);
      else this.setHud(`PARKING PALACE ${Math.ceil(Math.max(0, this.timeLeft))}s - get in a car and inch in`);
    } else if (atStart) {
      this.setHud(this.open() ? `PARKING PALACE - 2 m bay, ${PAY.gig} dollars for dead centre` : 'PARKING PALACE opens 12:00-20:00');
    } else this.setHud('');
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    for (const c of this.cars) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cars.length = 0;
    this.challenge = null;
    this.lines?.dispose();
    this.ring?.remove();
    this.centreTick?.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.myGeos.length = 0; this.myMats.length = 0;
    delete (this.game as any).parkingPalace;
  }
}
