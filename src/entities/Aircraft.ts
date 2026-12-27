import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { animateHeroHeli, buildHeroHeli, charHeroHeli } from './HeliModelNew';

/** Procedural helicopter + blimp models (no assets). Heli local +Z is forward, the right side is -X (same as vehicles). */
export type Livery = 'police' | 'news' | 'civil';

const LIVERIES: Record<Livery, { body: number; roof: number; text: string; fg: string; bg: string }> = {
  police: { body: 0x0c1730, roof: 0xe8ecf2, text: 'POLICE', fg: '#f4f6fa', bg: 'rgba(0,0,0,0)' },
  news: { body: 0xc8202a, roof: 0xf2f2f2, text: 'CH 9 NEWS', fg: '#ffffff', bg: 'rgba(0,0,0,0)' },
  civil: { body: 0xe9eaee, roof: 0x2b6cc4, text: 'HB-AIR', fg: '#1b2a4a', bg: 'rgba(0,0,0,0)' },
};

export interface HeliModel {
  group: THREE.Group;
  rotor: THREE.Group;
  tail: THREE.Group;
  discMain: THREE.Mesh;
  discTail: THREE.Mesh;
  bladeMat: THREE.MeshStandardMaterial;
  /** light handles: set .visible (they share ONE Points draw, so they are not real Sprites) */
  glows: { port: THREE.Sprite; star: THREE.Sprite; strobe: THREE.Sprite; beacon: THREE.Sprite; lamp: THREE.Sprite };
  cores: THREE.Mesh[];
  mats: THREE.MeshStandardMaterial[];
  gun: THREE.Group;
  /** local-space points */
  lampPos: THREE.Vector3;
  muzzlePos: THREE.Vector3;
  enginePos: THREE.Vector3;
  dispose(): void;
}

let glowTex: THREE.CanvasTexture | null = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.25, 'rgba(255,255,255,0.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  return (glowTex = new THREE.CanvasTexture(c));
}
let discTex: THREE.CanvasTexture | null = null;
function discTexture() {
  if (discTex) return discTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const x = c.getContext('2d')!;
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0.15)'); g.addColorStop(0.3, 'rgba(255,255,255,0.35)'); g.addColorStop(0.9, 'rgba(255,255,255,0.6)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 128, 128);
  return (discTex = new THREE.CanvasTexture(c));
}
const decalTex = new Map<Livery, THREE.CanvasTexture>();
function decalTexture(l: Livery) {
  let t = decalTex.get(l);
  if (t) return t;
  const L = LIVERIES[l];
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const x = c.getContext('2d')!;
  x.font = '900 92px "Bebas Neue", Impact, Arial Black, sans-serif';
  x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = L.fg;
  x.fillText(L.text, 256, 68);
  t = new THREE.CanvasTexture(c); t.anisotropy = 4;
  decalTex.set(l, t);
  return t;
}

/** a glow light: `visible` writes the point's colour (black = off) so all five lights share one Points draw */
class GlowHandle {
  private _v = true;
  constructor(private col: THREE.BufferAttribute, private idx: number, private rgb: [number, number, number]) { this.apply(); }
  get visible() { return this._v; }
  set visible(v: boolean) { if (v === this._v) return; this._v = v; this.apply(); }
  private apply() { const k = this._v ? 1 : 0; this.col.setXYZ(this.idx, this.rgb[0] * k, this.rgb[1] * k, this.rgb[2] * k); this.col.needsUpdate = true; }
}

