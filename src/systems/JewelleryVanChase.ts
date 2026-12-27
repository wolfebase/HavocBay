/**
 * S988 - Jewellery Van Chase. 11:00-17:00 at the canal bridge (-82, -287)
 * a blipped jewellery van runs the x=-82 road north with a guard van
 * trailing the same route. In your own car, start a 4-minute chase:
 * crack 4 vault boxes in order (hold 1.5 s, PAY.petty each). A stop
 * cracked while the guard van is within 25 m pays half and breaks the
 * clean run; finish all 4 for PAY.heist, double for a clean finish.
 * Two vans, one blip, one inst batch - idle work stops far away.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = -82, CZ = -287;
const OPEN_H = 11, CLOSE_H = 17;
const CHASE_S = 240, HOLD_S = 1.5, GUARD_RANGE = 25, NEAR = 320, COOLDOWN_S = 20;
const STOPS: readonly (readonly [number, number])[] = [[-82, -246], [-82, -205], [-82, -164], [-82, -123]];

export class JewelleryVanChase implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private startRing: InstHandle;
  private targetRing: InstHandle;
  private vaults: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private phase: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private compromised = false;
  private visible = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private jewel: Vehicle | null = null;
  private guard: Vehicle | null = null;
  private jewelDriver: Driver | null = null;
  private guardDriver: Driver | null = null;
  private jewelIdx = 0;
  private guardIdx = 0;

  constructor(private game: Game) {
    (game as any).jewelleryVanChase = this;
    this.group.name = 'jewellery-van-chase';
    game.gfx.scene.add(this.group);
    this.buildDepot();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.targetRing = inst.add('ring', { x: STOPS[0][0], y: 0.06, z: STOPS[0][1], scale: 2.6, color: 0xff5a3c, owner: this.group });
    this.vaults = inst.batch('box', STOPS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 0.95, 1.3) });
    this.refreshVaults();
    this.vaults.visible = false;
    this.targetRing.setVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.phase === 'active') this.endRun(false, 'You went down in the chase'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'jewellery', name: 'JEWELLERY', glyph: 'J', bg: '#8a6d1f',
        rows: () => [
          { t: 'Jewellery van chase', s: this.phase === 'active' ? `Vault ${this.idx + 1} of 4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : this.openHours() ? `11:00-17:00 - drive to -82, -287` : 'Closed - 11:00-17:00', c: '#ffd23f' },
          { t: 'Start the chase', s: `${PAY.petty} per vault, ${PAY.heist} on the finish (double clean)`, act: () => this.startChase() },
        ],
      });
    }
  }

  debug() {
    return {
      active: this.phase === 'active', visible: this.visible, phase: this.phase, idx: this.idx,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(),
      jewel: !!this.jewel, guard: !!this.guard, clean: !this.compromised,
      guardDist: this.guard && this.phase === 'active' ? Math.round(Math.hypot(this.guard.position.x - STOPS[this.idx][0], this.guard.position.z - STOPS[this.idx][1])) : -1,
    };
  }

  busy(): boolean { return this.phase === 'active'; }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private cashVanLive(): boolean {
    try { return this.game.feature<{ debug?: () => { active?: boolean } }>('CashVanCutoff')?.debug?.()?.active === true; }
    catch { return false; }
  }

  private vanKind(): string {
    if ('van' in VEHICLE_SPECS) return 'van';
    if ('delivery' in VEHICLE_SPECS) return 'delivery';
    return 'sedan';
  }

  private buildDepot() {
    const dark = mats.std({ color: 0x232a31, roughness: 0.6, metalness: 0.5 });
    const gold = mats.std({ color: 0xffd23f, roughness: 0.35, metalness: 0.5, emissive: 0xffaa00, emissiveIntensity: 0.45 });
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number) => {
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = false; m.receiveShadow = true;
      this.group.add(m);
    };
    mk(new THREE.BoxGeometry(0.4, 3.4, 0.4), dark, CX - 4.5, 1.7, CZ);
    mk(new THREE.BoxGeometry(0.4, 3.4, 0.4), dark, CX + 4.5, 1.7, CZ);
    mk(new THREE.BoxGeometry(0.5, 0.5, 10.5), dark, CX, 3.2, CZ);
    mk(new THREE.BoxGeometry(1.8, 1.1, 0.15), gold, CX, 2.45, CZ + 0.45);
    mk(new THREE.BoxGeometry(1.8, 1.1, 0.15), gold, CX, 2.45, CZ - 0.45);
  }

  private refreshVaults() {
    for (let i = 0; i < STOPS.length; i++) {
      if (this.phase === 'active' && i < this.idx) this._m.makeScale(0.001, 0.001, 0.001);
      else this._m.makeTranslation(STOPS[i][0], 0.5, STOPS[i][1]);
      this.vaults.setMatrixAt(i, this._m);
      this.vaults.setColorAt(i, new THREE.Color(0xffd23f));
    }
  }

  private adopt(v: Vehicle, cruise: number): Driver | null {
    try {
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = false; d.cruise = cruise; d.obeySignals = true; d.hold = false;
      d.goal = new THREE.Vector3(STOPS[0][0], 0, STOPS[0][1]);
      return d;
    } catch { return null; }
  }

  private startChase() {
    if (this.phase !== 'idle' || this.disposed || this.game.dead || !this.game.player.vehicle) return;
    if (!this.openHours() || this.cooldown > 0 || this.cashVanLive()) return;
    const kind = this.vanKind();
    try {
      this.jewel = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ - 13), 0, 0xe8d8a0);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.4, 5.2), mats.std({ color: 0xffd23f, roughness: 0.4, emissive: 0xffaa00, emissiveIntensity: 0.5 }));
      stripe.position.set(0, 1.2, 0.2); stripe.castShadow = false; this.jewel.mesh.add(stripe);
      this.guard = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ - 30), 0, 0x1d2731);
      const bar = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.3, 5.2), mats.std({ color: 0xc0392b, roughness: 0.5, emissive: 0x882222, emissiveIntensity: 0.4 }));
      bar.position.set(0, 1.2, 0.2); bar.castShadow = false; this.guard.mesh.add(bar);
    } catch { this.jewel = null; this.guard = null; return; }
    this.jewelDriver = this.adopt(this.jewel, 13);
    this.guardDriver = this.adopt(this.guard, 11.5);
    this.phase = 'active'; this.idx = 0; this.timeLeft = CHASE_S; this.compromised = false;
    this.jewelIdx = 0; this.guardIdx = 0;
    this.vaults.visible = true; this.refreshVaults();
    this.game.bus.emit('mission', { kind: 'start', id: 'jewellery-van-chase', text: 'Crack 4 vaults - shake the guard van' });
    this.game.bus.emit('crime', { kind: 'jewellery-van', heat: 60, position: new THREE.Vector3(CX, 0, CZ) });
    this.game.hud.toast('JEWELLERY VAN LIVE', 'Follow the sparkle north - crack 4 vaults in 4 minutes');
    this.game.bus.emit('mission', { kind: 'objective', id: 'jewellery-van-chase', text: `Vault 1 of 4 at ${STOPS[0][0]}, ${STOPS[0][1]}` });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private crackVault(i: number) {
    if (this.phase !== 'active' || i !== this.idx) return;
    const guardNear = !!this.guard && !this.guard.destroyed
      && Math.hypot(this.guard.position.x - STOPS[i][0], this.guard.position.z - STOPS[i][1]) <= GUARD_RANGE;
    if (guardNear) this.compromised = true;
    const pay = guardNear ? Math.floor(PAY.petty / 2) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'jewellery vault cracked' });
    this.game.hud.toast(`VAULT ${i + 1} CRACKED`, guardNear ? `Guard too close - +${pay} dollars (half)` : `+${pay} dollars - clean, guard shook`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(STOPS[i][0], 1, STOPS[i][1]) });
    this.idx++; this.refreshVaults();
    if (this.idx >= STOPS.length) { this.endRun(true); return; }
    this.game.bus.emit('mission', { kind: 'objective', id: 'jewellery-van-chase', text: `Vault ${this.idx + 1} of 4 at ${STOPS[this.idx][0]}, ${STOPS[this.idx][1]}` });
  }

  private followRoute(v: Vehicle, d: Driver | null, idx: number): number {
    if (!d || v.destroyed) return idx;
    if (idx >= STOPS.length) { d.hold = true; return idx; }
    const [x, z] = STOPS[idx];
    if (Math.hypot(v.position.x - x, v.position.z - z) < 14) {
      const next = idx + 1;
      if (next >= STOPS.length) { d.hold = true; return next; }
      d.goal = new THREE.Vector3(STOPS[next][0], 0, STOPS[next][1]);
      return next;
    }
    return idx;
  }

  private cleanupVans() {
    for (const v of [this.jewel, this.guard]) {
      if (!v) continue;
      try { if (this.game.traffic) this.game.traffic.release(v); } catch { /* gone */ }
      if (!v.destroyed && this.game.player.vehicle !== v && this.game.vehicles.includes(v)) {
        try { this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.jewel = null; this.guard = null; this.jewelDriver = null; this.guardDriver = null;
  }

  private endRun(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.phase = 'idle'; this.cooldown = COOLDOWN_S; this.setHud('');
    this.vaults.visible = false; this.targetRing.setVisible(false);
    if (win) {
      const finish = this.compromised ? PAY.heist : PAY.heist * 2;
      this.game.bus.emit('cash', { amount: finish, reason: 'jewellery van heist' });
      try { this.game.wanted.addHeat(150); } catch { /* wanted not ready */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'jewellery-van-chase', text: `Heist banked - +${finish} dollars` });
      this.game.hud.toast(this.compromised ? 'HEIST BANKED' : 'CLEAN HEIST - DOUBLE!', `+${finish} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'jewellery-van-chase', text: why || 'Out of time - the vaults closed' });
      this.game.hud.toast('CHASE FAILED', why || 'Out of time - the vaults closed');
    }
    this.cleanupVans();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= NEAR || this.phase === 'active';
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const p = this.game.player?.position;
    if (!p) { this.setHud(''); return; }
    const interact = (this.game as any).interact;
    const nearDepot = Math.hypot(p.x - CX, p.z - CZ) < 10;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      this.startRing.setVisible(this.openHours() && !this.cashVanLive() && camDist < 90);
      this.setHud(
        !this.openHours() ? (camDist < 90 ? 'JEWELLERY VAN - chase runs 11:00-17:00' : '')
        : this.cashVanLive() ? (camDist < 90 ? 'CASH VAN CUTOFF LIVE - jewellery chase waits' : '')
        : this.cooldown > 0 ? (camDist < 90 ? `JEWELLERY VAN - next run in ${Math.ceil(this.cooldown)}s` : '')
        : camDist < 90 ? 'JEWELLERY VAN - drive in, follow the sparkle north' : '');
      if (this.openHours() && this.cooldown <= 0 && !this.cashVanLive() && !this.game.dead && this.game.player.vehicle && nearDepot && interact?.offer) {
        interact.offer({
          id: 'jewellery-van-start', x: CX, y: 1, z: CZ, r: 10, priority: 7, vehicleOk: true,
          label: `Start jewellery van chase - 4 vaults, ${PAY.heist} dollars (double clean)`,
          act: () => this.startChase(),
        });
      }
      return;
    }

    // Active chase.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if ((this.jewel && (this.jewel.destroyed || !this.game.vehicles.includes(this.jewel))) ||
        (this.guard && (this.guard.destroyed || !this.game.vehicles.includes(this.guard)))) {
      // One van gone: keep going on the survivor; if both gone, end it.
      if (!this.jewel || this.jewel.destroyed || !this.game.vehicles.includes(this.jewel)) this.jewel = null;
      if (!this.guard || this.guard.destroyed || !this.game.vehicles.includes(this.guard)) { this.guard = null; this.guardDriver = null; }
      if (!this.jewel && !this.guard) { this.endRun(false, 'Both vans are gone'); return; }
    }
    if (this.jewel) this.jewelIdx = this.followRoute(this.jewel, this.jewelDriver, this.jewelIdx);
    if (this.guard) this.guardIdx = this.followRoute(this.guard, this.guardDriver, this.guardIdx);
    const [sx, sz] = STOPS[this.idx];
    this.startRing.setVisible(false);
    this.targetRing.set(sx, 0.06, sz, 2.6 + Math.sin(this.game.time * 5) * 0.3);
    this.targetRing.setColor(this.compromised ? 0xff5a3c : 0xffd23f);
    this.targetRing.setVisible(true);
    this.blip.x = sx; this.blip.z = sz;
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead && Math.hypot(p.x - sx, p.z - sz) < 6 && interact?.offer) {
      const i = this.idx;
      interact.offer({
        id: `jewellery-vault-${i}`, x: sx, y: 1, z: sz, r: 6, priority: 8, hold: HOLD_S, vehicleOk: true,
        label: `Crack vault box ${i + 1} of 4 - +${PAY.petty} dollars (guard close = half)`,
        act: () => this.crackVault(i),
      });
    }
    const mins = Math.floor(this.timeLeft / 60), secs = Math.ceil(this.timeLeft % 60);
    const guardD = this.guard ? Math.round(Math.hypot(this.guard.position.x - sx, this.guard.position.z - sz)) : -1;
    this.setHud(`JEWELLERY VAULT ${this.idx + 1}/4   ${mins}:${String(secs).padStart(2, '0')} left   guard ${guardD >= 0 ? guardD + 'm' : 'gone'}${this.compromised ? ' - COMPROMISED' : ' - CLEAN'}`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase === 'active') { this.phase = 'idle'; this.cleanupVans(); }
    this.startRing.remove(); this.targetRing.remove(); this.vaults.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.geos = [];
    this.hud?.remove();
    delete (this.game as any).jewelleryVanChase;
  }
}
