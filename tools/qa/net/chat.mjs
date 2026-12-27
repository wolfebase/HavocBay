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
const dir = await mkdtemp(join(tmpdir(), 'havoc-chat-'));
const port = 27974;
const url = 'http://127.0.0.1:' + port;
const origin = 'https://game.example.test';
const headers = { Origin: origin, 'CF-Connecting-IP': '192.0.2.65', 'X-Forwarded-Proto': 'https' };
let child;
async function start() {
  child = spawn(process.execPath, ['server/main.ts'], { windowsHide: true, env: {
    ...process.env, HB_BACKUP_DIR:'', CHAT_FILTER: '1', WS_PER_IP: '12', JOINS_PER_MIN: '20', PORT: String(port), DB_PATH: join(dir, 'test.db'), BIND_HOST: '127.0.0.1', PUBLIC_ORIGIN: origin,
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
const sessions=[];
async function connect(name, cookie) {
  const ws = new WebSocket(url.replace('http', 'ws') + '/ws', { headers: { ...headers, Cookie: cookie || '' } });
  sessions.push(ws);
  let set = '';
  const inbox = [];
  ws.on('upgrade', res => { set = res.headers['set-cookie'][0]; });
  ws.on('message', (data, binary) => { if (!binary) inbox.push(JSON.parse(String(data))); });
  await once(ws, 'open');
  const send = m => ws.send(JSON.stringify(m));
  send({ t: 'hello', v: 1, name, adult: true });
  for (let i = 0; i < 100 && !inbox.some(m => m.t === 'wallet'); i++) await wait(20);
  const welcome = inbox.find(m => m.t === 'welcome');
  assert.ok(welcome && !('token' in welcome));
  assert.ok(set.startsWith('__Host-hb_token=') && ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict'].every(v => set.includes(v)));
  return { ws, send, cookie: set.split(';')[0], welcome, inbox, wallet: () => inbox.filter(m => m.t === 'wallet').at(-1) };
}
async function close(ws) {
  const done = once(ws, 'close'); ws.close(); await done;
}

import { DatabaseSync } from 'node:sqlite';
function place(c,x) {
  const data = new ArrayBuffer(STATE_BYTES);
  writeState(new DataView(data),0,{...newState(),x,y:1,z:10});
  c.ws.send(data);
}
async function post(c,ch,text,opts={}) {
  c.send({t:'chat',ch,text,...opts});
  await wait(100);
}
const seen = (c,s) => c.inbox.some(m => m.t==='chat' && m.text===s);
const notices = c => c.inbox.filter(m => m.t==='sys').map(m=>m.text).join(' ');
try {
  await start();
  const a=await connect('Seabird');
  const b=await connect('Bay Driver');
  const d=await connect('Moderator');
  assert.notEqual(d.welcome.name,'Moderator');
  place(a,0); place(b,3); place(d,710);
  await wait(80);
  await post(a,'unknown','check channel first');
  assert(!seen(b,'check channel first') && /Unknown audience/.test(notices(a)));
  await post(a,'global','hi from the bridge');
  assert(seen(b,'hi from the bridge') && seen(d,'hi from the bridge'));
  await post(a,'near','just down the road');
  assert(seen(b,'just down the road') && !seen(d,'just down the road'));
  await post(a,'dm','private one',{to:b.welcome.id,targetName:b.welcome.name});
  assert(seen(b,'private one') && !seen(d,'private one'));
  assert(a.inbox.some(m=>m.toName==='Bay Driver' && m.ch==='dm'));
  await post(b,'global','client side '+String.fromCharCode(0x202e)+'text');
  assert(seen(a,'client side text'));
  a.send({t:'party',op:'invite',id:b.welcome.id});
  await wait(100);
  b.send({t:'party',op:'accept',id:a.welcome.id});
  await wait(100);
  await post(b,'party','team signal');
  assert(seen(a,'team signal') && seen(b,'team signal') && !seen(d,'team signal'));
  await post(b,'zone','district signal');
  assert(seen(a,'district signal') && !seen(d,'district signal'));
  b.send({t:'party',op:'invite',id:d.welcome.id});
  await wait(100);
  d.send({t:'party',op:'accept',id:b.welcome.id});
  await wait(100);
  assert(d.inbox.some(m=>m.t==='partyState' && m.members.length===3));
  await post(d,'global','test fuck here');
  assert(!seen(a,'test fuck here') && a.inbox.some(m=>m.t==='chat' && m.text.includes('****')));
  await post(d,'dm','www.example.com',{to:a.welcome.id});
  await post(d,'party','send nudes');
  await post(d,'zone','kill your'+String.fromCharCode(0x200b)+'self');
  assert(!seen(a,'www.example.com'));
  assert.match(notices(d),/10 minutes after repeated/);
  await close(d.ws);
  const muted=await connect('Return',d.cookie);
  await post(muted,'global','back already');
  assert.match(notices(muted),/Chat paused/);
  assert(!seen(a,'back already'));
  b.send({t:'report',id:a.welcome.id,reason:'spam',ctx:['forged transcript']});
  await wait(130);
  assert.match(notices(b),/Report received/);
  const db=new DatabaseSync(join(dir,'test.db'),{readOnly:true});
  const row=db.prepare('SELECT reason,ctx FROM reports').get();
  assert.equal(row.reason,'spam');
  assert.match(row.ctx,/private one/);
  assert.doesNotMatch(row.ctx,/forged|client side|test [*]+/);
  db.close();
  b.send({t:'block',id:a.welcome.id,on:true});
  await wait(120);
  await post(b,'global','safe distance');
  assert(!seen(a,'safe distance') && seen(muted,'safe distance'));
  await close(b.ws);
  const back=await connect('NewName',b.cookie);
  await post(back,'global','new name still blocked');
  assert(!seen(a,'new name still blocked') && seen(muted,'new name still blocked'));
  await post(a,'dm','dm after block',{to:back.welcome.id});
  assert(!seen(back,'dm after block'));
  await close(a.ws);
  const replacement=await connect('Fresh');
  assert.equal(a.welcome.id,replacement.welcome.id);
  await post(replacement,'global','fresh greeting');
  assert(seen(back,'fresh greeting'));
  console.log('PASS city, 35 m nearby, 600 m district, party, private messages, masking, timeout across reconnect, trusted report evidence, persistent and recycled-ID blocks');
} finally {
  for (const s of sessions) if(s.readyState===1) s.terminate();
  await stop();
  await rm(dir,{recursive:true,force:true});
}
