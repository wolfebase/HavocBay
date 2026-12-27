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
const port = 27974;
const url = 'http://127.0.0.1:' + port;
const origin = 'https://game.example.test';
const headers = { Host:'game.example.test', Origin: origin, 'CF-Connecting-IP': '192.0.2.65', 'X-Forwarded-Proto': 'https' };
let child;
async function start() {
  child = spawn(process.execPath, ['server/main.ts'], { windowsHide: true, env: {
    ...process.env, PORT: String(port), HB_BACKUP_DIR:join(dir,'nightly'), DB_PATH: join(dir, 'test.db'), BIND_HOST: '127.0.0.1', PUBLIC_ORIGIN: origin,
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
import { randomBytes } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { request } from 'node:http';
const nonce = () => randomBytes(20).toString('base64url');
const handle='playtest';
const secret=nonce(), next=nonce();
function call(action, body, cookie='', source=origin) {
  return new Promise((resolve,reject)=>{
    const payload=JSON.stringify(body);
    const req=request(url+(action?'/api/account/'+action:'/api/session'),{method:action?'POST':'GET',
        headers:{...headers,Origin:source,Cookie:cookie,'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}},res=>{
      let data='';
      res.on('data',chunk=>data+=chunk);
      res.on('end',()=>{
        const set=res.headers['set-cookie']?.[0]??'';
        assert.equal(res.headers['cache-control'],'no-store');
        if(set) assert(set.startsWith('__Host-hb_token=') && ['Secure','HttpOnly','SameSite=Strict'].every(x=>set.includes(x)));
        resolve({status:res.statusCode,data:JSON.parse(data),cookie:set.split(';')[0]});
      });
    });
    req.on('error',reject); req.end(payload);
  });
}
try {
  await start();
  const guest=await connect('Aster');
  const initial=guest.wallet().cash;
  const packet = new ArrayBuffer(STATE_BYTES);
  writeState(new DataView(packet),0,{...newState(),x:120,y:0.2,z:-343});
  guest.ws.send(packet);
  guest.send({t:'checkpoint',x:120,z:-343,outfit:{owned:['street'],outfit:'street'}});
  guest.send({t:'cash',reason:'test',amount:15});
  await wait(120);
  const credentials={handle,password:secret,adult:true};
  assert.equal((await call('register',credentials,guest.cookie,'https://elsewhere.example')).status,403);
  const first=await call('register',credentials,guest.cookie);
  assert.equal(first.status,200);
  assert(first.data.recovery && first.cookie && first.cookie!==guest.cookie);
  await wait(100);
  assert.equal(guest.ws.readyState,WebSocket.CLOSED);
  assert.deepEqual((await call('',{},guest.cookie)).data,{});
  const device=await connect('',first.cookie);
  assert.equal(device.wallet().cash,initial+15);
  assert.equal((await call('login',{handle,password:nonce()})).status,401);
  const second=await call('login',credentials);
  assert.equal(second.status,200);
  assert(!second.data.recovery && second.cookie!==first.cookie);
  assert.deepEqual((await call('',{},first.cookie)).data,{});
  await wait(150);assert.equal(device.ws.readyState,WebSocket.CLOSED);
  const session=(await call('',{},second.cookie)).data;
  assert.equal(session.account,handle);assert.equal(session.name,'Aster');
  assert.equal(session.lastPlace.x,120);assert.equal(session.outfits.outfit,'street');
  assert(!JSON.stringify(session).includes(secret));
  assert.equal((await call('logout',{},second.cookie)).status,200);
  assert.deepEqual((await call('',{},second.cookie)).data,{});
  const reset={handle,password:next,code:first.data.recovery};
  const recovered=await call('recover',reset);
  assert.equal(recovered.status,200); assert(recovered.data.recovery!==first.data.recovery);
  assert.equal((await call('recover',reset)).status,401);
  assert.equal((await call('login',credentials)).status,401);
  await stop();
  const files=await readdir(join(dir,'nightly'));
  assert(files.some(f=>f.endsWith('.db')));
  await start();
  const ret=await call('login',{handle,password:next});
  assert.equal(ret.status,200);
  const restored=await connect('',ret.cookie);
  assert.equal(restored.wallet().cash,initial+15);assert.equal(restored.welcome.name,'Aster');
  await close(restored.ws);await stop();
  const check=new DatabaseSync(join(dir,'nightly',files.find(f=>f.endsWith('.db'))),{readOnly:true});
  assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  check.close();
  console.log('PASS account upgrade, rotation, cross-device wallet, outfit, checkpoint, logout, recovery, persistence and backup');
} finally { await stop(); await rm(dir,{recursive:true,force:true}); }
