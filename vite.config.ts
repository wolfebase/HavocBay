import { defineConfig, type Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

function readKeep(tierFile: string): Set<string> {
  const src = fs.readFileSync(tierFile, 'utf8');
  const m = src.match(/MOBILE_KEEP\s*=\s*new Set<string>\(\[([\s\S]*?)\]\)/);
  if (!m) throw new Error('hb-mobile-game: MOBILE_KEEP not found in ' + tierFile);
  return new Set([...m[1].matchAll(/'([A-Za-z0-9_]+)'/g)].map((x) => x[1]));
}

import { CENSUS } from './src/core/featureCensus';
import { isScenery } from './src/core/StreamScenery';

// Only side activities proven safe to tear down may leave the desktop startup graph. Scenery,
// global systems, large venues, unmeasured work and nonstandard registrations remain eager.
function streamOnDesktop(name: string): boolean {
  const c = CENSUS.features[name];
  return !!c?.clean && c.c === 'anchored' && !!c.a && !isScenery(name) && c.a[2] <= 250
    && (c.heap ?? 0) <= 25 && (c.rend ?? 0) <= 250;
}

/** Pure text transform (exported for tests): drop non-kept addSystem lines, then imports nothing uses any more. */
export function mobileGameSource(game: string, keep: Set<string>, desktop = false, onLazy?: (name: string, source: string) => void): { code: string; dropped: number; imports: number; lazy: number } {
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
    if (m && !keep.has(m[1]) && (!desktop || streamOnDesktop(m[1]))) {
      const open = (ln.match(/\(/g) ?? []).length, close = (ln.match(/\)/g) ?? []).length;
      if (open === close && /;\s*(\/\/.*)?$/.test(ln)) {
        dropped++;
        // FEATURE STREAMING: `this.addSystem('X', () => new Y(this));` becomes a lazy entry the FeatureStreamer can import
        // later (one chunk per feature; nothing is downloaded at boot). Other shapes are simply dropped.
        const mk = ln.match(/^(\s*)this\.addSystem\('([A-Za-z0-9_]+)',\s*\(\)\s*=>\s*new\s+([A-Za-z0-9_$]+)\(this\)\);/);
        const imp = mk && process.env.HB_LAZY !== '0' ? from.get(mk[3]) : undefined; // HB_LAZY=0: old drop-only build (A/B); mk[3] is the local name
        if (desktop && (!mk || !imp)) { dropped--; out.push(ln); continue; }
        if (mk && imp) onLazy?.(mk[2], imp.path);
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
  // Phone census tools can import every feature individually. Without an explicit split this
  // also forces desktop to request a thousand tiny scripts for the systems it always runs.
  const eager = new Set<string>();
  const shared = new Set<string>();
  const districts = new Map<string, string>();
  const sites = new Map<string, string>();
  return {
    name: 'hb-mobile-game',
    apply: 'build',
    enforce: 'pre',
    config() {
      if (process.env.HB_EAGER_CHUNKS === '0') return;
      return { build: { rolldownOptions: { output: { codeSplitting: { groups: [
        { name: 'three', test: /[\\/]node_modules[\\/]three[\\/]build[\\/]/, includeDependenciesRecursively: false },
        { name: 'engine', test: (id: string) => shared.has(id), includeDependenciesRecursively: false },
        { name: 'city', test: (id: string) => eager.has(id), includeDependenciesRecursively: false, maxSize: 1_600_000 },
        { name: (id: string) => districts.get(id)!, test: (id: string) => districts.has(id), includeDependenciesRecursively: false, maxSize: 300_000 },
      ] } } } } };
    },
    buildEnd(error) {
      if (error || process.env.HB_EAGER_CHUNKS === '0') return;
      eager.clear(); shared.clear(); districts.clear();
      const ids = [...this.getModuleIds()];
      const phone = new Set<string>();
      const shell = new Set<string>();
      const walk = (id: string, seen: Set<string>) => {
        if (seen.has(id)) return;
        seen.add(id);
        for (const child of this.getModuleInfo(id)?.importedIds ?? []) walk(child, seen);
      };
      for (const id of ids) {
        const file = id.replace(/\\/g, '/');
        if (file.endsWith('/src/core/Game.ts')) walk(id, eager);
        if (file.endsWith('/src/core/GameMobile.ts')) walk(id, phone);
        if (file.endsWith('/src/entry.ts') || file.endsWith('/src/main.ts')) walk(id, shell);
      }
      for (const id of eager) {
        const file = id.replace(/\\/g, '/');
        if (!file.includes('/src/') || !file.endsWith('.ts') || shell.has(id) || file.endsWith('/src/core/Game.ts')) { eager.delete(id); continue; }
        if (phone.has(id)) { eager.delete(id); shared.add(id); continue; }
        // Mobile can fetch the same scenery in small, geographically local batches.
        const site = sites.get(file);
        if (site) { eager.delete(id); districts.set(id, site); }
      }
      // A helper used by a lazy mobile activity must never pull a city-wide desktop bundle.
      for (const id of ids) if (sites.has(id.replace(/\\/g, '/'))) walk(id, phone);
      for (const id of phone) eager.delete(id);
    },
    load(id) {
      const file = id.split('?')[0].replace(/\\/g, '/');
      const desktop = file.endsWith('/src/core/Game.ts');
      if (!desktop && !file.endsWith('/src/core/GameMobile.ts')) return null;
      if (desktop && (process.env.HB_LAZY === '0' || process.env.HB_DESKTOP_LAZY === '0')) return null;
      const dir = path.dirname(file);
      const r = mobileGameSource(fs.readFileSync(path.join(dir, 'Game.ts'), 'utf8'), readKeep(path.join(dir, 'Tier.ts')), desktop, (name, source) => {
        if (desktop) return;
        const c = CENSUS.features[name];
        if (c?.clean && c.c === 'anchored' && c.a) {
          sites.set(path.resolve(dir, source + '.ts').replace(/\\/g, '/'), `district-${Math.floor(c.a[0] / 320)}-${Math.floor(c.a[1] / 320)}`);
        }
      });
      this.info?.(`${desktop ? 'desktop' : 'mobile'} Game: dropped ${r.dropped} addSystem lines and ${r.imports} imports; ${r.lazy} lazy features`);
      return r.code;
    },
  };
}

export default defineConfig({ server: {host:'127.0.0.1',port:5176,strictPort:true}, build: {target:'es2022',chunkSizeWarningLimit:4000}, plugins:[mobileGame()] });
