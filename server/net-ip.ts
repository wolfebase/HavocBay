// HAVOC BAY ONLINE — who is asking: client IP, LAN vs public, https-via-tunnel, and per-IP limits (GO_PUBLIC.md).
// The public site is a Cloudflare Tunnel: cloudflared connects to the container from INSIDE the LAN, so every public
// request arrives from a private socket address carrying CF-Connecting-IP / X-Forwarded-For / X-Forwarded-Proto /
// CF-Ray. So "LAN" means: private/loopback peer AND none of those headers. Proxy headers are only ever believed from a
// private peer (the tunnel); from a public peer (a port forward nobody should have) they are ignored.
// Node 24 type stripping: no enums, no parameter properties, import type for types, no DOM types.
import type { IncomingMessage } from 'node:http';

const num = (v: string | undefined, def: number): number => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : def;
};

/** TRUST_PROXY (default 1): take the client IP from CF-Connecting-IP (then X-Forwarded-For) when the socket peer is
 * private, i.e. the tunnel. 0 = always use the socket address (then every tunnel player shares cloudflared's IP and
 * the per-IP limits below apply to all of them together). Headers from a public peer are never trusted either way. */
export const TRUST_PROXY = process.env.TRUST_PROXY !== '0';

export const IP_LIMITS = {
  wsPerIp: num(process.env.WS_PER_IP, 4), // concurrent WebSockets per public IP (0 = no limit)
  joinsPerMin: num(process.env.JOINS_PER_MIN, 10), // WebSocket upgrades (= hellos) per public IP per minute
  apiPerMin: num(process.env.API_PER_MIN, 120), // /api/* + /healthz requests per public IP per minute
};

export interface ClientInfo {
  ip: string; // best-known client IP (CF-Connecting-IP via the tunnel with TRUST_PROXY, else the socket peer)
  peer: string; // the socket peer, normalised (no ::ffff: prefix)
  lan: boolean; // private peer and no proxy headers: a phone/PC on the home network (exempt from per-IP limits)
  tunnel: boolean; // private peer WITH proxy headers: came in through Cloudflare
  https: boolean; // the browser used https (X-Forwarded-Proto from a private peer)
}

function normAddr(a: string | undefined): string {
  let s = (a ?? '').trim().toLowerCase();
  if (s.startsWith('::ffff:') && s.includes('.')) s = s.slice(7);
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  return s;
}

/** Loopback, RFC 1918, link-local, CGNAT (100.64/10, Tailscale), IPv6 ULA/link-local/loopback. */
export function isPrivateAddr(raw: string | undefined): boolean {
  const a = normAddr(raw);
  if (!a) return false;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (v4) {
    const p = v4.slice(1, 5).map(Number);
    if (p.some((x) => x > 255)) return false;
    return p[0] === 10 || p[0] === 127 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)
      || (p[0] === 169 && p[1] === 254) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
  }
  if (a === '::1') return true;
  return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v ?? '').trim();
}

function hasProxyHeaders(req: IncomingMessage): boolean {
  return !!(header(req, 'cf-connecting-ip') || header(req, 'cf-ray') || header(req, 'x-forwarded-for')
    || header(req, 'x-forwarded-proto') || header(req, 'forwarded') || /cloudflare/i.test(header(req, 'cdn-loop')));
}

const IP_RE = /^[0-9a-f.:]{2,45}$/i;
const cache = new WeakMap<IncomingMessage, ClientInfo>();

export function clientInfo(req: IncomingMessage): ClientInfo {
  const hit = cache.get(req);
  if (hit) return hit;
  const peer = normAddr(req.socket?.remoteAddress);
  const priv = isPrivateAddr(peer);
  const proxied = priv && hasProxyHeaders(req);
  let ip = peer;
  if (proxied && TRUST_PROXY) {
    const cf = normAddr(header(req, 'cf-connecting-ip'));
    const xff = normAddr(header(req, 'x-forwarded-for').split(',')[0]);
    if (IP_RE.test(cf)) ip = cf;
    else if (IP_RE.test(xff)) ip = xff;
  }
  const info: ClientInfo = {
    ip: ip || 'unknown', peer, lan: priv && !proxied, tunnel: proxied,
    https: priv && header(req, 'x-forwarded-proto').toLowerCase() === 'https',
  };
  cache.set(req, info);
  return info;
}

// --- per-IP counters (public clients only; LAN never reaches these) ---

const MAX_KEYS = 50_000; // bound memory under a spray of addresses

/** Fixed one-minute windows per key. `hit` counts and returns false once the key is over `limit` this minute. */
export class MinuteCounter {
  private readonly m = new Map<string, { start: number; n: number }>();

  hit(key: string, limit: number, now: number = Date.now()): boolean {
    if (limit <= 0) return true;
    let e = this.m.get(key);
    if (!e || now - e.start >= 60_000) {
      if (!e && this.m.size >= MAX_KEYS) this.sweep(now);
      if (!e && this.m.size >= MAX_KEYS) this.m.clear();
      e = { start: now, n: 0 };
      this.m.set(key, e);
    }
    e.n++;
    return e.n <= limit;
  }

  /** Seconds until this key's window resets (for Retry-After). */
  retryAfter(key: string, now: number = Date.now()): number {
    const e = this.m.get(key);
    return e ? Math.max(1, Math.ceil((60_000 - (now - e.start)) / 1000)) : 1;
  }

  sweep(now: number = Date.now()): void {
    for (const [k, e] of this.m) if (now - e.start >= 60_000) this.m.delete(k);
  }
}

/** Concurrent connections per key. */
export class ConnCounter {
  private readonly m = new Map<string, number>();
  count(key: string): number { return this.m.get(key) ?? 0; }
  add(key: string): void { this.m.set(key, this.count(key) + 1); }
  remove(key: string): void {
    const n = this.count(key) - 1;
    if (n > 0) this.m.set(key, n); else this.m.delete(key);
  }
}

const PRIVATE_HOST_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/i;

/**
 * WebSocket Origin policy. Allowed: PUBLIC_ORIGIN (comma list, default https://game.example.test), ALLOWED_ORIGINS (comma
 * list; `*` = any origin, the old LAN behaviour), and http(s) pages on localhost / 127.x / private LAN addresses (the
 * local URL, the Vite dev server). No Origin header (scripts, srvtest) only from the LAN.
 */
export function originAllowed(origin: string | undefined, info: ClientInfo, publicOrigins: readonly string[], allowed: readonly string[]): boolean {
  if (!origin) return info.lan;
  if (!info.lan) return info.https && origin.startsWith('https://') && publicOrigins.includes(origin);
  if (allowed.includes('*') || allowed.includes(origin) || publicOrigins.includes(origin)) return true;
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && PRIVATE_HOST_RE.test(u.hostname);
  } catch { return false; }
}
