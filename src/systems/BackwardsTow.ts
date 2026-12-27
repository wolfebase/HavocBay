/**
 * S1708 - Backwards Tow: drag it home in reverse.
 * Afternoons (14:00-19:00) at (868, 400). The fun is a rope that only pulls
 * backwards: hook a wreck 8 m behind a tow van and reverse down a 120 m lane
 * to the DELIVER gantry. The wreck swings and drags on a 6 m rope, so you
 * feed the rope and counter-steer instead of towing forwards. Keeping the
 * wreck within 3 m of the lane centre for 20 s pays PAY.job; delivering it
 * pays PAY.gig. A rope stretched past 18 m snaps and costs 10 s. Two real
 * vehicles, one rope mesh, one ring batch, rope physics in fixedUpdate
 * only, camera > 300 m returns early. Show spot: 868,2,411,15,868,2,400.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 868, START_Z = 400, FINISH_Z = 280; // 120 m lane, north (-z)
const NEAR = 300, OPEN_H = 14, CLOSE_H = 19, DURATION = 240;
const ROPE = 6, SNAP = 18, LANE_HALF = 3, STREAK_NEED = 20;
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

export class BackwardsTow implements System {
  static anchor = { x: CX, z: START_Z, r: 140 };
  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private rings!: InstBatch;
  private cones!: InstBatch;
  private blip: Blip = { x: CX, z: START_Z, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private hooked = false;
  private timeLeft = 0;
  private streak = 0;
  private banks = 0;
  private snaps = 0;
  private runs = 0;
  private cooldown = 0;
  private geo: THREE.BufferGeometry | null = null;
  private ropeGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
  private ropeMat = mats.uniqueBasic({ color: 0xff8c2a });
  private rope: THREE.Mesh;
  private tow: Vehicle | null = null;
  private wreck: Vehicle | null = null;
  private fbTow: THREE.Mesh | null = null;
  private fbWreck: THREE.Mesh | null = null;
  private fbGeo: THREE.BufferGeometry | null = null;
  private fbWreckZ = START_Z + 8;

  constructor(private game: Game) {
    (game as any).backwardsTow = this;
    this.group.name = 'backwards-tow';
    this.dynGroup.name = 'backwards-tow-dyn';
    this.dynGroup.visible = false;
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.name = 'backwards-tow-rope';
    this.rope.castShadow = false;
    this.rope.visible = false;
    this.rope.frustumCulled = false;
    this.dynGroup.add(this.rope);
    this.build();
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dynGroup);
    this.rings = inst.batch('ring', 3, { owner: this.dynGroup, base: new THREE.Matrix4().makeScale(2.6, 2.6, 2.6) });
    _m.makeTranslation(CX, 0.07, START_Z); this.rings.setMatrixAt(0, _m); this.rings.setColorAt(0, _c.set(0xffd23f));
    _m.makeTranslation(CX, 0.07, FINISH_Z); this.rings.setMatrixAt(1, _m); this.rings.setColorAt(1, _c.set(0x3cdc5a));
    _m.makeTranslation(CX, 0.07, START_Z + 8); this.rings.setMatrixAt(2, _m); this.rings.setColorAt(2, _c.set(0xff8c2a));
    this.rings.visible = false;
    this.cones = inst.batch(prop('coneUnit'), 20, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7722 });
    for (let k = 0; k < 10; k++) {
      _m.makeTranslation(CX - 4.8, 0, START_Z - 4 - k * 12); this.cones.setMatrixAt(k * 2, _m); this.cones.setColorAt(k * 2, _c.set(0xff7722));
      _m.makeTranslation(CX + 4.8, 0, START_Z - 10 - k * 12); this.cones.setMatrixAt(k * 2 + 1, _m); this.cones.setColorAt(k * 2 + 1, _c.set(0xf2f2f2));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'backwards-tow', name: 'BACKWARDS TOW', glyph: 'T', bg: '#b45309',
        rows: () => [
          { t: 'Backwards Tow', s: this.active ? `${this.hooked ? 'HOOKED' : 'UNHOOKED'} - ${Math.ceil(Math.max(0, this.timeLeft))}s left - reverse north` : `${OPEN_H}:00-${CLOSE_H}:00 - hook, reverse 120 m, +${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a tow', s: this.active ? 'Tow live' : `Lane streak +${PAY.job} dollars`, act: () => { if (!this.active) this.start(); } },
          { t: 'Tows', s: `${this.runs} delivered - ${this.banks} lane streaks`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy(): boolean { return this.active; }

  private build() {
    // Dressing faces south toward the show spot at z=411, kept off the lane.
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: START_Z, text: 'REVERSE', color: 0xff8c2a });
    props.add(this.group, 'stall', { x: CX - 9, z: START_Z + 6, rotY: 0.3, text: 'TOW CO', color: 0xff8c2a });
    props.add(this.group, 'crates', { x: CX + 9, z: START_Z + 6, rotY: -0.25 });
    props.add(this.group, 'lamp', { x: CX - 8, z: START_Z + 4 });
    props.add(this.group, 'barrels', { x: CX + 8.5, z: START_Z + 10, rotY: -0.2, color: 0xb45309 });
    props.add(this.group, 'gantry', { x: CX, z: FINISH_Z, text: 'DELIVER', color: 0x3cdc5a });
    props.add(this.group, 'floodlight', { x: CX + 9, z: FINISH_Z + 3, rotY: -0.4 });
    props.add(this.group, 'cones', { x: CX - 9, z: FINISH_Z + 6, rotY: 0.2, color: 0xff8c2a });
    // Merged start frame: two posts + crossbar with an orange trim strip, one mesh.
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX - 3.2, 2.2, START_Z + 3);
    push(new THREE.BoxGeometry(0.35, 4.4, 0.35), 0x3a3f46, CX + 3.2, 2.2, START_Z + 3);
    push(new THREE.BoxGeometry(6.8, 0.35, 0.35), 0x22262e, CX, 4.35, START_Z + 3);
    push(new THREE.BoxGeometry(6.8, 0.12, 0.12), 0xff8c2a, CX, 4.05, START_Z + 2.8);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geo = geo;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.4 }));
      mesh.name = 'backwards-tow-frame'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private kind(name: string, fallback: string): string { return name in VEHICLE_SPECS ? name : fallback; }

  private spawnCars(): void {
    this.clearCars();
    const spawn = (this.game as any).spawnVehicle as ((k: string, p: THREE.Vector3, y: number, c: number) => Vehicle) | undefined;
    if (typeof spawn === 'function') {
      try {
        const tow = spawn.call(this.game, this.kind('van', 'sedan'), new THREE.Vector3(CX, 0.9, START_Z), 0, 0xffd23f);
        tow.input.handbrake = true;
        const wreck = spawn.call(this.game, this.kind('sedan', 'van'), new THREE.Vector3(CX, 0.9, START_Z + 8), Math.PI, 0x9a4a2a);
        wreck.input.handbrake = false;
        (wreck as any)._noSleep = true;
        this.tow = tow; this.wreck = wreck;
        return;
      } catch { /* fall through to local fallback cars */ }
    }
    if (!this.fbGeo) {
      const parts: THREE.BufferGeometry[] = [];
      const push = (g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) => { g.translate(x, y, z); parts.push(tint(g.toNonIndexed(), hex)); };
      push(new THREE.BoxGeometry(1.9, 0.55, 4.4), 0xffd23f, 0, 0.55, 0);
      push(new THREE.BoxGeometry(1.7, 0.5, 2.2), 0x181c22, 0, 1.05, -0.2);
      push(new THREE.BoxGeometry(1.9, 0.5, 4.0), 0x9a4a2a, 6, 0.55, 0);
      push(new THREE.BoxGeometry(1.7, 0.45, 1.8), 0x2a2d33, 6, 1.0, 0.3);
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.fbGeo = geo;
    }
    this.fbTow = new THREE.Mesh(this.fbGeo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.3 }));
    this.fbTow.position.set(CX, 0, START_Z); this.fbTow.castShadow = false;
    this.dynGroup.add(this.fbTow);
    this.fbWreckZ = START_Z + 8;
    this.fbWreck = this.fbTow; // one merged mesh shows both cars; wreckPos() uses fbWreckZ for the ring
  }

  private clearCars() {
    for (const v of [this.tow, this.wreck]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { this.game.removeVehicle(v); } catch { /* already gone */ }
      }
    }
    this.tow = null; this.wreck = null;
    if (this.fbTow) { this.dynGroup.remove(this.fbTow); this.fbTow = null; }
    if (this.fbWreck) { this.dynGroup.remove(this.fbWreck); this.fbWreck = null; }
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.cooldown > 0 || this.game.dead) return;
    if (!this.open() && !force) { this.game.hud.toast('TOW CLOSED', `Backwards Tow runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!force) {
      const p = this.game.player.position;
      if (Math.hypot(p.x - CX, p.z - START_Z) > 8) { this.game.hud.toast('BACKWARDS TOW', 'Go to the REVERSE neon at the blip first'); return; }
    }
    this.active = true; this.hooked = false;
    this.timeLeft = DURATION; this.streak = 0; this.snaps = 0;
    this.dynGroup.visible = true;
    this.rings.visible = true;
    this.spawnCars();
    this.rope.visible = false;
    this.blip.x = CX; this.blip.z = FINISH_Z; this.blip.color = '#ff8c2a'; this.blip.size = 10;
    this.game.bus.emit('mission', { kind: 'start', id: 'backwards-tow', text: 'Hook the wreck, then reverse north 120 m to DELIVER' });
    this.game.hud.toast('BACKWARDS TOW!', `Hook the wreck, then reverse - 120 m pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private hook() {
    if (!this.active || this.hooked) return;
    this.hooked = true; this.streak = 0;
    this.rope.visible = true;
    this.game.hud.toast('HOOKED!', `Reverse north - keep the rope under ${SNAP} m, wreck within ${LANE_HALF} m of the centre`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private unhook() {
    if (!this.hooked) return;
    this.hooked = false; this.streak = 0;
    this.rope.visible = false;
    this.game.hud.toast('UNHOOKED', 'Hook again when you are lined up');
  }

  private snapRope() {
    this.snaps++;
    this.hooked = false;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.rope.visible = false;
    this.game.hud.toast('ROPE SNAPPED!', '-10 s - hook it again before the clock runs out');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.timeLeft <= 0) this.finish(false);
  }

  private payStreak() {
    this.banks++;
    this.streak = 0;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'backwards tow lane streak' });
    this.game.hud.toast('LANE HOLD!', `${STREAK_NEED} s in the centre - +${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finish(delivered: boolean) {
    if (!this.active) return;
    if (delivered) {
      this.runs++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'backwards tow delivered' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'backwards-tow', text: `Wreck delivered backwards - +${PAY.gig} dollars` });
      this.game.hud.toast('DELIVERED BACKWARDS!', `+${PAY.gig} dollars - the wreck went home in reverse`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'backwards-tow', text: 'Out of time - the wreck stays where it is' });
      this.game.hud.toast('TOW OVER', 'Out of time - hook it again');
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.hooked = false;
    this.clearCars();
    this.dynGroup.visible = false;
    this.rope.visible = false;
    this.rings.visible = false;
    this.setHud('');
    this.cooldown = 10;
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible || this.dynGroup.visible,
      hooked: this.hooked, open: this.open(), timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      streak: Math.round(this.streak * 10) / 10, banks: this.banks, snaps: this.snaps, runs: this.runs,
      hasTow: !!this.tow, hasWreck: !!this.wreck, fallback: !!this.fbTow, x: CX, z: START_Z,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private wreckPos(): { x: number; z: number } | null {
    if (this.wreck && !this.wreck.destroyed) { const p = this.wreck.position; return { x: p.x, z: p.z }; }
    if (this.fbWreck) return { x: CX, z: this.fbWreckZ };
    return null;
  }
  private towPos(): { x: number; z: number } | null {
    if (this.tow && !this.tow.destroyed) { const p = this.tow.position; return { x: p.x, z: p.z }; }
    if (this.fbTow) return { x: this.fbTow.position.x, z: this.fbTow.position.z };
    return null;
  }

  fixedUpdate(dt: number) {
    if (!this.active || !this.hooked || this.disposed) return;
    const tow = this.tow, wreck = this.wreck;
    if (tow && wreck && !tow.destroyed && !wreck.destroyed && tow.body.isValid() && wreck.body.isValid()) {
      const t = tow.body.translation(), c = wreck.body.translation();
      const dx = t.x - c.x, dz = t.z - c.z, dy = 0.9 - c.y;
      const len = Math.hypot(dx, dz);
      if (len > SNAP) { this.snapRope(); return; }
      if (len <= ROPE) return; // slack rope pulls nothing
      // Rope pulls the wreck toward the tow hitch and drags the tow van back:
      // a velocity constraint, so the wreck swings and drags instead of teleporting.
      const pull = Math.min(9, 2.5 + (len - ROPE) * 1.1);
      const lv = wreck.body.linvel();
      wreck.body.setLinvel({ x: lv.x + (dx / len * pull - lv.x) * Math.min(1, dt * 6), y: lv.y, z: lv.z + (dz / len * pull - lv.z) * Math.min(1, dt * 6) }, true);
      wreck.body.setAngvel({ x: 0, y: wreck.body.angvel().y * 0.9, z: 0 }, true);
      if (tow.driver !== null || tow.input.throttle !== 0) {
        const tv = tow.body.linvel();
        tow.body.applyImpulse({ x: -dx / len * 140 * dt, y: 0, z: -dz / len * 140 * dt }, true);
        void tv;
      }
      void dy;
      return;
    }
    // Fallback (no spawnVehicle): drag the wreck mesh north while hooked.
    if (this.fbWreck && this.fbTow) {
      if (this.fbWreckZ - this.fbTow.position.z < -SNAP) { this.snapRope(); return; }
      this.fbWreckZ = Math.max(FINISH_Z, this.fbWreckZ - dt * 6);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - 340) < NEAR;
    this.group.visible = camNear;
    if (!camNear) { if (!this.active) this.setHud(''); return; }
    const p = this.game.player.position;
    if (!this.active) {
      this.dynGroup.visible = false;
      this.rings.visible = true;
      _m.makeTranslation(CX, 0.07, START_Z); this.rings.setMatrixAt(0, _m); this.rings.setColorAt(0, _c.set(this.open() ? 0xffd23f : 0x666666));
      _m.makeTranslation(CX, 0.07, FINISH_Z); this.rings.setMatrixAt(1, _m); this.rings.setColorAt(1, _c.set(0x3cdc5a));
      _m.makeTranslation(CX, 0.07, START_Z + 8); this.rings.setMatrixAt(2, _m); this.rings.setColorAt(2, _c.set(0xff8c2a));
      this.blip.x = CX; this.blip.z = START_Z; this.blip.color = this.open() ? '#ffd23f' : '#888888'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && Math.hypot(p.x - CX, p.z - START_Z) < 8 && this.open() && this.cooldown <= 0) {
        (this.game as any).interact?.offer({
          id: 'backwards-tow-start', x: CX, y: 1, z: START_Z, r: 8, priority: 4, vehicleOk: true,
          label: `Start backwards tow - reverse 120 m, +${PAY.gig} dollars`,
          act: () => this.startRun(false),
        });
        this.setHud(`BACKWARDS TOW - ${OPEN_H}:00-${CLOSE_H}:00 - hook, reverse north`);
      } else {
        this.setHud(camNear ? `BACKWARDS TOW - ${OPEN_H}:00-${CLOSE_H}:00 - ${this.runs} delivered` : '');
      }
      return;
    }
    this.dynGroup.visible = true;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    const wp = this.wreckPos(), tp = this.towPos();
    if (wp) {
      _m.makeTranslation(wp.x, 0.07, wp.z); this.rings.setMatrixAt(2, _m);
      this.rings.setColorAt(2, _c.set(this.hooked && Math.abs(wp.x - CX) <= LANE_HALF ? 0x3cdc5a : 0xff8c2a));
      if (this.hooked) {
        if (Math.abs(wp.x - CX) <= LANE_HALF) {
          this.streak += dt;
          if (this.streak >= STREAK_NEED) this.payStreak();
        } else this.streak = 0;
      }
      if (this.hooked && wp.z <= FINISH_Z + 5 && Math.abs(wp.x - CX) < 6) { this.finish(true); return; }
    }
    // Rope visual: one stretched cylinder from tow hitch to wreck.
    if (this.hooked && tp && wp) {
      const len = Math.hypot(tp.x - wp.x, tp.z - wp.z);
      _dir.set(tp.x - wp.x, 0, tp.z - wp.z).normalize();
      this.rope.position.set((tp.x + wp.x) / 2, 1.0, (tp.z + wp.z) / 2);
      this.rope.scale.set(1, Math.max(0.2, len), 1);
      this.rope.quaternion.setFromUnitVectors(_up, _dir);
      this.rope.visible = true;
    } else this.rope.visible = false;
    this.game.frameBlips.push(this.blip);
    // One offer hooks, the same offer unhooks. Near either car, in or out of it.
    const nearCar = (tp && Math.hypot(p.x - tp.x, p.z - tp.z) < 10) || (wp && Math.hypot(p.x - wp.x, p.z - wp.z) < 10);
    if (!this.game.dead && nearCar) {
      (this.game as any).interact?.offer({
        id: 'backwards-tow-hook', x: wp?.x ?? CX, y: 1, z: wp?.z ?? START_Z + 8, r: 10, priority: 4, vehicleOk: true,
        label: this.hooked ? 'Unhook the wreck' : `Hook the wreck - 6 m rope, snaps past ${SNAP} m`,
        act: () => { if (this.hooked) this.unhook(); else this.hook(); },
      });
    }
    const left = Math.max(0, Math.ceil(this.timeLeft));
    const mins = Math.floor(left / 60), secs = left % 60;
    this.setHud(`BACKWARDS TOW ${this.hooked ? 'HOOKED' : 'UNHOOKED'} - ${mins}:${String(secs).padStart(2, '0')} - ${wp ? Math.max(0, Math.round(wp.z - FINISH_Z)) : 120} m to DELIVER - lane streak ${Math.floor(this.streak)}/${STREAK_NEED}s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.hooked = false;
    this.clearCars();
    try { this.rings.dispose(); this.cones.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    if (this.geo) { this.geo.dispose(); this.geo = null; }
    if (this.fbGeo) { this.fbGeo.dispose(); this.fbGeo = null; }
    this.ropeGeo.dispose();
    this.ropeMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).backwardsTow;
  }
}
