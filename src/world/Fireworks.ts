/**
 * S2 — Fireworks finale over the bay. Shells launch from a barge off the pier
 * (320, 700) every night 22:00–22:30 and as a celebration burst on every
 * `mission` `pass` (the bus's mission-complete event). Bursts use ONE
 * THREE.Points pool of 6000 particles with a custom ShaderMaterial
 * (additive, size-attenuated, per-particle colour / life / twinkle), plus
 * one pooled PointLight flash. Patterns rotate: peony, ring, willow,
 * crossette (sub-bursts) and double-colour. No per-frame allocation.
 * S16: every launch / burst emits `firework` on the bus for the audio lane,
 * and a 20 s /__devfeed poll starts a 60 s mini-show at night whenever a
 * new `by === 'local'` ship appears, so every local ship is celebrated.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';

const N = 6000;
const BARGE_X = 320, BARGE_Z = 700, DECK_Y = 1.4;
const START_H = 22, END_H = 22.5, FINALE_H = 22.4;
const MAX_DIST = 600;
const MAX_SHELLS = 20;
const POLL_EVERY = 20; // s between /__devfeed polls for a new local ship
const MINI_SHOW = 60; // s of shells when a new local ship appears at night

const PATTERNS = ['peony', 'ring', 'willow', 'crossette', 'double'] as const;
type Pattern = (typeof PATTERNS)[number];

interface FeedItem { kind?: string; by?: string; text?: string; at?: number }

interface Shell {
  active: boolean; x: number; y: number; z: number;
  vx: number; vy: number; vz: number; targetY: number;
  pattern: Pattern; trailAcc: number;
}

export class Fireworks implements System {
  static anchor = { x: BARGE_X, z: BARGE_Z, r: 80 };
  private markerRing!: InstHandle;
  private markerBeam!: InstHandle;
  private points: THREE.Points;
  private geo: THREE.BufferGeometry;
  private pos: Float32Array;
  private colA = new Float32Array(N * 3);
  private colB = new Float32Array(N * 3);
  private dat = new Float32Array(N * 3); // life fraction, size, twinkle
  private vel = new Float32Array(N * 3);
  private life = new Float32Array(N);
  private maxLife = new Float32Array(N);
  private grav = new Float32Array(N);
  private drag = new Float32Array(N);
  private size = new Float32Array(N);
  private twinkle = new Float32Array(N);
  private splitT = new Float32Array(N);
  private free = new Int32Array(N);
  private freeTop = N;
  private shells: Shell[] = [];
  private barge = new THREE.Group();
  private light: THREE.PointLight;
  private lightT = 99;
  private lightPeak = 0;
  private tmp = new THREE.Color();
  private showActive = false;
  private announced = false;
  private launchT = 0;
  private nextPattern = 0;
  private celebT = 0;
  private celebLaunchT = 0;
  private miniT = 0;
  private miniLaunchT = 0;
  private fetchT = 2;
  private fetching = false;
  private seenShipKey: string | null = null;
  private fetches = 0;
  private lastShipAt = 0;
  private bursts = 0;
  private shellsLaunched = 0;
  private alive = 0;

  constructor(private game: Game) {
    (game as any).fireworks = this;
    for (let i = 0; i < N; i++) this.free[i] = N - 1 - i;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) this.pos[i * 3 + 1] = -999;
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aCol', new THREE.BufferAttribute(this.colA, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aColB', new THREE.BufferAttribute(this.colB, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aDat', new THREE.BufferAttribute(this.dat, 3).setUsage(THREE.DynamicDrawUsage));
    // dead particles wait at y -999: give the culling and the on-air test the volume of the show, not of the pool
    this.geo.boundingBox = new THREE.Box3(new THREE.Vector3(BARGE_X - 70, 0, BARGE_Z - 70), new THREE.Vector3(BARGE_X + 70, 140, BARGE_Z + 70));
    this.geo.boundingSphere = this.geo.boundingBox.getBoundingSphere(new THREE.Sphere());
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aCol; attribute vec3 aColB; attribute vec3 aDat;
        uniform float uTime, uPR;
        varying vec3 vA; varying vec3 vB; varying vec3 vD;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vA = aCol; vB = aColB; vD = aDat;
          gl_PointSize = clamp(aDat.y * uPR * 300.0 / max(1.0, -mv.z), 1.0, 60.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vA; varying vec3 vB; varying vec3 vD;
        void main(){
          float life = vD.x;
          if (life < 0.02) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.15, d) * smoothstep(0.0, 0.18, life);
          vec3 col = mix(vB, vA, step(0.5, life)); // second colour pops in at half life
          float flick = vD.z > 0.5 ? 0.72 + 0.28 * sin(uTime * 19.0 + life * 41.0) : 1.0;
          float bright = (0.6 + 2.6 * life) * flick;
          gl_FragColor = vec4(col * bright * a, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.name = 'fireworks';
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    this.points.visible = false;
    game.gfx.scene.add(this.points);

    const hullMat = new THREE.MeshStandardMaterial({ color: 0x8c1f22, roughness: 0.7, metalness: 0.25 });
    const cabinMat = new THREE.MeshStandardMaterial({ color: 0xd8c58a, roughness: 0.8, metalness: 0.05 });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(14, 3, 6), hullMat);
    hull.name = 'fireworks-barge'; hull.position.y = 0.2; hull.castShadow = true;
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(5, 2.6, 4.4), cabinMat);
    cabin.name = 'fireworks-cabin'; cabin.position.set(-2, 2.5, 0); cabin.castShadow = true;
    this.barge.name = 'fireworks-barge';
    this.barge.userData.noCull = true;
    this.barge.add(hull, cabin);
    this.barge.position.set(BARGE_X, 0, BARGE_Z);
    this.barge.rotation.y = 0.35;
    game.gfx.scene.add(this.barge);
    this.markerRing = inst.add('ring', { x: BARGE_X, y: 0.15, z: BARGE_Z, scale: 10, color: 0xffcc88, owner: this.barge, visible: false }); // only while a show runs
    this.markerBeam = inst.add('beam', { x: BARGE_X, y: 0, z: BARGE_Z, sy: 30, color: 0xffcc88, owner: this.barge, visible: false });

    this.light = new THREE.PointLight(0xffcc88, 0, 240, 1.8);
    this.light.castShadow = false;
    game.gfx.eventLights.register(this.light); // shared event light (render/EventLight): no extra per-pixel light

    for (let i = 0; i < MAX_SHELLS; i++) this.shells.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, targetY: 0, pattern: 'peony', trailAcc: 0 });
    game.bus.on('mission', (e) => { if (e.kind === 'pass') this.celebrate(); });
  }

  debug() {
    const p = this.game.player.position;
    return {
      active: this.showActive || this.finaleT > 0 || this.celebT > 0 || this.miniT > 0, show: this.showActive, celebrating: this.celebT > 0,
      miniShow: this.miniT > 0, miniLeft: +Math.max(0, this.miniT).toFixed(1), fetches: this.fetches, lastShipAt: this.lastShipAt,
      tod: +this.game.gfx.timeOfDay.toFixed(3), playerDist: +Math.hypot(p.x - BARGE_X, p.z - BARGE_Z).toFixed(1),
      x: BARGE_X, z: BARGE_Z,
      visible: this.barge.visible, shells: this.shells.filter((s) => s.active).length, particles: this.alive, bursts: this.bursts,
      launched: this.shellsLaunched, nextPattern: PATTERNS[this.nextPattern % PATTERNS.length],
      light: +this.light.intensity.toFixed(1), pointsVisible: this.points.visible, bargeVisible: this.barge.visible,
    };
  }

  dispose() {
    this.markerRing?.remove(); this.markerBeam?.remove();
    this.game.gfx.scene.remove(this.points); this.game.gfx.scene.remove(this.barge);
    this.geo.dispose();
    (this.points.material as THREE.Material).dispose();
    this.barge.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); } });
    delete (this.game as any).fireworks;
  }

  /** Mission-complete celebration: ~7 s of shells, any time of day. */
  celebrate() {
    this.celebT = Math.max(this.celebT, 7);
    this.celebLaunchT = Math.min(this.celebLaunchT, 0.1);
  }
  start() { this.celebrate(); this.launch(); this.barge.visible = true; this.markerRing.setVisible(true); this.markerBeam.setVisible(true); this.burst(BARGE_X, 42, BARGE_Z, 'peony'); }

  /** full finale for `sec` seconds, at any hour (the showreel calls it when its camera is on the bay) */
  finale(sec = 24) { this.finaleT = Math.max(this.finaleT, sec); this.launchT = 0; for (let i = 0; i < 3; i++) this.burst(BARGE_X + (i - 1) * 26, 62 + i * 9, BARGE_Z, PATTERNS[i]); }
  private finaleT = 0;

  /** 60 s mini-show celebrating a new local-model ship (poll-gated to night). */
  shipShow(text?: string) {
    this.miniT = MINI_SHOW;
    this.miniLaunchT = Math.min(this.miniLaunchT, 0.1);
    const line = text ? String(text).replace(/\s+/g, ' ').trim().slice(0, 64) : '';
    this.game.bus.emit('toast', { big: 'NEW SHIP — FIREWORKS!', small: line || 'A local-model feature just shipped' });
  }

  /** Newest `by === 'local' && kind === 'ship'` line; a changed key fires the mini-show at night. */
  private async poll() {
    if (this.fetching) return;
    this.fetching = true;
    try {
      const r = await fetch('/__devfeed', { cache: 'no-store' });
      const d = (await r.json()) as { items?: FeedItem[] };
      const items = Array.isArray(d?.items) ? d.items : [];
      let best: FeedItem | null = null;
      for (const it of items) {
        if (!it || it.kind !== 'ship' || it.by !== 'local' || !it.text) continue;
        if (!best || (it.at ?? 0) > (best.at ?? 0)) best = it;
      }
      if (best) {
        const key = `${best.at ?? ''}|${best.text}`;
        if (this.seenShipKey === null) { this.seenShipKey = key; this.lastShipAt = best.at ?? 0; }
        else if (key !== this.seenShipKey) {
          this.seenShipKey = key;
          this.lastShipAt = best.at ?? 0;
          if (this.game.gfx.night > 0.35) this.shipShow(best.text);
        }
      }
      this.fetches++;
    } catch { /* dev feed absent (production build): nightly + mission shows still run */ }
    finally { this.fetching = false; }
  }

  private alloc(): number {
    if (this.freeTop <= 0) return -1;
    return this.free[--this.freeTop];
  }
  private kill(i: number) {
    this.life[i] = 0;
    this.pos[i * 3 + 1] = -999;
    this.dat[i * 3] = 0;
    if (this.freeTop < N) this.free[this.freeTop++] = i;
  }
  private spawn(x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, grav: number, drag: number,
    r: number, g: number, b: number, r2: number, g2: number, b2: number,
    twinkle: number, splitT = 0) {
    const i = this.alloc();
    if (i < 0) return;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.size[i] = size; this.grav[i] = grav; this.drag[i] = drag;
    this.twinkle[i] = twinkle; this.splitT[i] = splitT;
    this.colA[i * 3] = r; this.colA[i * 3 + 1] = g; this.colA[i * 3 + 2] = b;
    this.colB[i * 3] = r2; this.colB[i * 3 + 1] = g2; this.colB[i * 3 + 2] = b2;
    this.dat[i * 3] = 1; this.dat[i * 3 + 1] = size; this.dat[i * 3 + 2] = twinkle;
  }

  private dir(out: { x: number; y: number; z: number }) {
    const u = Math.random() * 2 - 1, t = Math.random() * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - u * u));
    out.x = Math.cos(t) * r; out.y = u; out.z = Math.sin(t) * r;
  }
  private d = { x: 0, y: 0, z: 0 };

  private launch(pattern?: Pattern) {
    const s = this.shells.find((sh) => !sh.active);
    if (!s) return;
    s.active = true;
    s.x = BARGE_X + (Math.random() - 0.5) * 5;
    s.y = DECK_Y;
    s.z = BARGE_Z + (Math.random() - 0.5) * 4;
    s.vx = (Math.random() - 0.5) * 3;
    s.vz = (Math.random() - 0.5) * 3;
    s.vy = 42 + Math.random() * 13;
    s.targetY = 72 + Math.random() * 22; // below the 108 m apex of a 55 m/s shell
    s.pattern = pattern ?? PATTERNS[this.nextPattern++ % PATTERNS.length];
    s.trailAcc = 0;
    this.shellsLaunched++;
    this.game.bus.emit('firework', { pos: { x: s.x, y: s.y, z: s.z }, kind: 'launch' });
  }

  private burst(x: number, y: number, z: number, pattern: Pattern) {
    this.bursts++;
    this.game.bus.emit('firework', { pos: { x, y, z }, kind: 'burst' });
    const hue = Math.random();
    this.tmp.setHSL(hue, 0.95, 0.62);
    const c1r = this.tmp.r, c1g = this.tmp.g, c1b = this.tmp.b;
    this.tmp.setHSL((hue + 0.38) % 1, 0.95, 0.62);
    const c2r = this.tmp.r, c2g = this.tmp.g, c2b = this.tmp.b;
    this.tmp.setHSL(hue, 0.9, 0.65);
    this.light.position.set(x, y, z);
    this.light.color.copy(this.tmp);
    this.lightPeak = 7000 + Math.random() * 5000;
    this.lightT = 0;
    const dc = Math.hypot(x - this.game.player.position.x, z - this.game.player.position.z);
    if (dc < 280) this.game.shake += 0.012 * (1 - dc / 280);

    if (pattern === 'ring') {
      this.dir(this.d);
      const nx = this.d.x, ny = this.d.y, nz = this.d.z;
      // orthonormal basis: u = normalize(cross(n, arbitrary axis)), v = cross(n, u)
      const ax = Math.abs(nx) < 0.9 ? 1 : 0, ay = Math.abs(nx) < 0.9 ? 0 : 1;
      // cross(n, (ax, ay, 0)) = (ny*0 - nz*ay, nz*ax - nx*0, nx*ay - ny*ax)
      let ux = -nz * ay, uy = nz * ax, uz = nx * ay - ny * ax;
      const cl = Math.hypot(ux, uy, uz) || 1;
      ux /= cl; uy /= cl; uz /= cl;
      const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;
      const n = 90;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, sp = 24 + Math.random() * 4;
        const px = Math.cos(a) * ux + Math.sin(a) * vx, py = Math.cos(a) * uy + Math.sin(a) * vy, pz = Math.cos(a) * uz + Math.sin(a) * vz;
        this.spawn(x, y, z, px * sp, py * sp + (Math.random() - 0.5) * 2, pz * sp,
          1.9 + Math.random() * 0.5, 2.0 + Math.random() * 0.8, -8, 0.22, c1r, c1g, c1b, c1r, c1g, c1b, 0);
      }
      return;
    }

    const count = pattern === 'peony' ? 150 : pattern === 'willow' ? 115 : pattern === 'double' ? 135 : 36;
    for (let i = 0; i < count; i++) {
      this.dir(this.d);
      let sp: number, life: number, grav: number, drag: number, size: number, tw = 0, split = 0;
      if (pattern === 'peony') { sp = 20 + Math.random() * 8; life = 1.6 + Math.random() * 0.8; grav = -14; drag = 0.3; size = 1.8 + Math.random() * 0.9; }
      else if (pattern === 'willow') { sp = 13 + Math.random() * 5; life = 3.2 + Math.random() * 1.2; grav = -4.5; drag = 0.55; size = 2.1 + Math.random() * 1.0; tw = 1; }
      else if (pattern === 'double') { sp = 20 + Math.random() * 7; life = 1.9 + Math.random() * 0.7; grav = -11; drag = 0.35; size = 1.8 + Math.random() * 0.9; }
      else { sp = 19 + Math.random() * 5; life = 0.55 + Math.random() * 0.2; grav = -12; drag = 0.2; size = 2.5; split = 0.35 + Math.random() * 0.1; }
      const isDouble = pattern === 'double';
      this.spawn(x, y, z, this.d.x * sp, this.d.y * sp, this.d.z * sp, life, size, grav, drag,
        c1r, c1g, c1b, isDouble ? c2r : c1r, isDouble ? c2g : c1g, isDouble ? c2b : c1b, tw, split);
    }
  }

  update(dt: number) {
    if (dt <= 0) return;
    // Ship poll + mini-show clock run even when the barge is out of range,
    // so a ship is never missed just because the player is elsewhere.
    this.fetchT -= dt;
    if (this.fetchT <= 0) { this.fetchT = POLL_EVERY; void this.poll(); }
    if (this.miniT > 0) this.miniT -= dt;
    const p = this.game.player.position;
    const dist = Math.hypot(p.x - BARGE_X, p.z - BARGE_Z);
    if (dist > MAX_DIST && !this.showActive && this.finaleT <= 0 && this.celebT <= 0 && this.miniT <= 0) {
      this.points.visible = false; this.barge.visible = true;
      this.light.intensity = 0; this.lightT = 99;
      return;
    }
    this.barge.visible = true;
    const live = this.showActive || this.finaleT > 0 || this.celebT > 0 || this.miniT > 0;
    this.markerRing.setVisible(live); this.markerBeam.setVisible(live);
    this.barge.position.y = Math.sin(this.game.time * 0.9) * 0.12 - 0.1;
    this.barge.rotation.z = Math.sin(this.game.time * 0.7) * 0.012;

    const tod = this.game.gfx.timeOfDay;
    if (this.finaleT > 0) this.finaleT -= dt;
    const inWindow = this.finaleT > 0 || (tod >= START_H && tod < END_H);
    if (inWindow && !this.showActive) {
      this.showActive = true; this.launchT = 0.25;
      if (!this.announced && this.finaleT <= 0) { this.announced = true; this.game.bus.emit('toast', { big: 'FIREWORKS FINALE', small: 'Shells over the bay until 22:30' }); }
    } else if (!inWindow && this.showActive) this.showActive = false;
    if (!inWindow) this.announced = false;

    if (this.showActive) {
      this.launchT -= dt;
      if (this.launchT <= 0) {
        const finale = this.finaleT > 0 || tod >= FINALE_H;
        this.launch();
        if (finale) this.launch();
        this.launchT = this.finaleT > 0 ? 0.3 : finale ? 0.16 : 0.5 + Math.random() * 0.4;
      }
    }
    if (this.celebT > 0) {
      this.celebT -= dt;
      this.celebLaunchT -= dt;
      if (this.celebLaunchT <= 0) { this.launch(); if (Math.random() < 0.4) this.launch(); this.celebLaunchT = 0.32; }
    }
    if (this.miniT > 0) {
      this.miniLaunchT -= dt;
      if (this.miniLaunchT <= 0) { this.launch(); if (Math.random() < 0.5) this.launch(); this.miniLaunchT = 0.3 + Math.random() * 0.25; }
    }

    // shells rise, trail sparks, then burst
    for (const s of this.shells) {
      if (!s.active) continue;
      s.vy -= 14 * dt;
      s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      s.trailAcc += dt;
      while (s.trailAcc > 0.03) {
        s.trailAcc -= 0.03;
        this.spawn(s.x, s.y, s.z, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2 - 1, (Math.random() - 0.5) * 2,
          0.35 + Math.random() * 0.25, 1.1, -2, 0.4, 1, 0.75, 0.35, 1, 0.75, 0.35, 0);
      }
      if (s.y >= s.targetY || s.vy < 0) { this.burst(s.x, s.y, s.z, s.pattern); s.active = false; }
    }

    // particle pool
    this.alive = 0;
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) continue;
      this.alive++;
      if (this.splitT[i] > 0) {
        this.splitT[i] -= dt;
        if (this.splitT[i] <= 0) {
          const px = this.pos[i * 3], py = this.pos[i * 3 + 1], pz = this.pos[i * 3 + 2];
          const pvx = this.vel[i * 3], pvy = this.vel[i * 3 + 1], pvz = this.vel[i * 3 + 2];
          const r = this.colA[i * 3], g = this.colA[i * 3 + 1], b = this.colA[i * 3 + 2];
          for (let k = 0; k < 4; k++) {
            this.dir(this.d);
            const sp = 7 + Math.random() * 3;
            this.spawn(px, py, pz, pvx * 0.35 + this.d.x * sp, pvy * 0.35 + this.d.y * sp, pvz * 0.35 + this.d.z * sp,
              1.2 + Math.random() * 0.6, 1.6, -11, 0.35, r, g, b, r, g, b, 0);
          }
          this.kill(i);
          continue;
        }
      }
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.kill(i); continue; }
      this.vel[i * 3 + 1] += this.grav[i] * dt;
      const damp = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= damp; this.vel[i * 3 + 1] *= damp; this.vel[i * 3 + 2] *= damp;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      if (this.pos[i * 3 + 1] < 0.4) { this.kill(i); continue; }
      this.dat[i * 3] = this.life[i] / this.maxLife[i];
      this.dat[i * 3 + 1] = this.size[i];
      this.dat[i * 3 + 2] = this.twinkle[i];
    }
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aColB') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
    (this.points.material as THREE.ShaderMaterial).uniforms.uTime.value = this.game.time;
    (this.points.material as THREE.ShaderMaterial).uniforms.uPR.value = this.game.gfx.renderer.domElement.height / 720; // same size on screen at every resolution
    this.points.visible = this.alive > 0 || this.shells.some((s) => s.active);

    if (this.lightT < 1) {
      this.lightT += dt;
      this.light.intensity = this.lightPeak * Math.exp(-this.lightT * 7);
      if (this.lightT >= 1) this.light.intensity = 0;
    }
  }
}
