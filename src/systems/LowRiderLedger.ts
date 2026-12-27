/**
 * S1737 - Low Rider Ledger: scrape the kerb, bank the shine.
 * One low car, six scrape strips around the (153, 66) block, 4 minutes.
 * The fun is a clearance pot: driving a strip slow and low (clearance under
 * 0.25 m) builds spark shine in the pot, a clean strip banks PAY.job scaled
 * by the pot, all six pays PAY.gig plus the pot. Bottoming out on a strip's
 * bump at speed wipes the pot and costs 10 s. Wet weather (game.weather)
 * makes the scrape easier - slower scrape, lower clearance needed - but
 * bumps bottom out at a lower speed. One blip, one strip batch (R3), one
 * clearance check per second, early out past 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 153, CZ = 66;
const NEAR = 300;
const RUN_SECONDS = 240;
const SCRAPE_SECONDS = 2;
const BUMP_R = 3.6;
const OPEN_FROM = 11, OPEN_TO = 19;

interface Strip {
  x: number; z: number; rot: number; // 0 = runs along x, PI/2 = runs along z
  state: 'open' | 'clean' | 'busted';
  scrapeT: number; bumpPassed: boolean;
}

export class LowRiderLedger implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private pot = 0;
  private acc = 0;
  private clearance = 0.38;
  private scraping = -1; // strip index currently scraping, -1 none
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8d', size: 9 };
  private homeRing!: InstHandle;
  private rings!: InstBatch;
  private sparks: InstHandle[] = [];
  private strips: Strip[] = [
    { x: CX + 28, z: CZ, rot: 0, state: 'open', scrapeT: 0, bumpPassed: false },
    { x: CX, z: CZ - 28, rot: Math.PI / 2, state: 'open', scrapeT: 0, bumpPassed: false },
    { x: CX - 28, z: CZ, rot: 0, state: 'open', scrapeT: 0, bumpPassed: false },
    { x: CX, z: CZ + 28, rot: Math.PI / 2, state: 'open', scrapeT: 0, bumpPassed: false },
    { x: CX + 52, z: CZ, rot: 0, state: 'open', scrapeT: 0, bumpPassed: false },
    { x: CX - 52, z: CZ, rot: 0, state: 'open', scrapeT: 0, bumpPassed: false },
  ];
  private car: Vehicle | null = null;
  private fallbackCar: THREE.Group | null = null;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).lowRiderLedger = this;
    this.group.name = 'low-rider-ledger';
    this.runGroup.name = 'low-rider-run-only';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);
    this.buildDressing();
    this.homeRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff3b8d, owner: this.runGroup });
    this.rings = inst.batch('ring', this.strips.length, { owner: this.runGroup, base: new THREE.Matrix4().makeScale(3, 3, 3), color: 0xffd23f });
    for (let i = 0; i < this.strips.length; i++) {
      const s = this.strips[i];
      this.rings.setMatrixAt(i, new THREE.Matrix4().makeTranslation(s.x, 0.06, s.z));
      this.sparks.push(inst.add('orb', { x: s.x, y: 0.7, z: s.z, scale: 0.4, color: 0xffd76a, owner: this.runGroup, visible: false }));
    }
    this.ensureCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('You went down - cruise over'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'low-rider', name: 'LOW RIDER', glyph: 'L', bg: '#8e2450',
        rows: () => [
          { t: 'Low Rider Ledger', s: this.active ? `${this.cleanCount()}/6 strips - pot ${Math.round(this.pot)} dollars` : this.isOpen() ? 'Open 11:00-19:00 - hop in the low car' : 'Closed - opens 11:00', c: '#ffb3d9' },
          { t: 'Start a cruise', s: this.active ? 'Cruise live' : `4 minutes - 6 strips, all 6 pay ${PAY.gig} dollars`, act: () => { if (!this.active) this.start(); } },
        ],
      });
    } catch { /* phone optional */ }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_FROM && h < OPEN_TO;
  }

  private wetness(): number {
    const w = (this.game as any).weather;
    if (!w) return 0;
    if (typeof w.wet === 'number') return THREE.MathUtils.clamp(w.wet, 0, 1);
    if (typeof w.cur?.rain === 'number') return THREE.MathUtils.clamp(w.cur.rain, 0, 1);
    return w.name === 'rain' || w.name === 'storm' ? 0.85 : 0;
  }

  private cleanCount(): number {
    let n = 0;
    for (const s of this.strips) if (s.state === 'clean') n++;
    return n;
  }

  private buildDressing() {
    const bumpParts: THREE.BufferGeometry[] = [];
    const trimParts: THREE.BufferGeometry[] = [];
    for (const s of this.strips) {
      const bump = new THREE.BoxGeometry(s.rot === 0 ? 5 : 3.2, 0.22, s.rot === 0 ? 3.2 : 5).toNonIndexed();
      bump.rotateY(s.rot); bump.translate(s.x, 0.11, s.z); bumpParts.push(bump);
      const trim = new THREE.BoxGeometry(s.rot === 0 ? 20 : 1.4, 0.06, s.rot === 0 ? 1.4 : 20).toNonIndexed();
      trim.rotateY(s.rot); trim.translate(s.x, 0.04, s.z); trimParts.push(trim);
    }
    const mkRun = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const g = mergeGeometries(parts, false); parts.forEach((x) => x.dispose());
      if (g) { this.myGeos.push(g); const m = new THREE.Mesh(g, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.runGroup.add(m); }
    };
    mkRun(bumpParts, mats.std({ color: 0x4a4f57, roughness: 0.9 }));
    mkRun(trimParts, mats.std({ color: 0xd8dee6, roughness: 0.25, metalness: 0.9 }));
    for (const s of this.strips) {
      const off = s.rot === 0 ? { x: s.x + 9, z: s.z - 7 } : { x: s.x - 7, z: s.z + 9 };
      props.add(this.runGroup, 'cones', { x: off.x, z: off.z, rotY: s.rot === 0 ? 0.2 : Math.PI / 2 });
    }
    this.buildHubCapWall();
  }

  // Wall of hub caps at (151.5, 64), back to the house: dark plum velvet in a
  // walnut frame, 28 tilted chrome caps in six patterns.
  private buildHubCapWall() {
    const BX = 151.5, BZ = 64;
    const frame: THREE.BufferGeometry[] = [], panel: THREE.BufferGeometry[] = [], caps: THREE.BufferGeometry[] = [];
    const box = (arr: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); arr.push(g);
    };
    box(frame, 3.1, 0.12, 0.12, BX, 2.06, BZ); box(frame, 3.1, 0.12, 0.12, BX, 0.06, BZ);
    box(frame, 0.12, 2.1, 0.12, BX - 1.5, 1.06, BZ); box(frame, 0.12, 2.1, 0.12, BX + 1.5, 1.06, BZ);
    box(panel, 2.9, 1.95, 0.08, BX, 1.06, BZ - 0.03);
    for (let row = 0; row < 4; row++) for (let col = 0; col < 7; col++) {
      const idx = row * 7 + col;
      const cx = BX - 1.1 + col * 0.37, cy = 1.68 - row * 0.42;
      const cap = new THREE.CylinderGeometry(0.11, 0.11, 0.045, 12).toNonIndexed();
      cap.rotateX(((idx * 7) % 5 - 2) * 0.12); cap.rotateZ(((idx * 3) % 5 - 2) * 0.1);
      cap.translate(cx, cy, BZ + 0.05); caps.push(cap);
      const pat = idx % 6; // star, spokes, shell, ring, diamond, plain
      for (let k = 0; k < (pat === 5 ? 1 : 4); k++) {
        const a = (k / 4) * Math.PI * 2 + (pat === 2 ? 0.4 : 0);
        const spoke = new THREE.BoxGeometry(0.035, 0.16, 0.02).toNonIndexed();
        spoke.rotateZ(a); spoke.translate(cx + Math.cos(a) * 0.06, cy + Math.sin(a) * 0.06, BZ + 0.075); caps.push(spoke);
      }
    }
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      const g = mergeGeometries(parts, false); parts.forEach((x) => x.dispose());
      if (g) { this.myGeos.push(g); const m = new THREE.Mesh(g, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    };
    mk(frame, mats.look('wood'));
    mk(panel, mats.std({ color: 0x4a2440, roughness: 0.95 }));
    mk(caps, mats.std({ color: 0xd8dee6, roughness: 0.15, metalness: 1 }));
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed && this.game.vehicles.includes(this.car)) return;
    this.car = null;
    try {
      const spawn = (this.game as any).spawnVehicle as ((kind: string, pos: THREE.Vector3, yaw?: number, color?: number) => Vehicle) | undefined;
      if (typeof spawn === 'function') {
        const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : Object.keys(VEHICLE_SPECS)[0];
        this.car = spawn.call(this.game, kind, new THREE.Vector3(156.25, 0.9, 64), Math.PI / 2, 0x4a2440);
        return;
      }
    } catch { this.car = null; }
    if (!this.fallbackCar) {
      const parts: THREE.BufferGeometry[] = [];
      const body = new THREE.BoxGeometry(1.8, 0.42, 4.2).toNonIndexed(); body.translate(156.25, 0.42, 64); parts.push(body);
      const cab = new THREE.BoxGeometry(1.6, 0.42, 2.1).toNonIndexed(); cab.translate(156.25, 0.83, 64 - 0.2); parts.push(cab);
      for (const [wx, wz] of [[-0.85, -1.45], [0.85, -1.45], [-0.85, 1.45], [0.85, 1.45]] as const) {
        const wheel = new THREE.BoxGeometry(0.35, 0.35, 0.55).toNonIndexed(); wheel.translate(156.25 + wx, 0.18, 64 + wz); parts.push(wheel);
      }
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) {
        this.myGeos.push(geo);
        const car = new THREE.Mesh(geo, mats.std({ color: 0x4a2440, roughness: 0.35, metalness: 0.5 }));
        car.castShadow = false; car.userData.noBatch = true;
        this.fallbackCar = new THREE.Group(); this.fallbackCar.add(car);
        this.group.add(this.fallbackCar);
      }
    }
  }

  start() {
    if (this.disposed || this.active) return;
    for (const s of this.strips) { s.state = 'open'; s.scrapeT = 0; s.bumpPassed = false; }
    this.pot = 0; this.timeLeft = RUN_SECONDS; this.acc = 0; this.scraping = -1; this.clearance = 0.38;
    this.active = true;
    this.runGroup.visible = true;
    this.ensureCar();
    for (let i = 0; i < this.strips.length; i++) this.rings.setColorAt(i, new THREE.Color(0xffd23f));
    this.game.bus.emit('mission', { kind: 'start', id: 'low-rider-ledger', text: 'Low Rider Ledger - scrape 6 strips low, do not bottom out' });
    this.game.hud.toast('LOW CRUISE', this.game.player.vehicle ? 'Drive slow and low - scrape under 0.25 m' : 'Hop in the low car, then scrape the strips');
  }

  stop(why?: string) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.scraping = -1;
    for (const h of this.sparks) h.setVisible(false);
    if (why) this.game.hud.toast('CRUISE OVER', why);
    this.setHud('');
  }

  cancel() { this.stop(); }

  busy(): boolean { return this.active; }

  private cleanStrip(i: number) {
    const s = this.strips[i];
    s.state = 'clean';
    this.rings.setColorAt(i, new THREE.Color(0x3cdc5a));
    this.sparks[i].setVisible(false);
    const pay = Math.round(PAY.job * (1 + Math.min(this.pot, 200) / 200));
    this.game.bus.emit('cash', { amount: pay, reason: 'low rider strip' });
    this.game.hud.toast('STRIP BANKED', `+${pay} dollars - shine pot ${Math.round(this.pot)}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: this.game.player.position.clone() });
    if (this.cleanCount() === this.strips.length) {
      const potPay = Math.round(this.pot);
      this.game.bus.emit('cash', { amount: PAY.gig + potPay, reason: 'low rider all six' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'low-rider-ledger', text: 'All six strips - ledger balanced' });
      this.game.hud.toast('LEDGER BALANCED', `+${PAY.gig + potPay} dollars - shine pot banked`);
      this.stop();
    }
  }

  private bottomOut(i: number) {
    const s = this.strips[i];
    s.state = 'busted';
    this.rings.setColorAt(i, new THREE.Color(0xff4444));
    this.sparks[i].setVisible(false);
    this.pot = 0;
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.game.hud.toast('BOTTOMED OUT', 'Pot wiped - 10 seconds gone');
    const resolved = this.strips.filter((t) => t.state !== 'open').length;
    if (resolved === this.strips.length) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'low-rider-ledger', text: 'Strips busted - ledger short' });
      this.stop('Strips busted - ledger short');
    }
  }

  private checkClearance() {
    if (!this.active) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    const wet = this.wetness();
    const p = v.position;
    const minSpeed = wet > 0.3 ? 3 : 5;
    const maxSpeed = wet > 0.3 ? 34 : 30;
    const bumpSpeed = wet > 0.3 ? 17 : 24;
    this.scraping = -1;
    for (let i = 0; i < this.strips.length; i++) {
      const s = this.strips[i];
      if (s.state !== 'open') continue;
      const dx = p.x - s.x, dz = p.z - s.z;
      const along = s.rot === 0 ? dx : dz;
      const lateral = s.rot === 0 ? dz : dx;
      if (Math.abs(along) <= 10 && Math.abs(lateral) <= 2.6) {
        // Bump sits at the strip centre: fast over it bottoms out, slow is safe.
        if (dx * dx + dz * dz < BUMP_R * BUMP_R) {
          if (v.speedKmh > bumpSpeed && !s.bumpPassed) { this.bottomOut(i); return; }
          s.bumpPassed = true;
        }
        if (v.speedKmh >= minSpeed && v.speedKmh <= maxSpeed) {
          this.scraping = i;
          s.scrapeT++;
          this.pot += wet > 0.3 ? 18 : 12;
          this.clearance = Math.max(0.12, 0.38 - (wet > 0.3 ? 0.11 : 0.07) - Math.min(0.08, v.speedKmh * 0.002));
          if (s.scrapeT >= SCRAPE_SECONDS) { this.cleanStrip(i); return; }
        }
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    this.runGroup.visible = this.active;
    // One blip: next open strip while cruising, home ring otherwise.
    if (this.active) {
      const next = this.strips.find((s) => s.state === 'open');
      if (next) { this.blip.x = next.x; this.blip.z = next.z; }
      else { this.blip.x = CX; this.blip.z = CZ; }
    } else { this.blip.x = CX; this.blip.z = CZ; }
    this.game.frameBlips.push(this.blip);
    // Start offer (vehicleOk: also offered from inside a car).
    if (!this.active && !this.game.dead && this.isOpen()) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'low-rider-ledger-start', x: CX, y: 1, z: CZ, r: 6, priority: 3, vehicleOk: true,
          label: `Start LOW cruise - 4 minutes, 6 strips`,
          act: () => this.start(),
        });
      }
    }
    if (!this.active) { this.setHud(''); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'low-rider-ledger', text: 'Time ran out - pot forfeited' });
      this.stop('Time ran out - pot forfeited');
      return;
    }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.checkClearance(); }
    for (let i = 0; i < this.sparks.length; i++) {
      if (i !== this.scraping && this.sparks[i].visible) this.sparks[i].setVisible(false);
    }
    if (this.scraping >= 0 && !this.sparks[this.scraping].visible) this.sparks[this.scraping].setVisible(true);
    const wet = this.wetness() > 0.3;
    this.setHud(`LOW ${this.cleanCount()}/6 - pot ${Math.round(this.pot)} dollars - ${Math.ceil(this.timeLeft)}s - clearance ${this.clearance.toFixed(2)} m${wet ? ' - WET' : ''}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      stripsClean: this.cleanCount(), pot: Math.round(this.pot),
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), wet: this.wetness(),
      clearance: +this.clearance.toFixed(2), open: this.isOpen(),
    };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.rings.dispose();
    for (const h of this.sparks) h.remove();
    this.homeRing.remove();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    delete (this.game as any).lowRiderLedger;
  }
}
