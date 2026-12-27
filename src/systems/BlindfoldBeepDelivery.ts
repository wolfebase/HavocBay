import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 164, CZ = -287;          // road centre x=164 (multiple of 82); stall on east sidewalk
const STALL_X = 176, STALL_Z = -287; // pavement east of the road centre (x = 164)
const RUN_S = 240, OPEN_H = 12, CLOSE_H = 20, NEAR = 300;
const BEEP_URL = '/assets/audio/kenney-interface-sounds/click_001.ogg';
const OK_URL = '/assets/audio/kenney-interface-sounds/select_001.ogg';
const BAD_URL = '/assets/audio/kenney-interface-sounds/error_001.ogg';
// All on sidewalks/plazas 11 m off a road (multiples of 82), within anchor r=140.
const DROPS = [
  { x: 175, z: -205 }, // east of the x=164 road
  { x: 235, z: -287 }, // north of the z=-287 road
  { x: 153, z: -369 }, // west of the x=164 road
  { x: 93, z: -328 },  // east of the x=82 road
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class BlindfoldBeepDelivery implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private van: any = null;
  private fallback: THREE.Mesh | null = null;
  private stallRing!: InstHandle;
  private parcels!: InstBatch;
  private order: number[] = [];
  private idx = 0;
  private left = 0;
  private beepT = 0;
  private lastLeftness = 0; // -1 = drop hard right, +1 = drop hard left
  private lastAhead = 0; // -1 = drop behind, +1 = drop straight ahead
  private lastRate = 1;
  private lastDist = 0;
  private lastStraight = false;
  private checkT = 0;
  private crashCool = 0;
  private lastHud = '';
  private hud: HTMLDivElement | null = null;
  private geo: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).blindfoldBeepDelivery = this;
    this.group.name = 'blindfold-beep-delivery';
    game.gfx.scene.add(this.group);
    // At rest: one BEEP sign only (the 2.5 m ring below). Parcels appear only while a run is live.
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: STALL_Z, rotY: -Math.PI / 2, text: 'BEEP', color: 0xffd23f });
    this.stallRing = inst.add('ring', { x: STALL_X, y: 0.05, z: STALL_Z, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.parcels = inst.batch('box', DROPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.7, 0.55, 0.7) });
    this.parcels.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { /* HUD not ready */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    this.game.bus.on('impact', (e: any) => this.onImpact(e));
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'beep-delivery', name: 'BEEP DELIVERY', glyph: 'B', bg: '#c9a227',
        rows: () => [
          { t: 'Blindfold Beep Delivery', s: this.busy() ? `Parcel ${this.idx + 1}/4 - ${Math.ceil(this.left)}s left, no blips` : `Open ${OPEN_H}:00-${CLOSE_H}:00, by ear only`, c: '#ffd23f' },
          { t: 'Start a beep run', s: `${PAY.gig} dollars for 4 parcels`, act: () => this.start() },
        ],
      });
    }
  }

  busy(): boolean { return this.left > 0; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private playerPos(): THREE.Vector3 {
    const v = this.game.player?.vehicle;
    return v ? v.position : this.game.player.position;
  }

  private start() {
    if (this.busy() || !this.open()) return;
    this.order = [0, 1, 2, 3];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    this.idx = 0; this.left = RUN_S; this.beepT = 0; this.checkT = 0; this.crashCool = 0;
    this.lastLeftness = 0; this.lastAhead = 0; this.lastRate = 1; this.lastDist = 0; this.lastStraight = false;
    (this.game as any).blindfoldSuppression = true; // no blips for the whole run: this system never pushes any
    this.spawnVan();
    this.parcels.visible = true;
    this.refreshParcels();
    this.game.bus.emit('mission', { kind: 'start', id: 'blindfold-beep-delivery', text: 'Deliver 4 parcels by ear - no blips' });
    this.game.hud.toast('BEEP DELIVERY', 'No blips. High pitch = left, low pitch = right, double chirp = straight ahead. Faster = closer.');
  }

  private spawnVan() {
    const g = this.game as any;
    if (typeof g.spawnVehicle === 'function' && this.game.player) {
      try {
        this.van = g.spawnVehicle('delivery', new THREE.Vector3(CX, 0.9, CZ + 12), Math.PI, 0xffd23f);
        this.van.input.handbrake = true;
      } catch { this.van = null; }
    }
    if (!this.van) {
      const geo = new THREE.BoxGeometry(2.2, 1.6, 4.6);
      this.geo.push(geo);
      this.fallback = new THREE.Mesh(geo, mats.std({ color: 0xffd23f, roughness: 0.5, metalness: 0.3 }));
      this.fallback.position.set(CX, 1.1, CZ + 12);
      this.fallback.castShadow = false;
      this.group.add(this.fallback);
    }
  }

  private refreshParcels() {
    const done = new Set(this.order.slice(0, this.idx));
    for (let i = 0; i < DROPS.length; i++) {
      const d = DROPS[i];
      _m.makeTranslation(d.x, 0.3, d.z);
      this.parcels.setMatrixAt(i, _m);
      this.parcels.setColorAt(i, _c.setHex(done.has(i) ? 0x3cdc5a : i === this.order[this.idx] ? 0xffd23f : 0x9aa3ad));
    }
    this.parcels.instanceMatrix.needsUpdate = true;
  }

  private deliver() {
    const d = DROPS[this.order[this.idx]];
    const p = this.playerPos();
    const dist = Math.hypot(p.x - d.x, p.z - d.z);
    if (dist <= 5) {
      this.idx++;
      (this.game as any).audio?.play(OK_URL, { volume: 0.55 });
      if (this.idx >= DROPS.length) { this.finish(); return; }
      this.refreshParcels();
      this.game.hud.toast(`PARCEL ${this.idx}/4 DELIVERED`, 'Next drop: follow the beeper.');
    } else {
      this.left = Math.max(1, this.left - 10);
      (this.game as any).audio?.play(BAD_URL, { volume: 0.5 });
      this.game.hud.toast('MISSED THE DROP', `Over 5 m away - 10 s lost (${Math.round(dist)} m)`);
    }
  }

  private onImpact(e: any) {
    if (this.disposed || !this.busy() || this.crashCool > 0) return;
    const v = this.game.player?.vehicle;
    if (!v || e.vehicle !== v) return;
    const speed = Math.abs(e.force ?? 0) / Math.max(1, v.spec?.mass ?? 1500);
    if (speed > 10) {
      this.crashCool = 1;
      this.left = Math.max(1, this.left - 10);
      (this.game as any).audio?.play(BAD_URL, { volume: 0.5 });
      this.game.hud.toast('HARD CRASH', 'Over 10 m/s - 10 s lost');
    }
  }

  private beep(d: number) {
    const target = DROPS[this.order[this.idx]];
    const p = this.playerPos();
    const dx = target.x - p.x, dz = target.z - p.z;
    const dist = Math.hypot(dx, dz);
    // Faster the closer: 0.15 s near, up to 1.1 s far. 5 Hz check caps rate naturally.
    const interval = Math.min(1.1, Math.max(0.15, 0.15 + dist * 0.012));
    this.beepT -= d;
    if (this.beepT > 0) return;
    const veh = this.game.player?.vehicle;
    const facing = veh ? veh.yaw : this.game.player.facing;
    const fx = Math.sin(facing), fz = Math.cos(facing);
    // Forward is (sin, cos); local +x (left hand, facing +z) is (cos, -sin).
    // So lateral = dot(toDrop, left) in -1..1, ahead = dot(toDrop, forward) in -1..1.
    const lateral = dist > 0.1 ? (dx * fz - dz * fx) / dist : 0;
    const ahead = dist > 0.1 ? (dx * fx + dz * fz) / dist : 1;
    // Pitch is the steering cue: hard right 0.60x, dead centre 1.15x, hard left 1.70x.
    // A wide gap keeps left/right separable by ear even over traffic noise.
    const rate = 0.6 + ((lateral + 1) * 0.5) * 1.1;
    const straight = ahead > 0.86 && Math.abs(lateral) < 0.28; // within ~16 degrees of straight ahead
    const vol = Math.max(0.15, Math.min(0.6, 0.6 - dist * 0.003));
    this.lastLeftness = lateral; this.lastAhead = ahead; this.lastRate = rate;
    this.lastDist = dist; this.lastStraight = straight;
    const audio = (this.game as any).audio;
    if (straight) {
      // Double chirp = straight ahead. Hold the next beep longer so the pair
      // is never merged into the next single chirp at close range.
      this.beepT = Math.max(interval, 0.36);
      audio?.play(BEEP_URL, { volume: vol, rate });
      audio?.play(BEEP_URL, { volume: vol, rate, delay: 0.12 });
    } else {
      // Behind reads as a lone centre-pitch chirp (no double), so ahead is
      // still distinct from behind while left/right stay on pitch.
      this.beepT = interval;
      audio?.play(BEEP_URL, { volume: vol, rate });
    }
  }

  private finish() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'blindfold beep delivery' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'blindfold-beep-delivery' });
    this.game.hud.toast('ALL 4 DELIVERED BY EAR', `+${PAY.gig} dollars`);
    this.stop(true);
  }

  private stop(_done: boolean) {
    if (!this.busy() && !this.van && !this.fallback) return;
    this.left = 0; this.idx = 0;
    (this.game as any).blindfoldSuppression = false;
    this.parcels.visible = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    this.setHud('');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.crashCool = Math.max(0, this.crashCool - dt);
    const inter = (this.game as any).interact;
    if (this.busy()) {
      this.left -= dt;
      if (this.left <= 0) {
        this.game.bus.emit('mission', { kind: 'fail', id: 'blindfold-beep-delivery' });
        this.game.hud.toast('TIME UP', `${this.idx}/4 delivered - the parcels spoiled`);
        this.stop(false);
        return;
      }
      const d = DROPS[this.order[this.idx]];
      inter?.offer({
        id: 'blindfold-beep-drop', x: d.x, y: 1, z: d.z, r: 5, priority: 8, vehicleOk: true, hold: 1,
        label: `Drop parcel ${this.idx + 1}/4 - by ear, ${Math.ceil(this.left)}s left`,
        act: () => this.deliver(),
      });
      this.checkT += dt;
      if (this.checkT >= 0.2) { this.checkT = 0; this.beep(0.2); }
      this.setHud(`BEEP ${this.idx + 1}/4 - ${Math.ceil(this.left)}s - ${this.game.player?.vehicle ? 'steer by ear: high = left, low = right, double = ahead' : 'take the yellow van'}`);
      return;
    }
    const p = this.game.player?.position;
    if (p && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 81) {
      if (this.open()) {
        inter?.offer({
          id: 'blindfold-beep-start', x: STALL_X, y: 1, z: STALL_Z, r: 9, priority: 4, vehicleOk: true,
          label: `Start blindfold delivery - ${PAY.gig} dollars, no blips`,
          act: () => this.start(),
        });
        this.setHud(`BEEP DELIVERY - ${PAY.gig} dollars, 4 parcels by ear`);
      } else {
        inter?.offer({
          id: 'blindfold-beep-closed', x: STALL_X, y: 1, z: STALL_Z, r: 9, priority: 3, vehicleOk: true,
          label: `BEEP DELIVERY opens ${OPEN_H}:00 - closes ${CLOSE_H}:00`,
          act: () => this.game.hud.toast('BEEP DELIVERY', `Open ${OPEN_H}:00-${CLOSE_H}:00`),
        });
        this.setHud('');
      }
    } else this.setHud('');
  }

  debug() {
    return {
      active: this.busy(),
      visible: this.group.visible,
      delivered: this.idx,
      left: Math.ceil(this.left),
      drops: DROPS.length,
      blips: 0,
      van: !!this.van,
      open: this.open(),
      lastLeftness: Math.round(this.lastLeftness * 100) / 100,
      lastAhead: Math.round(this.lastAhead * 100) / 100,
      lastRate: Math.round(this.lastRate * 100) / 100,
      lastDist: Math.round(this.lastDist),
      straightAhead: this.lastStraight,
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.stallRing?.remove();
    try { this.parcels?.dispose(); } catch { /* already disposed */ }
    for (const g of this.geo) g.dispose();
    this.geo.length = 0;
    this.hud?.remove();
    delete (this.game as any).blindfoldBeepDelivery;
    delete (this.game as any).blindfoldSuppression;
  }
}
