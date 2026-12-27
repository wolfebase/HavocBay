import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { NewModel } from './VehicleModelsNew';
import type { PaintExtra } from './VehicleVisuals';

/**
 * Kill-switches (live from the console: `VEHICLE_DETAIL.interior = false`). interior / plates / mergedWheels are read at SPAWN (affect cars spawned afterwards);
 * dents is read EVERY FRAME (false = no dents, existing ones hidden).
 */
export const VEHICLE_DETAIL = { interior: true, dents: true, plates: true, mergedWheels: true };

/** LOD0 detail that is BAKED into the existing draws (vertex colours + one atlas uv): interior tub, seats, dash, wheel, wipers, exhaust tips, plates, brake discs. */

// ---------------- generated plate atlas: 15 original "HB·123·XYZ" plates + 1 plain white cell (cell 15) used by every non-plate vertex ----------------
let atlas: THREE.CanvasTexture | null = null;
export function plateAtlas(): THREE.CanvasTexture {
  if (atlas) return atlas;
  const c = document.createElement('canvas'); c.width = 1024; c.height = 256;
  const g = c.getContext('2d')!;
  const r = (s: string) => s[Math.floor(Math.random() * s.length)];
  g.fillStyle = '#fff'; g.fillRect(0, 0, 1024, 256);
  for (let i = 0; i < 15; i++) { // cells are 256x64 (4:1) ~ real 520x110 plates
    const x = (i % 4) * 256, y = Math.floor(i / 4) * 64, yellow = i % 5 === 0;
    g.fillStyle = yellow ? '#e8c53a' : '#ecebe4'; g.fillRect(x, y, 256, 64);
    g.strokeStyle = '#15171c'; g.lineWidth = 3; g.strokeRect(x + 3, y + 3, 250, 58);
    g.fillStyle = '#1c2f6b'; g.fillRect(x + 6, y + 6, 16, 52);
    g.fillStyle = '#15171c'; g.font = 'bold 40px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
    const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
    g.fillText(`HB\u00b7${Math.floor(100 + Math.random() * 900)}\u00b7${r(L)}${r(L)}${r(L)}`, x + 140, y + 34);
  }
  atlas = new THREE.CanvasTexture(c); atlas.colorSpace = THREE.SRGBColorSpace; atlas.anisotropy = 4;
  return atlas;
}
const WHITE_UV: [number, number] = [0.875, 0.125];

