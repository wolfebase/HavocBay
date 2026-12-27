import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 123, CZ = 421, ROAD_Z = 410, NEAR = 300;
const DURATION = 240, NEED_DROPS = 4, MAX_COPS = 3, TRAIL_CAP = 16;
const OPEN_H = 18, CLOSE_H = 23;

interface Drop { x: number; z: number; visited: boolean }
interface Cop { car: Vehicle | null; driver: Driver | null; mesh: THREE.Group | null; goal: THREE.Vector3; targetDrop: number }

/**
 * S1685 Paper Trail Pursuit: the fun is a false trail - drop decoy cash bundles
 * and the cops drive to the bundles while you slip away. Feed the trail instead
 * of outrunning it. 4 clean drops pay PAY.job each; a clean vanish pays PAY.gig.
 */
export class PaperTrailPursuit implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private elapsed = 0;
  private drops: Drop[] = [];
  private cleanDrops = 0;
  private cops: Cop[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#3ce06a', size: 10 };
  private ring: ReturnType<typeof inst.add> | null = null;
  private trail: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private tickAcc = 0;
  private dropCd = 0;
  private spotCd = 0;
  private unseenStreak = 0;
  private lastSpotAgo = 99;
  private cooldown = 0;
  private fwd = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private tmpM = new THREE.Matrix4();
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).paperTrailPursuit = this;
    this.group.name = 'paper-trail-pursuit';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x3ce06a, owner: this.group });
    this.trail = inst.batch('box', TRAIL_CAP, { owner: this.group, base: new THREE.Matrix4().makeScale(0.8, 0.35, 0.8), color: 0x3ce06a });
    this.trail.count = 0;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#9df2b0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'papertrail', name: 'PAPER TRAIL', glyph: 'P', bg: '#1f7a3a',
      rows: () => [{ t: 'Paper Trail', s: this.active ? `Drops ${this.drops.length}/${NEED_DROPS} - ${Math.ceil(this.timeLeft)}s left` : 'Open 18:00-23:00', c: '#3ce06a' },
        { t: this.active ? 'Drop decoy' : 'Start pursuit', s: this.active ? `${PAY.job} dollars clean` : `${NEED_DROPS} drops - clean vanish ${PAY.gig} dollars`, act: () => { if (this.active) this.dropDecoy(); else this.start(); } }],
    });
  }

  busy(): boolean { return this.active; }

  private build() {
    for (let i = 0; i < 6; i++) props.add(this.group, 'barrier', { x: 92 + i * 12, z: 423.5, rotY: 0, color: 0x3ce06a });
    for (const x of [100, 123, 146]) props.add(this.group, 'lamp', { x, z: 424.5 });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: 423, text: 'TRAIL', color: 0x3ce06a });
    props.add(this.group, 'sign', { x: 150, z: 422.5, rotY: 0.15, text: 'PAPER\nTRAIL', color: 0x3ce06a });
    props.add(this.group, 'crates', { x: 94, z: 424, rotY: 0.3 });
    props.add(this.group, 'cart', { x: 136, z: 424.2, rotY: -0.25 });
    props.add(this.group, 'cones', { x: 112, z: 423, rotY: Math.PI / 2 });
    // cash-bundle display on the start ring (procedural, 8 parts, one tone family)
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(0.9, 0.35, 0.9).toNonIndexed();
      g.translate(CX - 1.2 + i * 0.8, 0.2 + (i % 2) * 0.35, CZ + 1.4);
      parts.push(g);
    }
    const mergedGeo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (mergedGeo) {
      const mesh = new THREE.Mesh(mergedGeo, mats.std({ color: 0x2fae4e, roughness: 0.6 }));
      mesh.castShadow = false;
      this.group.add(mesh);
      this.myGeos.push(mergedGeo);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start(): void {
    if (this.active || this.disposed || this.cooldown > 0 || this.game.dead || !this.openNow()) return;
    this.active = true; this.timeLeft = DURATION; this.elapsed = 0;
    this.drops.length = 0; this.cleanDrops = 0; this.dropCd = 0; this.spotCd = 0;
    this.unseenStreak = 0; this.lastSpotAgo = 99; this.tickAcc = 0;
    if (this.trail) this.trail.count = 0;
    for (let i = 0; i < MAX_COPS; i++) this.spawnCop(i);
    this.game.bus.emit('mission', { kind: 'start', id: 'paper-trail-pursuit', text: 'Paper Trail: drop decoys, lose the cops' });
    this.game.hud.toast('PAPER TRAIL', 'Drop decoys - cops follow the cash, not you');
    (this.game as any).music?.setMood?.('chase');
  }

  stop(clean = true): void {
    if (!this.active) return;
    const wasClean = clean && this.cleanDrops >= NEED_DROPS;
    this.active = false;
    this.clearCops();
    if (this.trail) this.trail.count = 0;
    this.drops.length = 0;
    this.setHud('');
    if (wasClean) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'paper trail clean vanish' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'paper-trail-pursuit' });
      this.game.hud.toast('CLEAN VANISH', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'paper-trail-pursuit' });
      this.game.hud.toast('TRAIL BURNED', 'The cops caught your scent');
    }
    this.cooldown = 15;
    (this.game as any).music?.setMood?.('drive');
  }

  private spawnCop(i: number): void {
    const xs = [83, 163, CX];
    const x = xs[i % xs.length], z = ROAD_Z + (i % 2 === 0 ? -2.2 : 2.2);
    const yaw = i % 2 === 0 ? Math.PI / 2 : -Math.PI / 2;
    let car: Vehicle | null = null;
    try {
      if (typeof (this.game as any).spawnVehicle === 'function') car = this.game.spawnVehicle('police', new THREE.Vector3(x, 0.9, z), yaw);
    } catch { car = null; }
    if (car) {
      car.driver = 'ai'; car.siren = true;
      try { const f = car.forward(); car.body.setLinvel({ x: f.x * 12, y: 0, z: f.z * 12 }, true); } catch { /* not ready */ }
      const driver = new Driver(car);
      driver.lane = 2.2; driver.cruise = 23; driver.aggression = 0.35;
      this.cops.push({ car, driver, mesh: null, goal: new THREE.Vector3(x, 0, z), targetDrop: -1 });
      return;
    }
    // Fallback: a local mats-built cop car, driven kinematically.
    const g = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.55, 4.2), mats.std({ color: 0x20304a, roughness: 0.35, metalness: 0.5 }));
    body.position.y = 0.55; g.add(body);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.18, 0.5), mats.basic({ color: 0xff3030 }));
    bar.position.y = 1.15; g.add(bar);
    g.position.set(x, 0.2, z); g.rotation.y = yaw;
    this.group.add(g);
    this.myGeos.push(body.geometry, bar.geometry);
    this.cops.push({ car: null, driver: null, mesh: g, goal: new THREE.Vector3(x, 0, z), targetDrop: -1 });
  }

  private clearCops(): void {
    for (const c of this.cops) {
      if (c.car) {
        if (!c.car.destroyed && this.game.player.vehicle !== c.car && this.game.vehicles.includes(c.car)) this.game.removeVehicle(c.car);
      } else if (c.mesh) this.group.remove(c.mesh);
    }
    this.cops.length = 0;
  }

  private dropDecoy(): void {
    if (!this.active || this.dropCd > 0) return;
    this.dropCd = 4;
    const p = this.game.player.position;
    const nearest = this.nearestCopDist();
    const clean = nearest > 20;
    this.drops.push({ x: p.x, z: p.z, visited: false });
    if (this.drops.length > TRAIL_CAP) this.drops.shift();
    if (this.trail) {
      this.trail.count = this.drops.length;
      for (let i = 0; i < this.drops.length; i++) {
        this.tmpM.makeTranslation(this.drops[i].x, 0.35, this.drops[i].z);
        this.trail.setMatrixAt(i, this.tmpM);
        this.trail.setColorAt(i, this.tmpColor.setHex(clean ? 0x3ce06a : 0xffb020));
      }
    }
    if (clean && this.cleanDrops < NEED_DROPS) {
      this.cleanDrops++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'paper trail decoy' });
      this.game.hud.toast('DECOY DOWN', `+${PAY.job} dollars - cops rerouted`);
    } else if (!clean) {
      this.game.hud.toast('SPOTTED DROP', 'A cop is close - no payout');
    } else {
      this.game.hud.toast('DECOY DOWN', 'Trail extended');
    }
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(p.x, 1, p.z) });
    for (const c of this.cops) c.targetDrop = -1; // 1 Hz tick reassigns to newest unvisited
  }

  private nearestCopDist(): number {
    const p = this.game.player.position;
    let best = Infinity;
    for (const c of this.cops) {
      const pos = c.car ? c.car.position : c.mesh?.position;
      if (!pos) continue;
      best = Math.min(best, Math.hypot(pos.x - p.x, pos.z - p.z));
    }
    return best;
  }

  private tick1Hz(): void {
    if (!this.active) return;
    this.timeLeft -= 1; this.elapsed += 1; this.lastSpotAgo += 1;
    this.spotCd = Math.max(0, this.spotCd - 1);
    // Assign each cop the oldest unvisited drop, falling back to the player.
    const p = this.game.player.position;
    for (const c of this.cops) {
      const pos = c.car ? c.car.position : c.mesh?.position;
      if (!pos) continue;
      let idx = -1;
      for (let i = 0; i < this.drops.length; i++) {
        if (!this.drops[i].visited) { idx = i; break; }
      }
      c.targetDrop = idx;
      if (idx >= 0) {
        const d = this.drops[idx];
        c.goal.set(d.x, 0, d.z);
        if (Math.hypot(pos.x - d.x, pos.z - d.z) < 8) d.visited = true;
      } else c.goal.set(p.x, 0, p.z);
    }
    // A cop spotting the player costs 10 s and adds 15 heat.
    const nearest = this.nearestCopDist();
    if (nearest < 16 && this.spotCd <= 0) {
      this.timeLeft -= 10; this.spotCd = 6; this.lastSpotAgo = 0; this.unseenStreak = 0;
      this.game.wanted?.addHeat?.(15);
      this.game.hud.toast('SPOTTED', '-10 seconds, +15 heat');
    }
    // Clean vanish: four drops and no cop close for three straight checks.
    if (this.drops.length >= NEED_DROPS && nearest > 35 && this.lastSpotAgo > 3) this.unseenStreak++;
    else this.unseenStreak = 0;
    if (this.unseenStreak >= 3) { this.stop(true); return; }
    if (this.timeLeft <= 0) this.stop(this.cleanDrops >= NEED_DROPS);
  }

  private steerDirect(cop: Cop, tx: number, tz: number, dt: number): void {
    if (cop.car && cop.driver) {
      const car = cop.car;
      const f = car.forward(this.fwd); f.y = 0;
      const dx = tx - car.position.x, dz = tz - car.position.z;
      const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
      const sp = Math.abs(car.speed);
      let th = 1;
      if (Math.abs(ang) > 1.9 && Math.hypot(dx, dz) < 25) th = -0.7;
      car.input.throttle = th;
      car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1) * (th < 0 ? -1 : 1);
      car.input.handbrake = Math.abs(ang) > 1.1 && sp > 12 && th > 0;
      void dt;
      return;
    }
    if (cop.mesh) {
      const dx = tx - cop.mesh.position.x, dz = tz - cop.mesh.position.z;
      const len = Math.hypot(dx, dz);
      if (len > 1.5) {
        cop.mesh.position.x += (dx / len) * 12 * dt;
        cop.mesh.position.z += (dz / len) * 12 * dt;
        cop.mesh.rotation.y = Math.atan2(dx, dz);
      }
    }
  }

  fixedUpdate(dt: number): void {
    if (!this.active || this.disposed) return;
    const d = Math.min(dt, 0.05);
    for (const c of this.cops) {
      if (!c.car && !c.mesh) continue;
      const pos = c.car ? c.car.position : c.mesh!.position;
      const dist = Math.hypot(c.goal.x - pos.x, c.goal.z - pos.z);
      if (c.driver && c.car && dist > 28) {
        c.driver.goal = c.goal;
        c.driver.cruise = 23;
        c.driver.update(d, this.game.vehicles);
        c.driver.snapIfLost?.();
      } else this.steerDirect(c, c.goal.x, c.goal.z, d);
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (this.ring) this.ring.setVisible(near && !this.active);
    if (!near) return;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.dropCd = Math.max(0, this.dropCd - dt);
    const p = this.game.player.position;
    const atStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49;
    if (!this.active) {
      if (this.openNow() && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'paper-trail-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: `Start paper trail - ${NEED_DROPS} decoys, clean vanish ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(atStart ? 'Paper Trail - drop decoys, feed the cops a false trail' : '');
      } else {
        this.setHud(atStart ? 'Paper Trail opens 18:00-23:00' : '');
      }
      return;
    }
    // Drop decoys hands-free: the offer follows the player, so a tap (or E) works on foot or in a car.
    if (!this.game.dead) (this.game as any).interact?.offer({
      id: 'paper-trail-drop', x: p.x, y: 1, z: p.z, r: 3, priority: 4, vehicleOk: true,
      label: `Drop decoy ${Math.min(this.drops.length + 1, NEED_DROPS)}/${NEED_DROPS} - ${PAY.job} dollars clean`,
      act: () => this.dropDecoy(),
    });
    if (this.trail) this.trail.visible = true;
    const last = this.drops[this.drops.length - 1];
    if (last) { this.blip.x = last.x; this.blip.z = last.z; }
    else { this.blip.x = CX; this.blip.z = CZ; }
    this.game.frameBlips.push(this.blip);
    this.setHud(`TRAIL ${this.drops.length}/${NEED_DROPS} clean ${this.cleanDrops} - ${Math.max(0, Math.ceil(this.timeLeft))}s left - drop decoys, do not outrun`);
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick1Hz(); }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, drops: this.drops.length, cleanDrops: this.cleanDrops, cops: this.cops.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openNow() };
  }

  dispose(): void {
    this.disposed = true;
    this.stopSilent();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.ring?.remove();
    this.trail?.dispose();
    this.hud?.remove();
    delete (this.game as any).paperTrailPursuit;
  }

  private stopSilent(): void {
    if (this.active) { this.active = false; this.clearCops(); }
    if (this.trail) this.trail.count = 0;
    this.setHud('');
  }
}
