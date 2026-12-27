/**
 * S1301 - Ride-Hail Ripoff. Phone tile "HAIL RIP" (07:00-19:00, in a
 * vehicle) starts a 4-minute ripoff at the cab rank (316,-56), on the pavement
 * of the x=328 road: 4 blipped fares. Show spot 319, 2, -56.
 * Hold 1 s at a pickup to take them (PAY.petty), then drive them to a
 * blipped drop. Drop within 60 s for a double tip - but a 30% roll per
 * fare can make them report you: +25 heat and the tip is lost. A rival
 * cab races the same pickup/drop and steals a fare it reaches first.
 * TaxiDispatch exposes no public fare API (its FARES table is internal),
 * so fares are local CharacterModels. One fare ped, one rival cab,
 * one blip, 1 Hz report bookkeeping. Finish with 4 fares: PAY.big.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 316, CZ = -56, NEAR = 340; // pavement of the x=328 road
const RUN_S = 240, FAST_S = 60, START_H = 7, END_H = 19, RIVAL_SPEED = 11;
const REPORT_P = 0.3, REPORT_HEAT = 25;
const NAMES = ['Mara', 'Jules', 'Tess', 'Rico'];
// Pickup / drop pairs around the anchor (metres), kept off the road lanes.
const PAIRS: { px: number; pz: number; dx: number; dz: number }[] = [
  { px: 317, pz: -38, dx: 159, dz: -18 },
  { px: 351, pz: -64, dx: 183, dz: -22 },
  { px: 271, pz: -22, dx: 347, dz: -56 },
  { px: 318, pz: -14, dx: 199, dz: -66 },
];
const _q = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

type Phase = 'idle' | 'pickup' | 'drop';

export class RideHailRipoff implements System {
  static anchor = { x: CX, z: CZ, r: 130 };

  private group = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private phoneRegistered = false;

  private phase: Phase = 'idle';
  private runLeft = 0;
  private fareIdx = 0;
  private faresDone = 0;
  private faresLost = 0;
  private dropElapsed = 0;
  private reported = false;
  private ped: CharacterModel | null = null;
  private rival: Vehicle | null = null;
  private rx = 0; private rz = 0; private rtx = 0; private rtz = 0;
  private pickupRing!: InstHandle;
  private dropRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private acc = 0;

  constructor(private game: Game) {
    (game as any).rideHailRipoff = this;
    this.group.name = 'ride-hail-ripoff';
    this.game.gfx.scene.add(this.group);
    this.buildProps();
    this.pickupRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    this.dropRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x3cdc5a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.registerPhone();
  }

  private buildProps() {
    // Cab rank on the pavement: stall + neon sign, kept west of x=328 so no part enters the lanes.
    props.add(this.group, 'stall', { x: CX, z: CZ - 6, rotY: 0, text: 'HAIL RIP', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 6, rotY: 0, text: 'HAIL RIP', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 2, z: CZ + 2 });
    props.add(this.group, 'bench', { x: CX + 2, z: CZ + 3, rotY: Math.PI / 2 });
    props.add(this.group, 'crates', { x: CX - 3, z: CZ + 4, rotY: 0.3, color: 0xffd23f });
  }

  private registerPhone() {
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'hailrip', name: 'HAIL RIP', glyph: 'H', bg: '#e67e22',
          rows: () => [
            { t: 'HAIL RIP', s: this.phase === 'idle' ? (this.inHours() ? `4 fares - finish pays ${PAY.big}` : `Open ${START_H}:00-${END_H}:00`) : `Fare ${this.fareIdx + 1}/4 - ${this.phase === 'pickup' ? 'pick up the blip' : 'drive to the drop'}`, c: '#ffd98a' },
            { t: this.phase === 'idle' ? 'Take a ripoff shift' : 'Ripoff running', s: this.phase === 'idle' ? 'Fast drops double the tip - reports cost 25 heat' : `${Math.max(0, Math.ceil(this.runLeft))}s left, ${this.faresDone}/4 fares`, act: () => this.startRipoff() },
            { t: 'Fare pay', s: `${PAY.petty} dollars pickup, ${PAY.petty} drop, double tip under ${FAST_S} s`, c: '#ffd23f' },
          ],
        });
        this.phoneRegistered = true;
      } catch { /* phone optional */ }
    }
  }

  private inHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= START_H && h < END_H; }
  private pair() { return PAIRS[this.fareIdx % PAIRS.length]; }

  startRipoff() {
    if (this.disposed || this.phase !== 'idle' || this.game.dead) return;
    if (!this.game.player.vehicle) { this.game.hud.toast('GET IN A CAR', 'HAIL RIP needs you behind the wheel'); return; }
    if (!this.inHours()) { this.game.hud.toast('HAIL RIP', `Rides run ${START_H}:00-${END_H}:00`); return; }
    this.fareIdx = 0; this.faresDone = 0; this.faresLost = 0; this.runLeft = RUN_S;
    this.spawnRival();
    this.beginFare();
    this.game.bus.emit('mission', { kind: 'start', id: 'ride-hail-ripoff', text: 'HAIL RIP - 4 fares in 4 minutes' });
    this.game.bus.emit('toast', { big: 'HAIL RIP!', small: `Pick up ${NAMES[this.fareIdx]} at the blip - beat the rival cab` });
  }

  private beginFare() {
    this.phase = 'pickup';
    this.reported = false;
    const { px, pz } = this.pair();
    const female = this.fareIdx % 2 === 1;
    const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
    m.applyLook(randomLook('casual', female, () => Math.random()));
    m.object.position.set(px, 0, pz);
    m.object.rotation.y = Math.atan2(this.game.player.position.x - px, this.game.player.position.z - pz);
    this.group.add(m.object);
    this.ped = m;
    m.whenReady.then(() => { if (!this.disposed && this.ped === m) m.play('idle', 0); }).catch(() => {});
    this.pickupRing.set(px, 0.06, pz, 3); this.pickupRing.setVisible(true); this.pickupRing.setColor(0xffd23f);
    this.dropRing.setVisible(false);
    this.retargetRival(px, pz);
    this.setHud(`HAIL RIP ${Math.ceil(this.runLeft)}s - pick up ${NAMES[this.fareIdx]} (${this.faresDone}/4)`);
  }

  private spawnRival() {
    this.clearRival();
    const kind = 'taxi' in VEHICLE_SPECS ? 'taxi' : 'sedan';
    try {
      this.rival = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 40, 0.9, CZ - 40), 0, 0x1a1d22);
      this.rx = CX + 40; this.rz = CZ - 40;
    } catch { this.rival = null; }
  }

  private retargetRival(tx: number, tz: number) { this.rtx = tx; this.rtz = tz; }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player.vehicle !== this.rival) {
      try { this.game.removeVehicle(this.rival); } catch { /* already gone */ }
    }
    this.rival = null;
  }

  private clearPed() {
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
  }

  private pickupFare() {
    if (this.phase !== 'pickup' || this.disposed) return;
    const { dx, dz } = this.pair();
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'hail rip pickup' });
    this.game.bus.emit('toast', { big: `${NAMES[this.fareIdx]} IN!`, small: `+${PAY.petty} dollars - drive to the drop, ${FAST_S} s for the double tip` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position });
    this.clearPed();
    this.pickupRing.setVisible(false);
    this.phase = 'drop';
    this.dropElapsed = 0;
    this.dropRing.set(dx, 0.06, dz, 3); this.dropRing.setVisible(true); this.dropRing.setColor(0x3cdc5a);
    this.retargetRival(dx, dz);
    this.setHud(`HAIL RIP ${Math.ceil(this.runLeft)}s - drop ${NAMES[this.fareIdx]} fast (${this.faresDone}/4)`);
  }

  private completeDrop() {
    if (this.phase !== 'drop') return;
    const fast = this.dropElapsed <= FAST_S;
    const tip = fast && !this.reported ? PAY.petty : 0; // second PAY.petty = double fare
    this.game.bus.emit('cash', { amount: PAY.petty + tip, reason: 'hail rip drop' });
    this.game.bus.emit('toast', {
      big: this.reported ? 'DROPPED - REPORTED!' : fast ? 'FAST DROP!' : 'DROPPED',
      small: this.reported ? `+${PAY.petty} dollars - tip lost, 25 heat` : `+${PAY.petty + tip} dollars${fast ? ' - double tip!' : ''}`,
    });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
    this.faresDone++;
    this.dropRing.setVisible(false);
    this.advanceFare();
  }

  private stealFare(what: string) {
    if (this.disposed) return;
    this.game.bus.emit('toast', { big: 'RIVAL GOT THERE FIRST', small: `The rival cab took ${what} - fare lost` });
    this.faresLost++;
    this.clearPed();
    this.pickupRing.setVisible(false);
    this.dropRing.setVisible(false);
    this.advanceFare();
  }

  private advanceFare() {
    if (this.faresDone + this.faresLost >= 4) { this.finish(this.faresDone >= 4); return; }
    this.fareIdx = this.faresDone + this.faresLost;
    this.beginFare();
  }

  private finish(ok: boolean) {
    if (this.phase === 'idle') return;
    this.phase = 'idle';
    this.clearPed();
    this.clearRival();
    this.pickupRing.setVisible(false);
    this.dropRing.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'ride-hail-ripoff' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'hail rip - 4 fares' });
      this.game.hud.toast('RIP OFF COMPLETE', `All 4 fares - ${PAY.big} dollars bonus`);
    } else {
      this.game.hud.toast('RIP OFF OVER', `${this.faresDone}/4 fares kept - fares earned stay yours`);
    }
  }

  private endRun() { if (this.phase !== 'idle') this.finish(false); }

  private moveRival(dt: number) {
    if (!this.rival || this.rival.destroyed || this.phase === 'idle') return;
    // Grid route: run along X first, then along Z (TaxiDispatch style).
    let gx = this.rtx, gz = this.rz;
    if (Math.abs(this.rx - this.rtx) > 0.5) { gx = this.rtx; gz = this.rz; }
    else if (Math.abs(this.rz - this.rtz) > 0.5) { gx = this.rx; gz = this.rtz; }
    const dx = gx - this.rx, dz = gz - this.rz, d = Math.hypot(dx, dz);
    if (d < 0.5) {
      // Reached a leg end; steal only when at the actual target.
      if (Math.hypot(this.rx - this.rtx, this.rz - this.rtz) < 5) {
        if (this.phase === 'pickup') this.stealFare('the pickup');
        else if (this.phase === 'drop') this.stealFare('the drop');
      }
      return;
    }
    const step = Math.min(d, RIVAL_SPEED * dt);
    this.rx += (dx / d) * step; this.rz += (dz / d) * step;
    _q.setFromAxisAngle(_up, Math.atan2(dx, dz));
    try {
      this.rival.body.setTranslation({ x: this.rx, y: 0.9, z: this.rz }, true);
      this.rival.body.setRotation({ x: _q.x, y: _q.y, z: _q.z, w: _q.w }, true);
      this.rival.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.rival.input.handbrake = true;
    } catch { /* rival despawned mid-frame */ }
  }

  private tick1Hz() {
    if (!this.phoneRegistered) this.registerPhone();
    if (this.phase === 'drop' && !this.reported && Math.random() < REPORT_P) {
      // Report check: 30% roll, resolved once per fare (flagged here).
      this.reported = true;
      try { this.game.wanted.addHeat(REPORT_HEAT); } catch { /* wanted optional */ }
      this.game.hud.toast('REPORTED!', `${NAMES[this.fareIdx]} called it in - +25 heat, tip lost`);
    }
  }

  busy(): boolean { return this.phase !== 'idle'; }

  debug() {
    return {
      active: this.phase !== 'idle',
      visible: this.group.visible,
      phase: this.phase,
      fares: this.faresDone,
      lost: this.faresLost,
      rival: !!this.rival,
      hours: this.inHours(),
    };
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const inCar = !!this.game.player.vehicle && !this.game.dead;

    if (this.phase === 'idle') {
      // Backup start offer at the rank while driving in hours.
      if (inCar && this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'hail-rip-start', x: CX, y: 1, z: CZ - 6, r: 7, priority: 4, vehicleOk: true,
          label: `Start a HAIL RIP - 4 fares, ${PAY.big} dollars`, act: () => this.startRipoff(),
        });
      } else if (inCar && !this.inHours() && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'hail-rip-closed', x: CX, y: 1, z: CZ - 6, r: 7, priority: 3, vehicleOk: true,
          label: `HAIL RIP runs ${START_H}:00-${END_H}:00`, act: () => this.game.hud.toast('HAIL RIP', `Rides run ${START_H}:00-${END_H}:00`),
        });
      }
      return;
    }

    // Live run: outside hours / on foot ends the shift (no driving, no fare).
    if (!this.inHours() || !inCar) { this.endRun(); return; }
    this.runLeft -= dt;
    if (this.runLeft <= 0) { this.endRun(); return; }

    const { px, pz, dx, dz } = this.pair();
    if (this.phase === 'pickup') {
      this.blip.x = px; this.blip.z = pz;
      if ((p.x - px) ** 2 + (p.z - pz) ** 2 < 25) {
        (this.game as any).interact?.offer({
          id: `hail-rip-pickup-${this.fareIdx}`, x: px, y: 1, z: pz, r: 5, priority: 6, hold: 1, vehicleOk: true,
          label: `Hold to pick up ${NAMES[this.fareIdx]} - ${PAY.petty} dollars`, act: () => this.pickupFare(),
        });
      }
      if (this.ped) this.ped.update(dt);
      this.pickupRing.set(px, 0.06, pz, 3 + Math.sin(this.game.time * 6) * 0.3);
    } else {
      this.blip.x = dx; this.blip.z = dz;
      this.dropElapsed += dt;
      if ((p.x - dx) ** 2 + (p.z - dz) ** 2 < 36) this.completeDrop();
      this.dropRing.set(dx, 0.06, dz, 3 + Math.sin(this.game.time * 6) * 0.3);
    }
    this.game.frameBlips.push(this.blip);
    this.moveRival(dt);
    const phaseTxt = this.phase === 'pickup' ? `pick up ${NAMES[this.fareIdx]}` : `drop ${NAMES[this.fareIdx]} ${Math.ceil(Math.max(0, FAST_S - this.dropElapsed))}s tip${this.reported ? ' REPORTED' : ''}`;
    this.setHud(`HAIL RIP ${Math.ceil(this.runLeft)}s - ${phaseTxt} (${this.faresDone}/4)`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.phase = 'idle';
    this.clearPed();
    this.clearRival();
    this.pickupRing.remove();
    this.dropRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).rideHailRipoff;
  }
}
