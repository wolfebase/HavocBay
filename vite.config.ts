import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function readKeep(tierFile: string): Set<string> {
  const src = fs.readFileSync(tierFile, 'utf8');
  const m = src.match(/MOBILE_KEEP\s*=\s*new Set<string>\(\[([\s\S]*?)\]\)/);
  if (!m) throw new Error('hb-mobile-game: MOBILE_KEEP not found in ' + tierFile);
  return new Set([...m[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map((x) => x[1]));
}

/** Pure text transform (exported for tests): drop non-kept addSystem lines, then imports nothing uses any more. */
export function mobileGameSource(game: string, keep: Set<string>): { code: string; dropped: number; imports: number; lazy: number } {
  const lines = game.split(/\r?\n/);
  let dropped = 0, lazy = 0;
  const out: string[] = [];
  // local identifier -> { path, exported }: the name as written in Game.ts (after `as`) and the name the module
  // actually exports (before `as`; 'default' for a default import). The lazy entry must look the class up by its
  // EXPORTED name: `m.<local>` is undefined for an aliased import, and a chunk that keeps only the default export
  // (Rollup/Rolldown dedupes named+default to one class) loses `m.<local>` too. First import wins for a duplicate
  // local name (a second module claiming it would not compile in Game.ts anyway).
  const from = new Map<string, { path: string; exported: string }>();
  const addFrom = (local: string, path: string, exported: string) => { if (local && !from.has(local)) from.set(local, { path, exported }); };
  for (const ln of lines) {
    const im = ln.match(/^import\s+\{([^}]*)\}\s+from\s+'([^']+)';/);
    if (im) for (const part of im[1].split(',')) { const p = part.trim().replace(/^type\s+/, ''); if (p) { const as = p.split(/\s+as\s+/); addFrom((as[1] ?? as[0]).trim(), im[2], as[0].trim()); } }
    const di = ln.match(/^import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:,\s*\{[^}]*\}\s*)?from\s+'([^']+)';/);
    if (di && !di[1].startsWith('*')) addFrom(di[1], di[2], 'default');
  }
  for (const ln of lines) {
    const m = ln.match(/^\s*this\.addSystem\('([A-Za-z0-9_]+)'/);
    if (m && !keep.has(m[1])) {
      const open = (ln.match(/\(/g) ?? []).length, close = (ln.match(/\)/g) ?? []).length;
      if (open === close && /;\s*(\/\/.*)?$/.test(ln)) {
        dropped++;
        // FEATURE STREAMING: `this.addSystem('X', () => new Y(this));` becomes a lazy entry the FeatureStreamer can import
        // later (one chunk per feature; nothing is downloaded at boot). Other shapes are simply dropped.
        const mk = ln.match(/^(\s*)this\.addSystem\('([A-Za-z0-9_]+)',\s*\(\)\s*=>\s*new\s+([A-Za-z0-9_$]+)\(this\)\);/);
        const imp = mk && process.env.HB_LAZY !== '0' ? from.get(mk[3]) : undefined; // HB_LAZY=0: old drop-only build (A/B); mk[3] is the local name
        if (mk && imp) { out.push(`${mk[1]}__HBF[${JSON.stringify(mk[2])}] = { i: ${lazy++}, load: () => import(${JSON.stringify(imp.path)}).then((m: any) => (g: any) => new (m.${imp.exported} ?? m.default)(g)) };`); }
        continue;
      }
    }
    if (/^\/\/ @imports\b/.test(ln)) out.push('const __HBF: Record<string, { i: number; load: () => Promise<(g: any) => any> }> = ((globalThis as any).__HB_FEATURES ??= {});');
    out.push(ln);
  }
  const isImport = (l: string) => /^import\s+(?!type\b)[^;]*from\s+'[^']+';\s*$/.test(l);
  const body = out.filter((l) => !isImport(l) && !l.includes('__HBF[')).join('\n'); // lazy entries must not keep static imports alive
  let imports = 0;
  const final = out.filter((l) => {
    if (!isImport(l)) return true;
    const spec = l.replace(/^import\s+/, '').replace(/\s+from\s+'[^']+';\s*$/, '');
    const names: string[] = [];
    const braces = spec.match(/\{([^}]*)\}/);
    if (braces) for (const part of braces[1].split(',')) { const p = part.trim().replace(/^type\s+/, ''); if (!p) continue; const as = p.split(/\s+as\s+/); names.push((as[1] ?? as[0]).trim()); }
    const rest = spec.replace(/\{[^}]*\}/, '').replace(/,/g, ' ').trim();
    const ns = rest.match(/\*\s+as\s+([A-Za-z0-9_$]+)/);
    if (ns) names.push(ns[1]); else if (rest) names.push(...rest.split(/\s+/).filter(Boolean));
    if (!names.length) return true;
    const used = names.some((n) => new RegExp('(^|[^A-Za-z0-9_$])' + n.replace(/\$/g, '\\$') + '([^A-Za-z0-9_$]|$)').test(body));
    if (!used) imports++;
    return used;
  });
  return { code: final.join('\n'), dropped, imports, lazy };
}

function mobileGame(): Plugin {
  return {
    name: 'hb-mobile-game',
    apply: 'build',
    enforce: 'pre',
    load(id) {
      const file = id.split('?')[0].replace(/\\/g, '/');
      if (!file.endsWith('/src/core/GameMobile.ts')) return null;
      const dir = path.dirname(file);
      const r = mobileGameSource(fs.readFileSync(path.join(dir, 'Game.ts'), 'utf8'), readKeep(path.join(dir, 'Tier.ts')));
      this.info?.(`mobile Game: dropped ${r.dropped} addSystem lines and ${r.imports} imports; ${r.lazy} lazy features`);
      return r.code;
    },
  };
}

export default defineConfig({ server: {host:'127.0.0.1',port:5176,strictPort:true}, build: {target:'es2022',chunkSizeWarningLimit:4000}, plugins:[mobileGame()] });
