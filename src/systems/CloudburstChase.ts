import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import type { InteractOffer } from './Interact';

const CX = 1210, CZ = -1105;
const NEAR = 300;
const RUN_TIME = 360;
const NEED = 4;
const HIDE_NEED = 12;
const OPEN_H = 14, CLOSE_H = 20;
const RX = CX + 38, RZ = CZ - 26;
const RAIN_R = 52;
const ACCENT = 0x35c8ff;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const NEAR_SQ = NEAR * NEAR;
const RAIN_SQ = RAIN_R * RAIN_R;
const ENTRY_SQ = 49;
// Module-level distance / flag cache (R22): computed once per frame (or once
// per 1 Hz idle tick), written only when a value actually changes, so idle
// frames do no ground lookups, no sin() and no SharedInst writes.
let _camDistSq = Infinity;
let _playerDistSq = Infinity;
let _nearCam = false;
let _inHours = false;
let _playerNear = false;

type Phase = 'chase' | 'hiding' | 'between';

export class CloudburstChase implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private startRing!: InstHandle;
  private boundary!: InstBatch;
  private sheet: THREE.Mesh | null = null;
  private sheetMat: THREE.MeshBasicMaterial | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35c8ff', size: 9 };
  private disposed = false;
  private running = false;
  private phase: Phase = 'chase';
  private pursuits = 0;
  private timeLeft = 0;
  private hideT = 0;
  private betweenT = 0;
  private hzAcc = 0;
  private forcedWeather = false;
  private cops: Vehicle[] = [];
  private playerCar: Vehicle | null = null;
  private goalVec = new THREE.Vector3();
  private idleAcc = 1;
  private gyStart = 25.1;
  private gyRain = 25.1;
  private lastRingScale = -1;
  private lastHudKey = '';
  private entryOffer: InteractOffer | null = null;

  constructor(private game: Game) {
    (game as any).cloudburstChase = this;
    _camDistSq = Infinity; _playerDistSq = Infinity; _nearCam = false; _inHours = false; _playerNear = false;
    this.group.name = 'cloudburst-chase';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.gyStart = this.gy(CX, CZ);
    this.gyRain = this.gy(RX, RZ);
    this.entryOffer = {
      id: 'cloudburst-chase', x: CX, y: this.gyStart + 1, z: CZ, r: 7, priority: 3,
      label: `Start cloudburst chase - ${PAY.big} dollars`, vehicleOk: true,
      act: () => this.start(),
    };
    this.startRing = inst.add('ring', { x: CX, y: this.gy(CX, CZ) + 0.08, z: CZ, scale: 3, color: ACCENT, owner: this.group });
    this.boundary = inst.batch('ring', 8, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4) });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      _m.makeTranslation(RX + Math.cos(a) * RAIN_R, this.gy(RX + Math.cos(a) * RAIN_R, RZ + Math.sin(a) * RAIN_R) + 0.08, RZ + Math.sin(a) * RAIN_R);
      this.boundary.setMatrixAt(i, _m);
      this.boundary.setColorAt(i, _c.setHex(ACCENT));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aee9ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private gy(x: number, z: number): number {
    try { return this.game.city?.heightAt(x, z) ?? 25.1; } catch { return 25.1; }
  }
  private wanted(): any { return (this.game as any).wanted; }
  private weather(): any { return (this.game as any).weather; }
  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private build() {
    const gy = this.gy(CX, CZ);
    props.add(this.group, 'gantry', { x: CX, y: gy, z: CZ, rotY: Math.PI / 2, text: 'CLOUDBURST', color: ACCENT });
    props.add(this.group, 'neon', { x: CX + 7, y: gy + 4.2, z: CZ - 7, rotY: -0.3, text: 'RAIN', color: ACCENT });
    props.add(this.group, 'cones', { x: CX - 8, y: gy, z: CZ + 8, rotY: 0.2, color: 0xff7722 });
    props.add(this.group, 'lamp', { x: CX - 10, y: gy, z: CZ - 9, color: ACCENT });
    props.add(this.group, 'crates', { x: CX + 12, y: gy, z: CZ + 9, rotY: 0.4, color: 0x8a6a40 });
    props.add(this.group, 'floodlight', { x: CX - 13, y: gy, z: CZ + 6, rotY: 0.8, color: ACCENT });
    // Rain sheet: a translucent wall of downpour over the hiding field. Procedural
    // fallback when the real weather system is absent; also dresses the zone.
    const geo = new THREE.BoxGeometry(RAIN_R * 2, 16, RAIN_R * 1.4);
    this.sheetMat = mats.uniqueBasic({ color: 0x6fb7ff, transparent: true, opacity: 0.16, depthWrite: false });
    this.sheet = new THREE.Mesh(geo, this.sheetMat);
    this.sheet.position.set(RX, this.gy(RX, RZ) + 8, RZ);
    this.sheet.visible = false;
    this.sheet.renderOrder = 2;
    this.group.add(this.sheet);
  }

  private inRain(x: number, z: number): boolean {
    const dx = x - RX, dz = z - RZ;
    return dx * dx + dz * dz < RAIN_SQ;
  }
  private setSheetVisible(v: boolean) {
    if (this.sheet && this.sheet.visible !== v) this.sheet.visible = v;
  }
  private pushBlip(x: number, z: number) {
    if (this.blip.x !== x) this.blip.x = x;
    if (this.blip.z !== z) this.blip.z = z;
    this.game.frameBlips.push(this.blip);
  }
  private raining(): boolean {
    const w = this.weather();
    if (w && typeof w.cur?.rain === 'number') return w.cur.rain > 0.35;
    return this.forcedWeather;
  }
  private setWeather(name: string, immediate = true) {
    const w = this.weather();
    if (w?.setWeather) { try { w.setWeather(name as any, immediate); } catch { /* local sheet only */ } }
    this.forcedWeather = name === 'storm' || name === 'rain';
    this.setSheetVisible(this.running && this.forcedWeather);
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true;
    this.phase = 'chase';
    this.pursuits = 0;
    this.timeLeft = RUN_TIME;
    this.hideT = 0;
    this.hzAcc = 0;
    this.idleAcc = 0;
    this.lastHudKey = '';
    this.spawnPlayerCar();
    this.spawnCops();
    this.setWeather('storm');
    const w = this.weather(); if (w) w.auto = false;
    try { this.wanted()?.addHeat(80); } catch { /* heat is a bonus */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'cloudburst-chase', text: `Cloudburst chase - shed ${NEED} pursuits in the rain` });
    this.game.hud.toast('CLOUDBURST CHASE', `Shed ${NEED} pursuits - dive into the rain`);
    this.sound(0.5);
  }

  private spawnPlayerCar() {
    if (this.game.player.vehicle) return;
    try {
      const kind = 'sports' in (this.game as any).vehicles ? 'sports' : 'sedan';
      const v = this.game.spawnVehicle(kind, new THREE.Vector3(CX - 14, this.gy(CX - 14, CZ) + 0.9, CZ + 4), Math.PI / 2, 0x2fd8ff);
      v.input.handbrake = true;
      this.playerCar = v;
    } catch { this.playerCar = null; }
  }

  private spawnCops() {
    this.clearCops();
    const base = this.game.player.position;
    for (let i = 0; i < 3; i++) {
      try {
        const yaw = Math.atan2(CX - (base.x + (i - 1) * 30), CZ - (base.z + 26));
        const v = this.game.spawnVehicle('police', new THREE.Vector3(base.x + (i - 1) * 30, this.gy(base.x + (i - 1) * 30, base.z + 26) + 0.9, base.z + 26), yaw, 0x1a2a4a);
        v.driver = 'ai'; v.siren = true; v.input.handbrake = false;
        const d = (this.game as any).traffic?.adopt?.(v, 1);
        if (d) { d.aggression = 1; d.goal = this.goalVec; }
        this.cops.push(v);
      } catch { /* fewer cops is still a chase */ }
    }
    if (!this.cops.length) this.game.hud.toast('NO COP CARS', 'The rain still hides you - keep driving');
  }

  private clearCops() {
    for (const c of this.cops) {
      if (!c || c.destroyed || this.game.player.vehicle === c) continue;
      try { this.game.removeVehicle(c); } catch { /* already gone */ }
    }
    this.cops.length = 0;
  }
  private releasePlayerCar() {
    if (this.playerCar && !this.playerCar.destroyed && this.game.player.vehicle !== this.playerCar) {
      try { this.game.removeVehicle(this.playerCar); } catch { /* already gone */ }
    }
    this.playerCar = null;
  }

  stop() {
    if (!this.running) { this.setHud(''); return; }
    this.running = false;
    this.phase = 'chase';
    this.clearCops();
    this.releasePlayerCar();
    const w = this.weather(); if (w) { w.auto = true; }
    this.setWeather('clear');
    this.setSheetVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'cloudburst-chase' });
    this.idleAcc = 1; // refresh hours / ring pose on the next idle frame
  }
  busy(): boolean { return this.running; }

  private shed() {
    this.pursuits++;
    this.hideT = 0;
    this.clearCops();
    this.setWeather('clear');
    this.game.hud.toast(`Pursuit shed ${this.pursuits}/${NEED}`, 'Sky cleared - they lost you');
    this.sound(0.6);
    if (this.pursuits >= NEED) { this.finish(); return; }
    this.phase = 'between';
    this.betweenT = 2.5;
  }

  private finish() {
    this.running = false;
    this.releasePlayerCar();
    const w = this.weather(); if (w) w.auto = true;
    this.setSheetVisible(false);
    this.setHud('');
    try { this.wanted()?.addHeat(-100); } catch { /* heat is a bonus */ }
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'cloudburst chase complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'cloudburst-chase' });
    this.game.hud.toast('CLOUDBURST CLEARED', `+${PAY.big} dollars - four pursuits gone`);
  }

  private fail() {
    this.running = false;
    this.clearCops();
    this.releasePlayerCar();
    const w = this.weather(); if (w) w.auto = true;
    this.setSheetVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'cloudburst-chase' });
    this.game.hud.toast('CHASE LOST', `Only ${this.pursuits}/${NEED} pursuits shed`);
  }

  private sound(v: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: v, position: this.game.player.position }); } catch { /* no audio */ }
  }

  private stepChase(d: number) {
    const p = this.game.player.position;
    this.goalVec.set(p.x, p.y, p.z);
    for (const c of this.cops) {
      const dr = (this.game as any).traffic?.drivers?.get(c);
      if (dr) { dr.goal = this.goalVec; dr.hold = false; }
      c.siren = true;
    }
    if (this.inRain(p.x, p.z)) {
      this.phase = 'hiding';
      this.hideT = 0;
      this.game.hud.toast('INSIDE THE DOWNPOUR', `Hold on - police losing sight`);
      for (const c of this.cops) {
        const dr = (this.game as any).traffic?.drivers?.get(c);
        if (dr) { dr.goal = null; dr.hold = true; }
      }
    }
  }

  private stepHiding(d: number) {
    const p = this.game.player.position;
    // 1 Hz rain check, only while hiding
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (!this.raining()) {
        this.timeLeft -= 10;
        this.game.hud.toast('RAIN MISS', '-10 seconds - the downpour broke');
        this.phase = 'chase';
        return;
      }
    }
    if (!this.inRain(p.x, p.z)) {
      // Left early: heat you shed comes back, plus a miss penalty.
      try { this.wanted()?.addHeat(10); } catch { /* heat is a bonus */ }
      this.timeLeft -= 10;
      this.game.hud.toast('LEFT THE RAIN EARLY', '+10 heat - they saw you again');
      this.phase = 'chase';
      return;
    }
    this.hideT += d;
    if (this.hideT >= HIDE_NEED) this.shed();
  }

  private stepBetween(d: number) {
    this.betweenT -= d;
    if (this.betweenT <= 0) {
      this.phase = 'chase';
      this.setWeather('storm');
      this.spawnCops();
      try { this.wanted()?.addHeat(60); } catch { /* heat is a bonus */ }
      this.game.hud.toast('NEW PURSUIT', `Pursuit ${this.pursuits + 1} of ${NEED} - back into the rain`);
    }
  }

  // 1 Hz idle refresh: hours, player-to-entry distance and the start ring's
  // pose are re-checked once per second and held between ticks, so an idle
  // feature touches no ground height, sin() or SharedInst write per frame.
  private idleTick() {
    const hours = this.inHours();
    if (hours !== _inHours) _inHours = hours;
    const p = this.game.player.position;
    const dSq = (p.x - CX) * (p.x - CX) + (p.z - CZ) * (p.z - CZ);
    if (dSq !== _playerDistSq) _playerDistSq = dSq;
    const near = !this.game.dead && dSq < ENTRY_SQ;
    if (near !== _playerNear) _playerNear = near;
    const scale = 3 + Math.sin(this.game.time * 2) * 0.3;
    if (scale !== this.lastRingScale) {
      this.lastRingScale = scale;
      this.startRing.set(CX, this.gyStart + 0.08, CZ, scale);
    }
    this.startRing.setVisible(hours); // deduped inside SharedInst
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const dSq = dx * dx + dz * dz;
    if (dSq !== _camDistSq) _camDistSq = dSq;
    const near = dSq < NEAR_SQ;
    if (near !== _nearCam) {
      _nearCam = near;
      if (this.group.visible !== near) this.group.visible = near; // hours never hide the group
    }
    if (!this.running) {
      if (!near) return; // far and idle: nothing to update at all
      this.idleAcc += dt;
      if (this.idleAcc >= 1) { this.idleAcc = 0; this.idleTick(); }
      // Between 1 Hz ticks the last pose / eligibility is held: no distance,
      // ground-height or ring re-check. Offer and blip use only cached flags.
      if (_playerNear && _inHours && this.entryOffer) (this.game as any).interact?.offer(this.entryOffer);
      this.pushBlip(CX, CZ);
      return;
    }
    // Live chase: rain sheet is state-only (setWeather / setSheetVisible),
    // never re-touched per frame; phase logic runs regardless of camera range.
    const d = Math.min(dt, 0.05);
    this.startRing.setVisible(false);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.timeLeft = 0; this.fail(); return; }
    if (this.phase === 'chase') this.stepChase(d);
    else if (this.phase === 'hiding') this.stepHiding(d);
    else this.stepBetween(d);
    this.pushBlip(RX, RZ);
    const mins = Math.ceil(this.timeLeft / 60);
    const key = this.phase + '|' + (this.phase === 'hiding' ? Math.ceil(this.hideT) : 0) + '|' + this.pursuits + '|' + mins;
    if (key !== this.lastHudKey) {
      this.lastHudKey = key;
      if (this.phase === 'hiding') this.setHud(`IN THE RAIN ${Math.ceil(this.hideT)}/${HIDE_NEED} - ${this.pursuits}/${NEED} shed - ${mins} min left`);
      else if (this.phase === 'between') this.setHud(`NEXT PURSUIT ${this.pursuits}/${NEED} - ${mins} min left`);
      else this.setHud(`DRIVE INTO THE RAIN - ${this.pursuits}/${NEED} shed - ${mins} min left`);
    }
  }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      pursuits: this.pursuits, phase: this.phase, timeLeft: Math.round(this.timeLeft),
      raining: this.raining(), cops: this.cops.length,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.running) { this.running = false; this.clearCops(); this.releasePlayerCar(); const w = this.weather(); if (w) w.auto = true; }
    this.game.gfx.scene.remove(this.group);
    this.sheet?.geometry.dispose();
    this.sheetMat?.dispose();
    this.startRing.remove();
    this.boundary.dispose();
    this.hud?.remove();
    delete (this.game as any).cloudburstChase;
  }
}
