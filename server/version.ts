// HAVOC BAY build identity (live updates, tools/release-train.ps1). The release train writes <dist>/build.json
// ({ id, commit, time }) next to the built client; the same id is baked into the client as VITE_HB_BUILD. The server
// reports it on GET /api/version and in every welcome, so a phone running an older shell can offer "Update ready".
// No build.json (dev, an ad-hoc deploy): id 'dev', and clients never prompt.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STATIC_ROOT } from './static.ts';

export interface BuildInfo { id: string; commit: string; time: string }

function load(): BuildInfo {
  try {
    const j = JSON.parse(readFileSync(join(STATIC_ROOT, 'build.json'), 'utf8')) as Partial<BuildInfo>;
    const id = typeof j.id === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(j.id) ? j.id : 'dev';
    return { id, commit: typeof j.commit === 'string' ? j.commit.slice(0, 40) : '', time: typeof j.time === 'string' ? j.time.slice(0, 40) : '' };
  } catch { return { id: 'dev', commit: '', time: '' }; }
}

export const BUILD: BuildInfo = load();
