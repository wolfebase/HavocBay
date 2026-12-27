import * as THREE from 'three';

/**
 * Vehicle look: clear-coated car paint (shared shader patch, one program for every car), glass/trim/lamp classification of the
 * Kenney colormap atlas texels, grime + damage, rubber/alloy wheels, contact-shadow blob, licence plates and night beams.
 * Atlas layout (8x8 cells of 64px, glTF uv v=0 at top): body panels = grey cell u3, dark trim/glass = cells u1..u2 rows 4-5,
 * tail lamps = red/orange cells u6 rows 2-3, headlamps = white cell u6 rows 4-5.
 */

/** ~16 real-world colours: [hex, metalness]. */
export const PAINT_PALETTE: [number, number][] = [
  [0xb3121b, 0.55], [0x14306f, 0.65], [0xeeeeee, 0.25], [0x0d0e10, 0.7], [0x1f5a3a, 0.6], [0xd5640d, 0.5], [0x4a1f7a, 0.65], [0xaeb4bb, 0.85],
  [0x0e5d6a, 0.6], [0xe3b712, 0.45], [0x6d1230, 0.65], [0x2e3238, 0.8], [0x8c8f94, 0.85], [0xf3efe4, 0.3], [0x6a4a2e, 0.6], [0x1b4a9c, 0.6],
];
export function pickPaint(): number { return PAINT_PALETTE[Math.floor(Math.random() * PAINT_PALETTE.length)][0]; }
function metalFor(hex: number): number { const p = PAINT_PALETTE.find((q) => q[0] === hex); return p ? p[1] : 0.55; }

const MATTE = new Set(['delivery', 'delivery-flat', 'truck', 'truck-flat', 'garbage-truck', 'tractor', 'tractor-police', 'tractor-shovel']);
const SEMI = new Set(['van', 'suv']);
const PEARL = new Set(['sedan-sports', 'race', 'race-future', 'hatchback-sports']);
/** Models whose red atlas texels are livery/body, not tail lamps. */
const NO_RED_LAMP = new Set(['firetruck', 'ambulance', 'garbage-truck', 'tractor', 'tractor-police', 'tractor-shovel', 'taxi']);

/** Extra per-car uniforms (named-model path, VehicleNew.ts): wear 0 clean..1 dusty, dent zones (front, rear, left, right 0..1), dims (half length, half width, bonnet z), seam z's + belt y. */
export interface PaintExtra { uWear: THREE.IUniform<number>; uDent: THREE.IUniform<THREE.Vector4>; uDims: THREE.IUniform<THREE.Vector4>; uSeam: THREE.IUniform<THREE.Vector4>; /** last two side hits: place on the body and radius, 0 = none (fx/BodyDents.ts) */ uScrape: THREE.IUniform<THREE.Vector4[]>; }
export interface PaintUniforms { uDamage: THREE.IUniform<number>; uHead: THREE.IUniform<number>; uBrake: THREE.IUniform<number>; uLampR: THREE.IUniform<number>; }

/** named=true: GLB uses role-named materials (no atlas) - this material is already known to be body paint, so paintMask is 1 everywhere. */
// named-model only: dents. Displacement depends ONLY on the vertex position (flat-shaded low-poly meshes duplicate vertices with different normals,
// so a normal-based push would tear the mesh into shards) and is capped: DENT_K sums to ~10.5 cm in model units (x scale <= 1.12 => < 12 cm).
export const DENT_K = { pushA: 0.02, pushB: 0.035, crz: 0.03, crx: 0.02 };
const DENT_VERT = /* glsl */ `
  {
    float zf = clamp( ( position.z / uDims.x - 0.35 ) / 0.65, 0.0, 1.0 ), zr = clamp( ( -position.z / uDims.x - 0.35 ) / 0.65, 0.0, 1.0 );
    float xl = clamp( ( position.x / uDims.y - 0.45 ) / 0.55, 0.0, 1.0 ), xr = clamp( ( -position.x / uDims.y - 0.45 ) / 0.55, 0.0, 1.0 );
    float real = 1.0 - uDims.w; // 0: this car has moved points of its own (fx/BodyDents.ts)
    float dw = clamp( uDent.x * zf + uDent.y * zr + uDent.z * xl + uDent.w * xr, 0.0, 1.0 ) * real;
    float dn = sin( position.x * 9.1 + position.z * 7.3 ) * sin( position.y * 8.7 + position.z * 5.1 + 1.3 ) * 0.5 + 0.5;
    vec3 dd = normalize( vec3( 0.0, 0.9, 0.0 ) - position + vec3( 0.0001 ) );
    transformed += dd * dw * ( ${DENT_K.pushA} + ${DENT_K.pushB} * dn );
    transformed.z -= real * ( zf * uDent.x - zr * uDent.y ) * ${DENT_K.crz} * dn;
    transformed.x -= real * ( xl * uDent.z - xr * uDent.w ) * ${DENT_K.crx} * dn;
  }`;
