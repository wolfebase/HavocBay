import type { City } from '../world/City';
import { desertMask, farmMask } from '../world/RuralLayout';

/** Whole-world map layers shared by the HUD minimap, the BigMap and the phone: a coarse land/water/hillshade canvas
 *  baked once, a baked road canvas for the minimap, and vector helpers for roads + POIs. World coords in metres. */
export const MAP_HALF = 1700;
/** Southern edge: covers Isla Fortuna (z up to ~2140). Map rect = x/z in [-MAP_HALF, MAP_HALF] by z in [-MAP_HALF, MAP_Z1]. */
export const MAP_Z1 = 2200;
export const MAP_H = MAP_HALF + MAP_Z1;
const CELL = 6; // m per terrain pixel
const RCELL = 3; // m per road pixel

type RGB = [number, number, number];
const STOPS: [number, RGB][] = [
  [0, [118, 142, 98]], [18, [96, 126, 82]], [60, [72, 106, 66]], [120, [56, 84, 58]],
  [170, [104, 100, 92]], [225, [150, 146, 140]], [262, [236, 241, 247]],
];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function ramp(h: number): RGB {
  if (h <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) {
    if (h <= STOPS[i][0]) {
      const [h0, c0] = STOPS[i - 1], [h1, c1] = STOPS[i], t = (h - h0) / (h1 - h0);
      return [lerp(c0[0], c1[0], t), lerp(c0[1], c1[1], t), lerp(c0[2], c1[2], t)];
    }
  }
  return STOPS[STOPS.length - 1][1];
}

export interface MapLayers { terrain: HTMLCanvasElement; roads: HTMLCanvasElement }
let cached: MapLayers | null = null;

