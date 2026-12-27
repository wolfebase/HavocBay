// clearing: 24
/**
 * Summit Weather Window - the window is a rival, not a clock.
 * A stone weather hut with a slate roof, barometer board and radio mast on the
 * Mount Havoc foothills (-569, -1159, ground y ~153). The Early Window
 * (PAY.petty): a 120 s sky board, but the board shuts EARLY on its own - 32-48 s
 * in, or at once in bad game.weather - so grab 5 summit kit items before it
 * shuts. A grab after the shut costs 10 s. 5 clean grabs pay PAY.job; late
 * grabs still count, but pay only PAY.petty per clean grab.
 * The summit climb (W/S + A/D on the rock face, 4 rings, 08:00-17:00): the
 * Clear Climb - finish inside a clear window (flag flying and real sky clear)
 * and the summit bonus pays double; entering cloud costs 10 s off the clock.
 * One unique emissive material drives barometer, mast lamp and flag.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';

const CX = -569, CZ = -1159, NEAR = 260, CLIMB_TIME = 120, FACE_Z = -7;
const RINGS: readonly (readonly [number, number])[] = [[-11, 3], [-4, 7], [4, 11], [11, 15]];
const RING_COLORS = [0xffd23f, 0x3cdc5a, 0x35e0ff, 0xff7a3c];
const KIT: readonly (readonly [number, number])[] = [[-11, -6], [-7, 9], [0, 12], [7, 9], [11, -6]];
const KIT_NAMES = ['rope coil', 'sun hood', 'storm lamp', 'summit pack', 'wind sock'];
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  if (rx) g.rotateX(rx); if (ry) g.rotateY(ry); if (rz) g.rotateZ(rz);
  g.translate(x, y, z);
  return g;
}

export class SummitWeatherWindow implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private rings!: InstBatch;
  private kits!: InstBatch;
  private built: THREE.Mesh[] = [];
  private climber = new THREE.Group();
  private flag: THREE.Mesh | null = null;
  private boardPivot = new THREE.Group();
  // The ONE unique emissive material: barometer + mast lamp + flag + hut window.
  private boardMat = mats.unique({ color: 0x111418, emissive: 0x3cdc5a, emissiveIntensity: 1.2, roughness: 0.4 });
  private stone = mats.std({ color: 0x7d7a72, roughness: 1 });
  private slate = mats.std({ color: 0x3d4450, roughness: 0.55, metalness: 0.35 });
  private gold = mats.std({ color: 0xc9a227, roughness: 0.45, metalness: 0.6 });
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private boardState = '';
  private disposed = false;
  private gy = 153.0;
  private mode: 'idle' | 'climb' | 'early' = 'idle';
  private timeLeft = 0;
  private grabbed = [false, false, false, false, false];
  private clean = 0; private late = 0; private shut = false; private closeIn = 0;
  private banked = [false, false, false, false];
  private bankedWindow = [-1, -1, -1, -1];
  private penaltyCool = [0, 0, 0, 0];
  private cx = -11; private cy = 1.6;
  private windowOpen = false;
  private windowT = 10;
  private windowId = 0;
  private badWx = false;
  private tickAcc = 0;
  private wins = 0;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };

  constructor(private game: Game) {
    (game as any).summitWeatherWindow = this;
    this.group.name = 'summit-weather-window';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* keep 153 */ }
    this.group.position.set(CX, this.gy, CZ);
    game.gfx.scene.add(this.group);
    this.build();
    this.rings = inst.batch('hoop', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(1.7, 1.7, 1.7) });
    for (let i = 0; i < 4; i++) {
      _m.compose(_p.set(RINGS[i][0], RINGS[i][1], FACE_Z), _q.identity(), _s.set(1, 1, 1));
      this.rings.setMatrixAt(i, _m);
      this.rings.setColorAt(i, _col.setHex(RING_COLORS[i]));
    }
    this.kits = inst.batch('orb', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(0.45, 0.45, 0.45) });
    this.kits.visible = false;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe08a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'summit', name: 'SUMMIT WINDOW', glyph: 'S', bg: '#8a5a2a',
      rows: () => [
        { t: 'Summit Weather Window', s: this.mode === 'early' ? `${this.clean + this.late}/5 kit - ${this.shut ? 'board shut, late grabs cost 10 s' : 'grab before the board shuts'}` : this.mode === 'climb' ? `${this.bankedCount()}/4 rings - ${this.windowOpen ? 'WINDOW OPEN' : 'wait for flag'}` : this.open() ? `Open 08:00-17:00 - early window ${PAY.petty} dollars` : 'Closed - opens 08:00', c: '#ffd23f' },
        { t: 'Forecast', s: this.forecastText(), act: () => this.forecast() },
        { t: 'Start the early window', s: `5 kit before the board shuts, ${PAY.job} dollars clean`, act: () => this.startEarly(true) },
        { t: 'Climb the summit', s: `${PAY.petty} dollars entry, 4 rings - clear window pays double`, act: () => this.tryClimb(true) },
      ],
    });
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 17; }
  busy(): boolean { return this.mode !== 'idle'; }
  private bankedCount(): number { let n = 0; for (const b of this.banked) if (b) n++; return n; }

  private addBuilt(mesh: THREE.Mesh): THREE.Mesh { this.built.push(mesh); return mesh; }
  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return null;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    return this.addBuilt(mesh);
  }

  private build() {
    // Ground pad + stepped rock face the climber works up.
    const pad = this.merged([
      part(new THREE.CylinderGeometry(26, 27, 0.22, 24), 0, 0.11, 0),
      part(new THREE.BoxGeometry(52, 0.14, 3), 0, 0.07, 12),
      part(new THREE.BoxGeometry(3, 0.14, 22), 10, 0.07, -6),
    ], this.stone);
    if (pad) this.group.add(pad);
    const face: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      face.push(part(new THREE.BoxGeometry(30 - i * 2, 4.2, 2.2), 0, 1.6 + i * 3.8, FACE_Z - 1.1 - i * 0.35));
      face.push(part(new THREE.BoxGeometry(30 - i * 2, 0.5, 3.4), 0, 3.7 + i * 3.8, FACE_Z - 0.6 - i * 0.35));
    }
    const rock = this.merged(face, this.stone); if (rock) this.group.add(rock);
    // Stone weather hut: stone foot, gabled slate roof, gold door and trim,
    // glowing window, and a barometer board on a pivot above the door (-z face).
    const hut = this.merged([
      part(new THREE.BoxGeometry(5.4, 0.4, 4.1), 0, 0.2, 0),
      part(new THREE.BoxGeometry(4.8, 2.5, 3.5), 0, 1.65, 0),
      part(new THREE.BoxGeometry(4.9, 0.14, 0.14), 0, 2.95, -1.78),
      part(new THREE.BoxGeometry(4.9, 0.14, 0.14), 0, 2.95, 1.78),
    ], this.stone);
    if (hut) this.group.add(hut);
    const roof = this.merged([
      part(new THREE.BoxGeometry(5.7, 0.22, 3.6), 0, 3.55, -0.95, 0.5),
      part(new THREE.BoxGeometry(5.7, 0.22, 3.6), 0, 3.55, 0.95, -0.5),
      part(new THREE.BoxGeometry(5.7, 0.18, 0.3), 0, 4.42, 0),
      part(new THREE.BoxGeometry(0.7, 1.0, 0.7), 1.6, 4.2, 0.6),
    ], this.slate);
    if (roof) this.group.add(roof);
    const trim = this.merged([
      part(new THREE.BoxGeometry(1.0, 2.1, 0.14), 0, 1.05, -1.82),
      part(new THREE.BoxGeometry(0.14, 0.14, 0.14), -0.36, 1.05, -1.92),
      part(new THREE.BoxGeometry(0.14, 0.14, 0.14), 0.36, 1.05, -1.92),
    ], this.gold);
    if (trim) this.group.add(trim);
    const hutWin = this.addBuilt(new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.9), this.boardMat));
    hutWin.position.set(-1.55, 1.7, -1.83); hutWin.castShadow = false;
    this.group.add(hutWin);
    // Barometer board on a pivot above the hut, facing the show spot (-z).
    this.boardPivot.position.set(0, 5.4, -3.4);
    this.boardPivot.rotation.y = Math.PI;
    const frame = this.merged([part(new THREE.BoxGeometry(3.8, 1.4, 0.1), 0, 0, -0.08)], this.gold);
    if (frame) this.boardPivot.add(frame);
    const board = this.addBuilt(new THREE.Mesh(new THREE.BoxGeometry(3.4, 1.1, 0.12), this.boardMat));
    board.castShadow = false;
    this.boardPivot.add(board);
    this.group.add(this.boardPivot);
    // Radio mast: slate pole, gold crossarms, lamp on the shared glow material.
    const mast = this.merged([
      part(new THREE.CylinderGeometry(0.09, 0.13, 11, 8), 6, 5.5, -4),
      part(new THREE.BoxGeometry(2.6, 0.12, 0.12), 6, 9.6, -4),
      part(new THREE.BoxGeometry(2.0, 0.12, 0.12), 6, 10.4, -4),
      part(new THREE.BoxGeometry(0.14, 0.14, 2.0), 6, 9.0, -4),
    ], this.slate);
    if (mast) this.group.add(mast);
    const mastTip = this.addBuilt(new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), this.boardMat));
    mastTip.position.set(6, 11.2, -4); mastTip.castShadow = false;
    this.group.add(mastTip);
    // Climber: torso, head, pack - moved as one small group.
    const body = this.merged([
      part(new THREE.CylinderGeometry(0.32, 0.38, 0.95, 8), 0, 0.85, 0),
      part(new THREE.SphereGeometry(0.26, 10, 8), 0, 1.65, 0),
      part(new THREE.BoxGeometry(0.5, 0.7, 0.28), 0, 0.95, -0.42),
    ], this.gold);
    if (body) this.climber.add(body);
    this.climber.visible = false;
    this.group.add(this.climber);
    // Summit flag pole + flag (flag only flies while the climb window is open).
    const pole = this.addBuilt(new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 9, 8), this.stone));
    pole.position.set(0, 4.5, 4); pole.castShadow = false;
    this.group.add(pole);
    // Clear-window flag on its own pole: same glow material as the mast lamp,
    // so flag and lamp pulse together - green in clear sky, amber in cloud.
    this.flag = this.addBuilt(new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.4, 6, 2), this.boardMat));
    this.flag.position.set(1.35, 8.1, 4);
    this.group.add(this.flag);
    // Exactly 6 PropKit props, all from the allowed list.
    props.add(this.group, 'neon', { x: 0, y: 4.0, z: -2.7, rotY: Math.PI, text: 'WEATHER', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: 16, z: -16.5 });
    props.add(this.group, 'floodlight', { x: -14, z: -18, rotY: 0.5 });
    props.add(this.group, 'sign', { x: -17, z: -12, rotY: Math.PI, text: 'FORECAST', color: 0x35e0ff });
    props.add(this.group, 'stall', { x: 10, z: -18, rotY: Math.PI, text: 'SUMMIT\nCLIMB', color: 0xd8322a });
    props.add(this.group, 'desk', { x: -10, z: -16.5, rotY: 0.1, text: 'LOG BOOK' });
  }

  start() { this.startEarly(false); }

  private sound(path: string, vol: number, x: number, z: number, y = 2) {
    (this.game as any).audio?.play(path, { volume: vol, position: _p.set(x, this.gy + y, z) });
  }

  private forecastText(): string {
    const w = (this.game as any).weather, c = w?.cur;
    if (c && typeof c === 'object') {
      if ((typeof c.storm === 'number' && c.storm > 0.15) || (typeof c.rain === 'number' && c.rain > 0.2)) return 'Storm moving in - the board will shut early';
      if (typeof c.fog === 'number' && c.fog > 0.55) return 'Fog closing in on the foothills';
      if (typeof c.overcast === 'number' && c.overcast > 0.7) return 'Overcast - window may shut early';
      return 'Clear and calm up top - good window';
    }
    return w?.name ? `Sky: ${String(w.name).toUpperCase()}` : 'Clear and calm up top';
  }

  private forecast() {
    this.game.hud.toast('FORECAST', this.forecastText());
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.35, CX - 5, CZ - 3);
  }

  private startEarly(chargeIt: boolean) {
    if (this.mode !== 'idle' || this.disposed) return;
    if (chargeIt && !this.open()) { this.game.hud.toast('SUMMIT CLOSED', 'Opens 08:00 - come back in the day'); return; }
    if (chargeIt && !charge(this.game, PAY.petty, 'summit early window')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.mode = 'early'; this.timeLeft = 120; this.tickAcc = 0;
    this.grabbed = [false, false, false, false, false];
    this.clean = 0; this.late = 0; this.shut = false;
    this.closeIn = 32 + Math.random() * 16; // the rival: board shuts at 32-48 s, not at 120 s
    this.badWx = this.weatherBad();
    this.kits.visible = true;
    for (let i = 0; i < 5; i++) {
      _m.compose(_p.set(KIT[i][0], 1.2, KIT[i][1]), _q.identity(), _s.set(1, 1, 1));
      this.kits.setMatrixAt(i, _m);
      this.kits.setColorAt(i, _col.setHex(0x35e0ff));
    }
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-early-window', text: 'Grab 5 kit before the board shuts early' });
    this.game.hud.toast('EARLY WINDOW OPEN', 'Grab 5 kit - the board shuts early on its own');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45, CX, CZ);
  }

  private shutEarly(why: string) {
    if (this.mode !== 'early' || this.shut) return;
    this.shut = true;
    this.game.hud.toast('BOARD SHUT EARLY!', why);
    this.sound('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.5, CX, CZ);
  }

  private grab(i: number) {
    if (this.mode !== 'early' || this.grabbed[i] || this.disposed) return;
    this.grabbed[i] = true;
    if (this.shut) {
      this.late++;
      this.timeLeft = Math.max(0, this.timeLeft - 10); // a late grab costs 10 s
      this.kits.setColorAt(i, _col.setHex(0xff4444));
      this.game.hud.toast(`LATE GRAB ${this.clean + this.late}/5`, `${KIT_NAMES[i]} - late, -10 s`);
      this.sound('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.45, CX + KIT[i][0], CZ + KIT[i][1], 1.5);
    } else {
      this.clean++;
      this.kits.setColorAt(i, _col.setHex(0x3cdc5a));
      this.game.hud.toast(`KIT ${this.clean + this.late}/5`, `${KIT_NAMES[i]} grabbed in time`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, CX + KIT[i][0], CZ + KIT[i][1], 1.5);
    }
    if (this.clean + this.late >= 5) this.finishEarly();
  }

  private finishEarly() {
    if (this.mode !== 'early') return;
    this.mode = 'idle'; this.kits.visible = false; this.setHud('');
    if (this.clean + this.late >= 5) {
      this.wins++;
      if (this.late === 0) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: '5 clean early-window grabs' });
        this.game.hud.toast('CLEAN WINDOW BANKED!', `5 kit in time - +${PAY.job} dollars`);
      } else {
        const pay = PAY.petty * this.clean;
        if (pay > 0) this.game.bus.emit('cash', { amount: pay, reason: 'early window with late grabs' });
        this.game.hud.toast('WINDOW BANKED', `${this.clean} clean, ${this.late} late - +${pay} dollars`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-early-window' });
    } else {
      this.game.hud.toast('SKY WON', `${this.clean + this.late}/5 kit grabbed`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'summit-early-window' });
    }
  }

  private tryClimb(chargeIt: boolean) {
    if (this.mode !== 'idle' || this.disposed) return;
    if (chargeIt && !this.open()) { this.game.hud.toast('SUMMIT CLOSED', 'Opens 08:00 - come back in the day'); return; }
    if (chargeIt && !charge(this.game, PAY.petty, 'summit weather window')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return; }
    this.mode = 'climb'; this.timeLeft = CLIMB_TIME; this.tickAcc = 0;
    this.banked = [false, false, false, false]; this.bankedWindow = [-1, -1, -1, -1];
    this.penaltyCool = [0, 0, 0, 0];
    this.cx = -11; this.cy = 1.6;
    this.windowOpen = false; this.windowT = 8 + Math.random() * 6; this.windowId = 0;
    this.badWx = this.weatherBad();
    this.climber.visible = true;
    this.climber.position.set(this.cx, this.cy, FACE_Z + 1.3);
    for (let i = 0; i < 4; i++) this.rings.setColorAt(i, _col.setHex(RING_COLORS[i]));
    this.game.bus.emit('mission', { kind: 'start', id: 'summit-weather-window', text: 'Wait for the window, then climb the 4 rings' });
    this.game.hud.toast('WAIT FOR THE SKY', 'The flag flies only in a clear window - climb fast');
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4, CX, CZ);
  }

  stop() {
    if (this.mode === 'idle') return;
    if (this.mode === 'early') this.kits.visible = false;
    if (this.mode === 'climb') this.climber.visible = false;
    this.mode = 'idle';
    this.setHud('');
  }

  private weatherBad(): boolean {
    const w = (this.game as any).weather; if (!w || typeof w !== 'object') return false;
    const c = w.cur;
    if (c && typeof c === 'object') return (typeof c.rain === 'number' && c.rain > 0.2) || (typeof c.storm === 'number' && c.storm > 0.15) ||
      (typeof c.fog === 'number' && c.fog > 0.55) || (typeof c.overcast === 'number' && c.overcast > 0.85);
    return w.name === 'rain' || w.name === 'storm' || w.name === 'fog';
  }

  private setWindow(open: boolean, cloudCost = false) {
    if (this.windowOpen === open) return;
    this.windowOpen = open;
    if (open) {
      this.windowId++;
      this.windowT = 38 + Math.random() * 18;
      this.game.hud.toast('WINDOW OPEN!', 'Flag is flying - climb the rings now');
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55, CX, CZ);
    } else {
      this.windowT = 16 + Math.random() * 14;
      if (cloudCost) { this.timeLeft = Math.max(0, this.timeLeft - 10); this.game.hud.toast('CLOUD OVER THE SUMMIT!', 'Cloud cost -10 s - wait for the flag'); }
      else this.game.hud.toast('SKY CLOSING', 'Window shut - rings cost now, wait for the flag');
    }
  }

  /** Real sky clear enough for a Clear Climb double: low cloud, no rain/storm/fog. */
  private clearNow(): boolean {
    const w = (this.game as any).weather, c = w?.cur;
    if (!c || typeof c !== 'object') return w?.name === 'clear' || !w;
    const n = (v: unknown) => typeof v === 'number' ? v : 0;
    return n(c.cloud) < 0.55 && n(c.overcast) < 0.35 && n(c.rain) < 0.05 && n(c.storm) < 0.05 && n(c.fog) < 0.3;
  }

  private bankRing(i: number) {
    this.banked[i] = true; this.bankedWindow[i] = this.windowId;
    this.rings.setColorAt(i, _col.setHex(0x3cdc5a));
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'summit ring banked in the window' });
    this.game.hud.toast(`RING ${i + 1} BANKED!`, `+${PAY.petty} dollars - ${this.bankedCount()}/4`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5, CX + RINGS[i][0], CZ + FACE_Z, RINGS[i][1] + 1);
    if (this.bankedCount() >= 4) this.finishClimb(true);
  }

  private penaltyRing(i: number) {
    this.penaltyCool[i] = 2.5;
    const lost = takeUpTo(this.game, PAY.petty, 'summit ring in closed weather');
    this.rings.setColorAt(i, _col.setHex(0xff4444));
    this.game.hud.toast(`RING ${i + 1} IN BAD SKY!`, lost > 0 ? `-${lost} dollars - wait for the flag` : 'Bad sky - wait for the flag');
    this.sound('/assets/audio/kenney-interface-sounds/error_002.ogg', 0.5, CX + RINGS[i][0], CZ + FACE_Z, RINGS[i][1] + 1);
  }

  private finishClimb(won: boolean) {
    if (this.mode !== 'climb') return;
    this.mode = 'idle'; this.climber.visible = false; this.setHud('');
    if (won) {
      const oneWindow = this.bankedWindow.every((w) => w === this.bankedWindow[0] && w > 0);
      const base = oneWindow ? PAY.score : PAY.job;
      // Clear Climb: finished inside a clear window pays double; cloud pays base.
      const clearFinish = this.windowOpen && this.clearNow();
      const bonus = clearFinish ? base * 2 : base; this.wins++;
      this.game.bus.emit('cash', { amount: bonus, reason: clearFinish ? 'clear climb - double summit bonus' : 'all 4 summit rings' });
      this.game.hud.toast(clearFinish ? 'CLEAR CLIMB - DOUBLE!' : oneWindow ? 'ONE WINDOW, ALL 4!' : 'SUMMIT DONE!', `4 rings - +${bonus} dollars${clearFinish ? ' (clear window, double)' : ''}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'summit-weather-window' });
    } else {
      this.game.hud.toast('SKY WON', `${this.bankedCount()}/4 rings banked`);
      this.game.bus.emit('mission', { kind: 'fail', id: 'summit-weather-window' });
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private setBoard(state: string) {
    if (state === this.boardState) return;
    this.boardState = state;
    if (state === 'shut') this.boardMat.emissive.setHex(0xff4433);
    else if (state === 'warn' || !this.clearNow()) this.boardMat.emissive.setHex(0xffb02e);
    else this.boardMat.emissive.setHex(0x3cdc5a);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (this.mode !== 'idle') this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    // One material, two jobs: board + hut lamp close together as the shut nears.
    if (this.mode === 'early' && this.shut) this.setBoard('shut');
    else if (this.mode === 'early' && this.closeIn < 15) this.setBoard('warn');
    else if (this.mode === 'early') this.setBoard('open');
    else this.setBoard('idle');
    this.boardMat.emissiveIntensity = this.boardState === 'shut' ? 0.9 : 1.2 + Math.sin(this.game.time * 4) * 0.35;
    const shutTilt = this.boardState === 'shut' ? -1.1 : Math.sin(this.game.time * 1.6) * 0.04;
    this.boardPivot.rotation.x += (shutTilt - this.boardPivot.rotation.x) * Math.min(1, d * 5);
    if (this.flag) { // flag always flies; it pulses (with the mast lamp) on the one glow material
      this.flag.rotation.y = Math.sin(this.game.time * 3.2) * 0.22;
    }
    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      if (this.mode !== 'idle') this.badWx = this.weatherBad();
    }
    if (this.mode === 'early') {
      this.timeLeft -= d;
      if (!this.shut) {
        this.closeIn -= d;
        if (this.closeIn <= 0) this.shutEarly('The front arrived early');
        else if (this.badWx) this.shutEarly('Bad sky - rain on the foothills');
      }
      for (let i = 0; i < 5; i++) {
        if (this.grabbed[i]) continue;
        _m.compose(_p.set(KIT[i][0], 1.2 + Math.sin(this.game.time * 2.4 + i) * 0.15, KIT[i][1]), _q.identity(), _s.set(1, 1, 1));
        this.kits.setMatrixAt(i, _m);
      }
      if (this.mode === 'early' && this.timeLeft <= 0) this.finishEarly();
      if (this.mode === 'early') {
        this.setHud(this.shut
          ? `EARLY ${this.clean + this.late}/5 - board shut, late grabs cost 10 s - ${Math.max(0, Math.ceil(this.timeLeft))}s`
          : `EARLY ${this.clean + this.late}/5 - board shuts in ${Math.max(0, Math.ceil(this.closeIn))}s - ${Math.max(0, Math.ceil(this.timeLeft))}s`);
      }
    } else if (this.mode === 'climb') {
      this.timeLeft -= d;
      for (let i = 0; i < 4; i++) if (this.penaltyCool[i] > 0) this.penaltyCool[i] -= d;
      if (this.windowOpen && this.badWx) this.setWindow(false, true);
      this.windowT -= d;
      if (this.windowT <= 0) {
        if (!this.windowOpen && !this.badWx) this.setWindow(true);
        else if (this.windowOpen) this.setWindow(false);
        else this.windowT = 4;
      }
      const inp = this.game.input;
      this.cy = THREE.MathUtils.clamp(this.cy + ((inp.down('KeyW') ? 1 : 0) - (inp.down('KeyS') ? 1 : 0)) * 5.2 * d, 1.2, 16.5);
      this.cx = THREE.MathUtils.clamp(this.cx + inp.axis('KeyA', 'KeyD') * 7.5 * d, -13, 13);
      this.climber.position.set(this.cx, this.cy, FACE_Z + 1.3);
      for (let i = 0; i < 4; i++) {
        if (this.banked[i] || this.penaltyCool[i] > 0) continue;
        if (Math.abs(this.cx - RINGS[i][0]) < 1.9 && Math.abs(this.cy - RINGS[i][1]) < 1.9) {
          if (this.windowOpen) this.bankRing(i); else this.penaltyRing(i);
          if (this.mode !== 'climb') break;
        }
      }
      if (this.mode === 'climb' && this.timeLeft <= 0) this.finishClimb(false);
      if (this.mode === 'climb') {
        const secs = Math.max(0, Math.ceil(this.timeLeft));
        const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
        this.setHud(this.windowOpen
          ? `SUMMIT ${this.bankedCount()}/4 - ${this.clearNow() ? 'clear window: finish for double!' : 'window open, climb!'} ${clock}`
          : `SUMMIT ${this.bankedCount()}/4 - waiting for flag ${clock}`);
      }
    } else this.setHud('');
    if (!this.game.dead && !this.game.player.vehicle && (this.game as any).interact) {
      const p = this.game.player.position, offer = (this.game as any).interact.offer.bind((this.game as any).interact);
      if (this.mode === 'idle' && this.open()) {
        if ((p.x - CX) ** 2 + (p.z - (CZ - 3)) ** 2 < 36) offer({ id: 'summit-early-window', x: CX, y: this.gy + 1, z: CZ - 3, r: 6, priority: 4, label: `Early window - ${PAY.petty} dollars, 5 kit pays ${PAY.job} dollars`, act: () => this.startEarly(true) });
        if ((p.x - (CX - 17)) ** 2 + (p.z - (CZ - 12)) ** 2 < 16) offer({ id: 'summit-forecast', x: CX - 17, y: this.gy + 1, z: CZ - 12, r: 4, priority: 3, label: 'Check the forecast', act: () => this.forecast() });
        if ((p.x - (CX + 10)) ** 2 + (p.z - (CZ - 18)) ** 2 < 42) offer({ id: 'summit-climb-start', x: CX + 10, y: this.gy + 1, z: CZ - 18, r: 6.5, priority: 3, label: `Climb the summit - ${PAY.petty} dollars entry`, act: () => this.tryClimb(true) });
      } else if (this.mode === 'early') {
        for (let i = 0; i < 5; i++) if (!this.grabbed[i]) offer({ id: `summit-kit-${i}`, x: CX + KIT[i][0], y: this.gy + 1, z: CZ + KIT[i][1], r: 3.5, priority: 5, label: `Grab ${KIT_NAMES[i]}${this.shut ? ' - late, -10 s' : ''}`, act: () => this.grab(i) });
      }
    }
    this.game.frameBlips.push(this.blip);
  }

  debug() {
    return { active: this.mode !== 'idle', visible: this.group.visible, mode: this.mode, grabbed: this.clean + this.late, clean: this.clean, late: this.late, shut: this.shut, windowOpen: this.windowOpen, badWeather: this.badWx, banked: this.bankedCount(), wins: this.wins, timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.mode = 'idle';
    this.rings?.dispose();
    this.kits?.dispose();
    this.hud?.remove();
    this.boardMat.dispose();
    for (const m of this.built) m.geometry.dispose();
    this.built.length = 0;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).summitWeatherWindow;
  }
}
