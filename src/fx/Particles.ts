import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { Ground } from './Ground';
import { smokeLens } from './Lens';
import { FxDirector, type ExplosionKind, type Surface } from './Director';

const DIR = '/assets/particles/kenney-particle-pack/png_transparent/';
// Atlas tiles (4x4 each). Additive batch: HDR fire/sparks/flashes. Alpha batch: smoke/dust/debris/blood.
const ADD_FILES = ['fire_01', 'fire_02', 'flame_01', 'flame_03', 'spark_01', 'spark_04', 'muzzle_01', 'muzzle_03', 'light_01', 'light_02', 'star_01', 'circle_05', 'flare_01', 'flame_05', 'muzzle_05', 'spark_06'];
const ALPHA_FILES = ['smoke_01', 'smoke_02', 'smoke_03', 'smoke_04', 'smoke_05', 'smoke_06', 'smoke_07', 'smoke_08', 'dirt_01', 'dirt_02', 'dirt_03', 'circle_01', 'smoke_09', 'smoke_10', 'circle_03', 'circle_02'];
const T_FIRE = [0, 1, 2, 3, 13], T_SPARK = [4, 5, 15], T_FLARE = 12, T_LIGHT = 8, T_GLOW = 9, T_SOFT = 11, T_STAR = 10;
const T_SMOKE = [0, 1, 2, 3, 4, 5, 6, 7, 12, 13], T_DIRT = [8, 9, 10], T_CHUNK = 11;

const STRIDE = 28;
const CELL = 256, TILES = 4;

/** Reusable spawn descriptor (no per-spawn allocation). */
const S = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 1, s0: 1, s1: 1, rot: 0, rv: 0, r0: 1, g0: 1, b0: 1, r1: 1, g1: 1, b1: 1, a: 1, fi: 0.1, fo: 1, drag: 0, grav: 0, bounce: 0, tile: 0, unlit: 0 };
const rnd = (a: number, b: number) => a + Math.random() * (b - a);
const pick = (arr: number[]) => arr[(Math.random() * arr.length) | 0];
const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const VERT = /* glsl */ `
attribute vec4 aA; attribute vec4 aB; attribute vec4 aC;
uniform float uTiles;
varying vec2 vUv; varying vec4 vC; varying float vUnlit;
void main(){
  float c = cos(aB.x), s = sin(aB.x);
  vec2 q = position.xy;
  vec2 r = vec2(c*q.x - s*q.y, s*q.x + c*q.y);
  vec4 mv = viewMatrix * vec4(aA.xyz, 1.0);
  mv.xy += r * aA.w;
  gl_Position = projectionMatrix * mv;
  float col = mod(aB.y, uTiles), row = floor(aB.y / uTiles);
  vec2 uv = position.xy + 0.5;
  vUv = vec2((col + uv.x) / uTiles, 1.0 - (row + 1.0 - uv.y) / uTiles);
  vC = aC; vUnlit = aB.z;
}`;
const FRAG_ADD = /* glsl */ `
uniform sampler2D uMap; varying vec2 vUv; varying vec4 vC; varying float vUnlit;
void main(){ vec4 t = texture2D(uMap, vUv); float a = t.a * vC.a; if (a < 0.002) discard; gl_FragColor = vec4(vC.rgb * (0.5 + 0.5 * t.r), a); }`;
const FRAG_ALPHA = /* glsl */ `
uniform sampler2D uMap; uniform float uNight; varying vec2 vUv; varying vec4 vC; varying float vUnlit;
void main(){
  vec4 t = texture2D(uMap, vUv); float a = t.a * vC.a; if (a < 0.002) discard;
  float shade = mix(1.0, 0.09, uNight * (1.0 - vUnlit));
  gl_FragColor = vec4(vC.rgb * shade * (0.55 + 0.45 * t.r), a);
}`;

function makeAtlas(files: string[]): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = cv.height = CELL * TILES;
  const ctx = cv.getContext('2d')!;
  const tex = new THREE.CanvasTexture(cv);
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  files.forEach((f, i) => {
    const img = new Image();
    img.onload = () => { ctx.drawImage(img, (i % TILES) * CELL, Math.floor(i / TILES) * CELL, CELL, CELL); tex.needsUpdate = true; };
    img.src = DIR + f + '.png';
  });
  return tex;
}

