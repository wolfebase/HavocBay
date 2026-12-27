/**
 * S488 — Pub League: a knockout darts / billiards ladder that plugs into
 * four existing bars only (no new rooms, no new draws): the Fortuna Tavern
 * (bar at -597.6, 1803, 10:00-23:00), Club Marea (bar at -134, 1911,
 * 18:00-06:00), the Meridian Loft Sky Bar (bar = roof centre -2, -4, read
 * live from game.skybar.debug(), 18:00-02:00) and the Flamingo Motel desk
 * (115, 119, 24 h). One shared DOM minigame: A/D aim, hold E to charge,
 * release to throw / shoot. Darts: 3 throws, 2 hits win the leg. Billiards:
 * 3 balls, 2 pockets win. Rounds local / district / city / champion pay
 * 50 / 120 / 250 / 500; a win advances, a loss drops a round. Ladder state
 * lives in game.profile ns `publeague`. A bar drink costs 8, +20 HP, 30 s
 * cooldown. Offers go through game.interact; all work skips when the
 * player is > 600 m from every bar and no match is running.
 */
import type { Game, System } from '../core/Game';

type Kind = 'darts' | 'billiards';
interface Bar { id: string; name: string; kind: Kind; x: number; z: number; y: number; open: number; close: number; dynamic?: boolean }
const ROUND_NAMES = ['LOCAL', 'DISTRICT', 'CITY', 'CHAMPION'];
const RIVALS = ['Marnie the regular', 'Old Skipper', 'The Dockside Twins', 'Champ Caldera'];
const PRIZES = [50, 120, 250, 500];
const ENTRY_HINT = 'PUB LEAGUE';

