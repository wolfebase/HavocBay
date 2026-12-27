/**
 * S3817 - Isla north forest cutback chase.
 * The trees are the brakes: the quarry only cuts back when a tree line
 * closes behind it, so the player chases the cutback, not the car. A quarry
 * and a cop car lap a dirt loop in a forest clearing; when the quarry runs
 * into a wooded sector the cop is held back and a cutback window opens.
 * Hold the offer on the quarry for 1 s inside a window for PAY.job and heat;
 * call one in wide open ground and 10 s comes off the clock. Six cutbacks
 * banks the chase early, two or more banks it at the whistle.
 * Show spot: -1140,73.5,-1510,18,-1140,73,-1494.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -1140, CZ = -1494;
const NEAR = 300;
const DURATION = 75;
const NEED = 6;
const MIN_BANK = 2;
const AUTO_EVERY = 360; // 6 real minutes
const CUTBACK_COOLDOWN = 3;
const WOODED = new Set([2, 5]); // waypoint targets where a tree line closes behind the quarry

interface Pt { x: number; z: number }

export class IslaNorthForestChase implements System {
  static anchor = { x: CX, z: CZ, r: 40 };

  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private gy = 71.5;
  private waypoints: Pt[] = [];
  private quarry: Vehicle | null = null;
  private cop: Vehicle | null = null;
  private quarryIdx = 1;
  private copIdx = 0;
  private timeLeft = 0;
  private cutbacks = 0;
  private closing = false;
  private cutbackCd = 0;
  private nextAuto = 0;
  private acc = 0;
  private tickAcc = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3a', size: 10, job: true };
  private lampMat = mats.unique({ color: 0x222222, emissive: 0xffaa22, emissiveIntensity: 1.2 });
  private lampHead: THREE.Mesh | null = null;
  private lampGeo: THREE.BufferGeometry | null = null;
  private poleGeo: THREE.BufferGeometry | null = null;
  private zoneRings: InstHandle[] = [];
  private startRing: InstHandle;
  private marshal: CharacterModel | null = null;
  private runs = 0;

  constructor(private game: Game) {
    (game as any).islaNorthForestChase = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 71.5 */ }
    this.group.name = 'isla-north-forest-chase';
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      this.waypoints.push({ x: CX + Math.cos(a) * 20, z: CZ + Math.sin(a) * 13 });
    }
    this.build();
    this.game.gfx.scene.add(this.group);
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 4, color: 0xffaa22, owner: this.group });
    for (const idx of WOODED) {
      const p = this.waypoints[idx];
      this.zoneRings.push(inst.add('ring', { x: p.x, y: this.gy + 0.06, z: p.z, scale: 5, color: 0x2fae4e, owner: this.group }));
    }
    // Marshal ped watching the clearing.
    try {
      this.marshal = new CharacterModel(MODELS.man);
      this.marshal.applyLook(randomLook('worker', false, () => 0.37));
      this.marshal.object.position.set(CX - 9, this.gy, CZ + 7);
      this.marshal.object.rotation.y = Math.atan2(CX - (CX - 9), CZ - (CZ + 7));
      this.marshal.whenReady.then(() => this.marshal?.play('idle', 0)).catch(() => {});
      this.group.add(this.marshal.object);
    } catch { /* ped optional */ }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.nextAuto = this.game.time + AUTO_EVERY;
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private build() {
    const gy = this.gy;
    props.add(this.group, 'sign', { x: CX + 11, y: gy, z: CZ + 11, rotY: -Math.PI * 0.75, text: 'FOREST\nCUTBACK', color: 0xffaa22 });
    props.add(this.group, 'lamp', { x: CX - 13, y: gy, z: CZ + 9 });
    props.add(this.group, 'floodlight', { x: CX - 12, y: gy, z: CZ - 13, rotY: 0.6, color: 0xffaa22 });
    props.add(this.group, 'cones', { x: CX + 13, y: gy, z: CZ - 7, rotY: -0.4 });
    // Cutback lamp: one pole, one head, one unique emissive material.
    this.poleGeo = new THREE.CylinderGeometry(0.09, 0.12, 3.2, 8);
    const pole = new THREE.Mesh(this.poleGeo, mats.std({ color: 0x2c2f36, roughness: 0.6, metalness: 0.5 }));
    pole.position.set(CX + 4, gy + 1.6, CZ + 2);
    pole.castShadow = false;
    this.group.add(pole);
    this.lampGeo = new THREE.SphereGeometry(0.35, 12, 8);
    this.lampHead = new THREE.Mesh(this.lampGeo, this.lampMat);
    this.lampHead.position.set(CX + 4, gy + 3.3, CZ + 2);
    this.lampHead.castShadow = false;
    this.group.add(this.lampHead);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 15 && h < 21; }
  busy(): boolean { return this.active; }

  private carKind(): string { return 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sedan'; }

  private spawn(kind: string, idx: number, color: number): Vehicle | null {
    const p = this.waypoints[idx];
    const next = this.waypoints[(idx + 1) % this.waypoints.length];
    try {
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(p.x, this.gy + 0.9, p.z), Math.atan2(next.x - p.x, next.z - p.z), color);
      v.driver = 'ai';
      return v;
    } catch { return null; }
  }

  start() { this.startRun(true); }

  private startRun(force: boolean) {
    if (this.disposed || this.active || this.game.dead) return;
    if (!force && !this.open()) return;
    this.active = true;
    this.timeLeft = DURATION;
    this.cutbacks = 0;
    this.closing = false;
    this.cutbackCd = 0;
    this.acc = 0; this.tickAcc = 0;
    this.quarryIdx = 1;
    this.copIdx = 0;
    this.quarry = this.spawn(this.carKind(), 0, 0xb03024);
    this.cop = this.spawn('sedan' in VEHICLE_SPECS ? 'sedan' : this.carKind(), 7, 0x2a4fd8);
    this.game.bus.emit('mission', { kind: 'start', id: 'isla-north-forest-chase', text: 'Forest cutback chase - call cutbacks only when the tree line closes' });
    this.game.hud.toast('FOREST CUTBACK LIVE', `Call ${NEED} cutbacks when the trees close - ${DURATION}s`);
  }

  private steerTo(v: Vehicle, tx: number, tz: number, throttle: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = throttle;
    v.input.handbrake = false;
    return Math.hypot(dx, dz);
  }

  private drive(dt: number) {
    if (this.quarry && !this.quarry.destroyed) {
      const t = this.waypoints[this.quarryIdx];
      this.closing = WOODED.has(this.quarryIdx);
      if (this.steerTo(this.quarry, t.x, t.z, this.closing ? 0.9 : 0.75) < 5) this.quarryIdx = (this.quarryIdx + 1) % this.waypoints.length;
    }
    if (this.cop && !this.cop.destroyed) {
      const t = this.waypoints[this.copIdx];
      // The cop targets the quarry's previous waypoint and sits back while a tree line closes.
      if (this.steerTo(this.cop, t.x, t.z, this.closing ? 0.4 : 0.72) < 5) this.copIdx = (this.copIdx + 1) % this.waypoints.length;
    }
  }

  private callCutback() {
    if (!this.active) return;
    if (this.cutbackCd > 0) return;
    if (this.closing) {
      this.cutbacks++;
      this.cutbackCd = CUTBACK_COOLDOWN;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'forest cutback' });
      try { this.game.wanted?.addHeat(15); } catch { /* heat optional */ }
      this.game.hud.toast('CUTBACK CALLED', `${this.cutbacks}/${NEED} - +${PAY.job} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      this.lampMat.emissiveIntensity = 4;
      if (this.cutbacks >= NEED) this.finish(true);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('WIDE OPEN', '-10 s - wait for the tree line to close');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 }); } catch { /* optional */ }
      if (this.timeLeft <= 0) this.finish(this.cutbacks >= MIN_BANK);
    }
  }

  private finish(ok: boolean) {
    this.runs++;
    if (ok) {
      if (this.cutbacks >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'forest cutback bonus' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'isla-north-forest-chase', text: `${NEED} cutbacks banked` });
        this.game.hud.toast('CHASE BANKED', `${NEED} cutbacks - bonus +${PAY.job} dollars`);
      } else {
        this.game.bus.emit('mission', { kind: 'pass', id: 'isla-north-forest-chase', text: `${this.cutbacks} cutbacks banked` });
        this.game.hud.toast('CHASE BANKED', `${this.cutbacks} cutbacks - heat stays with you`);
      }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'isla-north-forest-chase', text: `Only ${this.cutbacks} cutbacks - the quarry slipped away` });
      this.game.hud.toast('QUARRY GONE', `${this.cutbacks}/${NEED} cutbacks`);
    }
    this.stop();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.closing = false;
    for (const v of [this.quarry, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
    this.quarry = null; this.cop = null;
    this.lampMat.emissiveIntensity = 1.2;
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = camNear;
    if (!camNear && !this.active) return;
    if (this.marshal && camNear) { try { this.marshal.update(d); } catch { /* ped optional */ } }
    if (!this.active) {
      // Auto-start every 6 real minutes, 15:00-21:00, only when the camera can see it.
      this.acc += d;
      if (this.acc >= 1) {
        this.acc = 0;
        if (camNear && this.open() && this.game.time >= this.nextAuto && !this.game.dead) {
          this.nextAuto = this.game.time + AUTO_EVERY;
          this.startRun(false);
        }
      }
      if (!this.active) {
        this.startRing.set(CX, this.gy + 0.06, CZ, 4 + Math.sin(this.game.time * 3) * 0.3);
        this.startRing.setColor(this.open() ? 0xffaa22 : 0x666666);
        this.startRing.setVisible(true);
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#ffaa22' : '#888888';
        if (camNear) this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
          (this.game as any).interact?.offer({
            id: 'isla-north-forest-start', x: CX, y: this.gy + 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
            label: `Start the forest cutback chase - ${NEED} cutbacks pays ${PAY.job} dollars each`,
            act: () => this.startRun(true),
          });
        }
      }
      return;
    }
    // Live: cars every frame, checks at 10 Hz.
    this.drive(d);
    this.timeLeft -= d;
    if (this.cutbackCd > 0) this.cutbackCd -= d;
    this.tickAcc += d;
    if (this.tickAcc >= 0.1) {
      this.tickAcc = 0;
      this.lampMat.emissiveIntensity = this.closing ? 3.2 + Math.sin(this.game.time * 12) * 1.2 : 1.2;
      for (let i = 0; i < this.zoneRings.length; i++) this.zoneRings[i].setColor(i === 0 ? (this.closing && this.quarryIdx === 2 ? 0xff5a3a : 0x2fae4e) : (this.closing && this.quarryIdx === 5 ? 0xff5a3a : 0x2fae4e));
      const secs = Math.max(0, Math.ceil(this.timeLeft));
      this.setHud(`CUTBACKS ${this.cutbacks}/${NEED} - ${secs}s - ${this.closing ? 'TREES CLOSING - call now!' : 'wide open - wait for the trees'}`);
    }
    if (this.timeLeft <= 0) { this.finish(this.cutbacks >= MIN_BANK); return; }
    if (this.quarry && !this.quarry.destroyed) {
      this.blip.x = this.quarry.position.x; this.blip.z = this.quarry.position.z;
      this.blip.color = this.closing ? '#ff5a3a' : '#ffaa22';
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && (p.x - this.quarry.position.x) ** 2 + (p.z - this.quarry.position.z) ** 2 < 100) {
        (this.game as any).interact?.offer({
          id: 'isla-north-forest-cutback', x: this.quarry.position.x, y: this.gy + 1.3, z: this.quarry.position.z, r: 10, priority: 7, vehicleOk: true, hold: 1,
          label: this.closing ? `CALL THE CUTBACK ${this.cutbacks + 1}/${NEED} - trees closing, +${PAY.job} dollars` : `Call a cutback - wide open, -10 s if wrong`,
          act: () => this.callCutback(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, busy: this.active,
      cutbacks: this.cutbacks, need: NEED, closing: this.closing,
      timeLeft: this.active ? Math.max(0, Math.round(this.timeLeft * 10) / 10) : 0,
      open: this.open(), runs: this.runs, quarry: !!this.quarry, cop: !!this.cop, x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const v of [this.quarry, this.cop]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v) { try { this.game.removeVehicle(v); } catch { /* gone */ } }
    }
    this.quarry = null; this.cop = null;
    try { this.startRing.remove(); for (const r of this.zoneRings) r.remove(); } catch { /* gone */ }
    this.game.gfx.scene.remove(this.group);
    this.poleGeo?.dispose(); this.lampGeo?.dispose();
    this.lampMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).islaNorthForestChase;
  }
}
