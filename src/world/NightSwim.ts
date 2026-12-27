/**
 * S249 - The 3 AM Night-Swim. Twelve swimmers with floating paper lanterns
 * drift in a slow ring south of the pier (centre (262, 720), radius 60 m)
 * from 02:00 to 04:30, eight glowing moon jellyfish pulse under the surface
 * and a lifeguard boat circles the ring. DO: press E within 10 m of the ring
 * for a free 5-minute night swim on the existing swim path - collect 5
 * jellyfish in order (hold E for 1 s beside each; touching one without
 * holding costs 10 dollars of stings and resets it) for 150-350 dollars
 * plus +1 respect. Press E at the lifeguard boat for a 5 dollar lantern
 * (+10 HP, 30 s cooldown). Outside the window the bay is empty.
 * Perf: swimmers and lanterns are one InstancedMesh each, jellyfish one
 * Points draw, the boat one merged mesh; all work is skipped outside the
 * window or beyond 600 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { globalUniforms } from '../render/Gfx';

const CX = 262, CZ = 720, RING_R = 60, MAX_DIST = 600;
const SWIMMERS = 12, JELLY = 8, TARGETS = 5, TENTACLES = 8;
const HOLD_SECS = 1, SESSION_SECS = 300, LANTERN_COST = 5, STING_COST = 10;
const LANTERN_CD = 30;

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

function swimmerGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const torso = new THREE.CylinderGeometry(0.16, 0.2, 0.72, 8); torso.translate(0, 0.5, 0); parts.push(tint(flat(torso), 0xffffff));
  const head = new THREE.SphereGeometry(0.14, 10, 8); head.translate(0, 0.95, 0); parts.push(tint(flat(head), 0xe8b88a));
  for (const s of [-1, 1]) {
    const arm = new THREE.CylinderGeometry(0.045, 0.045, 0.55, 6);
    arm.rotateZ(Math.PI / 2 * s * 0.92); arm.translate(s * 0.32, 0.62, 0);
    parts.push(tint(flat(arm), 0xe8b88a));
  }
  return mergeGeometries(parts, false)!;
}

function boatGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const hull = new THREE.BoxGeometry(4.6, 0.7, 1.9); hull.translate(0, 0.45, 0); parts.push(tint(flat(hull), 0xf2f2f2));
  const bow = new THREE.ConeGeometry(1.05, 1.6, 4); bow.rotateX(-Math.PI / 2); bow.rotateY(Math.PI / 4); bow.scale(1, 1, 0.62);
  bow.translate(2.9, 0.45, 0); parts.push(tint(flat(bow), 0xf2f2f2));
  parts.push(box(1.6, 0.55, 1.5, -0.4, 1.05, 0, 0xd94a3d));
  parts.push(box(1.2, 0.4, 1.3, -0.4, 1.5, 0, 0x22425e));
  parts.push(box(0.5, 0.5, 0.5, -1.5, 1.1, 0, 0x8a8a8a));
  const beacon = new THREE.SphereGeometry(0.16, 8, 6); beacon.translate(-0.4, 1.85, 0); parts.push(tint(flat(beacon), 0xff3030));
  return mergeGeometries(parts, false)!;
}

export class NightSwim implements System {
  static anchor = { x: CX, z: CZ, r: 400 };
  private swimmers!: THREE.InstancedMesh;
  private lanterns!: THREE.InstancedMesh;
  private jelly!: THREE.Points;
  private boat!: THREE.Mesh;
  private hint: HTMLDivElement;
  private waterY = -0.6;
  private swPhase = new Float32Array(SWIMMERS);
  private swSpeed = new Float32Array(SWIMMERS);
  private jellyX = new Float32Array(JELLY); private jellyZ = new Float32Array(JELLY);
  private jellyPh = new Float32Array(JELLY); private jellyBase = new Float32Array(JELLY);
  private jellyPos!: THREE.BufferAttribute; private jellyPhAttr!: THREE.BufferAttribute;
  private swimming = false; private sessionLeft = 0; private collected = 0;
  private targets: number[] = []; private targetIdx = 0;
  private hold = 0; private stingCd = 0; private lanternCdUntil = 0;
  private wasActive = false; private announced = false;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion(); private euler = new THREE.Euler();
  private pos = new THREE.Vector3(); private scl = new THREE.Vector3(1, 1, 1); private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).nightSwim = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#bfeaff;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    try { const y = game.city.waterLevel(CX, CZ); if (y !== null && Number.isFinite(y)) this.waterY = y; } catch { /* sea fallback */ }
    const rng = mulberry32(249249);
    for (let i = 0; i < SWIMMERS; i++) { this.swPhase[i] = (i / SWIMMERS) * Math.PI * 2 + rng() * 0.2; this.swSpeed[i] = 0.038 + rng() * 0.02; }
    for (let i = 0; i < JELLY; i++) {
      const a = rng() * Math.PI * 2, r = 12 + rng() * 44;
      this.jellyBase[i] = a; this.jellyX[i] = CX + Math.cos(a) * r; this.jellyZ[i] = CZ + Math.sin(a) * r;
      this.jellyPh[i] = rng() * Math.PI * 2;
    }
    this.swimmers = new THREE.InstancedMesh(swimmerGeo(), mats.std({ vertexColors: true, roughness: 0.8 }), SWIMMERS);
    this.swimmers.name = 'night-swim-swimmers'; this.swimmers.frustumCulled = false; this.swimmers.visible = false;
    this.swimmers.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const suits = [0xe2575a, 0x2fb3c8, 0xf2c14e, 0x7d5fc2, 0x3fa46a, 0xe8e8e8, 0xd97a12, 0x4a90d9, 0xe86aa0, 0x39c2a5, 0x8a5ad9, 0xf2783c];
    for (let i = 0; i < SWIMMERS; i++) this.swimmers.setColorAt(i, this.tmp.setHex(suits[i]));
    if (this.swimmers.instanceColor) this.swimmers.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.swimmers);
    const lg = new THREE.SphereGeometry(0.38, 10, 8); lg.scale(1, 0.82, 1);
    this.lanterns = new THREE.InstancedMesh(lg, mats.basic({ toneMapped: false }), SWIMMERS);
    this.lanterns.name = 'night-swim-lanterns'; this.lanterns.frustumCulled = false; this.lanterns.visible = false;
    this.lanterns.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SWIMMERS; i++) this.lanterns.setColorAt(i, this.tmp.setHSL(0.08 + rng() * 0.08, 0.95, 0.62));
    if (this.lanterns.instanceColor) this.lanterns.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.lanterns);
    this.buildJelly();
    this.boat = new THREE.Mesh(boatGeo(), mats.std({ vertexColors: true, roughness: 0.6 }));
    this.boat.name = 'night-swim-lifeguard-boat'; this.boat.frustumCulled = false; this.boat.visible = false;
    game.gfx.scene.add(this.boat);
  }

  private buildJelly() {
    const n = JELLY * (1 + TENTACLES);
    const geo = new THREE.BufferGeometry();
    this.jellyPos = new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const phase = new Float32Array(n), kind = new Float32Array(n);
    for (let j = 0; j < JELLY; j++) {
      for (let k = 0; k <= TENTACLES; k++) {
        const idx = j * (1 + TENTACLES) + k;
        phase[idx] = this.jellyPh[j]; kind[idx] = k === 0 ? 1 : 0;
      }
    }
    geo.setAttribute('position', this.jellyPos);
    this.jellyPhAttr = new THREE.BufferAttribute(phase, 1);
    geo.setAttribute('aPhase', this.jellyPhAttr);
    geo.setAttribute('aBell', new THREE.BufferAttribute(kind, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: globalUniforms.uTime, uNight: globalUniforms.uNight },
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      vertexShader: `uniform float uTime; attribute float aPhase; attribute float aBell; varying float vP; varying float vBell;
        void main(){ vP = 0.5 + 0.5 * sin(uTime * 1.6 + aPhase * 6.28);
          vBell = aBell;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = mix(2.5, 30.0 * (0.7 + 0.5 * vP), aBell) * (120.0 / -mv.z);
          gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying float vP; varying float vBell;
        void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0;
          float a = smoothstep(1.0, 0.1, r) * (vBell > 0.5 ? 0.75 + 0.45 * vP : 0.35 + 0.25 * vP);
          vec3 col = mix(vec3(0.55, 0.95, 1.0), vec3(0.85, 0.6, 1.0), vP);
          gl_FragColor = vec4(col * (0.8 + 0.7 * vP), a); }`,
    });
    this.jelly = new THREE.Points(geo, mat);
    this.jelly.name = 'night-swim-jellyfish'; this.jelly.frustumCulled = false; this.jelly.renderOrder = 5; this.jelly.visible = false;
    this.game.gfx.scene.add(this.jelly);
  }

  private inWindow(): boolean { const t = this.game.gfx.timeOfDay; return t >= 2 && t < 4.5; }

  private startSwim() {
    this.swimming = true; this.sessionLeft = SESSION_SECS; this.collected = 0; this.targetIdx = 0; this.hold = 0;
    const idx = [0, 1, 2, 3, 4, 5, 6, 7];
    for (let i = idx.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp; }
    this.targets = idx.slice(0, TARGETS);
    this.game.bus.emit('toast', { big: 'NIGHT SWIM', small: `Collect ${TARGETS} jellyfish in order - hold E beside each, do not just touch them` });
  }

  private endSwim(paid: boolean) {
    if (paid && this.collected >= TARGETS) {
      const pay = 150 + 40 * (this.collected - 1);
      this.game.bus.emit('cash', { amount: pay, reason: 'night swim jellyfish' });
      try { (this.game as any).missions?.progress?.addRespect(1); } catch { /* respect is a nicety */ }
      this.game.bus.emit('toast', { big: 'ALL JELLYFISH!', small: `+${pay} dollars and +1 respect - the ring cheers` });
    } else if (this.swimming) {
      this.game.bus.emit('toast', { big: 'SWIM OVER', small: this.collected > 0 ? `${this.collected} of ${TARGETS} jellyfish - no pay this time` : 'No jellyfish collected' });
    }
    this.swimming = false; this.hold = 0;
  }

  debug() {
    return { active: this.wasActive, visible: this.swimmers.visible, swimmers: this.swimmers.visible ? SWIMMERS : 0,
      jellyfish: this.jelly.visible ? JELLY : 0, swimming: this.swimming, collected: this.collected, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    const active = this.inWindow() && dist <= MAX_DIST;
    if (!active) {
      if (this.wasActive) { this.hint.style.opacity = '0'; if (this.swimming) this.endSwim(false); }
      this.swimmers.visible = this.lanterns.visible = this.jelly.visible = this.boat.visible = false;
      this.wasActive = false; this.announced = false;
      return;
    }
    this.wasActive = true;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'THE 3 AM NIGHT-SWIM', small: 'A lantern ring drifts in the bay - press E by the ring to swim free' }); }
    const t = g.time, wy = this.waterY;
    this.swimmers.visible = this.lanterns.visible = this.jelly.visible = this.boat.visible = true;
    const radial = Math.hypot(p.x - CX, p.z - CZ);
    // Swimmers + lanterns on the ring.
    for (let i = 0; i < SWIMMERS; i++) {
      const a = this.swPhase[i] + t * this.swSpeed[i];
      const r = RING_R + Math.sin(t * 0.4 + i * 1.7) * 2.2;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const bob = Math.sin(t * 1.8 + this.swPhase[i] * 5) * 0.08;
      this.euler.set(0.35 + Math.sin(t * 2.1 + i) * 0.07, -a, Math.sin(t * 1.3 + i * 2) * 0.08);
      this.quat.setFromEuler(this.euler);
      this.mat.compose(this.pos.set(x, wy + 0.42 + bob, z), this.quat, this.scl.set(1, 1, 1));
      this.swimmers.setMatrixAt(i, this.mat);
      const lx = x + Math.cos(a + Math.PI / 2) * 1.4, lz = z + Math.sin(a + Math.PI / 2) * 1.4;
      const ls = 0.85 + Math.sin(t * 2.4 + i * 3) * 0.12;
      this.mat.compose(this.pos.set(lx, wy + 0.32 + Math.sin(t * 1.7 + i * 2.3) * 0.06, lz), this.quat.identity(), this.scl.set(ls, ls * 0.82, ls));
      this.lanterns.setMatrixAt(i, this.mat);
    }
    this.swimmers.instanceMatrix.needsUpdate = true;
    this.lanterns.instanceMatrix.needsUpdate = true;
    // Jellyfish drift slowly around their base radii.
    const arr = this.jellyPos.array as Float32Array;
    for (let j = 0; j < JELLY; j++) {
      const a = this.jellyBase[j] + Math.sin(t * 0.05 + this.jellyPh[j]) * 0.35;
      const rr = 12 + ((j * 17) % 45) + Math.sin(t * 0.12 + j * 2) * 3;
      this.jellyX[j] = CX + Math.cos(a) * rr; this.jellyZ[j] = CZ + Math.sin(a) * rr;
      const pulse = 0.5 + 0.5 * Math.sin(t * 1.6 + this.jellyPh[j] * 6.28);
      const bellY = wy + 0.18 + pulse * 0.22;
      const base = j * (1 + TENTACLES);
      arr[base * 3] = this.jellyX[j]; arr[base * 3 + 1] = bellY; arr[base * 3 + 2] = this.jellyZ[j];
      for (let k = 1; k <= TENTACLES; k++) {
        const ta = (k / TENTACLES) * Math.PI * 2;
        arr[(base + k) * 3] = this.jellyX[j] + Math.cos(ta + t * 0.6) * 0.22;
        arr[(base + k) * 3 + 1] = bellY - 0.35 - pulse * 0.3 - (k % 3) * 0.08;
        arr[(base + k) * 3 + 2] = this.jellyZ[j] + Math.sin(ta + t * 0.6) * 0.22;
      }
    }
    this.jellyPos.needsUpdate = true;
    // Lifeguard boat circles just outside the ring.
    const ba = t * 0.032 + 1.2;
    const bx = CX + Math.cos(ba) * (RING_R + 14), bz = CZ + Math.sin(ba) * (RING_R + 14);
    this.boat.position.set(bx, wy + 0.25 + Math.sin(t * 1.1) * 0.08, bz);
    this.boat.rotation.set(Math.sin(t * 1.2) * 0.03, -ba, Math.sin(t * 0.9 + 1) * 0.03);
    // Interactions.
    const onFoot = !g.player.vehicle;
    this.stingCd = Math.max(0, this.stingCd - dt);
    this.lanternCdUntil = Math.max(0, this.lanternCdUntil - dt);
    const nearRing = onFoot && Math.abs(radial - RING_R) <= 10;
    const nearBoat = onFoot && Math.hypot(p.x - bx, p.z - bz) < 6;
    let target = -1, targetD = Infinity;
    if (this.swimming && this.targetIdx < this.targets.length) {
      target = this.targets[this.targetIdx];
      targetD = Math.hypot(p.x - this.jellyX[target], p.z - this.jellyZ[target]);
      g.frameBlips.push({ x: this.jellyX[target], z: this.jellyZ[target], color: '#7df3ff', size: 2 });
    }
    let action = '';
    if (this.swimming) {
      if (target >= 0) action = `JELLYFISH ${this.collected + 1}/${TARGETS} - HOLD E (1 s) beside the glowing one - ${Math.ceil(this.sessionLeft)}s left`;
      else action = 'NIGHT SWIM';
      this.sessionLeft -= dt;
      if (this.sessionLeft <= 0) this.endSwim(false);
    } else if (nearRing) action = 'E - Free night swim - collect 5 jellyfish';
    else if (nearBoat) action = this.lanternCdUntil > 0 ? 'Lantern ready soon' : `E - Lifeguard lantern - ${LANTERN_COST} dollars (+10 HP)`;
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
    // Jellyfish collect / sting.
    if (this.swimming && target >= 0) {
      if (targetD < 3.5 && g.input.down('KeyE')) {
        this.hold += dt;
        if (this.hold >= HOLD_SECS) {
          this.hold = 0; this.collected++; this.targetIdx++;
          g.bus.emit('toast', { big: `JELLYFISH ${this.collected}/${TARGETS}`, small: this.collected >= TARGETS ? 'A gentle glow settles in your hands' : 'Caught gently - on to the next one' });
          if (this.collected >= TARGETS) this.endSwim(true);
        }
      } else if (targetD < 2.2 && this.stingCd <= 0) {
        this.stingCd = 2.5; this.hold = 0;
        g.bus.emit('cash', { amount: -STING_COST, reason: 'jellyfish sting' });
        g.shake += 0.35;
        g.bus.emit('toast', { big: 'STUNG!', small: `-${STING_COST} dollars of stings - hold E to catch it gently` });
      } else this.hold = Math.max(0, this.hold - dt * 2);
    } else this.hold = 0;
    if (g.input.pressed('KeyE') && onFoot && !this.swimming) {
      if (nearRing) this.startSwim();
      else if (nearBoat && this.lanternCdUntil <= 0) {
        if (g.player.cash < LANTERN_COST) g.bus.emit('toast', { big: 'NO CASH', small: `A lantern costs ${LANTERN_COST} dollars` });
        else {
          g.bus.emit('cash', { amount: -LANTERN_COST, reason: 'lifeguard lantern' });
          g.player.health = Math.min(100, g.player.health + 10);
          this.lanternCdUntil = LANTERN_CD;
          g.bus.emit('toast', { big: 'LANTERN LIT', small: '+10 HP - the ring glows a little brighter' });
        }
      }
    }
  }
}
