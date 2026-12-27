import type * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { IS_STREAM } from './play/mode';

/** Kill feed / event ticker: right-side stacked lines (max 5, 5 s each) for
 *  notable bus events — wrecks, peds down, stunt banks, cash and wanted
 *  changes. Newest on top, slide-in, fades out over the last second.
 *  Other systems can call `(game as any).ticker.push(text, color)`. */
const MAX = 4;
const LIFE = 5;
const FILTER_KEY = 'havocbay-ticker-filter';

type Cat = 'cash' | 'wanted' | 'mission' | 'mission-start' | 'other';

type FilterMode = 'cash-wanted' | 'wanted' | 'all';
const FILTER_MODES: FilterMode[] = ['cash-wanted', 'wanted', 'all'];
// 8-way compass arrows, index 0 = north (-Z, as in BigMap.updateCompass).
const EXPLOSION_ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];

const FILTER_NEXT: Record<FilterMode, string> = {
  'cash-wanted': 'WANTED ONLY',
  wanted: 'ALL',
  all: 'CASH + WANTED',
};

interface Entry { el: HTMLDivElement; age: number; cat: Cat; life: number; }

export class Ticker implements System {
  private root: HTMLDivElement;
  private filterLabel: HTMLDivElement;
  private mode: FilterMode;
  private entries: Entry[] = []; // newest first
  private prevWanted = 0;
  private lastPedAt = -1;
  private lastExplosionAt = -1;
  private explosionTimes: number[] = []; // accepted (throttled) explosions, for the chain-reaction streak
  private chainEntry: Entry | null = null; // live CHAIN REACTION! line, upgraded as the burst continues
  private chainStreak = 0;
  private chainUntil = -1; // accepted explosions within this window extend the live chain instead of starting a new streak
  private chainCooldown = false; // after a chain fires, suppress new chains until 3 fresh explosions land
  private chainCooldownCount = 0; // fresh (post-chain) explosions seen while chainCooldown is active
  private lastCashKey = '';
  private lastCashAt = -1;
  private lastMissionKey = '';
  private lastMissionAt = -1;
  private lastCheckpointId = '';
  private lastCheckpointAt = -1;

  constructor(private game: Game) {
    let stored: string | null = null;
    try { stored = localStorage.getItem(FILTER_KEY); } catch { /* storage unavailable */ }
    this.mode = FILTER_MODES.includes(stored as FilterMode) ? (stored as FilterMode) : 'all';
    const parent = document.getElementById('ui') ?? document.body;
    this.root = document.createElement('div');
    this.root.id = 'ticker';
    this.root.title = 'Click to cycle the ticker filter';
    parent.appendChild(this.root);
    this.filterLabel = document.createElement('div');
    this.filterLabel.id = 'ticker-filter';
    parent.appendChild(this.filterLabel);
    if (IS_STREAM) for (const e of [this.root, this.filterLabel]) e.style.setProperty('display', 'none', 'important'); // a player's list; on the stream it only collided with the model panel
    const style = document.createElement('style');
    style.textContent = `
      #ticker { position:absolute; right:28px; top:238px; width:min(320px,44vw); pointer-events:auto; cursor:pointer; min-height:24px; z-index:1;
        display:flex; flex-direction:column; gap:6px; align-items:flex-end; text-shadow:0 2px 6px rgba(0,0,0,.95); }
      #ticker-filter { position:absolute; right:28px; top:212px; pointer-events:auto; cursor:pointer; z-index:2; font-family:'Bebas Neue',sans-serif;
        font-size:15px; letter-spacing:2px; color:#ffd45a; padding:3px 8px; border:1px dashed #ffd45a; border-radius:4px;
        background:rgba(6,10,16,.72); text-shadow:0 2px 6px rgba(0,0,0,.95); display:none; }
      .ticker-line { font-family:'Bebas Neue',sans-serif; font-size:19px; letter-spacing:2px; text-align:right;
        pointer-events:auto; cursor:pointer;
        padding:4px 10px; border-right:3px solid currentColor; background:rgba(6,10,16,.72); border-radius:4px;
        max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; will-change:transform,opacity;
        animation: ticker-in .22s ease-out; }
      .ticker-life { margin-left:8px; font-size:13px; letter-spacing:1px; opacity:.65; vertical-align:middle;
        border:1px solid currentColor; padding:0 4px; border-radius:3px; }
      @keyframes ticker-in { from { transform:translateX(28px); opacity:0; } to { transform:none; opacity:1; } }`;
    document.head.appendChild(style);

    this.root.addEventListener('click', () => this.toggleFilter());
    this.filterLabel.addEventListener('click', () => this.toggleFilter());
    this.syncFilterLabel();

    (game as any).ticker = this;
    game.bus.on('vehicleDestroyed', (e) => this.onDestroyed(e.vehicle));
    game.bus.on('pedHit', (e) => {
      if (game.time - this.lastPedAt < 0.4) return;
      this.lastPedAt = game.time;
      this.push(e.killed ? 'PED DOWN' : 'PED HIT', e.killed ? '#ff6a5a' : '#ffb13d');
    });
    game.bus.on('wantedChanged', (e) => this.onWanted(e.level));
    game.bus.on('explosion', (e) => this.onExplosion(e.position));
    game.bus.on('cash', (e) => this.onCash(e.amount, e.reason));
    game.bus.on('mission', (e) => this.onMission(e.kind, e.id, e.text));
  }

