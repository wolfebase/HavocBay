import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

// S2536 Star Trade Swap: wanted as currency. Stop in a ring and trade one wanted
// star for a wave-through from a cop who pulls over and lets you go. Each cop
// takes one trade only - hit the same ring again and that cop remembers: it
// costs PAY.petty and adds 40 heat. Four clean swaps pay PAY.gig, and four
// swaps with no second trade pay PAY.score on top. Flat west field off the
// country road at (-164, -582), ground y 0, open 19:00-02:00.
const CX = -164, CZ = -582;
const NEAR = 300;
const RUN_S = 240;
const STAR_HEAT = 100;
const RING_R = 4.5;

interface RingSpot { x: number; z: number; traded: boolean }

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class StarTradeSwap implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private disposed = false;
  private running = false;
  private tLeft = 0;
  private swaps = 0;
  private doubleTrades = 0;
  private waveT = 0;
  private waveRing = -1;
  private dirty = true;
  private cars: Vehicle[] = [];
  private cop: Vehicle | null = null;
  private spots: RingSpot[] = [
    { x: -182, z: -570, traded: false },
    { x: -148, z: -574, traded: false },
    { x: -182, z: -594, traded: false },
    { x: -148, z: -598, traded: false },
  ];

  constructor(private game: Game) {
    (game as any).starTradeSwap = this;
    this.group.name = 'star-trade-swap';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(RING_R, RING_R, RING_R) });
    this.refreshRings();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnCars();
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.endRun(false); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'star-trade-swap', name: 'STAR TRADE', glyph: 'S', bg: '#4a2a00',
        rows: () => [
          { t: 'Star Trade Swap', s: this.running ? `Swaps ${this.swaps}/4 - ${Math.ceil(this.tLeft)}s left` : `Open 19:00-02:00 - entry ${PAY.petty} dollars, 4 swaps pay ${PAY.gig} dollars`, c: '#ffd23f' },
          { t: 'Start a swap run', s: this.running ? 'Run live' : `Trade stars, not cash - ${PAY.petty} dollars entry`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Idle dressing: one sign where the gantry stood (the offer point stays here).
    props.add(this.group, 'sign', { x: -182, z: -588, rotY: Math.PI / 2, text: 'STAR TRADE', color: 0xffd23f });
  }

  private spawnCars() {
    const playerKind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'sports';
    try {
      const pc = this.game.spawnVehicle(playerKind, new THREE.Vector3(-148, 0.9, -566), Math.PI / 2, 0xd8a41e);
      pc.input.handbrake = true;
      this.cars.push(pc);
    } catch { /* lot still plays */ }
    try {
      const second = this.game.spawnVehicle(playerKind, new THREE.Vector3(-182, 0.9, -566), -Math.PI / 2, 0x3a6ea8);
      second.input.handbrake = true;
      this.cars.push(second);
    } catch { /* two-car dressing is optional */ }
  }

  private spawnCop(x: number, z: number) {
    this.clearCop();
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    try {
      const cop = this.game.spawnVehicle(kind, new THREE.Vector3(x, 0.9, z), -Math.PI / 2, 0x2244aa);
      cop.input.handbrake = true;
      cop.hazards = true;
      this.cop = cop;
      this.cars.push(cop);
    } catch { /* cop car missing this load - rings still trade */ }
  }

  private clearCop() {
    if (this.cop && !this.cop.destroyed && this.game.player.vehicle !== this.cop) {
      this.game.removeVehicle(this.cop);
      const i = this.cars.indexOf(this.cop);
      if (i >= 0) this.cars.splice(i, 1);
    }
    this.cop = null;
  }

  private isOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 2;
  }

  private wantedHeat(): number {
    try { const w = (this.game as any).wanted; return typeof w?.heat === 'number' ? w.heat : 0; } catch { return 0; }
  }

  private addHeat(h: number) {
    try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat optional */ }
  }

  start() {
    if (this.running) return;
    if (!charge(this.game, PAY.petty, 'star trade swap entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed`);
      return;
    }
    // Put four stars on the board so there is heat to spend on four different cops.
    const short = 4 * STAR_HEAT - this.wantedHeat();
    if (short > 0) this.addHeat(short);
    this.running = true;
    this.tLeft = RUN_S;
    this.swaps = 0;
    this.doubleTrades = 0;
    this.waveT = 0;
    this.waveRing = -1;
    for (const s of this.spots) s.traded = false;
    this.spawnCop(this.spots[0].x + 8, this.spots[0].z);
    this.dirty = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'star-trade-swap', text: 'Trade one wanted star per cop - 4 swaps in 4 minutes' });
    this.game.hud.toast('STAR TRADE', 'Hop in the gold car - stop in a ring to trade a star');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  stop() { if (this.running) this.endRun(false); }

  busy(): boolean { return this.running; }

  private trade(i: number) {
    if (!this.running || this.spots[i].traded) return;
    this.spots[i].traded = true;
    this.swaps++;
    this.waveT = 2.4;
    this.waveRing = i;
    this.addHeat(-STAR_HEAT);
    this.game.hud.toast(`COP ${i + 1} WAVES YOU THROUGH`, 'One star traded - the next cop is a new cop');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg');
    this.dirty = true;
    if (this.swaps >= 4) { this.endRun(true); return; }
    const next = this.spots.find((s) => !s.traded);
    if (next) this.spawnCop(next.x + 8, next.z);
  }

  private doubleTrade(i: number) {
    if (!this.running || !this.spots[i].traded) return;
    if (!charge(this.game, PAY.petty, 'star trade repeat cop')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars - that cop remembers you`);
      return;
    }
    this.doubleTrades++;
    this.addHeat(40);
    this.game.hud.toast('THAT COP REMEMBERS', `-${PAY.petty} dollars and +40 heat - one trade per cop`);
    this.play('/assets/audio/kenney-interface-sounds/error_001.ogg');
  }

  private endRun(won: boolean) {
    if (!this.running) return;
    this.running = false;
    this.waveT = 0;
    this.waveRing = -1;
    this.dirty = true;
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'star trade swap four cops' });
      let extra = '';
      if (this.doubleTrades === 0) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'star trade swap no repeat cop' });
        extra = ` +${PAY.score} dollars no repeat cop`;
      }
      this.game.hud.toast('FOUR COPS, FOUR WAVES', `+${PAY.gig} dollars${extra}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'star-trade-swap', text: `4 swaps - +${PAY.gig} dollars${extra}` });
    } else {
      this.game.hud.toast('STAR TRADE OVER', `${this.swaps}/4 swaps - try again tonight`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'star-trade-swap', text: `${this.swaps}/4 swaps` });
    }
    this.setHud('');
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private refreshRings() {
    this.dirty = false;
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(this.spots[i].x, 0.06, this.spots[i].z);
      this.rings.setMatrixAt(i, _m);
      const col = this.spots[i].traded ? (i === this.waveRing ? 0x3cdc5a : 0x3a7d44) : this.running ? 0xffd23f : 0xff9a2e;
      this.rings.setColorAt(i, _c.setHex(col));
      this.rings.handles[i]?.setVisible(this.running);
    }
  }

  private play(path: string) {
    (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.dirty) this.refreshRings();
    if (this.waveT > 0) { this.waveT -= d; if (this.waveT <= 0 && this.waveRing >= 0) { this.waveRing = -1; this.dirty = true; } }
    const p = this.game.player.position;
    const interact = (this.game as any).interact;
    const dist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (this.running) {
      this.tLeft -= d;
      if (this.tLeft <= 0) { this.endRun(false); return; }
      const v = this.game.player.vehicle;
      const px = v ? v.position.x : p.x;
      const pz = v ? v.position.z : p.z;
      const stopped = !v || Math.abs(v.speed) < 1.5;
      for (let i = 0; i < 4; i++) {
        const s = this.spots[i];
        if ((px - s.x) ** 2 + (pz - s.z) ** 2 > RING_R * RING_R || !stopped) continue;
        if (!s.traded) {
          interact?.offer({
            id: `star-trade-swap-ring-${i}`, x: s.x, y: 1, z: s.z, r: RING_R, priority: 6, vehicleOk: true,
            label: `Trade a star to cop ${i + 1} - wave-through`,
            act: () => this.trade(i),
          });
        } else {
          interact?.offer({
            id: `star-trade-swap-repeat-${i}`, x: s.x, y: 1, z: s.z, r: RING_R, priority: 3, vehicleOk: true,
            label: `Trade cop ${i + 1} again - costs ${PAY.petty} dollars, +40 heat`,
            act: () => this.doubleTrade(i),
          });
        }
      }
      interact?.offer({
        id: 'star-trade-swap-stop', x: -182, y: 1, z: -588, r: 6, priority: 2, vehicleOk: true,
        label: 'End star trade run', act: () => this.stop(),
      });
      const next = this.spots.find((s) => !s.traded);
      if (next) { this.blip.x = next.x; this.blip.z = next.z; }
      this.game.frameBlips.push(this.blip);
      const mins = Math.floor(this.tLeft / 60), secs = Math.ceil(this.tLeft % 60);
      this.setHud(`Swaps ${this.swaps}/4 - ${mins}:${String(secs).padStart(2, '0')} left - stop in a gold ring`);
    } else if (dist2 < 42 * 42 && !this.game.dead) {
      this.setHud(this.isOpen() ? `Star Trade - entry ${PAY.petty} dollars, 4 minutes` : 'Star Trade - open 19:00-02:00');
      if (this.isOpen()) {
        interact?.offer({
          id: 'star-trade-swap-gantry', x: -182, y: 1, z: -588, r: 6, priority: 4, vehicleOk: true,
          label: `Start Star Trade - ${PAY.petty} dollars`,
          act: () => this.start(),
        });
      } else {
        interact?.offer({
          id: 'star-trade-swap-closed', x: -182, y: 1, z: -588, r: 6, priority: 2, vehicleOk: true,
          label: 'Star Trade - open 19:00-02:00', act: () => this.game.hud.toast('STAR TRADE', 'Opens 19:00, closes 02:00'),
        });
      }
      this.game.frameBlips.push(this.blip);
    } else {
      this.setHud('');
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, swaps: this.swaps, doubleTrades: this.doubleTrades, timeLeft: Math.max(0, Math.round(this.tLeft)), open: this.isOpen(), heat: this.wantedHeat(), traded: this.spots.map((s) => s.traded) };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    this.clearCop();
    for (const c of this.cars) if (!c.destroyed && this.game.player.vehicle !== c) this.game.removeVehicle(c);
    this.cars.length = 0;
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).starTradeSwap;
  }
}
