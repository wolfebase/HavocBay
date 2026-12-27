import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { VehicleSpec, Vehicle } from './Vehicle';
import { NEW_MODELS, KIND_MODEL, type NewModel } from './VehicleModelsNew';
import { makePaintMaterial, makeTailGlow, setTailGlow, lampEye } from './VehicleVisuals';
import { VEHICLE_DETAIL, plateAtlas, bake, makeGlass, setDentState, type WheelMat, type GlassMat } from './VehicleDetail';
import { globalUniforms } from '../render/Gfx';
import { heroModelFor } from './HeroCars';

/**
 * Named-material vehicle path (CC0 low-poly cars, see tools/convert_vehicle.py): materials are mapped BY NAME instead of the Kenney
 * atlas-texel classifier. Roles: paint | fixed__x (livery colour) | trim__x | glass | tire | rim | light_head | light_tail | siren_red | siren_blue.
 * LOD0 draws (paintable car): paint, glass, detail(trim+interior+plates, baked), head, tail, wheels(1) = 6. LOD1 (>60 m): ONE decimated mesh incl. static
 * wheels; LOD2 (>150 m): one <=300-tri impostor.
 */
export function newModelFor(kind: string): NewModel | undefined { const h = heroModelFor(kind); if (h) return h; const k = KIND_MODEL[kind]; return k ? NEW_MODELS[k] : undefined; }

/** LOD switch distances (m): 0 = full detail (<=5 draws), 1 = decimated paint+detail (<=3 draws), 2 = <=340-tri single-material impostor (1 draw; no interior) */
export const LOD_DIST = [0, 25, 90];
export interface NewFit {
  /** uniform model scale */ s: number;
  /** body lift (m) so the wheel arches stay centred on the (enlarged) wheels */ lift: number;
  /** wheel mesh radial / axial scale */ sw: number; swx: number;
  /** drawn tyre radius front / rear */ rwF: number; rwR: number;
}
/** Model length = physics box length * 1.06 for the old toy boxes; exactly 1:1 when the spec already uses REALISTIC_PHYS (box ~= native length). */
export function fitNew(spec: VehicleSpec, nm: NewModel): NewFit {
  const k = (2 * spec.hz) / nm.len > 0.97 ? 1 : 1.06;
  const s = (2 * spec.hz * k) / nm.len;
  const swF = THREE.MathUtils.clamp(spec.wheelRadius / (nm.wr * s), 0.85, 1.5);
  const swR = THREE.MathUtils.clamp(spec.wheelRadiusR / (nm.wrr * s), 0.85, 1.5);
  const sw = Math.max(swF, swR);
  return { s, lift: Math.max(0, (sw - 1) * nm.wr * s), sw, swx: Math.min(sw, 1.15), rwF: swF * nm.wr * s, rwR: swR * nm.wrr * s };
}

// ---------------- shared (one instance for every car) ----------------
let detail: THREE.MeshStandardMaterial | null = null, staticWheel: THREE.MeshStandardMaterial | null = null;
/** trim + small fixed colours + interior + plates of every car baked into ONE vertex-coloured, plate-atlas-textured material (one draw). */
export function sharedDetail() { return detail ??= new THREE.MeshStandardMaterial({ vertexColors: true, map: plateAtlas(), roughness: 0.6, metalness: 0.05, emissive: 0x303030 }); }
/**
 * PER-CAR detail material: same as sharedDetail but head / tail lamp faces (aLamp 2 / 1) glow through uniforms, so lamps no longer need their own draws
 * (userData.uLamp = {uTail, uHead}; VehicleFx forwards the intensities each frame).
 */
