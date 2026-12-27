/**
 * S126 — The North Marsh boardwalk. An 80 x 40 m timber boardwalk over a
 * reed marsh at (900, -650) in the east outskirts (ground / water from
 * city.heightAt / city.waterLevel): raised walkway with posts and rails,
 * 3 viewing hides, a research hut, a slow canal, reed beds, 18 instanced
 * herons and 2 researchers on dawn / midday / dusk routines.
 * DO: press E at a hide for a 3-minute birdwatching round (spot 3 herons
 * while they are still, 100-200 dollars), press E at the hut for a 5-minute
 * survey shift (6 reed plots in order, hold E 2 s each, 120-250 dollars),
 * and hold E for 3 s beside the rare ground nest (once per in-game day,
 * 75 dollars). Daytime and dusk only (06:00-20:00). Kit, herons and
 * researchers are 3 InstancedMesh / merged-mesh draws plus one active
 * marker ring; everything is skipped beyond 600 m.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const CX = 900, CZ = -650, MAX_DIST = 600;
const START = 6, END = 20;
const HERONS = 18;
const HIDES: [number, number][] = [[872, -662], [928, -662], [900, -638]];
const HUT: [number, number] = [860, -650];
const PLOTS: [number, number][] = [[868, -656], [884, -668], [900, -644], [916, -668], [932, -656], [892, -636]];
const ROSTER: [number, number][] = [[872, -660], [928, -660], [900, -636], [884, -666], [916, -666]];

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, rz = 0, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d); if (rz) g.rotateZ(rz); if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function cyl(rt: number, rb: number, h: number, seg: number, x: number, y: number, z: number, hex: number, rx = 0, rz = 0): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(rt, rb, h, seg); if (rx) g.rotateX(rx); if (rz) g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

/** Heron, +Z forward: body, long neck, head + beak, legs, tail fan. */
function heronGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 12, 9); body.scale(0.24, 0.20, 0.52); body.translate(0, 0.62, 0);
  p.push(tint(flat(body), 0xf2f0e8));
  const neck = new THREE.CylinderGeometry(0.045, 0.06, 0.72, 7); neck.rotateX(-0.55); neck.translate(0, 1.0, 0.38);
  p.push(tint(flat(neck), 0xe8e4d8));
  const head = new THREE.SphereGeometry(0.09, 9, 7); head.translate(0, 1.32, 0.56);
  p.push(tint(flat(head), 0xd8d0bc));
  const beak = new THREE.ConeGeometry(0.035, 0.34, 6); beak.rotateX(Math.PI / 2); beak.translate(0, 1.31, 0.74);
  p.push(tint(flat(beak), 0xe8a020));
  const tail = new THREE.BoxGeometry(0.22, 0.04, 0.34); tail.rotateX(0.25); tail.translate(0, 0.68, -0.55);
  p.push(tint(flat(tail), 0x8a8f98));
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.02, 0.02, 0.42, 5); leg.translate(s * 0.09, 0.21, 0.05);
    p.push(tint(flat(leg), 0x3a3a3a));
    const foot = new THREE.BoxGeometry(0.14, 0.03, 0.16); foot.translate(s * 0.09, 0.02, 0.1);
    p.push(tint(flat(foot), 0x4a4a4a));
  }
  return mergeGeometries(p, false)!;
}

/** Researcher, +Z forward: vest body, head, wide-brim hat, legs. */
function personGeometry(): THREE.BufferGeometry {
  const p: THREE.BufferGeometry[] = [];
  p.push(box(0.44, 0.72, 0.28, 0, 1.06, 0, 0xd86a1a));
  const head = new THREE.SphereGeometry(0.13, 10, 8); head.translate(0, 1.62, 0);
  p.push(tint(flat(head), 0xd9a878));
  p.push(cyl(0.24, 0.26, 0.05, 10, 0, 1.76, 0, 0x3a5a3a));
  p.push(cyl(0.12, 0.12, 0.1, 8, 0, 1.84, 0, 0x3a5a3a));
  for (const s of [-1, 1]) p.push(box(0.14, 0.72, 0.16, s * 0.12, 0.36, 0, 0x2e3a4a));
  return mergeGeometries(p, false)!;
}

