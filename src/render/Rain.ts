import * as THREE from 'three';
import { glowMap, glowXf } from './CityGlow';

/**
 * GPU rain: ~18k camera-facing streaks in a world-anchored volume that wraps around the camera (one draw call), plus
 * ripple rings on the ground near the camera (one draw call). Streaks are oriented along the drop velocity relative to
 * the camera (so they slant with wind and rush at you when driving), lit by the scene brightness, the lightning flash and
 * the nearest street lamps.
 */
const MAX_DROPS = 18000;
const MAX_RIPPLES = 1400;
const LAMPS = 8;

const GROUND_GLSL = /* glsl */ `
float hbGroundY(vec2 p){
  if (abs(p.x) > 492.0 || abs(p.y) > 492.0) return 0.0;
  vec2 d = abs(mod(p + 41.0, 82.0) - 41.0); // distance from the nearest road centre line
  return (d.x > 9.0 && d.y > 9.0) ? 0.18 : 0.0;
}
float hbHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
`;

export class Rain {
  drops: THREE.Mesh;
  ripples: THREE.Mesh;
  /** 0..1 drop count / ripple rate */
  amount = 0;
  private dropMat: THREE.ShaderMaterial;
  private ripMat: THREE.ShaderMaterial;
  private lampArr = Array.from({ length: LAMPS }, () => new THREE.Vector3(0, -999, 0));
  private lastCam = new THREE.Vector3();
  private camVel = new THREE.Vector3();
  private frame = 0;
  private bd = new Float64Array(LAMPS);

