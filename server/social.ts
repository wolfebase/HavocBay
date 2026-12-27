// HAVOC BAY ONLINE — friends and parties ([S7], docs/MULTIPLAYER.md §3.2).
// Decoupled from Room like combat.ts: it owns the social state, Room stays the only place that
// writes to the wire (via host.send). No DOM, no enums, no parameter properties (Node type
// stripping runs this file).
//
// Friends: identity is the persistent dbId when the player has one (profile.friends, written
// through db.savePlayer via host.persist, so it survives restarts); ephemeral guests (no dbId)
// get a per-connection key that dies with the socket. Requests are kept in memory until
// accepted (no expiry, capped per target) and re-delivered on the target's next join.
// Parties are in-memory per Room: max 6, one leader (leadership passes to the earliest
// remaining member when the leader leaves), invites expire after 60 s. Single-shard build:
// there is no second shard to joinShard into yet ([S8]); invites only land on players in
// this Room, and party chat routes only to members.
import { pairAllowed } from './safety.ts';
import type { Client } from './room.ts';

export const SOCIAL = {
  MAX_FRIENDS: 200,
  MAX_PENDING: 50,
  PARTY_MAX: 6,
  INVITE_MS: 60_000,
} as const;

export interface SocialHost {
  readonly shard: string;
  clients: Map<number, Client>;
  send(c: Client, obj: Record<string, unknown>): void;
  persist(dbId: number, patch: Record<string, unknown>): void;
}

interface FriendRequest {
  fromKey: string;
  fromDbId: number;
  fromName: string;
  at: number;
}

interface Party {
  id: number;
  leader: string; // friend key of the leader
  members: string[]; // friend keys, join order (leader first)
  invites: Map<string, { from: string; expiresAt: number }>;
}

const isKey = (k: string): boolean => /^d\d+$/.test(k) || /^e\d+$/.test(k);
const dbIdOfKey = (k: string): number => (k.startsWith('d') ? Number(k.slice(1)) : 0);

export class SocialManager {
  private readonly host: SocialHost;
  private readonly keys = new Map<Client, string>();
  private ephemeralSeq = 0;
  private nextPartyId = 1;
  private readonly friends = new Map<string, Set<string>>();
  private readonly pending = new Map<string, Map<string, FriendRequest>>();
  private readonly parties = new Map<number, Party>();

  constructor(host: SocialHost) {
    this.host = host;
  }

  /** Stable social key for a connection: persistent dbId when it has one, else ephemeral. */
  keyFor(c: Client): string {
    let k = this.keys.get(c);
    if (!k) {
      k = c.dbId > 0 ? `d${c.dbId}` : `e${++this.ephemeralSeq}`;
      this.keys.set(c, k);
    }
    return k;
  }

  onlineByKey(key: string): Client | undefined {
    for (const c of this.host.clients.values()) if (this.keyFor(c) === key) return c;
    return undefined;
  }

  /** friends, or in the same party */
  close(a: Client, b: Client): boolean {
    const ka = this.keyFor(a), kb = this.keyFor(b);
    return !!this.friends.get(ka)?.has(kb) || !!this.partyOf(ka)?.members.includes(kb);
  }

  friendCount(key: string): number {
    return this.friends.get(key)?.size ?? 0;
  }

  partyOf(key: string): Party | undefined {
    for (const p of this.parties.values()) if (p.members.includes(key)) return p;
    return undefined;
  }

  // ---------------------------------------------------------------- presence

  onJoin(c: Client): void {
    const key = this.keyFor(c);
    // Seed persisted friends (profile.friends is a number[] of dbIds, written by persistFriends).
    const stored = c.profile.friends;
    if (Array.isArray(stored)) {
      let set = this.friends.get(key);
      for (const v of stored) {
        if (Number.isInteger(v) && (v as number) > 0 && v !== c.dbId) {
          if (!set) { set = new Set(); this.friends.set(key, set); }
          set.add(`d${v}`);
        }
      }
    }
    this.sendFriendList(c);
    // Re-deliver any pending requests that arrived while offline.
    const reqs = this.pending.get(key);
    if (reqs) {
      for (const r of reqs.values()) {
        this.host.send(c, { t: 'friend', op: 'request', id: this.transientId(r.fromKey), dbId: r.fromDbId, name: r.fromName });
      }
    }
    // Tell online friends this player is here.
    const set = this.friends.get(key);
    if (set) {
      for (const fk of set) {
        const o = this.onlineByKey(fk);
        if (o) this.host.send(o, { t: 'friendStatus', id: c.id, dbId: c.dbId, name: c.name, online: true, shard: this.host.shard });
      }
    }
  }

