import type { Game, System, Blip } from '../core/Game';

interface FrontDef {
  id: string;
  name: string;
  cx: number;
  cz: number;
  dx: number;
  dz: number;
  price: number;
  income: number;
}

interface OwnedEntry {
  stash?: number;
  lastDay?: number;
  raidDay?: number;
}

interface CollectedStore {
  sid: number;
  days: Record<string, number>;
}

interface Row {
  t: string;
  s?: string;
  c?: string;
  dim?: boolean;
  act?: () => void;
}

const NS = 'business-fronts';
const NS_BUSINESS = 'business';
const VISIT_TTL = 12;
const SNAP_PERIOD = 1.5;

const FALLBACK: FrontDef[] = [
  { id: 'laundromat', name: 'Tide & Spin Laundromat', cx: -142, cz: 101, dx: -142, dz: 93, price: 10000, income: 700 },
  { id: 'carwash', name: 'Spray & Repair Car Wash', cx: 88.4, cz: 41, dx: 88.4, dz: 41, price: 12500, income: 900 },
  { id: 'arcade', name: 'Pixel & Pixels Arcade', cx: 123, cz: -123, dx: 115, dz: -123, price: 10000, income: 1300 },
  { id: 'bowling', name: 'Strike & Gutter Bowling', cx: -123, cz: 123, dx: -123, dz: 131, price: 10000, income: 1250 },
  { id: 'cinema', name: 'Rialto Cinema', cx: 205, cz: -41, dx: 205, dz: -33, price: 15000, income: 1650 },
  { id: 'club', name: 'Club Marea', cx: -128, cz: 1918, dx: -141, dz: 1918, price: 15000, income: 1700 },
];

export class BusinessFronts implements System {
  private game: Game;
  private defs: FrontDef[] = FALLBACK.map((d) => ({ ...d }));
  private ownedIds = new Set<string>();
  private stashes = new Map<string, number>();
  private liveOwned = false;
  private collected = new Map<string, number>();
  private sid = Math.floor(Math.random() * 1e9) + 1;
  private daySeq = 0;
  private prevTod: number;
  private snapTimer = 0;
  private visitDef: FrontDef | null = null;
  private visitT = 0;
  private lastRowsAt = -1e9;
  private blip: Blip = { x: 0, z: 0, color: '#ffd23f', size: 10 };
  private disposed = false;

  constructor(game: Game) {
    this.game = game;
    (game as any).businessFronts = this;
    this.prevTod = game.gfx.timeOfDay;
    this.loadCollected();
    this.refreshSnapshot();
    this.registerPhone();
  }

  private profile(): { get?: <T>(ns: string, key: string, def: T) => T; set?: (ns: string, key: string, value: unknown) => boolean } | undefined {
    try { return (this.game as any).profile; } catch { return undefined; }
  }

  private loadCollected(): void {
    try {
      const p = this.profile();
      const d = p?.get ? (p.get as (...args: unknown[]) => unknown)(NS, 'collected', undefined) as CollectedStore | undefined : undefined;
      if (d && d.sid === this.sid && d.days && typeof d.days === 'object') {
        for (const [k, v] of Object.entries(d.days)) if (Number.isFinite(v)) this.collected.set(k, Math.floor(v));
      }
    } catch { /* start fresh */ }
  }

  private saveCollected(): void {
    try {
      const days: Record<string, number> = {};
      for (const [k, v] of this.collected) days[k] = v;
      this.profile()?.set?.(NS, 'collected', { sid: this.sid, days } satisfies CollectedStore);
    } catch { /* keep playing */ }
  }

