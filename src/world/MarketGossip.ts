/**
 * S486 — Market gossip: the stalls talk about you. A reputation layer over the
 * existing NightMarket (avenue z=0, 18:00-02:00) and Saturday Rows
 * (RoomFarmersMarket, exterior frontage, 07:00-14:00) only — no new market.
 * When the player (or the stream camera) is within 20 m of a stall, a vendor or
 * shopper pops a speech bubble (ChatBubbles-style white card, text only) with one
 * of 20 original lines generated from live state: respect rank, max wanted this
 * session, businesses owned, or a recent crime / big score. Three positive
 * mentions in one in-game day unlock a 10% discount flag for that market;
 * three heat mentions shut the vendors down for 10 real minutes. DOM-only:
 * a pool of 4 bubbles, zero new draw calls, and no work outside market hours,
 * indoors, or beyond 600 m of both markets. debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { interiorOcclusion } from './Interiors';

type Market = 'night' | 'rows';
type Sentiment = 'positive' | 'heat' | 'neutral';

interface StallDef {
  market: Market;
  x: number;
  z: number;
  nextAt: number; // game.time (real seconds) before which this stall stays quiet
}

interface Bubble {
  el: HTMLDivElement;
  active: boolean;
  born: number; // performance.now() ms
  life: number; // ms
  x: number; y: number; z: number;
  shown: boolean;
  left: number; top: number; opacity: number;
}

interface Snapshot {
  rankName: string;
  respect: number;
  maxWanted: number;
  owned: number;
  recent: string; // last crime kind / big score label, '' if none
}

const POOL = 4;
const BUBBLE_LIFE = 4200;
const STALL_RADIUS = 20;
const STALL_COOLDOWN = 20; // seconds per stall
const GLOBAL_GAP = 2.2; // seconds between any two bubbles
const SPEAKERS = ['Marta the vendor', 'Old Tomas', 'Priya', 'The ring-toss kid', 'A honey seller', 'Lenny', 'A shopper in yellow', 'The flower lady', 'Dana', 'A kid with a basket'];

function nightOpen(h: number) { return h >= 18 || h < 2; }
function rowsOpen(h: number) { return h >= 7 && h < 14; }

/** 20 original lines, parameterised by live state. Sentiment drives consequences. */
const LINES: { kind: Sentiment; text: (s: Snapshot) => string }[] = [
  { kind: 'positive', text: (s) => `Word travels: a ${s.rankName} who pays up front, every time.` },
  { kind: 'positive', text: (s) => `They say that one runs ${s.owned > 0 ? `${s.owned} front${s.owned === 1 ? '' : 's'}` : 'a clean little empire'} and still tips the stall folk.` },
  { kind: 'positive', text: (s) => `Careful with the good stock — that legend of ${s.respect} respect is real.` },
  { kind: 'positive', text: (s) => `I heard they helped a stranger and bought the whole row a snack. ${s.rankName} energy.` },
  { kind: 'positive', text: (s) => `Best customer of the season, they call them. Cash, no haggle, no trouble.` },
  { kind: 'positive', text: (s) => `A ${s.rankName} who actually reads the stall signs. Respect where it is due.` },
  { kind: 'positive', text: (s) => `My cousin swears they left a gold coin on the counter. Probably just polite.` },
  { kind: 'positive', text: (s) => `If the bay has a face, that one is it. ${s.rankName}, and proud of it.` },
  { kind: 'heat', text: (s) => `Shh — ${s.maxWanted} stars behind them, and counting. Keep your change close.` },
  { kind: 'heat', text: (s) => `That trouble-magnet over there? ${s.recent ? `The ${s.recent} was all over the bay.` : 'Cops were circling before breakfast.'}` },
  { kind: 'heat', text: (s) => `Do not lend them anything. ${s.maxWanted > 0 ? `${s.maxWanted} stars is a lot of trouble to rent.` : 'Trust me on this one.'}` },
  { kind: 'heat', text: (s) => `The patrol cars know that jacket. Heard it at ${s.recent ? `the ${s.recent}` : 'the docks'}.` },
  { kind: 'heat', text: (s) => `They did not pay for the last thing they took. ${s.maxWanted > 1 ? 'Stars, stars everywhere.' : 'Just saying.'}` },
  { kind: 'heat', text: (s) => `Quiet. ${s.recent ? `After the ${s.recent},` : 'After all that noise,'} nobody wants a second showing.` },
  { kind: 'neutral', text: () => `The lanterns do this every night. People just need someone to talk to.` },
  { kind: 'neutral', text: () => `Fresh skewers, cold drinks, warm gossip. That is the whole menu.` },
  { kind: 'neutral', text: (s) => `New face? ${s.respect > 0 ? `No — ${s.rankName}, we have heard the name.` : 'Welcome to the row. Mind the puddles.'}` },
  { kind: 'neutral', text: () => `The tide brought in good fish again. The stalls eat well tonight.` },
  { kind: 'neutral', text: () => `Ring toss is rigged, by the way. By exactly one ring. Do not tell the kid.` },
  { kind: 'neutral', text: (s) => `Haggling is a sport here. ${s.owned > 0 ? 'They own half the bay and still haggle.' : 'Everyone bargains. Everyone.'}` },
];

