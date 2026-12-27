/**
 * S1712 - Wet Paint Getaway: every colour is a clue.
 * Cops chase the COLOUR of your car, not you. Start a 4-minute chase at the
 * PAINT stalls on the flat at (907, 216), then spray a fresh colour at one
 * of three stalls to break their lock. Each repaint costs PAY.petty, pays
 * PAY.job, adds a fresh clue (heat) and re-locks the cops onto the new
 * colour after a 12 s grace. While a cop is close and your colour is locked,
 * the clock loses 10 s and heat rises by 15. Two repaints and surviving the
 * clock pays PAY.gig clean; fewer repaints pays PAY.job.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { VEHICLE_SPECS } from '../entities/Vehicle';
import { Driver } from '../ai/Driver';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 907, CZ = 216; // flat dry ground (was 287, 749 - open sea)
const RUN_S = 240;
const OPEN_H = 17, CLOSE_H = 23;
const OFFER_R = 10;
const GRACE_S = 12;
const LOCK_RANGE = 50;
const PAINTS = [0xd8121f, 0x1f6fd8, 0xf5c518, 0x19c37d, 0xff7a1a, 0xb14aed, 0xe8e8ec, 0x111318, 0x22d3ee, 0xff4fa3];
const PAINT_NAMES = ['CRIMSON', 'COBALT', 'SUNSET YELLOW', 'VERDE', 'TANGERINE', 'ULTRAVIOLET', 'GHOST WHITE', 'MIDNIGHT', 'CYAN RUSH', 'BUBBLEGUM'];
const STALLS = [
  { x: CX - 16, z: CZ, name: 'WEST SPRAY' },
  { x: CX, z: CZ, name: 'PAINT HQ' },
  { x: CX + 16, z: CZ, name: 'EAST SPRAY' },
];

interface Cop { car: Vehicle; driver: Driver; goal: THREE.Vector3 }

export class WetPaintGetaway implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private orbs: InstBatch | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff4fa3', size: 9 };
  private disposed = false;
  private gy = 0; // ground height at CX, CZ (~0.9 m - not sea level)
  private active = false;
  private timeLeft = 0;
  private repaints = 0;
  private lockColour = 0;
  private locked = false;
  private graceLeft = 0;
  private penaltyCd = 0;
  private checkAcc = 0;
  private cooldownUntil = 0;
  private cops: Cop[] = [];
  private geo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).wetPaintGetaway = this;
    this.group.name = 'wet-paint-getaway';
    this.game.gfx.scene.add(this.group);
    this.gy = Math.max(0, game.city.heightAt(CX, CZ));
    this.build();
    for (const s of STALLS) this.rings.push(inst.add('ring', { x: s.x, y: this.gy + 0.06, z: s.z, scale: 3, color: 0xff4fa3, owner: this.group }));
    // One colour batch: three swatch dots under each stall, set once.
    this.orbs = inst.batch('orb', 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    const m = new THREE.Matrix4();
    let i = 0;
    for (const s of STALLS) for (let k = 0; k < 3; k++) {
      m.makeTranslation(s.x - 1.6 + k * 1.6, this.gy + 0.35, s.z + 1.8);
      this.orbs.setMatrixAt(i, m);
      this.orbs.setColorAt(i, new THREE.Color(PAINTS[(i * 3 + 1) % PAINTS.length]));
      i++;
    }
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffb3d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      d.style.display = 'none';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'busted'); });
  }

  private build(): void {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const c = new THREE.Color(color);
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let j = 0; j < n; j++) { arr[j * 3] = c.r; arr[j * 3 + 1] = c.g; arr[j * 3 + 2] = c.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      g.translate(x, y, z);
      parts.push(g);
    };
    for (const s of STALLS) {
      add(7, 0.22, 5.5, s.x, 0.11, s.z, 0x22262e);          // pad
      add(7, 0.28, 0.28, s.x, 2.7, s.z - 2.6, 0xff4fa3);     // canopy bars
      add(7, 0.28, 0.28, s.x, 2.7, s.z + 2.6, 0xff4fa3);
      add(0.24, 2.7, 0.24, s.x - 3.3, 1.35, s.z - 2.6, 0x9aa2ab);
      add(0.24, 2.7, 0.24, s.x + 3.3, 1.35, s.z - 2.6, 0x9aa2ab);
      add(0.24, 2.7, 0.24, s.x - 3.3, 1.35, s.z + 2.6, 0x9aa2ab);
      add(0.24, 2.7, 0.24, s.x + 3.3, 1.35, s.z + 2.6, 0x9aa2ab);
      add(1.8, 1.1, 0.6, s.x, 0.55, s.z - 1.1, 0x36424d);    // spray cabinet
      add(0.45, 1.5, 0.45, s.x + 2.3, 0.75, s.z + 1.5, 0xd8b13a); // paint drum
      add(0.45, 1.5, 0.45, s.x - 2.3, 0.75, s.z + 1.5, 0x3a6fd8);
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geo = merged;
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.3 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.position.y = this.gy; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    for (const s of STALLS) {
      props.add(this.group, 'stall', { x: s.x, z: s.z - 3.4, rotY: Math.PI, text: 'WET PAINT', color: 0xff4fa3 });
    }
    props.add(this.group, 'neon', { x: CX, y: this.gy + 4.4, z: CZ - 3.6, rotY: Math.PI, text: 'PAINT', color: 0xff4fa3 });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 5, color: 0xffd98a });
    props.add(this.group, 'barrels', { x: CX + 9, z: CZ - 1, rotY: 0.4, color: 0x2f8f5b });
  }

  private dist2(ax: number, az: number, bx: number, bz: number): number {
    const dx = ax - bx, dz = az - bz; return dx * dx + dz * dz;
  }
  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private curPaint(v: Vehicle | null): number {
    if (!v) return 0;
    try { return v.bodyMat?.color?.getHex?.() ?? 0; } catch { return 0; }
  }
  private addHeat(h: number): void { try { (this.game as any).wanted?.addHeat?.(h); } catch { /* heat optional */ } }
  private sound(path: string, vol = 0.5): void {
    try { (this.game as any).audio?.play(path, { volume: vol, position: this.game.player.position }); } catch { /* no audio */ }
  }

  busy(): boolean { return this.active; }

  private start(): void {
    if (this.active || this.game.dead || this.game.time < this.cooldownUntil || !this.open()) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (this.dist2(v.position.x, v.position.z, CX, CZ) > OFFER_R * OFFER_R) return;
    this.active = true; this.timeLeft = RUN_S; this.repaints = 0;
    this.lockColour = this.curPaint(v); this.locked = true; this.graceLeft = 0; this.penaltyCd = 0; this.checkAcc = 0;
    this.spawnCops();
    this.game.bus.emit('mission', { kind: 'start', id: 'wet-paint-getaway', text: `Wet Paint Getaway - 4 minutes, repaint twice to break the colour lock` });
    this.game.hud.toast('WET PAINT GETAWAY', `Cops are chasing ${this.paintName(this.lockColour)} - repaint at a stall to break the lock`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
  }

  private paintName(hex: number): string {
    const i = PAINTS.indexOf(hex);
    return i >= 0 ? PAINT_NAMES[i] : 'YOUR COLOUR';
  }

  private spawnCops(): void {
    this.clearCops();
    const kind = 'police' in VEHICLE_SPECS ? 'police' : 'sedan';
    const p = this.game.player.position;
    const spots = [{ dx: 70, dz: 0 }, { dx: -70, dz: 0 }, { dx: 0, dz: 70 }];
    for (const s of spots) {
      try {
        const car = this.game.spawnVehicle(kind, new THREE.Vector3(p.x + s.dx, 0.9, p.z + s.dz), Math.atan2(-s.dx, -s.dz));
        if (!car || car.destroyed) continue;
        car.driver = 'ai'; car.siren = true; car.input.handbrake = false;
        const driver = new Driver(car);
        driver.lane = 2.2; driver.cruise = 28; driver.aggression = 0.6; driver.obeySignals = false;
        driver.goal = new THREE.Vector3(p.x, 0.9, p.z);
        this.cops.push({ car, driver, goal: driver.goal });
      } catch { /* spawn failed - fewer cops is fine */ }
    }
    if (this.cops.length === 0) this.game.hud.toast('WET PAINT GETAWAY', 'No cop cars available - chase the clock anyway');
  }

  private clearCops(): void {
    for (const c of this.cops) {
      if (!c.car.destroyed && this.game.player.vehicle !== c.car) {
        try { c.car.input.throttle = 0; c.car.input.steer = 0; c.car.input.handbrake = true; this.game.removeVehicle(c.car); } catch { /* gone */ }
      }
    }
    this.cops.length = 0;
  }

  private repaint(stall: { x: number; z: number; name: string }): void {
    if (!this.active) return;
    const v = this.game.player.vehicle;
    if (!v || v.destroyed || v.driver !== 'player') return;
    if (v.spec.fixedPaint) { this.game.hud.toast('CANNOT RESPRAY', 'That paint is factory-fixed'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for spray`); return; }
    const cur = this.curPaint(v);
    let pool = PAINTS.filter((c) => c !== cur && c !== this.lockColour);
    if (pool.length === 0) pool = PAINTS.filter((c) => c !== cur);
    const paint = pool[Math.floor(Math.random() * pool.length)] ?? PAINTS[0];
    let done = false;
    const shop = this.game.feature('ModShop') as any;
    if (shop && typeof shop.respray === 'function') { try { done = shop.respray(v, paint) !== false; } catch { done = false; } }
    if (!done) { try { v.bodyMat.color.setHex(paint); } catch { /* paint swapped mid-load */ } }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'wet paint spray' });
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'wet paint repaint' });
    this.addHeat(10);
    this.repaints++;
    this.lockColour = paint; this.locked = false; this.graceLeft = GRACE_S; this.penaltyCd = 0;
    this.game.hud.toast(`${stall.name} - RESPRAYED`, `${this.paintName(paint)} - lock broken, +${PAY.job} dollars, fresh clue +10 heat`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private end(ok: boolean, why: string): void {
    if (!this.active) return;
    this.active = false;
    this.clearCops();
    this.cooldownUntil = this.game.time + 15;
    if (ok) {
      const clean = this.repaints >= 2;
      const pay = clean ? PAY.gig : PAY.job;
      this.game.bus.emit('cash', { amount: pay, reason: clean ? 'wet paint clean escape' : 'wet paint escape' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wet-paint-getaway', text: clean ? `Clean escape - +${PAY.gig} dollars` : `Escaped - +${PAY.job} dollars` });
      this.game.hud.toast(clean ? 'CLEAN ESCAPE' : 'ESCAPED', clean ? `Two repaints broke the lock - +${PAY.gig} dollars` : `Colour still known - +${PAY.job} dollars, repaint twice next time`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wet-paint-getaway', text: why === 'timeout' ? 'Out of time' : 'Busted' });
      this.game.hud.toast('WET PAINT GETAWAY', why === 'timeout' ? 'Out of time - the trail went cold' : 'Busted - paint dried');
    }
    this.setHud('');
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private colourCheck(): void {
    const v = this.game.player.vehicle;
    if (!v || v.destroyed) return;
    if (this.penaltyCd > 0) this.penaltyCd -= 1;
    if (!this.locked) {
      if (this.graceLeft > 0) this.graceLeft -= 1;
      if (this.graceLeft <= 0) { this.lockColour = this.curPaint(v); this.locked = true; this.game.hud.toast('COLOUR RE-LOCKED', `Cops have your ${this.paintName(this.lockColour)} again`); }
      return;
    }
    let nearest = Infinity;
    for (const c of this.cops) {
      if (c.car.destroyed) continue;
      nearest = Math.min(nearest, this.dist2(c.car.position.x, c.car.position.z, v.position.x, v.position.z));
    }
    if (nearest < LOCK_RANGE * LOCK_RANGE && this.penaltyCd <= 0) {
      this.penaltyCd = 10;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.addHeat(15);
      this.game.hud.toast('COLOUR MATCHED', 'A cop matched your paint - 10 s lost, +15 heat');
      this.sound('/assets/audio/kenney-interface-sounds/negative_001.ogg', 0.45);
    }
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    if (this.dist2(cam.x, cam.z, CX, CZ) > 320 * 320) { this.group.visible = false; return; }
    this.group.visible = true;
    const interact = (this.game as any).interact as { offer?: (o: any) => void } | undefined;
    const v = this.game.player.vehicle;
    const open = this.open();

    if (!this.active) {
      const pulse = 3 + Math.sin(this.game.time * 5) * 0.3;
      for (let i = 0; i < this.rings.length; i++) {
        this.rings[i].set(STALLS[i].x, this.gy + 0.06, STALLS[i].z, pulse);
        this.rings[i].setColor(open ? 0xff4fa3 : 0x445566);
        this.rings[i].setVisible(true);
      }
      if (open && v && !v.destroyed && v.driver === 'player' && !this.game.dead && this.game.time >= this.cooldownUntil
        && this.dist2(v.position.x, v.position.z, CX, CZ) < OFFER_R * OFFER_R && interact?.offer) {
        interact.offer({
          id: 'wet-paint-start', x: CX, y: 1.3, z: CZ, r: OFFER_R, priority: 6, vehicleOk: true,
          label: `Wet Paint Getaway - 4 minutes, finish ${PAY.gig} dollars`,
          act: () => this.start(),
        });
        this.setHud(`WET PAINT ${OPEN_H}:00-${CLOSE_H}:00 - drive in to start - cops chase your colour`);
      } else if (open) {
        this.setHud('WET PAINT stalls open - start the getaway from a car');
      } else {
        this.setHud('');
      }
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = open ? '#ff4fa3' : '#667788';
      this.game.frameBlips.push(this.blip);
      return;
    }

    // Active chase.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(true, 'timeout'); return; }
    if (!v || v.destroyed || v.driver !== 'player' || this.game.dead) { this.end(false, 'busted'); return; }
    for (const s of STALLS) {
      const d = this.dist2(v.position.x, v.position.z, s.x, s.z);
      const idx = STALLS.indexOf(s);
      this.rings[idx].set(s.x, this.gy + 0.06, s.z, 3 + Math.sin(this.game.time * 6) * 0.35);
      this.rings[idx].setColor(d < OFFER_R * OFFER_R ? 0x19c37d : 0xff4fa3);
      this.rings[idx].setVisible(true);
    }
    // Nearest stall gets the one blip.
    let best = STALLS[1], bd = Infinity;
    for (const s of STALLS) { const d = this.dist2(v.position.x, v.position.z, s.x, s.z); if (d < bd) { bd = d; best = s; } }
    this.blip.x = best.x; this.blip.z = best.z; this.blip.color = '#19c37d';
    this.game.frameBlips.push(this.blip);
    if (interact?.offer) {
      for (const s of STALLS) {
        if (this.dist2(v.position.x, v.position.z, s.x, s.z) < OFFER_R * OFFER_R) {
          interact.offer({
            id: `wet-paint-repaint-${s.x}`, x: s.x, y: 1.3, z: s.z, r: OFFER_R, priority: 6, vehicleOk: true,
            label: `Respray at ${s.name} - ${PAY.petty} dollars, +${PAY.job} dollars, break the lock`,
            act: () => this.repaint(s),
          });
        }
      }
    }
    this.setHud(`${this.locked ? 'LOCKED' : 'LOCK BROKEN'} ${this.paintName(this.lockColour)} - repaints ${this.repaints}/2 - ${Math.ceil(this.timeLeft)}s`);
    // Cops chase the player's live position (one shared scratch per cop).
    for (const c of this.cops) {
      if (c.car.destroyed || !c.car.body.isValid()) continue;
      c.goal.set(v.position.x, 0.9, v.position.z);
      try { c.driver.update(dt, this.game.vehicles); } catch { /* driver hiccup */ }
    }
    // Colour check at 1 Hz.
    this.checkAcc += dt;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.colourCheck(); }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cops: this.cops.length, repaints: this.repaints, locked: this.locked, lockColour: this.lockColour, timeLeft: Math.ceil(this.timeLeft), open: this.open() };
  }

  dispose(): void {
    this.disposed = true;
    this.clearCops();
    this.game.gfx.scene.remove(this.group);
    this.geo?.dispose();
    for (const r of this.rings) r.remove();
    this.orbs?.dispose();
    this.hud?.remove();
    delete (this.game as any).wetPaintGetaway;
  }
}
