import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { mats } from './Mats';
import { OUTER, terrainHeight } from '../world/Layout';
import { placeOnRoad, roadGantry } from './RoadGantry';
import { artProp } from './PropKitArt';
import { propSurface } from './PropSurface';
import { IS_MOBILE } from '../core/Tier';
import { buildProp, chamferBox, ACCENT, type Built, type PropKind, type TextPanel } from './PropKitModels';

/**
 * PropKit - good-looking ready props, one line each (docs/COOKBOOK.md R23).
 *
 *   import { props } from '../render/PropKit';
 *   props.add(this.group, 'stall', { x: 120, z: -40, rotY: Math.PI / 2, text: 'FRESH FRUIT', color: 0x2f8f5b });
 *   props.add(this.group, 'gantry', { x: 82, z: 40, text: 'BAY GRAND PRIX' });
 *   props.add(this.group, 'neon', { x: 41, y: 4.2, z: 12, text: 'NOODLES', color: 0x35e0ff });   // y = middle of the sign
 *   const desk = props.add(this.group, 'desk', { x, z, text: 'TICKETS' });   // returns the Object3D: move it, hide it, remove it
 *   this.wall = props.solid(game, desk);   // optional collider; dispose(): game.world.removeCollider(this.wall, false)
 *
 * Front is +z (rotY turns it), ground is y (left out: 0 in the city, the hill's own height outside it). Sizes in metres (width x height x depth):
 *   stall 3.5x3x2.2 (text) | desk 2.3x2.7x1.3 (text) | tent 4.2x4.9x4.2 | stage 8.6x6.6x5.5 (text)
 *   sign 2.5x2.6 (text) | neon 3x1 wall sign (text) | billboard 8.3x7.4 (text) | gantry 10.6x7.5 for a lane or a lot, gantrywide 21.8x11.3 over a whole city road (text);
 *     on a city road a gantry with a post in the lanes becomes the wide one, centred, across the road, 20 m off a crossing (RoadGantry.ts)
 *   barrier 3 m | cones: a line of 5, 6 m | tyres | crates | pallets | barrels | tank 2.5x5.5 (text)
 *   sweeper 1.5x2.3x3.7 (text) | cart | trolley | lamp 3.8 | bench 1.8 | floodlight 6.3
 * color = the accent colour of the prop. A parked or display CAR is never a prop: game.spawnVehicle (COOKBOOK R10).
 *
 * Look: real materials (wood grain, chipped paint, canvas, reflective bands, wet in rain) from PropKitArt.ts + PropSurface.ts; pure colours are
 * muted to street paint. `?heroprops=0` = the plain props. Beyond ~40 m a prop shows a version with a fifth of the triangles (systems/PropLod.ts).
 * Cost: geometry is built once per kind + colour and shared; at most 3 draws + 1 for text, on shared materials (the engine
 * batches them). Text textures are cached per text: use fixed words, not a running number.
 * Dispose: scene.remove(group) is enough; disposing the geometry too is safe (it uploads again when needed).
 */
export interface PropOpts { x: number; y?: number; z: number; rotY?: number; scale?: number; color?: number; text?: string }
export type { PropKind };

const cache = new Map<string, Built>();
/** first build of each kind: the other colours point at its arrays wherever they are equal (only the colours differ; ~300 MB of copies without this) */
const firstOf = new Map<PropKind, Built>();
const SHARE = !/[?&]heapfix=0/.test(location.search);
const plane = new Map<string, THREE.PlaneGeometry>();
const signs = new Map<string, THREE.MeshStandardMaterial>();
/** big ones only: small props cast no shadow (AGENTS.md), their darker foot grounds them */
const CASTS = new Set<PropKind>(['stall', 'desk', 'tent', 'stage', 'billboard', 'gantry', 'gantrywide', 'tank', 'sweeper', 'crates', 'pallets', 'floodlight']);
const ART = !/[?&]heroprops=0/.test(location.search);
const LIT = ART ? propSurface({ vertexColors: true, roughness: 0.75 }, 'props:lit', !IS_MOBILE) : mats.std({ vertexColors: true, roughness: 0.75 });
const METAL = ART ? propSurface({ vertexColors: true, roughness: 0.4, metalness: 0.6 }, 'props:metal', !IS_MOBILE) : mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 });
const GLOW = mats.basic({ vertexColors: true });

