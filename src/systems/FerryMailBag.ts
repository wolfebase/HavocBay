/**
 * S784 - Island Ferry Mail Bag: sort, seal, send it across.
 * At the island ferry terminal (380, 94) rent a mail van for PAY.petty, then
 * drive 5 blipped mail stops in order in 4 minutes. Hold 1 s to sort each bag
 * for PAY.petty. A wet bag (35% per stop, forced on stop 2) must be held 1 s
 * to re-seal first, or sorting it pays nothing. A priority letter (20% per
 * stop, forced on stop 4) pays double. FerryFleet has no public route API
 * (only debug()), so it is consulted with ?. for flavour only; the van comes
 * from VEHICLE_SPECS via game.spawnVehicle. One vehicle, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 380, CZ = 94;
const RUN_SECONDS = 240, NEAR = 600;
const WET_P = 0.35, PRIORITY_P = 0.2;

interface Stop { name: string; x: number; z: number; y: number }

const STOP_DEFS: readonly { name: string; x: number; z: number }[] = [
  { name: 'Harbour Steps', x: 340, z: 60 },
  { name: 'Lighthouse Post', x: 398, z: 58 },
  { name: 'Fisherman Row', x: 397, z: 94 },
  { name: 'Island Clinic', x: 345, z: 112 },
  { name: 'Ferry Jetty', x: 380, z: 140 },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class FerryMailBag implements System {
  static anchor = { x: CX, z: CZ, r: 160 };
  private group = new THREE.Group();
  private stops: Stop[] = [];
  private rings!: InstBatch;
  private beam!: InstHandle;
  private termRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private sorted = 0;
  private wetLost = 0;
  private kind: 'wet' | 'priority' | 'normal' = 'normal';
  private resealed = false;
  private van: Vehicle | null = null;
  private runs = 0;
  private tmpM = new THREE.Matrix4();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).ferryMailBag = this;
    this.group.name = 'ferry-mail-bag';
    this.game.gfx.scene.add(this.group);
    this.stops = STOP_DEFS.map((s) => ({ ...s, y: this.ground(s.x, s.z) }));
    this.buildDressing();
    this.rings = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0xffd23f });
    this.rings.visible = false;
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 14, sz: 1.6, color: 0xffd23f, owner: this.group, visible: false });
    this.termRing = inst.add('ring', { x: CX, y: this.ground(CX, CZ) + 0.1, z: CZ, scale: 3, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfe9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down mid-run'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'ferry-mail', name: 'MAIL BAG', glyph: 'M', bg: '#14525f',
        rows: () => [
          { t: 'Island Ferry Mail Bag', s: this.active ? `Stop ${Math.min(this.idx + 1, 5)}/5 - ${Math.ceil(this.timeLeft)}s left` : 'Rent a van, sort 5 bags', c: '#7fe8ff' },
          { t: 'Rent the mail van', s: this.active ? 'Run live' : `${PAY.petty} dollars - finish pays ${PAY.job} dollars`, act: () => this.startRun() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ } return 0; }

  private ferryNote(): string {
    try {
      const d = this.game.feature('FerryFleet')?.debug?.() as any;
      if (d && Array.isArray(d.ferries)) {
        for (const f of d.ferries) if (typeof f.x === 'number' && typeof f.z === 'number') return f.state === 'dwell' ? 'a ferry is docked nearby' : 'a ferry is sailing';
      }
    } catch { /* no FerryFleet on this tier */ }
    return 'ferry timetable unknown';
  }

  private buildDressing() {
    const p: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); p.push(tint(g, hex));
    };
    const cy = this.ground(CX, CZ);
    // terminal hut, counter, canopy and a loading pad
    box(6, 3.2, 4.5, CX, cy + 1.6, CZ, 0xd9d2c2);
    box(6.6, 0.25, 5.1, CX, cy + 3.35, CZ, 0x1a7a8a);
    box(1.4, 2.2, 0.15, CX, cy + 1.1, CZ - 2.3, 0x2e3238);
    box(7, 0.25, 7, CX, cy + 0.12, CZ + 6, 0x8d867c);
    box(0.3, 2.6, 0.3, CX - 3.2, cy + 1.3, CZ + 2.4, 0x3a3c40);
    box(0.3, 2.6, 0.3, CX + 3.2, cy + 1.3, CZ + 2.4, 0x3a3c40);
    // mail sacks and crates stacked by the hut
    box(1.1, 1.1, 1.1, CX - 4.6, cy + 0.55, CZ + 4.5, 0xb0894a);
    box(1.1, 1.1, 1.1, CX - 4.6, cy + 1.65, CZ + 4.5, 0xc9a05c);
    box(1.1, 1.1, 1.1, CX - 3.4, cy + 0.55, CZ + 4.5, 0x9a7a3c);
    box(1.6, 0.7, 1.2, CX + 4.4, cy + 0.35, CZ + 4.2, 0x7a5a34);
    // one mail bag + drop box at every stop
    for (const s of this.stops) {
      box(1.2, 1.0, 1.2, s.x, s.y + 0.5, s.z, 0xb0894a);
      box(0.5, 1.4, 0.5, s.x + 1.6, s.y + 0.7, s.z, 0x1a7a8a);
      box(4.4, 0.18, 4.4, s.x, s.y + 0.09, s.z, 0x9a917f);
    }
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
    mesh.name = 'ferry-mail-bag-dressing'; mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private vanKind(): string {
    for (const k of ['van', 'delivery', 'delivery-flat', 'sedan']) if (k in VEHICLE_SPECS) return k;
    return 'sedan';
  }

  private startRun() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('MAIL BAG', 'Go to the ferry terminal first'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars needed to rent the van`); return; }
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'ferry mail van rental' });
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* gone */ } this.van = null; }
    const first = this.stops[0];
    try {
      this.van = this.game.spawnVehicle(this.vanKind(), new THREE.Vector3(CX + 6, this.ground(CX + 6, CZ + 6) + 0.9, CZ + 6), Math.atan2(first.x - CX, first.z - CZ), 0x1a7a8a);
      this.van.input.handbrake = true;
    } catch { this.van = null; }
    this.active = true; this.idx = 0; this.sorted = 0; this.wetLost = 0; this.timeLeft = RUN_SECONDS;
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-mail-bag', text: `Sort 5 mail bags - ${this.ferryNote()}` });
    this.game.hud.toast('MAIL VAN RENTED', `5 stops in 4 minutes - each ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.armCurrent();
  }

  private armCurrent() {
    if (this.idx >= this.stops.length) { this.finishRun(); return; }
    this.resealed = false;
    if (this.idx === 1) this.kind = 'wet';                       // guaranteed re-seal lesson
    else if (this.idx === 3) this.kind = 'priority';               // guaranteed double-pay
    else if (Math.random() < WET_P) this.kind = 'wet';
    else if (Math.random() < PRIORITY_P) this.kind = 'priority';
    else this.kind = 'normal';
    const s = this.stops[this.idx];
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = this.kind === 'wet' ? '#ff8a3a' : this.kind === 'priority' ? '#3cdc5a' : '#ffd23f';
    this.beam.setTRS(s.x, s.y, s.z, 1.6, 14, 1.6);
    this.beam.setColor(this.kind === 'wet' ? 0xff8a3a : this.kind === 'priority' ? 0x3cdc5a : 0xffd23f);
    this.beam.setVisible(true);
    if (this.kind === 'wet') this.game.hud.toast('WET BAG!', `${s.name} - bag is soaked, re-seal it or sorting pays nothing`);
    else if (this.kind === 'priority') this.game.hud.toast('PRIORITY LETTER!', `${s.name} - sort it for double pay`);
    this.refreshRings();
  }

  private refreshRings() {
    this.rings.visible = this.active;
    for (let i = 0; i < this.stops.length; i++) {
      const s = this.stops[i];
      this.tmpM.makeTranslation(s.x, s.y + 0.06, s.z);
      this.rings.setMatrixAt(i, this.tmpM);
      const done = i < this.idx;
      this.rings.setColorAt(i, this.tmpC.setHex(i === this.idx ? (this.kind === 'wet' ? 0xff8a3a : this.kind === 'priority' ? 0x3cdc5a : 0xffd23f) : done ? 0x3cdc5a : 0x6a7078));
    }
  }

  private current(): Stop { return this.stops[this.idx]; }

  private reseal() {
    if (!this.active || this.kind !== 'wet') return;
    this.resealed = true;
    this.game.hud.toast('BAG RE-SEALED!', 'Dry seal on - now sort the bag');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.refreshRings();
  }

  private sortBag() {
    if (!this.active) return;
    const s = this.current();
    if (this.kind === 'wet' && !this.resealed) {
      this.wetLost++;
      this.game.hud.toast('WET BAG LOST', `${s.name} sorted soaked - no pay for this stop`);
      this.idx++;
      this.armCurrent();
      return;
    }
    const pay = this.kind === 'priority' ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `mail bag: ${s.name}` });
    this.game.hud.toast(`BAG SORTED ${this.sorted + 1}/5`, `${s.name} - +${pay} dollars${this.kind === 'priority' ? ' (priority double)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.sorted++;
    this.idx++;
    this.armCurrent();
  }

  private finishRun() {
    if (!this.active) return;
    this.active = false;
    this.runs++;
    this.rings.visible = false; this.beam.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'ferry mail bag run complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-mail-bag', text: `5 stops sorted - +${PAY.job} dollars` });
    this.game.hud.toast('RUN BANKED!', `${this.sorted} of 5 bags paid${this.wetLost ? `, ${this.wetLost} wet lost` : ''} - +${PAY.job} dollars`);
    this.releaseVan();
    this.setHud('');
  }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.rings.visible = false; this.beam.setVisible(false);
    if (!ok) this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-mail-bag', text: why });
    this.game.hud.toast(ok ? 'RUN OVER' : 'RUN OVER', why);
    this.releaseVan();
    this.setHud('');
  }

  private releaseVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    if (this.game.player.vehicle !== this.van) this.van = null;
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    if (!this.active) {
      this.rings.visible = false; this.beam.setVisible(false);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
      this.game.frameBlips.push(this.blip);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'ferry-mail-bag-rent', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Rent mail van - 5 stops, finish pays ${PAY.job} dollars - ${PAY.petty} dollars`,
          act: () => this.startRun(),
        });
        this.setHud(`MAIL BAG - rent a van, sort 5 bags in 4 minutes, finish pays ${PAY.job} dollars - runs banked ${this.runs}`);
      } else this.setHud('');
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRun(false, `Out of time on stop ${this.idx + 1} of 5 - ${this.sorted} bags paid`); return; }
    const s = this.current();
    this.game.frameBlips.push(this.blip);
    this.refreshRings();
    this.beam.setTRS(s.x, s.y, s.z, 1.6 + Math.sin(this.game.time * 5) * 0.25, 14, 1.6 + Math.sin(this.game.time * 5) * 0.25);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25) {
      if (this.kind === 'wet' && !this.resealed) {
        (this.game as any).interact?.offer({
          id: 'ferry-mail-bag-reseal', x: s.x, y: 1.3, z: s.z, r: 3.5, priority: 7, hold: 1,
          label: `Re-seal wet bag at ${s.name} ${this.idx + 1}/5 - hold to work`,
          act: () => this.reseal(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'ferry-mail-bag-sort', x: s.x, y: 1.3, z: s.z, r: 3.5, priority: 6, hold: 1,
          label: `Sort mail bag at ${s.name} ${this.idx + 1}/5 - hold to work, +${this.kind === 'priority' ? PAY.petty * 2 : PAY.petty} dollars${this.kind === 'priority' ? ' (priority double)' : ''}`,
          act: () => this.sortBag(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`${this.kind === 'wet' && !this.resealed ? 'WET BAG - RE-SEAL FIRST - ' : this.kind === 'priority' ? 'PRIORITY (DOUBLE PAY) - ' : ''}SORT ${s.name} ${this.idx + 1}/5 - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - s.x, p.z - s.z))}m away`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, idx: this.idx, sorted: this.sorted, wetLost: this.wetLost,
      kind: this.kind, resealed: this.resealed, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      runs: this.runs, van: !!this.van && !this.van.destroyed, ferryFleet: !!this.game.feature('FerryFleet'), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) { try { this.game.removeVehicle(this.van); } catch { /* gone */ } }
    this.van = null;
    try { this.rings.dispose(); this.beam.remove(); this.termRing.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).ferryMailBag;
  }
}
