/**
 * S731 - Bus Driver Shift: routes, stops, no fare dodgers.
 * At the bus depot (fallback -177, -41, on the pavement of street x = -164) an interact.offer rents a bus for
 * PAY.petty. Five stops in order, blipped one at a time: slow down at the
 * lane point, then hold to work 1 s to open the doors - each stop pays
 * PAY.petty. A fare dodger (35% per stop, guaranteed at least one) needs a
 * second 1 s hold to collect, or the stop pays nothing. The 20 s door timer
 * costs PAY.petty when it expires. Finish all five in 4 minutes for
 * PAY.job on top. Stops come from game.feature('BusNetwork') when it is
 * streamed in, with a road-grid fallback route. One vehicle, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -177, CZ = -41;
const NEAR = 320;
const STOPS = 5;
const SHIFT_SECONDS = 240;
const DOOR_SECONDS = 20;
const ARRIVE_R = 9;
const BUS_KIND_FALLBACK = ['bus', 'garbage-truck', 'truck', 'van'];

interface StopDef { lx: number; lz: number; x: number; z: number; dodger: boolean; }
interface StopState extends StopDef { stage: 'drive' | 'doors' | 'collect'; left: number; paid: boolean; late: boolean; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class BusDriverShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private dodgerRing!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private bus: Vehicle | null = null;
  private stops: StopState[] = [];
  private index = 0;
  private timeLeft = 0;
  private earned = 0;
  private shifts = 0;
  private dodger: CharacterModel | null = null;
  private signMat = mats.unique({ color: 0x101418, emissive: 0xffd23f, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).busDriverShift = this;
    this.group.name = 'bus-driver-shift';
    game.gfx.scene.add(this.group);
    this.buildDepot();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.group, visible: false });
    this.dodgerRing = inst.add('ringThin', { x: CX, y: 0.06, z: CZ, scale: 1.2, color: 0xff4a3a, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bus-driver', name: 'BUS DRIVER', glyph: 'B', bg: '#b8860b',
        rows: () => [
          { t: 'Bus Driver Shift', s: this.active ? `Stop ${this.index + 1}/${STOPS} - ${Math.ceil(this.timeLeft)}s left` : 'Rent a bus, run 5 stops, finish pays job', c: '#ffd23f' },
          { t: 'Rent a bus', s: this.active ? 'Shift live' : `Rent ${PAY.petty} dollars - finish pays ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    // Rotated 90 deg: the depot hugs the x = -164 pavement, so its 12 m run
    // lies along z and only 7.5 m of width faces the road (kept > 9 m off it).
    part(parts, new THREE.BoxGeometry(7.5, 0.25, 12), 0x2a2f36, CX, 3.4, CZ);
    for (const dx of [-3.5, 3.5]) for (const dz of [-5.5, 5.5]) part(parts, new THREE.BoxGeometry(0.22, 3.4, 0.22), 0x8a939c, CX + dx, 1.7, CZ + dz);
    part(parts, new THREE.BoxGeometry(7, 0.15, 11), 0x3a454e, CX, 0.08, CZ);
    part(parts, new THREE.BoxGeometry(0.15, 1.6, 11), 0x101418, CX - 3.6, 4.4, CZ);
    part(parts, new THREE.BoxGeometry(0.12, 2.6, 2.2), 0xffd23f, CX - 3.5, 1.3, CZ - 4);
    part(parts, new THREE.BoxGeometry(0.12, 2.6, 2.2), 0x36a2ff, CX - 3.5, 1.3, CZ + 4);
    part(parts, new THREE.CylinderGeometry(0.5, 0.5, 1.0, 12), 0xb87333, CX + 3.2, 0.5, CZ - 3);
    part(parts, new THREE.CylinderGeometry(0.4, 0.4, 0.8, 10), 0x36a2ff, CX + 3.2, 0.4, CZ + 3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.75 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.0, 10.4), this.signMat);
    sign.position.set(CX - 3.6, 4.4, CZ); sign.castShadow = false;
    this.group.add(sign);
  }

  /** Stops from BusNetwork's private stop list when present; else a z=0 road fallback. */
  private buildStops(): StopDef[] {
    try {
      const bn = this.game.feature<any>('BusNetwork');
      const raw = bn?.stops;
      if (Array.isArray(raw) && raw.length) {
        const byRoute = new Map<number, any[]>();
        for (const s of raw) {
          if (!s || typeof s.lx !== 'number' || typeof s.lz !== 'number' || typeof s.route !== 'number') continue;
          const a = byRoute.get(s.route) ?? []; a.push(s); byRoute.set(s.route, a);
        }
        let best: any[] | null = null; let bestScore = 1e18;
        for (const list of byRoute.values()) {
          if (list.length < 2) continue;
          let score = 1e18;
          for (const s of list) score = Math.min(score, Math.hypot(s.lx - CX, s.lz - CZ));
          if (score < bestScore) { bestScore = score; best = list; }
        }
        if (best && best.length >= 2) {
          const xs = best.map((s: any) => s.x), zs = best.map((s: any) => s.z);
          const byX = Math.max(...xs) - Math.min(...xs) >= Math.max(...zs) - Math.min(...zs);
          const sorted = [...best].sort((a: any, b: any) => byX ? (a.x - b.x || a.z - b.z) : (a.z - b.z || a.x - b.x));
          // Take up to five, evenly spread, so the route is a real drive not a zigzag.
          const picked: any[] = [];
          for (let i = 0; i < STOPS; i++) picked.push(sorted[Math.floor((i * sorted.length) / STOPS)] ?? sorted[sorted.length - 1]);
          const out: StopDef[] = [];
          for (const s of picked) out.push({ lx: s.lx, lz: s.lz, x: s.x, z: s.z, dodger: Math.random() < 0.35 });
          if (out.length >= STOPS && !out.some((s) => s.dodger)) out[1].dodger = true;
          return out.slice(0, STOPS);
        }
      }
    } catch { /* fall through to grid fallback */ }
    const out: StopDef[] = [];
    for (let i = 0; i < STOPS; i++) {
      const x = -147 + i * 65;
      out.push({ lx: x, lz: 2.2, x, z: 13.2, dodger: Math.random() < 0.35 });
    }
    if (!out.some((s) => s.dodger)) out[1].dodger = true;
    return out;
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('BUS DEPOT', 'Go to the depot sign first'); return; }
    if (this.game.player.cash < PAY.petty) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars rent needed`); return; }
    const kind = BUS_KIND_FALLBACK.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 8, 0.9, CZ + 2), 0, 0xffd23f);
    if (!v) return;
    v.input.handbrake = true;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'bus rental' });
    this.bus = v; this.timeLeft = SHIFT_SECONDS; this.earned = 0; this.index = 0;
    this.stops = this.buildStops().map((s) => ({ ...s, stage: 'drive' as const, left: DOOR_SECONDS, paid: false, late: false }));
    this.active = true;
    try { this.game.player.enter(v); } catch { /* player may already be seated */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'bus-driver-shift', text: 'Run 5 stops - open the doors, collect every fare' });
    this.game.hud.toast('BUS SHIFT', `Rent paid - 5 stops in 4 minutes, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): StopState | null { return this.stops[this.index] ?? null; }

  private showCurrent() {
    const s = this.current();
    if (!s) { this.ring.setVisible(false); this.dodgerRing.setVisible(false); return; }
    this.blip.x = s.stage === 'collect' ? s.x : s.lx;
    this.blip.z = s.stage === 'collect' ? s.z : s.lz;
    this.blip.color = s.dodger && s.stage !== 'drive' ? '#ff6a3a' : '#ffd23f';
    this.blip.size = 10;
    this.ring.set(s.lx, 0.06, s.lz, 2.6);
    this.ring.setColor(s.stage === 'drive' ? 0xffd23f : 0x39c8ff);
    this.ring.setVisible(true);
    this.dodgerRing.set(s.x, 0.06, s.z, 1.3);
    this.dodgerRing.setColor(0xff4a3a);
    this.dodgerRing.setVisible(s.dodger && s.stage !== 'drive');
  }

  private spawnDodger(s: StopState) {
    if (this.dodger || !s.dodger) return;
    const m = new CharacterModel(MODELS.man);
    try { m.applyLook(randomLook('gang', false, () => 0.31)); } catch { /* default look */ }
    m.object.position.set(s.x, 0, s.z);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    this.dodger = m;
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4 }); } catch { /* optional */ }
  }

  private clearDodger() {
    if (!this.dodger) return;
    try { this.group.remove(this.dodger.object); } catch { /* gone */ }
    this.dodger = null;
  }

  private openDoors() {
    const s = this.current(); if (!s || s.stage !== 'doors') return;
    if (this.bus) { this.bus.doorsOpen = true; this.bus.hazards = true; }
    if (s.dodger) {
      s.stage = 'collect'; s.left = DOOR_SECONDS;
      this.game.hud.toast('FARE DODGER!', 'Someone is trying to skip the fare - collect from them');
      this.showCurrent();
      return;
    }
    this.payStop(s, 'Doors open - fares banked');
  }

  private collectDodger() {
    const s = this.current(); if (!s || s.stage !== 'collect') return;
    this.payStop(s, 'Dodger collected - fare banked');
  }

  private payStop(s: StopState, why: string) {
    if (s.paid) return;
    s.paid = true; this.earned += PAY.petty;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: `bus stop ${this.index + 1}` });
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS} PAID`, `${why} - +${PAY.petty} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.bus) { this.bus.doorsOpen = false; this.bus.hazards = false; }
    this.clearDodger();
    this.advance();
  }

  private lateStop() {
    const s = this.current(); if (!s || s.late) return;
    s.late = true;
    this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'late at bus stop' });
    this.game.hud.toast('TOO LATE', `Doors / fare took too long - -${PAY.petty} dollars and this stop pays nothing`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.bus) { this.bus.doorsOpen = false; this.bus.hazards = false; }
    this.clearDodger();
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= this.stops.length) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'bus driver shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'bus-driver-shift', text: `5 stops run - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `5 stops banked - +${PAY.job} dollars on top of stop fares`);
    this.endShift(true);
  }

  private dropBus() {
    if (!this.bus) return;
    if (this.game.player.vehicle === this.bus) { try { this.game.player.exit(); } catch { /* already out */ } }
    if (!this.bus.destroyed) { try { this.game.removeVehicle(this.bus); } catch { /* already gone */ } }
    this.bus = null;
  }

  private endShift(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.dodgerRing.setVisible(false);
    this.clearDodger();
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bus-driver-shift', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.dropBus();
    this.stops = []; this.index = 0;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.35;

    if (!this.active) {
      if (camNear) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xffd23f); this.ring.setVisible(true);
      }
      const p = this.game.player.position;
      if (camNear && !this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 9) {
        (this.game as any).interact?.offer({
          id: 'bus-driver-shift-rent', x: CX, y: 1, z: CZ, r: 9, priority: 4,
          label: `Rent a bus - 5 stops, rent ${PAY.petty} dollars, finish pays ${PAY.job} dollars`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the route was not finished'); return; }
    if (!this.bus || this.bus.destroyed || this.game.player.vehicle !== this.bus) {
      this.endShift(false, this.bus?.destroyed ? 'The bus broke down' : 'You left the bus - shift abandoned');
      return;
    }
    const s = this.current();
    if (!s) return;
    const busPos = this.bus.position;
    const dLane = Math.hypot(busPos.x - s.lx, busPos.z - s.lz);
    if (s.stage === 'drive') {
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.lx, 0.06, s.lz, 2.6 + Math.sin(this.game.time * 5) * 0.25);
      if (dLane < ARRIVE_R && Math.abs(this.bus.speed) < 5) {
        s.stage = 'doors'; s.left = DOOR_SECONDS;
        this.game.hud.toast(`STOP ${this.index + 1}/${STOPS}`, s.dodger ? 'Open the doors - then watch for a fare dodger' : 'Open the doors to take fares');
        this.spawnDodger(s);
        this.showCurrent();
      }
    } else {
      s.left -= dt;
      if (s.left <= 0) { this.lateStop(); return; }
      this.game.frameBlips.push(this.blip);
      this.ring.set(s.lx, 0.06, s.lz, 2.6);
      if (this.dodger && Math.hypot(cam.x - s.x, cam.z - s.z) < 140) {
        try { this.dodger.update(dt); } catch { /* not ready */ }
      }
      const p = this.game.player.position;
      if (!this.game.dead) {
        if (s.stage === 'doors') {
          (this.game as any).interact?.offer({
            id: 'bus-driver-shift-doors', x: busPos.x, y: 1.2, z: busPos.z, r: 9, priority: 6, hold: 1, vehicleOk: true,
            label: `Open the doors - stop ${this.index + 1}/${STOPS} - hold to work - ${Math.ceil(s.left)}s or it pays nothing`,
            act: () => this.openDoors(),
          });
        } else if (s.stage === 'collect') {
          (this.game as any).interact?.offer({
            id: 'bus-driver-shift-dodger', x: busPos.x, y: 1.2, z: busPos.z, r: 10, priority: 8, hold: 1, vehicleOk: true,
            label: `Collect the fare dodger - hold to work - ${Math.ceil(s.left)}s or the stop pays nothing`,
            act: () => this.collectDodger(),
          });
        }
      }
      void p;
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(s.stage === 'drive'
      ? `STOP ${this.index + 1}/${STOPS} - DRIVE TO THE BLIP - ${Math.round(dLane)}m - ${mins}:${String(secs).padStart(2, '0')} left - earned ${this.earned} dollars`
      : `STOP ${this.index + 1}/${STOPS} - ${s.stage === 'doors' ? 'OPEN THE DOORS' : 'COLLECT THE DODGER'} - ${Math.ceil(s.left)}s - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, stop: this.index + 1, stops: this.stops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      hasBus: !!this.bus, shifts: this.shifts, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.dodgerRing.remove(); } catch { /* already gone */ }
    this.clearDodger();
    this.dropBus();
    this.stops = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).busDriverShift;
  }
}
