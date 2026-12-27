/**
 * S1803 - Cartographer's Vault. Follow the bearing, not the blip: one offer at
 * the MAP desk (503, 11, the sidewalk 11 m off the x=492 road) starts a
 * 4-minute night heist over 5 map sheets. Each sheet's HUD line gives the
 * bearing and distance from the sheet you just took (or the desk), and the
 * next sheet sits exactly that way. A decoy guard post waits at the same
 * distance but 55 degrees off: stumbling into it costs 10 s and 20 heat.
 * Every sheet pays PAY.job, all 5 bank PAY.heist. Guards are local
 * CharacterModels (<= 4), sheets are one SharedInst batch, one blip (the
 * current sheet), decoy check 1 Hz, camera > 300 m returns early.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 492, CZ = 11;              // anchor / road centre
const DESK = { x: 503, z: 11 };      // sidewalk 11 m off the x=492 road
const FAR_M = 300;
const HEIST_S = 240, PENALTY_S = 10, WRONG_HEAT = 20, DECOY_OFF = 55;
const SHEETS = 5;
const _c = new THREE.Color();

interface Guard { model: CharacterModel; z: number; dir: number; speed: number; }
interface Sheet { x: number; z: number; bearing: number; dist: number; decoyX: number; decoyZ: number; }

function bearingOf(dx: number, dz: number): number {
  // compass degrees: 0 = north (-z), 90 = east (+x), 180 = south (+z)
  let b = (Math.atan2(dx, -dz) * 180) / Math.PI;
  if (b < 0) b += 360;
  return Math.round(b);
}

export class CartographerVault implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private guards: Guard[] = [];
  private sheetsBatch: InstBatch | null = null;
  private decoyHandles: InstHandle[] = [];
  private startRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DESK.x, z: DESK.z, color: '#ffd23f', size: 9 };
  private phase: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private taken = 0;
  private sheets: Sheet[] = [];
  private decoyHit: boolean[] = [];
  private checkAcc = 0;
  private visible = false;
  private disposed = false;
  private getaway: Getaway;
  private _m = new THREE.Matrix4();
  private onDied = () => { if (!this.disposed && this.phase === 'active' && !this.getaway.on) this.endHeist(false, 'You went down on the street'); };

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[421, -54, 'the coal hatch'], [421, -136, 'the laundry door'], [421, -218, 'the ice cellar']], 120, 'maps');
    (game as any).cartographerVault = this;
    this.group.name = 'cartographer-vault';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: -Math.PI / 2, text: 'MAPS' });
    props.add(this.group, 'neon', { x: DESK.x, y: 4.2, z: DESK.z - 6, rotY: -Math.PI / 2, text: 'MAP', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: DESK.x, z: DESK.z + 18 });
    props.add(this.group, 'crates', { x: 510, z: DESK.z + 12, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: 510, z: DESK.z - 10, rotY: -0.3 });
    props.add(this.group, 'cart', { x: 481, z: DESK.z + 6, rotY: Math.PI / 2 });
    this.startRing = inst.add('ring', { x: DESK.x, y: 0.06, z: DESK.z, scale: 2.6, color: 0xffd23f, owner: this.group });
    this.sheetsBatch = inst.batch('box', SHEETS, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 0.12, 0.95), color: 0xffd23f });
    this.sheetsBatch.visible = false;
    // guard posts: one decoy ring per sheet, hidden until the heist runs
    for (let i = 0; i < SHEETS; i++) {
      const h = inst.add('ring', { x: DESK.x, y: 0.07, z: DESK.z, scale: 2.2, color: 0xff4433, owner: this.group });
      h.setVisible(false);
      this.decoyHandles.push(h);
    }
    const segs = [-35, -2, 30, -60];
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.2 + i * 0.11));
      const g: Guard = { model: m, z: segs[i] + 8, dir: i % 2 ? -1 : 1, speed: 1.2 + i * 0.12 };
      m.object.position.set(DESK.x, 0, g.z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.guards.push(g);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', this.onDied);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'vault', name: 'VAULT', glyph: 'V', bg: '#4a3a12',
        rows: () => [
          { t: "Cartographer's Vault", s: this.phase === 'active' ? `Sheet ${this.taken + 1} of 5 - ${Math.max(0, Math.ceil(this.timeLeft))}s` : this.openHours() ? '20:00-01:00 - read the bearing' : 'Closed - 20:00-01:00', c: '#ffd23f' },
          { t: 'Start the heist', s: `${PAY.job} per sheet, ${PAY.heist} for all 5, then get away`, act: () => this.startHeist() },
        ],
      });
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 1; }
  private busyActive(): boolean { return this.phase === 'active'; }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* wanted optional */ }
  }

  private makeSheets() {
    this.sheets = [];
    let px = DESK.x, pz = DESK.z;
    for (let i = 0; i < SHEETS; i++) {
      const x = Math.random() < 0.5 ? 503 : 481;
      const step = 28 + Math.random() * 10;
      const z = pz + (Math.random() < 0.5 ? -step : step);
      const dx = x - px, dz = z - pz;
      const dist = Math.hypot(dx, dz);
      const bearing = bearingOf(dx, dz);
      const off = (DECOY_OFF * (i % 2 ? -1 : 1) * Math.PI) / 180;
      const rad = (bearing * Math.PI) / 180 + off;
      this.sheets.push({
        x, z, bearing, dist,
        decoyX: px + Math.sin(rad) * dist,
        decoyZ: pz - Math.cos(rad) * dist,
      });
      px = x; pz = z;
    }
    this.decoyHit = [false, false, false, false, false];
  }

  private refreshSheets() {
    if (!this.sheetsBatch) return;
    for (let i = 0; i < SHEETS; i++) {
      const s = this.sheets[i];
      if (!s || i < this.taken) this._m.makeScale(0.001, 0.001, 0.001);
      else this._m.makeTranslation(s.x, 0.35, s.z);
      this.sheetsBatch.setMatrixAt(i, this._m);
      this.sheetsBatch.setColorAt(i, _c.setHex(i === this.taken ? 0xffd23f : 0x8a7a4a));
    }
    for (let i = 0; i < this.decoyHandles.length; i++) {
      const s = this.sheets[i];
      if (this.phase === 'active' && s && i >= this.taken && !this.decoyHit[i]) {
        this.decoyHandles[i].set(s.decoyX, 0.07, s.decoyZ, 2.2);
        this.decoyHandles[i].setVisible(true);
      } else this.decoyHandles[i].setVisible(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private startHeist() {
    if (this.phase !== 'idle' || !this.openHours() || this.game.dead || this.game.player.vehicle) return;
    this.phase = 'active';
    this.timeLeft = HEIST_S;
    this.taken = 0;
    this.checkAcc = 0;
    this.makeSheets();
    this.sheetsBatch!.visible = true;
    this.refreshSheets();
    this.game.bus.emit('mission', { kind: 'start', id: 'cartographer-vault', text: 'Follow the bearings, take 5 map sheets, then get away' });
    this.game.bus.emit('crime', { kind: 'cartographer-vault', heat: 40, position: new THREE.Vector3(DESK.x, 0, DESK.z) });
    this.game.hud.toast('CARTOGRAPHER VAULT', 'Read the bearing and distance - follow it exactly');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DESK.x, 1, DESK.z) });
  }

  private takeSheet(i: number) {
    if (this.phase !== 'active' || i !== this.taken || this.game.dead || this.game.player.vehicle) return;
    const s = this.sheets[i];
    if (!s) return;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'map sheet' });
    this.game.hud.toast(`SHEET ${i + 1} OF 5`, `+${PAY.job} dollars - next bearing coming up`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(s.x, 1, s.z) });
    this.taken++;
    if (this.taken >= SHEETS) {
      if (!this.getaway.on) { this.sheetsBatch!.visible = false; this.setHud(''); this.getaway.start(() => this.endHeist(true), () => this.endHeist(false, 'The getaway failed')); }
      return;
    }
    this.refreshSheets();
  }

  private endHeist(win: boolean, why = '') {
    if (this.phase !== 'active') return;
    this.getaway.stop();
    this.phase = 'idle';
    this.sheetsBatch!.visible = false;
    this.refreshSheets();
    this.setHud('');
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cartographer vault banked' });
      this.addHeat(80);
      this.game.bus.emit('mission', { kind: 'pass', id: 'cartographer-vault' });
      this.game.hud.toast('VAULT BANKED', `+${PAY.heist} dollars - all 5 sheets`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cartographer-vault' });
      this.game.hud.toast('HEIST FAILED', why || 'Out of time on the street');
    }
  }

  private checkDecoys() {
    if (this.phase !== 'active') return;
    const p = this.game.player.position;
    const s = this.sheets[this.taken];
    if (!s || this.decoyHit[this.taken]) return;
    const dd = (p.x - s.decoyX) ** 2 + (p.z - s.decoyZ) ** 2;
    if (dd < 16) { // 4 m of the guard post: wrong bearing
      this.decoyHit[this.taken] = true;
      this.timeLeft -= PENALTY_S;
      this.addHeat(WRONG_HEAT);
      this.game.hud.toast('WRONG BEARING!', 'Guard post - 10 seconds gone, heat up');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(s.decoyX, 1, s.decoyZ) });
      this.refreshSheets();
      if (this.timeLeft <= 0) this.endHeist(false, 'Wrong bearing cost you the run');
    }
  }

  private moveGuards(dt: number, camNear: boolean) {
    for (let i = 0; i < this.guards.length; i++) {
      const g = this.guards[i];
      const lo = i === 0 ? -35 : i === 1 ? -2 : i === 2 ? 30 : -60;
      const hi = lo + 26;
      g.z += g.dir * g.speed * dt;
      if (g.z > hi) { g.z = hi; g.dir = -1; }
      if (g.z < lo) { g.z = lo; g.dir = 1; }
      g.model.locomote(g.speed);
      g.model.object.position.set(DESK.x, 0, g.z);
      g.model.object.rotation.y = g.dir > 0 ? 0 : Math.PI;
      if (camNear) g.model.update(dt);
    }
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    this.visible = camDist <= FAR_M;
    this.group.visible = this.visible;
    if (!this.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const open = this.openHours();
    const p = this.game.player.position;
    this.moveGuards(d, camDist < 160);
    this.startRing?.setVisible(this.phase === 'idle' && open && camDist < 90);
    if (this.phase === 'idle') {
      if (open && !this.game.player.vehicle && !this.game.dead && Math.hypot(p.x - DESK.x, p.z - DESK.z) < 4) {
        (this.game as any).interact?.offer({
          id: 'vault-start', x: DESK.x, y: 1, z: DESK.z, r: 4, priority: 5,
          label: `Start Vault Heist - 5 sheets, ${PAY.heist} dollars, then get away`,
          act: () => this.startHeist(),
        });
      }
      this.setHud(camDist < 90 ? (open ? 'CARTOGRAPHER VAULT - 20:00-01:00, follow the bearing' : 'CARTOGRAPHER VAULT - closed until 20:00') : '');
      return;
    }
    // Active heist.
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endHeist(false); return; }
    this.checkAcc += d;
    if (this.checkAcc >= 1) { this.checkAcc = 0; this.checkDecoys(); } // bearing / guard-post check 1 Hz
    const s = this.sheets[this.taken];
    if (s) {
      this.blip.x = s.x; this.blip.z = s.z;
      this.game.frameBlips.push(this.blip);
      if (!this.game.player.vehicle && !this.game.dead && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 12.25) {
        const idx = this.taken;
        (this.game as any).interact?.offer({
          id: `vault-sheet-${idx}`, x: s.x, y: 1, z: s.z, r: 3.5, priority: 6,
          label: `Take sheet ${idx + 1} - bearing ${s.bearing} degrees, ${Math.round(s.dist)} m`,
          act: () => this.takeSheet(idx),
        });
      }
    }
    if (s) {
      const from = this.taken === 0 ? 'desk' : `sheet ${this.taken}`;
      this.setHud(`VAULT ${this.taken}/5  ${Math.ceil(this.timeLeft)}s  FROM ${from.toUpperCase()}: BEARING ${s.bearing} deg, ${Math.round(s.dist)} m`);
    } else this.setHud('');
  }

  busy(): boolean { return this.busyActive() || this.getaway.on; }

  debug() {
    return { active: this.phase === 'active', phase: this.phase, visible: this.visible, taken: this.taken, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.openHours(), sheets: this.sheets.length };
  }

  stop() { if (this.phase === 'active') this.endHeist(false, 'Heist stopped'); }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.phase = 'idle';
    this.startRing?.remove(); this.startRing = null;
    for (const h of this.decoyHandles) h.remove();
    this.decoyHandles.length = 0;
    this.sheetsBatch?.dispose(); this.sheetsBatch = null;
    for (const g of this.guards) this.group.remove(g.model.object);
    this.guards.length = 0;
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).cartographerVault;
  }
}
