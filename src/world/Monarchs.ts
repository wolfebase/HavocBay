/**
 * The Tidewater Monarchs — a spring migration over the east hill.
 * Four flocks of 60 monarchs (one InstancedMesh, 240 total) ride lissajous
 * paths over the ridge around (1080, -480), riding the thermals up and down
 * between 8 and 24 m above the ground. Each flock has its own drift speed,
 * wing-flap phase and colour tint. A merged kit of milkweed posts, a viewing
 * sign and a low fence marks the release meadow at (972, -389).
 * DO: press E at a milkweed post (on foot, 5 dollars) to release a tagged
 * monarch that circles the player for 2 minutes; three releases in a day pay
 * a 25 dollar migration bonus. Daytime only (08:00-19:00). Two draw calls
 * total, all animation skipped when the camera is > 750 m away.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N = 240, FLOCKS = 4, PER = N / FLOCKS;
const CX = 1080, CZ = -480, MAX_DIST = 750;
const START = 8, END = 19;
const RELEASE_COST = 5, BONUS_PAY = 25, FOLLOW_SECS = 120;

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
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); g.translate(x, y, z); return tint(flat(g), hex);
}

/** Monarch, +Z forward: slim body, head, and two broad wings swept back. */
function butterflyGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.03, 0.03, 0.42, 6); body.rotateX(Math.PI / 2); body.translate(0, 0.05, 0);
  parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.05, 7, 6); head.translate(0, 0.06, 0.23);
  parts.push(tint(flat(head), 0xffffff));
  for (const s of [-1, 1]) {
    const wing = new THREE.BoxGeometry(0.62, 0.012, 0.5);
    wing.rotateY(s * 0.55); wing.translate(s * 0.32, 0.07, -0.08);
    parts.push(tint(flat(wing), 0xffffff));
    const tip = new THREE.BoxGeometry(0.2, 0.012, 0.22);
    tip.rotateY(s * 0.95); tip.translate(s * 0.55, 0.07, -0.34);
    parts.push(tint(flat(tip), 0xffffff));
  }
  return mergeGeometries(parts, false)!;
}

const POSTS: [number, number][] = [[972, -389], [985, -402], [959, -376], [972, -404], [988, -388], [956, -394]];