  onLeave(c: Client): void {
    const key = this.keyFor(c);
    const set = this.friends.get(key);
    if (set) {
      for (const fk of [...set]) {
        const o = this.onlineByKey(fk);
        if (o) this.host.send(o, { t: 'friendStatus', id: c.id, dbId: c.dbId, name: c.name, online: false, shard: this.host.shard });
      }
    }
    // Ephemeral keys die with the socket: drop them from every friend set.
    if (key.startsWith('e')) {
      for (const s of this.friends.values()) s.delete(key);
      this.friends.delete(key);
      this.pending.delete(key);
    }
    // Party membership ends on disconnect; leadership passes to the earliest remaining member.
    const party = this.partyOf(key);
    if (party) {
      party.members = party.members.filter((m) => m !== key);
      if (party.leader === key && party.members.length > 0) party.leader = party.members[0];
      if (party.members.length === 0) this.parties.delete(party.id);
      else this.notifyParty(party, { t: 'party', op: 'left', id: c.id });
      this.sendPartyState(party);
    }
    this.keys.delete(c);
  }

  /** 1 Hz: expire invites, then broadcast partyState to every party member. */
  tick(now: number = Date.now()): void {
    for (const p of [...this.parties.values()]) {
      for (const [targetKey, {from,expiresAt}] of [...p.invites]) {
        if (expiresAt <= now) {
          p.invites.delete(targetKey);
          const target = this.onlineByKey(targetKey);
          if (target) this.host.send(target, { t: 'party', op: 'expired', id: this.transientId(from), party: p.id });
        }
      }
    }
    for (const p of this.parties.values()) this.sendPartyState(p);
  }

  // ---------------------------------------------------------------- friends

  onFriend(c: Client, m: Record<string, unknown>): void {
    const op = m.op;
    if (op !== 'add' && op !== 'accept' && op !== 'remove') return;
    if (!Number.isInteger(m.id) || (m.id as number) <= 0) return;
    const target = this.host.clients.get(m.id as number);
    if (op === 'accept') {
      // Accept is addressed by the requester's id; they need not still be online for the
      // friendship itself, but we resolve them through the pending request instead.
      this.acceptFriend(c, m.id as number, target);
      return;
    }
    if (!target || target === c) return;
    if (op === 'add') this.addFriend(c, target);
    else this.removeFriend(c, target);
  }

  private addFriend(from: Client, target: Client): void {
    const fk = this.keyFor(from);
    const tk = this.keyFor(target);
    if (this.friends.get(fk)?.has(tk)) { this.sys(from, 'already friends'); return; }
    if (from.safety.isBlocked(target.id) || target.safety.isBlocked(from.id)) return; // blocked: silent, both ways
    const reqs = this.pending.get(tk) ?? new Map<string, FriendRequest>();
    if (reqs.has(fk)) return; // duplicate request: the target already has one
    if (reqs.size >= SOCIAL.MAX_PENDING) { this.sys(from, 'their request list is full'); return; }
    reqs.set(fk, { fromKey: fk, fromDbId: from.dbId, fromName: from.name, at: Date.now() });
    this.pending.set(tk, reqs);
    this.host.send(target, { t: 'friend', op: 'request', id: from.id, dbId: from.dbId, name: from.name });
  }

  private acceptFriend(c: Client, requesterId: number, requester: Client | undefined): void {
    const tk = this.keyFor(c);
    const reqs = this.pending.get(tk);
    if (!reqs || reqs.size === 0) { this.sys(c, 'no friend request waiting'); return; }
    // Prefer the online requester addressed by id; otherwise take the only pending request
    // from a requester whose dbId matches a known request (offline accept is handled by
    // matching the requester's transient id while they are still in the room).
    let req: FriendRequest | undefined;
    if (requester) {
      req = reqs.get(this.keyFor(requester));
    } else if (reqs.size === 1) {
      req = [...reqs.values()][0]; // requester offline: a lone pending request is unambiguous
    }
    if (!req) { this.sys(c, 'no friend request from that player'); return; }
    reqs.delete(req.fromKey);
    if (reqs.size === 0) this.pending.delete(tk);
    this.makeFriends(req.fromKey, tk);
    const other = this.onlineByKey(req.fromKey);
    this.host.send(c, { t: 'friend', op: 'accepted', id: requester?.id ?? requesterId, dbId: req.fromDbId, name: req.fromName });
    if (other) this.host.send(other, { t: 'friend', op: 'accepted', id: c.id, dbId: c.dbId, name: c.name });
  }