export function getMapLayers(city: City): MapLayers {
  if (cached) return cached;
  const N = Math.round((MAP_HALF * 2) / CELL), NZ = Math.round(MAP_H / CELL);
  const terrain = document.createElement('canvas');
  terrain.width = N; terrain.height = NZ;
  const tc = terrain.getContext('2d')!;
  const img = tc.createImageData(N, NZ);
  const H = new Float32Array(N * NZ), W = new Uint8Array(N * NZ); // height, water flag (1 sea, 2 lake)
  for (let j = 0; j < NZ; j++) {
    const z = -MAP_HALF + (j + 0.5) * CELL;
    for (let i = 0; i < N; i++) {
      const x = -MAP_HALF + (i + 0.5) * CELL;
      const k = j * N + i;
      let h = 0;
      try { h = city.heightAt(x, z); } catch { h = 0; }
      H[k] = h;
      if (city.isWater(x, z)) { const wl = city.waterLevel(x, z); W[k] = wl !== null && wl > 5 ? 2 : 1; }
      else if (h < -0.35) W[k] = 1; // seabed the sea test missed (island shelf, bridge corridor)
    }
  }
  // Sea depth from distance-to-land (chamfer transform), so the gradient is continuous across every data-source boundary.
  const DIST = new Float32Array(N * NZ);
  for (let k = 0; k < DIST.length; k++) DIST[k] = W[k] ? 1e6 : 0;
  for (let j = 0; j < NZ; j++) for (let i = 0; i < N; i++) {
    const k = j * N + i; let v = DIST[k]; if (!v) continue;
    if (i > 0) v = Math.min(v, DIST[k - 1] + 1);
    if (j > 0) { v = Math.min(v, DIST[k - N] + 1); if (i > 0) v = Math.min(v, DIST[k - N - 1] + 1.414); if (i < N - 1) v = Math.min(v, DIST[k - N + 1] + 1.414); }
    DIST[k] = v;
  }
  for (let j = NZ - 1; j >= 0; j--) for (let i = N - 1; i >= 0; i--) {
    const k = j * N + i; let v = DIST[k]; if (!v) continue;
    if (i < N - 1) v = Math.min(v, DIST[k + 1] + 1);
    if (j < NZ - 1) { v = Math.min(v, DIST[k + N] + 1); if (i < N - 1) v = Math.min(v, DIST[k + N + 1] + 1.414); if (i > 0) v = Math.min(v, DIST[k + N - 1] + 1.414); }
    DIST[k] = v;
  }
  const d = img.data;
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < N; i++) {
      const k = j * N + i, p = k * 4;
      let r: number, g: number, b: number;
      const nb = (di: number, dj: number) => { const ii = i + di, jj = j + dj; return ii < 0 || jj < 0 || ii >= N || jj >= NZ ? k : jj * N + ii; };
      const shore = W[nb(1, 0)] !== W[k] || W[nb(-1, 0)] !== W[k] || W[nb(0, 1)] !== W[k] || W[nb(0, -1)] !== W[k];
      if (W[k]) {
        if (W[k] === 2) [r, g, b] = [36, 98, 138];
        else { const t0 = Math.min(1, (DIST[k] * CELL) / 700), t = t0 * t0 * (3 - 2 * t0); r = lerp(40, 10, t); g = lerp(112, 48, t); b = lerp(150, 78, t); } // shallow -> deep (#0a304e)
        if (shore) { r += 40; g += 50; b += 45; }
      } else {
        const h = H[k];
        const x = -MAP_HALF + (i + 0.5) * CELL, z = -MAP_HALF + (j + 0.5) * CELL;
        [r, g, b] = ramp(h);
        const des = desertMask(x, z), farm = farmMask(x, z);
        if (h < 120) {
          if (des > 0.01) { r = lerp(r, 204, des * 0.85); g = lerp(g, 170, des * 0.85); b = lerp(b, 118, des * 0.85); }
          if (farm > 0.01) { r = lerp(r, 150, farm * 0.55); g = lerp(g, 156, farm * 0.55); b = lerp(b, 84, farm * 0.55); }
        }
        if (shore && h < 4) { r = lerp(r, 214, 0.7); g = lerp(g, 200, 0.7); b = lerp(b, 160, 0.7); }
        // hillshade: light from the north-west
        const dx = H[nb(1, 0)] - H[nb(-1, 0)], dz = H[nb(0, 1)] - H[nb(0, -1)];
        const sh = Math.max(-0.45, Math.min(0.45, (-(dx + dz) / (2 * CELL)) * 0.9));
        const f = 1 + sh;
        r *= f; g *= f; b *= f;
      }
      d[p] = r; d[p + 1] = g; d[p + 2] = b; d[p + 3] = 255;
    }
  }
  tc.putImageData(img, 0, 0);

  const RN = Math.round((MAP_HALF * 2) / RCELL);
  const roads = document.createElement('canvas');
  roads.width = RN; roads.height = Math.round(MAP_H / RCELL);
  const rc = roads.getContext('2d')!;
  rc.setTransform(1 / RCELL, 0, 0, 1 / RCELL, MAP_HALF / RCELL, MAP_HALF / RCELL);
  drawRoads(rc, city.rural?.roads ?? [], 2.2 * RCELL / 3, 6);
  drawSites(rc, city, 2.2 * RCELL / 3);
  cached = { terrain, roads };
  return cached;
}

