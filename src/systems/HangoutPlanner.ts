/**
 * Hangout Planner [S539]: plan a meet-up in your head and three local friends
 * actually walk there. Phone app (fallback: bc panel) picks one of 8 existing
 * venues from game.venues.list() and a time in 10-30 real minutes; three peds
 * spawn near the player, walk to the venue door with canned greetings, and
 * wait. Arrive within 2 m of all three before the deadline for PAY.job and
 * +1 respect; miss it and they drift away. Single-player only.
 */
import type { Game } from '../core/Game';
import { PAY } from './Bank';

interface VenueOpt { name: string; x: number; z: number; }
interface Friend { ped: any; tx: number; tz: number; arrived: boolean; greeted: boolean; name: string; }
interface Plan { venue: VenueOpt; deadline: number; friends: Friend[]; paid: boolean; }

const TIMES = [10, 15, 20, 25, 30];
const NAMES = ['Milo', 'June', 'Rook', 'Paz', 'Tessa', 'Omar', 'Wren', 'Sable'];
const GREETINGS = [
  'You made it! I saved you the good spot.',
  'Told you we should meet here. Best view in the bay.',
  'Took me forever to get here. Worth it though.',
  'I brought snacks. Do not steal them again.',
  'Right on time. That is new for you.',
  'This place has the best music on a Tuesday.',
  'I was starting to think you ghosted me.',
  'Okay, now what are we doing first?',
];
const FALLBACK: VenueOpt[] = [
  { name: 'Club Marea', x: -144, z: 1921 },
  { name: 'Starlite Diner', x: 41, z: 50 },
  { name: 'Tidewater Fish Market', x: -287, z: 50 },
  { name: 'Rialto Cinema', x: 205, z: -32 },
  { name: 'Pixel & Pixels Arcade', x: 123, z: -114 },
  { name: 'Ironworks Gym', x: -123, z: 32 },
  { name: 'Tidewater Supermarket', x: -205, z: 106 },
  { name: 'Bayline Pier', x: 262, z: 632 },
];

export class HangoutPlanner {
  private readonly game: Game;
  private plan: Plan | null = null;
  private panel: HTMLDivElement | null = null;
  private venueBox: HTMLDivElement | null = null;
  private timeBox: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private bubbleBox: HTMLDivElement | null = null;
  private selVenue: VenueOpt | null = null;
  private selTime = 15;
  private venues: VenueOpt[] = FALLBACK.slice();
  private refreshT = 0;
  private tickT = 0;
  private bubbleTimers: ReturnType<typeof setTimeout>[] = [];

  constructor(game: Game) {
    this.game = game;
    (game as any).hangoutPlanner = this;
    this.buildPanel();
    this.registerPhone();
    this.refreshVenues();
  }

  // ------------------------------------------------------------------ venues

