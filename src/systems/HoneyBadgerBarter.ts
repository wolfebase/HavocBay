// clearing: 24
/**
 * S2648 Honey Badger Barter - trade sweet, keep your fingers.
 * Flat forest plot at (840, -2310), ground y 50.5, open 09:00-18:00.
 * Pay a petty entry at the hive stall, then haggle with the badger ped
 * over 4 minutes: his ask drifts up as he gets angry, so talk sweet
 * (or pushy, and pay for it). Hold at the stall to buy a honey pot.
 * Four pots under 120 dollars each pays PAY.job, under 100 each pays
 * PAY.score. Grab at the hive and he charges: PAY.petty gone, haggle over.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from '../systems/Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHintCap } from '../ui/KeyHint';

const CX = 840, CZ = -2310;
const GY = 50.5;
const NEAR = 300;
const OPEN_H = 9, CLOSE_H = 18;
const RUN_S = 240;
const START_R = 4;
const BUY_R = 3.6;
const HIVE_R = 2.6;
const N_POTS = 4;
const ASK_START = 135;
const ASK_MIN = 78;
const ASK_MAX = 220;
const KEY = 'havocbay-honey-badger-barter';
const STALL_X = CX - 4, STALL_Z = CZ + 3;
const HIVE_X = CX + 6, HIVE_Z = CZ - 6;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  return g.setAttribute('color', new THREE.BufferAttribute(a, 3));
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number) { return tint(flat(new THREE.BoxGeometry(w, h, d)), hex); }
function cyl(rt: number, rb: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) { return tint(flat(new THREE.CylinderGeometry(rt, rb, h, seg)), hex); }
function cone(r: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) { return tint(flat(new THREE.ConeGeometry(r, h, seg)), hex); }
function sph(r: number, x: number, y: number, z: number, hex: number) { return tint(flat(new THREE.SphereGeometry(r, 10, 8)), hex); }

export class HoneyBadgerBarter implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();
  private pots!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private geos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#f2a81d', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private timeLeft = 0;
  private ask = ASK_START;
  private anger = 0;
  private bought = 0;
  private spent = 0;
  private priceAcc = 0;
  private haggling = false;
  private disposed = false;
  private bestTotal = 0;
  private ped: CharacterModel | null = null;
  private pedX = CX - 7; private pedZ = CZ + 3; private pedYaw = Math.PI / 2;
  private homeX = CX - 7; private homeZ = CZ + 3;
  private chargeT = 0; private chargeCd = 0; private chargeTx = 0; private chargeTz = 0;

  constructor(private game: Game) {
    (game as any).honeyBadgerBarter = this;
    this.group.name = 'honey-badger-barter';
    this.build();
    game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: STALL_X, y: GY + 0.06, z: STALL_Z, scale: 3, color: 0xf2a81d, owner: this.group });
    this.pots = inst.batch('sphere', N_POTS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.34, 0.42, 0.34), color: 0xf2a81d });
    this.refreshPots();
    this.makePed();
    try { this.bestTotal = Number(localStorage.getItem(KEY)) || 0; } catch { /* first run */ }
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active' || this.haggling; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible, open: this.hoursOpen(),
      ask: this.ask, anger: this.anger, bought: this.bought, spent: this.spent,
      timeLeft: Math.ceil(this.timeLeft), ped: !!this.ped, bestTotal: this.bestTotal,
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    parts.push(box(38, 0.08, 26, CX, GY + 0.03, CZ, 0x7a6a42));
    parts.push(box(12, 0.14, 3.4, CX - 4, GY + 0.9, CZ + 3, 0x8a5a2a));
    // Hive: stacked log combs on a dead tree, behind the stall.
    parts.push(cyl(0.35, 0.5, 4.2, HIVE_X, GY + 2.1, HIVE_Z, 0x6b4a2c, 9));
    parts.push(cyl(0.85, 0.95, 0.7, HIVE_X, GY + 4.4, HIVE_Z, 0xd9a441, 12));
    parts.push(cyl(0.75, 0.85, 0.7, HIVE_X, GY + 5.05, HIVE_Z, 0xf2c14e, 12));
    parts.push(cyl(0.6, 0.72, 0.7, HIVE_X, GY + 5.7, HIVE_Z, 0xd9a441, 12));
    parts.push(cyl(0.42, 0.58, 0.6, HIVE_X, GY + 6.3, HIVE_Z, 0xf2c14e, 12));
    parts.push(sph(0.3, HIVE_X - 0.9, GY + 4.2, HIVE_Z + 0.4, 0xf2a81d));
    parts.push(sph(0.24, HIVE_X + 0.9, GY + 4.9, HIVE_Z - 0.3, 0xf2a81d));
    parts.push(sph(0.22, HIVE_X - 0.2, GY + 5.6, HIVE_Z + 0.8, 0xffd23f));
    // A few edge trees and a flower patch so the plot reads as forest clearing.
    for (let i = 0; i < 8; i++) {
      const x = CX - 20 + i * 5.6, z = CZ - 13 + (i % 2) * 26;
      parts.push(cyl(0.24, 0.36, 3.6, x, GY + 1.8, z, 0x6b4a2c));
      parts.push(cone(2.1, 4.6, x, GY + 5.0, z, 0x2f6b2e));
      parts.push(cone(1.4, 3.2, x, GY + 7.0, z, 0x3a7d36));
    }
    for (let i = 0; i < 6; i++) parts.push(sph(0.18, CX - 12 + i * 4.4, GY + 0.25, CZ + 9, i % 2 ? 0xffd23f : 0xff6f9f));
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    props.add(this.group, 'stall', { x: STALL_X, y: GY, z: STALL_Z, rotY: 0.15, text: 'HONEY\nBADGER', color: 0xf2a81d });
    props.add(this.group, 'lamp', { x: CX + 4, y: GY, z: CZ + 8, color: 0xf2a81d });
    props.add(this.group, 'floodlight', { x: CX - 11, y: GY, z: CZ - 9, rotY: 0.7, color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 10, y: GY, z: CZ + 8, rotY: -0.3, color: 0xf2a81d });
  }

  private makePed() {
    try {
      const m = new CharacterModel(MODELS.man, null, 1.05);
      m.applyLook(randomLook('worker', false, () => 0.42));
      m.setTint(0x8a8078);
      this.ped = m;
      m.object.position.set(this.homeX, GY, this.homeZ);
      m.object.rotation.y = this.pedYaw;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
    } catch { /* ped is decoration */ }
  }

  private refreshPots() {
    if (!this.pots) return;
    for (let i = 0; i < N_POTS; i++) {
      _m.makeTranslation(STALL_X - 1.35 + i * 0.9, GY + 1.05, STALL_Z + 0.4);
      this.pots.setMatrixAt(i, _m);
      _c.setHex(0xf2a81d);
      this.pots.setColorAt(i, _c);
      this.pots.handles[i].setVisible(i >= this.bought);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private async startAtStall() {
    if (this.state === 'active' || this.haggling) return;
    if (!this.hoursOpen()) { this.game.hud.toast('STALL CLOSED', `Honey Badger runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!charge(this.game, PAY.petty, 'honey badger entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`); return;
    }
    this.haggling = true;
    const pick = await this.sayIntro().catch(() => undefined);
    this.haggling = false;
    if (this.disposed || pick !== 'deal') return;
    this.beginRun();
  }

  private async sayIntro(): Promise<string | undefined> {
    const dlg = (this.game as any).dialogue;
    if (!dlg?.play) return 'deal';
    return dlg.play([
      { who: 'Badger', text: 'Sweetest honey in the bay. Mine. Yours for a price - and my price moves when I get grumpy.' },
      { who: 'player', text: 'Deal me in.', choice: [
        { label: 'Haggle for four pots', value: 'deal' },
        { label: 'Not today', value: 'no' },
      ] },
    ]);
  }

  /** On-air test entry: begin a run with no entry charge. */
  start() { if (this.state !== 'active' && !this.haggling) this.beginRun(); }

  private beginRun() {
    if (this.state === 'active') return;
    this.state = 'active';
    this.timeLeft = RUN_S;
    this.ask = ASK_START; this.anger = 0;
    this.bought = 0; this.spent = 0;
    this.priceAcc = 0; this.chargeCd = 0; this.chargeT = 0;
    this.refreshPots();
    this.game.bus.emit('mission', { kind: 'start', id: 'honey-badger-barter', text: 'Haggle, then buy 4 honey pots - mind the badger' });
    this.game.hud.toast('HONEY BADGER', `Ask ${this.ask} dollars a pot - haggle before you buy`);
    this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  private stop() { this.finish(false); }

  private say(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private async haggle() {
    if (this.state !== 'active' || this.haggling) return;
    const dlg = (this.game as any).dialogue;
    if (!dlg?.play) { this.anger = Math.min(3, this.anger + 1); this.ask = Math.min(ASK_MAX, this.ask + 4); return; }
    this.haggling = true;
    while (!this.disposed && this.state === 'active') {
      const pick = await dlg.play([
        { who: 'Badger', text: `Pot is ${this.ask} dollars. ${this.anger >= 2 ? 'You are getting on my last nerve.' : 'Talk sweet, keep your fingers.'}` },
        { who: 'player', text: 'Make it worth my while.', choice: [
          { label: 'Sweet-talk him down', value: 'sweet' },
          { label: 'Haggle politely', value: 'polite' },
          { label: 'Push hard for a price', value: 'pushy' },
          { label: 'Buy at the current ask', value: 'done' },
        ] },
      ]).catch(() => undefined);
      if (this.disposed || this.state !== 'active') break;
      if (pick === 'done' || pick === undefined) break;
      if (pick === 'sweet') { this.ask = Math.max(ASK_MIN, this.ask - 6); this.anger = Math.max(0, this.anger - 1); }
      else if (pick === 'polite') { this.ask = Math.max(ASK_MIN, this.ask - 12); this.anger = Math.min(3, this.anger + 1); }
      else if (pick === 'pushy') { this.ask = Math.max(ASK_MIN, this.ask - 22); this.anger = Math.min(3, this.anger + 2); }
      else break;
      this.game.hud.toast('BARGAINING', `Ask ${this.ask} dollars - anger ${this.anger}/3`);
      this.say('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.35);
    }
    this.haggling = false;
  }

  private buyPot() {
    if (this.state !== 'active' || this.bought >= N_POTS) return;
    if (!charge(this.game, this.ask, 'honey pot')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${this.ask} dollars needed for a pot`); return;
    }
    this.bought++; this.spent += this.ask;
    this.refreshPots();
    this.game.hud.toast(`POT ${this.bought}/4`, `${this.ask} dollars - ask stays ${this.ask} dollars`);
    this.say('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
    if (this.bought >= N_POTS) this.finish(true);
  }

  private triggerCharge(kind: string) {
    if (this.state !== 'active' || this.chargeCd > 0 || this.chargeT > 0) return;
    this.chargeCd = 8;
    this.chargeT = 1.4;
    const p = this.game.player.position;
    this.chargeTx = p.x; this.chargeTz = p.z;
    const lost = takeUpTo(this.game, PAY.petty, 'badger charge');
    try { this.game.wanted.addHeat(20); } catch { /* wanted optional */ }
    this.game.bus.emit('crime', { kind: 'badger-charge', heat: 20, position: p.clone() });
    this.game.hud.toast('BADGER CHARGE!', `${kind === 'grab' ? 'Grabbed the hive' : 'Too close'} - -${lost} dollars, haggle over`);
    this.say('/assets/audio/kenney-impact-sounds/hit_001.ogg', 0.6);
    this.finish(false);
  }

  private finish(ok: boolean) {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.setHud('');
    if (ok) {
      const avg = this.spent / N_POTS;
      if (this.spent < this.bestTotal || this.bestTotal === 0) {
        this.bestTotal = this.spent;
        try { localStorage.setItem(KEY, String(this.bestTotal)); } catch { /* private mode */ }
      }
      if (avg < 100) {
        this.game.bus.emit('cash', { amount: PAY.score, reason: 'four pots under 100 dollars' });
        this.game.hud.toast('SWEET DEAL', `Four pots for ${this.spent} dollars - +${PAY.score} dollars`);
      } else if (avg < 120) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'four pots under 120 dollars' });
        this.game.hud.toast('GOOD HAGGLE', `Four pots for ${this.spent} dollars - +${PAY.job} dollars`);
      } else {
        this.game.hud.toast('SOUR DEAL', `Four pots for ${this.spent} dollars - haggle harder next time`);
      }
      this.game.bus.emit('mission', { kind: 'pass', id: 'honey-badger-barter' });
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'honey-badger-barter' });
    }
  }

  private stepPed(d: number) {
    const m = this.ped; if (!m) return;
    let tx = this.homeX, tz = this.homeZ, speed = 0.8;
    if (this.chargeT > 0) {
      this.chargeT -= d;
      tx = this.chargeTx; tz = this.chargeTz; speed = 7;
      if (this.chargeT <= 0) { tx = this.homeX; tz = this.homeZ; speed = 3; }
    } else if (this.state === 'active') {
      tx = this.homeX + Math.sin(this.game.time * 0.4) * 2.2; tz = this.homeZ + Math.cos(this.game.time * 0.3) * 1.2; speed = 1.1;
    } else {
      tx = this.homeX + Math.sin(this.game.time * 0.22) * 3; tz = this.homeZ + Math.cos(this.game.time * 0.17) * 2; speed = 0.9;
    }
    const dx = tx - this.pedX, dz = tz - this.pedZ, dist = Math.hypot(dx, dz);
    if (dist > 0.2) {
      this.pedYaw = Math.atan2(dx, dz);
      const step = Math.min(dist, speed * d);
      this.pedX += (dx / dist) * step; this.pedZ += (dz / dist) * step;
      try { m.locomote(speed); } catch { /* not ready yet */ }
    } else {
      try { m.play('idle', 0.25); } catch { /* not ready yet */ }
    }
    m.object.position.set(this.pedX, GY, this.pedZ);
    m.object.rotation.y = this.pedYaw;
    m.update(d);
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player.position;
    const open = this.hoursOpen();
    const interact = (this.game as any).interact;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.state === 'idle' && !this.haggling && onFoot && open) {
      if ((p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < START_R * START_R) {
        interact?.offer({
          id: 'honey-badger-entry', x: STALL_X, y: GY + 1, z: STALL_Z, r: START_R, priority: 4, hold: 1,
          label: `Honey Badger - ${PAY.petty} dollars entry`,
          act: () => { void this.startAtStall(); },
        });
        this.setHud(`Honey Badger: ${keyHintCap()} at the stall - haggle for honey`);
      } else this.setHud('');
    } else if (this.state !== 'active' && !this.haggling) {
      this.setHud(onFoot && !open && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 196 ? `Honey Badger opens ${OPEN_H}:00 - ${CLOSE_H}:00` : '');
    }

    if (this.state === 'active') {
      this.timeLeft -= d;
      this.chargeCd -= d;
      if (this.timeLeft <= 0) this.finish(false);
      else {
        // 1 Hz price check: anger pushes the ask up, calm lets it ease down.
        this.priceAcc += d;
        if (this.priceAcc >= 1) {
          this.priceAcc = 0;
          if (this.anger >= 2) this.ask = Math.min(ASK_MAX, this.ask + 3);
          else if (this.anger === 0 && this.bought === 0) this.ask = Math.max(ASK_MIN, this.ask - 1);
        }
        if (onFoot) {
          if ((p.x - this.pedX) ** 2 + (p.z - this.pedZ) ** 2 < BUY_R * BUY_R) {
            interact?.offer({
              id: 'honey-badger-haggle', x: this.pedX, y: GY + 1, z: this.pedZ, r: BUY_R, priority: 5,
              label: `Haggle - ask ${this.ask} dollars`,
              act: () => { void this.haggle(); },
            });
          }
          if ((p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < BUY_R * BUY_R) {
            if (this.bought < N_POTS) {
              interact?.offer({
                id: 'honey-badger-buy', x: STALL_X, y: GY + 1, z: STALL_Z, r: BUY_R, priority: 6, hold: 1.5,
                label: `Hold to buy a pot - ${this.ask} dollars (${this.bought}/4)`,
                act: () => this.buyPot(),
              });
            }
          }
          if ((p.x - HIVE_X) ** 2 + (p.z - HIVE_Z) ** 2 < HIVE_R * HIVE_R) {
            interact?.offer({
              id: 'honey-badger-grab', x: HIVE_X, y: GY + 1, z: HIVE_Z, r: HIVE_R, priority: 8,
              label: 'Grab at the hive (bad idea)',
              act: () => this.triggerCharge('grab'),
            });
          }
        }
        this.setHud(`Honey ${this.bought}/4 - ask ${this.ask} dollars, anger ${this.anger}/3 - ${Math.ceil(this.timeLeft)} s`);
        this.game.frameBlips.push(this.blip);
      }
    }
    this.stepPed(d);
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.pots?.dispose();
    this.ring?.remove();
    if (this.ped) { this.group.remove(this.ped.object); this.ped = null; }
    this.hud?.remove();
    delete (this.game as any).honeyBadgerBarter;
  }
}
