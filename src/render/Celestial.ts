import * as THREE from 'three';

/**
 * Sun disc (HDR, limb-darkened, depth-tested so towers occlude it - also the god-ray source), moon with a lit phase and
 * glow, twinkling colour-temperature stars, and occasional shooting stars. Everything sits on a shell around the camera.
 */
const R = 3000;

const billboardVS = /* glsl */ `
  varying vec2 vUv;
  void main(){
    vUv = uv * 2.0 - 1.0;
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    vec2 s = vec2(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz));
    mv.xy += position.xy * s;
    gl_Position = projectionMatrix * mv;
  }`;

export class Celestial {
  group = new THREE.Group();
  sun: THREE.Mesh;
  moon: THREE.Mesh;
  stars: THREE.Points;
  /** 0..1, 0.5 = full moon */
  moonPhase = 0.62;
  private sunMat: THREE.ShaderMaterial;
  private moonMat: THREE.ShaderMaterial;
  private starMat: THREE.ShaderMaterial;
  private shoot: THREE.Mesh;
  private shootMat: THREE.ShaderMaterial;
  private shootT = 99;
  private shootNext = 20;
  private shootA = new THREE.Vector3();
  private shootB = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const quad = new THREE.PlaneGeometry(2, 2);
    // ---- sun
    this.sunMat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(40, 36, 30) }, uVis: { value: 1 } },
      vertexShader: billboardVS,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uVis; varying vec2 vUv;
        void main(){
          float r = length(vUv);
          float disc = 1.0 - smoothstep(0.30, 0.33, r);
          float limb = sqrt(max(0.0, 1.0 - pow(r / 0.33, 2.0)));
          float glow = exp(-r * 7.0) * 0.5 + exp(-r * 2.5) * 0.06;
          vec3 c = uColor * (disc * (0.55 + 0.45 * limb) + glow * 0.08);
          float a = max(disc, glow);
          if (a < 0.002) discard;
          gl_FragColor = vec4(c * uVis, a * uVis);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.sun = new THREE.Mesh(quad, this.sunMat);
    this.sun.scale.setScalar(80);
    this.sun.frustumCulled = false;
    this.sun.renderOrder = -5;
    // ---- moon
    this.moonMat = new THREE.ShaderMaterial({
      uniforms: { uPhase: { value: this.moonPhase }, uVis: { value: 0 }, uTime: { value: 0 } },
      vertexShader: billboardVS,
      fragmentShader: /* glsl */ `
        uniform float uPhase, uVis; varying vec2 vUv;
        float h(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
          return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
        void main(){
          vec2 p = vUv / 0.128;
          float r = length(p), l = length(vUv);
          // tight corona + wide soft halo (fades out before the quad edge)
          float glow = (exp(-l * 10.0) * 0.12 + exp(-l * 30.0) * 0.25 + exp(-l * 3.5) * 0.05) * (1.0 - smoothstep(0.7, 1.0, l));
          vec3 col = vec3(0.0);
          float a = glow;
          if (r < 1.0) {
            vec3 N = vec3(p, sqrt(1.0 - r * r));
            float ang = uPhase * 6.2831853;
            vec3 L = normalize(vec3(sin(ang), 0.15, -cos(ang)));
            float lit = smoothstep(-0.06, 0.12, dot(N, L));
            float maria = 0.72 + 0.28 * n(p * 3.1 + 2.0) * n(p * 7.3) + 0.1 * n(p * 19.0);
            col = vec3(0.92, 0.95, 1.0) * maria * (lit * 1.5 + 0.03);
            a = 1.0;
          }
          col += vec3(0.5, 0.62, 0.95) * glow * 1.4;
          gl_FragColor = vec4(col * uVis, a * uVis);
        }`,
      transparent: true, depthWrite: false, fog: false,
    });
    this.moon = new THREE.Mesh(quad, this.moonMat);
    this.moon.scale.setScalar(300);
    this.moon.frustumCulled = false;
    this.moon.renderOrder = -4;
    // ---- stars
    const N = 4500;
    const pos = new Float32Array(N * 3), dat = new Float32Array(N * 4);
    const band = new THREE.Vector3(0.35, 0.42, 0.84).normalize();
    for (let i = 0, k = 0; k < N; i++) {
      const v = new THREE.Vector3(Math.random() * 2 - 1, Math.random(), Math.random() * 2 - 1);
      if (v.lengthSq() > 1 || v.lengthSq() < 0.01) continue;
      v.normalize();
      // denser along the milky-way band
      if (Math.abs(v.dot(band)) > 0.25 && Math.random() < 0.45) continue;
      pos.set([v.x * R, v.y * R, v.z * R], k * 3);
      const b = Math.pow(Math.random(), 6);
      dat.set([0.35 + b * 2.6, Math.random(), Math.random() * 6.28, Math.random()], k * 4);
      k++;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    sg.setAttribute('aDat', new THREE.BufferAttribute(dat, 4));
    this.starMat = new THREE.ShaderMaterial({
      uniforms: { uVis: { value: 0 }, uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec4 aDat; uniform float uTime, uVis, uPR; varying vec3 vC; varying float vA;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 0.65 + 0.35 * sin(uTime * (1.5 + aDat.w * 4.0) + aDat.z) * sin(uTime * 0.7 + aDat.z * 3.0);
          float horizon = smoothstep(0.0, 0.18, normalize(position).y);
          vA = aDat.x * tw * uVis * horizon;
          float t = aDat.y;
          vC = t < 0.2 ? vec3(0.7, 0.8, 1.0) : t < 0.75 ? vec3(1.0) : t < 0.92 ? vec3(1.0, 0.9, 0.75) : vec3(1.0, 0.72, 0.55);
          gl_PointSize = (1.2 + aDat.x * 0.9) * uPR;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vC; varying float vA;
        void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.2, d) * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC * a * 1.6, a); }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.stars = new THREE.Points(sg, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = -6;
    // ---- shooting star
    this.shootMat = new THREE.ShaderMaterial({
      uniforms: { uA: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'uniform float uA; varying vec2 vUv; void main(){ float a = pow(vUv.x, 3.0) * (1.0 - abs(vUv.y * 2.0 - 1.0)) * uA; gl_FragColor = vec4(vec3(2.2, 2.4, 3.0) * a, a); }',
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.shoot = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.shootMat);
    this.shoot.frustumCulled = false;
    this.shoot.visible = false;
    this.group.add(this.stars, this.moon, this.sun, this.shoot);
    this.group.userData.noLod = true; // sun and moon always ride > 150 m away: Lod.ts took them for small far props and hid them for good
    scene.add(this.group);
  }

  /**
   * sunDir/moonDir: unit vectors; sunCol: linear colour of the sun light; clouds 0..1 (overcast hides discs/stars).
   */
  update(dt: number, cam: THREE.Camera, sunDir: THREE.Vector3, night: number, overcast: number, clouds: number, pixelRatio: number) {
    this.group.position.copy(cam.position);
    const el = sunDir.y;
    this.sun.position.copy(sunDir).multiplyScalar(R * 0.95);
    // colour: white-hot at noon, deep orange at the horizon; HDR so bloom flares it
    const warm = THREE.MathUtils.smoothstep(el, -0.02, 0.5);
    this.sunMat.uniforms.uColor.value.setRGB(46, 20 + 22 * warm, 6 + 30 * warm);
    this.sunMat.uniforms.uVis.value = THREE.MathUtils.smoothstep(el, -0.05, 0.02) * (1 - 0.97 * overcast);
    this.sun.visible = this.sunMat.uniforms.uVis.value > 0.01;
    this.moon.position.copy(sunDir).multiplyScalar(-R * 0.94);
    this.moonMat.uniforms.uVis.value = THREE.MathUtils.smoothstep(-el, -0.05, 0.1) * (1 - 0.95 * overcast);
    this.moonMat.uniforms.uPhase.value = this.moonPhase;
    this.moon.visible = this.moonMat.uniforms.uVis.value > 0.01;
    const su = this.starMat.uniforms;
    su.uTime.value += dt;
    su.uVis.value = night * (1 - THREE.MathUtils.smoothstep(clouds, 0.45, 0.85)) * (1 - overcast);
    su.uPR.value = pixelRatio;
    this.stars.visible = su.uVis.value > 0.01;
    // shooting stars on clear nights
    this.shootNext -= dt;
    if (this.shootNext <= 0 && su.uVis.value > 0.4) {
      this.shootNext = 25 + Math.random() * 50;
      this.shootT = 0;
      const a = Math.random() * Math.PI * 2, e = 0.35 + Math.random() * 0.4;
      this.shootA.set(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)).multiplyScalar(R * 0.9);
      const b = a + (Math.random() < 0.5 ? 1 : -1) * (0.15 + Math.random() * 0.2), e2 = e - 0.08 - Math.random() * 0.1;
      this.shootB.set(Math.cos(b) * Math.cos(e2), Math.sin(e2), Math.sin(b) * Math.cos(e2)).multiplyScalar(R * 0.9);
    }
    if (this.shootT < 0.9) {
      this.shootT += dt;
      const t = this.shootT / 0.9;
      const head = new THREE.Vector3().lerpVectors(this.shootA, this.shootB, Math.min(1, t * 1.3));
      const tail = new THREE.Vector3().lerpVectors(this.shootA, this.shootB, Math.max(0, t * 1.3 - 0.35));
      const s = this.shoot;
      s.visible = true;
      s.position.copy(head).add(tail).multiplyScalar(0.5);
      s.lookAt(cam.position);
      // stretch along head-tail (in the billboard plane)
      const d = head.clone().sub(tail);
      s.scale.set(Math.max(1, d.length()), 5, 1);
      const local = d.clone().applyQuaternion(s.quaternion.clone().invert());
      s.rotateZ(Math.atan2(local.y, local.x));
      this.shootMat.uniforms.uA.value = Math.sin(Math.PI * Math.min(1, t)) * 0.9;
    } else this.shoot.visible = false;
  }
}
