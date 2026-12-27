import type { Game, System, Blip } from '../core/Game';
import { PAY } from './Bank';

/**
 * S891 Phone Bounty Board: a Pulse OS app (key `bounty-board`) with three
 * daily bounties - collect a package, deliver to a blip, photograph a
 * landmark. Templates mirror ContactBounties (collect/deliver/photo, 18:00
 * expiry, 30 real-minute refills) and Bounties (wanted bonus), verified
 * live through game.feature('Bounties') / game.feature('ContactBounties')
 * with `?.`. Pay is locked when a bounty is taken: PAY.petty..PAY.gig,
 * +25% while wanted. No meshes: one frame blip while active, DOM only in
 * the phone rows / 1 Hz tracker. Persisted in profile ns `bountyBoard`.
 */

type Kind = 'collect' | 'deliver' | 'photo';

const NS = 'bountyBoard';
const REFRESH_HOUR = 6;
const EXPIRY_HOUR = 18;
const REFILL_S = 30 * 60;
const PICKUP_R = 3.5;
const PHOTO_R = 4.5;
const PHOTO_HOLD_S = 2;

const BASE: Record<Kind, number> = { collect: 160, deliver: 110, photo: 90 };
const TITLE: Record<Kind, string> = {
  collect: 'Package Run',
  deliver: 'Hot Drop',
  photo: 'Landmark Shot',
};
const BLURB: Record<Kind, string> = {
  collect: 'Pick up the package, then deliver it to the second blip.',
  deliver: 'Get to the blip and leave the drop.',
  photo: 'Hold the prompt at the landmark for 2 seconds to shoot it.',
};

interface Spot { x: number; z: number; label: string }
/** Kerb spots on the city grid, near the show spot (-68, 27) and beyond.
 *  Board centre moved from (14, 26), inside a building, to (-68, 12) on the
 *  pavement of street z = 0; this is a phone-only board (no meshes), so only
 *  the anchor / blip / show spot change - the bounty spots are city-wide. */
const SPOTS: Spot[] = [
  { x: 11.5, z: 50, label: 'Spawn corner' },
  { x: 82, z: 11.5, label: 'Midline crossing' },
  { x: -41, z: 11.5, label: 'Crown Heights corner' },
  { x: 164, z: 11.5, label: 'Neon Strip corner' },
  { x: 246, z: 11.5, label: 'Palm Flats corner' },
  { x: -164, z: 11.5, label: 'Rust Docks corner' },
  { x: -246, z: 11.5, label: 'Docks junction' },
  { x: 11.5, z: 82, label: 'Crown Heights mid-block' },
  { x: 11.5, z: 164, label: 'Neon Strip mid-block' },
  { x: 11.5, z: 246, label: 'Sunset Shore corner' },
  { x: -11.5, z: 82, label: 'Crown Heights west' },
  { x: 82, z: -11.5, label: 'Midline north' },
  { x: 246, z: -11.5, label: 'Palm Flats north' },
  { x: -246, z: -11.5, label: 'Docks north' },
  { x: 287, z: 369, label: 'Sunset Shore east' },
  { x: -287, z: 41, label: 'Rust Docks market' },
  { x: 262, z: 600, label: 'Pier Nine approach' },
];

interface Offer {
  id: string;
  kind: Kind;
  x: number; z: number; label: string;
  secondX: number; secondZ: number; secondLabel: string;
  expiryAbs: number; // day * 24 + EXPIRY_HOUR
}

interface Active extends Offer {
  stage: number; // collect: 0 pickup, 1 deliver
  pay: number;   // locked at accept, wanted bonus included
  wanted: boolean;
}

export class PhoneBountyBoard implements System {
  static anchor = { x: -68, z: 12, r: 500 }; // Show spot: -68, 2, 27, looking north at the board centre