export class PubLeague implements System {
  private bars: Bar[] = [
    { id: 'tavern', name: 'Fortuna Tavern', kind: 'darts', x: -597.6, z: 1803, y: 1.7, open: 10, close: 23 },
    { id: 'club', name: 'Club Marea', kind: 'billiards', x: -134, z: 1911, y: 2.5, open: 18, close: 6 },
    { id: 'skybar', name: 'Meridian Loft Sky Bar', kind: 'darts', x: 39, z: -45, y: 0.18, open: 18, close: 2, dynamic: true },
    { id: 'motel', name: 'Flamingo Motel Bar', kind: 'billiards', x: 288, z: 448, y: 0.18, open: 0, close: 24 },
  ];
  private round = 0;
  private wins = 0;
  private streak = 0;
  private champion = false;
  private playing = false;
  private bar: Bar | null = null;
  private throwsLeft = 0;
  private hits = 0;
  private rivalHits = 0;
  private aim = 0;
  private target = 0;
  private power = 0;
  private powerDir = 1;
  private charging = false;
  private drinkUntil = 0;
  private nearAny = false;
  private panel: HTMLDivElement;
  private title: HTMLDivElement;
  private body: HTMLDivElement;
  private fill: HTMLDivElement;
  private mark: HTMLDivElement;
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).pubLeague = this;
    this.load();
    const host = (game as any).hud?.region?.('bc') ?? document.getElementById('ui') ?? document.body;
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'display:none;width:460px;background:rgba(20,14,30,.94);border:1px solid #ffd23f;border-radius:10px;padding:12px 16px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:35;box-shadow:0 0 26px rgba(255,210,63,.3);margin:0 auto;text-align:center';
    this.title = document.createElement('div');
    this.title.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd23f';
    this.body = document.createElement('div');
    this.body.style.cssText = 'font-size:16px;margin-top:4px;min-height:22px';
    this.fill = document.createElement('div');
    this.fill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#38e0ff,#ffd23f,#ff5a3a)';
    this.mark = document.createElement('div');
    this.mark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;background:rgba(90,255,140,.35);border-left:1px solid #5aff8c;border-right:1px solid #5aff8c;pointer-events:none';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#241c08;border:1px solid #ffd23f;border-radius:7px;overflow:hidden';
    bar.append(this.fill, this.mark);
    this.panel.append(this.title, this.body, bar);
    host.appendChild(this.panel);
  }

  debug() {
    return {
      active: this.playing || this.nearAny,
      visible: this.panel.style.display === 'block',
      round: this.round,
      roundName: ROUND_NAMES[this.round],
      wins: this.wins,
      streak: this.streak,
      champion: this.champion,
      playing: this.playing,
      bar: this.bar?.id ?? null,
      throwsLeft: this.throwsLeft,
      hits: this.hits,
      rival: this.playing ? RIVALS[this.round] : null,
      rivalHits: this.rivalHits,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private profile() {
    try { return (this.game as any).profile as { get?: <T>(ns: string, k: string, d: T) => T; set?: (ns: string, k: string, v: unknown) => boolean } | undefined; } catch { return undefined; }
  }
  private load() {
    const p = this.profile(); if (!p?.get) return;
    this.round = Math.max(0, Math.min(3, p.get('publeague', 'round', 0) as number));
    this.wins = Math.max(0, p.get('publeague', 'wins', 0) as number);
    this.streak = Math.max(0, p.get('publeague', 'streak', 0) as number);
    this.champion = (p.get('publeague', 'champion', false) as unknown) === true;
  }
  private save() {
    const p = this.profile(); if (!p?.set) return;
    p.set('publeague', 'round', this.round);
    p.set('publeague', 'wins', this.wins);
    p.set('publeague', 'streak', this.streak);
    p.set('publeague', 'champion', this.champion);
  }
  private inWindow(h: number, open: number, close: number) {
    if (close === 24) return true;
    return close > open ? h >= open && h < close : h >= open || h < close;
  }
  private refreshSkyBar() {
    try {
      const d = (this.game as any).skybar?.debug?.();
      if (d && Number.isFinite(d.x) && Number.isFinite(d.z)) {
        const b = this.bars[2];
        b.x = d.x - 2; b.z = d.z - 4;
        if (Number.isFinite(d.roofY)) b.y = d.roofY + 0.12;
      }
    } catch { /* skybar absent: keep fallback deck spot */ }
  }
  private dist(x: number, z: number) {
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }
  /** Nearest bar within the offer radius, or null. Kept allocation-free. */
  private nearestBar() {
    let best: Bar | null = null;
    let bestD = 3.2;
    for (const bar of this.bars) {
      const d = this.dist(bar.x, bar.z);
      if (d < bestD) { bestD = d; best = bar; }
    }
    return best;
  }
  private tol() { return this.round >= 3 ? 6 : this.round >= 1 ? 9 : 12; }
  private green() { return this.round >= 2 ? [0.44, 0.56] as const : [0.4, 0.6] as const; }

  private startMatch(bar: Bar) {
    if (this.playing) return;
    this.playing = true; this.bar = bar;
    this.throwsLeft = 3; this.hits = 0;
    this.rivalHits = this.round >= 3 ? 2 : this.round >= 1 ? (Math.random() < 0.5 ? 1 : 2) : Math.random() < 0.6 ? 0 : 1;
    this.power = 0; this.powerDir = 1; this.charging = false;
    this.nextTarget();
    this.title.textContent = `${ENTRY_HINT} — ${ROUND_NAMES[this.round]}`;
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: `${ENTRY_HINT} — ${ROUND_NAMES[this.round]}`, small: `${bar.name} vs ${RIVALS[this.round]} (rival ${this.rivalHits}) · ${bar.kind === 'darts' ? '3 darts, 2 hits win' : '3 balls, 2 pockets win'} · win pays ${PRIZES[this.round]} dollars` });
  }
  private nextTarget() {
    this.target = Math.round((Math.random() * 2 - 1) * 28);
    this.aim = Math.round((Math.random() * 2 - 1) * 20);
  }
  private resolve() {
    const [lo, hi] = this.green();
    const aimOk = Math.abs(this.aim - this.target) <= this.tol();
    const powOk = this.power >= lo && this.power <= hi;
    if (aimOk && powOk) {
      this.hits++;
      this.game.bus.emit('toast', { big: this.bar?.kind === 'darts' ? 'BULLSEYE!' : 'POCKETED!', small: `${this.hits} hit${this.hits === 1 ? '' : 's'} - ${this.throwsLeft - 1} to go` });
    } else {
      this.game.bus.emit('toast', { big: this.bar?.kind === 'darts' ? 'WIDE!' : 'OFF THE CUSHION', small: aimOk ? 'power was out of the green' : 'aim missed the target' });
    }
    this.throwsLeft--;
    if (this.throwsLeft <= 0) this.endMatch();
    else this.nextTarget();
    this.power = 0; this.powerDir = 1; this.charging = false;
  }
  private endMatch() {
    const won = this.hits >= 2;
    const prize = PRIZES[this.round];
    const rival = RIVALS[this.round];
    this.playing = false;
    this.panel.style.display = 'none';
    if (won) {
      this.wins++;
      this.streak++;
      if (this.streak >= 3) this.game.bus.emit('toast', { big: `${this.streak}-ROUND STREAK!`, small: 'The league is starting to notice you' });
      this.game.bus.emit('cash', { amount: prize, reason: `pub league ${ROUND_NAMES[this.round].toLowerCase()}` });
      if (this.round < 3) this.round++;
      else this.champion = true;
      this.game.bus.emit('toast', { big: `ROUND WON! +${prize} dollars`, small: `${this.hits} hits beat ${rival} ${this.rivalHits} - ${this.round < 3 ? `up to ${ROUND_NAMES[this.round]} next` : 'CHAMPION - defend the title for another 500 dollars'}` });
    } else {
      this.streak = 0;
      this.round = Math.max(0, this.round - 1);
      this.game.bus.emit('toast', { big: 'ROUND LOST', small: `${this.hits} hits vs ${rival} ${this.rivalHits} - back to ${ROUND_NAMES[this.round]}` });
    }
    this.save();
    this.bar = null;
  }
  private drink() {
    if (this.game.player.cash < 8) {
      this.game.bus.emit('toast', { big: 'BAR TAB', small: 'A drink is 8 dollars' });
      return;
    }
    this.game.bus.emit('cash', { amount: -8, reason: 'pub league drink' });
    this.game.player.health = Math.min(100, this.game.player.health + 20);
    this.drinkUntil = this.game.time + 30;
    this.game.bus.emit('toast', { big: 'DRINK UP!', small: 'House special - +20 HP' });
  }

  update(dt: number) {
    if (this.playing) { this.updateMatch(dt); return; }
    this.refreshSkyBar();
    const h = this.game.gfx.timeOfDay;
    const interact = (this.game as any).interact;
    let any = false;
    for (const bar of this.bars) {
      const d = this.dist(bar.x, bar.z);
      if (d > 600) continue;
      any = true;
      if (d > 3 || this.game.player.vehicle) continue;
      if (d < 150) this.game.frameBlips.push({ x: bar.x, z: bar.z, color: '#ffd23f' });
      if (!interact || typeof interact.offer !== 'function') continue;
      if (this.inWindow(h, bar.open, bar.close)) {
        interact.offer({ id: `publeague-${bar.id}`, x: bar.x, y: bar.y + 1, z: bar.z, r: 3, priority: 4, label: `${ENTRY_HINT} — ${ROUND_NAMES[this.round]} · win ${PRIZES[this.round]} dollars (${bar.kind})`, act: () => this.startMatch(bar) });
        if (this.game.time >= this.drinkUntil) {
          interact.offer({ id: `publeague-drink-${bar.id}`, x: bar.x, y: bar.y + 1, z: bar.z, r: 3, priority: 3, label: 'Drink · 8 dollars · +20 HP', act: () => this.drink() });
        }
      } else {
        interact.offer({ id: `publeague-closed-${bar.id}`, x: bar.x, y: bar.y + 1, z: bar.z, r: 3, priority: 1, label: `${bar.name} — CLOSED`, act: () => {} });
      }
    }
    this.nearAny = any;
  }

  private updateMatch(dt: number) {
    if (!this.bar || this.game.player.vehicle || !this.nearestBar() && this.dist(this.bar.x, this.bar.z) > 600) {
      this.playing = false; this.panel.style.display = 'none'; this.bar = null; return;
    }
    if (this.game.input.down('KeyA')) this.aim -= 46 * dt;
    if (this.game.input.down('KeyD')) this.aim += 46 * dt;
    this.aim = Math.max(-30, Math.min(30, Math.round(this.aim)));
    const holding = this.game.input.down('KeyE');
    if (holding && !this.charging) { this.charging = true; this.power = 0; this.powerDir = 1; }
    if (this.charging) {
      this.power += this.powerDir * 1.5 * dt;
      if (this.power >= 1) { this.power = 1; this.powerDir = -1; }
      if (this.power <= 0) { this.power = 0; this.powerDir = 1; }
    }
    if (this.charging && !holding) this.resolve();
    const [lo, hi] = this.green();
    this.fill.style.width = `${(this.power * 100).toFixed(0)}%`;
    this.mark.style.left = `${(lo * 100).toFixed(1)}%`;
    this.mark.style.width = `${((hi - lo) * 100).toFixed(1)}%`;
    const noun = this.bar.kind === 'darts' ? 'dart' : 'ball';
    const body = `${this.bar.kind === 'darts' ? 'DARTS' : 'BILLIARDS'} vs ${RIVALS[this.round]} — aim ${this.aim} deg (target ${this.target} deg) · hold E to charge, release in the green · ${noun}s left: ${this.throwsLeft} · you ${this.hits} - rival ${this.rivalHits}`;
    if (body !== this.lastBody) { this.body.textContent = body; this.lastBody = body; }
  }
}
