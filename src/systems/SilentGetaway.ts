import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

// At rest: only the GETAWAY sign and a 2.5 m ring on the west pavement of
// the x=246 street, 24 m from KiteLift's LIFT sign at (257, 41). The zone
// rings and the cop cars appear only while a run is live.
const SX = 236;
const SZ = 53;
const NEAR = 300;
const RUN_S = 240;
const ZONE_R = 12;
const NOISE_LIMIT = 40;
const ZONES: readonly (readonly [number, number])[] = [
  [246, 82], [246, 164], [164, 164], [164, 82], [82, 82],
];
const _m = new THREE.Matrix4();

interface ZoneState { done: boolean; clean: boolean; shownColor: number; shownScale: number; shownVisible: boolean }

export class SilentGetaway implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private zoneIdx = 0;
  private noise = 0;
  private clean = 0;
  private alertT = 0;
  private acc = 0;
  private prevSpeed = 0;
  private lastNoiseToast = -10;
  private zones: ZoneState[] = [];
  private cops: Vehicle[] = [];
  private zoneBatch: InstBatch | null = null;
  private startRing: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#7de8ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).silentGetaway = this;
    this.group.name = 'silent-getaway';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.startRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 2.5, color: 0x7de8ff, owner: this.group });
    this.zoneBatch = inst.batch('ring', ZONES.length, { owner: this.group });
    for (let i = 0; i < ZONES.length; i++) this.zones.push({ done: false, clean: false, shownColor: -1, shownScale: -1, shownVisible: true });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('impact', (e) => this.onImpact(e));
    this.game.bus.on('horn', (e) => this.onHorn(e));
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
  }

  private build() {
    // One lettered sign facing the street, nothing else at rest.
    props.add(this.group, 'sign', { x: SX, z: SZ, rotY: Math.PI / 2, text: 'GETAWAY', color: 0x7de8ff });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 3;
  }

  busy(): boolean { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true;
    this.timeLeft = RUN_S;
    this.zoneIdx = 0;
    this.noise = 0;
    this.clean = 0;
    this.alertT = 0;
    this.acc = 0;
    this.prevSpeed = 0;
    for (const z of this.zones) { z.done = false; z.clean = false; z.shownColor = -1; z.shownScale = -1; }
    this.clearCops();
    this.spawnCops();
    this.game.bus.emit('mission', { kind: 'start', id: 'silent-getaway', text: 'Silent getaway - coast, do not brake late' });
    this.game.hud.toast('SILENT GETAWAY', 'Coast through 5 quiet zones. No brakes, no horns, no crashes.');
    this.setHud('');
  }

  stop(finished = true) {
    if (!this.active) return;
    this.active = false;
    this.clearCops();
    for (const z of this.zones) z.shownVisible = false;
    if (this.zoneBatch) for (const h of this.zoneBatch.handles) h.setVisible(false);
    this.setHud('');
    if (!finished) this.game.bus.emit('mission', { kind: 'abandon', id: 'silent-getaway' });
  }

  private spawnCops() {
    if (typeof this.game.spawnVehicle !== 'function') return;
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const spots: readonly (readonly [number, number, number])[] = [[246, 19, 0], [246, 103, Math.PI], [164, 82, Math.PI / 2]];
    for (const [x, z, yaw] of spots) {
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), yaw, 0x1a2a4a);
        v.driver = 'ai';
        v.input.throttle = 0;
        v.input.steer = 0;
        v.input.handbrake = true;
        this.cops.push(v);
      } catch { /* no cop car this run */ }
    }
  }

  private clearCops() {
    for (const c of this.cops) {
      if (!c.destroyed && this.game.player.vehicle !== c) {
        try { this.game.removeVehicle(c); } catch { /* already gone */ }
      }
    }
    this.cops.length = 0;
  }

  private onImpact(e: { vehicle: Vehicle; force: number }) {
    if (!this.active || this.disposed || e.vehicle !== this.game.player.vehicle) return;
    if (e.force > 30000) {
      this.noise = Math.min(100, this.noise + 25);
      this.alertT = Math.max(this.alertT, 5);
      this.game.hud.toast('CRASH NOISE', 'That woke the street up');
    }
  }

  private onHorn(e: { position: THREE.Vector3 }) {
    if (!this.active || this.disposed) return;
    const p = this.game.player.position;
    const dx = e.position.x - p.x, dz = e.position.z - p.z;
    if (dx * dx + dz * dz < 2500) this.noise = Math.min(100, this.noise + 15);
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ }
  }

  private blowBudget() {
    this.addHeat(25);
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.noise = 45;
    this.alertT = 8;
    this.game.hud.toast('NOISE BUDGET BLOWN', '+25 heat, -10 seconds');
  }

  private steerTo(v: Vehicle, tx: number, tz: number, throttle: number) {
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const off = Math.atan2(dx, dz) - v.yaw;
    v.input.steer = Math.max(-1, Math.min(1, -Math.atan2(Math.sin(off), Math.cos(off)) * 1.6));
    v.input.throttle = throttle;
    v.input.handbrake = false;
  }

  private driveCops() {
    const p = this.game.player.position;
    for (const c of this.cops) {
      if (c.destroyed) continue;
      if (this.alertT > 0) {
        const d = Math.hypot(p.x - c.position.x, p.z - c.position.z);
        this.steerTo(c, p.x, p.z, d > 18 ? 0.7 : 0.3);
      } else {
        c.input.throttle = 0;
        c.input.steer = 0;
        c.input.handbrake = true;
      }
    }
  }

  private noiseTick() {
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) {
      const drop = this.prevSpeed - Math.abs(v.speed);
      if (drop > 3.5 && Math.abs(v.speed) > 1) {
        this.noise = Math.min(100, this.noise + 10 + drop * 2);
        if (this.game.time - this.lastNoiseToast > 3) {
          this.lastNoiseToast = this.game.time;
          this.game.hud.toast('HARD BRAKE', 'Coast in early instead');
        }
      }
      if (v.slip > 0.4) this.noise = Math.min(100, this.noise + 14);
      if (v.speedKmh > 60) this.noise = Math.min(100, this.noise + 6);
      else if (v.speedKmh > 40) this.noise = Math.min(100, this.noise + 2);
      if (v.input.throttle > 0.85 && Math.abs(v.speed) > 5) this.noise = Math.min(100, this.noise + 4);
      this.prevSpeed = Math.abs(v.speed);
    }
    this.noise = Math.max(0, this.noise - 7);
    if (this.noise >= 100) this.blowBudget();
    else if (this.noise >= 55) this.alertT = Math.max(this.alertT, 3);
  }

  private passZone() {
    const z = this.zones[this.zoneIdx];
    if (!z || z.done) return;
    z.done = true;
    z.clean = this.noise <= NOISE_LIMIT;
    if (z.clean) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'silent zone' });
      this.game.hud.toast('QUIET ZONE CLEAR', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
    } else {
      this.addHeat(25);
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.alertT = Math.max(this.alertT, 6);
      this.game.hud.toast('ZONE TOO LOUD', '+25 heat, -10 seconds');
    }
    this.zoneIdx++;
    if (this.zoneIdx >= ZONES.length) this.finish();
  }

  private finish() {
    const perfect = this.clean === ZONES.length;
    if (perfect) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'silent getaway gig' });
      this.game.hud.toast('SILENT GETAWAY', `All five quiet - +${PAY.gig} dollars gig`);
    } else {
      this.game.hud.toast('GETAWAY DONE', `${this.clean} of ${ZONES.length} zones quiet`);
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'silent-getaway' });
    this.stop();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    const nearCam = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = nearCam;
    if (!nearCam && !this.active) return;
    if (this.zoneBatch) {
      for (let i = 0; i < ZONES.length; i++) {
        const z = this.zones[i];
        const vis = this.active && i >= this.zoneIdx;
        const col = !this.active ? 0x2c7f8f : i === this.zoneIdx ? 0x7de8ff : z.done ? (z.clean ? 0x3cdc5a : 0xff5544) : 0x3a9fb5;
        const sc = i === this.zoneIdx ? 11 + Math.sin(this.game.time * 3) * 0.8 : 10;
        if (vis !== z.shownVisible || col !== z.shownColor || Math.abs(sc - z.shownScale) > 0.01) {
          _m.makeTranslation(ZONES[i][0], 0.06, ZONES[i][1]).scale(new THREE.Vector3(sc, sc, sc));
          this.zoneBatch.setMatrixAt(i, _m);
          this.zoneBatch.handles[i].setColor(col);
          this.zoneBatch.handles[i].setVisible(vis);
          z.shownVisible = vis; z.shownColor = col; z.shownScale = sc;
        }
      }
    }
    const p = this.game.player.position;
    const pdx = p.x - SX, pdz = p.z - SZ;
    const playerNear = pdx * pdx + pdz * pdz < 36;
    if (!this.active) {
      if (playerNear && !this.game.dead) {
        const h = this.game.gfx.timeOfDay;
        (this.game as any).interact?.offer({
          id: 'silent-getaway-start', x: SX, y: 1, z: SZ, r: 6, priority: 3,
          label: this.open() ? `Silent getaway - ${RUN_S / 60} minutes, 5 quiet zones` : `Silent getaway opens 22:00 to 03:00 (now ${Math.floor(h)}:00)`,
          act: () => { if (this.open()) this.start(); else this.game.hud.toast('TOO LOUD OUT', 'Quiet zones open 22:00 to 03:00'); },
          vehicleOk: true,
        });
      }
      if (playerNear && this.open()) this.setHud('SILENT GETAWAY - coast, glide, turn early. No late braking.');
      else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    this.alertT = Math.max(0, this.alertT - dt);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.noiseTick(); }
    this.driveCops();
    const cur = ZONES[this.zoneIdx];
    if (cur) {
      const qdx = p.x - cur[0], qdz = p.z - cur[1];
      if (qdx * qdx + qdz * qdz < ZONE_R * ZONE_R) this.passZone();
    }
    if (this.active && this.timeLeft <= 0) {
      this.game.hud.toast('OUT OF TIME', 'The street woke up');
      this.game.bus.emit('mission', { kind: 'fail', id: 'silent-getaway' });
      this.stop();
      return;
    }
    if (this.active) {
      this.game.frameBlips.push(this.blip);
      const cur2 = ZONES[this.zoneIdx];
      if (cur2) { this.blip.x = cur2[0]; this.blip.z = cur2[1]; }
      this.setHud(`SILENT GETAWAY ${this.zoneIdx}/5 - ${Math.ceil(this.timeLeft)}s - NOISE ${Math.round(this.noise)}${this.alertT > 0 ? ' - COPS INVESTIGATING' : ''}`);
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, noise: Math.round(this.noise),
      timeLeft: Math.round(this.timeLeft), zonesDone: this.zoneIdx, clean: this.clean,
      cops: this.cops.length, open: this.open(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing.remove();
    this.zoneBatch?.dispose?.();
    this.hud?.remove();
    delete (this.game as any).silentGetaway;
  }
}