class Batch {
  d: Float32Array;
  n = 0;
  mesh: THREE.Mesh;
  private aA: THREE.InstancedBufferAttribute; private aB: THREE.InstancedBufferAttribute; private aC: THREE.InstancedBufferAttribute;
  private geo = new THREE.InstancedBufferGeometry();
  private keys: Uint32Array | null;
  constructor(public cap: number, tex: THREE.Texture, additive: boolean, sort: boolean, order: number) {
    this.d = new Float32Array(cap * STRIDE);
    const plane = new THREE.PlaneGeometry(1, 1);
    this.geo.index = plane.index;
    this.geo.setAttribute('position', plane.getAttribute('position'));
    const mk = () => { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.aA = mk(); this.aB = mk(); this.aC = mk();
    this.geo.setAttribute('aA', this.aA); this.geo.setAttribute('aB', this.aB); this.geo.setAttribute('aC', this.aC);
    this.geo.instanceCount = 0;
    this.keys = sort ? new Uint32Array(cap) : null;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: tex }, uTiles: { value: TILES }, uNight: globalUniforms.uNight },
      vertexShader: VERT, fragmentShader: additive ? FRAG_ADD : FRAG_ALPHA,
      transparent: true, depthWrite: false, depthTest: true,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
  }

  add(): boolean {
    if (this.n >= this.cap) return false;
    const d = this.d, o = this.n++ * STRIDE;
    d[o] = S.x; d[o + 1] = S.y; d[o + 2] = S.z; d[o + 3] = S.vx; d[o + 4] = S.vy; d[o + 5] = S.vz;
    d[o + 6] = 0; d[o + 7] = S.life; d[o + 8] = S.s0; d[o + 9] = S.s1; d[o + 10] = S.rot; d[o + 11] = S.rv;
    d[o + 12] = S.r0; d[o + 13] = S.g0; d[o + 14] = S.b0; d[o + 15] = S.r1; d[o + 16] = S.g1; d[o + 17] = S.b1;
    d[o + 18] = S.a; d[o + 19] = S.fi; d[o + 20] = S.fo; d[o + 21] = S.drag; d[o + 22] = S.grav; d[o + 23] = S.bounce;
    d[o + 24] = S.tile; d[o + 25] = S.unlit;
    return true;
  }

  step(dt: number, cam: THREE.Camera, fwd: THREE.Vector3) {
    const d = this.d;
    for (let i = this.n - 1; i >= 0; i--) {
      const o = i * STRIDE;
      d[o + 6] += dt;
      if (d[o + 6] >= d[o + 7]) {
        const last = --this.n;
        if (i !== last) d.copyWithin(o, last * STRIDE, last * STRIDE + STRIDE);
        continue;
      }
      const k = Math.exp(-d[o + 21] * dt);
      d[o + 3] *= k; d[o + 4] = d[o + 4] * k - d[o + 22] * dt; d[o + 5] *= k;
      d[o] += d[o + 3] * dt; d[o + 1] += d[o + 4] * dt; d[o + 2] += d[o + 5] * dt;
      if (d[o + 23] > 0 && d[o + 1] < 0.06 && d[o + 22] > 0) {
        d[o + 1] = 0.06; d[o + 4] = Math.abs(d[o + 4]) * d[o + 23]; d[o + 3] *= 0.6; d[o + 5] *= 0.6; d[o + 11] *= 0.5;
      }
    }
    const n = this.n;
    const A = this.aA.array as Float32Array, B = this.aB.array as Float32Array, C = this.aC.array as Float32Array;
    const cx = cam.position.x, cy = cam.position.y, cz = cam.position.z;
    const keys = this.keys;
    if (keys) {
      for (let i = 0; i < n; i++) {
        const o = i * STRIDE;
        const depth = (d[o] - cx) * fwd.x + (d[o + 1] - cy) * fwd.y + (d[o + 2] - cz) * fwd.z;
        const q = Math.floor(Math.min(511.99, Math.max(0, depth)) * 1024);
        keys[i] = (524287 - q) * 8192 + i; // ascending => far first
      }
      keys.subarray(0, n).sort();
    }
    for (let j = 0; j < n; j++) {
      const i = keys ? keys[j] & 8191 : j;
      const o = i * STRIDE, w = j * 4;
      const t = d[o + 6] / d[o + 7];
      const e = 1 - (1 - t) * (1 - t);
      A[w] = d[o]; A[w + 1] = d[o + 1]; A[w + 2] = d[o + 2]; A[w + 3] = d[o + 8] + (d[o + 9] - d[o + 8]) * e;
      B[w] = d[o + 10] + d[o + 11] * d[o + 6]; B[w + 1] = d[o + 24]; B[w + 2] = d[o + 25];
      C[w] = d[o + 12] + (d[o + 15] - d[o + 12]) * t; C[w + 1] = d[o + 13] + (d[o + 16] - d[o + 13]) * t; C[w + 2] = d[o + 14] + (d[o + 17] - d[o + 14]) * t;
      C[w + 3] = d[o + 18] * sm(0, d[o + 19], t) * Math.pow(1 - t, d[o + 20]);
      if (keys && smokeLens.value) { const q = Math.hypot(d[o] - cx, d[o + 1] - cy, d[o + 2] - cz) / smokeLens.value; if (q < 1) C[w + 3] *= q < 0.4 ? 0 : (q - 0.4) / 0.6; }
    }
    this.geo.instanceCount = n;
    for (const a of [this.aA, this.aB, this.aC]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }
  }
}