  private makeFriends(a: string, b: string): void {
    if (!this.friends.get(a)?.has(b) && (this.friends.get(a)?.size ?? 0) >= SOCIAL.MAX_FRIENDS) return;
    if (!this.friends.get(b)?.has(a) && (this.friends.get(b)?.size ?? 0) >= SOCIAL.MAX_FRIENDS) return;
    for (const [x, y] of [[a, b], [b, a]] as const) {
      let set = this.friends.get(x);
      if (!set) { set = new Set(); this.friends.set(x, set); }
      set.add(y);
    }
    const ca = this.onlineByKey(a);
    const cb = this.onlineByKey(b);
    if (ca) this.persistFriends(ca);
    if (cb) this.persistFriends(cb);
  }

  private removeFriend(c: Client, target: Client): void {
    const fk = this.keyFor(c);
    const tk = this.keyFor(target);
    const had = this.friends.get(fk)?.delete(tk) ?? false;
    const hadBack = this.friends.get(tk)?.delete(fk) ?? false;
    if (!had && !hadBack) { this.sys(c, 'not friends'); return; }
    this.persistFriends(c);
    this.persistFriends(target);
    this.host.send(c, { t: 'friend', op: 'removed', id: target.id, dbId: target.dbId, name: target.name });
    this.host.send(target, { t: 'friend', op: 'removed', id: c.id, dbId: c.dbId, name: c.name });
  }

  private persistFriends(c: Client): void {
    if (c.dbId <= 0) return;
    const ids: number[] = [];
    for (const fk of this.friends.get(this.keyFor(c)) ?? []) {
      const id = dbIdOfKey(fk);
      if (id > 0) ids.push(id);
    }
    ids.sort((x, y) => x - y);
    this.host.persist(c.dbId, { friends: ids });
  }

  private sendFriendList(c: Client): void {
    const friends: Record<string, unknown>[] = [];
    for (const fk of this.friends.get(this.keyFor(c)) ?? []) {
      const o = this.onlineByKey(fk);
      friends.push({ id: o ? o.id : 0, dbId: dbIdOfKey(fk), name: o ? o.name : '', online: o !== undefined, shard: o ? this.host.shard : '' });
    }
    const requests: Record<string, unknown>[] = [];
    for (const r of this.pending.get(this.keyFor(c))?.values() ?? []) {
      requests.push({ id: this.transientId(r.fromKey), dbId: r.fromDbId, name: r.fromName });
    }
    this.host.send(c, { t: 'friendList', friends, requests });
  }

  // ---------------------------------------------------------------- parties

  onParty(c: Client, m: Record<string, unknown>): void {
    const op = m.op;
    if (op === 'invite') {
      if (!Number.isInteger(m.id) || (m.id as number) <= 0) return;
      const target = this.host.clients.get(m.id as number);
      if (!target || target === c) return;
      this.inviteParty(c, target);
      return;
    }
    if (op === 'accept') {
      if (!Number.isInteger(m.id) || (m.id as number) <= 0) return;
      this.acceptInvite(c, m.id as number);
      return;
    }
    if (op === 'leave') { this.leaveParty(c); return; }
    if (op === 'kick') {
      if (!Number.isInteger(m.id) || (m.id as number) <= 0) return;
      const target = this.host.clients.get(m.id as number);
      if (target) this.kick(c, target);
    }
  }

  private inviteParty(from: Client, target: Client): void {
    if (from.safety.isBlocked(target.id) || target.safety.isBlocked(from.id)) return;
    if (this.partyOf(this.keyFor(target))) { this.sys(from, 'they are already in a party'); return; }
    let party = this.partyOf(this.keyFor(from));
    if (!party) {
      party = { id: this.nextPartyId++, leader: this.keyFor(from), members: [this.keyFor(from)], invites: new Map() };
      this.parties.set(party.id, party);
    }
    if (party.members.length >= SOCIAL.PARTY_MAX) { this.sys(from, 'party is full'); return; }
    const tk = this.keyFor(target);
    if (party.invites.has(tk)) return; // already invited
    party.invites.set(tk, {from:this.keyFor(from), expiresAt:Date.now() + SOCIAL.INVITE_MS});
    this.host.send(target, { t: 'party', op: 'invite', id: from.id, dbId: from.dbId, name: from.name, party: party.id });
  }

