/**
 * S1126 - Bullion Truck Shadow. 09:00-17:00 at the depot (pavement -217, -152, 12 m off street z=-164):
 * in your own car, start a 4-minute shadow. Tail the blipped bullion lorry
 * 15-30 m behind it for 60 s total (PAY.petty per 15 s kept in band). Then
 * hold 1.5 s at the blipped stop to lift a gold crate for PAY.heist
 * (+25% while wanted). Getting within 10 m spots you (-10 s, +50 heat);
 * losing it for 10 s costs 10 s. One lorry, one blip, 1 Hz distance checks.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -217, CZ = -152; // depot pavement, 12 m north of street z=-164
const OPEN_H = 9, CLOSE_H = 17;
const RUN_S = 240, NEED_S = 60, BAND_LO = 15, BAND_HI = 30, SPOT_R = 10, LOST_R = 60, LOST_S = 10;
const NEAR = 320, COOLDOWN_S = 20;
const STOP: readonly [number, number] = [-164, -82];
// Road-aligned route: spawn west, loop the block, finish parked at the stop.
const ROUTE: readonly (readonly [number, number])[] = [
  [-246, -164], [-164, -164], [-164, -82], [-82, -82], [-82, -164], [-164, -164], STOP,
];

export class BullionTruckShadow implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private startRing: InstHandle;
  private stopRing: InstHandle;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private lorry: Vehicle | null = null;
  private lorryGeo: THREE.BufferGeometry | null = null;
  private active = false;
  private arrived = false;
  private wp = 0;
  private shadowed = 0;
  private payMark = 0;
  private timeLeft = 0;
  private lostT = 0;
  private spotCd = 0;
  private acc = 0;
  private cooldown = 0;
  private wins = 0;
  private visible = false;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).bullionTruckShadow = this;
    this.group.name = 'bullion-truck-shadow';
    this.game.gfx.scene.add(this.group);
    this.buildDepot();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.stopRing = inst.add('ring', { x: STOP[0], y: 0.06, z: STOP[1], scale: 3, color: 0xff5a3c, owner: this.group });
    this.stopRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.fail('Wiped out - the lorry is gone'); });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    const gold: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const g = new THREE.BoxGeometry(1.4, 0.9, 1.4).toNonIndexed();
      g.translate(CX - 2 + (i % 2) * 1.6, 0.45 + Math.floor(i / 2) * 0.95, CZ);
      gold.push(g);
    }
    const geo = gold.length ? (requireMerge(gold) as THREE.BufferGeometry | null) : null;
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd9a72e, roughness: 0.35, metalness: 0.7, emissive: 0x442200, emissiveIntensity: 0.4 }));
      mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh);
    }
    for (let i = 0; i < 3; i++) {
      const g = new THREE.BoxGeometry(0.5, 2.6, 0.5).toNonIndexed();
      g.translate(CX - 4 + i * 4, 1.3, CZ);
      parts.push(g);
    }
    const posts = requireMerge(parts) as THREE.BufferGeometry | null;
    if (posts) {
      this.geos.push(posts);
      const mesh = new THREE.Mesh(posts, mats.std({ color: 0x39424d, roughness: 0.6, metalness: 0.5 }));
      mesh.castShadow = false; mesh.receiveShadow = true; this.group.add(mesh);
    }
  }

  private lorryKind(): string {
    if ('truck' in VEHICLE_SPECS) return 'truck';
    if ('delivery' in VEHICLE_SPECS) return 'delivery';
    if ('van' in VEHICLE_SPECS) return 'van';
    return 'sedan';
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || this.cooldown > 0 || !this.openHours()) return;
    if (!this.game.player.vehicle) return;
    try {
      this.lorry = this.game.spawnVehicle(this.lorryKind(), new THREE.Vector3(-328, 0.9, CZ), Math.PI / 2, 0xe8d8a0);
      const stripeGeo = new THREE.BoxGeometry(2.1, 0.45, 5.4);
      this.lorryGeo = stripeGeo;
      const stripe = new THREE.Mesh(stripeGeo, mats.std({ color: 0xffd23f, roughness: 0.4, emissive: 0xffaa00, emissiveIntensity: 0.7 }));
      stripe.position.set(0, 1.2, 0.2); stripe.castShadow = false;
      this.lorry.mesh.add(stripe);
      this.lorry.driver = 'ai'; this.lorry.input.handbrake = false;
    } catch { this.lorry = null; return; }
    this.active = true; this.arrived = false; this.wp = 0;
    this.shadowed = 0; this.payMark = 0; this.timeLeft = RUN_S; this.lostT = 0; this.spotCd = 0;
    this.stopRing.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'bullion-truck-shadow', text: 'Shadow the bullion lorry - stay 15-30 m behind it for 60 s' });
    this.game.hud.toast('BULLION LORRY LIVE', 'Stay 15-30 m behind the blip - get too close and you are spotted');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private steerLorry() {
    const v = this.lorry;
    if (!v || v.destroyed || this.arrived) return;
    const target = ROUTE[this.wp];
    if (!target) return;
    const dx = target[0] - v.position.x, dz = target[1] - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 5) {
      this.wp++;
      if (this.wp >= ROUTE.length) {
        this.arrived = true;
        v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
        this.stopRing.setVisible(true);
        this.game.hud.toast('LORRY AT THE STOP', 'Stay in band until 60 s is banked, then lift the crate');
        this.game.bus.emit('mission', { kind: 'objective', id: 'bullion-truck-shadow', text: 'Lorry stopped - lift the crate at the blip' });
      }
      return;
    }
    const f = v.forward();
    const cross = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-cross * 0.12, -1, 1);
    v.input.throttle = dist < 12 ? 0.45 : Math.abs(cross) > dist * 0.85 ? 0.3 : 0.72;
    v.input.handbrake = false;
  }

  private distanceCheck() {
    const v = this.lorry;
    if (!v || v.destroyed) { this.fail('Lorry lost - run over'); return; }
    const pv = this.game.player.vehicle;
    if (!pv) { this.lostT = 0; return; }
    const d = Math.hypot(pv.position.x - v.position.x, pv.position.z - v.position.z);
    if (d < SPOT_R && this.spotCd <= 0) {
      this.spotCd = 5;
      this.shadowed = Math.max(0, this.shadowed - 10);
      if (this.payMark > this.shadowed) this.payMark = Math.floor(this.shadowed / 15) * 15;
      try { this.game.wanted.addHeat(50); } catch { /* wanted not ready */ }
      this.game.hud.toast('SPOTTED!', '-10 s shadowed - +50 heat - back off 15 m');
    } else if (d >= BAND_LO && d <= BAND_HI) {
      this.lostT = 0;
      this.shadowed += 1;
      if (this.shadowed >= this.payMark + 15) {
        this.payMark = Math.floor(this.shadowed / 15) * 15;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bullion shadow held' });
        this.game.hud.toast('SHADOW HELD', `+${PAY.petty} dollars - ${this.shadowed} / ${NEED_S} s banked`);
      }
    } else if (d > LOST_R) {
      this.lostT += 1;
      if (this.lostT >= LOST_S) {
        this.lostT = 0;
        this.shadowed = Math.max(0, this.shadowed - 10);
        if (this.payMark > this.shadowed) this.payMark = Math.floor(this.shadowed / 15) * 15;
        this.game.hud.toast('LOST THE LORRY', '-10 s shadowed - chase the blip');
      }
    } else {
      this.lostT = 0;
    }
  }

  private lift() {
    if (!this.active || !this.arrived || this.shadowed < NEED_S || !this.lorry || this.lorry.destroyed) return;
    const pv = this.game.player.position;
    if (Math.hypot(pv.x - STOP[0], pv.z - STOP[1]) > 7) return;
    const wanted = this.game.wanted?.level ?? 0;
    const pay = wanted > 0 ? Math.round(PAY.heist * 1.25) : PAY.heist;
    this.wins++;
    this.game.bus.emit('cash', { amount: pay, reason: 'bullion crate lifted' });
    try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
    this.game.hud.toast('GOLD CRATE LIFTED', `+${pay} dollars${wanted > 0 ? ' (wanted +25%)' : ''}`);
    this.game.bus.emit('mission', { kind: 'pass', id: 'bullion-truck-shadow' });
    this.endRun();
  }

  private fail(reason: string) {
    if (!this.active) return;
    this.game.hud.toast('SHADOW FAILED', reason);
    this.game.bus.emit('mission', { kind: 'fail', id: 'bullion-truck-shadow' });
    this.endRun();
  }

  private endRun() {
    this.active = false; this.arrived = false; this.wp = 0; this.cooldown = COOLDOWN_S;
    this.stopRing.setVisible(false);
    if (this.lorry && !this.lorry.destroyed) {
      try { this.lorry.input.throttle = 0; this.lorry.input.steer = 0; this.lorry.input.handbrake = true; this.game.removeVehicle(this.lorry); } catch { /* gone */ }
    }
    this.lorry = null;
    if (this.lorryGeo) { this.lorryGeo.dispose(); this.lorryGeo = null; }
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.visible && !this.active) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const h = this.game.gfx.timeOfDay;
    const open = h >= OPEN_H && h < CLOSE_H;

    if (!this.active) {
      const p = this.game.player.position;
      if (open && this.cooldown <= 0 && this.game.player.vehicle && !this.game.dead
        && Math.hypot(p.x - CX, p.z - CZ) < 8) {
        (this.game as any).interact?.offer({
          id: 'bullion-shadow-start', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: `Shadow the bullion lorry - 60 s tail, lift for ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(open && this.visible ? `BULLION DEPOT - shadow runs ${OPEN_H}:00-${CLOSE_H}:00 - bring a car, tail 15-30 m, lift for ${PAY.heist} dollars` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - the lorry left town'); return; }
    if (this.spotCd > 0) this.spotCd -= dt;
    this.steerLorry();
    if (this.lorry && !this.lorry.destroyed) {
      this.blip.x = this.arrived ? STOP[0] : this.lorry.position.x;
      this.blip.z = this.arrived ? STOP[1] : this.lorry.position.z;
      this.game.frameBlips.push(this.blip);
    }
    const ready = this.arrived && this.shadowed >= NEED_S;
    if (ready) {
      (this.game as any).interact?.offer({
        id: 'bullion-shadow-lift', x: STOP[0], y: 1, z: STOP[1], r: 7, priority: 5, vehicleOk: true, hold: 1.5,
        label: `Hold to lift the gold crate - ${this.game.wanted?.level ? Math.round(PAY.heist * 1.25) : PAY.heist} dollars`,
        act: () => this.lift(),
      });
    }
    this.acc += dt;
    if (this.acc < 1) return;
    this.acc = 0;
    this.distanceCheck();
    const secs = Math.ceil(this.timeLeft);
    this.setHud(!this.game.player.vehicle
      ? `BULLION SHADOW - get back in a car - ${this.shadowed} / ${NEED_S} s - ${secs} s left`
      : ready
        ? `LIFT READY - hold at the stop - ${secs} s left`
        : this.arrived
          ? `LORRY STOPPED - stay 15-30 m away - ${this.shadowed} / ${NEED_S} s - ${secs} s left`
          : `TAIL THE LORRY - 15-30 m - ${this.shadowed} / ${NEED_S} s - ${secs} s left`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() { return { active: this.active, visible: this.visible, shadowed: Math.round(this.shadowed), arrived: this.arrived, wins: this.wins }; }

  dispose() {
    this.disposed = true;
    if (this.active || this.lorry) this.endRun();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    if (this.lorryGeo) { this.lorryGeo.dispose(); this.lorryGeo = null; }
    this.startRing.remove();
    this.stopRing.remove();
    this.hud?.remove();
    delete (this.game as any).bullionTruckShadow;
  }
}

function requireMerge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const merged = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  return merged;
}
