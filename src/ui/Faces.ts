/**
 * Real faces instead of a letter in a circle: the head of a contact's own model (or the player's, as dressed now), drawn ONCE into a small picture by the
 * game's own renderer and kept as an image. In the talk box, the phone and the job cards. Made when a contact comes near or a place wants to show one,
 * one after the other, every step in a frame of its own; the shader is compiled in the background first. Until then, and if it fails: the letter.
 * `faceStat` (console: __faces) has the longest step in ms.
 */
import * as THREE from 'three';
import type { Game } from '../core/Game';
import { CharacterModel, MODELS, type Look } from '../entities/CharacterModel';
import { CAST } from '../missions/Contacts';
import { CONTACTS } from '../missions/content/contacts';

const PX = 128, DRAW = 256; // drawn at twice the size: smooth edges
export const faceStat = { made: 0, failed: 0, maxMs: 0, maxStep: '', ms: {} as Record<string, number> };
(globalThis as any).__faces = faceStat;

interface Face { url: string; sig: string; busy: boolean; tries: number }
const faces = new Map<string, Face>(), queue: string[] = [], bodies: (CharacterModel | null)[] = [null, null];
let game: Game | null = null, running = false, stage: { scene: THREE.Scene; cam: THREE.PerspectiveCamera } | null = null;

export function initFaces(g: Game) { game = g; }

const lap = (step: string, t0: number) => { const ms = performance.now() - t0; faceStat.ms[step] = Math.max(faceStat.ms[step] ?? 0, +ms.toFixed(1)); if (ms > faceStat.maxMs) { faceStat.maxMs = +ms.toFixed(1); faceStat.maxStep = step; } };
/** after the next picture of the game, outside its frame */
const pause = () => new Promise<void>((ok) => { let ran = false; const go = () => { if (!ran) { ran = true; ok(); } }; requestAnimationFrame(() => setTimeout(go, 0)); setTimeout(go, 400); });

function person(key: string): { female: boolean; look: Look } | null {
  if (key !== 'player') return CAST[key] ?? null;
  const c = game?.player.character; return c?.look ? { female: c.def.id === 'woman', look: c.look } : null;
}
const sigOf = (key: string) => { if (key !== 'player') return key; const p = person(key); return p ? JSON.stringify(p.look) + p.female : ''; };

/** have this face ready soon */
export function wantFace(key: string) {
  if (!game || !person(key)) return;
  let f = faces.get(key); if (!f) faces.set(key, (f = { url: '', sig: '', busy: false, tries: 0 }));
  if (f.busy || f.tries > 2 || (f.url && f.sig === sigOf(key))) return;
  f.busy = true; queue.push(key); if (!running) void run();
}

let warmT = 5, warmList: string[] | null = null;
/** the faces that a list will want, one a second, while the player drives or stands still; never during a talk, and only when nothing is being made */
export function warmFaces(dt: number, g: Game, keys: () => string[]) {
  if ((warmT -= dt) > 0) return;
  warmT = 1;
  const p = g.player, v = p.vehicle;
  if (running || g.dead || document.body.classList.contains('hb-talk') || !(v ? Math.abs(v.speedKmh) > 5 || Math.abs(v.speedKmh) < 1 : p.moveSpeed < 0.3)) return;
  if (!warmList?.length) { warmList = [...new Set(keys())].filter((k) => !faces.get(k)?.url && (faces.get(k)?.tries ?? 0) < 3); if (!warmList.length) { warmT = 20; return; } } // a new contact may come later
  wantFace(warmList.shift()!);
}

async function run() {
  running = true; let rt: THREE.WebGLRenderTarget | null = null;
  try {
    rt = new THREE.WebGLRenderTarget(DRAW, DRAW, { depthBuffer: true }); rt.texture.colorSpace = THREE.SRGBColorSpace; rt.texture.generateMipmaps = false;
    while (queue.length) {
      const key = queue.shift()!, f = faces.get(key)!;
      try { const sig = sigOf(key), url = await draw(key, rt), old = f.url; f.url = url; f.sig = sig; f.tries = 0; faceStat.made++; paint(key); if (old) setTimeout(() => URL.revokeObjectURL(old), 2000); }
      catch (e) { f.tries++; faceStat.failed++; console.warn('[faces]', key, e); }
      f.busy = false;
    }
  } finally { rt?.dispose(); running = false; }
}