/** Strip to position+normal, add vertex colour + atlas uv (default = white cell). */
export function bake(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, cell = -1): THREE.BufferGeometry {
  const g = geo.index ? geo : (() => { const n = geo.clone(); n.setIndex([...Array(n.attributes.position.count).keys()]); return n; })();
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') g.deleteAttribute(k);
  const n = g.attributes.position.count, col = new THREE.Color(color), cc = new Float32Array(n * 3), uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    cc.set([col.r, col.g, col.b], i * 3);
    if (cell < 0 || !g.attributes.uv) uv.set(WHITE_UV, i * 2);
    else { const u = g.attributes.uv.getX(i), v = g.attributes.uv.getY(i); uv.set([((cell % 4) + u) / 4, 1 - (Math.floor(cell / 4) + 1 - v) / 4], i * 2); }
  }
  g.setAttribute('color', new THREE.BufferAttribute(cc, 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('aLamp', new THREE.BufferAttribute(new Float32Array(n), 1)); // lamp id: 0 none, 1 tail, 2 head (merged-detail emissive, see makeDetailMat)
  return g;
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, col: number) => bake(new THREE.BoxGeometry(w, h, d).translate(x, y, z), col);

/** Interior tub extents, strictly inside the shell: inset from the glass bounds, below the roof, above the chassis. null = no interior for this model. */
/** cabin bounds used for the interior: the glass bounds, except open-top models whose glass is only a windscreen (roadster) get a synthetic cabin behind it */
export function cabinOf(nm: NewModel) {
  if (nm.url.includes('roadster') && nm.cabin) return { x: 0.66, y0: 0.82, y1: 1.2, z0: -0.95, z1: 0.52 };
  return nm.cabin;
}
export function interiorBox(nm: NewModel) {
  const c = cabinOf(nm); if (!c) return null;
  const hx = Math.min(c.x, nm.wind ? nm.wind.x : c.x) * 0.78;
  const f = Math.max(0.46, c.y0 - 0.62), top = Math.min(c.y1 - 0.12, nm.hgt - 0.1);
  const zr = c.z0 + 0.09, zf = c.z1 - 0.09;
  if (top - f < 0.45 || zf - zr < 0.7 || hx < 0.4) return null;
  return { hx, f, top, zr, zf };
}
/** z of the middle of the front seat cushion (model units, backrest 0.25 behind it), or null when the car has no interior */
export function frontSeat(nm: NewModel): number | null {
  const ib = interiorBox(nm), w = nm.wind; if (!ib || nm.len > 8) return null;
  return Math.max(ib.zr + 0.31, Math.min(Math.min(ib.zf - 0.22, w ? w.lo[2] - 0.25 : ib.zf - 0.22) - 0.5, (ib.zf + ib.zr) / 2 + (ib.zf - ib.zr) * 0.05));
}
const tag = (g: THREE.BufferGeometry, part: string) => { g.userData.part = part; return g; };

/** All baked LOD0 details of a car, in model units (GLB frame). Geometries carry userData.part = interior | wiper | exhaust | plate (for tests). */
export function buildDetail(nm: NewModel): THREE.BufferGeometry[] {
  const out: THREE.BufferGeometry[] = [];
  // colours are sRGB hex -> linear on bake: keep them clearly lit (seat albedo >= 0.25 linear), floor dark, dash charcoal
  const seat = [0xb4b4b8, 0xcfa574, 0xd0606e][Math.floor(Math.random() * 3)], floorCol = 0x3a3b40, dashCol = 0x55565c;
  const ib = VEHICLE_DETAIL.interior ? interiorBox(nm) : null, w = nm.wind, c = cabinOf(nm);
  if (ib && c) { // OPEN cabin: floor pan, low door cards (never above the glass sill), dash below the windscreen base, separate seats with gaps. No roof liner / rear wall.
    const { hx, f, zr, zf } = ib, sill = c.y0 - 0.03, cl = zf - zr, zm = (zf + zr) / 2, I = (g: THREE.BufferGeometry) => tag(g, 'interior');
    const maxTop = c.y1 - 0.16, bus = nm.len > 8;
    out.push(I(box(hx * 2, 0.04, cl, 0, f + 0.02, zm, floorCol)));                                                      // floor pan
    const ch = Math.max(0.1, sill - f - 0.02);
    out.push(I(box(0.05, ch, cl, hx - 0.025, f + 0.04 + ch / 2, zm, floorCol)), I(box(0.05, ch, cl, -hx + 0.025, f + 0.04 + ch / 2, zm, floorCol))); // door cards
    const dashZ = Math.min(zf - 0.22, w ? w.lo[2] - 0.25 : zf - 0.22), dashTop = Math.min(sill - 0.03, (w ? w.lo[1] - 0.04 : sill)), dashH = Math.max(0.15, dashTop - f - 0.04);
    out.push(I(box(hx * 2 - 0.1, dashH, 0.4, 0, f + 0.04 + dashH / 2, dashZ, dashCol)));                                // dash / cowl
    const sw = hx * 0.78, sy = Math.min(f + 0.24, maxTop - 0.45); let seats = 0;
    const seatAt = (x: number, z: number) => {
      if (z - 0.3 < zr || z + 0.21 > dashZ - 0.17) return;
      const room = maxTop - (sy + 0.06), bh = Math.min(0.5, room * 0.78), hd = Math.min(0.14, room - bh), wd = Math.min(sw, 0.5);
      if (bh < 0.2) return;
      seats++;
      out.push(I(box(wd, 0.12, 0.42, x, sy, z, seat)), I(box(wd, bh, 0.1, x, sy + 0.06 + bh / 2, z - 0.25, seat)));       // cushion + back
      if (hd > 0.05) out.push(I(box(wd * 0.45, hd, 0.08, x, sy + 0.06 + bh + hd / 2, z - 0.25, seat)));                   // headrest
      out.push(I(box(0.12, sy - f - 0.04, 0.3, x, (sy + f + 0.04) / 2 - 0.02, z - 0.05, floorCol)));                       // seat pedestal
    };
    if (bus) {
      for (let z = zr + 0.9; z < dashZ - 1.0; z += 1.0) for (const x of [-hx * 0.62, -hx * 0.3, hx * 0.3, hx * 0.62]) seatAt(x, z); // two seats each side, aisle in the middle
      const ry = Math.min(maxTop, c.y1 - 0.2);
      for (const x of [-hx * 0.12, hx * 0.12]) out.push(I(bake(new THREE.CylinderGeometry(0.018, 0.018, cl - 1.2, 6).rotateX(Math.PI / 2).translate(x, ry, zm - 0.4), 0xb8bcc4))); // grab rails
      seatAt(hx * 0.5, dashZ - 0.62);
    } else {
      const rz = zr + Math.min(cl * 0.22, 0.7), fz = Math.max(zr + 0.31, Math.min(dashZ - 0.5, zm + cl * 0.05));
      for (const x of [-hx * 0.5, hx * 0.5]) { seatAt(x, fz); if (fz - rz > 0.6) seatAt(x, rz); }
    }
    if (!seats) { for (let i = out.length - 1; i >= 0; i--) if (out[i].userData.part === 'interior') out.splice(i, 1); } // no room for seats -> no interior at all
    else out.push(I(bake(new THREE.TorusGeometry(0.16, 0.02, 6, 14).rotateX(-0.9).translate(hx * 0.5, f + dashH + 0.1, dashZ - 0.3), 0x9a9ea4)));  // steering wheel (driver at +X)
  }
  if (w && VEHICLE_DETAIL.interior) { // wipers
    const d = new THREE.Vector3(0, w.hi[1] - w.lo[1], w.hi[2] - w.lo[2]).normalize(), th = Math.atan2(d.y, -d.z);
    for (const sx of [-0.3, 0.12]) out.push(tag(bake(new THREE.BoxGeometry(0.5, 0.012, 0.025).rotateX(th).translate(sx * w.x * 1.4 + w.x * 0.2, w.lo[1] + d.y * 0.1 + 0.01, w.lo[2] + d.z * 0.1 + 0.012), 0x050506), 'wiper'));
  }
  if (nm.len > 8 && nm.url.includes('bus') && !nm.hero) { // 'HB TRANSIT' livery: side stripes (side panel surface measured at |x| = 1.12) + destination board above the windscreen
    const L = (g: THREE.BufferGeometry) => tag(g, 'livery');
    for (const sx of [-1, 1]) {
      out.push(L(box(0.02, 0.2, 9.6, sx * 1.127, 1.3, -0.8, 0xe8742a)), L(box(0.02, 0.07, 9.6, sx * 1.127, 1.1, -0.8, 0x1d8f8f)));
    }
    if (w) {
      const zb = w.hi[2] + 0.03, yb = w.hi[1] + 0.12;
      out.push(L(box(1.5, 0.2, 0.08, 0, yb, zb, 0x0d0f12)));
      for (let i = 0; i < 7; i++) out.push(L(box(0.1, 0.05, 0.02, -0.55 + i * 0.18, yb, zb + 0.045, 0xffb020))); // amber "text" dots
    }
  }
  if (nm.len < 7.5 && !nm.hero) for (const sx of [-1, 1]) // exhaust tips
    out.push(tag(bake(new THREE.CylinderGeometry(0.035, 0.04, 0.14, 8).rotateX(Math.PI / 2).translate(sx * Math.max(0.35, nm.tail[0] * 0.55), Math.max(0.26, nm.wr * 0.75), -nm.len / 2 + 0.03), 0x6b6d72), 'exhaust'));
  if (VEHICLE_DETAIL.plates) { // licence plates ON the nose / tail surface (nm.plate), random atlas cell per car, 4.5:1 like a real plate
    const cell = () => Math.floor(Math.random() * 15), P = nm.plate;
    // a plate is only baked where the measured surface is within 7 cm of the body's end plane (it sits ON the measured surface) (recessed / bumper-less ends would leave it floating)
    if (nm.hero || nm.len / 2 - P.fz <= 0.07) out.push(tag(bake(new THREE.PlaneGeometry(0.52, 0.115).translate(0, P.fy, P.fz + 0.012), 0xffffff, cell()), 'plate'));
    if (nm.hero || nm.len / 2 + P.rz <= 0.07) out.push(tag(bake(new THREE.PlaneGeometry(0.52, 0.115).rotateY(Math.PI).translate(0, P.ry, P.rz - 0.012), 0xffffff, cell()), 'plate'));
  }
  return out;
}

/** Merge colour-baked geometries into one (all must carry position/normal/colour/uv, indexed). */
export function mergeBaked(list: THREE.BufferGeometry[]): THREE.BufferGeometry | null { return list.length ? mergeGeometries(list, false) : null; }

// ---------------- 4 wheels in ONE mesh: spin / steer / suspension in the vertex shader (uWC centres, uWQ quaternions) ----------------
export interface WheelMat extends THREE.MeshStandardMaterial { userData: { uWC: THREE.Vector3[]; uWQ: THREE.Vector4[] } }
export function makeWheelMaterial(): WheelMat {
  const uWC = Array.from({ length: 4 }, () => new THREE.Vector3()), uWQ = Array.from({ length: 4 }, () => new THREE.Vector4(0, 0, 0, 1));
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 }) as WheelMat;
  m.userData = { uWC, uWQ };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWC = { value: uWC }; sh.uniforms.uWQ = { value: uWQ };
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'attribute vec4 aC;\nuniform vec3 uWC[4];\nuniform vec4 uWQ[4];\nvec3 qrot( vec4 q, vec3 v ) { return v + 2.0 * cross( q.xyz, cross( q.xyz, v ) + q.w * v ); }\nvoid main() {')
      .replace('#include <beginnormal_vertex>', 'int wi = int( aC.w + 0.5 );\nvec4 wq = uWQ[wi];\nvec3 objectNormal = qrot( wq, vec3( normal ) );')
      .replace('#include <begin_vertex>', 'vec3 transformed = uWC[wi] + qrot( wq, position - aC.xyz );');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nfloat rimK = smoothstep( 0.05, 0.12, dot( vColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) ) );\nroughnessFactor = mix( 0.92, 0.28, rimK );')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix( 0.0, 0.92, rimK );');
  };
  m.customProgramCacheKey = () => 'havoc-wheel-merged';
  return m;
}
/**
 * `parts[i]` = wheel i geometry local to its hub (model units, vertex-coloured). Each gets a brake disc, is scaled (sx,sy,sz) about the hub and placed at its
 * rest centre; aC = (rest centre, wheel index) lets the shader rotate it about the hub and move it to the live position.
 */
