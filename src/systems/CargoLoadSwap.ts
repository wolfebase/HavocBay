/**
 * S975 Cargo Load Swap Heist - right truck, wrong cargo.
 * At the (-287, 164) yard, 10:00-18:00, start a 4-minute swap: 4 blipped
 * loads in order, hold 1.5 s at each to swap it onto the parked lorry
 * (PAY.petty each, half if the rival lorry is within 25 m). A guard ped
 * patrols the yard - getting spotted within 4 m costs 10 s. Finish all
 * four and bank PAY.big. If ConvoyCutoff is running, the rival lorry is
 * treated as part of that convoy pressure (polled via `?.`).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';import { prop } from '../render/PropInst';

import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -287, CZ = 164;
const NEAR = 400;
const DURATION = 240;
const HOLD_S = 1.5;
const SWAP_R = 5;
const START_R = 7;
const RIVAL_HALF_R = 25;
const SPOT_R = 4;
const SPOT_COST = 10;
const OPEN_H = 10, CLOSE_H = 18;
const COOLDOWN = 30;

const LOADS: readonly (readonly [number, number])[] = [
  [-287, 164], [-287, 152], [-287, 140], [-287, 128],
];
const LOAD_COLORS = [0xd94f30, 0x2f9e6e, 0x2f6fd8, 0xe3b23a];
const GUARD_WAYPOINTS: readonly (readonly [number, number])[] = [
  [-299, 170], [-275, 170], [-275, 124], [-299, 124],
];

interface ConvoyDebug { active?: boolean; }

export class CargoLoadSwap implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private coneA: InstHandle;
  private coneB: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private crates: THREE.Mesh[] = [];
  private truckCrate!: THREE.Mesh;
  private geos: THREE.BufferGeometry[] = [];
  private targetLorry: Vehicle | null = null;
  private rivalLorry: Vehicle | null = null;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardSpotCd = 0;
  private state: 'idle' | 'active' | 'done' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private cooldown = 0;
  private pollT = 0;
  private convoyActive = false;
  private best = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).cargoLoadSwap = this;
    this.group.name = 'cargo-load-swap';
    this.dynGroup.name = 'cargo-load-swap-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildCrates();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd23f, owner: this.dynGroup, visible: false });
    this.coneA = inst.add(prop('cone'), { x: CX - 4, y: 0, z: CZ + 5, owner: this.dynGroup, visible: false });
    this.coneB = inst.add(prop('cone'), { x: CX + 4, y: 0, z: CZ + 5, owner: this.dynGroup, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    this.loadBest();
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dynGroup.visible,
      state: this.state,
      swapped: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      convoyActive: this.convoyActive,
      best: this.best,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private lorryKind(preferred: string): string {
    for (const k of [preferred, 'truck', 'delivery', 'van']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      if (yaw) g.rotateY(yaw);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(3.4, 0.3, 2.2, CX - 8, 0.15, CZ + 3); // pallet stack base
    add(1.3, 1.1, 1.1, CX - 8.6, 0.85, CZ + 3);
    add(1.3, 1.1, 1.1, CX - 7.2, 0.85, CZ + 3);
    add(1.3, 1.1, 1.1, CX - 8.6, 1.95, CZ + 3);
    add(4.6, 0.3, 0.5, CX + 7, 0.9, CZ + 2, 0.3); // barrier
    add(0.4, 1.1, 0.4, CX + 4.6, 0.55, CZ - 3.4);
    add(0.4, 1.1, 0.4, CX + 9.2, 0.55, CZ - 3.4);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0x9a7434, roughness: 0.8 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.dynGroup.add(mesh);
  }

  private buildCrates() {
    LOADS.forEach(([x, z], i) => {
      const geo = new THREE.BoxGeometry(1.5, 1.2, 1.2);
      this.geos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ color: LOAD_COLORS[i % LOAD_COLORS.length], roughness: 0.7 }));
      m.position.set(x, 0.6, z);
      m.castShadow = false;
      m.visible = false;
      this.dynGroup.add(m);
      this.crates.push(m);
    });
    const tg = new THREE.BoxGeometry(1.6, 1.3, 1.3);
    this.geos.push(tg);
    this.truckCrate = new THREE.Mesh(tg, mats.std({ color: 0xffd23f, roughness: 0.5, emissive: 0x664400 }));
    this.truckCrate.castShadow = false;
    this.truckCrate.visible = false;
    this.dynGroup.add(this.truckCrate);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private pollConvoy() {
    const d = this.game.feature<{ debug?: () => ConvoyDebug }>('ConvoyCutoff')?.debug?.();
    this.convoyActive = d?.active === true;
  }

  private startHeist() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) {
      this.game.hud.toast('YARD CLOSED', `Cargo swaps run ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    this.state = 'active';
    this.idx = 0;
    this.timeLeft = DURATION;
    this.guardSpotCd = 0;
    this.dynGroup.visible = true;
    const kind = this.lorryKind('truck');
    this.targetLorry = this.game.spawnVehicle(kind, new THREE.Vector3(CX, 0.9, CZ + 11), 0, 0x3a7bd5);
    if (this.targetLorry) { this.targetLorry.input.handbrake = true; this.targetLorry.input.throttle = 0; }
    const rivalKind = this.lorryKind('delivery');
    this.rivalLorry = this.game.spawnVehicle(rivalKind, new THREE.Vector3(CX - 22, 0.9, CZ - 10), Math.PI / 2, 0xd84f30);
    if (this.rivalLorry) { this.rivalLorry.driver = 'ai'; this.rivalLorry.input.handbrake = false; }
    this.spawnGuard();
    this.crates.forEach((c) => { c.visible = true; });
    this.truckCrate.visible = false;
    this.markLoad();
    this.game.bus.emit('mission', { kind: 'start', id: 'cargo-load-swap', text: 'Swap 4 cargo loads before the rival lorry beats you' });
    this.game.hud.toast('CARGO SWAP STARTED', this.convoyActive ? 'A convoy is rolling - rival lorry is hunting your loads' : '4 loads to swap - hold to work at each one');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnGuard() {
    if (this.guard) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.31));
      m.object.position.set(GUARD_WAYPOINTS[0][0], 0, GUARD_WAYPOINTS[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.guard = m;
    } catch { this.guard = null; }
  }

  private markLoad() {
    const [x, z] = LOADS[this.idx];
    this.ring.set(x, 0.06, z, 4);
    this.ring.setVisible(true);
    this.coneA.set(x - 3, 0, z - 3, 1); this.coneA.setVisible(true);
    this.coneB.set(x + 3, 0, z + 3, 1); this.coneB.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private swapLoad() {
    if (this.state !== 'active') return;
    const [x, z] = LOADS[this.idx];
    const rival = this.rivalLorry && !this.rivalLorry.destroyed ? this.rivalLorry.position : null;
    const rivalNear = !!rival && Math.hypot(rival.x - x, rival.z - z) < RIVAL_HALF_R;
    const pay = rivalNear ? Math.round(PAY.petty / 2) : PAY.petty;
    this.crates[this.idx].visible = false;
    this.idx++;
    this.game.bus.emit('cash', { amount: pay, reason: 'cargo load swap' });
    this.game.bus.emit('crime', { kind: 'cargo-load-swap', heat: rivalNear ? 20 : 30, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(15);
    if (this.targetLorry) {
      this.truckCrate.visible = true;
      this.truckCrate.position.set(this.targetLorry.position.x, 2.4, this.targetLorry.position.z);
    }
    this.game.hud.toast(`LOAD ${this.idx}/4 SWAPPED`, rivalNear ? `Rival lorry too close - half pay: +${pay} dollars` : `+${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= LOADS.length) this.finish(true);
    else this.markLoad();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'cargo load swap complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'cargo-load-swap' });
      this.game.hud.toast('CARGO SWAPPED', `All 4 loads - bonus +${PAY.big} dollars`);
      if (this.timeLeft > this.best) { this.best = Math.round(this.timeLeft); this.saveBest(); }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cargo-load-swap' });
      this.game.hud.toast('SWAP FAILED', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    for (const v of [this.targetLorry, this.rivalLorry]) {
      if (v && !v.destroyed && this.game.player?.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
    }
    this.targetLorry = null;
    this.rivalLorry = null;
    if (this.guard) {
      this.dynGroup.remove(this.guard.object);
      this.guard = null;
    }
    this.crates.forEach((c) => { c.visible = false; });
    this.truckCrate.visible = false;
    this.dynGroup.visible = false;
    this.ring.setVisible(false); this.coneA.setVisible(false); this.coneB.setVisible(false);
  }

  private steerRival(dt: number) {
    const v = this.rivalLorry;
    if (!v || v.destroyed) return;
    const [tx, tz] = LOADS[this.idx];
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4) { v.input.throttle = 0.1; v.input.steer = 0; v.input.handbrake = false; return; }
    const f = v.forward();
    const crossY = f.z * dx - f.x * dz;
    v.input.steer = THREE.MathUtils.clamp(-crossY * 0.12, -1, 1);
    v.input.throttle = dist < 10 ? 0.4 : Math.abs(crossY) > dist * 0.85 ? 0.3 : 0.75;
    v.input.handbrake = false;
    void dt;
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const [tx, tz] = GUARD_WAYPOINTS[this.guardWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.guardWp = (this.guardWp + 1) % GUARD_WAYPOINTS.length; return; }
    const speed = 1.4;
    o.position.x += (dx / dist) * speed * dt;
    o.position.z += (dz / dist) * speed * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
  }

  private checkGuardSpot() {
    if (!this.guard || this.guardSpotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.guard.object.position.x, p.z - this.guard.object.position.z) < SPOT_R) {
      this.guardSpotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('SPOTTED BY THE GUARD', `-${SPOT_COST} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  private loadBest() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-cargo-swap') ?? '{}').best) || 0; } catch { /* first run */ } }
  private saveBest() { try { localStorage.setItem('havocbay-cargo-swap', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.guardSpotCd > 0) this.guardSpotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) { this.pollT = 0.25; this.pollConvoy(); }

    if (this.state === 'active') {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time - rival lorry took the loads'); return; }
      const cam = this.game.gfx.camera.position;
      const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
      const [lx, lz] = LOADS[this.idx];
      this.setHud(`SWAP ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left${this.hoursOpen() ? '' : ' - YARD NOW CLOSED'}`);
      this.blip.x = lx; this.blip.z = lz;
      this.game.frameBlips.push(this.blip);
      if (!camFar) {
        this.steerRival(dt);
        this.updateGuard(dt);
        this.checkGuardSpot();
        const inter = (this.game as any).interact;
        if (inter && Math.hypot(p.x - lx, p.z - lz) < SWAP_R) {
          inter.offer({
            id: 'cargo-load-swap-load', x: lx, y: 1, z: lz, r: SWAP_R, priority: 8,
            vehicleOk: true, hold: HOLD_S,
            label: `Hold to swap load ${this.idx + 1}/4 - ${PAY.petty} dollars`,
            act: () => this.swapLoad(),
          });
        }
      }
      return;
    }

    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.cooldown > 0 || !this.hoursOpen()) {
      this.setHud(this.hoursOpen() ? `SWAP YARD - restocking (${Math.ceil(this.cooldown)}s)` : `CARGO SWAPS ${OPEN_H}:00-${CLOSE_H}:00`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'cargo-load-swap-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3, vehicleOk: true,
          label: this.hoursOpen() ? 'Swap yard is restocking' : `Cargo swaps ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('YARD CLOSED', `Cargo swaps run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud('CARGO SWAP HEIST - 4 loads, 4 minutes, bank a big payout');
    const inter = (this.game as any).interact;
    if (inter && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'cargo-load-swap-start', x: CX, y: 1, z: CZ, r: START_R, priority: 7, vehicleOk: true,
        label: `Start cargo load swap - 4 loads, ${PAY.big} dollars`,
        act: () => this.startHeist(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove(); this.coneA.remove(); this.coneB.remove();
    this.hud?.remove();
    delete (this.game as any).cargoLoadSwap;
  }
}
