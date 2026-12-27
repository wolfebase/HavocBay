/**
 * Stream page only, right before a reload: can the code that is on disk now be loaded at all?
 * The local model saves files in the middle of a pass, and one broken file keeps the whole page from starting
 * (2026-12-25 02:13: RoomButcher.ts with a name declared twice, a minute without the game). Walks the static imports from
 * main.ts through the dev server, which answers 500 for a file it cannot compile. Returns the first bad file, or null.
 */
const IMPORT = /(?:from|import)\s*"(\/src\/[^"]+\.ts(?:\?[^"]*)?)"/g;

export async function firstBrokenFile(limitMs = 20000): Promise<string | null> {
  const t0 = performance.now(), seen = new Set<string>(['/src/main.ts', '/src/core/Game.ts']), queue = [...seen];
  let bad: string | null = null, running = 0;
  const work = async () => {
    while (!bad && performance.now() - t0 < limitMs) {
      const url = queue.pop();
      if (!url) { if (!running) return; await new Promise((r) => setTimeout(r, 15)); continue; }
      running++;
      try {
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) bad = url;
        else for (const m of (await r.text()).matchAll(IMPORT)) if (!seen.has(m[1])) { seen.add(m[1]); queue.push(m[1]); }
      } catch { bad = url; }
      running--;
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  return bad;
}
