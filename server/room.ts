// HAVOC BAY ONLINE — one shard: identity, STATE store, SNAPSHOT/BLIPS tick, chat + emote/ev relay.
// docs/MULTIPLAYER.md §§3-4. Client-simulates/server-judges: the server stores the last valid STATE per player and
// relays; it never simulates physics. No per-tick allocation in the snapshot path: each client owns preallocated
// snapshot + blip buffers. Every inbound message is untrusted: malformed input is dropped, never thrown on.
// Time on the wire (welcome.serverMs, pong.s, SNAPSHOT serverMs) is ms since this Room started, so it fits the u32
// in the SNAPSHOT header (Date.now() does not) and the client's clock estimate matches its snapshot times.
import type { WebSocket } from 'ws';
import {
  CHANNELS, LIMITS, MSG, NET_VERSION, REC_BYTES, SNAP_HEADER, STATE_BYTES, WALLET, newState, readState, writeBlips, writeRecord,
  writeSnapshotHeader,
} from '../src/net/protocol.ts';
import type { BlipRecord, Channel, LookData, NetState } from '../src/net/protocol.ts';
import { HangoutRelay } from './hangouts.ts';
import { checkContent, fileReport, noteDelivery, rejectChat, restoreBlocks, setBlock, unsuitableName } from './moderation.ts';
import { ChatLog, ConnSafety, cleanName, filterText, pairAllowed, sanitizeChatText } from './safety.ts';
import { db, isValidToken } from './db.ts';
import type { PlayerProfile } from './db.ts';
import { BUILD } from './version.ts';
import { WorldClock } from './world.ts';
import { WorldEvents, announceText } from './events.ts';
import { CombatTracker, parseHitClaim } from './combat.ts';
import { SuspicionTracker } from './validate.ts';
import type { SuspicionAction } from './validate.ts';
import { SocialManager } from './social.ts';
import { DeltaCache, SnapshotBudget, isMidRing, isMidTurn, planKeep } from './bandwidth.ts';

const MAX_ID = 65000;
const MOVE_CORRECT = process.env.MOVE_CORRECT === '1';
const SUSPICION_KICK = process.env.SUSPICION_KICK === '1'; // enforces [S6] shadow-mute + kick; off = score and log only
// [S5] player-vs-player damage. Off (default): every hit claim is dropped, no player can hurt another. PVP=1: a hit lands
// only when NEITHER player carries the PASSIVE flag (clients start passive, so both have to opt in).
const PVP = process.env.PVP === '1';
// [N24] shared world events (meteor, blackout, hurricane...): heavy on phones, most targets are not even built there.
const WORLD_EVENTS = process.env.WORLD_EVENTS === '1';
const WALLET_CAPS = process.env.WALLET_CAPS !== '0';
const connected = new Map<string, { room: Room; client: Client }>();
// 18+ / Terms: the hello must carry `adult: true` (the join screen's tick). REQUIRE_TERMS=0 switches the check off.
const REQUIRE_TERMS = process.env.REQUIRE_TERMS !== '0';
/** Kick texts the client shows as-is (WsTransport). Human sentences, never a raw close. */
export const FULL_TEXT = 'The city is full right now - try again in a minute.';
const TERMS_TEXT = 'Please confirm you are 18+ and accept the Terms to play online.';
// Small rooms skip snapshot distance culling. Chat always respects its advertised radius.
const SMALL_ROOM = 8;
const HELLO_MS = 5000;
const SILENT_MS = 15000; // clients ping every 2 s; a phone that locks or backgrounds Safari goes silent: drop it fast (no ghosts)
const BOUNDS = 2400;
const LOOK_MAX = 1500; // bytes of JSON kept for a look
export interface Client {
  id: number; // 0 until hello, then the lowest free id in 1..65000
  ws: WebSocket;
  name: string;
  look: LookData;
  token: string;
  dbId: number; // persistent player row ([S3]); 0 when ephemeral (db off / no token)
  cookieToken: string; // verified or minted during the upgrade
  profile: PlayerProfile; // loaded profile (kept for later items; not sent on the wire yet)
  mutedUntil: number; // epoch ms; chat is refused while in the future
  state: NetState;
  has: boolean; // a valid STATE has been accepted
  last: number; // last inbound message, Date.now()
  helloed: boolean;
  gone: boolean; // replaced by a newer connection with the same device token
  helloTimer: ReturnType<typeof setTimeout> | null;
  safety: ConnSafety; // flood control, block set, per-connection rate windows
  cash: number; // server-authoritative wallet ([N14])
  bank: number;
  claims: { reason: string; amount: number; at: number }[]; // approved positive claims, newest last
  lastBigAt: number; // epoch ms of last approved mission:/heist: claim
  snap: Buffer;
  snapView: DataView;
  blipBuf: Buffer;
  blipView: DataView;
  blips: BlipRecord[];
  delta: DeltaCache;
  snapBudget: SnapshotBudget;
}

const isChannel = (v: unknown): v is Channel => typeof v === 'string' && (CHANNELS as readonly string[]).includes(v);

