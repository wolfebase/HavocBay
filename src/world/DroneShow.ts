/**
 * S1 — Drone light show over the bay. 600 instanced glowing drones morph every 12 s
 * (9 s hold + 3 s eased transition) between sphere / heart / star / wave / spinning ring /
 * "HAVOC BAY" text over the water south of the pier (260, 90, 760), 21:00–23:30.
 * One InstancedMesh draw, preallocated position + colour buffers, no per-frame allocation.
 * Skipped entirely (mesh hidden) when the player is > 600 m away or outside the window.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const N = 600;
const CX = 260, CY = 90, CZ = 760;
const START = 21, END = 23.5;
const PERIOD = 12, HOLD = 9, TRANS = PERIOD - HOLD;
const MAX_DIST = 600;

const NAMES = ['sphere', 'heart', 'star', 'wave', 'ring', 'text'] as const;
type FormName = (typeof NAMES)[number];
/** dominant hue per formation (HSL) */
const HUE: Record<FormName, number> = { sphere: 0.52, heart: 0.92, star: 0.12, wave: 0.58, ring: 0.0, text: 0.55 };

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class DroneShow implements System {
  private mesh: THREE.InstancedMesh;
  private mats = new THREE.Matrix4();
  private tmpColor = new THREE.Color();
  private forms: Float32Array[] = [];
  private from = new Float32Array(N * 3);
  private target = new Float32Array(N * 3);
  private phase = new Float32Array(N);
  private idx = 0;          // current formation index
  private nextIdx = 1;       // formation we are morphing towards
  private cycleT = 0;         // seconds into current PERIOD
  private lightSleep = false; // DroneShowLightSleep: freeze cycle + colours only, flight keeps going
  private lightClock = 0;     // awake-only clock for colour sync; resumes exactly where it froze
  private wasActive = false;
  private fade = 0;
  private announced = false;
  private formationChanges = 0; // audio hook: bumped whenever the held formation advances
  private rng = mulberry32(776);

  /** Show centre (CX, CZ); read-only for distance checks by DroneShowLightSleep. */
  readonly centre = { x: CX, z: CZ };

  /** Freeze only the pattern cycle and per-drone light sync; positions keep flying. */
  setLightSleep(on: boolean): void {
    if (this.lightSleep === on) return;
    this.lightSleep = on;
  }

  isLightSleeping(): boolean { return this.lightSleep; }

  constructor(private game: Game) {
    (game as any).droneShow = this;
    this.phase = new Float32Array(N);
    for (let i = 0; i < N; i++) this.phase[i] = this.rng() * Math.PI * 2;

    this.forms = [this.buildSphere(), this.buildHeart(), this.buildStar(), this.buildWave(), this.buildRing(), this.buildText()];
    this.from.set(this.forms[0]);
    this.target.set(this.forms[0]);

    const geo = new THREE.SphereGeometry(0.55, 6, 5);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    this.mesh = new THREE.InstancedMesh(geo, mat, N);
    this.mesh.name = 'drone-show';
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) this.mesh.setColorAt(i, this.tmpColor.setRGB(1, 1, 1));
    game.gfx.scene.add(this.mesh);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, formation: NAMES[this.idx], morphingTo: NAMES[this.nextIdx],
      transitioning: this.cycleT >= HOLD, formationChanges: this.formationChanges,
      drones: N, visible: this.mesh.visible, tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1), blend: this.blend(),
      holdLeft: +(PERIOD - this.cycleT).toFixed(1), fade: +this.fade.toFixed(2),
    };
  }

  private blend(): number {
    if (this.cycleT < HOLD) return 1;
    const k = Math.min(1, (this.cycleT - HOLD) / TRANS);
    return k * k * (3 - 2 * k); // smoothstep
  }

  private fill(pts: Float32Array, fn: (i: number, out: number[]) => void) {
    const o = [0, 0, 0];
    for (let i = 0; i < N; i++) { fn(i, o); pts[i * 3] = o[0]; pts[i * 3 + 1] = o[1]; pts[i * 3 + 2] = o[2]; }
  }

  private buildSphere(): Float32Array {
    const pts = new Float32Array(N * 3);
    // golden-spiral fibonacci sphere, radius 50–56 m, facing any angle (3D volume)
    const ga = Math.PI * (3 - Math.sqrt(5));
    this.fill(pts, (i, o) => {
      const y = 1 - (i / (N - 1)) * 2, r = Math.sqrt(Math.max(0, 1 - y * y)), a = ga * i;
      const rad = 52 + Math.sin(i * 12.9898) * 3.2;
      o[0] = Math.cos(a) * r * rad; o[1] = y * rad; o[2] = Math.sin(a) * r * rad;
    });
    return pts;
  }

  private buildHeart(): Float32Array {
    const pts = new Float32Array(N * 3);
    const rnd = mulberry32(11);
    let i = 0, guard = 0;
    // rejection sample inside the implicit heart (x^2+y^2-1)^3 - x^2*y^3 < 0
    while (i < N && guard++ < N * 40) {
      const x = (rnd() * 2 - 1) * 1.15, y = (rnd() * 2 - 1) * 1.15;
      const v = Math.pow(x * x + y * y - 1, 3) - x * x * Math.pow(y, 3);
      if (v >= 0) continue;
      pts[i * 3] = x * 46; pts[i * 3 + 1] = y * 42 + 2; pts[i * 3 + 2] = (rnd() - 0.5) * 6;
      i++;
    }
    for (; i < N; i++) { pts[i * 3] = (rnd() - 0.5) * 80; pts[i * 3 + 1] = (rnd() - 0.5) * 60; pts[i * 3 + 2] = 0; }
    return pts;
  }

  private buildStar(): Float32Array {
    const pts = new Float32Array(N * 3);
    // 5-point star polygon (outer 58, inner 24), rejection-sampled, ray-cast point-in-polygon
    const poly: [number, number][] = [];
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5, r = k % 2 ? 24 : 58;
      poly.push([Math.cos(a) * r, Math.sin(a) * r]);
    }
    const inside = (x: number, y: number) => {
      let c = false;
      for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
        const [xa, ya] = poly[a], [xb, yb] = poly[b];
        if ((ya > y) !== (yb > y) && x < ((xb - xa) * (y - ya)) / (yb - ya) + xa) c = !c;
      }
      return c;
    };
    const rnd = mulberry32(23);
    let i = 0, guard = 0;
    while (i < N && guard++ < N * 40) {
      const x = (rnd() * 2 - 1) * 58, y = (rnd() * 2 - 1) * 58;
      if (!inside(x, y)) continue;
      pts[i * 3] = x; pts[i * 3 + 1] = y; pts[i * 3 + 2] = (rnd() - 0.5) * 6;
      i++;
    }
    for (; i < N; i++) { pts[i * 3] = poly[i % 10][0]; pts[i * 3 + 1] = poly[i % 10][1]; pts[i * 3 + 2] = 0; }
    return pts;
  }

  private buildWave(): Float32Array {
    const pts = new Float32Array(N * 3);
    this.fill(pts, (i, o) => {
      const x = -125 + (i / (N - 1)) * 250;
      const layer = (i % 3) - 1; // three depth rows
      o[0] = x + Math.sin(i * 7.13) * 1.5;
      o[1] = Math.sin(x * 0.045 + 0.6) * 16 + Math.sin(x * 0.013) * 7 + layer * 2.2;
      o[2] = layer * 9 + Math.sin(i * 3.7) * 1.2;
    });
    return pts;
  }

  private buildRing(): Float32Array {
    const pts = new Float32Array(N * 3);
    this.fill(pts, (i, o) => {
      const a = (i / N) * Math.PI * 2, r = 52 + Math.sin(i * 5.3) * 2.5;
      o[0] = Math.cos(a) * r; o[1] = Math.sin(a) * r; o[2] = Math.sin(i * 2.9) * 4;
    });
    return pts;
  }

  private buildText(): Float32Array {
    const pts = new Float32Array(N * 3);
    const rnd = mulberry32(42);
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 96;
    const ctx = canvas.getContext('2d');
    const lit: [number, number][] = [];
    if (ctx) {
      ctx.clearRect(0, 0, 512, 96);
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 68px "Arial Black", Arial, sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('HAVOC BAY', 256, 50);
      const d = ctx.getImageData(0, 0, 512, 96).data;
      for (let y = 0; y < 96; y += 2) for (let x = 0; x < 512; x += 2)
        if (d[(y * 512 + x) * 4 + 3] > 128) lit.push([x, y]);
    }
    if (!lit.length) return this.buildWave(); // no 2d context: fall back, never crash
    const sx = 230 / 512, sy = 230 / 512;
    this.fill(pts, (i, o) => {
      const [x, y] = lit[Math.floor((i * lit.length) / N)]; // stride through lit pixels, cycling if needed
      o[0] = (x - 256) * sx + (rnd() - 0.5) * 1.4;
      o[1] = (48 - y) * sy + (rnd() - 0.5) * 1.4;
      o[2] = (rnd() - 0.5) * 4;
    });
    return pts;
  }

  update(dt: number) {
    const g = this.game, tod = g.gfx.timeOfDay, p = g.player.position;
    const inWindow = tod >= START && tod < END;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    if (!inWindow || dist > MAX_DIST) {
      if (this.wasActive) { this.wasActive = false; this.announced = false; this.cycleT = 0; this.lightSleep = false; this.lightClock = 0; this.fade = 0; this.mesh.visible = false; this.idx = 0; this.nextIdx = 1; this.from.set(this.forms[0]); this.target.set(this.forms[0]); }
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true; this.cycleT = 0; this.lightSleep = false; this.lightClock = 0; this.idx = 0; this.nextIdx = 1;
      this.from.set(this.forms[0]); this.target.set(this.forms[0]);
      if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'DRONE SHOW', small: '600 drones over the bay — formations every 12 s' }); }
    }
    this.fade = Math.min(1, this.fade + dt / 1.5);
    this.mesh.visible = true;
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = this.fade;

    // advance the 12 s cycle: snapshot current target at the start of a transition
    // Light sleep freezes this (and the colour clock below) but never the flight loop.
    if (!this.lightSleep) {
      this.lightClock += dt;
      const prevCycle = this.cycleT;
      this.cycleT += dt;
      if (this.cycleT >= PERIOD) {
        this.cycleT -= PERIOD;
        this.idx = this.nextIdx;
        this.formationChanges++;
        this.nextIdx = (this.idx + 1) % NAMES.length;
        this.from.set(this.target); // continue from wherever the morph actually is
      }
      if (prevCycle < HOLD && this.cycleT >= HOLD) {
        // transition just started: freeze 'from' at the held formation, load the next one
        this.from.set(this.forms[this.idx]);
        this.target.set(this.forms[this.nextIdx]);
      }
    }
    const e = this.blend();
    const name = (this.cycleT >= HOLD ? NAMES[this.nextIdx] : NAMES[this.idx]) as FormName;
    const hue = HUE[name];
    const mat = this.mesh;
    const spinFrom = this.idx === 4, spinTarget = (this.cycleT >= HOLD ? this.nextIdx : this.idx) === 4;
    const a = g.time * 0.45, sc = Math.cos(a), ss = Math.sin(a);
    for (let i = 0; i < N; i++) {
      let fx = this.from[i * 3], fz = this.from[i * 3 + 2];
      let tx = this.target[i * 3], tz = this.target[i * 3 + 2];
      if (spinFrom) { const ox = fx; fx = ox * sc + fz * ss; fz = -ox * ss + fz * sc; }
      if (spinTarget) { const ox = tx; tx = ox * sc + tz * ss; tz = -ox * ss + tz * sc; }
      let x = fx + (tx - fx) * e;
      let y = this.from[i * 3 + 1] + (this.target[i * 3 + 1] - this.from[i * 3 + 1]) * e;
      let z = fz + (tz - fz) * e;
      const ph = this.phase[i], t = g.time;
      x += Math.cos(t * 1.3 + ph * 1.7) * 0.4;
      y += Math.sin(t * 1.7 + ph) * 0.6;
      z += Math.sin(t * 1.1 + ph * 2.3) * 0.3;
      this.mats.makeTranslation(CX + x, CY + y, CZ + z);
      mat.setMatrixAt(i, this.mats);
      if (!this.lightSleep) {
        // colour sweep: hue drifts across the formation and over time, boosted above 1 for bloom
        // lightClock (not g.time) so waking resumes the exact frozen colour, no pop-in.
        const lt = this.lightClock;
        const h = hue + 0.10 * Math.sin(x * 0.03 + lt * 0.4 + ph * 0.3) + 0.06 * Math.sin(lt * 0.25 - x * 0.02);
        this.tmpColor.setHSL(((h % 1) + 1) % 1, 0.9, 0.58 + 0.12 * Math.sin(lt * 2.2 + ph)).multiplyScalar(1.7);
        mat.setColorAt(i, this.tmpColor);
      }
    }
    mat.instanceMatrix.needsUpdate = true;
    if (!this.lightSleep && mat.instanceColor) mat.instanceColor.needsUpdate = true;
  }
}