export interface FxOpts {
  /** direction hint (unit-ish) */ dir?: THREE.Vector3;
  /** 0..1+ strength */ intensity?: number;
  /** inherited velocity (e.g. vehicle) */ vel?: THREE.Vector3;
  radius?: number; /** explosion palette: bomb|grenade|rocket|car */ kind?: string; /** 0..1 damage fraction for engineSmoke */ damage?: number; color?: number; count?: number;
}
export type FxType = 'tireSmoke' | 'dust' | 'sparks' | 'explosion' | 'muzzle' | 'bulletImpact' | 'bloodPuff' | 'glass' | 'exhaust' | 'engineSmoke' | 'fire' | 'waterSplash' | 'debris';

interface Column { on: boolean; x: number; y: number; z: number; t: number; dur: number; acc: number; accF: number; s: number; }

export class Particles implements System {
  add: Batch; alpha: Batch; ground: Ground; dir: FxDirector;
  /** emission distance cull (m) */ cullDist = 120;
  private dt = 1 / 60;
  private cam: THREE.PerspectiveCamera;
  private fwd = new THREE.Vector3();
  private cols: Column[] = [];
  private _c = new THREE.Color();

  constructor(private game: Game) {
    this.cam = game.gfx.camera;
    this.alpha = new Batch(5000, makeAtlas(ALPHA_FILES), false, true, 5);
    this.add = new Batch(4000, makeAtlas(ADD_FILES), true, false, 6);
    this.ground = new Ground(game.gfx.scene);
    this.dir = new FxDirector(game, this.ground);
    game.gfx.scene.add(this.alpha.mesh, this.add.mesh);
    for (let i = 0; i < 12; i++) this.cols.push({ on: false, x: 0, y: 0, z: 0, t: 0, dur: 0, acc: 0, accF: 0, s: 1 });
    (game as any).fx = this;
  }

  get live() { return this.add.n + this.alpha.n; }
  /** layered explosion (core flash, fireball, smoke column, shockwave, embers, debris, scorch, FOV punch). kind: 'bomb'|'rocket'|'grenade'|'car' */
  explosion(pos: THREE.Vector3, radius: number, kind: ExplosionKind = 'bomb') { this.dir.explosion(pos, radius, kind, true); }
  muzzle(pos: THREE.Vector3, dir?: THREE.Vector3) { this.dir.muzzle(pos, dir); }
  impact(pos: THREE.Vector3, normal: THREE.Vector3, surface: Surface = 'concrete') { this.dir.impact(pos, normal, surface); }
  /** add camera shake (0..0.38, same units as game.shake) */
  shake(a: number) { this.dir.shake(a); }
  /** consumed by Game.updateCamera: current FOV punch in degrees */
  fovPunch(dt: number) { return this.dir.fovPunch(dt); }
  /** live particle counts + draw calls for budget checks */
  stats() { return this.dir.stats(); }

  update(dt: number) {
    this.dt = Math.min(dt, 1 / 20);
    this.cam.getWorldDirection(this.fwd);
    for (const c of this.cols) if (c.on) this.runColumn(c, this.dt);
    this.alpha.step(this.dt, this.cam, this.fwd);
    this.add.step(this.dt, this.cam, this.fwd);
    this.ground.update(this.game.time);
    this.dir.update(this.dt, this.fwd);
    this.add.mesh.visible = this.add.n > 0; this.alpha.mesh.visible = this.alpha.n > 0;
  }

  /** Stochastic count for a continuous emitter called once per frame. */
  private cnt(rate: number) { const x = rate * this.dt; let n = Math.floor(x); if (Math.random() < x - n) n++; return n; }
  private dist2(p: THREE.Vector3) { const c = this.cam.position; const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z; return dx * dx + dy * dy + dz * dz; }