/** JS mirror of DENT_VERT (used by tools/test-vehicle-detail.mjs): displacement of a model-space point for dent zones [front, rear, left, right]. */
export function dentOffset(p: [number, number, number], d: [number, number, number, number], hl: number, hw: number): [number, number, number] {
  const cl = (v: number) => Math.min(1, Math.max(0, v));
  const zf = cl((p[2] / hl - 0.35) / 0.65), zr = cl((-p[2] / hl - 0.35) / 0.65), xl = cl((p[0] / hw - 0.45) / 0.55), xr = cl((-p[0] / hw - 0.45) / 0.55);
  const dw = cl(d[0] * zf + d[1] * zr + d[2] * xl + d[3] * xr);
  const dn = Math.sin(p[0] * 9.1 + p[2] * 7.3) * Math.sin(p[1] * 8.7 + p[2] * 5.1 + 1.3) * 0.5 + 0.5;
  let x = -p[0], y = 0.9 - p[1], z = -p[2]; const l = Math.hypot(x + 1e-4, y + 1e-4, z + 1e-4); x = (x + 1e-4) / l; y = (y + 1e-4) / l; z = (z + 1e-4) / l;
  const k = dw * (DENT_K.pushA + DENT_K.pushB * dn);
  return [x * k - (xl * d[2] - xr * d[3]) * DENT_K.crx * dn, y * k, z * k - (zf * d[0] - zr * d[1]) * DENT_K.crz * dn];
}
// named-model only: door / bonnet seam lines, dust on up-facing panels (uWear), scuffs where dented
const SCRAPE = (() => { try { return new URLSearchParams(location.search).get('scrape') !== '0'; } catch { return true; } })();
const SCRAPE_FRAG = /* glsl */ `
    // side hit: single scratches along the slide, each with its own height, length, width and gaps. Primer only where it was hit hardest, round it the paint is just duller.
    // uScrape.w = +-( radius + 10 * slide 0..9 ), sign = which way along the car the other thing went
    float spx = fwidth( vObjP.y ) + 0.0004;
    for ( int i = 0; i < 2; i ++ ) {
      vec4 sc = uScrape[ i ];
      if ( abs( sc.w ) < 0.01 ) continue;
      float sl = floor( abs( sc.w ) * 0.1 ), sr = abs( sc.w ) - 10.0 * sl, q = ( vObjP.z - sc.z ) * sign( sc.w ), h = vObjP.y - sc.y; sl /= 9.0;
      if ( abs( h ) > sr || abs( q ) > sr * 2.6 ) continue;
      float on = step( 0.25, abs( vObjN.x ) ), core = exp( - ( q * q * 5.0 + h * h * 14.0 ) / ( sr * sr ) ), bare = 0.0, fine = 0.0;
      for ( int j = 0; j < 20; j ++ ) {
        vec4 r = fract( sin( vec4( 12.9, 78.2, 37.7, 93.9 ) * ( float( j ) + 1.0 + fract( sc.z * 3.7 + sc.y * 9.1 ) ) ) * 43758.5 );
        float len = sr * mix( 0.25, 2.1, r.y * r.y ) * mix( 0.35, 1.0, sl ), t = ( q + sr * mix( 0.05, 0.75, r.z ) ) / len;
        if ( t < 0.0 || t > 1.0 ) continue;
        float c = r.x * 2.0 - 1.0, y0 = c * pow( abs( c ), 1.6 ) * 0.62 * sr, d = abs( h - y0 - ( r.w - 0.5 ) * 0.09 * q - 0.004 * sin( q * 8.0 + r.x * 40.0 ) );
        float ends = smoothstep( 0.0, 0.1, t ) * ( 1.0 - smoothstep( 0.3, 1.0, t ) ), wr = fract( r.w * 7.3 ), wd = mix( 0.0014, 0.0055, wr * wr ) * ( 0.4 + 0.6 * ends );
        float gap = smoothstep( -1.1, 0.5, sin( q * mix( 3.0, 9.0, r.z ) + r.y * 30.0 ) + 0.6 * sin( q * mix( 13.0, 29.0, r.x ) + r.x * 60.0 ) + 0.35 * sin( q * 71.0 + r.w * 50.0 ) );
        float ln = ( 1.0 - smoothstep( wd, wd + spx, d ) ) * min( 1.0, 2.0 * wd / spx + 0.15 ) * ends * gap;
        fine = max( fine, ln ); bare = max( bare, ln * step( 0.3, r.y ) );
      }
      vec3 pc = diffuseColor.rgb;
      pc = mix( pc, pc * 0.88 + 0.035, core * on * 0.8 );
      pc = mix( pc, vec3( 0.36 ), fine * on * 0.42 ); // lighter on dark paint, darker on white
      diffuseColor.rgb = mix( pc, vec3( 0.40, 0.39, 0.37 ), bare * on * smoothstep( 0.25, 0.7, core ) * 0.9 );
    }`;
