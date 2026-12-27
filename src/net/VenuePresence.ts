/**
 * S490 [N26] — Venue presence: who is in the room right now.
 * Groups `game.net.players` by venue (VenueRegistry, docs/MULTIPLAYER.md 5.5)
 * and surfaces it as a phone app ("WHO'S HERE") plus a small top-right chip.
 * Client-only: costs nothing when `game.net?.mode === 'off'` — no panel, no
 * sampling, no draws at all. In loopback mode the echo bots walk near spawn
 * and rarely land inside a venue, so when no real occupancy is found we assign
 * them to the 2-3 nearest venues (labelled as echo bots) so the panel is
 * never empty on stream. Picking a venue sets `game.waypoint` to its door.
 * Text only, no voice. Refreshes at 1 Hz.
 */
import type { Game, System } from '../core/Game';
import type { SampleOut } from './Net';
import { interiorSpots } from '../world/Interiors';

interface VenueLike {
  id: string;
  name: string;
  cx: number;
  cz: number;
  /** Door / entry point for the waypoint (cx/cz fallback). */
  dx: number;
  dz: number;
  /** Bounds test used only for the pre-scan interiorSpots() fallback. */
  bounds?: [number, number, number, number, number, number];
}

interface Occupied {
  venue: VenueLike;
  names: string[];
  dist: number;
}

const MAX_NAMES_SHOWN = 3;
const NEAREST_FALLBACK = 3;

export class VenuePresence implements System {
  private readonly game: Game;
  private refreshAcc = 1; // refresh on the first update
  private occupied: Occupied[] = [];
  private playerCount = 0;
  private crowded = 0;
  private synthetic = false;
  private mode: string = 'off';
  private chip: HTMLDivElement | null = null;
  private chipVisible = false;
  private lastChipText = '';

