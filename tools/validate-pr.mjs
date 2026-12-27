// Run THIS file from the trusted base checkout, never import anything from a proposed branch.
// Compare committed blobs only. GitHub Actions supplies both immutable SHAs.
import { execFileSync } from 'node:child_process';

const sha = /^[a-f0-9]{40}$/;
const git = (...args) => execFileSync('git', ['--no-replace-objects',...args], {
  windowsHide:true, timeout:15000, maxBuffer:10*1024*1024, stdio:['ignore','pipe','ignore'],
  env:{...process.env,GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},
});
const secret = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:github_pat_|gh[pousr]_|sk-(?:proj-)?)[A-Za-z0-9_-]{24,}|\bAKIA[A-Z0-9]{16}\b|(?:password|api[_-]?key|secret|token)\s*[:=]\s*["'][\w./+=-]{24,}/i;
const blocked = /(?:^|\/)(?:\.env(?:\..*)?|\.git(?:modules|config)?|\.npmrc|\.netrc|\.ssh|\.local|\.codex|\.claude|node_modules|dist|coverage|id_(?:rsa|ed25519)|[^/]*\.(?:pem|pfx|p12|key|db(?:-wal|-shm)?|sqlite3?|har|log|exe|dll|com|bat|cmd|ps1|sh))$/i;
const sensitive = /^(?:\.github\/|tools\/|server\/|src\/net\/|package(?:-lock)?\.json|.*\.config\.|.*(?:AGENTS|CLAUDE|SECURITY|CONTRIBUTING)\.md|public\/legal\/|public\/assets\/)/i;
const media = /^public\/(?:assets|icons)\/.+\.(?:glb|bin|png|jpg|hdr|ogg|wav|mp3|flac|webp)$/i;
function check(base, head) {
  if (!sha.test(base) || !sha.test(head)) throw Error('Supply two reviewed 40-character commit IDs.');
  const records = git('diff','--no-ext-diff','--no-textconv','--no-renames','--raw','--no-abbrev','-z',base,head,'--').toString().split('\0');
  let count = 0, special = 0, size = 0;
  for (let i = 0; i < records.length-1; i += 2) {
    const [,mode,,oid,status] = records[i].split(' ');
    const path = records[i+1];
    count++;
    if (sensitive.test(path)) special++;
    if (status === 'D') continue;
    if (mode !== '100644' || !sha.test(oid)) throw Error('Only regular, non-executable files are accepted.');
    if (/[\\:\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069\ufffd]/.test(path) ||
        path.split('/').some(part => blocked.test(part) || /[. ]$/.test(part)))
      throw Error('Unsafe path, private data or build output. Review the file list.');
    const bytes = Number(git('cat-file','-s',oid).toString().trim());
    size += bytes;
    if (!Number.isSafeInteger(bytes) || bytes > 8*1024*1024 || size > 40*1024*1024)
      throw Error('This exceeds the small-contribution budget. Discuss asset or bulk imports with a maintainer.');
    const data = git('cat-file','blob',oid);
    if (!media.test(path) && data.includes(0)) throw Error('Unexpected binary content. Review the patch.');
    if (secret.test(data.toString('latin1'))) throw Error('Possible credential. Review privately and rotate anything exposed.');
  }
  console.log('Checked '+count+' changed paths. Review the entire patch before merging.');
  if (special) console.log('Manual review needed for '+special+' sensitive paths, including tooling, network, policy or assets.');
}
try { check(process.argv[2],process.argv[3]); }
catch (error) {
  console.error(error.status === undefined && !error.code ? error.message : 'Unable to inspect the two commits. Check the Git history.');
  process.exitCode = 1;
}
