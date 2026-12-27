/**
 * S12 — Meteor shower event. A rare, random shower (about once every 20
 * minutes of real play, opening one a few minutes after boot) drops 12
 * flaming meteors over 40 s onto open ground or sea near the player's
 * district — never within 18 m of the player. Each meteor is an instanced
 * glowing head with a pooled Points trail, flashes a pooled PointLight on
 * impact and fires the real `explosion` bus event (Damage runs the blast),
 * then leaves a glowing-rimmed crater decal that fades over 60 s and pays
 * $250 when the player walks into it. Cheat-callable: `(game as any).meteors.start()`.
 * Three draws: one Points pool, one InstancedMesh of heads, one InstancedMesh
 * of crater decals. Preallocated state, no per-frame allocation.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';

const TOTAL = 12;
const DURATION = 40;
const CRATER_MAX = 24;
const CRATER_TTL = 60;
const COLLECT_DIST = 3.5;
const COLLECT_REWARD = 250;
const MIN_PLAYER_DIST = 18;
const BLAST_RADIUS = 9;
const N = 3000;
const GRAV = 10;

interface Meteor {
  active: boolean; x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  tx: number; ty: number; tz: number; water: boolean;
  trailAcc: number; age: number; flight: number;
}

interface Crater {
  active: boolean; x: number; y: number; z: number;
  age: number; collected: boolean; radius: number; seed: number;
}

export class Meteors implements System {
  private points: THREE.Points;
  private geo: THREE.BufferGeometry;
  private pos = new Float32Array(N * 3);
  private colA = new Float32Array(N * 3);
  private colB = new Float32Array(N * 3);
  private dat = new Float32Array(N * 3); // life fraction, size, twinkle
  private vel = new Float32Array(N * 3);
  private life = new Float32Array(N);
  private maxLife = new Float32Array(N);
  private pSize = new Float32Array(N);
  private grav = new Float32Array(N);
  private drag = new Float32Array(N);
  private twinkle = new Float32Array(N);
  private free = new Int32Array(N);
  private freeTop = N;
  private alive = 0;

  private heads: THREE.InstancedMesh;
  private headDummy = new THREE.Object3D();
  private meteors: Meteor[] = [];

  private cratersMesh: THREE.InstancedMesh;
  private craterGeo: THREE.BufferGeometry;
  private craterInfo = new Float32Array(CRATER_MAX * 3); // lifeFrac, collected, seed
  private craters: Crater[] = [];
  private craterDirty = true;

  private light = new THREE.PointLight(0xffa050, 0, 260, 1.8);
  private lightT = 99;
  private lightPeak = 0;

  private active = false;
  private elapsed = 0;
  private spawnT = 0;
  private spawned = 0;
  private impacted = 0;
  private collected = 0;
  private nextAuto = 180 + Math.random() * 120; // opening shower soon; later ~20 min
  private tmpV = new THREE.Vector3();
  private tmpC = new THREE.Color();

  constructor(private game: Game) {
    (game as any).meteors = this;
    for (let i = 0; i < N; i++) { this.free[i] = N - 1 - i; this.pos[i * 3 + 1] = -999; }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aCol', new THREE.BufferAttribute(this.colA, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aColB', new THREE.BufferAttribute(this.colB, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aDat', new THREE.BufferAttribute(this.dat, 3).setUsage(THREE.DynamicDrawUsage));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aCol; attribute vec3 aColB; attribute vec3 aDat;
        uniform float uPR;
        varying vec3 vA; varying vec3 vB; varying vec3 vD;
        void main(){
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vA = aCol; vB = aColB; vD = aDat;
          gl_PointSize = clamp(aDat.y * uPR * 190.0 / max(1.0, -mv.z), 1.0, 46.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec3 vA; varying vec3 vB; varying vec3 vD;
        void main(){
          float life = vD.x;
          if (life < 0.02) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.12, d) * smoothstep(0.0, 0.15, life);
          vec3 col = mix(vB, vA, smoothstep(0.15, 0.85, life));
          float flick = vD.z > 0.5 ? 0.7 + 0.3 * sin(uTime * 23.0 + life * 53.0) : 1.0;
          gl_FragColor = vec4(col * (0.4 + 1.9 * life) * flick * a, a);
        }`,
      transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending,
    });
    this.points = new THREE.Points(this.geo, mat);
    this.points.name = 'meteors';
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
    this.points.visible = false;
    game.gfx.scene.add(this.points);

    const headMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.heads = new THREE.InstancedMesh(new THREE.SphereGeometry(1.1, 12, 8), headMat, TOTAL);
    this.heads.name = 'meteor-heads';
    this.heads.frustumCulled = false;
    this.heads.renderOrder = 11;
    this.heads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < TOTAL; i++) {
      this.meteors.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, tx: 0, ty: 0, tz: 0, water: false, trailAcc: 0, age: 0, flight: 0 });
      this.tmpC.setHSL(0.07 + Math.random() * 0.05, 1, 0.68);
      this.heads.setColorAt(i, this.tmpC);
      this.headDummy.position.set(0, -999, 0); this.headDummy.scale.setScalar(0.001); this.headDummy.rotation.set(0, 0, 0);
      this.headDummy.updateMatrix(); this.heads.setMatrixAt(i, this.headDummy.matrix);
    }
    if (this.heads.instanceColor) this.heads.instanceColor.needsUpdate = true;
    this.heads.visible = false;
    game.gfx.scene.add(this.heads);

    this.craterGeo = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
    const craterMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec3 aInfo;
        varying vec2 vUv; varying vec3 vInfo;
        void main(){
          vUv = uv; vInfo = aInfo;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv; varying vec3 vInfo;
        void main(){
          float r = length(vUv - 0.5) * 2.0;
          float fade = smoothstep(0.0, 0.12, vInfo.x) * smoothstep(0.0, 0.15, vInfo.x);
          float scorch = smoothstep(0.95, 0.25, r) * 0.85;
          float rim = smoothstep(0.18, 0.0, abs(r - 0.84)) * (1.0 - smoothstep(0.5, 0.95, r));
          float pulse = vInfo.y < 0.5 ? 0.55 + 0.45 * sin(uTime * 4.0 + vInfo.z * 6.28) : 0.25;
          vec3 col = mix(vec3(0.03, 0.03, 0.03), vec3(1.0, 0.38, 0.08), rim * pulse);
          float a = max(scorch, rim * pulse * 0.95) * fade;
          if (a < 0.01) discard;
          gl_FragColor = vec4(col * (scorch > 0.01 ? 1.0 : 2.2), a);
        }`,
      transparent: true, depthWrite: false, fog: false,
    });
    this.cratersMesh = new THREE.InstancedMesh(this.craterGeo, craterMat, CRATER_MAX);
    this.cratersMesh.name = 'meteor-craters';
    this.cratersMesh.frustumCulled = false;
    this.cratersMesh.renderOrder = 2;
    this.cratersMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.craterGeo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(this.craterInfo, 3).setUsage(THREE.DynamicDrawUsage));
    for (let i = 0; i < CRATER_MAX; i++) {
      this.craters.push({ active: false, x: 0, y: 0, z: 0, age: 0, collected: false, radius: 5, seed: 0 });
      this.headDummy.position.set(0, -999, 0); this.headDummy.scale.setScalar(0.001); this.headDummy.rotation.set(0, 0, 0);
      this.headDummy.updateMatrix(); this.cratersMesh.setMatrixAt(i, this.headDummy.matrix);
    }
    this.cratersMesh.visible = false;
    game.gfx.scene.add(this.cratersMesh);

    this.light.castShadow = false;
    game.gfx.eventLights.register(this.light); // shared event light (render/EventLight): no extra per-pixel light
  }

  debug() {
    return {
      active: this.active, elapsed: +this.elapsed.toFixed(1), spawned: this.spawned,
      impacted: this.impacted, collected: this.collected,
      meteors: this.meteors.filter((m) => m.active).length,
      particles: this.alive, craters: this.craters.filter((c) => c.active).length,
      uncollected: this.craters.filter((c) => c.active && !c.collected).length,
      nextAutoIn: +Math.max(0, this.nextAuto).toFixed(1), tod: +this.game.gfx.timeOfDay.toFixed(2),
      light: +this.light.intensity.toFixed(1), pointsVisible: this.points.visible, headsVisible: this.heads.visible,
    };
  }

  /** Start a shower now (cheat / QA). Returns false if one is already running. */
  start(): boolean {
    if (this.active) return false;
    this.active = true;
    this.elapsed = 0;
    this.spawnT = 0.4;
    this.spawned = 0;
    this.impacted = 0;
    this.game.bus.emit('toast', { big: 'METEOR SHOWER', small: '12 impacts inbound — craters pay $250' });
    return true;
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
  private spawnP(x: number, y: number, z: number, vx: number, vy: number, vz: number,
    life: number, size: number, grav: number, drag: number, r: number, g: number, b: number, r2: number, g2: number, b2: number, twinkle: number) {
    const i = this.alloc();
    if (i < 0) return;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.life[i] = life; this.maxLife[i] = life;
    this.pSize[i] = size;
    this.grav[i] = grav; this.drag[i] = drag; this.twinkle[i] = twinkle;
    this.colA[i * 3] = r; this.colA[i * 3 + 1] = g; this.colA[i * 3 + 2] = b;
    this.colB[i * 3] = r2; this.colB[i * 3 + 1] = g2; this.colB[i * 3 + 2] = b2;
    this.dat[i * 3] = 1; this.dat[i * 3 + 1] = size; this.dat[i * 3 + 2] = twinkle;
  }
  private randDir(out: { x: number; y: number; z: number }) {
    const u = Math.random() * 2 - 1, t = Math.random() * Math.PI * 2, r = Math.sqrt(Math.max(0, 1 - u * u));
    out.x = Math.cos(t) * r; out.y = u; out.z = Math.sin(t) * r;
  }
  private d = { x: 0, y: 0, z: 0 };

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }
  private waterY(x: number, z: number): number | null {
    try { const y = this.game.city.waterLevel(x, z); if (y !== null && Number.isFinite(y)) return y; } catch { /* dry */ }
    return null;
  }
  private overBuilding(x: number, z: number): boolean {
    for (const b of this.game.city.buildings) {
      if (Math.abs(x - b.x) < b.w / 2 + 3 && Math.abs(z - b.z) < b.d / 2 + 3) return true;
    }
    return false;
  }

  /** Open ground or sea 40–240 m from the player, never within MIN_PLAYER_DIST. */
  private pickTarget(out: { x: number; z: number; y: number; water: boolean }) {
    const p = this.game.player.position;
    let fx = p.x + 90, fz = p.z;
    for (let tries = 0; tries < 16; tries++) {
      const a = Math.random() * Math.PI * 2;
      const dist = 45 + Math.random() * 195;
      const x = p.x + Math.cos(a) * dist, z = p.z + Math.sin(a) * dist;
      fx = x; fz = z;
      const wl = this.waterY(x, z);
      if (wl !== null) { out.x = x; out.z = z; out.y = wl + 0.25; out.water = true; return; }
      if (!this.overBuilding(x, z)) { out.x = x; out.z = z; out.y = this.groundY(x, z) + 0.25; out.water = false; return; }
    }
    const wl = this.waterY(fx, fz);
    out.x = fx; out.z = fz; out.water = wl !== null;
    out.y = (wl ?? this.groundY(fx, fz)) + 0.25;
  }
  private target = { x: 0, z: 0, y: 0, water: false };

  private spawnMeteor() {
    const m = this.meteors.find((v) => !v.active);
    if (!m) return;
    this.pickTarget(this.target);
    const flight = 1.8 + Math.random() * 0.6;
    const az = Math.random() * Math.PI * 2;
    const reach = 130 + Math.random() * 50;
    const sx = this.target.x - Math.cos(az) * reach;
    const sz = this.target.z - Math.sin(az) * reach;
    const sy = this.target.y + 280 + Math.random() * 60;
    m.active = true;
    m.x = sx; m.y = sy; m.z = sz;
    m.vx = (this.target.x - sx) / flight;
    m.vz = (this.target.z - sz) / flight;
    m.vy = (this.target.y - sy) / flight + 0.5 * GRAV * flight; // gravity cancels the surplus
    m.tx = this.target.x; m.ty = this.target.y; m.tz = this.target.z; m.water = this.target.water;
    m.trailAcc = 0; m.age = 0; m.flight = flight;
    this.spawned++;
  }

  private impact(m: Meteor) {
    m.active = false;
    this.impacted++;
    this.tmpV.set(m.tx, m.ty, m.tz);
    const dm = (this.game as any).damage, was = dm?.innocent; // a rock from the sky is not the player's crime
    if (dm) dm.innocent = true;
    try { this.game.bus.emit('explosion', { position: this.tmpV.clone(), radius: BLAST_RADIUS, source: this }); } finally { if (dm) dm.innocent = was; }
    this.light.position.set(m.tx, m.ty + 3, m.tz);
    this.lightPeak = 6500 + Math.random() * 2500;
    this.lightT = 0;
    const dc = Math.hypot(m.tx - this.game.gfx.camera.position.x, m.tz - this.game.gfx.camera.position.z);
    if (dc < 140) this.game.shake += 0.05 * (1 - dc / 140);
    // spark + fire burst (the Damage blast adds its own fireball)
    for (let i = 0; i < 46; i++) {
      this.randDir(this.d);
      const sp = 8 + Math.random() * 16;
      this.spawnP(m.tx, m.ty + 1, m.tz, this.d.x * sp, Math.abs(this.d.y) * sp + 4, this.d.z * sp,
        0.5 + Math.random() * 0.6, 2.4 + Math.random() * 1.6, -12, 0.35, 1, 0.72, 0.3, 1, 0.45, 0.12, Math.random() < 0.4 ? 1 : 0);
    }
    for (let i = 0; i < 18; i++) {
      this.spawnP(m.tx + (Math.random() - 0.5) * 3, m.ty + 0.6, m.tz + (Math.random() - 0.5) * 3,
        (Math.random() - 0.5) * 3, 3 + Math.random() * 6, (Math.random() - 0.5) * 3,
        0.7 + Math.random() * 0.5, 3.2, -3, 0.3, 1, 0.4, 0.08, 0.8, 0.2, 0.02, 0);
    }
    if (m.water) {
      try { (this.game as any).fx?.emit?.('waterSplash', this.tmpV, { speed: 18, intensity: 1.2 }); } catch { /* fx optional */ }
    }
    this.makeCrater(m);
  }

  private makeCrater(m: Meteor) {
    let c = this.craters.find((v) => !v.active);
    if (!c) { // recycle the oldest
      c = this.craters[0];
      for (const v of this.craters) if (v.age > c.age) c = v;
    }
    c.active = true; c.x = m.tx; c.z = m.tz; c.y = m.ty + 0.15; c.age = 0;
    c.collected = false; c.radius = 5 + Math.random() * 2.5; c.seed = Math.random();
    const idx = this.craters.indexOf(c);
    this.headDummy.position.set(c.x, c.y, c.z);
    this.headDummy.scale.setScalar(c.radius);
    this.headDummy.rotation.set(0, c.seed * Math.PI * 2, 0);
    this.headDummy.updateMatrix();
    this.cratersMesh.setMatrixAt(idx, this.headDummy.matrix);
    this.craterInfo[idx * 3] = 1; this.craterInfo[idx * 3 + 1] = 0; this.craterInfo[idx * 3 + 2] = c.seed;
    this.craterDirty = true;
  }

  private updateCraters(dt: number) {
    const p = this.game.player.position;
    let any = false;
    for (let i = 0; i < CRATER_MAX; i++) {
      const c = this.craters[i];
      if (!c.active) continue;
      any = true;
      c.age += dt;
      if (c.age >= CRATER_TTL) {
        c.active = false;
        this.headDummy.position.set(0, -999, 0); this.headDummy.scale.setScalar(0.001);
        this.headDummy.rotation.set(0, 0, 0); this.headDummy.updateMatrix();
        this.cratersMesh.setMatrixAt(i, this.headDummy.matrix);
        this.craterInfo[i * 3] = 0;
        this.craterDirty = true;
        continue;
      }
      const lifeFrac = 1 - c.age / CRATER_TTL;
      if (this.craterInfo[i * 3] !== lifeFrac || this.craterInfo[i * 3 + 1] !== (c.collected ? 1 : 0)) {
        this.craterInfo[i * 3] = lifeFrac;
        this.craterInfo[i * 3 + 1] = c.collected ? 1 : 0;
        this.craterInfo[i * 3 + 2] = c.seed;
      }
      if (!c.collected && c.age > 0.4 && Math.hypot(p.x - c.x, p.z - c.z) < COLLECT_DIST && Math.abs(p.y - c.y) < 4) {
        c.collected = true;
        this.collected++;
        this.game.bus.emit('cash', { amount: COLLECT_REWARD, reason: 'METEOR CRATER' });
        try { (this.game as any).floaters?.spawn?.(`+$${COLLECT_REWARD}`, this.tmpV.set(c.x, c.y + 1.5, c.z), '#ffb13d'); } catch { /* optional */ }
        this.craterInfo[i * 3 + 1] = 1;
      }
      if (Math.hypot(p.x - c.x, p.z - c.z) < 150) this.game.frameBlips.push({ x: c.x, z: c.z, color: c.collected ? '#8a8a8a' : '#ff9a3d', size: c.collected ? 6 : 9 });
    }
    (this.craterGeo.getAttribute('aInfo') as THREE.InstancedBufferAttribute).needsUpdate = true;
    if (this.craterDirty) {
      this.craterDirty = false;
      this.cratersMesh.instanceMatrix.needsUpdate = true;
    }
    this.cratersMesh.visible = any;
  }

  update(dt: number) {
    if (dt <= 0) return;
    if (!this.active) {
      this.nextAuto -= dt;
      if (this.nextAuto <= 0) this.start();
    } else {
      this.elapsed += dt;
      if (this.spawned < TOTAL) {
        this.spawnT -= dt;
        if (this.spawnT <= 0) {
          this.spawnMeteor();
          this.spawnT = DURATION / TOTAL;
        }
      }
      if (this.elapsed >= DURATION + 4 && this.meteors.every((m) => !m.active)) {
        this.active = false;
        this.nextAuto = 1200 + (Math.random() - 0.5) * 600; // ~once per 20 minutes
      }
    }

    // meteors in flight
    let anyHead = false;
    for (let i = 0; i < this.meteors.length; i++) {
      const m = this.meteors[i];
      if (!m.active) {
        if (this.heads.visible) {
          this.headDummy.position.set(0, -999, 0); this.headDummy.scale.setScalar(0.001); this.headDummy.rotation.set(0, 0, 0);
          this.headDummy.updateMatrix(); this.heads.setMatrixAt(i, this.headDummy.matrix);
        }
        continue;
      }
      anyHead = true;
      m.age += dt;
      m.vy -= GRAV * dt;
      m.x += m.vx * dt; m.y += m.vy * dt; m.z += m.vz * dt;
      m.trailAcc += dt;
      while (m.trailAcc > 0.012) {
        m.trailAcc -= 0.012;
        this.spawnP(m.x, m.y, m.z, -m.vx * 0.05 + (Math.random() - 0.5) * 3, -m.vy * 0.05 + (Math.random() - 0.5) * 3, -m.vz * 0.05 + (Math.random() - 0.5) * 3,
          0.45 + Math.random() * 0.4, 2.2 + Math.random() * 1.8, 2, 0.5, 1, 0.62, 0.18, 1, 0.38, 0.05, Math.random() < 0.35 ? 1 : 0);
      }
      this.game.frameBlips.push({ x: m.tx, z: m.tz, color: '#ff7a2a', size: 9 });
      // orient head along velocity, stretch it into a streak
      this.headDummy.position.set(m.x, m.y, m.z);
      this.headDummy.lookAt(m.x + m.vx, m.y + m.vy, m.z + m.vz);
      const heat = Math.min(1, m.age / 0.4);
      this.headDummy.scale.set(1.1 - 0.4 * heat, 1.1 - 0.4 * heat, 3 + 2.2 * heat);
      this.headDummy.updateMatrix();
      this.heads.setMatrixAt(i, this.headDummy.matrix);
      if (m.y <= m.ty + 0.4 || m.age > m.flight + 0.4) this.impact(m);
    }
    this.heads.instanceMatrix.needsUpdate = true;
    this.heads.visible = anyHead;

    // particle pool
    this.alive = 0;
    for (let i = 0; i < N; i++) {
      if (this.life[i] <= 0) continue;
      this.alive++;
      this.life[i] -= dt;
      if (this.life[i] <= 0) { this.kill(i); continue; }
      this.vel[i * 3 + 1] += this.grav[i] * dt;
      const damp = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= damp; this.vel[i * 3 + 1] *= damp; this.vel[i * 3 + 2] *= damp;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      this.dat[i * 3] = this.life[i] / this.maxLife[i];
      this.dat[i * 3 + 1] = this.pSize[i];
      this.dat[i * 3 + 2] = this.twinkle[i];
    }
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aCol') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aColB') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aDat') as THREE.BufferAttribute).needsUpdate = true;
    (this.points.material as THREE.ShaderMaterial).uniforms.uTime.value = this.game.time;
    (this.points.material as THREE.ShaderMaterial).uniforms.uPR.value = this.game.gfx.renderer.getPixelRatio();
    this.points.visible = this.alive > 0;

    if (this.lightT < 1) {
      this.lightT += dt;
      this.light.intensity = this.lightPeak * Math.exp(-this.lightT * 6);
      if (this.lightT >= 1) this.light.intensity = 0;
    }

    this.updateCraters(dt);
  }
}
