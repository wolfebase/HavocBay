import * as THREE from 'three';
import {
  EffectComposer, RenderPass, EffectPass, BloomEffect, VignetteEffect, SMAAEffect, ToneMappingEffect, ToneMappingMode,
  ChromaticAberrationEffect, KernelSize, HueSaturationEffect, BrightnessContrastEffect, GodRaysEffect, DepthOfFieldEffect, BlendFunction,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { ExposureEffect, FilmGradeEffect, LensFlareEffect, WetReflectionEffect, LensFxEffect, LensDirtEffect } from './PostFx';
import { SanitizeEffect, FrameWatchdog } from './FrameGuard';
import { SharpenEffect } from './DynRes';

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** Per-frame inputs from Gfx / game state. */
export interface PostInputs {
  dt: number; night: number; sunDir: THREE.Vector3; sunVis: number; sunColor: THREE.Color;
  overcast: number; rain: number; wet: number; speed: number; flash: number;
}

/**
 * The post-processing chain:
 *   Render -> N8AO -> [wet SSR-lite] -> [DoF] -> exposure + god rays + bloom + lens flare + ACES + grade + split-tone/grain +
 *   vignette -> SMAA -> [lens rain + speed blur] -> chromatic aberration.
 * Bracketed passes are switched off when idle so they cost nothing.
 */
export class PostStack {
  composer: EffectComposer;
  ao: N8AOPostPass;
  bloom: BloomEffect;
  chroma: ChromaticAberrationEffect;
  vignette: VignetteEffect;
  grade: HueSaturationEffect;
  contrast: BrightnessContrastEffect;
  exposure = new ExposureEffect();
  film = new FilmGradeEffect();
  flare = new LensFlareEffect();
  wetFx = new WetReflectionEffect();
  lens = new LensFxEffect();
  /** lens dirt lit by bright lights (night-weighted); strength at full night, 0 = off */
  dirt = new LensDirtEffect();
  dirtNight = 0.55;
  dirtOn = true;
  /** NaN / Inf / negative scrub + HDR clamp, merged into the always-on pass before bloom & the exposure meter */
  sanitize = new SanitizeEffect(64);
  /** dev watchdog: reports black / NaN frames to `watchdog.sink` (Weather points it at game.errors) */
  watchdog: FrameWatchdog;
  /** sharpen while the dynamic render scale is below 1 (pass disabled at full scale) */
  sharpen = new SharpenEffect();
  private sharpPass: EffectPass;
  godRays: GodRaysEffect;
  dof: DepthOfFieldEffect;
  /** auto exposure on/off (off = scripted exposure 1.0) */
  autoExposure = true;
  /** current exposure multiplier */
  expo = 1;
  /** scene luminance (geometric mean, pre-tonemap) that maps to exposure 1.0 - calibrate with exposure.avgLum */
  exposureKey = 0.22;
  godRaysOn = true;
  motionBlurOn = true;
  ssrOn = true;
  private wetPass: EffectPass;
  private dofPass: EffectPass;
  private lensPass: EffectPass;
  private dofTarget: number | null = null;
  private v = new THREE.Vector3();

  constructor(renderer: THREE.WebGLRenderer, private scene: THREE.Scene, private camera: THREE.PerspectiveCamera, sunMesh: THREE.Mesh) {
    this.composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType });
    this.composer.addPass(new RenderPass(scene, camera));
    this.ao = new N8AOPostPass(scene, camera, window.innerWidth, window.innerHeight);
    this.ao.configuration.aoRadius = 2.2;
    this.ao.configuration.distanceFalloff = 1.0;
    this.ao.configuration.intensity = 3.2;
    this.ao.configuration.halfRes = true;
    // n8ao flips itself into "transparency aware" mode when it sees a transparent material with depthWrite on, and then
    // re-renders the WHOLE scene twice per frame (measured: +3 ms). Never worth it here.
    (this.ao as any).autoDetectTransparency = false;
    (this.ao.configuration as any).transparencyAware = false;
    this.ao.configuration.depthAwareUpsampling = true;
    this.composer.addPass(this.ao as any);

    // wet SSR-lite + sanitize share ONE always-on pass (SSR early-outs when dry; sanitize runs after its smear so a bad
    // pixel can't be spread by it either). Everything downstream - DoF, exposure meter, bloom, god rays - sees clean HDR.
    this.wetPass = new EffectPass(camera, this.wetFx, this.sanitize);
    this.composer.addPass(this.wetPass);
    this.dof = new DepthOfFieldEffect(camera, { worldFocusDistance: 12, worldFocusRange: 10, bokehScale: 3.5, resolutionScale: 0.5 });
    this.dofPass = new EffectPass(camera, this.dof);
    this.dofPass.enabled = false;
    this.composer.addPass(this.dofPass);

    this.godRays = new GodRaysEffect(camera, sunMesh, {
      blendFunction: BlendFunction.ADD, samples: 60, density: 0.96, decay: 0.925, weight: 0.32, exposure: 0.5, clampMax: 1,
      resolutionScale: 0.5, kernelSize: KernelSize.SMALL, blur: true,
    });
    this.bloom = new BloomEffect({ intensity: 1.1, luminanceThreshold: 0.92, luminanceSmoothing: 0.25, mipmapBlur: true, radius: 0.8, kernelSize: KernelSize.LARGE });
    this.chroma = new ChromaticAberrationEffect({ offset: new THREE.Vector2(0.0004, 0.0004), radialModulation: true, modulationOffset: 0.3 });
    this.vignette = new VignetteEffect({ darkness: 0.5, offset: 0.28 });
    const tone = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.grade = new HueSaturationEffect({ saturation: 0.16 });
    this.contrast = new BrightnessContrastEffect({ contrast: 0.1, brightness: -0.01 });
    this.dirt.bloomTexture = this.bloom.texture;
    this.composer.addPass(new EffectPass(camera, this.exposure, this.godRays, this.bloom, this.flare, this.dirt, tone, this.grade, this.contrast, this.film, this.vignette));
    this.composer.addPass(new EffectPass(camera, new SMAAEffect()));
    this.lensPass = new EffectPass(camera, this.lens);
    this.lensPass.enabled = false;
    this.composer.addPass(this.lensPass);
    this.sharpPass = new EffectPass(camera, this.sharpen);
    this.sharpPass.enabled = false;
    this.composer.addPass(this.sharpPass);
    this.watchdog = new FrameWatchdog(scene);
    this.watchdog.meter = () => this.exposure.avgLum;
    this.watchdog.viewCam = camera;
    this.composer.addPass(this.watchdog);
    this.composer.addPass(new EffectPass(camera, this.chroma));
  }

  /** Render-scale sharpen: 0 at scale 1 -> full at the 0.7 floor. */
  setSharpen(scale: number) {
    const a = Math.min(1, Math.max(0, (1 - scale) / 0.3));
    this.sharpen.amount = 0.35 + 0.65 * a;
    this.sharpPass.enabled = scale < 0.999;
  }

  /** null = off; otherwise focus distance in metres (cinematic moments). */
  setDof(focus: number | null) {
    this.dofTarget = focus;
    this.dofPass.enabled = focus !== null;
    if (focus !== null) {
      this.dof.cocMaterial.worldFocusDistance = focus;
      this.dof.cocMaterial.worldFocusRange = Math.max(3, focus * 0.6);
    }
  }
  get dofFocus() { return this.dofTarget; }

  setQuality(q: Quality) {
    this.quality = q;
    this.applyLevels();
  }

  /**
   * Effect degradation steps used by the dynamic-resolution guard BEFORE it touches pixel ratio (0 = preset as-is):
   * 1 AO -> 8 samples / 1 denoise pass, 2 god rays 30 samples + SSR 10 steps, 3 god rays off + motion blur off, 4 AO off.
   */
  degrade = 0;
  static readonly MAX_DEGRADE = 4;
  private quality: Quality = 'ultra';

  private applyLevels() {
    const q = this.quality, d = this.degrade;
    const ao = this.ao as any;
    const c = this.ao.configuration;
    ao.enabled = q !== 'low' && d < 4;
    // AO is the most expensive pass: always half-res (depth-aware upsample), few samples, small denoise radius.
    c.halfRes = true;
    c.screenSpaceRadius = false;
    c.neuralDenoise = false;
    c.aoSamples = q === 'ultra' && d === 0 ? 12 : 8;
    c.denoiseSamples = 4;
    c.denoiseRadius = 6;
    c.denoiseIterations = q === 'ultra' && d === 0 ? 2 : 1;
    this.godRaysOn = q !== 'low' && d < 3;
    this.godRays.godRaysMaterial.samples = q === 'medium' || d >= 2 ? 30 : 48;
    this.motionBlurOn = q !== 'low' && d < 3;
    this.ssrOn = q !== 'low';
    this.dirtOn = q === 'high' || q === 'ultra';
    this.wetFx.uniforms.get('uSteps')!.value = q === 'medium' || d >= 2 ? 10 : q === 'high' ? 16 : 20;
  }

  /** Called by the dynamic guard: step effects down/up. Returns false when there is nothing left to change. */
  setDegrade(level: number): boolean {
    const l = Math.max(0, Math.min(PostStack.MAX_DEGRADE, level));
    if (l === this.degrade) return false;
    this.degrade = l;
    this.applyLevels();
    return true;
  }

  update(i: PostInputs) {
    const cam = this.camera;
    // ---- exposure: measured luminance -> gentle eye adaptation around a daylight key; lightning makes the eye clamp down
    let target = 1;
    if (this.autoExposure && this.exposure.avgLum > 0) {
      // night floor 0.85 -> 1.05: bright skyline / signs in view must not pull dim lamp pools down into the black
      target = Math.min(1.25 + 0.55 * i.night, Math.max(0.85 + 0.2 * i.night, Math.pow(this.exposureKey / this.exposure.avgLum, 0.35)));
    }
    if (!Number.isFinite(target)) target = this.expo; // hold
    const rate = target < this.expo ? 2.2 : 0.9; // adapt faster to bright than to dark
    this.expo += (target - this.expo) * Math.min(1, i.dt * rate);
    if (!Number.isFinite(this.expo)) this.expo = 1;
    this.expo = Math.min(2.5, Math.max(0.3, this.expo));
    this.exposure.exposure = this.expo;
    // ---- god rays: strongest at golden hour, visible whenever the sun disc is
    const el = i.sunDir.y;
    const golden = smooth(-0.02, 0.08, el) * (1 - smooth(0.3, 0.65, el));
    const gr = this.godRaysOn ? i.sunVis * (0.08 + 0.92 * golden) * (1 - i.overcast) : 0;
    this.godRays.blendMode.opacity.value = gr;
    this.godRays.godRaysMaterial.weight = 0.22 + 0.2 * golden;
    // ---- lens flare: project the sun; fade near the frame edge / behind camera
    this.v.copy(cam.position).addScaledVector(i.sunDir, 2500).project(cam);
    const onScreen = this.v.z < 1 && Math.abs(this.v.x) < 1.3 && Math.abs(this.v.y) < 1.3;
    const edge = 1 - smooth(0.85, 1.3, Math.max(Math.abs(this.v.x), Math.abs(this.v.y)));
    const fu = this.flare.uniforms;
    fu.get('uSun')!.value.set(this.v.x * 0.5 + 0.5, this.v.y * 0.5 + 0.5);
    fu.get('uStrength')!.value = onScreen ? i.sunVis * edge * (1 - i.overcast) * (0.25 + 0.75 * golden) : 0;
    const sc = i.sunColor, m = Math.max(sc.r, sc.g, sc.b, 1e-3);
    fu.get('uTint')!.value.setRGB(sc.r / m, sc.g / m, sc.b / m);
    // ---- lens dirt: catches bright lights at night (and a hint at golden hour when the sun's bloom is in frame)
    this.dirt.strength = this.dirtOn ? this.dirtNight * (0.15 + 0.85 * i.night) * (1 + 0.6 * i.rain) : 0;
    // ---- wet reflections
    if (this.ssrOn && i.wet > 0.02) this.wetFx.sync(cam, i.wet, i.night);
    else this.wetFx.uniforms.get('uWet')!.value = 0;
    // ---- lens rain + speed blur
    cam.getWorldDirection(this.v);
    const lensRain = i.rain * (0.55 + 0.45 * smooth(-0.4, 0.3, this.v.y));
    const blur = this.motionBlurOn ? smooth(33, 75, i.speed) : 0;
    this.lens.rain = lensRain;
    this.lens.blur = blur;
    this.lensPass.enabled = lensRain > 0.01 || blur > 0.001;
    // ---- grade: split tone stronger at night (cool shadows / warm highlights), cooler & flatter in rain
    this.film.split = 0.12 + 0.88 * i.night + 0.3 * i.overcast; // day: barely there (shade stays neutral grey)
    this.film.vibrance = 0.14 * (1 - i.overcast);
    const ft = this.film.uniforms;
    ft.get('uShadowTint')!.value.set(-0.025 - 0.01 * i.overcast, 0.0, 0.045 + 0.015 * i.overcast);
    ft.get('uHighTint')!.value.set(0.04 * (1 - i.overcast), 0.015, -0.03 * (1 - i.overcast));
    void this.scene;
  }
}
