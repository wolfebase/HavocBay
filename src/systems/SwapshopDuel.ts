/**
 * S1925 - Swapshop Duel: change cars, keep the race.
 * The fun is a race where the cars swap - every 20 s you and the rival trade
 * cars mid-corner, so the straight king is sluggish on the bend and you must
 * pick the right line for the car you just received, not the one you left.
 * Grid loop around (-41, 82): east on z=82, north on x=82, west on z=0,
 * south on x=-82, back to the finish. Survive 3 swaps, beat the rival home
 * in 4 minutes, bank PAY.gig. A fast swap (> 8 m/s) costs 10 s; a fast
 * collision with the rival costs 10 heat. Hours 12:00-20:00.
 * Two real cars (game.spawnVehicle): 'race' (straight king) and 'suv-luxury'
 * (steady AWD). Swap = re-spawn both cars at their captured positions with
 * the kinds traded, then re-seat the player. One cone batch, one blip.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -41, CZ = 82;              // race crossing; rest front is 12 m north of z=82 (FRONT_Z)
const FRONT_Z = CZ - 12;              // pavement front: SWAP sign + 2.5 m ring only at rest
const NEAR = 300, OPEN_H = 12, CLOSE_H = 20;
const RUN_S = 240, SWAP_EVERY = 20, NEED_SWAPS = 3, CP_R = 14, FAST = 8;
const KIND_A = 'race', KIND_B = 'suv-luxury';
const COL_A = 0xffd23f, COL_B = 0x2fd8ff;
const WPS: { x: number; z: number }[] = [
  { x: 0, z: 82 }, { x: 82, z: 82 }, { x: 82, z: 0 }, { x: 0, z: 0 },
  { x: -82, z: 0 }, { x: -82, z: 82 }, { x: -41, z: 82 },
]; // last = finish (start line)
const _m = new THREE.Matrix4();

function carName(kind: string) { return VEHICLE_SPECS[kind]?.name ?? kind; }
function carKind(kind: string) { return kind in VEHICLE_SPECS ? kind : 'sedan'; }

export class SwapshopDuel implements System {
  static anchor = { x: -82, z: 82, r: 140 };
  private group = new THREE.Group();
  private arch: THREE.Object3D | null = null;
  private ring!: InstHandle;
  private startRing!: InstHandle;
  private cones: ReturnType<typeof inst.batch> | null = null;
  private blip: Blip = { x: CX, z: CZ - 12, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = 0;
  private swaps = 0;
  private nextSwap = SWAP_EVERY;
  private swapAcc = 0;
  private playerIdx = 0;
  private rivalIdx = 0;
  private playerCar: Vehicle | null = null;
  private rivalCar: Vehicle | null = null;
  private playerKind = KIND_A;
  private rivalKind = KIND_B;
  private collideCd = 0;
  private races = 0;
  private wins = 0;

  constructor(private game: Game) {
    (game as any).swapshopDuel = this;
    this.group.name = 'swapshop-duel';
    game.gfx.scene.add(this.group);
    // Arch over the crossing: run only, hidden at rest.
    this.arch = props.add(this.group, 'gantrywide', { x: CX, z: CZ, rotY: Math.PI / 2, text: 'SWAPSHOP DUEL', color: 0xffd23f });
    this.arch.userData.noBatch = true;
    this.arch.visible = false;
    // At rest: only a SWAP sign + one 2.5 m ring, 12 m north of z=82 on the pavement.
    props.add(this.group, 'sign', { x: CX, z: FRONT_Z, text: 'SWAP', color: 0xffd23f });
    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 4, color: 0x3cdc5a, owner: this.group }); // run checkpoint ring
    this.startRing = inst.add('ring', { x: CX, y: 0.05, z: FRONT_Z, scale: 1.25, color: 0xffd23f, owner: this.group }); // 2.5 m rest ring
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff7a2e });
    this.cones.visible = false; // run only: on the pavement at the front, never in a lane
    for (let i = 0; i < 8; i++) { _m.makeTranslation(CX - 8.5 + i * 2.4, 0, FRONT_Z); this.cones.setMatrixAt(i, _m); this.cones.setColorAt(i, new THREE.Color(0xff7a2e)); }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-duel'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'swapshop-duel', name: 'SWAPSHOP DUEL', glyph: 'S', bg: '#b8860b',
        rows: () => [
          { t: 'Swapshop Duel', s: this.active ? `Swaps ${this.swaps}/${NEED_SWAPS} - ${Math.ceil(this.left)}s left` : `12:00-20:00, cars swap every 20 s, finish pays ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a duel', s: this.active ? 'Duel live' : 'Grid loop, 2 cars', act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }
  debug() { return { active: this.active, visible: this.group.visible, swaps: this.swaps, timeLeft: Math.max(0, Math.ceil(this.left)), races: this.races, wins: this.wins, open: this.open(), x: CX, z: CZ }; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private spawn(kind: string, x: number, z: number, yaw: number, color: number): Vehicle | null {
    try { return this.game.spawnVehicle(carKind(kind), new THREE.Vector3(x, 0.9, z), yaw, color); }
    catch (e) { console.warn('swapshop spawn failed', e); return null; }
  }

  start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    if (this.cones) this.cones.visible = true;
    if (this.game.player.vehicle) { try { this.game.player.exit(); } catch { /* already out */ } }
    this.playerKind = KIND_A; this.rivalKind = KIND_B;
    this.playerCar = this.spawn(this.playerKind, -52, CZ, Math.PI / 2, COL_A);
    this.rivalCar = this.spawn(this.rivalKind, -46, CZ, Math.PI / 2, COL_B);
    if (!this.playerCar) { this.game.hud.toast('SWAPSHOP DUEL', 'No race car available right now'); if (this.cones) this.cones.visible = false; return; }
    if (this.rivalCar) this.rivalCar.driver = 'ai';
    try { this.game.player.enter(this.playerCar); } catch { /* seated elsewhere */ }
    this.active = true; this.races++;
    if (this.arch) this.arch.visible = true;
    this.left = RUN_S; this.swaps = 0; this.nextSwap = SWAP_EVERY; this.swapAcc = 0;
    this.playerIdx = 0; this.rivalIdx = 0; this.collideCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'swapshop-duel', text: 'Beat the rival through 3 car swaps' });
    this.game.hud.toast('SWAPSHOP DUEL', `You drive the ${carName(KIND_A)} - cars swap every ${SWAP_EVERY} s`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop() { if (this.active) this.end(false, 'Duel called off'); }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.arch) this.arch.visible = false;
    const p = this.game.player;
    if (p.vehicle === this.playerCar) { try { p.exit(); } catch { /* already out */ } }
    for (const c of [this.playerCar, this.rivalCar]) {
      if (c && !c.destroyed && p.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.playerCar = null; this.rivalCar = null;
    if (this.cones) this.cones.visible = false;
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'swapshop duel win' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'swapshop-duel', text: 'Swapshop duel won' });
      this.game.hud.toast('DUEL WON!', `${why} - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'swapshop-duel', text: why });
      this.game.hud.toast('DUEL OVER', why);
    }
    this.setHud('');
  }

  private doSwap() {
    const pc = this.playerCar, rc = this.rivalCar;
    if (!pc || pc.destroyed) return;
    const pp = pc.position, rp = rc && !rc.destroyed ? rc.position : null;
    const pyaw = pc.yaw, ryaw = rp ? rc!.yaw : pyaw;
    const fast = Math.abs(pc.speed) > FAST;
    const newPlayer = this.playerKind, newRival = this.rivalKind;
    if (this.game.player.vehicle === pc) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!pc.destroyed) { try { this.game.removeVehicle(pc); } catch { /* gone */ } }
    if (rc && !rc.destroyed) { try { this.game.removeVehicle(rc); } catch { /* gone */ } }
    this.playerCar = this.spawn(newRival, pp.x, pp.z, pyaw, newRival === KIND_A ? COL_A : COL_B);
    this.rivalCar = rp ? this.spawn(newPlayer, rp.x, rp.z, ryaw, newPlayer === KIND_A ? COL_A : COL_B) : null;
    this.playerKind = newRival; this.rivalKind = newPlayer;
    if (!this.playerCar) { this.end(false, 'Your car vanished mid-swap'); return; }
    if (this.rivalCar) this.rivalCar.driver = 'ai';
    try { this.game.player.enter(this.playerCar); } catch { /* re-seat failed */ }
    this.swaps++;
    if (fast) {
      this.left -= 10;
      this.game.hud.toast('FAST SWAP!', `-${10} s - swap under ${FAST} m/s next time`);
    } else this.game.hud.toast(`SWAP ${this.swaps}/${NEED_SWAPS}!`, `You now drive the ${carName(this.playerKind)}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private steerRival() {
    const v = this.rivalCar; if (!v || v.destroyed) return;
    const t = WPS[this.rivalIdx]; if (!t) return;
    const dx = t.x - v.position.x, dz = t.z - v.position.z;
    if (Math.hypot(dx, dz) < CP_R) { this.advanceRival(); return; }
    const off = Math.atan2(dx, dz) - v.yaw;
    const err = Math.atan2(Math.sin(off), Math.cos(off));
    v.input.steer = THREE.MathUtils.clamp(-err * 1.6, -1, 1);
    const want = (VEHICLE_SPECS[v.kind]?.topSpeed ?? 50) * 0.52;
    v.input.throttle = Math.abs(err) > 1.1 ? 0.25 : THREE.MathUtils.clamp((want - v.speed) * 0.45, 0, 1);
    v.input.handbrake = false;
  }

  private advanceRival() {
    if (this.rivalIdx >= WPS.length - 1) {
      if (this.swaps >= NEED_SWAPS) this.end(false, 'The rival took the finish first');
      else this.rivalIdx = 0;
    } else this.rivalIdx++;
  }

  private advancePlayer() {
    if (this.playerIdx >= WPS.length - 1) {
      if (this.swaps >= NEED_SWAPS) this.end(true, `Finish with ${this.swaps} swaps`);
      else { this.playerIdx = 0; this.game.hud.toast('NOT YET', `Finish needs ${NEED_SWAPS} swaps - ${this.swaps} done, keep driving`); }
    } else this.playerIdx++;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const g = this.game, cam = g.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); this.startRing.setVisible(false); if (this.cones) this.cones.visible = false; return; }
    if (!this.active) {
      if (this.cones) this.cones.visible = false;
      this.startRing.setVisible(camNear);
      this.blip.x = CX; this.blip.z = FRONT_Z; this.blip.color = this.open() ? '#ffd23f' : '#8a8f96'; this.blip.size = 8;
      g.frameBlips.push(this.blip);
      const p = g.player.position;
      if (this.open() && !g.dead && Math.hypot(p.x - CX, p.z - FRONT_Z) < 9) {
        (g as any).interact?.offer({
          id: 'swapshop-duel-start', x: CX, y: 1, z: FRONT_Z, r: 9, priority: 3, vehicleOk: true,
          label: `Start a Swapshop Duel - 3 swaps, finish pays ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(this.open() ? `SWAPSHOP DUEL - cars swap every ${SWAP_EVERY}s, finish ${PAY.gig} dollars - ${this.races ? `${this.wins}/${this.races} won` : 'first duel free'}` : `SWAPSHOP DUEL CLOSED - back ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.startRing.setVisible(false);
    this.left -= dt;
    if (this.left <= 0) { this.end(false, `Out of time after ${this.swaps} swaps`); return; }
    const pc = this.playerCar;
    if (!pc || pc.destroyed || g.player.vehicle !== pc) { this.end(false, 'You left the race car'); return; }
    // swap clock: 1 Hz check
    this.swapAcc += dt;
    if (this.swapAcc >= 1) { this.swapAcc = 0; this.nextSwap -= 1; if (this.nextSwap <= 0) { this.nextSwap = SWAP_EVERY; this.doSwap(); if (!this.active) return; } }
    this.steerRival();
    if (!this.active) return;
    // player checkpoint
    const t = WPS[this.playerIdx];
    this.ring.set(t.x, 0.05, t.z, CP_R + Math.sin(g.time * 4) * 0.6);
    this.ring.setVisible(true);
    this.blip.x = t.x; this.blip.z = t.z; this.blip.color = this.playerIdx >= WPS.length - 1 ? '#3cdc5a' : '#ffd23f'; this.blip.size = 10;
    g.frameBlips.push(this.blip);
    if (Math.hypot(pc.position.x - t.x, pc.position.z - t.z) < CP_R) this.advancePlayer();
    if (!this.active) return;
    // fast collision with the rival costs heat
    this.collideCd -= dt;
    const rc = this.rivalCar;
    if (rc && !rc.destroyed && this.collideCd <= 0 && Math.abs(pc.speed) > FAST
      && Math.hypot(pc.position.x - rc.position.x, pc.position.z - rc.position.z) < 4.5) {
      this.collideCd = 3;
      try { g.wanted?.addHeat(10); } catch { /* heat optional */ }
      g.hud.toast('RIVAL SMASH!', `+10 heat - ${Math.abs(pc.speed).toFixed(0)} m/s into the rival`);
    }
    const dist = Math.round(Math.hypot(pc.position.x - t.x, pc.position.z - t.z));
    this.setHud(`SWAP ${Math.min(NEED_SWAPS, this.swaps + 1)}/${NEED_SWAPS} - ${Math.ceil(this.left)}s - ${dist}m - ${carName(this.playerKind).toUpperCase()} - ${Math.abs(pc.speed).toFixed(0)} m/s`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.game.player.vehicle === this.playerCar) { try { this.game.player.exit(); } catch { /* already out */ } }
    for (const c of [this.playerCar, this.rivalCar]) {
      if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
    }
    this.playerCar = this.rivalCar = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    try { this.startRing.remove(); } catch { /* already gone */ }
    try { this.cones?.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry?.userData?.shared !== true) m.geometry?.dispose?.(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).swapshopDuel;
  }
}
