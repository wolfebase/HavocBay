/**
 * S104 — The harbour seals. 14 harbour seals (12 adults, 2 pups) haul out on
 * 3 mooring buoys and a flat rock in the open water at (450, 725).
 * Daytime they flop between buoys, barrel-roll and dive for fish; at night
 * they bed down on the sandbar. Use the prompt near a seal with 5 dollars of fish:
 * it flips for you and follows within 4 m for 2 minutes, and using the prompt again
 * makes it dive and resurface for 10 dollars. A separated pup (blip, every
 * ~20 min) can be guided home by holding the prompt for 3 s for 75 dollars.
 * One InstancedMesh for the seals, one merged buoy/sandbar kit, one instanced
 * splash-ring pool. No per-frame allocations; skipped beyond 600 m.
 */
import * as THREE from 'three';
import { keyHint, keyHintCap } from '../ui/KeyHint';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const N = 14;
const CX = 450, CZ = 725, MAX_DIST = 600;
const START = 7, END = 19;
const FEED_COST = 5, TRICK_PAY = 10, PUP_PAY = 75;
const FOLLOW_SECS = 120, HOLD_SECS = 3, PUP_EVERY = 1200;
const RING_N = 12;
const BUOYS: [number, number][] = [[438, 717], [464, 719], [448, 739]];
const SAND: [number, number] = [450, 727];
const COATS = [0x8a8f96, 0x6b7280, 0x9aa0a6, 0x7a6a58, 0x5d6066, 0xa8a29a, 0x848a8e, 0x707880];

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

/** Harbour seal, +Z forward: torpedo body, head, muzzle, front flippers, hind flukes. Coat from instanceColor. */
function sealGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(1, 14, 10); body.scale(0.38, 0.30, 1.05); body.translate(0, 0.22, 0);
  parts.push(tint(flat(body), 0xffffff));
  const belly = new THREE.SphereGeometry(1, 12, 8); belly.scale(0.36, 0.26, 0.98); belly.translate(0, 0.14, 0.02);
  parts.push(tint(flat(belly), 0xd8d2c8));
  const head = new THREE.SphereGeometry(0.27, 12, 9); head.translate(0, 0.34, 0.98);
  parts.push(tint(flat(head), 0xf0ece2));
  const muzzle = new THREE.BoxGeometry(0.22, 0.13, 0.22); muzzle.translate(0, 0.29, 1.22);
  parts.push(tint(flat(muzzle), 0xcbbfa8));
  for (const s of [-1, 1]) {
    const eye = new THREE.SphereGeometry(0.035, 7, 5); eye.translate(s * 0.13, 0.40, 1.12);
    parts.push(tint(flat(eye), 0x141414));
    const flip = new THREE.BoxGeometry(0.42, 0.05, 0.22); flip.rotateZ(s * 0.5); flip.translate(s * 0.42, 0.14, 0.55);
    parts.push(tint(flat(flip), 0xe8e2d4));
    const fluke = new THREE.BoxGeometry(0.34, 0.05, 0.34); fluke.rotateZ(s * 0.45); fluke.rotateX(-0.35); fluke.translate(s * 0.2, 0.20, -1.12);
    parts.push(tint(flat(fluke), 0xe8e2d4));
  }
  const tail = new THREE.CylinderGeometry(0.10, 0.16, 0.35, 7); tail.rotateX(Math.PI / 2); tail.translate(0, 0.22, -1.08);
  parts.push(tint(flat(tail), 0xf0ece2));
  return mergeGeometries(parts, false)!;
}