const css = (c: number, k = 1) => { const f = (s: number) => Math.min(255, Math.round(((c >> s) & 255) * k)); return `rgb(${f(16)},${f(8)},${f(0)})`; };

function signMaterial(text: string, p: TextPanel, col: number): THREE.MeshStandardMaterial {
  const key = `${text}|${p.look}|${col}|${(p.w / p.h).toFixed(1)}`;
  let m = signs.get(key); if (m) return m;
  const W = 512, H = Math.max(64, Math.min(256, Math.round(W * p.h / p.w / 4) * 4));
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d')!, lines = text.toUpperCase().split('\n').slice(0, 3);
  const neon = p.look === 'neon', poster = p.look === 'poster';
  if (neon) { c.fillStyle = '#0a0b10'; c.fillRect(0, 0, W, H); }
  else {
    const g = c.createLinearGradient(0, 0, poster ? W : 0, H);
    g.addColorStop(0, poster ? css(col, ART ? 0.88 : 1.05) : ART ? '#e6dcc4' : '#fbf3df'); g.addColorStop(1, poster ? css(col, ART ? 0.42 : 0.45) : ART ? '#d9cba9' : '#eddcb8'); c.fillStyle = g; c.fillRect(0, 0, W, H);
    if (poster) { c.fillStyle = 'rgba(255,255,255,.13)'; for (let i = 0; i < 5; i++) { c.beginPath(); c.moveTo(W * 0.5 + i * 62, 0); c.lineTo(W * 0.5 + i * 62 + 28, 0); c.lineTo(W * 0.3 + i * 62 + 28, H); c.lineTo(W * 0.3 + i * 62, H); c.fill(); } }
    else { c.strokeStyle = css(col, 0.8); c.lineWidth = 5; c.strokeRect(8, 8, W - 16, H - 16); }
  }
  let size = Math.min(H * 0.74 / lines.length, 190);
  const font = () => { c.font = `700 ${size}px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif`; };
  for (font(); size > 14 && Math.max(...lines.map((l) => c.measureText(l).width)) > W - 52; font()) size -= 3;
  c.textAlign = 'center'; c.textBaseline = 'middle';
  lines.forEach((l, i) => {
    const y = H / 2 + (i - (lines.length - 1) / 2) * size * 1.04 + size * 0.06;
    if (neon) {   // glass tubes: coloured outline with a halo, dark inside, thin hot core on the outline
      c.lineJoin = 'round'; c.shadowColor = css(col); c.shadowBlur = 16; c.strokeStyle = css(col, 0.9); c.lineWidth = Math.max(5, size * 0.055); c.strokeText(l, W / 2, y); c.shadowBlur = 0;
      c.strokeStyle = '#ffeef6'; c.lineWidth = Math.max(1.6, size * 0.016); c.strokeText(l, W / 2, y);
    }
    else { if (poster) { c.fillStyle = 'rgba(0,0,0,.35)'; c.fillText(l, W / 2 + 5, y + 5); } c.fillStyle = poster ? '#ffffff' : css(col, 0.55); c.fillText(l, W / 2, y); }
  });
  if (ART && !neon) {   // sun-bleached paint, dust from the lower edge, a few runs
    const w = c.createLinearGradient(0, 0, 0, H); w.addColorStop(0, 'rgba(255,250,235,.10)'); w.addColorStop(0.55, 'rgba(90,76,58,.05)'); w.addColorStop(1, 'rgba(70,56,40,.34)'); c.fillStyle = w; c.fillRect(0, 0, W, H);
    for (let i = 0; i < 90; i++) { const q = (i * 0.618) % 1, x = q * W, y = ((i * 0.377) % 1) * H, l = i % 3 ? 2 : 10 + 50 * ((i * 0.27) % 1); c.fillStyle = i % 3 ? 'rgba(60,46,32,.16)' : 'rgba(70,58,44,.10)'; c.fillRect(x, i % 3 ? y : 0, i % 3 ? 2 + (i % 4) : 2, l); }
  }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  m = new THREE.MeshStandardMaterial({ map: t, emissiveMap: t, emissive: 0xffffff, emissiveIntensity: neon ? 1.1 : 0.22, roughness: 0.6 });
  m.name = 'props:sign';
  if (signs.size > 240) signs.delete(signs.keys().next().value!);   // long sessions: forget the oldest (its users keep it)
  signs.set(key, m);
  return m;
}

