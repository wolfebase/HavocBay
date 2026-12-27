import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 122, CZ = -479;
const ROAD_Z = -492; // road centre (multiple of 82)
const SIDE_Z = ROAD_Z + 13; // -479: sidewalk 13 m off the road centre
const NEAR = 300;
const RUN_TIME = 240;
const REPRICE = 45;
const FLIP_MIN = 10; // profit that counts as a flip
const ITEMS = [
  { name: 'Brass Compass', base: 60 },
  { name: 'Velvet Scarf', base: 80 },
  { name: 'Pocket Chronometer', base: 100 },
  { name: 'Amber Locket', base: 130 },
  { name: 'Star Chart', base: 170 },
];
const STALL_X = [94, 108, 122, 136, 150];
const VENDOR_NAMES = ['Rosa', 'Eddie', 'Mina', 'Theo', 'June'];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Held { item: number; from: number; cost: number }
interface Vendor {
  x: number; z: number; name: string; model: CharacterModel | null;
  mem: number[]; // last price paid by this vendor per item (-1 = never seen)
  jitter: number[]; // per-item reprice jitter -0.08..0.08
}

export class MemoryMarketFence implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: SIDE_Z, color: '#ffd23f', size: 9 };
  private ringBatch: InstBatch | null = null;
  private vendors: Vendor[] = [];
  private active = false;
  private timeLeft = RUN_TIME;
  private flips = 0;
  private held: Held[] = [];
  private tickAcc = 0;
  private repriceAcc = 0;
  private best = 0;

  constructor(private game: Game) {
    (game as any).memoryMarketFence = this;
    this.group.name = 'memory-market-fence';
    this.game.gfx.scene.add(this.group);
    // game.pedestrians / game.dialogue are optional: local vendor peds always,
    // dialogue is used only when present (guarded with ?.). Fallback spot is (122, -479).
    this.build();
    this.makeVendors();
    this.load();
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private hour(): number { const h = this.game.gfx.timeOfDay; return typeof h === 'number' && isFinite(h) ? h : 12; }
  private open(): boolean { return this.hour() >= 9 && this.hour() < 17; }
  busy(): boolean { return this.active; }

  private build() {
    for (let i = 0; i < 5; i++) {
      props.add(this.group, 'stall', { x: STALL_X[i], z: SIDE_Z, rotY: Math.PI, text: ITEMS[i].name.toUpperCase(), color: 0xff9f2e });
    }
    props.add(this.group, 'tent', { x: CX, z: SIDE_Z + 6, rotY: Math.PI / 2, color: 0x2f8f5b });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: SIDE_Z + 1, rotY: Math.PI, text: 'MARKET', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 8, z: SIDE_Z + 2, color: 0xffe9a0 });
    props.add(this.group, 'crates', { x: CX - 9, z: SIDE_Z + 2, color: 0xb08a4f });
    props.add(this.group, 'bench', { x: 151, z: SIDE_Z + 2, rotY: -Math.PI / 2 });
    this.ringBatch = inst.batch('ring', 5, { owner: this.group, base: new THREE.Matrix4().makeScale(2.4, 2.4, 2.4), color: 0xffd23f });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(STALL_X[i], 0.05, SIDE_Z + 2.4);
      this.ringBatch.setMatrixAt(i, _m);
      this.ringBatch.setColorAt(i, _c.setHex(0xffd23f));
    }
  }

  private makeVendors() {
    // Seed memories: each vendor overpaid for their own specialty (the cheap buy),
    // and has never seen the other items (the dear sell). localStorage overrides.
    const seed = [95, 140, 170, 210, 260];
    for (let i = 0; i < 5; i++) {
      const mem = [-1, -1, -1, -1, -1];
      mem[i] = seed[i];
      try {
        const s = JSON.parse(localStorage.getItem(`havocbay-memory-market-${i}`) ?? 'null');
        if (s && Array.isArray(s.mem)) for (let k = 0; k < 5; k++) if (typeof s.mem[k] === 'number') mem[k] = s.mem[k];
      } catch { /* first run */ }
      const jitter: number[] = [];
      for (let k = 0; k < 5; k++) jitter.push((Math.random() - 0.5) * 0.16);
      let model: CharacterModel | null = null;
      try {
        model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.1));
        model.object.position.set(STALL_X[i], 0, SIDE_Z - 1.4);
        model.object.rotation.y = Math.PI; // face the road / player
        model.whenReady.then(() => { if (!this.disposed && model) model.play('idle', 0); }).catch(() => {});
        this.group.add(model.object);
      } catch { model = null; }
      this.vendors.push({ x: STALL_X[i], z: SIDE_Z - 1.4, name: VENDOR_NAMES[i], model, mem, jitter });
    }
  }

  private saveVendor(i: number) {
    try { localStorage.setItem(`havocbay-memory-market-${i}`, JSON.stringify({ mem: this.vendors[i].mem })); } catch { /* private mode */ }
  }

  private load() { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-memory-market-best') ?? '{}').best) || 0; } catch { this.best = 0; } }
  private saveBest() { try { localStorage.setItem('havocbay-memory-market-best', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  private ask(v: Vendor, item: number): number {
    const base = ITEMS[item].base;
    const f = v.mem[item] >= 0 ? 0.55 + v.jitter[item] : 1.05 + v.jitter[item];
    return Math.max(5, Math.round(base * f));
  }
  private bid(v: Vendor, item: number): number {
    const base = ITEMS[item].base;
    if (v.mem[item] < 0) return Math.round(base * (1.45 + v.jitter[item]));
    return Math.max(5, Math.min(Math.round(base * 0.88), Math.round(v.mem[item] * 0.9)));
  }

  private async start() {
    if (this.disposed || this.active) return;
    if (!this.open()) { this.game.hud.toast('MARKET CLOSED', 'Memory Market runs 09:00-17:00'); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park up and walk the stalls'); return; }
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try {
        const pick = await dlg.play([
          { who: 'Rosa', text: 'Five stalls, five vendors. Each one remembers the last price they paid you.' },
          { who: 'player', text: 'So I buy cheap from the one who overpaid, and sell dear to one who never saw it?', choice: [{ label: 'Start flipping', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (this.disposed || this.active || pick === 'no') return;
      } catch { /* dialogue optional: start anyway */ }
    }
    this.active = true; this.timeLeft = RUN_TIME; this.flips = 0; this.held.length = 0;
    for (const v of this.vendors) for (let k = 0; k < 5; k++) if (Math.random() < 0.6) v.mem[k] = -1; // vendors forget, or the market would be dead after a few visits
    this.tickAcc = 0; this.repriceAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'memory-market-fence', text: 'Buy at one stall, sell dearer at another - 5 flips' });
    this.game.hud.toast('MEMORY MARKET', 'Buy cheap, sell to the vendor who forgot');
    this.refreshRings();
  }

  stop() { if (this.active) this.endRun(false); }
  cancel() { this.stop(); }

  private endRun(finished: boolean) {
    if (!this.active) return;
    this.active = false;
    this.held.length = 0;
    if (finished) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'memory-market-fence' });
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'memory market gig' });
      this.game.hud.toast('GIG BANKED', `All 5 flipped - +${PAY.petty} dollars`);
      if (this.flips > this.best) { this.best = this.flips; this.saveBest(); }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'memory-market-fence' });
      this.game.hud.toast('MARKET CLOSED EARLY', `${this.flips}/5 flips banked`);
    }
    this.setHud('');
    this.refreshRings();
  }

  private buy(vIdx: number) {
    if (!this.active) return;
    const v = this.vendors[vIdx], item = vIdx; // each stall sells its specialty
    if (this.held.some((h) => h.item === item)) { this.game.hud.toast('ALREADY HOLDING', `${ITEMS[item].name} - sell it first`); return; }
    const price = this.ask(v, item);
    if (this.game.player.cash < price) { this.game.hud.toast('NOT ENOUGH CASH', `${price} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -price, reason: 'memory market buy' });
    this.held.push({ item, from: vIdx, cost: price });
    this.game.hud.toast('BOUGHT', `${ITEMS[item].name} for ${price} dollars from ${v.name}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4 });
  }

  private sell(vIdx: number) {
    if (!this.active || !this.held.length) return;
    const v = this.vendors[vIdx];
    let pick = this.held.findIndex((h) => h.from !== vIdx);
    if (pick < 0) pick = 0;
    const h = this.held[pick];
    const price = this.bid(v, h.item);
    this.held.splice(pick, 1);
    v.mem[h.item] = price; this.saveVendor(vIdx); // the vendor remembers this price now
    this.game.bus.emit('cash', { amount: price, reason: 'memory market sell' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (vIdx === h.from) {
      this.timeLeft = Math.max(1, this.timeLeft - 10);
      this.game.hud.toast('SOLD BACK', `Same vendor - 10 seconds gone, +${price} dollars`);
      return;
    }
    const profit = price - h.cost;
    if (profit >= FLIP_MIN) {
      this.flips++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'memory market flip' });
      this.game.hud.toast('FLIP!', `${ITEMS[h.item].name}: +${profit} profit, +${PAY.petty} dollars (${this.flips}/5)`);
      if (this.flips >= 5) this.endRun(true);
    } else {
      this.game.hud.toast('SOLD', `${ITEMS[h.item].name}: only +${profit} profit - need ${FLIP_MIN}`);
    }
    this.refreshRings();
  }

  private refreshRings() {
    if (!this.ringBatch) return;
    const key = this.active ? this.flips : -1;
    void key;
    for (let i = 0; i < 5; i++) {
      const done = this.active && this.flips > i;
      this.ringBatch.setColorAt(i, _c.setHex(done ? 0x3cdc5a : 0xffd23f));
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private ensureHud() {
    if (this.hud) return;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private reprice() {
    for (const v of this.vendors) for (let k = 0; k < 5; k++) v.jitter[k] = (Math.random() - 0.5) * 0.16;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { if (!this.active) this.setHud(''); return; }
    this.ensureHud();
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const distSq = (p.x - CX) ** 2 + (p.z - CZ) ** 2;

    // Vendors idle-animate when the camera is close.
    if (dx * dx + dz * dz < 120 * 120) {
      for (const v of this.vendors) { try { v.model?.update?.(d); } catch { /* model optional */ } }
    }

    if (!this.active) {
      if (this.open() && !this.game.dead && !this.game.player.vehicle && distSq < 400) {
        (this.game as any).interact?.offer({
          id: 'memory-market-start', x: CX, y: 1, z: SIDE_Z, r: 10, priority: 3,
          label: `Start flipping - 5 stalls, ${RUN_TIME / 60} minutes`,
          act: () => void this.start(),
        });
        this.setHud(this.open() ? 'MEMORY MARKET - buy at one stall, sell at another, 5 times' : '');
      } else this.setHud('');
      return;
    }

    if (this.game.dead || this.game.player.vehicle) { this.endRun(false); return; }
    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endRun(false); return; }

    // 1 Hz: reprice cycle + per-stall offers.
    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0; this.repriceAcc += 1;
      if (this.repriceAcc >= REPRICE) { this.repriceAcc = 0; this.reprice(); this.game.hud.toast('PRICES MOVED', 'The market re-prices every 45 seconds'); }
    }

    let nearest = -1, nd = 1e9;
    for (let i = 0; i < 5; i++) {
      const dd = (p.x - STALL_X[i]) ** 2 + (p.z - SIDE_Z) ** 2;
      if (dd < 16 && dd < nd) { nd = dd; nearest = i; }
    }
    if (nearest >= 0) {
      const v = this.vendors[nearest];
      const ok = this.held.filter((h) => h.from !== nearest).sort((a, b) => this.bid(v, b.item) - this.bid(v, a.item))[0];
      if (ok) {
        const h = ok;
        (this.game as any).interact?.offer({
          id: `memory-market-sell-${nearest}`, x: STALL_X[nearest], y: 1, z: SIDE_Z, r: 4, priority: 4,
          label: `Sell ${ITEMS[h.item].name} to ${v.name} - ${this.bid(v, h.item)} dollars${this.bid(v, h.item) - h.cost >= FLIP_MIN ? ' - a flip!' : ' - no flip, others pay more'}`,
          act: () => this.sell(nearest),
        });
      } else if (!this.held.length) {
        (this.game as any).interact?.offer({
          id: `memory-market-buy-${nearest}`, x: STALL_X[nearest], y: 1, z: SIDE_Z, r: 4, priority: 4,
          label: `Buy ${ITEMS[nearest].name} from ${v.name} - ${this.ask(v, nearest)} dollars${v.mem[nearest] >= 0 ? ' (she overpaid last time)' : ''}`,
          act: () => this.buy(nearest),
        });
      }
    }
    // The map: with goods the stall that pays the most, without goods the stall where the most can be earned.
    let best = 0, bv = -1e9;
    for (let i = 0; i < 5; i++) {
      const h = this.held[0], gain = h ? (h.from === i ? -1e8 : this.bid(this.vendors[i], h.item)) : Math.max(...this.vendors.map((q, k) => (k === i ? -1e8 : this.bid(q, i)))) - this.ask(this.vendors[i], i);
      if (gain > bv) { bv = gain; best = i; }
    }
    this.blip.x = STALL_X[best]; this.blip.z = SIDE_Z;
    this.game.frameBlips.push(this.blip);

    const holding = this.held.length ? this.held.map((h) => `${ITEMS[h.item].name} ${h.cost}`).join(', ') : 'nothing';
    this.setHud(`FLIPS ${this.flips}/5 - ${Math.ceil(this.timeLeft)}s - holding: ${holding}`);
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, flips: this.flips,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)), holding: this.held.length,
      vendors: this.vendors.length, open: this.open(), best: this.best,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.held.length = 0;
    if (this.ringBatch) { this.ringBatch.dispose(); this.ringBatch = null; }
    for (const v of this.vendors) {
      if (v.model) {
        this.group.remove(v.model.object);
        try { (v.model as any).dispose?.(); } catch { /* model cleanup optional */ }
      }
    }
    this.vendors.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && (m as THREE.Mesh).userData.prop !== undefined) { /* PropKit owns shared geo */ } });
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).memoryMarketFence;
  }
}