  // ---- low-level helpers (fill S then push) ----
  private begin(tile: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, s0: number, s1: number) {
    S.tile = tile; S.x = x; S.y = y; S.z = z; S.vx = vx; S.vy = vy; S.vz = vz; S.life = life; S.s0 = s0; S.s1 = s1;
    S.rot = Math.random() * 6.28; S.rv = rnd(-1.2, 1.2); S.a = 1; S.fi = 0.1; S.fo = 1; S.drag = 0; S.grav = 0; S.bounce = 0; S.unlit = 0;
  }
  private col(r0: number, g0: number, b0: number, r1: number, g1: number, b1: number, a = 1) { S.r0 = r0; S.g0 = g0; S.b0 = b0; S.r1 = r1; S.g1 = g1; S.b1 = b1; S.a = a; }
  private hex(h: number) { return this._c.setHex(h); }

  emit(type: FxType, pos: THREE.Vector3, o: FxOpts = {}) {
    const d2 = this.dist2(pos);
    const cull = type === 'explosion' ? 400 : (type === 'fire' || type === 'engineSmoke') ? 260 : this.cullDist;
    if (d2 > cull * cull) return;
    const far = d2 > 60 * 60 ? 0.5 : 1; // thin continuous emitters at range
    const k = o.intensity ?? 1;
    if (this.dir.handle(type, pos, o, k * (type === 'tireSmoke' || type === 'fire' || type === 'engineSmoke' ? far : 1))) return;
    switch (type) {
      case 'tireSmoke': return this.tireSmoke(pos, k * far, o);
      case 'dust': return this.dust(pos, k, o);
      case 'sparks': return this.sparks(pos, k, o);
      case 'explosion': return this.explosionOld(pos, o.radius ?? 9);
      case 'muzzle': return this.muzzleOld(pos, o);
      case 'bulletImpact': return this.bulletImpact(pos, o);
      case 'bloodPuff': return this.blood(pos, o);
      case 'glass': return this.glass(pos, k, o);
      case 'exhaust': return this.exhaust(pos, k * far, o);
      case 'engineSmoke': return this.engineSmoke(pos, o.damage ?? 0, k * far, o);
      case 'fire': return this.fire(pos, k * far, o);
      case 'waterSplash': return this.splash(pos, k);
      case 'debris': return this.debris(pos, k, o);
    }
  }

