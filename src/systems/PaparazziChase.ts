/**
 * S1146 - Paparazzi Chase: tail the star, snap the shots.
 * 16:00-23:00 at (164,-123), in your own car: follow the blipped star
 * limousine (an suv-luxury - no limousine kind exists in VEHICLE_SPECS)
 * staying 12-25 m behind it for 60 s total, then hold to work 1 s at
 * each of 4 blipped photo spots. Getting within 8 m waves you off
 * (-10 s, +25 heat); losing it for 10 s costs 10 s. Finishing pays PAY.big.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 164, CZ = -123;
const OPEN = 16, CLOSE = 23;
const CHASE_S = 240, TAIL_GOAL = 60, TAIL_BAND_MIN = 12, TAIL_BAND_MAX = 25;
const TOO_CLOSE = 8, LOST_DIST = 40, LOST_S = 10, PENALTY_S = 10;
const LIMO_COLOR = 0x11131a;
const ROUTE: readonly (readonly [number, number])[] = [
  [164, -82], [164, -164], [82, -164], [82, -82],
];
const SPOTS: readonly (readonly [number, number])[] = [
  [170, -82], [158, -164], [82, -158], [88, -88],
];

export class PaparazziChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private startRing: InstHandle;
  private spotRing: InstHandle;
  private spotBeam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'tail' | 'spots' = 'tail';
  private deadline = 0;
  private tailAccum = 0;
  private tailPaid = 0;
  private spotIdx = 0;
  private limo: Vehicle | null = null;
  private driver: Driver | null = null;
  private routeIdx = 0;
  private lostT = 0;
  private waveCd = 0;
  private acc = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ff3df0', size: 12 };

  constructor(private game: Game) {
    (game as any).paparazziChase = this;
    this.group.name = 'paparazzi-chase';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xff3df0, owner: this.group });
    this.spotRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 5, color: 0xffd23f, owner: this.group, visible: false });
    this.spotBeam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 22, sz: 1.2, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff8ae0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'You went down'); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      phase: this.active ? this.phase : 'idle',
      tail: this.tailAccum,
      spot: this.active && this.phase === 'spots' ? this.spotIdx + 1 : 0,
      limo: !!this.limo && !this.limo.destroyed,
      left: this.active ? Math.max(0, Math.ceil(this.deadline - this.game.time)) : 0,
    };
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private limoKind(): string {
    for (const k of ['limousine', 'limo', 'suv-luxury', 'sedan-sports', 'sedan', 'suv', 'van']) {
      if (k in VEHICLE_SPECS) return k;
    }
    return 'sedan';
  }

  private pay(amount: number, reason: string) {
    this.game.bus.emit('cash', { amount, reason });
  }

  private addHeat(h: number) {
    try { this.game.wanted?.addHeat(h); } catch { /* wanted optional */ }
  }

  private start() {
    if (this.active || this.game.dead || !this.game.player.vehicle) return;
    if (!this.inHours()) return;
    let v: Vehicle | null = null;
    try { v = this.game.spawnVehicle(this.limoKind(), new THREE.Vector3(CX + 2.2, 0.9, CZ + 8), 0, LIMO_COLOR); } catch { v = null; }
    if (!v) { this.game.hud.toast('NO LIMO', 'The star limousine would not roll'); return; }
    this.limo = v;
    this.driver = null;
    try {
      this.driver = this.game.traffic.adopt(v, 0);
      this.driver.civilian = false;
      this.driver.cruise = 13;
      this.driver.obeySignals = true;
      this.driver.hold = false;
      this.routeIdx = 0;
      this.driver.goal = new THREE.Vector3(ROUTE[0][0], 0, ROUTE[0][1]);
    } catch { this.driver = null; }
    this.active = true;
    this.phase = 'tail';
    this.deadline = this.game.time + CHASE_S;
    this.tailAccum = 0; this.tailPaid = 0; this.spotIdx = 0;
    this.lostT = 0; this.waveCd = 0; this.acc = 0;
    this.spotRing.setVisible(false);
    this.spotBeam.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'paparazzi-chase', text: 'Tail the star limousine' });
    this.game.hud.toast('PAPARAZZI!', 'Tail the blipped limousine 12-25 m behind it');
  }

  private advanceRoute() {
    if (!this.driver || !this.limo || this.limo.destroyed) return;
    const [gx, gz] = ROUTE[this.routeIdx];
    const p = this.limo.position;
    if (Math.hypot(p.x - gx, p.z - gz) < 14) {
      this.routeIdx = (this.routeIdx + 1) % ROUTE.length;
      this.driver.goal = new THREE.Vector3(ROUTE[this.routeIdx][0], 0, ROUTE[this.routeIdx][1]);
    }
  }

  private snap() {
    const spot = SPOTS[this.spotIdx];
    const wanted = (this.game.wanted?.level ?? 0) > 0;
    const amount = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.pay(amount, `paparazzi shot ${this.spotIdx + 1}`);
    this.spotIdx++;
    this.spotRing.setColor(0x3cdc5a);
    this.spotBeam.setColor(0x3cdc5a);
    this.game.hud.toast('SHOT SNAPPED', `+${amount} dollars${wanted ? ' (wanted +25%)' : ''} · ${this.spotIdx} of 4`);
    if (this.spotIdx >= SPOTS.length) this.finish(true, '');
  }

  private finish(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.setHud('');
    if (ok) {
      this.pay(PAY.big, 'paparazzi chase complete');
      this.game.hud.toast('STAR EXPOSED!', `All 4 shots banked · +${PAY.big} dollars`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'paparazzi-chase' });
    } else {
      this.game.hud.toast('CHASE OVER', why || 'Out of time');
      this.game.bus.emit('mission', { kind: 'fail', id: 'paparazzi-chase' });
    }
    this.cleanupLimo();
    this.spotRing.setVisible(false);
    this.spotBeam.setVisible(false);
  }

  private cleanupLimo() {
    const v = this.limo;
    this.limo = null; this.driver = null;
    if (v && !v.destroyed && this.game.player.vehicle !== v) {
      try { this.game.traffic.release(v); } catch { /* already released */ }
      try { if (this.game.vehicles.includes(v)) this.game.removeVehicle(v); } catch { /* gone */ }
    }
  }

  private tick() {
    // 1 Hz distance / penalty logic only.
    if (!this.limo || this.limo.destroyed) { this.finish(false, 'The limousine vanished'); return; }
    if (this.waveCd > 0) this.waveCd -= 1;
    this.advanceRoute();
    const p = this.game.player.position;
    const lp = this.limo.position;
    const dist = Math.hypot(p.x - lp.x, p.z - lp.z);
    if (this.phase === 'tail') {
      if (dist < TOO_CLOSE && this.waveCd <= 0) {
        this.deadline -= PENALTY_S;
        this.waveCd = 5;
        this.addHeat(25);
        this.game.hud.toast('WAVED OFF!', 'Too close - security -10 s, +heat');
      } else if (this.game.player.vehicle && dist >= TAIL_BAND_MIN && dist <= TAIL_BAND_MAX) {
        this.tailAccum += 1;
        this.lostT = 0;
        if (this.tailAccum >= 15 && this.tailAccum > this.tailPaid) {
          this.tailPaid = this.tailAccum - (this.tailAccum % 15);
          this.pay(PAY.petty, 'paparazzi tail kept');
          this.game.hud.toast('CLEAN TAIL', `+${PAY.petty} dollars · ${this.tailAccum}s of 60s`);
        }
      } else {
        this.lostT += 1;
        if (this.lostT >= LOST_S) {
          this.lostT = 0;
          this.deadline -= PENALTY_S;
          this.game.hud.toast('LOST THE STAR', 'No sign of the limousine for 10 s -10 s');
        }
      }
      if (this.tailAccum >= TAIL_GOAL) {
        this.phase = 'spots';
        const s = SPOTS[0];
        this.spotRing.set(s[0], 0.06, s[1], 5);
        this.spotBeam.setTRS(s[0], 0, s[1], 1.2, 22, 1.2);
        this.spotRing.setVisible(true);
        this.spotBeam.setVisible(true);
        this.spotRing.setColor(0xffd23f);
        this.spotBeam.setColor(0xffd23f);
        this.game.hud.toast('SHOOTING TIME', 'Hold to snap at each blipped photo spot');
        this.game.bus.emit('mission', { kind: 'checkpoint', id: 'paparazzi-chase', text: 'Photo spots' });
      }
    }
    if (this.game.time >= this.deadline) this.finish(false, 'The star reached the venue');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const nearCam = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300;
    const hours = this.inHours();
    this.group.visible = hours && (nearCam || this.active);
    if (!hours && !this.active) { this.setHud(''); return; }
    if (!nearCam && !this.active) { this.setHud(''); return; }
    if (!this.active) {
      this.spotRing.setVisible(false);
      this.spotBeam.setVisible(false);
      const p = this.game.player.position;
      const inCar = !!this.game.player.vehicle && !this.game.dead;
      const near = inCar && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 30 * 30;
      this.startRing.set(CX, 0.06, CZ, 4 + Math.sin(this.game.time * 3) * 0.5);
      this.startRing.setColor(0xff3df0);
      if (near) {
        (this.game as any).interact?.offer({
          id: 'paparazzi-chase-start', x: CX, y: 1, z: CZ, r: 30, priority: 6,
          vehicleOk: true, hold: 1,
          label: `Tail the star - 4 minutes, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud('HOLD to tail the star limousine');
      } else {
        this.setHud(hours ? 'Paparazzi chase: drive to the pink ring at 164, -123' : 'Paparazzi chase runs 16:00-23:00');
      }
      return;
    }
    // Active chase.
    if (!this.game.player.vehicle && this.phase === 'tail') {
      this.setHud(`OUT OF THE CAR - get back in · ${Math.max(0, Math.ceil(this.deadline - this.game.time))}s left`);
    }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick(); if (!this.active) return; }
    if (this.phase === 'tail') {
      if (this.limo && !this.limo.destroyed) {
        this.blip.x = this.limo.position.x;
        this.blip.z = this.limo.position.z;
        this.blip.color = '#ff3df0';
        this.game.frameBlips.push(this.blip);
        const left = Math.max(0, Math.ceil(this.deadline - this.game.time));
        const p = this.game.player.position;
        const d = Math.round(Math.hypot(p.x - this.limo.position.x, p.z - this.limo.position.z));
        this.setHud(`TAIL THE STAR · ${this.tailAccum}s / ${TAIL_GOAL}s · ${d} m behind · ${left}s left`);
      }
    } else {
      const s = SPOTS[this.spotIdx];
      if (s) {
        this.blip.x = s[0]; this.blip.z = s[1]; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.spotRing.set(s[0], 0.06, s[1], 5 + Math.sin(this.game.time * 4) * 0.6);
        const p = this.game.player.position;
        if (Math.hypot(p.x - s[0], p.z - s[1]) < 6 && !this.game.dead) {
          (this.game as any).interact?.offer({
            id: `paparazzi-chase-snap-${this.spotIdx}`, x: s[0], y: 1, z: s[1], r: 6, priority: 8,
            vehicleOk: true, hold: 1,
            label: `Hold to snap shot ${this.spotIdx + 1} of 4 - ${PAY.petty} dollars`,
            act: () => this.snap(),
          });
        }
        this.setHud(`PHOTO SPOT ${this.spotIdx + 1} / 4 · ${Math.max(0, Math.ceil(this.deadline - this.game.time))}s left`);
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.cleanupLimo();
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.startRing.remove();
    this.spotRing.remove();
    this.spotBeam.remove();
    delete (this.game as any).paparazziChase;
  }
}