export function makeDetailMat() {
  const uTail = { value: 0 }, uHead = { value: 0.15 }, uPaintC = { value: new THREE.Color(0.5, 0.5, 0.5) }, uDark = { value: 1 };
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, map: plateAtlas(), roughness: 0.6, metalness: 0.05, emissive: 0x303030 });
  m.userData.uLamp = { uTail, uHead, uPaintC, uDark };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTail = uTail; sh.uniforms.uHead = uHead; sh.uniforms.uPaintC = uPaintC; sh.uniforms.uDark = uDark;
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute float aLamp;\nvarying float vLamp;\nvoid main() {\nvLamp = aLamp;');
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float uTail;\nuniform float uHead;\nuniform vec3 uPaintC;\nuniform float uDark;\nvarying float vLamp;\nvoid main() {')
      // aLamp 3 = gloss black, 4 = chrome, 5 = body paint of a far car, 6 = fixed livery colour (HeroCars.ts)
      .replace('#include <color_fragment>', '#include <color_fragment>\nif ( vLamp > 4.5 ) diffuseColor.rgb = vLamp < 5.5 ? uPaintC : diffuseColor.rgb * uDark;')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nif ( vLamp > 0.5 ) roughnessFactor = vLamp < 3.5 ? 0.12 : vLamp < 4.5 ? 0.16 : 0.3;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nif ( vLamp > 3.5 ) metalnessFactor = vLamp < 4.5 ? 0.95 : 0.3;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nif ( vLamp > 2.5 ) totalEmissiveRadiance = vec3( 0.0 );\ntotalEmissiveRadiance += vec3( 1.0, 0.025, 0.012 ) * uTail * step( 0.5, vLamp ) * step( vLamp, 1.5 ) + vec3( 1.0, 0.93, 0.75 ) * uHead * step( 1.5, vLamp ) * step( vLamp, 2.5 );');
  };
  m.customProgramCacheKey = () => 'havoc-detail-lamps-v2';
  return m;
}
/** static (non-spinning) tyre+rim parts inside a body (extra axles of 6-wheelers). */
function sharedStaticWheel() { return staticWheel ??= new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0.3 }); }

export type MergeMode = 'body' | 'wheel' | 'lod1' | 'single';

/** Per-vehicle material resolver for the named roles. */
export class NamedMats {
  paint: THREE.MeshPhysicalMaterial | null = null;
  /** livery (fixed-colour) paint materials: they get damage + wreck darkening like the body paint */
  liveries = new Map<string, THREE.MeshPhysicalMaterial>();
  paintMats: THREE.MeshPhysicalMaterial[] = [];
  red: THREE.MeshStandardMaterial | null = null;
  blue: THREE.MeshStandardMaterial | null = null;
  glass: GlassMat | null = null;
  wheelMat: WheelMat | null = null;
  /** this car's detail material: trim, small fixed colours, interior, plates, lamps (emissive via aLamp), glass at LOD1, static wheels */
  dm = makeDetailMat();
  /** a car built in code: the far model is drawn with the detail material (windows and lamps stay visible) */
  hero = false;
  constructor(private model: string, paintHex: number | undefined, public head: THREE.MeshStandardMaterial, private tail: THREE.Material) {
    if (paintHex !== undefined) { this.paint = makePaintMaterial(paintHex, model, true); this.paintMats.push(this.paint); }
  }
  private siren(emissive: number) { return new THREE.MeshStandardMaterial({ color: 0x1a1a1e, emissive, emissiveIntensity: 0, roughness: 0.4 }); }
  /** true when `m` is a material whose colour is carried by vertex colours */
  isBaked(m: THREE.Material) { return m === detail || m === staticWheel || m === this.wheelMat || m === this.dm; }
  resolve(orig: THREE.Material, mode: MergeMode = 'body'): THREE.Material {
    const name = orig.name.replace(/\.\d+$/, '');
    const role = name.split('__')[0];
    const c = (orig as THREE.MeshStandardMaterial).color ?? new THREE.Color(0x888888);
    if (mode === 'wheel' && this.wheelMat) return this.wheelMat;
    if (mode === 'single') return this.hero ? this.dm : this.primary() ?? this.paint ?? sharedDetail();
    const lod1 = mode === 'lod1';
    switch (role) {
      case 'paint': return this.paint ?? this.livery(name, c);
      case 'glass': return lod1 ? this.dm : (this.glass ??= makeGlass());
      case 'tire': case 'rim': return this.dm;
      case 'light_head': case 'light_tail': return this.dm; // lamps ride on the detail draw (aLamp emissive)
      case 'siren_red': return lod1 ? this.dm : (this.red ??= this.siren(0xff1020));
      case 'siren_blue': return lod1 ? this.dm : (this.blue ??= this.siren(0x1040ff));
      case 'trim': return this.dm;
      case 'fixed': return this.paint || lod1 ? this.dm : this.livery(name, c);
      default: return orig;
    }
  }
  private livery(name: string, c: THREE.Color) {
    let m = this.liveries.get(name);
    if (!m) {
      m = makePaintMaterial(c.getHex(), this.model, true);
      m.metalness = 0.25; m.userData.orig = c.clone();
      this.liveries.set(name, m); this.paintMats.push(m);
    }
    return m;
  }
  /** The livery that stands in for `bodyMat` on fixed-paint kinds (first mid-tone one, so wreck darkening reads). */
  primary(): THREE.MeshPhysicalMaterial | null {
    if (this.paint) return this.paint;
    const lum = (m: THREE.MeshPhysicalMaterial) => m.color.r * 0.3 + m.color.g * 0.59 + m.color.b * 0.11;
    return this.paintMats.find((m) => lum(m) > 0.05 && lum(m) < 0.85) ?? this.paintMats[0] ?? null;
  }
}

