import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const HOLD_TARGET = 90;
const RING_R = 16;
const MAX_RIVALS = 8;
const OUT_LIMIT = 10;
const CAR_LOOP_R = RING_R + 6;
const HOME: [number, number] = [41, 41];
const IDLE: [number, number] = [11, 41]; // pavement of street x = 0 (11 m off the centre line), not on the road
// Contested blocks mirrored from TurfWars BLOCKS and GangTerritories TURFS
// (both keep their lists private; TurfWars is probed via game.feature first).
const BLOCKS: Array<[number, number]> = [
  [123, -41], [123, 41], [205, -41], [205, 41],
  [-369, -41], [-369, 41], [-287, -41], [-287, 41],
  [41, 287], [123, 287], [123, 369], [205, 369],
  [41, 41], [-123, -123], [123, 123], [369, -123], [41, 369],
];
const GT_KEY: Record<string, string> = {
  '41,41': 'downtown', '-123,-123': 'midtown', '123,123': 'neon',
  '-369,41': 'docks', '369,-123': 'suburbs', '41,369': 'beach',
};

interface Rival { model: CharacterModel; x: number; z: number; speed: number; shoveCd: number; knockT: number; }

export class TurfFlipSprint implements System {
  static anchor = { x: 41, z: 41, r: 260 };
  private group = new THREE.Group();
  private ring: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private bx = HOME[0]; private bz = HOME[1];
  private progress = 0; private elapsed = 0; private outT = 0;
  private shouldered = 0;
  private rivals: Rival[] = [];
  private car: Vehicle | null = null;
  private carAng = 0; private carBlockT = 0; private carBlockCd = 30;
  private spawnAcc = 0;
  private hasTurfWars = false;
  private blip = { x: HOME[0], z: HOME[1], color: '#ffd45a', size: 18 };

  constructor(private game: Game) {
    (game as any).turfFlipSprint = this;
    this.hasTurfWars = !!this.game.feature('TurfWars');
    this.group.name = 'turf-flip-sprint';
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: IDLE[0], y: 0.06, z: IDLE[1], scale: 1.5, color: 0x8a7a3a, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, progress: Math.floor(this.progress),
      rivals: this.rivals.length, shouldered: this.shouldered, block: `${this.bx},${this.bz}`, hasTurfWars: this.hasTurfWars };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private playerOwned(x: number, z: number): boolean {
    const key = GT_KEY[`${x},${z}`];
    if (!key) return false;
    const gt = this.game.feature<{ isPlayerOwned?: (k: string) => boolean }>('GangTerritories');
    return gt?.isPlayerOwned?.(key) === true;
  }

  private start(x: number, z: number) {
    if (this.active) return;
    this.active = true; this.bx = x; this.bz = z;
    this.progress = 0; this.elapsed = 0; this.outT = 0; this.shouldered = 0;
    this.spawnAcc = 0; this.carAng = 0; this.carBlockT = 0; this.carBlockCd = 30;
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-flip-sprint', text: 'Turf flip sprint' });
    this.game.bus.emit('toast', { big: 'FLIP THE BLOCK', small: `Hold the ring for ${HOLD_TARGET}s at (${x}, ${z}) - rivals are coming` });
    this.spawnRival(); this.spawnRival();
    try {
      this.car = this.game.spawnVehicle('muscle', new THREE.Vector3(x + CAR_LOOP_R, 0.9, z), Math.PI / 2, 0xc22a1a);
      this.car.driver = 'ai';
    } catch { this.car = null; }
  }

