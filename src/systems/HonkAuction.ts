import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { keyHint } from '../ui/KeyHint';

const CX = 13, CZ = 202, NEAR = 300;
const RUN_S = 240;
const LOTS = [182, 192, 202, 212, 222];
const VALUES = [100, 110, 130, 140, 150, 170, 180, 190];
const HORN_PATH = '/assets/audio/vehicle/car_pack/Car_Horn.ogg';
const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

export class HonkAuction implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private lots: InstBatch | null = null;
  private ring: InstHandle | null = null;
  private peds: CharacterModel[] = [];
  private rival: CharacterModel | null = null;
  private blip: Blip = { x: CX, z: LOTS[0], color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: 'player' | 'rival' = 'player';
  private lotIdx = 0;
  private bid = 0;
  private value = 0;
  private target = 0;
  private lastStep = 20;
  private paid = 0;
  private timeLeft = 0;
  private rivalT = 0;
  private idleT = 0;
  private checkAcc = 0;
  private paintedLot = -1;
  private values: number[] = [];

  constructor(private game: Game) {
    (game as any).honkAuction = this;
    this.group.name = 'honk-auction';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    this.build();
    this.buildPeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop(false, 'Wiped out'); });
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'HONK BID', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: LOTS[4], rotY: -Math.PI / 2, text: 'BID', color: 0xff3d8a });
    props.add(this.group, 'lamp', { x: CX, z: 190 });
    props.add(this.group, 'lamp', { x: CX, z: 214 });
    props.add(this.group, 'crates', { x: 16, z: 224, rotY: 0.2 });
    props.add(this.group, 'cart', { x: 16, z: 190, rotY: -0.15 });
    this.lots = inst.batch('box', LOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 0.9, 1.3) });
    for (let i = 0; i < LOTS.length; i++) {
      _m.makeTranslation(CX, 0.45, LOTS[i]);
      this.lots.setMatrixAt(i, _m);
      this.lots.setColorAt(i, _c.setHex(0xffd23f));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: LOTS[0], scale: 3, color: 0x35e0ff, owner: this.group });
  }

  private buildPeds() {
    const spots: { x: number; z: number; female: boolean; kind: 'worker' | 'casual' }[] = [
      { x: CX, z: LOTS[0] + 2.5, female: false, kind: 'worker' },
      { x: 11, z: 194, female: true, kind: 'casual' },
      { x: 15, z: 202, female: false, kind: 'casual' },
      { x: 11, z: 206, female: true, kind: 'worker' },
    ];
    for (let i = 0; i < spots.length; i++) {
      const s = spots[i];
      const m = new CharacterModel(MODELS[s.female ? 'woman' : 'man']);
      m.applyLook(randomLook(s.kind, s.female, () => 0.23 + i * 0.17));
      m.object.position.set(s.x, 0, s.z);
      m.object.rotation.y = -Math.PI / 2;
      this.group.add(m.object);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.peds.push(m);
      if (i === 0) this.rival = m;
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 18; }

  private honk(x: number, z: number, vol: number) {
    _v.set(x, 1, z);
    try { this.game.bus.emit('horn', { position: _v }); } catch { /* no horn listener */ }
    try { (this.game as any).audio?.play?.(HORN_PATH, { volume: vol, position: _v }); } catch { /* audio locked */ }
  }

  start() {
    if (this.active || this.disposed) return;
    this.values = [];
    for (let i = 0; i < LOTS.length; i++) this.values.push(VALUES[Math.floor(Math.random() * VALUES.length)]);
    this.active = true;
    this.lotIdx = 0;
    this.paid = 0;
    this.timeLeft = RUN_S;
    this.checkAcc = 0;
    this.setupLot();
    this.game.bus.emit('mission', { kind: 'start', id: 'honk-auction', text: 'Bid with the horn - hit value minus 10 exactly' });
    this.game.hud.toast('HONK AUCTION', 'Short honk +20, hold honk +50. Land exactly on value minus 10');
  }

  private setupLot() {
    this.bid = 0;
    this.value = this.values[this.lotIdx] ?? 120;
    this.target = this.value - 10;
    this.lastStep = 20;
    this.phase = 'player';
    this.rivalT = 0;
    this.idleT = 0;
    this.paintedLot = -1;
    this.blip.x = CX; this.blip.z = LOTS[this.lotIdx];
    this.paintLots();
  }

  private paintLots() {
    if (!this.lots || this.paintedLot === this.lotIdx) return;
    this.paintedLot = this.lotIdx;
    for (let i = 0; i < LOTS.length; i++) {
      const col = i < this.lotIdx ? 0x3cdc5a : i === this.lotIdx ? 0x35e0ff : 0xffd23f;
      this.lots.setColorAt(i, _c.setHex(col));
    }
  }

  private advanceLot() {
    this.lotIdx++;
    if (this.lotIdx >= LOTS.length) {
      if (this.paid >= LOTS.length) {
        this.game.bus.emit('cash', { amount: PAY.gig, reason: 'honk auction gig' });
        this.stop(true, 'All 5 lots under value - gig banked');
      } else {
        this.stop(false, `Auction over - ${this.paid} of 5 lots under value`);
      }
      return;
    }
    this.setupLot();
    this.game.hud.toast(`LOT ${this.lotIdx + 1}`, `Value ${this.value} - hit ${this.target} exactly`);
  }

  private winLot(paidLot: boolean) {
    if (paidLot) {
      this.paid++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'honk auction lot under value' });
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'honk-auction' });
      this.game.hud.toast(`LOT ${this.lotIdx + 1} WON`, `Bid ${this.bid} under ${this.value} - +${PAY.job} dollars`);
      try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* audio locked */ }
    } else {
      this.game.hud.toast(`LOT ${this.lotIdx + 1} WON`, `Bid ${this.bid} - paid full price, no bonus`);
    }
    this.advanceLot();
  }

  private junkLot() {
    const over = this.bid - this.value;
    this.game.bus.emit('cash', { amount: -this.bid, reason: 'junk lot' });
    if (over >= 50) {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('JUNK - OVERBID', `Bid ${this.bid} over ${this.value} - minus 10 seconds`);
    } else {
      this.game.hud.toast('JUNK', `Bid ${this.bid} over ${this.value} - junk lot`);
    }
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 }); } catch { /* audio locked */ }
    this.advanceLot();
  }

  private rivalTakesLot() {
    this.game.hud.toast('RIVAL TOOK IT', `Rival hit ${this.target} first`);
    this.advanceLot();
  }

  private playerBid(step: number) {
    if (!this.active || this.phase !== 'player') return;
    this.bid += step;
    this.lastStep = step;
    this.idleT = 0;
    this.honk(CX, LOTS[this.lotIdx], step === 50 ? 0.7 : 0.45);
    if (this.bid === this.target) { this.winLot(true); return; }
    if (this.bid === this.value) { this.winLot(false); return; }
    if (this.bid > this.value) { this.junkLot(); return; }
    this.phase = 'rival';
    this.rivalT = 1.2;
  }

  private rivalBid() {
    if (!this.active || this.bid >= this.target) return;
    let step = 0;
    if (this.bid + 20 === this.target || this.bid + 50 === this.target) {
      step = this.bid + 20 === this.target ? 20 : 50;
      this.bid += step;
      this.honk(CX, LOTS[this.lotIdx], 0.35);
      this.rivalTakesLot();
      return;
    }
    if (this.bid + 50 === this.target - 10) step = 50;
    else if (this.bid + 20 <= this.target - 20) step = 20;
    else if (this.bid + 50 <= this.target - 20) step = 50;
    if (step === 0) { this.phase = 'player'; return; }
    this.bid += step;
    this.honk(CX, LOTS[this.lotIdx], 0.35);
    this.phase = 'player';
    this.idleT = 0;
  }

  stop(ok = false, reason = '') {
    if (!this.active) return;
    this.active = false;
    this.phase = 'player';
    this.setHud('');
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'honk-auction', text: reason || 'Honk auction ended' });
    if (ok) this.game.hud.toast('HONK AUCTION', reason || 'Gig banked');
  }
  cancel() { this.stop(false, 'Auction cancelled'); }
  abort() { this.stop(false, 'Auction aborted'); }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (dx * dx + dz * dz < 140 * 140) {
      for (const m of this.peds) m.update(d);
      if (this.rival) {
        const tz = this.active ? LOTS[this.lotIdx] + 2.5 : CZ + 2.5;
        const rp = this.rival.object.position;
        if (Math.abs(rp.z - tz) > 0.1) rp.z += Math.sign(tz - rp.z) * Math.min(2.2 * d, Math.abs(tz - rp.z));
      }
    }
    const p = this.game.player.position;
    if (!this.active) {
      const nearStart = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 100;
      this.setHud(nearStart && this.open() && !this.game.player.vehicle ? `HONK AUCTION - ${keyHint()} to start` : '');
      if (nearStart && !this.game.dead && !this.game.player.vehicle) {
        if (this.open()) {
          (this.game as any).interact?.offer({
            id: 'honk-auction-start', x: CX, y: 1, z: CZ, r: 10, priority: 3,
            label: `Start HONK AUCTION - 5 lots, ${PAY.job} dollars under value, ${PAY.gig} dollars gig`,
            act: () => this.start(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'honk-auction-closed', x: CX, y: 1, z: CZ, r: 10, priority: 3,
            label: 'Honk Auction closed - opens 10:00', act: () => this.game.hud.toast('CLOSED', 'Honk Auction runs 10:00-18:00'),
          });
        }
      }
      if (this.open()) { this.blip.x = CX; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
      return;
    }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.stop(false, 'Time up'); return; }
    this.ring?.set(CX, 0.06, LOTS[this.lotIdx], 3 + Math.sin(this.game.time * 4) * 0.3);
    this.paintLots();
    this.game.frameBlips.push(this.blip);
    if (this.phase === 'rival') {
      this.rivalT -= d;
      if (this.rivalT <= 0) this.rivalBid();
    }
    this.checkAcc += d;
    if (this.checkAcc >= 1) {
      this.checkAcc = 0;
      if (this.phase === 'player') {
        this.idleT++;
        if (this.idleT >= 12) { this.idleT = 0; this.rivalBid(); }
      }
    }
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - LOTS[this.lotIdx]) ** 2 < 25) {
      (this.game as any).interact?.offer({
        id: 'honk-auction-short', x: CX, y: 1, z: LOTS[this.lotIdx], r: 5, priority: 5,
        label: `Short honk +20 - bid ${this.bid + 20} of ${this.value} (hit ${this.target})`,
        act: () => this.playerBid(20),
      });
      (this.game as any).interact?.offer({
        id: 'honk-auction-hold', x: CX, y: 1, z: LOTS[this.lotIdx], r: 5, priority: 5, hold: 1,
        label: `Hold honk +50 - bid ${this.bid + 50} of ${this.value} (hit ${this.target})`,
        act: () => this.playerBid(50),
      });
    }
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60), ss = Math.floor(Math.max(0, this.timeLeft) % 60);
    const state = this.phase === 'rival' ? 'rival bidding...' : `your bid - hit ${this.target}`;
    this.setHud(`HONK ${this.lotIdx + 1}/5 bid ${this.bid}/${this.value} ${state} - ${this.paid} paid - ${mm}:${String(ss).padStart(2, '0')}`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  busy(): boolean { return this.active; }

  debug() {
    const peds = (this.game as any).pedestrians?.peds;
    return {
      active: this.active, visible: this.group.visible, lot: this.lotIdx + 1, bid: this.bid,
      value: this.value, target: this.target, paid: this.paid, phase: this.phase,
      timeLeft: Math.ceil(this.timeLeft), open: this.open(),
      cash: this.game.player.cash ?? 0, localPeds: this.peds.length,
      cityPeds: Array.isArray(peds) ? peds.length : 0,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    for (const m of this.peds) this.group.remove(m.object);
    this.peds.length = 0;
    this.rival = null;
    this.lots?.dispose();
    this.lots = null;
    this.ring?.remove();
    this.ring = null;
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).honkAuction;
  }
}
