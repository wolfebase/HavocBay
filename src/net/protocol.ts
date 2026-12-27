/**
 * S412 [N1] — the shared wire language of HAVOC BAY ONLINE (docs/MULTIPLAYER.md §3).
 * ZERO imports: no three, no DOM, no game. The Node server imports this exact file,
 * so the codec must stay pure and allocation-light. All binary is little-endian.
 */

export const NET_VERSION = 1;

export const MSG = { STATE: 1, SNAPSHOT: 2, BLIPS: 3 } as const;

export const STATE_BYTES = 36;
export const REC_BYTES = 37;
export const SNAP_HEADER = 6;

export const FLAG = {
  VEH: 1, CROUCH: 2, AIM: 4, DEAD: 8, PASSENGER: 16, BOOST: 32, SIREN: 64, PASSIVE: 128,
} as const;

const YAW_SCALE = 10430.2; // 32767 / PI, ±PI in an i16
const Q_SCALE = 32767;

export interface NetState {
  flags: number;
  seq: number;
  x: number; y: number; z: number;
  yaw: number; pitch: number;
  vx: number; vy: number; vz: number;
  anim: number;
  health: number; // 0-100
  vehKind: number; // index into VEH_KINDS, 255 = none
  seat: number;
  qx: number; qy: number; qz: number; // qw recovered as sqrt(1 - x^2 - y^2 - z^2), qw >= 0
}

export function newState(): NetState {
  return { flags: 0, seq: 0, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, vx: 0, vy: 0, vz: 0, anim: 0, health: 100, vehKind: 255, seat: 0, qx: 0, qy: 0, qz: 0 };
}

const clampI16 = (v: number): number => (v < -32768 ? -32768 : v > 32767 ? 32767 : Math.round(v));

export function writeState(dv: DataView, off: number, s: NetState): void {
  dv.setUint8(off, MSG.STATE);
  dv.setUint8(off + 1, s.flags & 0xff);
  dv.setUint16(off + 2, s.seq & 0xffff, true);
  dv.setFloat32(off + 4, s.x, true);
  dv.setFloat32(off + 8, s.y, true);
  dv.setFloat32(off + 12, s.z, true);
  dv.setInt16(off + 16, clampI16(s.yaw * YAW_SCALE), true);
  dv.setInt16(off + 18, clampI16(s.pitch * YAW_SCALE), true);
  dv.setInt16(off + 20, clampI16(s.vx * 100), true);
  dv.setInt16(off + 22, clampI16(s.vy * 100), true);
  dv.setInt16(off + 24, clampI16(s.vz * 100), true);
  dv.setUint8(off + 26, s.anim & 0xff);
  dv.setUint8(off + 27, Math.max(0, Math.min(255, Math.round((s.health || 0) * 2.55))));
  dv.setUint8(off + 28, s.vehKind & 0xff);
  dv.setUint8(off + 29, s.seat & 0xff);
  dv.setInt16(off + 30, clampI16(s.qx * Q_SCALE), true);
  dv.setInt16(off + 32, clampI16(s.qy * Q_SCALE), true);
  dv.setInt16(off + 34, clampI16(s.qz * Q_SCALE), true);
}

export function readState(dv: DataView, off: number, out: NetState): NetState {
  out.flags = dv.getUint8(off + 1);
  out.seq = dv.getUint16(off + 2, true);
  out.x = dv.getFloat32(off + 4, true);
  out.y = dv.getFloat32(off + 8, true);
  out.z = dv.getFloat32(off + 12, true);
  out.yaw = dv.getInt16(off + 16, true) / YAW_SCALE;
  out.pitch = dv.getInt16(off + 18, true) / YAW_SCALE;
  out.vx = dv.getInt16(off + 20, true) / 100;
  out.vy = dv.getInt16(off + 22, true) / 100;
  out.vz = dv.getInt16(off + 24, true) / 100;
  out.anim = dv.getUint8(off + 26);
  out.health = dv.getUint8(off + 27) / 2.55;
  out.vehKind = dv.getUint8(off + 28);
  out.seat = dv.getUint8(off + 29);
  out.qx = dv.getInt16(off + 30, true) / Q_SCALE;
  out.qy = dv.getInt16(off + 32, true) / Q_SCALE;
  out.qz = dv.getInt16(off + 34, true) / Q_SCALE;
  return out;
}