export class Monarchs implements System {
  /** Lead monarch position — the showreel --follow target. */
  readonly position = new THREE.Vector3(CX, 20, CZ);
  private flies!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private hint: HTMLDivElement;
  private fPhase = new Float32Array(FLOCKS); private fSpeed = new Float32Array(FLOCKS);
  private fRx = new Float32Array(FLOCKS); private fRz = new Float32Array(FLOCKS);
  private fAx = new Float32Array(FLOCKS); private fAz = new Float32Array(FLOCKS);
  private offX = new Float32Array(N); private offZ = new Float32Array(N);
  private offH = new Float32Array(N); private phase = new Float32Array(N); private yaw0 = new Float32Array(N);
  private followIdx = -1; private followUntil = 0; private releasesToday = 0; private bonusGiven = false;
  private lastDayKey = -1; private wasActive = false; private announced = false; private releaseCd = 0;
  private ax = new Float32Array(FLOCKS); private ay = new Float32Array(FLOCKS); private az = new Float32Array(FLOCKS);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private placePos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).monarchs = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(11151151);
    for (let f = 0; f < FLOCKS; f++) {
      this.fPhase[f] = rng() * Math.PI * 2; this.fSpeed[f] = 0.055 + rng() * 0.045;
      this.fRx[f] = 110 + rng() * 70; this.fRz[f] = 80 + rng() * 60;
      this.fAx[f] = 0.6 + rng() * 0.7; this.fAz[f] = 0.45 + rng() * 0.6;
    }
    for (let i = 0; i < N; i++) {
      const a = rng() * Math.PI * 2, r = 6 + rng() * 26;
      this.offX[i] = Math.cos(a) * r; this.offZ[i] = Math.sin(a) * r * 0.7;
      this.offH[i] = (rng() - 0.5) * 7; this.phase[i] = rng() * Math.PI * 2; this.yaw0[i] = rng() * Math.PI * 2;
    }
    this.flies = new THREE.InstancedMesh(butterflyGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide }), N);
    this.flies.name = 'tidewater-monarchs'; this.flies.frustumCulled = false; this.flies.visible = false;
    this.flies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      // Orange monarchs with a few paler and deeper individuals per flock.
      this.tmp.setHSL(0.07 + (i % PER) * 0.0004, 0.82 + rng() * 0.14, 0.48 + rng() * 0.16);
      this.flies.setColorAt(i, this.tmp);
    }
    if (this.flies.instanceColor) this.flies.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.flies);
    this.buildKit();
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, visible: this.flies.visible,
      flies: N, flocks: FLOCKS,
      following: this.followIdx >= 0 && this.game.time < this.followUntil,
      releasesToday: this.releasesToday,
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
      lead: [Math.round(this.position.x), Math.round(this.position.y), Math.round(this.position.z)],
    };
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }

  /** Flock anchor for flock f at time t — shared by the lead and every member. */
  private anchor(f: number, t: number, out: THREE.Vector3): THREE.Vector3 {
    const ph = this.fPhase[f] + t * this.fSpeed[f];
    const x = CX + Math.sin(ph * this.fAx[f]) * this.fRx[f] + Math.sin(ph * 2.3 + 1.7) * 18;
    const z = CZ + Math.cos(ph * this.fAz[f]) * this.fRz[f] + Math.sin(ph * 1.7 + 0.6) * 14;
    out.set(x, this.groundY(x, z) + 13 + Math.sin(ph * 1.4 + f) * 6, z);
    return out;
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const rng = mulberry32(777);
    for (const [px, pz] of POSTS) {
      const gy = this.groundY(px, pz);
      const post = new THREE.CylinderGeometry(0.09, 0.11, 1.15, 7); post.translate(px, gy + 0.57, pz);
      parts.push(tint(flat(post), 0x7a5230));
      const cap = new THREE.CylinderGeometry(0.34, 0.34, 0.1, 10); cap.translate(px, gy + 1.18, pz);
      parts.push(tint(flat(cap), 0xffb13e));
      for (let k = 0; k < 5; k++) {
        const a = rng() * Math.PI * 2, r = 0.5 + rng() * 0.8;
        const leaf = new THREE.SphereGeometry(0.32, 8, 6); leaf.scale(1, 0.45, 1);
        leaf.translate(px + Math.cos(a) * r, gy + 0.3 + rng() * 0.5, pz + Math.sin(a) * r);
        parts.push(tint(flat(leaf), k % 2 ? 0x4a9a3a : 0x6ab84a));
      }
      const bloom = new THREE.SphereGeometry(0.13, 7, 6); bloom.translate(px + 0.3, gy + 0.85, pz - 0.25);
      parts.push(tint(flat(bloom), 0xff7ad9));
    }
    // Viewing sign facing the meadow.
    const sx = 972, sz = -382, gy = this.groundY(sx, sz);
    const legL = new THREE.BoxGeometry(0.12, 1.1, 0.12); legL.translate(sx - 0.7, gy + 0.55, sz);
    const legR = new THREE.BoxGeometry(0.12, 1.1, 0.12); legR.translate(sx + 0.7, gy + 0.55, sz);
    parts.push(tint(flat(legL), 0x6a4526), tint(flat(legR), 0x6a4526));
    parts.push(box(2.0, 0.9, 0.1, sx, gy + 1.55, sz, 0xf2e2b8));
    parts.push(box(1.7, 0.14, 0.12, sx, gy + 1.85, sz, 0xe2572b));
    parts.push(box(1.7, 0.14, 0.12, sx, gy + 1.35, sz, 0x2b8ae2));
    // Low fence arc around the meadow.
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 1.4 - 0.2, fx = 972 + Math.cos(a) * 14, fz = -389 + Math.sin(a) * 14;
      const rail = new THREE.BoxGeometry(0.1, 0.08, 3.2); rail.rotateY(-a); rail.translate(fx, this.groundY(fx, fz) + 0.55, fz);
      parts.push(tint(flat(rail), 0x8a6a42));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'monarch-meadow-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  private place(idx: number, x: number, y: number, z: number, pitch: number, yaw: number, roll: number, s: number) {
    this.euler.set(pitch, yaw, roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.placePos.set(x, y, z);
    this.scl.setScalar(s);
    this.mat.compose(this.placePos, this.quat, this.scl);
    this.flies.setMatrixAt(idx, this.mat);
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    this.releaseCd = Math.max(0, this.releaseCd - dt);
    const dayKey = Math.floor(t / 86400);
    if (dayKey !== this.lastDayKey) { this.lastDayKey = dayKey; this.releasesToday = 0; this.bonusGiven = false; }
    // Always keep the lead position fresh (cheap trig only) so --follow works.
    const lead = this.anchor(0, t, this.placePos);
    this.position.copy(lead);
    if (this.followIdx >= 0 && t >= this.followUntil) this.followIdx = -1;
    const cam = g.gfx.camera.position;
    const day = g.gfx.timeOfDay >= START && g.gfx.timeOfDay < END;
    const visible = day && Math.hypot(cam.x - CX, cam.z - CZ) <= MAX_DIST;
    this.flies.visible = this.kit.visible = visible;
    if (!visible) { this.wasActive = false; this.hint.style.opacity = '0'; return; }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'MONARCH MIGRATION', small: 'Press E at a milkweed post to release a tagged monarch' }); }
    }
    // E interaction at a milkweed post, on foot.
    let postNear = false;
    if (!g.player.vehicle) for (const [px, pz] of POSTS) {
      if (Math.hypot(p.x - px, p.z - pz) <= 6) { postNear = true; break; }
    }
    const action = postNear ? `E — Release a tagged monarch · ${RELEASE_COST} dollars` : '';
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && postNear && this.releaseCd <= 0) {
      this.releaseCd = 1;
      if (g.player.cash < RELEASE_COST) g.bus.emit('toast', { big: 'NO SEED MONEY', small: `Releasing a monarch costs ${RELEASE_COST} dollars` });
      else {
        g.bus.emit('cash', { amount: -RELEASE_COST, reason: 'monarch release' });
        this.releasesToday++;
        // Release the lead monarch of flock 2 (a mid-swarm bird) as the follower.
        this.followIdx = 2 * PER; this.followUntil = t + FOLLOW_SECS;
        g.bus.emit('toast', { big: 'RELEASED!', small: 'A tagged monarch circles you for 2 minutes' });
        if (this.releasesToday >= 3 && !this.bonusGiven) {
          this.bonusGiven = true;
          g.bus.emit('cash', { amount: BONUS_PAY, reason: 'migration bonus' });
          g.bus.emit('toast', { big: 'MIGRATION BONUS', small: `+${BONUS_PAY} dollars — three releases today` });
        }
      }
    }
    // Flock anchors (4 ground samples), then every butterfly rides its own offset.
    for (let f = 0; f < FLOCKS; f++) { const a = this.anchor(f, t, this.placePos); this.ax[f] = a.x; this.ay[f] = a.y; this.az[f] = a.z; }
    for (let i = 0; i < N; i++) {
      const f = Math.floor(i / PER);
      if (i === this.followIdx) {
        // Circle the player overhead, banking into the turn.
        const circ = t * 1.1 + this.phase[i];
        this.place(i, p.x + Math.cos(circ) * 3.2, p.y + 2.3 + Math.sin(t * 2.2) * 0.4, p.z + Math.sin(circ) * 3.2, 0.1, -circ, Math.sin(t * 18 + this.phase[i]) * 0.9, 1.15);
        continue;
      }
      const flap = Math.sin(t * 11 + this.phase[i]);
      const sway = Math.sin(t * 0.9 + this.phase[i] * 1.7);
      const x = this.ax[f] + this.offX[i] + Math.sin(t * 0.5 + this.phase[i]) * 3;
      const z = this.az[f] + this.offZ[i] + Math.cos(t * 0.4 + this.phase[i]) * 3;
      const y = this.ay[f] + this.offH[i] + Math.sin(t * 1.3 + this.phase[i]) * 1.1 + flap * 0.12;
      const yaw = this.yaw0[i] + sway * 0.8 + t * this.fSpeed[f] * 2;
      this.place(i, x, y, z, Math.sin(t * 1.1 + this.phase[i]) * 0.35, yaw, flap * 0.85, 1);
    }
    this.flies.instanceMatrix.needsUpdate = true;
  }
}