  private refreshVenues(): void {
    const reg: any = (this.game as any).venues;
    if (!reg || typeof reg.list !== 'function') return;
    try {
      const list = reg.list() as any[];
      const out: VenueOpt[] = [];
      const seen = new Set<string>();
      for (const v of list) {
        if (!v || typeof v.name !== 'string' || !isFinite(v.cx) || !isFinite(v.cz)) continue;
        const key = v.name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        // Door point: just outside the south edge of the room box.
        const z = isFinite(v.max?.z) ? v.max.z + 2.5 : v.cz + 8;
        out.push({ name: v.name, x: v.cx, z });
        if (out.length >= 8) break;
      }
      if (out.length >= 4) this.venues = out;
    } catch { /* keep previous venue list */ }
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'hangouts', name: 'HANGOUTS', glyph: '♥',
        bg: 'linear-gradient(135deg,#ff9ad5,#7c5cff)',
        rows: () => this.phoneRows(),
      });
    } catch { /* panel still reachable from the Club Marea door offer */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (this.plan) {
      const mins = Math.max(0, Math.ceil((this.plan.deadline - performance.now()) / 60000));
      rows.push({ t: `HANGOUT: ${this.plan.venue.name.toUpperCase()}`, c: '#ff9ad5', s: `Friends arriving - be there in ${mins} min` });
      rows.push({ t: 'Cancel hangout', dim: true, act: () => this.cancel(false) });
      return rows;
    }
    rows.push({ t: 'Plan a hangout', s: 'Pick a venue and a time - three friends walk over', act: () => this.openPanel() });
    rows.push({ t: 'Club Marea', s: 'Tonight, south beach', act: () => this.openPanel() });
    return rows;
  }

  // ------------------------------------------------------------------ panel

  private buildPanel(): void {
    const host = this.game.hud?.region?.('bc');
    if (!host) return;
    const el = document.createElement('div');
    el.style.cssText = 'display:none;background:rgba(10,10,18,.92);border:1px solid #ff9ad5;border-radius:12px;padding:10px 12px;color:#fff;font-family:inherit;max-width:340px;margin:6px auto';
    const title = document.createElement('div');
    title.textContent = 'PLAN A HANGOUT';
    title.style.cssText = 'font-weight:700;letter-spacing:.08em;margin-bottom:8px';
    const vb = document.createElement('div');
    vb.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px';
    const tb = document.createElement('div');
    tb.style.cssText = 'display:flex;gap:6px;margin-bottom:8px';
    const st = document.createElement('div');
    st.style.cssText = 'font-size:12px;opacity:.85;margin-bottom:8px;min-height:14px';
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:6px';
    const ok = document.createElement('button');
    ok.textContent = 'Invite 3 friends';
    ok.style.cssText = 'flex:1;padding:8px;background:#ff5fb2;color:#fff;border:0;border-radius:8px;font-weight:700;cursor:pointer';
    ok.onclick = () => this.confirm();
    const cancel = document.createElement('button');
    cancel.textContent = 'Close';
    cancel.style.cssText = 'padding:8px 12px;background:#333;color:#fff;border:0;border-radius:8px;cursor:pointer';
    cancel.onclick = () => this.closePanel();
    row.append(ok, cancel);
    el.append(title, vb, tb, st, row);
    host.appendChild(el);
    this.panel = el; this.venueBox = vb; this.timeBox = tb; this.statusEl = st;

    const bb = document.createElement('div');
    bb.style.cssText = 'display:flex;flex-direction:column;gap:4px;align-items:center;pointer-events:none';
    host.appendChild(bb);
    this.bubbleBox = bb;
  }

  private openPanel(): void {
    if (!this.panel) return;
    if (this.plan) { this.setStatus(`Hangout at ${this.plan.venue.name} - friends are on their way`); }
    this.fillPanel();
    this.panel.style.display = 'block';
  }

  private closePanel(): void { if (this.panel) this.panel.style.display = 'none'; }

  private setStatus(s: string): void { if (this.statusEl) this.statusEl.textContent = s; }

  private fillPanel(): void {
    if (!this.venueBox || !this.timeBox) return;
    this.venueBox.innerHTML = '';
    for (const v of this.venues) {
      const b = document.createElement('button');
      b.textContent = v.name;
      const on = this.selVenue?.name === v.name;
      b.style.cssText = `padding:6px 9px;border-radius:8px;border:1px solid ${on ? '#ff9ad5' : '#555'};background:${on ? '#5a2a4a' : '#222'};color:#fff;cursor:pointer;font-size:12px`;
      b.onclick = () => { this.selVenue = v; this.fillPanel(); };
      this.venueBox.appendChild(b);
    }
    this.timeBox.innerHTML = '';
    for (const t of TIMES) {
      const b = document.createElement('button');
      b.textContent = `${t} min`;
      const on = this.selTime === t;
      b.style.cssText = `padding:6px 9px;border-radius:8px;border:1px solid ${on ? '#ffd45a' : '#555'};background:${on ? '#4a3d1a' : '#222'};color:#fff;cursor:pointer;font-size:12px`;
      b.onclick = () => { this.selTime = t; this.fillPanel(); };
      this.timeBox.appendChild(b);
    }
    if (!this.selVenue) this.selVenue = this.venues[0] ?? FALLBACK[0];
    this.setStatus(this.plan
      ? `Hangout at ${this.plan.venue.name} - friends are on their way`
      : `Meet at ${this.selVenue.name} in ${this.selTime} min - pays ${PAY.job} dollars`);
  }

  private confirm(): void {
    if (this.plan) { this.closePanel(); return; }
    const venue = this.selVenue ?? this.venues[0];
    if (!venue) return;
    this.closePanel();
    this.startPlan(venue, this.selTime);
  }

  // ------------------------------------------------------------------ plan

  private startPlan(venue: VenueOpt, minutes: number): void {
    const peds: any = (this.game as any).pedestrians;
    if (!peds || typeof peds.spawnAt !== 'function') {
      this.game.bus.emit('toast', { big: 'NO FRIENDS AVAILABLE', small: 'Try again in a moment' });
      return;
    }
    const pp = this.game.player.position;
    const friends: Friend[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.6;
      const sx = pp.x + Math.cos(a) * 6, sz = pp.z + Math.sin(a) * 6;
      let ped: any = null;
      try {
        ped = peds.spawnAt(sx, sz, Math.atan2(venue.x - sx, venue.z - sz), 'casual', (q: any) => { q.speed = 1.4; });
      } catch { ped = null; }
      if (!ped) continue;
      const tx = venue.x + (i - 1) * 2.4, tz = venue.z + (i % 2) * 1.2;
      const f: Friend = { ped, tx, tz, arrived: false, greeted: false, name: NAMES[(Math.random() * NAMES.length) | 0] };
      friends.push(f);
      try {
        peds.goTo(ped, tx, tz, (q: any) => { f.arrived = true; this.greet(f); }, 1.6);
      } catch { /* distance check in the tick still marks arrival */ }
    }
    if (friends.length === 0) {
      this.game.bus.emit('toast', { big: 'NO FRIENDS AVAILABLE', small: 'Try again in a moment' });
      return;
    }
    this.plan = { venue, deadline: performance.now() + minutes * 60000, friends, paid: false };
    this.game.bus.emit('toast', { big: 'HANGOUT PLANNED', small: `${friends.map(f => f.name).join(', ')} are heading to ${venue.name} - be there in ${minutes} min` });
  }

  private greet(f: Friend): void {
    if (f.greeted || !this.bubbleBox) return;
    f.greeted = true;
    const div = document.createElement('div');
    div.textContent = `${f.name}: ${GREETINGS[(Math.random() * GREETINGS.length) | 0]}`;
    div.style.cssText = 'background:rgba(255,255,255,.95);color:#222;border-radius:10px;padding:4px 9px;font-size:12px;max-width:300px';
    this.bubbleBox.appendChild(div);
    const t = setTimeout(() => div.remove(), 4000);
    this.bubbleTimers.push(t);
  }

  private cancel(notify: boolean): void {
    if (!this.plan) return;
    const peds: any = (this.game as any).pedestrians;
    for (const f of this.plan.friends) {
      try { peds?.beh?.interrupt?.(f.ped); } catch { /* ped may already be recycled */ }
    }
    this.plan = null;
    if (notify) this.game.bus.emit('toast', { big: 'HANGOUT CANCELLED', small: 'Your friends drifted back into the city' });
  }

  private payOff(): void {
    if (!this.plan || this.plan.paid) return;
    this.plan.paid = true;
    const venue = this.plan.venue;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'hangout' });
    try { (this.game as any).missions?.progress?.addRespect(1); } catch { /* respect is a nicety */ }
    this.game.bus.emit('toast', { big: 'HANGOUT!', small: `${venue.name} - +${PAY.job} dollars and +1 respect` });
    this.plan = null;
  }

  // ------------------------------------------------------------------ frame

  update(dt: number): void {
    if (dt <= 0 || (this.game as any).net?.online) return;
    this.refreshT -= dt;
    if (this.refreshT <= 0) { this.refreshT = 10; this.refreshVenues(); }
    // Door offer at Club Marea (and wherever the first venue sits).
    const inter: any = (this.game as any).interact;
    if (inter && typeof inter.offer === 'function' && !this.plan) {
      const v = this.venues[0] ?? FALLBACK[0];
      const dx = this.game.player.position.x - v.x, dz = this.game.player.position.z - v.z;
      if (dx * dx + dz * dz < 9) {
        try { inter.offer({ id: 'hangout-plan', x: v.x, y: 0, z: v.z, r: 3, label: 'PLAN A HANGOUT', act: () => this.openPanel() }); } catch { /* offer is optional */ }
      }
    }
    if (!this.plan) return;
    this.tickT -= dt;
    if (this.tickT > 0) return;
    this.tickT = 1;
    const plan = this.plan;
    const pp = this.game.player.position;
    // Arrival by distance (callbacks can miss if a ped is interrupted).
    for (const f of plan.friends) {
      if (!f.arrived && f.ped && Math.hypot(f.ped.position.x - f.tx, f.ped.position.z - f.tz) < 2) {
        f.arrived = true; this.greet(f);
      }
    }
    const waiting = plan.friends.filter(f => f.arrived).length;
    this.game.frameBlips.push({ x: plan.venue.x, z: plan.venue.z, color: '#ff9ad5', size: 14 });
    if (performance.now() > plan.deadline) {
      this.game.bus.emit('toast', { big: 'THEY DRIFTED AWAY', small: `${plan.venue.name} - next time, do not keep friends waiting` });
      this.cancel(false);
      return;
    }
    // All three waiting and the player within 2 m of every one of them.
    if (waiting === plan.friends.length && plan.friends.length > 0 &&
        plan.friends.every(f => Math.hypot(pp.x - f.ped.position.x, pp.z - f.ped.position.z) < 2)) {
      this.payOff();
    }
  }

  debug(): { active: boolean; visible: boolean; planned: number; waiting: number } {
    return {
      active: !!this.plan,
      visible: !!this.panel && this.panel.style.display === 'block',
      planned: this.plan ? 1 : 0,
      waiting: this.plan ? this.plan.friends.filter(f => f.arrived).length : 0,
    };
  }

  dispose(): void {
    for (const t of this.bubbleTimers) clearTimeout(t);
    this.bubbleTimers = [];
    this.cancel(false);
    this.panel?.remove(); this.panel = null;
    this.bubbleBox?.remove(); this.bubbleBox = null;
    delete (this.game as any).hangoutPlanner;
  }
}
