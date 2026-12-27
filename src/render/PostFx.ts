import * as THREE from 'three';
import { Effect, EffectAttribute, BlendFunction } from 'postprocessing';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { BAD_GLSL } from './FrameGuard';

/** Custom post effects (pmndrs `postprocessing` Effect API). All helper names are hb-prefixed to survive shader merging. */

const NOISE = /* glsl */ `
float hbPH(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
`;

// ---------------------------------------------------------------------------------------------------------------- exposure
/**
 * Eye adaptation. update() renders the frame's log-luminance into a small mip-mapped target, collapses it to 1x1
 * (RGBA8-encoded), and reads it back asynchronously a few times per second (no stall). Gfx turns `avgLum` into
 * `exposure` (smoothed); the shader multiplies the HDR colour before tone mapping.
 */
export class ExposureEffect extends Effect {
  /** measured average scene luminance (geometric mean), -1 until the first readback */
  avgLum = -1;
  private lumRT = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true, depthBuffer: false });
  private outRT = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  private lumQuad: FullScreenQuad;
  private outQuad: FullScreenQuad;
  private lumMat: THREE.ShaderMaterial;
  private frame = 0;
  private pending = false;
  private px = new Uint8Array(4);

  constructor() {
    super('HbExposure', /* glsl */ `
      uniform float uExposure;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){ outputColor = vec4(inputColor.rgb * uExposure, inputColor.a); }`,
    { blendFunction: BlendFunction.SRC, uniforms: new Map([['uExposure', new THREE.Uniform(1)]]) });
    this.lumMat = new THREE.ShaderMaterial({
      uniforms: { tInput: { value: null } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tInput; varying vec2 vUv;
        ${BAD_GLSL}
        void main(){
          vec3 c = texture2D(tInput, vUv).rgb;
          bool bad = hbBad(c); // non-finite samples carry no weight (never poison the meter)
          float l = bad ? 1e-4 : clamp(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4, 64.0);
          vec2 d = (vUv - 0.5) * vec2(1.6, 2.0);
          float w = bad ? 0.0 : 1.0 - 0.6 * smoothstep(0.2, 1.0, dot(d, d)); // centre weighted
          gl_FragColor = vec4(log2(max(l, 1e-4)) * w, w, 0.0, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    });
    this.lumQuad = new FullScreenQuad(this.lumMat);
    this.outQuad = new FullScreenQuad(new THREE.ShaderMaterial({
      uniforms: { tLum: { value: this.lumRT.texture } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D tLum; varying vec2 vUv;
        ${BAD_GLSL}
        void main(){
          vec2 s = textureLod(tLum, vec2(0.5), 6.0).rg;
          float v = clamp((s.x / max(s.y, 1e-3) + 12.0) / 16.0, 0.0, 1.0); // log2 lum in [-12, 4]
          if (hbBad(vec3(v))) v = 0.0; // -> JS sees the floor value and holds (see below)
          float hi = floor(v * 255.0) / 255.0;
          gl_FragColor = vec4(hi, fract(v * 255.0), 0.0, 1.0);
        }`,
      depthTest: false, depthWrite: false,
    }));
  }

  set exposure(v: number) { this.uniforms.get('uExposure')!.value = v; }
  get exposure() { return this.uniforms.get('uExposure')!.value; }

  update(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget) {
    if (this.frame++ % 8 !== 0 || this.pending) return;
    this.lumMat.uniforms.tInput.value = inputBuffer.texture;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.lumRT);
    this.lumQuad.render(renderer);
    renderer.setRenderTarget(this.outRT);
    this.outQuad.render(renderer);
    renderer.setRenderTarget(prev);
    this.pending = true;
    renderer.readRenderTargetPixelsAsync(this.outRT, 0, 0, 1, 1, this.px).then(() => {
      const v = (this.px[0] + this.px[1] / 255) / 255;
      const lum = Math.pow(2, v * 16 - 12);
      // hold the previous reading on garbage (non-finite, or the exact floor a NaN collapses to)
      if (Number.isFinite(lum) && v > 0) this.avgLum = Math.min(16, Math.max(1e-4, lum));
      this.pending = false;
    }).catch(() => { this.pending = false; });
  }
}

// ------------------------------------------------------------------------------------------------------------- film grade
/** Post-tonemap split-tone (cool shadows / warm highlights) + very subtle animated film grain. */
export class FilmGradeEffect extends Effect {
  constructor() {
    super('HbFilmGrade', /* glsl */ `
      uniform vec3 uShadowTint, uHighTint; uniform float uSplit, uGrain, uVib;
      ${NOISE}
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        vec3 c = max(inputColor.rgb, vec3(0.0)); // HueSaturation boost can push saturated blues negative -> NaN in sRGB encode
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        // vibrance: boost muted colours, leave already-saturated ones (skin, neon, paint) alone
        float hbMx = max(c.r, max(c.g, c.b)), hbMn = min(c.r, min(c.g, c.b));
        float hbSat = (hbMx - hbMn) / max(hbMx, 1e-4);
        c = max(mix(vec3(l), c, 1.0 + uVib * (1.0 - hbSat) * (1.0 - hbSat)), vec3(0.0));
        float ws = 1.0 - smoothstep(0.0, 0.45, l), wh = smoothstep(0.4, 1.0, l);
        c *= 1.0 + (uShadowTint * ws + uHighTint * wh) * uSplit * 3.0; // multiplicative: never lifts or tints black
        float g = hbPH(uv * resolution + fract(time * 13.7) * 117.0) - 0.5;
        c += g * uGrain * (1.0 - 0.6 * l);
        outputColor = vec4(max(c, 0.0), inputColor.a);
      }`,
    {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>([
        ['uShadowTint', new THREE.Uniform(new THREE.Vector3(-0.025, 0.0, 0.045))],
        ['uHighTint', new THREE.Uniform(new THREE.Vector3(0.04, 0.015, -0.03))],
        ['uSplit', new THREE.Uniform(0.5)], ['uGrain', new THREE.Uniform(0.011)], ['uVib', new THREE.Uniform(0.14)],
      ]),
    });
  }
  set split(v: number) { this.uniforms.get('uSplit')!.value = v; }
  set grain(v: number) { this.uniforms.get('uGrain')!.value = v; }
  set vibrance(v: number) { this.uniforms.get('uVib')!.value = v; }
}

// -------------------------------------------------------------------------------------------------------------- lens flare
/**
 * Procedural sun lens flare: ghosts along the sun->centre axis, a halo ring, an anamorphic horizontal streak and lens dirt
 * that lights up when the sun is near the frame. Occlusion is measured from the depth buffer around the sun position.
 */
export class LensFlareEffect extends Effect {
  constructor() {
    super('HbLensFlare', /* glsl */ `
      uniform vec2 uSun; uniform float uStrength; uniform vec3 uTint;
      ${NOISE}
      float hbVN(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(hbPH(i), hbPH(i+vec2(1,0)), f.x), mix(hbPH(i+vec2(0,1)), hbPH(i+vec2(1,1)), f.x), f.y); }
      float hbOcc(){
        float o = 0.0;
        for (int i = 0; i < 9; i++) {
          vec2 off = vec2(float(i % 3) - 1.0, float(i / 3) - 1.0) * 0.012;
          o += step(0.99999, readDepth(uSun + off));
        }
        return o / 9.0;
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        outputColor = inputColor;
        if (uStrength < 0.002) return;
        float vis = hbOcc() * uStrength;
        if (vis < 0.002) return;
        vec2 asp = vec2(aspect, 1.0);
        vec2 toC = vec2(0.5) - uSun;
        vec3 f = vec3(0.0);
        // ghosts
        for (int i = 0; i < 5; i++) {
          float k = float(i) * 0.37 + 0.25;
          vec2 gp = uSun + toC * k * 2.0;
          float r = 0.02 + 0.035 * fract(float(i) * 0.618 + 0.2);
          float d = length((uv - gp) * asp);
          float g = smoothstep(r, r * 0.55, d) * (0.5 + 0.5 * smoothstep(r * 0.4, r, d));
          vec3 gc = mix(vec3(0.35, 0.6, 1.0), vec3(1.0, 0.55, 0.3), fract(float(i) * 0.43));
          f += gc * g * 0.07;
        }
        // halo ring around the centre-mirrored sun
        float dh = length((uv - (uSun + toC * 1.25)) * asp);
        f += vec3(0.6, 0.75, 1.0) * smoothstep(0.03, 0.0, abs(dh - 0.22)) * 0.04;
        // anamorphic streak + core glow
        vec2 ds = (uv - uSun) * asp;
        f += uTint * exp(-abs(ds.y) * 220.0) * exp(-abs(ds.x) * 2.2) * 0.35;
        f += uTint * exp(-length(ds) * 9.0) * 0.18;
        // lens dirt revealed by the sun
        // (rotated octaves + soft threshold: thresholded value noise reads as grid-aligned squares otherwise)
        vec2 dq = uv * asp;
        float dn = hbVN(mat2(0.8, -0.6, 0.6, 0.8) * dq * 6.0) * 0.55 + hbVN(mat2(0.28, 0.96, -0.96, 0.28) * dq * 17.0 + 3.0) * 0.3 + hbVN(dq * 41.0 + 7.0) * 0.15;
        float dirt = smoothstep(0.42, 0.9, dn);
        f += uTint * dirt * exp(-length(ds) * 2.2) * 0.12;
        outputColor = vec4(inputColor.rgb + f * vis, inputColor.a);
      }`,
    {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([
        ['uSun', new THREE.Uniform(new THREE.Vector2(0.5, 0.5))], ['uStrength', new THREE.Uniform(0)],
        ['uTint', new THREE.Uniform(new THREE.Color(1, 0.85, 0.6))],
      ]),
    });
  }
}

// ------------------------------------------------------------------------------------------------------- wet reflections
/**
 * SSR-lite for wet ground: for pixels on the (flat, horizontal) street level, march the mirrored view ray in world space
 * against the depth buffer and add what it hits - weighted by brightness, so lamps / neon / headlights streak across wet
 * asphalt while dull surfaces stay with the env-map reflection. Planar normal => no normal buffer needed.
 */
export class WetReflectionEffect extends Effect {
  constructor() {
    super('HbWetReflect', /* glsl */ `
      uniform mat4 uProjM, uInvProjM, uViewM, uCamW; uniform float uWet, uSteps, uNightW;
      ${NOISE}
      float hbPN(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0-2.0*f);
        return mix(mix(hbPH(i), hbPH(i+vec2(1,0)), u.x), mix(hbPH(i+vec2(0,1)), hbPH(i+vec2(1,1)), u.x), u.y); }
      vec3 hbView(vec2 uv, float d){ vec4 v = uInvProjM * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0); return v.xyz / v.w; }
      vec2 hbProj(vec3 wp, out float vz){ vec4 v = uViewM * vec4(wp, 1.0); vz = v.z; vec4 c = uProjM * v; return c.xy / c.w * 0.5 + 0.5; }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        outputColor = inputColor;
        if (uWet < 0.02) return;
        float d = readDepth(uv);
        if (d >= 0.99999) return;
        vec3 wp = (uCamW * vec4(hbView(uv, d), 1.0)).xyz;
        if (wp.y > 0.24 || wp.y < -0.05) return;
        vec3 cam = uCamW[3].xyz;
        vec3 V = normalize(wp - cam);
        float dist = length(wp - cam);
        if (dist > 170.0) return;
        vec3 R = vec3(V.x, -V.y, V.z);
        float t = 0.3 * (1.0 + 0.3 * hbPH(gl_FragCoord.xy));
        float grow = pow(80.0 / 0.3, 1.0 / max(uSteps - 1.0, 1.0)); // geometric steps always reach ~80 m
        float tPrev = 0.0, found = 0.0; vec2 huv = vec2(0.0);
        for (int i = 0; i < 24; i++) {
          if (float(i) >= uSteps) break;
          float vz; vec2 s = hbProj(wp + R * t, vz);
          if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0) break;
          float sd = readDepth(s);
          float sz = getViewZ(sd);
          if (vz < sz && sd < 0.99999) {
            if (sz - vz < t * 0.5 + 0.8) {
              // refine
              float a = tPrev, b = t;
              for (int j = 0; j < 4; j++) {
                float m = 0.5 * (a + b); float mz; vec2 ms = hbProj(wp + R * m, mz);
                if (mz < getViewZ(readDepth(ms))) b = m; else a = m;
              }
              float bz; huv = hbProj(wp + R * b, bz);
              found = 1.0 - smoothstep(0.85, 1.0, max(abs(huv.x * 2.0 - 1.0), huv.y));
              tPrev = b;
            }
            break;
          }
          tPrev = t; t *= grow;
        }
        if (found <= 0.0) return;
        // wet-asphalt look: smear the hit vertically (longer for far reflections), jittered per pixel
        float sm = (0.004 + 0.0009 * tPrev) * (0.6 + 0.8 * hbPH(gl_FragCoord.xy + 7.0));
        vec3 hit = vec3(0.0);
        for (int j = 0; j < 6; j++) { float o = (float(j) - 1.5) * sm; hit += texture2D(inputBuffer, huv + vec2(0.0, o)).rgb; }
        hit /= 6.0;
        float lum = dot(hit, vec3(0.2126, 0.7152, 0.0722));
        float puddle = 0.55 + 0.45 * smoothstep(0.38, 0.72, hbPN(wp.xz * 0.07) * 0.6 + hbPN(wp.xz * 0.21) * 0.4);
        float fres = 0.25 + 0.75 * pow(1.0 - abs(V.y), 3.0);
        float k = uWet * puddle * fres * found * (1.0 - smoothstep(90.0, 170.0, dist));
        // at night only real lights reflect (lit facades / grey sky must not haze the asphalt)
        outputColor = vec4(inputColor.rgb + hit * smoothstep(mix(0.05, 0.35, uNightW), mix(0.9, 1.6, uNightW), lum) * k * 1.1, inputColor.a);
      }`,
    {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([
        ['uProjM', new THREE.Uniform(new THREE.Matrix4())], ['uInvProjM', new THREE.Uniform(new THREE.Matrix4())],
        ['uViewM', new THREE.Uniform(new THREE.Matrix4())], ['uCamW', new THREE.Uniform(new THREE.Matrix4())],
        ['uWet', new THREE.Uniform(0)], ['uSteps', new THREE.Uniform(24)], ['uNightW', new THREE.Uniform(0)],
      ]),
    });
  }
  sync(cam: THREE.PerspectiveCamera, wet: number, night = 0) {
    const u = this.uniforms;
    u.get('uNightW')!.value = night;
    u.get('uProjM')!.value.copy(cam.projectionMatrix);
    u.get('uInvProjM')!.value.copy(cam.projectionMatrixInverse);
    u.get('uViewM')!.value.copy(cam.matrixWorldInverse);
    u.get('uCamW')!.value.copy(cam.matrixWorld);
    u.get('uWet')!.value = wet;
  }
}

// --------------------------------------------------------------------------------------------------------------- lens fx
/** Final lens pass: raindrops on the lens (refraction) + speed radial blur from the screen centre. */
export class LensFxEffect extends Effect {
  constructor() {
    super('HbLensFx', /* glsl */ `
      uniform float uRain, uBlur;
      ${NOISE}
      vec3 hbDrop(vec2 uv, float scale, float seed, float density){
        vec2 p = uv * vec2(aspect, 1.0) * scale;
        vec2 id = floor(p); vec2 f = fract(p) - 0.5;
        float h = hbPH(id + seed);
        if (h > density) return vec3(0.0);
        float life = fract(time * (0.04 + 0.08 * hbPH(id + seed + 5.0)) + h * 7.0);
        vec2 c = (vec2(hbPH(id + seed + 3.1), hbPH(id + seed + 7.7)) - 0.5) * 0.55;
        float r = (0.07 + 0.13 * hbPH(id + seed + 1.3)) * smoothstep(0.0, 0.04, life);
        vec2 dd = f - c; dd.y *= 1.0 + 0.25 * (1.0 - life);
        float l = length(dd);
        float m = smoothstep(r, r * 0.8, l) * (1.0 - smoothstep(0.75, 1.0, life));
        return vec3(dd / max(r, 1e-3), m);
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        vec2 suv = uv; vec3 col = inputColor.rgb; float rim = 0.0;
        if (uRain > 0.01) {
          vec3 a = hbDrop(uv, 8.0, 1.0, uRain * 0.1);
          vec3 b = hbDrop(uv, 16.0, 17.0, uRain * 0.16);
          vec2 off = a.xy * a.z * 0.012 + b.xy * b.z * 0.006;
          suv = uv - off;
          rim = max(a.z * smoothstep(0.55, 1.0, length(a.xy)), b.z * smoothstep(0.55, 1.0, length(b.xy)));
          if (a.z + b.z > 0.0) col = texture2D(inputBuffer, suv).rgb;
        }
        if (uBlur > 0.001) {
          vec2 dir = suv - vec2(0.5, 0.52);
          float w = smoothstep(0.08, 0.6, length(dir * vec2(aspect, 1.0)));
          float j = hbPH(gl_FragCoord.xy + fract(time) * 61.0);
          vec3 acc = col;
          for (int i = 1; i < 10; i++) acc += texture2D(inputBuffer, suv - dir * (float(i) + j) / 9.0 * uBlur * w * 0.075).rgb;
          col = acc / 10.0;
        }
        col *= 1.0 + rim * 0.06; // bright meniscus rim, never a dark disc
        outputColor = vec4(col, inputColor.a);
      }`,
    {
      blendFunction: BlendFunction.SRC,
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([['uRain', new THREE.Uniform(0)], ['uBlur', new THREE.Uniform(0)]]),
    });
  }
  set rain(v: number) { this.uniforms.get('uRain')!.value = v; }
  set blur(v: number) { this.uniforms.get('uBlur')!.value = v; }
}

// ------------------------------------------------------------------------------------------------------------- lens dirt
/**
 * Lens dirt lit by bright lights: the bloom's blurred light buffer (already computed) x a baked smudge texture, added in
 * HDR before tone mapping. Night-weighted by PostStack. One extra texture fetch pair per pixel (~0.03 ms).
 */
export class LensDirtEffect extends Effect {
  constructor() {
    super('HbLensDirt', /* glsl */ `
      uniform sampler2D tBloomL, tDirt; uniform float uDirt;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor){
        outputColor = inputColor;
        if (uDirt < 0.002) return;
        vec3 b = texture2D(tBloomL, uv).rgb;
        float d = texture2D(tDirt, uv).r;
        outputColor = vec4(inputColor.rgb + b * d * uDirt, inputColor.a);
      }`,
    {
      blendFunction: BlendFunction.SRC,
      uniforms: new Map<string, THREE.Uniform>([['tBloomL', new THREE.Uniform(null)], ['tDirt', new THREE.Uniform(makeDirt())], ['uDirt', new THREE.Uniform(0)]]),
    });
  }
  set bloomTexture(t: THREE.Texture) { this.uniforms.get('tBloomL')!.value = t; }
  set strength(v: number) { this.uniforms.get('uDirt')!.value = v; }
  get strength() { return this.uniforms.get('uDirt')!.value; }
}

/** Baked smudges: soft blobs + a few finger streaks + specks, 512x288, generated once (deterministic). */
function makeDirt(): THREE.Texture {
  const W = 512, H = 288, cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  let seed = 11;
  const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 70; i++) { // soft smudges, denser toward the frame edges
    const x = r() * W, y = r() * H, edge = Math.max(Math.abs(x / W - 0.5), Math.abs(y / H - 0.5)) * 2;
    const rad = 8 + r() * 46, a = (0.05 + r() * 0.12) * (0.45 + 0.8 * edge);
    const gr = g.createRadialGradient(x, y, 0, x, y, rad);
    gr.addColorStop(0, `rgba(255,255,255,${a})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  g.lineCap = 'round';
  for (let i = 0; i < 7; i++) { // wipe streaks
    const x = r() * W, y = r() * H, ang = r() * Math.PI, len = 40 + r() * 120;
    g.strokeStyle = `rgba(255,255,255,${0.05 + r() * 0.06})`; g.lineWidth = 4 + r() * 10;
    g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(ang) * len * 0.5 + (r() - 0.5) * 30, y + Math.sin(ang) * len * 0.5, x + Math.cos(ang) * len, y + Math.sin(ang) * len); g.stroke();
  }
  for (let i = 0; i < 220; i++) { // specks
    const x = r() * W, y = r() * H, rad = 0.6 + r() * 2.2;
    g.fillStyle = `rgba(255,255,255,${0.15 + r() * 0.35})`; g.beginPath(); g.arc(x, y, rad, 0, Math.PI * 2); g.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.NoColorSpace;
  t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  return t;
}
