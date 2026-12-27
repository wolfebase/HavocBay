/**
 * S2161 - Geyser Cup Bet: stay for the steam, leave before the blow.
 * Mineral spring at vent (557, 510), SPRING board 12 m west, 10:00-18:00, on foot.
 * The fun is push-your-luck (G3): pressure builds and the steam cup fills, but
 * past the peak the geyser blows and scatters the cup. Cash out in the sweet
 * zone (55-85% pressure) to bank a cup; cashing out early or riding into a
 * blowout costs 10 s. Bank 4 cups in 5 minutes for PAY.big. Rain cools the
 * vent (pressure rises slower), sun heats it (faster). One geyser, one cup
 * batch (R3), one blip, pressure check 10 Hz only in a bet, camera > 300 m
 * returns early. Cash-outs are tap offers on phones.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 557, CZ = 510;          // SPRING sign / offer point at the vent
const GX = 557, GZ = 510;         // geyser vent
const NEAR = 300;
const RUN_SECONDS = 300, GOAL_CUPS = 4;
const CYCLE_SECONDS = 11;          // pressure 0 -> 1 (blow) in a calm hour
const SWEET_LO = 0.55, SWEET_HI = 0.85;
const PENALTY = 10;                // seconds lost to an early cash-out or a blowout
const NPUFF = 24;
function tintG(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class GeyserCupBet implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private gy = 0;
  private active = false;
  private timeLeft = 0;
  private cups = 0;
  private pressure = 0;
  private tickAcc = 0;
  private blowFlash = 0;
  private runs = 0;
  private wins = 0;
  private blowouts = 0;
  private early = 0;
  private geos: THREE.BufferGeometry[] = [];
  private ring!: InstHandle;
  private beam!: InstHandle;
  private cupNow!: InstHandle;
  private pad!: InstHandle;
  private steam!: InstBatch;
  private rack!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffb13f', size: 9 };
  private puffAge: number[] = [];
  private puffX: number[] = [];
  private puffZ: number[] = [];

  constructor(private game: Game) {
    (game as any).geyserCupBet = this;
    this.group.name = 'geyser-cup-bet';
    this.liveGroup.name = 'geyser-cup-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.build();
    // At rest: only the SPRING sign (built in build) and this 2.5 m ring.
    this.ring = inst.add('ring', { x: GX, y: this.gy + 0.07, z: GZ, scale: 2.5, color: 0xffb13f, owner: this.group });
    this.beam = inst.add('beam', { x: GX, y: this.gy + 0.2, z: GZ, sx: 1.1, sy: 1.5, sz: 1.1, color: 0x8fe8ff, owner: this.liveGroup });
    this.pad = inst.add('disc', { x: GX, y: this.gy + 0.05, z: GZ, sx: 4.6, sy: 1, sz: 4.6, color: 0xd8b98a, owner: this.liveGroup });
    this.cupNow = inst.add('box', { x: GX + 1.7, y: this.gy + 0.3, z: GZ + 1.2, sx: 0.42, sy: 0.6, sz: 0.42, color: 0xffd23f, owner: this.liveGroup });
    this.steam = inst.batch('orb', NPUFF, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.4, 0.4, 0.4), color: 0xffffff });
    for (let i = 0; i < NPUFF; i++) {
      this.puffAge.push(Math.random() * 2.4);
      this.puffX.push((Math.random() - 0.5) * 1.2);
      this.puffZ.push((Math.random() - 0.5) * 1.2);
      _m.makeTranslation(GX, this.gy + 0.3, GZ);
      this.steam.setMatrixAt(i, _m);
    }
    this.rack = inst.batch('box', GOAL_CUPS, { owner: this.liveGroup, base: new THREE.Matrix4().makeScale(0.38, 0.45, 0.38), color: 0x8a7a5a });
    this.paintRack();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'geysercup', name: 'GEYSER CUP', glyph: 'S', bg: '#b96a1e',
        rows: () => [
          { t: 'Geyser Cup Bet', s: this.active ? `Cup ${this.cups}/${GOAL_CUPS} - pressure ${Math.round(this.pressure * 100)}% - ${Math.ceil(this.timeLeft)}s left` : '10:00-18:00, bank 4 cups in 5 minutes', c: '#ffb13f' },
          { t: this.active ? 'Cash out this cup' : 'Start a bet', s: this.active ? 'Sweet zone 55-85% pressure - blow past it and you lose 10s' : `${PAY.big} dollars for 4 cups, early or blown cups cost 10s`, act: () => { if (this.active) this.cashOut(); else this.start(); } },
          { t: 'Track record', s: `${this.runs} bets - ${this.wins} full pots`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Mineral spring: three stepped terraces of shallow pools in cream and
    // rust stone round the vent, one merged mesh. No tank, pipe or stall.
    const parts: THREE.BufferGeometry[] = [];
    const Y = this.gy;
    const terraces: [number, number, number][] = [[4.6, 0.35, 0xeadfc6], [3.5, 0.65, 0xa86848], [2.3, 0.95, 0xe2d2b2]];
    for (const [r, h, hex] of terraces) {
      const wall = tintG(new THREE.CylinderGeometry(r, r + 0.25, h, 20).toNonIndexed(), hex);
      wall.translate(GX, Y + h / 2, GZ); parts.push(wall);
      const water = tintG(new THREE.CylinderGeometry(r - 0.45, r - 0.45, 0.12, 20).toNonIndexed(), 0x5f9a94);
      water.translate(GX, Y + h - 0.06, GZ); parts.push(water);
    }
    // Rust rim stones around the outer terrace.
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const stone = tintG(new THREE.BoxGeometry(0.7, 0.45, 0.5).toNonIndexed(), i % 2 ? 0xa86848 : 0xeadfc6);
      stone.rotateY(-a); stone.translate(GX + Math.cos(a) * 4.85, Y + 0.22, GZ + Math.sin(a) * 4.85);
      parts.push(stone);
    }
    const vent = tintG(new THREE.CylinderGeometry(0.45, 0.85, 1.15, 10).toNonIndexed(), 0x8a5a3a);
    vent.translate(GX, Y + 1.0, GZ); parts.push(vent);
    const lip = tintG(new THREE.CylinderGeometry(0.55, 0.62, 0.3, 10).toNonIndexed(), 0xa86848);
    lip.translate(GX, Y + 1.55, GZ); parts.push(lip);
    // Colour by ring: water discs sea green, stone walls cream / rust.
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.95 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
    // Carved wooden board: a weathered plank on two posts, SPRING (the only rest prop).
    props.add(this.group, 'sign', { x: CX, y: this.gy, z: CZ, rotY: Math.PI / 2, text: 'SPRING', color: 0x9a7b58 });
    props.add(this.liveGroup, 'lamp', { x: CX - 3, y: this.gy, z: CZ + 2.5 });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  busy(): boolean { return this.active; }

  private weatherRate(): number {
    // Rain cools the vent, dry air heats it. game.weather is optional: fall back to 1.
    try {
      const w = (this.game as any).weather;
      const rain = typeof w?.raining === 'boolean' ? (w.raining ? 1 : 0) : ((w?.cur?.rain as number | undefined) ?? 0);
      if (rain > 0.4) return 0.75;
      if (rain > 0.1) return 0.9;
      return 1.12;
    } catch { return 1; }
  }

  private zoneColor(): number {
    if (this.pressure >= SWEET_HI) return 0xff5533;
    if (this.pressure >= SWEET_LO) return 0x3cdc5a;
    return 0xffd23f;
  }

  private paintRack() {
    for (let i = 0; i < GOAL_CUPS; i++) {
      _m.makeTranslation(CX + 1.6 + i * 0.85, this.gy + 0.55, CZ - 1.1);
      this.rack.setMatrixAt(i, _m);
      this.rack.setColorAt(i, _c.set(i < this.cups ? 0xffd23f : 0x8a7a5a));
    }
    this.rack.instanceMatrix.needsUpdate = true;
    if (this.rack.instanceColor) this.rack.instanceColor.needsUpdate = true;
  }

  start() {
    if (this.disposed || this.active || this.game.dead) return;
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Step out of the car for the steam bet'); return; }
    if (!this.openHours()) { this.game.hud.toast('GEYSER CLOSED', 'Opens 10:00-18:00'); return; }
    this.active = true; this.runs++;
    this.liveGroup.visible = true;
    this.timeLeft = RUN_SECONDS; this.cups = 0; this.pressure = 0; this.tickAcc = 0; this.blowFlash = 0;
    this.paintRack();
    this.game.bus.emit('mission', { kind: 'start', id: 'geyser-cup', text: `Bank ${GOAL_CUPS} cups before the blow` });
    this.game.hud.toast('GEYSER CUP', `Wait for 55-85% pressure, then cash out - ${GOAL_CUPS} cups pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(GX, this.gy + 1, GZ) });
  }

  stop() { if (this.active) this.end(false, 'Bet called off'); }

  private cashOut() {
    if (!this.active) return;
    if (this.pressure < SWEET_LO) {
      this.early++;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast('TOO EARLY!', `Cup was only ${Math.round(this.pressure * 100)}% full - 10 seconds lost`);
      this.pressure = 0; this.tickAcc = 0;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: new THREE.Vector3(GX, this.gy + 1, GZ) });
      if (this.timeLeft <= 0) this.end(false, 'Time up - too many early cash-outs');
      return;
    }
    const greedy = this.pressure > SWEET_HI;
    this.cups++;
    this.game.hud.toast(greedy ? 'GREEDY CASH-OUT!' : 'CUP BANKED!', `Cup ${this.cups}/${GOAL_CUPS} at ${Math.round(this.pressure * 100)}% - ${greedy ? 'that was close to the blow' : 'right in the sweet zone'}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.55, position: new THREE.Vector3(GX, this.gy + 1, GZ) });
    this.pressure = 0; this.tickAcc = 0;
    this.paintRack();
    if (this.cups >= GOAL_CUPS) this.end(true, '');
  }

  private blowout() {
    this.blowouts++; this.blowFlash = 0.6;
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast('BLOWOUT!', 'Greed cost the cup - scattered steam, 10 seconds lost');
    this.game.bus.emit('splash', { position: new THREE.Vector3(GX, this.gy + 2, GZ), speed: 6 });
    (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactMetal_medium_001.ogg', { volume: 0.5, position: new THREE.Vector3(GX, this.gy + 2, GZ) });
    this.pressure = 0; this.tickAcc = 0;
    if (this.timeLeft <= 0) this.end(false, 'Time up - the last blow scattered the pot');
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.pressure = 0;
    this.liveGroup.visible = false;
    this.setHud('');
    if (won) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'geyser cup bet' });
      this.game.hud.toast('POT WON!', `${PAY.big} dollars - four cups, no blowouts survived`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'geyser-cup' });
    } else if (this.cups > 0) {
      const partial = this.cups * PAY.job;
      this.game.bus.emit('cash', { amount: partial, reason: 'geyser cup partial' });
      this.game.hud.toast('BET OVER', `${why} - ${this.cups} cup${this.cups > 1 ? 's' : ''} kept for ${partial} dollars`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'geyser-cup' });
    } else {
      this.game.hud.toast('BET OVER', why || 'No cups banked');
      this.game.bus.emit('mission', { kind: 'fail', id: 'geyser-cup' });
    }
    this.paintRack();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepSteam(dt: number) {
    // Steam only while a bet is live; the vent feeds harder as pressure rises.
    const feed = this.active ? 0.35 + this.pressure * 1.5 : 0;
    const life = 1.6 + feed * 0.8;
    for (let i = 0; i < NPUFF; i++) {
      this.puffAge[i] += dt;
      if (this.puffAge[i] >= life) {
        this.puffAge[i] = 0;
        this.puffX[i] = (Math.random() - 0.5) * 1.3;
        this.puffZ[i] = (Math.random() - 0.5) * 1.3;
      }
      const t = this.puffAge[i] / life;
      const rise = (0.4 + t * (3.2 + feed * 3.5)) * (this.blowFlash > 0 ? 2.2 : 1);
      const spread = 0.5 + t * (1.1 + this.pressure * 1.4);
      const s = 0.35 + t * 0.7;
      _m.makeScale(s, s, s); _m.setPosition(GX + this.puffX[i] * spread, this.gy + 1.8 + rise, GZ + this.puffZ[i] * spread);
      this.steam.setMatrixAt(i, _m);
    }
    this.steam.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.blowFlash = Math.max(0, this.blowFlash - dt);
    if (this.active) this.stepSteam(Math.min(dt, 0.05));
    // Pressure ticks at 10 Hz, only while a bet is live.
    if (this.active) {
      this.tickAcc += dt;
      if (this.tickAcc >= 0.1) {
        const ticks = Math.min(5, Math.floor(this.tickAcc / 0.1));
        this.tickAcc -= ticks * 0.1;
        for (let k = 0; k < ticks; k++) {
          this.pressure += (0.1 / CYCLE_SECONDS) * this.weatherRate();
          if (this.pressure >= 1) { this.blowout(); break; }
        }
        if (this.active) this.timeLeft -= ticks * 0.1;
      }
    }
    // Live markers only while a bet runs (owned by liveGroup, hidden at rest);
    // the rest ring stays fixed at 2.5 m.
    if (this.active) {
      const p = this.pressure;
      this.beam.setTRS(GX, this.gy + 0.2, GZ, 1.1, 1.2 + p * 6.5, 1.1);
      this.beam.setColor(this.zoneColor());
      this.cupNow.setTRS(GX + 1.7, this.gy + 0.3, GZ + 1.2, 0.42, 0.25 + p * 0.9, 0.42);
      this.cupNow.setColor(this.zoneColor());
    }
    if (this.active) {
      const p = this.game.player.position;
      if (this.openHours() && !this.game.dead && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'geyser-cup-cashout', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 3,
          label: `Cash out cup - pressure ${Math.round(this.pressure * 100)}% (sweet 55-85%)`,
          act: () => this.cashOut(),
        });
      }
      const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`GEYSER CUP ${this.cups}/${GOAL_CUPS} - pressure ${Math.round(this.pressure * 100)}% - sweet 55-85% - ${mm}:${ss.toString().padStart(2, '0')} left`);
      if (this.timeLeft <= 0) { this.end(false, 'Time up'); return; }
    } else {
      const p = this.game.player.position;
      if (this.openHours() && !this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 81) {
        (this.game as any).interact?.offer({
          id: 'geyser-cup-start', x: CX, y: this.gy + 1, z: CZ, r: 9, priority: 3,
          label: `Geyser Cup Bet - bank ${GOAL_CUPS} cups, ${PAY.big} dollars`,
          act: () => this.start(),
        });
        this.setHud(`GEYSER CUP 10:00-18:00 - bank ${GOAL_CUPS} cups in 5 minutes for ${PAY.big} dollars`);
      } else this.setHud('');
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, cups: this.cups, pressure: Math.round(this.pressure * 100) / 100,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), runs: this.runs, wins: this.wins,
      blowouts: this.blowouts, early: this.early, gy: Math.round(this.gy * 10) / 10,
    };
  }

  dispose() {
    this.disposed = true; this.active = false;
    this.ring.remove(); this.beam.remove(); this.pad.remove(); this.cupNow.remove();
    this.steam.dispose(); this.rack.dispose();
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove();
    delete (this.game as any).geyserCupBet;
  }
}