/** SNAPSHOT header (type, count, serverMs) — helpers for the server/client framing. */
export function writeSnapshotHeader(dv: DataView, off: number, count: number, serverMs: number): void {
  dv.setUint8(off, MSG.SNAPSHOT);
  dv.setUint8(off + 1, count & 0xff);
  dv.setUint32(off + 2, serverMs >>> 0, true);
}

export function readSnapshotHeader(dv: DataView, off: number): { count: number; serverMs: number } {
  return { count: dv.getUint8(off + 1), serverMs: dv.getUint32(off + 2, true) };
}

const REC_SCRATCH_DV = new DataView(new ArrayBuffer(STATE_BYTES));
const REC_SCRATCH_U8 = new Uint8Array(REC_SCRATCH_DV.buffer);

/** One 37-byte SNAPSHOT record: u16 playerId + bytes 1..35 of a STATE. */
export function writeRecord(dv: DataView, off: number, id: number, s: NetState): void {
  dv.setUint16(off, id & 0xffff, true);
  // bytes 1..35 of STATE: write a full STATE into a module scratch, copy bytes 1..35 to off+2 (no allocation)
  writeState(REC_SCRATCH_DV, 0, s);
  for (let i = 1; i < STATE_BYTES; i++) dv.setUint8(off + 1 + i, REC_SCRATCH_U8[i]);
}

/** Reads a 37-byte record into `out`; returns the player id. */
export function readRecord(dv: DataView, off: number, out: NetState): number {
  const id = dv.getUint16(off, true);
  // STATE bytes 1..35 live at off+2: readState at off+1 reads flags at off+2 ... (it never reads the type byte).
  readState(dv, off + 1, out);
  return id;
}

export interface BlipRecord { id: number; x: number; z: number; }

/** Writes a BLIPS frame (type, count, then 6-byte records at 4 m resolution); returns bytes written. */
export function writeBlips(dv: DataView, off: number, blips: readonly BlipRecord[]): number {
  const n = Math.min(blips.length, 255);
  dv.setUint8(off, MSG.BLIPS);
  dv.setUint8(off + 1, n);
  for (let i = 0; i < n; i++) {
    const b = blips[i];
    dv.setUint16(off + 2 + i * 6, b.id & 0xffff, true);
    dv.setInt16(off + 4 + i * 6, clampI16(b.x / 4), true);
    dv.setInt16(off + 6 + i * 6, clampI16(b.z / 4), true);
  }
  return 2 + n * 6;
}

/** Reads a BLIPS frame into `out` (caller reuses the array); returns the count read. */
export function readBlips(dv: DataView, off: number, out: BlipRecord[]): number {
  const n = dv.getUint8(off + 1);
  for (let i = 0; i < n; i++) {
    if (!out[i]) out[i] = { id: 0, x: 0, z: 0 };
    out[i].id = dv.getUint16(off + 2 + i * 6, true);
    out[i].x = dv.getInt16(off + 4 + i * 6, true) * 4;
    out[i].z = dv.getInt16(off + 6 + i * 6, true) * 4;
  }
  return n;
}

/**
 * VEH_KINDS / VEH_TOP — copied literally, in source order, from VEHICLE_SPECS in
 * src/entities/Vehicle.ts (do NOT import it: the server has no game code).
 * VEH_TOP values are the `top` fields of the base specs.
 */
export const VEH_KINDS: string[] = [
  'sedan', 'sports', 'muscle', 'suv', 'van', 'taxi', 'police', 'sedan-sports', 'hatchback-sports',
  'suv-luxury', 'race', 'race-future', 'delivery', 'delivery-flat', 'truck', 'truck-flat',
  'garbage-truck', 'firetruck', 'bus', 'ambulance', 'tractor', 'tractor-police', 'tractor-shovel',
];

export const VEH_TOP: number[] = [
  48, 76, 64, 50, 40, 46, 66, 60, 56, 56, 98, 105, 36, 38, 32, 34, 24, 34, 28, 44, 17, 19, 14,
];

/** NET_WEAPONS — the six rows of WEAPONS in src/systems/Weapons.ts, reduced. */
export const NET_WEAPONS: { key: string; damage: number; rate: number; range: number; pellets: number }[] = [
  { key: 'fists', damage: 18, rate: 2.2, range: 2.2, pellets: 1 },
  { key: 'pistol', damage: 24, rate: 5, range: 120, pellets: 1 },
  { key: 'smg', damage: 14, rate: 14, range: 90, pellets: 1 },
  { key: 'shotgun', damage: 13, rate: 1.4, range: 45, pellets: 9 },
  { key: 'rifle', damage: 30, rate: 10, range: 220, pellets: 1 },
  { key: 'rpg', damage: 0, rate: 0.9, range: 400, pellets: 1 },
];

