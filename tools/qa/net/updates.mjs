// A pure Node 24 regression suite for the deployed update indicator. No browser, server, timers or player data.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createContext, runInContext } from 'node:vm';
const load = name => {
  const ts = readFileSync(new URL('../../../src/net/'+name+'.ts',import.meta.url),'utf8')
    .replace(/^import .*$/gm,'').replace(/^export /gm,'').replaceAll('import.meta.env.', 'env.');
  return stripTypeScriptTypes(ts);
};
const last = load('LastPlace'), source = load('UpdateCheck'), guard = load('UpdateCheckGuard');
function setup(mobile=false) {
  const storage = new Map(), ids = new Map(), events = new Map(), redirects = [], posts = [];
  const element = () => ({
    listeners: {}, classList:{toggle(){},contains(){return false;}},
    setAttribute(){}, addEventListener(k,cb){this.listeners[k]=cb;},
    append(...children){for (const c of children) ids.set(c.id,c);},
    appendChild(c){this.append(c);},
  });
  let now=10_000, build='next', connected=true;
  const listen = (k,cb)=>events.set(k,cb);
  const game = {started:true,joinScreen:{pending:false},net:{online:true,mode:'ws',on:listen,sendJson:x=>posts.push(x)},
    chat:{isOpen:false},wanted:{level:0},missions:{run:null},player:{position:{x:3,y:.2,z:10},facing:1},
    city:{buildings:[],isWater:()=>false,heightAt:()=>0},camYaw:2};
  const store = {getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
  const context=createContext({
    env:{VITE_HB_BUILD:'running',DEV:false},IS_TOUCH:mobile,IS_MOBILE:mobile,apiBase:()=>'',
    location:{href:'https://game.test/?foo=x#here',origin:'https://game.test',search:'?foo=x',
      replace:u=>redirects.push(u),reload:()=>redirects.push('reload')},
    window:{game,addEventListener:listen}, navigator:{onLine:true},localStorage:store,sessionStorage:store,
    document:{body:element(),head:element(),addEventListener:listen,createElement:element,visibilityState:'visible'},
    performance:{now:()=>now},Date:{now:()=>now+100000000},console,URL,URLSearchParams,AbortController,
    INTERIORS:[],setTimeout:()=>1,clearTimeout(){},
    fetch: async () => ({ok:connected,headers:{get:()=> 'text/html'},json:async()=>({id:build})}),
  });
  const uc = runInContext(last+'\n'+source+'\nnew UpdateCheck(window.game)',context);
  // Run the no-import guard in a separate lexical scope, as in the browser bundle.
  runInContext('(()=>{'+guard+'; window.guard=staleReload })()',context);
  const frame = async (pass=1) => {
    now+=pass; for(let k=0;k<15;k++) uc.update();
    await new Promise(r=>setImmediate(r));
  };
  return {uc,ids,game,events,redirects,storage,posts,frame,context,
    endpoint:(b,ok=true)=>{build=b; connected=ok;}};
}

for (const mobile of [false,true]) {
  const {uc,ids,game,events,redirects,storage,posts,frame,context,endpoint}=setup(mobile);
  game.joinScreen.pending=true;
  events.get('welcome')({build:'next'});
  await frame();
  assert.equal(uc.debug().visible,false);
  game.joinScreen.pending=false;
  await frame();
  assert.ok(uc.debug().visible);
  game.hud={sheet:{isOpen:true}};
  await frame(700000);
  assert.deepEqual(redirects,[]);
  ids.get('hb-update-later').listeners.click({stopPropagation(){}});
  assert.equal(uc.debug().visible,false);
  await frame(599999);
  assert.equal(uc.debug().visible,false);
  await frame(2);
  assert.equal(uc.debug().visible,true);
  assert.equal(await uc.reloadNow('idle'),false);
  context.window.guard('preload');
  await frame();
  assert.deepEqual(redirects,[]);
  assert.equal(storage.has('hb.reload.stale'),false);
  game.chat.isOpen=true;
  await frame();
  assert.equal(uc.debug().visible,false);
  game.chat.isOpen=false;
  game.wanted.level=1;
  await frame();
  assert.equal(uc.debug().visible,false);
  game.wanted.level=0;
  await frame();
  endpoint('next',false);
  assert.equal(await uc.reloadNow('tap'),false);
  assert.deepEqual(redirects,[]);
  assert.equal(storage.has('hb.net.resume'),false);
  endpoint('next');
  await frame(15001);
  const racing = uc.reloadNow('tap');
  game.missions.run={};
  assert.equal(await racing,false);
  game.missions.run=null;
  await frame();
  assert.equal(await uc.reloadNow('tap'),true);
  assert.equal(posts.at(-1).t,'checkpoint');
  assert.equal(JSON.parse(storage.get('hb.net.resume')).x,3);
  assert.deepEqual(redirects,[mobile?'https://game.test/?foo=x&hbv=next#here':'reload']);
}
for (const kind of ['rollback','scope','water']) {
  const {uc,redirects,storage,frame,game,endpoint,events}=setup();
  events.get('welcome')({build:'next'});
  await frame();
  if(kind==='rollback') endpoint('running');
  if(kind==='scope') storage.set('hb.net.scope','new-scope');
  if(kind==='water') game.city.isWater=()=>true;
  assert.equal(await uc.reloadNow('tap'),kind==='water');
  assert.equal(redirects.length,kind==='water'?1:0);
  assert.equal(storage.has('hb.net.resume'),false);
}
console.log('PASS optional update, reminders, stale chunk, network failure, chat, chase, mission, scope, rollback, wet ground and desktop/phone resume');