  private tireSmoke(p: THREE.Vector3, k: number, o: FxOpts) {
    const vx = (o.vel?.x ?? 0) * 0.25, vz = (o.vel?.z ?? 0) * 0.25;
    for (let n = this.cnt(46 * k); n > 0; n--) {
      this.begin(pick(T_SMOKE), p.x + rnd(-0.25, 0.25), p.y + 0.1, p.z + rnd(-0.25, 0.25), vx + rnd(-0.7, 0.7), rnd(0.5, 1.6), vz + rnd(-0.7, 0.7), rnd(1.3, 2.4), rnd(0.5, 0.9), rnd(2.4, 4.0));
      this.col(0.88, 0.88, 0.9, 0.55, 0.55, 0.58, 0.3 + 0.15 * k); S.fi = 0.12; S.fo = 1.4; S.drag = 1.1; S.grav = -0.35;
      this.alpha.add();
    }
  }
  private dust(p: THREE.Vector3, k: number, o: FxOpts) {
    const n = o.count ?? Math.max(1, Math.round(4 * k));
    const base = o.color !== undefined ? this.hex(o.color) : null;
    const br = base ? base.r : 0.62, bg = base ? base.g : 0.55, bb = base ? base.b : 0.45;
    for (let i = 0; i < n; i++) {
      this.begin(pick(T_SMOKE), p.x + rnd(-0.4, 0.4), p.y + 0.1, p.z + rnd(-0.4, 0.4), rnd(-1.5, 1.5) + (o.vel?.x ?? 0) * 0.2, rnd(0.4, 1.6), rnd(-1.5, 1.5) + (o.vel?.z ?? 0) * 0.2, rnd(1.0, 2.0), 0.6, rnd(2.0, 3.4));
      this.col(br, bg, bb, br * 0.8, bg * 0.8, bb * 0.8, 0.4); S.fo = 1.2; S.drag = 1.5; this.alpha.add();
    }
  }
  private sparks(p: THREE.Vector3, k: number, o: FxOpts) {
    const n = o.count ?? Math.round(6 + 22 * Math.min(1.5, k));
    const dx = o.dir?.x ?? 0, dy = o.dir?.y ?? 0.3, dz = o.dir?.z ?? 0, dl = o.dir ? 0.5 : 1;
    // Tinted sparks keep the caller's hue at HDR brightness: normalise by the
    // strongest channel, then scale (uniform decay so the tint survives the fade).
    let r0 = 7, g0 = 5.2, b0 = 2.6, r1 = 4, g1 = 1.2, b1 = 0.2, fr = 6, fg = 4, fb = 2, fr1 = 3, fg1 = 1.5, fb1 = 0.5;
    if (o.color !== undefined) {
      const base = this.hex(o.color);
      const m = Math.max(base.r, base.g, base.b, 1e-6);
      r0 = (base.r / m) * 7; g0 = (base.g / m) * 7; b0 = (base.b / m) * 7;
      r1 = r0 * 0.45; g1 = g0 * 0.45; b1 = b0 * 0.45;
      fr = r0 * 0.86; fg = g0 * 0.86; fb = b0 * 0.86; fr1 = fr * 0.5; fg1 = fg * 0.5; fb1 = fb * 0.5;
    }
    for (let i = 0; i < n; i++) {
      const sp = rnd(4, 15) * (0.6 + 0.5 * k);
      this.begin(pick(T_SPARK), p.x, p.y, p.z, (dx * 1.2 + rnd(-1, 1) * dl) * sp * 0.6, (dy + rnd(0, 1)) * sp * 0.6, (dz * 1.2 + rnd(-1, 1) * dl) * sp * 0.6, rnd(0.3, 0.8), rnd(0.14, 0.26), 0.05);
      this.col(r0, g0, b0, r1, g1, b1, 1); S.grav = 20; S.drag = 0.6; S.bounce = 0.3; S.fi = 0.02; S.fo = 0.8; this.add.add();
    }
    // brief hot flash
    this.begin(T_GLOW, p.x, p.y, p.z, 0, 0, 0, 0.1, 0.5 * k + 0.3, 1.0 * k + 0.5); this.col(fr, fg, fb, fr1, fg1, fb1, 0.9); this.add.add();
  }
  private muzzleOld(p: THREE.Vector3, o: FxOpts) {
    const d = o.dir;
    this.begin(pick([6, 7, 14]), p.x, p.y, p.z, 0, 0, 0, 0.055, 0.35, 0.8);
    this.col(8, 6, 3, 5, 2.5, 0.8, 1); S.fi = 0.02; this.add.add();
    this.begin(T_FLARE, p.x, p.y, p.z, 0, 0, 0, 0.05, 0.3, 0.55); this.col(8, 7, 5, 5, 4, 2, 0.8); this.add.add();
    for (let i = 0; i < 3; i++) {
      this.begin(pick(T_SPARK), p.x, p.y, p.z, (d?.x ?? 0) * rnd(6, 16) + rnd(-2, 2), (d?.y ?? 0) * rnd(6, 16) + rnd(-1, 2), (d?.z ?? 0) * rnd(6, 16) + rnd(-2, 2), rnd(0.1, 0.25), 0.1, 0.03);
      this.col(7, 5, 2, 4, 1.5, 0.3, 1); S.grav = 8; this.add.add();
    }
    if (Math.random() < 0.5) {
      this.begin(pick(T_SMOKE), p.x, p.y, p.z, (d?.x ?? 0) * 2, 0.6, (d?.z ?? 0) * 2, 0.7, 0.1, 0.5); this.col(0.7, 0.7, 0.7, 0.5, 0.5, 0.5, 0.12); S.drag = 2; this.alpha.add();
    }
  }
  private bulletImpact(p: THREE.Vector3, o: FxOpts) {
    const n = o.dir ?? new THREE.Vector3(0, 1, 0);
    this.sparks(p, 0.25, { dir: n, count: 5 });
    for (let i = 0; i < 3; i++) {
      this.begin(pick(T_DIRT), p.x, p.y, p.z, n.x * 1.5 + rnd(-1, 1), n.y * 1.5 + rnd(0.2, 1.2), n.z * 1.5 + rnd(-1, 1), rnd(0.5, 0.9), 0.15, rnd(0.6, 1.0));
      this.col(0.6, 0.57, 0.52, 0.5, 0.48, 0.45, 0.45); S.drag = 2.5; this.alpha.add();
    }
  }
  private blood(p: THREE.Vector3, o: FxOpts) {
    const d = o.dir;
    for (let i = 0; i < 5; i++) {
      this.begin(pick(T_DIRT), p.x, p.y, p.z, (d?.x ?? 0) * 2 + rnd(-1.2, 1.2), rnd(0.2, 2), (d?.z ?? 0) * 2 + rnd(-1.2, 1.2), rnd(0.35, 0.7), 0.08, rnd(0.3, 0.6));
      this.col(0.5, 0.02, 0.03, 0.28, 0.01, 0.02, 0.8); S.unlit = 0.6; S.drag = 2; S.grav = 4; this.alpha.add();
    }
    for (let i = 0; i < 4; i++) {
      this.begin(T_CHUNK, p.x, p.y, p.z, (d?.x ?? 0) * 3 + rnd(-2, 2), rnd(1, 4), (d?.z ?? 0) * 3 + rnd(-2, 2), rnd(0.4, 0.8), 0.05, 0.04);
      this.col(0.45, 0.02, 0.03, 0.3, 0.01, 0.02, 0.9); S.unlit = 0.6; S.grav = 14; S.bounce = 0.2; this.alpha.add();
    }
  }
  private glass(p: THREE.Vector3, k: number, o: FxOpts) {
    const n = o.count ?? Math.round(8 + 14 * k);
    for (let i = 0; i < n; i++) {
      this.begin(pick([10, 4]), p.x + rnd(-0.4, 0.4), p.y + rnd(0, 0.3), p.z + rnd(-0.4, 0.4), rnd(-4, 4) + (o.dir?.x ?? 0) * 3, rnd(1, 5), rnd(-4, 4) + (o.dir?.z ?? 0) * 3, rnd(0.8, 1.5), rnd(0.07, 0.16), 0.05);
      this.col(2.2, 3.2, 3.8, 1.2, 2.0, 2.6, 1); S.grav = 15; S.drag = 0.3; S.bounce = 0.3; S.rv = rnd(-12, 12); S.fo = 0.5; this.add.add();
    }
  }
  private exhaust(p: THREE.Vector3, k: number, o: FxOpts) {
    for (let n = this.cnt(9 * k); n > 0; n--) {
      this.begin(pick(T_SMOKE), p.x, p.y, p.z, (o.dir?.x ?? 0) * 1.6 + rnd(-0.2, 0.2), rnd(0.2, 0.6), (o.dir?.z ?? 0) * 1.6 + rnd(-0.2, 0.2), rnd(0.6, 1.1), 0.12, rnd(0.5, 0.9));
      this.col(0.65, 0.65, 0.68, 0.45, 0.45, 0.48, 0.14); S.drag = 1.6; S.grav = -0.3; this.alpha.add();
    }
  }
  private engineSmoke(p: THREE.Vector3, dmg: number, k: number, o: FxOpts) {
    const v = 1 - Math.min(1, Math.max(0, dmg)); // 1 white -> 0 black
    const shade = 0.08 + 0.8 * v;
    for (let n = this.cnt(16 * k * (0.6 + dmg)); n > 0; n--) {
      this.begin(pick(T_SMOKE), p.x + rnd(-0.2, 0.2), p.y, p.z + rnd(-0.2, 0.2), (o.vel?.x ?? 0) * 0.2 + rnd(-0.4, 0.4), rnd(1.6, 3.2), (o.vel?.z ?? 0) * 0.2 + rnd(-0.4, 0.4), rnd(1.6, 3.0), 0.3, rnd(1.6, 2.8) + dmg);
      this.col(shade, shade, shade, shade * 0.6, shade * 0.6, shade * 0.6, 0.4 + 0.25 * dmg); S.fi = 0.12; S.fo = 1.3; S.drag = 0.7; this.alpha.add();
    }
  }
  private fire(p: THREE.Vector3, k: number, o: FxOpts) {
    for (let n = this.cnt(34 * k); n > 0; n--) {
      this.begin(pick(T_FIRE), p.x + rnd(-0.35, 0.35), p.y + rnd(0, 0.15), p.z + rnd(-0.35, 0.35), (o.vel?.x ?? 0) * 0.15 + rnd(-0.5, 0.5), rnd(2.2, 4.2), (o.vel?.z ?? 0) * 0.15 + rnd(-0.5, 0.5), rnd(0.35, 0.7), rnd(0.5, 0.8), 0.15);
      this.col(5, 3.4, 1.2, 2.6, 0.55, 0.06, 0.85); S.fi = 0.1; S.fo = 1.1; S.drag = 0.8; this.add.add();
    }
    for (let n = this.cnt(7 * k); n > 0; n--) {
      this.begin(pick(T_SMOKE), p.x + rnd(-0.3, 0.3), p.y + 0.5, p.z + rnd(-0.3, 0.3), rnd(-0.5, 0.5), rnd(2.2, 4), rnd(-0.5, 0.5), rnd(1.6, 2.8), 0.5, rnd(1.8, 3));
      this.col(0.5, 0.25, 0.1, 0.05, 0.05, 0.05, 0.55); S.unlit = 0.5; S.fi = 0.15; S.fo = 1.2; S.drag = 0.6; this.alpha.add();
    }
    for (let n = this.cnt(5 * k); n > 0; n--) {
      this.begin(pick(T_SPARK), p.x, p.y + 0.3, p.z, rnd(-2, 2), rnd(2, 6), rnd(-2, 2), rnd(0.6, 1.3), 0.1, 0.04);
      this.col(6, 3, 0.8, 3, 0.5, 0.05, 1); S.grav = 5; S.drag = 0.5; this.add.add();
    }
  }
  private splash(p: THREE.Vector3, k: number) {
    for (let i = 0; i < Math.round(14 * k); i++) {
      const a = Math.random() * 6.28, sp = rnd(1, 3.5);
      this.begin(pick([11, 14]), p.x, p.y, p.z, Math.cos(a) * sp, rnd(4, 8) * k, Math.sin(a) * sp, rnd(0.6, 1.1), 0.18, 0.35);
      this.col(0.8, 0.92, 1.0, 0.7, 0.85, 1.0, 0.7); S.grav = 15; S.drag = 0.2; S.fo = 0.8; this.alpha.add();
    }
    for (let i = 0; i < 4; i++) {
      this.begin(pick(T_SMOKE), p.x + rnd(-0.3, 0.3), p.y, p.z + rnd(-0.3, 0.3), rnd(-1.5, 1.5), rnd(0.5, 1.5), rnd(-1.5, 1.5), rnd(0.8, 1.3), 0.6, 2.0);
      this.col(0.85, 0.92, 1, 0.8, 0.88, 0.95, 0.3); S.drag = 1.5; this.alpha.add();
    }
  }
  private debris(p: THREE.Vector3, k: number, o: FxOpts) {
    const n = o.count ?? Math.round(6 + 14 * k);
    const base = o.color !== undefined ? this.hex(o.color) : null;
    const br = base ? base.r : 0.22, bg = base ? base.g : 0.2, bb = base ? base.b : 0.19;
    for (let i = 0; i < n; i++) {
      const sp = rnd(3, 11) * (0.6 + 0.5 * k);
      const a = Math.random() * 6.28;
      this.begin(pick([T_CHUNK, 8, 9]), p.x, p.y, p.z, Math.cos(a) * sp * 0.6 + (o.dir?.x ?? 0) * 3, rnd(2, 8) * (0.5 + 0.5 * k), Math.sin(a) * sp * 0.6 + (o.dir?.z ?? 0) * 3, rnd(1.2, 2.6), rnd(0.12, 0.34), rnd(0.1, 0.25));
      const f = rnd(0.6, 1.2);
      this.col(br * f, bg * f, bb * f, br * f * 0.8, bg * f * 0.8, bb * f * 0.8, 1); S.grav = 20; S.drag = 0.15; S.bounce = 0.35; S.rv = rnd(-9, 9); S.fi = 0.01; S.fo = 0.4; this.alpha.add();
    }
  }