export class Wetlands implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private kit!: THREE.Mesh;
  private herons!: THREE.InstancedMesh;
  private people!: THREE.InstancedMesh;
  private ring: THREE.Mesh;
  private hint: HTMLDivElement;
  private hx = new Float32Array(HERONS); private hz = new Float32Array(HERONS);
  private hyaw = new Float32Array(HERONS); private hphase = new Float32Array(HERONS);
  private hstate = new Uint8Array(HERONS); private htimer = new Float32Array(HERONS);
  private htx = new Float32Array(HERONS); private htz = new Float32Array(HERONS);
  private hspeed = new Float32Array(HERONS); private hstep = new Float32Array(HERONS);
  private px = new Float32Array(2); private pz = new Float32Array(2);
  private pyaw = new Float32Array(2); private pt = new Float32Array(2);
  private watching = false; private watchTime = 0; private watchIdx = 0;
  private watchTargets: number[] = [];
  private surveying = false; private surveyTime = 0; private surveyIdx = 0;
  private surveyOrder: number[] = []; private hold = 0;
  private nestActive = false; private nestClaimed = false; private nestDay = -1;
  private nestX = 0; private nestZ = 0; private nestHold = 0;
  private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).wetlands = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    const rng = mulberry32(126126);
    for (let i = 0; i < HERONS; i++) {
      this.hx[i] = 864 + rng() * 72; this.hz[i] = -670 + rng() * 36;
      this.htx[i] = this.hx[i]; this.htz[i] = this.hz[i];
      this.hyaw[i] = rng() * Math.PI * 2; this.hphase[i] = rng() * Math.PI * 2;
      this.htimer[i] = rng() * 3;
    }
    this.px[0] = HUT[0] + 1.5; this.pz[0] = HUT[1] + 1; this.px[1] = HIDES[0][0] + 1.5; this.pz[1] = HIDES[0][1] + 1;
    this.herons = new THREE.InstancedMesh(heronGeometry(), mats.std({vertexColors: true, roughness: 0.85 }), HERONS);
    this.herons.name = 'marsh-herons'; this.herons.frustumCulled = false; this.herons.visible = false;
    this.herons.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < HERONS; i++) { this.tmp.setHSL(0.08, 0.08, 0.82 + rng() * 0.16); this.herons.setColorAt(i, this.tmp); }
    if (this.herons.instanceColor) this.herons.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.herons);
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({vertexColors: true, roughness: 0.9 }), 2);
    this.people.name = 'marsh-researchers'; this.people.frustumCulled = false; this.people.visible = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.people);
    this.folk = dressPeople(this.people, 'worker', { trial: true, owner: this.people });
    this.buildKit();
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.15, 0.07, 8, 28).rotateX(Math.PI / 2),
      mats.basic({color: 0xffd23e, transparent: true, opacity: 0.95, depthWrite: false }));
    this.ring.name = 'marsh-target-ring'; this.ring.frustumCulled = false; this.ring.visible = false; this.ring.renderOrder = 5;
    game.gfx.scene.add(this.ring);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0;
  }
  private deckY(x: number): number { return this.ground(x, CZ) + 1.35; }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    const WOOD = 0x8a6a44, WOOD2 = 0x75572f, DARK = 0x4a3a26, CANVAS = 0x9aa88a;
    // Main spine deck, plank segments every 4 m with posts + rails.
    for (let x = 856; x < 944; x += 4) {
      const y0 = this.deckY(x), y1 = this.deckY(x + 4), ym = (y0 + y1) / 2;
      const slope = Math.atan2(y1 - y0, 4);
      p.push(box(4.1, 0.14, 2.3, x + 2, ym, CZ, WOOD, 0, slope));
      for (const dz of [-1.05, 1.05]) {
        const gy = this.ground(x + 2, CZ + dz);
        p.push(box(0.16, Math.max(0.3, ym - gy), 0.16, x + 2, (ym + gy) / 2, CZ + dz, DARK));
        p.push(cyl(0.045, 0.045, 0.75, 6, x + 2, ym + 0.62, CZ + dz, WOOD2));
      }
      p.push(box(4.1, 0.09, 0.12, x + 2, ym + 0.96, CZ - 1.05, WOOD2, 0, slope));
      p.push(box(4.1, 0.09, 0.12, x + 2, ym + 0.96, CZ + 1.05, WOOD2, 0, slope));
    }
    // Spurs north / south at two crossings.
    for (const sx of [884, 920]) {
      const dy = this.deckY(sx);
      for (const dz of [-12, 12]) {
        for (let k = 0; k < 3; k++) {
          const z = CZ + dz * (0.33 + k * 0.33);
          p.push(box(2.3, 0.14, 4.1, sx, dy, z, WOOD));
          const gy = this.ground(sx, z);
          p.push(box(0.16, Math.max(0.3, dy - gy), 0.16, sx - 1.05, (dy + gy) / 2, z, DARK));
          p.push(box(0.16, Math.max(0.3, dy - gy), 0.16, sx + 1.05, (dy + gy) / 2, z, DARK));
        }
      }
    }
    // Viewing hides: blind walls, pitched roof, dark slit facing the canal.
    for (const [hx, hz] of HIDES) {
      const gy = this.ground(hx, hz);
      p.push(box(2.6, 1.5, 2.0, hx, gy + 0.75, hz, CANVAS));
      p.push(box(2.9, 0.1, 2.3, hx, gy + 1.6, hz, DARK, 0, 0.35));
      p.push(box(2.9, 0.1, 2.3, hx, gy + 1.6, hz, DARK, 0, -0.35));
      p.push(box(2.2, 0.35, 0.06, hx, gy + 1.15, hz + 1.02, 0x111111));
      p.push(box(0.12, 1.5, 0.12, hx - 1.1, gy + 0.75, hz + 1.0, DARK));
      p.push(box(0.12, 1.5, 0.12, hx + 1.1, gy + 0.75, hz + 1.0, DARK));
      p.push(box(0.5, 0.5, 0.5, hx + 1.7, gy + 0.25, hz + 1.2, 0x6a5230)); // stool
    }
    // Research hut.
    const [hx, hz] = HUT; const hy = this.ground(hx, hz);
    p.push(box(5, 2.6, 4, hx, hy + 1.3, hz, 0xa89a7a));
    p.push(box(5.6, 0.14, 4.6, hx, hy + 2.7, hz, DARK, 0, 0.3));
    p.push(box(0.9, 2.0, 0.1, hx + 1.2, hy + 1.0, hz + 2.02, 0x5a4226)); // door
    p.push(box(1.2, 0.9, 0.08, hx - 1.2, hy + 1.5, hz + 2.02, 0x2a3a4a)); // window
    p.push(box(0.1, 2.2, 0.1, hx + 2.8, hy + 1.1, hz + 2.3, DARK));
    p.push(box(0.1, 2.2, 0.1, hx + 3.6, hy + 1.1, hz + 2.3, DARK));
    p.push(box(0.08, 0.08, 2.6, hx + 3.2, hy + 2.2, hz + 2.3, 0xffe9a0)); // lamp string bar
    p.push(cyl(0.07, 0.07, 0.28, 6, hx + 2.9, hy + 2.2, hz + 1.2, 0xffd23e));
    // Canal water strip.
    let wl: number | null = null;
    try { wl = this.game.city.waterLevel(CX, -658); } catch { /* fallback */ }
    const wy = wl !== null && Number.isFinite(wl) ? wl : this.ground(CX, -658) - 0.35;
    const water = new THREE.PlaneGeometry(80, 6.5); water.rotateX(-Math.PI / 2); water.translate(CX, wy + 0.02, -658);
    p.push(tint(flat(water), 0x2e6a7a));
    // Reed beds: tapered stems + cattail tips, clustered in marsh patches.
    const rng = mulberry32(99);
    const patches: [number, number, number][] = [[868, -660, 5], [892, -668, 6], [908, -656, 5], [932, -664, 5], [876, -640, 4], [920, -638, 4], [900, -670, 5]];
    for (const [px, pz, r] of patches) {
      const gy = this.ground(px, pz);
      for (let i = 0; i < 26; i++) {
        const a = rng() * Math.PI * 2, d = Math.sqrt(rng()) * r;
        const rx = px + Math.cos(a) * d, rz = pz + Math.sin(a) * d * 0.6;
        const h = 1.2 + rng() * 1.1, lean = (rng() - 0.5) * 0.22;
        p.push(cyl(0.03, 0.07, h, 5, rx, this.ground(rx, rz) + h / 2, rz, rng() < 0.5 ? 0x5a7a34 : 0x7a8a44, 0, lean));
        if (rng() < 0.3) p.push(cyl(0.06, 0.06, 0.28, 6, rx + Math.sin(lean) * h * 0.5, this.ground(rx, rz) + h - 0.15, rz, 0x6a4a22));
      }
    }
    this.kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'marsh-boardwalk-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, visible: this.kit.visible, herons: HERONS, watching: this.watching,
      watchIdx: this.watchIdx, surveying: this.surveying, surveyIdx: this.surveyIdx,
      nest: this.nestActive && !this.nestClaimed, nestClaimed: this.nestClaimed,
      tod: +this.game.gfx.timeOfDay.toFixed(2), dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
    };
  }

  /** Test hook: start a birdwatching round immediately. */
  startWatch(): boolean {
    if (this.watching) return false;
    this.beginWatch(); return this.watching;
  }

  private pickTargets(): number[] {
    const pool: number[] = [];
    for (let i = 0; i < HERONS; i++) pool.push(i);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    return pool.slice(0, 3);
  }
  private beginWatch() {
    this.watching = true; this.watchTime = 180; this.watchIdx = 0; this.watchTargets = this.pickTargets();
    this.game.bus.emit('toast', { big: 'BIRDWATCHING', small: 'Press E when the ringed heron is still - spot all 3' });
  }
  private endWatch(pay: boolean) {
    this.watching = false; this.watchTargets = [];
    if (pay) {
      const amt = 100 + Math.floor(Math.random() * 101);
      this.game.bus.emit('cash', { amount: amt, reason: 'birdwatching round' });
      this.game.bus.emit('toast', { big: 'THREE SPOTTED!', small: `+${amt} dollars - the marsh approves` });
    }
  }
  private beginSurvey() {
    this.surveying = true; this.surveyTime = 300; this.surveyIdx = 0; this.hold = 0;
    this.surveyOrder = [0, 1, 2, 3, 4, 5];
    for (let i = this.surveyOrder.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.surveyOrder[i], this.surveyOrder[j]] = [this.surveyOrder[j], this.surveyOrder[i]]; }
    this.game.bus.emit('toast', { big: 'SURVEY SHIFT', small: 'Visit the 6 marked reed plots in order - hold E 2 s at each' });
  }
  private endSurvey(pay: boolean) {
    this.surveying = false; this.hold = 0;
    if (pay) {
      const amt = 120 + Math.floor(Math.random() * 131);
      this.game.bus.emit('cash', { amount: amt, reason: 'marsh survey shift' });
      this.game.bus.emit('toast', { big: 'SURVEY DONE', small: `+${amt} dollars - the reed plots are mapped` });
    }
  }
  private spawnNest() {
    this.nestX = 866 + Math.random() * 68; this.nestZ = -668 + Math.random() * 32;
    this.nestActive = true; this.nestClaimed = false; this.nestHold = 0;
    this.game.bus.emit('toast', { big: 'A GROUND NEST!', small: 'A rare nest blips once today - hold E 3 s beside it' });
  }

  private placeHeron(i: number, dt: number) {
    const gy = this.ground(this.hx[i], this.hz[i]);
    const waterish = Math.abs(this.hz[i] + 658) < 3.5;
    const bob = this.hstate[i] === 0 ? Math.sin(this.game.time * 1.2 + this.hphase[i]) * 0.03 : 0;
    let pitch = 0;
    if (this.hstate[i] === 2) pitch = -0.55 * Math.sin(Math.min(1, this.htimer[i] / 0.6) * Math.PI);
    this.euler.set(pitch, this.hyaw[i], 0, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.hx[i], Math.max(gy, waterish ? gy - 0.12 : gy) + 0.02 + bob, this.hz[i]);
    this.scl.setScalar(1);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.herons.setMatrixAt(i, this.mat);
    void dt;
  }
  private steerHeron(i: number, dt: number, speed: number) {
    const dx = this.htx[i] - this.hx[i], dz = this.htz[i] - this.hz[i], d = Math.hypot(dx, dz);
    if (d < 0.35) return true;
    const step = Math.min(d, speed * dt);
    this.hx[i] += (dx / d) * step; this.hz[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - this.hyaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.hyaw[i] += dy * Math.min(1, 5 * dt);
    return false;
  }
  private updateHerons(dt: number, inHours: boolean) {
    for (let i = 0; i < HERONS; i++) {
      const ox = this.hx[i], oz = this.hz[i];
      if (!inHours) { this.hstate[i] = 0; }
      else {
        this.htimer[i] -= dt;
        if (this.hstate[i] === 0) {
          if (this.htimer[i] <= 0) {
            const r = Math.random();
            if (r < 0.55) {
              const a = Math.random() * Math.PI * 2, d = 3 + Math.random() * 9;
              this.htx[i] = THREE.MathUtils.clamp(this.hx[i] + Math.cos(a) * d, 862, 938);
              this.htz[i] = THREE.MathUtils.clamp(this.hz[i] + Math.sin(a) * d, -672, -628);
              this.hstate[i] = 1; this.hstep[i] = 0.45;
            } else if (r < 0.8) { this.hstate[i] = 2; this.htimer[i] = 1.1; }
            else { this.hstate[i] = 3; this.htimer[i] = 2 + Math.random() * 2; }
          }
        } else if (this.hstate[i] === 1) {
          this.hstep[i] -= dt;
          if (this.hstep[i] <= 0) { this.hstate[i] = 0; this.htimer[i] = 1.5 + Math.random() * 4; }
          else if (this.steerHeron(i, dt, 0.55 + this.hphase[i] * 0.02)) { this.hstate[i] = 0; this.htimer[i] = 2 + Math.random() * 3; }
        } else if (this.htimer[i] <= 0) { this.hstate[i] = 0; this.htimer[i] = 1.5 + Math.random() * 4; }
      }
      this.hspeed[i] = this.hspeed[i] * 0.9 + (Math.hypot(this.hx[i] - ox, this.hz[i] - oz) / Math.max(dt, 0.001)) * 0.1;
      this.placeHeron(i, dt);
    }
    this.herons.instanceMatrix.needsUpdate = true;
  }
  private updatePeople(dt: number, tod: number) {
    const spots: [number, number][] = tod >= 6 && tod < 10 ? HIDES.map(h => [h[0] + 1.6, h[1] + 1.2])
      : tod >= 10 && tod < 15 ? [[HUT[0] + 1.5, HUT[1] + 1.2], [HUT[0] - 1.5, HUT[1] + 1.2]]
      : tod >= 15 && tod < 20 ? ROSTER : [[HUT[0] + 1.5, HUT[1] + 1.2], [HUT[0] - 1.5, HUT[1] + 1.2]];
    for (let i = 0; i < 2; i++) {
      this.pt[i] -= dt;
      if (this.pt[i] <= 0) this.pt[i] = 6 + Math.random() * 8;
      // Walk toward a slowly rotating routine point derived from spots.
      const target = spots[i % spots.length];
      const dx = target[0] - this.px[i], dz = target[1] - this.pz[i], d = Math.hypot(dx, dz);
      if (d > 0.4 && this.pt[i] > 2) {
        const step = Math.min(d, 1.15 * dt);
        this.px[i] += (dx / d) * step; this.pz[i] += (dz / d) * step;
        this.pyaw[i] = Math.atan2(dx, dz);
      }
      this.euler.set(0, this.pyaw[i], 0);
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.px[i], this.ground(this.px[i], this.pz[i]), this.pz[i]);
      this.scl.setScalar(1);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const visible = dist <= MAX_DIST;
    this.kit.visible = this.herons.visible = this.people.visible = visible;
    if (!visible) {
      this.wasActive = false; this.ring.visible = false; this.hint.style.opacity = '0';
      if (this.watching) this.endWatch(false);
      if (this.surveying) this.endSurvey(false);
      return;
    }
    const inHours = tod >= START && tod < END;
    this.wasActive = inHours;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE NORTH MARSH', small: 'Press E at a hide to birdwatch, or at the hut for a survey shift' }); }

    // Nest: once per in-game day (24 h = 1440 real s at default timeScale).
    const day = Math.floor(g.time / 1440);
    if (day !== this.nestDay) { this.nestDay = day; this.nestActive = false; this.nestClaimed = false; this.spawnNest(); }
    if (this.nestActive && !this.nestClaimed && inHours) g.frameBlips.push({ x: this.nestX, z: this.nestZ, color: '#ffd23e', size: 2 });

    this.updateHerons(dt, inHours);
    this.updatePeople(dt, tod);

    // ---- Interactions (on foot only) ----
    const onFoot = !g.player.vehicle;
    let nearHide = -1, nearD = 4;
    if (onFoot) for (let i = 0; i < HIDES.length; i++) {
      const d = Math.hypot(p.x - HIDES[i][0], p.z - HIDES[i][1]);
      if (d < nearD) { nearD = d; nearHide = i; }
    }
    const nearHut = onFoot && Math.hypot(p.x - HUT[0], p.z - HUT[1]) < 4;
    let action = '';
    if (this.watching) {
      const ti = this.watchTargets[this.watchIdx];
      const still = ti !== undefined && this.hstate[ti] === 0 && this.hspeed[ti] < 0.12;
      action = ti === undefined ? 'Birdwatching round over' : still ? `E - SPOT HERON ${this.watchIdx + 1}/3! It is still` : `Heron ${this.watchIdx + 1}/3 - wait until it pauses... (${Math.ceil(this.watchTime)}s)`;
      this.watchTime -= dt;
      if (this.watchTime <= 0) this.endWatch(false);
      if (g.input.pressed('KeyE') && onFoot) {
        if (still) {
          this.watchIdx++;
          if (this.watchIdx >= 3) this.endWatch(true); else g.bus.emit('toast', { big: 'SPOTTED!', small: `${this.watchIdx}/3 herons logged - next one` });
        } else if (ti !== undefined) {
          this.endWatch(false);
          g.bus.emit('toast', { big: 'IT MOVED!', small: 'The heron stepped - the round resets' });
        }
      }
    } else if (this.surveying) {
      const plot = PLOTS[this.surveyOrder[this.surveyIdx]];
      const nearPlot = onFoot && Math.hypot(p.x - plot[0], p.z - plot[1]) < 3;
      if (nearPlot) {
        this.hold += dt;
        action = `HOLD E - Surveying reed plot ${this.surveyIdx + 1}/6 - ${this.hold.toFixed(1)}/2.0s`;
        if (this.hold >= 2) {
          this.hold = 0; this.surveyIdx++;
          if (this.surveyIdx >= 6) this.endSurvey(true);
          else g.bus.emit('toast', { big: 'PLOT LOGGED', small: `${this.surveyIdx}/6 plots surveyed` });
        }
      } else { this.hold = Math.max(0, this.hold - dt * 2); action = `Survey ${this.surveyIdx + 1}/6 - go to the marked reed plot (${Math.ceil(this.surveyTime)}s)`; }
      this.surveyTime -= dt;
      if (this.surveyTime <= 0 && this.surveying) this.endSurvey(false);
    } else if (this.nestActive && !this.nestClaimed && inHours && onFoot && Math.hypot(p.x - this.nestX, p.z - this.nestZ) < 3) {
      this.nestHold += dt;
      action = `HOLD E - Leave the nest undisturbed - ${this.nestHold.toFixed(1)}/3.0s`;
      if (this.nestHold >= 3) {
        this.nestClaimed = true;
        g.bus.emit('cash', { amount: 75, reason: 'ground nest left undisturbed' });
        g.bus.emit('toast', { big: 'NEST LEFT IN PEACE', small: '+75 dollars - the marsh keeps its secrets' });
      }
    } else if (nearHide >= 0 && inHours) {
      action = 'E - Birdwatching round - 3 herons';
      if (g.input.pressed('KeyE')) this.beginWatch();
    } else if (nearHut && inHours) {
      action = 'E - Survey shift - 6 reed plots';
      if (g.input.pressed('KeyE')) this.beginSurvey();
    }
    if (!this.watching && !this.surveying && !(this.nestActive && !this.nestClaimed)) this.nestHold = Math.max(0, this.nestHold - dt * 2);
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';

    // Active marker ring: watch target / survey plot / nest.
    let ringPos: { x: number; y: number; z: number } | null = null;
    if (this.watching && this.watchTargets[this.watchIdx] !== undefined) {
      const ti = this.watchTargets[this.watchIdx];
      ringPos = { x: this.hx[ti], y: this.ground(this.hx[ti], this.hz[ti]) + 1.7 + Math.sin(g.time * 3) * 0.1, z: this.hz[ti] };
    } else if (this.surveying) {
      const plot = PLOTS[this.surveyOrder[this.surveyIdx]];
      ringPos = { x: plot[0], y: this.ground(plot[0], plot[1]) + 0.35, z: plot[1] };
    } else if (this.nestActive && !this.nestClaimed) {
      ringPos = { x: this.nestX, y: this.ground(this.nestX, this.nestZ) + 0.35, z: this.nestZ };
    }
    if (ringPos) {
      this.ring.visible = true;
      this.ring.position.set(ringPos.x, ringPos.y, ringPos.z);
      this.ring.scale.setScalar(1 + Math.sin(g.time * 4) * 0.08);
      if (this.watching && this.watchTargets[this.watchIdx] !== undefined) this.position.set(ringPos.x, ringPos.y, ringPos.z);
      else this.position.set(CX, this.ground(CX, CZ) + 1.5, CZ);
    } else {
      this.ring.visible = false;
      this.position.set(CX, this.ground(CX, CZ) + 1.5, CZ);
    }
  }
}