  private allows(cat: Cat): boolean {
    if (this.mode === 'all') return true;
    if (this.mode === 'cash-wanted') return cat === 'cash' || cat === 'wanted';
    return cat === 'wanted' || cat === 'mission-start';
  }

  push(text: string, color = '#ffffff', cat: Cat = 'other', life = LIFE) {
    if (!this.allows(cat)) return;
    const el = document.createElement('div');
    el.className = 'ticker-line';
    el.append(document.createTextNode(text));
    if (life > LIFE) {
      // L584: long-lived pass/fail lines get a dim life tag in the
      // entry's own (border) colour, so 8 s completions read apart
      // from ordinary 5 s lines at a glance.
      const tag = document.createElement('span');
      tag.className = 'ticker-life';
      tag.textContent = `${Math.round(life)}s`;
      el.append(tag);
    }
    el.style.color = color;
    el.title = 'Click to cycle the ticker filter';
    // Own handler (stopPropagation so the root handler does not fire a
    // second time): the lines stay clickable even when the hover-only
    // #ticker-filter label is hidden or covered by a line.
    el.addEventListener('click', (ev) => { ev.stopPropagation(); this.toggleFilter(); });
    this.root.prepend(el);
    this.entries.unshift({ el, age: 0, cat, life });
    while (this.entries.length > MAX) this.entries.pop()!.el.remove();
  }

  /** Clear the persisted filter back to ALL (cheat `reset ticker`). Returns previous mode. */
  resetFilter(): FilterMode {
    const prev = this.mode;
    this.mode = 'all';
    try { localStorage.removeItem(FILTER_KEY); } catch { /* storage unavailable */ }
    this.syncFilterLabel();
    return prev;
  }

  private toggleFilter() {
    this.mode = FILTER_MODES[(FILTER_MODES.indexOf(this.mode) + 1) % FILTER_MODES.length];
    try { localStorage.setItem(FILTER_KEY, this.mode); } catch { /* storage unavailable */ }
    this.entries = this.entries.filter((e) => {
      const keep = this.allows(e.cat);
      if (!keep) e.el.remove();
      return keep;
    });
    this.syncFilterLabel();
  }

  private syncFilterLabel() {
    const current = this.mode === 'cash-wanted' ? 'CASH + WANTED' : this.mode === 'wanted' ? 'WANTED ONLY' : 'ALL';
    const tint = this.mode === 'cash-wanted' ? '#ffd45a' : this.mode === 'wanted' ? '#ff6a5a' : '#9aa7b3';
    this.filterLabel.style.display = 'block';
    this.filterLabel.style.color = tint;
    this.filterLabel.style.borderColor = tint;
    this.filterLabel.textContent = `FILTER: ${current} · CLICK FOR ${FILTER_NEXT[this.mode]}`;
    this.root.title = `Ticker filter: ${current} — click for ${FILTER_NEXT[this.mode]}`;
  }

  private onDestroyed(v: Vehicle) {
    const pv = this.game.player.vehicle;
    if (v.kind === 'police') this.push(`COP CAR WRECKED — ${v.spec.name}`, '#ff8a5a', 'other');
    else if (pv === v) this.push(`YOUR ${v.spec.name} IS WRECKED`, '#ff5a4a', 'other');
    else this.push(`WRECKED — ${v.spec.name}`, '#ff9a4a', 'other');
  }

  /** Compass arrow from the player toward a world position (-Z = north). */
  private directionArrow(position: THREE.Vector3): string {
    const deg = ((Math.atan2(position.x - this.game.player.position.x, -(position.z - this.game.player.position.z)) * 180 / Math.PI) + 360) % 360;
    return EXPLOSION_ARROWS[Math.round(deg / 45) % 8];
  }

