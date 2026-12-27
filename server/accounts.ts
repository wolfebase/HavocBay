// Passwords are optional. Only a successful sign-in or recovery can replace the account's active session.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { db, hashToken, mintToken, type PlayerRow } from './db.ts';
import { clientInfo, MinuteCounter } from './net-ip.ts';
import { Room } from './room.ts';

const ipAttempts = new MinuteCounter(), users = new MinuteCounter(), registrations = new MinuteCounter();
setInterval(() => { ipAttempts.sweep(); users.sweep(); registrations.sweep(); }, 60000).unref();
const decoy = randomBytes(16);
let pending = 0;
interface Account { player: number; handle: string; salt: Uint8Array; verifier: Uint8Array; recovery: string; scope: string }
export const ACCOUNT_SECONDS = 30 * 86400;
export function initAccounts() {
  db.storage?.exec(`CREATE TABLE IF NOT EXISTS accounts (
    player INTEGER PRIMARY KEY REFERENCES players(id), handle TEXT UNIQUE NOT NULL,
    salt BLOB NOT NULL, verifier BLOB NOT NULL, recovery TEXT NOT NULL, scope TEXT UNIQUE NOT NULL,
    created INTEGER NOT NULL)`);
}
export function identity(player: number): {account: string;scope: string} | undefined {
  const acc = db.storage?.prepare('SELECT handle, scope FROM accounts WHERE player=?').get(player);
  if (acc) return { account: String(acc.handle), scope: String(acc.scope) };
}
function derive(password:string, salt: Uint8Array) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N:131072, r:8, p:1, maxmem:192*1024*1024 }, (error, key) => error ? reject(error) : resolve(key));
  });
}
type Reply = (status:number, data:object, headers?: Record<string,string>)=>void;
export async function accounts(req: IncomingMessage, res: ServerResponse, action: string, origins:string[],
    cookie:string, guest:()=>PlayerRow|null, reply:Reply) {
  const info = clientInfo(req), origin = req.headers.origin, sql = db.storage;
  const loopback = info.lan && ['127.0.0.1','::1'].includes(info.peer) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host || '');
  if (!sql) return reply(503,{error:'Save service unavailable.'});
  if (req.method !== 'POST' || !origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '') ||
      origin !== (info.https ? 'https://' : 'http://') + req.headers.host ||
      !(loopback || (info.https && origins.includes(origin))) ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
    return reply(403,{error:'Sign in from the official HTTPS game page.'});
  }
  const limited = () => reply(429,{error:'Please wait a minute and try again.'}, {'Retry-After':'60'});
  if (!ipAttempts.hit(info.ip,20)) return limited();
  const length = Number(req.headers['content-length']);
  if (!Number.isSafeInteger(length) || length <= 0 || length > 2048) return reply(413,{error:'Invalid form size.'});
  let body: Record<string,unknown>;
  try {
    const pieces:Buffer[] = [];
    for await (const chunk of req) pieces.push(chunk);
    body = JSON.parse(Buffer.concat(pieces).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
  } catch { return reply(400,{error:'Invalid form.'}); }
  const cookieHeader = (value: string) => ({
    'Set-Cookie': cookie+'='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+(value ? ACCOUNT_SECONDS : 0)+(info.https ? '; Secure' : ''),
    Vary:'Cookie',
  });
  if (action === 'logout') {
    const current = guest();
    if (current && identity(current.id)) {
      Room.disconnectPlayer(current.id);
      sql.prepare('UPDATE players SET token_hash=? WHERE id=?').run(hashToken(mintToken()),current.id);
    }
    return reply(200,{ok:true},cookieHeader(''));
  }
  const handle = typeof body.handle === 'string' ? body.handle.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const reset = action === 'recover', signup = action === 'register';
  if (!signup && !reset && action !== 'login') return reply(404,{error:'Unknown action.'});
  if (!/^[a-z0-9_]{4,32}$/.test(handle)) return reply(400,{error:'Choose 4–32 letters, digits or underscores.'});
  if (password.trim().length < 15 || password.length > 128 || password.toLowerCase().includes(handle) && password.length < 20)
    return reply(400,{error:'Use a unique passphrase of 15–128 characters. Avoid your account name.'});
  if (!users.hit(handle,9) || pending >= 2 || (signup && !registrations.hit(info.ip,4))) return limited();
  const current = guest();
  if (current && identity(current.id)) return reply(409,{error:'Sign out before switching accounts.'});
  if (signup && body.adult !== true) return reply(400,{error:'Confirm your age and the terms to create an account.'});
  const existing = sql.prepare('SELECT * FROM accounts WHERE handle=?').get(handle) as unknown as Account | undefined;
  const salt = signup || reset ? randomBytes(16) : existing?.salt ?? decoy;
  pending++;
  try {
    const key = await derive(password,salt);
    if (!db.enabled || res.destroyed) return;
    const failed = () => reply(401,{error:'Account name or credentials did not match.'});
    if (signup && existing) return reply(409,{error:'Choose another account name.'});
    if (!signup) {
      if (!existing) return failed();
      const latest = sql.prepare('SELECT recovery FROM accounts WHERE player=?').get(existing.player);
      if (latest?.recovery !== existing.recovery) return failed();
      if (reset) {
        if (typeof body.code !== 'string' || !timingSafeEqual(Buffer.from(hashToken(body.code.trim())),Buffer.from(existing.recovery))) return failed();
      } else if (!timingSafeEqual(key,existing.verifier)) return failed();
    }
    if (current && guest()?.id !== current.id) return failed();
    const next = mintToken();
    const code = signup || reset ? randomBytes(24).toString('base64url') : undefined;
    let id = signup ? current?.id : existing!.player;
    if (id) Room.disconnectPlayer(id);
    sql.exec('BEGIN IMMEDIATE');
    try {
      if (!id) id = db.createPlayer(next,'')?.id;
      if (!id) throw Error('save unavailable');
      if (signup) {
        sql.prepare('INSERT INTO accounts(player,handle,salt,verifier,recovery,scope,created) VALUES(?,?,?,?,?,?,?)')
          .run(id,handle,salt,key,hashToken(code!),randomBytes(12).toString('hex'),Date.now());
      } else if (reset) {
        sql.prepare('UPDATE accounts SET salt=?, verifier=?, recovery=? WHERE player=?').run(salt,key,hashToken(code!),id);
      }
      sql.prepare('UPDATE players SET token_hash=?,last_seen=? WHERE id=?').run(hashToken(next),Date.now(),id);
      sql.exec('COMMIT');
    } catch {
      sql.exec('ROLLBACK');
      return reply(409,{error:'Unable to save. Try again or choose another name.'});
    }
    const row = db.getPlayer(id);
    reply(200,{ok:true, ...identity(id), name:row?.name, recovery:code},cookieHeader(next));
  } finally { pending--; }
}
