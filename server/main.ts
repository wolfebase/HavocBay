// HAVOC BAY ONLINE — the one server process (docs/MULTIPLAYER.md §§2-4, §10; [S1] + [S9] + [S8]).
// One http server on PORT: the built client (static.ts), GET /healthz, GET /api/who, GET /api/join and
// GET /api/status (lobby.ts), WebSocket upgrade on /ws?shard=<id>. Node 24 type stripping runs this
// directly: `node server/main.ts`. The container launcher (server/container-entry.mjs) IMPORTS this file
// and detects the listener, so it starts listening at top level and never exits while loading. Player
// identity/profiles live in SQLite under DATA_DIR/DB_PATH (db.ts, [S3]).
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';
import { startNightly } from './nightly.ts';
import { initAccounts, accounts, identity, ACCOUNT_SECONDS } from './accounts.ts';
import { Lobby } from './lobby.ts';
import { db, isValidToken, mintToken, parseCookies } from './db.ts';
import { serveStatic, staticAvailable, STATIC_ROOT } from './static.ts';
import { NET_VERSION } from '../src/net/protocol.ts';
import { BUILD } from './version.ts';
import { securityHeaders } from './http-headers.ts';
import { ConnCounter, IP_LIMITS, MinuteCounter, TRUST_PROXY, clientInfo, originAllowed } from './net-ip.ts';

const num = (v: string | undefined, def: number): number => {
  const n = Number(v);
  return v !== undefined && v !== '' && Number.isFinite(n) && n > 0 ? Math.floor(n) : def;
};
const DATA_DIR = process.env.DATA_DIR ?? (process.env.DB_PATH ? dirname(process.env.DB_PATH) : './data');
export const config = {
  port: num(process.env.PORT, 2567),
  dataDir: DATA_DIR,
  dbPath: process.env.DB_PATH ?? join(DATA_DIR, 'havoc.db'),
  staticDir: STATIC_ROOT,
  maxPlayers: num(process.env.MAX_PLAYERS, 400), // total process cap ([S8]); each shard is capped at 48 in lobby.ts
  maxShards: num(process.env.MAX_SHARDS, 8),
  shardCap: Math.min(48, Math.max(2, num(process.env.SHARD_CAP, 48))), // players per shard (client avatar cap 48)
  // WebSocket Origin policy (net-ip.ts originAllowed): PUBLIC_ORIGIN + LAN/localhost pages always; ALLOWED_ORIGINS adds
  // more (`*` = any origin, the old LAN-only behaviour); no Origin header only from the LAN.
  publicOrigins: (process.env.PUBLIC_ORIGIN ?? 'https://game.example.test').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter((s) => s.length > 0),
  allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter((s) => s.length > 0),
  trustProxy: TRUST_PROXY,
  ...IP_LIMITS,
  requireTerms: process.env.REQUIRE_TERMS !== '0',
  chatFilter: process.env.CHAT_FILTER !== '0',
  logChat: process.env.LOG_CHAT === '1',
  adminToken: process.env.ADMIN_TOKEN ? 'set' : 'unset',
  ipSalt: process.env.IP_SALT ? 'set' : 'unset',
};
console.log('[server] config', JSON.stringify({ ...config, staticFound: staticAvailable() }));
try { mkdirSync(DATA_DIR, { recursive: true }); } catch (e) { console.warn(`[server] data dir ${DATA_DIR} not writable: ${String(e)}`); }

const startedAt = Date.now();
const shutdownFns: (() => void)[] = [];
/** Later items ([S3] db flush) register cleanup that runs on SIGTERM/SIGINT before the process exits. */
export function onShutdown(fn: () => void): void { shutdownFns.push(fn); }

// One bad message or a bug in a handler must never take the city down for everyone.
process.on('uncaughtException', (e) => { console.error('[server] uncaught exception (kept running):', e); });
process.on('unhandledRejection', (e) => { console.error('[server] unhandled rejection (kept running):', e); });

initAccounts();
export const lobby = new Lobby({ maxPlayers: config.maxPlayers, maxShards: config.maxShards, shardCap: config.shardCap });
lobby.start();
// [S3]: flush debounced profile writes and close SQLite before the sockets die on SIGTERM/SIGINT.
onShutdown(startNightly(db));
onShutdown(() => db.shutdown());

let shuttingDown = false;

