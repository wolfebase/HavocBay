/**
 * S752 - Tram Driver Shift: rings, doors, on time.
 * At the tram depot (-348, -140) an interact.offer rents a tram for PAY.petty.
 * Five TramLine stops in order, blipped one at a time: drive to the stop,
 * hold to work 1 s to open the doors - each stop pays PAY.petty. A blocked
 * junction (35% per stop, guaranteed at least one) needs a 1 s hold to clear
 * first, or the stop pays nothing. One 20 s timer per stop: expiry costs
 * PAY.petty. Finish all five in 4 minutes for PAY.job on top.
 * TramLine exposes no public stop API, so its five verified station x
 * positions (z = -82, platforms z = -70.5) come from its list; when TramLine
 * is streamed in its debug() is checked first. No tram kind exists in
 * VEHICLE_SPECS, so a bus (then truck / van) is rented via spawnVehicle.
 * One vehicle, one blip.
 */
import { PLAT_Z, STATION_X } from './TramLine';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -348, CZ = -140;
const NEAR = 320;
const STOPS = 5;
const SHIFT_SECONDS = 240;
const STOP_SECONDS = 20;
const ARRIVE_R = 9;
const TRACK_Z = -82;
// TramLine STATIONS (src/systems/TramLine.ts): z = -82, west to east.
const STATION_NAMES = ['RUST DOCKS TERMINUS', 'MIDLINE CROSSING', 'CROWN HEIGHTS', 'NEON GATE', 'SUNSET SHORE'];
const VEHICLE_KINDS = ['tram', 'bus', 'truck', 'van', 'sedan'];

