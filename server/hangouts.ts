// HAVOC BAY ONLINE - hangouts ([N21], src/net/Hangouts.ts): who hears that a player opened their place, and who may come.
// The room only relays; nothing here is stored or worth money. Identity, name and numbers are the server's, never the sender's.
import type { Client } from './room.ts';
import { pairAllowed } from './safety.ts';

const BOUNDS = 2400;
const WINDOW_MS = 10_000, MAX_IN_WINDOW = 20; // per host; extras are dropped silently

interface HangoutHost {
  clients: Map<number, Client>;
  send(c: Client, o: Record<string, unknown>): void;
  /** friends and party members; in a small room everyone, like near chat */
  mayHear(from: Client, to: Client): boolean;
}

export class HangoutRelay {
  private readonly open = new Map<Client, Record<string, unknown>>();
  private readonly rate = new Map<Client, { at: number; n: number }>();
  private readonly host: HangoutHost;
  constructor(host: HangoutHost) { this.host = host; }

  private hears(from: Client, to: Client): boolean {
    return to !== from && pairAllowed(from.safety, from.id, to.safety, to.id) && this.host.mayHear(from, to);
  }
  private tell(from: Client, msg: Record<string, unknown>): void {
    for (const o of this.host.clients.values()) if (this.hears(from, o)) this.host.send(o, msg);
  }

  onMessage(c: Client, m: Record<string, unknown>, now = Date.now()): void {
    const r = this.rate.get(c);
    if (!r || now - r.at > WINDOW_MS) this.rate.set(c, { at: now, n: 1 });
    else if (++r.n > MAX_IN_WINDOW) return;
    const base = { t: 'hangout', op: m.op, ownerId: c.id, from: c.id, name: c.name };
    if (m.op === 'open') {
      const x = Number(m.x), z = Number(m.z);
      if (!Number.isFinite(x) || !Number.isFinite(z) || Math.abs(x) > BOUNDS || Math.abs(z) > BOUNDS) return;
      const msg = { ...base, x, z, district: String(m.district ?? '').replace(/[^\w &'-]/g, '').slice(0, 40), guests: 0 };
      this.open.set(c, msg);
      this.tell(c, msg);
    } else if (m.op === 'close') {
      if (this.open.delete(c)) this.tell(c, base);
    } else if (m.op === 'music' || m.op === 'props') {
      if (!this.open.has(c)) return;
      if (m.op === 'music') { const s = Math.trunc(Number(m.station)); if (s >= 1 && s <= 9) this.tell(c, { ...base, station: s }); }
      else if (Array.isArray(m.props)) this.tell(c, { ...base, props: m.props.filter((p) => typeof p === 'string').slice(0, 6).map((p: string) => p.slice(0, 12)) });
    } else if (m.op === 'join' || m.op === 'leave') {
      const owner = this.host.clients.get(Number(m.ownerId));
      if (owner && this.open.has(owner) && this.hears(owner, c)) this.host.send(owner, { ...base, ownerId: owner.id });
    }
  }

  /** A newcomer learns which places are open. */
  onJoin(c: Client): void { for (const [owner, msg] of this.open) if (this.hears(owner, c)) this.host.send(c, msg); }

  onLeave(c: Client): void {
    this.rate.delete(c);
    if (this.open.delete(c)) this.tell(c, { t: 'hangout', op: 'close', gone: true, ownerId: c.id, from: c.id, name: c.name }); // gone: the line dropped, the party may be back
  }
}
