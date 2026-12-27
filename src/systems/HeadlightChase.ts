// clearing: 60
// Headlight Chase - blind the rival, take the dark.
// Flashing your headlights blinds the rival for 3 s (8 s recharge). While blinded
// it stumbles straight on, so cut it off inside one of the 4 rings to bank petty.
// 4 cut-offs pays the job - or the score if every flash earned a cut-off.
// A head-on costs petty and adds heat. Open 20:00-23:00 at (533, -990).
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { inst, type InstBatch } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';

const CX = 533, CZ = -990;
const NEAR = 300;
const RUN_LEN = 300;
const BLIND_TIME = 3, RECHARGE_TIME = 8;
const OPEN_H = 20, CLOSE_H = 23;
const RING_R = 5.5;

const RINGS: readonly (readonly [number, number])[] = [
  [CX, CZ - 20], [CX + 18, CZ], [CX, CZ + 20], [CX - 18, CZ],
];
// Loop the rival runs through (ring centres plus corner points, kept on the open ground).
const WAYPOINTS: readonly (readonly [number, number])[] = [
  [CX, CZ - 20], [CX + 12, CZ - 12], [CX + 18, CZ], [CX + 12, CZ + 12],
  [CX, CZ + 20], [CX - 12, CZ + 12], [CX - 18, CZ], [CX - 12, CZ - 12],
];

const _m = new THREE.Matrix4();
const _f = new THREE.Vector3();
const _to = new THREE.Vector3();