const DETAIL_FRAG = /* glsl */ `
  {
    float side = step( 0.6, abs( vObjN.x ) ) * step( 0.35, vObjP.y ) * step( vObjP.y, uSeam.w );
    float dz = min( abs( vObjP.z - uSeam.x ), min( abs( vObjP.z - uSeam.y ), abs( vObjP.z - uSeam.z ) ) );
    float seam = side * ( 1.0 - smoothstep( 0.004, 0.014, dz ) ) + step( 0.5, vObjN.y ) * ( 1.0 - smoothstep( 0.004, 0.014, abs( vObjP.z - uDims.z ) ) );
    diffuseColor.rgb *= 1.0 - 0.45 * clamp( seam, 0.0, 1.0 );
    float dust = max( 0.0, uWear - 0.45 ) * 0.5 * ( 0.4 + 0.6 * max( vObjN.y, 0.0 ) );
    diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.62, 0.56, 0.46 ) * 0.55, dust );
    // dent scuffing: LOW-frequency soft noise (a ~0.35 m sine product reads as a checkerboard on big flat panels), max 25% darkening
    float dentN = 0.6 + 0.4 * sin( vObjP.x * 2.3 + vObjP.z * 1.7 ) * sin( vObjP.y * 3.1 + vObjP.z * 1.1 );
    diffuseColor.rgb *= 1.0 - 0.25 * clamp( uDent.x + uDent.y + uDent.z + uDent.w, 0.0, 1.0 ) * dentN;
${SCRAPE ? SCRAPE_FRAG : ''}
  }`;

// named-model only: folded sheet metal where the car was hit. The surface moves at most 12 cm (lamps and bumpers do not move with it), so the folds
// are in the light: the normal follows a creased height field, deeper the harder the hit. Costs nothing on an undamaged car. Off by default, on with ?crumple=1: it compiles, but in pictures (12-24) it was no clear gain over the plain dents.
const CRUMPLE = (() => { try { return new URLSearchParams(location.search).get('crumple') === '1'; } catch { return false; } })();
const CRUMPLE_FRAG = /* glsl */ `
  float cw = 0.0;
  {
    cw = clamp( uDent.x * smoothstep( 0.3, 0.95, vObjP.z / uDims.x ) + uDent.y * smoothstep( 0.3, 0.95, -vObjP.z / uDims.x )
      + uDent.z * smoothstep( 0.5, 0.95, vObjP.x / uDims.y ) + uDent.w * smoothstep( 0.5, 0.95, -vObjP.x / uDims.y ), 0.0, 1.0 );
    if ( cw > 0.02 ) {
      vec3 q = vObjP + 0.12 * sin( vObjP.zxy * 4.3 + 1.1 );
      float ch = abs( sin( q.x * 5.1 + q.z * 3.7 ) ) * 0.6 + abs( sin( q.z * 7.9 - q.y * 6.3 + 0.8 ) ) * 0.4 + abs( sin( q.y * 9.7 + q.x * 4.1 ) ) * 0.3;
      vec3 sx = dFdx( - vViewPosition ), sy = dFdy( - vViewPosition );
      vec3 r1 = cross( sy, normal ), r2 = cross( normal, sx );
      float fd = dot( sx, r1 );
      vec3 gr = sign( fd ) * ( dFdx( ch ) * r1 + dFdy( ch ) * r2 ) * 0.05 * cw;
      float lim = abs( fd ) * 0.9; float gl = length( gr ); if ( gl > lim ) gr *= lim / gl; // never past about 42 degrees, no sparkle far away
      normal = normalize( abs( fd ) * normal - gr );
    }
  }`;

