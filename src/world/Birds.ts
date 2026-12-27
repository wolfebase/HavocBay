/**
 * S6 — Seagulls and pigeons. 60 gulls wheel over the beach/pier at
 * (262, ~26, 620) as one InstancedMesh: each steers toward a point on a
 * circle around a slowly drifting anchor (cohesion) with pairwise
 * separation, and flaps in the vertex shader from a per-instance phase.
 * 80 pigeons stand in 6 downtown sidewalk groups as a second InstancedMesh;
 * a player or fast car within 9 m bursts the whole group into a 12 s
 * looping flight, then they resettle on a fresh spot. Two draws total,
 * preallocated state, no per-frame allocation, skipped outside daylight
 * or when the player is > 600 m from a flock.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const GULLS = 60;
const PIGEONS = 80;
const GULL_X = 262, GULL_Z = 620, GULL_Y = 26;
const START = 5, END = 20.5, MAX_DIST = 600;
const BURST_DIST = 9;
const FLIGHT_TIME = 12;

const GROUPS: [number, number][] = [
  [12, 12], [70, -70], [-70, 70], [-94, -94], [176, 152], [-176, 176],
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface BirdShader {
  uniforms: Record<string, { value: number }>;
  vertexShader: string;
}
interface BirdMat {
  mat: THREE.MeshStandardMaterial;
  shader: BirdShader | null;
}

function birdMaterial(freq: number): BirdMat {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.9, metalness: 0.02, side: THREE.DoubleSide, transparent: true,
  });
  const holder: BirdMat = { mat, shader: null };
  mat.onBeforeCompile = (shader) => {
    holder.shader = shader;
    shader.uniforms.uBirdTime = { value: 0 };
    shader.uniforms.uFlapFreq = { value: freq };
    shader.uniforms.uFlapAmp = { value: 1.05 };
    shader.vertexShader = 'attribute float aWing;\nattribute float aPhase;\nattribute float aFlapAmp;\n'
      + 'uniform float uBirdTime;\nuniform float uFlapFreq;\nuniform float uFlapAmp;\n'
      + shader.vertexShader.replace('#include <begin_vertex>',
        '#include <begin_vertex>\n'
        + 'float flapS = sin(uBirdTime * uFlapFreq + aPhase * 6.28318);\n'
        + 'transformed.y += flapS * uFlapAmp * aWing * aFlapAmp;\n'
        + 'transformed.x *= 1.0 - 0.12 * aWing * (0.5 + 0.5 * flapS) * aFlapAmp;');
  };
  return holder;
}

const BODY = new THREE.Color(0xf2f0ea);
const BELLY = new THREE.Color(0xd8d4c8);
const WING = new THREE.Color(0xb8b4aa);
const TAIL = new THREE.Color(0xcfccc2);

/** Low-poly bird: diamond body, tail fan, two swept wings. +Z forward. */
function buildBirdGeometry(n: number): THREE.BufferGeometry {
  const pos: number[] = []; const col: number[] = []; const wing: number[] = [];
  const tri = (a: number[], b: number[], c: number[], ca: THREE.Color, cb: THREE.Color, cc: THREE.Color,
    wa: number, wb: number, wc: number) => {
    pos.push(...a, ...b, ...c);
    col.push(ca.r, ca.g, ca.b, cb.r, cb.g, cb.b, cc.r, cc.g, cc.b);
    wing.push(wa, wb, wc);
  };
  const nose = [0, 0.01, 0.55], tail = [0, 0.02, -0.55];
  const left = [-0.17, 0, 0], right = [0.17, 0, 0];
  const up = [0, 0.15, 0.05], down = [0, -0.11, 0];
  tri(nose, up, left, BODY, BODY, BODY, 0, 0, 0);
  tri(nose, right, up, BODY, BODY, BODY, 0, 0, 0);
  tri(nose, left, down, BELLY, BELLY, BELLY, 0, 0, 0);
  tri(nose, down, right, BELLY, BELLY, BELLY, 0, 0, 0);
  tri(left, down, tail, BELLY, BELLY, BODY, 0, 0, 0);
  tri(right, tail, down, BELLY, BODY, BELLY, 0, 0, 0);
  tri(left, up, tail, BODY, BODY, BODY, 0, 0, 0);
  tri(right, tail, up, BODY, BODY, BODY, 0, 0, 0);
  const tl = [-0.28, 0.02, -0.85], tc = [0, 0.02, -0.95], tr = [0.28, 0.02, -0.85];
  tri(tail, tl, tc, TAIL, TAIL, TAIL, 0.35, 0.7, 0.75);
  tri(tail, tc, tr, TAIL, TAIL, TAIL, 0.35, 0.75, 0.7);
  for (const s of [-1, 1]) {
    const rf = [s * 0.12, 0.04, 0.28], rb = [s * 0.12, 0.04, -0.28];
    const mid = [s * 0.62, 0.04, 0.12], tip = [s * 1.28, 0.03, -0.12], tip2 = [s * 1.15, 0.03, -0.4];
    tri(rf, mid, rb, WING, WING, WING, 0, 0.5, 0);
    tri(mid, tip, rb, WING, WING, WING, 0.5, 1, 0);
    tri(mid, tip2, tip, WING, WING, WING, 0.5, 0.9, 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  const phase = new Float32Array(n);
  const flap = new Float32Array(n);
  for (let i = 0; i < n; i++) phase[i] = (i * 0.6180339887) % 1;
  geo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phase, 1));
  geo.setAttribute('aFlapAmp', new THREE.InstancedBufferAttribute(flap, 1).setUsage(THREE.DynamicDrawUsage));
  geo.computeVertexNormals();
  return geo;
}

