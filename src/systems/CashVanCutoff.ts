/**
 * S910 - Cash Van Cutoff. A lone cash van runs the x=82 road from z=-165
 * to z=-41, flanked by at most two escorts. Park your car across the road
 * at the blipped checkpoint (82, -82) while the van is close, it brakes,
 * then hold to crack the door for 2 s while it sits stopped. Cracking pays
 * PAY.job and adds one star of heat; drive away to finish the getaway.
 * If the van slips past the checkpoint, the block failed. When ConvoyEscort
 * is already running its own vans, this waits and spawns nothing.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import type { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 82, CZ = -82;
const SIGN_X = 94, SIGN_Z = -70; // pavement east of x=82, 12 m off both roads
const LANE_X = 79.8;
const START_Z = -165, END_Z = -41;
const BLOCK_RANGE = 35; // van must be this close to the checkpoint to plant
const HOLD_DIST = 18; // van brakes once this close after a plant
const CRACK_HOLD = 2;
const ESCORT_REACT = 7; // s before escorts stop holding and hunt the player
const GETAWAY_S = 20;
const COOLDOWN_S = 15;
const NEAR = 300;

interface ConvoyUnit { v: Vehicle; driver: Driver | null; idx: number; done: boolean; }

export class CashVanCutoff implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private checkpoint = new THREE.Group(); // road gantry: hidden until a run starts
  private ring: InstHandle;
  private van: Vehicle | null = null;
  private units: ConvoyUnit[] = [];
  private phase: 'idle' | 'approach' | 'blocked' | 'crackable' | 'getaway' = 'idle';
  private blockWindow = 0;
  private reactT = 0;
  private getawayT = 0;
  private cooldown = 0;
  private spawnT = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private disposed = false;

  constructor(private game: Game) {
    (game as any).cashVanCutoff = this;
    this.group.name = 'cash-van-cutoff';
    this.game.gfx.scene.add(this.group);
    this.checkpoint.visible = false;
    this.group.add(this.checkpoint);
    this.buildCheckpoint();
    props.add(this.group, 'sign', { x: SIGN_X, z: SIGN_Z, rotY: -Math.PI / 2, text: 'CASH', color: 0xffd23f });
    this.ring = inst.add('ring', { x: SIGN_X, y: 0.06, z: SIGN_Z, scale: 2.4, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false); });
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible && (this.phase !== 'idle' || this.nearPlayer(90)),
      phase: this.phase, van: !!this.van, escorts: this.units.filter((u) => u.v !== this.van).length,
      vanDist: this.van ? Math.round(Math.hypot(this.van.position.x - CX, this.van.position.z - CZ)) : -1,
    };
  }

  busy() { return this.phase === 'blocked' || this.phase === 'crackable' || this.phase === 'getaway'; }

  private nearPlayer(r: number): boolean {
    const p = this.game.player?.position; if (!p) return false;
    return (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  private buildCheckpoint() {
    const pole = new THREE.BoxGeometry(0.4, 3.2, 0.4);
    const bar = new THREE.BoxGeometry(0.5, 0.5, 10);
    const board = new THREE.BoxGeometry(1.6, 1, 0.15);
    const dark = mats.std({ color: 0x232a31, roughness: 0.6, metalness: 0.5 });
    const gold = mats.std({ color: 0xffd23f, roughness: 0.4, metalness: 0.4, emissive: 0xffaa00, emissiveIntensity: 0.35 });
    const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, ry = 0) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry;
      m.castShadow = false; m.receiveShadow = true; this.checkpoint.add(m);
    };
    mk(pole, dark, CX - 4.5, 1.6, CZ);
    mk(pole, dark, CX + 4.5, 1.6, CZ);
    mk(bar, dark, CX, 3, CZ);
    mk(board, gold, CX, 2.3, CZ + 0.4);
    mk(board, gold, CX, 2.3, CZ - 0.4);
  }

  private convoyLive(): boolean {
    try { return this.game.feature<{ debug?: () => { active?: boolean } }>('ConvoyEscort')?.debug?.()?.active === true; }
    catch { return false; }
  }

  private adopt(v: Vehicle, goal: THREE.Vector3, cruise: number): Driver | null {
    try {
      const d = this.game.traffic.adopt(v, 0);
      d.civilian = false; d.cruise = cruise; d.obeySignals = true; d.hold = false; d.goal = goal;
      return d;
    } catch { return null; }
  }

  private startRun() {
    if (this.phase !== 'idle' || this.convoyLive()) return;
    this.phase = 'approach';
    this.checkpoint.visible = true; // gantry stands in the lanes only while the run is on
    this.units = [];
    try {
      const van = this.game.spawnVehicle('van', new THREE.Vector3(LANE_X, 0.9, START_Z), 0, 0x1d2731);
      const cage = new THREE.Mesh(new THREE.BoxGeometry(1.9, 1.1, 4.2), mats.std({ color: 0x11161c, roughness: 0.5, metalness: 0.7 }));
      cage.position.set(0, 2.1, 0.2); cage.castShadow = false; van.mesh.add(cage);
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.35, 4.6), mats.std({ color: 0xffd23f, roughness: 0.5, emissive: 0xffaa00, emissiveIntensity: 0.3 }));
      stripe.position.set(0, 1.15, 0.2); stripe.castShadow = false; van.mesh.add(stripe);
      this.van = van;
      this.units.push({ v: van, driver: this.adopt(van, new THREE.Vector3(LANE_X, 0, END_Z), 9), idx: 0, done: false });
      for (let i = 0; i < 2; i++) {
        const e = this.game.spawnVehicle('sedan', new THREE.Vector3(LANE_X, 0.9, START_Z - 12 - i * 11), 0, i ? 0x59636e : 0x2b343d);
        this.units.push({ v: e, driver: this.adopt(e, new THREE.Vector3(LANE_X, 0, END_Z), 9), idx: 0, done: false });
      }
    } catch { this.endRun(false); return; }
    this.game.hud.toast('CASH VAN LIVE', 'Plant your car across the road at the blip - 82, -82');
    this.game.bus.emit('mission', { kind: 'objective', id: 'cash-van-cutoff', text: 'Block the cash van at 82, -82' });
  }

  private plantBlock() {
    if (this.phase !== 'approach' || !this.van || this.van.destroyed) return;
    const vd = Math.hypot(this.van.position.x - CX, this.van.position.z - CZ);
    if (vd > BLOCK_RANGE || vd < 6) { this.game.hud.toast('TOO FAR', 'The van must be close to the checkpoint'); return; }
    this.phase = 'blocked';
    this.blockWindow = 6;
    this.game.hud.toast('BLOCK SET', 'The van is braking - crack the door before it clears');
  }

  private crackDoor() {
    if (this.phase !== 'crackable' || !this.van || Math.abs(this.van.speed) > 1.5) return;
    this.phase = 'getaway';
    this.getawayT = GETAWAY_S;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'cash-van-door' });
    try { this.game.wanted.addHeat(100); } catch { /* wanted not ready */ }
    this.game.bus.emit('mission', { kind: 'pass', id: 'cash-van-cutoff', text: `Door cracked - +${PAY.job} dollars` });
    this.game.hud.toast('BAGS TAKEN', `+${PAY.job} dollars - drive away, escorts are coming`);
    this.game.bus.emit('mission', { kind: 'objective', id: 'cash-van-cutoff', text: 'Get 30 m from the van' });
  }

  private endRun(ok: boolean) {
    if (this.phase === 'idle') return;
    if (this.phase === 'approach' || this.phase === 'blocked' || this.phase === 'crackable') {
      this.game.hud.toast('CUT-OFF FAILED', this.phase === 'blocked' ? 'The van slipped past the block' : 'The van drove on');
      this.game.bus.emit('mission', { kind: 'fail', id: 'cash-van-cutoff', text: 'Cash van got away' });
    } else if (ok) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'cash-van-getaway' });
      this.game.hud.toast('CLEAN GETAWAY', `+${PAY.petty} dollars bonus`);
    }
    for (const u of this.units) {
      try { if (u.driver) this.game.traffic.release(u.v); } catch { /* already released */ }
      if (!u.v.destroyed && this.game.player.vehicle !== u.v && this.game.vehicles.includes(u.v)) {
        try { this.game.removeVehicle(u.v); } catch { /* gone */ }
      }
    }
    this.units = []; this.van = null; this.phase = 'idle'; this.cooldown = COOLDOWN_S; this.checkpoint.visible = false; this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private updateUnits(dt: number) {
    const ROUTE: readonly (readonly [number, number])[] = [[LANE_X, START_Z], [CX, CZ], [LANE_X, END_Z]];
    for (const u of this.units) {
      if (!u.driver || u.done || u.v.destroyed || u.v.health <= 0) { if (u.driver && !u.done) u.done = true; continue; }
      if (u.idx >= ROUTE.length) { u.driver.hold = true; u.done = true; continue; }
      const d = Math.hypot(u.v.position.x - ROUTE[u.idx][0], u.v.position.z - ROUTE[u.idx][1]);
      if (d < 16 && u.idx < ROUTE.length - 1) { u.idx++; u.driver.goal = new THREE.Vector3(ROUTE[u.idx][0], 0, ROUTE[u.idx][1]); }
    }
    void dt;
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camAnchor = Math.hypot(cam.x - CX, cam.z - CZ);
    if (this.phase === 'idle' && camAnchor > NEAR + 40) { this.group.visible = false; this.ring.setVisible(false); this.setHud(''); return; }
    this.group.visible = true;
    const interact = (this.game as any).interact;
    const p = this.game.player?.position;

    if (this.phase === 'idle') {
      if (this.cooldown > 0) this.cooldown -= dt;
      else if (this.nearPlayer(90) && camAnchor < NEAR) {
        this.spawnT += dt;
        if (this.spawnT > 1.5) { this.spawnT = 0; this.startRun(); }
      } else this.spawnT = 0;
      this.ring.set(SIGN_X, 0.06, SIGN_Z, 2.4);
      this.ring.setVisible(true);
      this.setHud(this.convoyLive() ? 'CONVOY ESCORT LIVE - cash van cutoff waits' : this.cooldown > 0 ? `CASH VAN - next van in ${Math.ceil(this.cooldown)}s` : 'CASH VAN - get within 90 m of 82, -82');
      return;
    }

    const van = this.van;
    if (!van || van.destroyed || !this.game.vehicles.includes(van)) { this.endRun(false); return; }
    const vanD = Math.hypot(van.position.x - CX, van.position.z - CZ);
    if (camAnchor > 500 && Math.hypot(cam.x - van.position.x, cam.z - van.position.z) > 500) return; // paused, far away

    this.updateUnits(dt);
    this.ring.set(CX, 0.06, CZ, 2.7 + Math.sin(this.game.time * 4) * 0.3);
    this.ring.setColor(this.phase === 'approach' ? 0xffd23f : 0xff4444);
    this.ring.setVisible(true);
    this.game.frameBlips.push(this.phase === 'approach' ? this.blip : { x: van.position.x, z: van.position.z, color: '#ff4444', size: 10 });

    if (this.phase === 'approach') {
      if (van.position.z > CZ + 10 || van.position.z < START_Z - 20) { this.endRun(false); return; }
      if (p && interact?.offer && this.game.player.vehicle && Math.abs(this.game.player.vehicle.speed) < 2 && vanD < BLOCK_RANGE && vanD > 6) {
        interact.offer({
          id: 'cash-van-block', x: CX, y: 1, z: CZ, r: 6, priority: 8, vehicleOk: true,
          label: `Plant car across the road - van ${Math.round(vanD)}m - ${PAY.job} dollars`,
          act: () => this.plantBlock(),
        });
      }
      this.setHud(`CASH VAN - ${Math.round(vanD)}m from checkpoint - plant your car across the road`);
      return;
    }

    if (this.phase === 'blocked') {
      this.blockWindow -= dt;
      const vanDriver = this.units[0]?.driver;
      if (vanD < HOLD_DIST && vanDriver) vanDriver.hold = true;
      if (Math.abs(van.speed) < 1) {
        this.phase = 'crackable'; this.reactT = ESCORT_REACT;
        this.game.hud.toast('VAN STOPPED', 'Crack the door - hold for 2 seconds');
      } else if (van.position.z > CZ + 8 || this.blockWindow <= 0) {
        this.endRun(false); return;
      }
      this.setHud(`VAN BRAKING - ${Math.max(0, Math.ceil(this.blockWindow))}s to stop it`);
      return;
    }

    if (this.phase === 'crackable') {
      if (Math.abs(van.speed) > 2.5) { this.phase = 'blocked'; this.blockWindow = 6; }
      else {
        this.reactT -= dt;
      if (this.reactT < -30) { this.endRun(false); return; } // nobody came: the van drives on
        if (this.reactT <= 0) {
          for (const u of this.units.slice(1)) if (u.driver) { u.driver.hold = false; u.driver.cruise = 15; u.driver.goal = this.game.player.position.clone(); }
          this.setHud('ESCORTS HUNTING - crack the door now');
        } else this.setHud(`CRACK THE DOOR - escorts in ${Math.ceil(this.reactT)}s`);
        if (p && interact?.offer && Math.hypot(p.x - van.position.x, p.z - van.position.z) < 7) {
          interact.offer({
            id: 'cash-van-crack', x: van.position.x, y: 1, z: van.position.z, r: 6, priority: 9, hold: CRACK_HOLD, vehicleOk: true,
            label: `Crack the cash van door - +${PAY.job} dollars`,
            act: () => this.crackDoor(),
          });
        }
      }
      return;
    }

    // getaway
    this.getawayT -= dt;
    if (p && Math.hypot(p.x - van.position.x, p.z - van.position.z) > 30) { this.endRun(true); return; }
    if (this.getawayT <= 0) { this.endRun(false); return; }
    this.setHud(`GETAWAY - ${Math.ceil(this.getawayT)}s - put 30 m between you and the van`);
  }

  dispose() {
    this.disposed = true;
    if (this.phase !== 'idle') {
      for (const u of this.units) {
        try { if (u.driver) this.game.traffic.release(u.v); } catch { /* gone */ }
        if (!u.v.destroyed && this.game.player.vehicle !== u.v && this.game.vehicles.includes(u.v)) {
          try { this.game.removeVehicle(u.v); } catch { /* gone */ }
        }
      }
    }
    this.units = []; this.van = null; this.phase = 'idle';
    this.ring.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).cashVanCutoff;
  }
}