export function makePaintMaterial(paint: number | undefined, model = '', named = false): THREE.MeshPhysicalMaterial {
  const uPaint = { value: paint === undefined ? 0 : 1 };
  const un: PaintUniforms = { uDamage: { value: 0 }, uHead: { value: 0.1 }, uBrake: { value: 0.3 }, uLampR: { value: NO_RED_LAMP.has(model) ? 0 : 1 } };
  const matte = MATTE.has(model), semi = SEMI.has(model);
  const m = new THREE.MeshPhysicalMaterial({
    color: paint ?? 0xffffff,
    roughness: matte ? 0.62 : semi ? 0.4 : 0.3,
    metalness: paint !== undefined ? (matte ? 0.12 : metalFor(paint)) : 0.3,
    clearcoat: matte ? 0.15 : semi ? 0.7 : 1,
    clearcoatRoughness: matte ? 0.4 : 0.06,
    envMapIntensity: matte ? 0.9 : 1.4,
  });
  if (PEARL.has(model) && paint !== undefined) { m.sheen = 1; m.sheenRoughness = 0.35; m.sheenColor = new THREE.Color(paint).offsetHSL(0.12, 0.2, 0.25); }
  const ex: PaintExtra = { uWear: { value: 0.5 }, uDent: { value: new THREE.Vector4() }, uDims: { value: new THREE.Vector4(2, 1, 1, 0) }, uSeam: { value: new THREE.Vector4(99, 99, 99, 0) }, uScrape: { value: [new THREE.Vector4(0, 0, 0, 0), new THREE.Vector4(0, 0, 0, 0)] } };
  m.userData.paintUniforms = un; m.userData.paintExtra = ex;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPaint = uPaint;
    Object.assign(sh.uniforms, un, ex);
    sh.vertexShader = sh.vertexShader
      .replace('void main() {', 'varying vec3 vObjP;\nvarying vec3 vObjN;\nuniform vec4 uDent;\nuniform vec4 uDims;\nvoid main() {')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObjP = position;\nvObjN = objectNormal;' + (named ? DENT_VERT : ''));
    sh.fragmentShader = sh.fragmentShader
      .replace('void main() {', 'uniform float uPaint;\nuniform float uDamage;\nuniform float uHead;\nuniform float uBrake;\nuniform float uLampR;\nuniform float uWear;\nuniform vec4 uDent;\nuniform vec4 uDims;\nuniform vec4 uSeam;\nuniform vec4 uScrape[ 2 ];\nvarying vec3 vObjP;\nvarying vec3 vObjN;\nvoid main() {')
      .replace('#include <map_fragment>', /* glsl */ `
        float paintMask = ${named ? '1.0' : '0.0'}, glassMask = 0.0, trimMask = 0.0, lampR = 0.0, lampW = 0.0;
        #ifdef USE_MAP
          vec4 sd = texture2D( map, vMapUv );
          float lum = dot( sd.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
          float mxc = max( sd.r, max( sd.g, sd.b ) ), mnc = min( sd.r, min( sd.g, sd.b ) );
          float sat = ( mxc - mnc ) / max( mxc, 1e-3 );
          paintMask = smoothstep( 0.07, 0.14, lum ) * ( 1.0 - smoothstep( 0.30, 0.50, sat ) ) * ( 1.0 - smoothstep( 0.8, 0.9, lum ) );
          vec3 painted = diffuse * clamp( lum / 0.17, 0.0, 1.6 );
          vec3 plain = sd.rgb * mix( diffuse, vec3( 1.0 ), step( 0.5, uPaint ) );
          diffuseColor.rgb = mix( plain, painted, paintMask * uPaint );
          float darkT = ( 1.0 - smoothstep( 0.05, 0.09, lum ) ) * ( 1.0 - smoothstep( 0.25, 0.4, sat ) );
          float upperZ = smoothstep( 0.43, 0.50, vObjP.y );
          glassMask = darkT * upperZ;
          trimMask = darkT * ( 1.0 - upperZ );
          lampR = smoothstep( 0.35, 0.5, sd.r ) * ( 1.0 - smoothstep( 0.10, 0.22, sd.g ) ) * uLampR;
          lampW = step( 0.75, vMapUv.x ) * step( vMapUv.x, 0.875 ) * step( 0.5, vMapUv.y ) * step( vMapUv.y, 0.75 ) * step( 0.6, lum );
          diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.012, 0.018, 0.026 ), glassMask );
          diffuseColor.rgb *= mix( 1.0, 0.8, trimMask );
        #endif
        float grime = ( 1.0 - smoothstep( 0.05, 0.30, vObjP.y ) ) * ( 1.0 - glassMask ) * ( 0.35 + 1.3 * uWear ); // uWear 0.5 (default) = unchanged
        diffuseColor.rgb = mix( diffuseColor.rgb, diffuseColor.rgb * vec3( 0.55, 0.47, 0.38 ), grime * 0.75 );
        float dmgN = sin( vObjP.x * 17.0 ) * sin( vObjP.y * 13.0 + 1.7 ) * sin( vObjP.z * 19.0 + 0.6 ) * 0.5 + 0.5;
        float dmg = clamp( uDamage * 1.7 - dmgN * 0.8, 0.0, 1.0 ) * ( 1.0 - glassMask );
        diffuseColor.rgb *= 1.0 - dmg * 0.8;${named ? DETAIL_FRAG : ''}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix( 0.12, roughnessFactor, paintMask );
        roughnessFactor = mix( roughnessFactor, 0.03, glassMask );
        roughnessFactor = mix( roughnessFactor, 0.6, trimMask );
        roughnessFactor = mix( roughnessFactor, 0.85, dmg );`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        metalnessFactor = mix( 0.1, metalnessFactor, paintMask );
        metalnessFactor = mix( metalnessFactor, 0.0, max( glassMask, trimMask ) );
        metalnessFactor *= 1.0 - dmg * 0.6;`)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>' + (named && CRUMPLE ? CRUMPLE_FRAG : ''))
// folded paint has lost its lacquer: with it every fold mirrored the sky as a white stripe
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>' + (named && CRUMPLE ? '\n#ifdef USE_CLEARCOAT\n  material.clearcoat *= 1.0 - 0.85 * cw;\n#endif\n  material.roughness = mix( material.roughness, max( material.roughness, 0.55 ), cw );' : ''))
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3( 1.0, 0.1, 0.06 ) * lampR * uBrake + vec3( 1.0, 0.93, 0.75 ) * lampW * uHead;`);
  };
  m.customProgramCacheKey = () => (named ? 'havoc-vehicle-paint-named-v2' + (CRUMPLE ? '-crumple' : '') + (SCRAPE ? '-scrape' : '') : 'havoc-vehicle-paint-v2');
  return m;
}

