// S472 [M2] Mobile Graphics: 30 fps on a phone, well under 1 GB.
// Only when TIER === 'mobile'; otherwise nothing at all (the stream / desktop path is untouched).
//  - No post-processing composer: the scene renders into ONE render target (with depth: the canvas is created without a
//    depth buffer) and a single full-screen quad blits it to the canvas with ACES tone mapping + sRGB. No AO, SSR, god
//    rays, bloom, SMAA, motion blur. `?post=1` restores the full composer (for comparison).
//  - Shadows off, quality 'low', short draw distance (camera far 750) with the haze pulled in so the edge is hidden.
//  - Pixel ratio governor: min(devicePixelRatio, 1.5) x rs, rs adapts 0.45..1 to hold ~30 fps (`?rs=` pins it).
//  - Fewer pedestrians and AI cars.
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { IS_MOBILE } from '../core/Tier';
import { fogAir, skyUniforms } from './Atmosphere';

const Q = new URLSearchParams(location.search);
const FAR = 750;
const FOG_MIN = 0.0024; // exp2 haze: ~6 % visibility at 700 m

export class MobileGfx implements System {
  active = false;
  rs = 0.7;
  fps = 0;
  private pinned = false;
  private game: Game;
  private rt: THREE.WebGLRenderTarget | null = null;
  private quad: THREE.Mesh | null = null;
  private qScene = new THREE.Scene();
  private qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private frames = 0;
  private t0 = performance.now();
  private lastW = 0; private lastH = 0;
  private direct = !Q.has('post');

  constructor(game: Game) {
    this.game = game;
    (game as any).mobileGfx = this;
    if (!IS_MOBILE) return;
    this.active = true;
    const gfx = game.gfx as any, r = game.gfx.renderer;
    const rsq = parseFloat(Q.get('rs') ?? '');
    if (rsq >= 0.3 && rsq <= 1.5) { this.rs = rsq; this.pinned = true; }
    try { gfx.setQuality('low'); } catch { /* ok */ }
    gfx.dynamicRes = false;
    // shadows off
    r.shadowMap.enabled = false;
    gfx.sun.castShadow = false;
    // post: off (direct) or the cheapest composer
    try { gfx.post.ssrOn = false; gfx.post.setDegrade(4); if (gfx.ao && 'enabled' in gfx.ao) gfx.ao.enabled = false; } catch { /* ok */ }
    gfx.rainQuality = 0.25;
    gfx.fxRipples = false;
    // draw distance + haze
    gfx.camera.far = FAR; gfx.camera.updateProjectionMatrix();
    const upd = gfx.update.bind(gfx);
    gfx.update = (dt: number, focus: THREE.Vector3) => {
      upd(dt, focus);
      const fog = gfx.scene.fog as THREE.FogExp2 | null;
      const min = FOG_MIN / fogAir(gfx.camera.position.y); // the haze thins with height: keep hiding the draw distance from the air
      if (fog && fog.density < min) fog.density = min;
      skyUniforms.hbHaze.value = 1; // no seam between the end of the drawn world and the sky
      if (gfx.camera.far !== FAR) { gfx.camera.far = FAR; gfx.camera.updateProjectionMatrix(); }
      if (this.direct) r.toneMappingExposure = 1.05 + 0.35 * (gfx.night ?? 0);
    };
    if (this.direct) this.installDirect();
    // crowd + traffic: about 40 %
    const peds = (game as any).pedestrians; if (peds && 'capFixed' in peds) peds.capFixed = 18;
    if (game.traffic && 'target' in game.traffic) (game.traffic as any).target = 10;
    this.applyPR();
  }

