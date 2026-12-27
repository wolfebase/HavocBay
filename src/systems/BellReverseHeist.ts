// clearing: 60
// S2489 Bell Reverse Heist - silence them backwards. Four bells ring in an
// order; the vault only silences when you ring them back in the exact
// reverse. Watch, remember, play it backwards under pursuit. A wrong bell
// costs petty cash and 20 heat. Four vaults in five minutes banks the heist.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 893, CZ = -1230;
const GY_FALLBACK = 69.7;
const NEAR = 300;
const RUN_TIME = 300;
const BELL_Z = CZ - 6;
const GATE = { x: CX - 13, z: CZ + 12 };
const ACCENTS = [0x35e0ff, 0xffd23f, 0xff5a3c, 0x3cdc5a] as const;
const BELL_NAMES = ['LOW', 'GOLD', 'RED', 'GREEN'];

function tint(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(geo: THREE.BufferGeometry, x: number, y: number, z: number, rx: number, ry: number, rz: number, color: number): THREE.BufferGeometry {
  const g = tint(geo, color);
  g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1)));
  return g;
}

export class BellReverseHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private bells!: InstBatch;
  private orbs: InstHandle[] = [];
  private selRing!: InstHandle;
  private vaultRing!: InstHandle;
  private gateRing!: InstHandle;
  private car: Vehicle | null = null;
  private phase: 'idle' | 'show' | 'ring' | 'pause' | 'getaway' = 'idle';
  private seq: number[] = [];
  private progress = 0;
  private vaults = 0;
  private wrong = false;
  private timeLeft = 0;
  private sel = 0;
  private showIdx = -1;
  private showT = 0;
  private pauseT = 0;
  private swing: number[] = [0, 0, 0, 0];
  private swingV: number[] = [0, 0, 0, 0];
  private flash: number[] = [0, 0, 0, 0];
  private hourAcc = 0;
  private axisCd = 0;
  private lastAxis = 0;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private gateBlip: Blip = { x: GATE.x, z: GATE.z, color: '#3cdc5a', size: 9 };
  private myGeos: THREE.BufferGeometry[] = [];
  private _gy = GY_FALLBACK;
  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _e = new THREE.Euler();
  private _s = new THREE.Vector3(1, 1, 1);
  private _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).bellReverseHeist = this;
    this.group.name = 'bell-reverse-heist';
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this._gy = y; } catch { /* fallback */ }
    game.gfx.scene.add(this.group);
    this.buildStatic();
    this.buildBells();
    this.selRing = inst.add('ring', { x: CX - 9, y: this.gy + 0.08, z: BELL_Z, scale: 2, color: 0xffffff, owner: this.group });
    this.selRing.setVisible(false);
    this.vaultRing = inst.add('ring', { x: CX, y: this.gy + 0.08, z: CZ - 7.4, scale: 4.5, color: 0xffd23f, owner: this.group });
    this.vaultRing.setVisible(false);
    this.gateRing = inst.add('ring', { x: GATE.x, y: this.gy + 0.08, z: GATE.z, scale: 4, color: 0x3cdc5a, owner: this.group });
    this.gateRing.setVisible(false);
    props.add(this.group, 'gantry', { x: CX, y: this.gy, z: CZ + 10, text: 'BELL REVERSE', color: 0xffd23f });
    props.add(this.group, 'stall', { x: CX - 12, y: this.gy, z: CZ + 3, rotY: 0.4, text: 'BELLS\nKNOCK 40', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 6, y: this.gy, z: CZ + 4, color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX - 6, y: this.gy, z: CZ - 1, rotY: Math.PI, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX + 12, y: this.gy, z: CZ + 2, rotY: -0.3, color: 0x8a6a40 });
    props.add(this.group, 'barrels', { x: CX - 14, y: this.gy, z: CZ - 1, color: 0x8a1f1f });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.phase !== 'idle') this.endRun(false); });
  }

  private get gy(): number { return this._gy; }

  private buildStatic() {
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    parts.push(part(new THREE.BoxGeometry(24, 0.4, 10), CX, gy + 0.2, CZ - 4, 0, 0, 0, 0x5a5f66));
    parts.push(part(new THREE.BoxGeometry(24, 5, 0.6), CX, gy + 2.5, CZ - 8.6, 0, 0, 0, 0x3a3f46));
    parts.push(part(new THREE.BoxGeometry(4.4, 3.6, 0.5), CX, gy + 1.8, CZ - 8.1, 0, 0, 0, 0x2b3038));
    parts.push(part(new THREE.BoxGeometry(5, 0.5, 0.6), CX, gy + 3.9, CZ - 8.1, 0, 0, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(0.4, 1.6, 0.4), CX - 11.5, gy + 4.4, BELL_Z, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(0.4, 1.6, 0.4), CX + 11.5, gy + 4.4, BELL_Z, 0, 0, 0, 0x8a6a3a));
    parts.push(part(new THREE.BoxGeometry(23.4, 0.45, 0.5), CX, gy + 5.1, BELL_Z, 0, 0, 0, 0x6a4f2a));
    for (let i = 0; i < 4; i++) parts.push(part(new THREE.BoxGeometry(0.3, 0.4, 0.3), CX - 9 + i * 6, gy + 4.8, BELL_Z, 0, 0, 0, 0x9aa2ab));
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.45 }));
    m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
    this.group.add(m);
  }

  private buildBells() {
    const parts: THREE.BufferGeometry[] = [];
    const body = tint(new THREE.CylinderGeometry(0.28, 0.55, 1.15, 14), 0xb08d57);
    body.translate(0, -0.62, 0);
    parts.push(body);
    const lip = tint(new THREE.TorusGeometry(0.55, 0.07, 8, 16), 0xd8b36a);
    lip.rotateX(Math.PI / 2); lip.translate(0, -1.2, 0);
    parts.push(lip);
    const clapper = tint(new THREE.SphereGeometry(0.14, 10, 8), 0x6a4f2a);
    clapper.translate(0, -1.35, 0);
    parts.push(clapper);
    parts.push(part(new THREE.BoxGeometry(0.1, 0.18, 0.1), 0, -0.05, 0, 0, 0, 0, 0x9aa2ab));
    const geo = mergeGeometries(parts, false);
    if (!geo) return;
    this.myGeos.push(geo);
    if (!inst.hasKind('bell-reverse')) inst.defineKind('bell-reverse', geo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.75 }));
    this.bells = inst.batch('bell-reverse', 4, { owner: this.group });
    for (let i = 0; i < 4; i++) {
      this.bells.setColorAt(i, new THREE.Color(ACCENTS[i]));
      const o = inst.add('orb', { x: CX - 9 + i * 6, y: this.gy + 4.05, z: BELL_Z, scale: 0.22, color: ACCENTS[i], owner: this.group });
      this.orbs.push(o);
      this.layoutBell(i);
    }
  }

  private bellX(i: number): number { return CX - 9 + i * 6; }

  private layoutBell(i: number) {
    this._e.set(this.swing[i], 0, 0); this._q.setFromEuler(this._e);
    this._m.compose(this._v.set(this.bellX(i), this.gy + 4.7, BELL_Z), this._q, this._s);
    this.bells.setMatrixAt(i, this._m);
  }

  private play(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.45, position: new THREE.Vector3(CX, this.gy + 3, CZ) }); } catch { /* audio optional */ }
  }

  start() { this.beginRun(true); }
  stop() { if (this.phase !== 'idle') this.resetRun(); }
  busy() { return this.phase !== 'idle'; }

  private beginRun(free: boolean) {
    if (this.phase !== 'idle' || this.disposed) return;
    const h = this.game.gfx.timeOfDay;
    if (!free && (h < 19 || h >= 23)) { this.game.hud.toast('BELL REVERSE CLOSED', 'Open 19:00 to 23:00'); return; }
    if (!free && !charge(this.game, PAY.petty, 'bell reverse entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.phase = 'show'; this.vaults = 0; this.wrong = false; this.timeLeft = RUN_TIME;
    this.showIdx = -1; this.showT = 0.6; this.pauseT = 0; this.axisCd = 0;
    this.ensureCar();
    this.newSequence();
    this.game.bus.emit('mission', { kind: 'start', id: 'bell-reverse', text: 'Watch the bells, ring them backwards' });
    this.game.hud.toast('BELL REVERSE', 'Watch the order, then ring them back in reverse. 5 minutes.');
  }

  private newSequence() {
    this.seq = [0, 1, 2, 3];
    for (let i = 3; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = this.seq[i]; this.seq[i] = this.seq[j]; this.seq[j] = t; }
    this.progress = 0; this.showIdx = -1; this.showT = 0.6;
    this.updateSelRing();
  }

  private ensureCar() {
    if (this.car && !this.car.destroyed) return;
    const kind = 'muscle' in VEHICLE_SPECS ? 'muscle' : 'sports';
    this.car = this.game.spawnVehicle(kind, new THREE.Vector3(CX + 11, this.gy + 0.9, CZ + 5), Math.PI / 2, 0x8a1f1f);
    this.car.input.handbrake = true;
  }
  private removeCar() {
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) this.game.removeVehicle(this.car);
    this.car = null;
  }

  private updateSelRing() {
    this.selRing.set(this.bellX(this.sel), this.gy + 0.08, BELL_Z + 1.6, 2.2);
    this.selRing.setColor(this.phase === 'ring' ? ACCENTS[this.sel] : 0x555555);
    this.selRing.setVisible(this.phase === 'ring');
  }

  private ringBell(i: number) {
    this.swingV[i] = 4.2; this.flash[i] = 0.5;
    const expected = this.seq[3 - this.progress];
    if (i === expected) {
      this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      this.progress++;
      if (this.progress >= 4) this.openVault();
      else { this.orbs[i].setColor(0x3cdc5a); this.game.hud.toast(`${BELL_NAMES[i]} BELL`, `${this.progress}/4 - keep going backwards.`); }
    } else {
      this.wrong = true;
      const lost = takeUpTo(this.game, PAY.petty, 'wrong bell');
      try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
      this.progress = 0;
      this.orbs[i].setColor(0xff4433);
      this.play('/assets/audio/kenney-interface-sounds/drop_001.ogg');
      this.game.hud.toast('WRONG BELL', lost > 0 ? `-${lost} dollars. 20 heat. Start the reverse again.` : '20 heat. Start the reverse again.');
    }
  }

  private openVault() {
    this.vaults++;
    this.phase = 'pause'; this.pauseT = 1.4;
    this.vaultRing.setColor(0x3cdc5a); this.vaultRing.setVisible(true);
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'bell reverse vault' });
    this.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.game.hud.toast('VAULT SILENCED', `+${PAY.petty} dollars. ${this.vaults}/4 vaults.`);
  }

  private resetRun() {
    this.phase = 'idle'; this.vaults = 0; this.wrong = false; this.progress = 0; this.showIdx = -1;
    this.vaultRing.setVisible(false); this.gateRing.setVisible(false);
    for (const o of this.orbs) o.setVisible(true);
    this.updateSelRing();
    this.setHud('');
  }

  private endRun(success: boolean) {
    if (this.phase === 'idle') return;
    if (success) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'bell reverse heist' });
      let bonus = '';
      if (!this.wrong) { this.game.bus.emit('cash', { amount: PAY.score, reason: 'bell reverse clean' }); bonus = ` Clean bonus +${PAY.score} dollars.`; }
      this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars.${bonus}`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'bell-reverse', text: 'heist banked' });
    } else {
      this.game.hud.toast('HEIST LOST', 'The bells keep ringing this time.');
      this.game.bus.emit('mission', { kind: 'fail', id: 'bell-reverse', text: 'run lost' });
    }
    this.resetRun();
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepSwing(d: number) {
    for (let i = 0; i < 4; i++) {
      if (Math.abs(this.swing[i]) < 0.001 && Math.abs(this.swingV[i]) < 0.001) continue;
      this.swingV[i] += (-this.swing[i] * 22 - this.swingV[i] * 2.2) * d;
      this.swing[i] += this.swingV[i] * d;
      this.layoutBell(i);
    }
    for (let i = 0; i < 4; i++) {
      if (this.flash[i] <= 0) continue;
      this.flash[i] -= d;
      const s = this.flash[i] > 0 ? 0.42 : 0.22;
      this.orbs[i].set(this.bellX(i), this.gy + 4.05, BELL_Z, s);
      if (this.flash[i] <= 0) this.orbs[i].setColor(ACCENTS[i]);
    }
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dcx = cam.x - CX, dcz = cam.z - CZ;
    if (dcx * dcx + dcz * dcz > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.stepSwing(d);
    const p = this.game.player.position;
    const open = this.game.gfx.timeOfDay >= 19 && this.game.gfx.timeOfDay < 23;
    this.hourAcc += d;
    if (this.hourAcc >= 1) { this.hourAcc = 0; if (open) this.ensureCar(); else if (this.phase === 'idle') this.removeCar(); }
    if (this.phase === 'idle') {
      if (open && (p.x - CX) ** 2 + (p.z - (CZ + 10)) ** 2 < 42) {
        (this.game as any).interact?.offer({
          id: 'bell-reverse-entry', x: CX, y: this.gy + 1, z: CZ + 10, r: 5.5, priority: 3, vehicleOk: true,
          label: `Bell Reverse - ${PAY.petty} dollars entry`,
          act: () => this.beginRun(false),
        });
      }
      if (open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 14400) this.game.frameBlips.push(this.blip);
      this.setHud('');
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }
    if (this.phase === 'getaway') {
      this.gateRing.setVisible(true);
      this.game.frameBlips.push(this.gateBlip);
      this.setHud(`GETAWAY - drive to the gate - ${Math.ceil(this.timeLeft)}s`);
      if (this.game.player.vehicle && (p.x - GATE.x) ** 2 + (p.z - GATE.z) ** 2 < 20) this.endRun(true);
      return;
    }
    if (this.phase === 'pause') {
      this.pauseT -= d;
      this.vaultRing.setColor(0x3cdc5a);
      if (this.pauseT <= 0) {
        this.vaultRing.setVisible(false);
        if (this.vaults >= 4) { this.phase = 'getaway'; this.game.hud.toast('ALL FOUR VAULTS', 'Drive the getaway car to the gate!'); }
        else { this.phase = 'show'; this.newSequence(); }
      }
      this.setHud(`VAULT ${Math.min(this.vaults + 1, 4)}/4 - ${Math.ceil(this.timeLeft)}s`);
      return;
    }
    if (this.phase === 'show') {
      this.showT -= d;
      if (this.showT <= 0 && this.showIdx < 3) {
        this.showIdx++; this.showT = 0.85;
        this.swingV[this.seq[this.showIdx]] = 4.2; this.flash[this.seq[this.showIdx]] = 0.5;
        this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg');
      }
      if (this.showIdx >= 3 && this.showT <= -0.35) { this.phase = 'ring'; this.updateSelRing(); this.game.hud.toast('NOW YOU', 'Ring them back in reverse! A/D picks, hold E rings.'); }
      this.setHud(`WATCH THE BELLS ${Math.max(0, this.showIdx + 1)}/4 - ${Math.ceil(this.timeLeft)}s`);
      return;
    }
    // ring phase
    this.axisCd -= d;
    if (this.game.input.pressed('KeyA')) { this.sel = (this.sel + 3) % 4; this.updateSelRing(); }
    if (this.game.input.pressed('KeyD')) { this.sel = (this.sel + 1) % 4; this.updateSelRing(); }
    const ax = this.game.input.axis('KeyA', 'KeyD');
    if (ax !== 0 && ax !== this.lastAxis && this.axisCd <= 0) { this.sel = (this.sel + ax + 4) % 4; this.axisCd = 0.25; this.updateSelRing(); }
    this.lastAxis = ax;
    const nearBells = (p.x - CX) ** 2 + (p.z - (BELL_Z + 1.6)) ** 2 < 64 && !this.game.player.vehicle && !this.game.dead;
    if (nearBells) {
      (this.game as any).interact?.offer({
        id: 'bell-reverse-ring', x: this.bellX(this.sel), y: this.gy + 2, z: BELL_Z, r: 5, priority: 3, hold: 0.6,
        label: `Ring the ${BELL_NAMES[this.sel]} bell - hold - ${this.progress}/4`,
        act: () => this.ringBell(this.sel),
      });
    }
    this.setHud(`RING BACKWARDS ${this.progress}/4 - pick bell ${this.sel + 1} - ${Math.ceil(this.timeLeft)}s`);
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      vaults: this.vaults, progress: this.progress, sel: this.sel, wrong: this.wrong,
      timeLeft: Math.ceil(this.timeLeft), bells: 4,
      open: this.game.gfx.timeOfDay >= 19 && this.game.gfx.timeOfDay < 23,
    };
  }

  dispose() {
    this.disposed = true;
    this.removeCar();
    this.bells?.dispose();
    for (const o of this.orbs) o.remove();
    this.selRing?.remove(); this.vaultRing?.remove(); this.gateRing?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.hud?.remove();
    delete (this.game as any).bellReverseHeist;
  }
}