  private offers: Offer[] = [];
  private active: Active | null = null;
  private pendingRefills: number[] = [];
  private done = 0;
  private forfeits = 0;
  private earned = 0;
  private day = 0;
  private prevTod = 0;
  private pollT = 0;
  private seq = 0;
  private disposed = false;
  private blip: Blip = { x: -68, z: 12, color: '#ffd45a', size: 12 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  constructor(private game: Game) {
    (game as any).phoneBountyBoard = this;
    this.prevTod = game.gfx?.timeOfDay ?? 0;
    this.load();
    this.makeHud();
    this.registerPhone();
    if (!this.offers.length) this.refreshBoard(true);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.dropActive('Down - bounty dropped'); });
  }

  debug() {
    return {
      active: !!this.active,
      visible: !!this.active || this.phoneOpen(),
      offered: this.offers.length,
      done: this.done,
      forfeits: this.forfeits,
      earned: this.earned,
      kind: this.active ? this.active.kind : null,
      stage: this.active ? this.active.stage : -1,
    };
  }

  busy(): boolean { return !!this.active; }

  // ------------------------------------------------------------------ persistence

  private load(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      const d = prof.get(NS, 'done', 0);
      if (typeof d === 'number' && Number.isFinite(d) && d >= 0) this.done = Math.floor(d);
      const f = prof.get(NS, 'forfeits', 0);
      if (typeof f === 'number' && Number.isFinite(f) && f >= 0) this.forfeits = Math.floor(f);
      const e = prof.get(NS, 'earned', 0);
      if (typeof e === 'number' && Number.isFinite(e) && e >= 0) this.earned = Math.floor(e);
      const saved = prof.get(NS, 'offers', null);
      if (Array.isArray(saved) && saved.length && (this.game.gfx?.timeOfDay ?? 0) < EXPIRY_HOUR) {
        const clean: Offer[] = [];
        for (const o of saved) {
          if (o && (o.kind === 'collect' || o.kind === 'deliver' || o.kind === 'photo')
            && Number.isFinite(o.x) && Number.isFinite(o.z) && typeof o.id === 'string') {
            clean.push({
              id: o.id, kind: o.kind, x: o.x, z: o.z, label: typeof o.label === 'string' ? o.label : 'the bay',
              secondX: Number.isFinite(o.secondX) ? o.secondX : o.x,
              secondZ: Number.isFinite(o.secondZ) ? o.secondZ : o.z,
              secondLabel: typeof o.secondLabel === 'string' ? o.secondLabel : 'the bay',
              expiryAbs: this.expiryAbs(),
            });
          }
        }
        if (clean.length) this.offers = clean.slice(0, 3);
      }
    } catch { /* in-memory only */ }
  }

  private save(): void {
    const prof = (this.game as any).profile;
    try {
      prof?.set?.(NS, 'done', this.done);
      prof?.set?.(NS, 'forfeits', this.forfeits);
      prof?.set?.(NS, 'earned', this.earned);
      prof?.set?.(NS, 'offers', this.offers.map((o) => ({ ...o })));
    } catch { /* in-memory only */ }
  }

  // ------------------------------------------------------------------ generation

  private expiryAbs(): number {
    const tod = this.game.gfx?.timeOfDay ?? 0;
    return (this.day + (tod < EXPIRY_HOUR ? 0 : 1)) * 24 + EXPIRY_HOUR;
  }

  /** Pay for a kind, priced as it stands right now (+25% while wanted). */
  private payFor(kind: Kind): number {
    const hot = this.game.wanted?.level > 0 ? 1.25 : 1;
    return Math.max(PAY.petty, Math.min(PAY.gig, Math.round(BASE[kind] * hot / 10) * 10));
  }

  private pickSpot(exclude: Spot | null): Spot {
    let s = SPOTS[Math.floor(Math.random() * SPOTS.length)];
    if (exclude && s === exclude) s = SPOTS[(SPOTS.indexOf(s) + 1 + Math.floor(Math.random() * 7)) % SPOTS.length];
    return s;
  }

  private makeOffer(kind: Kind): Offer {
    let spot = this.pickSpot(null);
    if (kind === 'photo') {
      const lms = this.game.city?.landmarks;
      const near = lms?.filter((l) => Math.abs(l.position.x) < 420 && Math.abs(l.position.z) < 720) ?? [];
      if (near.length) {
        const lm = near[Math.floor(Math.random() * near.length)];
        spot = { x: Math.round(lm.position.x), z: Math.round(lm.position.z), label: lm.name };
      } else {
        spot = { x: 11.5, z: 82, label: 'Founders Needle' };
      }
    }
    const second = kind === 'collect' ? this.pickSpot(spot) : spot;
    return {
      id: `${kind}-${++this.seq}-${Math.floor(Math.random() * 1e6)}`,
      kind, x: spot.x, z: spot.z, label: spot.label,
      secondX: second.x, secondZ: second.z, secondLabel: second.label,
      expiryAbs: this.expiryAbs(),
    };
  }

  private refreshBoard(initial = false): void {
    const kinds: Kind[] = (['collect', 'deliver', 'photo'] as Kind[]).sort(() => Math.random() - 0.5);
    this.offers = kinds.map((k) => this.makeOffer(k));
    this.save();
    if (!initial) this.game.hud?.toast('BOUNTY BOARD', 'Three fresh bounties on your phone - until 18:00');
  }

  private scheduleRefill(): void { this.pendingRefills.push(this.game.time + REFILL_S); }

  // ------------------------------------------------------------------ accept / end

  private accept(offer: Offer): void {
    if (this.disposed) return;
    if (this.active) {
      this.game.hud?.toast('BOUNTY RUNNING', `${TITLE[this.active.kind]} is live - finish it or let it expire`);
      return;
    }
    const idx = this.offers.indexOf(offer);
    if (idx < 0) return;
    this.offers.splice(idx, 1);
    const wanted = this.game.wanted?.level > 0;
    this.active = { ...offer, stage: 0, pay: this.payFor(offer.kind), wanted };
    this.save();
    this.game.bus.emit('mission', { kind: 'start', id: 'phone-bounty', text: `${TITLE[offer.kind]} at ${offer.label}` });
    this.game.hud?.toast('BOUNTY TAKEN', `${TITLE[offer.kind]} at ${offer.label} - pays ${this.active.pay} dollars${wanted ? ' (wanted +25%)' : ''} - until 18:00`);
  }

  private dropActive(reason: string): void {
    if (!this.active) return;
    this.active = null;
    this.setHud('');
    this.game.hud?.toast('BOUNTY DROPPED', reason);
    this.scheduleRefill();
  }

  private complete(): void {
    const a = this.active;
    if (!a) return;
    this.active = null;
    this.done++;
    this.earned += a.pay;
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'phone-bounty', text: `${TITLE[a.kind]} · $${a.pay}` });
    this.game.bus.emit('cash', { amount: a.pay, reason: `phone-bounty: ${TITLE[a.kind]}` });
    this.game.hud?.toast(`BOUNTY PAID +$${a.pay}`, `${TITLE[a.kind]} banked${a.wanted ? ' with the wanted +25%' : ''} - next slot in 30 min`);
    this.scheduleRefill();
  }

  private forfeit(live: boolean): void {
    if (live && !this.active) return;
    if (live) this.active = null;
    this.forfeits++;
    this.save();
    this.game.bus.emit('mission', { kind: 'fail', id: 'phone-bounty', text: live ? 'bounty ran past 18:00' : 'bounty expired' });
    this.game.hud?.toast('BOUNTY FORFEITED', live ? 'Ran past 18:00 - the slot returns in 30 min' : 'An offer ran past 18:00');
    this.scheduleRefill();
  }

  // ------------------------------------------------------------------ tracking

  private distTo(x: number, z: number): number {
    const p = this.game.player.position;
    return Math.hypot(p.x - x, p.z - z);
  }

  private target(): { x: number; z: number } | null {
    const a = this.active;
    if (!a) return null;
    if (a.kind === 'collect' && a.stage === 1) return { x: a.secondX, z: a.secondZ };
    return { x: a.x, z: a.z };
  }

  private track(): void {
    const a = this.active;
    if (!a || this.game.dead) return;
    const t = this.target();
    if (!t) return;
    if (a.kind === 'photo') {
      // Hold-to-work 2 s through the interact arbiter (R4): tap on phones,
      // hold E on desktop. Proximity alone never banks a photo.
      if (!this.game.player.vehicle && this.distTo(t.x, t.z) <= PHOTO_R) {
        (this.game as any).interact?.offer({
          id: 'phone-bounty-photo', x: t.x, y: 1, z: t.z, r: PHOTO_R, priority: 7, hold: PHOTO_HOLD_S,
          label: `SHOOT ${a.label} - hold to work, +${a.pay} dollars`,
          act: () => this.complete(),
        });
      }
      return;
    }
    if (this.distTo(t.x, t.z) > PICKUP_R) return;
    if (a.kind === 'collect' && a.stage === 0) {
      a.stage = 1;
      this.game.hud?.toast('PACKAGE SECURED', `Deliver it to ${a.secondLabel}`);
    } else {
      this.complete();
    }
  }

  // ------------------------------------------------------------------ 1 Hz housekeeping

  private housekeeping(): void {
    const tod = this.game.gfx?.timeOfDay ?? 0;
    if (this.prevTod >= 23 && tod < 1) this.day++;
    if (this.prevTod < REFRESH_HOUR && tod >= REFRESH_HOUR) this.refreshBoard();
    this.prevTod = tod;
    const abs = this.day * 24 + tod;
    if (this.active && abs >= this.active.expiryAbs) this.forfeit(true);
    for (let i = this.offers.length - 1; i >= 0; i--) {
      if (abs >= this.offers[i].expiryAbs) { this.offers.splice(i, 1); this.forfeit(false); }
    }
    for (let i = this.pendingRefills.length - 1; i >= 0; i--) {
      if (this.game.time >= this.pendingRefills[i]) {
        this.pendingRefills.splice(i, 1);
        if (this.offers.length < 3) {
          const have = new Set(this.offers.map((o) => o.kind));
          const next = (['collect', 'deliver', 'photo'] as Kind[]).find((k) => !have.has(k)) ?? 'deliver';
          this.offers.push(this.makeOffer(next));
          this.save();
        }
      }
    }
    this.setHud(this.hudText());
  }

  private hudText(): string {
    const a = this.active;
    if (!a) return '';
    const left = Math.max(0, a.expiryAbs - (this.day * 24 + (this.game.gfx?.timeOfDay ?? 0)));
    const mins = Math.floor(left / 60);
    const head = `BOUNTY ${TITLE[a.kind]} - ${a.pay} dollars - ${mins} min left`;
    if (a.kind === 'photo') return `${head} - hold at ${a.label}`;
    if (a.kind === 'collect' && a.stage === 1) return `${head} - deliver to ${a.secondLabel}`;
    return `${head} - go to ${a.label}`;
  }

  // ------------------------------------------------------------------ phone / HUD

  private phoneOpen(): boolean { return (this.game as any).phone?.open === true; }

  /** Live cross-check against the two bounty systems this board mirrors. */
  private crossCheck(): string {
    try {
      const cb = this.game.feature<{ debug?: () => { active?: boolean; offered?: number } }>('ContactBounties');
      const b = this.game.feature<{ debug?: () => { active?: boolean } }>('Bounties');
      const parts: string[] = [];
      const cbd = typeof cb?.debug === 'function' ? cb.debug() : undefined;
      if (cbd) parts.push(`ContactBounties: ${cbd.active ? 'live' : 'idle'} (${cbd.offered ?? 0} offered)`);
      const bd = typeof b?.debug === 'function' ? b.debug() : undefined;
      if (bd) parts.push(`Bounties: ${bd.active ? 'live' : 'idle'}`);
      return parts.length ? parts.join(' · ') : 'Board templates: collect / deliver / photo';
    } catch { return 'Board templates: collect / deliver / photo'; }
  }

  private makeHud(): void {
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'pointer-events:none;font:700 14px Rajdhani,sans-serif;color:#ffd45a;text-shadow:0 2px 4px #000;text-align:center;display:none';
      (this.game as any).hud?.region?.('bc')?.appendChild(this.hud);
    } catch { /* HUD is a nicety; the phone board still works */ }
  }

  private setHud(s: string): void {
    if (!this.hud || s === this.lastHud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private registerPhone(): void {
    try {
      const phone = (this.game as any).phone;
      if (!phone || typeof phone.registerApp !== 'function') return;
      phone.registerApp({
        key: 'bounty-board', name: 'BOUNTY', glyph: '◎',
        bg: 'linear-gradient(135deg,#ffd45a,#ff5e3a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone board is optional */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    if (this.disposed) return [{ t: 'Board restarting', s: 'Come back in a moment', dim: true }];
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: 'BOUNTY BOARD', c: '#ffd45a', s: `${this.crossCheck()} · ${this.done} banked, ${this.forfeits} forfeited, ${this.earned} dollars earned` },
    ];
    if (this.active) {
      const a = this.active;
      rows.push({
        t: `LIVE: ${TITLE[a.kind]}`, c: '#ffd45a',
        s: `${a.kind === 'collect' && a.stage === 1 ? `Deliver to ${a.secondLabel}` : a.kind === 'photo' ? `Hold at ${a.label} for ${PHOTO_HOLD_S} s` : `Go to ${a.label}`} - pays ${a.pay} dollars - until 18:00`,
      });
      rows.push({ t: 'Abandon live bounty', s: 'No payout, slot returns in 30 min', dim: true, act: () => this.dropActive('Bounty abandoned') });
    }
    for (const o of this.offers) {
      const wanted = this.game.wanted?.level > 0;
      rows.push({
        t: `${TITLE[o.kind]} - ${o.label}`, c: '#ffd45a',
        s: `${BLURB[o.kind]} ${Math.round(this.distTo(o.x, o.z))} m - pays ${this.payFor(o.kind)} dollars${wanted ? ' (wanted +25% if taken now)' : ''} - until 18:00`,
        act: () => this.accept(o),
      });
    }
    if (!this.active && !this.offers.length) {
      rows.push({ t: 'Board empty', s: 'Fresh bounties at 06:00, replacements in 30 min', dim: true });
    }
    return rows;
  }

  // ------------------------------------------------------------------ frame

  update(dt: number): void {
    if (this.disposed || dt <= 0 || this.game.dead) return;
    this.track();
    const t = this.target();
    if (t) {
      this.blip.x = t.x;
      this.blip.z = t.z;
      this.game.frameBlips.push(this.blip);
    }
    this.pollT += dt;
    if (this.pollT < 1) return;
    this.pollT = 0;
    this.housekeeping();
  }

  dispose(): void {
    this.disposed = true;
    this.active = null;
    this.offers = [];
    this.pendingRefills.length = 0;
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).phoneBountyBoard;
  }
}
