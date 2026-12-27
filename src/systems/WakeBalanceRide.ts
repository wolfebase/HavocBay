/**
 * S1353 - Wake Balance Ride. A tow boat circles open water at (-290, 690);
 * the fun is staying on its wake. The wake curves, the boat's pull tips
 * you sideways, and lean-left / lean-right offers (keyboard A/D too) keep
 * you balanced on the moving wave. Drifting off the line costs balance,
 * wipeouts reset the clock, 30 s on the wake pays PAY.gig and every extra
 * 10 s banks a streak bonus. One rival surfer rides the same wake.
 * One boat mesh, one surfer mesh, one wake line, one blip, 1 Hz checks.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { SEA_Y } from '../entities/Boat';

const CX = -290, CZ = 690, RADIUS = 36, NEAR = 300;
const GOAL_S = 30, STREAK_EVERY = 10, STREAK_PAY = PAY.job;
const CURVE_EVERY = 20, TRAIL = 36;
const START_Z = 606; // at the water's edge, north of the circle

export class WakeBalanceRide implements System {
  static anchor = { x: CX, z: CZ, r: 130 };
  private group = new THREE.Group();
  private boat = new THREE.Group();
  private board!: THREE.Mesh;
  private rival!: THREE.Mesh;
  private wakeLine!: THREE.Line;
  private wakeMat = mats.uniqueBasic({ color: 0x9fe8ff, transparent: true, opacity: 0.75, depthWrite: false });
  private blip: Blip = { x: CX, z: START_Z, color: '#39d8ff', size: 10 };
  private geos: THREE.BufferGeometry[] = [];
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private riding = false;
  private angle = Math.PI / 2;
  private lean = 0;
  private leanV = 0;
  private demand = 0.55;
  private curveT = 0;
  private rideT = 0;
  private paid = false;
  private nextStreak = GOAL_S + STREAK_EVERY;
  private wipes = 0;
  private bumpCd = 0;
  private grace = 0;
  private wakeAcc = 0;
  private secAcc = 0;
  private rivalGap = 0.4;
  private trailX = new Float32Array(TRAIL);
  private trailZ = new Float32Array(TRAIL);
  private trailGeo!: THREE.BufferGeometry;
  private trailPos!: THREE.BufferAttribute;

  constructor(private game: Game) {
    (game as any).wakeBalanceRide = this;
    this.group.name = 'wake-balance-ride';
    this.game.gfx.scene.add(this.group);
    this.build();
    const wp = { x: 0, z: 0 };
    this.wakePoint(this.angle, 0, wp);
    for (let i = 0; i < TRAIL; i++) { this.trailX[i] = wp.x; this.trailZ[i] = wp.z; }
    const arr = this.trailPos.array;
    for (let i = 0; i < TRAIL; i++) { arr[i * 3] = wp.x; arr[i * 3 + 1] = SEA_Y + 0.15; arr[i * 3 + 2] = wp.z; }
    this.trailPos.needsUpdate = true;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#bffcff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'WIPED OUT'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({ key: 'wakebalance', name: 'WAKE BALANCE', glyph: 'W', bg: '#0e6f8a', rows: () => [
        { t: 'Wake Balance Ride', s: this.riding ? `${Math.floor(this.rideT)}s on the wake - ${GOAL_S}s pays ${PAY.gig} dollars` : `09:00-18:00 at ${CX}, ${START_Z}`, c: '#39d8ff' },
        { t: 'Start a ride', s: `30s pays ${PAY.gig} dollars, +${STREAK_PAY} every 10s after`, act: () => this.start() },
      ] });
    }
  }

  private build() {
    const hullGeo = new THREE.BoxGeometry(2.6, 0.8, 6.4); this.geos.push(hullGeo);
    const hull = new THREE.Mesh(hullGeo, mats.std({ color: 0x1f7ad8, roughness: 0.5, metalness: 0.3 }));
    hull.position.y = 0.35; hull.castShadow = false;
    const cabGeo = new THREE.BoxGeometry(2.0, 1.1, 2.2); this.geos.push(cabGeo);
    const cab = new THREE.Mesh(cabGeo, mats.std({ color: 0xf2f0e6, roughness: 0.4 }));
    cab.position.set(0, 1.25, 0.6); cab.castShadow = false;
    const winGeo = new THREE.BoxGeometry(2.05, 0.5, 1.4); this.geos.push(winGeo);
    const win = new THREE.Mesh(winGeo, mats.basic({ color: 0x1a4a66 }));
    win.position.set(0, 1.45, 0.6); win.castShadow = false;
    const ropeGeo = new THREE.CylinderGeometry(0.04, 0.04, 12, 6); this.geos.push(ropeGeo);
    const rope = new THREE.Mesh(ropeGeo, mats.std({ color: 0xdddddd, roughness: 0.9 }));
    rope.rotation.x = Math.PI / 2; rope.position.set(0, 0.55, -8.6); rope.castShadow = false;
    this.boat.add(hull, cab, win, rope);
    this.group.add(this.boat);

    const boardGeo = new THREE.BoxGeometry(0.7, 0.12, 2.6); this.geos.push(boardGeo);
    this.board = new THREE.Mesh(boardGeo, mats.std({ color: 0xffd23f, roughness: 0.35 }));
    this.board.castShadow = false; this.board.visible = false;
    this.group.add(this.board);

    const rivalGeo = new THREE.CapsuleGeometry(0.32, 0.9, 3, 8); this.geos.push(rivalGeo);
    this.rival = new THREE.Mesh(rivalGeo, mats.std({ color: 0xff5a3c, roughness: 0.7 }));
    this.rival.castShadow = false; this.rival.visible = false;
    this.group.add(this.rival);

    this.trailGeo = new THREE.BufferGeometry();
    this.trailPos = new THREE.BufferAttribute(new Float32Array(TRAIL * 3), 3);
    this.trailGeo.setAttribute('position', this.trailPos);
    this.wakeLine = new THREE.Line(this.trailGeo, this.wakeMat);
    this.wakeLine.frustumCulled = false;
    this.group.add(this.wakeLine);
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 18; }

  private wakePoint(angle: number, lateral: number, out: { x: number; z: number }) {
    const bx = CX + Math.cos(angle) * RADIUS, bz = CZ + Math.sin(angle) * RADIUS;
    const tx = -Math.sin(angle), tz = Math.cos(angle); // tangent, direction of travel
    const px = -tz, pz = tx; // perpendicular (lateral) axis
    const behind = 11 + Math.sin(angle * 2) * 0.5;
    out.x = bx - tx * behind + px * lateral;
    out.z = bz - tz * behind + pz * lateral;
  }

  private start() {
    if (this.riding || this.disposed || this.game.dead || this.game.player.vehicle) return;
    if (!this.inHours()) { this.game.hud.toast('WAKE RIDE CLOSED', 'Open 09:00-18:00'); return; }
    // Verified neighbours: Boats / JetSkiRental get first call; scripted boat is the fallback.
    this.game.feature('Boats'); this.game.feature('JetSkiRental');
    this.riding = true;
    this.lean = 0; this.leanV = 0; this.rideT = 0; this.paid = false;
    this.nextStreak = GOAL_S + STREAK_EVERY; this.wipes = 0; this.bumpCd = 0; this.grace = 2;
    this.curveT = 0; this.demand = 0.55;
    this.board.visible = true; this.rival.visible = true;
    const p = { x: 0, z: 0 }; this.wakePoint(this.angle, 0, p);
    this.game.player.position.set(p.x, SEA_Y + 0.5, p.z);
    this.game.bus.emit('mission', { kind: 'start', id: 'wake-balance-ride', text: 'Ride the wake for 30 seconds' });
    this.game.hud.toast('WAKE BALANCE RIDE', `30 seconds pays ${PAY.gig} dollars - lean into the curve`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private end(win: boolean, why: string) {
    if (!this.riding) return;
    this.riding = false;
    this.board.visible = false; this.rival.visible = false;
    this.game.bus.emit('mission', { kind: win ? 'pass' : 'fail', id: 'wake-balance-ride' });
    this.game.hud.toast('RIDE OVER', why);
    this.setHud('');
    this.game.player.position.set(CX, SEA_Y + 1.2, START_Z);
    this.game.player.facing = Math.PI;
  }

  private wipeout() {
    this.wipes++;
    this.rideT = 0; this.paid = false; this.nextStreak = GOAL_S + STREAK_EVERY;
    this.lean = 0; this.leanV = 0; this.grace = 2; this.bumpCd = 2;
    this.game.hud.toast('WIPEOUT', 'Balance reset - ride the wake again for 30 seconds');
    this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.55);
  }

  private leanToward(dir: number) {
    if (!this.riding || this.grace > 0) return;
    this.leanV += dir * 3.4;
    this.lean += dir * 0.22;
  }

  private sound(path: string, volume: number) {
    (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.riding; }

  stop() { if (this.riding) this.end(false, 'Ride stopped'); }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.riding) this.setHud(''); return; }

    // Boat circles all day so the spot is always alive; faster on a ride.
    this.angle += d * (this.riding ? 0.30 : 0.16);
    const bx = CX + Math.cos(this.angle) * RADIUS, bz = CZ + Math.sin(this.angle) * RADIUS;
    this.boat.position.set(bx, SEA_Y + 0.06 * Math.sin(this.game.time * 2.1), bz);
    this.boat.rotation.y = -this.angle + Math.PI / 2;

    // Wake trail: shift the preallocated ring once per 0.1 s.
    this.wakeAcc += d;
    if (this.wakeAcc >= 0.1) {
      this.wakeAcc = 0;
      const wp = { x: bx, z: bz };
      this.wakePoint(this.angle, 0, wp);
      this.trailX.copyWithin(1, 0); this.trailZ.copyWithin(1, 0);
      this.trailX[0] = wp.x; this.trailZ[0] = wp.z;
      const arr = this.trailPos.array;
      for (let i = 0; i < TRAIL; i++) { arr[i * 3] = this.trailX[i]; arr[i * 3 + 1] = SEA_Y + 0.15; arr[i * 3 + 2] = this.trailZ[i]; }
      this.trailPos.needsUpdate = true;
    }
    // Real Boats wake foam when it is streamed in; the line is the fallback.
    if (this.riding) {
      const boats: any = this.game.feature('Boats');
      if (boats?.wake?.spawn) boats.wake.spawn(bx, SEA_Y + 0.1, bz, 2.2, 2.2, 0.8, 0.4, -1.2, 1.4);
    }

    const player = this.game.player;
    if (!this.riding) {
      this.setHud('');
      if (!player.vehicle && !this.game.dead) {
        const dStart = (player.position.x - CX) ** 2 + (player.position.z - (START_Z)) ** 2;
        if (dStart < 64) {
          if (this.inHours()) {
            (this.game as any).interact?.offer({ id: 'wake-balance-start', x: CX, y: 1, z: START_Z, r: 8, priority: 6, label: `Strap in behind the boat - ${GOAL_S}s pays ${PAY.gig} dollars`, act: () => this.start() });
            this.setHud(`WAKE BALANCE - 09:00-18:00, ${GOAL_S} seconds on the wake pays ${PAY.gig} dollars`);
          } else this.setHud('Wake Balance Ride - open 09:00-18:00');
        }
      }
      this.blip.x = CX; this.blip.z = START_Z;
      this.game.frameBlips.push(this.blip);
      return;
    }

    // --- Live ride: balance every frame, payments / checks at 1 Hz. ---
    this.grace = Math.max(0, this.grace - d);
    this.bumpCd = Math.max(0, this.bumpCd - d);
    this.curveT += d;
    if (this.curveT >= CURVE_EVERY) {
      this.curveT = 0;
      this.demand = -this.demand * (0.8 + Math.random() * 0.4);
      this.game.hud.toast('THE WAKE CURVES', this.demand > 0 ? 'Lean right into it' : 'Lean left into it');
    }
    const axis = typeof this.game.input?.axis === 'function' ? this.game.input.axis('KeyA', 'KeyD') : 0;
    const wobble = Math.sin(this.game.time * 1.7) * 0.35;
    this.leanV += (this.demand * 1.5 + wobble - this.lean * 6 - this.leanV * 2.2 + axis * 4.2) * d;
    this.lean = Math.max(-1.35, Math.min(1.35, this.lean + this.leanV * d));

    const wp = { x: 0, z: 0 };
    this.wakePoint(this.angle, this.lean * 3.2, wp);
    this.board.position.set(wp.x, SEA_Y + 0.25 + 0.08 * Math.sin(this.game.time * 5), wp.z);
    this.board.rotation.y = -this.angle + Math.PI / 2 + this.lean * 0.35;
    player.position.set(wp.x, SEA_Y + 0.5, wp.z);
    player.facing = -this.angle + Math.PI / 2;

    // Rival surfer: same wake, closing gap on an 18 s cycle.
    this.rivalGap = 0.35 + 0.28 * Math.sin(this.game.time * 0.35);
    const rp = { x: 0, z: 0 };
    this.wakePoint(this.angle - this.rivalGap, 0, rp);
    this.rival.position.set(rp.x, SEA_Y + 0.9 + 0.08 * Math.sin(this.game.time * 5 + 1), rp.z);
    this.rival.rotation.y = -this.angle + Math.PI / 2;
    if (this.bumpCd <= 0 && this.rivalGap < 0.10 && Math.abs(this.lean * 3.2) < 1.7) {
      this.bumpCd = 4;
      this.rideT = Math.max(0, this.rideT - 10);
      this.leanV += (this.lean >= 0 ? 1 : -1) * 2.2;
      this.game.hud.toast('BUMPER SURFER', '-10 seconds of balance');
      this.sound('/assets/audio/kenney-impact-sounds/splash_001.ogg', 0.45);
    }

    // Offers: only the correcting lean shows (arbiter picks one); hop-off
    // gets a 1 s window every 3 s.
    const hopWindow = Math.floor(this.game.time % 3) < 1;
    if (hopWindow) {
      (this.game as any).interact?.offer({ id: 'wake-balance-hop', x: wp.x, y: 1, z: wp.z, r: 6, priority: 9, label: 'Hop off the wake', act: () => this.end(false, 'Hopped off') });
    } else if (this.lean >= 0) {
      (this.game as any).interact?.offer({ id: 'wake-balance-lean-left', x: wp.x, y: 1, z: wp.z, r: 6, priority: 8, label: 'Lean left - hold the wake', act: () => this.leanToward(-1) });
    } else {
      (this.game as any).interact?.offer({ id: 'wake-balance-lean-right', x: wp.x, y: 1, z: wp.z, r: 6, priority: 8, label: 'Lean right - hold the wake', act: () => this.leanToward(1) });
    }
    this.blip.x = bx; this.blip.z = bz;
    this.game.frameBlips.push(this.blip);

    // 1 Hz: balance verdict, clock, payments.
    this.secAcc += d;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      if (Math.abs(this.lean) >= 1) { this.wipeout(); return; }
      if (Math.abs(this.lean) > 0.85) { this.lean *= 0.55; this.leanV *= 0.5; this.game.hud.toast('OFF THE LINE', 'Lean back to the wake'); }
      this.rideT += 1;
      if (!this.paid && this.rideT >= GOAL_S) {
        this.paid = true;
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'wake balance ride' });
        this.game.bus.emit('mission', { kind: 'pass', id: 'wake-balance-ride' });
        this.game.hud.toast('WAKE GIG BANKED', `+${PAY.gig} dollars - stay on for streak bonuses`);
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
      } else if (this.paid && this.rideT >= this.nextStreak) {
        this.nextStreak += STREAK_EVERY;
        this.game.bus.emit('cash', { amount: STREAK_PAY, reason: 'wake balance streak' });
        this.game.hud.toast('STREAK BONUS', `+${STREAK_PAY} dollars - ${Math.floor(this.rideT)}s on the wake`);
      }
    }
    const bar = Math.abs(this.lean) > 0.85 ? ' - OFF THE LINE!' : '';
    this.setHud(`WAKE ${Math.floor(this.rideT)}s / ${GOAL_S}s  LEAN ${this.lean >= 0 ? '>' : '<'} ${Math.abs(this.lean).toFixed(2)}  ${this.demand > 0 ? 'CURVE RIGHT' : 'CURVE LEFT'}${bar}`);
  }

  debug() {
    return { active: this.riding, visible: this.group.visible, rideT: Math.floor(this.rideT), lean: Number(this.lean.toFixed(3)), paid: this.paid, wipes: this.wipes, open: this.inHours() };
  }

  dispose() {
    this.disposed = true;
    if (this.riding) { this.riding = false; this.board.visible = false; this.rival.visible = false; }
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.trailGeo.dispose();
    this.wakeMat.dispose();
    this.hud?.remove();
    delete (this.game as any).wakeBalanceRide;
  }
}