const _m4 = new THREE.Matrix4(), _qq = new THREE.Quaternion(), _ee = new THREE.Euler(), _pp = new THREE.Vector3(), _ss = new THREE.Vector3();
/** place + tint a geometry (position, euler rotation, scale) ready to merge into one vertex-coloured mesh */
function piece(geo: THREE.BufferGeometry, color: number, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
  _m4.compose(_pp.set(x, y, z), _qq.setFromEuler(_ee.set(rx, ry, rz)), _ss.set(sx, sy, sz));
  geo.applyMatrix4(_m4);
  const c = new THREE.Color(color), n = geo.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

/** ~7 draw calls per heli (was ~31): body, livery decals, main blades, tail blades, rotor-disc blur, glow points, door gun. */
/** `?heroheli=0` keeps the old simple helicopter */
const HERO = (() => { try { return new URLSearchParams(location.search).get('heroheli') !== '0'; } catch { return true; } })();
/** the hero model (HeliModelNew.ts); falls back to the simple one when it cannot be built */
export function buildHeli(livery: Livery): HeliModel {
  if (HERO) { try { return buildHeroHeli(livery); } catch (e) { console.error('[heli] hero model failed, using the simple one', e); } }
  return buildSimpleHeli(livery);
}
function buildSimpleHeli(livery: Livery): HeliModel {
  const L = LIVERIES[livery], nm = 'heli-' + livery;
  const g = new THREE.Group(); g.name = nm;
  const bodyC = L.body, roofC = L.roof, darkC = 0x16181d, steelC = 0x2a2e36, glassC = 0x1b2c3e;
  const P: THREE.BufferGeometry[] = [
    piece(new THREE.SphereGeometry(1, 28, 18), bodyC, 0, 0, -0.3, 0, 0, 0, 1.1, 1.15, 2.3),                           // fuselage
    piece(new THREE.SphereGeometry(1.012, 28, 10, 0, Math.PI * 2, 0, 1.0), roofC, 0, 0, -0.3, 0, 0, 0, 1.1, 1.15, 2.3), // roof cap
    piece(new THREE.BoxGeometry(1.3, 0.6, 2.2), roofC, 0, 1.08, -0.5),                                                // engine deck
    piece(new THREE.SphereGeometry(1, 24, 14, 0, Math.PI), glassC, 0, 0.22, 0.85, 0, 0, 0, 1.04, 1.02, 1.5),          // canopy (dark pane baked in)
    piece(new THREE.BoxGeometry(1.4, 0.5, 0.9), darkC, 0, -0.2, 0.5),                                                 // seats
    piece(new THREE.CylinderGeometry(0.5, 0.17, 5.4, 12).rotateX(Math.PI / 2), bodyC, 0, 0.4, -4.1),                  // tail boom
    piece(new THREE.BoxGeometry(0.13, 1.9, 1.2), bodyC, 0, 1.25, -6.55, 0.25),                                        // fin
    piece(new THREE.BoxGeometry(2.3, 0.08, 0.6), roofC, 0, 0.55, -6.2),                                               // stabiliser
    piece(new THREE.CylinderGeometry(0.13, 0.17, 0.8, 10), steelC, 0, 1.75, -0.4),                                    // mast
    piece(new THREE.SphereGeometry(0.3, 12, 10), darkC, 0, -1.08, 1.45),                                              // searchlight housing
  ];
  for (const sd of [-1, 1]) {
    P.push(piece(new THREE.CylinderGeometry(0.07, 0.07, 4.0, 8).rotateX(Math.PI / 2), steelC, sd * 1.05, -1.45, 0.2));
    for (const z of [0.9, -0.7]) P.push(piece(new THREE.CylinderGeometry(0.05, 0.05, 0.95, 6), steelC, sd * 0.98, -1.0, z, 0, 0, sd * 0.2));
  }
  const bodyMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.5 }); bodyMat.name = nm + '-body-mat';
  const body = new THREE.Mesh(mergeGeometries(P, false)!, bodyMat); body.name = nm + '-body'; body.castShadow = true; g.add(body);
  const mats = [bodyMat];
  // main rotor: 4 blades + hub in ONE mesh on a spinning group (blades fade as the disc blur takes over)
  const rotor = new THREE.Group(); rotor.name = nm + '-rotor'; rotor.position.set(0, 2.2, -0.4); g.add(rotor);
  const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1a1c20, roughness: 0.5, metalness: 0.3, transparent: true }); bladeMat.name = nm + '-blade-mat';
  const bl: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 4; i++) bl.push(new THREE.BoxGeometry(5.1, 0.04, 0.3).translate(2.85, 0, 0).rotateY((i * Math.PI) / 2));
  bl.push(new THREE.CylinderGeometry(0.28, 0.28, 0.18, 12));
  const blades = new THREE.Mesh(mergeGeometries(bl, false)!, bladeMat); blades.name = nm + '-blades'; blades.frustumCulled = false; rotor.add(blades);
  // tail rotor: both blades in one mesh on a spinning group
  const tail = new THREE.Group(); tail.name = nm + '-tail-rotor'; tail.position.set(0.3, 1.5, -6.7); g.add(tail);
  const tb = new THREE.Mesh(mergeGeometries([new THREE.BoxGeometry(0.04, 1.8, 0.16), new THREE.BoxGeometry(0.04, 1.8, 0.16).rotateX(Math.PI / 2)], false)!, bladeMat); tb.name = nm + '-tail-blades'; tail.add(tb);
  // rotor discs (main + tail) share one transparent mesh/material (static: both are rotationally symmetric)
  const discMat = new THREE.MeshBasicMaterial({ map: discTexture(), color: 0x1d222c, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide, fog: true }); discMat.name = nm + '-disc-mat';
  const dgeo = mergeGeometries([new THREE.CircleGeometry(5.6, 40).rotateX(-Math.PI / 2).translate(0, 2.2, -0.4), new THREE.CircleGeometry(0.95, 20).rotateY(Math.PI / 2).translate(0.32, 1.5, -6.7)], false)!;
  const discs = new THREE.Mesh(dgeo, discMat); discs.name = nm + '-discs'; discs.frustumCulled = false; discs.renderOrder = 2; g.add(discs);
  // livery decals (both sides, textured => own material)
  const dm = new THREE.MeshBasicMaterial({ map: decalTexture(livery), transparent: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); dm.name = nm + '-decal-mat';
  dm.color.setScalar(0.9);
  const decals = new THREE.Mesh(mergeGeometries([new THREE.PlaneGeometry(1.9, 0.48).rotateY(Math.PI / 2).translate(1.108, 0.05, -0.4), new THREE.PlaneGeometry(1.9, 0.48).rotateY(-Math.PI / 2).translate(-1.108, 0.05, -0.4)], false)!, dm);
  decals.name = nm + '-decals'; g.add(decals);
  // door gun (right side, -X): one merged mesh in a group so it can be hidden
  const gun = new THREE.Group(); gun.name = nm + '-gun'; gun.position.set(-1.12, -0.05, 0.55); gun.rotation.y = -0.7; g.add(gun);
  const gm = new THREE.Mesh(mergeGeometries([piece(new THREE.CylinderGeometry(0.045, 0.045, 1.1, 6).rotateX(Math.PI / 2), darkC, 0, 0, 0.55), piece(new THREE.BoxGeometry(0.16, 0.2, 0.4), darkC, 0, 0, 0.1)], false)!, bodyMat); gm.name = nm + '-gun-mesh'; gun.add(gm);
  // nav lights / strobe / beacon / lamp glare: ONE additive Points draw; each light is a handle whose .visible zeroes its colour
  const defs: { p: [number, number, number]; c: [number, number, number] }[] = [
    { p: [1.05, 0.55, 0.2], c: [4, 0.2, 0.2] }, { p: [-1.05, 0.55, 0.2], c: [0.2, 4, 0.5] }, { p: [0, 2.2, -6.95], c: [5, 5, 5] }, { p: [0, -1.2, -0.8], c: [5, 0.3, 0.3] }, { p: [0, -1.2, 1.7], c: [3, 3.2, 3.6] },
  ];
  const pg = new THREE.BufferGeometry();
  pg.setAttribute('position', new THREE.Float32BufferAttribute(defs.flatMap((d) => d.p), 3));
  const colAttr = new THREE.Float32BufferAttribute(new Array(defs.length * 3).fill(0), 3);
  pg.setAttribute('color', colAttr);
  const pm = new THREE.PointsMaterial({ map: glowTexture(), size: 1.3, sizeAttenuation: true, vertexColors: true, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, toneMapped: false, fog: false }); pm.name = nm + '-glow-mat';
  const glowPts = new THREE.Points(pg, pm); glowPts.name = nm + '-glows'; glowPts.frustumCulled = false; g.add(glowPts);
  const [port, star, strobe, beacon, lamp] = defs.map((d, i) => new GlowHandle(colAttr, i, d.c)) as unknown as THREE.Sprite[];
  const lampPos = new THREE.Vector3(0, -1.2, 1.7);
  const muzzleLocal = new THREE.Vector3(0, 0, 1.15).applyEuler(gun.rotation).add(gun.position);
  g.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.frustumCulled = o === blades || o === discs ? false : true; });
  const geos = new Set<THREE.BufferGeometry>();
  g.traverse((o) => { const m = o as THREE.Mesh; if ((m.isMesh || (o as THREE.Points).isPoints) && m.geometry) geos.add(m.geometry); });
  return {
    group: g, rotor, tail, discMain: discs, discTail: discs, bladeMat, glows: { port, star, strobe, beacon, lamp }, cores: [], mats, gun,
    lampPos, muzzlePos: muzzleLocal, enginePos: new THREE.Vector3(0, 1.4, -1.0),
    dispose() { geos.forEach((x) => x.dispose()); mats.forEach((m) => m.dispose()); bladeMat.dispose(); discMat.dispose(); dm.dispose(); pm.dispose(); },
  };
}