export class Seals implements System {
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private mesh!: THREE.InstancedMesh;
  private kit!: THREE.Mesh;
  private rings!: THREE.InstancedMesh;
  private ringGeo!: THREE.BufferGeometry;
  private ringFade!: THREE.InstancedBufferAttribute;
  private ringX = new Float32Array(RING_N); private ringZ = new Float32Array(RING_N);
  private ringAge = new Float32Array(RING_N).fill(-1); private ringLife = new Float32Array(RING_N).fill(1);
  private ringMaxR = new Float32Array(RING_N).fill(3);
  private hint: HTMLDivElement;
  private x = new Float32Array(N); private z = new Float32Array(N);
  private yaw = new Float32Array(N); private phase = new Float32Array(N); private scale = new Float32Array(N);
  private state = new Uint8Array(N); // 0 idle, 1 move, 2 roll, 3 dive, 4 follow, 5 trick, 6 lost pup, 7 home
  private timer = new Float32Array(N); private tx = new Float32Array(N); private tz = new Float32Array(N);
  private homeSlot = new Uint8Array(N); private diveDepth = new Float32Array(N);
  private fed = -1; private fedUntil = 0; private trickCd = 0; private fedCount = 0; private tricks = 0;
  private pupNext = 90; private pupTimer = 0; private pupHold = 0; private pupActive = -1; private pupSaved = 0;
  private announced = false; private wasActive = false; private waterY0 = -0.6;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(); private tmp = new THREE.Color();
  private splashPos = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).seals = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = game.city.waterLevel(CX, CZ); if (y !== null && Number.isFinite(y)) this.waterY0 = y; } catch { /* sea fallback */ }
    const rng = mulberry32(104104);
    this.mesh = new THREE.InstancedMesh(sealGeometry(), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0.02 }), N);
    this.mesh.name = 'harbour-seals'; this.mesh.frustumCulled = false; this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < N; i++) {
      this.homeSlot[i] = i % 3;
      const h = this.homeOf(i);
      const a = rng() * Math.PI * 2, r = rng() * 2.2;
      this.x[i] = h[0] + Math.cos(a) * r; this.z[i] = h[1] + Math.sin(a) * r;
      this.yaw[i] = rng() * Math.PI * 2; this.phase[i] = rng() * Math.PI * 2;
      this.scale[i] = i >= 12 ? 0.55 + rng() * 0.1 : 0.9 + rng() * 0.22;
      this.timer[i] = rng() * 3;
      this.tmp.setHex(COATS[Math.floor(rng() * COATS.length)]);
      this.mesh.setColorAt(i, this.tmp);
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.mesh);
    this.buildKit();
    // Splash rings (same fade-by-attribute pattern as SeaLife).
    this.ringGeo = new THREE.RingGeometry(0.82, 1.0, 28).rotateX(-Math.PI / 2);
    this.ringFade = new THREE.InstancedBufferAttribute(new Float32Array(RING_N), 1).setUsage(THREE.DynamicDrawUsage);
    this.ringGeo.setAttribute('aFade', this.ringFade);
    this.rings = new THREE.InstancedMesh(this.ringGeo, new THREE.ShaderMaterial({
      vertexShader: `attribute float aFade; varying float vFade; varying vec2 vUv;
        void main(){ vFade = aFade; vUv = uv;
          vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vFade; varying vec2 vUv;
        void main(){
          float d = length(vUv - 0.5) * 2.0;
          float band = smoothstep(1.0, 0.88, d) * smoothstep(0.55, 0.82, d);
          float a = band * vFade * 0.85;
          if (a < 0.02) discard;
          gl_FragColor = vec4(vec3(0.92, 0.98, 1.0) * (0.8 + 0.4 * vFade), a); }`,
      transparent: true, depthWrite: false, fog: false,
    }), RING_N);
    this.rings.name = 'seal-rings'; this.rings.frustumCulled = false; this.rings.renderOrder = 6;
    this.rings.visible = false; this.rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
    for (let i = 0; i < RING_N; i++) this.rings.setMatrixAt(i, this.mat);
    game.gfx.scene.add(this.rings);
  }

  private homeOf(i: number): [number, number] {
    if (i >= 12) return BUOYS[i % 3]; // pups start with their buoy
    if (i % 3 === 0 && i < 9) return BUOYS[i % 3];
    return i % 4 === 3 ? SAND : BUOYS[(i + 1) % 3]; // some adults bed on the sandbar
  }
  private waterY(x: number, z: number): number {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* sea */ }
    return this.waterY0;
  }
  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const wy = this.waterY0;
    // flat rock in the water + darker rocks
    const bar = new THREE.CylinderGeometry(9.5, 11, 1.0, 22); bar.translate(SAND[0], wy + 0.15, SAND[1]);
    parts.push(tint(flat(bar), 0x7d8287));
    const barTop = new THREE.CylinderGeometry(8.6, 9.5, 0.5, 22); barTop.translate(SAND[0], wy + 0.55, SAND[1]);
    parts.push(tint(flat(barTop), 0x8f9598));
    for (const [dx, dz, r] of [[-6, -4, 1.1], [5, 5, 1.4], [7, -5, 0.9], [-4, 6, 0.8]] as [number, number, number][]) {
      const rock = new THREE.SphereGeometry(r, 9, 7); rock.scale(1, 0.6, 1); rock.translate(SAND[0] + dx, wy + 0.55, SAND[1] + dz);
      parts.push(tint(flat(rock), 0x5e625f));
    }
    // buoys: barrel, white band, cone cap, top ring
    for (const [bx, bz] of BUOYS) {
      const barrel = new THREE.CylinderGeometry(0.55, 0.55, 1.15, 12); barrel.translate(bx, wy + 0.45, bz);
      parts.push(tint(flat(barrel), 0xe25822));
      const band = new THREE.CylinderGeometry(0.57, 0.57, 0.3, 12); band.translate(bx, wy + 0.45, bz);
      parts.push(tint(flat(band), 0xf2f0e6));
      const cap = new THREE.ConeGeometry(0.42, 0.6, 10); cap.translate(bx, wy + 1.35, bz);
      parts.push(tint(flat(cap), 0xe25822));
      const ring = new THREE.TorusGeometry(0.34, 0.05, 7, 16); ring.rotateX(Math.PI / 2); ring.translate(bx, wy + 1.0, bz);
      parts.push(tint(flat(ring), 0xffd23e));
      // mooring post + chain hint
      const post = new THREE.CylinderGeometry(0.09, 0.09, 1.6, 6); post.translate(bx + 1.4, wy + 0.7, bz);
      parts.push(tint(flat(post), 0x5a4632));
    }
    // feeding crate on the rock edge
    const crate = new THREE.BoxGeometry(1.1, 0.7, 0.8); crate.translate(SAND[0] - 7, wy + 0.95, SAND[1] + 6);
    parts.push(tint(flat(crate), 0x9a7a4a));
    const lid = new THREE.BoxGeometry(1.2, 0.08, 0.9); lid.translate(SAND[0] - 7, wy + 1.34, SAND[1] + 6);
    parts.push(tint(flat(lid), 0xb08a54));
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 }));
    this.kit.name = 'seal-colony-kit'; this.kit.frustumCulled = false; this.kit.visible = false;
    this.game.gfx.scene.add(this.kit);
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.wasActive, visible: this.mesh.visible, seals: N, adults: 12, pups: 2,
      fed: this.fed >= 0 && this.game.time < this.fedUntil, fedIndex: this.fed, fedCount: this.fedCount,
      tricks: this.tricks, lostPup: this.pupActive, pupSaved: this.pupSaved, pupHold: +this.pupHold.toFixed(2),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      dist: +Math.hypot(p.x - CX, p.z - CZ).toFixed(1),
    };
  }
  /** Test hook: separate a pup immediately. */
  separatePup(): boolean { if (this.pupActive >= 0) return false; this.spawnLostPup(); return this.pupActive >= 0; }

  private spawnRing(x: number, z: number, maxR: number, life = 1.1) {
    let idx = -1, best = -1;
    for (let i = 0; i < RING_N; i++) {
      if (this.ringAge[i] < 0) { idx = i; break; }
      if (best < 0 || this.ringAge[i] > this.ringAge[best]) best = i;
    }
    if (idx < 0) idx = best < 0 ? 0 : best;
    this.ringX[idx] = x; this.ringZ[idx] = z; this.ringAge[idx] = 0; this.ringLife[idx] = life; this.ringMaxR[idx] = maxR;
  }
  private splash(x: number, z: number, kind: string) {
    this.splashPos.set(x, this.waterY(x, z) + 0.2, z);
    this.game.bus.emit('splash', { position: this.splashPos, speed: 4, kind });
    try { (this.game as any).fx?.emit?.('waterSplash', this.splashPos, { intensity: 0.4 }); } catch { /* no fx */ }
  }
  private spawnLostPup() {
    const pup = Math.random() < 0.5 ? 12 : 13;
    if (this.state[pup] === 6 || this.state[pup] === 7) return;
    const a = Math.random() * Math.PI * 2, r = 20 + Math.random() * 10;
    this.tx[pup] = CX + Math.cos(a) * r; this.tz[pup] = CZ + Math.sin(a) * r;
    this.x[pup] = this.tx[pup]; this.z[pup] = this.tz[pup];
    this.state[pup] = 6; this.timer[pup] = 0; this.pupActive = pup; this.pupHold = 0;
    this.game.bus.emit('toast', { big: 'SEPARATED PUP!', small: `A pup is lost in the shallows - ${keyHint('E', true)} near it to guide it home` });
    this.game.bus.emit('bark', { text: 'PEEP!', position: this.splashPos.set(this.x[pup], this.waterY(this.x[pup], this.z[pup]) + 0.4, this.z[pup]), kind: 'seal' });
  }
  private place(i: number, pitch: number, roll: number, yOff: number) {
    const wy = this.waterY(this.x[i], this.z[i]);
    const onBar = Math.hypot(this.x[i] - SAND[0], this.z[i] - SAND[1]) < 9;
    const base = onBar ? wy + 0.82 : wy;
    this.euler.set(pitch, this.yaw[i], roll, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.pos.set(this.x[i], base + yOff + 0.02, this.z[i]);
    this.scl.setScalar(this.scale[i]);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.mesh.setMatrixAt(i, this.mat);
  }
  private steer(i: number, dt: number, speed: number) {
    const dx = this.tx[i] - this.x[i], dz = this.tz[i] - this.z[i], d = Math.hypot(dx, dz);
    if (d < 0.4) return true;
    const step = Math.min(d, speed * dt);
    this.x[i] += (dx / d) * step; this.z[i] += (dz / d) * step;
    const want = Math.atan2(dx, dz);
    let dy = want - this.yaw[i]; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.yaw[i] += dy * Math.min(1, 6 * dt);
    return false;
  }
  private pickTarget(i: number, day: boolean) {
    if (!day) { const h = this.homeOf(i); this.tx[i] = h[0] + (Math.random() - 0.5) * 3; this.tz[i] = h[1] + (Math.random() - 0.5) * 3; this.state[i] = 1; return; }
    const r = Math.random();
    if (r < 0.45) { const b = BUOYS[Math.floor(Math.random() * 3)]; this.tx[i] = b[0] + (Math.random() - 0.5) * 2.4; this.tz[i] = b[1] + (Math.random() - 0.5) * 2.4; this.state[i] = 1; }
    else if (r < 0.7) { this.state[i] = 2; this.timer[i] = 0; this.tx[i] = this.x[i]; this.tz[i] = this.z[i]; }
    else if (r < 0.92) { const a = Math.random() * Math.PI * 2, d = 8 + Math.random() * 14; this.tx[i] = CX + Math.cos(a) * d; this.tz[i] = CZ + Math.sin(a) * d; this.state[i] = 3; this.timer[i] = 0; this.diveDepth[i] = 0.8 + Math.random() * 1.4; }
    else { this.tx[i] = SAND[0] + (Math.random() - 0.5) * 10; this.tz[i] = SAND[1] + (Math.random() - 0.5) * 10; this.state[i] = 1; }
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    this.mesh.visible = this.kit.visible = dist <= MAX_DIST;
    this.rings.visible = false;
    if (!this.mesh.visible) { this.wasActive = false; this.hint.style.opacity = '0'; return; }
    this.wasActive = true;
    const tod = g.gfx.timeOfDay, day = tod >= START && tod < END;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'HARBOUR SEALS', small: `${keyHintCap()} near a seal to feed it fish for 5 dollars` }); }
    this.kit.position.y = Math.sin(t * 0.8) * 0.05;
    this.trickCd = Math.max(0, this.trickCd - dt);
    if (this.fed >= 0 && t >= this.fedUntil) this.fed = -1;

    // lost-pup schedule (~20 min)
    if (this.pupActive < 0) { this.pupNext -= dt; if (this.pupNext <= 0) { this.pupNext = PUP_EVERY + Math.random() * 120; this.spawnLostPup(); } }
    if (this.pupActive >= 0) {
      const i = this.pupActive;
      this.game.frameBlips.push({ x: this.x[i], z: this.z[i], color: '#ffd23e', size: 2 });
      // hold the prompt near the pup to guide it home
      if (!g.player.vehicle && Math.hypot(p.x - this.x[i], p.z - this.z[i]) < 3.5 && g.input.down('KeyE')) {
        this.pupHold += dt;
        if (this.pupHold >= HOLD_SECS) {
          this.pupActive = -1; this.pupHold = 0; this.pupSaved++;
          this.state[i] = 7; this.timer[i] = 0;
          const h = this.homeOf(i); this.tx[i] = h[0]; this.tz[i] = h[1];
          g.bus.emit('cash', { amount: PUP_PAY, reason: 'rescued seal pup' });
          g.bus.emit('toast', { big: 'PUP HOME SAFE', small: `+${PUP_PAY} dollars - the mother takes it back` });
        }
      } else this.pupHold = Math.max(0, this.pupHold - dt * 2);
    }

    // E handling: fed seal trick, else feed the nearest seal
    let near = -1, nd = 4;
    if (!g.player.vehicle) for (let i = 0; i < N; i++) {
      if (i === this.fed || this.state[i] === 6 || this.state[i] === 7) continue;
      const d = Math.hypot(p.x - this.x[i], p.z - this.z[i]);
      if (d < nd) { nd = d; near = i; }
    }
    let action = '';
    if (this.fed >= 0 && this.state[this.fed] === 4 && Math.hypot(p.x - this.x[this.fed], p.z - this.z[this.fed]) < 5 && !g.player.vehicle)
      action = this.trickCd > 0 ? 'Your seal friend follows you' : `${keyHint()} — Make your seal dive for 10 dollars`;
    else if (this.pupActive >= 0 && Math.hypot(p.x - this.x[this.pupActive], p.z - this.z[this.pupActive]) < 3.5 && !g.player.vehicle)
      action = `${keyHintCap('E', true)} — Guide the pup home · ${this.pupHold.toFixed(1)}/${HOLD_SECS}s`;
    else if (near >= 0) action = `${keyHint()} — Feed the seal · ${FEED_COST} dollars`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (g.input.pressed('KeyE') && !g.player.vehicle) {
      if (this.fed >= 0 && this.state[this.fed] === 4 && Math.hypot(p.x - this.x[this.fed], p.z - this.z[this.fed]) < 5 && this.trickCd <= 0) {
        this.state[this.fed] = 5; this.timer[this.fed] = 0; this.trickCd = 10;
      } else if (near >= 0) {
        if (g.player.cash < FEED_COST) g.bus.emit('toast', { big: 'NO FISH', small: `Feeding a seal costs ${FEED_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -FEED_COST, reason: 'seal fish' });
          this.fed = near; this.fedUntil = t + FOLLOW_SECS; this.fedCount++;
          this.state[near] = 4; this.timer[near] = 0;
          g.bus.emit('toast', { big: 'FED!', small: `The seal flips for you and follows for 2 minutes — ${keyHint()} again for a dive` });
          this.splash(this.x[near], this.z[near], 'seal');
        }
      }
    }

    for (let i = 0; i < N; i++) {
      const st = this.state[i];
      if (st === 4) { // follow within 4 m, behind the player
        if (i !== this.fed || t >= this.fedUntil) { this.state[i] = 0; this.timer[i] = 0; this.place(i, 0, 0, 0); continue; }
        this.tx[i] = p.x - Math.sin(g.player.facing) * 3.5; this.tz[i] = p.z - Math.cos(g.player.facing) * 3.5;
        const d = Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]);
        if (d > 0.5) this.steer(i, dt, d > 6 ? 4.2 : 2.6);
        this.place(i, Math.abs(Math.sin(t * 4 + this.phase[i])) * 0.12, Math.sin(t * 2 + this.phase[i]) * 0.06, Math.sin(t * 3 + this.phase[i]) * 0.04);
        continue;
      }
      if (st === 5) { // trick dive: arc up, roll, splash down
        this.timer[i] += dt;
        const k = Math.min(1, this.timer[i] / 1.6);
        this.place(i, -Math.sin(Math.PI * k) * 0.9 + 0.2, (k * Math.PI * 2), Math.sin(Math.PI * k) * 1.3);
        if (k >= 1) {
          this.state[i] = 4; this.tricks++;
          g.bus.emit('cash', { amount: TRICK_PAY, reason: 'seal dive trick' });
          g.bus.emit('toast', { big: 'DIVE!', small: `+${TRICK_PAY} dollars — a perfect harbour-seal somersault` });
          this.spawnRing(this.x[i], this.z[i], 3.5, 1.3); this.splash(this.x[i], this.z[i], 'seal');
        }
        continue;
      }
      if (st === 6) { // lost pup: whimper in place, occasional shuffle
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) { this.timer[i] = 2 + Math.random() * 3; const a = Math.random() * Math.PI * 2; this.tx[i] = this.x[i] + Math.cos(a) * 1.5; this.tz[i] = this.z[i] + Math.sin(a) * 1.5; }
        if (Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) > 0.3) this.steer(i, dt, 0.9);
        this.place(i, Math.sin(t * 3 + this.phase[i]) * 0.15, Math.sin(t * 5 + this.phase[i]) * 0.08, 0);
        continue;
      }
      if (st === 7) { // guided home: swim straight to the buoy
        if (this.steer(i, dt, 2.4)) { this.state[i] = 0; this.timer[i] = 1 + Math.random() * 2; }
        this.place(i, 0.05, Math.sin(t * 2 + this.phase[i]) * 0.05, -0.12);
        continue;
      }
      if (st === 0) {
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) this.pickTarget(i, day);
        const sniff = Math.sin(t * 1.6 + this.phase[i]) > 0.94 ? -0.3 : 0;
        this.place(i, sniff, Math.sin(t * 0.9 + this.phase[i] * 2) * 0.06, Math.sin(t * 1.3 + this.phase[i]) * 0.03);
        continue;
      }
      if (st === 1) {
        if (this.steer(i, dt, day ? 1.6 : 1.1)) { this.state[i] = 0; this.timer[i] = day ? 2 + Math.random() * 5 : 5 + Math.random() * 6; }
        else this.place(i, Math.abs(Math.sin(t * 6 + this.phase[i])) * 0.14, Math.sin(t * 4 + this.phase[i]) * 0.05, 0.05);
        continue;
      }
      if (st === 2) { // barrel roll in place
        this.timer[i] += dt;
        const k = Math.min(1, this.timer[i] / 1.4);
        this.place(i, 0, k * Math.PI * 2, Math.sin(Math.PI * k) * 0.35);
        if (k >= 1) { this.state[i] = 0; this.timer[i] = 3 + Math.random() * 4; this.spawnRing(this.x[i], this.z[i], 2.2, 1); }
        continue;
      }
      // st === 3: swim to target, submerge midway, resurface with a ring
      if (this.steer(i, dt, 2.2)) { this.state[i] = 0; this.timer[i] = 2 + Math.random() * 4; this.place(i, 0, 0, 0); continue; }
      const frac = 1 - Math.hypot(this.tx[i] - this.x[i], this.tz[i] - this.z[i]) / 12;
      const sub = THREE.MathUtils.clamp(frac * 2, 0, 1) * (1 - THREE.MathUtils.clamp((frac - 0.55) * 3, 0, 1));
      this.place(i, -0.25 * sub, Math.sin(t * 3 + this.phase[i]) * 0.08, -sub * this.diveDepth[i]);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.updateRings(dt);
    const fedSeal = this.fed >= 0 ? this.fed : 0;
    this.position.set(this.x[fedSeal], this.waterY(this.x[fedSeal], this.z[fedSeal]) + 0.3, this.z[fedSeal]);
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
    this.rings.visible = any;
  }
}