  private refreshSnapshot(): void {
    const b: any = (() => { try { return (this.game as any).businesses; } catch { return undefined; } })();
    try {
      const defs = b?.defs as FrontDef[] | undefined;
      if (Array.isArray(defs)) {
        for (const d of defs) {
          const mine = this.defs.find((x) => x.id === d.id);
          if (mine) {
            if (typeof d.dx === 'number') mine.dx = d.dx;
            if (typeof d.dz === 'number') mine.dz = d.dz;
            if (typeof d.cx === 'number') mine.cx = d.cx;
            if (typeof d.cz === 'number') mine.cz = d.cz;
            if (typeof d.income === 'number' && d.income > 0) mine.income = d.income;
            if (typeof d.price === 'number' && d.price > 0) mine.price = d.price;
          }
        }
      }
    } catch { /* fallback doors stand */ }
    this.ownedIds.clear();
    this.stashes.clear();
    this.liveOwned = false;
    try {
      const owned = b?.owned as Map<string, OwnedEntry> | undefined;
      if (owned && typeof owned.has === 'function') {
        this.liveOwned = true;
        for (const [id, st] of owned) {
          this.ownedIds.add(id);
          this.stashes.set(id, typeof st?.stash === 'number' && Number.isFinite(st.stash) ? Math.max(0, Math.floor(st.stash)) : 0);
        }
        return;
      }
    } catch { /* profile fallback below */ }
    try {
      const p = this.profile();
      const raw = p?.get ? (p.get as (...args: unknown[]) => unknown)(NS_BUSINESS, 'owned', undefined) as Record<string, OwnedEntry> | undefined : undefined;
      if (raw && typeof raw === 'object') {
        for (const [id, st] of Object.entries(raw)) {
          if (st && typeof st.stash === 'number' && Number.isFinite(st.stash)) {
            this.ownedIds.add(id);
            this.stashes.set(id, Math.max(0, Math.floor(st.stash)));
          }
        }
      }
    } catch { /* no owned fronts known */ }
  }

  private multiplierOf(id: string, prop: string): number {
    try {
      const owner = (this.game as any)[prop];
      const fn = owner?.incomeMultiplier;
      if (typeof fn === 'function') {
        const m = fn.call(owner, id);
        if (typeof m === 'number' && Number.isFinite(m) && m > 0) return m;
      }
    } catch { /* base income only */ }
    return 1;
  }

  private incomeOf(def: FrontDef): number {
    return Math.max(1, Math.round(def.income * this.multiplierOf(def.id, 'businessUpgrades') * this.multiplierOf(def.id, 'businessStaff')));
  }

  private stashOf(id: string): number {
    try {
      const st = (this.game as any).businesses?.owned?.get?.(id) as OwnedEntry | undefined;
      if (st && typeof st.stash === 'number') return Math.max(0, Math.floor(st.stash));
    } catch { /* snapshot below */ }
    return this.stashes.get(id) ?? 0;
  }

  private drainStash(id: string, amount: number): void {
    try {
      const b: any = (this.game as any).businesses;
      const st = b?.owned?.get?.(id) as OwnedEntry | undefined;
      if (st && typeof st.stash === 'number') {
        st.stash = Math.max(0, st.stash - amount);
        this.stashes.set(id, st.stash);
        if (typeof b?.save === 'function') b.save();
        return;
      }
    } catch { /* profile below */ }
    try {
      const p = this.profile();
      const raw = (p?.get ? (p.get as (...args: unknown[]) => unknown)(NS_BUSINESS, 'owned', undefined) as Record<string, OwnedEntry> | undefined : undefined) ?? {};
      const cur = raw[id];
      if (cur) {
        cur.stash = Math.max(0, Math.floor(cur.stash ?? 0) - amount);
        this.profile()?.set?.(NS_BUSINESS, 'owned', raw);
      }
    } catch { /* keep playing */ }
    this.stashes.set(id, Math.max(0, (this.stashes.get(id) ?? 0) - amount));
  }

  private collect(id: string): void {
    if (this.disposed) return;
    const def = this.defs.find((d) => d.id === id);
    if (!def) return;
    if (!this.ownedIds.has(id)) {
      this.game.hud.toast('NOT YOUR FRONT', `${def.name} is for sale - visit its door to buy it`);
      return;
    }
    if (this.collected.get(id) === this.daySeq) {
      this.game.hud.toast('ALREADY COLLECTED', `${def.name} - next takings at 06:00`);
      return;
    }
    const stash = this.stashOf(id);
    if (stash <= 0) {
      this.game.hud.toast('NO TAKINGS YET', `${def.name} - the next day lands at 06:00`);
      return;
    }
    const amount = Math.min(this.incomeOf(def), stash);
    this.drainStash(id, amount);
    this.collected.set(id, this.daySeq);
    this.saveCollected();
    this.game.bus.emit('cash', { amount, reason: `fronts:${id}` });
    this.game.hud.toast('FRONT COLLECTED', `${def.name} - +${amount} dollars for the day`);
  }

