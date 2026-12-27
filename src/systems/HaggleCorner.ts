/**
 * S1569 - Haggle Corner: insult the price down.
 * At (307, -67) on the sidewalk by the -82 road, 10:00-19:00, on foot:
 * one seller ped behind a stall, four crates in front of it. The fun is
 * push your luck in words - each insult in the dialogue drops the crate
 * price by 15 percent but raises the anger meter, walking away keeps the
 * discount, and pushing past 100 anger boils the deal over: the crate is
 * lost, 10 seconds come off the clock and 10 heat is added. Buy a crate
 * under 60 percent of its 200 dollar list price for PAY.job, all four
 * under 60 percent for PAY.gig. game.dialogue / game.phone / game.wanted
 * are optional (?.) - without dialogue an offer insults one step at a
 * time. One seller ped, one stall kit, one blip, checks only on choices.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 307, CZ = -67;
const SELLER_Z = CZ - 2;
const NEAR = 300;
const RUN_SECONDS = 240;
const CRATES = 4;
const BASE_PRICE = 200;
const INSULT_DROP = 0.85;
const INSULT_ANGER = 22;
const FLATTER_ANGER = 30;
const BOIL_PENALTY = 10;
const BOIL_HEAT = 10;
const GOOD_PCT = 60;

const SELLERS = ['Sal', 'Bruno', 'Dana', 'Kito'] as const;
const INSULTS = [
  'That is highway robbery, friend.',
  'My grandma sells better crates for less.',
  'You price it like it is solid gold!',
  'That crate could be a doorstop. A fancy one.',
  'Sell it to a museum, not to me.',
  'The paint is peeling and you call this prime?',
  'I have seen better deals at a junk heap.',
  'That price belongs on a yacht, not a crate.',
] as const;
const FLATTERS = [
  'Your stall is the finest on this street.',
  'You have a real eye for good crates.',
  'I will be back for more, honest.',
  'Fine work. Just... cheaper, eh?',
] as const;

interface CrateSpot { x: number; z: number; handle: InstHandle; }

export class HaggleCorner implements System {
  static anchor = { x: 307, z: -67, r: 140 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private blip: Blip = { x: CX, z: CZ + 2, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private haggling = false;
  private starting = false;
  private timeLeft = 0;
  private stage = 0;
  private good = 0;
  private runs = 0;
  private gigs = 0;
  private anger = 0;
  private pricePct: number[] = [100, 100, 100, 100];
  private spots: CrateSpot[] = [];
  private seller: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).haggleCorner = this;
    this.group.name = 'haggle-corner';
    game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ + 2, scale: 2.4, color: 0xffd23f, owner: this.group });
    for (let i = 0; i < CRATES; i++) {
      const x = CX - 9 + i * 6, z = CZ + 2;
      this.spots.push({ x, z, handle: inst.add('box', { x, y: 0.6, z, sx: 1.1, sy: 1.1, sz: 1.1, color: 0xb98a58, owner: this.group }) });
    }
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('worker', false, () => 0.31));
    m.object.position.set(CX, 0, SELLER_Z);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.seller = m;
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'haggle', name: 'HAGGLE', glyph: 'H', bg: '#8a5a3a',
        rows: () => [
          { t: 'Haggle Corner', s: this.active ? `Crate ${Math.min(this.stage + 1, CRATES)}/${CRATES} - ${Math.ceil(this.timeLeft)}s left` : '10:00-19:00, insult the price down', c: '#ffd23f' },
          { t: this.active ? 'Haggle at the stall' : 'Open a haggling deal', s: this.active ? 'Go to the blip, then tap the prompt' : `${PAY.job} for a sub-60 crate, ${PAY.gig} for all 4`, act: () => { if (!this.active) void this.beginWithIntro(); } },
          { t: 'Deals', s: `${this.runs} deals - ${this.gigs} gigs banked`, c: '#ffd98a' },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    props.add(this.group, 'stall', { x: CX, z: CZ, rotY: Math.PI, text: 'HAGGLE', color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX, y: 4.2, z: CZ - 4, rotY: Math.PI, text: 'HAGGLE', color: 0xffd23f });
    props.add(this.group, 'crates', { x: CX - 7, z: CZ - 4, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: CX + 8, z: CZ - 3, rotY: 0.2 });
    props.add(this.group, 'cart', { x: CX + 6, z: CZ + 3, rotY: -0.3, color: 0xffd23f });
    props.add(this.group, 'lamp', { x: CX + 11, z: CZ + 1 });
    props.add(this.group, 'bench', { x: CX - 11, z: CZ + 1, rotY: Math.PI / 2 });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 19; }
  private onFootNear(x: number, z: number, r: number): boolean {
    const p = this.game.player.position;
    return !this.disposed && !this.game.dead && !this.game.player.vehicle && (p.x - x) ** 2 + (p.z - z) ** 2 < r * r;
  }
  private price(): number { return Math.max(1, Math.round(BASE_PRICE * this.pricePct[this.stage] / 100)); }
  private pct(): number { return Math.round(this.pricePct[this.stage]); }
  busy(): boolean { return this.active || this.haggling; }

  start() { if (!this.disposed && !this.active && !this.starting) this.beginRun(); }
  stop() { if (this.active) this.endRun(false, 'Deal called off'); }

  private async beginWithIntro() {
    if (this.disposed || this.active || this.starting || this.game.dead || this.game.player.vehicle) return;
    if (!this.openHours()) { this.game.hud.toast('HAGGLE CLOSED', 'Opens 10:00-19:00'); return; }
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'Sal', text: `Four crates, ${BASE_PRICE} dollars each, firm. Talk me down if you can - but watch your manners.` },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: `Haggle - ${PAY.job} for a sub-60 crate, ${PAY.gig} for all 4`, value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) { this.starting = false; return; }
      }
    } catch { /* dialogue optional */ }
    this.starting = false;
    if (!this.disposed && !this.active) this.beginRun();
  }

  private beginRun() {
    this.pricePct = [100, 100, 100, 100];
    this.stage = 0; this.good = 0; this.anger = 0; this.timeLeft = RUN_SECONDS;
    this.active = true;
    for (const s of this.spots) { s.handle.setVisible(true); s.handle.setColor(0xb98a58); }
    this.game.bus.emit('mission', { kind: 'start', id: 'haggle-corner', text: 'Haggle four crates under 60 percent' });
    this.game.hud.toast('HAGGLE CORNER', 'Insult to drop the price - walk away before anger boils');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
    this.setHud('');
  }

  private endRun(_finished: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.haggling = false; this.runs++;
    this.setHud('');
    if (why) this.game.hud.toast('HAGGLE OVER', why);
    for (const s of this.spots) { s.handle.setVisible(true); s.handle.setColor(0xb98a58); }
  }

  private finishDeal() {
    this.active = false; this.haggling = false; this.runs++;
    if (this.good >= CRATES) {
      this.gigs++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'haggle gig' });
      this.game.hud.toast('GIG BANKED', `${PAY.gig} dollars - all four crates under 60 percent`);
      this.game.bus.emit('mission', { kind: 'pass', id: 'haggle-corner' });
    } else {
      this.game.hud.toast('DEAL DONE', `${this.good}/${CRATES} crates under 60 percent - gig needs all four`);
      this.game.bus.emit('mission', { kind: this.good > 0 ? 'pass' : 'fail', id: 'haggle-corner' });
    }
    this.stage = 0; this.anger = 0;
    for (const s of this.spots) { s.handle.setVisible(true); s.handle.setColor(0xb98a58); }
    this.setHud('');
  }

  private nextCrate() {
    this.stage++;
    this.anger = 0;
    if (this.stage >= CRATES) this.finishDeal();
  }

  private boilOver() {
    this.timeLeft = Math.max(0, this.timeLeft - BOIL_PENALTY);
    (this.game as any).wanted?.addHeat?.(BOIL_HEAT);
    this.game.hud.toast('BOIL-OVER!', `${BOIL_PENALTY} seconds lost, ${BOIL_HEAT} heat - the crate is gone`);
    this.game.bus.emit('crime', { kind: 'haggle-boilover', heat: BOIL_HEAT, position: this.game.player.position.clone() });
    const spot = this.spots[this.stage];
    if (spot) spot.handle.setVisible(false);
    this.nextCrate();
  }

  private buyCrate() {
    const price = this.price();
    if (this.game.player.cash < price) { this.game.hud.toast('NOT ENOUGH CASH', `${price} dollars needed`); return false; }
    this.game.bus.emit('cash', { amount: -price, reason: 'haggle crate' });
    const spot = this.spots[this.stage];
    if (spot) spot.handle.setVisible(false);
    if (this.pct() < GOOD_PCT) {
      this.good++;
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'haggle under 60' });
      this.game.hud.toast('BARGAIN!', `${price} dollars (${this.pct()}% of list) +${PAY.job} dollars`);
    } else {
      this.game.hud.toast('CRATE BOUGHT', `${price} dollars - ${this.pct()}% of list, no bargain bonus`);
    }
    this.nextCrate();
    return true;
  }

  private async haggle() {
    if (!this.active || this.haggling || this.stage >= CRATES) return;
    this.haggling = true;
    const dlg = (this.game as any).dialogue;
    let round = 0;
    while (!this.disposed && this.active && this.haggling && this.stage < CRATES) {
      const seller = SELLERS[this.stage];
      const insult = INSULTS[(this.stage * 3 + round) % INSULTS.length];
      const flatter = FLATTERS[round % FLATTERS.length];
      const mood = this.anger >= 66 ? 'You are really testing me now.' : this.anger >= 33 ? 'Hmm. Careful, friend.' : 'Well?';
      if (!dlg || typeof dlg.play !== 'function') {
        this.insultOnce();
        if (this.anger >= 100) { this.boilOver(); break; }
        break; // fallback: one insult per offer, player re-approaches to continue
      }
      let pick: unknown;
      try {
        pick = await dlg.play([
          { who: seller, text: `Crate ${this.stage + 1} of 4 - ${this.price()} dollars (${this.pct()}% of list). Anger ${this.anger}%. ${mood}` },
          { who: 'player', text: 'Your move.', choice: [
            { label: `Insult: "${insult}" (-15% price, +${INSULT_ANGER} anger)`, value: 'insult' },
            { label: `Flatter: "${flatter}" (calm -${FLATTER_ANGER} anger, +5% price)`, value: 'flatter' },
            { label: `Buy now - ${this.price()} dollars (${this.pct()}%)`, value: 'buy' },
            { label: 'Walk away (keep the discount)', value: 'walk' },
          ] },
        ]);
      } catch { break; }
      if (this.disposed || !this.active) break;
      if (pick === 'insult') {
        this.insultOnce();
        if (this.anger >= 100) { this.boilOver(); break; }
      } else if (pick === 'flatter') {
        this.anger = Math.max(0, this.anger - FLATTER_ANGER);
        this.pricePct[this.stage] = Math.min(100, this.pricePct[this.stage] * 1.05);
      } else if (pick === 'buy') {
        if (this.buyCrate()) break;
        // not enough cash: stay in the haggle
      } else {
        this.game.hud.toast('WALKING AWAY', `Discount kept at ${this.pct()}% - anger cooled off`);
        this.anger = 0;
        break;
      }
      round++;
    }
    this.haggling = false;
  }

  private insultOnce() {
    this.pricePct[this.stage] = Math.max(5, this.pricePct[this.stage] * INSULT_DROP);
    this.anger = Math.min(120, this.anger + INSULT_ANGER);
    const spot = this.spots[this.stage];
    if (spot) spot.handle.setColor(this.pct() < GOOD_PCT ? 0x35d65a : this.anger >= 66 ? 0xff4444 : 0xffd23f);
    this.game.hud.toast('PRICE DROPPED', `${this.price()} dollars (${this.pct()}%) - anger ${this.anger}%`);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    this.ring.setVisible(near && !this.active);
    if (!near) return;
    if (this.seller && (cam.x - CX) ** 2 + (cam.z - SELLER_Z) ** 2 < 120 * 120) this.seller.update(dt);
    if (!this.active) {
      if (this.openHours() && this.onFootNear(CX, CZ + 2, 4)) {
        (this.game as any).interact?.offer({
          id: 'haggle-start', x: CX, y: 1, z: CZ + 2, r: 4, priority: 3,
          label: `Haggle four crates - ${PAY.job} for sub-60, ${PAY.gig} for all 4`,
          act: () => void this.beginWithIntro(),
        });
      } else this.setHud('');
      return;
    }
    if (this.haggling) { this.setHud(`HAGGLING - crate ${this.stage + 1}/${CRATES} - ${this.price()} dollars (${this.pct()}%) - anger ${this.anger}%`); return; }
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.game.hud.toast('DEAL EXPIRED', 'The seller packed up the crates');
      this.game.bus.emit('mission', { kind: 'fail', id: 'haggle-corner' });
      this.endRun(false, 'Time ran out');
      return;
    }
    if (this.stage >= CRATES) return;
    const spot = this.spots[this.stage];
    if (!spot) return;
    this.blip.x = spot.x; this.blip.z = spot.z;
    this.game.frameBlips.push(this.blip);
    const label = `Haggle crate ${this.stage + 1}/${CRATES} - ${SELLERS[this.stage]} wants ${this.price()} dollars (${this.pct()}%)`;
    if (this.onFootNear(spot.x, spot.z, 3.5)) {
      (this.game as any).interact?.offer({
        id: `haggle-crate-${this.stage}`, x: spot.x, y: 1, z: spot.z, r: 3.5, priority: 4,
        label,
        act: () => void this.haggle(),
      });
      this.setHud(`HAGGLE ${this.stage + 1}/${CRATES} - ${this.price()} dollars (${this.pct()}%) - anger ${this.anger}% - ${Math.ceil(this.timeLeft)}s left - tap the prompt to talk`);
    } else {
      this.setHud(`HAGGLE ${this.stage + 1}/${CRATES} - follow the blip - ${Math.ceil(this.timeLeft)}s left`);
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, stage: this.stage, good: this.good, price: this.active ? this.price() : BASE_PRICE, pct: this.active ? this.pct() : 100, anger: this.anger, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), runs: this.runs, gigs: this.gigs, open: this.openHours() };
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.haggling = false;
    if (this.seller) { this.group.remove(this.seller.object); this.seller = null; }
    for (const s of this.spots) s.handle.remove();
    this.spots.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).haggleCorner;
  }
}
