import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { sampleH } from '../world/Heightfield';

const CX = 1150, CZ = -679;
const NEAR = 320;
const RUN_TIME = 240;
const HOLD_S = 1.5;
const SPACING = 11;
const JACK_EVERY = 25;
const JACK_LEN = 5;
const CATCH_DIST = 5;
const CATCH_CD = 4;
const TRAILER_COLORS = [0xd8452e, 0x2e7dd8, 0xe8a21c, 0x3cb54a] as const;

interface Trailer {
  group: THREE.Group;
  x: number; z: number; y: number; yaw: number;
  dropped: boolean;
  droppedAt: number;
}

export class RoadTrainHijack implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private truck: Vehicle | null = null;
  private trailers: Trailer[] = [];
  private driver: CharacterModel | null = null;
  private startRing!: InstHandle;
  private hitchRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private timeLeft = RUN_TIME;
  private idx = 0;
  private droppedCount = 0;
  private lastDropElapsed = 0;
  private jackAcc = 0;
  private jackT = 0;
  private jackIn = JACK_EVERY;
  private catchCd = 0;
  private wpEnd = 1;
  private cargoGeo: THREE.BoxGeometry | null = null;
  private neckGeo: THREE.BoxGeometry | null = null;
  private best = 0;
  private gy = 0;
  private groundAcc = 0;
  private driverAcc = 0;
  private hitchAcc = 0;
  private hitchY = 0;

  constructor(private game: Game) {
    (game as any).roadTrainHijack = this;
    this.group.name = 'road-train-hijack';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-road-train') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.gy = this.ground(CX, CZ);
    this.hitchY = this.gy;
    this.startRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xff3344, owner: this.group, visible: false });
    this.hitchRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 2.4, color: 0xff3344, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('The cab shook you off - hijack blown'); });
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* heightfield fallback */ }
    return sampleH(x, z);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 10 && h < 18;
  }

  private truckKind(): string {
    if ('truck' in VEHICLE_SPECS) return 'truck';
    if ('van' in VEHICLE_SPECS) return 'van';
    return 'sedan';
  }

  private hitchPos(t: Trailer): { x: number; z: number } {
    const fx = Math.sin(t.yaw), fz = Math.cos(t.yaw);
    return { x: t.x + fx * 4.2, z: t.z + fz * 4.2 };
  }

  private buildTrailers(cabX: number, cabZ: number, cabYaw: number) {
    this.clearTrailers();
    this.cargoGeo = new THREE.BoxGeometry(2.5, 2.3, 9);
    this.neckGeo = new THREE.BoxGeometry(1.6, 0.7, 2.2);
    let px = cabX, pz = cabZ, pyaw = cabYaw;
    for (let i = 0; i < 4; i++) {
      const g = new THREE.Group();
      const cargo = new THREE.Mesh(this.cargoGeo, mats.std({ color: TRAILER_COLORS[i], roughness: 0.55, metalness: 0.25 }));
      cargo.position.y = 1.65;
      const neck = new THREE.Mesh(this.neckGeo, mats.std({ color: 0x33383f, roughness: 0.6, metalness: 0.4 }));
      neck.position.set(0, 1.1, 5.2);
      cargo.castShadow = false; neck.castShadow = false;
      g.add(cargo, neck);
      this.group.add(g);
      const fx = Math.sin(pyaw), fz = Math.cos(pyaw);
      const tx = px - fx * SPACING, tz = pz - fz * SPACING;
      const ty = this.ground(tx, tz);
      g.position.set(tx, ty, tz);
      this.trailers.push({ group: g, x: tx, z: tz, y: ty, yaw: pyaw, dropped: false, droppedAt: 0 });
      px = tx; pz = tz;
    }
  }

  private clearTrailers() {
    for (const t of this.trailers) this.group.remove(t.group);
    this.trailers.length = 0;
  }

  private start() {
    if (this.active || !this.open() || this.game.dead) return;
    this.cleanup();
    let truck: Vehicle;
    try {
      truck = this.game.spawnVehicle(this.truckKind(), new THREE.Vector3(CX - 70, this.ground(CX - 70, CZ) + 0.9, CZ), Math.PI / 2, 0x9a2a1a);
    } catch { this.game.hud.toast('ROAD TRAIN', 'No road train on this road right now'); return; }
    truck.driver = 'ai';
    truck.input.handbrake = false;
    truck.input.throttle = 0.5;
    truck.input.steer = 0;
    truck.headlightsOn = true;
    (truck as any)._noSleep = true;
    this.truck = truck;
    this.wpEnd = 1;
    this.buildTrailers(CX - 70, CZ, Math.PI / 2);
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.17));
    m.object.position.set(CX - 82, this.ground(CX - 82, CZ + 3), CZ + 3);
    m.whenReady.then(() => m.play('run', 0)).catch(() => {});
    this.group.add(m.object);
    this.driver = m;
    this.active = true;
    this.idx = 0;
    this.droppedCount = 0;
    this.timeLeft = RUN_TIME;
    this.lastDropElapsed = 0;
    this.jackAcc = 0;
    this.jackT = 0;
    this.jackIn = JACK_EVERY;
    this.catchCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'road-train-hijack', text: 'Unhook 4 trailers from the rolling road train in 4 minutes' });
    this.game.hud.toast('ROAD TRAIN HIJACK', 'Unhook 4 trailers in order - hold at each blipped hitch');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private dropTrailer(t: Trailer) {
    if (!this.active || t.dropped) return;
    const elapsed = RUN_TIME - this.timeLeft;
    const perTrailer = elapsed - this.lastDropElapsed;
    this.lastDropElapsed = elapsed;
    const fast = perTrailer < 40;
    const wasJack = this.jackT > 0;
    t.dropped = true;
    t.droppedAt = elapsed;
    this.droppedCount++;
    this.game.bus.emit('cash', { amount: fast ? PAY.petty * 2 : PAY.petty, reason: `trailer ${this.droppedCount} of 4 unhooked` });
    if (wasJack) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('JACK-KNIFE DROP', 'Trailer folded -10 seconds, but it is off the train');
    } else {
      this.game.hud.toast(`TRAILER ${this.droppedCount}/4 UNHOOKED`, fast ? `Fast drop - double pay +${PAY.petty * 2} dollars` : `+${PAY.petty} dollars - next hitch blipped`);
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.droppedCount >= 4) { this.finish(); return; }
    this.idx = this.trailers.findIndex((x) => !x.dropped);
  }

  private finish() {
    const elapsed = RUN_TIME - this.timeLeft;
    this.active = false;
    this.cleanup();
    this.hitchRing.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'road train hijack complete' });
    this.game.wanted.addHeat(80);
    this.game.bus.emit('mission', { kind: 'pass', id: 'road-train-hijack' });
    this.game.hud.toast('ROAD TRAIN HIJACKED', `All 4 trailers dropped - +${PAY.big} dollars in ${Math.ceil(elapsed)}s`);
    if (this.best < 1) { this.best = 1; try { localStorage.setItem('havocbay-road-train', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
  }

  private fail(why: string) {
    if (!this.active) return;
    this.active = false;
    this.cleanup();
    this.hitchRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'fail', id: 'road-train-hijack' });
    this.game.hud.toast('ROAD TRAIN FAILED', why);
  }

  private cleanup() {
    if (this.driver) { this.group.remove(this.driver.object); this.driver = null; }
    this.clearTrailers();
    if (this.truck) {
      const t = this.truck;
      this.truck = null;
      if (!t.destroyed && this.game.player.vehicle !== t) {
        t.input.throttle = 0; t.input.steer = 0; t.input.handbrake = true; t.driver = null;
        try { this.game.removeVehicle(t); } catch { /* already gone */ }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private jackknifeCheck() {
    if (!this.active || this.jackT > 0) return;
    this.jackIn -= 1;
    if (this.jackIn <= 0) {
      this.jackIn = JACK_EVERY;
      this.jackT = JACK_LEN;
      this.game.hud.toast('JACK-KNIFE WARNING', 'A trailer is folding - drop it now or lose 10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
    }
  }

  private updateConvoy(dt: number) {
    const truck = this.truck;
    if (!truck || truck.destroyed) { this.fail('The cab was lost'); return; }
    const tx = this.wpEnd > 0 ? CX + 85 : CX - 85;
    const dx = tx - truck.position.x;
    const dz = CZ - truck.position.z;
    const wantYaw = Math.atan2(dx, dz);
    let diff = wantYaw - truck.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    const cur = this.trailers[this.idx];
    const slow = cur && !cur.dropped && Math.hypot(this.game.player.position.x - cur.x, this.game.player.position.z - cur.z) < 14;
    truck.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    truck.input.throttle = slow ? 0.12 : 0.5;
    if (Math.abs(dx) < 6 && Math.abs(dz) < 4) this.wpEnd = this.wpEnd > 0 ? -1 : 1;
    // Trailers follow the unit ahead: steer toward the spacing point behind it.
    this.groundAcc += dt;
    const refreshGround = this.groundAcc >= 0.1;
    if (refreshGround) this.groundAcc = 0;
    let px = truck.position.x, pz = truck.position.z, pyaw = truck.yaw;
    const cabSpeed = Math.max(2.5, Math.abs(truck.speed));
    for (const t of this.trailers) {
      if (t.dropped) continue;
      const fx = Math.sin(pyaw), fz = Math.cos(pyaw);
      const gx = px - fx * SPACING, gz = pz - fz * SPACING;
      const ddx = gx - t.x, ddz = gz - t.z;
      const dist = Math.hypot(ddx, ddz);
      if (dist > 0.05) {
        const step = Math.min(dist, cabSpeed * dt * 1.15);
        t.x += (ddx / dist) * step;
        t.z += (ddz / dist) * step;
        const targetYaw = Math.atan2(ddx, ddz);
        let dy = targetYaw - t.yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        t.yaw += Math.max(-2.2 * dt, Math.min(2.2 * dt, dy));
      }
      const jackOff = this.jackT > 0 && t === cur ? 0.55 : 0;
      if (refreshGround) t.y = this.ground(t.x, t.z);
      t.group.position.set(t.x, t.y, t.z);
      t.group.rotation.y = t.yaw + jackOff * Math.sin(this.game.time * 3);
      px = t.x; pz = t.z; pyaw = t.yaw;
    }
  }

  private updateDriver(dt: number) {
    const m = this.driver;
    const truck = this.truck;
    if (!m || !truck || truck.destroyed) return;
    const tx = truck.position.x - Math.sin(truck.yaw) * 6;
    const tz = truck.position.z - Math.cos(truck.yaw) * 6;
    const dx = tx - m.object.position.x;
    const dz = tz - m.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1) {
      const speed = 7.5;
      m.object.position.x += (dx / dist) * speed * dt;
      m.object.position.z += (dz / dist) * speed * dt;
      m.object.rotation.y = Math.atan2(dx, dz);
      m.play('run', 0.1);
    } else {
      m.play('idle', 0.1);
    }
    this.driverAcc += dt;
    if (this.driverAcc >= 0.1) { this.driverAcc = 0; m.object.position.y = this.ground(m.object.position.x, m.object.position.z); }
    m.update(dt);
    if (this.catchCd > 0 || this.game.dead) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - m.object.position.x, p.z - m.object.position.z) < CATCH_DIST) {
      this.catchCd = CATCH_CD;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.wanted.addHeat(50);
      this.game.hud.toast('DRIVER CAUGHT YOU', '-10 seconds and +50 heat - lose the convoy driver');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.45 });
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.active) { this.setHud(''); return; }
    if (!near && this.active) { this.timeLeft -= dt; if (this.timeLeft <= 0) this.fail('Out of time - the road train drove off'); return; }
    const open = this.open();
    if (this.catchCd > 0) this.catchCd -= dt;
    if (!open) {
      if (this.active) this.fail('The road trains stopped - 10:00 to 18:00 only');
      this.startRing.setVisible(false);
      this.hitchRing.setVisible(false);
      this.setHud('ROAD TRAIN HIJACK - 10:00 to 18:00');
      return;
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    if (!this.active) {
      this.startRing.set(CX, this.gy + 0.06, CZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.startRing.setVisible(true);
      this.setHud(this.best > 0 ? 'ROAD TRAIN HIJACK - 10:00 to 18:00 - best: 4 trailers dropped' : 'ROAD TRAIN HIJACK - 10:00 to 18:00 - unhook 4 trailers from a rolling train');
      if (interact && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100) {
        interact.offer({
          id: 'road-train-start', x: CX, y: this.gy + 1, z: CZ, r: 10, priority: 4, vehicleOk: true,
          label: `Start road train hijack - 4 trailers, ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }
    this.timeLeft -= dt;
    if (this.jackT > 0) this.jackT -= dt;
    this.jackAcc += dt;
    if (this.jackAcc >= 1) { this.jackAcc = 0; this.jackknifeCheck(); }
    if (this.timeLeft <= 0) { this.fail('Out of time - the road train drove off'); return; }
    this.updateConvoy(dt);
    if (this.active && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 140 * 140) this.updateDriver(dt);
    const cur = this.trailers[this.idx];
    if (!cur || cur.dropped) { if (this.droppedCount >= 4) this.finish(); return; }
    const hp = this.hitchPos(cur);
    this.blip.x = hp.x;
    this.blip.z = hp.z;
    this.game.frameBlips.push(this.blip);
    this.hitchAcc += dt;
    if (this.hitchAcc >= 0.1) { this.hitchAcc = 0; this.hitchY = this.ground(hp.x, hp.z); }
    this.hitchRing.set(hp.x, this.hitchY + 0.06, hp.z, 2.4 + Math.sin(this.game.time * 4) * 0.3);
    this.hitchRing.setColor(this.jackT > 0 ? 0xff8800 : 0xff3344);
    this.hitchRing.setVisible(true);
    if (interact && !this.game.dead && this.game.player.vehicle) {
      interact.offer({
        id: `road-train-hitch-${this.idx}`, x: hp.x, y: this.hitchY + 1, z: hp.z, r: 5, priority: 7, hold: HOLD_S, vehicleOk: true,
        label: `Unhook trailer ${this.droppedCount + 1}/4 - ${PAY.petty} dollars${this.jackT > 0 ? ' - JACK-KNIFE!' : ''}`,
        act: () => this.dropTrailer(cur),
      });
    }
    this.setHud(`ROAD TRAIN ${this.droppedCount}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left${this.jackT > 0 ? ' - JACK-KNIFE!' : ''} - driver chasing`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      ground: +this.gy.toFixed(2),
      dropped: this.droppedCount,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      open: this.open(),
      jackknife: this.jackT > 0,
      hasTruck: !!this.truck,
      hasDriver: !!this.driver,
    };
  }

  dispose() {
    this.disposed = true;
    this.cleanup();
    this.startRing?.remove();
    this.hitchRing?.remove();
    this.hud?.remove();
    this.cargoGeo?.dispose();
    this.neckGeo?.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.cargoGeo && m.geometry !== this.neckGeo) m.geometry.dispose(); });
    delete (this.game as any).roadTrainHijack;
  }
}