  constructor(game: Game) {
    this.game = game;
    (game as any).venuePresence = this;
    this.buildChip();
    try {
      const phone: any = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'venues',
          name: "WHO'S HERE",
          glyph: '◉',
          bg: 'linear-gradient(135deg,#ffd166,#ff8a3d)',
          rows: () => this.rows(),
        });
      }
    } catch { /* phone not ready: the chip still works */ }
  }

  // ------------------------------------------------------------------ venues

  private venueList(): VenueLike[] {
    try {
      const venues: any = (this.game as any).venues;
      if (venues && typeof venues.list === 'function') {
        const list = venues.list() as any[];
        if (list && list.length) {
          return list.map((v: any) => ({
            id: String(v.id ?? v.name ?? 'venue'),
            name: String(v.name ?? 'Venue'),
            cx: Number(v.cx ?? 0),
            cz: Number(v.cz ?? 0),
            dx: Number(v.cx ?? 0),
            dz: Number(v.cz ?? 0),
          }));
        }
      }
    } catch { /* fall through to interiorSpots */ }
    // VenueRegistry scans 8 s after boot; until then use the INTERIORS registry
    // (door + bounds) so presence works from the first second online.
    try {
      const spots = interiorSpots();
      if (spots && spots.length) {
        return spots.map((s: any) => {
          const b = s.bounds as [number, number, number, number, number, number];
          const door = s.door as [number, number, number];
          return {
            id: String(s.id ?? s.name ?? 'venue'),
            name: String(s.name ?? 'Venue'),
            cx: (b[0] + b[3]) * 0.5,
            cz: (b[2] + b[5]) * 0.5,
            dx: door ? door[0] : (b[0] + b[3]) * 0.5,
            dz: door ? door[2] : (b[2] + b[5]) * 0.5,
            bounds: b,
          };
        });
      }
    } catch { /* no venues known yet */ }
    return [];
  }

  private venueAtPoint(x: number, y: number, z: number, venues: VenueLike[]): VenueLike | null {
    try {
      const reg: any = (this.game as any).venues;
      if (reg && typeof reg.venueAt === 'function') {
        const v = reg.venueAt(x, y, z);
        if (v) {
          return { id: String(v.id), name: String(v.name), cx: Number(v.cx), cz: Number(v.cz), dx: Number(v.cx), dz: Number(v.cz) };
        }
        // A null from a real registry is authoritative once it has scanned;
        // only use bounds fallback while the registry is still empty.
        if (reg.venues && reg.venues.length) return null;
      }
    } catch { /* use bounds */ }
    for (const v of venues) {
      const b = v.bounds;
      if (b && x >= b[0] && x <= b[3] && y >= b[1] && y <= b[4] && z >= b[2] && z <= b[5]) return v;
    }
    return null;
  }

  // ------------------------------------------------------------------ refresh

  private refresh() {
    const net: any = (this.game as any).net;
    const mode: string = net ? String(net.mode ?? 'off') : 'off';
    this.mode = mode;
    this.synthetic = false;
    if (mode === 'off' || !net || !net.players || typeof net.sample !== 'function') {
      this.occupied = [];
      this.playerCount = 0;
      this.crowded = 0;
      this.setChipVisible(false);
      return;
    }
    const venues = this.venueList();
    const p = this.game.player?.position;
    const scratch: SampleOut = { x: 0, y: 0, z: 0, yaw: 0, vx: 0, vy: 0, vz: 0, flags: 0, anim: 0, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0, qw: 1 };
    const now = typeof net.serverNow === 'function' ? net.serverNow() - 100 : performance.now();
    const byId = new Map<string, Occupied>();
    let sampled = 0;
    try {
      for (const r of net.players.values()) {
        if (!r || typeof r.id !== 'number') continue;
        if (!net.sample(r.id, now, scratch)) continue;
        sampled++;
        const v = this.venueAtPoint(scratch.x, scratch.y, scratch.z, venues);
        if (!v) continue;
        let occ = byId.get(v.id);
        if (!occ) {
          const dist = p ? Math.hypot(p.x - v.dx, p.z - v.dz) : 0;
          occ = { venue: v, names: [], dist };
          byId.set(v.id, occ);
        }
        if (typeof r.name === 'string' && r.name) occ.names.push(r.name);
        else occ.names.push('guest');
      }
    } catch { /* sampling is best-effort: keep the last good panel */ }
    this.playerCount = sampled;
    this.occupied = [...byId.values()].sort((a, b) => a.dist - b.dist);
    this.crowded = this.occupied.reduce((m, o) => Math.max(m, o.names.length), 0);

    // Loopback echo bots circle spawn and rarely enter a venue: assign them to
    // the nearest venues so the panel is never empty on stream.
    if (mode === 'loop' && this.occupied.length === 0 && venues.length) {
      const names: string[] = [];
      try { for (const r of net.players.values()) if (r && typeof r.name === 'string' && r.name) names.push(r.name); } catch { /* none */ }
      if (names.length) {
        const sorted = [...venues].sort((a, b) => {
          const da = p ? Math.hypot(p.x - a.dx, p.z - a.dz) : 0;
          const db = p ? Math.hypot(p.x - b.dx, p.z - b.dz) : 0;
          return da - db;
        });
        const picks = sorted.slice(0, Math.min(NEAREST_FALLBACK, sorted.length));
        picks.forEach((v, i) => {
          const dist = p ? Math.hypot(p.x - v.dx, p.z - v.dz) : 0;
          this.occupied.push({ venue: v, names: names.slice(i * 2, i * 2 + 2).length ? names.slice(i * 2, i * 2 + 2) : [names[i % names.length]], dist });
        });
        this.occupied.sort((a, b) => a.dist - b.dist);
        this.crowded = this.occupied.reduce((m, o) => Math.max(m, o.names.length), 0);
        this.synthetic = true;
      }
    }
    this.syncChip();
  }

  // ------------------------------------------------------------------ UI

  private rows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.mode === 'off') return [{ t: 'Offline', s: 'venues appear here when you are online', dim: true }];
    if (!this.occupied.length) {
      return [
        { t: 'No one in a venue yet', s: this.playerCount ? `${this.playerCount} player(s) online, none inside a room` : 'waiting for other players…', dim: true },
      ];
    }
    return this.occupied.map((o) => ({
      t: o.venue.name,
      s: `${o.names.length} ${o.names.length === 1 ? 'person' : 'people'} · ${Math.round(o.dist)} m · ${o.names.slice(0, MAX_NAMES_SHOWN).join(', ')}${o.names.length > MAX_NAMES_SHOWN ? ` +${o.names.length - MAX_NAMES_SHOWN}` : ''}${this.synthetic ? ' · echo bot' : ''}`,
      c: o.names.length >= 3 ? '#ffb02e' : '#9ae6ff',
      act: () => this.goTo(o.venue),
    }));
  }

  private goTo(v: VenueLike) {
    (this.game as any).waypoint = { x: v.dx, z: v.dz };
    try { this.game.hud.toast(v.name, 'GPS set — head to the door'); }
    catch { try { this.game.bus.emit('toast', { big: v.name, small: 'GPS set' }); } catch { /* no HUD */ } }
  }

  private buildChip() {
    try {
      const host = this.game.hud.region('tr');
      const el = document.createElement('div');
      el.id = 'venue-presence-chip';
      el.style.cssText = 'display:none;pointer-events:auto;cursor:pointer;max-width:260px;padding:6px 10px;border-radius:8px;' +
        'background:rgba(10,14,22,.78);border:1px solid rgba(255,210,120,.5);color:#ffe9bd;' +
        'font:600 12px/1.35 system-ui,sans-serif;letter-spacing:.06em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
      el.title = 'Click to head to the nearest crowded venue';
      el.addEventListener('click', () => {
        if (this.occupied.length) this.goTo(this.occupied[0].venue);
      });
      host.appendChild(el);
      this.chip = el;
    } catch { /* HUD not ready: phone app is the primary surface */ }
  }

  private setChipVisible(on: boolean) {
    if (this.chipVisible === on) return;
    this.chipVisible = on;
    if (this.chip) this.chip.style.display = on ? 'block' : 'none';
  }

  private syncChip() {
    if (!this.chip) return;
    if (!this.occupied.length) { this.setChipVisible(false); return; }
    const top = this.occupied[0];
    const text = `◉ ${top.venue.name.toUpperCase()} · ${top.names.length} ${top.names.length === 1 ? 'person' : 'people'} · ${Math.round(top.dist)} m`;
    if (text !== this.lastChipText) { this.chip.textContent = text; this.lastChipText = text; }
    this.setChipVisible(true);
  }

  update(dt: number) {
    this.refreshAcc += dt;
    if (this.refreshAcc < 1) return;
    this.refreshAcc = 0;
    this.refresh();
  }

  debug(): { active: boolean; visible: boolean; venues: number; crowded: number; players: number; mode: string; synthetic: boolean } {
    return {
      active: this.mode !== 'off',
      visible: this.chipVisible,
      venues: this.occupied.length,
      crowded: this.crowded,
      players: this.playerCount,
      mode: this.mode,
      synthetic: this.synthetic,
    };
  }
}