  private explosionOld(p: THREE.Vector3, radius: number) {
    const s = radius / 9, x = p.x, y = p.y, z = p.z;
    const gy = Math.max(0.3, Math.min(y, 1.5));
    // flash + hot core
    this.begin(T_FLARE, x, y, z, 0, 0, 0, 0.22, 6 * s, 28 * s); this.col(10, 8.5, 6, 6, 3, 1, 1); S.fi = 0.04; S.fo = 1.6; S.rv = 0; this.add.add();
    this.begin(T_GLOW, x, y, z, 0, 0, 0, 0.55, 8 * s, 22 * s); this.col(7, 4, 1.4, 2.2, 0.6, 0.1, 1); S.fi = 0.06; S.fo = 1.4; this.add.add();
    // fireball rolling white-yellow -> orange
    for (let i = 0; i < 30; i++) {
      const th = Math.random() * 6.28, ph = Math.acos(rnd(-0.3, 1)), sp = rnd(2, 9) * s;
      this.begin(pick(T_FIRE), x + Math.sin(ph) * Math.cos(th) * s, gy + Math.cos(ph) * s, z + Math.sin(ph) * Math.sin(th) * s,
        Math.sin(ph) * Math.cos(th) * sp, Math.cos(ph) * sp + 2, Math.sin(ph) * Math.sin(th) * sp, rnd(0.7, 1.5), rnd(2, 3.5) * s, rnd(5, 8.5) * s);
      this.col(6, 5, 2.8, 2.2, 0.45, 0.04, 1); S.fi = 0.05; S.fo = 1.3; S.drag = 2.2; S.grav = -2.5; this.add.add();
    }
    // fire-lit smoke that darkens as it rises
    for (let i = 0; i < 26; i++) {
      const th = Math.random() * 6.28, sp = rnd(1, 6) * s;
      this.begin(pick(T_SMOKE), x + rnd(-1.5, 1.5) * s, gy + rnd(0, 2) * s, z + rnd(-1.5, 1.5) * s, Math.cos(th) * sp, rnd(3, 8) * s, Math.sin(th) * sp, rnd(2.6, 5), rnd(2.5, 4) * s, rnd(7, 11) * s);
      this.col(1.4, 0.55, 0.16, 0.07, 0.065, 0.06, 0.85); S.unlit = 0.7; S.fi = 0.06; S.fo = 0.9; S.drag = 1.3; S.grav = -1.2; this.alpha.add();
    }
    // fast embers
    for (let i = 0; i < 70; i++) {
      const th = Math.random() * 6.28, sp = rnd(8, 30) * s, up = rnd(0.2, 1.1);
      this.begin(pick(T_SPARK), x, gy, z, Math.cos(th) * sp * (1 - up * 0.4), up * sp * 0.9 + 4, Math.sin(th) * sp * (1 - up * 0.4), rnd(1, 2.5), rnd(0.18, 0.4) * s + 0.1, 0.04);
      this.col(8, 5, 1.8, 3, 0.6, 0.06, 1); S.grav = 16; S.drag = 0.3; S.bounce = 0.4; S.fi = 0.02; S.fo = 0.7; this.add.add();
    }
    // debris
    this.debris(p, 1.5, { count: 20 });
    // ground dust ring
    for (let i = 0; i < 16; i++) {
      const th = (i / 16) * 6.28 + rnd(-0.2, 0.2), sp = rnd(7, 14) * s;
      this.begin(pick(T_SMOKE), x, 0.5, z, Math.cos(th) * sp, rnd(0, 0.8), Math.sin(th) * sp, rnd(1.6, 2.8), 1.2 * s, rnd(4, 7) * s);
      this.col(0.6, 0.54, 0.46, 0.45, 0.42, 0.38, 0.5); S.drag = 2.2; S.fo = 1.2; this.alpha.add();
    }
    this.ground.addRing(x, z, radius * 1.7, this.game.time);
    this.ground.addScorch(x, z, radius * 1.1, this.game.time);
    // lingering smoke column
    for (const c of this.cols) if (!c.on) { c.on = true; c.x = x; c.y = gy; c.z = z; c.t = 0; c.dur = 16; c.acc = 0; c.accF = 0; c.s = s; break; }
  }