export class Room {
  readonly clients = new Map<number, Client>();
  readonly maxPlayers: number;
  readonly shardId: string; // lobby shard this Room serves ([S8]); 'main' for the first public shard
  /** Inbound messages / outbound bytes since Room start (lobby metrics, [S8]). */
  msgsIn = 0;
  bytesOut = 0;
  snapBytesOut = 0;
  deltaSkipped = 0;
  /** Global-channel slow mode in seconds (S448). 0 disables the extra gate. */
  globalSlowSec = 10;
  private readonly chatLog = new ChatLog();
  private readonly epoch = Date.now();
  private readonly pending = new Set<Client>();
  private readonly cap: number; // snapshot/blip record capacity
  private readonly scratch = newState();
  private readonly world = new WorldClock(Date.now());
  private readonly worldEvents = new WorldEvents(Date.now() - this.epoch); // [N24] wire clock: ms since this Room started
  private readonly combat = new CombatTracker(); // [S5] server-side PvP hit validation
  private readonly suspicion = new SuspicionTracker(); // [S6] movement / teleport / hit-rejection scoring
  private readonly social: SocialManager; // [S7] friends + parties
  private readonly hangouts = new HangoutRelay({
    clients: this.clients,
    send: (c, o) => this.sendJson(c, o),
    mayHear: (a, b) => this.clients.size <= SMALL_ROOM || this.social.close(a, b),
  });
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private tickNo = 0;
  private readonly candIds: Int32Array;
  private readonly candD2: Float32Array;
  private readonly candDup: Uint8Array;
  private readonly snapScratch = Buffer.alloc(REC_BYTES);

  constructor(maxPlayers = 48, shardId = 'main') {
    this.maxPlayers = Number.isFinite(maxPlayers) && maxPlayers > 0 ? Math.floor(maxPlayers) : 48;
    this.shardId = typeof shardId === 'string' && shardId.length > 0 ? shardId : 'main';
    this.cap = Math.min(255, Math.max(48, this.maxPlayers));
    this.candIds = new Int32Array(this.cap);
    this.candD2 = new Float32Array(this.cap);
    this.candDup = new Uint8Array(this.cap);
    this.social = new SocialManager({
      shard: this.shardId,
      clients: this.clients,
      send: (c, obj) => this.sendJson(c, obj),
      persist: (dbId, patch) => db.savePlayer(dbId, patch),
    });
  }

  /** Server clock on the wire: ms since the room started. */
  now(): number { return Date.now() - this.epoch; }

