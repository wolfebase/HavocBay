import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { Getaway } from './Getaway';

const CX = 24, CZ = -464;
const NEAR = 300;
const OPEN_H = 14, CLOSE_H = 20;
const DURATION = 240;
const LOT_TIME = 32;
const HOLD_S = 1.5;

interface LotDef { x: number; z: number; name: string; color: number; rival: number; bid: number }
const LOTS: LotDef[] = [
  { x: CX - 9, z: CZ - 3, name: 'Brass grandfather clock', color: 0xc9a227, rival: 55, bid: 90 },
  { x: CX - 3, z: CZ - 3, name: 'Vintage racing poster set', color: 0x22d3ee, rival: 70, bid: 115 },
  { x: CX + 3, z: CZ - 3, name: 'Estate piano stool', color: 0xb388ff, rival: 85, bid: 140 },
  { x: CX + 9, z: CZ - 3, name: 'Signed surfboard', color: 0x3cdc5a, rival: 100, bid: 165 },
];

export class EstateAuctionSnatch implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private disposed = false;
  private geos: THREE.BufferGeometry[] = [];
  private signMat = mats.unique({ color: 0x241a08, emissive: 0xffc23f, emissiveIntensity: 1 });
  private lots: InstBatch;
  private ring: ReturnType<typeof inst.add>;
  private beam: ReturnType<typeof inst.add>;
  private ped: CharacterModel;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffc23f', size: 10 };
  private active = false;
  private idx = 0;
  private endsAt = 0;
  private lotEndsAt = 0;
  private earned = 0;
  private won = 0;
  private lost = 0;
  private nextAt = 0;
  private best = 0;
  private dummy = new THREE.Matrix4();
  private col = new THREE.Color();
  private rivalTarget = new THREE.Vector3();
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[71, -382, "the tailor's hatch"], [175, -438, 'the ice cellar']], 100, 'silver');
    (game as any).estateAuctionSnatch = this;
    this.group.name = 'estate-auction-snatch';
    game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.lots = inst.batch('box', LOTS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 0.9, 2.4) });
    for (let i = 0; i < LOTS.length; i++) {
      this.dummy.makeRotationY(0);
      this.dummy.setPosition(LOTS[i].x, 0.45, LOTS[i].z);
      this.lots.setMatrixAt(i, this.dummy);
      this.lots.setColorAt(i, this.col.setHex(LOTS[i].color));
    }
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 2, scale: 13, color: 0xffc23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.6, sy: 22, sz: 1.6, color: 0xffc23f, owner: this.group });
    this.beam.setVisible(false);
    this.ped = new CharacterModel(MODELS.man);
    this.ped.applyLook(randomLook('business', false, () => 0.35));
    this.ped.object.position.set(CX + 12, 0, CZ + 3);
    this.ped.object.visible = false;
    this.ped.whenReady.then(() => this.ped.play('idle', 0)).catch(() => {});
    this.group.add(this.ped.object);
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe6a3;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'estate-auction', name: 'ESTATE AUCTION', glyph: 'G', bg: '#5a4410',
          rows: () => [
            { t: 'Estate Auction Snatch', s: this.active ? `Lot ${Math.min(this.idx + 1, LOTS.length)}/${LOTS.length} - ${Math.max(0, Math.ceil(this.endsAt - this.game.time))}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 at ${CX}, ${CZ}`, c: '#ffc23f' },
            { t: this.active ? `Outbid the rival - lot ${this.idx + 1}` : 'Start the 4-lot auction', s: this.active ? `${this.won} won, ${this.lost} lost, earned ${this.earned} dollars` : `4 lots, ${PAY.petty} dollars per win, ${PAY.big} dollars on finish`, act: () => this.start() },
          ],
        });
      } catch { /* phone app optional */ }
    }
  }

  busy(): boolean { return this.active || this.getaway.on; }

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-estate-auction') ?? '{}').best) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-estate-auction', JSON.stringify({ best: this.best })); } catch { /* private */ } }

  private build() {
    const parts: { g: THREE.BufferGeometry; c: number }[] = [];
    const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number, c: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed();
      g.translate(x, y, z); parts.push({ g, c });
    };
    for (const px of [CX - 12, CX - 4, CX + 4, CX + 12]) {
      box(px, 2.1, CZ - 8, 0.3, 4.2, 0.3, 0x8a6238);
      box(px, 2.1, CZ + 6, 0.3, 4.2, 0.3, 0x8a6238);
    }
    box(CX, 4.3, CZ - 1, 26, 0.25, 15.5, 0x7a3a1a);
    box(CX, 0.25, CZ - 1, 26, 0.5, 15.5, 0x2c3440);
    box(CX, 0.55, CZ + 4.5, 4, 1.1, 1.4, 0x8a6238);
    box(CX, 1.2, CZ + 4.5, 4.4, 0.12, 1.6, 0x6a4a2a);
    for (let i = 0; i < LOTS.length; i++) box(LOTS[i].x, 1.25, LOTS[i].z, 1.4, 0.7, 1.4, LOTS[i].color);
    box(CX - 12, 0.25, CZ + 6, 2, 0.5, 2, 0xffc23f);
    box(CX + 12, 0.25, CZ + 6, 2, 0.5, 2, 0xffc23f);
    const geos: THREE.BufferGeometry[] = [];
    for (const { g, c } of parts) {
      const col = new THREE.Color(c);
      const n = g.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = col.r; arr[i * 3 + 1] = col.g; arr[i * 3 + 2] = col.b; }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      geos.push(g); this.geos.push(g);
    }
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose()); this.geos.length = 0;
    if (merged) {
      this.geos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(11, 0.85, 0.18), this.signMat);
    sign.position.set(CX, 3.4, CZ - 7.8); sign.castShadow = false;
    this.group.add(sign); this.geos.push(sign.geometry);
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private otherAuctionBusy(): boolean {
    try {
      const a = this.game.feature('UndergroundCarAuction') as any;
      const b = this.game.feature('FishMarketAuctioneer') as any;
      return a?.busy?.() === true || b?.busy?.() === true;
    } catch { return false; }
  }

  private start() {
    if (this.disposed || this.active) return;
    if (!this.openNow()) { this.game.hud.toast('AUCTION CLOSED', `Estate auction runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.time < this.nextAt) { this.game.hud.toast('AUCTION', 'Next auction goes up in a moment'); return; }
    if (this.otherAuctionBusy()) { this.game.hud.toast('AUCTION BUSY', 'Another auction is running right now'); return; }
    this.active = true; this.idx = 0; this.earned = 0; this.won = 0; this.lost = 0;
    this.endsAt = this.game.time + DURATION;
    this.resetLotColors();
    this.beginLot();
    this.ped.object.visible = true;
    this.beam.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'estate-auction-snatch', text: 'Outbid the rival on 4 estate lots, then get away' });
    this.game.bus.emit('toast', { big: 'AUCTION LIVE', small: `4 minutes - hold ${HOLD_S} s at each lot to outbid the rival, ${PAY.petty} dollars per win` });
    this.playSound();
  }

  private resetLotColors() {
    for (let i = 0; i < LOTS.length; i++) this.lots.setColorAt(i, this.col.setHex(LOTS[i].color));
  }

  private startGetaway() {
    if (this.getaway.on) return;
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.setHud('');
    this.ped.object.visible = false;
    this.getaway.start(() => this.finish(true), () => this.finish(false));
  }

  private beginLot() {
    if (this.idx >= LOTS.length) { this.startGetaway(); return; }
    this.lotEndsAt = this.game.time + LOT_TIME;
    const lot = LOTS[this.idx];
    this.beam.set(lot.x, 0, lot.z, 1.6);
    this.blip.x = lot.x; this.blip.z = lot.z;
    this.rivalTarget.set(lot.x + 3.2, 0, lot.z + 2.2);
  }

  private outbid() {
    if (!this.active || this.idx >= LOTS.length) return;
    if (this.game.time >= this.lotEndsAt) return;
    const i = this.idx, lot = LOTS[i];
    this.won++;
    const wanted = this.game.wanted.level > 0;
    const bonus = wanted ? Math.round(PAY.petty * 0.25) : 0;
    const pay = PAY.petty + bonus;
    this.earned += pay;
    this.lots.setColorAt(i, this.col.setHex(0x3cdc5a));
    this.game.bus.emit('cash', { amount: pay, reason: `estate auction win: ${lot.name}` });
    if (wanted) {
      this.game.wanted.addHeat(25);
      this.game.bus.emit('toast', { big: 'FENCED LOUD', small: `${lot.name} - +${pay} dollars (wanted +25% premium) but +25 heat` });
    } else {
      this.game.bus.emit('toast', { big: 'OUTBID', small: `${lot.name} - you ${lot.bid} vs rival ${lot.rival} - +${pay} dollars (${this.won} won)` });
    }
    this.playSound();
    this.idx++;
    if (this.idx < LOTS.length) this.beginLot(); else this.startGetaway();
  }

  private loseLot() {
    const i = this.idx;
    if (i >= LOTS.length) return;
    this.lost++;
    const half = this.won > 0 ? Math.round(PAY.petty / 2) : 0; // who never bids gets no salvage
    this.earned += half;
    this.lots.setColorAt(i, this.col.setHex(0xcc3333));
    if (half) this.game.bus.emit('cash', { amount: half, reason: `estate auction lost: ${LOTS[i].name} (half lot)` });
    this.game.bus.emit('toast', { big: 'RIVAL TAKES IT', small: `${LOTS[i].name} - rival outbid you${half ? ` - salvage +${half} dollars` : ''}` });
    this.idx++;
    if (this.idx < LOTS.length) this.beginLot(); else this.startGetaway();
  }

  private finish(completed: boolean) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.nextAt = this.game.time + 15;
    this.ped.object.visible = false;
    this.beam.setVisible(false);
    this.setHud('');
    if (completed && this.won >= 2) {
      if (this.won > this.best) { this.best = this.won; this.save(); }
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'estate auction finish bonus' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'estate-auction-snatch' });
      this.game.bus.emit('toast', { big: 'AUCTION BANKED', small: `${this.won} of ${LOTS.length} lots - +${PAY.big} dollars finish bonus (lots earned ${this.earned})` });
      this.playSound();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'estate-auction-snatch' });
      this.game.bus.emit('toast', { big: completed ? 'GAVEL DOWN' : 'TIME UP', small: completed ? `${this.won} of ${LOTS.length} won - need 2 wins for the big finish payout` : `${this.won} won, ${this.lost} lost, no finish bonus` });
    }
  }

  private playSound() {
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.signMat.emissiveIntensity = this.openNow() ? 1.1 + Math.sin(this.game.time * 3) * 0.4 : 0.15;
    if (!this.openNow() && !this.active) {
      this.ring.setColor(0x555f6a);
      this.setHud(`ESTATE AUCTION - closed, back ${OPEN_H}:00-${CLOSE_H}:00`);
      return;
    }
    if (this.active) {
      if (this.game.time >= this.endsAt) { this.finish(false); return; }
      const lot = LOTS[Math.min(this.idx, LOTS.length - 1)];
      if (this.game.time >= this.lotEndsAt) { this.loseLot(); if (!this.active) return; }
      const left = Math.max(0, Math.ceil(this.endsAt - this.game.time));
      const lotLeft = Math.max(0, Math.ceil(this.lotEndsAt - this.game.time));
      this.setHud(`ESTATE AUCTION - lot ${Math.min(this.idx + 1, LOTS.length)}/${LOTS.length} ${lot.name} - rival ${lot.rival}, your ${lot.bid} - ${lotLeft}s to outbid, ${left}s left - won ${this.won}, earned ${this.earned} dollars`);
      this.ring.setColor(lotLeft <= 8 ? 0xff4444 : 0xffc23f);
      this.ring.set(CX + 2, 0.06, CZ - 1, 13 + Math.sin(this.game.time * 3) * 0.3);
      this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.player.vehicle && !this.game.dead && (p.x - lot.x) ** 2 + (p.z - lot.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: 'estate-auction-outbid', x: lot.x, y: 1, z: lot.z, r: 4, priority: 5, hold: HOLD_S,
          label: `Outbid rival - ${lot.name} (${PAY.petty} dollars${this.game.wanted.level > 0 ? ' +25% fenced' : ''})`,
          act: () => this.outbid(),
        });
      }
      const o = this.ped.object;
      const moving = o.position.distanceTo(this.rivalTarget) > 0.4;
      o.position.x += (this.rivalTarget.x - o.position.x) * Math.min(1, dt * 1.8);
      o.position.z += (this.rivalTarget.z - o.position.z) * Math.min(1, dt * 1.8);
      o.rotation.y = Math.atan2(p.x - o.position.x, p.z - o.position.z);
      if (Math.abs(dx) < 130 && Math.abs(dz) < 130) {
        try { this.ped.play(moving ? 'walk' : 'idle', 0.15); } catch { /* clip missing */ }
        this.ped.update(dt);
      }
      return;
    }
    this.ring.setColor(0xffc23f);
    this.setHud(this.game.time >= this.nextAt ? 'ESTATE AUCTION OPEN - 4 lots, rival bidding' : 'ESTATE AUCTION - next round in a moment');
    if (this.game.time >= this.nextAt && !this.game.player.vehicle && !this.game.dead) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'estate-auction-start', x: CX, y: 1, z: CZ + 2, r: 6, priority: 3,
          label: `Start estate auction - 4 lots, ${PAY.big} dollars on finish, then get away`,
          act: () => this.start(),
        });
      }
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.openNow(),
      lot: this.idx, won: this.won, lost: this.lost, earned: this.earned,
      left: this.active ? Math.max(0, Math.ceil(this.endsAt - this.game.time)) : 0, best: this.best,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.lots.dispose();
    this.ring.remove();
    this.beam.remove();
    if (this.ped.object.parent) this.ped.object.parent.remove(this.ped.object);
    this.signMat.dispose();
    for (const g of this.geos) g.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).estateAuctionSnatch;
  }
}
