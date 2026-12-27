import { steerLane } from '../ai/steerTo';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 410, CZ = 123;          // road centre (x = 410 is a road) and the offer spot
const LANE_X = 403.6;              // west lane, 6.4 m off the road centre, truck travels +z
const SIDE_X = 421;                 // sidewalk, 11 m off the road centre
const NEAR = 300;
const HOLD_GOAL = 30;              // seconds in the pocket to bank the gig
const RUN_LIMIT = 180;              // safety cap on a run
const DRAFT_LO = 2, DRAFT_HI = 4.5; // clearance (m) behind the truck's bumper
const LATERAL = 2.4;                // how far sideways the pocket reaches
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

export class DraftZone implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: LANE_X, z: 100, color: '#22ddff', size: 9 };
  private coneBatch: InstBatch | null = null;
  private startRing: InstHandle | null = null;
  private pocket: InstHandle | null = null;
  private truck: Vehicle | null = null;
  private gantry: THREE.Object3D | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackBrake: THREE.MeshBasicMaterial | null = null;
  private fbX = LANE_X;
  private fbZ = 100;
  private fbSpeed = 0;
  private fbSway = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private active = false;
  private hold = 0;
  private outT = 0;
  private timeLeft = RUN_LIMIT;
  private checkAcc = 0;
  private inDraft = false;
  private gap = 99;
  private penaltyCd = 0;
  private boosted: Vehicle | null = null;
  private eventT = 3;
  private eventKind: 'cruise' | 'brake' | 'swerve' = 'cruise';
  private swayTarget = 0;
  private pocketX = 999;
  private pocketZ = 999;

  constructor(private game: Game) {
    (game as any).draftZone = this;
    this.group.name = 'draft-zone';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'draft-zone', name: 'DRAFT ZONE', glyph: 'D', bg: '#0e7f8c',
        rows: () => [{
          t: 'Draft Zone', s: this.active ? `Pocket ${this.hold.toFixed(1)}/${HOLD_GOAL}s` : `12:00-20:00 - hold 30s for ${PAY.gig} dollars`,
          c: '#22ddff', act: () => { if (!this.active) this.start(); },
        }],
      });
    } catch { /* phone optional */ }
  }

  private hour(): number {
    const h = this.game.gfx.timeOfDay;
    return typeof h === 'number' && isFinite(h) ? h : 14;
  }
  private open(): boolean { return this.hour() >= 12 && this.hour() < 20; }
  busy(): boolean { return this.active; }

  private build() {
    // Rest: one pavement neon sign and the start ring only. The road gantry, pocket cones and truck are live-only.
    this.gantry = props.add(this.group, 'gantrywide', { x: CX, z: CZ, text: 'DRAFT ZONE', color: 0x22ddff });
    this.gantry.visible = false;
    props.add(this.group, 'neon', { x: SIDE_X, y: 4.2, z: CZ, rotY: -Math.PI / 2, text: 'DRAFT', color: 0x22ddff });
    props.add(this.group, 'lamp', { x: SIDE_X - 1, z: CZ - 12, color: 0xffe9a0 });
    props.add(this.group, 'lamp', { x: SIDE_X - 1, z: CZ + 12, color: 0xffe9a0 });
    props.add(this.group, 'crates', { x: SIDE_X + 1, z: CZ + 8, color: 0xb08a4f });
    props.add(this.group, 'bench', { x: SIDE_X, z: CZ - 8, rotY: -Math.PI / 2 });
    props.add(this.group, 'cones', { x: SIDE_X, z: CZ + 14, rotY: Math.PI / 2, color: 0xff7722 });
    this.coneBatch = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.55, 0.35), color: 0xff7722 });
    for (let i = 0; i < 8; i++) {
      _m.makeTranslation(SIDE_X - 0.5, 0, CZ - 24 + i * 6.8);
      this.coneBatch.setMatrixAt(i, _m);
      this.coneBatch.setColorAt(i, _c.setHex(0xff7722));
    }
    this.coneBatch.visible = false;
    this.startRing = inst.add('ring', { x: SIDE_X, y: 0.06, z: CZ, scale: 2.6, color: 0x22ddff, owner: this.group });
    this.pocket = inst.add('ring', { x: LANE_X, y: 0.06, z: 95, scale: 3, color: 0x22ddff, owner: this.group });
    this.pocket.setVisible(false);
  }

  private trySpawn(kind: string, x: number, z: number, color: number): Vehicle | null {
    try {
      const spawn = (this.game as any).spawnVehicle;
      if (typeof spawn !== 'function') return null;
      const k = kind in VEHICLE_SPECS ? kind : 'sedan';
      const v = spawn.call(this.game, k, new THREE.Vector3(x, 0.9, z), 0, color) as Vehicle | null;
      if (v) { v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0; }
      return v ?? null;
    } catch { return null; }
  }

  private buildFallbackTruck(x: number, z: number) {
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(2.6, 1.6, 6).toNonIndexed(); body.translate(0, 1.15, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(2.4, 1.4, 1.8).toNonIndexed(); cab.translate(0, 2.2, 2.6); parts.push(cab);
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    parts.forEach((g) => g.dispose());
    this.myGeos.push(geo);
    const g = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xe8e2d4, roughness: 0.5, metalness: 0.3 }));
    mesh.castShadow = false;
    const lampGeo = new THREE.BoxGeometry(2.2, 0.22, 0.1); this.myGeos.push(lampGeo);
    this.fallbackBrake = mats.uniqueBasic({ color: 0x550000 });
    const lamp = new THREE.Mesh(lampGeo, this.fallbackBrake);
    lamp.position.set(0, 1.3, -3.05);
    g.add(mesh, lamp);
    g.position.set(x, 0, z);
    this.group.add(g);
    this.fallback = g; this.fbX = x; this.fbZ = z; this.fbSpeed = 0;
  }

  private teleportTruck(x: number, z: number) {
    if (this.truck && !this.truck.destroyed) {
      try {
        _q.setFromAxisAngle(_up, 0);
        this.truck.body.setRotation(_q, true);
        this.truck.body.setTranslation({ x, y: 0.9, z }, true);
        this.truck.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.truck.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } catch { /* body gone */ }
      return;
    }
    if (this.fallback) { this.fbX = x; this.fbZ = z; this.fbSpeed = 0; this.fallback.position.set(x, 0, z); }
  }

  private truckState(): { x: number; z: number; speed: number; hz: number } | null {
    if (this.truck && !this.truck.destroyed) return { x: this.truck.position.x, z: this.truck.position.z, speed: this.truck.speed, hz: this.truck.spec.hz };
    if (this.fallback) return { x: this.fbX, z: this.fbZ, speed: this.fbSpeed, hz: 3 };
    return null;
  }

  private removeTruck() {
    this.clearBoost();
    if (this.truck && !this.truck.destroyed && this.game.player.vehicle !== this.truck) {
      this.truck.input.throttle = 0; this.truck.input.steer = 0; this.truck.input.handbrake = true;
      try { (this.game as any).removeVehicle?.(this.truck); } catch { /* gone */ }
    }
    this.truck = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    if (this.fallbackBrake) { this.fallbackBrake.dispose(); this.fallbackBrake = null; }
  }

  private clearBoost() {
    if (this.boosted) {
      try { if ((this.boosted as any).powerScale === 1.18) (this.boosted as any).powerScale = 1; } catch { /* gone */ }
      this.boosted = null;
    }
  }

  private setBoost(v: Vehicle | null) {
    if (v && v !== this.boosted) this.clearBoost();
    if (!v) return;
    try {
      const anyV = v as any;
      if (anyV.powerScale !== 1.18) anyV.powerScale = 1.18; // +18% engine force: the slipstream feel
      this.boosted = v;
    } catch { /* powerScale optional */ }
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('CLOSED', 'Draft Zone runs 12:00-20:00'); return; }
    this.active = true;
    this.hold = 0; this.outT = 0; this.timeLeft = RUN_LIMIT;
    this.checkAcc = 0; this.inDraft = false; this.gap = 99; this.penaltyCd = 0;
    this.eventKind = 'cruise'; this.eventT = 3; this.swayTarget = 0;
    const pz = this.game.player.position.z;
    const tz = Math.max(40, Math.min(215, pz + 28));
    if (!this.truck && !this.fallback) this.truck = this.trySpawn('truck', LANE_X, tz, 0xe8e2d4);
    if (!this.truck && !this.fallback) this.buildFallbackTruck(LANE_X, tz);
    this.teleportTruck(LANE_X, tz);
    if (this.truck && !this.truck.destroyed) {
      this.truck.driver = 'ai'; this.truck.input.handbrake = false;
      (this.truck as any)._noSleep = true;
    }
    this.pocket?.setVisible(true);
    this.startRing?.setVisible(false);
    if (this.gantry) this.gantry.visible = true;
    if (this.coneBatch) this.coneBatch.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'draft-zone', text: 'Hold the truck draft for 30s' });
    this.game.hud.toast('DRAFT ZONE', 'Surf 2-4 m behind the truck - do not touch its bumper');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
  }

  stop() { if (this.active) this.endRun(false); }

  private endRun(won: boolean) {
    if (!this.active) return;
    this.active = false;
    this.clearBoost();
    this.inDraft = false;
    this.pocket?.setVisible(false);
    this.startRing?.setVisible(true);
    if (this.gantry) this.gantry.visible = false;
    if (this.coneBatch) this.coneBatch.visible = false;
    this.removeTruck();
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'draft zone gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'draft-zone' });
      this.game.hud.toast('GIG BANKED', `30s in the draft - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'draft-zone' });
      this.game.hud.toast('DRAFT OVER', `Held ${Math.floor(this.hold)}s of 30 - no gig`);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private ensureHud() {
    if (this.hud) return;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private pickEvent() {
    const r = Math.random();
    if (r < 0.35) { this.eventKind = 'brake'; this.eventT = 1.3 + Math.random() * 0.8; this.swayTarget = 0; }
    else if (r < 0.7) { this.eventKind = 'swerve'; this.eventT = 2.5 + Math.random() * 1; this.swayTarget = (Math.random() < 0.5 ? -1 : 1) * (1.4 + Math.random() * 0.6); }
    else { this.eventKind = 'cruise'; this.eventT = 3 + Math.random() * 2; this.swayTarget = 0; }
  }

  private driveTruck(dt: number) {
    this.eventT -= dt;
    if (this.eventT <= 0) this.pickEvent();
    const desired = this.eventKind === 'brake' ? 6.5 : this.eventKind === 'swerve' ? 14 : 15;
    const targetX = LANE_X + this.swayTarget;
    if (this.truck && !this.truck.destroyed) {
      const v = this.truck;
      v.input.handbrake = false;
      v.input.steer = steerLane(v, 'x', targetX, 0.8);
      if (v.speed < desired - 0.6) v.input.throttle = 0.85;
      else if (v.speed > desired + 0.6) v.input.throttle = -0.7;
      else v.input.throttle = 0.25;
      return;
    }
    if (!this.fallback) return;
    this.fbSpeed = THREE.MathUtils.clamp(this.fbSpeed + (desired - this.fbSpeed) * Math.min(1, dt * (desired < this.fbSpeed ? 2.2 : 0.7)), 0, 16);
    this.fbX += (targetX - this.fbX) * Math.min(1, dt * 1.6);
    this.fbZ += this.fbSpeed * dt;
    this.fallback.position.set(this.fbX, 0, this.fbZ);
    if (this.fallbackBrake) this.fallbackBrake.color.setHex(this.eventKind === 'brake' ? 0xff1100 : 0x550000);
  }

  private gapCheck() {
    const pv = this.game.player.vehicle;
    const ts = this.truckState();
    if (!pv || pv.destroyed || !ts) { this.inDraft = false; this.outT += 0.1; this.setBoost(null); return; }
    const gap = (ts.z - pv.position.z) - (ts.hz + pv.spec.hz);
    const lateral = Math.abs(ts.x - pv.position.x);
    this.gap = gap;
    const was = this.inDraft;
    this.inDraft = gap >= DRAFT_LO && gap <= DRAFT_HI && lateral <= LATERAL && pv.speed > 4;
    if (this.inDraft) {
      this.hold += 0.1; this.outT = 0;
      if (!was) this.game.hud.toast('IN THE DRAFT', 'Top speed +15% - stay 2-4 m back');
      this.setBoost(pv);
    } else {
      this.outT += 0.1;
      this.setBoost(null);
      if (this.outT > 5 && this.hold > 0) {
        this.hold = 0; this.outT = 0;
        this.game.hud.toast('DRAFT LOST', 'Out of the pocket for 5s - hold resets');
      }
    }
    // Bumper touch: closing faster than 6 m/s (or deep overlap) costs 10 s of hold and 10 heat.
    const rel = pv.speed - ts.speed;
    if (this.penaltyCd <= 0 && (gap <= 0.5 && rel > 6 || gap < -0.8)) {
      this.penaltyCd = 2.5;
      this.hold = Math.max(0, this.hold - 10);
      try { this.game.wanted.addHeat(10); } catch { /* wanted missing */ }
      this.game.hud.toast('BUMPER!', 'Hit the truck - hold -10s, +10 heat');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      this.group.visible = false;
      if (this.active) { this.clearBoost(); this.inDraft = false; }
      this.setHud(''); return;
    }
    this.group.visible = true;
    this.ensureHud();
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;

    if (!this.active && !this.game.dead) {
      if ((p.x - SIDE_X) * (p.x - SIDE_X) + (p.z - CZ) * (p.z - CZ) < 196) {
        (this.game as any).interact?.offer({
          id: 'draft-zone-start', x: SIDE_X, y: 1, z: CZ, r: 14, priority: 3, vehicleOk: true,
          label: this.open() ? `Start Draft Zone - hold 30s, ${PAY.gig} dollars` : 'Draft Zone - opens 12:00',
          act: () => this.start(),
        });
        this.setHud(this.open() ? `DRAFT ZONE - surf 2-4 m behind a truck for 30s, +${PAY.gig} dollars` : 'DRAFT ZONE - opens 12:00');
      } else if (this.lastHud) this.setHud('');
    } else if (!this.active && this.lastHud) this.setHud('');
    if (!this.active) return;

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.endRun(false); return; }
    if (this.game.dead) { this.endRun(false); return; }
    if (this.penaltyCd > 0) this.penaltyCd -= d;

    this.driveTruck(d);

    // Keep the truck ahead of a player who got through it, and bring it back on street.
    const ts = this.truckState();
    if (ts && (ts.z > 235 || p.z > ts.z + 10)) {
      this.teleportTruck(LANE_X, p.z + 20);
      if (this.truck && !this.truck.destroyed) { this.truck.driver = 'ai'; this.truck.input.handbrake = false; }
    }
    const ts2 = this.truckState();
    if (ts2) {
      this.blip.x = ts2.x; this.blip.z = ts2.z;
      this.game.frameBlips.push(this.blip);
      const px = ts2.x, pz = ts2.z - ts2.hz - 3.2;
      if (Math.abs(px - this.pocketX) > 0.3 || Math.abs(pz - this.pocketZ) > 0.3) {
        this.pocket?.set(px, 0.06, pz, 3);
        this.pocket?.setColor(this.inDraft ? 0x33ff66 : 0xffc832);
        this.pocketX = px; this.pocketZ = pz;
      }
    }

    // Gap check at 10 Hz, only while the player is in a car.
    const pv = this.game.player.vehicle;
    if (pv && !pv.destroyed) {
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) { this.checkAcc = 0; this.gapCheck(); }
    } else {
      this.inDraft = false; this.setBoost(null);
      this.outT += d;
      if (this.outT > 5 && this.hold > 0) { this.hold = 0; this.outT = 0; this.game.hud.toast('DRAFT LOST', 'Out of the pocket for 5s - hold resets'); }
    }
    if (this.hold >= HOLD_GOAL) { this.endRun(true); return; }

    this.setHud(this.inDraft
      ? `DRAFT ${this.hold.toFixed(1)}/30s - pocket +15% - gap ${Math.max(0, this.gap).toFixed(1)}m`
      : `DRAFT ${this.hold.toFixed(1)}/30s - get 2-4m behind the truck - ${Math.ceil(this.timeLeft)}s left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hold: Math.round(this.hold * 10) / 10,
      inDraft: this.inDraft, gap: Math.round(this.gap * 10) / 10, event: this.eventKind,
      hour: this.hour(), open: this.open(), truck: !!this.truckState(),
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearBoost();
    this.removeTruck();
    this.coneBatch?.dispose(); this.coneBatch = null;
    this.startRing?.remove(); this.startRing = null;
    this.pocket?.remove(); this.pocket = null;
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).draftZone;
  }
}
