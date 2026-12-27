/**
 * S5 — Hot-air balloon festival. Fourteen striped balloons drift over the
 * countryside east of the city (x 700–1300, z -900–-200, y 60–160) from
 * 06:00 to 19:00, bobbing and riding a slowly veering wind that wraps them
 * back into the region. Three draws total: one InstancedMesh of envelopes
 * (crisp longitude stripes baked as vertex colours, tinted per balloon by
 * instanceColor), one InstancedMesh of baskets with burner and ropes, and
 * one Points draw of flickering burner flames. No per-frame allocations;
 * everything is hidden and skipped when the player is > 600 m from every
 * balloon or the daylight window is closed.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N = 14;
const X0 = 700, X1 = 1300, Z0 = -900, Z1 = -200;
const START = 6, END = 19;
const MAX_DIST = 600;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** First five balloons seed the show corridor (camera 972,4,-389 -> 1000,110,-550). */
const SEED: [number, number, number][] = [
  [1000, 110, -550], [988, 92, -512], [1018, 128, -592],
  [972, 84, -470], [1024, 102, -528],
];

export class Balloons implements System {
  static anchor = { x: 1000, z: -550, r: 500 };
  private envelopes: THREE.InstancedMesh;
  private baskets: THREE.InstancedMesh;
  private flames: THREE.Points;
  private flameGeo: THREE.BufferGeometry;
  private flamePos: Float32Array;
  private flameMat: THREE.ShaderMaterial;
  private x = new Float32Array(N);
  private z = new Float32Array(N);
  private baseY = new Float32Array(N);
  private phase = new Float32Array(N);
  private bobSpeed = new Float32Array(N);
  private speedFactor = new Float32Array(N);
  private radius = new Float32Array(N);
  private anim = new Float32Array(N);
  private lastY = new Float32Array(N);
  /** Indices held still by BalloonFarDiet (drift, bob and basket sway all pause). */
  readonly frozen = new Set<number>();
  readonly count = N;
  /** Showreel follow subject: the hero balloon (index 0). */
  readonly position = new THREE.Vector3();
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private wasActive = false;
  private announced = false;
  private fade = 0;
  private wraps = 0;
  private minDist = Infinity;

