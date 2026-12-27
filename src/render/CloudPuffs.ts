import * as THREE from 'three';
import type { Gfx } from './Gfx';

/**
 * Soft cumulus you can fly past and through: every cloud is a cluster of camera-facing noise sprites, all clouds in ONE
 * draw call. Lit by the sun / sky colours Gfx already computed (white at noon, gold and pink at sunset, moonlit at night,
 * slate in a storm) and dissolved into the same haze as the city. The high cloud layer is the Sky shader (Atmosphere.ts).
 * Use: const c = new CloudPuffs(scene, n); c.set(i, x, y, z, radius, fade); c.update(gfx) once per frame.
 */
const SPRITES = 13;
let tex: THREE.DataTexture | null = null;

/** 128 px sprite: r = density (noisy round falloff), g = soft height shading. */
function puffTexture(): THREE.DataTexture {
  if (tex) return tex;
  const S = 128, d = new Uint8Array(S * S * 4);
  const h = (x: number, y: number) => { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); };
  const n = (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y); let f = x - i, g = y - j; f = f * f * (3 - 2 * f); g = g * g * (3 - 2 * g);
    return (h(i, j) * (1 - f) + h(i + 1, j) * f) * (1 - g) + (h(i, j + 1) * (1 - f) + h(i + 1, j + 1) * f) * g;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = (x + 0.5) / S * 2 - 1, v = (y + 0.5) / S * 2 - 1, r = Math.hypot(u, v);
    const f = n(u * 3 + 9, v * 3 + 4) * 0.5 + n(u * 6.5 + 3, v * 6.5 + 8) * 0.3 + n(u * 14 + 1, v * 14 + 2) * 0.2;
    const a = Math.min(1, Math.max(0, (1 - r) * 1.9 - (1 - f) * 0.85)) * Math.min(1, Math.max(0, (1 - r) * 5));
    const o = (y * S + x) * 4;
    d[o] = 255 * a * a * (3 - 2 * a); d[o + 1] = 255 * Math.min(1, Math.max(0, 0.5 + v * 0.35 + (f - 0.5) * 0.9)); d[o + 2] = 0; d[o + 3] = 255;
  }
  tex = new THREE.DataTexture(d, S, S);
  tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.generateMipmaps = true; tex.needsUpdate = true;
  return tex;
}

export class CloudPuffs {
  readonly mesh: THREE.Mesh;
  private c: THREE.Vector4[] = [];
  private a: Float32Array;
  private mat: THREE.ShaderMaterial;

  constructor(parent: THREE.Object3D, readonly n: number, seed = 7) {
    let s = seed;
    const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
    for (let i = 0; i < n; i++) this.c.push(new THREE.Vector4(0, -999, 0, 1));
    this.a = new Float32Array(n);
    const N = n * SPRITES, off = new Float32Array(N * 4), dat = new Float32Array(N * 3);
    for (let i = 0, k = 0; i < n; i++) for (let j = 0; j < SPRITES; j++, k++) {
      // flat-bottomed cumulus: a wide low base row, fewer and smaller towers on top
      const top = j >= 8, ang = rnd() * Math.PI * 2, rad = Math.sqrt(rnd()) * (top ? 0.65 : 1.35);
      off.set([Math.cos(ang) * rad * 1.35, top ? 0.3 + rnd() * 0.5 : rnd() * 0.2, Math.sin(ang) * rad, (top ? 0.62 : 0.85) + rnd() * 0.35], k * 4);
      dat.set([i, rnd() * 6.283, top ? 1 : 0.35 + rnd() * 0.3], k * 3);
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4));
    g.setAttribute('aDat', new THREE.InstancedBufferAttribute(dat, 3));
    g.instanceCount = N;
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, fog: false,
      uniforms: {
        tPuff: { value: puffTexture() }, uC: { value: this.c }, uA: { value: this.a },
        uLit: { value: new THREE.Color(1, 1, 1) }, uShade: { value: new THREE.Color(0.5, 0.55, 0.65) }, uHaze: { value: new THREE.Color(0.6, 0.7, 0.8) },
        uSun: { value: new THREE.Vector3(0, 1, 0) }, uRim: { value: 0 },
      },
      vertexShader: /* glsl */ `
        uniform vec4 uC[${n}]; uniform float uA[${n}]; uniform vec3 uSun;
        attribute vec4 aOff; attribute vec3 aDat;
        varying vec2 vUv; varying float vA, vH, vHaze, vRim;
        void main(){
          int i = int(aDat.x + 0.5);
          vec4 c = uC[i];
          vec3 w = c.xyz + aOff.xyz * c.w;
          vec4 mv = viewMatrix * vec4(w, 1.0);
          float sn = sin(aDat.y), cs = cos(aDat.y), d = -mv.z;
          vUv = mat2(cs, sn, -sn, cs) * position.xy * 0.5 + 0.5;
          mv.xy += position.xy * vec2(1.15, 0.85) * aOff.w * c.w;
          // thin out right in front of the lens (flying through reads as mist, not as a wall) and at the far edge
          vA = uA[i] * smoothstep(6.0, 90.0, d) * (1.0 - smoothstep(1500.0, 2300.0, d));
          vH = clamp(aDat.z * 0.6 + position.y * 0.3 + 0.1, 0.0, 1.0);
          vHaze = 1.0 - exp(-d * d * 3.2e-7);
          vRim = pow(max(dot(normalize(w - cameraPosition), uSun), 0.0), 10.0);
          gl_Position = vA < 0.004 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tPuff; uniform vec3 uLit, uShade, uHaze; uniform float uRim;
        varying vec2 vUv; varying float vA, vH, vHaze, vRim;
        void main(){
          vec4 t = texture2D(tPuff, vUv);
          float a = t.r * vA;
          if (a < 0.004) discard;
          vec3 c = mix(uShade, uLit, clamp(vH * 0.75 + (t.g - 0.5) * 0.7 + 0.12, 0.0, 1.0));
          c += uLit * vRim * uRim * (1.0 - t.r);
          gl_FragColor = vec4(mix(c, uHaze, vHaze), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.name = 'sky-cloud-puffs';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.mesh.userData.noBatch = true; this.mesh.userData.noCull = true;
    parent.add(this.mesh);
  }

  set(i: number, x: number, y: number, z: number, r: number, fade = 1) { this.c[i].set(x, y, z, r); this.a[i] = fade; }

  /** colours from this frame's sun / sky / haze; no allocations */
  update(gfx: Gfx) {
    const u = this.mat.uniforms, s = gfx.sun, h = gfx.hemi, f = (gfx.scene.fog as THREE.FogExp2).color, k = s.intensity * 0.24, hk = h.intensity * (0.42 - 0.3 * gfx.dark);
    const lit = u.uLit.value as THREE.Color, sh = u.uShade.value as THREE.Color;
    sh.setRGB(h.color.r * hk * 0.8 + f.r * 0.3, h.color.g * hk * 0.8 + f.g * 0.3, h.color.b * hk * 0.85 + f.b * 0.3);
    lit.setRGB(sh.r * 0.55 + s.color.r * k, sh.g * 0.55 + s.color.g * k, sh.b * 0.55 + s.color.b * k);
    (u.uHaze.value as THREE.Color).copy(f);
    (u.uSun.value as THREE.Vector3).copy(gfx.elev > -0.02 ? gfx.sunDir : s.position).normalize();
    u.uRim.value = 1.2 * (1 - gfx.wx.overcast);
  }

  dispose() { this.mesh.removeFromParent(); this.mesh.geometry.dispose(); this.mat.dispose(); }
}
