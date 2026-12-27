/**
 * [S6] Console-only helper: dump `city.buildings` to `server/buildings.json` for
 * the suspicion tracker. Run once from the browser console after the city has
 * built (no System, nothing registered, nothing runs on import):
 *
 *   import('/src/net/BuildingsExport.ts').then((m) => m.exportBuildings(window.game))
 *
 * The JSON is an array of [x, z, w, d, h] — centre, footprint, top height —
 * exactly the shape `parseBuildings` in server/validate.ts accepts.
 */
export function exportBuildings(game: any): number {
  const buildings: { x: number; z: number; w: number; d: number; h: number }[] =
    Array.isArray(game?.city?.buildings) ? game.city.buildings : [];
  const rows: [number, number, number, number, number][] = [];
  for (const b of buildings) {
    if (!b || ![b.x, b.z, b.w, b.d, b.h].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    if (b.w <= 0 || b.d <= 0 || b.h <= 0) continue;
    rows.push([Math.round(b.x * 100) / 100, Math.round(b.z * 100) / 100, Math.round(b.w * 100) / 100, Math.round(b.d * 100) / 100, Math.round(b.h * 100) / 100]);
  }
  const blob = new Blob([JSON.stringify(rows)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'buildings.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  // eslint-disable-next-line no-console
  console.log(`[buildings] exported ${rows.length} buildings — save as server/buildings.json`);
  return rows.length;
}