export class Birds implements System {
  private gulls: THREE.InstancedMesh;
  private pigeons: THREE.InstancedMesh;
  private gullMat: BirdMat;
  private pigMat: BirdMat;
  private gullFlap!: THREE.InstancedBufferAttribute;
  private pigFlap!: THREE.InstancedBufferAttribute;
  private gullX = new Float32Array(GULLS);
  private gullY = new Float32Array(GULLS);
  private gullZ = new Float32Array(GULLS);
  private gullVX = new Float32Array(GULLS);
  private gullVY = new Float32Array(GULLS);
  private gullVZ = new Float32Array(GULLS);
  private gullR = new Float32Array(GULLS);
  private gullDir = new Float32Array(GULLS);
  private gullSpeed = new Float32Array(GULLS);
  private gullPhase = new Float32Array(GULLS);
  private gullScale = new Float32Array(GULLS);
  private gullYaw = new Float32Array(GULLS);
  private sepX = new Float32Array(GULLS);
  private sepZ = new Float32Array(GULLS);
  private homeX = new Float32Array(PIGEONS);
  private homeZ = new Float32Array(PIGEONS);
  private homeYaw = new Float32Array(PIGEONS);
  private pigScale = new Float32Array(PIGEONS);
  private pigPhase = new Float32Array(PIGEONS);
  private pigState = new Uint8Array(PIGEONS); // 0 grounded, 1 burst delay, 2 flying
  private pigDelay = new Float32Array(PIGEONS);
  private pigFlightT = new Float32Array(PIGEONS);
  private pigR = new Float32Array(PIGEONS);
  private pigDir = new Float32Array(PIGEONS);
  private pigAng = new Float32Array(PIGEONS);
  private pigHeight = new Float32Array(PIGEONS);
  private pigLandX = new Float32Array(PIGEONS);
  private pigLandZ = new Float32Array(PIGEONS);
  private groupOf = new Uint8Array(PIGEONS);
  private groupRefractory = new Float32Array(GROUPS.length);
  readonly position = new THREE.Vector3(GULL_X, GULL_Y, GULL_Z);
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private wasActive = false;
  private announced = false;
  private fade = 0;
  private bursts = 0;
  private minDistGull = Infinity;
  private minDistPigeon = Infinity;

  constructor(private game: Game) {
    (game as any).birds = this;
    const rng = mulberry32(6106);
    this.gullMat = birdMaterial(14);
    this.pigMat = birdMaterial(19);
    const gullGeo = buildBirdGeometry(GULLS);
    this.gulls = new THREE.InstancedMesh(gullGeo, this.gullMat.mat, GULLS);
    this.gulls.name = 'birds-gulls';
    this.gulls.frustumCulled = false;
    this.gulls.visible = false;
    this.gulls.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < GULLS; i++) {
      const a = rng() * Math.PI * 2;
      this.gullR[i] = 9 + rng() * 20;
      this.gullDir[i] = rng() < 0.72 ? 1 : -1;
      this.gullSpeed[i] = 0.22 + rng() * 0.3;
      this.gullPhase[i] = rng() * Math.PI * 2;
      this.gullScale[i] = 0.85 + rng() * 0.28;
      this.gullX[i] = GULL_X + Math.cos(a) * this.gullR[i];
      this.gullZ[i] = GULL_Z + Math.sin(a) * this.gullR[i];
      this.gullY[i] = GULL_Y + (rng() - 0.5) * 9;
      this.tmpColor.setHSL(rng() < 0.25 ? 0.62 : 0.09, rng() < 0.25 ? 0.12 : 0.06, 0.82 + rng() * 0.16);
      this.gulls.setColorAt(i, this.tmpColor);
    }
    if (this.gulls.instanceColor) this.gulls.instanceColor.needsUpdate = true;
    this.gullFlap = gullGeo.getAttribute('aFlapAmp') as THREE.InstancedBufferAttribute;
    game.gfx.scene.add(this.gulls);

