/**
 * S661 — Ferry Commuter: punch the clock on the water.
 * At the pier ferry terminal (262, 620, by the FerryFleet berth at 262, 640)
 * buy a 3-minute commuter shift for PAY.petty. Board the ferry, then serve
 * 4 blipped passengers in order — each a hold-to-work 1 s offer paying
 * PAY.petty — finishing pays PAY.job. Each passenger has a 60 s departure
 * window; miss one (or run out the 3 minutes) and the shift ends early.
 * Polls game.ferries / game.ferryFare with ?. only for dock status flavour;
 * never depends on them. One blip, one ring, ped pool of at most 4.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const TERM = { x: 262, z: 620 };
const PIER = { x: 262, z: 640 };
const SHIFT_TIME = 180;
const DEPARTURE_WINDOW = 60;
const BOARD_WINDOW = 30;
const NEAR = 300;
const GOAL = 4;

// Boarding / alighting points along the pier, in service order.
const STOPS: readonly { x: number; z: number; kind: string; dest: string }[] = [
  { x: 258, z: 630, kind: 'BOARD', dest: 'Fortuna commuter' },
  { x: 266, z: 640, kind: 'ALIGHT', dest: 'pier shops' },
  { x: 258, z: 652, kind: 'BOARD', dest: 'harbour worker' },
  { x: 266, z: 662, kind: 'ALIGHT', dest: 'town-centre shopper' },
];
const NAMES = ['Marta', 'Des', 'Priya', 'Tom'];

export class FerryCommuter implements System {
  static anchor = { x: TERM.x, z: TERM.z, r: 90 };
  private group = new THREE.Group();
  private termRing!: InstHandle;
  private stopRing!: InstHandle;
  private stopBeam!: InstHandle;
  private blip: Blip = { x: TERM.x, z: TERM.z, color: '#7fe8ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'board' | 'serve' = 'serve';
  private index = 0;
  private timeLeft = 0;
  private windowLeft = 0;
  private shifts = 0;
  private peds: CharacterModel[] = [];
  private pedActive = false;
  private groundY = 0.2;

  constructor(private game: Game) {
    (game as any).ferryCommuter = this;
    this.group.name = 'ferry-commuter';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.termRing = inst.add('ring', { x: TERM.x, y: 0.3, z: TERM.z, scale: 3, color: 0x7fe8ff, owner: this.group });
    this.stopRing = inst.add('ring', { x: PIER.x, y: 0.3, z: PIER.z, scale: 2.2, color: 0xffd23f, owner: this.group, visible: false });
    this.stopBeam = inst.add('beam', { x: PIER.x, y: 0.3, z: PIER.z, sx: 0.5, sy: 7, sz: 0.5, color: 0xffd23f, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift(false, 'Shift over - you went down'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ferry-commuter', name: 'FERRY SHIFT', glyph: 'F', bg: '#14525f',
        rows: () => [
          { t: 'Ferry Commuter', s: this.active ? `Passenger ${Math.min(this.index + 1, GOAL)}/${GOAL} - ${Math.ceil(this.windowLeft)}s to departure` : '3 minutes, 4 passengers, board first', c: '#7fe8ff' },
          { t: 'Buy a shift', s: this.active ? 'Shift live' : `${PAY.petty} dollars - finish pays ${PAY.job} dollars`, act: () => this.buyShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, phase: this.active ? this.phase : 'idle',
      index: this.index, timeLeft: Math.max(0, Math.round(this.timeLeft)), windowLeft: Math.max(0, Math.round(this.windowLeft)),
      shifts: this.shifts, peds: this.peds.length, ferry: this.ferryStatus() };
  }

  busy(): boolean { return this.active; }

  // FerryFleet (game.ferries) / FerryFare (game.ferryFare): flavour only, ?. everywhere.
  private ferryStatus(): string {
    try {
      const f = (this.game as any).ferries;
      const d = typeof f?.debug === 'function' ? f.debug() : null;
      if (d && Array.isArray(d.ferries)) {
        for (const v of d.ferries) if (typeof v.x === 'number' && Math.hypot(v.x - PIER.x, v.z - PIER.z) < 40) return v.state === 'dwell' ? 'docked' : 'sailing';
      }
      const ff = (this.game as any).ferryFare;
      if (typeof ff?.debug === 'function' && ff.debug()?.running) return 'fare-run-live';
    } catch { /* optional */ }
    return 'unknown';
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* */ }
    return 0.2;
  }

  private buildDressing() {
    // Ticket booth + gangway platform: one merged mesh per material, built once.
    const booth: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const canopy: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    const gy = this.ground(TERM.x, TERM.z);
    this.groundY = gy;
    add(booth, TERM.x, gy + 1.1, TERM.z, 3.4, 2.2, 2.6);
    add(booth, TERM.x + 5, gy + 0.35, TERM.z + 8, 10, 0.7, 3.2);        // gangway platform
    add(trim, TERM.x, gy + 2.25, TERM.z, 3.6, 0.15, 2.8);
    add(trim, TERM.x, gy + 0.12, TERM.z + 1.0, 1.6, 0.24, 0.5);          // counter lip
    add(canopy, TERM.x, gy + 2.7, TERM.z, 4.0, 0.12, 3.2);
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(booth, mats.std({ color: 0x1a7a8a, roughness: 0.6 }), 'commuter-booth');
    mk(trim, mats.std({ color: 0xd9a83a, roughness: 0.45, metalness: 0.3 }), 'commuter-trim');
    mk(canopy, mats.std({ color: 0x1c3a5e, roughness: 0.7 }), 'commuter-canopy');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private buyShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - TERM.x, p.z - TERM.z) > 8) { this.game.hud.toast('FERRY SHIFT', 'Go to the ferry terminal booth first'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed for a shift`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'ferry commuter shift' });
    this.active = true; this.phase = 'board'; this.index = 0;
    this.timeLeft = SHIFT_TIME; this.windowLeft = BOARD_WINDOW;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-commuter', text: 'Board the ferry, then serve 4 passengers' });
    this.game.hud.toast('SHIFT BOUGHT', `Board at the pier - 4 passengers, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private boardFerry() {
    if (!this.active || this.phase !== 'board') return;
    this.phase = 'serve'; this.index = 0; this.windowLeft = DEPARTURE_WINDOW;
    this.game.hud.toast('ABOARD!', 'First passenger is waiting - serve them before departure');
    this.activatePassenger();
  }

  private activatePassenger() {
    const s = STOPS[this.index];
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.stopRing.set(s.x, this.groundY + 0.06, s.z, 2.2); this.stopRing.setVisible(true);
    this.stopBeam.set(s.x, this.groundY, s.z, 1); this.stopBeam.setVisible(true);
    // Ped pool: at most GOAL models, created once per shift and reused.
    if (!this.peds[this.index]) {
      const m = new CharacterModel(this.index % 2 ? MODELS.woman : MODELS.man);
      try { m.applyLook(randomLook('casual', this.index % 2 === 1, () => 0.21 + this.index * 0.13)); } catch { /* default look */ }
      this.group.add(m.object);
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.peds[this.index] = m;
    }
    const m = this.peds[this.index];
    m.object.visible = true;
    m.object.position.set(s.x, this.groundY, s.z);
    m.object.rotation.y = Math.PI;
    this.pedActive = true;
    try { m.play('idle', 0.1); } catch { /* clip optional */ }
  }

  private servePassenger() {
    if (!this.active || this.phase !== 'serve') return;
    const s = STOPS[this.index];
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'ferry passenger served' });
    this.game.hud.toast(`${s.kind} ${this.index + 1}/${GOAL}`, `${NAMES[this.index]} (${s.dest}) - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    const m = this.peds[this.index];
    if (m) { m.object.visible = false; try { m.play('idle', 0); } catch { /* */ } }
    this.pedActive = false;
    this.index++;
    if (this.index >= GOAL) { this.finishShift(); return; }
    this.windowLeft = DEPARTURE_WINDOW;
    this.activatePassenger();
  }

  private finishShift() {
    this.shifts++;
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry commuter shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-commuter', text: `All 4 passengers served - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `All 4 passengers served - +${PAY.job} dollars`);
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active && !_ok) { this.setHud(''); return; }
    this.active = false;
    this.stopRing.setVisible(false); this.stopBeam.setVisible(false);
    for (const m of this.peds) m.object.visible = false;
    this.pedActive = false;
    this.setHud('');
    if (!_ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-commuter', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - TERM.x, cam.z - TERM.z) < NEAR;
    this.group.visible = camNear || this.active;
    this.termRing.set(TERM.x, this.groundY + 0.06, TERM.z, 3 + Math.sin(this.game.time * 3) * 0.3);
    this.termRing.setVisible(camNear && !this.active);
    if (!this.active) {
      if (!camNear) return;
      this.blip.x = TERM.x; this.blip.z = TERM.z; this.blip.color = '#7fe8ff'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - TERM.x) ** 2 + (p.z - TERM.z) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'ferry-commuter-buy', x: TERM.x, y: this.groundY + 1, z: TERM.z, r: 5, priority: 4,
          label: `Buy a ferry shift - ${PAY.petty} dollars, finish pays ${PAY.job} dollars`,
          act: () => this.buyShift(),
        });
      }
      return;
    }
    // Live shift: one blip, one ring, timers.
    this.timeLeft -= dt;
    this.windowLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'The 3-minute shift ran out'); return; }
    if (this.windowLeft <= 0) {
      if (this.phase === 'board') this.endShift(false, 'The ferry left without you boarding');
      else this.endShift(false, `${NAMES[this.index]} missed their departure - shift over`);
      return;
    }
    const p = this.game.player.position;
    const dock = this.ferryStatus();
    if (this.phase === 'board') {
      this.blip.x = PIER.x; this.blip.z = PIER.z; this.blip.color = '#7fe8ff'; this.blip.size = 9;
      this.stopRing.set(PIER.x, this.groundY + 0.06, PIER.z, 2.2 + Math.sin(this.game.time * 5) * 0.3);
      this.stopRing.setVisible(true);
      this.stopBeam.set(PIER.x, this.groundY, PIER.z, 1); this.stopBeam.setVisible(true);
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - PIER.x) ** 2 + (p.z - PIER.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'ferry-commuter-board', x: PIER.x, y: this.groundY + 1, z: PIER.z, r: 3.5, priority: 5, hold: 1,
          label: `Board the ferry - hold to board (${dock})`,
          act: () => this.boardFerry(),
        });
      }
      this.setHud(`BOARD THE FERRY - ${Math.ceil(this.windowLeft)}s before it sails - shift ${Math.ceil(this.timeLeft)}s left`);
    } else {
      const s = STOPS[this.index];
      this.game.frameBlips.push(this.blip);
      this.stopRing.set(s.x, this.groundY + 0.06, s.z, 2.2 + Math.sin(this.game.time * 5) * 0.3);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25) {
        (this.game as any).interact?.offer({
          id: 'ferry-commuter-serve', x: s.x, y: this.groundY + 1, z: s.z, r: 3.5, priority: 5, hold: 1,
          label: `${s.kind} ${this.index + 1}/${GOAL} - ${NAMES[this.index]} (${s.dest}) - hold to work, +${PAY.petty} dollars`,
          act: () => this.servePassenger(),
        });
      }
      if (this.pedActive && this.peds[this.index] && Math.hypot(cam.x - s.x, cam.z - s.z) < 150) {
        try { this.peds[this.index].update(dt); } catch { /* model not ready */ }
      }
      this.setHud(`${s.kind} ${this.index + 1}/${GOAL} - ${NAMES[this.index]} (${s.dest}) - departure in ${Math.ceil(this.windowLeft)}s - shift ${Math.ceil(this.timeLeft)}s left`);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const m of this.peds) { this.group.remove(m.object); }
    this.peds.length = 0;
    try { this.termRing.remove(); this.stopRing.remove(); this.stopBeam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).ferryCommuter;
  }
}
