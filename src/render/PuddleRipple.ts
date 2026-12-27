/**
 * S519 - Puddle ripple: rain rings on every wet street.
 * The road decal atlas already paints puddle low spots (cell 28 in Roads.ts,
 * wet hook fills them as uWet rises); this system adds the living part:
 * expanding rain rings on those low spots, fed by ONE pooled Points draw
 * (max 300, recycled, GPU age/life in the shader - no per-frame CPU update
 * of particle state). A gold-marked patrol puddle on the z = -82 gutter
 * offers a once-per-day fill job. No roads are rebuilt and no existing
 * material is touched. Skips all spawning when uWet <= 0.3 or the camera
 * is far from the downtown candidate field.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { globalUniforms } from './Gfx';

const MAX_PARTICLES = 300;
const SPOTS = 240;
const WET_ON = 0.3;
const FIELD = 246; // candidate puddles stay inside the city grid
const PATROL_X = -74.1; // gutter of the z = -82 road, south side
const PATROL_Z = -82;
const PATROL_Y = 0.035;
const PATROL_PAY = 10;

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t ^ 14)) >>> 0) / 4294967296;
  };
}

export class PuddleRipple implements System {
  private group = new THREE.Group();
  private points!: THREE.Points;
  private mat!: THREE.ShaderMaterial;
  private ring!: THREE.Mesh;
  private disc!: THREE.Mesh;
  // candidate low spots (mirrors the gutter / wheel-rut placement in Roads.ts)
  private sx = new Float32Array(SPOTS);
  private sz = new Float32Array(SPOTS);
  private srx = new Float32Array(SPOTS);
  private srz = new Float32Array(SPOTS);
  private srot = new Float32Array(SPOTS);
  private scool = new Float32Array(SPOTS);
  // particle ring buffers
  private pos = new Float32Array(MAX_PARTICLES * 3);
  private birth = new Float32Array(MAX_PARTICLES);
  private life = new Float32Array(MAX_PARTICLES);
  private rad = new Float32Array(MAX_PARTICLES);
  private strength = new Float32Array(MAX_PARTICLES);
  private head = 0;
  private spawnAcc = 0;
  private activeCount = 0;
  private day = -1;
  private prevHour = -1;
  private doneDay = -2;
  private lastScale = -1;

  constructor(private game: Game) {
    (game as any).puddleRipple = this;
    this.group.name = 'puddle-ripple';
    game.gfx.scene.add(this.group);

    const rng = mulberry32(519519);
    for (let i = 0; i < SPOTS; i++) {
      // cells on a 4x4 lattice over the grid, one low spot per cell, gutter
      // offset (+-7.9 m) or wheel rut (+-5.3 m) on a road line like Roads.ts
      const cx = (i % 4 - 2) * 128 + 64;
      const cz = (Math.floor(i / 4) % 4 - 2) * 128 + 64;
      const along = (rng() * 2 - 1) * 56;
      const off = (rng() < 0.55 ? 7.9 : 5.3) * (rng() < 0.5 ? -1 : 1);
      let x: number, z: number;
      if (rng() < 0.5) { x = Math.round(cx / 82) * 82 + off; z = cz + along; }
      else { z = Math.round(cz / 82) * 82 + off; x = cx + along; }
      this.sx[i] = Math.max(-FIELD, Math.min(FIELD, x));
      this.sz[i] = Math.max(-FIELD, Math.min(FIELD, z));
      this.srx[i] = 0.8 + rng() * 1.5;
      this.srz[i] = 0.7 + rng() * 1.3;
      this.srot[i] = rng() * Math.PI;
    }
    for (let i = 0; i < MAX_PARTICLES; i++) { this.life[i] = 0.001; this.birth[i] = -10; this.pos[i * 3 + 1] = -50; }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aBirth', new THREE.BufferAttribute(this.birth, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aLife', new THREE.BufferAttribute(this.life, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aRad', new THREE.BufferAttribute(this.rad, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aStrength', new THREE.BufferAttribute(this.strength, 1).setUsage(THREE.DynamicDrawUsage));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 900);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: globalUniforms.uTime, uNight: globalUniforms.uNight,
        uScale: { value: 800 }, uWet: globalUniforms.uWet,
      },
      vertexShader: `
        attribute float aBirth; attribute float aLife; attribute float aRad; attribute float aStrength;
        uniform float uTime; uniform float uScale;
        varying float vFrac; varying float vStrength; varying float vAlive;
        void main(){
          float age = uTime - aBirth;
          vFrac = clamp(age / max(aLife, 0.001), 0.0, 1.0);
          vStrength = aStrength; vAlive = (age >= 0.0 && age <= aLife) ? 1.0 : 0.0;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          if (vAlive < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; }
          else {
            gl_PointSize = clamp(2.0 * aRad * uScale / max(1.0, -mv.z), 1.0, 160.0);
            gl_Position = projectionMatrix * mv;
          }
        }`,
      fragmentShader: `
        uniform float uWet; uniform float uNight;
        varying float vFrac; varying float vStrength; varying float vAlive;
        void main(){
          if (vAlive < 0.5) discard;
          float d = length(gl_PointCoord - 0.5) * 2.0;
          if (d > 1.0) discard;
          float ring = vFrac * 0.92 + 0.04;
          float band = exp(-pow((d - ring) * 14.0, 2.0));
          float discFade = (1.0 - vFrac) * 0.12;
          float alpha = (band * (1.0 - vFrac * 0.55) + discFade) * vStrength * clamp(uWet * 1.4, 0.0, 1.0);
          vec3 col = mix(vec3(0.65, 0.82, 1.0), vec3(0.55, 0.75, 1.0), uNight);
          gl_FragColor = vec4(col, alpha);
        }`,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.name = 'puddle-ripple-points';
    this.points.frustumCulled = false;
    this.points.renderOrder = 3;
    this.points.visible = false;
    this.group.add(this.points);

    // patrol puddle marker: gold ring + a disc that fills in when patrolled
    const ringGeo = new THREE.TorusGeometry(1.6, 0.07, 8, 32).rotateX(Math.PI / 2);
    this.ring = new THREE.Mesh(ringGeo, new THREE.MeshStandardMaterial({
      color: 0xffd25a, emissive: 0xffaa00, emissiveIntensity: 1.8, roughness: 0.4,
    }));
    this.ring.name = 'puddle-patrol-ring';
    this.ring.position.set(PATROL_X, PATROL_Y + 0.02, PATROL_Z);
    this.ring.renderOrder = 3;
    this.group.add(this.ring);
    const discGeo = new THREE.CircleGeometry(1.25, 20).rotateX(-Math.PI / 2);
    this.disc = new THREE.Mesh(discGeo, new THREE.MeshStandardMaterial({
      color: 0x9ec8e8, roughness: 0.05, metalness: 0.6, transparent: true, opacity: 0.55, depthWrite: false,
    }));
    this.disc.name = 'puddle-patrol-disc';
    this.disc.position.set(PATROL_X, PATROL_Y, PATROL_Z);
    this.disc.renderOrder = 2;
    this.disc.visible = false;
    this.group.add(this.disc);
  }

  private spawn(x: number, z: number, r: number, strength: number) {
    const i = this.head;
    this.head = (this.head + 1) % MAX_PARTICLES;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = 0.05; this.pos[i * 3 + 2] = z;
    this.birth[i] = globalUniforms.uTime.value;
    this.life[i] = 0.55 + Math.random() * 0.5;
    this.rad[i] = r;
    this.strength[i] = strength;
    this.activeCount++;
    const g = this.points.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.aBirth as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.aLife as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.aRad as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.aStrength as THREE.BufferAttribute).needsUpdate = true;
  }

  private fillPatrol() {
    if (this.doneDay === this.day) return;
    this.doneDay = this.day;
    this.disc.visible = true;
    this.game.bus.emit('cash', { amount: PATROL_PAY, reason: 'puddle-patrol' });
    this.game.bus.emit('toast', { big: 'PUDDLE PATROL', small: `Filled the patrol puddle - ${PATROL_PAY} dollars` });
    for (let k = 0; k < 6; k++) this.spawn(PATROL_X + (Math.random() - 0.5) * 1.4, PATROL_Z + (Math.random() - 0.5) * 1.4, 0.9 + Math.random() * 0.5, 1);
  }

  debug() {
    const wet = globalUniforms.uWet.value;
    return {
      active: wet > WET_ON, visible: this.group.visible, pointsVisible: this.points.visible,
      ripples: this.activeCount, wet: +wet.toFixed(2), patrolDone: this.doneDay === this.day,
    };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game;
    const cam = g.gfx.camera.position;
    // new in-game day when the clock wraps past midnight
    const hour = g.gfx.timeOfDay;
    if (this.prevHour >= 0 && this.prevHour > 12 && hour < 12) this.day++;
    this.prevHour = hour;
    if (this.day < 0) this.day = 0;
    // marker pulse, cheap always-on (two mesh scale writes)
    const pulse = 1 + 0.08 * Math.sin(globalUniforms.uTime.value * 3);
    this.ring.scale.set(pulse, 1, pulse);
    if (this.doneDay !== this.day && this.disc.visible) this.disc.visible = false;

    // patrol offer: nearest approach check only, no allocation
    const p = g.player.position;
    const dxp = p.x - PATROL_X, dzp = p.z - PATROL_Z;
    const inter = (g as any).interact;
    if (inter && typeof inter.offer === 'function' && dxp * dxp + dzp * dzp < 12.25 && !g.player.vehicle && !g.dead) {
      if (this.doneDay === this.day) {
        inter.offer({ id: 'puddle-patrol-done', x: PATROL_X, y: 1.2, z: PATROL_Z, r: 3.5, priority: 2, label: 'Patrol puddle filled for today', act: () => {} });
      } else {
        inter.offer({ id: 'puddle-patrol', x: PATROL_X, y: 1.2, z: PATROL_Z, r: 3.5, priority: 4, hold: 2, label: `Fill the patrol puddle (${PATROL_PAY} dollars)`, act: () => this.fillPatrol() });
      }
    }

    const wet = globalUniforms.uWet.value;
    // far from the whole candidate field: nothing to ripple
    if (cam.x * cam.x + cam.z * cam.z > 850 * 850 || wet <= WET_ON) {
      if (this.points.visible) this.points.visible = false;
      return;
    }
    // rain intensity: live weather when exposed, else wetness as the proxy
    const rainRaw = (g as any).weather?.cur?.rain;
    const rain = typeof rainRaw === 'number' ? Math.max(0, Math.min(1, rainRaw)) : wet;
    this.points.visible = true;
    // keep the point-size scale in sync with the drawing buffer (rare change)
    const h = g.gfx.renderer.domElement.height;
    if (h !== this.lastScale) {
      this.lastScale = h;
      this.mat.uniforms.uScale.value = (h * 0.5) * g.gfx.camera.projectionMatrix.elements[5];
    }
    // recycle: cooldowns tick for every spot (240 cheap checks)
    for (let i = 0; i < SPOTS; i++) if (this.scool[i] > 0) this.scool[i] -= dt;
    // spawn rain impacts near the camera, strength follows rain + wetness
    this.spawnAcc += dt * (10 + rain * 42) * (0.4 + wet * 0.6);
    const strength = 0.35 + 0.65 * Math.max(rain, wet * 0.7);
    while (this.spawnAcc >= 1) {
      this.spawnAcc -= 1;
      for (let tries = 0; tries < 6; tries++) {
        const i = (Math.random() * SPOTS) | 0;
        const dx = this.sx[i] - cam.x, dz = this.sz[i] - cam.z;
        if (dx * dx + dz * dz > 130 * 130 || this.scool[i] > 0) continue;
        this.scool[i] = 1.5 + Math.random() * 3.5;
        const a = this.srot[i], c = Math.cos(a), s = Math.sin(a);
        const lx = (Math.random() * 2 - 1) * this.srx[i], lz = (Math.random() * 2 - 1) * this.srz[i];
        this.spawn(this.sx[i] + lx * c - lz * s, this.sz[i] + lx * s + lz * c, 0.35 + Math.random() * 0.55, strength);
        break;
      }
    }
    // prune the live count for debug() without scanning every frame
    if (this.activeCount > 0 && Math.random() < dt * 2) {
      let live = 0;
      const now = globalUniforms.uTime.value;
      for (let i = 0; i < MAX_PARTICLES; i++) if (now - this.birth[i] < this.life[i]) live++;
      this.activeCount = live;
    }
  }
}
