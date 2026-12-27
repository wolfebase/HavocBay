import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import type { EffectComposer, BloomEffect, VignetteEffect, ChromaticAberrationEffect, HueSaturationEffect, BrightnessContrastEffect } from 'postprocessing';
import type { N8AOPostPass } from 'n8ao';
import { PostStack, type Quality } from './PostStack';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { CascadedSunShadow, patchShadowChunks, installPartialClear } from './Shadows';
import { patchSky, skyUniforms, patchCloudShadows, cloudShadow, patchHaze, fogAir } from './Atmosphere';
import { patchCityGlow, glowXf, nightX, moonG } from './CityGlow';
import { patchDynLight } from './DynLight';
import { patchRipples } from './Ripples';
import { Celestial } from './Celestial';
import { installSizeCull, sizeCull } from './Culling';
import { ResGovernor } from './DynRes';
import { staticBatch } from './StaticBatch';
import { EventLights } from './EventLight';
import { drawStats, fullProfile, type DrawStatsResult } from './DrawStats';
import { SceneDiet } from './SceneDiet';
import { installProgramSort } from './ProgramSort';
import { installProgramTrace } from './ProgramTrace';
import { installProgramHold } from './ProgramHold';
import { installProgramKeep } from './ProgramKeep';
import { installInstIdle } from './InstIdle';
import { renderAB } from './MatVariants';
import { HitchLog } from './HitchLog';
import { Warmup } from './Warmup';

// Cascaded sun shadows: patch the shadow chunks before any material compiles.
patchShadowChunks();
patchCloudShadows();
patchHaze();
patchCityGlow();
patchDynLight();
patchRipples();

const SKY_GAIN = skyUniforms.hbSkyGain.value; // the calibrated day sky; an eclipse scales it
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Shared uniforms any material can hook into (night factor, time, wetness). */
export const globalUniforms = {
  uNight: { value: 0 },
  uTime: { value: 0 },
  uWet: { value: 0 },
};

/**
 * Owns renderer, scene, camera, post-processing stack, sky and the day/night cycle.
 */
