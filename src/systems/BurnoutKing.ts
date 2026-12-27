/**
 * S4073 - Burnout King, the Smoke Bank.
 * Stone burnout front on the pavement west of street x = -164 (pad -152, 94,
 * ground y 0, Crown Heights stone, green and gold). One offer starts a
 * 180-second run for PAY.petty and spawns one real burnout car on the pad.
 * HOLD the burnout (tap offer, or slip in your own car) to grow the pot:
 * every extra second pays more and adds more heat. BANK (step in close and
 * tap) to cash the pot - banking late with high heat pays a bonus and a
 * clean bank clears 25 heat. Six banks in one run pays PAY.job and crowns
 * you. At rest: only the SMOKE neon, the front and one ring of 3 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

const CX = -152, CZ = 94;
const NEAR = 300;
const DURATION = 180;
const REST_R = 3;
const PUFF_MAX = 10;
const PUFF_LIFE = 2.2;
const CAR_KIND = 'muscle';
const STONE = 0x8f8a7e, STONE_DK = 0x6e695f, GREEN = 0x1e7a4a, GOLD = 0xd4af37, DARK = 0x23211d;

const _c = new THREE.Color();

export class BurnoutKing implements System {
  static anchor = { x: CX, z: CZ, r: 45 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private puffs: InstHandle[] = [];
  private puffAge: number[] = [];
  private puffSide: number[] = [];
  private lampMat = mats.unique({ color: 0x222222, emissive: 0x2ee06a, emissiveIntensity: 1.2 });
  private lampHead!: THREE.Mesh;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#2ee06a', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private pot = 0;           // unbanked smoke payout
  private holdStreak = 0;    // consecutive smoke seconds this run (no bank yet)
  private banks = 0;         // banks this run
  private totalBanks = 0;
  private slipT = 0;         // passive slip accumulation toward one smoke second
  private car: Vehicle | null = null;
  private bestPot = 0;

  constructor(private game: Game) {
    (game as any).burnoutKing = this;
    this.group.name = 'burnout-king';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.buildFront();
    this.buildProps();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: REST_R, color: 0x2ee06a, owner: this.group });
    for (let i = 0; i < PUFF_MAX; i++) {
      this.puffs.push(inst.add('sphere', { x: CX, y: 0.6, z: CZ, scale: 0.01, color: 0xd8d8d8, owner: this.group, visible: false }));
      this.puffAge.push(PUFF_LIFE + 1); this.puffSide.push(i % 2 ? 1 : -1);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#a8ffb8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('Down on the lot - smoke lost'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'burnout-king', name: 'BURNOUT KING', glyph: 'K', bg: '#14532d',
        rows: () => [
          { t: 'Smoke Bank', s: this.active ? `${Math.round(this.pot)} dollars held - ${this.banks}/6 banks - ${Math.ceil(this.timeLeft)}s` : `Hold smoke, bank before the heat - best ${this.bestPot} dollars` , c: '#2ee06a' },
          { t: 'Start a run', s: this.active ? 'Run live - hold, then bank' : `180 seconds for ${PAY.petty} dollars at -152, 94`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private load() {
    try { this.bestPot = Math.max(0, Number(JSON.parse(localStorage.getItem('havocbay-burnout-king') ?? '{}').bestPot) || 0); } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-burnout-king', JSON.stringify({ bestPot: this.bestPot })); } catch { /* private mode */ }
  }

  /** One merged mesh: stone front, green band, gold cornice, rail and kerb bay. */
  private part(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, color: number, rotY = 0) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    if (rotY) g.rotateY(rotY);
    g.translate(x, y, z);
    const n = g.attributes.position.count;
    const cols = new Float32Array(n * 3);
    _c.setHex(color);
    for (let i = 0; i < n; i++) { cols[i * 3] = _c.r; cols[i * 3 + 1] = _c.g; cols[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    parts.push(g);
  }

  private buildFront() {
    const p: THREE.BufferGeometry[] = [];
    const fx = CX - 6.2; // front face, 5 m east of the -164 road centre line
    this.part(p, 3.2, 0.35, 15, CX - 2.4, 0.18, CZ, STONE);                 // base slab
    this.part(p, 0.8, 2.2, 15, fx + 0.4, 1.1, CZ, STONE_DK);                // front wall
    this.part(p, 15.4, 0.28, 1.15, fx + 0.4, 2.34, CZ, GOLD);                // gold cornice
    this.part(p, 0.9, 0.55, 15, fx + 0.35, 1.65, CZ, GREEN);                 // green band
    for (let i = 0; i < 8; i++) this.part(p, 0.14, 1.15, 0.14, fx - 0.35, 0.58, CZ - 6.75 + i * 1.93, GOLD); // rail posts
    this.part(p, 0.12, 0.12, 15, fx - 0.35, 1.18, CZ, GOLD);                 // rail
    this.part(p, 1.6, 0.18, 1.0, CX - 3.4, 0.09, CZ - 7.6, GREEN);           // kerb bay ends
    this.part(p, 1.6, 0.18, 1.0, CX - 3.4, 0.09, CZ + 7.6, GREEN);
    this.part(p, 0.5, 0.12, 15, CX - 4.6, 0.06, CZ, GOLD);                   // kerb edge strip
    const geo = mergeGeometries(p, false);
    p.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    mesh.receiveShadow = true; mesh.castShadow = false;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    // Front lamp: pole is merged, head carries the one unique emissive material.
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.22, 0.5), this.lampMat);
    lamp.position.set(fx - 0.6, 3.15, CZ + 5.4);
    lamp.rotation.y = -Math.PI / 2;
    this.lampHead = lamp;
    this.group.add(lamp);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.14, 3.2, 0.14), mats.std({ color: 0x3a3d42, roughness: 0.5, metalness: 0.7 }));
    post.position.set(fx - 0.6, 1.6, CZ + 5.4);
    this.group.add(post);
  }

  private buildProps() {
    const fx = CX - 6.2;
    props.add(this.group, 'neon', { x: fx - 0.85, y: 1.65, z: CZ, rotY: -Math.PI / 2, text: 'SMOKE', color: 0x2ee06a });
    props.add(this.group, 'sign', { x: CX - 2.6, z: CZ + 1.0, rotY: -Math.PI / 2, text: 'SMOKE\nBANK', color: 0x2ee06a });
    props.add(this.group, 'lamp', { x: CX - 1, z: CZ + 9.2, color: 0xffd98a });
    props.add(this.group, 'floodlight', { x: CX + 3.4, z: CZ + 0.6, rotY: Math.PI, color: 0x2ee06a });
    props.add(this.group, 'cones', { x: CX - 4.2, z: CZ + 8.4, rotY: Math.PI / 2, color: 0xff7a1f });
    props.add(this.group, 'barrier', { x: CX + 4.6, z: CZ + 6.4, rotY: Math.PI / 2, color: 0xd4af37 });
  }

  private start() {
    if (this.active || this.disposed || this.game.dead) return;
    if (!charge(this.game, PAY.petty, 'smoke bank entry')) {
      this.game.hud.toast('SMOKE BANK', `${PAY.petty} dollars needed to start`);
      return;
    }
    this.active = true; this.timeLeft = DURATION;
    this.pot = 0; this.holdStreak = 0; this.banks = 0; this.slipT = 0;
    try {
      const v = this.game.spawnVehicle(CAR_KIND, new THREE.Vector3(CX, 0.9, CZ), -Math.PI / 2, 0x1e7a4a);
      v.driver = null; v.input.throttle = 0; v.input.steer = 0; v.input.handbrake = true;
      this.car = v;
    } catch { this.car = null; /* smoke still works on hold */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'burnout-king', text: 'Smoke Bank - hold to grow, bank before the heat' });
    this.game.hud.toast('SMOKE BANK', '180 seconds - hold the smoke, bank before the cops');
  }

  private clearCar() {
    const c = this.car; this.car = null;
    if (c && !c.destroyed && this.game.player.vehicle !== c) { try { this.game.removeVehicle(c); } catch { /* gone */ } }
  }

  /** One smoke second: pays more each time, costs more heat each time. */
  private tickSmoke() {
    this.holdStreak++;
    this.pot += 8 + this.holdStreak * 4;
    try { this.game.wanted.addHeat(3 + this.holdStreak); } catch { /* wanted optional */ }
    if (this.pot > this.bestPot) { this.bestPot = Math.round(this.pot); this.save(); }
    this.spawnPuff(); this.spawnPuff();
  }

  private spawnPuff() {
    for (let i = 0; i < PUFF_MAX; i++) {
      if (this.puffAge[i] <= PUFF_LIFE) continue;
      this.puffAge[i] = 0;
      this.puffs[i]?.set(CX + 2.3, 0.5, CZ + this.puffSide[i] * 0.85, 0.4);
      this.puffs[i]?.setColor(0xededed);
      this.puffs[i]?.setVisible(true);
      return;
    }
  }

  private bank() {
    if (!this.active || this.pot <= 0) return;
    const bonus = 1 + Math.min(1, this.holdStreak * 0.08); // banking late, high heat pays more
    const pay = Math.max(1, Math.round(this.pot * bonus));
    let clean = false;
    try {
      const w = this.game.wanted;
      if (w.heat >= 25) { w.heat -= 25; clean = true; w.addHeat(0); } // refresh star level
    } catch { /* wanted optional */ }
    this.game.bus.emit('cash', { amount: pay, reason: 'smoke bank' });
    this.banks++; this.totalBanks++;
    this.game.hud.toast(clean ? 'CLEAN BANK!' : 'BANKED', `+${pay} dollars${clean ? ' - 25 heat cleared' : ''}`);
    this.pot = 0; this.holdStreak = 0; this.slipT = 0;
    if (this.banks >= 6) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'smoke bank king' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'burnout-king' });
      this.game.hud.toast('SMOKE KING!', `6 banks - +${PAY.job} dollars`);
      this.stop('', true);
    } else {
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'burnout-king', text: `${this.banks}/6 banks` });
    }
  }

  stop(why = '', won = false) {
    if (!this.active) return;
    this.active = false;
    this.clearCar();
    this.pot = 0; this.holdStreak = 0;
    this.setHud('');
    if (won) return; // bank() already toasted
    if (why) this.game.hud.toast('SMOKE BANK OVER', why);
    else this.game.bus.emit('mission', { kind: 'fail', id: 'burnout-king' });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private nearPad(p: THREE.Vector3, r: number) {
    return (p.x - CX) ** 2 + (p.z - CZ) ** 2 < r * r;
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (cam.x - CX > NEAR || CX - cam.x > NEAR || cam.z - CZ > NEAR || CZ - cam.z > NEAR) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const t = this.game.time;
    this.lampMat.emissiveIntensity = this.active ? 2.2 + Math.sin(t * 7) * 1.1 : 1.1 + Math.sin(t * 2.2) * 0.3;
    // Puffs: grow, then thin as they rise.
    for (let i = 0; i < PUFF_MAX; i++) {
      if (this.puffAge[i] > PUFF_LIFE) { if (this.puffs[i]?.visible) this.puffs[i].setVisible(false); continue; }
      this.puffAge[i] += d;
      if (this.puffAge[i] >= PUFF_LIFE) { this.puffs[i]?.setVisible(false); continue; }
      const a = this.puffAge[i] / PUFF_LIFE;
      const scale = a < 0.55 ? 0.4 + a * 3.2 : 2.16 * (1 - (a - 0.55) * 0.9);
      this.puffs[i]?.set(CX + 2.3, 0.5 + this.puffAge[i] * 0.75, CZ + this.puffSide[i] * 0.85, Math.max(0.25, scale));
      this.puffs[i]?.setColor(a > 0.5 ? 0x9aa0a6 : 0xededed);
    }
    const p = this.game.player.position;
    this.blip.x = CX; this.blip.z = CZ;
    this.game.frameBlips.push(this.blip);

    if (!this.active) {
      this.ring.set(CX, 0.06, CZ, REST_R + Math.sin(t * 2) * 0.12);
      this.ring.setColor(0x2ee06a);
      if (!this.game.dead && this.nearPad(p, 7)) {
        (this.game as any).interact?.offer({
          id: 'burnout-king-start', x: CX, y: 1, z: CZ, r: 7, priority: 4, vehicleOk: true,
          label: `Start Smoke Bank - ${PAY.petty} dollars, 180 seconds`,
          act: () => this.start(),
        });
        this.setHud(`SMOKE BANK - hold to grow, bank before the heat - best ${this.bestPot} dollars`);
      } else this.setHud('');
      return;
    }

    this.timeLeft -= d;
    const ringR = REST_R + Math.min(2, this.holdStreak * 0.18);
    this.ring.set(CX, 0.06, CZ, ringR);
    this.ring.setColor(this.holdStreak >= 5 ? 0xffd23f : 0x2ee06a);

    // Slip in your own car near the pad also grows the smoke, one second at a time.
    const v = this.game.player.vehicle;
    if (v && !v.destroyed && v.slip > 0.3 && this.nearPad(v.position, 11)) {
      this.slipT += d;
      if (this.slipT >= 1) { this.slipT = 0; this.tickSmoke(); }
    } else this.slipT = Math.max(0, this.slipT - d);

    if (!this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'burnout-king-hold', x: CX, y: 1, z: CZ, r: 8, priority: 4, vehicleOk: true, hold: 1,
        label: `Hold burnout - ${Math.round(this.pot)} dollars held, heat climbing`,
        act: () => this.tickSmoke(),
      });
      if (this.pot > 0 && this.nearPad(p, 3.5)) {
        (this.game as any).interact?.offer({
          id: 'burnout-king-bank', x: CX, y: 1, z: CZ, r: 3.5, priority: 6, vehicleOk: true,
          label: `Bank ${Math.round(this.pot)} dollars - step in close`,
          act: () => this.bank(),
        });
      }
    }
    const heat = Math.floor(this.game.wanted?.heat ?? 0);
    this.setHud(`SMOKE ${Math.round(this.pot)} dollars - ${this.banks}/6 banks - ${Math.ceil(this.timeLeft)}s - heat ${heat}`);
    if (this.timeLeft <= 0) this.stop('Time up - unbanked smoke lost');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      pot: Math.round(this.pot),
      holdStreak: this.holdStreak,
      banks: this.banks,
      totalBanks: this.totalBanks,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      bestPot: this.bestPot,
      car: !!this.car,
      ringR: this.active ? REST_R + Math.min(2, this.holdStreak * 0.18) : REST_R,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearCar();
    this.setHud('');
    this.hud?.remove();
    try { this.ring.remove(); for (const h of this.puffs) h.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.lampHead.geometry.dispose();
    this.lampMat.dispose();
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.mergedGeo && m !== this.lampHead) m.geometry.dispose(); });
    delete (this.game as any).burnoutKing;
  }
}
