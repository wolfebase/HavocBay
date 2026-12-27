// HAVOC BAY ONLINE — security headers for every HTTP response (static files and the JSON API). One helper so
// static.ts and main.ts stay in step. The CSP is what the built client actually needs (verified against a production
// build in the headless QA rig): module scripts from self only (no inline script), Rapier's inlined wasm
// ('wasm-unsafe-eval'), inline <style> elements / style attributes the UI builds at runtime ('unsafe-inline' for styles
// only), data:/blob: images + media, same-host multiplayer, and Google Fonts for the stream look.
// Node 24 type stripping: no enums, no parameter properties, import type for types.
import type { IncomingMessage } from 'node:http';
import { clientInfo } from './net-ip.ts';

export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "connect-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Headers for one response. HSTS only when the browser really used https (X-Forwarded-Proto from the tunnel). */
export function securityHeaders(req: IncomingMessage): Record<string, string> {
  const h: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': CSP,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  };
  const https = clientInfo(req).https;
  if (https) h['Strict-Transport-Security'] = 'max-age=15552000';
  // Some browsers require an explicit WebSocket scheme even for same-host connections.
  const host = req.headers.host;
  if (host && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) {
    h['Content-Security-Policy'] = CSP.replace("connect-src 'self'", `connect-src 'self' ${https ? 'wss' : 'ws'}://${host}`);
  }
  return h;
}
