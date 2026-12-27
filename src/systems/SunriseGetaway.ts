/**
 * S1452 Sunrise Getaway - the dawn drops the heat.
 * A chase with a clock that helps you: cops hunt hard in the dark, but at
 * first light the heat drops by half. Start a 4-minute getaway from the
 * -53, -308 dawn marker (04:00-06:00), outrun 3 cop cars, evade for 15 s
 * to bank PAY.petty, hide on foot through the blue hour, and let sunrise
 * shed the heat - reaching first light under 2 stars pays PAY.gig.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { Driver } from '../ai/Driver';
import type { Vehicle } from '../entities/Vehicle';
import { City } from '../world/City';
import { PAY } from './Bank';

const CX = -53, CZ = -308;
const RUN_S = 240;
const MAX_COPS = 3;
const EVADE_S = 15;
const EVADE_DIST = 32;
const STOP_DIST = 7;
const STOP_S = 1.5;
const HIDE_S = 6;
const NEAR = 300;

interface Cop {
  car: Vehicle;
  driver: Driver | null;
}

const _fwd = new THREE.Vector3();

export class SunriseGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // neon, barriers, barrels, pallets, 2nd crates, ring: run only
  private ring!: InstHandle;
  private beaconMat = mats.unique({ color: 0xffc766, emissive: 0xff9a3c, emissiveIntensity: 1.4, roughness: 0.4 });
  private beacon!: THREE.Mesh;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb347', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private timeLeft = RUN_S;
  private evadeT = 0;
  private evades = 0;
  private stopT = 0;
  private stopCd = 0;
  private hideT = 0;
  private hideCd = 0;
  private dawnAt = 6;
  private dawned = false;
  private pollAcc = 0;
  private respawnCd = 0;
  private cops: Cop[] = [];
  private disposed = false;

  constructor(private game: Game) {
    (game as any).sunriseGetaway = this;
    this.group.name = 'sunrise-getaway';
    this.game.gfx.scene.add(this.group);
    this.group.add(this.runGroup);
    this.runGroup.visible = false;
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffb347, owner: this.runGroup });
    this.ring.setVisible(false);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.hud.style.display = 'none';
      game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'BUSTED', 'the dawn never came for you'); });
  }

  busy(): boolean { return this.active; }

  private wanted(): { level: number; heat: number; addHeat(h: number): void } | undefined {
    return (this.game as any).wanted as { level: number; heat: number; addHeat(h: number): void } | undefined;
  }

  private addHeat(h: number): void {
    try { this.wanted()?.addHeat(h); } catch { /* wanted not ready: chase still runs */ }
  }

  private heatNow(): number {
    const w = this.wanted();
    if (w) return w.heat;
    return 0;
  }

  private levelNow(): number { return this.wanted()?.level ?? 0; }

  private sound(vol = 0.5): void {
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: vol });
  }

  private buildDressing(): void {
    // Hideout corner on the north sidewalk of the z=-328 road: stock against
    // the wall, barriers guarding the kerb, a lamp, and a LAST CALL neon.
    // Fronts face the road (-z), so rotY = PI for wall props.
    props.add(this.group, 'crates', { x: CX - 9, z: CZ + 7.2, rotY: Math.PI });
    props.add(this.group, 'sign', { x: CX + 4.8, z: CZ + 7.2, rotY: Math.PI, text: 'SUNRISE', color: 0x8a6a3a });
    props.add(this.group, 'lamp', { x: CX, z: CZ + 7 });
    props.add(this.runGroup, 'barrels', { x: CX - 5.2, z: CZ + 7.4, rotY: 0.4, color: 0xc8432a });
    props.add(this.runGroup, 'pallets', { x: CX + 3.2, z: CZ + 7.3, rotY: -0.25, color: 0xffb347 });
    props.add(this.runGroup, 'crates', { x: CX + 7.5, z: CZ + 7.2, rotY: 0.15 });
    props.add(this.runGroup, 'barrier', { x: CX - 2.5, z: CZ + 6.2, rotY: 0.05 });
    props.add(this.runGroup, 'barrier', { x: CX + 11, z: CZ + 6.5, rotY: -0.12 });
    props.add(this.runGroup, 'neon', { x: CX + 4.8, y: 3.4, z: CZ + 8.2, rotY: Math.PI, text: 'LAST CALL', color: 0xff9a3c });
    // Small pulsing dawn glow at lamp-head height, not a giant ball.
    this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), this.beaconMat);
    this.beacon.position.set(CX, 3.8, CZ + 7);
    this.beacon.castShadow = false;
    this.group.add(this.beacon);
  }

  start(): void {
    if (this.active || this.disposed || this.game.dead) return;
    const hour = this.game.gfx.timeOfDay % 24;
    this.active = true;
    this.timeLeft = RUN_S;
    this.evadeT = 0; this.evades = 0;
    this.stopT = 0; this.stopCd = 0;
    this.hideT = 0; this.hideCd = 0;
    this.dawned = false;
    this.runGroup.visible = true; this.ring.setVisible(true);
    this.pollAcc = 0; this.respawnCd = 0;
    this.dawnAt = Math.min(8.2, hour + 2.2);
    this.addHeat(120);
    this.spawnCop();
    this.spawnCop();
    this.spawnCop();
    this.game.bus.emit('mission', { kind: 'start', id: 'sunrise-getaway', text: `Sunrise Getaway - 4 minutes, first light at ${Math.floor(this.dawnAt)}:00` });
    this.game.hud.toast('SUNRISE GETAWAY', 'Survive the dark. First light halves your heat.');
    this.sound(0.6);
    (this.game as any).music?.setMood?.('chase');
  }

  private spawnCop(): void {
    if (this.cops.filter((c) => !this.copGone(c)).length >= MAX_COPS) return;
    const pp = this.game.player.position;
    const ang = Math.random() * Math.PI * 2;
    const dist = 90 + Math.random() * 35;
    const horiz = Math.random() < 0.5;
    const line = City.snapRoad(horiz ? pp.z + Math.sin(ang) * dist : pp.x + Math.cos(ang) * dist);
    const along = THREE.MathUtils.clamp((horiz ? pp.x : pp.z) + Math.cos(ang) * dist, -City.EXTENT + 20, City.EXTENT - 20);
    const pos = horiz
      ? new THREE.Vector3(along, 0.9, line)
      : new THREE.Vector3(line, 0.9, along);
    const yaw = horiz ? Math.PI / 2 : 0;
    if (typeof this.game.spawnVehicle !== 'function') return;
    try {
      const car = this.game.spawnVehicle('police', pos, yaw);
      if (!car) return;   // no box fallback: skip this cop, respawn logic retries
      car.driver = 'ai';
      car.siren = true;
      const driver = new Driver(car);
      driver.lane = 2.2;
      driver.cruise = 25;
      driver.aggression = 0.5;
      this.cops.push({ car, driver });
    } catch { /* spawn failed: skip this cop, respawn logic retries */ }
  }

  private copGone(c: Cop): boolean {
    return c.car.destroyed || !this.game.vehicles.includes(c.car);
  }

  private copPos(c: Cop): { x: number; z: number } | null {
    if (this.copGone(c)) return null;
    return { x: c.car.position.x, z: c.car.position.z };
  }

  private nearestCopDist(): number {
    let best = Infinity;
    for (const c of this.cops) {
      const p = this.copPos(c);
      if (!p) continue;
      const d = Math.hypot(p.x - this.game.player.position.x, p.z - this.game.player.position.z);
      if (d < best) best = d;
    }
    return best;
  }

  private nearestCopPos(): { x: number; z: number } | null {
    let best = Infinity, bx = 0, bz = 0;
    for (const c of this.cops) {
      const p = this.copPos(c);
      if (!p) continue;
      const d = Math.hypot(p.x - this.game.player.position.x, p.z - this.game.player.position.z);
      if (d < best) { best = d; bx = p.x; bz = p.z; }
    }
    return best === Infinity ? null : { x: bx, z: bz };
  }

  private steerDirect(car: Vehicle, tx: number, tz: number): void {
    const f = car.forward(_fwd); f.y = 0;
    const dx = tx - car.position.x, dz = tz - car.position.z;
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    const sp = Math.abs(car.speed);
    let th = 1;
    if (Math.abs(ang) > 1.9 && Math.hypot(dx, dz) < 25) th = -0.7;
    car.input.throttle = th;
    car.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1) * (th < 0 ? -1 : 1);
    car.input.handbrake = Math.abs(ang) > 1.1 && sp > 12 && th > 0;
  }

  private startHide(): void {
    if (!this.active || this.hideT > 0 || this.hideCd > 0 || this.game.player.vehicle) return;
    this.hideT = HIDE_S;
    this.hideCd = 14;
    this.addHeat(-15);
    this.game.hud.toast('HIDDEN', 'Blue hour shade - the tail breaks for 6 s');
    this.sound(0.5);
  }

  private finishDawn(): void {
    const drop = Math.floor(this.heatNow() / 2);
    if (drop > 0) this.addHeat(-drop);
    this.game.hud.toast('FIRST LIGHT', `Heat halved - ${drop} heat gone`);
    this.sound(0.7);
    if (this.levelNow() < 2 && this.evades >= 2) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sunrise getaway first light' });
      this.endRun(true, 'DAWN ESCAPE', `Under 2 stars at first light - ${PAY.gig} dollars`);
    } else {
      this.game.hud.toast('STILL HOT', `Under 2 stars and 2 evades are needed - you have ${this.evades}`);
    }
  }

  private endRun(ok: boolean, big: string, small: string): void {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false; this.ring.setVisible(false);
    this.clearCops();
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'sunrise-getaway' });
    this.game.hud.toast(big, small);
    (this.game as any).music?.setMood?.('drive');
    this.setHud('');
  }

  private clearCops(): void {
    for (const c of this.cops) {
      if (!c.car.destroyed && this.game.player.vehicle !== c.car && this.game.vehicles.includes(c.car)) {
        try { this.game.removeVehicle(c.car); } catch { /* already gone */ }
      }
    }
    this.cops.length = 0;
    this.hideT = 0;
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  fixedUpdate(dt: number): void {
    if (!this.active || this.disposed) return;
    const pp = this.game.player.position;
    for (const c of this.cops) {
      if (this.copGone(c)) continue;
      if (this.hideT > 0) {
        if (c.driver) { c.driver.hold = true; c.driver.goal = null; }
        c.car.input.throttle = 0;
        continue;
      }
      const d = Math.hypot(c.car.position.x - pp.x, c.car.position.z - pp.z);
      if (d < 70) this.steerDirect(c.car, pp.x, pp.z);
      else if (c.driver) {
        c.driver.hold = false;
        c.driver.goal = _fwd.set(pp.x, 0, pp.z);
        c.driver.cruise = 25;
        c.driver.update(dt, this.game.vehicles);
        c.driver.snapIfLost?.();
      }
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    if (camFar && !this.active) { this.setHud(''); this.group.visible = false; return; }
    this.group.visible = true;
    // Beacon pulse - only when the camera is actually near enough to see it.
    if (!camFar) {
      const pulse = 1.2 + Math.sin(this.game.time * 3) * 0.5 + (this.active && !this.dawned ? 0.5 : 0);
      this.beaconMat.emissiveIntensity = pulse;
      this.beacon.visible = true;
    } else {
      this.beacon.visible = false;
    }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const canOffer = !!interact && typeof interact.offer === 'function' && !this.game.dead;

    if (!this.active) {
      const h = this.game.gfx.timeOfDay % 24;
      const nearAnchor = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 180 * 180;
      if (canOffer && h >= 4 && h < 6 && nearAnchor) {
        interact.offer({
          id: 'sunrise-getaway-start', x: p.x, y: 1, z: p.z, r: 6, priority: 5, vehicleOk: true,
          label: `Sunrise Getaway - 4 min, first light pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(camFar ? '' : `SUNRISE GETAWAY - 04:00-06:00, first light halves the heat, gig ${PAY.gig} dollars`);
      return;
    }

    if (this.game.dead) { this.endRun(false, 'BUSTED', 'the dawn never came for you'); return; }

    this.timeLeft -= dt;
    if (this.stopCd > 0) this.stopCd -= dt;
    if (this.hideCd > 0) this.hideCd -= dt;
    if (this.hideT > 0) this.hideT -= dt;

    // 1 Hz dawn check.
    this.pollAcc += dt;
    if (this.pollAcc >= 1) {
      this.pollAcc = 0;
      if (!this.dawned && (this.game.gfx.timeOfDay % 24) >= this.dawnAt) {
        this.dawned = true;
        this.finishDawn();
        if (!this.active) return;
      }
    }

    const nearest = this.nearestCopDist();
    // Evading: no cop close for 15 s banks PAY.petty.
    if (nearest > EVADE_DIST) {
      this.evadeT += dt;
      if (this.evadeT >= EVADE_S) {
        this.evadeT = 0;
        this.evades++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'sunrise getaway evade' });
        this.game.hud.toast('EVADED', `Lost them for 15 s - +${PAY.petty} dollars`);
        this.sound(0.5);
      }
    } else this.evadeT = 0;

    // Cop stop: parked next to a cop loses 10 s and adds 25 heat.
    const speed = this.game.player.vehicle ? Math.abs(this.game.player.vehicle.speed) : 0;
    if (nearest < STOP_DIST && speed < 3 && this.stopCd <= 0) {
      this.stopT += dt;
      if (this.stopT >= STOP_S) {
        this.stopT = 0;
        this.stopCd = 8;
        this.timeLeft -= 10;
        this.addHeat(25);
        this.game.hud.toast('COP STOP', '-10 s and +25 heat - move!');
        this.sound(0.65);
      }
    } else this.stopT = 0;

    // Keep the pursuit at 3 cars.
    this.cops = this.cops.filter((c) => !this.copGone(c));
    this.respawnCd -= dt;
    if (this.cops.length < MAX_COPS && this.respawnCd <= 0) { this.spawnCop(); this.respawnCd = 3; }

    // Hide on foot through the blue hour.
    if (canOffer && !this.game.player.vehicle && this.hideT <= 0 && this.hideCd <= 0) {
      interact.offer({
        id: 'sunrise-getaway-hide', x: p.x, y: 1, z: p.z, r: 5, priority: 6, hold: 1,
        label: 'Hide in the blue hour - break the tail 6 s',
        act: () => this.startHide(),
      });
    }

    // One blip: nearest cop car.
    const np = this.nearestCopPos();
    if (np) { this.blip.x = np.x; this.blip.z = np.z; this.game.frameBlips.push(this.blip); }

    const left = Math.max(0, Math.ceil(this.timeLeft));
    const phase = this.hideT > 0 ? 'HIDING' : this.dawned ? 'FIRST LIGHT' : (this.game.gfx.timeOfDay % 24) >= this.dawnAt - 0.5 ? 'BLUE HOUR' : 'DARK';
    this.setHud(`SUNRISE ${phase} - ${left}s - ${this.levelNow()} stars - evades ${this.evades}/2 (32 m away for 15 s) - first light ${Math.floor(this.dawnAt)}:00${this.dawned ? ' - hold under 2 stars' : ''}`);

    if (this.timeLeft <= 0) {
      if (this.levelNow() < 2 && this.evades >= 2) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'sunrise getaway survived' });
        this.endRun(true, 'DAWN ESCAPE', `Survived to first light under 2 stars - ${PAY.gig} dollars`);
      } else {
        this.endRun(false, 'STILL WANTED', `${this.levelNow()} stars at first light - no gig payout`);
      }
    }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      cops: this.cops.length,
      evades: this.evades,
      dawned: this.dawned,
      dawnAt: this.dawnAt,
      wanted: this.levelNow(),
      hiding: this.hideT > 0,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.clearCops();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.beacon) m.geometry.dispose(); });
    this.beacon.geometry.dispose();
    this.beaconMat.dispose();
    this.ring?.remove();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).sunriseGetaway;
  }
}