/**
 * Collapse a node's primitive meshes into ONE Mesh with one material per distinct resolved material (primitives sharing a material are merged
 * first), resolving every material by role name. Every geometry carries colour (baked parts) + atlas uv (white cell) so they merge cleanly.
 * `extras` are pre-baked detail geometries (interior, plates...) appended to the shared 'detail' draw.
 */
interface Merge { geo: THREE.BufferGeometry; glass: THREE.BufferGeometry | null; slots: (THREE.Material | null)[] }
/** merged geometry of the code-built cars, one per kind and variant, shared by every car (userData.shared: never disposed) */
const merges = new Map<string, Merge>();
function assemble(c: Merge, mats: NamedMats, mode: MergeMode): THREE.Mesh {
  const list = c.slots.map((s) => (s ? mats.resolve(s, mode) : mats.dm)), mesh = new THREE.Mesh(c.geo, list.length > 1 ? list : list[0]);
  mesh.castShadow = mesh.receiveShadow = mode !== 'single';
  if (c.glass) { const gm = new THREE.Mesh(c.glass, mats.glass ??= makeGlass()); gm.castShadow = false; gm.userData.noCast = true; mesh.add(gm); }
  return mesh;
}

export function mergeNode(node: THREE.Object3D, mats: NamedMats, mode: MergeMode = 'body', extras: THREE.BufferGeometry[] | (() => THREE.BufferGeometry[]) = [], key = ''): THREE.Mesh | null {
  const hit = key ? merges.get(key) : undefined;
  if (hit) return assemble(hit, mats, mode);
  node.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>(), rep = new Map<THREE.Material, THREE.Material>();
  const add = (mat: THREE.Material, g: THREE.BufferGeometry) => (byMat.get(mat) ?? byMat.set(mat, []).get(mat)!).push(g);
  node.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const orig = Array.isArray(m.material) ? m.material[0] : m.material;
    const res = mats.resolve(orig, mode);
    const g = bake(m.geometry.clone(), mats.isBaked(res) ? (orig as THREE.MeshStandardMaterial).color : 0xffffff);
    const role = orig.name.split('__')[0].replace(/\.\d+$/, '');
    if (role === 'light_tail') (g.attributes.aLamp.array as Float32Array).fill(1); else if (role === 'light_head') (g.attributes.aLamp.array as Float32Array).fill(2);
    if (mats.hero && res === mats.dm) { const sub = orig.name.split('__')[1], k = role === 'paint' ? 5 : role === 'fixed' ? 6 : role === 'glass' || sub === 'gloss' ? 3 : sub === 'chrome' ? 4 : 0; if (k) (g.attributes.aLamp.array as Float32Array).fill(k); }
    if (!rep.has(res)) rep.set(res, orig);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    add(res, g);
  });
  for (const g of typeof extras === 'function' ? extras() : extras) add(mats.dm, g);
  if (!byMat.size) return null;
  const list: THREE.Material[] = [], geos: THREE.BufferGeometry[] = [];
  let glassGeo: THREE.BufferGeometry | null = null;
  for (const [mat, gs] of byMat) {
    const g = gs.length > 1 ? mergeGeometries(gs, false) : gs[0];
    if (!g) continue;
    if (mode === 'body' && mat === mats.glass) { glassGeo = g; continue; } // glass gets its own mesh below: it must not cast shadows (a material group costs a shadow draw too)
    list.push(mat); geos.push(g);
  }
  const merged = geos.length > 1 ? mergeGeometries(geos, true) : geos[0];
  if (!merged) return null;
  if (key) { merged.userData.shared = true; if (glassGeo) glassGeo.userData.shared = true; const c: Merge = { geo: merged, glass: glassGeo, slots: list.map((m) => (m === mats.dm ? null : rep.get(m) ?? null)) }; merges.set(key, c); return assemble(c, mats, mode); }
  const mesh = new THREE.Mesh(merged, list.length > 1 ? list : list[0]);
  mesh.castShadow = mesh.receiveShadow = mode !== 'single';
  if (glassGeo) { const gm = new THREE.Mesh(glassGeo, mats.glass!); gm.castShadow = false; gm.userData.noCast = true; mesh.add(gm); }
  return mesh;
}