export const WHEEL_TYRE = 0x0b0b0c, WHEEL_RIM = 0x7a7d85;
/** tyre = near-black rubber, everything bright (the source rim colour) = one gunmetal alloy colour */
export function recolourWheel(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const c = g.attributes.color as THREE.BufferAttribute, tyre = new THREE.Color(WHEEL_TYRE), rim = new THREE.Color(WHEEL_RIM);
  for (let i = 0; i < c.count; i++) { const l = 0.2126 * c.getX(i) + 0.7152 * c.getY(i) + 0.0722 * c.getZ(i); const k = l > 0.12 ? rim : tyre; c.setXYZ(i, k.r, k.g, k.b); }
  return g;
}
const wheelSets = new Map<string, THREE.BufferGeometry>(); // code-built cars: one wheel set per kind, shared
export function mergeWheels(parts: THREE.BufferGeometry[], rest: THREE.Vector3[], scale: [number, number, number][], nm: NewModel, mat: WheelMat, key = ''): THREE.Mesh | null {
  const old = key ? wheelSets.get(key) : undefined;
  if (old) { const m = new THREE.Mesh(old, mat); m.frustumCulled = false; m.castShadow = false; m.receiveShadow = true; return m; }
  const geos: THREE.BufferGeometry[] = [];
  parts.forEach((p, i) => {
    const side = i % 2 === 0 ? 1 : -1, r = i < 2 ? nm.wr : nm.wrr;
    const disc = bake(new THREE.CylinderGeometry(r * 0.72, r * 0.72, 0.025, 14).rotateZ(Math.PI / 2).translate(-side * nm.ww * 0.28, 0, 0), 0x55575c);
    // dark rubber sidewall rings on both faces (the source models' rim discs are big and bright, which read as white drums)
    const ring = (sx: number) => bake(new THREE.RingGeometry(r * 0.66, r * 0.995, 20).rotateY(sx > 0 ? Math.PI / 2 : -Math.PI / 2).translate(sx * (nm.ww / 2 + 0.003), 0, 0), WHEEL_TYRE);
    const g = nm.hero ? p.clone() : mergeGeometries([recolourWheel(p.clone()), disc, ring(1), ring(-1)], false); // code-built wheels bring their own disc and side walls
    if (!g) return;
    g.applyMatrix4(new THREE.Matrix4().makeScale(...scale[i]));
    g.translate(rest[i].x, rest[i].y, rest[i].z);
    const n = g.attributes.position.count, aC = new Float32Array(n * 4);
    for (let k = 0; k < n; k++) aC.set([rest[i].x, rest[i].y, rest[i].z, i], k * 4);
    g.setAttribute('aC', new THREE.BufferAttribute(aC, 4));
    g.deleteAttribute('uv');
    geos.push(g);
  });
  const merged = geos.length ? mergeGeometries(geos, false) : null;
  if (!merged) return null;
  if (key) { merged.userData.shared = true; wheelSets.set(key, merged); }
  const m = new THREE.Mesh(merged, mat);
  m.frustumCulled = false; m.castShadow = false; m.receiveShadow = true;
  return m;
}