  private visit(def: FrontDef): void {
    if (this.disposed) return;
    this.visitDef = def;
    this.visitT = VISIT_TTL;
    this.blip.x = def.dx;
    this.blip.z = def.dz;
    (this.game as any).waypoint = { x: def.dx, z: def.dz };
    this.game.hud.toast('BLIP SET', `${def.name} - ${Math.round(Math.hypot(this.game.player.position.x - def.dx, this.game.player.position.z - def.dz))} m to the door`);
    try { (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position }); } catch { /* silent */ }
  }

  private registerPhone(): void {
    const phone: any = (() => { try { return (this.game as any).phone; } catch { return undefined; } })();
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'fronts', name: 'FRONTS', glyph: 'F',
        bg: 'linear-gradient(135deg,#ffd23f,#e08a00)',
        rows: () => this.phoneRows(),
      });
    } catch { /* door offers still work */ }
  }

  private phoneRows(): Row[] {
    this.lastRowsAt = this.game.time;
    this.refreshSnapshot();
    const p = this.game.player.position;
    const rows: Row[] = [
      { t: `FRONTS ${this.ownedIds.size} / ${this.defs.length} OWNED`, c: '#ffd23f',
        s: `Cash ${Math.floor(this.game.player.cash)} dollars - next takings at 06:00` },
    ];
    for (const def of this.defs) {
      const dist = Math.round(Math.hypot(p.x - def.dx, p.z - def.dz));
      if (!this.ownedIds.has(def.id)) {
        rows.push({ t: def.name, c: '#39c8ff', s: `FOR SALE ${def.price} dollars - ${this.incomeOf(def)} dollars a day - ${dist} m`, act: () => this.visit(def) });
        continue;
      }
      const income = this.incomeOf(def);
      const stash = this.stashOf(def.id);
      const done = this.collected.get(def.id) === this.daySeq;
      rows.push({ t: def.name, c: '#ffd23f', dim: true, s: `${income} dollars a day - stash ${stash} dollars${done ? ' - collected today' : ''}` });
      rows.push({ t: `Collect - ${Math.min(income, stash)} dollars`, c: '#7dff8a',
        s: done ? 'Already collected - back at 06:00' : `Bank one day from the stash - ${dist} m`,
        dim: done || stash <= 0, act: () => this.collect(def.id) });
      rows.push({ t: 'Visit door', c: '#9ae6ff', s: `${dist} m - blip to the door`, act: () => this.visit(def) });
    }
    return rows;
  }

  update(dt: number): void {
    if (this.disposed) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod < 6 && tod >= 6 && tod - this.prevTod < 2) this.daySeq++;
    this.prevTod = tod;
    this.snapTimer -= dt;
    if (this.snapTimer <= 0) { this.snapTimer = SNAP_PERIOD; this.refreshSnapshot(); }
    if (this.visitT > 0) {
      this.visitT -= dt;
      if (this.visitDef) {
        this.blip.x = this.visitDef.dx;
        this.blip.z = this.visitDef.dz;
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return {
      active: true,
      visible: this.visitT > 0 || this.game.time - this.lastRowsAt < 3,
      fronts: this.defs.length,
      owned: this.ownedIds.size,
      live: this.liveOwned,
      day: this.daySeq,
      visit: this.visitDef ? this.visitDef.id : '',
      visitT: Math.max(0, Math.ceil(this.visitT)),
    };
  }

  dispose(): void {
    this.disposed = true;
    this.visitT = 0;
    this.visitDef = null;
    delete (this.game as any).businessFronts;
  }
}