/** Make a mesh immune to Lod.ts (which hides every non-largest mesh far away): visibility is governed by the THREE.LOD group above it. */
export function pinVisible(o: THREE.Object3D) { Object.defineProperty(o, 'visible', { get: () => true, set: () => {} }); }

const _q = new THREE.Quaternion(), _dv = new THREE.Vector3(), _cv = new THREE.Vector3(); // scratch only: per-car previous velocity lives in VehicleFx.prevV
/**
 * Per-vehicle light / LOD / damage controller, ticked from the onBeforeRender of whichever LOD mesh is drawn (no Vehicle.ts hook needed).
 * Tail lamps: off by day unless braking; dim running light at night for driven cars; bright braking; white reverse lamps; amber indicators
 * (inferred from AI steering - Driver.ts exposes no turn intent); siren patterns only while v.siren is set.
 * Damage: per-zone dent accumulation from the body's per-frame deceleration direction in car space (front/rear/left/right), reset when health is restored;
 * lamps knocked out when their zone > 0.7; glass cracks from health (<60 light, <30 heavy).
 */
export class VehicleFx {
  static makeTail() { return new THREE.MeshStandardMaterial({ color: 0x4a0b0b, emissive: 0xff1100, emissiveIntensity: 0, roughness: 0.35 }); }
  private stamp = -1; private lastT = -1; private lastHealth = 100;
  rev: THREE.Mesh; indL: THREE.Mesh; indR: THREE.Mesh;
  glows: THREE.Sprite[] = [];
  ex = new THREE.Group();
  /** dent zones: front, rear, left(+X), right(-X) */
  zones: [number, number, number, number] = [0, 0, 0, 0];
  wheelMesh: THREE.Mesh | null = null; wheelOff: THREE.Vector3[] = [];
  constructor(private v: Vehicle, public lod: THREE.LOD, private mats: NamedMats, public tail: THREE.MeshStandardMaterial, tailPos: [number, number, number], lamp: number[] | null = null) {
    const bar = (mat: THREE.Material, x: number, y: number, z: number, w: number, both: boolean) => {
      const gs: THREE.BufferGeometry[] = [];
      for (const sx of both ? [-1, 1] : [Math.sign(x) || 1]) gs.push(new THREE.BoxGeometry(w, 0.07, 0.04).translate(sx * Math.abs(x), y, z));
      const m = new THREE.Mesh(mergeGeometries(gs)!, mat); m.visible = false; this.ex.add(m); return m;
    };
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff }), amber = new THREE.MeshBasicMaterial({ color: 0xffa31a });
    this.rev = bar(white, tailPos[0] * 0.55, tailPos[1] - 0.12, tailPos[2] - 0.02, 0.16, true);
    this.indL = bar(amber, tailPos[0] * 1.02, tailPos[1] + 0.02, tailPos[2] - 0.02, 0.13, false);
    this.indR = bar(amber, -tailPos[0] * 1.02, tailPos[1] + 0.02, tailPos[2] - 0.02, 0.13, false);
    for (const sx of [-1, 1]) { const q = lamp ?? tailPos, g = makeTailGlow(sx * q[0], q[1], q[2] - 0.03); this.lampSize = lamp?.[3] ?? 0.14; this.glows.push(g); this.ex.add(g); }
  }
  private lampSize = 0.14;
  tick(frame: number, eye?: THREE.Camera) {
    if (frame === this.stamp) return;
    this.stamp = frame; if (eye) lampEye.setFromMatrixPosition(eye.matrixWorld);
    const v = this.v, lv = this.lod.getCurrentLevel();
    const night = globalUniforms.uNight.value as number, t = globalUniforms.uTime.value as number;
    this.damage(v, t);
    this.ex.visible = lv === 0;
    if (this.wheelMesh) { this.wheelMesh.visible = lv === 0; if (lv === 0) this.wheels(v); }
    if (this.mats.hero) this.farLook(v, lv);
    if (lv > 1) return;
    const driven = v.driver !== null && !v.destroyed;
    // by day 7 burnt out to cream-white, 2.2 was still orange
    const brake = driven && v.braking, run = driven && night > 0.3;
    const rearOut = this.zones[1] > 0.7, frontOut = this.zones[0] > 0.7;
    this.tail.emissiveIntensity = rearOut ? 0 : brake ? 1.3 + 5.7 * Math.min(1, night) : run ? 1.6 : 0;
    this.headOut = frontOut;
    if (frontOut) this.mats.head.emissiveIntensity = 0.0; // syncMesh skips writing headMat while headOut
    const ul = this.mats.dm.userData.uLamp; ul.uTail.value = this.tail.emissiveIntensity; ul.uHead.value = this.mats.head.emissiveIntensity; // lamps live in the detail draw
    if (lv === 0) {
      for (const g of this.glows) setTailGlow(g, v.mesh.position, v.mesh.quaternion, this.lampSize, rearOut ? 0 : brake ? 2 : run ? 1 : 0, night);
      this.rev.visible = driven && (v.speed < -0.4 || (v.input.throttle < -0.1 && v.speed < 0.5));
      const blink = Math.floor(t * 3) % 2 === 0, ind = driven ? v.indicator : 0; // Driver sets v.indicator (-1 left / +1 right)
      this.indL.visible = blink && (ind < 0 || v.hazards);
      this.indR.visible = blink && (ind > 0 || v.hazards);
    }
    if (this.door) this.door.visible = v.doorsOpen && lv <= 1;
    this.sirens(v, t);
  }
  /** code-built cars keep their colour, windows and lamps far away (one draw: the detail material) */
  private farLook(v: Vehicle, lv: number) {
    const u = this.mats.dm.userData.uLamp, b = v.bodyMat, o = b.userData.orig as THREE.Color | undefined;
    if (this.mats.paint) u.uPaintC.value.copy(b.color); else if (o) u.uDark.value = Math.min(1, (b.color.r + b.color.g + b.color.b) / Math.max(0.01, o.r + o.g + o.b));
    if (lv > 1) { const on = v.driver !== null && !v.destroyed; u.uTail.value = on && v.braking ? 1.3 + 5.7 * Math.min(1, globalUniforms.uNight.value as number) : on && globalUniforms.uNight.value > 0.3 ? 1.6 : 0; u.uHead.value = v.headlightsOn && !v.destroyed ? 8 : 0.15; }
  }
  /** live hub positions + rotations into the merged-wheel shader */
  private wheels(v: Vehicle) {
    const u = (this.wheelMesh!.material as WheelMat).userData;
    for (let i = 0; i < 4; i++) { const w = v.wheels[i]; u.uWC[i].copy(w.position).add(this.wheelOff[i]); u.uWQ[i].set(w.quaternion.x, w.quaternion.y, w.quaternion.z, w.quaternion.w); }
  }
  /** front lamps knocked out (dent zone > 0.7): Vehicle.syncMesh leaves the head material alone */
  headOut = false;
  /** bus door opening (dark panel on the kerb side) */
  door: THREE.Mesh | null = null;
  /** this car's velocity at the previous tick (MUST be per instance: a shared vector made one car's braking look like another car's crash) */
  private prevV = new THREE.Vector3();
  private born = -1; private pp = new THREE.Vector3(); private ppSet = false;
  private damage(v: Vehicle, t: number) {
    const dt = t - this.lastT, lv = v.body.linvel();
    _cv.set(lv.x, lv.y, lv.z);
    if (this.born < 0) this.born = t;
    // teleport / respawn guard: a position jump > 3 m in one frame restarts the grace period and forgets the previous velocity
    if (this.ppSet && v.position.distanceTo(this.pp) > 3) { this.born = t; this.lastT = -1; }
    this.pp.copy(v.position); this.ppSet = true;
    if (!VEHICLE_DETAIL.dents) this.zones = [0, 0, 0, 0];
    else if (this.lastT >= 0 && t - this.born > 1 && dt > 0.001 && dt < 0.2) {
      _dv.copy(this.prevV).sub(_cv); _dv.y = 0;
      const m = _dv.length(), excess = m / dt - 70; // m/s^2 beyond hard braking
      // a real impact: >5 m/s lost in one frame from a prior speed > 6 m/s (spawn settling / teleports / hard braking never qualify)
      if (excess > 0 && m > 5 && this.prevV.length() > 6) {
        _q.copy(v.quaternion).invert(); _dv.applyQuaternion(_q);
        const inc = Math.min(0.5, excess * dt * 0.05) / m, z = this.zones;
        z[0] = Math.min(1, z[0] + inc * Math.max(0, _dv.z)); z[1] = Math.min(1, z[1] + inc * Math.max(0, -_dv.z));
        z[2] = Math.min(1, z[2] + inc * Math.max(0, _dv.x)); z[3] = Math.min(1, z[3] + inc * Math.max(0, -_dv.x));
      }
    }
    for (let i = 0; i < 4; i++) { const q = this.zones[i]; this.zones[i] = Number.isFinite(q) ? Math.min(1, Math.max(0, q)) : 0; }
    this.prevV.copy(_cv); this.lastT = t;
    if (v.health > this.lastHealth + 15) this.zones = [0, 0, 0, 0]; // repaired
    this.lastHealth = v.health;
    setDentState(this.mats.paintMats, this.zones);
    const g = this.mats.glass;
    if (g) g.userData.uCrack.value = THREE.MathUtils.clamp((60 - v.health) / 40, 0, 1) * 0.85 + Math.min(0.5, Math.max(...this.zones));
  }
  dispose() { this.tail.dispose(); this.mats.dm.dispose(); this.mats.glass?.dispose(); if (this.wheelMesh) { if (!this.wheelMesh.geometry.userData.shared) this.wheelMesh.geometry.dispose(); (this.wheelMesh.material as THREE.Material).dispose(); } }
  private sirens(v: Vehicle, t: number) {
    const r = this.mats.red, b = this.mats.blue;
    if (!r && !b) return;
    const on = v.siren && !v.destroyed;
    let ri = 0, bi = 0;
    if (on) {
      if (v.kind === 'police') { const k = Math.floor(t * 12) % 12; ri = k < 6 && k % 2 === 0 ? 1 : 0; bi = k >= 6 && k % 2 === 0 ? 1 : 0; } // 3 red flashes, 3 blue flashes
      else if (v.kind === 'ambulance') { const k = Math.floor(t * 10) % 10; ri = k === 0 || k === 2 ? 1 : 0; } // double flash
      else { bi = Math.floor(t * 5) % 2 === 0 ? 1 : 0; ri = 1 - bi; } // firetruck / others: alternating
    }
    if (r) r.emissiveIntensity = ri * 14;
    if (b) b.emissiveIntensity = bi * 14;
  }
}