  private spawnRival() {
    if (this.rivals.length >= MAX_RIVALS) return;
    const a = Math.random() * Math.PI * 2;
    const female = this.rivals.length % 2 === 1;
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('gang', female, () => 0.15 + this.rivals.length * 0.07));
    m.whenReady.then(() => m.play('run', 0)).catch(() => {});
    const x = this.bx + Math.cos(a) * (RING_R + 6), z = this.bz + Math.sin(a) * (RING_R + 6);
    m.object.position.set(x, 0, z);
    this.group.add(m.object);
    this.rivals.push({ model: m, x, z, speed: 3.1 + Math.random() * 1.1, shoveCd: 0.5 + Math.random(), knockT: 0 });
  }

  private clearRivals() {
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
  }

  private clearCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private end(win: boolean) {
    if (!this.active) return;
    this.active = false;
    this.clearRivals(); this.clearCar(); this.setHud('');
    if (win) this.claim();
    else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turf-flip-sprint', text: 'Turf flip sprint' });
      this.game.bus.emit('toast', { big: 'SPRINT LOST', small: 'Pushed out of the ring for too long - the block stays rival turf' });
    }
  }

  private claim() {
    const gt = this.game.feature('GangTerritories') as any;
    if (gt?.territories && typeof gt.flip === 'function') {
      try {
        const terr = gt.territories.find((t: any) => Math.hypot(t.x - this.bx, t.z - this.bz) < 2);
        if (terr) gt.flip(terr);
      } catch { /* payout below still lands */ }
    }
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turf flip sprint' });
    this.game.bus.emit('crime', { kind: 'turfFlip', heat: 60, position: this.game.player.position.clone() });
    this.game.bus.emit('mission', { kind: 'pass', id: 'turf-flip-sprint', text: 'Turf flip sprint' });
    this.game.bus.emit('toast', { big: 'BLOCK FLIPPED!', small: `+${PAY.gig} dollars · ${this.shouldered} rivals shouldered off` });
    this.game.frameBlips.push({ x: this.bx, z: this.bz, color: '#ffd45a', size: 22 });
    this.game.shake = Math.max(this.game.shake, 0.05);
  }

  private shoulder(r: Rival) {
    const p = this.game.player.position;
    const dx = r.x - p.x, dz = r.z - p.z, d = Math.hypot(dx, dz) || 1;
    r.x += dx / d * 13; r.z += dz / d * 13; r.knockT = 2; r.shoveCd = 3;
    r.model.play('hit', 0.1, true);
    this.shouldered++;
    this.game.bus.emit('toast', { big: 'SHOULDERED OFF!', small: `Rival ${this.shouldered} down - keep holding the ring` });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.5, position: new THREE.Vector3(r.x, 1, r.z) });
  }

  private driveCar(dt: number) {
    const c = this.car;
    if (!c || c.destroyed) { this.car = null; return; }
    let tx: number, tz: number, slow = false;
    if (this.carBlockT > 0) {
      this.carBlockT -= dt;
      tx = this.bx + RING_R + 2; tz = this.bz; slow = true; // park on the east entrance
    } else {
      this.carAng += dt * 0.16;
      tx = this.bx + Math.cos(this.carAng) * CAR_LOOP_R;
      tz = this.bz + Math.sin(this.carAng) * CAR_LOOP_R;
      if (this.carBlockCd > 0) this.carBlockCd -= dt;
      else { this.carBlockT = 3; this.carBlockCd = 30; this.game.bus.emit('toast', { big: 'RIVAL CAR BLOCKING!', small: 'The entrance is cut for 3s - hold position' }); }
    }
    const dx = tx - c.position.x, dz = tz - c.position.z;
    const want = Math.atan2(dx, dz);
    const f = c.forward(); f.y = 0;
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    c.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    c.input.throttle = slow ? 0.12 : Math.abs(ang) < 0.6 ? 0.55 : 0.2;
    c.input.handbrake = false;
  }

  private updateRivals(dt: number) {
    const p = this.game.player.position;
    for (let i = this.rivals.length - 1; i >= 0; i--) {
      const r = this.rivals[i];
      if (r.shoveCd > 0) r.shoveCd -= dt;
      let tx: number, tz: number;
      if (r.knockT > 0) {
        r.knockT -= dt;
        tx = r.x + (r.x - p.x); tz = r.z + (r.z - p.z);
      } else {
        const dP = Math.hypot(p.x - r.x, p.z - r.z);
        tx = dP < 26 ? p.x : this.bx + Math.cos(i * 2.4) * 6;
        tz = dP < 26 ? p.z : this.bz + Math.sin(i * 2.4) * 6;
      }
      const dx = tx - r.x, dz = tz - r.z, d = Math.hypot(dx, dz);
      if (d > 0.1) {
        const step = Math.min(r.speed * dt, d);
        r.x += dx / d * step; r.z += dz / d * step;
        r.model.object.position.set(r.x, 0, r.z);
        r.model.object.rotation.y = Math.atan2(dx, dz);
        if (r.knockT <= 0) r.model.play(d > 8 ? 'run' : 'walk');
      }
      if (r.knockT <= 0 && r.shoveCd <= 0 && Math.hypot(p.x - r.x, p.z - r.z) < 2.2 && !this.game.player.vehicle) {
        r.shoveCd = 2.5; r.model.play('punch', 0.1, true);
        this.progress = Math.max(0, this.progress - 5);
        const away = Math.atan2(p.x - r.x, p.z - r.z);
        p.x += Math.sin(away) * 1.4; p.z += Math.cos(away) * 1.4;
        this.game.shake = Math.max(this.game.shake, 0.04);
        this.game.bus.emit('toast', { big: 'SHOVED!', small: '-5s flip time - hold a rival for 1s to shoulder them off' });
        (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/thud_001.ogg', { volume: 0.45, position: new THREE.Vector3(p.x, 1, p.z) });
      }
    }
    for (const r of this.rivals) r.model.update(dt);
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const g = this.game, p = g.player.position;
    const cam = g.gfx.camera.position;
    if (!this.active && Math.hypot(cam.x - 41, cam.z - 41) > 320) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (g.dead) { if (this.active) this.end(false); this.setHud(''); return; }

    if (!this.active) {
      this.ring.set(IDLE[0], 0.06, IDLE[1], 1.5, 0); // idle: only a 3 m ring on the pavement; the RING_R ring appears in start()/update() for a run
      this.ring.setColor(0x8a7a3a);
      if (!g.player.vehicle && !g.dead) {
        for (const [x, z] of BLOCKS) {
          if (this.playerOwned(x, z)) continue;
          if (Math.hypot(p.x - x, p.z - z) < 7) {
            (g as any).interact?.offer({ id: `turf-flip-${x}-${z}`, x, y: 1, z, r: 7, priority: 4,
              label: `Turf Flip Sprint - ${HOLD_TARGET}s hold · ${PAY.gig} dollars`,
              act: () => this.start(x, z) });
          }
        }
      }
      return;
    }

    this.blip.x = this.bx; this.blip.z = this.bz;
    this.game.frameBlips.push(this.blip);
    const inside = Math.hypot(p.x - this.bx, p.z - this.bz) <= RING_R && !g.player.vehicle;
    if (inside) {
      this.progress = Math.min(HOLD_TARGET, this.progress + dt);
      this.outT = 0;
      this.ring.setColor(0xffd45a);
    } else {
      this.outT += dt;
      this.ring.setColor(this.outT > 6 ? 0xff4444 : 0xff9d3d);
    }
    this.ring.set(this.bx, 0.06, this.bz, RING_R + (inside ? Math.sin(g.time * 5) * 0.7 : 0));
    this.elapsed += dt;

    // 1 Hz rival spawn check: one more rival every ~12 s, capped at 8.
    this.spawnAcc += dt;
    if (this.spawnAcc >= 1) {
      this.spawnAcc = 0;
      const want = Math.min(MAX_RIVALS, 2 + Math.floor(this.elapsed / 12));
      if (this.rivals.length < want) this.spawnRival();
    }

    this.updateRivals(dt);
    this.driveCar(dt);

    // Shoulder offer: hold 1 s on the nearest rival within reach.
    if (!g.player.vehicle) {
      let best: Rival | null = null, bestD = 4.5;
      for (const r of this.rivals) {
        const d = Math.hypot(p.x - r.x, p.z - r.z);
        if (d < bestD && r.knockT <= 0) { best = r; bestD = d; }
      }
      if (best) {
        const target = best;
        (g as any).interact?.offer({ id: `turf-flip-shoulder-${this.rivals.indexOf(target)}`, x: target.x, y: 1, z: target.z, r: 4.5, priority: 5,
          label: 'Shoulder rival off (hold 1s)', hold: 1, act: () => { if (this.active) this.shoulder(target); } });
      }
    }

    this.setHud(`TURF FLIP ${Math.floor(this.progress)}/${HOLD_TARGET}s · ${Math.ceil(this.outT > 0 ? OUT_LIMIT - this.outT : OUT_LIMIT)}s out-limit · rivals ${this.rivals.length} · shouldered ${this.shouldered}`);
    if (this.progress >= HOLD_TARGET) this.end(true);
    else if (this.outT >= OUT_LIMIT) this.end(false);
  }

  dispose() {
    this.disposed = true;
    if (this.active) {
      this.game.bus.emit('mission', { kind: 'abandon', id: 'turf-flip-sprint', text: 'Turf flip sprint' });
      this.active = false;
    }
    this.clearRivals(); this.clearCar();
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).turfFlipSprint;
  }
}
