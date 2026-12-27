import { markers } from './InstancedMarkers';
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { charge } from '../core/Wallet';
import { City } from '../world/City';
import { LOOKS, randomLook, type Look, type LookKind } from '../entities/CharacterModel';
import { hasInteract, offerOrLegacy } from './InteractCompat';
import { IS_TOUCH } from '../core/Tier';

const KEY = 'havocbay-vendor-look-v1';
const TRIGGER_R = 5;
const BLIP_R = 150;
const LOOK_PRICE = 25;
const DEAL_GOLD = 0xffd25a;

interface ShopDef { id: 'gun' | 'burger' | 'clothes'; name: string; x: number; z: number; color: number; blip: string; }
interface Row { id?: string; label: string; sub: string; price: number; was?: number; deal?: boolean; heat?: boolean; action: () => void; }

const DEAL_ITEMS: Array<{ id: string; shop: 'gun' | 'burger'; label: string }> = [
  { id: 'pistol', shop: 'gun', label: 'VIPER 9MM' },
  { id: 'smg', shop: 'gun', label: 'HORNET SMG' },
  { id: 'shotgun', shop: 'gun', label: 'BOOMSTICK' },
  { id: 'rifle', shop: 'gun', label: 'AR-RATTLER' },
  { id: 'rpg', shop: 'gun', label: 'PARTY STARTER' },
  { id: 'grenades', shop: 'gun', label: 'GRENADES' },
  { id: 'armor', shop: 'gun', label: 'ARMOR VEST' },
  { id: 'crash-burger', shop: 'burger', label: 'CRASH BURGER' },
  { id: 'double-havoc', shop: 'burger', label: 'DOUBLE HAVOC' },
  { id: 'fries', shop: 'burger', label: 'FRIES' },
];

const SHOPS: ShopDef[] = (() => {
  const P = City.PITCH, S = City.ROAD / 2 + 2.2; // inner sidewalk strip
  return [
    { id: 'gun', name: 'HAVOC GUNS', x: -S, z: S, color: 0xff8a3d, blip: '#ff8a3d' },
    { id: 'burger', name: 'CRASH BURGER', x: 2 * P + S, z: -S, color: 0xffd23f, blip: '#ffd23f' },
    { id: 'clothes', name: 'HAVOC FITS', x: -P + S, z: 4 * P - S, color: 0xc77dff, blip: '#c77dff' },
  ];
})();

const LOOK_KINDS: Array<{ kind: LookKind | 'default'; label: string }> = [
  { kind: 'default', label: 'DEFAULT' },
  { kind: 'casual', label: 'CASUAL' },
  { kind: 'business', label: 'BUSINESS' },
  { kind: 'beach', label: 'BEACH' },
  { kind: 'worker', label: 'WORKER' },
  { kind: 'gang', label: 'STREET' },
];

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

/** Walk-in street shops on foot (press E): a gun shop (ammo/armor/grenades),
 *  a burger stand (heal for cash) and a clothing store that cycles the
 *  player's look via CharacterModel and persists the chosen one. */
export class Vendors implements System {
  private icons: THREE.Mesh[] = [];
  private rings: THREE.Mesh[] = [];
  private beaconMats: THREE.MeshBasicMaterial[] = [];
  private hint: HTMLDivElement;
  private hintTitle: HTMLDivElement;
  private hintSub: HTMLDivElement;
  private menu: HTMLDivElement;
  private menuHead: HTMLDivElement;
  private menuBody: HTMLDivElement;
  private openShop: ShopDef | null = null;
  private rows: Row[] = [];
  private warnUntil = 0;
  private currentLookKind: string = 'default';
  private wornLook: Look = LOOKS.player;
  private preview: { kind: string; label: string; look: Look } | null = null;
  private previewHistory: Array<{ kind: string; label: string; look: Look }> = [];
  private historyIndex = 0;
  private rerollCount = 0;
  private dealDate = '';
  private dealItem: (typeof DEAL_ITEMS)[number] | null = null;
  private pendingDeal: (typeof DEAL_ITEMS)[number] | null = null;
  private heatCached = false;
  private cachedDealEnds = '';
  private previewAffordable = false;
  private previewShort = -1;
  private cashDirty = false;
  private cleanStreak = 0;
  private lastCleanAt = Number.NEGATIVE_INFINITY;
  private tmpColor = new THREE.Color();
  private _floaterPos = new THREE.Vector3();
  private goldColor = new THREE.Color(DEAL_GOLD);