  private runColumn(c: Column, dt: number) {
    c.t += dt;
    if (c.t > c.dur) { c.on = false; return; }
    const f = 1 - c.t / c.dur, s = c.s;
    c.acc += dt * 9 * (0.3 + f);
    while (c.acc >= 1) {
      c.acc -= 1;
      this.begin(pick(T_SMOKE), c.x + rnd(-1.2, 1.2) * s, c.y + rnd(0, 1.5), c.z + rnd(-1.2, 1.2) * s, rnd(-0.8, 0.8) + 0.5, rnd(3.5, 6.5), rnd(-0.8, 0.8), rnd(4, 7.5), 1.8 * s, rnd(6, 9) * s);
      this.col(0.16, 0.15, 0.14, 0.3, 0.29, 0.28, 0.6); S.fi = 0.1; S.fo = 1.1; S.drag = 0.35; S.grav = -0.3; this.alpha.add();
    }
    if (c.t < 4) {
      c.accF += dt * 14 * (1 - c.t / 4);
      while (c.accF >= 1) {
        c.accF -= 1;
        this.begin(pick(T_FIRE), c.x + rnd(-1.5, 1.5) * s, c.y + rnd(0, 1), c.z + rnd(-1.5, 1.5) * s, rnd(-1, 1), rnd(3, 6), rnd(-1, 1), rnd(0.5, 1.0), rnd(1.2, 2) * s, 0.4);
        this.col(4.5, 2.6, 0.8, 2, 0.35, 0.03, 0.85); S.drag = 0.8; this.add.add();
      }
    }
  }
}