  constructor(private game: Game) {
    (game as any).balloons = this;
    const rng = mulberry32(7805);
    for (let i = 0; i < N; i++) {
      if (i < SEED.length) {
        this.x[i] = SEED[i][0]; this.baseY[i] = SEED[i][1]; this.z[i] = SEED[i][2];
      } else {
        this.x[i] = X0 + 20 + rng() * (X1 - X0 - 40);
        this.baseY[i] = 62 + rng() * 92;
        this.z[i] = Z0 + 20 + rng() * (Z1 - Z0 - 40);
      }
      this.lastY[i] = this.baseY[i];
      this.phase[i] = rng() * Math.PI * 2;
      this.bobSpeed[i] = 0.35 + rng() * 0.45;
      this.speedFactor[i] = 0.8 + rng() * 0.45;
      this.radius[i] = 3.8 + rng() * 1.4;
    }

    // Envelope: unit sphere, tapered to a point at the top, longitude
    // stripes as flat-shaded vertex colours (dark band vs white band).
    const envGeo = new THREE.SphereGeometry(1, 20, 14).toNonIndexed();
    const ep = envGeo.attributes.position as THREE.BufferAttribute;
    const envCol = new Float32Array(ep.count * 3);
    for (let i = 0; i < ep.count; i++) {
      let px = ep.getX(i), py = ep.getY(i), pz = ep.getZ(i);
      if (py > 0.35) { const f = 1 - 0.38 * Math.pow((py - 0.35) / 0.65, 2); px *= f; pz *= f; }
      else if (py < -0.5) { const f = 1 - 0.14 * ((-py - 0.5) / 0.5); px *= f; pz *= f; }
      ep.setXYZ(i, px, py, pz);
      const sector = Math.floor((((Math.atan2(px, pz) + Math.PI) / (Math.PI * 2)) * 8) % 8);
      const v = sector % 2 === 0 ? 1 : 0.42;
      envCol[i * 3] = v; envCol[i * 3 + 1] = v; envCol[i * 3 + 2] = v;
    }
    envGeo.setAttribute('color', new THREE.BufferAttribute(envCol, 3));
    envGeo.computeVertexNormals();
    const envMat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.65, metalness: 0.05, flatShading: true, transparent: true,
    });
    this.envelopes = new THREE.InstancedMesh(envGeo, envMat, N);
    this.envelopes.name = 'balloon-envelopes';
    this.envelopes.frustumCulled = false;
    this.envelopes.visible = false;
    this.envelopes.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      // Golden-angle hue spread: every balloon its own festival colour.
      this.tmpColor.setHSL((i * 0.6180339887 + 0.02) % 1, 0.82, 0.58);
      this.envelopes.setColorAt(i, this.tmpColor);
    }
    if (this.envelopes.instanceColor) this.envelopes.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.envelopes);

    // Basket in unit space (envelope radius 1): box, rim, burner, 4 ropes.
    // The same scaled matrix as the envelope keeps basket and balloon locked.
    const parts: THREE.BufferGeometry[] = [];
    parts.push(tint(new THREE.BoxGeometry(1.05, 0.6, 1.05).translate(0, -1.6, 0), 0x8a5a2e));
    parts.push(tint(new THREE.BoxGeometry(1.2, 0.12, 1.2).translate(0, -1.31, 0), 0x5a3a1e));
    parts.push(tint(new THREE.CylinderGeometry(0.22, 0.28, 0.25, 8).translate(0, -1.42, 0), 0x2b2f36));
    for (const sx of [-0.52, 0.52]) for (const sz of [-0.52, 0.52]) {
      parts.push(tint(new THREE.CylinderGeometry(0.035, 0.035, 0.52, 5).translate(sx, -1.07, sz), 0x3a322a));
    }
    const basketMat = new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.85, metalness: 0.1, transparent: true,
    });
    this.baskets = new THREE.InstancedMesh(mergeGeometries(parts, false)!, basketMat, N);
    this.baskets.name = 'balloon-baskets';
    this.baskets.frustumCulled = false;
    this.baskets.visible = false;
    this.baskets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.baskets);

    // Burner flames: one point per balloon, flicker from a phase attribute.
    this.flamePos = new Float32Array(N * 3);
    const flamePhase = new Float32Array(N);
    for (let i = 0; i < N; i++) { this.flamePos[i * 3 + 1] = -999; flamePhase[i] = this.phase[i]; }
    this.flameGeo = new THREE.BufferGeometry();
    this.flameGeo.setAttribute('position', new THREE.BufferAttribute(this.flamePos, 3).setUsage(THREE.DynamicDrawUsage));
    this.flameGeo.setAttribute('aPhase', new THREE.BufferAttribute(flamePhase, 1));
    this.flameMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 }, uFade: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aPhase;
        uniform float uTime, uPR, uFade;
        varying float vFlick;
        void main() {
          float f = 0.85 + 0.35 * sin(uTime * 11.0 + aPhase * 7.3) + 0.2 * sin(uTime * 23.0 + aPhase * 3.1);
          vFlick = f;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(1.35 * uPR * 750.0 / max(1.0, -mv.z) * f * uFade, 1.0, 42.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uFade;
        varying float vFlick;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.1, d) * uFade;
          vec3 col = mix(vec3(1.0, 0.45, 0.08), vec3(1.0, 0.95, 0.6), smoothstep(0.7, 0.0, d));
          gl_FragColor = vec4(col * (1.2 + 0.5 * vFlick) * a, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.flames = new THREE.Points(this.flameGeo, this.flameMat);
    this.flames.name = 'balloon-flames';
    this.flames.frustumCulled = false;
    this.flames.visible = false;
    this.flames.renderOrder = 8;
    game.gfx.scene.add(this.flames);
  }

  /** True while the festival is drawn (daylight and a balloon near the player). */
  get live(): boolean { return this.wasActive; }

  /** BalloonFarDiet: hold one balloon's drift, bob and basket sway still. */
  setFrozen(i: number, on: boolean): void {
    if (i < 0 || i >= N) return;
    if (on) this.frozen.add(i); else this.frozen.delete(i);
  }

  /** Last drawn position of balloon i (baseY until the first live frame). */
  positionAt(i: number, out: THREE.Vector3): THREE.Vector3 {
    if (i < 0 || i >= N) return out.set(0, 0, 0);
    return out.set(this.x[i], this.lastY[i], this.z[i]);
  }

  debug() {
    return {
      active: this.wasActive, balloons: N, draws: 3, visible: this.envelopes.visible,
      tod: +this.game.gfx.timeOfDay.toFixed(2), fade: +this.fade.toFixed(2),
      playerDist: this.minDist === Infinity ? -1 : +this.minDist.toFixed(1),
      wraps: this.wraps, hero: { x: +this.x[0].toFixed(1), y: +this.position.y.toFixed(1), z: +this.z[0].toFixed(1) },
    };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay;
    const p = g.player.position;
    let minDist = Infinity;
    for (let i = 0; i < N; i++) {
      const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]);
      if (d < minDist) minDist = d;
    }
    this.minDist = minDist;
    if (tod < START || tod >= END || minDist > MAX_DIST) {
      this.wasActive = false; this.announced = false; this.fade = 0;
      this.envelopes.visible = false; this.baskets.visible = false; this.flames.visible = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'BALLOON FESTIVAL', small: '14 balloons over the eastern countryside' });
      }
    }
    this.fade = Math.min(1, this.fade + dt / 1.2);
    (this.envelopes.material as THREE.MeshStandardMaterial).opacity = this.fade;
    (this.baskets.material as THREE.MeshStandardMaterial).opacity = this.fade;
    this.envelopes.visible = true; this.baskets.visible = true; this.flames.visible = true;

    // Per-balloon animation clock: frozen balloons stop advancing it, so
    // drift, bob and basket sway all pause together and resume exactly
    // where they left off (no jump on restore). Wind is read from the
    // same clock, so a frozen balloon also holds its heading.
    const t = g.time;
    for (let i = 0; i < N; i++) {
      const frozen = this.frozen.has(i);
      if (!frozen) this.anim[i] += dt;
      const at = this.anim[i];
      const windAngle = 0.55 + Math.sin(at * 0.045) * 0.35;
      const gust = 1 + 0.25 * Math.sin(at * 0.13 + 1.7);
      if (!frozen) {
        const wx = Math.cos(windAngle) * 2.4 * gust * this.speedFactor[i];
        const wz = Math.sin(windAngle) * 2.4 * gust * this.speedFactor[i];
        this.x[i] += wx * dt;
        this.z[i] += wz * dt;
        if (this.x[i] > X1) { this.x[i] = X0 + (this.x[i] - X1); this.wraps++; }
        else if (this.x[i] < X0) { this.x[i] = X1 - (X0 - this.x[i]); this.wraps++; }
        if (this.z[i] > Z1) { this.z[i] = Z0 + (this.z[i] - Z1); this.wraps++; }
        else if (this.z[i] < Z0) { this.z[i] = Z1 - (Z0 - this.z[i]); this.wraps++; }
      }
      const r = this.radius[i];
      const y = THREE.MathUtils.clamp(
        this.baseY[i] + Math.sin(at * this.bobSpeed[i] + this.phase[i]) * 2.6 +
          Math.sin(at * 0.06 + this.phase[i] * 1.7) * 5,
        55, 165);
      this.lastY[i] = y;
      this.pos.set(this.x[i], y, this.z[i]);
      // Lean a touch into the wind, rock gently, keep the heading broadside-on.
      this.euler.set(
        Math.sin(at * 0.5 + this.phase[i]) * 0.03,
        Math.atan2(Math.cos(windAngle), Math.sin(windAngle)) + Math.sin(at * 0.1 + this.phase[i]) * 0.2,
        Math.cos(at * 0.42 + this.phase[i] * 1.3) * 0.04,
        'YXZ');
      this.quat.setFromEuler(this.euler);
      this.scl.set(r, r * 1.18, r);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.envelopes.setMatrixAt(i, this.mat);
      this.scl.set(r, r, r);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.baskets.setMatrixAt(i, this.mat);
      this.flamePos[i * 3] = this.x[i];
      this.flamePos[i * 3 + 1] = y - 1.28 * r;
      this.flamePos[i * 3 + 2] = this.z[i];
      if (i === 0) this.position.copy(this.pos);
    }
    this.envelopes.instanceMatrix.needsUpdate = true;
    this.baskets.instanceMatrix.needsUpdate = true;
    (this.flameGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    this.flameMat.uniforms.uTime.value = t;
    this.flameMat.uniforms.uPR.value = g.gfx.renderer.getPixelRatio();
    this.flameMat.uniforms.uFade.value = this.fade;
  }
}
