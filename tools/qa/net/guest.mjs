// Integration checks against an isolated, loopback-only server with a throwaway database.
// Run from the repo root with Node 24. No accounts, production traffic or installed browser required.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { newState, writeState, STATE_BYTES } from '../../../src/net/protocol.ts';
const WebSocket = createRequire(new URL('../../../server/package.json', import.meta.url))('ws');
const dir = await mkdtemp(join(tmpdir(), 'havoc-guest-'));
const port = 27973;
const url = 'http://127.0.0.1:' + port;
const origin = 'https://game.example.test';
const headers = { Origin: origin, 'CF-Connecting-IP': '192.0.2.65', 'X-Forwarded-Proto': 'https' };
let child;
async function start() {
  child = spawn(process.execPath, ['server/main.ts'], { windowsHide: true, env: {
    ...process.env, HB_BACKUP_DIR:'', PORT: String(port), DB_PATH: join(dir, 'test.db'), BIND_HOST: '127.0.0.1', PUBLIC_ORIGIN: origin,
  }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('server startup timeout')), 6000);
    child.once('exit', () => { clearTimeout(timer); reject(Error('server exited')); });
    child.stdout.on('data', b => {
      if (String(b).includes('HAVOC BAY listening')) { clearTimeout(timer); resolve(); }
    });
  });
}
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const done = once(child, 'exit');
  child.kill(); await done;
}
async function connect(name, cookie, token) {
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws', { headers: { ...headers, Cookie: cookie || '' } });
  let set = '';
  const inbox = [];
  ws.on('upgrade', res => { set = res.headers['set-cookie'][0]; });
  ws.on('message', (data, binary) => { if (!binary) inbox.push(JSON.parse(String(data))); });
  await once(ws, 'open');
  const send = m => ws.send(JSON.stringify(m));
  send({ t: 'hello', v: 1, name, token, adult: true });
  for (let i = 0; i < 100 && !inbox.some(m => m.t === 'wallet'); i++) await wait(20);
  const welcome = inbox.find(m => m.t === 'welcome');
  assert.ok(welcome && !('token' in welcome));
  assert.ok(set.startsWith('__Host-hb_token=') && ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict'].every(v => set.includes(v)));
  return { ws, send, cookie: set.split(';')[0], welcome, inbox, wallet: () => inbox.filter(m => m.t === 'wallet').at(-1) };
}
async function close(ws) {
  const done = once(ws, 'close'); ws.close(); await done;
}
try {
  await start();
  const a = await connect('Sable');
  assert.equal(a.welcome.returning, false);
  const initial = a.wallet().cash;
  const packet = new ArrayBuffer(STATE_BYTES);
  writeState(new DataView(packet), 0, { ...newState(), x: 120, y: 0.2, z: -343 });
  a.ws.send(packet);
  a.send({ t: 'checkpoint', x: 120, z: -343, camYaw: 1.5 });
  a.send({ t: 'checkpoint', x: -450, z: -160, camYaw: 0 });
  a.send({ t: 'cash', reason: 'test', amount: 15 });
  a.send({ t: 'cash', reason: 'test', amount: 999999 });
  const b = await connect('Juniper', '', a.cookie.split('=')[1]);
  assert.equal(b.welcome.returning, false);
  assert.ok(a.cookie !== b.cookie && !b.welcome.lastPlace && b.welcome.players.some(p => p.name === 'Sable'));
  assert.equal(b.wallet().cash, initial);
  await close(b.ws); await close(a.ws);
  // On Windows child.kill() terminates immediately. Wait for the server's close handler to flush SQLite.
  for (let n = 0; n < 100; n++) {
    const health = await (await fetch(url + '/healthz')).json();
    if (health.players === 0) break;
    await wait(20);
  }
  await stop(); await start();
  const result = await fetch(url + '/api/session', { headers: { ...headers, Cookie: a.cookie } });
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const profile = await result.json();
  assert.equal(profile.name, 'Sable');
  assert.equal(profile.lastPlace.camYaw, 1.5);
  assert.deepEqual(await (await fetch(url + '/api/session', { headers })).json(), {});
  const back = await connect('', a.cookie);
  assert.equal(back.welcome.name, 'Sable');
  assert.equal(back.welcome.returning, true);
  assert.equal(back.welcome.lastPlace.x, 120);
  assert.equal(back.wallet().cash, initial + 15);
  const replacement = await connect('Sable', back.cookie);
  await wait(150);
  assert.equal(back.ws.readyState, WebSocket.CLOSED);
  assert.ok(back.inbox.some(m => m.t === 'kick' && m.reason === 'replaced'));
  await close(replacement.ws);
  console.log('PASS: protected cookie, isolated guests, checkpoint, wallet caps, restart and tab replacement');
} finally {
  await stop();
  await rm(dir, { recursive: true, force: true });
}
