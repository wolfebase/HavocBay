// Offline tests, including a disposable git repository and a loopback model double. No real provider calls.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { files, consult, sourcePacket } from './context.mjs';

const dir = mkdtempSync(join(tmpdir(),'hb-contributor-'));
const tools = join(dir,'tools'), docs = join(dir,'docs');
const tasks = JSON.parse(readFileSync(new URL('../docs/tasks.json',import.meta.url)));
// A CI job or Git hook can supply repository overrides. Never let the fixture inherit a real index or worktree.
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^git_/i.test(key)));
env.GIT_CONFIG_NOSYSTEM='1';
env.GIT_CONFIG_GLOBAL=join(dir,'empty-git-config');
let requests = 0;
const service = createServer(async (req,res) => {
  requests++;
  assert.equal(req.method,'POST');
  assert.equal(req.url,'/v1/chat/completions');
  assert.equal(req.headers.authorization,undefined);
  assert.equal(req.headers.cookie,undefined);
  let data='';
  for await (const chunk of req) data+=chunk;
  const packet = JSON.parse(data);
  assert.equal(packet.messages.length,1);
  assert.ok(packet.messages[0].content.includes('SHIPPED FILE'));
  assert.ok(!data.includes('LOCAL EDIT'));
  if (packet.model === 'redirect') {
    res.writeHead(307,{Location:'/no-redirect'}); res.end(); return;
  }
  if (packet.model === 'oversized') { res.end('a'.repeat(524289)); return; }
  res.end(JSON.stringify({choices:[{message:{content:'\x1b[32mSuggested patch only'}}]}));
});
const git = (...args) => execFileSync('git',['-c','user.name=Local Test','-c','user.email=local@example.test',
  '-c','commit.gpgsign=false','-c','core.hooksPath=.git/no-hooks', ...args], {cwd:dir,env,encoding:'utf8',windowsHide:true}).trim();
const record = () => {
  git('add','--','.'); git('commit','-qm','fixture');
  return git('rev-parse','HEAD');
};
const run = async (file,...args) => {
  const p = spawn(process.execPath,[join(tools,file),...args],{cwd:dir,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let out='',err='';
  p.stdout.on('data',b=>out+=b);
  p.stderr.on('data',b=>err+=b);
  const [status] = await once(p,'close');
  return {status,out:out.trim(),err};
};
const brief = (...args) => run('brief.mjs',...args);
const validate = (...args) => run('validate-pr.mjs',...args);
try {
  mkdirSync(tools);
  mkdirSync(docs);
  for (const f of ['context.mjs','brief.mjs','validate-pr.mjs']) cpSync(new URL('./'+f,import.meta.url),join(tools,f));
  writeFileSync(join(docs,'tasks.json'),JSON.stringify(tasks));
  for (const task of tasks) {
    assert.ok(files[task.id]?.includes(task.file));
    for (const file of files[task.id]) {
      mkdirSync(join(dir,file,'..'),{recursive:true});
      writeFileSync(join(dir,file),'// SHIPPED FILE '+file);
    }
  }
  assert.deepEqual(tasks.map(t=>t.id).sort(),Object.keys(files).sort());
  git('init','-q');
  git('config','core.autocrlf','false');
  writeFileSync(join(dir,'.gitignore'),'.local/\n');
  const base=record();
  const wheel=join(dir,files.wheel[0]);
  writeFileSync(wheel,'// LOCAL EDIT');
  const listing=await brief();
  assert.ok(listing.out.includes('--local MODEL'));
  for (const t of tasks) {
    assert.equal((await brief(t.id)).out,t.brief);
    const context = sourcePacket(dir,t);
    for (const f of files[t.id]) assert.ok(context.includes('SHIPPED FILE '+f));
    assert.ok(!context.includes('LOCAL EDIT'));
  }
  const prompt=await brief('wheel','--context');
  assert.ok(prompt.out.includes('SHIPPED FILE') && !prompt.out.includes('LOCAL EDIT'));
  const saved=await brief('wheel','--file');
  assert.equal(saved.status,0);
  assert.equal(readFileSync(join(dir,saved.out),'utf8'),prompt.out);
  for (const args of [['../../bad'],['constructor','--context'],['wheel','--context','.env'],
    ['wheel','--local','http://public'],['wheel','--local','model','--port','22']])
    assert.equal((await brief(...args)).status,1);
  for (const junk of [0,99999,'1234']) assert.throws(()=>consult('x','mock',junk));
  service.listen(0,'127.0.0.1');
  await once(service,'listening');
  const port=String(service.address().port);
  const answer=await brief('wheel','--local','mock','--port',port);
  assert.equal(answer.status,0);
  assert.ok(answer.out.includes('Suggested patch only') && !answer.out.includes('\x1b'));
  for (const key of ['redirect','oversized']) assert.equal((await brief('wheel','--local',key,'--port',port)).status,1);
  assert.equal(requests,3);
  assert.equal(readFileSync(wheel,'utf8'),'// LOCAL EDIT');
  const good=record();
  assert.equal((await validate(base,good)).status,0);
  writeFileSync(join(dir,'.env.local'),'TEST=fixture');
  git('add','-f','--','.env.local');
  assert.equal((await validate(good,record())).status,1);
  const simulated=['token = "', 'x'.repeat(32),'"'].join('');
  writeFileSync(wheel,simulated);
  const bad=await validate(git('rev-parse','HEAD'),record());
  assert.equal(bad.status,1);
  assert.ok(!bad.err.includes('x'.repeat(32)));
  assert.equal((await validate('HEAD',good)).status,1);
  console.log('PASS contributor briefs, scoped source, file export, loopback model, failure handling and PR filters');
} finally {
  service.close();
  rmSync(dir,{recursive:true,force:true});
}
