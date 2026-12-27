import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 262, CZ = -71; // sidewalk strip: 16 m east of the x=246 road, 11 m south of the z=-82 road
const STALL_X = 262, STALL_Z = -71;
const SEG_N = 8, SEG_W = 9;
const NEED_RUN = 5, HOLD_GOAL = 60, WAR_TIME = 150, RIVAL_HOLD = 30;
const OPEN_H = 16, CLOSE_H = 22;
const PLAYER_COL = 0x19d8ff, RIVAL_COL = 0xff2d78, EMPTY_COL = 0x5a6068;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Rival { model: CharacterModel; x: number; z: number; dir: 1 | -1; target: number; fleeT: number; }

export class TurfPaintWar implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private segs!: InstBatch;
  private owners: number[] = [];
  private rivals: Rival[] = [];
  private disposed = false;
  private active = false;
  private holdT = 0;
  private rivalHold = 0;
  private warT = 0;
  private acc = 0;
  private wins = 0;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#19d8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).turfPaintWar = this;
    this.group.name = 'turf-paint-war';
    this.game.gfx.scene.add(this.group);
    for (let i = 0; i < SEG_N; i++) this.owners.push(i < 2 ? 2 : 0);
    this.build();
    this.paintAll();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'turfpaint', name: 'PAINT WAR', glyph: 'P', bg: '#0e6f8a',
      rows: () => [
        { t: 'Turf Paint War', s: this.active ? `Hold ${Math.ceil(this.holdT)}/${HOLD_GOAL}s - ${this.longest(1)} segs` : `${OPEN_H}:00-${CLOSE_H}:00 - paint 5, hold ${HOLD_GOAL}s`, c: '#19d8ff' },
        { t: 'Start a paint war', s: this.active ? 'War live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
      ],
    });
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: Math.PI, text: 'PAINT', color: PLAYER_COL });
    props.add(this.group, 'crates', { x: STALL_X - 4.2, z: STALL_Z + 0.6, rotY: 0.3 });
    props.add(this.group, 'crates', { x: STALL_X + 4.2, z: STALL_Z - 0.4, rotY: -0.25 });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: STALL_Z - 1.2, rotY: Math.PI, text: 'PAINT', color: PLAYER_COL });
    props.add(this.group, 'lamp', { x: STALL_X - 7, z: STALL_Z - 1.5 });
    props.add(this.group, 'cones', { x: STALL_X + 6.5, z: STALL_Z + 1.5, rotY: -0.4 });
    props.add(this.group, 'barrels', { x: STALL_X + 3.4, z: STALL_Z + 2.2, color: RIVAL_COL });
    props.add(this.group, 'barrels', { x: STALL_X - 3.4, z: STALL_Z + 2.2, color: RIVAL_COL });
    this.segs = inst.batch('disc', SEG_N, { owner: this.group, base: new THREE.Matrix4().makeScale(4.5, 1, 8) });
  }

  private segX(i: number) { return CX - (SEG_N - 1) * SEG_W / 2 + i * SEG_W; }
  private paintAll() {
    for (let i = 0; i < SEG_N; i++) {
      _m.makeTranslation(this.segX(i), 0.06, CZ);
      this.segs.setMatrixAt(i, _m);
      _c.setHex(this.owners[i] === 1 ? PLAYER_COL : this.owners[i] === 2 ? RIVAL_COL : EMPTY_COL);
      this.segs.setColorAt(i, _c);
    }
  }
  private repaint(i: number) {
    _c.setHex(this.owners[i] === 1 ? PLAYER_COL : this.owners[i] === 2 ? RIVAL_COL : EMPTY_COL);
    this.segs.setColorAt(i, _c);
  }
  private longest(who: number) {
    let best = 0, run = 0;
    for (let i = 0; i < SEG_N; i++) { run = this.owners[i] === who ? run + 1 : 0; if (run > best) best = run; }
    return best;
  }
  private inHours() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private addHeat(h: number) { try { (this.game as any).wanted?.addHeat?.(h); } catch { /* wanted optional */ } }
  private spraySound(x: number, z: number) {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: new THREE.Vector3(x, 1, z) }); } catch { /* no audio */ }
  }

  start() {
    if (this.active || this.disposed) return;
    if (!this.inHours()) { this.game.hud.toast('PAINT WAR CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.active = true; this.holdT = 0; this.rivalHold = 0; this.warT = WAR_TIME; this.acc = 0;
    for (let i = 0; i < SEG_N; i++) this.owners[i] = i < 2 ? 2 : 0;
    this.paintAll();
    this.spawnRivals();
    this.game.bus.emit('mission', { kind: 'start', id: 'turf-paint-war', text: 'Paint 5 segments, hold the line' });
    this.game.hud.toast('PAINT WAR!', `Spray 5 in a row, hold ${HOLD_GOAL}s - pays ${PAY.gig} dollars`);
  }

  private spawnRivals() {
    this.clearRivals();
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('gang', i % 2 === 1, () => 0.15 + i * 0.13));
      const x = CX - 36 + i * 13, z = CZ + (i % 2 ? 2.2 : -2.2);
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.rivals.push({ model: m, x, z, dir: i % 2 ? 1 : -1, target: -1, fleeT: 0 });
    }
  }
  private clearRivals() {
    for (const r of this.rivals) this.group.remove(r.model.object);
    this.rivals.length = 0;
  }

  private spray(i: number) {
    if (!this.active || this.owners[i] === 1) return;
    this.owners[i] = 1;
    this.repaint(i);
    this.spraySound(this.segX(i), CZ);
    this.game.hud.toast(`SEGMENT ${i + 1} PAINTED`, `${this.longest(1)} in a row - need ${NEED_RUN}`);
  }

  private catchRival(r: Rival) {
    if (r.fleeT > 0) return;
    r.fleeT = 15;
    this.holdT = Math.min(HOLD_GOAL, this.holdT + 10);
    this.addHeat(15);
    this.spraySound(r.x, r.z);
    this.game.hud.toast('RIVAL CAUGHT!', `+10s hold, +15 heat - they flee`);
  }

  stop(win = false) {
    if (!this.active) return;
    this.active = false;
    this.clearRivals();
    if (win) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'turf paint war corner' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'turf-paint-war', text: `Corner banked - +${PAY.gig} dollars` });
      this.game.hud.toast('CORNER BANKED!', `+${PAY.gig} dollars - the street is yours`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'turf-paint-war', text: 'Paint war lost' });
      this.game.hud.toast('WAR LOST', `You held ${Math.ceil(this.holdT)}s of ${HOLD_GOAL}s - wins ${this.wins}`);
    }
    this.setHud('');
  }
  busy() { return this.active; }
  cancel() { this.stop(false); }
  abort() { this.stop(false); }

  private tickRivals() {
    const p = this.game.player.position;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 140 * 140;
    if (!near) return;
    // 1 Hz: assign a rival to a player segment (prefer the longest run), repaint if close.
    let target = -1;
    const owned: number[] = [];
    for (let i = 0; i < SEG_N; i++) if (this.owners[i] === 1) owned.push(i);
    if (owned.length) target = owned[Math.floor(Math.random() * owned.length)];
    else if (Math.random() < 0.6) target = Math.floor(Math.random() * SEG_N);
    if (target < 0) return;
    for (const r of this.rivals) {
      if (r.fleeT > 0) continue;
      if (Math.abs(r.x - this.segX(target)) < 4.5) {
        r.target = -1;
        if (this.owners[target] === 1) {
          this.owners[target] = 2;
          this.repaint(target);
          this.holdT = Math.max(0, this.holdT - 10);
          this.game.hud.toast('SEGMENT REPAINTED!', `Rivals took segment ${target + 1} - hold -10s`);
        } else if (this.owners[target] === 0) {
          this.owners[target] = 2; this.repaint(target);
        }
        break;
      }
    }
    const free = this.rivals.find((r) => r.fleeT <= 0 && r.target < 0);
    if (free) free.target = target;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 300 * 300;
    this.group.visible = near;
    if (!near) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const atStall = onFoot && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 20.25;
    if (!this.active && atStall) {
      (this.game as any).interact?.offer({
        id: 'turf-paint-start', x: STALL_X, y: 1, z: STALL_Z, r: 4.5, priority: 3,
        label: this.inHours() ? `Start paint war - paint 5, hold ${HOLD_GOAL}s, ${PAY.gig} dollars` : `Paint war closed - opens ${OPEN_H}:00`,
        act: () => this.start(),
      });
    }
    if (this.active && atStall) {
      (this.game as any).interact?.offer({
        id: 'turf-paint-quit', x: STALL_X, y: 1, z: STALL_Z, r: 4.5, priority: 3,
        label: `Abandon paint war - ${Math.ceil(this.holdT)}s held`,
        act: () => this.stop(false),
      });
    }
    if (!this.active) {
      this.game.frameBlips.push(this.blip);
      const crowd = (this.game as any).pedestrians?.peds?.length ?? 0;
      this.setHud(atStall ? `PAINT WAR - paint 5, hold ${HOLD_GOAL}s - ${PAY.gig} dollars (street crowd ${crowd})` : '');
      return;
    }
    // War live: horn countdown, hold tracking, rival win.
    this.warT -= d;
    const mine = this.longest(1), theirs = this.longest(2);
    if (mine >= NEED_RUN) this.holdT += d;
    if (theirs >= NEED_RUN) this.rivalHold += d; else this.rivalHold = Math.max(0, this.rivalHold - d);
    if (this.holdT >= HOLD_GOAL) { this.stop(true); return; }
    if (this.rivalHold >= RIVAL_HOLD) { this.game.hud.toast('RIVALS HOLD THE LINE', `${RIVAL_HOLD}s of rival paint`); this.stop(false); return; }
    if (this.warT <= 0) {
      if (mine >= NEED_RUN && mine >= theirs) this.stop(true); else this.stop(false);
      return;
    }
    if (!this.inHours()) { this.stop(false); return; }
    // Spray offers, on foot, near an unpainted/rival segment on the sidewalk strip.
    if (onFoot) {
      for (let i = 0; i < SEG_N; i++) {
        if (this.owners[i] === 1) continue;
        const dx = p.x - this.segX(i), dz = p.z - CZ;
        if (dx * dx < 25 && Math.abs(dz) < 6) {
          (this.game as any).interact?.offer({
            id: `turf-paint-seg-${i}`, x: this.segX(i), y: 1, z: CZ, r: 5, priority: 4,
            label: `Spray segment ${i + 1} in cyan`,
            act: () => this.spray(i),
          });
          break;
        }
      }
      for (const r of this.rivals) {
        if (r.fleeT <= 0 && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 9) {
          (this.game as any).interact?.offer({
            id: 'turf-catch-rival', x: r.x, y: 1, z: r.z, r: 3.2, priority: 5,
            label: 'Catch the rival painter',
            act: () => this.catchRival(r),
          });
          break;
        }
      }
    }
    // Rival crew peds.
    for (const r of this.rivals) {
      if (r.fleeT > 0) { r.fleeT -= d; r.x += r.dir * 4 * d; }
      else if (r.target >= 0) {
        const tx = this.segX(r.target);
        const step = Math.sign(tx - r.x) * Math.min(Math.abs(tx - r.x), 2.4 * d);
        r.x += step; r.dir = step >= 0 ? 1 : -1;
        if (Math.abs(tx - r.x) < 0.5) r.target = -1;
      } else {
        r.x += r.dir * 1.6 * d;
        if (r.x < CX - 42) r.dir = 1; else if (r.x > CX + 42) r.dir = -1;
      }
      r.model.object.position.set(r.x, 0, r.z);
      r.model.object.rotation.y = r.dir > 0 ? Math.PI / 2 : -Math.PI / 2;
      if ((cam.x - r.x) ** 2 + (cam.z - r.z) ** 2 < 14400) { r.model.locomote(r.fleeT > 0 ? 4 : 2.4); r.model.update(d); }
    }
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.tickRivals(); }
    this.game.frameBlips.push(this.blip);
    this.setHud(`PAINT ${mine}/${NEED_RUN} in a row - HOLD ${Math.ceil(this.holdT)}/${HOLD_GOAL}s - horn ${Math.ceil(this.warT)}s - rivals ${theirs}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, owned: this.longest(1),
      rival: this.longest(2), hold: Math.ceil(this.holdT), warLeft: Math.ceil(Math.max(0, this.warT)),
      rivals: this.rivals.length, wins: this.wins, hours: `${OPEN_H}:00-${CLOSE_H}:00`,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRivals();
    this.segs.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).turfPaintWar;
  }
}