/** Vector roads in WORLD coords (caller sets the transform). minW = minimum drawn width (world m); minStep = point decimation (m). */
export function drawRoads(c: CanvasRenderingContext2D, roads: { name?: string; kind: string; width: number; pts: number[][] }[], minW: number, minStep: number) {
  const pass = (kinds: string[], style: (r: { kind: string; width: number }) => [string, number, number[]], bridgeOnly = false) => {
    for (const r of roads) {
      if (!kinds.includes(r.kind)) continue;
      if (bridgeOnly && !/bridge/i.test(r.name ?? '')) continue;
      const [col, w, dash] = style(r);
      c.strokeStyle = col; c.lineWidth = Math.max(minW, w); c.setLineDash(dash); c.lineCap = dash.length ? 'butt' : 'round'; c.lineJoin = 'round';
      c.beginPath();
      let lx = 1e9, lz = 1e9;
      for (let i = 0; i < r.pts.length; i++) {
        const [x, , z] = r.pts[i];
        if (i && i < r.pts.length - 1 && Math.hypot(x - lx, z - lz) < minStep) continue;
        if (i === 0) c.moveTo(x, z); else c.lineTo(x, z);
        lx = x; lz = z;
      }
      c.stroke();
    }
    c.setLineDash([]);
  };
  // casings, then fills, then centre lines
  pass(['highway', 'road', 'mountain', 'street'], (r) => ['rgba(20,24,30,.8)', r.width + minW * 0.8, []]);
  pass(['highway', 'road'], (r) => ['#c9d2dc', r.width + minW * 2.6, []], true); // bridge deck rim
  pass(['dirt'], (r) => ['#7a5c38', Math.max(r.width * 0.5, minW), [minW * 5, minW * 3]]);
  pass(['street', 'road'], (r) => ['#d8dce2', r.width, []]);
  pass(['mountain'], (r) => ['#e3cf9a', r.width, []]);
  pass(['highway'], (r) => ['#f0d77a', r.width, []]);
  pass(['highway'], (r) => ['rgba(60,50,20,.75)', Math.max(minW * 0.35, 0.8), [minW * 6, minW * 4]]);
}

/** Deep-sea colour = canvas background outside the bake. */
export const SEA_DEEP = '#0a304e';
export const POI_STYLE: Record<string, [string, string]> = {
  bridge: ['═', '#e8eef5'], island: ['◉', '#ffffff'], harbour: ['⚓', '#7ad6ff'], resort: ['H', '#ffd1f0'], beachclub: ['♪', '#ff9ad9'], fort: ['▣', '#d9c9a8'],
  radar: ['◎', '#9fe8ff'], airstrip: ['✈', '#ffffff'], beach: ['☀', '#ffe27a'],
  lookout: ['▲', '#ffffff'], mast: ['╪', '#c9d6e4'], lake: ['≈', '#8fd0ff'], dam: ['▬', '#d0d4da'], quarry: ['◆', '#e69a5a'],
  jump: ['⤴', '#ff7ad9'], village: ['⌂', '#ffe27a'], gas: ['⛽︎', '#ff8a4a'], diner: ['★', '#ffd45a'], turbines: ['✢', '#9ff0c8'],
  lighthouse: ['✦', '#fff2a0'], farm: ['❀', '#c8e66a'], vineyard: ['❦', '#c58aff'], forest: ['♣', '#7ad18a'],
};

/** Phone / search destination list: outskirts POIs (junctions excluded). */
export function outskirtsPois(city: City): { name: string; x: number; z: number; kind: string }[] {
  return (city.rural?.pois ?? []).filter((p) => p.kind !== 'junction');
}

/** Airstrip runway rectangles (world coords; caller sets the transform). */
export function drawSites(c: CanvasRenderingContext2D, city: City, minW: number) {
  for (const a of city.rural?.airstrips ?? []) {
    c.save();
    c.translate(a.x, a.z);
    c.rotate(Math.PI / 2 - a.yaw);
    const w = Math.max(a.width, minW * 3.2);
    c.fillStyle = 'rgba(16,18,22,.9)'; c.fillRect(-a.len / 2 - minW, -w / 2 - minW, a.len + 2 * minW, w + 2 * minW);
    c.fillStyle = '#5a5f68'; c.fillRect(-a.len / 2, -w / 2, a.len, w);
    c.strokeStyle = '#f2f2f2'; c.lineWidth = Math.max(minW * 0.35, 0.8); c.setLineDash([a.len * 0.04, a.len * 0.03]);
    c.beginPath(); c.moveTo(-a.len / 2 + a.len * 0.06, 0); c.lineTo(a.len / 2 - a.len * 0.06, 0); c.stroke();
    c.restore();
  }
}
