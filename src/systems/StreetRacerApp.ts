import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = -20, CZ = -70;
const SX = -20, SZ = -78; // start grid: the lane beside the plaza (the plaza itself holds the climbing gym)
const HQ_X = -20, HQ_Z = -70; // the stall, on the pavement
const NEAR = 300;
const LAPS = 3;
const RACE_SECS = 240;
const GRACE_SECS = 12; // second place window after the rival finishes
const OPEN_H = 18, CLOSE_H = 23;
// Circuit: the four streets round the plaza, 4 m inside their middle lines.
const WP: { x: number; z: number }[] = [
  { x: -4, z: -78 }, { x: -4, z: -4 }, { x: -78, z: -4 }, { x: -78, z: -78 },
];
const LAP_LEN = 74 * 4; // 296 m
// Rival target speed (m/s) per lap: it gets faster every lap, so saving an
// attack lap for the one that hurts most is the whole game.
const RIVAL_SPEED = [13.5, 16, 19];

export class StreetRacerApp implements System {
  static anchor = { x: CX, z: CZ, r: 120 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private startRing!: InstHandle;
  private cpRing!: InstHandle;
  private blip: Blip = { x: SX, z: SZ, color: '#e8ecf0', size: 9 };
  private rival: Vehicle | null = null;
  private fallback: THREE.Group | null = null;
  private fallbackGeo: THREE.BufferGeometry | null = null;
  private fallbackMat: THREE.Material | null = null;

  private racing = false;
  private attackLap = 2; // chosen before the race: 1, 2 or 3
  private timeLeft = RACE_SECS;
  private raceT = 0;
  private pLap = 1; private pWp = 0;
  private rLap = 1; private rWp = 0;
  private rDist = 0; // fallback rival progress along the circuit
  private rivalDone = false;
  private graceT = 0;
  private acc = 0;
  private lastCpX = NaN; private lastCpZ = NaN;
  private wins = 0; private best = 0; private races = 0;

  constructor(private game: Game) {
    (game as any).streetRacerApp = this;
    void game.vehicles; void game.spawnVehicle; void game.hud;
    this.group.name = 'street-racer-app';
    this.runGroup.name = 'street-racer-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff9df0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    this.load();
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'streetracer', name: 'STREET RACER', glyph: 'R', bg: '#c21a8a',
          rows: () => (game as any).streetRacerApp?.rows?.() ?? [{ t: 'Racer offline', dim: true }],
        });
      } catch { /* phone app is optional */ }
    }
  }

  private build() {
    // Idle: one dark-grey RACE HQ stall (thin red line), a lamp and crates. No neon.
    props.add(this.group, 'stall', { x: HQ_X, z: HQ_Z, rotY: Math.PI, text: 'RACE HQ', color: 0x3a3f47 });
    const line = new THREE.Mesh(new THREE.BoxGeometry(3.1, 0.07, 0.05), mats.std({ color: 0xc23a34, roughness: 0.5 }));
    line.position.set(HQ_X, 1.02, HQ_Z - 0.81);
    line.castShadow = false;
    this.group.add(line);
    props.add(this.group, 'lamp', { x: HQ_X - 4, z: HQ_Z, color: 0xffd9a0 });
    props.add(this.group, 'crates', { x: HQ_X + 5, z: HQ_Z + 0.5, rotY: 0.3, color: 0xb07f45 });
    // Run only: cones and the start / checkpoint rings.
    for (let i = 0; i < 4; i++) props.add(this.runGroup, 'cones', { x: SX - 12 + i * 4, z: SZ + 5.4, color: 0xff7a1a });
    this.startRing = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 3.5, color: 0xffffff, owner: this.runGroup, visible: false });
    this.cpRing = inst.add('ringThin', { x: WP[0].x, y: 0.05, z: WP[0].z, scale: 4, color: 0x35e0ff, owner: this.runGroup, visible: false });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private load() {
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-street-racer') ?? '{}');
      this.wins = Math.max(0, Number(s.wins) || 0);
      this.races = Math.max(0, Number(s.races) || 0);
      this.best = Math.max(0, Number(s.best) || 0);
    } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-street-racer', JSON.stringify({ wins: this.wins, races: this.races, best: this.best })); } catch { /* private mode */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  rows() {
    if (this.racing) {
      return [
        { t: `Lap ${this.pLap}/${LAPS} - ${Math.ceil(this.timeLeft)}s left`, s: this.attackLap === this.pLap ? 'ATTACK LAP: rival is distracted, make up ground' : `Attack lap is ${this.attackLap}`, c: '#35e0ff' },
        { t: `Rival lap ${this.rivalDone ? 'FINISHED' : this.rLap}/${LAPS}`, s: this.rivalDone ? `${Math.ceil(this.graceT)}s to finish for second` : 'Rival gets faster every lap', c: '#ff5a4a' },
        { t: 'Abort race', s: 'No payout', c: '#ffb02e', act: () => this.stop() },
        { t: 'Records', s: `${this.wins} win(s) in ${this.races} race(s) - best ${this.best ? this.best.toFixed(1) + 's' : '-'}`, dim: true },
      ];
    }
    const out: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (!this.open()) out.push({ t: 'Pocket GP closed', s: `Races run ${OPEN_H}:00-${CLOSE_H}:00`, dim: true });
    out.push({ t: 'Attack lap: 1', s: this.attackLap === 1 ? 'Chosen - rival distracted on lap 1' : 'Pick the lap to hit hard', c: this.attackLap === 1 ? '#ffd23f' : undefined, act: () => { this.attackLap = 1; } });
    out.push({ t: 'Attack lap: 2', s: this.attackLap === 2 ? 'Chosen - rival distracted on lap 2' : 'Pick the lap to hit hard', c: this.attackLap === 2 ? '#ffd23f' : undefined, act: () => { this.attackLap = 2; } });
    out.push({ t: 'Attack lap: 3', s: this.attackLap === 3 ? 'Chosen - rival distracted on lap 3' : 'Pick the lap to hit hard', c: this.attackLap === 3 ? '#ffd23f' : undefined, act: () => { this.attackLap = 3; } });
    out.push({
      t: `Start pocket race - win ${PAY.big} dollars, second ${PAY.job}`,
      s: `3 laps, ${RACE_SECS}s, rival faster each lap. Get in a car near the start ring first.`,
      c: '#ffd23f', act: () => this.start(),
    });
    out.push({ t: 'Records', s: `${this.wins} win(s) in ${this.races} race(s) - best ${this.best ? this.best.toFixed(1) + 's' : '-'}`, dim: true });
    return out;
  }

  start() {
    if (this.disposed || this.racing) return;
    if (!this.open()) { this.game.hud.toast('POCKET GP CLOSED', `Races run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const v = this.game.player?.vehicle;
    if (!v) { this.game.hud.toast('NEED A CAR', 'Get in a car at the start ring, then tap start'); return; }
    const p = this.game.player.position;
    if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 > 60 * 60) { this.game.hud.toast('TOO FAR FROM THE GRID', 'Drive to the blip at the start ring first'); return; }
    this.spawnRival();
    this.runGroup.visible = true;
    this.startRing.setVisible(true); this.cpRing.setVisible(true);
    this.racing = true; this.timeLeft = RACE_SECS; this.raceT = 0;
    this.pLap = 1; this.pWp = 0; this.rLap = 1; this.rWp = 0; this.rDist = 0;
    this.rivalDone = false; this.graceT = 0; this.lastCpX = NaN;
    this.game.bus.emit('mission', { kind: 'start', id: 'street-racer', text: 'Pocket GP: 3 laps' });
    this.game.hud.toast('POCKET GP', `Lap 1 of 3 - attack lap ${this.attackLap}. Follow the blue ring.`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: p.clone() });
  }

  private spawnRival() {
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    if (typeof this.game.spawnVehicle === 'function') {
      try {
        const v = this.game.spawnVehicle(kind, new THREE.Vector3(SX - 8, 0.9, SZ), Math.PI / 2, 0x35e0ff);
        v.driver = 'ai'; v.input.handbrake = false; v.input.throttle = 0; v.input.steer = 0;
        this.rival = v;
        return;
      } catch { /* fall through to the local mesh */ }
    }
    // Local fallback rival: a simple car-shaped mesh driven kinematically.
    const parts: THREE.BufferGeometry[] = [];
    const body = new THREE.BoxGeometry(1.9, 0.55, 4.2).toNonIndexed(); body.translate(0, 0.55, 0); parts.push(body);
    const cab = new THREE.BoxGeometry(1.6, 0.5, 2).toNonIndexed(); cab.translate(0, 1.05, -0.3); parts.push(cab);
    const geo = mergeGeometries(parts, false); parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mat = mats.unique({ color: 0x35e0ff, roughness: 0.4, metalness: 0.3 });
    const g = new THREE.Group();
    g.add(new THREE.Mesh(geo, mat));
    g.position.set(SX - 8, 0, SZ); g.rotation.y = Math.PI / 2;
    this.group.add(g);
    this.fallback = g; this.fallbackGeo = geo; this.fallbackMat = mat;
  }

  private clearRival() {
    if (this.rival && !this.rival.destroyed && this.game.player?.vehicle !== this.rival) {
      try { this.rival.input.throttle = 0; this.rival.input.steer = 0; this.rival.input.handbrake = true; this.game.removeVehicle(this.rival); } catch { /* gone */ }
    }
    this.rival = null;
    if (this.fallback) { this.group.remove(this.fallback); this.fallback = null; }
    if (this.fallbackGeo) { this.fallbackGeo.dispose(); this.fallbackGeo = null; }
    if (this.fallbackMat) { this.fallbackMat.dispose(); this.fallbackMat = null; }
  }

  private hideRunMarks() {
    this.runGroup.visible = false;
    this.startRing?.setVisible(false); this.cpRing?.setVisible(false);
  }

  stop() {
    if (!this.racing) return;
    this.racing = false;
    this.hideRunMarks();
    this.clearRival();
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'street-racer' });
  }

  private finish(won: boolean, second: boolean) {
    const pay = won ? PAY.big : second ? PAY.job : 0;
    this.races++;
    if (won) this.wins++;
    if (won || second) this.best = this.best === 0 || this.raceT < this.best ? this.raceT : this.best;
    this.save();
    this.racing = false;
    this.hideRunMarks();
    this.clearRival();
    this.setHud('');
    this.game.bus.emit('mission', { kind: pay ? 'pass' : 'fail', id: 'street-racer' });
    if (pay) this.game.bus.emit('cash', { amount: pay, reason: 'pocket gp' });
    this.game.hud.toast(won ? 'POCKET GP WON' : second ? 'SECOND PLACE' : 'RACE OVER',
      won ? `+${PAY.big} dollars in ${this.raceT.toFixed(1)}s` : second ? `+${PAY.job} dollars - rival took it` : 'No payout');
  }

  private driveRival() {
    const r = this.rival;
    if (!r || r.destroyed) return;
    const wp = WP[this.rWp];
    const want = Math.atan2(wp.x - r.position.x, wp.z - r.position.z);
    const diff = Math.atan2(Math.sin(want - r.yaw), Math.cos(want - r.yaw));
    let target = RIVAL_SPEED[Math.min(this.rLap - 1, RIVAL_SPEED.length - 1)];
    if (this.rLap === this.attackLap) target *= 0.82; // crowd on the attack lap slows the rival
    r.input.handbrake = false;
    r.input.steer = THREE.MathUtils.clamp(-diff * 1.8, -1, 1);
    r.input.throttle = Math.abs(diff) > 1.9 ? -0.5
      : Math.abs(speedOf(r)) > target && Math.abs(diff) > 0.4 ? 0.1
      : Math.abs(speedOf(r)) > target ? -0.3 : 0.85;
  }

  private driveFallback(dt: number) {
    const f = this.fallback;
    if (!f) return;
    let target = RIVAL_SPEED[Math.min(this.rLap - 1, RIVAL_SPEED.length - 1)];
    if (this.rLap === this.attackLap) target *= 0.82;
    this.rDist += target * dt;
    // Walk the circuit from the start grid: legs are south, east, north, west.
    const legs: { x: number; z: number; dx: number; dz: number; len: number }[] = [
      { x: SX, z: SZ, dx: 1, dz: 0, len: SX - WP[0].x < 0 ? WP[0].x - SX : 0 }, // placeholder replaced below
      { x: WP[0].x, z: WP[0].z, dx: 0, dz: 1, len: 74 },
      { x: WP[1].x, z: WP[1].z, dx: -1, dz: 0, len: 74 },
      { x: WP[2].x, z: WP[2].z, dx: 0, dz: -1, len: 74 },
      { x: WP[3].x, z: WP[3].z, dx: 1, dz: 0, len: 74 },
    ];
    legs[0].len = Math.abs(WP[0].x - SX);
    let d = this.rDist;
    for (const leg of legs) {
      if (d <= leg.len) {
        f.position.set(leg.x + leg.dx * d, 0, leg.z + leg.dz * d);
        f.rotation.y = Math.atan2(leg.dx, leg.dz);
        return;
      }
      d -= leg.len;
    }
  }

  private checkLap(x: number, z: number, isPlayer: boolean) {
    const wp = WP[isPlayer ? this.pWp : this.rWp];
    if ((x - wp.x) ** 2 + (z - wp.z) ** 2 > 18 * 18) return;
    if (isPlayer) {
      this.pWp = (this.pWp + 1) % WP.length;
      if (this.pWp === 0) {
        if (this.pLap >= LAPS) { this.finish(!this.rivalDone, this.rivalDone); return; }
        this.pLap++;
        this.game.hud.toast(`LAP ${this.pLap}`, this.pLap === this.attackLap ? 'ATTACK LAP - rival distracted, push!' : `Rival speed up on lap ${this.pLap}`);
      }
    } else {
      this.rWp = (this.rWp + 1) % WP.length;
      if (this.rWp === 0) {
        if (this.rLap >= LAPS) { this.rivalDone = true; this.graceT = GRACE_SECS; this.game.hud.toast('RIVAL FINISHED', `${GRACE_SECS}s to finish for second`); return; }
        this.rLap++;
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near && !this.racing) return;
    if (!near && this.racing) { /* race keeps running while the camera is away */ }

    if (this.racing) {
      this.raceT += dt;
      this.timeLeft -= dt;
      if (this.rival) this.driveRival();
      else if (this.fallback) this.driveFallback(dt);
      if (this.rivalDone) {
        this.graceT -= dt;
        if (this.graceT <= 0) { this.finish(false, false); return; }
      }
      if (this.timeLeft <= 0) { this.finish(false, false); return; }
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        const p = this.game.player?.vehicle;
        if (p && !p.destroyed) this.checkLap(p.position.x, p.position.z, true);
        if (this.racing && this.rival && !this.rival.destroyed) this.checkLap(this.rival.position.x, this.rival.position.z, false);
        if (this.racing && this.fallback) { // fallback lap by progress
          const total = (WP[0].x - SX) + LAP_LEN;
          const lapsDone = Math.floor(this.rDist / total);
          if (lapsDone >= this.rLap) { this.rLap = lapsDone + 1; if (this.rLap > LAPS) { this.rivalDone = true; this.graceT = GRACE_SECS; } }
        }
      }
      const cp = WP[this.pWp];
      this.blip.x = cp.x; this.blip.z = cp.z;
      this.game.frameBlips.push(this.blip);
      if (cp.x !== this.lastCpX || cp.z !== this.lastCpZ) {
        this.lastCpX = cp.x; this.lastCpZ = cp.z;
        this.cpRing.set(cp.x, 0.05, cp.z, 4);
      }
      const v = this.game.player?.vehicle;
      const head = this.rivalDone ? `RIVAL HOME - ${Math.ceil(this.graceT)}s for second` : `POCKET GP ${this.pLap}/${LAPS} - ${Math.ceil(this.timeLeft)}s - rival lap ${this.rLap}`;
      this.setHud(v ? `${head}${this.pLap === this.attackLap ? ' - ATTACK LAP!' : ''}` : `${head} - get back in a car`);
      // Tap offer to abort while racing (phones + desktop).
      if (v) (this.game as any).interact?.offer({
        id: 'street-racer-abort', x: v.position.x, y: 1.2, z: v.position.z, r: 4, priority: 2,
        label: 'Abort pocket race', act: () => this.stop(), vehicleOk: true,
      });
      return;
    }

    // Idle: blip + start offer at the grid.
    this.game.frameBlips.push(this.blip);
    const p = this.game.player?.position;
    if (p && !this.game.player?.vehicle && !this.game.dead && (p.x - HQ_X) ** 2 + (p.z - HQ_Z) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'street-racer-start', x: HQ_X, y: 1, z: HQ_Z, r: 4, priority: 3,
        label: `Start pocket race - win ${PAY.big} dollars (phone app)`,
        act: () => this.game.hud.toast('GET IN A CAR', 'Drive onto the start ring, then start from the phone app'),
      });
    }
    if (p && this.game.player?.vehicle && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'street-racer-start', x: SX, y: 1, z: SZ, r: 4, priority: 3,
        label: `Start pocket race - win ${PAY.big} dollars`,
        act: () => this.start(), vehicleOk: true,
      });
    }
    this.setHud(this.open() && p && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 100 ? 'POCKET GP 18:00-23:00 - tap start in the car' : '');
  }

  busy(): boolean { return this.racing; }

  debug() {
    return {
      active: this.racing, visible: this.group.visible,
      lap: this.pLap, rivalLap: this.rLap, rivalDone: this.rivalDone,
      attackLap: this.attackLap, timeLeft: Math.ceil(this.timeLeft),
      open: this.open(), wins: this.wins, races: this.races, best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.racing) { this.racing = false; }
    this.clearRival();
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.startRing?.remove(); this.cpRing?.remove();
    delete (this.game as any).streetRacerApp;
  }
}

function speedOf(v: Vehicle): number { return v.speed; }
