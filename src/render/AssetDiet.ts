// S473 [M3] Asset Diet: no 200 MB download before you can play.
// Mobile tier only (src/core/Tier.ts calls applyAssetDiet() at module load, before any system constructor runs).
// One URL policy is enforced at every door a file can come through: the Assets singleton, THREE.FileLoader (GLTF,
// HDR, binary), THREE.ImageLoader (every TextureLoader) and window.fetch (audio). Every asset load in the game keeps its
// procedural fallback, so a refused file is safe: models and HDRs fail (the caller falls back), detail maps get a tiny
// neutral placeholder, colour textures are allowed but capped (anisotropy 1), and only a short list of sounds is fetched.
// Must NOT import Tier (cycle).
import * as THREE from 'three';
import { Assets } from './Assets';
import type { Game, System } from '../core/Game';

type Verdict = 'allow' | 'deny' | 'flat' | 'grey';
type Kind = 'model' | 'texture' | 'hdr' | 'audio' | 'other';

const stats = {
  allowed: { model: 0, texture: 0, hdr: 0, audio: 0, other: 0 } as Record<Kind, number>,
  denied: { model: 0, texture: 0, hdr: 0, audio: 0, other: 0 } as Record<Kind, number>,
  deniedUrls: [] as string[],
  shrunk: 0,
};
const MAX_TEX = 1024;
let applied = false;

const DETAIL = /(_nor|normal|_rough|_disp|_ao[._]|_arm|_spec|_height|_bump|_metal|_mask|_opacity|nor_gl|nor_dx)/i;
const NORMAL = /(_nor|normal|nor_gl|nor_dx|_bump)/i;
/** GLB / GLTF folders a phone may download (characters for people, vehicles, weapons, a few small props). */
const MODEL_OK = /assets\/(characters|vehicles|weapons|models)\//;
/** Sounds: small one-shots (UI, impacts, generated SFX) and the core loops the AudioEngine needs for cars and guns. */
const AUDIO_OK = /assets\/audio\/(generated|kenney-ui-audio|kenney-impact-sounds|kenney-interface-sounds|kenney-digital-audio|kenney-sci-fi-sounds\/explosionCrunch|oga\/(vehicle|impacts|weapons\/(pistol|magnum|gunshot_small|shotty|explosion)|engine\/engine_loop_|ambience\/traffic_road|sfx\/(crush|coin_pickup)))/;
let audioKeep: RegExp | null = null;

function clean(url: string): string {
  try { return decodeURIComponent(new URL(url, location.href).pathname); } catch { return url; }
}

function kindOf(u: string): Kind {
  if (/\.(glb|gltf|bin)$/i.test(u)) return 'model';
  if (/\.(hdr|exr)$/i.test(u)) return 'hdr';
  if (/\.(png|jpe?g|webp|ktx2|avif)$/i.test(u)) return 'texture';
  if (/\.(ogg|mp3|wav|m4a|opus|flac)$/i.test(u)) return 'audio';
  return 'other';
}

/** The whole policy. Only URLs under /assets/ are ever touched. */
export function assetVerdict(url: string): Verdict {
  const u = clean(url);
  if (!u.includes('/assets/')) return 'allow';
  const k = kindOf(u);
  if (k === 'hdr') return 'deny';
  if (u.includes('/assets/env/') || u.includes('/assets/hdri/')) return k === 'texture' ? 'grey' : 'deny';
  if (k === 'model') return MODEL_OK.test(u) ? 'allow' : 'deny';
  if (k === 'texture') {
    if (DETAIL.test(u)) return NORMAL.test(u) ? 'flat' : 'grey';
    return 'allow';
  }
  if (k === 'audio') return AUDIO_OK.test(u) || (audioKeep?.test(u) ?? false) ? 'allow' : 'deny';
  return 'allow';
}

