/**
 * S14 — Thunderstorm lightning. While it rains, a near strike lands every
 * 8–25 s within 500 m of the player: a tall building top (preferred) or the
 * sea (otherwise open ground). The bolt is one preallocated non-indexed
 * ribbon mesh — a midpoint-displaced main channel plus four branches built
 * into a single draw — strobing through a 0.25 s two-flicker envelope. A
 * pooled DirectionalLight + PointLight flash the scene (and `gfx.wx.flash`
 * bumps the sky/hemi/fog for that frame, without touching Weather's own
 * distant bolt), sparks spray from the impact point, and a `thunder` bus
 * event is queued and emitted distance/343 s after the flash so the audio
 * lane hears the rumble after seeing the strike. Two draws, no per-frame
 * allocation. Cheat/QA hook: `(game as any).lightning.strikeNow()`.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const BOLT_LIFE = 0.25;
const MAX_DIST = 500;
const MIN_DIST = 40;
const MAIN_SEGS = 128; // 2^7 midpoint splits
const BRANCH_SEGS = 32; // 2^5
const BRANCHES = 4;
const SPARK_N = 400;
const MAX_VERTS = (MAIN_SEGS + BRANCHES * BRANCH_SEGS) * 6;

interface Target { x: number; y: number; z: number; kind: 'building' | 'sea' | 'ground' }
interface PendingThunder { t: number; distance: number; pos: THREE.Vector3 }

export class Lightning implements System {
  private bolt: THREE.Mesh;
  private boltMat: THREE.ShaderMaterial;
  private boltGeo: THREE.BufferGeometry;
  private pos = new Float32Array(MAX_VERTS * 3);
  private fadeAttr = new Float32Array(MAX_VERTS);

  private points: THREE.Points;
  private pGeo: THREE.BufferGeometry;
  private pPos = new Float32Array(SPARK_N * 3);
  private pCol = new Float32Array(SPARK_N * 3);
  private pDat = new Float32Array(SPARK_N * 3); // life fraction, size, twinkle
  private pVel = new Float32Array(SPARK_N * 3);
  private pLife = new Float32Array(SPARK_N);
  private pMaxLife = new Float32Array(SPARK_N);
  private pSize = new Float32Array(SPARK_N);
  private free = new Int32Array(SPARK_N);
  private freeTop = SPARK_N;
  private sparksAlive = 0;

  private flashLight = new THREE.DirectionalLight(0xcfe0ff, 0);
  private spotLight = new THREE.PointLight(0xbdd4ff, 0, 110, 1.8);

  private chanA = new Float32Array((MAIN_SEGS + 1) * 3);
  private chanB = new Float32Array((MAIN_SEGS + 1) * 3);
  private chanAlt = new Float32Array((MAIN_SEGS + 1) * 3);
  private brA = new Float32Array((BRANCH_SEGS + 1) * 3);
  private brB = new Float32Array((BRANCH_SEGS + 1) * 3);
  private brAlt = new Float32Array((BRANCH_SEGS + 1) * 3);

  private active = false;
  private age = 99;
  private target: Target = { x: 0, y: 0, z: 0, kind: 'ground' };
  private strikes = 0;
  private nextStrike = 6;
  private wasRaining = false;
  private announced = false;
  private thunderQ: PendingThunder[] = [];
  private tmpV = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).lightning = this;
    for (let i = 0; i < SPARK_N; i++) { this.free[i] = SPARK_N - 1 - i; this.pPos[i * 3 + 1] = -999; }
    for (let i = 0; i < MAX_VERTS; i++) this.pos[i * 3 + 1] = -999;

    this.boltGeo = new THREE.BufferGeometry();
    this.boltGeo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.boltGeo.setAttribute('aFade', new THREE.BufferAttribute(this.fadeAttr, 1).setUsage(THREE.DynamicDrawUsage));
    this.boltGeo.setDrawRange(0, 0);
    this.boltMat = new THREE.ShaderMaterial({
      uniforms: { uIntensity: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float aFade;
        varying float vFade;
        void main(){
          vFade = aFade;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uIntensity;
        varying float vFade;
        void main(){
          float a = uIntensity * vFade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vec3(2.1, 2.5, 4.2) * a, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    });
    this.bolt = new THREE.Mesh(this.boltGeo, this.boltMat);
    this.bolt.name = 'thunderstorm-lightning';
    this.bolt.frustumCulled = false;
    this.bolt.renderOrder = 9;
    this.bolt.visible = false;
    game.gfx.scene.add(this.bolt);

    this.pGeo = new THREE.BufferGeometry();
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setAttribute('aCol', new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setAttribute('aDat', new THREE.BufferAttribute(this.pDat, 3).setUsage(THREE.DynamicDrawUsage));
    const pMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aCol; attribute vec3 aDat;
        uniform float uPR;
        varying vec3 vA; varying vec3 vD;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vA = aCol; vD = aDat;
          gl_PointSize = clamp(aDat.y * uPR * 150.0 / max(1.0, -mv.z), 1.0, 26.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vA; varying vec3 vD;
        void main(){
          float life = vD.x;
          if (life < 0.02) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.15, d) * smoothstep(0.0, 0.15, life);
          float flick = vD.z > 0.5 ? 0.7 + 0.3 * sin(uTime * 23.0 + life * 47.0) : 1.0;
          gl_FragColor = vec4(vA * (0.4 + 1.9 * life) * flick * a, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.pGeo, pMat);
    this.points.name = 'thunderstorm-sparks';
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    this.points.visible = false;
    game.gfx.scene.add(this.points);

    game.gfx.scene.add(this.flashLight, this.flashLight.target);
    game.gfx.scene.add(this.spotLight);
  }

  debug() {
    const wx: any = (this.game as any).weather;
    return {
      raining: this.wasRaining, rain: +(wx?.cur?.rain ?? 0).toFixed(2), storm: +(wx?.cur?.storm ?? 0).toFixed(2),
      active: this.active, age: +this.age.toFixed(3), nextStrikeIn: +Math.max(0, this.nextStrike).toFixed(1),
      strikes: this.strikes, lastKind: this.target.kind,
      target: { x: +this.target.x.toFixed(1), y: +this.target.y.toFixed(1), z: +this.target.z.toFixed(1) },
      sparksAlive: this.sparksAlive, boltVisible: this.bolt.visible, pointsVisible: this.points.visible,
      dirLight: +this.flashLight.intensity.toFixed(2), spotLight: +this.spotLight.intensity.toFixed(1),
      flash: +this.game.gfx.wx.flash.toFixed(3), thunderQueued: this.thunderQ.length,
      tod: +this.game.gfx.timeOfDay.toFixed(2), draws: 2,
    };
  }

  /** Strike immediately, rain or not (cheat / QA / showreel). Returns false if a bolt is already live. */
  strikeNow(): boolean {
    if (this.active) return false;
    this.strike();
    return true;
  }

  private raining(): boolean {
    const wx: any = (this.game as any).weather;
    if (!wx?.cur) return false;
    return wx.cur.rain > 0.3 || wx.cur.storm > 0.15;
  }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private waterAt(x: number, z: number): number | null {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* dry */ }
    return null;
  }
  private inBuilding(x: number, z: number): boolean {
    for (const b of this.game.city.buildings)
      if (Math.abs(x - b.x) < b.w / 2 + 2 && Math.abs(z - b.z) < b.d / 2 + 2) return true;
    return false;
  }

  private pickTarget(out: Target) {
    const p = this.game.player.position;
    const roll = Math.random();
    if (roll < 0.5) {
      let best: { x: number; z: number; w: number; d: number; h: number } | null = null;
      let bestScore = -Infinity;
      for (const b of this.game.city.buildings) {
        if (b.h < 18) continue;
        const d = Math.hypot(b.x - p.x, b.z - p.z);
        if (d < MIN_DIST || d > MAX_DIST) continue;
        const score = b.h + (MAX_DIST - d) * 0.15 + Math.random() * 18;
        if (score > bestScore) { bestScore = score; best = b; }
      }
      if (best) {
        out.x = best.x + (Math.random() - 0.5) * Math.min(best.w, best.d) * 0.4;
        out.z = best.z + (Math.random() - 0.5) * Math.min(best.w, best.d) * 0.4;
        out.y = Math.max(best.h, this.heightAt(out.x, out.z) + 1) + 0.3; // Building.h is the absolute roof top
        out.kind = 'building';
        return;
      }
    }
    if (roll < 0.8) {
      for (let t = 0; t < 10; t++) {
        const a = Math.random() * Math.PI * 2, d = 60 + Math.random() * 420;
        const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
        const wl = this.waterAt(x, z);
        if (wl !== null) { out.x = x; out.z = z; out.y = wl + 0.2; out.kind = 'sea'; return; }
      }
    }
    for (let t = 0; t < 10; t++) {
      const a = Math.random() * Math.PI * 2, d = 45 + Math.random() * 435;
      const x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d;
      if (this.waterAt(x, z) !== null || this.inBuilding(x, z)) continue;
      out.x = x; out.z = z; out.y = this.heightAt(x, z) + 0.25; out.kind = 'ground';
      return;
    }
    out.x = p.x + 120; out.z = p.z; out.y = this.heightAt(out.x, out.z) + 0.25; out.kind = 'ground';
  }

  /** Midpoint-displace a straight channel into `dst` (segs+1 points), ping-ponging through `alt`. */
  private displace(src: Float32Array, dst: Float32Array, alt: Float32Array, segs: number, rough: number) {
    let n = 2;
    for (let step = 0; step < Math.log2(segs); step++) {
      alt[0] = src[0]; alt[1] = src[1]; alt[2] = src[2];
      let m = 1;
      for (let i = 0; i < n - 1; i++) {
        const ix = i * 3, jx = (i + 1) * 3;
        const dx = src[jx] - src[ix], dy = src[jx + 1] - src[ix + 1], dz = src[jx + 2] - src[ix + 2];
        const len = Math.hypot(dx, dy, dz) || 1;
        const jitter = len * rough;
        const mx = (src[ix] + src[jx]) / 2 + (Math.random() - 0.5) * 2 * jitter;
        const my = (src[ix + 1] + src[jx + 1]) / 2 + (Math.random() - 0.5) * 2 * jitter * 0.35;
        const mz = (src[ix + 2] + src[jx + 2]) / 2 + (Math.random() - 0.5) * 2 * jitter;
        alt[m * 3] = mx; alt[m * 3 + 1] = my; alt[m * 3 + 2] = mz; m++;
        alt[m * 3] = src[jx]; alt[m * 3 + 1] = src[jx + 1]; alt[m * 3 + 2] = src[jx + 2]; m++;
      }
      const swap = src; src = alt; alt = swap; n = m;
    }
    dst.set(src.subarray(0, (segs + 1) * 3));
  }

  private ribbon(pts: Float32Array, segs: number, width: number, baseFade: number, eye: THREE.Vector3, vertBase: number) {
    let v = vertBase;
    for (let s = 0; s < segs; s++) {
      const a = s * 3, b = (s + 1) * 3;
      let dx = pts[b] - pts[a], dy = pts[b + 1] - pts[a + 1], dz = pts[b + 2] - pts[a + 2];
      const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
      let tx = eye.x - pts[a], ty = eye.y - pts[a + 1], tz = eye.z - pts[a + 2];
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      let sx = dy * tz - dz * ty, sy = dz * tx - dx * tz, sz = dx * ty - dy * tx;
      let sl = Math.hypot(sx, sy, sz);
      if (sl < 0.001) { sx = dz; sy = 0; sz = -dx; sl = Math.hypot(sx, sy, sz); if (sl < 0.001) { sx = 1; sy = 0; sz = 0; sl = 1; } }
      sx /= sl; sy /= sl; sz /= sl;
      const w = (width * (1 - 0.45 * (s / segs))) * 0.5;
      const fade = baseFade * (1 - 0.35 * (s / segs));
      const p0x = pts[a] - sx * w, p0y = pts[a + 1] - sy * w, p0z = pts[a + 2] - sz * w;
      const p1x = pts[a] + sx * w, p1y = pts[a + 1] + sy * w, p1z = pts[a + 2] + sz * w;
      const p2x = pts[b] + sx * w, p2y = pts[b + 1] + sy * w, p2z = pts[b + 2] + sz * w;
      const p3x = pts[b] - sx * w, p3y = pts[b + 1] - sy * w, p3z = pts[b + 2] - sz * w;
      this.pos[v * 3] = p0x; this.pos[v * 3 + 1] = p0y; this.pos[v * 3 + 2] = p0z; this.fadeAttr[v++] = fade;
      this.pos[v * 3] = p1x; this.pos[v * 3 + 1] = p1y; this.pos[v * 3 + 2] = p1z; this.fadeAttr[v++] = fade;
      this.pos[v * 3] = p2x; this.pos[v * 3 + 1] = p2y; this.pos[v * 3 + 2] = p2z; this.fadeAttr[v++] = fade;
      this.pos[v * 3] = p0x; this.pos[v * 3 + 1] = p0y; this.pos[v * 3 + 2] = p0z; this.fadeAttr[v++] = fade;
      this.pos[v * 3] = p2x; this.pos[v * 3 + 1] = p2y; this.pos[v * 3 + 2] = p2z; this.fadeAttr[v++] = fade;
      this.pos[v * 3] = p3x; this.pos[v * 3 + 1] = p3y; this.pos[v * 3 + 2] = p3z; this.fadeAttr[v++] = fade;
    }
    return v;
  }

  private strike() {
    this.pickTarget(this.target);
    const t = this.target;
    const eye = this.game.gfx.camera.position;
    this.chanA[0] = t.x + (Math.random() - 0.5) * 80;
    this.chanA[1] = 390 + Math.random() * 60;
    this.chanA[2] = t.z + (Math.random() - 0.5) * 80;
    this.chanA[3] = t.x; this.chanA[4] = t.y; this.chanA[5] = t.z;
    this.displace(this.chanA, this.chanB, this.chanAlt, MAIN_SEGS, 0.18);
    let v = this.ribbon(this.chanB, MAIN_SEGS, 2.1, 1, eye, 0);
    for (let bI = 0; bI < BRANCHES; bI++) {
      const frac = 0.12 + (bI / BRANCHES) * 0.65 + Math.random() * 0.06;
      const idx = Math.min(MAIN_SEGS - 1, Math.max(1, Math.floor(frac * MAIN_SEGS))) * 3;
      const ang = Math.random() * Math.PI * 2;
      const reach = 45 + Math.random() * 75;
      this.brA[0] = this.chanB[idx]; this.brA[1] = this.chanB[idx + 1]; this.brA[2] = this.chanB[idx + 2];
      this.brA[3] = this.brA[0] + Math.cos(ang) * reach;
      this.brA[4] = Math.max(t.y + 4, this.brA[1] - (45 + Math.random() * 65));
      this.brA[5] = this.brA[2] + Math.sin(ang) * reach;
      this.displace(this.brA, this.brB, this.brAlt, BRANCH_SEGS, 0.28);
      v = this.ribbon(this.brB, BRANCH_SEGS, 1.1, 0.55, eye, v);
    }
    this.boltGeo.setDrawRange(0, v);
    (this.boltGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.boltGeo.getAttribute('aFade') as THREE.BufferAttribute).needsUpdate = true;

    this.active = true;
    this.age = 0;
    this.strikes++;
    this.bolt.visible = true;
    this.flashLight.position.set(t.x + 60, t.y + 320, t.z + 40);
    this.flashLight.target.position.set(t.x, t.y, t.z);
    this.spotLight.position.set(t.x, t.y + 2.5, t.z);

    const p = this.game.player.position;
    const distance = Math.hypot(t.x - p.x, t.y - p.y, t.z - p.z);
    this.thunderQ.push({ t: this.game.time + Math.min(4, distance / 343), distance, pos: this.tmpV.set(t.x, t.y, t.z).clone() });
    if (distance < 140) this.game.shake += 0.04 * (1 - distance / 140);
    for (let i = 0, n = 50 + Math.floor(Math.random() * 40); i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = 4 + Math.random() * 10;
      this.spawnSpark(t.x, t.y + 0.4, t.z, Math.cos(a) * sp, 2 + Math.random() * 9, Math.sin(a) * sp);
    }
    if (t.kind === 'sea') {
      try { (this.game as any).fx?.emit?.('waterSplash', this.tmpV, { speed: 14, intensity: 1 }); } catch { /* fx optional */ }
    }
    this.nextStrike = 8 + Math.random() * 17;
  }

  private allocSpark(): number {
    if (this.freeTop <= 0) return -1;
    return this.free[--this.freeTop];
  }
  private spawnSpark(x: number, y: number, z: number, vx: number, vy: number, vz: number) {
    const i = this.allocSpark();
    if (i < 0) return;
    const life = 0.35 + Math.random() * 0.45;
    this.pPos[i * 3] = x; this.pPos[i * 3 + 1] = y; this.pPos[i * 3 + 2] = z;
    this.pVel[i * 3] = vx; this.pVel[i * 3 + 1] = vy; this.pVel[i * 3 + 2] = vz;
    this.pLife[i] = life; this.pMaxLife[i] = life;
    this.pSize[i] = 1.6 + Math.random() * 1.8;
    const s = 1.4 + Math.random() * 0.9;
    this.pCol[i * 3] = s; this.pCol[i * 3 + 1] = s * 1.12; this.pCol[i * 3 + 2] = s * 1.5;
    this.pDat[i * 3] = 1; this.pDat[i * 3 + 1] = this.pSize[i]; this.pDat[i * 3 + 2] = Math.random() < 0.4 ? 1 : 0;
    this.sparksAlive++;
  }

  /** Two-flicker envelope over BOLT_LIFE: full, dip, second flash, decay. */
  private envelope(t: number): number {
    if (t <= 0) return 1;
    if (t < 0.04) return 1;
    if (t < 0.08) return 1 - 0.85 * ((t - 0.04) / 0.04);
    if (t < 0.12) return 0.15 + 0.8 * ((t - 0.08) / 0.04);
    if (t < BOLT_LIFE) return 0.95 * (1 - (t - 0.12) / (BOLT_LIFE - 0.12));
    return 0;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const rain = this.raining();
    if (rain && !this.wasRaining) {
      this.nextStrike = Math.min(this.nextStrike, 2 + Math.random() * 3);
      if (!this.announced) {
        this.announced = true;
        this.game.bus.emit('toast', { big: 'THUNDERSTORM', small: 'Lightning over the bay — the rumble follows the flash' });
      }
    }
    if (!rain && this.wasRaining) { this.announced = false; this.nextStrike = 6; }
    this.wasRaining = rain;

    if (rain && !this.active) {
      this.nextStrike -= dt;
      if (this.nextStrike <= 0) this.strike();
    }

    if (this.active) {
      this.age += dt;
      const env = this.envelope(this.age);
      if (this.age >= BOLT_LIFE || env <= 0) {
        this.active = false;
        this.bolt.visible = false;
        this.flashLight.intensity = 0;
        this.spotLight.intensity = 0;
        this.boltMat.uniforms.uIntensity.value = 0;
      } else {
        this.boltMat.uniforms.uIntensity.value = env;
        const prox = Math.max(0.35, 1 - Math.hypot(this.target.x - this.game.player.position.x, this.target.z - this.game.player.position.z) / MAX_DIST);
        const nightBoost = 1 + this.game.gfx.night * 0.9;
        this.flashLight.intensity = env * 4.6 * prox * nightBoost;
        this.spotLight.intensity = env * 900 * prox;
        if (this.game.gfx.wx.flash < env * 0.85) this.game.gfx.wx.flash = env * 0.85;
      }
    }

    // Sparks (only integrated while any are alive).
    if (this.sparksAlive > 0 || this.points.visible) {
      this.sparksAlive = 0;
      for (let i = 0; i < SPARK_N; i++) {
        if (this.pLife[i] <= 0) continue;
        this.sparksAlive++;
        this.pLife[i] -= dt;
        if (this.pLife[i] <= 0) {
          this.pPos[i * 3 + 1] = -999;
          this.pDat[i * 3] = 0;
          if (this.freeTop < SPARK_N) this.free[this.freeTop++] = i;
          continue;
        }
        this.pVel[i * 3 + 1] -= 14 * dt;
        this.pPos[i * 3] += this.pVel[i * 3] * dt;
        this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * dt;
        this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * dt;
        if (this.pPos[i * 3 + 1] < this.target.y - 1 && this.active === false) this.pPos[i * 3 + 1] = this.target.y - 1;
        this.pDat[i * 3] = this.pLife[i] / this.pMaxLife[i];
        this.pDat[i * 3 + 1] = this.pSize[i];
      }
      (this.pGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.pGeo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
      (this.pGeo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
      (this.points.material as THREE.ShaderMaterial).uniforms.uTime.value = this.game.time;
      (this.points.material as THREE.ShaderMaterial).uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
      this.points.visible = this.sparksAlive > 0;
    }

    for (let i = this.thunderQ.length - 1; i >= 0; i--) {
      const q = this.thunderQ[i];
      if (this.game.time >= q.t) {
        this.game.bus.emit('thunder', { distance: q.distance, position: q.pos });
        this.thunderQ.splice(i, 1);
      }
    }
  }
}
