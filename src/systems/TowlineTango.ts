/**
 * S1664 Towline Tango - two trucks, one rope, nobody wins clean.
 * 11:00-19:00 on the z-lane at x = 617 (z 230-270). One vehicleOk offer
 * starts a 240 s tango: you (north truck, facing south) and a rival (south
 * truck, facing north) haul on one rope. The rope only pulls when taut -
 * slack kills your pull, so feed it with speed and let momentum sling him.
 * The rival AI reverses south in bursts and coasts, so a steady crawl loses
 * and a well-timed surge wins. Drag him 10 m north for PAY.job, 30 m north
 * for PAY.gig. Separation past 36 m snaps the rope: -10 s, re-hook later.
 * S1936: once hooked the load pulls back in proportion to its speed - a
 * rival surging toward the player transfers momentum to the tow car (the
 * closing term, not just the separating one), and in the two bend gates
 * his sideways swing drags the tow car laterally, so feather the throttle
 * and let the load's momentum carry you through instead of flooring it.
 * game.spawnVehicle / game.player.vehicle are probed first; if spawning is
 * unavailable, local mats trucks are dressed on the lane and tangos are
 * refused with a toast. Rope physics live in fixedUpdate only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 617, NEAR = 300;
const OPEN_H = 11, CLOSE_H = 19;
const DURATION = 240;
const PLAYER_Z = 266, RIVAL_Z = 236; // 30 m apart at the line
const GOAL1 = 10, GOAL2 = 30, LOSE_BACK = 12;
const ROPE = 24, SNAP_LEN = 36, REHOOK_LEN = 34;
const LANE_W = 16, LANE_Z0 = 228, LANE_Z1 = 270;
const BEND_Z = [RIVAL_Z + 12, RIVAL_Z + 22]; // rival crosses these: load swings CX-6, then CX+6
const BEND_X = [CX - 6, CX + 6];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _dir = new THREE.Vector3();
const _a = { x: 0, y: 0, z: 0 };
const _b = { x: 0, y: 0, z: 0 };
const _va = { x: 0, y: 0, z: 0 };
const _vb = { x: 0, y: 0, z: 0 };

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
const wrapAng = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class TowlineTango implements System {
  static anchor = { x: CX, z: 245, r: 140 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private cones: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private goalRing1: InstHandle | null = null;
  private goalRing2: InstHandle | null = null;
  private bendRing1: InstHandle | null = null;
  private bendRing2: InstHandle | null = null;
  private ropeMat = mats.uniqueBasic({ color: 0x35e0ff });
  private rope: THREE.Mesh;
  private ropeGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6);
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: RIVAL_Z, color: '#ffd23f', size: 10 };

  private active = false;
  private timeLeft = 0;
  private elapsed = 0;
  private intact = true;
  private snapCd = 0;
  private paid1 = false;
  private progress = 0;
  private rivalPhase = 0;
  private phaseT = 0;
  private ropeTaut = false;
  private pullPct = 0; // 0-100: how hard the load is dragging the tow car back (smoothed)
  private loadSpeed = 0; // rival speed, m/s
  private bend = 0; // 0 none, 1 / 2 in a bend gate
  private tangos = 0;
  private snaps = 0;
  private myTruck: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private spawnedMine = false;
  private fallback: THREE.Group[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).towlineTango = this;
    this.group.name = 'towline-tango';
    this.dyn.name = 'towline-tango-dyn';
    this.rope = new THREE.Mesh(this.ropeGeo, this.ropeMat);
    this.rope.castShadow = false; this.rope.visible = false;
    this.dyn.add(this.rope);
    this.buildStatic();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.cones = inst.batch(prop('coneUnit'), 14, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.95, 0.55) });
    let ci = 0;
    for (const cx of [CX - LANE_W / 2 + 1, CX + LANE_W / 2 - 1]) {
      for (let i = 0; i < 7; i++, ci++) {
        _m.makeTranslation(cx, 0, LANE_Z0 + 2 + i * 7);
        this.cones.setMatrixAt(ci, _m);
        this.cones.setColorAt(ci, _c.setHex(0xff7a2a));
      }
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: PLAYER_Z, scale: 3.6, color: 0xffd23f, owner: this.group });
    this.goalRing1 = inst.add('ring', { x: CX, y: 0.06, z: RIVAL_Z + GOAL1, scale: 2.6, color: 0x35e0ff, owner: this.group, visible: false });
    this.goalRing2 = inst.add('ring', { x: CX, y: 0.06, z: RIVAL_Z + GOAL2, scale: 2.6, color: 0x3cdc5a, owner: this.group, visible: false });
    this.bendRing1 = inst.add('ring', { x: BEND_X[0], y: 0.06, z: BEND_Z[0], scale: 2.4, color: 0xff8c42, owner: this.group, visible: false });
    this.bendRing2 = inst.add('ring', { x: BEND_X[1], y: 0.06, z: BEND_Z[1], scale: 2.4, color: 0xff8c42, owner: this.group, visible: false });
    this.ensureTrucks();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'towline-tango', name: 'TOW', glyph: 'T', bg: '#b05a1d',
        rows: () => [
          { t: 'Towline Tango', s: this.active ? `Dragged ${Math.max(0, Math.round(this.progress))} m - ${Math.ceil(this.timeLeft)}s left` : `${OPEN_H}:00-${CLOSE_H}:00, 10 m pays ${PAY.job}, 30 m pays ${PAY.gig}`, c: '#ffd23f' },
          { t: this.active ? 'Tango live' : 'Start a tango', s: this.active ? 'Feed the rope, surge on momentum' : 'Two trucks, one rope', act: () => { if (!this.disposed) this.start(); } },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      progress: Math.round(this.progress * 10) / 10, timeLeft: this.active ? Math.ceil(this.timeLeft) : 0,
      rope: this.active ? (this.intact ? (this.ropeTaut ? 'taut' : 'slack') : 'snapped') : 'off',
      pullPct: Math.round(this.pullPct), loadSpeed: Math.round(this.loadSpeed * 10) / 10, bend: this.bend,
      rival: this.rival ? [Math.round(this.rival.position.x), Math.round(this.rival.position.z)] : null,
      hoursOpen: this.hoursOpen(), tangos: this.tangos, snaps: this.snaps,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private canSpawn() { return typeof (this.game as any).spawnVehicle === 'function' && 'truck' in VEHICLE_SPECS; }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material, parent: THREE.Group) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    parent.add(mesh);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(LANE_W, 0.12, LANE_Z1 - LANE_Z0), CX, 0.02, (LANE_Z0 + LANE_Z1) / 2, 0x2e343b)); // lane pad
    for (let i = 0; i < 8; i++) parts.push(part(new THREE.BoxGeometry(0.5, 0.02, 3.2), CX, 0.09, LANE_Z0 + 3 + i * 5.4, 0xffd23f)); // centre dashes
    parts.push(part(new THREE.BoxGeometry(LANE_W, 0.1, 0.6), CX, 0.06, PLAYER_Z + 2, 0xffd23f)); // player line
    parts.push(part(new THREE.BoxGeometry(LANE_W, 0.1, 0.6), CX, 0.06, RIVAL_Z - 2, 0xff5a3c)); // rival line
    for (const sx of [-1, 1]) for (let i = 0; i < 5; i++) { // kerb blocks down both edges
      parts.push(part(new THREE.BoxGeometry(1.2, 0.35, 2.2), CX + sx * (LANE_W / 2 + 1.1), 0.17, LANE_Z0 + 4 + i * 10.5, 0x8a8f96));
      parts.push(part(new THREE.BoxGeometry(1.2, 0.12, 2.2), CX + sx * (LANE_W / 2 + 1.1), 0.42, LANE_Z0 + 4 + i * 10.5, 0xffd23f));
    }
    for (const sx of [-1, 1]) for (let i = 0; i < 4; i++) { // hook posts at both ends
      parts.push(part(new THREE.CylinderGeometry(0.14, 0.18, 1.1, 8), CX + sx * 5.5, 0.55, i % 2 ? LANE_Z0 + 2 : LANE_Z1 - 2, 0x39434e));
      parts.push(part(new THREE.SphereGeometry(0.2, 8, 6), CX + sx * 5.5, 1.2, i % 2 ? LANE_Z0 + 2 : LANE_Z1 - 2, 0xffd23f));
    }
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.9 }), this.group);
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 245, text: 'TOW', color: 0xffd23f });
    props.add(this.group, 'gantry', { x: CX, z: LANE_Z1 + 2, text: 'TOWLINE TANGO', color: 0xff7a2a });
    props.add(this.group, 'barrier', { x: CX - LANE_W / 2 - 2.2, z: 254, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(this.group, 'barrier', { x: CX + LANE_W / 2 + 2.2, z: 254, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(this.group, 'barrier', { x: CX - LANE_W / 2 - 2.2, z: 239, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(this.group, 'barrier', { x: CX + LANE_W / 2 + 2.2, z: 239, rotY: Math.PI / 2, color: 0xff7a2a });
    props.add(this.group, 'lamp', { x: CX - LANE_W / 2 - 4, z: 245 });
    props.add(this.group, 'lamp', { x: CX + LANE_W / 2 + 4, z: 245 });
    props.add(this.group, 'crates', { x: CX - LANE_W / 2 - 4.5, z: 268, rotY: 0.3, color: 0x8a5a3a });
    props.add(this.group, 'tyres', { x: CX + LANE_W / 2 + 4.5, z: 268, color: 0xd8322a });
    props.add(this.group, 'floodlight', { x: CX - LANE_W / 2 - 4, z: 230, rotY: Math.PI / 2, color: 0xfff2c0 });
  }

  /** Parked display trucks for idle / show hours; the live tango resets them. */
  private ensureTrucks() {
    if (!this.canSpawn()) { this.buildFallback(); return; }
    if (!this.myTruck || this.myTruck.destroyed) {
      this.myTruck = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, PLAYER_Z), Math.PI, 0x2a6fd8);
      this.myTruck.input.handbrake = true;
    }
    if (!this.rival || this.rival.destroyed) {
      this.rival = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, RIVAL_Z), 0, 0xd8322a);
      this.rival.input.handbrake = true;
    }
    this.spawnedMine = true;
  }

  private buildFallback() {
    if (this.fallback.length) return;
    for (const [z, hex, yaw] of [[PLAYER_Z, 0x2a6fd8, Math.PI], [RIVAL_Z, 0xd8322a, 0]] as const) {
      const parts: THREE.BufferGeometry[] = [];
      parts.push(part(new THREE.BoxGeometry(2.6, 1.1, 6.2), 0, 0.95, 0, hex));
      parts.push(part(new THREE.BoxGeometry(2.4, 1.0, 2.2), 0, 2.0, yaw === 0 ? 1.7 : -1.7, 0xdfe9ee));
      parts.push(part(new THREE.BoxGeometry(2.6, 0.25, 6.4), 0, 1.55, 0, 0x111418));
      for (const [wx, wz] of [[-1.25, 2.1], [1.25, 2.1], [-1.25, -2.1], [1.25, -2.1]]) parts.push(part(new THREE.CylinderGeometry(0.5, 0.5, 0.4, 10), wx, 0.5, wz, 0x101010, 0, 0, Math.PI / 2));
      const merged = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!merged) continue;
      this.geos.push(merged);
      const g = new THREE.Group();
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.6 }));
      mesh.castShadow = false; g.add(mesh);
      g.position.set(CX, 0, z); g.rotation.y = yaw;
      this.dyn.add(g); this.fallback.push(g);
    }
  }

  private resetTruck(v: Vehicle, z: number, yaw: number) {
    const t = v.body.translation();
    v.body.setTranslation({ x: CX, y: t.y, z }, true);
    v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
    v.driver = null;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.hoursOpen()) { this.game.hud.toast('TOWLINE CLOSED', `Tangos run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.canSpawn()) { this.game.hud.toast('NO TRUCKS', 'Tow trucks are not available here'); return; }
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed && pv.kind === 'truck') {
      this.myTruck = pv; this.spawnedMine = false;
      if (!this.rival || this.rival.destroyed) this.rival = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, RIVAL_Z), 0, 0xd8322a);
    } else {
      if (pv && !pv.destroyed) { try { this.game.player.exit(); } catch { /* keep going */ } }
      if (!this.myTruck || this.myTruck.destroyed) this.myTruck = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, PLAYER_Z), Math.PI, 0x2a6fd8);
      this.spawnedMine = true;
      if (!this.rival || this.rival.destroyed) this.rival = this.game.spawnVehicle('truck', new THREE.Vector3(CX, 0.9, RIVAL_Z), 0, 0xd8322a);
    }
    if (!this.myTruck || !this.rival) return;
    this.resetTruck(this.myTruck, PLAYER_Z, Math.PI);
    this.resetTruck(this.rival, RIVAL_Z, 0);
    try { this.game.player.enter(this.myTruck); this.game.bus.emit('playerEnterVehicle', { vehicle: this.myTruck }); } catch { /* on foot is fine */ }
    this.active = true; this.timeLeft = DURATION; this.elapsed = 0;
    this.intact = true; this.snapCd = 0; this.paid1 = false; this.progress = 0;
    this.rivalPhase = 0; this.phaseT = 0; this.ropeTaut = false;
    this.pullPct = 0; this.loadSpeed = 0; this.bend = 0;
    this.myTruck.input.handbrake = false;
    this.goalRing1?.setVisible(true); this.goalRing2?.setVisible(true);
    this.bendRing1?.setVisible(true); this.bendRing2?.setVisible(true);
    this.rope.visible = true;
    this.tangos++;
    this.game.bus.emit('mission', { kind: 'start', id: 'towline-tango', text: 'Drag the rival tow truck 30 m north - feed the rope, then surge' });
    this.game.hud.toast('TOWLINE TANGO!', `10 m pays ${PAY.job} dollars, 30 m pays ${PAY.gig} - slack pulls nothing`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private stop(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.rope.visible = false;
    this.goalRing1?.setVisible(false); this.goalRing2?.setVisible(false);
    this.bendRing1?.setVisible(false); this.bendRing2?.setVisible(false);
    this.pullPct = 0; this.loadSpeed = 0; this.bend = 0;
    if (this.rival) { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; }
    if (this.myTruck && this.spawnedMine && !this.myTruck.destroyed && this.game.player.vehicle !== this.myTruck) {
      try { this.game.removeVehicle(this.myTruck); } catch { /* already gone */ }
      this.myTruck = null; this.spawnedMine = false;
    } else if (this.myTruck && this.spawnedMine && this.game.player.vehicle === this.myTruck) {
      try { this.game.player.exit(); } catch { /* already out */ }
      try { this.game.removeVehicle(this.myTruck); } catch { /* already gone */ }
      this.myTruck = null; this.spawnedMine = false;
    }
    if (win) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'towline-tango' });
      this.game.hud.toast('TANGO WON!', why);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'towline-tango' });
      this.game.hud.toast('TANGO LOST', why);
    }
    this.setHud('');
    this.ensureTrucks();
  }
  cancel() { this.stop(false, 'Tango called off'); }
  abort() { this.stop(false, 'Tango called off'); }

  private snapRope() {
    this.intact = false; this.snapCd = 4; this.snaps++;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('ROPE SNAPPED!', '-10 seconds - re-hook when the trucks close up');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
    if (this.timeLeft <= 0) this.stop(false, 'Snapped out of time');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(path: string, vol = 0.5) {
    try { (this.game as any).audio?.play(path, { volume: vol }); } catch { /* optional */ }
  }

  /** Rival AI: reverse south in bursts, coast, surge after the 10 m mark. */
  private driveRival(dt: number) {
    const r = this.rival; if (!r) return;
    this.phaseT -= dt;
    if (this.phaseT <= 0) {
      const hot = this.progress >= GOAL1;
      this.rivalPhase = hot ? Math.floor(Math.random() * 3) : Math.floor(Math.random() * 3);
      this.phaseT = this.rivalPhase === 2 ? 2.2 : this.rivalPhase === 1 ? 2.5 : 6; // surge / coast / haul
    }
    const p = r.position, f = r.forward(_dir);
    // Bend gates: swing sideways toward the gate offset, hauling south, so the
    // load's lateral momentum drags the tow car through the bend.
    let tx = CX;
    if (Math.abs(p.z - BEND_Z[0]) < 8) tx = BEND_X[0];
    else if (Math.abs(p.z - BEND_Z[1]) < 8) tx = BEND_X[1];
    const tz = p.z - 18;
    const cross = f.z * (tx - p.x) - f.x * (tz - p.z); // left is positive, as in ai/Driver.ts
    let throttle = this.rivalPhase === 2 ? -1 : this.rivalPhase === 1 ? 0 : -0.85;
    if (this.intact && this.ropeTaut && this.rivalPhase === 0) throttle = -0.95;
    if (tx !== CX && this.intact) throttle = -0.9;
    const steer = THREE.MathUtils.clamp(-cross / Math.hypot(tx - p.x, tz - p.z) * 2.2, -1, 1); // it hauls backwards: the tail goes where the wheel points
    r.input.throttle = throttle; r.input.steer = steer; r.input.handbrake = false;
  }

  fixedUpdate(dt: number) {
    if (this.disposed || !this.active || !this.myTruck || !this.rival) return;
    if (this.myTruck.destroyed || this.rival.destroyed) return;
    const a = this.myTruck.body, b = this.rival.body;
    const ta = a.translation(), tb = b.translation();
    const va = a.linvel(), vb = b.linvel();
    _a.x = ta.x; _a.y = ta.y; _a.z = ta.z;
    _b.x = tb.x; _b.y = tb.y; _b.z = tb.z;
    _va.x = va.x; _va.y = va.y; _va.z = va.z;
    _vb.x = vb.x; _vb.y = vb.y; _vb.z = vb.z;
    const dx = _b.x - _a.x, dy = _b.y - _a.y, dz = _b.z - _a.z;
    const len = Math.hypot(dx, dy, dz);
    if (this.snapCd > 0) {
      this.snapCd -= dt;
      if (this.snapCd <= 0 && len <= REHOOK_LEN) {
        this.intact = true;
        this.game.hud.toast('ROPE RE-HOOKED', 'Feed it with speed, then surge');
        this.sound('/assets/audio/kenney-interface-sounds/click_001.ogg', 0.45);
      }
      this.ropeTaut = false; this.pullPct = 0; this.loadSpeed = 0;
      return;
    }
    if (!this.intact) { this.ropeTaut = false; this.pullPct = 0; this.loadSpeed = 0; return; }
    if (len > SNAP_LEN) { this.snapRope(); return; }
    if (len <= ROPE) { this.ropeTaut = false; this.pullPct *= 0.8; this.loadSpeed = Math.hypot(_vb.x, _vb.z); return; }
    this.ropeTaut = true;
    this.loadSpeed = Math.hypot(_vb.x, _vb.z);
    const ux = dx / len, uz = dz / len; // horizontal only: never lift a truck
    const px = -uz, pz = ux; // lateral axis, perpendicular to the rope
    // Separation speed along the rope (positive = pulling apart). Closing
    // speed is the load running into the tow car: its momentum must carry
    // the tow car, not vanish (the old max(0, apart) dropped it entirely).
    const apart = (_va.x - _vb.x) * ux + (_va.z - _vb.z) * uz;
    const rivalToward = -(_vb.x * ux + _vb.z * uz); // load speed toward the player
    const latRel = (_vb.x - _va.x) * px + (_vb.z - _va.z) * pz; // load sideways vs tow car
    const stretch = len - ROPE;
    // Longitudinal: stretch pulls together; separating damps hard; closing
    // and a fast load push the tow car along -u in proportion to load speed.
    let j = (stretch * 9000 + Math.max(0, apart) * 5200 + Math.max(0, -apart) * 2600 + Math.max(0, rivalToward) * 1400) * dt;
    if (j > 1400) j = 1400;
    _a.x = ux * j; _a.y = 0; _a.z = uz * j;
    b.applyImpulse(_a, true); // load pulled toward the tow car
    _a.x = -ux * j; _a.z = -uz * j;
    a.applyImpulse(_a, true); // load pulls back on the tow car, ∝ load speed
    // Lateral bend coupling: a load swinging sideways drags the tow car with it.
    const latGain = Math.min(1, Math.max(0.3, stretch / 4));
    let lj = latRel * 2600 * latGain * dt;
    if (lj > 450) lj = 450; else if (lj < -450) lj = -450;
    if (lj !== 0) {
      _a.x = px * lj; _a.z = pz * lj;
      a.applyImpulse(_a, true); // tow car dragged toward the load's swing
      _a.x = -px * lj; _a.z = -pz * lj;
      b.applyImpulse(_a, true);
    }
    const pullTarget = Math.min(100, Math.max(0, Math.max(0, -apart) * 6 + Math.max(0, rivalToward) * 5 + Math.abs(latRel) * 9 + stretch * 3));
    this.pullPct += (pullTarget - this.pullPct) * Math.min(1, dt * 8);
  }

  private updateRopeVisual() {
    const a = this.myTruck, b = this.rival;
    if (!this.active || !a || !b || a.destroyed || b.destroyed) { this.rope.visible = false; return; }
    this.rope.visible = true;
    const pa = a.position, pb = b.position;
    const fxA = Math.sin(a.yaw), fzA = Math.cos(a.yaw);
    const fxB = Math.sin(b.yaw), fzB = Math.cos(b.yaw);
    const hx = pa.x + fxA * 3.2, hz = pa.z + fzA * 3.2;
    const kx = pb.x + fxB * 3.2, kz = pb.z + fzB * 3.2;
    _dir.set(kx - hx, 0, kz - hz);
    const len = Math.hypot(_dir.x, _dir.z) || 0.001;
    const slack = Math.max(0, ROPE - Math.hypot(pa.x - pb.x, pa.z - pb.z));
    const sag = this.intact ? Math.min(0.9, slack * 0.12) : 0.4;
    this.rope.position.set((hx + kx) / 2, 1.1 - sag * 0.5, (hz + kz) / 2);
    this.rope.scale.set(1, len, 1);
    _q.setFromUnitVectors(_up, _dir.set(_dir.x / len, 0, _dir.z / len));
    this.rope.quaternion.copy(_q);
    const want = !this.intact ? 0xff4444 : this.ropeTaut ? 0xffd23f : 0x35e0ff;
    if (this.ropeMat.color.getHex() !== want) this.ropeMat.color.setHex(want);
  }

  private offerStart() {
    const inter = (this.game as any).interact;
    if (!inter || this.game.dead || this.active) return;
    const p = this.game.player.position;
    if ((p.x - CX) ** 2 + (p.z - PLAYER_Z) ** 2 > 81) return;
    inter.offer({
      id: 'towline-tango-start', x: CX, y: 1, z: PLAYER_Z, r: 9, priority: 4, vehicleOk: true,
      label: this.hoursOpen() ? `Start a towline tango - 10 m pays ${PAY.job} dollars, 30 m pays ${PAY.gig}` : `Towline tango ${OPEN_H}:00-${CLOSE_H}:00`,
      act: () => this.start(),
    });
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - 245) ** 2 < NEAR * NEAR;
    this.group.visible = nearCam;
    this.dyn.visible = nearCam;
    if (!nearCam && !this.active) { this.setHud(''); return; }
    const p = this.game.player?.position;

    if (!this.active) {
      if (p && (p.x - CX) ** 2 + (p.z - PLAYER_Z) ** 2 < 196 && !this.game.dead) {
        this.setHud(this.hoursOpen() ? `TOWLINE TANGO - drag the rival 30 m north for ${PAY.gig} dollars` : `TOWLINE TANGO ${OPEN_H}:00-${CLOSE_H}:00`);
      } else this.setHud('');
      this.offerStart();
      return;
    }
    this.timeLeft -= d; this.elapsed += d;
    if (this.game.dead) { this.stop(false, 'You went down'); return; }
    if (this.game.player.vehicle !== this.myTruck) { this.stop(false, 'You left your truck'); return; }
    if (this.timeLeft <= 0) { this.stop(false, 'Out of time - the rival kept his truck'); return; }
    if (!this.rival || this.rival.destroyed) { this.stop(false, 'Rival truck vanished'); return; }
    this.progress = this.rival.position.z - RIVAL_Z;
    if (!this.paid1 && this.progress >= GOAL1) {
      this.paid1 = true;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'towline tango 10 m' });
      this.game.hud.toast('10 METRES!', `+${PAY.job} dollars - 20 more for the gig`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.5);
    }
    if (this.progress >= GOAL2) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'towline tango 30 m' });
      this.stop(true, `Rival dragged 30 m north - +${PAY.gig} dollars`);
      return;
    }
    if (this.progress <= -LOSE_BACK) { this.stop(false, 'The rival hauled you backwards'); return; }
    this.bend = Math.abs(this.rival.position.z - BEND_Z[0]) < 8 ? 1 : Math.abs(this.rival.position.z - BEND_Z[1]) < 8 ? 2 : 0;
    this.bendRing1?.setColor(this.bend === 1 ? 0xffd23f : 0xff8c42);
    this.bendRing2?.setColor(this.bend === 2 ? 0xffd23f : 0xff8c42);
    this.driveRival(d);
    this.updateRopeVisual();
    this.blip.x = CX; this.blip.z = this.rival.position.z;
    this.game.frameBlips.push(this.blip);
    const ropeTxt = !this.intact ? 'ROPE SNAPPED' : this.ropeTaut ? `PULL ${Math.round(this.pullPct)}%` : 'ROPE SLACK - feed it';
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(this.bend ? `TOWLINE ${Math.max(0, Math.round(this.progress))}/${GOAL2} m - ${mm}:${ss} - BEND ${this.bend}: FEATHER, let it carry you` : `TOWLINE ${Math.max(0, Math.round(this.progress))}/${GOAL2} m - ${mm}:${ss} - ${ropeTxt} - surge on momentum`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.myTruck && !this.myTruck.destroyed && this.game.player.vehicle !== this.myTruck) {
      try { this.game.removeVehicle(this.myTruck); } catch { /* already gone */ }
    }
    if (this.rival && !this.rival.destroyed) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.myTruck = null; this.rival = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.ropeGeo.dispose(); this.ropeMat.dispose();
    this.cones?.dispose();
    this.startRing?.remove(); this.goalRing1?.remove(); this.goalRing2?.remove();
    this.bendRing1?.remove(); this.bendRing2?.remove();
    this.hud?.remove();
    delete (this.game as any).towlineTango;
  }
}