/** Drive the shared-shader uniforms of a car's paint material. */
export function setPaintState(m: THREE.Material, health: number, head: number, brake: number) {
  const u = m.userData.paintUniforms as PaintUniforms | undefined;
  if (!u) return;
  u.uDamage.value = Math.min(1, Math.max(0, (70 - health) / 70));
  u.uHead.value = head;
  u.uBrake.value = brake * 0.35;
}

// ---------------- wheels: rubber + alloy, ONE shared material for every car ----------------
let wheelMat: THREE.MeshStandardMaterial | null = null;
export function getWheelMaterial(map: THREE.Texture | null): THREE.MeshStandardMaterial {
  if (wheelMat) return wheelMat;
  const m = new THREE.MeshStandardMaterial({ map, color: 0xffffff, roughness: 0.85, metalness: 0, envMapIntensity: 1 });
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <map_fragment>', `#include <map_fragment>
        float wl = dot( diffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
        float rim = smoothstep( 0.05, 0.12, wl );
        diffuseColor.rgb = mix( diffuseColor.rgb * 0.55, diffuseColor.rgb * 1.15 + vec3( 0.04 ), rim );`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = mix( 0.9, 0.26, rim );')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = mix( 0.0, 0.92, rim );');
  };
  m.customProgramCacheKey = () => 'havoc-wheel';
  wheelMat = m;
  return m;
}

// ---------------- contact shadow blob ----------------
function canvasTex(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void, srgb = true): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
let blobMat: THREE.MeshBasicMaterial | null = null;
const blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
export function makeBlob(hx: number, hz: number, cz: number, rideH: number): THREE.Mesh {
  if (!blobMat) {
    const tex = canvasTex(128, 128, (g) => {
      const gr = g.createRadialGradient(64, 64, 6, 64, 64, 62);
      gr.addColorStop(0, 'rgba(0,0,0,0.85)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.5)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
    }, false);
    blobMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  }
  const b = new THREE.Mesh(blobGeo, blobMat);
  b.scale.set(hx * 2.5, 1, hz * 2.5);
  b.position.set(0, -rideH + 0.03, cz);
  b.renderOrder = 1;
  return b;
}

// ---------------- licence plates (16 plates in one 512x256 atlas) ----------------
let plateMat: THREE.MeshStandardMaterial | null = null;
const plateGeos: THREE.PlaneGeometry[] = [];
function plateText(): string {
  const L = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const r = (s: string) => s[Math.floor(Math.random() * s.length)];
  return r(L) + r(L) + r(L) + ' ' + Math.floor(100 + Math.random() * 900);
}
export function makePlate(rearZ: number, y: number, flip: boolean): THREE.Mesh {
  if (!plateMat) {
    const tex = canvasTex(512, 256, (g) => {
      for (let i = 0; i < 16; i++) {
        const x = (i % 4) * 128, y0 = Math.floor(i / 4) * 64, yellow = i % 5 === 0;
        g.fillStyle = yellow ? '#e8c53a' : '#ecebe4'; g.fillRect(x, y0, 128, 64);
        g.strokeStyle = '#15171c'; g.lineWidth = 3; g.strokeRect(x + 3, y0 + 3, 122, 58);
        g.fillStyle = '#1c2f6b'; g.fillRect(x + 6, y0 + 6, 9, 52);
        g.fillStyle = '#15171c'; g.font = 'bold 34px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(plateText(), x + 71, y0 + 34);
      }
    });
    plateMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  }
  const idx = Math.floor(Math.random() * 16);
  let g = plateGeos[idx];
  if (!g) {
    g = new THREE.PlaneGeometry(0.22, 0.11);
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const cx = (idx % 4) / 4, cy = 1 - (Math.floor(idx / 4) + 1) / 4;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, cx + uv.getX(i) / 4, cy + uv.getY(i) / 4);
    plateGeos[idx] = g;
  }
  const p = new THREE.Mesh(g, plateMat);
  p.position.set(0, y, rearZ);
  if (flip) p.rotation.y = Math.PI;
  return p;
}

// ---------------- night beams (cheap additive, no real lights) ----------------
let beamMat: THREE.MeshBasicMaterial | null = null, glowMat: THREE.SpriteMaterial | null = null;
const beamGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(0, 0, 0.5);
export function makeBeam(z: number, groundY: number, width: number): THREE.Mesh {
  if (!beamMat) {
    const tex = canvasTex(64, 128, (g) => {
      const im = g.createImageData(64, 128);
      for (let y = 0; y < 128; y++) for (let x = 0; x < 64; x++) {
        const u = Math.abs(x / 63 - 0.5) * 2, v = y / 127; // v=0 near the car
        const a = Math.max(0, 1 - u * u) * Math.pow(1 - v, 1.5) * Math.min(1, v * 8 + 0.3);
        const o = (y * 64 + x) * 4; im.data[o] = 255; im.data[o + 1] = 244; im.data[o + 2] = 214; im.data[o + 3] = Math.floor(a * 255);
      }
      g.putImageData(im, 0, 0);
    });
    beamMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.32, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  }
  const b = new THREE.Mesh(beamGeo, beamMat);
  b.scale.set(width, 1, 13);
  b.position.set(0, groundY, z);
  b.visible = false; b.renderOrder = 2;
  return b;
}
export function makeTailGlow(x: number, y: number, z: number): THREE.Sprite {
  if (!glowMat) {
    const tex = canvasTex(64, 64, (g) => {
      const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,70,45,0.9)'); gr.addColorStop(0.22, 'rgba(255,40,25,0.42)'); gr.addColorStop(0.55, 'rgba(255,20,10,0.1)'); gr.addColorStop(1, 'rgba(255,0,0,0)');
      g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    });
    glowMat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.9 });
  }
  const s = new THREE.Sprite(glowMat);
  s.position.set(x, y, z); s.scale.setScalar(0.5); s.visible = false;
  return s;
}
/** where the picture is taken from (VehicleFx.tick sets it) */
export const lampEye = new THREE.Vector3();
const _gp = new THREE.Vector3(), _gf = new THREE.Vector3(), ease = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/**
 * The ONE place that sizes the glow of a rear lamp. `lamp` = size of the lamp itself (m), `on` 0 off, 1 running, 2 braking. By day the glow is hardly larger than
 * the lamp, at night three times; it goes when the lamp looks away from the camera and between 14 and 24 m (there the lamp itself is bright enough).
 */
export function setTailGlow(s: THREE.Sprite, pos: THREE.Vector3, quat: THREE.Quaternion, lamp: number, on: 0 | 1 | 2, night: number) {
  let size = 0;
  if (on) {
    _gp.copy(s.position).applyQuaternion(quat).add(pos).sub(lampEye).negate(); const d = _gp.length() || 1; _gf.set(0, 0, -1).applyQuaternion(quat);
    size = lamp * (on === 2 ? 1.5 + 1.5 * night : 1 + night) * ease(0.05, 0.45, _gp.dot(_gf) / d) * (1 - ease(14, 24, d));
    s.material.opacity = 0.3 + 0.45 * night; // shared by all cars: the hour is the same for everybody
  }
  s.visible = size > 0.03; if (s.visible) s.scale.setScalar(size);
}
/** Centre [x, y, z] and size of the lamps on the +X side of a body: the points marked `id` in aLamp close to the height the model card names. null = none marked */
export function lampSpot(g: THREE.BufferGeometry, id: number, nearY: number): [number, number, number, number] | null {
  const L = g.attributes.aLamp, p = g.attributes.position; if (!L) return null;
  let n = 0, x = 0, y = 0, z = Infinity, x0 = 9, x1 = -9, y0 = 9, y1 = -9;
  for (let i = 0; i < p.count; i++) { if (Math.round(L.getX(i)) !== id || p.getX(i) <= 0.05 || Math.abs(p.getY(i) - nearY) > 0.22) continue;
    const a = p.getX(i), b = p.getY(i); n++; x += a; y += b; z = Math.min(z, p.getZ(i)); x0 = Math.min(x0, a); x1 = Math.max(x1, a); y0 = Math.min(y0, b); y1 = Math.max(y1, b); }
  if (!n) return null; let zs = 0, m = 0; for (let i = 0; i < p.count; i++) if (Math.round(L.getX(i)) === id && p.getX(i) > 0.05 && Math.abs(p.getX(i) - x / n) < 0.12 && Math.abs(p.getY(i) - nearY) <= 0.22) { zs += p.getZ(i); m++; } // lamps wrap round the corner: the depth at their middle
  return [x / n, y / n, m ? zs / m : z, Math.min(0.2, Math.max(0.1, Math.min(x1 - x0, y1 - y0)))];
}
/** Centre of the front light bar's half with material slot `slot` (group index in the merged body) */
export function barSpot(g: THREE.BufferGeometry, slot: number): [number, number, number] | null {
  const q = g.groups.find((k) => k.materialIndex === slot), ix = g.index, p = g.attributes.position; if (!q || !ix) return null;
  let far = -Infinity; for (let i = q.start; i < q.start + q.count; i++) far = Math.max(far, p.getZ(ix.getX(i)));
  const b = new THREE.Box3(), v = new THREE.Vector3(); for (let i = q.start; i < q.start + q.count; i++) { v.fromBufferAttribute(p, ix.getX(i)); if (v.z > far - 0.45) b.expandByPoint(v); }
  b.getCenter(v); return [v.x, v.y, v.z];
}