// ---------------- per-car glass: semi-transparent tint (interior visible), crack overlay driven by uCrack ----------------
export interface GlassMat extends THREE.MeshPhysicalMaterial { userData: { uCrack: { value: number } } }
export function makeGlass(): GlassMat {
  const uCrack = { value: 0 };
  const m = new THREE.MeshPhysicalMaterial({ color: 0x0a1219, roughness: 0.05, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: 2.4, transparent: true, opacity: 0.4, depthWrite: false }) as GlassMat;
  m.userData = { uCrack };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uCrack = uCrack;
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'varying vec3 vGP;\nvoid main() {').replace('#include <begin_vertex>', '#include <begin_vertex>\nvGP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float uCrack;\nvarying vec3 vGP;\nfloat vGck = 0.0;\nvoid main() {').replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
      if ( uCrack > 0.01 ) {
        vec2 cp = ( vGP.xz + vGP.y * 0.6 ) * 5.0, ip = floor( cp ), fp = fract( cp );
        float d1 = 9.0, d2 = 9.0;
        for ( int j = -1; j <= 1; j ++ ) for ( int i = -1; i <= 1; i ++ ) {
          vec2 g = vec2( float( i ), float( j ) );
          vec2 o = fract( sin( vec2( dot( ip + g, vec2( 127.1, 311.7 ) ), dot( ip + g, vec2( 269.5, 183.3 ) ) ) ) * 43758.5453 );
          float d = dot( g + o - fp, g + o - fp );
          if ( d < d1 ) { d2 = d1; d1 = d; } else if ( d < d2 ) d2 = d;
        }
        // thin hairlines only: width ~1.5 px via fwidth, glass elsewhere stays untouched (alpha 0.4, no tint)
        float eg = sqrt( d2 ) - sqrt( d1 ), fw = max( fwidth( eg ), 1e-4 );
        float edge = 1.0 - smoothstep( fw * 0.6, fw * 1.6, eg );
        float shown = step( fract( sin( dot( floor( cp * 0.5 ), vec2( 12.9, 78.2 ) ) ) * 437.5 ), uCrack );
        vGck = edge * shown * smoothstep( 0.0, 0.3, uCrack );
        diffuseColor.a = max( diffuseColor.a, 0.6 * vGck );
      }`).replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += vec3( 0.55 ) * vGck;');
  };
  m.customProgramCacheKey = () => 'havoc-glass-crack-v2';
  return m;
}

// ---------------- paint extras: wear, seam lines, dent zones ----------------
export function configurePaint(m: THREE.Material, nm: NewModel, wear: number) {
  const ex = m.userData.paintExtra as PaintExtra | undefined;
  if (!ex) return;
  ex.uWear.value = wear;
  const c = nm.hero ? null : nm.cabin, w = nm.hero ? null : nm.wind; // code-built cars have modelled shut lines
  ex.uDims.value.set(nm.len / 2, nm.wid * 0.45, w ? w.lo[2] : 99, 0);
  if (c) { const cl = c.z1 - c.z0; ex.uSeam.value.set(c.z0 + cl * 0.88, c.z0 + cl * 0.5, c.z0 + cl * 0.12, c.y0 + 0.02); }
}
/** zones: [front, rear, left(+X), right(-X)] each 0..1. Call on every paint / livery material of the car. */
export function setDentState(mats: THREE.Material[], zones: [number, number, number, number]) {
  for (const m of mats) (m.userData.paintExtra as PaintExtra | undefined)?.uDent.value.set(zones[0], zones[1], zones[2], zones[3]);
}
/** per-kind dirt: taxis / trucks dirtier, sports cars cleaner, others random */
export function wearFor(kind: string): number {
  const r = Math.random();
  if (/taxi|truck|delivery|garbage|bus|tractor/.test(kind)) return 0.55 + r * 0.45;
  if (/sports|race|police|suv-luxury/.test(kind)) return r * 0.4;
  return r;
}
