/**
 * S1610 - Mirror Park: back in blind, never go forward.
 * Four tight head-in bays on the east sidewalk of the x=82 road (11:00-19:00).
 * The fun is reversing only: forward gear is locked in fixedUpdate, so you
 * shuffle into a bay by geometry - mirror angle, kerb and rear wheels - and a
 * sustained forward nudge resets the car to the staging apron. A square park
 * pays PAY.job; all 4 pays PAY.gig. A kerb strike costs 10 s and 10 heat.
 * One car, one cone batch, one blip, 1 Hz bay/kerb checks, camera > 300 m
 * returns early.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 93, CZ = 106;                // anchor / show area: 24 m south of the z=82 crossing
const STAGE = { x: 99, z: 102 };        // staging apron (run only), facing east (yaw +PI/2)
const PARK = { x: 89.75, z: 110 };      // display car at the kerb of street x=82, slate blue
const MIRROR = { x: 93.8, z: 104 };      // giant wing mirror + start offer
const BAY_X = 91;                        // bay centre; mouth east x=94.2, back wall x=87.8
const BAY_Z = [88, 94, 100, 116];        // four bays along the sidewalk
const BAY_YAW = Math.PI / 2;             // nose east, tail tucked west
const NEAR = 300, RUN_S = 240, OPEN_H = 11, CLOSE_H = 19;
const STRIKE_CD = 3, FWD_INTENT = 0.35, FWD_CD = 3;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Bay { z: number; ring: InstHandle; done: boolean }

export class MirrorPark implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // slab, lines, cones, rings: run only
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private bayIdx = 0;
  private parked = 0;
  private resets = 0;
  private strikes = 0;
  private runs = 0;
  private wins = 0;
  private car: Vehicle | null = null;       // dedicated display car
  private parkCar: Vehicle | null = null;   // car locked to reverse-only while active
  private bays: Bay[] = [];
  private barriers: THREE.Object3D[] = [];   // bay walls: run only, hidden when idle
  private cones: InstBatch | null = null;
  private slabGeo: THREE.BoxGeometry | null = null;
  private lineGeo: THREE.BufferGeometry | null = null;
  private acc1Hz = 0;
  private revDist = 0;                        // metres reversed into the current bay
  private strikeCd = 0;
  private fwdIntent = 0;
  private fwdCd = 0;
  private blip: Blip = { x: MIRROR.x, z: MIRROR.z, color: '#ffc27a', size: 9 };

  constructor(private game: Game) {
    (game as any).mirrorPark = this;
    this.group.name = 'mirror-park';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'mirrorpark', name: 'MIRROR PARK', glyph: 'M', bg: '#8a2fd8',
        rows: () => [
          { t: 'Mirror Park', s: this.active ? `${this.parked}/4 parked - ${Math.ceil(this.timeLeft)}s left` : '11:00-19:00, reverse only, 4 tight bays', c: '#ffd98a' },
          { t: this.active ? 'Reverse in - no forward gear' : 'Start a park run', s: this.active ? 'Watch the angle line: square is under 20 degrees' : `${PAY.job} per bay, ${PAY.gig} for all 4`, act: () => { if (!this.active) this.start(); } },
          { t: 'Runs', s: `${this.runs} started - ${this.wins} swept`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    this.runGroup.name = 'mirror-park-run-only'; this.runGroup.visible = false; this.group.add(this.runGroup);
    // Apron slab + painted bay outlines: one merged mesh, two materials.
    this.slabGeo = new THREE.BoxGeometry(19, 0.12, 34);
    const slab = new THREE.Mesh(this.slabGeo, mats.std({ color: 0x555b64, roughness: 0.95 }));
    slab.position.set(95, 0.06, 102); slab.castShadow = false; slab.receiveShadow = true;
    this.runGroup.add(slab);
    const lines: THREE.BufferGeometry[] = [];
    const line = (x: number, z: number, w: number, d: number) => {
      const g = new THREE.BoxGeometry(w, 0.04, d).toNonIndexed();
      g.translate(x, 0.14, z); lines.push(g);
    };
    for (const z of BAY_Z) {
      line(88, z - 2.2, 0.25, 4.4); line(94, z - 2.2, 0.25, 4.4);      // side kerbs
      line(91, z - 2.2, 6.25, 0.25); line(91, z + 2.2, 6.25, 0.25);      // mouth / back lines
      line(91, z, 6.25, 0.18);                                            // centre guide
    }
    line(STAGE.x, STAGE.z, 6, 0.3);
    const merged = mergeGeometries(lines, false);
    lines.forEach((g) => g.dispose());
    if (merged) {
      this.lineGeo = merged;
      const m = new THREE.Mesh(merged, mats.basic({ color: 0xffc27a }));
      m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false; m.updateMatrix();
      this.runGroup.add(m);
    }
    // Bay walls + dressing: barriers along back walls and kerbs, one neon.
    for (const z of BAY_Z) {
      for (const b of [
        props.add(this.group, 'barrier', { x: 87.6, z, rotY: Math.PI / 2, color: 0xffd23f }), // road: only during a run
        props.add(this.group, 'barrier', { x: 91, z: z - 3.1, rotY: 0, color: 0x2f8f5b }), // road: only during a run
        props.add(this.group, 'barrier', { x: 91, z: z + 3.1, rotY: 0, color: 0x2f8f5b }), // road: only during a run
      ]) { b.visible = false; this.barriers.push(b); }
    }
    props.add(this.group, 'sign', { x: MIRROR.x + 1.2, z: MIRROR.z + 2.2, rotY: -Math.PI / 2, text: 'MIRROR PARK', color: 0xb8924e });
    this.buildMirror();
    // One cone batch: mouth cones per bay + staging cones.
    this.cones = inst.batch(prop('coneUnit'), 16, { owner: this.runGroup, color: 0xff6a1f }); this.cones!.visible = false;
    let ci = 0;
    const cone = (x: number, z: number) => {
      if (ci >= 16) return;
      _m.makeScale(0.35, 0.9, 0.35); _m.setPosition(x, 0.05, z);
      this.cones!.setMatrixAt(ci++, _m);
    };
    for (const z of BAY_Z) { cone(94.6, z - 2.6); cone(94.6, z + 2.6); }
    cone(STAGE.x - 3.5, STAGE.z - 2.4); cone(STAGE.x + 3.5, STAGE.z - 2.4);
    cone(STAGE.x - 3.5, STAGE.z + 2.4); cone(STAGE.x + 3.5, STAGE.z + 2.4);
    for (; ci < 16; ci++) { _m.makeTranslation(0, -5, 0); this.cones.setMatrixAt(ci, _m); }
    // One ring per bay.
    for (const z of BAY_Z) {
      this.bays.push({ z, ring: inst.add('ring', { x: BAY_X, y: 0.1, z, scale: 2.3, color: 0x777777, owner: this.runGroup, visible: false }), done: false });
    }
  }

  private buildMirror() {
    const parts: THREE.BufferGeometry[] = [];
    const tint = (g: THREE.BufferGeometry, hex: number) => { const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
    const add = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) => { if (ry) g.rotateY(ry); g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    const box = (w: number, h: number, d: number, hex: number, x: number, y: number, z: number, ry = 0) => add(new THREE.BoxGeometry(w, h, d), hex, x, y, z, ry);
    // dark green post + curved arm
    add(new THREE.CylinderGeometry(0.14, 0.18, 2.6, 10), 0x3f5a47, MIRROR.x, 1.3, MIRROR.z);
    add(new THREE.CylinderGeometry(0.11, 0.11, 1.1, 8), 0x3f5a47, MIRROR.x - 0.35, 2.7, MIRROR.z);
    box(0.9, 0.1, 0.1, 0xb8924e, MIRROR.x - 0.7, 3.25, MIRROR.z, 0.3);
    // giant shell 2 x 1.4, glass facing the road (west)
    const shell = new THREE.SphereGeometry(1, 20, 14); shell.scale(1.0, 0.7, 0.14); add(shell, 0xdfe4e8, MIRROR.x - 1.1, 3.15, MIRROR.z);
    const glass = new THREE.SphereGeometry(0.92, 20, 14); glass.scale(1.0, 0.68, 0.05); add(glass, 0xcfe0e6, MIRROR.x - 1.24, 3.15, MIRROR.z);
    box(1.9, 0.06, 0.06, 0x2e3136, MIRROR.x - 1.15, 2.42, MIRROR.z); // lower edge bar
    // normal wing mirror on a pole, for comparison
    add(new THREE.CylinderGeometry(0.05, 0.06, 1.1, 8), 0x4a525c, MIRROR.x + 0.9, 0.55, MIRROR.z + 0.8);
    const s2 = new THREE.SphereGeometry(0.22, 12, 10); s2.scale(1.4, 1.1, 0.3); add(s2, 0xdfe4e8, MIRROR.x + 0.72, 1.22, MIRROR.z + 0.8);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (geo) { const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.25, metalness: 0.9 })); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    // THINGS ARE CLOSER THAN YOU THINK - canvas plaque under the giant glass
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 48;
    const ctx = cv.getContext('2d')!; ctx.fillStyle = '#15171a'; ctx.fillRect(0, 0, 512, 48);
    ctx.fillStyle = '#efe4cc'; ctx.font = 'bold 26px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('THINGS ARE CLOSER THAN YOU THINK', 256, 26);
    const tex = new THREE.CanvasTexture(cv); tex.anisotropy = 2;
    const plaque = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 0.18), mats.uniqueBasic({ map: tex }));
    plaque.position.set(MIRROR.x - 1.15, 2.28, MIRROR.z); plaque.rotation.y = -Math.PI / 2; plaque.castShadow = false;
    this.group.add(plaque);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed && this.game.vehicles.includes(this.car)) {
      // Idle: keep the dedicated car on the kerb-side parking spot, not in a bay.
      if (!this.active && this.game.player.vehicle !== this.car) {
        const p = this.car.position;
        if ((p.x - PARK.x) ** 2 + (p.z - PARK.z) ** 2 > 16) this.placeCar(this.car, PARK.x, PARK.z);
      }
      return;
    }
    if (typeof this.game.spawnVehicle !== 'function') return;
    const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(PARK.x, 0.9, PARK.z), BAY_YAW, 0x546e8a);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private placeCar(v: Vehicle, x: number, z: number) {
    try {
      v.body.setTranslation({ x, y: 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(BAY_YAW / 2), z: 0, w: Math.cos(BAY_YAW / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone */ }
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
  }

  private resetToStaging(v: Vehicle) { this.placeCar(v, STAGE.x, STAGE.z); }

  private setBarriers(v: boolean) { for (const b of this.barriers) b.visible = v; }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('MIRROR PARK CLOSED', 'Opens 11:00-19:00'); return; }
    this.ensureCar();
    const pv = this.game.player.vehicle;
    const use = pv && !pv.destroyed ? pv : this.car;
    if (!use) { this.game.hud.toast('NO CAR', 'Jump in a car and try again'); return; }
    this.parkCar = use;
    if (this.game.player.vehicle !== use) {
      if (this.game.player.vehicle) { try { this.game.player.exit(); } catch { /* already out */ } }
      try { this.game.player.enter(use); } catch { /* enter optional */ }
    }
    this.resetToStaging(use);
    for (const b of this.bays) b.done = false;
    this.bayIdx = 0; this.parked = 0; this.timeLeft = RUN_S; this.revDist = 0;
    this.strikeCd = 0; this.fwdIntent = 0; this.fwdCd = 0; this.acc1Hz = 0; this.runs++;
    this.runGroup.visible = true; this.cones!.visible = true; this.syncRings();
    this.setBarriers(true);
    this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'mirror-park', text: 'Reverse into 4 bays - forward gear is locked' });
    this.game.hud.toast('REVERSE ONLY', 'Forward gear locked - watch the angle line');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(STAGE.x, 1, STAGE.z) });
  }

  stop() { if (this.active) this.end(false, 'Park run called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false; this.cones!.visible = false;
    for (const b of this.bays) b.ring.setVisible(false);
    this.setBarriers(false);
    this.parkCar = null;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mirror park sweep' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'mirror-park' });
      this.game.hud.toast('ALL 4 PARKED!', `${PAY.gig} dollars gig bonus - never went forward`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'mirror-park' });
      this.game.hud.toast('PARK OVER', why);
    }
  }

  private syncRings() {
    for (const b of this.bays) b.ring.setVisible(true);
    for (let i = 0; i < this.bays.length; i++) {
      const b = this.bays[i];
      b.ring.setColor(b.done ? 0x35e07f : i === this.bayIdx ? 0xffd23f : 0x777777);
    }
  }

  // Forward gear lock + forward-nudge detection (runs before the vehicle steps).
  fixedUpdate(dt: number) {
    if (!this.active || !this.parkCar || this.parkCar.destroyed) return;
    const pv = this.game.player.vehicle;
    if (pv !== this.parkCar) return;
    const inp = pv.input;
    if (inp.throttle > 0.4 && pv.speed > -2) {           // throttle push that is not just braking a reverse
      this.fwdIntent += dt;
      if (this.fwdIntent > FWD_INTENT && this.fwdCd <= 0) {
        this.fwdIntent = 0; this.fwdCd = FWD_CD;
        this.resets++;
        this.resetToStaging(pv);
        this.game.hud.toast('FORWARD NUDGE!', 'Reset to the staging apron - reverse only');
      }
    } else this.fwdIntent = Math.max(0, this.fwdIntent - dt * 2);
    this.fwdCd = Math.max(0, this.fwdCd - dt);
    if (inp.throttle > 0) inp.throttle = 0;               // lock forward gear
  }

  private strike(why: string) {
    this.strikes++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    try { this.game.wanted?.addHeat(10); } catch { /* wanted optional */ }
    this.game.hud.toast('KERB STRIKE!', `${why} - 10 seconds lost, 10 heat`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/buzz_001.ogg', { volume: 0.5, position: new THREE.Vector3(BAY_X, 1, STAGE.z) });
  }

  // 1 Hz: kerb strikes + square-park scoring for the current bay.
  private checkBay() {
    const v = this.parkCar;
    if (!v || v.destroyed || this.game.player.vehicle !== v) return;
    const p = v.position;
    this.strikeCd = Math.max(0, this.strikeCd - 1);
    const bay = this.bays[this.bayIdx];
    if (!bay) return;
    // Kerb: centre past the back wall or a side kerb while moving.
    if (this.strikeCd <= 0 && Math.abs(v.speed) > 1) {
      if (p.x < 88.3 && p.x > 84 && v.speed < -1.5) { this.strike('Back wall'); this.strikeCd = STRIKE_CD; }
      else if (p.x > 87.5 && p.x < 94.5 && Math.abs(p.z - bay.z) > 2.1) { this.strike('Side kerb'); this.strikeCd = STRIKE_CD; }
    }
    if (v.speed < -0.3) this.revDist += Math.abs(v.speed);   // ~1 Hz sample of reverse travel
    const angErr = Math.abs(Math.atan2(Math.sin(v.yaw - BAY_YAW), Math.cos(v.yaw - BAY_YAW)));
    const inBay = Math.abs(p.x - BAY_X) < 1.4 && Math.abs(p.z - bay.z) < 1.3 && angErr < 0.35 && Math.abs(v.speed) < 1.5;
    if (inBay && this.revDist > 3) {
      bay.done = true; this.parked++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'mirror park bay' });
      this.game.hud.toast(`BAY ${this.parked}/4 SQUARE!`, `+${PAY.job} dollars - angle ${Math.round(angErr * 57.3)} degrees`);
      this.revDist = 0; this.bayIdx++;
      if (this.bayIdx >= this.bays.length) { this.syncRings(); this.end(true, ''); return; }
      this.syncRings();
      this.game.hud.toast('NEXT BAY', `Reverse into bay ${this.bayIdx + 1} of 4`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearStage = (p.x - MIRROR.x) ** 2 + (p.z - MIRROR.z) ** 2 < 144;

    if (!this.active) {
      this.acc1Hz += d;
      if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.ensureCar(); }
      if (this.openHours() && !this.game.dead && nearStage) {
        (this.game as any).interact?.offer({
          id: 'mirror-park-start', x: MIRROR.x, y: 1, z: MIRROR.z, r: 12, priority: 3, vehicleOk: true,
          label: `Start a park run - ${PAY.job} per bay, ${PAY.gig} for all 4`,
          act: () => this.start(),
        });
        this.setHud(`MIRROR PARK 11:00-19:00 - reverse only, ${this.runs} runs, ${this.wins} sweeps`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, `Time up - ${this.parked} of 4 parked`); return; }
    this.acc1Hz += d;
    if (this.acc1Hz >= 1) { this.acc1Hz = 0; this.checkBay(); }
    const v = this.parkCar;
    const bay = this.bays[this.bayIdx];
    if (bay) {
      this.blip.x = BAY_X; this.blip.z = bay.z;
      this.game.frameBlips.push(this.blip);
    }
    if (v && !v.destroyed && this.game.player.vehicle === v) {
      const ang = Math.round(Math.abs(Math.atan2(Math.sin(v.yaw - BAY_YAW), Math.cos(v.yaw - BAY_YAW))) * 57.3);
      const depth = Math.round((BAY_X - v.position.x) * 10) / 10;
      this.setHud(`MIRROR PARK ${this.parked}/4 - ${Math.ceil(this.timeLeft)}s - mirror angle ${ang} deg (square < 20) - ${depth > 0 ? depth + ' m short' : 'past the mark'} - REVERSE ONLY`);
    } else {
      this.setHud(`MIRROR PARK ${this.parked}/4 - ${Math.ceil(this.timeLeft)}s - get back in the car!`);
    }
    if (nearStage && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'mirror-park-stop', x: STAGE.x, y: 1, z: STAGE.z, r: 12, priority: 2, vehicleOk: true,
        label: 'Abandon park run', act: () => this.stop(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.openHours(),
      bay: this.bayIdx, parked: this.parked, timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      resets: this.resets, strikes: this.strikes, runs: this.runs, wins: this.wins,
      hasCar: !!this.car && !this.car.destroyed,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car && this.game.vehicles.includes(this.car)) {
      try { this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null; this.parkCar = null;
    for (const b of this.bays) b.ring.remove();
    this.bays.length = 0;
    this.cones?.dispose(); this.cones = null;
    this.slabGeo?.dispose(); this.slabGeo = null;
    this.lineGeo?.dispose(); this.lineGeo = null;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).mirrorPark;
  }
}