  constructor(scene: THREE.Scene) {
    // ---- streaks
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const off = new Float32Array(MAX_DROPS * 4);
    for (let i = 0; i < MAX_DROPS; i++) {
      off[i * 4] = Math.random(); off[i * 4 + 1] = Math.random(); off[i * 4 + 2] = Math.random();
      off[i * 4 + 3] = (i + Math.random()) / MAX_DROPS; // ordered seeds: uAmount culls a uniform subset
    }
    g.setAttribute('aOff', new THREE.InstancedBufferAttribute(off, 4));
    g.instanceCount = MAX_DROPS;
    this.dropMat = new THREE.ShaderMaterial({
      uniforms: {
        uCam: { value: new THREE.Vector3() }, uTime: { value: 0 }, uVel: { value: new THREE.Vector3(0, -11, 0) },
        uCamVel: { value: new THREE.Vector3() }, uBox: { value: new THREE.Vector3(56, 34, 56) }, uAmount: { value: 0 },
        uLight: { value: new THREE.Color(1, 1, 1) }, uLamps: { value: this.lampArr }, uLampCol: { value: new THREE.Color(1.0, 0.72, 0.4) },
        uLampK: { value: 0 }, hbGlowMap: { value: glowMap }, hbGlowXf: { value: glowXf },
      },
      vertexShader: /* glsl */ `
        attribute vec4 aOff;
        uniform vec3 uCam, uVel, uCamVel, uBox; uniform float uTime, uAmount, uLampK;
        uniform vec3 uLamps[${LAMPS}]; uniform sampler2D hbGlowMap; uniform vec4 hbGlowXf;
        varying vec2 vUv; varying float vA; varying float vLamp; varying vec3 vGlow;
        ${GROUND_GLSL}
        void main(){
          vUv = vec2(position.x + 0.5, position.y);
          if (aOff.w > uAmount) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); vA = 0.0; return; }
          float sp = 0.75 + 0.5 * fract(aOff.w * 731.7);
          vec3 vel = uVel * sp;
          vec3 p = aOff.xyz * uBox + vel * uTime;
          p = uCam + mod(p - uCam, uBox) - uBox * vec3(0.5, 0.35, 0.5);
          vec3 rel = vel - uCamVel;
          float rl = length(rel);
          vec3 dir = rel / max(rl, 0.001);
          vec3 toCam = uCam - p; float dist = length(toCam); toCam /= max(dist, 0.001);
          vec3 side = normalize(cross(dir, toCam) + 1e-5);
          float len = clamp(rl * 0.028, 0.22, 0.6) * (0.7 + 0.6 * fract(aOff.w * 91.3));
          float w = 0.005 + dist * 0.0011;
          vec3 wp = p + side * position.x * w - dir * position.y * len;
          float lamp = 0.0;
          for (int i = 0; i < ${LAMPS}; i++) { vec3 d = p - uLamps[i]; d.y *= 0.6; lamp += 1.0 / (1.0 + dot(d, d) * 0.09); }
          vLamp = lamp * uLampK;
          vGlow = vec3(0.0);
          if (hbGlowXf.w > 0.0) {
            vec2 guv = (p.xz - hbGlowXf.xz) * hbGlowXf.y;
            if (guv.x > 0.0 && guv.y > 0.0 && guv.x < 1.0 && guv.y < 1.0)
              vGlow = textureLod(hbGlowMap, guv, 0.0).rgb * hbGlowXf.w / (1.0 + max(p.y, 0.0) * max(p.y, 0.0) * 0.006);
          }
          vA = smoothstep(1.0, 5.0, dist) * (1.0 - smoothstep(uBox.x * 0.32, uBox.x * 0.5, dist)) * step(hbGroundY(p.xz), p.y);
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uLight, uLampCol; varying vec2 vUv; varying float vA; varying float vLamp; varying vec3 vGlow;
        void main(){
          float e = 1.0 - abs(vUv.x * 2.0 - 1.0);
          float a = e * e * smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y) * vA;
          if (a < 0.003) discard;
          gl_FragColor = vec4(uLight + uLampCol * vLamp * 0.5 + vGlow * 1.4, a * 0.3);
        }`,
      transparent: true, depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide, // billboard winding flips with view
    });
    this.drops = new THREE.Mesh(g, this.dropMat);
    this.drops.frustumCulled = false;
    this.drops.renderOrder = 8;
    this.drops.visible = false;
    scene.add(this.drops);

    // ---- ripples
    const rg = new THREE.InstancedBufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, -1, 1, 0, -1, 1, 0, 1, -1, 0, 1]), 3));
    rg.setIndex([0, 2, 1, 0, 3, 2]);
    const seeds = new Float32Array(MAX_RIPPLES);
    for (let i = 0; i < MAX_RIPPLES; i++) seeds[i] = (i + Math.random()) / MAX_RIPPLES;
    rg.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 1));
    rg.instanceCount = MAX_RIPPLES;
    this.ripMat = new THREE.ShaderMaterial({
      uniforms: { uCam: this.dropMat.uniforms.uCam, uTime: this.dropMat.uniforms.uTime, uAmount: { value: 0 }, uLight: this.dropMat.uniforms.uLight },
      vertexShader: /* glsl */ `
        attribute float aSeed; uniform vec3 uCam; uniform float uTime, uAmount;
        varying vec2 vUv; varying float vPh; varying float vA;
        ${GROUND_GLSL}
        void main(){
          vUv = position.xz;
          if (aSeed > uAmount) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
          float cyc = uTime * (1.6 + fract(aSeed * 53.1)) + aSeed * 37.0;
          float idx = floor(cyc); vPh = fract(cyc);
          vec2 r = vec2(hbHash(vec2(aSeed * 91.7, idx)), hbHash(vec2(idx, aSeed * 47.3))) - 0.5;
          vec2 xz = uCam.xz + mod(r * 46.0 - uCam.xz, 46.0) - 23.0; // world-anchored, wraps where it has faded out
          float size = 0.04 + vPh * (0.16 + 0.14 * fract(aSeed * 13.7));
          vec3 wp = vec3(xz.x, hbGroundY(xz) + 0.03, xz.y) + position * size;
          vA = 1.0 - smoothstep(14.0, 23.0, length(xz - uCam.xz));
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uLight; varying vec2 vUv; varying float vPh; varying float vA;
        void main(){
          float d = length(vUv);
          float ring = smoothstep(0.78, 0.9, d) * (1.0 - smoothstep(0.9, 1.0, d));
          float ring2 = smoothstep(0.42, 0.5, d) * (1.0 - smoothstep(0.5, 0.58, d)) * smoothstep(0.35, 0.0, vPh);
          float a = (ring + ring2 * 0.6) * (1.0 - vPh) * (1.0 - vPh) * vA * 0.3;
          if (a < 0.004) discard;
          gl_FragColor = vec4(uLight * 0.9, a);
        }`,
      transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.ripples = new THREE.Mesh(rg, this.ripMat);
    this.ripples.frustumCulled = false;
    this.ripples.renderOrder = 7;
    this.ripples.visible = false;
    scene.add(this.ripples);
  }

  /** wind: m/s vector; light: scene brightness colour (linear); lamps: street lamp heads; night: 0..1 */
  update(dt: number, cam: THREE.Camera, wind: THREE.Vector3, light: THREE.Color, lamps: THREE.Vector3[], night: number, quality = 1) {
    const on = this.amount > 0.003;
    const bd = this.bd;
    this.drops.visible = this.ripples.visible = on;
    if (dt > 0) {
      this.camVel.subVectors(cam.position, this.lastCam).divideScalar(dt);
      if (this.camVel.lengthSq() > 80 * 80) this.camVel.set(0, 0, 0); // teleport
    }
    this.lastCam.copy(cam.position);
    if (!on) return;
    const u = this.dropMat.uniforms;
    u.uTime.value += dt;
    u.uCam.value.copy(cam.position);
    u.uCamVel.value.lerp(this.camVel, Math.min(1, dt * 6));
    u.uVel.value.set(wind.x, -10.5, wind.z);
    u.uAmount.value = this.amount * quality;
    this.ripMat.uniforms.uAmount.value = this.amount * quality;
    u.uLight.value.copy(light);
    u.uLampK.value = night * 1.6;
    // nearest lamps (re-picked a few times per second)
    if (night > 0.05 && this.frame++ % 12 === 0) {
      const c = cam.position;
      const best = this.lampArr;
      bd.fill(1e12);
      for (const l of lamps) {
        const dx = l.x - c.x, dz = l.z - c.z, d = dx * dx + dz * dz;
        if (d > bd[LAMPS - 1]) continue;
        let k = LAMPS - 1;
        while (k > 0 && bd[k - 1] > d) { bd[k] = bd[k - 1]; best[k].copy(best[k - 1]); k--; }
        bd[k] = d; best[k].copy(l);
      }
    }
  }
}
