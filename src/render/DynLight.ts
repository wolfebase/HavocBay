import * as THREE from 'three';
import { IS_MOBILE } from '../core/Tier';

/**
 * Night lighting for things that move (cars, peds, the player) - no real per-lamp lights:
 *  - only for materials marked dynamic (define HB_DYN, see markDynamic / NightLights.scan - everything outside the static
 *    city group): the 8 street lamps nearest the camera (uniform array) are applied through the material's own RE_Direct
 *    (diffuse + specular + clearcoat) within 22 m of each lamp; static city surfaces keep their painted pools / city glow.
 *  - the same materials get a night ambient floor
 *    (cool moon from above + warm bounce from below + cool rim) and a procedural "lit city" reflection environment.
 *  - the player car's headlights are ONE permanent scene SpotLight (no shadows) that covers both lamps, so turning them on
 *    never changes the light count (which would recompile every program). It is marked keepLight: LightBudget plays the
 *    lights it adopts as POINT lights, and a headlight that shines in all directions floods the car, road and walls white.
 */
const N = 8;
export const lampPos: THREE.Vector3[] = Array.from({ length: N }, () => new THREE.Vector3(0, -1e4, 0));
/**
 * The lamps as plain numbers: this is what the shaders read. three gives every material its own copy of an array of vectors, so with `lampPos` each material kept the lamps of the moment
 * it was first drawn (mostly none, 10 km under the ground); a typed array is shared. Now that every lamp counts: 65 % of the strength, and nothing is lit as if it were nearer than 4 m
 * (white counters beside a lamp burned out). `?lampfix=0` = as before; phones as before.
 */
const FIX = !IS_MOBILE && !/[?&]lampfix=0/.test(globalThis.location?.search ?? '');
export const dynLamps = { flat: new Float32Array(N * 3).map((_, i) => (i % 3 === 1 ? -1e4 : 0)), gain: FIX ? 0.65 : 1, none: false };
const NEAR = FIX ? 'max(hbD, 4.0)' : 'hbD';
/** x = lamp intensity, y = dynamic ambient floor, z = night reflection env, w = night (0 = all off) */
export const dynXf = { x: 0, y: 0, z: 0, w: 0 };
export const lampCol = { x: 1.0, y: 0.7, z: 0.42 };

/** Only smooth things (paint, glass, chrome) mirror the lit windows. Concrete, wood and cloth showed them too: a monorail pier close to the
 *  camera looked like a tower standing in the lane. `?matteglow=0` = the old picture on everything. */
const MATTE = new URLSearchParams(globalThis.location?.search ?? '').get('matteglow') !== '0';

let patched = false;
/** Must run after patchCloudShadows (uses its hash) and before any lit material compiles. */
export function patchDynLight() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.lights_pars_begin += /* glsl */ `
uniform vec3 hbLamps[${N}]; uniform vec4 hbDyn; uniform vec3 hbLampCol;
vec3 hbNightEnv(vec3 r, float matte){
  float hz = smoothstep(-0.3, 0.0, r.y) * (1.0 - smoothstep(0.08, 0.7, r.y));
  float a = atan(r.z, r.x) * 70.0, row = r.y * 110.0;
  vec2 cell = vec2(floor(a), floor(row));
  float win = step(0.6, hbCH(cell)) * step(0.25, fract(a)) * step(0.3, fract(row));${MATTE ? ' win = mix(win, 0.21, matte); // same light on average, no picture' : ''}
  vec3 c = mix(vec3(1.0, 0.68, 0.36), vec3(0.55, 0.78, 1.0), step(0.7, hbCH(cell * 1.7 + 3.0)));
  c = mix(c, vec3(1.0, 0.25, 0.8), step(0.93, hbCH(cell * 0.37 + 9.0))); // the odd neon
  return (c * win * 0.55 + vec3(0.06, 0.065, 0.09)) * hz + vec3(0.02, 0.025, 0.04) * step(0.0, r.y);
}
`;
  C.lights_fragment_maps += /* glsl */ `
#if defined( RE_IndirectDiffuse )
  #ifdef HB_DYN
  if (hbDyn.w > 0.0) {
    vec3 hbP = cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz;
    if (hbP.y > -2.0 && hbP.y < 7.5 && hbDyn.x > 0.0) {
      for (int i = 0; i < ${N}; i++) {
        vec3 hbL = hbLamps[i] - hbP;
        float hbD2 = dot(hbL, hbL);
        if (hbD2 < 484.0) {
          float hbD = sqrt(hbD2);
          IncidentLight hbIL;
          hbIL.direction = normalize((viewMatrix * vec4(hbL, 0.0)).xyz);
          hbIL.color = hbLampCol * (hbDyn.x * getDistanceAttenuation(${NEAR}, 22.0, 2.0));
          hbIL.visible = true;
          RE_Direct(hbIL, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
        }
      }
    }
    {
      vec3 hbN = (vec4(geometryNormal, 0.0) * viewMatrix).xyz;
      irradiance += mix(vec3(0.26, 0.19, 0.13), vec3(0.3, 0.37, 0.55), 0.5 + 0.5 * hbN.y) * hbDyn.y;
      float hbF = pow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), 3.0);
      irradiance += vec3(0.4, 0.5, 0.8) * (hbF * hbDyn.y * 1.6 * saturate(0.35 + hbN.y));
      #if defined( RE_IndirectSpecular )
        radiance += hbNightEnv(reflect(-(vec4(geometryViewDir, 0.0) * viewMatrix).xyz, hbN), smoothstep(0.42, 0.58, material.roughness)) * hbDyn.z;
      #endif
    }
  }
  #endif
#endif
`;
  const L = THREE.ShaderLib as unknown as Record<string, { uniforms: Record<string, THREE.IUniform> }>;
  for (const k of ['standard', 'physical', 'lambert', 'phong', 'toon']) {
    if (!L[k]) continue;
    L[k].uniforms.hbLamps = { value: FIX ? dynLamps.flat : lampPos };
    L[k].uniforms.hbDyn = { value: dynXf };
    L[k].uniforms.hbLampCol = { value: lampCol };
  }
}