  start(): void {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => { try { this.tick(); } catch (e) { console.error('[room] tick failed', e); } }, 1000 / LIMITS.TICK_HZ);
  }

  stop(): void {
    if (this.tickTimer) { clearInterval(this.tickTimer); this.tickTimer = null; }
  }

  /** Graceful shutdown: every client gets a restart kick, then its socket closes (1001). */
  shutdown(): void {
    for (const c of [...this.clients.values(), ...this.pending]) {
      this.sendJson(c, { t: 'kick', reason: 'restart' });
      this.safeClose(c, 1001, 'restart');
    }
    this.clients.clear();
    this.pending.clear();
    this.stop();
  }

  /** Who is in town, for the join screen: names and 10 m positions only (never ids, tokens or IPs). */
  who(): { name: string; x: number; z: number }[] {
    const out: { name: string; x: number; z: number }[] = [];
    for (const c of this.clients.values()) {
      out.push({ name: c.name, x: c.has ? Math.round(c.state.x / 10) * 10 : 0, z: c.has ? Math.round(c.state.z / 10) * 10 : 0 });
    }
    return out;
  }

  add(ws: WebSocket, req?: { headers?: Record<string, string | string[] | undefined>; hbToken?: unknown }): void {
    if (this.clients.size >= this.maxPlayers) {
      this.sendWsJson(ws, { t: 'kick', reason: 'full', text: FULL_TEXT });
      try { ws.close(1001, 'full'); } catch { /* gone */ }
      console.log('[room] connect rejected: shard full');
      return;
    }
    const snap = Buffer.alloc(SNAP_HEADER + this.cap * REC_BYTES);
    const blipBuf = Buffer.alloc(2 + this.cap * 6);
    const cookieToken = isValidToken(req?.hbToken) ? req.hbToken : '';
    const c: Client = {
      id: 0, ws, name: '', look: {}, token: '', dbId: 0, cookieToken, profile: {}, mutedUntil: 0,
      state: newState(), has: false, last: Date.now(), helloed: false, gone: false,
      cash: WALLET.START_CASH, bank: 0, claims: [], lastBigAt: 0,
      helloTimer: null, safety: new ConnSafety(),
      snap, snapView: new DataView(snap.buffer, snap.byteOffset, snap.byteLength),
      blipBuf, blipView: new DataView(blipBuf.buffer, blipBuf.byteOffset, blipBuf.byteLength),
      blips: [], delta: new DeltaCache(), snapBudget: new SnapshotBudget(),
    };
    this.pending.add(c);
    c.helloTimer = setTimeout(() => {
      if (!c.helloed) { console.log('[room] hello timeout, closing'); this.safeClose(c, 4000, 'hello timeout'); }
    }, HELLO_MS);
    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      try { this.onMessage(c, data, isBinary); } catch (e) { console.error(`[room] bad message from id=${c.id}`, e); }
    });
    ws.on('close', () => { try { this.onClose(c); } catch (e) { console.error('[room] close handler failed', e); } });
    ws.on('error', () => { /* close event follows */ });
  }

  private onClose(c: Client): void {
    if (c.helloTimer) { clearTimeout(c.helloTimer); c.helloTimer = null; }
    this.pending.delete(c);
    if (!c.helloed || c.gone) return;
    this.drop(c, 'disconnect');
  }

  /** Removes a joined client from the room and tells everyone. */
  private drop(c: Client, why: string): void {
    if (this.clients.get(c.id) !== c) return;
    if (connected.get(c.token)?.client === c) connected.delete(c.token);
    this.combat.removePlayer(c.id);
    this.suspicion.removePlayer(c.id); // [S6]
    this.hangouts.onLeave(c); // before social: it asks who the friends are
    this.social.onLeave(c); // [S7] friends see the disconnect, parties lose a member
    if (c.dbId > 0) { db.markSeen(c.dbId); db.flushPlayer(c.dbId); } // debounced profile write lands on disconnect
    this.clients.delete(c.id);
    for (const other of this.clients.values()) { other.delta.forget(c.id); other.safety.setBlock(c.id, false); }
    console.log(`[room] ${why} id=${c.id} name=${c.name} (${this.clients.size}/${this.maxPlayers})`);
    for (const other of this.clients.values()) this.sendJson(other, { t: 'leave', id: c.id });
  }

  private onMessage(c: Client, data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean): void {
    this.msgsIn++;
    if (c.gone) return;
    const buf = Array.isArray(data) ? Buffer.concat(data) : data instanceof Buffer ? data : Buffer.from(data as ArrayBuffer);
    if (!isBinary) { this.onText(c, buf.toString('utf8')); return; }
    if (!c.safety.allowState()) return; // STATE flood: extras ignored, never fatal
    this.onBinary(c, buf);
  }

  private onText(c: Client, text: string): void {
    // JSON flood: extras are dropped silently. (It used to close with 4008: a phone holding FIRE while wanted got
    // disconnected and reconnected in a loop.) The 4 KB maxPayload and the per-kind buckets still bound the cost.
    if (!c.safety.allowJson()) return;
    let msg: unknown;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    const m = msg as Record<string, unknown>;
    if (typeof m.t !== 'string') return;
    if (!c.helloed) {
      if (m.t !== 'hello') { this.safeClose(c, 4000, 'hello first'); return; }
      this.onHello(c, m);
      return;
    }
    c.last = Date.now();
    switch (m.t) {
      case 'checkpoint': {
        // The client checks the terrain. Only persist a point matching the latest accepted movement.
        const s = c.state;
        if (!c.has || !c.dbId || s.health <= 0 || (s.flags & 8) || s.y < -1 || s.y > 400) break;
        if (typeof m.x !== 'number' || typeof m.z !== 'number' || !Number.isFinite(m.x + m.z) ||
            Math.hypot(m.x - s.x, m.z - s.z) > 8) break;
        const inCar = !!(s.flags & 1);
        const camYaw = typeof m.camYaw === 'number' && Number.isFinite(m.camYaw) ? m.camYaw % (2 * Math.PI) : s.yaw;
        const outfit = m.outfit as Record<string, unknown> | null;
        const safeId = (v: unknown) => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,40}$/.test(v);
        if (outfit && safeId(outfit.outfit) && Array.isArray(outfit.owned) && outfit.owned.length <= 64 && outfit.owned.every(safeId)) {
          const outfits: Record<string, unknown> = { owned: outfit.owned, outfit: outfit.outfit };
          for (const slot of ['head','eyes','face']) if (safeId(outfit[slot])) outfits[slot] = outfit[slot];
          db.savePlayer(c.dbId,{outfits});
        }
        db.savePlayer(c.dbId, { lastPlace: { x: s.x, y: s.y, z: s.z, yaw: s.yaw, camYaw, at: Date.now(), inCar } });
        break;
      }
      case 'chat': this.onChat(c, m); break;
      case 'emote':
        if (typeof m.id !== 'number') break;
        if (!c.safety.allowEmote()) break; // silently: a 'slow down' chat line on every quick tap was spam
        this.relayNear(c, { t: 'emote', id: c.id, emote: m.id }, LIMITS.NEAR_M, false);
        break;
      case 'report':
      case 'block': {
        const target = typeof m.id === 'number' ? this.clients.get(m.id) : undefined;
        if (!target || target === c || (m.targetName !== undefined && m.targetName !== target.name)) {
          this.sendJson(c, { t: 'sys', text: 'That player left the city.' }); break;
        }
        if (m.t === 'report') {
          this.sendJson(c, { t: 'sys', text: fileReport(c, target, m.reason), notice: 'report' });
        } else if (typeof m.on === 'boolean' && setBlock(c, target, m.on)) {
          this.sendJson(c, { t: 'blocks', ids: [...c.safety.blocked] });
        } else this.sendJson(c, { t: 'sys', text: 'Could not save this block. Try again later.' });
        break;
      }
      case 'ev': {
        // Cosmetic events may appear in labels and toasts. Keep names server-owned.
        if (typeof m.kind !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(m.kind)) break;
        const { t: _t, id: _id, text: _text, name: _name, district: _district, ...rest } = m;
        if (m.kind === 'partyWaypoint') {
          if (typeof m.x === 'number' && typeof m.z === 'number' && Math.abs(m.x) <= BOUNDS && Math.abs(m.z) <= BOUNDS)
            this.social.routeParty(c, {t: 'ev', kind: m.kind, id: c.id, from: c.id, name: c.name, x: m.x, z: m.z});
          break;
        }
        if (m.kind.startsWith('hangout')) {
          if (c.mutedUntil > Date.now()) break;
          rest.from = c.id;
        }
        this.relayNear(c, { ...rest, t: 'ev', id: c.id, name:c.name }, LIMITS.NEAR_M, false);
        break;
      }
      case 'typing':
        if (c.mutedUntil <= Date.now() && c.safety.typing.take()) this.relayNear(c, { t: 'typing', id: c.id }, LIMITS.CHAT_NEAR_M, false);
        break;
      case 'ping':
        this.combat.notePing(c.id, typeof m.c === 'number' ? m.c : 0, Date.now());
        this.sendJson(c, { t: 'pong', c: typeof m.c === 'number' ? m.c : 0, s: this.now() });
        break;
      case 'hit': this.onHit(c, m); break;
      case 'tp':
        this.suspicion.noteTeleport(c.id, Date.now()); // [S6] the next far STATE is announced
        // [S5] only respawns judge anything: PvP health resets and spawn protection re-arms.
        if (m.reason === 'respawn') this.combat.respawn(c.id, Date.now());
        break;
      case 'cash': this.onCash(c, m); break;
      case 'bank': this.onBank(c, m); break;
      case 'friend': this.social.onFriend(c, m); break; // [S7]
      case 'party': this.social.onParty(c, m); break; // [S7]
      case 'hangout': {
        if (m.op === 'open' || m.op === 'props') {
          if (c.mutedUntil > Date.now()) break;
          const label = (v: unknown, max: number) => {
            if (typeof v !== 'string') return '';
            const literal = sanitizeChatText(v,max);
            return checkContent(literal) || filterText(literal) !== literal ? '' : literal;
          };
          m.district = label(m.district,40);
          if (Array.isArray(m.props)) m.props = m.props.slice(0,6).map(p=>label(p,12));
        }
        this.hangouts.onMessage(c, m);
        break;
      }
      default: break;
    }
  }

  private onBinary(c: Client, buf: Buffer): void {
    if (!c.helloed) { this.safeClose(c, 4000, 'hello first'); return; }
    if (buf.byteLength !== STATE_BYTES || buf[0] !== MSG.STATE) return;
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    c.last = Date.now();
    const s = readState(dv, 0, this.scratch);
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !Number.isFinite(s.z)) return;
    if (Math.abs(s.x) > BOUNDS || Math.abs(s.z) > BOUNDS || s.y < -30 || s.y > 900) return;
    // [S6] movement validation: too fast, the packet is ignored and the client is corrected to its last good spot.
    const verdict = this.suspicion.checkState(c.id, s, Date.now());
    // Corrections (rubber-banding) only with MOVE_CORRECT=1: the client has many legit fast moves (cars with nitro,
    // explosions, falls, respawns), and a wrong snap-back on a phone is worse than a fast cheater in a friends' city.
    if (!verdict.ok && verdict.correction && MOVE_CORRECT) {
      this.sendJson(c, { t: 'correct', x: verdict.correction.x, y: verdict.correction.y, z: verdict.correction.z });
      return;
    }
    // Accept: copy the scratch into the client's own state (the bad-packet path above never touches it).
    const d = c.state;
    d.flags = s.flags; d.seq = s.seq; d.x = s.x; d.y = s.y; d.z = s.z; d.yaw = s.yaw; d.pitch = s.pitch;
    d.vx = s.vx; d.vy = s.vy; d.vz = s.vz; d.anim = s.anim; d.health = s.health; d.vehKind = s.vehKind; d.seat = s.seat;
    d.qx = s.qx; d.qy = s.qy; d.qz = s.qz;
    c.has = true;
    this.combat.recordState(c, Date.now()); // [S5] hit-validation history
  }

  static disconnectPlayer(playerId: number): void {
    for (const { room, client } of connected.values()) {
      if (client.dbId !== playerId) continue;
      client.gone = true;
      room.drop(client, 'replaced');
      room.sendJson(client, { t: 'kick', reason: 'replaced', text: 'Your account session changed. Sign in again to play here.' });
      room.safeClose(client, 4001, 'replaced');
    }
  }

  private onHello(c: Client, m: Record<string, unknown>): void {
    if (REQUIRE_TERMS && m.adult !== true) { // checked before the token can replace anyone's live connection
      this.sendJson(c, { t: 'kick', reason: 'terms', text: TERMS_TEXT });
      this.safeClose(c, 4003, 'terms');
      return;
    }
    const token = c.cookieToken;
    const previous = connected.get(token);
    if (previous && previous.client !== c) {
      const { room, client } = previous;
      client.gone = true;
      room.drop(client, 'replaced');
      room.sendJson(client, { t: 'kick', reason: 'replaced' });
      room.safeClose(client, 4001, 'replaced');
    }
    if (this.clients.size >= this.maxPlayers) {
      this.sendJson(c, { t: 'kick', reason: 'full', text: FULL_TEXT });
      this.safeClose(c, 1001, 'full');
      return;
    }
    c.id = this.allocId();
    if (c.id === 0) { this.sendJson(c, { t: 'kick', reason: 'full', text: FULL_TEXT }); this.safeClose(c, 1001, 'full'); return; }
    if (c.helloTimer) { clearTimeout(c.helloTimer); c.helloTimer = null; }
    c.token = token;
    const rawName = typeof m.name === 'string' ? m.name : '';
    const row = token ? db.loadPlayer(token) : null;
    if (row && row.banUntil > Date.now()) {
      this.sendJson(c, { t: 'kick', reason: 'banned' });
      this.safeClose(c, 1001, 'banned');
      return;
    }
    if (row) {
      c.dbId = row.id;
      c.profile = row.profile;
      c.mutedUntil = row.muteUntil > Date.now() ? row.muteUntil : 0;
      db.markSeen(row.id);
      // A different, valid display name wins and is stored; otherwise the stored name is reused.
      const wanted = cleanName(rawName);
      if (wanted.length >= LIMITS.NAME_MIN && wanted !== row.name) {
        c.name = this.sanitizeName(wanted, c.id);
        if (c.name !== row.name) db.setPlayerName(row.id, c.name);
      } else {
        c.name = this.nameTaken(row.name, c.id) ? this.sanitizeName(row.name, c.id) : row.name;
      }
    } else if (token) {
      const created = db.createPlayer(token, this.sanitizeName(rawName, c.id));
      if (created) {
        c.dbId = created.id;
        c.profile = created.profile;
        c.name = created.name;
      } else {
        this.safeClose(c, 1011, 'save unavailable');
        return;
      }
    } else {
      c.name = this.sanitizeName(rawName, c.id);
    }
    if (unsuitableName(c.name)) {
      c.name = this.sanitizeName('', c.id);
      if (c.dbId) db.setPlayerName(c.dbId, c.name);
    }
    restoreBlocks(c, this.clients.values());
    c.look = this.sanitizeLook(m.look ?? c.profile.look);
    if (c.dbId) db.savePlayer(c.dbId, { look: c.look });
    if (token) connected.set(token, { room: this, client: c });
    // [N14] wallet: stored profile values win, fresh guests start with START_CASH.
    c.cash = Number.isFinite(c.profile.cash) && Number(c.profile.cash) >= 0 ? Math.floor(Number(c.profile.cash)) : WALLET.START_CASH;
    c.bank = Number.isFinite(c.profile.bank) && Number(c.profile.bank) >= 0 ? Math.floor(Number(c.profile.bank)) : 0;
    c.claims = []; c.lastBigAt = 0;
    c.helloed = true;
    c.last = Date.now();
    this.pending.delete(c);
    this.clients.set(c.id, c);
    this.combat.addPlayer(c.id, Date.now()); // [S5] PvP health + spawn protection start here
    this.suspicion.addPlayer(c.id, Date.now()); // [S6] suspicion score starts at 0
    this.social.onJoin(c); // [S7] friend list, pending requests, online notifications
    console.log(`[room] join id=${c.id} name=${c.name} db=${c.dbId || '-'} v=${String(m.v)} (${this.clients.size}/${this.maxPlayers})`);
    const players: { id: number; name: string; look: LookData }[] = [];
    for (const o of this.clients.values()) if (o.id !== c.id) players.push({ id: o.id, name: o.name, look: o.look });
    // Only this player's connection receives the checkpoint. Never expose the cookie to script.
    const w = this.world.snapshot();
    const welcome: Record<string, unknown> = { t: 'welcome', id: c.id, name: c.name, shard: this.shardId, serverMs: this.now(), clock: w.clock, rate: w.rate, weather: w.weather, players, v: NET_VERSION, build: BUILD.id };
    welcome.returning = !!row;
    if (row?.profile.lastPlace) welcome.lastPlace = row.profile.lastPlace;
    this.sendJson(c, welcome);
    this.sendJson(c, { t: 'blocks', ids: [...c.safety.blocked] });
    for (const o of this.clients.values()) if (o !== c && o.safety.isBlocked(c.id)) this.sendJson(o, { t: 'blocks', ids: [...o.safety.blocked] });
    this.sendWallet(c); // authoritative cash/bank right away, before any claim
    for (const other of this.clients.values()) if (other.id !== c.id) this.sendJson(other, { t: 'join', id: c.id, name: c.name, look: c.look });
    this.hangouts.onJoin(c);
  }

  private onChat(c: Client, m: Record<string, unknown>): void {
    if (typeof m.text !== 'string') return;
    if (SUSPICION_KICK && this.suspicion.isShadowMuted(c.id)) return; // [S6] shadow-mute (only with SUSPICION_KICK=1): dropped silently
    if (c.mutedUntil > Date.now()) {
      this.sendJson(c, { t: 'sys', text: 'Chat paused. Try again in ' + Math.ceil((c.mutedUntil - Date.now()) / 60000) + ' min.', level: 1 });
      return;
    }
    const raw = sanitizeChatText(m.text);
    if (!raw) return;
    if (!isChannel(m.ch)) { this.sendJson(c, { t: 'sys', text: 'Unknown audience. Choose a channel.' }); return; }
    const ch = m.ch;
    // Apply flood control before the matcher, including for rejected messages.
    const verdict = c.safety.checkChat(ch, raw, this.clients.size > 8 ? this.globalSlowSec : 0);
    if (verdict !== 'ok') {
      this.sendJson(c, { t: 'sys', text: verdict === 'dup' ? 'you just said that' : verdict === 'global' ? `global chat: one line every ${this.globalSlowSec} s` : 'slow down a little', level: 1 });
      return;
    }
    const why = checkContent(raw);
    if (why) { this.sendJson(c, { t: 'sys', text: rejectChat(c, why), level: 1 }); return; }
    const text = filterText(raw);
    if (!text) { this.sendJson(c, { t: 'sys', text: 'Chat screening unavailable. Try again later.' }); return; }
    if (text !== raw) this.enforceSuspicion(c, this.suspicion.noteChatHit(c.id));
    const out = { t: 'chat', id: c.id, name: c.name, ch, text, ts: this.now() };
    this.chatLog.log({ ts: Date.now(), id: c.id, name: c.name, ch, text });
    if (ch === 'dm') {
      const target = typeof m.to === 'number' ? this.clients.get(m.to) : undefined;
      if (!target || target.id === c.id || (m.targetName !== undefined && target.name !== m.targetName)
        || !pairAllowed(c.safety, c.id, target.safety, target.id)) {
        this.sendJson(c, { t: 'sys', text: 'Direct message unavailable.' }); return;
      }
      this.sendJson(c, { ...out, to: target.id, toName: target.name });
      this.sendJson(target, out);
      return;
    }
    if (ch === 'party') { this.social.routeParty(c, out); return; } // [S7] members only
    if (ch === 'global') {
      for (const o of this.clients.values()) if (pairAllowed(c.safety, c.id, o.safety, o.id)) this.sendJson(o, out);
      return;
    }
    const r = ch === 'zone' ? LIMITS.ZONE_M : LIMITS.CHAT_NEAR_M;
    this.relayNear(c, out, r, true); // near and venue (no server-side venue membership yet)
  }

  private sendWallet(c: Client, denied?: number, deniedReason?: string): void {
    const msg: Record<string, unknown> = { t: 'wallet', cash: c.cash, bank: c.bank };
    if (denied !== undefined && denied > 0) { msg.denied = denied; if (deniedReason) msg.deniedReason = deniedReason; }
    this.sendJson(c, msg);
  }

  private saveWallet(c: Client): void {
    if (c.dbId > 0) db.savePlayer(c.dbId, { cash: c.cash, bank: c.bank });
  }

  /** [N14] Positive claims are capped; purchases always apply but never below 0. */
  private onCash(c: Client, m: Record<string, unknown>): void {
    const raw = m.amount;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw === 0) return;
    const amount = Math.trunc(raw);
    if (amount === 0 || amount > 1000000 || amount < -1000000) return; // purchases always apply, clamped at 0 below
    const reason = typeof m.reason === 'string' && m.reason.length > 0 ? m.reason.slice(0, 60) : 'unknown';
    if (reason === 'atm deposit' || reason === 'atm withdraw') return; // bank ops go through onBank
    if (amount < 0) {
      const applied = Math.max(amount, -c.cash);
      c.cash += applied;
      this.saveWallet(c);
      if (applied > amount) this.sendWallet(c, -(amount - applied), reason);
      else this.sendWallet(c);
      return;
    }
    const now = Date.now();
    const big = reason.startsWith('mission:') || reason.startsWith('heist:');
    const deny = (why: string) => this.sendWallet(c, amount, why);
    if (!WALLET_CAPS) { c.cash += amount; this.saveWallet(c); this.sendWallet(c); return; } // caps off by default: no DENIED toasts
    if (amount > (big ? WALLET.MAX_BIG : WALLET.MAX_SINGLE)) { deny('over the single-claim cap'); return; }
    if (big && now - c.lastBigAt < WALLET.BIG_MIN_GAP_MS) { deny('big claims land once every 5 minutes'); return; }
    while (c.claims.length && now - c.claims[0].at >= 3600000) c.claims.shift();
    let reasonTotal = 0; let total = 0;
    for (const cl of c.claims) {
      total += cl.amount;
      if (now - cl.at < 600000 && cl.reason === reason) reasonTotal += cl.amount;
    }
    if (reasonTotal + amount > WALLET.MAX_PER_REASON_10MIN) { deny('reason cap reached'); return; }
    if (total + amount > WALLET.MAX_TOTAL_1HOUR) { deny('hourly cap reached'); return; }
    c.claims.push({ reason, amount, at: now });
    if (big) c.lastBigAt = now;
    c.cash += amount;
    this.saveWallet(c);
    this.sendWallet(c);
  }

  /** [N14] Deposit / withdraw are server-judged moves between cash and bank. */
  private onBank(c: Client, m: Record<string, unknown>): void {
    const op = m.op; const raw = m.amount;
    if ((op !== 'deposit' && op !== 'withdraw') || typeof raw !== 'number' || !Number.isFinite(raw)) return;
    const amount = Math.trunc(raw);
    if (amount <= 0 || amount > 100000) return;
    if (op === 'deposit') {
      if (amount > c.cash) { this.sendWallet(c, amount, 'not enough cash'); return; }
      c.cash -= amount; c.bank += amount;
    } else {
      if (amount > c.bank) { this.sendWallet(c, amount, 'not enough in bank'); return; }
      c.bank -= amount; c.cash += amount;
    }
    this.saveWallet(c);
    this.sendWallet(c);
  }

  /** [S5] Judge one hit claim; only accepted hits touch the wire. */
  private onHit(c: Client, m: Record<string, unknown>): void {
    if (!PVP) return; // PvP off by default: a claim is not even judged (and never counts toward [S6] suspicion)
    const claim = parseHitClaim(m);
    if (!claim) return;
    const target = this.clients.get(claim.target);
    if (!target || target === c) return;
    // [S6] a shot through a building box is rejected before Combat judges it.
    if (this.suspicion.segmentBlocked(claim.from, claim.to)) {
      this.enforceSuspicion(c, this.suspicion.noteHitRejection(c.id, Date.now()));
      return;
    }
    const out = this.combat.handleHit(c, target, claim, Date.now());
    if (!out.accepted) {
      this.enforceSuspicion(c, this.suspicion.noteHitRejection(c.id, Date.now()));
      return;
    }
    this.sendJson(target, { t: 'dmg', from: c.id, amount: out.amount, weapon: out.weapon, health: out.health });
    this.sendJson(c, { t: 'hitOk', seq: out.seq, target: out.target, weapon: out.weapon, amount: out.amount });
    if (out.died) {
      const ev = { t: 'ev', kind: 'kill', killer: c.id, victim: target.id, weapon: out.weapon };
      for (const o of this.clients.values()) this.sendJson(o, ev);
    }
  }

  /** [S6] shadow-mute is silent (already enforced in onChat); a kick ends the connection, no auto-ban. */
  private enforceSuspicion(c: Client, action: SuspicionAction): void {
    if (action !== 'none') console.log(`[room] suspicion ${action} id=${c.id} name=${c.name}${SUSPICION_KICK ? '' : ' (kick disabled)'}`);
    if (action === 'kick' && SUSPICION_KICK) { // automatic kicks only with SUSPICION_KICK=1 (logged either way)
      this.sendJson(c, { t: 'kick', reason: 'suspicion' });
      this.safeClose(c, 4008, 'suspicion');
    }
  }

  private relayNear(from: Client, obj: Record<string, unknown>, radius: number, includeSelf: boolean): void {
    const r2 = radius * radius;
    for (const o of this.clients.values()) {
      if (o.id === from.id) { if (includeSelf) this.sendJson(o, obj); continue; }
      if (!pairAllowed(from.safety, from.id, o.safety, o.id)) continue; // block suppresses both ways
      if (!from.has || !o.has) continue;
      const dx = o.state.x - from.state.x;
      const dz = o.state.z - from.state.z;
      if (dx * dx + dz * dz <= r2) this.sendJson(o, obj);
    }
  }

  private tick(): void {
    const wall = Date.now();
    this.suspicion.decayAll(wall); // [S6] scores decay 1 per minute
    for (const c of this.clients.values()) {
      if (wall - c.last > SILENT_MS) {
        console.log(`[room] silent timeout id=${c.id}`);
        this.drop(c, 'silent');
        c.gone = true;
        this.safeClose(c, 4000, 'silent');
        try { c.ws.terminate(); } catch { /* gone */ }
      }
    }
    this.tickNo++;
    const now = this.now();
    // [N10] World Sync: advance the shared clock/weather; broadcast on change
    // or every 10 s (200 ticks at 20 Hz). Clients ignore it unless online.
    // Tick even while empty: a welcome built from a clock frozen since the last player left handed the first joiner a
    // stale time of day (measured 1.3 h behind the second joiner) until the next broadcast jumped it.
    const weatherChanged = this.world.tick(wall);
    if (this.clients.size > 0 && (weatherChanged || this.tickNo % 200 === 0)) {
      const w = this.world.snapshot();
      const msg: Record<string, unknown> = { t: 'world', clock: w.clock, rate: w.rate, weather: w.weather, serverMs: now };
      for (const c of this.clients.values()) this.sendJson(c, msg);
    }
    // [N24] Shared world events: announce 15 s ahead, then fire for everyone
    // in the shard at the same wire time. Only while someone is connected.
    if (WORLD_EVENTS && this.clients.size > 0) {
      const action = this.worldEvents.tick(now);
      if (action === 'announce') {
        const pend = this.worldEvents.pending();
        const text = `Something is happening over the bay… ${pend ? announceText(pend.id) : ''}`.trim();
        for (const c of this.clients.values()) this.sendJson(c, { t: 'sys', text, level: 1 });
      } else if (action === 'fire') {
        const fired = this.worldEvents.lastFiredEvent();
        if (fired) {
          const msg: Record<string, unknown> = { t: 'event', id: fired.id, seed: fired.seed, at: fired.at };
          for (const c of this.clients.values()) this.sendJson(c, msg);
        }
      }
    }
    const wantBlips = this.tickNo % 10 === 0;
    if (this.tickNo % 20 === 0 && this.clients.size > 0) this.social.tick(); // [S7] partyState at 1 Hz
    const walletTick = this.tickNo % 100 === 0; // [N14] authoritative wallet every 5 s at 20 Hz
    for (const c of this.clients.values()) {
      this.sendSnapshot(c, now);
      if (wantBlips) this.sendBlips(c);
      if (walletTick) this.sendWallet(c);
    }
  }

  private sendSnapshot(c: Client, now: number): void {
    if (!c.has) return;
    // Small room: everyone gets everyone's records whatever the distance (only BLIPS went past 300 m, the client does not
    // read BLIPS, so a friend who drove away froze in place). 8 players at 20 Hz is ~4 KB/s per client.
    const r2 = this.clients.size <= SMALL_ROOM ? Infinity : LIMITS.NEAR_M * LIMITS.NEAR_M;
    const midTurn = isMidTurn(this.tickNo, c.id);
    let count = 0;
    for (const o of this.clients.values()) {
      if (o.id === c.id || !o.has || count >= this.cap) continue;
      const dx = o.state.x - c.state.x;
      const dz = o.state.z - c.state.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > r2) continue;
      if (isMidRing(d2) && !midTurn) { this.deltaSkipped++; continue; }
      writeRecord(c.snapView, SNAP_HEADER + count * REC_BYTES, o.id, o.state);
      this.candIds[count] = o.id;
      this.candD2[count] = d2;
      count++;
    }
    if (count === 0) return;
    let dupCount = 0;
    for (let i = 0; i < count; i++) {
      const off = SNAP_HEADER + i * REC_BYTES;
      const dup = c.delta.isDuplicate(this.candIds[i], c.snap.subarray(off, off + REC_BYTES), now);
      this.candDup[i] = dup ? 1 : 0;
      if (dup) dupCount++;
    }
    if (dupCount > 0) this.deltaSkipped += dupCount;
    const { dropped, kept } = planKeep(this.candD2, count, c.snapBudget.headroom(now), this.candDup);
    if (kept === 0) return;
    if (kept < count - dupCount) this.deltaSkipped += count - dupCount - kept;
    let anyDropped = false;
    for (let i = 0; i < count; i++) if (dropped[i]) { anyDropped = true; break; }
    if (anyDropped) {
      let writeIdx = 0;
      for (let i = 0; i < count; i++) {
        if (dropped[i]) continue;
        if (i !== writeIdx) {
          const oldOff = SNAP_HEADER + i * REC_BYTES;
          this.snapScratch.set(c.snap.subarray(oldOff, oldOff + REC_BYTES));
          c.snap.set(this.snapScratch, SNAP_HEADER + writeIdx * REC_BYTES);
        }
        writeIdx++;
      }
    }
    if (c.ws.readyState !== 1 || c.ws.bufferedAmount > 256 * 1024) return;
    writeSnapshotHeader(c.snapView, 0, kept, now);
    const len = SNAP_HEADER + kept * REC_BYTES;
    this.send(c, c.snap.subarray(0, len));
    let k = 0;
    for (let i = 0; i < count; i++) {
      if (dropped[i]) continue;
      const off = SNAP_HEADER + k * REC_BYTES;
      c.delta.remember(this.candIds[i], c.snap.subarray(off, off + REC_BYTES), now);
      k++;
    }
    c.snapBudget.charge(len, now);
    this.snapBytesOut += len;
  }

  private sendBlips(c: Client): void {
    if (!c.has) return;
    const near2 = LIMITS.NEAR_M * LIMITS.NEAR_M;
    const mid2 = LIMITS.MID_M * LIMITS.MID_M;
    let n = 0;
    for (const o of this.clients.values()) {
      if (o.id === c.id || !o.has || n >= this.cap) continue;
      const dx = o.state.x - c.state.x;
      const dz = o.state.z - c.state.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > near2 && d2 <= mid2) {
        if (!c.blips[n]) c.blips[n] = { id: 0, x: 0, z: 0 };
        c.blips[n].id = o.id; c.blips[n].x = o.state.x; c.blips[n].z = o.state.z;
        n++;
      }
    }
    if (n === 0) return;
    c.blips.length = n;
    const len = writeBlips(c.blipView, 0, c.blips);
    this.send(c, c.blipBuf.subarray(0, len));
  }

  private allocId(): number {
    for (let id = 1; id <= MAX_ID; id++) if (!this.clients.has(id)) return id;
    return 0;
  }

  private nameTaken(name: string, id: number): boolean {
    const low = name.toLowerCase();
    for (const o of this.clients.values()) if (o.id !== id && o.name.toLowerCase() === low) return true;
    return false;
  }

  /** cleanName (safety.ts) + 2..16 chars (else guest<id>) + unique case-insensitively in this room (Bob, bob2...). */
  private sanitizeName(raw: string, id: number): string {
    const clean = cleanName(raw).slice(0, LIMITS.NAME_MAX).trim();
    const base = clean.length >= LIMITS.NAME_MIN ? clean : `guest${id}`;
    if (!this.nameTaken(base, id)) return base;
    for (let n = 2; n < 1000; n++) {
      const suffix = String(n);
      const candidate = base.slice(0, LIMITS.NAME_MAX - suffix.length) + suffix;
      if (!this.nameTaken(candidate, id)) return candidate;
    }
    return `guest${id}`;
  }

  private sanitizeLook(raw: unknown): LookData {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    try { return JSON.stringify(raw).length <= LOOK_MAX ? raw as LookData : {}; } catch { return {}; }
  }

  private sendJson(c: Client, obj: Record<string, unknown>): void {
    if (obj.t === 'chat' && typeof obj.id === 'number') {
      const from = this.clients.get(obj.id);
      if (from) noteDelivery(c, from, obj);
    }
    this.sendWsJson(c.ws, obj);
  }

  private sendWsJson(ws: WebSocket, obj: Record<string, unknown>): void {
    if (ws.readyState !== 1) return;
    try { const s = JSON.stringify(obj); this.bytesOut += s.length; ws.send(s); } catch { /* socket dying; close handler cleans up */ }
  }

  private send(c: Client, data: Buffer): void {
    if (c.ws.readyState !== 1) return;
    // A phone on bad Wi-Fi can back up: skip state frames rather than queue them without bound.
    const queued = c.ws.bufferedAmount;
    if (queued > 256 * 1024) return;
    // ws keeps a reference to the buffer until the socket has written it; the per-client buffer is refilled next
    // tick, so copy it only when something is still queued (the common case sends without allocating).
    this.bytesOut += data.length;
    try { c.ws.send(queued > 0 ? Buffer.from(data) : data); } catch { /* socket dying; close handler cleans up */ }
  }

  private safeClose(c: Client, code: number, reason: string): void {
    try { c.ws.close(code, reason); } catch { /* already closed */ }
  }
}