  private acceptInvite(c: Client, inviterId: number): void {
    const tk = this.keyFor(c);
    for (const p of this.parties.values()) {
      const invite = p.invites.get(tk);
      if (!invite) continue;
      const inviter = this.onlineByKey(invite.from);
      if (!inviter || inviter.id !== inviterId || !p.members.includes(invite.from)) continue;
      if (!pairAllowed(c.safety,c.id,inviter.safety,inviter.id)) continue;
      if (invite.expiresAt <= Date.now()) {
        p.invites.delete(tk);
        this.sys(c, 'that invite expired');
        return;
      }
      if (this.partyOf(tk)) { this.sys(c, 'you are already in a party'); return; }
      if (p.members.length >= SOCIAL.PARTY_MAX) {
        p.invites.delete(tk);
        this.sys(c, 'party is full');
        return;
      }
      p.invites.delete(tk);
      p.members.push(tk);
      this.notifyParty(p, { t: 'party', op: 'joined', id: c.id });
      this.sendPartyState(p);
      return;
    }
    this.sys(c, 'no party invite waiting');
  }

  private leaveParty(c: Client): void {
    const party = this.partyOf(this.keyFor(c));
    if (!party) { this.sys(c, 'you are not in a party'); return; }
    party.members = party.members.filter((m) => m !== this.keyFor(c));
    if (party.leader === this.keyFor(c) && party.members.length > 0) party.leader = party.members[0];
    if (party.members.length === 0) this.parties.delete(party.id);
    else {
      this.notifyParty(party, { t: 'party', op: 'left', id: c.id });
      this.sendPartyState(party);
    }
  }

  private kick(c: Client, target: Client): void {
    const party = this.partyOf(this.keyFor(c));
    if (!party || party.leader !== this.keyFor(c)) { this.sys(c, 'only the party leader can kick'); return; }
    if (target === c || !party.members.includes(this.keyFor(target))) { this.sys(c, 'not in your party'); return; }
    party.members = party.members.filter((m) => m !== this.keyFor(target));
    this.host.send(target, { t: 'party', op: 'kicked', id: target.id });
    this.notifyParty(party, { t: 'party', op: 'kicked', id: target.id });
    this.sendPartyState(party);
  }

  /** Party chat: only members hear it, and only if neither side has blocked the other. */
  routeParty(from: Client, obj: Record<string, unknown>): void {
    const party = this.partyOf(this.keyFor(from));
    if (!party) { this.sys(from, 'join a party first'); return; }
    for (const mk of party.members) {
      const o = this.onlineByKey(mk);
      if (o && pairAllowed(from.safety, from.id, o.safety, o.id)) this.host.send(o, obj);
    }
  }

  private notifyParty(party: Party, obj: Record<string, unknown>): void {
    for (const mk of party.members) {
      const o = this.onlineByKey(mk);
      if (o) this.host.send(o, obj);
    }
  }

  private sendPartyState(party: Party): void {
    const members: Record<string, unknown>[] = [];
    for (const mk of party.members) {
      const o = this.onlineByKey(mk);
      if (!o) continue;
      members.push({ id: o.id, dbId: o.dbId, name: o.name, x: o.has ? Math.round(o.state.x) : 0, z: o.has ? Math.round(o.state.z) : 0 });
    }
    const leader = this.onlineByKey(party.leader);
    const msg: Record<string, unknown> = { t: 'partyState', party: party.id, leader: leader ? leader.id : 0, members };
    for (const mk of party.members) {
      const o = this.onlineByKey(mk);
      if (!o) continue;
      const visible = members.filter(member => {
        const peer = this.host.clients.get(Number(member.id));
        return peer && pairAllowed(o.safety,o.id,peer.safety,peer.id);
      });
      this.host.send(o, visible.length === members.length ? msg : { ...msg, members:visible });
    }
  }

  private transientId(key: string): number {
    const c = this.onlineByKey(key);
    return c ? c.id : 0;
  }

  private sys(c: Client, text: string): void {
    this.host.send(c, { t: 'sys', text, level: 1 });
  }
}