/**
 * HB_DYN is part of the shader: marking a material that is already on screen recompiles it in the middle of a frame (215-265 ms each on the stream, ~100 materials after
 * every load: 22-24 s of standing frames per page life; about 2 s since). So Warmup marks everything before its first compile (`mark`) and every new scene child right before the
 * render that first draws it (`markNew`); the 2 s scan only catches what is added deeper down.
 */
export const dynMark = { mark: null as (() => void) | null, markNew: null as (() => void) | null,
  /** `o` was hung into the scene under the root `top` (ProgramHold.ts): marked before its first draw, or it gets one shader now and another at the next scan */
  markIn: null as ((top: THREE.Object3D, o: THREE.Object3D) => void) | null };

/** Opt a material into the dynamic-object night terms (ambient floor, rim, night reflections). */
export function markDynamic(m: THREE.Material) {
  if (!(m as THREE.MeshStandardMaterial).isMeshStandardMaterial && !(m as THREE.MeshLambertMaterial).isMeshLambertMaterial &&
      !(m as THREE.MeshPhongMaterial).isMeshPhongMaterial && !(m as THREE.MeshToonMaterial).isMeshToonMaterial) return;
  const d = ((m as any).defines ??= {});
  if ('HB_DYN' in d) return;
  d.HB_DYN = '';
  m.needsUpdate = true;
}

interface SpotProxy { visible: boolean; dispose(): void }

export interface NightKnobs { lampLight: number; dynAmbient: number; nightEnv: number; headlights: number }

/** Per-frame driver: nearest lamps, dynamic-material marking, player headlights. Owned by Weather. */
export class NightLights {
  private frame = 0;
  private bd = new Float64Array(N);
  private spots: THREE.SpotLight[] = [];
  private proxies: SpotProxy[] = [{ visible: false, dispose() {} }, { visible: false, dispose() {} }];
  private car: any = null;
  private headLocal = [new THREE.Vector3(), new THREE.Vector3()];
  private aimLocal = [new THREE.Vector3(), new THREE.Vector3()];

  constructor(private scene: THREE.Scene, private skip: THREE.Object3D[]) {
    const sp = new THREE.SpotLight(0xfff0d2, 0, 80, 0.4, 0.8, 1.6);
    sp.castShadow = false; sp.name = 'player-headlights'; sp.userData.keepLight = true;
    scene.add(sp, sp.target);
    this.spots.push(sp);
    dynMark.mark = () => this.scan(); dynMark.markNew = () => this.scanNew(); dynMark.markIn = (top, o) => { if (!this.skip.includes(top) && !(top as THREE.Light).isLight) this.markRoot(o); };
  }