export const LIMITS = {
  NAME_MIN: 2, NAME_MAX: 16, CHAT_MAX: 140, SHARD_MAX: 48,
  TICK_HZ: 20, NEAR_M: 300, MID_M: 1200, CHAT_NEAR_M: 35, ZONE_M: 600,
} as const;

/** [N14] server-side wallet caps. Positive cash claims are judged against these; bank ops are not claims. */
export const WALLET = {
  START_CASH: 2000,
  MAX_SINGLE: 900, // any single positive claim unless reason starts with mission: or heist:
  MAX_BIG: 25000, // mission:/heist: claims
  MAX_PER_REASON_10MIN: 2500,
  MAX_TOTAL_1HOUR: 12000,
  BIG_MIN_GAP_MS: 5 * 60 * 1000, // big claims at most once per 5 minutes
} as const;

export const CHANNELS = ['near', 'zone', 'venue', 'party', 'global', 'dm'] as const;
export type Channel = (typeof CHANNELS)[number];

export const EMOTES = ['wave', 'dance', 'sit', 'point', 'cheer', 'shrug', 'facepalm', 'clap'] as const;
export type Emote = (typeof EMOTES)[number];

export type LookData = Record<string, unknown>;

/* ---- JSON messages (MULTIPLAYER.md §3.2), discriminated by `t` ---- */

export type C2S =
  | { t: 'hello'; v: number; name: string; token?: string; look: LookData; shard?: string; code?: string; adult?: boolean } // adult: the 18+/Terms tick (server refuses without it: kick 'terms')
  | { t: 'chat'; ch: Channel; text: string; to?: number }
  | { t: 'emote'; id: number }
  | { t: 'ev'; kind: 'shot' | 'died' | 'enter' | 'exit' | 'explode' | 'honk'; [k: string]: unknown }
  | { t: 'hit'; target: number; weapon: string; seq: number; from: [number, number, number]; to: [number, number, number]; n?: number }
  | { t: 'bump'; target: number; impulse: [number, number, number] }
  | { t: 'tp'; reason: string; x: number; y: number; z: number }
  | { t: 'passive'; on: boolean }
  | { t: 'mute'; id: number; on: boolean }
  | { t: 'block'; id: number; on: boolean }
  | { t: 'report'; id: number; reason: string; ctx: string[] }
  | { t: 'cash'; amount: number; reason: string }
  | { t: 'bank'; op: 'deposit' | 'withdraw'; amount: number }
  | { t: 'party'; op: 'invite' | 'accept' | 'leave' | 'kick'; id?: number }
  | { t: 'friend'; op: 'add' | 'accept' | 'remove'; id?: number }
  | { t: 'typing' }
  | { t: 'ping'; c: number };

export type S2C =
  | { t: 'welcome'; id: number; name?: string; v?: number; shard: string; serverMs: number; clock: number; rate: number; weather: string; token?: string; players: { id: number; name: string; look: LookData; crew?: string; passive?: boolean }[]; build?: string }
  | { t: 'join'; id: number; name?: string; look?: LookData }
  | { t: 'leave'; id: number }
  | { t: 'chat'; id: number; name: string; ch: Channel; text: string; ts: number }
  | { t: 'sys'; text: string; level: number }
  | { t: 'ev'; [k: string]: unknown }
  | { t: 'emote'; [k: string]: unknown }
  | { t: 'dmg'; from: number; amount: number; weapon: string; health: number }
  | { t: 'hitOk'; seq: number; target: number; weapon: string; amount: number }
  | { t: 'correct'; x: number; y: number; z: number }
  | { t: 'world'; clock: number; rate: number; weather: string; serverMs?: number }
  | { t: 'event'; id: string; seed: number; at: number }
  | { t: 'wallet'; cash: number; bank: number; denied?: number; deniedReason?: string }
  | { t: 'pong'; c: number; s: number }
  | { t: 'typing'; id: number }
  | { t: 'friend'; op: 'request' | 'accepted' | 'removed'; id: number; dbId?: number; name?: string }
  | { t: 'friendStatus'; id: number; dbId?: number; name: string; online: boolean; shard: string }
  | { t: 'friendList'; friends: { id: number; dbId: number; name: string; online: boolean; shard: string }[]; requests: { id: number; dbId: number; name: string }[] }
  | { t: 'party'; op: 'invite' | 'joined' | 'left' | 'kicked' | 'expired'; id: number; dbId?: number; name?: string; party?: number }
  | { t: 'partyState'; party: number; leader: number; members: { id: number; dbId: number; name: string; x: number; z: number }[] }
  | { t: 'joinShard'; shard: string }
  | { t: 'kick'; reason: string; text?: string }; // reasons: full, restart, replaced (same device token joined again), banned, terms (no 18+ tick), limit (too many connections from one IP); text = a sentence to show

