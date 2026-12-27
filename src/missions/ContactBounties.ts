import type { Game, System } from '../core/Game';
import { CONTACTS } from './content/contacts';
import type { ContactKey } from './types';
import { PAY } from '../systems/Bank';
import type { Ped } from '../ai/PedTypes';

/**
 * S507 [D7] Contact bounties - daily board of single-objective jobs from the
 * existing contacts (vex/brisk/doc/lux/ace/hollis/marisol) via a phone app
 * (bc tracker fallback). Templates: collect+deliver, deliver, photograph a
 * landmark, tail a ped 60 s. Pay PAY.petty..PAY.gig, +25% while wanted.
 * Board refreshes 06:00, expires 18:00; a finished/forfeited slot refills
 * after 30 real minutes. Totals persist in profile ns `bounties`. No meshes;
 * blips only while active, tracker at 1 Hz, change-only writes.
 */

type Kind = 'collect' | 'deliver' | 'photo' | 'tail';

const CONTACT_KEYS: ContactKey[] = ['vex', 'brisk', 'doc', 'lux', 'ace', 'hollis', 'marisol'];
const REFRESH_HOUR = 6;
const EXPIRY_HOUR = 18;
const REFILL_S = 30 * 60;
const TAIL_S = 60;
const TAIL_RANGE = 20;
const PICKUP_R = 3.5;
const PHOTO_R = 4;
const PHOTO_HOLD_S = 2;
const NS = 'bounties';

interface KindDef { kind: Kind; title: string; base: number; blurb: string }
const KINDS: KindDef[] = [
  { kind: 'collect', title: 'Package Run', base: 150, blurb: 'Pick up a package, then deliver it.' },
  { kind: 'deliver', title: 'Hot Drop', base: 110, blurb: 'Get to the blip and leave the drop.' },
  { kind: 'photo', title: 'Landmark Shot', base: 90, blurb: 'Stand by the landmark for 2 seconds.' },
  { kind: 'tail', title: 'Tail Watch', base: 170, blurb: 'Stay within 20 m of the ped for 60 seconds.' },
];

interface Spot { x: number; z: number; label: string }
/** Grid spots for deliver/collect legs (kerb offsets keep the player out of traffic). */
const SPOTS: Spot[] = [
  { x: 11.5, z: 50, label: 'Spawn corner' },
  { x: -41, z: 11.5, label: 'Crown Heights corner' },
  { x: 82, z: 11.5, label: 'Midline crossing' },
  { x: 164, z: 11.5, label: 'Neon Strip corner' },
  { x: 246, z: 11.5, label: 'Palm Flats corner' },
  { x: -164, z: 11.5, label: 'Rust Docks corner' },
  { x: -246, z: 11.5, label: 'Docks junction' },
  { x: 11.5, z: 82, label: 'Crown Heights mid-block' },
  { x: 11.5, z: 164, label: 'Neon Strip mid-block' },
  { x: 11.5, z: 246, label: 'Sunset Shore corner' },
  { x: -11.5, z: 82, label: 'Crown Heights west' },
  { x: -11.5, z: -82, label: 'Midline west' },
  { x: 82, z: -11.5, label: 'Midline north' },
  { x: 246, z: -11.5, label: 'Palm Flats north' },
  { x: -246, z: -11.5, label: 'Docks north' },
  { x: 164, z: -123, label: 'Neon Strip south' },
  { x: -164, z: -41, label: 'Rust Docks south' },
  { x: 287, z: 369, label: 'Sunset Shore east' },
  { x: -287, z: 41, label: 'Rust Docks market' },
  { x: 262, z: 600, label: 'Pier Nine approach' },
];

interface Offer {
  id: string;
  contact: ContactKey;
  kind: Kind;
  title: string;
  blurb: string;
  x: number; z: number; label: string;
  pay: number;
  expiryAbs: number; // day * 24 + EXPIRY_HOUR
}

interface Active extends Offer {
  stage: number; // collect: 0 pickup, 1 deliver
  secondX: number; secondZ: number; secondLabel: string;
  progress: number; // tail seconds banked / photo hold seconds
  holdT: number;
  ped: Ped | null;
}

export class ContactBounties implements System {
  private offers: Offer[] = [];
  private active: Active | null = null;
  private pendingRefills: number[] = [];
  private done = 0;
  private forfeits = 0;
  private day = 0;
  private prevTod = 0;
  private pollT = 0;
  private seq = 0;
  private tracker: HTMLDivElement | null = null;
  private trackerText = '';

