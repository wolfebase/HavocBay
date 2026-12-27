/**
 * S1612 - Rain Dance: dance where the rain lands.
 * South sidewalk plaza at (93, 277), hours 15:00-21:00, on foot. A rain cell
 * drifts on a loop over six puddles; a puddle only pays while it is actually
 * wet, so you chase the weather instead of working a list in order. Hold to
 * dance a wet puddle for PAY.job; all six bank PAY.gig. A dry step pays
 * nothing and costs 10 s. game.weather feeds the drying rate and game.music
 * steers to a dance station while a run is live; both are optional (?.).
 * Show spot: 93,2,277,17 looking at 93,2,266.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 93, CZ = 277; // start marker on the south sidewalk of the z=246 road, 11 m east of the x=82 road
const OPEN_H = 15, CLOSE_H = 21, NEAR = 300;
const RUN_T = 240, HOLD_T = 1.0, DRY_COST = 10;
const CELL_R = 9, CELL_RX = 13, CELL_RZ = 5, CELL_SPEED = 3.2;
const WET_NEED = 0.5;

const SPOTS: { x: number; z: number }[] = [
  { x: 93, z: 275 }, { x: 100, z: 281 }, { x: 107, z: 275 },
  { x: 96, z: 280.5 }, { x: 104, z: 280.5 }, { x: 111, z: 279 },
];

export class RainDance implements System {
  static anchor = { x: 93, z: 277, r: 140 };
  private group = new THREE.Group();
  private discs!: InstBatch;
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private left = 0;
  private doneCount = 0;
  private done: boolean[] = [false, false, false, false, false, false];
  private wet: number[] = [0, 0, 0, 0, 0, 0];
  private dryAt: number[] = [-99, -99, -99, -99, -99, -99];
  private shownWet: number[] = [-1, -1, -1, -1, -1, -1];
  private cellPhase = 0;
  private cellX = CX;
  private cellZ = CZ;
  private wetAcc = 0;
  private prevStation: string | null = null;
  private tookMusic = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).rainDance = this;
    this.group.name = 'rain-dance';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.discs = inst.batch('disc', SPOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.1, 1, 2.1) });
    for (let i = 0; i < SPOTS.length; i++) {
      this._m.makeTranslation(SPOTS[i].x, 0.06, SPOTS[i].z);
      this.discs.setMatrixAt(i, this._m);
      this.discs.setColorAt(i, this._c.setHex(0x4a5a66));
    }
    this.discs.visible = true;
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 3, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9be8ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down mid-dance'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'rain-dance', name: 'DANCE', glyph: 'D', bg: '#1a6a8a',
        rows: () => [
          { t: 'Rain Dance', s: this.active ? `${this.doneCount}/6 danced - ${Math.ceil(this.left)}s left` : this.open() ? `6 puddles, wet pays ${PAY.job} dollars, finish ${PAY.gig} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#35e0ff' },
          { t: 'Start a dance', s: this.active ? 'Dance live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'stall', { x: 94, z: 279, rotY: 0.35, text: 'RAIN DANCE', color: 0x35e0ff });
    props.add(this.group, 'neon', { x: 93, y: 4.2, z: 272.5, text: 'DANCE', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 100, z: 276 });
    props.add(this.group, 'bench', { x: 104.5, z: 281, rotY: -0.3, color: 0x8a5a3a });
    props.add(this.group, 'crates', { x: 95, z: 274.5, rotY: 0.25, color: 0x8a6a40 });
    props.add(this.group, 'cones', { x: 108, z: 276.5, rotY: 0.2, color: 0xd8322a });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private raining(): boolean {
    const w: any = (this.game as any).weather;
    if (w?.raining === true) return true;
    if (w?.cur) return w.cur.rain > 0.3 || w.cur.storm > 0.15;
    return w?.name === 'rain' || w?.name === 'storm';
  }

  private music(): import('../audio/MusicBus').MusicBus | undefined {
    return (this.game as any).music as import('../audio/MusicBus').MusicBus | undefined;
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    if (!this.open()) { this.game.hud.toast('RAIN DANCE', `Closed - ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('RAIN DANCE', 'Go to the dance marker first'); return; }
    this.active = true; this.left = RUN_T; this.doneCount = 0;
    for (let i = 0; i < SPOTS.length; i++) { this.done[i] = false; this.wet[i] = 0; this.dryAt[i] = -99; }
    this.cellPhase = Math.random() * Math.PI * 2;
    const m = this.music();
    this.prevStation = null; this.tookMusic = false;
    if (m?.available) {
      this.prevStation = m.station;
      try { if (m.play('funktion')) this.tookMusic = true; } catch { /* music optional */ }
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'rain-dance', text: 'Dance 6 puddles while the rain cell is over them' });
    this.game.hud.toast('RAIN DANCE', `6 puddles in 4 minutes - wet pays ${PAY.job} dollars, all 6 pay ${PAY.gig} dollars${this.raining() ? ' - rain is up' : ''}`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private stop(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'rain-dance', text: why });
    this.game.hud.toast(ok ? 'DANCE COMPLETE!' : 'DANCE OVER', why);
    this.sound(ok ? '/assets/audio/kenney-interface-sounds/confirmation_001.ogg' : '/assets/audio/kenney-interface-sounds/error_001.ogg', 0.55);
    const m = this.music();
    if (this.tookMusic && m?.available) {
      try { if (this.prevStation) m.play(this.prevStation); else m.stop(1.5); } catch { /* music optional */ }
    }
    this.tookMusic = false;
    this.setHud('');
  }

  private dance(i: number) {
    if (!this.active || this.done[i] || this.game.time - this.dryAt[i] < 2.5) return;
    const s = SPOTS[i];
    if (this.wet[i] >= WET_NEED) {
      this.done[i] = true; this.doneCount++;
      this.wet[i] = 0;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'rain dance - wet puddle' });
      this.game.hud.toast(`DANCED ${this.doneCount}/6`, `Wet puddle - +${PAY.job} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
      if (this.doneCount >= SPOTS.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'rain dance complete' });
        this.stop(true, `All 6 puddles danced - gig banked +${PAY.gig} dollars`);
      }
    } else {
      this.dryAt[i] = this.game.time;
      this.left = Math.max(0, this.left - DRY_COST);
      this.game.hud.toast('DRY STEP', `Puddle ${i + 1} is dry - -${DRY_COST} s, wait for the rain cell`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.45);
      if (this.left <= 0) this.stop(false, `Out of time with ${this.doneCount}/6 danced`);
    }
  }

  /** 1 Hz: the rain cell soaks, the sky dries. Global rain only slows drying. */
  private wetCheck() {
    const dryRate = this.raining() ? 0.08 : 0.3;
    for (let i = 0; i < SPOTS.length; i++) {
      const dx = SPOTS[i].x - this.cellX, dz = SPOTS[i].z - this.cellZ;
      const under = dx * dx + dz * dz < CELL_R * CELL_R;
      this.wet[i] = Math.max(0, Math.min(1, this.wet[i] + (under ? 0.55 : -dryRate)));
      const shown = this.wet[i] < WET_NEED ? 0 : 1;
      if (shown !== this.shownWet[i]) {
        this.shownWet[i] = shown;
        this._c.setHex(this.done[i] ? 0x3cdc5a : shown ? 0x35c8ff : 0x4a5a66);
        this.discs.setColorAt(i, this._c);
      }
    }
  }

  private targetIndex(): number {
    const p = this.game.player.position;
    let best = -1, bestDist = Infinity;
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < SPOTS.length; i++) {
        if (this.done[i] || (pass === 0 && this.wet[i] < WET_NEED)) continue;
        const d = (SPOTS[i].x - p.x) ** 2 + (SPOTS[i].z - p.z) ** 2;
        if (d < bestDist) { bestDist = d; best = i; }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // Rain cell drifts on a loop across the sidewalk strip; moves itself.
    this.cellPhase += (d * CELL_SPEED) / 12.5;
    this.cellX = 102 + Math.cos(this.cellPhase) * CELL_RX;
    this.cellZ = 278 + Math.sin(this.cellPhase * 1.7) * CELL_RZ;
    this.wetAcc += d;
    if (this.wetAcc >= 1) { this.wetAcc = 0; this.wetCheck(); }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    if (!this.active) {
      const pulse = 3.2 + Math.sin(this.game.time * 3) * 0.3;
      this.ring.set(CX, 0.08, CZ, pulse);
      this.ring.setColor(this.open() ? 0x35e0ff : 0x5a6a72);
      this.ring.setVisible(true);
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#35e0ff' : '#5a6a72'; this.blip.size = 8;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'rain-dance-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
          label: this.open() ? `Start rain dance - 6 puddles, finish pays ${PAY.gig} dollars` : `Rain Dance (closed - ${OPEN_H}:00-${CLOSE_H}:00)`,
          act: () => this.start(),
        });
      }
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 1600) {
        this.setHud(this.open()
          ? `RAIN DANCE - chase the rain cell: wet puddle pays ${PAY.job} dollars, all 6 pay ${PAY.gig} dollars${this.raining() ? ' - rain is up' : ''}`
          : `RAIN DANCE - closed (open ${OPEN_H}:00-${CLOSE_H}:00)`);
      } else this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.stop(false, `Out of time with ${this.doneCount}/6 danced`); return; }
    const ti = this.targetIndex();
    if (ti >= 0) {
      this.ring.set(SPOTS[ti].x, 0.08, SPOTS[ti].z, 2.6 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setColor(this.wet[ti] >= WET_NEED ? 0x3cdc5a : 0xffc833);
      this.ring.setVisible(true);
      this.blip.x = SPOTS[ti].x; this.blip.z = SPOTS[ti].z;
      this.blip.color = this.wet[ti] >= WET_NEED ? '#3cdc5a' : '#ffc833'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
    } else this.ring.setVisible(false);

    if (onFoot) {
      for (let i = 0; i < SPOTS.length; i++) {
        if (this.done[i] || this.game.time - this.dryAt[i] < 2.5) continue;
        if ((p.x - SPOTS[i].x) ** 2 + (p.z - SPOTS[i].z) ** 2 < 20.25) {
          const wetNow = this.wet[i] >= WET_NEED;
          (this.game as any).interact?.offer({
            id: `rain-dance-puddle-${i}`, x: SPOTS[i].x, y: 1, z: SPOTS[i].z, r: 4.5, priority: 5, hold: HOLD_T,
            label: wetNow ? `Dance puddle ${i + 1}/6 - WET, hold, +${PAY.job} dollars` : `Dance puddle ${i + 1}/6 - DRY, hold costs ${DRY_COST} s`,
            act: () => this.dance(i),
          });
        }
      }
    }
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`RAIN DANCE ${this.doneCount}/6 - ${mins}:${String(secs).padStart(2, '0')} left - ${ti >= 0 && this.wet[ti] >= WET_NEED ? 'WET PUDDLE READY' : 'chase the rain cell'}${this.raining() ? ' - rain is up' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.visible, done: this.doneCount, timeLeft: Math.max(0, Math.round(this.left * 10) / 10),
      wet: [...this.wet], cell: { x: Math.round(this.cellX), z: Math.round(this.cellZ) },
      open: this.open(), raining: this.raining(), music: !!this.tookMusic, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.discs.dispose(); this.ring.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).rainDance;
  }
}