const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** spin 0..1 rotor speed fraction. t = absolute time (strobes). */
export function animateHeli(m: HeliModel, spin: number, t: number, dt: number) {
  if (animateHeroHeli(m, spin, t, dt)) return;
  m.rotor.rotation.y -= spin * dt * 42;
  m.tail.rotation.x += spin * dt * 120;
  const fade = sm(0.3, 0.9, spin);
  m.bladeMat.opacity = 1 - 0.75 * fade;
  (m.discMain.material as THREE.MeshBasicMaterial).opacity = 0.52 * fade; // main + tail discs share one mesh/material
  const ph = t % 1.3;
  const on = ph < 0.07 || (ph > 0.2 && ph < 0.27);
  m.glows.strobe.visible = on;
  const bk = Math.sin(t * 5) > 0.2;
  m.glows.beacon.visible = bk;
}

/** Burnt-out wreck look. */
export function charHeli(m: HeliModel) {
  if (charHeroHeli(m)) return;
  for (const mat of m.mats) { mat.color.multiplyScalar(0.1); mat.emissive.setRGB(0.02, 0.008, 0); }
  m.discMain.visible = m.discTail.visible = false;
  m.bladeMat.opacity = 1;
  m.rotor.rotation.z = 0.25;
  for (const s of Object.values(m.glows)) s.visible = false;
  m.cores.forEach((c) => (c.visible = false));
}

