/**
 * S852 - Subway Night Shift: last train, first light.
 * At the subway depot (-41, 300) - fallback for the depot hall in
 * src/world/Subway.ts, whose STATIONS are not exported - an interact offer
 * (vehicleOk) starts a 4-minute night shift, 22:00-02:00. Drive your own
 * vehicle to 5 blipped stations in line order (interpolated DOWNTOWN
 * (-41, -20) -> SUNSET SHORE (41, 341), the same line SubwayShift uses):
 * hold to work 1 s to stop on the mark. A perfect mark (20% per station)
 * pays double. A drunk passenger (35%) blocks the doors after a stop:
 * hold to work 1 s to move them along or lose that station. Each station
 * pays PAY.petty; finishing all 5 pays PAY.job. One vehicle (yours),
 * one blip, no work outside hours or when no shift is live.
 * Polls game.feature('SubwayShift'), game.feature('SubwayStationShift')
 * and game.feature('Subway') with ?. only.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const DEPOT = { x: -41, z: 300 };
const SHIFT_TIME = 240;
const GOAL = 5;
const STATION_TIME = 30;
const DRUNK_P = 0.35;
const PERFECT_P = 0.2;
const NEAR = 320;

interface Stop { name: string; x: number; z: number; gy: number; rot: number; }

function lineStops(): { name: string; x: number; z: number }[] {
  const A = { x: -41, z: -20 }, B = { x: 41, z: 341 };
  const names = ['DOWNTOWN', 'CANAL ROW', 'NEON STRIP', 'CROWN HEIGHTS', 'SUNSET SHORE'];
  const out: { name: string; x: number; z: number }[] = [];
  for (let i = 0; i < GOAL; i++) {
    const t = i / (GOAL - 1);
    out.push({ name: names[i], x: Math.round((A.x + (B.x - A.x) * t) * 10) / 10, z: Math.round((A.z + (B.z - A.z) * t) * 10) / 10 });
  }
  return out;
}

export class SubwayNightShift implements System {
  static anchor = { x: DEPOT.x, z: DEPOT.z, r: 260 };
  private group = new THREE.Group();
  private depotRing!: InstHandle;
  private stopRing!: InstHandle;
  private stopBeam!: InstHandle;
  private blip: Blip = { x: DEPOT.x, z: DEPOT.z, color: '#b47cff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private stationLeft = 0;
  private drunk = false;
  private perfect = false;
  private stopped = false;
  private stopsDone = 0;
  private drunksMoved = 0;
  private lost = 0;
  private shifts = 0;
  private groundY = 0.2;
  private stops: Stop[] = [];
  private door!: THREE.Mesh;
  private doorMat!: THREE.MeshStandardMaterial;
  private doorBase = new THREE.Vector3();
  private doorOpen = 0;
  private drunkPed: CharacterModel | null = null;
  private pollAcc = 0;
  private upstream = '';

  constructor(private game: Game) {
    (game as any).subwayNightShift = this;
    this.group.name = 'subway-night-shift';
    this.game.gfx.scene.add(this.group);
    this.stops = lineStops().map((s, i) => {
      const next = this.stopsNext(i);
      return { ...s, gy: this.ground(s.x, s.z), rot: Math.atan2(next.x - s.x, next.z - s.z) };
    });
    this.buildDressing();
    this.depotRing = inst.add('ring', { x: DEPOT.x, y: 0.3, z: DEPOT.z, scale: 3, color: 0xb47cff, owner: this.group });
    this.stopRing = inst.add('ring', { x: 0, y: 0.3, z: 0, scale: 2.2, color: 0xb47cff, owner: this.group, visible: false });
    this.stopBeam = inst.add('beam', { x: 0, y: 0.3, z: 0, sx: 0.5, sy: 8, sz: 0.5, color: 0xb47cff, owner: this.group, visible: false });
    this.doorMat = mats.unique({ color: 0xdfe9ee, roughness: 0.3, metalness: 0.55, emissive: 0xb47cff, emissiveIntensity: 1.2 });
    this.door = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.4, 0.15), this.doorMat);
    this.door.castShadow = false; this.door.visible = false;
    this.group.add(this.door);
    try {
      const d = new CharacterModel(MODELS.man);
      d.applyLook(randomLook('casual', false, () => 0.63));
      d.object.visible = false;
      this.group.add(d.object);
      d.whenReady.then(() => d.play('idle', 0)).catch(() => {});
      this.drunkPed = d;
    } catch { /* drunk is flavour */ }
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#e2ccff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endShift('Shift over - you went down'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'subway-night', name: 'NIGHT SHIFT', glyph: 'N', bg: '#3d1f6b',
        rows: () => [
          { t: 'Subway Night Shift', s: this.active ? `Station ${Math.min(this.idx + 1, GOAL)}/${GOAL} - ${Math.ceil(this.timeLeft)}s left` : this.open() ? '4 minutes, 5 stations in order' : 'Closed - 22:00-02:00', c: '#b47cff' },
          { t: 'Start at (-41, 300)', s: this.active ? 'Shift live' : `Drive there - finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      stationLeft: Math.max(0, Math.round(this.stationLeft)), drunk: this.drunk, perfect: this.perfect, stopped: this.stopped,
      stopsDone: this.stopsDone, drunksMoved: this.drunksMoved, lost: this.lost, shifts: this.shifts, open: this.open(), stops: this.stops.length };
  }

  busy(): boolean { return this.active; }

  private stopsNext(i: number) {
    const all = lineStops();
    return all[Math.min(i + 1, GOAL - 1)];
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.2;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 22 || h < 2; }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-subway-night-shift') ?? '{}'); this.shifts = Number(s.shifts) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-subway-night-shift', JSON.stringify({ shifts: this.shifts })); } catch { /* private mode */ } }

  private buildDressing() {
    const body: THREE.BufferGeometry[] = [];
    const trim: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], x: number, y: number, z: number, w: number, h: number, d: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
    };
    const gy = this.ground(DEPOT.x, DEPOT.z); this.groundY = gy;
    add(body, DEPOT.x, gy + 1.1, DEPOT.z, 3.6, 2.2, 2.6);              // depot shed
    add(body, DEPOT.x + 4.6, gy + 0.35, DEPOT.z + 3, 6.4, 0.7, 2.2);     // work pad toward the line
    add(trim, DEPOT.x, gy + 2.25, DEPOT.z, 3.8, 0.15, 2.8);
    add(trim, DEPOT.x, gy + 1.4, DEPOT.z + 1.35, 2.4, 0.7, 0.1);          // depot sign panel
    add(trim, DEPOT.x - 3, gy + 1.1, DEPOT.z + 4, 0.2, 2.2, 0.2);         // lamp post
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, name: string) => {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = name; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(body, mats.std({ color: 0x3d1f6b, roughness: 0.6 }), 'night-depot-shed');
    mk(trim, mats.std({ color: 0xb47cff, roughness: 0.45, metalness: 0.3, emissive: 0xb47cff, emissiveIntensity: 0.6 }), 'night-depot-trim');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || !this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('NIGHT SHIFT CLOSED', 'The last train runs 22:00-02:00'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - DEPOT.x, p.z - DEPOT.z) > 12) { this.game.hud.toast('NIGHT SHIFT', 'Drive to the depot at -41, 300 first'); return; }
    this.active = true; this.idx = 0; this.timeLeft = SHIFT_TIME; this.stopsDone = 0; this.drunksMoved = 0; this.lost = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'subway-night-shift', text: 'Stop at 5 stations in order, 4 minutes' });
    this.game.hud.toast('NIGHT SHIFT STARTED', `5 stations in order - each pays ${PAY.petty} dollars, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.activateStop();
  }

  private activateStop() {
    const s = this.stops[this.idx];
    if (!s) return;
    this.drunk = false; this.stopped = false; this.doorOpen = 0; this.stationLeft = STATION_TIME;
    this.perfect = Math.random() < PERFECT_P;
    this.doorBase.set(s.x, s.gy + 1.2, s.z + 2.4);
    this.door.position.copy(this.doorBase);
    this.door.rotation.y = s.rot;
    this.door.visible = true;
    if (this.drunkPed) this.drunkPed.object.visible = false;
  }

  private stopTrain() {
    if (!this.active || this.disposed || this.stopped) return;
    const s = this.stops[this.idx];
    if (!s) return;
    this.stopped = true;
    this.doorOpen = 1;
    if (Math.random() < DRUNK_P) {
      this.drunk = true;
      if (this.drunkPed) {
        this.drunkPed.object.visible = true;
        this.drunkPed.object.position.set(s.x + 1.6, s.gy, s.z - 0.6);
        this.drunkPed.object.rotation.y = s.rot + Math.PI;
        try { this.drunkPed.play('idle', 0.1); } catch { /* clip optional */ }
      }
      this.game.hud.toast('DRUNK IN THE DOORWAY!', `${s.name} - move them along or lose this station`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/alert_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.payStop();
    }
  }

  private payStop() {
    const s = this.stops[this.idx];
    if (!s) return;
    this.stopsDone++;
    const pay = this.perfect ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: this.perfect ? 'subway perfect stop' : 'subway night stop' });
    this.game.hud.toast(this.perfect ? `PERFECT STOP: ${s.name}` : `STOPPED: ${s.name}`, this.perfect ? `Double pay - +${pay} dollars` : `Station ${this.idx + 1}/${GOAL} - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.drunkPed) this.drunkPed.object.visible = false;
    this.advance();
  }

  private moveDrunk() {
    if (!this.active || this.disposed || !this.drunk) return;
    this.drunksMoved++;
    this.drunk = false;
    this.game.hud.toast('DRUNK MOVED ALONG!', 'Doors clear - station banked');
    this.payStop();
  }

  private advance() {
    this.idx++;
    if (this.idx >= GOAL) { this.finishShift(); return; }
    this.activateStop();
  }

  private finishShift() {
    this.shifts++; this.save();
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'subway night shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'subway-night-shift', text: `All 5 stations stopped - +${PAY.job} dollars` });
    this.game.hud.toast('LAST TRAIN DONE!', `All 5 stations - ${this.drunksMoved} drunk${this.drunksMoved === 1 ? '' : 's'} moved - +${PAY.job} dollars`);
    this.cleanup();
  }

  private endShift(why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'subway-night-shift', text: why });
    this.game.hud.toast('SHIFT OVER', why);
    this.cleanup();
  }

  private loseStation() {
    const s = this.stops[this.idx];
    this.lost++;
    this.game.hud.toast('STATION LOST!', s ? `${s.name} - the train pulled out` : 'Station lost');
    if (this.drunkPed) this.drunkPed.object.visible = false;
    this.advance();
  }

  private cleanup() {
    this.stopRing.setVisible(false); this.stopBeam.setVisible(false);
    this.door.visible = false;
    if (this.drunkPed) this.drunkPed.object.visible = false;
    this.setHud('');
  }

  private pollUpstream() {
    const parts: string[] = [];
    try { const d = this.game.feature<{ debug(): { phase?: unknown; shifts?: unknown } }>('SubwayShift')?.debug(); if (d && typeof d.phase === 'string') parts.push(`line ${d.phase}`); } catch { /* optional */ }
    try { const d = this.game.feature<{ debug(): { active?: unknown } }>('SubwayStationShift')?.debug(); if (d) parts.push(d.active ? 'station shift live' : 'station shift idle'); } catch { /* optional */ }
    try { const d = this.game.feature<{ debug(): { phase?: unknown } }>('Subway')?.debug(); if (d && typeof d.phase === 'string') parts.push(`train ${d.phase}`); } catch { /* optional */ }
    this.upstream = parts.join(' - ');
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - DEPOT.x, cam.z - DEPOT.z) < NEAR;
    this.group.visible = camNear || this.active;
    this.depotRing.set(DEPOT.x, this.groundY + 0.06, DEPOT.z, 3 + Math.sin(this.game.time * 3) * 0.3);
    this.depotRing.setVisible(camNear && !this.active);
    if (!this.active) {
      if (!camNear) { this.setHud(''); return; }
      const p = this.game.player.position;
      if (!this.game.dead && this.game.player.vehicle && (p.x - DEPOT.x) ** 2 + (p.z - DEPOT.z) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'subway-night-start', x: DEPOT.x, y: this.groundY + 1, z: DEPOT.z, r: 12, priority: 4, vehicleOk: true,
          label: this.open() ? `Start night shift - 5 stations, 4 minutes, finish pays ${PAY.job} dollars` : `Night shift closed (22:00-02:00) - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`,
          act: () => this.startShift(),
        });
      }
      this.setHud(this.open() ? `NIGHT SHIFT - drive to the depot ring, 5 stations in order, each ${PAY.petty} dollars${this.shifts ? ` - completed ${this.shifts}` : ''}` : `NIGHT SHIFT - closed (22:00-02:00), hour ${Math.floor(this.game.gfx.timeOfDay)}:00 - last train, first light`);
      return;
    }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift('The 4-minute shift ran out'); return; }
    this.stationLeft -= dt;
    if (this.stationLeft <= 0) { this.loseStation(); return; }
    const s = this.stops[this.idx];
    if (!s) { this.endShift('Shift over'); return; }
    this.pollAcc += dt;
    if (this.pollAcc >= 0.5) { this.pollAcc = 0; this.pollUpstream(); }
    const col = this.drunk ? 0xff5a3c : this.perfect ? 0xffd23f : 0xb47cff;
    this.blip.x = s.x; this.blip.z = s.z; this.blip.color = this.drunk ? '#ff5a3c' : this.perfect ? '#ffd23f' : '#b47cff'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    this.stopRing.set(s.x, s.gy + 0.06, s.z, 2.2 + Math.sin(this.game.time * 5) * 0.3);
    this.stopRing.setColor(col); this.stopRing.setVisible(true);
    this.stopBeam.set(s.x, s.gy, s.z, 1); this.stopBeam.setColor(col); this.stopBeam.setVisible(true);
    if (this.doorOpen < 1 && this.stopped) this.doorOpen = Math.min(1, this.doorOpen + dt * 2.5);
    this.door.position.set(this.doorBase.x + this.doorOpen * 1.1, this.doorBase.y, this.doorBase.z);
    this.doorMat.emissiveIntensity = this.drunk ? 2 + Math.sin(this.game.time * 8) * 0.8 : 1.2;
    const p = this.game.player.position;
    if (!this.game.dead && this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 25) {
      if (this.drunk) {
        (this.game as any).interact?.offer({
          id: 'subway-night-drunk', x: s.x, y: s.gy + 1, z: s.z, r: 5, priority: 6, hold: 1, vehicleOk: true,
          label: `DRUNK BLOCKING ${s.name} - hold to move them along, +${this.perfect ? PAY.petty * 2 : PAY.petty} dollars (${Math.ceil(this.stationLeft)}s)`,
          act: () => this.moveDrunk(),
        });
      } else if (!this.stopped) {
        (this.game as any).interact?.offer({
          id: 'subway-night-stop', x: s.x, y: s.gy + 1, z: s.z, r: 5, priority: 6, hold: 1, vehicleOk: true,
          label: `${this.idx + 1}/${GOAL} ${s.name} - hold to stop on the mark, +${this.perfect ? PAY.petty * 2 : PAY.petty} dollars${this.perfect ? ' PERFECT MARK' : ''} (${Math.ceil(this.stationLeft)}s)`,
          act: () => this.stopTrain(),
        });
      }
    }
    if (this.drunkPed && this.drunk && Math.hypot(cam.x - s.x, cam.z - s.z) < 120) { try { this.drunkPed.update(dt); } catch { /* not ready */ } }
    this.setHud(`NIGHT SHIFT ${this.idx + 1}/${GOAL} - ${s.name}${this.drunk ? ` - DRUNK BLOCKING ${Math.ceil(this.stationLeft)}s` : this.stopped ? ' - stopped' : this.perfect ? ' - PERFECT MARK, DOUBLE PAY' : ''} - ${Math.ceil(this.timeLeft)}s left - stopped ${this.stopsDone}, lost ${this.lost}${this.upstream ? ` - ${this.upstream}` : ''}`);
  }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.depotRing.remove(); this.stopRing.remove(); this.stopBeam.remove(); } catch { /* already gone */ }
    this.door.geometry.dispose();
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.door) m.geometry.dispose(); });
    delete (this.game as any).subwayNightShift;
  }
}
