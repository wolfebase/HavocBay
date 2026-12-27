/**
 * S1115 - Wet Paint Lane: crawl the paint, sprint the dry.
 * 10:00-18:00, in your own car at (480, -12) on the pavement of street x = 492: a 3-minute run over 4 blipped
 * wet-paint lanes 50 m apart. Cross each lane under 6 m/s for PAY.petty, then
 * sprint the dry gap over 14 m/s to double the next lane. Over 8 m/s smears
 * the paint: -10 s and +25 heat. Paint dries 45 s after a lane opens, so a
 * late crawl pays half. Clearing all 4 banks PAY.score.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';

const CX = 480, CZ = -12;
const NEAR = 320;
const DURATION = 180;
const CRAWL_MAX = 6;
const SMUDGE_MIN = 8;
const SPRINT_MIN = 14;
const DRY_AFTER = 45;
const LANE_R = 5;
const GAP = 50;
const PENALTY = 10;
const HEAT = 25;

const LANES: { x: number; z: number; name: string }[] = [
  { x: 480, z: -62, name: 'Lane 1' },
  { x: 480, z: -112, name: 'Lane 2' },
  { x: 480, z: -212, name: 'Lane 3' },
  { x: 480, z: -262, name: 'Lane 4' },
];

export class WetPaintLane implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private paints: InstBatch;
  private targetRing: InstHandle;
  private startRing: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: LANES[0].x, z: LANES[0].z, color: '#22c8ff', size: 11 };
  private active = false;
  private idx = 0;
  private clean = 0;
  private sprinted = 0;
  private startedAt = 0;
  private endsAt = 0;
  private nextAt = 0;
  private laneOpenedAt = 0;
  private phase: 'crawl' | 'sprint' = 'crawl';
  private gapMaxSpeed = 0;
  private sprintDone = false;
  private onFootT = 0;
  private disposed = false;
  private m = new THREE.Matrix4();
  private c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).wetPaintLane = this;
    this.group.name = 'wet-paint-lane';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    props.add(this.group, 'crates', { x: CX - 5, z: CZ + 3, rotY: 0.2, color: 0x22c8ff });
    props.add(this.group, 'lamp', { x: CX - 5.5, z: CZ - 3, color: 0x9fe6ff });
    this.paints = inst.batch('disc', LANES.length, { owner: this.group, base: new THREE.Matrix4().makeScale(LANE_R, 1, LANE_R) });
    for (let i = 0; i < LANES.length; i++) {
      this.m.makeTranslation(LANES[i].x, 0.06, LANES[i].z);
      this.paints.setMatrixAt(i, this.m);
      this.paints.setColorAt(i, this.c.set(0x1a6f8f));
    }
    this.targetRing = inst.add('ring', { x: LANES[0].x, y: 0.09, z: LANES[0].z, scale: 6, color: 0x22c8ff, owner: this.group });
    this.targetRing.setVisible(false);
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9fe6ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(this.hud); } catch { document.body.appendChild(this.hud); }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'wetpaint', name: 'WET PAINT', glyph: 'P', bg: '#0e5a78',
        rows: () => [
          { t: 'Wet Paint Lane', s: this.active ? `${this.idx}/4 lanes - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : '10:00-18:00 - drive in at 480, -12', c: '#22c8ff' },
          { t: this.active ? 'Run live' : 'Start run', s: this.active ? `Clean ${this.clean}/4` : `4 lanes, finish ${PAY.score} dollars`, act: () => this.start() },
        ],
      });
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.finish(false, 'Went down on wet paint'); });
  }

  busy() { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private speed(): number { const v = this.game.player.vehicle; return v ? Math.abs(v.speed) : 0; }

  private buildDressing() {
    const cans: THREE.BufferGeometry[] = [];
    const barrels: THREE.BufferGeometry[] = [];
    const cyl = (list: THREE.BufferGeometry[], x: number, y: number, z: number, r: number, h: number) => {
      const g = new THREE.CylinderGeometry(r, r, h, 12).toNonIndexed();
      g.translate(x, y, z); list.push(g);
    };
    for (const l of LANES) {
      // West side only: east of x = 480 is the x = 492 road, so cones and cans
      // flank each wet lane on the pavement side alone.
      for (const dx of [-7, -5.5]) inst.add(prop('cone'), { x: l.x + dx, y: 0, z: l.z + 4, sx: 2.56, sy: 1.56, sz: 2.56, owner: this.group });
      inst.add(prop('cone'), { x: l.x - 7, y: 0, z: l.z - 4, sx: 2.56, sy: 1.56, sz: 2.56, owner: this.group });
      inst.add(prop('cone'), { x: l.x - 7, y: 0, z: l.z, sx: 2.56, sy: 1.56, sz: 2.56, owner: this.group });
      cyl(cans, l.x - 6.5, 0.35, l.z + 1, 0.35, 0.7);
      cyl(cans, l.x - 6.5, 0.35, l.z - 2.5, 0.35, 0.7);
    }
    cyl(barrels, CX - 6, 0.55, CZ + 3, 0.55, 1.1);
    cyl(barrels, CX - 6, 0.55, CZ - 3, 0.55, 1.1);
    const defs: [THREE.BufferGeometry[], THREE.Material][] = [
      [cans, mats.std({ color: 0x22c8ff, roughness: 0.45, metalness: 0.4 })],
      [barrels, mats.std({ color: 0x3d5a78, roughness: 0.45, metalness: 0.7 })],
    ];
    for (const [list, mat] of defs) {
      if (!list.length) continue;
      const geo = mergeGeometries(list, false);
      list.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private paintColors() {
    const now = this.game.time;
    for (let i = 0; i < LANES.length; i++) {
      let col = 0x1a6f8f; // fresh wet paint
      if (i < this.idx) col = 0x3cdc5a; // done
      else if (this.active && i === this.idx) {
        col = now - this.laneOpenedAt > DRY_AFTER ? 0x8fa3ad : (this.phase === 'sprint' ? 0xffd23f : 0x22c8ff);
      }
      this.paints.setColorAt(i, this.c.set(col));
    }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.bus.emit('toast', { big: 'PAINT SHOP CLOSED', small: 'Wet Paint Lane runs 10:00-18:00' }); return; }
    if (!this.game.player.vehicle) { this.game.bus.emit('toast', { big: 'NEED A CAR', small: 'Drive the start ring to start the run' }); return; }
    if (this.game.time < this.nextAt) { this.game.bus.emit('toast', { big: 'WET PAINT', small: 'The next crew opens in a moment' }); return; }
    this.active = true;
    this.idx = 0; this.clean = 0; this.sprinted = 0;
    this.phase = 'crawl'; this.gapMaxSpeed = 0; this.sprintDone = false;
    this.startedAt = this.game.time;
    this.endsAt = this.game.time + DURATION;
    this.laneOpenedAt = this.game.time;
    this.onFootT = 0;
    this.targetRing.setVisible(true);
    this.paintColors();
    this.game.bus.emit('mission', { kind: 'start', id: 'wet-paint-lane', text: 'Crawl 4 wet-paint lanes and sprint the dry gaps in 3 minutes' });
    this.game.bus.emit('toast', { big: 'WET PAINT LANE', small: `Crawl under ${CRAWL_MAX} m/s, sprint over ${SPRINT_MIN} m/s - finish pays ${PAY.score} dollars` });
    this.playSound();
  }

  private advance(why: string) {
    this.idx++;
    if (this.idx >= LANES.length) { this.finish(true, why); return; }
    this.laneOpenedAt = this.game.time;
    if (this.phase === 'sprint') {
      // Sprint phase just ended at the next lane: judge the gap that led here.
      this.phase = 'crawl';
    } else {
      this.phase = 'sprint';
      this.gapMaxSpeed = 0;
      this.sprintDone = false;
    }
    this.paintColors();
  }

  private crossLane() {
    const lane = LANES[this.idx];
    const sp = this.speed();
    const dried = this.game.time - this.laneOpenedAt > DRY_AFTER;
    if (sp > SMUDGE_MIN) {
      this.endsAt -= PENALTY;
      this.addHeat(HEAT);
      this.game.bus.emit('toast', { big: `LANE ${this.idx + 1} SMUDGED`, small: `${sp.toFixed(0)} m/s over ${SMUDGE_MIN} - ${PENALTY} s off, +${HEAT} heat` });
      this.playSound();
      this.advance(`Lane ${this.idx + 1} smudged`);
      return;
    }
    let pay: number = PAY.petty;
    const doubled = this.sprintDone;
    if (doubled) { pay *= 2; this.sprinted++; }
    if (dried) pay = Math.floor(pay / 2);
    if (sp > CRAWL_MAX) { // scuffed: 6-8 m/s, half pay, no penalty
      pay = Math.floor(pay / 2);
      this.game.bus.emit('toast', { big: `LANE ${this.idx + 1} SCUFFED`, small: `${sp.toFixed(0)} m/s - half pay${doubled ? ' (sprint double kept)' : ''}${dried ? ' - paint had dried' : ''}` });
    } else {
      this.clean++;
      this.game.bus.emit('toast', { big: `LANE ${this.idx + 1} CLEAN`, small: `+${pay} dollars${doubled ? ' (sprint x2)' : ''}${dried ? ' - paint had dried, half' : ''} - ${lane.name}` });
    }
    this.game.bus.emit('cash', { amount: pay, reason: 'wet paint lane clean' });
    this.playSound();
    this.advance(`Lane ${this.idx + 1} painted`);
  }

  private finish(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    this.nextAt = this.game.time + 20;
    this.targetRing.setVisible(false);
    this.paintColors();
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'wet paint lane complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'wet-paint-lane' });
      this.game.bus.emit('toast', { big: 'PAINT BANKED', small: `All 4 lanes - bonus +${PAY.score} dollars (clean ${this.clean}/4, sprints ${this.sprinted}/3)` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'wet-paint-lane' });
      this.game.bus.emit('toast', { big: 'PAINT RUN FAILED', small: `${why} - lanes ${Math.min(this.idx, LANES.length)}/4` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const focus = this.active && LANES[this.idx] ? LANES[this.idx] : { x: CX, z: CZ };
    const near = (cam.x - focus.x) ** 2 + (cam.z - focus.z) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.active) this.setHud('WET PAINT - follow the blip'); return; }
    this.startRing.set(CX, 0.06, CZ, 4.5 + Math.sin(this.game.time * 2) * 0.3);
    const p = this.game.player.position;
    const veh = this.game.player.vehicle ?? null;
    const inCar = Boolean(veh) && !this.game.dead;

    if (!this.active) {
      this.setHud(this.open() ? (inCar ? '' : `WET PAINT - 10:00-18:00, drive the start ring (crawl under ${CRAWL_MAX} m/s)`) : 'WET PAINT - lanes run 10:00-18:00, drive the start ring');
      if (this.open() && inCar && this.game.time >= this.nextAt && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        (this.game as any).interact?.offer({
          id: 'wet-paint-start', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true,
          label: `Start wet paint run - 4 lanes, finish ${PAY.score} dollars`,
          act: () => this.start(),
        });
      }
      return;
    }

    if (this.game.time >= this.endsAt) { this.finish(false, 'The 3 minutes ran out'); return; }
    if (!veh) {
      this.onFootT += dt;
      if (this.onFootT > 3) { this.finish(false, 'Out of the car'); return; }
    } else this.onFootT = 0;

    const lane = LANES[this.idx];
    if (!lane) { this.finish(true, 'All 4 lanes painted'); return; }
    const sp = veh ? Math.abs(veh.speed) : 0;
    const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
    const dryLeft = Math.max(0, Math.ceil(DRY_AFTER - (this.game.time - this.laneOpenedAt)));
    this.blip.x = lane.x; this.blip.z = lane.z;
    this.game.frameBlips.push(this.blip);
    this.targetRing.set(lane.x, 0.09, lane.z, 6 + Math.sin(this.game.time * 3) * 0.4);
    this.targetRing.setColor(this.phase === 'sprint' ? 0xffd23f : 0x22c8ff);
    this.paintColors();
    const d2 = (p.x - lane.x) ** 2 + (p.z - lane.z) ** 2;
    const d = Math.sqrt(d2);

    if (this.phase === 'sprint') {
      // Sprint the dry gap: record peak speed, judge it in the slowdown zone
      // 15 m before the next lane, then crawl that lane.
      if (sp > this.gapMaxSpeed) this.gapMaxSpeed = sp;
      this.setHud(`WET PAINT - ${left}s - lane ${this.idx + 1}/4 (${lane.name}) - SPRINT over ${SPRINT_MIN} m/s (peak ${this.gapMaxSpeed.toFixed(0)}) for a double, then crawl`);
      if (d < 15) {
        this.sprintDone = this.gapMaxSpeed > SPRINT_MIN;
        this.phase = 'crawl';
        this.laneOpenedAt = this.game.time;
        if (!this.sprintDone) this.game.bus.emit('toast', { big: 'DRY GAP MISSED', small: `Peak ${this.gapMaxSpeed.toFixed(0)} m/s - need over ${SPRINT_MIN} for a double` });
      }
      return;
    }

    this.setHud(`WET PAINT - ${left}s - lane ${this.idx + 1}/4 (${lane.name}) - CRAWL under ${CRAWL_MAX} m/s (now ${sp.toFixed(0)}) - paint dries in ${dryLeft}s - clean ${this.clean}/4`);
    if (d < LANE_R) this.crossLane();
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      open: this.open(), idx: this.idx, clean: this.clean, sprinted: this.sprinted,
      phase: this.phase, gapMaxSpeed: this.gapMaxSpeed,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.paints.dispose();
    this.targetRing.remove();
    this.startRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose();
    });
    delete (this.game as any).wetPaintLane;
  }
}