  constructor(private game: Game) {
    (game as any).contactBounties = this;
    this.prevTod = game.gfx?.timeOfDay ?? 0;
    this.load();
    this.makeTracker();
    this.registerPhone();
    this.refreshBoard(true);
  }

  debug() {
    return {
      active: !!this.active,
      visible: !!this.tracker && this.tracker.style.display !== 'none',
      offered: this.offers.length,
      done: this.done,
      activeId: this.active ? this.active.id : null,
      kind: this.active ? this.active.kind : null,
      forfeits: this.forfeits,
    };
  }

  // ------------------------------------------------------------------ persistence

  private load(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      const d = prof.get(NS, 'done', 0);
      if (typeof d === 'number' && Number.isFinite(d) && d >= 0) this.done = Math.floor(d);
      const f = prof.get(NS, 'forfeits', 0);
      if (typeof f === 'number' && Number.isFinite(f) && f >= 0) this.forfeits = Math.floor(f);
    } catch { /* in-memory only */ }
  }

  private save(): void {
    const prof = (this.game as any).profile;
    try {
      prof?.set?.(NS, 'done', this.done);
      prof?.set?.(NS, 'forfeits', this.forfeits);
    } catch { /* in-memory only */ }
  }

  // ------------------------------------------------------------------ generation

  private expiryAbs(): number {
    const tod = this.game.gfx?.timeOfDay ?? 0;
    return (this.day + (tod < EXPIRY_HOUR ? 0 : 1)) * 24 + EXPIRY_HOUR;
  }

  private payFor(kind: Kind): number {
    const def = KINDS.find((k) => k.kind === kind) ?? KINDS[0];
    const hot = this.game.wanted?.level > 0 ? 1.25 : 1;
    return Math.max(PAY.petty, Math.min(PAY.gig, Math.round(def.base * hot / 10) * 10));
  }

  private pickSpot(exclude: Spot | null): Spot {
    let s = SPOTS[Math.floor(Math.random() * SPOTS.length)];
    if (exclude && s === exclude) s = SPOTS[(SPOTS.indexOf(s) + 1 + Math.floor(Math.random() * 7)) % SPOTS.length];
    return s;
  }

  private makeOffer(): Offer {
    const contact = CONTACT_KEYS[Math.floor(Math.random() * CONTACT_KEYS.length)];
    const def = KINDS[Math.floor(Math.random() * KINDS.length)];
    let spot = this.pickSpot(null);
    let label = spot.label;
    if (def.kind === 'photo') {
      const lms = this.game.city?.landmarks;
      if (lms && lms.length > 0) {
        const lm = lms[Math.floor(Math.random() * lms.length)];
        spot = { x: Math.round(lm.position.x), z: Math.round(lm.position.z), label: lm.name };
        label = lm.name;
      } else {
        label = 'the tower';
      }
    }
    return {
      id: `${contact}-${def.kind}-${++this.seq}`,
      contact, kind: def.kind, title: def.title, blurb: def.blurb,
      x: spot.x, z: spot.z, label, pay: this.payFor(def.kind), expiryAbs: this.expiryAbs(),
    };
  }

  private refreshBoard(initial = false): void {
    const kinds = [...KINDS].sort(() => Math.random() - 0.5);
    this.offers = kinds.slice(0, 3).map((def) => {
      const o = this.makeOffer();
      o.kind = def.kind; o.title = def.title; o.blurb = def.blurb; o.pay = this.payFor(def.kind);
      return o;
    });
    if (!initial) this.game.hud?.toast('BOUNTY BOARD', 'Three fresh contact bounties on your phone');
  }

  private scheduleRefill(): void {
    this.pendingRefills.push(this.game.time + REFILL_S);
  }

  // ------------------------------------------------------------------ accept / end

  private accept(offer: Offer): void {
    if (this.active) {
      this.game.hud?.toast('BOUNTY RUNNING', `${this.active.title} is live - finish or let it expire`);
      return;
    }
    const idx = this.offers.indexOf(offer);
    if (idx < 0) return;
    this.offers.splice(idx, 1);
    const active: Active = {
      ...offer, stage: 0, secondX: 0, secondZ: 0, secondLabel: '', progress: 0, holdT: 0, ped: null,
    };
    if (offer.kind === 'collect') {
      const second = this.pickSpot(SPOTS.find((s) => s.x === offer.x && s.z === offer.z) ?? null);
      active.secondX = second.x; active.secondZ = second.z; active.secondLabel = second.label;
    }
    if (offer.kind === 'tail') {
      active.ped = this.findPed();
      if (!active.ped) {
        this.offers.unshift(offer);
        this.game.hud?.toast('NO TARGET NEARBY', 'A ped must be within 150 m to tail - try again in a moment');
        return;
      }
    }
    this.active = active;
    const c = CONTACTS[offer.contact];
    this.game.bus.emit('mission', { kind: 'start', id: 'contact-bounty', text: `${c.name} - ${offer.title}` });
    this.game.hud?.toast('BOUNTY ACCEPTED', `${c.name}: ${offer.title} at ${offer.label} - pays ${offer.pay} dollars`);
  }

  private findPed(): Ped | null {
    const peds: Ped[] | undefined = (this.game as any).pedestrians?.peds;
    if (!peds || peds.length === 0) return null;
    const pp = this.game.player.position;
    let best: Ped | null = null;
    let bestD = 150;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i];
      if (!p.alive || p.state === 'dead') continue;
      const d = Math.hypot(p.position.x - pp.x, p.position.z - pp.z);
      if (d < bestD) { bestD = d; best = p; }
    }
    return best;
  }

  private complete(): void {
    const a = this.active;
    if (!a) return;
    this.active = null;
    this.done++;
    this.save();
    this.game.bus.emit('mission', { kind: 'pass', id: 'contact-bounty', text: `${a.title} · $${a.pay}` });
    this.game.bus.emit('cash', { amount: a.pay, reason: `contact-bounty: ${a.title}` });
    this.game.hud?.toast(`BOUNTY PAID +$${a.pay}`, `${CONTACTS[a.contact].name} thanks you - next board slot in 30 min`);
    this.scheduleRefill();
  }

  private forfeit(live: boolean): void {
    const a = this.active;
    if (live && !a) return;
    if (live) this.active = null;
    this.forfeits++;
    this.save();
    this.game.bus.emit('mission', { kind: 'fail', id: 'contact-bounty', text: live ? `${a!.title} expired` : 'bounty expired' });
    this.game.hud?.toast('BOUNTY FORFEITED', live ? `${a!.title} ran past 18:00 - the slot returns in 30 min` : 'An offer ran past 18:00');
    this.scheduleRefill();
  }

  // ------------------------------------------------------------------ tracking

  private distTo(x: number, z: number): number {
    const pp = this.game.player.position;
    return Math.hypot(pp.x - x, pp.z - z);
  }

  private track(dt: number): void {
    const a = this.active;
    if (!a) return;
    const pp = this.game.player.position;
    if (a.kind === 'tail') {
      if (!a.ped || !a.ped.alive) a.ped = this.findPed();
      if (a.ped) {
        const d = Math.hypot(a.ped.position.x - pp.x, a.ped.position.z - pp.z);
        if (d <= TAIL_RANGE) a.progress += dt;
        else a.progress = Math.max(0, a.progress - dt * 2);
        if (d > 120 && a.progress > 0) a.progress = Math.max(0, a.progress - dt * 3);
        if (a.progress >= TAIL_S) { this.complete(); return; }
      }
      return;
    }
    if (a.kind === 'collect' && a.stage === 0) {
      if (this.distTo(a.x, a.z) <= PICKUP_R) {
        a.stage = 1;
        this.game.hud?.toast('PACKAGE SECURED', `Deliver it to ${a.secondLabel}`);
      }
      return;
    }
    if (a.kind === 'collect' || a.kind === 'deliver') {
      const tx = a.kind === 'collect' ? a.secondX : a.x;
      const tz = a.kind === 'collect' ? a.secondZ : a.z;
      if (this.distTo(tx, tz) <= PICKUP_R) this.complete();
      return;
    }
    if (a.kind === 'photo') {
      if (this.distTo(a.x, a.z) <= PHOTO_R) {
        a.holdT += dt;
        if (a.holdT >= PHOTO_HOLD_S) this.complete();
      } else {
        a.holdT = Math.max(0, a.holdT - dt * 2);
      }
    }
  }

  private targetPoint(): { x: number; z: number; color: string } | null {
    const a = this.active;
    if (!a) return null;
    const c = CONTACTS[a.contact].color;
    if (a.kind === 'tail' && a.ped) return { x: a.ped.position.x, z: a.ped.position.z, color: '#ff7a9c' };
    if (a.kind === 'collect' && a.stage === 1) return { x: a.secondX, z: a.secondZ, color: c };
    return { x: a.x, z: a.z, color: c };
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
      if (abs >= this.offers[i].expiryAbs) {
        this.offers.splice(i, 1);
        this.forfeit(false);
      }
    }
    for (let i = this.pendingRefills.length - 1; i >= 0; i--) {
      if (this.game.time >= this.pendingRefills[i]) {
        this.pendingRefills.splice(i, 1);
        if (this.offers.length < 3 && (!this.active || !this.offers.some((o) => o.id === this.active!.id))) this.offers.push(this.makeOffer());
      }
    }
    this.setTracker(this.trackerTextFor());
  }

  private trackerTextFor(): string {
    const a = this.active;
    if (!a) return '';
    const c = CONTACTS[a.contact];
    const left = Math.max(0, a.expiryAbs - (this.day * 24 + (this.game.gfx?.timeOfDay ?? 0)));
    const mins = Math.floor(left / 60);
    if (a.kind === 'tail') return `BOUNTY ${a.title} (${c.name}): tail ${Math.floor(a.progress)} / ${TAIL_S} s - ${a.pay} dollars - ${mins} min left`;
    if (a.kind === 'photo') return `BOUNTY ${a.title} (${c.name}): hold at ${a.label} ${Math.floor(a.holdT)} / ${PHOTO_HOLD_S} s - ${a.pay} dollars - ${mins} min left`;
    if (a.kind === 'collect' && a.stage === 1) return `BOUNTY ${a.title} (${c.name}): deliver to ${a.secondLabel} - ${a.pay} dollars - ${mins} min left`;
    return `BOUNTY ${a.title} (${c.name}): go to ${a.label} - ${a.pay} dollars - ${mins} min left`;
  }

  // ------------------------------------------------------------------ phone / tracker

  private makeTracker(): void {
    try {
      this.tracker = document.createElement('div');
      this.tracker.id = 'contact-bounties';
      this.tracker.style.cssText = 'pointer-events:none;font:12px/1.5 ui-monospace,monospace;color:#ffd45a;'
        + 'background:rgba(8,10,16,.72);border:1px solid rgba(255,212,90,.45);border-radius:8px;padding:6px 10px;display:none';
      const host = (this.game as any).hud?.region?.('bc');
      (host ?? document.getElementById('ui') ?? document.body).appendChild(this.tracker);
    } catch { /* tracker is a nicety; the phone board still works */ }
  }

  private setTracker(text: string): void {
    if (!this.tracker) return;
    if (text === '') {
      if (this.tracker.style.display !== 'none') this.tracker.style.display = 'none';
      this.trackerText = '';
      return;
    }
    if (text !== this.trackerText) {
      this.trackerText = text;
      this.tracker.textContent = text;
    }
    if (this.tracker.style.display === 'none') this.tracker.style.display = 'block';
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'bounties', name: 'BOUNTIES', glyph: '◎',
        bg: 'linear-gradient(135deg,#ffd45a,#ff5e3a)',
        rows: () => this.phoneRows(),
      });
    } catch { /* phone board is optional; the tracker still shows live progress */ }
  }

  private phoneRows(): { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] {
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (this.active) {
      const a = this.active;
      rows.push({ t: `LIVE: ${a.title}`, c: '#ffd45a', s: this.trackerTextFor() || `${a.blurb} Pays ${a.pay} dollars` });
    }
    for (const o of this.offers) {
      const c = CONTACTS[o.contact];
      rows.push({
        t: `${c.name} - ${o.title}`, c: c.color,
        s: `${o.blurb} At ${o.label} - ${Math.round(this.distTo(o.x, o.z))} m - pays ${o.pay} dollars - until 18:00`,
        act: () => this.accept(o),
      });
    }
    if (rows.length === 0) rows.push({ t: 'Board empty', s: 'Fresh bounties at 06:00, replacements in 30 min', dim: true });
    return rows;
  }

  // ------------------------------------------------------------------ frame

  update(dt: number): void {
    if (dt <= 0 || this.game.dead) return;
    this.track(dt);
    const tp = this.targetPoint();
    if (tp) this.game.frameBlips.push({ x: tp.x, z: tp.z, color: tp.color, size: 12 });
    this.pollT += dt;
    if (this.pollT < 1) return;
    this.pollT = 0;
    this.housekeeping();
  }
}