function count(url: string, v: Verdict) {
  const k = kindOf(clean(url));
  if (v === 'allow') stats.allowed[k]++;
  else { stats.denied[k]++; if (stats.deniedUrls.length < 400) stats.deniedUrls.push(clean(url).replace(/^.*\/assets\//, '')); }
}

// 4x4 neutral placeholders (shared): a flat normal and a mid grey.
function px(r: number, g: number, b: number): HTMLCanvasElement {
  const c = document.createElement('canvas'); c.width = c.height = 4;
  const x = c.getContext('2d'); if (x) { x.fillStyle = `rgb(${r},${g},${b})`; x.fillRect(0, 0, 4, 4); }
  return c;
}
let flatImg: HTMLCanvasElement | null = null, greyImg: HTMLCanvasElement | null = null;

/** Patch every asset door once. Safe to call more than once. */
export function applyAssetDiet(opts: { keepAudio?: RegExp } = {}): void {
  if (applied) return;
  applied = true;
  if (opts.keepAudio) audioKeep = opts.keepAudio;

  // --- THREE.ImageLoader (TextureLoader and friends): placeholders for detail maps, everything else as asked.
  const IL = THREE.ImageLoader.prototype as any;
  const ilLoad = IL.load;
  IL.load = function (url: string, onLoad?: (i: any) => void, onProgress?: unknown, onError?: (e: unknown) => void) {
    const full = this.path ? this.path + url : url;
    const v = assetVerdict(full);
    count(full, v);
    if (v === 'allow') {
      // colour textures are capped at MAX_TEX px (a 2K map is 21 MB of GPU memory with mips; 1K is 5.6 MB)
      const shrink = (im: any) => {
        try {
          const w = im?.naturalWidth ?? im?.width ?? 0, h = im?.naturalHeight ?? im?.height ?? 0;
          if (!(w > MAX_TEX || h > MAX_TEX)) return im;
          const k = MAX_TEX / Math.max(w, h), c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
          c.getContext('2d')?.drawImage(im, 0, 0, c.width, c.height);
          stats.shrunk++;
          return c;
        } catch { return im; }
      };
      return ilLoad.call(this, url, onLoad ? (im: any) => onLoad(shrink(im)) : onLoad, onProgress, onError);
    }
    const img = v === 'flat' ? (flatImg ??= px(128, 128, 255)) : (greyImg ??= px(150, 150, 150));
    if (v === 'deny') { queueMicrotask(() => onError?.(new Error('asset diet: ' + full))); return img; }
    queueMicrotask(() => onLoad?.(img));
    return img;
  };

  // --- THREE.FileLoader (GLTFLoader, HDRLoader, audio through loaders): refuse what the phone does not need.
  const FL = THREE.FileLoader.prototype as any;
  const flLoad = FL.load;
  FL.load = function (url: string, onLoad?: unknown, onProgress?: unknown, onError?: (e: unknown) => void) {
    const full = this.path ? this.path + url : url;
    const v = assetVerdict(full);
    count(full, v);
    if (v === 'allow') return flLoad.call(this, url, onLoad, onProgress, onError);
    queueMicrotask(() => onError?.(new Error('asset diet: ' + full)));
    return undefined;
  };

  // --- the Assets singleton: HDRs never load on a phone (procedural sky), models follow the policy.
  const A = Assets as any;
  A.hdr = (url: string) => { count('/' + url, 'deny'); return Promise.reject(new Error('asset diet: hdr ' + url)); };
  const aLoad = A.load.bind(Assets);
  A.load = (url: string) => (assetVerdict('/' + url) === 'allow' ? aLoad(url) : Promise.reject(new Error('asset diet: ' + url)));
  const aTex = A.texture.bind(Assets);
  A.texture = (url: string, o: { srgb?: boolean; repeat?: number; aniso?: number } = {}) => aTex(url, { ...o, aniso: 1 });

  // --- fetch (AudioEngine and any direct fetch of an asset).
  const f0 = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.includes('/assets/') || url.startsWith('assets/')) {
      const v = assetVerdict(url);
      count(url, v);
      if (v !== 'allow') return Promise.resolve(new Response(null, { status: 404, statusText: 'asset diet' }));
    }
    return f0(input as RequestInfo, init);
  }) as typeof fetch;
}

/** Bytes downloaded so far (resource timing transferSize; falls back to encodedBodySize for cached entries). */
export function downloadedBytes(): { total: number; assets: number; script: number } {
  let total = 0, assets = 0, script = 0;
  for (const e of performance.getEntriesByType('resource') as PerformanceResourceTiming[]) {
    const b = e.transferSize || e.encodedBodySize || 0;
    total += b;
    if (e.name.includes('/assets/') && !/\.(js|css)(\?|$)/.test(e.name)) assets += b;
    else if (/\.(js|mjs|ts|wasm)(\?|$)/.test(e.name)) script += b;
  }
  return { total, assets, script };
}

/** game.assetDiet: counters for the console / QA (`game.assetDiet.debug()`). */
export class AssetDiet implements System {
  constructor(game: Game) { (game as any).assetDiet = this; }
  update(): void { /* nothing per frame */ }
  debug() {
    const d = downloadedBytes();
    return {
      active: applied, visible: false, allowed: { ...stats.allowed }, denied: { ...stats.denied }, shrunk: stats.shrunk,
      downloadedMb: +(d.total / 1048576).toFixed(1), assetsMb: +(d.assets / 1048576).toFixed(1), scriptMb: +(d.script / 1048576).toFixed(1),
      deniedSample: stats.deniedUrls.slice(0, 40),
    };
  }
}