export class Gfx {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  /** shared world-event point light: event systems register() their PointLights here instead of adding them to the scene */
  readonly eventLights = new EventLights(this.scene);
  camera: THREE.PerspectiveCamera;
  composer: EffectComposer;
  /** Sun (day) / moon (night) light with cascaded shadows. Direction = position (shines towards the origin). */
  sun: SunLight;
  shadow: CascadedSunShadow;
  hemi: THREE.HemisphereLight;
  sky: Sky;
  /** sun disc, moon, stars, shooting stars */
  celestial: Celestial;
  get stars(): THREE.Points { return this.celestial.stars; }
  sunDir = new THREE.Vector3(0, 1, 0);
  /** Hours 0..24 */
  timeOfDay = 16.4;
  /** Game-hours per real second (24h in 24 min by default). */
  timeScale = 1 / 60;
  night = 0;
  bloom: BloomEffect;
  chroma: ChromaticAberrationEffect;
  vignette: VignetteEffect;
  ao: N8AOPostPass;
  grade: HueSaturationEffect;
  contrast: BrightnessContrastEffect;
  /** full post chain (exposure, god rays, flare, wet SSR-lite, DoF, lens rain, speed blur, film grade) */
  post: PostStack;
  quality: Quality = 'ultra';
  /** player vehicle speed in m/s (fed by the Weather system each frame) - drives the speed blur */
  speed = 0;
  /** adaptive resolution on/off (see `dynRes`) */
  dynamicRes = true;
  /** adaptive resolution governor: { scale (0.7..1), frameMs (1 s avg), cpuBound, slowMs, fastMs, floor, step } */
  readonly dynRes = new ResGovernor();
  /** scene-graph diet: static freeze, pure-transform hiding, chunk frustum / caster culling (see SceneDiet.ts) */
  diet!: SceneDiet;
  /** always-on hitch recorder: gfx.hitchLog() */
  hitch!: HitchLog;
  private warm!: Warmup;
  /** last 1 s average frame time (ms) */
  frameMs = 0;
  /** Atmosphere inputs written by the Weather system each frame (0..1; flash may exceed 1). */
  wx = { cloud: 0.32, overcast: 0, rain: 0, fog: 0, flash: 0, windX: 1.5, windZ: 0.8 };
  /** Lightning fill light (non-shadowed); intensity driven by Weather. Always in the scene so programs never recompile. */
  flashLight = new THREE.DirectionalLight(0xc8d8ff, 0);
  /** image-based ambient strength (the sky env map is a strong, flat fill - keep it low for contrast) */
  envBase = 0.7;
  /** extra daytime hemisphere fill (shade brightness) */
  shadeFill = 0.38;
  /** night light spill from lamps / neon (city glow map) multiplier; 0 disables */
  cityGlow = 1.6;
  /** minimum night ambient (hemisphere) so streets / characters read away from lights */
  nightFloor = 1.5;
  /** clock time of sunrise / sunset (h); the sun-elevation curve, and everything driven by it, follows these */
  sunrise = 6.0;
  sunset = 19.5;
  /** max sun elevation (sin); 0.62 keeps 16:24 a low golden sun */
  sunPeak = 0.62;
  /** moonlight intensity (reuses the sun's cascaded shadows) */
  moonLight = 0.9;
  /** cool night floor added to streets / sidewalks (irradiance) */
  groundFloor = 1.0;
  /** moon glitter path on water / wet ground */
  moonGlitter = 4;
  /** sea wave height multiplier (on top of the weather-driven sea state) */
  seaScale = 1;
  /** how much the sky/env reflection on street-level ground is suppressed at night (keeps wet asphalt contrasty) */
  wetNightDark = 1;
  /** main-pass screen-size culling of tiny plain meshes: { ratio (radius/distance), enabled, culled (last frame) } */
  readonly sizeCull = sizeCull;
  /** dev: per-pass / per-batch draw calls + triangles over the next N frames (see DrawStats.ts) */
  drawStats(opts: { frames?: number; probes?: boolean } = {}) { return fullProfile(this, opts); }
  /** dev: draw calls / triangles only (fast) */
  drawCounts(frames = 6): Promise<DrawStatsResult> { return drawStats(this.renderer, this.scene, frames); }
  /** current sun elevation (sin) and derived curves (read-only) */
  elev = 0.4;
  dark = 0;
  starVis = 0;
  twilight = 0;
  /** night: street-lamp light on cars / peds / props (nearest 8 lamps, candela-ish) */
  lampLight = 450;
  /** night: extra ambient + rim on dynamic objects (cars, peds) so they never go silhouette */
  dynAmbient = 1.3;
  /** night: procedural lit-window reflections on car paint / glass */
  nightEnv = 0.25;
  /** solar eclipse cover 0..1: the event sets it every frame, applyTime dims sun, shade, sky and haze TOGETHER, then it falls back to 0 */
  eclipse = 0;
  /** daylight as applyTime computed it this frame: render() never lets a feature push the scene far below it */
  private lit = { sun: 0, hemi: 0, night: 0 };
  /** player headlight intensity multiplier (x70); at 3 the pool on pale roads (bridge, island) swallowed the car itself */
  headlights = 1.4;
  /** 0..1 multiplier for rain streak count (quality setting). */
  rainQuality = 1;
  /** rain ripples on wet ground (high / ultra) */
  fxRipples = true;

