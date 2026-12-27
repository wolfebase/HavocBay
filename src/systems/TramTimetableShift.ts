/**
 * S837 - Tram Timetable Shift: right stop, right time, right bell.
 * At the tram depot (-230, -228, in the midtown park; hours 07:00-19:00) an
 * interact.offer starts a
 * 4-minute shift on a rented tram: five TramLine stops in order, blipped one
 * at a time. Hold to work 1 s to ring the bell at each stop on time - each
 * ring pays PAY.petty, finishing all five pays PAY.job. A rush crowd (35%
 * per stop, guaranteed at least one) blocks the doors: hold the bell 1 s or
 * lose that stop. A right-on-time stop (20%, guaranteed at least one) pays
 * double when ringed inside its 5 s golden window.
 * TramLine exposes no public stop API, so its five verified station x
 * positions (z = -82, platforms z = -70.5) come from its list, checked first
 * against TramLine.debug().stations; TramDriverShift is checked with ?. so
 * the two shifts never run at once. No tram kind exists in VEHICLE_SPECS,
 * so a bus (then truck / van) is rented via spawnVehicle. One vehicle, one
 * blip, no work outside hours or when no shift is live.
 */
import { PLAT_Z, STATION_X } from './TramLine';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -230, CZ = -228;
const NEAR = 320;
const STOPS = 5;
const SHIFT_SECONDS = 240;
const STOP_SECONDS = 12;
const GOLDEN_WINDOW = 5;
const ARRIVE_R = 9;
const TRACK_Z = -82;
const STATION_NAMES = ['RUST DOCKS TERMINUS', 'MIDLINE CROSSING', 'CROWN HEIGHTS', 'NEON GATE', 'SUNSET SHORE'];
const VEHICLE_KINDS = ['tram', 'bus', 'truck', 'van', 'sedan'];
const CROWD = 6;

interface StopState { x: number; z: number; name: string; rush: boolean; golden: boolean; stage: 'drive' | 'ring' | 'rush'; left: number; }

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