/** No y given: 0 in the city, the real ground outside it (a prop at 0 there is buried in a hill). A moved parent has its own height. */
function groundFor(parent: THREE.Object3D, x: number, z: number): number {
  const p = parent.position;
  if (p.x || p.y || p.z || (Math.abs(x) <= OUTER && Math.abs(z) <= OUTER)) return 0;
  const h = terrainHeight(x, z);
  return Number.isFinite(h) ? Math.max(0, h) : 0;
}

const _w = new THREE.Vector3(), _e = new THREE.Euler();
/** a start / finish arch on a city road: posts on the pavements, not in the lanes (world position, so moved and turned parents count) */
function onRoad(parent: THREE.Object3D, kind: 'gantry' | 'gantrywide', o: PropOpts): PropOpts | null {
  if (!parent.parent && !o.x && !o.z && o.rotY === undefined) return null; // a throwaway copy at the origin (some features take only its sign from it)
  roadGantry.seen++;
  parent.updateWorldMatrix(true, false); _w.set(o.x, o.y ?? 0, o.z).applyMatrix4(parent.matrixWorld);
  if (_w.y > 1.5 || _w.y < -1.5) return null; // roofs, bridges, tunnels
  const turn = _e.setFromRotationMatrix(parent.matrixWorld, 'YXZ').y, y = _w.y, r = placeOnRoad(kind, _w.x, _w.z, turn + (o.rotY ?? 0), o.scale);
  if (!r) return null;
  roadGantry.moved++; parent.worldToLocal(_w.set(r.x, y, r.z));
  // half turns keep the front (+z, the text) on the side the feature chose
  const want = turn + (o.rotY ?? 0), flip = Math.cos(want - r.yaw) < -0.01 ? Math.PI : 0;
  return { ...o, x: _w.x, z: _w.z, rotY: r.yaw + flip - turn, scale: 1 };
}

function add(parent: THREE.Object3D, kind: PropKind, o: PropOpts): THREE.Group {
  if (roadGantry.on && (kind === 'gantry' || kind === 'gantrywide')) { const r = onRoad(parent, kind, o); if (r) { o = r; kind = 'gantrywide'; } }
  const col = o.color ?? ACCENT[kind], b = geometry(kind, col);
  const g = new THREE.Group(); g.name = `prop-${kind}`; g.userData.prop = kind;
  g.position.set(o.x, o.y ?? groundFor(parent, o.x, o.z), o.z); g.rotation.y = o.rotY ?? 0; g.scale.setScalar(o.scale ?? 1);
  const put = (geo: THREE.BufferGeometry | null, mat: THREE.Material, shadow: boolean) => {
    if (!geo) return null;
    const m = new THREE.Mesh(geo, mat); m.castShadow = shadow && CASTS.has(kind); m.receiveShadow = shadow; m.matrixAutoUpdate = false; g.add(m); return m;
  };
  for (const part of PARTS) { const m = put(b[part], part === 'lit' ? LIT : part === 'metal' ? METAL : GLOW, part === 'lit'); if (m && ART) lod.push({ m: new WeakRef(m), kind, col, part, near: b[part]!, far: null }); }
  for (const p of b.panels) {
    if (!o.text) continue;
    const pk = `${p.w}x${p.h}`; let pg = plane.get(pk); if (!pg) plane.set(pk, (pg = new THREE.PlaneGeometry(p.w, p.h)));
    const m = put(pg, signMaterial(o.text, p, col), false)!; m.position.set(p.x, p.y, p.z); m.rotation.y = p.ry; m.updateMatrix();
  }
  parent.add(g);
  return g;
}

const _b = new THREE.Box3(), _s = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion();
/** One box collider around a placed prop. Not for the gantries, tent and stage (you walk under them). You remove it in dispose(). */
function solid(game: { world: RAPIER.World }, prop: THREE.Object3D): RAPIER.Collider {
  const b = cache.get([...cache.keys()].find((k) => k.startsWith(prop.userData.prop + '|')) ?? '');
  _b.makeEmpty(); for (const g of [b?.lit, b?.metal]) if (g) { if (!g.boundingBox) g.computeBoundingBox(); _b.union(g.boundingBox!); }
  const k = prop.scale.x; prop.updateWorldMatrix(true, false); prop.getWorldQuaternion(_q);   // the parent group may be moved or turned
  _b.getSize(_s).multiplyScalar(k / 2); _b.getCenter(_c).applyMatrix4(prop.matrixWorld);
  return game.world.createCollider(RAPIER.ColliderDesc.cuboid(_s.x, _s.y, _s.z).setTranslation(_c.x, _c.y, _c.z).setRotation(_q));
}