  private onExplosion(position: THREE.Vector3) {
    const dist = position.distanceTo(this.game.player.position);
    if (dist > 80) return;
    if (this.game.time - this.lastExplosionAt < 0.5) return;
    this.lastExplosionAt = this.game.time;
    if (this.chainEntry && this.game.time <= this.chainUntil) {
      // Same burst: grow the live chain line (×3 → ×4 → …) instead of a fresh BOOM!.
      this.chainStreak++;
      if (!this.entries.includes(this.chainEntry)) this.chainEntry = null;
      else this.chainEntry.el.textContent = dist > 25 ? `CHAIN REACTION! ×${this.chainStreak} · ${Math.round(dist)} m ${this.directionArrow(position)}` : `CHAIN REACTION! ×${this.chainStreak}`;
      return;
    }
    this.chainEntry = null;
    if (this.chainCooldown) {
      // Tail of the same blast: stay plain BOOM! until 3 fresh explosions
      // land, then re-arm chain detection with an empty window so a rapid
      // fresh burst can chain again on its own merits.
      this.chainCooldownCount++;
      this.push(dist > 25 ? `BOOM! · ${Math.round(dist)} m ${this.directionArrow(position)}` : 'BOOM!', '#ff8a3d', 'other');
      if (this.chainCooldownCount >= 3) {
        this.chainCooldown = false;
        this.chainCooldownCount = 0;
        this.explosionTimes = [];
      }
      return;
    }
    this.explosionTimes.push(this.game.time);
    while (this.explosionTimes.length && this.game.time - this.explosionTimes[0] > 3) this.explosionTimes.shift();
    if (this.explosionTimes.length >= 3) {
      const streak = this.explosionTimes.length;
      this.explosionTimes = [];
      const elText = dist > 25 ? `CHAIN REACTION! ×${streak} · ${Math.round(dist)} m ${this.directionArrow(position)}` : `CHAIN REACTION! ×${streak}`;
      this.push(elText, '#ff3300', 'other');
      const el = this.entries[0]?.el;
      if (el && el.textContent === elText) {
        el.style.fontWeight = '700';
        this.chainEntry = this.entries[0];
        this.chainStreak = streak;
        this.chainUntil = this.game.time + 3;
      }
      this.chainCooldown = true;
      this.chainCooldownCount = 0;
      return;
    }
    this.push(dist > 25 ? `BOOM! · ${Math.round(dist)} m ${this.directionArrow(position)}` : 'BOOM!', '#ff8a3d', 'other');
  }

  private onWanted(level: number) {
    if (level === this.prevWanted) return;
    const stars = '★'.repeat(level);
    if (level > this.prevWanted) this.push(level === 1 ? 'WANTED ★' : `WANTED ${stars}`, '#ffdf6b', 'wanted');
    else if (level === 0) this.push('HEAT LOST', '#8dff9a', 'wanted');
    else this.push(`WANTED DOWN ${stars}`, '#8fd8ff', 'wanted');
    this.prevWanted = level;
  }

  private onCash(amount: number, reason: string) {
    if (amount === 0 || reason === 'cop car destroyed') return; // wreck line already covers it
    const key = `${reason}:${amount}`;
    if (key === this.lastCashKey && this.game.time - this.lastCashAt < 0.8) return;
    this.lastCashKey = key;
    this.lastCashAt = this.game.time;
    const label = reason ? ` — ${reason.toUpperCase()}` : '';
    if (reason === 'stunt combo') this.push(`STUNT BANKED +$${amount}`, '#ffd45a', 'cash');
    else if (amount > 0) this.push(`+$${amount}${label}`, '#8dff9a', 'cash');
    else this.push(`-$${-amount}${label}`, '#ff6a5a', 'cash');
  }

  private onMission(kind: string, id: string, text?: string) {
    if (kind !== 'offer' && kind !== 'start' && kind !== 'checkpoint' && kind !== 'pass' && kind !== 'fail') return;
    const key = `${kind}:${id}:${text ?? ''}`;
    if (key === this.lastMissionKey && this.game.time - this.lastMissionAt < 1) return;
    this.lastMissionKey = key;
    this.lastMissionAt = this.game.time;
    const title = (this.game as any).missions?.defs?.find?.((d: any) => d.id === id)?.title as string | undefined; // missions lane: show the job title, not its id
    const name = (title ?? id.replace(/[-_]/g, ' ')).trim().toUpperCase() || 'JOB';
    const detail = text ? ` — ${text}` : '';
    if (kind === 'checkpoint') {
      // Throttle per job, not just per exact text: rapid distinct
      // checkpoints (bins/drops/race gates) still read, but a burst
      // from one job cannot flood the feed.
      if (id === this.lastCheckpointId && this.game.time - this.lastCheckpointAt < 0.8) return;
      this.lastCheckpointId = id;
      this.lastCheckpointAt = this.game.time;
      this.push(`CHECKPOINT — ${name}${detail}`, '#4dd8ff', 'mission');
    }
    else if (kind === 'start') this.push(`JOB STARTED — ${name}${detail}`, '#ffd45a', 'mission-start');
    else if (kind === 'offer') this.push(`JOB OFFER — ${name}${detail}`, '#8fd8ff', 'mission');
    else if (kind === 'pass') this.push(`JOB DONE — ${name}${detail}`, '#8dff9a', 'mission', 8);
    else this.push(`JOB FAILED — ${name}${detail}`, '#ff6a5a', 'mission', 8);
  }

  update(dt: number) {
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      e.age += dt;
      if (e.age >= e.life) {
        e.el.remove();
        this.entries.splice(i, 1);
        continue;
      }
      // Fade over the last second; animation handles the slide-in.
      e.el.style.opacity = e.age > e.life - 1 ? String(Math.max(0, (e.life - e.age) / 1)) : '1';
    }
  }
}