  /** for the big map */
  readonly places = SHOPS;

  constructor(private game: Game) {
    (game as any).vendors = this;
    // Game's own 'cash' handler applies the amount after this one runs,
    // so flag the change and let update() re-check affordability next
    // tick, once player.cash actually reflects the payout.
    game.bus.on('cash', () => { this.cashDirty = true; });
    this.loadLook();

    SHOPS.forEach((s) => {
      const group = new THREE.Group();
      const pad = new THREE.Mesh(
        new THREE.CircleGeometry(TRIGGER_R, 28),
        mats.basic({ color: s.color, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      pad.rotation.x = -Math.PI / 2; pad.position.y = 0.06;
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(TRIGGER_R - 0.3, TRIGGER_R, 36),
        mats.uniqueBasic({ color: s.color, transparent: true, opacity: 0.9, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.08;
      const mat = mats.std({ color: s.color, emissive: s.color, emissiveIntensity: 1.8, roughness: 0.35 });
      const icon = s.id === 'gun'
        ? new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.18, 0.24), mat)
        : s.id === 'burger'
          ? new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.35, 20), mat)
          : new THREE.Mesh(new THREE.OctahedronGeometry(0.55), mat);
      icon.position.y = 1.6;
      const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.5, 5, 12, 1, true),
        mats.uniqueBasic({ color: s.color, transparent: true, opacity: 0.13, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }),
      );
      beacon.position.y = 2.5;
      group.add(pad, ring, icon, beacon);
      group.position.set(s.x, 0.18, s.z);
      game.gfx.scene.add(group);
      { const mk = markers(game); mk.adopt(pad); mk.adopt(ring); mk.adopt(icon); mk.adopt(beacon); }
      this.icons.push(icon);
      this.rings.push(ring);
      this.beaconMats.push(beacon.material as THREE.MeshBasicMaterial);
    });

    const ui = document.getElementById('ui') ?? document.body;
    this.hint = document.createElement('div');
    this.hint.id = 'vendor-hint';
    this.hintTitle = document.createElement('div');
    this.hintSub = document.createElement('div');
    this.hint.append(this.hintTitle, this.hintSub);
    ui.appendChild(this.hint);

    this.menu = document.createElement('div');
    this.menu.id = 'vendor-menu';
    this.menuHead = document.createElement('div');
    this.menuHead.id = 'vendor-head';
    this.menuBody = document.createElement('div');
    this.menu.append(this.menuHead, this.menuBody);
    ui.appendChild(this.menu);