const PARTS = ['lit', 'metal', 'glow'] as const;
interface LodRec { m: WeakRef<THREE.Mesh>; kind: PropKind; col: number; part: (typeof PARTS)[number]; near: THREE.BufferGeometry; far: THREE.BufferGeometry | null }
const lod: LodRec[] = [], LIMIT: Partial<Record<PropKind, number>> = { tent: 15, bench: 15, sign: 15, stage: 45, billboard: 60, tank: 45, gantry: 60, gantrywide: 60 }, farCache = new Map<string, Built>(), farFirst = new Map<PropKind, Built>();
let at = 0, swaps = 0;
/** look at a few props per call: the cheap version far away, the full one near (called by systems/PropLod.ts) */
function lodTick(cam: THREE.Vector3, n: number) {
  for (let i = Math.min(n, lod.length); i > 0; i--) {
    if (at >= lod.length) at = 0;
    const r = lod[at], m = r.m.deref();
    if (!m || (m.geometry !== r.near && m.geometry !== r.far)) { const last = lod.pop()!; if (at < lod.length) lod[at] = last; if (!lod.length) return; continue; }   // gone, or its feature gave it another shape
    at++;
    const e = m.matrixWorld.elements, d2 = (e[12] - cam.x) ** 2 + (e[13] - cam.y) ** 2 + (e[14] - cam.z) ** 2, far = m.geometry !== r.near, lim = (LIMIT[r.kind] ?? 25) - (far ? 2 : 0);
    if ((d2 > lim * lim) === far) continue;
    if (!far && !r.far) {
      const key = `${r.kind}|${r.col}`; let b = farCache.get(key); if (!b) { farCache.set(key, (b = artProp(r.kind, r.col, true))); if (SHARE) shareArrays(b, r.kind, farFirst); }
      r.far = b[r.part] ?? r.near;
    }
    m.geometry = far ? r.near : r.far!; swaps++;
  }
}

/** Own BufferAttribute (own GPU buffer, own life cycle), shared CPU array. Never write into a prop's arrays: clone the geometry first. */
function shareArrays(b: Built, kind: PropKind, first = firstOf) {
  const f = first.get(kind); if (!f) { first.set(kind, b); return; }
  for (const part of ['lit', 'metal', 'glow'] as const) {
    const g = b[part], o = f[part]; if (!g || !o) continue;
    for (const name in g.attributes) {
      const a = g.attributes[name], c = o.attributes[name]; if (!c || a.itemSize !== c.itemSize || a.normalized !== c.normalized) continue;
      const x = a.array, y = c.array; if (x === y || x.length !== y.length || x.constructor !== y.constructor) continue;
      let i = 0; while (i < x.length && x[i] === y[i]) i++;
      if (i === x.length) g.setAttribute(name, new THREE.BufferAttribute(y, a.itemSize, a.normalized));
    }
  }
}

/** The shared geometry of a prop (lit = vertex colours), e.g. to instance many with SharedInst: inst.defineKind('my-stall', props.geometry('stall').lit!, props.material) */
function geometry(kind: PropKind, color?: number): Built {
  const col = color ?? ACCENT[kind], key = `${kind}|${col}`;
  let b = cache.get(key); if (!b) { cache.set(key, (b = ART ? artProp(kind, col) : buildProp(kind, col))); if (SHARE) shareArrays(b, kind); }
  return b;
}

export { chamferBox };
/** one line for all arches: how many were built, how many were set across a road */
const debug = () => ({ gantries: roadGantry.seen, acrossRoad: roadGantry.moved, on: roadGantry.on });
const lodDebug = () => ({ active: ART, visible: false, parts: lod.length, far: lod.reduce((n, r) => n + (r.far && r.m.deref()?.geometry === r.far ? 1 : 0), 0), swaps, farKinds: farCache.size });
export const props = { add, debug, solid, geometry, material: LIT, lodTick, lodDebug, kinds: Object.keys(ACCENT) as PropKind[] };
