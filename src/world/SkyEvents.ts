/**
 * S7 — Aurora, shooting stars and rainbow.
 * (a) 00:00–04:00 aurora curtain: one curved ribbon in the north sky, animated
 *     noise shader (green -> teal -> violet), additive, depthWrite off.
 * (b) Shooting stars at night: 8 pooled streak quads (one InstancedMesh),
 *     one every 6–20 s, camera-anchored like the celestial shell.
 * (c) Rainbow: one 7-band arc mesh (one draw, shader palette) shown for 90 s
 *     after the weather flips rain/storm -> clear in daytime.
 * Three draws total, preallocated state, no per-frame allocation.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const AURORA_START = 0, AURORA_END = 4;
const STAR_POOL = 8;
const STAR_DIST = 2600;
const MAX_DIST = 600;
const RAINBOW_DUR = 90;
const RAINBOW_R0 = 150, RAINBOW_R1 = 190, RAINBOW_BANDS = 7, RAINBOW_SEG = 48;

interface Star {
  active: boolean; age: number; dur: number;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SkyEvents implements System {
  private aurora!: THREE.Mesh;
  private auroraMat!: THREE.ShaderMaterial;
  private starsMesh!: THREE.InstancedMesh;
  private starMat!: THREE.ShaderMaterial;
  private starFade!: Float32Array;
  private rainbow!: THREE.Mesh;
  private rainbowMat!: THREE.ShaderMaterial;
  private stars: Star[] = [];
  private starT = 4;
  private starsSpawned = 0;
  private auroraIntensity = 0;
  private auroraWasActive = false;
  private auroraAnnounced = false;
  private prevWeather = 'clear';
  private rainbowLeft = 0;
  private rainbowIntensity = 0;
  private rainbowX = 0; private rainbowY = 0; private rainbowZ = -190;
  private rng = mulberry32(7827);
  // reusable scratch, never allocated in update
  private dummy = new THREE.Object3D();
  private head = new THREE.Vector3();
  private tail = new THREE.Vector3();
  private mid = new THREE.Vector3();
  private dirV = new THREE.Vector3();
  private local = new THREE.Vector3();
  private tmpQuat = new THREE.Quaternion();

  constructor(private game: Game) {
    (game as any).skyEvents = this;
    this.buildAurora();
    this.buildStars();
    this.buildRainbow();
  }

  debug() {
    return {
      aurora: this.auroraIntensity > 0.01, auroraIntensity: +this.auroraIntensity.toFixed(2),
      starsActive: this.stars.filter((s) => s.active).length, starsSpawned: this.starsSpawned,
      nextStarIn: +Math.max(0, this.starT).toFixed(1),
      rainbowLeft: +Math.max(0, this.rainbowLeft).toFixed(1),
      rainbowVisible: this.rainbow.visible, rainbowIntensity: +this.rainbowIntensity.toFixed(2),
      weather: this.prevWeather, tod: +this.game.gfx.timeOfDay.toFixed(2),
      night: +this.game.gfx.night.toFixed(2), draws: 3,
    };
  }

  /** QA / cheat hook: force a rainbow at the player's north, any time. */
  triggerRainbow() { this.startRainbow(); }
  /** QA hook: fire a shooting star immediately (night not required). */
  spawnStarNow() { this.spawnStar(); }

  private startRainbow() {
    const p = this.game.player.position;
    this.rainbowX = p.x + 30;
    this.rainbowZ = p.z - 190;
    this.rainbowY = 0;
    try { this.rainbowY = this.game.city.heightAt(this.rainbowX, this.rainbowZ); } catch { /* keep 0 */ }
    this.rainbowLeft = RAINBOW_DUR;
    this.rainbow.position.set(this.rainbowX, this.rainbowY, this.rainbowZ);
    this.game.bus.emit('toast', { big: 'RAINBOW AFTER THE RAIN', small: 'A 90-second arc to the north' });
  }

  // ---------- aurora ----------
  private buildAurora() {
    const SX = 120, SY = 10;
    const pos = new Float32Array((SX + 1) * (SY + 1) * 3);
    const uv = new Float32Array((SX + 1) * (SY + 1) * 2);
    const idx: number[] = [];
    for (let ix = 0; ix <= SX; ix++) {
      const u = ix / SX, x = (u - 0.5) * 3200;
      const base = 170 + 34 * Math.sin(u * 9.3 + 1.7) + 22 * Math.sin(u * 23 + 0.4) + 12 * Math.sin(u * 47 + 2.1);
      const height = 125 + 55 * Math.sin(u * 5.1 + 0.8) + 28 * Math.sin(u * 14.2 + 3.0);
      const z = -950 + 220 * (1 - Math.pow(2 * u - 1, 2)) + 18 * Math.sin(u * 11 + 1.0);
      for (let iy = 0; iy <= SY; iy++) {
        const v = iy / SY, k = ix * (SY + 1) + iy;
        pos[k * 3] = x; pos[k * 3 + 1] = base + (height - base) * v + 18 * Math.sin(u * 17 + v * 2.4); pos[k * 3 + 2] = z;
        uv[k * 2] = u; uv[k * 2 + 1] = v;
      }
    }
    for (let ix = 0; ix < SX; ix++) for (let iy = 0; iy < SY; iy++) {
      const a = ix * (SY + 1) + iy, b = a + SY + 1;
      idx.push(a, b, a + 1, b, b + 1, a + 1);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.auroraMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uIntensity;
        varying vec2 vUv;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p){
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float fbm(vec2 p){
          float v = 0.0, a = 0.5;
          for (int k = 0; k < 3; k++) { v += a * vnoise(p); p *= 2.13; a *= 0.5; }
          return v;
        }
        void main(){
          float n = fbm(vec2(vUv.x * 9.0 + uTime * 0.016, vUv.y * 1.7 - uTime * 0.028));
          float ray = pow(0.5 + 0.5 * sin(vUv.x * 141.0 + n * 15.0 - uTime * 0.22), 3.0);
          float intensity = smoothstep(0.32, 0.78, n) * (0.30 + 0.70 * ray);
          float edge = smoothstep(0.0, 0.20, vUv.y) * (1.0 - smoothstep(0.68, 1.0, vUv.y));
          float side = smoothstep(0.0, 0.03, vUv.x) * smoothstep(1.0, 0.97, vUv.x);
          vec3 col = mix(vec3(0.14, 1.0, 0.42), vec3(0.10, 0.85, 0.82), smoothstep(0.15, 0.5, vUv.y));
          col = mix(col, vec3(0.55, 0.32, 1.0), smoothstep(0.45, 1.0, vUv.y));
          float a = intensity * edge * side * uIntensity;
          if (a < 0.004) discard;
          gl_FragColor = vec4(col * a * 1.7, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.aurora = new THREE.Mesh(geo, this.auroraMat);
    this.aurora.name = 'sky-events-aurora';
    this.aurora.frustumCulled = false;
    this.aurora.renderOrder = 5;
    this.aurora.visible = false;
    this.game.gfx.scene.add(this.aurora);
  }

  // ---------- shooting stars ----------
  private buildStars() {
    this.starFade = new Float32Array(STAR_POOL);
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.setAttribute('aFade', new THREE.InstancedBufferAttribute(this.starFade, 1).setUsage(THREE.DynamicDrawUsage));
    this.starMat = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: /* glsl */ `
        attribute float aFade;
        varying vec2 vUv; varying float vFade;
        void main(){ vUv = uv; vFade = aFade; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; varying float vFade;
        void main(){
          float a = pow(clamp(vUv.x, 0.0, 1.0), 3.0) * (1.0 - abs(vUv.y * 2.0 - 1.0)) * vFade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(2.2, 2.4, 3.0) * a, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.starsMesh = new THREE.InstancedMesh(geo, this.starMat, STAR_POOL);
    this.starsMesh.name = 'sky-events-stars';
    this.starsMesh.frustumCulled = false;
    this.starsMesh.renderOrder = 6;
    this.starsMesh.visible = false;
    this.starsMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < STAR_POOL; i++) this.stars.push({ active: false, age: 0, dur: 1, ax: 0, ay: 0, az: 0, bx: 0, by: 0, bz: 0 });
    this.dummy.position.set(0, -999, 0); this.dummy.scale.set(0.001, 0.001, 1); this.dummy.rotation.set(0, 0, 0);
    this.dummy.updateMatrix();
    for (let i = 0; i < STAR_POOL; i++) this.starsMesh.setMatrixAt(i, this.dummy.matrix);
    this.starsMesh.instanceMatrix.needsUpdate = true;
    this.game.gfx.scene.add(this.starsMesh);
  }

  private spawnStar() {
    const s = this.stars.find((v) => !v.active);
    if (!s) return;
    const cam = this.game.gfx.camera.position;
    const a = this.rng() * Math.PI * 2;
    const e = 0.35 + this.rng() * 0.32;
    s.ax = cam.x + Math.cos(a) * Math.cos(e) * STAR_DIST;
    s.ay = cam.y + Math.sin(e) * STAR_DIST;
    s.az = cam.z + Math.sin(a) * Math.cos(e) * STAR_DIST;
    const b = a + (this.rng() < 0.5 ? -1 : 1) * (0.12 + this.rng() * 0.18);
    const e2 = Math.max(0.12, e - 0.09 - this.rng() * 0.12);
    s.bx = cam.x + Math.cos(b) * Math.cos(e2) * STAR_DIST;
    s.by = cam.y + Math.sin(e2) * STAR_DIST;
    s.bz = cam.z + Math.sin(b) * Math.cos(e2) * STAR_DIST;
    s.age = 0; s.dur = 0.7 + this.rng() * 0.5; s.active = true;
    this.starsSpawned++;
  }

  private updateStars(dt: number, night: boolean, rain: number) {
    if (night && rain < 0.45) {
      this.starT -= dt;
      if (this.starT <= 0) { this.spawnStar(); this.starT = 6 + this.rng() * 14; }
    } else if (this.starT < 2) this.starT = 2; // retry soon once skies clear
    let any = false;
    for (let i = 0; i < STAR_POOL; i++) {
      const s = this.stars[i];
      if (!s.active) {
        if (this.starFade[i] !== 0) { this.starFade[i] = 0; this.dummy.position.set(0, -999, 0); this.dummy.scale.set(0.001, 0.001, 1); this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix(); this.starsMesh.setMatrixAt(i, this.dummy.matrix); }
        continue;
      }
      any = true;
      s.age += dt;
      const t = s.age / s.dur;
      if (t >= 1) { s.active = false; this.starFade[i] = 0; this.dummy.position.set(0, -999, 0); this.dummy.scale.set(0.001, 0.001, 1); this.dummy.rotation.set(0, 0, 0); this.dummy.updateMatrix(); this.starsMesh.setMatrixAt(i, this.dummy.matrix); continue; }
      const k = Math.min(1, t * 1.25), k2 = Math.max(0, k - 0.32);
      this.head.set(s.ax + (s.bx - s.ax) * k, s.ay + (s.by - s.ay) * k, s.az + (s.bz - s.az) * k);
      this.tail.set(s.ax + (s.bx - s.ax) * k2, s.ay + (s.by - s.ay) * k2, s.az + (s.bz - s.az) * k2);
      this.mid.addVectors(this.head, this.tail).multiplyScalar(0.5);
      this.dirV.subVectors(this.head, this.tail);
      const len = Math.max(1, this.dirV.length());
      this.dummy.position.copy(this.mid);
      this.dummy.lookAt(this.game.gfx.camera.position);
      this.local.copy(this.dirV).applyQuaternion(this.tmpQuat.copy(this.dummy.quaternion).invert());
      this.dummy.rotateZ(Math.atan2(this.local.y, this.local.x));
      this.dummy.scale.set(len, 2.6 + 1.6 * Math.sin(Math.PI * t), 1);
      this.dummy.updateMatrix();
      this.starsMesh.setMatrixAt(i, this.dummy.matrix);
      this.starFade[i] = Math.sin(Math.PI * Math.min(1, t));
    }
    (this.starsMesh.geometry.getAttribute('aFade') as THREE.InstancedBufferAttribute).needsUpdate = true;
    this.starsMesh.instanceMatrix.needsUpdate = true;
    this.starsMesh.visible = any;
  }

  // ---------- rainbow ----------
  private buildRainbow() {
    const pos: number[] = [], uvA: number[] = [], band: number[] = [], idx: number[] = [];
    for (let b = 0; b < RAINBOW_BANDS; b++) {
      const r0 = RAINBOW_R0 + (b / RAINBOW_BANDS) * (RAINBOW_R1 - RAINBOW_R0);
      const r1 = RAINBOW_R0 + ((b + 1) / RAINBOW_BANDS) * (RAINBOW_R1 - RAINBOW_R0);
      const base = pos.length / 3;
      for (let i = 0; i <= RAINBOW_SEG; i++) {
        const a = (i / RAINBOW_SEG) * Math.PI;
        pos.push(Math.cos(a) * r0, Math.sin(a) * r0, 0, Math.cos(a) * r1, Math.sin(a) * r1, 0);
        uvA.push(i / RAINBOW_SEG, 0, i / RAINBOW_SEG, 1);
        band.push(b, b);
      }
      for (let i = 0; i < RAINBOW_SEG; i++) {
        const a = base + i * 2, c = a + 2;
        idx.push(a, c, a + 1, c, c + 1, a + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvA, 2));
    geo.setAttribute('aBand', new THREE.Float32BufferAttribute(band, 1));
    geo.setIndex(idx);
    this.rainbowMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uIntensity: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aBand;
        varying vec2 vUv; varying float vBand;
        void main(){ vUv = uv; vBand = aBand; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uIntensity;
        varying vec2 vUv; varying float vBand;
        void main(){
          vec3 col;
          if (vBand < 0.5) col = vec3(1.0, 0.25, 0.20);
          else if (vBand < 1.5) col = vec3(1.0, 0.55, 0.10);
          else if (vBand < 2.5) col = vec3(1.0, 0.90, 0.20);
          else if (vBand < 3.5) col = vec3(0.25, 0.85, 0.35);
          else if (vBand < 4.5) col = vec3(0.20, 0.45, 1.0);
          else if (vBand < 5.5) col = vec3(0.45, 0.30, 0.95);
          else col = vec3(0.75, 0.35, 0.90);
          float ends = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x);
          float shimmer = 0.90 + 0.10 * sin(uTime * 2.0 + vBand * 1.7);
          float a = ends * shimmer * uIntensity * 0.72;
          if (a < 0.004) discard;
          gl_FragColor = vec4(col, a);
        }`,
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    this.rainbow = new THREE.Mesh(geo, this.rainbowMat);
    this.rainbow.name = 'sky-events-rainbow';
    this.rainbow.frustumCulled = false;
    this.rainbow.renderOrder = 4;
    this.rainbow.visible = false;
    this.game.gfx.scene.add(this.rainbow);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay, night = g.gfx.night;
    const wx: any = (g as any).weather;
    const rain: number = wx?.cur?.rain ?? 0;

    // ---- weather transition -> rainbow (name flips instantly in setWeather) ----
    const curWx: string = wx?.name ?? 'clear';
    if (curWx !== this.prevWeather) {
      const wasRain = this.prevWeather === 'rain' || this.prevWeather === 'storm';
      this.prevWeather = curWx;
      if (wasRain && curWx === 'clear' && tod >= 6 && tod < 19 && night < 0.35 && this.rainbowLeft <= 0) this.startRainbow();
    }

    // ---- aurora (00:00-04:00, dark and not raining) ----
    const auroraOn = tod >= AURORA_START && tod < AURORA_END && night > 0.35 && rain < 0.4;
    if (auroraOn !== this.auroraWasActive) {
      this.auroraWasActive = auroraOn;
      if (auroraOn && !this.auroraAnnounced) { this.auroraAnnounced = true; g.bus.emit('toast', { big: 'AURORA OVER THE NORTH', small: 'Green and violet curtains until 04:00' }); }
      if (!auroraOn) this.auroraAnnounced = false;
    }
    const auroraTarget = auroraOn ? 1 : 0;
    this.auroraIntensity += Math.sign(auroraTarget - this.auroraIntensity) * Math.min(Math.abs(auroraTarget - this.auroraIntensity), dt / 2.5);
    if (this.auroraIntensity > 0.01) {
      this.aurora.visible = true;
      this.aurora.position.set(g.gfx.camera.position.x, 0, g.gfx.camera.position.z);
      this.auroraMat.uniforms.uTime.value = g.time;
      this.auroraMat.uniforms.uIntensity.value = this.auroraIntensity;
    } else this.aurora.visible = false;

    // ---- shooting stars (any night, not in heavy rain) ----
    this.updateStars(dt, night > 0.45, rain);

    // ---- rainbow ----
    if (this.rainbowLeft > 0) {
      this.rainbowLeft -= dt;
      const fadeIn = Math.min(1, (RAINBOW_DUR - this.rainbowLeft) / 3);
      const fadeOut = Math.min(1, Math.max(0, this.rainbowLeft) / 5);
      this.rainbowIntensity = fadeIn * fadeOut;
      const p = g.player.position;
      const near = Math.hypot(p.x - this.rainbowX, p.z - this.rainbowZ) <= MAX_DIST;
      if (this.rainbowIntensity > 0.01 && near) {
        this.rainbow.visible = true;
        this.rainbow.rotation.y = Math.atan2(g.gfx.camera.position.x - this.rainbowX, g.gfx.camera.position.z - this.rainbowZ);
        this.rainbowMat.uniforms.uTime.value = g.time;
        this.rainbowMat.uniforms.uIntensity.value = this.rainbowIntensity;
      } else this.rainbow.visible = false;
    } else { this.rainbowLeft = 0; this.rainbowIntensity = 0; this.rainbow.visible = false; }
  }
}