// Per-IP limits for public (tunnel) clients; LAN clients (private peer, no proxy headers) are exempt (net-ip.ts).
const apiHits = new MinuteCounter();
const joinHits = new MinuteCounter();
const wsConns = new ConnCounter();
setInterval(() => { apiHits.sweep(); joinHits.sweep(); }, 60_000).unref?.();
let warnedTunnelNoTrust = false;

function json(res: ServerResponse, code: number, obj: unknown, req?: IncomingMessage, extra?: Record<string, string>): void {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(req ? securityHeaders(req) : {}), ...extra });
  res.end(body);
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  let path = '/';
  try { path = new URL(req.url ?? '/', 'http://x').pathname; } catch { json(res, 400, { error: 'bad url' }, req); return; }
  const info = clientInfo(req);
  if (!info.lan && !info.https) {
    json(res, 403, { error: 'HTTPS required' }, req);
    return;
  }
  if (info.tunnel && !TRUST_PROXY && !warnedTunnelNoTrust) {
    warnedTunnelNoTrust = true;
    console.warn('[server] requests arrive through a proxy but TRUST_PROXY=0: every public player shares one IP for the per-IP limits');
  }
  if ((path === '/healthz' || path.startsWith('/api/')) && !info.lan && !apiHits.hit(info.ip, IP_LIMITS.apiPerMin)) {
    json(res, 429, { error: 'slow down' }, req, { 'Retry-After': String(apiHits.retryAfter(info.ip)) });
    return;
  }
  if (path.startsWith('/api/account/')) {
    void accounts(req,res,path.slice('/api/account/'.length),config.publicOrigins,guestCookie(req),
      () => requestGuest(req),(code,obj,headers) => json(res,code,obj,req,headers))
      .catch(() => { if (!res.headersSent) json(res,503,{error:'Account service temporarily unavailable.'},req); });
    return;
  }
  if (path === '/api/session') {
    const guest = requestGuest(req);
    json(res, 200, guest ? { name: guest.name, lastPlace: guest.profile.lastPlace, outfits: guest.profile.outfits, ...identity(guest.id) } : {}, req,
      { 'Cross-Origin-Resource-Policy': 'same-origin', Vary: 'Cookie' });
    return;
  }
  if (path === '/healthz') {
    if (!db.enabled) { json(res, 503, { ok: false }, req); return; }
    // Public (tunnel) visitors get only ok + build; the LAN (release train, srvtest, the owner) gets the full object.
    if (!info.lan) { json(res, shuttingDown ? 503 : 200, { ok: !shuttingDown, build: BUILD.id }, req); return; }
    json(res, shuttingDown ? 503 : 200, {
      ok: !shuttingDown, server: 'main', version: NET_VERSION, build: BUILD.id, ...lobby.health(),
      uptime: Math.round((Date.now() - startedAt) / 1000), rssMb: Math.round(process.memoryUsage().rss / 1048576),
      static: staticAvailable(),
    }, req);
    return;
  }
  if (path === '/api/version') { json(res, 200, BUILD, req); return; } // live updates: the client compares with VITE_HB_BUILD
  if (path === '/api/who') { json(res, 200, { players: lobby.who() }, req); return; }
  if (path === '/api/status') { json(res, 200, lobby.status(), req); return; }
  if (path === '/api/join') {
    try {
      const result = lobby.join(new URL(req.url ?? '/', 'http://x').searchParams);
      if ('error' in result) { json(res, 400, result, req); return; }
      json(res, 200, result, req);
    } catch (e) { console.error('[server] /api/join failed', e); json(res, 500, { error: 'join failed' }, req); }
    return;
  }
  if (path.startsWith('/api/')) { json(res, 404, { error: 'not found' }, req); return; }
  if (path === '/ws') { json(res, 426, { error: 'websocket upgrade required' }, req); return; }
  if (serveStatic(req, res)) return;
  json(res, 404, { error: 'not found' }, req);
}

const server: Server = createServer((req, res) => {
  try { handle(req, res); } catch (e) {
    console.error('[server] request error', e); // details stay in the log; the client gets a bare 500
    try { if (!res.headersSent) res.writeHead(500, securityHeaders(req)); res.end(); } catch { /* socket gone */ }
  }
});
server.on('clientError', (_e, socket) => { try { socket.destroy(); } catch { /* gone */ } });

const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });

