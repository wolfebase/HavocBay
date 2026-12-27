/**
 * S1268 Fugitive Run - drive the fugitive out before the net closes.
 * 18:00-24:00 at (-62, 364). An interact offer (vehicleOk) starts a
 * 4-minute run: drive 4 blipped safehouse hops in order on road
 * intersections, holding 1 s at each to swap cars. Each swap pays
 * PAY.petty (double if the leg took under 40 s). A roadblock sweep
 * every 25 s lasts 6 s: a swap mid-sweep costs 10 s and 50 heat.
 * A pursuer car follows - caught within 5 m costs 10 s. Finish
 * (4th swap) pays PAY.big. game.spawnVehicle and game.wanted were
 * verified, so no scripted-ped fallback is needed. Perf: at most
 * 4 staged cars plus one pursuer, one blip, 1 Hz sweep check,
 * skip outside hours or on foot.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -62, CZ = 364; // open yard beside the street x = -82
const NEAR = 320;
const DURATION = 240;
const FAST_S = 40;
const SWEEP_PERIOD = 25;
const SWEEP_LEN = 6;
const PENALTY = 10;
const CATCH_R = 5;
const ARRIVE_R = 6;
const SWAP_R = 6;
const OPEN_H = 18, CLOSE_H = 24;
// Road intersections (multiples of the 82 m city pitch).
const HOPS: readonly (readonly [number, number])[] = [
  [-82, 328], [0, 328], [0, 410], [-82, 410],
];
const KINDS = ['sedan', 'muscle', 'suv', 'sports'];
const COLORS = [0x8a2be2, 0xd84a1a, 0x2a9ed8, 0xffd23f];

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

export class FugitiveRun implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private startRing: InstHandle;
  private rings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#b266ff', size: 10 };
  private staged: (Vehicle | null)[] = [null, null, null, null];
  private pursuer: Vehicle | null = null;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private legT = 0;
  private swapPending = false;
  private sweepT = 0;
  private sweepAcc = 0;
  private secAcc = 0;
  private catchCd = 0;
  private lostT = 0;
  private swaps = 0;
  private wins = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).fugitiveRun = this;
    this.group.name = 'fugitive-run';
    this.dyn.name = 'fugitive-run-dyn';
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.dyn);
    this.buildKit();
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xb266ff, owner: this.dyn });
    for (const [x, z] of HOPS) {
      this.rings.push(inst.add('ring', { x, y: 0.06, z, scale: 3, color: 0xffd23f, owner: this.dyn, visible: false }));
    }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#d9b3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'WIPED OUT'); });
    this.load();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'fugitive-run', name: 'FUGITIVE', glyph: 'F', bg: '#5b2a9e',
        rows: () => [
          { t: 'Fugitive Run', s: this.active ? `Safehouse ${Math.min(this.idx + 1, 4)}/4 - ${Math.max(0, Math.ceil(this.timeLeft))}s left` : '18:00-24:00, 4 safehouses, finish pays big', c: '#d9b3ff' },
          { t: 'Start a run', s: this.active ? 'Run live' : `Finish pays ${PAY.big} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, hop: this.idx, swaps: this.swaps,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), sweep: this.sweepT > 0,
      staged: this.staged.filter((v) => !!v && !v.destroyed).length,
      pursuer: !!this.pursuer && !this.pursuer.destroyed, wins: this.wins, open: this.open(),
    };
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0.18;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) parts.push(box(0.3, 1.1, 0.3, CX - 6 + i * 4, 0.55, CZ - 5, 0xb266ff));
    for (let i = 0; i < 4; i++) parts.push(box(0.3, 1.1, 0.3, CX - 6 + i * 4, 0.55, CZ + 5, 0xffd23f));
    parts.push(box(14, 0.12, 0.4, CX, 0.6, CZ - 5, 0x1a1a22));
    parts.push(box(14, 0.12, 0.4, CX, 0.6, CZ + 5, 0x1a1a22));
    parts.push(box(10, 2, 0.25, CX, 3.4, CZ - 8, 0x2a1450));
    parts.push(box(10, 0.35, 0.3, CX, 4.6, CZ - 8, 0xb266ff));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private kind(i: number): string {
    return KINDS[i] in VEHICLE_SPECS ? KINDS[i] : 'sedan';
  }

  private spawnStaged(i: number): Vehicle | null {
    const [x, z] = HOPS[i];
    const [tx, tz] = HOPS[Math.min(i + 1, HOPS.length - 1)];
    try {
      const v = this.game.spawnVehicle(this.kind(i), new THREE.Vector3(x + 5, 0.9, z + 5), Math.atan2(tx - (x + 5), tz - (z + 5)), COLORS[i]);
      v.input.handbrake = true; v.input.throttle = 0; v.input.steer = 0;
      this.staged[i] = v;
      return v;
    } catch { return null; }
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!this.open()) { this.game.hud.toast('FUGITIVE RUN CLOSED', 'Runs go 18:00-24:00'); return; }
    if (!this.game.player.vehicle) { this.game.hud.toast('FUGITIVE RUN', 'Get in a car first - drive the fugitive out'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 14) { this.game.hud.toast('FUGITIVE RUN', 'Go to the start ring first'); return; }
    let stagedOk = false;
    for (let i = 0; i < HOPS.length; i++) if (this.spawnStaged(i)) stagedOk = true;
    if (!stagedOk) return;
    try {
      this.pursuer = this.game.spawnVehicle('police' in VEHICLE_SPECS ? 'police' : 'sedan', new THREE.Vector3(CX - 24, 0.9, CZ + 10), Math.PI / 2, 0xffffff);
      this.pursuer.driver = 'ai';
      this.pursuer.input.handbrake = false;
    } catch { this.pursuer = null; }
    this.active = true;
    this.idx = 0; this.timeLeft = DURATION; this.legT = 0;
    this.swapPending = false; this.sweepT = 0; this.sweepAcc = 0; this.secAcc = 0;
    this.catchCd = 0; this.lostT = 0; this.swaps = 0;
    this.startRing.setVisible(false);
    for (let i = 0; i < this.rings.length; i++) this.rings[i].setVisible(i === 0);
    this.game.bus.emit('mission', { kind: 'start', id: 'fugitive-run', text: 'Fugitive Run: 4 safehouse hops, swap cars at each' });
    try { (this.game as any).music?.setMood?.('chase'); } catch { /* optional */ }
    this.game.hud.toast('FUGITIVE RUN!', `4 safehouses - swap cars - finish pays ${PAY.big} dollars`);
  }

  private onArrive() {
    const [x, z] = HOPS[this.idx];
    this.swapPending = true;
    this.rings[this.idx].setColor(0xb266ff);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fugitive-run' });
    this.game.hud.toast(`SAFEHOUSE ${this.idx + 1} REACHED`, 'Hold to work 1 s and swap cars');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private doSwap() {
    if (!this.active || !this.swapPending || this.idx >= HOPS.length) return;
    if (this.sweepT > 0) {
      this.timeLeft -= PENALTY;
      try { this.game.wanted?.addHeat?.(50); } catch { /* heat optional */ }
      this.game.hud.toast('SWAP MID-SWEEP!', `Roadblock sweep - -${PENALTY} s, +50 heat`);
    }
    const fast = this.legT < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `fugitive safehouse swap ${this.idx + 1}` });
    this.game.hud.toast(fast ? 'FAST SWAP' : 'CAR SWAP', `+${pay} dollars${fast ? ' - under 40 s, double' : ''} - get into the staged car`);
    this.swaps++;
    this.swapPending = false;
    this.rings[this.idx].setVisible(false);
    const done = this.idx;
    this.idx++;
    this.legT = 0;
    if (this.idx >= HOPS.length) { this.end(true, `safehouse ${done + 1} swapped`); return; }
    this.rings[this.idx].setVisible(true);
    this.game.bus.emit('mission', { kind: 'checkpoint', id: 'fugitive-run' });
  }

  private end(ok: boolean, _why = '') {
    if (!this.active) return;
    const lost = !this.pursuer || this.pursuer.destroyed || this.lostT > 0 || this.pursuerDist() > 40;
    this.active = false;
    this.clearVehicles();
    for (const r of this.rings) r.setVisible(false);
    this.startRing.setVisible(this.open());
    this.setHud('');
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'fugitive run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'fugitive-run' });
      this.game.hud.toast('FUGITIVE OUT!', `All 4 safehouses - +${PAY.big} dollars${lost ? ' - pursuer lost' : ''}`);
      try { this.game.wanted?.addHeat?.(-25); } catch { /* optional */ }
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'fugitive-run' });
      this.game.hud.toast('FUGITIVE RUN OVER', _why || 'The net closed in');
    }
  }

  private pursuerDist(): number {
    const v = this.pursuer;
    if (!v || v.destroyed) return 9999;
    const pv = this.game.player.vehicle;
    const tx = pv ? pv.position.x : this.game.player.position.x;
    const tz = pv ? pv.position.z : this.game.player.position.z;
    return Math.hypot(v.position.x - tx, v.position.z - tz);
  }

  private clearVehicles() {
    for (let i = 0; i < this.staged.length; i++) {
      const v = this.staged[i];
      if (v && !v.destroyed && this.game.player.vehicle !== v) {
        try { v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true; this.game.removeVehicle(v); } catch { /* gone */ }
      }
      this.staged[i] = null;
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
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-fugitive-run') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-fugitive-run', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.dyn.visible = near || this.active;
    if (!near && !this.active) { this.setHud(''); return; }
    const p = this.game.player;
    const inHours = this.open();

    if (!this.active) {
      this.startRing.setVisible(inHours && near && !this.game.dead);
      if (inHours && !this.game.dead && p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'fugitive-run-start', x: CX, y: 1, z: CZ, r: 7, priority: 4, vehicleOk: true,
          label: `Start Fugitive Run - 4 safehouses, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = inHours ? '#b266ff' : '#888888'; this.blip.size = 9;
      if (near) this.game.frameBlips.push(this.blip);
      this.setHud(near ? (inHours ? `FUGITIVE RUN - 4 safehouses, swaps pay ${PAY.petty} dollars, finish ${PAY.big} dollars - escapes ${this.wins}` : 'Fugitive Run 18:00-24:00') : '');
      return;
    }

    this.timeLeft -= dt;
    this.legT += dt;
    if (this.catchCd > 0) this.catchCd -= dt;
    if (this.sweepT > 0) this.sweepT -= dt;
    if (this.timeLeft <= 0) { this.end(false, `Out of time - safehouse ${Math.min(this.idx + 1, 4)}/4`); return; }
    if (this.game.dead) { this.end(false, 'You went down'); return; }

    // 1 Hz sweep check: every 25 s a roadblock sweep opens for 6 s.
    this.secAcc += dt;
    if (this.secAcc >= 1) {
      this.secAcc = 0;
      this.sweepAcc++;
      if (this.sweepAcc >= SWEEP_PERIOD && this.sweepT <= 0) {
        this.sweepAcc = 0;
        this.sweepT = SWEEP_LEN;
        this.game.hud.toast('ROADBLOCK SWEEP', `Net closing for ${SWEEP_LEN} s - do not swap mid-sweep`);
        try { this.game.wanted?.addHeat?.(25); } catch { /* optional */ }
      }
    }

    // Arrival at the current safehouse (only when no swap is owed).
    if (!this.swapPending && this.idx < HOPS.length) {
      const [x, z] = HOPS[this.idx];
      if (Math.hypot(p.position.x - x, p.position.z - z) < ARRIVE_R) this.onArrive();
    }

    // Swap offer at the safehouse just reached.
    const targetIdx = this.swapPending && this.idx < HOPS.length ? this.idx : (this.idx < HOPS.length ? this.idx : -1);
    if (this.swapPending && this.idx < HOPS.length) {
      const [x, z] = HOPS[this.idx];
      if (Math.hypot(p.position.x - x, p.position.z - z) < SWAP_R) {
        (this.game as any).interact?.offer({
          id: 'fugitive-run-swap', x, y: 1, z, r: SWAP_R, priority: 5, hold: 1, vehicleOk: true,
          label: `Swap cars at safehouse ${this.idx + 1}/4 - hold 1 s${this.sweepT > 0 ? ' (MID-SWEEP: -10 s, +50 heat)' : ''}`,
          act: () => this.doSwap(),
        });
      }
    }
    if (targetIdx >= 0) {
      this.blip.x = HOPS[targetIdx][0]; this.blip.z = HOPS[targetIdx][1];
      this.blip.color = this.sweepT > 0 ? '#ff4040' : this.swapPending ? '#b266ff' : '#ffd23f';
      this.blip.size = 11;
      this.game.frameBlips.push(this.blip);
      this.rings[targetIdx].set(HOPS[targetIdx][0], this.ground(HOPS[targetIdx][0], HOPS[targetIdx][1]) + 0.06, HOPS[targetIdx][1], 3 + Math.sin(this.game.time * 4) * 0.3);
    }

    this.steerPursuer();
    const pd = this.pursuerDist();
    if (pd > 60) this.lostT += dt; else this.lostT = 0;
    if (this.pursuer && !this.pursuer.destroyed && this.catchCd <= 0 && pd < CATCH_R) {
      this.timeLeft -= PENALTY;
      this.catchCd = 10;
      this.game.hud.toast('CAUGHT BY PURSUER', `-${PENALTY} s - lose the tail`);
    }

    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`FUGITIVE RUN - SAFEHOUSE ${Math.min(this.idx + 1, 4)}/4 - ${mins}:${String(secs).padStart(2, '0')} left${this.swapPending ? ' - HOLD TO SWAP CARS' : ''}${this.sweepT > 0 ? ` - ROADBLOCK SWEEP ${Math.ceil(this.sweepT)}s` : ''}${pd > 60 ? ' - PURSUER LOST' : ''}${p.vehicle ? '' : ' - GET IN A CAR'}`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearVehicles();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.dyn.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    try { this.startRing.remove(); } catch { /* gone */ }
    for (const r of this.rings) { try { r.remove(); } catch { /* gone */ } }
    this.rings.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).fugitiveRun;
  }
}