interface StopState { x: number; z: number; name: string; blocked: boolean; stage: 'drive' | 'clear' | 'doors'; left: number; paid: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class TramDriverShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blockRing!: InstHandle;
  private blockCone!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#39d0e8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private tram: Vehicle | null = null;
  private stops: StopState[] = [];
  private index = 0;
  private timeLeft = 0;
  private earned = 0;
  private shifts = 0;
  private signMat = mats.unique({ color: 0x101418, emissive: 0x39d0e8, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).tramDriverShift = this;
    this.group.name = 'tram-driver-shift';
    game.gfx.scene.add(this.group);
    this.buildDepot();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0x39d0e8, owner: this.group, visible: false });
    this.blockRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 1.4, color: 0xff4a3a, owner: this.group, visible: false });
    this.blockCone = inst.add(prop('cone'), { x: CX, y: 0, z: CZ, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#baf3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tram-driver', name: 'TRAM DRIVER', glyph: 'T', bg: '#1f8a9e',
        rows: () => [
          { t: 'Tram Driver Shift', s: this.active ? `Stop ${this.index + 1}/${STOPS} - ${Math.ceil(this.timeLeft)}s left` : 'Rent a tram, run 5 stops, finish pays job', c: '#39d0e8' },
          { t: 'Rent a tram', s: this.active ? 'Shift live' : `Rent ${PAY.petty} dollars - finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(12, 0.25, 8), 0x2a2f36, CX, 3.4, CZ - 1);
    for (const dx of [-5.5, 5.5]) for (const dz of [-3.5, 1.5]) part(parts, new THREE.BoxGeometry(0.22, 3.4, 0.22), 0x8a939c, CX + dx, 1.7, CZ + dz);
    part(parts, new THREE.BoxGeometry(10, 0.15, 7), 0x1f8a9e, CX, 0.08, CZ - 1);
    part(parts, new THREE.BoxGeometry(11, 1.6, 0.15), 0x101418, CX, 4.4, CZ - 5.2);
    part(parts, new THREE.BoxGeometry(2.2, 2.6, 0.12), 0x39d0e8, CX - 4, 1.3, CZ - 5.1);
    part(parts, new THREE.BoxGeometry(2.2, 2.6, 0.12), 0xffc93c, CX + 4, 1.3, CZ - 5.1);
    part(parts, new THREE.CylinderGeometry(0.5, 0.5, 1.0, 12), 0xb87333, CX - 5.5, 0.5, CZ + 3);
    part(parts, new THREE.CylinderGeometry(0.4, 0.4, 0.8, 10), 0x39d0e8, CX + 5.5, 0.4, CZ + 3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(10.4, 1.0, 0.1), this.signMat);
    sign.position.set(CX, 4.4, CZ - 5.0); sign.castShadow = false;
    this.group.add(sign);
  }

  /** Confirm TramLine is present (debug().stations >= 5); its mirrored route is used either way. */
  private buildStops(): StopState[] {
    try {
      const line = this.game.feature<{ debug(): { stations?: number } }>('TramLine');
      const count = line?.debug?.().stations;
      if (typeof count === 'number' && count < STOPS) { /* fewer stations streamed - still run the mirrored route */ }
    } catch { /* TramLine not loaded - mirrored route stands */ }
    const out: StopState[] = STATION_X.slice(0, STOPS).map((x, i) => ({
      x, z: TRACK_Z, name: STATION_NAMES[i] ?? `STOP ${i + 1}`, blocked: Math.random() < 0.35, stage: 'drive' as const, left: STOP_SECONDS, paid: false,
    }));
    if (!out.some((s) => s.blocked)) out[1].blocked = true;
    return out;
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('TRAM DEPOT', 'Go to the depot sign first'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars rent needed`); return; }
    const kind = VEHICLE_KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 8, 0.9, CZ + 2), 0, 0x39d0e8);
    if (!v) return;
    v.input.handbrake = true;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'tram rental' });
    this.tram = v; this.timeLeft = SHIFT_SECONDS; this.earned = 0; this.index = 0;
    this.stops = this.buildStops();
    this.active = true;
    try { this.game.player.enter(v); } catch { /* player may already be seated */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'tram-driver-shift', text: 'Run 5 tram stops - clear junctions, open the doors on time' });
    this.game.hud.toast('TRAM SHIFT', `Rent paid - 5 stops in 4 minutes, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): StopState | null { return this.stops[this.index] ?? null; }

  private junction(s: StopState): { x: number; z: number } { return { x: s.x - 12, z: TRACK_Z }; }

  private showCurrent() {
    const s = this.current();
    if (!s) { this.ring.setVisible(false); this.blockRing.setVisible(false); this.blockCone.setVisible(false); return; }
    const j = this.junction(s);
    this.blip.x = s.stage === 'clear' ? j.x : s.x;
    this.blip.z = s.stage === 'clear' ? j.z : s.z;
    this.blip.color = s.stage === 'clear' ? '#ff6a3a' : '#39d0e8';
    this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.6);
    this.ring.setColor(s.stage === 'drive' ? 0x39d0e8 : 0xffc93c);
    this.ring.setVisible(true);
    this.blockRing.set(j.x, 0.06, j.z, 1.5);
    this.blockRing.setColor(0xff4a3a);
    this.blockRing.setVisible(s.stage === 'clear');
    this.blockCone.set(j.x, 0, j.z);
    this.blockCone.setVisible(s.stage === 'clear');
  }

  private arrive(s: StopState) {
    s.left = STOP_SECONDS;
    s.stage = s.blocked ? 'clear' : 'doors';
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS} - ${s.name}`, s.blocked ? 'A junction is blocked - clear it, then open the doors' : 'Open the doors to take passengers');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/warning_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private clearJunction() {
    const s = this.current(); if (!s || s.stage !== 'clear') return;
    s.stage = 'doors';
    if (this.tram) { this.tram.doorsOpen = true; this.tram.hazards = true; }
    this.game.hud.toast('JUNCTION CLEAR', 'Now open the doors');
    this.showCurrent();
  }

  private openDoors() {
    const s = this.current(); if (!s || s.stage !== 'doors') return;
    if (this.tram) { this.tram.doorsOpen = false; this.tram.hazards = false; }
    s.paid = true; this.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `tram stop ${this.index + 1}` });
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS} PAID`, `${s.name} - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private lateStop() {
    const s = this.current(); if (!s) return;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'late at tram stop' });
    this.game.hud.toast('TOO LATE', `${s.name} - -${PAY.petty} dollars and this stop pays nothing`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.tram) { this.tram.doorsOpen = false; this.tram.hazards = false; }
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= this.stops.length) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tram driver shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'tram-driver-shift', text: `5 tram stops run - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `5 stops banked - +${PAY.job} dollars on top of stop fares`);
    this.endShift(true);
  }

  private dropTram() {
    if (!this.tram) return;
    if (this.game.player.vehicle === this.tram) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!this.tram.destroyed) { try { this.game.removeVehicle(this.tram); } catch { /* already gone */ } }
    this.tram = null;
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.blockRing.setVisible(false); this.blockCone.setVisible(false);
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tram-driver-shift', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.dropTram();
    this.stops = []; this.index = 0;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    // Depot + block cone only while a shift is live or the player is within 60 m.
    const pp = this.game.player.position;
    this.group.visible = this.active || Math.hypot(pp.x - CX, pp.z - CZ) < 60;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.35;

    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#39d0e8'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0x39d0e8); this.ring.setVisible(true);
      }
      const p = this.game.player.position;
      if (camNear && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        (this.game as any).interact?.offer({
          id: 'tram-driver-shift-rent', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: `Rent a tram - 5 stops, rent ${PAY.petty} dollars, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the route was not finished'); return; }
    if (!this.tram || this.tram.destroyed || this.game.player.vehicle !== this.tram) {
      this.endShift(false, this.tram?.destroyed ? 'The tram broke down' : 'You left the tram - shift abandoned');
      return;
    }
    const s = this.current();
    if (!s) return;
    const tramPos = this.tram.position;
    const dStop = Math.hypot(tramPos.x - s.x, tramPos.z - s.z);
    if (s.stage === 'drive') {
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.x, 0.06, s.z, 2.6 + Math.sin(this.game.time * 5) * 0.25);
      if (dStop < ARRIVE_R && Math.abs(this.tram.speed) < 5) this.arrive(s);
      this.setHud(`STOP ${this.index + 1}/${STOPS} - ${s.name} - DRIVE TO THE BLIP - ${Math.round(dStop)}m - ${this.clock()} left - earned ${this.earned} dollars`);
      return;
    }
    s.left -= dt;
    if (s.left <= 0) { this.lateStop(); return; }
    this.game.frameBlips.push(this.blip);
    if (!this.game.dead) {
      if (s.stage === 'clear') {
        const j = this.junction(s);
        this.ring.set(j.x, 0.06, j.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
        this.blockRing.set(j.x, 0.06, j.z, 1.5); this.blockRing.setVisible(true);
        this.blockCone.set(j.x, 0, j.z); this.blockCone.setVisible(true);
        (this.game as any).interact?.offer({
          id: 'tram-driver-shift-clear', x: j.x, y: 1.2, z: j.z, r: 10, priority: 8, hold: 1, vehicleOk: true,
          label: `Clear the blocked junction - hold to work - ${Math.ceil(s.left)}s or the stop pays nothing`,
          act: () => this.clearJunction(),
        });
      } else {
        this.ring.set(s.x, 0.06, s.z, 2.6); this.ring.setVisible(true);
        this.blockRing.setVisible(false); this.blockCone.setVisible(false);
        (this.game as any).interact?.offer({
          id: 'tram-driver-shift-doors', x: tramPos.x, y: 1.2, z: tramPos.z, r: 9, priority: 6, hold: 1, vehicleOk: true,
          label: `Open the doors - stop ${this.index + 1}/${STOPS} - hold to work - ${Math.ceil(s.left)}s or it pays nothing`,
          act: () => this.openDoors(),
        });
      }
    }
    this.setHud(`STOP ${this.index + 1}/${STOPS} - ${s.name} - ${s.stage === 'clear' ? 'CLEAR THE JUNCTION' : 'OPEN THE DOORS'} - ${Math.ceil(s.left)}s - ${this.clock()} left`);
  }

  private clock(): string {
    const t = Math.max(0, this.timeLeft);
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.index + 1, stops: this.stops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      hasTram: !!this.tram, shifts: this.shifts, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.blockRing.remove(); this.blockCone.remove(); } catch { /* already gone */ }
    this.dropTram();
    this.stops = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).tramDriverShift;
  }
}