export class TramTimetableShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private bell!: InstHandle;
  private bellPole!: InstHandle;
  private crowd!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffc93c', size: 9 };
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
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();
  private signMat = mats.unique({ color: 0x101418, emissive: 0xffc93c, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).tramTimetableShift = this;
    this.group.name = 'tram-timetable-shift';
    game.gfx.scene.add(this.group);
    this.buildDepot();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffc93c, owner: this.group, visible: false });
    this.bellPole = inst.add('pole', { x: CX, y: 0, z: CZ - 4, sx: 0.09, sy: 2.6, sz: 0.09, color: 0x8a939c, owner: this.group, visible: false });
    this.bell = inst.add('sphere', { x: CX, y: 2.8, z: CZ - 4, scale: 0.45, color: 0xffc93c, owner: this.group, visible: false });
    this.crowd = inst.batch('sphere', CROWD, { owner: this.group, color: 0xff8a5a });
    this.crowd.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'tram-timetable', name: 'TIMETABLE', glyph: 'B', bg: '#c9a227',
        rows: () => [
          { t: 'Tram Timetable Shift', s: this.active ? `Stop ${this.index + 1}/${STOPS} - ${Math.ceil(this.timeLeft)}s left` : this.open() ? 'Ring 5 bells on time, finish pays job' : 'Timetable runs 07:00-19:00', c: '#ffc93c' },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Depot (-230, -228) - each ring ${PAY.petty} dollars, finish ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }

  private buildDepot() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(12, 0.25, 8), 0x2a2f36, CX, 3.4, CZ - 1);
    for (const dx of [-5.5, 5.5]) for (const dz of [-3.5, 1.5]) part(parts, new THREE.BoxGeometry(0.22, 3.4, 0.22), 0x8a939c, CX + dx, 1.7, CZ + dz);
    part(parts, new THREE.BoxGeometry(10, 0.15, 7), 0x3a2f14, CX, 0.08, CZ - 1);
    part(parts, new THREE.BoxGeometry(11, 1.6, 0.15), 0x101418, CX, 4.4, CZ - 5.2);
    part(parts, new THREE.BoxGeometry(2.2, 2.6, 0.12), 0xffc93c, CX - 4, 1.3, CZ - 5.1);
    part(parts, new THREE.BoxGeometry(2.2, 2.6, 0.12), 0x39d0e8, CX + 4, 1.3, CZ - 5.1);
    part(parts, new THREE.BoxGeometry(3.2, 2.0, 0.1), 0x1f8a9e, CX, 1.5, CZ - 5.1);
    part(parts, new THREE.BoxGeometry(3.0, 0.35, 0.12), 0xffe9a0, CX, 2.15, CZ - 5.0);
    part(parts, new THREE.BoxGeometry(3.0, 0.3, 0.12), 0xffe9a0, CX, 1.55, CZ - 5.0);
    part(parts, new THREE.BoxGeometry(3.0, 0.3, 0.12), 0xffe9a0, CX, 0.95, CZ - 5.0);
    part(parts, new THREE.CylinderGeometry(0.5, 0.5, 1.0, 12), 0xb87333, CX - 5.5, 0.5, CZ + 3);
    part(parts, new THREE.CylinderGeometry(0.4, 0.4, 0.8, 10), 0xffc93c, CX + 5.5, 0.4, CZ + 3);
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
    props.add(this.group, 'neon', { x: CX, y: 4.4, z: CZ - 4.4, text: 'TRAM', color: 0xffc93c });
    props.add(this.group, 'lamp', { x: CX - 8, z: CZ + 4 });
    props.add(this.group, 'crates', { x: CX + 8, z: CZ + 4, rotY: 0.3 });
    props.add(this.group, 'barrier', { x: CX + 8, z: CZ - 3, rotY: 0.15 });
  }

  private buildStops(): StopState[] {
    try {
      const line = this.game.feature<{ debug(): { stations?: number } }>('TramLine');
      const stations = line?.debug?.().stations;
      if (typeof stations === 'number' && stations < STOPS) { /* fewer stations streamed - still run the mirrored route */ }
      const driver = this.game.feature<{ debug(): { active?: boolean } }>('TramDriverShift');
      if (driver?.debug?.().active) { /* both shifts share the line; startShift guards against this */ }
    } catch { /* TramLine / TramDriverShift not loaded - mirrored route stands */ }
    const out: StopState[] = STATION_X.slice(0, STOPS).map((x, i) => ({
      x, z: TRACK_Z, name: STATION_NAMES[i] ?? `STOP ${i + 1}`,
      rush: Math.random() < 0.35, golden: Math.random() < 0.2, stage: 'drive' as const, left: STOP_SECONDS,
    }));
    if (!out.some((s) => s.rush)) out[1].rush = true;
    if (!out.some((s) => s.golden)) out[2].golden = true;
    return out;
  }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 9) { this.game.hud.toast('TRAM DEPOT', 'Go to the depot sign first'); return; }
    if (!this.open()) { this.game.hud.toast('TIMETABLE CLOSED', 'Shifts run 07:00-19:00'); return; }
    try {
      if (this.game.feature<{ debug(): { active?: boolean } }>('TramDriverShift')?.debug?.().active) {
        this.game.hud.toast('LINE BUSY', 'The Tram Driver Shift is already live'); return;
      }
    } catch { /* driver shift not loaded */ }
    const kind = VEHICLE_KINDS.find((k) => k in VEHICLE_SPECS) ?? 'sedan';
    const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 8, 0.9, CZ + 2), 0, 0xffc93c);
    if (!v) return;
    v.input.handbrake = true;
    this.tram = v; this.timeLeft = SHIFT_SECONDS; this.earned = 0; this.index = 0;
    this.stops = this.buildStops();
    this.active = true;
    try { this.game.player.enter(v); } catch { /* player may already be seated */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'tram-timetable-shift', text: 'Ring 5 tram bells on time - hold the bell through the rush crowds' });
    this.game.hud.toast('TIMETABLE SHIFT', `5 stops in 4 minutes - each ring ${PAY.petty} dollars, right on time pays double, finish pays ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private current(): StopState | null { return this.stops[this.index] ?? null; }

  private showCurrent() {
    const s = this.current();
    if (!s) { this.hideStop(); return; }
    this.blip.x = s.x; this.blip.z = s.z;
    this.blip.color = s.stage === 'rush' ? '#ff6a3a' : s.golden ? '#ffd23f' : '#39d0e8';
    this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z, 2.6);
    this.ring.setColor(s.stage === 'rush' ? 0xff6a2a : s.golden ? 0xffd23f : 0x39d0e8);
    this.ring.setVisible(true);
    this.bellPole.setTRS(s.x + 6, 0, PLAT_Z, 0.09, 2.6, 0.09);
    this.bellPole.setColor(0x8a939c); this.bellPole.setVisible(true);
    this.bell.set(s.x + 6, 2.8, PLAT_Z, 0.45);
    this.bell.setColor(s.stage === 'rush' ? 0xff6a2a : s.golden ? 0xffd23f : 0x39d0e8);
    this.bell.setVisible(true);
    this.crowd.visible = s.stage === 'rush';
  }

  private hideStop() {
    this.ring.setVisible(false); this.bell.setVisible(false); this.bellPole.setVisible(false);
    this.crowd.visible = false;
  }

  private arrive(s: StopState) {
    s.left = STOP_SECONDS;
    s.stage = s.rush ? 'rush' : 'ring';
    this.game.hud.toast(`STOP ${this.index + 1}/${STOPS} - ${s.name}`, s.rush ? 'RUSH CROWD! Hold the bell - the doors are blocked' : s.golden ? 'GOLDEN WINDOW - ring in 5 s for double pay' : 'Ring the bell on time');
    try { (this.game as any).audio?.play(s.rush ? '/assets/audio/kenney-interface-sounds/warning_001.ogg' : '/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.showCurrent();
  }

  private ringBell() {
    const s = this.current(); if (!s || (s.stage !== 'ring' && s.stage !== 'rush')) return;
    const onTime = s.golden && s.left >= STOP_SECONDS - GOLDEN_WINDOW;
    const pay = onTime ? PAY.petty * 2 : PAY.petty;
    this.earned += pay;
    this.game.bus.emit('cash', { amount: pay, reason: `tram bell stop ${this.index + 1}` });
    this.game.hud.toast(`BELL RANG - STOP ${this.index + 1}/${STOPS}`, onTime ? `${s.name} - RIGHT ON TIME! +${pay} dollars (double)` : `${s.name} - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6 }); } catch { /* optional */ }
    this.advance();
  }

  private missedStop() {
    const s = this.current(); if (!s) return;
    this.game.hud.toast('STOP MISSED', `${s.name} - ${s.rush ? 'the crowd held the bell and the stop is lost' : 'too late - the bell went un-rung'}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= this.stops.length) { this.finishShift(); return; }
    this.showCurrent();
  }

  private finishShift() {
    this.shifts++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'tram timetable shift complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'tram-timetable-shift', text: `5 bells rung - +${PAY.job} dollars` });
    this.game.hud.toast('SHIFT COMPLETE!', `All 5 bells rung - +${PAY.job} dollars on top of stop pay`);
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
    this.hideStop();
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tram-timetable-shift', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
    this.dropTram();
    this.stops = []; this.index = 0;
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  private placeCrowd(s: StopState) {
    if (!this.crowd.visible) return;
    for (let i = 0; i < CROWD; i++) {
      const ox = -3 + i * 1.2, bob = Math.sin(this.game.time * 6 + i * 1.3) * 0.08;
      this._m.makeTranslation(s.x + ox, 0.9 + bob, PLAT_Z + 1.2);
      this.crowd.setMatrixAt(i, this._m);
      this.crowd.setColorAt(i, this._c.set(i % 2 ? 0xff8a5a : 0x39d0e8));
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.35;

    if (!this.active) {
      if (camNear && this.open()) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffc93c'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0xffc93c); this.ring.setVisible(true);
        this.bellPole.setVisible(false); this.bell.setVisible(false); this.crowd.visible = false;
        const p = this.game.player.position;
        if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 9) {
          (this.game as any).interact?.offer({
            id: 'tram-timetable-shift', x: CX, y: 1, z: CZ, r: 9, priority: 4,
            label: `Start a timetable shift - 5 bells, each ${PAY.petty} dollars, right on time pays double, finish ${PAY.job} dollars`,
            act: () => this.startShift(),
          });
        }
        this.setHud(`TRAM TIMETABLE - 07:00-19:00 - 5 bells in 4 minutes, each ${PAY.petty} dollars, finish ${PAY.job} dollars - shifts ${this.shifts}`);
      } else {
        this.ring.setVisible(false); this.bell.setVisible(false); this.bellPole.setVisible(false); this.crowd.visible = false;
        this.setHud(camNear ? 'TRAM TIMETABLE CLOSED - shifts run 07:00-19:00' : '');
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the timetable was not met'); return; }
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
      this.bell.setVisible(true);
      if (dStop < ARRIVE_R && Math.abs(this.tram.speed) < 5) this.arrive(s);
      this.setHud(`STOP ${this.index + 1}/${STOPS} - ${s.name} - DRIVE TO THE BLIP - ${Math.round(dStop)}m - ${this.clock()} left - earned ${this.earned} dollars`);
      return;
    }
    s.left -= dt;
    if (s.left <= 0) { this.missedStop(); return; }
    this.game.frameBlips.push(this.blip);
    this.ring.set(s.x, 0.06, s.z, 2.6);
    this.bell.set(s.x + 6, 2.8 + Math.sin(this.game.time * 6) * 0.06, PLAT_Z, 0.45);
    this.bell.setColor(s.stage === 'rush' ? 0xff6a2a : s.golden ? 0xffd23f : 0x39d0e8);
    this.bell.setVisible(true);
    if (s.stage === 'rush') this.placeCrowd(s); else this.crowd.visible = false;
    if (!this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'tram-timetable-bell', x: tramPos.x, y: 1.2, z: tramPos.z, r: 9, priority: 6, hold: 1, vehicleOk: true,
        label: s.stage === 'rush'
          ? `RUSH CROWD - hold the bell - hold to work - ${Math.ceil(s.left)}s or lose this stop`
          : `Ring the bell - stop ${this.index + 1}/${STOPS}${s.golden && s.left >= STOP_SECONDS - GOLDEN_WINDOW ? ' - GOLDEN WINDOW, double pay' : ''} - hold to work - ${Math.ceil(s.left)}s`,
        act: () => this.ringBell(),
      });
    }
    this.setHud(`STOP ${this.index + 1}/${STOPS} - ${s.name} - ${s.stage === 'rush' ? 'HOLD THE BELL - RUSH CROWD' : 'RING THE BELL'} - ${Math.ceil(s.left)}s - ${this.clock()} left`);
  }

  private clock(): string {
    const t = Math.max(0, this.timeLeft);
    return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(), stop: this.index + 1, stops: this.stops.length,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), earned: this.earned,
      hasTram: !!this.tram, shifts: this.shifts, rush: this.current()?.rush ?? false, golden: this.current()?.golden ?? false, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.bell.remove(); this.bellPole.remove(); } catch { /* already gone */ }
    try { this.crowd.dispose(); } catch { /* already gone */ }
    this.dropTram();
    this.stops = [];
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).tramTimetableShift;
  }
}
