/**
 * S853 [V1] - Casino Boat Chip Runner Pro: chips, cabin, no counting.
 * At the casino boat dock (fallback 205, -82; 19:00-23:00) an interact.offer
 * (vehicleOk) starts a 4-minute chip run: 5 blipped cabin stops in order
 * from the dock to (208, -41), hold to work 1 s to drop a chip bag at each
 * for PAY.petty (a high roller, 20% per stop, pays double). After a drop a
 * card counter (35% per stop, guaranteed once) watches the bag: hold to
 * work 1 s to palm it, or heat rises 0.5 star (addHeat(50)) when the window
 * runs out. Finish all 5 in time for PAY.gig. One van, one blip, one ring.
 * Consults CasinoChipRunner / CasinoBoat / Boats via game.feature('...')?..
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const DX = 205, DZ = -94; // dock on the pavement, 12 m south of street z=-82
const NEAR = 300;
const RUN_SECONDS = 240;
const COUNTER_WINDOW = 15;
const STOPS: readonly { name: string; x: number; z: number }[] = [
  { name: 'Cabin 1 - Dock', x: 201, z: -80 },
  { name: 'Cabin 2 - Aft', x: 212, z: -72 },
  { name: 'Cabin 3 - Saloon', x: 199, z: -63 },
  { name: 'Cabin 4 - Deck', x: 212, z: -53 },
  { name: 'Cabin 5 - Bow', x: 208, z: -41 },
];

interface Stop { counter: boolean; high: boolean; }

export class CasinoBoatChipRunnerPro implements System {
  static anchor = { x: DX, z: DZ, r: 70 };
  private group = new THREE.Group();
  private dockRing!: InstHandle;
  private stopRing!: InstHandle;
  private bag!: InstHandle;
  private blip: Blip = { x: DX, z: DZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'drop' | 'counter' = 'drop';
  private stops: Stop[] = [];
  private index = 0;
  private dropped = 0;
  private palmed = 0;
  private timeLeft = 0;
  private counterLeft = 0;
  private runs = 0;
  private car: Vehicle | null = null;
  private chipRunnerLive = false;
  private boatInfo = { x: DX, z: DZ, aboard: false };
  private boatsCount = 0;

  constructor(private game: Game) {
    (game as any).casinoBoatChipRunnerPro = this;
    this.group.name = 'casino-boat-chip-runner-pro';
    game.gfx.scene.add(this.group);
    this.buildDock();
    this.dockRing = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.stopRing = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.bag = inst.add('box', { x: DX, y: 0.4, z: DZ, sx: 0.7, sy: 0.5, sz: 0.5, color: 0xc9a227, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9c4;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRun(false, 'You went down on the dock'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'boat-chip-runner', name: 'BOAT CHIP RUN', glyph: 'C', bg: '#5a1016',
        rows: () => [
          { t: 'Casino Boat Chip Runner', s: this.active ? `Cabin ${this.index + 1}/5 - ${Math.ceil(this.timeLeft)}s left` : '19:00-23:00, 5 cabins, finish pays gig', c: '#ffd23f' },
          { t: 'Start a chip run', s: this.active ? 'Run live' : `5 cabins - finish pays ${PAY.gig} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDock() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      const n = g.attributes.position.count, a = new Float32Array(n * 3), c = new THREE.Color(hex);
      for (let i = 0; i < n; i++) a.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(a, 3));
      g.translate(x, y, z); parts.push(g);
    };
    // Gangway plank, chip-bag table, crate stack, canopy posts and sign board.
    add(DX, 0.25, DZ, 3.2, 0.5, 1.2, 0x6a4630);
    add(DX - 3, 0.55, DZ, 2.4, 1.1, 1.2, 0x4a2a18);
    add(DX - 3, 1.12, DZ, 2.6, 0.08, 1.4, 0xc9a227);
    add(DX + 3.4, 0.5, DZ + 1, 1.1, 1.0, 1.1, 0x8a5a2a);
    add(DX + 3.4, 1.05, DZ + 1, 0.9, 0.9, 0.9, 0x2456a8);
    add(DX - 3.4, 0.5, DZ + 1, 1.1, 1.0, 1.1, 0xc2262c);
    for (const sx of [-1.6, 1.6]) { add(DX + sx, 2, DZ - 1.6, 0.2, 4, 0.2, 0xc9a227); add(DX + sx, 4.05, DZ - 1.6, 0.24, 0.15, 3.4, 0x2a1a22); }
    add(DX, 4.6, DZ - 1.6, 4.2, 0.9, 0.15, 0xff3aa8);
    add(DX, 0.12, DZ + 2.2, 8, 0.24, 1.6, 0x3a3c40);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.15 }));
    mesh.name = 'boat-chip-dock'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 23; }

  /** Consult sibling features defensively; never required for the run. */
  private pollFeatures() {
    try {
      const cr = this.game.feature<{ debug?: () => { active?: boolean; visible?: boolean } }>('CasinoChipRunner');
      this.chipRunnerLive = typeof cr?.debug === 'function' ? cr.debug().active === true : false;
    } catch { this.chipRunnerLive = false; }
    try {
      const cb = this.game.feature<{ debug?: () => { x?: number; z?: number; aboard?: boolean; active?: boolean } }>('CasinoBoat');
      const d = typeof cb?.debug === 'function' ? cb.debug() : null;
      if (d && typeof d.x === 'number' && typeof d.z === 'number') this.boatInfo = { x: d.x, z: d.z, aboard: d.aboard === true };
    } catch { /* boat optional */ }
    try {
      const boats = this.game.feature<{ boats?: unknown[]; active?: unknown }>('Boats') as { boats?: unknown[] } | undefined;
      this.boatsCount = Array.isArray(boats?.boats) ? boats.boats.length : 0;
    } catch { this.boatsCount = 0; }
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead) return;
    if (!this.openHours()) { this.game.hud.toast('CHIP RUN CLOSED', 'The boat dock runs 19:00-23:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - DX, p.z - DZ) > 9) { this.game.hud.toast('CHIP RUNNER', 'Go to the casino boat dock first'); return; }
    this.pollFeatures();
    this.stops = STOPS.map(() => ({ counter: Math.random() < 0.35, high: Math.random() < 0.2 }));
    if (!this.stops.some((s) => s.counter)) this.stops[Math.floor(Math.random() * this.stops.length)].counter = true;
    if (!this.stops.some((s) => s.high)) this.stops[Math.floor(Math.random() * this.stops.length)].high = true;
    this.index = 0; this.dropped = 0; this.palmed = 0; this.timeLeft = RUN_SECONDS;
    this.phase = 'drop'; this.active = true;
    this.spawnVan();
    this.showStop();
    this.game.bus.emit('mission', { kind: 'start', id: 'casino-boat-chip-runner-pro', text: 'Drop 5 chip bags - palm past the counters' });
    this.game.hud.toast('CHIP RUN!', `5 cabins in 4 minutes - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnVan() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'van' in VEHICLE_SPECS ? 'van' : 'sedan';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(DX + 6, 0.9, DZ - 6), -Math.PI / 2, 0xc9a227);
      this.car.input.handbrake = true;
    } catch { this.car = null; }
  }

  private showStop() {
    const s = STOPS[this.index]; if (!s) return;
    this.stopRing.set(s.x, 0.06, s.z, 2.4); this.stopRing.setColor(0xffd23f); this.stopRing.setVisible(true);
    this.bag.set(s.x, 0.35, s.z, 1); this.bag.setVisible(true);
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = '#ffd23f'; this.blip.size = 10;
  }

  private current(): Stop | null { return this.stops[this.index] ?? null; }

  private dropBag() {
    const s = this.current(); if (!s || this.phase !== 'drop') return;
    this.dropped++;
    const pay = s.high ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `chip bag ${this.index + 1} - ${STOPS[this.index].name}` });
    this.game.hud.toast(s.high ? `HIGH ROLLER PAID DOUBLE - ${this.dropped}/5` : `CHIP BAG ${this.dropped}/5`, `+${pay} dollars - ${STOPS[this.index].name}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (s.counter) {
      this.phase = 'counter'; this.counterLeft = COUNTER_WINDOW;
      this.stopRing.setColor(0xff4444);
      this.game.hud.toast('CARD COUNTER!', `A counter watches the bag - palm it in ${COUNTER_WINDOW}s or heat rises`);
    } else this.advance();
  }

  private palm() {
    const s = this.current(); if (!s || this.phase !== 'counter') return;
    this.palmed++;
    this.game.hud.toast('PALMED!', 'The counter never saw the bag - no heat');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private counterCaught() {
    try { this.game.wanted?.addHeat(50); } catch { /* wanted optional */ }
    this.game.hud.toast('COUNTER SPOTTED YOU!', 'The bag was read - heat up 0.5 star');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= STOPS.length) { this.finishRun(); return; }
    this.phase = 'drop';
    this.showStop();
  }

  private finishRun() {
    this.runs++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'casino boat chip run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'casino-boat-chip-runner-pro', text: `5 chip bags dropped - +${PAY.gig} dollars` });
    this.game.hud.toast('RUN BANKED!', `5 chip bags in time - +${PAY.gig} dollars${this.palmed ? ` - ${this.palmed} palmed past a counter` : ''}`);
    this.endRun(true);
  }

  private endRun(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.stopRing.setVisible(false); this.bag.setVisible(false);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'casino-boat-chip-runner-pro', text: why });
      this.game.hud.toast('RUN OVER', why);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - DX, cam.z - DZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) { this.setHud(''); return; }

    if (!this.active) {
      this.dockRing.set(DX, 0.06, DZ, 3 + Math.sin(this.game.time * 3) * 0.3);
      this.dockRing.setVisible(camNear);
      if (camNear) {
        this.blip.x = DX; this.blip.z = DZ; this.blip.color = this.openHours() ? '#ffd23f' : '#888888'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        const p = this.game.player.position;
        if (!this.game.dead && Math.hypot(p.x - DX, p.z - DZ) < 7) {
          (this.game as any).interact?.offer({
            id: 'boat-chip-runner-start', x: DX, y: 1, z: DZ, r: 7, priority: 4, vehicleOk: true,
            label: this.openHours()
              ? `Start chip run - 5 cabins, finish pays ${PAY.gig} dollars`
              : 'Chip run closed - open 19:00-23:00',
            act: () => this.startRun(),
          });
        }
      }
      this.setHud(camNear
        ? `CASINO BOAT CHIP RUN - 5 cabins, each ${PAY.petty} dollars (high roller double), finish ${PAY.gig} dollars - runs ${this.runs}${this.openHours() ? '' : ' - closed until 19:00'}${this.chipRunnerLive ? ' - land chip run live' : ''}`
        : '');
      return;
    }

    // Live run: one blip, one ring, one bag.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, `Out of time - ${this.dropped}/5 chip bags dropped`); return; }
    this.dockRing.setVisible(false);
    this.game.frameBlips.push(this.blip);
    const stop = STOPS[this.index]; const cur = this.current();
    if (!stop || !cur) return;
    this.stopRing.set(stop.x, 0.06, stop.z, 2.4 + Math.sin(this.game.time * 5) * 0.3);
    this.bag.set(stop.x, 0.35 + Math.abs(Math.sin(this.game.time * 3)) * 0.12, stop.z, 1);
    const p = this.game.player.position;
    const near = (p.x - stop.x) ** 2 + (p.z - stop.z) ** 2 < 12.25;
    if (!this.game.dead && near) {
      if (this.phase === 'drop') {
        (this.game as any).interact?.offer({
          id: 'boat-chip-runner-drop', x: stop.x, y: 1, z: stop.z, r: 3.5, priority: 6, hold: 1, vehicleOk: true,
          label: `Drop chip bag ${this.index + 1}/5 - ${stop.name} - hold to work, +${cur.high ? PAY.petty * 2 : PAY.petty} dollars${cur.high ? ' (high roller)' : ''}`,
          act: () => this.dropBag(),
        });
      } else {
        this.counterLeft -= dt;
        if (this.counterLeft <= 0) { this.counterCaught(); return; }
        (this.game as any).interact?.offer({
          id: 'boat-chip-runner-palm', x: stop.x, y: 1, z: stop.z, r: 3.5, priority: 7, hold: 1, vehicleOk: true,
          label: `Palm the bag past the counter - ${stop.name} - hold to work - ${Math.ceil(this.counterLeft)}s or heat rises`,
          act: () => this.palm(),
        });
      }
    } else if (this.phase === 'counter') {
      this.counterLeft -= dt;
      if (this.counterLeft <= 0) { this.counterCaught(); return; }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.phase === 'counter'
      ? `COUNTER WATCHING - ${stop.name} ${this.index + 1}/5 - PALM IT - ${Math.ceil(this.counterLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : `CHIP BAG ${this.index + 1}/5 - ${stop.name} - ${this.dropped} dropped${cur.high ? ' - HIGH ROLLER: DOUBLE PAY' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - stop.x, p.z - stop.z))}m`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, running: this.active, phase: this.phase,
      index: this.index, dropped: this.dropped, palmed: this.palmed,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), runs: this.runs,
      open: this.openHours(), hasVan: !!this.car, chipRunnerLive: this.chipRunnerLive,
      boatX: Math.round(this.boatInfo.x), boatZ: Math.round(this.boatInfo.z), boatAboard: this.boatInfo.aboard,
      boats: this.boatsCount, x: DX, z: DZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) { try { this.game.removeVehicle(this.car); } catch { /* gone */ } }
    this.car = null;
    try { this.dockRing.remove(); this.stopRing.remove(); this.bag.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).casinoBoatChipRunnerPro;
  }
}