// ---------------------------------------------------------------------------------------------------------------------
export interface Blimp {
  group: THREE.Group;
  /** redraw the ad canvas (call a few times per second) */
  drawAd(t: number): void;
  setBrightness(b: number): void;
  dispose(): void;
}

const ADS = [
  { t: 'FIZZLY SODA', s: 'taste the bubbles', a: '#ff3d7f', b: '#ffb300' },
  { t: 'NOVA BANK', s: 'money, but faster', a: '#00c2ff', b: '#0a3cff' },
  { t: 'SKYCAB', s: 'ride above it all', a: '#ffd400', b: '#ff6a00' },
  { t: 'GLORP BURGER', s: 'open til the sun dies', a: '#7cff4a', b: '#00a86b' },
  { t: 'HAVOC BAY', s: 'where the night never ends', a: '#b84dff', b: '#ff2e63' },
];

export function buildBlimp(): Blimp {
  const g = new THREE.Group();
  const hull = new THREE.MeshStandardMaterial({ color: 0xd9dde4, roughness: 0.55, metalness: 0.1 });
  const dark = new THREE.MeshStandardMaterial({ color: 0x30343c, roughness: 0.6 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 24), hull); body.scale.set(36, 11, 11); g.add(body);
  for (const [ry, rz] of [[0, 0], [Math.PI / 2, 0], [Math.PI / 4, 0], [-Math.PI / 4, 0]]) {
    const f = new THREE.Mesh(new THREE.BoxGeometry(7, 0.5, 9), hull); f.position.set(-30, 0, 0); f.rotation.x = ry; f.rotation.z = rz; g.add(f);
  }
  const gond = new THREE.Mesh(new THREE.BoxGeometry(8, 2.4, 3), dark); gond.position.set(2, -11.6, 0); g.add(gond);
  const c = document.createElement('canvas'); c.width = 1024; c.height = 256;
  const x = c.getContext('2d')!;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
  const patch = (phi0: number) => { const gm = new THREE.SphereGeometry(1.004, 40, 12, phi0, 1.2, Math.PI / 2 - 0.5, 1.0); const m = new THREE.Mesh(gm, mat); m.scale.set(36, 11, 11); g.add(m); return gm; };
  const geoms = [patch(Math.PI / 2 - 0.6), patch((3 * Math.PI) / 2 - 0.6)];
  let lastAd = -1;
  return {
    group: g,
    drawAd(t: number) {
      const i = Math.floor(t / 9) % ADS.length, ad = ADS[i];
      if (i !== lastAd) lastAd = i;
      const k = (t % 9) / 9;
      const grd = x.createLinearGradient(0, 0, 1024, 256);
      const sh = (Math.sin(t * 0.8) * 0.5 + 0.5);
      grd.addColorStop(0, ad.a); grd.addColorStop(Math.min(1, 0.3 + sh * 0.5), ad.b); grd.addColorStop(1, ad.a);
      x.fillStyle = grd; x.fillRect(0, 0, 1024, 256);
      // scanlines + moving glints
      x.fillStyle = 'rgba(0,0,0,0.12)'; for (let y = 0; y < 256; y += 4) x.fillRect(0, y, 1024, 1.5);
      x.fillStyle = 'rgba(255,255,255,0.18)'; const gx = ((t * 260) % 1400) - 200; x.fillRect(gx, 0, 90, 256);
      const slide = k < 0.1 ? (1 - k / 0.1) * 300 : k > 0.92 ? ((k - 0.92) / 0.08) * -300 : 0;
      x.font = '900 118px "Bebas Neue", Impact, Arial Black, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillStyle = 'rgba(0,0,0,0.35)'; x.fillText(ad.t, 516 + slide, 108);
      x.fillStyle = '#fff'; x.fillText(ad.t, 512 + slide, 104);
      x.font = '700 44px Arial, sans-serif'; x.fillText(ad.s.toUpperCase(), 512 - slide, 200);
      tex.needsUpdate = true;
    },
    setBrightness(b: number) { mat.color.setScalar(b); },
    dispose() { hull.dispose(); dark.dispose(); mat.dispose(); tex.dispose(); body.geometry.dispose(); gond.geometry.dispose(); geoms.forEach((q) => q.dispose()); },
  };
}