  update(cam: THREE.Camera, lamps: THREE.Vector3[], night: number, k: NightKnobs, playerCar: any) {
    const on = night > 0.05;
    dynXf.w = on ? night : 0;
    dynXf.x = k.lampLight * night * dynLamps.gain;
    dynXf.y = k.dynAmbient * night;
    dynXf.z = k.nightEnv * night;
    const f = this.frame++;
    // nearest lamps to the camera, a few times per second
    if (on && f % 10 === 0) {
      const c = cam.position, bd = this.bd;
      bd.fill(1e12);
      for (const p of lampPos) p.set(0, -1e4, 0);
      for (const l of lamps) {
        if (l.y > 20) continue;
        const dx = l.x - c.x, dz = l.z - c.z, d = dx * dx + dz * dz;
        if (d > bd[N - 1]) continue;
        let j = N - 1;
        while (j > 0 && bd[j - 1] > d) { bd[j] = bd[j - 1]; lampPos[j].copy(lampPos[j - 1]); j--; }
        bd[j] = d; lampPos[j].copy(l);
      }
      const a = dynLamps.flat; for (let i = 0; i < N; i++) { lampPos[i].toArray(a, i * 3); if (dynLamps.none) a[i * 3 + 1] = -1e4; } // `none`: for before / after pictures
    }
    // mark newly spawned dynamic objects (cars, peds, props outside the static city) every ~2 s
    if (f % 120 === 5) this.scan();
    this.headlights(playerCar, k.headlights);
  }

  private scan() { for (const o of this.scene.children) this.markRoot(o); }

  private known = new WeakSet<THREE.Object3D>(); private nRoots = -1;
  /** cheap per frame: only when the number of scene children changed, and only the new ones */
  private scanNew() {
    const ch = this.scene.children; if (ch.length === this.nRoots) return;
    this.nRoots = ch.length;
    for (let i = 0; i < ch.length; i++) if (!this.known.has(ch[i])) { this.known.add(ch[i]); this.markRoot(ch[i]); }
  }

  private markRoot(o: THREE.Object3D) {
    if (this.skip.includes(o) || (o as THREE.Light).isLight) return;
    o.traverse((c) => {
      const mm = (c as THREE.Mesh).material;
      if (!mm || (c as any).isSprite) return;
      if (Array.isArray(mm)) mm.forEach(markDynamic); else markDynamic(mm);
    });
  }

  private headlights(car: any, gain: number) {
    if (car !== this.car) {
      // the previous car keeps inert proxies of its own (so it never builds real lights or toggles ours)
      if (this.car && this.car.spots === this.proxies) this.car.spots = [{ visible: false, dispose() {} }, { visible: false, dispose() {} }];
      this.car = car;
      if (car && Array.isArray(car.spots)) {
        for (const sp of car.spots as THREE.SpotLight[]) { if (sp.isSpotLight) { sp.visible = false; sp.intensity = 0; sp.parent?.remove(sp); sp.target.parent?.remove(sp.target); sp.dispose(); } }
        car.spots = this.proxies; // the vehicle toggles proxy.visible; the real lights stay in the scene permanently
        this.fit(car);
      }
    }
    const want = !!car && car.mesh && this.proxies[0].visible;
    const sp = this.spots[0];
    sp.intensity = want ? 280 * gain : 0;
    if (!want) return;
    const m = car.mesh as THREE.Object3D;
    // the beam starts just ahead of the nose, 3.2 m above the lamps, and points down at the road: from lamp height it only
    // grazes dark asphalt, and the strength needed to show the road then burns out every wall. Like a real low beam it stops
    // near the horizontal. Nothing casts its shadow, so the height is never seen.
    sp.position.addVectors(this.headLocal[0], this.headLocal[1]).multiplyScalar(0.5);
    sp.position.y += 3.2; sp.position.z += 1.6; sp.position.applyMatrix4(m.matrixWorld);
    sp.target.position.addVectors(this.aimLocal[0], this.aimLocal[1]).multiplyScalar(0.5).applyMatrix4(m.matrixWorld);
    sp.target.updateMatrixWorld();
  }

  /** headlight positions in vehicle space (same formula Vehicle.makeSpots uses; bounding-box fallback) */
  private fit(car: any) {
    let x = 0.7, y = 0.7, z = 2.1, ride = 0.4;
    try {
      const hw = car.headW, ft = car.spec?.fit;
      if (hw) { x = hw[0]; y = hw[1]; z = hw[2]; ride = ft?.rideH ?? ride; }
      else if (ft?.head) { x = ft.head[0] * ft.k; y = ft.head[1] * ft.k - ft.rideH; z = ft.head[2] * ft.k; ride = ft.rideH; }
      else throw 0;
    } catch {
      const b = new THREE.Box3().setFromObject(car.mesh);
      const s = b.getSize(new THREE.Vector3());
      x = s.x * 0.32; y = 0.1; z = s.z * 0.48;
    }
    for (let i = 0; i < 2; i++) {
      const sx = i ? 1 : -1;
      this.headLocal[i].set(sx * x, y, z);
      this.aimLocal[i].set(sx * x * 0.8, -ride - 0.6, z + 13); // beam axis meets the road ~13 m ahead: a readable hot spot
    }
  }
}
