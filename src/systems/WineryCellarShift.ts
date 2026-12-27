/**
 * S739 - Winery Cellar Shift: crush, press, bottle.
 * At the bonded warehouse in the dock yard (-451, -20) an interact.offer
 * starts a 3-minute cellar round: 5 presses in order, hold to work 1 s to
 * crush each (PAY.petty each, a vintage grape pays double). A leaking barrel
 * (40% per press, guaranteed once) must be plugged (hold 1 s) or the press
 * is lost when its patience runs out. Finishing all 5 pays PAY.job.
 * Extends game.feature('Winery'): its debug() (open / harvesting / crushing)
 * gates the round when the winery is streamed in; when it is absent the
 * fallback cellar runs on its own. One blip, one inst ring batch, idle
 * when no round is live.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = -451, CZ = -20;
const NEAR = 300;
const ROUND_SECONDS = 180;
const PRESS_COUNT = 5;
const HOLD_TIME = 1;
const LEAK_PATIENCE = 30;
const LEAK_CHANCE = 0.4;
const VINTAGE_CHANCE = 0.2;
const MISSION_ID = 'winery-cellar-shift';

const pressX = (i: number) => CX - 8 + i * 4;
const pressZ = (i: number) => CZ + 5;

interface Press {
  x: number; z: number;
  leak: boolean; plugged: boolean; vintage: boolean;
  done: boolean; lost: boolean; leakLeft: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}
function roofPart(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx: number) {
  g.rotateX(rx); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class WineryCellarShift implements System {
  static anchor = { x: CX, z: CZ, r: 55 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group(); // presses, barrels, bench: visible only during a round
  private rings!: InstBatch;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private presses: Press[] = [];
  private index = 0;
  private crushed = 0;
  private lostCount = 0;
  private pluggedCount = 0;
  private timeLeft = 0;
  private rounds = 0;
  private gy = 0;
  private _m = new THREE.Matrix4();
  private _col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).wineryCellarShift = this;
    this.group.name = 'winery-cellar-shift';
    this.runGroup.name = 'winery-cellar-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.gy = this.ground(CX, CZ);
    this.buildCellar();
    this.rings = inst.batch('ring', PRESS_COUNT, { owner: this.group, base: new THREE.Matrix4().makeScale(2.2, 2.2, 2.2) });
    this.rings.visible = false;
    game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, 'You went down in the cellar'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'winery-cellar', name: 'WINERY', glyph: 'W', bg: '#7a1a3a',
        rows: () => [
          { t: 'Winery Cellar Shift', s: this.active ? `Press ${this.index + 1}/${PRESS_COUNT} - ${Math.ceil(this.timeLeft)}s left` : `5 presses, finish pays ${PAY.job} dollars`, c: '#ffd23f' },
          { t: 'Start a cellar round', s: this.active ? 'Round live' : `Crush, plug leaks, finish for ${PAY.job} dollars`, act: () => this.startRound() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }

  /** Winery feature (R17): undefined when streamed out / not on this tier. */
  private winery(): { open?: boolean; harvesting?: boolean; crushing?: boolean } | undefined {
    try { const w = this.game.feature<{ debug?: () => unknown }>('Winery'); const d = w?.debug?.() as { open?: boolean; harvesting?: boolean; crushing?: boolean } | undefined; return d; } catch { return undefined; }
  }

  private buildCellar() {
    const gy = this.gy;
    const front: THREE.BufferGeometry[] = [];
    const run: THREE.BufferGeometry[] = [];
    // At rest: only the bonded-warehouse front - brick walls, pitched dark
    // roof, stone floor, front door with a small sign plate above it.
    part(front, new THREE.BoxGeometry(20, 3.4, 0.3), 0x8a4632, CX, gy + 1.7, CZ - 3.8);
    part(front, new THREE.BoxGeometry(0.3, 3.4, 10), 0x8a4632, CX - 9.85, gy + 1.7, CZ + 1.2);
    part(front, new THREE.BoxGeometry(0.3, 3.4, 10), 0x8a4632, CX + 9.85, gy + 1.7, CZ + 1.2);
    part(front, new THREE.BoxGeometry(8.9, 3.4, 0.3), 0x8a4632, CX - 5.55, gy + 1.7, CZ + 6.2);
    part(front, new THREE.BoxGeometry(8.9, 3.4, 0.3), 0x8a4632, CX + 5.55, gy + 1.7, CZ + 6.2);
    part(front, new THREE.BoxGeometry(2.4, 0.7, 0.3), 0x8a4632, CX, gy + 3.05, CZ + 6.2);
    part(front, new THREE.BoxGeometry(1.8, 2.5, 0.15), 0x3a2e22, CX, gy + 1.25, CZ + 6.05);
    part(front, new THREE.BoxGeometry(3.2, 0.55, 0.12), 0x2a2f36, CX, gy + 2.85, CZ + 6.35);
    part(front, new THREE.BoxGeometry(20, 0.15, 10.4), 0x7d7a70, CX, gy + 0.07, CZ + 1.2);
    roofPart(front, new THREE.BoxGeometry(20.6, 0.18, 6.0), 0x2e3236, CX, gy + 4.2, CZ - 1.6, 0.25);
    roofPart(front, new THREE.BoxGeometry(20.6, 0.18, 6.0), 0x2e3236, CX, gy + 4.2, CZ + 4.0, -0.25);
    // Run only: bottling bench and the five presses with their barrels.
    part(run, new THREE.BoxGeometry(10, 0.9, 0.9), 0x6a4a28, CX, gy + 0.45, CZ - 0.5);
    for (let i = 0; i < 6; i++) part(run, new THREE.CylinderGeometry(0.09, 0.09, 0.35, 6), 0x3a5a8a, CX - 5 + i * 2, gy + 1.07, CZ - 0.5);
    for (let i = 0; i < PRESS_COUNT; i++) {
      const x = pressX(i), z = pressZ(i);
      part(run, new THREE.BoxGeometry(0.25, 2.6, 0.25), 0x6a4a28, x - 1.4, gy + 1.3, z);
      part(run, new THREE.BoxGeometry(0.25, 2.6, 0.25), 0x6a4a28, x + 1.4, gy + 1.3, z);
      part(run, new THREE.BoxGeometry(3.4, 0.3, 0.3), 0x8a6b45, x, gy + 2.65, z);
      part(run, new THREE.CylinderGeometry(0.12, 0.12, 2.2, 8), 0x777777, x, gy + 1.5, z);
      part(run, new THREE.CylinderGeometry(1.1, 0.9, 0.8, 12), 0xb8a888, x, gy + 0.4, z);
      part(run, new THREE.BoxGeometry(1.4, 0.55, 1.1), 0x7a2a4a, x, gy + 1.15, z - 1.6);
      part(run, new THREE.CylinderGeometry(0.45, 0.45, 0.95, 12), 0x8a5a30, x + 2.1, gy + 0.48, z - 1.4);
      part(run, new THREE.CylinderGeometry(0.48, 0.48, 0.12, 12), 0x6a4522, x + 2.1, gy + 0.26, z - 1.4);
      part(run, new THREE.CylinderGeometry(0.48, 0.48, 0.12, 12), 0x6a4522, x + 2.1, gy + 0.7, z - 1.4);
      part(run, new THREE.CylinderGeometry(0.12, 0.12, 0.35, 8), 0x7a1a3a, x, gy + 1.45, z - 1.6);
    }
    // Small freestanding door sign, 2 m clear of the front wall.
    props.add(this.group, 'sign', { x: CX, z: CZ + 8.2, text: 'BONDED', color: 0xb5532a });
    for (const [parts, target, name] of [[front, this.group, 'winery-cellar-front'], [run, this.runGroup, 'winery-cellar']] as const) {
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.name = name;
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      target.add(mesh);
    }
  }

  private startRound() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('WINERY CELLAR', 'Go to the cellar first'); return; }
    const w = this.winery();
    if (w && w.open === false) { this.game.hud.toast('WINERY CLOSED', 'The cellar opens 07:00-20:00'); return; }
    this.presses = [];
    for (let i = 0; i < PRESS_COUNT; i++) {
      this.presses.push({ x: pressX(i), z: pressZ(i), leak: Math.random() < LEAK_CHANCE, plugged: false, vintage: Math.random() < VINTAGE_CHANCE, done: false, lost: false, leakLeft: LEAK_PATIENCE });
    }
    // Guarantee the show beats: at least one leak and one vintage grape.
    if (!this.presses.some((q) => q.leak)) this.presses[2].leak = true;
    if (!this.presses.some((q) => q.vintage)) this.presses[1].vintage = true;
    this.index = 0; this.crushed = 0; this.lostCount = 0; this.pluggedCount = 0;
    this.timeLeft = ROUND_SECONDS; this.active = true; this.runGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: MISSION_ID, text: 'Crush 5 presses - plug leaking barrels' });
    this.game.hud.toast('CELLAR ROUND', `5 presses in 3 minutes - finish pays ${PAY.job} dollars`);
    this.sound('select_001.ogg', 0.5);
    this.showCurrent();
  }

  private current(): Press | null { return this.presses[this.index] ?? null; }

  private showCurrent() {
    for (let i = 0; i < PRESS_COUNT; i++) {
      const q = this.presses[i];
      if (!q) continue;
      this._m.makeTranslation(q.x, this.gy + 0.06, q.z);
      this.rings.setMatrixAt(i, this._m);
      const leaking = i === this.index && q.leak && !q.plugged && !q.done;
      this.rings.setColorAt(i, this._col.setHex(q.done ? (q.lost ? 0x555555 : 0x3ad88a) : leaking ? 0xff4444 : i === this.index ? 0xffd23f : 0x8a8a8a));
    }
    this.rings.visible = this.active;
    const cur = this.current();
    if (cur) { this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = cur.leak && !cur.plugged ? '#ff4444' : '#ffd23f'; this.blip.size = 10; }
  }

  private plug() {
    const q = this.current(); if (!q || !q.leak || q.plugged || q.done) return;
    q.plugged = true; this.pluggedCount++;
    this.game.hud.toast('BARREL PLUGGED', 'No more wine on the floor - crush it now');
    this.sound('success_001.ogg', 0.5);
    this.showCurrent();
  }

  private crush() {
    const q = this.current(); if (!q || q.done || (q.leak && !q.plugged)) return;
    q.done = true; this.crushed++;
    const pay = q.vintage ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: q.vintage ? 'winery cellar: vintage grape' : 'winery cellar: press crushed' });
    this.game.hud.toast(q.vintage ? 'VINTAGE GRAPE!' : `PRESS ${this.crushed}/${PRESS_COUNT} CRUSHED`, `+${pay} dollars${q.vintage ? ' - double pay' : ''}`);
    this.sound('success_001.ogg', 0.5);
    this.advance();
  }

  private losePress() {
    const q = this.current(); if (!q || q.done) return;
    q.done = true; q.lost = true; this.lostCount++;
    this.game.hud.toast('BARREL LOST', 'The leak soaked that press dry - no pay');
    this.sound('error_001.ogg', 0.4);
    this.advance();
  }

  private advance() {
    this.index++;
    const next = this.current();
    if (!next) { this.finishRound(); return; }
    this.showCurrent();
  }

  private finishRound() {
    if (!this.active) return;
    this.rounds++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'winery cellar round complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: MISSION_ID, text: `${this.crushed}/${PRESS_COUNT} crushed, ${this.pluggedCount} plugged` });
    this.game.hud.toast('CELLAR BANKED!', `${this.crushed} crushed, ${this.lostCount} lost - +${PAY.job} dollars`);
    this.sound('success_001.ogg', 0.6);
    this.endRound(true);
  }

  private endRound(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    this.rings.visible = false;
    this.presses = []; this.index = 0;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: MISSION_ID, text: why });
      this.game.hud.toast('ROUND OVER', why);
    }
  }

  private sound(file: string, volume: number) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    this.runGroup.visible = this.active;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (camNear && onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64) {
        const w = this.winery();
        (this.game as any).interact?.offer({
          id: 'winery-cellar-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: w && w.open === false ? 'Winery closed - opens 07:00-20:00' : `Start cellar round - 5 presses, finish pays ${PAY.job} dollars`,
          act: () => this.startRound(),
        });
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false, 'Out of time - the vintage spoiled'); return; }

    const q = this.current();
    if (!q) { this.endRound(false, 'No press left'); return; }

    // Leaking barrel: plug it before the patience runs out or the press is lost.
    if (q.leak && !q.plugged && !q.done) {
      q.leakLeft -= dt;
      if (q.leakLeft <= 0) { this.losePress(); if (!this.active) return; }
    }

    this.game.frameBlips.push(this.blip);
    // Pulse the current press ring (others were placed by showCurrent).
    const pulse = 1 + Math.sin(this.game.time * 5) * 0.08;
    this._m.makeScale(pulse, pulse, 1).setPosition(q.x, this.gy + 0.06, q.z);
    this.rings.setMatrixAt(this.index, this._m);

    const dist2 = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
    if (onFoot && dist2 < 12.25) {
      if (q.leak && !q.plugged) {
        (this.game as any).interact?.offer({
          id: 'winery-cellar-plug', x: q.x, y: 1.2, z: q.z, r: 3.5, priority: 6, hold: HOLD_TIME,
          label: `Plug the leaking barrel - hold to work - ${Math.ceil(q.leakLeft)}s or the press is lost`,
          act: () => this.plug(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'winery-cellar-crush', x: q.x, y: 1.2, z: q.z, r: 3.5, priority: 6, hold: HOLD_TIME,
          label: `Crush press ${this.index + 1}/${PRESS_COUNT} - hold to work - +${q.vintage ? PAY.petty * 2 : PAY.petty} dollars${q.vintage ? ' (vintage!)' : ''}`,
          act: () => this.crush(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    const state = q.leak && !q.plugged ? `PLUG THE LEAK - ${Math.ceil(q.leakLeft)}s` : q.vintage ? 'VINTAGE GRAPE - DOUBLE PAY' : 'HOLD TO CRUSH';
    this.setHud(`PRESS ${this.index + 1}/${PRESS_COUNT} - ${state} - ${this.crushed} crushed - ${this.lostCount} lost - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - q.x, p.z - q.z))}m to the press`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, index: this.active ? this.index : -1,
      crushed: this.crushed, lost: this.lostCount, plugged: this.pluggedCount,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), rounds: this.rounds,
      presses: this.presses.length, winery: this.winery() ?? null, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.rings.dispose(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).wineryCellarShift;
  }
}
