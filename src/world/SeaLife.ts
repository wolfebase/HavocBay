/**
 * S10 — Dolphins and a breaching whale. Eight instanced dolphins in two pods
 * ride parametric jump arcs over the bay, trailing the nearest boat or
 * circling the pier circuit around (235, 730); take-offs/landings spawn
 * expanding splash rings. A 16 m whale breaches every ~4 min at (262, 860)
 * with a foam-plume splash. Daytime only (06:00–19:00), four draws, no
 * per-frame allocations, skipped when the player is > 600 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N_DOLPHINS = 8;
const RING_N = 24;
const PLUME_N = 1200;
const START = 6, END = 19, MAX_DIST = 600;
const WHALE_X = 262, WHALE_Z = 860;
const CIRCUIT = { x: 235, z: 730, rx: 58, rz: 88 };
const SEA_FALLBACK = -0.6;
const BREACH_EVERY = 250; // ~4 min between breaches

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

/** Dolphin, +Z forward: streamlined body, pale belly, beak, dorsal fin, tail stalk and flukes. */
function dolphinGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(new THREE.SphereGeometry(1, 14, 10).scale(0.42, 0.32, 1.35), 0x4a7a96));
  parts.push(paint(new THREE.SphereGeometry(1, 12, 8).scale(0.43, 0.30, 1.28).translate(0, -0.09, -0.04), 0xdfeaf0));
  parts.push(paint(new THREE.ConeGeometry(0.16, 0.72, 8).rotateX(Math.PI / 2).translate(0, 0.05, 1.52), 0x7fa8bc));
  parts.push(paint(new THREE.ConeGeometry(0.30, 0.58, 6).scale(0.28, 1, 1).translate(0, 0.42, 0.12), 0x2e5a74));
  parts.push(paint(new THREE.CylinderGeometry(0.10, 0.16, 0.55, 6).rotateX(Math.PI / 2).translate(0, 0.02, -1.45), 0x4a7a96));
    for (const s of [-1, 1]) {
      parts.push(paint(new THREE.BoxGeometry(0.95, 0.07, 0.48).rotateZ(s * 0.38).translate(s * 0.44, 0.06, -1.78), 0x2e5a74));
      parts.push(paint(new THREE.BoxGeometry(0.42, 0.06, 0.34).rotateZ(s * 0.55).translate(s * 0.24, -0.08, -0.85), 0x3a6a88));
    }
  return mergeGeometries(parts, false)!;
}

/** Whale, +Z forward: 16 m hull, pale belly, small dorsal fin, wide flukes, pectoral fins. */
function whaleGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(new THREE.SphereGeometry(1, 20, 14).scale(2.6, 1.9, 7.4), 0x3d5a74));
  parts.push(paint(new THREE.SphereGeometry(1, 18, 12).scale(2.62, 1.86, 7.2).translate(0, -0.42, 0.2), 0xc8d6dc));
  parts.push(paint(new THREE.SphereGeometry(1, 14, 10).scale(2.2, 1.55, 2.6).translate(0, 0.35, 5.9), 0x35526c));
  parts.push(paint(new THREE.ConeGeometry(0.55, 1.1, 6).scale(0.35, 1, 1).translate(0, 1.95, -1.4), 0x2c465c));
  parts.push(paint(new THREE.CylinderGeometry(0.45, 0.75, 1.6, 8).rotateX(Math.PI / 2).translate(0, 0.1, -7.6), 0x3d5a74));
  for (const s of [-1, 1]) {
    parts.push(paint(new THREE.BoxGeometry(4.4, 0.28, 1.5).rotateZ(s * 0.22).translate(s * 2.05, 0.15, -8.4), 0x2c465c));
    parts.push(paint(new THREE.BoxGeometry(2.6, 0.22, 1.1).rotateZ(s * 0.6).translate(s * 1.25, -1.15, 3.4), 0x35526c));
  }
  return mergeGeometries(parts, false)!;
}

