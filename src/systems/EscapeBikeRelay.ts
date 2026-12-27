/**
 * S1249 Escape Bike Relay - three bikes, one getaway.
 * 16:00-22:00 at (-99, -312), on the pavement of street z = -328. An interact offer starts a 4-minute relay:
 * drive 4 blipped checkpoints in order, swapping to the next of 3 staged
 * bikes at each checkpoint by holding 1 s. Each checkpoint pays PAY.petty
 * (double if the leg took under 40 s). A flat tyre every 25 s stops the
 * current bike; swapping mid-flat costs 10 s. A pursuer car follows -
 * caught within 5 m costs 10 s and 50 heat. Finish pays PAY.big.
 * No bike kind exists in VEHICLE_SPECS, so fast sedan-class kinds stand
 * in for the three relay bikes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -99, CZ = -312;
// Start kit on the pavement of street z = -328. Show spot: -84,2,-312,15,-99,2,-312.
const NEAR = 280;
const DURATION = 240;
const FAST_S = 40;
const FLAT_PERIOD = 25;
const FLAT_S = 6;
const PENALTY = 10;
const OPEN_H = 16, CLOSE_H = 22;
const CP_R = 6;
const SWAP_R = 6;
const CATCH_R = 5;
const BIKE_KINDS = ['sports', 'sedan-sports', 'hatchback-sports'];
const BIKE_COLORS = [0xff3344, 0xffd23f, 0x2a8fff];

const CHECKPOINTS: readonly (readonly [number, number])[] = [
  [82, -41],
  [122, -82],
  [42, -122],
  [122, -122],
];

const _f = new THREE.Vector3();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex);
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (g.index) g.toNonIndexed();
  g.translate(x, y, z);
  return tint(g, hex);
}

export class EscapeBikeRelay implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private rings: InstHandle[] = [];
  private startRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3344', size: 9 };
  private bikes: (Vehicle | null)[] = [null, null, null];
  private pursuer: Vehicle | null = null;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private legT = 0;
  private swapPending = false;
  private flatT = 0;
  private flatAcc = 0;
  private secAcc = 0;
  private catchCd = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).escapeBikeRelay = this;
    this.group.name = 'escape-bike-relay';
    this.dyn.name = 'escape-bike-relay-dyn';
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.buildKit();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3344, owner: this.dyn });
    for (const [x, z] of CHECKPOINTS) {
      this.rings.push(inst.add('ring', { x, y: 0.06, z, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false }));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'WIPED OUT'); });
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, checkpoint: this.idx, timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) parts.push(box(0.3, 1.1, 0.3, CX - 6 + i * 4, 0.55, CZ - 5, 0xff3344));
    for (let i = 0; i < 4; i++) parts.push(box(0.3, 1.1, 0.3, CX - 6 + i * 4, 0.55, CZ + 5, 0xffd23f));
    parts.push(box(14, 0.12, 0.4, CX, 0.6, CZ - 5, 0x222222));
    parts.push(box(14, 0.12, 0.4, CX, 0.6, CZ + 5, 0x222222));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.group.add(mesh);
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private kind(i: number): string {
    return BIKE_KINDS[i] in VEHICLE_SPECS ? BIKE_KINDS[i] : 'sedan';
  }

  private spawnBike(i: number, x: number, z: number, tx: number, tz: number): Vehicle | null {
    const yaw = Math.atan2(tx - x, tz - z);
    try {
      const v = this.game.spawnVehicle(this.kind(i), new THREE.Vector3(x, 0.9, z), yaw, BIKE_COLORS[i]);
      v.input.handbrake = true;
      v.input.throttle = 0;
      v.input.steer = 0;
      this.bikes[i] = v;
      return v;
    } catch { return null; }
  }

  private start() {
    if (this.active || this.game.dead) return;
    const first = this.spawnBike(0, CX, CZ + 3, CHECKPOINTS[0][0], CHECKPOINTS[0][1]);
    if (!first) return;
    this.spawnBike(1, CHECKPOINTS[0][0] + 4, CHECKPOINTS[0][1] + 4, CHECKPOINTS[1][0], CHECKPOINTS[1][1]);
    this.spawnBike(2, CHECKPOINTS[1][0] + 4, CHECKPOINTS[1][1] + 4, CHECKPOINTS[2][0], CHECKPOINTS[2][1]);
    try {
      this.pursuer = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(CX - 24, 0.9, CZ + 10), Math.PI / 2, 0xffffff);
      this.pursuer.driver = 'ai';
      this.pursuer.input.handbrake = false;
    } catch { this.pursuer = null; }
    this.active = true;
    this.idx = 0;
    this.timeLeft = DURATION;
    this.legT = 0;
    this.swapPending = false;
    this.flatT = 0;
    this.flatAcc = 0;
    this.catchCd = 0;
    this.startRing.setVisible(false);
    for (let i = 0; i < this.rings.length; i++) this.rings[i].setVisible(i === 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'escape-bike-relay', text: 'Escape Bike Relay: hit the checkpoints, swap bikes' });
    (this.game as any).music?.setMood?.('chase');
    this.game.hud.toast('BIKE RELAY', '4 checkpoints - swap bikes at each one');
  }

  private finishCheckpoint() {
    const fast = this.legT < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'bike relay checkpoint' });
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'escape-bike-relay' });
    this.game.hud.toast(fast ? 'FAST CHECKPOINT' : 'CHECKPOINT', `+${pay} dollars`);
    if (this.idx >= CHECKPOINTS.length - 1) {
      this.end(true, 'clean getaway');
      return;
    }
    this.idx++;
    this.legT = 0;
    this.swapPending = true;
    this.flatT = 0;
    this.flatAcc = 0;
    for (let i = 0; i < this.rings.length; i++) this.rings[i].setVisible(false);
    const [x, z] = CHECKPOINTS[this.idx - 1];
    this.rings[this.idx - 1].set(x, 0.06, z, 3);
    this.rings[this.idx - 1].setColor(0xff3344);
    this.rings[this.idx - 1].setVisible(true);
  }

  private doSwap() {
    const cur = this.idx - 1;
    const next = cur % 3 === 2 ? 0 : cur + 1;
    if (this.flatT > 0) {
      this.timeLeft -= PENALTY;
      this.game.hud.toast('SWAP MID-FLAT', `-${PENALTY} s`);
    }
    const [x, z] = CHECKPOINTS[cur];
    if (next === 0) {
      const old = this.bikes[0];
      if (old && !old.destroyed && this.game.player.vehicle !== old) {
        try { old.input.handbrake = true; this.game.removeVehicle(old); } catch { /* gone */ }
      }
      this.spawnBike(0, x + 4, z + 4, CHECKPOINTS[this.idx][0], CHECKPOINTS[this.idx][1]);
    }
    const target = this.bikes[next];
    if (target && !target.destroyed) {
      target.input.handbrake = false;
      this.swapPending = false;
      this.flatT = 0;
      this.flatAcc = 0;
      this.legT = 0;
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'escape-bike-relay' });
      this.game.hud.toast('BIKE SWAP', `on bike ${next + 1} of 3`);
      const [nx, nz] = CHECKPOINTS[this.idx];
      this.rings[this.idx].set(nx, 0.06, nz, 3);
      this.rings[this.idx].setColor(0xffd23f);
      this.rings[this.idx].setVisible(true);
    } else {
      this.game.hud.toast('NO BIKE STAGED', 'ride on');
    }
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.clearVehicles();
    for (const r of this.rings) r.setVisible(false);
    this.startRing.setVisible(this.open());
    this.setHud('');
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'bike relay getaway' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'escape-bike-relay' });
      this.game.hud.toast('GETAWAY COMPLETE', `+${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'escape-bike-relay' });
      this.game.hud.toast('RELAY FAILED', why);
    }
  }

  private clearVehicles() {
    for (let i = 0; i < this.bikes.length; i++) {
      const v = this.bikes[i];
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
      this.bikes[i] = null;
    }
    if (this.pursuer && !this.pursuer.destroyed && this.game.player.vehicle !== this.pursuer) {
      try { this.pursuer.input.throttle = 0; this.pursuer.input.steer = 0; this.pursuer.input.handbrake = true; this.game.removeVehicle(this.pursuer); } catch { /* gone */ }
    }
    this.pursuer = null;
  }

  private steerPursuer() {
    const v = this.pursuer;
    if (!v || v.destroyed) { this.pursuer = null; return; }
    const pv = this.game.player.vehicle;
    const tx = pv ? pv.position.x : this.game.player.position.x;
    const tz = pv ? pv.position.z : this.game.player.position.z;
    const dx = tx - v.position.x, dz = tz - v.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 4) { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; return; }
    const f = v.forward(_f);
    f.y = 0;
    const ang = Math.atan2(f.z * dx - f.x * dz, f.x * dx + f.z * dz);
    v.input.steer = THREE.MathUtils.clamp(-ang * 2.4, -1, 1);
    v.input.throttle = Math.abs(ang) > 1.9 && dist < 25 ? -0.7 : (Math.abs(ang) > 0.6 && Math.abs(v.speed) > 16 ? 0.1 : 0.85);
    v.input.handbrake = false;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.dyn.visible = near || this.active;
    if (!near && !this.active) return;

    const p = this.game.player;
    const inHours = this.open();

    if (!this.active) {
      this.startRing.setVisible(inHours && near && !this.game.dead);
      if (inHours && !this.game.dead && Math.hypot(p.position.x - CX, p.position.z - CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'escape-bike-relay-start', x: CX, y: 1, z: CZ, r: 7, priority: 3, vehicleOk: true,
          label: `Start Bike Relay - ${PAY.big} dollars getaway`,
          act: () => this.start(),
        });
      }
      if (!inHours) this.setHud(near ? 'Bike Relay 16:00-22:00' : '');
      else this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    this.legT += dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'ran out of time'); return; }

    // 1 Hz flat check: every 25 s the current bike gets a flat.
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      this.flatAcc++;
      if (this.flatAcc >= FLAT_PERIOD && this.flatT <= 0) {
        this.flatAcc = 0;
        this.flatT = FLAT_S;
        this.game.hud.toast('FLAT TYRE', 'bike stops - swap at the next checkpoint');
      }
    }
    if (this.flatT > 0) {
      this.flatT -= dt;
      const pv = p.vehicle;
      if (pv && this.bikes.includes(pv)) { pv.input.throttle = 0; pv.input.steer = 0; pv.input.handbrake = true; }
    }

    // Checkpoint arrival (only when no swap is owed).
    if (!this.swapPending && this.idx < CHECKPOINTS.length) {
      const [x, z] = CHECKPOINTS[this.idx];
      if (Math.hypot(p.position.x - x, p.position.z - z) < CP_R) {
        this.blip.x = x; this.blip.z = z;
        this.finishCheckpoint();
      }
    }

    // Swap offer at the checkpoint just reached.
    if (this.swapPending && this.idx > 0 && this.idx < CHECKPOINTS.length) {
      const [x, z] = CHECKPOINTS[this.idx - 1];
      if (Math.hypot(p.position.x - x, p.position.z - z) < SWAP_R) {
        (this.game as any).interact?.offer({
          id: 'escape-bike-relay-swap', x, y: 1, z, r: SWAP_R, priority: 4, vehicleOk: true, hold: 1,
          label: `Swap to bike ${((this.idx - 1) % 3 === 2 ? 0 : this.idx) + 1} of 3 - hold 1 s`,
          act: () => this.doSwap(),
        });
        this.blip.x = x; this.blip.z = z;
      } else {
        const [nx, nz] = CHECKPOINTS[this.idx];
        this.blip.x = nx; this.blip.z = nz;
      }
    } else if (this.idx < CHECKPOINTS.length) {
      const [x, z] = CHECKPOINTS[this.idx];
      this.blip.x = x; this.blip.z = z;
    }
    this.game.frameBlips.push(this.blip);

    this.steerPursuer();
    if (this.pursuer && !this.pursuer.destroyed && this.catchCd <= 0) {
      const pv = p.vehicle;
      const tx = pv ? pv.position.x : p.position.x;
      const tz = pv ? pv.position.z : p.position.z;
      if (Math.hypot(this.pursuer.position.x - tx, this.pursuer.position.z - tz) < CATCH_R) {
        this.timeLeft -= PENALTY;
        this.catchCd = 10;
        try { this.game.wanted.addHeat(50); } catch { /* heat optional */ }
        this.game.hud.toast('CAUGHT BY PURSUER', `-${PENALTY} s`);
      }
    }

    const cpLabel = this.swapPending ? `SWAP BIKE AT CHECKPOINT ${this.idx}` : `CHECKPOINT ${this.idx + 1} OF 4`;
    this.setHud(`${cpLabel}  ${Math.max(0, Math.ceil(this.timeLeft))}s  ${this.flatT > 0 ? 'FLAT TYRE' : ''}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearVehicles();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.dyn.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing.remove();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).escapeBikeRelay;
  }
}
