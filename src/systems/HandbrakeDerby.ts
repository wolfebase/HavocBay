/**
 * S1360 Handbrake Derby - a real drift derby.
 * At (-82, -287), 11:00-19:00, in a car: slide around the cone line and
 * build a pot - the longer and wilder the slide, the fatter it gets.
 * One kiss of a cone or a car wipes the pot. Drive through a blipped gate
 * still sliding (pot >= 20) to bank it; bank all 4 gates to win.
 * No holds, no cone-reset clock, no rival fines. Drift feel follows
 * Stunts.ts: Vehicle.slip > 0.5 while fast, handbrake kills rear grip.
 * Perf: one inst cone batch, at most 2 cars (player + rival), one blip,
 * early-out far / outside hours / on foot.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from '../systems/Bank';
import type { Vehicle } from '../entities/Vehicle';

const CX = -82, CZ = -287;
const SX = -65, SZ = -287; // start line on the pavement, 17 m off street x=-82
const NEAR = 280;
const GATE_R = 6.5;    // crossing radius
const START_R = 7;
const MIN_BANK = 20;    // pot needed for a gate to pay
const DRIFT_KMH = 25;
const CONE_KISS_R = 1.1;
const EXIT_R = 180;
const OPEN_H = 11, CLOSE_H = 19;
const COOLDOWN = 20;
const WIPE_SEV = 50;    // force / mass: one kiss is enough

// 4 gates around an ellipse loop, in order.
const GATES: readonly (readonly [number, number])[] = [
  [CX + 32, CZ - 22], [CX - 32, CZ - 22], [CX - 32, CZ + 22], [CX + 32, CZ + 22],
];
// Rival waypoints: ellipse, denser on the straights.
const LOOP: readonly (readonly [number, number])[] = [
  [CX + 38, CZ], [CX + 32, CZ - 22], [CX, CZ - 28], [CX - 32, CZ - 22],
  [CX - 38, CZ], [CX - 32, CZ + 22], [CX, CZ + 28], [CX + 32, CZ + 22],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); return tint(g, hex);
}
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10): THREE.BufferGeometry {
  const g = flat(new THREE.CylinderGeometry(rt, rb, h, seg)); g.translate(x, y, z); return tint(g, hex);
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class HandbrakeDerby implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private ring: InstHandle;
  private startRing: InstHandle;
  private cones!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;          // gates banked
  private pot = 0;           // unbanked drift pot
  private mult = 1;
  private runTotal = 0;
  private best = 0;          // best single bank, remembered
  private wipeCd = 0;
  private hintCd = 0;
  private conePos: { x: number; z: number }[] = [];
  private rival: Vehicle | null = null;
  private rivalWp = 0;
  private rivalLaps = 0;
  private rivalPrevWp = 0;
  private cooldown = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).handbrakeDerby = this;
    this.loadBest();
    this.group.name = 'handbrake-derby';
    this.dynGroup.name = 'handbrake-derby-dyn';
    this.dynGroup.visible = false;
    this.buildKit();
    this.buildCones();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 5, color: 0xffd23f, owner: this.dynGroup, visible: false });
    this.startRing = inst.add('ring', { x: SX, y: 0.06, z: SZ, scale: 4, color: 0x3cdc5a, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('impact', (e) => {
      if (this.disposed || this.state !== 'active' || e.vehicle !== this.game.player.vehicle) return;
      if (e.force / Math.max(1, e.vehicle.spec.mass) > WIPE_SEV) this.wipePot('CRASHED', 'The pot is gone - slide, do not smash');
    });
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible || this.dynGroup.visible,
      state: this.state, banked: this.idx, pot: Math.round(this.pot), mult: Number(this.mult.toFixed(1)),
      runTotal: this.runTotal, best: this.best, hoursOpen: this.hoursOpen(),
      rival: !!this.rival, rivalLaps: this.rivalLaps, cooldown: Math.ceil(this.cooldown),
    };
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city?.heightAt?.(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private loadBest() {
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-handbrake-derby') ?? '{}').best) || 0; } catch { this.best = 0; }
  }
  private saveBest() {
    try { localStorage.setItem('havocbay-handbrake-derby', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const gy = this.ground(CX, CZ);
    parts.push(box(84, 0.08, 64, CX, gy + 0.04, CZ, 0x3d4148)); // asphalt pad
    parts.push(box(84, 0.05, 1.2, CX, gy + 0.1, CZ - 31.4, 0xd8d8d8));
    parts.push(box(84, 0.05, 1.2, CX, gy + 0.1, CZ + 31.4, 0xd8d8d8));
    parts.push(box(1.2, 0.05, 64, CX - 41.4, gy + 0.1, CZ, 0xd8d8d8));
    parts.push(box(1.2, 0.05, 64, CX + 41.4, gy + 0.1, CZ, 0xd8d8d8));
    // Start gantry at the show spot.
    const sy = this.ground(SX, SZ);
    parts.push(box(0.5, 4.4, 0.5, SX - 5, sy + 2.2, SZ, 0x2e3438));
    parts.push(box(0.5, 4.4, 0.5, SX + 5, sy + 2.2, SZ, 0x2e3438));
    parts.push(box(11, 1.1, 0.5, SX, sy + 4.6, SZ, 0xffd23f));
    parts.push(box(10, 0.25, 0.55, SX, sy + 4.05, SZ, 0x222222));
    // Tyre stacks flanking each gate.
    for (const [gx, gz] of GATES) {
      const y = this.ground(gx, gz);
      for (const dx of [-8.5, 8.5]) {
        parts.push(cyl(0.55, 0.55, 0.4, gx + dx, y + 0.2, gz, 0x22262b));
        parts.push(cyl(0.5, 0.5, 0.4, gx + dx, y + 0.6, gz, 0x33383e));
        parts.push(cyl(0.45, 0.45, 0.4, gx + dx, y + 1.0, gz, 0xff6a1a));
      }
    }
    // Centre podium under the start gantry, off the street.
    const cy = this.ground(SX, CZ);
    parts.push(cyl(2.2, 2.6, 0.6, SX, cy + 0.3, CZ, 0x8a8f96));
    parts.push(cyl(1.2, 1.2, 0.9, SX, cy + 1.05, CZ, 0xffd23f));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildCones() {
    this.cones = inst.batch(prop('coneUnit'), 16, {
      owner: this.dynGroup, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xff6a1a,
    });
    let i = 0;
    for (const [gx, gz] of GATES) {
      const y = this.ground(gx, gz);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + Math.PI / 8;
        const x = gx + Math.cos(a) * 7.5, z = gz + Math.sin(a) * 7.5;
        _m.makeTranslation(x, y, z);
        this.cones.setMatrixAt(i, _m);
        this.cones.setColorAt(i, _c.setHex(0xff6a1a));
        this.conePos.push({ x, z });
        i++;
      }
    }
    this.cones.visible = true;
    this.dynGroup.visible = false; // batch handles hide via owner visibility
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('DERBY CLOSED', `Handbrake derbies run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const pv = this.game.player?.vehicle;
    if (!pv || pv.destroyed) { this.game.hud.toast('NEED A CAR', 'Jump in a car on the start line to race'); return; }
    this.idx = 0; this.pot = 0; this.mult = 1; this.runTotal = 0;
    this.wipeCd = 0; this.hintCd = 0; this.rivalLaps = 0; this.rivalWp = 0; this.rivalPrevWp = 0;
    this.state = 'active';
    this.dynGroup.visible = true;
    this.cones.visible = true;
    this.markGate();
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'handbrake-derby', text: 'Slide to build the pot - bank it drifting through each gate' });
    this.game.hud.toast('DRIFT DERBY', 'Slide to build the pot, bank it through the gate still sliding - 4 gates');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnRival() {
    if (this.rival) return;
    try {
      const v = this.game.spawnVehicle('muscle', new THREE.Vector3(CX + 38, 0.9, CZ), -Math.PI / 2, 0x2a6fd8);
      v.driver = 'ai'; v.input.handbrake = false;
      this.rival = v;
    } catch { this.rival = null; /* rival-less run still works */ }
  }

  private markGate() {
    const [gx, gz] = GATES[this.idx];
    this.ring.set(gx, this.ground(gx, gz) + 0.06, gz, 5.5);
    this.ring.setVisible(true);
    this.blip.x = gx; this.blip.z = gz;
    for (let i = 0; i < 16; i++) this.cones.setColorAt(i, _c.setHex(i >= this.idx * 4 && i < this.idx * 4 + 4 ? 0xffd23f : 0xff6a1a));
  }

  private wipePot(big: string, small: string) {
    if (this.wipeCd > 0) return;
    this.wipeCd = 1;
    if (this.pot > 20) this.game.hud.toast(big, `${Math.round(this.pot)} dollars gone - ${small}`);
    this.pot = 0; this.mult = 1;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private bankGate() {
    if (this.state !== 'active' || this.idx >= GATES.length) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.slip <= 0.5 || v.speedKmh < DRIFT_KMH || this.pot < MIN_BANK) return;
    const amount = Math.round(this.pot);
    this.idx++;
    this.runTotal += amount;
    if (amount > this.best) { this.best = amount; this.saveBest(); }
    this.pot = 0; this.mult = 1;
    this.game.bus.emit('cash', { amount, reason: 'handbrake derby gate bank' });
    this.game.hud.toast(`GATE ${this.idx}/4 BANKED`, `+${amount} dollars${amount >= this.best && amount > 0 ? ' - new best bank!' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= GATES.length) this.finish(true);
    else this.markGate();
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'handbrake derby complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'handbrake-derby' });
      this.game.hud.toast('DERBY WON', `4 drift banks, ${this.runTotal} dollars banked - bonus +${PAY.big} dollars`);
    } else {
      if (this.runTotal > 0 || this.idx > 0) this.game.bus.emit('mission', { kind: 'abandon', id: 'handbrake-derby' });
      else this.game.bus.emit('mission', { kind: 'fail', id: 'handbrake-derby' });
      this.game.hud.toast('DERBY OVER', why || 'Run over');
    }
    this.pot = 0; this.mult = 1;
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    this.dynGroup.visible = false;
    this.ring.setVisible(false);
    this.clearRival();
  }

  private clearRival() {
    const r = this.rival;
    this.rival = null;
    if (r && !r.destroyed && this.game.player.vehicle !== r) {
      try { r.input.throttle = 0; r.input.steer = 0; r.input.handbrake = true; this.game.removeVehicle(r); } catch { /* gone */ }
    }
  }

  private driveRival() {
    const r = this.rival;
    if (!r || r.destroyed) { this.rival = null; return; }
    const [tx, tz] = LOOP[this.rivalWp];
    const dx = tx - r.position.x, dz = tz - r.position.z;
    if (dx * dx + dz * dz < 16) {
      this.rivalPrevWp = this.rivalWp;
      this.rivalWp = (this.rivalWp + 1) % LOOP.length;
      if (this.rivalWp === 0 && this.rivalPrevWp === LOOP.length - 1) this.rivalLaps++;
    }
    const desired = Math.atan2(dx, dz);
    let diff = desired - r.yaw;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;
    r.input.steer = Math.max(-1, Math.min(1, -diff * 1.6));
    r.input.throttle = Math.abs(diff) > 2 ? -0.4 : 0.55;
    r.input.handbrake = false;
  }

  private updateActive(dt: number) {
    if (this.wipeCd > 0) this.wipeCd -= dt;
    if (this.hintCd > 0) this.hintCd -= dt;
    const [gx, gz] = GATES[this.idx];
    this.blip.x = gx; this.blip.z = gz;
    this.game.frameBlips.push(this.blip);
    const pv = this.game.player?.vehicle;
    if (!pv || pv.destroyed) { this.finish(false, 'You left the car'); return; }
    if ((pv.position.x - CX) ** 2 + (pv.position.z - CZ) ** 2 > EXIT_R * EXIT_R) { this.finish(false, 'Left the derby grounds - banked cash stays'); return; }

    const drifting = pv.slip > 0.5 && pv.speedKmh > DRIFT_KMH;
    if (drifting) {
      this.mult = Math.min(5, this.mult + dt * 0.6);
      this.pot += dt * (4 + pv.speedKmh * 0.1) * this.mult;
    } else {
      this.mult = Math.max(1, this.mult - dt * 1.2);
    }

    // Cone kiss: clipping a cone while moving wipes the pot.
    if (this.wipeCd <= 0 && pv.speedKmh > 10) {
      for (const c of this.conePos) {
        if ((pv.position.x - c.x) ** 2 + (pv.position.z - c.z) ** 2 < CONE_KISS_R * CONE_KISS_R) { this.wipePot('CONE KISS', 'Slide around the cones, not through them'); break; }
      }
    }

    this.driveRival();

    // Bank by crossing the gate still sliding.
    const inGate = (pv.position.x - gx) ** 2 + (pv.position.z - gz) ** 2 < GATE_R * GATE_R;
    if (inGate) {
      if (drifting && this.pot >= MIN_BANK) this.bankGate();
      else if (this.hintCd <= 0) {
        this.hintCd = 3;
        this.game.hud.toast('NOT BANKED', drifting ? `Build the pot to ${MIN_BANK} dollars first` : 'Slide through the gate - drift banks it');
      }
      const inter = (this.game as any).interact;
      if (inter && drifting && this.pot >= MIN_BANK) {
        inter.offer({
          id: 'handbrake-derby-bank', x: gx, y: 1, z: gz, r: GATE_R, priority: 8, vehicleOk: true,
          label: `Bank drift pot - ${Math.round(this.pot)} dollars x${this.mult.toFixed(1)}`, act: () => this.bankGate(),
        });
      }
    }
    this.setHud(`DRIFT DERBY gate ${this.idx + 1}/4 - pot ${Math.round(this.pot)} dollars x${this.mult.toFixed(1)} - banked ${this.runTotal} - best ${this.best}${drifting ? ' - SLIDING!' : ''}`);
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    this.group.visible = !camFar;
    if (this.state === 'active') {
      if (!this.game.player.vehicle) { this.finish(false, 'You left the car'); return; }
      this.updateActive(dt);
      if (camFar) this.setHud('');
      return;
    }
    if (camFar) { this.setHud(''); return; }
    if (this.cooldown > 0) { this.setHud(`HANDBRAKE DERBY - next derby in ${Math.ceil(this.cooldown)}s${this.best ? ` - best bank ${this.best} dollars` : ''}`); return; }
    if (!this.hoursOpen()) {
      this.setHud(`HANDBRAKE DERBY ${OPEN_H}:00-${CLOSE_H}:00 - slide 4 gates, finish ${PAY.big} dollars${this.best ? ` - best bank ${this.best}` : ''}`);
      return;
    }
    if (Math.hypot(p.x - SX, p.z - SZ) < 150) this.game.frameBlips.push(this.blip);
    this.setHud(`HANDBRAKE DERBY - drive to the start line, slide 4 gates, finish ${PAY.big} dollars${this.best ? ` - best bank ${this.best}` : ''}`);
    const inter = (this.game as any).interact;
    if (inter && this.game.player.vehicle && !this.game.player.vehicle.destroyed
        && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < START_R * START_R) {
      inter.offer({
        id: 'handbrake-derby-start', x: SX, y: 1, z: SZ, r: START_R, priority: 6, vehicleOk: true,
        label: `Start drift derby - slide 4 gates, finish ${PAY.big} dollars`, act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.clearRival();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    this.ring.remove();
    this.startRing.remove();
    this.cones?.dispose();
    this.hud?.remove();
    delete (this.game as any).handbrakeDerby;
  }
}
