import * as THREE from 'three';
import { Effect, BlendFunction, Pass } from 'postprocessing';

/**
 * NaN-proofing for the HDR chain. One bad pixel (NaN / Inf / negative from some material) must never reach bloom or the
 * exposure meter, which would spread it over the whole frame.
 *  - SanitizeEffect: merged into the (always-on) pass right before bloom / exposure: non-finite -> 0, negative -> 0,
 *    HDR clamped (hue-preserving) to `maxHdr`.
 *  - FrameWatchdog: every ~0.5 s reads back a 4x4 summary (256 taps) of the final LDR frame; if it is NaN or fully black
 *    while the HDR meter says the scene is lit, pushes ONE line to the error sink (game.errors) naming the most recently
 *    created additive / toneMapped:false materials in the scene.
 */

/** NaN/Inf test by exponent bits: the D3D compiler behind ANGLE drops isnan() ("value cannot be NaN"), bit tests survive. */
export const BAD_GLSL = /* glsl */ `
bool hbBad(vec3 c){ uvec3 u = floatBitsToUint(c) & 0x7f800000u; return any(equal(u, uvec3(0x7f800000u))); }
`;

export class SanitizeEffect extends Effect {
  constructor(maxHdr = 64) {
    super('HbSanitize', /* glsl */ `
      uniform float uMaxHdr;
      ${BAD_GLSL}
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        vec3 c = inputColor.rgb;
        if (hbBad(c)) c = vec3(0.0); // + max/min below: belt and braces

        c = max(c, vec3(0.0));
        float m = max(c.r, max(c.g, c.b));
        c *= min(1.0, uMaxHdr / max(m, 1e-6));
        outputColor = vec4(min(c, vec3(uMaxHdr)), 1.0);
      }`,
    { blendFunction: BlendFunction.SRC, uniforms: new Map([['uMaxHdr', new THREE.Uniform(maxHdr)]]) });
  }
  set maxHdr(v: number) { this.uniforms.get('uMaxHdr')!.value = v; }
}

const VERT = 'varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';

export class FrameWatchdog extends Pass {
  /** where fault lines go (Game.errors); null = console only */
  sink: string[] | null = null;
  /** HDR meter of the same frame (ExposureEffect.avgLum): the frame counts as "lit" above `litLum` */
  meter: () => number = () => -1;
  litLum = 0.05;
  /** seconds of silence after boot and after any camera jump > 25 m (teleport / respawn / cut) */
  grace = 3;
  /** consecutive bad samples (0.5 s apart) required before reporting */
  confirm = 2;
  /** optional camera for jump detection */
  viewCam: THREE.Camera | null = null;
  private quiet = 3;
  private bad = 0;
  private lastCam = new THREE.Vector3(1e9, 0, 0);
  private camNow = new THREE.Vector3();
  /** last summary: mean LDR luminance, NaN fraction, black fraction */
  readonly last = { lum: -1, nan: 0, black: 0 };
  /** number of faults reported so far */
  faults = 0;
  private rt = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  private px = new Uint8Array(4 * 4 * 4);
  private mat: THREE.ShaderMaterial;
  private acc = 0;
  private pending = false;
  private lastReport = -1e9;

  constructor(private scene3d: THREE.Scene) {
    super('HbFrameWatchdog');
    this.needsSwap = false;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { tInput: { value: null } },
      vertexShader: VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tInput; varying vec2 vUv;
        ${BAD_GLSL}
        void main(){
          vec2 base = floor(vUv * 4.0) / 4.0;
          float sl = 0.0, sn = 0.0, sb = 0.0;
          for (int j = 0; j < 4; j++) for (int i = 0; i < 4; i++) {
            vec3 c = texture2D(tInput, base + (vec2(i, j) + 0.5) / 16.0).rgb;
            bool bad = hbBad(c);
            float l = bad ? 0.0 : clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
            sl += l; sn += bad ? 1.0 : 0.0; sb += l < 0.003 ? 1.0 : 0.0;
          }
          gl_FragColor = vec4(sl / 16.0, sn / 16.0, sb / 16.0, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.fullscreenMaterial = this.mat;
  }

  render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, _out: THREE.WebGLRenderTarget, dt = 0) {
    this.acc += dt;
    this.quiet -= dt;
    if (this.viewCam) {
      this.camNow.setFromMatrixPosition(this.viewCam.matrixWorld);
      if (this.camNow.distanceToSquared(this.lastCam) > 625) { this.quiet = this.grace; this.bad = 0; }
      this.lastCam.copy(this.camNow);
    }
    if (this.acc < 0.5 || this.pending) return;
    if (this.quiet > 0) { this.acc = 0; return; }
    this.acc = 0;
    this.mat.uniforms.tInput.value = inputBuffer.texture;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.rt);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(prev);
    this.pending = true;
    renderer.readRenderTargetPixelsAsync(this.rt, 0, 0, 4, 4, this.px).then(() => {
      this.pending = false;
      let l = 0, n = 0, b = 0;
      for (let i = 0; i < 16; i++) { l += this.px[i * 4]; n += this.px[i * 4 + 1]; b += this.px[i * 4 + 2]; }
      this.last.lum = l / (16 * 255); this.last.nan = n / (16 * 255); this.last.black = b / (16 * 255);
      const hdr = this.meter();
      // "black" = the final frame is near-black although the HDR input was clearly lit (exposure / post collapse).
      // A genuinely dark scene (camera inside geometry, night, tunnel) has a dark HDR meter too and is not reported.
      const blackout = (this.last.black > 0.97 || this.last.lum < 0.01) && hdr > this.litLum;
      const fault = this.last.nan > 0.02 || blackout;
      this.bad = fault && this.quiet <= 0 ? this.bad + 1 : 0;
      if (this.bad >= this.confirm) this.report(blackout ? 'black frame' : 'NaN frame', hdr);
    }).catch(() => { this.pending = false; });
  }

  private report(kind: string, hdr: number) {
    const now = performance.now();
    if (now - this.lastReport < 30000) return;
    this.lastReport = now;
    this.faults++;
    // suspects: the most recently created (highest id) additive or non-tone-mapped materials in the scene
    const seen = new Set<number>(), sus: THREE.Material[] = [];
    this.scene3d.traverse((o) => {
      const m = (o as THREE.Mesh).material;
      if (!m) return;
      for (const mm of Array.isArray(m) ? m : [m]) {
        if (seen.has(mm.id)) continue;
        seen.add(mm.id);
        if (mm.blending === THREE.AdditiveBlending || mm.toneMapped === false) sus.push(mm);
      }
    });
    sus.sort((a, b) => b.id - a.id);
    const names = sus.slice(0, 4).map((m) => `#${m.id} ${m.type}${m.name ? ` '${m.name}'` : ''}${m.blending === THREE.AdditiveBlending ? ' additive' : ''}${m.toneMapped === false ? ' noTone' : ''}`);
    const line = `[render] ${kind}: lum ${this.last.lum.toFixed(3)} nan ${(this.last.nan * 100).toFixed(0)}% hdrMeter ${hdr.toFixed(3)}; newest additive/noTone mats: ${names.join(', ') || 'none'}`;
    if (this.sink) this.sink.push(line);
    console.warn(line);
  }

  dispose() { this.rt.dispose(); this.mat.dispose(); super.dispose(); }
}