export class HeadlightChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private rings: InstBatch;
  private rivalRing: ReturnType<typeof inst.add>;
  private beam: THREE.Mesh;
  private beamMat = mats.uniqueBasic({ color: 0xfff2cc, transparent: true, opacity: 0.22, depthWrite: false });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ffe9a8', size: 9 };
  private disposed = false;

  private gy = 46.9;
  private playerCar: Vehicle | null = null;
  private rival: Vehicle | null = null;
  private running = false;
  private left = 0;
  private blindT = 0;
  private rechargeT = 0;
  private flashes = 0;
  private cutoffs = 0;
  private wastedFlashes = 0;
  private flashPending = false;
  private done = new Array(4).fill(false);
  private wp = 0;
  private headOnCd = 0;
  private flashPulse = 0;

  constructor(private game: Game) {
    (game as any).headlightChase = this;
    this.group.name = 'headlight-chase';
    game.gfx.scene.add(this.group);
    try { const h = game.city.heightAt(CX, CZ); if (Number.isFinite(h)) this.gy = h; } catch { /* fallback */ }

    props.add(this.group, 'gantry', { x: CX, y: this.gy, z: CZ - 14, text: 'HEADLIGHT CHASE', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX - 11, y: this.gy, z: CZ - 6, color: 0xffe9a8 });
    props.add(this.group, 'floodlight', { x: CX + 12, y: this.gy, z: CZ + 12, rotY: -0.6, color: 0xffe9a8 });
    props.add(this.group, 'cones', { x: CX - 8, y: this.gy, z: CZ + 8, rotY: 0.4, color: 0xff8a2a });
    props.add(this.group, 'cones', { x: CX + 9, y: this.gy, z: CZ - 7, rotY: -0.5, color: 0xff8a2a });
    props.add(this.group, 'crates', { x: CX - 13, y: this.gy, z: CZ + 10, rotY: 0.3, color: 0xffd23f });

    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R), color: 0xffd23f });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(RINGS[i][0], this.gy + 0.12, RINGS[i][1]);
      this.rings.setMatrixAt(i, _m);
    }
    this.rivalRing = inst.add('ring', { x: CX, y: this.gy + 0.12, z: CZ - 8, scale: 3, color: 0xff4444, owner: this.group, visible: false });

    this.beam = new THREE.Mesh(new THREE.BoxGeometry(2, 0.6, 22), this.beamMat);
    this.beam.visible = false;
    this.beam.castShadow = false;
    this.beam.renderOrder = 5;
    this.group.add(this.beam);

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);

    this.spawnCars();
    game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.stop(); });
  }

  private spawnCars() {
    this.clearCars();
    this.playerCar = this.game.spawnVehicle('sports', new THREE.Vector3(CX - 3, this.gy + 0.9, CZ - 8), 0, 0xffd23f);
    this.rival = this.game.spawnVehicle('muscle', new THREE.Vector3(CX + 3, this.gy + 0.9, CZ - 8), Math.PI, 0x2a6fd8);
    if (this.playerCar) { this.playerCar.input.handbrake = true; this.playerCar.driver = null; }
    if (this.rival) { this.rival.input.handbrake = true; this.rival.driver = null; }
  }

  private clearCars() {
    for (const v of [this.playerCar, this.rival]) {
      if (v && !v.destroyed && this.game.player.vehicle !== v && this.game.vehicles.includes(v)) this.game.removeVehicle(v);
    }
    this.playerCar = null;
    this.rival = null;
  }

  private relocate(v: Vehicle, x: number, z: number, yaw: number) {
    try {
      v.body.setTranslation({ x, y: this.game.city.heightAt(x, z) + 0.9, z }, true);
      v.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
      v.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } catch { /* body gone: respawned next start */ }
  }

  busy(): boolean { return this.running; }

  start() {
    if (this.disposed || this.running) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_H || h >= CLOSE_H) { this.game.hud.toast('CLOSED', 'Headlight Chase opens at 20:00'); return; }
    if (!this.playerCar || !this.rival || !this.game.vehicles.includes(this.playerCar) || !this.game.vehicles.includes(this.rival)) this.spawnCars();
    if (!this.playerCar || !this.rival) return;
    if (!charge(this.game, PAY.petty, 'headlight chase entry')) this.game.hud.toast('ENTRY FEE', `${PAY.petty} dollars to enter - running on credit`);
    this.relocate(this.playerCar, CX - 3, CZ - 8, 0);
    this.relocate(this.rival, CX + 3, CZ - 8, Math.PI);
    this.playerCar.input = { throttle: 0, steer: 0, handbrake: false };
    this.rival.input = { throttle: 0, steer: 0, handbrake: false };
    this.rival.driver = 'ai';
    this.rival.health = 100;
    if (this.game.player.vehicle && this.game.player.vehicle !== this.playerCar) this.game.player.exit();
    if (this.game.player.vehicle !== this.playerCar) this.game.player.enter(this.playerCar);
    this.running = true;
    this.left = RUN_LEN;
    this.blindT = 0; this.rechargeT = 0; this.flashes = 0; this.cutoffs = 0;
    this.wastedFlashes = 0; this.flashPending = false; this.headOnCd = 0; this.wp = 0;
    this.done.fill(false);
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, new THREE.Color(0xffd23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'headlight-chase', text: 'Blind the rival, cut it off' });
    this.game.hud.toast('HEADLIGHT CHASE', 'Hold E to flash - blind the rival, cut it off in a ring');
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    this.blindT = 0; this.rechargeT = 0; this.flashPulse = 0;
    if (this.rival && !this.rival.destroyed) { this.rival.driver = null; this.rival.input = { throttle: 0, steer: 0, handbrake: true }; }
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'headlight-chase' });
  }

  private doFlash() {
    if (!this.running || this.blindT > 0 || this.rechargeT > 0) return;
    const p = this.game.player.vehicle, r = this.rival;
    if (!p || p !== this.playerCar || !r || r.destroyed) return;
    const pp = p.position, rp = r.position;
    const dx = rp.x - pp.x, dz = rp.z - pp.z;
    if (dx * dx + dz * dz > 45 * 45) { this.game.hud.toast('TOO FAR', 'Get closer before you flash'); return; }
    p.forward(_f);
    if (_f.x * dx + _f.z * dz < 0.15 * Math.hypot(dx, dz)) { this.game.hud.toast('WRONG WAY', 'Face the rival, then flash'); return; }
    this.blindT = BLIND_TIME;
    this.rechargeT = RECHARGE_TIME;
    this.flashes++;
    this.flashPending = true;
    this.flashPulse = 0.6;
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: rp });
    this.game.hud.toast('RIVAL BLINDED', 'Cut it off in a ring - now!');
  }

  private driveRival(dt: number) {
    const r = this.rival;
    if (!r || r.destroyed || !this.running) return;
    if (r.health <= 0) { this.relocate(r, CX + 3, CZ - 8, Math.PI); r.health = 100; r.driver = 'ai'; }
    const rp = r.position;
    let tx = WAYPOINTS[this.wp][0], tz = WAYPOINTS[this.wp][1];
    if (Math.hypot(tx - rp.x, tz - rp.z) < 4) this.wp = (this.wp + 1) % WAYPOINTS.length;
    const dc = Math.hypot(rp.x - CX, rp.z - CZ);
    if (dc > 36) { tx = CX; tz = CZ; }
    let want = Math.atan2(tx - rp.x, tz - rp.z);
    let diff = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    if (this.blindT > 0) {
      // Blinded: no steering sense - keep the last line, weave, crawl. That is the dark.
      diff = Math.sin(this.game.time * 2.1) * 0.35;
      r.input.steer += (diff - r.input.steer) * Math.min(1, dt * 1.5);
      r.input.throttle = 0.3;
    } else {
      r.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
      r.input.throttle = Math.abs(diff) > 1.1 ? 0.45 : 0.85;
    }
    r.input.handbrake = false;
  }

  private checkCutoffs() {
    const p = this.game.player.vehicle, r = this.rival;
    if (!p || p !== this.playerCar || !r || r.destroyed || this.blindT <= 0) return;
    const pp = p.position, rp = r.position;
    for (let i = 0; i < 4; i++) {
      if (this.done[i]) continue;
      if (Math.hypot(pp.x - RINGS[i][0], pp.z - RINGS[i][1]) > RING_R + 1) continue;
      if (Math.hypot(rp.x - RINGS[i][0], rp.z - RINGS[i][1]) > RING_R + 4) continue;
      if (Math.hypot(pp.x - rp.x, pp.z - rp.z) > 14) continue;
      this.done[i] = true;
      this.cutoffs++;
      this.flashPending = false;
      this.rings.setColorAt(i, new THREE.Color(0x3cdc5a));
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'headlight cut-off' });
      this.game.hud.toast(`CUT OFF ${this.cutoffs}/4`, `+${PAY.petty} dollars - in the dark`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: rp });
      if (this.cutoffs >= 4) this.finish();
      return;
    }
  }

  private checkHeadOn(dt: number) {
    this.headOnCd -= dt;
    const p = this.game.player.vehicle, r = this.rival;
    if (!p || p !== this.playerCar || !r || r.destroyed || this.headOnCd > 0) return;
    const pp = p.position, rp = r.position;
    if (Math.hypot(pp.x - rp.x, pp.z - rp.z) > 4.2 || Math.abs(p.speed) < 4 || Math.abs(r.speed) < 4) return;
    const dYaw = Math.atan2(Math.sin(p.yaw - r.yaw), Math.cos(p.yaw - r.yaw));
    if (Math.abs(dYaw) < 2.6) return; // same direction: a shunt, not a head-on
    this.headOnCd = 4;
    const lost = takeUpTo(this.game, PAY.petty, 'headlight head-on');
    this.game.wanted.addHeat(20);
    this.game.hud.toast('HEAD-ON!', lost > 0 ? `-${lost} dollars - 20 heat` : '20 heat added');
  }

  private finish() {
    if (!this.running) return;
    const wasted = this.wastedFlashes > 0 || this.flashPending;
    const prize = this.cutoffs >= 4 ? (wasted ? PAY.job : PAY.score) : 0;
    this.stop();
    if (this.cutoffs >= 4) {
      if (prize > 0) this.game.bus.emit('cash', { amount: prize, reason: 'headlight chase win' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'headlight-chase' });
      this.game.hud.toast('HEADLIGHT CHASE WON', wasted ? `+${prize} dollars` : `+${prize} dollars - clean flashes, no waste`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN_H && hour < CLOSE_H;

    if (!this.running) {
      if (open && !this.game.dead) {
        const p = this.game.player.position;
        const inCar = this.game.player.vehicle !== null;
        if (Math.hypot(p.x - CX, p.z - (CZ - 8)) < 14 || (inCar && this.playerCar && Math.hypot(this.playerCar.position.x - CX, this.playerCar.position.z - (CZ - 8)) < 14)) {
          (this.game as any).interact?.offer({
            id: 'headlight-chase-start', x: CX, y: this.gy + 1, z: CZ - 8, r: 12, priority: 4, vehicleOk: true,
            label: `Headlight Chase - entry ${PAY.petty} dollars - 5 minutes`,
            act: () => this.start(),
          });
        }
      }
      this.setHud('');
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.left -= d;
    this.blindT = Math.max(0, this.blindT - d);
    if (this.blindT <= 0 && this.flashPending) { this.flashPending = false; this.wastedFlashes++; }
    this.rechargeT = Math.max(0, this.rechargeT - d);
    this.flashPulse = Math.max(0, this.flashPulse - d);
    if (this.left <= 0) { this.stop(); this.game.hud.toast('TIME UP', `Cut-offs ${this.cutoffs}/4 - not enough`); return; }
    if (this.game.player.vehicle !== this.playerCar) {
      // Player bailed: rival keeps circling until they climb back in, but the clock still runs.
      this.setHud(`Cut-offs ${this.cutoffs}/4 - get back in your car - ${Math.ceil(this.left)}s`);
    } else {
      const blind = this.blindT > 0;
      const ready = this.rechargeT <= 0;
      this.setHud(`Cut-offs ${this.cutoffs}/4 - ${blind ? 'RIVAL BLINDED - cut it off!' : ready ? 'Hold E to flash' : `Lights recharging ${Math.ceil(this.rechargeT)}s`} - ${Math.ceil(this.left)}s`);
    }

    // Flash offer follows the player car - hold to blind. (Keyboard E works through the same hold.)
    const pp = this.playerCar?.position;
    if (pp && this.game.player.vehicle === this.playerCar) {
      (this.game as any).interact?.offer({
        id: 'headlight-flash', x: pp.x, y: pp.y + 1, z: pp.z, r: 2.5, priority: 6, hold: 0.45, vehicleOk: true,
        label: this.rechargeT > 0 ? `Lights recharging ${Math.ceil(this.rechargeT)}s` : 'Hold - flash headlights',
        act: () => this.doFlash(),
      });
    }

    this.driveRival(d);
    this.checkCutoffs();
    this.checkHeadOn(d);

    // Flash beam in front of the player car, only while a flash just went off.
    const pv = this.game.player.vehicle === this.playerCar ? this.playerCar : null;
    if (pv && this.flashPulse > 0) {
      pv.forward(_f);
      this.beam.visible = true;
      this.beam.position.set(pv.position.x + _f.x * 11, pv.position.y + 0.4, pv.position.z + _f.z * 11);
      this.beam.rotation.y = pv.yaw;
      this.beamMat.opacity = 0.1 + this.flashPulse * 0.35;
    } else {
      this.beam.visible = false;
    }

    // Rival marker ring: red while blinded, amber otherwise.
    if (this.rival && !this.rival.destroyed) {
      const rp = this.rival.position;
      this.rivalRing.set(rp.x, rp.y - 0.85, rp.z, 3);
      this.rivalRing.setColor(this.blindT > 0 ? 0xff4444 : 0xffd23f);
      this.rivalRing.setVisible(true);
    } else this.rivalRing.setVisible(false);

    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.running,
      visible: this.group.visible,
      cutoffs: this.cutoffs,
      flashes: this.flashes,
      blinded: this.blindT > 0,
      recharge: Math.ceil(this.rechargeT),
      left: Math.max(0, Math.ceil(this.left)),
      open: this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H,
      rival: this.rival && !this.rival.destroyed ? { x: Math.round(this.rival.position.x), z: Math.round(this.rival.position.z), speed: Math.round(this.rival.speedKmh) } : null,
    };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.clearCars();
    this.rings.dispose();
    this.rivalRing.remove();
    this.beam.geometry.dispose();
    this.beamMat.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).headlightChase;
  }
}
