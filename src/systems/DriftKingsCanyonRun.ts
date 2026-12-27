/**
 * S1405 - Drift Kings: the pot, not the checkpoints.
 * The fun is G1 push-your-luck drifting: slide through the five canyon
 * corners (no gates, no finish timer) and the pot grows with your slip
 * speed. One heavy crash (60 km/h+) wipes it all, and the rival drifts the
 * same canyon and will cut your line. Bank cleanly back at the canyon mouth
 * (hold the offer) for PAY.gig scaled by pot and corners hit.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const AX = -260, AZ = -356;
const OFFER_R = 9;
const DRIFT_SLIP = 0.5;
const CORNER_R = 20;
const CORNER_MEM_S = 20;
const CORNER_BASE = 35;
const BANK_MIN_POT = 30;
const OPEN_H = 17, CLOSE_H = 22;
const NEAR = 320;

interface Corner { x: number; z: number; name: string }
const CORNERS: Corner[] = [
  { x: -260, z: -317, name: 'FIRST HAIRPIN' },
  { x: -233, z: -356, name: 'CANAL BEND' },
  { x: -260, z: -395, name: 'DEEP CUT' },
  { x: -233, z: -434, name: 'RIVALS CORNER' },
  { x: -260, z: -473, name: 'GLORY HAIRPIN' },
];

export class DriftKingsCanyonRun implements System {
  static anchor = { x: AX, z: AZ, r: 80 };
  private group = new THREE.Group();
  private bankRing: InstHandle;
  private beam: InstHandle;
  private cornerRings: InstHandle[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: AX, z: AZ, color: '#ff9d2e', size: 9 };
  private active = false;
  private pot = 0;
  private mult = 1;
  private hit: boolean[] = [false, false, false, false, false];
  // Corner memory: last drifting entry per corner, so circling one line pays
  // less and reversing through a corner pays more than a fresh hit.
  private lastHitAt: number[] = [-1e9, -1e9, -1e9, -1e9, -1e9];
  private lastDx: number[] = [0, 0, 0, 0, 0];
  private lastDz: number[] = [0, 0, 0, 0, 0];
  private inCorner: boolean[] = [false, false, false, false, false];
  private cornerHits = 0;
  private lastMem = '';
  private lastMemUntil = 0;
  private bestPot = 0;
  private banks = 0;
  private cooldownUntil = 0;
  private rival: { car: Vehicle; driver: Driver } | null = null;
  private rivalCorner = 0;
  private rivalDone = false;
  private cutLeft = -1;
  private wipePending = false;
  private lastWipeAt = -9;
  private disposed = false;
  private rivalGoal = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).driftKingsCanyonRun = this;
    this.group.name = 'drift-kings-canyon-run';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.bankRing = inst.add('ring', { x: AX, y: 0.06, z: AZ, scale: 3, color: 0xff9d2e, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: AX, y: 0, z: AZ, sx: 1.4, sy: 26, sz: 1.4, color: 0xff9d2e, owner: this.group, visible: false });
    for (const c of CORNERS) {
      this.cornerRings.push(inst.add('ring', { x: c.x, y: 0.06, z: c.z, scale: 4, color: 0xff9d2e, owner: this.group, visible: false }));
    }
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'busted'); });
    this.game.bus.on('impact', (e) => {
      if (this.disposed || !this.active || e.vehicle !== this.game.player.vehicle || this.game.time - this.lastWipeAt < 1) return;
      const v = e.vehicle;
      const heavy = e.force / v.spec.mass >= 90 && (v.speedKmh > 60 || v.impact >= 14);
      if (heavy && this.pot > 0) this.wipePending = true;
    });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'driftkings', name: 'DRIFT KINGS', glyph: 'D', bg: '#c25a12',
        rows: () => [
          { t: 'Canyon Pot', s: this.active ? `Pot ${Math.round(this.pot)} dollars x${this.mult.toFixed(1)} - ${this.cornerCount()}/5 corners, ${this.cornerHits} hits${this.hotCorners() ? ' - hot: reverse x2, same x0.5' : ''}${this.cutLeft >= 0 ? ` - RIVAL CUT ${Math.ceil(this.cutLeft)}s!` : ''}` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - best pot ${Math.round(this.bestPot)} dollars` },
          { t: 'Start a pot', s: this.active ? 'Drifting - bank at the canyon mouth' : 'Drive to the canyon mouth', act: () => this.start() },
        ],
      });
    } catch { /* phone not ready */ }
  }

  private load(): void {
    try { const s = JSON.parse(localStorage.getItem('havocbay-drift-kings') ?? '{}'); this.bestPot = Number(s.bestPot) || 0; this.banks = Number(s.banks) || 0; } catch { /* first run */ }
  }
  private save(): void {
    try { localStorage.setItem('havocbay-drift-kings', JSON.stringify({ bestPot: this.bestPot, banks: this.banks })); } catch { /* private mode */ }
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geo.translate(x, y, z);
      parts.push(geo);
    };
    add(0.5, 5, 0.5, AX - 4, 2.5, AZ, 0x8a929a);
    add(0.5, 5, 0.5, AX + 4, 2.5, AZ, 0x8a929a);
    add(9, 1, 0.5, AX, 4.6, AZ, 0x2b343d);
    add(9, 0.35, 0.55, AX, 4.1, AZ, 0xff9d2e);
    add(9, 0.35, 0.55, AX, 5.1, AZ, 0xff9d2e);
    for (const c of CORNERS) {
      add(0.6, 1.6, 0.6, c.x - 4.5, 0.8, c.z, 0xff9d2e);
      add(0.6, 1.6, 0.6, c.x + 4.5, 0.8, c.z, 0xff9d2e);
      add(9, 0.25, 4, c.x, 0.12, c.z, 0x3a2d1c);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private dist2(ax: number, az: number, bx: number, bz: number): number {
    const dx = ax - bx, dz = az - bz;
    return dx * dx + dz * dz;
  }
  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private cornerCount(): number {
    let n = 0;
    for (let i = 0; i < 5; i++) if (this.hit[i]) n++;
    return n;
  }
  private resetCornerMemory(): void {
    for (let i = 0; i < 5; i++) { this.lastHitAt[i] = -1e9; this.lastDx[i] = 0; this.lastDz[i] = 0; this.inCorner[i] = false; }
    this.cornerHits = 0; this.lastMem = ''; this.lastMemUntil = 0;
  }
  private hotCorners(): number {
    let n = 0;
    for (let i = 0; i < 5; i++) if (this.game.time - this.lastHitAt[i] < CORNER_MEM_S) n++;
    return n;
  }
  // Score one drifting entry into a corner. Returns the pot bonus; factor is
  // 2 opposite heading, 0.5 same heading again within CORNER_MEM_S, else 1.
  private scoreCorner(i: number, v: Vehicle): void {
    let dx = 0, dz = 0;
    try { const lv = v.body.linvel(); dx = lv.x; dz = lv.z; } catch { /* fall back to facing */ }
    const len = Math.hypot(dx, dz);
    if (len < 1) { dx = Math.sin(v.yaw); dz = Math.cos(v.yaw); } else { dx /= len; dz /= len; }
    const recent = this.game.time - this.lastHitAt[i] < CORNER_MEM_S && (this.lastDx[i] !== 0 || this.lastDz[i] !== 0);
    const dot = recent ? this.lastDx[i] * dx + this.lastDz[i] * dz : 0;
    let factor = 1; let tag = this.hit[i] ? 'FRESH LINE' : 'FIRST HIT';
    if (recent && dot < -0.5) { factor = 2; tag = 'OPPOSITE LINE x2'; }
    else if (recent && dot > 0.5) { factor = 0.5; tag = 'SAME LINE AGAIN x0.5'; }
    else if (recent) { tag = 'NEW ANGLE'; }
    const bonus = Math.round(CORNER_BASE * this.mult * factor);
    this.pot += bonus;
    if (this.pot > this.bestPot) this.bestPot = this.pot;
    this.lastHitAt[i] = this.game.time; this.lastDx[i] = dx; this.lastDz[i] = dz;
    this.inCorner[i] = true; this.hit[i] = true; this.cornerHits++;
    this.lastMem = `${tag} +${bonus}`; this.lastMemUntil = this.game.time + 3.5;
    this.game.hud.toast(`${CORNERS[i].name} - ${tag}`, `${bonus} dollars into the pot - ${this.cornerCount()}/5 corners, pot ${Math.round(this.pot)} x${this.mult.toFixed(1)}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }
  private projectedPay(): number {
    return Math.round(PAY.gig * Math.min(2, Math.max(0.25, 0.25 + this.pot / 400 + this.cornerCount() * 0.1)));
  }
  private sound(path: string, pos: THREE.Vector3 | undefined): void {
    try { (this.game as any).audio?.play(path, { volume: 0.55, position: pos }); } catch { /* audio optional */ }
  }
  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private start(): void {
    if (this.active || this.game.dead || this.game.time < this.cooldownUntil || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (this.dist2(v.position.x, v.position.z, AX, AZ) > OFFER_R * OFFER_R) return;
    this.active = true; this.pot = 0; this.mult = 1;
    this.hit = [false, false, false, false, false];
    this.resetCornerMemory();
    this.rivalCorner = 0; this.rivalDone = false; this.cutLeft = -1; this.wipePending = false;
    this.spawnRival();
    try { (this.game as any).wanted?.addHeat?.(15); } catch { /* wanted optional */ }
    try { (this.game as any).music?.setMood?.('drive'); } catch { /* music optional */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'drift-kings-canyon-run', text: 'Drift the canyon - build the pot, bank it before the rival cuts you' });
    this.game.hud.toast('DRIFT KINGS - POT OPEN', `Slide the 5 corners - crash above 60 km/h wipes the pot, bank at the mouth for up to ${PAY.gig * 2} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
  }

  private spawnRival(): void {
    let car: Vehicle | null = null;
    try { car = this.game.spawnVehicle('sports', new THREE.Vector3(AX - 9, 0.9, AZ + 4), Math.PI / 2, 0x22d3ee); }
    catch { try { car = this.game.spawnVehicle('sedan', new THREE.Vector3(AX - 9, 0.9, AZ + 4), Math.PI / 2, 0x22d3ee); } catch { car = null; } }
    if (!car) return;
    car.driver = 'ai';
    const driver = new Driver(car);
    driver.civilian = false; driver.obeySignals = false;
    driver.cruise = 23; driver.aggression = 0.7; driver.lane = 2.2;
    this.rival = { car, driver };
  }

  private clearRival(): void {
    if (!this.rival) return;
    const c = this.rival.car;
    this.rival = null;
    if (!c.destroyed && this.game.player.vehicle !== c) {
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
  }

  private wipePot(): void {
    const lost = Math.round(this.pot);
    this.pot = 0; this.mult = 1;
    this.game.hud.toast('POT WIPED OUT', `${lost} dollars gone - one more corner was one too many`);
    this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', this.game.player.position);
  }

  private bank(): void {
    if (!this.active || this.pot < BANK_MIN_POT) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player' || this.dist2(v.position.x, v.position.z, AX, AZ) > OFFER_R * OFFER_R) return;
    const pay = this.projectedPay();
    if (this.pot > this.bestPot) this.bestPot = this.pot;
    this.banks++;
    this.game.bus.emit('cash', { amount: pay, reason: 'drift kings bank' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'drift-kings-canyon-run', text: `Banked ${pay} dollars - pot ${Math.round(this.pot)}, ${this.cornerCount()}/5 corners` });
    this.game.hud.toast('POT BANKED', `+${pay} dollars - ${this.cornerCount()}/5 corners, pot was ${Math.round(this.pot)} dollars`);
    try { (this.game as any).wanted?.addHeat?.(20); } catch { /* wanted optional */ }
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', v.position);
    this.active = false; this.pot = 0; this.mult = 1; this.cutLeft = -1;
    this.clearRival();
    this.cooldownUntil = this.game.time + 20;
    this.save();
    this.setHud('');
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    const lost = Math.round(this.pot);
    this.pot = 0; this.mult = 1; this.cutLeft = -1;
    this.clearRival();
    this.cooldownUntil = this.game.time + 20;
    if (why === 'cut') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'drift-kings-canyon-run' });
      this.game.hud.toast('RIVAL CUT YOUR LINE', `The rival stole the run - ${lost} dollars unbanked`);
    } else if (why === 'left') {
      this.game.bus.emit('mission', { kind: 'fail', id: 'drift-kings-canyon-run' });
      this.game.hud.toast('RUN ABANDONED', `${lost} dollars unbanked - bank at the mouth next time`);
    }
    this.setHud('');
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const nearCam = this.dist2(cam.x, cam.z, AX, AZ) < NEAR * NEAR;
    this.group.visible = nearCam || this.active;
    if (!nearCam && !this.active) { this.setHud(''); this.bankRing.setVisible(false); this.beam.setVisible(false); for (const h of this.cornerRings) h.setVisible(false); return; }

    const v = this.game.player.vehicle;
    const interact = (this.game as any).interact as { offer?: (o: any) => void } | undefined;

    for (let i = 0; i < CORNERS.length; i++) {
      const c = CORNERS[i];
      const h = this.cornerRings[i];
      h.set(c.x, 0.06, c.z, 4);
      h.setColor(this.game.time - this.lastHitAt[i] < CORNER_MEM_S ? 0xffd23f : this.hit[i] ? 0x3cdc5a : 0xff9d2e);
      h.setVisible(true);
    }

    if (!this.active) {
      if (this.open() && v && !v.destroyed && !this.game.dead && v.driver === 'player'
        && this.game.time >= this.cooldownUntil
        && this.dist2(v.position.x, v.position.z, AX, AZ) < OFFER_R * OFFER_R) {
        this.bankRing.set(AX, 0.06, AZ, 3 + Math.sin(this.game.time * 5) * 0.3);
        this.bankRing.setColor(0xff9d2e); this.bankRing.setVisible(true);
        this.beam.setTRS(AX, 0, AZ, 1.4, 26, 1.4); this.beam.setVisible(true);
        if (interact?.offer) interact.offer({
          id: 'drift-kings-start', x: AX, y: 1.3, z: AZ, r: OFFER_R, priority: 6, vehicleOk: true,
          label: `Open a drift pot - 5 corners, bank up to ${PAY.gig * 2} dollars`,
          act: () => this.start(),
        });
        this.setHud(`DRIFT KINGS - ${this.bestPot ? `best pot ${Math.round(this.bestPot)} dollars - ` : ''}drift the canyon, bank at the mouth`);
        if (nearCam) this.game.frameBlips.push(this.blip);
      } else {
        this.bankRing.setVisible(false); this.beam.setVisible(false);
        this.setHud(this.open() ? '' : (v && !this.game.dead ? 'DRIFT KINGS CLOSED - opens 17:00-22:00' : ''));
        if (this.open() && nearCam && v && !this.game.dead && this.game.time >= this.cooldownUntil) this.game.frameBlips.push(this.blip);
      }
      return;
    }

    if (!v || v.destroyed || this.game.dead || v.driver !== 'player') { this.end(false, 'left'); return; }
    if (this.wipePending) { this.wipePending = false; this.lastWipeAt = this.game.time; this.wipePot(); }

    if (this.cutLeft >= 0) {
      this.cutLeft -= dt;
      if (this.cutLeft <= 0) { this.end(false, 'cut'); return; }
    }

    const drifting = v.slip > DRIFT_SLIP && v.speedKmh > 25;
    if (drifting) {
      this.mult = Math.min(5, this.mult + dt * 0.6);
      this.pot += dt * (4 + v.speedKmh * 0.1) * this.mult;
      if (this.pot > this.bestPot) this.bestPot = this.pot;
    } else {
      this.mult = Math.max(1, this.mult - dt * 1.2);
    }
    // Corner memory: re-arm when leaving a corner, pay once on a drifting
    // entry, so one loop cannot farm the same hit frame after frame.
    for (let i = 0; i < CORNERS.length; i++) {
      const inside = this.dist2(v.position.x, v.position.z, CORNERS[i].x, CORNERS[i].z) < CORNER_R * CORNER_R;
      if (!inside) { this.inCorner[i] = false; continue; }
      if (drifting && !this.inCorner[i]) this.scoreCorner(i, v);
    }

    this.blip.x = this.cutLeft >= 0 ? AX : v.position.x; this.blip.z = this.cutLeft >= 0 ? AZ : v.position.z;
    if (nearCam) this.game.frameBlips.push(this.blip);
    this.bankRing.set(AX, 0.06, AZ, this.cutLeft >= 0 ? 3 + Math.sin(this.game.time * 10) * 0.4 : 3);
    this.bankRing.setColor(this.cutLeft >= 0 ? 0xff2233 : 0x3cdc5a); this.bankRing.setVisible(true);
    this.beam.setTRS(AX, 0, AZ, 1.4, 26, 1.4); this.beam.setVisible(true);

    if (this.dist2(v.position.x, v.position.z, AX, AZ) < OFFER_R * OFFER_R && this.pot >= BANK_MIN_POT && interact?.offer) {
      interact.offer({
        id: 'drift-kings-bank', x: AX, y: 1.3, z: AZ, r: OFFER_R, priority: 7, vehicleOk: true, hold: 1.5,
        label: `Bank the pot - ${this.projectedPay()} dollars (${Math.round(this.pot)} pot, ${this.cornerCount()}/5 corners)`,
        act: () => this.bank(),
      });
    }

    const cutTxt = this.cutLeft >= 0 ? ` RIVAL CUT ${Math.ceil(this.cutLeft)}s - BANK NOW` : this.rivalDone ? ' rival done' : ` rival corner ${Math.min(this.rivalCorner + 1, 5)}/5`;
    const memTxt = this.game.time < this.lastMemUntil ? ` - ${this.lastMem}` : this.hotCorners() > 0 ? ' - hot corners: reverse = x2, same = x0.5' : '';
    this.setHud(`POT ${Math.round(this.pot)} dollars x${this.mult.toFixed(1)} - ${this.cornerCount()}/5 corners - bank ${this.projectedPay()}${cutTxt}${memTxt}`);
  }

  fixedUpdate(dt: number): void {
    if (!this.active || !this.rival || this.disposed) return;
    const r = this.rival;
    if (r.car.destroyed || this.game.player.vehicle === r.car) return;
    if (this.cutLeft >= 0) {
      this.rivalGoal.set(this.game.player.position.x, 1, this.game.player.position.z);
      r.driver.goal = this.rivalGoal;
      r.driver.cruise = 26; r.driver.aggression = 1;
    } else if (!this.rivalDone) {
      const target = CORNERS[Math.min(this.rivalCorner, CORNERS.length - 1)];
      this.rivalGoal.set(target.x, 1, target.z);
      r.driver.goal = this.rivalGoal;
      r.driver.cruise = 23;
      if (this.dist2(r.car.position.x, r.car.position.z, target.x, target.z) < 14 * 14) {
        this.rivalCorner++;
        if (this.rivalCorner >= CORNERS.length) {
          this.rivalDone = true;
          r.driver.hold = true;
          this.game.hud.toast('RIVAL FINISHES THE CANYON', 'Bank now or lose the pot - 10 seconds');
          this.cutLeft = 10;
        } else if (this.rivalCorner === 3 && this.cutLeft < 0) {
          this.cutLeft = 20;
          this.game.hud.toast('RIVAL CUTS YOUR LINE', 'The rival is coming for you - bank in 20 seconds');
        }
      }
    }
    try { r.driver.update(dt, this.game.vehicles); } catch { /* driver glitch: keep racing */ }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      pot: Math.round(this.pot),
      mult: +this.mult.toFixed(1),
      corners: this.cornerCount(),
      cornerHits: this.cornerHits,
      hotCorners: this.hotCorners(),
      lastMemory: this.game.time < this.lastMemUntil ? this.lastMem : '',
      projectedPay: this.projectedPay(),
      rivalCorner: this.rivalCorner,
      rivalDone: this.rivalDone,
      cutLeft: this.cutLeft,
      bestPot: Math.round(this.bestPot),
      banks: this.banks,
      open: this.open(),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.bankRing?.remove();
    this.beam?.remove();
    for (const h of this.cornerRings) h?.remove();
    this.cornerRings.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).driftKingsCanyonRun;
  }
}
