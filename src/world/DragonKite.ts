/**
 * S55 — The Bay Dragon kite. A 30 m illuminated dragon kite flies a
 * figure-eight over the bay south of the pier every golden hour
 * (16:30–20:30): a trailing chain of 24 instanced body segments follows
 * the head along the flight path, flapping wings beat from the shoulders,
 * an additive LED spine runs down its back and a ribbon of light trails
 * behind it. Press E at the launch pad on the pier (262, 560) for 10
 * dollars and the dragon banks into a celebratory loop, spilling sky
 * lanterns. Four draws: body InstancedMesh, head, wings InstancedMesh
 * and one Points pool (spine + trail + lanterns); the pad is a merged
 * static kit. No per-frame allocations; skipped when the player is
 * > 600 m away or the window is closed.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';

const SEGS = 24;
const POOL = 420;
const START = 16.5, END = 20.5;
const MAX_DIST = 600;
const PAD = { x: 262, y: 2, z: 560 };
const LAG = 0.085; // seconds of flight-path history per segment
const COST = 10;

/** Tint a geometry with a flat vertex colour (merged kits need it). */
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class DragonKite implements System {
  readonly position = new THREE.Vector3(262, 60, 760);
  private body!: THREE.InstancedMesh;
  private head!: THREE.Mesh;
  private wings!: THREE.InstancedMesh;
  private pad!: THREE.Mesh;
  private points!: THREE.Points;
  private pGeo = new THREE.BufferGeometry();
  private pPos = new Float32Array(POOL * 3);
  private pCol = new Float32Array(POOL * 3);
  private pSize = new Float32Array(POOL);
  private pLife = new Float32Array(POOL);
  private pVel = new Float32Array(POOL * 3);
  private pMat!: THREE.ShaderMaterial;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private quat2 = new THREE.Quaternion();
  private euler = new THREE.Euler();
  private euler2 = new THREE.Euler();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private tmpCol = new THREE.Color();
  private phase = 0;
  private boost = 0; // celebratory loop timer
  private cooldown = 0;
  private wasActive = false;
  private announced = false;
  private launches = 0;
  private cursor = 0;
  private minDist = Infinity;
  private segPos = new Float32Array(SEGS * 3);
  private segYaw = new Float32Array(SEGS);
  private segPitch = new Float32Array(SEGS);

  constructor(private game: Game) {
    (game as any).dragonKite = this;

    // Body: elongated octahedron per segment, scaled by segment below.
    const segGeo = new THREE.OctahedronGeometry(1, 0);
    const segMat = mats.std({ roughness: 0.55, metalness: 0.15, emissive: 0x220a30, emissiveIntensity: 0.7 });
    this.body = new THREE.InstancedMesh(segGeo, segMat, SEGS);
    this.body.name = 'dragon-body';
    this.body.frustumCulled = false;
    this.body.visible = false;
    this.body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < SEGS; i++) {
      // Head-to-tail gradient: ember red -> gold -> teal tail.
      const t = i / (SEGS - 1);
      this.tmpCol.setHSL(0.03 + t * 0.42, 0.85, 0.55 - t * 0.08);
      this.body.setColorAt(i, this.tmpCol);
    }
    if (this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
    game.gfx.scene.add(this.body);

    // Head: snout, brow, horns, jaw and glowing eyes, one merged mesh.
    const hp: THREE.BufferGeometry[] = [];
    hp.push(tint(new THREE.ConeGeometry(0.55, 2.2, 8).rotateX(Math.PI / 2).translate(0, -0.1, 1.6), 0xd92626));
    hp.push(tint(new THREE.BoxGeometry(1.5, 1.1, 1.7).translate(0, 0.15, 0.3), 0xe8402e));
    hp.push(tint(new THREE.BoxGeometry(1.6, 0.35, 1.2).translate(0, 0.85, 0.2), 0x7a1420));
    hp.push(tint(new THREE.BoxGeometry(1.3, 0.3, 1.5).translate(0, -0.75, 0.5), 0xb81f26));
    for (const s of [-1, 1]) {
      hp.push(tint(new THREE.ConeGeometry(0.22, 1.1, 6).translate(s * 0.55, 1.15, -0.3), 0xffd23e));
      hp.push(tint(new THREE.SphereGeometry(0.18, 8, 6).translate(s * 0.85, 0.35, 1.05), 0xffe94d));
      hp.push(tint(new THREE.ConeGeometry(0.3, 1.0, 6).rotateX(-0.5).translate(s * 0.5, 0.3, -1.1), 0x8a1420));
    }
    this.head = new THREE.Mesh(mergeGeometries(hp, false)!, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.2, emissive: 0x330a10, emissiveIntensity: 0.6 }));
    this.head.name = 'dragon-head';
    this.head.frustumCulled = false;
    this.head.visible = false;
    game.gfx.scene.add(this.head);

    // Wings: two tapered, membrane-like quads in one InstancedMesh.
    const wingParts: THREE.BufferGeometry[] = [];
    const blade = new THREE.BoxGeometry(4.2, 0.08, 1.5);
    blade.translate(2.3, 0, 0);
    wingParts.push(tint(blade, 0xff7a2e));
    const tip = new THREE.BoxGeometry(1.8, 0.08, 1.1);
    tip.rotateY(-0.5); tip.translate(4.6, 0.15, -0.5);
    wingParts.push(tint(tip, 0xffd23e));
    const rib = new THREE.CylinderGeometry(0.09, 0.09, 4.6, 5).rotateZ(Math.PI / 2.3);
    rib.translate(2.1, 0.12, 0);
    wingParts.push(tint(rib, 0x6a1420));
    const wingGeo = mergeGeometries(wingParts, false)!;
    const wingMat = mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.1, side: THREE.DoubleSide, emissive: 0x331100, emissiveIntensity: 0.5 });
    this.wings = new THREE.InstancedMesh(wingGeo, wingMat, 2);
    this.wings.name = 'dragon-wings';
    this.wings.frustumCulled = false;
    this.wings.visible = false;
    this.wings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    game.gfx.scene.add(this.wings);

    // Launch pad: platform, twin poles, banner, lantern rack.
    const kit: THREE.BufferGeometry[] = [];
    kit.push(tint(new THREE.BoxGeometry(10, 0.3, 6).translate(PAD.x, PAD.y + 0.15, PAD.z), 0x8a6a46));
    kit.push(tint(new THREE.BoxGeometry(10.6, 0.12, 6.6).translate(PAD.x, PAD.y + 0.36, PAD.z), 0xd8b98a));
    for (const s of [-1, 1]) {
      kit.push(tint(new THREE.CylinderGeometry(0.14, 0.18, 4.4, 8).translate(PAD.x + s * 4.6, PAD.y + 2.2, PAD.z - 2.4), 0x3a2a1c));
      kit.push(tint(new THREE.SphereGeometry(0.22, 8, 6).translate(PAD.x + s * 4.6, PAD.y + 4.5, PAD.z - 2.4), 0xffd23e));
    }
    kit.push(tint(new THREE.BoxGeometry(9.6, 0.9, 0.12).translate(PAD.x, PAD.y + 4.1, PAD.z - 2.4), 0xc2262c));
    kit.push(tint(new THREE.BoxGeometry(1.6, 0.7, 0.7).translate(PAD.x - 3.4, PAD.y + 0.7, PAD.z + 2.2), 0x9b30ff));
    kit.push(tint(new THREE.BoxGeometry(1.6, 0.7, 0.7).translate(PAD.x + 3.4, PAD.y + 0.7, PAD.z + 2.2), 0x2ec4ff));
    kit.push(tint(new THREE.CylinderGeometry(0.2, 0.25, 1.1, 8).translate(PAD.x, PAD.y + 0.55, PAD.z + 2.2), 0xffd23e));
    this.pad = new THREE.Mesh(mergeGeometries(kit, false)!, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
    this.pad.name = 'dragon-pad';
    this.pad.frustumCulled = false;
    game.gfx.scene.add(this.pad);

    // One Points pool: LED spine (pinned to segments), ribbon trail and
    // lantern bursts. Life <= 0 hides a particle off-screen.
    for (let i = 0; i < POOL; i++) { this.pPos[i * 3 + 1] = -999; this.pLife[i] = 0; }
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setAttribute('aColor', new THREE.BufferAttribute(this.pCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setAttribute('aSize', new THREE.BufferAttribute(this.pSize, 1).setUsage(THREE.DynamicDrawUsage));
    this.pGeo.setAttribute('aLife', new THREE.BufferAttribute(this.pLife, 1).setUsage(THREE.DynamicDrawUsage));
    this.pMat = new THREE.ShaderMaterial({
      uniforms: { uPR: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor; attribute float aSize; attribute float aLife;
        uniform float uPR; varying vec3 vC; varying float vLife;
        void main() {
          vC = aColor; vLife = aLife;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPR * 420.0 / max(1.0, -mv.z), 1.0, 64.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vC; varying float vLife;
        void main() {
          float d = length(gl_PointCoord - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.05, d) * clamp(vLife, 0.0, 1.0);
          if (a < 0.01) discard;
          gl_FragColor = vec4(vC * 2.0, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    });
    this.points = new THREE.Points(this.pGeo, this.pMat);
    this.points.name = 'dragon-points';
    this.points.frustumCulled = false;
    this.points.visible = false;
    this.points.renderOrder = 9;
    game.gfx.scene.add(this.points);
  }

  /** Flight path, sampled analytically so body segments lag the head. */
  private path(t: number, out: THREE.Vector3): THREE.Vector3 {
    const boost = this.boost > 0 ? 1 : 0;
    const tt = t * (boost ? 1.6 : 1);
    out.set(
      262 + Math.sin(tt * 0.11) * 115,
      58 + Math.sin(tt * 0.23) * 20 + (boost ? Math.sin(tt * 0.9) * 14 : 0),
      760 + Math.sin(tt * 0.22) * 78 + Math.cos(tt * 0.11) * 18,
    );
    return out;
  }

  debug() {
    return {
      active: this.wasActive, visible: this.body.visible, segments: SEGS,
      launches: this.launches, boost: +this.boost.toFixed(1), cooldown: +this.cooldown.toFixed(1),
      tod: +this.game.gfx.timeOfDay.toFixed(2),
      playerDist: this.minDist === Infinity ? -1 : +this.minDist.toFixed(1),
      head: { x: +this.position.x.toFixed(1), y: +this.position.y.toFixed(1), z: +this.position.z.toFixed(1) },
    };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, tod = g.gfx.timeOfDay;
    const p = g.player.position;
    const dPad = Math.hypot(p.x - PAD.x, p.z - PAD.z);
    this.minDist = Math.hypot(p.x - this.position.x, p.z - this.position.z);
    if (tod < START || tod >= END || (this.minDist > MAX_DIST && dPad > MAX_DIST)) {
      this.wasActive = false; this.announced = false; this.boost = 0;
      this.body.visible = false; this.head.visible = false; this.wings.visible = false; this.points.visible = false;
      return;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      if (!this.announced) {
        this.announced = true;
        g.bus.emit('toast', { big: 'THE BAY DRAGON IS FLYING', small: 'Golden hour - watch it loop over the bay' });
      }
    }
    this.boost = Math.max(0, this.boost - dt);
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.phase += dt;

    // Launch interaction at the pad.
    if (dPad < 8 && this.cooldown <= 0) (g as any).interact?.line?.(`Lantern burst, ${COST} dollars`);
    if (dPad < 8 && g.input.pressed('KeyE')) {
      if (this.cooldown > 0) {
        g.bus.emit('toast', { big: 'DRAGON RESTING', small: `Ready again in ${Math.ceil(this.cooldown)} seconds` });
      } else if (g.player.cash < COST) {
        g.bus.emit('toast', { big: 'LANTERN BURST', small: `Costs ${COST} dollars` });
      } else {
        g.bus.emit('cash', { amount: -COST, reason: 'Dragon lantern burst' });
        this.boost = 6; this.cooldown = 30; this.launches++;
        g.bus.emit('toast', { big: 'LANTERN BURST!', small: 'The dragon banks into a celebratory loop' });
        for (let k = 0; k < 26; k++) this.spawnParticle(this.position, 0.35 + 0.3 * Math.sin(this.phase * 3 + k), 5.5, 0.5);
        g.shake += 0.004;
      }
    }

    // Head + trailing body along the analytic path.
    const t = this.phase;
    for (let i = 0; i < SEGS; i++) {
      this.path(t - i * LAG, this.tmp);
      this.segPos[i * 3] = this.tmp.x; this.segPos[i * 3 + 1] = this.tmp.y; this.segPos[i * 3 + 2] = this.tmp.z;
      this.path(t - (i + 0.6) * LAG, this.tmp2);
      this.segYaw[i] = Math.atan2(this.tmp.x - this.tmp2.x, this.tmp.z - this.tmp2.z);
      this.segPitch[i] = Math.atan2(this.tmp.y - this.tmp2.y, Math.hypot(this.tmp.x - this.tmp2.x, this.tmp.z - this.tmp2.z));
    }
    this.position.set(this.segPos[0], this.segPos[1], this.segPos[2]);
    for (let i = 0; i < SEGS; i++) {
      const shrink = 1 - (i / SEGS) * 0.55;
      const pulse = 1 + Math.sin(t * 5 - i * 0.55) * 0.07;
      this.pos.set(this.segPos[i * 3], this.segPos[i * 3 + 1], this.segPos[i * 3 + 2]);
      this.euler.set(this.segPitch[i] * 0.8, this.segYaw[i], Math.sin(t * 2.2 - i * 0.5) * 0.06, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.scl.set(0.85 * shrink, 0.85 * shrink * pulse, 2.1 * shrink);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.body.setMatrixAt(i, this.mat);
    }
    this.body.instanceMatrix.needsUpdate = true;

    // Head mesh, pitched slightly down on the dive.
    this.euler.set(this.segPitch[0] * 0.9, this.segYaw[0], Math.sin(t * 2.2) * 0.05, 'YXZ');
    this.quat.setFromEuler(this.euler);
    this.head.position.copy(this.position);
    this.head.quaternion.copy(this.quat);
    this.head.visible = true;

    // Wings beat: fold up/down from the shoulder, mirrored.
    const flap = Math.sin(t * 6.5) * 0.55 - 0.15;
    for (let side = 0; side < 2; side++) {
      const s = side === 0 ? 1 : -1;
      // Yaw-only head frame, then roll the wing up/down (mirrored).
      this.euler2.set(0, this.segYaw[0], 0);
      this.quat2.setFromEuler(this.euler2);
      this.euler2.set(0, 0, -flap * s);
      this.quat.setFromEuler(this.euler2);
      this.quat2.multiply(this.quat);
      this.pos.set(this.position.x + Math.sin(this.segYaw[0]) * 0.6 * s, this.position.y + 0.3, this.position.z + Math.cos(this.segYaw[0]) * 0.6 * s);
      this.scl.set(s, 1, 1);
      this.mat.compose(this.pos, this.quat2, this.scl);
      this.wings.setMatrixAt(side, this.mat);
    }
    this.wings.instanceMatrix.needsUpdate = true;
    this.wings.visible = true;
    this.body.visible = true;

    // Particles: spine dots pinned to every other segment (fresh life),
    // plus a slow ribbon trail from the head and tail.
    for (let i = 0; i < SEGS; i += 2) {
      const idx = this.cursor; this.cursor = (this.cursor + 1) % POOL;
      this.pPos[idx * 3] = this.segPos[i * 3]; this.pPos[idx * 3 + 1] = this.segPos[i * 3 + 1] + 0.9; this.pPos[idx * 3 + 2] = this.segPos[i * 3 + 2];
      this.pVel[idx * 3] = 0; this.pVel[idx * 3 + 1] = 0; this.pVel[idx * 3 + 2] = 0;
      this.tmpCol.setHSL((t * 0.12 + i * 0.05) % 1, 0.95, 0.6);
      this.pCol[idx * 3] = this.tmpCol.r; this.pCol[idx * 3 + 1] = this.tmpCol.g; this.pCol[idx * 3 + 2] = this.tmpCol.b;
      this.pSize[idx] = 1.1; this.pLife[idx] = 1;
    }
    if (this.boost > 0 || Math.sin(t * 2) > 0.2) this.spawnParticle(this.position, 0.9, 4.5, 0.4);
    const tail = SEGS - 1;
    this.spawnParticle(this.tmp.set(this.segPos[tail * 3], this.segPos[tail * 3 + 1], this.segPos[tail * 3 + 2]), 0.2, 3.5, 0.4);
    for (let i = 0; i < POOL; i++) {
      if (this.pLife[i] <= 0) continue;
      this.pPos[i * 3] += this.pVel[i * 3] * dt;
      this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * dt;
      this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * dt;
      this.pLife[i] -= dt * 0.7;
      if (this.pLife[i] <= 0) this.pPos[i * 3 + 1] = -999;
    }
    this.points.visible = true;
    (this.pGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.pGeo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    (this.pGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.pGeo.getAttribute('aLife') as THREE.BufferAttribute).needsUpdate = true;
    this.pMat.uniforms.uPR.value = g.gfx.renderer.getPixelRatio();
  }

  private spawnParticle(from: THREE.Vector3, hue: number, size: number, spread: number) {
    const idx = this.cursor; this.cursor = (this.cursor + 1) % POOL;
    this.pPos[idx * 3] = from.x; this.pPos[idx * 3 + 1] = from.y; this.pPos[idx * 3 + 2] = from.z;
    this.pVel[idx * 3] = (Math.sin(this.phase * 7 + idx * 1.7) * spread);
    this.pVel[idx * 3 + 1] = -0.6 - spread * 0.4;
    this.pVel[idx * 3 + 2] = (Math.cos(this.phase * 6 + idx * 2.3) * spread);
    this.tmpCol.setHSL(hue % 1, 0.95, 0.62);
    this.pCol[idx * 3] = this.tmpCol.r; this.pCol[idx * 3 + 1] = this.tmpCol.g; this.pCol[idx * 3 + 2] = this.tmpCol.b;
    this.pSize[idx] = size; this.pLife[idx] = 1;
  }
}
