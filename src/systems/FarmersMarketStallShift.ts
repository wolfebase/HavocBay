/**
 * S833 [B1] - Farmers Market Stall Shift: weigh, shout, sell the day.
 * Market at (-204, -176), 08:00-14:00. An interact.offer starts a
 * 4-minute shift: 5 blipped stall spots in order, hold 1 s to sell at each
 * (+PAY.petty; a regular, 20%, pays double). A bargain hunter (35% per spot,
 * guaranteed once) haggles after the first sell hold - hold 1 s more to
 * hold the price or lose the spot when patience runs out. Selling all 5
 * pays PAY.job. Consults FarmersMarketCook (debug only, via feature/?.)
 * for the cook stall and game.businesses (debug / addIncome-if-present)
 * for front flavour. One blip, at most 3 peds (a reusable pool), idle
 * outside hours and when no shift is live.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -204, CZ = -176;
const NEAR = 300;
const SHIFT_SECONDS = 240;
const COUNT = 5;
const HAGGLE_SECONDS = 20;
const PRODUCE = ['tomatoes', 'corn', 'herbs', 'peppers', 'melons'];
const PRODUCE_COL: number[] = [0xe8483a, 0xf2d23a, 0x4aa84e, 0xff7a3a, 0x9ad23a];

interface Spot { x: number; z: number; haggler: boolean; regular: boolean; }

export class FarmersMarketStallShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private crate!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private haggling = false;
  private haggleLeft = 0;
  private order: number[] = [0, 1, 2, 3, 4];
  private done = 0;
  private sold = 0;
  private lost = 0;
  private timeLeft = 0;
  private shifts = 0;
  private spots: Spot[] = [];
  private peds: CharacterModel[] = [];

  constructor(private game: Game) {
    (game as any).farmersMarketStallShift = this;
    this.group.name = 'farmers-market-stall-shift';
    game.gfx.scene.add(this.group);
    for (let i = 0; i < COUNT; i++) this.spots.push({ x: CX - 16 + i * 8, z: CZ + 4, haggler: false, regular: false });
    this.buildMarket();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: 0xffd23f, owner: this.group, visible: false });
    this.crate = inst.add(prop('crate'), { x: CX, y: 0, z: CZ, sx: 1.1, sy: 0.9, sz: 0.7, color: 0x8a6238, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'farmers-stall', name: 'MARKET STALL', glyph: 'S', bg: '#7a4a2a',
        rows: () => [
          { t: 'Farmers Market Stall Shift', s: this.active ? `Stall ${this.done + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : '08:00-14:00, 5 stalls, finish pays job', c: '#ffd23f' },
          { t: 'Start a stall shift', s: this.active ? 'Shift live' : `All 5 pay ${PAY.job} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
    this.spawnPedPool();
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 8 && h < 14; }

  /** FarmersMarketCook debug only: stall x/z + whether a cook shift is live. No stall/produce API is exported. */
  private cookInfo(): any {
    try { return this.game.feature<{ debug(): any }>('FarmersMarketCook')?.debug?.() ?? null; } catch { return null; }
  }
  private businessInfo(): any {
    try { return (this.game as any).businesses?.debug?.() ?? null; } catch { return null; }
  }

  private buildMarket() {
    // Five named PropKit stalls, one per spot (8 m apart, stall is 3.5 m wide),
    // front (+z) facing the square so customers stand south of the counter.
    // The PropKit stall carries its own fruit trays and a string of glow bulbs.
    const names = ['PEACHES', 'GREENS', 'HONEY', 'BREAD', 'FISH'];
    const cols = [0xe2571e, 0x2f8f5b, 0xf0b429, 0xc98a3a, 0x2f6f9f];
    for (let i = 0; i < COUNT; i++) {
      const s = this.spots[i];
      props.add(this.group, 'stall', { x: s.x, z: s.z - 1.1, text: names[i], color: cols[i] });
      // Stock behind the stall, tucked north of its back posts.
      if (i % 2) props.add(this.group, 'pallets', { x: s.x - 1.2, z: s.z - 3.4, rotY: 0.18, color: cols[i] });
      else props.add(this.group, 'crates', { x: s.x + 1.2, z: s.z - 3.4, rotY: -0.15, color: cols[i] });
    }
    // Market sign on the south edge, facing the approach; scaled up over the row.
    props.add(this.group, 'sign', { x: CX, z: CZ + 2.5, rotY: 0, scale: 1.45, text: 'FARMERS\nMARKET', color: 0xe2571e });
    // Benches and a market cart on the customer side, lamps for night.
    // Kept at CZ + 2.5: the street at z = -164 starts 9 m south of CZ.
    props.add(this.group, 'bench', { x: CX - 12, z: CZ + 2.5, rotY: 0.05 });
    props.add(this.group, 'bench', { x: CX + 12, z: CZ + 2.5, rotY: -0.05 });
    props.add(this.group, 'cart', { x: CX + 20.5, z: CZ + 2.5, rotY: -0.35, color: 0x2f8f5b });
    props.add(this.group, 'lamp', { x: CX - 20.5, z: CZ + 2.5, color: 0xffd98a });
    props.add(this.group, 'lamp', { x: CX + 20.5, z: CZ - 1.5, color: 0xffd98a });
  }

  private spawnPedPool() {
    for (let i = 0; i < 3; i++) {
      try {
        const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
        m.applyLook(randomLook('casual', i % 2 === 1, () => 0.41 + i * 0.13));
        const hs = this.spots[i % this.spots.length];
        m.object.position.set(hs.x, 0, hs.z + 2.1);
        m.object.rotation.y = Math.PI;
        m.object.visible = false;
        m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
        this.group.add(m.object);
        this.peds.push(m);
      } catch { /* ped optional */ }
    }
  }

  private currentSpot(): Spot { return this.spots[this.order[this.done]] ?? this.spots[0]; }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('MARKET STALL', 'Go to the market first'); return; }
    if (!this.openHours()) { this.game.hud.toast('MARKET CLOSED', 'Stall shift runs 08:00-14:00'); return; }
    this.active = true; this.haggling = false; this.done = 0; this.sold = 0; this.lost = 0;
    this.timeLeft = SHIFT_SECONDS;
    this.order = [0, 1, 2, 3, 4];
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = this.order[i]; this.order[i] = this.order[j]; this.order[j] = t;
    }
    for (const s of this.spots) { s.haggler = Math.random() < 0.35; s.regular = !s.haggler && Math.random() < 0.2; }
    // Guarantee one haggler (second stall, non-regular) so holding a price always shows up.
    if (!this.spots.some((s) => s.haggler)) {
      const s = this.spots[this.order[1] ?? 1]; s.haggler = true; s.regular = false;
    }
    this.showCurrent();
    this.game.bus.emit('mission', { kind: 'start', id: 'farmers-market-stall-shift', text: 'Sell at 5 stalls - hold the price against the haggler' });
    const cook = this.cookInfo();
    this.game.hud.toast('STALL SHIFT!', `5 stalls in 4 minutes - all 5 pay ${PAY.job} dollars${cook?.active ? ' (cook stall busy too)' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private showCurrent() {
    const s = this.currentSpot();
    this.blip.x = s.x; this.blip.z = s.z + 1.4;
    this.blip.color = this.haggling ? '#ff5a3a' : s.regular ? '#ffd23f' : '#7dff8a'; this.blip.size = 10;
    this.ring.set(s.x, 0.06, s.z + 1.4, 2.2); this.ring.setColor(this.haggling ? 0xff5a3a : s.regular ? 0xffd23f : 0x7dff8a); this.ring.setVisible(true);
    this.crate.setTRS(s.x, 0, s.z + 1.4, 1.1, 0.9, 0.7); this.crate.setColor(PRODUCE_COL[this.order[this.done] ?? 0]); this.crate.setVisible(true);
    // Ped pool: current customer + next two waiting at their stalls (max 3).
    for (let k = 0; k < this.peds.length; k++) {
      const ped = this.peds[k];
      const idx = this.order[this.done + k];
      if (idx === undefined) { ped.object.visible = false; continue; }
      const spot = this.spots[idx];
      ped.object.position.set(spot.x, 0, spot.z + 2.1);
      ped.object.rotation.y = Math.PI;
      ped.object.visible = true;
    }
  }

  private advance() {
    this.done++; this.haggling = false;
    if (this.done >= COUNT) { this.finishAll(); return; }
    this.showCurrent();
  }

  private sell() {
    if (!this.active || this.haggling) return;
    const s = this.currentSpot();
    if (s.haggler) {
      this.haggling = true; this.haggleLeft = HAGGLE_SECONDS;
      this.showCurrent();
      this.game.hud.toast('BARGAIN HUNTER!', `They want half price for the ${PRODUCE[this.order[this.done] ?? 0]} - hold to work to hold the price in ${HAGGLE_SECONDS}s or lose the stall`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.45, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
      return;
    }
    this.completeSale('Sold - weighed, shouted, gone');
  }

  private holdPrice() {
    if (!this.active || !this.haggling) return;
    this.completeSale('Price held - full price paid');
  }

  private completeSale(why: string) {
    const idx = this.order[this.done] ?? 0;
    const s = this.currentSpot();
    const pay = s.regular ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'farmers market stall sale' });
    this.game.hud.toast(`STALL ${this.sold + 1}/${COUNT}`, `${why} - +${pay} dollars${s.regular ? ' - regular pays double' : ''}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.blip.x, 1, this.blip.z) }); } catch { /* optional */ }
    this.sold++;
    this.advance();
  }

  private loseSpot() {
    const idx = this.order[this.done] ?? 0;
    this.lost++;
    this.game.hud.toast('STALL LOST', `The ${PRODUCE[idx]} haggle walked away - no pay`);
    this.advance();
  }

  private finishAll() {
    if (this.sold >= COUNT) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'farmers market stall shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'farmers-market-stall-shift', text: `5 stalls sold - +${PAY.job} dollars` });
      this.game.hud.toast('DAY SOLD!', `5 stalls - +${PAY.job} dollars job payout`);
      this.creditFront();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'farmers-market-stall-shift', text: `Shift over - ${this.sold}/${COUNT} sold, ${this.lost} lost` });
    }
    this.endShift(true);
  }

  /** Best-effort front income: Businesses has no market def, so only use addIncome/creditFront if present. */
  private creditFront() {
    try {
      const biz = (this.game as any).businesses as any;
      if (biz && typeof biz.addIncome === 'function') { biz.addIncome('farmers-market', 400); return; }
      if (biz && typeof biz.creditFront === 'function') biz.creditFront('farmers-market', 400);
    } catch { /* businesses optional */ }
  }

  private endShift(ok: boolean, why = '') {
    if (!this.active) return;
    this.active = false; this.haggling = false;
    try { this.ring.setVisible(false); this.crate.setVisible(false); } catch { /* gone */ }
    for (const p of this.peds) p.object.visible = false;
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'farmers-market-stall-shift', text: why });
      this.game.hud.toast('SHIFT OVER', why);
    }
  }


  private waitBase: ({ x: number; y: number; z: number; yaw: number } | null)[] = [];
  private breathePeople(items: readonly (CharacterModel | { model: CharacterModel })[], dt: number) {
    const cam = this.game.gfx.camera.position;
    const t = this.game.time;
    for (let i = 0; i < items.length; i++) {
      const item = items[i]; if (!item) continue;
      const m = 'model' in item ? item.model : item;
      const o = m.object;
      if (!o.visible) continue;
      const dx = cam.x - o.position.x, dz = cam.z - o.position.z;
      let b = this.waitBase[i];
      if (!b || Math.abs(o.position.x - b.x) > 0.5 || Math.abs(o.position.z - b.z) > 0.5) {
        b = { x: o.position.x, y: o.position.y, z: o.position.z, yaw: o.rotation.y };
        this.waitBase[i] = b;
      }
      if (dx * dx + dz * dz > 3600) {
        if (o.rotation.x !== 0 || o.rotation.y !== b.yaw || o.position.y !== b.y) { o.rotation.x = 0; o.rotation.y = b.yaw; o.position.y = b.y; }
        continue;
      }
      try { if (m.current !== 'idle') m.play('idle', 0.15); } catch { /* clip optional */ }
      const ph = i * 1.37;
      if (i % 4 === 2) { o.rotation.y = b.yaw + Math.sin(t * 0.7 + ph) * 0.03; o.rotation.x = 0.09 + Math.sin(t * 0.9 + ph) * 0.02; o.position.y = b.y + Math.sin(t * 1.2 + ph) * 0.006; }
      else if (i % 4 === 3) { o.rotation.y = b.yaw + Math.sin(t * 1.1 + ph) * 0.06; o.rotation.x = 0; o.position.y = b.y + Math.abs(Math.sin(t * 5.5 + ph)) * 0.045; }
      else { o.rotation.y = b.yaw + Math.sin(t * 1.3 + ph) * 0.11; o.rotation.x = 0; o.position.y = b.y + Math.sin(t * 1.05 + ph) * 0.009; }
      try { m.update(dt); } catch { /* not ready */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    // Stalls only while a shift is live or the player is within 60 m.
    const pp = this.game.player.position;
    this.group.visible = this.active || Math.hypot(pp.x - CX, pp.z - CZ) < 60;
    if (!camNear && !this.active) return;
    const p = this.game.player.position;

    if (!this.active) {
      if (camNear) {
        this.ring.set(CX, 0.06, CZ, 2.6 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setVisible(true);
        if (this.openHours()) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'farmers-stall-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours()
            ? `Start stall shift - 5 stalls, all 5 pay ${PAY.job} dollars`
            : 'Market closed - stall shift 08:00-14:00',
          act: () => this.startShift(),
        });
      }
      this.setHud(camNear ? `MARKET STALL - 5 stalls, each ${PAY.petty} dollars (regulars double), all 5 pay ${PAY.job} dollars - 08:00-14:00` : '');
      const near60 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 3600;
      for (const m of this.peds) m.object.visible = near60;
      this.breathePeople(this.peds, dt);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, `Out of time on stall ${this.done + 1} of ${COUNT}`); return; }
    if (this.haggling) {
      this.haggleLeft -= dt;
      if (this.haggleLeft <= 0) { this.loseSpot(); return; }
    }
    const s = this.currentSpot();
    this.game.frameBlips.push(this.blip);
    this.ring.set(s.x, 0.06, s.z + 1.4, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    this.crate.setTRS(s.x, Math.sin(this.game.time * 4) * 0.05, s.z + 1.4, 1.1, 0.9, 0.7);
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 120) {
      for (const ped of this.peds) if (ped.object.visible) { try { ped.update(dt); } catch { /* not ready */ } }
    }
    const idx = this.order[this.done] ?? 0;
    const near = (p.x - this.blip.x) ** 2 + (p.z - this.blip.z) ** 2 < 12.25;
    if (near && !this.game.dead && !this.game.player.vehicle) {
      if (this.haggling) {
        (this.game as any).interact?.offer({
          id: 'farmers-stall-hold-price', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 7, hold: 1,
          label: `Hold the price - hold to work - ${Math.ceil(this.haggleLeft)}s or lose the stall`,
          act: () => this.holdPrice(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: 'farmers-stall-sell', x: this.blip.x, y: 1.3, z: this.blip.z, r: 3.5, priority: 6, hold: 1,
          label: `Sell ${PRODUCE[idx]} ${this.done + 1}/${COUNT}${s.regular ? ' (regular - pays double)' : ''} - hold to work, +${s.regular ? PAY.petty * 2 : PAY.petty} dollars`,
          act: () => this.sell(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.haggling
      ? `BARGAIN HUNTER - HOLD THE PRICE - ${Math.ceil(this.haggleLeft)}s - ${this.sold}/${COUNT} sold`
      : `${PRODUCE[idx].toUpperCase()} ${this.done + 1}/${COUNT}${s.regular ? ' (REGULAR)' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - this.blip.x, p.z - this.blip.z))}m to the stall`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, done: this.done, sold: this.sold, lost: this.lost,
      haggling: this.haggling, haggleLeft: Math.max(0, Math.round(this.haggleLeft * 10) / 10),
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shifts: this.shifts, peds: this.peds.length,
      open: this.openHours(), cook: !!this.cookInfo(), businesses: this.businessInfo()?.owned ?? 0, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.crate.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).farmersMarketStallShift;
  }
}
