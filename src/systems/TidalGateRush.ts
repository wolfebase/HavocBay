/**
 * S2140 - Tidal Gate Rush: catch the gate on the turn.
 * The fun is a gate that opens on a tide phase - the gate swings only while
 * the water is turning, so you wait for the turn and slip through, and
 * forcing a gate on a slack tide grinds the hull and costs time. Pass 4
 * gates in 5 minutes for PAY.gig; a slack grind or a missed turn costs 10 s.
 * Dressed on the south beach shore at (860, 580): stall, lamp and a TIDE
 * neon on dry sand, gates out on the water to the south (+z). Gates are
 * tap offers (vehicleOk: true) and the tide runs hands-free.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 860, CZ = 580;
const NEAR = 300;
const GOAL = 4;
const SESSION_S = 300;
const PENALTY = 10;
const CYCLE = 36; // tide phase seconds: TURN_LEN turning, rest slack
const TURN_LEN = 18;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _col = new THREE.Color();
const _pos = new THREE.Vector3();

interface Gate { x: number; z: number; y: number; }

export class TidalGateRush implements System {
  static anchor = { x: CX, z: CZ, r: 150 };

  private group = new THREE.Group();
  private ring!: InstHandle;
  private gates!: InstBatch;
  private gateRings!: InstBatch;
  private boat: THREE.Group | null = null;
  private boatY = -0.6;
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#35e0ff', size: 10 };
  private disposed = false;
  private gy = 0.1;

  private active = false;
  private gatesPassed = 0;
  private timeLeft = SESSION_S;
  private prevTurning = false;
  private passedThisWindow = false;
  private grindCd = 0;
  private weatherAcc = 0;
  private weatherName = 'local';
  private weatherWind = 4;
  private lastGateColor = -1;
  private gatesFound: Gate[] = [];

  constructor(private game: Game) {
    (game as any).tidalGateRush = this;
    this.group.name = 'tidal-gate-rush';
    this.game.gfx.scene.add(this.group);
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.findGates();
    this.buildDressing();
    this.buildBoat();
    this.ring = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ - 10, scale: 3, color: 0x35e0ff, owner: this.group });
    this.gates = inst.batch('box', GOAL * 3, { owner: this.group });
    this.gateRings = inst.batch('ring', GOAL, { owner: this.group });
    for (let i = 0; i < GOAL; i++) {
      _m.compose(_p.set(this.gatesFound[i].x, this.gatesFound[i].y + 0.15, this.gatesFound[i].z), _q.identity(), _s.set(6, 6, 6));
      this.gateRings.setMatrixAt(i, _m);
    }
    this.prevTurning = this.turningNow();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (typeof y === 'number' && Number.isFinite(y)) return y; } catch { /* fallback */ }
    return -0.6;
  }

  private isWater(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z) === true; } catch { return false; }
  }

  /** First water south of the shore, then gates 26 m apart, all checked. */
  private findGates() {
    let first = 0;
    for (let z = CZ + 4; z < CZ + 160; z += 4) if (this.isWater(CX, z)) { first = z; break; }
    if (!first) first = CZ + 40; // fallback: 40 m south of the stall
    const offsets = [-14, 14, 0, -14];
    for (let i = 0; i < GOAL; i++) {
      let z = first + i * 26;
      if (this.isWater(CX + offsets[i], z + 6)) z += 6;
      else if (!this.isWater(CX + offsets[i], z)) {
        for (let d = 4; d <= 20; d += 4) if (this.isWater(CX + offsets[i], z + d)) { z += d; break; }
      }
      const x = CX + offsets[i];
      this.gatesFound.push({ x, z, y: this.waterY(x, z) });
    }
  }

  private buildDressing() {
    const accent = 0x35e0ff;
    props.add(this.group, 'stall', { x: CX, y: this.ground(CX, CZ - 10), z: CZ - 10, text: 'TIDE GATES', color: accent });
    props.add(this.group, 'lamp', { x: CX - 12, y: this.ground(CX - 12, CZ - 2), z: CZ - 2 });
    props.add(this.group, 'neon', { x: CX + 12, y: this.gy + 4.2, z: CZ, text: 'TIDE', color: accent });
    props.add(this.group, 'crates', { x: CX + 16, y: this.ground(CX + 16, CZ - 12), z: CZ - 12, rotY: 0.4, color: accent });
    props.add(this.group, 'barrels', { x: CX - 16, y: this.ground(CX - 16, CZ - 8), z: CZ - 8, color: accent });
    props.add(this.group, 'cones', { x: CX - 4, y: this.gy, z: CZ - 16, rotY: Math.PI / 2 });
  }

  /** One local moored boat from mats (merged hull, cabin, mast): the visible runabout. */
  private buildBoat() {
    const parts: THREE.BufferGeometry[] = [];
    const hull = new THREE.BoxGeometry(2.2, 1, 5.2).toNonIndexed(); hull.translate(0, 0.7, 0); parts.push(hull);
    const bow = new THREE.BoxGeometry(1.4, 0.9, 1.2).toNonIndexed(); bow.translate(0, 0.65, 3.1); parts.push(bow);
    const cabin = new THREE.BoxGeometry(1.5, 1, 1.6).toNonIndexed(); cabin.translate(0, 1.7, -0.6); parts.push(cabin);
    const mast = new THREE.CylinderGeometry(0.07, 0.07, 4.2, 6).toNonIndexed(); mast.translate(0, 3.2, 0.6); parts.push(mast);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const boat = new THREE.Group();
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0x1f8f8f, roughness: 0.55, metalness: 0.25 }));
    mesh.castShadow = false;
    const trim = new THREE.Mesh(new THREE.BoxGeometry(2.3, 0.18, 5.3), mats.basic({ color: 0xffd23f }));
    trim.position.y = 1.25; trim.castShadow = false; this.myGeos.push(trim.geometry);
    boat.add(mesh, trim);
    const bx = CX - 8, bz = this.gatesFound.length ? this.gatesFound[0].z - 8 : CZ + 40;
    this.boatY = this.waterY(bx, bz);
    boat.position.set(bx, this.boatY + 0.2, bz);
    boat.rotation.y = Math.PI; // bow to the south, toward the gates
    boat.userData.hero = true;
    this.group.add(boat);
    this.boat = boat;
  }

  private isOpen(): boolean {
    try { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 19; } catch { return true; }
  }

  private turningNow(): boolean { return (this.game.time % CYCLE) < TURN_LEN; }

  start() {
    if (this.active || this.disposed || !this.game.player || !this.game.hud) return;
    this.active = true;
    this.gatesPassed = 0;
    this.timeLeft = SESSION_S;
    this.prevTurning = this.turningNow();
    this.passedThisWindow = this.prevTurning;
    this.grindCd = 0;
    this.weatherAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'tidal-gate-rush', text: 'Pass 4 gates on the turn' });
    this.game.hud.toast('TIDE GATES', 'Slip through on the TURN - wait out the slack');
    this.playSound();
  }

  stop() { if (this.active) this.end(false, 'Rush called off'); }

  private end(won: boolean, why: string) {
    this.active = false;
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'tidal gate rush' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tidal-gate-rush' });
      this.game.hud.toast('ALL GATES', `+${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tidal-gate-rush' });
      this.game.hud.toast('RUSH OVER', why);
    }
    this.playSound();
  }

  private playSound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _pos.set(CX, this.gy + 1, CZ) }); } catch { /* no audio */ }
  }

  /** Tap the current gate: pass on the turn, grind on the slack. */
  private tryGate() {
    if (!this.active || this.grindCd > 0) return;
    if (this.turningNow()) {
      this.gatesPassed++;
      this.passedThisWindow = true;
      this.playSound();
      if (this.gatesPassed >= GOAL) { this.end(true, ''); return; }
      this.game.hud.toast('GATE CLEAR', `${this.gatesPassed} of ${GOAL} gates`);
    } else {
      this.timeLeft -= PENALTY;
      this.grindCd = 2;
      this.game.hud.toast('SLACK GRIND', `-10 seconds - wait for the turn`);
      this.playSound();
      if (this.timeLeft <= 0) this.end(false, 'Out of time');
    }
  }

  /** 1 Hz tide / weather check, only while a rush is live. */
  private checkWeather() {
    this.weatherAcc = 0;
    try {
      const w = (this.game as any).weather;
      if (w) {
        this.weatherName = typeof w.name === 'string' ? w.name : 'weather';
        const wind = w.wind as THREE.Vector3 | undefined;
        this.weatherWind = wind ? Math.hypot(wind.x, wind.z) : (typeof w.cur?.wind === 'number' ? w.cur.wind * 10 : 4);
      } else {
        this.weatherName = 'local';
        this.weatherWind = 4 + 2 * Math.sin(this.game.time * 0.1); // local fallback tide
      }
    } catch { this.weatherName = 'local'; this.weatherWind = 4; }
  }

  private updateGates() {
    const turning = this.turningNow();
    const open = turning ? Math.min(1, (this.game.time % CYCLE) / 3) : 0;
    const col = turning ? 0x3cdc5a : 0xff5533;
    if ((turning ? 1 : 0) !== this.lastGateColor) {
      this.lastGateColor = turning ? 1 : 0;
      for (let i = 0; i < GOAL; i++) {
        _col.setHex(i < this.gatesPassed ? 0x3cdc5a : col);
        this.gates.setColorAt(i * 3, _col);
        this.gates.setColorAt(i * 3 + 1, _col);
        this.gates.setColorAt(i * 3 + 2, _col);
        this.gateRings.setColorAt(i, _col);
      }
    }
    for (let i = 0; i < GOAL; i++) {
      const g = this.gatesFound[i];
      const swing = i === this.gatesPassed ? open * 2.4 : open * 0.6; // current gate swings wide
      _m.compose(_p.set(g.x - 4.5, g.y + 2.25, g.z), _q.identity(), _s.set(0.5, 4.5, 0.5));
      this.gates.setMatrixAt(i * 3, _m);
      _m.compose(_p.set(g.x + 4.5, g.y + 2.25, g.z), _q.identity(), _s.set(0.5, 4.5, 0.5));
      this.gates.setMatrixAt(i * 3 + 1, _m);
      _m.compose(_p.set(g.x - swing * 0.5, g.y + 4.2, g.z), _q.identity(), _s.set(9.5 - swing, 0.4, 0.4));
      this.gates.setMatrixAt(i * 3 + 2, _m);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (!this.game.player || !this.game.hud) return;
    const p = this.game.player.position;
    const turning = this.turningNow();
    if (this.boat) {
      const bob = Math.sin(this.game.time * 1.2) * 0.12 + (this.weatherWind > 8 ? Math.sin(this.game.time * 2.3) * 0.1 : 0);
      this.boat.position.y = this.boatY + 0.2 + bob;
      this.boat.rotation.z = Math.sin(this.game.time * 0.9) * 0.03;
    }
    this.updateGates();
    this.game.frameBlips.push(this.blip);

    if (!this.active) {
      if (this.isOpen() && !this.game.dead && (p.x - CX) ** 2 + (p.z - (CZ - 10)) ** 2 < 144) {
        (this.game as any).interact?.offer({
          id: 'tidal-gate-rush', x: CX, y: this.gy + 1, z: CZ - 10, r: 9, priority: 3, vehicleOk: true,
          label: `Tide Gate Rush - 4 gates, ${PAY.gig} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud('');
      return;
    }

    this.weatherAcc += d;
    if (this.weatherAcc >= 1) this.checkWeather();
    this.grindCd = Math.max(0, this.grindCd - d);
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }

    // A turn that ends with the player at the gate and no pass = a miss.
    if (this.prevTurning && !turning && !this.passedThisWindow && this.gatesPassed < GOAL) {
      const g = this.gatesFound[this.gatesPassed];
      if ((p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 1600) {
        this.timeLeft -= PENALTY;
        this.game.hud.toast('GATE MISSED', `-10 seconds - the turn ran out`);
        this.playSound();
        if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
      }
    }
    if (!turning && !this.prevTurning) this.passedThisWindow = false;
    this.prevTurning = turning;

    const g = this.gatesFound[this.gatesPassed];
    if (g && !this.game.dead && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 144) {
      (this.game as any).interact?.offer({
        id: 'tidal-gate-rush-live', x: g.x, y: g.y + 1, z: g.z, r: 9, priority: 3, vehicleOk: true,
        label: turning ? `Slip through gate ${this.gatesPassed + 1} - TURNING` : `Gate ${this.gatesPassed + 1} - slack, wait`,
        act: () => this.tryGate(),
      });
    }
    const choppy = this.weatherWind > 8 ? ' - choppy' : '';
    this.setHud(`GATE ${Math.min(GOAL, this.gatesPassed + 1)}/${GOAL} - ${turning ? 'TURNING - GO' : 'SLACK - WAIT'}  ${Math.max(0, Math.ceil(this.timeLeft))}s${choppy}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, gates: this.gatesPassed,
      timeLeft: Math.round(this.timeLeft), turning: this.turningNow(), open: this.isOpen(),
      hasPlayer: !!this.game.player, hasHud: !!this.game.hud,
      hasWeather: !!(this.game as any).weather, weather: this.weatherName,
      weatherWind: Math.round(this.weatherWind * 10) / 10, gatesFound: this.gatesFound.length,
      boat: !!this.boat,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    try { this.ring.remove(); } catch { /* gone */ }
    try { this.gates.dispose(); } catch { /* gone */ }
    try { this.gateRings.dispose(); } catch { /* gone */ }
    this.hud?.remove();
    delete (this.game as any).tidalGateRush;
  }
}