    const style = document.createElement('style');
    style.textContent = `
      #vendor-hint { position:absolute; left:50%; bottom:96px; transform:translateX(-50%); pointer-events:none; opacity:0; transition:opacity .2s; text-align:center; }
      #vendor-hint.on { opacity:1; }
      #vendor-hint > div:first-child { font-family:'Bebas Neue'; font-size:24px; letter-spacing:3px; color:#ffd25a; text-shadow:0 2px 8px rgba(0,0,0,.9); }
      #vendor-hint > div:last-child { font-family:'Bebas Neue'; font-size:16px; letter-spacing:2px; color:#fff; text-shadow:0 2px 6px rgba(0,0,0,.9); }
      #vendor-menu { position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); min-width:400px; padding:14px 16px 10px; background:rgba(10,8,16,.88); border:1px solid #ffd25a; border-radius:10px; box-shadow:0 0 32px rgba(255,210,90,.3); display:none; z-index:40; pointer-events:auto; }
      #vendor-menu.on { display:block; }
      #vendor-head { font-family:'Bebas Neue'; font-size:20px; letter-spacing:3px; color:#fff; margin-bottom:8px; }
      #vendor-head.deal-low { animation:vendorDealLow 1s ease-in-out infinite alternate; }
      #vendor-hint > div:last-child.deal-low { animation:vendorDealLow 1s ease-in-out infinite alternate; }
      @keyframes vendorDealLow { from { color:#ffd25a; text-shadow:0 2px 8px rgba(255,210,90,.9); } to { color:#ff5a3d; text-shadow:0 2px 8px rgba(255,90,61,.9); } }
      .vendor-row { display:flex; align-items:center; gap:12px; padding:8px 10px; border-radius:6px; cursor:pointer; font-family:'Bebas Neue'; letter-spacing:1px; color:#fff2c4; }
      .vendor-row:hover { background:rgba(255,210,90,.2); }
      .vendor-row.cant { opacity:.45; }
      .vendor-row.current { background:rgba(255,210,90,.28); }
      .vendor-row.deal { border:1px solid #ffd25a; background:rgba(255,210,90,.14); box-shadow:0 0 12px rgba(255,210,90,.35); }
      .vendor-row.deal .vendor-price { color:#ffd25a; text-shadow:0 0 8px rgba(255,210,90,.8); }
      .vendor-row.deal .vendor-price s { color:#ffb3a0; font-size:13px; margin-right:4px; }
      .vendor-row.preview { border:1px solid #7df9a8; background:rgba(125,249,168,.16); box-shadow:0 0 12px rgba(125,249,168,.35); }
      .vendor-row.preview .vendor-sub { color:#7df9a8; }
      .vendor-row.heat { border:1px solid #ff5a4d; background:rgba(255,90,77,.12); }
      .vendor-row.heat .vendor-price { color:#ffb3a0; text-shadow:0 0 8px rgba(255,90,77,.7); }
      .vendor-row.heat .vendor-price s { color:#ffb3a0; font-size:13px; margin-right:4px; }
      .vendor-key { width:22px; height:22px; display:grid; place-items:center; border:1px solid #ffd25a; border-radius:4px; color:#ffd25a; flex:none; }
      .vendor-label { flex:1; font-size:19px; }
      .vendor-sub { font-size:14px; color:#ffd25a; }
      .vendor-price { font-size:18px; color:#7df9a8; }`;
    document.head.appendChild(style);
  }

  // ---- persistence (clothing look only) ----
  private loadLook() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { kind?: unknown; look?: unknown } | null;
      if (!d || typeof d.look !== 'object' || !d.look || typeof d.kind !== 'string') return;
      const look = d.look as Look;
      if (!isNum(look.skin) && typeof look.skin !== 'string') return;
      if (typeof look.top !== 'number' && typeof look.top !== 'string') return;
      this.currentLookKind = d.kind;
      this.wornLook = look;
      this.game.player.applyLook(look);
    } catch { /* corrupt save: keep the default look */ }
  }

  private saveLook(kind: string, look: Look) {
    this.currentLookKind = kind;
    this.wornLook = look;
    try { localStorage.setItem(KEY, JSON.stringify({ kind, look })); } catch { /* keep playing */ }
  }

  // ---- helpers ----
  private dailyDeal(): (typeof DEAL_ITEMS)[number] {
    const d = new Date();
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (key !== this.dealDate) {
      const hadPrevious = this.dealDate !== '';
      this.dealDate = key;
      let h = 0;
      for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
      this.dealItem = DEAL_ITEMS[h % DEAL_ITEMS.length];
      if (hadPrevious) this.pendingDeal = this.dealItem;
    }
    return this.dealItem!;
  }

  private dealHead(s: ShopDef, heat: boolean): string {
    const deal = this.dailyDeal();
    this.cachedDealEnds = deal.shop === s.id ? this.dealEndsLabel() : '';
    return `${s.name} · E TO CLOSE${deal.shop === s.id ? ` · ★ ${deal.label} HALF PRICE · ${this.cachedDealEnds}` : ''}${s.id === 'gun' && heat ? ' · HEAT -25%' : ''}`;
  }

  private dealRemainingMin(): number {
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
    return Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 60000));
  }

  private dealLow(): boolean { return this.dealRemainingMin() < 60; }

  /** Countdown to the real-midnight rollover of the daily deal, e.g. `DEAL ENDS IN 14:02`. */
  private dealEndsLabel(): string {
    const rem = this.dealRemainingMin();
    return `DEAL ENDS IN ${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`;
  }

  private syncDealLow(s: ShopDef): void {
    this.menuHead.classList.toggle('deal-low', s.id === this.dailyDeal().shop && this.dealLow());
  }

  private dealPrice(id: string, base: number): { price: number; deal: boolean } {
    if (id === this.dailyDeal().id) return { price: Math.floor(base / 2), deal: true };
    return { price: base, deal: false };
  }

  private wantedDiscount(): boolean { return (this.game.wanted?.level ?? 0) >= 3; }

  private copNear(x: number, z: number): boolean {
    const w = this.game.wanted;
    if (!w) return false;
    for (const u of w.units) {
      const dx = u.car.position.x - x, dz = u.car.position.z - z;
      if (dx * dx + dz * dz < 40 * 40) return true;
    }
    return false;
  }

  private gunPrice(id: string, base: number): { price: number; was?: number; deal: boolean; heat: boolean } {
    const d = this.dealPrice(id, base);
    const heat = this.wantedDiscount();
    if (!heat) return { price: d.price, was: d.deal ? base : undefined, deal: d.deal, heat: false };
    return { price: Math.floor(d.price * 0.75), was: base, deal: d.deal, heat: true };
  }

  private warn(big: string, small: string) {
    if (this.game.time < this.warnUntil) return;
    this.warnUntil = this.game.time + 2;
    this.game.bus.emit('toast', { big, small });
  }

  private pay(price: number, label: string): boolean {
    const g = this.game;
    if (!charge(g, price, 'street vendor')) { this.warn('NOT ENOUGH CASH', `${label} costs $${price.toLocaleString()}`); return false; }
    return true;
  }

  private bought(s: ShopDef, label: string, small: string, heat = false) {
    const g = this.game;
    g.shake = Math.max(g.shake, 0.015);
    (g as any).fx?.emit?.('sparks', new THREE.Vector3(s.x, 1.2, s.z), { count: 12, intensity: 0.9 });
    if (heat && this.copNear(s.x, s.z)) {
      this.cleanStreak = 0; this.lastCleanAt = Number.NEGATIVE_INFINITY;
      g.bus.emit('toast', { big: 'COP SAW YOU', small: `${small} · they don't ask questions` });
    } else if (heat) {
      this.cleanStreak = g.time - this.lastCleanAt <= 60 ? this.cleanStreak + 1 : 1;
      this.lastCleanAt = g.time;
      if (this.cleanStreak >= 2) {
        this.cleanStreak = 0; this.lastCleanAt = Number.NEGATIVE_INFINITY;
        g.bus.emit('cash', { amount: 50, reason: 'clean getaway streak' });
        g.bus.emit('toast', { big: 'CLEAN STREAK ×2', small: `${label} · ${small} · $50 TIP · NO COP IN SIGHT` });
      } else {
        g.bus.emit('toast', { big: 'CLEAN GETAWAY', small: `${label} · ${small} · NO COP IN SIGHT` });
      }
    } else g.bus.emit('toast', { big: label, small });
  }

  // ---- shop menus ----
  private gunRows(s: ShopDef): Row[] {
    const g = this.game;
    const ammo = (key: string, rounds: number, base: number, label: string) => {
      const { price, was, deal, heat } = this.gunPrice(key, base);
      return {
        id: key, label, sub: `${deal ? '★ DEAL · ' : ''}${heat ? 'HEAT -25% · ' : ''}+${rounds} RESERVE`, price, was, deal, heat,
        action: () => { if (!(g as any).weapons) return; if (!this.pay(price, label)) return; (g as any).weapons.give(key, rounds); this.bought(s, `${label} STASHED`, `-$${price} · +${rounds} reserve${deal ? ' · DEAL!' : ''}${heat ? ' · HEAT -25%' : ''}`, heat); this.refreshMenu(); },
      };
    };
    const gp = this.gunPrice('grenades', 90);
    const ap = this.gunPrice('armor', 150);
    return [
      ammo('pistol', 60, 80, 'VIPER 9MM'),
      ammo('smg', 120, 140, 'HORNET SMG'),
      ammo('shotgun', 24, 140, 'BOOMSTICK'),
      ammo('rifle', 120, 180, 'AR-RATTLER'),
      ammo('rpg', 3, 400, 'PARTY STARTER'),
      { id: 'grenades', label: 'GRENADES', sub: `${gp.deal ? '★ DEAL · ' : ''}${gp.heat ? 'HEAT -25% · ' : ''}+3`, price: gp.price, was: gp.was, deal: gp.deal, heat: gp.heat, action: () => { const w = (g as any).weapons; if (!w) return; if (!this.pay(gp.price, 'GRENADES')) return; w.grenades.count += 3; this.bought(s, 'GRENADES STASHED', `-$${gp.price} · +3${gp.deal ? ' · DEAL!' : ''}${gp.heat ? ' · HEAT -25%' : ''}`, gp.heat); this.refreshMenu(); } },
      { id: 'armor', label: 'ARMOR VEST', sub: `${ap.deal ? '★ DEAL · ' : ''}${ap.heat ? 'HEAT -25% · ' : ''}+50 ARMOR`, price: ap.price, was: ap.was, deal: ap.deal, heat: ap.heat, action: () => { if (!this.pay(ap.price, 'ARMOR VEST')) return; g.player.armor = Math.min(100, g.player.armor + 50); this.bought(s, 'ARMOR UP', `-$${ap.price} · armor ${Math.round(g.player.armor)}${ap.deal ? ' · DEAL!' : ''}${ap.heat ? ' · HEAT -25%' : ''}`, ap.heat); this.refreshMenu(); } },
    ];
  }

  private burgerRows(s: ShopDef): Row[] {
    const g = this.game;
    const heal = (id: string, label: string, amount: number, base: number) => {
      const { price, deal } = this.dealPrice(id, base);
      return {
        id, label, sub: deal ? `★ DEAL · +${amount} HEALTH` : `+${amount} HEALTH`, price, was: deal ? base : undefined, deal,
        action: () => {
          const max = (g.player as any).maxHealth ?? 100;
          if (g.player.health >= max) { this.warn('FULL HEALTH', 'You are already topped up'); return; }
          if (!this.pay(price, label)) return;
          g.player.health = Math.min(max, g.player.health + amount);
          this.bought(s, 'TASTY', `-$${price} · +${amount} health${deal ? ' · DEAL!' : ''}`);
          this.refreshMenu();
        },
      };
    };
    return [heal('crash-burger', 'CRASH BURGER', 35, 10), heal('double-havoc', 'DOUBLE HAVOC', 60, 20), heal('fries', 'FRIES', 20, 8)];
  }

  private clothesRows(s: ShopDef): Row[] {
    return LOOK_KINDS.map((entry) => ({
      label: entry.label,
      sub: this.preview?.kind === entry.kind ? IS_TOUCH ? 'PREVIEWING — TAP AGAIN TO BUY' : `PREVIEWING — ENTER TO BUY · R REROLL${this.rerollCount > 0 ? ` ×${this.rerollCount}` : ''}${this.previewHistory.length > 1 ? ' · TAB HISTORY' : ''}` : entry.kind === this.currentLookKind ? 'WEARING' : 'PREVIEW · FREE',
      price: LOOK_PRICE,
      action: () => this.previewLook(entry),
    }));
  }

  private pushHistory(p: { kind: string; label: string; look: Look }) {
    this.previewHistory.unshift(p);
    if (this.previewHistory.length > 3) this.previewHistory.length = 3;
    this.historyIndex = 0;
  }

  private clearHistory() {
    this.previewHistory = [];
    this.historyIndex = 0;
  }

  /** `Tab` while previewing: cycle back through the last 3 previewed looks, wrapping to the newest. */
  private cycleHistory() {
    if (!this.preview || this.previewHistory.length < 2) return;
    this.historyIndex = (this.historyIndex + 1) % this.previewHistory.length;
    const p = this.previewHistory[this.historyIndex];
    this.preview = p;
    this.game.player.applyLook(p.look);
    this.refreshMenu();
  }

  /** Number key / click previews a fresh generated look on the player — no charge, no persist. */
  private previewLook(entry: { kind: LookKind | 'default'; label: string }) {
    if (entry.kind === 'default' && this.currentLookKind === 'default' && !this.preview) { this.warn('ALREADY WEARING', entry.label); return; }
    const look: Look = entry.kind === 'default' ? LOOKS.player : randomLook(entry.kind, false);
    this.rerollCount = 0;
    this.preview = { kind: entry.kind, label: entry.label, look };
    this.pushHistory(this.preview);
    this.game.player.applyLook(look);
    this.refreshMenu();
  }

  /** `R` while previewing: regenerate a fresh variant of the same kind, keeping the menu open. */
  private regeneratePreview() {
    const p = this.preview;
    if (!p) return;
    if (p.kind === 'default') { this.warn('FIXED LOOK', 'DEFAULT has no variants'); return; }
    const prev = JSON.stringify(p.look);
    let look: Look = randomLook(p.kind as LookKind, false);
    for (let i = 0; i < 5 && JSON.stringify(look) === prev; i++) look = randomLook(p.kind as LookKind, false);
    this.rerollCount++;
    this.preview = { kind: p.kind, label: p.label, look };
    this.pushHistory(this.preview);
    this.game.player.applyLook(look);
    (this.game as any).floaters?.spawn?.(`NEW ${p.label} · REROLL ×${this.rerollCount}`, this._floaterPos.copy(this.game.player.position).setY(this.game.player.position.y + 2.2), '#c77dff', 1.15);
    this.refreshMenu();
  }

  private cancelPreview() {
    if (!this.preview) return;
    this.preview = null;
    this.rerollCount = 0;
    this.clearHistory();
    this.game.player.applyLook(this.wornLook);
    if (this.openShop?.id === 'clothes') this.refreshMenu();
  }

  private buyPreview() {
    const p = this.preview, s = this.openShop;
    if (!p || !s) return;
    if (this.game.player.cash < LOOK_PRICE) { this.warn('NEED $25', `${p.label} costs $${LOOK_PRICE} — earn more cash`); return; }
    if (!this.pay(LOOK_PRICE, p.label)) return;
    this.preview = null;
    this.rerollCount = 0;
    this.clearHistory();
    this.game.player.applyLook(p.look);
    this.saveLook(p.kind, p.look);
    this.bought(s, 'NEW FIT', `-$${LOOK_PRICE} · ${p.label} — persisted`);
    this.refreshMenu();
  }

  private buildRows(s: ShopDef): Row[] {
    return s.id === 'gun' ? this.gunRows(s) : s.id === 'burger' ? this.burgerRows(s) : this.clothesRows(s);
  }

  private open(s: ShopDef) {
    this.openShop = s;
    this.heatCached = this.wantedDiscount();
    this.menuHead.textContent = this.dealHead(s, this.heatCached);
    this.syncDealLow(s);
    this.refreshMenu();
    this.menu.classList.add('on');
  }

  private close() {
    const hadPreview = !!this.preview;
    this.openShop = null;
    this.menu.classList.remove('on');
    if (hadPreview) { this.preview = null; this.rerollCount = 0; this.clearHistory(); this.game.player.applyLook(this.wornLook); }
  }

  private refreshMenu() {
    if (!this.openShop) return;
    if (this.openShop.id === 'clothes') {
      this.previewAffordable = this.game.player.cash >= LOOK_PRICE;
      const short = LOOK_PRICE - this.game.player.cash;
      this.previewShort = !this.previewAffordable && short <= 20 ? short : -1;
      const hist = this.previewHistory.length > 1 ? ` · TAB HISTORY ${this.historyIndex + 1}/${this.previewHistory.length}` : '';
      const rerolls = this.rerollCount > 0 ? ` · REROLL ×${this.rerollCount}` : '';
      this.menuHead.textContent = this.preview
        ? this.game.player.cash < LOOK_PRICE
          ? `${this.openShop.name} · PREVIEWING ${this.preview.label} — NEED $${LOOK_PRICE}${this.previewShort >= 0 ? ` · SHORT $${this.previewShort}` : ''} · R REROLL${rerolls}${hist} · E CANCEL`
          : `${this.openShop.name} · PREVIEWING ${this.preview.label} — ENTER BUY $${LOOK_PRICE} · R REROLL${rerolls}${hist} · E CANCEL`
        : `${this.openShop.name} · 1-6 PREVIEW · ENTER BUY · E CLOSE`;
    }
    this.rows = this.buildRows(this.openShop);
    this.menuBody.replaceChildren();
    const cash = this.game.player.cash;
    this.rows.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'vendor-row' + (cash < r.price ? ' cant' : '') + (this.openShop?.id === 'clothes' && LOOK_KINDS[i]?.kind === this.currentLookKind ? ' current' : '') + (this.preview?.kind === LOOK_KINDS[i]?.kind ? ' preview' : '') + (r.deal ? ' deal' : '') + (r.heat ? ' heat' : '');
      row.innerHTML = `<span class="vendor-key">${i + 1}</span><span class="vendor-label">${r.label}</span><span class="vendor-sub">${r.sub}</span><span class="vendor-price">${r.was !== undefined ? `<s>$${r.was.toLocaleString()}</s>` : ''}$${r.price.toLocaleString()}${r.deal ? ' ★' : ''}${r.heat ? ' -25%' : ''}</span>`;
      // phones: tapping the row you are previewing again buys it (keyboard keeps Enter / R / Tab)
      row.addEventListener('click', () => { if (IS_TOUCH && this.openShop?.id === 'clothes' && this.preview && this.preview.kind === LOOK_KINDS[i]?.kind) this.buyPreview(); else r.action(); });
      this.menuBody.appendChild(row);
    });
  }

  private nearShop(): ShopDef | null {
    const p = this.game.player.position;
    for (const s of SHOPS) {
      const dx = p.x - s.x, dz = p.z - s.z;
      if (dx * dx + dz * dz < TRIGGER_R * TRIGGER_R) return s;
    }
    return null;
  }

  private nearAnyShop(): boolean {
    const p = this.game.player.position;
    for (const s of SHOPS) {
      const dx = p.x - s.x, dz = p.z - s.z;
      if (dx * dx + dz * dz < BLIP_R * BLIP_R) return true;
    }
    return false;
  }

  private flushPendingDeal() {
    if (!this.pendingDeal || !this.nearAnyShop()) return;
    const deal = this.pendingDeal;
    this.pendingDeal = null;
    const shop = SHOPS.find((s) => s.id === deal.shop);
    this.game.bus.emit('toast', { big: 'NEW DEAL TODAY', small: `★ ${deal.label} HALF PRICE at ${shop ? shop.name : deal.shop}` });
  }

  update(dt: number) {
    const g = this.game;
    const dealShop = g.started ? this.dailyDeal().shop : null;
    let reducedMotion = false;
    try { const rm = localStorage.getItem('havocbay-reduce-motion'); reducedMotion = !!rm && rm !== '0' && rm !== 'false'; } catch { /* storage unavailable */ }
    SHOPS.forEach((s, i) => {
      this.icons[i].rotation.y += dt * 2.2;
      this.icons[i].position.y = 1.6 + Math.sin(g.time * 2.4 + i * 2.1) * 0.16;
      const isDeal = dealShop === s.id;
      const wave = 0.5 + 0.5 * Math.sin(g.time * 4 + i * 0.7);
      const pulse = isDeal && reducedMotion ? 1 : isDeal ? 1 + wave * 0.22 : 1 + Math.sin(g.time * 3 + i) * 0.08;
      this.rings[i].scale.set(pulse, pulse, 1);
      const ringMat = this.rings[i].material as THREE.MeshBasicMaterial;
      if (isDeal) {
        if (reducedMotion) {
          ringMat.color.copy(this.goldColor);
          ringMat.opacity = 0.95;
        } else {
          ringMat.color.copy(this.tmpColor.setHex(s.color).lerp(this.goldColor, wave));
          ringMat.opacity = 0.9 + wave * 0.1;
        }
      } else {
        ringMat.color.setHex(s.color);
        ringMat.opacity = 0.9;
      }
      const beaconMat = this.beaconMats[i];
      if (beaconMat) {
        if (isDeal) {
          if (reducedMotion) { beaconMat.color.copy(this.goldColor); beaconMat.opacity = 0.28; }
          else { beaconMat.color.copy(this.tmpColor.setHex(s.color).lerp(this.goldColor, wave)); beaconMat.opacity = 0.13 + wave * 0.15; }
        } else { beaconMat.color.setHex(s.color); beaconMat.opacity = 0.13; }
      }
      const dx = g.player.position.x - s.x, dz = g.player.position.z - s.z;
      if (dx * dx + dz * dz < BLIP_R * BLIP_R) g.frameBlips.push({ x: s.x, z: s.z, color: s.blip });
    });

    if (!g.started || g.dead || g.player.vehicle || (g as any).photoMode?.active || (g as any).pauseMenu?.isOpen || (g as any).phone?.open || (g as any).save?.mode) {
      if (this.openShop) this.close();
      this.hint.classList.remove('on');
      return;
    }

    this.flushPendingDeal();
    const near = this.nearShop();
    if (this.openShop) {
      if (!near || near.id !== this.openShop.id) { this.close(); this.hint.classList.remove('on'); return; }
      if (this.openShop.id === 'clothes' && this.preview) {
        // Cash may have crossed $25 since the head was rendered (cash bus
        // event, cheat, direct grant): flip NEED $25 <-> ENTER BUY live.
        const afford = g.player.cash >= LOOK_PRICE;
        const short = LOOK_PRICE - g.player.cash;
        const wantShort = !afford && short <= 20 ? short : -1;
        if (afford !== this.previewAffordable || wantShort !== this.previewShort) this.refreshMenu();
        this.cashDirty = false;
      }
      if (this.openShop.id !== 'clothes') {
        const heat = this.wantedDiscount();
        if (heat !== this.heatCached) { this.heatCached = heat; this.menuHead.textContent = this.dealHead(this.openShop, heat); this.syncDealLow(this.openShop); this.refreshMenu(); }
        else if (this.dailyDeal().shop === this.openShop.id) {
          const next = this.dealEndsLabel();
          if (next !== this.cachedDealEnds) { this.menuHead.textContent = this.dealHead(this.openShop, heat); this.syncDealLow(this.openShop); }
        }
      }
      this.hint.classList.remove('on');
      if (g.input.pressed('KeyE')) { this.cancelPreview(); this.close(); return; }
      if (this.openShop.id === 'clothes' && this.preview && g.input.pressed('Enter')) { this.buyPreview(); return; }
      if (this.openShop.id === 'clothes' && this.preview && g.input.pressed('KeyR')) { this.regeneratePreview(); return; }
      if (this.openShop.id === 'clothes' && this.preview && g.input.pressed('Tab')) { this.cycleHistory(); return; }
      this.rows.forEach((r, i) => { if (g.input.pressed(`Digit${i + 1}`)) r.action(); });
      return;
    }
    if (!near) { this.hint.classList.remove('on'); return; }
    this.hintTitle.textContent = `${near.name} · E — OPEN`;
    const deal = this.dailyDeal();
    this.hintSub.classList.toggle('deal-low', deal.shop === near.id && this.dealLow());
    this.hintSub.textContent = near.id === 'gun' && (this.game.wanted?.level ?? 0) === 2
      ? `1 MORE STAR FOR -25%${deal.shop === near.id ? ` · ★ ${deal.label} HALF PRICE` : ''}`
      : deal.shop === near.id ? `★ TODAY'S DEAL: ${deal.label} — HALF PRICE · ${this.dealEndsLabel()}` : near.id === 'gun' && this.wantedDiscount() ? 'HEAT -25% — THEY DON\'T ASK QUESTIONS' : near.id === 'gun' ? 'AMMO · ARMOR · GRENADES' : near.id === 'burger' ? 'HEAL UP FOR CASH' : 'CHANGE YOUR LOOK';
    this.hint.classList.toggle('on', !hasInteract(g));
    if (offerOrLegacy(g, { id: 'vendor-' + near.id, x: near.x, y: 1, z: near.z, r: TRIGGER_R, label: `${near.name} — OPEN`, act: () => this.open(near) })) this.open(near);
  }
}