async function draw(key: string, rt: THREE.WebGLRenderTarget): Promise<string> {
  const who = person(key)!, R = game!.gfx.renderer, i = who.female ? 1 : 0;
  if (!stage) {
    const scene = new THREE.Scene(), key1 = new THREE.DirectionalLight(0xfff1e0, 2.1), rim = new THREE.DirectionalLight(0xbcd4ff, 1.6); scene.matrixWorldAutoUpdate = true;
    key1.position.set(1.6, 1.4, 2); rim.position.set(-2, 1.2, -1.4); scene.add(new THREE.HemisphereLight(0xffffff, 0x9a8c80, 1.75), key1, rim);
    stage = { scene, cam: new THREE.PerspectiveCamera(22, 1, 0.1, 10) };
  }
  const { scene, cam } = stage; let fresh = false, t = 0;
  let b = bodies[i];
  if (!b) { b = new CharacterModel(MODELS[who.female ? 'woman' : 'man']); b.lodFixed = 0; await b.whenReady; bodies[i] = b; fresh = true; await pause(); }
  t = performance.now();
  for (const o of bodies) if (o && o !== b) o.object.removeFromParent();
  scene.add(b.object); b.applyLook(who.look); b.play('idle', 0); b.update(0.02); scene.updateMatrixWorld(true);
  const h = b.object.getObjectByName('Head'); if (!h) throw new Error('no head');
  const at = h.getWorldPosition(new THREE.Vector3()); at.y += who.look.hat ? 0.1 : 0.075;
  cam.position.set(at.x + Math.sin(0.5) * 1.25, at.y + 0.03, at.z + Math.cos(0.5) * 1.25); cam.lookAt(at); cam.updateMatrixWorld(true);
  lap('dress', t); await pause();
  if (fresh) { // its own lights = its own version of the people's shader: compiled beside the game, not in a frame
    const old = R.getRenderTarget(); let job: Promise<unknown>; t = performance.now();
    R.setRenderTarget(rt); try { job = R.compileAsync(scene, cam); } finally { R.setRenderTarget(old); }
    lap('compile start', t); await Promise.race([job, new Promise((ok) => setTimeout(ok, 15000))]); await pause();
  }
  const px = new Uint8Array(DRAW * DRAW * 4), clr = new THREE.Color(), old = R.getRenderTarget(), alpha = R.getClearAlpha(); R.getClearColor(clr); let read: Promise<unknown>;
  t = performance.now();
  try { R.setRenderTarget(rt); R.setClearColor(0x000000, 0); R.clear(); R.render(scene, cam); read = R.readRenderTargetPixelsAsync(rt, 0, 0, DRAW, DRAW, px); }
  finally { R.setRenderTarget(old); R.setClearColor(clr, alpha); }
  lap('draw', t); await read; await pause();
  t = performance.now();
  const big = document.createElement('canvas'), small = document.createElement('canvas'); big.width = big.height = DRAW; small.width = small.height = PX;
  const img = new ImageData(DRAW, DRAW), row = DRAW * 4; let seen = 0;
  for (let y = 0; y < DRAW; y++) img.data.set(px.subarray((DRAW - 1 - y) * row, (DRAW - y) * row), y * row);
  for (let k = 3; k < px.length; k += 64) if (px[k] > 128) seen++;
  if (seen < px.length / 64 * 0.08) throw new Error('empty picture');
  big.getContext('2d')!.putImageData(img, 0, 0); const c = small.getContext('2d')!; c.imageSmoothingQuality = 'high'; c.drawImage(big, 0, 0, PX, PX);
  lap('picture', t);
  const blob = await new Promise<Blob | null>((ok) => small.toBlob(ok)); if (!blob) throw new Error('no blob');
  return URL.createObjectURL(blob);
}

// ---------------------------------------------------------------- places that show one
function put(el: HTMLElement, url: string) { el.textContent = ''; el.style.backgroundImage = `url(${url})`; el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center'; }
function paint(key: string) { const f = faces.get(key)!; for (const el of document.querySelectorAll<HTMLElement>('[data-face]')) if (el.dataset.face === key) put(el, f.url); }

/** `el` becomes the round picture of this person: at once, or the letter until it is ready */
export function showFace(el: HTMLElement, key: string, letter: string, color: string) {
  el.dataset.face = key; el.style.backgroundColor = color;
  wantFace(key); const f = faces.get(key);
  if (f?.url) put(el, f.url); else { el.style.backgroundImage = ''; el.textContent = letter; }
}
/** the same inside HTML text; call adoptFaces(root) once the text is in the page */
export const faceTag = (key: string, letter: string, color: string) => `<i class="hb-face" data-face="${key}" style="background-color:${color}">${letter}</i>`;
export function adoptFaces(root: HTMLElement) { for (const el of root.querySelectorAll<HTMLElement>('[data-face]')) { const key = el.dataset.face!; wantFace(key); const f = faces.get(key); if (f?.url) put(el, f.url); } }
/** the prompt of a job ("MAMA CORVA · ..."): her face in front of it; any other prompt: none */
export function promptFace(el: HTMLElement, label: string) {
  for (const c of Object.values(CONTACTS)) if (label.startsWith(c.name + ' ·')) { el.style.display = ''; showFace(el, c.key, c.avatar, c.color); return; }
  if (el.style.display !== 'none') { el.style.display = 'none'; delete el.dataset.face; }
}