export function protocolSelfTest(): boolean {
  try {
    if (VEH_KINDS.length !== VEH_TOP.length || VEH_KINDS.length !== 23) return false;
    if (NET_WEAPONS.length !== 6) return false;
    const src: NetState = {
      flags: FLAG.VEH | FLAG.AIM | FLAG.SIREN, seq: 65535, x: -123.25, y: 40.5, z: 987.75,
      yaw: 2.7, pitch: -0.42, vx: 12.34, vy: -3.21, vz: 99.99, anim: 7, health: 63,
      vehKind: 10, seat: 2, qx: 0.1, qy: -0.2, qz: 0.3,
    };
    const buf = new ArrayBuffer(STATE_BYTES);
    const dv = new DataView(buf);
    writeState(dv, 0, src);
    if (dv.getUint8(0) !== MSG.STATE) return false;
    const back = newState();
    readState(dv, 0, back);
    const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;
    if (back.flags !== src.flags || back.seq !== src.seq || back.anim !== src.anim || back.vehKind !== src.vehKind || back.seat !== src.seat) return false;
    if (!near(back.x, src.x, 0.001) || !near(back.y, src.y, 0.001) || !near(back.z, src.z, 0.001)) return false;
    if (!near(back.yaw, src.yaw, 1 / YAW_SCALE + 1e-6) || !near(back.pitch, src.pitch, 1 / YAW_SCALE + 1e-6)) return false;
    if (!near(back.vx, src.vx, 0.005) || !near(back.vy, src.vy, 0.005) || !near(back.vz, src.vz, 0.005)) return false;
    if (!near(back.health, src.health, 1)) return false;
    if (!near(back.qx, src.qx, 1 / Q_SCALE + 1e-6) || !near(back.qy, src.qy, 1 / Q_SCALE + 1e-6) || !near(back.qz, src.qz, 1 / Q_SCALE + 1e-6)) return false;

    // SNAPSHOT: header + 3 records round-trip.
    const snap = new ArrayBuffer(SNAP_HEADER + REC_BYTES * 3);
    const sdv = new DataView(snap);
    writeSnapshotHeader(sdv, 0, 3, 123456789);
    const h = readSnapshotHeader(sdv, 0);
    if (h.count !== 3 || h.serverMs !== 123456789) return false;
    const ids = [42, 7, 65535];
    for (let i = 0; i < 3; i++) {
      const s = newState();
      s.seq = 100 + i; s.x = i * 10.5; s.yaw = -1.1 + i * 0.7; s.vx = 5 + i; s.vehKind = i;
      writeRecord(sdv, SNAP_HEADER + i * REC_BYTES, ids[i], s);
    }
    for (let i = 0; i < 3; i++) {
      const out = newState();
      const id = readRecord(sdv, SNAP_HEADER + i * REC_BYTES, out);
      if (id !== ids[i] || out.seq !== 100 + i || !near(out.x, i * 10.5, 0.001) || out.vehKind !== i) return false;
    }

    // BLIPS round-trip.
    const bbuf = new ArrayBuffer(2 + 6 * 2);
    const bdv = new DataView(bbuf);
    if (writeBlips(bdv, 0, [{ id: 9, x: 100.4, z: -53.2 }, { id: 12, x: 4, z: 8 }]) !== 14) return false;
    const blips: BlipRecord[] = [];
    if (readBlips(bdv, 0, blips) !== 2 || blips[0].id !== 9 || blips[0].x !== 100 || blips[0].z !== -52 || blips[1].x !== 4) return false;
    return true;
  } catch {
    return false;
  }
}
