/**
 * Stream page only, last step before a reload: empty the whole object graph of the game.
 * The OBS browser keeps the old document alive for up to 9 minutes after a reload (seen with full collections finishing in
 * between), and through its window every system, mesh and cache: ~1.4 GB. Walking everything reachable from `roots` and
 * clearing each array, map, set and field leaves only empty shells for whatever holds that window.
 * Runs under the cover of public/stream.html; `budgetMs` caps it.
 */
export function dismantle(roots: unknown[], budgetMs = 4000) {
  const t0 = performance.now(), seen = new Set<object>([Math, JSON, Reflect, Intl, WebAssembly, Atomics, console]), stack: object[] = [];
  const add = (v: unknown) => {
    if (typeof v !== 'object' || v === null || seen.has(v) || v === window || v === window.top || v instanceof Node) return;
    seen.add(v); stack.push(v);
  };
  for (const r of roots) add(r);
  let n = 0;
  while (stack.length) {
    if ((++n & 4095) === 0 && performance.now() - t0 > budgetMs) break;
    const o = stack.pop() as any;
    try {
      if (ArrayBuffer.isView(o) || o instanceof ArrayBuffer) continue;
      if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) add(o[i]); o.length = 0; continue; }
      if (o instanceof Map) { for (const [k, v] of o) { add(k); add(v); } o.clear(); } else if (o instanceof Set) { for (const v of o) add(v); o.clear(); }
      for (const k of Object.getOwnPropertyNames(o)) {
        const d = Object.getOwnPropertyDescriptor(o, k);
        if (!d || !('value' in d)) continue;
        const v = d.value, t = typeof v;
        if (t !== 'object' && t !== 'function' && t !== 'string') continue;
        add(v);
        if (d.writable) o[k] = null; else if (d.configurable) delete o[k];
      }
    } catch { /* frozen or exotic: leave it */ }
  }
  return { objects: n, left: stack.length, ms: Math.round(performance.now() - t0) };
}
