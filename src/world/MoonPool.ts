/**
 * S141 - The Moon Pool. A 40 x 24 m shallow lagoon ringed by boulders just
 * south of the pier head at (262, 700), with a timber jetty, a changing hut,
 * 2 lifeguards and 8 night swimmers. At night the water glows: 1500 plankton
 * motes drift on currents, moon-path sparkles shimmer on the surface and a
 * soft blue light fades with globalUniforms.uNight. By day it is plain
 * seawater and empty.
 * DO: press E at the jetty for a 10 dollar night swim pass, then collect 5
 * glowing pearl motes (hold E for 2 s each) before 04:00 for 100-250 dollars.
 * Press E at the hut for a 5 dollar torch that lights the water for 10 minutes.
 * Perf: one merged kit mesh, one InstancedMesh for people, one Points pool
 * for plankton + sparkles, one InstancedMesh for pearls. Skipped beyond
 * 600 m and all motes/swimmers hidden by day.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';

const CX = 262, CZ = 700, HW = 20, HD = 12, MAX_DIST = 600;
const MOTE_N = 1500, SPARK_N = 220, PEARL_N = 5, PEOPLE = 10;
const PASS_COST = 10, TORCH_COST = 5, HOLD_SECS = 2, TORCH_SECS = 600;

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
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number, ry = 0): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}
function personGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.CylinderGeometry(0.17, 0.21, 0.78, 8); body.translate(0, 0.85, 0); parts.push(tint(flat(body), 0xffffff));
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 1.38, 0); parts.push(tint(flat(head), 0xe8b88a));
  for (const s of [-1, 1]) {
    const arm = new THREE.CylinderGeometry(0.05, 0.05, 0.55, 6); arm.rotateZ(s * 0.35); arm.translate(s * 0.27, 1.0, 0);
    parts.push(tint(flat(arm), 0xe8b88a));
    const leg = new THREE.CylinderGeometry(0.07, 0.06, 0.5, 6); leg.translate(s * 0.11, 0.25, 0);
    parts.push(tint(flat(leg), 0x33415c));
  }
  return mergeGeometries(parts, false)!;
}

export class MoonPool implements System {
  readonly position = new THREE.Vector3(CX, 0, CZ);
  private kit!: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private motes!: THREE.Points;
  private pearls!: THREE.InstancedMesh;
  private light = new THREE.PointLight(0x66c8ff, 0, 90, 1.6);
  private hint: HTMLDivElement;
  private waterY = -0.6;
  private moteX = new Float32Array(MOTE_N); private moteY = new Float32Array(MOTE_N);
  private moteZ = new Float32Array(MOTE_N); private motePh = new Float32Array(MOTE_N);
  private motePos!: THREE.BufferAttribute; private motePhAttr!: THREE.BufferAttribute;
  private moteMat!: THREE.ShaderMaterial;
  private px = new Float32Array(PEOPLE); private pz = new Float32Array(PEOPLE);
  private pYaw = new Float32Array(PEOPLE); private pPh = new Float32Array(PEOPLE);
  private pearlX = new Float32Array(PEARL_N); private pearlZ = new Float32Array(PEARL_N);
  private pearlTaken = new Uint8Array(PEARL_N); private pearlHold = 0; private pearlNear = -1;
  private swimming = false; private collected = 0; private announced = false; private wasActive = false;
  private torchUntil = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).moonPool = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfeaff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = game.city.waterLevel(CX, CZ); if (y !== null && Number.isFinite(y)) this.waterY = y; } catch { /* sea fallback */ }
    const rng = mulberry32(141141);
    this.buildKit();
    // People: 2 lifeguards on posts (0,1), 8 swimmers (2..9).
    this.people = new THREE.InstancedMesh(personGeo(), mats.std({ vertexColors: true, roughness: 0.8 }), PEOPLE);
    this.people.name = 'moon-pool-people'; this.people.frustumCulled = false; this.people.visible = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const coats = [0xffffff, 0xffffff, 0x2fb3c8, 0xe2575a, 0xf2c14e, 0x7d5fc2, 0x3fa46a, 0xe8e8e8, 0xd97a12, 0x4a90d9];
    for (let i = 0; i < PEOPLE; i++) {
      this.pPh[i] = rng() * Math.PI * 2;
      this.tmp.setHex(coats[i]); this.people.setColorAt(i, this.tmp);
    }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.people);
    // Plankton + moon-path sparkles in one Points pool.
    const geo = new THREE.BufferGeometry();
    this.motePos = new THREE.BufferAttribute(new Float32Array(MOTE_N * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const arr = this.motePos.array as Float32Array;
    const phase = new Float32Array(MOTE_N), spark = new Float32Array(MOTE_N);
    for (let i = 0; i < MOTE_N; i++) {
      const isSpark = i >= MOTE_N - SPARK_N;
      this.moteX[i] = CX + (rng() * 2 - 1) * HW; this.moteZ[i] = CZ + (rng() * 2 - 1) * HD;
      this.moteY[i] = isSpark ? 0.06 : 0.15 + rng() * 0.5;
      this.motePh[i] = rng() * Math.PI * 2; phase[i] = this.motePh[i]; spark[i] = isSpark ? 1 : 0;
      arr[i * 3] = this.moteX[i]; arr[i * 3 + 1] = this.waterY + this.moteY[i]; arr[i * 3 + 2] = this.moteZ[i];
    }
    geo.setAttribute('position', this.motePos);
    this.motePhAttr = new THREE.BufferAttribute(phase, 1);
    geo.setAttribute('aPhase', this.motePhAttr);
    geo.setAttribute('aSpark', new THREE.BufferAttribute(spark, 1));
    this.moteMat = new THREE.ShaderMaterial({
      uniforms: { uNight: globalUniforms.uNight, uTime: globalUniforms.uTime },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uTime; attribute float aPhase; attribute float aSpark; varying float vTw; varying float vSpark;
        void main(){ vTw = 0.55 + 0.45 * sin(uTime * 2.4 + aPhase * 6.28);
          vSpark = aSpark;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = mix(3.0, 5.0, aSpark) * (140.0 / -mv.z);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vTw; varying float vSpark;
        void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0;
          float a = smoothstep(1.0, 0.15, r) * vTw;
          vec3 col = mix(vec3(0.35, 1.0, 0.85), vec3(0.75, 0.92, 1.0), vSpark);
          gl_FragColor = vec4(col * (0.7 + 0.6 * vTw), a * 0.9); }`,
    });
    this.motes = new THREE.Points(geo, this.moteMat);
    this.motes.name = 'moon-pool-plankton'; this.motes.frustumCulled = false; this.motes.renderOrder = 5; this.motes.visible = false;
    game.gfx.scene.add(this.motes);
    // Pearls: glowing spheres, hidden until a pass starts.
    const pgeo = new THREE.SphereGeometry(0.22, 12, 10);
    this.pearls = new THREE.InstancedMesh(pgeo, mats.std({ color: 0x9ff5e0, emissive: 0x2affd8, emissiveIntensity: 1.6, roughness: 0.3 }), PEARL_N);
    this.pearls.name = 'moon-pool-pearls'; this.pearls.frustumCulled = false; this.pearls.visible = false;
    this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0);
    for (let i = 0; i < PEARL_N; i++) this.pearls.setMatrixAt(i, this.mat);
    game.gfx.scene.add(this.pearls);
    this.light.position.set(CX, this.waterY + 4, CZ);
    game.gfx.scene.add(this.light);
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [], wy = this.waterY, rng = mulberry32(99);
    // Lagoon water surface (slightly above the sea so the glow reads).
    const surf = new THREE.PlaneGeometry(HW * 2, HD * 2); surf.rotateX(-Math.PI / 2); surf.translate(CX, wy + 0.06, CZ);
    parts.push(tint(flat(surf), 0x0e4a5e));
    // Boulder ring on an ellipse.
    for (let k = 0; k < 34; k++) {
      const a = (k / 34) * Math.PI * 2, r = 1 + rng() * 0.5;
      const x = CX + Math.cos(a) * (HW + 1.4) * r, z = CZ + Math.sin(a) * (HD + 1.2) * r;
      const rock = new THREE.IcosahedronGeometry(1.3 + rng() * 0.9, 0);
      rock.scale(1, 0.62 + rng() * 0.25, 1); rock.rotateY(rng() * 3); rock.translate(x, wy + 0.5, z);
      parts.push(tint(flat(rock), rng() < 0.5 ? 0x6f6f6a : 0x7d8078));
    }
    // Rope fence posts + rails along the north and south rims.
    for (const sz of [-1, 1]) for (let x = CX - HW; x <= CX + HW + 0.1; x += 5) {
      parts.push(box(0.16, 1.0, 0.16, x, wy + 0.5, CZ + sz * (HD + 1.4), 0x8a6a42));
      parts.push(box(0.14, 0.14, 0.14, x, wy + 1.0, CZ + sz * (HD + 1.4), 0xd8c88a));
    }
    parts.push(box(HW * 2, 0.08, 0.08, CX, wy + 0.85, CZ - (HD + 1.4), 0xc9b083));
    parts.push(box(HW * 2, 0.08, 0.08, CX, wy + 0.85, CZ + (HD + 1.4), 0xc9b083));
    // Jetty: planks north from the lagoon edge (z 676..690).
    for (let z = 676; z <= 690; z += 1.1) parts.push(box(2.4, 0.12, 0.9, CX, wy + 1.05, z, 0xa07a4e));
    for (const dx of [-1.05, 1.05]) for (let z = 678; z <= 690; z += 4) parts.push(box(0.22, 1.1, 0.22, CX + dx, wy + 0.5, z, 0x7a5c36));
    // Changing hut on the north shore at (240, 688), door facing the lagoon (+z).
    const hx = 240, hz = 688;
    parts.push(box(5, 2.6, 0.25, hx, wy + 1.3, hz - 1.6, 0x9a7a52));
    parts.push(box(0.25, 2.6, 3.2, hx - 2.4, wy + 1.3, hz, 0x8a6a44));
    parts.push(box(0.25, 2.6, 3.2, hx + 2.4, wy + 1.3, hz, 0x8a6a44));
    parts.push(box(2.2, 2.6, 0.2, hx - 1.4, wy + 1.3, hz + 1.6, 0x9a7a52));
    parts.push(box(2.2, 2.6, 0.2, hx + 1.4, wy + 1.3, hz + 1.6, 0x9a7a52));
    const roof = new THREE.BoxGeometry(6.2, 0.18, 4.6); roof.rotateX(-0.18); roof.translate(hx, wy + 2.85, hz);
    parts.push(tint(flat(roof), 0xc94f3d));
    parts.push(box(1.0, 2.4, 0.1, hx, wy + 1.2, hz + 1.7, 0x5a3d22));
    // Lifeguard posts.
    for (const [x, z] of [[CX - HW - 1, CZ - 4], [CX + HW + 1, CZ + 4]] as [number, number][]) {
      parts.push(box(0.3, 1.5, 0.3, x, wy + 0.75, z, 0xd8d8d8));
      parts.push(box(1.1, 0.12, 0.5, x, wy + 1.6, z, 0xd8d8d8));
      parts.push(box(0.12, 0.12, 1.1, x, wy + 1.6, z, 0xd8d8d8));
      parts.push(box(0.5, 0.08, 0.35, x, wy + 2.05, z, 0xe2575a));
    }
    this.kit = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9, emissive: 0x061c28, emissiveIntensity: 0.5 }));
    this.kit.name = 'moon-pool-kit'; this.kit.frustumCulled = false;
    this.game.gfx.scene.add(this.kit);
  }

  private night(): boolean { const t = this.game.gfx.timeOfDay; return t >= 19 || t < 4; }
  private inLagoon(x: number, z: number): boolean { return Math.abs(x - CX) <= HW && Math.abs(z - CZ) <= HD; }
  private spawnPearls() {
    const rng = mulberry32((Math.random() * 1e9) | 0);
    for (let i = 0; i < PEARL_N; i++) {
      this.pearlX[i] = CX + (rng() * 2 - 1) * (HW - 3); this.pearlZ[i] = CZ + (rng() * 2 - 1) * (HD - 3);
      this.pearlTaken[i] = 0;
    }
    this.collected = 0; this.pearlHold = 0; this.pearlNear = -1;
  }
  private endPass(paid: boolean) {
    if (paid && this.collected >= PEARL_N) {
      const pay = 100 + this.collected * 30;
      this.game.bus.emit('cash', { amount: pay, reason: 'moon pool pearls' });
      this.game.bus.emit('toast', { big: 'ALL 5 PEARLS!', small: `+${pay} dollars - the lagoon glows on` });
    } else if (this.collected > 0) {
      const pay = this.collected * 30;
      this.game.bus.emit('cash', { amount: pay, reason: 'moon pool pearls' });
      this.game.bus.emit('toast', { big: 'SWIM DONE', small: `${this.collected} pearls - +${pay} dollars` });
    }
    this.swimming = false; this.pearls.visible = false;
  }

  debug() {
    return { active: this.wasActive, visible: this.kit.visible, motes: this.motes.visible ? MOTE_N : 0, swimming: this.swimming, pearls: this.collected, torch: this.game.time < this.torchUntil, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const near = dist <= MAX_DIST, night = this.night();
    this.kit.visible = this.people.visible = this.motes.visible = near && night;
    this.wasActive = near && night;
    if (!near) { this.hint.style.opacity = '0'; return; }
    if (!night) { this.hint.style.opacity = '0'; if (this.swimming) this.endPass(false); return; }
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE MOON POOL', small: 'Press E at the jetty for a 10 dollar night swim pass' }); }
    const t = g.time;
    // Light fades with uNight; torch adds a boost while the player is close.
    const torch = t < this.torchUntil;
    this.light.intensity = globalUniforms.uNight.value * 60 * (torch && dist < 120 ? 1.8 : 1);
    this.light.visible = this.light.intensity > 1;
    // Plankton currents: slow ellipse drift, wrap inside the lagoon.
    const arr = this.motePos.array as Float32Array;
    for (let i = 0; i < MOTE_N; i++) {
      const spark = i >= MOTE_N - SPARK_N;
      this.moteX[i] += Math.sin(t * 0.25 + this.motePh[i]) * dt * (spark ? 0.15 : 0.7);
      this.moteZ[i] += Math.cos(t * 0.2 + this.motePh[i] * 1.7) * dt * (spark ? 0.1 : 0.55);
      if (this.moteX[i] < CX - HW) this.moteX[i] += HW * 2; else if (this.moteX[i] > CX + HW) this.moteX[i] -= HW * 2;
      if (this.moteZ[i] < CZ - HD) this.moteZ[i] += HD * 2; else if (this.moteZ[i] > CZ + HD) this.moteZ[i] -= HD * 2;
      arr[i * 3] = this.moteX[i]; arr[i * 3 + 1] = this.waterY + this.moteY[i] + Math.sin(t * 1.2 + this.motePh[i] * 5) * 0.04;
      arr[i * 3 + 2] = this.moteZ[i];
    }
    this.motePos.needsUpdate = true;
    // People: lifeguards stand on posts; swimmers loop the lagoon.
    for (let i = 0; i < PEOPLE; i++) {
      if (i < 2) {
        const x = i === 0 ? CX - HW - 1 : CX + HW + 1, z = i === 0 ? CZ - 4 : CZ + 4;
        this.euler.set(0, i === 0 ? 0.6 : -0.6, Math.sin(t * 1.3 + this.pPh[i]) * 0.04);
        this.pos.set(x, this.waterY + 1.72, z);
      } else {
        const k = (i - 2) / 8, a = t * (0.12 + k * 0.03) + this.pPh[i];
        this.px[i] = CX + Math.cos(a) * (HW - 4 - k * 3); this.pz[i] = CZ + Math.sin(a) * (HD - 3.5 - k * 2);
        this.euler.set(0.5 + Math.sin(t * 2 + this.pPh[i]) * 0.08, Math.atan2(-Math.sin(a), Math.cos(a)), Math.sin(t * 3 + this.pPh[i]) * 0.1);
        this.pos.set(this.px[i], this.waterY + 0.35 + Math.sin(t * 2.2 + this.pPh[i]) * 0.06, this.pz[i]);
      }
      this.quat.setFromEuler(this.euler); this.mat.compose(this.pos, this.quat, this.scl);
      this.people.setMatrixAt(i, this.mat);
    }
    this.people.instanceMatrix.needsUpdate = true;
    // Pearl pulse + blips.
    if (this.swimming) {
      for (let i = 0; i < PEARL_N; i++) {
        if (this.pearlTaken[i]) { this.mat.makeScale(0.001, 1, 0.001).setPosition(0, -999, 0); }
        else {
          const s = 1 + Math.sin(t * 4 + i) * 0.15;
          this.mat.compose(this.pos.set(this.pearlX[i], this.waterY + 0.45 + Math.sin(t * 2 + i) * 0.12, this.pearlZ[i]), this.quat.identity(), this.scl.setScalar(s));
        }
        this.pearls.setMatrixAt(i, this.mat);
        if (!this.pearlTaken[i]) g.frameBlips.push({ x: this.pearlX[i], z: this.pearlZ[i], color: '#5ff5dc', size: 2 });
      }
      this.pearls.instanceMatrix.needsUpdate = true;
      this.pearls.visible = true;
    }
    // Interactions (on foot only).
    const onFoot = !g.player.vehicle;
    const atJetty = onFoot && Math.hypot(p.x - CX, p.z - 682) < 3.2;
    const atHut = onFoot && Math.hypot(p.x - 240, p.z - 688) < 3.2;
    this.pearlNear = -1;
    if (this.swimming && onFoot && this.inLagoon(p.x, p.z)) {
      for (let i = 0; i < PEARL_N; i++) if (!this.pearlTaken[i] && Math.hypot(p.x - this.pearlX[i], p.z - this.pearlZ[i]) < 3) { this.pearlNear = i; break; }
    }
    let action = '';
    if (this.pearlNear >= 0) action = `HOLD E - Pearl mote · ${this.pearlHold.toFixed(1)}/${HOLD_SECS}s`;
    else if (atJetty) action = this.swimming ? 'Swimming - collect the 5 pearl motes' : `E - Night swim pass · ${PASS_COST} dollars`;
    else if (atHut) action = torch ? 'Torch lit' : `E - Torch rental · ${TORCH_COST} dollars`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    if (this.pearlNear >= 0) {
      if (g.input.down('KeyE')) {
        this.pearlHold += dt;
        if (this.pearlHold >= HOLD_SECS) {
          this.pearlTaken[this.pearlNear] = 1; this.collected++; this.pearlHold = 0;
          g.bus.emit('toast', { big: `PEARL ${this.collected}/5`, small: 'A glowing mote settles in your hand' });
          if (this.collected >= PEARL_N) this.endPass(true);
        }
      } else this.pearlHold = Math.max(0, this.pearlHold - dt * 2);
    } else this.pearlHold = 0;
    if (g.input.pressed('KeyE') && onFoot) {
      if (atJetty && !this.swimming) {
        if (g.player.cash < PASS_COST) g.bus.emit('toast', { big: 'NO CASH', small: `The swim pass costs ${PASS_COST} dollars` });
        else { g.bus.emit('cash', { amount: -PASS_COST, reason: 'moon pool pass' }); this.swimming = true; this.spawnPearls(); g.bus.emit('toast', { big: 'NIGHT SWIM', small: 'Collect 5 pearl motes before dawn' }); }
      } else if (atHut && !torch) {
        if (g.player.cash < TORCH_COST) g.bus.emit('toast', { big: 'NO CASH', small: `A torch costs ${TORCH_COST} dollars` });
        else { g.bus.emit('cash', { amount: -TORCH_COST, reason: 'moon pool torch' }); this.torchUntil = t + TORCH_SECS; g.bus.emit('toast', { big: 'TORCH LIT', small: 'The water glows brighter for 10 minutes' }); }
      }
    }
  }
}