// The public identity is host-only. Never accept a token supplied by a script or reuse an unknown cookie.
const YEAR = 365 * 86400;
function guestCookie(req: IncomingMessage): string {
  return clientInfo(req).https ? '__Host-hb_token' : 'hb_token';
}
function requestGuest(req: IncomingMessage) {
  const token = parseCookies(req.headers.cookie)[guestCookie(req)];
  if (!isValidToken(token) || token.length !== 43) return null;
  const row = db.loadPlayer(token);
  return row && Date.now() - row.lastSeen < (identity(row.id) ? ACCOUNT_SECONDS : YEAR) * 1000 ? row : null;
}
wss.on('headers', (headers, req) => {
  const key = guestCookie(req);
  const row = requestGuest(req);
  const ttl = row && identity(row.id) ? ACCOUNT_SECONDS : YEAR;
  const token = row ? parseCookies(req.headers.cookie)[key] : mintToken();
  (req as { hbToken?: string }).hbToken = token;
  const secure = clientInfo(req).https ? '; Secure' : ''; // the browser used https (X-Forwarded-Proto from the tunnel)
  headers.push(`Set-Cookie: ${key}=${token}; Max-Age=${ttl}; Path=/; SameSite=Strict; HttpOnly${secure}`);
});

server.on('upgrade', (req: IncomingMessage, socket: Socket, head: Buffer) => {
  socket.on('error', () => { /* client vanished mid-handshake */ });
  let path = '/';
  try { path = new URL(req.url ?? '/', 'http://x').pathname; } catch { socket.destroy(); return; }
  if (path !== '/ws' || shuttingDown) { socket.destroy(); return; }
  const info = clientInfo(req);
  const refuse = (status: string, extra = ''): void => {
    try { socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n${extra}\r\n`); } catch { /* gone */ }
    socket.destroy();
  };
  if (!db.enabled) { refuse('503 Service Unavailable'); return; }
  if (!info.lan && !info.https) { refuse('403 Forbidden'); return; }
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : undefined;
  if (!originAllowed(origin, info, config.publicOrigins, config.allowedOrigins)) {
    console.log('[server] ws refused: origin');
    refuse('403 Forbidden');
    return;
  }
  // Each upgrade is one join attempt (one hello): a reconnect loop or a bot is turned away before any WebSocket work.
  if (!info.lan && !joinHits.hit(info.ip, IP_LIMITS.joinsPerMin)) {
    refuse('429 Too Many Requests', `Retry-After: ${joinHits.retryAfter(info.ip)}\r\n`);
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws: WebSocket) => { wss.emit('connection', ws, req); });
});

wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
  const info = clientInfo(req);
  console.log(`[server] connect ${info.lan ? 'LAN' : 'public'}`);
  if (!info.lan) {
    if (IP_LIMITS.wsPerIp > 0 && wsConns.count(info.ip) >= IP_LIMITS.wsPerIp) {
      // A human sentence instead of a raw close: the client shows it and retries later.
      try { ws.send(JSON.stringify({ t: 'kick', reason: 'limit', text: 'Too many connections from your network - close another tab and try again in a minute.' })); } catch { /* gone */ }
      try { ws.close(4029, 'limit'); } catch { /* gone */ }
      return;
    }
    wsConns.add(info.ip);
    ws.once('close', () => wsConns.remove(info.ip));
  }
  lobby.route(ws, req);
});
wss.on('error', (e) => console.error('[server] wss error', e));

function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal}, shutting down`);
  const force = setTimeout(() => process.exit(0), 3000);
  force.unref?.();
  for (const fn of shutdownFns) { try { fn(); } catch (e) { console.error('[server] onShutdown callback failed', e); } }
  lobby.shutdown(); // kick {reason:'restart'} + close 1001 for every client, in every shard
  try { wss.close(); } catch { /* already closed */ }
  server.close(() => { clearTimeout(force); process.exit(0); });
  server.closeAllConnections?.();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.on('error', (e) => console.error('[server] http error', e));
const bindHost = process.env.BIND_HOST || '127.0.0.1';
server.listen(config.port, bindHost, () => {
  console.log(`[server] HAVOC BAY listening on ${bindHost}:${config.port} (client ${staticAvailable() ? STATIC_ROOT : 'MISSING: ' + STATIC_ROOT}, /ws?shard=<id>, /healthz, /api/join, /api/status, /api/who)`);
});