    const pigGeo = buildBirdGeometry(PIGEONS);
    this.pigeons = new THREE.InstancedMesh(pigGeo, this.pigMat.mat, PIGEONS);
    this.pigeons.name = 'birds-pigeons';
    this.pigeons.frustumCulled = false;
    this.pigeons.visible = false;
    this.pigeons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    let pi = 0;
    for (let g = 0; g < GROUPS.length && pi < PIGEONS; g++) {
      const [gx, gz] = GROUPS[g];
      const per = Math.ceil((PIGEONS - pi) / (GROUPS.length - g));
      for (let k = 0; k < per && pi < PIGEONS; k++, pi++) {
        const a = rng() * Math.PI * 2, r = 1 + rng() * 4.5;
        this.homeX[pi] = gx + Math.cos(a) * r;
        this.homeZ[pi] = gz + Math.sin(a) * r;
        this.homeYaw[pi] = rng() * Math.PI * 2;
        this.pigScale[pi] = 0.38 + rng() * 0.1;
        this.pigPhase[pi] = rng() * Math.PI * 2;
        this.pigDelay[pi] = rng() * 0.3;
        this.pigR[pi] = 6 + rng() * 4.5;
        this.pigDir[pi] = rng() < 0.5 ? 1 : -1;
        this.pigAng[pi] = 0.55 + rng() * 0.28;
        this.pigHeight[pi] = 5.5 + rng() * 3.5;
        this.groupOf[pi] = g;
        const shade = rng();
        if (shade < 0.2) this.tmpColor.setHSL(0.78, 0.35, 0.32);
        else if (shade < 0.45) this.tmpColor.setHSL(0.08, 0.28, 0.3);
        else this.tmpColor.setHSL(0.6, 0.06, 0.42 + rng() * 0.28);
        this.pigeons.setColorAt(pi, this.tmpColor);
      }
    }
    if (this.pigeons.instanceColor) this.pigeons.instanceColor.needsUpdate = true;
    this.pigFlap = pigGeo.getAttribute('aFlapAmp') as THREE.InstancedBufferAttribute;
    game.gfx.scene.add(this.pigeons);
  }

  debug() {
    let flying = 0;
    for (let i = 0; i < PIGEONS; i++) if (this.pigState[i] !== 0) flying++;
    return {
      active: this.wasActive, gulls: GULLS, pigeons: PIGEONS, groups: GROUPS.length,
      flyingPigeons: flying, bursts: this.bursts, draws: 2,
      visible: { gulls: this.gulls.visible, pigeons: this.pigeons.visible },
      tod: +this.game.gfx.timeOfDay.toFixed(2), fade: +this.fade.toFixed(2),
      playerDistGull: this.minDistGull === Infinity ? -1 : +this.minDistGull.toFixed(1),
      playerDistPigeon: this.minDistPigeon === Infinity ? -1 : +this.minDistPigeon.toFixed(1),
      gullAnchor: { x: +this.position.x.toFixed(1), y: +this.position.y.toFixed(1), z: +this.position.z.toFixed(1) },
    };
  }

  private setBird(i: number, x: number, y: number, z: number, yaw: number, pitch: number, scale: number, mesh: THREE.InstancedMesh) {
    this.euler.set(pitch, yaw, 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(x, y, z);
    this.scl.set(scale, scale, scale);
    this.mat.compose(this.pos, this.quat, this.scl);
    mesh.setMatrixAt(i, this.mat);
  }

  private updateGulls(dt: number, t: number) {
    const ax = GULL_X + Math.sin(t * 0.045) * 38 + Math.sin(t * 0.021 + 1.3) * 22;
    const ay = GULL_Y + Math.sin(t * 0.07) * 5;
    const az = GULL_Z + Math.cos(t * 0.038) * 34;
    this.position.set(ax, ay, az);
    this.sepX.fill(0); this.sepZ.fill(0);
    for (let i = 0; i < GULLS; i++) for (let j = i + 1; j < GULLS; j++) {
      const dx = this.gullX[i] - this.gullX[j], dz = this.gullZ[i] - this.gullZ[j];
      const d2 = dx * dx + dz * dz;
      if (d2 < 9 && d2 > 1e-6) {
        const d = Math.sqrt(d2), push = (3 - d) / d * 2.2;
        this.sepX[i] += dx * push; this.sepZ[i] += dz * push;
        this.sepX[j] -= dx * push; this.sepZ[j] -= dz * push;
      }
    }
    const blend = 1 - Math.exp(-1.8 * dt);
    for (let i = 0; i < GULLS; i++) {
      const a = this.gullPhase[i] + t * this.gullSpeed[i] * this.gullDir[i];
      const tx = ax + Math.cos(a) * this.gullR[i] + this.sepX[i];
      const tz = az + Math.sin(a) * this.gullR[i] + this.sepZ[i];
      const ty = ay + Math.sin(t * 0.6 + this.gullPhase[i] * 3) * 3.5;
      let dx = tx - this.gullX[i], dy = ty - this.gullY[i], dz = tz - this.gullZ[i];
      const len = Math.hypot(dx, dy, dz) || 1;
      const cruise = 8.5;
      this.gullVX[i] += (dx / len * cruise - this.gullVX[i]) * blend;
      this.gullVY[i] += (dy / len * cruise * 0.55 - this.gullVY[i]) * blend;
      this.gullVZ[i] += (dz / len * cruise - this.gullVZ[i]) * blend;
      this.gullX[i] += this.gullVX[i] * dt;
      this.gullY[i] = THREE.MathUtils.clamp(this.gullY[i] + this.gullVY[i] * dt, 6, 60);
      this.gullZ[i] += this.gullVZ[i] * dt;
      const sp = Math.hypot(this.gullVX[i], this.gullVZ[i]);
      if (sp > 0.6) {
        this.gullYaw[i] = Math.atan2(this.gullVX[i], this.gullVZ[i]);
        const pitch = -Math.asin(THREE.MathUtils.clamp(this.gullVY[i] / Math.max(1, Math.hypot(this.gullVX[i], this.gullVY[i], this.gullVZ[i])), -1, 1));
        this.setBird(i, this.gullX[i], this.gullY[i], this.gullZ[i], this.gullYaw[i], pitch, this.gullScale[i], this.gulls);
      } else {
        this.setBird(i, this.gullX[i], this.gullY[i], this.gullZ[i], this.gullYaw[i], 0, this.gullScale[i], this.gulls);
      }
      this.gullFlap.setX(i, Math.sin(t * 0.21 + this.gullPhase[i] * 2.7) > 0.35 ? 0.22 : 1);
    }
    this.gulls.instanceMatrix.needsUpdate = true;
    this.gullFlap.needsUpdate = true;
  }

  private updatePigeons(dt: number, t: number) {
    const p = this.game.player.position;
    for (let g = 0; g < GROUPS.length; g++) this.groupRefractory[g] = Math.max(0, this.groupRefractory[g] - dt);
    // Burst trigger: player or a fast car close to a settled group.
    for (let g = 0; g < GROUPS.length; g++) {
      if (this.groupRefractory[g] > 0) continue;
      let settled = true;
      for (let i = 0; i < PIGEONS; i++) if (this.groupOf[i] === g && this.pigState[i] !== 0) { settled = false; break; }
      if (!settled) continue;
      const [gx, gz] = GROUPS[g];
      let near = Math.hypot(p.x - gx, p.z - gz) < BURST_DIST;
      if (!near) for (const v of this.game.vehicles) {
        if (v.destroyed || Math.abs(v.speed) <= 7.5) continue;
        const vp = v.position;
        if (Math.hypot(vp.x - gx, vp.z - gz) < BURST_DIST) { near = true; break; }
      }
      if (!near) continue;
      this.bursts++;
      for (let i = 0; i < PIGEONS; i++) if (this.groupOf[i] === g) {
        this.pigState[i] = 1;
        this.pigFlightT[i] = 0;
        this.pigLandX[i] = gx + (Math.random() - 0.5) * 9;
        this.pigLandZ[i] = gz + (Math.random() - 0.5) * 9;
      }
    }
    for (let i = 0; i < PIGEONS; i++) {
      const [gx, gz] = GROUPS[this.groupOf[i]];
      const groundY = this.game.city.heightAt(this.homeX[i], this.homeZ[i]) + 0.12;
      if (this.pigState[i] === 0) {
        const peck = Math.sin(t * 0.9 + this.pigPhase[i] * 5) > 0.88 ? -0.85 : 0;
        const hop = Math.sin(t * 0.13 + this.pigPhase[i]) * 0.15;
        this.setBird(i, this.homeX[i] + hop, groundY, this.homeZ[i], this.homeYaw[i], peck, this.pigScale[i], this.pigeons);
        this.pigFlap.setX(i, 0);
        continue;
      }
      if (this.pigState[i] === 1) {
        this.pigDelay[i] -= dt;
        this.setBird(i, this.homeX[i], groundY + Math.max(0, Math.sin(t * 18)) * 0.06, this.homeZ[i], this.homeYaw[i], -0.3, this.pigScale[i], this.pigeons);
        this.pigFlap.setX(i, 0.6);
        if (this.pigDelay[i] <= 0) { this.pigState[i] = 2; this.pigFlightT[i] = 0; }
        continue;
      }
      this.pigFlightT[i] += dt;
      const ft = this.pigFlightT[i];
      const rise = THREE.MathUtils.smoothstep(ft, 0, 1.2);
      const descend = ft > FLIGHT_TIME - 1.8 ? 1 - THREE.MathUtils.smoothstep(ft, FLIGHT_TIME - 1.8, FLIGHT_TIME) : 1;
      const ang = this.pigPhase[i] + ft * this.pigAng[i] * this.pigDir[i];
      const cx = gx + Math.cos(ang) * this.pigR[i];
      const cz = gz + Math.sin(ang) * this.pigR[i];
      let x = this.homeX[i] + (cx - this.homeX[i]) * rise;
      let z = this.homeZ[i] + (cz - this.homeZ[i]) * rise;
      x += (this.pigLandX[i] - x) * (1 - descend);
      z += (this.pigLandZ[i] - z) * (1 - descend);
      const y = groundY + this.pigHeight[i] * rise * descend + 0.12;
      const yaw = Math.atan2(-Math.sin(ang) * this.pigDir[i], Math.cos(ang) * this.pigDir[i]);
      const pitch = ft < 1 ? 0.35 * (1 - rise) : ft > FLIGHT_TIME - 1.8 ? -0.35 * (1 - descend) : 0;
      this.setBird(i, x, y, z, yaw, pitch, this.pigScale[i], this.pigeons);
      this.pigFlap.setX(i, 1);
      if (ft >= FLIGHT_TIME) {
        this.pigState[i] = 0;
        this.homeX[i] = this.pigLandX[i];
        this.homeZ[i] = this.pigLandZ[i];
        this.homeYaw[i] = Math.random() * Math.PI * 2;
        this.groupRefractory[this.groupOf[i]] = 4;
      }
    }
    this.pigeons.instanceMatrix.needsUpdate = true;
    this.pigFlap.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const tod = this.game.gfx.timeOfDay;
    const p = this.game.player.position;
    if (tod < START || tod >= END) {
      this.wasActive = false; this.fade = 0;
      this.gulls.visible = false; this.pigeons.visible = false;
      return;
    }
    this.minDistGull = Math.hypot(p.x - GULL_X, p.z - GULL_Z);
    this.minDistPigeon = Infinity;
    for (const [gx, gz] of GROUPS) this.minDistPigeon = Math.min(this.minDistPigeon, Math.hypot(p.x - gx, p.z - gz));
    const showGulls = this.minDistGull <= MAX_DIST;
    const showPigeons = this.minDistPigeon <= MAX_DIST;
    if (!showGulls && !showPigeons) {
      this.wasActive = false; this.fade = 0;
      this.gulls.visible = false; this.pigeons.visible = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        this.game.bus.emit('toast', { big: 'WINGED NEIGHBOURS', small: 'Gulls over the pier, pigeons on the plaza — startle the pigeons' });
      }
    }
    this.fade = Math.min(1, this.fade + dt / 1.2);
    this.gullMat.mat.opacity = this.fade;
    this.pigMat.mat.opacity = this.fade;
    const t = this.game.time;
    if (showGulls) { this.gulls.visible = true; this.updateGulls(dt, t); } else this.gulls.visible = false;
    if (showPigeons) { this.pigeons.visible = true; this.updatePigeons(dt, t); } else this.pigeons.visible = false;
    if (this.gullMat.shader) {
      this.gullMat.shader.uniforms.uBirdTime.value = t;
      this.gullMat.shader.uniforms.uFlapFreq.value = 14;
    }
    if (this.pigMat.shader) {
      this.pigMat.shader.uniforms.uBirdTime.value = t;
      this.pigMat.shader.uniforms.uFlapFreq.value = 19;
    }
  }
}
