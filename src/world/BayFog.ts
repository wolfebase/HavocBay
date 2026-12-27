/**
 * S337 - The Bay Fog. Once every 4th in-game morning (06:00-09:00, or
 * `(game as any).bayFog.start()`) a thick fog bank rolls in from the sea
 * over the bay and pier: one scrolling-noise fog-sheet mesh plus a pooled
 * mist Points cloud hug the waterline, nav lamps stay lit through it, and
 * three lost boats blip for the player to flare and guide home to the pier.
 * Standing in the fog drains health slowly. Registered on `game.bayFog`.
 * Draws: 1 fog sheet + 1 mist Points + 1 instanced boat set.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const CX = 262, CZ = 700; // fog-bank centre (south of the pier)
const PIER_X = 262, PIER_Z = 640;
const ROLL_T = 120, GUIDE_T = 360, LIFT_T = 60;
const N_MIST = 2000;
const BOAT_SPOTS: [number, number][] = [[112, 652], [382, 692], [262, 812]];

type Phase = 'idle' | 'rolling' | 'guide' | 'lifting';

interface LostBoat {
  x: number; z: number; yaw: number; phase: number;
  state: 'lost' | 'guided' | 'docked'; t: number; fromX: number; fromZ: number;
}

const easeIO = (t: number) => t * t * (3 - 2 * t);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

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
  const c = new THREE.Color(hex), n = g.attributes.position.count, a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

function softDot(): THREE.Texture {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 31);
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.55, 'rgba(255,255,255,0.55)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad; ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class BayFog implements System {
  private group = new THREE.Group();
  private sheet!: THREE.Mesh;
  private sheetMat!: THREE.ShaderMaterial;
  private mist!: THREE.Points;
  private mistMat!: THREE.PointsMaterial;
  private boats!: THREE.InstancedMesh;
  private flare!: THREE.PointLight;
  private phase: Phase = 'idle';
  private elapsed = 0;
  private density = 0;
  private guideLeft = 0;
  private boatsLost: LostBoat[] = [];
  private mistPos = new Float32Array(N_MIST * 3);
  private mistBase = new Float32Array(N_MIST * 3);
  private mistPh = new Float32Array(N_MIST);
  private aiming = -1; // index of boat being flared, -1 none
  private aimYaw = 0;
  private holdT = 0;
  private guided = 0;
  private fogSoak = 0;
  private prevTod: number;
  private day = 0;
  private morningEligible = false;
  private tmp = new THREE.Object3D();
  private status!: HTMLElement;
  /** 1 = full speed, 0.5 = fogged. Other boat systems may read this. */
  slowFactor = 1;

  constructor(private game: Game) {
    (game as any).bayFog = this;
    this.prevTod = game.gfx.timeOfDay;
    this.morningEligible = this.prevTod >= 6 && this.prevTod < 9 && this.day % 4 === 0;
    this.group.name = 'bay-fog';
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.sheet = this.buildSheet();
    this.group.add(this.sheet);
    this.mist = this.buildMist();
    this.group.add(this.mist);
    this.boats = this.buildBoats();
    this.group.add(this.boats);
    this.flare = new THREE.PointLight(0xffc36a, 0, 40, 1.6);
    this.flare.visible = false;
    game.gfx.scene.add(this.flare);
    const ui = document.getElementById('ui');
    if (ui) {
      this.status = document.createElement('div');
      this.status.className = 'panel';
      this.status.style.cssText = 'position:absolute;left:34px;bottom:110px;font-size:18px;font-weight:700;letter-spacing:1px;color:#cfe6ff;background:rgba(10,25,45,.55);padding:6px 12px;border-radius:8px;display:none;pointer-events:none;';
      ui.appendChild(this.status);
    }
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.group.visible, phase: this.phase,
      density: +this.density.toFixed(2), guided: this.guided, lost: this.boatsLost.filter((b) => b.state === 'lost').length,
      guideLeft: Math.max(0, Math.ceil(this.guideLeft)), slowFactor: +this.slowFactor.toFixed(2),
    };
  }

  /** Force the fog bank in now (test harness / cheat). */
  start(): boolean {
    if (this.phase !== 'idle') return false;
    this.trigger();
    return true;
  }

  private trigger() {
    this.morningEligible = false;
    this.phase = 'rolling'; this.elapsed = 0; this.density = 0; this.guided = 0;
    this.aiming = -1; this.holdT = 0; this.fogSoak = 0;
    this.boatsLost = BOAT_SPOTS.map(([x, z]) => ({
      x, z, yaw: Math.atan2(PIER_X - x, PIER_Z - z), phase: Math.random() * 6.28,
      state: 'lost' as const, t: 0, fromX: x, fromZ: z,
    }));
    this.group.visible = true;
    this.game.bus.emit('toast', { big: 'BAY FOG', small: 'Thick fog rolling in - light the lost boats on the blips' });
  }

  private buildSheet(): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(620, 440, 40, 28).rotateX(-Math.PI / 2);
    this.sheetMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { uTime: { value: 0 }, uDensity: { value: 0 }, uScroll: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: `
        uniform float uTime; uniform float uDensity; uniform float uScroll;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
        }
        void main() {
          vec2 p = vUv * vec2(14.0, 10.0) + vec2(uScroll * 0.7, uScroll * 0.22);
          float n = noise(p) * 0.62 + noise(p * 2.7 - uTime * 0.06) * 0.38;
          vec2 d = vUv - 0.5; float edge = smoothstep(0.5, 0.28, length(d * vec2(1.15, 1.35)));
          float a = smoothstep(0.42, 0.78, n) * edge * uDensity * 0.85;
          if (a < 0.01) discard;
          vec3 col = mix(vec3(0.72, 0.78, 0.85), vec3(0.92, 0.95, 0.98), n);
          gl_FragColor = vec4(col, a);
        }`,
    });
    const m = new THREE.Mesh(geo, this.sheetMat);
    m.name = 'bay-fog-sheet';
    m.position.set(CX, 2.2, CZ);
    m.renderOrder = 4;
    return m;
  }

  private buildMist(): THREE.Points {
    const rng = mulberry32(7701);
    for (let i = 0; i < N_MIST; i++) {
      this.mistBase[i * 3] = 40 + rng() * 440;
      this.mistBase[i * 3 + 1] = 0.6 + rng() * 4.2;
      this.mistBase[i * 3 + 2] = 545 + rng() * 320;
      this.mistPh[i] = rng() * 6.28;
      this.mistPos.set(this.mistBase.subarray(i * 3, i * 3 + 3), i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.mistPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.mistMat = new THREE.PointsMaterial({
      color: 0xdfe9f2, size: 7, map: softDot(), transparent: true, opacity: 0,
      depthWrite: false, sizeAttenuation: true,
    });
    const p = new THREE.Points(geo, this.mistMat);
    p.name = 'bay-fog-mist';
    p.frustumCulled = false;
    p.renderOrder = 5;
    return p;
  }

  private buildBoats(): THREE.InstancedMesh {
    const parts: THREE.BufferGeometry[] = [
      paint(new THREE.BoxGeometry(3.2, 1.1, 7.4).translate(0, 0.9, 0), 0x7a3b22),
      paint(new THREE.BoxGeometry(2.4, 1.2, 2.6).translate(0, 1.9, -1.2), 0xd8d2c4),
      paint(new THREE.CylinderGeometry(0.09, 0.09, 4.2, 6).translate(0, 3.4, 0.9), 0x4a4238),
      paint(new THREE.SphereGeometry(0.32, 8, 6).translate(-1.5, 1.9, 3.6), 0xff5040),
      paint(new THREE.SphereGeometry(0.32, 8, 6).translate(1.5, 1.9, 3.6), 0x40ff70),
    ];
    const mesh = new THREE.InstancedMesh(mergeGeometries(parts, false)!, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, emissive: 0xffffff, emissiveIntensity: 0.12 }), BOAT_SPOTS.length);
    mesh.name = 'bay-fog-boats';
    mesh.frustumCulled = false;
    this.tmp.scale.setScalar(0.001);
    for (let i = 0; i < BOAT_SPOTS.length; i++) { this.tmp.position.set(BOAT_SPOTS[i][0], -30, BOAT_SPOTS[i][1]); this.tmp.updateMatrix(); mesh.setMatrixAt(i, this.tmp.matrix); }
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  private inFog(x: number, z: number, y: number): boolean {
    return this.density > 0.5 && y < 7 && x > 40 && x < 480 && z > 545 && z < 870;
  }

  private updateBoats(dt: number) {
    const t = this.game.time;
    for (let i = 0; i < this.boatsLost.length; i++) {
      const b = this.boatsLost[i];
      if (b.state === 'lost') {
        this.tmp.position.set(b.x, 0.15 + Math.sin(t * 1.1 + b.phase) * 0.18, b.z);
        this.tmp.rotation.set(Math.sin(t * 0.7 + b.phase) * 0.03, b.yaw, Math.cos(t * 0.9 + b.phase) * 0.03);
        this.tmp.scale.setScalar(1);
      } else if (b.state === 'guided') {
        b.t = Math.min(1, b.t + dt / 18);
        const k = easeIO(b.t);
        this.tmp.position.set(b.fromX + (PIER_X + (i - 1) * 8 - b.fromX) * k, 0.15 + Math.sin(t * 1.2 + b.phase) * 0.12, b.fromZ + (PIER_Z + 10 - b.fromZ) * k);
        this.tmp.rotation.set(0, Math.atan2(PIER_X + (i - 1) * 8 - this.tmp.position.x, PIER_Z + 10 - this.tmp.position.z), 0);
        this.tmp.scale.setScalar(1);
        if (b.t >= 1) b.state = 'docked';
      } else {
        this.tmp.position.set(PIER_X + (i - 1) * 8, -30, PIER_Z + 10);
        this.tmp.scale.setScalar(0.001);
      }
      this.tmp.updateMatrix();
      this.boats.setMatrixAt(i, this.tmp.matrix);
    }
    this.boats.instanceMatrix.needsUpdate = true;
  }

  private tryFlare(dt: number) {
    const p = this.game.player.position;
    if (this.phase !== 'guide' || this.game.player.vehicle) { this.aiming = -1; this.holdT = 0; this.flare.visible = false; return; }
    let nearest = -1, nearestD = 7.5;
    for (let i = 0; i < this.boatsLost.length; i++) {
      if (this.boatsLost[i].state !== 'lost') continue;
      const d = Math.hypot(p.x - this.boatsLost[i].x, p.z - this.boatsLost[i].z);
      if (d < nearestD) { nearestD = d; nearest = i; }
    }
    if (nearest < 0) {
      if (this.aiming >= 0) this.game.bus.emit('toast', { big: 'FLARE FIZZED', small: 'Out of range - get close to a lost boat' });
      this.aiming = -1; this.holdT = 0; this.flare.visible = false;
      return;
    }
    if (this.aiming !== nearest) {
      this.aiming = nearest; this.holdT = 0;
      this.aimYaw = Math.atan2(PIER_X - this.boatsLost[nearest].x, PIER_Z - this.boatsLost[nearest].z);
      this.game.bus.emit('toast', { big: 'FLARE READY', small: 'A/D to aim at the pier, hold E for 2 s to light it' });
    }
    if (this.game.input.down('KeyA')) this.aimYaw += dt * 1.6;
    if (this.game.input.down('KeyD')) this.aimYaw -= dt * 1.6;
    const want = Math.atan2(PIER_X - this.boatsLost[nearest].x, PIER_Z - this.boatsLost[nearest].z);
    const err = Math.abs(((this.aimYaw - want + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
    (this.game as any).interact?.line?.('Light the flare towards the pier', 2);
    const holding = this.game.input.down('KeyE');
    this.holdT = holding && err < 0.35 ? Math.min(2, this.holdT + dt) : Math.max(0, this.holdT - dt * 2);
    this.flare.visible = true;
    this.flare.position.set(this.boatsLost[nearest].x, 4.2, this.boatsLost[nearest].z);
    this.flare.intensity = 6 + this.holdT * 7 + Math.sin(this.game.time * 22) * 1.5;
    if (this.holdT >= 2) {
      const b = this.boatsLost[nearest];
      b.state = 'guided'; b.t = 0; b.fromX = b.x; b.fromZ = b.z;
      this.aiming = -1; this.holdT = 0; this.flare.visible = false;
      this.guided++;
      const pay = 50 + Math.round(Math.random() * 8) * 5;
      this.game.bus.emit('cash', { amount: pay, reason: 'Bay fog - boat guided home' });
      this.game.bus.emit('toast', { big: 'BOAT GUIDED!', small: `Flare lit, vessel heading to the pier +${pay} dollars` });
      if (this.guided >= 3) {
        const bonus = 100 + Math.round(Math.random() * 10) * 10;
        this.game.bus.emit('cash', { amount: bonus, reason: 'Bay fog - all three boats saved' });
        const pr = (this.game as any).missions?.progress;
        if (pr) { try { pr.addRespect(1); } catch { /* respect is a nicety, not the prize */ } }
        this.game.bus.emit('toast', { big: 'ALL BOATS HOME!', small: `Bonus +${bonus} dollars and +1 respect` });
      }
    }
  }

  private updateSchedule() {
    const tod = this.game.gfx.timeOfDay;
    if (tod < this.prevTod - 12) { this.day++; this.morningEligible = false; }
    if (this.prevTod < 6 && tod >= 6) this.morningEligible = this.day % 4 === 0;
    if (tod >= 9) this.morningEligible = false;
    this.prevTod = tod;
    if (this.morningEligible && this.phase === 'idle') this.trigger();
  }

  update(dt: number) {
    if (dt <= 0) return;
    this.updateSchedule();
    if (this.phase === 'idle') {
      if (this.status) this.status.style.display = 'none';
      this.slowFactor = 1;
      (this.game as any).bayFogSlow = 1;
      return;
    }
    this.elapsed += dt;
    if (this.phase === 'rolling') {
      this.density = clamp01(this.elapsed / ROLL_T);
      if (this.density >= 1) { this.phase = 'guide'; this.guideLeft = GUIDE_T; }
    } else if (this.phase === 'guide') {
      this.guideLeft -= dt;
      if (this.guideLeft <= 0 || this.guided >= 3 && this.boatsLost.every((b) => b.state !== 'lost')) {
        this.phase = 'lifting'; this.elapsed = 0;
        if (this.guided < 3) this.game.bus.emit('toast', { big: 'FOG LIFTS', small: `${this.guided} of 3 boats guided home` });
      }
    } else {
      this.density = 1 - easeIO(clamp01(this.elapsed / LIFT_T));
      if (this.density <= 0.01) {
        this.phase = 'idle'; this.density = 0; this.group.visible = false; this.flare.visible = false;
        if (this.status) this.status.style.display = 'none';
        return;
      }
    }
    this.slowFactor = 1 - 0.5 * this.density;
    (this.game as any).bayFogSlow = this.slowFactor;

    const p = this.game.player.position;
    const near = Math.hypot(p.x - CX, p.z - CZ) < 720;
    if (near) {
      this.sheetMat.uniforms.uTime.value = this.game.time;
      this.sheetMat.uniforms.uDensity.value = this.density;
      this.sheetMat.uniforms.uScroll.value = this.game.time * 0.045;
      this.mistMat.opacity = this.density * 0.5;
      this.mist.visible = this.density > 0.05;
      for (let i = 0; i < N_MIST; i++) {
        this.mistPos[i * 3] = this.mistBase[i * 3] + Math.sin(this.game.time * 0.25 + this.mistPh[i]) * 3 + this.game.time * 0.4 % 12;
        if (this.mistPos[i * 3] > 480) this.mistPos[i * 3] -= 440;
        this.mistPos[i * 3 + 1] = this.mistBase[i * 3 + 1] + Math.sin(this.game.time * 0.6 + this.mistPh[i] * 2) * 0.35;
        this.mistPos[i * 3 + 2] = this.mistBase[i * 3 + 2] + Math.cos(this.game.time * 0.2 + this.mistPh[i]) * 2;
      }
      (this.mist.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      this.updateBoats(dt);
      this.tryFlare(dt);
      for (const b of this.boatsLost) if (b.state === 'lost') this.game.frameBlips.push({ x: b.x, z: b.z, color: '#ffd25a', size: 2 });
    }
    // Fog bite: standing in the bank costs 1 HP every 5 s.
    if (this.inFog(p.x, p.z, p.y) && !this.game.player.vehicle && !this.game.dead) {
      this.fogSoak += dt;
      if (this.fogSoak >= 5) {
        this.fogSoak = 0;
        this.game.player.health = Math.max(1, this.game.player.health - 1);
        this.game.bus.emit('toast', { big: 'CHOKING FOG', small: 'Get to lit ground - the mist is burning your lungs' });
      }
    } else this.fogSoak = 0;
    if (this.status) {
      this.status.style.display = 'block';
      this.status.textContent = this.phase === 'guide'
        ? `BAY FOG ${Math.round(this.density * 100)}% - LOST BOATS ${this.boatsLost.filter((b) => b.state === 'lost').length} - GUIDE ${Math.max(0, Math.ceil(this.guideLeft))}s`
        : `BAY FOG ${Math.round(this.density * 100)}% ${this.phase === 'rolling' ? '- ROLLING IN' : '- LIFTING'}`;
    }
  }
}
