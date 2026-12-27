// HAVOC BAY ONLINE — static file serving for the built client ([S9], docs/MULTIPLAYER.md §10).
// main.ts calls serveStatic() for every GET/HEAD that is not /ws, /healthz or /api/*. Root = STATIC_DIR, else
// ../dist next to this folder. Same rules as server/static-host.mjs (the container's fallback host).
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { Stats } from 'node:fs';
import { delimiter, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { securityHeaders } from './http-headers.ts';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif',
  '.ico': 'image/x-icon', '.ktx2': 'image/ktx2', '.hdr': 'application/octet-stream', '.exr': 'application/octet-stream',
  '.wasm': 'application/wasm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.fbx': 'application/octet-stream', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf',
};
// Vite's hashed build output (assets/name-HASH.ext) never changes in place, so it may be cached forever.
const HASHED = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/;

// Text assets are gzipped once and kept in memory (the phone bundle is ~7.6 MB raw, ~2.8 MB gzipped).
const GZIP_EXT = new Set(['.js', '.mjs', '.css', '.html', '.json', '.svg', '.txt', '.wasm', '.gltf']);
const GZ_CACHE_MAX = 96 * 1024 * 1024;
const gzCache = new Map<string, { key: string; buf: Buffer }>();
let gzBytes = 0;
function gzipped(file: string, st: Stats): Buffer | null {
  const key = `${st.size}-${st.mtimeMs}`;
  const hit = gzCache.get(file);
  if (hit && hit.key === key) return hit.buf;
  if (st.size > 32 * 1024 * 1024) return null;
  try {
    const buf = gzipSync(readFileSync(file), { level: 6 });
    if (hit) gzBytes -= hit.buf.length;
    if (gzBytes + buf.length > GZ_CACHE_MAX) { gzCache.clear(); gzBytes = 0; }
    gzCache.set(file, { key, buf });
    gzBytes += buf.length;
    return buf;
  } catch { return null; }
}

export const STATIC_ROOT = resolve(process.env.STATIC_DIR ?? fileURLToPath(new URL('../dist/', import.meta.url)));
// Older releases' dist dirs (path-delimiter separated, set by container-entry.mjs from /app/releases): a phone still
// running the previous shell can fetch the hashed chunks it asks for after a deploy instead of white-screening.
const FALLBACK_ROOTS = (process.env.STATIC_FALLBACK ?? '').split(delimiter).map((s) => s.trim()).filter(Boolean).map((s) => resolve(s));
// The shell and anything that names other files must never be cached stale (Cloudflare, Safari): revalidate every time.
const NO_CACHE = new Set(['.html', '.webmanifest']);
const NO_CACHE_PATHS = new Set(['/build.json', '/manifest.json', '/sw.js']);

function statOrNull(p: string): Stats | null {
  try { return statSync(p); } catch { return null; }
}

export function staticAvailable(): boolean {
  return !!statOrNull(join(STATIC_ROOT, 'index.html'));
}

/** Serves a file from the built client. Returns false (caller answers 404) when nothing matches or dist is missing. */
export function serveStatic(req: IncomingMessage, res: ServerResponse): boolean {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let urlPath: string;
  try { urlPath = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname); } catch { return false; }
  if (urlPath.includes('\0')) return false;
  const root = STATIC_ROOT;
  let file = resolve(root, '.' + normalize('/' + urlPath).replace(/\\/g, '/'));
  if (file !== root && !file.startsWith(root + sep)) return false;
  let st = statOrNull(file);
  if (st && st.isDirectory()) { file = join(file, 'index.html'); st = statOrNull(file); }
  if (!st && !extname(urlPath)) { file = join(root, 'index.html'); st = statOrNull(file); } // SPA fallback
  if (!st && HASHED.test(urlPath)) {
    for (const fb of FALLBACK_ROOTS) {
      const f = resolve(fb, '.' + normalize('/' + urlPath).replace(/\\/g, '/'));
      if (!f.startsWith(fb + sep)) continue;
      const s = statOrNull(f);
      if (s && s.isFile()) { file = f; st = s; break; }
    }
  }
  if (!st || !st.isFile()) return false;

  const ext = extname(file).toLowerCase();
  const etag = `W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers: Record<string, string> = {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': NO_CACHE.has(ext) || NO_CACHE_PATHS.has(urlPath) ? 'no-cache' : HASHED.test(urlPath) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
    'ETag': etag,
    'Last-Modified': st.mtime.toUTCString(),
    'Accept-Ranges': 'bytes',
    ...securityHeaders(req),
  };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); res.end(); return true; }
  if (GZIP_EXT.has(ext)) headers['Vary'] = 'Accept-Encoding';
  if (GZIP_EXT.has(ext) && st.size > 1024 && !req.headers.range && /\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) {
    const gz = gzipped(file, st);
    if (gz) {
      headers['Content-Encoding'] = 'gzip';
      headers['Content-Length'] = String(gz.length);
      delete headers['Accept-Ranges'];
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : gz);
      return true;
    }
  }
  let start = 0;
  let end = st.size - 1;
  let code = 200;
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(Number(range[2]), end); }
    else start = Math.max(0, st.size - Number(range[2]));
    if (start > end || start >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}`, ...securityHeaders(req) }); res.end(); return true; }
    code = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = String(st.size === 0 ? 0 : end - start + 1);
  res.writeHead(code, headers);
  if (req.method === 'HEAD' || st.size === 0) { res.end(); return true; }
  const stream = createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  return true;
}
