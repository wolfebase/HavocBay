// SQLite's online backup API includes a live WAL. Never copy a running database with a file copy.
import { backup, DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, linkSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PlayerDb } from './db.ts';

function stamp(date: Date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-');
}
export async function snapshot(source: PlayerDb, directory:string, now=new Date()) {
  const sql = source.storage;
  if (!sql) throw Error('SQLite offline');
  mkdirSync(directory,{recursive:true,mode:0o700});
  chmodSync(directory,0o700);
  const file = join(directory,'havoc-'+stamp(now)+'.db');
  if (existsSync(file)) return false;
  const tmp = join(directory,'.pending-'+randomUUID()+'.db');
  source.flush();
  try {
    await backup(sql,tmp,{rate:128});
    chmodSync(tmp,0o600);
    const copy = new DatabaseSync(tmp,{readOnly:true});
    try {
      const ok = copy.prepare('PRAGMA integrity_check').all();
      if (ok.length !== 1 || ok[0].integrity_check !== 'ok') throw Error('Integrity check failed');
      for (const table of ['players','reports','accounts']) copy.prepare('SELECT 1 FROM '+table+' LIMIT 1').get();
    } finally { copy.close(); }
    linkSync(tmp,file);
  } finally {
    for(const suffix of ['', '-shm','-wal']) if(existsSync(tmp+suffix)) unlinkSync(tmp+suffix);
  }
  // Only our own dated snapshots. Neither pre-deploy backups nor other database files are pruned.
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate()-29);
  for (const name of readdirSync(directory)) {
    if (/^havoc-\d{4}-\d\d-\d\d\.db$/.test(name) && name.slice(6,16)<stamp(cutoff)) unlinkSync(join(directory,name));
  }
  return true;
}
export function startNightly(source:PlayerDb) {
  const dir = process.env.HB_BACKUP_DIR || (process.env.DB_PATH === '/data/havoc.db' ? '/data/nightly' : '');
  if (!dir) return () => {};
  let busy = false, last = '';
  const tick = async () => {
    const now = new Date();
    // At 03:00 server local time, or catch up on restart. Run once immediately on first installation.
    if (busy || last===stamp(now) || (now.getHours()<3 && existsSync(dir) && readdirSync(dir).some(f=>/^havoc-.*\.db$/.test(f)))) return;
    busy=true;
    try {
      if (await snapshot(source,dir,now)) console.log('[nightly] verified SQLite backup '+stamp(now));
      last = stamp(now);
    } finally { busy=false; }
  };
  const run = () => { void tick().catch(()=>console.error('[nightly] backup failed, retrying in 15 minutes')); };
  const clock = setInterval(run,15*60*1000); clock.unref();
  run();
  return () => clearInterval(clock);
}