  /** Replace Gfx.render with scene -> one HDR target -> tone-mapped quad. */
  private installDirect() {
    const gfx = this.game.gfx as any, r = this.game.gfx.renderer;
    const ext = r.extensions;
    const half = ext.has('EXT_color_buffer_half_float') || ext.has('EXT_color_buffer_float');
    this.rt = new THREE.WebGLRenderTarget(4, 4, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, depthBuffer: true, stencilBuffer: false, samples: 0 });
    this.rt.texture.generateMipmaps = false;
    const mat = new THREE.MeshBasicMaterial({ map: this.rt.texture, depthTest: false, depthWrite: false });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    this.quad.frustumCulled = false;
    this.qScene.add(this.quad);
    r.toneMapping = THREE.ACESFilmicToneMapping;
    const cam = this.game.gfx.camera, scene = this.game.gfx.scene;
    const size = new THREE.Vector2();
    gfx.render = (_dt: number) => {
      gfx.hitch?.begin?.();
      r.info.reset();
      try { gfx.diet?.frame?.(); } catch { /* culling helper is optional */ }
      try { gfx.eventLights?.update?.(cam); } catch { /* optional */ }
      r.getDrawingBufferSize(size);
      if (this.rt!.width !== size.x || this.rt!.height !== size.y) this.rt!.setSize(size.x, size.y);
      r.setRenderTarget(this.rt);
      // postprocessing's EffectComposer (built by Gfx even on phones) sets renderer.autoClear = false, so nothing clears
      // this target: stale depth made moving things (players, cars, the camera) leave ghost trails. Clear explicitly.
      r.clear(true, true, false);
      r.render(scene, cam);
      r.setRenderTarget(null);
      r.render(this.qScene, this.qCam);
      gfx.hitch?.end?.();
    };
  }

  private applyPR() {
    const r = this.game.gfx.renderer;
    const pr = Math.min(window.devicePixelRatio || 1, 1.5) * this.rs;
    if (Math.abs(r.getPixelRatio() - pr) > 0.01) { r.setPixelRatio(pr); this.game.gfx.resize(); }
    this.lastW = window.innerWidth; this.lastH = window.innerHeight;
  }

  update(): void {
    if (!this.active) return;
    if (window.innerWidth !== this.lastW || window.innerHeight !== this.lastH) this.applyPR(); // rotation / toolbar change
    this.frames++;
    const now = performance.now(), el = now - this.t0;
    if (el < 3000) return;
    this.fps = (this.frames * 1000) / el;
    this.frames = 0; this.t0 = now;
    (this.game.gfx as any).frameMs = 1000 / Math.max(1, this.fps);
    this.singlePass();
    if (this.pinned || document.hidden) return;
    if (this.fps < 26 && this.rs > 0.45) { this.rs = Math.max(0.45, +(this.rs - 0.1).toFixed(2)); this.applyPR(); }
    else if (this.fps > 40 && this.rs < 1) { this.rs = Math.min(1, +(this.rs + 0.05).toFixed(2)); this.applyPR(); }
  }

  /** three draws a transparent DoubleSide material in TWO passes (back faces, then front) and flips material.side +
   *  needsUpdate twice per object per frame to do it: each flip makes three re-derive the program parameters and cache key
   *  (string building = steady garbage; WebKit's web process grows with allocation churn even when nothing is retained).
   *  Phones draw those in one pass (forceSinglePass), every 3 s for newly added materials. */
  private spSeen = new WeakSet<object>();
  singlePassN = 0;
  private singlePass() {
    try {
      this.game.gfx.scene.traverse((o: any) => {
        const m = o.material; if (!m) return;
        const one = (x: any) => { if (!x || this.spSeen.has(x)) return; this.spSeen.add(x); if (x.transparent && x.side === THREE.DoubleSide && !x.forceSinglePass) { x.forceSinglePass = true; this.singlePassN++; } };
        if (Array.isArray(m)) for (const x of m) one(x); else one(m);
      });
    } catch { /* scene mid-change */ }
  }

  debug() {
    const r = this.game.gfx.renderer;
    return { active: this.active, visible: false, direct: this.direct && this.active, rs: this.rs, pixelRatio: +r.getPixelRatio().toFixed(2), fps: +this.fps.toFixed(1), far: this.game.gfx.camera.far, shadows: r.shadowMap.enabled, calls: r.info.render.calls, singlePass: this.singlePassN };
  }
}