export class SeaLife implements System {
  static anchor = { x: 235, z: 730, r: 400 };
  readonly position = new THREE.Vector3(WHALE_X, 0, WHALE_Z);
  private dolphins: THREE.InstancedMesh; private rings: THREE.InstancedMesh;
  private ringGeo: THREE.BufferGeometry; private ringFade!: THREE.InstancedBufferAttribute;
  private plume: THREE.Points; private plumeGeo: THREE.BufferGeometry;
  private plumeMat: THREE.ShaderMaterial; private whale: THREE.Mesh;
  private podOf = new Uint8Array(N_DOLPHINS); private slot = new Uint8Array(N_DOLPHINS);
  private phase = new Float32Array(N_DOLPHINS); private period = new Float32Array(N_DOLPHINS);
  private jumpH = new Float32Array(N_DOLPHINS); private jumpLen = new Float32Array(N_DOLPHINS);
  private dScale = new Float32Array(N_DOLPHINS); private jumping = new Uint8Array(N_DOLPHINS);
  private podX = new Float32Array(2); private podZ = new Float32Array(2); private podYaw = new Float32Array(2);
  private podWp = [0, 3]; private wpX = new Float32Array(8); private wpZ = new Float32Array(8);
  private ringX = new Float32Array(RING_N); private ringZ = new Float32Array(RING_N);
  private ringAge = new Float32Array(RING_N).fill(-1);
  private ringLife = new Float32Array(RING_N).fill(1); private ringMaxR = new Float32Array(RING_N).fill(3);
  private pPos = new Float32Array(PLUME_N * 3); private pVel = new Float32Array(PLUME_N * 3);
  private pLife = new Float32Array(PLUME_N); private pMax = new Float32Array(PLUME_N);
  private pSize = new Float32Array(PLUME_N); private pCol = new Float32Array(PLUME_N * 3);
  private pDat = new Float32Array(PLUME_N * 2); private pFree = new Int32Array(PLUME_N);
  private pFreeTop = PLUME_N; private pAlive = 0;
  // whale state: 0 idle/hidden, 1 breach, 2 cruise-away, 3 sink
  private wState = 0; private wT = 0; private wX = WHALE_X; private wZ = WHALE_Z;
  private wDir = 1; private nextBreach = -1; private wasActive = false; private announced = false;
  private wAnnounced = false; private wRing = false;
  private breaches = 0; private jumps = 0; private splashCd = 0; private sprayAcc = 0;
  private minDist = Infinity; private tmpColor = new THREE.Color();
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private splashPos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).seaLife = this;
    const rng = mulberry32(1010);
    for (let i = 0; i < PLUME_N; i++) { this.pFree[i] = PLUME_N - 1 - i; this.pPos[i * 3 + 1] = -999; }
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.4;
      this.wpX[i] = CIRCUIT.x + Math.cos(a) * CIRCUIT.rx;
      this.wpZ[i] = CIRCUIT.z + Math.sin(a) * CIRCUIT.rz;
    }
    this.podX[0] = CIRCUIT.x - 20; this.podZ[0] = CIRCUIT.z - 30; this.podYaw[0] = 0.6;
    this.podX[1] = CIRCUIT.x + 24; this.podZ[1] = CIRCUIT.z + 34; this.podYaw[1] = -0.5;

    const dMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.05, flatShading: true });
    this.dolphins = new THREE.InstancedMesh(dolphinGeometry(), dMat, N_DOLPHINS);
    this.dolphins.name = 'sea-life-dolphins';
    this.dolphins.frustumCulled = false;
    this.dolphins.visible = false;
    this.dolphins.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N_DOLPHINS; i++) {
      this.podOf[i] = i < 4 ? 0 : 1;
      this.slot[i] = i % 4;
      this.phase[i] = rng();
      this.period[i] = 6.5 + rng() * 4.5;
      this.jumpH[i] = 2.3 + rng() * 1.5;
      this.jumpLen[i] = 3.5 + rng() * 1.5;
      this.dScale[i] = 0.9 + rng() * 0.22;
      this.tmpColor.setHSL(0.55 + rng() * 0.06, 0.35 + rng() * 0.15, 0.42 + rng() * 0.14);
      this.dolphins.setColorAt(i, this.tmpColor);
    }
    if (this.dolphins.instanceColor) this.dolphins.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.dolphins);

    // Splash rings: one instanced ring, shader fades each ring by aFade.
    this.ringGeo = new THREE.RingGeometry(0.82, 1.0, 28).rotateX(-Math.PI / 2);
    const ringFades = new Float32Array(RING_N);
    this.ringFade = new THREE.InstancedBufferAttribute(ringFades, 1).setUsage(THREE.DynamicDrawUsage);
    this.ringGeo.setAttribute('aFade', this.ringFade);
    const ringMat = new THREE.ShaderMaterial({
      uniforms: {},
      vertexShader: /* glsl */ `
        attribute float aFade; varying float vFade; varying vec2 vUv;
        void main(){ vFade = aFade; vUv = uv;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `
        varying float vFade; varying vec2 vUv;
        void main(){
          float d = length(vUv - 0.5) * 2.0;
          float band = smoothstep(1.0, 0.88, d) * smoothstep(0.55, 0.82, d);
          float a = band * vFade * 0.85;
          if (a < 0.02) discard;
          gl_FragColor = vec4(vec3(0.92, 0.98, 1.0) * (0.8 + 0.4 * vFade), a); }`,
      transparent: true, depthWrite: false, fog: false,
    });
    this.rings = new THREE.InstancedMesh(this.ringGeo, ringMat, RING_N);
    this.rings.name = 'sea-life-rings';
    this.rings.frustumCulled = false;
    this.rings.renderOrder = 6;
    this.rings.visible = false;
    this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
    for (let i = 0; i < RING_N; i++) this.rings.setMatrixAt(i, this.mat);
    game.gfx.scene.add(this.rings);

    // Foam plume: one Points pool with per-particle colour / life / size.
    this.plumeGeo = new THREE.BufferGeometry();
    this.plumeGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.plumeGeo.setAttribute('aCol', new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.plumeGeo.setAttribute('aDat', new THREE.BufferAttribute(this.pDat, 2).setUsage(THREE.DynamicDrawUsage));
    this.plumeMat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aCol; attribute vec2 aDat; uniform float uPR;
        varying vec3 vCol; varying float vLife;
        void main(){ vCol = aCol; vLife = aDat.x;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aDat.y * uPR * 260.0 / max(1.0, -mv.z), 1.0, 42.0); }`,
      fragmentShader: /* glsl */ `
        varying vec3 vCol; varying float vLife;
        void main(){
          if (vLife < 0.02) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.1, d) * smoothstep(0.0, 0.15, vLife);
          gl_FragColor = vec4(vCol * (0.85 + 0.5 * vLife) * a, a); }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.plume = new THREE.Points(this.plumeGeo, this.plumeMat);
    this.plume.name = 'sea-life-plume';
    this.plume.frustumCulled = false;
    this.plume.renderOrder = 8;
    this.plume.visible = false;
    game.gfx.scene.add(this.plume);

    this.whale = new THREE.Mesh(whaleGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0.04, flatShading: true }));
    this.whale.name = 'sea-life-whale';
    this.whale.frustumCulled = false;
    this.whale.visible = false;
    game.gfx.scene.add(this.whale);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, dolphins: N_DOLPHINS, rings: RING_N, draws: 4,
      tod: +this.game.gfx.timeOfDay.toFixed(2), visible: this.dolphins.visible,
      pods: [0, 1].map((i) => ({ x: +this.podX[i].toFixed(1), z: +this.podZ[i].toFixed(1), yaw: +this.podYaw[i].toFixed(2) })),
      whale: { state: this.wState, x: +this.wX.toFixed(1), z: +this.wZ.toFixed(1), breaches: this.breaches, next: this.nextBreach < 0 ? -1 : +(this.nextBreach - this.game.time).toFixed(1) },
      jumps: this.jumps, plume: this.pAlive,
      playerDist: this.minDist === Infinity ? -1 : +this.minDist.toFixed(1),
      distToWhale: +Math.hypot(p.x - WHALE_X, p.z - WHALE_Z).toFixed(1),
    };
  }

  /** Force a breach now (test harness / cheat). Returns false outside daytime. */
  breach(): boolean {
    const tod = this.game.gfx.timeOfDay;
    if (tod < START || tod >= END) return false;
    this.wState = 1; this.wT = 0; this.wX = WHALE_X; this.wZ = WHALE_Z; this.wRing = false;
    this.wDir = Math.random() < 0.5 ? -1 : 1;
    return true;
  }
  start() { this.breach(); }

  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch {}
    return SEA_FALLBACK;
  }
  private isSea(x: number, z: number): boolean {
    try { return this.game.city.isWater(x, z); } catch { return true; }
  }

  private spawnPlume(x: number, y: number, z: number, count: number, spread: number, up: number, size: number, aqua: boolean) {
    for (let n = 0; n < count; n++) {
      if (this.pFreeTop <= 0) return;
      const i = this.pFree[--this.pFreeTop];
      const a = Math.random() * Math.PI * 2, r = Math.random() * spread;
      this.pPos[i * 3] = x + Math.cos(a) * r;
      this.pPos[i * 3 + 1] = y + Math.random() * 0.6;
      this.pPos[i * 3 + 2] = z + Math.sin(a) * r;
      const sp = 1.5 + Math.random() * 4.5;
      this.pVel[i * 3] = Math.cos(a) * sp * (0.4 + Math.random());
      this.pVel[i * 3 + 1] = up * (0.45 + Math.random() * 0.8);
      this.pVel[i * 3 + 2] = Math.sin(a) * sp * (0.4 + Math.random());
      this.pLife[i] = this.pMax[i] = 0.9 + Math.random() * 1.3;
      this.pSize[i] = size * (0.6 + Math.random() * 0.9);
      const v = aqua ? 0.55 + Math.random() * 0.35 : 0.85 + Math.random() * 0.15;
      this.pCol[i * 3] = v * 0.75; this.pCol[i * 3 + 1] = v * 0.92; this.pCol[i * 3 + 2] = v;
      this.pDat[i * 2] = 1; this.pDat[i * 2 + 1] = this.pSize[i];
    }
  }

  private spawnRing(x: number, z: number, maxR: number, life = 1.15) {
    let best = -1;
    for (let i = 0; i < RING_N; i++) if (this.ringAge[i] >= 0 && (best < 0 || this.ringAge[i] > this.ringAge[best])) best = i;
    let idx = -1;
    for (let i = 0; i < RING_N; i++) if (this.ringAge[i] < 0) { idx = i; break; }
    if (idx < 0) idx = best < 0 ? 0 : best;
    this.ringX[idx] = x; this.ringZ[idx] = z;
    this.ringAge[idx] = 0; this.ringLife[idx] = life; this.ringMaxR[idx] = maxR;
  }

  private nearestBoat(): { x: number; z: number; yaw: number; speed: number } | null {
    const boats = (this.game as any).boats?.boats as any[] | undefined;
    if (!boats?.length) return null;
    const p = this.game.player.position;
    let best: any = null, bd = 420;
    for (const b of boats) {
      if (!b.position || b.wreck) continue;
      const d = Math.hypot(b.position.x - p.x, b.position.z - p.z);
      if (d < bd) { bd = d; best = b; }
    }
    return best ? { x: best.position.x, z: best.position.z, yaw: best.yaw ?? 0, speed: Math.abs(best.speed ?? 0) } : null;
  }

  private updatePods(dt: number, boat: ReturnType<SeaLife['nearestBoat']>) {
    for (let pi = 0; pi < 2; pi++) {
      let tx: number, tz: number, cruise: number;
      if (boat) {
        // Trail astern and to one side of the boat, matching its speed.
        const side = pi === 0 ? 1 : -1;
        tx = boat.x + Math.cos(boat.yaw) * side * 13 - Math.sin(boat.yaw) * 9;
        tz = boat.z - Math.sin(boat.yaw) * side * 13 - Math.cos(boat.yaw) * 9;
        cruise = THREE.MathUtils.clamp(boat.speed * 0.85 + 2.5, 3, 10);
      } else {
        tx = this.wpX[this.podWp[pi]]; tz = this.wpZ[this.podWp[pi]];
        cruise = 6.5 + pi * 0.8;
        if (Math.hypot(tx - this.podX[pi], tz - this.podZ[pi]) < 14) {
          for (let tries = 0; tries < 8 && !this.isSea(this.wpX[this.podWp[pi]], this.wpZ[this.podWp[pi]]); tries++)
            this.podWp[pi] = (this.podWp[pi] + 1) % 8;
          tx = this.wpX[this.podWp[pi]]; tz = this.wpZ[this.podWp[pi]];
        }
      }
      const dx = tx - this.podX[pi], dz = tz - this.podZ[pi];
      const dist = Math.hypot(dx, dz) || 1;
      const want = Math.atan2(dx, dz);
      let dy = want - this.podYaw[pi];
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      this.podYaw[pi] += THREE.MathUtils.clamp(dy, -0.7 * dt, 0.7 * dt);
      const speed = boat ? cruise : Math.min(cruise, Math.max(2.5, dist * 0.35));
      const nx = this.podX[pi] + Math.sin(this.podYaw[pi]) * speed * dt;
      const nz = this.podZ[pi] + Math.cos(this.podYaw[pi]) * speed * dt;
      if (this.isSea(nx, nz)) { this.podX[pi] = nx; this.podZ[pi] = nz; }
      else this.podYaw[pi] += 0.9 * dt;
    }
  }

  private updateDolphins(dt: number, t: number) {
    this.splashCd -= dt;
    for (let i = 0; i < N_DOLPHINS; i++) {
      const pi = this.podOf[i];
      const u = ((t / this.period[i]) + this.phase[i]) % 1;
      const jumping = u >= 0.55 && u < 0.95;
      const was = this.jumping[i];
      this.jumping[i] = jumping ? 1 : 0;
      const k = jumping ? (u - 0.55) / 0.4 : 0;
      const fwd = (Math.sin(Math.PI * k) * this.jumpLen[i]) + (-6 + this.slot[i] * 3.2);
      const side = (this.slot[i] % 2 === 0 ? -1 : 1) * (4 + this.slot[i] * 1.5);
      const fx = Math.sin(this.podYaw[pi]), fz = Math.cos(this.podYaw[pi]);
      const rx = fz, rz = -fx;
      const x = this.podX[pi] + fx * fwd + rx * side;
      const z = this.podZ[pi] + fz * fwd + rz * side;
      const wy = this.waterY(x, z);
      let y: number, pitch: number;
      if (jumping) {
        y = wy + Math.sin(Math.PI * k) * this.jumpH[i];
        pitch = Math.cos(Math.PI * k) * 0.85; // nose up leaving, nose down returning
      } else {
        y = wy + 0.12 + Math.sin(t * 2.3 + this.phase[i] * 9) * 0.22;
        pitch = Math.sin(t * 2.3 + this.phase[i] * 9) * 0.14;
      }
      if ((jumping && !was) || (!jumping && was)) {
        if (jumping) this.jumps++;
        this.spawnRing(x, z, jumping ? 2.6 : 3.2, 1.2);
        if (this.splashCd <= 0 && this.minDist < 380) {
          this.splashCd = 0.4;
          this.splashPos.set(x, wy + 0.2, z);
          this.game.bus.emit('splash', { position: this.splashPos, speed: jumping ? 5 : 3, kind: 'dolphin' });
          (this.game as any).fx?.emit?.('waterSplash', this.splashPos, { intensity: 0.5 });
        }
      }
      this.euler.set(-pitch, this.podYaw[pi], Math.sin(t * 1.7 + this.phase[i] * 7) * 0.06, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(x, y, z);
      this.scl.setScalar(this.dScale[i]);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.dolphins.setMatrixAt(i, this.mat);
    }
    this.dolphins.instanceMatrix.needsUpdate = true;
  }

  private updateRings(dt: number) {
    let any = false;
    for (let i = 0; i < RING_N; i++) {
      if (this.ringAge[i] < 0) continue;
      this.ringAge[i] += dt;
      const k = this.ringAge[i] / this.ringLife[i];
      if (k >= 1) { this.ringAge[i] = -1; this.ringFade.setX(i, 0); this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0); this.rings.setMatrixAt(i, this.mat); continue; }
      any = true;
      const r = 0.6 + (this.ringMaxR[i] - 0.6) * (1 - (1 - k) * (1 - k));
      this.ringFade.setX(i, 1 - k * k);
      this.mat.makeScale(r, 1, r).setPosition(this.ringX[i], this.waterY(this.ringX[i], this.ringZ[i]) + 0.07, this.ringZ[i]);
      this.rings.setMatrixAt(i, this.mat);
    }
    this.rings.instanceMatrix.needsUpdate = true;
    this.ringFade.needsUpdate = true;
    this.rings.visible = any || this.dolphins.visible;
  }

  private updatePlume(dt: number) {
    let alive = 0;
    for (let i = 0; i < PLUME_N; i++) {
      if (this.pLife[i] <= 0) continue;
      this.pLife[i] -= dt;
      if (this.pLife[i] <= 0) {
        this.pPos[i * 3 + 1] = -999; this.pDat[i * 2] = 0;
        if (this.pFreeTop < PLUME_N) this.pFree[this.pFreeTop++] = i;
        continue;
      }
      alive++;
      this.pVel[i * 3 + 1] -= 9.5 * dt;
      const damp = Math.max(0, 1 - 1.4 * dt);
      this.pVel[i * 3] *= damp; this.pVel[i * 3 + 1] *= damp; this.pVel[i * 3 + 2] *= damp;
      this.pPos[i * 3] += this.pVel[i * 3] * dt;
      this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * dt;
      this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * dt;
      if (this.pPos[i * 3 + 1] < -0.2 && this.pVel[i * 3 + 1] < 0) {
        const wy = this.waterY(this.pPos[i * 3], this.pPos[i * 3 + 2]);
        if (this.pPos[i * 3 + 1] < wy + 0.15) { this.pPos[i * 3 + 1] = wy + 0.15; this.pVel[i * 3 + 1] *= -0.25; }
      }
      this.pDat[i * 2] = this.pLife[i] / this.pMax[i];
      this.pDat[i * 2 + 1] = this.pSize[i];
    }
    this.pAlive = alive;
    (this.plumeGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.plumeGeo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
    (this.plumeGeo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
    this.plumeMat.uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
    this.plume.visible = alive > 0;
  }

  private updateWhale(dt: number) {
    const g = this.game, t = g.time;
    if (this.wState === 0) {
      if (this.nextBreach < 0) this.nextBreach = t + (this.breaches === 0 ? 20 : BREACH_EVERY);
      if (t >= this.nextBreach) { this.breach(); }
      return;
    }
    const wy = this.waterY(this.wX, this.wZ);
    if (this.wState === 1) {
      this.wT += dt;
      const k = THREE.MathUtils.clamp(this.wT / 3.4, 0, 1);
      this.wX = WHALE_X + Math.sin(k * Math.PI) * 14 * this.wDir;
      const y = wy - 2.2 + Math.sin(Math.PI * Math.pow(k, 0.9)) * 11.5;
      const pitch = -1.15 + 2.05 * (k * k * (3 - 2 * k));
      this.position.set(this.wX, y, this.wZ);
      this.whale.position.copy(this.position);
      this.whale.rotation.set(pitch, Math.atan2(this.wDir * 6, 1) * 0.4, 0.06 * Math.sin(t * 2));
      this.whale.visible = true;
      this.sprayAcc += dt;
      if (this.sprayAcc > 0.09) { this.sprayAcc = 0; this.spawnPlume(this.wX, Math.max(wy + 0.5, y - 5), this.wZ, 10, 3.5, 5, 1.8, true); }
      if (k >= 0.85 && !this.wRing) { this.wRing = true; this.spawnRing(this.wX, this.wZ, 9, 1.8); }
      if (k >= 1) {
        this.breaches++;
        this.wState = 2; this.wT = 0;
        this.spawnPlume(this.wX, wy + 0.4, this.wZ, 380, 7, 13, 2.6, true);
        this.spawnPlume(this.wX, wy + 1.5, this.wZ, 160, 4, 9, 2.0, false);
        this.spawnRing(this.wX, this.wZ, 13, 2.2);
        this.splashPos.set(this.wX, wy + 0.3, this.wZ);
        g.bus.emit('splash', { position: this.splashPos, speed: 14, kind: 'whale' });
        if (this.minDist < 320) g.shake += 0.05 * (1 - this.minDist / 320);
        if (!this.wAnnounced && this.minDist < 500) {
          this.wAnnounced = true;
          g.bus.emit('toast', { big: 'WHALE BREACH!', small: 'A 16 m whale just went airborne off the beach' });
        }
      }
    } else if (this.wState === 2) {
      this.wT += dt;
      this.wX += this.wDir * 8 * dt;
      this.position.set(this.wX, wy - 1.1 + Math.sin(t * 0.8) * 0.25, this.wZ);
      this.whale.position.copy(this.position);
      this.whale.rotation.set(0, this.wDir > 0 ? Math.PI / 2 : -Math.PI / 2, Math.sin(t * 0.9) * 0.04);
      this.whale.visible = true;
      if (Math.random() < dt * 2.5) this.spawnPlume(this.wX, wy + 0.2, this.wZ, 4, 2, 2.5, 1.4, true);
      if (this.wT > 6) { this.wState = 3; this.wT = 0; }
    } else {
      this.wT += dt;
      this.position.set(this.wX, wy - 1.1 - this.wT * 1.4, this.wZ);
      this.whale.position.copy(this.position);
      this.whale.rotation.set(0, this.wDir > 0 ? Math.PI / 2 : -Math.PI / 2, 0);
      this.whale.visible = this.wT < 2.5;
      if (this.wT >= 3) {
        this.wState = 0; this.wT = 0; this.whale.visible = false;
        this.nextBreach = t + BREACH_EVERY + Math.random() * 30;
        this.wX = WHALE_X;
      }
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const tod = g.gfx.timeOfDay;
    const p = g.player.position;
    this.minDist = Math.min(Math.hypot(p.x - this.podX[0], p.z - this.podZ[0]),
      Math.hypot(p.x - this.podX[1], p.z - this.podZ[1]),
      Math.hypot(p.x - WHALE_X, p.z - WHALE_Z));
    if (tod < START || tod >= END || this.minDist > MAX_DIST) {
      if (this.wasActive) {
        this.wasActive = false; this.announced = false; this.wAnnounced = false;
        if (this.wState !== 0) { this.wState = 0; this.nextBreach = -1; }
      }
      this.dolphins.visible = false; this.whale.visible = false; this.rings.visible = false;
      this.plume.visible = this.pAlive > 0;
      this.updatePlume(dt);
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'SEA LIFE', small: 'Dolphin pods in the bay — a whale breaches every few minutes' });
      }
    }
    this.dolphins.visible = true;
    this.updatePods(dt, this.nearestBoat());
    this.updateDolphins(dt, g.time);
    this.updateRings(dt);
    this.updatePlume(dt);
    this.updateWhale(dt);
  }
}