export class MarketGossip implements System {
  private stalls: StallDef[] = [];
  private pool: Bubble[] = [];
  private visible = false;
  private active = false;
  private mentions = 0;
  private positive: Record<Market, number> = { night: 0, rows: 0 };
  private heat: Record<Market, number> = { night: 0, rows: 0 };
  private discount: Record<Market, boolean> = { night: false, rows: false };
  private shutterUntil: Record<Market, number> = { night: 0, rows: 0 };
  private nextGlobal = 0;
  private maxWanted = 0;
  private recent = '';
  private recentAt = -999;
  private prevTod = -1;
  private day = 0;
  private proj = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).marketGossip = this;
    // NightMarket stalls: same layout formula as src/world/NightMarket.ts.
    for (let i = 0; i < 14; i++) {
      this.stalls.push({ market: 'night', x: -164 + i * (328 / 13), z: (i % 2 ? 1 : -1) * 11.8, nextAt: 0 });
    }
    // Saturday Rows: exterior frontage points only (bubbles are never indoors).
    for (const u of [-9, -4.5, 0, 4.5, 9]) this.stalls.push({ market: 'rows', x: -123 + u, z: 369 + 7 + 1.5, nextAt: 0 });

    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:25;overflow:hidden';
    for (let i = 0; i < POOL; i++) {
      const el = document.createElement('div');
      el.style.cssText = 'position:absolute;left:0;top:0;display:none;max-width:min(260px,60vw);padding:7px 11px;background:#fff;color:#111;border-radius:12px;font:600 15px/1.25 Rajdhani,system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.35);white-space:normal;overflow-wrap:anywhere;will-change:transform,opacity';
      const tail = document.createElement('span');
      tail.style.cssText = 'position:absolute;left:50%;bottom:-7px;margin-left:-7px;border:7px solid transparent;border-bottom:0;border-top-color:#fff';
      el.appendChild(tail);
      wrap.appendChild(el);
      this.pool.push({ el, active: false, born: 0, life: BUBBLE_LIFE, x: 0, y: 0, z: 0, shown: false, left: -1, top: -1, opacity: -1 });
    }
    (document.getElementById('ui') ?? document.body).appendChild(wrap);

    try {
      this.game.bus.on('wantedChanged', (e) => { if (typeof e.level === 'number') this.maxWanted = Math.max(this.maxWanted, e.level); });
      this.game.bus.on('crime', (e) => { this.recent = e.kind || 'scuffle'; this.recentAt = this.game.time; });
      this.game.bus.on('cash', (e) => {
        if (e.amount >= 400 && /heist|jewel|art|vault|rob|score|haul/i.test(e.reason || '')) { this.recent = e.reason; this.recentAt = this.game.time; }
      });
    } catch { /* bus is optional for gossip */ }
  }

  debug() {
    const now = this.game.time;
    return {
      active: this.active,
      visible: this.visible,
      stalls: this.stalls.length,
      mentions: this.mentions,
      positive: { ...this.positive },
      heat: { ...this.heat },
      discount: { ...this.discount },
      shuttered: { night: now < this.shutterUntil.night, rows: now < this.shutterUntil.rows },
      maxWanted: this.maxWanted,
      day: this.day,
    };
  }

  /** 10% discount flag for a market, unlocked by 3 positive mentions that in-game day. */
  discountFor(market: Market): boolean { return this.discount[market]; }

  private snapshot(): Snapshot {
    let rankName = 'Nobody', respect = 0, owned = 0;
    try {
      const pr = (this.game as any).missions?.progress;
      if (pr && typeof pr.respect === 'number') {
        respect = pr.respect;
        if (typeof pr.rank === 'function') rankName = pr.rank().name;
      }
    } catch { /* missions optional */ }
    try { owned = (this.game as any).businesses?.debug?.().owned ?? 0; } catch { /* businesses optional */ }
    if (typeof this.game.wanted?.level === 'number') this.maxWanted = Math.max(this.maxWanted, this.game.wanted.level);
    return { rankName, respect, maxWanted: this.maxWanted, owned, recent: this.game.time - this.recentAt < 3600 ? this.recent : '' };
  }

  private pickLine(s: Snapshot): { kind: Sentiment; text: string } {
    let want: Sentiment;
    if (s.maxWanted >= 2) want = Math.random() < 0.75 ? 'heat' : 'neutral';
    else if (s.respect >= 600 || s.owned >= 1) want = Math.random() < 0.6 ? 'positive' : 'neutral';
    else want = Math.random() < 0.35 ? 'positive' : Math.random() < 0.6 ? 'neutral' : 'heat';
    const pool = LINES.filter((l) => l.kind === want);
    const line = pool[Math.floor(Math.random() * pool.length)] ?? LINES[0];
    return { kind: line.kind, text: line.text(s) };
  }

  private spawn(stall: StallDef, s: Snapshot) {
    const slot = this.pool.find((b) => !b.active);
    if (!slot) return;
    const { kind, text } = this.pickLine(s);
    const who = SPEAKERS[Math.floor(Math.random() * SPEAKERS.length)];
    slot.el.textContent = '';
    const head = document.createElement('b');
    head.textContent = who;
    head.style.cssText = 'display:block;font-size:12px;letter-spacing:.06em;color:#556;margin-bottom:1px';
    slot.el.appendChild(head);
    slot.el.appendChild(document.createTextNode(text));
    slot.active = true; slot.born = performance.now(); slot.life = BUBBLE_LIFE;
    slot.x = stall.x; slot.y = 2.6; slot.z = stall.z;
    slot.shown = false; slot.left = slot.top = slot.opacity = -1;
    stall.nextAt = this.game.time + STALL_COOLDOWN;
    this.nextGlobal = this.game.time + GLOBAL_GAP;
    this.mentions++;
    if (kind === 'positive') {
      this.positive[stall.market]++;
      if (this.positive[stall.market] >= 3 && !this.discount[stall.market]) {
        this.discount[stall.market] = true;
        this.game.bus.emit('toast', { big: 'MARKET GOSSIP', small: `10% discount unlocked at the ${stall.market === 'night' ? 'Night Market' : 'Saturday Rows'} for today` });
      }
    } else if (kind === 'heat') {
      this.heat[stall.market]++;
      if (this.heat[stall.market] >= 3 && this.game.time >= this.shutterUntil[stall.market]) {
        this.shutterUntil[stall.market] = this.game.time + 600;
        this.game.bus.emit('toast', { big: 'SHUTTERS DOWN', small: `Too much heat talk — the ${stall.market === 'night' ? 'Night Market' : 'Saturday Rows'} vendors shut up shop for 10 minutes` });
      }
    }
  }

  private hideAll() {
    for (const b of this.pool) if (b.active) { b.active = false; if (b.shown) { b.shown = false; b.el.style.display = 'none'; } }
    this.visible = false;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    if (this.prevTod >= 0 && tod < this.prevTod - 12) { // in-game day rolled over
      this.day++;
      this.positive.night = this.positive.rows = 0;
      this.heat.night = this.heat.rows = 0;
      this.discount.night = this.discount.rows = false;
      this.maxWanted = 0;
    }
    this.prevTod = tod;
    const p = this.game.player.position;
    const cam = this.game.gfx.camera.position;
    const openNight = nightOpen(tod);
    const openRows = rowsOpen(tod);
    const nearNight = openNight && Math.hypot(p.x, p.z) < 600 || openNight && Math.hypot(cam.x, cam.z) < 600;
    const nearRows = openRows && Math.hypot(p.x + 123, p.z - 369) < 600 || openRows && Math.hypot(cam.x + 123, cam.z - 369) < 600;
    this.active = nearNight || nearRows;
    if (!this.active || interiorOcclusion().inside) { this.hideAll(); return; }

    // Spawn one bubble at the closest eligible stall, if the cooldowns allow.
    if (this.game.time >= this.nextGlobal) {
      const s = this.snapshot();
      let best: StallDef | null = null; let bestD = STALL_RADIUS;
      for (const st of this.stalls) {
        if (st.market === 'night' && !openNight) continue;
        if (st.market === 'rows' && !openRows) continue;
        if (this.game.time < this.shutterUntil[st.market] || this.game.time < st.nextAt) continue;
        const d = Math.min(Math.hypot(p.x - st.x, p.z - st.z), Math.hypot(cam.x - st.x, cam.z - st.z));
        if (d <= bestD) { bestD = d; best = st; }
      }
      if (best) this.spawn(best, s);
    }

    // Project live bubbles; hide behind the camera or beyond 35 m.
    const now = performance.now();
    const w = innerWidth, h = innerHeight;
    let anyShown = false;
    for (const b of this.pool) {
      if (!b.active) continue;
      if (now - b.born > b.life) { b.active = false; if (b.shown) { b.shown = false; b.el.style.display = 'none'; } continue; }
      this.proj.set(b.x, b.y, b.z).project(this.game.gfx.camera);
      const dist = Math.hypot(cam.x - b.x, cam.y - b.y, cam.z - b.z);
      if (this.proj.z > 1 || this.proj.z < -1 || dist > 35) {
        if (b.shown) { b.shown = false; b.el.style.display = 'none'; }
        continue;
      }
      if (!b.shown) { b.shown = true; b.el.style.display = 'block'; }
      anyShown = true;
      const left = Math.round((this.proj.x * 0.5 + 0.5) * w);
      const top = Math.round((-this.proj.y * 0.5 + 0.5) * h);
      const age = now - b.born;
      const opacity = Math.round(Math.min(1, age / 250, (b.life - age) / 400) * 100) / 100;
      if (left !== b.left || top !== b.top) {
        b.left = left; b.top = top;
        b.el.style.transform = `translate(${left}px,${top}px) translate(-50%,-100%) translateY(-8px)`;
      }
      if (opacity !== b.opacity) { b.opacity = opacity; b.el.style.opacity = String(opacity); }
    }
    this.visible = anyShown;
  }
}
