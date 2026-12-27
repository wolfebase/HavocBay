/**
 * S2235 - Inverted Tow: go downhill to lift uphill.
 * Daytime (08:00-18:00) on the flat east field at (1630, 711), 10 m off the
 * 1640 country road. The fun is momentum that climbs: you cannot drag a load
 * up the grade from below, so you build speed on the downhill run, hook the
 * load at speed, and let the run carry both over the crest. Hook too slow and
 * it costs 10 s; stall at the crest and it costs 10 s; unhook short of the
 * crest and the load is stranded. Carry 4 cars over the crest in 5 minutes
 * pays PAY.big. One tow van, one load car, one rope mesh, one ring batch,
 * momentum checked 10 Hz only in a tow, camera > 300 m returns early.
 * Show spot: 1630,40,711,12,1642,40,711.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 1630, CZ = 711; // dressing, 10 m west of the 1640 road
const LANE_X = 1630, DOWN_Z = 795, HOOK_Z = 745, CREST_Z = 640; // grade runs north (-z)
const NEAR = 300, OPEN_H = 8, CLOSE_H = 18, DURATION = 300, NEED = 4;
const ROPE = 7, SNAP = 20, HOOK_SPEED = 25, STALL_TIME = 2.5;
const COLORS = [0x2a6fd8, 0xd8322a, 0x3fae4d, 0xd8a020];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class InvertedTow implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private hooked = false;
  private delivered = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private momAcc = 0;
  private bestSpeed = 0;
  private speedOk = false;
  private stallT = 0;
  private stallPaid = false;
  private geo: THREE.BufferGeometry | null = null;
  private ropeGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
  private ropeMat = mats.uniqueBasic({ color: 0xffd23f });
  private rope: THREE.Mesh;
  private tow: Vehicle | null = null;
  private load: Vehicle | null = null;
  private fbGeo: THREE.BufferGeometry | null = null;
  private fbTow: THREE.Mesh | null = null;
  private fbLoad: THREE.Mesh | null = null;
  private fbLoadZ = HOOK_Z;
  private runs = 0;

  constructor(private game: Game) {
    (game as any).invertedTow = this;
    this.group.name = 'inverted-tow';
    this.dynGroup.name = 'inverted-tow-dyn';
    this.dynGroup.visible = false;
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.name = 'inverted-tow-rope';
    this.rope.castShadow = false;
    this.rope.visible = false;
    this.rope.frustumCulled = false;
    this.dynGroup.add(this.rope);
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.rings = inst.batch('ring', 4, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(3, 3, 3) });
    this.setRing(0, LANE_X, DOWN_Z, 0xffd23f);
    this.setRing(1, LANE_X, HOOK_Z, 0xff8c2a);
    this.setRing(2, LANE_X, CREST_Z, 0x3cdc5a);
    this.setRing(3, LANE_X, CZ, 0xffd23f);
    this.rings.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'inverted-tow', name: 'INVERTED TOW', glyph: 'L', bg: '#b45309',
        rows: () => [
          { t: 'Inverted Tow', s: this.active ? `${this.delivered}/${NEED} over the crest - ${Math.ceil(Math.max(0, this.timeLeft))}s left` : `${OPEN_H}:00-${CLOSE_H}:00 - build speed downhill, hook, climb`, c: '#ffd23f' },
          { t: 'Start a lift', s: this.active ? 'Lift live' : `Carry ${NEED} cars up the grade - +${PAY.big} dollars`, act: () => { if (!this.active) this.start(); } },
          { t: 'Lifts', s: `${this.runs} completed`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { return this.game.city.heightAt(x, z); } catch { return 38; }
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }
  private kind(name: string, fallback: string): string { return name in VEHICLE_SPECS ? name : fallback; }
  private setRing(i: number, x: number, z: number, color: number) {
    _m.makeTranslation(x, this.ground(x, z) + 0.07, z);
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.set(color));
  }

  private build() {
    // Dressing on the west side of the lane (x 1618-1620), road stays free.
    props.add(this.group, 'neon', { x: 1618, y: this.ground(1618, CZ) + 4.2, z: CZ, rotY: Math.PI / 2, text: 'LIFT', color: 0xffd23f });
    props.add(this.group, 'gantry', { x: 1618, y: this.ground(1618, CZ), z: CZ + 8, rotY: Math.PI / 2, text: 'INVERTED TOW', color: 0xff8c2a });
    props.add(this.group, 'stall', { x: 1618, y: this.ground(1618, CZ), z: CZ - 10, rotY: Math.PI / 2, text: 'TOW CO', color: 0xff8c2a });
    props.add(this.group, 'crates', { x: 1618, y: this.ground(1618, CZ), z: CZ + 14, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 1618, y: this.ground(1618, CZ), z: CZ - 16, rotY: -0.2, color: 0xb45309 });
    props.add(this.group, 'lamp', { x: 1618, y: this.ground(1618, CZ), z: CZ + 5 });
    props.add(this.group, 'cones', { x: 1622, y: this.ground(1622, CZ), z: CZ + 10, rotY: Math.PI / 2, color: 0xff8c2a });
    props.add(this.group, 'floodlight', { x: LANE_X, y: this.ground(LANE_X, CREST_Z), z: CREST_Z - 6, rotY: Math.PI });
    // Merged start frame across the downhill end of the lane.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    const gy = this.ground(LANE_X, DOWN_Z);
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, LANE_X - 3.2, gy + 2.2, DOWN_Z);
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, LANE_X + 3.2, gy + 2.2, DOWN_Z);
    push(new THREE.BoxGeometry(6.8, 0.35, 0.35), 0x22262e, LANE_X, gy + 4.35, DOWN_Z);
    push(new THREE.BoxGeometry(6.8, 0.12, 0.12), 0xffd23f, LANE_X, gy + 4.05, DOWN_Z);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.name = 'inverted-tow-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private spawnCars() {
    this.clearCars();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        const tow = spawn.call(this.game, this.kind('van', 'sedan'), new THREE.Vector3(LANE_X, this.ground(LANE_X, DOWN_Z) + 0.9, DOWN_Z), Math.PI, 0xffd23f);
        tow.input.handbrake = true;
        this.tow = tow;
        this.spawnLoad();
        return;
      } catch { /* fall through to local fallback cars */ }
    }
    this.buildFbGeo();
    if (!this.fbGeo) return;
    const gy = this.ground(LANE_X, DOWN_Z);
    this.fbTow = new THREE.Mesh(this.fbGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    this.fbTow.position.set(LANE_X, gy, DOWN_Z); this.fbTow.castShadow = false;
    this.dynGroup.add(this.fbTow);
    this.spawnFallbackLoad();
  }

  private spawnLoad() {
    if (this.load && !this.load.destroyed && this.game.player.vehicle !== this.load) {
      try { this.game.removeVehicle(this.load); } catch { /* already gone */ }
    }
    this.load = null;
    this.fbLoadZ = HOOK_Z;
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function' && this.tow) {
      try {
        const kinds = ['sedan', 'hatchback', 'muscle', 'suv'];
        const load = spawn.call(this.game, this.kind(kinds[this.delivered % kinds.length], 'sedan'), new THREE.Vector3(LANE_X, this.ground(LANE_X, HOOK_Z) + 0.9, HOOK_Z), Math.PI, COLORS[this.delivered % COLORS.length]);
        load.input.handbrake = false;
        (load as any)._noSleep = true;
        this.load = load;
        return;
      } catch { /* fall through */ }
    }
    if (this.tow) this.spawnFallbackLoad();
  }

  private buildFbGeo() {
    if (this.fbGeo) return;
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(1.9, 0.55, 4.4), 0xffd23f, 0, 0.55, 0);
    push(new THREE.BoxGeometry(1.7, 0.5, 2.2), 0x181c22, 0, 1.05, -0.2);
    push(new THREE.BoxGeometry(1.9, 0.55, 4.4), 0x2a6fd8, 0, 0.55, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) this.fbGeo = geo;
  }

  private spawnFallbackLoad() {
    if (this.fbLoad) { this.dynGroup.remove(this.fbLoad); this.fbLoad = null; }
    this.buildFbGeo();
    if (!this.fbGeo) return;
    const gy = this.ground(LANE_X, HOOK_Z);
    this.fbLoad = new THREE.Mesh(this.fbGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    this.fbLoad.position.set(LANE_X, gy, HOOK_Z); this.fbLoad.castShadow = false;
    this.dynGroup.add(this.fbLoad);
  }

  private clearCars() {
    for (const v of [this.tow, this.load]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.tow = null; this.load = null;
    if (this.fbTow) { this.dynGroup.remove(this.fbTow); this.fbTow = null; }
    if (this.fbLoad) { this.dynGroup.remove(this.fbLoad); this.fbLoad = null; }
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open() && !force) { this.game.hud.toast('TOW CLOSED', `Inverted Tow runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.hooked = false; this.delivered = 0;
    this.timeLeft = DURATION; this.bestSpeed = 0; this.speedOk = false; this.stallT = 0; this.stallPaid = false;
    this.dynGroup.visible = true;
    this.rings.visible = true;
    this.setRing(0, LANE_X, DOWN_Z, 0xffd23f);
    this.setRing(1, LANE_X, HOOK_Z, 0xff8c2a);
    this.setRing(2, LANE_X, CREST_Z, 0x3cdc5a);
    this.spawnCars();
    this.rope.visible = false;
    this.blip.x = LANE_X; this.blip.z = DOWN_Z; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.bus.emit('mission', { kind: 'start', id: 'inverted-tow', text: `Build speed downhill, hook the load, carry ${NEED} cars over the crest` });
    this.game.hud.toast('INVERTED TOW!', `Drive the yellow van north - hook at ${HOOK_SPEED} plus, carry ${NEED} cars over the crest`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private hook() {
    if (!this.active || this.hooked) return;
    const speed = this.driverSpeed();
    if (!this.speedOk || speed < HOOK_SPEED) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LATE HOOK!', `-10 s - too slow at ${Math.round(speed)} - build speed downhill first`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(false);
      return;
    }
    this.hooked = true; this.stallT = 0; this.stallPaid = false;
    this.rope.visible = true;
    this.game.hud.toast('HOOKED!', `Momentum ${Math.round(speed)} - carry it over the crest, do not stall`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private unhook(stranded: boolean) {
    if (!this.hooked) return;
    this.hooked = false; this.rope.visible = false;
    if (stranded) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('LOAD STRANDED!', '-10 s - short of the crest - hook it again at speed');
      if (this.timeLeft <= 0) { this.finish(false); return; }
    } else this.game.hud.toast('UNHOOKED', 'Build speed downhill and hook again');
  }

  private penalizeStall() {
    this.stallPaid = true; this.stallT = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('CREST STALL!', '-10 s - the load ran out of momentum - hook again at speed');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false);
  }

  private deliver() {
    this.delivered++;
    this.hooked = false; this.rope.visible = false; this.stallT = 0; this.stallPaid = false;
    if (this.delivered >= NEED) { this.finish(true); return; }
    this.game.hud.toast(`CAR ${this.delivered}/${NEED} OVER THE CREST!`, `Respawn the load - build speed downhill again`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.blip.x = LANE_X; this.blip.z = HOOK_Z;
    this.spawnLoad();
  }

  private finish(won: boolean) {
    if (!this.active) return;
    if (won) {
      this.runs++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'inverted tow grade' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'inverted-tow', text: `${NEED} cars over the crest - +${PAY.big} dollars` });
      this.game.hud.toast('ALL FOUR OVER THE CREST!', `+${PAY.big} dollars - momentum beat the grade`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'inverted-tow', text: 'Out of time - the grade wins this round' });
      this.game.hud.toast('TOW OVER', `Out of time - ${this.delivered}/${NEED} over the crest`);
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.hooked = false;
    this.clearCars();
    this.dynGroup.visible = false;
    this.rope.visible = false;
    this.setHud('');
    this.cooldown = 10;
  }

  private driverSpeed(): number {
    const pv = this.game.player.vehicle;
    const v = pv && !pv.destroyed ? pv : this.tow && !this.tow.destroyed ? this.tow : null;
    return v ? Math.abs(v.speedKmh) : 0;
  }
  private driverPos(): { x: number; z: number } | null {
    const pv = this.game.player.vehicle;
    const v = pv && !pv.destroyed ? pv : this.tow && !this.tow.destroyed ? this.tow : null;
    if (v) { const p = v.position; return { x: p.x, z: p.z }; }
    if (this.fbTow) return { x: this.fbTow.position.x, z: this.fbTow.position.z };
    return null;
  }
  private loadPos(): { x: number; z: number } | null {
    if (this.load && !this.load.destroyed) { const p = this.load.position; return { x: p.x, z: p.z }; }
    if (this.fbLoad) return { x: this.fbLoad.position.x, z: this.fbLoad.position.z };
    return null;
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.hooked || this.disposed) return;
    const tow = this.tow, load = this.load;
    if (tow && load && !tow.destroyed && !load.destroyed && tow.body.isValid() && load.body.isValid()) {
      const t = tow.body.translation(), c = load.body.translation();
      const dx = t.x - c.x, dz = t.z - c.z;
      const len = Math.hypot(dx, dz);
      if (len > SNAP) { this.unhook(true); return; }
      if (len <= ROPE) return; // slack rope pulls nothing
      const tv = tow.body.linvel();
      const towSpeed = Math.hypot(tv.x, tv.z);
      // Momentum is the engine: the load inherits tow speed, but the grade
      // taxes it past the hook point, so only a fast run reaches the crest.
      const grade = c.z < HOOK_Z ? 0.55 : 0.95;
      const pull = Math.min(11, Math.max(3.5, towSpeed * grade * 0.9) + (len - ROPE) * 0.35);
      const lv = load.body.linvel();
      load.body.setLinvel({ x: lv.x + (dx / len * pull - lv.x) * Math.min(1, dt * 6), y: lv.y, z: lv.z + (dz / len * pull - lv.z) * Math.min(1, dt * 6) }, true);
      load.body.setAngvel({ x: 0, y: load.body.angvel().y * 0.9, z: 0 }, true);
      if (tow.driver !== null || tow.input.throttle !== 0) {
        tow.body.applyImpulse({ x: -dx / len * 160 * dt, y: 0, z: -dz / len * 160 * dt }, true);
      }
      return;
    }
    // Fallback (no spawnVehicle): drag the load mesh north while hooked.
    if (this.fbLoad && this.fbTow) {
      this.fbLoad.position.z = Math.max(CREST_Z, this.fbLoad.position.z - dt * 6);
      this.fbLoadZ = this.fbLoad.position.z;
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.dynGroup.visible = false;
      this.rings.visible = true;
      this.setRing(0, LANE_X, DOWN_Z, this.open() ? 0xffd23f : 0x666666);
      this.setRing(1, LANE_X, HOOK_Z, 0xff8c2a);
      this.setRing(2, LANE_X, CREST_Z, 0x3cdc5a);
      this.setRing(3, CX, CZ, this.open() ? 0xffd23f : 0x666666);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffd23f' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && Math.hypot(p.x - CX, p.z - CZ) < 8 && this.open() && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'inverted-tow', x: CX, y: this.ground(CX, CZ) + 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: `Start inverted tow - build speed downhill, +${PAY.big} dollars`,
          act: () => this.startRun(false),
        });
        this.setHud(`INVERTED TOW - ${OPEN_H}:00-${CLOSE_H}:00 - go downhill to lift uphill`);
      } else {
        this.setHud(`INVERTED TOW - ${OPEN_H}:00-${CLOSE_H}:00 - ${this.runs} lifts done`);
      }
      return;
    }
    this.dynGroup.visible = true;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    // Momentum check at 10 Hz only while a tow is live.
    this.momAcc += dt;
    if (this.momAcc >= 0.1) {
      this.momAcc = 0;
      const s = this.driverSpeed();
      if (s > this.bestSpeed) this.bestSpeed = s;
      this.speedOk = s >= HOOK_SPEED;
    }
    const lp = this.loadPos(), tp = this.driverPos();
    if (lp) {
      this.setRing(1, lp.x, lp.z, this.hooked ? 0x3cdc5a : 0xff8c2a);
      if (this.hooked && lp.z <= CREST_Z + 3 && Math.abs(lp.x - LANE_X) < 7) { this.deliver(); return; }
      if (this.hooked && lp.z > CREST_Z && this.driverSpeed() < 2) {
        this.stallT += dt;
        if (this.stallT >= STALL_TIME && !this.stallPaid) this.penalizeStall();
      } else this.stallT = 0;
      if (this.hooked && tp && lp.z > CREST_Z && tp.z > lp.z + 15) this.unhook(true); // drove back downhill past the load
    }
    if (this.hooked && tp && lp) {
      const len = Math.hypot(tp.x - lp.x, tp.z - lp.z);
      _dir.set(tp.x - lp.x, 0, tp.z - lp.z).normalize();
      this.rope.position.set((tp.x + lp.x) / 2, Math.max(this.ground(tp.x, tp.z), this.ground(lp.x, lp.z)) + 1.0, (tp.z + lp.z) / 2);
      this.rope.scale.set(1, Math.max(0.2, len), 1);
      this.rope.quaternion.setFromUnitVectors(_up, _dir);
      this.rope.visible = true;
    } else this.rope.visible = false;
    this.game.frameBlips.push(this.blip);
    // One offer: start when idle, hook / unhook when a tow is live.
    const nearLoad = lp && Math.hypot(p.x - lp.x, p.z - lp.z) < 11;
    const nearTow = tp && Math.hypot(p.x - tp.x, p.z - tp.z) < 11;
    if (!this.game.dead && (nearLoad || nearTow)) {
      (this.game as any).interact?.offer({
        id: 'inverted-tow', x: lp?.x ?? CX, y: this.ground(lp?.x ?? CX, lp?.z ?? CZ) + 1, z: lp?.z ?? CZ, r: 11, priority: 4, vehicleOk: true,
        label: this.hooked ? 'Unhook the load' : `Hook the load - need ${HOOK_SPEED} plus, now ${Math.round(this.driverSpeed())}`,
        act: () => { if (this.hooked) this.unhook(false); else this.hook(); },
      });
    }
    const left = Math.max(0, Math.ceil(this.timeLeft));
    const mins = Math.floor(left / 60), secs = left % 60;
    this.setHud(`INVERTED TOW ${this.delivered}/${NEED} - ${this.hooked ? 'HOOKED' : 'BUILD SPEED'} ${Math.round(this.driverSpeed())} - ${mins}:${String(secs).padStart(2, '0')}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      hooked: this.hooked, open: this.open(), delivered: this.delivered, need: NEED,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      bestSpeed: Math.round(this.bestSpeed), speedOk: this.speedOk, runs: this.runs,
      hasTow: !!this.tow, hasLoad: !!this.load, fallback: !!this.fbTow, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.hooked = false;
    this.clearCars();
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.geo) { this.geo.dispose(); this.geo = null; }
    if (this.fbGeo) { this.fbGeo.dispose(); this.fbGeo = null; }
    this.ropeGeo.dispose();
    this.ropeMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).invertedTow;
  }
}