  private pmrem: THREE.PMREMGenerator;
  private envScene = new THREE.Scene();
  private envSky: Sky;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private lastEnvTime = -99;
  private lastEnvWx = 0;
  private prevTod = 0;
  private _grey = new THREE.Color();
  private lightDirQ = new THREE.Vector3(0, 1, 0);
  /** Base pixel ratio. On the stream (?auto) the GPU is shared with the local model, so the frame is held to a pixel budget
   *  (about 1440p) whatever the window size or Windows display scale: at 250% scale the canvas was 3072x1616 and 12 fps. */
  private get basePR() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    if (!/[?&]auto\b/.test(location.search)) return dpr;
    const budget = 2.7e6, css = Math.max(1, window.innerWidth * window.innerHeight);
    return Math.min(dpr, Math.sqrt(budget / css));
  }
  private prScale = 1;
  private lastFrame = performance.now();
  private lastDegrade = 0;
  /** shared-GPU levers currently applied (ResGovernor.level) */
  private leverLevel = 0;
  private subMs = 0;
  private undo: (() => void) | null = null;
  private deep = false;
  private cpuBoundUntil = -1;
  private clock = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', stencil: false, depth: false });
    this.hitch = new HitchLog(this.renderer);
    this.renderer.setPixelRatio(this.basePR);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // re-rendered once per frame in render(), not for every extra scene pass
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.info.autoReset = false;

    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.3, 6500); // 6500: the mountains behind the far land (Backdrop.ts), seen across the whole map
    this.camera.position.set(0, 30, 60);

    // --- Lights
    this.sun = new SunLight(0xffffff, 3);
    this.sun.castShadow = true;
    this.shadow = new CascadedSunShadow();
    // the stream page (?auto) shares the GPU with the local model: 60 fps target + degrade levers from the start
    try { this.dynRes.forceShared = new URLSearchParams(location.search).has('auto'); } catch { /* no location */ }
    this.sun.shadow = this.shadow as any;
    this.shadow.radius = 2.2;
    this.shadow.bias = -0.00004;
    this.shadow.normalBias = 0.035;
    this.scene.add(this.sun);
    installPartialClear(this.renderer, this.shadow);
    this.hemi = new THREE.HemisphereLight(0xbfd8ff, 0x4a4238, 0.8);
    this.scene.add(this.hemi);
    this.scene.add(this.flashLight);

    // --- Sky
    this.sky = new Sky();
    this.sky.scale.setScalar(20000);
    this.sky.name = 'sky';
    this.sky.userData.noLod = true; // Lod.ts measured this 1 m box before its first render, took it for a small prop and hid it when the camera jumped > 150 m (black sky)
    this.sky.renderOrder = 1000; // last of the opaque draws: the cloud shader only runs on pixels nothing else covered
    this.scene.add(this.sky);
    this.envSky = new Sky();
    this.envSky.scale.setScalar(20000);
    this.envScene.add(this.envSky);
    patchSky(this.sky);
    patchSky(this.envSky);
    (this.sky.material as THREE.ShaderMaterial).uniforms.hbMirror.value = 1;
    (this.envSky.material as THREE.ShaderMaterial).uniforms.hbDesat.value = 0.7;
    this.pmrem = new THREE.PMREMGenerator(this.renderer);

    this.celestial = new Celestial(this.scene);
    this.sky.material.uniforms.showSunDisc.value = 0; // the Celestial sun disc replaces it (and feeds god rays)
    // No sun disc in the env map either: PMREM smears its huge HDR value into an unshadowed second sun that flattens everything.
    this.envSky.material.uniforms.showSunDisc.value = 0;

    this.scene.fog = new THREE.FogExp2(0x9db4cc, 0.0016);

    // --- Post stack
    this.post = new PostStack(this.renderer, this.scene, this.camera, this.celestial.sun);
    installSizeCull(this.scene, this.camera);
    this.diet = new SceneDiet(this.scene, this.camera);
    this.diet.shadowFrustum = (i) => this.shadow.casterFrustum(i);
    this.shadow.hooks = this.diet.shadowHooks;
    this.diet.onHold = (m) => { this.shadow.holdMask = m; };
    try { installInstIdle(this.renderer, this.scene, this.camera); } catch (e) { console.warn('[InstIdle]', e); }
    try { installProgramHold(this.renderer, this.scene, this.camera); } catch (e) { console.warn('[ProgramHold]', e); } // first: innermost
    installProgramSort(this.renderer); installProgramTrace(this.renderer);
    try { installProgramKeep(this.renderer); } catch (e) { console.warn('[ProgramKeep]', e); }
    this.warm = new Warmup(this.renderer, this.scene, this.camera, () => (this.composer as any).inputBuffer ?? null, () => this.composer);
    ({ composer: this.composer, ao: this.ao, bloom: this.bloom, chroma: this.chroma, vignette: this.vignette, grade: this.grade, contrast: this.contrast } = this.post);
    this.setQuality('ultra');

    window.addEventListener('resize', () => this.resize());
    this.applyTime(true);
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
  }

  /** Advance the clock and update sky / lights. focus = point shadows should follow. */
  update(dt: number, focus: THREE.Vector3) {
    this.timeOfDay = (this.timeOfDay + dt * this.timeScale) % 24;
    globalUniforms.uTime.value += dt;
    this.sky.material.uniforms.time.value += dt * (1 + 2 * this.wx.overcast);
    skyUniforms.hbTime.value += dt;
    this.applyTime(false);

    // Light direction is quantised (~0.1 deg) so the slowly moving sun doesn't make shadow edges crawl every frame.
    if (this.lightDirQ.dot(this.lightDir) < 0.999998) this.lightDirQ.copy(this.lightDir);
    this.sun.position.copy(this.lightDirQ);
    void focus;
    const w = this.wx;
    this.celestial.update(dt, this.camera, this.sunDir, this.starVis, w.overcast, w.cloud, this.renderer.getPixelRatio());
    if (this.timeOfDay < this.prevTod) this.celestial.moonPhase = (this.celestial.moonPhase + 1 / 29.5) % 1;
    this.prevTod = this.timeOfDay;
    // cloud shadows drift with the wind (clouds move faster than ground wind)
    cloudShadow.x -= w.windX * dt * 2.5; cloudShadow.y -= w.windZ * dt * 2.5;
    cloudShadow.z = 0.16 + 0.78 * w.cloud;
    cloudShadow.w = 0.62 * (1 - 0.7 * w.overcast);
    this.sky.position.copy(this.camera.position);
    const cs = this.celestial;
    this.post.update({
      dt, night: this.night, sunDir: this.sunDir, sunVis: cs.sun.visible ? (cs.sun.material as THREE.ShaderMaterial).uniforms.uVis.value : 0,
      sunColor: this.sun.color, overcast: w.overcast, rain: w.rain, wet: globalUniforms.uWet.value, speed: this.speed, flash: w.flash,
    });
  }

  private lightDir = new THREE.Vector3(0, 1, 0);

  private applyTime(force: boolean) {
    const t = this.timeOfDay;
    // ---- ONE sun-elevation curve drives everything (sky, lights, ambient, fog, exposure, stars, city lights).
    // Day half: sunrise..sunset maps the sun over 0..PI; night half maps PI..2PI. elev = sunDir.y exactly.
    const rise = this.sunrise, set = this.sunset;
    let ang: number;
    if (t >= rise && t <= set) ang = ((t - rise) / (set - rise)) * Math.PI;
    else ang = Math.PI + (((t < rise ? t + 24 : t) - set) / (24 - (set - rise))) * Math.PI;
    const elev = this.sunPeak * Math.sin(ang);
    // Sun travels east -> west with a southern tilt.
    const hx = Math.cos(ang) * 0.85, hz = 0.45 * Math.max(0.2, Math.abs(Math.cos(ang))) + 0.25;
    const hk = Math.sqrt(Math.max(0, 1 - elev * elev)) / Math.hypot(hx, hz);
    this.sunDir.set(hx * hk, elev, hz * hk);
    this.elev = elev;
    const day = smooth(-0.08, 0.2, elev);
    // shade fill stays at full daytime strength until the sun actually reaches the horizon, then blends to the night floor
    const fill = smooth(-0.06, 0.04, elev);
    // city lights (windows, lamps, neon, headlights) fade on from ~45 min before sunset to ~45 min after
    this.night = 1 - smooth(-0.12, 0.1, elev);
    // darkness (night floor, moon) completes at the end of nautical twilight; stars after ~45 min of blue hour
    this.dark = 1 - smooth(-0.22, -0.01, elev);
    this.starVis = 1 - smooth(-0.22, -0.1, elev);
    // blue-hour sky gradient (peaks just after sunset, gone at astronomical night) + its warm horizon near the sun
    this.twilight = (1 - smooth(0.0, 0.12, elev)) * smooth(-0.3, -0.06, elev);
    skyUniforms.hbTwi.value = this.twilight;
    skyUniforms.hbTwiWarm.value = smooth(-0.15, 0.0, elev) * (1 - smooth(0.05, 0.2, elev));
    skyUniforms.hbDark.value = this.dark;
    skyUniforms.hbDeGreen.value = 1 - smooth(0.0, 0.2, elev);
    skyUniforms.hbGold.value = (1 - smooth(0.03, 0.28, elev)) * smooth(-0.06, 0.01, elev);
    globalUniforms.uNight.value = this.night;

    const w = this.wx, oc = w.overcast;
    const su = this.sky.material.uniforms;
    su.sunPosition.value.copy(this.sunDir);
    su.turbidity.value = 1.6 + (1 - day) * 6 + oc * 8;
    su.rayleigh.value = 1.0 + (1 - Math.min(1, Math.max(0, elev * 3))) * 1.8; // low rayleigh = deep blue zenith
    su.mieCoefficient.value = 0.0018 + oc * 0.01;
    su.mieDirectionalG.value = 0.9;
    su.cloudCoverage.value = 0.2 + 0.78 * w.cloud;
    su.cloudDensity.value = 0.35 + 0.6 * oc;
    su.cloudElevation.value = 0.55;
    skyUniforms.hbOvercast.value = oc * 0.92;
    skyUniforms.hbStorm.value = Math.max(0, w.rain - 0.6) * 2.5 * oc;
    skyUniforms.hbFlash.value = w.flash;
    skyUniforms.hbNight.value = this.starVis;

    // Sun at day; a cool moon at night (opposite side of the sky).
    // The light swaps direction at elev -0.02 where both sun and moon contributions are faded to zero (no visible pop).
    if (elev > -0.02) {
      this.lightDir.copy(this.sunDir);
      if (this.lightDir.y < 0.05) { this.lightDir.y = 0.05; this.lightDir.normalize(); }
      // warm well into the afternoon: 16:24 (boot) is a golden, long-shadow look
      const warm = smooth(0.0, 0.8, elev);
      this.sun.color.setRGB(1.0, 0.5 + 0.47 * warm, 0.24 + 0.68 * warm);
      this.sun.intensity = (0.9 + 2.9 * smooth(0.0, 0.45, elev)) * smooth(-0.02, 0.05, elev);
    } else {
      this.lightDir.set(-this.sunDir.x, Math.max(0.35, -this.sunDir.y), -this.sunDir.z).normalize();
      this.sun.color.setRGB(0.55, 0.68, 1.0);
      // moonlight (same cascaded shadows, low intensity), brighter with a fuller / higher moon
      const ph = this.celestial ? 1 - Math.abs(this.celestial.moonPhase - 0.5) * 1.4 : 1;
      this.sun.intensity = this.moonLight * ph * (1 - smooth(-0.14, -0.03, elev)) * (0.5 + 0.5 * smooth(0.0, 0.3, -elev));
    }
    skyUniforms.hbMoonDir.value.set(-this.sunDir.x, -this.sunDir.y, -this.sunDir.z);
    moonG.x = -this.sunDir.x; moonG.y = -this.sunDir.y; moonG.z = -this.sunDir.z;
    moonG.w = smooth(-0.02, 0.12, -elev) * this.dark * (1 - oc);
    // from the air the unlit country has to stay readable: a little more floor light with height, and under cloud (no moon)
    nightX.x = this.groundFloor * this.dark * (1 + 0.5 * smooth(20, 120, this.camera.position.y) + 0.5 * oc);
    nightX.y = this.moonGlitter;
    nightX.z = this.night * this.wetNightDark;
    this.sun.intensity *= 1 - 0.88 * oc;
    const grey = this._grey;
    // daytime shade must stay readable (~30% of sunlit): neutral-cool sky fill + warm ground bounce
    // night floor: a cool moon/sky fill that weather never removes (overcast city nights are lit by cloud glow)
    const lowSun = fill * (1 - smooth(0.05, 0.4, elev)); // sky gets dim near sunset: compensate the fill
    this.hemi.intensity = (0.42 + this.shadeFill * fill + 0.9 * lowSun) * (1 + 0.5 * oc * fill) + (this.nightFloor - 0.42) * this.dark * (1 - fill) + w.flash * 2.2;
    // neutral-cool daytime fill (~0.78, 0.84, 1.0), deep blue only at night
    this.hemi.color.setRGB(0.22 + 0.56 * fill, 0.32 + 0.52 * fill, 0.7 + 0.3 * fill);
    // overcast: grey by day, warm-grey city glow reflected off the cloud deck by night (same brightness, not darker)
    grey.setRGB(0.62 + 0.1 * this.night, 0.66 - 0.02 * this.night, 0.72 - 0.12 * this.night).multiplyScalar(0.55 + 0.45 * day);
    this.hemi.color.lerp(grey, oc * 0.8);
    this.hemi.groundColor.setRGB(0.07 + 0.36 * day, 0.07 + 0.3 * day, 0.12 + 0.13 * day);

    const fog = this.scene.fog as THREE.FogExp2;
    const dusk = smooth(0.0, 0.3, elev) * (1 - smooth(0.3, 0.6, elev));
    fog.color.setRGB(0.015 + 0.55 * day + 0.25 * dusk, 0.025 + 0.64 * day + 0.03 * dusk, 0.06 + 0.78 * day - 0.12 * dusk);
    // blue hour: the haze takes the twilight horizon colour (indigo, warm towards the afterglow)
    const tw = this.twilight * (1 - day);
    fog.color.r += 0.05 * tw; fog.color.g += 0.06 * tw; fog.color.b += 0.15 * tw;
    grey.setRGB(0.42, 0.45, 0.5).multiplyScalar(0.06 + 0.94 * day);
    grey.r += 0.022 * this.dark; grey.g += 0.024 * this.dark; grey.b += 0.05 * this.dark; // cloudy night haze is blue, not coal
    fog.color.lerp(grey, Math.min(1, Math.max(oc, w.fog) * 0.9));
    fog.color.r += w.flash * 0.22; fog.color.g += w.flash * 0.24; fog.color.b += w.flash * 0.32;
    // Haze sits low and thins with height inside the fog shader (Atmosphere.patchHaze): from a hilltop, a plane or a tower
    // roof you look over it. Weather fog reaches higher than clear-air haze: undo part of that thinning for it.
    const alt = Math.max(0, this.camera.position.y - 12);
    // ...but a pilot climbs out of it: by 200 m the bank lies below as a veil, not as a grey-out.
    const wxAir = 1 / ((1 + (alt / 90) ** 2) * Math.sqrt(fogAir(alt)));
    fog.density = 0.00068 + 0.0005 * this.night + oc * 0.0004 + (w.rain * 0.0013 + w.fog * 0.0058) * wxAir;
    // golden hour: the haze itself turns peach, so the whole horizon glows and not only the side with the sun
    const gold = skyUniforms.hbGold.value * (1 - Math.max(oc, w.fog));
    grey.setRGB(0.6, 0.37, 0.35); fog.color.lerp(grey, 0.75 * gold);
    skyUniforms.hbHaze.value = 0.45 + 0.4 * fogAir(alt); // above the haze layer the sky stays deep down to the horizon
    const ec = this.eclipse * smooth(0.1, 0.3, elev);
    this.eclipse = 0;
    this.sun.intensity *= 1 - 0.6 * ec; this.hemi.intensity *= 1 - 0.3 * ec;
    fog.color.multiplyScalar(1 - 0.6 * ec); fog.color.b *= 1 + 0.25 * ec;
    skyUniforms.hbSkyGain.value = SKY_GAIN * (1 - 0.7 * ec);
    this.lit.sun = this.sun.intensity; this.lit.hemi = this.hemi.intensity; this.lit.night = this.night;
    skyUniforms.hbOverCol.value.copy(fog.color);
    glowXf.w = this.cityGlow * smooth(0.15, 0.7, this.night);
    this.bloom.intensity = 0.75 + this.night * 0.55;
    // day: only real emitters / hot speculars bloom (lit white walls reach ~2.5); night: 1.05 so neon glows
    this.bloom.luminanceMaterial.threshold = 3.2 - this.night * 2.15;
    this.grade.saturation = 0.06 - 0.3 * oc; // plus vibrance in the film grade (protects skin / saturated colours)
    this.contrast.contrast = 0.1 - 0.05 * oc;

    // Re-bake the environment map as the sun moves (reflections on cars / glass).
    if (force || Math.abs(t - this.lastEnvTime) > 0.12 || Math.abs(oc - this.lastEnvWx) > 0.06) {
      this.lastEnvTime = t;
      this.lastEnvWx = oc;
      const eu = this.envSky.material.uniforms;
      eu.sunPosition.value.copy(this.sunDir);
      eu.turbidity.value = su.turbidity.value;
      eu.rayleigh.value = su.rayleigh.value;
      eu.mieCoefficient.value = su.mieCoefficient.value;
      eu.mieDirectionalG.value = su.mieDirectionalG.value;
      for (const k of ['cloudCoverage', 'cloudDensity', 'cloudElevation', 'time']) eu[k].value = su[k].value;
      const rt = this.pmrem.fromScene(this.envScene, 0, 1, 30000);
      this.scene.environment = rt.texture;
      this.scene.environmentIntensity = this.envBase * (0.7 + 0.3 * fill + 2.0 * lowSun) * (1 + 0.4 * oc);
      this.envRT?.dispose();
      this.envRT = rt;
    }
  }

  /** Quality preset: AO, shadow resolution / distance, rain density, god rays, motion blur, wet reflections. Default 'ultra'. */
  setQuality(q: Quality) {
    this.quality = q;
    this.post.setQuality(q);
    this.post.setDegrade(0);
    this.shadow.setMapSize(q === 'low' ? 1024 : q === 'medium' ? 1536 : 2048);
    this.shadow.maxDistance = q === 'low' ? 180 : q === 'medium' ? 260 : 350;
    this.shadow.radius = q === 'low' ? 1.5 : 2.2;
    this.rainQuality = q === 'low' ? 0.35 : q === 'medium' ? 0.6 : q === 'high' ? 0.85 : 1;
    this.fxRipples = q === 'high' || q === 'ultra';
    if (this.leverLevel) this.applyLevers(this.leverLevel);
  }

  /** Depth of field for cinematic moments: focus distance (m), or null = off (default). */
  setDof(focus: number | null) { this.post.setDof(focus); }

  private govern() {
    const now = performance.now();
    const ms = now - this.lastFrame;
    this.lastFrame = now;
    const gov = this.dynRes;
    gov.enabled = this.dynamicRes;
    const s = gov.sample(ms, this.hitch.lastJs);
    this.frameMs = gov.frameMs;
    if (s !== null) { this.setPrScale(s); this.post.setSharpen(s); }
    const lv = gov.enabled ? gov.level : 0;
    if (lv !== this.leverLevel) this.applyLevers(lv);
    // last resort, only at the resolution floor and still well below target: step effects down (AO samples, god rays...)
    if (this.dynamicRes && gov.mode === 'normal' && gov.frameMs > 0 && now - this.lastDegrade > 2000) {
      this.lastDegrade = now;
      if (gov.scale <= gov.floor + 1e-3 && gov.frameMs > 11 && !gov.cpuBound) this.post.setDegrade(this.post.degrade + 1);
      else if (gov.frameMs < 7.3 && this.post.degrade > 0) this.post.setDegrade(this.post.degrade - 1);
    }
  }

  /** Shared-GPU degrade levers (DynRes SHARED_LEVERS): 1 shadows (distance 220 m, 1536 tiles, mid every 3rd / far every 6th frame),
   *  2 AO + god rays + motion blur off, 3 wet reflections off, 4 clutter draw distance 120 m. */
  private applyLevers(l: number) {
    this.leverLevel = l;
    const q = this.quality, sh = this.shadow;
    const base = q === 'low' ? 180 : q === 'medium' ? 260 : 350;
    sh.maxDistance = l >= 1 ? Math.min(base, 220) : base;
    sh.midEvery = l >= 1 ? 3 : 2;
    sh.farEvery = l >= 1 ? 6 : 4;
    const map = q === 'low' ? 1024 : q === 'medium' ? 1536 : 2048;
    sh.setMapSize(l >= 1 ? Math.min(map, 1536) : map);
    this.post.setDegrade(l >= 2 ? 4 : 0);
    this.post.ssrOn = l >= 3 ? false : q !== 'low';
    staticBatch.clutterDist = l >= 4 ? 120 : Infinity;
  }

  private setPrScale(s: number) {
    this.prScale = s;
    this.renderer.setPixelRatio(this.basePR * s);
    this.resize();
  }

  /** Compat: cascaded shadows are applied to every built-in lit material automatically; kept so callers can opt in explicitly. */
  registerMaterial<T extends THREE.Material>(mat: T): T { return mat; }

  /** Frames over 25 ms since load (worst first) with the phase that spiked; sinceS filters by seconds since load. */
  hitchLog(opts?: { sinceS?: number; top?: number }) { return this.hitch.report(opts); }

  /** see Warmup.ahead */
  warmAhead(maxMs: number) { return this.warm.ahead(maxMs); }

  /**
   * Last word on daylight: whatever features did to the lights this frame, day stays day. A feature may dim the sun or
   * shade by a fifth and lift the night term a little (never enough to switch headlights and night materials on).
   */
  private guardDaylight() {
    const L = this.lit;
    if (this.sun.intensity < L.sun * 0.8) this.sun.intensity = L.sun * 0.8;
    if (this.hemi.intensity < L.hemi * 0.8) this.hemi.intensity = L.hemi * 0.8;
    const n = Math.min(1, L.night + 0.15);
    if (globalUniforms.uNight.value > n) globalUniforms.uNight.value = n;
  }

  render(dt: number) {
    renderAB.begin();
    this.guardDaylight();
    this.hitch.begin();
    this.renderer.info.reset();
    this.renderer.shadowMap.needsUpdate = true;
    this.diet.frame();
    this.warm.step();
    this.govern();
    this.eventLights.update(this.camera);
    this.composer.render(dt);
    this.hitch.end();
    renderAB.end(this.hitch.lastJs);
  }
}
